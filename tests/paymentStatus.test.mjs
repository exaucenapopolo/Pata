import test from 'node:test';
import assert from 'node:assert/strict';
import {
  isFailedPaymentStatus,
  isTerminalPaymentStatus,
  normalizePaymentStatus,
  readProviderPaymentStatus,
} from '../src/lib/payments/paymentStatus.mjs';

test('normalise les réussites en français et en anglais, sans tenir compte de la casse', () => {
  for (const value of ['SUCCESS', 'successful', 'Succeeded', 'COMPLETED', 'PAID', 'confirmed', 'RÉUSSI', 'payé', 'VALIDÉ']) {
    assert.equal(normalizePaymentStatus(value), 'CONFIRMED', value);
  }
});

test('distingue refus, échec, annulation et expiration', () => {
  for (const value of ['FAILED', 'fail', 'FALEID', 'failure', 'declined', 'REJECTED', 'REFUSÉ', 'ÉCHEC']) {
    assert.equal(normalizePaymentStatus(value), 'FAILED', value);
  }
  for (const value of ['CANCELLED', 'canceled', 'CANCELLED_BY_USER', 'ANNULÉ', 'ABANDONNÉ']) {
    assert.equal(normalizePaymentStatus(value), 'CANCELLED', value);
  }
  for (const value of ['EXPIRED', 'timeout', 'TIMED_OUT', 'EXPIRÉ']) {
    assert.equal(normalizePaymentStatus(value), 'EXPIRED', value);
  }
});

test('conserve les statuts intermédiaires distincts et ne transforme pas un statut inconnu en attente', () => {
  assert.equal(normalizePaymentStatus('PENDING'), 'PENDING');
  assert.equal(normalizePaymentStatus('PROCESSING'), 'PROCESSING');
  assert.equal(normalizePaymentStatus('OTP_REQUIRED'), 'OTP_REQUIRED');
  assert.equal(normalizePaymentStatus('RECONCILIATION_REQUIRED'), 'RECONCILIATION_REQUIRED');
  assert.equal(normalizePaymentStatus('PROVIDER_NEW_STATE_X'), 'UNKNOWN');
  assert.equal(normalizePaymentStatus('INITIATING'), 'PENDING');
  assert.equal(normalizePaymentStatus('transaction.failed'), 'FAILED');
  assert.equal(normalizePaymentStatus('payment.cancelled'), 'CANCELLED');
  assert.equal(normalizePaymentStatus('transaction.expired'), 'EXPIRED');
  assert.equal(normalizePaymentStatus(''), 'UNKNOWN');
});

test('lit les différents champs de statut d’une réponse API imbriquée', () => {
  assert.equal(readProviderPaymentStatus({ data: { payment_status: 'CANCELLED' } }), 'CANCELLED');
  assert.equal(readProviderPaymentStatus({ transactionStatus: 'SUCCESSFUL' }), 'CONFIRMED');
  assert.equal(readProviderPaymentStatus({ event: 'payment.success' }), 'CONFIRMED');
  assert.equal(readProviderPaymentStatus({ event: 'payment.failed' }), 'FAILED');
  assert.equal(readProviderPaymentStatus({ status: 'vendor_extension', state: 'PROCESSING' }), 'PROCESSING');
});

test('identifie les états finaux pour arrêter les vérifications répétées', () => {
  for (const value of ['CONFIRMED', 'FAILED', 'CANCELLED', 'EXPIRED', 'REFUNDED', 'REVERSED']) {
    assert.equal(isTerminalPaymentStatus(value), true, value);
  }
  assert.equal(isTerminalPaymentStatus('PENDING'), false);
  assert.equal(isFailedPaymentStatus('CANCELLED'), true);
  assert.equal(isFailedPaymentStatus('EXPIRED'), true);
  assert.equal(isFailedPaymentStatus('CONFIRMED'), false);
});
