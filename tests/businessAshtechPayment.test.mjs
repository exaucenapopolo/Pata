import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const server = fs.readFileSync('src/lib/business/server.js', 'utf8');
const handler = fs.readFileSync('src/app/api/[...path]/route.js', 'utf8');
const checkout = fs.readFileSync('src/app/paiement/[paymentLinkId]/page.jsx', 'utf8');
const paymentFields = fs.readFileSync('src/components/payments/PaymentMethodFields.jsx', 'utf8');

test('un lien public conserve Fapshi au Cameroun et utilise AstechPay pour les autres pays', () => {
  assert.match(server, /selectedCountryCode!=='CM'\\)return await createPublicBusinessAshtechCheckout/);
  assert.match(server, /paymentMethod:selectedCountryCode==='CM'\\?'fapshi':'ashtechpay'/);
  assert.match(server, /\\/v1\\/collect/);
  assert.match(server, /requestedAmount/);
  assert.match(server, /requestedCurrency/);
});

test('un paiement AstechPay confirmé passe par la comptabilisation professionnelle idempotente', () => {
  assert.match(server, /export async function confirmAshtechBusinessPayment/);
  assert.match(server, /settleBusinessPaymentAttempt\\(attemptRef/);
  assert.match(handler, /payment\\.kind === 'business'/);
  assert.match(handler, /confirmAshtechBusinessPayment\\(reference, payment, providerData\\)/);
});

test('un acheteur public peut soumettre un OTP ou vérifier le statut sans compte Pata', () => {
  assert.match(handler, /payments\\/public\\/status/);
  assert.match(handler, /payments\\/public\\/otp/);
  assert.match(handler, /publicBusinessAshtechTokenMatches/);
  assert.match(checkout, /PaymentMethodFields amountXAF=\\{payment\\.amount\\}/);
  assert.match(checkout, /\\/api\\/payments\\/public\\/status/);
  assert.match(checkout, /\\/api\\/payments\\/public\\/otp/);
});

test('le catalogue international est chargeable depuis une page publique', () => {
  assert.match(paymentFields, /const ownerKey = user\\?\\.uid \\|\\| 'public'/);
  assert.doesNotMatch(paymentFields, /if \\(!user\\) throw new Error\\('Connecte-toi/);
});
