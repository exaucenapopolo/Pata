import test from 'node:test';
import assert from 'node:assert/strict';
import {
  calculateSasPayTierFee,
  findSasPayTier,
  formatSasPayMoney,
  grossUpSasPayAmount,
  normalizeSasPayStatus,
  quoteSasPayPayin,
  quoteSasPayPayout,
  resolvePataPaymentProvider,
  verifySasPayWebhookSignature,
} from '../src/lib/payments/saspay.mjs';
import { createHmac } from 'node:crypto';

const samplePayin = {
  available: true,
  tiers: [{ min_amount: '0.00', max_amount: '500000.00', percent: '2.500', fixed: '0.00', floor_amount: '50.00', cap_amount: null, fee_charge_mode: 'ADD_ON' }],
};
const samplePayout = {
  available: true,
  tiers: [{ min_amount: '0.00', max_amount: '500000.00', percent: '1.800', fixed: '0.00', floor_amount: null, cap_amount: '5000.00', fee_charge_mode: 'DEDUCTED' }],
};

test('les tarifs calculent pourcentage, frais fixes, plancher et plafond', () => {
  assert.equal(calculateSasPayTierFee(1000, samplePayin.tiers[0]), 50);
  assert.equal(calculateSasPayTierFee(10000, samplePayin.tiers[0]), 250);
  assert.equal(calculateSasPayTierFee(1000, { percent: '1', fixed: '10', floor_amount: null, cap_amount: '15' }), 15);
  assert.equal(formatSasPayMoney(2500), '2500.00');
});

test('le tarif applicable est choisi à partir des bornes de chaque tranche', () => {
  assert.equal(findSasPayTier({ available: true, tiers: [
    { min_amount: '0', max_amount: '9999.99' },
    { min_amount: '10000', max_amount: null },
  ] }, 10000).min_amount, '10000');
});

test('ADD_ON affiche les frais en plus du montant net à recevoir', () => {
  const quote = quoteSasPayPayin(10000, samplePayin);
  assert.deepEqual(
    { mode: quote.mode, requestAmount: quote.requestAmount, providerFee: quote.providerFee, chargedAmount: quote.chargedAmount, receivedAmount: quote.receivedAmount },
    { mode: 'ADD_ON', requestAmount: 10000, providerFee: 250, chargedAmount: 10250, receivedAmount: 10000 }
  );
});

test('DEDUCTED augmente le montant de demande pour que le bénéficiaire reçoive le net complet', () => {
  const requested = grossUpSasPayAmount(10000, samplePayout);
  const quote = quoteSasPayPayout(10000, samplePayout);
  assert.ok(requested > 10000);
  assert.ok(quote.requestAmount - quote.providerFee >= 10000);
  assert.ok(quote.merchantDebit >= 10000);
  assert.equal(quote.recipientAmount, quote.requestAmount - quote.providerFee);
});

test('les prestataires sont choisis automatiquement selon le pays', () => {
  assert.equal(resolvePataPaymentProvider('CM'), 'FAPSHI');
  assert.equal(resolvePataPaymentProvider('BF'), 'ASHTECH');
  assert.equal(resolvePataPaymentProvider('NE'), 'ASHTECH');
  assert.equal(resolvePataPaymentProvider('CI'), 'SASPAY');
});

test('les statuts sont normalisés sans créditer les paiements en attente', () => {
  assert.equal(normalizeSasPayStatus('SUCCESS'), 'CONFIRMED');
  assert.equal(normalizeSasPayStatus('pending'), 'PENDING');
  assert.equal(normalizeSasPayStatus('cancelled'), 'CANCELLED');
  assert.equal(normalizeSasPayStatus('expired'), 'EXPIRED');
  assert.equal(normalizeSasPayStatus('FALEID'), 'FAILED');
  assert.equal(normalizeSasPayStatus('in progress'), 'PROCESSING');
  assert.equal(normalizeSasPayStatus('vendor_unknown'), 'UNKNOWN');
});

test('la signature webhook est vérifiée sur timestamp + corps brut avec fenêtre de cinq minutes', () => {
  const secret = 'test-secret';
  const timestamp = String(Math.floor(Date.now() / 1000));
  const rawBody = JSON.stringify({ event: 'transaction.success', data: { id: 'txn-1' } });
  const signature = createHmac('sha256', secret).update(timestamp + '.' + rawBody).digest('hex');
  assert.equal(verifySasPayWebhookSignature({ rawBody, timestamp, signature, secret }), true);
  assert.equal(verifySasPayWebhookSignature({ rawBody: rawBody + ' ', timestamp, signature, secret }), false);
  assert.equal(verifySasPayWebhookSignature({ rawBody, timestamp: String(Number(timestamp) - 600), signature, secret }), false);
});


test('un gross-up qui franchit une tranche applique le mode de la tranche finale pour un encaissement', () => {
  const pricing = { available: true, tiers: [
    { min_amount: '0.01', max_amount: '99.99', percent: '10', fixed: '0', fee_charge_mode: 'DEDUCTED' },
    { min_amount: '100', max_amount: null, percent: '0', fixed: '5', fee_charge_mode: 'ADD_ON' },
  ] };
  const quote = quoteSasPayPayin(95, pricing);
  assert.equal(quote.mode, 'ADD_ON');
  assert.ok(quote.requestAmount >= 100);
  assert.equal(quote.providerFee, 5);
  assert.equal(quote.chargedAmount, quote.requestAmount + quote.providerFee);
  assert.equal(quote.receivedAmount, quote.requestAmount);
  assert.ok(quote.receivedAmount >= 95);
});

test('un gross-up qui franchit une tranche applique le mode de la tranche finale pour un retrait', () => {
  const pricing = { available: true, tiers: [
    { min_amount: '0.01', max_amount: '99.99', percent: '10', fixed: '0', fee_charge_mode: 'DEDUCTED' },
    { min_amount: '100', max_amount: null, percent: '0', fixed: '5', fee_charge_mode: 'ADD_ON' },
  ] };
  const quote = quoteSasPayPayout(95, pricing);
  assert.equal(quote.mode, 'ADD_ON');
  assert.ok(quote.requestAmount >= 100);
  assert.equal(quote.providerFee, 5);
  assert.equal(quote.recipientAmount, quote.requestAmount);
  assert.equal(quote.merchantDebit, quote.requestAmount + quote.providerFee);
  assert.ok(quote.recipientAmount >= 95);
});
