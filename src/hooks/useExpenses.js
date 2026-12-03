'use client';

import { useEffect, useMemo, useState } from 'react';
import { useAuth } from '@/hooks/useAuth';
import { subscribeExpenses } from '@/lib/firestore/expenses';
import { listOfflineFinancialOperations } from '@/lib/quickCapture/offlineQueue.mjs';

export function useExpenses(options = {}) {
  const { user } = useAuth();
  const [expenses, setExpenses] = useState([]);
  const [loading, setLoading] = useState(true);
  const [offlineExpenses, setOfflineExpenses] = useState([]);
  const startDate = options.startDate || null;
  const endDate = options.endDate || null;
  const days = Number(options.days) || null;
  const limit = Number(options.limit) || 500;

  useEffect(() => {
    if (!user) {
      setOfflineExpenses([]);
      setExpenses([]);
      setLoading(false);
      return undefined;
    }
    setLoading(true);
    return subscribeExpenses(user.uid, (items) => {
      setExpenses(items);
      setLoading(false);
    }, { startDate, endDate, days, limit });
  }, [user, startDate, endDate, days, limit]);

  useEffect(() => {
    if (!user?.uid) {
      setOfflineExpenses([]);
      return undefined;
    }
    let active = true;
    const refresh = async () => {
      try {
        const records = await listOfflineFinancialOperations(user.uid);
        if (!active) return;
        setOfflineExpenses(records.filter((record) => record.kind === 'expense')
          .map((record) => ({
            ...record.payload,
            id: record.localId || record.id,
            offlinePending: true,
            offlineStatus: record.status || 'pending',
            offlineError: record.lastError || '',
            createdAt: record.capturedAt,
          }))
          .filter((item) => (!startDate || String(item.date || '') >= String(startDate))
            && (!endDate || String(item.date || '') <= String(endDate))));
      } catch (error) {
        console.warn('[PATA OFFLINE EXPENSES]', error?.message || error);
      }
    };
    void refresh();
    window.addEventListener('pata:offline-financial-queue-updated', refresh);
    return () => {
      active = false;
      window.removeEventListener('pata:offline-financial-queue-updated', refresh);
    };
  }, [user?.uid, startDate, endDate]);

  const visibleExpenses = useMemo(() => {
    const seen = new Set();
    return [...offlineExpenses, ...expenses]
      .filter((item) => {
        const id = String(item.id || '');
        if (!id || seen.has(id)) return false;
        seen.add(id);
        return true;
      })
      .sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')));
  }, [offlineExpenses, expenses]);

  return { expenses: visibleExpenses, loading };
}
