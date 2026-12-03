import { isValidCloudinaryAvatarUrl } from '../profile/cloudinaryAvatar.mjs';

const PROFILE_AVATAR_PREFIX = '/exaucenapopolo/Social-Boost-Horizon-/refs/heads/main/assets/Photo/';
const IMAGE_EXTENSION = /\.(?:jpe?g|png|webp|gif)$/i;

export function isValidSupportProfilePhotoURL(value) {
  const raw = String(value || '').trim();
  if (!raw) return false;
  if (isValidCloudinaryAvatarUrl(raw)) return true;
  try {
    const url = new URL(raw);
    return url.protocol === 'https:'
      && !url.username
      && !url.password
      && url.hostname === 'raw.githubusercontent.com'
      && url.pathname.startsWith(PROFILE_AVATAR_PREFIX)
      && IMAGE_EXTENSION.test(url.pathname);
  } catch {
    return false;
  }
}
