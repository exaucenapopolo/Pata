const DATE_KEY = /^\d{4}-\d{2}-\d{2}$/;
const DAY_MS = 86400000;
function parseDateKey(value) {
  const key = String(value || '').slice(0, 10);
  if (!DATE_KEY.test(key)) return null;
  const [year, month, day] = key.split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.toISOString().slice(0, 10) === key ? date : null;
}
function dateKeyOf(date) { return date.toISOString().slice(0, 10); }
function addGoalDays(dateKey, days) {
  const date = parseDateKey(dateKey);
  if (!date) return '';
  date.setUTCDate(date.getUTCDate() + days);
  return dateKeyOf(date);
}

/** Uses the fixed installment calendar shared with goalCalc; borrowed deposits are excluded. */
export function getGoalPaymentReminder({ goal, cashTotal = 0, today } = {}) {
  if (!goal || goal.closed || goal.withdrawnAt || goal.type !== 'goal') return null;
  const startDate = String(goal.startDate || '').slice(0, 10);
  const deadlineInput = String(goal.deadline || '').slice(0, 10);
  const todayDate = String(today || '').slice(0, 10);
  const start = parseDateKey(startDate);
  const deadlineDate = parseDateKey(deadlineInput) ? deadlineInput : (start ? addGoalDays(startDate, 30) : '');
  const deadline = parseDateKey(deadlineDate);
  const current = parseDateKey(todayDate);
  const targetAmount = Math.max(0, Number(goal.targetAmount) || 0);
  const deposited = Math.max(0, Number(cashTotal) || 0);
  const frequencyDays = Math.max(1, Math.floor(Number(goal.frequencyDays) || 7));
  if (!start || !deadline || !current || deadline < start || targetAmount <= 0 || deposited >= targetAmount || current < start) return null;
  const durationDays = Math.max(frequencyDays, Math.ceil((deadline.getTime() - start.getTime()) / DAY_MS));
  const totalPayments = Math.max(1, Math.ceil(durationDays / frequencyDays));
  const amountPerPayment = Math.round(targetAmount / totalPayments);
  if (amountPerPayment <= 0) return null;
  let cashRemaining = deposited;
  let nextInstallment = 1;
  let installmentAmount = 0;
  for (; nextInstallment <= totalPayments; nextInstallment += 1) {
    installmentAmount = Math.max(0, Math.min(amountPerPayment, targetAmount - amountPerPayment * (nextInstallment - 1)));
    if (cashRemaining < installmentAmount) break;
    cashRemaining -= installmentAmount;
  }
  if (nextInstallment > totalPayments || installmentAmount <= 0) return null;
  const scheduledDate = addGoalDays(startDate, nextInstallment * frequencyDays);
  const dueDate = scheduledDate && scheduledDate > deadlineDate ? deadlineDate : scheduledDate;
  const due = parseDateKey(dueDate);
  if (!due) return null;
  const daysUntil = Math.round((due.getTime() - current.getTime()) / DAY_MS);
  let kind = '';
  if (daysUntil === 7) kind = 'week_before';
  else if (daysUntil === 3) kind = 'three_days_before';
  else if (daysUntil === 0) kind = 'due_today';
  else if (daysUntil < 0) kind = 'overdue';
  if (!kind) return null;
  const outstanding = Math.max(0, Math.round(installmentAmount - cashRemaining));
  const name = String(goal.name || 'ton objectif d’épargne').trim().slice(0, 70);
  const amountText = outstanding.toLocaleString('fr-FR') + ' FCFA';
  const dateText = dueDate.split('-').reverse().join('/');
  const title = kind === 'week_before' ? 'Prépare ton versement dans 7 jours'
    : kind === 'three_days_before' ? 'Ton versement approche'
      : kind === 'due_today' ? 'Ton versement est prévu aujourd’hui'
        : 'Ton versement est en retard';
  const body = kind === 'week_before'
    ? 'Dans 7 jours, tu dois verser environ ' + amountText + ' pour « ' + name + ' » (prévu le ' + dateText + '). Prépare cette somme à ton rythme.'
    : kind === 'three_days_before'
      ? 'Dans 3 jours, ton versement d’environ ' + amountText + ' pour « ' + name + ' » sera attendu (le ' + dateText + '). Pense à le prévoir.'
      : kind === 'due_today'
        ? 'Ton versement d’environ ' + amountText + ' pour « ' + name + ' » est prévu aujourd’hui. Enregistre-le dans Pata lorsque tu l’auras effectué.'
        : 'Le versement d’environ ' + amountText + ' pour « ' + name + ' » prévu le ' + dateText + ' est en retard de ' + Math.abs(daysUntil) + ' jour(s). Fais le point et mets ton objectif à jour.';
  const reminderKey = kind + ':' + dueDate + (kind === 'overdue' ? ':' + todayDate : '');
  return { kind, reminderKey, dueDate, daysUntil, installmentNumber: nextInstallment, installmentAmount: outstanding, title, body };
}