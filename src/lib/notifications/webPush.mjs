import webPush from 'web-push';
import { createHash } from 'node:crypto';

const APP_URL = (process.env.NEXT_PUBLIC_APP_URL || 'https://www.pata-yam.site').replace(/\/$/, '');

export function normalizeWebPushSubscription(value) {
  if (!value || typeof value !== 'object') throw new Error('Abonnement Web Push manquant.');
  const endpoint = String(value.endpoint || '').trim();
  const parsed = new URL(endpoint);
  const hostname = parsed.hostname.toLowerCase();
  const allowedHost = hostname === 'fcm.googleapis.com'
    || hostname === 'web.push.apple.com'
    || hostname === 'push.services.mozilla.com'
    || hostname.endsWith('.push.services.mozilla.com')
    || hostname.endsWith('.notify.windows.com');
  if (
    parsed.protocol !== 'https:'
    || endpoint.length > 4096
    || !allowedHost
    || parsed.username
    || parsed.password
    || parsed.port
  ) {
    throw new Error('Adresse de notification invalide ou service Web Push non reconnu.');
  }
  const p256dh = String(value.keys?.p256dh || '').trim();
  const auth = String(value.keys?.auth || '').trim();
  if (p256dh.length < 40 || p256dh.length > 256 || auth.length < 16 || auth.length > 128) {
    throw new Error('Clés de notification invalides.');
  }
  return {
    endpoint,
    expirationTime: value.expirationTime == null
      ? null
      : Number.isFinite(Number(value.expirationTime)) ? Number(value.expirationTime) : null,
    keys: { p256dh, auth },
  };
}

export function webPushSubscriptionId(endpoint) {
  return createHash('sha256').update(String(endpoint)).digest('hex');
}

export function isExpiredWebPushError(error) {
  return [404, 410].includes(Number(error?.statusCode || error?.status));
}

function getSafeImageUrl(value) {
  if (!value) return '';
  try {
    const u = new URL(String(value).trim());
    return u.protocol === 'https:' && !u.username && !u.password && String(value).length <= 2048 ? u.toString() : '';
  } catch { return ''; }
}

export function buildPataWebPushPayload(notification = {}) {
  const rawUrl = String(notification.url || notification.target || '/dashboard');
  let safeUrl = '/dashboard';
  try {
    const target = new URL(rawUrl, APP_URL);
    if (target.origin === APP_URL) safeUrl = target.pathname + target.search + target.hash;
  } catch { /* conserver /dashboard */ }
  const tag = String(notification.tag || 'pata-notification').replace(/[^a-zA-Z0-9_-]/g, '-').slice(0, 32);
  const image = getSafeImageUrl(notification.imageUrl);
  const conversationId = String(notification.conversationId || '').trim().slice(0, 150);
  const supportActions = conversationId && safeUrl.startsWith('/support')
    ? [{ action: 'reply', title: 'Répondre' }]
    : [];
  return {
    source: 'pata-webpush',
    title: String(notification.title || 'Pata').slice(0, 80),
    body: String(notification.body || 'Ouvre Pata pour consulter cette information.').slice(0, 220),
    url: safeUrl,
    tag,
    icon: APP_URL + '/pata-notification.svg',
    badge: APP_URL + '/pata-notification-badge.svg',
    ...(image ? { image } : {}),
    ...(conversationId ? { conversationId } : {}),
    ...(supportActions.length ? { actions: supportActions } : {}),
  };
}

export function buildPataWebPushSendOptions(payload = {}) {
  const topic = String(payload.tag || 'pata-notification')
    .replace(/[^a-zA-Z0-9_-]/g, '-')
    .slice(0, 32);
  return {
    TTL: 86400,
    urgency: 'high',
    topic,
  };
}

export async function sendPataWebPush(subscriptionInput, notification) {
  const publicKey = process.env.NEXT_PUBLIC_WEB_PUSH_VAPID_KEY;
  const privateKey = process.env.WEB_PUSH_VAPID_PRIVATE_KEY;
  const subject = process.env.WEB_PUSH_VAPID_SUBJECT || APP_URL;
  if (!publicKey || !privateKey || !subject) throw new Error('La configuration Web Push de Pata est incomplète.');

  const subscription = normalizeWebPushSubscription(subscriptionInput);
  webPush.setVapidDetails(subject, publicKey, privateKey);

  const payload = buildPataWebPushPayload(notification);

  return webPush.sendNotification(
    subscription,
    JSON.stringify(payload),
    buildPataWebPushSendOptions(payload)
  );
}
