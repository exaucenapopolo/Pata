import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const dashboard = fs.readFileSync(new URL('../src/app/(app)/dashboard/page.js', import.meta.url), 'utf8');

test('le tableau de bord réutilise le calcul partagé des soldes de la page Revenus', () => {
  assert.match(dashboard, /import \{ isIncomeCountedAsSource, sumAvailableIncomeBalances \} from '@\/lib\/finance\/incomeBalances\.mjs';/);
  assert.match(dashboard, /const confirmedIncomes = useMemo\(\(\) => incomes\.filter\(\(income\) => income\.offlinePending !== true\), \[incomes\]\);/);
  assert.match(dashboard, /const confirmedExpenses = useMemo\(\(\) => expenses\.filter\(\(expense\) => expense\.offlinePending !== true\), \[expenses\]\);/);
  assert.match(dashboard, /const periodIncomes = useMemo\([\s\S]*?confirmedIncomes\.filter/);
  assert.match(dashboard, /const periodExpenses = useMemo\([\s\S]*?confirmedExpenses\.filter/);
  assert.match(dashboard, /const periodIncomeSources = useMemo\(\(\) => periodIncomes\.filter\(/);
  assert.match(dashboard, /income\.flowType !== 'repayment_received'/);
  assert.match(dashboard, /income\.categoryId !== 'debt_repayment_received'/);
  assert.match(dashboard, /sumAvailableIncomeBalances\(periodIncomeSources, balancesReady\)/);
  assert.match(dashboard, /globalBalance == null \? '—' : formatCurrency\(globalBalance\)/);
  assert.match(dashboard, /Disponible \(dettes incluses\)/);
  assert.doesNotMatch(dashboard, /formatCurrency\(periodIncomeTotal - periodExpenseTotal\)/);
  assert.match(dashboard, /grid grid-cols-3 gap-2 border-t border-white\/15 pt-3/);
  assert.doesNotMatch(dashboard, /Solde actuel/);
});
