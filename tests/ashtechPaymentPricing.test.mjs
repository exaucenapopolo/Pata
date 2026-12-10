import test from 'node:test';
import assert from 'node:assert/strict';
import {
  calculateLocalPaymentAmount,
  calculateServiceFee,
  PAYMENT_SERVICE_FEE_RATE,
} from '../src/lib/payments/ashtechPricing.mjs';

test('le taux de service Pata reste fixé à 5 %', () => {
  assert.equal(PAYMENT_SERVICE_FEE_RATE, 0.05);
  assert.equal(calculateServiceFee(1000), 50);
  assert.equal(calculateServiceFee(100), 5);
  assert.equal(calculateServiceFee(1), 0);
});

test('la conversion multiplie le montant XAF par les unités locales pour un XAF', () => {
  assert.equal(calculateLocalPaymentAmount(10000, 0.0016), 16);
  assert.equal(calculateLocalPaymentAmount(2500, 1), 2500);
  assert.equal(calculateLocalPaymentAmount(500, 1.5), 750);
});

test('les montants et taux invalides sont refusés', () => {
  assert.throws(() => calculateServiceFee(-1), RangeError);
  assert.throws(() => calculateServiceFee(10.5), RangeError);
  assert.throws(() => calculateLocalPaymentAmount(0, 1), RangeError);
  assert.throws(() => calculateLocalPaymentAmount(100, 0), RangeError);
  assert.throws(() => calculateLocalPaymentAmount(100, Infinity), RangeError);
});
