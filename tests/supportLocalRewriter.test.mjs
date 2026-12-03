import test from 'node:test';
import assert from 'node:assert/strict';
import { reformulateSupportMessage, SUPPORT_REWRITE_OPTIONS } from '../src/lib/support/localRewriter.mjs';

test('la correction locale corrige des erreurs fréquentes et la ponctuation', () => {
  assert.equal(reformulateSupportMessage('sa va jai un probleme', 'correct'), 'Ça va j’ai un problème.');
});

test('le style professionnel réécrit le ton familier et utilise le vouvoiement', () => {
  const source = 'Salut, tu peux m’envoyer ton reçu ? Je vais voir ça.';
  const result = reformulateSupportMessage(source, 'professional');
  assert.notEqual(result, source);
  assert.match(result, /^Bonjour,/);
  assert.match(result, /pourriez-vous me transmettre votre reçu/i);
  assert.match(result, /examiner|vérifier/i);
  assert.doesNotMatch(result, /\bton reçu\b|\btu peux\b/i);
});

test('le style professionnel transforme plusieurs réponses courtes courantes', () => {
  const examples = [
    ['Ça marche, je vais regarder ça.', /bien pris note|examiner|vérifier/i],
    ['Je sais pas.', /ne dispose pas de cette information/i],
    ['Attends un peu.', /patienter/i],
    ['Merci pour votre message.', /remercions/i],
  ];
  for (const [source, expected] of examples) {
    const result = reformulateSupportMessage(source, 'professional');
    assert.notEqual(result.toLocaleLowerCase('fr-FR'), source.toLocaleLowerCase('fr-FR'));
    assert.match(result, expected);
  }
});

test('les styles chaleureux et simple transforment le message au lieu de seulement ajouter une phrase', () => {
  const friendly = reformulateSupportMessage('Salut, tu peux patienter ? Pas de souci.', 'friendly');
  assert.match(friendly, /^Bonjour,/);
  assert.match(friendly, /vous pouvez patienter|merci de patienter/i);
  assert.doesNotMatch(friendly, /\btu peux\b/i);
  const simple = reformulateSupportMessage('Nous devons procéder à la vérification ultérieurement.', 'simple');
  assert.equal(simple, 'Nous devons faire la vérification plus tard.');
});

test('les styles court et résumé réduisent le contenu', () => {
  const source = 'Premier point important. Deuxième point important. Troisième point important. '.repeat(8);
  assert.ok(reformulateSupportMessage(source, 'short').length < source.length);
  assert.ok(reformulateSupportMessage(source, 'summary').length < source.length);
});

test('le style détaillé reformule une confirmation sans inventer de statut', () => {
  const result = reformulateSupportMessage('Votre demande est bien reçue.', 'detailed');
  assert.notEqual(result, 'Votre demande est bien reçue.');
  assert.match(result, /bonne réception de votre demande/i);
  assert.doesNotMatch(result, /demande résolue|paiement validé|remboursement effectué/i);
});

test('le style convaincant reste adapté au support sans fabriquer de promotion', () => {
  const result = reformulateSupportMessage('Vous pouvez nous contacter si vous voulez.', 'promotional');
  assert.notEqual(result, 'Vous pouvez nous contacter si vous voulez.');
  assert.match(result, /possibilité|disposition/i);
  assert.doesNotMatch(result, /réduction|offre exclusive|garanti|gratuit/i);
});

test('les styles disponibles restent explicites', () => {
  assert.deepEqual(SUPPORT_REWRITE_OPTIONS.map((option) => option.id), [
    'correct', 'professional', 'friendly', 'simple', 'short', 'detailed', 'promotional', 'summary',
  ]);
});
