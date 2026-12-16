'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import { App } from '@capacitor/app';
import { Capacitor } from '@capacitor/core';
import { PataSms } from '@/lib/sms/nativePlugin';
import { AlertTriangle, ArrowDownLeft, ArrowUpRight, Check, ClipboardPaste, FileText, MessageSquareText, X } from 'lucide-react';
import { Modal } from '@/components/ui/Modal';
import { Button } from '@/components/ui/Button';
import { useAuth } from '@/hooks/useAuth';
import { useDebts } from '@/hooks/useDebts';
import { useIncomes } from '@/hooks/useIncomes';
import { useExpenses } from '@/hooks/useExpenses';
import { getWithdrawalFundingSuggestion } from '@/lib/finance/cashWithdrawal.mjs';
import { subscribeProjects } from '@/lib/firestore/projects';
import { subscribeBills } from '@/lib/firestore/bills';
import { useCustomCategories } from '@/hooks/useCustomCategories';
import { BUSINESS_EXPENSE_CATEGORIES, BUSINESS_INCOME_CATEGORIES } from '@/lib/business/categories.mjs';
import { parseMobileMoneySms } from '@/lib/sms/parseMobileMoneySms.mjs';
import { getAvailableSmsBillsForPayment, resolveSmsBillChoice, smsBillCategory } from '@/lib/sms/smsBillChoice.mjs';
import { useBlockingDialog } from '@/hooks/useBlockingDialog';
function normalizeDebtMatch(value) {
  return String(value || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]/g, '');
}

function matchingDebtsForSms(item, debts) {
  const counterparty = normalizeDebtMatch(item?.counterparty);
  if (counterparty.length < 3) return [];
  const expectedType = item.direction === 'income' ? 'owed_to_me' : 'i_owe';
  return debts.filter((debt) => debt.type === expectedType && ['active', 'partial', 'late'].includes(debt.status) && Number(debt.remaining) > 0)
    .filter((debt) => [normalizeDebtMatch(debt.person), normalizeDebtMatch(debt.phone)]
      .filter((candidate) => candidate.length >= 3)
      .some((candidate) => candidate === counterparty || candidate.includes(counterparty) || counterparty.includes(candidate)));
}

function availableRepaymentDebtsForSms(item, debts) {
  if (item?.direction === 'withdrawal') return [];
  const expectedType = item?.direction === 'income' ? 'owed_to_me' : 'i_owe';
  return debts
    .filter((debt) => debt.type === expectedType && ['active', 'partial', 'late'].includes(debt.status) && Number(debt.remaining) > 0)
    .sort((a, b) => String(a.person || '').localeCompare(String(b.person || ''), 'fr'));
}

function getSmsChoiceForItem(item, savedChoice = {}) {
  const persistedBillChoice = item?.billPayment === true ? {
    recordBill: true,
    billId: item.billId || 'new',
    billName: item.billName ?? undefined,
    billType: item.billType ?? undefined,
    billFrequency: item.billFrequency ?? undefined,
    billNextDueDate: item.billNextDueDate || '',
    billExpenseCategoryId: item.billExpenseCategoryId || item.categoryId || undefined,
  } : {};
  const persistedBusinessChoice = item?.scope === 'business' ? {
    scope: 'business',
    businessId: item.businessId || '',
    businessAccountId: item.businessAccountId || '',
    businessDestinationAccountId: item.businessDestinationAccountId || '',
    categoryId: item.categoryId || '',
    supplierId: item.supplierId || '',
    personId: item.personId || '',
    partnerId: item.partnerId || '',
    clientId: item.clientId || '',
    investmentName: item.investmentName || '',
    obligationId: item.obligationId || '',
    businessInvoiceId: item.businessInvoiceId || '',
  } : {};
  return {
    scope: item?.scope === 'business' ? 'business' : 'personal',
    ...persistedBillChoice,
    ...persistedBusinessChoice,
    ...(savedChoice || {}),
  };
}

function getSelectedBillForSms(item, selectedBillId, bills) {
  const id = String(selectedBillId || '').trim();
  if (!id || id === 'new') return null;
  const persistedForThisImport = item?.billPayment === true && item.billId === id && item.billDueDate;
  const available = (Array.isArray(bills) ? bills : []).find((bill) => bill.id === id);
  if (available) {
    return persistedForThisImport ? {
      ...available,
      name: item.billName || available.name,
      expenseCategoryId: item.billExpenseCategoryId || item.categoryId || available.expenseCategoryId,
      nextDueDate: item.billDueDate,
    } : available;
  }
  if (!persistedForThisImport) return null;
  return {
    id,
    name: item.billName || 'Facture associée',
    expenseCategoryId: item.billExpenseCategoryId || item.categoryId || 'other',
    nextDueDate: item.billDueDate,
    amount: null,
    isVariable: false,
    persistedPayment: true,
  };
}

async function hashTransaction(provider, transactionId) {
  const input = new TextEncoder().encode(provider + ':' + transactionId);
  const digest = await crypto.subtle.digest('SHA-256', input);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

export function SmsImportCoordinator() {
  const router = useRouter();
  const { user } = useAuth();
  const { categories: allExpenseCategories } = useCustomCategories('expense');
  const { categories: allIncomeCategories } = useCustomCategories('income');
  const { debts } = useDebts();
  const { incomes } = useIncomes();
  const { expenses } = useExpenses();
  const [projects, setProjects] = useState([]);
  const [bills, setBills] = useState([]);
  const [billsLoaded, setBillsLoaded] = useState(false);
  const availableBills = useMemo(() => getAvailableSmsBillsForPayment(bills), [bills]);
  const [pending, setPending] = useState([]);
  const [choices, setChoices] = useState({});
  const [warnings, setWarnings] = useState({});
  const [workingId, setWorkingId] = useState('');
  const [notice, setNotice] = useState('');
  const blockingDialogOpen = useBlockingDialog();
  const [budgetPrompt, setBudgetPrompt] = useState(null);
  const [modalOpen, setModalOpen] = useState(false);
  const [pasteOpen, setPasteOpen] = useState(false);
  const [pasteText, setPasteText] = useState('');
  const [pasteProvider, setPasteProvider] = useState('auto');
  const [pastePreview, setPastePreview] = useState(null);
  const [pasteError, setPasteError] = useState('');
  const [pasteWorking, setPasteWorking] = useState(false);
  const [businesses, setBusinesses] = useState([]);
  const [businessesLoaded, setBusinessesLoaded] = useState(false);
  const [businessesLoading, setBusinessesLoading] = useState(false);
  const [businessAccounts, setBusinessAccounts] = useState({});
  const [businessAccountsLoading, setBusinessAccountsLoading] = useState({});
  const [businessResources, setBusinessResources] = useState({});
  const [businessResourcesLoading, setBusinessResourcesLoading] = useState({});
  const [businessOptionsError, setBusinessOptionsError] = useState('');
  const needsProjectOptions = pending.some((item) => choices[item.id]?.expenseType === 'project');

  useEffect(() => {
    if (!user || !needsProjectOptions) {
      setProjects([]);
      return undefined;
    }
    return subscribeProjects(user.uid, setProjects);
  }, [user, needsProjectOptions]);

  useEffect(() => {
    if (!user?.uid) {
      setBills([]);
      setBillsLoaded(false);
      return undefined;
    }
    setBillsLoaded(false);
    return subscribeBills(
      user.uid,
      (rows) => { setBills(rows); setBillsLoaded(true); },
      () => { setBills([]); setBillsLoaded(true); }
    );
  }, [user?.uid]);

  const loadPending = useCallback(async () => {
    if (!user) return [];
    const token = await user.getIdToken();
    const response = await fetch('/api/sms-import', { headers: { Authorization: 'Bearer ' + token }, cache: 'no-store' });
    const result = await response.json().catch(() => ({}));
    if (!response.ok || !result.success) throw new Error(result.error || 'Imports SMS indisponibles.');
    const rows = result.pending || [];
    setPending(rows);
    return rows;
  }, [user]);

  const stageParsed = useCallback(async (parsed, sourceMode = 'automatic') => {
    if (!user || !parsed) return false;
    const transactionHash = parsed.transactionHash || await hashTransaction(parsed.provider, parsed.transactionId);
    const token = await user.getIdToken();
    const response = await fetch('/api/sms-import', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
      body: JSON.stringify({
        action: 'stage', source: sourceMode, provider: parsed.provider, transactionHash,
        amount: parsed.amount, eventType: parsed.eventType, direction: parsed.direction,
        date: parsed.date, time: parsed.time, counterparty: parsed.counterparty || null,
        feeAmount: parsed.feeAmount == null ? null : Number(parsed.feeAmount),
        newBalance: parsed.newBalance == null ? null : Number(parsed.newBalance),
      }),
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok || !result.success) throw new Error(result.error || 'La transaction SMS n’a pas pu être enregistrée.');
    return transactionHash;
  }, [user]);

  useEffect(() => {
    const openPaste = () => {
      setPasteText('');
      setPasteProvider('auto');
      setPastePreview(null);
      setPasteError('');
      setPasteOpen(true);
    };
    window.addEventListener('pata:sms-paste-open', openPaste);
    return () => window.removeEventListener('pata:sms-paste-open', openPaste);
  }, []);

  const analyzePastedSms = () => {
    const text = String(pasteText || '').trim();
    if (!text) {
      setPasteError('Colle d’abord le texte complet du SMS Mobile Money.');
      setPastePreview(null);
      return;
    }
    const sender = pasteProvider === 'mtn_momo' ? 'MTN MoMo'
      : pasteProvider === 'orange_money' ? 'Orange Money' : '';
    const parsed = parseMobileMoneySms(text, { sender, receivedAt: new Date() });
    if (!parsed) {
      setPastePreview(null);
      setPasteError('Aucune confirmation de transaction reconnue. Vérifie que le message est complet, qu’il vient bien de MTN MoMo ou Orange Money et qu’il confirme une opération réellement effectuée.');
      return;
    }
    setPasteError('');
    setPastePreview(parsed);
  };

  const submitPastedSms = async () => {
    if (!pastePreview || pasteWorking) return;
    setPasteWorking(true);
    setPasteError('');
    try {
      const transactionHash = await stageParsed(pastePreview, 'paste');
      const rows = await loadPending();
      const staged = rows.some((row) => row.id === transactionHash);
      setPasteOpen(false);
      setPastePreview(null);
      setPasteText('');
      setPasteError('');
      setModalOpen(staged);
      setNotice(staged
        ? 'SMS analysé. Vérifie les informations dans la fenêtre Mobile Money avant de confirmer.'
        : 'Cette transaction a déjà été traitée ou refusée. Pata n’a créé aucun doublon.');
    } catch (error) {
      setPasteError(error?.message || 'Impossible de préparer cette transaction SMS.');
    } finally {
      setPasteWorking(false);
    }
  };

  const syncDeviceInbox = useCallback(async () => {
    if (!user || !Capacitor.isNativePlatform()) return;
    try {
      // Les SMS reçus en arrière-plan sont envoyés par WorkManager directement
      // au serveur ; on ne les remet plus en attente de confirmation manuelle ici.
      await PataSms.retryPendingSync().catch(() => {});
      const native = await PataSms.getPendingSms();
      const ownPending = (native.items || []).filter((item) => !item.ownerUid || item.ownerUid === user.uid);
      if (ownPending.length) {
        setNotice('Pata synchronise ' + ownPending.length + ' SMS reconnu(s) en arrière-plan. Les opérations sont enregistrées automatiquement dès que la connexion revient.');
      }

      const shared = await PataSms.getSharedSms();
      if (shared?.text) {
        const parsed = parseMobileMoneySms(shared.text);
        if (parsed) {
          try {
            const transactionHash = await stageParsed(parsed, 'sharesheet');
            await PataSms.clearSharedSms();
            setNotice('SMS partagé analysé sur cet appareil. Vérifie les informations puis confirme l’opération.');
          } catch (error) {
            setNotice(error.message || 'Impossible d’importer ce SMS partagé.');
          }
        } else {
          await PataSms.clearSharedSms();
          setNotice('Ce message ne correspond pas à une confirmation Mobile Money reconnue. Aucune opération n’a été ajoutée.');
        }
      }
      await loadPending();
    } catch (error) {
      console.warn('[PATA SMS SYNC]', error?.message || error);
    }
  }, [user, stageParsed, loadPending]);

  useEffect(() => {
    if (!user) return undefined;
    let active = true;
    let appListener = null;
    const run = () => { if (active) syncDeviceInbox(); };
    run();
    const onFocus = () => run();
    const onVisibility = () => { if (document.visibilityState === 'visible') run(); };
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onVisibility);
    if (Capacitor.isNativePlatform()) {
      App.addListener('appStateChange', ({ isActive }) => { if (isActive) run(); }).then((listener) => { appListener = listener; }).catch(() => {});
    }
    return () => {
      active = false;
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onVisibility);
      appListener?.remove?.();
    };
  }, [user, syncDeviceInbox]);

  useEffect(() => { if (pending.length > 0) setModalOpen(true); }, [pending.length]);

  const loadBusinesses = useCallback(async () => {
    if (businessesLoaded) return businesses;
    if (!user) return [];
    setBusinessesLoading(true);
    setBusinessOptionsError('');
    try {
      const token = await user.getIdToken();
      const response = await fetch('/api/businesses', { headers: { Authorization: 'Bearer ' + token }, cache: 'no-store' });
      const result = await response.json().catch(() => ({}));
      if (!response.ok || !result.success) throw new Error(result.error || 'Impossible de charger les entreprises.');
      const rows = (Array.isArray(result.businesses) ? result.businesses : [])
        .filter((business) => business.readOnly !== true && business.status !== 'archived');
      setBusinesses(rows);
      setBusinessesLoaded(true);
      if (!rows.length) setBusinessOptionsError('Aucune entreprise modifiable n’est disponible sur ce compte.');
      return rows;
    } catch (error) {
      setBusinessOptionsError(error?.message || 'Impossible de charger les entreprises.');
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
        headers: { Authorization: 'Bearer ' + token }, cache: 'no-store',
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok || !result.success) throw new Error(result.error || 'Impossible de charger les caisses de cette entreprise.');
      const rows = (Array.isArray(result.accounts) ? result.accounts : []).filter((account) => account.active !== false);
      setBusinessAccounts((current) => ({ ...current, [id]: rows }));
      setChoices((current) => {
        const next = { ...current };
        Object.entries(next).forEach(([itemId, choice]) => {
          if (choice.scope !== 'business' || choice.businessId !== id) return;
          const pendingItem = pending.find((row) => row.id === itemId);
          const isWithdrawal = pendingItem?.eventType === 'withdrawal' || pendingItem?.direction === 'withdrawal';
          const providerMatch = isWithdrawal
            ? rows.find((row) => row.type === pendingItem?.provider)
              || rows.find((row) => String(row.name || '').toLowerCase().includes(pendingItem?.provider === 'mtn_momo' ? 'mtn' : 'orange'))
            : null;
          const source = choice.businessAccountId ? rows.find((row) => row.id === choice.businessAccountId)
            : (providerMatch || rows.find((row) => row.id === 'main') || rows[0]);
          const destination = isWithdrawal && !choice.businessDestinationAccountId
            ? (rows.find((row) => row.type === 'cash' && row.id !== source?.id) || rows.find((row) => row.id !== source?.id))
            : null;
          next[itemId] = {
            ...choice,
            ...(!choice.businessAccountId && source ? { businessAccountId: source.id } : {}),
            ...(isWithdrawal && !choice.businessDestinationAccountId && destination ? { businessDestinationAccountId: destination.id } : {}),
          };
        });
        return next;
      });
      if (!rows.length) setBusinessOptionsError('Cette entreprise ne possède aucun compte ou aucune caisse active.');
      return rows;
    } catch (error) {
      setBusinessOptionsError(error?.message || 'Impossible de charger les caisses de cette entreprise.');
      return [];
    } finally {
      setBusinessAccountsLoading((current) => ({ ...current, [id]: false }));
    }
  }, [user, businessAccounts, pending]);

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
      if (!response.ok || !result.success) throw new Error(result.error || 'Impossible de charger les fiches professionnelles.');
      const records = result.businessResources || {};
      setBusinessResources((current) => ({ ...current, [id]: records }));
      return records;
    } catch (error) {
      setBusinessOptionsError(error?.message || 'Impossible de charger les fournisseurs, partenaires, clients et obligations.');
      return null;
    } finally {
      setBusinessResourcesLoading((current) => ({ ...current, [id]: false }));
    }
  }, [user, businessResources]);

  const pendingBusinessIds = useMemo(() => [...new Set(
    pending.map((item) => {
      const choice = getSmsChoiceForItem(item, choices[item.id]);
      return choice.scope === 'business' ? String(choice.businessId || '').trim() : '';
    }).filter(Boolean)
  )].sort().join('|'), [pending, choices]);

  useEffect(() => {
    const ids = pendingBusinessIds.split('|').filter(Boolean);
    ids.forEach((id) => {
      void loadBusinessAccounts(id);
      void loadBusinessResources(id);
    });
  }, [pendingBusinessIds, loadBusinessAccounts, loadBusinessResources]);

    const updateChoice = (id, patch) => setChoices((current) => ({ ...current, [id]: { ...(current[id] || {}), ...patch } }));

  const confirm = async (item) => {
    setWorkingId(item.id);
    setNotice('');
    try {
      const choice = getSmsChoiceForItem(item, choices[item.id]);
      const { billName, billType, billFrequency, billExpenseCategoryId } = resolveSmsBillChoice(item, choice);
      const isIncome = item.direction === 'income';
      const isCashWithdrawal = item.eventType === 'withdrawal';
      const recordBill = !isIncome && !isCashWithdrawal && choice.recordBill === true;
      const scope = choice.scope === 'business' ? 'business' : 'personal';
      const businessId = String(choice.businessId || '').trim();
      const businessAccountId = String(choice.businessAccountId || '').trim();
      const businessDestinationAccountId = String(choice.businessDestinationAccountId || '').trim();
      const businessRecords = businessResources[businessId] || {};
      const supplierId = String(choice.supplierId || '').trim();
      const personId = String(choice.personId || '').trim();
      const partnerId = String(choice.partnerId || '').trim();
      const clientId = String(choice.clientId || '').trim();
      const investmentName = String(choice.investmentName || '').trim();
      const obligationId = String(choice.obligationId || '').trim();
      const businessInvoiceId = String(choice.businessInvoiceId || '').trim();
      const selectedBillId = String(choice.billId || '').trim();
      const selectedSmsBill = recordBill ? getSelectedBillForSms(item, selectedBillId, availableBills) : null;
      const createNewBill = recordBill && selectedBillId === 'new';
      const debtCandidates = matchingDebtsForSms(item, debts);
      const repaymentDebtId = recordBill ? '' : (Object.prototype.hasOwnProperty.call(choice, 'repaymentDebtId') ? choice.repaymentDebtId : (debtCandidates.length === 1 ? debtCandidates[0].id : ''));
      const selectedCategoryId = recordBill
        ? (selectedSmsBill?.expenseCategoryId || billExpenseCategoryId)
        : choice.categoryId || (isIncome ? 'other_income' : item.suggestedCategoryId || 'other');
      const isSupplierCategory = scope === 'business' && !isIncome
        && ['purchases', 'supplier_payment', 'stock_replenishment', 'raw_materials', 'subcontracting', 'professional_services', 'rent', 'utilities', 'transport', 'marketing', 'maintenance', 'office_supplies', 'insurance', 'travel', 'software', 'training', 'legal_accounting', 'equipment'].includes(selectedCategoryId);
      const isSupplierRequiredCategory = scope === 'business' && !isIncome
        && ['purchases', 'supplier_payment', 'stock_replenishment', 'raw_materials'].includes(selectedCategoryId);
      const isPayrollCategory = scope === 'business' && !isIncome && selectedCategoryId === 'salaries';
      const isPartnerCategory = scope === 'business'
        && ((!isIncome && selectedCategoryId === 'commissions') || (isIncome && selectedCategoryId === 'capital_contribution'));
      const isClientCategory = scope === 'business' && isIncome
        && ['sales', 'services', 'subscriptions'].includes(selectedCategoryId);
      const selectedBusinessObligations = (businessRecords.obligations || []).filter((row) => {
        const remaining = Math.max(0, Number(row.remaining ?? (Number(row.amount || 0) - Number(row.amountPaid || 0))) || 0);
        if (remaining <= 0 || ['completed', 'cancelled'].includes(String(row.status || '').toLowerCase())) return false;
        if (isSupplierCategory) return Boolean(supplierId) && row.supplierId === supplierId;
        if (isPayrollCategory) return Boolean(personId) && row.personId === personId && ['salary', 'commission'].includes(String(row.type || ''));
        return false;
      });
      const selectedBusinessInvoices = (businessRecords.invoices || []).filter((row) =>
        ['unpaid', 'partial'].includes(String(row.status || '').toLowerCase())
          && Number(row.remaining ?? (Number(row.totalAmount || 0) - Number(row.amountPaid || 0))) > 0);
      const withdrawalSuggestion = isCashWithdrawal ? getWithdrawalFundingSuggestion(incomes, expenses, item.provider, item.amount) : null;
      const withdrawalSourceIncomeId = isCashWithdrawal ? (choice.withdrawalSourceIncomeId || withdrawalSuggestion.defaultSourceId) : '';
      const isDebtRepayment = !isIncome && !isCashWithdrawal && !recordBill
        && (selectedCategoryId === 'debt_repayment' || Boolean(repaymentDebtId));
      const incomeSourceId = !isIncome && !isCashWithdrawal
        ? String(choice.incomeSourceId || 'external').trim()
        : 'external';
      if (scope === 'business') {
        if (recordBill || item.billPayment === true || repaymentDebtId
          || (isIncome && selectedCategoryId === 'debt_repayment_received')
          || (!isIncome && selectedCategoryId === 'debt_repayment')) {
          throw new Error('Les factures personnelles et remboursements de dettes personnelles doivent rester dans leurs parcours dédiés.');
        }
        if (!businessId || !businessAccountId) throw new Error('Choisis l’entreprise et le compte professionnel qui porte cette opération.');
        if (isCashWithdrawal && (!businessDestinationAccountId || businessDestinationAccountId === businessAccountId)) {
          throw new Error('Pour un retrait en entreprise, choisis le compte Mobile Money débité et un autre compte qui reçoit les fonds.');
        }
        if (isSupplierRequiredCategory && !supplierId) throw new Error('Choisis le fournisseur concerné avant de confirmer cette opération.');
        if (isPayrollCategory && !personId) throw new Error('Choisis le membre de l’équipe à rémunérer avant de confirmer.');
        if (isPartnerCategory && !partnerId) throw new Error('Choisis le partenaire concerné avant de confirmer.');
        if (selectedCategoryId === 'equipment' && !investmentName) throw new Error('Indique dans quoi cet investissement est réalisé.');
        if (obligationId && !selectedBusinessObligations.some((row) => row.id === obligationId)) {
          throw new Error('L’obligation sélectionnée n’est plus disponible pour ce tiers. Actualise puis réessaie.');
        }
        if (businessInvoiceId && (!isIncome || selectedCategoryId === 'capital_contribution'
          || !selectedBusinessInvoices.some((row) => row.id === businessInvoiceId))) {
          throw new Error('La facture client sélectionnée n’est plus disponible pour cet encaissement.');
        }
      }
      if (item.direction === 'withdrawal' && choice.confirmWithdrawal !== true) {
        throw new Error('Confirme explicitement que tu souhaites comptabiliser ce retrait comme une sortie.');
      }
      if (isDebtRepayment && !repaymentDebtId) {
        throw new Error('Choisis la dette concernée pour enregistrer ce remboursement.');
      }
      if (recordBill) {
        if (!billsLoaded) throw new Error('Pata charge encore tes factures. Réessaie dans un instant.');
        if (!selectedSmsBill && !createNewBill) {
          throw new Error(selectedBillId
            ? 'Cette facture n’est plus disponible ou a déjà été réglée. Actualise la liste avant de confirmer.'
            : 'Choisis la facture impayée à laquelle rattacher ce paiement.');
        }
        if (createNewBill) {
          if (!billName) throw new Error('Indique le nom de la nouvelle facture.');
          if (billFrequency !== 'once' && !String(choice.billNextDueDate || '').trim()) {
            throw new Error('Indique la prochaine échéance pour recevoir un rappel.');
          }
        }
      }
      if (scope !== 'business' && !isIncome && !isCashWithdrawal && !isDebtRepayment && !['consumption', 'project', 'savings', 'investment'].includes(choice.expenseType || '')) {
        throw new Error('Choisis la nature réelle de cette sortie avant de confirmer.');
      }
      if (scope !== 'business' && !isIncome && !isCashWithdrawal && !isDebtRepayment && choice.expenseType === 'project' && !choice.projectId) {
        throw new Error('Choisis le projet concerné avant de confirmer.');
      }
      const selectedCategories = scope === 'business'
        ? (isIncome ? BUSINESS_INCOME_CATEGORIES : BUSINESS_EXPENSE_CATEGORIES)
        : (isIncome ? allIncomeCategories : allExpenseCategories);
      const selectedCategory = selectedCategories.find((category) => category.id === selectedCategoryId);
      const token = await user.getIdToken();
      const response = await fetch('/api/sms-import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
        body: JSON.stringify({
          action: 'confirm', id: item.id,
          operationType: isIncome ? 'income' : 'expense',
          eventType: item.eventType,
          categoryId: isCashWithdrawal ? 'other' : selectedCategoryId,
          categoryLabel: selectedCategory?.name || selectedCategory?.label || selectedCategoryId,
          scope,
          businessId: scope === 'business' ? businessId : '',
          businessAccountId: scope === 'business' ? businessAccountId : '',
          businessDestinationAccountId: scope === 'business' && isCashWithdrawal ? businessDestinationAccountId : '',
          supplierId: scope === 'business' ? supplierId : '',
          personId: scope === 'business' ? personId : '',
          partnerId: scope === 'business' ? partnerId : '',
          clientId: scope === 'business' ? clientId : '',
          investmentName: scope === 'business' ? investmentName : '',
          obligationId: scope === 'business' ? obligationId : '',
          businessInvoiceId: scope === 'business' ? businessInvoiceId : '',
          expenseType: isCashWithdrawal || isDebtRepayment || recordBill ? 'consumption' : choice.expenseType || '',
          projectId: isDebtRepayment || recordBill ? '' : choice.projectId || '',
          incomeSourceId,
          confirmWithdrawal: choice.confirmWithdrawal === true,
          withdrawalSourceIncomeId: isCashWithdrawal ? withdrawalSourceIncomeId : 'external',
          confirmBudgetOverrun: warnings[item.id] === true,
          repaymentDebtId,
          recordBill,
          billId: selectedSmsBill?.id || (createNewBill ? 'new' : ''),
          billDueDate: selectedSmsBill?.nextDueDate || '',
          billName,
          billType,
          billFrequency,
          billNextDueDate: choice.billNextDueDate || '',
          billExpenseCategoryId: selectedSmsBill?.expenseCategoryId || billExpenseCategoryId,
        }),
      });
      const result = await response.json().catch(() => ({}));
      if (result.confirmationRequired) {
        setWarnings((current) => ({ ...current, [item.id]: true }));
        setNotice(result.message || 'Cette dépense dépasse un budget. Confirme une seconde fois pour continuer.');
        return;
      }
      if (!response.ok || !result.success) throw new Error(result.error || 'Impossible de confirmer cette opération.');
      setPending((current) => current.filter((row) => row.id !== item.id));
      if (Capacitor.isNativePlatform()) {
        await PataSms.clearLocalHints({ transactionHash: item.id }).catch(() => {});
      }
      setWarnings((current) => { const next = { ...current }; delete next[item.id]; return next; });
      if (result.budgetRecommendation) setBudgetPrompt(result.budgetRecommendation);
      setNotice(result.business === true
        ? 'Opération enregistrée dans ' + (businesses.find((business) => business.id === result.businessId)?.name || 'l’entreprise sélectionnée') + '.'
        : result.alreadyPaid
        ? 'Cette facture était déjà marquée comme payée. Pata n’a ajouté aucune deuxième dépense.'
        : result.budgetRecommendation
          ? (result.budgetRecommendation.isSalary
            ? 'Revenu Mobile Money enregistré. Pata te recommande fortement de créer des budgets pour organiser ce salaire.'
            : 'Revenu Mobile Money enregistré. Pense à le répartir en budgets pour protéger tes priorités.')
          : result.billId
            ? 'Paiement enregistré dans l’historique de la facture et dans tes dépenses. La prochaine échéance a été mise à jour.'
            : 'Opération enregistrée dans Pata.');
    } catch (error) {
      setNotice(error.message || 'Confirmation impossible.');
    } finally {
      setWorkingId('');
    }
  };

  const refuse = async (item) => {
    setWorkingId(item.id);
    try {
      const token = await user.getIdToken();
      const response = await fetch('/api/sms-import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
        body: JSON.stringify({ action: 'refuse', id: item.id }),
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok || !result.success) throw new Error(result.error || 'Impossible de refuser cet import.');
      setPending((current) => current.filter((row) => row.id !== item.id));
      if (Capacitor.isNativePlatform()) {
        await PataSms.clearLocalHints({ transactionHash: item.id }).catch(() => {});
      }
    } catch (error) {
      setNotice(error.message || 'Refus impossible.');
    } finally {
      setWorkingId('');
    }
  };

  const money = useMemo(() => new Intl.NumberFormat('fr-FR'), []);
  if (!user) return null;

  return (
    <>
      <Modal open={pasteOpen} onClose={() => { setPasteOpen(false); setPastePreview(null); setPasteError(''); }} title="Coller un SMS Mobile Money" className="max-w-lg">
        <div className="space-y-3">
          <div className="flex items-start gap-2 rounded-xl bg-slate-50 p-3">
            <ClipboardPaste size={16} className="mt-0.5 shrink-0 text-emerald-800"/>
            <p className="text-xs leading-5 text-slate-600">Copie le texte du SMS dans ton application Messages, reviens ici, puis colle-le dans ce champ. Le texte reste sur cet appareil : seules les informations reconnues sont préparées pour la confirmation.</p>
          </div>
          <label className="block text-xs font-semibold text-slate-700">Opérateur
            <select value={pasteProvider} onChange={(event) => { setPasteProvider(event.target.value); setPastePreview(null); setPasteError(''); }} className="mt-1.5 h-11 w-full rounded-xl border border-slate-200 bg-white px-3 text-sm font-normal">
              <option value="auto">Détection automatique</option>
              <option value="mtn_momo">MTN MoMo</option>
              <option value="orange_money">Orange Money</option>
            </select>
          </label>
          <label className="block text-xs font-semibold text-slate-700">Texte du SMS
            <textarea rows={6} maxLength={5000} value={pasteText}
              onChange={(event) => { setPasteText(event.target.value); setPastePreview(null); setPasteError(''); }}
              placeholder="Colle ici le message complet reçu de MTN MoMo ou Orange Money…"
              className="mt-1.5 w-full resize-y rounded-xl border border-slate-200 bg-white px-3 py-3 text-sm leading-6 text-slate-800 outline-none focus:border-emerald-700"/>
          </label>
          {pastePreview && <section className="rounded-2xl border border-emerald-200 bg-emerald-50 p-3">
            <p className="text-[10px] font-bold uppercase tracking-wide text-emerald-800">Transaction reconnue</p>
            <p className="mt-1 text-sm font-semibold text-slate-900">{pastePreview.provider === 'mtn_momo' ? 'MTN MoMo' : 'Orange Money'} · {pastePreview.eventType === 'receive' ? 'Réception' : pastePreview.eventType === 'send' ? 'Transfert envoyé' : pastePreview.eventType === 'payment' ? 'Paiement' : 'Retrait'}</p>
            <p className="mt-1 text-2xl font-extrabold tabular-nums text-slate-900">{Number(pastePreview.amount).toLocaleString('fr-FR')} FCFA</p>
            {pastePreview.feeAmount != null && <p className="mt-1 text-xs font-semibold text-slate-700">Frais opérateur : {Number(pastePreview.feeAmount).toLocaleString('fr-FR', { maximumFractionDigits: 2 })} FCFA</p>}
            <p className="mt-1 text-xs text-slate-600">{pastePreview.date} à {pastePreview.time}{pastePreview.counterparty ? ' · ' + pastePreview.counterparty : ''}</p>
            {pastePreview.eventType === 'withdrawal' && <p className="mt-2 text-[11px] leading-5 text-amber-900">Un retrait sera traité comme un transfert vers les espèces, pas comme une dépense ordinaire.</p>}
          </section>}
          {pasteError && <p role="alert" className="rounded-xl bg-amber-50 p-3 text-xs leading-5 text-amber-900">{pasteError}</p>}
          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <button type="button" onClick={() => setPasteOpen(false)} disabled={pasteWorking} className="min-h-11 rounded-xl border border-slate-200 px-4 text-xs font-semibold text-slate-700 disabled:opacity-50">Annuler</button>
            {pastePreview
              ? <button type="button" onClick={submitPastedSms} disabled={pasteWorking} className="min-h-11 rounded-xl bg-[#075b43] px-4 text-xs font-bold text-white disabled:opacity-50">{pasteWorking ? 'Préparation…' : 'Continuer vers la confirmation'}</button>
              : <button type="button" onClick={analyzePastedSms} className="min-h-11 rounded-xl bg-[#075b43] px-4 text-xs font-bold text-white">Analyser le SMS</button>}
          </div>
        </div>
      </Modal>

      <Modal open={pending.length > 0 && modalOpen} onClose={() => setModalOpen(false)} title="Opération Mobile Money détectée" className="max-w-xl">
        <div className="space-y-4">
          <p className="text-xs leading-5 text-slate-600">Vérifie chaque opération détectée avant son enregistrement. Le SMS original reste sur le téléphone.</p>
          {pending.map((item) => {
            const incoming = item.direction === 'income';
            const choice = getSmsChoiceForItem(item, choices[item.id]);
            const { billName, billType, billFrequency, billExpenseCategoryId } = resolveSmsBillChoice(item, choice);
            const selectedSmsBill = choice.recordBill ? getSelectedBillForSms(item, choice.billId, availableBills) : null;
            const label = item.provider === 'mtn_momo' ? 'MTN MoMo' : 'Orange Money';
            const baseCategories = choice.scope === 'business'
              ? (incoming ? BUSINESS_INCOME_CATEGORIES : BUSINESS_EXPENSE_CATEGORIES)
              : incoming
                ? allIncomeCategories.filter((category) => !['debt_borrowed', 'debt_repayment_received'].includes(category.id))
                : allExpenseCategories.filter((category) => !['loan_given', 'debt_repayment'].includes(category.id));
            const selectedExpenseType = choice.expenseType || '';
            const debtCandidates = matchingDebtsForSms(item, debts);
            const repaymentOptions = availableRepaymentDebtsForSms(item, debts);
            const suggestedDebtId = Object.prototype.hasOwnProperty.call(choice, 'repaymentDebtId') ? choice.repaymentDebtId : (debtCandidates.length === 1 ? debtCandidates[0].id : '');
            const repaymentCategoryId = incoming ? 'debt_repayment_received' : 'debt_repayment';
            const withdrawalSuggestion = item.eventType === 'withdrawal' ? getWithdrawalFundingSuggestion(incomes, expenses, item.provider, item.amount) : null;
            const selectedWithdrawalSource = choice.withdrawalSourceIncomeId || withdrawalSuggestion?.defaultSourceId || 'external';
            const categories = choice.scope === 'business' ? baseCategories : repaymentOptions.length > 0
              ? [...baseCategories, { id: repaymentCategoryId, label: incoming ? 'Remboursement reçu' : 'Remboursement de dette' }]
              : baseCategories;
            const selectedCategoryId = choice.categoryId || (suggestedDebtId && choice.scope !== 'business' ? repaymentCategoryId : incoming ? (choice.scope === 'business' ? 'other_income' : 'other_income') : choice.scope === 'business' ? 'other' : item.suggestedCategoryId || 'other');
            const businessScopeAllowed = item.billPayment !== true && !choice.recordBill;
            const selectedBusinessAccounts = businessAccounts[choice.businessId] || [];
            const selectedBusinessResources = businessResources[choice.businessId] || {};
            const selectedSuppliers = (selectedBusinessResources.suppliers || []).filter((row) => row.active !== false);
            const selectedPartners = (selectedBusinessResources.partners || []).filter((row) => row.active !== false);
            const selectedPeople = (selectedBusinessResources.people || []).filter((row) => row.active !== false);
            const selectedClients = (selectedBusinessResources.clients || []).filter((row) => row.active !== false);
            const openBusinessInvoices = (selectedBusinessResources.invoices || []).filter((row) =>
              ['unpaid', 'partial'].includes(String(row.status || '').toLowerCase())
                && Number(row.remaining ?? (Number(row.totalAmount || 0) - Number(row.amountPaid || 0))) > 0);
            const isSupplierCategory = choice.scope === 'business' && !incoming
              && ['purchases', 'supplier_payment', 'stock_replenishment', 'raw_materials', 'subcontracting', 'professional_services', 'rent', 'utilities', 'transport', 'marketing', 'maintenance', 'office_supplies', 'insurance', 'travel', 'software', 'training', 'legal_accounting', 'equipment'].includes(selectedCategoryId);
            const isSupplierRequiredCategory = choice.scope === 'business' && !incoming
              && ['purchases', 'supplier_payment', 'stock_replenishment', 'raw_materials'].includes(selectedCategoryId);
            const isPayrollCategory = choice.scope === 'business' && !incoming && selectedCategoryId === 'salaries';
            const isPartnerCategory = choice.scope === 'business'
              && ((!incoming && selectedCategoryId === 'commissions') || (incoming && selectedCategoryId === 'capital_contribution'));
            const isClientCategory = choice.scope === 'business' && incoming
              && ['sales', 'services', 'subscriptions'].includes(selectedCategoryId);
            const matchedBusinessObligations = (selectedBusinessResources.obligations || []).filter((row) => {
              const remaining = Math.max(0, Number(row.remaining ?? (Number(row.amount || 0) - Number(row.amountPaid || 0))) || 0);
              if (remaining <= 0 || ['completed', 'cancelled'].includes(String(row.status || '').toLowerCase())) return false;
              if (isSupplierCategory) return Boolean(choice.supplierId) && row.supplierId === choice.supplierId;
              if (isPayrollCategory) return Boolean(choice.personId) && row.personId === choice.personId
                && ['salary', 'commission'].includes(String(row.type || ''));
              return false;
            });
            const selectedDebtRepayment = !incoming && selectedCategoryId === 'debt_repayment';
            const incomeSourceOptions = incomes
              .filter((income) => income.neutralFlow !== true && income.cashPocket !== true
                && income.balanceAvailable !== false && Number(income.remaining) > 0)
              .sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')));
            return (
              <section key={item.id} className="rounded-2xl border border-slate-200 bg-white p-3.5">
                <div className="flex items-start gap-3">
                  <span className={'flex h-10 w-10 shrink-0 items-center justify-center rounded-xl ' + (incoming ? 'bg-emerald-50 text-emerald-700' : 'bg-rose-50 text-rose-700')}>
                    {incoming ? <ArrowDownLeft size={19}/> : <ArrowUpRight size={19}/>}
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">{label} · {item.eventType === 'withdrawal' ? 'Retrait' : incoming ? 'Réception' : item.eventType === 'payment' ? 'Paiement' : 'Envoi'}{item.source === 'paste' ? ' · Collé manuellement' : ''}</p>
                    <p className="mt-1 text-xl font-bold tracking-tight text-slate-900">{money.format(item.amount)} FCFA</p>
                    <p className="mt-1 text-[10px] text-slate-500">{item.date} à {item.time}</p>
                    {item.counterparty && <p className="mt-1 text-xs font-medium text-slate-700">Contrepartie : {item.counterparty}</p>}
                    {item.feeAmount != null && <p className="mt-1 text-[10px] font-semibold text-slate-600">Frais opérateur : {Number(item.feeAmount).toLocaleString('fr-FR', { maximumFractionDigits: 2 })} FCFA</p>}
                    {item.newBalance != null && <p className="mt-1 text-[10px] font-semibold text-slate-600">Nouveau solde après opération : {Number(item.newBalance).toLocaleString('fr-FR', { maximumFractionDigits: 2 })} FCFA</p>}
                  </div>
                </div>
                {businessScopeAllowed && <section className="mt-3 space-y-2 rounded-xl border border-slate-200 p-3">
                  <p className="text-xs font-semibold text-slate-800">Enregistrer cette opération dans</p>
                  <div className="grid grid-cols-2 gap-2">
                    <button type="button" aria-pressed={choice.scope !== 'business'} disabled={Boolean(item.scope)} onClick={() => updateChoice(item.id, { scope: 'personal', businessId: '', businessAccountId: '', businessDestinationAccountId: '', supplierId: '', personId: '', partnerId: '', clientId: '', investmentName: '', obligationId: '', businessInvoiceId: '', categoryId: incoming ? 'other_income' : item.suggestedCategoryId || 'other' })} className={'min-h-10 rounded-lg border px-2 text-xs font-semibold ' + (choice.scope !== 'business' ? 'border-emerald-700 bg-emerald-50 text-emerald-900' : 'border-slate-200 text-slate-600')}>Compte personnel</button>
                    <button type="button" aria-pressed={choice.scope === 'business'} disabled={Boolean(item.scope)} onClick={() => { const fallbackCategory = incoming ? 'other_income' : 'other'; updateChoice(item.id, { scope: 'business', repaymentDebtId: '', supplierId: '', personId: '', partnerId: '', clientId: '', investmentName: '', obligationId: '', businessInvoiceId: '', businessDestinationAccountId: '', categoryId: fallbackCategory }); void loadBusinesses(); if (choice.businessId) { void loadBusinessAccounts(choice.businessId); void loadBusinessResources(choice.businessId); } }} className={'min-h-10 rounded-lg border px-2 text-xs font-semibold ' + (choice.scope === 'business' ? 'border-emerald-700 bg-emerald-50 text-emerald-900' : 'border-slate-200 text-slate-600')}>Entreprise</button>
                  </div>
                  {choice.scope === 'business' && <>
                    <p className="text-[10px] leading-4 text-slate-500">Cette opération sera enregistrée dans la trésorerie de l’entreprise, sans modifier ton compte personnel.</p>
                    <label className="block text-xs font-semibold text-slate-700">Entreprise
                      <select value={choice.businessId || ''} disabled={item.scope === 'business' || businessesLoading || !businesses.length} onChange={(event) => { const id = event.target.value; updateChoice(item.id, { businessId: id, businessAccountId: '', businessDestinationAccountId: '', supplierId: '', personId: '', partnerId: '', clientId: '', investmentName: '', obligationId: '', businessInvoiceId: '', repaymentDebtId: '' }); if (id) { void loadBusinessAccounts(id); void loadBusinessResources(id); } }} className="mt-1.5 h-11 w-full rounded-xl border border-slate-200 bg-white px-3 text-sm font-normal">
                        <option value="">{businessesLoading ? 'Chargement des entreprises…' : 'Choisir une entreprise'}</option>
                        {businesses.map((business) => <option key={business.id} value={business.id}>{business.name}</option>)}
                      </select>
                    </label>
                    {choice.businessId && <label className="block text-xs font-semibold text-slate-700">{item.eventType === 'withdrawal' ? 'Compte Mobile Money débité' : 'Caisse ou compte de l’entreprise'}
                      <select value={choice.businessAccountId || ''} disabled={Boolean(businessAccountsLoading[choice.businessId]) || !selectedBusinessAccounts.length} onChange={(event) => updateChoice(item.id, { businessAccountId: event.target.value })} className="mt-1.5 h-11 w-full rounded-xl border border-slate-200 bg-white px-3 text-sm font-normal">
                        <option value="">{businessAccountsLoading[choice.businessId] ? 'Chargement des caisses…' : 'Choisir une caisse ou un compte'}</option>
                        {selectedBusinessAccounts.map((account) => <option key={account.id} value={account.id}>{account.name}{Number.isFinite(Number(account.balance)) ? ' · ' + money.format(Number(account.balance)) + ' FCFA' : ''}</option>)}
                      </select>
                    </label>}
                    {choice.scope === 'business' && item.eventType === 'withdrawal' && <label className="block text-xs font-semibold text-slate-700">Compte qui reçoit les fonds
                      <select value={choice.businessDestinationAccountId || ''} disabled={Boolean(businessAccountsLoading[choice.businessId]) || !selectedBusinessAccounts.some((account) => account.id !== choice.businessAccountId)} onChange={(event) => updateChoice(item.id, { businessDestinationAccountId: event.target.value })} className="mt-1.5 h-11 w-full rounded-xl border border-slate-200 bg-white px-3 text-sm font-normal">
                        <option value="">Choisir un autre compte ou une caisse</option>
                        {selectedBusinessAccounts.filter((account) => account.id !== choice.businessAccountId).map((account) => <option key={account.id} value={account.id}>{account.name}{Number.isFinite(Number(account.balance)) ? ' · ' + money.format(Number(account.balance)) + ' FCFA' : ''}</option>)}
                      </select>
                      <span className="mt-1 block text-[10px] font-normal text-slate-500">Ce retrait sera un transfert interne : il ne modifiera ni les revenus, ni les dépenses, ni le total de trésorerie de l’entreprise.</span>
                    </label>}
                    {choice.businessId && businessResourcesLoading[choice.businessId] && <p className="text-[10px] text-slate-500">Chargement des clients, fournisseurs, partenaires, membres et pièces financières…</p>}
                    {businessOptionsError && <p role="alert" className="rounded-lg bg-amber-50 p-2 text-[10px] text-amber-800">{businessOptionsError}</p>}
                    {!businessesLoading && businessesLoaded && !businesses.length && <button type="button" onClick={() => { setBusinessesLoaded(false); void loadBusinesses(); }} className="text-[10px] font-semibold text-emerald-700 underline">Réessayer</button>}
                  </>}
                </section>}
                {item.eventType === 'withdrawal' && <p className="mt-3 rounded-xl border border-amber-200 bg-amber-50 p-3 text-[10px] leading-4 text-amber-900">{choice.scope === 'business' ? 'En entreprise, ce retrait sera un transfert entre le compte Mobile Money débité et le compte professionnel choisi, sans créer une dépense.' : 'Un retrait Mobile Money est un transfert vers les espèces, pas une dépense. Il reste suivi dans tes finances personnelles.'}</p>}
                {item.direction === 'withdrawal' && <div className="mt-3 space-y-3 rounded-xl border border-amber-200 bg-amber-50 p-3">
                  <label className="flex items-start gap-2 text-xs leading-5 text-amber-950">
                    <input type="checkbox" checked={choice.confirmWithdrawal === true} onChange={(event) => updateChoice(item.id, { confirmWithdrawal: event.target.checked })} className="mt-0.5"/>
                    {choice.scope === 'business' ? 'Je confirme le transfert de ce retrait entre les comptes de mon entreprise.' : 'Je confirme ce retrait et veux transférer cet argent de mon solde Mobile Money vers mes espèces.'}
                  </label>
                  {choice.scope !== 'business' && <>
                    <label className="block text-xs font-semibold text-slate-800">
                      D’où provient l’argent retiré ?
                      <select value={selectedWithdrawalSource} onChange={(event) => updateChoice(item.id, { withdrawalSourceIncomeId: event.target.value })} className="mt-1.5 h-11 w-full rounded-xl border border-slate-200 bg-white px-3 text-sm font-normal text-slate-800">
                        {withdrawalSuggestion?.totalAvailable >= Number(item.amount) && withdrawalSuggestion.candidates.length > 1 && <option value="all">Combiner mes entrées {item.provider === 'mtn_momo' ? 'MTN MoMo' : 'Orange Money'} suivies ({money.format(withdrawalSuggestion.totalAvailable)} FCFA disponibles)</option>}
                        {(withdrawalSuggestion?.candidates || []).map((source) => <option key={source.id} value={source.id}>{source.source || 'Revenu Mobile Money'} · {source.date || 'Date inconnue'} · {money.format(source.remaining)} FCFA disponibles</option>)}
                        <option value="external">Solde {item.provider === 'mtn_momo' ? 'MTN MoMo' : 'Orange Money'} non suivi dans Pata</option>
                      </select>
                    </label>
                    {withdrawalSuggestion?.candidates.length > 0
                      ? <p className="text-[10px] leading-4 text-emerald-800">Pata propose les entrées du même opérateur. Vérifie la source avant de confirmer. Total disponible suivi : {money.format(withdrawalSuggestion.totalAvailable)} FCFA.</p>
                      : <p className="text-[10px] leading-4 text-slate-600">Aucun revenu correspondant n’est disponible dans Pata. Le retrait sera suivi depuis un solde externe, sans inventer un revenu.</p>}
                  </>}
                </div>}
                {!incoming && item.eventType !== 'withdrawal' && <div className="mt-3 rounded-xl border border-slate-200 bg-slate-50 p-3">
                  <p className="mb-2 text-xs font-semibold text-slate-800">Comment classer cette sortie ?</p>
                  <div className="grid grid-cols-2 gap-2">
                    <button type="button" disabled={item.billPayment === true && Boolean(item.billId)} onClick={() => updateChoice(item.id, {
                      recordBill: false,
                      categoryId: item.suggestedCategoryId || 'other',
                      repaymentDebtId: '',
                      billId: '',
                    })} className={'min-h-10 rounded-lg border px-2 text-xs font-semibold disabled:cursor-not-allowed disabled:opacity-50 ' + (!choice.recordBill ? 'border-emerald-700 bg-white text-emerald-900' : 'border-slate-200 bg-white text-slate-600')}>Dépense</button>
                    <button type="button" onClick={() => {
                      const defaults = resolveSmsBillChoice(item, choice);
                      updateChoice(item.id, {
                        recordBill: true,
                        scope: 'personal',
                        businessId: '',
                        businessAccountId: '',
                        billName: defaults.billName,
                        billType: defaults.billType,
                        billFrequency: defaults.billFrequency,
                        billExpenseCategoryId: defaults.billExpenseCategoryId,
                        categoryId: defaults.billExpenseCategoryId,
                        billId: billsLoaded && availableBills.length === 0 ? 'new' : '',
                        expenseType: 'consumption',
                        projectId: '',
                        repaymentDebtId: '',
                      });
                    }} className={'min-h-10 inline-flex items-center justify-center gap-1.5 rounded-lg border px-2 text-xs font-semibold ' + (choice.recordBill ? 'border-emerald-700 bg-white text-emerald-900' : 'border-slate-200 bg-white text-slate-600')}><FileText size={14}/> Paiement de facture</button>
                  </div>
                </div>}
                {choice.recordBill && !incoming && item.eventType !== 'withdrawal' && <>
                  <label className="mt-3 block text-xs font-semibold text-slate-700">
                    Facture impayée à associer à ce paiement
                    <select
                      value={choice.billId || ''}
                      disabled={item.billPayment === true && Boolean(item.billId)}
                      onChange={(event) => {
                        const nextBillId = event.target.value;
                        const selected = availableBills.find((bill) => bill.id === nextBillId);
                        if (nextBillId === 'new') {
                          const defaults = resolveSmsBillChoice(item, choice);
                          updateChoice(item.id, {
                            billId: 'new',
                            billName: defaults.billName,
                            billType: defaults.billType,
                            billFrequency: defaults.billFrequency,
                            billExpenseCategoryId: defaults.billExpenseCategoryId,
                            categoryId: defaults.billExpenseCategoryId,
                          });
                        } else {
                          updateChoice(item.id, {
                            billId: nextBillId,
                            ...(selected ? {
                              billExpenseCategoryId: selected.expenseCategoryId || 'other',
                              categoryId: selected.expenseCategoryId || 'other',
                            } : {}),
                          });
                        }
                      }}
                      className="mt-1.5 h-11 w-full rounded-xl border border-slate-200 bg-white px-3 text-sm font-normal text-slate-800"
                    >
                      <option value="">{billsLoaded ? 'Choisir une facture impayée…' : 'Chargement des factures…'}</option>
                      {item.billPayment === true && item.billId && !availableBills.some((bill) => bill.id === item.billId) && <option value={item.billId}>{(item.billName || 'Facture associée') + ' · échéance ' + item.billDueDate + ' · confirmation à reprendre'}</option>}
                      {availableBills.map((bill) => (
                        <option key={bill.id} value={bill.id}>
                          {(bill.name || 'Facture sans nom') + ' · ' + (bill.providerName || bill.billType || 'Facture') + ' · ' + (bill.isVariable ? 'Montant variable' : money.format(Number(bill.amount) || 0) + ' FCFA') + ' · échéance ' + bill.nextDueDate}
                        </option>
                      ))}
                      {!(item.billPayment === true && item.billId) && <option value="new">La facture n’est pas encore enregistrée — créer son suivi</option>}
                    </select>
                  </label>
                  {selectedSmsBill ? (
                    <div className="mt-2 rounded-xl border border-emerald-200 bg-emerald-50 p-3">
                      <p className="text-xs font-bold text-emerald-900">Facture sélectionnée : {selectedSmsBill.name}</p>
                      <p className="mt-1 text-[10px] leading-4 text-emerald-800">
                        Prochaine échéance : {selectedSmsBill.nextDueDate}
                        {' · '}
                        Montant prévu : {selectedSmsBill.isVariable ? 'variable' : money.format(Number(selectedSmsBill.amount) || 0) + ' FCFA'}
                      </p>
                      <p className="mt-2 text-[10px] leading-4 text-emerald-900">
                        Le paiement réel de {money.format(item.amount)} FCFA sera ajouté à l’historique de cette facture. Pata mettra à jour son échéance sans créer une seconde dépense.
                      </p>
                    </div>
                  ) : choice.billId === 'new' ? (
                    <>
                      <label className="mt-3 block text-xs font-semibold text-slate-700">Nom de la nouvelle facture
                        <input maxLength={100} value={billName} onChange={(event) => updateChoice(item.id, { billName: event.target.value })} placeholder="Ex. Facture ENEO" className="mt-1.5 h-11 w-full rounded-xl border border-slate-200 bg-white px-3 text-sm font-normal text-slate-800"/>
                      </label>
                      <div className="grid grid-cols-2 gap-2">
                        <label className="mt-2 block text-xs font-semibold text-slate-700">Type de facture
                          <select value={billType} onChange={(event) => {
                            const nextType = event.target.value;
                            const nextCategory = smsBillCategory(nextType);
                            updateChoice(item.id, { billType: nextType, billExpenseCategoryId: nextCategory, categoryId: nextCategory });
                          }} className="mt-1.5 h-11 w-full rounded-xl border border-slate-200 bg-white px-2 text-xs font-normal text-slate-800">
                            <option value="electricity">Électricité</option><option value="water">Eau</option><option value="rent">Loyer</option><option value="television">Télévision</option><option value="internet">Internet</option><option value="telephone">Téléphone</option><option value="taxes">Impôts et taxes</option><option value="insurance">Assurance</option><option value="school">Scolarité</option><option value="subscription">Abonnement</option><option value="other">Autre facture</option>
                          </select>
                        </label>
                        <label className="mt-2 block text-xs font-semibold text-slate-700">Catégorie de dépense
                          <select value={billExpenseCategoryId} onChange={(event) => updateChoice(item.id, { billExpenseCategoryId: event.target.value, categoryId: event.target.value })} className="mt-1.5 h-11 w-full rounded-xl border border-slate-200 bg-white px-2 text-xs font-normal text-slate-800">
                            {baseCategories.filter((category) => ['food', 'transport', 'housing', 'internet', 'health', 'leisure', 'gift_donation', 'contribution', 'other'].includes(category.id)).map((category) => <option key={category.id} value={category.id}>{category.label}</option>)}
                          </select>
                        </label>
                      </div>
                      <div className="grid grid-cols-2 gap-2">
                        <label className="mt-2 block text-xs font-semibold text-slate-700">Fréquence
                          <select value={billFrequency} onChange={(event) => updateChoice(item.id, { billFrequency: event.target.value, ...(event.target.value === 'once' ? { billNextDueDate: '' } : {}) })} className="mt-1.5 h-11 w-full rounded-xl border border-slate-200 bg-white px-2 text-xs font-normal text-slate-800">
                            <option value="monthly">Chaque mois</option><option value="weekly">Chaque semaine</option><option value="quarterly">Tous les 3 mois</option><option value="yearly">Chaque année</option><option value="once">Une seule fois</option>
                          </select>
                        </label>
                        {billFrequency !== 'once' && <label className="mt-2 block text-xs font-semibold text-slate-700">Prochaine échéance
                          <input type="date" value={choice.billNextDueDate || ''} onChange={(event) => updateChoice(item.id, { billNextDueDate: event.target.value })} className="mt-1.5 h-11 w-full rounded-xl border border-slate-200 bg-white px-2 text-xs font-normal text-slate-800"/>
                        </label>}
                      </div>
                      <p className="mt-2 rounded-lg bg-emerald-50 p-2 text-[10px] leading-4 text-emerald-900">Pata enregistrera cette facture comme nouvelle facture déjà payée et conservera le paiement dans son historique.</p>
                    </>
                  ) : (
                    <p className="mt-2 rounded-lg bg-amber-50 p-2 text-[10px] leading-4 text-amber-900">
                      {billsLoaded
                        ? 'Sélectionne une facture impayée dans la liste, ou choisis de créer son suivi si elle n’est pas encore enregistrée.'
                        : 'Pata charge les factures de ton compte…'}
                    </p>
                  )}
                </>}
                {repaymentOptions.length > 0 && choice.scope !== 'business' && !choice.recordBill && <label className="mt-3 block rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-xs font-semibold text-emerald-900">
                  {incoming ? 'Ce revenu correspond-il au remboursement d’une somme que tu avais prêtée ?' : 'Cette opération rembourse-t-elle une dette que tu as enregistrée ?'}
                  <select value={suggestedDebtId} onChange={(event) => updateChoice(item.id, { repaymentDebtId: event.target.value, categoryId: event.target.value ? repaymentCategoryId : (incoming ? 'other_income' : item.suggestedCategoryId || 'other') })} className="mt-2 h-10 w-full rounded-lg border border-emerald-200 bg-white px-3 text-sm font-normal text-slate-800">
                    <option value="">Non, ce n’est pas un remboursement</option>
                    {repaymentOptions.map((debt) => <option key={debt.id} value={debt.id}>{debt.person || debt.bankName || 'Créancier'} · {money.format(Number(debt.remaining) || 0)} FCFA restant{debtCandidates.some((match) => match.id === debt.id) ? ' · nom correspondant' : ''}</option>)}
                  </select>
                  <span className="mt-1.5 block text-[10px] font-normal leading-4 text-emerald-800">
                    {debtCandidates.length > 0 ? 'Pata a repéré une correspondance possible. Vérifie le nom et le montant avant de confirmer.' : 'Tu peux choisir une dette active même si le nom du bénéficiaire n’est pas présent dans le message.'}
                  </span>
                </label>}
                {!incoming && item.eventType !== 'withdrawal' && choice.scope !== 'business' && !selectedDebtRepayment && !choice.recordBill && <label className="mt-3 block text-xs font-semibold text-slate-700">
                  Nature de la sortie
                  <select value={selectedExpenseType} onChange={(event) => updateChoice(item.id, { expenseType: event.target.value, projectId: '' })} className="mt-1.5 h-11 w-full rounded-xl border border-slate-200 bg-white px-3 text-sm font-normal text-slate-800">
                    <option value="">Choisir la nature réelle…</option>
                    <option value="consumption">Dépense courante (consommation)</option>
                    <option value="project">Dépense liée à un projet</option>
                    <option value="savings">Versement d’épargne</option>
                    <option value="investment">Investissement</option>
                  </select>
                </label>}
                {!incoming && choice.scope !== 'business' && !choice.recordBill && !selectedDebtRepayment && selectedExpenseType === 'project' && <label className="mt-3 block text-xs font-semibold text-slate-700">
                  Projet concerné
                  <select value={choice.projectId || ''} onChange={(event) => updateChoice(item.id, { projectId: event.target.value })} className="mt-1.5 h-11 w-full rounded-xl border border-slate-200 bg-white px-3 text-sm font-normal text-slate-800">
                    <option value="">Choisir un projet…</option>
                    {projects.filter((project) => project.status === 'active').map((project) => <option key={project.id} value={project.id}>{project.name}</option>)}
                  </select>
                  {!projects.some((project) => project.status === 'active') && <span className="mt-1 block font-normal text-amber-700">Aucun projet actif. Crée d’abord un projet dans la rubrique Projets ou choisis une autre nature.</span>}
                </label>}
                {item.eventType !== 'withdrawal' && !choice.recordBill && <label className="mt-3 block text-xs font-semibold text-slate-700">
                  Catégorie
                  <select value={selectedCategoryId} onChange={(event) => updateChoice(item.id, {
                    categoryId: event.target.value, supplierId: '', personId: '', partnerId: '', clientId: '', investmentName: '', obligationId: '', businessInvoiceId: '',
                    ...(event.target.value === 'debt_repayment' ? { expenseType: 'consumption', projectId: '' } : {}),
                    ...(event.target.value !== 'debt_repayment' ? { repaymentDebtId: '' } : {}),
                  })} className="mt-1.5 h-11 w-full rounded-xl border border-slate-200 bg-white px-3 text-sm font-normal text-slate-800">
                    {categories.map((category) => <option key={category.id} value={category.id}>{category.label}</option>)}
                  </select>
                </label>}
                {isSupplierCategory && <label className="mt-3 block text-xs font-semibold text-slate-700">Fournisseur associé {isSupplierRequiredCategory ? '(obligatoire)' : '(facultatif)'}
                  <select required={isSupplierRequiredCategory} value={choice.supplierId || ''} onChange={(event) => updateChoice(item.id, { supplierId: event.target.value, obligationId: '' })} className="mt-1.5 h-11 w-full rounded-xl border border-slate-200 bg-white px-3 text-sm font-normal">
                    <option value="">Sélectionner un fournisseur</option>
                    {selectedSuppliers.map((row) => <option key={row.id} value={row.id}>{row.name}</option>)}
                  </select>
                  {!businessResourcesLoading[choice.businessId] && !selectedSuppliers.length && <span className="mt-1 block text-[10px] font-normal text-amber-700">Aucun fournisseur enregistré dans cette entreprise.</span>}
                </label>}
                {isPayrollCategory && <label className="mt-3 block text-xs font-semibold text-slate-700">Membre de l’équipe à rémunérer
                  <select required value={choice.personId || ''} onChange={(event) => updateChoice(item.id, { personId: event.target.value, obligationId: '' })} className="mt-1.5 h-11 w-full rounded-xl border border-slate-200 bg-white px-3 text-sm font-normal">
                    <option value="">Sélectionner un membre</option>
                    {selectedPeople.map((row) => <option key={row.id} value={row.id}>{row.name}</option>)}
                  </select>
                  {!businessResourcesLoading[choice.businessId] && !selectedPeople.length && <span className="mt-1 block text-[10px] font-normal text-amber-700">Aucun membre actif enregistré dans cette entreprise.</span>}
                </label>}
                {isPartnerCategory && <label className="mt-3 block text-xs font-semibold text-slate-700">Partenaire concerné
                  <select required value={choice.partnerId || ''} onChange={(event) => updateChoice(item.id, { partnerId: event.target.value })} className="mt-1.5 h-11 w-full rounded-xl border border-slate-200 bg-white px-3 text-sm font-normal">
                    <option value="">Sélectionner un partenaire</option>
                    {selectedPartners.map((row) => <option key={row.id} value={row.id}>{row.name}</option>)}
                  </select>
                  {!businessResourcesLoading[choice.businessId] && !selectedPartners.length && <span className="mt-1 block text-[10px] font-normal text-amber-700">Aucun partenaire enregistré dans cette entreprise.</span>}
                </label>}
                {isClientCategory && !choice.businessInvoiceId && <label className="mt-3 block text-xs font-semibold text-slate-700">Client associé (facultatif)
                  <select value={choice.clientId || ''} onChange={(event) => updateChoice(item.id, { clientId: event.target.value })} className="mt-1.5 h-11 w-full rounded-xl border border-slate-200 bg-white px-3 text-sm font-normal">
                    <option value="">Vente sans fiche client</option>
                    {selectedClients.map((row) => <option key={row.id} value={row.id}>{row.name}</option>)}
                  </select>
                </label>}
                {choice.scope === 'business' && incoming && ['sales', 'services', 'subscriptions'].includes(selectedCategoryId) && <label className="mt-3 block text-xs font-semibold text-slate-700">Facture client réglée (facultatif)
                  <select value={choice.businessInvoiceId || ''} onChange={(event) => updateChoice(item.id, { businessInvoiceId: event.target.value, clientId: '' })} className="mt-1.5 h-11 w-full rounded-xl border border-slate-200 bg-white px-3 text-sm font-normal">
                    <option value="">Nouvel encaissement (pas une facture existante)</option>
                    {openBusinessInvoices.map((row) => <option key={row.id} value={row.id}>{row.title} · reste {Number(row.remaining ?? (Number(row.totalAmount || 0) - Number(row.amountPaid || 0))).toLocaleString('fr-FR')} FCFA</option>)}
                  </select>
                  <span className="mt-1 block text-[10px] font-normal text-slate-500">Relier une facture met à jour son montant restant et le client sans créer une deuxième entrée.</span>
                </label>}
                {choice.scope === 'business' && !incoming && selectedCategoryId === 'equipment' && <label className="mt-3 block text-xs font-semibold text-slate-700">Investissement réalisé dans
                  <input required maxLength={140} value={choice.investmentName || ''} onChange={(event) => updateChoice(item.id, { investmentName: event.target.value })} placeholder="Ex. Matériel informatique pour le bureau" className="mt-1.5 h-11 w-full rounded-xl border border-slate-200 px-3 text-sm"/>
                </label>}
                {matchedBusinessObligations.length > 0 && <label className="mt-3 block text-xs font-semibold text-slate-700">Obligation existante à régler (facultatif)
                  <select value={choice.obligationId || ''} onChange={(event) => updateChoice(item.id, { obligationId: event.target.value })} className="mt-1.5 h-11 w-full rounded-xl border border-slate-200 bg-white px-3 text-sm font-normal">
                    <option value="">Nouvelle opération</option>
                    {matchedBusinessObligations.map((row) => <option key={row.id} value={row.id}>{row.title} · reste {Number(row.remaining ?? (Number(row.amount || 0) - Number(row.amountPaid || 0))).toLocaleString('fr-FR')} FCFA</option>)}
                  </select>
                  <span className="mt-1 block text-[10px] font-normal text-slate-500">Si tu choisis une obligation, Pata enregistre uniquement le paiement et actualise le reste dû, sans ajouter une deuxième dépense.</span>
                </label>}
                {!incoming && item.eventType !== 'withdrawal' && choice.scope !== 'business' && <label className="mt-3 block text-xs font-semibold text-slate-700">
                  Source du montant (facultatif)
                  <select value={choice.incomeSourceId || 'external'} onChange={(event) => updateChoice(item.id, { incomeSourceId: event.target.value })} className="mt-1.5 h-11 w-full rounded-xl border border-slate-200 bg-white px-3 text-sm font-normal text-slate-800">
                    <option value="external">Solde externe / non suivi dans Pata</option>
                    <option value="all">Répartir sur mes revenus disponibles</option>
                    {incomeSourceOptions.map((income) => <option key={income.id} value={income.id}>
                      {(income.source || 'Revenu sans nom') + ' · ' + (income.date || 'Date inconnue') + ' · ' + money.format(Number(income.remaining) || 0) + ' FCFA disponibles'}
                    </option>)}
                  </select>
                  <span className="mt-1.5 block text-[10px] font-normal leading-4 text-slate-500">
                    {choice.incomeSourceId && choice.incomeSourceId !== 'external'
                      ? 'La sortie sera déduite du solde du ou des revenus sélectionnés.'
                      : 'Aucun revenu ne sera lié par défaut. Tu peux choisir une source pour suivre précisément le solde restant.'}
                  </span>
                </label>}
                {item.direction === 'withdrawal' && <p className="mt-3 rounded-xl bg-slate-50 p-3 text-xs leading-5 text-slate-600">Le retrait est un transfert entre deux formes d’argent : il diminue le solde Mobile Money choisi et crée une poche espèces du même montant. Il ne sera pas ajouté aux dépenses de consommation ni aux revenus.</p>}
                {selectedDebtRepayment && <p className="mt-3 rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-xs leading-5 text-emerald-900">Cette opération sera enregistrée comme remboursement de dette et ne sera pas comptée comme une dépense de consommation. Sélectionne la dette à rembourser ci-dessus.</p>}
                {warnings[item.id] && <p className="mt-3 rounded-xl bg-amber-50 p-3 text-xs leading-5 text-amber-900">Le budget sera dépassé. Confirme une seconde fois uniquement si tu souhaites enregistrer cette opération.</p>}
                <div className="mt-3 flex flex-wrap gap-2">
                  <Button size="sm" disabled={workingId === item.id
                    || (item.direction === 'withdrawal' && choice.confirmWithdrawal !== true)
                    || (!incoming && selectedDebtRepayment && !suggestedDebtId)
                    || (!incoming && choice.recordBill && (!billsLoaded || !choice.billId || (choice.billId !== 'new' && !selectedSmsBill) || (choice.billId === 'new' && (!String(choice.billName || billName || '').trim() || (billFrequency !== 'once' && !choice.billNextDueDate)))))
                    || (!incoming && item.eventType !== 'withdrawal' && !selectedDebtRepayment && !choice.recordBill && choice.scope !== 'business' && (!selectedExpenseType || (selectedExpenseType === 'project' && !choice.projectId)))
                    || (choice.scope === 'business' && (!businessesLoaded || businessesLoading || !businesses.some((business) => business.id === choice.businessId) || !(businessAccounts[choice.businessId] || []).some((account) => account.id === choice.businessAccountId)
                      || !Object.prototype.hasOwnProperty.call(businessResources, choice.businessId)
                      || (item.eventType === 'withdrawal' && (!choice.businessDestinationAccountId || choice.businessDestinationAccountId === choice.businessAccountId))
                      || (isSupplierRequiredCategory && !choice.supplierId) || (isPayrollCategory && !choice.personId) || (isPartnerCategory && !choice.partnerId)
                      || (selectedCategoryId === 'equipment' && !String(choice.investmentName || '').trim())
                      || (choice.obligationId && !matchedBusinessObligations.some((row) => row.id === choice.obligationId))
                      || (choice.businessInvoiceId && !openBusinessInvoices.some((row) => row.id === choice.businessInvoiceId))))} onClick={() => confirm(item)}>
                    <Check size={14}/>{workingId === item.id ? 'Enregistrement…' : warnings[item.id] ? 'Confirmer malgré le budget' : item.eventType === 'withdrawal' ? 'Confirmer le transfert vers espèces' : 'Confirmer l’opération'}
                  </Button>
                  <Button size="sm" variant="outline" disabled={workingId === item.id} onClick={() => refuse(item)}><X size={14}/> Refuser</Button>
                </div>
              </section>
            );
          })}
          {notice && <p role="status" className="rounded-xl bg-slate-50 p-3 text-xs leading-5 text-slate-700">{notice}</p>}
          <button type="button" onClick={() => setModalOpen(false)} className="text-xs font-semibold text-slate-500 underline underline-offset-2">Fermer pour le moment</button>
        </div>
      </Modal>
      {pending.length > 0 && !modalOpen && !blockingDialogOpen && <button type="button" onClick={() => setModalOpen(true)} className="pata-sms-import-launcher fixed bottom-[calc(10rem+env(safe-area-inset-bottom))] right-3 z-[46] flex min-h-11 items-center gap-2 rounded-full bg-[#075b43] px-4 py-3 text-xs font-semibold text-white shadow-lg shadow-slate-900/10 transition-transform active:scale-[.98] lg:bottom-6 lg:left-1/2 lg:right-auto lg:-translate-x-1/2">
        <MessageSquareText size={15}/> {pending.length} import{pending.length > 1 ? 's' : ''} à confirmer
      </button>}
      {notice && pending.length === 0 && !blockingDialogOpen && <div role="status" className="fixed bottom-[calc(10rem+env(safe-area-inset-bottom))] left-3 right-3 z-[110] flex items-start gap-2 rounded-xl border border-slate-200 bg-white p-3 text-xs text-slate-700 shadow-lg lg:bottom-24 lg:left-auto lg:max-w-sm">
        <AlertTriangle size={15} className="mt-0.5 shrink-0 text-brand-700"/>
        <div className="min-w-0 flex-1 space-y-2">
          <p>{notice}</p>
          {budgetPrompt && <div className="flex flex-wrap items-center gap-2">
            <button type="button" onClick={() => { const target = budgetPrompt.target; setBudgetPrompt(null); if (target) router.push(target); }} className="rounded-lg bg-[#075b43] px-3 py-2 text-[11px] font-semibold text-white">Créer un budget lié</button>
            <button type="button" onClick={() => setBudgetPrompt(null)} className="px-2 py-2 text-[11px] font-semibold text-slate-500 underline">Plus tard</button>
          </div>}
        </div>
        <button type="button" onClick={() => { setNotice(''); setBudgetPrompt(null); }} aria-label="Fermer"><X size={14}/></button>
      </div>}
    </>
  );
}
