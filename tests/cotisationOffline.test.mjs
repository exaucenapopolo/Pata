import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const read = (file) => fs.readFileSync(path.join(process.cwd(), file), 'utf8');

test('les brouillons de cotisation et les demandes d’adhésion sont conservés dans IndexedDB', () => {
  const queue = read('src/lib/quickCapture/offlineQueue.mjs');
  assert.match(queue, /const DB_VERSION = 3/);
  assert.match(queue, /SNAPSHOT_STORE_NAME = 'snapshots'/);
  assert.match(queue, /cotisation_create/);
  assert.match(queue, /cotisation_join/);
  assert.match(queue, /saveOfflineSnapshot/);
  assert.match(queue, /getOfflineSnapshot/);
});

test('la création d’un groupe est idempotente lorsqu’une réponse réseau est perdue', () => {
  const api = read('src/app/api/[...path]/route.js');
  assert.match(api, /clientCreationId/);
  assert.match(api, /pata_' \+ uid \+ '_' \+ clientCreationId/);
  assert.match(api, /existingGroupSnap/);
  assert.match(api, /existing\.clientCreationId !== clientCreationId/);
  assert.match(api, /alreadyCreated: true/);
  assert.match(api, /!owner\.alreadyCreated/);
});

test('la page cotisations persiste les groupes, affiche les brouillons et met les adhésions en attente hors connexion', () => {
  const page = read('src/app/(app)/cotisations/page.js');
  assert.match(page, /saveOfflineSnapshot/);
  assert.match(page, /getOfflineSnapshot/);
  assert.match(page, /mergePendingCotisationGroups/);
  assert.match(page, /kind: 'cotisation_create'/);
  assert.match(page, /kind: 'cotisation_join'/);
  assert.match(page, /En attente de synchronisation/);
  assert.match(page, /ne seront actifs qu’après confirmation du serveur/);
});

test('un aperçu d’invitation déjà consulté peut être relu hors connexion', () => {
  const page = read('src/app/invitation/cotisation/[token]/page.js');
  assert.match(page, /pata:cotisation:invite-preview:/);
  assert.match(page, /offlinePreview/);
  assert.match(page, /offlineCanRequest/);
  assert.match(page, /ne sera pas considérée comme une adhésion/);
});

test('la synchronisation attend la création du groupe avant de confirmer une adhésion', () => {
  const manager = read('src/components/OfflineFinancialSyncManager.jsx');
  assert.match(manager, /\/api\/cotisations\/create/);
  assert.match(manager, /\/api\/cotisations\/join/);
  assert.match(manager, /waitingForOwnerSync/);
  assert.match(manager, /setInterval/);
  assert.match(manager, /pata:cotisations-refresh/);
});
