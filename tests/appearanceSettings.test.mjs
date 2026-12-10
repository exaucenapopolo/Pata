import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (path) => readFileSync(new URL('../' + path, import.meta.url), 'utf8');

test('les réglages exposent six fonds et sept polices avec aperçu immédiat', () => {
  const component = read('src/components/AppearanceSettings.jsx');
  for (const option of ['sage', 'paper', 'mist', 'grid', 'dots', 'lavender']) {
    assert.ok(component.includes("id: '" + option + "'"), 'fond manquant : ' + option);
  }
  for (const option of ['inter', 'dm-sans', 'manrope', 'nunito', 'lato', 'source-sans', 'caveat']) {
    assert.ok(component.includes("id: '" + option + "'"), 'police manquante : ' + option);
  }
  assert.ok(component.includes('applyAppearance(background, font)'));
  assert.ok(component.includes('aria-pressed={selected}'));
});

test('les choix de fond et de police sont persistés dans le profil', () => {
  const component = read('src/components/AppearanceSettings.jsx');
  assert.ok(component.includes("save({ [key]: value })"));
  assert.ok(component.includes('Enregistrement automatique'));
  assert.ok(!component.includes('Enregistrer les fonds et la police'));
  assert.ok(component.includes("save({ [key]: value })"));
  assert.ok(component.includes('Enregistrement automatique'));
  assert.ok(!component.includes('Enregistrer les fonds et la police'));
  const layout = read('src/app/(app)/AppLayoutClient.jsx');
  assert.ok(layout.includes('root.dataset.pataBackground = background'));
  assert.ok(layout.includes('root.dataset.pataFont'));
  const css = read('src/app/globals.css');
  assert.ok(css.includes('html[data-pata-background="lavender"] .pata-app-shell'));
  const visual = read('src/app/theme-overrides.css');
  assert.ok(visual.includes('.pata-surface-card'));
  assert.ok(visual.includes('rgba(255,255,255,.76)'));
});

test('la page Paramètres donne accès aux choix d’apparence et à la sécurité', () => {
  const page = read('src/app/(app)/settings/page.js');
  assert.ok(page.includes('<AppearanceSettings'));
  assert.ok(page.includes("setActivePanel('appearance')"));
  assert.ok(page.includes("setActivePanel('security')"));
  const lock = read('src/components/security/DeviceUnlockSettings.jsx');
  assert.ok(lock.includes('application Android installée'));
  const pin = read('src/components/security/PinSecuritySettings.jsx');
  assert.ok(pin.includes('10 minutes'));
});

test('Firestore autorise uniquement les valeurs prévues pour le fond et la police', () => {
  const rules = read('firestore.rules');
  assert.ok(rules.includes("'theme', 'backgroundStyle', 'fontStyle'"));
  for (const option of ['sage', 'paper', 'mist', 'grid', 'dots', 'lavender']) {
    assert.ok(rules.includes("'" + option + "'"), 'fond absent des règles : ' + option);
  }
  for (const option of ['inter', 'dm-sans', 'manrope', 'nunito', 'lato', 'source-sans', 'caveat']) {
    assert.ok(rules.includes("'" + option + "'"), 'police absente des règles : ' + option);
  }
});
