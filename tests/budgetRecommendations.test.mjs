import test from 'node:test';
import assert from 'node:assert/strict';
import { buildBudgetRecommendations } from '../src/lib/finance/budgetRecommendations.mjs';

const categories = [
  { id: 'housing', label: 'Logement' },
  { id: 'food', label: 'Nourriture' },
  { id: 'transport', label: 'Transport' },
  { id: 'savings', label: 'Épargne' },
];

test('propose une répartition en pourcentages qui totalise exactement 100 %', () => {
  const rows = buildBudgetRecommendations({ baseAmount: 100000, categories, persona: 'employee' });
  assert.ok(rows.length > 0);
  assert.equal(rows.every((row) => row.calculationType === 'percentage' && row.frequency === 'monthly'), true);
  assert.ok(Math.abs(rows.reduce((sum, row) => sum + row.value, 0) - 100) < 1e-9);
  assert.equal(rows.reduce((sum, row) => sum + row.amount, 0) > 0, true);
});

test('prend en compte uniquement les dépenses de la source de revenu choisie', () => {
  const rows = buildBudgetRecommendations({
    baseAmount: 100000,
    categories,
    incomeSourceId: 'salary-1',
    expenses: [
      { categoryId: 'food', amount: 40000, incomeSourceId: 'salary-1', expenseType: 'consumption' },
      { categoryId: 'housing', amount: 90000, incomeSourceId: 'other-income', expenseType: 'consumption' },
      { categoryId: 'loan_given', amount: 20000, incomeSourceId: 'salary-1', expenseType: 'consumption' },
      { categoryId: 'transport', amount: 10000, incomeSourceId: 'salary-1', expenseType: 'project' },
    ],
  });
  const food = rows.find((row) => row.categoryId === 'food');
  const housing = rows.find((row) => row.categoryId === 'housing');
  assert.ok(food && housing);
  assert.ok(food.value > housing.value);
  assert.equal(rows.some((row) => row.categoryId === 'loan_given'), false);
});

test('utilise les repères du profil lorsque la source ne possède pas encore d’historique exploitable', () => {
  const rows = buildBudgetRecommendations({
    baseAmount: 50000,
    categories,
    incomeSourceId: 'salary-1',
    expenses: [{ categoryId: 'food', amount: 5000, incomeSourceId: 'other-income' }],
    persona: 'student',
  });
  assert.ok(Math.abs(rows.reduce((sum, row) => sum + row.value, 0) - 100) < 1e-9);
  assert.ok(rows.find((row) => row.categoryId === 'food').value > rows.find((row) => row.categoryId === 'housing').value);
});

test('refuse une base invalide ou des catégories financières exclues', () => {
  assert.deepEqual(buildBudgetRecommendations({ baseAmount: 0, categories }), []);
  assert.deepEqual(buildBudgetRecommendations({
    baseAmount: 100000,
    categories: [{ id: 'loan_given' }, { id: 'debt_repayment' }],
  }), []);
});

test('la répartition accepte les catégories personnalisées lorsqu’un historique existe', () => {
  const rows = buildBudgetRecommendations({
    baseAmount: 100000,
    categories: [{ id: 'food' }, { id: 'custom_rent' }],
    expenses: [{ categoryId: 'custom_rent', amount: 12000, expenseType: 'consumption' }],
  });
  assert.ok(Math.abs(rows.reduce((sum, row) => sum + row.value, 0) - 100) < 1e-9);
  assert.ok(rows.find((row) => row.categoryId === 'custom_rent').value > 0);
});
