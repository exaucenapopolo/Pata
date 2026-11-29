import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const read = (relativePath) => fs.readFileSync(path.join(process.cwd(), relativePath), 'utf8');
const server = read('src/lib/business/server.js');
const route = read('src/app/api/businesses/[businessId]/[...resource]/route.js');
const page = read('src/app/(app)/businesses/[businessId]/page.jsx');

const reserveStart = server.indexOf('export async function manageBusinessReserve');
const reserveEnd = server.indexOf('export async function transferPersonalIncomeToBusiness', reserveStart);
const reserveFunction = reserveStart >= 0 && reserveEnd > reserveStart
  ? server.slice(reserveStart, reserveEnd)
  : '';

test('le point d’entrée de la réserve est exporté et relié à la route entreprise', () => {
  assert.ok(reserveFunction.length > 0, 'manageBusinessReserve doit être exportée depuis server.js');
  assert.match(route, /manageBusinessReserve/);
  assert.match(route, /action === 'reserve'/);
  assert.match(page, /manageBusinessReserve\(businessId,\s*reserveForm\)/);
});

test('configurer la cible ne change ni la caisse ni les comptes', () => {
  assert.match(reserveFunction, /action === 'configure'/);
  assert.match(reserveFunction, /reserveTarget,/);
  assert.match(reserveFunction, /reservePercent,/);
  assert.doesNotMatch(reserveFunction, /cashBalance:\s*FieldValue\.increment/);
  assert.doesNotMatch(reserveFunction, /accountRef|accounts['"]\)/);
});

test('affecter à la réserve utilise le cash non protégé et ne crée pas de dépense', () => {
  assert.match(reserveFunction, /cashBalance\s*-\s*reserveBalance/);
  assert.match(reserveFunction, /amount > availableOutsideReserve/);
  assert.match(reserveFunction, /collection\('reserveMovements'\)/);
  assert.match(reserveFunction, /reserveBalance:\s*FieldValue\.increment\(action === 'allocate' \? amount : -amount\)/);
  assert.doesNotMatch(reserveFunction, /totalExpense|monthlySummaries|transactionRef/);
});

test('libérer une réserve ne dépasse jamais le montant déjà constitué', () => {
  assert.match(reserveFunction, /amount > reserveBalance/);
  assert.match(reserveFunction, /nextReserveBalance = reserveBalance - amount/);
});

test('les mouvements de réserve sont idempotents et soumis aux droits Premium', () => {
  assert.match(reserveFunction, /requestId/);
  assert.match(reserveFunction, /existingSnap\.exists/);
  assert.match(reserveFunction, /if \(existingSnap\.exists\)/);
  assert.match(reserveFunction, /duplicate = true/);
  assert.match(reserveFunction, /isPremium\(profileSnap\.data\(\) \|\| \{\}\)/);
});

test('le résumé renvoie les champs attendus par le panneau de réserve', () => {
  const overviewStart = server.indexOf('export async function getBusinessOverview');
  const overviewEnd = server.indexOf('export async function listBusinessTransactions', overviewStart);
  const overview = server.slice(overviewStart, overviewEnd);
  for (const field of ['reserveBalance', 'reserveTarget', 'reservePercent', 'availableOutsideReserve']) {
    assert.match(overview, new RegExp(field));
  }
});
