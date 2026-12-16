import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BUDGET_FREQUENCIES,
  calculateBudgetLine,
  calculateBudgetPlan,
  restoreBudgetPlannerLine,
  calculateBudgetEnvelopeSpent,
  calculateBudgetAvailableToAllocate,
  calculateBudgetEnvelopeTotals,
  isExpenseInBudgetTrackingPeriod,
} from '../src/lib/finance/budgetPlanner.mjs';

test('calculates monthly envelopes from fixed daily, weekly and monthly amounts', () => {
  const plan = calculateBudgetPlan([
    { categoryId: 'food', value: 2000, calculationType: 'amount', frequency: 'daily' },
    { categoryId: 'transport', value: 8000, calculationType: 'amount', frequency: 'weekly' },
    { categoryId: 'rent', value: 50000, calculationType: 'amount', frequency: 'monthly' },
  ]);

  assert.equal(plan.valid, true);
  assert.equal(plan.rows[0].amount, 60000);
  assert.equal(plan.rows[1].amount, 32000);
  assert.equal(plan.rows[2].amount, 50000);
  assert.equal(plan.total, 142000);
});

test('calculates percentage envelopes against the selected income source and frequency', () => {
  const plan = calculateBudgetPlan([
    { categoryId: 'food', value: 5, calculationType: 'percentage', frequency: 'daily' },
    { categoryId: 'transport', value: 2.5, calculationType: 'percentage', frequency: 'weekly' },
    { categoryId: 'rent', value: 10, calculationType: 'percentage', frequency: 'monthly' },
  ], 200000);

  assert.equal(plan.rows[0].amount, 300000);
  assert.equal(plan.rows[1].amount, 20000);
  assert.equal(plan.rows[2].amount, 20000);
  assert.equal(plan.total, 340000);
  assert.equal(plan.percentageTotal, 170);
});

test('rounds computed FCFA amounts and rejects invalid values or missing categories', () => {
  assert.equal(calculateBudgetLine({
    categoryId: 'food', value: 2.333, calculationType: 'percentage', frequency: 'monthly',
  }, 100000).amount, 2333);
  assert.equal(calculateBudgetLine({
    categoryId: 'food', value: 101, calculationType: 'percentage', frequency: 'monthly',
  }, 100000).valid, false);
  assert.equal(calculateBudgetPlan([{ categoryId: '', value: 1000 }]).valid, false);
});

test('restores legacy monthly budgets and new percentage-based templates into the same planner', () => {
  assert.deepEqual(restoreBudgetPlannerLine({
    categoryId: 'food',
    amount: 25000,
  }), {
    categoryId: 'food',
    value: '25000',
    calculationType: 'amount',
    frequency: 'monthly',
  });
  assert.deepEqual(restoreBudgetPlannerLine({
    categoryId: 'transport',
    amount: 8000,
    value: 4,
    calculationType: 'percentage',
    frequency: 'weekly',
  }), {
    categoryId: 'transport',
    value: '4',
    calculationType: 'percentage',
    frequency: 'weekly',
  });
});

test('exposes the same supported frequency choices to both planner pages', () => {
  assert.deepEqual(BUDGET_FREQUENCIES.map((item) => item.id), ['daily', 'weekly', 'monthly']);
});


test('calcule les nouvelles enveloppes sur le solde restant et non sur le revenu initial', () => {
  const remaining = 18000; // 30 000 reçus moins 12 000 déjà dépensés.
  const plan = calculateBudgetPlan([
    { categoryId: 'food', value: 20, calculationType: 'percentage', frequency: 'monthly' },
    { categoryId: 'transport', value: 30, calculationType: 'percentage', frequency: 'monthly' },
  ], remaining);
  assert.equal(plan.rows[0].amount, 3600);
  assert.equal(plan.rows[1].amount, 5400);
  assert.equal(plan.total, 9000);
});

test('une nouvelle enveloppe ne compte que les dépenses effectuées depuis son activation', () => {
  const budget = { categoryId: 'food', amount: 5000, trackingStartDate: '2026-12-16' };
  const expenses = [
    { categoryId: 'food', amount: 7000, date: '2026-12-15', incomeSourceId: 'salary-1' },
    { categoryId: 'food', amount: 1200, date: '2026-12-16', incomeSourceId: 'salary-1' },
    { categoryId: 'transport', amount: 500, date: '2026-12-17', incomeSourceId: 'salary-1' },
  ];
  assert.equal(isExpenseInBudgetTrackingPeriod(expenses[0], budget, '2026-12'), false);
  assert.equal(isExpenseInBudgetTrackingPeriod(expenses[1], budget, '2026-12'), true);
  assert.equal(calculateBudgetEnvelopeSpent(budget, expenses, '2026-12'), 1200);
});

test('réserve uniquement le montant non dépensé des autres enveloppes', () => {
  const budgets = [
    { categoryId: 'food', amount: 5000, trackingStartDate: '2026-12-01' },
    { categoryId: 'transport', amount: 4000, trackingStartDate: '2026-12-16' },
  ];
  const expenses = [
    { categoryId: 'food', amount: 3000, date: '2026-12-05' },
    { categoryId: 'transport', amount: 1500, date: '2026-12-15' },
  ];
  const available = calculateBudgetAvailableToAllocate({
    sourceRemaining: 18000,
    budgets,
    expenses,
    month: '2026-12',
    excludeCategoryIds: ['food'],
  });
  assert.equal(available, 14000);
});

test('les anciennes enveloppes sans date de démarrage conservent le suivi depuis le début du mois', () => {
  const legacy = { categoryId: 'food', amount: 5000 };
  assert.equal(calculateBudgetEnvelopeSpent(legacy, [
    { categoryId: 'food', amount: 1000, date: '2026-12-02' },
  ], '2026-12'), 1000);
});

test('exclut les dépenses antérieures à la création du budget, même le même jour', () => {
  const budget = { categoryId: 'food', incomeSourceId: 'salary', amount: 5000, trackingStartDate: '2026-12-16', trackingStartAt: { seconds: 1797422400, nanoseconds: 500000000 } };
  const expenses = [
    { categoryId: 'food', incomeSourceId: 'salary', amount: 12000, date: '2026-12-16', createdAt: { seconds: 1797422400, nanoseconds: 100000000 } },
    { categoryId: 'food', incomeSourceId: 'salary', amount: 1500, date: '2026-12-16', createdAt: { seconds: 1797422400, nanoseconds: 700000000 } },
    { categoryId: 'food', incomeSourceId: 'other', amount: 900, date: '2026-12-16', createdAt: { seconds: 1797422400, nanoseconds: 800000000 } },
  ];
  assert.equal(calculateBudgetEnvelopeSpent(budget, expenses, '2026-12'), 1500);
});

test('corrige les enveloppes existantes avec leur createdAt sans migration', () => {
  const budget = { categoryId: 'food', incomeSourceId: 'salary', trackingStartDate: '2026-12-16', createdAt: { seconds: 1797422400, nanoseconds: 500000000 } };
  assert.equal(calculateBudgetEnvelopeSpent(budget, [
    { categoryId: 'food', incomeSourceId: 'salary', amount: 12000, date: '2026-12-16', createdAt: { seconds: 1797422400, nanoseconds: 100000000 } },
    { categoryId: 'food', incomeSourceId: 'salary', amount: 750, date: '2026-12-16', createdAt: { seconds: 1797422400, nanoseconds: 800000000 } },
  ], '2026-12'), 750);
});

test('un budget récent ignore les dépenses sans horodatage le même jour', () => {
  const budget = { categoryId: 'food', incomeSourceId: 'salary', trackingStartDate: '2026-12-16', trackingStartAt: { seconds: 1797422400, nanoseconds: 0 } };
  assert.equal(calculateBudgetEnvelopeSpent(budget, [
    { categoryId: 'food', incomeSourceId: 'salary', amount: 12000, date: '2026-12-16' },
    { categoryId: 'food', incomeSourceId: 'salary', amount: 500, date: '2026-12-17' },
  ], '2026-12'), 500);
});

test('les budgets très anciens sans horodatage gardent leur règle par date', () => {
  const budget = { categoryId: 'food', incomeSourceId: 'salary', trackingStartDate: '2026-12-16' };
  assert.equal(calculateBudgetEnvelopeSpent(budget, [
    { categoryId: 'food', incomeSourceId: 'salary', amount: 12000, date: '2026-12-16' },
  ], '2026-12'), 12000);
});

test('les dépenses passées réduisent le solde source mais pas la nouvelle enveloppe', () => {
  const budget = { categoryId: 'food', incomeSourceId: 'salary', amount: 5000, trackingStartDate: '2026-12-16', trackingStartAt: { seconds: 1797422400, nanoseconds: 500000000 } };
  const expenses = [
    { categoryId: 'food', incomeSourceId: 'salary', amount: 12000, date: '2026-12-16', createdAt: { seconds: 1797422400, nanoseconds: 100000000 } },
    { categoryId: 'food', incomeSourceId: 'salary', amount: 1500, date: '2026-12-16', createdAt: { seconds: 1797422400, nanoseconds: 700000000 } },
  ];
  const available = calculateBudgetAvailableToAllocate({ sourceRemaining: 18000, budgets: [budget], expenses, month: '2026-12' });
  assert.equal(available, 14500);
});

test('les compteurs du tableau de bord ignorent les dépenses des catégories sans enveloppe active', () => {
  const totals = calculateBudgetEnvelopeTotals([
    { budgetId: 'food-budget', allocated: 18000, spent: 0 },
    { budgetId: 'transport-budget', allocated: 5000, spent: 1200 },
    // These were spent before budgeting, or belong to categories not allocated.
    { allocated: 0, spent: 8000 },
    { budgetId: null, allocated: 9000, spent: 4000 },
    { budgetId: 'deleted-envelope', allocated: 0, spent: 600 },
  ]);

  assert.deepEqual(totals, {
    allocated: 23000,
    spent: 1200,
    remaining: 21800,
  });
});

test('le compteur restant des enveloppes reprend le solde intégralement alloué', () => {
  const totals = calculateBudgetEnvelopeTotals([
    { budgetId: 'food-budget', allocated: 18000, spent: 0 },
  ]);

  assert.equal(totals.allocated, 18000);
  assert.equal(totals.spent, 0);
  assert.equal(totals.remaining, 18000);
});
