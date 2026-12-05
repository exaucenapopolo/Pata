import test from 'node:test';
import assert from 'node:assert/strict';
import { allocateLegacyLoanFunding } from '../src/lib/finance/legacyLoanAllocation.mjs';

test('réaffecte un ancien prêt de 5 000 FCFA et ramène le disponible de 15 000 à 10 000', () => {
  const allocations = allocateLegacyLoanFunding({
    amount: 5000, date: '2026-12-01', incomeSourceId: 'all', incomeSourceName: 'Tous les revenus',
  }, [{ id: 'salary', source: 'Salaire', amount: 20000, date: '2026-11-01' }], { salary: 5000 });
  assert.deepEqual(allocations, [{ incomeSourceId: 'salary', incomeSourceName: 'Salaire', amount: 5000 }]);
  assert.equal(20000 - 5000 - allocations[0].amount, 10000);
});

test('conserve une source explicitement identifiable sur un ancien prêt', () => {
  const allocations = allocateLegacyLoanFunding({
    amount: 3000, date: '2026-12-01', incomeSourceName: 'Salaire',
  }, [
    { id: 'salary', source: 'Salaire', amount: 12000, date: '2026-11-01' },
    { id: 'side', source: 'Ventes', amount: 7000, date: '2026-11-02' },
  ], { salary: 2000, side: 0 });
  assert.deepEqual(allocations, [{ incomeSourceId: 'salary', incomeSourceName: 'Salaire', amount: 3000 }]);
});

test('répartit un prêt historique entre plusieurs sources', () => {
  const allocations = allocateLegacyLoanFunding({
    amount: 8000, date: '2026-12-01', incomeSourceName: 'Toutes les sources',
  }, [
    { id: 'salary', source: 'Salaire', amount: 12000, date: '2026-11-01' },
    { id: 'side', source: 'Ventes', amount: 10000, date: '2026-11-02' },
  ], { salary: 9000, side: 7000 });
  assert.equal(allocations.reduce((sum, item) => sum + item.amount, 0), 8000);
  assert.deepEqual(allocations.map((item) => item.incomeSourceId), ['side', 'salary']);
});
