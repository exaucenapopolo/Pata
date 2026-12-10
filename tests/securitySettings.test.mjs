import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (path) => readFileSync(new URL('../' + path, import.meta.url), 'utf8');

test('la désactivation du PIN exige et vérifie le PIN actuel côté serveur', () => {
  const route = read('src/app/api/[...path]/route.js');
  const start = route.indexOf('async function handlePinDisable(request)');
  const end = route.indexOf('async function handlePinVerify(request)', start);
  assert.ok(start >= 0 && end > start, 'handler de désactivation présent');
  const handler = route.slice(start, end);
  assert.ok(handler.includes('checkPinHash(currentPin, current)'));
  assert.ok(handler.includes('await ref.delete()'));
  assert.ok(handler.includes('pinEnabled: false'));
  assert.ok(handler.includes('failedAttempts'));
  assert.ok(route.includes("'security/pin/disable': { POST: handlePinDisable }"));
});

test('les paramètres demandent une confirmation avant la désactivation du PIN', () => {
  const ui = read('src/components/security/PinSecuritySettings.jsx');
  assert.ok(ui.includes("call(user, 'security/pin/disable', { currentPin: disablePin })"));
  assert.ok(ui.includes('Confirme ton code PIN actuel'));
  assert.ok(ui.includes('Confirmer et désactiver'));
  assert.ok(ui.includes("new Event('pata:pin-updated')"));
});

test('la biométrie Android exige une authentification pour désactiver la protection', () => {
  const plugin = read('native/android/com/pata/app/PataSecurityPlugin.java');
  assert.ok(plugin.includes('BiometricPrompt'));
  assert.ok(plugin.includes('onAuthenticationSucceeded'));
  assert.ok(plugin.includes('prompt.authenticate(promptInfo)'));
  assert.ok(plugin.includes('saveState(call, false, status)'));
  assert.ok(plugin.includes('setAllowedAuthenticators(AUTHENTICATORS)'));
  const activity = read('native/android/com/pata/app/MainActivity.java');
  assert.ok(activity.includes('registerPlugin(PataSecurityPlugin.class)'));
  assert.match(activity, /public void onResume\(\)/);
  assert.match(activity, /public void onPause\(\)/);
  const prepare = read('native/android/prepare-android.mjs');
  assert.ok(prepare.includes("'PataSecurityPlugin.java'"));
  assert.ok(prepare.includes('androidx.biometric:biometric'));
});

test('le tableau de bord clair privilégie une surface blanche plutôt qu’un grand aplat vert', () => {
  const dashboard = read('src/app/(app)/dashboard/page.js');
  assert.ok(dashboard.includes('bg-white/80 p-5 text-slate-900'));
  assert.ok(!dashboard.includes('bg-gradient-to-br from-[#075b43]'));
});
