export const BUDGET_FREQUENCIES = Object.freeze([
  { id: 'daily', label: 'Par jour', multiplier: 30 },
  { id: 'weekly', label: 'Par semaine', multiplier: 4 },
  { id: 'monthly', label: 'Par mois', multiplier: 1 },
]);

const MULTIPLIERS = Object.freeze(
  Object.fromEntries(BUDGET_FREQUENCIES.map((item) => [item.id, item.multiplier]))
);

export function calculateBudgetLine(item = {}, baseAmount = 0) {
  const calculationType = item.calculationType === 'percentage' ? 'percentage' : 'amount';
  const frequency = Object.prototype.hasOwnProperty.call(MULTIPLIERS, item.frequency)
    ? item.frequency : 'monthly';
  const rawValue = item.value ?? item.percentage ?? item.amount ?? 0;
  const value = Number(rawValue);
  if (!Number.isFinite(value) || value < 0 || value > (calculationType === 'percentage' ? 100 : 1_000_000_000)) {
    return {
      categoryId: String(item.categoryId || ''),
      value: 0,
      calculationType,
      frequency,
      amount: 0,
      valid: false,
    };
  }

  const base = Math.max(0, Number(baseAmount) || 0);
  const perOccurrence = calculationType === 'percentage'
    ? base * value / 100
    : value;
  const amount = Math.round(perOccurrence * MULTIPLIERS[frequency]);

  return {
    categoryId: String(item.categoryId || '').trim(),
    value,
    calculationType,
    frequency,
    amount: Number.isSafeInteger(amount) ? amount : 0,
    valid: Number.isSafeInteger(amount) && amount >= 0,
  };
}

export function calculateBudgetPlan(items = [], baseAmount = 0) {
  const rows = (Array.isArray(items) ? items : []).map((item) => calculateBudgetLine(item, baseAmount));
  return {
    rows,
    total: rows.reduce((sum, item) => sum + (item.valid ? item.amount : 0), 0),
    valid: rows.every((item) => item.valid && item.categoryId),
    percentageTotal: rows.reduce((sum, item) => sum + (item.valid && item.calculationType === 'percentage'
      ? item.value * MULTIPLIERS[item.frequency] : 0), 0),
  };
}

export function restoreBudgetPlannerLine(budget = {}) {
  const hasStoredValue = budget.value !== undefined && budget.value !== null && budget.value !== '';
  return {
    categoryId: String(budget.categoryId || ''),
    value: String(hasStoredValue ? budget.value : (Number(budget.amount) || 0)),
    calculationType: budget.calculationType === 'percentage' ? 'percentage' : 'amount',
    frequency: Object.prototype.hasOwnProperty.call(MULTIPLIERS, budget.frequency)
      ? budget.frequency : 'monthly',
  };
}


const BUDGET_DATE_KEY = /^\d{4}-\d{2}-\d{2}$/;

function validBudgetDate(value) {
  const key = String(value || '').slice(0, 10);
  if (!BUDGET_DATE_KEY.test(key)) return '';
  const [year, month, day] = key.split('-').map(Number);
  const parsed = new Date(Date.UTC(year, month - 1, day));
  return parsed.getUTCFullYear() === year && parsed.getUTCMonth() === month - 1 && parsed.getUTCDate() === day
    ? key
    : '';
}

export function getBudgetTrackingStartDate(budget = {}, month = '') {
  const stored = validBudgetDate(budget.trackingStartDate);
  if (stored) return stored;
  const monthKey = String(month || '').slice(0, 7);
  return /^\d{4}-\d{2}$/.test(monthKey) ? monthKey + '-01' : '';
}

export function isExpenseInBudgetTrackingPeriod(expense = {}, budget = {}, month = '') {
  const expenseDate = validBudgetDate(expense.date);
  if (!expenseDate) return false;
  const monthKey = String(month || '').slice(0, 7);
  if (monthKey && expenseDate.slice(0, 7) !== monthKey) return false;
  const startDate = getBudgetTrackingStartDate(budget, monthKey);
  return !startDate || expenseDate >= startDate;
}

export function calculateBudgetEnvelopeSpent(budget = {}, expenses = [], month = '') {
  const categoryId = String(budget.categoryId || '').trim();
  if (!categoryId) return 0;
  return (Array.isArray(expenses) ? expenses : []).reduce((sum, expense) => {
    if (String(expense?.categoryId || '').trim() !== categoryId
      || !isExpenseInBudgetTrackingPeriod(expense, budget, month)) return sum;
    const amount = Number(expense?.amount);
    return sum + (Number.isFinite(amount) && amount > 0 ? Math.round(amount) : 0);
  }, 0);
}

/**
 * The source balance already excludes money spent before today. Keep aside
 * only the still-unspent part of other envelopes; spent envelope amounts must
 * not be reserved a second time.
 */
export function calculateBudgetAvailableToAllocate({
  sourceRemaining = 0,
  budgets = [],
  expenses = [],
  month = '',
  excludeCategoryIds = [],
} = {}) {
  const remaining = Number(sourceRemaining);
  if (!Number.isFinite(remaining) || remaining <= 0) return 0;
  const excluded = new Set((Array.isArray(excludeCategoryIds) ? excludeCategoryIds : [])
    .map((id) => String(id || '').trim()).filter(Boolean));
  const reserved = (Array.isArray(budgets) ? budgets : []).reduce((sum, budget) => {
    const categoryId = String(budget?.categoryId || '').trim();
    if (!categoryId || excluded.has(categoryId)) return sum;
    const amount = Number(budget?.amount);
    if (!Number.isFinite(amount) || amount <= 0) return sum;
    const spent = calculateBudgetEnvelopeSpent(budget, expenses, month);
    return sum + Math.max(0, amount - spent);
  }, 0);
  return Math.max(0, Math.round(remaining) - Math.round(reserved));
}
