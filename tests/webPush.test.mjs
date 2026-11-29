import test from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeWebPushSubscription,
  webPushSubscriptionId,
  isExpiredWebPushError,
} from '../src/lib/notifications/webPush.mjs';

const keys = {
  p256dh: 'B'.repeat(87),
  auth: 'A'.repeat(22),
};

test('accepte une souscription Web Push Chrome', () => {
  const subscription = normalizeWebPushSubscription({
    endpoint: 'https://fcm.googleapis.com/fcm/send/test-token',
    expirationTime: null,
    keys,
  });
  assert.equal(subscription.endpoint, 'https://fcm.googleapis.com/fcm/send/test-token');
  assert.equal(subscription.expirationTime, null);
  assert.deepEqual(subscription.keys, keys);
});

test('accepte les services push Apple et Mozilla', () => {
  assert.equal(normalizeWebPushSubscription({
    endpoint: 'https://web.push.apple.com/test',
    keys,
  }).endpoint, 'https://web.push.apple.com/test');
  assert.equal(normalizeWebPushSubscription({
    endpoint: 'https://updates.push.services.mozilla.com/wpush/v2/test',
    keys,
  }).endpoint, 'https://updates.push.services.mozilla.com/wpush/v2/test');
});

test('refuse les URL non HTTPS, les hôtes arbitraires et les ports personnalisés', () => {
  assert.throws(() => normalizeWebPushSubscription({ endpoint: 'http://fcm.googleapis.com/test', keys }));
  assert.throws(() => normalizeWebPushSubscription({ endpoint: 'https://example.com/test', keys }));
  assert.throws(() => normalizeWebPushSubscription({ endpoint: 'https://127.0.0.1/test', keys }));
  assert.throws(() => normalizeWebPushSubscription({ endpoint: 'https://fcm.googleapis.com:8443/test', keys }));
});

test('refuse les clés d’abonnement invalides', () => {
  assert.throws(() => normalizeWebPushSubscription({
    endpoint: 'https://fcm.googleapis.com/fcm/send/test',
    keys: { p256dh: 'bad', auth: 'bad' },
  }));
});

test('génère une identité stable et traite les abonnements expirés', () => {
  const first = webPushSubscriptionId('https://fcm.googleapis.com/fcm/send/test');
  const second = webPushSubscriptionId('https://fcm.googleapis.com/fcm/send/test');
  assert.equal(first, second);
  assert.equal(first.length, 64);
  assert.equal(isExpiredWebPushError({ statusCode: 410 }), true);
  assert.equal(isExpiredWebPushError({ statusCode: 404 }), true);
  assert.equal(isExpiredWebPushError({ statusCode: 500 }), false);
});

test('construit un payload Web Push avec image Cloudinary et icônes Pata', async () => {
  const { buildPataWebPushPayload } = await import('../src/lib/notifications/webPush.mjs');
  const imageUrl = 'https://res.cloudinary.com/do83voiqy/image/upload/v1/pata/notifications/info.jpg';
  const payload = buildPataWebPushPayload({ title: 'Information Pata', body: 'Un nouveau message', url: '/dashboard', imageUrl });
  assert.equal(payload.source, 'pata-webpush');
  assert.equal(payload.icon.endsWith('/pata-notification.svg'), true);
  assert.equal(payload.badge.endsWith('/pata-notification-badge.svg'), true);
  assert.equal(payload.image, imageUrl);
});

test('refuse une image non HTTPS dans le payload Web Push', async () => {
  const { buildPataWebPushPayload } = await import('../src/lib/notifications/webPush.mjs');
  const payload = buildPataWebPushPayload({ imageUrl: 'http://example.com/photo.jpg' });
  assert.equal(Object.prototype.hasOwnProperty.call(payload, 'image'), false);
});

test('construit les options d’envoi Web Push à partir du tag du payload', async () => {
  const { buildPataWebPushPayload, buildPataWebPushSendOptions } = await import('../src/lib/notifications/webPush.mjs');
  const payload = buildPataWebPushPayload({
    title: 'Information Pata',
    body: 'Notification de test',
    tag: 'pata-admin-12345',
    imageUrl: 'https://res.cloudinary.com/do83voiqy/image/upload/v1/pata/notifications/info.jpg',
  });
  const options = buildPataWebPushSendOptions(payload);
  assert.equal(options.topic, payload.tag);
  assert.equal(options.topic, 'pata-admin-12345');
  assert.equal(options.TTL, 86400);
  assert.equal(options.urgency, 'high');
});

test('construit un topic Web Push de secours lorsque le payload ne contient pas de tag', async () => {
  const { buildPataWebPushSendOptions } = await import('../src/lib/notifications/webPush.mjs');
  assert.equal(buildPataWebPushSendOptions({}).topic, 'pata-notification');
});


test('ajoute une action Répondre uniquement aux notifications de conversation support', async () => {
  const { buildPataWebPushPayload } = await import('../src/lib/notifications/webPush.mjs');
  const support = buildPataWebPushPayload({
    title: 'Réponse du support',
    body: 'Nous avons répondu à ta demande.',
    url: '/support?conversation=abc123',
    conversationId: 'abc123',
    actions: [{ action: 'reply', title: 'Répondre' }],
  });
  assert.equal(support.conversationId, 'abc123');
  assert.deepEqual(support.actions, [{ action: 'reply', title: 'Répondre' }]);

  const ordinary = buildPataWebPushPayload({
    title: 'Information Pata',
    url: '/dashboard',
    conversationId: 'abc123',
  });
  assert.equal(Object.prototype.hasOwnProperty.call(ordinary, 'actions'), false);
});
