import test from 'node:test';
import assert from 'node:assert/strict';
import { isValidSupportProfilePhotoURL } from '../src/lib/support/profilePhoto.mjs';

test('accepte les photos Cloudinary téléversées depuis le profil Pata', () => {
  assert.equal(isValidSupportProfilePhotoURL('https://res.cloudinary.com/do83voiqy/image/upload/v123/pata/avatars/avatar.png'), true);
});

test('accepte le catalogue d’avatars proposé dans le profil Pata', () => {
  assert.equal(isValidSupportProfilePhotoURL('https://raw.githubusercontent.com/exaucenapopolo/Social-Boost-Horizon-/refs/heads/main/assets/Photo/femme%201.png'), true);
  assert.equal(isValidSupportProfilePhotoURL('https://raw.githubusercontent.com/exaucenapopolo/Social-Boost-Horizon-/refs/heads/main/assets/Photo/man-avatar.jpg'), true);
});

test('refuse les sources externes non autorisées et les URL non sécurisées', () => {
  assert.equal(isValidSupportProfilePhotoURL('https://example.com/avatar.png'), false);
  assert.equal(isValidSupportProfilePhotoURL('https://raw.githubusercontent.com/autre/repo/main/assets/Photo/avatar.png'), false);
  assert.equal(isValidSupportProfilePhotoURL('http://raw.githubusercontent.com/exaucenapopolo/Social-Boost-Horizon-/refs/heads/main/assets/Photo/avatar.png'), false);
  assert.equal(isValidSupportProfilePhotoURL('javascript:alert(1)'), false);
  assert.equal(isValidSupportProfilePhotoURL(''), false);
});
