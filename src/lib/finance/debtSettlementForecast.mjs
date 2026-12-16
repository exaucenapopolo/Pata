/**
 * Projection indicative du solde restant après le remboursement d'une dette.
 * null signifie que le solde de départ n'est pas encore fiable/vérifié.
 */
export function calculateDebtSettlementProjection(availableBalance, amountToSettle) {
  const available = Number(availableBalance);
  const amount = Math.max(0, Number(amountToSettle) || 0);
  if (availableBalance == null || availableBalance === '' || !Number.isFinite(available) || available < 0) {
    return { availableBalance: null, amountToSettle: amount, projectedRemaining: null, shortfall: null, canCover: null };
  }
  const projectedRemaining = available - amount;
  return {
    availableBalance: available,
    amountToSettle: amount,
    projectedRemaining,
    shortfall: Math.max(0, -projectedRemaining),
    canCover: projectedRemaining >= 0,
  };
}
