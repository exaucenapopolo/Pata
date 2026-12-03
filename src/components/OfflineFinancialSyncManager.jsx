'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { App } from '@capacitor/app';
import { Capacitor } from '@capacitor/core';
import { AlertCircle, CloudOff, RefreshCw } from 'lucide-react';
import { listOfflineFinancialOperations, removeOfflineFinancialOperation, updateOfflineFinancialOperation } from '@/lib/quickCapture/offlineQueue.mjs';

function isNetworkError(error) {
  return error instanceof TypeError || error?.name === 'AbortError'
    || /network|fetch|connexion|internet/i.test(String(error?.message || ''));
}

export function OfflineFinancialSyncManager({ user }) {
  const [records, setRecords] = useState([]);
  const [syncing, setSyncing] = useState(false);
  const [online, setOnline] = useState(true);
  const runningRef = useRef(false);

  const refreshQueue = useCallback(async () => {
    if (!user?.uid) { setRecords([]); return []; }
    try {
      const rows = await listOfflineFinancialOperations(user.uid);
      setRecords(rows);
      return rows;
    } catch (error) {
      console.warn('[PATA OFFLINE FINANCIAL QUEUE]', error?.message || error);
      return [];
    }
  }, [user?.uid]);

  const synchronize = useCallback(async (manual = false) => {
    if (!user?.uid || typeof navigator === 'undefined' || !navigator.onLine || runningRef.current) {
      await refreshQueue();
      return;
    }
    runningRef.current = true;
    setSyncing(true);
    setOnline(true);
    try {
      const rows = await listOfflineFinancialOperations(user.uid);
      setRecords(rows);
      if (!rows.length) return;
      const token = await user.getIdToken();
      for (const record of rows) {
        if (record.status === 'needs_attention' && !manual) continue;
        const endpoint = record.kind === 'expense' ? '/api/expenses/add'
          : record.kind === 'income' ? '/api/incomes/add'
          : record.kind === 'cotisation_create' ? '/api/cotisations/create'
          : record.kind === 'cotisation_join' ? '/api/cotisations/join' : '';
        if (!endpoint) continue;
        try {
          const response = await fetch(endpoint, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
            body: JSON.stringify(record.payload),
          });
          const result = await response.json().catch(() => ({}));
          if (response.ok && result.success && !result.confirmationRequired) {
            await removeOfflineFinancialOperation(record.id);
            if (typeof window !== 'undefined') {
              window.dispatchEvent(new Event('pata:income-balances-refresh'));
              window.dispatchEvent(new Event('pata:cotisations-refresh'));
            }
            continue;
          }
          const message = result.message || result.error
            || (result.confirmationRequired ? 'Cette opération nécessite une confirmation en ligne.' : 'Le serveur n’a pas accepté cette opération.');
          const waitingForOwnerSync = record.kind === 'cotisation_join' && response.status === 404;
          const needsAttention = !waitingForOwnerSync && (
            result.confirmationRequired === true
            || (response.status >= 400 && response.status < 500)
          );
          await updateOfflineFinancialOperation(record.id, {
            attempts: (Number(record.attempts) || 0) + 1,
            status: waitingForOwnerSync && (Number(record.attempts) || 0) >= 9
              ? 'needs_attention'
              : needsAttention ? 'needs_attention' : 'pending',
            lastError: waitingForOwnerSync
              ? 'Le groupe n’est pas encore disponible sur le serveur. La demande sera réessayée automatiquement.'
              : String(message).slice(0, 300),
          });
        } catch (error) {
          await updateOfflineFinancialOperation(record.id, {
            attempts: (Number(record.attempts) || 0) + 1,
            status: 'pending',
            lastError: isNetworkError(error)
              ? 'Connexion interrompue. L’opération reste conservée sur cet appareil.'
              : String(error?.message || 'Synchronisation impossible.').slice(0, 300),
          });
          if (isNetworkError(error)) break;
        }
      }
    } catch (error) {
      console.warn('[PATA OFFLINE FINANCIAL SYNC]', error?.message || error);
    } finally {
      runningRef.current = false;
      setSyncing(false);
      await refreshQueue();
    }
  }, [refreshQueue, user]);

  useEffect(() => {
    if (!user?.uid) { setRecords([]); return undefined; }
    let active = true;
    let disposed = false;
    let appListener = null;
    const refreshAndSync = () => {
      setOnline(typeof navigator === 'undefined' ? false : navigator.onLine);
      void refreshQueue().then(() => {
        if (active && typeof navigator !== 'undefined' && navigator.onLine) void synchronize(false);
      });
    };
    const handleOnline = () => refreshAndSync();
    const handleOffline = () => setOnline(false);
    const handleVisibility = () => {
      if (document.visibilityState === 'visible') refreshAndSync();
    };
    const handleQueueChanged = () => { void refreshQueue(); };

    setOnline(typeof navigator !== 'undefined' ? navigator.onLine : false);
    refreshAndSync();
    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    window.addEventListener('pata:offline-financial-queue-updated', handleQueueChanged);
    document.addEventListener('visibilitychange', handleVisibility);
    const retryInterval = window.setInterval(() => {
      if (document.visibilityState === 'visible' && navigator.onLine) void synchronize(false);
    }, 60000);

    if (Capacitor.isNativePlatform()) {
      App.addListener('appStateChange', ({ isActive }) => {
        if (isActive) refreshAndSync();
      }).then((listener) => {
        if (disposed) listener.remove();
        else appListener = listener;
      }).catch(() => {});
    }
    return () => {
      active = false;
      disposed = true;
      appListener?.remove();
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
      window.removeEventListener('pata:offline-financial-queue-updated', handleQueueChanged);
      document.removeEventListener('visibilitychange', handleVisibility);
      window.clearInterval(retryInterval);
    };
  }, [refreshQueue, synchronize, user?.uid]);

  const pendingCount = records.length;
  const attentionCount = records.filter((record) => record.status === 'needs_attention').length;
  if (!pendingCount) return null;
  return (
    <div className="fixed bottom-[calc(5.35rem+env(safe-area-inset-bottom))] left-3 right-3 z-[45] mx-auto flex max-w-md items-center gap-3 rounded-2xl border border-emerald-900/10 bg-white/95 px-3 py-2.5 shadow-lg shadow-emerald-950/10 backdrop-blur-xl lg:bottom-4 lg:left-auto lg:right-5">
      <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[#eaf4ed] text-[#075b43]">
        {attentionCount ? <AlertCircle size={18}/> : <CloudOff size={18}/>}
      </span>
      <div className="min-w-0 flex-1">
        <p className="truncate text-xs font-bold text-slate-800">
          {attentionCount ? attentionCount + ' action(s) à vérifier' : pendingCount + ' action(s) à synchroniser'}
        </p>
        <p className="truncate text-[10px] text-slate-500">
          {syncing ? 'Synchronisation en cours…' : online ? 'Enregistrées sur cet appareil' : 'Conservées ici jusqu’au retour du réseau'}
        </p>
      </div>
      <button type="button" onClick={() => { void synchronize(true); }} disabled={!online || syncing}
        className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-[#075b43] text-white transition-transform active:scale-95 disabled:opacity-40"
        aria-label="Synchroniser les opérations en attente">
        <RefreshCw size={17} className={syncing ? 'animate-spin' : ''}/>
      </button>
    </div>
  );
}
