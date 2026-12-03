import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const read = (file) => fs.readFileSync(path.join(process.cwd(), file), 'utf8');

test('la file financière possède un stockage IndexedDB distinct de Quick Capture', () => {
  const queue = read('src/lib/quickCapture/offlineQueue.mjs');
  assert.match(queue, /const DB_VERSION = 2/);
  assert.match(queue, /financial_operations/);
  assert.match(queue, /createIndex\('uid', 'uid'/);
  assert.match(queue, /enqueueOfflineFinancialOperation/);
  assert.match(queue, /listOfflineFinancialOperations/);
  assert.match(queue, /updateOfflineFinancialOperation/);
  assert.match(queue, /removeOfflineFinancialOperation/);
});

test('les dépenses simples utilisent une clé et une empreinte idempotentes', () => {
  const service = read('src/lib/firestore/expenses.js');
  assert.match(service, /getExpenseBatchIdempotencyKey/);
  assert.match(service, /getExpenseBatchFingerprint/);
  assert.match(service, /batchIdempotencyKey/);
  assert.match(service, /saveExpenseForLater/);
  assert.match(service, /navigator\.onLine/);
});

test('les revenus personnels réutilisent un identifiant stable accepté par le serveur', () => {
  const service = read('src/lib/firestore/incomes.js');
  assert.match(service, /quickCaptureId/);
  assert.match(service, /saveIncomeForLater/);
  assert.match(service, /navigator\.onLine/);
  const api = read('src/app/api/[...path]/route.js');
  assert.match(api, /sameQuickCapture/);
});

test('les hooks exposent les opérations locales en attente dans les listes', () => {
  const expenses = read('src/hooks/useExpenses.js');
  const incomes = read('src/hooks/useIncomes.js');
  assert.match(expenses, /listOfflineFinancialOperations/);
  assert.match(expenses, /offlinePending: true/);
  assert.match(incomes, /listOfflineFinancialOperations/);
  assert.match(incomes, /offlinePending: true/);
});

test('le gestionnaire reprend la synchronisation au retour réseau et conserve les erreurs', () => {
  const manager = read('src/components/OfflineFinancialSyncManager.jsx');
  assert.match(manager, /addEventListener\('online'/);
  assert.match(manager, /appStateChange/);
  assert.match(manager, /\/api\/expenses\/add/);
  assert.match(manager, /\/api\/incomes\/add/);
  assert.match(manager, /needs_attention/);
  assert.match(manager, /removeOfflineFinancialOperation/);
});
