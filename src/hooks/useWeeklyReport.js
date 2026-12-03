'use client';

import { useEffect, useState } from 'react';
import { useAuth } from '@/hooks/useAuth';
import { subscribeLatestWeeklyReport, subscribeWeeklyReportForWeek } from '@/lib/firestore/weeklyReports';

export function useWeeklyReport(weekStart = null) {
  const { user } = useAuth();
  const [report, setReport] = useState(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    if (!user) {
      setReport(null);
      setLoading(false);
      return undefined;
    }
    setLoading(true);
    const onReport = (selected) => {
      setReport(selected);
      setLoading(false);
    };
    return weekStart
      ? subscribeWeeklyReportForWeek(user.uid, weekStart, onReport)
      : subscribeLatestWeeklyReport(user.uid, onReport);
  }, [user, weekStart]);

  return { report, loading };
}
