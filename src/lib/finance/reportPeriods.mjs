const isDateKey = (value) => /^\d{4}-\d{2}-\d{2}$/.test(String(value || ''));

const toUtcDate = (value) => {
  if (!isDateKey(value)) return null;
  const [year, month, day] = value.split('-').map(Number);
  return new Date(Date.UTC(year, month - 1, day));
};

const toDateKey = (date) => date.toISOString().slice(0, 10);

const addDays = (dateKey, amount) => {
  const date = toUtcDate(dateKey);
  if (!date) return '';
  date.setUTCDate(date.getUTCDate() + amount);
  return toDateKey(date);
};

export function buildPreviousReportRange(start, end, periodType = 'custom') {
  if (!isDateKey(start) || !isDateKey(end) || start > end) return null;

  if (periodType === 'month' && start.slice(8, 10) === '01' && start.slice(0, 7) === end.slice(0, 7)) {
    const [year, month] = start.slice(0, 7).split('-').map(Number);
    const previous = new Date(Date.UTC(year, month - 2, 1));
    const previousEnd = new Date(Date.UTC(previous.getUTCFullYear(), previous.getUTCMonth() + 1, 0));
    return { start: toDateKey(previous), end: toDateKey(previousEnd) };
  }

  if (periodType === 'year' && start.slice(5) === '01-01' && end.slice(5) === '12-31') {
    const previousYear = Number(start.slice(0, 4)) - 1;
    return { start: previousYear + '-01-01', end: previousYear + '-12-31' };
  }

  const startDate = toUtcDate(start);
  const endDate = toUtcDate(end);
  const dayCount = Math.round((endDate.getTime() - startDate.getTime()) / 86400000) + 1;
  const previousEnd = addDays(start, -1);
  return { start: addDays(previousEnd, -(dayCount - 1)), end: previousEnd };
}

export function getMondayWeekStart(dateKey) {
  const date = toUtcDate(dateKey);
  if (!date) return '';
  date.setUTCDate(date.getUTCDate() - ((date.getUTCDay() + 6) % 7));
  return toDateKey(date);
}
export function isReportMonthFullyCovered(start, end, monthKey) {
  if (!isDateKey(start) || !isDateKey(end) || start > end || !/^\\d{4}-\\d{2}$/.test(String(monthKey || ''))) return false;
  const [year, month] = monthKey.split('-').map(Number);
  if (month < 1 || month > 12) return false;
  const monthStart = monthKey + '-01';
  const monthEnd = toDateKey(new Date(Date.UTC(year, month, 0)));
  return start <= monthStart && end >= monthEnd;
}
