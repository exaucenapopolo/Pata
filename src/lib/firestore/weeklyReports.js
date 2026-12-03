import { collection, limit, orderBy, query, where } from 'firebase/firestore';
import { db } from '@/lib/firebase/client';
import { subscribeSharedSnapshot } from './sharedSubscription';

const col = (uid) => collection(db, 'users', uid, 'weekly_reports');

export function subscribeLatestWeeklyReport(uid, callback) {
  const reportsQuery = query(col(uid), orderBy('weekStart', 'desc'), limit(1));
  return subscribeSharedSnapshot(`weekly-reports:${uid}:latest`, reportsQuery, (snapshot) => {
    const latest = snapshot.docs[0];
    callback(latest ? { id: latest.id, ...latest.data() } : null);
  });
}

export function subscribeWeeklyReportForWeek(uid, weekStart, callback) {
  const reportsQuery = query(col(uid), where('weekStart', '==', weekStart), limit(1));
  return subscribeSharedSnapshot('weekly-reports:' + uid + ':week:' + weekStart, reportsQuery, (snapshot) => {
    const selected = snapshot.docs[0];
    callback(selected ? { id: selected.id, ...selected.data() } : null);
  });
}
