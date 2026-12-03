import test from 'node:test';
import assert from 'node:assert/strict';
import { fitAssistantPrompt, getAssistantPromptLimit } from '../src/lib/ai/promptLimits.mjs';

test('les messages ordinaires respectent la limite de 1800 caractères', () => {
  const fitted = fitAssistantPrompt('A'.repeat(2200));
  assert.equal(fitted.limit, 1800);
  assert.equal(fitted.text.length, 1800);
  assert.equal(fitted.truncated, true);
});

test('les messages de document conservent leur limite de 5000 caractères', () => {
  const prompt = 'CONTENU DU DOCUMENT :' + 'D'.repeat(6000);
  const fitted = fitAssistantPrompt(prompt);
  assert.equal(getAssistantPromptLimit(prompt), 5000);
  assert.equal(fitted.text.length, 5000);
  assert.equal(fitted.truncated, true);
  assert.ok(fitted.text.includes('CONTENU DU DOCUMENT :'));
});

test('les messages courts restent identiques', () => {
  const prompt = 'Analyse mon budget de décembre.';
  const fitted = fitAssistantPrompt(prompt);
  assert.equal(fitted.text, prompt);
  assert.equal(fitted.truncated, false);
});