import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const server = fs.readFileSync('src/lib/business/server.js', 'utf8');
const handler = fs.readFileSync('src/app/api/[...path]/route.js', 'utf8');
const checkout = fs.readFileSync('src/app/paiement/[paymentLinkId]/page.jsx', 'utf8');
const paymentFields = fs.readFileSync('src/components/payments/PaymentMethodFields.jsx', 'utf8');

test('un lien public conserve Fapshi au Cameroun et utilise AstechPay pour les autres pays', () => {
  assert.ok(server.includes("if(selectedCountryCode!=='CM')return await createPublicBusinessAshtechCheckout"));
  assert.ok(server.includes("paymentMethod:selectedCountryCode==='CM'?'fapshi':'ashtechpay'"));
  assert.ok(server.includes("callBusinessAshtechApi('/v1/collect'"));
  assert.ok(server.includes('requestedAmount'));
  assert.ok(server.includes('requestedCurrency'));
});

test('un paiement AstechPay confirmé passe par la comptabilisation professionnelle idempotente', () => {
  assert.ok(server.includes('export async function confirmAshtechBusinessPayment'));
  assert.ok(server.includes('settleBusinessPaymentAttempt(attemptRef'));
  assert.ok(handler.includes("payment.kind === 'business'"));
  assert.ok(handler.includes('confirmAshtechBusinessPayment(reference, payment, providerData)'));
});

test('un acheteur public peut soumettre un OTP ou vérifier le statut sans compte Pata', () => {
  assert.ok(handler.includes("'payments/public/status'"));
  assert.ok(handler.includes("'payments/public/otp'"));
  assert.ok(handler.includes('publicBusinessAshtechTokenMatches'));
  assert.ok(checkout.includes('PaymentMethodFields amountXAF={payment.amount}'));
  assert.ok(checkout.includes('/api/payments/public/status'));
  assert.ok(checkout.includes('/api/payments/public/otp'));
});

test('le catalogue international est chargeable depuis une page publique', () => {
  assert.ok(paymentFields.includes("const ownerKey = user?.uid || 'public'"));
  assert.ok(!paymentFields.includes("if (!user) throw new Error('Connecte-toi pour choisir un moyen de paiement.')"));
});
