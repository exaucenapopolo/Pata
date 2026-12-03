import {
  collection, limit, query, orderBy,
} from 'firebase/firestore';
import { db, auth } from '@/lib/firebase/client';
import { subscribeSharedSnapshot } from './sharedSubscription';
import { enqueueOfflineFinancialOperation } from '@/lib/quickCapture/offlineQueue.mjs';

const col = (uid) => collection(db, 'users', uid, 'incomes');

function notifyIncomeBalancesChanged() {
  if (typeof window !== 'undefined') window.dispatchEvent(new Event('pata:income-balances-refresh'));
}

export function subscribeIncomes(uid, cb) {
  const q = query(col(uid), orderBy('date', 'desc'), limit(250));
  return subscribeSharedSnapshot(`incomes:${uid}:latest-250`, q, (snap) => {
    cb(snap.docs.map((d) => ({ id: d.id, ...d.data() })));
  });
}

function createOfflineIncomeId() {
  const random = typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : Date.now().toString(36) + '_' + Math.random().toString(36).slice(2);
  return 'offlineincome_' + random.replace(/[^a-zA-Z0-9_-]/g, '_');
}

function canQueueIncomeOffline(data = {}) {
  return (data.flowType || 'normal') === 'normal'
    && !data.projectId && !data.repaymentDebtId && !data.businessId && data.scope !== 'business';
}

async function saveIncomeForLater(uid, payload, localId) {
  await enqueueOfflineFinancialOperation({ uid, kind: 'income', localId, payload });
  notifyIncomeBalancesChanged();
  return {
    success: true, offlinePending: true, localId, id: localId,
    amount: Number(payload.amount) || 0,
    date: payload.date || new Date().toISOString().slice(0, 10),
    source: payload.source || 'Revenu',
    message: 'Revenu enregistré sur cet appareil. Il sera synchronisé dès que la connexion reviendra.',
  };
}

export async function createIncome(uid, data) {
  const user = auth.currentUser;
  if (!user || user.uid !== uid) throw new Error('Session expirée. Reconnecte-toi puis réessaie.');
  const canQueue = canQueueIncomeOffline(data);
  const quickCaptureId = data.quickCaptureId || createOfflineIncomeId();
  const payload = { ...data, quickCaptureId };
  const localId = 'quick_' + String(quickCaptureId).replace(/[^a-zA-Z0-9_-]/g, '_');

  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    if (!canQueue) throw new Error('Ce type de revenu nécessite une connexion. Les revenus personnels simples peuvent être enregistrés hors connexion.');
    return saveIncomeForLater(uid, payload, localId);
  }

  const token = await user.getIdToken();
  let response;
  try {
    response = await fetch('/api/incomes/add', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify(payload),
    });
  } catch (error) {
    if (canQueue && (error instanceof TypeError || error?.name === 'AbortError' || (typeof navigator !== 'undefined' && !navigator.onLine))) {
      return saveIncomeForLater(uid, payload, localId);
    }
    throw error;
  }
  const result = await response.json().catch(() => ({}));
  if (!response.ok || !result.success) {
    if (canQueue && response.status >= 500) return saveIncomeForLater(uid, payload, localId);
    throw new Error(result.error || 'Impossible d’enregistrer ce revenu.');
  }
  notifyIncomeBalancesChanged();
  return result;
}

export async function deleteIncome(uid, id) {
  const user = auth.currentUser;
  if (!user || user.uid !== uid) throw new Error('Session expirée. Reconnecte-toi puis réessaie.');
  if (!id) throw new Error('Identifiant de revenu manquant.');
  const token = await user.getIdToken();
  const response = await fetch('/api/incomes/delete', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
    body: JSON.stringify({ incomeId: id }),
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok || !result.success) throw new Error(result.error || 'Impossible de supprimer ce revenu.');
  notifyIncomeBalancesChanged();
  return result;
}

export async function updateIncome(uid, id, data) {
  const user = auth.currentUser;
  if (!user || user.uid !== uid) throw new Error('Session expirée. Reconnecte-toi puis réessaie.');
  if (!id) throw new Error('Identifiant de revenu manquant.');
  const token = await user.getIdToken();
  const response = await fetch('/api/incomes/update', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
    body: JSON.stringify({ ...data, incomeId: id }),
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok || !result.success) throw new Error(result.error || 'Impossible de modifier ce revenu.');
  notifyIncomeBalancesChanged();
  return { id: result.id || id };
}

export async function setIncomePinned(uid, id, pinned) {
  const user = auth.currentUser;
  if (!user || user.uid !== uid || !id) throw new Error('Session expirée. Reconnecte-toi puis réessaie.');
  const token = await user.getIdToken();
  const response = await fetch('/api/incomes/pin', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
    body: JSON.stringify({ incomeId: id, pinned: pinned === true }),
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok || !result.success) throw new Error(result.error || 'Impossible de modifier cet épinglage.');
  return result.isPinned === true;
}
