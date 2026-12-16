/**
 * Normalise les montants financiers d'un SMS Mobile Money sans modifier
 * les données de détection : le principal et les frais restent distincts.
 */
export function calculateSmsAccountingAmounts(item = {}) {
  const principalAmount = Math.max(0, Math.round(Number(item.amount) || 0));
  const feeAmount = Math.max(0, Math.round(Number(item.feeAmount) || 0));
  const isWithdrawal = item.eventType === 'withdrawal' || item.direction === 'withdrawal';
  const isIncome = item.direction === 'income';

  return {
    principalAmount,
    feeAmount,
    expenseAmount: !isIncome ? principalAmount + feeAmount : 0,
    incomeAmount: isIncome ? principalAmount : 0,
    cashReceivedAmount: isWithdrawal ? principalAmount : 0,
    isWithdrawal,
    isIncome,
  };
}

/**
 * Construit le bilan d'une période à partir des imports SMS confirmés.
 * Les retraits sont des transferts internes : seul leur frais est une dépense.
 */
export function buildSmsImportSummary(items = []) {
  return (Array.isArray(items) ? items : []).reduce((totals, item) => {
    if (item?.status !== 'CONFIRMED') return totals;
    const principal = Math.max(0, Math.round(Number(item.amount) || 0));
    const fee = Math.max(0, Math.round(Number(item.feeAmount) || 0));
    totals.transactionCount += 1;
    totals.fees += fee;
    if (item.direction === 'income') {
      totals.income += principal;
      totals.expenses += fee;
    } else if (item.direction === 'withdrawal' || item.eventType === 'withdrawal') {
      totals.expenses += fee;
    } else {
      totals.expenses += principal + fee;
    }
    if (item.scope === 'business') totals.businessTransactionCount += 1;
    else totals.personalTransactionCount += 1;
    return totals;
  }, {
    transactionCount: 0,
    personalTransactionCount: 0,
    businessTransactionCount: 0,
    income: 0,
    expenses: 0,
    fees: 0,
  });
}
