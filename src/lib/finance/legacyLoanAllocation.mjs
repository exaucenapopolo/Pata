function normalizeSourceName(value) {
  return String(value || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .toLocaleLowerCase('fr-CM').replace(/[^a-z0-9]+/g, ' ').trim();
}
function isUsableFundingSource(income) {
  if (!income || income.cashPocket === true || income.flowType === 'cash_withdrawal') return false;
  if (income.flowType === 'debt_borrowed' || income.categoryId === 'debt_borrowed') return income.availableAsFunding === true;
  return income.neutralFlow !== true;
}
export function allocateLegacyLoanFunding(loan = {}, incomes = [], spentTotals = {}) {
  const amount = Math.max(0, Math.round(Number(loan.amount) || 0));
  if (!amount) return [];
  const eligible = (Array.isArray(incomes) ? incomes : []).filter((income) =>
    income?.id && isUsableFundingSource(income) && (!income.projectId || income.projectId === loan.projectId)
  );
  const sourceName = normalizeSourceName(loan.incomeSourceName);
  const nameMatches = sourceName ? eligible.filter((income) => normalizeSourceName(income.source) === sourceName) : [];
  if (nameMatches.length === 1) return [{
    incomeSourceId: String(nameMatches[0].id),
    incomeSourceName: String(nameMatches[0].source || 'Revenu sans nom'),
    amount,
  }];
  const loanDate = String(loan.date || '').slice(0, 10);
  const dated = loanDate ? eligible.filter((income) => !income.date || String(income.date).slice(0, 10) <= loanDate) : [];
  const candidates = dated.length ? dated : eligible;
  const remainingOf = (income) => Math.max(0, (Number(income.amount) || 0) - (Number(spentTotals[income.id]) || 0));
  const ordered = [...candidates].sort((a, b) => remainingOf(a) - remainingOf(b)
    || String(a.date || '').localeCompare(String(b.date || '')));
  let remaining = amount;
  const allocations = [];
  for (const income of ordered) {
    if (remaining <= 0) break;
    const available = remainingOf(income);
    if (available <= 0) continue;
    const allocated = Math.min(available, remaining);
    allocations.push({ incomeSourceId: String(income.id), incomeSourceName: String(income.source || 'Revenu sans nom'), amount: allocated });
    remaining -= allocated;
  }
  if (remaining > 0 && ordered.length) {
    const fallback = [...ordered].sort((a, b) => remainingOf(b) - remainingOf(a)
      || (Number(b.amount) || 0) - (Number(a.amount) || 0))[0];
    const existing = allocations.find((item) => item.incomeSourceId === String(fallback.id));
    if (existing) existing.amount += remaining;
    else allocations.push({ incomeSourceId: String(fallback.id), incomeSourceName: String(fallback.source || 'Revenu sans nom'), amount: remaining });
  }
  return allocations;
}
