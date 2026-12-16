'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { App } from '@capacitor/app';
import { useRouter } from 'next/navigation';
import { Capacitor } from '@capacitor/core';
import { ReceiptText, X, Check, ArrowDownLeft, ArrowUpRight, LoaderCircle, HandCoins, Mic, MessageCircle } from 'lucide-react';
import { useAuth } from '@/hooks/useAuth';
import { useProfile } from '@/hooks/useProfile';
import { Modal } from '@/components/ui/Modal';
import { EXPENSE_CATEGORIES, INCOME_CATEGORIES } from '@/lib/constants';
import { parseQuickCapture } from '@/lib/quickCapture/parser.mjs';
import { parseMobileMoneySms } from '@/lib/sms/parseMobileMoneySms.mjs';
import { PataQuickCapture } from '@/lib/quickCapture/nativePlugin';
import { uploadBillImage } from '@/lib/bills/uploadBillImage.mjs';
import { enqueueOfflineCapture, listOfflineCaptures, removeOfflineCapture } from '@/lib/quickCapture/offlineQueue.mjs';
import { getAvailableIncomeSources, getAvailableIncomeTotal } from '@/lib/finance/availableIncomeSources.mjs';
import { BUSINESS_EXPENSE_CATEGORIES, BUSINESS_INCOME_CATEGORIES } from '@/lib/business/categories.mjs';
import { useBlockingDialog } from '@/hooks/useBlockingDialog';

function restoreOfflineCaptureDraft(item, confirmationMessage = '') {
  const payload = item?.payload || {};
  return {
    id: String(item?.id || payload.idempotencyKey || makeId()),
    nativeCaptureId: String(item?.nativeCaptureId || ''),
    origin: 'offline',
    rawText: '',
    scope: payload.scope === 'business' ? 'business' : 'personal',
    businessId: String(payload.businessId || ''),
    businessAccountId: String(payload.businessAccountId || ''),
    supplierId: String(payload.supplierId || ''),
    personId: String(payload.personId || ''),
    partnerId: String(payload.partnerId || ''),
    clientId: String(payload.clientId || ''),
    investmentName: String(payload.investmentName || ''),
    obligationId: String(payload.obligationId || ''),
    businessInvoiceId: String(payload.businessInvoiceId || ''),
    type: String(payload.type || 'expense'),
    amount: payload.amount == null ? '' : String(payload.amount),
    categoryId: String(payload.categoryId || ''),
    date: String(payload.date || item?.capturedAt || today()).slice(0, 10),
    source: String(payload.source || ''),
    person: String(payload.person || ''),
    note: String(payload.note || ''),
    incomeSourceName: String(payload.incomeSourceName || ''),
    incomeSourceId: String(payload.incomeSourceId || 'all'),
    repaymentDebtId: String(payload.repaymentDebtId || ''),
    incomeFlowType: String(payload.incomeFlowType || 'normal'),
    incomeCounterpartyType: String(payload.incomeCounterpartyType || 'person'),
    incomePerson: String(payload.incomePerson || ''),
    incomeBankName: String(payload.incomeBankName || ''),
    incomePhone: String(payload.incomePhone || ''),
    incomeDueDate: String(payload.incomeDueDate || ''),
    incomeAvailableAsFunding: typeof payload.incomeAvailableAsFunding === 'boolean' ? payload.incomeAvailableAsFunding : null,
    billName: String(payload.name || ''),
    billType: String(payload.billType || 'other'),
    dueDate: String(payload.dueDate || ''),
    frequency: String(payload.frequency || 'once'),
    expenseCategoryId: String(payload.expenseCategoryId || payload.categoryId || 'other'),
    providerName: String(payload.providerName || ''),
    accountReference: String(payload.accountReference || ''),
    sharedImageData: String(item?.sharedImageData || ''),
    imageUrl: String(payload.imageUrl || ''),
    isVariable: payload.isVariable === true,
    confirmationRequired: Boolean(confirmationMessage),
    confirmationMessage: confirmationMessage || '',
    sourceMimeType: '',
    analysisWarning: 'Cette opération avait été saisie hors connexion. Vérifie les informations avant de confirmer.',
  };
}

function premiumActive(profile) {
  const raw = profile?.premiumUntil;
  const date = raw?.toDate ? raw.toDate() : new Date(raw || 0);
  return Number.isFinite(date.getTime()) && date > new Date();
}
const today = () => {
  const date = new Date();
  return date.getFullYear() + '-' + String(date.getMonth() + 1).padStart(2, '0') + '-' + String(date.getDate()).padStart(2, '0');
};
const makeId = () => (globalThis.crypto?.randomUUID ? globalThis.crypto.randomUUID() : 'quick_' + Date.now() + '_' + Math.random().toString(16).slice(2));

export function QuickCaptureCoordinator() {
  const router = useRouter();
  const { user } = useAuth();
  const { profile, loading: profileLoading } = useProfile();
  const premium = premiumActive(profile);
  const [draft, setDraft] = useState(null);
  const [working, setWorking] = useState(false);
  const [notice, setNotice] = useState('');
  const blockingDialogOpen = useBlockingDialog();
  const [budgetPrompt, setBudgetPrompt] = useState(null);
  const [error, setError] = useState('');
  const [captureOptions, setCaptureOptions] = useState({ incomes: [], debts: [], receivables: [], categories: [] });
  const [optionsLoading, setOptionsLoading] = useState(false);
  const [captureOptionsReady, setCaptureOptionsReady] = useState(false);
  const [optionsError, setOptionsError] = useState('');
  const [businesses, setBusinesses] = useState([]);
  const [businessesLoaded, setBusinessesLoaded] = useState(false);
  const [businessesLoading, setBusinessesLoading] = useState(false);
  const [businessAccounts, setBusinessAccounts] = useState({});
  const [businessAccountsLoading, setBusinessAccountsLoading] = useState({});
  const [businessResources, setBusinessResources] = useState({});
  const [businessResourcesLoading, setBusinessResourcesLoading] = useState({});
  const [businessOptionsError, setBusinessOptionsError] = useState('');
  const [voiceOptionsOpen, setVoiceOptionsOpen] = useState(false);
  const [voiceChatOpen, setVoiceChatOpen] = useState(false);
  const [voiceChatText, setVoiceChatText] = useState('');
  const [voiceChatConversationId, setVoiceChatConversationId] = useState('');
  const [voiceChatWorking, setVoiceChatWorking] = useState(false);
  const [voiceChatError, setVoiceChatError] = useState('');
  const syncInProgressRef = useRef(false);
  const offlineSyncInProgressRef = useRef(false);
  useEffect(() => {
    if (!user || !premium || typeof window === 'undefined') return undefined;
    let active = true;
    const synchronizeOfflineOperations = async () => {
      if (!active || !navigator.onLine || offlineSyncInProgressRef.current) return;
      offlineSyncInProgressRef.current = true;
      let synchronized = 0;
      try {
        const queued = await listOfflineCaptures(user.uid);
        for (const item of queued) {
          if (!active || !navigator.onLine || item.uid !== user.uid) break;
          const token = await user.getIdToken();
          const payload = { ...item.payload };
          if (item.sharedImageData && !payload.imageUrl && payload.type === 'bill') {
            payload.imageUrl = await uploadBillImage(item.sharedImageData);
          }
          const response = await fetch('/api/quick-capture', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
            body: JSON.stringify(payload),
          });
          const result = await response.json().catch(() => ({}));
          if (!response.ok || !result.success) {
            if (result.confirmationRequired) {
              setDraft(restoreOfflineCaptureDraft(item,
                result.message || 'Cette opération dépasse une enveloppe budgétaire. Confirme-la pour terminer la synchronisation.'));
              setNotice('Une opération hors connexion attend ta confirmation. Vérifie la fenêtre ouverte puis confirme-la.');
            } else if (response.status >= 400 && response.status < 500 && response.status !== 401 && response.status !== 403) {
              setDraft(restoreOfflineCaptureDraft(item));
              setError(result.error || 'Une précision est nécessaire pour terminer cette opération sauvegardée hors connexion.');
              setNotice('Une opération conservée hors connexion a besoin d’une vérification avant son enregistrement.');
            } else if (response.status === 401 || response.status === 403) {
              setNotice(result.error || 'Reconnecte-toi ou vérifie ton accès Premium pour synchroniser les opérations en attente.');
            }
            break;
          }
          if (result.budgetRecommendation) setBudgetPrompt(result.budgetRecommendation);
          await removeOfflineCapture(item.id);
          if (item.nativeCaptureId) {
            await PataQuickCapture.clearPendingCapture({ id: item.nativeCaptureId }).catch(() => {});
          }
          synchronized += 1;
          if (item.payload?.scope !== 'business') window.dispatchEvent(new Event('pata:income-balances-refresh'));
        }
        if (synchronized > 0 && active) {
          setNotice(synchronized + ' opération(s) sauvegardée(s) hors connexion synchronisée(s) avec Pata.');
        }
      } catch (syncError) {
        if (active && navigator.onLine) {
          console.warn('[PATA OFFLINE SYNC]', syncError?.message || syncError);
        }
      } finally {
        offlineSyncInProgressRef.current = false;
      }
    };
    void synchronizeOfflineOperations();
    const onOnline = () => { void synchronizeOfflineOperations(); };
    const onVisible = () => {
      if (document.visibilityState === 'visible') void synchronizeOfflineOperations();
    };
    window.addEventListener('online', onOnline);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      active = false;
      window.removeEventListener('online', onOnline);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [user, premium]);

  const expenseCategories = useMemo(() => [
    ...EXPENSE_CATEGORIES.filter((item) => !['loan_given', 'debt_repayment'].includes(item.id)),
    ...(captureOptions.categories || []).filter((item) => item.type === 'expense').map((item) => ({
      id: item.id, label: item.label || item.name || item.id, isCustom: true,
    })),
  ], [captureOptions.categories]);
  const incomeCategories = useMemo(() => [
    ...INCOME_CATEGORIES.filter((item) => !['debt_borrowed', 'debt_repayment_received'].includes(item.id)),
    ...(captureOptions.categories || []).filter((item) => item.type === 'income').map((item) => ({
      id: item.id, label: item.label || item.name || item.id, isCustom: true,
    })),
  ], [captureOptions.categories]);

  const loadBusinesses = useCallback(async () => {
    if (businessesLoaded) return businesses;
    if (!user) return [];
    setBusinessesLoading(true);
    setBusinessOptionsError('');
    try {
      const token = await user.getIdToken();
      const response = await fetch('/api/businesses', {
        headers: { Authorization: 'Bearer ' + token },
        cache: 'no-store',
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok || !result.success) throw new Error(result.error || 'Impossible de charger les entreprises.');
      const rows = (Array.isArray(result.businesses) ? result.businesses : [])
        .filter((business) => business.readOnly !== true && business.status !== 'archived');
      setBusinesses(rows);
      setBusinessesLoaded(true);
      if (!rows.length) setBusinessOptionsError('Aucune entreprise modifiable n’est disponible sur ce compte.');
      return rows;
    } catch (loadError) {
      setBusinessOptionsError(loadError?.message || 'Impossible de charger les entreprises.');
      return [];
    } finally {
      setBusinessesLoading(false);
    }
  }, [user, businessesLoaded, businesses]);

  const loadBusinessAccounts = useCallback(async (businessId) => {
    const id = String(businessId || '').trim();
    if (!id || !user) return [];
    if (Array.isArray(businessAccounts[id])) return businessAccounts[id];
    setBusinessOptionsError('');
    setBusinessAccountsLoading((current) => ({ ...current, [id]: true }));
    try {
      const token = await user.getIdToken();
      const response = await fetch('/api/businesses/' + encodeURIComponent(id) + '/accounts', {
        headers: { Authorization: 'Bearer ' + token },
        cache: 'no-store',
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok || !result.success) throw new Error(result.error || 'Impossible de charger les caisses de cette entreprise.');
      const rows = (Array.isArray(result.accounts) ? result.accounts : []).filter((account) => account.active !== false);
      setBusinessAccounts((current) => ({ ...current, [id]: rows }));
      setDraft((current) => {
        if (!current || current.scope !== 'business' || current.businessId !== id) return current;
        const stillAvailable = rows.some((account) => account.id === current.businessAccountId);
        const defaultAccount = rows.find((account) => account.id === 'main') || rows[0];
        return !stillAvailable && defaultAccount
          ? { ...current, businessAccountId: defaultAccount.id }
          : current;
      });
      if (!rows.length) setBusinessOptionsError('Cette entreprise ne possède aucun compte ou aucune caisse active.');
      return rows;
    } catch (loadError) {
      setBusinessOptionsError(loadError?.message || 'Impossible de charger les caisses de cette entreprise.');
      return [];
    } finally {
      setBusinessAccountsLoading((current) => ({ ...current, [id]: false }));
    }
  }, [user, businessAccounts]);

  const loadBusinessResources = useCallback(async (businessId) => {
    const id = String(businessId || '').trim();
    if (!id || !user) return null;
    if (Object.prototype.hasOwnProperty.call(businessResources, id)) return businessResources[id];
    setBusinessResourcesLoading((current) => ({ ...current, [id]: true }));
    setBusinessOptionsError('');
    try {
      const token = await user.getIdToken();
      const response = await fetch('/api/businesses/' + encodeURIComponent(id) + '/capture-options', {
        headers: { Authorization: 'Bearer ' + token }, cache: 'no-store',
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok || !result.success) throw new Error(result.error || 'Impossible de charger les fiches de cette entreprise.');
      const records = result.businessResources || {};
      setBusinessResources((current) => ({ ...current, [id]: records }));
      return records;
    } catch (loadError) {
      setBusinessOptionsError(loadError?.message || 'Impossible de charger les fournisseurs, partenaires, clients et obligations.');
      return null;
    } finally {
      setBusinessResourcesLoading((current) => ({ ...current, [id]: false }));
    }
  }, [user, businessResources]);

  useEffect(() => {
    if (draft?.scope !== 'business') return;
    if (!businessesLoaded) void loadBusinesses();
    if (draft.businessId) {
      void loadBusinessAccounts(draft.businessId);
      void loadBusinessResources(draft.businessId);
    }
  }, [draft?.scope, draft?.businessId, businessesLoaded, loadBusinesses, loadBusinessAccounts, loadBusinessResources]);

  const openDraft = useCallback((rawText = '', forcedType = '', nativeCaptureId = '', origin = 'manual', extracted = null, sharedImageData = '') => {
    const parsed = parseQuickCapture(rawText, new Date(), { categories: captureOptions.categories });
    const type = forcedType || parsed.type || 'expense';
    setError('');
    setDraft({
      id: nativeCaptureId || makeId(),
      nativeCaptureId,
      origin,
      rawText,
      scope: 'personal',
      businessId: '',
      businessAccountId: '',
      supplierId: '',
      personId: '',
      partnerId: '',
      clientId: '',
      investmentName: '',
      obligationId: '',
      businessInvoiceId: '',
      type,
      manualTypeOverride: Boolean(forcedType),
      manualCategoryOverride: false,
      amount: extracted?.totalAmount != null ? String(extracted.totalAmount) : parsed.amount == null ? '' : String(parsed.amount),
      categoryId: extracted?.suggestedCategory || parsed.categoryId || (type === 'income' ? 'other_income' : 'other'),
      date: extracted?.invoiceDate || parsed.date || today(),
      source: parsed.source || (extracted?.merchantName ? String(extracted.merchantName).slice(0, 100) : ''),
      person: parsed.person || '',
      incomeSourceName: parsed.incomeSourceName || '',
      incomeSourceId: parsed.incomeSourceName ? '' : 'all',
      repaymentDebtId: '',
      incomeFlowType: parsed.type === 'debt_borrowed' ? 'debt_borrowed' : 'normal',
      incomeCounterpartyType: 'person',
      incomePerson: parsed.person || '',
      incomeBankName: '',
      incomePhone: '',
      incomeDueDate: parsed.dueDate || '',
      incomeAvailableAsFunding: null,
      note: extracted
        ? [extracted.merchantName, extracted.description, extracted.invoiceNumber ? 'Facture ' + extracted.invoiceNumber : ''].filter(Boolean).join(' · ').slice(0, 250)
        : parsed.note || '',
      billName: extracted?.merchantName ? 'Facture ' + String(extracted.merchantName).slice(0, 80) : parsed.billName || '',
      billType: extracted?.suggestedBillType || parsed.billType || 'other',
      dueDate: extracted?.dueDate || parsed.dueDate || '',
      frequency: parsed.frequency || 'once',
      expenseCategoryId: extracted?.suggestedCategory || parsed.expenseCategoryId || parsed.categoryId || 'other',
      providerName: extracted?.merchantName || '',
      accountReference: extracted?.accountReference || extracted?.invoiceNumber || '',
      sharedImageData: sharedImageData || '',
      isVariable: type === 'bill' && (extracted?.totalAmount == null && parsed.amount == null),
      confirmationRequired: false,
      confirmationMessage: '',
      sourceMimeType: origin === 'pdf' ? 'application/pdf' : '',
      analysisWarning: extracted?.analysisWarning || (origin === 'pdf' ? 'Le PDF est rendu en image pour son analyse. Vérifie le montant sur le document original.' : ''),
    });
  }, [captureOptions.categories]);

  const analyzeSharedImage = useCallback(async (shared) => {
    if (!user) return;
    if (!premium) {
      setNotice('L’analyse et la saisie depuis un reçu sont réservées à Pata Premium.');
      return;
    }
    const token = await user.getIdToken();
    const imageData = 'data:image/jpeg;base64,' + shared.fileBase64;
    const response = await fetch('/api/quick-capture/analyze', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
      body: JSON.stringify({ imageData, language: 'fr' }),
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok || !result.success || !result.extracted) {
      throw new Error(result.error || 'Le reçu n’a pas pu être lu. Essaie avec une image plus nette.');
    }
    const extractedCurrency = String(result.extracted.currency || '').trim().toUpperCase();
    const amountIsXaf = ['XAF', 'FCFA', 'CFA'].includes(extractedCurrency);
    const analysisWarning = !amountIsXaf
      ? (extractedCurrency
        ? 'La facture est libellée en ' + extractedCurrency + '. Pata ne convertit pas automatiquement cette devise en FCFA : saisis le montant converti.'
        : 'La devise n’a pas été identifiée avec certitude. Vérifie le montant et sa devise sur le justificatif avant de confirmer.')
      : shared.sourceMimeType === 'application/pdf' && Number(shared.pageCount) > 1
        ? 'Le PDF contient plusieurs pages. Pata a analysé uniquement la première page : vérifie le total sur le document original.'
        : '';
    const extractedData = {
      ...result.extracted,
      totalAmount: amountIsXaf ? result.extracted.totalAmount : null,
      analysisWarning,
    };
    const documentType = String(result.extracted.documentType || '').toLowerCase();
    const isBillDocument = /invoice|bill|facture|quittance|utility/.test(documentType)
      || Boolean(result.extracted.dueDate)
      || Boolean(result.extracted.invoiceNumber);
    openDraft(shared.text || '', isBillDocument ? 'bill' : 'expense', '',
      shared.sourceMimeType === 'application/pdf' ? 'pdf' : 'image',
      extractedData, isBillDocument ? imageData : '');
    await PataQuickCapture.clearSharedContent();
  }, [user, premium, openDraft]);

  const syncNativeInputs = useCallback(async () => {
    if (!Capacitor.isNativePlatform() || !user || profileLoading || syncInProgressRef.current) return;
    syncInProgressRef.current = true;
    try {
      const launch = await PataQuickCapture.getLaunchRequest();
      if (launch?.type) {
        if (!premium) setNotice('Pata Quick Capture est réservé à Premium. Consulte la page Premium pour activer cette fonction.');
        else if (launch.type === 'voice') {
          setVoiceOptionsOpen(true);
        } else {
          openDraft('', launch.type === 'income' ? 'income' : 'expense', '', 'native');
        }
      }
      const shared = await PataQuickCapture.getSharedContent();
      if (shared?.fileError) {
        setNotice(shared.fileError);
        await PataQuickCapture.clearSharedContent();
      } else if (shared?.fileBase64) {
        await analyzeSharedImage(shared);
      } else if (shared?.text) {
        // L'ancien import Mobile Money doit rester seul propriétaire des SMS de transaction partagés.
        if (parseMobileMoneySms(shared.text)) {
          await PataQuickCapture.clearSharedContent();
        } else {
          if (premium) openDraft(shared.text, '', '', 'share');
          else setNotice('La réception et l’analyse des partages sont réservées à Pata Premium.');
          await PataQuickCapture.clearSharedContent();
        }
      }
      const queued = await PataQuickCapture.getPendingCaptures();
      const next = (queued?.items || []).find((item) => !item.ownerUid || item.ownerUid === user.uid);
      if (next) {
        if (premium) openDraft(next.text || '', '', next.id, 'notification');
        else setNotice('Une saisie rapide est en attente. Passe à Pata Premium pour la vérifier.');
      }
    } catch (nativeError) {
      console.warn('[PATA QUICK CAPTURE SYNC]', nativeError?.message || nativeError);
    } finally {
      syncInProgressRef.current = false;
    }
  }, [user, premium, profileLoading, openDraft, analyzeSharedImage]);

  useEffect(() => {
    if (!user || !Capacitor.isNativePlatform() || profileLoading) return undefined;
    let active = true;
    const configurePersistentCapture = async () => {
      try {
        // La réponse rapide du service client doit aussi fonctionner pour les
        // comptes gratuits : on conserve la session chiffrée sans activer
        // pour autant les notifications persistantes réservées à Premium.
        await user.getIdToken(true);
        if (!active) return;
        const nativeSession = {
          uid: user.uid,
          refreshToken: user.refreshToken,
          apiKey: process.env.NEXT_PUBLIC_FIREBASE_API_KEY,
        };
        if (!premium) {
          // Support can answer from Android without starting Premium-only queues.
          await PataQuickCapture.setSupportAuthSession(nativeSession);
          await PataQuickCapture.setPersistentNotification({ enabled: false, uid: user.uid });
          await PataQuickCapture.clearFinanceWidget().catch(() => {});
          return;
        }
        await PataQuickCapture.setAuthSession({ ...nativeSession, premium: true });
        const state = await PataQuickCapture.getPersistentNotificationStatus();
        if (state?.userDisabled) return;
        if (state?.enabled) {
          await PataQuickCapture.ensurePersistentNotification({ uid: user.uid });
          return;
        }
        if (!state?.permissionPromptAttempted) {
          const permission = await PataQuickCapture.requestNotificationPermission();
          if (permission?.granted !== true) return;
        }
        const refreshed = await PataQuickCapture.getPersistentNotificationStatus();
        if (active && refreshed?.permissionGranted && !refreshed?.userDisabled) {
          await PataQuickCapture.setPersistentNotification({ enabled: true, uid: user.uid, automatic: true });
        }
      } catch (error) {
        console.warn('[PATA PERSISTENT CAPTURE]', error?.message || error);
      }
    };
    void configurePersistentCapture();
    return () => { active = false; };
  }, [user, premium, profileLoading]);

  useEffect(() => {
    if (!user || !Capacitor.isNativePlatform() || profileLoading || premium) return;
    PataQuickCapture.setPersistentNotification({ enabled: false, uid: user.uid }).catch(() => {});
  }, [user, premium, profileLoading]);

  useEffect(() => {
    if (!user || !Capacitor.isNativePlatform()) return undefined;
    let active = true;
    let appListener = null;
    const run = () => { if (active && !draft) void syncNativeInputs(); };
    run();
    const onFocus = () => run();
    const onVisibility = () => { if (document.visibilityState === 'visible') run(); };
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onVisibility);
    App.addListener('appStateChange', ({ isActive }) => { if (isActive) run(); })
      .then((listener) => {
        if (active) appListener = listener;
        else listener.remove();
      })
      .catch(() => {});
    return () => {
      active = false;
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onVisibility);
      appListener?.remove?.();
    };
  }, [user, draft, syncNativeInputs]);

  const categories = draft?.scope === 'business'
    ? (draft.type === 'income' ? BUSINESS_INCOME_CATEGORIES : BUSINESS_EXPENSE_CATEGORIES)
    : draft?.type === 'income'
      ? draft.incomeFlowType === 'debt_borrowed'
        ? [{ id: 'debt_borrowed', label: 'Dette contractée' }]
        : draft.incomeFlowType === 'repayment_received'
          ? [{ id: 'debt_repayment_received', label: 'Remboursement reçu' }]
          : incomeCategories
      : draft?.type === 'debt_borrowed'
        ? [{ id: 'debt_borrowed', label: 'Dette contractée' }]
        : draft?.type === 'debt_repayment'
          ? [{ id: 'debt_repayment', label: 'Remboursement de dette' }]
          : expenseCategories;
  const businessRecords = draft?.businessId ? (businessResources[draft.businessId] || {}) : {};
  const activeSuppliers = (businessRecords.suppliers || []).filter((row) => row.active !== false);
  const activePartners = (businessRecords.partners || []).filter((row) => row.active !== false);
  const activePeople = (businessRecords.people || []).filter((row) => row.active !== false);
  const activeClients = (businessRecords.clients || []).filter((row) => row.active !== false);
  const openBusinessInvoices = (businessRecords.invoices || []).filter((row) =>
    ['unpaid', 'partial'].includes(String(row.status || '').toLowerCase())
      && Number(row.remaining ?? (Number(row.totalAmount || 0) - Number(row.amountPaid || 0))) > 0);
  const businessSupplierCategory = draft?.scope === 'business' && draft.type === 'expense'
    && ['purchases', 'supplier_payment', 'stock_replenishment', 'raw_materials', 'subcontracting', 'professional_services', 'rent', 'utilities', 'transport', 'marketing', 'maintenance', 'office_supplies', 'insurance', 'travel', 'software', 'training', 'legal_accounting', 'equipment'].includes(draft.categoryId);
  const businessSupplierRequiredCategory = draft?.scope === 'business' && draft.type === 'expense'
    && ['purchases', 'supplier_payment', 'stock_replenishment', 'raw_materials'].includes(draft.categoryId);
  const businessPayrollCategory = draft?.scope === 'business' && draft.type === 'expense' && draft.categoryId === 'salaries';
  const businessPartnerCategory = draft?.scope === 'business'
    && ((draft.type === 'expense' && draft.categoryId === 'commissions')
      || (draft.type === 'income' && draft.categoryId === 'capital_contribution'));
  const businessClientCategory = draft?.scope === 'business' && draft.type === 'income'
    && ['sales', 'services', 'subscriptions'].includes(draft.categoryId);
  const linkedBusinessObligations = (businessRecords.obligations || []).filter((row) => {
    const remaining = Math.max(0, Number(row.remaining ?? (Number(row.amount || 0) - Number(row.amountPaid || 0))) || 0);
    if (remaining <= 0 || ['completed', 'cancelled'].includes(String(row.status || '').toLowerCase())) return false;
    if (businessSupplierCategory) return Boolean(draft.supplierId) && row.supplierId === draft.supplierId;
    if (businessPayrollCategory) return Boolean(draft.personId) && row.personId === draft.personId
      && ['salary', 'commission'].includes(String(row.type || ''));
    return false;
  });
  const selectedBusinessInvoice = openBusinessInvoices.find((row) => row.id === draft?.businessInvoiceId) || null;

  useEffect(() => {
    const needsIncomeOptions = draft?.type === 'income' && draft?.incomeFlowType === 'repayment_received';
    const needsNormalIncomeCategories = draft?.type === 'income' && draft?.incomeFlowType === 'normal';
    if (!user || !draft || !premium || (!['expense', 'debt_repayment'].includes(draft.type) && !needsIncomeOptions && !needsNormalIncomeCategories)) {
      setCaptureOptions({ incomes: [], debts: [], receivables: [], categories: [] });
      setCaptureOptionsReady(false);
      setOptionsError('');
      setOptionsLoading(false);
      return undefined;
    }
    let active = true;
    setOptionsLoading(true);
    setCaptureOptionsReady(false);
    setOptionsError('');
    (async () => {
      try {
        const token = await user.getIdToken();
        const response = await fetch('/api/quick-capture/options', {
          headers: { Authorization: 'Bearer ' + token },
          cache: 'no-store',
        });
        const result = await response.json().catch(() => ({}));
        if (!response.ok || !result.success) throw new Error(result.error || 'Impossible de charger les revenus et dettes.');
        if (!active) return;
        const incomes = Array.isArray(result.incomes) ? result.incomes : [];
        const debts = Array.isArray(result.debts) ? result.debts : [];
        const receivables = Array.isArray(result.receivables) ? result.receivables : [];
        const categories = Array.isArray(result.categories) ? result.categories : [];
        setCaptureOptions({ incomes, debts, receivables, categories });
        setCaptureOptionsReady(true);
        setDraft((current) => {
          if (!current || current.id !== draft.id) return current;
          const reparsed = current.rawText && !current.manualTypeOverride
            ? parseQuickCapture(current.rawText, new Date(), { categories })
            : null;
          const normalize = (value) => String(value || '').normalize('NFD')
            .replace(/[\\u0300-\\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
          const sourceMatches = current.incomeSourceName
            ? incomes.filter((income) => normalize(income.source) === normalize(current.incomeSourceName))
            : [];
          const counterpartyName = current.type === 'income' ? current.incomePerson : current.person;
          const debtChoices = current.type === 'income' && current.incomeFlowType === 'repayment_received'
            ? receivables : debts;
          const debtMatches = counterpartyName
            ? debtChoices.filter((debt) => normalize(debt.person) === normalize(counterpartyName))
            : [];
          return {
            ...current,
            ...(reparsed?.type ? { type: reparsed.type } : {}),
            ...(!current.manualCategoryOverride && reparsed?.categoryId ? { categoryId: reparsed.categoryId } : {}),
            ...(reparsed?.amount != null && !current.amount ? { amount: String(reparsed.amount) } : {}),
            ...(reparsed?.date ? { date: reparsed.date } : {}),
            ...(reparsed?.source ? { source: reparsed.source } : {}),
            ...(reparsed ? { note: reparsed.note || '' } : {}),
            ...(reparsed?.person ? { person: reparsed.person, incomePerson: current.incomePerson || reparsed.person } : {}),
            ...(reparsed?.dueDate ? { dueDate: reparsed.dueDate, incomeDueDate: reparsed.dueDate } : {}),
            ...(current.incomeSourceName && sourceMatches.length === 1 ? { incomeSourceId: sourceMatches[0].id } : {}),
            ...(counterpartyName && debtMatches.length === 1 ? { repaymentDebtId: debtMatches[0].id } : {}),
          };
        });
      } catch (loadError) {
        if (active) setOptionsError(loadError?.message || 'Impossible de charger les choix disponibles.');
      } finally {
        if (active) setOptionsLoading(false);
      }
    })();
    return () => { active = false; };
  }, [user, premium, draft?.id, draft?.type, draft?.incomeFlowType, draft?.incomeSourceName, draft?.person, draft?.incomePerson]);

  const closeDraft = async () => {
    if (draft?.nativeCaptureId) await PataQuickCapture.clearPendingCapture({ id: draft.nativeCaptureId }).catch(() => {});
    if (draft?.origin === 'image' || draft?.origin === 'pdf' || draft?.origin === 'share') {
      await PataQuickCapture.clearSharedContent().catch(() => {});
    }
    setDraft(null);
    setError('');
  };

  const save = async (event) => {
    event.preventDefault();
    if (!user || !draft || working) return;
    if (!premium) {
      setNotice('Cette fonction est incluse dans Pata Premium.');
      return;
    }
    const amount = draft.amount === '' && draft.type === 'bill' ? null : Number(draft.amount);
    if (draft.type !== 'bill' && (!Number.isSafeInteger(amount) || amount <= 0 || amount > 1000000000)) {
      setError('Vérifie le montant en FCFA avant de continuer.');
      return;
    }
    if (draft.type === 'bill' && amount !== null && (!Number.isSafeInteger(amount) || amount < 0 || amount > 1000000000)) {
      setError('Vérifie le montant estimé de la facture.');
      return;
    }
    if (!draft.categoryId) {
      setError('Choisis une catégorie avant de continuer.');
      return;
    }
    if (draft.scope === 'business') {
      const supportedBusinessOperation = draft.type === 'expense'
        || (draft.type === 'income' && (draft.incomeFlowType || 'normal') === 'normal');
      if (!supportedBusinessOperation) {
        setError('Le compte entreprise est disponible pour les dépenses et revenus ordinaires. Les dettes et factures conservent leur parcours personnel.');
        return;
      }
      if (!String(draft.businessId || '').trim() || !String(draft.businessAccountId || '').trim()) {
        setError('Choisis l’entreprise et la caisse ou le compte qui doit recevoir cette opération.');
        return;
      }
      if (businessSupplierRequiredCategory && !draft.supplierId) {
        setError('Choisis le fournisseur qui reçoit ce paiement ou ces marchandises.');
        return;
      }
      if (businessPayrollCategory && !draft.personId) {
        setError('Choisis le membre de l’équipe qui reçoit ce salaire.');
        return;
      }
      if (businessPartnerCategory && !draft.partnerId) {
        setError('Choisis le partenaire concerné par cette opération.');
        return;
      }
      if (draft.type === 'expense' && draft.categoryId === 'equipment' && !String(draft.investmentName || '').trim()) {
        setError('Indique le matériel, le projet ou l’actif dans lequel cet investissement est réalisé.');
        return;
      }
      if (draft.obligationId && !linkedBusinessObligations.some((row) => row.id === draft.obligationId)) {
        setError('Cette obligation n’est plus disponible pour le tiers choisi. Actualise les informations puis sélectionne-la à nouveau.');
        return;
      }
      if (draft.businessInvoiceId && !selectedBusinessInvoice) {
        setError('Cette facture n’est plus disponible ou a déjà été réglée. Actualise les fiches puis sélectionne-la à nouveau.');
        return;
      }
      if (draft.businessInvoiceId && (draft.type !== 'income' || draft.categoryId === 'capital_contribution')) {
        setError('Une facture client ne peut être encaissée que sur un revenu commercial, pas sur un apport de partenaire.');
        return;
      }
    }
    if (draft.type === 'income' && draft.incomeFlowType === 'normal'
      && draft.scope !== 'business' && !String(draft.source || '').trim()) {
      setError('Indique la source de ce revenu.');
      return;
    }
    if (draft.type === 'income' && draft.incomeFlowType === 'normal' && draft.scope === 'business'
      && !draft.businessInvoiceId && !String(draft.source || '').trim()) {
      setError('Indique la source de ce revenu professionnel ou sélectionne la facture client réglée.');
      return;
    }
    if (draft.type === 'income' && draft.incomeFlowType === 'debt_borrowed') {
      const counterparty = draft.incomeCounterpartyType === 'bank' ? draft.incomeBankName : draft.incomePerson;
      if (!String(counterparty || '').trim()) {
        setError(draft.incomeCounterpartyType === 'bank'
          ? 'Indique le nom de la banque qui t’a prêté cet argent.'
          : 'Indique la personne auprès de qui tu as contracté cette dette.');
        return;
      }
      const dueDateValue = String(draft.incomeDueDate || '');
      const dueDateParts = dueDateValue.split('-');
      const dueDateParsed = new Date(dueDateValue + 'T00:00:00.000Z');
      if (dueDateParts.length !== 3 || dueDateParts[0].length !== 4
        || dueDateParts[1]?.length !== 2 || dueDateParts[2]?.length !== 2
        || !Number.isFinite(dueDateParsed.getTime())
        || dueDateParsed.toISOString().slice(0, 10) !== dueDateValue) {
        setError('Indique la date d’échéance de cette dette.');
        return;
      }
    }
    if (draft.type === 'income' && draft.incomeFlowType === 'repayment_received' && !String(draft.repaymentDebtId || '').trim()) {
      setError('Choisis la créance qui vient d’être remboursée.');
      return;
    }
    if (draft.type === 'bill' && !String(draft.billName || '').trim()) {
      setError('Indique le nom de cette facture.');
      return;
    }
    if (draft.type === 'debt_borrowed' && !String(draft.person || '').trim()) {
      setError('Indique la personne ou l’organisme qui t’a prêté cet argent.');
      return;
    }
    if (draft.type === 'debt_repayment' && !String(draft.repaymentDebtId || '').trim()) {
      setError('Choisis la dette à rembourser avant de continuer.');
      return;
    }
    setWorking(true);
    setError('');
    let offlinePayload = null;
    try {
      let imageUrl = draft.imageUrl || '';
      offlinePayload = {
        type: draft.type,
        scope: draft.scope === 'business' ? 'business' : 'personal',
        businessId: draft.scope === 'business' ? draft.businessId : '',
        businessAccountId: draft.scope === 'business' ? draft.businessAccountId : '',
        supplierId: draft.scope === 'business' ? draft.supplierId || '' : '',
        personId: draft.scope === 'business' ? draft.personId || '' : '',
        partnerId: draft.scope === 'business' ? draft.partnerId || '' : '',
        clientId: draft.scope === 'business' ? draft.clientId || '' : '',
        investmentName: draft.scope === 'business' ? draft.investmentName || '' : '',
        obligationId: draft.scope === 'business' ? draft.obligationId || '' : '',
        businessInvoiceId: draft.scope === 'business' ? draft.businessInvoiceId || '' : '',
        categoryLabel: categories.find((category) => category.id === draft.categoryId)?.label || categories.find((category) => category.id === draft.categoryId)?.name || draft.categoryId,
        amount, categoryId: draft.categoryId,
        date: draft.date, source: draft.source, note: draft.note,
        name: draft.billName, billType: draft.billType, dueDate: draft.dueDate,
        frequency: draft.frequency, isVariable: draft.isVariable || amount === null,
        expenseCategoryId: draft.expenseCategoryId, providerName: draft.providerName,
        accountReference: draft.accountReference, imageUrl,
        person: draft.person,
        repaymentDebtId: draft.repaymentDebtId || '',
        incomeFlowType: draft.incomeFlowType || 'normal',
        incomePerson: draft.incomePerson || '',
        incomeCounterpartyType: draft.incomeCounterpartyType || 'person',
        incomeBankName: draft.incomeBankName || '',
        incomePhone: draft.incomePhone || '',
        incomeDueDate: draft.incomeDueDate || '',
        incomeAvailableAsFunding: draft.incomeAvailableAsFunding,
        incomeSourceId: draft.incomeSourceId || 'all',
        incomeSourceName: draft.incomeSourceName || '',
        idempotencyKey: draft.id,
        confirmBudgetOverrun: draft.confirmationRequired === true,
      };
      if (typeof navigator !== 'undefined' && !navigator.onLine) {
        await enqueueOfflineCapture({
          uid: user.uid, payload: offlinePayload, nativeCaptureId: draft.nativeCaptureId,
          sharedImageData: draft.sharedImageData || '', capturedAt: new Date().toISOString(),
        });
        if (draft.nativeCaptureId) await PataQuickCapture.clearPendingCapture({ id: draft.nativeCaptureId }).catch(() => {});
        setDraft(null);
        setNotice('Opération conservée sur cet appareil avec sa date. Elle sera synchronisée automatiquement dès le retour de la connexion.');
        return;
      }
      const token = await user.getIdToken();
      if (draft.type === 'bill' && draft.sharedImageData && !imageUrl) {
        imageUrl = await uploadBillImage(draft.sharedImageData);
        offlinePayload.imageUrl = imageUrl;
      }
      const response = await fetch('/api/quick-capture', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
        body: JSON.stringify(offlinePayload),
      });
      const result = await response.json().catch(() => ({}));
      if (result.confirmationRequired) {
        setDraft((current) => current ? {
          ...current,
          confirmationRequired: true,
          confirmationMessage: result.message || 'Cette opération dépasse une enveloppe budgétaire. Confirme une deuxième fois si tu souhaites continuer.',
        } : current);
        return;
      }
      if (!response.ok || !result.success) throw new Error(result.error || 'L’opération n’a pas été enregistrée.');
      if (draft.nativeCaptureId) await PataQuickCapture.clearPendingCapture({ id: draft.nativeCaptureId }).catch(() => {});
      if (draft.origin === 'offline') await removeOfflineCapture(draft.id).catch(() => {});
      if (draft.origin === 'image' || draft.origin === 'pdf' || draft.origin === 'share') {
        await PataQuickCapture.clearSharedContent().catch(() => {});
      }
      if (draft.scope !== 'business' && draft.type !== 'bill') {
        if (draft.type === 'debt_borrowed' || draft.type === 'debt_repayment' || (draft.type === 'income' && draft.incomeFlowType !== 'normal')) {
          // Les emprunts et remboursements sont des flux de dette, pas des revenus gagnés.
        } else {
          await PataQuickCapture.adjustWidgetBalance({
            type: draft.type === 'income' ? 'income' : 'expense',
            amount,
            date: draft.date || today(),
          }).catch(() => {});
        }
        if (draft.scope !== 'business') window.dispatchEvent(new Event('pata:income-balances-refresh'));
      }
      if (result.budgetRecommendation) setBudgetPrompt(result.budgetRecommendation);
      const savedBusiness = businesses.find((business) => business.id === draft.businessId);
      const savedBusinessAccount = (businessAccounts[draft.businessId] || []).find((account) => account.id === draft.businessAccountId);
      setNotice(result.business === true
        ? 'Opération enregistrée dans ' + (savedBusiness?.name || 'l’entreprise sélectionnée') + ' · ' + (savedBusinessAccount?.name || 'compte professionnel') + '.'
        : result.budgetRecommendation
        ? (result.budgetRecommendation.isSalary
          ? 'Salaire enregistré. Pata te recommande fortement de le répartir en budgets pour couvrir tout le mois.'
          : 'Revenu enregistré. Pense à le répartir en budgets pour protéger tes priorités.')
        : draft.type === 'income'
          ? draft.incomeFlowType === 'debt_borrowed' ? 'Dette contractée enregistrée dans Pata. Elle reste séparée des revenus gagnés.'
            : draft.incomeFlowType === 'repayment_received'
              ? (result.repaymentCompleted ? 'Créance entièrement remboursée : elle est maintenant soldée.' : 'Remboursement reçu enregistré. Reste à recevoir : ' + Number(result.remaining || 0).toLocaleString('fr-FR') + ' FCFA.')
              : 'Revenu enregistré dans Pata.'
          : draft.type === 'bill' ? 'Facture enregistrée dans Pata avec son justificatif.'
            : draft.type === 'debt_borrowed' ? 'Dette contractée enregistrée dans Pata. Elle reste séparée des revenus gagnés.'
            : draft.type === 'debt_repayment'
              ? (result.repaymentCompleted ? 'Dette entièrement remboursée : elle est maintenant soldée.' : 'Remboursement enregistré. Solde restant : ' + Number(result.remaining || 0).toLocaleString('fr-FR') + ' FCFA.')
              : 'Dépense enregistrée dans Pata.');
      setDraft(null);
    } catch (saveError) {
      const networkFailure = typeof navigator !== 'undefined' && (!navigator.onLine
        || saveError instanceof TypeError
        || /network|failed to fetch|fetch failed|connexion/i.test(String(saveError?.message || '')));
      if (networkFailure && offlinePayload) {
        try {
          await enqueueOfflineCapture({
            uid: user.uid, payload: offlinePayload, nativeCaptureId: draft.nativeCaptureId,
            sharedImageData: draft.sharedImageData || '', capturedAt: new Date().toISOString(),
          });
          if (draft.nativeCaptureId) await PataQuickCapture.clearPendingCapture({ id: draft.nativeCaptureId }).catch(() => {});
          setDraft(null);
          setNotice('Connexion interrompue : opération conservée sur cet appareil. Pata la synchronisera dès que le réseau reviendra.');
        } catch (storageError) {
          setError(storageError?.message || 'Impossible de conserver cette opération hors connexion.');
        }
      } else {
        setError(saveError?.message || 'Impossible d’enregistrer cette opération.');
      }
    } finally {
      setWorking(false);
    }
  };

  const startVoiceEntry = async () => {
    setVoiceOptionsOpen(false);
    try {
      const spoken = await PataQuickCapture.startVoiceCapture();
      if (spoken?.text) openDraft(spoken.text, '', '', 'voice');
      else setNotice('Aucune parole n’a été reconnue. Tu peux réessayer ou saisir ton opération manuellement.');
    } catch (voiceError) {
      setNotice(voiceError?.message || 'La saisie vocale n’est pas disponible sur cet appareil.');
    }
  };

  const openVoiceAssistant = () => {
    setVoiceOptionsOpen(false);
    setVoiceChatError('');
    setVoiceChatConversationId(makeId());
    setVoiceChatOpen(true);
  };

  const sendVoiceAssistantMessage = async (event) => {
    event.preventDefault();
    const message = String(voiceChatText || '').trim();
    if (!message || voiceChatWorking) return;
    if (!user || !premium) {
      setVoiceChatError('La conversation Mč depuis les notifications est réservée à Pata Premium.');
      return;
    }
    setVoiceChatWorking(true);
    setVoiceChatError('');
    try {
      const token = await user.getIdToken();
      const response = await fetch('/api/ai/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
        body: JSON.stringify({
          messages: [{ role: 'user', content: message.slice(0, 1800) }],
          mode: 'text',
          language: 'fr',
          notificationMode: true,
          notificationConversationId: voiceChatConversationId || makeId(),
          clientRequestId: makeId(),
        }),
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok || !result.success) throw new Error(result.error || 'Mč n’a pas pu traiter ton message.');
      const reply = String(result.reply || 'Je suis là. Peux-tu préciser ta demande ?').trim();
      const notification = await PataQuickCapture.showAIConversationReply({
        title: 'Mč · Pata',
        message: reply,
        conversationId: voiceChatConversationId,
      });
      if (notification?.shown === false) {
        throw new Error('La réponse est prête, mais les notifications Pata ne sont pas autorisées sur cet appareil.');
      }
      setVoiceChatOpen(false);
      setVoiceChatText('');
      setVoiceChatConversationId('');
      setNotice('Mč a répondu dans tes notifications. Tu peux continuer la conversation directement depuis la notification Pata.');
    } catch (sendError) {
      setVoiceChatError(sendError?.message || 'Impossible d’envoyer ce message à Mč.');
    } finally {
      setVoiceChatWorking(false);
    }
  };

  const voiceDialogs = (
    <>
      <Modal open={voiceOptionsOpen} onClose={() => setVoiceOptionsOpen(false)} title="Saisie vocale" className="max-w-md">
        <div className="space-y-3">
          <p className="text-xs leading-5 text-slate-600">Choisis ce que tu veux faire. La saisie de tes dépenses et de tes revenus reste l’action principale.</p>
          <button type="button" onClick={startVoiceEntry} className="flex min-h-[58px] w-full items-center gap-3 rounded-2xl bg-[#075b43] px-4 py-3 text-left text-white shadow-sm transition active:scale-[0.99]">
            <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-white/15"><Mic size={20}/></span>
            <span className="min-w-0 flex-1"><strong className="block text-sm">Saisie</strong><span className="mt-0.5 block text-[11px] leading-4 text-white/80">Dicte une dépense, un revenu ou un remboursement à enregistrer</span></span>
          </button>
          <button type="button" onClick={openVoiceAssistant} className="flex min-h-[58px] w-full items-center gap-3 rounded-2xl border border-slate-200 bg-white px-4 py-3 text-left text-slate-800 transition hover:bg-slate-50 active:scale-[0.99]">
            <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-slate-100 text-slate-700"><MessageCircle size={19}/></span>
            <span className="min-w-0 flex-1"><strong className="block text-sm">Causer avec Mč</strong><span className="mt-0.5 block text-[11px] leading-4 text-slate-500">Pose une question et poursuis ensuite depuis les notifications</span></span>
          </button>
          <button type="button" onClick={() => setVoiceOptionsOpen(false)} className="min-h-10 w-full rounded-xl border border-slate-200 px-3 text-xs font-semibold text-slate-600">Fermer</button>
        </div>
      </Modal>

      <Modal open={voiceChatOpen} onClose={() => { if (!voiceChatWorking) setVoiceChatOpen(false); }} title="Causer avec Mč" className="max-w-md">
        <form onSubmit={sendVoiceAssistantMessage} className="space-y-3">
          <p className="text-xs leading-5 text-slate-600">Écris ton message normalement. Mč te répondra dans une notification, où tu pourras continuer sans ouvrir la conversation complète.</p>
          <textarea
            autoFocus
            maxLength={1800}
            rows={5}
            value={voiceChatText}
            onChange={(event) => setVoiceChatText(event.target.value)}
            placeholder="Ex. Aide-moi à savoir combien je peux encore dépenser cette semaine…"
            className="w-full resize-y rounded-xl border border-slate-200 bg-white px-3 py-3 text-sm leading-6 text-slate-800 outline-none focus:border-emerald-700"
          />
          <p className="text-[10px] text-slate-500">Cette conversation est séparée de ton historique complet AssistantChat. Elle est réservée à Premium.</p>
          {voiceChatError && <p role="alert" className="rounded-xl bg-rose-50 p-3 text-xs leading-5 text-rose-700">{voiceChatError}</p>}
          <div className="flex gap-2">
            <button type="button" disabled={voiceChatWorking} onClick={() => setVoiceChatOpen(false)} className="min-h-11 flex-1 rounded-xl border border-slate-200 px-3 text-xs font-semibold text-slate-700 disabled:opacity-50">Annuler</button>
            <button type="submit" disabled={voiceChatWorking || !voiceChatText.trim()} className="min-h-11 flex-1 rounded-xl bg-[#075b43] px-3 text-xs font-semibold text-white disabled:opacity-50">{voiceChatWorking ? 'Envoi à Mč…' : 'Envoyer à Mč'}</button>
          </div>
        </form>
      </Modal>
    </>
  );

  if (!draft) {
    return (
      <>
        {voiceDialogs}
        {notice && !blockingDialogOpen && <div role="status" className="fixed bottom-[calc(10rem+env(safe-area-inset-bottom))] left-3 right-3 z-[110] mx-auto flex max-w-md items-start gap-3 rounded-2xl border border-slate-200 bg-white p-3 text-xs leading-5 text-slate-700 shadow-lg lg:bottom-24"><ReceiptText size={16} className="mt-0.5 shrink-0 text-emerald-700"/><div className="min-w-0 flex-1 space-y-2"><p>{notice}</p>{budgetPrompt && <div className="flex flex-wrap items-center gap-2"><button type="button" onClick={() => { const target = budgetPrompt.target; setBudgetPrompt(null); if (target) router.push(target); }} className="rounded-lg bg-[#075b43] px-3 py-2 text-[11px] font-semibold text-white">Créer un budget lié</button><button type="button" onClick={() => setBudgetPrompt(null)} className="px-2 py-2 text-[11px] font-semibold text-slate-500 underline">Plus tard</button></div>}</div><button type="button" onClick={() => { setNotice(''); setBudgetPrompt(null); }} aria-label="Fermer"><X size={14}/></button></div>}
      </>
    );
  }

  return (
    <>
      {voiceDialogs}
      <Modal open={!!draft} onClose={closeDraft} title="Pata Quick Capture" className="max-w-lg">
        <form onSubmit={save} className="space-y-3">
          <p className="text-xs leading-5 text-slate-500">{draft.rawText ? 'Saisie reçue : « ' + draft.rawText + ' »' : 'Complète uniquement ce qui manque. La date est déterminée automatiquement à partir de ta phrase.'}</p>
          <div className="grid grid-cols-5 gap-1.5">
            <button type="button" onClick={() => setDraft((current) => ({ ...current, type: 'expense', manualTypeOverride: true, categoryId: current.type === 'income' || current.type === 'bill' || current.type === 'debt_repayment' ? 'other' : current.categoryId }))} className={'flex min-w-0 items-center justify-center gap-1 rounded-xl border px-1.5 py-3 text-[11px] font-semibold ' + (draft.type === 'expense' ? 'border-emerald-600 bg-emerald-50 text-emerald-900' : 'border-slate-200 text-slate-600')}><ArrowUpRight size={14}/> Dépense</button>
            <button type="button" onClick={() => setDraft((current) => ({
              ...current,
              type: 'income',
              manualTypeOverride: true,
              incomeFlowType: current.type === 'debt_borrowed' ? 'debt_borrowed' : current.type === 'repayment_received' ? 'repayment_received' : current.incomeFlowType || 'normal',
              categoryId: current.type === 'debt_borrowed' ? 'debt_borrowed' : current.type === 'repayment_received' ? 'debt_repayment_received' : current.type !== 'income' ? 'other_income' : current.categoryId,
              incomePerson: current.incomePerson || current.person || '',
              incomeDueDate: current.incomeDueDate || current.dueDate || '',
              incomeAvailableAsFunding: current.incomeAvailableAsFunding,
            }))} className={'flex min-w-0 items-center justify-center gap-1 rounded-xl border px-1.5 py-3 text-[11px] font-semibold ' + (draft.type === 'income' ? 'border-emerald-600 bg-emerald-50 text-emerald-900' : 'border-slate-200 text-slate-600')}><ArrowDownLeft size={14}/> Revenu</button>
            <button type="button" onClick={() => setDraft((current) => ({ ...current, type: 'debt_borrowed', scope: 'personal', businessId: '', businessAccountId: '', manualTypeOverride: true, categoryId: 'debt_borrowed', person: current.person || current.incomePerson || '', dueDate: current.incomeDueDate || current.dueDate || '' }))} className={'flex min-w-0 items-center justify-center gap-1 rounded-xl border px-1 py-3 text-[10px] font-semibold ' + (draft.type === 'debt_borrowed' ? 'border-emerald-600 bg-emerald-50 text-emerald-900' : 'border-slate-200 text-slate-600')}><HandCoins size={14}/> Emprunt</button>
            <button type="button" onClick={() => setDraft((current) => ({ ...current, type: 'bill', scope: 'personal', businessId: '', businessAccountId: '', manualTypeOverride: true, categoryId: current.type === 'bill' ? current.categoryId : current.expenseCategoryId || 'other' }))} className={'flex min-w-0 items-center justify-center gap-1 rounded-xl border px-1.5 py-3 text-[11px] font-semibold ' + (draft.type === 'bill' ? 'border-emerald-600 bg-emerald-50 text-emerald-900' : 'border-slate-200 text-slate-600')}><ReceiptText size={14}/> Facture</button>
            <button type="button" onClick={() => setDraft((current) => ({ ...current, type: 'debt_repayment', scope: 'personal', businessId: '', businessAccountId: '', manualTypeOverride: true, categoryId: 'debt_repayment' }))} className={'flex min-w-0 items-center justify-center gap-1 rounded-xl border px-1.5 py-3 text-[10px] font-semibold ' + (draft.type === 'debt_repayment' ? 'border-emerald-600 bg-emerald-50 text-emerald-900' : 'border-slate-200 text-slate-600')}><HandCoins size={14}/> Rembourser</button>
          </div>
          {draft.type === 'bill' && <label className="block text-xs font-semibold text-slate-700">Nom de la facture
            <input required maxLength={100} value={draft.billName || ''} onChange={(event) => setDraft((current) => ({ ...current, billName: event.target.value }))} placeholder="Ex. Facture ENEO" className="mt-1.5 h-11 w-full rounded-xl border border-slate-200 px-3 text-sm font-normal"/>
          </label>}
          <label className="block text-xs font-semibold text-slate-700">{draft.type === 'bill' ? 'Montant estimé (FCFA, facultatif)' : 'Montant (FCFA)'}
            <input type="number" inputMode="numeric" min="0" max="1000000000" step="1" required={draft.type !== 'bill'} value={draft.amount} onChange={(event) => setDraft((current) => ({ ...current, amount: event.target.value, isVariable: event.target.value === '' }))} className="mt-1.5 h-12 w-full rounded-xl border border-slate-200 px-3 text-base font-semibold text-slate-900 outline-none focus:border-emerald-600"/>
          </label>
          {(draft.type === 'expense' || (draft.type === 'income' && draft.incomeFlowType === 'normal')) && <section className="space-y-2 rounded-xl border border-slate-200 p-3">
            <p className="text-xs font-semibold text-slate-700">Enregistrer cette opération dans</p>
            <div className="grid grid-cols-2 gap-2">
              <button type="button" aria-pressed={draft.scope !== 'business'} onClick={() => setDraft((current) => ({ ...current, scope: 'personal', businessId: '', businessAccountId: '', categoryId: current.type === 'income' ? 'other_income' : 'other', supplierId: '', personId: '', partnerId: '', clientId: '', investmentName: '', obligationId: '', businessInvoiceId: '' }))} className={'min-h-11 rounded-xl border px-3 py-2 text-xs font-semibold ' + (draft.scope !== 'business' ? 'border-emerald-600 bg-emerald-50 text-emerald-900' : 'border-slate-200 text-slate-600')}>Compte personnel</button>
              <button type="button" aria-pressed={draft.scope === 'business'} onClick={() => { setDraft((current) => ({ ...current, scope: 'business', categoryId: current.type === 'income' ? 'other_income' : 'other', supplierId: '', personId: '', partnerId: '', clientId: '', investmentName: '', obligationId: '', businessInvoiceId: '' })); void loadBusinesses(); }} className={'min-h-11 rounded-xl border px-3 py-2 text-xs font-semibold ' + (draft.scope === 'business' ? 'border-emerald-600 bg-emerald-50 text-emerald-900' : 'border-slate-200 text-slate-600')}>Entreprise</button>
            </div>
            {draft.scope === 'business' && <>
              <p className="text-[11px] leading-5 text-slate-500">L’opération sera enregistrée dans la trésorerie de l’entreprise choisie, sans modifier tes revenus ou dépenses personnels.</p>
              <label className="block text-xs font-semibold text-slate-700">Entreprise
                <select value={draft.businessId || ''} disabled={businessesLoading || !businesses.length} onChange={(event) => setDraft((current) => ({ ...current, businessId: event.target.value, businessAccountId: '', supplierId: '', personId: '', partnerId: '', clientId: '', obligationId: '', businessInvoiceId: '' }))} className="mt-1.5 h-11 w-full rounded-xl border border-slate-200 bg-white px-3 text-sm font-normal disabled:bg-slate-50">
                  <option value="">{businessesLoading ? 'Chargement des entreprises…' : 'Choisir une entreprise'}</option>
                  {businesses.map((business) => <option key={business.id} value={business.id}>{business.name}</option>)}
                </select>
              </label>
              {draft.businessId && <label className="block text-xs font-semibold text-slate-700">Caisse ou compte de l’entreprise
                <select value={draft.businessAccountId || ''} disabled={Boolean(businessAccountsLoading[draft.businessId]) || !(businessAccounts[draft.businessId] || []).length} onChange={(event) => setDraft((current) => ({ ...current, businessAccountId: event.target.value }))} className="mt-1.5 h-11 w-full rounded-xl border border-slate-200 bg-white px-3 text-sm font-normal disabled:bg-slate-50">
                  <option value="">{businessAccountsLoading[draft.businessId] ? 'Chargement des caisses…' : 'Choisir une caisse ou un compte'}</option>
                  {(businessAccounts[draft.businessId] || []).map((account) => <option key={account.id} value={account.id}>{account.name}{Number.isFinite(Number(account.balance)) ? ' · ' + Number(account.balance).toLocaleString('fr-FR') + ' FCFA' : ''}</option>)}
                </select>
              </label>}
              {businessesLoading && <p className="text-[10px] text-slate-500">Chargement de tes entreprises…</p>}
              {draft.businessId && businessAccountsLoading[draft.businessId] && <p className="text-[10px] text-slate-500">Chargement des caisses et comptes actifs…</p>}
              {businessOptionsError && <p role="alert" className="rounded-lg bg-amber-50 p-2 text-[10px] text-amber-800">{businessOptionsError}</p>}
               {draft.businessId && businessResourcesLoading[draft.businessId] && <p className="text-[10px] text-slate-500">Chargement des fournisseurs, partenaires, clients, membres, factures et obligations…</p>}
              {!businessesLoading && businessesLoaded && !businesses.length && <button type="button" onClick={() => { setBusinessesLoaded(false); void loadBusinesses(); }} className="text-[10px] font-semibold text-emerald-700 underline">Réessayer</button>}
            </>}
          </section>}
          {draft.type === 'debt_borrowed' && <>
             <label className="block text-xs font-semibold text-slate-700">Personne ou organisme qui t’a prêté
               <input required maxLength={100} value={draft.person || ''} onChange={(event) => setDraft((current) => ({ ...current, person: event.target.value }))} placeholder="Ex. Phinéas ou une banque" className="mt-1.5 h-11 w-full rounded-xl border border-slate-200 px-3 text-sm font-normal"/>
             </label>
             <label className="block text-xs font-semibold text-slate-700">Date d’échéance (facultative)
               <input type="date" value={draft.dueDate || ''} onChange={(event) => setDraft((current) => ({ ...current, dueDate: event.target.value }))} className="mt-1.5 h-11 w-full rounded-xl border border-slate-200 px-3 text-sm font-normal"/>
             </label>
             <div className="rounded-xl bg-slate-50 p-3 text-[11px] leading-5 text-slate-700">
                <p className="mb-2 font-semibold">Qu’as-tu réellement reçu ?</p>
                <label className="flex cursor-pointer items-start gap-2"><input type="radio" name="quick-borrowed-funding" checked={draft.incomeAvailableAsFunding === true} onChange={() => setDraft((current) => ({ ...current, incomeAvailableAsFunding: true }))} className="mt-0.5"/><span><strong>De l’argent</strong><span className="block leading-5 text-slate-500">La somme m’a été remise. Elle pourra financer mes dépenses, sans devenir un revenu gagné.</span></span></label>
                <label className="mt-3 flex cursor-pointer items-start gap-2"><input type="radio" name="quick-borrowed-funding" checked={draft.incomeAvailableAsFunding === false} onChange={() => setDraft((current) => ({ ...current, incomeAvailableAsFunding: false }))} className="mt-0.5"/><span><strong>Des biens ou services à crédit</strong><span className="block leading-5 text-slate-500">J’ai déjà pris ou consommé quelque chose. La dette reste suivie, sans augmenter mon argent disponible.</span></span></label>
              </div>
           </>}
           {draft.type === 'debt_repayment' && <label className="block text-xs font-semibold text-slate-700">Dette à rembourser
            <select value={draft.repaymentDebtId || ''} onChange={(event) => setDraft((current) => ({ ...current, repaymentDebtId: event.target.value }))} className="mt-1.5 h-11 w-full rounded-xl border border-slate-200 bg-white px-3 text-sm font-normal">
              <option value="">Choisir la dette de {draft.person || 'la personne'}</option>
              {captureOptions.debts.map((debt) => <option key={debt.id} value={debt.id}>{debt.person || 'Créancier'} · reste {Number(debt.remaining || 0).toLocaleString('fr-FR')} FCFA{debt.dueDate ? ' · échéance ' + debt.dueDate : ''}</option>)}
            </select>
          </label>}
          {draft.scope !== 'business' && (draft.type === 'expense' || draft.type === 'debt_repayment') && <label className="block text-xs font-semibold text-slate-700">Source du montant (facultatif)
            <select value={draft.incomeSourceId || 'all'} disabled={!captureOptionsReady || optionsLoading} onChange={(event) => setDraft((current) => ({ ...current, incomeSourceId: event.target.value, incomeSourceName: '' }))} className="mt-1.5 h-11 w-full rounded-xl border border-slate-200 bg-white px-3 text-sm font-normal disabled:bg-slate-50 disabled:text-slate-400">
              <option value="all">{captureOptionsReady ? 'Répartir sur les revenus disponibles · ' + getAvailableIncomeTotal(captureOptions.incomes).toLocaleString('fr-FR') + ' FCFA' : 'Vérification des soldes en cours…'}</option>
              <option value="external">Solde externe / revenu non suivi</option>
              {getAvailableIncomeSources(captureOptions.incomes).map((income) => <option key={income.id} value={income.id}>{income.availableAsFunding ? 'Emprunt reçu · ' : ''}{income.source || 'Revenu sans nom'} · {income.date || 'Date inconnue'} · {Number(income.remaining || 0).toLocaleString('fr-FR')} FCFA restant</option>)}
            </select>
            {captureOptionsReady && getAvailableIncomeSources(captureOptions.incomes).length === 0 && <span className="mt-1 block text-[10px] font-normal text-amber-700">Aucune source suivie ne dispose encore d’un solde disponible. Tu peux utiliser un solde externe.</span>}
            {!captureOptionsReady && <span className="mt-1 block text-[10px] font-normal text-slate-500">Pata vérifie les montants déjà dépensés avant de proposer les sources.</span>}
            {draft.incomeSourceName && <span className="mt-1 block text-[10px] font-normal text-emerald-700">Source reconnue dans ta phrase : {draft.incomeSourceName}. Vérifie le revenu sélectionné.</span>}
            <span className="mt-1 block text-[10px] font-normal text-slate-500">Seules les sources avec un solde restant positif sont proposées.</span>
          </label>}
          {optionsLoading && <p className="text-[10px] text-slate-500">Chargement des sources et dettes actives…</p>}
          {optionsError && <p role="alert" className="rounded-lg bg-amber-50 p-2 text-[10px] text-amber-800">{optionsError}</p>}
                    {draft.type === 'income' && <label className="block text-xs font-semibold text-slate-700">Nature du revenu
            <select value={draft.incomeFlowType || 'normal'} onChange={(event) => {
              const flowType = event.target.value;
              setDraft((current) => ({
                ...current,
                incomeFlowType: flowType,
                scope: flowType === 'normal' ? current.scope : 'personal',
                businessId: flowType === 'normal' ? current.businessId : '',
                businessAccountId: flowType === 'normal' ? current.businessAccountId : '',
                categoryId: flowType === 'debt_borrowed' ? 'debt_borrowed' : flowType === 'repayment_received' ? 'debt_repayment_received' : 'other_income',
                repaymentDebtId: flowType === 'repayment_received' ? current.repaymentDebtId : '',
              }));
            }} className="mt-1.5 h-11 w-full rounded-xl border border-slate-200 bg-white px-3 text-sm font-normal">
              <option value="normal">Revenu ordinaire</option>
              <option value="debt_borrowed">Dette contractée (argent emprunté)</option>
              <option value="repayment_received">Remboursement reçu</option>
            </select>
          </label>}
          {draft.type === 'income' && draft.incomeFlowType === 'normal' && <>
            <label className="block text-xs font-semibold text-slate-700">Catégorie de revenu
              <select value={draft.categoryId} onChange={(event) => setDraft((current) => ({ ...current, categoryId: event.target.value, manualCategoryOverride: true, supplierId: '', personId: '', partnerId: '', clientId: '', investmentName: '', obligationId: '', businessInvoiceId: '' }))} className="mt-1.5 h-11 w-full rounded-xl border border-slate-200 bg-white px-3 text-sm font-normal">
                {categories.map((category) => <option key={category.id} value={category.id}>{category.label || category.name}</option>)}
              </select>
            </label>
            <label className="block text-xs font-semibold text-slate-700">Source du revenu
              <input required value={draft.source} onChange={(event) => setDraft((current) => ({ ...current, source: event.target.value }))} placeholder="Ex. Salaire, vente, activité…" className="mt-1.5 h-11 w-full rounded-xl border border-slate-200 px-3 text-sm font-normal"/>
            </label>
          </>}
          {draft.type === 'income' && draft.incomeFlowType === 'debt_borrowed' && <>
            <label className="block text-xs font-semibold text-slate-700">Type de créancier
              <select value={draft.incomeCounterpartyType || 'person'} onChange={(event) => setDraft((current) => ({ ...current, incomeCounterpartyType: event.target.value, incomePerson: '', incomeBankName: '' }))} className="mt-1.5 h-11 w-full rounded-xl border border-slate-200 bg-white px-3 text-sm font-normal">
                <option value="person">Une personne</option><option value="bank">Une banque</option>
              </select>
            </label>
            {draft.incomeCounterpartyType === 'bank'
              ? <label className="block text-xs font-semibold text-slate-700">Nom de la banque
                  <input required value={draft.incomeBankName || ''} onChange={(event) => setDraft((current) => ({ ...current, incomeBankName: event.target.value }))} placeholder="Ex. Afriland First Bank" className="mt-1.5 h-11 w-full rounded-xl border border-slate-200 px-3 text-sm font-normal"/>
                </label>
              : <label className="block text-xs font-semibold text-slate-700">Personne auprès de qui tu empruntes
                  <input required value={draft.incomePerson || ''} onChange={(event) => setDraft((current) => ({ ...current, incomePerson: event.target.value }))} placeholder="Nom de la personne" className="mt-1.5 h-11 w-full rounded-xl border border-slate-200 px-3 text-sm font-normal"/>
                </label>}
            <div className="grid grid-cols-2 gap-2">
              <label className="block text-xs font-semibold text-slate-700">Téléphone (facultatif)
                <input value={draft.incomePhone || ''} onChange={(event) => setDraft((current) => ({ ...current, incomePhone: event.target.value }))} className="mt-1.5 h-11 w-full rounded-xl border border-slate-200 px-3 text-sm font-normal"/>
              </label>
              <label className="block text-xs font-semibold text-slate-700">Date d’échéance
                <input type="date" required value={draft.incomeDueDate || ''} onChange={(event) => setDraft((current) => ({ ...current, incomeDueDate: event.target.value }))} className="mt-1.5 h-11 w-full rounded-xl border border-slate-200 px-3 text-sm font-normal"/>
              </label>
            </div>
            <div className="rounded-xl bg-slate-50 p-3 text-[11px] leading-5 text-slate-700">
              <p className="mb-2 font-semibold">Qu’as-tu réellement reçu ?</p>
              <label className="flex cursor-pointer items-start gap-2"><input type="radio" name="quick-income-borrowed-funding" checked={draft.incomeAvailableAsFunding === true} onChange={() => setDraft((current) => ({ ...current, incomeAvailableAsFunding: true }))} className="mt-0.5"/><span><strong>De l’argent</strong><span className="block leading-5 text-slate-500">La somme m’a été remise et peut financer mes dépenses.</span></span></label>
              <label className="mt-3 flex cursor-pointer items-start gap-2"><input type="radio" name="quick-income-borrowed-funding" checked={draft.incomeAvailableAsFunding === false} onChange={() => setDraft((current) => ({ ...current, incomeAvailableAsFunding: false }))} className="mt-0.5"/><span><strong>Des biens ou services à crédit</strong><span className="block leading-5 text-slate-500">Je note la valeur de ce que j’ai pris, mais cela ne devient pas une source d’argent.</span></span></label>
            </div>
          </>}
          {draft.type === 'income' && draft.incomeFlowType === 'repayment_received' && <label className="block text-xs font-semibold text-slate-700">Créance remboursée
            <select value={draft.repaymentDebtId || ''} onChange={(event) => setDraft((current) => ({ ...current, repaymentDebtId: event.target.value }))} className="mt-1.5 h-11 w-full rounded-xl border border-slate-200 bg-white px-3 text-sm font-normal">
              <option value="">Choisir la personne qui t’a remboursé</option>
              {captureOptions.receivables.map((debt) => <option key={debt.id} value={debt.id}>{debt.person || 'Personne'} · reste à recevoir {Number(debt.remaining || 0).toLocaleString('fr-FR')} FCFA</option>)}
            </select>
            {optionsLoading && <span className="mt-1 block text-[10px] font-normal text-slate-500">Chargement des créances…</span>}
            {!optionsLoading && captureOptions.receivables.length === 0 && <span className="mt-1 block text-[10px] font-normal text-amber-700">Aucune créance active à encaisser.</span>}
          </label>}
          {draft.type !== 'income' && <label className="block text-xs font-semibold text-slate-700">Catégorie
            <select value={draft.categoryId} onChange={(event) => setDraft((current) => ({ ...current, categoryId: event.target.value, manualCategoryOverride: true, supplierId: '', personId: '', partnerId: '', clientId: '', investmentName: '', obligationId: '', businessInvoiceId: '' }))} className="mt-1.5 h-11 w-full rounded-xl border border-slate-200 bg-white px-3 text-sm font-normal">
              {categories.map((category) => <option key={category.id} value={category.id}>{category.label}</option>)}
            </select>
          </label>}

          {businessSupplierCategory && <label className="block text-xs font-semibold text-slate-700">Fournisseur associé {businessSupplierRequiredCategory ? '(obligatoire)' : '(facultatif)'}
            <select required={businessSupplierRequiredCategory} value={draft.supplierId || ''} onChange={(event) => setDraft((current) => ({ ...current, supplierId: event.target.value, obligationId: '' }))} className="mt-1.5 h-11 w-full rounded-xl border border-slate-200 bg-white px-3 text-sm font-normal">
              <option value="">{businessResourcesLoading[draft.businessId] ? 'Chargement des fournisseurs…' : 'Sélectionner un fournisseur'}</option>
              {activeSuppliers.map((row) => <option key={row.id} value={row.id}>{row.name}</option>)}
            </select>
            {!businessResourcesLoading[draft.businessId] && activeSuppliers.length === 0 && <span className="mt-1 block text-[10px] font-normal text-amber-700">Aucun fournisseur enregistré dans cette entreprise. Ajoute sa fiche dans Fournisseurs avant de confirmer cette catégorie.</span>}
          </label>}
          {businessPayrollCategory && <label className="block text-xs font-semibold text-slate-700">Membre de l’équipe à rémunérer
            <select required value={draft.personId || ''} onChange={(event) => setDraft((current) => ({ ...current, personId: event.target.value, obligationId: '' }))} className="mt-1.5 h-11 w-full rounded-xl border border-slate-200 bg-white px-3 text-sm font-normal">
              <option value="">Sélectionner un membre</option>
              {activePeople.map((row) => <option key={row.id} value={row.id}>{row.name}</option>)}
            </select>
            {!businessResourcesLoading[draft.businessId] && activePeople.length === 0 && <span className="mt-1 block text-[10px] font-normal text-amber-700">Aucun membre actif enregistré dans l’équipe de cette entreprise.</span>}
          </label>}
          {businessPartnerCategory && <label className="block text-xs font-semibold text-slate-700">Partenaire concerné
            <select required value={draft.partnerId || ''} onChange={(event) => setDraft((current) => ({ ...current, partnerId: event.target.value, source: activePartners.find((row) => row.id === event.target.value)?.name || current.source }))} className="mt-1.5 h-11 w-full rounded-xl border border-slate-200 bg-white px-3 text-sm font-normal">
              <option value="">Sélectionner un partenaire</option>
              {activePartners.map((row) => <option key={row.id} value={row.id}>{row.name}</option>)}
            </select>
            {!businessResourcesLoading[draft.businessId] && activePartners.length === 0 && <span className="mt-1 block text-[10px] font-normal text-amber-700">Aucun partenaire enregistré dans cette entreprise.</span>}
          </label>}
          {businessClientCategory && !draft.businessInvoiceId && <label className="block text-xs font-semibold text-slate-700">Client associé (facultatif)
            <select value={draft.clientId || ''} onChange={(event) => setDraft((current) => ({ ...current, clientId: event.target.value, source: activeClients.find((row) => row.id === event.target.value)?.name || current.source }))} className="mt-1.5 h-11 w-full rounded-xl border border-slate-200 bg-white px-3 text-sm font-normal">
              <option value="">Vente sans fiche client</option>
              {activeClients.map((row) => <option key={row.id} value={row.id}>{row.name}</option>)}
            </select>
          </label>}
          {draft.scope === 'business' && draft.type === 'income' && ['sales', 'services', 'subscriptions'].includes(draft.categoryId) && <label className="block text-xs font-semibold text-slate-700">Facture client réglée (facultatif)
            <select value={draft.businessInvoiceId || ''} onChange={(event) => {
              const invoiceId = event.target.value;
              const invoice = openBusinessInvoices.find((row) => row.id === invoiceId);
              setDraft((current) => ({ ...current, businessInvoiceId: invoiceId, clientId: '', source: invoice ? 'Paiement facture ' + invoice.title : current.source }));
            }} className="mt-1.5 h-11 w-full rounded-xl border border-slate-200 bg-white px-3 text-sm font-normal">
              <option value="">Nouvel encaissement (pas une facture existante)</option>
              {openBusinessInvoices.map((row) => <option key={row.id} value={row.id}>{row.title} · reste {Number(row.remaining ?? (Number(row.totalAmount || 0) - Number(row.amountPaid || 0))).toLocaleString('fr-FR')} FCFA</option>)}
            </select>
            <span className="mt-1 block text-[10px] font-normal text-slate-500">En reliant une facture, Pata met à jour son solde et le client sans enregistrer un deuxième revenu.</span>
          </label>}
          {draft.scope === 'business' && draft.type === 'expense' && draft.categoryId === 'equipment' && <label className="block text-xs font-semibold text-slate-700">Investissement réalisé dans
            <input required maxLength={140} value={draft.investmentName || ''} onChange={(event) => setDraft((current) => ({ ...current, investmentName: event.target.value }))} placeholder="Ex. Achat d’un ordinateur pour le studio" className="mt-1.5 h-11 w-full rounded-xl border border-slate-200 px-3 text-sm font-normal"/>
          </label>}
          {linkedBusinessObligations.length > 0 && <label className="block text-xs font-semibold text-slate-700">Obligation existante à régler (facultatif)
            <select value={draft.obligationId || ''} onChange={(event) => setDraft((current) => ({ ...current, obligationId: event.target.value }))} className="mt-1.5 h-11 w-full rounded-xl border border-slate-200 bg-white px-3 text-sm font-normal">
              <option value="">Nouvelle opération (ne pas régler une obligation existante)</option>
              {linkedBusinessObligations.map((row) => <option key={row.id} value={row.id}>{row.title} · reste {Number(row.remaining ?? (Number(row.amount || 0) - Number(row.amountPaid || 0))).toLocaleString('fr-FR')} FCFA</option>)}
            </select>
            <span className="mt-1 block text-[10px] font-normal text-slate-500">En choisissant une obligation, Pata enregistre uniquement son paiement et actualise le reste dû, sans créer une deuxième dépense.</span>
          </label>}
          {draft.type === 'bill' && <>
            <label className="block text-xs font-semibold text-slate-700">Type de facture
              <select value={draft.billType || 'other'} onChange={(event) => setDraft((current) => ({ ...current, billType: event.target.value }))} className="mt-1.5 h-11 w-full rounded-xl border border-slate-200 bg-white px-3 text-sm font-normal">
                <option value="electricity">Électricité</option><option value="water">Eau</option><option value="rent">Loyer</option><option value="television">Télévision</option><option value="internet">Internet</option><option value="telephone">Téléphone</option><option value="taxes">Impôts et taxes</option><option value="insurance">Assurance</option><option value="school">Scolarité</option><option value="subscription">Abonnement</option><option value="other">Autre facture</option>
              </select>
            </label>
            <div className="grid grid-cols-2 gap-2">
              <label className="block text-xs font-semibold text-slate-700">Date d’échéance
                <input type="date" value={draft.dueDate || ''} onChange={(event) => setDraft((current) => ({ ...current, dueDate: event.target.value }))} className="mt-1.5 h-11 w-full rounded-xl border border-slate-200 px-3 text-sm font-normal"/>
              </label>
              <label className="block text-xs font-semibold text-slate-700">Fréquence
                <select value={draft.frequency || 'once'} onChange={(event) => setDraft((current) => ({ ...current, frequency: event.target.value }))} className="mt-1.5 h-11 w-full rounded-xl border border-slate-200 bg-white px-3 text-sm font-normal">
                  <option value="once">Une seule fois</option><option value="weekly">Chaque semaine</option><option value="monthly">Chaque mois</option><option value="quarterly">Tous les 3 mois</option><option value="yearly">Chaque année</option>
                </select>
              </label>
            </div>
            {draft.sharedImageData && <div className="flex items-center gap-3 rounded-xl border border-slate-200 p-2.5">
              <img src={draft.sharedImageData} alt="Justificatif partagé" className="h-16 w-16 rounded-lg border border-slate-200 object-cover"/>
              <span className="min-w-0 text-xs leading-5 text-slate-600">Le justificatif sera enregistré avec cette facture lors de la confirmation.</span>
            </div>}
            {draft.type === 'bill' && draft.imageUrl && <p className="text-[10px] text-emerald-700">Photo de facture déjà associée.</p>}
          </>}
          <label className="block text-xs font-semibold text-slate-700">Détail (facultatif)
            <input value={draft.note} onChange={(event) => setDraft((current) => ({ ...current, note: event.target.value }))} className="mt-1.5 h-11 w-full rounded-xl border border-slate-200 px-3 text-sm font-normal"/>
          </label>
          {draft.analysisWarning && <p className="rounded-xl bg-amber-50 p-3 text-[11px] leading-5 text-amber-900">{draft.analysisWarning}</p>}
          {draft.confirmationRequired && <p className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs leading-5 text-amber-900">{draft.confirmationMessage}</p>}
          {error && <p role="alert" className="rounded-xl bg-rose-50 p-3 text-xs text-rose-700">{error}</p>}
          <div className="flex gap-2 pt-1">
            <button type="button" onClick={closeDraft} disabled={working} className="flex-1 rounded-xl border border-slate-200 px-3 py-3 text-sm font-semibold text-slate-700 disabled:opacity-50">Annuler</button>
            <button type="submit" disabled={working} className="flex-1 inline-flex items-center justify-center gap-2 rounded-xl bg-[#075b43] px-3 py-3 text-sm font-semibold text-white disabled:opacity-50">{working ? <LoaderCircle size={16} className="animate-spin"/> : <Check size={16}/>} {working ? 'Enregistrement…' : draft.confirmationRequired ? 'Confirmer quand même' : 'Confirmer l’opération'}</button>
          </div>
        </form>
      </Modal>
    </>
  );
}
