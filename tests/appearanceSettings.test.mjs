import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (path) => readFileSync(new URL('../' + path, import.meta.url), 'utf8');

test('les réglages exposent six fonds et sept polices avec aperçu immédiat', () => {
  const component = read('src/components/AppearanceSettings.jsx');
  for (const option of ['sage', 'paper', 'mist', 'grid', 'dots', 'lavender']) {
    assert.match(component, new RegExp("id: '" + option + "'"));
  }
  for (const option of ['inter', 'dm-sans', 'manrope', 'nunito', 'lato', 'source-sans', 'caveat']) {
    assert.match(component, new RegExp("id: '" + option + "'"));
  }
  assert.match(component, /applyAppearance\\(background, font\\)/);
  assert.match(component, /aria-pressed=\\{selected\\}/);
});

test('les choix de fond et de police sont persistés dans le profil', () => {
  const component = read('src/components/AppearanceSettings.jsx');
  assert.match(component, /await save\\(\\{ backgroundStyle: background, fontStyle: font \\}\\)/);
  assert.match(component, /savedSettingsRef\\.current = next/);
  const layout = read('src/app/(app)/AppLayoutClient.jsx');
  assert.match(layout, /root\\.dataset\\.pataBackground = background/);
  assert.match(layout, /root\\.dataset\\.pataFont/);
  const css = read('src/app/globals.css');
  assert.match(css, /html\\[data-pata-background="lavender"\\] \\.pata-app-shell/);
});

test('la page Paramètres donne accès aux choix d’apparence et à la sécurité', () => {
  const page = read('src/app/(app)/settings/page.js');
  assert.match(page, /<AppearanceSettings/);
  assert.match(page, /setActivePanel\\('appearance'\\)/);
  assert.match(page, /setActivePanel\\('security'\\)/);
  const lock = read('src/components/security/DeviceUnlockSettings.jsx');
  assert.match(lock, /Disponible uniquement dans l’application Android/);
  const pin = read('src/components/security/PinSecuritySettings.jsx');
  assert.match(pin, /10 minutes/);
});
