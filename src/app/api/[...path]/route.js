import { NextResponse } from 'next/server';
import androidVersion from '../../../../public/android-version.json';
import { createHash, createHmac, timingSafeEqual, randomBytes, randomInt, scryptSync } from 'node:crypto';
import { adminAuth, adminDb, adminMessaging } from '@/lib/firebase/admin';
import { FieldValue, FieldPath, AggregateField, Timestamp } from 'firebase-admin/firestore';
import { isNotificationUnread } from '@/lib/notifications/notificationState.mjs';
import { getNextAdminPremiumUntil, validateAdminPremiumAmount } from '@/lib/adminPremiumPolicy.mjs';
import { calculatePremiumPricing } from '@/lib/premiumPricing.mjs';
import { calculateLocalPaymentAmount, calculateServiceFee } from '@/lib/payments/ashtechPricing.mjs';
import { buildFapshiInitiatePayload } from '@/lib/payments/fapshi.mjs';
import { isFailedPaymentStatus, isPaymentClaimableStatus, isTerminalPaymentStatus, normalizePaymentStatus, readProviderPaymentStatus, resolvePaymentStatus } from '@/lib/payments/paymentStatus.mjs';
import { callSasPayApi, formatSasPayMoney, normalizeSasPayStatus, quoteSasPayPayin, quoteSasPayPayout, resolvePataPaymentProvider, roundSasPayMoney, sasPayRows, selectSasPayRate, unwrapSasPayPayload, verifySasPayWebhookSignature } from '@/lib/payments/saspay.mjs';
import { completeWithGroq } from '@/lib/ai/groqClient';
import { normalizeWebPushSubscription, webPushSubscriptionId, sendPataWebPush, isExpiredWebPushError } from '@/lib/notifications/webPush.mjs';
import { dispatchPushNotification } from '@/lib/notifications/dispatcher.mjs';
import { claimDailyRetentionSlot, claimDailyRetentionPassSlot, claimDailyNonEssentialSlot, buildCategoryAdviceNotification, buildCategoryBudgetForecastNotification, buildExpenseRecoveryNotification, buildSmallPurchaseNotification, buildUnusualSpendingNotification, claimDailySmartSlot, selectRetentionCandidates, getDoualaDateKey as getRetentionDoualaDateKey, isWithinDoualaEveningWindow, getPremiumFeatureHighlight, getInactiveFinancialAdvice } from '@/lib/notifications/retentionEngine.mjs';
import { AI_TOOLS, createExpenseForUser, updateExpenseForUser, updateExpenseOperationsDateForUser, reassignExpenseOperationsToSourceForUser, deleteExpenseOperationsForUser, deleteExpenseForUser, deleteIncomeForUser, deleteDebtForUser, executeAITool, runAutomationForUser, generateWeeklyReportForUser } from '@/lib/ai/financialTools';
import { generateAudioWithGemini } from '@/lib/ai/geminiTTS';
import { buildIncomePriorityReminder } from '@/lib/finance/incomePriorities.mjs';
import { buildIncomeBudgetRecommendation } from '@/lib/finance/incomeBudgetRecommendation.mjs';
import { buildRecurringExpenseReminders } from '@/lib/notifications/recurringExpenses.mjs';
import { sumIncomeSpendTotals, isIncomeCountedAsSource } from '@/lib/finance/incomeBalances.mjs';
import { countExpenseOperations } from '@/lib/finance/expenseOperations.mjs';
import { allocateLegacyLoanFunding } from '@/lib/finance/legacyLoanAllocation.mjs';
import { isDeviceSessionOnline } from '@/lib/security/deviceSession.mjs';
import { BUDGET_SPEND_SUMMARY_VERSION, applyBudgetSpendDelta, buildBudgetSpendSummary, getBudgetSpendAmount, normalizeBudgetSpendSummary } from '@/lib/finance/budgetSpendSummary.mjs';
import { calculateBudgetEnvelopeSpent } from '@/lib/finance/budgetPlanner.mjs';
import { chatWithGroqVision, extractBillDataWithGroqVision } from '@/lib/ai/groqVision';
import { generateImageWithPollinations } from '@/lib/ai/pollinationsImage';
import { classifyAIRequest, selectAIToolsForIntent, buildCompactAIContext } from '@/lib/ai/compactContext';
import { resolveAIReportPeriod } from '@/lib/ai/reportPeriod.mjs';
import { sanitizeNotificationReply } from '@/lib/ai/notificationFormat.mjs';
import { buildHelpKnowledgeContext } from '@/lib/ai/helpKnowledge.mjs';
import { computeGoalPlan, GOAL_LATE_PENALTY_RATE, GOAL_PENALTY_EFFECTIVE_DATE } from '@/lib/goalCalc';
import { getGoalPaymentReminder } from '@/lib/goalReminderSchedule.mjs';
import { isValidCloudinaryAvatarUrl } from '@/lib/profile/cloudinaryAvatar.mjs';
import { SUPPORT_ADMIN_EMAIL, sanitizeSupportAttachments, sanitizeSupportText, buildSupportPreview } from '@/lib/support/policy.mjs';
import { SUPPORT_AGENTS, getSupportAgent } from '@/lib/support/agents.mjs';
import { isValidSupportProfilePhotoURL } from '@/lib/support/profilePhoto.mjs';
import { processFapshiBusinessPayment, confirmAshtechBusinessPayment, failAshtechBusinessPayment } from '@/lib/business/server';
import { COTISATION_CHAT_PACK_PRICE, COTISATION_CHAT_PACK_SIZE, summarizeCotisationChatQuota, consumeCotisationChatQuota, sanitizeCotisationChatMessage, cotisationChatExpiry } from '@/lib/cotisations/chatPolicy.mjs';
import {
  sendPataEmail, welcomeEmail, savingsCreatedEmail, customAdminEmail, pinResetEmail, referralJoinedEmail, referralRewardActivatedEmail, newDeviceLoginEmail,
  getResendEmailConfigurationStatus,
  cotisationCreatedEmail, cotisationJoinedEmail, cotisationOwnerJoinedEmail, cotisationStartedEmail, cotisationTurnEmail, cotisationDueEmail, cotisationContributionPaidEmail, financialReminderEmail,
} from '@/lib/email/resend';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

/* ═══════════════════ HELPERS ═══════════════════ */

async function authenticate(request) {
  const authHeader = request.headers.get('authorization');
  if (!authHeader?.startsWith('Bearer ')) throw new Error('Token manquant.');
  return adminAuth.verifyIdToken(authHeader.slice(7));
}

function errorResponse(message, status = 400) {
  const detail = String(message || '');
  if (/requires an index|failed-precondition|index is currently building|create.*index/i.test(detail)) {
    const match = detail.match(/https:\/\/console\.firebase\.google\.com\/[^\s"'<>]+/i);
    const directLink = match?.[0]?.replace(/[),.;]+$/, '') || null;
    console.error('[PATA FIRESTORE INDEX REQUIRED]', {
      directLink,
      message: detail.slice(0, 1800),
      manualGuide: 'https://console.firebase.google.com/project/_/firestore/indexes',
    });
  }
  return NextResponse.json({ success: false, error: message }, { status });
}

function getBaseUrl(request) {
  const host = request.headers.get('x-forwarded-host') || request.headers.get('host') || '';
  const proto = request.headers.get('x-forwarded-proto') || 'https';
  return process.env.FAPSHI_WEBHOOK_URL?.replace(/\/$/, '') || `${proto}://${host}`;
}

function getPataAppUrl(request) {
  const configured = process.env.NEXT_PUBLIC_APP_URL || process.env.NEXT_PUBLIC_SITE_URL;
  if (configured) {
    try { return new URL(configured).origin; } catch { /* utiliser le domaine de la requête */ }
  }
  const host = request.headers.get('x-forwarded-host') || request.headers.get('host') || '';
  const proto = request.headers.get('x-forwarded-proto') || 'https';
  if (host) return `${proto}://${host}`;
  return getBaseUrl(request);
}


function personalizeNotification(notification,userData={}) {
 const firstName=String(userData.displayName||'').trim().split(' ').filter(Boolean)[0]?.slice(0,28)||'';
 let title=String(notification.title||'Information Pata').trim().slice(0,80);
 const body=String(notification.body||'Ouvre Pata pour consulter cette information.').trim().slice(0,220);
 if(firstName&&!title.toLocaleLowerCase('fr-FR').startsWith(firstName.toLocaleLowerCase('fr-FR')))title=(firstName+', '+title.charAt(0).toLocaleLowerCase('fr-FR')+title.slice(1)).slice(0,80);
 return {...notification,title,body};
}
function getSafeNotificationImageUrl(value) {
 if(!value)return '';
 try{const u=new URL(String(value).trim());if(u.protocol!=='https:'||u.username||u.password||String(value).length>2048)return '';return u.toString();}catch{return '';}
}

const SCHEDULED_PUSH_MIN_GAP_MS = 30 * 60 * 1000;
const SCHEDULED_PUSH_RESERVATION_TTL_MS = 2 * 60 * 1000;

function isScheduledNonUrgentPush(notification = {}) {
  const source = String(notification.source || '').trim().toLowerCase();
  return /(?:_reminder|_retention|^daily_|^smart_|^weekend|^feature_discovery|reengagement|budget_forecast|expense_recovery|small_purchase|unusual_spending|unusual_daily_spending|category_advice|bill_setup_invitation|recurring_expense|automation_issue|cotisation.*(?:due|reminder|upcoming))/.test(source);
}

async function reserveScheduledPushSlot(userRef) {
  const now = Date.now();
  const reservationId = randomBytes(12).toString('hex');
  return adminDb.runTransaction(async (transaction) => {
    const snapshot = await transaction.get(userRef);
    const profile = snapshot.exists ? snapshot.data() || {} : {};
    const lastSentAt = getStoredTimestampMs(profile.lastScheduledRetentionPushAt);
    const reservedAt = getStoredTimestampMs(profile.scheduledRetentionPushReservedAt);
    if (lastSentAt && now - lastSentAt < SCHEDULED_PUSH_MIN_GAP_MS) return { allowed: false, reason: 'minimum_gap' };
    if (reservedAt && now - reservedAt < SCHEDULED_PUSH_RESERVATION_TTL_MS) return { allowed: false, reason: 'reserved' };
    transaction.set(userRef, {
      scheduledRetentionPushReservationId: reservationId,
      scheduledRetentionPushReservedAt: new Date(now),
    }, { merge: true });
    return { allowed: true, reservationId };
  });
}

async function completeScheduledPushSlot(userRef, reservationId, delivered) {
  if (!reservationId) return;
  await adminDb.runTransaction(async (transaction) => {
    const snapshot = await transaction.get(userRef);
    if (!snapshot.exists) return;
    const profile = snapshot.data() || {};
    if (profile.scheduledRetentionPushReservationId !== reservationId) return;
    transaction.set(userRef, {
      ...(delivered ? { lastScheduledRetentionPushAt: FieldValue.serverTimestamp() } : {}),
      scheduledRetentionPushReservationId: FieldValue.delete(),
      scheduledRetentionPushReservedAt: FieldValue.delete(),
    }, { merge: true });
  }).catch((error) => console.warn('[PATA SCHEDULED PUSH SLOT]', userRef.id, error.message || error));
}

function skippedScheduledPushResult(reason = 'scheduled_push_spacing') {
  return {
    fcmSent: 0, webPushSent: 0, fcmFailed: 0, webPushFailed: 0,
    attempted: 0, failed: 0, invalidTokens: [], expiredSubscriptions: [],
    errors: [], skipped: reason,
  };
}

async function sendPataPushToUser(userRef, notification, appUrl, knownUserData = null) {
  const snap = knownUserData ? null : await userRef.get();
  const profile = knownUserData || (snap?.exists ? snap.data() : {}) || {};
  const copy = notification.personalize === false
    ? {
        ...notification,
        title: String(notification.title || 'Information Pata').trim().slice(0, 80),
        body: String(notification.body || 'Ouvre Pata pour consulter cette information.').trim().slice(0, 220),
      }
    : personalizeNotification(notification, profile);

  const scheduledPush = isScheduledNonUrgentPush(copy);
  if (scheduledPush && profile.__scheduledNotificationEmailSent === true) {
    profile.__scheduledNotificationPushBlocked = true;
    return skippedScheduledPushResult('scheduled_email_already_sent');
  }
  let scheduledReservationId = null;
  if (scheduledPush) {
    const reservation = await reserveScheduledPushSlot(userRef);
    if (!reservation.allowed) {
      profile.__scheduledNotificationPushBlocked = true;
      return skippedScheduledPushResult('scheduled_push_spacing');
    }
    scheduledReservationId = reservation.reservationId;
  }

  const tokens = Array.isArray(profile.pushTokens)
    ? [...new Set(profile.pushTokens.filter((token) => typeof token === 'string' && token.length > 20))]
    : [];
  const supportRemoteInputTokens = new Set(
    Array.isArray(profile.supportRemoteInputTokens) ? profile.supportRemoteInputTokens : []
  );
  const webPushTargets = [];
  let subscriptionsSnapshot = null;
  const knownCount = Math.max(0, Number(profile.webPushDeviceCount) || 0);

  if (knownCount > 0 || profile.notificationsEnabled === true) {
    subscriptionsSnapshot = await userRef.collection('webPushSubscriptions').get();
    for (const document of subscriptionsSnapshot.docs) {
      const data = document.data() || {};
      if (data.endpoint && data.keys?.p256dh && data.keys?.auth) {
        webPushTargets.push({
          id: document.id,
          ref: document.ref,
          subscription: {
            endpoint: data.endpoint,
            expirationTime: data.expirationTime ?? null,
            keys: data.keys,
          },
        });
      }
    }
  }

  const path = String(copy.url || copy.target || '/dashboard');
  const imageUrl = getSafeNotificationImageUrl(copy.imageUrl);
  const tag = String(copy.tag || 'pata-automatic').replace(/[^a-zA-Z0-9_-]/g, '-').slice(0, 32);
  const supportConversationId = String(copy.conversationId || '').trim().slice(0, 150);
  const nativeReplyToken = String(copy.nativeReplyToken || '').trim().slice(0, 4096);
  const supportActions = supportConversationId && path.startsWith('/support')
    ? [{ action: 'reply', title: 'Répondre' }]
    : [];

  let result;
  try {
    result = await dispatchPushNotification({
    tokens,
    subscriptions: webPushTargets,
    sendFcm: (token) => {
      const nativeSupportReply = Boolean(
        supportConversationId
          && supportRemoteInputTokens.has(token)
          && (copy.nativeReplyTokenRequired !== true || nativeReplyToken)
      );
      return adminMessaging.send({
        token,
        ...(!nativeSupportReply ? {
          notification: {
            title: copy.title,
            body: copy.body,
            ...(imageUrl ? { imageUrl } : {}),
          },
        } : {}),
        data: {
          title: copy.title,
          body: copy.body,
          url: path,
          tag,
          source: String(copy.source || 'automatic'),
          ...(supportConversationId ? { conversationId: supportConversationId } : {}),
          ...(nativeSupportReply && nativeReplyToken ? { supportReplyToken: nativeReplyToken } : {}),
          ...(imageUrl ? { imageUrl } : {}),
        },
        android: {
          priority: 'high',
          ...(!nativeSupportReply ? {
            notification: {
              channelId: 'pata_general',
              icon: 'ic_stat_pata',
              color: '#0b5c46',
              ...(imageUrl ? { imageUrl } : {}),
            },
          } : {}),
        },
        webpush: {
          headers: { TTL: '86400', Urgency: 'high' },
          notification: {
            title: copy.title,
            body: copy.body,
            icon: appUrl + '/pata-notification.svg',
            badge: appUrl + '/pata-notification-badge.svg',
            tag,
            renotify: false,
            ...(imageUrl ? { image: imageUrl } : {}),
            ...(supportActions.length ? { actions: supportActions } : {}),
          },
          fcmOptions: { link: new URL(path, appUrl).toString() },
        },
      });
    },
    sendWebPush: (entry) => sendPataWebPush(entry.subscription, {
      title: copy.title,
      body: copy.body,
      url: path,
      tag,
      imageUrl,
      conversationId: supportConversationId,
      actions: supportActions,
      source: copy.source,
    }),
    });
  } catch (error) {
    await completeScheduledPushSlot(userRef, scheduledReservationId, false);
    throw error;
  }
  if (scheduledReservationId) {
    await completeScheduledPushSlot(userRef, scheduledReservationId, result.fcmSent + result.webPushSent > 0);
  }

  if (result.invalidTokens.length) {
    await userRef.set({
      pushTokens: FieldValue.arrayRemove(...result.invalidTokens),
      supportRemoteInputTokens: FieldValue.arrayRemove(...result.invalidTokens),
    }, { merge: true }).catch(() => {});
  }
  if (result.expiredSubscriptions.length) {
    await Promise.all(result.expiredSubscriptions.map((entry) => entry.ref.delete().catch(() => {})));
  }
  if (result.invalidTokens.length || result.expiredSubscriptions.length) {
    const [fresh, count] = await Promise.all([
      userRef.get().catch(() => null),
      userRef.collection('webPushSubscriptions').count().get().catch(() => null),
    ]);
    const remainingTokens = Array.isArray(fresh?.data()?.pushTokens)
      ? fresh.data().pushTokens.filter((token) => typeof token === 'string' && token.length > 20)
      : [];
    const countValue = Number(count?.data()?.count);
    const webCount = Number.isFinite(countValue)
      ? countValue
      : Math.max(0, (subscriptionsSnapshot?.size || knownCount) - result.expiredSubscriptions.length);
    await userRef.set({
      webPushDeviceCount: webCount,
      notificationsEnabled: remainingTokens.length + webCount > 0,
      notificationsUpdatedAt: FieldValue.serverTimestamp(),
    }, { merge: true }).catch(() => {});
  }
  if (result.fcmSent + result.webPushSent > 0) {
    await userRef.set({
      lastPushAcceptedAt: FieldValue.serverTimestamp(),
      lastPushErrorCode: FieldValue.delete(),
      lastPushErrorAt: FieldValue.delete(),
    }, { merge: true }).catch(() => {});
  } else if (result.attempted > 0 && result.failed > 0) {
    await userRef.set({
      lastPushErrorCode: 'push/delivery-failed',
      lastPushErrorAt: FieldValue.serverTimestamp(),
    }, { merge: true }).catch(() => {});
  }
  for (const error of result.errors) {
    console.warn('[PATA AUTOMATIC PUSH]', userRef.id, error.channel, error.code);
  }
  return result;
}


function getStoredTimestampMs(value) {
  if (value?.toDate) return value.toDate().getTime();
  if (value instanceof Date) return value.getTime();
  if (typeof value === 'number') return value;
  const parsed = value ? new Date(value).getTime() : 0;
  return Number.isFinite(parsed) ? parsed : 0;
}

async function claimScheduledRetentionSlot(userRef, dateKey, notificationKey, passNumber = 1) {
  // Un seul rappel financier par passage : le total reste plafonné à deux.
  // Les trois créneaux de rétention en journée sont dans un autre compteur.
  return adminDb.runTransaction(async (transaction) => {
    const snapshot = await transaction.get(userRef);
    const profile = snapshot.exists ? snapshot.data() || {} : {};
    const retentionClaim = claimDailyRetentionPassSlot({
      date: profile.dailyRetentionDate,
      count: profile.dailyRetentionCount,
      keys: profile.dailyRetentionKeys,
      pass1Date: profile.dailyRetentionPass1Date,
      pass1Count: profile.dailyRetentionPass1Count,
      pass1Keys: profile.dailyRetentionPass1Keys,
      pass2Date: profile.dailyRetentionPass2Date,
      pass2Count: profile.dailyRetentionPass2Count,
      pass2Keys: profile.dailyRetentionPass2Keys,
    }, dateKey, notificationKey, passNumber);
    if (!retentionClaim.allowed) return retentionClaim;

    const passField = Number(passNumber) === 2 ? '2' : '1';
    transaction.set(userRef, {
      dailyRetentionDate: retentionClaim.state.date,
      dailyRetentionCount: retentionClaim.state.count,
      dailyRetentionKeys: retentionClaim.state.keys,
      ['dailyRetentionPass' + passField + 'Date']: dateKey,
      ['dailyRetentionPass' + passField + 'Count']: retentionClaim.state['pass' + passField + 'Count'],
      ['dailyRetentionPass' + passField + 'Keys']: retentionClaim.state['pass' + passField + 'Keys'],
      dailyRetentionUpdatedAt: FieldValue.serverTimestamp(),
    }, { merge: true });
    return retentionClaim;
  });
}

async function claimScheduledSpecialSlot(userRef, dateKey, notificationKey) {
  return adminDb.runTransaction(async (transaction) => {
    const snapshot = await transaction.get(userRef);
    const profile = snapshot.exists ? snapshot.data() || {} : {};
    const claim = claimDailyNonEssentialSlot({
      date: profile.dailyNonEssentialDate,
      count: profile.dailyNonEssentialCount,
      keys: profile.dailyNonEssentialKeys,
      lastAt: getStoredTimestampMs(profile.dailyNonEssentialLastAt),
    }, dateKey, notificationKey);
    if (!claim.allowed) return claim;
    transaction.set(userRef, {
      dailyNonEssentialDate: claim.state.date,
      dailyNonEssentialCount: claim.state.count,
      dailyNonEssentialKeys: claim.state.keys,
      dailyNonEssentialLastAt: new Date(claim.state.lastAt),
      dailyNonEssentialUpdatedAt: FieldValue.serverTimestamp(),
    }, { merge: true });
    return claim;
  });
}

async function persistAutomaticNotificationDelivery(userRef, userData, notificationId, notification, delivery = {}) {
  const uid = userRef.id;
  const logId = createHash('sha256').update(uid + ':' + notificationId).digest('hex');
  const notificationRef = userRef.collection('notifications').doc(notificationId);
  const logRef = adminDb.collection('notificationDeliveryLogs').doc(logId);
  const target = String(notification.target || notification.url || '/dashboard');
  const source = String(notification.source || 'automatic_retention');
  const pushSent = Math.max(0, Number(delivery.pushSent) || 0);
  const emailSent = delivery.emailSent === true;
  const now = FieldValue.serverTimestamp();
  const notificationData = {
    title: String(notification.title || 'Information Pata').slice(0, 80),
    body: String(notification.body || '').slice(0, 500),
    target,
    source,
    date: String(delivery.date || getRetentionDoualaDateKey()),
    delivered: pushSent,
    pushSent,
    emailSent,
    trackingLogId: logId,
    read: false,
    readAt: null,
    createdAt: now,
  };
  const logData = {
    uid,
    displayName: String(userData.displayName || 'Utilisateur').slice(0, 100),
    email: String(userData.email || '').slice(0, 160),
    notificationId,
    title: notificationData.title,
    body: notificationData.body,
    target,
    source,
    categoryId: String(notification.categoryId || ''),
    date: notificationData.date,
    priority: Number(delivery.priority) || 0,
    pushSent,
    emailSent,
    channels: { inApp: true, push: pushSent > 0, email: emailSent },
    inAppStored: true,
    read: false,
    readAt: null,
    createdAt: now,
    updatedAt: now,
  };
  const batch = adminDb.batch();
  batch.set(notificationRef, notificationData, { merge: true });
  batch.set(logRef, logData, { merge: true });
  await batch.commit();
  return logId;
}

async function sendScheduledNotificationEmail({ to, subject, html, idempotencyKey }) {
  const recipient = String(to || '').trim();
  const key = String(idempotencyKey || '').trim().slice(0, 180);
  if (!recipient.includes('@') || !key || !String(subject || '').trim() || !html) return false;

  // Le quota e-mail suit le jour UTC du fournisseur afin d'éviter un double
  // quota autour de minuit au Cameroun. Les horaires d'envoi restent Africa/Douala.
  // Les e-mails transactionnels de sécurité et de paiement gardent leur propre voie.
  const dateKey = new Date().toISOString().slice(0, 10);
  const quotaRef = adminDb.collection('notificationEmailDailyQuotas').doc(dateKey);
  const reservation = await adminDb.runTransaction(async (transaction) => {
    const snapshot = await transaction.get(quotaRef);
    const data = snapshot.exists ? snapshot.data() || {} : {};
    const keys = Array.isArray(data.idempotencyKeys) ? data.idempotencyKeys.map(String) : [];
    const count = Math.max(0, Number(data.count) || 0);
    if (keys.includes(key)) return { allowed: true, duplicate: true };
    if (count >= 100) return { allowed: false, reason: 'daily_email_limit' };
    transaction.set(quotaRef, {
      date: dateKey,
      count: count + 1,
      idempotencyKeys: [...keys, key].slice(-100),
      updatedAt: FieldValue.serverTimestamp(),
    }, { merge: true });
    return { allowed: true, duplicate: false };
  });
  if (!reservation.allowed) {
    if (reservation.reason === 'daily_email_limit') console.warn('[PATA NOTIFICATION EMAIL] Daily limit of 100 reached for', dateKey);
    return false;
  }

  try {
    // Un nouvel essai avec la même clé peut reprendre un envoi déjà réservé.
    // Resend reçoit la même clé d’idempotence et ne crée pas un second message.
    await sendPataEmail({ to: recipient, subject, html, idempotencyKey: key });
    return true;
  } catch (error) {
    // Seule une réservation créée par cette tentative peut être libérée.
    if (!reservation.duplicate) {
      await adminDb.runTransaction(async (transaction) => {
        const snapshot = await transaction.get(quotaRef);
        if (!snapshot.exists) return;
        const data = snapshot.data() || {};
        const keys = Array.isArray(data.idempotencyKeys) ? data.idempotencyKeys.map(String) : [];
        if (!keys.includes(key)) return;
        transaction.set(quotaRef, {
          count: Math.max(0, (Number(data.count) || 0) - 1),
          idempotencyKeys: keys.filter((entry) => entry !== key),
          updatedAt: FieldValue.serverTimestamp(),
        }, { merge: true });
      }).catch((releaseError) => console.warn('[PATA NOTIFICATION EMAIL QUOTA RELEASE]', releaseError.message || releaseError));
    }
    throw error;
  }
}

async function sendRetentionEmailFallback({ userData, title, body, target, category = '', amount = null, budgetAmount = null, idempotencyKey }) {
  const email = String(userData?.email || '').trim();
  if (userData?.__scheduledNotificationPushBlocked === true || userData?.__scheduledNotificationEmailSent === true) return false;
  if (userData?.emailRemindersEnabled === false || !email.includes('@')) return false;
  try {
    const sent = await sendScheduledNotificationEmail({
      to: email,
      subject: String(title || 'Un point sur tes finances').slice(0, 140),
      html: financialReminderEmail({
        name: userData.displayName,
        headline: title,
        message: body,
        category,
        amount,
        budgetAmount,
        targetUrl: target || '/dashboard',
      }),
      idempotencyKey,
    });
    if (sent) userData.__scheduledNotificationEmailSent = true;
    return sent;
  } catch (error) {
    console.warn('[PATA RETENTION EMAIL]', error.message || error);
    return false;
  }
}


function addDateKeyDays(dateKey, days) {
  const date = new Date(String(dateKey || '') + 'T12:00:00.000Z');
  if (Number.isNaN(date.getTime())) return '';
  date.setUTCDate(date.getUTCDate() + Number(days || 0));
  return date.toISOString().slice(0, 10);
}

function getWeekendRangeForDate(dateKey) {
  const date = new Date(String(dateKey || '') + 'T12:00:00.000Z');
  if (Number.isNaN(date.getTime())) throw new Error('Date de week-end invalide.');
  const weekday = date.getUTCDay();
  const daysSinceFriday = (weekday + 2) % 7;
  const startDate = addDateKeyDays(dateKey, -daysSinceFriday);
  return {
    startDate,
    endDate: addDateKeyDays(startDate, 2),
    isCurrentWeekend: weekday === 5 || weekday === 6 || weekday === 0,
  };
}

async function getWeekendFinancialSummary(userRef, dateKey) {
  const range = getWeekendRangeForDate(dateKey);
  const [expensesSnapshot, incomesSnapshot] = await Promise.all([
    userRef.collection('expenses')
      .where('date', '>=', range.startDate).where('date', '<=', range.endDate).get(),
    userRef.collection('incomes')
      .where('date', '>=', range.startDate).where('date', '<=', range.endDate).get(),
  ]);
  const expenses = expensesSnapshot.docs.map((doc) => ({ id: doc.id, ...doc.data() }))
    .filter((item) => !item.neutralFlow);
  const incomes = incomesSnapshot.docs.map((doc) => ({ id: doc.id, ...doc.data() }))
    .filter(isIncomeCountedAsSource);
  const expenseTotal = expenses.reduce((sum, item) => sum + (Number(item.amount) || 0), 0);
  const incomeTotal = incomes.reduce((sum, item) => sum + (Number(item.amount) || 0), 0);
  const byCategory = new Map();
  const byDay = new Map();
  expenses.forEach((item) => {
    const categoryId = String(item.categoryId || 'other');
    byCategory.set(categoryId, (byCategory.get(categoryId) || 0) + (Number(item.amount) || 0));
    const day = String(item.date || '');
    const row = byDay.get(day) || { date: day, amount: 0, expenses: [] };
    row.amount += Number(item.amount) || 0;
    row.expenses.push(item);
    byDay.set(day, row);
  });
  return {
    ...range,
    expenseTotal,
    incomeTotal,
    net: incomeTotal - expenseTotal,
    expenseCount: countExpenseOperations(expenses),
    incomeCount: incomes.length,
    byCategory: [...byCategory.entries()]
      .map(([categoryId, amount]) => ({ categoryId, amount }))
      .sort((a, b) => b.amount - a.amount),
    byDay: [...byDay.values()]
      .map(({ expenses: dayExpenses, ...day }) => ({
        ...day,
        count: countExpenseOperations(dayExpenses),
      }))
      .sort((a, b) => a.date.localeCompare(b.date)),
  };
}


function normalizeDebtSearchName(value) {
  return String(value || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .toLocaleLowerCase('fr-FR').replace(/\s+/g, ' ').trim().slice(0, 100);
}

async function handleDebtUserSearch(request) {
  try {
    const { uid } = await authenticate(request);
    const url = new URL(request.url);
    const rawQuery = String(url.searchParams.get('q') || '').trim();
    const searchName = normalizeDebtSearchName(rawQuery);
    if (searchName.length < 3) return NextResponse.json({ success: true, users: [] });
    const snapshot = await adminDb.collection('userDirectory')
      .orderBy('searchName')
      .startAt(searchName)
      .endAt(searchName + '\uf8ff')
      .limit(8)
      .get();
    const users = snapshot.docs
      .filter((document) => document.id !== uid)
      .map((document) => {
        const data = document.data() || {};
        const photoURL = typeof data.photoURL === 'string' && data.photoURL.startsWith('https://res.cloudinary.com/')
          ? data.photoURL.slice(0, 2048) : '';
        return { uid: document.id, displayName: String(data.displayName || '').trim().slice(0, 100), photoURL };
      })
      .filter((item) => item.displayName);
    return NextResponse.json({ success: true, users });
  } catch (error) {
    return errorResponse(error.message || 'Recherche des comptes Pata indisponible.', 401);
  }
}

async function createLinkedDebtRequest(request, requesterUid, sourceDebtId, targetUid, kind) {
  const cleanTargetUid = String(targetUid || '').trim().slice(0, 150);
  if (!cleanTargetUid || cleanTargetUid === requesterUid || cleanTargetUid.includes('/')
    || !['borrowed', 'lent'].includes(kind)) return { status: 'not_linked' };
  const users = adminDb.collection('users');
  const requesterRef = users.doc(requesterUid);
  const recipientRef = users.doc(cleanTargetUid);
  const sourceDebtRef = requesterRef.collection('debts').doc(sourceDebtId);
  const requestId = createHash('sha256').update(requesterUid + ':' + sourceDebtId).digest('hex').slice(0, 40);
  const requestRef = recipientRef.collection('debtRequests').doc(requestId);
  const result = await adminDb.runTransaction(async (transaction) => {
    const [requesterSnap, recipientSnap, debtSnap, existingSnap] = await Promise.all([
      transaction.get(requesterRef), transaction.get(recipientRef),
      transaction.get(sourceDebtRef), transaction.get(requestRef),
    ]);
    if (!requesterSnap.exists || !recipientSnap.exists || !debtSnap.exists) return { status: 'account_unavailable' };
    if (existingSnap.exists) return { status: String(existingSnap.data()?.status || 'pending'), requestId };
    const requester = requesterSnap.data() || {};
    const debt = debtSnap.data() || {};
    if (debt.counterpartyUid && debt.counterpartyUid !== cleanTargetUid) return { status: 'already_linked' };
    const month = getDoualaMonthKey();
    const premium = isPremiumAccount(requester);
    const currentCount = requester.linkedDebtRequestMonth === month
      ? Math.max(0, Number(requester.linkedDebtRequestCount) || 0) : 0;
    if (!premium && currentCount >= 2) return { status: 'quota_reached' };
    const requesterName = String(requester.displayName || 'Un utilisateur Pata').trim().slice(0, 100);
    const requestData = {
      type: 'new_debt',
      kind,
      status: 'pending',
      requesterUid,
      requesterName,
      sourceDebtId,
      person: String(debt.person || '').slice(0, 100),
      amount: Math.max(0, Number(debt.amount) || 0),
      remaining: Math.max(0, Number(debt.remaining) || 0),
      dueDate: String(debt.dueDate || ''),
      date: getDoualaToday(),
      createdAt: FieldValue.serverTimestamp(),
    };
    transaction.create(requestRef, requestData);
    transaction.update(sourceDebtRef, {
      counterpartyUid: cleanTargetUid,
      counterpartyName: String((recipientSnap.data() || {}).displayName || '').slice(0, 100),
      linkStatus: 'pending',
      requestId,
      updatedAt: FieldValue.serverTimestamp(),
    });
    if (!premium) transaction.update(requesterRef, {
      linkedDebtRequestMonth: month,
      linkedDebtRequestCount: currentCount + 1,
    });
    return {
      status: 'pending', requestId, recipientProfile: recipientSnap.data() || {},
      requesterName, amount: requestData.amount, kind,
    };
  });

  if (result.status === 'pending' && result.recipientProfile) {
    const title = 'Nouvelle demande de dette';
    const action = kind === 'borrowed' ? 'déclare avoir emprunté auprès de toi' : 'déclare t’avoir prêté';
    const body = result.requesterName + ' ' + action + ' ' + Number(result.amount).toLocaleString('fr-FR') + ' FCFA. Ouvre Pata pour vérifier et répondre.';
    try {
      await recipientRef.collection('notifications').doc('debt-request-' + requestId).set({
        title, body, target: '/debts', date: getDoualaToday(),
        source: 'debt_request', read: false, readAt: null,
        createdAt: FieldValue.serverTimestamp(),
      }, { merge: true });
      await sendPataPushToUser(recipientRef, {
        title, body, url: '/debts',
        tag: 'pata-debt-request-' + requestId,
        source: 'debt_request',
      }, getPataAppUrl(request), result.recipientProfile);
    } catch (notificationError) {
      console.warn('[PATA DEBT REQUEST NOTIFICATION]', notificationError.message || notificationError);
    }
  }
  return { status: result.status, requestId: result.requestId || null };
}

async function notifyDebtRequestRecipient(request, targetUid, requestId, title, body, source = 'debt_request') {
  const targetRef = adminDb.collection('users').doc(String(targetUid || ''));
  const notification = {
    title, body, target: '/debts', date: getDoualaToday(),
    source, read: false, readAt: null,
    createdAt: FieldValue.serverTimestamp(),
  };
  await targetRef.collection('notifications').doc('debt-request-' + requestId).set(notification, { merge: true });
  await sendPataPushToUser(targetRef, {
    title, body, url: '/debts',
    tag: 'pata-debt-request-' + requestId,
    source,
  }, getPataAppUrl(request));
}

async function handleDebtRequestsList(request) {
  try {
    const { uid } = await authenticate(request);
    const snapshot = await adminDb.collection('users').doc(uid).collection('debtRequests')
      .where('status', '==', 'pending').limit(30).get();
    const requests = snapshot.docs.map((document) => ({
      id: document.id,
      ...serializeAdminValue(document.data()),
    }));
    requests.sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
    return NextResponse.json({ success: true, requests });
  } catch (error) {
    return errorResponse(error.message || 'Impossible de charger les demandes.', 401);
  }
}

async function handleDebtRequestRespond(request) {
  try {
    const { uid } = await authenticate(request);
    const body = await request.json();
    const requestId = String(body.requestId || '').trim().slice(0, 150);
    const decision = String(body.decision || '').trim();
    if (!requestId || requestId.includes('/') || !['accept', 'reject'].includes(decision)) {
      return errorResponse('Demande ou décision invalide.', 400);
    }
    const recipientRef = adminDb.collection('users').doc(uid);
    const requestRef = recipientRef.collection('debtRequests').doc(requestId);
    const result = await adminDb.runTransaction(async (transaction) => {
      const requestSnap = await transaction.get(requestRef);
      if (!requestSnap.exists) throw new Error('Cette demande n’existe plus.');
      const requestData = requestSnap.data() || {};
      if (requestData.status !== 'pending') throw new Error('Cette demande a déjà été traitée.');
      const requesterUid = String(requestData.requesterUid || '');
      if (!requesterUid || requesterUid === uid || requesterUid.includes('/')) throw new Error('Les informations de cette demande sont invalides.');
      const requesterRef = adminDb.collection('users').doc(requesterUid);

      if (requestData.type === 'repayment') {
        const sourceDebtId = String(requestData.sourceDebtId || '');
        const targetDebtId = String(requestData.targetDebtId || '');
        const repaymentExpenseIds = Array.isArray(requestData.repaymentExpenseIds) && requestData.repaymentExpenseIds.length
          ? requestData.repaymentExpenseIds.map((value) => String(value || ''))
          : [String(requestData.repaymentExpenseId || '')];
        if (!sourceDebtId || !targetDebtId || !repaymentExpenseIds.length
          || sourceDebtId.includes('/') || targetDebtId.includes('/')
          || repaymentExpenseIds.some((id) => !id || id.includes('/'))) {
          throw new Error('Les informations du remboursement sont incomplètes.');
        }
        const sourceDebtRef = requesterRef.collection('debts').doc(sourceDebtId);
        const targetDebtRef = recipientRef.collection('debts').doc(targetDebtId);
        const expenseRefs = repaymentExpenseIds.map((id) => requesterRef.collection('expenses').doc(id));
        const expenseMonth = String(requestData.date || getDoualaToday()).slice(0, 7);
        const budgetSummaryRef = requesterRef.collection('budgetSpendSummaries').doc(expenseMonth);
        const [recipientSnap, requesterSnap, sourceDebtSnap, targetDebtSnap, budgetSummarySnap, ...expenseSnaps] = await Promise.all([
          transaction.get(recipientRef), transaction.get(requesterRef),
          transaction.get(sourceDebtRef), transaction.get(targetDebtRef),
          decision === 'accept' ? transaction.get(budgetSummaryRef) : Promise.resolve(null),
          ...expenseRefs.map((ref) => transaction.get(ref)),
        ]);
        if (!recipientSnap.exists || !requesterSnap.exists || !sourceDebtSnap.exists || !targetDebtSnap.exists || expenseSnaps.some((snap) => !snap.exists)) {
          throw new Error('Une dette ou une opération liée n’existe plus.');
        }
        const sourceDebt = sourceDebtSnap.data() || {};
        const targetDebt = targetDebtSnap.data() || {};
        const expenseRows = expenseSnaps.map((snap) => snap.data() || {});
        if (sourceDebt.type !== 'i_owe' || targetDebt.type !== 'owed_to_me'
          || sourceDebt.counterpartyUid !== uid || targetDebt.counterpartyUid !== requesterUid
          || sourceDebt.peerDebtId !== targetDebtId || targetDebt.peerDebtId !== sourceDebtId
          || expenseRows.some((expense) => expense.pendingConfirmation !== true || expense.debtRequestId !== requestId)) {
          throw new Error('Les deux dettes ne sont plus associées ou ce remboursement a déjà été traité.');
        }
        if (decision === 'reject') {
          transaction.update(requestRef, { status: 'rejected', rejectedAt: FieldValue.serverTimestamp() });
          expenseRefs.forEach((expenseRef) => transaction.delete(expenseRef));

          // Les dépenses en attente ont déjà réduit les soldes disponibles.
          // Si le remboursement est refusé et supprimé, rétablis ces montants
          // dans le résumé du profil du demandeur.
          const requesterData = requesterSnap.data() || {};
          if (requesterData.incomeSpentTotalsVersion === 1) {
            const totals = { ...(requesterData.incomeSpentTotals || {}) };
            expenseRows.forEach((expense) => {
              const incomeId = String(expense.incomeSourceId || '');
              const amount = Math.max(0, Number(expense.amount) || 0);
              if (incomeId && incomeId !== 'external' && !incomeId.includes('/')) {
                totals[incomeId] = Math.max(0, (Number(totals[incomeId]) || 0) - amount);
              }
            });
            transaction.set(requesterRef, {
              incomeSpentTotals: totals,
              incomeSpentTotalsVersion: 1,
              incomeSpentTotalsUpdatedAt: FieldValue.serverTimestamp(),
            }, { merge: true });
          }
          return {
            requestType: 'repayment',
            status: 'rejected',
            requesterRef,
            requesterProfile: requesterSnap.data() || {},
            amount: Number(requestData.amount) || 0,
          };
        }

        const amount = Math.round(Number(requestData.amount));
        const sourceRemaining = Math.max(0, Number(sourceDebt.remaining) || 0);
        const targetRemaining = Math.max(0, Number(targetDebt.remaining) || 0);
        if (!Number.isSafeInteger(amount) || amount <= 0 || amount > sourceRemaining || amount > targetRemaining) {
          throw new Error('Le montant à confirmer dépasse le solde restant de la dette.');
        }
        if (Math.abs(sourceRemaining - targetRemaining) > 1) throw new Error('Les soldes des deux côtés ne correspondent plus. Contacte le support avant de confirmer.');
        const remaining = Math.max(0, sourceRemaining - amount);
        const date = /^\d{4}-\d{2}-\d{2}$/.test(String(requestData.date || '')) ? requestData.date : getDoualaToday();
        const today = getDoualaToday();
        const dueDate = String(sourceDebt.dueDate || targetDebt.dueDate || '');
        const nextStatus = remaining <= 0 ? 'paid' : dueDate && dueDate < today ? 'late' : 'partial';
        const completed = remaining <= 0;
        const incomeRef = recipientRef.collection('incomes').doc();
        const requesterName = String(requestData.requesterName || sourceDebt.person || 'Utilisateur Pata').slice(0, 100);
        const month = date.slice(0, 7);
        const repaymentSource = 'Remboursement reçu · ' + requesterName;

        if (budgetSummarySnap?.exists && Number(budgetSummarySnap.data()?.version) === BUDGET_SPEND_SUMMARY_VERSION) {
          let budgetSummary = normalizeBudgetSpendSummary(budgetSummarySnap.data(), month);
          for (const expense of expenseRows) {
            budgetSummary = applyBudgetSpendDelta(budgetSummary, {
              ...expense,
              neutralFlow: false,
              expenseType: expense.expenseType || 'consumption',
            }, 1);
          }
          transaction.set(budgetSummaryRef, {
            ...budgetSummary,
            updatedAt: FieldValue.serverTimestamp(),
          });
        }

        transaction.update(sourceDebtRef, { remaining, status: nextStatus, updatedAt: FieldValue.serverTimestamp() });
        transaction.update(targetDebtRef, { remaining, status: nextStatus, updatedAt: FieldValue.serverTimestamp() });
        transaction.create(sourceDebtRef.collection('repayments').doc(), {
          date, amount, transactionId: repaymentExpenseIds[0], source: 'linked_confirmation', confirmedByUid: uid,
        });
        transaction.create(targetDebtRef.collection('repayments').doc(), {
          date, amount, transactionId: incomeRef.id, source: 'linked_confirmation', confirmedByUid: uid,
        });
        expenseRefs.forEach((expenseRef) => transaction.update(expenseRef, {
          neutralFlow: false,
          status: 'confirmed',
          pendingConfirmation: false,
          confirmedAt: FieldValue.serverTimestamp(),
          confirmationMessage: 'Remboursement confirmé par le créancier.',
          updatedAt: FieldValue.serverTimestamp(),
        }));
        transaction.create(incomeRef, {
          amount,
          source: repaymentSource,
          categoryId: 'debt_repayment_received',
          month,
          date,
          note: 'Remboursement confirmé entre comptes Pata.',
          flowType: 'repayment_received',
          neutralFlow: false,
          person: requesterName,
          repaymentDebtId: targetDebtId,
          linkedDebtId: sourceDebtId,
          createdAt: FieldValue.serverTimestamp(),
        });

        const currentMonth = getDoualaMonthKey();
        const debtorStats = normalizeMonthlyStatsForMonth(requesterSnap.data()?.monthlyStats || {}, currentMonth);
        const creditorStats = normalizeMonthlyStatsForMonth(recipientSnap.data()?.monthlyStats || {}, currentMonth);
        debtorStats.expenses = (Number(debtorStats.expenses) || 0) + 1;
        creditorStats.incomes = (Number(creditorStats.incomes) || 0) + 1;
        debtorStats.lastResetMonth = currentMonth;
        creditorStats.lastResetMonth = currentMonth;
        transaction.set(requesterRef, {
          monthlyStats: debtorStats,
          lifetimeExpenseAmount: FieldValue.increment(amount),
          lifetimeExpenseCount: FieldValue.increment(1),
          ...(completed ? { activeDebtCount: FieldValue.increment(-1) } : {}),
        }, { merge: true });
        transaction.set(recipientRef, {
          monthlyStats: creditorStats,
          lifetimeIncomeAmount: FieldValue.increment(amount),
          lifetimeIncomeCount: FieldValue.increment(1),
          ...(completed ? { activeDebtCount: FieldValue.increment(-1) } : {}),
        }, { merge: true });
        transaction.update(requestRef, {
          status: 'accepted',
          acceptedAt: FieldValue.serverTimestamp(),
          confirmedIncomeId: incomeRef.id,
        });
        return {
          requestType: 'repayment',
          status: 'accepted',
          requesterRef,
          requesterProfile: requesterSnap.data() || {},
          amount,
        };
      }

      if (requestData.type !== 'new_debt') throw new Error('Type de demande non pris en charge.');
      const sourceDebtId = String(requestData.sourceDebtId || '');
      if (!sourceDebtId || sourceDebtId.includes('/')) throw new Error('Identifiant de dette invalide.');
      const sourceDebtRef = requesterRef.collection('debts').doc(sourceDebtId);
      const [recipientSnap, requesterSnap, sourceDebtSnap] = await Promise.all([
        transaction.get(recipientRef), transaction.get(requesterRef), transaction.get(sourceDebtRef),
      ]);
      if (!recipientSnap.exists || !requesterSnap.exists || !sourceDebtSnap.exists) {
        throw new Error('Un des comptes ou la dette liée n’existe plus.');
      }
      const sourceDebt = sourceDebtSnap.data() || {};
      if (sourceDebt.counterpartyUid !== uid || sourceDebt.linkStatus !== 'pending') {
        throw new Error('Cette dette n’attend plus de confirmation.');
      }
      if (decision === 'reject') {
        transaction.update(requestRef, { status: 'rejected', rejectedAt: FieldValue.serverTimestamp() });
        transaction.update(sourceDebtRef, { linkStatus: 'rejected', updatedAt: FieldValue.serverTimestamp() });
        return {
          requestType: 'new_debt',
          status: 'rejected', requesterRef, requesterProfile: requesterSnap.data() || {},
          requesterName: String(requestData.requesterName || 'Un utilisateur Pata'),
        };
      }
      const kind = requestData.kind;
      if (!['borrowed', 'lent'].includes(kind)) throw new Error('Sens de la dette invalide.');
      const amount = Math.max(0, Number(sourceDebt.amount) || Number(requestData.amount) || 0);
      const remaining = Math.min(amount, Math.max(0, Number(sourceDebt.remaining) || Number(requestData.remaining) || 0));
      if (!Number.isSafeInteger(amount) || amount <= 0 || remaining <= 0) throw new Error('Le montant restant de cette dette n’est plus valide.');
      const requesterName = String(requestData.requesterName || 'Utilisateur Pata').slice(0, 100);
      const date = getDoualaToday();
      const mirrorDebtRef = recipientRef.collection('debts').doc('linked_' + requestId.slice(0, 32));
      const ledgerCollection = kind === 'borrowed' ? 'expenses' : 'incomes';
      const ledgerRef = recipientRef.collection(ledgerCollection).doc('linked_' + requestId.slice(0, 32));
      const dueDate = String(sourceDebt.dueDate || requestData.dueDate || '');
      const status = String(sourceDebt.status || 'active');
      transaction.create(mirrorDebtRef, {
        type: kind === 'borrowed' ? 'owed_to_me' : 'i_owe',
        person: requesterName,
        amount,
        remaining,
        ...(kind === 'lent' ? { availableAsFunding: true } : {}),
        createdAt: FieldValue.serverTimestamp(),
        dueDate,
        status,
        note: 'Dette liée à un autre compte Pata.',
        transactionId: ledgerRef.id,
        counterpartyUid: requesterUid,
        counterpartyName: requesterName,
        linkedDebtId: sourceDebtId,
        peerDebtId: sourceDebtId,
        linkStatus: 'accepted',
      });
      if (kind === 'borrowed') {
        transaction.create(ledgerRef, {
          amount,
          categoryId: 'loan_given',
          note: 'Prêt confirmé entre utilisateurs Pata.',
          date,
          incomeSourceId: 'external',
          incomeSourceName: 'Prêt entre utilisateurs Pata',
          expenseType: 'consumption',
          flowType: 'loan_given',
          neutralFlow: true,
          person: requesterName,
          phone: null,
          dueDate,
          debtId: mirrorDebtRef.id,
          linkedDebtId: sourceDebtId,
          createdAt: FieldValue.serverTimestamp(),
        });
      } else {
        transaction.create(ledgerRef, {
          amount,
          source: requesterName,
          categoryId: 'debt_borrowed',
          month: date.slice(0, 7),
          date,
          note: 'Dette confirmée entre utilisateurs Pata.',
          flowType: 'debt_borrowed',
          neutralFlow: false,
          availableAsFunding: true,
          person: requesterName,
          phone: null,
          dueDate,
          debtId: mirrorDebtRef.id,
          linkedDebtId: sourceDebtId,
          createdAt: FieldValue.serverTimestamp(),
        });
      }
      transaction.update(sourceDebtRef, {
        linkStatus: 'accepted',
        peerDebtId: mirrorDebtRef.id,
        linkedAt: FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp(),
      });
      transaction.update(requestRef, {
        status: 'accepted',
        acceptedAt: FieldValue.serverTimestamp(),
        mirrorDebtId: mirrorDebtRef.id,
      });
      if (kind === 'lent') {
        const currentMonth = getDoualaMonthKey();
        const borrowerStats = normalizeMonthlyStatsForMonth(recipientSnap.data()?.monthlyStats || {}, currentMonth);
        borrowerStats.incomes = (Number(borrowerStats.incomes) || 0) + 1;
        borrowerStats.lastResetMonth = currentMonth;
        transaction.set(recipientRef, {
          monthlyStats: borrowerStats,
          lifetimeIncomeAmount: FieldValue.increment(amount),
          lifetimeIncomeCount: FieldValue.increment(1),
          activeDebtCount: FieldValue.increment(1),
        }, { merge: true });
      } else {
        transaction.set(recipientRef, { activeDebtCount: FieldValue.increment(1) }, { merge: true });
      }
      return {
        requestType: 'new_debt',
        status: 'accepted', requesterRef, requesterProfile: requesterSnap.data() || {},
        requesterName, amount, dueDate,
      };
    });

    let title = '';
    let bodyText = '';
    if (result.requestType === 'repayment') {
      title = result.status === 'accepted' ? 'Remboursement confirmé' : 'Remboursement non confirmé';
      bodyText = result.status === 'accepted'
        ? 'Le remboursement de ' + Number(result.amount).toLocaleString('fr-FR') + ' FCFA a été confirmé. Les soldes des deux comptes ont été mis à jour.'
        : 'Le remboursement déclaré n’a pas été confirmé. Le solde de la dette reste inchangé.';
    } else {
      title = result.status === 'accepted' ? 'Dette confirmée' : 'Demande de dette refusée';
      bodyText = result.status === 'accepted'
        ? 'Ta demande a été acceptée. La dette correspondante a été ajoutée automatiquement dans les deux comptes.'
        : 'La personne concernée n’a pas confirmé cette dette. Ton enregistrement personnel reste disponible dans Pata.';
    }
    try {
      await result.requesterRef.collection('notifications').doc('debt-response-' + requestId).set({
        title, body: bodyText, target: '/debts', date: getDoualaToday(),
        source: 'debt_request_response', read: false, readAt: null,
        createdAt: FieldValue.serverTimestamp(),
      }, { merge: true });
      await sendPataPushToUser(result.requesterRef, {
        title, body: bodyText, url: '/debts',
        tag: 'pata-debt-response-' + requestId,
        source: 'debt_request_response',
      }, getPataAppUrl(request), result.requesterProfile);
    } catch (notificationError) {
      console.warn('[PATA DEBT RESPONSE NOTIFICATION]', notificationError.message || notificationError);
    }
    return NextResponse.json({ success: true, status: result.status });
  } catch (error) {
    const message = error.message || 'Impossible de traiter cette demande.';
    return errorResponse(message, /n’existe|n'existe|déjà|invalide|montant|attend|pris en charge|sens|soldes|associées|associées|correspondent|incomplètes/i.test(message) ? 400 : 500);
  }
}

/* ═══════════════════ GESTION DES QUOTAS & SÉCURITÉ ═══════════════════ */

const PLAN_LIMITS = {
  FREE: {
    expenses: 60,
    incomes: 2,
    budgets: 2,
    goals: 1,
    vitalForecasts: 1,
    durationForecasts: 1,
    dailyAI: 3,
  },
};


/* ═══════════════════ PAIEMENTS INTERNATIONAUX UNIFIÉS ═══════════════════ */

const DEFAULT_ASHTECH_MERCHANT_USER_ID = 'ASHTECH63564017';
const ASHTECH_COUNTRY_CACHE_MS = 10 * 60 * 1000;

function getAshtechPaymentConfig() {
  const apiKey = String(process.env.ASTECH_API || '').trim();
  if (!apiKey) throw new Error('Le service de paiement international n’est pas encore configuré.');
  const baseUrl = String(process.env.ASHTECH_API_BASE_URL || 'https://ashtechpay.com').trim().replace(/\/+$/, '');
  let parsed;
  try { parsed = new URL(baseUrl); } catch { throw new Error('Adresse du service de paiement invalide.'); }
  if (parsed.protocol !== 'https:') throw new Error('Le service de paiement doit utiliser HTTPS.');
  const merchantUserId = String(process.env.ASHTECH_MERCHANT_USER_ID || DEFAULT_ASHTECH_MERCHANT_USER_ID).trim();
  if (!merchantUserId || /[\u0000-\u001F\u007F]/.test(merchantUserId)) throw new Error('Identifiant marchand invalide.');
  return { apiKey, baseUrl, merchantUserId };
}

async function callAshtechPaymentApi(endpoint, method = 'GET', body) {
  const config = getAshtechPaymentConfig();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12000);
  try {
    const response = await fetch(config.baseUrl + endpoint, {
      method,
      headers: {
        Authorization: 'Bearer ' + config.apiKey,
        Accept: 'application/json',
        'Content-Type': 'application/json',
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
      signal: controller.signal,
      cache: 'no-store',
    });
    const raw = await response.text();
    let data = {};
    try { data = raw ? JSON.parse(raw) : {}; } catch { data = { message: raw.slice(0, 400) }; }
    return { ok: response.ok, status: response.status, data };
  } catch (error) {
    if (error?.name === 'AbortError') throw new Error('Le service de paiement ne répond pas. Réessaie dans quelques instants.');
    throw error;
  } finally { clearTimeout(timer); }
}

function normalizeAshtechPayload(payload) {
  if (payload?.data && typeof payload.data === 'object' && !Array.isArray(payload.data)) return payload.data;
  return payload || {};
}

async function loadAshtechPaymentCountries() {
  const cacheRef = adminDb.collection('platformSettings').doc('ashtechCountries');
  try {
    const cached = await cacheRef.get();
    const value = cached.exists ? cached.data() || {} : {};
    const age = Date.now() - Number(value.updatedAtMs || 0);
    if (Array.isArray(value.countries) && value.countries.length && age >= 0 && age < ASHTECH_COUNTRY_CACHE_MS) {
      return value.countries;
    }
  } catch (error) { console.warn('[PATA PAYMENT CATALOG CACHE]', error?.message || error); }

  const result = await callAshtechPaymentApi('/v1/countries');
  if (!result.ok) throw new Error(result.data?.message || 'Impossible de charger les pays de paiement.');
  const normalized = normalizeAshtechPayload(result.data);
  const raw = Array.isArray(result.data) ? result.data
    : Array.isArray(normalized?.countries) ? normalized.countries
    : Array.isArray(normalized?.data) ? normalized.data
    : [];
  const countries = raw.map((row) => ({
    code: String(row?.code || row?.country_code || '').trim().toUpperCase(),
    name: String(row?.name || row?.country_name || row?.code || '').trim(),
    currency: String(row?.currency || '').trim().toUpperCase(),
    operators: Array.isArray(row?.operators)
      ? row.operators.map((item) => String(typeof item === 'string' ? item : item?.name || item?.operator || '').trim()).filter(Boolean)
      : [],
  })).filter((item) => /^[A-Z]{2}$/.test(item.code) && item.name && /^[A-Z]{3}$/.test(item.currency) && item.operators.length);
  if (!countries.length) throw new Error('Aucun pays de paiement n’est actuellement disponible.');
  try {
    await cacheRef.set({ countries, updatedAtMs: Date.now(), updatedAt: FieldValue.serverTimestamp() }, { merge: true });
  } catch (error) { console.warn('[PATA PAYMENT CATALOG SAVE]', error?.message || error); }
  return countries;
}

async function loadCurrentXafRates() {
  const cacheRef = adminDb.collection('platformSettings').doc('paymentExchangeRatesXAF');
  try {
    const cached = await cacheRef.get();
    const value = cached.exists ? cached.data() || {} : {};
    const nextUpdate = Number(value.timeNextUpdateUnix || 0) * 1000;
    if (value.rates && value.rates.XAF === 1 && nextUpdate > Date.now() + 5 * 60 * 1000) {
      return { rates: value.rates, updatedAt: value.updatedAt || null, timeNextUpdateUnix: value.timeNextUpdateUnix || null };
    }
  } catch (error) { console.warn('[PATA PAYMENT FX CACHE]', error?.message || error); }

  const response = await fetch('https://open.er-api.com/v6/latest/XAF', {
    cache: 'no-store',
    signal: AbortSignal.timeout(9000),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || data.result !== 'success' || !data.rates || !Number.isFinite(Number(data.rates.USD))) {
    throw new Error('Les taux de change ne sont pas disponibles. Réessaie plus tard.');
  }
  const rates = { ...data.rates, XAF: 1 };
  const timeNextUpdateUnix = Number(data.time_next_update_unix) || Math.floor(Date.now() / 1000) + 86400;
  const result = { rates, updatedAt: data.time_last_update_utc || new Date().toISOString(), timeNextUpdateUnix };
  try {
    await cacheRef.set({ ...result, updatedAtMs: Date.now(), savedAt: FieldValue.serverTimestamp() }, { merge: true });
  } catch (error) { console.warn('[PATA PAYMENT FX SAVE]', error?.message || error); }
  return result;
}

const SASPAY_CATALOG_CACHE_MS = 5 * 60 * 1000;
const SASPAY_COUNTRY_DIAL_CODES = {
  BJ:'229', BF:'226', CI:'225', CM:'237', CF:'236', CG:'242', CD:'243', GA:'241',
  GH:'233', GN:'224', GW:'245', KE:'254', ML:'223', NE:'227', NG:'234', RW:'250',
  SN:'221', TD:'235', TG:'228', UG:'256', TZ:'255', GM:'220', LR:'231', SL:'232',
};

function getSasPayPhone(phone, countryCode) {
  const raw = String(phone || '').trim().replace(/[\s().-]/g, '');
  const dialCode = SASPAY_COUNTRY_DIAL_CODES[String(countryCode || '').toUpperCase()] || '';
  if (!raw || !dialCode) throw new Error('Numéro ou pays de paiement invalide.');
  if (raw.startsWith('+')) return raw;
  if (raw.startsWith(dialCode)) return '+' + raw;
  return '+' + dialCode + raw.replace(/^0+/, '');
}

function getSasPayRecipientMsisdn(phone, countryCode) {
  const international = getSasPayPhone(phone, countryCode).replace(/^\+/, '');
  const dialCode = SASPAY_COUNTRY_DIAL_CODES[String(countryCode || '').toUpperCase()] || '';
  return international.startsWith(dialCode) ? international.slice(dialCode.length) : international;
}

function getPaymentProviderForCountry(countryCode) {
  return resolvePataPaymentProvider(countryCode);
}

async function loadSasPayMerchantCatalog(force = false) {
  const cacheRef = adminDb.collection('platformSettings').doc('saspayMerchantCatalog');
  if (!force) {
    const cached = await cacheRef.get().catch(() => null);
    const data = cached?.exists ? cached.data() || {} : {};
    if (Array.isArray(data.countries) && Array.isArray(data.rates)
      && Date.now() - Number(data.updatedAtMs || 0) < SASPAY_CATALOG_CACHE_MS) return data;
  }
  if (!String(process.env.SAAS_PAY_API || process.env.SASPAY_API_KEY || '').trim()) {
    return { countries: [], rates: [], updatedAtMs: Date.now() };
  }
  const [countryResponse, networkResponse, rateResponse] = await Promise.all([
    callSasPayApi('/countries/'),
    callSasPayApi('/networks/'),
    callSasPayApi('/pricing/my-rates/'),
  ]);
  for (const response of [countryResponse, networkResponse, rateResponse]) {
    if (!response.ok) throw new Error(response.data?.message || 'Le catalogue de paiement SasPay est indisponible.');
  }
  const rawCountries = sasPayRows(countryResponse.data);
  const rawNetworks = sasPayRows(networkResponse.data);
  const rates = sasPayRows(rateResponse.data);
  const countryById = new Map(rawCountries.map((country) => [String(country.id), country]));
  const countryNetworkMap = new Map();
  for (const network of rawNetworks) {
    if (network?.is_active === false) continue;
    const country = countryById.get(String(network.country));
    if (!country) continue;
    const code = String(country.iso_code || '').toUpperCase();
    const networkCode = String(network.code || '').toLowerCase();
    const rate = selectSasPayRate(rates, code, networkCode);
    if (!rate?.payin?.available) continue;
    if (!countryNetworkMap.has(code)) countryNetworkMap.set(code, { country, operators: [], operatorCodes: {} });
    const item = countryNetworkMap.get(code);
    item.operators.push(String(network.name || rate.network_name || networkCode));
    item.operatorCodes[String(network.name || rate.network_name || networkCode)] = networkCode;
  }
  const countries = [...countryNetworkMap.values()].map(({ country, operators, operatorCodes }) => ({
    code: String(country.iso_code).toUpperCase(),
    name: String(country.name || country.iso_code),
    currency: String(country.default_currency || '').toUpperCase(),
    operators: [...new Set(operators)],
    operatorCodes,
    provider: 'SASPAY',
  })).filter((item) => /^[A-Z]{2}$/.test(item.code) && /^[A-Z]{3}$/.test(item.currency) && item.operators.length);
  const result = { countries, rates, updatedAtMs: Date.now() };
  await cacheRef.set({ ...result, updatedAt: FieldValue.serverTimestamp() }, { merge: true }).catch((error) =>
    console.warn('[PATA SASPAY CATALOG CACHE]', error?.message || error));
  return result;
}

async function getSasPayRate(countryCode, networkCode, refresh = false) {
  const catalog = await loadSasPayMerchantCatalog(refresh);
  const rate = selectSasPayRate(catalog.rates, countryCode, networkCode);
  if (!rate) throw new Error('Le tarif de ce réseau n’est pas disponible sur ton compte marchand.');
  return rate;
}

function getAshtechPaymentFeeRates(countryCode) {
  const rates = {
    BJ: { payin: 4, payout: 4 },
    BF: { payin: 5, payout: 4 },
    CF: { payin: 5.5, payout: 4 },
    CG: { payin: 6, payout: 5 },
    CI: { payin: 4.5, payout: 3.9 },
    GA: { payin: 4.5, payout: 4 },
    GW: { payin: 5, payout: 5 },
    ML: { payin: 5, payout: 3.5 },
    NE: { payin: 5.5, payout: 3.5 },
    CD: { payin: 5, payout: 5 },
    SN: { payin: 3.5, payout: 3.5 },
    TG: { payin: 5, payout: 5 },
    TD: { payin: 6.5, payout: null },
  };
  return rates[String(countryCode || '').toUpperCase()] || null;
}

function getPataPayoutProviderFeeXaf(countryCode, amountXAF) {
  const provider = getPaymentProviderForCountry(countryCode);
  if (provider === 'FAPSHI') return 0;
  if (provider === 'ASHTECH') {
    const entry = getAshtechPaymentFeeRates(countryCode);
    if (!entry || !Number.isFinite(Number(entry.payout))) throw new Error('Le tarif de retrait de ce pays n’est pas disponible.');
    return Math.round(Number(amountXAF) * Number(entry.payout) / 100);
  }
  throw new Error('Le tarif de retrait SasPay doit être calculé à partir du réseau du bénéficiaire.');
}

function normalizePayoutDestinationInput(raw = {}) {
  const countryCode = String(raw.countryCode || '').trim().toUpperCase();
  const currency = String(raw.currency || '').trim().toUpperCase();
  const operator = String(raw.operator || '').trim().slice(0, 100);
  const operatorCode = String(raw.operatorCode || '').trim().toLowerCase().slice(0, 60);
  const phone = String(raw.phone || '').replace(/[^0-9+]/g, '');
  if (!/^[A-Z]{2}$/.test(countryCode) || !/^[A-Z]{3}$/.test(currency) || !operator || phone.replace(/\D/g, '').length < 7) {
    throw new Error('Renseigne le pays, le réseau et un numéro de réception valide.');
  }
  const provider = getPaymentProviderForCountry(countryCode);
  let medium = '';
  if (provider === 'FAPSHI') {
    if (countryCode !== 'CM' || currency !== 'XAF') throw new Error('Le moyen de retrait au Cameroun est invalide.');
    const normalized = (operator + ' ' + operatorCode).toLowerCase();
    if (/orange/.test(normalized)) medium = 'orange money';
    else if (/mtn/.test(normalized)) medium = 'mobile money';
    else throw new Error('Choisis MTN Mobile Money ou Orange Money pour le Cameroun.');
  }
  return { countryCode, currency, operator, operatorCode: operatorCode || operator.toLowerCase(), phone, provider, medium };
}

async function validatePayoutDestination(raw) {
  const destination = normalizePayoutDestinationInput(raw);
  if (destination.provider === 'SASPAY') {
    const rate = await getSasPayRate(destination.countryCode, destination.operatorCode);
    if (!rate.payout?.available) throw new Error('Ce réseau ne permet pas de recevoir des retraits.');
    const sample = Math.max(100, Number(rate.payout.tiers?.[0]?.min_amount) || 100);
    quoteSasPayPayout(sample, rate.payout);
  } else if (destination.provider === 'ASHTECH') {
    const rates = getAshtechPaymentFeeRates(destination.countryCode);
    if (!rates || !Number.isFinite(Number(rates.payout))) throw new Error('Les frais de retrait de ce pays ne sont pas configurés.');
  }
  return destination;
}

async function calculateWithdrawalReserve(amountXAF, rawDestination) {
  const destination = await validatePayoutDestination(rawDestination);
  const amount = Math.round(Number(amountXAF));
  if (!Number.isSafeInteger(amount) || amount < 1) throw new Error('Montant de retrait invalide.');
  if (destination.provider === 'FAPSHI') {
    return { destination, providerFeeXAF: 0, payoutRequestAmountLocal: amount, payoutCurrency: 'XAF', reserveXAF: 0 };
  }
  if (destination.provider === 'ASHTECH') {
    const rates = getAshtechPaymentFeeRates(destination.countryCode);
    const providerFeeXAF = Math.ceil(amount * Number(rates.payout) / 100);
    return { destination, providerFeeXAF, payoutRequestAmountLocal: amount, payoutCurrency: destination.currency, reserveXAF: providerFeeXAF, feeRate: Number(rates.payout) };
  }
  const fx = await loadCurrentXafRates();
  const rateXafToLocal = Number(fx.rates?.[destination.currency] || 0);
  if (!Number.isFinite(rateXafToLocal) || rateXafToLocal <= 0) throw new Error('Le taux de change pour ce retrait est indisponible.');
  const targetLocal = calculateLocalPaymentAmount(amount, rateXafToLocal);
  const pricing = await getSasPayRate(destination.countryCode, destination.operatorCode);
  if (!pricing.payout?.available) throw new Error('Ce réseau ne permet pas les retraits.');
  const quote = quoteSasPayPayout(targetLocal, pricing.payout);
  const reserveXAF = Math.ceil(quote.reserveAmount / rateXafToLocal);
  return {
    destination, providerFeeXAF: reserveXAF,
    payoutRequestAmountLocal: quote.requestAmount, payoutCurrency: destination.currency,
    payoutTargetAmountLocal: quote.recipientAmount, payoutMerchantDebitLocal: quote.merchantDebit,
    payoutFeeLocal: quote.providerFee, payoutFeeMode: quote.mode, rateXafToLocal, reserveXAF,
  };
}

async function calculateSasPayPayoutQuote(amountXAF, destination) {
  const countryCode = String(destination?.countryCode || '').toUpperCase();
  const currency = String(destination?.currency || '').toUpperCase();
  const networkCode = String(destination?.operatorCode || destination?.networkCode || '').toLowerCase();
  const rateXafToLocal = Number((await loadCurrentXafRates()).rates?.[currency] || 0);
  if (!/^[A-Z]{2}$/.test(countryCode) || !/^[A-Z]{3}$/.test(currency) || !networkCode
    || !Number.isFinite(rateXafToLocal) || rateXafToLocal <= 0) {
    throw new Error('Définis un pays, un réseau et un numéro de retrait valides.');
  }
  const pricing = await getSasPayRate(countryCode, networkCode);
  if (!pricing.payout?.available) throw new Error('Ce réseau ne permet pas de recevoir des retraits.');
  const targetLocal = calculateLocalPaymentAmount(Math.round(Number(amountXAF)), rateXafToLocal);
  const quote = quoteSasPayPayout(targetLocal, pricing.payout);
  return {
    provider: 'SASPAY', countryCode, currency, networkCode,
    targetAmountXAF: Math.round(Number(amountXAF)),
    targetAmountLocal: targetLocal,
    requestAmountLocal: quote.requestAmount,
    providerFeeLocal: quote.providerFee,
    merchantDebitLocal: quote.merchantDebit,
    providerFeeXAF: Math.ceil(quote.reserveAmount / rateXafToLocal),
    rateXafToLocal,
    feeChargeMode: quote.mode,
  };
}

async function createSasPayPayment(request, options) {
  const { uid, kind, amountXAF, countryCode, currency, operator, operatorCode, phone, details = {}, onPrepared } = options || {};
  const requestedNetXAF = Math.round(Number(amountXAF));
  const selectedCountry = String(countryCode || '').toUpperCase();
  const selectedCurrency = String(currency || '').toUpperCase();
  const selectedNetwork = String(operatorCode || '').toLowerCase();
  if (!uid || !['wallet', 'goal', 'cotisation'].includes(kind) || !Number.isSafeInteger(requestedNetXAF) || requestedNetXAF < 1) {
    throw new Error('Les informations du paiement SasPay sont invalides.');
  }
  const catalog = await loadSasPayMerchantCatalog();
  const country = catalog.countries.find((item) => item.code === selectedCountry && item.currency === selectedCurrency);
  if (!country || !country.operatorCodes || !Object.values(country.operatorCodes).includes(selectedNetwork)) {
    throw new Error('Le pays ou le réseau sélectionné n’est plus disponible.');
  }
  const payinRate = selectSasPayRate(catalog.rates, selectedCountry, selectedNetwork);
  if (!payinRate?.payin?.available) throw new Error('Ce réseau ne permet pas les encaissements.');
  const fx = await loadCurrentXafRates();
  const xafToLocal = Number(fx.rates?.[selectedCurrency] || 0);
  if (!Number.isFinite(xafToLocal) || xafToLocal <= 0) throw new Error('Le taux de conversion de ce pays est indisponible.');
  const targetLocal = calculateLocalPaymentAmount(requestedNetXAF, xafToLocal);
  const quote = quoteSasPayPayin(targetLocal, payinRate.payin);
  const userSnap = await adminDb.collection('users').doc(uid).get();
  const user = userSnap.exists ? userSnap.data() || {} : {};
  const reference = 'SPY-' + Date.now().toString(36).toUpperCase() + '-' + randomBytes(9).toString('hex').toUpperCase();
  const localRef = adminDb.collection('saspayTransactions').doc(reference);
  const initialRecord = {
    reference, userId: uid, kind, ...details,
    status: 'INITIATING', provider: 'SASPAY',
    countryCode: selectedCountry, currency: selectedCurrency, networkCode: selectedNetwork,
    networkName: payinRate.network_name || operator,
    phone: String(phone || '').replace(/\D/g, ''),
    amountXAF: requestedNetXAF, requestedAmountLocal: quote.requestAmount,
    chargedAmountLocal: quote.chargedAmount, expectedNetAmountLocal: quote.receivedAmount,
    providerPayinFeeLocal: quote.providerFee,
    providerPayinFeeXAF: Math.ceil(quote.providerFee / xafToLocal),
    pataAmountXAF: Number(details.pataFeeXAF) || 0,
    rateXafToLocal: xafToLocal, feeChargeMode: quote.mode,
    createdAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp(),
  };
  await localRef.create(initialRecord);
  try {
    if (typeof onPrepared === 'function') await onPrepared(reference, initialRecord);
    const body = {
      amount: formatSasPayMoney(quote.requestAmount),
      currency: selectedCurrency,
      country: selectedCountry,
      description: String(details.description || (kind === 'wallet' ? 'Recharge portefeuille Pata' : kind === 'goal' ? 'Versement vers une épargne Pata' : 'Cotisation Pata')).slice(0, 120),
      customer: {
        email: String(user.email || uid + '@pata.local'),
        first_name: String(user.displayName || 'Client').trim().split(/\s+/)[0].slice(0, 50),
        last_name: String(user.displayName || '').trim().split(/\s+/).slice(1).join(' ').slice(0, 50),
        phone: getSasPayPhone(phone, selectedCountry),
      },
      network: selectedNetwork,
      notify_url: getPataAppUrl(request) + '/api/payments/saspay/webhook',
    };
    const providerResponse = await callSasPayApi('/payments/softpay/', {
      method: 'POST', body, idempotencyKey: reference,
    });
    const data = unwrapSasPayPayload(providerResponse.data) || {};
    if (!providerResponse.ok || !data.id) {
      const rawStatus = data.status || data.payment_status || data.state || null;
      const providerStatus = readProviderPaymentStatus(data);
      const transient = providerResponse.status >= 500 || providerResponse.status === 429;
      const terminalStatus = isFailedPaymentStatus(providerStatus)
        ? providerStatus
        : !providerResponse.ok && !transient ? 'FAILED' : 'UNKNOWN';
      await localRef.set({
        status: isFailedPaymentStatus(terminalStatus) ? 'PENDING' : terminalStatus,
        providerStatus: rawStatus,
        providerMessage: String(data.message || 'Le prestataire n’a pas fourni de référence exploitable.').slice(0, 350),
        providerCode: String(data.code || '').slice(0, 80),
        providerResponse: JSON.stringify(data).slice(0, 1800),
        updatedAt: FieldValue.serverTimestamp(),
      }, { merge: true });
      if (isFailedPaymentStatus(terminalStatus)) {
        await markSasPayPaymentFailed(reference, data.message || 'Le prestataire n’a pas accepté le paiement.', terminalStatus);
        return { success: true, reference, status: terminalStatus, amountXAF: requestedNetXAF, grossAmount: quote.chargedAmount, currency: selectedCurrency, checkoutUrl: null };
      }
      return {
        success: true, reference, status: terminalStatus,
        amountXAF: requestedNetXAF, grossAmount: quote.chargedAmount,
        currency: selectedCurrency, checkoutUrl: data.checkout_url || null,
      };
    }
    const rawSasPayStatus = data.status || data.payment_status || data.state || '';
    const status = data.otp_required === true || normalizePaymentStatus(rawSasPayStatus) === 'OTP_REQUIRED'
      ? 'OTP_REQUIRED' : readProviderPaymentStatus(data);
    // Never save a provider's initial "success" as final until the dedicated
    // verify endpoint has confirmed the exact provider transaction.
    await localRef.set({
      status: status === 'CONFIRMED' || isFailedPaymentStatus(status) ? 'PENDING' : status,
      providerStatus: rawSasPayStatus || null,
      providerTransactionId: String(data.id),
      checkoutUrl: String(data.checkout_url || ''),
      instructions: String(data.instructions || ''),
      providerResponse: JSON.stringify(data).slice(0, 1800),
      updatedAt: FieldValue.serverTimestamp(),
    }, { merge: true });

    if (isFailedPaymentStatus(status)) {
      await markSasPayPaymentFailed(reference, data.message || 'Le prestataire a arrêté le paiement.', status);
      return {
        success: true, reference, transId: reference, status,
        amountXAF: requestedNetXAF, grossAmount: quote.chargedAmount,
        providerFee: quote.providerFee, currency: selectedCurrency,
        countryName: country.name, checkoutUrl: data.checkout_url || null,
        instructions: data.instructions || null,
      };
    }

    if (status === 'CONFIRMED') {
      const checked = await callSasPayApi('/payments/' + encodeURIComponent(String(data.id)) + '/verify/');
      if (checked.ok) {
        const verified = unwrapSasPayPayload(checked.data) || {};
        const verifiedStatus = readProviderPaymentStatus(verified);
        if (verifiedStatus === 'CONFIRMED') {
          const applied = await applySasPayPayment(reference, verified);
          return {
            success: true, reference, transId: reference, status: applied.status,
            amountXAF: requestedNetXAF, grossAmount: quote.chargedAmount,
            providerFee: quote.providerFee, currency: selectedCurrency,
            countryName: country.name, checkoutUrl: data.checkout_url || null,
            instructions: data.instructions || null,
          };
        }
        if (isFailedPaymentStatus(verifiedStatus)) {
          await markSasPayPaymentFailed(reference, verified.message || 'Le prestataire a arrêté le paiement.', verifiedStatus);
          return {
            success: true, reference, transId: reference, status: verifiedStatus,
            amountXAF: requestedNetXAF, grossAmount: quote.chargedAmount,
            providerFee: quote.providerFee, currency: selectedCurrency,
            countryName: country.name, checkoutUrl: data.checkout_url || null,
            instructions: data.instructions || null,
          };
        }
      }
    }

    return {
      success: true, reference, transId: reference, status: status === 'CONFIRMED' ? 'PENDING' : status,
      amountXAF: requestedNetXAF, grossAmount: quote.chargedAmount,
      providerFee: quote.providerFee, currency: selectedCurrency,
      countryName: country.name, checkoutUrl: data.checkout_url || null,
      instructions: data.instructions || null,
    };
  } catch (error) {
    await localRef.set({ status: 'FAILED', providerMessage: String(error.message || 'Paiement non initialisé.').slice(0, 350), failedAt: FieldValue.serverTimestamp() }, { merge: true }).catch(() => {});
    throw error;
  }
}

async function markSasPayPaymentFailed(reference, reason = 'Paiement refusé.', requestedStatus = 'FAILED') {
  const localRef = adminDb.collection('saspayTransactions').doc(String(reference));
  const snapshot = await localRef.get();
  if (!snapshot.exists || isTerminalPaymentStatus(snapshot.data()?.status)) return;
  const payment = snapshot.data() || {};
  const normalized = normalizePaymentStatus(requestedStatus);
  const status = ['FAILED', 'CANCELLED', 'EXPIRED'].includes(normalized) ? normalized : 'FAILED';
  const timestampField = status === 'CANCELLED' ? 'cancelledAt' : status === 'EXPIRED' ? 'expiredAt' : 'failedAt';
  await localRef.set({
    status,
    providerStatus: requestedStatus,
    providerMessage: String(reason || 'Paiement refusé.').slice(0, 350),
    [timestampField]: FieldValue.serverTimestamp(),
    updatedAt: FieldValue.serverTimestamp(),
  }, { merge: true });
  if (payment.kind === 'wallet') {
    await adminDb.collection('deposits').doc(reference).set({
      status, providerStatus: requestedStatus, [timestampField]: FieldValue.serverTimestamp(),
    }, { merge: true });
  }
  if (payment.kind === 'goal') {
    await adminDb.collection('goalDirectPayments').doc(reference).set({
      status, providerStatus: requestedStatus, [timestampField]: FieldValue.serverTimestamp(),
    }, { merge: true });
  }
  if (payment.kind === 'cotisation') await releaseCotisationPayment(reference, status).catch(() => {});
}

async function applySasPayPayment(reference, providerData) {
  const paymentRef = adminDb.collection('saspayTransactions').doc(String(reference));
  const snapshot = await paymentRef.get();
  if (!snapshot.exists) throw new Error('Paiement SasPay introuvable.');
  const payment = snapshot.data() || {};
  if (isTerminalPaymentStatus(payment.status)) return { status: normalizePaymentStatus(payment.status), duplicate: true };
  const status = readProviderPaymentStatus(providerData);
  if (status !== 'CONFIRMED') {
    if (isFailedPaymentStatus(status)) await markSasPayPaymentFailed(reference, providerData?.message || 'Le paiement n’a pas abouti.', status);
    return { status };
  }
  const providerId = String(providerData?.id || providerData?.payment_id || payment.providerTransactionId || '');
  if (!providerId || providerId !== String(payment.providerTransactionId || '')) throw new Error('Identifiant de paiement SasPay incohérent.');
  const currency = String(providerData?.currency || payment.currency || '').toUpperCase();
  if (currency && currency !== String(payment.currency || '').toUpperCase()) throw new Error('La devise confirmée ne correspond pas au paiement.');
  const received = Number(providerData?.net_amount ?? providerData?.amount ?? payment.expectedNetAmountLocal);
  if (Number.isFinite(received) && Math.round(received * 100) < Math.round(Number(payment.expectedNetAmountLocal || 0) * 100)) {
    throw new Error('Le montant net confirmé est inférieur au montant attendu.');
  }
  if (payment.kind === 'wallet') {
    const depositRef = adminDb.collection('deposits').doc(reference);
    const userRef = adminDb.collection('users').doc(payment.userId);
    await adminDb.runTransaction(async (transaction) => {
      const [fresh, depositSnap, userSnap] = await Promise.all([
        transaction.get(paymentRef), transaction.get(depositRef), transaction.get(userRef),
      ]);
      if (!fresh.exists || fresh.data()?.status === 'CONFIRMED') return;
      if (!depositSnap.exists || !userSnap.exists || isTerminalPaymentStatus(depositSnap.data()?.status)) throw new Error('Recharge ou profil introuvable.');
      transaction.update(userRef, { balance: (Number(userSnap.data()?.balance) || 0) + Number(depositSnap.data()?.amount || 0) });
      transaction.update(depositRef, { status: 'CONFIRMED', confirmedAt: FieldValue.serverTimestamp() });
      transaction.update(paymentRef, { status: 'CONFIRMED', confirmedAt: FieldValue.serverTimestamp(), providerStatus: providerData.status, updatedAt: FieldValue.serverTimestamp() });
    });
  } else if (payment.kind === 'goal') {
    const directRef = adminDb.collection('goalDirectPayments').doc(reference);
    const goalRef = adminDb.collection('users').doc(payment.userId).collection('goals').doc(payment.goalId);
    const depositRef = goalRef.collection('deposits').doc(reference);
    await adminDb.runTransaction(async (transaction) => {
      const [fresh, directSnap, goalSnap, depositSnap] = await Promise.all([
        transaction.get(paymentRef), transaction.get(directRef), transaction.get(goalRef), transaction.get(depositRef),
      ]);
      if (!fresh.exists || fresh.data()?.status === 'CONFIRMED') return;
      if (!directSnap.exists || directSnap.data()?.status !== 'PENDING' || !goalSnap.exists) throw new Error('Objectif ou paiement introuvable.');
      if (!depositSnap.exists) transaction.create(depositRef, {
        amount: Number(directSnap.data()?.amount || 0), date: getDoualaDateKey(),
        source: 'mobile_money', paymentReference: reference, createdAt: FieldValue.serverTimestamp(),
      });
      const currentGoal = goalSnap.data() || {};
      transaction.update(goalRef, {
        payoutReserveXAF: Math.max((Number(currentGoal.payoutReserveXAF) || 0) + (Number(directSnap.data()?.payoutReserveXAF) || 0), Number(directSnap.data()?.payoutReserveTotalXAF) || 0),
        ...(directSnap.data()?.payoutDestination ? { payoutDestination: directSnap.data()?.payoutDestination } : {}),
      });
      transaction.update(directRef, { status: 'CONFIRMED', confirmedAt: FieldValue.serverTimestamp() });
      transaction.update(paymentRef, { status: 'CONFIRMED', providerStatus: providerData.status, confirmedAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp() });
    });
  } else if (payment.kind === 'cotisation') {
    const confirmation = await confirmCotisationPayment(reference);
    if (!confirmation?.confirmed) throw new Error('La cotisation confirmée par SasPay n’a pas pu être enregistrée.');
    await paymentRef.set({ status: 'CONFIRMED', providerStatus: providerData.status, confirmedAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp() }, { merge: true });
  } else {
    throw new Error('Type de paiement SasPay inconnu.');
  }
  return { status: 'CONFIRMED' };
}

async function handleSasPayPaymentWebhook(request) {
  try {
    const rawBody = await request.text();
    const secret = String(process.env.SAAS_PAY_WEBHOOK_SECRET || '').trim();
    const timestamp = request.headers.get('x-webhook-timestamp') || '';
    const signature = request.headers.get('x-webhook-signature') || '';
    if (!verifySasPayWebhookSignature({ rawBody, timestamp, signature, secret })) {
      return NextResponse.json({ received: false }, { status: 401 });
    }
    const body = JSON.parse(rawBody);
    const event = String(body.event || '').toLowerCase();
    const data = body.data || {};
    const providerId = String(data.id || data.payout_id || '').trim();
    if (!providerId) return NextResponse.json({ received: true, ignored: true });

    const paymentQuery = await adminDb.collection('saspayTransactions').where('providerTransactionId', '==', providerId).limit(1).get();
    if (!paymentQuery.empty) {
      const paymentDoc = paymentQuery.docs[0];
      if (event === 'transaction.success' || event === 'payment.completed') {
        const checked = await callSasPayApi('/payments/' + encodeURIComponent(providerId) + '/verify/');
        if (!checked.ok) return NextResponse.json({ received: true, deferred: true });
        const verified = unwrapSasPayPayload(checked.data) || {};
        await applySasPayPayment(paymentDoc.id, verified);
      } else if (['transaction.failed', 'transaction.cancelled', 'transaction.expired', 'payment.failed', 'payment.cancelled', 'payment.expired'].includes(event)) {
        const terminalStatus = event.includes('cancel') ? 'CANCELLED' : event.includes('expir') ? 'EXPIRED' : 'FAILED';
        await markSasPayPaymentFailed(paymentDoc.id, data.message || 'Le paiement a été arrêté par le prestataire.', terminalStatus);
      }
      return NextResponse.json({ received: true });
    }

    const payoutQuery = await adminDb.collection('withdrawalRequests').where('saspayPayoutId', '==', providerId).limit(1).get();
    if (payoutQuery.empty) return NextResponse.json({ received: true, ignored: true });
    const payoutDoc = payoutQuery.docs[0];
    const payout = { ...payoutDoc.data(), requestId: payoutDoc.id };
    if (['PAID', 'FAILED', 'REJECTED'].includes(payout.status)) return NextResponse.json({ received: true, status: payout.status });
    if (['transaction.success', 'payout.completed', 'payout.success'].includes(event)) {
      const checked = await callSasPayApi('/payouts/' + encodeURIComponent(providerId) + '/verify/');
      if (!checked.ok) return NextResponse.json({ received: true, deferred: true });
      const verified = unwrapSasPayPayload(checked.data) || {};
      if (normalizeSasPayStatus(verified.status) === 'CONFIRMED') {
        await finalizeWithdrawalPaid(payoutDoc.ref, payout, {
          payoutProviderStatus: verified.status,
          payoutProviderResponse: JSON.stringify(verified).slice(0, 1500),
        });
      } else if (normalizeSasPayStatus(verified.status) === 'FAILED') {
        await markWithdrawalPayoutFailed(payoutDoc.ref, payout, verified.message || 'SasPay a refusé le décaissement.');
      }
    } else if (['transaction.failed', 'payout.failed', 'payout.cancelled'].includes(event)) {
      await markWithdrawalPayoutFailed(payoutDoc.ref, payout, data.message || 'Le décaissement SasPay a échoué.');
    }
    return NextResponse.json({ received: true });
  } catch (error) {
    console.error('[PATA SASPAY PAYMENT WEBHOOK]', error?.message || error);
    return NextResponse.json({ received: true });
  }
}

async function quoteProviderCollection(amountNetXAF, selection) {
  const countryCode = String(selection.countryCode || '').toUpperCase();
  const currency = String(selection.currency || '').toUpperCase();
  const operatorCode = String(selection.operatorCode || '').toLowerCase();
  const provider = getPaymentProviderForCountry(countryCode);
  if (provider === 'SASPAY') {
    const fx = await loadCurrentXafRates();
    const rate = selectSasPayRate((await loadSasPayMerchantCatalog()).rates, countryCode, operatorCode);
    if (!rate?.payin?.available) throw new Error('Ce réseau ne permet pas les encaissements.');
    const rateXafToLocal = Number(fx.rates?.[currency] || 0);
    if (!Number.isFinite(rateXafToLocal) || rateXafToLocal <= 0) throw new Error('Le taux de conversion de ce pays est indisponible.');
    const targetLocal = calculateLocalPaymentAmount(Math.round(amountNetXAF), rateXafToLocal);
    const quote = quoteSasPayPayin(targetLocal, rate.payin);
    return {
      provider, currency, payinFeeRate: null,
      providerFee: quote.providerFee, providerFeeCurrency: currency,
      totalToPay: quote.chargedAmount, totalToPayCurrency: currency,
      totalToPayXAF: Math.ceil(quote.chargedAmount / rateXafToLocal),
      merchantNet: quote.receivedAmount, feeChargeMode: quote.mode,
      rateXafToLocal,
    };
  }
  const rate = provider === 'FAPSHI' ? 3 : Number(getAshtechPaymentFeeRates(countryCode)?.payin);
  if (!Number.isFinite(rate)) throw new Error('Les frais d’encaissement de ce pays ne sont pas configurés.');
  const providerFeeXAF = Math.round(Number(amountNetXAF) * rate / 100);
  const totalToPayXAF = Math.round(Number(amountNetXAF) + providerFeeXAF);
  if (provider === 'FAPSHI') {
    return {
      provider, currency: 'XAF', payinFeeRate: rate,
      providerFee: providerFeeXAF, providerFeeCurrency: 'XAF',
      totalToPay: totalToPayXAF, totalToPayCurrency: 'XAF', totalToPayXAF,
      merchantNet: Number(amountNetXAF), feeChargeMode: 'ADD_ON', rateXafToLocal: 1,
    };
  }
  const fx = await loadCurrentXafRates();
  const rateXafToLocal = Number(fx.rates?.[currency] || 0);
  if (!Number.isFinite(rateXafToLocal) || rateXafToLocal <= 0) throw new Error('Le taux de conversion de ce pays est indisponible.');
  return {
    provider, currency, payinFeeRate: rate,
    providerFee: calculateLocalPaymentAmount(providerFeeXAF, rateXafToLocal), providerFeeCurrency: currency,
    totalToPay: calculateLocalPaymentAmount(totalToPayXAF, rateXafToLocal),
    totalToPayCurrency: currency, totalToPayXAF,
    merchantNet: Number(amountNetXAF), feeChargeMode: 'ADD_ON', rateXafToLocal,
  };
}

async function handlePaymentQuote(request) {
  try {
    const decoded = await authenticate(request);
    const body = await request.json().catch(() => ({}));
    const operation = String(body.operation || 'wallet').toLowerCase();
    const amount = Math.round(Number(body.amount));
    const selection = {
      countryCode: String(body.countryCode || 'CM').toUpperCase(),
      currency: String(body.currency || 'XAF').toUpperCase(),
      operator: String(body.operator || ''),
      operatorCode: String(body.operatorCode || ''),
      phone: String(body.phone || ''),
    };
    if (!['wallet', 'goal', 'goal-wallet', 'cotisation'].includes(operation) || !Number.isSafeInteger(amount) || amount < 100) {
      return errorResponse('Montant ou type d’opération invalide.', 400);
    }
    const pataFee = operation === 'goal-wallet' ? 0 : calculateServiceFee(amount, 0.02);
    let payoutReserveXAF = 0;
    let payoutDestination = null;
    let context = {};

    if (operation === 'goal' || operation === 'goal-wallet') {
      const goalId = String(body.goalId || '').trim();
      if (!goalId || goalId.includes('/')) return errorResponse('Épargne introuvable.', 400);
      const goalRef = adminDb.collection('users').doc(decoded.uid).collection('goals').doc(goalId);
      const [goalSnap, depositsSnap] = await Promise.all([goalRef.get(), goalRef.collection('deposits').get()]);
      if (!goalSnap.exists) return errorResponse('Cette épargne n’existe plus.', 404);
      payoutDestination = goalSnap.data()?.payoutDestination || null;
      if (!payoutDestination) return errorResponse('Configure la destination de retrait de cette épargne.', 409);
      const alreadyDeposited = depositsSnap.docs.reduce((sum, doc) => sum + (Number(doc.data()?.amount) || 0), 0);
      const previousReserve = Math.max(0, Number(goalSnap.data()?.payoutReserveXAF) || 0);
      const payoutQuote = await calculateWithdrawalReserve(alreadyDeposited + amount, payoutDestination);
      payoutReserveXAF = Math.max(0, payoutQuote.providerFeeXAF - previousReserve);
      context = { payoutFeeTotalXAF: payoutQuote.providerFeeXAF, payoutReserveXAF };
    } else if (operation === 'cotisation') {
      const groupId = String(body.groupId || '').trim();
      if (!groupId || groupId.includes('/')) return errorResponse('Groupe de cotisation invalide.', 400);
      const groupRef = adminDb.collection('cotisationGroups').doc(groupId);
      const memberRef = groupRef.collection('members').doc(decoded.uid);
      const [groupSnap, memberSnap] = await Promise.all([groupRef.get(), memberRef.get()]);
      if (!groupSnap.exists || !memberSnap.exists) return errorResponse('Tu ne fais pas partie de ce groupe.', 403);
      const group = groupSnap.data() || {};
      if (!group.startedAt || group.status !== 'active') return errorResponse('Cette cotisation n’accepte pas encore les versements.', 409);
      const meta = await resolveCurrentCotisationCycleMeta(groupRef, group);
      if (meta.notStarted) return errorResponse('La période de cotisation n’a pas encore commencé.', 409);
      const cycleRef = groupRef.collection('cycles').doc(meta.cycleKey);
      const [cycleSnap, membersSnap, contributionSnap] = await Promise.all([
        cycleRef.get(), groupRef.collection('members').where('active', '==', true).get(),
        cycleRef.collection('contributions').doc(decoded.uid).get(),
      ]);
      const members = membersSnap.docs.map((doc) => ({ uid: doc.id, ...doc.data() })).sort((a,b)=>Number(a.turnOrder)-Number(b.turnOrder));
      const beneficiary = members[meta.cycleIndex % Math.max(1, members.length)];
      payoutDestination = cycleSnap.data()?.payoutDestination || beneficiary?.payoutDestination || null;
      if (!payoutDestination) return errorResponse('Le bénéficiaire de ce tour doit enregistrer son numéro de réception.', 409);
      const target = cotisationMoney(cycleSnap.data()?.baseTargetAmount || cycleSnap.data()?.targetAmount)
        || cotisationMoney(group.contributionAmount) * members.length;
      const collected = cotisationMoney(cycleSnap.data()?.totalCollected);
      const reserveTarget = Number(cycleSnap.data()?.payoutReserveTargetXAF) || (await calculateWithdrawalReserve(target, payoutDestination)).providerFeeXAF;
      const reserveCollected = Number(cycleSnap.data()?.payoutReserveCollectedXAF) || 0;
      const remainingReserve = Math.max(0, reserveTarget - reserveCollected);
      const remainingPot = Math.max(0, target - collected);
      const memberContribution = contributionSnap.exists ? cotisationMoney(contributionSnap.data()?.amount) : 0;
      const due = Math.max(0, cotisationMoney(group.contributionAmount) - memberContribution);
      if (amount > due) return errorResponse('Le versement dépasse le montant restant pour ta part.', 400);
      const penaltyAmount = due > 0 && !cotisationMoney(contributionSnap.data()?.penaltyPaid) && cotisationIsLate(group, meta)
        ? cotisationLateFee(group) : 0;
      const feeBaseAmount = amount + penaltyAmount;
      payoutReserveXAF = feeBaseAmount >= remainingPot
        ? remainingReserve
        : Math.min(remainingReserve, Math.floor(reserveTarget * feeBaseAmount / Math.max(1,target)));
      context = {
        penaltyAmount,
        payoutFeeTotalXAF: reserveTarget,
        payoutReserveXAF,
        beneficiaryName: beneficiary?.displayName || 'Bénéficiaire',
      };
    }
    if (operation === 'goal-wallet') {
      return NextResponse.json({
        success: true, operation, amount, pataFee: 0,
        payoutReserveXAF,
        totalToPay: amount + payoutReserveXAF,
        totalToPayCurrency: 'XAF',
        totalToPayXAF: amount + payoutReserveXAF,
        providerFee: 0, providerFeeCurrency: 'XAF',
        payoutFeeTotalXAF: context.payoutFeeTotalXAF || 0,
        note: 'La commission et les frais d’encaissement ont déjà été facturés lors de la recharge du portefeuille.',
      });
    }
    const baseNetXAF = amount + (operation === 'cotisation' ? Number(context.penaltyAmount || 0) : 0) + pataFee + payoutReserveXAF;
    const collection = await quoteProviderCollection(baseNetXAF, selection);
    return NextResponse.json({
      success: true, operation, amount, pataFee,
      payoutReserveXAF,
      providerFee: collection.providerFee, providerFeeCurrency: collection.providerFeeCurrency,
      payinFeeRate: collection.payinFeeRate,
      totalToPay: collection.totalToPay, totalToPayCurrency: collection.totalToPayCurrency,
      totalToPayXAF: collection.totalToPayXAF, feeChargeMode: collection.feeChargeMode,
      payoutFeeTotalXAF: context.payoutFeeTotalXAF || 0,
      payoutDestination: payoutDestination ? {
        countryCode: payoutDestination.countryCode, currency: payoutDestination.currency,
        operator: payoutDestination.operator,
      } : null,
      beneficiaryName: context.beneficiaryName || null,
      ratesUpdatedAt: collection.rateXafToLocal ? (await loadCurrentXafRates()).updatedAt : null,
    });
  } catch (error) {
    return errorResponse(error.message || 'Impossible de calculer les frais de cette opération.', 400);
  }
}

async function handlePaymentCatalog(request) {
  try {
    const [ashtechCountries, fx, saspayCatalog] = await Promise.all([
      loadAshtechPaymentCountries(),
      loadCurrentXafRates(),
      loadSasPayMerchantCatalog().catch((error) => {
        console.warn('[PATA SASPAY CATALOG]', error?.message || error);
        return { countries: [], rates: [] };
      }),
    ]);
    const cameroon = { code: 'CM', name: 'Cameroun', currency: 'XAF', operators: ['MTN Mobile Money', 'Orange Money'] };
    const ashtech = ashtechCountries
      .filter((country) => ['BF', 'NE'].includes(country.code))
      .map((country) => ({ ...country }));
    const sasPay = (saspayCatalog.countries || [])
      .filter((country) => !['CM', 'BF', 'NE'].includes(country.code))
      .map((country) => ({ ...country }));
    const countries = [cameroon, ...ashtech, ...sasPay].filter((country) =>
      Number.isFinite(Number(fx.rates[country.currency])) && Number(fx.rates[country.currency]) > 0);
    return NextResponse.json({
      success: true, countries, rates: fx.rates,
      ratesUpdatedAt: fx.updatedAt, ratesNextUpdate: fx.timeNextUpdateUnix,
    });
  } catch (error) { return errorResponse(error.message || 'Catalogue de paiement indisponible.', 503); }
}

function ashtechPaymentStatus(value) {
  return normalizePaymentStatus(value);
}

function ashtechWebhookTokenMatches(value) {
  const expected = String(process.env.ASHTECH_WEBHOOK_SECRET || '');
  const supplied = String(value || '');
  if (!expected || !supplied) return false;
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(supplied, 'utf8');
  return a.length === b.length && timingSafeEqual(a, b);
}

async function markAshtechPaymentFailed(reference, reason, requestedStatus = 'FAILED') {
  const paymentRef = adminDb.collection('ashtechPayTransactions').doc(reference);
  const snapshot = await paymentRef.get();
  if (!snapshot.exists || isTerminalPaymentStatus(snapshot.data()?.status)) return;
  const payment = snapshot.data() || {};
  const normalized = normalizePaymentStatus(requestedStatus);
  const status = ['FAILED', 'CANCELLED', 'EXPIRED'].includes(normalized) ? normalized : 'FAILED';
  const timestampField = status === 'CANCELLED' ? 'cancelledAt' : status === 'EXPIRED' ? 'expiredAt' : 'failedAt';
  await paymentRef.set({
    status, providerStatus: requestedStatus,
    failureReason: String(reason || 'Paiement refusé.').slice(0, 350),
    [timestampField]: FieldValue.serverTimestamp(),
    updatedAt: FieldValue.serverTimestamp(),
  }, { merge: true });
  if (payment.kind === 'wallet') {
    await adminDb.collection('deposits').doc(reference).set({
      status, providerStatus: requestedStatus, [timestampField]: FieldValue.serverTimestamp(),
    }, { merge: true });
  } else if (payment.kind === 'goal') {
    await adminDb.collection('goalDirectPayments').doc(reference).set({
      status, providerStatus: requestedStatus, [timestampField]: FieldValue.serverTimestamp(),
    }, { merge: true });
  } else if (payment.kind === 'premium') {
    const premium = await adminDb.collection('subscriptionPayments').doc(reference).get();
    if (premium.exists) {
      const data = premium.data() || {};
      await premium.ref.set({ status, [timestampField]: FieldValue.serverTimestamp() }, { merge: true });
      if (data.referralReservationKey) await releaseReferralDiscount(data.userId, data.referralReservationKey).catch(() => {});
    }
  } else if (payment.kind === 'business') {
    await failAshtechBusinessPayment(reference, payment, reason).catch((error) => console.warn('[PATA BUSINESS PAYMENT RELEASE]', error?.message || error));
  } else if (payment.kind === 'cotisation') {
    await releaseCotisationPayment(reference, status).catch((error) => console.warn('[PATA COTISATION PAYMENT RELEASE]', error?.message || error));
  }
}

async function updateAshtechPaymentUnlessFinal(reference, updates) {
  const paymentRef = adminDb.collection('ashtechPayTransactions').doc(reference);
  return adminDb.runTransaction(async (transaction) => {
    const snapshot = await transaction.get(paymentRef);
    if (!snapshot.exists) throw new Error('Transaction AshTechPay introuvable.');
    const current = snapshot.data() || {};
    if (isTerminalPaymentStatus(current.status)) return normalizePaymentStatus(current.status);
    transaction.update(paymentRef, updates);
    return updates.status || current.status || 'PENDING';
  });
}

async function findAshtechPayment(reference, transactionId) {
  const collection = adminDb.collection('ashtechPayTransactions');
  if (reference) {
    const direct = await collection.doc(reference).get();
    if (direct.exists) return direct;
    const byProviderReference = await collection.where('providerReference', '==', reference).limit(1).get();
    if (!byProviderReference.empty) return byProviderReference.docs[0];
  }
  if (transactionId) {
    const byTransaction = await collection.where('providerTransactionId', '==', transactionId).limit(1).get();
    if (!byTransaction.empty) return byTransaction.docs[0];
  }
  return null;
}

async function createAshtechPayment(request, options) {
  const {
    uid, kind, amountXAF, countryCode, currency, operator, phone, details = {}, onPrepared,
  } = options || {};
  const numericAmountXAF = Math.round(Number(amountXAF));
  if (!uid || !['wallet', 'goal', 'premium', 'cotisation'].includes(kind) || !Number.isSafeInteger(numericAmountXAF) || numericAmountXAF < 1) {
    throw new Error('Les informations du paiement sont invalides.');
  }
  const selectedCountryCode = String(countryCode || '').trim().toUpperCase();
  const selectedCurrency = String(currency || '').trim().toUpperCase();
  const selectedOperator = String(operator || '').trim();
  const normalizedPhone = String(phone || '').replace(/\D/g, '');
  if (!selectedCountryCode || !/^[A-Z]{3}$/.test(selectedCurrency) || !selectedOperator || normalizedPhone.length < 7 || normalizedPhone.length > 15) {
    throw new Error('Choisis le pays, le moyen de paiement et saisis un numéro valide.');
  }

  const [countries, fx] = await Promise.all([loadAshtechPaymentCountries(), loadCurrentXafRates()]);
  const country = countries.find((item) => item.code === selectedCountryCode && item.currency === selectedCurrency &&
    item.operators.some((name) => name.toLowerCase() === selectedOperator.toLowerCase()));
  if (!country) throw new Error('Le moyen de paiement choisi n’est plus disponible dans ce pays. Actualise la liste.');
  const rate = Number(fx.rates[selectedCurrency]);
  if (!Number.isFinite(rate) || rate <= 0) throw new Error('La devise de ce pays ne dispose pas encore d’un taux de conversion fiable.');
  const requestedAmount = calculateLocalPaymentAmount(numericAmountXAF, rate);
  const config = getAshtechPaymentConfig();
  const reference = 'PTA-' + Date.now().toString(36).toUpperCase() + '-' + randomBytes(7).toString('hex').toUpperCase();
  const transactionRef = adminDb.collection('ashtechPayTransactions').doc(reference);
  const record = {
    reference, userId: uid, kind, ...details,
    amountXAF: numericAmountXAF, requestedAmount, requestedCurrency: selectedCurrency,
    countryCode: country.code, countryName: country.name, phone: normalizedPhone, operator: selectedOperator,
    merchantUserId: config.merchantUserId, status: 'INITIATING',
    rateXafToLocal: rate, fxRatesUpdatedAt: fx.updatedAt || null,
    createdAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp(),
  };
  await transactionRef.create(record);
  let providerRequestStarted = false;
  try {
    if (typeof onPrepared === 'function') await onPrepared(reference, record);
    const webhookSecret = String(process.env.ASHTECH_WEBHOOK_SECRET || '').trim();
    if (!webhookSecret) throw new Error('Le secret du webhook de paiement n’est pas configuré.');
    const notifyUrl = getPataAppUrl(request) + '/api/payments/webhook?token=' + encodeURIComponent(webhookSecret);
    providerRequestStarted = true;
    const result = await callAshtechPaymentApi('/v1/collect', 'POST', {
      user_id: config.merchantUserId, amount: requestedAmount, currency: selectedCurrency,
      phone: normalizedPhone, operator: selectedOperator, country_code: country.code,
      reference, notify_url: notifyUrl,
    });
    const responseData = normalizeAshtechPayload(result.data);
    const needsOtp = (!result.ok && String(responseData.error || '').toLowerCase() === 'otp_required') ||
      ashtechPaymentStatus(responseData.status || responseData.payment_status) === 'OTP_REQUIRED';
    const providerReference = String(responseData.reference || '').trim();
    const providerTransactionId = String(responseData.transaction_id || responseData.id || '').trim();
    const providerStatus = ashtechPaymentStatus(responseData.status || responseData.payment_status);

    if (!result.ok && !needsOtp && result.status >= 500) {
      const savedStatus = await updateAshtechPaymentUnlessFinal(reference, {
        status: 'PENDING', providerReference: providerReference || reference,
        providerTransactionId: providerTransactionId || null,
        providerMessage: String(responseData.message || responseData.error || 'Réponse fournisseur en cours de vérification.').slice(0, 350),
        providerResponse: JSON.stringify(responseData).slice(0, 1800),
        updatedAt: FieldValue.serverTimestamp(),
      });
      return { success: true, reference, status: savedStatus, amountXAF: numericAmountXAF,
        requestedAmount, currency: selectedCurrency, countryName: country.name,
        message: 'La réponse du prestataire est en cours de vérification.' };
    }
    if (!result.ok && !needsOtp) {
      const terminalStatus = isFailedPaymentStatus(providerStatus) ? providerStatus : 'FAILED';
      await markAshtechPaymentFailed(reference, responseData.message || responseData.error || 'Paiement refusé.', terminalStatus);
      return { success: true, reference, status: terminalStatus, amountXAF: numericAmountXAF,
        requestedAmount, currency: selectedCurrency, countryName: country.name };
    }
    if (needsOtp && !providerReference) {
      await markAshtechPaymentFailed(reference, 'Référence de reprise OTP absente.');
      throw new Error('La validation supplémentaire ne peut pas être reprise pour cette transaction.');
    }
    if (isFailedPaymentStatus(providerStatus)) {
      await markAshtechPaymentFailed(reference, responseData.message || 'Paiement arrêté par le prestataire.', providerStatus);
      return { success: true, reference, status: providerStatus, amountXAF: numericAmountXAF,
        requestedAmount, currency: selectedCurrency, countryName: country.name };
    }

    const initialStatus = needsOtp ? 'OTP_REQUIRED' : providerStatus === 'PROCESSING' ? 'PROCESSING' : providerStatus === 'UNKNOWN' ? 'UNKNOWN' : 'PENDING';
    const savedStatus = await updateAshtechPaymentUnlessFinal(reference, {
      status: initialStatus,
      providerReference: providerReference || reference,
      providerTransactionId: providerTransactionId || null,
      ussdCode: responseData.ussd_code || null,
      waveUrl: responseData.wave_url || null,
      providerFlow: responseData.flow || null,
      providerMessage: String(responseData.message || responseData.description || '').slice(0, 300),
      providerResponse: JSON.stringify(responseData).slice(0, 1800),
      updatedAt: FieldValue.serverTimestamp(),
    });

    if (providerStatus === 'CONFIRMED' && providerTransactionId && savedStatus !== 'CONFIRMED') {
      const verification = await callAshtechPaymentApi('/v1/transaction/' + encodeURIComponent(providerTransactionId));
      if (verification.ok) {
        const verifiedData = normalizeAshtechPayload(verification.data);
        if (ashtechPaymentStatus(verifiedData.status || verifiedData.payment_status) === 'CONFIRMED') {
          const applied = await applyAshtechPayment(reference, { ...verifiedData, transaction_id: providerTransactionId });
          return { success: true, reference, status: applied.status, amountXAF: numericAmountXAF,
            requestedAmount, currency: selectedCurrency, countryName: country.name };
        }
      }
    }

    return {
      success: true, reference, status: savedStatus, amountXAF: numericAmountXAF,
      requestedAmount, currency: selectedCurrency, countryName: country.name,
      ussdCode: responseData.ussd_code || null, waveUrl: responseData.wave_url || null,
      providerFlow: responseData.flow || null,
    };
  } catch (error) {
    const fresh = await transactionRef.get().catch(() => null);
    if (fresh?.exists && fresh.data()?.status === 'INITIATING') {
      if (providerRequestStarted) {
        await updateAshtechPaymentUnlessFinal(reference, {
          status: 'PENDING',
          providerMessage: String(error?.message || 'Réponse AshTechPay en attente de vérification.').slice(0, 350),
          updatedAt: FieldValue.serverTimestamp(),
        }).catch(() => {});
      } else {
        await markAshtechPaymentFailed(reference, error.message || 'Impossible de préparer le paiement.');
      }
    }
    throw error;
  }
}


async function confirmAshtechPremiumPayment(reference, payment) {
  const paymentRef = adminDb.collection('subscriptionPayments').doc(reference);
  const userRef = adminDb.collection('users').doc(payment.userId);
  const referralRef = adminDb.collection('referrals').doc(payment.userId);
  const result = await adminDb.runTransaction(async (transaction) => {
    const [freshPayment, userSnap, referralSnap] = await Promise.all([
      transaction.get(paymentRef), transaction.get(userRef), transaction.get(referralRef),
    ]);
    if (!freshPayment.exists || freshPayment.data()?.status === 'CONFIRMED') return { confirmed: true, duplicate: true, reward: null };
    if (freshPayment.data()?.status !== 'PENDING') return { confirmed: false, reward: null };
    if (!userSnap.exists) throw new Error('Profil utilisateur introuvable.');
    const userData = userSnap.data() || {};
    const now = new Date();
    const previous = userData.premiumUntil?.toDate ? userData.premiumUntil.toDate() : new Date(userData.premiumUntil || 0);
    const baseDate = previous > now ? previous : now;
    const months = Math.max(1, Math.min(12, Number(payment.grantedMonths || payment.months || 1)));
    const newExpiration = new Date(baseDate.getTime() + months * 30 * 86400000);
    const referral = referralSnap.exists ? referralSnap.data() || {} : {};
    const shouldReward = referral.status === 'PENDING_PREMIUM' && referral.referrerUid && referral.referrerUid !== payment.userId;
    let reward = null;
    if (shouldReward) {
      const referrerRef = adminDb.collection('users').doc(referral.referrerUid);
      const ledgerRef = referrerRef.collection('referralTransactions').doc('invite-' + payment.userId);
      const [referrerSnap, ledgerSnap] = await Promise.all([transaction.get(referrerRef), transaction.get(ledgerRef)]);
      if (referrerSnap.exists && !ledgerSnap.exists) {
        const referrerData = referrerSnap.data() || {};
        transaction.update(referrerRef, { referralBalance: (Number(referrerData.referralBalance) || 0) + 1000 });
        transaction.create(ledgerRef, {
          type: 'REWARD', amount: 1000, invitedUid: payment.userId,
          invitedName: userData.displayName || payment.email || 'Filleul',
          status: 'CONFIRMED', sourcePaymentId: reference, createdAt: FieldValue.serverTimestamp(),
        });
        reward = { referrerUid: referral.referrerUid, invitedName: userData.displayName || payment.email || 'Filleul' };
      }
      const update = {
        status: 'REWARDED', discountUsed: true, rewardedAmount: 1000,
        premiumPaymentId: reference, rewardedAt: FieldValue.serverTimestamp(),
        discountReservationKey: FieldValue.delete(), discountReservedUntil: FieldValue.delete(),
        updatedAt: FieldValue.serverTimestamp(),
      };
      transaction.set(referralRef, update, { merge: true });
      transaction.set(adminDb.collection('users').doc(referral.referrerUid).collection('referrals').doc(payment.userId), update, { merge: true });
    }
    transaction.update(userRef, {
      premiumUntil: newExpiration.toISOString(), lastPaymentDate: now.toISOString(),
      lastPaymentAmount: payment.amount, lastPaymentMethod: 'mobile_money',
      ...(shouldReward ? { referralDiscountUsed: true } : {}),
    });
    transaction.update(paymentRef, { status: 'CONFIRMED', method: 'mobile_money', confirmedAt: FieldValue.serverTimestamp() });
    return { confirmed: true, newExpiration: newExpiration.toISOString(), reward };
  });
  if (result.reward) {
    try {
      const referrer = await adminDb.collection('users').doc(result.reward.referrerUid).get();
      if (referrer.exists && referrer.data()?.email) {
        await sendPataEmail({
          to: referrer.data().email, subject: 'Ton bonus de parrainage Pata est disponible',
          html: referralRewardActivatedEmail({ referrerName: referrer.data().displayName, invitedName: result.reward.invitedName }),
          idempotencyKey: 'pata-referral-reward-' + payment.userId,
        });
      }
    } catch (error) { console.warn('[PATA ASHTECH PREMIUM REWARD EMAIL]', error?.message || error); }
  }
  return result;
}

async function applyAshtechPayment(reference, providerData) {
  const paymentRef = adminDb.collection('ashtechPayTransactions').doc(reference);
  const snapshot = await paymentRef.get();
  if (!snapshot.exists) throw new Error('Transaction introuvable.');
  const payment = snapshot.data() || {};
  if (isTerminalPaymentStatus(payment.status)) return { status: normalizePaymentStatus(payment.status), duplicate: true };
  const providerStatus = readProviderPaymentStatus(providerData);
  if (providerStatus !== 'CONFIRMED') {
    if (isFailedPaymentStatus(providerStatus)) await markAshtechPaymentFailed(reference, providerData?.message || 'Le paiement n’a pas abouti.', providerStatus);
    return { status: providerStatus };
  }
  const providerId = String(providerData?.transaction_id || providerData?.id || payment.providerTransactionId || '').trim();
  if (!providerId) throw new Error('La transaction confirmée ne possède pas d’identifiant vérifiable.');
  if (payment.providerTransactionId && payment.providerTransactionId !== providerId) throw new Error('Identifiant de transaction incohérent.');
  const currency = String(providerData?.currency || payment.requestedCurrency || '').toUpperCase();
  if (currency !== payment.requestedCurrency) throw new Error('La devise confirmée ne correspond pas à la demande.');
  const gross = providerData?.total_amount ?? providerData?.gross_amount;
  if (gross !== undefined && gross !== null && Math.round(Number(gross)) !== Number(payment.requestedAmount)) {
    throw new Error('Le montant confirmé ne correspond pas au montant demandé.');
  }

  if (payment.kind === 'wallet') {
    const depositRef = adminDb.collection('deposits').doc(reference);
    const userRef = adminDb.collection('users').doc(payment.userId);
    await adminDb.runTransaction(async (transaction) => {
      const [freshPayment, freshDeposit, userSnap] = await Promise.all([
        transaction.get(paymentRef), transaction.get(depositRef), transaction.get(userRef),
      ]);
      if (!freshPayment.exists || freshPayment.data()?.status === 'CONFIRMED') return;
      if (!freshDeposit.exists || isTerminalPaymentStatus(freshDeposit.data()?.status) || !userSnap.exists) throw new Error('Recharge ou profil introuvable.');
      const deposit = freshDeposit.data() || {};
      transaction.update(userRef, { balance: (Number(userSnap.data()?.balance) || 0) + Number(deposit.amount || 0) });
      transaction.update(depositRef, { status: 'CONFIRMED', confirmedAt: FieldValue.serverTimestamp() });
      transaction.update(paymentRef, { status: 'CONFIRMED', providerTransactionId: providerId, providerStatus: providerData.status || 'success', providerAmount: gross ?? payment.requestedAmount, confirmedAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp() });
    });
  } else if (payment.kind === 'goal') {
    const directRef = adminDb.collection('goalDirectPayments').doc(reference);
    const goalRef = adminDb.collection('users').doc(payment.userId).collection('goals').doc(payment.goalId);
    const depositRef = goalRef.collection('deposits').doc(reference);
    await adminDb.runTransaction(async (transaction) => {
      const [freshPayment, freshDirect, goalSnap, depositSnap] = await Promise.all([
        transaction.get(paymentRef), transaction.get(directRef), transaction.get(goalRef), transaction.get(depositRef),
      ]);
      if (!freshPayment.exists || freshPayment.data()?.status === 'CONFIRMED') return;
      if (!freshDirect.exists || freshDirect.data()?.status !== 'PENDING' || !goalSnap.exists) throw new Error('Objectif ou paiement introuvable.');
      if (!depositSnap.exists) transaction.create(depositRef, {
        amount: Number(freshDirect.data()?.amount || 0), date: getDoualaDateKey(),
        source: 'mobile_money', paymentReference: reference, createdAt: FieldValue.serverTimestamp(),
      });
      const currentGoal = goalSnap.data() || {};
      transaction.update(goalRef, {
        payoutReserveXAF: Math.max((Number(currentGoal.payoutReserveXAF) || 0) + (Number(freshDirect.data()?.payoutReserveXAF) || 0), Number(freshDirect.data()?.payoutReserveTotalXAF) || 0),
        ...(freshDirect.data()?.payoutDestination ? { payoutDestination: freshDirect.data()?.payoutDestination } : {}),
      });
      transaction.update(directRef, { status: 'CONFIRMED', confirmedAt: FieldValue.serverTimestamp() });
      transaction.update(paymentRef, { status: 'CONFIRMED', providerTransactionId: providerId, providerStatus: providerData.status || 'success', confirmedAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp() });
    });
  } else if (payment.kind === 'premium') {
    const premiumRef = adminDb.collection('subscriptionPayments').doc(reference);
    const premiumSnap = await premiumRef.get();
    if (!premiumSnap.exists) throw new Error('Paiement Premium introuvable.');
    const applied = await confirmAshtechPremiumPayment(reference, premiumSnap.data() || {});
    if (!applied.confirmed) throw new Error('Le paiement Premium n’a pas pu être appliqué.');
    await paymentRef.set({ status: 'CONFIRMED', providerTransactionId: providerId, providerStatus: providerData.status || 'success', confirmedAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp() }, { merge: true });
  } else if (payment.kind === 'business') {
    const confirmation = await confirmAshtechBusinessPayment(reference, payment, providerData);
    if (!confirmation?.handled || confirmation.status !== 'CONFIRMED') throw new Error('Le paiement professionnel n’a pas pu être rapproché.');
    await paymentRef.set({ status: 'CONFIRMED', providerTransactionId: providerId, providerStatus: providerData.status || 'success', confirmedAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp() }, { merge: true });
  } else if (payment.kind === 'cotisation') {
    const confirmation = await confirmCotisationPayment(reference);
    if (!confirmation?.confirmed) throw new Error('La cotisation confirmée par le prestataire n’a pas pu être enregistrée.');
    await paymentRef.set({ status: 'CONFIRMED', providerTransactionId: providerId, providerStatus: providerData.status || 'success', confirmedAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp() }, { merge: true });
  } else {
    throw new Error('Type de paiement inconnu.');
  }
  return { status: 'CONFIRMED' };
}

async function handleAshtechPaymentOtp(request) {
  try {
    const decoded = await authenticate(request);
    const body = await request.json().catch(() => ({}));
    const reference = String(body.reference || '').trim();
    const otp = String(body.otp || '').trim();
    if (!reference || !/^[0-9]{3,10}$/.test(otp)) return errorResponse('Référence ou code de validation invalide.', 400);
    const sasPayRef = adminDb.collection('saspayTransactions').doc(reference);
    const sasPaySnapshot = await sasPayRef.get();
    if (sasPaySnapshot.exists) {
      const sasPayment = sasPaySnapshot.data() || {};
      if (sasPayment.userId !== decoded.uid) return errorResponse('Transaction introuvable.', 404);
      if (sasPayment.status !== 'OTP_REQUIRED') return errorResponse('Cette transaction n’attend pas de code de validation.', 409);
      if (!sasPayment.providerTransactionId) return errorResponse('La transaction attend encore sa référence de confirmation.', 409);
      const otpResponse = await callSasPayApi('/payments/' + encodeURIComponent(sasPayment.providerTransactionId) + '/confirm-otp/', {
        method: 'POST', body: { otp },
      });
      const otpData = unwrapSasPayPayload(otpResponse.data) || {};
      if (!otpResponse.ok) return errorResponse(otpData.message || 'Le code de validation n’a pas été accepté.', 400);
      const status = readProviderPaymentStatus(otpData);
      if (status === 'CONFIRMED') {
        const checked = await callSasPayApi('/payments/' + encodeURIComponent(sasPayment.providerTransactionId) + '/verify/');
        if (!checked.ok) return NextResponse.json({ success: true, reference, status: 'PENDING' });
        const verified = unwrapSasPayPayload(checked.data) || {};
        const applied = await applySasPayPayment(reference, verified);
        return NextResponse.json({ success: true, reference, status: applied.status });
      }
      if (isFailedPaymentStatus(status)) {
        await markSasPayPaymentFailed(reference, otpData.message || 'Paiement arrêté par le prestataire.', status);
      } else {
        await sasPayRef.set({ status, providerStatus: otpData.status || otpData.payment_status || null, updatedAt: FieldValue.serverTimestamp() }, { merge: true });
      }
      return NextResponse.json({ success: true, reference, status });
    }
    const paymentRef = adminDb.collection('ashtechPayTransactions').doc(reference);
    const snapshot = await paymentRef.get();
    if (!snapshot.exists || snapshot.data()?.userId !== decoded.uid) return errorResponse('Transaction introuvable.', 404);
    const payment = snapshot.data() || {};
    if (payment.status !== 'OTP_REQUIRED') return errorResponse('Cette transaction n’attend pas de code de validation.', 409);
    const config = getAshtechPaymentConfig();
    const result = await callAshtechPaymentApi('/v1/collect', 'POST', {
      user_id: payment.merchantUserId || config.merchantUserId,
      amount: payment.requestedAmount, currency: payment.requestedCurrency,
      phone: payment.phone, operator: payment.operator, country_code: payment.countryCode,
      otp, reference: payment.providerReference || reference,
      notify_url: getPataAppUrl(request) + '/api/payments/webhook?token=' + encodeURIComponent(String(process.env.ASHTECH_WEBHOOK_SECRET || '')),
    });
    const data = normalizeAshtechPayload(result.data);
    if (!result.ok && result.status >= 500) {
      const savedStatus = await updateAshtechPaymentUnlessFinal(reference, {
        status: 'PENDING',
        providerMessage: String(data.message || 'Validation en cours de vérification.').slice(0, 350),
        providerResponse: JSON.stringify(data).slice(0, 1800),
        updatedAt: FieldValue.serverTimestamp(),
      });
      return NextResponse.json({ success: true, reference, status: savedStatus });
    }
    if (!result.ok && String(data.error || '').toLowerCase() !== 'otp_required') {
      const providerStatus = ashtechPaymentStatus(data.status || data.payment_status);
      if (isFailedPaymentStatus(providerStatus)) {
        await markAshtechPaymentFailed(reference, data.message || 'Paiement arrêté par le prestataire.', providerStatus);
        return NextResponse.json({ success: true, reference, status: providerStatus });
      }
      return errorResponse(data.message || 'Code de validation refusé.', 400);
    }
    const providerId = String(data.transaction_id || data.id || payment.providerTransactionId || '').trim();
    const status = ashtechPaymentStatus(data.status || data.payment_status);
    if (isFailedPaymentStatus(status)) {
      await markAshtechPaymentFailed(reference, data.message || 'Paiement arrêté par le prestataire.', status);
      return NextResponse.json({ success: true, reference, status });
    }
    const savedStatus = await updateAshtechPaymentUnlessFinal(reference, {
      status: status === 'OTP_REQUIRED' ? 'OTP_REQUIRED' : status === 'CONFIRMED' ? 'PENDING' : status,
      providerTransactionId: providerId || null,
      providerReference: data.reference || payment.providerReference || reference,
      ussdCode: data.ussd_code || payment.ussdCode || null,
      waveUrl: data.wave_url || payment.waveUrl || null,
      providerResponse: JSON.stringify(data).slice(0, 1800),
      updatedAt: FieldValue.serverTimestamp(),
    });
    if (status === 'CONFIRMED' && providerId && savedStatus !== 'CONFIRMED') {
      const checked = await callAshtechPaymentApi('/v1/transaction/' + encodeURIComponent(providerId));
      if (checked.ok) {
        const confirmed = normalizeAshtechPayload(checked.data);
        const applied = await applyAshtechPayment(reference, { ...confirmed, transaction_id: providerId });
        return NextResponse.json({ success: true, ...applied });
      }
    }
    return NextResponse.json({
      success: true, reference, status: savedStatus,
      ussdCode: data.ussd_code || payment.ussdCode || null,
      waveUrl: data.wave_url || payment.waveUrl || null,
    });
  } catch (error) { return errorResponse(error.message || 'Impossible de valider le paiement.', 502); }
}


async function handleUnifiedPaymentStatus(request) {
  try {
    const decoded = await authenticate(request);
    const body = await request.json().catch(() => ({}));
    const reference = String(body.reference || body.transId || '').trim();
    if (!reference) return errorResponse('Référence de paiement manquante.', 400);

    const sasPayRef = adminDb.collection('saspayTransactions').doc(reference);
    const sasPaySnapshot = await sasPayRef.get();
    if (sasPaySnapshot.exists) {
      const sasPayment = sasPaySnapshot.data() || {};
      if (sasPayment.userId !== decoded.uid) return errorResponse('Transaction introuvable.', 404);
      const storedStatus = resolvePaymentStatus(sasPayment.status, sasPayment.createdAt);
      if (isTerminalPaymentStatus(storedStatus)) {
        return NextResponse.json({ success: true, status: storedStatus, reference });
      }
      if (storedStatus !== normalizePaymentStatus(sasPayment.status)) {
        await sasPayRef.set({
          status: storedStatus,
          providerStatus: sasPayment.providerStatus || sasPayment.status || null,
          reconciliationRequiredAt: FieldValue.serverTimestamp(),
          updatedAt: FieldValue.serverTimestamp(),
        }, { merge: true });
        if (sasPayment.kind === 'wallet') {
          await adminDb.collection('deposits').doc(reference).set({
            status: storedStatus,
            providerStatus: sasPayment.providerStatus || sasPayment.status || null,
            reconciliationRequiredAt: FieldValue.serverTimestamp(),
            updatedAt: FieldValue.serverTimestamp(),
          }, { merge: true });
        }
      }
      if (!sasPayment.providerTransactionId) {
        return NextResponse.json({ success: true, status: storedStatus, reference, checkoutUrl: sasPayment.checkoutUrl || null });
      }
      const checked = await callSasPayApi('/payments/' + encodeURIComponent(sasPayment.providerTransactionId) + '/verify/');
      if (!checked.ok) return NextResponse.json({ success: true, status: storedStatus, reference });
      const providerData = unwrapSasPayPayload(checked.data) || {};
      const rawProviderStatus = providerData.status || providerData.payment_status || providerData.state || null;
      const providerStatus = readProviderPaymentStatus(providerData);
      if (providerStatus === 'CONFIRMED') {
        const applied = await applySasPayPayment(reference, providerData);
        return NextResponse.json({ success: true, status: applied.status, reference });
      }
      if (isFailedPaymentStatus(providerStatus)) {
        await markSasPayPaymentFailed(reference, providerData.message || 'Paiement arrêté par le prestataire.', rawProviderStatus || providerStatus);
        return NextResponse.json({ success: true, status: providerStatus, reference });
      }
      const effectiveStatus = resolvePaymentStatus(providerStatus, sasPayment.createdAt);
      await sasPayRef.set({
        status: effectiveStatus,
        providerStatus: rawProviderStatus,
        ...(effectiveStatus === 'RECONCILIATION_REQUIRED' ? { reconciliationRequiredAt: FieldValue.serverTimestamp() } : {}),
        updatedAt: FieldValue.serverTimestamp(),
      }, { merge: true });
      if (sasPayment.kind === 'wallet') {
        await adminDb.collection('deposits').doc(reference).set({
          status: effectiveStatus,
          providerStatus: rawProviderStatus,
          ...(effectiveStatus === 'RECONCILIATION_REQUIRED' ? { reconciliationRequiredAt: FieldValue.serverTimestamp() } : {}),
          updatedAt: FieldValue.serverTimestamp(),
        }, { merge: true });
      }
      return NextResponse.json({ success: true, status: effectiveStatus, reference, checkoutUrl: sasPayment.checkoutUrl || null });
    }

    const paymentRef = adminDb.collection('ashtechPayTransactions').doc(reference);
    const snapshot = await paymentRef.get();
    if (!snapshot.exists) return await handleFapshiStatus(new Request(request.url, {
      method: 'POST', headers: request.headers, body: JSON.stringify({ transId: reference }),
    }));
    const payment = snapshot.data() || {};
    if (payment.userId !== decoded.uid) return errorResponse('Transaction introuvable.', 404);
    const storedStatus = resolvePaymentStatus(payment.status, payment.createdAt);
    if (isTerminalPaymentStatus(storedStatus)) {
      return NextResponse.json({ success: true, status: storedStatus, reference });
    }
    if (storedStatus !== normalizePaymentStatus(payment.status)) {
      await updateAshtechPaymentUnlessFinal(reference, {
        status: storedStatus,
        providerStatus: payment.providerStatus || payment.status || null,
        reconciliationRequiredAt: FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp(),
      });
      if (payment.kind === 'wallet') {
        await adminDb.collection('deposits').doc(reference).set({
          status: storedStatus,
          providerStatus: payment.providerStatus || payment.status || null,
          reconciliationRequiredAt: FieldValue.serverTimestamp(),
          updatedAt: FieldValue.serverTimestamp(),
        }, { merge: true });
      }
    }
    if (!payment.providerTransactionId) {
      return NextResponse.json({ success: true, status: storedStatus, reference, ussdCode: payment.ussdCode || null, waveUrl: payment.waveUrl || null });
    }
    const result = await callAshtechPaymentApi('/v1/transaction/' + encodeURIComponent(payment.providerTransactionId));
    if (!result.ok) return NextResponse.json({ success: true, status: storedStatus, reference });
    const providerData = normalizeAshtechPayload(result.data);
    const rawProviderStatus = providerData.status || providerData.payment_status || providerData.state || null;
    const providerStatus = readProviderPaymentStatus(providerData);
    if (providerStatus === 'CONFIRMED') {
      const applied = await applyAshtechPayment(reference, providerData);
      return NextResponse.json({ success: true, status: applied.status, reference });
    }
    if (isFailedPaymentStatus(providerStatus)) {
      await markAshtechPaymentFailed(reference, providerData.message || 'Paiement arrêté par le prestataire.', rawProviderStatus || providerStatus);
      return NextResponse.json({ success: true, status: providerStatus, reference });
    }
    const effectiveStatus = resolvePaymentStatus(providerStatus, payment.createdAt);
    await updateAshtechPaymentUnlessFinal(reference, {
      status: effectiveStatus,
      providerStatus: rawProviderStatus,
      ...(effectiveStatus === 'RECONCILIATION_REQUIRED' ? { reconciliationRequiredAt: FieldValue.serverTimestamp() } : {}),
      updatedAt: FieldValue.serverTimestamp(),
    });
    if (payment.kind === 'wallet') {
      await adminDb.collection('deposits').doc(reference).set({
        status: effectiveStatus,
        providerStatus: rawProviderStatus,
        ...(effectiveStatus === 'RECONCILIATION_REQUIRED' ? { reconciliationRequiredAt: FieldValue.serverTimestamp() } : {}),
        updatedAt: FieldValue.serverTimestamp(),
      }, { merge: true });
    }
    return NextResponse.json({ success: true, status: effectiveStatus, reference, ussdCode: payment.ussdCode || null, waveUrl: payment.waveUrl || null });
  } catch (error) {
    return errorResponse(error.message || 'Impossible de vérifier le paiement.', 502);
  }
}

async function handleAshtechPaymentWebhook(request) {
  try {
    const url = new URL(request.url);
    const queryToken = url.searchParams.get('token') || '';
    const headerToken = request.headers.get('x-ashtech-webhook-secret') || '';
    if (!ashtechWebhookTokenMatches(queryToken) && !ashtechWebhookTokenMatches(headerToken)) return NextResponse.json({ received: false }, { status: 401 });
    const body = await request.json().catch(() => ({}));
    const reference = String(body.reference || '').trim();
    const transactionId = String(body.transaction_id || body.id || '').trim();
    const event = String(body.event || body.type || '').toLowerCase();
    if (!reference && !transactionId) return NextResponse.json({ received: true, ignored: true });
    const paymentSnap = await findAshtechPayment(reference, transactionId);
    if (!paymentSnap) return NextResponse.json({ received: true, ignored: true });
    const paymentReference = paymentSnap.id;
    const current = paymentSnap.data() || {};
    if (['payment.failed', 'payment.cancelled', 'payment.canceled', 'payment.expired'].includes(event)) {
      const terminalStatus = event.includes('cancel') ? 'CANCELLED' : event.includes('expir') ? 'EXPIRED' : 'FAILED';
      await markAshtechPaymentFailed(paymentReference, body.message || 'Paiement arrêté par le prestataire.', terminalStatus);
      return NextResponse.json({ received: true, status: terminalStatus });
    }
    if (event !== 'payment.completed' || !transactionId) return NextResponse.json({ received: true, ignored: true });
    if (current.providerTransactionId && current.providerTransactionId !== transactionId) return NextResponse.json({ received: false }, { status: 409 });
    const result = await callAshtechPaymentApi('/v1/transaction/' + encodeURIComponent(transactionId));
    if (!result.ok) return NextResponse.json({ received: true, deferred: true });
    const providerData = normalizeAshtechPayload(result.data);
    const providerStatus = readProviderPaymentStatus(providerData);
    if (isFailedPaymentStatus(providerStatus)) {
      await markAshtechPaymentFailed(paymentReference, providerData.message || 'Paiement arrêté par le prestataire.', providerStatus);
      return NextResponse.json({ received: true, status: providerStatus });
    }
    if (providerStatus !== 'CONFIRMED') return NextResponse.json({ received: true, deferred: true, status: providerStatus });
    await applyAshtechPayment(paymentReference, { ...providerData, transaction_id: transactionId });
    return NextResponse.json({ received: true, status: 'CONFIRMED' });
  } catch (error) {
    console.error('[PATA ASHTECH PAYMENT WEBHOOK]', error?.message || error);
    return NextResponse.json({ received: true });
  }
}



function publicBusinessAshtechTokenMatches(payment,token){
 const expected=String(payment?.publicPaymentTokenHash||'').trim();
 if(!expected||!token)return false;
 const supplied=createHash('sha256').update(String(token)).digest('hex');
 const a=Buffer.from(expected,'hex'),b=Buffer.from(supplied,'hex');
 return a.length===b.length&&timingSafeEqual(a,b);
}
async function authorizePublicBusinessAshtech(body){
 const reference=String(body.reference||'').trim();
 if(!reference||reference.includes('/'))throw new Error('Référence de paiement invalide.');
 const ref=adminDb.collection('ashtechPayTransactions').doc(reference),snap=await ref.get();
 if(!snap.exists)throw new Error('Paiement introuvable.');
 const payment=snap.data()||{};
 if(payment.kind!=='business'||payment.paymentLinkId!==String(body.paymentLinkId||'')||payment.paymentAttemptId!==String(body.attemptId||'')||!publicBusinessAshtechTokenMatches(payment,body.guestToken))throw new Error('Cette demande de paiement n’est pas autorisée.');
 return {reference,ref,payment};
}
async function handlePublicBusinessAshtechStatus(request){
 try{
  const body=await request.json().catch(()=>({})),{reference,payment}=await authorizePublicBusinessAshtech(body);
  if(isTerminalPaymentStatus(payment.status))return NextResponse.json({success:true,reference,status:normalizePaymentStatus(payment.status)});
  if(!payment.providerTransactionId)return NextResponse.json({success:true,reference,status:payment.status||'PENDING',ussdCode:payment.ussdCode||null,waveUrl:payment.waveUrl||null});
  const result=await callAshtechPaymentApi('/v1/transaction/'+encodeURIComponent(payment.providerTransactionId));
  if(!result.ok)return NextResponse.json({success:true,reference,status:'PENDING'});
  const data=normalizeAshtechPayload(result.data),status=ashtechPaymentStatus(data.status||data.payment_status);
  if(status==='CONFIRMED'){const applied=await applyAshtechPayment(reference,{...data,transaction_id:payment.providerTransactionId});return NextResponse.json({success:true,reference,status:applied.status||'CONFIRMED'});}
  if(isFailedPaymentStatus(status)){await markAshtechPaymentFailed(reference,data.message||'Paiement arrêté par le prestataire.',status);return NextResponse.json({success:true,reference,status});}
  return NextResponse.json({success:true,reference,status,ussdCode:payment.ussdCode||null,waveUrl:payment.waveUrl||null});
 }catch(error){return errorResponse(error.message||'Impossible de vérifier le paiement.',403);}
}
async function handlePublicBusinessAshtechOtp(request){
 try{
  const body=await request.json().catch(()=>({})),{reference,ref,payment}=await authorizePublicBusinessAshtech(body),otp=String(body.otp||'').trim();
  if(!/^[0-9]{3,10}$/.test(otp))return errorResponse('Code de validation invalide.',400);
  if(payment.status!=='OTP_REQUIRED')return errorResponse('Cette transaction ne demande plus de code de validation.',409);
  const config=getAshtechPaymentConfig();
  const result=await callAshtechPaymentApi('/v1/collect','POST',{user_id:payment.merchantUserId||config.merchantUserId,amount:payment.requestedAmount,currency:payment.requestedCurrency,phone:payment.phone,operator:payment.operator,country_code:payment.countryCode,otp,reference:payment.providerReference||reference,notify_url:getPataAppUrl(request)+'/api/payments/webhook?token='+encodeURIComponent(String(process.env.ASHTECH_WEBHOOK_SECRET||''))});
  const data=normalizeAshtechPayload(result.data),status=ashtechPaymentStatus(data.status||data.payment_status);
  if(!result.ok&&result.status>=500){await ref.set({status:'PENDING',providerMessage:String(data.message||'Validation à vérifier.').slice(0,300),updatedAt:FieldValue.serverTimestamp()},{merge:true});return NextResponse.json({success:true,reference,status:'PENDING'});}
  if(isFailedPaymentStatus(status)){await markAshtechPaymentFailed(reference,data.message||'Paiement arrêté par le prestataire.',status);return NextResponse.json({success:true,reference,status});}
  if(!result.ok&&status!=='OTP_REQUIRED'&&status!=='CONFIRMED'&&status!=='UNKNOWN')return errorResponse(data.message||'Code de validation refusé.',400);
  const providerId=String(data.transaction_id||data.id||payment.providerTransactionId||'').trim();
  await ref.set({status:status==='OTP_REQUIRED'?'OTP_REQUIRED':status==='CONFIRMED'?'PENDING':status,providerStatus:data.status||data.payment_status||null,providerTransactionId:providerId||null,providerReference:data.reference||payment.providerReference||reference,ussdCode:data.ussd_code||payment.ussdCode||null,waveUrl:data.wave_url||payment.waveUrl||null,providerResponse:JSON.stringify(data).slice(0,1800),updatedAt:FieldValue.serverTimestamp()},{merge:true});
  if(status==='CONFIRMED'&&providerId){
   const verification=await callAshtechPaymentApi('/v1/transaction/'+encodeURIComponent(providerId));
   if(verification.ok){const verified=normalizeAshtechPayload(verification.data);if(ashtechPaymentStatus(verified.status||verified.payment_status)==='CONFIRMED'){const applied=await applyAshtechPayment(reference,{...verified,transaction_id:providerId});return NextResponse.json({success:true,reference,status:applied.status||'CONFIRMED'});}}
  }
  return NextResponse.json({success:true,reference,status:status==='OTP_REQUIRED'?'OTP_REQUIRED':'PENDING',ussdCode:data.ussd_code||payment.ussdCode||null,waveUrl:data.wave_url||payment.waveUrl||null});
 }catch(error){return errorResponse(error.message||'Impossible de valider ce paiement.',403);}
}

async function handleGoalDirectCheckout(request) {
  try {
    const decoded = await authenticate(request);
    const body = await request.json().catch(() => ({}));
    const goalId = String(body.goalId || '').trim();
    const amount = Number(body.amount);
    const countryCode = String(body.countryCode || '').trim().toUpperCase();
    if (!goalId || !Number.isSafeInteger(amount) || amount < 100 || amount > 1000000000) return errorResponse('Montant ou objectif invalide.', 400);
    const goalRef = adminDb.collection('users').doc(decoded.uid).collection('goals').doc(goalId);
    const [goalSnap, depositsSnap] = await Promise.all([goalRef.get(), goalRef.collection('deposits').get()]);
    if (!goalSnap.exists) return errorResponse('Cette épargne n’existe plus.', 404);
    const goal = goalSnap.data() || {};
    const payoutDestination = goal.payoutDestination;
    if (!payoutDestination) return errorResponse('Configure d’abord la destination de retrait de cette épargne.', 409);
    const alreadyDeposited = depositsSnap.docs.reduce((sum, doc) => sum + (Number(doc.data()?.amount) || 0), 0);
    const previousReserve = Math.max(0, Number(goal.payoutReserveXAF) || 0);
    const newTotalDeposited = alreadyDeposited + amount;
    const payoutQuote = await calculateWithdrawalReserve(newTotalDeposited, payoutDestination);
    const payoutReserveDelta = Math.max(0, payoutQuote.providerFeeXAF - previousReserve);
    const pataFee = calculateServiceFee(amount, 0.02);
    const baseNetXAF = amount + pataFee + payoutReserveDelta;
    const provider = getPaymentProviderForCountry(countryCode);
    const userSnap = await adminDb.collection('users').doc(decoded.uid).get();
    const user = userSnap.exists ? userSnap.data() || {} : {};
    const paymentDetails = {
      goalId, creditedAmountXAF: amount, feeXAF: pataFee, pataFeeXAF: pataFee,
      payoutReserveXAF: payoutReserveDelta, payoutReserveTotalXAF: payoutQuote.providerFeeXAF,
      payoutDestination, payoutProvider: payoutQuote.destination.provider,
      payoutFeeXAF: payoutQuote.providerFeeXAF,
      description: 'Versement direct vers une épargne Pata',
    };

    if (provider === 'SASPAY') {
      const result = await createSasPayPayment(request, {
        uid: decoded.uid, kind: 'goal', amountXAF: baseNetXAF,
        countryCode, currency: body.currency, operator: body.operator, operatorCode: body.operatorCode, phone: body.phone,
        details: paymentDetails,
        onPrepared: async (reference, record) => adminDb.collection('goalDirectPayments').doc(reference).create({
          reference, transId: reference, userId: decoded.uid, goalId,
          amount, fee: pataFee, pataFee, payoutReserveXAF: payoutReserveDelta,
          payoutReserveTotalXAF: payoutQuote.providerFeeXAF, payoutDestination,
          payoutProvider: payoutQuote.destination.provider,
          grossAmountXAF: baseNetXAF, grossAmount: Number(record.chargedAmountLocal),
          paymentProviderFee: Number(record.providerPayinFeeXAF), pataRevenue: pataFee,
           status: 'PENDING', method: 'saspay',
          createdAt: FieldValue.serverTimestamp(),
        }),
      });
      return NextResponse.json({ ...result, amount, fee: pataFee, pataFee, payoutReserveXAF: payoutReserveDelta });
    }

    const payinRate = provider === 'FAPSHI' ? 3 : Number(getAshtechPaymentFeeRates(countryCode)?.payin);
    if (!Number.isFinite(payinRate)) return errorResponse('Les frais d’encaissement de ce pays ne sont pas configurés.', 503);
    const paymentProviderFee = Math.round(baseNetXAF * payinRate / 100);
    const grossAmount = baseNetXAF + paymentProviderFee;
    const pataRevenue = pataFee;

    if (provider === 'ASHTECH') {
      const selected = await createAshtechPayment(request, {
        uid: decoded.uid, kind: 'goal', amountXAF: grossAmount,
        countryCode, currency: body.currency, operator: body.operator, phone: body.phone,
        details: { ...paymentDetails, paymentProviderFee, pataRevenue },
        onPrepared: async (reference) => adminDb.collection('goalDirectPayments').doc(reference).create({
          reference, transId: reference, userId: decoded.uid, goalId,
          amount, fee: pataFee, pataFee, payoutReserveXAF: payoutReserveDelta,
          payoutReserveTotalXAF: payoutQuote.providerFeeXAF, payoutDestination,
          payoutProvider: payoutQuote.destination.provider,
          grossAmountXAF: baseNetXAF, grossAmount, paymentProviderFee, pataRevenue,
          status: 'PENDING', method: 'mobile_money', provider: 'ASHTECH',
          createdAt: FieldValue.serverTimestamp(),
        }),
      });
      return NextResponse.json({ ...selected, amount, fee: pataFee, pataFee, payoutReserveXAF: payoutReserveDelta, paymentProviderFee, grossAmount });
    }

    const API_USER = process.env.FAPSHI_API_USER;
    const SECRET_KEY = process.env.FAPSHI_SECRET_KEY;
    if (!API_USER || !SECRET_KEY) return errorResponse('Le paiement est momentanément indisponible.', 503);
    const externalId = 'GOAL-' + randomBytes(12).toString('hex');
    const payload = buildFapshiInitiatePayload({
      amount: grossAmount, email: user.email || decoded.email || '', userId: decoded.uid,
      externalId, redirectUrl: getPataAppUrl(request) + '/goals',
      message: 'Versement direct vers une épargne Pata',
    });
    const response = await fetch('https://live.fapshi.com/initiate-pay', {
      method: 'POST', headers: { 'Content-Type': 'application/json', apiuser: API_USER, apikey: SECRET_KEY },
      body: JSON.stringify(payload), signal: AbortSignal.timeout(15000),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) return errorResponse(data.message || 'Le paiement a été refusé.', 400);
    const transId = data.transId || data.data?.transId;
    const checkoutUrl = data.data?.url || data.link || data.url;
    if (!transId || !checkoutUrl) return errorResponse('Le lien de paiement est indisponible.', 502);
    await adminDb.collection('goalDirectPayments').doc(transId).create({
      transId, externalId, userId: decoded.uid, goalId, amount, fee: pataFee,
      payoutReserveXAF: payoutReserveDelta, payoutReserveTotalXAF: payoutQuote.providerFeeXAF,
      payoutDestination, payoutProvider: payoutQuote.destination.provider,
      grossAmountXAF: baseNetXAF, grossAmount, paymentProviderFee, pataRevenue,
      status: 'PENDING', method: 'fapshi', provider: 'FAPSHI',
      checkoutUrl, createdAt: FieldValue.serverTimestamp(),
    });
    return NextResponse.json({
      success: true, checkoutUrl, transId, amount,
      fee: pataFee, pataFee, payoutReserveXAF: payoutReserveDelta,
      paymentProviderFee, grossAmount,
    });
  } catch (error) { return errorResponse(error.message || 'Impossible de préparer ce versement.', 502); }
}

/* ═══════════════════ ROUTES FAPSHI (DÉPÔTS) ═══════════════════ */

async function handleFapshiCheckout(request) {
  try {
    const decoded = await authenticate(request);
    const uid = decoded.uid;
    const body = await request.json();
    const amount = Number(body.amount);
    if (
      (typeof body.amount === 'string' && !/^\d+$/.test(body.amount.trim()))
      || !Number.isSafeInteger(amount)
      || amount < 100
    ) return errorResponse('Le montant doit être un nombre entier d’au moins 100 FCFA, sans virgule ni point.', 400);

    const pataFee = calculateServiceFee(amount, 0.02);
    const countryCode = String(body.countryCode || 'CM').trim().toUpperCase();
    const provider = getPaymentProviderForCountry(countryCode);
    const userSnap = await adminDb.collection('users').doc(uid).get();
    const userData = userSnap.exists ? userSnap.data() || {} : {};
    if (provider === 'SASPAY') {
      const targetMerchantNetXAF = amount + pataFee;
      const result = await createSasPayPayment(request, {
        uid, kind: 'wallet', amountXAF: targetMerchantNetXAF,
        countryCode, currency: body.currency, operator: body.operator,
        operatorCode: body.operatorCode, phone: body.phone,
        details: { creditedAmountXAF: amount, pataFeeXAF: pataFee, description: 'Recharge portefeuille Pata' },
        onPrepared: async (reference, record) => adminDb.collection('deposits').doc(reference).create({
          transId: reference, userId: uid, amount, fee: pataFee, grossAmount: Number(record.requestedAmountLocal),
          paymentProviderFee: Number(record.providerPayinFeeXAF), pataRevenue: pataFee,
          currency: body.currency, description: 'Recharge portefeuille Pata',
          method: 'saspay', provider: 'SASPAY', status: 'PENDING',
          createdAt: FieldValue.serverTimestamp(), confirmedAt: null, failedAt: null,
        }),
      });
      return NextResponse.json({ ...result, amount, fee: pataFee, pataFee });
    }

    const ashtechRates = provider === 'ASHTECH' ? getAshtechPaymentFeeRates(countryCode) : null;
    const payinRate = provider === 'FAPSHI' ? 3 : Number(ashtechRates?.payin);
    if (!Number.isFinite(payinRate) || payinRate < 0) return errorResponse('Les frais de paiement de ce pays ne sont pas configurés.', 503);
    const feeBase = amount + pataFee;
    const paymentProviderFee = Math.round(feeBase * payinRate / 100);
    const grossAmount = feeBase + paymentProviderFee;
    const pataRevenue = pataFee;

    if (provider === 'ASHTECH') {
      const selected = await createAshtechPayment(request, {
        uid, kind: 'wallet', amountXAF: grossAmount,
        countryCode, currency: body.currency, operator: body.operator, phone: body.phone,
        details: { creditedAmountXAF: amount, feeXAF: pataFee, paymentProviderFee, pataRevenue },
        onPrepared: async (reference) => adminDb.collection('deposits').doc(reference).create({
          transId: reference, userId: uid, amount, fee: pataFee, grossAmount,
          paymentProviderFee, pataRevenue, currency: 'XAF',
          description: 'Recharge portefeuille Pata', method: 'mobile_money',
          provider: 'ASHTECH', status: 'PENDING', createdAt: FieldValue.serverTimestamp(),
          confirmedAt: null, failedAt: null,
        }),
      });
      return NextResponse.json({ ...selected, amount, fee: pataFee, pataFee, paymentProviderFee, grossAmount });
    }

    const API_USER = process.env.FAPSHI_API_USER;
    const SECRET_KEY = process.env.FAPSHI_SECRET_KEY;
    if (!API_USER || !SECRET_KEY) return errorResponse('Configuration incomplète.', 500);
    const externalId = 'WALLET-' + randomBytes(12).toString('hex');
    const payload = buildFapshiInitiatePayload({
      amount: grossAmount, email: userData.email || decoded.email || '', userId: uid,
      externalId, redirectUrl: getPataAppUrl(request) + '/wallet',
      message: 'Recharge portefeuille Pata',
    });
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 12000);
    const fapshiRes = await fetch('https://live.fapshi.com/initiate-pay', {
      method: 'POST', headers: { 'Content-Type': 'application/json', apiuser: API_USER, apikey: SECRET_KEY },
      body: JSON.stringify(payload), signal: controller.signal,
    }).catch(() => { clearTimeout(timer); throw new Error('Service indisponible.'); });
    clearTimeout(timer);
    const data = await fapshiRes.json();
    if (!fapshiRes.ok) return errorResponse(data.message || 'Paiement refusé.', 400);
    const checkoutUrl = data.data?.url || data.link || data.url;
    const transId = data.transId || data.data?.transId;
    if (!checkoutUrl || !transId) return errorResponse('Lien indisponible.', 502);
    await adminDb.collection('deposits').doc(transId).set({
      transId, externalId, userId: uid, amount, fee: pataFee, grossAmount, paymentProviderFee, pataRevenue,
      currency: 'XAF', description: payload.message, method: 'fapshi', provider: 'FAPSHI',
      status: 'PENDING', checkoutUrl, createdAt: FieldValue.serverTimestamp(), confirmedAt: null, failedAt: null,
    });
    return NextResponse.json({ success: true, checkoutUrl, transId, amount, fee: pataFee, pataFee, paymentProviderFee, grossAmount });
  } catch (error) { return errorResponse(error.message || 'Impossible de préparer la recharge.', 500); }
}

function validateWalletProviderPayment(providerResponse, deposit, transId) {
  const data = providerResponse?.data && typeof providerResponse.data === 'object'
    ? providerResponse.data : providerResponse;
  const providerTransId = data?.transId || data?.trans_id;
  if (providerTransId && String(providerTransId) !== String(transId)) {
    throw new Error('L’identifiant de transaction ne correspond pas à cette recharge.');
  }
  const expectedAmount = Number(deposit.grossAmount || deposit.amount || 0);
  if (data?.amount !== undefined && data?.amount !== null && data?.amount !== '') {
    const receivedAmount = Number(data.amount);
    if (!Number.isSafeInteger(receivedAmount) || receivedAmount !== expectedAmount) {
      throw new Error('Le montant confirmé ne correspond pas au montant demandé. La recharge reste bloquée pour vérification.');
    }
  }
  return data;
}

async function handleFapshiWebhook(request) {
  try {
    const body = await request.json();
    const transId = String(body.transId || '').trim();
    if (!transId) return NextResponse.json({ received: true });
    const businessPayment = await processFapshiBusinessPayment(transId).catch((error) => {
      console.error('[FAPSHI BUSINESS PAYMENT]', error?.message || error);
      return null;
    });
    if (businessPayment?.handled) return NextResponse.json({ received: true });
    const subscriptionPaymentDoc = await adminDb.collection('subscriptionPayments').doc(transId).get();
    if (subscriptionPaymentDoc.exists) {
      return await handleSubscriptionWebhook(new Request(request.url, {
        method: 'POST', headers: request.headers, body: JSON.stringify(body),
      }));
    }
    const depositRef = adminDb.collection('deposits').doc(transId);
    const cotisationPaymentRef = adminDb.collection('cotisationPayments').doc(transId);
    const goalDirectRef = adminDb.collection('goalDirectPayments').doc(transId);
    const [depDoc, cotisationDoc, goalDirectDoc] = await Promise.all([depositRef.get(), cotisationPaymentRef.get(), goalDirectRef.get()]);
    if ((!depDoc.exists || isTerminalPaymentStatus(depDoc.data()?.status)) && (!cotisationDoc.exists || isTerminalPaymentStatus(cotisationDoc.data()?.status)) && (!goalDirectDoc.exists || isTerminalPaymentStatus(goalDirectDoc.data()?.status))) {
      return NextResponse.json({ received: true });
    }
    const API_USER = process.env.FAPSHI_API_USER;
    const SECRET_KEY = process.env.FAPSHI_SECRET_KEY;
    if (!API_USER || !SECRET_KEY) return NextResponse.json({ received: true });
    const verifyRes = await fetch('https://live.fapshi.com/payment-status/' + transId, {
      headers: { apiuser: API_USER, apikey: SECRET_KEY },
    });
    const verifyData = await verifyRes.json();
    const providerStatus = readProviderPaymentStatus(verifyData);
    const rawProviderStatus = verifyData.status || verifyData.payment_status || verifyData.state || null;
    if (providerStatus === 'CONFIRMED') {
      if (depDoc.exists) {
        validateWalletProviderPayment(verifyData, depDoc.data() || {}, transId);
        await adminDb.runTransaction(async (transaction) => {
          const fresh = await transaction.get(depositRef);
          if (!fresh.exists || isTerminalPaymentStatus(fresh.data()?.status)) return;
          const userRef = adminDb.collection('users').doc(fresh.data().userId);
          const userDoc = await transaction.get(userRef);
          if (!userDoc.exists) throw new Error('Utilisateur introuvable pour cette recharge.');
          transaction.update(userRef, { balance: (Number(userDoc.data().balance) || 0) + Number(fresh.data().amount || 0) });
          transaction.update(depositRef, { status: 'CONFIRMED', providerStatus: rawProviderStatus || 'SUCCESSFUL', confirmedAt: FieldValue.serverTimestamp() });
        });
      } else if (cotisationDoc.exists) {
        validateCotisationProviderPayment(verifyData, cotisationDoc.data(), transId);
        await confirmCotisationPayment(transId);
      } else if (goalDirectDoc.exists) {
        const goalPayment = goalDirectDoc.data() || {};
        const expected = Number(goalPayment.grossAmount || 0);
        if (verifyData.amount !== undefined && verifyData.amount !== null && Math.round(Number(verifyData.amount)) !== expected) {
          throw new Error('Le montant confirmé ne correspond pas au versement vers l’épargne.');
        }
        const goalRef = adminDb.collection('users').doc(goalPayment.userId).collection('goals').doc(goalPayment.goalId);
        const goalDepositRef = goalRef.collection('deposits').doc(transId);
        await adminDb.runTransaction(async (transaction) => {
          const [fresh, goalSnap, depositSnap] = await Promise.all([
            transaction.get(goalDirectRef), transaction.get(goalRef), transaction.get(goalDepositRef),
          ]);
          if (!fresh.exists || isTerminalPaymentStatus(fresh.data()?.status)) return;
          if (!goalSnap.exists) throw new Error('Objectif d’épargne introuvable.');
          if (!depositSnap.exists) transaction.create(goalDepositRef, {
            amount: Number(fresh.data()?.amount || 0), date: getDoualaDateKey(),
            source: 'mobile_money', paymentReference: transId, createdAt: FieldValue.serverTimestamp(),
          });
          const currentGoal = goalSnap.data() || {};
          transaction.update(goalRef, {
            payoutReserveXAF: Math.max((Number(currentGoal.payoutReserveXAF) || 0) + (Number(fresh.data()?.payoutReserveXAF) || 0), Number(fresh.data()?.payoutReserveTotalXAF) || 0),
            ...((fresh.data()?.payoutDestination) ? { payoutDestination: fresh.data()?.payoutDestination } : {}),
          });
          transaction.update(goalDirectRef, { status: 'CONFIRMED', confirmedAt: FieldValue.serverTimestamp() });
        });
      }
    } else if (isFailedPaymentStatus(providerStatus)) {
      const timestampField = providerStatus === 'CANCELLED' ? 'cancelledAt' : providerStatus === 'EXPIRED' ? 'expiredAt' : 'failedAt';
      if (depDoc.exists && !isTerminalPaymentStatus(depDoc.data()?.status)) {
        await depositRef.set({ status: providerStatus, providerStatus: rawProviderStatus || providerStatus, [timestampField]: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp() }, { merge: true });
      } else if (goalDirectDoc.exists && !isTerminalPaymentStatus(goalDirectDoc.data()?.status)) {
        await goalDirectRef.set({ status: providerStatus, providerStatus: rawProviderStatus || providerStatus, [timestampField]: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp() }, { merge: true });
      } else if (cotisationDoc.exists && !isTerminalPaymentStatus(cotisationDoc.data()?.status)) {
        await releaseCotisationPayment(transId, providerStatus);
      }
    } else if (depDoc.exists && providerStatus !== 'UNKNOWN') {
      await depositRef.set({ status: providerStatus, providerStatus: rawProviderStatus, updatedAt: FieldValue.serverTimestamp() }, { merge: true });
    }
    return NextResponse.json({ received: true });
  } catch (error) {
    console.error('[FAPSHI DEPOSIT WEBHOOK]', error.message || error);
    return NextResponse.json({ received: true });
  }
}

async function handleFapshiStatus(request) {
  try {
    const decoded = await authenticate(request);
    const body = await request.json().catch(() => ({}));
    const transId = String(body.transId || body.reference || '').trim();
    if (!transId || transId.includes('/')) return errorResponse('Transaction introuvable.', 404);

    const depositRef = adminDb.collection('deposits').doc(transId);
    const cotisationRef = adminDb.collection('cotisationPayments').doc(transId);
    const goalDirectRef = adminDb.collection('goalDirectPayments').doc(transId);
    const [depDoc, cotDoc, goalDirectDoc] = await Promise.all([depositRef.get(), cotisationRef.get(), goalDirectRef.get()]);

    let record = null;
    let kind = '';
    if (depDoc.exists && depDoc.data()?.userId === decoded.uid) { record = depDoc.data() || {}; kind = 'wallet'; }
    else if (cotDoc.exists && cotDoc.data()?.userId === decoded.uid) { record = cotDoc.data() || {}; kind = 'cotisation'; }
    else if (goalDirectDoc.exists && goalDirectDoc.data()?.userId === decoded.uid) { record = goalDirectDoc.data() || {}; kind = 'goal'; }
    else return errorResponse('Transaction introuvable.', 404);

    const storedStatus = resolvePaymentStatus(record.status, record.createdAt);
    const targetRef = kind === 'wallet' ? depositRef : kind === 'cotisation' ? cotisationRef : goalDirectRef;
    if (isTerminalPaymentStatus(storedStatus)) {
      return NextResponse.json({ success: true, status: storedStatus, reference: transId });
    }
    if (storedStatus !== normalizePaymentStatus(record.status)) {
      await targetRef.set({
        status: storedStatus,
        providerStatus: record.providerStatus || record.status || null,
        reconciliationRequiredAt: FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp(),
      }, { merge: true });
    }

    const API_USER = process.env.FAPSHI_API_USER;
    const SECRET_KEY = process.env.FAPSHI_SECRET_KEY;
    if (!API_USER || !SECRET_KEY) return errorResponse('La vérification Fapshi n’est pas configurée.', 503);
    const res = await fetch('https://live.fapshi.com/payment-status/' + encodeURIComponent(transId), {
      headers: { apiuser: API_USER, apikey: SECRET_KEY },
      cache: 'no-store',
    });
    if (!res.ok) return NextResponse.json({ success: true, status: storedStatus, reference: transId });
    const data = await res.json().catch(() => ({}));
    const providerStatus = readProviderPaymentStatus(data);
    const rawProviderStatus = data.status || data.payment_status || data.paymentStatus || data.state || null;

    if (providerStatus === 'CONFIRMED') {
      if (kind === 'wallet') {
        validateWalletProviderPayment(data, record, transId);
        await adminDb.runTransaction(async (transaction) => {
          const fresh = await transaction.get(depositRef);
          if (!fresh.exists || isTerminalPaymentStatus(fresh.data()?.status)) return;
          const userRef = adminDb.collection('users').doc(decoded.uid);
          const userDoc = await transaction.get(userRef);
          if (!userDoc.exists) throw new Error('Utilisateur introuvable.');
          transaction.update(userRef, { balance: (Number(userDoc.data().balance) || 0) + Number(fresh.data().amount || 0) });
          transaction.update(depositRef, {
            status: 'CONFIRMED', providerStatus: rawProviderStatus || 'SUCCESSFUL',
            confirmedAt: FieldValue.serverTimestamp(),
          });
        });
      } else if (kind === 'cotisation') {
        validateCotisationProviderPayment(data, record, transId);
        await confirmCotisationPayment(transId);
      } else if (kind === 'goal') {
        const goalPayment = record;
        if (data.amount !== undefined && data.amount !== null && Math.round(Number(data.amount)) !== Number(goalPayment.grossAmount)) {
          return errorResponse('Le montant confirmé ne correspond pas au versement.', 409);
        }
        const goalRef = adminDb.collection('users').doc(decoded.uid).collection('goals').doc(goalPayment.goalId);
        const goalDepositRef = goalRef.collection('deposits').doc(transId);
        await adminDb.runTransaction(async (transaction) => {
          const [fresh, goalSnap, depositSnap] = await Promise.all([
            transaction.get(goalDirectRef), transaction.get(goalRef), transaction.get(goalDepositRef),
          ]);
          if (!fresh.exists || isTerminalPaymentStatus(fresh.data()?.status)) return;
          if (!goalSnap.exists) throw new Error('Objectif d’épargne introuvable.');
          if (!depositSnap.exists) transaction.create(goalDepositRef, {
            amount: Number(fresh.data()?.amount || 0), date: getDoualaDateKey(),
            source: 'mobile_money', paymentReference: transId, createdAt: FieldValue.serverTimestamp(),
          });
          const currentGoal = goalSnap.data() || {};
          transaction.update(goalRef, {
            payoutReserveXAF: Math.max((Number(currentGoal.payoutReserveXAF) || 0) + (Number(fresh.data()?.payoutReserveXAF) || 0), Number(fresh.data()?.payoutReserveTotalXAF) || 0),
            ...(fresh.data()?.payoutDestination ? { payoutDestination: fresh.data()?.payoutDestination } : {}),
          });
          transaction.update(goalDirectRef, { status: 'CONFIRMED', providerStatus: rawProviderStatus || 'SUCCESSFUL', confirmedAt: FieldValue.serverTimestamp() });
        });
      }
      return NextResponse.json({ success: true, status: 'CONFIRMED', reference: transId });
    }

    if (isFailedPaymentStatus(providerStatus)) {
      const timestampField = providerStatus === 'CANCELLED' ? 'cancelledAt' : providerStatus === 'EXPIRED' ? 'expiredAt' : 'failedAt';
      if (kind === 'wallet') {
        await depositRef.set({
          status: providerStatus, providerStatus: rawProviderStatus || providerStatus,
          [timestampField]: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp(),
        }, { merge: true });
      } else if (kind === 'cotisation') {
        await releaseCotisationPayment(transId, providerStatus);
      } else if (kind === 'goal') {
        await goalDirectRef.set({
          status: providerStatus, providerStatus: rawProviderStatus || providerStatus,
          [timestampField]: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp(),
        }, { merge: true });
      }
      return NextResponse.json({ success: true, status: providerStatus, reference: transId });
    }

    const nextStatus = resolvePaymentStatus(providerStatus, record.createdAt);
    await targetRef.set({
      status: nextStatus,
      providerStatus: rawProviderStatus,
      ...(nextStatus === 'RECONCILIATION_REQUIRED' ? { reconciliationRequiredAt: FieldValue.serverTimestamp() } : {}),
      updatedAt: FieldValue.serverTimestamp(),
    }, { merge: true });
    return NextResponse.json({ success: true, status: nextStatus, reference: transId });
  } catch (error) {
    return errorResponse(error.message || 'Impossible de vérifier le paiement.', 500);
  }
}

/* ═══════════════════ ROUTES ABONNEMENT ═══════════════════ */


async function reserveReferralDiscount(uid) {
  const referralRef = adminDb.collection('referrals').doc(uid);
  const reservationKey = randomBytes(18).toString('hex');
  return adminDb.runTransaction(async (transaction) => {
    const referralSnap = await transaction.get(referralRef);
    if (!referralSnap.exists) return { eligible: false, reservationKey: null };
    const referral = referralSnap.data() || {};
    if (referral.status !== 'PENDING_PREMIUM' || referral.discountUsed === true) {
      return { eligible: false, reservationKey: null };
    }
    if (Number(referral.discountReservedUntil || 0) > Date.now()) {
      throw new Error('Un paiement Premium avec ta remise de parrainage est déjà en attente. Termine-le ou attends son expiration avant de recommencer.');
    }
    transaction.set(referralRef, {
      discountReservationKey: reservationKey,
      discountReservedUntil: Date.now() + 30 * 60 * 1000,
      updatedAt: FieldValue.serverTimestamp(),
    }, { merge: true });
    return { eligible: true, reservationKey };
  });
}

async function releaseReferralDiscount(uid, reservationKey) {
  if (!uid || !reservationKey) return;
  const referralRef = adminDb.collection('referrals').doc(uid);
  await adminDb.runTransaction(async (transaction) => {
    const referralSnap = await transaction.get(referralRef);
    if (!referralSnap.exists) return;
    const referral = referralSnap.data() || {};
    if (referral.discountReservationKey !== reservationKey || referral.status !== 'PENDING_PREMIUM') return;
    transaction.set(referralRef, {
      discountReservationKey: FieldValue.delete(),
      discountReservedUntil: FieldValue.delete(),
      updatedAt: FieldValue.serverTimestamp(),
    }, { merge: true });
  });
}

function referralPremiumPrice(months, discounted) {
  return calculatePremiumPricing(months, discounted).totalAmount;
}

async function handleSubscriptionCheckout(request) {
  let referralReservation = null;
  let uid = '';
  try {
    const decoded = await authenticate(request);
    uid = decoded.uid;
    const body = await request.json();
    const months = Math.max(1, Math.min(12, parseInt(body.months, 10) || 1));
    const userDoc = await adminDb.collection('users').doc(uid).get();
    const userData = userDoc.exists ? userDoc.data() : {};
    referralReservation = await reserveReferralDiscount(uid);
    const pricing = calculatePremiumPricing(months, referralReservation.eligible);
    const amount = referralPremiumPrice(months, referralReservation.eligible);
    const countryCode = String(body.countryCode || 'CM').trim().toUpperCase();
    if (countryCode !== 'CM') {
      const selected = await createAshtechPayment(request, {
        uid, kind: 'premium', amountXAF: amount,
        countryCode, currency: body.currency, operator: body.operator, phone: body.phone,
        details: { months, grantedMonths: months, amount, regularAmount: pricing.regularAmount,
          bundleDiscount: pricing.bundleSavings, referralDiscount: pricing.referralDiscount,
          totalSavings: pricing.totalSavings, referralDiscountApplied: referralReservation.eligible === true,
          referralReservationKey: referralReservation.reservationKey || null,
          email: userData.email || decoded.email || '', displayName: userData.displayName || 'Client' },
        onPrepared: async (reference) => adminDb.collection('subscriptionPayments').doc(reference).create({
          transId: reference, userId: uid, amount, months, grantedMonths: months,
          regularAmount: pricing.regularAmount, bundleDiscount: pricing.bundleSavings,
          referralDiscount: pricing.referralDiscount, totalSavings: pricing.totalSavings,
          method: 'mobile_money', paymentProviderFee: Math.round(amount * 0.03),
          status: 'PENDING', referralDiscountApplied: referralReservation.eligible === true,
          referralReservationKey: referralReservation.reservationKey || null,
          createdAt: FieldValue.serverTimestamp(),
        }),
      });
      return NextResponse.json(selected);
    }

    const API_USER = process.env.FAPSHI_API_USER;
    const SECRET_KEY = process.env.FAPSHI_SECRET_KEY;
    if (!API_USER || !SECRET_KEY) return errorResponse('Configuration incomplète.', 500);

    const externalId = 'PREMIUM-' + randomBytes(12).toString('hex');
    const payload = buildFapshiInitiatePayload({
      amount, email: userData.email || decoded.email || '', userId: uid,
      externalId, redirectUrl: getPataAppUrl(request) + '/premium',
      message: 'Abonnement Pata Premium (' + months + ' mois)',
    });

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 12000);
    let res;
    try {
      res = await fetch('https://live.fapshi.com/initiate-pay', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', apiuser: API_USER, apikey: SECRET_KEY },
        body: JSON.stringify(payload),
        signal: controller.signal,
      });
    } catch {
      clearTimeout(timer);
      if (referralReservation.eligible) await releaseReferralDiscount(uid, referralReservation.reservationKey);
      referralReservation = null;
      return errorResponse('Service indisponible. Réessaie plus tard.', 503);
    }
    clearTimeout(timer);

    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      if (referralReservation.eligible) await releaseReferralDiscount(uid, referralReservation.reservationKey);
      referralReservation = null;
      return errorResponse(data.message || 'Paiement refusé.', 400);
    }

    const checkoutUrl = data.data?.url || data.link || data.url;
    const transId = data.transId || data.data?.transId;
    if (!checkoutUrl || !transId) {
      if (referralReservation.eligible) await releaseReferralDiscount(uid, referralReservation.reservationKey);
      referralReservation = null;
      return errorResponse('Lien indisponible.', 502);
    }

    await adminDb.collection('subscriptionPayments').doc(transId).set({
      transId,
      externalId,
      userId: uid,
      amount,
      months,
      grantedMonths: months,
      regularAmount: pricing.regularAmount,
      bundleDiscount: pricing.bundleSavings,
      referralDiscount: pricing.referralDiscount,
      totalSavings: pricing.totalSavings,
      method: 'fapshi',
      paymentProviderFee: Math.round(amount * 0.03),
      status: 'PENDING',
      checkoutUrl,
      referralDiscountApplied: referralReservation.eligible === true,
      referralReservationKey: referralReservation.reservationKey || null,
      createdAt: FieldValue.serverTimestamp(),
    });
    return NextResponse.json({ success: true, checkoutUrl, transId, amount, referralDiscountApplied: referralReservation.eligible === true });
  } catch (error) {
    if (uid && referralReservation?.eligible) {
      await releaseReferralDiscount(uid, referralReservation.reservationKey).catch(() => {});
    }
    return errorResponse(error.message || 'Impossible de préparer le paiement Premium.', 500);
  }
}
async function handleSubscriptionPayWithBalance(request) {
  try {
    const decoded = await authenticate(request);
    const uid = decoded.uid;
    const body = await request.json();
    const requestedMonths = Number(body.months);
    const months = Math.floor(requestedMonths);
    if (!Number.isInteger(months) || months < 1 || months > 12) return errorResponse('Choisis une durée comprise entre 1 et 12 mois.', 400);

    const userRef = adminDb.collection('users').doc(uid);
    const referralRef = adminDb.collection('referrals').doc(uid);
    const paymentRef = adminDb.collection('subscriptionPayments').doc();
    const result = await adminDb.runTransaction(async (transaction) => {
      const [userDoc, referralSnap] = await Promise.all([
        transaction.get(userRef),
        transaction.get(referralRef),
      ]);
      if (!userDoc.exists) throw new Error('Utilisateur introuvable.');
      const userData = userDoc.data() || {};
      const referral = referralSnap.exists ? referralSnap.data() || {} : {};
      const isReferred = referral.status === 'PENDING_PREMIUM' && referral.discountUsed !== true;
      if (isReferred && Number(referral.discountReservedUntil || 0) > Date.now()) {
        throw new Error('Un paiement Premium avec la remise de parrainage est déjà en attente. Termine-le ou attends son expiration.');
      }
      const pricing = calculatePremiumPricing(months, isReferred);
      const amount = referralPremiumPrice(months, isReferred);
      const balance = Number(userData.balance) || 0;
      if (balance < amount) throw new Error(`Solde insuffisant. Ton solde est de ${balance.toLocaleString('fr-FR')} FCFA; il manque ${(amount - balance).toLocaleString('fr-FR')} FCFA.`);

      const referrerUid = isReferred ? String(referral.referrerUid || '') : '';
      const referrerRef = referrerUid ? adminDb.collection('users').doc(referrerUid) : null;
      const ledgerRef = referrerRef ? referrerRef.collection('referralTransactions').doc('invite-' + uid) : null;
      const nestedReferralRef = referrerRef ? referrerRef.collection('referrals').doc(uid) : null;
      let referrerSnap = null;
      let ledgerSnap = null;
      if (referrerRef) {
        [referrerSnap, ledgerSnap] = await Promise.all([
          transaction.get(referrerRef),
          transaction.get(ledgerRef),
        ]);
      }

      const now = new Date();
      const currentValue = userData.premiumUntil;
      const currentExpiry = currentValue?.toDate ? currentValue.toDate() : new Date(currentValue || 0);
      const baseDate = currentExpiry > now ? currentExpiry : now;
      const grantedMonths = Math.max(1, Math.min(12, Number(months) || 1));
      const newExpiration = new Date(baseDate.getTime() + grantedMonths * 30 * 86400000);
      transaction.update(userRef, {
        balance: balance - amount,
        premiumUntil: newExpiration.toISOString(),
        lastPaymentDate: now.toISOString(),
        lastPaymentAmount: amount,
        lastPaymentMethod: 'balance',
        premiumLastStartDate: now.toISOString(),
        ...(isReferred ? { referralDiscountUsed: true } : {}),
      });
      transaction.create(paymentRef, {
        transId: paymentRef.id,
        userId: uid,
        amount,
        months,
        grantedMonths: months,
        regularAmount: pricing.regularAmount,
        bundleDiscount: pricing.bundleSavings,
        referralDiscount: pricing.referralDiscount,
        totalSavings: pricing.totalSavings,
        status: 'CONFIRMED',
        method: 'balance',
        referralDiscountApplied: isReferred,
        createdAt: FieldValue.serverTimestamp(),
        confirmedAt: FieldValue.serverTimestamp(),
      });

      let reward = null;
      if (isReferred && referrerRef && referrerSnap?.exists) {
        const rewardAmount = 1000;
        if (!ledgerSnap?.exists) {
          const referrerData = referrerSnap.data() || {};
          transaction.update(referrerRef, { referralBalance: (Number(referrerData.referralBalance) || 0) + rewardAmount });
          transaction.create(ledgerRef, {
            type: 'REWARD',
            amount: rewardAmount,
            invitedUid: uid,
            invitedName: userData.displayName || decoded.email || 'Filleul',
            status: 'CONFIRMED',
            sourcePaymentId: paymentRef.id,
            createdAt: FieldValue.serverTimestamp(),
          });
          reward = { referrerUid, invitedName: userData.displayName || decoded.email || 'Filleul' };
        }
        const referralUpdate = {
          status: 'REWARDED',
          discountUsed: true,
          rewardedAmount: rewardAmount,
          premiumPaymentId: paymentRef.id,
          rewardedAt: FieldValue.serverTimestamp(),
          discountReservationKey: FieldValue.delete(),
          discountReservedUntil: FieldValue.delete(),
          updatedAt: FieldValue.serverTimestamp(),
        };
        transaction.set(referralRef, referralUpdate, { merge: true });
        transaction.set(nestedReferralRef, referralUpdate, { merge: true });
      }
      return { newExpiration: newExpiration.toISOString(), amount, referralDiscountApplied: isReferred, reward };
    });

    if (result.reward) {
      try {
        const referrerDoc = await adminDb.collection('users').doc(result.reward.referrerUid).get();
        const referrer = referrerDoc.exists ? referrerDoc.data() || {} : {};
        if (referrer.email) {
          await sendPataEmail({
            to: referrer.email,
            subject: 'Ton bonus de parrainage Pata est disponible',
            html: referralRewardActivatedEmail({ referrerName: referrer.displayName, invitedName: result.reward.invitedName }),
            idempotencyKey: 'pata-referral-reward-' + uid,
          });
        }
      } catch (emailError) { console.warn('[PATA REFERRAL REWARD EMAIL]', emailError.message || emailError); }
    }
    return NextResponse.json({ success: true, ...result, reward: undefined });
  } catch (error) { return errorResponse(error.message || 'Impossible de confirmer le paiement Premium.', 500); }
}
async function handleSubscriptionWebhook(request) {
  try {
    const body = await request.json();
    const transId = String(body.transId || '').trim();
    if (!transId) return NextResponse.json({ received: true });

    const paymentRef = adminDb.collection('subscriptionPayments').doc(transId);
    const paymentDoc = await paymentRef.get();
    if (!paymentDoc.exists || paymentDoc.data()?.status === 'CONFIRMED') return NextResponse.json({ received: true });

    const API_USER = process.env.FAPSHI_API_USER;
    const SECRET_KEY = process.env.FAPSHI_SECRET_KEY;
    const verifyRes = await fetch(`https://live.fapshi.com/payment-status/${encodeURIComponent(transId)}`, {
      headers: { apiuser: API_USER, apikey: SECRET_KEY },
      cache: 'no-store',
      signal: AbortSignal.timeout(12000),
    });
    const verifyData = await verifyRes.json().catch(() => ({}));
    const realStatus = String(verifyData.status || '').toUpperCase();

    if (realStatus !== 'SUCCESSFUL') {
      if (['FAILED', 'EXPIRED', 'CANCELED', 'REVERSED'].includes(realStatus)) {
        await paymentRef.update({ status: 'FAILED', failedAt: FieldValue.serverTimestamp() });
        const pending = paymentDoc.data() || {};
        if (pending.referralReservationKey) {
          await releaseReferralDiscount(pending.userId, pending.referralReservationKey).catch(() => {});
        }
      }
      return NextResponse.json({ received: true });
    }

    const payment = paymentDoc.data() || {};
    if (verifyData.amount !== undefined && verifyData.amount !== null && verifyData.amount !== '') {
      const verifiedAmount = Math.round(Number(verifyData.amount));
      if (!Number.isSafeInteger(verifiedAmount) || verifiedAmount !== Number(payment.amount)) {
        console.error('[PATA PREMIUM WEBHOOK] Amount mismatch', transId);
        return NextResponse.json({ received: true, verificationPending: true });
      }
    }

    const userRef = adminDb.collection('users').doc(payment.userId);
    const referralRef = adminDb.collection('referrals').doc(payment.userId);
    const result = await adminDb.runTransaction(async (transaction) => {
      const [freshPayment, userSnap, referralSnap] = await Promise.all([
        transaction.get(paymentRef),
        transaction.get(userRef),
        transaction.get(referralRef),
      ]);
      if (!freshPayment.exists || freshPayment.data()?.status === 'CONFIRMED') return { confirmed: true, duplicate: true };
      if (freshPayment.data()?.status !== 'PENDING') return { confirmed: false };
      if (!userSnap.exists) throw new Error('Profil utilisateur introuvable.');
      const userData = userSnap.data() || {};
      const now = new Date();
      const currentPremiumValue = userData.premiumUntil;
      const currentPremiumUntil = currentPremiumValue?.toDate ? currentPremiumValue.toDate() : new Date(currentPremiumValue || 0);
      const baseDate = currentPremiumUntil > now ? currentPremiumUntil : now;
      const grantedMonths = Math.max(1, Math.min(12, Number(payment.grantedMonths || payment.months || 1)));
      const newExpiration = new Date(baseDate.getTime() + grantedMonths * 30 * 24 * 60 * 60 * 1000);

      let reward = null;
      const referral = referralSnap.exists ? referralSnap.data() || {} : {};
      const shouldReward = referral.status === 'PENDING_PREMIUM' && referral.referrerUid && referral.referrerUid !== payment.userId;
      let referrerRef = null;
      let referrerSnap = null;
      let ledgerRef = null;
      let ledgerSnap = null;
      if (shouldReward) {
        referrerRef = adminDb.collection('users').doc(referral.referrerUid);
        ledgerRef = referrerRef.collection('referralTransactions').doc('invite-' + payment.userId);
        [referrerSnap, ledgerSnap] = await Promise.all([
          transaction.get(referrerRef),
          transaction.get(ledgerRef),
        ]);
      }

      transaction.update(userRef, {
        premiumUntil: newExpiration.toISOString(),
        lastPaymentDate: now.toISOString(),
        lastPaymentAmount: payment.amount,
        lastPaymentMethod: 'fapshi',
        ...(shouldReward ? { referralDiscountUsed: true } : {}),
      });
      transaction.update(paymentRef, {
        status: 'CONFIRMED',
        method: 'fapshi',
        paymentProviderFee: Math.round(Number(payment.amount || 0) * 0.03),
        confirmedAt: FieldValue.serverTimestamp(),
      });

      if (shouldReward) {
        const rewardAmount = 1000;
        if (referrerSnap?.exists && !ledgerSnap?.exists) {
          const referrerData = referrerSnap.data() || {};
          transaction.update(referrerRef, { referralBalance: (Number(referrerData.referralBalance) || 0) + rewardAmount });
          transaction.create(ledgerRef, {
            type: 'REWARD',
            amount: rewardAmount,
            invitedUid: payment.userId,
            invitedName: userData.displayName || payment.email || 'Filleul',
            status: 'CONFIRMED',
            sourcePaymentId: transId,
            createdAt: FieldValue.serverTimestamp(),
          });
          reward = {
            referrerUid: referral.referrerUid,
            invitedName: userData.displayName || payment.email || 'Filleul',
          };
        }
        const referralUpdate = {
          status: 'REWARDED',
          discountUsed: true,
          rewardedAmount: rewardAmount,
          premiumPaymentId: transId,
          rewardedAt: FieldValue.serverTimestamp(),
          discountReservationKey: FieldValue.delete(),
          discountReservedUntil: FieldValue.delete(),
          updatedAt: FieldValue.serverTimestamp(),
        };
        transaction.set(referralRef, referralUpdate, { merge: true });
        transaction.set(
          adminDb.collection('users').doc(referral.referrerUid).collection('referrals').doc(payment.userId),
          referralUpdate,
          { merge: true }
        );
      }
      return { confirmed: true, newExpiration: newExpiration.toISOString(), reward };
    });

    if (result.reward) {
      try {
        const referrerDoc = await adminDb.collection('users').doc(result.reward.referrerUid).get();
        const referrer = referrerDoc.exists ? referrerDoc.data() || {} : {};
        if (referrer.email) {
          await sendPataEmail({
            to: referrer.email,
            subject: 'Ton bonus de parrainage Pata est disponible',
            html: referralRewardActivatedEmail({ referrerName: referrer.displayName, invitedName: result.reward.invitedName }),
            idempotencyKey: 'pata-referral-reward-' + payment.userId,
          });
        }
      } catch (emailError) { console.warn('[PATA REFERRAL REWARD EMAIL]', emailError.message || emailError); }
    }
    return NextResponse.json({ received: true });
  } catch (error) {
    console.error('[PATA PREMIUM WEBHOOK]', error.message || error);
    return NextResponse.json({ received: true });
  }
}
async function handleNotificationsInbox(request) {
  try {
    const { uid } = await authenticate(request);
    const url = new URL(request.url);
    const limit = Math.max(10, Math.min(100, Number(url.searchParams.get('limit')) || 50));
    const cursor = String(url.searchParams.get('cursor') || '').trim().slice(0, 150);
    const notificationsRef = adminDb.collection('users').doc(uid).collection('notifications');
    let query = notificationsRef.orderBy('createdAt', 'desc');
    if (cursor) {
      if (cursor.includes('/')) return errorResponse('Repère de notification invalide.', 400);
      const cursorDoc = await notificationsRef.doc(cursor).get();
      if (!cursorDoc.exists) return errorResponse('L’historique a changé. Actualise les notifications.', 409);
      query = query.startAfter(cursorDoc);
    }
    const snapshot = await query.limit(limit + 1).get();
    const hasMore = snapshot.docs.length > limit;
    const docs = snapshot.docs.slice(0, limit);
    const notifications = docs.map((document) => {
      const data = serializeAdminValue(document.data()) || {};
      const isRead = !isNotificationUnread(data);
      return { id: document.id, ...data, read: isRead, isRead };
    });
    const unreadCount = notifications.filter((item) => !item.isRead).length;
    const readCount = notifications.length - unreadCount;
    return NextResponse.json({
      success: true, notifications, unreadCount, readCount, hasMore,
      nextCursor: hasMore && docs.length ? docs[docs.length - 1].id : null,
    });
  } catch (error) {
    return errorResponse(error.message || 'Impossible de charger les notifications.', 401);
  }
}

async function handleNotificationRead(request) {
  try {
    const { uid } = await authenticate(request);
    const body = await request.json();
    const notificationsRef = adminDb.collection('users').doc(uid).collection('notifications');

    if (body.markAll === true) {
      let cursor = null;
      let hasMore = true;
      let updatedCount = 0;
      while (hasMore) {
        let pageQuery = notificationsRef.orderBy('createdAt', 'desc').limit(450);
        if (cursor) pageQuery = pageQuery.startAfter(cursor);
        const snapshot = await pageQuery.get();
        if (!snapshot.docs.length) break;

        const notificationBatch = adminDb.batch();
        const deliveryLogBatch = adminDb.batch();
        const readAt = new Date();
        let pageUpdated = 0;
        let deliveryLogsUpdated = 0;
        snapshot.docs.forEach((document) => {
          const data = document.data() || {};
          if (!isNotificationUnread(data)) return;
          notificationBatch.update(document.ref, { read: true, readAt });
          const trackingLogId = String(data.trackingLogId || '');
          if (/^[a-f0-9]{64}$/.test(trackingLogId)) {
            deliveryLogBatch.set(
              adminDb.collection('notificationDeliveryLogs').doc(trackingLogId),
              { read: true, readAt, updatedAt: readAt },
              { merge: true }
            );
            deliveryLogsUpdated += 1;
          }
          pageUpdated += 1;
        });
        if (pageUpdated) await notificationBatch.commit();
        if (deliveryLogsUpdated) await deliveryLogBatch.commit();
        updatedCount += pageUpdated;
        cursor = snapshot.docs[snapshot.docs.length - 1];
        hasMore = snapshot.docs.length === 450;
      }
      return NextResponse.json({ success: true, updatedCount });
    }

    const notificationId = String(body.notificationId || '').trim().slice(0, 150);
    if (!notificationId || notificationId.includes('/')) return errorResponse('Notification invalide.', 400);
    const notificationRef = notificationsRef.doc(notificationId);
    const notificationSnap = await notificationRef.get();
    if (!notificationSnap.exists) return errorResponse('Cette notification n’existe plus.', 404);
    const readAt = new Date();
    const notificationData = notificationSnap.data() || {};
    const batch = adminDb.batch();
    batch.set(notificationRef, { read: true, readAt }, { merge: true });
    const trackingLogId = String(notificationData.trackingLogId || '');
    if (/^[a-f0-9]{64}$/.test(trackingLogId)) {
      batch.set(
        adminDb.collection('notificationDeliveryLogs').doc(trackingLogId),
        { read: true, readAt, updatedAt: readAt },
        { merge: true }
      );
    }
    await batch.commit();
    return NextResponse.json({ success: true, tracked: /^[a-f0-9]{64}$/.test(trackingLogId) });
  } catch (error) {
    return errorResponse(error.message || 'Impossible de marquer les notifications comme lues.', 400);
  }
}

async function handleNotificationSubscription(request, remove = false) {
  try {
    const { uid } = await authenticate(request);
    const body = await request.json();
    const userRef = adminDb.collection('users').doc(uid);

    if (body.subscription) {
      const subscription = normalizeWebPushSubscription(body.subscription);
      const subscriptionId = webPushSubscriptionId(subscription.endpoint);
      const subscriptionRef = userRef.collection('webPushSubscriptions').doc(subscriptionId);
      if (remove) {
        await subscriptionRef.delete().catch(() => {});
      } else {
        await subscriptionRef.set({
          endpoint: subscription.endpoint,
          expirationTime: subscription.expirationTime,
          keys: subscription.keys,
          updatedAt: FieldValue.serverTimestamp(),
          createdAt: FieldValue.serverTimestamp(),
        }, { merge: true });
      }
      const [freshUser, countSnapshot] = await Promise.all([
        userRef.get(),
        userRef.collection('webPushSubscriptions').count().get(),
      ]);
      const tokens = Array.isArray(freshUser.data()?.pushTokens)
        ? freshUser.data().pushTokens.filter((token) => typeof token === 'string' && token.length > 20)
        : [];
      const webPushDeviceCount = Number(countSnapshot.data()?.count) || 0;
      await userRef.set({
        webPushDeviceCount,
        notificationsEnabled: webPushDeviceCount + tokens.length > 0,
        notificationsUpdatedAt: FieldValue.serverTimestamp(),
        ...(remove
          ? { lastWebPushRemovedAt: FieldValue.serverTimestamp() }
          : { lastWebPushTokenSyncedAt: FieldValue.serverTimestamp(), lastPushErrorCode: FieldValue.delete() }),
      }, { merge: true });
      return NextResponse.json({ success: true, channel: 'webpush', deviceCount: webPushDeviceCount + tokens.length });
    }

    const token = String(body.token || '').trim();
    if (token.length < 40 || token.length > 4096) return errorResponse('Jeton de notification invalide.', 400);
    if (remove) {
      await userRef.set({
        pushTokens: FieldValue.arrayRemove(token),
        supportRemoteInputTokens: FieldValue.arrayRemove(token),
        notificationsUpdatedAt: FieldValue.serverTimestamp(),
        lastPushTokenRemovedAt: FieldValue.serverTimestamp(),
      }, { merge: true });
    } else {
      await userRef.set({
        pushTokens: FieldValue.arrayUnion(token),
        ...(body.supportRemoteInput === true ? { supportRemoteInputTokens: FieldValue.arrayUnion(token) } : {}),
        notificationsEnabled: true,
        notificationsUpdatedAt: FieldValue.serverTimestamp(),
        lastPushTokenSyncedAt: FieldValue.serverTimestamp(),
        lastPushErrorCode: FieldValue.delete(),
      }, { merge: true });
    }
    const fresh = await userRef.get();
    const tokens = Array.isArray(fresh.data()?.pushTokens) ? fresh.data().pushTokens : [];
    const webPushDeviceCount = Number(fresh.data()?.webPushDeviceCount) || 0;
    await userRef.set({ notificationsEnabled: tokens.length + webPushDeviceCount > 0 }, { merge: true });
    return NextResponse.json({ success: true, channel: 'fcm' });
  } catch (error) {
    return errorResponse(error.message || 'Impossible d’enregistrer les notifications.', 400);
  }
}



/* ═══════════════════ CODE PIN UTILISATEUR ═══════════════════ */
function makePinHash(pin) {
  const salt = randomBytes(16).toString('hex');
  const hash = scryptSync(pin, salt, 64).toString('hex');
  return { salt, hash };
}

function checkPinHash(pin, saved) {
  if (!saved?.salt || !saved?.hash) return false;
  const candidate = scryptSync(pin, saved.salt, 64);
  const expected = Buffer.from(saved.hash, 'hex');
  return expected.length === candidate.length && timingSafeEqual(candidate, expected);
}

function pinOtpHash(uid, code) {
  const secret = process.env.RESEND_API_KEY || process.env.FIREBASE_SERVICE_ACCOUNT_KEY || 'pata-pin-verification';
  return createHmac('sha256', secret).update(uid + ':' + code).digest('hex');
}

async function handlePinStatus(request) {
  try {
    const { uid } = await authenticate(request);
    const snap = await adminDb.collection('users').doc(uid).collection('private_security').doc('pin').get();
    const data = snap.exists ? snap.data() : {};
    const lockedUntil = Number(data.lockedUntil || 0);
    return NextResponse.json({ success: true, enabled: Boolean(data.hash && data.salt), locked: lockedUntil > Date.now(), lockedUntil: lockedUntil > Date.now() ? lockedUntil : null });
  } catch (error) {
    return errorResponse(error.message || 'Impossible de vérifier le code secret.', 401);
  }
}

async function handlePinSet(request) {
  try {
    const { uid } = await authenticate(request);
    const body = await request.json();
    const pin = String(body.pin || '');
    const currentPin = String(body.currentPin || '');
    if (!/^\d{4}$/.test(pin)) return errorResponse('Le code secret doit contenir exactement 4 chiffres.', 400);
    const ref = adminDb.collection('users').doc(uid).collection('private_security').doc('pin');
    const snap = await ref.get();
    const current = snap.exists ? snap.data() : {};
    if (current.hash) {
      const now = Date.now();
      if (Number(current.lockedUntil || 0) > now) return errorResponse('Trop de tentatives. Réessaie dans quelques minutes ou réinitialise ton code par e-mail.', 429);
      if (!checkPinHash(currentPin, current)) {
        const attempts = (Number(current.failedAttempts) || 0) + 1;
        const lockedUntil = attempts >= 5 ? now + 5 * 60 * 1000 : null;
        await ref.set({ failedAttempts: attempts >= 5 ? 0 : attempts, lockedUntil, lastFailedAt: FieldValue.serverTimestamp() }, { merge: true });
        return errorResponse(lockedUntil ? 'Trop de tentatives. Le code est bloqué pendant 5 minutes.' : 'Le code actuel est incorrect. Utilise la réinitialisation par e-mail si tu l’as oublié.', 401);
      }
    }
    const credential = makePinHash(pin);
    await ref.set({ ...credential, failedAttempts: 0, lockedUntil: null, updatedAt: FieldValue.serverTimestamp() }, { merge: true });
    await adminDb.collection('users').doc(uid).set({ pinEnabled: true }, { merge: true });
    return NextResponse.json({ success: true });
  } catch (error) {
    return errorResponse(error.message || 'Impossible d’enregistrer ce code secret.', 500);
  }
}

async function handlePinDisable(request) {
  try {
    const { uid } = await authenticate(request);
    const body = await request.json();
    const currentPin = String(body.currentPin || '');
    if (!/^\d{4}$/.test(currentPin)) {
      return errorResponse('Saisis les 4 chiffres de ton code PIN actuel pour confirmer la désactivation.', 400);
    }

    const userRef = adminDb.collection('users').doc(uid);
    const ref = userRef.collection('private_security').doc('pin');
    const snap = await ref.get();
    const current = snap.exists ? snap.data() : {};
    if (!current.hash || !current.salt) {
      await userRef.set({ pinEnabled: false }, { merge: true });
      return NextResponse.json({ success: true, enabled: false });
    }

    const now = Date.now();
    if (Number(current.lockedUntil || 0) > now) {
      return errorResponse('Trop de tentatives. Attends la fin du verrouillage ou utilise la réinitialisation par e-mail.', 429);
    }
    if (!checkPinHash(currentPin, current)) {
      const attempts = (Number(current.failedAttempts) || 0) + 1;
      const lockedUntil = attempts >= 5 ? now + 5 * 60 * 1000 : null;
      await ref.set({
        failedAttempts: attempts >= 5 ? 0 : attempts,
        lockedUntil,
        lastFailedAt: FieldValue.serverTimestamp(),
      }, { merge: true });
      return errorResponse(
        lockedUntil
          ? 'Trop de tentatives. La vérification est bloquée pendant 5 minutes.'
          : 'Le code PIN est incorrect. La protection reste activée.',
        401
      );
    }

    await ref.delete();
    await userRef.set({ pinEnabled: false }, { merge: true });
    return NextResponse.json({ success: true, enabled: false });
  } catch (error) {
    return errorResponse(error.message || 'Impossible de désactiver le code PIN.', 500);
  }
}

async function handlePinVerify(request) {
  try {
    const { uid } = await authenticate(request);
    const body = await request.json();
    const pin = String(body.pin || '');
    if (!/^\d{4}$/.test(pin)) return errorResponse('Saisis les 4 chiffres de ton code secret.', 400);
    const ref = adminDb.collection('users').doc(uid).collection('private_security').doc('pin');
    const snap = await ref.get();
    if (!snap.exists || !snap.data()?.hash) return NextResponse.json({ success: true, enabled: false });
    const data = snap.data();
    const now = Date.now();
    if (Number(data.lockedUntil || 0) > now) return errorResponse('Trop de tentatives. Réessaie dans quelques minutes ou réinitialise ton code par e-mail.', 429);
    if (checkPinHash(pin, data)) {
      await ref.set({ failedAttempts: 0, lockedUntil: null, lastVerifiedAt: FieldValue.serverTimestamp() }, { merge: true });
      return NextResponse.json({ success: true });
    }
    const attempts = (Number(data.failedAttempts) || 0) + 1;
    const lockedUntil = attempts >= 5 ? now + 5 * 60 * 1000 : null;
    await ref.set({ failedAttempts: attempts >= 5 ? 0 : attempts, lockedUntil, lastFailedAt: FieldValue.serverTimestamp() }, { merge: true });
    return errorResponse(lockedUntil ? 'Trop de tentatives. Le code est bloqué pendant 5 minutes.' : 'Code secret incorrect.', 401);
  } catch (error) {
    return errorResponse(error.message || 'Vérification du code impossible.', 401);
  }
}

async function handlePinResetRequest(request) {
  try {
    const decoded = await authenticate(request);
    const uid = decoded.uid;
    const userRef = adminDb.collection('users').doc(uid);
    const [profileSnap, pinSnap] = await Promise.all([
      userRef.get(),
      userRef.collection('private_security').doc('pin').get(),
    ]);
    const profile = profileSnap.exists ? profileSnap.data() : {};
    const email = String(profile.email || decoded.email || '').trim();
    if (!email) return errorResponse('Aucune adresse e-mail ne permet de vérifier ce compte.', 400);
    const ref = userRef.collection('private_security').doc('pin');
    const pinData = pinSnap.exists ? pinSnap.data() : {};
    const lastRequested = pinData.resetRequestedAt?.toDate ? pinData.resetRequestedAt.toDate().getTime() : Number(pinData.resetRequestedAt || 0);
    if (lastRequested && Date.now() - lastRequested < 60 * 1000) return errorResponse('Attends une minute avant de demander un nouveau code.', 429);
    const code = String(randomInt(100000, 1000000));
    const expiry = Date.now() + 15 * 60 * 1000;
    await ref.set({
      resetCodeHash: pinOtpHash(uid, code),
      resetExpiresAt: expiry,
      resetAttempts: 0,
      resetRequestedAt: Date.now(),
    }, { merge: true });
    const name = String(profile.displayName || email.split('@')[0] || 'Utilisateur');
    await sendPataEmail({
      to: email,
      subject: 'Ton code de réinitialisation Pata',
      html: pinResetEmail({ code, name }),
      idempotencyKey: `pata-pin-reset-${uid}-${expiry}`,
    });
    return NextResponse.json({ success: true, expiresInMinutes: 15, maskedEmail: email.replace(/^(.{1,2}).+(@.+)$/, '$1•••$2') });
  } catch (error) {
    console.error('[PATA PIN RESET REQUEST]', error.message || error);
    return errorResponse(error.message || 'Impossible d’envoyer le code de vérification.', 502);
  }
}

async function handlePinResetConfirm(request) {
  try {
    const { uid } = await authenticate(request);
    const body = await request.json();
    const code = String(body.code || '');
    const pin = String(body.pin || '');
    if (!/^\d{6}$/.test(code)) return errorResponse('Le code reçu par e-mail doit contenir 6 chiffres.', 400);
    if (!/^\d{4}$/.test(pin)) return errorResponse('Le nouveau code secret doit contenir exactement 4 chiffres.', 400);
    const ref = adminDb.collection('users').doc(uid).collection('private_security').doc('pin');
    const snap = await ref.get();
    if (!snap.exists) return errorResponse('Aucune demande de réinitialisation n’a été trouvée.', 400);
    const data = snap.data();
    if (Number(data.resetExpiresAt || 0) < Date.now()) return errorResponse('Ce code a expiré. Demande-en un nouveau.', 400);
    if ((Number(data.resetAttempts) || 0) >= 5) return errorResponse('Trop de codes incorrects. Demande un nouveau code.', 429);
    const provided = Buffer.from(pinOtpHash(uid, code), 'hex');
    const expected = Buffer.from(String(data.resetCodeHash || ''), 'hex');
    if (provided.length !== expected.length || !timingSafeEqual(provided, expected)) {
      await ref.set({ resetAttempts: (Number(data.resetAttempts) || 0) + 1 }, { merge: true });
      return errorResponse('Le code de vérification est incorrect.', 401);
    }
    const credential = makePinHash(pin);
    await ref.set({
      ...credential,
      failedAttempts: 0,
      lockedUntil: null,
      resetCodeHash: FieldValue.delete(),
      resetExpiresAt: FieldValue.delete(),
      resetAttempts: FieldValue.delete(),
      resetRequestedAt: FieldValue.delete(),
      updatedAt: FieldValue.serverTimestamp(),
    }, { merge: true });
    await adminDb.collection('users').doc(uid).set({ pinEnabled: true }, { merge: true });
    return NextResponse.json({ success: true });
  } catch (error) {
    return errorResponse(error.message || 'Impossible de réinitialiser le code secret.', 500);
  }
}


function normalizeReferralPhone(value) {
  let digits = String(value || '').replace(/\D/g, '');
  if (digits.startsWith('00237')) digits = digits.slice(2);
  if (digits.startsWith('237') && digits.length === 12) digits = digits.slice(3);
  return digits;
}

async function handleReferralStatus(request) {
  try {
    const { uid } = await authenticate(request);
    const userRef = adminDb.collection('users').doc(uid);
    const codeCollection = adminDb.collection('referralCodes');
    let profileSnap = await userRef.get();
    if (!profileSnap.exists) return errorResponse('Profil utilisateur introuvable.', 404);
    let profile = profileSnap.data() || {};
    let referralCode = String(profile.referralCode || '').trim().toUpperCase();

    for (let attempt = 0; attempt < 4; attempt += 1) {
      const code = referralCode || randomBytes(6).toString('hex').toUpperCase();
      const codeRef = codeCollection.doc(code);
      try {
        const assigned = await adminDb.runTransaction(async (transaction) => {
          const [freshProfile, codeSnap] = await Promise.all([
            transaction.get(userRef),
            transaction.get(codeRef),
          ]);
          const savedCode = String(freshProfile.data()?.referralCode || '').trim().toUpperCase();
          if (savedCode) {
            if (!codeSnap.exists) transaction.create(codeRef, { referrerUid: uid, createdAt: FieldValue.serverTimestamp() });
            else if (codeSnap.data()?.referrerUid !== uid) throw new Error('Ton code de parrainage est déjà associé à un autre compte.');
            return savedCode;
          }
          if (codeSnap.exists) throw new Error('CODE_COLLISION');
          transaction.create(codeRef, { referrerUid: uid, createdAt: FieldValue.serverTimestamp() });
          transaction.set(userRef, { referralCode: code, updatedAt: FieldValue.serverTimestamp() }, { merge: true });
          return code;
        });
        referralCode = assigned;
        break;
      } catch (error) {
        if (error.message === 'CODE_COLLISION' && !profile.referralCode) continue;
        throw error;
      }
    }
    if (!referralCode) return errorResponse('Impossible de créer ton lien de parrainage. Réessaie.', 500);

    const [freshProfile, referralSnap, historySnap] = await Promise.all([
      userRef.get(),
      adminDb.collection('referrals').doc(uid).get(),
      userRef.collection('referrals').orderBy('createdAt', 'desc').limit(50).get(),
    ]);
    const data = freshProfile.data() || {};
    const ownReferral = referralSnap.exists ? referralSnap.data() || {} : {};
    const reservationActive = Number(ownReferral.discountReservedUntil || 0) > Date.now();
    const referrals = historySnap.docs.map((document) => ({ id: document.id, ...document.data() }));
    return NextResponse.json({
      success: true,
      referralCode,
      referralLink: getPataAppUrl(request) + '/register?ref=' + encodeURIComponent(referralCode),
      referralBalance: Math.max(0, Number(data.referralBalance) || 0),
      discountEligible: ownReferral.status === 'PENDING_PREMIUM' && ownReferral.discountUsed !== true && !reservationActive,
      discountPending: ownReferral.status === 'PENDING_PREMIUM',
      referrals,
    });
  } catch (error) {
    console.error('[PATA REFERRAL STATUS]', error.message || error);
    return errorResponse(error.message || 'Impossible de charger ton parrainage.', 500);
  }
}

async function handleReferralAttribute(request) {
  try {
    const decoded = await authenticate(request);
    const uid = decoded.uid;
    const body = await request.json();
    const code = String(body.code || '').trim().toUpperCase();
    if (!/^[A-F0-9]{12}$/.test(code)) return errorResponse('Lien de parrainage invalide.', 400);

    const inviteeAuth = await adminAuth.getUser(uid);
    const createdAt = inviteeAuth.metadata?.creationTime ? new Date(inviteeAuth.metadata.creationTime).getTime() : 0;
    if (!createdAt || !Number.isFinite(createdAt) || Date.now() - createdAt > 24 * 60 * 60 * 1000) {
      return errorResponse('Le parrainage est réservé aux comptes créés depuis moins de 24 heures.', 403);
    }

    const inviteeRef = adminDb.collection('users').doc(uid);
    const referralRef = adminDb.collection('referrals').doc(uid);
    const codeRef = adminDb.collection('referralCodes').doc(code);
    const [initialProfileSnap, initialCodeSnap] = await Promise.all([inviteeRef.get(), codeRef.get()]);
    if (!initialCodeSnap.exists) return errorResponse('Ce lien de parrainage n’existe pas ou n’est plus valide.', 404);
    const referrerUid = String(initialCodeSnap.data()?.referrerUid || '');
    if (!referrerUid || referrerUid === uid) return errorResponse('Tu ne peux pas utiliser ton propre lien de parrainage.', 400);
    const referrerRef = adminDb.collection('users').doc(referrerUid);
    const [referrerProfileSnap, referrerAuth] = await Promise.all([
      referrerRef.get(),
      adminAuth.getUser(referrerUid),
    ]);
    if (!referrerProfileSnap.exists) return errorResponse('Le compte de la personne qui t’a invité n’est plus disponible.', 404);
    const inviteeProfile = initialProfileSnap.exists ? initialProfileSnap.data() || {} : {};
    const referrerProfile = referrerProfileSnap.data() || {};
    const inviteeEmail = String(inviteeAuth.email || inviteeProfile.email || decoded.email || '').trim().toLowerCase();
    const referrerEmail = String(referrerAuth.email || referrerProfile.email || '').trim().toLowerCase();
    const inviteePhone = normalizeReferralPhone(inviteeAuth.phoneNumber || inviteeProfile.phone || '');
    const referrerPhone = normalizeReferralPhone(referrerAuth.phoneNumber || referrerProfile.phone || '');
    if (inviteeEmail && referrerEmail && inviteeEmail === referrerEmail) return errorResponse('Le parrain et le filleul doivent utiliser des comptes distincts.', 400);
    if (inviteePhone && referrerPhone && inviteePhone === referrerPhone) return errorResponse('Un même numéro de téléphone ne peut pas servir au parrain et au filleul.', 400);

    await adminDb.runTransaction(async (transaction) => {
      const [freshCode, freshInvitee, existingReferral, freshReferrer] = await Promise.all([
        transaction.get(codeRef),
        transaction.get(inviteeRef),
        transaction.get(referralRef),
        transaction.get(referrerRef),
      ]);
      if (!freshCode.exists || freshCode.data()?.referrerUid !== referrerUid) throw new Error('Ce lien de parrainage n’est plus valide.');
      if (!freshReferrer.exists) throw new Error('Le compte du parrain est introuvable.');
      if (existingReferral.exists || freshInvitee.data()?.referredByUid) throw new Error('Un parrain a déjà été associé à ce compte. Cette attribution ne peut pas être modifiée.');
      const currentEmail = String(freshInvitee.data()?.email || inviteeEmail).trim().toLowerCase();
      const currentReferrerEmail = String(freshReferrer.data()?.email || referrerEmail).trim().toLowerCase();
      const currentPhone = normalizeReferralPhone(freshInvitee.data()?.phone || inviteeAuth.phoneNumber || '');
      const currentReferrerPhone = normalizeReferralPhone(freshReferrer.data()?.phone || referrerAuth.phoneNumber || '');
      if (currentEmail && currentReferrerEmail && currentEmail === currentReferrerEmail) throw new Error('Le parrain et le filleul doivent utiliser des comptes distincts.');
      if (currentPhone && currentReferrerPhone && currentPhone === currentReferrerPhone) throw new Error('Un même numéro de téléphone ne peut pas servir au parrain et au filleul.');
      const invitedName = String(freshInvitee.data()?.displayName || inviteeAuth.displayName || inviteeEmail.split('@')[0] || 'Nouveau membre').slice(0, 100);
      const referralData = {
        referrerUid,
        invitedUid: uid,
        invitedName,
        invitedEmail: inviteeEmail,
        referralCode: code,
        status: 'PENDING_PREMIUM',
        rewardAmount: 1000,
        discountAmount: 1250,
        discountUsed: false,
        createdAt: FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp(),
      };
      transaction.create(referralRef, referralData);
      transaction.create(referrerRef.collection('referrals').doc(uid), referralData);
      transaction.set(inviteeRef, {
        referredByUid: referrerUid,
        referralDiscountUsed: false,
        referralCodeUsed: code,
        updatedAt: FieldValue.serverTimestamp(),
      }, { merge: true });
    });

    try {
      const invitedName = String(inviteeProfile.displayName || inviteeAuth.displayName || inviteeEmail.split('@')[0] || 'Nouveau membre').slice(0, 100);
      await sendPataEmail({
        to: referrerEmail,
        subject: 'Une personne vient de rejoindre Pata grâce à toi',
        html: referralJoinedEmail({ referrerName: referrerProfile.displayName, invitedName }),
        idempotencyKey: 'pata-referral-joined-' + uid,
      });
    } catch (emailError) { console.warn('[PATA REFERRAL JOINED EMAIL]', emailError.message || emailError); }

    return NextResponse.json({ success: true, attributed: true, discountEligible: true });
  } catch (error) {
    const status = /déjà|même numéro|ne peux pas|moins de 24 heures|invalide/i.test(error.message || '') ? 400 : 500;
    return errorResponse(error.message || 'Impossible d’enregistrer cette invitation.', status);
  }
}

async function handleReferralTransfer(request) {
  try {
    const { uid } = await authenticate(request);
    const body = await request.json();
    const destination = String(body.destination || '');
    const amount = Math.round(Number(body.amount));
    const goalId = String(body.goalId || '').trim();
    if (!['wallet', 'goal'].includes(destination)) return errorResponse('Choisis un portefeuille ou une épargne.', 400);
    if (!Number.isSafeInteger(amount) || amount < 100 || amount > 1_000_000_000) return errorResponse('Montant de transfert invalide.', 400);
    if (destination === 'goal' && (!goalId || goalId.includes('/'))) return errorResponse('Choisis une épargne valide.', 400);

    const userRef = adminDb.collection('users').doc(uid);
    const goalRef = destination === 'goal' ? userRef.collection('goals').doc(goalId) : null;
    const ledgerRef = userRef.collection('referralTransactions').doc();
    await adminDb.runTransaction(async (transaction) => {
      const userSnap = await transaction.get(userRef);
      const goalSnap = goalRef ? await transaction.get(goalRef) : null;
      if (!userSnap.exists) throw new Error('Profil utilisateur introuvable.');
      if (goalRef && (!goalSnap || !goalSnap.exists || goalSnap.data()?.closed)) throw new Error('Cette épargne n’existe plus ou n’est plus active.');
      const userData = userSnap.data() || {};
      const referralBalance = Math.max(0, Number(userData.referralBalance) || 0);
      if (referralBalance < amount) throw new Error('Ton solde de parrainage est insuffisant.');
      transaction.update(userRef, {
        referralBalance: referralBalance - amount,
        ...(destination === 'wallet' ? { balance: (Number(userData.balance) || 0) + amount } : {}),
      });
      if (goalRef) {
        transaction.create(goalRef.collection('deposits').doc(), {
          amount,
          date: getDoualaDateKey(),
          source: 'referral_reward',
          createdAt: FieldValue.serverTimestamp(),
        });
      }
      transaction.create(ledgerRef, {
        type: 'TRANSFER',
        destination,
        amount,
        goalId: destination === 'goal' ? goalId : null,
        status: 'CONFIRMED',
        createdAt: FieldValue.serverTimestamp(),
      });
    });
    return NextResponse.json({ success: true, amount, destination });
  } catch (error) {
    return errorResponse(error.message || 'Impossible de transférer ce bonus.', 400);
  }
}


async function settleReferralWithdrawal(data, status) {
  if (!data || data.withdrawalType !== 'referral' || !data.userId || !data.requestId) return;
  const userRef = adminDb.collection('users').doc(data.userId);
  const ledgerRef = userRef.collection('referralTransactions').doc('withdrawal-' + data.requestId);
  await adminDb.runTransaction(async (transaction) => {
    const [userSnap, ledgerSnap] = await Promise.all([
      transaction.get(userRef),
      transaction.get(ledgerRef),
    ]);
    if (!userSnap.exists) return;
    const userData = userSnap.data() || {};
    const ledger = ledgerSnap.exists ? ledgerSnap.data() || {} : {};
    const pendingMatches = userData.referralWithdrawalRequestId === data.requestId;
    const shouldRefund = ['REJECTED', 'FAILED'].includes(status) && ledger.status === 'PENDING_REVIEW';
    transaction.update(userRef, {
      ...(pendingMatches ? { referralWithdrawalPending: false, referralWithdrawalRequestId: null } : {}),
      ...(shouldRefund ? { referralBalance: (Number(userData.referralBalance) || 0) + Math.max(0, Number(data.amount) || 0) } : {}),
    });
    if (ledgerSnap.exists && ledger.status === 'PENDING_REVIEW') {
      transaction.update(ledgerRef, {
        status,
        processedAt: FieldValue.serverTimestamp(),
      });
    }
  });
}

async function handleReferralWithdrawal(request) {
  try {
    const { uid } = await authenticate(request);
    const body = await request.json();
    const amount = Math.floor(Number(body.amount));
    const phoneRaw = String(body.phone || '').replace(/[^0-9+]/g, '');
    let phone = phoneRaw.replace(/^\+/, '');
    if (phone.startsWith('237') && phone.length === 12) phone = phone.slice(3);
    const medium = body.network === 'orange' ? 'orange money' : body.network === 'mtn' ? 'mobile money' : '';
    if (!Number.isSafeInteger(amount) || amount < 100 || amount > 500000) return errorResponse('Le retrait doit être compris entre 100 et 500 000 FCFA.', 400);
    if (!/^6[0-9]{8}$/.test(phone)) return errorResponse('Entre un numéro Mobile Money camerounais valide à 9 chiffres.', 400);
    if (!medium) return errorResponse('Choisis MTN Mobile Money ou Orange Money.', 400);

    const userRef = adminDb.collection('users').doc(uid);
    const requestRef = adminDb.collection('withdrawalRequests').doc();
    const ledgerRef = userRef.collection('referralTransactions').doc('withdrawal-' + requestRef.id);
    const result = await adminDb.runTransaction(async (transaction) => {
      const userSnap = await transaction.get(userRef);
      if (!userSnap.exists) throw new Error('Profil utilisateur introuvable.');
      const userData = userSnap.data() || {};
      if (userData.referralWithdrawalPending === true) throw new Error('Une demande de retrait de ton bonus est déjà en cours.');
      const available = Math.max(0, Number(userData.referralBalance) || 0);
      if (available < amount) throw new Error('Ton solde de parrainage est insuffisant.');
      transaction.update(userRef, {
        referralBalance: available - amount,
        referralWithdrawalPending: true,
        referralWithdrawalRequestId: requestRef.id,
      });
      transaction.create(requestRef, {
        withdrawalType: 'referral',
        userId: uid,
        email: String(userData.email || ''),
        displayName: String(userData.displayName || 'Utilisateur'),
        phone,
        medium,
        goalName: 'Bonus de parrainage Pata',
        grossAmount: amount,
        amount,
        currency: 'XAF',
        status: 'PENDING_REVIEW',
        requestId: requestRef.id,
        createdAt: FieldValue.serverTimestamp(),
      });
      transaction.create(ledgerRef, {
        type: 'WITHDRAWAL',
        destination: 'mobile_money',
        amount,
        phone,
        medium,
        requestId: requestRef.id,
        status: 'PENDING_REVIEW',
        createdAt: FieldValue.serverTimestamp(),
      });
      return { requestId: requestRef.id, amount, email: userData.email || '', displayName: userData.displayName || 'Utilisateur', goalName: 'Bonus de parrainage Pata' };
    });
    await cotisationSendWithdrawalEmail({
      withdrawalType: 'referral',
      userId: uid,
      requestId: result.requestId,
      amount: result.amount,
      email: result.email,
      displayName: result.displayName,
      goalName: result.goalName,
    }, 'received');
    return NextResponse.json({ success: true, ...result, message: 'Ta demande de retrait a été reçue. Elle sera vérifiée avant le transfert Mobile Money.' });
  } catch (error) {
    return errorResponse(error.message || 'Impossible de créer la demande de retrait du bonus.', 400);
  }
}

async function handleCotisationReferralPayment(request) {
  let uid = '';
  let reservationId = '';
  let amountReserved = 0;
  let transId = '';
  try {
    const { uid: authenticatedUid } = await authenticate(request);
    uid = authenticatedUid;
    const body = await request.json();
    const groupId = String(body.groupId || '').trim().slice(0, 150);
    const amount = Math.round(Number(body.amount));
    if (!groupId || groupId.includes('/')) return errorResponse('Groupe invalide.', 400);
    if (!Number.isSafeInteger(amount) || amount < 100 || amount % 100 !== 0) return errorResponse('Le versement doit être d’au moins 100 FCFA et par multiples de 100.', 400);

    const groupRef = adminDb.collection('cotisationGroups').doc(groupId);
    const memberRef = groupRef.collection('members').doc(uid);
    const userRef = adminDb.collection('users').doc(uid);
    const paymentRef = adminDb.collection('cotisationPayments').doc();
    transId = paymentRef.id;
    const referralLedgerRef = userRef.collection('referralTransactions').doc('cotisation-' + transId);
    reservationId = randomBytes(18).toString('hex');

    const paymentData = await adminDb.runTransaction(async (transaction) => {
      const [groupSnap, memberSnap, userSnap] = await Promise.all([
        transaction.get(groupRef),
        transaction.get(memberRef),
        transaction.get(userRef),
      ]);
      if (!groupSnap.exists || !memberSnap.exists || !userSnap.exists) throw new Error('Tu ne fais pas partie de ce groupe.');
      const group = groupSnap.data() || {};
      const member = memberSnap.data() || {};
      if (group.status !== 'active' || !group.startedAt) throw new Error('Cette cotisation n’accepte pas encore de versement.');
      if (member.pendingPaymentId) throw new Error('Un paiement est déjà en attente pour cette période.');
      const meta = await resolveCurrentCotisationCycleMeta(groupRef, group, cotisationToday(), transaction);
      if (meta.notStarted) throw new Error('Les cotisations commencent le ' + meta.startDate + '.');
      const cycleRef = groupRef.collection('cycles').doc(meta.cycleKey);
      const contributionRef = cycleRef.collection('contributions').doc(uid);
      const [cycleSnap, contributionSnap] = await Promise.all([
        transaction.get(cycleRef),
        transaction.get(contributionRef),
      ]);
      const cycle = cycleSnap.data() || {};
      const contribution = contributionSnap.data() || {};
      if (cycle.status && cycle.status !== 'OPEN') throw new Error('Cette période n’accepte plus de versement.');
      const due = Math.max(0, cotisationMoney(group.contributionAmount) - cotisationMoney(contribution.amount));
      if (!due || amount > due) throw new Error('Le montant dépasse le reste de ta part (' + due.toLocaleString('fr-FR') + ' FCFA).');
      const penaltyAmount = due > 0 && !cotisationMoney(contribution.penaltyPaid) && cotisationIsLate(group, meta)
        ? cotisationLateFee(group) : 0;
      const grossAmount = amount + penaltyAmount;
      const userData = userSnap.data() || {};
      const available = Math.max(0, Number(userData.referralBalance) || 0);
      if (available < grossAmount) throw new Error('Ton solde de parrainage est insuffisant pour ce versement et sa majoration éventuelle.');
      const expectedMembers = cotisationExpectedMembers(group, group.memberCount);
      const baseTarget = cotisationMoney(cycle.baseTargetAmount) || cotisationMoney(group.contributionAmount) * expectedMembers;
      if (cotisationMoney(cycle.targetAmount || baseTarget) + penaltyAmount > 500000) {
        throw new Error('Cette majoration ferait dépasser la limite autorisée de retrait de 500 000 FCFA.');
      }
      transaction.update(userRef, { referralBalance: available - grossAmount });
      transaction.create(referralLedgerRef, {
        type: 'TRANSFER',
        destination: 'cotisation',
        amount: grossAmount,
        contributionAmount: amount,
        penaltyAmount,
        groupId,
        groupName: group.name || 'Cotisation',
        status: 'PENDING',
        sourcePaymentId: transId,
        createdAt: FieldValue.serverTimestamp(),
      });
      transaction.update(memberRef, {
        pendingPaymentId: reservationId,
        pendingPaymentAmount: amount + penaltyAmount,
        pendingPaymentAt: FieldValue.serverTimestamp(),
        pendingPaymentTransId: transId,
      });
      transaction.create(paymentRef, {
        transId,
        reservationId,
        userId: uid,
        groupId,
        groupName: group.name || 'Cotisation',
        cycleKey: meta.cycleKey,
        cycleIndex: meta.cycleIndex,
        cycleStartDate: meta.startDate,
        dueAt: meta.dueAt,
        displayName: userData.displayName || 'Membre',
        amount,
        penaltyAmount,
        fee: 0,
        grossAmount,
        method: 'referral_balance',
        status: 'PENDING',
        createdAt: FieldValue.serverTimestamp(),
      });
      amountReserved = grossAmount;
      return { groupName: group.name || 'Cotisation', cycleKey: meta.cycleKey };
    });

    const confirmation = await confirmCotisationPayment(transId);
    if (!confirmation.confirmed) throw new Error('Le versement n’a pas pu être confirmé. Le solde de parrainage sera restauré.');
    await referralLedgerRef.update({ status: 'CONFIRMED', confirmedAt: FieldValue.serverTimestamp() });
    return NextResponse.json({ success: true, amount, paidFromReferralBalance: true, groupName: paymentData.groupName });
  } catch (error) {
    if (uid && transId && amountReserved > 0) {
      try {
        const userRef = adminDb.collection('users').doc(uid);
        const paymentRef = adminDb.collection('cotisationPayments').doc(transId);
        const groupSnap = await paymentRef.get();
        if (groupSnap.exists && groupSnap.data()?.status === 'PENDING') {
          const payment = groupSnap.data();
          const groupRef = adminDb.collection('cotisationGroups').doc(payment.groupId);
          const memberRef = groupRef.collection('members').doc(uid);
          await adminDb.runTransaction(async (transaction) => {
            const [userSnap, memberSnap, freshPayment] = await Promise.all([
              transaction.get(userRef), transaction.get(memberRef), transaction.get(paymentRef),
            ]);
            if (!freshPayment.exists || freshPayment.data()?.status !== 'PENDING') return;
            const userData = userSnap.data() || {};
            if (memberSnap.exists && memberSnap.data()?.pendingPaymentId === reservationId) {
              transaction.update(memberRef, { pendingPaymentId: null, pendingPaymentAmount: 0, pendingPaymentAt: null, pendingPaymentTransId: null });
            }
            transaction.update(userRef, { referralBalance: (Number(userData.referralBalance) || 0) + amountReserved });
            transaction.update(paymentRef, { status: 'FAILED', failedAt: FieldValue.serverTimestamp() });
            transaction.set(referralLedgerRef, { status: 'FAILED', processedAt: FieldValue.serverTimestamp() }, { merge: true });
          });
        }
      } catch (rollbackError) {
        console.error('[PATA REFERRAL COTISATION ROLLBACK]', rollbackError.message || rollbackError);
      }
    }
    return errorResponse(error.message || 'Impossible de payer avec le solde de parrainage.', 400);
  }
}

async function handleWelcomeEmail(request) {
  try {
    const decoded = await authenticate(request);
    const uid = decoded.uid;
    const userRef = adminDb.collection('users').doc(uid);
    const userSnap = await userRef.get();
    if (!userSnap.exists) return errorResponse('Profil utilisateur introuvable.', 404);
    const profile = userSnap.data() || {};
    const recipient = String(profile.email || decoded.email || '').trim();
    if (!recipient) return errorResponse('Aucune adresse e-mail associée à ce compte.', 400);
    if (profile.welcomeEmailSentAt) return NextResponse.json({ success: true, alreadySent: true });
    const name = String(profile.displayName || recipient.split('@')[0] || 'Utilisateur').replaceAll(String.fromCharCode(10), ' ').replaceAll(String.fromCharCode(13), ' ').slice(0, 80);
    let referrerName = '';
    if (profile.referredByUid) {
      const referrerSnap = await adminDb.collection('users').doc(String(profile.referredByUid)).get();
      if (referrerSnap.exists) referrerName = String(referrerSnap.data()?.displayName || '').slice(0, 100);
    }
    const sent = await sendPataEmail({
      to: recipient,
      subject: `Bienvenue sur Pata, ${name} !`,
      html: welcomeEmail({ name, referrerName }),
      idempotencyKey: `pata-welcome-${uid}`,
    });
    await userRef.set({
      welcomeEmailSentAt: FieldValue.serverTimestamp(),
      welcomeEmailId: sent.id || null,
      welcomeEmailStatus: 'sent',
    }, { merge: true });
    return NextResponse.json({ success: true, emailId: sent.id || null });
  } catch (error) {
    console.error('[PATA WELCOME EMAIL]', error.message || error);
    return errorResponse(error.message || 'Le message de bienvenue n’a pas pu être envoyé.', 502);
  }
}

async function handleNotificationTest(request) {
  let uidForCleanup = '';
  let tokenForCleanup = '';
  try {
    const { uid } = await authenticate(request);
    uidForCleanup = uid;
    const body = await request.json();
    const userRef = adminDb.collection('users').doc(uid);

    if (body.subscription) {
      const subscription = normalizeWebPushSubscription(body.subscription);
      const subscriptionId = webPushSubscriptionId(subscription.endpoint);
      const stored = await userRef.collection('webPushSubscriptions').doc(subscriptionId).get();
      if (!stored.exists) return errorResponse('Cet appareil n’est plus inscrit. Réactive les notifications puis réessaie.', 404);
      await sendPataWebPush(subscription, {
        title: 'Pata — test réussi',
        body: 'Les notifications système sont bien reliées à cet appareil.',
        url: '/settings',
        tag: 'pata-test-' + Date.now(),
      });
      await userRef.set({
        lastPushAcceptedAt: FieldValue.serverTimestamp(),
        lastPushErrorCode: FieldValue.delete(),
        lastPushErrorAt: FieldValue.delete(),
      }, { merge: true });
      return NextResponse.json({ success: true, channel: 'webpush' });
    }

    const token = String(body.token || '').trim();
    tokenForCleanup = token;
    if (token.length < 40 || token.length > 4096) return errorResponse('Appareil non reconnu.', 400);
    await userRef.set({
      pushTokens: FieldValue.arrayUnion(token),
      notificationsEnabled: true,
      notificationsUpdatedAt: FieldValue.serverTimestamp(),
      lastPushTestAt: FieldValue.serverTimestamp(),
    }, { merge: true });
    const tag = 'pata-test-' + Date.now();
    const appUrl = getPataAppUrl(request);
    const messageId = await adminMessaging.send({
      token,
      notification: {
        title: 'Pata — test réussi',
        body: 'Les notifications sont bien reliées à cet appareil.',
      },
      data: { title: 'Pata — test réussi', body: 'Les notifications sont bien reliées à cet appareil.', url: '/settings', tag },
      android: {
        priority: 'high',
        notification: { channelId: 'pata_general', icon: 'ic_stat_pata', color: '#0b5c46' },
      },
      webpush: {
        headers: { TTL: '300', Urgency: 'high' },
        notification: {
          title: 'Pata — test réussi',
          body: 'Les notifications sont bien reliées à cet appareil.',
          icon: appUrl + '/pata-notification.svg',
          badge: appUrl + '/pata-notification-badge.svg',
          tag,
        },
        fcmOptions: { link: new URL('/settings', appUrl).toString() },
      },
    });
    await userRef.set({
      lastPushAcceptedAt: FieldValue.serverTimestamp(),
      lastPushErrorCode: FieldValue.delete(),
      lastPushErrorAt: FieldValue.delete(),
    }, { merge: true });
    console.info('[PATA PUSH TEST ACCEPTED]', { uid, messageId, tokenSuffix: token.slice(-8) });
    return NextResponse.json({ success: true, messageId, channel: 'fcm' });
  } catch (error) {
    const invalidToken = ['messaging/registration-token-not-registered', 'messaging/invalid-registration-token'].includes(error.code);
    if (uidForCleanup) {
      const userRef = adminDb.collection('users').doc(uidForCleanup);
      if (invalidToken && tokenForCleanup) {
        await userRef.set({
          pushTokens: FieldValue.arrayRemove(tokenForCleanup),
          lastPushErrorCode: error.code || 'messaging/invalid-registration-token',
          lastPushErrorAt: FieldValue.serverTimestamp(),
        }, { merge: true }).catch(() => {});
        const fresh = await userRef.get().catch(() => null);
        const remaining = Array.isArray(fresh?.data()?.pushTokens) ? fresh.data().pushTokens : [];
        const webPushDeviceCount = Number(fresh?.data()?.webPushDeviceCount) || 0;
        if (!remaining.length && !webPushDeviceCount) await userRef.set({ notificationsEnabled: false }, { merge: true }).catch(() => {});
      } else {
        await userRef.set({
          lastPushErrorCode: String(error.code || error.statusCode || 'messaging/unknown-error').slice(0, 120),
          lastPushErrorAt: FieldValue.serverTimestamp(),
        }, { merge: true }).catch(() => {});
      }
    }
    const message = invalidToken
      ? 'Ce jeton Firebase est devenu obsolète. Réinscris cet appareil depuis les paramètres Pata.'
      : error.message || 'Le test de notification a échoué. Vérifie les autorisations et les paramètres de cet appareil.';
    console.error('[PUSH TEST]:', error.code || error.statusCode || error.message);
    return errorResponse(message, 502);
  }
}

async function handleNotificationStatus(request) {
  try {
    const { uid } = await authenticate(request);
    const snapshot = await adminDb.collection('users').doc(uid).get();
    if (!snapshot.exists) return errorResponse('Profil utilisateur introuvable.', 404);
    const profile = snapshot.data() || {};
    const tokens = Array.isArray(profile.pushTokens)
      ? [...new Set(profile.pushTokens.filter((token) => typeof token === 'string' && token.length > 20))]
      : [];
    const webPushDeviceCount = Math.max(0, Number(profile.webPushDeviceCount) || 0);
    const asIso = (value) => value?.toDate ? value.toDate().toISOString() : value instanceof Date ? value.toISOString() : typeof value === 'string' ? value : null;
    return NextResponse.json({
      success: true,
      enabled: profile.notificationsEnabled === true && tokens.length + webPushDeviceCount > 0,
      deviceCount: tokens.length + webPushDeviceCount,
      fcmDeviceCount: tokens.length,
      webPushDeviceCount,
      lastPushAcceptedAt: asIso(profile.lastPushAcceptedAt),
      lastPushTestAt: asIso(profile.lastPushTestAt),
      lastPushErrorAt: asIso(profile.lastPushErrorAt),
      lastPushErrorCode: String(profile.lastPushErrorCode || '').slice(0, 120) || null,
      lastPushTokenSyncedAt: asIso(profile.lastPushTokenSyncedAt),
      lastWebPushTokenSyncedAt: asIso(profile.lastWebPushTokenSyncedAt),
    });
  } catch (error) {
    return errorResponse(error.message || 'Impossible de vérifier les notifications.', 401);
  }
}

async function handleNotificationOpportunity(request) {
  try {
    const { uid } = await authenticate(request);
    const userRef = adminDb.collection('users').doc(uid);
    const userSnapshot = await userRef.get();
    if (!userSnapshot.exists) return errorResponse('Profil utilisateur introuvable.', 404);
    const userData = userSnapshot.data() || {};
    const today = getRetentionDoualaDateKey();
    const lastSentMs = getStoredTimestampMs(userData.lastFeatureDiscoveryAt);
    if (lastSentMs && Date.now() - lastSentMs < 7 * 24 * 60 * 60 * 1000) {
      return NextResponse.json({ success: true, skipped: 'discovery_cooldown' });
    }

    const [billsSnapshot, goalsSnapshot, budgetsSnapshot, membershipsSnapshot] = await Promise.all([
      userRef.collection('bills').limit(100).get(),
      userRef.collection('goals').limit(50).get(),
      userRef.collection('budgets').limit(1).get(),
      userRef.collection('cotisationMemberships').limit(1).get(),
    ]);
    const hasActiveBill = billsSnapshot.docs.some((doc) => doc.data()?.active !== false);
    const hasActiveGoal = goalsSnapshot.docs.some((doc) => !doc.data()?.closed && !doc.data()?.withdrawnAt);
    const candidates = [];
    if (!hasActiveBill) candidates.push({
      topic: 'bills', title: 'Suis aussi tes factures dans Pata',
      body: 'Tu peux enregistrer le loyer, l’électricité, l’eau ou Internet, puis suivre les prochaines échéances pour mieux préparer tes paiements.',
      target: '/bills',
    });
    if (!hasActiveGoal) candidates.push({
      topic: 'savings', title: 'Donne un cap à ton épargne',
      body: 'Crée un objectif dans Pata, fixe le montant que tu souhaites atteindre et suis tes versements au fil du temps.',
      target: '/goals',
    });
    if (budgetsSnapshot.empty) candidates.push({
      topic: 'budgets', title: 'Essaie les budgets par catégorie',
      body: 'Définis une enveloppe pour l’alimentation, le transport ou une autre catégorie, puis vérifie ce qu’il te reste au cours du mois.',
      target: '/budgets',
    });
    if (membershipsSnapshot.empty) candidates.push({
      topic: 'cotisations', title: 'Découvre les cotisations de groupe',
      body: 'Pata te permet de créer ou de rejoindre un groupe de cotisation et de suivre les contributions et les échéances au même endroit.',
      target: '/cotisations',
    });

    let candidate = candidates.find((item) => item.topic !== userData.lastFeatureDiscoveryTopic) || candidates[0] || null;
    if (!candidate && !isPremiumAccount(userData)
      && (!getStoredTimestampMs(userData.lastPremiumDiscoveryAt)
        || Date.now() - getStoredTimestampMs(userData.lastPremiumDiscoveryAt) >= 30 * 24 * 60 * 60 * 1000)) {
      candidate = {
        topic: 'premium',
        title: 'Découvre les outils Pata Premium',
        body: 'Explore les fonctionnalités avancées qui peuvent t’aider à approfondir tes budgets, tes objectifs et tes analyses. Consulte les avantages avant de décider.',
        target: '/premium',
      };
    }
    if (!candidate) return NextResponse.json({ success: true, skipped: 'features_already_used' });

    const notificationId = 'feature-discovery-' + candidate.topic + '-' + today;
    const notificationRef = userRef.collection('notifications').doc(notificationId);
    const existing = await notificationRef.get();
    if (existing.exists) return NextResponse.json({ success: true, skipped: 'already_sent_today' });
    const slot = await claimScheduledSpecialSlot(userRef, today, notificationId);
    if (!slot.allowed) return NextResponse.json({ success: true, skipped: slot.reason });

    const notification = {
      title: candidate.title,
      body: candidate.body,
      target: candidate.target,
      source: 'feature_discovery',
      categoryId: candidate.topic,
      url: candidate.target,
      tag: notificationId,
    };
    const appUrl = getPataAppUrl(request);
    const pushResult = await sendPataPushToUser(userRef, notification, appUrl, userData);
    const pushSent = pushResult.fcmSent + pushResult.webPushSent;
    const emailSent = pushSent === 0 && candidate.allowEmail !== false
      ? await sendRetentionEmailFallback({
        userData,
        title: candidate.title,
        body: candidate.body,
        target: candidate.target,
        category: 'Découverte d’une fonctionnalité',
        idempotencyKey: 'pata-feature-discovery-' + uid + '-' + candidate.topic + '-' + today,
      })
      : false;
    await persistAutomaticNotificationDelivery(userRef, userData, notificationId, notification, {
      date: today, pushSent, emailSent, priority: 35,
    });
    await userRef.set({
      lastFeatureDiscoveryAt: FieldValue.serverTimestamp(),
      lastFeatureDiscoveryTopic: candidate.topic,
      ...(candidate.topic === 'premium' ? { lastPremiumDiscoveryAt: FieldValue.serverTimestamp() } : {}),
      lastNotificationAt: FieldValue.serverTimestamp(),
    }, { merge: true });
    return NextResponse.json({ success: true, topic: candidate.topic, pushSent, emailSent });
  } catch (error) {
    console.warn('[PATA FEATURE DISCOVERY]', error.message || error);
    return errorResponse(error.message || 'Impossible de préparer cette suggestion.', 500);
  }
}

async function handleWeekendNotificationScheduler(request) {
  try {
    const expectedSecret = process.env.CRON_SECRET;
    const authHeader = request.headers.get('authorization') || '';
    const suppliedSecret = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : request.headers.get('x-cron-secret');
    if (!expectedSecret || !suppliedSecret || !safeStringEqual(suppliedSecret, expectedSecret)) {
      return errorResponse('Accès au planificateur du week-end refusé.', 401);
    }

    const now = new Date();
    const today = getRetentionDoualaDateKey(now);
    const weekday = new Date(today + 'T12:00:00.000Z').getUTCDay();
    const isWeekend = weekday === 0 || weekday === 5 || weekday === 6;
    if (!isWeekend) {
      return NextResponse.json({ success: true, skipped: 'not_weekend' });
    }
    // Les trois rappels du week-end respectent la même plage locale que les rappels quotidiens.
    if (!isWithinDoualaEveningWindow(now)) {
      return NextResponse.json({ success: true, skippedOutsideWindow: true, localTimeZone: 'Africa/Douala' });
    }

    const usersSnapshot = await adminDb.collection('users').get();
    const appUrl = getPataAppUrl(request);
    const totals = { checked: usersSnapshot.size, sent: 0, skipped: 0, failed: 0 };

    for (const userDoc of usersSnapshot.docs) {
      const userData = userDoc.data() || {};
      try {
        const lastSeenMs = getStoredTimestampMs(userData.lastSeenAt);
        const createdAtMs = getStoredTimestampMs(userData.createdAt);
        const activeRecently = (lastSeenMs && Date.now() - lastSeenMs <= 45 * 24 * 60 * 60 * 1000)
          || (createdAtMs && Date.now() - createdAtMs <= 7 * 24 * 60 * 60 * 1000);
        if (!activeRecently) { totals.skipped += 1; continue; }

        const notificationId = 'weekend-' + today;
        const notificationRef = userDoc.ref.collection('notifications').doc(notificationId);
        const existing = await notificationRef.get();
        if (existing.exists) { totals.skipped += 1; continue; }
        const slot = await claimScheduledSpecialSlot(userDoc.ref, today, notificationId);
        if (!slot.allowed) { totals.skipped += 1; continue; }

        let title = '';
        let body = '';
        if (weekday === 5) {
          title = 'Le week-end commence ce soir';
          body = 'Avant les sorties et les achats du week-end, fixe un montant raisonnable à consacrer aux loisirs. Les petits paiements peuvent vite s’additionner : note tes dépenses dans Pata au fil des jours.';
        } else if (weekday === 6) {
          title = 'Bon week-end ! Garde le contrôle de tes dépenses';
          body = 'Les sorties, le transport, les repas et les petits achats peuvent s’additionner. Choisis une enveloppe réaliste pour le week-end et pense à enregistrer chaque dépense dans Pata.';
        } else {
          const summary = await getWeekendFinancialSummary(userDoc.ref, today);
          const expenseText = summary.expenseCount
            ? 'Depuis vendredi, tu as enregistré ' + summary.expenseTotal.toLocaleString('fr-FR') + ' FCFA de dépenses dans Pata.'
            : 'Vérifie si toutes les dépenses de vendredi à aujourd’hui ont bien été enregistrées.';
          title = 'Le week-end se termine : fais ton bilan';
          body = expenseText + ' Consulte ton rapport du week-end et prépare une nouvelle semaine avec un budget clair.';
        }

        const notification = {
          title, body, target: '/reports',
          source: 'weekend_retention', categoryId: 'weekend',
          url: '/reports', tag: notificationId,
        };
        const pushResult = await sendPataPushToUser(userDoc.ref, notification, appUrl, userData);
        const pushSent = pushResult.fcmSent + pushResult.webPushSent;
        const emailSent = pushSent === 0
          ? await sendRetentionEmailFallback({
            userData, title, body, target: '/reports',
            category: 'Bilan du week-end',
            idempotencyKey: 'pata-weekend-' + userDoc.id + '-' + today,
          })
          : false;
        await persistAutomaticNotificationDelivery(userDoc.ref, userData, notificationId, notification, {
          date: today, pushSent, emailSent, priority: 45,
        });
        await userDoc.ref.set({
          lastWeekendNotificationDate: today,
          lastNotificationAt: FieldValue.serverTimestamp(),
        }, { merge: true });
        totals.sent += 1;
      } catch (error) {
        totals.failed += 1;
        console.warn('[PATA WEEKEND NOTIFICATION]', userDoc.id, error.message || error);
      }
    }
    return NextResponse.json({ success: true, date: today, weekday, ...totals });
  } catch (error) {
    console.error('[CRON] Weekend notifications:', error.message || error);
    return errorResponse(error.message || 'Le rappel du week-end n’a pas pu être exécuté.', 500);
  }
}

async function handleWeekendReport(request) {
  try {
    const { uid } = await authenticate(request);
    const today = getRetentionDoualaDateKey();
    const summary = await getWeekendFinancialSummary(adminDb.collection('users').doc(uid), today);
    return NextResponse.json({ success: true, ...summary });
  } catch (error) {
    return errorResponse(error.message || 'Impossible de charger le rapport du week-end.', 500);
  }
}


async function handleNotificationScheduler(request, passNumber = 1) {
  try {
    const expectedSecret = process.env.CRON_SECRET;
    const authHeader = request.headers.get('authorization') || '';
    const suppliedSecret = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : request.headers.get('x-cron-secret');
    if (!expectedSecret || suppliedSecret !== expectedSecret) return errorResponse('Accès au planificateur refusé.', 401);
    const now = new Date();
    const today = getRetentionDoualaDateKey(now);
    const eveningPass = Number(passNumber) === 2 ? 2 : 1;
    if (!isWithinDoualaEveningWindow(now)) {
      return NextResponse.json({ success: true, skippedOutsideEveningWindow: true, localTimeZone: 'Africa/Douala' });
    }
    const month = today.slice(0, 7);
    const doualaDayStart = new Date(today + 'T00:00:00+01:00');
    const doualaNextDayStart = new Date(doualaDayStart.getTime() + 86400000);
    const todayStartIso = doualaDayStart.toISOString();
    const nextDayStartIso = doualaNextDayStart.toISOString();
    const usersSnapshot = await adminDb.collection('users').get();
    const appUrl = getPataAppUrl(request);
    let sent = 0;
    let skipped = 0;
    let failed = 0;
    for (const userDoc of usersSnapshot.docs) {
      const userData = userDoc.data();
      let openDebts = { docs: [] };
      try {
        const storedDebtCount = userData.activeDebtCount;
        const debtCountReady = typeof storedDebtCount === 'number' && Number.isInteger(storedDebtCount) && storedDebtCount >= 0;
        if (!debtCountReady || storedDebtCount > 0) {
          openDebts = await userDoc.ref.collection('debts')
            .where('status', 'in', ['active', 'partial', 'late'])
            .limit(200)
            .get();
          if (!debtCountReady) {
            const activeCount = openDebts.docs.filter((document) => Number(document.data()?.remaining) > 0).length;
            await userDoc.ref.set({ activeDebtCount: activeCount }, { merge: true });
          }
        }
        for (const debtDoc of openDebts.docs) {
          const debt = debtDoc.data() || {};
          const dueDate = String(debt.dueDate || '');
          if (!(Number(debt.remaining) > 0)) continue;
          const missingDueDate = !/^\d{4}-\d{2}-\d{2}$/.test(dueDate);
          const daysUntil = missingDueDate ? null : Math.round((Date.parse(dueDate + 'T00:00:00Z') - Date.parse(today + 'T00:00:00Z')) / 86400000);
          if (!missingDueDate && daysUntil < 0 && debt.status !== 'late') await debtDoc.ref.update({ status: 'late', updatedAt: FieldValue.serverTimestamp() });
          let reminderKey = '';
          let title = '';
          let body = '';
          let targetPath = missingDueDate ? '/debts?editDue=' + encodeURIComponent(debtDoc.id) : '/debts';
          if (missingDueDate) {
            const lastNudge = debt.lastDetailsReminderAt?.toDate
              ? debt.lastDetailsReminderAt.toDate().getTime()
              : Date.parse(debt.lastDetailsReminderAt || '');
            const daysSinceNudge = Number.isFinite(lastNudge) ? Math.floor((now.getTime() - lastNudge) / 86400000) : 999;
            if (daysSinceNudge >= 7 || debt.pendingRetentionReminderKey) {
              reminderKey = 'missing-due-date-' + today;
              title = 'Complète l’échéance de ta dette ou de ton prêt';
              body = (debt.type === 'owed_to_me'
                ? 'Le prêt accordé à ' + (debt.person || 'cette personne')
                : 'La dette contractée auprès de ' + (debt.person || 'cette personne'))
                + ' est bien enregistré. Ajoute sa date de remboursement pour que Pata puisse te rappeler le bon moment.';
            }
          } else if (daysUntil === 3) {
            reminderKey = 'before-3-' + today;
            title = 'Une échéance approche';
            body = (debt.type === 'owed_to_me' ? (debt.person + ' doit te rembourser') : ('Tu dois rembourser ' + debt.person)) + ' dans 3 jours : ' + Number(debt.remaining).toLocaleString('fr-FR') + ' FCFA. Consulte le suivi dans Pata.';
          } else if (daysUntil === 0) {
            reminderKey = 'due-' + today;
            title = 'Échéance aujourd’hui';
            body = 'Échéance prévue aujourd’hui pour ' + debt.person + ' : ' + Number(debt.remaining).toLocaleString('fr-FR') + ' FCFA. Mets à jour le suivi après le remboursement ou la réception.';
          } else if (daysUntil < 0 && Math.abs(daysUntil) % 7 === 0) {
            reminderKey = 'overdue-' + today;
            title = 'Rappel de dette en retard';
            body = (debt.type === 'owed_to_me' ? 'Le remboursement attendu de ' : 'Le remboursement dû à ') + debt.person + ' est en retard de ' + Math.abs(daysUntil) + ' jour(s). Solde restant : ' + Number(debt.remaining).toLocaleString('fr-FR') + ' FCFA.';
          }
          if (!reminderKey && debt.pendingRetentionReminderKey) {
            reminderKey = String(debt.pendingRetentionReminderKey);
            title = String(debt.pendingRetentionReminderTitle || 'Rappel concernant une dette');
            body = String(debt.pendingRetentionReminderBody || 'Une dette en cours mérite une vérification dans Pata.');
            targetPath = String(debt.pendingRetentionReminderTarget || targetPath);
          }
          const retryEmailOnly = !missingDueDate && userData.emailRemindersEnabled !== false && !reminderKey
            && Boolean(debt.lastReminderKey)
            && debt.lastReminderEmailSent === false
            && Boolean(debt.lastReminderTitle)
            && Boolean(debt.lastReminderBody);
          if (retryEmailOnly) {
            reminderKey = String(debt.lastReminderKey);
            title = String(debt.lastReminderTitle);
            body = String(debt.lastReminderBody);
          }
          if (!reminderKey || (debt.lastReminderKey === reminderKey && !retryEmailOnly)) continue;
          const reminderId = 'debt-' + debtDoc.id + '-' + reminderKey;
          if (!retryEmailOnly) {
            const slot = await claimScheduledRetentionSlot(userDoc.ref, today, 'debt:' + debtDoc.id + ':' + reminderKey, eveningPass);
            if (!slot.allowed) {
              await debtDoc.ref.set({
                pendingRetentionReminderKey: reminderKey,
                pendingRetentionReminderTitle: title,
                pendingRetentionReminderBody: body,
                pendingRetentionReminderTarget: '/debts',
                pendingRetentionReminderDate: today,
              }, { merge: true });
              skipped += 1;
              continue;
            }
          }
          const notification = { title, body, url: targetPath, tag: 'pata-debt-' + debtDoc.id + '-' + reminderKey, source: missingDueDate ? 'debt_details_followup' : 'debt_reminder' };
          const pushResult = retryEmailOnly
            ? { fcmSent: 0, webPushSent: 0 }
            : await sendPataPushToUser(userDoc.ref, notification, appUrl, userData).catch((pushError) => {
              console.warn('[PATA DEBT PUSH]', userDoc.id, pushError.message || pushError);
              return { fcmSent: 0, webPushSent: 0 };
            });
          let emailSent = false;
          const recipientEmail = String(userData.email || '').trim();
          if (pushResult.fcmSent + pushResult.webPushSent === 0 && userData.emailRemindersEnabled !== false && recipientEmail.includes('@')) {
            try {
              await sendScheduledNotificationEmail({
                to: recipientEmail,
                subject: title,
                html: financialReminderEmail({
                  name: userData.displayName,
                  headline: title,
                  message: body + ' Date prévue : ' + dueDate + '.',
                  category: debt.type === 'owed_to_me' ? 'Somme à recevoir' : 'Somme à rembourser',
                  targetUrl: '/debts',
                }),
                idempotencyKey: 'pata-debt-reminder-' + userDoc.id + '-' + debtDoc.id + '-' + reminderKey,
              });
              emailSent = true;
            } catch (emailError) {
              console.warn('[PATA DEBT EMAIL]', userDoc.id, emailError.message || emailError);
            }
          }
          const reminderNotificationRef = userDoc.ref.collection('notifications').doc(reminderId);
          const pushSent = pushResult.fcmSent + pushResult.webPushSent;
          if (retryEmailOnly) {
            await reminderNotificationRef.set({ emailSent }, { merge: true });
            const logId = createHash('sha256').update(userDoc.id + ':' + reminderId).digest('hex');
            await adminDb.collection('notificationDeliveryLogs').doc(logId).set({ emailSent, updatedAt: FieldValue.serverTimestamp() }, { merge: true }).catch(() => {});
          } else {
            await persistAutomaticNotificationDelivery(userDoc.ref, userData, reminderId, {
              title, body, target: targetPath, source: missingDueDate ? 'debt_details_followup' : 'debt_reminder',
            }, { date: today, pushSent, emailSent, priority: 95 });
          }
          await debtDoc.ref.update({
            lastReminderKey: reminderKey,
            lastReminderAt: FieldValue.serverTimestamp(),
            lastReminderEmailSent: userData.emailRemindersEnabled !== false && recipientEmail.includes('@') && pushResult.fcmSent + pushResult.webPushSent === 0 ? emailSent : null,
            lastReminderTitle: title,
            lastReminderBody: body,
            pendingRetentionReminderKey: FieldValue.delete(),
            pendingRetentionReminderTitle: FieldValue.delete(),
            pendingRetentionReminderBody: FieldValue.delete(),
            pendingRetentionReminderTarget: FieldValue.delete(),
            pendingRetentionReminderDate: FieldValue.delete(),
          });
        }
      } catch (debtReminderError) {
        console.warn('[PATA DEBT REMINDER]', userDoc.id, debtReminderError.message || debtReminderError);
      }
      try {
        const userBillsRef = userDoc.ref.collection('bills');
        const billState = await adminDb.runTransaction(async (transaction) => {
          const profileSnapshot = await transaction.get(userDoc.ref);
          const profile = profileSnapshot.data() || {};
          if (profile.activeBillCountInitialized === true
            && typeof profile.activeBillCount === 'number'
            && Number.isInteger(profile.activeBillCount)
            && profile.activeBillCount >= 0) {
            return { count: profile.activeBillCount, documents: null, shouldInvite: false };
          }
          // Migration unique des anciens comptes : le total est ensuite maintenu
          // transactionnellement à chaque création, désactivation ou paiement ponctuel.
          const legacyBills = await transaction.get(userBillsRef);
          const activeCount = legacyBills.docs.filter((document) => document.data()?.active !== false).length;
          transaction.set(userDoc.ref, {
            activeBillCount: activeCount,
            activeBillCountInitialized: true,
          }, { merge: true });
          return { count: activeCount, documents: legacyBills.docs, shouldInvite: legacyBills.empty };
        });
        const billsSnapshot = billState.documents
          ? { docs: billState.documents, empty: billState.documents.length === 0 }
          : billState.count > 0
            ? await userBillsRef.limit(500).get()
            : { docs: [], empty: false };
        if (billState.shouldInvite && billsSnapshot.empty) {
          const setupRef = userDoc.ref.collection('notifications').doc('bill-setup-invitation');
          const setupExisting = await setupRef.get();
          const setupSlot = setupExisting.exists
            ? { allowed: false }
            : await claimScheduledRetentionSlot(userDoc.ref, today, 'bill:setup-invitation', eveningPass);
          const shouldInvite = setupSlot.allowed && await adminDb.runTransaction(async (transaction) => {
            const existing = await transaction.get(setupRef);
            if (existing.exists) return false;
            transaction.create(setupRef, {
              title: 'Pense à enregistrer tes factures',
              body: 'Tu paies l’électricité, l’eau, le loyer, la télévision, Internet ou des impôts ? Enregistre tes échéances dans Pata pour recevoir des rappels avant les dates de paiement.',
              target: '/bills',
              date: today,
              source: 'bill_setup_invitation',
              read: false,
              readAt: null,
              delivered: 0,
              createdAt: FieldValue.serverTimestamp(),
            });
            return true;
          });
          if (shouldInvite) {
            const setupPush = await sendPataPushToUser(userDoc.ref, {
              title: 'Pense à enregistrer tes factures',
              body: 'Tu paies l’électricité, l’eau, le loyer, la télévision, Internet ou des impôts ? Enregistre tes échéances dans Pata pour recevoir des rappels avant les dates de paiement.',
              url: '/bills',
              tag: 'pata-bill-setup',
              source: 'bill_setup_invitation',
            }, appUrl, userData);
            await persistAutomaticNotificationDelivery(userDoc.ref, userData, 'bill-setup-invitation', {
              title: 'Pense à enregistrer tes factures',
              body: 'Tu paies l’électricité, l’eau, le loyer, la télévision, Internet ou des impôts ? Enregistre tes échéances dans Pata pour recevoir des rappels avant les dates de paiement.',
              target: '/bills',
              source: 'bill_setup_invitation',
            }, { date: today, pushSent: setupPush.fcmSent + setupPush.webPushSent, priority: 30 });
            const setupDelivered = setupPush.fcmSent + setupPush.webPushSent;
            const setupEmailSent = setupDelivered === 0
              ? await sendRetentionEmailFallback({
                userData, title: 'Pense à enregistrer tes factures',
                body: 'Tu paies l’électricité, l’eau, le loyer, la télévision, Internet ou des impôts ? Enregistre tes échéances dans Pata pour recevoir des rappels avant les dates de paiement.',
                target: '/bills', category: 'Factures',
                idempotencyKey: 'pata-bill-setup-email-' + userDoc.id,
              })
              : false;
            await persistAutomaticNotificationDelivery(userDoc.ref, userData, 'bill-setup-invitation', {
              title: 'Pense à enregistrer tes factures',
              body: 'Tu paies l’électricité, l’eau, le loyer, la télévision, Internet ou des impôts ? Enregistre tes échéances dans Pata pour recevoir des rappels avant les dates de paiement.',
              target: '/bills', source: 'bill_setup_invitation',
            }, { date: today, pushSent: setupDelivered, emailSent: setupEmailSent, priority: 30 });
            await setupRef.update({ delivered: setupDelivered, emailSent: setupEmailSent }).catch(() => {});
          }
        }
        for (const billDoc of billsSnapshot.docs) {
          const bill = billDoc.data() || {};
          if (bill.active === false) continue;
          const dueDate = String(bill.nextDueDate || '');
          const missingBillDetails = bill.pendingDetails === true || bill.frequencyPending === true
            || !/^\d{4}-\d{2}-\d{2}$/.test(dueDate);
          const daysUntil = missingBillDetails ? null : Math.round((Date.parse(dueDate + 'T00:00:00Z') - Date.parse(today + 'T00:00:00Z')) / 86400000);
          const reminderDays = Math.max(0, Number(bill.reminderDaysBefore ?? 3) || 0);
          let reminderKey = '';
          let title = '';
          let body = '';
          let targetPath = missingBillDetails ? '/bills?edit=' + encodeURIComponent(billDoc.id) : '/bills';
          if (missingBillDetails) {
            const lastNudge = bill.lastDetailsReminderAt?.toDate
              ? bill.lastDetailsReminderAt.toDate().getTime()
              : Date.parse(bill.lastDetailsReminderAt || '');
            const daysSinceNudge = Number.isFinite(lastNudge) ? Math.floor((now.getTime() - lastNudge) / 86400000) : 999;
            if (daysSinceNudge >= 7 || bill.pendingRetentionReminderKey) {
              reminderKey = 'missing-details-' + today;
              title = 'Complète les informations de ta facture';
              body = (bill.name || 'Ta facture') + ' est enregistrée. Ajoute sa prochaine échéance'
                + (bill.frequencyPending === true ? ' et sa fréquence de paiement' : '')
                + ' pour que Pata puisse te prévenir au bon moment.';
            }
          } else if (daysUntil > 0 && daysUntil === reminderDays) {
            reminderKey = 'before-' + reminderDays + '-' + today;
            title = 'Une facture approche';
            body = String(bill.name || 'Une facture') + ' arrive à échéance dans ' + daysUntil + ' jour(s).' +
              (Number(bill.amount) > 0 ? ' Montant estimé : ' + Number(bill.amount).toLocaleString('fr-FR') + ' FCFA.' : '') +
              ' Prévois ce paiement dans ton budget.';
          } else if (daysUntil === 0) {
            reminderKey = 'due-' + today;
            title = 'Une facture est à payer aujourd’hui';
            body = String(bill.name || 'Ta facture') + ' arrive à échéance aujourd’hui.' +
              (Number(bill.amount) > 0 ? ' Montant estimé : ' + Number(bill.amount).toLocaleString('fr-FR') + ' FCFA.' : '') +
              ' Ouvre Pata pour vérifier puis enregistrer le paiement.';
          } else if (daysUntil < 0 && (Math.abs(daysUntil) === 1 || Math.abs(daysUntil) % 7 === 0)) {
            reminderKey = 'overdue-' + today;
            title = 'Une facture est en retard';
            body = String(bill.name || 'Une facture') + ' aurait dû être payée le ' + dueDate + '.' +
              (Number(bill.amount) > 0 ? ' Montant estimé : ' + Number(bill.amount).toLocaleString('fr-FR') + ' FCFA.' : '') +
              ' Mets son statut à jour dans Pata.';
          }
          if (!reminderKey && bill.pendingRetentionReminderKey) {
            reminderKey = String(bill.pendingRetentionReminderKey);
            title = String(bill.pendingRetentionReminderTitle || 'Rappel concernant une facture');
            body = String(bill.pendingRetentionReminderBody || 'Une facture enregistrée mérite une vérification dans Pata.');
            targetPath = String(bill.pendingRetentionReminderTarget || targetPath);
          }
          const retryEmailOnly = !missingBillDetails && userData.emailRemindersEnabled !== false && !reminderKey
            && Boolean(bill.lastReminderKey)
            && bill.lastReminderEmailSent === false
            && Boolean(bill.lastReminderTitle)
            && Boolean(bill.lastReminderBody);
          if (retryEmailOnly) {
            reminderKey = String(bill.lastReminderKey);
            title = String(bill.lastReminderTitle);
            body = String(bill.lastReminderBody);
          }
          if (!reminderKey || (bill.lastReminderKey === reminderKey && !retryEmailOnly)) continue;
          const reminderId = 'bill-' + billDoc.id + '-' + reminderKey;
          if (!retryEmailOnly) {
            const slot = await claimScheduledRetentionSlot(userDoc.ref, today, 'bill:' + billDoc.id + ':' + reminderKey, eveningPass);
            if (!slot.allowed) {
              await billDoc.ref.set({
                pendingRetentionReminderKey: reminderKey,
                pendingRetentionReminderTitle: title,
                pendingRetentionReminderBody: body,
                pendingRetentionReminderTarget: '/bills',
                pendingRetentionReminderDate: today,
              }, { merge: true });
              skipped += 1;
              continue;
            }
          }
          const notification = { title, body, url: targetPath, tag: 'pata-bill-' + billDoc.id + '-' + reminderKey, source: missingBillDetails ? 'bill_details_followup' : 'bill_reminder' };
          const pushResult = retryEmailOnly
            ? { fcmSent: 0, webPushSent: 0 }
            : await sendPataPushToUser(userDoc.ref, notification, appUrl, userData).catch((pushError) => {
              console.warn('[PATA BILL PUSH]', userDoc.id, pushError.message || pushError);
              return { fcmSent: 0, webPushSent: 0 };
            });
          let emailSent = false;
          const recipientEmail = String(userData.email || '').trim();
          if (pushResult.fcmSent + pushResult.webPushSent === 0
            && userData.emailRemindersEnabled !== false && recipientEmail.includes('@')) {
            try {
              await sendScheduledNotificationEmail({
                to: recipientEmail,
                subject: title,
                html: financialReminderEmail({
                  name: userData.displayName,
                  headline: title,
                  message: body,
                  category: 'Facture à régler',
                  targetUrl: '/bills',
                }),
                idempotencyKey: 'pata-bill-reminder-' + userDoc.id + '-' + billDoc.id + '-' + reminderKey,
              });
              emailSent = true;
            } catch (emailError) {
              console.warn('[PATA BILL EMAIL]', userDoc.id, emailError.message || emailError);
            }
          }
          const reminderNotificationRef = userDoc.ref.collection('notifications').doc(reminderId);
          const pushSent = pushResult.fcmSent + pushResult.webPushSent;
          if (retryEmailOnly) {
            await reminderNotificationRef.set({ emailSent }, { merge: true });
            const logId = createHash('sha256').update(userDoc.id + ':' + reminderId).digest('hex');
            await adminDb.collection('notificationDeliveryLogs').doc(logId).set({ emailSent, updatedAt: FieldValue.serverTimestamp() }, { merge: true }).catch(() => {});
          } else {
            await persistAutomaticNotificationDelivery(userDoc.ref, userData, reminderId, {
              title, body, target: targetPath, source: missingBillDetails ? 'bill_details_followup' : 'bill_reminder',
            }, { date: today, pushSent, emailSent, priority: 90 });
          }
          await billDoc.ref.update({
            lastReminderKey: reminderKey,
            lastReminderAt: FieldValue.serverTimestamp(),
            lastReminderEmailSent: userData.emailRemindersEnabled !== false && recipientEmail.includes('@') ? emailSent : null,
            lastReminderTitle: title,
            lastReminderBody: body,
            pendingRetentionReminderKey: FieldValue.delete(),
            pendingRetentionReminderTitle: FieldValue.delete(),
            pendingRetentionReminderBody: FieldValue.delete(),
            pendingRetentionReminderTarget: FieldValue.delete(),
            pendingRetentionReminderDate: FieldValue.delete(),
          });
        }
      } catch (billReminderError) {
        console.warn('[PATA BILL REMINDER]', userDoc.id, billReminderError.message || billReminderError);
      }
      // Goal due alerts are independent of the non-essential retention quota.
      if (userData.goalReminderCheckDate !== today || Number(userData.goalReminderPendingCount) > 0) {
        try {
          const goalsForReminder = await userDoc.ref.collection('goals').limit(20).get();
          let pendingGoalReminderEmails = 0;
          for (const goalDoc of goalsForReminder.docs) {
            const goal = goalDoc.data() || {};
            if (goal.closed || goal.withdrawnAt || goal.type !== 'goal') continue;
            const cashSummary = await getGoalCashDepositSummary(goalDoc.ref);
            if (cashSummary.unavailable) { skipped += 1; continue; }
            const reminder = getGoalPaymentReminder({ goal, cashTotal: cashSummary.cashTotal, today });
            if (!reminder) continue;
            const retryEmailOnly = goal.lastReminderKey === reminder.reminderKey && goal.lastReminderEmailSent === false;
            if (goal.lastReminderKey === reminder.reminderKey && !retryEmailOnly) continue;
            const notificationId = 'goal-' + goalDoc.id + '-' + reminder.reminderKey;
            const notification = {
              title: reminder.title, body: reminder.body, target: '/goals', url: '/goals',
              tag: 'pata-goal-' + goalDoc.id + '-' + reminder.reminderKey, source: 'goal_payment_reminder',
            };
            const pushResult = retryEmailOnly ? { fcmSent: 0, webPushSent: 0 }
              : await sendPataPushToUser(userDoc.ref, notification, appUrl, userData).catch((pushError) => {
                console.warn('[PATA GOAL REMINDER PUSH]', userDoc.id, goalDoc.id, pushError.message || pushError);
                return { fcmSent: 0, webPushSent: 0 };
              });
            const pushSent = (Number(pushResult.fcmSent) || 0) + (Number(pushResult.webPushSent) || 0);
            const emailEligible = userData.emailRemindersEnabled !== false && String(userData.email || '').trim().includes('@');
            const emailSent = pushSent === 0 && emailEligible ? await sendRetentionEmailFallback({
              userData, title: reminder.title, body: reminder.body, target: '/goals',
              category: 'Objectif d’épargne',
              idempotencyKey: 'pata-goal-reminder-' + userDoc.id + '-' + goalDoc.id + '-' + reminder.reminderKey,
            }) : false;
            if (emailEligible && pushSent === 0 && !emailSent) pendingGoalReminderEmails += 1;
            if (retryEmailOnly) {
              await userDoc.ref.collection('notifications').doc(notificationId).set({ emailSent, updatedAt: FieldValue.serverTimestamp() }, { merge: true });
              const logId = createHash('sha256').update(userDoc.id + ':' + notificationId).digest('hex');
              await adminDb.collection('notificationDeliveryLogs').doc(logId).set({ emailSent, updatedAt: FieldValue.serverTimestamp() }, { merge: true }).catch(() => {});
            } else {
              await persistAutomaticNotificationDelivery(userDoc.ref, userData, notificationId, notification, { date: today, pushSent, emailSent, priority: 98 });
            }
            await goalDoc.ref.set({
              lastReminderKey: reminder.reminderKey, lastReminderDate: today,
              lastReminderAt: FieldValue.serverTimestamp(), lastReminderTitle: reminder.title,
              lastReminderBody: reminder.body,
              lastReminderEmailSent: emailEligible && pushSent === 0 ? emailSent : true,
            }, { merge: true });
            if (pushSent > 0 || emailSent) sent += 1; else failed += 1;
          }
          await userDoc.ref.set({ goalReminderCheckDate: today, goalReminderPendingCount: pendingGoalReminderEmails }, { merge: true });
        } catch (goalReminderError) {
          console.warn('[PATA GOAL REMINDER]', userDoc.id, goalReminderError.message || goalReminderError);
        }
      }

      const passDateField = eveningPass === 2 ? 'eveningRetentionPass2Date' : 'eveningRetentionPass1Date';
      if (userData[passDateField] === today
        || (eveningPass === 1 && userData.notificationsDailyDate === today)) {
        skipped += 1;
        continue;
      }
      try {
        const monthStart = `${month}-01`;
        const userExpensesRef = userDoc.ref.collection('expenses');
        const expenseSummaryRef = userDoc.ref.collection('budgetSpendSummaries').doc(month);
        const [expenseSummarySnap, budgetsSnap, automationsSnap, todayExpensesSnap, monthIncomesSnap, weeklyReportsSnap, recurringPatternsSnap] = await Promise.all([
          expenseSummaryRef.get(),
          userDoc.ref.collection('budgets').where('month', '==', month).get(),
          // Les historiques antérieurs n'interviennent pas dans les rappels du jour.
          // lastRunAt est enregistré en ISO ; le filtre borne la requête à Douala.
          userDoc.ref.collection('automations')
            .where('lastRunAt', '>=', todayStartIso)
            .where('lastRunAt', '<', nextDayStartIso)
            .get(),
          userExpensesRef.where('date', '==', today).get(),
          userDoc.ref.collection('incomes').where('date', '>=', monthStart).where('date', '<=', today).get(),
          userDoc.ref.collection('weekly_reports').orderBy('weekStart', 'desc').limit(1).get(),
          userData.hasRecurringExpensePatterns === true
            ? userDoc.ref.collection('recurringExpenses').where('active', '==', true).limit(30).get()
            : Promise.resolve({ docs: [] }),
        ]);
        let budgetSpendSummary = null;
        const storedExpenseSummary = expenseSummarySnap.exists ? expenseSummarySnap.data() || {} : null;
        const hasCompleteExpenseSummary = storedExpenseSummary
          && Number(storedExpenseSummary.version) === BUDGET_SPEND_SUMMARY_VERSION
          && Object.prototype.hasOwnProperty.call(storedExpenseSummary, 'expenseCount')
          && Object.prototype.hasOwnProperty.call(storedExpenseSummary, 'totalAmount');
        if (hasCompleteExpenseSummary) {
          budgetSpendSummary = normalizeBudgetSpendSummary(storedExpenseSummary, month);
        } else {
          // Migration de compatibilité : lecture complète une seule fois par mois.
          // Le résumé est ensuite entretenu par les transactions dépenses.
          const monthExpensesSnap = await userExpensesRef
            .where('date', '>=', monthStart)
            .where('date', '<=', today)
            .get();
          const rebuiltExpenseSummary = buildBudgetSpendSummary(
            monthExpensesSnap.docs.map((document) => document.data() || {}),
            month,
          );
          // La migration peut chevaucher une saisie. Relit le résumé dans une
          // transaction : une version 2 déjà créée par une écriture récente gagne
          // toujours sur ce snapshot historique plus ancien.
          budgetSpendSummary = await adminDb.runTransaction(async (transaction) => {
            const latestSummarySnap = await transaction.get(expenseSummaryRef);
            const latestSummary = latestSummarySnap.exists ? latestSummarySnap.data() || {} : null;
            const latestSummaryComplete = latestSummary
              && Number(latestSummary.version) === BUDGET_SPEND_SUMMARY_VERSION
              && Object.prototype.hasOwnProperty.call(latestSummary, 'expenseCount')
              && Object.prototype.hasOwnProperty.call(latestSummary, 'totalAmount');
            if (latestSummaryComplete) {
              return normalizeBudgetSpendSummary(latestSummary, month);
            }
            transaction.set(expenseSummaryRef, {
              ...rebuiltExpenseSummary,
              updatedAt: FieldValue.serverTimestamp(),
            }, { merge: true });
            return rebuiltExpenseSummary;
          });
        }
        const todayExpenses = todayExpensesSnap.docs
          .map((document) => ({ id: document.id, ...(document.data() || {}) }))
          .filter((item) => !item.neutralFlow && (!item.expenseType || item.expenseType === 'consumption'));
        const todayExpenseCount = countExpenseOperations(todayExpenses);
        const monthExpenseCount = budgetSpendSummary.expenseCount;
        const totalToday = todayExpenses.reduce((sum, item) => sum + (Number(item.amount) || 0), 0);
        const categoryTotals = { ...budgetSpendSummary.categoryTotals };
        const todayCategoryTotals = {};
        todayExpenses.forEach((item) => { todayCategoryTotals[item.categoryId || 'other'] = (todayCategoryTotals[item.categoryId || 'other'] || 0) + (Number(item.amount) || 0); });
        const localTodayDate = new Date(today + 'T12:00:00.000Z');
        localTodayDate.setUTCDate(localTodayDate.getUTCDate() - ((localTodayDate.getUTCDay() + 6) % 7));
        const weekStart = localTodayDate.toISOString().slice(0, 10);
        const daysBetweenDateKeys = (from, to) => {
          if (!/^\\d{4}-\\d{2}-\\d{2}$/.test(String(from || '')) || !/^\\d{4}-\\d{2}-\\d{2}$/.test(String(to || ''))) return Infinity;
          return Math.floor((Date.parse(to + 'T00:00:00Z') - Date.parse(from + 'T00:00:00Z')) / 86400000);
        };
        const categoryLabels = { food: 'Alimentation', transport: 'Transport', housing: 'Logement', internet: 'Internet', health: 'Santé', leisure: 'Loisirs', investment: 'Investissement', contribution: 'Cotisations', savings: 'Épargne', other: 'Autres' };
        const budgets = budgetsSnap.docs.map((doc) => ({ id: doc.id, ...doc.data() }));
        const overBudget = budgets.map((budget) => {
          const spent = getBudgetSpendAmount(
            budgetSpendSummary,
            budget.categoryId,
            budget.incomeSourceId || 'all',
          );
          return { categoryId: budget.categoryId, allocated: Number(budget.amount) || 0, spent, over: spent - (Number(budget.amount) || 0) };
        }).filter((item) => item.allocated > 0 && item.over > 0).sort((a, b) => b.over - a.over)[0];
        const runsToday = automationsSnap.docs.map((doc) => ({ id: doc.id, ...doc.data() })).filter((item) => {
          const lastRunDate = item.lastRunAt?.toDate ? item.lastRunAt.toDate() : item.lastRunAt instanceof Date ? item.lastRunAt : item.lastRunAt ? new Date(item.lastRunAt) : null;
          const lastRunDay = lastRunDate && !Number.isNaN(lastRunDate.getTime())
            ? new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Douala', year: 'numeric', month: '2-digit', day: '2-digit' }).format(lastRunDate)
            : '';
          return lastRunDay === today;
        });
        const automationIssues = runsToday.filter((item) => ['SKIPPED', 'ERROR'].includes(String(item.lastRunStatus || '').toUpperCase()));
        const topCategory = Object.entries(categoryTotals).sort((left, right) => right[1] - left[1])[0] || null;
        const automationRuns = runsToday.filter((item) => item.lastRunStatus === 'EXECUTED');
        const candidates = [];
        const smartCandidates = [];
        const expenseRecoveryReminder = buildExpenseRecoveryNotification({
          dateKey: today,
          monthExpenseCount,
          todayExpenseCount,
          lastCheckDate: userData.lastExpenseRecoveryCheckDate,
        });
        if (expenseRecoveryReminder) smartCandidates.push(expenseRecoveryReminder);
        const recurringReminders = buildRecurringExpenseReminders(
          recurringPatternsSnap.docs.map((document) => ({ id: document.id, ...document.data() })),
          today,
          7,
        );
        if (recurringReminders.length) {
          const recurring = recurringReminders[0];
          candidates.push({
            ...recurring,
            priority: 98,
            patternRef: userDoc.ref.collection('recurringExpenses').doc(recurring.patternId),
          });
        }
        const budgetRetentionKey = overBudget ? month + ':' + String(overBudget.categoryId || 'other') : '';
        if (overBudget && userData.lastBudgetRetentionKey !== budgetRetentionKey) {
          const categoryName = categoryLabels[overBudget.categoryId] || 'Autres dépenses';
          candidates.push({
            key: 'budget:' + budgetRetentionKey, topic: 'budget', priority: 100,
            title: 'Ton budget mérite une vérification',
            body: 'Tes dépenses en ' + categoryName.toLowerCase() + ' dépassent le montant prévu de ' + overBudget.over.toLocaleString('fr-FR') + ' FCFA. Vérifie les dernières opérations et ajuste le reste du mois si nécessaire.',
            target: '/budgets', source: 'budget_overrun',
            profileUpdate: { lastBudgetRetentionKey: budgetRetentionKey },
            emailCategory: categoryName,
          });
        }
        const categoryBudgetForecast = buildCategoryBudgetForecastNotification({
          budgets,
          categoryTotals,
          dateKey: today,
          categoryLabels,
          alreadyNotifiedKey: userData.lastBudgetForecastKey || '',
        });
        if (categoryBudgetForecast) smartCandidates.push(categoryBudgetForecast);
        if (automationIssues.length) {
          const issue = automationIssues[0];
          const lastIssueDate = String(userData.lastAutomationRetentionDate || '').slice(0, 10);
          if (daysBetweenDateKeys(lastIssueDate, today) >= 3) {
            const taskName = String(issue.note || 'Une dépense programmée').slice(0, 70);
            candidates.push({
              key: 'automation:' + String(issue.id || taskName) + ':' + today,
              topic: 'automation', priority: 96,
              title: 'Une opération programmée a besoin de toi',
              body: taskName + ' n’a pas été enregistrée. ' + String(issue.lastRunMessage || 'Vérifie les fonds disponibles et les paramètres de cette opération.').slice(0, 120),
              target: '/expenses', source: 'automation_issue',
              profileUpdate: { lastAutomationRetentionDate: today },
            });
          }
        }
        const monthlyTopCategory = Object.entries(categoryTotals).sort((a, b) => b[1] - a[1])[0] || null;
        if (monthlyTopCategory && (Number(todayCategoryTotals[monthlyTopCategory[0]]) || 0) > 0) {
          const categoryAdvice = buildCategoryAdviceNotification({
            categoryId: monthlyTopCategory[0],
            categoryLabel: categoryLabels[monthlyTopCategory[0]] || 'Autres',
            monthlyAmount: monthlyTopCategory[1],
            todayAmount: todayCategoryTotals[monthlyTopCategory[0]],
            dateKey: today,
          });
          if (categoryAdvice) smartCandidates.push({
            key: 'category-advice:' + today + ':' + monthlyTopCategory[0],
            topic: 'category_advice', priority: 86,
            ...categoryAdvice,
          });
        }
        const smallPurchaseAlert = buildSmallPurchaseNotification({ expenses: todayExpenses, dateKey: today, categoryLabels });
        if (smallPurchaseAlert) smartCandidates.push(smallPurchaseAlert);
        const unusualSpendingAlert = buildUnusualSpendingNotification({
          todayTotal: totalToday,
          monthTotal: Number(budgetSpendSummary.totalAmount) || 0,
          dateKey: today,
        });
        if (unusualSpendingAlert) smartCandidates.push(unusualSpendingAlert);
        const incomeRows = monthIncomesSnap.docs.map((doc) => ({ id: doc.id, ...doc.data() }));
        const realIncomeRows = incomeRows.filter(isIncomeCountedAsSource);
        const todayRealIncomeRows = realIncomeRows.filter((item) => String(item.date || '') === today);
        const largestIncome = realIncomeRows.slice().sort((a, b) => (Number(b.amount) || 0) - (Number(a.amount) || 0))[0] || null;
        if (todayExpenses.length > 0 && todayRealIncomeRows.length === 0
          && daysBetweenDateKeys(String(userData.lastNoIncomeRetentionDate || '').slice(0, 10), today) >= 3) {
          candidates.push({
            key: 'no-income-today:' + today, topic: 'no_income_today', priority: 58,
            title: 'Aucun revenu enregistré aujourd’hui',
            body: 'Tu as noté ' + todayExpenseCount + ' dépense(s) aujourd’hui, mais aucun revenu ordinaire pour le moment. Si tu as reçu un revenu et que tu ne l’as pas encore saisi, ajoute-le dans Pata afin que ton bilan du jour soit complet.',
            target: '/incomes', source: 'no_income_today',
            profileUpdate: { lastNoIncomeRetentionDate: today },
          });
        }
        if (largestIncome && userData.lastIncomeSummaryWeek !== weekStart) {
          candidates.push({
            key: 'income-summary:' + weekStart, topic: 'income_summary', priority: 72,
            title: 'Ton point sur les revenus du mois',
            body: 'Tu as déjà enregistré ' + realIncomeRows.length + ' revenu(s) ce mois-ci. Le plus élevé est « ' + String(largestIncome.source || 'Revenu').slice(0, 55) + ' » avec ' + (Number(largestIncome.amount) || 0).toLocaleString('fr-FR') + ' FCFA. Consulte le détail dans Pata.',
            target: '/incomes', source: 'income_weekly_summary',
            profileUpdate: { lastIncomeSummaryWeek: weekStart },
          });
        }
        const debtRowsThisWeek = incomeRows.filter((item) => item.flowType === 'debt_borrowed' && String(item.date || '') >= weekStart);
        const borrowedThisWeek = debtRowsThisWeek.reduce((sum, item) => sum + (Number(item.amount) || 0), 0);
        const activeDebtRows = openDebts.docs.map((doc) => ({ id: doc.id, ...doc.data() }))
          .filter((item) => Number(item.remaining) > 0);
        const remainingToRepay = activeDebtRows.filter((item) => item.type !== 'owed_to_me')
          .reduce((sum, item) => sum + (Number(item.remaining) || 0), 0);
        const remainingToReceive = activeDebtRows.filter((item) => item.type === 'owed_to_me')
          .reduce((sum, item) => sum + (Number(item.remaining) || 0), 0);
        const peopleToRepay = new Set(activeDebtRows.filter((item) => item.type !== 'owed_to_me').map((item) => String(item.person || '').trim()).filter(Boolean)).size;
        const peopleToReceive = new Set(activeDebtRows.filter((item) => item.type === 'owed_to_me').map((item) => String(item.person || '').trim()).filter(Boolean)).size;
        if (userData.lastDebtSummaryWeek !== weekStart && (borrowedThisWeek > 0 || remainingToRepay > 0 || remainingToReceive > 0)) {
          const parts = [];
          if (borrowedThisWeek > 0) parts.push('Cette semaine, tu as enregistré ' + borrowedThisWeek.toLocaleString('fr-FR') + ' FCFA de dettes contractées.');
          if (remainingToRepay > 0) parts.push('Il te reste ' + remainingToRepay.toLocaleString('fr-FR') + ' FCFA à rembourser sur ' + peopleToRepay + ' personne(s). Pense à prévoir progressivement les remboursements.');
          if (remainingToReceive > 0) parts.push('Tu as encore ' + remainingToReceive.toLocaleString('fr-FR') + ' FCFA à recevoir de ' + peopleToReceive + ' personne(s).');
          candidates.push({
            key: 'debt-summary:' + weekStart, topic: 'debt_summary', priority: 84,
            title: 'Fais le point sur tes dettes et prêts',
            body: parts.join(' '),
            target: '/debts', source: 'debt_weekly_summary',
            profileUpdate: { lastDebtSummaryWeek: weekStart },
          });
        }
        const latestReportDoc = weeklyReportsSnap.docs[0] || null;
        if (latestReportDoc && userData.lastRetentionWeeklyReportId !== latestReportDoc.id) {
          const reportData = latestReportDoc.data() || {};
          candidates.push({
            key: 'weekly-report:' + latestReportDoc.id, topic: 'weekly_report', priority: 80,
            title: 'Un nouveau rapport financier est disponible',
            body: 'Ton rapport de la semaine ' + String(reportData.weekStart || '').slice(0, 10) + ' est disponible. Consulte les tendances et les points à surveiller dans Pata.',
            target: '/reports', source: 'weekly_report_ready',
            profileUpdate: { lastRetentionWeeklyReportId: latestReportDoc.id },
          });
        }
        if (!isPremiumAccount(userData)
          && daysBetweenDateKeys(String(userData.lastPremiumReminderDate || '').slice(0, 10), today) >= 14) {
          const premiumHighlight = getPremiumFeatureHighlight(today);
          candidates.push({
            key: 'premium-discovery:' + today, topic: 'premium_discovery', priority: 20,
            title: premiumHighlight.title,
            body: premiumHighlight.body,
            target: premiumHighlight.target || '/premium', source: 'premium_retention',
            profileUpdate: { lastPremiumReminderDate: today },
          });
        }
        const lastSeenValue = userData.lastSeenAt?.toDate ? userData.lastSeenAt.toDate()
          : userData.lastSeenAt ? new Date(userData.lastSeenAt) : null;
        const lastSeenDay = lastSeenValue && !Number.isNaN(lastSeenValue.getTime()) ? getRetentionDoualaDateKey(lastSeenValue) : '';
        if (lastSeenDay && daysBetweenDateKeys(lastSeenDay, today) >= 3
          && daysBetweenDateKeys(String(userData.lastReengagementDate || '').slice(0, 10), today) >= 7) {
          candidates.push({
            key: 'reengagement:' + today, topic: 'reengagement', priority: 14,
            title: 'Un conseil financier pour organiser tes priorités',
            body: getInactiveFinancialAdvice(today) + ' Tu peux conserver ce repère et reprendre ton suivi lorsque tu le souhaites.',
            target: '/dashboard', source: 'reengagement',
            profileUpdate: { lastReengagementDate: today },
          });
        }
        if (monthExpenseCount <= 0 && !realIncomeRows.length
          && daysBetweenDateKeys(String(userData.lastOnboardingReminderDate || '').slice(0, 10), today) >= 7) {
          candidates.push({
            key: 'first-entries:' + today, topic: 'first_entries', priority: 12,
            title: 'Un premier repère pour organiser ton argent',
            body: getInactiveFinancialAdvice(today) + ' Lorsque tu seras prêt, ajoute uniquement tes opérations réelles pour construire progressivement ton suivi.',
            target: '/dashboard', source: 'onboarding_retention',
            profileUpdate: { lastOnboardingReminderDate: today },
          });
        }
        if (todayExpenseCount && !candidates.some((item) => item.topic === 'category_advice')) {
          candidates.push({
            key: 'daily-expense-summary:' + today, topic: 'daily_expense_summary', priority: 42,
            title: 'Ton activité du jour',
            body: 'Tu as enregistré ' + todayExpenseCount + ' dépense(s) aujourd’hui, pour ' + totalToday.toLocaleString('fr-FR') + ' FCFA. Consulte le détail et garde ton suivi à jour.',
            target: '/expenses', source: 'daily_expense_summary',
          });
        }
        if (!candidates.length) {
          const dayNumber = new Date(today + 'T12:00:00.000Z').getUTCDay();
          const dailyCheckins = [
            {
              title: 'Prends une minute pour ton suivi',
              body: 'As-tu bien enregistré les opérations importantes de ta journée ? Vérifie tes dernières entrées dans Pata pour garder des rapports fiables.',
            },
            {
              title: 'Ton suivi financier mérite un petit point',
              body: 'Même lorsque la journée est calme, vérifie les paiements et mouvements déjà réalisés. Une information saisie au bon moment rend ton bilan plus utile.',
            },
            {
              title: 'Garde une vision claire de ton argent',
              body: 'Consulte rapidement tes dernières opérations et tes priorités. Tu peux corriger une catégorie ou compléter une information pour garder ton suivi à jour.',
            },
            {
              title: 'Un petit point aujourd’hui peut aider demain',
              body: 'Vérifie les dépenses prévues, les prochaines échéances et les revenus attendus. Pata rassemble ces informations pour t’aider à mieux organiser la suite.',
            },
            {
              title: 'Tes finances évoluent, garde le fil',
              body: 'Prends un instant pour vérifier que tes dernières opérations sont bien enregistrées. Tes rapports seront plus précis lorsque ton suivi reste à jour.',
            },
            {
              title: 'Prépare sereinement les prochains jours',
              body: 'Regarde ce qui arrive dans tes budgets, tes factures et tes objectifs. Anticiper une petite échéance peut éviter une mauvaise surprise.',
            },
            {
              title: 'Termine la journée avec un suivi clair',
              body: 'Vérifie tes opérations récentes et ce que tu souhaites mettre de côté. Un suivi régulier t’aide à décider avec plus de visibilité.',
            },
          ];
          const checkin = dailyCheckins[dayNumber];
          candidates.push({
            key: 'daily-checkin:' + today, topic: 'daily_checkin', priority: 5,
            title: checkin.title,
            body: checkin.body,
            target: '/dashboard', source: 'daily_checkin',
          });
        }
        // Les alertes financières intelligentes ont leur propre quota quotidien.
        // Elles ne consomment aucun des deux créneaux de rétention du soir ni les trois messages non essentiels.
        const selectedSmartCandidate = selectRetentionCandidates(smartCandidates, 1)[0];
        if (selectedSmartCandidate) {
          const smartQuota = claimDailySmartSlot({
            date: userData.lastSmartFinancialNotificationDate,
            key: userData.lastSmartFinancialNotificationTopic,
          }, today, selectedSmartCandidate.key);
          if (smartQuota.allowed) {
          const smartNotificationId = 'smart-finance-' + today;
          const smartNotificationRef = userDoc.ref.collection('notifications').doc(smartNotificationId);
          const smartNotification = {
            title: selectedSmartCandidate.title,
            body: selectedSmartCandidate.body,
            target: selectedSmartCandidate.target || '/reports',
            url: selectedSmartCandidate.target || '/reports',
            source: selectedSmartCandidate.source || 'smart_financial',
            categoryId: selectedSmartCandidate.topic || 'smart_financial',
            tag: 'pata-smart-finance-' + today + '-' + String(selectedSmartCandidate.topic || 'insight'),
            personalize: selectedSmartCandidate.personalize === true,
          };
          let smartClaimed = false;
          try {
            // Document ID stable : create() réserve le quota de façon atomique sans lecture Firestore supplémentaire.
            await smartNotificationRef.create({
              title: smartNotification.title,
              body: smartNotification.body,
              target: smartNotification.target,
              source: smartNotification.source,
              categoryId: smartNotification.categoryId,
              date: today,
              delivered: 0,
              pushSent: 0,
              emailSent: false,
              read: false,
              readAt: null,
              createdAt: FieldValue.serverTimestamp(),
            });
            smartClaimed = true;
          } catch (claimError) {
            const claimCode = String(claimError?.code || '').toLowerCase();
            if (!claimCode.includes('already-exists') && claimCode !== '6') throw claimError;
          }
          if (smartClaimed) {
            let smartPush = { fcmSent: 0, webPushSent: 0, attempted: 0 };
            try {
              smartPush = await sendPataPushToUser(userDoc.ref, smartNotification, appUrl, userData);
            } catch (smartPushError) {
              console.warn('[PATA SMART FINANCIAL PUSH]', userDoc.id, smartPushError.message || smartPushError);
            }
            const smartDelivered = smartPush.fcmSent + smartPush.webPushSent;
            const smartEmailSent = smartDelivered === 0 && selectedSmartCandidate.allowEmail !== false
              ? await sendRetentionEmailFallback({
                userData,
                title: smartNotification.title,
                body: smartNotification.body,
                target: smartNotification.target,
                category: 'Conseil financier intelligent',
                idempotencyKey: 'pata-smart-finance-' + userDoc.id + '-' + today,
              })
              : false;
            await persistAutomaticNotificationDelivery(userDoc.ref, userData, smartNotificationId, smartNotification, {
              date: today, pushSent: smartDelivered, emailSent: smartEmailSent, priority: selectedSmartCandidate.priority,
            });
            await userDoc.ref.update({
              lastSmartFinancialNotificationDate: today,
              lastSmartFinancialNotificationTopic: String(selectedSmartCandidate.topic || ''),
              lastNotificationAt: FieldValue.serverTimestamp(),
              ...(selectedSmartCandidate.profileUpdate || {}),
            });
            if (smartDelivered > 0 || smartEmailSent) sent += 1;
            else failed += 1;
          }
          }
        }

        const previousPassCandidateKey = eveningPass === 2
          ? String(userData.eveningRetentionPass1CandidateKey || '')
          : '';
        const eligibleCandidates = candidates.filter((candidate) => candidate.key !== previousPassCandidateKey);
        const selectedCandidate = selectRetentionCandidates(eligibleCandidates, 1)[0];
        if (!selectedCandidate) { skipped += 1; continue; }
        let { title, body, target, source: dailySource, categoryId } = selectedCandidate;
        target = target || '/dashboard';
        const notificationId = 'evening-' + eveningPass + '-' + today;
        const notification = {
          title, body, target, source: dailySource || 'daily_reminder',
          categoryId: categoryId || '',
          url: target, tag: 'pata-evening-' + eveningPass + '-' + today + '-' + String(selectedCandidate.topic || 'daily'),
          personalize: selectedCandidate.personalize !== false,
        };
        const dailySlot = await claimScheduledRetentionSlot(userDoc.ref, today, 'daily:' + eveningPass + ':' + today, eveningPass);
        if (!dailySlot.allowed) { skipped += 1; continue; }
        const pushResult = await sendPataPushToUser(userDoc.ref, notification, appUrl, userData);
        const delivered = pushResult.fcmSent + pushResult.webPushSent;
        const emailSent = delivered === 0 && selectedCandidate.allowEmail !== false
          ? await sendRetentionEmailFallback({
            userData, title, body, target,
            category: selectedCandidate.topic === 'premium_discovery'
              ? 'Premium et fonctionnalités'
              : selectedCandidate.topic === 'reengagement' || selectedCandidate.topic === 'first_entries'
                ? 'Conseil financier'
                : selectedCandidate.emailCategory || '',
            amount: overBudget ? overBudget.spent : null,
            budgetAmount: overBudget ? overBudget.allocated : null,
            idempotencyKey: 'pata-retention-' + userDoc.id + '-' + today + '-pass-' + eveningPass,
          })
          : false;
        await persistAutomaticNotificationDelivery(userDoc.ref, userData, notificationId, notification, {
          date: today, pushSent: delivered, emailSent, priority: selectedCandidate.priority,
        });
        await userDoc.ref.update({
          notificationsDailyDate: today,
          [passDateField]: today,
          ...(eveningPass === 1 ? { eveningRetentionPass1CandidateKey: selectedCandidate.key || '' } : {}),
          lastNotificationAt: FieldValue.serverTimestamp(),
          lastRetentionNotificationAt: FieldValue.serverTimestamp(),
          lastRetentionNotificationSource: dailySource || 'daily_reminder',
          ...(selectedCandidate.profileUpdate || {}),
          ...(delivered > 0 ? {
            lastPushAcceptedAt: FieldValue.serverTimestamp(),
            lastPushErrorCode: FieldValue.delete(),
            lastPushErrorAt: FieldValue.delete(),
          } : pushResult.attempted > 0 ? {
            lastPushErrorCode: 'messaging/delivery-failed',
            lastPushErrorAt: FieldValue.serverTimestamp(),
          } : {}),
        });
        if (selectedCandidate.goalRef) {
          await selectedCandidate.goalRef.update({ lastRetentionReminderDate: today }).catch(() => {});
        }
        if (selectedCandidate.patternRef && (delivered > 0 || emailSent)) {
          await selectedCandidate.patternRef.update({
            lastReminderDueDate: selectedCandidate.dueDate,
            lastReminderAt: FieldValue.serverTimestamp(),
          }).catch(() => {});
        }
        if (delivered > 0 || emailSent) sent += 1;
        else failed += 1;
      } catch (userError) {
        failed += 1;
        console.error(`[PUSH] Échec utilisateur ${userDoc.id}:`, userError.message);
      }
    }
    // Les cotisations restent hors quotas et ne sont traitées qu'au premier passage.
    // Le second Cron est réservé au deuxième rappel financier et ne relance pas ce module.
    let cotisationSummary = { skipped: 'handled_by_first_evening_pass' };
    if (eveningPass === 1) {
      const cotisationResponse = await handleCotisationsScheduler(request);
      cotisationSummary = await cotisationResponse.json().catch(() => ({
        success: false,
        error: 'Réponse du planificateur de cotisations illisible.',
      }));
    }
    return NextResponse.json({
      success: true, date: today, eveningPass, checked: usersSnapshot.size, sent, skipped, failed,
      cotisations: cotisationSummary,
    });
  } catch (error) {
    console.error('[CRON] Notifications:', error.message);
    return errorResponse('Le rappel quotidien n’a pas pu être exécuté.', 500);
  }
}

async function handleCurrencyRates(request) {
  try {
    await authenticate(request);
    const fallback = { XAF: 1, EUR: 1 / 655.957, USD: 1 / 600 };
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 7000);
    try {
      const response = await fetch('https://open.er-api.com/v6/latest/XAF', { signal: controller.signal, cache: 'no-store' });
      const data = await response.json();
      if (!response.ok || data.result !== 'success' || !data.rates) throw new Error('Taux indisponibles.');
      return NextResponse.json({ success: true, base: 'XAF', rates: { XAF: 1, EUR: Number(data.rates.EUR) || fallback.EUR, USD: Number(data.rates.USD) || fallback.USD }, updatedAt: data.time_last_update_utc || new Date().toISOString(), source: 'open.er-api.com' });
    } finally {
      clearTimeout(timer);
    }
  } catch (error) {
    if (error.message === 'Taux indisponibles.') return NextResponse.json({ success: true, base: 'XAF', rates: fallback, updatedAt: new Date().toISOString(), source: 'fallback' });
    return errorResponse(error.message || 'Impossible de récupérer le taux de conversion.', 500);
  }
}


function getDoualaDateKey(date = new Date()) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Africa/Douala',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(date);
}

function getDoualaToday() {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Douala', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
}

function getDoualaMonthKey(date = new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Douala', year: 'numeric', month: '2-digit' }).formatToParts(date);
  return `${parts.find((part) => part.type === 'year')?.value}-${parts.find((part) => part.type === 'month')?.value}`;
}

function normalizeMonthlyStatsForMonth(stats = {}, month) {
  return stats.lastResetMonth === month
    ? { ...stats }
    : { ...stats, expenses: 0, incomes: 0, budgets: 0, goals: 0, vitalForecasts: 0, durationForecasts: 0, lastResetMonth: month };
}

function addMonthsSafe(dateText, count) {
  const date = new Date(`${dateText}T12:00:00`);
  const day = date.getDate();
  date.setDate(1);
  date.setMonth(date.getMonth() + count);
  const lastDay = new Date(date.getFullYear(), date.getMonth() + 1, 0).getDate();
  date.setDate(Math.min(day, lastDay));
  return date;
}

function monthKeysBetween(startDate, endDate) {
  const start = new Date(`${startDate.slice(0, 7)}-01T12:00:00`);
  const end = new Date(`${endDate.slice(0, 7)}-01T12:00:00`);
  const keys = [];
  while (start <= end && keys.length < 36) {
    keys.push(`${start.getFullYear()}-${String(start.getMonth() + 1).padStart(2, '0')}`);
    start.setMonth(start.getMonth() + 1);
  }
  return keys;
}

function normalizeIncomeImageUrl(value) {
  const raw = String(value || '').trim().slice(0, 2048);
  if (!raw) return '';
  try {
    const url = new URL(raw);
    return url.protocol === 'https:' && url.hostname === 'res.cloudinary.com' ? url.toString() : '';
  } catch { return ''; }
}

function readOptionalIncomeMetadata(body = {}, previous = {}) {
  const rawTime = body.time === undefined ? previous.time : body.time;
  const time = /^([01]\d|2[0-3]):[0-5]\d$/.test(String(rawTime || '')) ? String(rawTime) : '';
  const rawLatitude = body.latitude === undefined ? previous.latitude : body.latitude;
  const rawLongitude = body.longitude === undefined ? previous.longitude : body.longitude;
  const latitude = rawLatitude === null || rawLatitude === '' ? null : Number(rawLatitude);
  const longitude = rawLongitude === null || rawLongitude === '' ? null : Number(rawLongitude);
  const validCoordinates = Number.isFinite(latitude) && latitude >= -90 && latitude <= 90
    && Number.isFinite(longitude) && longitude >= -180 && longitude <= 180;
  const rawAccuracy = body.locationAccuracy === undefined ? previous.locationAccuracy : body.locationAccuracy;
  const accuracy = rawAccuracy === null || rawAccuracy === '' ? null : Number(rawAccuracy);
  const paymentMethods = ['cash', 'mtn_momo', 'orange_money', 'bank_transfer', 'card', 'other'];
  const rawMethod = body.paymentMethod === undefined ? previous.paymentMethod : body.paymentMethod;
  const rawImage = body.image === undefined ? previous.image : body.image;
  return {
    image: normalizeIncomeImageUrl(rawImage),
    time,
    locationLabel: String(body.locationLabel === undefined ? previous.locationLabel || '' : body.locationLabel || '').trim().slice(0, 160),
    paymentMethod: paymentMethods.includes(String(rawMethod || '')) ? String(rawMethod) : '',
    details: String(body.details === undefined ? previous.details || '' : body.details || '').trim().slice(0, 160),
    latitude: validCoordinates ? latitude : null,
    longitude: validCoordinates ? longitude : null,
    locationAccuracy: Number.isFinite(accuracy) && accuracy >= 0 && accuracy <= 100000 ? Math.round(accuracy) : null,
  };
}

async function handleGlobalFinanceSummary(request) {
  try {
    const { uid } = await authenticate(request);
    const url = new URL(request.url);
    const startDate = String(url.searchParams.get('startDate') || '').trim();
    const endDate = String(url.searchParams.get('endDate') || '').trim();
    const isValidDate = (value) => {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
      const parsed = new Date(value + 'T00:00:00.000Z');
      return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
    };
    if (!isValidDate(startDate) || !isValidDate(endDate) || startDate > endDate) {
      return errorResponse('Période invalide. Indique une date de début et une date de fin correctes.', 400);
    }

    const userRef = adminDb.collection('users').doc(uid);
    const incomePeriod = userRef.collection('incomes')
      .where('date', '>=', startDate).where('date', '<=', endDate);
    const expensePeriod = userRef.collection('expenses')
      .where('date', '>=', startDate).where('date', '<=', endDate);

    const excludeNeutral = url.searchParams.get('excludeNeutral') === 'true';
    try {
      // Les agrégations sont exécutées dans Firestore : aucun document de revenu
      // ou de dépense n'est téléchargé pour calculer les totaux du widget.
      const [incomeSummary, expenseSummary] = await Promise.all([
        incomePeriod.aggregate({
          total: AggregateField.sum('amount'),
          count: AggregateField.count(),
        }).get(),
        expensePeriod.aggregate({
          total: AggregateField.sum('amount'),
          count: AggregateField.count(),
        }).get(),
      ]);
      let neutralIncome = 0;
      let neutralExpense = 0;
      let neutralIncomeCount = 0;
      let neutralExpenseCount = 0;
      if (excludeNeutral) {
        const [neutralIncomeRowsSnap, neutralExpenseSummary] = await Promise.all([
          incomePeriod.where('neutralFlow', '==', true).get(),
          expensePeriod.where('neutralFlow', '==', true)
            .aggregate({ total: AggregateField.sum('amount'), count: AggregateField.count() }).get(),
        ]);
        const uncountedNeutralIncomes = neutralIncomeRowsSnap.docs
          .map((document) => document.data() || {})
          .filter((item) => !isIncomeCountedAsSource(item));
        neutralIncome = uncountedNeutralIncomes.reduce((sum, item) => sum + (Number(item.amount) || 0), 0);
        neutralExpense = Number(neutralExpenseSummary.data()?.total) || 0;
        neutralIncomeCount = uncountedNeutralIncomes.length;
        neutralExpenseCount = Number(neutralExpenseSummary.data()?.count) || 0;
      }

      const totalIncome = Math.max(0, (Number(incomeSummary.data()?.total) || 0) - neutralIncome);
      const totalExpense = Math.max(0, (Number(expenseSummary.data()?.total) || 0) - neutralExpense);
      return NextResponse.json({
        success: true,
        startDate,
        endDate,
        totalIncome,
        totalExpense,
        incomeCount: Math.max(0, (Number(incomeSummary.data()?.count) || 0) - neutralIncomeCount),
        expenseCount: Math.max(0, (Number(expenseSummary.data()?.count) || 0) - neutralExpenseCount),
        globalBalance: totalIncome - totalExpense,
      });
    } catch (aggregateError) {
      const message = String(aggregateError?.message || aggregateError);
      const missingIndex = aggregateError?.code === 9
        || String(aggregateError?.code || '').toLowerCase().includes('failed-precondition')
        || /requires an index|index is currently building/i.test(message);
      if (!missingIndex) throw aggregateError;

      // Secours temporaire si l'index composite neutralFlow + date n'est pas
      // encore disponible. Une fois l'index créé, le chemin agrégé est utilisé.
      console.warn('[PATA PERIOD FINANCE SUMMARY INDEX]', message.slice(0, 400));
      const [incomesSnapshot, expensesSnapshot] = await Promise.all([
        incomePeriod.get(),
        expensePeriod.get(),
      ]);
      const incomeRows = incomesSnapshot.docs.map((document) => ({ id: document.id, ...document.data() }));
      const countedIncomeRows = excludeNeutral ? incomeRows.filter(isIncomeCountedAsSource) : incomeRows;
      const expenseRows = expensesSnapshot.docs.map((document) => document.data() || {});
      const totalIncome = countedIncomeRows.reduce((sum, item) => sum + (Number(item.amount) || 0), 0);
      const totalExpense = expenseRows.reduce((sum, item) => sum + (excludeNeutral && item.neutralFlow === true ? 0 : Number(item.amount) || 0), 0);
      return NextResponse.json({
        success: true,
        startDate,
        endDate,
        totalIncome,
        totalExpense,
        incomeCount: countedIncomeRows.length,
        expenseCount: expensesSnapshot.docs.filter((document) => !excludeNeutral || document.data()?.neutralFlow !== true).length,
        globalBalance: totalIncome - totalExpense,
      });
    }
  } catch (error) {
    console.error('[PATA PERIOD FINANCE SUMMARY]', error.message || error);
    return errorResponse(error.message || 'Impossible de calculer le bilan de la période.', 502);
  }
}
async function handleIncomeSpendTotals(request) {
  try {
    const { uid } = await authenticate(request);
    const body = await request.json();
    const incomeIds = [...new Set((Array.isArray(body.incomeIds) ? body.incomeIds : [])
      .map((value) => String(value || '').trim())
      .filter((value) => value && !value.includes('/')))].slice(0, 250);
    const userRef = adminDb.collection('users').doc(uid);
    const expensesRef = userRef.collection('expenses');
    const incomesRef = userRef.collection('incomes');
    const RECONCILIATION_VERSION = 2;

    const timestampKey = (value) => {
      if (value?.seconds != null) return String(value.seconds) + ':' + String(value.nanoseconds || 0);
      if (value?.toMillis) return String(value.toMillis());
      return String(value ?? '');
    };

    for (let attempt = 0; attempt < 3; attempt += 1) {
      const userSnapshot = await userRef.get();
      const userData = userSnapshot.exists ? userSnapshot.data() || {} : {};
      if (!userSnapshot.exists) return errorResponse('Profil utilisateur introuvable.', 404);

      const reconciled = userData.incomeSpentTotalsVersion === 1
        && userData.incomeSpentTotalsLoansReconciled === true
        && Number(userData.incomeSpentTotalsLoansReconciliationVersion) >= RECONCILIATION_VERSION;
      if (reconciled) {
        const stored = userData.incomeSpentTotals || {};
        return NextResponse.json({
          success: true,
          totals: incomeIds.map((incomeId) => ({
            incomeId,
            spent: Math.max(0, Number(stored[incomeId]) || 0),
          })),
        });
      }

      // First rebuild the actual source totals using indexed Firestore aggregates.
      let totalsMap = {};
      try {
        const totals = await Promise.all(incomeIds.map(async (incomeId) => {
          const snapshot = await expensesRef
            .where('incomeSourceId', '==', incomeId)
            .aggregate({ total: AggregateField.sum('amount') })
            .get();
          return { incomeId, spent: Math.max(0, Number(snapshot.data()?.total) || 0) };
        }));
        totalsMap = Object.fromEntries(totals.map((item) => [item.incomeId, item.spent]));
      } catch (aggregateError) {
        const message = String(aggregateError?.message || aggregateError);
        const missingIndex = aggregateError?.code === 9
          || String(aggregateError?.code || '').toLowerCase().includes('failed-precondition')
          || /requires an index|index is currently building/i.test(message);
        if (!missingIndex) throw aggregateError;
        console.warn('[PATA INCOME BALANCE AGGREGATE FALLBACK]', message.slice(0, 500));
        const matchingExpenses = [];
        for (let offset = 0; offset < incomeIds.length; offset += 30) {
          const group = incomeIds.slice(offset, offset + 30);
          const snapshot = await expensesRef.where('incomeSourceId', 'in', group).get();
          matchingExpenses.push(...snapshot.docs.map((document) => document.data() || {}));
        }
        totalsMap = Object.fromEntries(sumIncomeSpendTotals(incomeIds, matchingExpenses)
          .map((item) => [item.incomeId, item.spent]));
      }

      const [incomeSnapshot, loanExpensesSnapshot] = await Promise.all([
        incomesRef.get(),
        expensesRef.where('flowType', '==', 'loan_given').get(),
      ]);
      const incomeRows = incomeSnapshot.docs
        .filter((document) => incomeIds.includes(document.id))
        .map((document) => ({ id: document.id, ...(document.data() || {}) }));
      const allLoans = loanExpensesSnapshot.docs
        .map((document) => ({ id: document.id, ref: document.ref, ...(document.data() || {}) }));
      const legacyLoans = allLoans
        .filter((row) => {
          const sourceId = String(row.incomeSourceId || '').trim();
          return (!sourceId || sourceId === 'all' || sourceId.startsWith('pending_source_'))
            && row.legacyLoanAllocationVersion !== RECONCILIATION_VERSION
            && !row.sharedExpenseId;
        })
        .sort((a, b) => String(a.date || '').localeCompare(String(b.date || '')));

      // Repair old loans saved against "all" or without a source ID. A unique
      // source name is preserved; otherwise Pata allocates the amount using the
      // same smallest-remaining-first rule as a new transaction.
      const loansToRepair = legacyLoans.slice(0, 100);
      const repairedLoans = [];
      for (const loan of loansToRepair) {
        const allocations = allocateLegacyLoanFunding(loan, incomeRows, totalsMap);
        if (!allocations.length) continue;
        const totalAllocated = allocations.reduce((sum, item) => sum + item.amount, 0);
        if (totalAllocated !== Math.max(0, Math.round(Number(loan.amount) || 0))) continue;
        allocations.forEach((allocation) => {
          totalsMap[allocation.incomeSourceId] = (Number(totalsMap[allocation.incomeSourceId]) || 0) + allocation.amount;
        });
        repairedLoans.push({ loan, allocations });
      }

      const sourceUpdatedAt = timestampKey(userData.incomeSpentTotalsUpdatedAt);
      const migration = await adminDb.runTransaction(async (transaction) => {
        const latestUser = await transaction.get(userRef);
        const latestData = latestUser.exists ? latestUser.data() || {} : {};
        const latestReconciled = latestData.incomeSpentTotalsVersion === 1
          && latestData.incomeSpentTotalsLoansReconciled === true
          && Number(latestData.incomeSpentTotalsLoansReconciliationVersion) >= RECONCILIATION_VERSION;
        if (latestReconciled) return { retry: false, totals: latestData.incomeSpentTotals || {} };
        if (timestampKey(latestData.incomeSpentTotalsUpdatedAt) !== sourceUpdatedAt) return { retry: true, totals: null };

        const repairSnapshots = await Promise.all(repairedLoans.map(({ loan }) => transaction.get(expensesRef.doc(loan.id))));
        for (let index = 0; index < repairedLoans.length; index += 1) {
          const { loan, allocations } = repairedLoans[index];
          const currentSnapshot = repairSnapshots[index];
          if (!currentSnapshot?.exists) continue;
          const current = currentSnapshot.data() || {};
          const currentSourceId = String(current.incomeSourceId || '').trim();
          if (current.legacyLoanAllocationVersion === RECONCILIATION_VERSION
            || (currentSourceId && currentSourceId !== 'all' && !currentSourceId.startsWith('pending_source_'))) continue;

          const [first, ...rest] = allocations;
          const rootRef = expensesRef.doc(loan.id);
          const sharedExpenseId = rest.length ? loan.id : '';
          transaction.update(rootRef, {
            amount: first.amount,
            incomeSourceId: first.incomeSourceId,
            incomeSourceName: first.incomeSourceName,
            legacyLoanAllocationVersion: RECONCILIATION_VERSION,
            ...(sharedExpenseId ? { sharedExpenseId, sharedExpensePart: 1 } : {
              sharedExpenseId: FieldValue.delete(),
              sharedExpensePart: FieldValue.delete(),
            }),
            legacyLoanAllocationAt: FieldValue.serverTimestamp(),
            updatedAt: FieldValue.serverTimestamp(),
          });

          rest.forEach((allocation, partIndex) => {
            const extraRef = expensesRef.doc();
            transaction.create(extraRef, {
              ...current,
              amount: allocation.amount,
              incomeSourceId: allocation.incomeSourceId,
              incomeSourceName: allocation.incomeSourceName,
              sharedExpenseId,
              sharedExpensePart: partIndex + 2,
              splitFromExpenseId: loan.id,
              legacyLoanAllocationVersion: RECONCILIATION_VERSION,
              createdAt: current.createdAt || FieldValue.serverTimestamp(),
              updatedAt: FieldValue.serverTimestamp(),
            });
          });
        }

        const stillPending = legacyLoans.length > loansToRepair.length;
        transaction.set(userRef, {
          incomeSpentTotals: totalsMap,
          incomeSpentTotalsVersion: 1,
          incomeSpentTotalsLoansReconciled: !stillPending,
          incomeSpentTotalsLoansReconciliationVersion: stillPending ? 1 : RECONCILIATION_VERSION,
          incomeSpentTotalsUpdatedAt: FieldValue.serverTimestamp(),
        }, { merge: true });
        return { retry: false, totals: totalsMap, stillPending };
      });

      if (migration.retry) continue;
      return NextResponse.json({
        success: true,
        totals: incomeIds.map((incomeId) => ({
          incomeId,
          spent: Math.max(0, Number(migration.totals?.[incomeId]) || 0),
        })),
        loanReconciliationPending: migration.stillPending === true,
      });
    }

    return errorResponse('Le solde vient de changer pendant son actualisation. Réessaie dans un instant.', 409);
  } catch (error) {
    console.error('[PATA INCOME BALANCE SUMMARY]', error.message || error);
    return errorResponse(error.message || 'Impossible de calculer les soldes des revenus.', 502);
  }
}
async function handleIncomeExpenseSummary(request) {
  try {
    const { uid } = await authenticate(request);
    const url = new URL(request.url);
    const incomeId = String(url.searchParams.get('incomeId') || '').trim().slice(0, 150);
    const cursor = String(url.searchParams.get('cursor') || '').trim().slice(0, 150);
    if (!incomeId || incomeId.includes('/') || cursor.includes('/')) return errorResponse('Revenu invalide.', 400);
    const expensesRef = adminDb.collection('users').doc(uid).collection('expenses');
    const linkedQuery = expensesRef.where('incomeSourceId', '==', incomeId);
    let pageQuery = linkedQuery.orderBy(FieldPath.documentId());
    if (cursor) pageQuery = pageQuery.startAfter(cursor);
    const [summarySnapshot, pageSnapshot] = await Promise.all([
      cursor ? Promise.resolve(null) : linkedQuery.aggregate({ total: AggregateField.sum('amount'), count: AggregateField.count() }).get(),
      pageQuery.limit(51).get(),
    ]);
    const pageDocs = pageSnapshot.docs.slice(0, 50);
    const hasMore = pageSnapshot.docs.length > 50;
    const summary = summarySnapshot?.data() || {};
    return NextResponse.json({
      success: true,
      ...(summarySnapshot ? {
        totalSpent: Math.max(0, Number(summary.total) || 0),
        expenseCount: Math.max(0, Number(summary.count) || 0),
      } : {}),
      expenses: pageDocs.map((document) => ({ id: document.id, ...serializeAdminValue(document.data()) })),
      hasMore,
      nextCursor: hasMore ? pageDocs[pageDocs.length - 1]?.id || null : null,
    });
  } catch (error) {
    const message = error.message || 'Impossible de charger les dépenses associées à ce revenu.';
    const isAuthenticationError = message === 'Token manquant.'
      || /^auth\//.test(String(error.code || ''))
      || /token.*(?:expired|invalid|revoked)|invalid.*token/i.test(message);
    if (isAuthenticationError) {
      console.warn('[PATA INCOME EXPENSE SUMMARY] Accès non authentifié ou session invalide.');
      return errorResponse('Session invalide ou expirée. Reconnecte-toi.', 401);
    }
    console.error('[PATA INCOME EXPENSE SUMMARY]', message);
    return errorResponse(message, 502);
  }
}

async function handleCreateIncome(request) {
  try {
    const { uid } = await authenticate(request);
    const body = await request.json();
    const projectId = String(body.projectId || '').trim().slice(0, 150);
    const amount = Math.round(Number(body.amount));
    const flowType = String(body.flowType || (body.repaymentDebtId ? 'repayment_received' : 'normal')).trim();
    if (!['normal', 'debt_borrowed', 'repayment_received'].includes(flowType)) return errorResponse('Type de mouvement financier invalide.', 400);
    const counterpartyType = body.counterpartyType === 'bank' ? 'bank' : 'person';
    const bankName = flowType === 'debt_borrowed' && counterpartyType === 'bank' ? String(body.bankName || '').trim().slice(0, 100) : '';
    const person = flowType === 'debt_borrowed' && counterpartyType === 'bank' ? bankName : String(body.person || '').trim().slice(0, 100);
    const phone = String(body.phone || '').trim().slice(0, 30);
    const dueDate = String(body.dueDate || '').trim();
    const repaymentDebtId = String(body.repaymentDebtId || '').trim().slice(0, 150);
    if (flowType === 'debt_borrowed' && typeof body.availableAsFunding !== 'boolean') {
      return errorResponse('Indique si tu as reçu de l’argent ou des biens/services à crédit.', 400);
    }
    const availableAsFunding = flowType === 'debt_borrowed' && body.availableAsFunding === true;
    const source = String(body.source || (flowType === 'debt_borrowed' ? person : 'Revenu')).trim().slice(0, 100);
    const categoryId = String(body.categoryId || (flowType === 'debt_borrowed' ? 'debt_borrowed' : flowType === 'repayment_received' ? 'debt_repayment_received' : 'salary')).trim().slice(0, 80);
    const today = getDoualaToday();
    const date = String(body.date || today);
    const month = String(body.month || date.slice(0, 7));
    const note = String(body.note || '').trim().slice(0, 250);
    const optionalMetadata = readOptionalIncomeMetadata(body);
    if (!Number.isSafeInteger(amount) || amount <= 0) return errorResponse('Indique un montant de revenu valide.', 400);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^\d{4}-\d{2}$/.test(month) || month !== date.slice(0, 7)) return errorResponse('La date du revenu est invalide.', 400);
    if (flowType === 'debt_borrowed' && (!person || !/^\d{4}-\d{2}-\d{2}$/.test(dueDate))) return errorResponse(counterpartyType === 'bank' ? 'Choisis une banque ou saisis son nom, puis indique la date d’échéance.' : 'Indique le nom de la personne et la date d’échéance de la dette.', 400);
    if (flowType === 'repayment_received' && (!repaymentDebtId || projectId)) return errorResponse('Choisis la créance à rembourser.', 400);
    if (flowType !== 'repayment_received' && repaymentDebtId) return errorResponse('Remboursement associé invalide.', 400);
    if (projectId.includes('/') || repaymentDebtId.includes('/')) return errorResponse('Identifiant invalide.', 400);

    const userRef = adminDb.collection('users').doc(uid);
    const smsImportId = /^sms_[a-f0-9]{64}$/.test(String(body.smsImportId || '')) ? String(body.smsImportId) : null;
    const quickCaptureId = /^[a-zA-Z0-9_-]{8,100}$/.test(String(body.quickCaptureId || ''))
      ? String(body.quickCaptureId) : null;
    const incomeCollection = userRef.collection('incomes');
    // Une clé Quick Capture stable protège aussi les appels répétés à la suite d'une coupure réseau.
    const incomeRef = smsImportId
      ? incomeCollection.doc(smsImportId)
      : quickCaptureId ? incomeCollection.doc('quick_' + quickCaptureId.replace(/[^a-zA-Z0-9_-]/g, '_'))
        : incomeCollection.doc();
    const newDebtRef = flowType === 'debt_borrowed' ? userRef.collection('debts').doc() : null;
    const repaymentDebtRef = flowType === 'repayment_received' ? userRef.collection('debts').doc(repaymentDebtId) : null;
    const builtInCategories = new Set(['salary', 'business', 'sales', 'commission', 'rental', 'pension', 'gift', 'debt_repayment_received', 'debt_borrowed', 'other_income']);
    if (flowType === 'normal' && ['debt_repayment_received', 'debt_borrowed'].includes(categoryId)) return errorResponse('Utilise le type de mouvement correspondant pour enregistrer une dette ou un remboursement.', 400);
    if (flowType === 'debt_borrowed' && categoryId !== 'debt_borrowed') return errorResponse('Catégorie de dette contractée invalide.', 400);
    if (flowType === 'repayment_received' && categoryId !== 'debt_repayment_received') return errorResponse('Catégorie de remboursement reçu invalide.', 400);
    if (flowType === 'normal' && !builtInCategories.has(categoryId)) {
      const customCategory = await userRef.collection('categories').doc(categoryId).get();
      if (!customCategory.exists || customCategory.data()?.type !== 'income') return errorResponse('Catégorie de revenu introuvable.', 400);
    }

    const result = await adminDb.runTransaction(async (transaction) => {
      const reads = [transaction.get(userRef), transaction.get(incomeRef)];
      if (newDebtRef) reads.push(transaction.get(userRef.collection('debts').where('status', 'in', ['active', 'partial', 'late'])));
      if (repaymentDebtRef) reads.push(transaction.get(repaymentDebtRef));
      const snapshots = await Promise.all(reads);
      const userSnap = snapshots[0];
      const existingIncomeSnap = snapshots[1];
      const activeDebtsSnap = newDebtRef ? snapshots[2] : null;
      const repaymentDebtSnap = repaymentDebtRef ? snapshots[newDebtRef ? 3 : 2] : null;
      if (!userSnap.exists) throw new Error('Profil utilisateur introuvable.');
      if (existingIncomeSnap?.exists) {
        const existingIncome = existingIncomeSnap.data() || {};
        const sameSmsImport = Boolean(smsImportId && existingIncome.smsImportId === smsImportId);
        const sameQuickCapture = Boolean(quickCaptureId && existingIncome.quickCaptureId === quickCaptureId);
        if (!sameSmsImport && !sameQuickCapture) throw new Error('Identifiant de saisie déjà utilisé.');
        return {
          id: incomeRef.id,
          duplicate: true,
          debtId: existingIncome.debtId || null,
          repaymentDebtId: existingIncome.repaymentDebtId || null,
          repaymentCompleted: existingIncome.repaymentCompleted === true,
          source: existingIncome.source || source,
        };
      }
      const userData = userSnap.data();
      const premiumAccount = isPremiumAccount(userData);
      const activeDebtCount = Number.isSafeInteger(Number(userData.activeDebtCount)) && userData.activeDebtCount !== null
        ? Number(userData.activeDebtCount) : (activeDebtsSnap?.size || 0);
      if (newDebtRef && !premiumAccount && activeDebtCount >= 2) throw new Error('Le compte gratuit est limité à 2 dettes ou prêts actifs. Passe à Premium pour en suivre davantage.');
      let repaymentDebt = null;
      let repaymentCompleted = false;
      let repaymentRemaining = null;
      if (repaymentDebtRef) {
        if (!repaymentDebtSnap?.exists) throw new Error('Cette créance n’existe plus. Actualise la liste puis réessaie.');
        repaymentDebt = repaymentDebtSnap.data() || {};
        if (repaymentDebt.type !== 'owed_to_me' || !['active', 'partial', 'late'].includes(repaymentDebt.status)) throw new Error('Cette créance ne peut pas recevoir de remboursement.');
        if (amount > (Number(repaymentDebt.remaining) || 0)) throw new Error('Le remboursement dépasse le montant qui reste à recevoir.');
        repaymentRemaining = Math.max(0, (Number(repaymentDebt.remaining) || 0) - amount);
        repaymentCompleted = repaymentRemaining <= 0;
      }
      let projectName = '';
      if (projectId) {
        if (!isPremiumAccount(userData)) throw new Error('L’association d’un revenu à un projet est réservée à Pata Premium.');
        const projectSnap = await transaction.get(userRef.collection('projects').doc(projectId));
        if (!projectSnap.exists || projectSnap.data()?.status === 'archived') throw new Error('Le projet choisi est introuvable ou archivé.');
        projectName = String(projectSnap.data()?.name || '').slice(0, 100);
      }

      const neutralFlow = flowType === 'debt_borrowed' && availableAsFunding !== true;
      const currentMonth = getDoualaMonthKey();
      const stats = normalizeMonthlyStatsForMonth(userData.monthlyStats || {}, currentMonth);
      if (!neutralFlow && !isPremiumAccount(userData) && (Number(stats.incomes) || 0) >= PLAN_LIMITS.FREE.incomes) {
        throw new Error(`Tu as atteint les ${PLAN_LIMITS.FREE.incomes} revenus autorisés ce mois-ci avec le compte gratuit. Passe à Premium pour en ajouter davantage.`);
      }
      const finalSource = flowType === 'debt_borrowed' ? person : flowType === 'repayment_received' ? `Remboursement reçu · ${repaymentDebt.person || 'Créance'}` : source;
      transaction.create(incomeRef, {
        amount, source: finalSource || 'Revenu', categoryId, month, date, note,
        flowType, neutralFlow,
        ...(flowType === 'debt_borrowed' ? { person, counterpartyType, ...(bankName ? { bankName } : {}), phone: phone || null, dueDate, availableAsFunding, debtId: newDebtRef.id } : {}),
        ...(flowType === 'repayment_received' ? {
          repaymentDebtId, repaymentCompleted, remaining: repaymentRemaining,
        } : {}),
        ...(projectId ? { projectId, projectName } : {}),
        ...(smsImportId ? {
          smsImportId,
          ...(body.smsPrincipalAmount != null ? { smsPrincipalAmount: Math.max(0, Math.round(Number(body.smsPrincipalAmount) || 0)) } : {}),
          ...(body.smsFeeAmount != null ? { smsFeeAmount: Math.max(0, Math.round(Number(body.smsFeeAmount) || 0)) } : {}),
        } : {}),
        ...(quickCaptureId ? { quickCaptureId } : {}),
        ...optionalMetadata,
        createdAt: FieldValue.serverTimestamp(),
      });

      if (newDebtRef) {
        transaction.create(newDebtRef, {
          type: 'i_owe', person, counterpartyType, ...(bankName ? { bankName } : {}), phone: phone || null, amount, remaining: amount,
          availableAsFunding,
          createdAt: FieldValue.serverTimestamp(), dueDate, status: dueDate < today ? 'late' : 'active',
          note, transactionId: incomeRef.id,
        });
      } else if (repaymentDebtRef) {
        const status = repaymentRemaining <= 0 ? 'paid' : repaymentDebt.dueDate && repaymentDebt.dueDate < today ? 'late' : 'partial';
        const repaymentRef = repaymentDebtRef.collection('repayments').doc();
        transaction.create(repaymentRef, { date, amount, transactionId: incomeRef.id, source: smsImportId ? 'sms' : 'manual' });
        transaction.update(repaymentDebtRef, { remaining: repaymentRemaining, status, updatedAt: FieldValue.serverTimestamp() });
      }

      if (newDebtRef) {
        const profilePatch = { activeDebtCount: activeDebtCount + 1 };
        if (!neutralFlow) {
          stats.incomes = (Number(stats.incomes) || 0) + 1;
          stats.lastResetMonth = currentMonth;
          profilePatch.monthlyStats = stats;
          profilePatch.lifetimeIncomeAmount = FieldValue.increment(amount);
          profilePatch.lifetimeIncomeCount = FieldValue.increment(1);
        }
        transaction.update(userRef, profilePatch);
      } else if (!neutralFlow) {
        stats.incomes = (Number(stats.incomes) || 0) + 1;
        stats.lastResetMonth = currentMonth;
        transaction.update(userRef, {
          monthlyStats: stats,
          lifetimeIncomeAmount: FieldValue.increment(amount),
          lifetimeIncomeCount: FieldValue.increment(1),
          ...(repaymentCompleted ? { activeDebtCount: FieldValue.increment(-1) } : {}),
        });
      }
      return {
        id: incomeRef.id,
        ...(newDebtRef ? { debtId: newDebtRef.id } : {}),
        ...(repaymentDebtRef ? {
          repaymentDebtId,
          repaymentCompleted,
          remaining: Math.max(0, (Number(repaymentDebt?.remaining) || 0) - amount),
        } : {}),
        ...(newDebtRef ? { debtId: newDebtRef.id } : {}),
        source: finalSource || 'Revenu',
        ...(!neutralFlow ? { current: stats.incomes, limit: PLAN_LIMITS.FREE.incomes } : {}),
        ...(projectId ? { projectId, projectName } : {}),
      };
    });
    let linkedDebt = null;
    if (flowType === 'debt_borrowed' && result.debtId && body.counterpartyUid) {
      try { linkedDebt = await createLinkedDebtRequest(request, uid, result.debtId, body.counterpartyUid, 'borrowed'); }
      catch (linkError) { console.warn('[PATA BORROWED DEBT LINK]', linkError.message || linkError); linkedDebt = { status: 'unavailable' }; }
    }
    if (!result.duplicate && flowType === 'normal') {
      try {
        const [debtsSnapshot, billsSnapshot, goalsSnapshot] = await Promise.all([
          userRef.collection('debts').where('status', 'in', ['active', 'partial', 'late']).get(),
          userRef.collection('bills').get(),
          userRef.collection('goals').get(),
        ]);
        const reminder = buildIncomePriorityReminder({
          amount,
          today: getDoualaToday(),
          debts: debtsSnapshot.docs.map((doc) => doc.data() || {}),
          bills: billsSnapshot.docs.map((doc) => doc.data() || {}),
          goals: goalsSnapshot.docs.map((doc) => doc.data() || {}),
        });
        if (reminder) {
          const reminderDate = getDoualaToday();
          const notificationRef = userRef.collection('notifications').doc('income-priority-' + reminderDate);
          const shouldCreate = await adminDb.runTransaction(async (transaction) => {
            const existing = await transaction.get(notificationRef);
            if (existing.exists) return false;
            transaction.create(notificationRef, {
              ...reminder,
              date: reminderDate,
              read: false,
              readAt: null,
              delivered: 0,
              incomeId: result.id,
              createdAt: FieldValue.serverTimestamp(),
            });
            return true;
          });
          if (shouldCreate) {
            const profileSnapshot = await userRef.get().catch(() => null);
            const notificationProfile = profileSnapshot?.exists ? profileSnapshot.data() || {} : {};
            const pushResult = await sendPataPushToUser(userRef, {
              title: reminder.title,
              body: reminder.body,
              url: reminder.target,
              tag: 'pata-income-priority-' + reminderDate,
              source: reminder.source,
            }, getPataAppUrl(request), notificationProfile).catch((pushError) => {
              console.warn('[PATA INCOME PRIORITY PUSH]', uid, pushError.message || pushError);
              return { fcmSent: 0, webPushSent: 0, attempted: 0 };
            });
            const pushSent = pushResult.fcmSent + pushResult.webPushSent;
            let emailSent = false;
            const recipientEmail = String(notificationProfile.email || '').trim();
            if (pushSent === 0 && notificationProfile.emailRemindersEnabled !== false && recipientEmail.includes('@')) {
              emailSent = await sendRetentionEmailFallback({
                userData: notificationProfile,
                title: reminder.title,
                body: reminder.body,
                target: reminder.target,
                category: 'Priorités après réception d’un revenu',
                idempotencyKey: 'pata-income-priority-' + uid + '-' + result.id,
              });
            }
            await notificationRef.update({ delivered: pushSent, emailSent }).catch(() => {});
          }
        }
      } catch (priorityError) {
        console.warn('[PATA INCOME PRIORITIES]', priorityError.message || priorityError);
      }
    }
    const budgetRecommendation = !result.duplicate && flowType === 'normal'
      ? buildIncomeBudgetRecommendation({
        incomeId: result.id,
        amount,
        source: result.source || source,
        categoryId,
        date,
        flowType,
      })
      : null;
    return NextResponse.json({
      success: true,
      ...result,
      ...(linkedDebt ? { linkedDebt } : {}),
      ...(budgetRecommendation ? { budgetRecommendation } : {}),
    });
  } catch (error) {
    const message = error.message || 'Impossible d’enregistrer ce revenu.';
    const status = /atteint|introuvable|invalide|obligatoire|limit|dépasse|depasse|créance|creance|remboursement/i.test(message) ? 400 : 500;
    return errorResponse(message, status);
  }
}

async function handleDeleteIncome(request) {
  try {
    const { uid } = await authenticate(request);
    const body = await request.json();
    const result = await deleteIncomeForUser(uid, body.incomeId || body.id);
    return NextResponse.json(result);
  } catch (error) {
    const message = error.message || 'Impossible de supprimer ce revenu.';
    const status = /introuvable|manquant/i.test(message) ? 404 : 400;
    return errorResponse(message, status);
  }
}

async function handleUpdateIncome(request) {
  try {
    const { uid } = await authenticate(request);
    const body = await request.json();
    const incomeId = String(body.incomeId || body.id || '').trim().slice(0, 150);
    if (!incomeId || incomeId.includes('/')) return errorResponse('Identifiant de revenu invalide.', 400);

    const userRef = adminDb.collection('users').doc(uid);
    const incomeRef = userRef.collection('incomes').doc(incomeId);
    const initialSnapshot = await incomeRef.get();
    if (!initialSnapshot.exists) return errorResponse('Revenu introuvable.', 400);
    const initialIncome = initialSnapshot.data() || {};
    if (initialIncome.debtArchived === true) return errorResponse('Cette dette est soldée et archivée. Son écriture financière est conservée dans l’historique et ne peut plus être modifiée.', 409);
    if (initialIncome.cashPocket || initialIncome.flowType === 'cash_withdrawal' || initialIncome.flowType === 'repayment_received' || initialIncome.repaymentDebtId) {
      return errorResponse('Ce mouvement est protégé car il est lié à un transfert ou à un remboursement de dette.', 409);
    }

    const requestedFlowType = String(body.flowType === undefined
      ? (initialIncome.flowType === 'debt_borrowed' ? 'debt_borrowed' : 'normal')
      : body.flowType).trim();
    if (!['normal', 'debt_borrowed'].includes(requestedFlowType)) {
      return errorResponse('Choisis un revenu normal ou une dette contractée.', 400);
    }

    const currentAmount = Math.round(Number(initialIncome.amount) || 0);
    const expensesForIncome = userRef.collection('expenses').where('incomeSourceId', '==', incomeId);
    const spentSnapshot = await expensesForIncome.aggregate({ total: AggregateField.sum('amount'), count: AggregateField.count() }).get();
    const alreadySpent = Number(spentSnapshot.data()?.count) > 0;
    const amount = body.amount === undefined ? currentAmount : Math.round(Number(body.amount));
    if (!Number.isSafeInteger(amount) || amount <= 0) return errorResponse('Indique un montant valide.', 400);
    if (alreadySpent && amount !== currentAmount) {
      return errorResponse('Cette source a déjà financé une dépense. Son montant initial ne peut plus être modifié, même si la dépense a ensuite été annulée ou remboursée. Tu peux modifier sa nature et les autres informations.', 409);
    }

    const date = String(body.date === undefined ? initialIncome.date || '' : body.date || '');
    const month = String(body.month === undefined ? initialIncome.month || date.slice(0, 7) : body.month || date.slice(0, 7));
    const note = String(body.note === undefined ? initialIncome.note || '' : body.note || '').trim().slice(0, 250);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^\d{4}-\d{2}$/.test(month) || month !== date.slice(0, 7)) {
      return errorResponse('La date de l’opération est invalide.', 400);
    }

    const counterpartyType = body.counterpartyType === 'bank' ? 'bank' : 'person';
    const bankName = requestedFlowType === 'debt_borrowed' && counterpartyType === 'bank'
      ? String(body.bankName || body.person || '').trim().slice(0, 100) : '';
    const person = requestedFlowType === 'debt_borrowed'
      ? (counterpartyType === 'bank' ? bankName : String(body.person || '').trim().slice(0, 100)) : '';
    const dueDate = requestedFlowType === 'debt_borrowed'
      ? String(body.dueDate === undefined ? initialIncome.dueDate || '' : body.dueDate || '').trim() : '';
    const hasFundingChoice = Object.prototype.hasOwnProperty.call(body, 'availableAsFunding');
    if (requestedFlowType === 'debt_borrowed' && hasFundingChoice && typeof body.availableAsFunding !== 'boolean') {
      return errorResponse('Choisis si tu as reçu de l’argent ou des biens/services à crédit.', 400);
    }
    if (requestedFlowType === 'debt_borrowed' && initialIncome.flowType !== 'debt_borrowed' && !hasFundingChoice) {
      return errorResponse('Indique si tu as reçu de l’argent ou des biens/services à crédit.', 400);
    }
    const availableAsFunding = requestedFlowType === 'debt_borrowed'
      && (hasFundingChoice ? body.availableAsFunding === true : initialIncome.availableAsFunding === true);
    const source = requestedFlowType === 'debt_borrowed'
      ? person
      : String(body.source === undefined ? initialIncome.source || '' : body.source || '').trim().slice(0, 100);
    const categoryId = requestedFlowType === 'debt_borrowed'
      ? 'debt_borrowed'
      : String(body.categoryId === undefined ? initialIncome.categoryId || 'other_income' : body.categoryId || 'other_income').trim().slice(0, 80);

    if (requestedFlowType === 'debt_borrowed' && (!person || !/^\d{4}-\d{2}-\d{2}$/.test(dueDate))) {
      return errorResponse(counterpartyType === 'bank'
        ? 'Choisis une banque ou saisis son nom, puis indique la date prévue de remboursement.'
        : 'Indique la personne ou le commerce, puis la date prévue de remboursement.', 400);
    }
    if (requestedFlowType === 'normal' && !source) return errorResponse('Indique le nom ou la source de ce revenu.', 400);
    const allowedCategories = new Set(['salary', 'business', 'sales', 'commission', 'rental', 'pension', 'gift', 'debt_repayment_received', 'other_income']);
    if (requestedFlowType === 'normal') {
      if (['debt_repayment_received', 'debt_borrowed'].includes(categoryId)) return errorResponse('Choisis une catégorie de revenu ordinaire.', 400);
      if (!allowedCategories.has(categoryId)) {
        const custom = await userRef.collection('categories').doc(categoryId).get();
        if (!custom.exists || custom.data()?.type !== 'income') return errorResponse('Catégorie de revenu invalide.', 400);
      }
    }

    const projectId = String(body.projectId === undefined ? initialIncome.projectId || '' : body.projectId || '').trim().slice(0, 150);
    if (projectId.includes('/')) return errorResponse('Identifiant de projet invalide.', 400);
    const metadata = readOptionalIncomeMetadata(body, initialIncome);
    const newDebtRef = requestedFlowType === 'debt_borrowed' && !initialIncome.debtId
      ? userRef.collection('debts').doc() : null;
    const existingDebtRef = initialIncome.debtId
      ? userRef.collection('debts').doc(String(initialIncome.debtId)) : null;

    const result = await adminDb.runTransaction(async (transaction) => {
      const reads = [transaction.get(userRef), transaction.get(incomeRef)];
      if (existingDebtRef) reads.push(transaction.get(existingDebtRef));
      if (newDebtRef) reads.push(transaction.get(userRef.collection('debts').where('status', 'in', ['active', 'partial', 'late'])));
      const snapshots = await Promise.all(reads);
      const userSnap = snapshots[0];
      const incomeSnap = snapshots[1];
      const debtSnap = existingDebtRef ? snapshots[2] : null;
      const activeDebtsSnap = newDebtRef ? snapshots[2] : null;
      if (!userSnap.exists || !incomeSnap.exists) throw new Error('Revenu introuvable.');
      const previous = incomeSnap.data() || {};
      const wasBorrowed = previous.flowType === 'debt_borrowed' && Boolean(previous.debtId);
      if (previous.repaymentDebtId || previous.flowType === 'repayment_received' || previous.cashPocket) {
        throw new Error('Ce mouvement est lié à un remboursement ou à un transfert protégé.');
      }
      const userData = userSnap.data() || {};
      const currentMonth = getDoualaMonthKey();
      const stats = normalizeMonthlyStatsForMonth(userData.monthlyStats || {}, currentMonth);
      const previousMonth = String(previous.month || previous.date || '').slice(0, 7);
      const nextMonth = month.slice(0, 7);
      const previousCountedInStats = previous.neutralFlow !== true;
      const nextNeutralFlow = requestedFlowType === 'debt_borrowed' && availableAsFunding !== true;
      const nextCountedInStats = !nextNeutralFlow;
      const monthlyIncomeDelta = (nextMonth === currentMonth && nextCountedInStats ? 1 : 0)
        - (previousMonth === currentMonth && previousCountedInStats ? 1 : 0);
      const lifetimeIncomeAmountDelta = (nextCountedInStats ? amount : 0)
        - (previousCountedInStats ? currentAmount : 0);
      const lifetimeIncomeCountDelta = Number(nextCountedInStats) - Number(previousCountedInStats);
      let validatedProjectName = String(previous.projectName || '').slice(0, 100);

      const previousProjectId = String(previous.projectId || '');
      if (projectId && projectId !== previousProjectId) {
        if (!isPremiumAccount(userData)) throw new Error('L’association à un nouveau projet est réservée à Pata Premium.');
        const projectSnap = await transaction.get(userRef.collection('projects').doc(projectId));
        if (!projectSnap.exists || projectSnap.data()?.status === 'archived') throw new Error('Le projet choisi est introuvable ou archivé.');
        validatedProjectName = String(projectSnap.data()?.name || '').slice(0, 100);
      }

      if (requestedFlowType === 'debt_borrowed') {
        if (newDebtRef && !isPremiumAccount(userData) && (activeDebtsSnap?.size || 0) >= 2) {
          throw new Error('Le compte gratuit est limité à 2 dettes ou prêts actifs. Passe à Premium pour en suivre davantage.');
        }
        const previousDebt = debtSnap?.exists ? debtSnap.data() || {} : null;
        if (existingDebtRef && !previousDebt) throw new Error('Le dossier de dette associé est introuvable.');
        const alreadyRepaid = previousDebt
          ? Math.max(0, (Number(previousDebt.amount) || 0) - (Number(previousDebt.remaining) || 0))
          : 0;
        if (amount < alreadyRepaid) throw new Error('Le montant ne peut pas être inférieur à ce que tu as déjà remboursé.');
        const remaining = Math.max(0, amount - alreadyRepaid);
        const dueStatus = remaining <= 0 ? 'paid' : dueDate < getDoualaToday() ? 'late'
          : alreadyRepaid > 0 ? 'partial' : 'active';
        const phone = String(body.phone === undefined ? previousDebt?.phone || previous.phone || '' : body.phone || '').trim().slice(0, 30);
        const debtData = {
          type: 'i_owe',
          person,
          counterpartyType,
          bankName: bankName || '',
          phone: phone || null,
          amount,
          remaining,
          availableAsFunding,
          dueDate,
          status: dueStatus,
          note,
          projectId: projectId || '',
          projectName: projectId ? validatedProjectName : '',
          updatedAt: FieldValue.serverTimestamp(),
        };
        if (newDebtRef) {
          transaction.create(newDebtRef, { ...debtData, createdAt: FieldValue.serverTimestamp(), transactionId: incomeId });
          transaction.update(userRef, { activeDebtCount: (Number(userData.activeDebtCount) || activeDebtsSnap?.size || 0) + 1 });
        } else {
          transaction.update(existingDebtRef, debtData);
        }
        transaction.update(incomeRef, {
          amount,
          source: person,
          categoryId: 'debt_borrowed',
          flowType: 'debt_borrowed',
          neutralFlow: nextNeutralFlow,
          availableAsFunding,
          person,
          counterpartyType,
          bankName: bankName || '',
          phone: phone || null,
          dueDate,
          debtId: newDebtRef ? newDebtRef.id : previous.debtId,
          projectId: projectId || '',
          projectName: projectId ? validatedProjectName : '',
          date, month, note, ...metadata,
          updatedAt: FieldValue.serverTimestamp(),
        });
        if (monthlyIncomeDelta !== 0 || lifetimeIncomeAmountDelta !== 0 || lifetimeIncomeCountDelta !== 0) {
          transaction.update(userRef, {
            ...(monthlyIncomeDelta !== 0 ? {
              monthlyStats: { ...stats, incomes: Math.max(0, (Number(stats.incomes) || 0) + monthlyIncomeDelta), lastResetMonth: currentMonth },
            } : {}),
            ...(lifetimeIncomeAmountDelta !== 0 ? { lifetimeIncomeAmount: FieldValue.increment(lifetimeIncomeAmountDelta) } : {}),
            ...(lifetimeIncomeCountDelta !== 0 ? { lifetimeIncomeCount: FieldValue.increment(lifetimeIncomeCountDelta) } : {}),
          });
        }
        return { flowType: 'debt_borrowed', debtId: newDebtRef ? newDebtRef.id : previous.debtId, availableAsFunding };
      }

      if (wasBorrowed) {
        const debtLink = debtSnap?.exists ? debtSnap.data() || {} : {};
        if (debtLink.linkStatus === 'accepted' || (debtLink.counterpartyUid && debtLink.linkStatus === 'pending')) {
          throw new Error('Cette dette est liée à un autre compte Pata. Délie-la ou contacte le support avant de changer sa nature.');
        }
        if (!debtSnap?.exists) throw new Error('Le dossier de dette associé est introuvable.');
        const repaymentSnap = await transaction.get(existingDebtRef.collection('repayments').limit(1));
        const debt = debtSnap.data() || {};
        const repaid = Math.max(0, (Number(debt.amount) || 0) - (Number(debt.remaining) || 0));
        if (repaid > 0 || !repaymentSnap.empty) throw new Error('Cette dette a déjà reçu un remboursement. Son suivi doit rester dans Dettes & prêts.');
        const debtWasActive = ['active', 'partial', 'late'].includes(String(debt.status || ''));
        transaction.update(existingDebtRef, {
          status: 'cancelled',
          remaining: 0,
          convertedToIncome: true,
          convertedAt: FieldValue.serverTimestamp(),
          updatedAt: FieldValue.serverTimestamp(),
        });
        if (debtWasActive) transaction.update(userRef, {
          activeDebtCount: FieldValue.increment(-1),
        });
      }

      transaction.update(incomeRef, {
        amount, source, categoryId, date, month, note,
        flowType: 'normal',
        neutralFlow: false,
        availableAsFunding: FieldValue.delete(),
        debtId: FieldValue.delete(),
        person: FieldValue.delete(),
        counterpartyType: FieldValue.delete(),
        bankName: FieldValue.delete(),
        dueDate: FieldValue.delete(),
        projectId: projectId || '',
        projectName: projectId ? validatedProjectName : '',
        ...metadata,
        updatedAt: FieldValue.serverTimestamp(),
      });
      if (monthlyIncomeDelta !== 0 || lifetimeIncomeAmountDelta !== 0 || lifetimeIncomeCountDelta !== 0) {
        transaction.update(userRef, {
          ...(monthlyIncomeDelta !== 0 ? {
            monthlyStats: { ...stats, incomes: Math.max(0, (Number(stats.incomes) || 0) + monthlyIncomeDelta), lastResetMonth: currentMonth },
          } : {}),
          ...(lifetimeIncomeAmountDelta !== 0 ? { lifetimeIncomeAmount: FieldValue.increment(lifetimeIncomeAmountDelta) } : {}),
          ...(lifetimeIncomeCountDelta !== 0 ? { lifetimeIncomeCount: FieldValue.increment(lifetimeIncomeCountDelta) } : {}),
        });
      }
      return { flowType: 'normal' };
    });
    return NextResponse.json({ success: true, id: incomeId, ...result });
  } catch (error) {
    const message = error.message || 'Impossible de modifier ce revenu.';
    const status = /introuvable|invalide|source|projet|emprunt|dette|rembours|atteint|liaison|compte gratuit/i.test(message) ? 400 : 500;
    return errorResponse(message, status);
  }
}

async function handleIncomePin(request) {
  try {
    const { uid } = await authenticate(request);
    const body = await request.json();
    const id = String(body.incomeId || '').trim().slice(0, 150);
    if (!id || id.includes('/')) return errorResponse('Identifiant de revenu invalide.', 400);
    const ref = adminDb.collection('users').doc(uid).collection('incomes').doc(id);
    if (!(await ref.get()).exists) return errorResponse('Revenu introuvable.', 404);
    const isPinned = body.pinned === true;
    await ref.set({ isPinned, updatedAt: FieldValue.serverTimestamp() }, { merge: true });
    return NextResponse.json({ success: true, isPinned });
  } catch (error) {
    return errorResponse(error.message || 'Impossible de modifier cet épinglage.', 400);
  }
}

async function handleBudgetPin(request) {
  try {
    const { uid } = await authenticate(request);
    const body = await request.json();
    const id = String(body.budgetId || '').trim().slice(0, 150);
    if (!id || id.includes('/')) return errorResponse('Identifiant de budget invalide.', 400);
    const ref = adminDb.collection('users').doc(uid).collection('budgets').doc(id);
    if (!(await ref.get()).exists) return errorResponse('Budget introuvable.', 404);
    const isPinned = body.pinned === true;
    await ref.set({ isPinned, updatedAt: FieldValue.serverTimestamp() }, { merge: true });
    return NextResponse.json({ success: true, isPinned });
  } catch (error) {
    return errorResponse(error.message || 'Impossible de modifier cet épinglage.', 400);
  }
}

async function handleUpsertBudgets(request) {
  try {
    const { uid } = await authenticate(request);
    const body = await request.json();
    const month = String(body.month || '');
    const incomeSourceId = String(body.incomeSourceId || '').trim().slice(0, 150);
    const replaceExisting = body.replaceExisting === true;
    const rawItems = Array.isArray(body.items) ? body.items : [];
    if (!/^\d{4}-\d{2}$/.test(month) || !incomeSourceId || incomeSourceId === 'all' || incomeSourceId.includes('/')) {
      return errorResponse('Choisis une source de revenus disponible et une période valide.', 400);
    }
    if ((!rawItems.length && !replaceExisting) || rawItems.length > 30) return errorResponse('Un budget doit contenir entre 1 et 30 catégories. Pour supprimer toutes les enveloppes, confirme le remplacement complet.', 400);

    const items = rawItems.map((item) => ({
      categoryId: String(item?.categoryId || '').trim().slice(0, 100),
      amount: Math.round(Number(item?.amount)),
      value: Number(item?.value ?? item?.amount),
      calculationType: item?.calculationType === 'percentage' ? 'percentage' : 'amount',
      frequency: ['daily', 'weekly', 'monthly'].includes(String(item?.frequency || 'monthly'))
        ? String(item?.frequency || 'monthly') : '',
    }));
    if (items.some((item) => !item.categoryId || item.categoryId.includes('/')
      || !Number.isSafeInteger(item.amount) || item.amount < 0 || item.amount > 1_000_000_000
      || !Number.isFinite(item.value) || item.value < 0
      || (item.calculationType === 'percentage' ? item.value > 100 : item.value > 1_000_000_000)
      || !item.frequency)) {
      return errorResponse('Vérifie les catégories, les montants, les pourcentages et les fréquences de chaque enveloppe.', 400);
    }
    if (new Set(items.map((item) => item.categoryId)).size !== items.length) {
      return errorResponse('Une catégorie ne peut apparaître qu’une seule fois dans ce budget.', 400);
    }

    const userRef = adminDb.collection('users').doc(uid);
    const incomeRef = userRef.collection('incomes').doc(incomeSourceId);
    const budgetCollection = userRef.collection('budgets');
    const result = await adminDb.runTransaction(async (transaction) => {
      const [userSnap, incomeSnap, existingSnap] = await Promise.all([
        transaction.get(userRef),
        transaction.get(incomeRef),
        transaction.get(budgetCollection.where('month', '==', month).where('incomeSourceId', '==', incomeSourceId)),
      ]);
      if (!userSnap.exists) throw new Error('Profil utilisateur introuvable.');
      if (!incomeSnap.exists) throw new Error('Cette source de revenus n’existe plus.');
      const income = incomeSnap.data() || {};
      const isBorrowedCash = (income.flowType === 'debt_borrowed' || income.categoryId === 'debt_borrowed')
        && income.availableAsFunding === true;
      if (income.month !== month || (income.neutralFlow === true && !isBorrowedCash) || income.cashPocket
        || (income.flowType === 'debt_borrowed' && !isBorrowedCash)
        || income.flowType === 'repayment_received' || income.categoryId === 'debt_repayment_received') {
        throw new Error('Cette source ne peut pas financer un budget pour cette période.');
      }

      const existingByCategory = new Map();
      existingSnap.docs.forEach((document) => {
        const categoryId = String(document.data()?.categoryId || '');
        if (!existingByCategory.has(categoryId)) existingByCategory.set(categoryId, document);
      });
      const seen = new Set(items.map((item) => item.categoryId));
      const createdCount = items.filter((item) => item.amount > 0 && !existingByCategory.has(item.categoryId)).length;
      const updatedCount = items.filter((item) => item.amount > 0 && existingByCategory.has(item.categoryId)).length;
      const explicitDeleteCount = items.filter((item) => item.amount === 0 && existingByCategory.has(item.categoryId)).length;
      const omittedDeleteCount = replaceExisting
        ? [...existingByCategory.keys()].filter((categoryId) => !seen.has(categoryId)).length
        : 0;
      const deletedCount = explicitDeleteCount + omittedDeleteCount;

      const userData = userSnap.data();
      const currentMonth = getDoualaMonthKey();
      const stats = normalizeMonthlyStatsForMonth(userData.monthlyStats || {}, currentMonth);
      if (createdCount > 0) {
        const current = Number(stats.budgets) || 0;
        if (!isPremiumAccount(userData) && current >= PLAN_LIMITS.FREE.budgets) {
          throw new Error(`Tu as atteint les ${PLAN_LIMITS.FREE.budgets} budgets autorisés ce mois-ci avec le compte gratuit. Passe à Premium pour continuer.`);
        }
        // Toute une répartition (création ou édition) compte comme une seule création.
        stats.budgets = current + 1;
        stats.lastResetMonth = currentMonth;
      }

      items.forEach((item) => {
        const existing = existingByCategory.get(item.categoryId);
        if (item.amount === 0) {
          if (existing) transaction.delete(existing.ref);
          return;
        }
        const data = {
          amount: item.amount,
          value: item.value,
          calculationType: item.calculationType,
          frequency: item.frequency,
          updatedAt: FieldValue.serverTimestamp(),
        };
        if (existing) {
          // Les anciennes enveloppes n'avaient pas de point de départ précis.
          // Au premier nouvel enregistrement, on démarre leur suivi maintenant
          // pour ne pas réimporter les dépenses déjà faites avant le budget.
          const existingData = existing.data() || {};
          const trackingBoundary = existingData.trackingStartAt
            ? {}
            : {
              trackingStartDate: getDoualaDateKey(),
              trackingStartAt: FieldValue.serverTimestamp(),
            };
          transaction.update(existing.ref, { ...data, ...trackingBoundary });
        } else {
          transaction.create(budgetCollection.doc(), {
            categoryId: item.categoryId,
            month,
            incomeSourceId,
            trackingStartDate: getDoualaDateKey(),
            trackingStartAt: FieldValue.serverTimestamp(),
            createdAt: FieldValue.serverTimestamp(),
            ...data,
          });
        }
      });
      if (replaceExisting) {
        existingByCategory.forEach((document, categoryId) => {
          if (!seen.has(categoryId)) transaction.delete(document.ref);
        });
      }
      if (createdCount > 0) transaction.update(userRef, { monthlyStats: stats });
      return {
        createdCount,
        updatedCount,
        deletedCount,
        totalCategories: items.length,
        quotaCounted: createdCount > 0 ? stats.budgets : Number(stats.budgets) || 0,
      };
    });
    return NextResponse.json({ success: true, ...result });
  } catch (error) {
    return errorResponse(error.message || 'Impossible d’enregistrer ce budget.', /atteint|introuvable|invalide|ne peut pas financer/i.test(error.message || '') ? 403 : 500);
  }
}
async function handleUpsertBudget(request) {
  try {
    const { uid } = await authenticate(request);
    const body = await request.json();
    const categoryId = String(body.categoryId || '').trim().slice(0, 100);
    const amount = Math.round(Number(body.amount));
    const value = Number(body.value ?? amount);
    const calculationType = body.calculationType === 'percentage' ? 'percentage' : 'amount';
    const frequency = ['daily', 'weekly', 'monthly'].includes(String(body.frequency || 'monthly'))
      ? String(body.frequency || 'monthly') : '';
    const month = String(body.month || '');
    const incomeSourceId = String(body.incomeSourceId || 'all').trim().slice(0, 150);
    if (!categoryId || !/^\d{4}-\d{2}$/.test(month) || !Number.isSafeInteger(amount) || amount <= 0
      || !Number.isFinite(value) || value <= 0
      || (calculationType === 'percentage' ? value > 100 : value > 1_000_000_000) || !frequency) {
      return errorResponse('Vérifie la catégorie, la période, le montant et les paramètres de l’enveloppe.', 400);
    }
    const userRef = adminDb.collection('users').doc(uid);
    const budgetQuery = userRef.collection('budgets').where('month', '==', month).where('categoryId', '==', categoryId).where('incomeSourceId', '==', incomeSourceId);
    const result = await adminDb.runTransaction(async (transaction) => {
      const [userSnap, existingSnap] = await Promise.all([transaction.get(userRef), transaction.get(budgetQuery)]);
      if (!userSnap.exists) throw new Error('Profil utilisateur introuvable.');
      const budgetData = { amount, value, calculationType, frequency, updatedAt: FieldValue.serverTimestamp() };
      if (!existingSnap.empty) {
        const existing = existingSnap.docs[0];
        const existingData = existing.data() || {};
        const trackingBoundary = existingData.trackingStartAt
          ? {}
          : {
            trackingStartDate: getDoualaDateKey(),
            trackingStartAt: FieldValue.serverTimestamp(),
          };
        transaction.update(existing.ref, { ...budgetData, ...trackingBoundary });
        return { id: existing.id, updated: true, trackingBoundaryInitialized: !existingData.trackingStartAt };
      }
      const userData = userSnap.data();
      const currentMonth = getDoualaMonthKey();
      const stats = normalizeMonthlyStatsForMonth(userData.monthlyStats || {}, currentMonth);
      const current = Number(stats.budgets) || 0;
      if (!isPremiumAccount(userData) && current >= PLAN_LIMITS.FREE.budgets) {
        throw new Error(`Tu as atteint les ${PLAN_LIMITS.FREE.budgets} budgets autorisés ce mois-ci avec le compte gratuit. Passe à Premium pour continuer.`);
      }
      stats.budgets = current + 1;
      stats.lastResetMonth = currentMonth;
      const budgetRef = userRef.collection('budgets').doc();
      transaction.create(budgetRef, { categoryId, month, incomeSourceId, trackingStartDate: getDoualaDateKey(),
            trackingStartAt: FieldValue.serverTimestamp(), createdAt: FieldValue.serverTimestamp(), ...budgetData });
      transaction.update(userRef, { monthlyStats: stats });
      return { id: budgetRef.id, created: true, current: stats.budgets, limit: PLAN_LIMITS.FREE.budgets };
    });
    return NextResponse.json({ success: true, ...result });
  } catch (error) {
    return errorResponse(error.message || 'Impossible d’enregistrer ce budget.', /atteint|introuvable|invalide/i.test(error.message || '') ? 403 : 500);
  }
}
function getFinancialTargetRange(periodType, periodKey) {
  if (periodType === 'day') {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(periodKey)) throw new Error('Date journalière invalide.');
    return { start: periodKey, end: periodKey, id: 'day_' + periodKey, label: 'la journée' };
  }
  if (periodType === 'week') {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(periodKey)) throw new Error('Date hebdomadaire invalide.');
    const [year, month, day] = periodKey.split('-').map(Number);
    const source = new Date(Date.UTC(year, month - 1, day));
    const offset = (source.getUTCDay() + 6) % 7;
    source.setUTCDate(source.getUTCDate() - offset);
    const start = source.toISOString().slice(0, 10);
    source.setUTCDate(source.getUTCDate() + 6);
    const end = source.toISOString().slice(0, 10);
    return { start, end, id: 'week_' + start, label: 'la semaine' };
  }
  if (periodType === 'month') {
    if (!/^\d{4}-\d{2}$/.test(periodKey)) throw new Error('Période mensuelle invalide.');
    const [year, month] = periodKey.split('-').map(Number);
    const lastDay = new Date(Date.UTC(year, month, 0)).toISOString().slice(0, 10);
    return { start: periodKey + '-01', end: lastDay, id: periodKey, label: 'le mois' };
  }
  throw new Error('Type de période invalide.');
}

function financialTargetIndexEntry(range, target = {}) {
  return {
    id: range.id,
    start: range.start,
    end: range.end,
    label: range.label,
    periodType: target.periodType || range.periodType || '',
    periodKey: target.periodKey || '',
    incomeTarget: target.incomeTarget ?? null,
    expenseLimit: target.expenseLimit ?? null,
    debtLimit: target.debtLimit ?? null,
    loanGivenLimit: target.loanGivenLimit ?? null,
    resolutions: Array.isArray(target.resolutions) ? target.resolutions : [],
  };
}

async function checkFinancialOperation(uid, body) {
  const operationType = String(body.operationType || '');
  const date = String(body.date || new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Douala', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date()));
  const amount = Math.round(Number(body.amount));
  if (!['expense', 'debt_borrowed', 'loan_given'].includes(operationType)
    || !/^\d{4}-\d{2}-\d{2}$/.test(date)
    || !Number.isSafeInteger(amount) || amount <= 0 || amount > 1_000_000_000) {
    return errorResponse('Opération financière ou montant invalide.', 400);
  }
  const userRef = adminDb.collection('users').doc(uid);
  const weekRange = getFinancialTargetRange('week', date);
  const ranges = [
    getFinancialTargetRange('day', date),
    weekRange,
    getFinancialTargetRange('month', date.slice(0, 7)),
  ];
  const userSnapshot = await userRef.get();
  if (!userSnapshot.exists) return errorResponse('Profil utilisateur introuvable.', 404);
  const index = { ...(userSnapshot.data()?.financialTargetsIndex || {}) };
  const missingRanges = ranges.filter((range) => !Object.prototype.hasOwnProperty.call(index, range.id));
  if (missingRanges.length) {
    const snapshots = await Promise.all(missingRanges.map((range) => userRef.collection('financialTargets').doc(range.id).get()));
    snapshots.forEach((snapshot, position) => {
      const range = missingRanges[position];
      index[range.id] = snapshot.exists
        ? financialTargetIndexEntry(range, snapshot.data() || {})
        : { id: range.id, start: range.start, end: range.end, label: range.label, empty: true, resolutions: [] };
    });
    await userRef.set({ financialTargetsIndex: index }, { merge: true });
  }
  const targets = ranges.map((range) => index[range.id]).filter((target) => target && !target.empty);
  const warnings = [];
  const currency = (value) => Number(value || 0).toLocaleString('fr-FR') + ' FCFA';
  const hasResolution = (target, id) => Array.isArray(target.resolutions) && target.resolutions.includes(id);
  const queryStart = ranges.map((range) => range.start).sort()[0];
  const queryEnd = ranges.map((range) => range.end).sort().slice(-1)[0];
  const needsIncomeRecords = operationType === 'debt_borrowed'
    && targets.some((target) => target.debtLimit !== undefined && target.debtLimit !== null);
  const needsExpenseRecords = operationType === 'expense'
    ? targets.some((target) => target.expenseLimit !== undefined && target.expenseLimit !== null)
    : operationType === 'loan_given' && targets.some((target) => target.loanGivenLimit !== undefined && target.loanGivenLimit !== null);
  const [incomeRecords, expenseRecords] = await Promise.all([
    needsIncomeRecords ? userRef.collection('incomes').where('date', '>=', queryStart).where('date', '<=', queryEnd).get() : null,
    needsExpenseRecords ? userRef.collection('expenses').where('date', '>=', queryStart).where('date', '<=', queryEnd).get() : null,
  ]);
  const sumInRange = (snapshot, target, predicate) => (snapshot?.docs || []).reduce((sum, document) => {
    const item = document.data() || {};
    if (item.date < target.start || item.date > target.end || !predicate(item)) return sum;
    return sum + (Number(item.amount) || 0);
  }, 0);

  for (const target of targets) {
    const periodLabel = target.label;
    if (operationType === 'debt_borrowed') {
      if (hasResolution(target, 'avoid_new_borrowing')) {
        warnings.push('Tu avais choisi de ne pas contracter de nouvel emprunt pendant ' + periodLabel + '.');
      }
      if (hasResolution(target, 'reduce_debt_before_borrowing')) {
        warnings.push('Tu avais choisi de réduire ta dette actuelle avant de reprendre un emprunt (' + periodLabel + ').');
      }
      if (target.debtLimit !== undefined && target.debtLimit !== null) {
        const current = sumInRange(incomeRecords, target,
          (item) => item.flowType === 'debt_borrowed' || item.categoryId === 'debt_borrowed');
        const limit = Number(target.debtLimit) || 0;
        if (current + amount > limit) warnings.push('Ce nouvel emprunt ferait dépasser ton plafond choisi de ' + currency(limit) + ' pour ' + periodLabel + '.');
      }
    } else if (operationType === 'loan_given') {
      if (hasResolution(target, 'avoid_new_loans')) {
        warnings.push('Tu avais choisi de limiter les nouveaux prêts accordés pendant ' + periodLabel + '.');
      }
      if (target.loanGivenLimit !== undefined && target.loanGivenLimit !== null) {
        const current = sumInRange(expenseRecords, target,
          (item) => item.flowType === 'loan_given' || item.categoryId === 'loan_given');
        const limit = Number(target.loanGivenLimit) || 0;
        if (current + amount > limit) warnings.push('Ce prêt ferait dépasser ton plafond de prêts accordés de ' + currency(limit) + ' pour ' + periodLabel + '.');
      }
    } else if (operationType === 'expense') {
      if (target.expenseLimit !== undefined && target.expenseLimit !== null) {
        const current = sumInRange(expenseRecords, target, (item) => {
          const excluded = item.neutralFlow === true || item.flowType === 'loan_given'
            || item.flowType === 'repayment' || ['loan_given', 'debt_repayment'].includes(item.categoryId)
            || (item.expenseType && item.expenseType !== 'consumption');
          return !excluded;
        });
        const limit = Number(target.expenseLimit) || 0;
        if (current + amount > limit) warnings.push('Cette dépense ferait dépasser ton plafond de dépenses courantes de ' + currency(limit) + ' pour ' + periodLabel + '.');
      }
      if (String(body.categoryId || '') === 'food' && hasResolution(target, 'protect_food_budget')) {
        warnings.push('Tu avais choisi de mieux maîtriser tes dépenses de nourriture pendant ' + periodLabel + '.');
      }
      if (['leisure', 'gift_donation', 'other'].includes(String(body.categoryId || ''))
        && hasResolution(target, 'avoid_impulse_spending')) {
        warnings.push('Tu avais choisi d’éviter les achats impulsifs et non prévus pendant ' + periodLabel + '.');
      }
    }
  }
  return NextResponse.json({ success: true, requiresConfirmation: warnings.length > 0, warnings: [...new Set(warnings)] });
}

async function handleFinancialTargets(request) {
  try {
    const { uid } = await authenticate(request);
    const userRef = adminDb.collection('users').doc(uid);
    const targetCollection = userRef.collection('financialTargets');
    if (request.method === 'GET') {
      const url = new URL(request.url);
      const periodType = String(url.searchParams.get('periodType') || 'month');
      const periodKey = String(url.searchParams.get('periodKey') || url.searchParams.get('month') || getDoualaMonthKey());
      const range = getFinancialTargetRange(periodType, periodKey);
      const snapshot = await targetCollection.doc(range.id).get();
      return NextResponse.json({
        success: true, periodType, periodKey, month: periodType === 'month' ? periodKey : undefined,
        target: snapshot.exists ? { id: snapshot.id, ...serializeAdminValue(snapshot.data()) } : null,
      });
    }
    const body = await request.json();
    if (body.action === 'check-operation') return checkFinancialOperation(uid, body);
    const periodType = String(body.periodType || 'month');
    const periodKey = String(body.periodKey || body.month || getDoualaMonthKey());
    const range = getFinancialTargetRange(periodType, periodKey);
    const month = periodType === 'month' ? periodKey : undefined;
    const targetRef = targetCollection.doc(range.id);
    const updates = {
      periodType, periodKey, ...(month ? { month } : {}),
      status: 'active', source: 'user_choice', updatedAt: FieldValue.serverTimestamp(),
    };
    const returned = { periodType, periodKey, ...(month ? { month } : {}) };
    let changes = 0;
    for (const field of ['incomeTarget', 'expenseLimit', 'debtLimit', 'loanGivenLimit']) {
      if (!Object.prototype.hasOwnProperty.call(body, field)) continue;
      const raw = body[field];
      if (raw === null || raw === '') {
        updates[field] = FieldValue.delete();
        returned[field] = null;
      } else {
        const amount = Number(raw);
        if (!Number.isSafeInteger(amount) || amount < 0 || amount > 1000000000) return errorResponse('Les objectifs doivent être des montants entiers positifs ou nuls en FCFA.', 400);
        updates[field] = amount;
        returned[field] = amount;
      }
      changes += 1;
    }
    if (Object.prototype.hasOwnProperty.call(body, 'resolutions')) {
      const allowed = new Set([
        'avoid_new_borrowing', 'reduce_debt_before_borrowing', 'avoid_new_loans',
        'protect_food_budget', 'avoid_impulse_spending', 'save_regularly', 'grow_income', 'plan_gifts',
      ]);
      const resolutions = Array.isArray(body.resolutions)
        ? [...new Set(body.resolutions.map((value) => String(value || '').trim()).filter((value) => allowed.has(value)))].slice(0, 8)
        : [];
      updates.resolutions = resolutions;
      returned.resolutions = resolutions;
      changes += 1;
    }
    if (Object.prototype.hasOwnProperty.call(body, 'resolution')) {
      const resolution = String(body.resolution || '').trim().slice(0, 300);
      updates.resolution = resolution || FieldValue.delete();
      returned.resolution = resolution || null;
      changes += 1;
    }
    if (!changes) return errorResponse('Indique au moins un objectif ou un engagement à enregistrer.', 400);
    await adminDb.runTransaction(async (transaction) => {
      const [userSnap, targetSnap] = await Promise.all([
        transaction.get(userRef),
        transaction.get(targetRef),
      ]);
      if (!userSnap.exists) throw new Error('Profil utilisateur introuvable.');
      const currentTarget = targetSnap.exists ? (targetSnap.data() || {}) : {};
      const nextTarget = {
        ...currentTarget,
        periodType,
        periodKey,
        ...(month ? { month } : {}),
      };
      for (const field of ['incomeTarget', 'expenseLimit', 'debtLimit', 'loanGivenLimit']) {
        if (!Object.prototype.hasOwnProperty.call(body, field)) continue;
        if (body[field] === null || body[field] === '') delete nextTarget[field];
        else nextTarget[field] = Number(body[field]);
      }
      if (Object.prototype.hasOwnProperty.call(body, 'resolutions')) {
        nextTarget.resolutions = Array.isArray(body.resolutions) ? updates.resolutions : [];
      }
      if (Object.prototype.hasOwnProperty.call(body, 'resolution')) {
        nextTarget.resolution = returned.resolution || '';
      }
      const index = { ...(userSnap.data()?.financialTargetsIndex || {}) };
      const cutoffDate = new Date();
      cutoffDate.setDate(cutoffDate.getDate() - 60);
      const cutoff = new Intl.DateTimeFormat('en-CA', {
        timeZone: 'Africa/Douala', year: 'numeric', month: '2-digit', day: '2-digit',
      }).format(cutoffDate);
      Object.keys(index).forEach((key) => {
        if (index[key]?.end && index[key].end < cutoff) delete index[key];
      });
      index[range.id] = financialTargetIndexEntry(range, nextTarget);
      transaction.set(targetRef, updates, { merge: true });
      transaction.set(userRef, { financialTargetsIndex: index }, { merge: true });
    });
    return NextResponse.json({ success: true, ...returned });
  } catch (error) {
    const message = error.message || 'Impossible d’enregistrer les objectifs financiers.';
    return errorResponse(message, /invalide|profil|objectif/i.test(message) ? 400 : 500);
  }
}

async function handleBudgetTemplates(request) {
  try {
    const { uid } = await authenticate(request);
    const userRef = adminDb.collection('users').doc(uid);
    const templatesRef = userRef.collection('budget_templates');

    if (request.method === 'GET') {
      const snapshot = await templatesRef.orderBy('createdAt', 'desc').limit(100).get();
      return NextResponse.json({
        success: true,
        templates: snapshot.docs.map((document) => ({ id: document.id, ...serializeAdminValue(document.data()) })),
      });
    }

    const body = await request.json();

    if (request.method === 'DELETE') {
      const templateId = String(body.templateId || '').trim().slice(0, 150);
      if (!templateId || templateId.includes('/')) return errorResponse('Modèle introuvable.', 400);
      const templateRef = templatesRef.doc(templateId);
      await adminDb.runTransaction(async (transaction) => {
        const templateSnapshot = await transaction.get(templateRef);
        if (!templateSnapshot.exists) throw new Error('Ce modèle n’existe plus.');
        transaction.delete(templateRef);
      });
      // La suppression ne recrédite pas le quota : supprimer puis recréer ne doit
      // pas permettre de dépasser la limite gratuite.
      return NextResponse.json({ success: true });
    }

    if (body.action === 'apply') {
      const templateId = String(body.templateId || '').trim().slice(0, 150);
      const month = String(body.month || '');
      const incomeSourceId = String(body.incomeSourceId || 'all').trim().slice(0, 150);
      if (!templateId || templateId.includes('/') || !/^\d{4}-\d{2}$/.test(month)
        || !incomeSourceId || incomeSourceId.includes('/')) {
        return errorResponse('Modèle, source ou période invalide.', 400);
      }
      const budgetsRef = userRef.collection('budgets');
      const incomesRef = userRef.collection('incomes');
      const expensesRef = userRef.collection('expenses');

      const result = await adminDb.runTransaction(async (transaction) => {
        const [userSnapshot, templateSnapshot, budgetsSnapshot, incomesSnapshot] = await Promise.all([
          transaction.get(userRef),
          transaction.get(templatesRef.doc(templateId)),
          transaction.get(budgetsRef.where('month', '==', month)),
          transaction.get(incomesRef),
        ]);
        if (!userSnapshot.exists) throw new Error('Profil utilisateur introuvable.');
        if (!templateSnapshot.exists) throw new Error('Ce modèle n’existe plus.');

        const monthSources = incomesSnapshot.docs
          .map((document) => ({ id: document.id, ...(document.data() || {}) }))
          .filter((income) => String(income.month || income.date || '').slice(0, 7) === month
            && isIncomeCountedAsSource(income)
            && !income.cashPocket
            && income.flowType !== 'repayment_received'
            && income.categoryId !== 'debt_repayment_received');
        const selectedSources = incomeSourceId === 'all'
          ? monthSources
          : monthSources.filter((income) => income.id === incomeSourceId);
        if (incomeSourceId !== 'all' && !selectedSources.length) {
          throw new Error('Cette source de revenu n’existe plus pour la période choisie.');
        }
        const selectedSourceIds = selectedSources.map((income) => income.id);
        const expenseQueries = [];
        for (let offset = 0; offset < selectedSourceIds.length; offset += 30) {
          const group = selectedSourceIds.slice(offset, offset + 30);
          if (group.length === 1) expenseQueries.push(transaction.get(expensesRef.where('incomeSourceId', '==', group[0])));
          else if (group.length > 1) expenseQueries.push(transaction.get(expensesRef.where('incomeSourceId', 'in', group)));
        }
        const expenseSnapshots = await Promise.all(expenseQueries);
        const selectedSourceSet = new Set(selectedSourceIds);
        const sourceExpenses = expenseSnapshots.flatMap((snapshot) => snapshot.docs.map((document) => ({
          id: document.id,
          ...(document.data() || {}),
        }))).filter((expense) => selectedSourceSet.has(String(expense.incomeSourceId || '')));
        const spentBySource = new Map();
        sourceExpenses.forEach((expense) => {
          const sourceId = String(expense.incomeSourceId || '');
          const amount = Number(expense.amount);
          if (sourceId && Number.isFinite(amount) && amount > 0) {
            spentBySource.set(sourceId, (spentBySource.get(sourceId) || 0) + amount);
          }
        });
        const sourceRemaining = selectedSources.reduce((sum, income) => {
          const balance = Math.max(0, (Number(income.amount) || 0) - (Number(spentBySource.get(income.id)) || 0));
          return sum + balance;
        }, 0);

        const sourceItems = Array.isArray(templateSnapshot.data()?.items) ? templateSnapshot.data().items.slice(0, 100) : [];
        if (!sourceItems.length) throw new Error('Ce modèle ne contient aucune catégorie.');

        const existingByCategory = new Map();
        budgetsSnapshot.docs.forEach((document) => {
          const data = document.data() || {};
          const key = `${String(data.categoryId || '')}::${String(data.incomeSourceId || 'all')}`;
          if (!existingByCategory.has(key)) existingByCategory.set(key, document);
        });

        const templateCategoryIds = new Set(sourceItems.map((item) => String(item?.categoryId || '').trim()).filter(Boolean));
        const remainingReservations = budgetsSnapshot.docs.reduce((sum, document) => {
          const budget = document.data() || {};
          if (String(budget.incomeSourceId || 'all') !== incomeSourceId
            || templateCategoryIds.has(String(budget.categoryId || ''))) return sum;
          const categoryId = String(budget.categoryId || '').trim();
          const amount = Number(budget.amount);
          if (!categoryId || !Number.isFinite(amount) || amount <= 0) return sum;
          const spentAfterStart = calculateBudgetEnvelopeSpent({
            ...budget,
            incomeSourceId: String(budget.incomeSourceId || 'all'),
          }, sourceExpenses, month);
          return sum + Math.max(0, amount - spentAfterStart);
        }, 0);
        const sourceBase = Math.max(0, Math.round(sourceRemaining - remainingReservations));

        const multipliers = { daily: 30, weekly: 4, monthly: 1 };
        const seen = new Set();
        const prepared = [];
        sourceItems.forEach((item) => {
          const categoryId = String(item?.categoryId || '').trim().slice(0, 100);
          const calculationType = item?.calculationType === 'percentage' ? 'percentage' : 'amount';
          const frequency = Object.prototype.hasOwnProperty.call(multipliers, item?.frequency) ? item.frequency : 'monthly';
          const value = Number(item?.value ?? item?.amount);
          const legacyAmount = item?.value === undefined && item?.calculationType === undefined
            ? Math.round(Number(item?.amount)) : null;
          if (!categoryId || !Number.isFinite(value) || value < 0
            || (calculationType === 'percentage' ? value > 100 : value > 1_000_000_000)) return;
          const amount = legacyAmount !== null
            ? legacyAmount
            : Math.round((calculationType === 'percentage' ? sourceBase * value / 100 : value) * multipliers[frequency]);
          if (!Number.isSafeInteger(amount) || amount < 0 || amount > 1_000_000_000) return;
          const key = `${categoryId}::${incomeSourceId}`;
          if (seen.has(key)) return;
          seen.add(key);
          prepared.push({
            categoryId,
            amount,
            value,
            calculationType,
            frequency,
            existing: existingByCategory.get(key) || null,
          });
        });
        if (!prepared.length) throw new Error('Ce modèle ne contient aucune catégorie valide.');

        let createdCount = 0;
        let updatedCount = 0;
        let deletedCount = 0;
        prepared.forEach((item) => {
          if (item.amount === 0) {
            if (item.existing) {
              transaction.delete(item.existing.ref);
              deletedCount += 1;
            }
            return;
          }
          const data = {
            amount: item.amount,
            value: item.value,
            calculationType: item.calculationType,
            frequency: item.frequency,
            updatedAt: FieldValue.serverTimestamp(),
          };
          if (item.existing) {
            transaction.update(item.existing.ref, data);
            updatedCount += 1;
          } else {
            transaction.create(budgetsRef.doc(), {
              categoryId: item.categoryId,
              amount: item.amount,
              value: item.value,
              calculationType: item.calculationType,
              frequency: item.frequency,
              month,
              incomeSourceId,
              trackingStartDate: getDoualaDateKey(),
            trackingStartAt: FieldValue.serverTimestamp(),
              createdAt: FieldValue.serverTimestamp(),
            });
            createdCount += 1;
          }
        });

        return { createdCount, updatedCount, deletedCount, totalCategories: prepared.length };
      });
      return NextResponse.json({ success: true, ...result });
    }

    const name = String(body.name || '').trim().slice(0, 70);
    const itemsInput = Array.isArray(body.items) ? body.items : [];
    const byCategory = new Map();
    itemsInput.slice(0, 100).forEach((item) => {
      const categoryId = String(item?.categoryId || '').trim().slice(0, 100);
      const calculationType = item?.calculationType === 'percentage' ? 'percentage' : 'amount';
      const frequency = ['daily', 'weekly', 'monthly'].includes(String(item?.frequency || 'monthly'))
        ? String(item?.frequency || 'monthly') : 'monthly';
      const value = Number(item?.value ?? item?.amount);
      const amount = Math.round(Number(item?.amount));
      if (categoryId && Number.isSafeInteger(amount) && amount >= 0 && amount <= 1_000_000_000
        && Number.isFinite(value) && value >= 0
        && (calculationType === 'percentage' ? value <= 100 : value <= 1_000_000_000)) {
        byCategory.set(categoryId, { categoryId, amount, value, calculationType, frequency });
      }
    });
    const items = [...byCategory.values()];
    if (!name) return errorResponse('Donne un nom à ce modèle de budget.', 400);
    if (!items.length) return errorResponse('Ajoute au moins une catégorie au modèle. Les montants à zéro sont autorisés.', 400);

    const templateId = String(body.templateId || '').trim().slice(0, 150);
    if (templateId) {
      if (templateId.includes('/')) return errorResponse('Modèle introuvable.', 400);
      const templateRef = templatesRef.doc(templateId);
      await adminDb.runTransaction(async (transaction) => {
        const [userSnapshot, templateSnapshot] = await Promise.all([
          transaction.get(userRef),
          transaction.get(templateRef),
        ]);
        if (!userSnapshot.exists) throw new Error('Profil utilisateur introuvable.');
        if (!templateSnapshot.exists) throw new Error('Ce modèle n’existe plus.');
        transaction.update(templateRef, {
          name,
          items,
          categoryCount: items.length,
          updatedAt: FieldValue.serverTimestamp(),
        });
      });
      return NextResponse.json({ success: true, id: templateId, updated: true });
    }

    const templateRef = templatesRef.doc();
    const result = await adminDb.runTransaction(async (transaction) => {
      const userSnapshot = await transaction.get(userRef);
      if (!userSnapshot.exists) throw new Error('Profil utilisateur introuvable.');
      const userData = userSnapshot.data() || {};
      const currentMonth = getDoualaMonthKey();
      const stats = normalizeMonthlyStatsForMonth(userData.monthlyStats || {}, currentMonth);
      const current = Number(stats.budgets) || 0;
      if (!isPremiumAccount(userData) && current >= PLAN_LIMITS.FREE.budgets) {
        throw new Error(`Tu as atteint les ${PLAN_LIMITS.FREE.budgets} créations de budgets et de modèles autorisées ce mois-ci avec le compte gratuit. Passe à Premium pour enregistrer un autre modèle.`);
      }
      stats.budgets = current + 1;
      stats.lastResetMonth = currentMonth;
      transaction.create(templateRef, {
        name,
        items,
        categoryCount: items.length,
        createdAt: FieldValue.serverTimestamp(),
      });
      transaction.update(userRef, { monthlyStats: stats });
      return { id: templateRef.id, current: stats.budgets, limit: PLAN_LIMITS.FREE.budgets };
    });
    return NextResponse.json({ success: true, ...result });
  } catch (error) {
    const message = error.message || 'Impossible de gérer les modèles de budget.';
    const denied = /atteint|créations|introuvable|n’existe plus|valide|catégorie|modèle/i.test(message);
    return errorResponse(message, denied ? 403 : 500);
  }
}
function readGoalOptionalDetails(body = {}) {
  const allowedPurposes = ['personal', 'family', 'child', 'partner', 'emergency', 'project', 'other'];
  const requestedPurpose = String(body.purposeType || 'personal');
  const purposeType = allowedPurposes.includes(requestedPurpose) ? requestedPurpose : 'personal';
  return {
    purposeType,
    beneficiaryName: String(body.beneficiaryName || '').trim().slice(0, 100),
    beneficiaryRelation: String(body.beneficiaryRelation || '').trim().slice(0, 60),
    description: String(body.description || '').trim().slice(0, 500),
    rulesEnabled: body.rulesEnabled === true,
    rulesText: body.rulesEnabled === true ? String(body.rulesText || '').trim().slice(0, 1200) : '',
  };
}

async function handleGoalDepositSummaries(request) {
  try {
    const { uid } = await authenticate(request);
    const body = await request.json();
    const goalIds = [...new Set((Array.isArray(body.goalIds) ? body.goalIds : [])
      .map((value) => String(value || '').trim())
      .filter((value) => value && !value.includes('/')))].slice(0, 100);
    const startDate = String(body.startDate || '').slice(0, 10);
    const endDate = String(body.endDate || '').slice(0, 10);
    const hasPeriod = /^\d{4}-\d{2}-\d{2}$/.test(startDate)
      && /^\d{4}-\d{2}-\d{2}$/.test(endDate) && startDate <= endDate;
    const userRef = adminDb.collection('users').doc(uid);
    const summaries = [];
    for (let offset = 0; offset < goalIds.length; offset += 10) {
      const group = goalIds.slice(offset, offset + 10);
      const results = await Promise.all(group.map(async (goalId) => {
        const goalRef = userRef.collection('goals').doc(goalId);
        if (!hasPeriod) {
          const summary = await getGoalCashDepositSummary(goalRef);
          return { goalId, saved: summary.cashTotal, unavailable: summary.unavailable === true };
        }
        try {
          const periodDeposits = await goalRef.collection('deposits')
            .where('date', '>=', startDate)
            .where('date', '<=', endDate)
            .get();
          const saved = periodDeposits.docs.reduce((sum, document) => {
            const deposit = document.data() || {};
            return deposit.source === 'loan' ? sum : sum + Math.max(0, Number(deposit.amount) || 0);
          }, 0);
          return { goalId, saved, unavailable: false };
        } catch (summaryError) {
          console.error('[PATA GOAL PERIOD DEPOSITS]', goalId, summaryError.message || summaryError);
          return { goalId, saved: null, unavailable: true };
        }
      }));
      summaries.push(...results);
    }
    return NextResponse.json({ success: true, summaries });
  } catch (error) {
    console.error('[PATA GOAL DEPOSIT SUMMARIES]', error.message || error);
    return errorResponse(error.message || 'Impossible de calculer les montants des objectifs.', 502);
  }
}

async function handleCreateGoal(request) {
  try {
    const decoded = await authenticate(request);
    const uid = decoded.uid;
    const body = await request.json();
    const name = String(body.name || '').trim().slice(0, 100);
    const type = body.type === 'piggybank' ? 'piggybank' : 'goal';
    const categoryId = String(body.categoryId || 'savings').trim().slice(0, 80);
    if (!name) return errorResponse('Le nom de l’épargne est requis.', 400);
    const startDate = String(body.startDate || new Date().toISOString().slice(0, 10));
    const deadline = String(body.deadline || '');
    const targetAmount = Math.round(Number(body.targetAmount));
    const optionalTarget = body.targetAmount === undefined || body.targetAmount === null || String(body.targetAmount).trim() === ''
      ? null
      : targetAmount;
    if (type === 'goal') {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(startDate) || !/^\d{4}-\d{2}-\d{2}$/.test(deadline) || deadline <= startDate || !Number.isSafeInteger(targetAmount) || targetAmount <= 0) return errorResponse('Vérifie le montant et les dates de ton objectif.', 400);
    } else if (optionalTarget !== null && (!Number.isSafeInteger(optionalTarget) || optionalTarget <= 0 || optionalTarget > 1_000_000_000)) {
      return errorResponse('Le montant cible facultatif de la caisse est invalide.', 400);
    }
    const payoutDestination = await validatePayoutDestination(body.payoutDestination || {});
    const userRef = adminDb.collection('users').doc(uid);
    const goalsQuery = userRef.collection('goals');
    const reservationsQuery = userRef.collection('goal_quota_reservations');
    const goalRef = goalsQuery.doc();
    const result = await adminDb.runTransaction(async (transaction) => {
      const [userSnap, goalsSnap, reservationsSnap] = await Promise.all([transaction.get(userRef), transaction.get(goalsQuery), transaction.get(reservationsQuery)]);
      if (!userSnap.exists) throw new Error('Profil utilisateur introuvable.');
      const userData = userSnap.data();
      const currentMonth = getDoualaMonthKey();
      const stats = normalizeMonthlyStatsForMonth(userData.monthlyStats || {}, currentMonth);
      const current = Number(stats.goals) || 0;
      const premium = isPremiumAccount(userData);
      if (!premium && current >= PLAN_LIMITS.FREE.goals) throw new Error('Tu as atteint la création d’épargne autorisée ce mois-ci avec le compte gratuit. Passe à Premium pour continuer.');
      if (!premium && type === 'goal') {
        const maxDeadline = addMonthsSafe(startDate, 2);
        if (new Date(`${deadline}T12:00:00`) > maxDeadline) throw new Error('Avec le compte gratuit, un objectif peut durer jusqu’à deux mois. Pour une durée plus longue, passe à Premium.');
        const wantedMonths = new Set(monthKeysBetween(startDate, deadline));
        const alreadyReserved = reservationsSnap.docs.some((document) => wantedMonths.has(document.id));
        const legacyOverlap = goalsSnap.docs.some((document) => {
          const existing = document.data();
          if (existing.closed || existing.withdrawnAt || existing.type !== 'goal' || !existing.startDate || !existing.deadline) return false;
          return monthKeysBetween(String(existing.startDate), String(existing.deadline)).some((key) => wantedMonths.has(key));
        });
        if (alreadyReserved || legacyOverlap) throw new Error('Un autre objectif occupe déjà au moins un des mois choisis. Termine-le ou passe à Premium pour planifier plusieurs objectifs en parallèle.');
        for (const monthKey of wantedMonths) {
          transaction.create(reservationsQuery.doc(monthKey), { goalId: goalRef.id, month: monthKey, createdAt: FieldValue.serverTimestamp() });
        }
      }
      stats.goals = current + 1;
      stats.lastResetMonth = currentMonth;
      const record = {
        name, type, categoryId, debtBalance: 0, pinned: false,
        imageUrl: isValidCloudinaryAvatarUrl(body.imageUrl) ? String(body.imageUrl).slice(0, 2048) : '',
        ...readGoalOptionalDetails(body),
        payoutDestination,
        payoutReserveXAF: 0,
        createdAt: FieldValue.serverTimestamp(),
      };
      if (type === 'goal') Object.assign(record, {
        targetAmount, startDate, deadline,
        frequencyDays: Math.max(1, Math.floor(Number(body.frequencyDays) || 7)),
        penaltyEnabled: body.penaltyEnabled === true,
        penaltyRate: GOAL_LATE_PENALTY_RATE,
        penaltyPolicyStartedOn: GOAL_PENALTY_EFFECTIVE_DATE,
      });
      if (type === 'piggybank' && optionalTarget !== null) record.targetAmount = optionalTarget;
      transaction.create(goalRef, record);
      transaction.update(userRef, { monthlyStats: stats });
      return { id: goalRef.id, current: stats.goals, limit: PLAN_LIMITS.FREE.goals };
    });
    if (decoded.email) {
      try {
        const displayName = String(decoded.email).split('@')[0] || 'Utilisateur';
        await sendPataEmail({
          to: decoded.email,
          subject: 'Bravo pour ta nouvelle épargne sur Pata',
          html: savingsCreatedEmail({
            name: displayName,
            goalName: name,
            type,
            targetAmount: type === 'goal' ? targetAmount : optionalTarget,
            deadline: type === 'goal' ? deadline : '',
            frequencyDays: type === 'goal' ? Math.max(1, Math.floor(Number(body.frequencyDays) || 7)) : null,
          }),
          idempotencyKey: `pata-savings-created-${uid}-${result.id}`,
        });
      } catch (emailError) {
        console.error('[PATA SAVINGS EMAIL]', emailError.message || emailError);
      }
    }
    return NextResponse.json({ success: true, ...result });
  } catch (error) {
    return errorResponse(error.message || 'Impossible de créer cette épargne.', /atteint|deux mois|occupe|introuvable|vérifie/i.test(error.message || '') ? 403 : 500);
  }
}

async function handleReserveQuota(request) {
  try {
    const { uid } = await authenticate(request);
    const body = await request.json();
    const type = String(body.type || '');
    const allowedTypes = ['incomes', 'budgets', 'goals', 'vitalForecasts', 'durationForecasts'];
    if (!allowedTypes.includes(type)) return errorResponse('Type de création non reconnu.', 400);
    const requestId = String(body.requestId || '').replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 100);
    if (requestId.length < 8) return errorResponse('Identifiant de demande invalide.', 400);
    const userRef = adminDb.collection('users').doc(uid);
    const reservationRef = userRef.collection('usage_reservations').doc(requestId);
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Douala', year: 'numeric', month: '2-digit' }).format(new Date());
    const result = await adminDb.runTransaction(async (transaction) => {
      const [userSnap, reservationSnap] = await Promise.all([transaction.get(userRef), transaction.get(reservationRef)]);
      if (!userSnap.exists) throw new Error('Profil utilisateur introuvable.');
      if (reservationSnap.exists) return { allowed: true, duplicateRequest: true };
      const data = userSnap.data();
      const expiryValue = data.premiumUntil;
      const expiry = expiryValue?.toDate ? expiryValue.toDate() : new Date(expiryValue || 0);
      if (Number.isFinite(expiry.getTime()) && expiry > new Date()) {
        transaction.create(reservationRef, { type, month: today, premium: true, createdAt: FieldValue.serverTimestamp() });
        return { allowed: true, premium: true };
      }
      const stats = data.monthlyStats || {};
      const currentStats = stats.lastResetMonth === today ? { ...stats } : { expenses: 0, incomes: 0, budgets: 0, goals: 0, vitalForecasts: 0, durationForecasts: 0, lastResetMonth: today };
      const limit = PLAN_LIMITS.FREE[type];
      const current = Number(currentStats[type]) || 0;
      if (current >= limit) throw new Error(`Tu as atteint la limite gratuite de ${limit} ${type === 'incomes' ? 'revenus' : type === 'budgets' ? 'budgets' : type === 'goals' ? 'objectifs' : type === 'durationForecasts' ? 'prévision(s) de durée du capital' : 'prévision(s) vitale(s)'} par mois. Passe à Premium pour continuer.`);
      currentStats[type] = current + 1;
      currentStats.lastResetMonth = today;
      transaction.update(userRef, { monthlyStats: currentStats });
      transaction.create(reservationRef, { type, month: today, premium: false, createdAt: FieldValue.serverTimestamp() });
      return { allowed: true, premium: false, current: currentStats[type], limit };
    });
    return NextResponse.json({ success: true, ...result });
  } catch (error) {
    return errorResponse(error.message || 'Impossible de vérifier la limite de ton compte.', 403);
  }
}

async function handleSaveVitalForecast(request) {
  try {
    const { uid } = await authenticate(request);
    const body = await request.json();
    const name = String(body.name || 'Prévision vitale').trim().slice(0, 100) || 'Prévision vitale';
    const needsInput = body.needs && typeof body.needs === 'object' && !Array.isArray(body.needs) ? body.needs : {};
    const multipliers = { daily: 30, weekly: 4, monthly: 1 };
    const totalBudgetInput = Math.round(Number(body.totalBudget) || 0);
    const rawNeeds = [];

    for (const [categoryId, raw] of Object.entries(needsInput).slice(0, 40)) {
      const value = Number(raw?.value ?? raw?.amount);
      const calculationType = raw?.calculationType === 'percentage' ? 'percentage' : 'amount';
      const frequency = String(raw?.frequency || 'monthly');
      if (!Number.isFinite(value) || value <= 0 || !multipliers[frequency]
        || (calculationType === 'percentage' ? value > 100 : value > 1_000_000_000)) continue;
      rawNeeds.push({
        categoryId: String(categoryId).slice(0, 80),
        value,
        calculationType,
        frequency,
      });
    }

    const hasPercentage = rawNeeds.some((item) => item.calculationType === 'percentage');
    if (hasPercentage && (!Number.isSafeInteger(totalBudgetInput) || totalBudgetInput <= 0 || totalBudgetInput > 10_000_000_000)) {
      return errorResponse('Indique un budget total valide pour calculer les enveloppes en pourcentage.', 400);
    }
    const totalBudget = totalBudgetInput > 0
      ? totalBudgetInput
      : Math.round(rawNeeds.reduce((sum, item) => sum + item.value * multipliers[item.frequency], 0));
    if (!Number.isSafeInteger(totalBudget) || totalBudget <= 0 || totalBudget > 10_000_000_000) {
      return errorResponse('Ajoute un budget total valide et au moins une catégorie.', 400);
    }

    const needs = {};
    let computedTotal = 0;
    for (const item of rawNeeds) {
      const monthlyAmount = Math.round(
        (item.calculationType === 'percentage' ? totalBudget * item.value / 100 : item.value)
        * multipliers[item.frequency]
      );
      if (!Number.isSafeInteger(monthlyAmount) || monthlyAmount < 0 || monthlyAmount > 10_000_000_000) {
        return errorResponse('Une enveloppe calculée dépasse le montant autorisé.', 400);
      }
      needs[item.categoryId] = {
        amount: item.value,
        value: item.value,
        calculationType: item.calculationType,
        frequency: item.frequency,
        monthlyAmount,
      };
      computedTotal += monthlyAmount;
    }
    if (!Object.keys(needs).length) return errorResponse('Ajoute au moins un besoin avec un montant ou un pourcentage valide.', 400);

    const userRef = adminDb.collection('users').doc(uid);
    const month = getDoualaMonthKey();
    const result = await adminDb.runTransaction(async (transaction) => {
      const userSnap = await transaction.get(userRef);
      if (!userSnap.exists) throw new Error('Profil utilisateur introuvable.');
      const userData = userSnap.data();
      const stats = normalizeMonthlyStatsForMonth(userData.monthlyStats || {}, month);
      const premium = isPremiumAccount(userData);
      const existingThisMonth = userData.vitalForecastCreatedMonth === month && Object.keys(userData.vitalNeeds || {}).length > 0;
      if (!premium && !existingThisMonth) {
        if ((Number(stats.vitalForecasts) || 0) >= PLAN_LIMITS.FREE.vitalForecasts) throw new Error('Tu as déjà utilisé ta prévision vitale gratuite ce mois-ci. Passe à Premium pour en créer une autre.');
        stats.vitalForecasts = (Number(stats.vitalForecasts) || 0) + 1;
      }
      stats.lastResetMonth = month;
      const snapshot = {
        id: 'vital_' + Date.now(),
        name,
        totalBudget,
        computedTotal,
        needs,
        month,
        createdAt: new Date().toISOString(),
      };
      const history = Array.isArray(userData.vitalForecastHistory) ? userData.vitalForecastHistory : [];
      transaction.update(userRef, {
        vitalNeeds: needs,
        vitalBudgetName: name,
        vitalTotalBudget: totalBudget,
        vitalForecastCreatedMonth: month,
        vitalForecastHistory: [...history, snapshot].slice(-50),
        monthlyStats: stats,
      });
      return { totalBudget, computedTotal, snapshot };
    });
    return NextResponse.json({ success: true, ...result });
  } catch (error) {
    return errorResponse(error.message || 'Impossible d’enregistrer cette prévision.', /atteint|introuvable/i.test(error.message || '') ? 403 : 400);
  }
}
async function handleDeleteVitalForecast(request) {
  try {
    const { uid } = await authenticate(request);
    const userRef = adminDb.collection('users').doc(uid);
    await userRef.update({ vitalNeeds: {}, vitalBudgetName: null, vitalTotalBudget: 0, vitalForecastUpdatedAt: FieldValue.serverTimestamp() });
    return NextResponse.json({ success: true });
  } catch (error) { return errorResponse(error.message || 'Impossible de supprimer cette prévision.', 400); }
}

async function handleSaveDurationForecast(request) {
  try {
    const { uid } = await authenticate(request);
    const body = await request.json();
    const capital = Math.round(Number(body.capital));
    const expense = Math.round(Number(body.expense));
    const frequency = String(body.frequency || 'daily');
    const daysPerPeriod = { daily: 1, weekly: 7, monthly: 30.4375 }[frequency];
    if (!Number.isSafeInteger(capital) || capital <= 0 || capital > 10_000_000_000 || !Number.isSafeInteger(expense) || expense <= 0 || !daysPerPeriod) return errorResponse('Vérifie le capital, la dépense et sa fréquence.', 400);
    const dailyRate = expense / daysPerPeriod;
    const canCoverOnePeriod = capital >= expense;
    const estimatedDays = canCoverOnePeriod ? Math.max(1, Math.floor((capital / expense) * daysPerPeriod)) : 0;
    const createdAt = new Date();
    const end = new Date(createdAt);
    end.setDate(end.getDate() + estimatedDays);
    const forecast = {
      id: `duration_${createdAt.getTime()}`,
      name: String(body.name || `Estimation du ${createdAt.toLocaleDateString('fr-FR')}`).trim().slice(0, 100),
      capital, frequency, expense, averageDaily: dailyRate, estimatedDays, canCoverPeriod: canCoverOnePeriod,
      dailyExpense: frequency === 'daily' ? expense : 0,
      weeklyExpense: frequency === 'weekly' ? expense : 0,
      monthlyExpense: frequency === 'monthly' ? expense : 0,
      estimatedEndDate: canCoverOnePeriod ? end.toISOString().slice(0, 10) : null, createdAt: createdAt.toISOString(),
    };
    const userRef = adminDb.collection('users').doc(uid);
    await adminDb.runTransaction(async (transaction) => {
      const userSnap = await transaction.get(userRef);
      if (!userSnap.exists) throw new Error('Profil utilisateur introuvable.');
      const userData = userSnap.data();
      const month = getDoualaMonthKey();
      const stats = normalizeMonthlyStatsForMonth(userData.monthlyStats || {}, month);
      if (!isPremiumAccount(userData)) {
        if ((Number(stats.durationForecasts) || 0) >= PLAN_LIMITS.FREE.durationForecasts) throw new Error('Tu as déjà utilisé ton estimation gratuite de durée du capital ce mois-ci. Passe à Premium pour en enregistrer une autre.');
        stats.durationForecasts = (Number(stats.durationForecasts) || 0) + 1;
      }
      stats.lastResetMonth = month;
      const forecasts = Array.isArray(userData.durationForecasts) ? userData.durationForecasts : [];
      transaction.update(userRef, { durationForecasts: [...forecasts, forecast].slice(-50), monthlyStats: stats });
    });
    return NextResponse.json({ success: true, forecast });
  } catch (error) { return errorResponse(error.message || 'Impossible d’enregistrer cette estimation.', /atteint|introuvable/i.test(error.message || '') ? 403 : 400); }
}

async function handleDeleteDurationForecast(request) {
  try {
    const { uid } = await authenticate(request);
    const body = await request.json();
    const id = String(body.id || '').trim().slice(0, 100);
    if (!id) return errorResponse('Estimation introuvable.', 400);
    const userRef = adminDb.collection('users').doc(uid);
    await adminDb.runTransaction(async (transaction) => {
      const snap = await transaction.get(userRef);
      if (!snap.exists) throw new Error('Profil utilisateur introuvable.');
      const forecasts = Array.isArray(snap.data().durationForecasts) ? snap.data().durationForecasts : [];
      transaction.update(userRef, { durationForecasts: forecasts.filter((item) => item.id !== id) });
    });
    return NextResponse.json({ success: true });
  } catch (error) { return errorResponse(error.message || 'Impossible de supprimer cette estimation.', 400); }
}

/* ═══════════════════ ROUTES DÉPENSES (CASCADE + QUOTA) ═══════════════════ */

async function handleAddExpense(request) {
  try {
    const decoded = await authenticate(request);
    const body = await request.json();
    const smsImportId = /^sms_[a-f0-9]{64}$/.test(String(body.smsImportId || '')) ? String(body.smsImportId) : null;
    const batchIdempotencyKey = /^batch_[A-Za-z0-9_-]{8,120}$/.test(String(body.batchIdempotencyKey || '')) ? String(body.batchIdempotencyKey) : null;
    const batchIdempotencyFingerprint = /^fp_[A-Za-z0-9_-]{7,64}$/.test(String(body.batchIdempotencyFingerprint || '')) ? String(body.batchIdempotencyFingerprint) : null;
    if (batchIdempotencyKey && !batchIdempotencyFingerprint) throw new Error('Empreinte de saisie multiple manquante ou invalide.');
    const result = await createExpenseForUser(decoded.uid, body, {
      idempotencyKey: smsImportId || batchIdempotencyKey,
      idempotencyFingerprint: batchIdempotencyKey ? batchIdempotencyFingerprint : null,
    });
    if (result.pendingConfirmation && result.requestId && result.counterpartyUid) {
      try {
        const amountLabel = Number(result.amount || body.amount || 0).toLocaleString('fr-FR');
        await notifyDebtRequestRecipient(
          request,
          result.counterpartyUid,
          result.requestId,
          'Remboursement à confirmer',
          String(result.requesterName || 'Un utilisateur Pata') + ' déclare t’avoir remboursé ' + amountLabel + ' FCFA. Vérifie puis confirme cette opération.',
          'debt_repayment_request'
        );
      } catch (notificationError) {
        console.warn('[PATA DEBT REPAYMENT NOTIFICATION]', notificationError.message || notificationError);
      }
    }
    let linkedDebt = null;
    if (body.flowType === 'loan_given' && result.debtId && body.counterpartyUid) {
      try { linkedDebt = await createLinkedDebtRequest(request, decoded.uid, result.debtId, body.counterpartyUid, 'lent'); }
      catch (linkError) { console.warn('[PATA GRANTED LOAN LINK]', linkError.message || linkError); linkedDebt = { status: 'unavailable' }; }
    }
    return NextResponse.json({ ...result, ...(linkedDebt ? { linkedDebt } : {}) });
  } catch (error) {
    const message = error.message || 'Erreur lors de l’enregistrement de la dépense.';
    const status = /limite gratuite/i.test(message) ? 403
      : /empreinte|déjà enregistrée avec d’autres informations/i.test(message) ? 409
      : /introuvable|invalide|insuffisants|nom exact|plusieurs revenus|n’existe plus|n'existe plus|ne trouve pas|obligatoire|disponible|catégorie/i.test(message) ? 400 : 500;
    return errorResponse(message, status);
  }
}

async function handleUpdateExpense(request) {
  try {
    const decoded = await authenticate(request);
    const body = await request.json();
    const result = await updateExpenseForUser(decoded.uid, body.expenseId || body.id, body);
    return NextResponse.json(result);
  } catch (error) {
    const message = error.message || 'Erreur lors de la modification de la dépense.';
    const status = /introuvable|invalide|insuffisants|nom exact|plusieurs revenus|n’existe plus|n'existe plus|ne trouve pas|disponible|manquant|catégorie/i.test(message) ? 400 : 500;
    return errorResponse(message, status);
  }
}

async function handleUpdateExpensesDateBulk(request) {
  try {
    const decoded = await authenticate(request);
    const body = await request.json();
    const result = await updateExpenseOperationsDateForUser(
      decoded.uid,
      body.expenseIds,
      body.date,
      { confirmBudgetOverrun: body.confirmBudgetOverrun === true }
    );
    return NextResponse.json(result);
  } catch (error) {
    const message = error.message || 'Impossible de modifier la date des dépenses sélectionnées.';
    const status = /introuvable|invalide|protégé|sélection|répartition|date|maximum|trop/i.test(message) ? 400 : 500;
    return errorResponse(message, status);
  }
}

async function handleReassignExpenseSource(request) {
  try {
    const decoded = await authenticate(request);
    const body = await request.json();
    const result = await reassignExpenseOperationsToSourceForUser(
      decoded.uid,
      body.expenseIds,
      body.incomeSourceId,
      { confirmBudgetOverrun: body.confirmBudgetOverrun === true }
    );
    return NextResponse.json(result);
  } catch (error) {
    const message = error.message || 'Impossible de regrouper les dépenses sur cette source.';
    const status = /introuvable|invalide|insuffisant|disponible|protégé|projet|sélection|sélectionnée|partagée|montant/i.test(message) ? 400 : 500;
    return errorResponse(message, status);
  }
}

async function handleDeleteExpensesBulk(request) {
  try {
    const decoded = await authenticate(request);
    const body = await request.json();
    const result = await deleteExpenseOperationsForUser(decoded.uid, body.expenseIds);
    return NextResponse.json(result);
  } catch (error) {
    const message = error.message || 'Impossible de supprimer les dépenses sélectionnées.';
    const status = /introuvable|invalide|manquant|protégé|sélection|partagée|montant/i.test(message) ? 400 : 500;
    return errorResponse(message, status);
  }
}

async function handleDeleteExpense(request) {
  try {
    const decoded = await authenticate(request);
    const body = await request.json();
    const result = await deleteExpenseForUser(decoded.uid, body.expenseId || body.id);
    return NextResponse.json(result);
  } catch (error) {
    const message = error.message || 'Erreur lors de la suppression de la dépense.';
    const status = /introuvable|manquant/i.test(message) ? 404 : 500;
    return errorResponse(message, status);
  }
}

/* ═══════════════════ ROUTES OBJECTIFS / AUTOMATISATIONS ═══════════════════ */


async function handleUpdateGoal(request) {
  try {
    const { uid } = await authenticate(request);
    const body = await request.json();
    const goalId = String(body.goalId || '').trim().slice(0, 150);
    if (!goalId) return errorResponse('Objectif introuvable.', 400);
    const payoutDestination = body.payoutDestination ? await validatePayoutDestination(body.payoutDestination) : null;
    const userRef = adminDb.collection('users').doc(uid);
    const goalsRef = userRef.collection('goals');
    const goalRef = goalsRef.doc(goalId);
    const reservationsRef = userRef.collection('goal_quota_reservations');
    const result = await adminDb.runTransaction(async (transaction) => {
      const [userSnap, goalSnap, goalsSnap, reservationsSnap] = await Promise.all([
        transaction.get(userRef), transaction.get(goalRef), transaction.get(goalsRef), transaction.get(reservationsRef),
      ]);
      if (!userSnap.exists || !goalSnap.exists) throw new Error('Objectif introuvable.');
      const userData = userSnap.data();
      const current = goalSnap.data();
      const premium = isPremiumAccount(userData);
      const patch = { updatedAt: FieldValue.serverTimestamp() };
      if (payoutDestination) patch.payoutDestination = payoutDestination;
      if (body.name !== undefined) {
        const value = String(body.name || '').trim().slice(0, 100);
        if (!value) throw new Error('Le nom ne peut pas être vide.');
        patch.name = value;
      }
      if (body.categoryId !== undefined) patch.categoryId = String(body.categoryId || 'savings').trim().slice(0, 80);
      if (body.imageUrl !== undefined) patch.imageUrl = isValidCloudinaryAvatarUrl(body.imageUrl) ? String(body.imageUrl).slice(0, 2048) : '';
      if (body.purposeType !== undefined) {
        const allowedPurposes = ['personal', 'family', 'child', 'partner', 'emergency', 'project', 'other'];
        const requestedPurpose = String(body.purposeType || 'personal');
        patch.purposeType = allowedPurposes.includes(requestedPurpose) ? requestedPurpose : 'personal';
      }
      if (body.beneficiaryName !== undefined) patch.beneficiaryName = String(body.beneficiaryName || '').trim().slice(0, 100);
      if (body.beneficiaryRelation !== undefined) patch.beneficiaryRelation = String(body.beneficiaryRelation || '').trim().slice(0, 60);
      if (body.description !== undefined) patch.description = String(body.description || '').trim().slice(0, 500);
      if (body.rulesEnabled !== undefined) patch.rulesEnabled = body.rulesEnabled === true;
      if (body.rulesText !== undefined) patch.rulesText = body.rulesEnabled === false ? '' : String(body.rulesText || '').trim().slice(0, 1200);
      if (body.targetAmount !== undefined) {
        const rawTarget = body.targetAmount === null || String(body.targetAmount).trim() === '' ? null : Math.round(Number(body.targetAmount));
        if (current.type === 'goal') {
          if (!Number.isSafeInteger(rawTarget) || rawTarget <= 0 || rawTarget > 1_000_000_000) throw new Error('Montant cible invalide.');
          patch.targetAmount = rawTarget;
        } else if (rawTarget === null) {
          patch.targetAmount = FieldValue.delete();
        } else {
          if (!Number.isSafeInteger(rawTarget) || rawTarget <= 0 || rawTarget > 1_000_000_000) throw new Error('Montant cible invalide.');
          patch.targetAmount = rawTarget;
        }
      }
      if (body.frequencyDays !== undefined) patch.frequencyDays = Math.max(1, Math.min(365, Math.floor(Number(body.frequencyDays) || 7)));
      if (current.type === 'goal' && body.penaltyEnabled !== undefined) {
        patch.penaltyEnabled = body.penaltyEnabled === true;
        patch.penaltyRate = GOAL_LATE_PENALTY_RATE;
        patch.penaltyPolicyStartedOn = current.penaltyPolicyStartedOn || GOAL_PENALTY_EFFECTIVE_DATE;
      }
      if (body.pinned !== undefined) patch.pinned = body.pinned === true;
      const nextStart = String(body.startDate ?? current.startDate ?? '');
      const nextDeadline = String(body.deadline ?? current.deadline ?? '');
      const datesChanged = body.startDate !== undefined || body.deadline !== undefined;
      if (datesChanged && current.type === 'goal') {
        if (!/^\d{4}-\d{2}-\d{2}$/.test(nextStart) || !/^\d{4}-\d{2}-\d{2}$/.test(nextDeadline) || nextDeadline <= nextStart) throw new Error('Vérifie les dates de ton objectif.');
        if (!premium && new Date(`${nextDeadline}T12:00:00`) > addMonthsSafe(nextStart, 2)) throw new Error('Avec le compte gratuit, un objectif peut durer jusqu’à deux mois.');
        if (!premium) {
          const wanted = new Set(monthKeysBetween(nextStart, nextDeadline));
          const occupiedByOther = reservationsSnap.docs.some((document) => wanted.has(document.id) && document.data()?.goalId !== goalId);
          const legacyOverlap = goalsSnap.docs.some((document) => {
            if (document.id === goalId) return false;
            const item = document.data();
            if (item.type !== 'goal' || item.closed || item.withdrawnAt || !item.startDate || !item.deadline) return false;
            return monthKeysBetween(String(item.startDate), String(item.deadline)).some((month) => wanted.has(month));
          });
          if (occupiedByOther || legacyOverlap) throw new Error('Cette période chevauche déjà un autre objectif.');
          for (const reservation of reservationsSnap.docs) {
            if (reservation.data()?.goalId === goalId && !wanted.has(reservation.id)) transaction.delete(reservation.ref);
          }
          for (const month of wanted) {
            const reservation = reservationsSnap.docs.find((document) => document.id === month);
            if (!reservation) transaction.create(reservationsRef.doc(month), { goalId, month, createdAt: FieldValue.serverTimestamp() });
          }
        }
        patch.startDate = nextStart;
        patch.deadline = nextDeadline;
      }
      transaction.update(goalRef, patch);
      return { id: goalId };
    });
    return NextResponse.json({ success: true, ...result });
  } catch (error) { return errorResponse(error.message || 'Impossible de modifier cet objectif.', 400); }
}

async function handleDeleteGoal(request) {
  try {
    const { uid } = await authenticate(request);
    const body = await request.json();
    const goalId = String(body.goalId || '').trim();
    if (!goalId) return errorResponse('Objectif introuvable.', 400);
    const userRef = adminDb.collection('users').doc(uid);
    const goalRef = userRef.collection('goals').doc(goalId);
    const depositsRef = goalRef.collection('deposits');
    await adminDb.runTransaction(async (transaction) => {
      const [goalSnap, depositsSnap] = await Promise.all([transaction.get(goalRef), transaction.get(depositsRef)]);
      if (!goalSnap.exists) throw new Error('Cette épargne n’existe plus.');
      const totalDeposited = depositsSnap.docs.reduce((sum, item) => sum + (Number(item.data().amount) || 0), 0);
      if (totalDeposited > 0) throw new Error('Cette épargne contient déjà de l’argent. Retire d’abord les fonds depuis sa fiche avant de la supprimer.');
      depositsSnap.docs.forEach((item) => transaction.delete(item.ref));
      transaction.delete(goalRef);
      // Les réservations mensuelles sont conservées : supprimer une épargne ne rend pas le quota gratuit.
    });
    return NextResponse.json({ success: true });
  } catch (error) { return errorResponse(error.message || 'Impossible de supprimer cette épargne.', 400); }
}

async function handleFundGoal(request) {
  try {
    const decoded = await authenticate(request);
    const body = await request.json().catch(() => ({}));
    const goalId = String(body.goalId || '').trim();
    const amount = Math.round(Number(body.amount));
    if (!goalId || !Number.isSafeInteger(amount) || amount < 100 || amount > 1_000_000_000) return errorResponse('Montant invalide.', 400);

    const userRef = adminDb.collection('users').doc(decoded.uid);
    const goalRef = userRef.collection('goals').doc(goalId);
    const [initialGoal, initialDeposits] = await Promise.all([goalRef.get(), goalRef.collection('deposits').get()]);
    if (!initialGoal.exists) return errorResponse('Cette épargne n’existe plus.', 404);
    const goalData = initialGoal.data() || {};
    const payoutDestination = goalData.payoutDestination;
    if (!payoutDestination) return errorResponse('Configure d’abord le moyen de réception de cette épargne.', 409);
    const initialTotalDeposited = initialDeposits.docs.reduce((sum, doc) => sum + (Number(doc.data()?.amount) || 0), 0);
    const initialReserve = Math.max(0, Number(goalData.payoutReserveXAF) || 0);
    const payoutQuote = await calculateWithdrawalReserve(initialTotalDeposited + amount, payoutDestination);
    const payoutReserveDelta = Math.max(0, payoutQuote.providerFeeXAF - initialReserve);
    const totalDebit = amount + payoutReserveDelta;

    await adminDb.runTransaction(async (transaction) => {
      const [userDoc, goalDoc, depositsSnap] = await Promise.all([
        transaction.get(userRef), transaction.get(goalRef), transaction.get(goalRef.collection('deposits')),
      ]);
      if (!userDoc.exists) throw new Error('Profil utilisateur introuvable.');
      if (!goalDoc.exists) throw new Error('Cette épargne n’existe plus.');
      const currentGoal = goalDoc.data() || {};
      if (currentGoal.withdrawalPending || currentGoal.withdrawnAt) throw new Error('Un retrait est déjà en cours pour cette épargne.');
      if (!currentGoal.payoutDestination) throw new Error('Configure d’abord le moyen de réception de cette épargne.');
      const freshTotalDeposited = depositsSnap.docs.reduce((sum, doc) => sum + (Number(doc.data()?.amount) || 0), 0);
      const freshReserve = Math.max(0, Number(currentGoal.payoutReserveXAF) || 0);
      if (freshTotalDeposited !== initialTotalDeposited || freshReserve !== initialReserve) {
        throw new Error('Cette épargne vient d’être modifiée. Actualise-la puis réessaie pour recalculer les frais.');
      }
      const freshReserveDelta = Math.max(0, payoutQuote.providerFeeXAF - freshReserve);
      const freshTotalDebit = amount + freshReserveDelta;
      const currentBalance = Math.max(0, Number(userDoc.data()?.balance) || 0);
      if (currentBalance < freshTotalDebit) {
        throw new Error('Solde Pata insuffisant. Il faut ' + freshTotalDebit.toLocaleString('fr-FR') + ' FCFA pour le versement et la réserve de retrait.');
      }
      transaction.update(userRef, { balance: currentBalance - freshTotalDebit });
      transaction.create(goalRef.collection('deposits').doc(), {
        amount, date: getDoualaDateKey(), source: 'wallet',
        payoutReserveXAF: freshReserveDelta,
        createdAt: FieldValue.serverTimestamp(),
      });
      transaction.update(goalRef, {
        payoutReserveXAF: payoutQuote.providerFeeXAF,
        payoutReserveUpdatedAt: FieldValue.serverTimestamp(),
      });
    });
    return NextResponse.json({
      success: true, amount, payoutReserveXAF: payoutReserveDelta,
      totalDebited: totalDebit,
    });
  } catch (error) { return errorResponse(error.message || 'Impossible de verser cette somme.', 400); }
}

async function handleRepayLoan(request) {
  try {
    const decoded = await authenticate(request);
    const body = await request.json();
    const { goalId, amount } = body;
    if (!goalId || !amount || amount <= 0) return errorResponse('Montant invalide.');

    const userRef = adminDb.collection('users').doc(decoded.uid);
    const goalRef = adminDb.collection('users').doc(decoded.uid).collection('goals').doc(goalId);

    await adminDb.runTransaction(async (t) => {
      const userDoc = await t.get(userRef);
      const goalDoc = await t.get(goalRef);
      if (userDoc.data().balance < amount) throw new Error('Solde insuffisant pour rembourser.');
      const currentDebt = goalDoc.data().debtBalance || 0;
      t.update(userRef, { balance: userDoc.data().balance - amount });
      t.update(goalRef, { debtBalance: Math.max(0, currentDebt - amount) });
    });
    return NextResponse.json({ success: true });
  } catch (error) { return errorResponse(error.message, 400); }
}

async function handleGoalWithdraw(request) {
  try {
    const decoded = await authenticate(request);
    const body = await request.json();
    const goalRef = adminDb.collection('users').doc(decoded.uid).collection('goals').doc(body.goalId);
    const userRef = adminDb.collection('users').doc(decoded.uid);

    const result = await adminDb.runTransaction(async (t) => {
      const goalDoc = await t.get(goalRef);
      const depositsSnap = await t.get(goalRef.collection('deposits'));
      if (!goalDoc.exists) throw new Error('Cette épargne n’existe plus.');
      const goalData = goalDoc.data() || {};
      const deposits = depositsSnap.docs.map((document) => document.data() || {});
      const totalDeposited = deposits.reduce((sum, item) => sum + (Number(item.amount) || 0), 0);
      const debt = Number(goalData.debtBalance) || 0;
      const latePenalty = goalData.type === 'piggybank' ? 0 : (computeGoalPlan(goalData, deposits)?.penalty || 0);
      const netRefund = Math.max(0, totalDeposited - debt - latePenalty);

      if (netRefund > 0) {
        const userDoc = await t.get(userRef);
        t.update(userRef, { balance: (userDoc.data().balance || 0) + netRefund });
      }
      t.delete(goalRef);
      depositsSnap.docs.forEach(d => t.delete(d.ref));
      return { totalDeposited, debt, latePenalty, netRefund };
    });
    return NextResponse.json({ success: true, ...result });
  } catch (error) { return errorResponse(error.message, 500); }
}

async function handleGoalCancel(request) {
  try {
    const decoded = await authenticate(request);
    const body = await request.json();
    const goalRef = adminDb.collection('users').doc(decoded.uid).collection('goals').doc(body.goalId);
    const userRef = adminDb.collection('users').doc(decoded.uid);

    const result = await adminDb.runTransaction(async (t) => {
      const goalDoc = await t.get(goalRef);
      const depositsSnap = await t.get(goalRef.collection('deposits'));
      if (!goalDoc.exists) throw new Error('Cette épargne n’existe plus.');
      const goalData = goalDoc.data() || {};
      const deposits = depositsSnap.docs.map((document) => document.data() || {});
      const totalDeposited = deposits.reduce((sum, item) => sum + (Number(item.amount) || 0), 0);
      const debt = Number(goalData.debtBalance) || 0;
      const latePenalty = goalData.type === 'piggybank' ? 0 : (computeGoalPlan(goalData, deposits)?.penalty || 0);
      const cancelPenalty = goalData.type === 'piggybank' ? 0 : Math.round(totalDeposited * 0.10);
      const netRefund = Math.max(0, totalDeposited - debt - latePenalty - cancelPenalty);

      if (netRefund > 0) {
        const userDoc = await t.get(userRef);
        t.update(userRef, { balance: (userDoc.data().balance || 0) + netRefund });
      }
      t.delete(goalRef);
      depositsSnap.docs.forEach(d => t.delete(d.ref));
      return { totalDeposited, debt, latePenalty, cancelPenalty, netRefund };
    });
    return NextResponse.json({ success: true, ...result });
  } catch (error) { return errorResponse(error.message, 500); }
}

async function handleAutomationsRun(request) {
  try {
    const decoded = await authenticate(request);
    const result = await runAutomationForUser(decoded.uid);
    return NextResponse.json({ success: true, ...result });
  } catch (error) {
    console.error('[API] Automation run error:', error.message);
    return errorResponse(error.message || 'Erreur lors de l’exécution des automatisations.', 500);
  }
}

async function handleAutomationsScheduler(request) {
  try {
    const expectedSecret = process.env.CRON_SECRET;
    const authHeader = request.headers.get('authorization') || '';
    const suppliedSecret = authHeader.startsWith('Bearer ')
      ? authHeader.slice(7)
      : request.headers.get('x-cron-secret');
    if (!expectedSecret || suppliedSecret !== expectedSecret) {
      return errorResponse('Accès au planificateur refusé.', 401);
    }

    const usersSnapshot = await adminDb.collection('users').get();
    let executed = 0;
    let skipped = 0;
    let completed = 0;
    let weeklyReportsGenerated = 0;
    const batchSize = 5;
    for (let offset = 0; offset < usersSnapshot.docs.length; offset += batchSize) {
      const batch = usersSnapshot.docs.slice(offset, offset + batchSize);
      const results = await Promise.all(batch.map(async (userDoc) => {
        const userResult = { executed: 0, skipped: 0, completed: 0, weeklyReportsGenerated: 0 };
        try {
          const automationResult = await runAutomationForUser(userDoc.id);
          userResult.executed += automationResult.executed;
          userResult.skipped += automationResult.skipped;
          userResult.completed += automationResult.completed;
          try {
            const weeklyReport = await generateWeeklyReportForUser(userDoc.id);
            if (weeklyReport.generated) {
              userResult.weeklyReportsGenerated += 1;
              const profileData = userDoc.data() || {};
              if (profileData.email && String(profileData.email).includes('@')) {
                try {
                  await sendPataEmail({
                    to: profileData.email,
                    subject: 'Ton bilan hebdomadaire est disponible',
                    html: financialReminderEmail({
                      name: profileData.displayName,
                      headline: 'Ton bilan hebdomadaire est prêt',
                      message: 'Ton résumé de la semaine est disponible dans Pata. Tu peux retrouver tes revenus, tes dépenses courantes, tes objectifs d’épargne et les évolutions de ton budget, puis décider des ajustements utiles pour la semaine qui commence.',
                      targetUrl: '/reports',
                    }),
                    idempotencyKey: 'pata-weekly-report-email-' + userDoc.id + '-' + weeklyReport.weekStart,
                  });
                } catch (emailError) { console.warn('[WEEKLY REPORT EMAIL]', userDoc.id, emailError.message || emailError); }
              }
              const notificationId = `weekly-${weeklyReport.weekStart}`;
              const summaryIncome = Number(weeklyReport.totalIncome) || 0;
              const summaryExpense = Number(weeklyReport.totalExpense) || 0;
              const summaryPreview = summaryIncome || summaryExpense ? `Cette semaine : ${summaryIncome.toLocaleString('fr-FR')} FCFA de revenus et ${summaryExpense.toLocaleString('fr-FR')} FCFA de dépenses.` : 'Ton suivi de la semaine est prêt.';
              const personalized = personalizeNotification({ title: 'Ton bilan hebdomadaire est disponible', body: summaryPreview + ' Ouvre Pata pour voir le détail et les conseils.', url: '/reports', tag: notificationId, source: 'weekly_report' }, profileData);
              const { title, body } = personalized;
              await userDoc.ref.collection('notifications').doc(notificationId).set({
                title, body, target: '/reports', source: 'weekly_report', weekStart: weeklyReport.weekStart, weekEnd: weeklyReport.weekEnd,
                read: false, readAt: null, createdAt: FieldValue.serverTimestamp(),
              }, { merge: true });
              try { await sendPataPushToUser(userDoc.ref, personalized, getPataAppUrl(request), profileData); }
              catch (pushError) { console.warn('[WEEKLY REPORT PUSH]', userDoc.id, pushError.code || pushError.message); }

            }
          } catch (reportError) {
            console.error(`[CRON] Rapport hebdomadaire non généré pour ${userDoc.id}:`, reportError.message);
          }
        } catch (userError) {
          // Une donnée invalide chez un utilisateur ne doit pas bloquer les autres.
          userResult.skipped += 1;
          console.error(`[CRON] Automatisations ignorées pour ${userDoc.id}:`, userError.message);
        }
        return userResult;
      }));
      results.forEach((result) => {
        executed += result.executed;
        skipped += result.skipped;
        completed += result.completed;
        weeklyReportsGenerated += result.weeklyReportsGenerated;
      });
    }
    return NextResponse.json({ success: true, checkedUsers: usersSnapshot.size, executed, skipped, completed, weeklyReportsGenerated });
  } catch (error) {
    console.error('[API] Automation scheduler error:', error.message);
    return errorResponse('Échec du planificateur des automatisations.', 500);
  }
}

/* ═══════════════════ ROUTES IA ═══════════════════ */

async function reserveDailyAIQuota(uid, { premiumOnly = false } = {}) {
  const userRef = adminDb.collection('users').doc(uid);
  return adminDb.runTransaction(async (transaction) => {
    const userSnap = await transaction.get(userRef);
    if (!userSnap.exists) throw new Error('Utilisateur introuvable.');
    const userData = userSnap.data();
    if (premiumOnly && !isPremiumAccount(userData)) {
      return { allowed: false, premiumRequired: true, isPremium: false, reserved: false };
    }
    if (isPremiumAccount(userData)) return { allowed: true, isPremium: true, reserved: false };

    const today = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Africa/Douala', year: 'numeric', month: '2-digit', day: '2-digit',
    }).format(new Date());
    let stats = userData.dailyStats || {};
    if (stats.lastResetDate !== today) stats = { aiCount: 0, lastResetDate: today };
    const count = Number(stats.aiCount) || 0;
    if (count >= PLAN_LIMITS.FREE.dailyAI) {
      return { allowed: false, remaining: 0, limit: PLAN_LIMITS.FREE.dailyAI, isPremium: false, reserved: false };
    }
    transaction.update(userRef, {
      dailyStats: { aiCount: count + 1, lastResetDate: today },
    });
    return { allowed: true, remaining: PLAN_LIMITS.FREE.dailyAI - count - 1, isPremium: false, reserved: true, date: today };
  });
}

async function releaseDailyAIQuota(uid, reservedDate) {
  if (!reservedDate) return;
  const userRef = adminDb.collection('users').doc(uid);
  await adminDb.runTransaction(async (transaction) => {
    const userSnap = await transaction.get(userRef);
    if (!userSnap.exists) return;
    const stats = userSnap.data().dailyStats || {};
    if (stats.lastResetDate !== reservedDate) return;
    transaction.update(userRef, {
      dailyStats: { ...stats, aiCount: Math.max(0, (Number(stats.aiCount) || 0) - 1) },
    });
  });
}

function isPremiumAccount(data = {}) {
  const value = data.premiumUntil;
  const expiry = value?.toDate ? value.toDate() : new Date(value || 0);
  return Number.isFinite(expiry.getTime()) && expiry > new Date();
}

async function handleAIChats(request) {
  try {
    const { uid } = await authenticate(request);
    const url = new URL(request.url);
    const chatId = String(url.searchParams.get('id') || '').trim().slice(0, 150);
    const chatsRef = adminDb.collection('users').doc(uid).collection('ai_chats');

    if (chatId) {
      if (chatId.includes('/')) return errorResponse('Identifiant de discussion invalide.', 400);
      // Le contenu complet d'une seule discussion n'est lu qu'après son ouverture.
      const snapshot = await chatsRef.doc(chatId).get();
      if (!snapshot.exists) return errorResponse('Cette discussion n’existe plus.', 404);
      const data = snapshot.data() || {};
      const messages = Array.isArray(data.messages) ? data.messages.map((message) => ({
        role: message?.role === 'assistant' ? 'assistant' : 'user',
        content: typeof message?.content === 'string' ? message.content : null,
        wasAudio: message?.wasAudio === true,
        generatedImage: typeof message?.generatedImage === 'string' ? message.generatedImage : null,
      })) : [];
      return NextResponse.json({
        success: true,
        chat: {
          id: snapshot.id,
          title: String(data.title || 'Discussion sans titre').slice(0, 120),
          source: data.source === 'notification' ? 'notification' : 'assistant',
          pinned: data.pinned === true,
          createdAt: serializeAdminValue(data.createdAt || null),
          updatedAt: serializeAdminValue(data.updatedAt || data.createdAt || null),
          messageCount: Number.isFinite(Number(data.messageCount)) ? Number(data.messageCount) : messages.length,
          messages,
        },
      });
    }

    // Projection Firestore : les documents complets contiennent l'historique
    // des messages. Ne lire que les métadonnées pour dessiner la liste latérale.
    const snapshot = await chatsRef
      .select('title', 'source', 'pinned', 'createdAt', 'updatedAt', 'messageCount', 'lastMessagePreview')
      .orderBy('updatedAt', 'desc')
      .limit(100)
      .get();
    const chats = snapshot.docs.map((document) => {
      const data = document.data() || {};
      return {
        id: document.id,
        title: String(data.title || 'Discussion sans titre').slice(0, 120),
        source: data.source === 'notification' ? 'notification' : 'assistant',
        pinned: data.pinned === true,
        createdAt: serializeAdminValue(data.createdAt || null),
        updatedAt: serializeAdminValue(data.updatedAt || data.createdAt || null),
        messageCount: Math.max(0, Number(data.messageCount) || 0),
        lastMessagePreview: String(data.lastMessagePreview || '').slice(0, 140),
      };
    });
    return NextResponse.json({ success: true, chats, hasMore: snapshot.size >= 100 });
  } catch (error) {
    return errorResponse(error.message || 'Impossible de charger les discussions IA.', 401);
  }
}

async function handleAIChat(request) {
  let reservedQuota = null;
  let uid = null;
  let hasSuccessfulToolExecution = false;
  try {
    const decoded = await authenticate(request);
    uid = decoded.uid;
    const body = await request.json();
    const requestedLanguage = body.language === 'en' ? 'en' : 'fr';
    const mode = body.mode === 'audio' ? 'audio' : 'text';
    const incomingMessages = Array.isArray(body.messages) ? body.messages : [];
    if (!incomingMessages.length) return errorResponse('Messages requis.', 400);

    const history = incomingMessages.slice(-10).map((message, index, list) => {
      const content = String(message.content || '');
      const isLast = index === list.length - 1;
      const legalDocument = content.includes('CONTENU DU DOCUMENT :');
      const contentLimit = legalDocument && isLast ? 6000 : isLast ? 1800 : 650;
      return {
        role: message.role === 'assistant' ? 'assistant' : 'user',
        content: content.slice(-contentLimit),
      };
    }).filter((message) => message.content.trim());
    if (!history.length || history[history.length - 1].role !== 'user') {
      return errorResponse('Le dernier message utilisateur est manquant.', 400);
    }
    const latestUserText = history[history.length - 1].content;
    const notificationMode = body.notificationMode === true;
    const normalizedLatestText = latestUserText.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
    const needsCotisationRoster = /\b(membres?|participants?|liste|qui a paye|qui a verse|beneficiaire|prochain tour|prochain beneficiaire|ordre de passage|ordre des tours|paiements des membres|versements des membres|retard des membres|membres en retard|qui est en retard)\b/.test(normalizedLatestText);
    const notificationConversationId = notificationMode
      ? String(body.notificationConversationId || body.clientRequestId || '').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 100)
      : '';
    if (notificationMode && !notificationConversationId) {
      return errorResponse('Identifiant de conversation par notification manquant.', 400);
    }

    const userRef = adminDb.collection('users').doc(uid);
    const notificationSessionRef = notificationMode
      ? userRef.collection('ai_notification_sessions').doc(notificationConversationId)
      : null;
    const notificationChatRef = notificationMode
      ? userRef.collection('ai_chats').doc(notificationConversationId)
      : null;
    const [quota, notificationChatSnap] = await Promise.all([
      reserveDailyAIQuota(uid, { premiumOnly: notificationMode }),
      notificationChatRef ? notificationChatRef.get() : Promise.resolve(null),
    ]);
    const previousNotificationMessages = notificationMode && notificationChatSnap?.exists
      ? (Array.isArray(notificationChatSnap.data()?.messages) ? notificationChatSnap.data().messages : [])
          .slice(-10)
          .map((message) => ({
            role: message?.role === 'assistant' ? 'assistant' : 'user',
            content: String(message?.content || '').slice(-900),
          }))
          .filter((message) => message.content.trim())
      : [];
    const latestIntent = classifyAIRequest(latestUserText);
    const isContextualFollowUp = notificationMode
      && previousNotificationMessages.length > 0
      && (latestUserText.trim().split(/\s+/).filter(Boolean).length <= 8
        || /^(et|alors|dans ce cas|pourquoi|combien|quelle|quelles|quel|quels|aujourd'hui|demain|hier|et si|cela|ca|ce montant)\b/i.test(latestUserText.trim()));
    const inheritedIntent = isContextualFollowUp
      ? classifyAIRequest([
          ...previousNotificationMessages.filter((message) => message.role === 'user').slice(-2).map((message) => message.content),
          latestUserText,
        ].join(' '))
      : latestIntent;
    const intent = {
      ...latestIntent,
      needsDebts: latestIntent.needsDebts || inheritedIntent.needsDebts,
      needsFinancialTargets: latestIntent.needsFinancialTargets || inheritedIntent.needsFinancialTargets,
      needsIncomes: latestIntent.needsIncomes || inheritedIntent.needsIncomes,
      needsExpenses: latestIntent.needsExpenses || inheritedIntent.needsExpenses,
      needsGoals: latestIntent.needsGoals || inheritedIntent.needsGoals,
      needsBudgets: latestIntent.needsBudgets || inheritedIntent.needsBudgets,
      needsAutomations: latestIntent.needsAutomations || inheritedIntent.needsAutomations,
      needsCategories: latestIntent.needsCategories || inheritedIntent.needsCategories,
      needsProjects: latestIntent.needsProjects || inheritedIntent.needsProjects,
      needsVital: latestIntent.needsVital || inheritedIntent.needsVital,
      needsReports: latestIntent.needsReports || inheritedIntent.needsReports,
      needsActivityLog: latestIntent.needsActivityLog || inheritedIntent.needsActivityLog,
      cotisations: latestIntent.cotisations || inheritedIntent.cotisations,
      dailySpending: latestIntent.dailySpending || inheritedIntent.dailySpending,
      spendingCapacity: latestIntent.spendingCapacity || inheritedIntent.spendingCapacity,
      spendingDecision: latestIntent.spendingDecision || inheritedIntent.spendingDecision,
    };
    // Ne jamais réactiver une action financière à partir d’un ancien tour :
    // les outils de mutation sont sélectionnés uniquement avec le message actuel.
    const requestTools = selectAIToolsForIntent(AI_TOOLS, latestIntent, latestUserText);
    if (!quota.allowed) {
      const message = quota.premiumRequired
        ? (requestedLanguage === 'en'
          ? 'The Mč notification conversation is a Premium feature. Activate Premium in Pata to continue.'
          : 'La conversation Mč depuis les notifications est réservée à Pata Premium. Active Premium pour continuer.')
        : (requestedLanguage === 'en'
          ? 'You have used your 3 free assistant messages for today. You can try again tomorrow or explore Premium.'
          : "Tu as utilisé tes 3 utilisations gratuites de l’assistante aujourd’hui. Tu pourras recommencer demain ou découvrir Premium.");
      return errorResponse(message, 403);
    }
    if (quota.reserved) reservedQuota = quota.date;

    const reportPeriod = resolveAIReportPeriod(latestUserText, getDoualaToday());
    const emptySnapshot = { docs: [] };
    const includeIncomeContext = intent.needsIncomes || intent.overview;
    const includeExpenseContext = intent.needsExpenses || intent.overview;
    const needsCompletePeriodRows = intent.dailySpending || intent.spendingCapacity || intent.spendingDecision;
    const incomePeriodQuery = userRef.collection('incomes')
      .where('date', '>=', reportPeriod.startDate).where('date', '<=', reportPeriod.endDate);
    const expensePeriodQuery = userRef.collection('expenses')
      .where('date', '>=', reportPeriod.startDate).where('date', '<=', reportPeriod.endDate);
    const [
      userDoc, incomesSnap, expensesSnap, incomePeriodAggregateSnap, neutralIncomePeriodRowsSnap, expensePeriodAggregateSnap,
      debtsSnap, financialTargetSnap, goalsSnap, budgetsSnap, automationsSnap,
      memorySnap, categoriesSnap, projectsSnap, cotisationMembershipsSnap, activityLogSnap, weeklyReportsSnap,
      notificationSessionSnap,
    ] = await Promise.all([
      userRef.get(),
      includeIncomeContext
        ? (needsCompletePeriodRows ? incomePeriodQuery.orderBy('date', 'desc').get() : incomePeriodQuery.orderBy('date', 'desc').limit(30).get())
        : Promise.resolve(emptySnapshot),
      includeExpenseContext
        ? (needsCompletePeriodRows ? expensePeriodQuery.orderBy('date', 'desc').get() : expensePeriodQuery.orderBy('date', 'desc').limit(30).get())
        : Promise.resolve(emptySnapshot),
      includeIncomeContext && !needsCompletePeriodRows
        ? incomePeriodQuery.aggregate({ total: AggregateField.sum('amount'), count: AggregateField.count() }).get()
        : Promise.resolve(null),
      includeIncomeContext && !needsCompletePeriodRows
        ? incomePeriodQuery.where('neutralFlow', '==', true).get()
        : Promise.resolve(emptySnapshot),
      includeExpenseContext && !needsCompletePeriodRows
        ? expensePeriodQuery.aggregate({ total: AggregateField.sum('amount'), count: AggregateField.count() }).get()
        : Promise.resolve(null),
      intent.needsDebts ? userRef.collection('debts').orderBy('createdAt', 'desc').limit(25).get() : Promise.resolve(emptySnapshot),
      intent.needsFinancialTargets ? userRef.collection('financialTargets').doc(getDoualaMonthKey()).get() : Promise.resolve(null),
      intent.needsGoals ? userRef.collection('goals').limit(15).get() : Promise.resolve(emptySnapshot),
      intent.needsBudgets ? userRef.collection('budgets').where('month', '==', getDoualaMonthKey()).limit(100).get() : Promise.resolve(emptySnapshot),
      intent.needsAutomations ? userRef.collection('automations').limit(15).get() : Promise.resolve(emptySnapshot),
      intent.memory ? userRef.collection('ai_memory').doc('profile').get() : Promise.resolve(null),
      intent.needsCategories ? userRef.collection('categories').limit(40).get() : Promise.resolve(emptySnapshot),
      intent.needsProjects ? userRef.collection('projects').orderBy('createdAt', 'desc').limit(15).get() : Promise.resolve(emptySnapshot),
      intent.cotisations ? userRef.collection('cotisationMemberships').limit(12).get() : Promise.resolve(emptySnapshot),
      intent.needsActivityLog ? userRef.collection('activity_log').orderBy('deletedAt', 'desc').limit(15).get() : Promise.resolve(emptySnapshot),
      intent.needsReports ? userRef.collection('weekly_reports').orderBy('weekStart', 'desc').limit(4).get() : Promise.resolve(emptySnapshot),
      notificationSessionRef ? notificationSessionRef.get() : Promise.resolve(null),
    ]);

    const goalsWithDeposits = intent.needsGoals
      ? await Promise.all(goalsSnap.docs.map(async (goalDoc) => {
          // Le modèle n'a besoin que du total versé, pas des 40 lignes d'historique.
          // Une agrégation évite jusqu'à 600 lectures de versements sur 15 objectifs.
          const depositsSummary = await goalDoc.ref.collection('deposits')
            .aggregate({ total: AggregateField.sum('amount') })
            .get();
          return {
            id: goalDoc.id,
            ...goalDoc.data(),
            totalDeposited: Math.max(0, Number(depositsSummary.data()?.total) || 0),
            deposits: [],
          };
        }))
      : [];

    let cotisationData = [];
    if (intent.cotisations) {
      cotisationData = (await Promise.all(cotisationMembershipsSnap.docs.map(async (membershipDoc) => {
        const membership = membershipDoc.data() || {};
        const groupRef = adminDb.collection('cotisationGroups').doc(String(membership.groupId || membershipDoc.id));
        const groupSnap = await groupRef.get();
        if (!groupSnap.exists) return null;
        const group = groupSnap.data() || {};
        const meta = await resolveCurrentCotisationCycleMeta(groupRef, group);
        let memberCount = Math.max(0, Math.floor(Number(group.memberCount) || 0));
        if (memberCount === 0) {
          // Compatibilité pour les groupes historiques sans compteur stocké.
          const countSnapshot = await groupRef.collection('members').count().get();
          memberCount = Math.max(0, Number(countSnapshot.data()?.count) || 0);
        }
        const expectedMembers = cotisationExpectedMembers(group, memberCount);
        const cycleRef = groupRef.collection('cycles').doc(meta.cycleKey);
        let members = [];
        let memberContributions = [];
        let myMember = null;
        let mine = {};
        let cycleSnap = null;
        let turnMember = null;

        if (needsCotisationRoster) {
          // Lecture détaillée réservée aux questions sur les participants et leurs paiements.
          const [membersSnap, cycleSnapshot, contributionsSnap] = await Promise.all([
            groupRef.collection('members').limit(50).get(),
            cycleRef.get(),
            cycleRef.collection('contributions').limit(50).get(),
          ]);
          members = membersSnap.docs
            .map((memberDoc) => ({ uid: memberDoc.id, ...memberDoc.data() }))
            .filter((member) => member.active !== false);
          const hasAssignedOrder = Boolean(group.orderConfirmedAt) && members.length > 0
            && members.every((member) => Number.isInteger(Number(member.turnOrder)) && Number(member.turnOrder) >= 1);
          members.sort((a, b) => hasAssignedOrder
            ? Number(a.turnOrder) - Number(b.turnOrder)
            : String(a.displayName || '').localeCompare(String(b.displayName || ''), 'fr'));
          const contributionMap = new Map(contributionsSnap.docs.map((doc) => [doc.id, doc.data()]));
          myMember = members.find((member) => member.uid === uid) || null;
          mine = contributionMap.get(uid) || {};
          turnMember = group.startedAt && members.length ? members[meta.cycleIndex % members.length] : null;
          memberContributions = members.map((member) => {
            const value = contributionMap.get(member.uid) || {};
            const principal = cotisationMoney(value.amount);
            const penalty = cotisationMoney(value.penaltyPaid);
            return {
              position: Number(member.turnOrder) || null,
              displayName: String(member.displayName || 'Membre'),
              principalPaid: principal,
              penaltyPaid: penalty,
              remainingPrincipal: Math.max(0, cotisationMoney(group.contributionAmount) - principal),
            };
          });
          cycleSnap = cycleSnapshot;
        } else {
          // Par défaut, on ne lit que le profil du membre courant, son versement
          // et les quelques fiches nécessaires pour identifier le bénéficiaire.
          const [myMemberSnap, cycleSnapshot, myContributionSnap] = await Promise.all([
            groupRef.collection('members').doc(uid).get(),
            cycleRef.get(),
            cycleRef.collection('contributions').doc(uid).get(),
          ]);
          myMember = myMemberSnap.exists ? { uid, ...myMemberSnap.data() } : null;
          mine = myContributionSnap.data() || {};
          cycleSnap = cycleSnapshot;
          if (group.startedAt && memberCount > 0) {
            const currentPosition = (meta.cycleIndex % memberCount) + 1;
            const nextPosition = ((meta.cycleIndex + 1) % memberCount) + 1;
            const positions = [...new Set([currentPosition, nextPosition])];
            const turnMembersSnap = await groupRef.collection('members')
              .where('turnOrder', 'in', positions)
              .get();
            const membersByPosition = new Map(turnMembersSnap.docs.map((document) => {
              const member = { uid: document.id, ...document.data() };
              return [Number(member.turnOrder), member];
            }));
            turnMember = membersByPosition.get(currentPosition) || null;
          }
          if (myMember) {
            const principal = cotisationMoney(mine.amount);
            const penalty = cotisationMoney(mine.penaltyPaid);
            memberContributions = [{
              position: Number(myMember.turnOrder) || null,
              displayName: String(myMember.displayName || 'Moi'),
              principalPaid: principal,
              penaltyPaid: penalty,
              remainingPrincipal: Math.max(0, cotisationMoney(group.contributionAmount) - principal),
            }];
          }
        }

        const myPaid = cotisationMoney(mine.amount);
        const myPenaltyPaid = cotisationMoney(mine.penaltyPaid);
        const currentUserPenaltyDue = cotisationIsLate(group, meta)
          && myPaid < cotisationMoney(group.contributionAmount) && !myPenaltyPaid
          ? cotisationLateFee(group) : 0;
        const baseTarget = cotisationMoney(cycleSnap?.data()?.baseTargetAmount)
          || cotisationMoney(group.contributionAmount) * expectedMembers;
        const totalCollected = cotisationMoney(cycleSnap?.data()?.totalCollected);
        const targetAmount = cotisationMoney(cycleSnap?.data()?.targetAmount) || baseTarget;
        return {
          id: groupRef.id,
          name: group.name || membership.name || 'Cotisation',
          role: group.ownerId === uid ? 'Chef du groupe' : 'Membre',
          status: group.status || 'active',
          frequency: cotisationFrequencyLabel(group.frequency),
          contributionAmount: cotisationMoney(group.contributionAmount),
          expectedMembers,
          memberCount,
          dueAt: meta.dueAt,
          graceDays: cotisationMoney(group.graceDays),
          lateFeeLabel: cotisationPenaltyLabel(group),
          lateFeeDue: currentUserPenaltyDue,
          myPosition: Number(myMember?.turnOrder) || null,
          myPrincipalPaid: myPaid,
          myPenaltyPaid,
          myRemaining: Math.max(0, cotisationMoney(group.contributionAmount) - myPaid),
          currentBeneficiary: turnMember?.displayName || 'Non défini',
          beneficiaryPosition: Number(turnMember?.turnOrder) || null,
          basePot: baseTarget,
          totalCollected,
          remainingToCollect: Math.max(0, targetAmount - totalCollected),
          cycleStatus: cycleSnap?.data()?.status || (!group.startedAt ? 'NOT_STARTED' : 'OPEN'),
          members: memberContributions,
        };
      }))).filter(Boolean);
    }

    const countedIncomeRows = needsCompletePeriodRows
      ? incomesSnap.docs.map((document) => ({ id: document.id, ...document.data() })).filter(isIncomeCountedAsSource)
      : null;
    const periodIncomeTotal = countedIncomeRows
      ? countedIncomeRows.reduce((sum, item) => sum + (Number(item.amount) || 0), 0)
      : incomePeriodAggregateSnap
        ? Math.max(0, (Number(incomePeriodAggregateSnap.data()?.total) || 0)
          - (neutralIncomePeriodRowsSnap?.docs || [])
            .map((document) => document.data() || {})
            .filter((item) => !isIncomeCountedAsSource(item))
            .reduce((sum, item) => sum + (Number(item.amount) || 0), 0))
        : 0;
    const periodExpenseTotal = expensePeriodAggregateSnap
      ? Math.max(0, Number(expensePeriodAggregateSnap.data()?.total) || 0)
      : expensesSnap.docs.reduce((sum, document) => sum + (Number(document.data()?.amount) || 0), 0);
    const periodIncomeCount = countedIncomeRows
      ? countedIncomeRows.length
      : incomePeriodAggregateSnap
        ? Math.max(0, (Number(incomePeriodAggregateSnap.data()?.count) || 0)
          - (neutralIncomePeriodRowsSnap?.docs || [])
            .filter((document) => !isIncomeCountedAsSource(document.data() || {})).length)
        : 0;
    const periodExpenseCount = expensePeriodAggregateSnap
      ? Math.max(0, Number(expensePeriodAggregateSnap.data()?.count) || 0)
      : expensesSnap.docs.length;
    const userData = {
      profile: userDoc.exists ? userDoc.data() : {},
      today: getDoualaToday(),
      latestUserText,
      reportPeriod,
      financeSummary: {
        startDate: reportPeriod.startDate,
        endDate: reportPeriod.endDate,
        incomeIncluded: includeIncomeContext,
        expenseIncluded: includeExpenseContext,
        totalIncome: includeIncomeContext ? periodIncomeTotal : null,
        totalExpense: includeExpenseContext ? periodExpenseTotal : null,
        incomeCount: includeIncomeContext ? periodIncomeCount : null,
        expenseCount: includeExpenseContext ? periodExpenseCount : null,
      },
      incomes: incomesSnap.docs.map((doc) => ({ id: doc.id, ...doc.data() })),
      expenses: expensesSnap.docs.map((doc) => ({ id: doc.id, ...doc.data() })),
      debts: debtsSnap.docs.map((doc) => ({ id: doc.id, ...doc.data() })),
      financialTargets: financialTargetSnap?.exists ? { id: financialTargetSnap.id, ...financialTargetSnap.data() } : null,
      goals: goalsWithDeposits,
      budgets: budgetsSnap.docs.map((doc) => ({ id: doc.id, ...doc.data() })),
      automations: automationsSnap.docs.map((doc) => ({ id: doc.id, ...doc.data() })),
      memories: Array.isArray(memorySnap?.data()?.facts) ? memorySnap.data().facts : [],
      categories: categoriesSnap.docs.map((doc) => ({ id: doc.id, ...doc.data() })),
      projects: projectsSnap.docs.map((doc) => ({ id: doc.id, ...doc.data() })),
      cotisations: cotisationData,
      activityLog: activityLogSnap.docs.map((doc) => ({ id: doc.id, ...doc.data() })),
      weeklyReports: weeklyReportsSnap.docs.map((doc) => ({ id: doc.id, ...doc.data() })),
    };

    const userName = userData.profile?.displayName?.split(' ')[0] || 'Utilisateur';
    const userContext = buildCompactAIContext(userData, intent);
    const helpKnowledge = buildHelpKnowledgeContext(latestUserText, requestedLanguage);
    const isEnglish = requestedLanguage === 'en';
    const systemPrompt = isEnglish
      ? `You are Mč, Pata's personal finance assistant. Speak with ${userName} in English.
Be natural, patient and clear; never sound rushed. For a simple question, answer in a few clear sentences and explain any important term in plain language. FINANCIAL PERIOD RULE: use only the period stated in the user's latest question and the exact period totals supplied below. If no other period is stated, use the current calendar month from its first day through today in Africa/Douala. Dates are inclusive. Never add operations from previous months or use lifetime profile counters to calculate a period balance. The supplied transaction lists are only examples from within that period; use the exact Firestore aggregate totals for sums and do not recompute totals by adding the sample lines. For a financial review, comparison or advice request, begin with a one-sentence **In brief** summary, then explain the important figures and what they mean. When several figures need comparing, use one compact Markdown table (up to 8 rows and 5 columns) and explain its meaning below. Keep the explanation proportional to the question, avoid repetition, and give up to three practical next steps only when useful. Never invent missing data or describe a limited recent extract as a complete lifetime history. Do not emit raw HTML; use Markdown tables.

Pata helps users track income, expenses, debts and loans, budgets, savings, goals, group contributions, projects, wallet balances and reports. Borrowed money is a neutral cash inflow linked to a debt to repay; it is never earned income. Users can record a debt, identify an individual or bank lender, assign borrowing to a project and track monthly goals. Financial reference amounts are stored in XAF; the profile currency changes display only. The Pata wallet is an internal balance, not a bank account.

SPENDING CAPACITY: When asked what remains spendable or whether a proposed purchase is affordable, use the exact current-month category envelopes and today's transaction facts provided below. A monthly envelope is a category cap, not a user-defined daily limit. The "daily pace available today" is only a recommendation calculated by spreading that category's remaining monthly budget evenly over the remaining days of this month, including today; it is not a saved daily limit. Compare a proposed amount with both the current daily pace and the monthly envelope. If it exceeds today's pace but remains inside the monthly envelope, explain that it uses part of the allowance for later days. If the category is unknown, do not approve it globally: ask which category applies. Never record an intended purchase unless the user clearly asks you to record it.

FINANCIAL RULES: distinguish everyday consumption, project outflows, savings and investments. Savings and investments are not consumption. Cash balance calculations include all outflows. For an expense, use the exact source ID specified by the user; if no source is specified, use only the available permitted allocation. Recorded income cannot be edited: it may only be supplemented with another entry or deleted when explicitly requested. A budget is never income. Funds reserved for a project must remain assigned to that project. A financial action is successful only after a tool confirms success; never guess an amount, ID or result. Ask for clarification when an operation is ambiguous. An existing income entry cannot be edited: offer a new entry or deletion only when explicitly requested. For a dated savings goal, a late fee is calculated only on the amount actually unpaid at the due date, never on the full target; flexible savings pots are excluded. For group contributions, distinguish principal, the 5% service fee and payments actually confirmed.

PATA RULES TO PRESERVE: a dated goal may incur a 7% late fee calculated on the amount actually unpaid at the due date, never on the full target; flexible savings pots are exempt. The separate early-cancellation fee for a dated goal is 10% of the amount already saved. For group contributions, distinguish principal, any late fees and the 5% service fee per payment; only payments confirmed by the provider count as paid. Premium costs XAF 2,500 for 30 days; an eligible referral offer may reduce the first month to XAF 1,250. For analysis, lead with the key number; do not create a report for a short question.

For app support, prefer matching entries from the official Help Center reference below. Answer the user's question directly before adding definitions. Use simple everyday language, short numbered steps and exact menu paths. Distinguish phone navigation from computer navigation. Give one short example when it makes the instruction easier to understand. Do not invent buttons, settings or procedures that are not documented. If the exact answer is not covered, say so and give only the closest verified guidance. To install the Android app, direct the user to Settings > Download Android app or https://www.pata-yam.site/telecharger; explain that they install the official APK and sign in with the same account. The current Android app version is ${androidVersion.version} (version code ${androidVersion.versionCode}); this is not a website version. Projects are available from Expenses with Premium. Special commands @Audio, @Image and @Vision use their dedicated media flows; preserve them exactly.

Use category and transaction labels in the user's selected language when explaining them. Preserve IDs and exact saved values when using financial tools; never change a custom category name or invent a translation that changes its meaning.

OFFICIAL HELP CENTER ANSWERS MATCHING THIS QUESTION:
${helpKnowledge || 'No matching Help Center answer was found. Use only verified support guidance above.'}

Data relevant only to this request:
${userContext}`
      : `Tu es Mč, l’assistante de gestion financière de Pata. Tu échanges en français avec ${userName}.
Réponds naturellement, avec patience et clarté, sans donner l’impression d’être pressée. RÈGLE DE PÉRIODE FINANCIÈRE : utilise uniquement la période mentionnée dans la dernière question de l’utilisateur et les totaux exacts fournis ci-dessous. Si aucune autre période n’est précisée, prends le mois civil en cours, du premier jour du mois jusqu’à aujourd’hui, selon l’heure de Douala. Les dates de début et de fin sont incluses. N’ajoute jamais les opérations des mois précédents et n’utilise pas les compteurs historiques du profil pour calculer un bilan de période. Les listes d’opérations fournies ne sont que des exemples de cette période : utilise les totaux exacts agrégés par Firestore et ne recalcule pas la somme en additionnant ces extraits. Pour une question simple, donne quelques phrases faciles à comprendre et explique les termes importants en mots courants. Pour un bilan, une comparaison ou un conseil financier, commence par un résumé d’une phrase sous **En bref**, puis explique les chiffres importants et ce qu’ils signifient. Lorsque plusieurs chiffres doivent être comparés, utilise un petit tableau Markdown (8 lignes et 5 colonnes maximum), puis explique ce qu’il faut en retenir. Adapte la longueur à la demande, évite les répétitions et propose jusqu’à trois actions concrètes seulement lorsqu’elles sont utiles. N’invente jamais une donnée manquante et ne présente pas un extrait récent comme un historique complet. N’écris pas de HTML brut : utilise les tableaux Markdown.

Pata aide à suivre les revenus, dépenses, dettes et prêts, budgets, épargne, objectifs, cotisations, projets, portefeuille et rapports. Un emprunt est une entrée de trésorerie neutre avec une dette à rembourser : ce n’est jamais un revenu gagné. Tu peux enregistrer une dette, préciser s’il s’agit d’une personne ou d’une banque, affecter l’emprunt à un projet et suivre tes objectifs mensuels. Les montants financiers de référence sont en FCFA; la devise du profil ne change que l’affichage. Le portefeuille Pata est un solde interne, pas un compte bancaire.

CONSEIL AVANT UNE DÉPENSE : quand l’utilisateur demande ce qu’il peut encore dépenser ou si un achat est raisonnable, utilise les enveloppes exactes du mois et les opérations du jour fournies ci-dessous. Une enveloppe mensuelle est un plafond par catégorie, pas une limite quotidienne définie par l’utilisateur. Le « rythme indicatif disponible aujourd’hui » est seulement une recommandation calculée en répartissant le reste de l’enveloppe mensuelle de façon régulière sur les jours restants du mois, aujourd’hui compris ; ce n’est pas un plafond journalier enregistré. Compare le montant envisagé au rythme du jour et au reste mensuel. S’il dépasse le rythme du jour mais reste dans l’enveloppe mensuelle, explique qu’il réduit la marge des jours suivants. Si la catégorie n’est pas connue, ne valide pas globalement la dépense : demande à quelle catégorie elle appartient. N’enregistre jamais une dépense simplement envisagée ; attends une demande claire d’enregistrement.

RÈGLES FINANCIÈRES : distingue consommation quotidienne, sortie liée à un projet, épargne et investissement. L’épargne et les investissements ne sont pas de la consommation. Le solde de trésorerie tient compte de toutes les sorties. Pour une dépense, utilise l’ID exact de la source mentionnée; si la source n’est pas précisée, utilise la répartition disponible autorisée. Les revenus enregistrés ne peuvent pas être modifiés : on peut en ajouter un autre ou supprimer une entrée uniquement sur demande claire. Un budget n’est jamais un revenu. Les fonds réservés à un projet restent affectés à ce projet. Une action financière n’est réussie qu’après le résultat positif de l’outil; ne devine jamais un montant, un ID ou un résultat. Pour une opération ambiguë, demande une précision. Un revenu déjà enregistré ne peut pas être modifié : propose seulement une nouvelle entrée ou la suppression si elle est explicitement demandée. Pour un objectif daté, la majoration est calculée uniquement sur le montant resté impayé à l’échéance, jamais sur toute la cible; les caisses et tirelires libres ne sont pas concernées. Pour une cotisation, distingue le principal, la commission Pata de 2 %, les frais du réseau, la réserve de retrait et les contributions effectivement confirmées.

RÈGLES PATA À CONSERVER : un objectif daté peut avoir une majoration de retard de 7 % calculée sur le montant réellement impayé à l’échéance, jamais sur la cible totale; les caisses et tirelires libres n’y sont pas soumises. Les frais distincts d’annulation d’un objectif daté sont de 10 % du montant déjà épargné. Pour une cotisation, distingue le principal, les majorations éventuelles, la commission Pata de 2 %, les frais d’encaissement du réseau et la réserve des frais de retrait; seuls les versements confirmés par le prestataire sont payés. Premium coûte 2 500 FCFA pour 30 jours; une offre de parrainage admissible peut réduire le premier mois à 1 250 FCFA. Pour les analyses, va droit au chiffre principal; ne fabrique pas un rapport pour une question courte.

Pour l’assistance sur Pata, utilise en priorité les réponses correspondantes du centre d’aide officiel ci-dessous. Réponds directement à la question avant d’ajouter une définition. Utilise des mots simples, des étapes courtes et les chemins exacts dans les menus. Distingue le parcours sur téléphone de celui sur ordinateur. Ajoute un exemple court lorsqu’il aide à comprendre. N’invente pas de bouton, de réglage ou de procédure qui n’est pas documenté. Si la question n’est pas couverte exactement, indique-le clairement et donne uniquement le conseil vérifié le plus proche. Pour installer l’application Android, indique Paramètres > Télécharger l’application Android ou https://www.pata-yam.site/telecharger ; précise qu’il faut installer l’APK officielle puis se connecter avec le même compte. La version Android actuelle est ${androidVersion.version} (code de version ${androidVersion.versionCode}) ; ce n’est pas une version du site web. Les projets sont accessibles depuis Dépenses avec Premium. Les commandes @Audio, @Image et @Vision utilisent leurs parcours multimédias dédiés : conserve-les tels quels.

RÉPONSES DU CENTRE D’AIDE CORRESPONDANT À CETTE QUESTION :
${helpKnowledge || 'Aucune réponse du centre d’aide ne correspond exactement à cette question. Utilise uniquement les indications vérifiées ci-dessus.'}

Données utiles à cette demande uniquement :
${userContext}`;

    const notificationSummary = notificationMode && notificationSessionSnap?.exists
      ? String(notificationSessionSnap.data()?.summary || '').slice(-1000)
      : '';
    const notificationInstructions = notificationMode
      ? (isEnglish
        ? '\\n\\nNOTIFICATION CONVERSATION: This is a short, separate Mč conversation started from the persistent Android notification. Use the compact prior context below only to understand follow-ups. Answer in 1–3 short sentences, ideally under 420 characters. Do not mention or modify the full AssistantChat history.'
        : '\\n\\nCONVERSATION PAR NOTIFICATION : Réponds en 1 à 3 phrases simples, moins de 420 caractères. Aucun tableau, aucune liste, aucune puce, aucun titre Markdown, aucun astérisque, aucun bloc de code ni symbole décoratif. Donne uniquement l’information utile. Cette conversation reste séparée de l’historique de l’assistant ouvert dans l’application.')
        + (notificationSummary ? (isEnglish ? '\\nPrevious notification context: ' : '\\nRésumé de la conversation via notification : ') + notificationSummary : '')
      : '';
    const modelHistory = notificationMode
      ? [...previousNotificationMessages, ...history].slice(-12)
      : history;
    let modelMessages = [
      { role: 'system', content: systemPrompt + notificationInstructions },
      ...modelHistory,
    ];
    const userMessages = modelHistory.filter((message) => message.role === 'user').map((message) => message.content);
    const toolResults = [];
    let reply = '';
    let quickActions = [];
    let retriedForTokenLimit = false;
    for (let round = 0; round < 2; round += 1) {
      let completion;
      try {
        completion = await completeWithGroq(modelMessages, {
          maxTokens: mode === 'audio' ? 850 : 1050,
          temperature: 0.15,
          ...(requestTools.length ? { tools: requestTools } : {}),
          timeoutMs: 45000,
        });
      } catch (completionError) {
        const tokenLimitError = /request too large|requested \d+|tokens per minute|\bTPM\b/i.test(String(completionError.message || ''));
        if (tokenLimitError && !retriedForTokenLimit && !hasSuccessfulToolExecution && toolResults.length === 0) {
          retriedForTokenLimit = true;
          modelMessages = [
            { role: 'system', content: systemPrompt.slice(0, 2600) + (isEnglish ? '\\nKeep the answer brief and use only the data already provided.' : '\\nRéponds brièvement et utilise uniquement les données déjà fournies.') },
            { role: 'user', content: latestUserText.slice(-900) },
          ];
          completion = await completeWithGroq(modelMessages, {
            maxTokens: 420,
            temperature: 0.15,
            ...(requestTools.length ? { tools: requestTools.slice(0, 2) } : {}),
            timeoutMs: 45000,
          });
        } else if (hasSuccessfulToolExecution) {
          const successful = [...toolResults].reverse().find((item) => item.success);
          reply = successful?.result?.message || (isEnglish ? 'The transaction was recorded in Pata. The response service encountered an error, but the recording is confirmed.' : 'L’opération a été enregistrée dans Pata. Le service de réponse a rencontré une erreur, mais l’enregistrement est confirmé.');
          break;
        } else {
          throw completionError;
        }
      }
      const assistantMessage = completion.message;
      const calls = Array.isArray(assistantMessage.tool_calls) ? assistantMessage.tool_calls : [];
      if (!calls.length) {
        reply = String(assistantMessage.content || '').trim();
        break;
      }

      modelMessages.push({
        role: 'assistant',
        content: assistantMessage.content || null,
        tool_calls: calls,
      });
      for (const [callIndex, call] of calls.entries()) {
        const toolName = call.function?.name;
        let result;
        try {
          const requestId = String(body.clientRequestId || '').replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 80);
          result = await executeAITool(uid, toolName, call.function?.arguments || '{}', userMessages, {
            idempotencyKey: requestId ? `${requestId}_${round}_${callIndex}_${toolName}` : null,
          });
          const actionSucceeded = result?.confirmationRequired !== true && result?.success !== false;
          if (actionSucceeded) hasSuccessfulToolExecution = true;
          toolResults.push({ tool: toolName, success: actionSucceeded, result });
        } catch (toolError) {
          result = { success: false, error: toolError.message || 'Action impossible.' };
          toolResults.push({ tool: toolName, success: false, result });
        }
        modelMessages.push({
          role: 'tool',
          tool_call_id: call.id,
          name: toolName,
          content: JSON.stringify(result),
        });
      }
    }

    if (toolResults.some((item) => item.tool === 'activate_premium_from_balance' && item.success)) {
      quickActions.push({ label: isEnglish ? 'View my subscription' : 'Voir mon abonnement', href: '/premium' });
    } else if (toolResults.some((item) => item.tool === 'activate_premium_from_balance' && !item.success)) {
      quickActions.push({ label: isEnglish ? 'Top up my wallet' : 'Recharger mon portefeuille', href: '/wallet' });
    }
    if (toolResults.some((item) => item.tool === 'get_subscription_status')) quickActions.push({ label: isEnglish ? 'Manage Premium' : 'Gérer Premium', href: '/premium' });

    const lastUserText = String(history[history.length - 1]?.content || '').toLowerCase();
    const navigationActions = [
      { pattern: /dépense|depense|expense|spend|purchase|payer|pay|enregistr.*sortie/, label: isEnglish ? 'Open Expenses' : 'Ouvrir Dépenses', href: '/expenses' },
      { pattern: /revenu|income|revenue|salaire|salary|source d'argent|prévision vitale|prevision vitale|forecast/, label: isEnglish ? 'Open Income' : 'Ouvrir Revenus', href: '/income' },
      { pattern: /dette|debt|emprunt|borrow|prêt|loan|pret|créance|creance/, label: isEnglish ? 'Open Debts & Loans' : 'Ouvrir Dettes & prêts', href: '/debts' },
      { pattern: /budget|enveloppe|category|catégorie.*dépass|categorie.*depass/, label: isEnglish ? 'View Budgets' : 'Voir mes Budgets', href: '/budgets' },
      { pattern: /objectif|goal|épargne|epargne|saving|tirelire/, label: isEnglish ? 'View Goals' : 'Voir mes Objectifs', href: '/goals' },
      { pattern: /portefeuille|wallet|top.?up|recharg|balance|solde pata|mobile money/, label: isEnglish ? 'Open Wallet' : 'Ouvrir le Portefeuille', href: '/wallet' },
      { pattern: /rapport|report|bilan|comparison|comparaison.*période|comparaison.*periode/, label: isEnglish ? 'View Reports' : 'Consulter les Rapports', href: '/reports' },
      { pattern: /premium|subscription|abonnement|renouvel|renew/, label: isEnglish ? 'Manage Premium' : 'Gérer Premium', href: '/premium' },
      { pattern: /devise|currency|paramètre|parametre|settings|notification/, label: isEnglish ? 'Open Settings' : 'Ouvrir les Paramètres', href: '/settings' },
    ];
    const contextualAction = navigationActions.find((item) => item.pattern.test(lastUserText));
    if (contextualAction && !quickActions.some((item) => item.href === contextualAction.href)) quickActions.push({ label: contextualAction.label, href: contextualAction.href });
    quickActions = quickActions.slice(0, 3);

    if (!reply) {
      const lastResult = toolResults[toolResults.length - 1]?.result;
      reply = lastResult?.message || lastResult?.error || (isEnglish ? 'I finished processing, but could not generate a summary. Check the data saved in Pata.' : 'J’ai terminé le traitement, mais je n’ai pas pu générer le récapitulatif. Consulte les données enregistrées dans Pata.');
    }

    if (notificationMode) {
      const notificationReply = sanitizeNotificationReply(reply, 420)
        || 'J’ai préparé les informations. Ouvre Pata pour consulter les détails.';
      const nextSummary = [
        notificationSummary,
        'Utilisateur: ' + latestUserText.slice(-320),
        'Mč: ' + notificationReply.slice(-480),
      ].filter(Boolean).join('\\n').slice(-1200);
      await notificationSessionRef.set({
        summary: nextSummary,
        lastQuestion: latestUserText.slice(-320),
        lastReply: notificationReply,
        updatedAt: FieldValue.serverTimestamp(),
      }, { merge: true });

      const requestId = String(body.clientRequestId || '').trim().slice(0, 120);
      await adminDb.runTransaction(async (transaction) => {
        const snapshot = await transaction.get(notificationChatRef);
        const existing = snapshot.exists ? snapshot.data() || {} : {};
        const processedIds = Array.isArray(existing.processedRequestIds)
          ? existing.processedRequestIds.map(String)
          : [];
        if (requestId && processedIds.includes(requestId)) return;
        const messages = Array.isArray(existing.messages) ? existing.messages.slice(-58) : [];
        messages.push({ role: 'user', content: latestUserText.slice(-1800) });
        messages.push({ role: 'assistant', content: notificationReply });
        transaction.set(notificationChatRef, {
          title: String(existing.title || latestUserText || 'Discussion par notification').slice(0, 60),
          source: 'notification',
          pinned: existing.pinned === true,
          messages: messages.slice(-60),
          processedRequestIds: requestId ? [...processedIds, requestId].slice(-60) : processedIds,
          createdAt: existing.createdAt || FieldValue.serverTimestamp(),
          updatedAt: FieldValue.serverTimestamp(),
        }, { merge: true });
      });
      return NextResponse.json({
        success: true,
        reply: notificationReply,
        notificationMode: true,
        quickActions,
        quota: { remaining: quota.remaining, isPremium: quota.isPremium },
      });
    }

    if (mode === 'audio') {
      try {
        const audioBase64 = await generateAudioWithGemini(reply);
        return NextResponse.json({ success: true, audio: audioBase64, isAudio: true, textReply: reply, reply, toolResults, quickActions, quota: { remaining: quota.remaining, isPremium: quota.isPremium } });
      } catch (ttsError) {
        return NextResponse.json({ success: true, reply, audioError: isEnglish ? 'Could not generate audio.' : 'Impossible de générer l’audio.', toolResults, quickActions, quota: { remaining: quota.remaining, isPremium: quota.isPremium } });
      }
    }

    return NextResponse.json({ success: true, reply, toolResults, quickActions, quota: { remaining: quota.remaining, isPremium: quota.isPremium } });
  } catch (error) {
    if (uid && reservedQuota && !hasSuccessfulToolExecution) {
      try { await releaseDailyAIQuota(uid, reservedQuota); } catch (quotaError) {
        console.error('[API] Impossible de restituer le quota IA:', quotaError.message);
      }
    }
    console.error('[API] AI chat error:', error.message);
    return errorResponse(error.message || 'Erreur de l’assistante.', 500);
  }
}

async function handleAIImage(request) {
  let uid = null;
  let reservedDate = null;
  try {
    const decoded = await authenticate(request);
    uid = decoded.uid;
    const body = await request.json();
    const requestedLanguage = body.language === 'en' ? 'en' : 'fr';
    const prompt = String(body.prompt || '').trim();
    if (!prompt) return errorResponse('Prompt manquant.', 400);

    const quota = await reserveDailyAIQuota(uid);
    if (!quota.allowed) return errorResponse(requestedLanguage === 'en' ? 'You have used your 3 free assistant messages for today. You can try again tomorrow or explore Premium.' : `Tu as utilisé tes 3 utilisations gratuites de l’assistante aujourd’hui. Tu pourras recommencer demain ou découvrir Premium.`, 403);
    if (quota.reserved) reservedDate = quota.date;

    const imageUrl = await generateImageWithPollinations(prompt);
    return NextResponse.json({ success: true, imageUrl, isImage: true });
  } catch (error) {
    if (uid && reservedDate) {
      try { await releaseDailyAIQuota(uid, reservedDate); } catch (quotaError) {
        console.error('[API] Impossible de restituer le quota image:', quotaError.message);
      }
    }
    return NextResponse.json({ success: false, error: error.message }, { status: 500 });
  }
}

async function handleAIVision(request) {
  let uid = null;
  let reservedDate = null;
  try {
    const decoded = await authenticate(request);
    uid = decoded.uid;
    const body = await request.json();
    const { messages, imageBase64 } = body;
    const requestedLanguage = body.language === 'en' ? 'en' : 'fr';
    if (!imageBase64) return errorResponse(requestedLanguage === 'en' ? 'Image is missing.' : 'Image manquante.', 400);

    const quota = await reserveDailyAIQuota(uid);
    if (!quota.allowed) return errorResponse(requestedLanguage === 'en' ? 'You have used your 3 free assistant messages for today. You can try again tomorrow or explore Premium.' : `Tu as utilisé tes 3 utilisations gratuites de l’assistante aujourd’hui. Tu pourras recommencer demain ou découvrir Premium.`, 403);
    if (quota.reserved) reservedDate = quota.date;

    const visionProfile = await adminDb.collection('users').doc(uid).get();
    const visionLanguage = visionProfile.data()?.language === 'en' ? 'en' : 'fr';
    const reply = await chatWithGroqVision(messages || [], imageBase64, visionLanguage);
    return NextResponse.json({ success: true, reply });
  } catch (error) {
    if (uid && reservedDate) {
      try { await releaseDailyAIQuota(uid, reservedDate); } catch (quotaError) {
        console.error('[API] Impossible de restituer le quota vision:', quotaError.message);
      }
    }
    return errorResponse(error.message || 'Erreur d’analyse d’image.', 500);
  }
}

/* ═══════════════════ ACTIVITÉ DU COMPTE & STATISTIQUES ═══════════════════ */

async function handleCategoryTargets(request) {
  try {
    const decoded = await authenticate(request);
    const body = await request.json().catch(() => ({}));
    if (!Array.isArray(body.targets) || body.targets.length > 50) {
      return errorResponse('Liste d’objectifs invalide.', 400);
    }
    const seen = new Set();
    const targets = [];
    for (const item of body.targets) {
      const categoryId = String(item?.categoryId || '').trim().slice(0, 80);
      const period = String(item?.period || '');
      const amount = Number(item?.amount);
      const key = categoryId + ':' + period;
      if (!categoryId || !['daily', 'weekly', 'monthly'].includes(period)
        || !Number.isSafeInteger(amount) || amount <= 0 || amount > 1000000000
        || seen.has(key)) {
        return errorResponse('Un objectif contient une catégorie, une période ou un montant invalide.', 400);
      }
      seen.add(key);
      targets.push({ categoryId, period, amount, updatedAt: new Date().toISOString() });
    }
    await adminDb.collection('users').doc(decoded.uid).update({
      categoryTargets: targets,
      updatedAt: FieldValue.serverTimestamp(),
    });
    return NextResponse.json({ success: true, count: targets.length });
  } catch (error) {
    return errorResponse(error.message || 'Impossible d’enregistrer les objectifs.', 400);
  }
}

async function handleDeviceSessionHeartbeat(request) {
  try {
    const decoded = await authenticate(request);
    const body = await request.json().catch(() => ({}));
    const deviceId = String(body.deviceId || '').trim();
    if (!/^[a-zA-Z0-9_-]{16,100}$/.test(deviceId)) return errorResponse('Identifiant d’appareil invalide.', 400);

    const requestedPlatform = String(body.platform || 'web').toLowerCase();
    const platform = ['android', 'ios', 'web'].includes(requestedPlatform) ? requestedPlatform : 'web';
    const deviceName = String(body.deviceName || 'Appareil inconnu')
      .replace(/[\u0000-\u001f\u007f]/g, '')
      .trim().slice(0, 100) || 'Appareil inconnu';
    const userRef = adminDb.collection('users').doc(decoded.uid);
    const deviceRef = userRef.collection('deviceSessions').doc(deviceId);
    const initialLogin = body.initialLogin === true;

    const session = await adminDb.runTransaction(async (transaction) => {
      const snapshot = await transaction.get(deviceRef);
      const previous = snapshot.exists ? snapshot.data() || {} : {};
      if (previous.revokedAt) return { revoked: true, isNew: false };

      const lastSeenMs = getStoredTimestampMs(previous.lastSeenAt);
      const shouldTouch = !lastSeenMs || Date.now() - lastSeenMs >= 60_000;
      const serverTime = FieldValue.serverTimestamp();
      transaction.set(deviceRef, {
        deviceId,
        platform,
        deviceName,
        status: 'active',
        ...(!previous.createdAt ? { createdAt: serverTime } : {}),
        ...(shouldTouch || initialLogin ? { lastSeenAt: serverTime } : {}),
        ...(initialLogin ? { lastLoginAt: serverTime } : {}),
        loggedOutAt: FieldValue.delete(),
        updatedAt: serverTime,
      }, { merge: true });
      return { revoked: false, isNew: !snapshot.exists };
    });

    if (session.revoked) return NextResponse.json({ success: true, revoked: true });

    if (session.isNew) {
      const profileSnapshot = await userRef.get().catch(() => null);
      const profile = profileSnapshot?.exists ? profileSnapshot.data() || {} : {};
      const displayName = String(profile.displayName || decoded.name || 'Utilisateur').slice(0, 100);
      const title = 'Nouvel appareil connecté';
      const bodyText = 'Une nouvelle connexion à ton compte Pata a été détectée depuis ' + deviceName + '. Si ce n’est pas toi, vérifie tes appareils connectés.';
      const notificationId = 'security_device_' + deviceId.slice(0, 90);

      try {
        await userRef.collection('notifications').doc(notificationId).set({
          title,
          body: bodyText,
          target: '/settings',
          date: getDoualaToday(),
          source: 'security_new_device',
          read: false,
          readAt: null,
          createdAt: FieldValue.serverTimestamp(),
        }, { merge: true });
      } catch (notificationError) {
        console.warn('[PATA NEW DEVICE IN-APP ALERT]', notificationError.message || notificationError);
      }

      try {
        await sendPataPushToUser(userRef, {
          title,
          body: bodyText,
          target: '/settings',
          source: 'security_new_device',
          tag: 'pata-device-' + deviceId.slice(0, 14),
        }, getPataAppUrl(request), profile);
      } catch (pushError) {
        console.warn('[PATA NEW DEVICE PUSH]', pushError.message || pushError);
      }

      const recipient = String(decoded.email || profile.email || '').trim();
      if (recipient.includes('@')) {
        const timeLabel = new Intl.DateTimeFormat('fr-FR', {
          dateStyle: 'long',
          timeStyle: 'short',
          timeZone: 'Africa/Douala',
        }).format(new Date());
        try {
          await sendPataEmail({
            to: recipient,
            subject: 'Alerte de sécurité : nouvel appareil connecté à Pata',
            html: newDeviceLoginEmail({ name: displayName, deviceName, platform, timeLabel }),
            idempotencyKey: 'pata-new-device-' + decoded.uid + '-' + deviceId,
          });
        } catch (emailError) {
          console.warn('[PATA NEW DEVICE EMAIL]', emailError.message || emailError);
        }
      }
    }

    return NextResponse.json({ success: true, revoked: false, isNewDevice: session.isNew });
  } catch (error) {
    console.error('[PATA DEVICE SESSION HEARTBEAT]', error.message || error);
    return errorResponse(error.message || 'Impossible de vérifier cet appareil.', 401);
  }
}

async function handleDeviceSessionsList(request) {
  try {
    const { uid } = await authenticate(request);
    const userRef = adminDb.collection('users').doc(uid);
    const url = new URL(request.url);
    const requestedCurrentId = String(url.searchParams.get('currentDeviceId') || '').trim();
    const currentDeviceId = /^[a-zA-Z0-9_-]{16,100}$/.test(requestedCurrentId) ? requestedCurrentId : '';
    const snapshot = await userRef.collection('deviceSessions').orderBy('lastSeenAt', 'desc').limit(100).get();
    const devices = snapshot.docs.map((document) => {
      const data = document.data() || {};
      const lastSeenAtMs = getStoredTimestampMs(data.lastSeenAt);
      const createdAtMs = getStoredTimestampMs(data.createdAt);
      return {
        deviceId: document.id,
        deviceName: String(data.deviceName || 'Appareil inconnu').slice(0, 100),
        platform: ['android', 'ios', 'web'].includes(data.platform) ? data.platform : 'web',
        createdAt: createdAtMs ? new Date(createdAtMs).toISOString() : null,
        lastSeenAt: lastSeenAtMs ? new Date(lastSeenAtMs).toISOString() : null,
        isOnline: isDeviceSessionOnline({
          lastSeenAt: lastSeenAtMs,
          revokedAt: data.revokedAt,
          loggedOutAt: data.loggedOutAt,
        }),
        isRevoked: Boolean(data.revokedAt),
        isCurrentDevice: Boolean(currentDeviceId && document.id === currentDeviceId),
      };
    });
    return NextResponse.json({ success: true, devices });
  } catch (error) {
    console.error('[PATA DEVICE SESSIONS LIST]', error.message || error);
    return errorResponse(error.message || 'Impossible de charger les appareils connectés.', 401);
  }
}

async function handleDeviceSessionRevoke(request) {
  try {
    const { uid } = await authenticate(request);
    const body = await request.json().catch(() => ({}));
    const deviceId = String(body.deviceId || '').trim();
    if (!/^[a-zA-Z0-9_-]{16,100}$/.test(deviceId)) return errorResponse('Identifiant d’appareil invalide.', 400);
    const deviceRef = adminDb.collection('users').doc(uid).collection('deviceSessions').doc(deviceId);
    const result = await adminDb.runTransaction(async (transaction) => {
      const snapshot = await transaction.get(deviceRef);
      if (!snapshot.exists) return { found: false };
      if (snapshot.data()?.revokedAt) return { found: true, alreadyRevoked: true };
      transaction.update(deviceRef, {
        revokedAt: FieldValue.serverTimestamp(),
        revokedByUid: uid,
        status: 'revoked',
        updatedAt: FieldValue.serverTimestamp(),
      });
      return { found: true, alreadyRevoked: false };
    });
    if (!result.found) return errorResponse('Cet appareil n’existe plus dans ton compte.', 404);
    return NextResponse.json({ success: true, ...result });
  } catch (error) {
    console.error('[PATA DEVICE SESSION REVOKE]', error.message || error);
    return errorResponse(error.message || 'Impossible de déconnecter cet appareil.', 400);
  }
}

async function handleDeviceSessionLogout(request) {
  try {
    const { uid } = await authenticate(request);
    const body = await request.json().catch(() => ({}));
    const deviceId = String(body.deviceId || '').trim();
    if (!/^[a-zA-Z0-9_-]{16,100}$/.test(deviceId)) return errorResponse('Identifiant d’appareil invalide.', 400);
    const deviceRef = adminDb.collection('users').doc(uid).collection('deviceSessions').doc(deviceId);
    const snapshot = await deviceRef.get();
    if (!snapshot.exists) return NextResponse.json({ success: true, missing: true });
    const revoked = Boolean(snapshot.data()?.revokedAt);
    await deviceRef.update({
      loggedOutAt: FieldValue.serverTimestamp(),
      status: revoked ? 'revoked' : 'logged_out',
      updatedAt: FieldValue.serverTimestamp(),
    });
    return NextResponse.json({ success: true });
  } catch (error) {
    console.warn('[PATA DEVICE SESSION LOGOUT]', error.message || error);
    return errorResponse(error.message || 'Impossible de clôturer cette session appareil.', 400);
  }
}

async function handleProfileActivity(request) {
  try {
    const decoded = await authenticate(request);
    const body = await request.json().catch(() => ({}));
    const userRef = adminDb.collection('users').doc(decoded.uid);
    const profileSnap = await userRef.get();
    if (!profileSnap.exists) return NextResponse.json({ success: true, profilePending: true });
    const profile = profileSnap.data() || {};
    const displayName = String(profile.displayName || decoded.name || decoded.email?.split('@')[0] || 'Utilisateur').trim().slice(0, 100);
    const searchName = displayName.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLocaleLowerCase('fr-FR').replace(/\s+/g, ' ').trim();
    const requestedPlatform = String(body.platform || 'web').toLowerCase();
    const platform = ['android', 'ios', 'web'].includes(requestedPlatform) ? requestedPlatform : 'web';
    const usedAndroidApp = profile.usedAndroidApp === true || platform === 'android';
    const usedWebApp = profile.usedWebApp === true || platform === 'web';
    const profilePatch = {
      lastSeenAt: FieldValue.serverTimestamp(),
      platformTracked: true,
      ...(profile.platformTrackedAt ? {} : { platformTrackedAt: FieldValue.serverTimestamp() }),
      lastSeenPlatform: platform,
      usedAndroidApp,
      usedWebApp,
      usedWebOnly: usedWebApp && !usedAndroidApp,
      hasProfilePhoto: Boolean(profile.photoURL),
      theme: profile.theme === 'dark' ? 'dark' : 'light',
      email: decoded.email || profile.email || null,
      ...(platform === 'android' && !profile.firstAndroidUseAt ? { firstAndroidUseAt: FieldValue.serverTimestamp() } : {}),
      ...(platform === 'web' && !profile.firstWebUseAt ? { firstWebUseAt: FieldValue.serverTimestamp() } : {}),
      ...(typeof body.passwordLoginEnabled === 'boolean' ? { passwordLoginEnabled: body.passwordLoginEnabled } : {}),
    };
    await Promise.all([
      userRef.set(profilePatch, { merge: true }),
      adminDb.collection('userDirectory').doc(decoded.uid).set({
        displayName,
        searchName,
        searchTokens: [...new Set(searchName.split(' ').filter(Boolean))],
        photoURL: isValidCloudinaryAvatarUrl(profile.photoURL) ? profile.photoURL.slice(0, 2048) : '',
        updatedAt: FieldValue.serverTimestamp(),
      }, { merge: true }),
    ]);
    return NextResponse.json({ success: true, platform });
  } catch (error) { return errorResponse(error.message || 'Impossible de mettre à jour le profil.', 401); }
}


async function handleAndroidDownloadEvent(request) {
  try {
    const body = await request.json().catch(() => ({}));
    const clientId = String(body.clientId || '').trim();
    const eventId = String(body.eventId || '').trim();
    const source = String(body.source || '');
    const version = String(body.version || '');
    const versionCode = Number(body.versionCode);

    if (!/^[a-zA-Z0-9_-]{16,96}$/.test(clientId)) return errorResponse('Identifiant de suivi invalide.', 400);
    if (!/^[a-zA-Z0-9_-]{16,96}$/.test(eventId)) return errorResponse('Identifiant d’événement invalide.', 400);
    if (!['download_page', 'in_app_update'].includes(source)) return errorResponse('Source de téléchargement invalide.', 400);
    if (version !== String(androidVersion.version) || versionCode !== Number(androidVersion.versionCode)) {
      return errorResponse('Cette version Android n’est plus la version de téléchargement active.', 409);
    }

    // Les identifiants locaux sont hachés avant stockage : aucun identifiant brut n’est conservé.
    const clientKey = createHash('sha256').update(clientId).digest('hex');
    const eventKey = createHash('sha256').update(eventId).digest('hex');
    const eventRef = adminDb.collection('androidDownloadEvents').doc(eventKey);
    const clientRef = adminDb.collection('androidDownloadClients').doc(clientKey);
    const metricsRef = adminDb.collection('appMetrics').doc('androidDownloads');

    const result = await adminDb.runTransaction(async (transaction) => {
      const [eventSnapshot, clientSnapshot] = await Promise.all([
        transaction.get(eventRef),
        transaction.get(clientRef),
      ]);
      if (eventSnapshot.exists) return { recorded: false, uniqueClient: false };

      const uniqueClient = !clientSnapshot.exists;
      const clientPatch = {
        lastClickedAt: FieldValue.serverTimestamp(),
        lastClickedVersion: androidVersion.version,
        lastClickedSource: source,
        downloadClickCount: FieldValue.increment(1),
      };
      if (uniqueClient) clientPatch.firstClickedAt = FieldValue.serverTimestamp();

      const metricsPatch = {
        clickCount: FieldValue.increment(1),
        lastClickedAt: FieldValue.serverTimestamp(),
        lastClickedVersion: androidVersion.version,
        lastClickedSource: source,
      };
      if (uniqueClient) metricsPatch.uniqueClientCount = FieldValue.increment(1);

      transaction.create(eventRef, {
        clientKey,
        version: androidVersion.version,
        versionCode: Number(androidVersion.versionCode),
        source,
        createdAt: FieldValue.serverTimestamp(),
      });
      transaction.set(clientRef, clientPatch, { merge: true });
      transaction.set(metricsRef, metricsPatch, { merge: true });
      return { recorded: true, uniqueClient };
    });

    return NextResponse.json({ success: true, ...result });
  } catch (error) {
    console.error('[PATA ANDROID DOWNLOAD TRACKING]', error.message || error);
    return errorResponse('Impossible d’enregistrer ce clic de téléchargement.', 500);
  }
}

async function handleIncomeAnalyticsEvent(request) {
  try {
    const { uid } = await authenticate(request);
    const body = await request.json();
    const incomeId = String(body.incomeId || '').slice(0, 150);
    if (!incomeId || incomeId.includes('/')) return errorResponse('Revenu invalide.', 400);
    const userRef = adminDb.collection('users').doc(uid);
    const incomeRef = userRef.collection('incomes').doc(incomeId);
    const markerRef = userRef.collection('analyticsEvents').doc(`income_${incomeId}`);
    await adminDb.runTransaction(async (transaction) => {
      const [incomeSnap, markerSnap] = await Promise.all([transaction.get(incomeRef), transaction.get(markerRef)]);
      if (!incomeSnap.exists) throw new Error('Revenu introuvable.');
      if (markerSnap.exists) return;
      const amount = Math.max(0, Number(incomeSnap.data().amount) || 0);
      transaction.set(markerRef, { type: 'income_created', amount, createdAt: FieldValue.serverTimestamp() });
      transaction.set(userRef, { lifetimeIncomeAmount: FieldValue.increment(amount), lifetimeIncomeCount: FieldValue.increment(1) }, { merge: true });
    });
    return NextResponse.json({ success: true });
  } catch (error) { return errorResponse(error.message || 'Statistique indisponible.', 400); }
}

/* ═══════════════════ ADMINISTRATION SÉCURISÉE ═══════════════════ */

function safeStringEqual(left, right) {
  const a = Buffer.from(String(left || ''), 'utf8');
  const b = Buffer.from(String(right || ''), 'utf8');
  return a.length === b.length && a.length > 0 && timingSafeEqual(a, b);
}

function createAdminSession(uid, expiresAt) {
  const secret = process.env.CODE_ADMIN;
  const payload = `${uid}:${expiresAt}`;
  const signature = createHmac('sha256', secret).update(payload).digest('base64url');
  return `${payload}:${signature}`;
}

function verifyAdminSession(request, uid) {
  const secret = process.env.CODE_ADMIN;
  if (!secret) return false;
  const cookies = String(request.headers.get('cookie') || '').split(';').map((part) => part.trim());
  const raw = cookies.find((part) => part.startsWith('pata_admin_session='))?.slice('pata_admin_session='.length);
  if (!raw) return false;
  let decoded;
  try { decoded = decodeURIComponent(raw); } catch { return false; }
  const parts = decoded.split(':');
  if (parts.length !== 3) return false;
  const [sessionUid, expiresText, signature] = parts;
  const expiresAt = Number(expiresText);
  if (sessionUid !== uid || !Number.isFinite(expiresAt) || expiresAt <= Date.now()) return false;
  const expected = createHmac('sha256', secret).update(`${sessionUid}:${expiresAt}`).digest('base64url');
  return safeStringEqual(signature, expected);
}

async function requireAdmin(request) {
  const decoded = await authenticate(request);
  if (!verifyAdminSession(request, decoded.uid)) throw new Error('Session administrateur expirée. Entre de nouveau ton code.');
  return decoded;
}

async function handleAdminUnlock(request) {
  try {
    const decoded = await authenticate(request);
    const configuredCode = String(process.env.CODE_ADMIN || '');
    if (configuredCode.length < 16) return errorResponse('La protection administrateur doit contenir au moins 16 caractères.', 503);
    const body = await request.json();
    const supplied = String(body.code || '');
    const ip = String(request.headers.get('x-forwarded-for') || 'unknown').split(',')[0].trim().slice(0, 100);
    const attemptId = createHash('sha256').update(ip).digest('hex');
    const attemptRef = adminDb.collection('adminLoginAttempts').doc(attemptId);
    const attemptSnap = await attemptRef.get();
    const attemptData = attemptSnap.exists ? attemptSnap.data() : {};
    const lockedUntil = attemptData.lockedUntil?.toDate ? attemptData.lockedUntil.toDate().getTime() : (typeof attemptData.lockedUntil === 'string' ? new Date(attemptData.lockedUntil).getTime() : Number(attemptData.lockedUntil || 0));
    if (lockedUntil > Date.now()) return errorResponse('Trop de tentatives. Réessaie dans quelques minutes.', 429);

    if (!safeStringEqual(supplied, configuredCode)) {
      await adminDb.runTransaction(async (transaction) => {
        const fresh = await transaction.get(attemptRef);
        const current = fresh.exists ? fresh.data() : {};
        const count = (Number(current.count) || 0) + 1;
        transaction.set(attemptRef, {
          count: count >= 5 ? 0 : count,
          lockedUntil: count >= 5 ? new Date(Date.now() + 15 * 60 * 1000).toISOString() : null,
          updatedAt: FieldValue.serverTimestamp(),
        }, { merge: true });
      });
      return errorResponse('Code administrateur incorrect.', 401);
    }

    await attemptRef.delete().catch(() => {});
    const expiresAt = Date.now() + 4 * 60 * 60 * 1000;
    const response = NextResponse.json({ success: true, expiresAt });
    response.cookies.set('pata_admin_session', createAdminSession(decoded.uid, expiresAt), {
      httpOnly: true, secure: process.env.NODE_ENV === 'production', sameSite: 'strict',
      path: '/', maxAge: 4 * 60 * 60,
    });
    return response;
  } catch (error) { return errorResponse(error.message || 'Accès refusé.', 401); }
}

async function handleAdminLogout(request) {
  try {
    await requireAdmin(request);
    const response = NextResponse.json({ success: true });
    response.cookies.set('pata_admin_session', '', { httpOnly: true, secure: process.env.NODE_ENV === 'production', sameSite: 'strict', path: '/', maxAge: 0 });
    return response;
  } catch (error) { return errorResponse(error.message, 401); }
}

function safeAdminUser(doc) {
  const data = { ...doc.data() };
  delete data.pushTokens; delete data.monthlyStats; delete data.dailyStats; delete data.password;
  return { id: doc.id, ...serializeAdminValue(data) };
}

function serializeAdminValue(value) {
  if (value?.toDate && typeof value.toDate === 'function') return value.toDate().toISOString();
  if (Array.isArray(value)) return value.map(serializeAdminValue);
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, child]) => [key, serializeAdminValue(child)]));
  return value;
}

async function aggregateTotal(query, field = 'amount') {
  try {
    const snapshot = await query.aggregate({ count: AggregateField.count(), total: AggregateField.sum(field) }).get();
    return { count: Number(snapshot.data().count) || 0, total: Number(snapshot.data().total) || 0 };
  } catch (error) {
    console.warn('[ADMIN AGGREGATE]', error.message);
    return { count: 0, total: 0, unavailable: true };
  }
}


async function getGoalCashDepositSummary(goalRef) {
  const depositsRef = goalRef.collection('deposits');
  try {
    const [allSnapshot, loanSnapshot] = await Promise.all([
      depositsRef.aggregate({
        total: AggregateField.sum('amount'),
        count: AggregateField.count(),
      }).get(),
      depositsRef.where('source', '==', 'loan').aggregate({
        total: AggregateField.sum('amount'),
        count: AggregateField.count(),
      }).get(),
    ]);
    const all = allSnapshot.data() || {};
    const loans = loanSnapshot.data() || {};
    const total = Math.max(0, Number(all.total) || 0);
    const count = Math.max(0, Number(all.count) || 0);
    const borrowedTotal = Math.min(total, Math.max(0, Number(loans.total) || 0));
    const borrowedCount = Math.min(count, Math.max(0, Number(loans.count) || 0));
    return {
      total, count, borrowedTotal, borrowedCount,
      cashTotal: Math.max(0, total - borrowedTotal),
      cashCount: Math.max(0, count - borrowedCount),
      unavailable: false,
    };
  } catch (aggregateError) {
    console.error('[PATA GOAL AGGREGATE UNAVAILABLE]', goalRef.path, aggregateError.message || aggregateError);
    return {
      total: null, count: null, borrowedTotal: null, borrowedCount: null,
      cashTotal: null, cashCount: null, unavailable: true,
    };
  }
}

async function calculateAdminSavingsOverview() {
  try {
    const snapshot = await adminDb.collectionGroup('goals').get();
    const goals = snapshot.docs.map((document) => ({ ref: document.ref, data: document.data() }));
    const activeGoals = goals.filter(({ data }) => !data.closed && !data.withdrawnAt);
    const categoryBreakdown = new Map();
    const typeBreakdown = new Map();
    let totalProtectedSavings = 0;
    let cashSavings = 0;
    let borrowedSavings = 0;
    let activeDepositCount = 0;
    let unavailable = false;

    for (let offset = 0; offset < activeGoals.length; offset += 10) {
      const group = activeGoals.slice(offset, offset + 10);
      const amounts = await Promise.all(group.map(({ ref }) => getGoalCashDepositSummary(ref)));
      group.forEach(({ data }, index) => {
        const amount = amounts[index];
        if (amount.unavailable) {
          unavailable = true;
          return;
        }
        totalProtectedSavings += amount.total;
        cashSavings += amount.cashTotal;
        borrowedSavings += amount.borrowedTotal;
        activeDepositCount += amount.count;
        const category = String(data.categoryId || 'other');
        const type = String(data.type || 'goal');
        categoryBreakdown.set(category, (categoryBreakdown.get(category) || 0) + amount.total);
        typeBreakdown.set(type, (typeBreakdown.get(type) || 0) + amount.total);
      });
    }

    return {
      totalGoals: goals.length,
      activeGoals: activeGoals.length,
      closedGoals: goals.length - activeGoals.length,
      totalProtectedSavings: unavailable ? null : totalProtectedSavings,
      cashSavings: unavailable ? null : cashSavings,
      borrowedSavings: unavailable ? null : borrowedSavings,
      activeDepositCount: unavailable ? null : activeDepositCount,
      byCategory: unavailable ? [] : [...categoryBreakdown.entries()]
        .map(([categoryId, amount]) => ({ categoryId, amount }))
        .sort((a, b) => b.amount - a.amount),
      byType: unavailable ? [] : [...typeBreakdown.entries()]
        .map(([type, amount]) => ({ type, amount }))
        .sort((a, b) => b.amount - a.amount),
      unavailable,
    };
  } catch (error) {
    console.error('[ADMIN SAVINGS OVERVIEW]', error.message);
    return {
      totalGoals: 0, activeGoals: 0, closedGoals: 0,
      totalProtectedSavings: null, cashSavings: null, borrowedSavings: null,
      activeDepositCount: null, byCategory: [], byType: [], unavailable: true,
    };
  }
}

const adminOverviewCache = { value: null, expiresAt: 0 };
const ADMIN_OVERVIEW_CACHE_TTL_MS = 2 * 60 * 1000;

async function handleAdminOverview(request) {
  try {
    await requireAdmin(request);
    const forceRefresh = new URL(request.url).searchParams.get('refresh') === '1';
    if (!forceRefresh && adminOverviewCache.value && adminOverviewCache.expiresAt > Date.now()) {
      return NextResponse.json(adminOverviewCache.value);
    }
    const nowIso = new Date().toISOString();
    const users = adminDb.collection('users');
    const withdrawals = adminDb.collection('withdrawalRequests');
    const activeDebtQuery = adminDb.collectionGroup('debts').where('status', 'in', ['active', 'partial', 'late']);
    const [userTotals, premiumCount, androidUsers, webUsers, webOnlyUsers, deposits, subscriptions, subscriptionAdjustments, paidPayouts, pendingPayouts, latestUsers, latestDeposits, latestWithdrawals, topBalances, topExpenses, leastExpenses, topIncomes, lifetimeExpenses, lifetimeIncomes, billsSummary, budgetsSummary, activeDebts, androidDownloadMetrics, trackedUsers] = await Promise.all([
      aggregateTotal(users, 'balance'),
      users.where('premiumUntil', '>', nowIso).count().get().then((snap) => snap.data().count).catch(() => 0),
      users.where('usedAndroidApp', '==', true).count().get().then((snap) => snap.data().count).catch(() => null),
      users.where('usedWebApp', '==', true).count().get().then((snap) => snap.data().count).catch(() => null),
      users.where('usedWebOnly', '==', true).count().get().then((snap) => snap.data().count).catch(() => null),
      aggregateTotal(adminDb.collection('deposits').where('status', '==', 'CONFIRMED')),
      aggregateTotal(adminDb.collection('subscriptionPayments').where('status', '==', 'CONFIRMED')),
      aggregateTotal(adminDb.collection('subscriptionAccountingAdjustments')),
      aggregateTotal(withdrawals.where('status', '==', 'PAID')),
      aggregateTotal(withdrawals.where('status', 'in', ['PENDING_REVIEW', 'PROCESSING', 'RECONCILIATION_REQUIRED'])),
      // The overview only displays eight recent signups: avoid scanning 100 user documents.
      users.orderBy('createdAt', 'desc').limit(8).get().catch(() => ({ docs: [] })),
      adminDb.collection('deposits').orderBy('createdAt', 'desc').limit(8).get().catch(() => ({ docs: [] })),
      withdrawals.orderBy('createdAt', 'desc').limit(12).get().catch(() => ({ docs: [] })),
      users.orderBy('balance', 'desc').limit(5).get().catch(() => ({ docs: [] })),
      users.orderBy('lifetimeExpenseAmount', 'desc').limit(5).get().catch(() => ({ docs: [] })),
      users.where('lifetimeExpenseAmount', '>', 0).orderBy('lifetimeExpenseAmount', 'asc').limit(5).get().catch(() => ({ docs: [] })),
      users.orderBy('lifetimeIncomeAmount', 'desc').limit(5).get().catch(() => ({ docs: [] })),
      aggregateTotal(users, 'lifetimeExpenseAmount'),
      aggregateTotal(users, 'lifetimeIncomeAmount'),
      aggregateTotal(adminDb.collectionGroup('bills'), 'amount'),
      aggregateTotal(adminDb.collectionGroup('budgets'), 'amount'),
      activeDebtQuery.aggregate({ count: AggregateField.count(), total: AggregateField.sum('remaining') }).get()
        .then((snapshot) => ({ count: Number(snapshot.data().count) || 0, total: Number(snapshot.data().total) || 0, unavailable: false }))
        .catch((error) => {
          console.warn('[ADMIN DEBT AGGREGATE]', error.message);
          return { count: null, total: null, unavailable: true };
        }),
      adminDb.collection('appMetrics').doc('androidDownloads').get().catch((error) => {
        console.warn('[ADMIN ANDROID DOWNLOAD METRICS]', error.message);
        return null;
      }),
      users.where('platformTracked', '==', true).count().get()
        .then((snapshot) => Number(snapshot.data().count) || 0)
        .catch((error) => {
          console.warn('[ADMIN TRACKED PLATFORM COUNT]', error.message);
          return null;
        }),
    ]);
    const recentUsers = latestUsers.docs.map(safeAdminUser);
    const payload = {
      success: true,
      stats: {
        totalUsers: userTotals.count,
        androidUsers: androidUsers == null ? null : Number(androidUsers) || 0,
        webUsers: webUsers == null ? null : Number(webUsers) || 0,
        webOnlyUsers: webOnlyUsers == null ? null : Number(webOnlyUsers) || 0,
        trackedPlatformUsers: trackedUsers == null ? null : Number(trackedUsers) || 0,
        unclassifiedPlatformUsers: trackedUsers == null || userTotals.unavailable
          ? null
          : Math.max(0, Number(userTotals.count) - Number(trackedUsers)),

        androidDownloadClicks: androidDownloadMetrics?.exists ? Number(androidDownloadMetrics.data()?.clickCount) || 0 : 0,
        androidDownloadClients: androidDownloadMetrics?.exists ? Number(androidDownloadMetrics.data()?.uniqueClientCount) || 0 : 0,
        androidDownloadMetricsUnavailable: androidDownloadMetrics === null,

        premiumUsers: Number(premiumCount) || 0,
        walletLiability: userTotals.total,
        confirmedDeposits: deposits.total,
        depositCount: deposits.count,
        subscriptionRevenue: subscriptions.unavailable || subscriptionAdjustments.unavailable ? null : subscriptions.total + subscriptionAdjustments.total,
        subscriptionCount: subscriptions.count,
        subscriptionRefunds: subscriptionAdjustments.unavailable ? null : Math.max(0, -subscriptionAdjustments.total),
        paidWithdrawals: paidPayouts.total,
        paidWithdrawalCount: paidPayouts.count,
        pendingWithdrawals: pendingPayouts.total,
        pendingWithdrawalCount: pendingPayouts.count,
        lifetimeExpenseVolume: lifetimeExpenses.total,
        lifetimeIncomeVolume: lifetimeIncomes.total,
        billsCount: billsSummary.count,
        billsAmount: billsSummary.total,
        billsSummaryUnavailable: billsSummary.unavailable === true,
        budgetsCount: budgetsSummary.count,
        budgetsAllocated: budgetsSummary.total,
        budgetsSummaryUnavailable: budgetsSummary.unavailable === true,
        activeDebtTotal: activeDebts.total,
        activeDebtCount: activeDebts.count,
        activeDebtsUnavailable: activeDebts.unavailable,
      },
      latestUsers: recentUsers,
      latestDeposits: latestDeposits.docs.map((doc) => ({ id: doc.id, ...serializeAdminValue(doc.data()) })),
      latestWithdrawals: latestWithdrawals.docs.map((doc) => ({ id: doc.id, ...serializeAdminValue(doc.data()) })),
      leaders: {
        balances: topBalances.docs.map((doc) => ({ id: doc.id, ...serializeAdminValue(doc.data()) })),
        expenses: topExpenses.docs.map((doc) => ({ id: doc.id, ...serializeAdminValue(doc.data()) })),
        leastExpenses: leastExpenses.docs.map((doc) => ({ id: doc.id, ...serializeAdminValue(doc.data()) })),
        incomes: topIncomes.docs.map((doc) => ({ id: doc.id, ...serializeAdminValue(doc.data()) })),
      },
      note: 'Les compteurs de plateforme et les comptes à classer utilisent des agrégations Firestore. Les anciens profils sont classés à leur prochaine authentification ; aucun balayage global de tous les comptes n’est effectué. Les historiques détaillés restent chargés uniquement à la demande.',
    };
    adminOverviewCache.value = payload;
    adminOverviewCache.expiresAt = Date.now() + ADMIN_OVERVIEW_CACHE_TTL_MS;
    return NextResponse.json(payload);
  } catch (error) {
    return errorResponse(error.message || 'Accès administrateur refusé.', 401);
  }
}




function getAdminMonthBounds(monthValue) {
  const candidate = String(monthValue || getDoualaMonthKey()).trim();
  const match = candidate.match(/^(\d{4})-(0[1-9]|1[0-2])$/);
  const month = match ? candidate : getDoualaMonthKey();
  const [year, monthNumber] = month.split('-').map(Number);
  const start = new Date(Date.UTC(year, monthNumber - 1, 1) - 60 * 60 * 1000);
  const end = new Date(Date.UTC(year, monthNumber, 1) - 60 * 60 * 1000);
  return { month, start, end };
}

async function getAdminMonthlyMetrics(monthValue) {
  const { month, start, end } = getAdminMonthBounds(monthValue);
  const users = adminDb.collection('users');
  const subscriptions = adminDb.collection('subscriptionPayments').where('status', '==', 'CONFIRMED');
  const subscriptionAdjustments = adminDb.collection('subscriptionAccountingAdjustments');
  const cotPayments = adminDb.collection('cotisationPayments').where('status', '==', 'CONFIRMED');
  const walletDeposits = adminDb.collection('deposits').where('status', '==', 'CONFIRMED');
  const range = (query) => query.where('createdAt', '>=', start).where('createdAt', '<', end);
  const nowIso = new Date().toISOString();
  const [
    signups, activeUsers, currentPremium, activePremiumUsers, groupCreations, activeGroups, totalRegisteredUsers, everPremiumPayers,
    subscriptionSummary, subscriptionAdjustmentsSummary, adminManualSubscriptionSummary, walletSubscriptionSummary, cotisationSummary, walletSummary,
  ] = await Promise.all([
    range(users).count().get().then((snap) => Number(snap.data().count) || 0).catch(() => null),
    users.where('lastSeenAt', '>=', start).where('lastSeenAt', '<', end).count().get()
      .then((snap) => Number(snap.data().count) || 0).catch(() => null),
    users.where('premiumUntil', '>', nowIso).count().get()
      .then((snap) => Number(snap.data().count) || 0).catch(() => null),
    users.where('premiumUntil', '>', nowIso).where('lastSeenAt', '>=', start).where('lastSeenAt', '<', end).count().get()
      .then((snap) => Number(snap.data().count) || 0).catch(() => null),
    range(adminDb.collection('cotisationGroups')).count().get()
      .then((snap) => Number(snap.data().count) || 0).catch(() => null),
    adminDb.collection('cotisationGroups').where('status', '==', 'active').count().get()
      .then((snap) => Number(snap.data().count) || 0).catch(() => null),
    users.count().get().then((snap) => Number(snap.data().count) || 0).catch(() => null),
    users.where('lastPaymentDate', '>', '').count().get().then((snap) => Number(snap.data().count) || 0).catch(() => null),
    range(subscriptions).aggregate({
      count: AggregateField.count(),
      total: AggregateField.sum('amount'),
      bundleDiscount: AggregateField.sum('bundleDiscount'),
      totalSavings: AggregateField.sum('totalSavings'),
      manualAdjustmentDiscount: AggregateField.sum('manualAdjustmentDiscount'),
    }).get()
      .then((snap) => ({
        count: Number(snap.data().count) || 0,
        total: Number(snap.data().total) || 0,
        bundleDiscount: Number(snap.data().bundleDiscount) || 0,
        totalSavings: Number(snap.data().totalSavings) || 0,
        manualAdjustmentDiscount: Number(snap.data().manualAdjustmentDiscount) || 0,
      }))
      .catch(() => ({ count: null, total: null, bundleDiscount: null, totalSavings: null, manualAdjustmentDiscount: null, unavailable: true })),
    range(subscriptionAdjustments).aggregate({ count: AggregateField.count(), total: AggregateField.sum('amount') }).get()
      .then((snap) => ({ count: Number(snap.data().count) || 0, total: Number(snap.data().total) || 0 }))
      .catch(() => ({ count: null, total: null, unavailable: true })),
    range(subscriptions).where('method', '==', 'admin_manual').aggregate({ total: AggregateField.sum('amount') }).get()
      .then((snap) => Number(snap.data().total) || 0).catch(() => 0),
    range(subscriptions).where('method', '==', 'balance')
      .aggregate({ total: AggregateField.sum('amount') }).get()
      .then((snap) => Number(snap.data().total) || 0).catch(() => 0),
    range(cotPayments).aggregate({
      count: AggregateField.count(),
      base: AggregateField.sum('amount'),
      penalties: AggregateField.sum('penaltyAmount'),
      fees: AggregateField.sum('fee'),
      providerFees: AggregateField.sum('paymentProviderFee'),
      pataRevenue: AggregateField.sum('pataRevenue'),
      payoutReserve: AggregateField.sum('payoutReserveXAF'),
    }).get().then((snap) => ({
      count: Number(snap.data().count) || 0,
      base: Number(snap.data().base) || 0,
      penalties: Number(snap.data().penalties) || 0,
      fees: Number(snap.data().fees) || 0,
      providerFees: Number(snap.data().providerFees) || 0,
      pataRevenue: Number(snap.data().pataRevenue) || 0,
      payoutReserve: Number(snap.data().payoutReserve) || 0,
    })).catch(() => ({ count: null, base: null, penalties: null, fees: null, providerFees: null, pataRevenue: null, payoutReserve: null, unavailable: true })),
    range(walletDeposits).aggregate({
      count: AggregateField.count(),
      credited: AggregateField.sum('amount'),
      fees: AggregateField.sum('fee'),
      providerFees: AggregateField.sum('paymentProviderFee'),
      pataRevenue: AggregateField.sum('pataRevenue'),
    }).get().then((snap) => ({
      count: Number(snap.data().count) || 0,
      credited: Number(snap.data().credited) || 0,
      fees: Number(snap.data().fees) || 0,
      providerFees: Number(snap.data().providerFees) || 0,
      pataRevenue: Number(snap.data().pataRevenue) || 0,
    })).catch(() => ({ count: null, credited: null, fees: null, providerFees: null, pataRevenue: null, unavailable: true })),
  ]);

  const cotBase = Number(cotisationSummary.base || 0) + Number(cotisationSummary.penalties || 0);
  const cotProviderCost = cotisationSummary.unavailable ? null : (Number(cotisationSummary.providerFees || 0) || Math.round(cotBase * 0.03));
  const cotPataRevenue = cotisationSummary.unavailable ? null
    : Number(cotisationSummary.pataRevenue || cotisationSummary.fees || 0);
  const walletFees = Number(walletSummary.fees || 0);
  const walletProviderCost = walletSummary.unavailable ? null
    : (Number(walletSummary.providerFees || 0) || Math.round(Number(walletSummary.credited || 0) * 0.03));
  const walletPataRevenue = walletSummary.unavailable ? null : Number(walletSummary.pataRevenue || 0);
  const subscriptionGrossRevenue = Number(subscriptionSummary.total || 0);
  const subscriptionRefunds = Number(subscriptionAdjustmentsSummary.total || 0);
  const subscriptionRevenue = subscriptionGrossRevenue + subscriptionRefunds;
  const externalSubscriptionBase = Math.max(0, subscriptionGrossRevenue - Number(walletSubscriptionSummary || 0) - Number(adminManualSubscriptionSummary || 0));
  const subscriptionProviderCost = subscriptionSummary.unavailable ? null : Math.round(externalSubscriptionBase * 0.03);
  const revenueTotal = subscriptionSummary.unavailable || subscriptionAdjustmentsSummary.unavailable || cotisationSummary.unavailable || walletSummary.unavailable
    ? null : subscriptionRevenue + Number(cotisationSummary.fees || 0) + walletFees;
  const pataNetRevenue = subscriptionSummary.unavailable || subscriptionAdjustmentsSummary.unavailable || cotisationSummary.unavailable || walletSummary.unavailable
    ? null : subscriptionRevenue - Number(subscriptionProviderCost || 0) + Number(cotPataRevenue || 0) + Number(walletPataRevenue || 0);
  const paymentCosts = subscriptionProviderCost == null || cotProviderCost == null || walletProviderCost == null
    ? null : subscriptionProviderCost + cotProviderCost + walletProviderCost;
  const netAfterPaymentCosts = revenueTotal == null || paymentCosts == null ? null : revenueTotal - paymentCosts;

  return {
    month,
    newUsers: signups,
    activeUsers,
    premiumUsers: currentPremium,
    activePremiumUsers,
    totalRegisteredUsers,
    everPremiumPayers,
    registeredToPaidConversionRate: totalRegisteredUsers == null || !totalRegisteredUsers || everPremiumPayers == null
      ? null : Math.round((everPremiumPayers / totalRegisteredUsers) * 10000) / 100,
    activeToPremiumConversionRate: activeUsers == null || !activeUsers || activePremiumUsers == null
      ? null : Math.round((activePremiumUsers / activeUsers) * 10000) / 100,
    cotisationGroupsCreated: groupCreations,
    activeCotisationGroups: activeGroups,
    subscriptionRevenue,
    subscriptionBundleDiscount: subscriptionSummary.unavailable ? null : Number(subscriptionSummary.bundleDiscount || 0),
    subscriptionTotalSavings: subscriptionSummary.unavailable ? null : Number(subscriptionSummary.totalSavings || 0),
    subscriptionManualAdjustmentDiscount: subscriptionSummary.unavailable ? null : Number(subscriptionSummary.manualAdjustmentDiscount || 0),
    subscriptionRefunds: subscriptionAdjustmentsSummary.unavailable ? null : Math.max(0, -subscriptionRefunds),
    subscriptionPayments: subscriptionSummary.count,
    subscriptionProviderCost,
    cotisationTransactions: cotisationSummary.count,
    cotisationBase: cotBase,
    cotisationFees: cotisationSummary.fees,
    cotisationProviderCost: cotProviderCost,
    cotisationPataRevenue: cotPataRevenue,
    cotisationPayoutReserve: cotisationSummary.payoutReserve || 0,
    walletDeposits: walletSummary.count,
    walletCredited: walletSummary.credited,
    walletFees,
    walletProviderCost,
    walletPataRevenue,
    revenueTotal,
    paymentCosts,
    netAfterPaymentCosts,
    pataNetRevenue,
    unavailable: subscriptionSummary.unavailable === true || subscriptionAdjustmentsSummary.unavailable === true
      || cotisationSummary.unavailable === true || walletSummary.unavailable === true,
  };
}

async function handleAdminMonthlyMetrics(request) {
  try {
    await requireAdmin(request);
    const url = new URL(request.url);
    const { month } = getAdminMonthBounds(url.searchParams.get('month'));
    const [metrics, targetsSnap] = await Promise.all([
      getAdminMonthlyMetrics(month),
      adminDb.collection('adminMonthlyTargets').doc(month).get(),
    ]);
    return NextResponse.json({ success: true, metrics, targets: targetsSnap.exists ? targetsSnap.data() || {} : null });
  } catch (error) {
    return errorResponse(error.message || 'Impossible de charger les indicateurs mensuels.', 401);
  }
}

async function handleAdminSaveMonthlyTargets(request) {
  try {
    await requireAdmin(request);
    const body = await request.json();
    const { month } = getAdminMonthBounds(body.month);
    const keys = ['revenue', 'newUsers', 'activeUsers', 'premiumUsers', 'cotisationGroups', 'cotisationTransactions', 'walletDeposits'];
    const targets = {};
    for (const key of keys) {
      const value = Number(body.targets?.[key] ?? 0);
      if (!Number.isSafeInteger(value) || value < 0 || value > 1000000000000) {
        return errorResponse('Un des objectifs mensuels contient une valeur invalide.', 400);
      }
      targets[key] = value;
    }
    await adminDb.collection('adminMonthlyTargets').doc(month).set({
      month, targets, updatedAt: FieldValue.serverTimestamp(),
    }, { merge: true });
    return NextResponse.json({ success: true, month, targets });
  } catch (error) {
    return errorResponse(error.message || 'Impossible d’enregistrer les objectifs mensuels.', 400);
  }
}

async function handleAdminCotisations(request) {
  try {
    await requireAdmin(request);
    const url = new URL(request.url);
    const limit = Math.max(5, Math.min(50, Number(url.searchParams.get('limit')) || 25));
    const cursor = String(url.searchParams.get('cursor') || '').trim().slice(0, 150);
    const status = String(url.searchParams.get('status') || 'all');
    const groupsRef = adminDb.collection('cotisationGroups');
    let query = groupsRef.orderBy('createdAt', 'desc');
    if (status === 'active' || status === 'closed') query = query.where('status', '==', status);
    if (cursor) {
      if (cursor.includes('/')) return errorResponse('Repère de pagination invalide.', 400);
      const cursorDoc = await groupsRef.doc(cursor).get();
      if (!cursorDoc.exists) return errorResponse('La liste des cotisations a changé. Actualise la page.', 409);
      query = query.startAfter(cursorDoc);
    }
    const snapshot = await query.limit(limit + 1).get();
    const hasMore = snapshot.docs.length > limit;
    const docs = snapshot.docs.slice(0, limit);
    const ownerIds = [...new Set(docs.map((doc) => String(doc.data()?.ownerId || '')).filter(Boolean))];
    const owners = await Promise.all(ownerIds.map(async (uid) => {
      const snap = await adminDb.collection('users').doc(uid).get();
      return [uid, snap.exists ? snap.data() || {} : {}];
    }));
    const ownerMap = new Map(owners);
    const groups = await Promise.all(docs.map(async (document) => {
      const data = document.data() || {};
      let cycle = null;
      try {
        const meta = await resolveCurrentCotisationCycleMeta(document.ref, data);
        if (meta?.cycleKey) {
          const cycleSnap = await document.ref.collection('cycles').doc(meta.cycleKey).get();
          if (cycleSnap.exists) cycle = { ...cycleSnap.data(), cycleKey: meta.cycleKey };
        }
      } catch (error) {
        console.warn('[ADMIN COTISATION CYCLE]', document.id, error.message || error);
      }
      const owner = ownerMap.get(String(data.ownerId || '')) || {};
      return {
        id: document.id,
        name: String(data.name || 'Cotisation sans nom'),
        description: String(data.description || ''),
        ownerId: String(data.ownerId || ''),
        ownerName: String(owner.displayName || 'Responsable du groupe'),
        ownerEmail: String(owner.email || ''),
        ownerPhone: String(owner.phone || ''),
        status: String(data.status || 'active'),
        memberCount: Math.max(0, Number(data.memberCount) || 0),
        expectedMembers: Math.max(0, Number(data.expectedMembers || data.maxMembers) || 0),
        contributionAmount: cotisationMoney(data.contributionAmount),
        frequency: String(data.frequency || '—'),
        dueDay: data.dueDay == null ? null : Number(data.dueDay),
        startDate: String(data.startDate || ''),
        startedAt: serializeAdminValue(data.startedAt || null),
        createdAt: serializeAdminValue(data.createdAt || null),
        cycle: cycle ? {
          cycleKey: cycle.cycleKey,
          startDate: String(cycle.startDate || ''),
          dueAt: String(cycle.dueAt || ''),
          status: String(cycle.status || ''),
          totalCollected: cotisationMoney(cycle.totalCollected),
          targetAmount: cotisationMoney(cycle.targetAmount || cycle.baseTargetAmount),
        } : null,
      };
    }));
    return NextResponse.json({ success: true, groups, hasMore, nextCursor: hasMore && docs.length ? docs[docs.length - 1].id : null });
  } catch (error) {
    return errorResponse(error.message || 'Impossible de charger les cotisations.', 401);
  }
}

async function handleAdminCotisationContact(request) {
  try {
    await requireAdmin(request);
    const body = await request.json();
    const groupId = String(body.groupId || '').trim().slice(0, 150);
    const channel = body.channel === 'notification' ? 'notification' : 'email';
    const title = String(body.title || 'Un message de Pata').trim().slice(0, 100);
    const message = String(body.message || '').trim().slice(0, 1600);
    if (!groupId || groupId.includes('/') || !message) return errorResponse('Groupe ou message invalide.', 400);
    const groupSnap = await adminDb.collection('cotisationGroups').doc(groupId).get();
    if (!groupSnap.exists) return errorResponse('Groupe de cotisation introuvable.', 404);
    const ownerUid = String(groupSnap.data()?.ownerId || '');
    if (!ownerUid) return errorResponse('Le responsable de ce groupe est introuvable.', 404);
    const ownerRef = adminDb.collection('users').doc(ownerUid);
    const ownerSnap = await ownerRef.get();
    if (!ownerSnap.exists) return errorResponse('Le compte du responsable est introuvable.', 404);
    const owner = ownerSnap.data() || {};
    if (channel === 'email') {
      if (!owner.email || !String(owner.email).includes('@')) return errorResponse('Aucune adresse e-mail valide n’est enregistrée pour ce responsable.', 400);
      await sendPataEmail({
        to: owner.email,
        subject: title,
        html: customAdminEmail({
          name: owner.displayName || 'Responsable du groupe',
          headline: title,
          body: message,
          ctaUrl: '/cotisations',
          ctaLabel: 'Ouvrir mes cotisations',
        }),
        idempotencyKey: 'pata-admin-cotisation-' + groupId + '-' + Date.now(),
      });
      return NextResponse.json({ success: true, channel, recipient: owner.email });
    }
    const notificationId = 'admin-cotisation-' + groupId + '-' + Date.now();
    await ownerRef.collection('notifications').doc(notificationId).set({
      title, body: message, target: '/cotisations', source: 'admin_cotisation',
      groupId, read: false, readAt: null, createdAt: FieldValue.serverTimestamp(),
    });
    await sendPataPushToUser(ownerRef, {
      title, body: message, url: '/cotisations', tag: notificationId, source: 'admin_cotisation',
    }, getPataAppUrl(request), owner);
    return NextResponse.json({ success: true, channel, recipient: owner.email || owner.displayName || ownerUid });
  } catch (error) {
    return errorResponse(error.message || 'Impossible de contacter le responsable du groupe.', 400);
  }
}

async function handleAdminSavings(request) {
  try {
    await requireAdmin(request);
    const url = new URL(request.url);
    const limit = Math.max(5, Math.min(60, Number(url.searchParams.get('limit')) || 30));
    const cursor = String(url.searchParams.get('cursor') || '').slice(0, 500);
    let query = adminDb.collectionGroup('goals').orderBy(FieldPath.documentId());
    if (cursor) {
      let cursorPath = '';
      try { cursorPath = Buffer.from(cursor, 'base64url').toString('utf8'); } catch { /* invalid cursor */ }
      if (!/^users\/[^/]+\/goals\/[^/]+$/.test(cursorPath)) return errorResponse('Repère de pagination invalide.', 400);
      const cursorDoc = await adminDb.doc(cursorPath).get();
      if (!cursorDoc.exists) return errorResponse('La liste a changé. Actualise les objectifs.', 409);
      query = query.startAfter(cursorDoc);
    }
    const [snapshot, summary] = await Promise.all([query.limit(limit + 1).get(), cursor ? Promise.resolve(null) : calculateAdminSavingsOverview()]);
    const hasMore = snapshot.docs.length > limit;
    const docs = snapshot.docs.slice(0, limit);
    const userIds = [...new Set(docs.map((document) => document.ref.parent.parent?.id).filter(Boolean))];
    const userSnaps = await Promise.all(userIds.map((uid) => adminDb.collection('users').doc(uid).get()));
    const userMap = new Map(userSnaps.filter((document) => document.exists).map((document) => [document.id, document.data()]));
    const goals = [];
    for (let offset = 0; offset < docs.length; offset += 10) {
      const group = docs.slice(offset, offset + 10);
      const amounts = await Promise.all(group.map((document) => getGoalCashDepositSummary(document.ref)));
      group.forEach((document, index) => {
        const data = document.data();
        const uid = document.ref.parent.parent?.id || '';
        const user = userMap.get(uid) || {};
        const active = !data.closed && !data.withdrawnAt;
        const amount = amounts[index];
        const available = !amount.unavailable;
        const depositedAmount = active ? (available ? amount.total : null) : 0;
        const targetAmount = Math.max(0, Number(data.targetAmount) || 0);
        goals.push({
          id: document.id, userId: uid, userName: user.displayName || 'Utilisateur', email: user.email || '',
          name: data.name || (data.type === 'piggybank' ? 'Tirelire' : 'Objectif'),
          type: data.type || 'goal', categoryId: data.categoryId || 'other',
          imageUrl: isValidCloudinaryAvatarUrl(data.imageUrl) ? String(data.imageUrl) : '',
          targetAmount, depositedAmount,
          cashDeposited: active ? (available ? amount.cashTotal : null) : 0,
          borrowedAmount: active ? (available ? amount.borrowedTotal : null) : 0,
          depositCount: active ? (available ? amount.count : null) : 0,
          depositsSummaryAvailable: !active || available,
          debtBalance: Math.max(0, Number(data.debtBalance) || 0),
          progress: targetAmount > 0 && depositedAmount != null ? Math.min(100, Math.round((depositedAmount / targetAmount) * 100)) : null,
          createdAt: serializeAdminValue(data.createdAt || null), deadline: data.deadline || null,
          withdrawalPending: Boolean(data.withdrawalPending), active, closed: !active,
        });
      });
    }
    return NextResponse.json({
      success: true, goals, summary, hasMore,
      nextCursor: hasMore && docs.length ? Buffer.from(docs[docs.length - 1].ref.path, 'utf8').toString('base64url') : null,
    });
  } catch (error) {
    return errorResponse(error.message || 'Impossible de charger les objectifs d’épargne.', 401);
  }
}

async function handleAdminUsers(request) {
  try {
    await requireAdmin(request);
    const url = new URL(request.url);
    const limitValue = Math.max(5, Math.min(100, Number(url.searchParams.get('limit')) || 40));
    const cursor = String(url.searchParams.get('cursor') || '').slice(0, 150);
    const platform = String(url.searchParams.get('platform') || 'all');
    const users = adminDb.collection('users');
    let query = platform === 'android'
      ? users.where('usedAndroidApp', '==', true).orderBy(FieldPath.documentId())
      : platform === 'web'
        ? users.where('usedWebOnly', '==', true).orderBy(FieldPath.documentId())
        : users.orderBy(FieldPath.documentId());
    if (cursor) {
      if (cursor.includes('/')) return errorResponse('Repère de pagination invalide.', 400);
      const cursorDoc = await adminDb.collection('users').doc(cursor).get();
      if (!cursorDoc.exists) return errorResponse('La page a changé. Recharge la liste des comptes.', 409);
      query = query.startAfter(cursorDoc);
    }
    const snapshot = await query.limit(limitValue + 1).get();
    const hasMore = snapshot.docs.length > limitValue;
    const docs = snapshot.docs.slice(0, limitValue).map(safeAdminUser).sort((a, b) =>
      (Date.parse(b.createdAt || b.lastSeenAt || 0) || 0) - (Date.parse(a.createdAt || a.lastSeenAt || 0) || 0)
    );
    return NextResponse.json({ success: true, users: docs, nextCursor: hasMore ? snapshot.docs[limitValue - 1]?.id || null : null });
  } catch (error) { return errorResponse(error.message || 'Impossible de charger les comptes.', 401); }
}

async function handleAdminPremiumChange(request) {
  try {
    const admin = await requireAdmin(request);
    const body = await request.json();
    const uid = String(body.uid || '').trim().slice(0, 128);
    const action = String(body.action || '').trim();
    const reason = String(body.reason || '').trim().slice(0, 300);
    if (!uid || uid.includes('/') || !['activate', 'deactivate'].includes(action)) {
      return errorResponse('Compte ou action Premium invalide.', 400);
    }

    const months = action === 'activate' ? Number(body.months ?? 1) : 0;
    if (action === 'activate' && (!Number.isInteger(months) || months < 1 || months > 12)) {
      return errorResponse('Choisis une durée comprise entre 1 et 12 mois.', 400);
    }
    const countAsRevenue = action === 'activate' && body.countAsRevenue === true;
    const recordRefund = action === 'deactivate' && body.recordRefund === true;
    let amount = null;
    if (countAsRevenue) amount = validateAdminPremiumAmount(body.amount, 'Montant encaissé');
    if (recordRefund) amount = validateAdminPremiumAmount(body.refundAmount, 'Montant remboursé');

    const userRef = adminDb.collection('users').doc(uid);
    const auditRef = adminDb.collection('adminPremiumActions').doc();
    const paymentRef = countAsRevenue ? adminDb.collection('subscriptionPayments').doc() : null;
    const refundRef = recordRefund ? adminDb.collection('subscriptionAccountingAdjustments').doc() : null;
    const now = new Date();
    const nowIso = now.toISOString();

    const result = await adminDb.runTransaction(async (transaction) => {
      const userSnapshot = await transaction.get(userRef);
      if (!userSnapshot.exists) throw new Error('Compte utilisateur introuvable.');
      const userData = userSnapshot.data() || {};
      const oldPremiumUntil = userData.premiumUntil || null;

      let premiumUntil = nowIso;
      if (action === 'activate') {
        premiumUntil = getNextAdminPremiumUntil(userData.premiumUntil, months, now);
        const userPatch = {
          premiumUntil,
          premiumAccessSource: 'admin',
          premiumAccessUpdatedAt: FieldValue.serverTimestamp(),
          premiumAccessUpdatedBy: admin.uid,
        };
        if (countAsRevenue) {
          const manualPricing = calculatePremiumPricing(months, false);
          const actualSavings = Math.max(0, manualPricing.regularAmount - amount);
          const bundleDiscount = Math.min(manualPricing.bundleSavings, actualSavings);
          userPatch.lastPaymentDate = nowIso;
          userPatch.lastPaymentAmount = amount;
          userPatch.lastPaymentMethod = 'admin_manual';
          transaction.create(paymentRef, {
            transId: paymentRef.id,
            userId: uid,
            amount,
            months,
            grantedMonths: months,
            regularAmount: manualPricing.regularAmount,
            bundleDiscount,
            referralDiscount: 0,
            manualAdjustmentDiscount: Math.max(0, actualSavings - bundleDiscount),
            totalSavings: actualSavings,
            status: 'CONFIRMED',
            method: 'admin_manual',
            source: 'admin_manual_activation',
            manualEntry: true,
            paymentProviderFee: 0,
            referralDiscountApplied: false,
            adminUid: admin.uid,
            adminReason: reason,
            createdAt: FieldValue.serverTimestamp(),
            confirmedAt: FieldValue.serverTimestamp(),
          });
        }
        transaction.update(userRef, userPatch);
      } else {
        const currentValue = userData.premiumUntil;
        const currentDate = typeof currentValue?.toDate === 'function'
          ? currentValue.toDate()
          : new Date(currentValue || 0);
        if (!Number.isFinite(currentDate.getTime()) || currentDate <= now) {
          throw new Error('Ce compte ne possède plus d’accès Premium actif.');
        }
        const userPatch = {
          premiumUntil: nowIso,
          premiumAccessSource: 'admin',
          premiumAccessUpdatedAt: FieldValue.serverTimestamp(),
          premiumAccessUpdatedBy: admin.uid,
        };
        if (recordRefund) {
          transaction.create(refundRef, {
            userId: uid,
            amount: -amount,
            status: 'CONFIRMED',
            type: 'REFUND',
            method: 'admin_manual_refund',
            source: 'admin_manual_premium_refund',
            adminUid: admin.uid,
            adminReason: reason,
            createdAt: FieldValue.serverTimestamp(),
            confirmedAt: FieldValue.serverTimestamp(),
          });
        }
        transaction.update(userRef, userPatch);
      }

      transaction.create(auditRef, {
        userId: uid,
        adminUid: admin.uid,
        action,
        oldPremiumUntil,
        newPremiumUntil: premiumUntil,
        months: action === 'activate' ? months : null,
        countAsRevenue,
        recordRefund,
        amount,
        paymentId: paymentRef?.id || null,
        refundId: refundRef?.id || null,
        reason,
        createdAt: FieldValue.serverTimestamp(),
      });
      return { premiumUntil, paymentId: paymentRef?.id || null, refundId: refundRef?.id || null };
    });

    return NextResponse.json({
      success: true,
      action,
      premiumUntil: result.premiumUntil,
      paymentId: result.paymentId,
      refundId: result.refundId,
      countAsRevenue,
      recordRefund,
      amount,
      message: action === 'activate'
        ? (countAsRevenue
          ? 'Accès Premium activé et encaissement ajouté aux recettes.'
          : 'Accès Premium activé sans ajouter de recette ni modifier les paiements historiques.')
        : (recordRefund
          ? 'Accès Premium désactivé. Le remboursement réel a été enregistré séparément; le paiement initial est conservé.'
          : 'Accès Premium désactivé. Tous les paiements historiques sont conservés dans les comptes.'),
    });
  } catch (error) {
    return errorResponse(error.message || 'Impossible de modifier l’accès Premium.', 400);
  }
}

async function handleAdminUserDetail(request) {
  try {
    await requireAdmin(request);
    const url = new URL(request.url);
    const uid = String(url.searchParams.get('uid') || '').slice(0, 150);
    if (!uid || uid.includes('/')) return errorResponse('Compte invalide.', 400);
    const userRef = adminDb.collection('users').doc(uid);
    const [userDoc, chatsSnap, expensesSnap, incomesSnap, goalsSnap, notificationsSnap, billsSnap, debtsSnap, budgetsSnap, subscriptionPaymentsSnap] = await Promise.all([
      userRef.get(),
      userRef.collection('ai_chats')
        .select('title', 'source', 'pinned', 'createdAt', 'updatedAt', 'messageCount', 'lastMessagePreview')
        .orderBy('updatedAt', 'desc').limit(12).get().catch(() => ({ docs: [] })),
      userRef.collection('expenses').orderBy('date', 'desc').limit(10).get().catch(() => ({ docs: [] })),
      userRef.collection('incomes').orderBy('date', 'desc').limit(10).get().catch(() => ({ docs: [] })),
      userRef.collection('goals').orderBy('createdAt', 'desc').limit(30).get().catch(() => ({ docs: [] })),
      userRef.collection('notifications').orderBy('createdAt', 'desc').limit(5).get().catch(() => ({ docs: [] })),
      userRef.collection('bills').orderBy('nextDueDate', 'asc').limit(20).get().catch(() => ({ docs: [] })),
      userRef.collection('debts').orderBy('createdAt', 'desc').limit(30).get().catch(() => ({ docs: [] })),
      userRef.collection('budgets').orderBy('month', 'desc').limit(30).get().catch(() => ({ docs: [] })),
      adminDb.collection('subscriptionPayments').where('userId', '==', uid).limit(20).get().catch(() => ({ docs: [] })),
    ]);
    if (!userDoc.exists) return errorResponse('Compte introuvable.', 404);
    const chats = chatsSnap.docs.map((document) => {
      const data = document.data() || {};
      return {
        id: document.id,
        title: String(data.title || 'Discussion sans titre').slice(0, 120),
        source: data.source === 'notification' ? 'notification' : 'assistant',
        pinned: data.pinned === true,
        createdAt: serializeAdminValue(data.createdAt || null),
        updatedAt: serializeAdminValue(data.updatedAt || data.createdAt || null),
        messageCount: Math.max(0, Number(data.messageCount) || 0),
        lastMessagePreview: String(data.lastMessagePreview || '').slice(0, 140),
      };
    });
    const goals = [];
    for (let offset = 0; offset < goalsSnap.docs.length; offset += 10) {
      const group = goalsSnap.docs.slice(offset, offset + 10);
      const amounts = await Promise.all(group.map((document) => getGoalCashDepositSummary(document.ref)));
      group.forEach((document, index) => {
        const data = document.data();
        const amount = amounts[index];
        const available = !amount.unavailable;
        const depositedAmount = available ? amount.total : null;
        const targetAmount = Math.max(0, Number(data.targetAmount) || 0);
        goals.push({
          id: document.id, ...serializeAdminValue(data),
          depositedAmount,
          cashDeposited: available ? amount.cashTotal : null,
          borrowedAmount: available ? amount.borrowedTotal : null,
          depositCount: available ? amount.count : null,
          depositsSummaryAvailable: available,
          progress: available && targetAmount > 0 ? Math.min(100, Math.round((depositedAmount / targetAmount) * 100)) : null,
          active: !data.closed && !data.withdrawnAt,
        });
      });
    }
    const activeGoals = goals.filter((goal) => goal.active);
    const savingsSummaryAvailable = activeGoals.every((goal) => goal.depositsSummaryAvailable !== false);
    const sumActive = (field) => savingsSummaryAvailable
      ? activeGoals.reduce((sum, goal) => sum + (Number(goal[field]) || 0), 0)
      : null;
    const rawUserData = userDoc.data() || {};
    const pushTokens = Array.isArray(rawUserData.pushTokens)
      ? rawUserData.pushTokens.filter((token) => typeof token === 'string' && token.length > 20)
      : [];
    const pushDeviceCount = pushTokens.length + Math.max(0, Number(rawUserData.webPushDeviceCount) || 0);
    const safeUser = {
      ...rawUserData,
      pushDeviceCount,
      notificationsAvailable: rawUserData.notificationsEnabled === true && pushDeviceCount > 0,
      emailFallbackAvailable: rawUserData.emailRemindersEnabled !== false && String(rawUserData.email || '').includes('@'),
    };
    delete safeUser.pushTokens; delete safeUser.monthlyStats; delete safeUser.dailyStats;
    const recentExpenses = expensesSnap.docs.map((document) => ({ id: document.id, ...serializeAdminValue(document.data()) }));
    const recentIncomes = incomesSnap.docs.map((document) => ({ id: document.id, ...serializeAdminValue(document.data()) }));
    const subscriptionPayments = subscriptionPaymentsSnap.docs
      .map((document) => ({ id: document.id, ...serializeAdminValue(document.data()) }))
      .sort((a, b) => String(b.confirmedAt || b.createdAt || '').localeCompare(String(a.confirmedAt || a.createdAt || '')));
    const activeBillsForNotification = billsSnap.docs.map((document) => ({ id: document.id, ...document.data() }))
      .filter((bill) => bill.active !== false)
      .sort((a, b) => String(a.nextDueDate || '9999-12-31').localeCompare(String(b.nextDueDate || '9999-12-31')));
    const activeDebtsForNotification = debtsSnap.docs.map((document) => ({ id: document.id, ...document.data() }))
      .filter((debt) => Number(debt.remaining ?? debt.amount) > 0 && !['paid', 'closed', 'cancelled'].includes(String(debt.status || '').toLowerCase()));
    const notificationOptions = [];
    const formatFCFA = (value) => Math.max(0, Number(value) || 0).toLocaleString('fr-FR') + ' FCFA';
    if (activeBillsForNotification.length) {
      const bill = activeBillsForNotification[0];
      const dueDate = String(bill.nextDueDate || '');
      const hasDueDate = dueDate.length === 10 && dueDate[4] === '-' && dueDate[7] === '-';
      notificationOptions.push({
        id: 'bill-' + bill.id, label: 'Rappel de facture', categoryId: 'bills', target: '/bills',
        title: hasDueDate ? 'Prépare ta facture « ' + String(bill.name || 'Facture').slice(0, 60) + ' »' : 'Complète les informations de ta facture',
        body: hasDueDate
          ? 'Ta facture « ' + String(bill.name || 'Facture').slice(0, 60) + ' » est prévue pour le ' + dueDate + (Number(bill.amount) > 0 ? ' pour environ ' + formatFCFA(bill.amount) : '') + '. Vérifie son échéance et prépare son paiement dans Pata.'
          : 'Ta facture « ' + String(bill.name || 'Facture').slice(0, 60) + ' » est enregistrée, mais son échéance reste à préciser. Complète les informations dans Pata pour recevoir un rappel utile.',
      });
    }
    if (activeDebtsForNotification.length) {
      const debt = activeDebtsForNotification.sort((a, b) => String(a.dueDate || '9999-12-31').localeCompare(String(b.dueDate || '9999-12-31')))[0];
      const amount = Number(debt.remaining ?? debt.amount) || 0;
      const person = String(debt.person || debt.bankName || 'cette personne').slice(0, 60);
      notificationOptions.push({
        id: 'debt-' + debt.id, label: 'Rappel de dette ou créance', categoryId: 'debts', target: '/debts',
        title: debt.type === 'owed_to_me' ? 'Fais le point sur une somme à recevoir' : 'Fais le point sur ton remboursement',
        body: debt.type === 'owed_to_me'
          ? 'Il te reste ' + formatFCFA(amount) + ' à recevoir de ' + person + (debt.dueDate ? ' (échéance : ' + debt.dueDate + ')' : '') + '. Consulte le suivi dans Pata.'
          : 'Il te reste ' + formatFCFA(amount) + ' à rembourser à ' + person + (debt.dueDate ? ' (échéance : ' + debt.dueDate + ')' : '') + '. Consulte le suivi dans Pata et prépare la prochaine étape.',
      });
    }
    const firstActiveGoal = goals.find((goal) => goal.active && Number(goal.targetAmount) > 0);
    if (firstActiveGoal) {
      notificationOptions.push({
        id: 'goal-' + firstActiveGoal.id, label: 'Rappel d’objectif d’épargne', categoryId: 'savings', target: '/goals',
        title: 'Garde le cap sur « ' + String(firstActiveGoal.name || 'ton objectif').slice(0, 55) + ' »',
        body: 'Ton objectif « ' + String(firstActiveGoal.name || 'Épargne').slice(0, 55) + ' » est à ' + (firstActiveGoal.progress == null ? 'une étape de sa progression' : String(firstActiveGoal.progress) + ' %') + ' de sa cible de ' + formatFCFA(firstActiveGoal.targetAmount) + '. Un versement adapté à tes moyens peut t’aider à poursuivre.',
      });
    }
    const currentMonthBudgets = budgetsSnap.docs.map((document) => ({ id: document.id, ...document.data() }))
      .filter((budget) => budget.month === getDoualaMonthKey() && Number(budget.amount) > 0);
    if (currentMonthBudgets.length) {
      const totalBudgeted = currentMonthBudgets.reduce((sum, budget) => sum + (Number(budget.amount) || 0), 0);
      notificationOptions.push({
        id: 'budget-' + getDoualaMonthKey(), label: 'Rappel de suivi budgétaire', categoryId: 'budgets', target: '/budgets',
        title: 'Vérifie tes enveloppes du mois',
        body: 'Tu as réparti ' + formatFCFA(totalBudgeted) + ' entre tes catégories ce mois-ci. Fais un point sur les montants déjà utilisés et le solde restant dans Pata.',
      });
    }
    if (recentIncomes.length || recentExpenses.length) {
      notificationOptions.push({
        id: 'report-' + getRetentionDoualaDateKey(), label: 'Bilan financier', categoryId: 'reports', target: '/reports',
        title: 'Fais le point sur tes finances',
        body: 'Tes derniers revenus et tes dépenses sont enregistrés dans Pata. Consulte ton rapport pour vérifier les mouvements récents et ajuster tes priorités.',
      });
    }
    if (!notificationOptions.length) notificationOptions.push({
      id: 'checkin-' + getRetentionDoualaDateKey(), label: 'Point quotidien', categoryId: 'daily_checkin', target: '/dashboard',
      title: 'Prends un instant pour faire le point',
      body: 'Quelques minutes suffisent pour vérifier tes revenus, tes dépenses et tes priorités du moment dans Pata.',
    });
    return NextResponse.json({
      success: true,
      user: { id: uid, ...serializeAdminValue(safeUser) }, chats, goals, subscriptionPayments, notificationOptions,
      savingsSummaryAvailable,
      totalSavingsInGoals: sumActive('depositedAmount'),
      cashSavingsInGoals: sumActive('cashDeposited'),
      borrowedSavingsInGoals: sumActive('borrowedAmount'),
      recentExpenseVolume: recentExpenses.reduce((sum, item) => sum + (Number(item.amount) || 0), 0),
      recentIncomeVolume: recentIncomes.reduce((sum, item) => sum + (Number(item.amount) || 0), 0),
      expenses: recentExpenses, incomes: recentIncomes,
      bills: billsSnap.docs.map((document) => ({ id: document.id, ...serializeAdminValue(document.data()) })),
      debts: debtsSnap.docs.map((document) => ({ id: document.id, ...serializeAdminValue(document.data()) })),
      budgets: budgetsSnap.docs.map((document) => ({ id: document.id, ...serializeAdminValue(document.data()) })),
      userCategory: isPremiumAccount(userDoc.data()) ? 'premium' : 'gratuit',
      notifications: notificationsSnap.docs.map((document) => ({ id: document.id, ...serializeAdminValue(document.data()) })),
    });
  } catch (error) {
    return errorResponse(error.message || 'Impossible de charger ce compte.', 401);
  }
}

async function handleAdminUserChat(request) {
  try {
    await requireAdmin(request);
    const url = new URL(request.url);
    const uid = String(url.searchParams.get('uid') || '').trim().slice(0, 150);
    const chatId = String(url.searchParams.get('chatId') || '').trim().slice(0, 150);
    if (!uid || uid.includes('/') || !chatId || chatId.includes('/')) {
      return errorResponse('Compte ou discussion invalide.', 400);
    }
    const snapshot = await adminDb.collection('users').doc(uid).collection('ai_chats').doc(chatId).get();
    if (!snapshot.exists) return errorResponse('Cette discussion n’existe plus.', 404);
    const data = snapshot.data() || {};
    const messages = Array.isArray(data.messages) ? data.messages.map((message) => ({
      role: message?.role === 'assistant' ? 'assistant' : 'user',
      content: String(message?.content || message?.text || '').slice(0, 5000),
      wasAudio: message?.wasAudio === true,
      generatedImage: typeof message?.generatedImage === 'string' ? message.generatedImage : null,
    })) : [];
    return NextResponse.json({ success: true, chat: { id: snapshot.id, messages } });
  } catch (error) {
    return errorResponse(error.message || 'Impossible de charger cette discussion.', 401);
  }
}

async function handleAdminPopularQuestions(request) {
  try {
    await requireAdmin(request);
    const url = new URL(request.url);
    const limit = Math.max(5, Math.min(30, Number(url.searchParams.get('limit')) || 20));
    const cursor = String(url.searchParams.get('cursor') || '').slice(0, 500);
    let query = adminDb.collectionGroup('ai_chats')
      .select('title', 'source', 'pinned', 'createdAt', 'updatedAt', 'messageCount', 'lastMessagePreview')
      .orderBy('updatedAt', 'desc');
    if (cursor) {
      let cursorPath = '';
      try { cursorPath = Buffer.from(cursor, 'base64url').toString('utf8'); } catch { /* invalid cursor */ }
      if (!/^users\/[^/]+\/ai_chats\/[^/]+$/.test(cursorPath)) return errorResponse('Repère de pagination invalide.', 400);
      const cursorDoc = await adminDb.doc(cursorPath).get();
      if (!cursorDoc.exists) return errorResponse('La liste a changé. Actualise les discussions.', 409);
      query = query.startAfter(cursorDoc);
    }
    const snapshot = await query.limit(limit + 1).get();
    const hasMore = snapshot.docs.length > limit;
    const docs = snapshot.docs.slice(0, limit);
    const conversations = [];
    for (let offset = 0; offset < docs.length; offset += 10) {
      const group = docs.slice(offset, offset + 10);
      const items = await Promise.all(group.map(async (chatDoc) => {
        const userRef = chatDoc.ref.parent.parent;
        const userSnap = userRef ? await userRef.get().catch(() => null) : null;
        const userData = userSnap?.exists ? userSnap.data() : {};
        const chatData = chatDoc.data() || {};
        return {
          id: chatDoc.id, userId: userRef?.id || '',
          user: { displayName: userData.displayName || 'Utilisateur', email: userData.email || '', phone: userData.phone || '' },
          title: String(chatData.title || 'Discussion sans titre').slice(0, 120),
          createdAt: serializeAdminValue(chatData.createdAt || null),
          updatedAt: serializeAdminValue(chatData.updatedAt || chatData.createdAt || null),
          messageCount: Math.max(0, Number(chatData.messageCount) || 0),
          lastMessagePreview: String(chatData.lastMessagePreview || '').slice(0, 140),
        };
      }));
      conversations.push(...items);
    }
    return NextResponse.json({
      success: true, conversations, conversationCount: conversations.length,
      hasMore,
      nextCursor: hasMore && docs.length ? Buffer.from(docs[docs.length - 1].ref.path, 'utf8').toString('base64url') : null,
    });
  } catch (error) {
    return errorResponse(error.message || 'Impossible de charger les discussions IA.', 401);
  }
}

async function handleAdminQuestionDetail(request) {
  try {
    await requireAdmin(request);
    const url = new URL(request.url);
    const uid = String(url.searchParams.get('uid') || '').trim().slice(0, 150);
    const chatId = String(url.searchParams.get('chatId') || '').trim().slice(0, 150);
    if (!uid || uid.includes('/') || !chatId || chatId.includes('/')) {
      return errorResponse('Compte ou discussion invalide.', 400);
    }
    const snapshot = await adminDb.collection('users').doc(uid).collection('ai_chats').doc(chatId).get();
    if (!snapshot.exists) return errorResponse('Cette discussion n’existe plus.', 404);
    const data = snapshot.data() || {};
    const messages = Array.isArray(data.messages) ? data.messages.map((message) => ({
      role: message?.role === 'assistant' ? 'assistant' : 'user',
      content: String(message?.content || message?.text || '').slice(0, 5000),
      wasAudio: message?.wasAudio === true,
      generatedImage: typeof message?.generatedImage === 'string' ? message.generatedImage : null,
    })) : [];
    return NextResponse.json({ success: true, chat: { id: snapshot.id, messages } });
  } catch (error) {
    return errorResponse(error.message || 'Impossible de charger cette conversation.', 401);
  }
}

async function handleAdminWithdrawals(request) {
  try {
    await requireAdmin(request);
    const snapshot = await adminDb.collection('withdrawalRequests').orderBy('createdAt', 'desc').limit(40).get();
    return NextResponse.json({ success: true, withdrawals: snapshot.docs.map((doc) => ({ id: doc.id, ...serializeAdminValue(doc.data()) })) });
  } catch (error) { return errorResponse(error.message || 'Impossible de charger les demandes.', 401); }
}

async function unlockGoalAfterPayout(uid, goalId, status, requestId) {
  if (!goalId) return;
  const goalRef = adminDb.collection('users').doc(uid).collection('goals').doc(goalId);
  const patch = { withdrawalPending: false, withdrawalRequestId: null, withdrawalStatus: status };
  if (status === 'PAID') { patch.withdrawnAt = FieldValue.serverTimestamp(); patch.closed = true; }
  await goalRef.set(patch, { merge: true }).catch(() => {});
}

async function handleAdminRejectWithdrawal(request) {
  try {
    await requireAdmin(request);
    const body = await request.json();
    const requestId = String(body.requestId || '').slice(0, 150);
    if (!requestId || requestId.includes('/')) return errorResponse('Demande invalide.', 400);
    const requestRef = adminDb.collection('withdrawalRequests').doc(requestId);
    const result = await adminDb.runTransaction(async (transaction) => {
      const snapshot = await transaction.get(requestRef);
      if (!snapshot.exists) throw new Error('Demande introuvable.');
      const data = snapshot.data();
      if (data.status !== 'PENDING_REVIEW') throw new Error('Cette demande a déjà été traitée.');
      transaction.update(requestRef, {
        status: 'REJECTED',
        adminNote: String(body.reason || 'Demande refusée après vérification.').slice(0, 300),
        reviewedAt: FieldValue.serverTimestamp(),
      });
      return { ...data, requestId };
    });
    if (result.withdrawalType === 'cotisation') await restoreCotisationCycle(result, 'REJECTED');
    else if (result.withdrawalType === 'referral') await settleReferralWithdrawal({ ...result, requestId }, 'REJECTED');
    else await unlockGoalAfterPayout(result.userId, result.goalId, 'REJECTED', requestId);
    await cotisationSendWithdrawalEmail(result, 'rejected');
    await adminDb.collection('users').doc(result.userId).collection('notifications').doc('withdrawal-' + requestId).set({
      title: 'Demande de retrait refusée',
      body: 'Ta demande de retrait a été refusée après vérification. Consulte ton historique pour plus de détails.',
      target: result.withdrawalType === 'cotisation' ? '/cotisations' : result.withdrawalType === 'referral' ? '/settings' : '/goals',
      createdAt: FieldValue.serverTimestamp(),
    }).catch(() => {});
    return NextResponse.json({ success: true });
  } catch (error) { return errorResponse(error.message || 'Impossible de refuser la demande.', 400); }
}

async function notifyWithdrawalStatus(data, status, extraBody = '') {
  const target = data.withdrawalType === 'cotisation' ? '/cotisations' : data.withdrawalType === 'referral' ? '/settings' : '/goals';
  const copy = {
    approved: ['Retrait approuvé', 'L’administration a approuvé ta demande. Le transfert est en cours de traitement.'],
    manual: ['Retrait approuvé', 'L’administration a approuvé ta demande. Le transfert sera effectué manuellement par l’équipe Pata.'],
    paid: ['Retrait envoyé', 'Le transfert de ton retrait a été confirmé.'],
    failed: ['Retrait non effectué', 'Le transfert n’a pas abouti. Consulte ton historique ou contacte l’assistance.'],
  }[status];
  if (!copy) return;
  await adminDb.collection('users').doc(data.userId).collection('notifications').doc('withdrawal-' + data.requestId).set({
    title: copy[0], body: copy[1] + (extraBody ? ' ' + extraBody : ''), target,
    read: false, readAt: null, createdAt: FieldValue.serverTimestamp(),
  }, { merge: true }).catch(() => {});
}

async function finalizeWithdrawalPaid(requestRef, data, updates = {}) {
  const finalData = await adminDb.runTransaction(async (transaction) => {
    const snapshot = await transaction.get(requestRef);
    if (!snapshot.exists) throw new Error('Demande de retrait introuvable.');
    const current = snapshot.data() || {};
    if (current.status === 'PAID') return { ...current, requestId: requestRef.id, duplicate: true };
    if (['FAILED', 'REJECTED'].includes(current.status)) throw new Error('Cette demande est déjà clôturée.');
    transaction.update(requestRef, {
      ...updates,
      status: 'PAID', paidAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
    });
    return { ...current, ...updates, requestId: requestRef.id, status: 'PAID' };
  });
  if (!finalData.duplicate) {
    if (finalData.withdrawalType === 'cotisation') await restoreCotisationCycle(finalData, 'PAID');
    else if (finalData.withdrawalType === 'referral') await settleReferralWithdrawal(finalData, 'PAID');
    else await unlockGoalAfterPayout(finalData.userId, finalData.goalId, 'PAID', requestRef.id);
    await notifyWithdrawalStatus(finalData, 'paid');
    await cotisationSendWithdrawalEmail(finalData, 'paid');
  }
  return finalData;
}

async function markWithdrawalPayoutFailed(requestRef, data, reason) {
  const finalData = await adminDb.runTransaction(async (transaction) => {
    const snapshot = await transaction.get(requestRef);
    if (!snapshot.exists) return null;
    const current = snapshot.data() || {};
    if (['PAID', 'FAILED', 'REJECTED'].includes(current.status)) return null;
    transaction.update(requestRef, {
      status: 'FAILED', providerMessage: String(reason || 'Le retrait a échoué.').slice(0, 350),
      failedAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp(),
    });
    return { ...current, requestId: requestRef.id };
  });
  if (!finalData) return;
  if (finalData.withdrawalType === 'cotisation') await restoreCotisationCycle(finalData, 'FAILED');
  else if (finalData.withdrawalType === 'referral') await settleReferralWithdrawal(finalData, 'FAILED');
  else await unlockGoalAfterPayout(finalData.userId, finalData.goalId, 'FAILED', requestRef.id);
  await notifyWithdrawalStatus(finalData, 'failed');
  await cotisationSendWithdrawalEmail(finalData, 'failed');
}

async function handleAdminApproveWithdrawal(request) {
  let requestRef = null;
  let requestData = null;
  try {
    const admin = await requireAdmin(request);
    const body = await request.json();
    const requestId = String(body.requestId || '').slice(0, 150);
    if (!requestId || requestId.includes('/')) return errorResponse('Demande invalide.', 400);
    requestRef = adminDb.collection('withdrawalRequests').doc(requestId);
    requestData = await adminDb.runTransaction(async (transaction) => {
      const snapshot = await transaction.get(requestRef);
      if (!snapshot.exists) throw new Error('Demande introuvable.');
      const data = snapshot.data() || {};
      const canRetrySasPay = data.status === 'PAYOUT_CONFIGURATION_REQUIRED'
        && String(data.payoutProvider || '').toUpperCase() === 'SASPAY'
        && !data.saspayPayoutId;
      if (data.status !== 'PENDING_REVIEW' && !canRetrySasPay) throw new Error('Cette demande a déjà été traitée ou nécessite un rapprochement manuel.');
      transaction.update(requestRef, {
        status: 'SENDING', reviewedAt: FieldValue.serverTimestamp(),
        approvedBy: admin.uid || admin.email || 'admin',
      });
      return { ...data, requestId };
    });

    const payoutProvider = String(requestData.payoutProvider || getPaymentProviderForCountry(requestData.countryCode || 'CM')).toUpperCase();
    if (payoutProvider !== 'SASPAY') {
      const manualData = {
        payoutMode: 'MANUAL', status: 'APPROVED_MANUAL',
        providerMessage: payoutProvider === 'FAPSHI'
          ? 'Approuvé. L’équipe doit effectuer le transfert manuellement via son système de paiement.'
          : 'Approuvé. L’équipe doit effectuer le transfert manuellement via son système de paiement.',
        approvedAt: FieldValue.serverTimestamp(),
      };
      await requestRef.update(manualData);
      const result = { ...requestData, ...manualData };
      await notifyWithdrawalStatus(result, 'manual');
      await cotisationSendWithdrawalEmail(result, 'approved');
      return NextResponse.json({ success: true, status: 'APPROVED_MANUAL', payoutMode: 'MANUAL' });
    }

    const destination = requestData.payoutDestination || {};
    const countryCode = String(destination.countryCode || requestData.countryCode || '').toUpperCase();
    const currency = String(destination.currency || requestData.currency || '').toUpperCase();
    const networkCode = String(destination.operatorCode || requestData.operatorCode || '').toLowerCase();
    const phone = String(destination.phone || requestData.phone || '');
    if (!countryCode || !currency || !networkCode || !phone) {
      await requestRef.update({
        status: 'PAYOUT_CONFIGURATION_REQUIRED',
        providerMessage: 'Les coordonnées internationales de retrait sont incomplètes.',
      });
      return errorResponse('Les coordonnées SasPay du bénéficiaire sont incomplètes.', 422);
    }
    const payoutAmount = Number(requestData.payoutRequestAmountLocal || requestData.amount);
    if (!Number.isFinite(payoutAmount) || payoutAmount < 1) throw new Error('Montant de décaissement invalide.');
    const payload = {
      amount: formatSasPayMoney(payoutAmount),
      currency, country: countryCode,
      customer: { phone: getSasPayPhone(phone, countryCode) },
      method: networkCode,
      recipient: { msisdn: getSasPayRecipientMsisdn(phone, countryCode) },
      description: String('Retrait Pata · ' + (requestData.goalName || 'Épargne')).slice(0, 120),
    };
    const providerResponse = await callSasPayApi('/payouts/initialize/', {
      method: 'POST', body: payload, idempotencyKey: 'pata-withdrawal-' + requestId,
    });
    const providerData = unwrapSasPayPayload(providerResponse.data) || {};
    if (!providerResponse.ok || !providerData.id) {
      const code = String(providerData.code || '').toLowerCase();
      const message = String(providerData.message || 'SasPay n’a pas accepté le décaissement.').slice(0, 350);
      if (code === 'ip_not_whitelisted') {
        await requestRef.update({
          status: 'PAYOUT_CONFIGURATION_REQUIRED',
          providerMessage: 'L’adresse IP du serveur Pata doit être autorisée dans le tableau de bord SasPay avant les décaissements.',
        });
        return errorResponse('SasPay refuse le décaissement : l’adresse IP du serveur Pata doit être ajoutée à la liste blanche du marchand.', 503);
      }
      if (providerResponse.status >= 500 || providerResponse.status === 408 || providerResponse.status === 429) {
        await requestRef.update({
          status: 'RECONCILIATION_REQUIRED',
          payoutIdempotencyKey: 'pata-withdrawal-' + requestId,
          providerMessage: 'Réponse incertaine de SasPay. Ne relance pas le décaissement ; vérifie cette référence avec SasPay.',
        });
        return errorResponse('La réponse SasPay est incertaine. La demande est bloquée pour rapprochement afin d’éviter un double transfert.', 502);
      }
      await markWithdrawalPayoutFailed(requestRef, requestData, message);
      return errorResponse(message, 502);
    }
    await requestRef.update({
      status: 'PROCESSING', payoutMode: 'SASPAY_API',
      saspayPayoutId: String(providerData.id),
      payoutIdempotencyKey: 'pata-withdrawal-' + requestId,
      providerMessage: String(providerData.message || 'Décaissement transmis à SasPay.').slice(0, 350),
      submittedAt: FieldValue.serverTimestamp(), payoutResponse: JSON.stringify(providerData).slice(0, 1500),
    });
    const result = { ...requestData, status: 'PROCESSING', requestId };
    await notifyWithdrawalStatus(result, 'approved');
    await cotisationSendWithdrawalEmail(result, 'approved');
    return NextResponse.json({ success: true, status: 'PROCESSING', payoutId: String(providerData.id) });
  } catch (error) {
    if (requestRef && requestData) {
      await adminDb.runTransaction(async (transaction) => {
        const fresh = await transaction.get(requestRef);
        if (!fresh.exists || ['PAID', 'FAILED', 'REJECTED', 'APPROVED_MANUAL', 'PROCESSING', 'PAYOUT_CONFIGURATION_REQUIRED', 'RECONCILIATION_REQUIRED'].includes(fresh.data()?.status)) return;
        transaction.update(requestRef, {
          status: 'RECONCILIATION_REQUIRED',
          providerMessage: 'Réponse incertaine. Vérification manuelle requise avant tout nouvel essai.',
        });
      }).catch(() => {});
    }
    return errorResponse(error.message || 'Impossible de transmettre le retrait.', 502);
  }
}

async function handleAdminManualWithdrawalComplete(request) {
  try {
    const admin = await requireAdmin(request);
    const body = await request.json().catch(() => ({}));
    const requestId = String(body.requestId || '').trim().slice(0, 150);
    const manualReference = String(body.manualReference || '').trim().slice(0, 120);
    const adminNote = String(body.note || '').trim().slice(0, 300);
    if (!requestId || requestId.includes('/') || manualReference.length < 4) {
      return errorResponse('Saisis une référence réelle du transfert externe avant de confirmer.', 400);
    }
    const requestRef = adminDb.collection('withdrawalRequests').doc(requestId);
    const snapshot = await requestRef.get();
    if (!snapshot.exists) return errorResponse('Demande introuvable.', 404);
    const current = snapshot.data() || {};
    if (current.status !== 'APPROVED_MANUAL' || current.payoutMode !== 'MANUAL') {
      return errorResponse('Seul un retrait approuvé en attente de transfert manuel peut être confirmé.', 409);
    }
    const result = await finalizeWithdrawalPaid(requestRef, { ...current, requestId }, {
      manualTransferReference: manualReference,
      manualTransferNote: adminNote,
      manualTransferredBy: admin.uid || admin.email || 'admin',
      manualTransferredAt: FieldValue.serverTimestamp(),
    });
    return NextResponse.json({ success: true, status: result.status });
  } catch (error) {
    return errorResponse(error.message || 'Impossible de confirmer le transfert manuel.', 400);
  }
}

async function handleAdminSasPayWithdrawalRefresh(request) {
  try {
    await requireAdmin(request);
    const body = await request.json().catch(() => ({}));
    const requestId = String(body.requestId || '').trim().slice(0, 150);
    if (!requestId || requestId.includes('/')) return errorResponse('Demande invalide.', 400);
    const requestRef = adminDb.collection('withdrawalRequests').doc(requestId);
    const snapshot = await requestRef.get();
    if (!snapshot.exists) return errorResponse('Demande introuvable.', 404);
    const data = snapshot.data() || {};
    if (data.payoutProvider !== 'SASPAY' || !data.saspayPayoutId) return errorResponse('Aucun décaissement SasPay à vérifier.', 409);
    if (['PAID', 'FAILED', 'REJECTED'].includes(data.status)) return NextResponse.json({ success: true, status: data.status });
    const checked = await callSasPayApi('/payouts/' + encodeURIComponent(data.saspayPayoutId) + '/verify/');
    if (!checked.ok) return errorResponse(checked.data?.message || 'Impossible de vérifier le retrait SasPay.', 502);
    const result = unwrapSasPayPayload(checked.data) || {};
    const status = normalizeSasPayStatus(result.status);
    if (status === 'CONFIRMED') {
      const completed = await finalizeWithdrawalPaid(requestRef, { ...data, requestId }, {
        payoutProviderStatus: result.status, payoutProviderResponse: JSON.stringify(result).slice(0, 1500),
      });
      return NextResponse.json({ success: true, status: completed.status });
    }
    if (status === 'FAILED') {
      await markWithdrawalPayoutFailed(requestRef, { ...data, requestId }, result.message || 'SasPay a refusé le décaissement.');
      return NextResponse.json({ success: true, status: 'FAILED' });
    }
    return NextResponse.json({ success: true, status: 'PROCESSING' });
  } catch (error) {
    return errorResponse(error.message || 'Impossible de vérifier le décaissement SasPay.', 502);
  }
}

async function handleFapshiPayoutWebhook(request) {
  try {
    const expectedSecret = process.env.FAPSHI_PAYOUT_WEBHOOK_SECRET;
    const suppliedSecret = request.headers.get('x-wh-secret') || '';
    if (!expectedSecret || !safeStringEqual(suppliedSecret, expectedSecret)) return errorResponse('Webhook non autorisé.', 401);
    const body = await request.json();
    if (String(body.transType || '').toLowerCase() !== 'payout' || !body.externalId) return NextResponse.json({ received: true });
    const requestRef = adminDb.collection('withdrawalRequests').doc(String(body.externalId));
    const snapshot = await requestRef.get();
    if (!snapshot.exists) return NextResponse.json({ received: true });
    const data = { ...snapshot.data(), requestId: requestRef.id };
    const status = String(body.status || '').toUpperCase();
    if (status === 'SUCCESSFUL' && !['PAID', 'FAILED', 'REJECTED'].includes(data.status)) {
      await requestRef.update({
        status: 'PAID', fapshiTransId: body.transId || data.fapshiTransId || null,
        financialTransId: body.financialTransId || null, paidAt: FieldValue.serverTimestamp(),
        providerPayload: { status, amount: Number(body.amount) || data.amount },
      });
      if (data.withdrawalType === 'cotisation') await restoreCotisationCycle(data, 'PAID');
      else if (data.withdrawalType === 'referral') await settleReferralWithdrawal(data, 'PAID');
      else await unlockGoalAfterPayout(data.userId, data.goalId, 'PAID', requestRef.id);
      const target = data.withdrawalType === 'cotisation' ? '/cotisations' : data.withdrawalType === 'referral' ? '/settings' : '/goals';
      await adminDb.collection('users').doc(data.userId).collection('notifications').doc('withdrawal-' + requestRef.id).set({
        title: 'Retrait envoyé',
        body: 'Ton retrait de ' + Number(data.amount).toLocaleString('fr-FR') + ' FCFA a été envoyé.',
        target, createdAt: FieldValue.serverTimestamp(),
      });
      await cotisationSendWithdrawalEmail(data, 'paid');
    } else if (['FAILED', 'EXPIRED'].includes(status) && !['PAID', 'FAILED', 'REJECTED'].includes(data.status)) {
      await requestRef.update({
        status: 'FAILED',
        providerMessage: String(body.reason || 'Le retrait n’a pas pu être effectué.').slice(0, 300),
        failedAt: FieldValue.serverTimestamp(),
      });
      if (data.withdrawalType === 'cotisation') await restoreCotisationCycle(data, 'FAILED');
      else if (data.withdrawalType === 'referral') await settleReferralWithdrawal(data, 'FAILED');
      else await unlockGoalAfterPayout(data.userId, data.goalId, 'FAILED', requestRef.id);
      const target = data.withdrawalType === 'cotisation' ? '/cotisations' : data.withdrawalType === 'referral' ? '/settings' : '/goals';
      await adminDb.collection('users').doc(data.userId).collection('notifications').doc('withdrawal-' + requestRef.id).set({
        title: 'Retrait non effectué',
        body: 'Le prestataire n’a pas pu effectuer ce retrait. Consulte ton historique ou contacte le support.',
        target, createdAt: FieldValue.serverTimestamp(),
      }).catch(() => {});
      await cotisationSendWithdrawalEmail(data, 'failed');
    }
    return NextResponse.json({ received: true });
  } catch (error) {
    console.error('[FAPSHI PAYOUT WEBHOOK]', error.message);
    return NextResponse.json({ received: true });
  }
}

async function handleSaveGoalPayoutDestination(request) {
  try {
    const { uid } = await authenticate(request);
    const body = await request.json().catch(() => ({}));
    const goalId = String(body.goalId || '').trim().slice(0, 150);
    if (!goalId || goalId.includes('/')) return errorResponse('Épargne introuvable.', 400);
    const destination = await validatePayoutDestination(body.destination || body);
    const goalRef = adminDb.collection('users').doc(uid).collection('goals').doc(goalId);
    const goalSnap = await goalRef.get();
    if (!goalSnap.exists) return errorResponse('Cette épargne n’existe plus.', 404);
    if (goalSnap.data()?.withdrawalPending || goalSnap.data()?.withdrawnAt) return errorResponse('La destination ne peut pas être modifiée pendant un retrait ou après la clôture.', 409);
    await goalRef.set({ payoutDestination: destination, payoutDestinationUpdatedAt: FieldValue.serverTimestamp() }, { merge: true });
    return NextResponse.json({ success: true });
  } catch (error) { return errorResponse(error.message || 'Impossible d’enregistrer le moyen de réception.', 400); }
}

async function handleSaveCotisationPayoutDestination(request) {
  try {
    const { uid } = await authenticate(request);
    const body = await request.json().catch(() => ({}));
    const groupId = String(body.groupId || '').trim().slice(0, 150);
    if (!groupId || groupId.includes('/')) return errorResponse('Groupe invalide.', 400);
    const destination = await validatePayoutDestination(body.destination || body);
    const groupRef = adminDb.collection('cotisationGroups').doc(groupId);
    const memberRef = groupRef.collection('members').doc(uid);
    const [groupSnap, memberSnap] = await Promise.all([groupRef.get(), memberRef.get()]);
    if (!groupSnap.exists || !memberSnap.exists || memberSnap.data()?.active !== true) return errorResponse('Tu ne fais pas partie de ce groupe.', 403);
    if (groupSnap.data()?.startedAt) {
      const group = groupSnap.data() || {};
      const meta = await resolveCurrentCotisationCycleMeta(groupRef, group);
      const cycleSnap = await groupRef.collection('cycles').doc(meta.cycleKey).get();
      const cycle = cycleSnap.exists ? cycleSnap.data() || {} : {};
      if (cycle.payoutDestination || Number(cycle.payoutReserveTargetXAF) > 0
        || ['PENDING_REVIEW', 'PROCESSING', 'PAID'].includes(String(cycle.status || '').toUpperCase())) {
        return errorResponse('Les coordonnées de réception de ce tour sont déjà verrouillées.', 409);
      }
    }
    await memberRef.set({ payoutDestination: destination, payoutDestinationUpdatedAt: FieldValue.serverTimestamp() }, { merge: true });
    return NextResponse.json({ success: true });
  } catch (error) { return errorResponse(error.message || 'Impossible d’enregistrer le moyen de réception.', 400); }
}

async function handleGoalWithdrawalRequest(request, actionType = 'withdraw') {
  try {
    const { uid } = await authenticate(request);
    const body = await request.json();
    const goalId = String(body.goalId || '').slice(0, 150);
    if (!goalId || goalId.includes('/')) return errorResponse('Épargne introuvable.', 400);

    const userRef = adminDb.collection('users').doc(uid);
    const goalRef = userRef.collection('goals').doc(goalId);
    const requestRef = adminDb.collection('withdrawalRequests').doc();
    const result = await adminDb.runTransaction(async (transaction) => {
      const [userSnap, goalSnap, depositsSnap] = await Promise.all([
        transaction.get(userRef), transaction.get(goalRef), transaction.get(goalRef.collection('deposits')),
      ]);
      if (!userSnap.exists || !goalSnap.exists) throw new Error('Épargne introuvable.');
      const goal = goalSnap.data() || {};
      if (goal.withdrawalPending || goal.withdrawnAt) throw new Error('Une demande de retrait est déjà en cours pour cette épargne.');
      if (!goal.payoutDestination) throw new Error('Configure d’abord le pays, le réseau et le numéro de réception dans les paramètres de cette épargne.');
      const deposits = depositsSnap.docs.map((doc) => doc.data());
      const totalDeposited = deposits.reduce((sum, item) => sum + (Number(item.amount) || 0), 0);
      const debt = Number(goal.debtBalance) || 0;
      const plan = computeGoalPlan({ ...goal, id: goalSnap.id }, deposits);
      if (actionType === 'withdraw' && goal.type !== 'piggybank' && !plan.isReached) throw new Error('Cet objectif n’a pas encore atteint son montant cible. Tu peux l’annuler si tu souhaites récupérer les fonds, avec les conditions affichées.');
      const latePenalty = goal.type === 'piggybank' ? 0 : Math.max(0, Math.round(Number(plan.penalty) || 0));
      const cancellationPenalty = actionType === 'cancel' && goal.type !== 'piggybank'
        ? Math.round(totalDeposited * 0.10) : 0;
      const platformFee = 0;
      const amount = Math.floor(Math.max(0, totalDeposited - debt - latePenalty - cancellationPenalty - platformFee));
      if (amount < 100) throw new Error('Le montant disponible est inférieur au minimum de retrait de 100 FCFA.');
      if (amount > 500000) throw new Error('Le retrait dépasse le plafond autorisé de 500 000 FCFA pour une seule opération. Contacte le support Pata pour organiser la suite sans risquer de bloquer ton épargne.');
      const userData = userSnap.data();
      transaction.create(requestRef, {
        withdrawalType: 'savings', userId: uid,
        email: userData.email || '', displayName: userData.displayName || 'Utilisateur',
        phone: goal.payoutDestination.phone,
        medium: goal.payoutDestination.medium || goal.payoutDestination.operator,
        countryCode: goal.payoutDestination.countryCode,
        currency: goal.payoutDestination.currency,
        operator: goal.payoutDestination.operator,
        operatorCode: goal.payoutDestination.operatorCode,
        payoutDestination: goal.payoutDestination,
        goalId, goalName: goal.name || (goal.type === 'piggybank' ? 'Tirelire' : 'Objectif'),
        goalType: goal.type || 'goal', actionType, grossAmount: totalDeposited,
        debtDeduction: debt, latePenalty, cancellationPenalty, platformFee,
        amount, currency: goal.payoutDestination.currency || 'XAF',
        status: 'PENDING_REVIEW', requestId: requestRef.id,
        createdAt: FieldValue.serverTimestamp(),
      });
      transaction.update(goalRef, { withdrawalPending: true, withdrawalRequestId: requestRef.id, withdrawalStatus: 'PENDING_REVIEW' });
      return {
        amount, grossAmount: totalDeposited, debt, latePenalty, cancellationPenalty, platformFee,
        requestId: requestRef.id, goalName: goal.name || (goal.type === 'piggybank' ? 'Tirelire' : 'Objectif'),
        payoutDestination: goal.payoutDestination, payoutReserveXAF: Math.max(0, Number(goal.payoutReserveXAF) || 0),
        email: userData.email || '', displayName: userData.displayName || 'Utilisateur',
      };
    });

    let payoutQuote;
    try {
      payoutQuote = await calculateWithdrawalReserve(result.amount, result.payoutDestination);
      if (result.payoutReserveXAF + 1 < payoutQuote.providerFeeXAF) {
        throw new Error('Les frais de retrait ne sont pas entièrement provisionnés. Effectue un versement complémentaire avant de demander le transfert.');
      }
      await requestRef.set({
        payoutProvider: payoutQuote.destination.provider,
        payoutDestination: payoutQuote.destination,
        payoutRequestAmountLocal: payoutQuote.payoutRequestAmountLocal,
        payoutCurrency: payoutQuote.payoutCurrency,
        payoutFeeXAF: payoutQuote.providerFeeXAF,
        payoutFeeReserveXAF: payoutQuote.providerFeeXAF,
        payoutFeeMode: payoutQuote.payoutFeeMode || null,
        payoutRateXafToLocal: payoutQuote.rateXafToLocal || 1,
      }, { merge: true });
    } catch (quoteError) {
      await adminDb.runTransaction(async (transaction) => {
        const [goalSnap, requestSnap] = await Promise.all([transaction.get(goalRef), transaction.get(requestRef)]);
        if (requestSnap.exists && goalSnap.exists && goalSnap.data()?.withdrawalRequestId === result.requestId) {
          transaction.delete(requestRef);
          transaction.update(goalRef, { withdrawalPending: false, withdrawalRequestId: null, withdrawalStatus: null });
        }
      }).catch(() => {});
      throw quoteError;
    }

    await cotisationSendWithdrawalEmail({
      userId: uid, requestId: result.requestId, amount: result.amount,
      email: result.email, displayName: result.displayName,
      goalName: (actionType === 'cancel' ? 'Clôture · ' : 'Retrait · ') + result.goalName,
      withdrawalType: 'savings',
    }, 'received');
    await adminDb.collection('users').doc(uid).collection('notifications').doc('withdrawal-' + result.requestId).set({
      title: 'Demande de retrait reçue',
      body: 'Ta demande de retrait de ' + result.amount.toLocaleString('fr-FR') + ' FCFA a été reçue. Elle attend la vérification de l’administration.',
      target: '/goals', read: false, readAt: null, createdAt: FieldValue.serverTimestamp(),
    }, { merge: true });
    return NextResponse.json({ success: true, amount: result.amount, requestId: result.requestId, payoutFeeXAF: payoutQuote.providerFeeXAF, message: 'Ta demande a été reçue. Elle sera vérifiée avant le transfert.' });
  } catch (error) { return errorResponse(error.message || 'Impossible de créer la demande de retrait.', 400); }
}

async function handleAdminUserNotificationSend(request) {
  try {
    const admin = await requireAdmin(request);
    const body = await request.json();
    const uid = String(body.uid || '').trim().slice(0, 150);
    const slot = String(body.slot || 'evening1');
    const title = String(body.title || '').trim().slice(0, 80);
    const message = String(body.body || '').trim().slice(0, 500);
    const target = String(body.target || '/dashboard').trim();
    const allowedTargets = new Set(['/dashboard', '/bills', '/debts', '/goals', '/budgets', '/reports', '/cotisations', '/premium']);
    if (!uid || uid.includes('/') || !title || !message || !allowedTargets.has(target)
      || !['daytime', 'evening1', 'evening2'].includes(slot)) {
      return errorResponse('Vérifie le destinataire, le message et le créneau de notification.', 400);
    }

    const userRef = adminDb.collection('users').doc(uid);
    const userSnapshot = await userRef.get();
    if (!userSnapshot.exists) return errorResponse('Compte utilisateur introuvable.', 404);
    const userData = userSnapshot.data() || {};
    const pushTokenCount = Array.isArray(userData.pushTokens)
      ? userData.pushTokens.filter((token) => typeof token === 'string' && token.length > 20).length
      : 0;
    const pushDeviceCount = pushTokenCount + Math.max(0, Number(userData.webPushDeviceCount) || 0);
    const hasEnabledPush = userData.notificationsEnabled === true && pushDeviceCount > 0;
    const emailAvailable = userData.emailRemindersEnabled !== false && String(userData.email || '').includes('@');
    if (!hasEnabledPush && !emailAvailable) {
      return errorResponse('Aucun canal disponible : active les notifications sur un appareil ou vérifie l’adresse e-mail et les rappels e-mail du compte.', 409);
    }

    const today = getRetentionDoualaDateKey();
    const notificationId = 'admin-manual-' + slot + '-' + today + '-' + randomBytes(6).toString('hex');
    const slotClaim = slot === 'daytime'
      ? await claimScheduledSpecialSlot(userRef, today, notificationId)
      : await claimScheduledRetentionSlot(userRef, today, notificationId, slot === 'evening2' ? 2 : 1);
    if (!slotClaim.allowed) {
      const reason = slot === 'daytime'
        ? slotClaim.reason === 'minimum_gap'
          ? 'Un délai minimum de 90 minutes doit séparer les notifications de journée.'
          : 'La limite quotidienne de trois notifications de journée est atteinte.'
        : slotClaim.reason === 'pass_limit'
          ? 'Ce passage du soir a déjà utilisé son rappel.'
          : 'Les deux rappels du soir ont déjà été réservés pour aujourd’hui.';
      return errorResponse(reason, 409);
    }

    const notification = {
      title, body: message, target, url: target, source: 'admin_manual_' + slot,
      categoryId: String(body.categoryId || 'admin').slice(0, 80),
      tag: notificationId, personalize: false,
    };
    const pushResult = hasEnabledPush
      ? await sendPataPushToUser(userRef, notification, getPataAppUrl(request), userData)
      : { fcmSent: 0, webPushSent: 0, attempted: 0, failed: 0 };
    const pushSent = Math.max(0, Number(pushResult.fcmSent) || 0) + Math.max(0, Number(pushResult.webPushSent) || 0);
    const emailSent = pushSent === 0
      ? await sendRetentionEmailFallback({
        userData, title, body: message, target,
        category: 'Message personnalisé Pata',
        idempotencyKey: 'pata-admin-notification-' + uid + '-' + notificationId,
      })
      : false;
    await persistAutomaticNotificationDelivery(userRef, userData, notificationId, notification, {
      date: today, pushSent, emailSent, priority: 60,
    });
    await userRef.set({ lastNotificationAt: FieldValue.serverTimestamp() }, { merge: true });
    return NextResponse.json({
      success: true, notificationId, pushSent, emailSent,
      pushAvailable: hasEnabledPush, emailAvailable,
      delivery: pushSent > 0 ? 'push' : emailSent ? 'email_fallback' : 'not_delivered',
      message: pushSent > 0
        ? 'Notification envoyée sur les appareils enregistrés.'
        : emailSent
          ? 'Aucun appareil push disponible : l’e-mail de secours a été accepté.'
          : 'Aucun canal de livraison n’a confirmé l’envoi. Vérifie la configuration e-mail du projet.',
      adminUid: admin.uid,
    });
  } catch (error) {
    console.error('[PATA ADMIN USER NOTIFICATION]', error.message || error);
    return errorResponse(error.message || 'Impossible d’envoyer cette notification.', 500);
  }
}

async function handleAdminNotificationRecipients(request) {
  try {
    await requireAdmin(request);
    const url = new URL(request.url);
    const limit = Math.max(5, Math.min(100, Number(url.searchParams.get('limit')) || 50));
    const cursor = String(url.searchParams.get('cursor') || '').slice(0, 150);
    const users = adminDb.collection('users');
    const queryStats = await Promise.all([
      users.count().get().catch(() => null),
      users.where('notificationsEnabled', '==', true).count().get().catch(() => null),
    ]);
    let query = users.orderBy(FieldPath.documentId());
    if (cursor) {
      if (cursor.includes('/')) return errorResponse('Repère de pagination invalide.', 400);
      const cursorDoc = await users.doc(cursor).get();
      if (!cursorDoc.exists) return errorResponse('La liste a changé. Actualise les destinataires.', 409);
      query = query.startAfter(cursorDoc);
    }
    const snapshot = await query.limit(limit + 1).get();
    const hasMore = snapshot.docs.length > limit;
    const docs = snapshot.docs.slice(0, limit);
    return NextResponse.json({
      success: true,
      totalUsers: Number(queryStats[0]?.data()?.count) || 0,
      optedInUsers: Number(queryStats[1]?.data()?.count) || 0,
      recipients: docs.map((doc) => {
        const data = doc.data() || {};
        const tokens = Array.isArray(data.pushTokens) ? data.pushTokens.filter((token) => typeof token === 'string' && token.length > 20) : [];
        const webPushDeviceCount = Math.max(0, Number(data.webPushDeviceCount) || 0);
        const deviceCount = tokens.length + webPushDeviceCount;
        return {
          id: doc.id, displayName: data.displayName || 'Utilisateur', email: data.email || '', phone: data.phone || '',
          notificationsEnabled: Boolean(data.notificationsEnabled && deviceCount), deviceCount,
          fcmDeviceCount: tokens.length, webPushDeviceCount,
          createdAt: serializeAdminValue(data.createdAt || null), lastSeenAt: serializeAdminValue(data.lastSeenAt || null),
        };
      }),
      hasMore,
      nextCursor: hasMore && docs.length ? docs[docs.length - 1].id : null,
    });
  } catch (error) {
    return errorResponse(error.message || 'Impossible de charger les destinataires.', 401);
  }
}


async function handleAdminNotificationHistory(request) {
  try {
    await requireAdmin(request);
    const url = new URL(request.url);
    const limit = Math.max(10, Math.min(100, Number(url.searchParams.get('limit')) || 50));
    const cursor = String(url.searchParams.get('cursor') || '').slice(0, 150);
    const logs = adminDb.collection('notificationDeliveryLogs');
    const doualaDate = getRetentionDoualaDateKey();
    const utcDate = new Date().toISOString().slice(0, 10);
    const [dailyLogCountSnapshot, emailQuotaSnapshot] = await Promise.all([
      logs.where('date', '==', doualaDate).count().get().catch(() => null),
      adminDb.collection('notificationEmailDailyQuotas').doc(utcDate).get().catch(() => null),
    ]);
    const emailQuotaData = emailQuotaSnapshot?.exists ? emailQuotaSnapshot.data() || {} : null;
    const quotaSummary = {
      doualaDate,
      notificationsRecordedToday: dailyLogCountSnapshot
        ? Math.max(0, Number(dailyLogCountSnapshot.data()?.count) || 0)
        : null,
      utcDate,
      scheduledEmailsReserved: emailQuotaData
        ? Math.max(0, Number(emailQuotaData.count) || 0)
        : emailQuotaSnapshot ? 0 : null,
      scheduledEmailLimit: 100,
    };
    let query = logs.orderBy('createdAt', 'desc');
    if (cursor) {
      if (cursor.includes('/')) return errorResponse('Repère de pagination invalide.', 400);
      const cursorDoc = await logs.doc(cursor).get();
      if (!cursorDoc.exists) return errorResponse('L’historique a changé. Actualise la liste.', 409);
      query = query.startAfter(cursorDoc);
    }
    const snapshot = await query.limit(limit + 1).get();
    const hasMore = snapshot.docs.length > limit;
    const docs = snapshot.docs.slice(0, limit);
    const notifications = docs.map((document) => ({
      id: document.id,
      ...serializeAdminValue(document.data() || {}),
    }));
    return NextResponse.json({
      success: true,
      notifications,
      quotaSummary,
      hasMore,
      nextCursor: hasMore && docs.length ? docs[docs.length - 1].id : null,
    });
  } catch (error) {
    return errorResponse(error.message || 'Impossible de charger l’historique des notifications.', 401);
  }
}

async function buildAdminEmailHighlights(uid) {
  const userRef = adminDb.collection('users').doc(uid);
  const [projectsSnap, goalsSnap, membershipsSnap] = await Promise.all([
    userRef.collection('projects').orderBy('createdAt', 'desc').limit(30).get(),
    userRef.collection('goals').orderBy('createdAt', 'desc').limit(20).get(),
    userRef.collection('cotisationMemberships').limit(30).get(),
  ]);

  const projects = projectsSnap.docs.map((doc) => ({ id: doc.id, ...doc.data() }));
  const activeProjects = projects.filter((project) => project.status === 'active');
  const completedProjects = projects.filter((project) => ['completed', 'done'].includes(String(project.status || '').toLowerCase()));

  const savings = await Promise.all(goalsSnap.docs.map(async (goalDoc) => {
    const data = goalDoc.data() || {};
    const summary = await getGoalCashDepositSummary(goalDoc.ref).catch(() => ({ unavailable: true }));
    const deposited = summary.unavailable ? null : Number(summary.cashTotal ?? summary.total ?? 0);
    const target = Math.max(0, Number(data.targetAmount) || 0);
    return {
      id: goalDoc.id,
      name: String(data.name || 'Objectif sans nom'),
      active: !data.closed && !data.withdrawnAt,
      deposited,
      target,
      progress: target > 0 && deposited !== null ? Math.min(100, Math.round(deposited / target * 100)) : null,
    };
  }));
  const completedSavings = savings.filter((goal) => goal.deposited !== null && goal.target > 0 && goal.deposited >= goal.target);
  const completedSavingsIds = new Set(completedSavings.map((goal) => goal.id));
  const activeSavings = savings.filter((goal) => goal.active && !completedSavingsIds.has(goal.id));

  const cotisations = await Promise.all(membershipsSnap.docs.map(async (membershipDoc) => {
    const membership = membershipDoc.data() || {};
    const groupRef = adminDb.collection('cotisationGroups').doc(String(membership.groupId || membershipDoc.id));
    const groupSnap = await groupRef.get();
    if (!groupSnap.exists) return null;
    const group = groupSnap.data() || {};
    const membersSnap = await groupRef.collection('members').where('active', '==', true).get();
    const cyclesSnap = await groupRef.collection('cycles').orderBy('cycleIndex', 'desc').limit(6).get().catch(() => ({ docs: [] }));
    const latestCycleDoc = cyclesSnap.docs[0] || null;
    const latestCycle = latestCycleDoc?.data() || {};
    const memberRows = membersSnap.docs.map((doc) => ({ uid: doc.id, ...doc.data() }))
      .sort((a, b) => Number(a.turnOrder || 0) - Number(b.turnOrder || 0));
    const ownMember = memberRows.find((member) => member.uid === uid) || null;
    const ownContributionSnap = latestCycleDoc
      ? await groupRef.collection('cycles').doc(latestCycleDoc.id).collection('contributions').doc(uid).get()
      : null;
    const ownContribution = ownContributionSnap?.exists ? ownContributionSnap.data() : {};
    const myPaid = cotisationMoney(ownContribution.amount) + cotisationMoney(ownContribution.penaltyPaid);
    const myRemaining = Math.max(0, cotisationMoney(group.contributionAmount) - cotisationMoney(ownContribution.amount));
    const currentBeneficiary = group.startedAt && memberRows.length
      ? memberRows[(cotisationMoney(latestCycle.cycleIndex) % memberRows.length)]
      : null;
    return {
      name: String(group.name || membership.name || 'Cotisation'),
      role: group.ownerId === uid ? 'Chef de groupe' : 'Membre',
      frequency: cotisationFrequencyLabel(group.frequency),
      amount: cotisationMoney(group.contributionAmount),
      memberCount: membersSnap.size,
      expectedMembers: cotisationExpectedMembers(group, membersSnap.size),
      active: group.status === 'active',
      started: Boolean(group.startedAt),
      position: ownMember?.turnOrder ? cotisationMoney(ownMember.turnOrder) : null,
      beneficiaryName: currentBeneficiary?.displayName || null,
      isMyTurn: currentBeneficiary?.uid === uid,
      dueAt: String(latestCycle.dueAt || ''),
      myPaid,
      myRemaining,
      lastCycleStatus: String(latestCycle.status || ''),
      lastCycleTotal: cotisationMoney(latestCycle.totalCollected),
      lastCycleTarget: cotisationMoney(latestCycle.targetAmount || latestCycle.baseTargetAmount),
    };
  }));
  const activeCotisations = cotisations.filter((item) => item && item.active);
  const completedCotisations = cotisations.filter((item) => item && item.lastCycleStatus === 'PAID');

  const lines = [];
  if (completedProjects.length) {
    lines.push('Projets réalisés : ' + completedProjects.slice(0, 5).map((item) => item.name).join(', ') + '.');
  }
  if (activeProjects.length) {
    lines.push('Projets en cours : ' + activeProjects.slice(0, 5).map((item) => item.name).join(', ') + '.');
  }
  if (completedSavings.length) {
    lines.push('Objectifs d’épargne atteints : ' + completedSavings.slice(0, 5).map((item) => item.name + (item.deposited === null ? '' : ' (' + item.deposited.toLocaleString('fr-FR') + ' FCFA')).join(', ') + '.');
  }
  if (activeSavings.length) {
    lines.push('Épargnes en cours : ' + activeSavings.slice(0, 5).map((item) => item.name + (item.progress === null ? '' : ' (' + item.progress + ' % de progression)')).join(', ') + '.');
  }
  if (completedCotisations.length) {
    lines.push('Tours de cotisation terminés : ' + completedCotisations.slice(0, 5).map((item) => item.name + ' (' + item.lastCycleTotal.toLocaleString('fr-FR') + ' FCFA réunis)').join(', ') + '.');
  }
  if (activeCotisations.length) {
    lines.push('Cotisations en cours : ' + activeCotisations.slice(0, 5).map((item) => {
      const details = [
        item.name + ' — ' + item.amount.toLocaleString('fr-FR') + ' FCFA par personne, ' + item.frequency,
        item.memberCount + '/' + item.expectedMembers + ' membres',
        item.role,
        item.started ? (item.position ? 'ta position : ' + item.position : 'position à confirmer') : 'en attente du lancement',
        item.started && item.beneficiaryName ? 'bénéficiaire actuel : ' + item.beneficiaryName + (item.isMyTurn ? ' (ton tour)' : '') : '',
        item.dueAt ? 'échéance : ' + item.dueAt : '',
        item.started ? 'versements confirmés par toi : ' + item.myPaid.toLocaleString('fr-FR') + ' FCFA, reste personnel : ' + item.myRemaining.toLocaleString('fr-FR') + ' FCFA' : '',
        item.started ? 'collecte du tour : ' + item.lastCycleTotal.toLocaleString('fr-FR') + ' / ' + item.lastCycleTarget.toLocaleString('fr-FR') + ' FCFA' : '',
      ].filter(Boolean);
      return details.join(' ; ');
    }).join(' | ') + '.');
  }
  if (!lines.length) lines.push('Ton compte ne comporte pas encore de projet, d’objectif d’épargne ou de cotisation renseigné. Tu peux commencer progressivement, selon tes priorités.');
  return {
    completedProjects: completedProjects.length,
    activeProjects: activeProjects.length,
    activeSavings: activeSavings.length,
    completedSavings: completedSavings.length,
    activeCotisations: activeCotisations.length,
    completedCotisations: completedCotisations.length,
    text: lines.join('\n'),
  };
}

async function handleAdminEmailStatus(request) {
  try {
    await requireAdmin(request);
    const status = await getResendEmailConfigurationStatus();
    return NextResponse.json({ success: true, ...status });
  } catch (error) {
    console.error('[PATA ADMIN EMAIL STATUS]', error.message || error);
    return errorResponse(error.message || 'Impossible de vérifier la configuration e-mail.', 502);
  }
}

async function handleAdminEmailTest(request) {
  try {
    const admin = await requireAdmin(request);
    const adminSnap = await adminDb.collection('users').doc(admin.uid).get();
    const email = String(adminSnap.data()?.email || admin.email || '').trim();
    if (!email || !email.includes('@')) return errorResponse('Aucune adresse e-mail valide n’est associée au compte administrateur.', 400);
    const sent = await sendPataEmail({
      to: email,
      subject: 'Pata — vérification de la réception des e-mails',
      html: customAdminEmail({
        name: String(adminSnap.data()?.displayName || 'Administrateur'),
        headline: 'Le canal e-mail de Pata est en cours de test.',
        body: 'Ce message confirme que Pata a pu transmettre un e-mail à Resend depuis l’adresse notifications@pata-yam.site. Vérifie également la boîte de réception et le dossier courrier indésirable.',
        ctaUrl: '/dashboard',
        ctaLabel: 'Ouvrir Pata',
      }),
      idempotencyKey: 'pata-admin-email-test-' + admin.uid + '-' + Date.now(),
    });
    return NextResponse.json({ success: true, accepted: true, recipientEmail: email, emailId: sent.id || null });
  } catch (error) {
    console.error('[PATA ADMIN EMAIL TEST]', error.message || error);
    return errorResponse(error.message || 'Le test d’envoi e-mail a échoué.', 502);
  }
}

async function handleAdminEmailSend(request) {
  try {
    const admin = await requireAdmin(request);
    const body = await request.json();
    const recipientUid = String(body.recipientUid || '').trim();
    const subject = String(body.subject || '').trim().slice(0, 140);
    const message = String(body.message || '').trim().slice(0, 5000);
    const ctaPath = String(body.ctaPath || '/dashboard');
    const ctaLabel = String(body.ctaLabel || 'Ouvrir Pata').trim().slice(0, 50);
    const templateKey = String(body.templateKey || 'custom').slice(0, 40);
    if (!recipientUid || recipientUid.includes('/') || !subject || !message) {
      return errorResponse('Le destinataire, l’objet et le message sont obligatoires.', 400);
    }
    if (!ctaPath.startsWith('/') || ctaPath.startsWith('//')) return errorResponse('Lien interne invalide.', 400);
    const recipientSnap = await adminDb.collection('users').doc(recipientUid).get();
    if (!recipientSnap.exists) return errorResponse('Compte destinataire introuvable.', 404);
    const recipient = recipientSnap.data() || {};
    const email = String(recipient.email || '').trim();
    if (!email || !email.includes('@')) return errorResponse('Cet utilisateur ne possède pas d’adresse e-mail valide.', 400);
    const name = String(recipient.displayName || email.split('@')[0] || 'Utilisateur').slice(0, 100);
    const highlights = await buildAdminEmailHighlights(recipientUid);
    const messageWithHighlights = templateKey === 'congratulations'
      ? message + '\n\nVoici ce que nous pouvons mettre en valeur dans ton parcours sur Pata :\n' + highlights.text + '\n\nNous tenons à souligner les efforts engagés dans ces projets, ces objectifs d’épargne et ces cotisations. Chaque réalisation mérite d’être reconnue, tout en gardant un rythme qui reste adapté à ta situation.'
      : message + '\n\nTon parcours Pata :\n' + highlights.text;
    const sent = await sendPataEmail({
      to: email,
      subject,
      html: customAdminEmail({ name, headline: subject, body: messageWithHighlights, ctaUrl: ctaPath, ctaLabel }),
      idempotencyKey: `pata-admin-${admin.uid}-${recipientUid}-${Date.now()}`,
    });
    await adminDb.collection('adminEmailLogs').add({
      adminUid: admin.uid,
      recipientUid,
      recipientEmail: email,
      subject,
      message: messageWithHighlights,
      templateKey,
      highlights,
      resendEmailId: sent.id || null,
      status: 'accepted',
      createdAt: FieldValue.serverTimestamp(),
    });
    return NextResponse.json({ success: true, emailId: sent.id || null, recipientEmail: email, highlights });
  } catch (error) {
    console.error('[PATA ADMIN EMAIL]', error.message || error);
    return errorResponse(error.message || 'Le message e-mail n’a pas pu être envoyé.', 502);
  }
}

async function handleAdminNotificationTemplates(request) {
  try {
    const admin = await requireAdmin(request);
    const snapshot = await adminDb.collection('users').doc(admin.uid)
      .collection('savedAdminNotificationTemplates')
      .orderBy('createdAt', 'desc').limit(50).get();
    const templates = snapshot.docs.map((doc) => {
      const data = doc.data() || {};
      return {
        id: doc.id,
        title: String(data.title || '').slice(0, 80),
        message: String(data.message || '').slice(0, 220),
        path: String(data.path || '/dashboard'),
        imageUrl: String(data.imageUrl || ''),
        createdAt: data.createdAt?.toDate ? data.createdAt.toDate().toISOString() : '',
      };
    });
    return NextResponse.json({ success: true, templates });
  } catch (error) {
    console.error('[ADMIN NOTIFICATION TEMPLATES]', error.message || error);
    return errorResponse(error.message || 'Impossible de charger les modèles de notification.', 500);
  }
}

async function handleAdminBroadcast(request) {
  try {
    const admin = await requireAdmin(request);
    const body = await request.json();
    const title = String(body.title || '').trim().slice(0, 80);
    const message = String(body.message || '').trim().slice(0, 220);
    const rawImageUrl = String(body.imageUrl || '').trim();
    const imageUrl = rawImageUrl ? getSafeNotificationImageUrl(rawImageUrl) : '';
    if (rawImageUrl && !imageUrl) return errorResponse('Le lien de l’image doit être une URL HTTPS valide.', 400);
    const path = String(body.path || '/dashboard');
    const recipientMode = body.recipientMode === 'selected' ? 'selected' : 'all';
    const recipientIds = [...new Set((Array.isArray(body.recipientIds) ? body.recipientIds : [])
      .map((value) => String(value || '').trim()).filter((value) => value && !value.includes('/')))].slice(0, 500);
    if (!title || !message) return errorResponse('Écris un titre et un message.', 400);
    if (!path.startsWith('/') || path.startsWith('//')) return errorResponse('Lien interne invalide.', 400);
    if (recipientMode === 'selected' && !recipientIds.length) return errorResponse('Sélectionne au moins un destinataire.', 400);

    let recipientDocs = [];
    if (recipientMode === 'all') {
      recipientDocs = (await adminDb.collection('users').orderBy(FieldPath.documentId()).get()).docs;
    } else {
      for (let offset = 0; offset < recipientIds.length; offset += 10) {
        const refs = recipientIds.slice(offset, offset + 10).map((uid) => adminDb.collection('users').doc(uid));
        const snapshots = await Promise.all(refs.map((ref) => ref.get()));
        recipientDocs.push(...snapshots.filter((doc) => doc.exists));
      }
    }
    if (!recipientDocs.length) return errorResponse('Aucun compte destinataire trouvé.', 404);

    let savedTemplateId = null;
    if (body.saveAsTemplate === true) {
      const templateRef = adminDb.collection('users').doc(admin.uid)
        .collection('savedAdminNotificationTemplates').doc();
      await templateRef.set({
        title, message, path, imageUrl: imageUrl || '',
        createdAt: FieldValue.serverTimestamp(),
      });
      savedTemplateId = templateRef.id;
    }

    const tag = `pata-admin-${Date.now()}`;
    const notificationId = adminDb.collection('notificationIds').doc().id;
    let inAppDelivered = 0;
    for (let offset = 0; offset < recipientDocs.length; offset += 400) {
      const batch = adminDb.batch();
      const group = recipientDocs.slice(offset, offset + 400);
      group.forEach((userDoc) => {
        const notificationRef = userDoc.ref.collection('notifications').doc(notificationId);
        batch.set(notificationRef, { title, body: message, target: path, source: 'admin', ...(imageUrl ? { imageUrl } : {}), read: false, readAt: null, createdAt: FieldValue.serverTimestamp() });
      });
      await batch.commit();
      inAppDelivered += group.length;
    }

    const tokenOwners = new Map();
    const webPushTargets = [];
    const pushRecipientPaths = new Set();
    for (const userDoc of recipientDocs) {
      const data = userDoc.data() || {};
      // Le jeton ou l'abonnement enregistré est la preuve concrète d'inscription.
      // notificationsEnabled n'est qu'un résumé susceptible d'être périmé.
      const tokens = Array.isArray(data.pushTokens)
        ? data.pushTokens.filter((token) => typeof token === 'string' && token.length > 20)
        : [];
      for (const token of tokens) {
        if (!tokenOwners.has(token)) tokenOwners.set(token, []);
        tokenOwners.get(token).push(userDoc.ref);
        pushRecipientPaths.add(userDoc.ref.path);
      }
      {
        const subscriptions = await userDoc.ref.collection('webPushSubscriptions').get();
        for (const subscriptionDoc of subscriptions.docs) {
          const subscriptionData = subscriptionDoc.data() || {};
          if (subscriptionData.endpoint && subscriptionData.keys?.p256dh && subscriptionData.keys?.auth) {
            pushRecipientPaths.add(userDoc.ref.path);
            webPushTargets.push({
              userRef: userDoc.ref,
              subscriptionRef: subscriptionDoc.ref,
              subscription: {
                endpoint: subscriptionData.endpoint,
                expirationTime: subscriptionData.expirationTime ?? null,
                keys: subscriptionData.keys,
              },
            });
          }
        }
      }
    }

    const optedTokens = [...tokenOwners.keys()];
    let pushSent = 0;
    let pushFailed = 0;
    let webPushSent = 0;
    let webPushFailed = 0;
    const failureDetails = [];
    const invalidTokens = [];
    const invalidWebPush = [];
    let pushError = '';
    let webPushError = '';
    const appUrl = getPataAppUrl(request);

    for (let offset = 0; offset < optedTokens.length; offset += 40) {
      const chunk = optedTokens.slice(offset, offset + 40);
      const results = await Promise.allSettled(chunk.map((token) => adminMessaging.send({
        token,
        notification: { title, body: message, ...(imageUrl ? { imageUrl } : {}) },
        data: { title, body: message, url: path, tag, imageUrl, source: 'admin' },
        android: {
          priority: 'high',
          notification: { channelId: 'pata_general', icon: 'ic_stat_pata', color: '#0b5c46', ...(imageUrl ? { imageUrl } : {}) },
        },
        webpush: {
          headers: { TTL: '86400', Urgency: 'high' },
          notification: {
            title, body: message,
            icon: appUrl + '/pata-notification.svg',
            badge: appUrl + '/pata-notification-badge.svg',
            tag, renotify: false, ...(imageUrl ? { image: imageUrl } : {}),
          },
          fcmOptions: { link: new URL(path, appUrl).toString() },
        },
      })));
      for (let index = 0; index < results.length; index += 1) {
        const result = results[index];
        if (result.status === 'fulfilled') { pushSent += 1; continue; }
        pushFailed += 1;
        const token = chunk[index];
        const error = result.reason;
        const code = error.code || 'messaging/unknown-error';
        failureDetails.push({ channel: 'fcm', tokenSuffix: token.slice(-8), code });
        console.warn('[ADMIN BROADCAST FCM]', code);
        if (['messaging/registration-token-not-registered', 'messaging/invalid-registration-token'].includes(code)) invalidTokens.push(token);
        else if (!pushError) pushError = error.message || 'Erreur du service Firebase.';
      }
    }

    if (invalidTokens.length) {
      const invalidSet = new Set(invalidTokens);
      const ownerRefs = new Map();
      for (const token of invalidTokens) for (const ref of tokenOwners.get(token) || []) ownerRefs.set(ref.path, ref);
      for (const ref of ownerRefs.values()) {
        await adminDb.runTransaction(async (transaction) => {
          const snapshot = await transaction.get(ref);
          if (!snapshot.exists) return;
          const currentTokens = Array.isArray(snapshot.data()?.pushTokens) ? snapshot.data().pushTokens : [];
          const remainingTokens = currentTokens.filter((token) => !invalidSet.has(token));
          const webPushDeviceCount = Number(snapshot.data()?.webPushDeviceCount) || 0;
          transaction.set(ref, {
            pushTokens: remainingTokens,
            notificationsEnabled: remainingTokens.length + webPushDeviceCount > 0,
            notificationsUpdatedAt: FieldValue.serverTimestamp(),
          }, { merge: true });
        });
      }
    }

    for (let offset = 0; offset < webPushTargets.length; offset += 40) {
      const chunk = webPushTargets.slice(offset, offset + 40);
      const results = await Promise.allSettled(chunk.map((target) => sendPataWebPush(target.subscription, {
        title, body: message, url: path, tag, imageUrl,
      })));
      for (let index = 0; index < results.length; index += 1) {
        const result = results[index];
        if (result.status === 'fulfilled') {
          webPushSent += 1;
          continue;
        }
        webPushFailed += 1;
        const error = result.reason;
        failureDetails.push({
          channel: 'webpush',
          endpointSuffix: String(chunk[index].subscription.endpoint).slice(-18),
          code: String(error?.statusCode || error?.code || error?.message || 'webpush/unknown-error').slice(0, 120),
        });
        if (isExpiredWebPushError(error)) invalidWebPush.push(chunk[index]);
        else if (!webPushError) webPushError = error.message || 'Erreur du service Web Push.';
      }
    }

    for (const target of invalidWebPush) {
      await target.subscriptionRef.delete().catch(() => {});
      const countSnapshot = await target.userRef.collection('webPushSubscriptions').count().get().catch(() => null);
      const webPushDeviceCount = Number(countSnapshot?.data()?.count) || 0;
      const userSnapshot = await target.userRef.get().catch(() => null);
      const tokens = Array.isArray(userSnapshot?.data()?.pushTokens) ? userSnapshot.data().pushTokens : [];
      await target.userRef.set({
        webPushDeviceCount,
        notificationsEnabled: webPushDeviceCount + tokens.length > 0,
        notificationsUpdatedAt: FieldValue.serverTimestamp(),
      }, { merge: true }).catch(() => {});
    }

    const totalPushSent = pushSent + webPushSent;
    const totalPushFailed = pushFailed + webPushFailed;
    const optedInDevices = optedTokens.length + webPushTargets.length;
    return NextResponse.json({
      success: true, notificationId, recipientMode, inAppDelivered,
      templateSaved: Boolean(savedTemplateId), templateId: savedTemplateId,
      optedInDevices, pushRecipients: pushRecipientPaths.size,
      recipientsWithoutPush: Math.max(0, inAppDelivered - pushRecipientPaths.size),
      pushSent: totalPushSent, fcmPushSent: pushSent, webPushSent,
      pushFailed: totalPushFailed, fcmPushFailed: pushFailed, webPushFailed,
      pushMode: optedInDevices ? 'fcm-and-webpush' : 'in-app-only',
      invalidTokensRemoved: invalidTokens.length,
      invalidWebPushSubscriptionsRemoved: invalidWebPush.length,
      pushError: pushError || webPushError || null,
      pushFailureDetails: failureDetails.slice(0, 25),
      message: optedInDevices
        ? 'Notification enregistrée dans Pata pour ' + inAppDelivered + ' compte(s). Comptes avec appareil inscrit : ' + pushRecipientPaths.size + '/' + inAppDelivered + '. Envois acceptés : ' + totalPushSent + '/' + optedInDevices + ' appareil(s) (Firebase : ' + pushSent + ', Web Push : ' + webPushSent + '). Échecs : ' + totalPushFailed + '.'
        : 'Notification enregistrée dans Pata pour ' + inAppDelivered + ' compte(s). Aucun appareil distant n’est inscrit pour les notifications système.',
    });
  } catch (error) {
    console.error('[ADMIN BROADCAST]', error.code || error.message);
    return errorResponse(error.message || 'La diffusion n’a pas pu être enregistrée.', 502);
  }
}

/* ═══════════════════ PROJETS PREMIUM ═══════════════════ */

async function handleProjectFinancialSummary(request) {
  try {
    const { uid } = await authenticate(request);
    const body = await request.json();
    const projectIds = [...new Set((Array.isArray(body.projectIds) ? body.projectIds : [])
      .map((value) => String(value || '').trim())
      .filter((value) => value && !value.includes('/')))].slice(0, 40);
    const userRef = adminDb.collection('users').doc(uid);
    const summaries = await Promise.all(projectIds.map(async (projectId) => {
      const [expensesSnap, incomesSnap, borrowedRowsSnap] = await Promise.all([
        userRef.collection('expenses').where('projectId', '==', projectId)
          .aggregate({ total: AggregateField.sum('amount') }).get(),
        userRef.collection('incomes').where('projectId', '==', projectId)
          .aggregate({ total: AggregateField.sum('amount') }).get(),
        userRef.collection('incomes').where('projectId', '==', projectId)
          .where('flowType', '==', 'debt_borrowed').get(),
      ]);
      const totalIncome = Math.max(0, Number(incomesSnap.data()?.total) || 0);
      const borrowedRows = borrowedRowsSnap.docs.map((doc) => doc.data() || {});
      const inKindDebtTotal = borrowedRows
        .filter((item) => item.neutralFlow === true && item.availableAsFunding !== true)
        .reduce((sum, item) => sum + (Number(item.amount) || 0), 0);
      const borrowedFunding = borrowedRows.filter(isIncomeCountedAsSource)
        .reduce((sum, item) => sum + (Number(item.amount) || 0), 0);
      return {
        projectId,
        spent: Math.max(0, Number(expensesSnap.data()?.total) || 0),
        income: Math.max(0, totalIncome - inKindDebtTotal),
        borrowedFunding,
      };
    }));
    return NextResponse.json({ success: true, summaries });
  } catch (error) {
    console.error('[PATA PROJECT SUMMARY]', error.message || error);
    return errorResponse(error.message || 'Impossible de calculer les totaux des projets.', 502);
  }
}

async function handleCreateProject(request) {
  try {
    const { uid } = await authenticate(request);
    const body = await request.json();
    const name = String(body.name || '').trim().slice(0, 100);
    const description = String(body.description || '').trim().slice(0, 500);
    const targetAmount = body.targetAmount === '' || body.targetAmount == null ? null : Math.round(Number(body.targetAmount));
    if (!name) return errorResponse('Donne un nom à ton projet.', 400);
    if (targetAmount !== null && (!Number.isSafeInteger(targetAmount) || targetAmount <= 0 || targetAmount > 1_000_000_000)) return errorResponse('Le budget indicatif est invalide.', 400);
    const userRef = adminDb.collection('users').doc(uid);
    const projectRef = userRef.collection('projects').doc();
    await adminDb.runTransaction(async (transaction) => {
      const userSnap = await transaction.get(userRef);
      if (!userSnap.exists) throw new Error('Profil utilisateur introuvable.');
      if (!isPremiumAccount(userSnap.data())) throw new Error('La création de projets est réservée à Pata Premium.');
      transaction.create(projectRef, { name, description, targetAmount, status: 'active', createdAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp() });
    });
    return NextResponse.json({ success: true, id: projectRef.id });
  } catch (error) { return errorResponse(error.message || 'Impossible de créer ce projet.', /Premium|introuvable/i.test(error.message || '') ? 403 : 400); }
}

async function handleUpdateProject(request) {
  try {
    const { uid } = await authenticate(request);
    const body = await request.json();
    const projectId = String(body.projectId || '').trim().slice(0, 150);
    if (!projectId || projectId.includes('/')) return errorResponse('Projet invalide.', 400);
    const patch = {};
    if (body.name !== undefined) patch.name = String(body.name || '').trim().slice(0, 100);
    if (body.description !== undefined) patch.description = String(body.description || '').trim().slice(0, 500);
    if (body.status !== undefined) {
      if (!['active', 'completed', 'archived'].includes(body.status)) return errorResponse('Statut de projet invalide.', 400);
      patch.status = body.status;
    }
    if (body.targetAmount !== undefined) {
      const amount = body.targetAmount === '' || body.targetAmount == null ? null : Math.round(Number(body.targetAmount));
      if (amount !== null && (!Number.isSafeInteger(amount) || amount <= 0 || amount > 1_000_000_000)) return errorResponse('Budget indicatif invalide.', 400);
      patch.targetAmount = amount;
    }
    if (patch.name === '') return errorResponse('Le nom du projet est obligatoire.', 400);
    patch.updatedAt = FieldValue.serverTimestamp();
    const userRef = adminDb.collection('users').doc(uid);
    const projectRef = userRef.collection('projects').doc(projectId);
    await adminDb.runTransaction(async (transaction) => {
      const [userSnap, projectSnap] = await Promise.all([transaction.get(userRef), transaction.get(projectRef)]);
      if (!userSnap.exists || !projectSnap.exists) throw new Error('Projet introuvable.');
      if (!isPremiumAccount(userSnap.data())) throw new Error('Cette fonction nécessite Pata Premium.');
      transaction.update(projectRef, patch);
    });
    return NextResponse.json({ success: true });
  } catch (error) { return errorResponse(error.message || 'Impossible de modifier le projet.', 400); }
}

async function handleDeleteProject(request) {
  try {
    const { uid } = await authenticate(request);
    const body = await request.json();
    const projectId = String(body.projectId || '').trim().slice(0, 150);
    const mode = body.mode === 'delete' ? 'delete' : 'detach';
    if (!projectId || projectId.includes('/')) return errorResponse('Projet invalide.', 400);
    const userRef = adminDb.collection('users').doc(uid);
    const projectRef = userRef.collection('projects').doc(projectId);
    const [projectSnap, expensesSnap, incomesSnap] = await Promise.all([
      projectRef.get(),
      userRef.collection('expenses').where('projectId', '==', projectId).get(),
      userRef.collection('incomes').where('projectId', '==', projectId).get(),
    ]);
    if (!projectSnap.exists) return errorResponse('Projet introuvable.', 404);
    const countedExpenses = expensesSnap.docs.filter((doc) => doc.data()?.neutralFlow !== true);
    const countedIncomes = incomesSnap.docs.filter((doc) => isIncomeCountedAsSource(doc.data() || {}));
    const expenseTotal = countedExpenses.reduce((sum, doc) => sum + (Number(doc.data()?.amount) || 0), 0);
    const incomeTotal = countedIncomes.reduce((sum, doc) => sum + (Number(doc.data()?.amount) || 0), 0);
    const operations = [...expensesSnap.docs.map((doc) => ({ ref: doc.ref })), ...incomesSnap.docs.map((doc) => ({ ref: doc.ref }))];
    for (let index = 0; index < operations.length; index += 400) {
      const batch = adminDb.batch();
      for (const operation of operations.slice(index, index + 400)) {
        if (mode === 'detach') batch.update(operation.ref, { projectId: null, projectName: null, updatedAt: FieldValue.serverTimestamp() });
        else batch.delete(operation.ref);
      }
      await batch.commit();
    }
    const finalBatch = adminDb.batch();
    finalBatch.delete(projectRef);
    if (mode === 'delete') {
      finalBatch.set(userRef, {
        lifetimeExpenseAmount: FieldValue.increment(-expenseTotal),
        lifetimeExpenseCount: FieldValue.increment(-countedExpenses.length),
        lifetimeIncomeAmount: FieldValue.increment(-incomeTotal),
        lifetimeIncomeCount: FieldValue.increment(-countedIncomes.length),
      }, { merge: true });
    }
    await finalBatch.commit();
    return NextResponse.json({ success: true, mode, operationCount: operations.length });
  } catch (error) {
    return errorResponse(error.message || 'Impossible de supprimer le projet.', 400);
  }
}

/* ═══════════════════ COTISATIONS / TONTINES ═══════════════════ */

function cotisationToday() {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Douala', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
}

function cotisationAddDays(dateKey, days) {
  const date = new Date(String(dateKey) + 'T12:00:00Z');
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

function cotisationAddMonths(dateKey, months) {
  const source = new Date(String(dateKey) + 'T12:00:00Z');
  const day = source.getUTCDate();
  const first = new Date(Date.UTC(source.getUTCFullYear(), source.getUTCMonth() + months, 1));
  const lastDay = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
  first.setUTCDate(Math.min(day, lastDay));
  return first.toISOString().slice(0, 10);
}

function getCotisationCycleMeta(group, today = cotisationToday()) {
  const startDate = String(group.startDate || today);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(startDate)) throw new Error('La date de début de cette cotisation est invalide.');
  const start = new Date(startDate + 'T12:00:00Z');
  const current = new Date(today + 'T12:00:00Z');
  if (Number.isNaN(start.getTime()) || Number.isNaN(current.getTime())) throw new Error('Période de cotisation invalide.');
  const frequency = ['daily', 'weekly', 'monthly'].includes(group.frequency) ? group.frequency : 'monthly';
  if (current < start) {
    const next = frequency === 'daily' ? cotisationAddDays(startDate, 1)
      : frequency === 'weekly' ? cotisationAddDays(startDate, 7)
      : cotisationMonthlyDueDate(startDate, group.dueDay);
    return { cycleIndex: 0, cycleKey: 'cycle-0001', startDate, dueAt: next, notStarted: true };
  }
  let index = 0;
  if (frequency === 'daily' || frequency === 'weekly') {
    const days = Math.floor((Date.UTC(current.getUTCFullYear(), current.getUTCMonth(), current.getUTCDate()) - Date.UTC(start.getUTCFullYear(), start.getUTCMonth(), start.getUTCDate())) / 86400000);
    index = Math.floor(days / (frequency === 'daily' ? 1 : 7));
  } else {
    // Les périodes mensuelles se calent sur le jour d'origine, ou le dernier jour d'un mois plus court.
    // Ex. 31 janvier -> 28 février -> 31 mars.
    index = 0;
    while (index < 6000) {
      const nextCycleStart = cotisationAddMonths(startDate, index + 1);
      if (nextCycleStart > today) break;
      index += 1;
    }
  }
  const periodStart = frequency === 'daily' ? cotisationAddDays(startDate, index)
    : frequency === 'weekly' ? cotisationAddDays(startDate, index * 7)
    : cotisationAddMonths(startDate, index);
  const dueAt = frequency === 'daily' ? cotisationAddDays(periodStart, 1)
    : frequency === 'weekly' ? cotisationAddDays(periodStart, 7)
    : cotisationMonthlyDueDate(periodStart, group.dueDay);
  return { cycleIndex: index, cycleKey: 'cycle-' + String(index + 1).padStart(4, '0'), startDate: periodStart, dueAt, notStarted: false };
}

function cotisationMoney(value) {
  return Math.max(0, Math.round(Number(value) || 0));
}

function cotisationExpectedMembers(group, actualCount = 0) {
  const configured = Math.floor(Number(group?.expectedMembers));
  if (Number.isInteger(configured) && configured >= 2 && configured <= 50) return configured;
  const current = Math.floor(Number(group?.memberCount || actualCount || 2));
  return Math.max(2, Math.min(50, current || 2));
}

function cotisationMonthlyDueDate(periodStart, dueDay = 30) {
  const start = new Date(String(periodStart) + 'T12:00:00Z');
  const desiredDay = Math.max(1, Math.min(31, Math.floor(Number(dueDay) || start.getUTCDate())));
  let year = start.getUTCFullYear();
  let month = start.getUTCMonth();
  if (desiredDay < start.getUTCDate()) {
    month += 1;
    if (month > 11) { year += 1; month = 0; }
  }
  const lastDay = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  return new Date(Date.UTC(year, month, Math.min(desiredDay, lastDay), 12)).toISOString().slice(0, 10);
}

function cotisationLateFee(group) {
  const value = cotisationMoney(group.lateFeeValue);
  if (!value || group.lateFeeType === 'none') return 0;
  if (group.lateFeeType === 'fixed') return value;
  if (group.lateFeeType === 'percent') {
    return Math.round(cotisationMoney(group.contributionAmount) * Math.min(100, value) / 100);
  }
  return 0;
}

function cotisationPenaltyLabel(group) {
  const fee = cotisationLateFee(group);
  if (!fee) return 'Aucune majoration';
  if (group.lateFeeType === 'fixed') return fee.toLocaleString('fr-FR') + ' FCFA par retard';
  return Math.min(100, cotisationMoney(group.lateFeeValue)) + ' % de la contribution par retard (' + fee.toLocaleString('fr-FR') + ' FCFA)';
}

function cotisationIsLate(group, meta, today = cotisationToday()) {
  const graceEnd = cotisationAddDays(meta.dueAt, cotisationMoney(group.graceDays));
  return today > graceEnd;
}

function cotisationFrequencyLabel(frequency) {
  return ({ daily: 'Chaque jour', weekly: 'Chaque semaine', monthly: 'Chaque mois' })[frequency] || 'Chaque mois';
}

function getCotisationCycleMetaForIndex(group, index) {
  const startDate = String(group.startDate || cotisationToday());
  const frequency = ['daily', 'weekly', 'monthly'].includes(group.frequency) ? group.frequency : 'monthly';
  const periodStart = frequency === 'daily' ? cotisationAddDays(startDate, index)
    : frequency === 'weekly' ? cotisationAddDays(startDate, index * 7)
    : cotisationAddMonths(startDate, index);
  const dueAt = frequency === 'daily' ? cotisationAddDays(periodStart, 1)
    : frequency === 'weekly' ? cotisationAddDays(periodStart, 7)
    : cotisationMonthlyDueDate(periodStart, group.dueDay);
  return {
    cycleIndex: index,
    cycleKey: 'cycle-' + String(index + 1).padStart(4, '0'),
    startDate: periodStart,
    dueAt,
    notStarted: false,
  };
}

async function resolveCurrentCotisationCycleMeta(groupRef, group, today = cotisationToday(), transaction = null) {
  const calendarMeta = getCotisationCycleMeta(group, today);
  if (calendarMeta.notStarted || calendarMeta.cycleIndex <= 0) return calendarMeta;

  // Les cycles sont séquentiels : le dernier cycle créé indique directement
  // où reprendre. L'ancienne version relisait chaque cycle depuis le premier,
  // ce qui faisait N lectures par groupe à mesure que les mois passaient.
  const latestCycleQuery = groupRef.collection('cycles')
    .orderBy('cycleIndex', 'desc')
    .limit(1);
  const latestSnapshot = transaction
    ? await transaction.get(latestCycleQuery)
    : await latestCycleQuery.get();
  const latestDocument = latestSnapshot.docs?.[0];
  if (!latestDocument) return calendarMeta;

  const latestCycle = latestDocument.data() || {};
  const parsedIndex = Number(String(latestCycle.cycleKey || latestDocument.id).replace(/^cycle-/, '')) - 1;
  const latestIndex = Number.isInteger(Number(latestCycle.cycleIndex))
    ? Number(latestCycle.cycleIndex)
    : parsedIndex;
  if (!Number.isInteger(latestIndex) || latestIndex < 0) return calendarMeta;

  const nextIndex = latestCycle.status === 'PAID' ? latestIndex + 1 : latestIndex;
  return getCotisationCycleMetaForIndex(group, Math.min(nextIndex, calendarMeta.cycleIndex));
}

function validateCotisationProviderPayment(providerResponse, payment, transId) {
  const data = providerResponse?.data && typeof providerResponse.data === 'object'
    ? providerResponse.data : providerResponse;
  const providerTransId = data?.transId || data?.trans_id;
  if (providerTransId && String(providerTransId) !== String(transId)) {
    throw new Error('L’identifiant de transaction ne correspond pas au paiement enregistré.');
  }
  const providerAmount = data?.amount;
  if (providerAmount !== undefined && providerAmount !== null && providerAmount !== '') {
    const amount = Number(providerAmount);
    if (!Number.isSafeInteger(amount) || amount !== cotisationMoney(payment.grossAmount)) {
      throw new Error('Le montant confirmé ne correspond pas au montant demandé. Le versement reste bloqué pour vérification.');
    }
  }
  const externalId = data?.externalId || data?.external_id;
  if (externalId && payment.reservationId && String(externalId) !== String(payment.reservationId)) {
    throw new Error('La référence de paiement ne correspond pas à cette réservation de cotisation.');
  }
  const providerUserId = data?.userId || data?.user_id;
  if (providerUserId && String(providerUserId) !== String(payment.userId)) {
    throw new Error('Le compte associé à ce paiement ne correspond pas au membre concerné.');
  }
  return data;
}

async function confirmCotisationPayment(transId) {
  const paymentRef = adminDb.collection('cotisationPayments').doc(String(transId));
  const confirmation = await adminDb.runTransaction(async (transaction) => {
    const paymentSnap = await transaction.get(paymentRef);
    if (!paymentSnap.exists) return { confirmed: false, missing: true };
    const payment = paymentSnap.data();
    if (payment.status === 'CONFIRMED') return { confirmed: true, duplicate: true };
    if (payment.status !== 'PENDING') return { confirmed: false, status: payment.status };
    const groupRef = adminDb.collection('cotisationGroups').doc(payment.groupId);
    const cycleRef = groupRef.collection('cycles').doc(payment.cycleKey);
    const contributionRef = cycleRef.collection('contributions').doc(payment.userId);
    const memberRef = groupRef.collection('members').doc(payment.userId);
    const paymentHistoryRef = cycleRef.collection('payments').doc(String(transId));
    const [groupSnap, cycleSnap, contributionSnap, memberSnap] = await Promise.all([
      transaction.get(groupRef), transaction.get(cycleRef), transaction.get(contributionRef), transaction.get(memberRef),
    ]);
    if (!groupSnap.exists || !memberSnap.exists) throw new Error('Groupe ou membre de cotisation introuvable.');
    const group = groupSnap.data();
    if (payment.reservationId && memberSnap.data()?.pendingPaymentId !== payment.reservationId) {
      throw new Error('Cette confirmation ne correspond plus au versement en attente.');
    }
    const amount = cotisationMoney(payment.amount);
    const penaltyAmount = cotisationMoney(payment.penaltyAmount);
    const previousContribution = contributionSnap.data() || {};
    const nextMemberTotal = cotisationMoney(previousContribution.amount) + amount;
    const nextPenaltyTotal = cotisationMoney(previousContribution.penaltyPaid) + penaltyAmount;
    const nextTotal = cotisationMoney(cycleSnap.data()?.totalCollected) + amount + penaltyAmount;
    const payoutReserveShareXAF = cotisationMoney(payment.payoutReserveXAF);
    const nextPayoutReserveCollectedXAF = cotisationMoney(cycleSnap.data()?.payoutReserveCollectedXAF) + payoutReserveShareXAF;
    const expectedMembers = cotisationExpectedMembers(group);
    const baseTarget = cotisationMoney(cycleSnap.data()?.baseTargetAmount) || cotisationMoney(group.contributionAmount) * expectedMembers;
    const currentTarget = cotisationMoney(cycleSnap.data()?.targetAmount) || baseTarget;
    const targetAmount = currentTarget + penaltyAmount;
    if (cycleSnap.data()?.status && cycleSnap.data().status !== 'OPEN') throw new Error('Cette période de cotisation n’accepte plus de versement.');
    if (nextMemberTotal > cotisationMoney(group.contributionAmount)) throw new Error('Le paiement dépasse la contribution attendue pour ce membre.');
    if (penaltyAmount > 0 && cotisationMoney(previousContribution.penaltyPaid) > 0) throw new Error('La majoration de retard a déjà été réglée pour cette période.');
    transaction.set(contributionRef, {
      userId: payment.userId,
      displayName: payment.displayName || 'Membre',
      amount: nextMemberTotal,
      penaltyPaid: nextPenaltyTotal,
      totalPaid: nextMemberTotal + nextPenaltyTotal,
      installments: Math.max(0, Number(previousContribution.installments) || 0) + 1,
      updatedAt: FieldValue.serverTimestamp(),
    }, { merge: true });
    transaction.set(paymentHistoryRef, {
      transId: String(transId), userId: payment.userId,
      displayName: payment.displayName || 'Membre',
      amount, penaltyAmount, totalContribution: amount + penaltyAmount,
      fee: cotisationMoney(payment.fee), grossAmount: cotisationMoney(payment.grossAmount),
      paymentProviderFee: cotisationMoney(payment.paymentProviderFee),
      pataRevenue: cotisationMoney(payment.pataRevenue),
      payoutReserveXAF: payoutReserveShareXAF,
      status: 'CONFIRMED', createdAt: FieldValue.serverTimestamp(), confirmedAt: FieldValue.serverTimestamp(),
    }, { merge: true });
    transaction.update(memberRef, { pendingPaymentId: null, pendingPaymentAmount: 0, pendingPaymentAt: null, pendingPaymentTransId: null });
    transaction.set(cycleRef, {
      cycleKey: payment.cycleKey, cycleIndex: payment.cycleIndex,
      startDate: payment.cycleStartDate, dueAt: payment.dueAt,
      baseTargetAmount: baseTarget,
      targetAmount, totalCollected: nextTotal,
      payoutReserveCollectedXAF: nextPayoutReserveCollectedXAF,
      status: nextTotal >= targetAmount ? 'READY' : 'OPEN',
      updatedAt: FieldValue.serverTimestamp(),
    }, { merge: true });
    transaction.update(groupRef, { membershipLockedCycle: payment.cycleKey, updatedAt: FieldValue.serverTimestamp() });
    transaction.update(paymentRef, { status: 'CONFIRMED', confirmedAt: FieldValue.serverTimestamp() });
    return { confirmed: true, amount, totalCollected: nextTotal, targetAmount, userId: payment.userId, groupId: payment.groupId, cycleKey: payment.cycleKey };
  });
  if (confirmation.confirmed && !confirmation.duplicate) {
    try {
      const groupRef=adminDb.collection('cotisationGroups').doc(confirmation.groupId), cycleRef=groupRef.collection('cycles').doc(confirmation.cycleKey);
      const [userSnap,groupSnap,cycleSnap,paymentSnap]=await Promise.all([adminDb.collection('users').doc(confirmation.userId).get(),groupRef.get(),cycleRef.get(),paymentRef.get()]);
      const userData=userSnap.exists?userSnap.data():{}, groupData=groupSnap.exists?groupSnap.data():{}, contributionSnap=await cycleRef.collection('contributions').doc(confirmation.userId).get(), contribution=contributionSnap.data()||{}, payment=paymentSnap.data()||{};
      const remainingAmount=Math.max(0,cotisationMoney(groupData.contributionAmount)-cotisationMoney(contribution.amount)), dueAt=cycleSnap.data()?.dueAt||'', dueDate=dueAt?new Date(dueAt+'T23:59:59'):null, daysRemaining=dueDate&&!Number.isNaN(dueDate.getTime())?Math.ceil((dueDate.getTime()-Date.now())/86400000):null;
      const title='Ton versement de cotisation est confirmé', body='Ton versement de '+cotisationMoney(payment.amount).toLocaleString('fr-FR')+' FCFA pour '+(groupData.name||'ton groupe')+' a été confirmé. Il te reste '+remainingAmount.toLocaleString('fr-FR')+' FCFA à contribuer pour cette période.';
      await adminDb.collection('users').doc(confirmation.userId).collection('notifications').doc('cotisation-paid-'+transId).set({title,body,target:'/cotisations',source:'cotisation',groupId:confirmation.groupId,read:false,readAt:null,createdAt:FieldValue.serverTimestamp()},{merge:true});
      if(userData.email&&String(userData.email).includes('@')) await sendPataEmail({to:userData.email,subject:title,html:cotisationContributionPaidEmail({name:userData.displayName,groupName:groupData.name,amount:payment.amount,paidAmount:cotisationMoney(contribution.amount)+cotisationMoney(contribution.penaltyPaid),remainingAmount,contributionAmount:groupData.contributionAmount,dueLabel:dueAt,daysRemaining}),idempotencyKey:'pata-cotisation-paid-'+transId});
    } catch(emailError){console.warn('[COTISATION PAYMENT EMAIL]',transId,emailError.message||emailError);}
  }
  return confirmation;
}

async function releaseCotisationReservation(groupId, userId, reservationId, reason = 'FAILED') {
  if (!groupId || !userId || !reservationId) return;
  const groupRef = adminDb.collection('cotisationGroups').doc(groupId);
  const memberRef = groupRef.collection('members').doc(userId);
  await adminDb.runTransaction(async (transaction) => {
    const memberSnap = await transaction.get(memberRef);
    if (!memberSnap.exists || memberSnap.data()?.pendingPaymentId !== reservationId) return;
    transaction.update(memberRef, {
      pendingPaymentId: null, pendingPaymentAmount: 0, pendingPaymentAt: null,
      pendingPaymentTransId: null, lastPaymentFailure: reason,
    });
  });
}

async function releaseCotisationPayment(transId, reason = 'FAILED') {
  const paymentRef = adminDb.collection('cotisationPayments').doc(String(transId));
  await adminDb.runTransaction(async (transaction) => {
    const paymentSnap = await transaction.get(paymentRef);
    if (!paymentSnap.exists || paymentSnap.data()?.status !== 'PENDING') return;
    const payment = paymentSnap.data();
    const memberRef = adminDb.collection('cotisationGroups').doc(payment.groupId).collection('members').doc(payment.userId);
    const memberSnap = await transaction.get(memberRef);
    if (memberSnap.exists && memberSnap.data()?.pendingPaymentId === payment.reservationId) {
      transaction.update(memberRef, {
        pendingPaymentId: null, pendingPaymentAmount: 0, pendingPaymentAt: null,
        pendingPaymentTransId: null, lastPaymentFailure: reason,
      });
    }
    transaction.update(paymentRef, { status: 'FAILED', failureReason: String(reason).slice(0, 200), failedAt: FieldValue.serverTimestamp() });
  });
}

async function cotisationSendWithdrawalEmail(data, status) {
  if (!data || !data.email) return;
  const details = {
    received: ['Demande de retrait reçue par Pata', 'Ta demande a bien été reçue.', 'Nous avons reçu ta demande de retrait de ' + cotisationMoney(data.amount).toLocaleString('fr-FR') + ' FCFA concernant ' + (data.goalName || 'ta cotisation') + '. Elle sera vérifiée par l’administration avant l’envoi.'],
    approved: ['Ta demande de retrait Pata a été approuvée', 'Ta demande a été approuvée.', data.payoutMode === 'MANUAL' ? 'L’administration a approuvé ta demande de retrait de ' + cotisationMoney(data.amount).toLocaleString('fr-FR') + ' FCFA concernant ' + (data.goalName || 'ton épargne') + '. L’équipe Pata effectue maintenant le transfert manuellement. Nous te confirmerons dès que l’envoi sera terminé.' : 'L’administration a approuvé ta demande de retrait de ' + cotisationMoney(data.amount).toLocaleString('fr-FR') + ' FCFA concernant ' + (data.goalName || 'ton épargne') + '. Le décaissement a été transmis pour traitement. Nous te confirmerons dès que le transfert sera terminé.'],
    paid: ['Ton retrait Pata a été envoyé', 'Ton retrait a été envoyé.', 'Le retrait de ' + cotisationMoney(data.amount).toLocaleString('fr-FR') + ' FCFA concernant ' + (data.goalName || 'ta cotisation') + ' a été confirmé.'],
    rejected: ['Mise à jour de ta demande de retrait Pata', 'Ta demande de retrait n’a pas été approuvée.', 'La demande concernant ' + (data.goalName || 'ton épargne') + ' a été refusée après vérification. Tu peux consulter le statut dans ton espace Pata ou contacter l’assistance.'],
    failed: ['Ton retrait Pata n’a pas abouti', 'Le prestataire n’a pas pu effectuer le retrait.', 'Le retrait de ' + cotisationMoney(data.amount).toLocaleString('fr-FR') + ' FCFA concernant ' + (data.goalName || 'ta cotisation') + ' n’a pas été confirmé. Consulte ton espace Pata avant toute nouvelle demande.'],
  }[status];
  if (!details) return;
  await sendPataEmail({
    to: data.email, subject: details[0],
    html: customAdminEmail({
      name: data.displayName || 'Utilisateur', headline: details[1], body: details[2],
      ctaUrl: data.withdrawalType === 'cotisation' ? '/cotisations' : data.withdrawalType === 'referral' ? '/settings' : '/goals',
      ctaLabel: 'Consulter ma demande',
    }),
    idempotencyKey: 'pata-withdrawal-' + (data.requestId || data.id || 'request') + '-' + status,
  }).catch((error) => console.warn('[PATA WITHDRAWAL EMAIL]', error.message || error));
}

async function restoreCotisationCycle(data, status) {
  if (!data || data.withdrawalType !== 'cotisation' || !data.groupId || !data.cycleKey) return;
  const cycleRef = adminDb.collection('cotisationGroups').doc(data.groupId).collection('cycles').doc(data.cycleKey);
  const cycleSnap = await cycleRef.get().catch(() => null);
  if (!cycleSnap || !cycleSnap.exists) return;
  const cycle = cycleSnap.data();
  const stillFunded = cotisationMoney(cycle.totalCollected) >= cotisationMoney(cycle.targetAmount);
  await cycleRef.set({
    status: status === 'PAID' ? 'PAID' : (status === 'PROCESSING' ? 'PROCESSING' : (stillFunded ? 'READY' : 'OPEN')),
    withdrawalRequestId: ['PAID', 'PROCESSING'].includes(status) ? (data.requestId || null) : null,
    paidAt: status === 'PAID' ? FieldValue.serverTimestamp() : null,
    updatedAt: FieldValue.serverTimestamp(),
  }, { merge: true });
}



function cotisationAvatarURL(value) {
  const candidate = String(value || '').trim().slice(0, 2048);
  if (!candidate) return '';
  try {
    const url = new URL(candidate);
    if (url.protocol !== 'https:') return '';
    if (url.hostname === 'res.cloudinary.com' && url.pathname.includes('/image/upload/')) return candidate;
    if (url.hostname === 'raw.githubusercontent.com'
      && url.pathname.startsWith('/exaucenapopolo/Social-Boost-Horizon-/refs/heads/main/assets/Photo/')) return candidate;
    return '';
  } catch {
    return '';
  }
}

async function hydrateCotisationMemberProfiles(memberDocuments) {
  const members = memberDocuments.map((document) => ({ uid: document.id, ...document.data() }));
  // Les informations de profil sont copiées dans le document membre lors de
  // l'adhésion/synchronisation. Ne relis pas tous les profils simplement parce
  // qu'une photo est absente : le nom déjà enregistré suffit à afficher le groupe.
  const missingProfiles = members.filter((member) =>
    member.active !== false
    && !String(member.displayName || '').trim()
  );
  const profileSnapshots = await Promise.all(missingProfiles.map((member) =>
    adminDb.collection('users').doc(member.uid).get().catch(() => null)
  ));
  const profiles = new Map(missingProfiles.map((member, index) => [
    member.uid,
    profileSnapshots[index]?.exists ? profileSnapshots[index].data() || {} : {},
  ]));
  return members.map((member) => {
    const profile = profiles.get(member.uid) || {};
    const storedPhoto = cotisationAvatarURL(member.photoURL);
    const profilePhoto = cotisationAvatarURL(profile.photoURL);
    return {
      ...member,
      displayName: String(member.displayName || profile.displayName || 'Membre').slice(0, 100),
      photoURL: storedPhoto || profilePhoto,
    };
  }).filter((member) => member.active !== false);
}

async function handleCotisationProfileSync(request) {
  try {
    const { uid } = await authenticate(request);
    const userRef = adminDb.collection('users').doc(uid);
    const [userSnap, membershipsSnap] = await Promise.all([
      userRef.get(),
      userRef.collection('cotisationMemberships').limit(100).get(),
    ]);
    if (!userSnap.exists) return errorResponse('Profil utilisateur introuvable.', 404);
    const user = userSnap.data() || {};
    const displayName = String(user.displayName || 'Membre').trim().slice(0, 100);
    const photoURL = cotisationAvatarURL(user.photoURL);
    const batch = adminDb.batch();
    let synced = 0;
    membershipsSnap.docs.forEach((membership) => {
      const groupId = String(membership.data()?.groupId || membership.id).trim();
      if (!groupId || groupId.includes('/')) return;
      const memberRef = adminDb.collection('cotisationGroups').doc(groupId).collection('members').doc(uid);
      batch.set(memberRef, {
        displayName, photoURL,
        profileSyncedAt: FieldValue.serverTimestamp(),
      }, { merge: true });
      synced += 1;
    });
    if (synced) await batch.commit();
    return NextResponse.json({ success: true, syncedGroups: synced });
  } catch (error) {
    return errorResponse(error.message || 'Impossible de synchroniser ton profil avec les cotisations.', 400);
  }
}

async function handleCotisationsList(request) {
  try {
    const { uid } = await authenticate(request);
    const url = new URL(request.url);
    const detailsGroupId = String(url.searchParams.get('groupId') || '').trim().slice(0, 150);
    let memberships = [];
    const membershipsRef = adminDb.collection('users').doc(uid).collection('cotisationMemberships');
    if (detailsGroupId) {
      if (detailsGroupId.includes('/')) return errorResponse('Groupe invalide.', 400);
      const membershipSnap = await membershipsRef.doc(detailsGroupId).get();
      if (!membershipSnap.exists) return errorResponse('Tu ne fais pas partie de ce groupe.', 403);
      memberships = [{ id: membershipSnap.id, ...membershipSnap.data() }];
    } else {
      const membershipsSnap = await membershipsRef.limit(100).get();
      memberships = membershipsSnap.docs.map((doc) => ({ id: doc.id, ...doc.data() }));
    }

    const groups = await Promise.all(memberships.map(async (membership) => {
      const groupRef = adminDb.collection('cotisationGroups').doc(membership.groupId || membership.id);
      const groupSnap = await groupRef.get();
      if (!groupSnap.exists) return null;
      const group = groupSnap.data();

      // La liste initiale ne charge que les données nécessaires aux cartes.
      // Les membres, contributions et tours historiques sont lus à l'ouverture.
      if (!detailsGroupId) {
        const meta = await resolveCurrentCotisationCycleMeta(groupRef, group);
        const cycleRef = groupRef.collection('cycles').doc(meta.cycleKey);
        const [cycleSnap, myContributionSnap, myMemberSnap] = await Promise.all([
          cycleRef.get(),
          cycleRef.collection('contributions').doc(uid).get(),
          groupRef.collection('members').doc(uid).get(),
        ]);
        const cycle = cycleSnap.data() || {};
        const myContribution = myContributionSnap.data() || {};
        const myMember = myMemberSnap.data() || {};
        const memberCount = Math.max(0, Math.floor(Number(group.memberCount) || 0));
        const expectedMembers = cotisationExpectedMembers(group, memberCount);
        const contributionAmount = cotisationMoney(group.contributionAmount);
        const baseTarget = cotisationMoney(cycle.baseTargetAmount) || contributionAmount * expectedMembers;
        const totalCollected = cotisationMoney(cycle.totalCollected);
        const targetAmount = cotisationMoney(cycle.targetAmount) || baseTarget;
        const myPaid = cotisationMoney(myContribution.amount);
        const myPenaltyPaid = cotisationMoney(myContribution.penaltyPaid);
        const cycleStatus = !group.startedAt ? 'NOT_STARTED'
          : cycle.status || (totalCollected >= targetAmount && targetAmount > 0 ? 'READY' : 'OPEN');
        const lateFeeDue = group.startedAt && cotisationIsLate(group, meta)
          && myPaid < contributionAmount && !myPenaltyPaid ? cotisationLateFee(group) : 0;

        let turnMember = null;
        let nextTurnMember = null;
        if (group.startedAt && memberCount > 0) {
          const currentPosition = (meta.cycleIndex % memberCount) + 1;
          const nextPosition = ((meta.cycleIndex + 1) % memberCount) + 1;
          const positions = [...new Set([currentPosition, nextPosition])];
          const turnMembersSnapshot = await groupRef.collection('members')
            .where('turnOrder', 'in', positions)
            .get();
          const byPosition = new Map(turnMembersSnapshot.docs.map((document) => {
            const member = { uid: document.id, ...document.data() };
            return [Number(member.turnOrder), member];
          }));
          turnMember = byPosition.get(currentPosition) || null;
          nextTurnMember = byPosition.get(nextPosition) || null;
        }

        let myMemberPendingPayment = null;
        if (myMember.pendingPaymentTransId) {
          const pendingSnap = await adminDb.collection('cotisationPayments').doc(myMember.pendingPaymentTransId).get();
          if (pendingSnap.exists && pendingSnap.data()?.status === 'PENDING') {
            const payment = pendingSnap.data();
            myMemberPendingPayment = {
              transId: payment.transId, checkoutUrl: payment.checkoutUrl, ussdCode: payment.ussdCode || null,
              method: payment.method || 'fapshi', paymentCountryCode: payment.paymentCountryCode || 'CM',
              amount: cotisationMoney(payment.amount), penaltyAmount: cotisationMoney(payment.penaltyAmount),
              fee: cotisationMoney(payment.fee), grossAmount: cotisationMoney(payment.grossAmount),
            };
          }
        }

        const orderDefined = Boolean(group.orderConfirmedAt) && memberCount >= 2;
        return {
          id: groupRef.id, name: group.name, description: String(group.description || ''),
          imageURL: typeof group.imageURL === 'string' ? group.imageURL : '',
          ownerId: group.ownerId, isOwner: group.ownerId === uid,
          createdAt: serializeAdminValue(group.createdAt || null),
          isPinned: membership.pinned === true,
          contributionAmount, frequency: group.frequency, startDate: group.startDate,
          status: group.status || 'active', dueDay: group.dueDay || null,
          expectedMembers, graceDays: cotisationMoney(group.graceDays),
          lateFeeType: group.lateFeeType || 'none', lateFeeValue: cotisationMoney(group.lateFeeValue),
          lateFeeLabel: cotisationPenaltyLabel(group),
          startedAt: Boolean(group.startedAt),
          responsibilityAccepted: group.responsibilityAcceptedBy === uid,
          inviteToken: group.ownerId === uid ? group.inviteToken : null,
          // Les membres seront chargés à la demande, à l'ouverture de cette carte.
          members: [], memberCount, maxMembers: expectedMembers,
          orderDefined,
          canStart: group.ownerId === uid && !group.startedAt && orderDefined
            && !meta.notStarted && memberCount >= 2 && memberCount === expectedMembers,
          currentCycle: {
            ...meta, targetAmount, baseTarget, totalCollected,
            myPayoutDestination: myMember.payoutDestination || null,
            remainingTotal: Math.max(0, targetAmount - totalCollected),
            status: cycleStatus, pendingPayment: myMemberPendingPayment,
            beneficiaryUid: turnMember?.uid || null,
            beneficiaryName: turnMember?.displayName || 'Membre',
            beneficiaryPhotoURL: cotisationAvatarURL(turnMember?.photoURL || ''),
            beneficiaryPosition: turnMember?.turnOrder || null,
            nextBeneficiaryUid: nextTurnMember?.uid || null,
            nextBeneficiaryName: nextTurnMember?.displayName || 'Membre',
            nextBeneficiaryPhotoURL: cotisationAvatarURL(nextTurnMember?.photoURL || ''),
            nextBeneficiaryPosition: nextTurnMember?.turnOrder || null,
            receivedTurns: [],
            isMyTurn: turnMember?.uid === uid,
            myPaid: myPaid + myPenaltyPaid,
            myPrincipalPaid: myPaid, myPenaltyPaid,
            myRemaining: Math.max(0, contributionAmount - myPaid),
            lateFeeDue,
            myTotalToPay: Math.max(0, contributionAmount - myPaid) + lateFeeDue,
            canWithdraw: Boolean(group.startedAt) && turnMember?.uid === uid
              && targetAmount > 0 && totalCollected >= targetAmount
              && ['READY', 'OPEN'].includes(cycleStatus),
          },
        };
      }

      const membersSnap = await groupRef.collection('members').orderBy('joinedAt', 'asc').limit(50).get();
      const members = await hydrateCotisationMemberProfiles(membersSnap.docs);
      const hasAssignedOrder = Boolean(group.orderConfirmedAt) && members.length > 0 && members.every((member) => Number.isInteger(Number(member.turnOrder)) && Number(member.turnOrder) >= 1);
      members.sort((a, b) => hasAssignedOrder || group.startedAt
        ? Number(a.turnOrder) - Number(b.turnOrder)
        : String(a.displayName || '').localeCompare(String(b.displayName || ''), 'fr'));
      const meta = await resolveCurrentCotisationCycleMeta(groupRef, group);
      const cycleRef = groupRef.collection('cycles').doc(meta.cycleKey);
      const [cycleSnap, contributionsSnap, paidCyclesSnap] = await Promise.all([
        cycleRef.get(),
        cycleRef.collection('contributions').limit(50).get(),
        group.startedAt
          ? groupRef.collection('cycles').where('status', '==', 'PAID').orderBy('cycleIndex', 'desc').limit(50).get()
          : Promise.resolve({ docs: [] }),
      ]);
      const contributions = new Map(contributionsSnap.docs.map((doc) => [doc.id, doc.data()]));
      const ownerCanViewMemberPayments = group.ownerId === uid;
      const paymentCounts = new Map(contributionsSnap.docs.map((document) => [
        document.id,
        Math.max(0, Number(document.data()?.installments) || 0),
      ]));

      // Compatibilité des anciens cycles : calcule une seule fois les compteurs
      // manquants avec des agrégations, puis les conserve sur les contributions.
      // Les prochaines consultations ne reliront plus l'historique des paiements.
      const legacyMembers = ownerCanViewMemberPayments
        ? members.filter((member) => contributions.has(member.uid)
          && !Object.prototype.hasOwnProperty.call(contributions.get(member.uid) || {}, 'installments'))
        : [];
      if (legacyMembers.length) {
        const legacyCounts = await Promise.all(legacyMembers.map(async (member) => {
          const countSnapshot = await cycleRef.collection('payments')
            .where('userId', '==', member.uid)
            .aggregate({ count: AggregateField.count() })
            .get();
          return { uid: member.uid, count: Math.max(0, Number(countSnapshot.data()?.count) || 0) };
        }));
        const migrationBatch = adminDb.batch();
        legacyCounts.forEach(({ uid: memberUid, count }) => {
          paymentCounts.set(memberUid, count);
          migrationBatch.set(cycleRef.collection('contributions').doc(memberUid), { installments: count }, { merge: true });
        });
        await migrationBatch.commit();
      }
      const turnMember = group.startedAt && members.length ? members[meta.cycleIndex % members.length] : null;
      const nextTurnMember = group.startedAt && members.length > 1 ? members[(meta.cycleIndex + 1) % members.length] : null;
      const receivedTurns = paidCyclesSnap.docs
        .map((document) => ({ id: document.id, ...document.data() }))
        .filter((cycle) => cycle.status === 'PAID')
        .map((cycle) => {
          const cycleIndex = Number.isInteger(Number(cycle.cycleIndex)) ? Number(cycle.cycleIndex) : Number(String(cycle.cycleKey || cycle.id).replace(/^cycle-/, '')) - 1;
          const beneficiary = Number.isInteger(cycleIndex) && members.length ? members[cycleIndex % members.length] : null;
          if (!beneficiary) return null;
          return {
            id: cycle.id,
            cycleIndex,
            beneficiaryUid: beneficiary.uid,
            beneficiaryName: beneficiary.displayName || 'Membre',
            beneficiaryPhotoURL: beneficiary.photoURL || '',
            beneficiaryPosition: beneficiary.turnOrder || null,
            paidAt: serializeAdminValue(cycle.paidAt || null),
          };
        })
        .filter(Boolean)
        .sort((a, b) => a.cycleIndex - b.cycleIndex);
      const receivedTurnCounts = new Map();
      receivedTurns.forEach((turn) => receivedTurnCounts.set(turn.beneficiaryUid, (receivedTurnCounts.get(turn.beneficiaryUid) || 0) + 1));
      const contributionAmount = cotisationMoney(group.contributionAmount);
      const expectedMembers = cotisationExpectedMembers(group, members.length);
      const baseTarget = cotisationMoney(cycleSnap.data()?.baseTargetAmount) || contributionAmount * expectedMembers;
      const totalCollected = cotisationMoney(cycleSnap.data()?.totalCollected);
      const targetAmount = cotisationMoney(cycleSnap.data()?.targetAmount) || baseTarget;
      const memberRows = members.map((member) => {
        const data = contributions.get(member.uid) || {};
        const principalPaid = cotisationMoney(data.amount);
        const penaltyPaid = cotisationMoney(data.penaltyPaid);
        // Les membres ordinaires voient le rôle, la position et les tours reçus.
        // Les montants et échéances de versement restent réservés au chef du groupe.
        return {
          uid: member.uid,
          displayName: member.displayName || 'Membre',
          photoURL: cotisationAvatarURL(member.photoURL),
          isOwner: member.isOwner === true,
          roleLabel: member.isOwner === true ? 'Chef de la cotisation' : String(member.roleLabel || 'Membre').trim().slice(0, 36) || 'Membre',
          hasReceivedTurn: (receivedTurnCounts.get(member.uid) || 0) > 0,
          receivedTurnCount: receivedTurnCounts.get(member.uid) || 0,
          turnOrder: group.orderConfirmedAt && member.turnOrder != null ? cotisationMoney(member.turnOrder) : null,
          whatsappPhone: member.uid === uid || group.ownerId === uid ? String(member.whatsappPhone || '') : undefined,
          ...(ownerCanViewMemberPayments ? {
            paid: principalPaid + penaltyPaid,
            principalPaid,
            penaltyPaid,
            remaining: Math.max(0, contributionAmount - principalPaid),
            installments: paymentCounts.get(member.uid) || 0,
          } : {}),
        };
      });
      const myContribution = contributions.get(uid) || {};
      const myPaid = cotisationMoney(myContribution.amount);
      const myPenaltyPaid = cotisationMoney(myContribution.penaltyPaid);
      const cycleStatus = !group.startedAt ? 'NOT_STARTED' : cycleSnap.data()?.status || (totalCollected >= targetAmount && targetAmount > 0 ? 'READY' : 'OPEN');
      const lateFeeDue = group.startedAt && cotisationIsLate(group, meta) && myPaid < contributionAmount && !myPenaltyPaid
        ? cotisationLateFee(group) : 0;
      const myMember = members.find((member) => member.uid === uid);
      let myMemberPendingPayment = null;
      if (myMember?.pendingPaymentTransId) {
        const pendingSnap = await adminDb.collection('cotisationPayments').doc(myMember.pendingPaymentTransId).get();
        if (pendingSnap.exists && pendingSnap.data()?.status === 'PENDING') {
          const payment = pendingSnap.data();
          myMemberPendingPayment = {
            transId: payment.transId, checkoutUrl: payment.checkoutUrl,
            amount: cotisationMoney(payment.amount), penaltyAmount: cotisationMoney(payment.penaltyAmount),
            fee: cotisationMoney(payment.fee), grossAmount: cotisationMoney(payment.grossAmount),
          };
        }
      }
      return {
        id: groupRef.id, name: group.name, description: String(group.description || ''), imageURL: typeof group.imageURL === 'string' ? group.imageURL : '', ownerId: group.ownerId, isOwner: group.ownerId === uid, createdAt: serializeAdminValue(group.createdAt || null), isPinned: membership.pinned === true,
        contributionAmount, frequency: group.frequency, startDate: group.startDate, status: group.status || 'active',
        dueDay: group.dueDay || null, expectedMembers, graceDays: cotisationMoney(group.graceDays),
        lateFeeType: group.lateFeeType || 'none', lateFeeValue: cotisationMoney(group.lateFeeValue),
        lateFeeLabel: cotisationPenaltyLabel(group), startedAt: Boolean(group.startedAt), responsibilityAccepted: group.responsibilityAcceptedBy === uid,
        inviteToken: group.ownerId === uid ? group.inviteToken : null,
        members: memberRows, memberCount: members.length, maxMembers: expectedMembers,
        orderDefined: hasAssignedOrder,
        canStart: group.ownerId === uid && !group.startedAt && Boolean(group.orderConfirmedAt) && !meta.notStarted && members.length >= 2 && members.length === expectedMembers
          && members.every((member) => Number.isInteger(Number(member.turnOrder)) && Number(member.turnOrder) >= 1)
          && new Set(members.map((member) => Number(member.turnOrder))).size === members.length
          && members.map((member) => Number(member.turnOrder)).sort((a, b) => a - b).every((position, index) => position === index + 1),
        currentCycle: {
          ...meta, targetAmount, baseTarget, totalCollected, remainingTotal: Math.max(0, targetAmount - totalCollected),
          status: cycleStatus, pendingPayment: myMemberPendingPayment, beneficiaryUid: turnMember?.uid || null,
          beneficiaryName: turnMember?.displayName || 'Membre', beneficiaryPhotoURL: turnMember?.photoURL || '', beneficiaryPosition: turnMember?.turnOrder || null,
          nextBeneficiaryUid: nextTurnMember?.uid || null, nextBeneficiaryName: nextTurnMember?.displayName || 'Membre',
          nextBeneficiaryPhotoURL: nextTurnMember?.photoURL || '', nextBeneficiaryPosition: nextTurnMember?.turnOrder || null,
          receivedTurns,
          isMyTurn: turnMember?.uid === uid,
          myPaid: myPaid + myPenaltyPaid,
          myPrincipalPaid: myPaid, myPenaltyPaid,
          myRemaining: Math.max(0, contributionAmount - myPaid),
          lateFeeDue,
          myTotalToPay: Math.max(0, contributionAmount - myPaid) + lateFeeDue,
          canWithdraw: Boolean(group.startedAt) && turnMember?.uid === uid && targetAmount > 0 && totalCollected >= targetAmount && ['READY', 'OPEN'].includes(cycleStatus),
        },
      };
    }));
    return NextResponse.json({ success: true, groups: groups.filter(Boolean) });
  } catch (error) { return errorResponse(error.message || 'Impossible de charger les cotisations.', 500); }
}

async function handleCotisationCreate(request) {
  try {
    const { uid } = await authenticate(request);
    const body = await request.json();
    const name = String(body.name || '').trim().slice(0, 90);
    if (body.responsibilityAccepted !== true) return errorResponse('Tu dois lire et accepter les responsabilités du chef de groupe avant de créer une cotisation.', 400);
    const amount = Math.round(Number(body.contributionAmount));
    const expectedMembers = Math.floor(Number(body.expectedMembers));
    const frequency = ['daily', 'weekly', 'monthly'].includes(body.frequency) ? body.frequency : '';
    const startDate = String(body.startDate || cotisationToday());
    const dueDay = frequency === 'monthly' ? Math.floor(Number(body.dueDay || 0)) : null;
    const graceDays = Math.floor(Number(body.graceDays ?? 0));
    const lateFeeType = ['none', 'fixed', 'percent'].includes(body.lateFeeType) ? body.lateFeeType : 'none';
    const lateFeeValue = lateFeeType === 'none' ? 0 : Math.round(Number(body.lateFeeValue));
    if (!name) return errorResponse('Donne un nom au groupe.', 400);
    if (!Number.isSafeInteger(amount) || amount < 100 || amount > 250000 || amount % 100 !== 0) return errorResponse('La cotisation par membre doit être comprise entre 100 et 250 000 FCFA, par multiples de 100.', 400);
    if (!Number.isSafeInteger(expectedMembers) || expectedMembers < 2 || expectedMembers > 50) return errorResponse('Choisis un nombre de participants compris entre 2 et 50.', 400);
    if (!frequency) return errorResponse('Choisis une fréquence de cotisation.', 400);
    if (frequency === 'monthly' && (!Number.isInteger(dueDay) || dueDay < 1 || dueDay > 31)) return errorResponse('Choisis un jour d’échéance compris entre 1 et 31.', 400);
    if (!Number.isInteger(graceDays) || graceDays < 0 || graceDays > 30) return errorResponse('Le délai de grâce doit être compris entre 0 et 30 jours.', 400);
    if (lateFeeType !== 'none' && (!Number.isSafeInteger(lateFeeValue) || lateFeeValue <= 0 || (lateFeeType === 'percent' && lateFeeValue > 100) || (lateFeeType === 'fixed' && lateFeeValue > 250000))) return errorResponse('Vérifie la valeur de la majoration de retard.', 400);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(startDate) || startDate < cotisationToday()) return errorResponse('Choisis une date de début à partir d’aujourd’hui.', 400);
    const lateFee = lateFeeType === 'fixed' ? lateFeeValue : lateFeeType === 'percent' ? Math.round(amount * lateFeeValue / 100) : 0;
    const maximumPayout = (amount + lateFee) * expectedMembers;
    if (maximumPayout > 500000) return errorResponse('Le total maximal possible de ce tour dépasse la limite autorisée de 500 000 FCFA. Réduis le montant, le nombre de participants ou la majoration.', 400);

    const userRef = adminDb.collection('users').doc(uid);
    const clientCreationId = String(body.clientCreationId || '').trim().slice(0, 80);
    if (body.clientCreationId && !/^[a-zA-Z0-9_-]{12,80}$/.test(clientCreationId)) {
      return errorResponse('Identifiant de création du groupe invalide.', 400);
    }
    const suppliedInviteToken = String(body.inviteToken || '').trim().toLowerCase();
    if (suppliedInviteToken && !/^[a-f0-9]{48}$/.test(suppliedInviteToken)) {
      return errorResponse('Identifiant du lien d’invitation invalide.', 400);
    }
    const groupRef = clientCreationId
      ? adminDb.collection('cotisationGroups').doc('pata_' + uid + '_' + clientCreationId)
      : adminDb.collection('cotisationGroups').doc();
    const inviteToken = suppliedInviteToken || randomBytes(24).toString('hex');
    const memberRef = groupRef.collection('members').doc(uid);
    const membershipRef = userRef.collection('cotisationMemberships').doc(groupRef.id);
    const owner = await adminDb.runTransaction(async (transaction) => {
      const [userSnap, existingGroupSnap] = await Promise.all([
        transaction.get(userRef),
        transaction.get(groupRef),
      ]);
      if (!userSnap.exists) throw new Error('Profil utilisateur introuvable.');
      if (existingGroupSnap.exists) {
        const existing = existingGroupSnap.data() || {};
        if (!clientCreationId || existing.ownerId !== uid || existing.clientCreationId !== clientCreationId) {
          throw new Error('Un groupe portant déjà cet identifiant existe. Actualise tes cotisations avant de recommencer.');
        }
        return {
          name: String(userSnap.data()?.displayName || 'Organisateur'),
          email: String(userSnap.data()?.email || ''),
          inviteToken: String(existing.inviteToken || ''),
          alreadyCreated: true,
        };
      }
      const userData = userSnap.data();
      const member = {
        uid,
        displayName: String(userData.displayName || 'Organisateur').slice(0, 100),
        photoURL: cotisationAvatarURL(userData.photoURL),
        email: String(userData.email || '').slice(0, 180),
        isOwner: true, roleLabel: 'Chef de la cotisation', turnOrder: null, joinedAt: FieldValue.serverTimestamp(), active: true,
      };
      transaction.create(groupRef, {
        name, description: String(body.description || '').trim().slice(0, 500), contributionAmount: amount, frequency, startDate, dueDay,
        expectedMembers, maxMembers: expectedMembers, memberCount: 1,
        graceDays, lateFeeType, lateFeeValue,
        ownerId: uid, inviteToken,
        ...(clientCreationId ? { clientCreationId } : {}),
        status: 'active', startedAt: null,
        orderConfirmedAt: null, orderConfirmedBy: null,
        responsibilityAcceptedAt: FieldValue.serverTimestamp(), responsibilityAcceptedBy: uid,
        membershipLockedCycle: null,
        createdAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp(),
      });
      transaction.create(memberRef, member);
      transaction.create(membershipRef, { groupId: groupRef.id, name, joinedAt: FieldValue.serverTimestamp() });
      return {
        name: String(userData.displayName || 'Organisateur'),
        email: String(userData.email || ''),
        inviteToken,
        alreadyCreated: false,
      };
    });
    const finalInviteToken = owner.inviteToken || inviteToken;
    const appUrl = getPataAppUrl(request);
    const inviteUrl = appUrl + '/invitation/cotisation/' + finalInviteToken;
    const dueLabel = frequency === 'monthly' ? 'Le ' + dueDay + ' de chaque mois' : frequency === 'weekly' ? 'Tous les 7 jours à partir du ' + startDate : 'Chaque jour à partir du ' + startDate;
    const penaltyLabel = cotisationPenaltyLabel({ contributionAmount: amount, lateFeeType, lateFeeValue });
    let emailSent = false;
    if (!owner.alreadyCreated && owner.email && owner.email.includes('@')) {
      try {
        await sendPataEmail({
          to: owner.email,
          subject: 'Ton groupe de cotisation « ' + name + ' » est créé',
          html: cotisationCreatedEmail({
            name: owner.name, groupName: name, contributionAmount: amount,
            frequency: cotisationFrequencyLabel(frequency), expectedMembers, dueLabel,
            graceDays, penaltyLabel, inviteUrl,
          }),
          idempotencyKey: 'pata-cotisation-created-' + groupRef.id,
        });
        emailSent = true;
      } catch (emailError) {
        console.error('[COTISATION CREATED EMAIL]', emailError.message || emailError);
      }
    }
    return NextResponse.json({
      success: true,
      groupId: groupRef.id,
      inviteUrl,
      emailSent,
      alreadyCreated: owner.alreadyCreated === true,
      message: owner.alreadyCreated
        ? 'Ce groupe était déjà créé. Tu peux continuer à utiliser le même lien d’invitation.'
        : emailSent
          ? 'Groupe créé et e-mail de confirmation envoyé.'
          : 'Groupe créé. Le courriel de confirmation n’a pas pu être envoyé ; vérifie l’adresse e-mail du compte et la configuration Resend.',
    });
  } catch (error) { return errorResponse(error.message || 'Impossible de créer le groupe.', 400); }
}


async function handleCotisationUpdate(request) {
  try {
    const { uid } = await authenticate(request);
    const body = await request.json();
    const groupId = String(body.groupId || '').trim().slice(0, 150);
    const name = String(body.name || '').trim().slice(0, 90);
    const description = String(body.description || '').trim().slice(0, 500);
    const amount = Math.round(Number(body.contributionAmount));
    const expectedMembers = Math.floor(Number(body.expectedMembers));
    const frequency = ['daily', 'weekly', 'monthly'].includes(body.frequency) ? body.frequency : '';
    const startDate = String(body.startDate || cotisationToday());
    const dueDay = frequency === 'monthly' ? Math.floor(Number(body.dueDay || 0)) : null;
    const graceDays = Math.floor(Number(body.graceDays ?? 0));
    const lateFeeType = ['none', 'fixed', 'percent'].includes(body.lateFeeType) ? body.lateFeeType : 'none';
    const lateFeeValue = lateFeeType === 'none' ? 0 : Math.round(Number(body.lateFeeValue));
    if (!groupId || groupId.includes('/') || !name) return errorResponse('Vérifie le nom du groupe.', 400);
    if (!Number.isSafeInteger(amount) || amount < 100 || amount > 250000 || amount % 100 !== 0) return errorResponse('La contribution doit être comprise entre 100 et 250 000 FCFA, par multiples de 100.', 400);
    if (!Number.isSafeInteger(expectedMembers) || expectedMembers < 2 || expectedMembers > 50) return errorResponse('Le nombre de participants doit être compris entre 2 et 50.', 400);
    if (!frequency || (frequency === 'monthly' && (!Number.isInteger(dueDay) || dueDay < 1 || dueDay > 31))) return errorResponse('Vérifie la fréquence et le jour limite de paiement.', 400);
    if (!Number.isInteger(graceDays) || graceDays < 0 || graceDays > 30) return errorResponse('Le délai de grâce doit être compris entre 0 et 30 jours.', 400);
    if (lateFeeType !== 'none' && (!Number.isSafeInteger(lateFeeValue) || lateFeeValue <= 0 || (lateFeeType === 'percent' && lateFeeValue > 100) || (lateFeeType === 'fixed' && lateFeeValue > 250000))) return errorResponse('Vérifie la majoration de retard.', 400);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(startDate) || startDate < cotisationToday()) return errorResponse('La date de début doit être aujourd’hui ou ultérieure.', 400);
    const lateAmount = lateFeeType === 'fixed' ? lateFeeValue : lateFeeType === 'percent' ? Math.round(amount * lateFeeValue / 100) : 0;
    if ((amount + lateAmount) * expectedMembers > 500000) return errorResponse('Le montant total maximal du tour dépasse la limite autorisée de 500 000 FCFA.', 400);
    const groupRef = adminDb.collection('cotisationGroups').doc(groupId);
    await adminDb.runTransaction(async (transaction) => {
      const groupSnap = await transaction.get(groupRef);
      if (!groupSnap.exists) throw new Error('Groupe introuvable.');
      const group = groupSnap.data();
      if (group.ownerId !== uid) throw new Error('Seul le chef du groupe peut modifier ses paramètres.');
      if (group.startedAt || group.membershipLockedCycle) throw new Error('Les paramètres sont verrouillés depuis le lancement de la cotisation.');
      const membersSnap = await transaction.get(groupRef.collection('members').where('active', '==', true));
      if (expectedMembers < membersSnap.size) throw new Error('Le nombre de participants ne peut pas être inférieur au nombre de personnes déjà inscrites.');
      const resetOrder = expectedMembers !== cotisationExpectedMembers(group, group.memberCount);
      if (resetOrder) membersSnap.docs.forEach((doc) => transaction.update(doc.ref, { turnOrder: null, orderUpdatedAt: null }));
      transaction.update(groupRef, {
        name, description, contributionAmount: amount, expectedMembers, maxMembers: expectedMembers,
        frequency, startDate, dueDay, graceDays, lateFeeType, lateFeeValue,
        ...(resetOrder ? { orderConfirmedAt: null, orderConfirmedBy: null } : {}),
        ...(body.responsibilityAccepted === true ? { responsibilityAcceptedAt: FieldValue.serverTimestamp(), responsibilityAcceptedBy: uid } : {}),
        updatedAt: FieldValue.serverTimestamp(),
      });
    });
    return NextResponse.json({ success: true, message: 'Les paramètres de ton groupe ont été mis à jour.' });
  } catch (error) {
    return errorResponse(error.message || 'Impossible de modifier les paramètres du groupe.', 400);
  }
}

async function handleWalletTransactions(request) {
  try {
    const { uid } = await authenticate(request);
    const snapshot = await adminDb.collection('users').doc(uid)
      .collection('walletTransactions')
      .orderBy('createdAt', 'desc')
      .limit(50)
      .get();
    const transactions = snapshot.docs.map((document) => ({
      id: document.id,
      ...serializeAdminValue(document.data()),
    }));
    return NextResponse.json({ success: true, transactions });
  } catch (error) {
    return errorResponse(error.message || 'Impossible de charger les autres opérations du portefeuille.', 401);
  }
}

async function handleCotisationChatUnlock(request) {
  // Rétrocompatibilité : ouvrir la conversation ne débite plus le portefeuille.
  try {
    const { uid } = await authenticate(request);
    const body = await request.json();
    const groupId = String(body.groupId || '').trim().slice(0, 150);
    if (!groupId || groupId.includes('/')) return errorResponse('Groupe invalide.', 400);
    const groupRef = adminDb.collection('cotisationGroups').doc(groupId);
    const memberRef = groupRef.collection('members').doc(uid);
    const [groupSnap, memberSnap] = await Promise.all([groupRef.get(), memberRef.get()]);
    if (!groupSnap.exists || !memberSnap.exists || memberSnap.data()?.active === false) return errorResponse('Tu ne fais pas partie de ce groupe.', 403);
    const dateKey = getDoualaDateKey();
    const usageSnap = await memberRef.collection('chatUsage').doc(dateKey).get();
    const quota = summarizeCotisationChatQuota(usageSnap.data() || {});
    return NextResponse.json({ success: true, freeAccess: true, quota, message: 'La discussion est gratuite : tu disposes de 10 messages par jour.' });
  } catch (error) {
    return errorResponse(error.message || 'Impossible d’ouvrir le chat du groupe.', 400);
  }
}

async function handleCotisationChatPurchase(request) {
  try {
    const { uid } = await authenticate(request);
    const body = await request.json();
    const groupId = String(body.groupId || '').trim().slice(0, 150);
    if (!groupId || groupId.includes('/')) return errorResponse('Groupe invalide.', 400);
    const groupRef = adminDb.collection('cotisationGroups').doc(groupId);
    const memberRef = groupRef.collection('members').doc(uid);
    const userRef = adminDb.collection('users').doc(uid);
    const dateKey = getDoualaDateKey();
    const usageRef = memberRef.collection('chatUsage').doc(dateKey);
    const walletTransactionRef = userRef.collection('walletTransactions').doc('cotisation-chat-pack-' + groupId + '-' + dateKey + '-' + randomBytes(8).toString('hex'));
    const result = await adminDb.runTransaction(async (transaction) => {
      const [groupSnap, memberSnap, userSnap, usageSnap] = await Promise.all([
        transaction.get(groupRef), transaction.get(memberRef), transaction.get(userRef), transaction.get(usageRef),
      ]);
      if (!groupSnap.exists || groupSnap.data()?.status !== 'active' || !memberSnap.exists || memberSnap.data()?.active === false) {
        throw new Error('Seuls les membres actifs d’un groupe peuvent acheter des messages.');
      }
      if (!userSnap.exists) throw new Error('Profil utilisateur introuvable.');
      const quota = summarizeCotisationChatQuota(usageSnap.data() || {});
      if (quota.remaining > 0) throw new Error('Tu disposes encore de ' + quota.remaining + ' message(s). Utilise d’abord ton quota avant d’acheter un nouveau lot.');
      const userData = userSnap.data() || {};
      const balance = Math.max(0, Math.floor(Number(userData.balance) || 0));
      if (balance < COTISATION_CHAT_PACK_PRICE) {
        throw new Error('Ton solde est insuffisant. Il faut 100 FCFA pour obtenir 10 messages supplémentaires. Recharge ton portefeuille puis réessaie.');
      }
      const nextBalance = balance - COTISATION_CHAT_PACK_PRICE;
      const nextUsage = {
        ...(usageSnap.data() || {}),
        bonusPurchased: quota.bonusPurchased + COTISATION_CHAT_PACK_SIZE,
        dateKey,
        updatedAt: FieldValue.serverTimestamp(),
      };
      transaction.update(userRef, { balance: nextBalance, updatedAt: FieldValue.serverTimestamp() });
      transaction.set(usageRef, nextUsage, { merge: true });
      transaction.create(walletTransactionRef, {
        type: 'COTISATION_CHAT_MESSAGE_PACK', direction: 'debit', amount: COTISATION_CHAT_PACK_PRICE,
        balanceBefore: balance, balanceAfter: nextBalance, groupId, dateKey,
        groupName: String(groupSnap.data()?.name || 'Cotisation').slice(0, 90),
        messagesGranted: COTISATION_CHAT_PACK_SIZE,
        description: 'Achat de 10 messages supplémentaires pour la discussion d’une cotisation',
        status: 'CONFIRMED', createdAt: FieldValue.serverTimestamp(),
      });
      return { balance: nextBalance, quota: summarizeCotisationChatQuota(nextUsage) };
    });
    return NextResponse.json({
      success: true, price: COTISATION_CHAT_PACK_PRICE, messagesGranted: COTISATION_CHAT_PACK_SIZE,
      balance: result.balance, quota: result.quota,
      message: '10 messages supplémentaires ont été ajoutés pour aujourd’hui.',
    });
  } catch (error) {
    return errorResponse(error.message || 'Impossible d’acheter des messages supplémentaires.', 400);
  }
}

async function handleCotisationChatMessages(request) {
  try {
    const { uid } = await authenticate(request);
    const url = new URL(request.url);
    const groupId = String(url.searchParams.get('groupId') || '').trim().slice(0, 150);
    if (!groupId || groupId.includes('/')) return errorResponse('Groupe invalide.', 400);
    const groupRef = adminDb.collection('cotisationGroups').doc(groupId);
    const memberRef = groupRef.collection('members').doc(uid);
    const dateKey = getDoualaDateKey();
    const usageRef = memberRef.collection('chatUsage').doc(dateKey);
    const [groupSnap, memberSnap, usageSnap] = await Promise.all([
      groupRef.get(), memberRef.get(), usageRef.get(),
    ]);
    if (!groupSnap.exists || !memberSnap.exists || memberSnap.data()?.active === false) return errorResponse('Tu ne fais pas partie de ce groupe.', 403);
    const quota = summarizeCotisationChatQuota(usageSnap.data() || {});
    const messagesRef = groupRef.collection('chatMessages');
    const afterId = String(url.searchParams.get('afterId') || '').trim().slice(0, 150);
    const afterCreatedAt = String(url.searchParams.get('afterCreatedAt') || '').trim();
    let snapshot = null;
    let reset = !afterId;
    if (afterId) {
      const timestampMatch = afterCreatedAt.match(/^(\d{1,12}):(\d{1,9})$/);
      if (timestampMatch) {
        // Le curseur transporte la précision Timestamp exacte : pas besoin de
        // relire le document de référence à chaque interrogation du chat.
        const cursorTimestamp = new Timestamp(Number(timestampMatch[1]), Number(timestampMatch[2]));
        snapshot = await messagesRef
          .orderBy('createdAt', 'asc')
          .orderBy(FieldPath.documentId(), 'asc')
          .startAfter(cursorTimestamp, afterId)
          .limit(50)
          .get();
      } else {
        // Compatibilité avec les anciennes versions de l'application qui
        // n'envoient pas encore le Timestamp de leur dernier message.
        const cursorSnap = await messagesRef.doc(afterId).get();
        if (cursorSnap.exists) {
          snapshot = await messagesRef.orderBy('createdAt', 'asc').startAfter(cursorSnap).limit(50).get();
        } else {
          reset = true;
        }
      }
    }
    if (reset) snapshot = await messagesRef.orderBy('createdAt', 'desc').limit(30).get();

    const updatedAfter = Number(url.searchParams.get('updatedAfter') || 0);
    let changedSnapshot = { docs: [] };
    if (!reset && Number.isFinite(updatedAfter) && updatedAfter > 0) {
      changedSnapshot = await messagesRef
        .where('updatedAt', '>', new Date(updatedAfter))
        .orderBy('updatedAt', 'asc')
        .limit(50)
        .get();
    }

    const documentsById = new Map();
    [...(snapshot?.docs || []), ...(changedSnapshot?.docs || [])]
      .forEach((document) => documentsById.set(document.id, document));
    const documents = [...documentsById.values()].sort((a, b) => {
      const left = a.data()?.createdAt?.toDate?.()?.getTime?.() || Date.parse(a.data()?.createdAt || '') || 0;
      const right = b.data()?.createdAt?.toDate?.()?.getTime?.() || Date.parse(b.data()?.createdAt || '') || 0;
      return left - right;
    });

    const now = Date.now();
    const messages = documents.map((document) => {
      const data = document.data() || {};
      const expiry = data.expiresAt?.toDate ? data.expiresAt.toDate().getTime() : Date.parse(data.expiresAt || '');
      if (Number.isFinite(expiry) && expiry <= now) return null;
      const reply = data.replyTo && typeof data.replyTo === 'object' ? {
        messageId: String(data.replyTo.messageId || ''),
        authorUid: String(data.replyTo.authorUid || ''),
        authorName: String(data.replyTo.authorName || 'Membre').slice(0, 100),
        text: String(data.replyTo.text || '').slice(0, 240),
      } : null;
      return {
        id: document.id,
        authorUid: String(data.authorUid || ''),
        authorName: String(data.authorName || 'Membre').slice(0, 100),
        authorRoleLabel: String(data.authorRoleLabel || 'Membre').slice(0, 36),
        authorPosition: Number.isInteger(Number(data.authorPosition)) && Number(data.authorPosition) >= 1 ? Number(data.authorPosition) : null,
        authorPhotoURL: cotisationAvatarURL(data.authorPhotoURL),
        text: String(data.text || '').slice(0, 1000),
        createdAt: serializeAdminValue(data.createdAt || null),
        updatedAt: serializeAdminValue(data.updatedAt || null),
        editedAt: serializeAdminValue(data.editedAt || null),
        isDeleted: data.isDeleted === true,
        replyTo: data.isDeleted === true ? null : reply,
      };
    }).filter(Boolean);
    const lastMessageId = reset
      ? (messages[messages.length - 1]?.id || '')
      : ((snapshot?.docs || []).slice(-1)[0]?.id || afterId);
    const lastMessageDocument = lastMessageId ? documentsById.get(lastMessageId) : null;
    const lastMessageTimestamp = lastMessageDocument?.data()?.createdAt;
    const lastMessageCursor = Number.isInteger(lastMessageTimestamp?.seconds)
      && Number.isInteger(lastMessageTimestamp?.nanoseconds)
      ? String(lastMessageTimestamp.seconds) + ':' + String(lastMessageTimestamp.nanoseconds)
      : (!reset ? afterCreatedAt : '');
    return NextResponse.json({
      success: true, messages, quota, reset, lastMessageId, lastMessageCursor,
      serverTime: new Date().toISOString(),
      retentionDays: 30, maxMessageLength: 1000,
    });
  } catch (error) {
    return errorResponse(error.message || 'Impossible de charger le chat du groupe.', 400);
  }
}

async function handleCotisationChatSend(request) {
  try {
    const { uid } = await authenticate(request);
    const body = await request.json();
    const groupId = String(body.groupId || '').trim().slice(0, 150);
    const messageText = sanitizeCotisationChatMessage(body.text);
    if (!groupId || groupId.includes('/')) return errorResponse('Groupe invalide.', 400);
    if (!messageText) return errorResponse('Écris un message avant de l’envoyer.', 400);

    const groupRef = adminDb.collection('cotisationGroups').doc(groupId);
    const memberRef = groupRef.collection('members').doc(uid);
    const userRef = adminDb.collection('users').doc(uid);
    const messageRef = groupRef.collection('chatMessages').doc();
    const replyToMessageId = String(body.replyToMessageId || '').trim().slice(0, 150);
    if (replyToMessageId.includes('/')) return errorResponse('Message de réponse invalide.', 400);
    const replyToMessageRef = replyToMessageId ? groupRef.collection('chatMessages').doc(replyToMessageId) : null;
    const membersQuery = groupRef.collection('members').where('active', '==', true).limit(50);
    const dateKey = getDoualaDateKey();
    const usageRef = memberRef.collection('chatUsage').doc(dateKey);
    const result = await adminDb.runTransaction(async (transaction) => {
      const [groupSnap, memberSnap, userSnap, membersSnap, usageSnap, replyToMessageSnap] = await Promise.all([
        transaction.get(groupRef), transaction.get(memberRef), transaction.get(userRef),
        transaction.get(membersQuery), transaction.get(usageRef),
        replyToMessageRef ? transaction.get(replyToMessageRef) : Promise.resolve(null),
      ]);
      if (!groupSnap.exists || groupSnap.data()?.status !== 'active' || !memberSnap.exists || memberSnap.data()?.active === false) {
        throw new Error('Seuls les membres d’un groupe actif peuvent envoyer un message.');
      }
      if (!userSnap.exists) throw new Error('Profil utilisateur introuvable.');
      const groupData = groupSnap.data() || {};
      const memberData = memberSnap.data() || {};
      const quotaResult = consumeCotisationChatQuota(usageSnap.data() || {});
      if (!quotaResult.success) throw new Error('CHAT_QUOTA_EXHAUSTED: Tu as épuisé tes messages pour aujourd’hui. Achète 10 messages supplémentaires à 100 FCFA.');
      const notificationValue = groupData.lastChatNotificationAt;
      const lastNotificationAt = notificationValue?.toDate ? notificationValue.toDate().getTime() : Date.parse(notificationValue || '');
      const shouldNotifyMembers = !Number.isFinite(lastNotificationAt) || Date.now() - lastNotificationAt >= 30000;
      const lastValue = memberData.lastChatMessageAt;
      const lastAt = lastValue?.toDate ? lastValue.toDate().getTime() : Date.parse(lastValue || '');
      if (Number.isFinite(lastAt) && Date.now() - lastAt < 1200) throw new Error('Attends un instant avant d’envoyer un autre message.');
      const userData = userSnap.data() || {};
      let replyTo = null;
      if (replyToMessageRef) {
        if (!replyToMessageSnap?.exists || replyToMessageSnap.data()?.isDeleted === true) {
          throw new Error('Le message auquel tu souhaites répondre n’est plus disponible.');
        }
        const replyData = replyToMessageSnap.data() || {};
        const replyExpiry = replyData.expiresAt?.toDate ? replyData.expiresAt.toDate().getTime() : Date.parse(replyData.expiresAt || '');
        if (Number.isFinite(replyExpiry) && replyExpiry <= Date.now()) {
          throw new Error('Le message auquel tu souhaites répondre a expiré.');
        }
        replyTo = {
          messageId: replyToMessageSnap.id,
          authorUid: String(replyData.authorUid || ''),
          authorName: String(replyData.authorName || 'Membre').slice(0, 100),
          text: String(replyData.text || '').slice(0, 240),
        };
      }
      const authorName = String(userData.displayName || memberData.displayName || 'Membre').trim().slice(0, 100);
      const authorRoleLabel = memberData.isOwner === true || groupData.ownerId === uid
        ? 'Chef de la cotisation'
        : String(memberData.roleLabel || 'Membre').trim().slice(0, 36) || 'Membre';
      const authorPosition = Number.isInteger(Number(memberData.turnOrder)) && Number(memberData.turnOrder) >= 1 ? Number(memberData.turnOrder) : null;
      const authorPhotoURL = cotisationAvatarURL(userData.photoURL);
      transaction.create(messageRef, {
        authorUid: uid, authorName, authorRoleLabel, authorPosition, authorPhotoURL,
        text: messageText, replyTo, isDeleted: false,
        createdAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp(),
        expiresAt: cotisationChatExpiry(),
      });
      transaction.set(usageRef, {
        ...quotaResult.usage, dateKey, updatedAt: FieldValue.serverTimestamp(),
      }, { merge: true });
      transaction.update(memberRef, { lastChatMessageAt: FieldValue.serverTimestamp() });
      transaction.set(groupRef, {
        lastChatMessageAt: FieldValue.serverTimestamp(),
        ...(shouldNotifyMembers ? { lastChatNotificationAt: FieldValue.serverTimestamp() } : {}),
      }, { merge: true });
      return {
        id: messageRef.id, authorName, authorRoleLabel, authorPosition, authorPhotoURL, text: messageText, replyTo,
        quota: quotaResult.quota,
        recipientIds: shouldNotifyMembers ? membersSnap.docs.filter((document) => document.id !== uid && document.data()?.active !== false).map((document) => document.id) : [],
        groupName: groupData.name ? String(groupData.name).slice(0, 80) : 'Chat du groupe',
      };
    });

    // Le quota limite l’envoi, pas la lecture : tous les autres membres actifs
    // doivent pouvoir être avertis d’un nouveau message.
    const notificationBody = (result.authorName + ' : ' + result.text).slice(0, 220);
    const appUrl = getPataAppUrl(request);
    await Promise.all(result.recipientIds.map(async (recipientUid) => {
      const recipientRef = adminDb.collection('users').doc(recipientUid);
      const notificationId = 'cotisation-chat-' + groupId;
      await recipientRef.collection('notifications').doc(notificationId).set({
        title: result.groupName, body: notificationBody,
        target: '/cotisations?group=' + encodeURIComponent(groupId) + '&chat=1',
        source: 'cotisation_chat', groupId, read: false, readAt: null,
        createdAt: FieldValue.serverTimestamp(),
      }, { merge: true }).catch((error) => console.warn('[COTISATION CHAT INBOX]', recipientUid, error.message || error));
      try {
        await sendPataPushToUser(recipientRef, {
          title: result.groupName, body: notificationBody,
          url: '/cotisations?group=' + encodeURIComponent(groupId) + '&chat=1',
          tag: 'pata-cotisation-chat-' + groupId, source: 'cotisation_chat',
        }, appUrl);
      } catch (error) {
        console.warn('[COTISATION CHAT PUSH]', recipientUid, error.message || error);
      }
    }));

    return NextResponse.json({
      success: true, quota: result.quota,
      message: {
        id: result.id, authorUid: uid, authorName: result.authorName,
        authorRoleLabel: result.authorRoleLabel, authorPosition: result.authorPosition, authorPhotoURL: result.authorPhotoURL,
        text: result.text, replyTo: result.replyTo, isDeleted: false,
        createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
      },
    });
  } catch (error) {
    const message = error.message || 'Impossible d’envoyer ce message.';
    if (message.startsWith('CHAT_QUOTA_EXHAUSTED:')) {
      return NextResponse.json({
        success: false, error: message.replace('CHAT_QUOTA_EXHAUSTED: ', ''),
        quota: { freeLimit: 10, remaining: 0, dateKey: getDoualaDateKey() },
      }, { status: 402 });
    }
    return errorResponse(message, 400);
  }
}


async function handleCotisationChatMessageEdit(request) {
  try {
    const { uid } = await authenticate(request);
    const body = await request.json();
    const groupId = String(body.groupId || '').trim().slice(0, 150);
    const messageId = String(body.messageId || '').trim().slice(0, 150);
    const text = sanitizeCotisationChatMessage(body.text);
    if (!groupId || groupId.includes('/') || !messageId || messageId.includes('/')) {
      return errorResponse('Groupe ou message invalide.', 400);
    }
    if (!text) return errorResponse('Un message ne peut pas être vide.', 400);

    const groupRef = adminDb.collection('cotisationGroups').doc(groupId);
    const memberRef = groupRef.collection('members').doc(uid);
    const messageRef = groupRef.collection('chatMessages').doc(messageId);
    const result = await adminDb.runTransaction(async (transaction) => {
      const [groupSnap, memberSnap, messageSnap] = await Promise.all([
        transaction.get(groupRef), transaction.get(memberRef), transaction.get(messageRef),
      ]);
      if (!groupSnap.exists || groupSnap.data()?.status !== 'active' || !memberSnap.exists || memberSnap.data()?.active === false) {
        throw new Error('Seuls les membres actifs peuvent modifier la discussion.');
      }
      if (!messageSnap.exists) throw new Error('Ce message n’existe plus.');
      const message = messageSnap.data() || {};
      if (message.authorUid !== uid) throw new Error('Tu peux uniquement modifier tes propres messages.');
      if (message.isDeleted === true) throw new Error('Ce message a déjà été supprimé.');
      const createdAt = message.createdAt?.toDate
        ? message.createdAt.toDate().getTime()
        : new Date(message.createdAt || 0).getTime();
      if (!Number.isFinite(createdAt) || Date.now() - createdAt > 15 * 60 * 1000) {
        throw new Error('La modification est possible pendant les 15 minutes suivant l’envoi.');
      }
      transaction.update(messageRef, {
        text,
        editedAt: FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp(),
      });
      return { id: messageId, text };
    });
    return NextResponse.json({
      success: true,
      message: { ...result, editedAt: new Date().toISOString(), updatedAt: new Date().toISOString() },
    });
  } catch (error) {
    return errorResponse(error.message || 'Impossible de modifier ce message.', 400);
  }
}

async function handleCotisationChatMessageDelete(request) {
  try {
    const { uid } = await authenticate(request);
    const body = await request.json();
    const groupId = String(body.groupId || '').trim().slice(0, 150);
    const messageId = String(body.messageId || '').trim().slice(0, 150);
    if (!groupId || groupId.includes('/') || !messageId || messageId.includes('/')) {
      return errorResponse('Groupe ou message invalide.', 400);
    }

    const groupRef = adminDb.collection('cotisationGroups').doc(groupId);
    const memberRef = groupRef.collection('members').doc(uid);
    const messageRef = groupRef.collection('chatMessages').doc(messageId);
    const result = await adminDb.runTransaction(async (transaction) => {
      const [groupSnap, memberSnap, messageSnap] = await Promise.all([
        transaction.get(groupRef), transaction.get(memberRef), transaction.get(messageRef),
      ]);
      if (!groupSnap.exists || groupSnap.data()?.status !== 'active' || !memberSnap.exists || memberSnap.data()?.active === false) {
        throw new Error('Seuls les membres actifs peuvent supprimer un message.');
      }
      if (!messageSnap.exists) throw new Error('Ce message n’existe plus.');
      const message = messageSnap.data() || {};
      const isGroupOwner = groupSnap.data()?.ownerId === uid;
      if (message.authorUid !== uid && !isGroupOwner) {
        throw new Error('Tu peux supprimer uniquement tes propres messages.');
      }
      if (message.isDeleted === true) return { id: messageId, isDeleted: true };
      transaction.update(messageRef, {
        text: '',
        isDeleted: true,
        deletedBy: uid,
        deletedAt: FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp(),
      });
      return { id: messageId, isDeleted: true };
    });
    return NextResponse.json({
      success: true,
      message: { ...result, text: '', deletedAt: new Date().toISOString(), updatedAt: new Date().toISOString() },
    });
  } catch (error) {
    return errorResponse(error.message || 'Impossible de supprimer ce message.', 400);
  }
}

async function handleCotisationPhoto(request) {
  try {
    const { uid } = await authenticate(request);
    const body = await request.json();
    const groupId = String(body.groupId || '').trim().slice(0, 150);
    const imageURL = String(body.imageURL || '').trim().slice(0, 2048);
    if (!groupId || groupId.includes('/')) return errorResponse('Groupe invalide.', 400);
    if (imageURL && (!imageURL.startsWith('https://res.cloudinary.com/') || !/^https:\/\/res\.cloudinary\.com\/[a-zA-Z0-9_-]+\/image\/upload\//.test(imageURL))) {
      return errorResponse('Choisis une image hébergée sur le service photo de Pata.', 400);
    }
    const groupRef = adminDb.collection('cotisationGroups').doc(groupId);
    const groupSnap = await groupRef.get();
    if (!groupSnap.exists) return errorResponse('Groupe introuvable.', 404);
    if (groupSnap.data()?.ownerId !== uid) return errorResponse('Seul le chef du groupe peut modifier sa photo.', 403);
    await groupRef.set({
      imageURL: imageURL || FieldValue.delete(),
      updatedAt: FieldValue.serverTimestamp(),
    }, { merge: true });
    return NextResponse.json({ success: true, imageURL, message: 'La photo du groupe a été mise à jour pour tous les membres.' });
  } catch (error) {
    return errorResponse(error.message || 'Impossible de modifier la photo du groupe.', 400);
  }
}

async function handleCotisationJoin(request) {
  try {
    const { uid } = await authenticate(request);
    const body = await request.json();
    const token = String(body.inviteToken || '').trim().slice(0, 100);
    if (!token) return errorResponse('Lien d’invitation invalide.', 400);
    const found = await adminDb.collection('cotisationGroups').where('inviteToken', '==', token).limit(1).get();
    if (found.empty) return errorResponse('Ce lien ne correspond à aucun groupe actif.', 404);
    const groupRef = found.docs[0].ref;
    const group = found.docs[0].data();
    if (group.status !== 'active') return errorResponse('Ce groupe n’accepte plus de membres.', 409);
    if (group.startedAt) return errorResponse('Cette cotisation a déjà démarré. Les nouvelles adhésions sont fermées.', 409);
    const meta = getCotisationCycleMeta(group);
    const cycleRef = groupRef.collection('cycles').doc(meta.cycleKey);
    const memberRef = groupRef.collection('members').doc(uid);
    const userRef = adminDb.collection('users').doc(uid);
    const ownerRef = adminDb.collection('users').doc(String(group.ownerId || ''));
    const membershipRef = userRef.collection('cotisationMemberships').doc(groupRef.id);
    const result = await adminDb.runTransaction(async (transaction) => {
      const [freshGroup, existingMember, cycleSnap, userSnap] = await Promise.all([
        transaction.get(groupRef), transaction.get(memberRef), transaction.get(cycleRef), transaction.get(userRef),
      ]);
      if (!freshGroup.exists || !userSnap.exists) throw new Error('Groupe ou profil utilisateur introuvable.');
      const data = freshGroup.data();
      if (data.startedAt) throw new Error('Le chef a déjà lancé cette cotisation. Les adhésions sont fermées.');
      if (existingMember.exists) return {
        alreadyJoined: true,
        position: Number(existingMember.data()?.turnOrder) || null,
        user: userSnap.data(),
      };
      const expectedMembers = cotisationExpectedMembers(data, data.memberCount);
      const memberCount = cotisationMoney(data.memberCount);
      if (memberCount >= expectedMembers) throw new Error('Le nombre de participants prévu est déjà atteint.');
      if (data.membershipLockedCycle === meta.cycleKey || cotisationMoney(cycleSnap.data()?.totalCollected) > 0) {
        throw new Error('Les versements de cette période ont déjà commencé. Contacte le chef du groupe.');
      }
      const user = userSnap.data();
      const position = null;
      transaction.create(memberRef, {
        uid,
        displayName: String(user.displayName || 'Membre').slice(0, 100),
        photoURL: cotisationAvatarURL(user.photoURL),
        email: String(user.email || '').slice(0, 180),
        isOwner: false, roleLabel: 'Membre', turnOrder: null,
        joinedAt: FieldValue.serverTimestamp(), active: true,
      });
      transaction.create(membershipRef, { groupId: groupRef.id, name: data.name, joinedAt: FieldValue.serverTimestamp() });
      transaction.update(groupRef, {
        memberCount: memberCount + 1,
        orderConfirmedAt: null,
        orderConfirmedBy: null,
        updatedAt: FieldValue.serverTimestamp(),
      });
      return { alreadyJoined: false, position, user, memberCount: memberCount + 1 };
    });
    const ownerSnap = await ownerRef.get().catch(() => null);
    const ownerName = String(ownerSnap?.data()?.displayName || 'Chef du groupe');
    const ownerEmail = String(ownerSnap?.data()?.email || '');
    const joinerName = String(result.user?.displayName || 'Membre');
    const joinerEmail = String(result.user?.email || '');
    const dueLabel = group.frequency === 'monthly' ? 'Le ' + (group.dueDay || 'jour défini') + ' de chaque mois' : group.frequency === 'weekly' ? 'Tous les 7 jours' : 'Chaque jour';
    let emailSent = false;
    if (!result.alreadyJoined && joinerEmail.includes('@')) {
      try {
        await sendPataEmail({
          to: joinerEmail,
          subject: 'Ton adhésion au groupe « ' + String(group.name || 'Cotisation') + ' » est confirmée',
          html: cotisationJoinedEmail({
            name: joinerName, groupName: group.name, ownerName,
            contributionAmount: group.contributionAmount,
            frequency: cotisationFrequencyLabel(group.frequency),
            position: 'À définir par le chef', expectedMembers: cotisationExpectedMembers(group, group.memberCount),
            joinedMembers: result.memberCount || group.memberCount, remainingMembers: Math.max(0, cotisationExpectedMembers(group, group.memberCount) - (result.memberCount || group.memberCount)),
            dueLabel, groupUrl: '/cotisations?group=' + groupRef.id,
          }),
          idempotencyKey: 'pata-cotisation-joined-' + groupRef.id + '-' + uid,
        });
        emailSent = true;
      } catch (emailError) {
        console.error('[COTISATION JOINED EMAIL]', emailError.message || emailError);
      }
    }
    if (!result.alreadyJoined && ownerEmail.includes('@')) {
      await sendPataEmail({
        to: ownerEmail,
        subject: 'Un nouveau membre a rejoint « ' + String(group.name || 'ta cotisation') + ' »',
        html: cotisationOwnerJoinedEmail({
          ownerName, joinerName, groupName: group.name, contributionAmount: group.contributionAmount,
          frequency: cotisationFrequencyLabel(group.frequency), joinedMembers: result.memberCount || group.memberCount,
          expectedMembers: cotisationExpectedMembers(group, group.memberCount),
          remainingMembers: Math.max(0, cotisationExpectedMembers(group, group.memberCount) - (result.memberCount || group.memberCount)),
          dueLabel, groupUrl: '/cotisations?group=' + groupRef.id,
        }),
        idempotencyKey: 'pata-cotisation-owner-joined-' + groupRef.id + '-' + uid,
      }).catch((emailError) => console.warn('[COTISATION OWNER EMAIL]', emailError.message || emailError));
    }
    return NextResponse.json({
      success: true, groupId: groupRef.id, alreadyJoined: result.alreadyJoined,
      position: result.position, emailSent,
      message: result.alreadyJoined ? 'Tu fais déjà partie de ce groupe.' : 'Tu as rejoint le groupe. Un e-mail de confirmation a été envoyé si une adresse est associée à ton compte.',
    });
  } catch (error) { return errorResponse(error.message || 'Impossible de rejoindre ce groupe.', 400); }
}


async function handleCotisationInvitePreview(request) {
  try {
    const token = String(new URL(request.url).searchParams.get('token') || '').trim().slice(0, 100);
    if (!token) return errorResponse('Lien d’invitation invalide.', 400);
    const result = await adminDb.collection('cotisationGroups').where('inviteToken', '==', token).limit(1).get();
    if (result.empty) return errorResponse('Cette invitation n’existe plus ou son lien est incorrect.', 404);
    const snapshot = result.docs[0];
    const group = snapshot.data();
    const [ownerSnap, membersSnap] = await Promise.all([
      adminDb.collection('users').doc(String(group.ownerId || '')).get(),
      snapshot.ref.collection('members').orderBy('joinedAt', 'asc').limit(50).get(),
    ]);
    const owner = ownerSnap.exists ? ownerSnap.data() : {};
    const expectedMembers = cotisationExpectedMembers(group, group.memberCount);
    const hydratedMembers = await hydrateCotisationMemberProfiles(membersSnap.docs);
    const members = hydratedMembers
      .sort((a, b) => group.orderConfirmedAt || group.startedAt
        ? Number(a.turnOrder || 999) - Number(b.turnOrder || 999)
        : String(a.displayName || '').localeCompare(String(b.displayName || ''), 'fr'))
      .map((member) => ({
        uid: member.uid,
        displayName: String(member.displayName || 'Membre').slice(0, 100),
        photoURL: cotisationAvatarURL(member.photoURL),
        isOwner: member.isOwner === true,
        roleLabel: member.isOwner === true ? 'Chef de la cotisation' : String(member.roleLabel || 'Membre').slice(0, 36),
        turnOrder: group.orderConfirmedAt && Number.isInteger(Number(member.turnOrder)) ? Number(member.turnOrder) : null,
      }));
    const memberCount = members.length;
    return NextResponse.json({
      success: true,
      group: {
        id: snapshot.id,
        name: String(group.name || 'Cotisation Pata'),
        description: String(group.description || ''),
        imageURL: typeof group.imageURL === 'string' && group.imageURL.startsWith('https://res.cloudinary.com/') ? group.imageURL.slice(0, 2048) : '',
        ownerName: String(owner.displayName || 'Organisateur'),
        ownerPhotoURL: cotisationAvatarURL(owner.photoURL),
        contributionAmount: cotisationMoney(group.contributionAmount),
        frequency: group.frequency,
        dueDay: group.dueDay || null,
        startDate: group.startDate,
        graceDays: cotisationMoney(group.graceDays),
        lateFeeLabel: cotisationPenaltyLabel(group),
        expectedMembers,
        memberCount,
        members,
        status: group.startedAt ? 'started' : group.status || 'forming',
        startedAt: Boolean(group.startedAt),
        canJoin: !group.startedAt && group.status === 'active' && memberCount < expectedMembers,
      },
    });
  } catch (error) {
    return errorResponse(error.message || 'Impossible de consulter cette invitation.', 500);
  }
}

async function handleCotisationContact(request) {
  try {
    const { uid } = await authenticate(request);
    const body = await request.json();
    const groupId = String(body.groupId || '').trim().slice(0, 150);
    const whatsappPhone = String(body.whatsappPhone || '').replace(/[^0-9]/g, '');
    if (!groupId || groupId.includes('/') || (whatsappPhone && !/^[0-9]{8,15}$/.test(whatsappPhone))) {
      return errorResponse('Entre un numéro WhatsApp valide avec son indicatif pays, ou laisse le champ vide.', 400);
    }
    const memberRef = adminDb.collection('cotisationGroups').doc(groupId).collection('members').doc(uid);
    const memberSnap = await memberRef.get();
    if (!memberSnap.exists || memberSnap.data()?.active === false) return errorResponse('Tu ne fais pas partie de ce groupe.', 403);
    await memberRef.update({ whatsappPhone: whatsappPhone || FieldValue.delete(), whatsappUpdatedAt: FieldValue.serverTimestamp() });
    return NextResponse.json({ success: true, message: 'Ton numéro WhatsApp a été enregistré.' });
  } catch (error) {
    return errorResponse(error.message || 'Impossible d’enregistrer ton numéro WhatsApp.', 400);
  }
}


async function handleCotisationRole(request) {
  try {
    const { uid } = await authenticate(request);
    const body = await request.json();
    const groupId = String(body.groupId || '').trim().slice(0, 150);
    const roleLabel = String(body.roleLabel || '').trim().replace(/\s+/g, ' ').slice(0, 36);
    if (!groupId || groupId.includes('/')) return errorResponse('Groupe invalide.', 400);
    if (!roleLabel) return errorResponse('Indique une étiquette de membre.', 400);
    const memberRef = adminDb.collection('cotisationGroups').doc(groupId).collection('members').doc(uid);
    const memberSnap = await memberRef.get();
    if (!memberSnap.exists || memberSnap.data()?.active === false) return errorResponse('Tu ne fais pas partie de ce groupe.', 403);
    if (memberSnap.data()?.isOwner === true) return NextResponse.json({ success: true, roleLabel: 'Chef de la cotisation', message: 'Le rôle de chef est attribué automatiquement.' });
    await memberRef.update({ roleLabel, roleUpdatedAt: FieldValue.serverTimestamp() });
    return NextResponse.json({ success: true, roleLabel, message: 'Ton étiquette de membre a été mise à jour.' });
  } catch (error) {
    return errorResponse(error.message || 'Impossible de modifier ton étiquette.', 400);
  }
}

async function handleCotisationPin(request) {
  try {
    const { uid } = await authenticate(request);
    const body = await request.json();
    const groupId = String(body.groupId || '').trim().slice(0, 150);
    if (!groupId || groupId.includes('/')) return errorResponse('Groupe invalide.', 400);
    const membershipRef = adminDb.collection('users').doc(uid).collection('cotisationMemberships').doc(groupId);
    const membershipSnap = await membershipRef.get();
    if (!membershipSnap.exists) return errorResponse('Tu ne fais pas partie de ce groupe.', 403);
    await membershipRef.set({ pinned: body.pinned === true, updatedAt: FieldValue.serverTimestamp() }, { merge: true });
    return NextResponse.json({ success: true, pinned: body.pinned === true });
  } catch (error) {
    return errorResponse(error.message || 'Impossible de modifier cet épinglage.', 400);
  }
}

async function handleCotisationReorder(request) {
  try {
    const { uid } = await authenticate(request);
    const body = await request.json();
    const groupId = String(body.groupId || '').trim().slice(0, 150);
    const orderedIds = Array.isArray(body.memberIds) ? body.memberIds.map((id) => String(id || '').trim()) : [];
    if (!groupId || groupId.includes('/') || !orderedIds.length || orderedIds.some((id) => !id || id.includes('/')) || new Set(orderedIds).size !== orderedIds.length) {
      return errorResponse('La liste des positions est invalide.', 400);
    }
    const groupRef = adminDb.collection('cotisationGroups').doc(groupId);
    const membersQuery = groupRef.collection('members').where('active', '==', true);
    await adminDb.runTransaction(async (transaction) => {
      const [groupSnap, membersSnap] = await Promise.all([transaction.get(groupRef), transaction.get(membersQuery)]);
      if (!groupSnap.exists) throw new Error('Groupe introuvable.');
      const group = groupSnap.data();
      if (group.ownerId !== uid) throw new Error('Seul le chef du groupe peut modifier l’ordre de passage.');
      if (group.startedAt || group.membershipLockedCycle) throw new Error('L’ordre de passage est verrouillé depuis le démarrage de la cotisation.');
      const currentIds = membersSnap.docs.map((doc) => doc.id);
      if (orderedIds.length !== currentIds.length || currentIds.some((id) => !orderedIds.includes(id))) {
        throw new Error('La liste des positions doit contenir tous les membres actifs, une seule fois chacun.');
      }
      orderedIds.forEach((memberId, index) => {
        transaction.update(groupRef.collection('members').doc(memberId), {
          turnOrder: index + 1,
          orderUpdatedAt: FieldValue.serverTimestamp(),
        });
      });
      transaction.update(groupRef, {
        orderConfirmedAt: FieldValue.serverTimestamp(),
        orderConfirmedBy: uid,
        updatedAt: FieldValue.serverTimestamp(),
      });
    });
    return NextResponse.json({ success: true, message: 'L’ordre de passage a été enregistré.' });
  } catch (error) { return errorResponse(error.message || 'Impossible de modifier l’ordre des membres.', 400); }
}

async function handleCotisationStart(request) {
  try {
    const { uid } = await authenticate(request);
    const body = await request.json();
    const groupId = String(body.groupId || '').trim().slice(0, 150);
    if (!groupId || groupId.includes('/')) return errorResponse('Groupe invalide.', 400);
    const groupRef = adminDb.collection('cotisationGroups').doc(groupId);
    const result = await adminDb.runTransaction(async (transaction) => {
      const groupSnap = await transaction.get(groupRef);
      if (!groupSnap.exists) throw new Error('Groupe introuvable.');
      const group = groupSnap.data();
      if (group.ownerId !== uid) throw new Error('Seul le chef du groupe peut lancer la cotisation.');
      if (group.responsibilityAcceptedBy !== uid) throw new Error('Le chef doit accepter les responsabilités du groupe avant le lancement.');
      if (group.startedAt) throw new Error('Cette cotisation a déjà été lancée.');
      if (!group.orderConfirmedAt) throw new Error('Le chef doit enregistrer explicitement l’ordre des membres avant le lancement.');
      const expectedMembers = cotisationExpectedMembers(group, group.memberCount);
      const membersQuery = groupRef.collection('members').where('active', '==', true);
      const membersSnap = await transaction.get(membersQuery);
      if (membersSnap.size < 2) throw new Error('Au moins deux personnes doivent avoir rejoint le groupe.');
      if (membersSnap.size !== expectedMembers) throw new Error('Il faut exactement ' + expectedMembers + ' participants avant de lancer ce groupe. Il en manque ' + Math.max(0, expectedMembers - membersSnap.size) + '.');
      const members = membersSnap.docs.map((doc) => ({ uid: doc.id, ...doc.data() })).sort((a, b) => Number(a.turnOrder) - Number(b.turnOrder));
      if (new Set(members.map((member) => Number(member.turnOrder))).size !== members.length || members.some((member, index) => Number(member.turnOrder) !== index + 1)) {
        throw new Error('Le chef doit enregistrer une position unique pour chaque participant avant le lancement.');
      }
      if (members.some((member) => !member.payoutDestination?.countryCode || !member.payoutDestination?.operator || !member.payoutDestination?.phone)) {
        throw new Error('Chaque participant doit enregistrer son numéro et son réseau de réception avant le lancement du groupe.');
      }
      const meta = getCotisationCycleMeta(group);
      if (meta.notStarted) throw new Error('La date de début choisie est le ' + meta.startDate + '. Le groupe pourra être lancé à cette date.');
      const cycleRef = groupRef.collection('cycles').doc(meta.cycleKey);
      const cycleSnap = await transaction.get(cycleRef);
      if (cotisationMoney(cycleSnap.data()?.totalCollected) > 0) throw new Error('Des versements sont déjà enregistrés pour cette période.');
      const baseTarget = cotisationMoney(group.contributionAmount) * expectedMembers;
      if (baseTarget > 500000) throw new Error('Le montant total dépasse la limite de retrait autorisée de 500 000 FCFA.');
      transaction.set(cycleRef, {
        cycleKey: meta.cycleKey, cycleIndex: meta.cycleIndex,
        startDate: meta.startDate, dueAt: meta.dueAt,
        baseTargetAmount: baseTarget, targetAmount: baseTarget,
        totalCollected: 0, status: 'OPEN',
        createdAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp(),
      }, { merge: true });
      transaction.update(groupRef, {
        startedAt: FieldValue.serverTimestamp(),
        startedBy: uid,
        membershipLockedCycle: meta.cycleKey,
        updatedAt: FieldValue.serverTimestamp(),
      });
      return { group, members, meta, baseTarget };
    });
    const frequencyLabel = cotisationFrequencyLabel(result.group.frequency);
    const dueLabel = result.meta.dueAt;
    const emailResults = await Promise.all(result.members.map(async (member, index) => {
      let emailSent = false;
      if (member.email && String(member.email).includes('@')) {
        try {
          await sendPataEmail({
            to: member.email,
            subject: 'La cotisation « ' + String(result.group.name || '') + ' » a démarré',
            html: cotisationStartedEmail({
              name: member.displayName,
              groupName: result.group.name,
              contributionAmount: result.group.contributionAmount,
              frequency: frequencyLabel,
              position: index + 1,
              beneficiaryName: result.members[0]?.displayName,
              turnAmount: result.baseTarget,
              dueLabel,
              expectedMembers: result.members.length,
            }),
            idempotencyKey: 'pata-cotisation-start-' + groupId + '-' + result.meta.cycleKey + '-' + member.uid,
          });
          emailSent = true;
        } catch (emailError) {
          console.warn('[COTISATION START EMAIL]', member.uid, emailError.message || emailError);
        }
      }
      // La boîte Pata doit être alimentée même si Resend est momentanément indisponible.
      await adminDb.collection('users').doc(member.uid).collection('notifications').doc('cotisation-start-' + groupId + '-' + result.meta.cycleKey).set({
        title: 'Ta cotisation a démarré',
        body: 'Le groupe ' + result.group.name + ' est lancé. Ta position dans le groupe est ' + (index + 1) + '.',
        target: '/cotisations', source: 'cotisation', read: false, readAt: null,
        createdAt: FieldValue.serverTimestamp(),
      }, { merge: true }).catch((notificationError) => {
        console.warn('[COTISATION START IN-APP]', member.uid, notificationError.message || notificationError);
      });
      return emailSent;
    }));
    const beneficiary = result.members[0];
    let beneficiaryTurnEmailSent = false;
    if (beneficiary?.email && String(beneficiary.email).includes('@')) {
      try {
        await sendPataEmail({
          to: beneficiary.email,
          subject: 'Tu es le premier bénéficiaire de « ' + String(result.group.name || '') + ' »',
          html: cotisationTurnEmail({
            name: beneficiary.displayName, groupName: result.group.name,
            frequency: frequencyLabel, position: 1,
            contributionAmount: result.group.contributionAmount,
            totalAmount: result.baseTarget, dueLabel, isMyTurn: true,
          }),
          idempotencyKey: 'pata-cotisation-turn-' + groupId + '-' + result.meta.cycleKey + '-' + beneficiary.uid,
        });
        beneficiaryTurnEmailSent = true;
      } catch (emailError) {
        console.warn('[COTISATION TURN EMAIL]', emailError.message || emailError);
      }
    }
    await adminDb.collection('users').doc(beneficiary.uid).collection('notifications').doc('cotisation-turn-' + groupId + '-' + result.meta.cycleKey).set({
      title: 'C’est ton tour de recevoir la cotisation',
      body: 'Le groupe ' + result.group.name + ' t’a désigné comme premier bénéficiaire. Tu dois aussi verser ta propre contribution.',
      target: '/cotisations', source: 'cotisation', read: false, readAt: null,
      createdAt: FieldValue.serverTimestamp(),
    }, { merge: true }).catch((notificationError) => console.warn('[COTISATION TURN IN-APP]', notificationError.message || notificationError));
    if (beneficiaryTurnEmailSent) {
      await groupRef.collection('turnNotifications').doc(result.meta.cycleKey).set({
        status: 'SENT', beneficiaryUid: beneficiary.uid, sentAt: FieldValue.serverTimestamp(),
      }, { merge: true });
    }
    return NextResponse.json({ success: true, notified: emailResults.filter(Boolean).length, message: 'La cotisation est lancée. Les positions sont verrouillées et les membres peuvent commencer à verser.' });
  } catch (error) { return errorResponse(error.message || 'Impossible de lancer le groupe.', 400); }
}

async function handleCotisationsScheduler(request) {
  try {
    const expectedSecret = process.env.CRON_SECRET;
    const authHeader = request.headers.get('authorization') || '';
    const suppliedSecret = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : request.headers.get('x-cron-secret');
    if (!expectedSecret || !suppliedSecret || !safeStringEqual(suppliedSecret, expectedSecret)) {
      return errorResponse('Accès au planificateur des cotisations refusé.', 401);
    }

    const today = getRetentionDoualaDateKey(new Date());
    const groupsSnap = await adminDb.collection('cotisationGroups').where('status', '==', 'active').limit(500).get();
    const totals = { groupsChecked: groupsSnap.size, turnEmails: 0, upcomingReminders: 0, dueReminders: 0, overdueReminders: 0, pushSent: 0, failed: 0, chatMessagesDeleted: 0, chatGroupsPruned: 0 };
    const appUrl = getPataAppUrl(request);

    const claimMessage = async (ref) => {
      return adminDb.runTransaction(async (transaction) => {
        const snapshot = await transaction.get(ref);
        if (snapshot.exists) {
          const data = snapshot.data() || {};
          if (data.status === 'SENT') return false;
          const started = data.startedAt?.toDate ? data.startedAt.toDate().getTime() : Number(data.startedAt || 0);
          if (data.status === 'SENDING' && started && Date.now() - started < 20 * 60 * 1000) return false;
        }
        transaction.set(ref, {
          status: 'SENDING',
          startedAt: FieldValue.serverTimestamp(),
          attempts: FieldValue.increment(1),
        }, { merge: true });
        return true;
      });
    };

    const sendCotisationMessage = async ({ group, member, meta, title, body, dueAmount, penaltyDue, reminderType }) => {
      const reminderId = 'cotisation-' + group.id + '-' + meta.cycleKey + '-' + member.uid + '-' + reminderType;
      const reminderRef = adminDb.collection('cotisationReminderRuns').doc(reminderId);
      const claimed = await claimMessage(reminderRef);
      if (!claimed) return false;

      const userRef = adminDb.collection('users').doc(member.uid);
      let emailSent = false;
      let pushSent = 0;
      try {
        const userSnap = await userRef.get();
        const userData = userSnap.exists ? userSnap.data() : {};
        const personalized = personalizeNotification({ title, body, url: '/cotisations', tag: reminderId, source: 'cotisation' }, { displayName: userData.displayName || member.displayName || '' });

        // Les alertes de cotisation sont opérationnelles : elles ne réservent jamais
        // les quotas de rétention (2/jour) ni le quota non essentiel (3/jour).
        // Leur éventuel e-mail de secours reste soumis au plafond e-mail séparé (100/jour UTC).
        const recipientEmail = String(userData.email || member.email || '').trim();
        const pushResult = await sendPataPushToUser(userRef, personalized, appUrl, userData);
        pushSent = pushResult.fcmSent + pushResult.webPushSent;
        if (pushSent === 0 && userData.emailRemindersEnabled !== false && recipientEmail.includes('@')) {
          try {
            await sendScheduledNotificationEmail({
              to: recipientEmail,
              subject: title,
              html: cotisationDueEmail({
                name: userData.displayName || member.displayName,
                groupName: group.name,
                contributionAmount: group.contributionAmount,
                paidAmount: member.paid,
                remainingAmount: dueAmount,
                dueLabel: meta.dueAt,
                graceDays: group.graceDays,
                lateFeeLabel: penaltyDue > 0
                  ? cotisationPenaltyLabel(group) + ' — montant appliqué : ' + penaltyDue.toLocaleString('fr-FR') + ' FCFA'
                  : cotisationPenaltyLabel(group),
                overdue: String(reminderType || '').startsWith('overdue-week-'),
                upcoming: reminderType === 'upcoming',
              }),
              idempotencyKey: 'pata-' + reminderId,
            });
            emailSent = true;
          } catch (emailError) {
            console.warn('[PATA COTISATION EMAIL]', member.uid, emailError.message || emailError);
          }
        }
        await persistAutomaticNotificationDelivery(userRef, userData, reminderId, {
          title: personalized.title,
          body: personalized.body,
          target: '/cotisations',
          source: 'cotisation_reminder',
          categoryId: 'contribution',
          groupId: group.id,
        }, { date: today, pushSent, emailSent, priority: 88 });

        await reminderRef.set({
          status: 'SENT',
          emailSent,
          pushSent,
          completedAt: FieldValue.serverTimestamp(),
        }, { merge: true });
        return true;
      } catch (error) {
        await reminderRef.set({
          status: 'FAILED',
          error: String(error.message || error).slice(0, 300),
          failedAt: FieldValue.serverTimestamp(),
        }, { merge: true }).catch(() => {});
        throw error;
      }
    };

    for (const groupDoc of groupsSnap.docs) {
      const group = { id: groupDoc.id, ...groupDoc.data() };
      if (totals.chatMessagesDeleted < 500) {
        try {
          const expired = await groupDoc.ref.collection('chatMessages')
            .where('expiresAt', '<=', new Date())
            .limit(Math.min(50, 500 - totals.chatMessagesDeleted))
            .get();
          if (!expired.empty) {
            const cleanupBatch = adminDb.batch();
            expired.docs.forEach((document) => cleanupBatch.delete(document.ref));
            await cleanupBatch.commit();
            totals.chatMessagesDeleted += expired.size;
            totals.chatGroupsPruned += 1;
          }
        } catch (cleanupError) {
          totals.failed += 1;
          console.warn('[COTISATION CHAT CLEANUP]', group.id, cleanupError.message || cleanupError);
        }
      }
      if (!group.startedAt) continue;
      try {
        const meta = await resolveCurrentCotisationCycleMeta(groupDoc.ref, group, today);
        if (meta.notStarted) continue;
        const membersSnap = await groupDoc.ref.collection('members').orderBy('turnOrder', 'asc').limit(50).get();
        const members = membersSnap.docs
          .map((doc) => ({ uid: doc.id, ...doc.data() }))
          .filter((member) => member.active !== false)
          .sort((a, b) => Number(a.turnOrder) - Number(b.turnOrder));
        if (members.length < 2) continue;

        const beneficiary = members[meta.cycleIndex % members.length];
        const turnRef = groupDoc.ref.collection('turnNotifications').doc(meta.cycleKey);
        const claimed = await claimMessage(turnRef);
        if (claimed) {
          try {
            const beneficiaryUserRef = adminDb.collection('users').doc(beneficiary.uid);
            const beneficiaryUserSnap = await beneficiaryUserRef.get();
            const beneficiaryProfile = beneficiaryUserSnap.exists ? beneficiaryUserSnap.data() : {};
            const turnNotificationId = 'cotisation-turn-' + group.id + '-' + meta.cycleKey;
            const turnCopy = personalizeNotification({ title: 'C’est ton tour de recevoir la cotisation', body: 'Le groupe ' + group.name + ' t’a désigné comme bénéficiaire de cette période. Tu dois aussi verser ta propre contribution.', url: '/cotisations', tag: turnNotificationId, source: 'cotisation' }, { displayName: beneficiaryProfile.displayName || beneficiary.displayName || '' });
            await beneficiaryUserRef.collection('notifications').doc(turnNotificationId).set({ title: turnCopy.title, body: turnCopy.body, target: '/cotisations', source: 'cotisation', read: false, readAt: null, createdAt: FieldValue.serverTimestamp() }, { merge: true });
            const turnPush = await sendPataPushToUser(beneficiaryUserRef, turnCopy, appUrl, beneficiaryProfile);
            totals.pushSent += turnPush.fcmSent + turnPush.webPushSent;
            let emailSent = false;
            if (beneficiary.email && String(beneficiary.email).includes('@')) {
              await sendPataEmail({
                to: beneficiary.email,
                subject: 'Ton tour est arrivé dans « ' + String(group.name || 'ta cotisation') + ' »',
                html: cotisationTurnEmail({
                  name: beneficiary.displayName,
                  groupName: group.name,
                  frequency: cotisationFrequencyLabel(group.frequency),
                  position: Number(beneficiary.turnOrder) || meta.cycleIndex + 1,
                  contributionAmount: group.contributionAmount,
                  totalAmount: cotisationMoney(group.contributionAmount) * members.length,
                  dueLabel: meta.dueAt,
                  isMyTurn: true,
                }),
                idempotencyKey: 'pata-cotisation-turn-' + group.id + '-' + meta.cycleKey + '-' + beneficiary.uid,
              });
              emailSent = true;
              totals.turnEmails += 1;
            }
            await turnRef.set({
              status: 'SENT', beneficiaryUid: beneficiary.uid, emailSent,
              sentAt: FieldValue.serverTimestamp(),
            }, { merge: true });
          } catch (emailError) {
            await turnRef.set({ status: 'FAILED', error: String(emailError.message || emailError).slice(0, 300) }, { merge: true });
            throw emailError;
          }
        }

        const cycleRef = groupDoc.ref.collection('cycles').doc(meta.cycleKey);
        const [cycleSnap, contributionsSnap] = await Promise.all([
          cycleRef.get(),
          cycleRef.collection('contributions').limit(50).get(),
        ]);
        const contributions = new Map(contributionsSnap.docs.map((doc) => [doc.id, doc.data()]));
        const dueTimestamp = Date.parse(String(meta.dueAt || '') + 'T00:00:00Z');
        if (!Number.isFinite(dueTimestamp)) continue;
        const upcomingDate = new Date(dueTimestamp - 3 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
        const isUpcomingDay = today === upcomingDate;
        const isDueDay = today === meta.dueAt;
        const graceEnd = cotisationAddDays(meta.dueAt, cotisationMoney(group.graceDays));
        const isOverdueDay = today > graceEnd;
        const overdueDays = isOverdueDay
          ? Math.max(1, Math.floor((Date.parse(today + 'T00:00:00Z') - Date.parse(graceEnd + 'T00:00:00Z')) / 86400000))
          : 0;
        if (!isUpcomingDay && !isDueDay && !isOverdueDay) continue;

        const expectedPrincipal = cotisationMoney(group.contributionAmount);
        for (const member of members) {
          const contribution = contributions.get(member.uid) || {};
          const paid = cotisationMoney(contribution.amount);
          const remaining = Math.max(0, expectedPrincipal - paid);
          if (!remaining) continue;
          const penaltyDue = isOverdueDay && !cotisationMoney(contribution.penaltyPaid) ? cotisationLateFee(group) : 0;
          const overdueWeek = isOverdueDay ? Math.floor((overdueDays - 1) / 7) + 1 : 0;
          const reminderType = isOverdueDay ? 'overdue-week-' + overdueWeek : isDueDay ? 'due' : 'upcoming';
          const title = isOverdueDay
            ? 'Délai de grâce terminé — cotisation à régulariser'
            : isDueDay
              ? 'La date limite de ta cotisation est arrivée'
              : 'Ta cotisation arrive à échéance dans 3 jours';
          const body = isOverdueDay
            ? 'Il te reste ' + remaining.toLocaleString('fr-FR') + ' FCFA à verser dans « ' + group.name + ' ». Le délai de grâce est terminé depuis ' + overdueDays + ' jour(s). La règle du groupe prévoit une majoration de ' + penaltyDue.toLocaleString('fr-FR') + ' FCFA, le cas échéant.'
            : isDueDay
              ? 'La date limite de paiement de « ' + group.name + ' » est aujourd’hui. Il te reste ' + remaining.toLocaleString('fr-FR') + ' FCFA à verser. Tu peux cotiser en plusieurs fois dans Pata.'
              : 'La date limite de paiement de « ' + group.name + ' » est prévue le ' + meta.dueAt + '. Il te reste ' + remaining.toLocaleString('fr-FR') + ' FCFA à verser. Prévois ton versement dans Pata.';
          const sent = await sendCotisationMessage({
            group, member, meta, title, body,
            dueAmount: remaining, penaltyDue, reminderType,
          });
          if (sent) {
            if (isOverdueDay) totals.overdueReminders += 1;
            else if (isDueDay) totals.dueReminders += 1;
            else totals.upcomingReminders += 1;
          }
        }
      } catch (error) {
        totals.failed += 1;
        console.error('[COTISATION SCHEDULER]', group.id, error.message || error);
      }
    }

    return NextResponse.json({ success: true, date: today, ...totals });
  } catch (error) {
    console.error('[CRON] Cotisations:', error.message || error);
    return errorResponse(error.message || 'Le rappel quotidien des cotisations a échoué.', 500);
  }
}

async function handleCotisationPay(request) {
  try {
    const { uid } = await authenticate(request);
    const body = await request.json();
    const groupId = String(body.groupId || '').trim().slice(0, 150);
    const amount = Math.round(Number(body.amount));
    if (!groupId || groupId.includes('/')) return errorResponse('Groupe invalide.', 400);
    if (!Number.isSafeInteger(amount) || amount < 100 || amount % 100 !== 0) return errorResponse('Chaque versement doit être d’au moins 100 FCFA et par multiples de 100.', 400);

    const groupRef = adminDb.collection('cotisationGroups').doc(groupId);
    const memberRef = groupRef.collection('members').doc(uid);
    const userRef = adminDb.collection('users').doc(uid);
    const [groupSnap, memberSnap, userSnap] = await Promise.all([groupRef.get(), memberRef.get(), userRef.get()]);
    if (!groupSnap.exists || !memberSnap.exists || !userSnap.exists) return errorResponse('Tu ne fais pas partie de ce groupe.', 403);
    const group = groupSnap.data() || {};
    if (group.status !== 'active') return errorResponse('Ce groupe n’accepte plus de versements.', 409);
    if (!group.startedAt) return errorResponse('Le chef du groupe doit d’abord lancer la cotisation après l’adhésion de tous les participants prévus.', 409);
    const meta = await resolveCurrentCotisationCycleMeta(groupRef, group);
    if (meta.notStarted) return errorResponse('Les cotisations commencent le ' + meta.startDate + '.', 409);
    const cycleRef = groupRef.collection('cycles').doc(meta.cycleKey);
    const contributionRef = cycleRef.collection('contributions').doc(uid);
    const [membersSnap, cycleInitialSnap, contributionInitialSnap] = await Promise.all([
      groupRef.collection('members').where('active', '==', true).get(), cycleRef.get(), contributionRef.get(),
    ]);
    const expectedMembers = cotisationExpectedMembers(group, group.memberCount);
    if (membersSnap.size < 2 || membersSnap.size !== expectedMembers) return errorResponse('Le groupe doit être complet et lancé avant les versements.', 409);
    const members = membersSnap.docs.map((doc) => ({ uid: doc.id, ...doc.data() })).sort((a, b) => Number(a.turnOrder) - Number(b.turnOrder));
    const beneficiary = members[meta.cycleIndex % members.length];
    const cycleInitial = cycleInitialSnap.exists ? cycleInitialSnap.data() || {} : {};
    const payoutDestination = cycleInitial.payoutDestination || beneficiary?.payoutDestination;
    if (!payoutDestination) return errorResponse('Le bénéficiaire de ce tour doit enregistrer sa destination de réception avant les versements.', 409);
    const basePotTarget = cotisationMoney(cycleInitial.baseTargetAmount || cycleInitial.targetAmount)
      || cotisationMoney(group.contributionAmount) * members.length;
    const payoutQuote = await calculateWithdrawalReserve(basePotTarget, payoutDestination);
    const payoutReserveTargetXAF = Math.max(0, Number(cycleInitial.payoutReserveTargetXAF) || payoutQuote.providerFeeXAF);

    const reservationId = randomBytes(18).toString('hex');
    const reservation = await adminDb.runTransaction(async (transaction) => {
      const [freshGroup, freshMember, cycleSnap, contributionSnap, freshUser, freshMembers] = await Promise.all([
        transaction.get(groupRef), transaction.get(memberRef), transaction.get(cycleRef),
        transaction.get(contributionRef), transaction.get(userRef),
        transaction.get(groupRef.collection('members').where('active', '==', true)),
      ]);
      if (!freshGroup.exists || !freshMember.exists || !freshUser.exists) throw new Error('Groupe ou profil utilisateur introuvable.');
      const fresh = freshGroup.data();
      if (fresh.status !== 'active') throw new Error('Ce groupe n’accepte plus de versements.');
      if (!fresh.startedAt) throw new Error('Le chef du groupe doit d’abord lancer la cotisation.');
      const freshMeta = await resolveCurrentCotisationCycleMeta(groupRef, fresh, cotisationToday(), transaction);
      if (freshMeta.notStarted) throw new Error('Les cotisations commencent le ' + freshMeta.startDate + '.');
      if (freshMeta.cycleKey !== meta.cycleKey) throw new Error('Le tour de cotisation a changé. Actualise la page puis réessaie.');
      const cycleData = cycleSnap.data() || {};
      if ((cycleData.status || 'OPEN') !== 'OPEN') throw new Error('Cette période est déjà entièrement financée ou en cours de retrait.');
      const activeMembers = freshMembers.docs.map((doc) => ({ uid: doc.id, ...doc.data() })).sort((a, b) => Number(a.turnOrder) - Number(b.turnOrder));
      if (activeMembers.length !== expectedMembers) throw new Error('Le nombre de participants a changé. Actualise la page.');
      const currentBeneficiary = activeMembers[freshMeta.cycleIndex % activeMembers.length];
      if (!currentBeneficiary?.payoutDestination || currentBeneficiary.uid !== beneficiary.uid) throw new Error('La destination de réception du bénéficiaire a changé. Actualise la page.');
      const member = freshMember.data();
      if (member.pendingPaymentId) throw new Error('Un paiement est déjà en attente pour cette période. Termine-le ou vérifie son statut avant d’en ouvrir un autre.');
      const contributionAmount = cotisationMoney(fresh.contributionAmount);
      const contribution = contributionSnap.data() || {};
      const paid = cotisationMoney(contribution.amount);
      const due = Math.max(0, contributionAmount - paid);
      if (amount > due) throw new Error('Il reste ' + due.toLocaleString('fr-FR') + ' FCFA à verser pour ta part de ce cycle.');
      const penaltyAmount = due > 0 && !cotisationMoney(contribution.penaltyPaid) && cotisationIsLate(fresh, freshMeta)
        ? cotisationLateFee(fresh) : 0;
      const feeBaseAmount = amount + penaltyAmount;
      const pataFee = calculateServiceFee(feeBaseAmount, 0.02);
      const currentTotalCollected = cotisationMoney(cycleData.totalCollected);
      const cycleTarget = cotisationMoney(cycleData.targetAmount) || basePotTarget;
      const reserveTarget = Math.max(0, Number(cycleData.payoutReserveTargetXAF) || payoutReserveTargetXAF);
      const reserveCollected = Math.max(0, Number(cycleData.payoutReserveCollectedXAF) || 0);
      const reserveRemaining = Math.max(0, reserveTarget - reserveCollected);
      const baseRemaining = Math.max(0, cycleTarget - currentTotalCollected);
      const payoutReserveShareXAF = feeBaseAmount >= baseRemaining
        ? reserveRemaining
        : Math.min(reserveRemaining, Math.floor(reserveTarget * feeBaseAmount / Math.max(1, cycleTarget)));
      const baseNetXAF = feeBaseAmount + pataFee + payoutReserveShareXAF;
      const countryCode = String(body.countryCode || 'CM').trim().toUpperCase();
      const provider = getPaymentProviderForCountry(countryCode);
      const payinRate = provider === 'FAPSHI' ? 3 : provider === 'ASHTECH' ? Number(getAshtechPaymentFeeRates(countryCode)?.payin) : null;
      const paymentProviderFeeXAF = provider === 'SASPAY' ? 0 : Math.round(baseNetXAF * Number(payinRate) / 100);
      if (provider !== 'SASPAY' && !Number.isFinite(payinRate)) throw new Error('Les frais d’encaissement de ce pays ne sont pas configurés.');
      const grossAmountXAF = baseNetXAF + paymentProviderFeeXAF;
      if (cotisationMoney(cycleData.targetAmount || cycleData.baseTargetAmount) + penaltyAmount > 500000) {
        throw new Error('Cette majoration ferait dépasser la limite autorisée de retrait de 500 000 FCFA.');
      }
      transaction.update(memberRef, {
        pendingPaymentId: reservationId, pendingPaymentAmount: amount + penaltyAmount,
        pendingPaymentAt: FieldValue.serverTimestamp(), pendingPaymentTransId: null,
      });
      transaction.set(cycleRef, {
        payoutDestination,
        payoutProvider: payoutQuote.destination.provider,
        payoutReserveTargetXAF: reserveTarget,
        payoutReserveBaseAmountXAF: basePotTarget,
        updatedAt: FieldValue.serverTimestamp(),
      }, { merge: true });
      return {
        group: fresh, user: freshUser.data(), due, penaltyAmount, pataFee,
        payoutReserveShareXAF, payoutReserveTargetXAF: reserveTarget,
        payoutDestination, payoutQuote, baseNetXAF, grossAmountXAF, paymentProviderFeeXAF,
        provider, countryCode, meta: freshMeta,
      };
    });

    const userData = reservation.user;
    const commonPayment = {
      groupId, reservationId, amount, penaltyAmount: reservation.penaltyAmount,
      fee: reservation.pataFee, pataFee: reservation.pataFee,
      payoutReserveXAF: reservation.payoutReserveShareXAF,
      payoutReserveTargetXAF: reservation.payoutReserveTargetXAF,
      payoutDestination: reservation.payoutDestination,
      payoutProvider: reservation.payoutQuote.destination.provider,
      paymentProviderFee: reservation.paymentProviderFeeXAF,
      grossAmountXAF: reservation.grossAmountXAF,
      payoutRequestAmountLocal: reservation.payoutQuote.payoutRequestAmountLocal,
      payoutCurrency: reservation.payoutQuote.payoutCurrency,
      pataRevenue: reservation.pataFee,
      cycleKey: reservation.meta.cycleKey, cycleIndex: reservation.meta.cycleIndex,
      cycleStartDate: reservation.meta.startDate, dueAt: reservation.meta.dueAt,
      groupName: reservation.group.name || 'Cotisation', displayName: userData.displayName || 'Membre',
    };
    const createCotisationRecord = async (reference, extra = {}) => {
      await adminDb.collection('cotisationPayments').doc(reference).create({
        transId: reference, ...commonPayment,
        grossAmount: Number(commonPayment.grossAmountXAF) || 0,
        method: reservation.provider.toLowerCase(),
        provider: reservation.provider, status: 'PENDING', checkoutUrl: null,
        createdAt: FieldValue.serverTimestamp(), ...extra,
      });
      await adminDb.runTransaction(async (transaction) => {
        const freshMember = await transaction.get(memberRef);
        if (freshMember.exists && freshMember.data()?.pendingPaymentId === reservationId) {
          transaction.update(memberRef, { pendingPaymentTransId: reference });
        }
      });
    };

    try {
      if (reservation.provider === 'SASPAY') {
        const selected = await createSasPayPayment(request, {
          uid, kind: 'cotisation', amountXAF: reservation.baseNetXAF,
          countryCode: reservation.countryCode, currency: body.currency,
          operator: body.operator, operatorCode: body.operatorCode, phone: body.phone,
          details: {
            ...commonPayment,
            pataFeeXAF: reservation.pataFee,
            description: 'Cotisation Pata · ' + String(reservation.group.name || 'Groupe').slice(0, 60),
          },
          onPrepared: async (reference, record) => createCotisationRecord(reference, {
            saspayRequestedAmountLocal: record.requestedAmountLocal,
            providerPayinFeeLocal: record.providerPayinFeeLocal,
            paymentProviderFee: Number(record.providerPayinFeeXAF) || 0,
            chargedAmountLocal: record.chargedAmountLocal,
          }),
        });
        await adminDb.collection('cotisationPayments').doc(selected.reference).set({
          checkoutUrl: selected.checkoutUrl || null,
          paymentCountryCode: reservation.countryCode,
          paymentCurrency: selected.currency || body.currency,
        }, { merge: true });
        return NextResponse.json({
          ...selected, amount, penaltyAmount: reservation.penaltyAmount,
          fee: reservation.pataFee, pataFee: reservation.pataFee,
          payoutReserveXAF: reservation.payoutReserveShareXAF,
          grossAmount: selected.grossAmount, paymentProvider: 'SASPAY',
        });
      }

      if (reservation.provider === 'ASHTECH') {
        const selected = await createAshtechPayment(request, {
          uid, kind: 'cotisation', amountXAF: reservation.grossAmountXAF,
          countryCode: reservation.countryCode, currency: body.currency,
          operator: body.operator, phone: body.phone,
          details: { ...commonPayment, paymentProviderFee: reservation.paymentProviderFeeXAF },
          onPrepared: async (reference) => createCotisationRecord(reference),
        });
        await adminDb.collection('cotisationPayments').doc(selected.reference).set({
          checkoutUrl: selected.waveUrl || null, ussdCode: selected.ussdCode || null,
          paymentCountryCode: reservation.countryCode, paymentCurrency: selected.currency,
        }, { merge: true });
        return NextResponse.json({
          ...selected, amount, penaltyAmount: reservation.penaltyAmount,
          fee: reservation.pataFee, pataFee: reservation.pataFee,
          payoutReserveXAF: reservation.payoutReserveShareXAF,
          grossAmount: reservation.grossAmountXAF, paymentProvider: 'ASHTECH',
        });
      }

      const apiUser = process.env.FAPSHI_API_USER;
      const apiKey = process.env.FAPSHI_SECRET_KEY;
      if (!apiUser || !apiKey) throw new Error('Le service de paiement est momentanément indisponible.');
      const payload = buildFapshiInitiatePayload({
        amount: reservation.grossAmountXAF, email: userData.email || '', userId: uid,
        externalId: reservationId, redirectUrl: getPataAppUrl(request) + '/cotisations',
        message: 'Cotisation Pata — ' + String(reservation.group.name || 'Groupe').slice(0, 60),
      });
      const response = await fetch('https://live.fapshi.com/initiate-pay', {
        method: 'POST', headers: { 'Content-Type': 'application/json', apiuser: apiUser, apikey: apiKey },
        body: JSON.stringify(payload), signal: AbortSignal.timeout(20000),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.message || 'Le paiement n’a pas été accepté. Réessaie ou contacte le support.');
      const checkoutUrl = data.data?.url || data.link || data.url;
      const transId = data.transId || data.data?.transId;
      if (!checkoutUrl || !transId) throw new Error('Le lien de paiement n’a pas pu être créé. Réessaie plus tard.');
      await createCotisationRecord(transId, { checkoutUrl, method: 'fapshi', provider: 'FAPSHI', externalId: reservationId });
      return NextResponse.json({
        success: true, checkoutUrl, transId, amount, penaltyAmount: reservation.penaltyAmount,
        fee: reservation.pataFee, pataFee: reservation.pataFee,
        payoutReserveXAF: reservation.payoutReserveShareXAF,
        paymentProviderFee: reservation.paymentProviderFeeXAF,
        grossAmount: reservation.grossAmountXAF, paymentProvider: 'FAPSHI',
      });
    } catch (error) {
      await releaseCotisationReservation(groupId, uid, reservationId, error.message || 'Paiement non initialisé.').catch(() => {});
      throw error;
    }
  } catch (error) { return errorResponse(error.message || 'Impossible de démarrer le paiement.', 502); }
}

async function handleCotisationWithdrawalRequest(request) {
  try {
    const { uid } = await authenticate(request);
    const body = await request.json().catch(() => ({}));
    const groupId = String(body.groupId || '').trim().slice(0, 150);
    if (!groupId || groupId.includes('/')) return errorResponse('Groupe invalide.', 400);
    const groupRef = adminDb.collection('cotisationGroups').doc(groupId);
    const membersQuery = groupRef.collection('members').where('active', '==', true);
    const requestRef = adminDb.collection('withdrawalRequests').doc();
    const result = await adminDb.runTransaction(async (transaction) => {
      const groupSnap = await transaction.get(groupRef);
      if (!groupSnap.exists) throw new Error('Groupe introuvable.');
      const group = groupSnap.data();
      const meta = await resolveCurrentCotisationCycleMeta(groupRef, group, cotisationToday(), transaction);
      if (meta.notStarted) throw new Error('La période de cotisation n’a pas encore commencé.');
      const cycleRef = groupRef.collection('cycles').doc(meta.cycleKey);
      const userRef = adminDb.collection('users').doc(uid);
      const [membersSnap, cycleSnap, userSnap, memberSnap] = await Promise.all([
        transaction.get(membersQuery), transaction.get(cycleRef), transaction.get(userRef),
        transaction.get(groupRef.collection('members').doc(uid)),
      ]);
      if (!memberSnap.exists || !userSnap.exists) throw new Error('Tu ne fais pas partie de ce groupe.');
      const members = membersSnap.docs.map((doc) => ({ uid: doc.id, ...doc.data() })).sort((a, b) => Number(a.turnOrder) - Number(b.turnOrder));
      const beneficiary = members.length ? members[meta.cycleIndex % members.length] : null;
      if (members.length < 2) throw new Error('Le groupe doit compter au moins deux membres avant un retrait.');
      if (!beneficiary || beneficiary.uid !== uid) throw new Error('Ce n’est pas encore ton tour de recevoir la cotisation.');
      const cycle = cycleSnap.data() || {};
      const target = cotisationMoney(cycle.targetAmount) || cotisationMoney(group.contributionAmount) * members.length;
      const collected = cotisationMoney(cycle.totalCollected);
      if (collected < target) throw new Error('Tous les membres doivent avoir terminé leur cotisation avant le retrait.');
      if (!['READY', 'OPEN'].includes(cycle.status || 'OPEN')) throw new Error('Une demande de retrait est déjà en cours ou ce cycle est terminé.');
      const payoutDestination = cycle.payoutDestination || beneficiary.payoutDestination || body.destination || null;
      if (!payoutDestination) throw new Error('Enregistre d’abord le pays, le réseau et le numéro sur lesquels tu souhaites recevoir ton tour.');
      const user = userSnap.data();
      if (collected < 100 || collected > 500000) throw new Error('Le montant du retrait doit être compris entre 100 et 500 000 FCFA.');
      transaction.create(requestRef, {
        withdrawalType: 'cotisation', userId: uid, email: user.email || '',
        displayName: user.displayName || beneficiary.displayName || 'Membre',
        phone: payoutDestination.phone || '', medium: payoutDestination.medium || payoutDestination.operator,
        countryCode: payoutDestination.countryCode, currency: payoutDestination.currency,
        operator: payoutDestination.operator, operatorCode: payoutDestination.operatorCode,
        payoutDestination, payoutProvider: payoutDestination.provider || getPaymentProviderForCountry(payoutDestination.countryCode),
        groupId, cycleKey: meta.cycleKey, goalName: 'Cotisation · ' + (group.name || 'Groupe'),
        grossAmount: collected, debtDeduction: 0, cancellationPenalty: 0, platformFee: 0,
        amount: collected, currency: payoutDestination.currency || 'XAF',
        status: 'PENDING_REVIEW', createdAt: FieldValue.serverTimestamp(),
      });
      transaction.set(cycleRef, {
        cycleKey: meta.cycleKey, cycleIndex: meta.cycleIndex, startDate: meta.startDate, dueAt: meta.dueAt,
        targetAmount: target, totalCollected: collected, status: 'PENDING_REVIEW',
        withdrawalRequestId: requestRef.id, updatedAt: FieldValue.serverTimestamp(),
      }, { merge: true });
      return {
        amount: collected, requestId: requestRef.id,
        user: { email: user.email || '', displayName: user.displayName || beneficiary.displayName || 'Membre' },
        groupName: group.name || 'Groupe', payoutDestination,
        payoutReserveTargetXAF: Math.max(0, Number(cycle.payoutReserveTargetXAF) || 0),
        payoutReserveCollectedXAF: Math.max(0, Number(cycle.payoutReserveCollectedXAF) || 0),
        cycleRef,
      };
    });

    let payoutQuote;
    try {
      payoutQuote = await calculateWithdrawalReserve(result.amount, result.payoutDestination);
      const reserveShortfall = Math.max(0, payoutQuote.providerFeeXAF - result.payoutReserveCollectedXAF);
      if (result.payoutReserveTargetXAF > 0 && reserveShortfall > 1) {
        throw new Error('La réserve destinée aux frais de retrait est incomplète. Contacte le chef du groupe ou l’assistance avant de demander le transfert.');
      }
      await requestRef.set({
        payoutProvider: payoutQuote.destination.provider,
        payoutDestination: payoutQuote.destination,
        payoutRequestAmountLocal: payoutQuote.payoutRequestAmountLocal,
        payoutCurrency: payoutQuote.payoutCurrency,
        payoutFeeXAF: payoutQuote.providerFeeXAF,
        payoutFeeReserveXAF: result.payoutReserveCollectedXAF,
        payoutFeeShortfallXAF: reserveShortfall,
        payoutReserveUnderfunded: result.payoutReserveTargetXAF === 0 && payoutQuote.providerFeeXAF > 0,
        payoutFeeMode: payoutQuote.payoutFeeMode || null,
        payoutRateXafToLocal: payoutQuote.rateXafToLocal || 1,
      }, { merge: true });
    } catch (quoteError) {
      await adminDb.runTransaction(async (transaction) => {
        const [cycleSnap, reqSnap] = await Promise.all([transaction.get(result.cycleRef), transaction.get(requestRef)]);
        if (reqSnap.exists && cycleSnap.exists && cycleSnap.data()?.withdrawalRequestId === result.requestId) {
          transaction.delete(requestRef);
          const cycle = cycleSnap.data() || {};
          const stillFunded = cotisationMoney(cycle.totalCollected) >= cotisationMoney(cycle.targetAmount);
          transaction.set(result.cycleRef, {
            status: stillFunded ? 'READY' : 'OPEN', withdrawalRequestId: null,
            updatedAt: FieldValue.serverTimestamp(),
          }, { merge: true });
        }
      }).catch(() => {});
      throw quoteError;
    }

    const mailData = {
      ...result.user, amount: result.amount, goalName: 'Cotisation · ' + result.groupName,
      requestId: result.requestId, withdrawalType: 'cotisation',
    };
    await cotisationSendWithdrawalEmail(mailData, 'received');
    await adminDb.collection('users').doc(uid).collection('notifications').doc('withdrawal-' + result.requestId).set({
      title: 'Demande de retrait reçue',
      body: 'Ta demande de retrait de ' + result.amount.toLocaleString('fr-FR') + ' FCFA a été reçue et attend la validation de l’administration.',
      target: '/cotisations', read: false, readAt: null, createdAt: FieldValue.serverTimestamp(),
    }, { merge: true });
    return NextResponse.json({
      success: true, amount: result.amount, requestId: result.requestId,
      message: 'Ta demande de retrait a été reçue et sera vérifiée avant le transfert.',
    });
  } catch (error) { return errorResponse(error.message || 'Impossible de demander ce retrait.', 400); }
}

async function handleUserWithdrawalHistory(request) {
  try {
    const { uid } = await authenticate(request);
    const snapshot = await adminDb.collection('withdrawalRequests').where('userId', '==', uid).limit(100).get();
    const withdrawals = snapshot.docs.map((doc) => ({ id: doc.id, ...serializeAdminValue(doc.data()) }))
      .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
    return NextResponse.json({ success: true, withdrawals });
  } catch (error) { return errorResponse(error.message || 'Impossible de charger l’historique des retraits.', 401); }
}

async function handleDebtDueDate(request) {
  try {
    const { uid } = await authenticate(request);
    const body = await request.json();
    const debtId = String(body.debtId || '').trim().slice(0, 150);
    const dueDate = String(body.dueDate || '').trim();
    if (!debtId || debtId.includes('/')) return errorResponse('Dette ou prêt introuvable.', 400);
    if (dueDate && !/^\d{4}-\d{2}-\d{2}$/.test(dueDate)) return errorResponse('La date d’échéance est invalide.', 400);
    if (dueDate) {
      const parsed = new Date(dueDate + 'T00:00:00.000Z');
      if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== dueDate) return errorResponse('La date d’échéance est invalide.', 400);
    }
    const userRef = adminDb.collection('users').doc(uid);
    const debtRef = userRef.collection('debts').doc(debtId);
    const initial = await debtRef.get();
    if (!initial.exists) return errorResponse('Dette ou prêt introuvable.', 404);
    const initialData = initial.data() || {};
    const transactionId = String(initialData.transactionId || '');
    const transactionCollection = initialData.type === 'owed_to_me' ? 'expenses' : 'incomes';
    const transactionRef = transactionId && !transactionId.includes('/')
      ? userRef.collection(transactionCollection).doc(transactionId) : null;
    const result = await adminDb.runTransaction(async (transaction) => {
      const reads = [transaction.get(debtRef)];
      if (transactionRef) reads.push(transaction.get(transactionRef));
      const snapshots = await Promise.all(reads);
      const debtSnapshot = snapshots[0];
      const rowSnapshot = transactionRef ? snapshots[1] : null;
      if (!debtSnapshot.exists) throw new Error('Dette ou prêt introuvable.');
      const debt = debtSnapshot.data() || {};
      if (debt.status === 'paid' || debt.status === 'cancelled') throw new Error('Une dette soldée ou annulée ne peut plus recevoir d’échéance.');
      const today = getDoualaToday();
      let status = debt.status || 'active';
      if (dueDate && dueDate < today) status = 'late';
      else if (status === 'late') status = Number(debt.remaining) < Number(debt.amount) ? 'partial' : 'active';
      transaction.update(debtRef, {
        dueDate: dueDate || null,
        pendingDetails: !dueDate,
        status,
        lastDetailsReminderAt: FieldValue.delete(),
        lastReminderKey: FieldValue.delete(),
        pendingRetentionReminderKey: FieldValue.delete(),
        pendingRetentionReminderTitle: FieldValue.delete(),
        pendingRetentionReminderBody: FieldValue.delete(),
        pendingRetentionReminderTarget: FieldValue.delete(),
        pendingRetentionReminderDate: FieldValue.delete(),
        updatedAt: FieldValue.serverTimestamp(),
      });
      if (transactionRef && rowSnapshot?.exists) transaction.update(transactionRef, {
        dueDate: dueDate || null,
        pendingDetails: !dueDate,
        updatedAt: FieldValue.serverTimestamp(),
      });
      return { debtId, dueDate: dueDate || null, status, pendingDetails: !dueDate };
    });
    return NextResponse.json({ success: true, ...result });
  } catch (error) {
    return errorResponse(error.message || 'Impossible d’enregistrer l’échéance.', 400);
  }
}

async function handleDeleteDebt(request) {
  try {
    const { uid } = await authenticate(request);
    const body = await request.json();
    if (body.confirm !== true) return errorResponse('Confirme la suppression de cette dette ou de ce prêt.', 400);
    const result = await deleteDebtForUser(uid, body.debtId || body.id);
    return NextResponse.json(result);
  } catch (error) {
    const message = error.message || 'Impossible de supprimer cette dette ou ce prêt.';
    const status = /introuvable/i.test(message) ? 404
      : /remboursement|rembours|synchronis|liaison|financé|finance|confirmation|historique|écriture liée|ecriture liee/i.test(message) ? 409 : 400;
    return errorResponse(message, status);
  }
}

async function handleDebtRepayments(request) {
  try {
    const { uid } = await authenticate(request);
    const url = new URL(request.url);
    const debtId = String(url.searchParams.get('id') || '').trim().slice(0, 150);
    if (!debtId || debtId.includes('/')) return errorResponse('Identifiant de dette invalide.', 400);
    const debtRef = adminDb.collection('users').doc(uid).collection('debts').doc(debtId);
    const debtSnap = await debtRef.get();
    if (!debtSnap.exists) return errorResponse('Dette introuvable.', 404);
    const snapshot = await debtRef.collection('repayments').orderBy('date', 'desc').limit(100).get();
    return NextResponse.json({
      success: true,
      repayments: snapshot.docs.map((document) => ({ id: document.id, ...serializeAdminValue(document.data()) })),
    });
  } catch (error) {
    return errorResponse(error.message || 'Impossible de charger les remboursements.', 401);
  }
}

/* ═══════════════════ ROUTEUR PRINCIPAL ═══════════════════ */


/* ═══════════════════ FACTURES RÉCURRENTES ═══════════════════ */

const PATA_BILL_TYPES = new Set(['electricity', 'water', 'rent', 'television', 'internet', 'telephone', 'taxes', 'insurance', 'school', 'subscription', 'other']);
const PATA_BILL_FREQUENCIES = new Set(['weekly', 'monthly', 'quarterly', 'yearly', 'once']);
const PATA_BILL_REMINDERS = new Set([0, 1, 3, 7, 14]);
const PATA_BILL_EXPENSE_CATEGORIES = new Set(['food', 'transport', 'housing', 'internet', 'health', 'leisure', 'gift_donation', 'contribution', 'other']);

function isValidPataBillImageUrl(value) {
  try {
    const url = new URL(String(value || ''));
    return url.protocol === 'https:' && url.hostname === 'res.cloudinary.com'
      && url.pathname.startsWith('/do83voiqy/image/upload/');
  } catch {
    return false;
  }
}

function normalizePataBill(body, previous = {}) {
  const name = String(body.name === undefined ? previous.name || '' : body.name).trim().slice(0, 100);
  const billType = String(body.billType === undefined ? previous.billType || 'other' : body.billType).trim();
  const rawAmount = body.amount === undefined ? previous.amount : body.amount;
  const amount = rawAmount === '' || rawAmount == null ? 0 : Math.round(Number(rawAmount));
  const isVariable = body.isVariable === undefined ? previous.isVariable === true : body.isVariable === true;
  const frequency = String(body.frequency === undefined ? previous.frequency || 'monthly' : body.frequency).trim();
  const nextDueDate = String(body.nextDueDate === undefined ? previous.nextDueDate || '' : body.nextDueDate).trim();
  const dueDay = nextDueDate ? Number(body.dueDay === undefined ? previous.dueDay || nextDueDate.slice(8, 10) : body.dueDay) : null;
  const reminderDaysBefore = Number(body.reminderDaysBefore === undefined ? previous.reminderDaysBefore ?? 3 : body.reminderDaysBefore);
  const expenseCategoryId = String(body.expenseCategoryId === undefined ? previous.expenseCategoryId || 'other' : body.expenseCategoryId).trim();
  const imageUrl = String(body.imageUrl === undefined ? previous.imageUrl || '' : body.imageUrl).trim();
  if (imageUrl && !isValidPataBillImageUrl(imageUrl)) throw new Error('La photo de cette facture n’est pas hébergée sur le service sécurisé de Pata.');
  if (!name) throw new Error('Donne un nom à cette facture.');
  if (!PATA_BILL_TYPES.has(billType)) throw new Error('Choisis un type de facture valide.');
  if (!Number.isSafeInteger(amount) || amount < 0 || amount > 1000000000 || (!isVariable && amount <= 0)) {
    throw new Error('Indique un montant estimé valide ou active le montant variable.');
  }
  if (!PATA_BILL_FREQUENCIES.has(frequency)) throw new Error('Choisis une fréquence de paiement valide.');
  if (nextDueDate) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(nextDueDate)) throw new Error('La date de paiement est invalide.');
    const parsedDate = new Date(nextDueDate + 'T00:00:00Z');
    if (Number.isNaN(parsedDate.getTime()) || parsedDate.toISOString().slice(0, 10) !== nextDueDate) throw new Error('La date de paiement est invalide.');
    if (!Number.isInteger(dueDay) || dueDay < 1 || dueDay > 31) throw new Error('Le jour de paiement doit être compris entre 1 et 31.');
  } else if (previous.pendingDetails !== true && body.allowIncomplete !== true) {
    throw new Error('Indique la prochaine date de paiement.');
  }
  if (!PATA_BILL_REMINDERS.has(reminderDaysBefore)) throw new Error('Choisis un délai de rappel valide.');
  if (!PATA_BILL_EXPENSE_CATEGORIES.has(expenseCategoryId)) throw new Error('Choisis une catégorie de dépense valide.');
  return {
    name, billType, amount, isVariable, frequency, nextDueDate, dueDay,
    pendingDetails: !nextDueDate || body.frequencyPending === true,
    frequencyPending: body.frequencyPending === true,
    reminderDaysBefore, expenseCategoryId,
    providerName: String(body.providerName === undefined ? previous.providerName || '' : body.providerName).trim().slice(0, 100),
    accountReference: String(body.accountReference === undefined ? previous.accountReference || '' : body.accountReference).trim().slice(0, 100),
    imageUrl,
    note: String(body.note === undefined ? previous.note || '' : body.note).trim().slice(0, 250),
    active: body.active === undefined ? previous.active !== false : body.active !== false,
  };
}

function getNextPataBillDate(currentDate, frequency, dueDay) {
  if (frequency === 'once') return null;
  const parts = String(currentDate).split('-').map(Number);
  if (parts.length !== 3 || parts.some((part) => !Number.isInteger(part))) throw new Error('Date de facture invalide.');
  const [year, month, day] = parts;
  if (frequency === 'weekly') {
    const next = new Date(Date.UTC(year, month - 1, day + 7));
    return next.toISOString().slice(0, 10);
  }
  const monthStep = frequency === 'quarterly' ? 3 : frequency === 'yearly' ? 12 : 1;
  const firstDay = new Date(Date.UTC(year, month - 1 + monthStep, 1));
  const targetYear = firstDay.getUTCFullYear();
  const targetMonth = firstDay.getUTCMonth();
  const lastDay = new Date(Date.UTC(targetYear, targetMonth + 1, 0)).getUTCDate();
  const targetDay = Math.min(Math.max(1, Number(dueDay) || day), lastDay);
  return [
    targetYear,
    String(targetMonth + 1).padStart(2, '0'),
    String(targetDay).padStart(2, '0'),
  ].join('-');
}

async function handleBillsList(request) {
  try {
    const { uid } = await authenticate(request);
    const snapshot = await adminDb.collection('users').doc(uid).collection('bills').orderBy('nextDueDate', 'asc').get();
    return NextResponse.json({ success: true, bills: snapshot.docs.map((doc) => ({ id: doc.id, ...serializeAdminValue(doc.data()) })) });
  } catch (error) {
    return errorResponse(error.message || 'Impossible de charger les factures.', 401);
  }
}

async function handleBillsScan(request) {
  try {
    await authenticate(request);
    const body = await request.json();
    const imageData = String(body.imageData || '');
    if (!imageData.startsWith('data:image/') || imageData.length > 6_500_000) {
      return errorResponse('Photo invalide ou trop volumineuse. Choisis une image de moins de 4,5 Mo.', 400);
    }
    const language = body.language === 'en' ? 'en' : 'fr';
    const raw = await extractBillDataWithGroqVision(imageData, language);
    const start = raw.indexOf('{');
    const end = raw.lastIndexOf('}');
    if (start < 0 || end <= start) throw new Error('L’image a été lue, mais les informations n’ont pas pu être structurées. Essaie une photo plus nette.');
    let parsed;
    try { parsed = JSON.parse(raw.slice(start, end + 1)); }
    catch { throw new Error('Les informations lues sur la facture sont incomplètes. Essaie une photo plus nette.'); }
    const clean = (value, max = 120) => String(value || '').trim().slice(0, max);
    const validDate = (value) => /^\d{4}-\d{2}-\d{2}$/.test(String(value || '')) ? String(value) : null;
    const amount = parsed.totalAmount == null || parsed.totalAmount === '' ? null : Number(parsed.totalAmount);
    return NextResponse.json({ success: true, extracted: {
      documentType: clean(parsed.documentType, 30) || 'other',
      merchantName: clean(parsed.merchantName, 100) || null,
      customerName: clean(parsed.customerName, 100) || null,
      invoiceNumber: clean(parsed.invoiceNumber, 100) || null,
      accountReference: clean(parsed.accountReference, 100) || null,
      invoiceDate: validDate(parsed.invoiceDate),
      dueDate: validDate(parsed.dueDate),
      totalAmount: Number.isFinite(amount) && amount > 0 && amount <= 1000000000 ? Math.round(amount) : null,
      currency: clean(parsed.currency, 12) || null,
      subtotal: parsed.subtotal != null && parsed.subtotal !== '' && Number.isFinite(Number(parsed.subtotal)) ? Math.round(Number(parsed.subtotal)) : null,
      taxAmount: parsed.taxAmount != null && parsed.taxAmount !== '' && Number.isFinite(Number(parsed.taxAmount)) ? Math.round(Number(parsed.taxAmount)) : null,
      suggestedBillType: PATA_BILL_TYPES.has(String(parsed.suggestedBillType || '')) ? String(parsed.suggestedBillType) : 'other',
      suggestedCategory: PATA_BILL_EXPENSE_CATEGORIES.has(String(parsed.suggestedCategory || '')) ? String(parsed.suggestedCategory) : 'other',
      description: clean(parsed.description, 250) || null,
      uncertainFields: Array.isArray(parsed.uncertainFields) ? parsed.uncertainFields.map((value) => clean(value, 50)).filter(Boolean).slice(0, 10) : [],
    } });
  } catch (error) {
    console.error('[PATA BILL SCAN]', error.message || error);
    return errorResponse(error.message || 'Impossible de lire cette facture.', 502);
  }
}
async function handleBillsCreate(request) {
  try {
    const { uid } = await authenticate(request);
    const body = await request.json();
    const data = normalizePataBill(body);
    const userRef = adminDb.collection('users').doc(uid);
    const billsRef = userRef.collection('bills');
    const ref = billsRef.doc();
    await adminDb.runTransaction(async (transaction) => {
      const userSnapshot = await transaction.get(userRef);
      const profile = userSnapshot.data() || {};
      let nextActiveCount;
      if (profile.activeBillCountInitialized === true
        && typeof profile.activeBillCount === 'number'
        && Number.isInteger(profile.activeBillCount)
        && profile.activeBillCount >= 0) {
        nextActiveCount = profile.activeBillCount + 1;
      } else {
        const existingBills = await transaction.get(billsRef);
        nextActiveCount = existingBills.docs.filter((document) => document.data()?.active !== false).length + 1;
      }
      transaction.create(ref, { ...data, createdAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp() });
      transaction.set(userRef, { activeBillCount: nextActiveCount, activeBillCountInitialized: true }, { merge: true });
    });
    return NextResponse.json({ success: true, bill: { id: ref.id, ...data } });
  } catch (error) {
    return errorResponse(error.message || 'Impossible d’enregistrer cette facture.', 400);
  }
}

async function handleBillsUpdate(request) {
  try {
    const { uid } = await authenticate(request);
    const body = await request.json();
    const billId = String(body.billId || '').trim();
    if (!billId || billId.includes('/')) return errorResponse('Facture introuvable.', 400);
    const userRef = adminDb.collection('users').doc(uid);
    const ref = userRef.collection('bills').doc(billId);
    let savedData = null;
    await adminDb.runTransaction(async (transaction) => {
      const [snapshot, userSnapshot] = await Promise.all([transaction.get(ref), transaction.get(userRef)]);
      if (!snapshot.exists) throw new Error('Facture introuvable.');
      const previous = snapshot.data() || {};
      const data = normalizePataBill(body, previous);
      const wasActive = previous.active !== false;
      const isActive = data.active !== false;
      const profile = userSnapshot.data() || {};
      if (wasActive !== isActive && profile.activeBillCountInitialized === true
        && typeof profile.activeBillCount === 'number' && Number.isInteger(profile.activeBillCount)) {
        transaction.set(userRef, { activeBillCount: Math.max(0, profile.activeBillCount + (isActive ? 1 : -1)) }, { merge: true });
      }
      transaction.update(ref, {
        ...data,
        lastDetailsReminderAt: FieldValue.delete(),
        lastReminderKey: FieldValue.delete(),
        lastReminderTitle: FieldValue.delete(),
        lastReminderBody: FieldValue.delete(),
        pendingRetentionReminderKey: FieldValue.delete(),
        pendingRetentionReminderTitle: FieldValue.delete(),
        pendingRetentionReminderBody: FieldValue.delete(),
        pendingRetentionReminderTarget: FieldValue.delete(),
        pendingRetentionReminderDate: FieldValue.delete(),
        updatedAt: FieldValue.serverTimestamp(),
      });
      savedData = data;
    });
    return NextResponse.json({ success: true, bill: { id: billId, ...savedData } });
  } catch (error) {
    return errorResponse(error.message || 'Impossible de modifier cette facture.', 400);
  }
}

async function handleBillsDelete(request) {
  try {
    const { uid } = await authenticate(request);
    const body = await request.json();
    const billId = String(body.billId || '').trim();
    if (!billId || billId.includes('/')) return errorResponse('Facture introuvable.', 400);
    const userRef = adminDb.collection('users').doc(uid);
    const ref = userRef.collection('bills').doc(billId);
    await adminDb.runTransaction(async (transaction) => {
      const [snapshot, userSnapshot] = await Promise.all([transaction.get(ref), transaction.get(userRef)]);
      if (!snapshot.exists) throw new Error('Facture introuvable.');
      const bill = snapshot.data() || {};
      if (bill.active === false) return;
      const profile = userSnapshot.data() || {};
      transaction.update(ref, { active: false, updatedAt: FieldValue.serverTimestamp() });
      if (profile.activeBillCountInitialized === true
        && typeof profile.activeBillCount === 'number'
        && Number.isInteger(profile.activeBillCount)) {
        transaction.set(userRef, { activeBillCount: Math.max(0, profile.activeBillCount - 1) }, { merge: true });
      }
    });
    return NextResponse.json({ success: true });
  } catch (error) {
    return errorResponse(error.message || 'Impossible de désactiver cette facture.', 400);
  }
}

async function handleBillsPay(request) {
  try {
    const { uid } = await authenticate(request);
    const body = await request.json();
    const billId = String(body.billId || '').trim();
    if (!billId || billId.includes('/')) return errorResponse('Facture introuvable.', 400);
    const userRef = adminDb.collection('users').doc(uid);
    const billRef = userRef.collection('bills').doc(billId);
    const billSnapshot = await billRef.get();
    if (!billSnapshot.exists) return errorResponse('Facture introuvable.', 404);
    const bill = billSnapshot.data() || {};
    const dueDate = String(body.dueDate || bill.nextDueDate || '').trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dueDate)) return errorResponse('La date d’échéance est invalide.', 400);
    // Check the paid marker before active/next-due validation: retries for an
    // already-paid cycle must never create a second expense.
    if (bill.lastPaidDueDate === dueDate) return NextResponse.json({
      success: true,
      alreadyPaid: true,
      nextDueDate: bill.nextDueDate,
      expenseId: bill.lastPaidExpenseId || null,
    });
    if (bill.active === false) return errorResponse('Cette facture est désactivée.', 400);
    if (bill.pendingDetails === true || bill.frequencyPending === true
      || !/^\d{4}-\d{2}-\d{2}$/.test(String(bill.nextDueDate || ''))) {
      return errorResponse('Complète d’abord la prochaine échéance et la fréquence de cette facture.', 409);
    }
    if (dueDate !== String(bill.nextDueDate || '')) return errorResponse('Cette échéance a changé. Actualise la liste des factures.', 409);
    const paidDate = String(body.paidDate || getDoualaToday());
    if (!/^\d{4}-\d{2}-\d{2}$/.test(paidDate)) return errorResponse('La date de paiement est invalide.', 400);
    const amount = Math.round(Number(body.amount));
    const smsImportId = /^sms_[a-f0-9]{64}$/.test(String(body.smsImportId || '')) ? String(body.smsImportId) : null;
    const smsPrincipalAmount = body.smsPrincipalAmount == null ? null : Math.max(0, Math.round(Number(body.smsPrincipalAmount) || 0));
    const smsFeeAmount = body.smsFeeAmount == null ? null : Math.max(0, Math.round(Number(body.smsFeeAmount) || 0));
    if (!Number.isSafeInteger(amount) || amount <= 0 || amount > 1000000000) return errorResponse('Indique le montant réellement payé.', 400);
    const categoryId = String(bill.expenseCategoryId || 'other');
    if (!PATA_BILL_EXPENSE_CATEGORIES.has(categoryId)) return errorResponse('La catégorie de cette facture est invalide.', 400);
    const paymentSource = String(body.paymentSource || 'cash');
    const allowedSources = new Set(['tracked', 'cash', 'mtn_momo', 'orange_money', 'bank_transfer', 'other']);
    if (!allowedSources.has(paymentSource)) return errorResponse('Choisis un moyen de paiement valide.', 400);
    const trackedIncomeSourceId = String(body.incomeSourceId || 'all').trim();
    if (paymentSource === 'tracked' && (!trackedIncomeSourceId || trackedIncomeSourceId.includes('/') || trackedIncomeSourceId === 'external')) {
      return errorResponse('Choisis une source de revenu suivie et valide.', 400);
    }
    const externalFunding = paymentSource !== 'tracked';
    const sourceLabels = {
      cash: 'Espèces',
      mtn_momo: 'Solde MTN MoMo',
      orange_money: 'Solde Orange Money',
      bank_transfer: 'Compte bancaire',
      other: 'Autre solde externe',
    };
    const paymentMethod = paymentSource === 'tracked' ? '' : paymentSource;
    const externalFundingLabel = sourceLabels[paymentSource] || 'Solde suivi dans Pata';
    const idempotencyKey = ('bill_pay_' + billId + '_' + dueDate).replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 140);
    const expenseResult = await createExpenseForUser(uid, {
      amount,
      ...(smsImportId ? { smsImportId, smsPrincipalAmount, smsFeeAmount } : {}),
      categoryId,
      note: ('Facture payée : ' + String(bill.name || 'Facture') + (bill.providerName ? ' · ' + bill.providerName : '')).slice(0, 250),
      date: paidDate,
      expenseType: 'consumption',
      paymentMethod,
      incomeSourceId: paymentSource === 'tracked' ? trackedIncomeSourceId : 'all',
      incomeSourceName: paymentSource === 'tracked' ? String(body.incomeSourceName || 'Tous les revenus').trim().slice(0, 100) : 'Tous les revenus',
      externalFundingLabel,
    }, {
      externalFunding,
      idempotencyKey,
      skipBudgetConfirmation: body.confirmBudgetOverrun === true,
    });
    if (expenseResult.confirmationRequired) return NextResponse.json(expenseResult);
    if (!expenseResult.success) return errorResponse(expenseResult.message || 'La dépense de facture n’a pas été enregistrée.', 400);
    const paymentRef = billRef.collection('payments').doc(idempotencyKey);
    let nextDueDate = null;
    await adminDb.runTransaction(async (transaction) => {
      const latestSnapshot = await transaction.get(billRef);
      if (!latestSnapshot.exists) throw new Error('Cette facture n’existe plus.');
      const latest = latestSnapshot.data() || {};
      if (latest.lastPaidDueDate === dueDate) {
        nextDueDate = latest.nextDueDate || null;
        return;
      }
      if (String(latest.nextDueDate || '') !== dueDate) throw new Error('Cette échéance a déjà été modifiée. Vérifie la facture avant de recommencer.');
      nextDueDate = getNextPataBillDate(dueDate, latest.frequency || 'monthly', latest.dueDay);
      if (!nextDueDate && latest.active !== false) {
        const profileSnapshot = await transaction.get(userRef);
        const profile = profileSnapshot.data() || {};
        if (profile.activeBillCountInitialized === true
          && typeof profile.activeBillCount === 'number'
          && Number.isInteger(profile.activeBillCount)) {
          transaction.set(userRef, { activeBillCount: Math.max(0, profile.activeBillCount - 1) }, { merge: true });
        }
      }
      transaction.set(paymentRef, {
        amount,
        ...(smsImportId ? { smsImportId, smsPrincipalAmount, smsFeeAmount } : {}),
        paidDate,
        dueDate,
        paymentSource,
        expenseId: expenseResult.expenseId || (expenseResult.expenseIds || [])[0] || null,
        createdAt: FieldValue.serverTimestamp(),
      });
      transaction.update(billRef, {
        lastPaidDueDate: dueDate,
        lastPaidAmount: amount,
        lastPaidExpenseId: expenseResult.expenseId || (expenseResult.expenseIds || [])[0] || null,
        lastPaidAt: FieldValue.serverTimestamp(),
        nextDueDate: nextDueDate || dueDate,
        active: nextDueDate ? latest.active !== false : false,
        lastReminderKey: null,
        updatedAt: FieldValue.serverTimestamp(),
      });
    });
    return NextResponse.json({ success: true, expenseId: expenseResult.expenseId || null, nextDueDate, completed: !nextDueDate });
  } catch (error) {
    const message = error.message || 'Impossible d’enregistrer le paiement de cette facture.';
    const status = /insuffisants|invalide|introuvable|modifiée|existe plus|échéance/i.test(message) ? 400 : 500;
    return errorResponse(message, status);
  }
}

async function handleCotisationsWidget(request) {
  try {
    const { uid } = await authenticate(request);
    const membershipSnapshot = await adminDb.collection('users').doc(uid)
      .collection('cotisationMemberships').limit(10).get();
    const entries = membershipSnapshot.docs.map((document) => ({
      groupId: String(document.data()?.groupId || document.id),
      pinned: document.data()?.pinned === true,
    })).filter((item) => item.groupId && !item.groupId.includes('/'));

    const groups = await Promise.all(entries.map(async (entry) => {
      const groupRef = adminDb.collection('cotisationGroups').doc(entry.groupId);
      const [groupSnapshot, memberSnapshot] = await Promise.all([
        groupRef.get(),
        groupRef.collection('members').doc(uid).get(),
      ]);
      if (!groupSnapshot.exists || !memberSnapshot.exists || memberSnapshot.data()?.active === false) return null;
      const group = groupSnapshot.data() || {};
      const meta = await resolveCurrentCotisationCycleMeta(groupRef, group);
      const messageSnapshot = await groupRef.collection('chatMessages').orderBy('createdAt', 'desc').limit(1).get();
      const messageDocument = messageSnapshot.docs[0] || null;
      const messageData = messageDocument?.data() || {};
      const messageExpiry = messageData.expiresAt?.toDate
        ? messageData.expiresAt.toDate().getTime() : Date.parse(messageData.expiresAt || '');
      const latestMessage = messageDocument && messageData.isDeleted !== true
        && (!Number.isFinite(messageExpiry) || messageExpiry > Date.now())
        ? {
            authorName: String(messageData.authorName || 'Membre').slice(0, 30),
            text: String(messageData.text || '').replace(/\s+/g, ' ').trim().slice(0, 100),
            createdAt: serializeAdminValue(messageData.createdAt || null),
          }
        : null;
      if (meta.notStarted || !meta.cycleKey) {
        return {
          id: entry.groupId,
          name: String(group.name || 'Cotisation').slice(0, 60),
          totalCollected: 0,
          targetAmount: cotisationMoney(group.contributionAmount) * cotisationExpectedMembers(group),
          status: 'NOT_STARTED',
          latestMessage,
          latestPayment: null,
          pinned: entry.pinned,
        };
      }
      const cycleRef = groupRef.collection('cycles').doc(meta.cycleKey);
      const [cycleSnapshot, paymentSnapshot] = await Promise.all([
        cycleRef.get(),
        cycleRef.collection('payments').orderBy('createdAt', 'desc').limit(1).get(),
      ]);
      const cycle = cycleSnapshot.data() || {};
      const paymentDocument = paymentSnapshot.docs[0] || null;
      const paymentData = paymentDocument?.data() || {};
      const latestPayment = paymentDocument && paymentData.status === 'CONFIRMED'
        ? {
            displayName: String(paymentData.displayName || 'Membre').slice(0, 30),
            amount: cotisationMoney(paymentData.amount) + cotisationMoney(paymentData.penaltyAmount),
            createdAt: serializeAdminValue(paymentData.createdAt || null),
          }
        : null;
      return {
        id: entry.groupId,
        name: String(group.name || 'Cotisation').slice(0, 60),
        totalCollected: cotisationMoney(cycle.totalCollected),
        targetAmount: cotisationMoney(cycle.targetAmount || cycle.baseTargetAmount)
          || cotisationMoney(group.contributionAmount) * cotisationExpectedMembers(group),
        status: String(cycle.status || 'OPEN'),
        latestMessage,
        latestPayment,
        pinned: entry.pinned,
      };
    }));
    const visibleGroups = groups.filter(Boolean)
      .sort((a, b) => Number(b.pinned) - Number(a.pinned))
      .slice(0, 5);
    return NextResponse.json({ success: true, groups: visibleGroups, updatedAt: new Date().toISOString() });
  } catch (error) {
    return errorResponse(error.message || 'Impossible d’actualiser le widget Cotisations.', 502);
  }
}


/* ═══════════════════ SUPPORT CLIENT PATA ═══════════════════ */

function getSupportNotificationReplySecret() {
  const secret = String(
    process.env.SUPPORT_REPLY_TOKEN_SECRET
    || process.env.FIREBASE_SERVICE_ACCOUNT_KEY
    || process.env.RESEND_API_KEY
    || ''
  ).trim();
  return secret.length >= 32 ? secret : '';
}

function createSupportNotificationReplyToken(uid, conversationId) {
  const secret = getSupportNotificationReplySecret();
  if (secret.length < 16) return '';
  const payload = Buffer.from(JSON.stringify({
    uid: String(uid || ''),
    conversationId: String(conversationId || ''),
    expiresAt: Date.now() + 24 * 60 * 60 * 1000,
  })).toString('base64url');
  const signature = createHmac('sha256', secret).update(payload).digest('base64url');
  return payload + '.' + signature;
}

function verifySupportNotificationReplyToken(value, uid, conversationId) {
  const secret = getSupportNotificationReplySecret();
  const token = String(value || '').trim().slice(0, 4096);
  if (secret.length < 16 || !token || token.includes(' ') || token.includes('\n')) return false;
  const parts = token.split('.');
  if (parts.length !== 2 || !parts[0] || !parts[1]) return false;
  const expected = createHmac('sha256', secret).update(parts[0]).digest('base64url');
  if (!safeStringEqual(parts[1], expected)) return false;
  try {
    const claims = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8'));
    const expiresAt = Number(claims.expiresAt);
    return claims.uid === String(uid || '')
      && claims.conversationId === String(conversationId || '')
      && Number.isFinite(expiresAt)
      && expiresAt > Date.now();
  } catch {
    return false;
  }
}

function getSupportOwnerEmail() {
  return String(process.env.PATA_ADMIN_EMAIL || SUPPORT_ADMIN_EMAIL || '').trim().toLowerCase();
}

function normalizeSupportStaffEmail(value) {
  return String(value || '').trim().toLowerCase().slice(0, 180);
}

function supportStaffDocumentId(email) {
  return createHash('sha256').update(normalizeSupportStaffEmail(email)).digest('hex');
}

async function getSupportStaffContext(decoded) {
  const email = normalizeSupportStaffEmail(decoded?.email);
  if (!email) return null;
  if (email === getSupportOwnerEmail()) return { role: 'owner', email, uid: String(decoded.uid || '') };
  const staffSnap = await adminDb.collection('supportStaff').doc(supportStaffDocumentId(email)).get();
  const staff = staffSnap.exists ? staffSnap.data() || {} : {};
  if (staff.status !== 'active' || normalizeSupportStaffEmail(staff.email) !== email) return null;
  return { role: 'agent', email, uid: String(decoded.uid || ''), staffId: staffSnap.id };
}

async function requireSupportOwnerAdmin(request) {
  const decoded = await requireAdmin(request);
  if (normalizeSupportStaffEmail(decoded.email) !== getSupportOwnerEmail()) {
    throw new Error('Seul le compte administrateur principal peut valider les accès au support.');
  }
  return decoded;
}

function supportConversationId(value) {
  const id = String(value || '').trim();
  if (!/^[A-Za-z0-9_-]{1,150}$/.test(id)) throw new Error('Conversation invalide.');
  return id;
}

function supportTimestamp(value) {
  if (value?.toDate) return value.toDate().toISOString();
  if (value instanceof Date) return value.toISOString();
  return value ? new Date(value).toISOString() : null;
}

function serializeSupportConversation(document) {
  const data = document.data() || {};
  const assignedAgent = SUPPORT_AGENTS.find((agent) => agent.id === data.supportAgentId) || getSupportAgent(document.id);
  return {
    id: document.id,
    userId: String(data.userId || ''),
    userName: String(data.userName || 'Utilisateur Pata').slice(0, 100),
    userEmail: String(data.userEmail || '').slice(0, 180),
    userPhotoURL: isValidSupportProfilePhotoURL(data.userPhotoURL) ? data.userPhotoURL : '',
    supportAgentId: assignedAgent.id,
    supportAgentName: assignedAgent.name,
    supportAgentRole: assignedAgent.role,
    supportAgentAvatar: assignedAgent.avatar,
    wallpaper: ['savings', 'wallet', 'growth'].includes(data.wallpaper) ? data.wallpaper : 'savings',
    status: data.status === 'closed' ? 'closed' : 'open',
    lastMessagePreview: String(data.lastMessagePreview || '').slice(0, 160),
    lastMessageSender: data.lastMessageSender === 'admin' ? 'admin' : 'user',
    lastMessageAt: supportTimestamp(data.lastMessageAt || data.updatedAt),
    createdAt: supportTimestamp(data.createdAt),
    updatedAt: supportTimestamp(data.updatedAt),
    lastSeenByAdminAt: supportTimestamp(data.lastSeenByAdminAt),
    lastSeenByUserAt: supportTimestamp(data.lastSeenByUserAt),
    unreadForAdmin: data.unreadForAdmin === true,
    unreadForUser: data.unreadForUser === true,
    messageCount: Math.max(0, Number(data.messageCount) || 0),
    category: data.category === 'payment_claim' ? 'payment_claim' : 'general',
    paymentClaim: data.paymentClaim && typeof data.paymentClaim === 'object' ? {
      reference: String(data.paymentClaim.reference || '').slice(0, 150),
      amount: Math.max(0, Number(data.paymentClaim.amount) || 0),
      currency: String(data.paymentClaim.currency || 'XAF').slice(0, 3),
      provider: String(data.paymentClaim.provider || 'Prestataire de paiement').slice(0, 60),
      providerStatus: String(data.paymentClaim.providerStatus || '').slice(0, 80),
      canonicalStatus: normalizePaymentStatus(data.paymentClaim.canonicalStatus),
      status: ['accepted', 'rejected'].includes(data.paymentClaim.status) ? data.paymentClaim.status : 'pending',
      decisionMessage: String(data.paymentClaim.decisionMessage || '').slice(0, 1000),
      decidedAt: supportTimestamp(data.paymentClaim.decidedAt),
    } : null,
  };
}

async function persistSupportNotification(recipientRef, recipientProfile, { title, body, conversationId, messageId, nativeReplyToken = '', nativeReplyTokenRequired = false }, request) {
  const target = '/support?conversation=' + encodeURIComponent(conversationId) + '&reply=1';
  const notificationId = 'support-' + String(messageId || conversationId).replace(/[^a-zA-Z0-9_-]/g, '-').slice(0, 130);
  await recipientRef.collection('notifications').doc(notificationId).set({
    title: String(title || 'Message du support Pata').slice(0, 80),
    body: String(body || '').slice(0, 220),
    target,
    source: 'support_chat',
    date: getDoualaToday(),
    read: false,
    createdAt: FieldValue.serverTimestamp(),
  }, { merge: true }).catch((error) => console.warn('[PATA SUPPORT NOTIFICATION RECORD]', error?.message || error));
  try {
    const result = await sendPataPushToUser(recipientRef, {
      title,
      body,
      url: target,
      tag: notificationId.slice(0, 32),
      source: 'support_chat',
      personalize: false,
      conversationId,
      nativeReplyToken,
      nativeReplyTokenRequired,
      actions: [{ action: 'reply', title: 'Répondre' }],
    }, getPataAppUrl(request), recipientProfile || {});
    return (Number(result?.fcmSent) || 0) + (Number(result?.webPushSent) || 0) > 0;
  } catch (error) {
    console.warn('[PATA SUPPORT PUSH]', recipientRef.id, error?.message || error);
    return false;
  }
}

async function handleSupportConversations(request) {
  try {
    const decoded = await authenticate(request);
    const staffContext = await getSupportStaffContext(decoded);
    const adminMode = Boolean(staffContext);
    const url = new URL(request.url);
    const limit = Math.max(1, Math.min(50, Number(url.searchParams.get('limit')) || 30));
    const collection = adminDb.collection('supportConversations');
    const afterId = adminMode ? String(url.searchParams.get('afterId') || '').trim().slice(0, 150) : '';
    const afterUpdatedAt = adminMode ? String(url.searchParams.get('afterUpdatedAt') || '').trim() : '';
    let pageDocs = [];
    let hasMore = false;
    let nextCursor = null;

    if (adminMode) {
      let query = collection.orderBy('updatedAt', 'desc').orderBy(FieldPath.documentId(), 'desc');
      if (afterId) {
        const match = afterUpdatedAt.match(/^(\d{1,12}):(\d{1,9})$/);
        if (!match || Number(match[2]) >= 1000000000) {
          return errorResponse('Repère de pagination invalide. Actualise la liste des conversations.', 400);
        }
        query = query.startAfter(new Timestamp(Number(match[1]), Number(match[2])), afterId);
      }
      const snapshot = await query.limit(limit + 1).get();
      hasMore = snapshot.size > limit;
      pageDocs = snapshot.docs.slice(0, limit);
      const lastDocument = pageDocs[pageDocs.length - 1];
      const lastUpdatedAt = lastDocument?.data()?.updatedAt;
      if (hasMore && lastDocument && lastUpdatedAt?.seconds != null && lastUpdatedAt?.nanoseconds != null) {
        nextCursor = {
          id: lastDocument.id,
          updatedAt: String(lastUpdatedAt.seconds) + ':' + String(lastUpdatedAt.nanoseconds),
        };
      } else {
        hasMore = false;
      }
    } else {
      const snapshot = await collection.where('userId', '==', decoded.uid).limit(50).get();
      pageDocs = snapshot.docs;
    }

    const conversations = pageDocs.map(serializeSupportConversation)
      .sort((a, b) => Date.parse(b.updatedAt || 0) - Date.parse(a.updatedAt || 0))
      .slice(0, limit);

    if (adminMode) {
      await Promise.all(conversations.map(async (conversation) => {
        const directorySnap = await adminDb.collection('userDirectory').doc(conversation.userId).get().catch(() => null);
        const directory = directorySnap?.exists ? directorySnap.data() || {} : {};
        if (!conversation.userPhotoURL && isValidSupportProfilePhotoURL(directory.photoURL)) {
          conversation.userPhotoURL = directory.photoURL;
        }
        if (!conversation.userPhotoURL) {
          const profileSnap = await adminDb.collection('users').doc(conversation.userId).get().catch(() => null);
          const profile = profileSnap?.exists ? profileSnap.data() || {} : {};
          if (isValidSupportProfilePhotoURL(profile.photoURL)) conversation.userPhotoURL = profile.photoURL;
        }
      }));
    }

    return NextResponse.json({
      success: true,
      conversations,
      unreadCount: conversations.filter((item) => adminMode ? item.unreadForAdmin : item.unreadForUser).length,
      adminMode,
      staffRole: staffContext?.role || null,
      hasMore,
      nextCursor,
    });
  } catch (error) {
    return errorResponse(error.message || 'Impossible de charger les conversations du support.', 401);
  }
}
async function handleSupportMessages(request) {
  try {
    const decoded = await authenticate(request);
    const adminMode = Boolean(await getSupportStaffContext(decoded));
    const url = new URL(request.url);
    const conversationId = supportConversationId(url.searchParams.get('conversationId'));
    const conversationRef = adminDb.collection('supportConversations').doc(conversationId);
    const conversationSnap = await conversationRef.get();
    if (!conversationSnap.exists) return errorResponse('Cette conversation n’existe plus.', 404);
    const conversation = conversationSnap.data() || {};
    if (!adminMode && conversation.userId !== decoded.uid) return errorResponse('Tu n’as pas accès à cette conversation.', 403);

    const messagesRef = conversationRef.collection('messages');
    const afterId = String(url.searchParams.get('afterId') || '').trim().slice(0, 150);
    const afterCreatedAt = String(url.searchParams.get('afterCreatedAt') || '').trim();
    const beforeId = String(url.searchParams.get('beforeId') || '').trim().slice(0, 150);
    const beforeCreatedAt = String(url.searchParams.get('beforeCreatedAt') || '').trim();
    if (afterId && beforeId) return errorResponse('Choisis un seul sens de pagination.', 400);
    let snapshot;
    let cursorMode = 'initial';
    if (afterId) {
      const timestampMatch = afterCreatedAt.match(/^(\d{1,12}):(\d{1,9})$/);
      if (!timestampMatch) return errorResponse('Repère de message invalide. Actualise la conversation.', 400);
      const cursorTimestamp = new Timestamp(Number(timestampMatch[1]), Number(timestampMatch[2]));
      snapshot = await messagesRef.orderBy('createdAt', 'asc')
        .orderBy(FieldPath.documentId(), 'asc')
        .startAfter(cursorTimestamp, afterId).limit(50).get();
      cursorMode = 'after';
    } else if (beforeId) {
      const timestampMatch = beforeCreatedAt.match(/^(\d{1,12}):(\d{1,9})$/);
      if (!timestampMatch) return errorResponse('Repère d’historique invalide. Recharge la conversation.', 400);
      const cursorTimestamp = new Timestamp(Number(timestampMatch[1]), Number(timestampMatch[2]));
      snapshot = await messagesRef.orderBy('createdAt', 'desc')
        .orderBy(FieldPath.documentId(), 'desc')
        .startAfter(cursorTimestamp, beforeId).limit(50).get();
      cursorMode = 'before';
    } else {
      snapshot = await messagesRef.orderBy('createdAt', 'desc')
        .orderBy(FieldPath.documentId(), 'desc').limit(50).get();
    }
    const docs = [...snapshot.docs];
    if (cursorMode !== 'after') docs.reverse();
    const now = Timestamp.now();
    const batch = adminDb.batch();
    let readChanges = 0;
    docs.forEach((document) => {
      const data = document.data() || {};
      if (data.senderRole !== (adminMode ? 'admin' : 'user') && !data.readAt) {
        batch.update(document.ref, {
          deliveredAt: data.deliveredAt || now,
          readAt: now,
        });
        readChanges += 1;
        data.deliveredAt = data.deliveredAt || now;
        data.readAt = now;
      }
    });
    const unreadField = adminMode ? 'unreadForAdmin' : 'unreadForUser';
    let writes = readChanges;
    if (conversation[unreadField] === true || readChanges > 0) {
      batch.set(conversationRef, {
        [unreadField]: false,
        [adminMode ? 'lastSeenByAdminAt' : 'lastSeenByUserAt']: now,
      }, { merge: true });
      writes += 1;
    }
    if (writes > 0) await batch.commit();
    const userDirectorySnap = await adminDb.collection('userDirectory').doc(String(conversation.userId || '')).get().catch(() => null);
    const userDirectory = userDirectorySnap?.exists ? userDirectorySnap.data() || {} : {};
    let userPhotoURL = isValidSupportProfilePhotoURL(conversation.userPhotoURL)
      ? conversation.userPhotoURL
      : (isValidSupportProfilePhotoURL(userDirectory.photoURL) ? userDirectory.photoURL : '');
    if (!userPhotoURL) {
      const userProfileSnap = await adminDb.collection('users').doc(String(conversation.userId || '')).get().catch(() => null);
      const userProfile = userProfileSnap?.exists ? userProfileSnap.data() || {} : {};
      if (isValidSupportProfilePhotoURL(userProfile.photoURL)) userPhotoURL = userProfile.photoURL;
    }
    const assignedAgent = SUPPORT_AGENTS.find((agent) => agent.id === conversation.supportAgentId) || getSupportAgent(conversationId);
    const responseConversationData = {
      ...conversation,
      userPhotoURL,
      supportAgentId: assignedAgent.id,
      supportAgentName: assignedAgent.name,
      supportAgentRole: assignedAgent.role,
      [unreadField]: false,
      ...(writes > 0 ? { [adminMode ? 'lastSeenByAdminAt' : 'lastSeenByUserAt']: now } : {}),
    };

    const timestampMillis = (value) => {
      if (value && typeof value.toMillis === 'function') return value.toMillis();
      if (value && typeof value.seconds === 'number') return value.seconds * 1000 + (Number(value.nanoseconds) || 0) / 1e6;
      if (typeof value === 'number') return value;
      const parsed = Date.parse(value || '');
      return Number.isFinite(parsed) ? parsed : 0;
    };
    const counterpartSeenAt = adminMode ? conversation.lastSeenByUserAt : conversation.lastSeenByAdminAt;
    const counterpartSeenMillis = timestampMillis(counterpartSeenAt);
    const messages = docs.map((document) => {
      const data = document.data() || {};
      const createdAt = data.createdAt;
      const readAtFromConversation = counterpartSeenMillis > 0 && counterpartSeenMillis >= timestampMillis(createdAt)
        ? counterpartSeenAt : null;
      return {
        id: document.id,
        senderUid: String(data.senderUid || ''),
        senderRole: data.senderRole === 'admin' ? 'admin' : 'user',
        senderName: data.senderRole === 'admin'
          ? (SUPPORT_AGENTS.find((agent) => agent.id === data.senderAgentId)?.name || assignedAgent.name)
          : String(data.senderName || 'Utilisateur').slice(0, 100),
        senderPhotoURL: data.senderRole === 'admin'
          ? (SUPPORT_AGENTS.find((agent) => agent.id === data.senderAgentId)?.avatar || (data.senderPhotoURL || assignedAgent.avatar))
          : (isValidSupportProfilePhotoURL(data.senderPhotoURL) ? data.senderPhotoURL : userPhotoURL),
        senderAgentId: String(data.senderAgentId || (data.senderRole === 'admin' ? assignedAgent.id : '')),
        text: data.deletedAt ? '' : String(data.text || '').slice(0, 3000),
        attachments: data.deletedAt ? [] : (Array.isArray(data.attachments) ? data.attachments.slice(0, 5) : []),
        isDeleted: Boolean(data.deletedAt),
        replyTo: data.replyTo && typeof data.replyTo === 'object' ? {
          id: String(data.replyTo.id || '').slice(0, 150),
          senderRole: data.replyTo.senderRole === 'admin' ? 'admin' : 'user',
          senderName: String(data.replyTo.senderName || 'Message cité').slice(0, 100),
          text: String(data.replyTo.text || 'Message').slice(0, 180),
        } : null,
        createdAt: supportTimestamp(createdAt),
        deliveredAt: supportTimestamp(data.deliveredAt),
        notificationSentAt: supportTimestamp(data.notificationSentAt),
        readAt: supportTimestamp(data.readAt || readAtFromConversation),
        cursor: createdAt?.seconds != null && createdAt?.nanoseconds != null
          ? String(createdAt.seconds) + ':' + String(createdAt.nanoseconds) : '',
      };
    });
    const lastDocument = docs[docs.length - 1];
    const lastTimestamp = lastDocument?.data()?.createdAt;
    const presenceSnap = await adminDb.collection('supportPresence').where('onlineUntil', '>', Date.now()).limit(1).get().catch(() => null);
    const presenceData = presenceSnap?.docs?.[0]?.data() || {};
    const onlineUntil = presenceData.onlineUntil?.toDate ? presenceData.onlineUntil.toDate().getTime() : Number(presenceData.onlineUntil || 0);
    return NextResponse.json({
      success: true,
      conversation: serializeSupportConversation({
        id: conversationSnap.id,
        data: () => responseConversationData,
      }),
      messages,
      reset: cursorMode === 'initial',
      cursorMode,
      firstMessageId: docs[0]?.id || '',
      firstMessageCursor: docs[0]?.data()?.createdAt?.seconds != null && docs[0]?.data()?.createdAt?.nanoseconds != null
        ? String(docs[0].data().createdAt.seconds) + ':' + String(docs[0].data().createdAt.nanoseconds) : '',
      hasMoreBefore: cursorMode !== 'after' && snapshot.size === 50,
      lastMessageId: cursorMode === 'before' ? '' : (lastDocument?.id || afterId),
      lastMessageCursor: cursorMode === 'before' ? '' : (
        lastTimestamp?.seconds != null && lastTimestamp?.nanoseconds != null
          ? String(lastTimestamp.seconds) + ':' + String(lastTimestamp.nanoseconds) : afterCreatedAt
      ),
      adminOnline: onlineUntil > Date.now(),
      serverTime: new Date().toISOString(),
      changedReadReceipts: readChanges,
    });
  } catch (error) {
    return errorResponse(error.message || 'Impossible de charger les messages du support.', 400);
  }
}

async function handleSupportUserLookup(request) {
  try {
    const decoded = await authenticate(request);
    if (!(await getSupportStaffContext(decoded))) return errorResponse('Accès réservé à l’équipe du support.', 403);
    const url = new URL(request.url);
    const rawQuery = String(url.searchParams.get('q') || url.searchParams.get('email') || '').trim().slice(0, 120);
    if (rawQuery.length < 2) return errorResponse('Saisis au moins deux caractères pour rechercher un utilisateur.', 400);

    const normalizeSearch = (value) => String(value || '')
      .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
      .toLocaleLowerCase('fr-FR').replace(/\s+/g, ' ').trim();
    const normalized = normalizeSearch(rawQuery);
    const usersById = new Map();
    const addUser = async (uid, directory = {}) => {
      if (!uid || usersById.has(uid)) return;
      const profileSnap = await adminDb.collection('users').doc(uid).get().catch(() => null);
      const profile = profileSnap?.exists ? profileSnap.data() || {} : {};
      const displayName = String(profile.displayName || directory.displayName || 'Utilisateur Pata').slice(0, 100);
      const photoURL = isValidSupportProfilePhotoURL(profile.photoURL)
        ? profile.photoURL : (isValidSupportProfilePhotoURL(directory.photoURL) ? directory.photoURL : '');
      usersById.set(uid, {
        id: uid,
        displayName,
        email: normalizeSupportStaffEmail(profile.email || directory.email || ''),
        photoURL,
      });
    };

    if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(rawQuery)) {
      const account = await adminAuth.getUserByEmail(normalizeSupportStaffEmail(rawQuery)).catch(() => null);
      if (account) {
        const directorySnap = await adminDb.collection('userDirectory').doc(account.uid).get().catch(() => null);
        await addUser(account.uid, directorySnap?.exists ? directorySnap.data() || {} : {});
      }
    } else {
      const directory = adminDb.collection('userDirectory');
      const prefixQuery = directory.orderBy('searchName').startAt(normalized).endAt(normalized + '\uf8ff').limit(20).get().catch(() => null);
      const tokenQuery = directory.where('searchTokens', 'array-contains', normalized).limit(20).get().catch(() => null);
      const emailQuery = adminDb.collection('users').orderBy('email')
        .startAt(normalizeSupportStaffEmail(rawQuery)).endAt(normalizeSupportStaffEmail(rawQuery) + '\uf8ff')
        .limit(20).get().catch(() => null);
      const profileNameQuery = adminDb.collection('users').orderBy('displayName')
        .startAt(rawQuery).endAt(rawQuery + '\uf8ff').limit(20).get().catch(() => null);
      const [prefixSnap, tokenSnap, emailSnap, profileNameSnap] = await Promise.all([prefixQuery, tokenQuery, emailQuery, profileNameQuery]);
      for (const document of [...(prefixSnap?.docs || []), ...(tokenSnap?.docs || [])]) {
        await addUser(document.id, document.data() || {});
      }
      for (const document of [...(emailSnap?.docs || []), ...(profileNameSnap?.docs || [])]) {
        await addUser(document.id, { displayName: document.data()?.displayName, email: document.data()?.email, photoURL: document.data()?.photoURL });
      }
    }

    const users = [...usersById.values()].slice(0, 20)
      .sort((a, b) => a.displayName.localeCompare(b.displayName, 'fr'));
    return NextResponse.json({ success: true, users, user: users.length === 1 ? users[0] : null });
  } catch (error) {
    return errorResponse(error.message || 'Impossible de rechercher cet utilisateur.', 400);
  }
}

async function handleSupportTeamRequest(request) {
  try {
    const decoded = await authenticate(request);
    if (!(await getSupportStaffContext(decoded))) return errorResponse('Seuls les membres du support peuvent proposer un nouvel agent.', 403);
    const body = await request.json();
    const email = normalizeSupportStaffEmail(body.email);
    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return errorResponse('Saisis une adresse e-mail valide.', 400);
    if (email === getSupportOwnerEmail()) return errorResponse('Cette adresse est déjà celle de l’administrateur principal.', 400);

    const staffRef = adminDb.collection('supportStaff').doc(supportStaffDocumentId(email));
    const requestRef = adminDb.collection('supportStaffRequests').doc(supportStaffDocumentId(email));
    const staffSnap = await staffRef.get();
    if (staffSnap.exists && staffSnap.data()?.status === 'active') return errorResponse('Cette personne dispose déjà d’un accès au support.', 409);
    const profileSnap = await adminDb.collection('users').doc(decoded.uid).get().catch(() => null);
    const actorProfile = profileSnap?.exists ? profileSnap.data() || {} : {};
    let alreadyPending = false;
    await adminDb.runTransaction(async (transaction) => {
      const currentSnap = await transaction.get(requestRef);
      const current = currentSnap.exists ? currentSnap.data() || {} : {};
      if (current.status === 'pending') {
        alreadyPending = true;
        return;
      }
      transaction.set(requestRef, {
        email,
        status: 'pending',
        requestedByUid: decoded.uid,
        requestedByEmail: normalizeSupportStaffEmail(decoded.email),
        requestedByName: String(actorProfile.displayName || decoded.name || decoded.email || 'Équipe support').slice(0, 100),
        createdAt: FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp(),
      }, { merge: true });
    });
    if (alreadyPending) return NextResponse.json({ success: true, pending: true, message: 'Une demande pour cette adresse est déjà en attente.' });

    const safe = (value) => String(value || '').replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
    try {
      await sendPataEmail({
        to: getSupportOwnerEmail(),
        subject: 'Pata · Demande d’accès à l’équipe support',
        html: '<div style="font-family:Arial,sans-serif;color:#17231f;max-width:600px;margin:auto;padding:24px"><p style="color:#0b5c46;font-weight:700">PATA · ÉQUIPE SUPPORT</p><h2>Nouvelle demande d’accès</h2><p><strong>Adresse proposée :</strong> ' + safe(email) + '</p><p><strong>Demandée par :</strong> ' + safe(actorProfile.displayName || decoded.email || 'Un membre du support') + '</p><p>Ouvre l’espace administrateur puis l’onglet Service client pour accepter ou refuser cette demande.</p><p><a href="' + getPataAppUrl(request) + '/admin?tab=support" style="display:inline-block;padding:13px 18px;background:#0b5c46;color:#fff;text-decoration:none;border-radius:8px;font-weight:700">Examiner la demande</a></p></div>',
        idempotencyKey: 'pata-support-staff-request-' + supportStaffDocumentId(email),
      });
    } catch (emailError) {
      console.warn('[PATA SUPPORT STAFF REQUEST EMAIL]', emailError?.message || emailError);
    }
    return NextResponse.json({ success: true, pending: true, message: 'Demande envoyée. L’administrateur principal doit confirmer cet accès.' });
  } catch (error) {
    return errorResponse(error.message || 'Impossible d’envoyer la demande d’ajout.', 400);
  }
}

async function handleAdminSupportTeamRequests(request) {
  try {
    await requireSupportOwnerAdmin(request);
    const snapshot = await adminDb.collection('supportStaffRequests').where('status', '==', 'pending').limit(50).get();
    const requests = snapshot.docs.map((document) => {
      const data = document.data() || {};
      return {
        id: document.id,
        email: normalizeSupportStaffEmail(data.email),
        requestedByEmail: normalizeSupportStaffEmail(data.requestedByEmail),
        requestedByName: String(data.requestedByName || 'Membre du support').slice(0, 100),
        createdAt: supportTimestamp(data.createdAt),
      };
    }).sort((a, b) => Date.parse(b.createdAt || 0) - Date.parse(a.createdAt || 0));
    return NextResponse.json({ success: true, requests });
  } catch (error) {
    return errorResponse(error.message || 'Impossible de charger les demandes de l’équipe support.', 401);
  }
}

async function handleAdminSupportTeamRequestDecision(request) {
  try {
    const decoded = await requireSupportOwnerAdmin(request);
    const body = await request.json();
    const requestId = String(body.requestId || '').trim();
    if (!/^[a-f0-9]{64}$/.test(requestId)) return errorResponse('Demande d’accès invalide.', 400);
    const requestRef = adminDb.collection('supportStaffRequests').doc(requestId);
    const action = new URL(request.url).pathname.endsWith('/approve') ? 'approved' : 'rejected';
    await adminDb.runTransaction(async (transaction) => {
      const requestSnap = await transaction.get(requestRef);
      if (!requestSnap.exists) throw new Error('Cette demande n’existe plus.');
      const data = requestSnap.data() || {};
      if (data.status !== 'pending') throw new Error('Cette demande a déjà été traitée.');
      const email = normalizeSupportStaffEmail(data.email);
      if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email === getSupportOwnerEmail()) {
        throw new Error('L’adresse e-mail de cette demande n’est pas valide.');
      }
      if (action === 'approved') {
        const staffRef = adminDb.collection('supportStaff').doc(supportStaffDocumentId(email));
        transaction.set(staffRef, {
          email,
          status: 'active',
          approvedByUid: decoded.uid,
          approvedByEmail: normalizeSupportStaffEmail(decoded.email),
          approvedAt: FieldValue.serverTimestamp(),
          updatedAt: FieldValue.serverTimestamp(),
        }, { merge: true });
      }
      transaction.set(requestRef, {
        status: action,
        decidedByUid: decoded.uid,
        decidedByEmail: normalizeSupportStaffEmail(decoded.email),
        decidedAt: FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp(),
      }, { merge: true });
    });
    return NextResponse.json({ success: true, status: action });
  } catch (error) {
    return errorResponse(error.message || 'Impossible de traiter cette demande.', 400);
  }
}

async function handleSupportSend(request) {
  try {
    const decoded = await authenticate(request);
    const staffContext = await getSupportStaffContext(decoded);
    const adminMode = Boolean(staffContext);
    const body = await request.json();
    const conversationIdInput = String(body.conversationId || '').trim();
    // Les réponses depuis les notifications portent un jeton HMAC lié au compte
    // Firebase connecté et à cette conversation. Les messages de l'interface
    // normale continuent d'utiliser l'authentification et les contrôles de propriété.
    const notificationReplyToken = String(body.supportReplyToken || '').trim();
    const notificationReplyAuthorized = Boolean(notificationReplyToken)
      && verifySupportNotificationReplyToken(notificationReplyToken, decoded.uid, conversationIdInput);
    if (notificationReplyToken && !notificationReplyAuthorized) {
      return errorResponse('Le jeton de réponse à la notification est invalide ou expiré.', 403);
    }
    const targetUserIdInput = adminMode ? String(body.targetUserId || '').trim().slice(0, 150) : '';
    if (adminMode && !conversationIdInput && !targetUserIdInput) return errorResponse('Choisis un utilisateur avant de démarrer une conversation.', 400);
    if (!adminMode && body.targetUserId) return errorResponse('Tu ne peux pas démarrer une conversation au nom d’un autre compte.', 403);

    const text = sanitizeSupportText(body.text);
    const attachments = sanitizeSupportAttachments(body.attachments);
    let paymentClaimData = null;
    if (body.category === 'payment_claim') {
      if (adminMode || conversationIdInput || body.targetUserId) return errorResponse('Une réclamation de paiement doit être envoyée depuis le compte du client.', 403);
      if (attachments.length > 2) return errorResponse('Tu peux joindre au maximum deux captures à une réclamation de paiement.', 400);
      const reference = String(body.paymentClaim?.reference || '').trim();
      if (!reference || reference.includes('/')) return errorResponse('Référence de paiement invalide.', 400);
      const depositSnap = await adminDb.collection('deposits').doc(reference).get();
      if (!depositSnap.exists || depositSnap.data()?.userId !== decoded.uid) return errorResponse('Cette transaction ne correspond pas à ton compte.', 404);
      const deposit = depositSnap.data() || {};
      const canonicalStatus = resolvePaymentStatus(deposit.status, deposit.createdAt);
      if (!isPaymentClaimableStatus(canonicalStatus)) {
        return errorResponse('Seuls les paiements échoués, annulés, expirés ou en vérification peuvent faire l’objet de ce signalement.', 409);
      }
      if (canonicalStatus === 'RECONCILIATION_REQUIRED' && normalizePaymentStatus(deposit.status) !== canonicalStatus) {
        await adminDb.collection('deposits').doc(reference).set({
          status: canonicalStatus,
          providerStatus: deposit.providerStatus || deposit.status || null,
          reconciliationRequiredAt: FieldValue.serverTimestamp(),
          updatedAt: FieldValue.serverTimestamp(),
        }, { merge: true });
      }
      paymentClaimData = {
        reference,
        amount: Math.max(0, Number(deposit.amount) || 0),
        currency: String(deposit.currency || 'XAF').toUpperCase().slice(0, 3),
        provider: String(deposit.provider || deposit.method || 'Prestataire de paiement').slice(0, 60),
        providerStatus: String(deposit.providerStatus || deposit.status || '').slice(0, 80),
        canonicalStatus,
        status: 'pending',
        createdAt: FieldValue.serverTimestamp(),
      };
    }
    const replyToMessageId = String(body.replyToMessageId || '').trim().slice(0, 150);
    if (replyToMessageId && !/^[A-Za-z0-9_-]{1,150}$/.test(replyToMessageId)) return errorResponse('Message cité invalide.', 400);
    const requestedWallpaper = ['savings', 'wallet', 'growth'].includes(body.wallpaper) ? body.wallpaper : '';
    const requestedSupportAgent = adminMode && body.supportAgentId
      ? SUPPORT_AGENTS.find((agent) => agent.id === String(body.supportAgentId))
      : null;
    if (adminMode && body.supportAgentId && !requestedSupportAgent) return errorResponse('Le profil du conseiller choisi est invalide.', 400);
    if (!text && !attachments.length) return errorResponse('Écris un message ou joins un fichier avant de l’envoyer.', 400);

    const profileRef = adminDb.collection('users').doc(decoded.uid);
    const profileSnap = await profileRef.get();
    const profile = profileSnap.exists ? profileSnap.data() || {} : {};
    const clientMessageId = String(body.clientMessageId || '').trim().slice(0, 100);
    if (clientMessageId && !/^[A-Za-z0-9_-]{8,100}$/.test(clientMessageId)) return errorResponse('Identifiant de message invalide.', 400);
    const generatedConversationId = !conversationIdInput && clientMessageId
      ? createHash('sha256').update(adminMode
        ? decoded.uid + ':' + targetUserIdInput + ':support-conversation:' + clientMessageId
        : decoded.uid + ':support-conversation:' + clientMessageId).digest('hex')
      : '';
    const conversationRef = conversationIdInput
      ? adminDb.collection('supportConversations').doc(supportConversationId(conversationIdInput))
      : generatedConversationId
        ? adminDb.collection('supportConversations').doc(generatedConversationId)
        : adminDb.collection('supportConversations').doc();
    const messagesRef = conversationRef.collection('messages');
    const replyToMessageRef = replyToMessageId ? messagesRef.doc(replyToMessageId) : null;
    const messageDocumentId = clientMessageId ? createHash('sha256').update(decoded.uid + ':' + clientMessageId).digest('hex') : '';
    const messageRef = messageDocumentId ? messagesRef.doc(messageDocumentId) : messagesRef.doc();
    const now = Timestamp.now();
    const role = adminMode ? 'admin' : 'user';
    const actorEmail = normalizeSupportStaffEmail(decoded.email || profile.email || '');
    const senderName = adminMode
      ? String(profile.displayName || decoded.name || (staffContext.role === 'owner' ? 'NAPOPOLO EXAUCE' : actorEmail.split('@')[0]) || 'Support Pata').trim().slice(0, 100)
      : String(profile.displayName || decoded.name || 'Utilisateur Pata').trim().slice(0, 100);
    const preview = buildSupportPreview(text, attachments);
    const conversationData = await adminDb.runTransaction(async (transaction) => {
      const currentSnap = await transaction.get(conversationRef);
      if (conversationIdInput && !currentSnap.exists) throw new Error('Cette conversation n’existe plus.');
      const current = currentSnap.exists ? currentSnap.data() || {} : {};
      const existingMessageSnap = clientMessageId ? await transaction.get(messageRef) : null;
      if (existingMessageSnap?.exists) {
        const existingMessage = existingMessageSnap.data() || {};
        if (existingMessage.senderUid !== decoded.uid || existingMessage.senderRole !== role) throw new Error('Cet identifiant de message a déjà été utilisé.');
        return { ...current, id: conversationRef.id, duplicate: true, existingMessage };
      }
      if (conversationIdInput && !adminMode && current.userId !== decoded.uid) throw new Error('Tu n’as pas accès à cette conversation.');
      const replyToMessageSnap = replyToMessageRef ? await transaction.get(replyToMessageRef) : null;
      if (replyToMessageRef && (!replyToMessageSnap?.exists || replyToMessageSnap.data()?.deletedAt)) {
        throw new Error('Le message auquel tu souhaites répondre n’est plus disponible.');
      }
      const replyToData = replyToMessageSnap?.exists ? replyToMessageSnap.data() || {} : null;
      const targetUid = adminMode ? String(current.userId || targetUserIdInput) : decoded.uid;
      if (!targetUid) throw new Error('Compte utilisateur associé à cette conversation introuvable.');
      if (adminMode && !conversationIdInput && currentSnap.exists && String(current.userId || '') !== targetUid) {
        throw new Error('Cette conversation existe déjà pour un autre compte.');
      }
      const userProfileSnap = adminMode ? await transaction.get(adminDb.collection('users').doc(targetUid)) : profileSnap;
      if (adminMode && !userProfileSnap.exists) throw new Error('Le profil de cet utilisateur est introuvable.');
      const userProfile = userProfileSnap?.exists ? userProfileSnap.data() || {} : {};
      const assignedAgent = requestedSupportAgent || SUPPORT_AGENTS.find((agent) => agent.id === current.supportAgentId) || getSupportAgent(conversationRef.id);
      const userPhotoURL = isValidSupportProfilePhotoURL(userProfile.photoURL) ? userProfile.photoURL : '';
      const messageSenderName = adminMode ? assignedAgent.name : senderName;
      const messageSenderPhotoURL = adminMode ? assignedAgent.avatar : userPhotoURL;
      const replyAgent = replyToData?.senderRole === 'admin'
        ? SUPPORT_AGENTS.find((agent) => agent.id === replyToData.senderAgentId)
        : null;
      const replyTo = replyToData ? {
        id: replyToMessageRef.id,
        senderRole: replyToData.senderRole === 'admin' ? 'admin' : 'user',
        senderName: String(replyAgent?.name || replyToData.senderName || 'Utilisateur').slice(0, 100),
        text: String(sanitizeSupportText(replyToData.text) || (replyToData.attachments?.length ? 'Pièce jointe' : 'Message')).slice(0, 180),
      } : null;
      const unreadForAdmin = role === 'user';
      const unreadForUser = role === 'admin';
      const next = {
        userId: targetUid,
        userName: String(current.userName || userProfile.displayName || 'Utilisateur Pata').slice(0, 100),
        userEmail: String(current.userEmail || (adminMode ? userProfile.email || '' : actorEmail) || userProfile.email || '').slice(0, 180),
        userPhotoURL,
        supportAgentId: assignedAgent.id,
        supportAgentName: assignedAgent.name,
        supportAgentRole: assignedAgent.role,
        supportAgentAvatar: assignedAgent.avatar,
        wallpaper: adminMode
          ? (['savings', 'wallet', 'growth'].includes(current.wallpaper) ? current.wallpaper : 'savings')
          : (requestedWallpaper || (['savings', 'wallet', 'growth'].includes(current.wallpaper) ? current.wallpaper : 'savings')),
        category: paymentClaimData ? 'payment_claim' : (current.category === 'payment_claim' ? 'payment_claim' : 'general'),
        paymentClaim: paymentClaimData || current.paymentClaim || null,
        // Any new message reopens a previously closed thread so it returns to the active inbox.
        status: 'open',
        lastMessagePreview: preview,
        lastMessageSender: role,
        lastMessageAt: now,
        updatedAt: now,
        unreadForAdmin,
        unreadForUser,
        ...(role === 'admin' ? { lastSeenByAdminAt: now } : { lastSeenByUserAt: now }),
        messageCount: Math.max(0, Number(current.messageCount) || 0) + 1,
        ...(currentSnap?.exists ? {} : { createdAt: now }),
      };
      transaction.set(conversationRef, next, { merge: true });
      transaction.create(messageRef, {
        senderUid: decoded.uid,
        senderRole: role,
        senderName: messageSenderName,
        senderPhotoURL: messageSenderPhotoURL,
        senderAgentId: adminMode ? assignedAgent.id : '',
        senderEmail: actorEmail,
        text,
        attachments,
        replyTo,
        createdAt: now,
        deliveredAt: null,
        readAt: null,
      });
      return { ...current, ...next, id: conversationRef.id, targetUid, userProfile, senderName: messageSenderName, senderPhotoURL: messageSenderPhotoURL, senderAgentId: adminMode ? assignedAgent.id : '', userName: next.userName, userEmail: next.userEmail, replyTo };
    });

    if (conversationData.duplicate) {
      const existing = conversationData.existingMessage || {};
      const createdAt = existing.createdAt;
      return NextResponse.json({
        success: true,
        duplicate: true,
        conversation: serializeSupportConversation({ id: conversationRef.id, data: () => conversationData }),
        message: {
          id: messageRef.id,
          senderUid: String(existing.senderUid || decoded.uid),
          senderRole: existing.senderRole === 'admin' ? 'admin' : 'user',
          senderName: String(existing.senderName || senderName),
          senderPhotoURL: String(existing.senderPhotoURL || ''),
          senderAgentId: String(existing.senderAgentId || ''),
          text: existing.deletedAt ? '' : String(existing.text || ''),
          attachments: existing.deletedAt ? [] : (Array.isArray(existing.attachments) ? existing.attachments : []),
          isDeleted: Boolean(existing.deletedAt),
          replyTo: existing.replyTo || null,
          createdAt: supportTimestamp(createdAt),
          deliveredAt: supportTimestamp(existing.deliveredAt),
          notificationSentAt: supportTimestamp(existing.notificationSentAt),
          readAt: supportTimestamp(existing.readAt),
          cursor: createdAt?.seconds != null && createdAt?.nanoseconds != null ? String(createdAt.seconds) + ':' + String(createdAt.nanoseconds) : '',
        },
      });
    }

    let notificationDelivered = false;
    if (!adminMode) {
      const staffEmails = new Set([getSupportOwnerEmail()]);
      const agentsSnap = await adminDb.collection('supportStaff').where('status', '==', 'active').limit(50).get().catch(() => null);
      (agentsSnap?.docs || []).forEach((document) => {
        const email = normalizeSupportStaffEmail(document.data()?.email);
        if (email) staffEmails.add(email);
      });
      const notificationResults = await Promise.all([...staffEmails].map(async (email) => {
        const account = await adminAuth.getUserByEmail(email).catch(() => null);
        if (!account) return false;
        const recipientRef = adminDb.collection('users').doc(account.uid);
        const recipientSnap = await recipientRef.get().catch(() => null);
        if (!recipientSnap?.exists) return false;
        return persistSupportNotification(recipientRef, recipientSnap.data() || {}, {
          title: conversationIdInput ? 'Nouveau message au support Pata' : 'Nouvelle demande de support',
          body: String(senderName + ' : ' + (preview || 'Une pièce jointe a été envoyée.')).slice(0, 220),
          conversationId: conversationRef.id,
          messageId: messageRef.id,
          nativeReplyToken: createSupportNotificationReplyToken(account.uid, conversationRef.id),
          nativeReplyTokenRequired: true,
        }, request);
      }));
      notificationDelivered = notificationResults.some(Boolean);

      if (!conversationIdInput) {
        try {
          const safe = (value) => String(value || '').replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
          const appUrl = getPataAppUrl(request);
          const html = '<div style="font-family:Arial,sans-serif;color:#17231f;max-width:600px;margin:auto;padding:24px"><p style="color:#0b5c46;font-weight:700">PATA · SERVICE CLIENT</p><h2>Nouvelle conversation de support</h2><p><strong>Client :</strong> ' + safe(conversationData.userName) + '</p><p><strong>E-mail :</strong> ' + safe(conversationData.userEmail) + '</p><div style="background:#f3f7f4;padding:16px;border-radius:12px;white-space:pre-wrap">' + safe(text || 'Le client a joint un fichier.') + '</div><p>Pièces jointes : ' + attachments.length + '</p><p><a href="' + appUrl + '/support?conversation=' + encodeURIComponent(conversationRef.id) + '" style="display:inline-block;padding:13px 18px;background:#0b5c46;color:#fff;text-decoration:none;border-radius:8px;font-weight:700">Ouvrir la conversation</a></p><p style="color:#64748b;font-size:12px">Cette alerte est envoyée uniquement au démarrage d’une nouvelle conversation.</p></div>';
          await sendPataEmail({
            to: getSupportOwnerEmail(),
            subject: 'Pata · Nouvelle demande de support de ' + String(conversationData.userName || 'un utilisateur').slice(0, 80),
            html,
            idempotencyKey: 'pata-support-new-' + conversationRef.id,
          });
        } catch (emailError) {
          console.warn('[PATA SUPPORT NEW CONVERSATION EMAIL]', emailError?.message || emailError);
        }
      }
    } else {
      const recipientRef = adminDb.collection('users').doc(String(conversationData.userId || ''));
      const recipientSnap = await recipientRef.get().catch(() => null);
      notificationDelivered = await persistSupportNotification(recipientRef, recipientSnap?.exists ? recipientSnap.data() || {} : {}, {
        title: ('Support Pata · ' + String(conversationData.supportAgentName || 'Équipe client')).slice(0, 80),
        body: String(preview || 'Une pièce jointe a été envoyée.').slice(0, 220),
        conversationId: conversationRef.id,
        messageId: messageRef.id,
      }, request);
    }

    if (notificationDelivered) {
      await messageRef.set({ notificationSentAt: FieldValue.serverTimestamp() }, { merge: true })
        .catch((error) => console.warn('[PATA SUPPORT NOTIFICATION SENT]', error?.message || error));
    }
    return NextResponse.json({
      success: true,
      conversation: serializeSupportConversation({ id: conversationRef.id, data: () => conversationData }),
      message: {
        id: messageRef.id,
        senderUid: decoded.uid,
        senderRole: role,
        senderName: conversationData.senderName || senderName,
        senderPhotoURL: conversationData.senderPhotoURL || '',
        senderAgentId: conversationData.senderAgentId || '',
        text,
        attachments,
        replyTo: conversationData.replyTo || null,
        isDeleted: false,
        createdAt: now.toDate().toISOString(),
        deliveredAt: null,
        notificationSentAt: notificationDelivered ? now.toDate().toISOString() : null,
        readAt: null,
        cursor: String(now.seconds) + ':' + String(now.nanoseconds),
      },
    });
  } catch (error) {
    return errorResponse(error.message || 'Impossible d’envoyer ce message au support.', 400);
  }
}


async function handleSupportDeleteMessage(request) {
  try {
    const decoded = await authenticate(request);
    const adminMode = Boolean(await getSupportStaffContext(decoded));
    const body = await request.json().catch(() => ({}));
    const conversationId = supportConversationId(body.conversationId);
    const messageId = String(body.messageId || '').trim().slice(0, 150);
    if (!/^[A-Za-z0-9_-]{1,150}$/.test(messageId)) return errorResponse('Message invalide.', 400);

    const conversationRef = adminDb.collection('supportConversations').doc(conversationId);
    const messageRef = conversationRef.collection('messages').doc(messageId);
    const deleted = await adminDb.runTransaction(async (transaction) => {
      const conversationSnap = await transaction.get(conversationRef);
      if (!conversationSnap.exists) throw new Error('Cette conversation n’existe plus.');
      const conversation = conversationSnap.data() || {};
      if (!adminMode && conversation.userId !== decoded.uid) throw new Error('Tu n’as pas accès à cette conversation.');
      const messageSnap = await transaction.get(messageRef);
      if (!messageSnap.exists) throw new Error('Ce message n’existe plus.');
      const message = messageSnap.data() || {};
      if (!adminMode && String(message.senderUid || '') !== decoded.uid) {
        throw new Error('Tu peux supprimer uniquement les messages que tu as envoyés.');
      }
      if (message.deletedAt) return false;
      transaction.set(messageRef, {
        text: '',
        attachments: [],
        deletedAt: FieldValue.serverTimestamp(),
        deletedByUid: decoded.uid,
      }, { merge: true });
      transaction.set(conversationRef, {
        messageCount: Math.max(0, (Number(conversation.messageCount) || 0) - 1),
        updatedAt: FieldValue.serverTimestamp(),
      }, { merge: true });
      return true;
    });

    if (deleted) {
      const recentMessages = await conversationRef.collection('messages')
        .orderBy('createdAt', 'desc').limit(100).get();
      const latest = recentMessages.docs.find((document) => document.id !== messageId && !document.data()?.deletedAt);
      const latestData = latest?.data() || null;
      await conversationRef.set({
        lastMessagePreview: latestData ? buildSupportPreview(latestData.text || '', latestData.attachments || []) : '',
        lastMessageSender: latestData?.senderRole === 'admin' ? 'admin' : 'user',
        lastMessageAt: latestData?.createdAt || null,
        updatedAt: FieldValue.serverTimestamp(),
      }, { merge: true });
    }

    const updatedSnap = await conversationRef.get();
    return NextResponse.json({
      success: true,
      alreadyDeleted: !deleted,
      conversation: serializeSupportConversation({ id: updatedSnap.id, data: () => updatedSnap.data() || {} }),
    });
  } catch (error) {
    return errorResponse(error.message || 'Impossible de supprimer ce message.', 400);
  }
}


async function handleSupportWallpaper(request) {
  try {
    const decoded = await authenticate(request);
    if (await getSupportStaffContext(decoded)) {
      return errorResponse('Le fond de discussion est choisi par le client.', 403);
    }
    const body = await request.json().catch(() => ({}));
    const conversationId = supportConversationId(body.conversationId);
    const wallpaper = String(body.wallpaper || '');
    if (!['savings', 'wallet', 'growth'].includes(wallpaper)) {
      return errorResponse('Choisis un fond de discussion valide.', 400);
    }
    const conversationRef = adminDb.collection('supportConversations').doc(conversationId);
    const snapshot = await conversationRef.get();
    if (!snapshot.exists) return errorResponse('Cette conversation n’existe plus.', 404);
    const conversation = snapshot.data() || {};
    if (String(conversation.userId || '') !== decoded.uid) {
      return errorResponse('Tu ne peux modifier que le fond de tes propres conversations.', 403);
    }
    // Do not touch updatedAt: changing the wallpaper must not reorder the support inbox.
    await conversationRef.set({
      wallpaper,
      wallpaperUpdatedAt: FieldValue.serverTimestamp(),
    }, { merge: true });
    const updated = await conversationRef.get();
    return NextResponse.json({
      success: true,
      conversation: serializeSupportConversation({ id: updated.id, data: () => updated.data() || {} }),
    });
  } catch (error) {
    return errorResponse(error.message || 'Impossible d’enregistrer le fond de cette conversation.', 400);
  }
}

async function handleSupportPresence(request) {
  try {
    const decoded = await authenticate(request);
    if (request.method === 'POST') {
      const staffContext = await getSupportStaffContext(decoded);
      if (!staffContext) return errorResponse('Accès réservé à l’équipe du support.', 403);
      await adminDb.collection('supportPresence').doc(decoded.uid).set({
        uid: decoded.uid,
        email: staffContext.email,
        role: staffContext.role,
        onlineUntil: Date.now() + 90000,
        updatedAt: FieldValue.serverTimestamp(),
      }, { merge: true });
    }
    const snapshot = await adminDb.collection('supportPresence').where('onlineUntil', '>', Date.now()).limit(1).get();
    const data = snapshot.docs[0]?.data() || {};
    const onlineUntil = Number(data.onlineUntil || 0);
    return NextResponse.json({ success: true, online: onlineUntil > Date.now(), onlineUntil });
  } catch (error) {
    return errorResponse(error.message || 'Impossible de vérifier la présence du support.', 401);
  }
}

async function handleSupportAssign(request) {
  try {
    const decoded = await authenticate(request);
    if (!(await getSupportStaffContext(decoded))) return errorResponse('Accès réservé à l’équipe du support.', 403);
    const body = await request.json().catch(() => ({}));
    const conversationId = supportConversationId(body.conversationId);
    const agent = SUPPORT_AGENTS.find((item) => item.id === String(body.supportAgentId || ''));
    if (!agent) return errorResponse('Choisis un profil du support valide.', 400);

    const conversationRef = adminDb.collection('supportConversations').doc(conversationId);
    const snapshot = await conversationRef.get();
    if (!snapshot.exists) return errorResponse('Cette conversation n’existe plus.', 404);
    await conversationRef.set({
      supportAgentId: agent.id,
      supportAgentName: agent.name,
      supportAgentRole: agent.role,
      supportAgentAvatar: agent.avatar,
      assignedByUid: decoded.uid,
      assignedAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
    }, { merge: true });
    const updated = await conversationRef.get();
    const updatedData = updated.data() || {};
    const directorySnap = await adminDb.collection('userDirectory').doc(String(updatedData.userId || '')).get().catch(() => null);
    const directory = directorySnap?.exists ? directorySnap.data() || {} : {};
    let assignedUserPhotoURL = isValidSupportProfilePhotoURL(updatedData.userPhotoURL)
      ? updatedData.userPhotoURL
      : (isValidSupportProfilePhotoURL(directory.photoURL) ? directory.photoURL : '');
    if (!assignedUserPhotoURL) {
      const profileSnap = await adminDb.collection('users').doc(String(updatedData.userId || '')).get().catch(() => null);
      const profile = profileSnap?.exists ? profileSnap.data() || {} : {};
      if (isValidSupportProfilePhotoURL(profile.photoURL)) assignedUserPhotoURL = profile.photoURL;
    }
    const enrichedData = { ...updatedData, userPhotoURL: assignedUserPhotoURL };
    return NextResponse.json({
      success: true,
      conversation: serializeSupportConversation({ id: updated.id, data: () => enrichedData }),
    });
  } catch (error) {
    return errorResponse(error.message || 'Impossible de changer le conseiller de cette conversation.', 400);
  }
}

async function handleSupportPaymentClaimDecision(request) {
  try {
    const decoded = await authenticate(request);
    const staffContext = await getSupportStaffContext(decoded);
    if (!staffContext) return errorResponse('Accès réservé à l’équipe du support.', 403);
    const body = await request.json().catch(() => ({}));
    const conversationId = supportConversationId(body.conversationId);
    const decision = String(body.decision || '').trim().toLowerCase();
    if (!['accepted', 'rejected'].includes(decision)) return errorResponse('Choisis une décision valide.', 400);
    const decisionMessage = sanitizeSupportText(body.message || (
      decision === 'accepted'
        ? 'Ta réclamation de paiement a été acceptée par le support Pata. Consulte le message du support pour connaître la suite.'
        : 'Après vérification, le support Pata n’a pas pu accepter ta réclamation. Consulte le message du support pour connaître les détails.'
    ));
    if (!decisionMessage) return errorResponse('Ajoute un message pour expliquer la décision.', 400);

    const conversationRef = adminDb.collection('supportConversations').doc(conversationId);
    const messageRef = conversationRef.collection('messages').doc();
    const now = Timestamp.now();
    const assignedAgent = SUPPORT_AGENTS.find((agent) => agent.id === String(body.supportAgentId || ''))
      || getSupportAgent(conversationId);
    let conversationData = null;
    await adminDb.runTransaction(async (transaction) => {
      const snapshot = await transaction.get(conversationRef);
      if (!snapshot.exists) throw new Error('Cette réclamation n’existe plus.');
      const current = snapshot.data() || {};
      if (current.category !== 'payment_claim' || !current.paymentClaim) throw new Error('Cette conversation n’est pas une réclamation de paiement.');
      const currentDecision = String(current.paymentClaim.status || 'pending');
      if (['accepted', 'rejected'].includes(currentDecision)) throw new Error('Cette réclamation a déjà été traitée.');
      const nextClaim = {
        ...current.paymentClaim,
        status: decision,
        decisionMessage,
        decidedAt: now,
        decidedByUid: decoded.uid,
        decidedByEmail: normalizeSupportStaffEmail(decoded.email),
      };
      transaction.update(conversationRef, {
        paymentClaim: nextClaim,
        status: 'closed',
        lastMessagePreview: decisionMessage.slice(0, 160),
        lastMessageSender: 'admin',
        lastMessageAt: now,
        updatedAt: now,
        unreadForAdmin: false,
        unreadForUser: true,
        lastSeenByAdminAt: now,
        messageCount: Math.max(0, Number(current.messageCount) || 0) + 1,
      });
      transaction.create(messageRef, {
        senderUid: decoded.uid,
        senderRole: 'admin',
        senderName: assignedAgent.name,
        senderPhotoURL: assignedAgent.avatar,
        senderAgentId: assignedAgent.id,
        senderEmail: normalizeSupportStaffEmail(decoded.email),
        text: decisionMessage,
        attachments: [],
        replyTo: null,
        createdAt: now,
        deliveredAt: null,
        readAt: null,
      });
      conversationData = { ...current, paymentClaim: nextClaim, status: 'closed', userId: String(current.userId || ''), userName: String(current.userName || 'Utilisateur Pata'), userEmail: String(current.userEmail || ''), id: conversationId };
    });

    const userRef = adminDb.collection('users').doc(conversationData.userId);
    const userSnap = await userRef.get();
    const userProfile = userSnap.exists ? userSnap.data() || {} : {};
    const title = decision === 'accepted' ? 'Réclamation de paiement acceptée' : 'Réclamation de paiement refusée';
    const notificationBody = decision === 'accepted'
      ? 'Le support Pata a accepté ta réclamation. Ouvre la conversation pour lire sa réponse.'
      : 'Le support Pata a traité ta réclamation. Ouvre la conversation pour lire sa réponse.';
    if (userSnap.exists) {
      await persistSupportNotification(userRef, userProfile, {
        title,
        body: notificationBody,
        conversationId,
        messageId: messageRef.id,
      }, request);
    }

    const recipientEmail = normalizeSupportStaffEmail(conversationData.userEmail || userProfile.email);
    if (recipientEmail.includes('@')) {
      const safe = (value) => String(value || '').replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
      const appUrl = getPataAppUrl(request);
      const emailHtml = '<div style="font-family:Arial,sans-serif;color:#17231f;max-width:600px;margin:auto;padding:24px"><p style="color:#0b5c46;font-weight:700">PATA · SERVICE CLIENT</p><h2>' + safe(title) + '</h2><p>Bonjour ' + safe(conversationData.userName) + ',</p><div style="background:#f3f7f4;padding:16px;border-radius:12px;white-space:pre-wrap">' + safe(decisionMessage) + '</div><p>Référence de paiement : ' + safe(conversationData.paymentClaim?.reference || '') + '</p><p><a href="' + appUrl + '/support?conversation=' + encodeURIComponent(conversationId) + '" style="display:inline-block;padding:13px 18px;background:#0b5c46;color:#fff;text-decoration:none;border-radius:8px;font-weight:700">Lire la réponse dans Pata</a></p></div>';
      await sendPataEmail({
        to: recipientEmail,
        subject: 'Pata · ' + title,
        html: emailHtml,
        idempotencyKey: 'pata-payment-claim-decision-' + conversationId + '-' + decision,
      }).catch((emailError) => console.warn('[PATA PAYMENT CLAIM EMAIL]', emailError?.message || emailError));
    }
    return NextResponse.json({
      success: true,
      decision,
      conversationId,
      messageId: messageRef.id,
      notificationStored: userSnap.exists,
    });
  } catch (error) {
    return errorResponse(error.message || 'Impossible de traiter cette réclamation.', 400);
  }
}

async function handleSupportClose(request) {
  try {
    const decoded = await authenticate(request);
    if (!(await getSupportStaffContext(decoded))) return errorResponse('Accès réservé à l’équipe du support.', 403);
    const body = await request.json();
    const conversationId = supportConversationId(body.conversationId);
    const conversationRef = adminDb.collection('supportConversations').doc(conversationId);
    const snapshot = await conversationRef.get();
    if (!snapshot.exists) return errorResponse('Cette conversation n’existe plus.', 404);
    await conversationRef.set({
      status: 'closed',
      closedAt: FieldValue.serverTimestamp(),
      unreadForUser: true,
      updatedAt: FieldValue.serverTimestamp(),
    }, { merge: true });
    const data = snapshot.data() || {};
    const assignedAgent = SUPPORT_AGENTS.find((agent) => agent.id === data.supportAgentId) || getSupportAgent(conversationId);
    const userRef = adminDb.collection('users').doc(String(data.userId || ''));
    const userSnap = await userRef.get();
    if (userSnap.exists) await persistSupportNotification(userRef, userSnap.data() || {}, {
      title: ('Support Pata · ' + assignedAgent.name).slice(0, 80),
      body: 'Ta conversation avec le service client Pata a été clôturée. Tu peux nous écrire à nouveau pour ouvrir une nouvelle demande.',
      conversationId,
      messageId: 'closed',
    }, request);
    return NextResponse.json({ success: true });
  } catch (error) {
    return errorResponse(error.message || 'Impossible de clôturer cette conversation.', 400);
  }
}

async function handleSupportReopen(request) {
  try {
    const decoded = await authenticate(request);
    if (!(await getSupportStaffContext(decoded))) return errorResponse('Accès réservé à l’équipe du support.', 403);
    const body = await request.json();
    const conversationId = supportConversationId(body.conversationId);
    const conversationRef = adminDb.collection('supportConversations').doc(conversationId);
    const snapshot = await conversationRef.get();
    if (!snapshot.exists) return errorResponse('Cette conversation n’existe plus.', 404);
    await conversationRef.set({
      status: 'open',
      reopenedAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
    }, { merge: true });
    return NextResponse.json({ success: true });
  } catch (error) {
    return errorResponse(error.message || 'Impossible de rouvrir cette conversation.', 400);
  }
}

const ROUTES = {
  'payments/catalog': { GET: handlePaymentCatalog },
  'payments/quote': { POST: handlePaymentQuote },
  'payments/otp': { POST: handleAshtechPaymentOtp },
  'payments/status': { POST: handleUnifiedPaymentStatus },
  'payments/webhook': { POST: handleAshtechPaymentWebhook },
  'payments/saspay/webhook': { POST: handleSasPayPaymentWebhook },
  'payments/public/status': { POST: handlePublicBusinessAshtechStatus },
  'payments/public/otp': { POST: handlePublicBusinessAshtechOtp },
  'goals/pay-direct': { POST: handleGoalDirectCheckout },
  'fapshi/checkout':       { POST: handleFapshiCheckout },
  'fapshi/webhook':        { POST: handleFapshiWebhook },
  'fapshi/status':         { POST: handleFapshiStatus },
  'subscription/checkout': { POST: handleSubscriptionCheckout },
  'subscription/pay-balance': { POST: handleSubscriptionPayWithBalance },
  'subscription/webhook':  { POST: handleSubscriptionWebhook },
  'wallet/fund-goal':      { POST: handleFundGoal },
  'goals/repay':           { POST: handleRepayLoan },
  'goals/withdraw':        { POST: (request) => handleGoalWithdrawalRequest(request, 'withdraw') },
  'goals/payout-destination': { POST: handleSaveGoalPayoutDestination },
  'cotisations/payout-destination': { POST: handleSaveCotisationPayoutDestination },
  'goals/cancel':          { POST: (request) => handleGoalWithdrawalRequest(request, 'cancel') },
  'fapshi/payout-webhook': { POST: handleFapshiPayoutWebhook },
  'admin/unlock': { POST: handleAdminUnlock },
  'support/conversations': { GET: handleSupportConversations },
  'support/messages': { GET: handleSupportMessages, POST: handleSupportSend },
  'support/messages/delete': { POST: handleSupportDeleteMessage },
  'support/wallpaper': { POST: handleSupportWallpaper },
  'support/assign': { POST: handleSupportAssign },
  'support/users': { GET: handleSupportUserLookup },
  'support/team/request': { POST: handleSupportTeamRequest },
  'support/presence': { GET: handleSupportPresence, POST: handleSupportPresence },
  'support/close': { POST: handleSupportClose },
  'support/reopen': { POST: handleSupportReopen },
  'support/payment-claim/decision': { POST: handleSupportPaymentClaimDecision },
  'admin/support/team-requests': { GET: handleAdminSupportTeamRequests },
  'admin/support/team-requests/approve': { POST: handleAdminSupportTeamRequestDecision },
  'admin/support/team-requests/reject': { POST: handleAdminSupportTeamRequestDecision },
  'admin/logout': { POST: handleAdminLogout },
  'admin/overview': { GET: handleAdminOverview },
  'admin/monthly-metrics': { GET: handleAdminMonthlyMetrics },
  'admin/monthly-targets': { POST: handleAdminSaveMonthlyTargets },
  'admin/cotisations': { GET: handleAdminCotisations },
  'admin/cotisations/contact': { POST: handleAdminCotisationContact },
  'admin/savings': { GET: handleAdminSavings },
  'admin/notification-recipients': { GET: handleAdminNotificationRecipients },
  'admin/notification-history': { GET: handleAdminNotificationHistory },
  'admin/notifications/send-user': { POST: handleAdminUserNotificationSend },
  'admin/notification-templates': { GET: handleAdminNotificationTemplates },
  'admin/users': { GET: handleAdminUsers },
  'admin/user-detail': { GET: handleAdminUserDetail },
  'admin/user-chat': { GET: handleAdminUserChat },
  'admin/premium/change': { POST: handleAdminPremiumChange },
  'admin/questions': { GET: handleAdminPopularQuestions },
  'admin/question-detail': { GET: handleAdminQuestionDetail },
  'admin/withdrawals': { GET: handleAdminWithdrawals },
  'admin/withdrawal/approve': { POST: handleAdminApproveWithdrawal },
  'admin/withdrawal/reject': { POST: handleAdminRejectWithdrawal },
  'admin/withdrawal/manual-complete': { POST: handleAdminManualWithdrawalComplete },
  'admin/withdrawal/saspay-refresh': { POST: handleAdminSasPayWithdrawalRefresh },
  'admin/withdrawal/manual-complete': { POST: handleAdminManualWithdrawalComplete },
  'admin/withdrawal/saspay-refresh': { POST: handleAdminSasPayWithdrawalRefresh },
  'admin/notifications/broadcast': { POST: handleAdminBroadcast },
  'admin/email/status': { GET: handleAdminEmailStatus },
  'admin/email/test': { POST: handleAdminEmailTest },
  'admin/email/send': { POST: handleAdminEmailSend },
  'email/welcome': { POST: handleWelcomeEmail },
  'security/devices/list': { GET: handleDeviceSessionsList },
  'security/devices/heartbeat': { POST: handleDeviceSessionHeartbeat },
  'security/devices/revoke': { POST: handleDeviceSessionRevoke },
  'security/devices/logout': { POST: handleDeviceSessionLogout },
  'security/pin/status': { GET: handlePinStatus },
  'security/pin/set': { POST: handlePinSet },
  'security/pin/disable': { POST: handlePinDisable },
  'security/pin/verify': { POST: handlePinVerify },
  'security/pin/reset/request': { POST: handlePinResetRequest },
  'security/pin/reset/confirm': { POST: handlePinResetConfirm },
  'referrals/status': { GET: handleReferralStatus },
  'referrals/attribute': { POST: handleReferralAttribute },
  'referrals/transfer': { POST: handleReferralTransfer },
  'referrals/withdraw': { POST: handleReferralWithdrawal },
  'cotisations/pay-referral': { POST: handleCotisationReferralPayment },
  'android/download': { POST: handleAndroidDownloadEvent },
  'profile/activity': { POST: handleProfileActivity },
  'profile/category-targets': { POST: handleCategoryTargets },
  'analytics/income-created': { POST: handleIncomeAnalyticsEvent },
  'automations/run':       { POST: handleAutomationsRun },
  'automations/scheduler': { GET: handleAutomationsScheduler, POST: handleAutomationsScheduler },
  'notifications/subscribe': { POST: (request) => handleNotificationSubscription(request, false) },
  'notifications/unsubscribe': { POST: (request) => handleNotificationSubscription(request, true) },
  'notifications/test': { POST: handleNotificationTest },
  'notifications/status': { GET: handleNotificationStatus },
  'notifications/inbox': { GET: handleNotificationsInbox },
  'notifications/read': { POST: handleNotificationRead },
  'notifications/scheduler': { GET: (request) => handleNotificationScheduler(request, 1), POST: (request) => handleNotificationScheduler(request, 1) },
  'notifications/evening-followup': { GET: (request) => handleNotificationScheduler(request, 2), POST: (request) => handleNotificationScheduler(request, 2) },
  'notifications/weekend-scheduler': { GET: handleWeekendNotificationScheduler, POST: handleWeekendNotificationScheduler },
  'notifications/opportunity': { POST: handleNotificationOpportunity },
  'reports/weekend': { GET: handleWeekendReport },
  'bills/list': { GET: handleBillsList },
  'bills/scan': { POST: handleBillsScan },
  'bills/create': { POST: handleBillsCreate },
  'bills/update': { POST: handleBillsUpdate },
  'bills/delete': { POST: handleBillsDelete },
  'bills/pay': { POST: handleBillsPay },
  'currency/rates':        { GET: handleCurrencyRates },
  'usage/reserve':         { POST: handleReserveQuota },
  'forecasts/vital/save': { POST: handleSaveVitalForecast },
  'forecasts/vital/delete': { POST: handleDeleteVitalForecast },
  'forecasts/duration/save': { POST: handleSaveDurationForecast },
  'forecasts/duration/delete': { POST: handleDeleteDurationForecast },
  'finance/global-summary': { GET: handleGlobalFinanceSummary },
  'incomes/spent': { POST: handleIncomeSpendTotals },
  'incomes/expenses': { GET: handleIncomeExpenseSummary },
  'incomes/add': { POST: handleCreateIncome },
  'incomes/update': { POST: handleUpdateIncome },
  'incomes/delete': { POST: handleDeleteIncome },
  'incomes/pin': { POST: handleIncomePin },
  'projects/financial-summary': { POST: handleProjectFinancialSummary },
  'projects/create': { POST: handleCreateProject },
  'cotisations/invite': { GET: handleCotisationInvitePreview },
  'cotisations/scheduler': { GET: handleCotisationsScheduler, POST: handleCotisationsScheduler },
  'cotisations/create': { POST: handleCotisationCreate },
  'cotisations/update': { POST: handleCotisationUpdate },
  'cotisations/photo': { POST: handleCotisationPhoto },
  'wallet/transactions': { GET: handleWalletTransactions },
  'cotisations/profile-sync': { POST: handleCotisationProfileSync },
  'cotisations/chat/unlock': { POST: handleCotisationChatUnlock },
  'cotisations/chat/purchase': { POST: handleCotisationChatPurchase },
  'cotisations/chat/messages': { GET: handleCotisationChatMessages },
  'cotisations/chat/send': { POST: handleCotisationChatSend },
  'cotisations/chat/message': { PATCH: handleCotisationChatMessageEdit, DELETE: handleCotisationChatMessageDelete },
  'cotisations/join': { POST: handleCotisationJoin },
  'cotisations/reorder': { POST: handleCotisationReorder },
  'cotisations/contact': { POST: handleCotisationContact },
  'cotisations/role': { POST: handleCotisationRole },
  'cotisations/pin': { POST: handleCotisationPin },
  'cotisations/start': { POST: handleCotisationStart },
  'cotisations/pay': { POST: handleCotisationPay },
  'cotisations/withdraw': { POST: handleCotisationWithdrawalRequest },
  'cotisations/list': { GET: handleCotisationsList },
  'cotisations/details': { GET: handleCotisationsList },
  'cotisations/widget': { GET: handleCotisationsWidget },
  'withdrawals/list': { GET: handleUserWithdrawalHistory },
  'projects/update': { POST: handleUpdateProject },
  'projects/delete': { POST: handleDeleteProject },
  'budgets/upsert': { POST: handleUpsertBudget },
  'budgets/upsert-many': { POST: handleUpsertBudgets },
  'budgets/pin': { POST: handleBudgetPin },
  'financial-targets': { GET: handleFinancialTargets, POST: handleFinancialTargets },
  'budgets/templates': { GET: handleBudgetTemplates, POST: handleBudgetTemplates, DELETE: handleBudgetTemplates },
  'goals/deposits-summary': { POST: handleGoalDepositSummaries },
  'goals/create': { POST: handleCreateGoal },
  'goals/update': { POST: handleUpdateGoal },
  'goals/delete': { POST: handleDeleteGoal },
  'debts/search-users': { GET: handleDebtUserSearch },
  'debts/requests': { GET: handleDebtRequestsList },
  'debts/requests/respond': { POST: handleDebtRequestRespond },
  'debts/list': { GET: async (request) => { try { const { uid } = await authenticate(request); const snapshot = await adminDb.collection('users').doc(uid).collection('debts').orderBy('createdAt', 'desc').get(); return NextResponse.json({ success: true, debts: snapshot.docs.filter((doc) => doc.data()?.archived !== true && !doc.data()?.archivedAt).map((doc) => ({ id: doc.id, ...serializeAdminValue(doc.data()) })) }); } catch (error) { return errorResponse(error.message || 'Impossible de charger les dettes.', 401); } } },
  'debts/repayments': { GET: handleDebtRepayments },
  'debts/due-date': { POST: handleDebtDueDate },
  'debts/delete': { POST: handleDeleteDebt },
  'expenses/add':          { POST: handleAddExpense },
  'expenses/update':       { POST: handleUpdateExpense },
  'expenses/update-date-many': { POST: handleUpdateExpensesDateBulk },
  'expenses/reassign-source': { POST: handleReassignExpenseSource },
  'expenses/delete-many': { POST: handleDeleteExpensesBulk },
  'expenses/delete':       { POST: handleDeleteExpense },
  'ai/chats':              { GET: handleAIChats },
  'ai/chat':               { POST: handleAIChat },
  'ai/image':              { POST: handleAIImage },
  'ai/vision':             { POST: handleAIVision },
};

async function dispatch(request, context) {
  const segments = context?.params?.path || [];
  const route = ROUTES[segments.join('/')];
  if (!route || !route[request.method]) return NextResponse.json({ error: 'Route introuvable' }, { status: 404 });
  return route[request.method](request);
}

export { dispatch as GET, dispatch as POST, dispatch as PUT, dispatch as DELETE, dispatch as PATCH };
