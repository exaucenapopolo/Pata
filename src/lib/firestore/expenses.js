import {
  collection, query, orderBy, where, limit
} from 'firebase/firestore';
import { db, auth } from '@/lib/firebase/client';
import { subscribeSharedSnapshot } from './sharedSubscription';
import { getExpenseBatchFingerprint, getExpenseBatchIdempotencyKey } from '@/lib/finance/expenseBatch.mjs';
import { enqueueOfflineFinancialOperation } from '@/lib/quickCapture/offlineQueue.mjs';

const col = (uid) => collection(db, 'users', uid, 'expenses');

function notifyIncomeBalancesChanged() {
  if (typeof window !== 'undefined') window.dispatchEvent(new Event('pata:income-balances-refresh'));
}

export function subscribeExpenses(uid, cb, options = {}) {
  const constraints = [];
  let startDate = options.startDate || null;
  const endDate = options.endDate || null;
  if (options.days && !startDate) {
    const start = new Date();
    start.setDate(start.getDate() - Math.max(1, Math.min(365, Number(options.days) || 30)));
    startDate = start.getFullYear() + '-' + String(start.getMonth() + 1).padStart(2, '0') + '-' + String(start.getDate()).padStart(2, '0');
  }
  if (startDate) constraints.push(where('date', '>=', String(startDate).slice(0, 10)));
  if (endDate) constraints.push(where('date', '<=', String(endDate).slice(0, 10)));
  constraints.push(orderBy('date', 'desc'), limit(Math.max(50, Math.min(1000, Number(options.limit) || 500))));
  const q = query(col(uid), ...constraints);
  const cacheKey = `expenses:${uid}:${startDate || '*'}:${endDate || '*'}:${options.days || '*'}:${options.limit || 500}`;
  return subscribeSharedSnapshot(cacheKey, q, (snap) => {
    cb(snap.docs.map((d) => ({ id: d.id, ...d.data() })));
  });
}

function createLocalOperationId(prefix) {
  const random = typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : Date.now().toString(36) + '_' + Math.random().toString(36).slice(2);
  return prefix + '_' + random.replace(/[^a-zA-Z0-9_-]/g, '_');
}

function canQueueExpenseOffline(data = {}) {
  return (data.flowType || 'normal') === 'normal'
    && data.expenseType !== 'project' && !data.projectId
    && !data.counterpartyUid && !data.repaymentDebtId
    && !data.cashWithdrawalProvider && data.scope !== 'business' && !data.businessId;
}

async function saveExpenseForLater(uid, payload, localId) {
  await enqueueOfflineFinancialOperation({ uid, kind: 'expense', localId, payload });
  notifyIncomeBalancesChanged();
  return {
    success: true, offlinePending: true, localId, expenseId: localId,
    amount: Number(payload.amount) || 0,
    date: payload.date || new Date().toISOString().slice(0, 10),
    categoryId: payload.categoryId || 'other',
    message: 'Dépense enregistrée sur cet appareil. Elle sera synchronisée dès que la connexion reviendra.',
  };
}

export async function createExpense(uid, data) {
  const user = auth.currentUser;
  if (!user || user.uid !== uid) throw new Error('Session expirée. Reconnecte-toi puis réessaie.');
  const canQueue = canQueueExpenseOffline(data);
  const localId = createLocalOperationId('offline_expense');
  const payload = {
    ...data,
    batchIdempotencyKey: data.batchIdempotencyKey || getExpenseBatchIdempotencyKey({ id: localId }),
    batchIdempotencyFingerprint: data.batchIdempotencyFingerprint || getExpenseBatchFingerprint(data),
  };

  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    if (!canQueue) throw new Error('Cette opération nécessite une connexion. Les dépenses personnelles simples peuvent être enregistrées hors connexion.');
    return saveExpenseForLater(uid, payload, localId);
  }

  const token = await user.getIdToken();
  let response;
  try {
    response = await fetch('/api/expenses/add', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify(payload),
    });
  } catch (error) {
    if (canQueue && (error instanceof TypeError || error?.name === 'AbortError' || (typeof navigator !== 'undefined' && !navigator.onLine))) {
      return saveExpenseForLater(uid, payload, localId);
    }
    throw error;
  }
  const result = await response.json().catch(() => ({}));
  if (result.confirmationRequired) return result;
  if (!response.ok || !result.success) {
    if (canQueue && response.status >= 500) return saveExpenseForLater(uid, payload, localId);
    throw new Error(result.error || 'Erreur lors de l\'enregistrement de la dépense.');
  }
  notifyIncomeBalancesChanged();
  return result;
}

async function postExpenseAction(path, payload) {
  const user = auth.currentUser;
  if (!user) throw new Error('Utilisateur non connecté.');
  const token = await user.getIdToken();
  const response = await fetch(`/api/expenses/${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify(payload),
  });
  const result = await response.json();
  if (result.confirmationRequired) return result;
  if (!response.ok || !result.success) throw new Error(result.error || 'Opération impossible.');
  notifyIncomeBalancesChanged();
  return result;
}

export async function updateExpense(uid, id, patch) {
  return postExpenseAction('update', { ...patch, expenseId: id });
}

export async function updateExpenseOperationsDate(uid, expenseIds, date, options = {}) {
  return postExpenseAction('update-date-many', {
    expenseIds,
    date,
    confirmBudgetOverrun: options.confirmBudgetOverrun === true,
  });
}

export async function reassignExpensesToIncome(uid, expenseIds, incomeSourceId, options = {}) {
  return postExpenseAction('reassign-source', {
    expenseIds,
    incomeSourceId,
    confirmBudgetOverrun: options.confirmBudgetOverrun === true,
  });
}

export async function deleteExpenseOperations(uid, expenseIds) {
  return postExpenseAction('delete-many', { expenseIds });
}

export async function deleteExpense(uid, id) {
  return postExpenseAction('delete', { expenseId: id });
}
