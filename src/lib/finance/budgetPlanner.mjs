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

function timestampParts(value) {
  if (value && Number.isFinite(Number(value.seconds))) {
    const seconds = Number(value.seconds);
    const nanoseconds = Number(value.nanoseconds) || 0;
    return Number.isFinite(seconds) ? { seconds, nanoseconds } : null;
  }
  let milliseconds = NaN;
  if (value instanceof Date) milliseconds = value.getTime();
  else if (value && typeof value.toDate === 'function') milliseconds = value.toDate().getTime();
  else if (typeof value === 'number') milliseconds = value;
  else if (typeof value === 'string') milliseconds = Date.parse(value);
  if (!Number.isFinite(milliseconds)) return null;
  const seconds = Math.floor(milliseconds / 1000);
  return { seconds, nanoseconds: Math.round((milliseconds - seconds * 1000) * 1_000_000) };
}

function compareTimestamps(left, right) {
  const a = timestampParts(left);
  const b = timestampParts(right);
  if (!a || !b) return null;
  if (a.seconds !== b.seconds) return a.seconds < b.seconds ? -1 : 1;
  if (a.nanoseconds !== b.nanoseconds) return a.nanoseconds < b.nanoseconds ? -1 : 1;
  return 0;
}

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

  // Newly saved budgets use trackingStartAt. Existing budgets already have a
  // createdAt timestamp, fixing same-day history without a data migration.
  const trackingStartAt = budget.trackingStartAt ?? budget.createdAt;
  if (trackingStartAt != null) {
    const comparison = compareTimestamps(expense.createdAt, trackingStartAt);
    if (comparison !== null) return comparison >= 0;
    const startDate = getBudgetTrackingStartDate(budget, monthKey);
    return !startDate || expenseDate > startDate;
  }

  // Very old budget records without timestamps retain their original date boundary.
  const startDate = getBudgetTrackingStartDate(budget, monthKey);
  return !startDate || expenseDate >= startDate;
}

function isTrackableBudgetExpense(expense = {}) {
  const loanEnvelope = expense.flowType === 'loan_given'
    && String(expense.categoryId || '').trim() === 'loan_given';
  if (loanEnvelope) return true;
  if (expense.neutralFlow === true) return false;
  const type = ['consumption', 'project', 'savings', 'investment'].includes(expense.expenseType)
    ? expense.expenseType : 'consumption';
  return type === 'consumption' && Boolean(String(expense.categoryId || '').trim());
}

export function calculateBudgetEnvelopeSpent(budget = {}, expenses = [], month = '') {
  const categoryId = String(budget.categoryId || '').trim();
  const sourceId = String(budget.incomeSourceId || 'all');
  if (!categoryId) return 0;
  return (Array.isArray(expenses) ? expenses : []).reduce((sum, expense) => {
    if (String(expense?.categoryId || '').trim() !== categoryId
      || (sourceId !== 'all' && String(expense?.incomeSourceId || '') !== sourceId)
      || !isTrackableBudgetExpense(expense)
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

/**
 * Summarize only active budget envelopes.
 * Expense categories without an envelope can contain historical spending,
 * but those operations must never reduce the remaining amount of this plan.
 */
export function calculateBudgetEnvelopeTotals(categories = []) {
  return (Array.isArray(categories) ? categories : []).reduce((totals, category) => {
    const hasActiveEnvelope = Boolean(category?.budgetId)
      && Number.isFinite(Number(category?.allocated))
      && Number(category.allocated) > 0;
    if (!hasActiveEnvelope) return totals;

    const allocated = Math.round(Number(category.allocated));
    const spent = Math.round(Math.max(0, Number(category.spent) || 0));
    totals.allocated += allocated;
    totals.spent += spent;
    totals.remaining += allocated - spent;
    return totals;
  }, { allocated: 0, spent: 0, remaining: 0 });
}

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
