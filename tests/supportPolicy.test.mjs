import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  SUPPORT_ADMIN_EMAIL,
  sanitizeSupportText,
  sanitizeSupportAttachments,
  buildSupportPreview,
  isSupportAdminEmail,
} from '../src/lib/support/policy.mjs';

const read = (file) => fs.readFileSync(file, 'utf8');

test('normalise les messages et retire les caractères nuls', () => {
  assert.equal(sanitizeSupportText('  Bonjour\u0000\r\nPata  '), 'Bonjour\nPata');
});

test('limite la taille des messages', () => {
  assert.equal(sanitizeSupportText('x'.repeat(5000)).length, 3000);
});

test('reconnaît uniquement le compte administrateur configuré', () => {
  assert.equal(SUPPORT_ADMIN_EMAIL, 'exaucenapopolo2@gmail.com');
  assert.equal(isSupportAdminEmail(' EXAUCENAPOPOLO2@gmail.com '), true);
  assert.equal(isSupportAdminEmail('autre@example.com'), false);
});

test('accepte une pièce jointe Cloudinary de support et n’en conserve que les métadonnées utiles', () => {
  const files = sanitizeSupportAttachments([{
    name: 'capture.png',
    mimeType: 'image/png',
    bytes: 12000,
    url: 'https://res.cloudinary.com/do83voiqy/image/upload/v123/pata/support/capture.png',
  }]);
  assert.equal(files.length, 1);
  assert.equal(files[0].name, 'capture.png');
  assert.equal(files[0].mimeType, 'image/png');
});

test('refuse les pièces jointes provenant d’une URL ou d’un dossier non autorisé', () => {
  assert.throws(() => sanitizeSupportAttachments([{
    name: 'faux.png', mimeType: 'image/png', bytes: 12,
    url: 'https://example.com/faux.png',
  }]));
  assert.throws(() => sanitizeSupportAttachments([{
    name: 'autre.png', mimeType: 'image/png', bytes: 12,
    url: 'https://res.cloudinary.com/do83voiqy/image/upload/v123/autre/autre.png',
  }]));
});

test('refuse les pièces jointes trop grandes, les types non autorisés et les lots excessifs', () => {
  const base = {
    name: 'document.pdf',
    mimeType: 'application/pdf',
    bytes: 1000,
    url: 'https://res.cloudinary.com/do83voiqy/raw/upload/v123/pata/support/document.pdf',
  };
  assert.throws(() => sanitizeSupportAttachments([{ ...base, bytes: 9 * 1024 * 1024 }]));
  assert.throws(() => sanitizeSupportAttachments([{ ...base, mimeType: 'application/x-executable' }]));
  assert.throws(() => sanitizeSupportAttachments(Array.from({ length: 6 }, (_, index) => ({ ...base, name: index + '.pdf' }))));
});

test('crée un aperçu lisible pour un message texte ou un document seul', () => {
  assert.equal(buildSupportPreview('  Mon application affiche une erreur  '), 'Mon application affiche une erreur');
  assert.equal(buildSupportPreview('', [{ name: 'capture.png' }]), 'A envoyé une pièce jointe');
  assert.equal(buildSupportPreview('', [{}, {}]), 'A envoyé 2 pièces jointes');
});

test('réutilise le même identifiant pour éviter les doubles conversations après une coupure réseau', () => {
  const thread = fs.readFileSync('src/components/support/SupportThread.jsx', 'utf8');
  const api = fs.readFileSync('src/app/api/[...path]/route.js', 'utf8');
  assert.match(thread, /pendingMessageIdRef/);
  assert.match(thread, /clientMessageId: pendingMessageIdRef\.current/);
  assert.match(api, /support-conversation:/);
  assert.match(api, /const currentSnap = await transaction\.get\(conversationRef\)/);
  assert.match(api, /if \(conversationData\.duplicate\)/);
});


test('distingue l’envoi du push de la lecture effective du message', () => {
  const api = read('src/app/api/[...path]/route.js');
  const thread = read('src/components/support/SupportThread.jsx');
  assert.match(api, /notificationSentAt: FieldValue\.serverTimestamp\(\)/);
  assert.match(api, /notificationSentAt: supportTimestamp\(data\.notificationSentAt\)/);
  assert.match(api, /notificationSentAt: supportTimestamp\(existing\.notificationSentAt\)/);
  assert.match(api, /readAt: now/);
  assert.doesNotMatch(api, /messageRef\.set\(\{ deliveredAt: FieldValue\.serverTimestamp\(\)/);
  assert.match(thread, /Notification envoyée/);
  assert.match(thread, /Lu par le client/);
  assert.match(thread, /Lu par Pata/);
});

test('un changement du brouillon après un échec réseau obtient un nouvel identifiant idempotent', () => {
  const thread = read('src/components/support/SupportThread.jsx');
  assert.match(thread, /pendingMessageSignatureRef/);
  assert.match(thread, /JSON\.stringify\(\[cleanText, attachments\.map/);
  assert.match(thread, /pendingMessageSignatureRef\.current !== signature/);
});


test('charge les anciennes pages du chat sans perdre le curseur des nouveaux messages', () => {
  const api = read('src/app/api/[...path]/route.js');
  const thread = read('src/components/support/SupportThread.jsx');
  assert.match(api, /beforeId/);
  assert.match(api, /beforeCreatedAt/);
  assert.match(api, /cursorMode === 'before'/);
  assert.match(api, /hasMoreBefore: cursorMode !== 'after' && snapshot\.size === 50/);
  assert.match(api, /orderBy\(FieldPath\.documentId\(\), 'desc'\)/);
  assert.match(thread, /Voir les messages précédents/);
  assert.match(thread, /loadOlderMessages/);
  assert.match(thread, /preserveScrollRef/);
  assert.match(thread, /result\.cursorMode !== 'before'/);
});

test('la liste des conversations client charge les plus récentes avant la limite Firestore', () => {
  const api = read('src/app/api/[...path]/route.js');
  const indexes = JSON.parse(read('firestore.indexes.json'));
  assert.match(api, /where\('userId', '==', decoded\.uid\)\.limit\(50\)/);
  assert.match(api, /\.sort\(\(a, b\) => Date\.parse\(b\.updatedAt \|\| 0\) - Date\.parse\(a\.updatedAt \|\| 0\)\)/);
});

test('une réponse admin rouvre une conversation précédemment clôturée', () => {
  const api = read('src/app/api/[...path]/route.js');
  assert.match(api, /Any new message reopens a previously closed thread/);
  assert.match(api, /status: 'open'/);
});


test('la boîte admin reçoit immédiatement les accusés de lecture et les changements de statut du fil', () => {
  const api = read('src/app/api/[...path]/route.js');
  const inbox = read('src/components/admin/AdminSupportInbox.jsx');
  assert.match(api, /responseConversationData/);
  assert.match(api, /conversation: serializeSupportConversation\(\{/);
  assert.match(api, /\[unreadField\]: false/);
  assert.match(inbox, /onConversationUpdated=\{onConversationUpdated\}/);
  assert.match(inbox, /setItems\(\(current\) => current\.map/);
  assert.match(inbox, /setSelected\(\(current\) => current\?\.id === updatedConversation\.id/);
});


test('le résumé de conversation client suit immédiatement les nouveaux messages et leurs accusés de lecture', () => {
  const page = read('src/app/support/page.js');
  const thread = read('src/components/support/SupportThread.jsx');
  assert.match(page, /const onConversationUpdated = useCallback/);
  assert.match(page, /onConversationUpdated=\{onConversationUpdated\}/);
  assert.match(page, /setConversations\(\(current\) =>/);
  assert.match(thread, /onConversationUpdated\?\.\(result\.conversation\)/);
});


test('le bouton support ouvre le même espace dans l’application, sans rediriger vers l’administration', () => {
  const launcher = read('src/components/support/SupportLauncher.jsx');
  const page = read('src/app/support/page.js');
  assert.match(launcher, /href="\/support"/);
  assert.doesNotMatch(launcher, /\/admin\?tab=support/);
  assert.match(page, /<AdminSupportInbox api={api} user={user} embedded/);
  assert.doesNotMatch(page, /router\.replace\('\/admin\?tab=support/);
});

test('les accès agents sont validés sur le serveur et séparés de la session CODE_ADMIN', () => {
  const api = read('src/app/api/[...path]/route.js');
  const supportRoutes = api.slice(api.indexOf('async function handleSupportConversations'), api.indexOf('const ROUTES ='));
  assert.match(api, /async function getSupportStaffContext\(decoded\)/);
  assert.match(api, /supportStaffRequests/);
  assert.match(api, /requireSupportOwnerAdmin\(request\)/);
  assert.doesNotMatch(supportRoutes, /requireSupportAdmin|requireAdmin\(request\)/);
  assert.match(api, /'admin\/support\/team-requests\/approve'/);
  assert.match(api, /'support\/team\/request'/);
});

test('les agents peuvent rechercher un compte Pata par nom ou par adresse e-mail', () => {
  const api = read('src/app/api/[...path]/route.js');
  const inbox = read('src/components/admin/AdminSupportInbox.jsx');
  const thread = read('src/components/support/SupportThread.jsx');
  assert.match(api, /async function handleSupportUserLookup/);
  assert.match(api, /targetUserIdInput/);
  assert.match(inbox, /support\/users\?q=/);
  assert.match(api, /searchName/);
  assert.match(api, /searchTokens/);
  assert.match(thread, /targetUserId: adminMode && !conversationId \? targetUser\?\.id/);
});

test('la boîte admin peut parcourir les conversations au-delà des 50 premières sans perdre celles déjà chargées', () => {
  const api = read('src/app/api/[...path]/route.js');
  const inbox = read('src/components/admin/AdminSupportInbox.jsx');
  assert.match(api, /orderBy\('updatedAt', 'desc'\)\.orderBy\(FieldPath\.documentId\(\), 'desc'\)/);
  assert.match(api, /query\.startAfter\(new Timestamp\(/);
  assert.match(api, /nextCursor/);
  assert.match(inbox, /afterUpdatedAt=/);
  assert.match(inbox, /Charger les conversations précédentes/);
  assert.match(inbox, /current\.filter\(\(item\) => !freshIds\.has\(item\.id\)\)/);
});

test('la messagerie adapte la liste, conserve un retour visible et permet de changer de conseiller', () => {
  const inbox = read('src/components/admin/AdminSupportInbox.jsx');
  const thread = read('src/components/support/SupportThread.jsx');
  assert.ok(inbox.includes("{selectedId ? ("));
  assert.match(inbox, /adminFullscreen/);
  assert.match(inbox, /Conseiller attribué/);
  assert.match(thread, /aria-label="Retour aux conversations"/);
  assert.match(inbox, /Répondues/);
  assert.match(inbox, /support\/assign/);
  assert.match(inbox, /SUPPORT_AGENTS\.map/);
  assert.match(thread, /pata-chat-back/);
  assert.doesNotMatch(thread, /pata-chat-back[^\n]*md:hidden/);
});

test('les photos de profil et le conseiller attribué sont persistés dans les conversations et messages', () => {
  const api = read('src/app/api/[...path]/route.js');
  const thread = read('src/components/support/SupportThread.jsx');
  assert.match(api, /userPhotoURL: isValidSupportProfilePhotoURL\(data\.userPhotoURL\)/);
  assert.match(api, /senderPhotoURL: messageSenderPhotoURL/);
  assert.match(api, /supportAgentId: assignedAgent\.id/);
  assert.match(api, /async function handleSupportAssign/);
  assert.match(api, /'support\/assign': \{ POST: handleSupportAssign \}/);
  assert.match(thread, /ChatAvatar src=\{userPhotoURL\}/);
  assert.match(thread, /message\.senderPhotoURL/);
});

test('les notifications de réponse indiquent Support Pata et le nom du conseiller', () => {
  const api = read('src/app/api/[...path]/route.js');
  assert.match(api, /title: \('Support Pata · ' \+ String\(conversationData\.supportAgentName/);
});
