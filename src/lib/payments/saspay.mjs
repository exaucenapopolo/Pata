import { createHmac, timingSafeEqual } from 'node:crypto';

export const SASPAY_LIVE_BASE_URL = 'https://api.saspay.me/api/v1';
export const SASPAY_SANDBOX_BASE_URL = 'https://sandbox-api.saspay.me/api/v1';
export const PATA_SERVICE_FEE_RATE = 0.02;

export function getSasPayConfig(env = process.env) {
  const apiKey = String(env.SAAS_PAY_API || env.SASPAY_API_KEY || '').trim();
  if (!apiKey) throw new Error('La configuration du paiement international est incomplète.');
  const requestedBase = String(env.SAAS_PAY_API_BASE_URL || env.SASPAY_API_BASE_URL || '').trim();
  const inferredBase = apiKey.startsWith('sk_test_') ? SASPAY_SANDBOX_BASE_URL : SASPAY_LIVE_BASE_URL;
  const baseUrl = (requestedBase || inferredBase).replace(/\/+$/, '');
  let parsed;
  try { parsed = new URL(baseUrl); } catch { throw new Error('Adresse du service de paiement invalide.'); }
  if (parsed.protocol !== 'https:' || ![SASPAY_LIVE_BASE_URL, SASPAY_SANDBOX_BASE_URL].includes(baseUrl)) {
    throw new Error('Adresse du service de paiement invalide.');
  }
  if (apiKey.startsWith('sk_test_') && baseUrl !== SASPAY_SANDBOX_BASE_URL) {
    throw new Error('Une clé de test SasPay doit utiliser le service sandbox.');
  }
  if (apiKey.startsWith('sk_live_') && baseUrl !== SASPAY_LIVE_BASE_URL) {
    throw new Error('Une clé de production SasPay doit utiliser le service live.');
  }
  return { apiKey, baseUrl, environment: baseUrl === SASPAY_SANDBOX_BASE_URL ? 'sandbox' : 'live' };
}

export async function callSasPayApi(path, { method = 'GET', body, idempotencyKey, env = process.env, fetchImpl = fetch } = {}) {
  const config = getSasPayConfig(env);
  if (!String(path || '').startsWith('/') || String(path).includes('..')) throw new Error('Route de paiement invalide.');
  const headers = {
    Authorization: 'Bearer ' + config.apiKey,
    Accept: 'application/json',
    'Content-Type': 'application/json',
  };
  if (idempotencyKey) headers['Idempotency-Key'] = String(idempotencyKey);
  const response = await fetchImpl(config.baseUrl + path, {
    method,
    headers,
    ...(body ? { body: JSON.stringify(body) } : {}),
    cache: 'no-store',
    signal: AbortSignal.timeout(15000),
  });
  const raw = await response.text();
  let data = {};
  try { data = raw ? JSON.parse(raw) : {}; }
  catch { data = { message: raw.slice(0, 500) }; }
  return { ok: response.ok, status: response.status, data };
}

export function unwrapSasPayPayload(payload) {
  if (payload && typeof payload === 'object' && !Array.isArray(payload) && payload.data && typeof payload.data === 'object') {
    return payload.data;
  }
  return payload;
}

export function sasPayRows(payload) {
  const value = unwrapSasPayPayload(payload);
  if (Array.isArray(value)) return value;
  if (Array.isArray(value?.results)) return value.results;
  if (Array.isArray(value?.items)) return value.items;
  if (Array.isArray(value?.countries)) return value.countries;
  if (Array.isArray(value?.networks)) return value.networks;
  if (Array.isArray(value?.rates)) return value.rates;
  return [];
}

export function roundSasPayMoney(value) {
  const amount = Number(value);
  if (!Number.isFinite(amount) || amount < 0) throw new RangeError('Montant invalide.');
  return Math.round((amount + Number.EPSILON) * 100) / 100;
}

export function formatSasPayMoney(value) {
  return roundSasPayMoney(value).toFixed(2);
}

export function findSasPayTier(pricing, amount) {
  const numericAmount = Number(amount);
  if (!Number.isFinite(numericAmount) || numericAmount <= 0) throw new RangeError('Montant invalide.');
  if (!pricing || pricing.available !== true || !Array.isArray(pricing.tiers) || !pricing.tiers.length) {
    throw new Error('Ce réseau n’est pas disponible pour cette opération.');
  }
  const tier = pricing.tiers.find((item) => {
    const min = Number(item.min_amount ?? 0);
    const max = item.max_amount === null || item.max_amount === undefined ? Infinity : Number(item.max_amount);
    return Number.isFinite(min) && numericAmount >= min && numericAmount <= max;
  });
  if (!tier) throw new Error('Aucun tarif n’est défini pour ce montant et ce réseau.');
  return tier;
}

export function calculateSasPayTierFee(amount, tier) {
  const numericAmount = Number(amount);
  if (!Number.isFinite(numericAmount) || numericAmount <= 0 || !tier) throw new RangeError('Montant ou tarif invalide.');
  const percent = Number(tier.percent ?? 0);
  const fixed = Number(tier.fixed ?? 0);
  if (![percent, fixed].every(Number.isFinite) || percent < 0 || fixed < 0) throw new RangeError('Tarif réseau invalide.');
  let fee = roundSasPayMoney(numericAmount * percent / 100 + fixed);
  if (tier.floor_amount !== null && tier.floor_amount !== undefined) {
    const floor = Number(tier.floor_amount);
    if (!Number.isFinite(floor) || floor < 0) throw new RangeError('Plancher tarifaire invalide.');
    fee = Math.max(fee, floor);
  }
  if (tier.cap_amount !== null && tier.cap_amount !== undefined) {
    const cap = Number(tier.cap_amount);
    if (!Number.isFinite(cap) || cap < 0) throw new RangeError('Plafond tarifaire invalide.');
    fee = Math.min(fee, cap);
  }
  return roundSasPayMoney(fee);
}

function modeForAmount(pricing, amount) {
  const tier = findSasPayTier(pricing, amount);
  const mode = String(tier.fee_charge_mode || '').trim().toUpperCase();
  if (mode !== 'ADD_ON' && mode !== 'DEDUCTED') throw new Error('Le mode de facturation de ce réseau n’est pas disponible.');
  return { tier, mode };
}

export function grossUpSasPayAmount(targetNet, pricing) {
  const target = roundSasPayMoney(targetNet);
  if (target <= 0) throw new RangeError('Montant cible invalide.');
  if (!pricing || pricing.available !== true || !Array.isArray(pricing.tiers) || !pricing.tiers.length) {
    throw new Error('Ce réseau n’est pas disponible pour cette opération.');
  }
  const minTierAmount = Math.min(...pricing.tiers.map((tier) => Math.max(0, Number(tier.min_amount) || 0)));
  let low = Math.max(0, minTierAmount - 0.01);
  let high = Math.max(target, minTierAmount, 0.01);
  const netAt = (gross) => {
    const { tier, mode } = modeForAmount(pricing, gross);
    return mode === 'DEDUCTED' ? roundSasPayMoney(gross - calculateSasPayTierFee(gross, tier)) : gross;
  };
  for (let i = 0; i < 40 && netAt(high) < target; i += 1) high = roundSasPayMoney(high * 1.5 + 1);
  if (netAt(high) < target) throw new Error('Impossible de calculer le montant net pour ce réseau.');
  for (let i = 0; i < 80 && high - low > 0.01; i += 1) {
    const middle = roundSasPayMoney((low + high) / 2);
    try {
      if (netAt(middle) >= target) high = middle;
      else low = middle;
    } catch {
      low = middle;
    }
  }
  return high;
}

export function quoteSasPayPayin(targetMerchantNet, payinPricing) {
  const target = roundSasPayMoney(targetMerchantNet);
  const { mode: targetMode } = modeForAmount(payinPricing, target);
  const requestAmount = targetMode === 'ADD_ON' ? target : grossUpSasPayAmount(target, payinPricing);
  // A gross-up can cross a tier boundary, so use the fee mode of the final amount.
  const { tier, mode } = modeForAmount(payinPricing, requestAmount);
  const providerFee = calculateSasPayTierFee(requestAmount, tier);
  const chargedAmount = mode === 'ADD_ON' ? roundSasPayMoney(requestAmount + providerFee) : requestAmount;
  const receivedAmount = mode === 'ADD_ON' ? requestAmount : roundSasPayMoney(requestAmount - providerFee);
  if (receivedAmount < target) throw new Error('Le montant encaissé ne couvre pas le montant à créditer.');
  return { mode, requestAmount, providerFee, chargedAmount, receivedAmount, reserveAmount: roundSasPayMoney(chargedAmount - target) };
}

export function quoteSasPayPayout(recipientNetAmount, payoutPricing) {
  const target = roundSasPayMoney(recipientNetAmount);
  const { mode: targetMode } = modeForAmount(payoutPricing, target);
  const requestAmount = targetMode === 'ADD_ON' ? target : grossUpSasPayAmount(target, payoutPricing);
  // Payout fees follow the tier applied to the final amount, not the original target.
  const { tier, mode } = modeForAmount(payoutPricing, requestAmount);
  const providerFee = calculateSasPayTierFee(requestAmount, tier);
  const recipientAmount = mode === 'ADD_ON' ? requestAmount : roundSasPayMoney(requestAmount - providerFee);
  const merchantDebit = mode === 'ADD_ON' ? roundSasPayMoney(requestAmount + providerFee) : requestAmount;
  if (recipientAmount < target) throw new Error('Le montant net du bénéficiaire est insuffisant.');
  return { mode, requestAmount, providerFee, merchantDebit, recipientAmount, reserveAmount: roundSasPayMoney(merchantDebit - target) };
}

export function verifySasPayWebhookSignature({ rawBody, timestamp, signature, secret, now = Date.now() }) {
  const signingSecret = String(secret || '');
  const suppliedSignature = String(signature || '').trim().toLowerCase();
  const timestampText = String(timestamp || '').trim();
  if (!signingSecret || !/^\d{9,12}$/.test(timestampText) || !/^[a-f0-9]{64}$/.test(suppliedSignature)) return false;
  const timestampMs = Number(timestampText) * 1000;
  if (!Number.isFinite(timestampMs) || Math.abs(now - timestampMs) > 5 * 60 * 1000) return false;
  const expected = createHmac('sha256', signingSecret).update(timestampText + '.' + String(rawBody), 'utf8').digest('hex');
  const expectedBuffer = Buffer.from(expected, 'hex');
  const suppliedBuffer = Buffer.from(suppliedSignature, 'hex');
  return expectedBuffer.length === suppliedBuffer.length && timingSafeEqual(expectedBuffer, suppliedBuffer);
}

export function normalizeSasPayStatus(value) {
  const status = String(value || '').trim().toUpperCase();
  if (['SUCCESS', 'SUCCEEDED', 'COMPLETED', 'SUCCESSFUL', 'PAID'].includes(status)) return 'CONFIRMED';
  if (['FAILED', 'FAILURE', 'CANCELLED', 'CANCELED', 'EXPIRED', 'REJECTED'].includes(status)) return 'FAILED';
  return 'PENDING';
}

export function selectSasPayRate(rates, countryCode, networkCode) {
  return (Array.isArray(rates) ? rates : []).find((item) =>
    String(item.country_code || '').toUpperCase() === String(countryCode || '').toUpperCase()
    && String(item.network_code || '').toLowerCase() === String(networkCode || '').toLowerCase()
  ) || null;
}

export function resolvePataPaymentProvider(countryCode) {
  const code = String(countryCode || '').trim().toUpperCase();
  if (code === 'CM') return 'FAPSHI';
  if (code === 'BF' || code === 'NE') return 'ASHTECH';
  return 'SASPAY';
}
