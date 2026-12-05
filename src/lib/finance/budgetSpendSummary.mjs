import { countExpenseOperations } from './expenseOperations.mjs';

export const BUDGET_SPEND_SUMMARY_VERSION = 4;

function safeAmount(value) {
  const amount = Number(value);
  return Number.isFinite(amount) && amount > 0 ? Math.round(amount) : 0;
}

function safeMap(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

function isLoanEnvelopeExpense(expense = {}) {
  return expense.flowType === 'loan_given' && String(expense.categoryId || '').trim() === 'loan_given';
}

function isConsumptionExpense(expense = {}) {
  if (expense.neutralFlow === true || isLoanEnvelopeExpense(expense)) return false;
  const type = ['consumption', 'project', 'savings', 'investment'].includes(expense.expenseType)
    ? expense.expenseType : 'consumption';
  return type === 'consumption';
}

export function isBudgetCountedExpense(expense = {}) {
  return isLoanEnvelopeExpense(expense)
    || (isConsumptionExpense(expense) && Boolean(String(expense.categoryId || '').trim()));
}

export function normalizeBudgetSpendSummary(value, month) {
  const raw = value && typeof value === 'object' ? value : {};
  const categoryTotals = {};
  const sourceCategoryTotals = {};
  for (const [categoryId, amount] of Object.entries(safeMap(raw.categoryTotals))) {
    const normalized = safeAmount(amount);
    if (categoryId && normalized > 0) categoryTotals[categoryId] = normalized;
  }
  for (const [sourceId, categories] of Object.entries(safeMap(raw.sourceCategoryTotals))) {
    const normalizedCategories = {};
    for (const [categoryId, amount] of Object.entries(safeMap(categories))) {
      const normalized = safeAmount(amount);
      if (categoryId && normalized > 0) normalizedCategories[categoryId] = normalized;
    }
    if (sourceId && Object.keys(normalizedCategories).length) sourceCategoryTotals[sourceId] = normalizedCategories;
  }
  return {
    version: BUDGET_SPEND_SUMMARY_VERSION,
    month: String(month || raw.month || ''),
    expenseCount: Math.max(0, Math.floor(Number(raw.expenseCount) || 0)),
    totalAmount: safeAmount(raw.totalAmount),
    categoryTotals,
    sourceCategoryTotals,
  };
}

export function buildBudgetSpendSummary(expenses = [], month) {
  const eligibleRows = (expenses || []).filter((expense) =>
    String(expense?.date || '').slice(0, 7) === String(month || '')
    && (isConsumptionExpense(expense) || isLoanEnvelopeExpense(expense))
  );
  let summary = normalizeBudgetSpendSummary(null, month);
  for (const expense of eligibleRows) {
    summary = applyBudgetSpendDelta(summary, expense, 1, { countOperation: false });
  }
  // Keep legacy activity counts for ordinary expenses even when no category
  // was selected; loan envelopes are intentionally excluded from this count.
  summary.expenseCount = countExpenseOperations(eligibleRows.filter((expense) => isConsumptionExpense(expense)));
  return summary;
}

export function applyBudgetSpendDelta(value, expense, direction = 1, options = {}) {
  const month = String(value?.month || '').slice(0, 7);
  const summary = normalizeBudgetSpendSummary(value, month);
  const loanEnvelope = isLoanEnvelopeExpense(expense);
  if ((!loanEnvelope && !isConsumptionExpense(expense))
    || String(expense?.date || '').slice(0, 7) !== month) return summary;

  const categoryId = String(expense.categoryId || '').trim();
  const sourceId = String(expense.incomeSourceId || 'unassigned').trim() || 'unassigned';
  const multiplier = Number(direction) < 0 ? -1 : 1;
  const amount = safeAmount(expense.amount) * multiplier;

  // A loan belongs to its own envelope, not to ordinary monthly expenses.
  if (!loanEnvelope) {
    if (options.countOperation !== false) summary.expenseCount = Math.max(0, summary.expenseCount + multiplier);
    summary.totalAmount = Math.max(0, summary.totalAmount + amount);
  }
  if (!categoryId) return summary;

  const nextCategory = Math.max(0, (Number(summary.categoryTotals[categoryId]) || 0) + amount);
  if (nextCategory) summary.categoryTotals[categoryId] = nextCategory;
  else delete summary.categoryTotals[categoryId];

  const sourceTotals = { ...safeMap(summary.sourceCategoryTotals[sourceId]) };
  const nextSource = Math.max(0, (Number(sourceTotals[categoryId]) || 0) + amount);
  if (nextSource) sourceTotals[categoryId] = nextSource;
  else delete sourceTotals[categoryId];
  const allSourceTotals = { ...summary.sourceCategoryTotals };
  if (Object.keys(sourceTotals).length) allSourceTotals[sourceId] = sourceTotals;
  else delete allSourceTotals[sourceId];
  summary.sourceCategoryTotals = allSourceTotals;
  return summary;
}

export function getBudgetSpendAmount(summary, categoryId, incomeSourceId = 'all') {
  const normalized = normalizeBudgetSpendSummary(summary, summary?.month);
  const category = String(categoryId || '').trim();
  if (!category) return 0;
  if (!incomeSourceId || incomeSourceId === 'all') {
    return Number(normalized.categoryTotals[category]) || 0;
  }
  return Number(normalized.sourceCategoryTotals[String(incomeSourceId)]?.[category]) || 0;
}
