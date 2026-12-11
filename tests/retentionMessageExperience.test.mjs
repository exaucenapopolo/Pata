import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const read = (file) => fs.readFileSync(new URL('../' + file, import.meta.url), 'utf8');

test('les notifications programmées partagent un délai global anti-rafale', () => {
  const route = read('src/app/api/[...path]/route.js');
  assert.match(route, /SCHEDULED_PUSH_MIN_GAP_MS = 30 \* 60 \* 1000/);
  assert.match(route, /reserveScheduledPushSlot\(userRef\)/);
  assert.match(route, /lastScheduledRetentionPushAt/);
  assert.match(route, /scheduledRetentionPushReservationId/);
  assert.match(route, /__scheduledNotificationPushBlocked/);
});

test('les e-mails de secours sont enrichis et distincts du contenu push', () => {
  const email = read('src/lib/email/resend.js');
  assert.match(email, /Ce que tu peux faire/);
  assert.match(email, /Prends le temps de vérifier les données/);
  assert.match(email, /Voir les détails dans Pata/);
  assert.match(email, /Accès rapides/);
  assert.match(email, /new URL\(path, APP_URL\)/);
  assert.match(email, /Ce message est un point de repère/);
});

test('les relances inactives et Premium ne restent pas génériques', () => {
  const route = read('src/app/api/[...path]/route.js');
  const engine = read('src/lib/notifications/retentionEngine.mjs');
  assert.match(route, /getPremiumFeatureHighlight\(today\)/);
  assert.match(route, /getInactiveFinancialAdvice\(today\)/);
  assert.match(engine, /PREMIUM_FEATURE_HIGHLIGHTS/);
  assert.match(engine, /INACTIVE_FINANCIAL_ADVICE/);
  assert.doesNotMatch(route, /Découvre ce que Pata Premium peut t’apporter/);
});
