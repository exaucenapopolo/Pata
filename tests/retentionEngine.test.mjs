import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  MAX_DAILY_RETENTION_NOTIFICATIONS,
  MAX_DAILY_NON_ESSENTIAL_NOTIFICATIONS,
  MIN_NON_ESSENTIAL_GAP_MS,
  buildCategoryAdviceNotification,
  buildExpenseRecoveryNotification,
  buildCategoryBudgetForecastNotification,
  buildSmallPurchaseNotification,
  buildUnusualSpendingNotification,
  claimDailySmartSlot,
  claimDailyNonEssentialSlot,
  claimDailyRetentionSlot,
  claimDailyRetentionPassSlot,
  getCategoryAdvice,
  getDoualaDateKey,
  isWithinDoualaEveningWindow,
  selectRetentionCandidates,
  getPremiumFeatureHighlight,
  getInactiveFinancialAdvice
} from '../src/lib/notifications/retentionEngine.mjs';

test('fait tourner les avantages Premium et les conseils financiers des comptes inactifs', () => {
  const firstPremium = getPremiumFeatureHighlight('2026-12-11');
  const nextPremium = getPremiumFeatureHighlight('2026-12-12');
  const laterPremium = getPremiumFeatureHighlight('2026-12-26');
  assert.notEqual(firstPremium.title, nextPremium.title);
  assert.notEqual(firstPremium.title, laterPremium.title);
  assert.match(firstPremium.body, /SMS|notifications|budgets|Mč|prévisions/i);
  const premiumCycle = [];
  for (let offset = 0; offset < 14; offset += 1) {
    const date = new Date(Date.UTC(2026, 11, 11 + offset)).toISOString().slice(0, 10);
    premiumCycle.push(getPremiumFeatureHighlight(date).body);
  }
  assert.ok(premiumCycle.some((body) => /entreprise|factures clients|créances/i.test(body)));
  const firstAdvice = getInactiveFinancialAdvice('2026-12-11');
  const nextAdvice = getInactiveFinancialAdvice('2026-12-12');
  assert.notEqual(firstAdvice, nextAdvice);
  assert.ok(firstAdvice.length > 50);
});

test('uses the Cameroon evening window from 17:30 through 22:30 inclusive', () => {
  assert.equal(isWithinDoualaEveningWindow(new Date('2026-11-14T16:29:00.000Z')), false);
  assert.equal(isWithinDoualaEveningWindow(new Date('2026-11-14T16:30:00.000Z')), true);
  assert.equal(isWithinDoualaEveningWindow(new Date('2026-11-14T21:30:00.000Z')), true);
  assert.equal(isWithinDoualaEveningWindow(new Date('2026-11-14T21:31:00.000Z')), false);
});

test('computes the calendar day in Africa/Douala rather than UTC', () => {
  assert.equal(getDoualaDateKey(new Date('2026-11-14T23:30:00.000Z')), '2026-11-15');
});

test('reserves at most two daily retention slots and blocks duplicate keys', () => {
  assert.equal(MAX_DAILY_RETENTION_NOTIFICATIONS, 2);
  const first = claimDailyRetentionSlot({}, '2026-11-14', 'debt-1');
  const duplicate = claimDailyRetentionSlot(first.state, '2026-11-14', 'debt-1');
  const second = claimDailyRetentionSlot(first.state, '2026-11-14', 'bill-2');
  const third = claimDailyRetentionSlot(second.state, '2026-11-14', 'category-food');

  assert.equal(first.allowed, true);
  assert.equal(duplicate.allowed, false);
  assert.equal(duplicate.reason, 'duplicate');
  assert.equal(second.allowed, true);
  assert.equal(third.allowed, false);
  assert.equal(third.reason, 'daily_limit');
  assert.equal(second.state.count, 2);
});


test('allows three daytime messages and two independent evening financial reminders', () => {
  const date = '2026-11-14';
  const firstDaytime = claimDailyNonEssentialSlot({}, date, 'feature-discovery', 3, 1000000);
  const secondDaytime = claimDailyNonEssentialSlot(firstDaytime.state, date, 'weekend-message', 3, 1000000 + MIN_NON_ESSENTIAL_GAP_MS);
  const thirdDaytime = claimDailyNonEssentialSlot(secondDaytime.state, date, 'premium-discovery', 3, 1000000 + 2 * MIN_NON_ESSENTIAL_GAP_MS);
  const fourthDaytime = claimDailyNonEssentialSlot(thirdDaytime.state, date, 'another-message', 3, 1000000 + 3 * MIN_NON_ESSENTIAL_GAP_MS);
  const firstEvening = claimDailyRetentionSlot({}, date, 'debt-reminder');
  const secondEvening = claimDailyRetentionSlot(firstEvening.state, date, 'bill-reminder');
  const thirdEvening = claimDailyRetentionSlot(secondEvening.state, date, 'daily-summary');

  assert.equal(firstDaytime.allowed, true);
  assert.equal(secondDaytime.allowed, true);
  assert.equal(thirdDaytime.allowed, true);
  assert.equal(fourthDaytime.allowed, false);
  assert.equal(firstEvening.allowed, true);
  assert.equal(secondEvening.allowed, true);
  assert.equal(thirdEvening.allowed, false);
  assert.equal(thirdEvening.reason, 'daily_limit');
});

test('reserves at most one financial reminder in each of the two evening passes', () => {
  const first = claimDailyRetentionPassSlot({}, '2026-11-17', 'debt-1', 1);
  const extraFirst = claimDailyRetentionPassSlot(first.state, '2026-11-17', 'bill-1', 1);
  const second = claimDailyRetentionPassSlot(first.state, '2026-11-17', 'daily-checkin', 2);
  const extraSecond = claimDailyRetentionPassSlot(second.state, '2026-11-17', 'another-checkin', 2);

  assert.equal(first.allowed, true);
  assert.equal(extraFirst.allowed, false);
  assert.equal(extraFirst.reason, 'pass_limit');
  assert.equal(second.allowed, true);
  assert.equal(second.state.count, 2);
  assert.equal(extraSecond.allowed, false);
  assert.equal(extraSecond.reason, 'pass_limit');
});

test('resets both evening passes at the next Cameroon calendar day', () => {
  const first = claimDailyRetentionPassSlot({}, '2026-11-17', 'debt-1', 1);
  const second = claimDailyRetentionPassSlot(first.state, '2026-11-17', 'bill-1', 2);
  const nextDay = claimDailyRetentionPassSlot(second.state, '2026-11-18', 'new-day-reminder', 1);

  assert.equal(first.allowed, true);
  assert.equal(second.allowed, true);
  assert.equal(nextDay.allowed, true);
  assert.equal(nextDay.state.count, 1);
  assert.equal(nextDay.state.pass1Count, 1);
  assert.equal(nextDay.state.pass2Count, 0);
});

test('resets the retention counter on the next Cameroon calendar date', () => {
  const full = { date: '2026-11-14', count: 2, keys: ['debt-1', 'bill-1'] };
  const nextDay = claimDailyRetentionSlot(full, '2026-11-15', 'category-food');
  assert.equal(nextDay.allowed, true);
  assert.equal(nextDay.state.count, 1);
});

test('caps all non-essential messages at three per day and enforces a spacing gap', () => {
  assert.equal(MAX_DAILY_NON_ESSENTIAL_NOTIFICATIONS, 3);
  const start = 1000000;
  const first = claimDailyNonEssentialSlot({}, '2026-11-14', 'retention-1', 3, start);
  const tooSoon = claimDailyNonEssentialSlot(first.state, '2026-11-14', 'weekend-1', 3, start + 30 * 60 * 1000);
  const second = claimDailyNonEssentialSlot(first.state, '2026-11-14', 'weekend-1', 3, start + MIN_NON_ESSENTIAL_GAP_MS);
  const third = claimDailyNonEssentialSlot(second.state, '2026-11-14', 'feature-1', 3, start + 2 * MIN_NON_ESSENTIAL_GAP_MS);
  const fourth = claimDailyNonEssentialSlot(third.state, '2026-11-14', 'extra-1', 3, start + 3 * MIN_NON_ESSENTIAL_GAP_MS);

  assert.equal(first.allowed, true);
  assert.equal(tooSoon.allowed, false);
  assert.equal(tooSoon.reason, 'minimum_gap');
  assert.equal(second.allowed, true);
  assert.equal(third.allowed, true);
  assert.equal(fourth.allowed, false);
  assert.equal(fourth.reason, 'daily_limit');
  assert.equal(third.state.count, 3);
});

test('resets the shared non-essential counter on the next local day', () => {
  const full = { date: '2026-11-14', count: 3, keys: ['a', 'b', 'c'], lastAt: 1000000 };
  const nextDay = claimDailyNonEssentialSlot(full, '2026-11-15', 'weekend-next', 3, 1000100);
  assert.equal(nextDay.allowed, true);
  assert.equal(nextDay.state.count, 1);
  assert.deepEqual(nextDay.state.keys, ['weekend-next']);
});

test('selects at most two different priorities without duplicating a topic', () => {
  const selected = selectRetentionCandidates([
    { key: 'tip', topic: 'advice', title: 'Conseil', body: 'Texte', priority: 10 },
    { key: 'bill', topic: 'bills', title: 'Facture', body: 'Texte', priority: 90 },
    { key: 'bill-second', topic: 'bills', title: 'Facture 2', body: 'Texte', priority: 80 },
    { key: 'debt', topic: 'debts', title: 'Dette', body: 'Texte', priority: 70 }
  ]);
  assert.deepEqual(selected.map((item) => item.key), ['bill', 'debt']);
});

test('alerte prudemment sur un budget qui risque d’être dépassé au rythme actuel', () => {
  const notification = buildCategoryBudgetForecastNotification({
    dateKey: '2026-11-06',
    budgets: [{ month: '2026-11', categoryId: 'food', amount: 20000, incomeSourceId: 'all' }],
    categoryTotals: { food: 12000 },
    categoryLabels: { food: 'Alimentation' },
  });
  assert.equal(notification.topic, 'category_budget_forecast');
  assert.match(notification.body, /pourrait atteindre environ/);
  assert.match(notification.body, /60.?000 FCFA/);
  assert.match(notification.body, /estimation, pas une dépense certaine/);
  assert.equal(buildCategoryBudgetForecastNotification({
    dateKey: '2026-11-02',
    budgets: [{ month: '2026-11', categoryId: 'food', amount: 20000 }],
    categoryTotals: { food: 5000 },
  }), null);
  assert.equal(buildCategoryBudgetForecastNotification({
    dateKey: '2026-11-15',
    budgets: [{ month: '2026-11', categoryId: 'food', amount: 20000 }],
    categoryTotals: { food: 25000 },
  }), null);
});

test('propose une vérification des dépenses oubliées sans supposer qu’une dépense a été faite', () => {
  const notification = buildExpenseRecoveryNotification({
    dateKey: '2026-11-21',
    monthExpenseCount: 12,
    todayExpenseCount: 0,
  });
  assert.equal(notification.topic, 'expense_recovery');
  assert.equal(notification.priority, 82);
  assert.equal(notification.target, '/expenses?recovery=1');
  assert.match(notification.body, /marché/);
  assert.match(notification.body, /taxi, moto/);
  assert.match(notification.body, /Ajoute uniquement ce que tu as réellement payé/);
  assert.equal(buildExpenseRecoveryNotification({
    dateKey: '2026-11-21', monthExpenseCount: 12, todayExpenseCount: 1,
  }), null);
  assert.equal(buildExpenseRecoveryNotification({
    dateKey: '2026-11-21', monthExpenseCount: 2, todayExpenseCount: 0,
  }), null);
  assert.equal(buildExpenseRecoveryNotification({
    dateKey: '2026-11-21', monthExpenseCount: 12, todayExpenseCount: 0, lastCheckDate: '2026-11-20',
  }), null);
});

test('rotates category advice and builds a message with actual monthly and daily totals', () => {
  const dayOne = getCategoryAdvice('food', '2026-11-14');
  const dayTwo = getCategoryAdvice('food', '2026-11-15');
  assert.notEqual(dayOne, dayTwo);

  const notification = buildCategoryAdviceNotification({
    categoryId: 'food',
    categoryLabel: 'Alimentation',
    monthlyAmount: 38500,
    todayAmount: 900,
    dateKey: '2026-11-14'
  });
  assert.match(notification.title, /alimentation/i);
  assert.match(notification.body, /38 ?500|38 500|38,500/);
  assert.match(notification.body, /900/);
  assert.match(notification.body, /placards|courses|repas|prix|enveloppe/i);
  assert.equal(notification.target, '/reports');
  assert.equal(buildCategoryAdviceNotification({ categoryId: 'food', monthlyAmount: 0, todayAmount: 100, dateKey: '2026-11-14' }), null);
});


test('garde les notifications financières intelligentes dans un quota indépendant', () => {
  assert.equal(claimDailySmartSlot({}, '2026-11-21', 'expense-recovery').allowed, true);
  const first = claimDailySmartSlot({}, '2026-11-21', 'expense-recovery');
  const second = claimDailySmartSlot(first.state, '2026-11-21', 'small-purchases');
  const nextDay = claimDailySmartSlot(first.state, '2026-11-22', 'small-purchases');
  assert.equal(second.allowed, false);
  assert.equal(second.reason, 'daily_limit');
  assert.equal(nextDay.allowed, true);
  assert.equal(MAX_DAILY_RETENTION_NOTIFICATIONS, 2);
  assert.equal(MAX_DAILY_NON_ESSENTIAL_NOTIFICATIONS, 3);
});

test('détecte plusieurs petits achats réels sans compter les prêts ou sorties neutres', () => {
  const notification = buildSmallPurchaseNotification({
    dateKey: '2026-11-21',
    expenses: [
      { date: '2026-11-21', amount: 300, categoryId: 'food' },
      { date: '2026-11-21', amount: 500, categoryId: 'food' },
      { date: '2026-11-21', amount: 700, categoryId: 'transport' },
      { date: '2026-11-21', amount: 900, categoryId: 'food', neutralFlow: true },
      { date: '2026-11-21', amount: 600, categoryId: 'loan_given', flowType: 'loan_given' },
    ],
  });
  assert.equal(notification.topic, 'small_purchases');
  assert.equal(notification.priority, 87);
  assert.match(notification.body, /3 petits achats/);
  assert.match(notification.body, /1 ?500|1 500|1,500/);
  assert.equal(buildSmallPurchaseNotification({ dateKey: '2026-11-21', expenses: [] }), null);
});

test('signale une journée de dépenses inhabituelle uniquement avec assez de données', () => {
  const notification = buildUnusualSpendingNotification({
    dateKey: '2026-11-21',
    todayTotal: 12000,
    monthTotal: 30000,
    multiplier: 2,
  });
  assert.equal(notification.topic, 'unusual_spending');
  assert.match(notification.body, /12 ?000|12 000|12,000/);
  assert.equal(buildUnusualSpendingNotification({
    dateKey: '2026-11-03', todayTotal: 12000, monthTotal: 30000,
  }), null);
  assert.equal(buildUnusualSpendingNotification({
    dateKey: '2026-11-21', todayTotal: 3000, monthTotal: 30000,
  }), null);
});


test('la notification de récupération ouvre aussi la checklist après une navigation interne', () => {
  const page = fs.readFileSync('src/app/(app)/expenses/page.js', 'utf8');
  assert.match(page, /useSearchParams/);
  assert.match(page, /const searchParams = useSearchParams\(\)/);
  assert.match(page, /searchParams\.get\('recovery'\) === '1'/);
  // The effect may also depend on stable form setters; keep searchParams in its dependency list.
  assert.match(page, /\}, \[[^\]]*\bsearchParams\b[^\]]*\]\)/);
});
