const FAPSHI_ID_PATTERN = /^[A-Za-z0-9_-]{1,100}$/;

function normalizeFapshiId(value, label) {
  const normalized = String(value ?? '').trim().replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 100);
  if (!FAPSHI_ID_PATTERN.test(normalized)) throw new Error(label + ' Fapshi invalide.');
  return normalized;
}

export function buildFapshiInitiatePayload({
  amount,
  email = '',
  userId,
  externalId,
  redirectUrl,
  message,
} = {}) {
  const numericAmount = Number(amount);
  if (!Number.isSafeInteger(numericAmount) || numericAmount < 100) {
    throw new RangeError('Le montant Fapshi doit être un entier d’au moins 100 FCFA.');
  }
  const payload = {
    amount: numericAmount,
    userId: normalizeFapshiId(userId, 'Identifiant utilisateur'),
    externalId: normalizeFapshiId(externalId, 'Référence externe'),
  };
  const normalizedEmail = String(email || '').trim();
  if (normalizedEmail) payload.email = normalizedEmail;
  const normalizedRedirectUrl = String(redirectUrl || '').trim();
  if (normalizedRedirectUrl) {
    let parsed;
    try { parsed = new URL(normalizedRedirectUrl); } catch { throw new Error('URL de retour Fapshi invalide.'); }
    if (!['http:', 'https:'].includes(parsed.protocol)) throw new Error('URL de retour Fapshi invalide.');
    payload.redirectUrl = parsed.toString();
  }
  const normalizedMessage = String(message || '').trim().slice(0, 200);
  if (normalizedMessage) payload.message = normalizedMessage;
  return payload;
}
