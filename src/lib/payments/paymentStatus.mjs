const SUCCESS = new Set([
  'SUCCESS', 'SUCCESSFUL', 'SUCCEEDED', 'SUCCESSFULL', 'SUCCES', 'REUSSITE',
  'REUSSI', 'REUSSIE', 'PAID', 'PAYE', 'CONFIRMED', 'CONFIRME', 'CONFIRMEE',
  'COMPLETED', 'COMPLETE', 'SETTLED', 'APPROVED', 'VALIDATED', 'VALIDE',
  'VALIDEE', 'DONE', 'OK',
]);
const FAILED = new Set([
  'FAILED', 'FAIL', 'FAILE D', 'FALEID', 'FAIELD', 'FAILLED', 'FAILURE',
  'UNSUCCESSFUL', 'UNSUCCESS', 'DECLINED', 'REJECTED', 'REFUSED', 'REFUSE', 'DENIED',
  'ERROR', 'ERREUR', 'ECHEC', 'ECHEC_PAIEMENT', 'NOT_SUCCESSFUL',
]);
const CANCELLED = new Set([
  'CANCELLED', 'CANCELED', 'CANCEL', 'CANCELATION', 'CANCELLATION',
  'CANCELLED_BY_USER', 'CANCELED_BY_USER', 'USER_CANCELLED', 'USER_CANCELED', 'PAYMENT_CANCELLED', 'PAYMENT_CANCELED', 'TRANSACTION_CANCELLED', 'TRANSACTION_CANCELED',
  'ABORTED', 'ANNULLED', 'ANNULE', 'ANNULEE', 'ABANDONNE', 'ABANDONNEE',
]);
const EXPIRED = new Set([
  'EXPIRED', 'EXPIRY', 'TIMEOUT', 'TIMED_OUT', 'PAYMENT_EXPIRED', 'TRANSACTION_EXPIRED',
  'EXPIRE', 'EXPIREE', 'DELAI_DEPASSE',
]);
const PENDING = new Set([
  'PENDING', 'PENDING_PAYMENT', 'WAITING', 'WAITING_FOR_PAYMENT', 'AWAITING',
  'AWAITING_PAYMENT', 'INITIATED', 'INITIALIZED', 'INITIATING', 'CREATED', 'NEW', 'PROCESSING',
  'IN_PROGRESS', 'INPROGRESS', 'SUBMITTED', 'QUEUED', 'STARTED', 'UNDER_REVIEW',
  'ON_HOLD', 'HOLD', 'NOT_PAID', 'UNPAID', 'EN_ATTENTE', 'EN_COURS',
  'ATTENTE', 'EN_TRAITEMENT', 'STARTING', 'REQUIRES_ACTION',
]);
const REFUNDED = new Set(['REFUNDED', 'REFUND', 'REMBOURSE', 'REMBOURSEE']);
const REVERSED = new Set(['REVERSED', 'CHARGEBACK', 'CHARGED_BACK', 'RETOURNE', 'RETOURNEE']);
const TERMINAL = new Set(['CONFIRMED', 'FAILED', 'CANCELLED', 'EXPIRED', 'REFUNDED', 'REVERSED']);

function statusToken(value) {
  return String(value ?? '')
    .trim()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
}

/**
 * Converts provider-specific status strings to Pata's stable status vocabulary.
 * Unknown values deliberately remain UNKNOWN; they must never be presented as
 * pending or treated as a successful payment without provider confirmation.
 */
export function normalizePaymentStatus(value) {
  const token = statusToken(value);
  if (!token) return 'UNKNOWN';
  if (SUCCESS.has(token) || /(^|_)(SUCCESS|SUCCESSFUL|SUCCEEDED|COMPLETED|PAID|CONFIRMED|VALIDATED|REUSSITE)(_|$)/.test(token)) return 'CONFIRMED';
  if (FAILED.has(token) || /(^|_)(FAILED|FAILURE|DECLINED|REJECTED|REFUSED|DENIED|ERROR|ERREUR|ECHEC)(_|$)/.test(token)) return 'FAILED';
  if (CANCELLED.has(token) || /(^|_)(CANCELLED|CANCELED|CANCEL|ANNUL|ANNULLED|ANNULLED)(_|$)/.test(token)) return 'CANCELLED';
  if (EXPIRED.has(token) || /(^|_)(EXPIRED|EXPIRY|TIMEOUT|TIMED_OUT)(_|$)/.test(token)) return 'EXPIRED';
  if (REFUNDED.has(token) || /(^|_)(REFUNDED|REFUND_SUCCESSFUL)(_|$)/.test(token)) return 'REFUNDED';
  if (REVERSED.has(token) || /(^|_)(REVERSED|CHARGEBACK|CHARGED_BACK)(_|$)/.test(token)) return 'REVERSED';
  if (token === 'OTP_REQUIRED' || token === 'OTP_PENDING' || token === 'OTP') return 'OTP_REQUIRED';
  if (token === 'RECONCILIATION_REQUIRED' || token === 'MANUAL_REVIEW' || token === 'REVIEW_REQUIRED') return 'RECONCILIATION_REQUIRED';
  if (PENDING.has(token) || /(^|_)(PENDING|PROCESSING|IN_PROGRESS|INPROGRESS|WAITING|AWAITING)(_|$)/.test(token)) {
    return /(^|_)(PROCESSING|IN_PROGRESS|INPROGRESS|EN_COURS|EN_TRAITEMENT)(_|$)/.test(token) ? 'PROCESSING' : 'PENDING';
  }
  return 'UNKNOWN';
}

/** Reads the common status fields returned by payment APIs and webhooks. */
export function readProviderPaymentStatus(payload) {
  if (typeof payload === 'string' || typeof payload === 'number') return normalizePaymentStatus(payload);
  const candidates = [
    payload?.status,
    payload?.payment_status,
    payload?.paymentStatus,
    payload?.transaction_status,
    payload?.transactionStatus,
    payload?.state,
    payload?.data?.status,
    payload?.data?.payment_status,
    payload?.data?.paymentStatus,
    payload?.data?.transaction_status,
    payload?.data?.state,
    payload?.data?.data?.attributes?.status,
    payload?.data?.attributes?.status,
    payload?.attributes?.status,
    payload?.event,
  ];
  for (const candidate of candidates) {
    if (candidate === undefined || candidate === null || String(candidate).trim() === '') continue;
    const normalized = normalizePaymentStatus(candidate);
    if (normalized !== 'UNKNOWN') return normalized;
  }
  return 'UNKNOWN';
}


export const PAYMENT_PENDING_REVIEW_AFTER_MS = 24 * 60 * 60 * 1000;

/**
 * Old transactions left in a non-final provider state are escalated for manual
 * reconciliation instead of being displayed as indefinitely pending.
 * This does not mark them as failed and never authorizes a wallet credit.
 */
export function resolvePaymentStatus(status, createdAt, nowMs = Date.now(), staleAfterMs = PAYMENT_PENDING_REVIEW_AFTER_MS) {
  const normalized = normalizePaymentStatus(status);
  if (!['PENDING', 'PROCESSING', 'OTP_REQUIRED', 'UNKNOWN'].includes(normalized)) return normalized;
  let createdAtMs = NaN;
  try {
    if (createdAt && typeof createdAt.toDate === 'function') createdAtMs = createdAt.toDate().getTime();
    else if (createdAt instanceof Date) createdAtMs = createdAt.getTime();
    else if (createdAt && typeof createdAt === 'object' && Number.isFinite(Number(createdAt.seconds))) {
      createdAtMs = Number(createdAt.seconds) * 1000 + (Number(createdAt.nanoseconds) || 0) / 1e6;
    } else if (typeof createdAt === 'number') createdAtMs = createdAt;
    else if (createdAt) createdAtMs = new Date(createdAt).getTime();
  } catch {
    createdAtMs = NaN;
  }
  if (!Number.isFinite(createdAtMs) || !Number.isFinite(nowMs) || nowMs < createdAtMs) return normalized;
  return nowMs - createdAtMs > staleAfterMs ? 'RECONCILIATION_REQUIRED' : normalized;
}

export function isPaymentClaimableStatus(value) {
  const status = normalizePaymentStatus(value);
  return ['FAILED', 'CANCELLED', 'EXPIRED', 'RECONCILIATION_REQUIRED'].includes(status);
}

export function isTerminalPaymentStatus(value) {
  return TERMINAL.has(normalizePaymentStatus(value));
}

export function isFailedPaymentStatus(value) {
  return ['FAILED', 'CANCELLED', 'EXPIRED'].includes(normalizePaymentStatus(value));
}
