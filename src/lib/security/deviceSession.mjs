const deviceIdsByUid = new Map();

export function getPataDeviceStorageKey(uid) {
  return 'pata-device-session:' + String(uid || '');
}

function createDeviceId() {
  const random = globalThis.crypto?.randomUUID?.()
    || (Date.now().toString(36) + '_' + Math.random().toString(36).slice(2) + '_' + Math.random().toString(36).slice(2));
  return 'pata_' + String(random).replace(/[^a-zA-Z0-9_-]/g, '');
}

export function getOrCreatePataDeviceId(uid) {
  const key = getPataDeviceStorageKey(uid);
  if (!uid) return '';
  if (deviceIdsByUid.has(key)) return deviceIdsByUid.get(key);
  let value = '';
  try {
    value = window.localStorage.getItem(key) || '';
  } catch {
    // Certains contextes privés ou WebView peuvent désactiver le stockage local.
  }
  if (!/^[a-zA-Z0-9_-]{16,100}$/.test(value)) value = createDeviceId();
  deviceIdsByUid.set(key, value);
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // L'identifiant reste stable pendant la vie de cette instance de l'application.
  }
  return value;
}

export function getPataDeviceLabel() {
  if (typeof navigator === 'undefined') return 'Appareil inconnu';
  const ua = String(navigator.userAgent || '');
  const platform = /iPad|iPhone|iPod/i.test(ua) ? 'iPhone / iPad'
    : /Android/i.test(ua) ? 'Android'
      : /Windows/i.test(ua) ? 'Ordinateur Windows'
        : /Macintosh|Mac OS/i.test(ua) ? 'Mac'
          : /Linux/i.test(ua) ? 'Ordinateur Linux' : 'Navigateur web';
  const browser = /Edg\\//i.test(ua) ? 'Edge'
    : /Firefox\\//i.test(ua) ? 'Firefox'
      : /Chrome\\//i.test(ua) && !/Edg\\//i.test(ua) ? 'Chrome'
        : /Safari\\//i.test(ua) && !/Chrome\\//i.test(ua) ? 'Safari' : 'Navigateur';
  return (platform + ' · ' + browser).slice(0, 100);
}

function readTimestamp(value) {
  if (value?.toDate) return value.toDate().getTime();
  if (value?.seconds != null) return Number(value.seconds) * 1000 + Math.floor(Number(value.nanoseconds || 0) / 1e6);
  if (value instanceof Date) return value.getTime();
  if (typeof value === 'number') return value;
  const parsed = value ? new Date(value).getTime() : 0;
  return Number.isFinite(parsed) ? parsed : 0;
}

export function isDeviceSessionOnline(session = {}, now = Date.now(), maxAgeMs = 4 * 60 * 1000) {
  if (session.revokedAt || session.loggedOutAt) return false;
  const lastSeen = readTimestamp(session.lastSeenAt);
  return lastSeen > 0 && now - lastSeen <= maxAgeMs && lastSeen <= now + 30_000;
}
