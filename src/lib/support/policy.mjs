export const SUPPORT_ADMIN_EMAIL = 'exaucenapopolo2@gmail.com';
export const SUPPORT_MESSAGE_MAX_LENGTH = 3000;
export const SUPPORT_ATTACHMENT_MAX_COUNT = 5;
export const SUPPORT_ATTACHMENT_MAX_BYTES = 8 * 1024 * 1024;

const SAFE_SUPPORT_MIME_TYPES = new Set([
  'image/jpeg', 'image/png', 'image/webp', 'image/gif',
  'application/pdf',
  'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.ms-excel',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'text/plain', 'text/csv',
]);

export function sanitizeSupportText(value) {
  return String(value || '')
    .replace(/\u0000/g, '')
    .replace(/\r\n?/g, '\n')
    .trim()
    .slice(0, SUPPORT_MESSAGE_MAX_LENGTH);
}

export function sanitizeSupportAttachments(value) {
  if (!Array.isArray(value)) return [];
  if (value.length > SUPPORT_ATTACHMENT_MAX_COUNT) {
    throw new Error('Tu peux joindre au maximum 5 fichiers par message.');
  }

  return value.map((entry) => {
    const name = String(entry?.name || '').trim().replace(/[\u0000-\u001f]/g, '').slice(0, 120);
    const mimeType = String(entry?.mimeType || '').trim().toLowerCase().slice(0, 120);
    const bytes = Number(entry?.bytes);
    let url;
    try { url = new URL(String(entry?.url || '')); } catch { throw new Error('Une pièce jointe possède une adresse invalide.'); }

    if (
      !name
      || !SAFE_SUPPORT_MIME_TYPES.has(mimeType)
      || !Number.isFinite(bytes)
      || bytes < 1
      || bytes > SUPPORT_ATTACHMENT_MAX_BYTES
      || url.protocol !== 'https:'
      || url.hostname !== 'res.cloudinary.com'
      || !url.pathname.startsWith('/do83voiqy/')
      || !url.pathname.includes('/pata/support/')
      || !/\/(?:image|raw)\/upload\//.test(url.pathname)
      || url.username
      || url.password
    ) {
      throw new Error('Une pièce jointe n’est pas valide. Utilise une image, un PDF ou un document de 8 Mo maximum.');
    }

    return {
      name,
      mimeType,
      bytes: Math.round(bytes),
      url: url.toString().slice(0, 2048),
    };
  });
}

export function buildSupportPreview(text, attachments = []) {
  const clean = sanitizeSupportText(text).replace(/\s+/g, ' ');
  if (clean) return clean.slice(0, 160);
  const count = Array.isArray(attachments) ? attachments.length : 0;
  return count ? (count === 1 ? 'A envoyé une pièce jointe' : 'A envoyé ' + count + ' pièces jointes') : '';
}

export function isSupportAdminEmail(value) {
  return String(value || '').trim().toLowerCase() === SUPPORT_ADMIN_EMAIL;
}
