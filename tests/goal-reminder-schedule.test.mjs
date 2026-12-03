import test from 'node:test';
import assert from 'node:assert/strict';
import { getGoalPaymentReminder } from '../src/lib/goalReminderSchedule.mjs';
const goal = { type: 'goal', name: 'Voyage', targetAmount: 28000, startDate: '2026-12-01', deadline: '2026-12-29', frequencyDays: 7 };

test('rappelle sept jours avant le premier versement', () => {
  const result = getGoalPaymentReminder({ goal, cashTotal: 0, today: '2026-12-01' });
  assert.equal(result?.kind, 'week_before'); assert.equal(result?.dueDate, '2026-12-08');
});
test('rappelle trois jours avant le versement', () => {
  assert.equal(getGoalPaymentReminder({ goal, cashTotal: 0, today: '2026-12-05' })?.kind, 'three_days_before');
});
test('rappelle le jour prévu', () => {
  assert.equal(getGoalPaymentReminder({ goal, cashTotal: 0, today: '2026-12-08' })?.kind, 'due_today');
});
test('rappelle chaque jour tant que le versement est en retard', () => {
  const first = getGoalPaymentReminder({ goal, cashTotal: 0, today: '2026-12-09' });
  const next = getGoalPaymentReminder({ goal, cashTotal: 0, today: '2026-12-10' });
  assert.equal(first?.kind, 'overdue'); assert.equal(next?.kind, 'overdue');
  assert.notEqual(first?.reminderKey, next?.reminderKey);
});
test('un versement couvrant l’échéance reporte le prochain rappel', () => {
  const result = getGoalPaymentReminder({ goal, cashTotal: 7000, today: '2026-12-08' });
  assert.equal(result?.dueDate, '2026-12-15'); assert.equal(result?.kind, 'week_before');
});
test('les objectifs clos et les tirelires ne produisent pas de rappel', () => {
  assert.equal(getGoalPaymentReminder({ goal: { ...goal, closed: true }, cashTotal: 0, today: '2026-12-08' }), null);
  assert.equal(getGoalPaymentReminder({ goal: { ...goal, type: 'piggybank' }, cashTotal: 0, today: '2026-12-08' }), null);
});

test('utilise une échéance par défaut pour les anciens objectifs sans date limite', () => {
  const legacyGoal = { ...goal, deadline: '' };
  const result = getGoalPaymentReminder({ goal: legacyGoal, cashTotal: 0, today: '2026-12-01' });
  assert.equal(result?.dueDate, '2026-12-08');
});
