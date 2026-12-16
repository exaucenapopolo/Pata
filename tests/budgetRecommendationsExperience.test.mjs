import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const budgetsPage = fs.readFileSync(new URL('../src/app/(app)/budgets/page.js', import.meta.url), 'utf8');
const incomePage = fs.readFileSync(new URL('../src/app/(app)/income/page.js', import.meta.url), 'utf8');

test('la création des enveloppes propose un plan en pourcentages par source de revenus', () => {
  assert.match(budgetsPage, /buildBudgetRecommendations\(/);
  assert.match(budgetsPage, /incomeSourceId: source\.id/);
  assert.match(budgetsPage, /Me proposer une répartition/);
  assert.match(budgetsPage, /calculationType: 'percentage'/);
  assert.match(budgetsPage, /formatCurrency\(perPeriodAmount\)/);
});

test('les prévisions dans Revenus proposent une répartition modifiable et affichent le montant calculé', () => {
  assert.match(incomePage, /buildBudgetRecommendations\(/);
  assert.match(incomePage, /suggestVitalForecast/);
  assert.match(incomePage, /vitalBudgetPersona/);
  assert.match(incomePage, /Proposer une répartition/);
  assert.match(incomePage, /formatCurrency\(perPeriodAmount\)/);
  assert.match(incomePage, /allCategories\.forEach\(\(category\) => \{/);
});
