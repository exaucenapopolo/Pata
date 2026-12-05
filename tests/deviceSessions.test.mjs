import test from 'node:test';
import assert from 'node:assert/strict';
import { isDeviceSessionOnline } from '../src/lib/security/deviceSession.mjs';

const NOW = Date.parse('2026-12-05T10:00:00.000Z');

test('un appareil ayant envoyé un heartbeat récent est considéré en ligne', () => {
  assert.equal(isDeviceSessionOnline({ lastSeenAt: new Date(NOW - 60_000).toISOString() }, NOW), true);
});

test('un appareil dont le heartbeat est trop ancien est hors ligne', () => {
  assert.equal(isDeviceSessionOnline({ lastSeenAt: new Date(NOW - 5 * 60_000).toISOString() }, NOW), false);
});

test('un appareil révoqué ou déconnecté ne reste jamais marqué en ligne', () => {
  assert.equal(isDeviceSessionOnline({ lastSeenAt: new Date(NOW).toISOString(), revokedAt: 'now' }, NOW), false);
  assert.equal(isDeviceSessionOnline({ lastSeenAt: new Date(NOW).toISOString(), loggedOutAt: 'now' }, NOW), false);
});
