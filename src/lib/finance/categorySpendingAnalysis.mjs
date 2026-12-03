const amountOf = (value) => {
  const amount = Number(value);
  return Number.isFinite(amount) && amount > 0 ? Math.round(amount) : 0;
};

const dateOf = (value) => {
  if (typeof value === 'string') return value.slice(0, 10);
  if (value?.toDate) return value.toDate().toISOString().slice(0, 10);
  return '';
};

const formatName = (id, categories) => {
  const found = categories.find((item) => String(item.id) === id);
  return String(found?.name || found?.label || id || 'Autres').slice(0, 60);
};

const monthKeysInRange = (start, end) => {
  const cursor = new Date(start.slice(0, 7) + '-01T00:00:00.000Z');
  const last = new Date(end.slice(0, 7) + '-01T00:00:00.000Z');
  const months = [];
  while (cursor <= last && months.length < 36) {
    months.push(cursor.getUTCFullYear() + '-' + String(cursor.getUTCMonth() + 1).padStart(2, '0'));
    cursor.setUTCMonth(cursor.getUTCMonth() + 1);
  }
  return months;
};

/**
 * Analyse locale des dépenses courantes strictement limitées à la période choisie.
 * Une projection n'est calculée que pour le mois courant depuis son premier jour.
 */
export function buildCategorySpendingAnalysis({
  expenses = [],
  categories = [],
  budgets = [],
  targets = [],
  today = new Date().toISOString().slice(0, 10),
  rangeStart = '',
  rangeEnd = '',
  smallPurchaseThreshold = 1000,
} = {}) {
  const currentDate = dateOf(today);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(currentDate)) return [];
  const start = dateOf(rangeStart) || currentDate.slice(0, 7) + '-01';
  const end = dateOf(rangeEnd) || currentDate;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(start) || !/^\d{4}-\d{2}-\d{2}$/.test(end) || start > end) return [];

  const periodDays = Math.round((Date.parse(end + 'T00:00:00Z') - Date.parse(start + 'T00:00:00Z')) / 86400000) + 1;
  const months = monthKeysInRange(start, end);
  const isCurrentMonthToDate = months.length === 1 && start === currentDate.slice(0, 7) + '-01' && end === currentDate;
  const currentMonthDays = new Date(Date.UTC(Number(currentDate.slice(0, 4)), Number(currentDate.slice(5, 7)), 0)).getUTCDate();
  const elapsedCurrentMonthDays = Number(currentDate.slice(8, 10));
  const threshold = Math.max(1, amountOf(smallPurchaseThreshold));
  const endWeekDate = new Date(end + 'T12:00:00.000Z');
  endWeekDate.setUTCDate(endWeekDate.getUTCDate() - ((endWeekDate.getUTCDay() + 6) % 7));
  const endWeekStart = endWeekDate.toISOString().slice(0, 10);
  const selectedWeekRangeStart = endWeekStart > start ? endWeekStart : start;
  const totals = new Map();

  for (const expense of expenses) {
    const date = dateOf(expense?.date);
    if (!date || date < start || date > end) continue;
    if (expense?.neutralFlow === true || expense?.flowType === 'loan_given'
      || expense?.categoryId === 'loan_given' || expense?.categoryId === 'debt_repayment'
      || (expense?.expenseType && expense.expenseType !== 'consumption')) continue;
    const amount = amountOf(expense?.amount);
    if (!amount) continue;
    const id = String(expense?.categoryId || 'other');
    const item = totals.get(id) || {
      id, name: formatName(id, categories), total: 0, count: 0,
      smallCount: 0, smallTotal: 0, todayTotal: 0, weekTotal: 0, days: new Set(), largest: [],
    };
    item.total += amount;
    if (date === end) item.todayTotal += amount;
    if (date >= selectedWeekRangeStart && date <= end) item.weekTotal += amount;
    item.count += 1;
    item.days.add(date);
    if (amount <= threshold) { item.smallCount += 1; item.smallTotal += amount; }
    item.largest.push({
      amount, date,
      description: String(expense?.note || expense?.details || item.name).trim().slice(0, 70),
    });
    totals.set(id, item);
  }

  const lastDayOfEndMonth = String(new Date(Date.UTC(Number(end.slice(0, 4)), Number(end.slice(5, 7)), 0)).getUTCDate()).padStart(2, '0');
  const includeMonthlyTarget = months.length === 1 && start.slice(8, 10) === '01'
    && (end.slice(8, 10) === lastDayOfEndMonth || end === currentDate);

  return [...totals.values()].map((item) => {
    const relevantBudgets = budgets.filter((entry) => months.includes(entry.month)
      && entry.categoryId === item.id
      && (!entry.incomeSourceId || entry.incomeSourceId === 'all'));
    const budgetAmount = relevantBudgets.length
      ? relevantBudgets.reduce((sum, entry) => sum + amountOf(entry.amount), 0)
      : null;
    const enoughData = isCurrentMonthToDate && elapsedCurrentMonthDays >= 3 && item.days.size >= 3;
    const projected = enoughData ? Math.round(item.total / elapsedCurrentMonthDays * currentMonthDays) : null;
    const targetInfos = targets.filter((entry) => {
      const targetCategoryId = String(entry?.categoryId || entry?.category || '');
      const targetPeriod = String(entry?.period || '').toLowerCase();
      return targetCategoryId === item.id && amountOf(entry?.amount) > 0
        && (['daily', 'weekly'].includes(targetPeriod) || (targetPeriod === 'monthly' && includeMonthlyTarget));
    }).map((entry) => {
        const targetAmount = amountOf(entry.amount);
        const actual = entry.period === 'daily' ? item.todayTotal
          : entry.period === 'weekly' ? item.weekTotal : item.total;
        return { period: String(entry.period || '').toLowerCase(), amount: targetAmount, actual, status: actual > targetAmount ? 'over' : 'within' };
      });
    const firstMonth = new Date(start.slice(0, 7) + '-01T00:00:00.000Z');
    const daysInStartMonth = new Date(Date.UTC(firstMonth.getUTCFullYear(), firstMonth.getUTCMonth() + 1, 0)).getUTCDate();
    const dailyBudgetPace = budgetAmount == null || months.length !== 1 ? null : Math.ceil(budgetAmount / daysInStartMonth);
    const weeklyBudgetPace = dailyBudgetPace == null ? null : dailyBudgetPace * 7;
    return {
      id: item.id, name: item.name, total: item.total, count: item.count,
      average: Math.round(item.total / Math.max(1, item.count)),
      smallCount: item.smallCount, smallTotal: item.smallTotal,
      targets: targetInfos, daysObserved: item.days.size, projected,
      projectionReliable: enoughData, budget: budgetAmount, dailyBudgetPace, weeklyBudgetPace,
      budgetStatus: budgetAmount == null || projected == null ? 'unknown' : projected > budgetAmount ? 'at-risk' : 'on-track',
      largest: item.largest.sort((a, b) => b.amount - a.amount).slice(0, 3),
    };
  }).sort((a, b) => b.total - a.total);
}