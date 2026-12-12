import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { buildFapshiInitiatePayload } from '../src/lib/payments/fapshi.mjs';
import { calculateServiceFee } from '../src/lib/payments/ashtechPricing.mjs';

test('construit uniquement les champs documentés par Fapshi et une référence exploitable', () => {
  const payload = buildFapshiInitiatePayload({
    amount: 10506, email: 'client@example.com', userId: 'firebase:user/123',
    externalId: 'WALLET-1234', redirectUrl: 'https://www.pata-yam.site/wallet',
    message: 'Recharge portefeuille Pata',
  });
  assert.deepEqual(payload, {
    amount: 10506, userId: 'firebase_user_123', externalId: 'WALLET-1234',
    email: 'client@example.com', redirectUrl: 'https://www.pata-yam.site/wallet',
    message: 'Recharge portefeuille Pata',
  });
  assert.equal('redirect_url' in payload, false);
  assert.equal('webhook_url' in payload, false);
  assert.equal('currency' in payload, false);
});

test('refuse les montants sous le minimum Fapshi, non entiers et les identifiants vides', () => {
  assert.throws(() => buildFapshiInitiatePayload({ amount: 99, userId: 'u1', externalId: 'x1' }), RangeError);
  assert.throws(() => buildFapshiInitiatePayload({ amount: 100.5, userId: 'u1', externalId: 'x1' }), RangeError);
  assert.throws(() => buildFapshiInitiatePayload({ amount: 100, userId: '', externalId: 'x1' }));
  assert.throws(() => buildFapshiInitiatePayload({ amount: 100, userId: 'u1', externalId: '' }));
  assert.throws(() => buildFapshiInitiatePayload({ amount: 100, userId: 'u1', externalId: 'x1', redirectUrl: 'javascript:alert(1)' }));
});

test('le calcul du total Fapshi distingue la commission Pata et les frais Fapshi', () => {
  const net = 10000;
  const pataFee = calculateServiceFee(net, 0.02);
  const fapshiFee = Math.round((net + pataFee) * 0.03);
  assert.equal(pataFee, 200);
  assert.equal(fapshiFee, 306);
  assert.equal(net + pataFee + fapshiFee, 10506);
});

test('le point de réception Fapshi commun peut déléguer les abonnements Premium', () => {
  const route = fs.readFileSync('src/app/api/[...path]/route.js', 'utf8');
  assert.ok(route.includes("adminDb.collection('subscriptionPayments').doc(transId)"));
  assert.ok(route.includes('handleSubscriptionWebhook(new Request(request.url'));
});

test('les validations de retraits manuels demandent une référence de transfert et évitent les doubles clôtures', () => {
  const route = fs.readFileSync('src/app/api/[...path]/route.js', 'utf8');
  assert.ok(route.includes("current.status !== 'APPROVED_MANUAL' || current.payoutMode !== 'MANUAL'"));
  assert.ok(route.includes('manualReference.length < 4'));
  assert.ok(route.includes("if (current.status === 'PAID')"));
});
