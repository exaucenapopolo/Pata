const PROFILE_SHARES = Object.freeze({
  employee: { housing: 24, food: 24, transport: 10, internet: 7, health: 7, savings: 15, leisure: 5, contribution: 3, gift_donation: 2, other: 3 },
  student: { housing: 18, food: 30, transport: 12, internet: 10, health: 7, savings: 8, leisure: 5, contribution: 3, gift_donation: 2, other: 5 },
  self_employed: { housing: 18, food: 22, transport: 10, internet: 10, health: 6, savings: 12, leisure: 5, contribution: 3, gift_donation: 2, other: 12 },
  family: { housing: 25, food: 28, transport: 10, internet: 6, health: 8, savings: 10, leisure: 4, contribution: 4, gift_donation: 2, other: 3 },
  retired: { housing: 25, food: 25, transport: 8, internet: 5, health: 15, savings: 8, leisure: 4, contribution: 5, gift_donation: 2, other: 3 },
});

const EXCLUDED_CATEGORIES = new Set(['loan_given', 'debt_repayment']);

function isEligibleExpense(expense = {}) {
  const categoryId = String(expense.categoryId || '').trim();
  if (!categoryId || EXCLUDED_CATEGORIES.has(categoryId) || expense.neutralFlow === true) return false;
  if (['loan_given', 'repayment'].includes(expense.flowType)) return false;
  return !expense.expenseType || expense.expenseType === 'consumption';
}

function percentageUnits(rows) {
  const total = rows.reduce((sum, item) => sum + item.score, 0);
  if (!(total > 0)) return [];
  const parts = rows.map((item, index) => {
    const exact = item.score / total * 1000;
    const units = Math.floor(exact);
    return { ...item, index, units, remainder: exact - units };
  });
  let remaining = 1000 - parts.reduce((sum, item) => sum + item.units, 0);
  const order = [...parts].sort((a, b) => b.remainder - a.remainder || a.index - b.index);
  for (let index = 0; index < remaining; index += 1) order[index % order.length].units += 1;
  return parts.map((item) => ({ ...item, value: item.units / 10 }));
}

/**
 * Builds an editable first proposal for income envelopes.
 * Historical category shares are blended with established profile guidelines;
 * when no matching spending history exists, the profile guidelines are used.
 * The function is deliberately read-only: callers must let the user review
 * and save the proposal themselves.
 */
export function buildBudgetRecommendations({
  baseAmount = 0,
  categories = [],
  expenses = [],
  incomeSourceId = null,
  persona = 'employee',
} = {}) {
  const base = Math.round(Number(baseAmount));
  if (!Number.isSafeInteger(base) || base <= 0) return [];

  const sourceId = incomeSourceId && incomeSourceId !== 'all' ? String(incomeSourceId) : '';
  const eligibleCategories = (Array.isArray(categories) ? categories : [])
    .filter((category) => {
      const id = String(category?.id || '').trim();
      return id && !EXCLUDED_CATEGORIES.has(id);
    })
    .slice(0, 30);
  if (!eligibleCategories.length) return [];

  const historyByCategory = new Map();
  (Array.isArray(expenses) ? expenses : []).forEach((expense) => {
    if (!isEligibleExpense(expense)) return;
    if (sourceId && String(expense.incomeSourceId || '') !== sourceId) return;
    const categoryId = String(expense.categoryId || '').trim();
    const amount = Number(expense.amount);
    if (!Number.isFinite(amount) || amount <= 0) return;
    historyByCategory.set(categoryId, (historyByCategory.get(categoryId) || 0) + amount);
  });
  const totalHistory = [...historyByCategory.values()].reduce((sum, amount) => sum + amount, 0);
  const shares = PROFILE_SHARES[persona] || PROFILE_SHARES.employee;
  let scored = eligibleCategories.map((category) => {
    const id = String(category.id).trim();
    const historicalAmount = historyByCategory.get(id) || 0;
    const historicalShare = totalHistory > 0 ? historicalAmount / totalHistory * 100 : 0;
    const profileShare = Number(shares[id]) || 0;
    const score = totalHistory > 0
      ? historicalShare * 0.65 + profileShare * 0.35
      : profileShare;
    return { categoryId: id, score, historicalAmount };
  }).filter((item) => item.score > 0);

  if (!scored.length) return [];

  // Avoid proposing empty envelopes when a very small income is split across
  // many categories. Re-normalize the remaining proposals to a complete 100%.
  for (let attempt = 0; attempt < 3 && scored.length > 1; attempt += 1) {
    const totalScore = scored.reduce((sum, item) => sum + item.score, 0);
    const kept = scored.filter((item) => Math.round(base * item.score / totalScore) > 0);
    if (kept.length === scored.length) break;
    scored = kept;
    if (!scored.length) return [];
  }

  return percentageUnits(scored).map((item) => ({
    categoryId: item.categoryId,
    value: item.value,
    percentage: item.value,
    calculationType: 'percentage',
    frequency: 'monthly',
    amount: Math.round(base * item.value / 100),
    basedOnHistory: totalHistory > 0,
    historicalAmount: Math.round(item.historicalAmount),
  })).filter((item) => item.amount > 0);
}
