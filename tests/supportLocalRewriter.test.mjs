import test from 'node:test';
import assert from 'node:assert/strict';
import { reformulateSupportMessage, SUPPORT_REWRITE_OPTIONS } from '../src/lib/support/localRewriter.mjs';

test('la correction locale corrige des erreurs fréquentes et la ponctuation', () => {
  assert.equal(reformulateSupportMessage('sa va jai un probleme', 'correct'), 'Ça va j’ai un problème.');
});

test('les styles professionnel, chaleureux et simple produisent des variantes', () => {
  const source = 'Salut, ça marche on va vérifier ça.';
  assert.match(reformulateSupportMessage(source, 'professional'), /^Bonjour/);
  assert.match(reformulateSupportMessage(source, 'friendly'), /Merci pour votre confiance/);
  assert.match(reformulateSupportMessage('Nous devons procéder à la vérification ultérieurement', 'simple'), /faire la vérification plus tard/);
});

test('les variantes court et résumé réduisent la longueur', () => {
  const source = 'Premier point important. Deuxième point important. Troisième point important. '.repeat(8);
  assert.ok(reformulateSupportMessage(source, 'short').length < source.length);
  assert.ok(reformulateSupportMessage(source, 'summary').length < source.length);
});

test('les modes détaillé et promotionnel préservent les faits du brouillon', () => {
  const source = 'Votre demande est bien reçue.';
  assert.match(reformulateSupportMessage(source, 'detailed'), /Votre demande est bien reçue/);
  assert.match(reformulateSupportMessage(source, 'promotional'), /Votre demande est bien reçue/);
});

test('les styles disponibles sont explicites', () => {
  assert.deepEqual(SUPPORT_REWRITE_OPTIONS.map((option) => option.id), [
    'correct', 'professional', 'friendly', 'simple', 'short', 'detailed', 'promotional', 'summary',
  ]);
});
