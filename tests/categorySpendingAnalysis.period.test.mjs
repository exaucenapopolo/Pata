import test from 'node:test';
import assert from 'node:assert/strict';
import { buildCategorySpendingAnalysis } from '../src/lib/finance/categorySpendingAnalysis.mjs';

test('une semaine ne reprend pas les dépenses du reste du mois', () => {
  const result = buildCategorySpendingAnalysis({
    today: '2026-12-03', rangeStart: '2026-11-30', rangeEnd: '2026-12-06',
    expenses: [
      { date: '2026-11-29', amount: 900, categoryId: 'transport' },
      { date: '2026-11-30', amount: 100, categoryId: 'transport' },
      { date: '2026-12-03', amount: 200, categoryId: 'transport' },
      { date: '2026-12-07', amount: 500, categoryId: 'transport' },
    ],
    budgets: [
      { month: '2026-11', categoryId: 'transport', amount: 1000 },
      { month: '2026-12', categoryId: 'transport', amount: 2000 },
    ],
  });
  assert.equal(result.length, 1);
  assert.equal(result[0].total, 300);
  assert.equal(result[0].budget, 3000);
});

test('un mois passé affiche les dépenses de ce mois sans projection courante', () => {
  const result = buildCategorySpendingAnalysis({
    today: '2026-12-03', rangeStart: '2026-10-01', rangeEnd: '2026-10-31',
    expenses: [
      { date: '2026-09-30', amount: 900, categoryId: 'food' },
      { date: '2026-10-02', amount: 150, categoryId: 'food' },
      { date: '2026-10-20', amount: 350, categoryId: 'food' },
      { date: '2026-11-02', amount: 800, categoryId: 'food' },
    ],
  });
  assert.equal(result.length, 1);
  assert.equal(result[0].total, 500);
  assert.equal(result[0].projected, null);
  assert.equal(result[0].projectionReliable, false);
});