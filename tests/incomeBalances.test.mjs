import test from 'node:test';
import assert from 'node:assert/strict';
import { sumIncomeSpendTotals, isIncomeCountedAsSource, isIncomeVisibleInIncomeList, sumAvailableIncomeBalances } from '../src/lib/finance/incomeBalances.mjs';
import { allocateLegacyLoanFunding } from '../src/lib/finance/legacyLoanAllocation.mjs';
import { calculateDebtSettlementProjection } from '../src/lib/finance/debtSettlementForecast.mjs';

test('additionne les dépenses réparties sur plusieurs lignes par revenu', () => {
  const totals = sumIncomeSpendTotals(['salary', 'side'], [
    { incomeSourceId: 'salary', amount: 25000 },
    { incomeSourceId: 'side', amount: 12000 },
    { incomeSourceId: 'salary', amount: 15000 },
    { incomeSourceId: 'other', amount: 9000 },
  ]);
  assert.deepEqual(totals, [
    { incomeId: 'salary', spent: 40000 },
    { incomeId: 'side', spent: 12000 },
  ]);
});

test('retourne zéro sans dépense et ignore les montants invalides', () => {
  const totals = sumIncomeSpendTotals(['unused', 'salary'], [
    { incomeSourceId: 'salary', amount: 1000 },
    { incomeSourceId: 'salary', amount: 'not-a-number' },
    { incomeSourceId: 'salary', amount: -300 },
  ]);
  assert.deepEqual(totals, [
    { incomeId: 'unused', spent: 0 },
    { incomeId: 'salary', spent: 1000 },
  ]);
});

test('supprime les identifiants invalides et les doublons', () => {
  const totals = sumIncomeSpendTotals(['salary', 'salary', '', 'bad/id'], []);
  assert.deepEqual(totals, [{ incomeId: 'salary', spent: 0 }]);
});

test('les emprunts en argent sont inclus dans les revenus encaissés, sans inclure les achats à crédit', () => {
  assert.equal(isIncomeCountedAsSource({ flowType: 'debt_borrowed', neutralFlow: true, availableAsFunding: true }), true);
  assert.equal(isIncomeCountedAsSource({ flowType: 'debt_borrowed', neutralFlow: false, availableAsFunding: false }), false);
  assert.equal(isIncomeCountedAsSource({ categoryId: 'debt_borrowed', availableAsFunding: true }), true);
  assert.equal(isIncomeCountedAsSource({ flowType: 'cash_withdrawal', cashPocket: true, neutralFlow: true }), false);
  assert.equal(isIncomeCountedAsSource({ flowType: 'normal', neutralFlow: false }), true);
});


test('le disponible réutilise les soldes vérifiés des sources de revenus, comme la page Revenus', () => {
  const incomes = [
    { amount: 50000, remaining: 35000, balanceAvailable: true, flowType: 'normal' },
    { amount: 30000, remaining: 25000, balanceAvailable: true, flowType: 'debt_borrowed', availableAsFunding: true, neutralFlow: true },
    { amount: 10000, remaining: 10000, balanceAvailable: true, flowType: 'debt_borrowed', availableAsFunding: false, neutralFlow: true },
    { amount: 5000, remaining: 5000, balanceAvailable: true, flowType: 'repayment_received' },
    { amount: 4000, remaining: 4000, balanceAvailable: true, categoryId: 'debt_repayment_received' },
    { amount: 2000, remaining: 2000, balanceAvailable: true, cashPocket: true },
    { amount: 1000, remaining: 0, balanceAvailable: true, isExhausted: true, flowType: 'normal' },
  ];

  assert.equal(sumAvailableIncomeBalances(incomes, true), 60000);
});

test('le disponible reste indisponible tant qu’un solde de revenu n’est pas vérifié', () => {
  assert.equal(sumAvailableIncomeBalances([
    { remaining: 5000, balanceAvailable: true, flowType: 'normal' },
    { remaining: null, balanceAvailable: false, flowType: 'normal' },
  ], true), null);
  assert.equal(sumAvailableIncomeBalances([
    { remaining: 5000, balanceAvailable: true, flowType: 'normal' },
  ], false), null);
});

test('le disponible vaut zéro lorsqu’aucune source encaissée ne reste disponible', () => {
  assert.equal(sumAvailableIncomeBalances([
    { remaining: 0, balanceAvailable: true, isExhausted: true, flowType: 'normal' },
    { remaining: 10000, balanceAvailable: true, flowType: 'debt_borrowed', availableAsFunding: false },
  ], true), 0);
});

test('un prêt accordé diminue le solde de sa source sans devenir une dépense budgétaire ordinaire', () => {
  const totals = sumIncomeSpendTotals(['salary'], [
    { incomeSourceId: 'salary', amount: 20000, flowType: 'normal', neutralFlow: false },
    { incomeSourceId: 'salary', amount: 15000, flowType: 'loan_given', categoryId: 'loan_given', neutralFlow: true },
  ]);
  assert.deepEqual(totals, [{ incomeId: 'salary', spent: 35000 }]);
});

test('un ancien prêt accordé de 5 000 FCFA ramène un disponible de 15 000 à 10 000', () => {
  const allocations = allocateLegacyLoanFunding({
    amount: 5000,
    date: '2026-12-01',
    incomeSourceId: 'all',
    incomeSourceName: 'Tous les revenus',
  }, [
    { id: 'salary', source: 'Salaire', amount: 20000, date: '2026-11-01' },
  ], { salary: 5000 });

  assert.deepEqual(allocations, [{
    incomeSourceId: 'salary',
    incomeSourceName: 'Salaire',
    amount: 5000,
  }]);

  const remaining = 20000 - 5000 - allocations.reduce((sum, item) => sum + item.amount, 0);
  assert.equal(remaining, 10000);
});

test('un ancien prêt garde sa source quand son nom correspond exactement à un revenu', () => {
  const allocations = allocateLegacyLoanFunding({
    amount: 3000,
    date: '2026-12-01',
    incomeSourceName: 'Salaire',
  }, [
    { id: 'salary', source: 'Salaire', amount: 12000, date: '2026-11-01' },
    { id: 'side', source: 'Ventes', amount: 7000, date: '2026-11-02' },
  ], { salary: 2000, side: 0 });

  assert.deepEqual(allocations, [{
    incomeSourceId: 'salary',
    incomeSourceName: 'Salaire',
    amount: 3000,
  }]);
});

test('projette le solde restant après le remboursement de toutes les dettes', () => {
  assert.deepEqual(calculateDebtSettlementProjection(80000, 55000), {
    availableBalance: 80000, amountToSettle: 55000, projectedRemaining: 25000, shortfall: 0, canCover: true,
  });
  assert.deepEqual(calculateDebtSettlementProjection(30000, 55000), {
    availableBalance: 30000, amountToSettle: 55000, projectedRemaining: -25000, shortfall: 25000, canCover: false,
  });
});

test('ne présente pas une prévision comme fiable tant que le solde des revenus n’est pas vérifié', () => {
  assert.equal(calculateDebtSettlementProjection(null, 5000).projectedRemaining, null);
  assert.equal(calculateDebtSettlementProjection(undefined, 5000).canCover, null);
});

test('les dettes prises en biens ou services ne sont pas des revenus affichés', () => {
  assert.equal(isIncomeVisibleInIncomeList({ flowType: 'debt_borrowed', availableAsFunding: false }), false);
  assert.equal(isIncomeVisibleInIncomeList({ categoryId: 'debt_borrowed', availableAsFunding: false }), false);
  assert.equal(isIncomeVisibleInIncomeList({ flowType: 'debt_borrowed', availableAsFunding: null }), false);
  assert.equal(isIncomeVisibleInIncomeList({ flowType: 'debt_borrowed', availableAsFunding: true }), true);
  assert.equal(isIncomeVisibleInIncomeList({ flowType: 'normal', amount: 5000 }), true);
});
