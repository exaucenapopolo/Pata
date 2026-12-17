import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const wallet = fs.readFileSync('src/app/(app)/wallet/page.js', 'utf8');
const api = fs.readFileSync('src/app/api/[...path]/route.js', 'utf8');
const inbox = fs.readFileSync('src/components/admin/AdminSupportInbox.jsx', 'utf8');
const policy = fs.readFileSync('src/lib/support/policy.mjs', 'utf8');

test('le signalement portefeuille limite les captures à deux et les envoie sur Cloudinary', () => {
  assert.match(wallet, /claimFiles\.slice\(0,\s*2\)/);
  assert.match(wallet, /form\.append\('folder',\s*'pata\/support'\)/);
  assert.match(wallet, /CLOUDINARY_UPLOAD_PRESET/);
  assert.match(wallet, /CLOUDINARY_CLOUD_NAME/);
  assert.match(wallet, /res\.cloudinary\.com/);
  assert.match(wallet, /claimFiles\.length\}\/2/);
});

test('le signalement transmet la transaction et le compte connecté au système de support', () => {
  assert.match(wallet, /fetch\('\/api\/support\/messages'/);
  assert.match(wallet, /category:\s*'payment_claim'/);
  assert.match(wallet, /paymentClaim:\s*\{/);
  assert.match(wallet, /user\?\.email/);
  assert.match(wallet, /reference:\s*claimFor\.id/);
  assert.match(wallet, /tel:\+14236752034/);
});

test('le serveur vérifie la propriété de la transaction et refuse plus de deux captures', () => {
  assert.match(api, /body\.category === 'payment_claim'/);
  assert.match(api, /depositSnap\.data\(\)\?\.userId !== decoded\.uid/);
  assert.match(api, /attachments\.length > 2/);
  assert.match(api, /isPaymentClaimableStatus\(canonicalStatus\)/);
});

test('les décisions de support sont protégées, persistées et envoyées par e-mail et notification', () => {
  assert.match(api, /async function handleSupportPaymentClaimDecision/);
  assert.match(api, /getSupportStaffContext\(decoded\)/);
  assert.match(api, /paymentClaim:\s*nextClaim/);
  assert.match(api, /persistSupportNotification\(userRef/);
  assert.match(api, /sendPataEmail\(\{/);
  assert.match(api, /pata-payment-claim-decision-/);
  assert.match(api, /support\/payment-claim\/decision/);
});

test('l’administration expose une file de réclamations avec acceptation et refus', () => {
  assert.match(inbox, /\['claims',\s*'Réclamations'\]/);
  assert.match(inbox, /Réclamation de paiement/);
  assert.match(inbox, /decidePaymentClaim\('accepted'\)/);
  assert.match(inbox, /decidePaymentClaim\('rejected'\)/);
  assert.match(inbox, /support\/payment-claim\/decision/);
});

test('les pièces jointes support valident les URL Cloudinary et limitent le format', () => {
  assert.match(policy, /SUPPORT_ATTACHMENT_MAX_COUNT = 5/);
  assert.match(policy, /res\.cloudinary\.com/);
  assert.match(policy, /pata\/support/);
});


test('un webhook Fapshi tardif ne réactive pas une transaction déjà définitive', () => {
  assert.match(api, /\(!depDoc\.exists \|\| isTerminalPaymentStatus\(depDoc\.data\(\)\?\.status\)\)/);
  assert.match(api, /if \(!fresh\.exists \|\| isTerminalPaymentStatus\(fresh\.data\(\)\?\.status\)\) return;/);
});

test('SasPay exige la vérification distante avant de créditer une réponse de création réussie', () => {
  assert.match(api, /status: status === 'CONFIRMED' \|\| isFailedPaymentStatus\(status\) \? 'PENDING' : status/);
  assert.match(api, /callSasPayApi\('\/payments\/' \+ encodeURIComponent\(String\(data\.id\)\) \+ '\/verify\/'\)/);
  assert.match(api, /const applied = await applySasPayPayment\(reference, verified\)/);
});


test('le portefeuille affiche les décisions et le message envoyé par le support', () => {
  assert.match(wallet, /Messages du support/);
  assert.match(wallet, /fetch\('\/api\/support\/conversations\?limit=50'/);
  assert.match(wallet, /claim\.decisionMessage/);
  assert.match(wallet, /Voir toute la conversation/);
});
