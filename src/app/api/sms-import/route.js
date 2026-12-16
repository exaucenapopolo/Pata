import { NextResponse } from 'next/server';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { adminAuth, adminDb, adminMessaging } from '@/lib/firebase/admin';
import { FieldValue } from 'firebase-admin/firestore';
import { createExpenseForUser } from '@/lib/ai/financialTools';
import {
  createBusinessTransaction, recordBusinessDocumentPayment, recordBusinessCashWithdrawal,
} from '@/lib/business/server';
import { BUSINESS_EXPENSE_CATEGORY_IDS, BUSINESS_INCOME_CATEGORY_IDS, getBusinessCategoryLabel } from '@/lib/business/categories.mjs';
import { EXPENSE_CATEGORIES, INCOME_CATEGORIES } from '@/lib/constants';
import { normalizeSmsBillPayment } from '@/lib/bills/smsBillPayment.mjs';
import { sendPataEmail, renderPataEmail, escapeEmailHtml } from '@/lib/email/resend';
import { sendPataWebPush } from '@/lib/notifications/webPush.mjs';
import { dispatchPushNotification } from '@/lib/notifications/dispatcher.mjs';
import { buildIncomeBudgetRecommendation } from '@/lib/finance/incomeBudgetRecommendation.mjs';
import { calculateSmsAccountingAmounts, buildSmsImportSummary } from '@/lib/finance/smsTransactionAmounts.mjs';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const PREMIUM_PRICE = 2500;
const PROVIDERS = new Set(['mtn_momo', 'orange_money']);
const EVENT_TYPES = new Set(['receive', 'send', 'payment', 'withdrawal']);

function isAllowedBusinessCategory(categoryId, type) {
  const id = String(categoryId || '').trim();
  if (!id || id.includes('/')) return false;
  return (type === 'income' ? BUSINESS_INCOME_CATEGORY_IDS : BUSINESS_EXPENSE_CATEGORY_IDS).has(id);
}

function responseError(message, status = 400, extra = {}) {
  return NextResponse.json({ success: false, error: message, ...extra }, { status });
}

async function authenticate(request) {
  const header = request.headers.get('authorization') || '';
  if (!header.startsWith('Bearer ')) throw new Error('Session expirée. Reconnecte-toi.');
  return adminAuth.verifyIdToken(header.slice(7));
}

function premiumExpiry(profile = {}) {
  const value = profile.premiumUntil;
  const expiry = value?.toDate ? value.toDate() : new Date(value || 0);
  return Number.isFinite(expiry.getTime()) ? expiry : null;
}

function isPremium(profile) {
  const expiry = premiumExpiry(profile);
  return Boolean(expiry && expiry.getTime() > Date.now());
}

function transactionRef(uid, transactionHash) {
  if (!/^[a-f0-9]{64}$/.test(String(transactionHash || ''))) {
    throw new Error('Identifiant de transaction invalide.');
  }
  return adminDb.collection('users').doc(uid).collection('smsImports').doc(transactionHash);
}

function formatSmsFeeNote(value) {
  if (value == null || value === '') return '';
  const amount = Number(value);
  if (!Number.isFinite(amount) || amount < 0) return '';
  return ' · Frais opérateur : ' + amount.toLocaleString('fr-FR', { maximumFractionDigits: 2 }) + ' FCFA';
}

async function createPersonalSmsFeeExpense(uid, item, {
  incomeSourceId = 'external',
  externalFunding = true,
  smsImportId = '',
  providerName = '',
} = {}) {
  const amounts = calculateSmsAccountingAmounts(item);
  if (amounts.feeAmount <= 0) return null;
  const sourceId = String(incomeSourceId || 'external');
  return createExpenseForUser(uid, {
    amount: amounts.feeAmount,
    categoryId: 'other',
    expenseType: 'consumption',
    date: item.date,
    time: item.time,
    note: 'Frais de transaction ' + (providerName || (item.provider === 'mtn_momo' ? 'MTN MoMo' : 'Orange Money')),
    paymentMethod: item.provider,
    details: item.counterparty || '',
    incomeSourceId: sourceId,
    incomeSourceName: sourceId === 'external' ? 'Solde Mobile Money' : '',
    smsImportId,
    smsFeeRecord: true,
  }, {
    idempotencyKey: 'sms_fee_' + String(smsImportId).replace(/^sms_/, ''),
    externalFunding,
    skipBudgetConfirmation: true,
    countQuota: false,
  });
}

function validateParsedPayload(body = {}) {
  const provider = String(body.provider || '');
  const eventType = String(body.eventType || '');
  const direction = String(body.direction || '');
  const amount = Number(body.amount);
  const feeAmount = body.feeAmount == null || body.feeAmount === '' ? null : Number(body.feeAmount);
  const newBalance = body.newBalance == null || body.newBalance === '' ? null : Number(body.newBalance);
  const date = String(body.date || '');
  const time = String(body.time || '');
  const rawCounterparty = String(body.counterparty || '').normalize('NFC').replace(/\s+/g, ' ').trim().slice(0, 60);
  const counterparty = /^\p{L}[\p{L}'’ .-]{0,59}$/u.test(rawCounterparty) ? rawCounterparty : null;
  if (!PROVIDERS.has(provider)) throw new Error('Opérateur Mobile Money non reconnu.');
  if (!EVENT_TYPES.has(eventType)) throw new Error('Type de transaction non reconnu.');
  const expectedDirection = eventType === 'receive' ? 'income' : eventType === 'withdrawal' ? 'withdrawal' : 'expense';
  if (direction !== expectedDirection) throw new Error('Sens de transaction incohérent.');
  if (!Number.isSafeInteger(amount) || amount <= 0 || amount > 1_000_000_000) throw new Error('Montant SMS invalide.');
  if (feeAmount != null && (!Number.isFinite(feeAmount) || feeAmount < 0 || feeAmount > 1_000_000_000 || Math.round(feeAmount * 100) !== feeAmount * 100)) {
    throw new Error('Frais Mobile Money invalides.');
  }
  if (newBalance != null && (!Number.isFinite(newBalance) || newBalance < 0 || newBalance > 1_000_000_000 || Math.round(newBalance * 100) !== newBalance * 100)) {
    throw new Error('Nouveau solde Mobile Money invalide.');
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) {
    throw new Error('Date ou heure de transaction invalide.');
  }
  return { provider, eventType, direction, amount, feeAmount, newBalance, date, time, counterparty };
}

async function getUserAndPremium(uid) {
  const userRef = adminDb.collection('users').doc(uid);
  const userSnap = await userRef.get();
  if (!userSnap.exists) throw new Error('Profil utilisateur introuvable.');
  const profile = userSnap.data() || {};
  return { userRef, profile, premium: isPremium(profile), expiry: premiumExpiry(profile) };
}

async function createBillRecordFromSms(uid, transactionHash, billDetails, item, providerName, expenseId) {
  const accounting = calculateSmsAccountingAmounts(item);
  const userRef = adminDb.collection('users').doc(uid);
  const billId = 'sms_' + transactionHash;
  const billRef = userRef.collection('bills').doc(billId);
  const paymentRef = billRef.collection('payments').doc('sms_' + transactionHash);
  await adminDb.runTransaction(async (transaction) => {
    const [userSnap, billSnap, paymentSnap] = await Promise.all([
      transaction.get(userRef),
      transaction.get(billRef),
      transaction.get(paymentRef),
    ]);
    if (!userSnap.exists) throw new Error('Profil utilisateur introuvable.');
    const profile = userSnap.data() || {};
    if (!billSnap.exists) {
      const needsBillCountInitialization = profile.activeBillCountInitialized !== true;
      const existingBills = needsBillCountInitialization
        ? await transaction.get(userRef.collection('bills'))
        : null;
      let nextActiveCount = Number(profile.activeBillCount) || 0;
      if (billDetails.active) {
        if (!needsBillCountInitialization
          && typeof profile.activeBillCount === 'number'
          && Number.isInteger(profile.activeBillCount)
          && profile.activeBillCount >= 0) {
          nextActiveCount = profile.activeBillCount + 1;
        } else {
          nextActiveCount = (existingBills?.docs || []).filter((document) => document.data()?.active !== false).length + 1;
        }
      }
      transaction.create(billRef, {
        name: billDetails.name,
        billType: billDetails.billType,
        amount: accounting.expenseAmount,
        isVariable: false,
        frequency: billDetails.frequency,
        nextDueDate: billDetails.nextDueDate,
        dueDay: billDetails.dueDay,
        pendingDetails: false,
        frequencyPending: false,
        reminderDaysBefore: billDetails.reminderDaysBefore,
        expenseCategoryId: billDetails.expenseCategoryId,
        providerName: item.counterparty || providerName,
        accountReference: '',
        imageUrl: '',
        note: 'Facture payée via ' + providerName + ' · import SMS',
        active: billDetails.active,
        lastPaidDueDate: item.date,
        lastPaidAmount: accounting.expenseAmount,
        smsPrincipalAmount: accounting.principalAmount,
        smsFeeAmount: accounting.feeAmount,
        lastPaidAt: FieldValue.serverTimestamp(),
        lastReminderKey: null,
        smsImportId: transactionHash,
        createdAt: FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp(),
      });
      if (billDetails.active) {
        transaction.set(userRef, {
          activeBillCount: nextActiveCount,
          activeBillCountInitialized: true,
        }, { merge: true });
      } else if (needsBillCountInitialization) {
        transaction.set(userRef, {
          activeBillCount: (existingBills?.docs || []).filter((document) => document.data()?.active !== false).length,
          activeBillCountInitialized: true,
        }, { merge: true });
      }
    }
    if (!paymentSnap.exists) {
      transaction.create(paymentRef, {
        amount: accounting.expenseAmount,
        smsPrincipalAmount: accounting.principalAmount,
        smsFeeAmount: accounting.feeAmount,
        paidDate: item.date,
        dueDate: item.date,
        paymentSource: item.provider,
        expenseId: expenseId || null,
        smsImportId: transactionHash,
        createdAt: FieldValue.serverTimestamp(),
      });
    }
  });
  return billId;
}

function deviceTokenMatches(deviceToken, storedHash) {
  if (typeof deviceToken !== 'string' || deviceToken.length < 40 || deviceToken.length > 300) return false;
  if (typeof storedHash !== 'string' || !/^[a-f0-9]{64}$/.test(storedHash)) return false;
  const supplied = createHash('sha256').update(deviceToken).digest();
  const expected = Buffer.from(storedHash, 'hex');
  return supplied.length === expected.length && timingSafeEqual(supplied, expected);
}

function inferExpenseCategory(counterparty, eventType, suggestedCategoryId = null) {
  if (suggestedCategoryId === 'airtime') return 'airtime';
  const value = String(counterparty || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  if (/(airtime|recharge|top.?up|credit\s+telephonique|credit\s+telephone|recharge\s+(?:de\s+)?credit|appel)/.test(value)) return 'airtime';
  if (/(internet|data|forfait|wifi|bundle|mtnc\s+bundles)/.test(value)) return 'internet';
  if (/(taxi|yango|uber|transport|bus|voyage|carburant|station)/.test(value)) return 'transport';
  if (/(restaurant|snack|supermarche|marche|boutique alimentaire|epicerie)/.test(value)) return 'food';
  if (/(pharmacie|hopital|clinique|sante|medical)/.test(value)) return 'health';
  if (/(eneo|camwater|electricite|electricity|water|eau|loyer|logement)/.test(value)) return 'housing';
  if (/(cotisation|tontine|association)/.test(value)) return 'contribution';
  return 'other';
}

async function createSmsIncome(uid, transactionHash, item, providerName) {
  const accounting = calculateSmsAccountingAmounts(item);
  const userRef = adminDb.collection('users').doc(uid);
  const incomeId = 'sms_' + transactionHash;
  const incomeRef = userRef.collection('incomes').doc(incomeId);
  const result = await adminDb.runTransaction(async (transaction) => {
    const [userSnap, incomeSnap] = await Promise.all([transaction.get(userRef), transaction.get(incomeRef)]);
    if (!userSnap.exists) throw new Error('Profil utilisateur introuvable.');
    if (incomeSnap.exists) return { id: incomeId, duplicate: true };
    const userData = userSnap.data() || {};
    const monthNow = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Africa/Douala', year: 'numeric', month: '2-digit',
    }).format(new Date());
    const currentStats = userData.monthlyStats || {};
    const stats = currentStats.lastResetMonth === monthNow
      ? { ...currentStats }
      : { ...currentStats, expenses: 0, incomes: 0, budgets: 0, goals: 0, lastResetMonth: monthNow };
    stats.incomes = (Number(stats.incomes) || 0) + 1;
    stats.lastResetMonth = monthNow;
    const note = item.eventType === 'receive' ? 'Réception Mobile Money' : 'Revenu Mobile Money';
    const operationNote = (item.counterparty ? note + ' · ' + item.counterparty : note) + formatSmsFeeNote(item.feeAmount);
    transaction.create(incomeRef, {
      amount: accounting.incomeAmount,
      source: providerName,
      categoryId: 'other_income',
      month: item.date.slice(0, 7),
      date: item.date,
      time: item.time,
      note: operationNote,
      paymentMethod: item.provider,
      details: item.counterparty || '',
      smsImportId: 'sms_' + transactionHash,
      smsPrincipalAmount: accounting.principalAmount,
      smsFeeAmount: accounting.feeAmount,
      createdAt: FieldValue.serverTimestamp(),
    });
    transaction.update(userRef, {
      monthlyStats: stats,
      lifetimeIncomeAmount: FieldValue.increment(accounting.incomeAmount),
      lifetimeIncomeCount: FieldValue.increment(1),
    });
    return { id: incomeId, duplicate: false };
  });
  return {
    ...result,
    ...(!result.duplicate ? {
      budgetRecommendation: buildIncomeBudgetRecommendation({
        incomeId: result.id,
        amount: accounting.incomeAmount,
        source: providerName,
        categoryId: 'other_income',
        date: item.date,
        flowType: 'normal',
      }),
    } : {}),
  };
}

async function notifyAutomaticSmsTransaction(uid, profile, transaction) {
  const safeProfile = profile && typeof profile === 'object' ? profile : {};
  const requiresReview = transaction.requiresReview === true;
  const eventLabel = transaction.eventType === 'withdrawal' ? 'retrait'
    : transaction.eventType === 'payment' ? 'paiement' : 'transfert';
  const title = requiresReview
    ? (transaction.eventType === 'withdrawal' ? 'Retrait Mobile Money à vérifier' : 'Opération Mobile Money à classer')
    : transaction.direction === 'income' ? 'Nouveau revenu enregistré' : 'Nouvelle dépense enregistrée';
  const kind = transaction.direction === 'income' ? 'revenu' : 'dépense';
  const amount = Number(transaction.amount).toLocaleString('fr-FR') + ' FCFA';
  const feeText = transaction.feeAmount == null ? '' : ' · Frais opérateur : ' + Number(transaction.feeAmount).toLocaleString('fr-FR', { maximumFractionDigits: 2 }) + ' FCFA';
  const body = requiresReview
    ? 'Un ' + eventLabel + ' de ' + amount + ' via ' + transaction.providerName
      + (transaction.counterparty ? ' · ' + transaction.counterparty : '')
      + feeText + ' a été détecté. Il n’est pas encore comptabilisé : ouvre Pata pour choisir sa catégorie et sa nature.'
    : 'Pata a enregistré automatiquement un ' + kind + ' de ' + amount + ' via ' + transaction.providerName + feeText + '.';
  const notificationId = 'sms-' + transaction.transactionHash;
  const configuredAppUrl = process.env.NEXT_PUBLIC_APP_URL || process.env.NEXT_PUBLIC_SITE_URL || 'https://www.pata-yam.site';
  let appUrl = 'https://www.pata-yam.site';
  try { appUrl = new URL(configuredAppUrl).origin; } catch { /* conserver l’adresse officielle de Pata */ }
  let target = '/dashboard';
  try {
    const parsedTarget = new URL(String(transaction.target || '/dashboard'), appUrl);
    if (parsedTarget.origin === appUrl) target = parsedTarget.pathname + parsedTarget.search + parsedTarget.hash;
  } catch { /* conserver /dashboard */ }
  const pushTag = notificationId.replace(/[^a-zA-Z0-9_-]/g, '-').slice(0, 32);
  const userRef = adminDb.collection('users').doc(uid);
  const notificationRef = userRef.collection('notifications').doc(notificationId);

  await notificationRef.set({
    title,
    body,
    target,
    source: 'sms_import',
    operationType: transaction.direction,
    operationId: transaction.operationId || null,
    provider: transaction.provider,
    amount: transaction.amount,
    feeAmount: transaction.feeAmount == null ? null : transaction.feeAmount,
    date: transaction.date || null,
    time: transaction.time || null,
    categoryId: transaction.categoryId || null,
    categoryLabel: transaction.categoryLabel || null,
    counterparty: transaction.counterparty || null,
    requiresReview,
    read: false,
    readAt: null,
    createdAt: FieldValue.serverTimestamp(),
  }, { merge: true });

  const tokens = Array.isArray(safeProfile.pushTokens)
    ? [...new Set(safeProfile.pushTokens.filter((token) => typeof token === 'string' && token.length > 20))]
    : [];
  const knownWebPushCount = Math.max(0, Number(safeProfile.webPushDeviceCount) || 0);
  let webPushSnapshot = null;
  if (knownWebPushCount > 0 || safeProfile.notificationsEnabled === true) {
    webPushSnapshot = await userRef.collection('webPushSubscriptions').get().catch((error) => {
      console.warn('[PATA SMS WEB PUSH LOOKUP]', uid, error.message || error);
      return null;
    });
  }
  const webPushTargets = (webPushSnapshot?.docs || [])
    .map((subscriptionDoc) => {
      const saved = subscriptionDoc.data() || {};
      if (!saved.endpoint || !saved.keys?.p256dh || !saved.keys?.auth) return null;
      return {
        id: subscriptionDoc.id,
        ref: subscriptionDoc.ref,
        subscription: {
          endpoint: saved.endpoint,
          expirationTime: saved.expirationTime ?? null,
          keys: saved.keys,
        },
      };
    })
    .filter(Boolean);

  const pushResult = await dispatchPushNotification({
    tokens,
    subscriptions: webPushTargets,
    sendFcm: (token) => adminMessaging.send({
      token,
      notification: { title, body },
      data: { title, body, url: target, tag: pushTag, source: 'sms_import' },
      android: {
        priority: 'high',
        notification: { channelId: 'pata_general', icon: 'ic_stat_pata', color: '#0b5c46' },
      },
      webpush: {
        headers: { TTL: '86400', Urgency: 'high' },
        notification: {
          title,
          body,
          icon: appUrl + '/android-chrome-192x192.png',
          badge: appUrl + '/android-chrome-192x192.png',
          tag: pushTag,
          renotify: false,
        },
        fcmOptions: { link: new URL(target, appUrl).toString() },
      },
    }),
    sendWebPush: (entry) => sendPataWebPush(entry.subscription, {
      title,
      body,
      url: target,
      tag: pushTag,
    }),
  });

  if (pushResult.invalidTokens.length) {
    await userRef.set({ pushTokens: FieldValue.arrayRemove(...pushResult.invalidTokens) }, { merge: true }).catch(() => {});
  }
  if (pushResult.expiredSubscriptions.length) {
    await Promise.all(pushResult.expiredSubscriptions.map((entry) => entry.ref.delete().catch(() => {})));
  }
  if (pushResult.invalidTokens.length || pushResult.expiredSubscriptions.length) {
    const [freshProfile, countSnapshot] = await Promise.all([
      userRef.get().catch(() => null),
      userRef.collection('webPushSubscriptions').count().get().catch(() => null),
    ]);
    const freshData = freshProfile?.exists ? freshProfile.data() || {} : safeProfile;
    const remainingTokens = Array.isArray(freshData.pushTokens)
      ? freshData.pushTokens.filter((token) => typeof token === 'string' && token.length > 20 && !pushResult.invalidTokens.includes(token))
      : tokens.filter((token) => !pushResult.invalidTokens.includes(token));
    const countValue = Number(countSnapshot?.data()?.count);
    const webPushCount = Number.isFinite(countValue)
      ? countValue
      : Math.max(0, (webPushSnapshot?.size ?? knownWebPushCount) - pushResult.expiredSubscriptions.length);
    await userRef.set({
      webPushDeviceCount: webPushCount,
      notificationsEnabled: remainingTokens.length + webPushCount > 0,
      notificationsUpdatedAt: FieldValue.serverTimestamp(),
    }, { merge: true }).catch(() => {});
  }
  if (pushResult.fcmSent + pushResult.webPushSent > 0) {
    await userRef.set({
      lastPushAcceptedAt: FieldValue.serverTimestamp(),
      lastPushErrorCode: FieldValue.delete(),
      lastPushErrorAt: FieldValue.delete(),
    }, { merge: true }).catch(() => {});
  } else if (pushResult.attempted > 0 && pushResult.failed > 0) {
    await userRef.set({
      lastPushErrorCode: 'push/delivery-failed',
      lastPushErrorAt: FieldValue.serverTimestamp(),
    }, { merge: true }).catch(() => {});
  }
  for (const error of pushResult.errors) {
    console.warn('[PATA SMS PUSH]', uid, error.channel, error.code);
  }

  let email = typeof safeProfile.email === 'string' ? safeProfile.email : '';
  let displayName = String(safeProfile.displayName || '');
  if (!email) {
    try {
      const authUser = await adminAuth.getUser(uid);
      email = authUser.email || '';
      if (!displayName) displayName = authUser.displayName || '';
    } catch (error) {
      console.warn('[PATA SMS EMAIL USER]', uid, error.message || error);
    }
  }

  let emailSent = false;
  let emailStatus = 'no_email';
  if (pushResult.fcmSent + pushResult.webPushSent === 0 && safeProfile.emailRemindersEnabled !== false && email.includes('@')) {
    const operationLabel = requiresReview ? 'Opération à classer'
      : transaction.direction === 'income' ? 'Revenu reçu' : 'Dépense détectée';
    const safeName = escapeEmailHtml(displayName || 'Bonjour');
    const safeAmount = escapeEmailHtml(amount);
    const safeProvider = escapeEmailHtml(transaction.providerName);
    const dateLabel = escapeEmailHtml(transaction.date || 'Date non précisée');
    const timeLabel = escapeEmailHtml(transaction.time || 'Heure non précisée');
    const categoryLabel = escapeEmailHtml(transaction.categoryLabel || (transaction.direction === 'income' ? 'Autres revenus' : 'Autres dépenses'));
    const counterpartyLabel = escapeEmailHtml(transaction.counterparty || 'Non communiqué par l’opérateur');
    const rows = [
      ['Montant', safeAmount],
      ['Type d’opération', operationLabel],
      ['Opérateur', safeProvider],
      ['Date', dateLabel],
      ['Heure', timeLabel],
      ['Catégorie', categoryLabel],
      ['Correspondant / marchand', counterpartyLabel],
      ...(transaction.feeAmount == null ? [] : [['Frais opérateur', escapeEmailHtml(Number(transaction.feeAmount).toLocaleString('fr-FR', { maximumFractionDigits: 2 }) + ' FCFA')]]),
      ['Statut', requiresReview ? 'En attente de classification — non comptabilisé' : 'Enregistré dans Pata'],
    ];
    const detailsTable = '<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="border-collapse:collapse;border:1px solid #e2e8f0;border-radius:12px;">' +
      rows.map(([label, value]) =>
        '<tr><td style="padding:11px 12px;border-bottom:1px solid #edf2f7;color:#64748b;font-size:12px;">' +
        escapeEmailHtml(label) +
        '</td><td style="padding:11px 12px;border-bottom:1px solid #edf2f7;text-align:right;color:#0f172a;font-size:13px;font-weight:700;">' +
        value + '</td></tr>'
      ).join('') + '</table>';

    const html = renderPataEmail({
      eyebrow: 'SUIVI MOBILE MONEY',
      preheader: operationLabel + ' · ' + amount + ' · ' + transaction.providerName,
      headline: requiresReview ? 'Une opération attend ta classification' : operationLabel + ' enregistré(e) dans Pata',
      bodyHtml:
        '<p style="margin:0 0 16px;color:#334155;font-size:14px;line-height:1.75;">Bonjour ' + safeName +
        (requiresReview
          ? ', une opération Mobile Money vient d’être reconnue sur ton téléphone. Elle n’a pas été comptabilisée : ouvre Pata pour choisir sa nature et sa catégorie avant de la confirmer.</p>'
          : ', une confirmation Mobile Money vient d’être reconnue sur ton téléphone et l’opération a été ajoutée à ton compte Pata.</p>') +
        detailsTable +
        '<p style="margin:16px 0 0;color:#475569;font-size:13px;line-height:1.7;">' +
          (requiresReview
            ? 'Ouvre Pata pour choisir la nature réelle de cette sortie (dépense courante, projet, épargne ou investissement), vérifier la catégorie, puis confirmer ou refuser l’opération.'
            : 'Ouvre Pata pour vérifier les informations. Tu pourras modifier la catégorie ou le libellé, ou supprimer l’opération si elle ne correspond pas à ton suivi.') +
        '</p>',
      ctaLabel: requiresReview ? 'Classer cette opération' : 'Consulter cette opération dans Pata',
      ctaUrl: target,
      signoff: 'Merci d’utiliser Pata pour suivre tes finances.',
    });
    try {
      await sendPataEmail({
        to: email,
        subject: operationLabel + ' · ' + amount,
        html,
        idempotencyKey: 'pata-sms-' + uid + '-' + transaction.transactionHash + '-' + (requiresReview ? 'review' : 'confirmed'),
      });
      emailSent = true;
      emailStatus = 'sent';
    } catch (error) {
      emailStatus = 'failed';
      console.warn('[PATA SMS EMAIL]', uid, error.message || error);
    }
  }

  return {
    inAppSent: true,
    fcmSent: pushResult.fcmSent,
    fcmFailed: pushResult.fcmFailed,
    webPushSent: pushResult.webPushSent,
    webPushFailed: pushResult.webPushFailed,
    pushSent: pushResult.fcmSent + pushResult.webPushSent,
    pushFailed: pushResult.failed,
    emailSent,
    emailStatus,
  };
}
async function handleAutomaticDeviceImport(body) {
  const uid = String(body.uid || '').trim().slice(0, 150);
  const deviceToken = String(body.deviceToken || '');
  if (!uid || !deviceToken) return responseError('Appareil non authentifié.', 401);
  const parsed = validateParsedPayload(body);
  const hash = String(body.transactionHash || '');
  const importRef = transactionRef(uid, hash);
  const userRef = adminDb.collection('users').doc(uid);

  const claim = await adminDb.runTransaction(async (transaction) => {
    const [userSnap, importSnap] = await Promise.all([transaction.get(userRef), transaction.get(importRef)]);
    if (!userSnap.exists) throw new Error('Profil utilisateur introuvable.');
    const profile = userSnap.data() || {};
    if (!isPremium(profile) || profile.smsImportEnabled !== true) throw new Error('L’import automatique nécessite un abonnement Premium actif et l’option activée.');
    if (!deviceTokenMatches(deviceToken, profile.smsDeviceTokenHash)) throw new Error('Cet appareil n’est plus autorisé. Ouvre les paramètres de Pata pour le reconnecter.');
    if (importSnap.exists && importSnap.data()?.status === 'CONFIRMED') {
      const saved = importSnap.data() || {};
      return { duplicate: true, profile, operationId: saved.operationId || null, direction: saved.direction, target: saved.target || '/dashboard' };
    }
    if (importSnap.exists && importSnap.data()?.status === 'REJECTED') {
      return { duplicate: true, refused: true, profile };
    }
    if (parsed.direction !== 'income') {
      const existing = importSnap.exists ? importSnap.data() : {};
      transaction.set(importRef, {
        ...parsed,
        status: 'PENDING',
        source: 'automatic',
        requiresReview: true,
        suggestedCategoryId: inferExpenseCategory(parsed.counterparty, parsed.eventType, parsed.suggestedCategoryId),
        counterparty: parsed.counterparty || null,
        createdAt: existing.createdAt || FieldValue.serverTimestamp(),
        deviceReceivedAt: FieldValue.serverTimestamp(),
        lastError: FieldValue.delete(),
        processingAt: FieldValue.delete(),
      }, { merge: true });
      return { requiresReview: true, duplicate: existing.status === 'PENDING', profile };
    }
    if (importSnap.exists && importSnap.data()?.status === 'PROCESSING') {
      const started = importSnap.data()?.processingAt?.toDate ? importSnap.data().processingAt.toDate().getTime() : 0;
      if (started && Date.now() - started < 120000) throw new Error('IMPORT_ALREADY_PROCESSING');
    }
    const existing = importSnap.exists ? importSnap.data() : {};
    transaction.set(importRef, {
      ...parsed,
      status: 'PROCESSING',
      source: 'automatic',
      counterparty: parsed.counterparty || null,
      createdAt: existing.createdAt || FieldValue.serverTimestamp(),
      processingAt: FieldValue.serverTimestamp(),
      deviceReceivedAt: FieldValue.serverTimestamp(),
      lastError: FieldValue.delete(),
    }, { merge: true });
    return { duplicate: false, profile };
  });

  if (claim.duplicate) {
    return NextResponse.json({
      success: true,
      duplicate: true,
      refused: claim.refused === true,
      requiresReview: claim.requiresReview === true,
      operationId: claim.operationId || null,
      target: claim.target || null,
    });
  }
  if (claim.requiresReview) {
    const providerName = parsed.provider === 'mtn_momo' ? 'MTN MoMo' : 'Orange Money';
    const categoryId = inferExpenseCategory(parsed.counterparty, parsed.eventType, parsed.suggestedCategoryId);
    const categoryLabels = {
      internet: 'Télécom / Internet',
      airtime: 'Airtime / Crédit téléphone',
      transport: 'Transport',
      food: 'Nourriture',
      health: 'Santé',
      housing: 'Logement et factures',
      contribution: 'Cotisation',
      other: 'Autres dépenses',
    };
    const notificationResult = await notifyAutomaticSmsTransaction(uid, claim.profile, {
      transactionHash: hash,
      direction: 'expense',
      requiresReview: true,
      eventType: parsed.eventType,
      amount: parsed.amount,
      feeAmount: parsed.feeAmount,
      provider: parsed.provider,
      providerName,
      date: parsed.date,
      time: parsed.time,
      counterparty: parsed.counterparty || '',
      categoryId,
      categoryLabel: categoryLabels[categoryId] || 'Autres dépenses',
      operationId: null,
      target: '/dashboard',
    });
    await importRef.set({
      notificationStatus: notificationResult,
      notificationUpdatedAt: FieldValue.serverTimestamp(),
    }, { merge: true });
    return NextResponse.json({
      success: true,
      duplicate: false,
      requiresReview: true,
      target: '/dashboard',
      suggestedCategoryId: categoryId,
      notifications: { ...notificationResult, requiresReview: true },
    });
  }

  const providerName = parsed.provider === 'mtn_momo' ? 'MTN MoMo' : 'Orange Money';
  const smsImportId = 'sms_' + hash;
  const counterparty = parsed.counterparty || '';
  const noteBase = parsed.eventType === 'withdrawal' ? 'Retrait Mobile Money'
    : parsed.eventType === 'payment' ? 'Paiement Mobile Money'
      : parsed.direction === 'income' ? 'Réception Mobile Money' : 'Transfert Mobile Money';
  const note = (counterparty ? noteBase + ' · ' + counterparty : noteBase) + formatSmsFeeNote(parsed.feeAmount);

  try {
    let operationId;
    let budgetWarnings = [];
    let budgetRecommendation = null;
    if (parsed.direction === 'income') {
      const result = await createSmsIncome(uid, hash, parsed, providerName);
      operationId = result.id;
      if (Number(parsed.feeAmount) > 0) {
        await createPersonalSmsFeeExpense(uid, parsed, {
          incomeSourceId: repaymentDebtId ? 'external' : result.id,
          externalFunding: Boolean(repaymentDebtId),
          smsImportId,
          providerName,
        });
      }
      budgetRecommendation = result.budgetRecommendation || null;
    } else {
      const categoryId = inferExpenseCategory(counterparty, parsed.eventType, parsed.suggestedCategoryId);
      const result = await createExpenseForUser(uid, {
        amount: calculateSmsAccountingAmounts(parsed).expenseAmount,
        smsPrincipalAmount: calculateSmsAccountingAmounts(parsed).principalAmount,
        smsFeeAmount: calculateSmsAccountingAmounts(parsed).feeAmount,
        categoryId,
        expenseType: 'consumption',
        date: parsed.date,
        time: parsed.time,
        note: parsed.direction === 'withdrawal' ? note + ' (retrait d’espèces)' : note,
        paymentMethod: parsed.provider,
        incomeSourceId: 'external',
        incomeSourceName: 'Solde Mobile Money',
        details: counterparty,
        smsImportId,
      }, {
        idempotencyKey: smsImportId,
        externalFunding: true,
        skipBudgetConfirmation: true,
      });
      if (!result?.success) throw new Error(result?.error || 'La dépense Mobile Money n’a pas pu être enregistrée.');
      operationId = result.expenseId || (Array.isArray(result.expenseIds) ? result.expenseIds[0] : null);
      budgetWarnings = result.budgetWarnings || [];
    }
    if (!operationId) throw new Error('Pata n’a pas retourné l’identifiant de la transaction enregistrée.');

    const target = (parsed.direction === 'income' ? '/income?highlight=' : '/expenses?highlight=') + encodeURIComponent(operationId);
    await importRef.set({
      status: 'CONFIRMED',
      operationType: parsed.direction === 'income' ? 'income' : 'expense',
      operationId, target, confirmedAt: FieldValue.serverTimestamp(),
      budgetWarnings, lastError: FieldValue.delete(),
    }, { merge: true });

    const notificationCategoryId = parsed.direction === 'income' ? 'other_income' : inferExpenseCategory(counterparty, parsed.eventType, parsed.suggestedCategoryId);
    const notificationCategoryLabels = {
      other_income: 'Autres revenus',
      internet: 'Internet et téléphone',
      airtime: 'Airtime / Crédit téléphone',
      transport: 'Transport',
      food: 'Alimentation',
      health: 'Santé',
      housing: 'Logement et factures',
      contribution: 'Cotisation',
      other: 'Autres dépenses',
    };
    const notificationResult = await notifyAutomaticSmsTransaction(uid, claim.profile, {
      transactionHash: hash,
      direction: parsed.direction === 'income' ? 'income' : 'expense',
      amount: parsed.amount,
      feeAmount: parsed.feeAmount,
      provider: parsed.provider,
      providerName,
      date: parsed.date,
      time: parsed.time,
      counterparty,
      categoryId: notificationCategoryId,
      categoryLabel: notificationCategoryLabels[notificationCategoryId] || 'Autres dépenses',
      operationId,
      target,
      budgetWarnings,
    });
    await importRef.set({
      notificationStatus: notificationResult,
      notificationUpdatedAt: FieldValue.serverTimestamp(),
    }, { merge: true });
    return NextResponse.json({
      success: true, duplicate: false, operationId, target, budgetWarnings,
      ...(budgetRecommendation ? { budgetRecommendation } : {}),
      notifications: notificationResult,
    });
  } catch (error) {
    await importRef.set({
      status: 'FAILED',
      lastError: String(error.message || 'AUTO_IMPORT_FAILED').slice(0, 180),
      failedAt: FieldValue.serverTimestamp(),
      processingAt: FieldValue.delete(),
    }, { merge: true }).catch(() => {});
    console.error('[PATA SMS AUTO IMPORT]', uid, error.message || error);
    return responseError(error.message || 'Impossible d’enregistrer automatiquement cette transaction.', 500);
  }
}

export async function GET(request) {
  try {
    const { uid } = await authenticate(request);
    const { profile, premium, expiry } = await getUserAndPremium(uid);
    const snapshot = await adminDb.collection('users').doc(uid).collection('smsImports')
      .orderBy('createdAt', 'desc').limit(100).get();
    const pending = snapshot.docs
      .map((doc) => ({ id: doc.id, ...doc.data() }))
      .filter((item) => {
        if (item.status === 'PENDING') return true;
        if (item.status !== 'PROCESSING') return false;
        const processingAt = item.processingAt?.toDate
          ? item.processingAt.toDate().getTime()
          : new Date(item.processingAt || 0).getTime();
        return Number.isFinite(processingAt) && Date.now() - processingAt >= 120000;
      })
      .sort((a, b) => {
        const left = a.createdAt?.toMillis ? a.createdAt.toMillis() : 0;
        const right = b.createdAt?.toMillis ? b.createdAt.toMillis() : 0;
        return right - left;
      })
      .slice(0, 20)
      .map(({ id, provider, eventType, direction, amount, feeAmount, newBalance, date, time, counterparty, suggestedCategoryId, source, createdAt, billPayment, billId, billDueDate, billName, billType, billFrequency, billNextDueDate, billExpenseCategoryId, categoryId }) => ({
        id, provider, eventType, direction, amount, feeAmount: feeAmount == null ? null : feeAmount, newBalance: newBalance == null ? null : newBalance, date, time,
        counterparty: counterparty || null,
        suggestedCategoryId: suggestedCategoryId || null,
        source: source || 'sharesheet',
        billPayment: billPayment === true,
        billId: billId || null,
        billDueDate: billDueDate || null,
        billName: billName || null,
        billType: billType || null,
        billFrequency: billFrequency || null,
        billNextDueDate: billNextDueDate || null,
        billExpenseCategoryId: billExpenseCategoryId || categoryId || null,
        createdAt: createdAt?.toDate ? createdAt.toDate().toISOString() : null,
      }));
    return NextResponse.json({
      success: true, isPremium: premium,
      enabled: premium && profile.smsImportEnabled === true,
      premiumUntil: expiry ? expiry.toISOString() : null,
      premiumPrice: PREMIUM_PRICE, pending,
    });
  } catch (error) {
    return responseError(error.message || 'Impossible de charger les imports SMS.', 401);
  }
}

export async function POST(request) {
  try {
    const body = await request.json();
    const action = String(body.action || '');

    // Le worker Android ne possède pas de session Firebase interactive :
    // il est authentifié par le jeton d'appareil à usage privé lié au compte.
    if (action === 'device') {
      try {
        return await handleAutomaticDeviceImport(body);
      } catch (error) {
        if (error.message === 'IMPORT_ALREADY_PROCESSING') return responseError('Cette opération est déjà en cours de traitement.', 409);
        const status = /Premium|abonnement|autorisé|autorisee/i.test(error.message || '') ? 403
          : /introuvable/i.test(error.message || '') ? 404
            : /authentifi|appareil non/i.test(error.message || '') ? 401 : 400;
        return responseError(error.message || 'Import automatique impossible.', status);
      }
    }

    const { uid } = await authenticate(request);

    if (action === 'summary') {
      const startDate = String(body.startDate || '').slice(0, 10);
      const endDate = String(body.endDate || '').slice(0, 10);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(startDate)
        || !/^\d{4}-\d{2}-\d{2}$/.test(endDate)
        || startDate > endDate) {
        return responseError('La période du rapport SMS est invalide.', 400);
      }
      const userRef = adminDb.collection('users').doc(uid);
      const snapshot = await userRef.collection('smsImports')
        .where('date', '>=', startDate)
        .where('date', '<=', endDate)
        .get();
      const summary = buildSmsImportSummary(
        snapshot.docs.map((document) => ({ id: document.id, ...(document.data() || {}) }))
      );
      return NextResponse.json({ success: true, summary });
    }

    if (action === 'device-token') {
      const { userRef, profile, premium, expiry } = await getUserAndPremium(uid);
      if (!premium || profile.smsImportEnabled !== true) return responseError('Active d’abord l’import SMS avec un abonnement Premium.', 403);
      const deviceToken = randomBytes(32).toString('base64url');
      await userRef.set({
        smsDeviceTokenHash: createHash('sha256').update(deviceToken).digest('hex'),
        smsDeviceTokenUpdatedAt: FieldValue.serverTimestamp(),
      }, { merge: true });
      return NextResponse.json({ success: true, deviceToken, premiumUntil: expiry ? expiry.toISOString() : null });
    }

    if (action === 'configure') {
      const enabled = body.enabled === true;
      const { userRef, premium, expiry } = await getUserAndPremium(uid);
      if (enabled && !premium) {
        return responseError('L’import SMS est réservé à Pata Premium (2 500 FCFA/mois).', 403, { code: 'PREMIUM_REQUIRED' });
      }
      let deviceToken = null;
      if (enabled) {
        deviceToken = randomBytes(32).toString('base64url');
        await userRef.set({
          smsImportEnabled: true,
          smsImportUpdatedAt: FieldValue.serverTimestamp(),
          smsDeviceTokenHash: createHash('sha256').update(deviceToken).digest('hex'),
          smsDeviceTokenUpdatedAt: FieldValue.serverTimestamp(),
        }, { merge: true });
      } else {
        await userRef.set({
          smsImportEnabled: false,
          smsImportUpdatedAt: FieldValue.serverTimestamp(),
          smsDeviceTokenHash: FieldValue.delete(),
          smsDeviceTokenUpdatedAt: FieldValue.serverTimestamp(),
        }, { merge: true });
      }
      return NextResponse.json({ success: true, enabled, deviceToken, premiumUntil: expiry ? expiry.toISOString() : null });
    }

    if (action === 'stage') {
      const parsed = validateParsedPayload(body);
      const sourceMode = body.source === 'paste' ? 'paste' : body.source === 'sharesheet' ? 'sharesheet' : 'automatic';
      const ref = transactionRef(uid, body.transactionHash);
      const { userRef } = await getUserAndPremium(uid);
      const result = await adminDb.runTransaction(async (transaction) => {
        const [userSnap, existingSnap] = await Promise.all([transaction.get(userRef), transaction.get(ref)]);
        if (!userSnap.exists) throw new Error('Profil utilisateur introuvable.');
        const profile = userSnap.data() || {};
        if (!isPremium(profile)) throw new Error('L’import SMS est réservé à Pata Premium.');
        if (sourceMode === 'automatic' && profile.smsImportEnabled !== true) throw new Error('Active d’abord l’import SMS dans les paramètres de Pata.');
        if (existingSnap.exists) return { duplicate: true, status: existingSnap.data()?.status || 'PENDING' };
        transaction.create(ref, {
          ...parsed,
          suggestedCategoryId: parsed.direction === 'income' ? null : inferExpenseCategory(parsed.counterparty, parsed.eventType, parsed.suggestedCategoryId),
          status: 'PENDING',
          createdAt: FieldValue.serverTimestamp(),
          source: sourceMode,
        });
        return { duplicate: false, status: 'PENDING' };
      });
      return NextResponse.json({ success: true, ...result });
    }

    if (action === 'refuse') {
      const ref = transactionRef(uid, body.id);
      const snap = await ref.get();
      if (!snap.exists) return responseError('Import introuvable.', 404);
      if (snap.data()?.status === 'PENDING') {
        await ref.update({ status: 'REJECTED', rejectedAt: FieldValue.serverTimestamp() });
      }
      return NextResponse.json({ success: true });
    }

    if (action === 'confirm') {
      const ref = transactionRef(uid, body.id);
      const operationType = String(body.operationType || '');
      const scope = body.scope === 'business' ? 'business' : 'personal';
      const businessId = String(body.businessId || '').trim().slice(0, 150);
      const businessAccountId = String(body.businessAccountId || '').trim().slice(0, 80);
      const businessDestinationAccountId = String(body.businessDestinationAccountId || '').trim().slice(0, 80);
      const supplierId = String(body.supplierId || '').trim().slice(0, 150);
      const personId = String(body.personId || '').trim().slice(0, 150);
      const partnerId = String(body.partnerId || '').trim().slice(0, 150);
      const clientId = String(body.clientId || '').trim().slice(0, 150);
      const investmentName = String(body.investmentName || '').trim().slice(0, 140);
      const obligationId = String(body.obligationId || '').trim().slice(0, 150);
      const businessInvoiceId = String(body.businessInvoiceId || '').trim().slice(0, 150);
      const categoryLabel = String(body.categoryLabel || '').trim().slice(0, 80);
      let categoryId = String(body.categoryId || '').trim().slice(0, 80);
      const repaymentDebtId = String(body.repaymentDebtId || '').trim().slice(0, 150);
      const incomeSourceId = String(body.incomeSourceId || 'external').trim().slice(0, 150);
      const expenseType = String(body.expenseType || '').trim();
      const projectId = String(body.projectId || '').trim().slice(0, 150);
      const confirmBudgetOverrun = body.confirmBudgetOverrun === true;
      const recordBill = body.recordBill === true;
      const requestedBillId = String(body.billId || '').trim().slice(0, 150);
      const requestedBillDueDate = String(body.billDueDate || '').trim();
      const billName = String(body.billName || '').trim().slice(0, 100);
      const billType = String(body.billType || 'other').trim();
      const billFrequency = String(body.billFrequency || 'once').trim();
      const billNextDueDate = String(body.billNextDueDate || '').trim();
      const billExpenseCategoryId = String(body.billExpenseCategoryId || categoryId || 'other').trim();
      const confirmWithdrawal = body.confirmWithdrawal === true;
      const withdrawalSourceIncomeId = String(body.withdrawalSourceIncomeId || 'external').trim().slice(0, 150);
      if (!['income', 'expense'].includes(operationType)) return responseError('Type d’opération invalide.', 400);
      if (recordBill && operationType !== 'expense') return responseError('Seule une sortie ordinaire peut être rattachée à une facture.', 400);
      if (requestedBillId && requestedBillId !== 'new'
        && (requestedBillId.includes('/') || !/^\d{4}-\d{2}-\d{2}$/.test(requestedBillDueDate))) {
        return responseError('La facture ou son échéance est invalide. Actualise la liste des factures.', 400);
      }
      if (repaymentDebtId && repaymentDebtId.includes('/')) return responseError('Identifiant de dette invalide.', 400);
      if ([businessDestinationAccountId, supplierId, personId, partnerId, clientId, obligationId, businessInvoiceId].some((id) => id.includes('/'))) {
        return responseError('Une fiche professionnelle sélectionnée est invalide.', 400);
      }
      if (withdrawalSourceIncomeId.includes('/') || incomeSourceId.includes('/')) return responseError('Source de fonds invalide.', 400);
      if (!['external', 'all'].includes(incomeSourceId) && !incomeSourceId) return responseError('Source de revenu invalide.', 400);
      if (repaymentDebtId) categoryId = operationType === 'income' ? 'debt_repayment_received' : 'debt_repayment';
      if (operationType === 'expense' && categoryId === 'debt_repayment' && !repaymentDebtId) {
        return responseError('Choisis la dette concernée avant de confirmer le remboursement.', 400);
      }
      if (!categoryId) return responseError('Choisis une catégorie avant de confirmer.', 400);
      if (scope !== 'business' && operationType === 'expense' && body.eventType !== 'withdrawal' && !['consumption', 'project', 'savings', 'investment'].includes(expenseType)) {
        return responseError('Choisis la nature réelle de cette sortie : dépense courante, projet, épargne ou investissement.', 400);
      }
      if (scope !== 'business' && operationType === 'expense' && expenseType === 'project' && !projectId) {
        return responseError('Choisis le projet concerné avant de confirmer.', 400);
      }
      if (projectId.includes('/')) return responseError('Projet invalide.', 400);

      const { userRef } = await getUserAndPremium(uid);
      const claim = await adminDb.runTransaction(async (transaction) => {
        const [userSnap, importSnap] = await Promise.all([transaction.get(userRef), transaction.get(ref)]);
        if (!userSnap.exists || !importSnap.exists) throw new Error('Import SMS introuvable.');
        const profile = userSnap.data() || {};
        if (!isPremium(profile)) throw new Error('Un abonnement Pata Premium actif est nécessaire pour confirmer cet import SMS.');
        const item = importSnap.data() || {};
        const effectiveScope = item.scope === 'business' ? 'business' : item.scope === 'personal' ? 'personal' : scope;
        const effectiveBusinessId = item.scope === 'business' ? String(item.businessId || '') : businessId;
        const effectiveBusinessAccountId = effectiveScope === 'business'
          ? (businessAccountId || String(item.businessAccountId || '')) : '';
        const effectiveBusinessDestinationAccountId = effectiveScope === 'business'
          ? (businessDestinationAccountId || String(item.businessDestinationAccountId || '')) : '';
        const effectiveSupplierId = effectiveScope === 'business' ? (supplierId || String(item.supplierId || '')) : '';
        const effectivePersonId = effectiveScope === 'business' ? (personId || String(item.personId || '')) : '';
        const effectivePartnerId = effectiveScope === 'business' ? (partnerId || String(item.partnerId || '')) : '';
        const effectiveClientId = effectiveScope === 'business' ? (clientId || String(item.clientId || '')) : '';
        const effectiveInvestmentName = effectiveScope === 'business' ? (investmentName || String(item.investmentName || '')) : '';
        const effectiveObligationId = effectiveScope === 'business' ? (obligationId || String(item.obligationId || '')) : '';
        const effectiveBusinessInvoiceId = effectiveScope === 'business' ? (businessInvoiceId || String(item.businessInvoiceId || '')) : '';
        if (item.status === 'CONFIRMED') return { duplicate: true, item };
        if (item.status === 'REJECTED') throw new Error('Cette opération a été refusée.');
        if (item.status === 'PROCESSING') {
          const processingAt = item.processingAt?.toDate ? item.processingAt.toDate().getTime() : new Date(item.processingAt || 0).getTime();
          if (Number.isFinite(processingAt) && Date.now() - processingAt < 120000) {
            throw new Error('Cette opération est déjà en cours de confirmation. Réactualise la liste dans quelques instants.');
          }
        } else if (item.status !== 'PENDING') {
          throw new Error('Cette opération ne peut plus être confirmée.');
        }
        if (item.direction === 'income' && operationType !== 'income') throw new Error('Cette transaction est une réception : elle doit être enregistrée comme revenu.');
        if (effectiveScope === 'business') {
          if (recordBill || item.billPayment === true || repaymentDebtId || categoryId === 'debt_repayment' || categoryId === 'debt_repayment_received') {
            throw new Error('Les factures personnelles et remboursements de dettes personnelles doivent rester dans leurs parcours dédiés.');
          }
          if (!effectiveBusinessId || effectiveBusinessId.includes('/') || !effectiveBusinessAccountId || effectiveBusinessAccountId.includes('/')) {
            throw new Error('Choisis une entreprise et un compte professionnel valide.');
          }
          const isCompanyCashWithdrawal = item.eventType === 'withdrawal' || item.direction === 'withdrawal';
          if (isCompanyCashWithdrawal && (!effectiveBusinessDestinationAccountId
            || effectiveBusinessDestinationAccountId.includes('/') || effectiveBusinessDestinationAccountId === effectiveBusinessAccountId)) {
            throw new Error('Choisis un compte Mobile Money débité et un autre compte professionnel qui reçoit le retrait.');
          }
          if (effectiveSupplierId.includes('/') || effectivePersonId.includes('/') || effectivePartnerId.includes('/')
            || effectiveClientId.includes('/') || effectiveObligationId.includes('/') || effectiveBusinessInvoiceId.includes('/')) {
            throw new Error('Une fiche professionnelle sélectionnée est invalide.');
          }
          if (effectiveObligationId && effectiveBusinessInvoiceId) throw new Error('Choisis une seule pièce financière à régler : obligation ou facture.');
          if (effectiveObligationId && operationType !== 'expense') throw new Error('Une obligation professionnelle se règle avec une sortie.');
          if (effectiveBusinessInvoiceId && (operationType !== 'income' || categoryId === 'capital_contribution')) {
            throw new Error('Une facture client se règle avec un encaissement commercial, pas avec un apport de partenaire.');
          }
        }
        if (item.direction !== 'income' && operationType !== 'expense') throw new Error('Cette transaction est une sortie : elle doit être enregistrée comme dépense.');
        if ((recordBill || (item.billPayment === true && item.billId && item.billDueDate))
          && (item.direction !== 'expense' || item.eventType === 'withdrawal' || repaymentDebtId)) {
          throw new Error('Seul un paiement sortant ordinaire peut être enregistré comme facture. Les retraits et remboursements de dette restent séparés.');
        }
        // Once an import is associated with an invoice, keep that exact invoice cycle
        // across retries. A bill payment may already have succeeded even if the SMS
        // confirmation response was interrupted.
        const persistedBillId = item.billPayment === true ? String(item.billId || '').trim() : '';
        const persistedBillDueDate = item.billPayment === true ? String(item.billDueDate || '').trim() : '';
        const persistedBillAssociation = Boolean(persistedBillId && persistedBillDueDate);
        const shouldRecordBill = recordBill || persistedBillAssociation;
        const selectedBillId = persistedBillAssociation ? persistedBillId : requestedBillId;
        const selectedBillDueDate = persistedBillAssociation ? persistedBillDueDate : requestedBillDueDate;
        const useExistingBill = shouldRecordBill && Boolean(selectedBillId) && selectedBillId !== 'new';
        const createNewBill = shouldRecordBill && selectedBillId === 'new';
        if (shouldRecordBill && !useExistingBill && (!createNewBill || !billName)) {
          throw new Error('Choisis une facture impayée ou indique le nom de la nouvelle facture.');
        }
        let selectedBill = null;
        if (useExistingBill) {
          if (selectedBillId.includes('/') || !/^\d{4}-\d{2}-\d{2}$/.test(selectedBillDueDate)) {
            throw new Error('La facture ou son échéance est invalide. Actualise la liste des factures.');
          }
          const selectedBillRef = userRef.collection('bills').doc(selectedBillId);
          const selectedBillSnap = await transaction.get(selectedBillRef);
          if (!selectedBillSnap.exists) throw new Error('Cette facture n’existe plus dans ton compte. Actualise la liste.');
          selectedBill = selectedBillSnap.data() || {};
          const selectedCycleAlreadyPaid = String(selectedBill.lastPaidDueDate || '') === selectedBillDueDate;
          if (!selectedCycleAlreadyPaid && selectedBill.active === false) throw new Error('Cette facture est désactivée. Choisis une facture active.');
          if (!selectedCycleAlreadyPaid && (selectedBill.pendingDetails === true || selectedBill.frequencyPending === true
            || String(selectedBill.nextDueDate || '') !== selectedBillDueDate)) {
            throw new Error('L’échéance de cette facture a changé. Actualise la liste avant de confirmer.');
          }
        }
        const billDetails = createNewBill ? normalizeSmsBillPayment({
          name: billName, billType, frequency: billFrequency,
          nextDueDate: billNextDueDate, expenseCategoryId: billExpenseCategoryId,
        }, item.date) : null;
        if (item.eventType === 'withdrawal' && !confirmWithdrawal) throw new Error('Confirme explicitement que tu souhaites transférer ce retrait vers les espèces.');
        if (item.eventType === 'withdrawal' && repaymentDebtId) throw new Error('Un retrait ne peut pas être classé comme remboursement de dette.');
        const effectiveCategoryId = billDetails?.expenseCategoryId || selectedBill?.expenseCategoryId || categoryId;
        transaction.update(ref, {
          status: 'PROCESSING',
          categoryId: effectiveCategoryId,
          operationType,
          ...(billDetails ? { billPayment: true, billName: billDetails.name, billType: billDetails.billType, billFrequency: billDetails.frequency, billNextDueDate: billDetails.nextDueDate } : {}),
          ...(useExistingBill ? {
            billPayment: true,
            billId: selectedBillId,
            billDueDate: selectedBillDueDate,
            billName: String(selectedBill.name || 'Facture').slice(0, 100),
            billExpenseCategoryId: selectedBill.expenseCategoryId || effectiveCategoryId,
          } : {}),
          ...(operationType === 'expense' ? { expenseType: billDetails ? 'consumption' : expenseType, projectId: billDetails ? null : expenseType === 'project' ? projectId : null } : {}),
          ...(repaymentDebtId ? { repaymentDebtId, flowType: operationType === 'income' ? 'repayment_received' : 'repayment' } : {}),
          ...(item.eventType === 'withdrawal' ? { withdrawalSourceIncomeId, cashWithdrawalProvider: item.provider, flowType: 'cash_withdrawal' } : {}),
          ...(operationType === 'expense' && item.eventType !== 'withdrawal' ? { incomeSourceId } : {}),
          ...(effectiveScope === 'business' ? {
            scope: effectiveScope, businessId: effectiveBusinessId, businessAccountId: effectiveBusinessAccountId,
            businessDestinationAccountId: effectiveBusinessDestinationAccountId,
            supplierId: effectiveSupplierId, personId: effectivePersonId, partnerId: effectivePartnerId,
            clientId: effectiveClientId, investmentName: effectiveInvestmentName,
            obligationId: effectiveObligationId, businessInvoiceId: effectiveBusinessInvoiceId,
          } : {
            scope: 'personal', businessId: '', businessAccountId: '', businessDestinationAccountId: '',
            supplierId: '', personId: '', partnerId: '', clientId: '', investmentName: '',
            obligationId: '', businessInvoiceId: '',
          }),
          processingAt: FieldValue.serverTimestamp(),
        });
        return {
          duplicate: false, item, profile, billDetails,
          existingBillId: useExistingBill ? selectedBillId : '',
          billDueDate: useExistingBill ? selectedBillDueDate : '',
          categoryId: effectiveCategoryId, scope: effectiveScope,
          businessId: effectiveBusinessId, businessAccountId: effectiveBusinessAccountId,
          businessDestinationAccountId: effectiveBusinessDestinationAccountId,
          supplierId: effectiveSupplierId, personId: effectivePersonId, partnerId: effectivePartnerId,
          clientId: effectiveClientId, investmentName: effectiveInvestmentName,
          obligationId: effectiveObligationId, businessInvoiceId: effectiveBusinessInvoiceId,
        };
      });

      if (claim.duplicate) return NextResponse.json({ success: true, duplicate: true, operationId: claim.item.operationId || null });

      const item = claim.item;
      const accounting = calculateSmsAccountingAmounts(item);
      const effectiveScope = claim.scope || scope;
      const effectiveBusinessId = claim.businessId || businessId;
      const effectiveBusinessAccountId = claim.businessAccountId || businessAccountId;
      const effectiveBusinessDestinationAccountId = claim.businessDestinationAccountId || businessDestinationAccountId;
      const smsImportId = 'sms_' + ref.id;
      const providerName = item.provider === 'mtn_momo' ? 'MTN Mobile Money' : 'Orange Money';
      const eventLabel = item.eventType === 'receive' ? 'Réception'
        : item.eventType === 'withdrawal' ? 'Retrait vers espèces'
          : item.eventType === 'payment' ? 'Paiement' : 'Transfert';
      const billDetails = claim.billDetails || null;
      if (billDetails) categoryId = billDetails.expenseCategoryId;
      const noteBase = billDetails
        ? ('Paiement facture : ' + billDetails.name + ' · ' + providerName + (item.counterparty ? ' · ' + item.counterparty : '')).slice(0, 210)
        : eventLabel + ' ' + providerName + (item.counterparty ? ' · ' + item.counterparty : '');
      const note = (noteBase + formatSmsFeeNote(item.feeAmount)).slice(0, 250);
      const isExpense = operationType === 'expense';
      const effectiveExpenseType = billDetails ? 'consumption' : expenseType;
      const isCashWithdrawal = item.eventType === 'withdrawal';
      const categoryLabels = {
        salary: 'Salaire', business: 'Business / Freelance', sales: 'Ventes', commission: 'Commission / Prime', rental: 'Loyer / Location reçue', pension: 'Pension / Allocation', gift: 'Don / Cadeau', debt_repayment_received: 'Remboursement reçu', other_income: 'Autres revenus',
        food: 'Nourriture', transport: 'Transport', housing: 'Logement et factures',
        internet: 'Télécom / Internet', airtime: 'Airtime / Crédit téléphone', debt_repayment: 'Remboursement de dette', health: 'Santé', leisure: 'Loisirs',
        investment: 'Investissement', contribution: 'Cotisation', savings: 'Épargne', other: 'Autres dépenses',
      };
      if (effectiveScope === 'business' && !(await isAllowedBusinessCategory(categoryId, operationType))) {
        await ref.update({ status: 'PENDING', processingAt: FieldValue.delete() });
        return responseError('La catégorie sélectionnée n’est plus disponible dans ton compte.', 400);
      }
      const payload = isExpense
        ? {
            amount: isCashWithdrawal ? accounting.principalAmount : accounting.expenseAmount,
            smsPrincipalAmount: accounting.principalAmount,
            smsFeeAmount: accounting.feeAmount,
            cashPocketAmount: accounting.cashReceivedAmount || accounting.principalAmount,
            categoryId,
            expenseType: effectiveExpenseType,
            projectId: effectiveExpenseType === 'project' ? projectId : '',
            date: item.date,
            time: item.time,
            note: isCashWithdrawal ? note + ' (retrait d’espèces)' : note,
            paymentMethod: item.provider,
            incomeSourceId: isCashWithdrawal ? (item.withdrawalSourceIncomeId || 'external') : incomeSourceId,
            incomeSourceName: '',
            details: item.counterparty || '',
            smsImportId,
            flowType: isCashWithdrawal ? 'cash_withdrawal' : repaymentDebtId ? 'repayment' : 'normal',
            repaymentDebtId,
            cashWithdrawalProvider: item.provider,
            externalFundingLabel: providerName + ' (solde non suivi)',
            confirmBudgetOverrun,
          }
        : {
            amount: accounting.incomeAmount,
            smsPrincipalAmount: accounting.principalAmount,
            smsFeeAmount: accounting.feeAmount,
            categoryId,
            date: item.date,
            month: item.date.slice(0, 7),
            time: item.time,
            source: providerName,
            note,
            details: item.counterparty || '',
            paymentMethod: item.provider,
            smsImportId,
            flowType: repaymentDebtId ? 'repayment_received' : 'normal',
            repaymentDebtId,
          };

      let operationResponse;
      let operationResult;
      try {
        if (effectiveScope === 'business') {
          const isCompanyCashWithdrawal = item.eventType === 'withdrawal' || item.direction === 'withdrawal';
          const businessResult = isCompanyCashWithdrawal
            ? await recordBusinessCashWithdrawal(uid, effectiveBusinessId, {
              amount: accounting.principalAmount, feeAmount: accounting.feeAmount,
              smsImportId: smsImportId,
              date: item.date, sourceAccountId: effectiveBusinessAccountId,
              destinationAccountId: effectiveBusinessDestinationAccountId, provider: item.provider,
              note, requestId: 'sms_' + ref.id,
            })
            : claim.obligationId
              ? await recordBusinessDocumentPayment(uid, effectiveBusinessId, 'obligations', claim.obligationId, {
                amount: accounting.principalAmount,
                smsImportId, smsPrincipalAmount: accounting.principalAmount, smsFeeAmount: accounting.feeAmount,
                date: item.date, accountId: effectiveBusinessAccountId,
                requestId: 'sms_' + ref.id, note, supplierId: claim.supplierId, personId: claim.personId,
                paymentMethod: item.provider,
              })
              : claim.businessInvoiceId
                ? await recordBusinessDocumentPayment(uid, effectiveBusinessId, 'invoices', claim.businessInvoiceId, {
                  amount: accounting.principalAmount,
                  smsImportId, smsPrincipalAmount: accounting.principalAmount, smsFeeAmount: accounting.feeAmount,
                  date: item.date, accountId: effectiveBusinessAccountId,
                  requestId: 'sms_' + ref.id, note, paymentMethod: item.provider,
                })
                : await createBusinessTransaction(uid, effectiveBusinessId, {
                  type: operationType,
                  amount: accounting.principalAmount,
                  smsImportId, smsPrincipalAmount: accounting.principalAmount, smsFeeAmount: accounting.feeAmount,
                  date: item.date,
                  title: note,
                  source: providerName,
                  categoryId,
                  categoryLabel: getBusinessCategoryLabel(operationType, categoryId) || categoryLabel || categoryLabels[categoryId] || (isExpense ? 'Autres dépenses professionnelles' : 'Autres revenus professionnels'),
                  accountId: effectiveBusinessAccountId,
                  paymentMethod: item.provider,
                  note, supplierId: claim.supplierId, personId: claim.personId,
                  partnerId: claim.partnerId, clientId: claim.clientId,
                  investmentName: claim.investmentName,
                  requestId: 'sms_' + ref.id,
                });
          operationResponse = { ok: true, status: 201 };
          operationResult = { ...businessResult, success: true, id: businessResult.id || businessResult.transactionId };
        } else if (claim.existingBillId) {
          const billPaymentResponse = await fetch(new URL('/api/bills/pay', request.url), {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: request.headers.get('authorization') || '' },
            body: JSON.stringify({
              billId: claim.existingBillId,
              dueDate: claim.billDueDate,
              amount: accounting.expenseAmount,
              smsImportId, smsPrincipalAmount: accounting.principalAmount, smsFeeAmount: accounting.feeAmount,
              paidDate: item.date,
              paymentSource: item.provider,
              confirmBudgetOverrun,
            }),
            cache: 'no-store',
          });
          operationResult = await billPaymentResponse.json().catch(() => ({}));
          operationResponse = { ok: billPaymentResponse.ok, status: billPaymentResponse.status };
          operationResult = {
            ...operationResult,
            id: operationResult.expenseId || null,
          };
        } else if (isExpense) {
          operationResult = await createExpenseForUser(uid, payload, {
            idempotencyKey: smsImportId,
            externalFunding: isCashWithdrawal ? item.withdrawalSourceIncomeId === 'external' : incomeSourceId === 'external',
          });
          if (operationResult.confirmationRequired) {
            await ref.update({ status: 'PENDING', processingAt: FieldValue.delete() });
            return NextResponse.json({
              success: false,
              confirmationRequired: true,
              message: operationResult.message || 'Cette dépense dépasse un budget. Confirme une seconde fois pour continuer.',
              warnings: operationResult.warnings || [],
            });
          }
          operationResponse = {
            ok: operationResult.success === true,
            status: operationResult.success === true ? 200 : 400,
          };
          operationResult = {
            ...operationResult,
            id: operationResult.expenseId || operationResult.expenseIds?.[0] || null,
          };
        } else {
          operationResponse = await fetch(new URL('/api/incomes/add', request.url), {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: request.headers.get('authorization') || '' },
            body: JSON.stringify(payload), cache: 'no-store',
          });
          operationResult = await operationResponse.json().catch(() => ({}));
        }
      } catch (error) {
        await ref.update({
          status: 'PENDING',
          lastError: String(error.message || 'NETWORK').slice(0, 180),
          processingAt: FieldValue.delete(),
        });
        return responseError(error.message || 'Connexion interrompue. Réessaie : la clé anti-doublon protège cette opération.', Number(error?.status) || 503);
      }

      if (operationResult.confirmationRequired) {
        await ref.update({ status: 'PENDING', processingAt: FieldValue.delete() });
        return NextResponse.json({
          success: false, confirmationRequired: true,
          message: operationResult.message || 'Cette dépense dépasse un budget. Confirme une seconde fois pour continuer.',
          warnings: operationResult.warnings || [],
        });
      }

      if (!operationResponse.ok || operationResult.success === false) {
        await ref.update({ status: 'PENDING', processingAt: FieldValue.delete(), lastError: String(operationResult.error || 'WRITE_FAILED').slice(0, 180) });
        return responseError(operationResult.error || 'Impossible d’enregistrer cette opération.', operationResponse.status || 500);
      }

      const alreadyPaid = Boolean(claim.existingBillId && operationResult.alreadyPaid === true);
      const operationId = operationResult.id || null;
      if (!operationId && !alreadyPaid) {
        await ref.update({ status: 'PENDING', processingAt: FieldValue.delete(), lastError: 'MISSING_OPERATION_ID' });
        return responseError('Pata n’a pas retourné l’identifiant de l’opération. Actualise et réessaie.', 500);
      }
      let billId = claim.existingBillId || '';
      if (!alreadyPaid && accounting.feeAmount > 0
        && (effectiveScope === 'business' || isIncome || isCashWithdrawal)) {
        if (effectiveScope === 'business') {
          if (!isCashWithdrawal) {
            const feeResult = await createBusinessTransaction(uid, effectiveBusinessId, {
              type: 'expense',
              amount: accounting.feeAmount,
              date: item.date,
              title: 'Frais de transaction ' + providerName,
              categoryId: 'bank_fees',
              categoryLabel: 'Frais bancaires et Mobile Money',
              accountId: effectiveBusinessAccountId,
              paymentMethod: item.provider,
              note,
              smsImportId,
              smsFeeRecord: true,
              requestId: 'sms_fee_' + ref.id,
            });
            if (feeResult?.success === false) throw new Error('Les frais Mobile Money de cette opération n’ont pas pu être comptabilisés.');
          }
          // Les frais d'un retrait professionnel sont déjà enregistrés par recordBusinessCashWithdrawal.
        } else if (isIncome || isCashWithdrawal) {
          const feeSourceId = isIncome && !repaymentDebtId
            ? operationId : String(item.withdrawalSourceIncomeId || 'external');
          await createPersonalSmsFeeExpense(uid, item, {
            incomeSourceId: feeSourceId,
            externalFunding: (!isIncome || Boolean(repaymentDebtId)) && feeSourceId === 'external',
            smsImportId,
            providerName,
          });
        }
      }

      if (billDetails) {
        try {
          billId = await createBillRecordFromSms(uid, ref.id, billDetails, item, providerName, operationId);
        } catch (billError) {
          await ref.update({
            status: 'PENDING',
            lastError: String(billError.message || 'BILL_WRITE_FAILED').slice(0, 180),
            processingAt: FieldValue.delete(),
          });
          return responseError('La sortie a été enregistrée de façon sécurisée, mais le rappel de facture doit être finalisé : ' + (billError.message || 'réessaie la confirmation.'), 503);
        }
      }
      const target = effectiveScope === 'business'
        ? '/businesses/' + encodeURIComponent(effectiveBusinessId)
        : billId ? '/bills' : (isExpense ? '/expenses?highlight=' : '/income?highlight=') + encodeURIComponent(operationId);
      await ref.update({
        status: 'CONFIRMED', operationType, categoryId, operationId, target,
        scope: effectiveScope,
        ...(effectiveScope === 'business' ? { businessId: effectiveBusinessId, businessAccountId: effectiveBusinessAccountId } : {}),
        ...(billId ? { billPayment: true, billId } : {}),
        ...(isExpense ? { expenseType: effectiveExpenseType, projectId: effectiveExpenseType === 'project' ? projectId : null } : {}),
        confirmedAt: FieldValue.serverTimestamp(), lastError: FieldValue.delete(),
      });

      const notificationResult = alreadyPaid
        ? { inAppSent: false, fcmSent: 0, webPushSent: 0, emailSent: false, skipped: 'bill_already_paid' }
        : await notifyAutomaticSmsTransaction(uid, claim.profile, {
        transactionHash: ref.id,
        direction: isExpense ? 'expense' : 'income',
        eventType: item.eventType,
        amount: item.amount,
        feeAmount: item.feeAmount,
        provider: item.provider,
        providerName,
        date: item.date,
        time: item.time,
        counterparty: item.counterparty || '',
        categoryId,
        categoryLabel: categoryLabel || categoryLabels[categoryId] || (isExpense ? 'Autres dépenses' : 'Autres revenus'),
        operationId,
        target,
      }).catch((error) => {
        console.warn('[PATA SMS CONFIRM NOTIFICATION]', uid, error.message || error);
        return { inAppSent: false, notificationError: String(error.message || 'NOTIFICATION_FAILED').slice(0, 120) };
      });
      await ref.set({ notificationStatus: notificationResult, notificationUpdatedAt: FieldValue.serverTimestamp() }, { merge: true });
      return NextResponse.json({
        success: true, operationId, target,
        ...(effectiveScope === 'business' ? { business: true, businessId: effectiveBusinessId, businessAccountId: effectiveBusinessAccountId } : {}),
        ...(billId ? { billId } : {}),
        ...(alreadyPaid ? { alreadyPaid: true } : {}),
        ...(operationResult.budgetRecommendation ? { budgetRecommendation: operationResult.budgetRecommendation } : {}),
        notifications: notificationResult,
      });
    }

    return responseError('Action d’import SMS inconnue.', 400);
  } catch (error) {
    const message = error.message || 'Import SMS impossible.';
    const status = /Premium|abonnement/i.test(message) ? 403
      : /introuvable/i.test(message) ? 404
        : /Session|token/i.test(message) ? 401 : 400;
    return responseError(message, status);
  }
}
