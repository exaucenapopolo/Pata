export const PAYMENT_SERVICE_FEE_RATE = 0.05;

export function calculateServiceFee(amount, rate = PAYMENT_SERVICE_FEE_RATE) {
  const baseAmount = Number(amount);
  const feeRate = Number(rate);
  if (!Number.isSafeInteger(baseAmount) || baseAmount < 0) {
    throw new RangeError('Le montant de base doit être un entier positif.');
  }
  if (!Number.isFinite(feeRate) || feeRate < 0 || feeRate > 1) {
    throw new RangeError('Le taux de frais doit être compris entre 0 et 1.');
  }
  return Math.round(baseAmount * feeRate);
}

// The exchange rate is the number of local currency units for one XAF.
export function calculateLocalPaymentAmount(amountXAF, localCurrencyPerXaf) {
  const amount = Number(amountXAF);
  const rate = Number(localCurrencyPerXaf);
  if (!Number.isSafeInteger(amount) || amount < 1) {
    throw new RangeError('Le montant XAF doit être un entier positif.');
  }
  if (!Number.isFinite(rate) || rate <= 0) {
    throw new RangeError('Le taux de change doit être supérieur à zéro.');
  }
  const converted = Math.round(amount * rate);
  if (!Number.isSafeInteger(converted) || converted < 1) {
    throw new RangeError('Le montant converti est invalide.');
  }
  return converted;
}
