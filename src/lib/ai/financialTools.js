import { FieldValue } from 'firebase-admin/firestore';
import { adminDb } from '@/lib/firebase/admin';
import { incomeMatchesMobileMoneyProvider } from '@/lib/finance/cashWithdrawal.mjs';
import { buildRecurringExpensePatterns } from '@/lib/notifications/recurringExpenses.mjs';
import { BUDGET_SPEND_SUMMARY_VERSION, applyBudgetSpendDelta, buildBudgetSpendSummary, normalizeBudgetSpendSummary } from '@/lib/finance/budgetSpendSummary.mjs';
import { calculateBudgetEnvelopeSpent, isExpenseInBudgetTrackingPeriod } from '@/lib/finance/budgetPlanner.mjs';
import { buildBudgetRunway } from '@/lib/finance/budgetRunway.mjs';
import { getExpenseOperationKeys } from '@/lib/finance/expenseOperations.mjs';
import { isIncomeCountedAsSource } from '@/lib/finance/incomeBalances.mjs';

const EXPENSE_CATEGORIES = [
  'food', 'transport', 'housing', 'internet', 'health', 'leisure', 'gift_donation',
  'investment', 'contribution', 'savings', 'debt_repayment', 'loan_given', 'other',
];
const INCOME_CATEGORIES = ['salary', 'business', 'sales', 'commission', 'rental', 'pension', 'gift', 'debt_repayment_received', 'debt_borrowed', 'other_income'];
const FREQUENCIES = ['daily', 'weekly', 'monthly'];
const FREE_EXPENSE_LIMIT = 60;
const FREE_CREATE_LIMITS = { incomes: 2, budgets: 2, goals: 1, vitalForecasts: 1, durationForecasts: 1 };

function incrementFreeQuota(userData, type, count = 1) {
  if (isPremium(userData)) return null;
  const currentMonth = monthKey();
  const previous = userData.monthlyStats || {};
  const stats = previous.lastResetMonth === currentMonth
    ? { ...previous }
    : { expenses: 0, incomes: 0, budgets: 0, goals: 0, vitalForecasts: 0, durationForecasts: 0, lastResetMonth: currentMonth };
  const limit = FREE_CREATE_LIMITS[type];
  if (!limit) throw new Error('Type de création non reconnu.');
  const current = Number(stats[type]) || 0;
  if (current + count > limit) {
    const label = type === 'incomes' ? 'revenus' : type === 'budgets' ? 'budgets' : type === 'goals' ? 'objectifs' : 'prévisions';
    throw new Error(`Tu as atteint la limite gratuite de ${limit} ${label} par mois. Passe à Premium pour continuer.`);
  }
  stats[type] = current + count;
  stats.lastResetMonth = currentMonth;
  return stats;
}

const todayDouala = () => new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Africa/Douala', year: 'numeric', month: '2-digit', day: '2-digit',
}).format(new Date());

function buildBudgetImpactRunway(budget = {}, expenseRows = [], planned = 0, remaining = 0, transactionDate = '') {
  const today = todayDouala();
  const expenseDate = String(transactionDate || today).slice(0, 10);
  const asOfDate = expenseDate > today ? expenseDate : today;
  const month = asOfDate.slice(0, 7);
  if (String(budget.month || expenseDate).slice(0, 7) !== month) return null;
  const categoryId = String(budget.categoryId || '').trim();
  const sourceId = String(budget.incomeSourceId || 'all');
  if (!categoryId) return null;
  const history = (Array.isArray(expenseRows) ? expenseRows : []).filter((expense) =>
    String(expense?.categoryId || '').trim() === categoryId
    && (sourceId === 'all' || String(expense?.incomeSourceId || '') === sourceId)
    && isExpenseInBudgetTrackingPeriod(expense, budget, month)
  );
  if (Number(planned) > 0) history.push({
    amount: Number(planned), categoryId, incomeSourceId: sourceId,
    date: expenseDate, expenseType: 'consumption', flowType: 'normal', neutralFlow: false,
  });
  return buildBudgetRunway({ expenses: history, remaining, asOfDate });
}

const asPositiveMoney = (value, label = 'Montant') => {
  const amount = Math.round(Number(value));
  if (!Number.isFinite(amount) || amount <= 0 || amount > 1_000_000_000) {
    throw new Error(`${label} invalide. Indique un montant positif en FCFA.`);
  }
  return amount;
};

const cleanText = (value, max = 180) => String(value ?? '').trim().slice(0, max);
function readOptionalTransactionMetadata(input = {}, previous = {}) {
  const rawTime = input.time === undefined ? previous.time : input.time;
  const time = /^([01]\d|2[0-3]):[0-5]\d$/.test(String(rawTime || '')) ? String(rawTime) : '';
  const rawLatitude = input.latitude === undefined ? previous.latitude : input.latitude;
  const rawLongitude = input.longitude === undefined ? previous.longitude : input.longitude;
  const latitude = rawLatitude === null || rawLatitude === '' ? null : Number(rawLatitude);
  const longitude = rawLongitude === null || rawLongitude === '' ? null : Number(rawLongitude);
  const validCoordinates = Number.isFinite(latitude) && latitude >= -90 && latitude <= 90
    && Number.isFinite(longitude) && longitude >= -180 && longitude <= 180;
  const rawAccuracy = input.locationAccuracy === undefined ? previous.locationAccuracy : input.locationAccuracy;
  const accuracy = rawAccuracy === null || rawAccuracy === '' ? null : Number(rawAccuracy);
  const methods = ['cash', 'mtn_momo', 'orange_money', 'bank_transfer', 'card', 'other'];
  const rawMethod = input.paymentMethod === undefined ? previous.paymentMethod : input.paymentMethod;
  const paymentMethod = methods.includes(String(rawMethod || '')) ? String(rawMethod) : '';
  return {
    time,
    locationLabel: cleanText(input.locationLabel === undefined ? previous.locationLabel : input.locationLabel, 160),
    paymentMethod,
    details: cleanText(input.details === undefined ? previous.details : input.details, 160),
    latitude: validCoordinates ? latitude : null,
    longitude: validCoordinates ? longitude : null,
    locationAccuracy: Number.isFinite(accuracy) && accuracy >= 0 && accuracy <= 100000 ? Math.round(accuracy) : null,
  };
}

const userRefFor = (uid) => adminDb.collection('users').doc(uid);
const subcol = (uid, name) => userRefFor(uid).collection(name);

function toDate(value, fallback = null) {
  if (!value) return fallback;
  let date;
  if (value instanceof Date) date = value;
  else if (typeof value?.toDate === 'function') date = value.toDate();
  else date = new Date(value);
  return Number.isNaN(date.getTime()) ? fallback : date;
}

function isPremium(data) {
  const expiry = toDate(data?.premiumUntil);
  return Boolean(expiry && expiry.getTime() > Date.now());
}

function monthKey(date = new Date()) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Douala', year: 'numeric', month: '2-digit' }).format(date);
}

async function assertExpenseCategory(uid, value) {
  const rawCategoryId = cleanText(value, 80);
  const categoryId = ['airtime', 'telecom', 'telecom_internet'].includes(rawCategoryId) ? 'internet' : rawCategoryId;
  if (!categoryId) throw new Error('Catégorie de dépense manquante.');
  if (EXPENSE_CATEGORIES.includes(categoryId)) return categoryId;
  const categorySnapshot = await subcol(uid, 'categories').doc(categoryId).get();
  if (!categorySnapshot.exists || categorySnapshot.data()?.type !== 'expense') {
    throw new Error('Cette catégorie de dépense est introuvable. Choisis une catégorie existante dans Pata.');
  }
  return categoryId;
}

function normalizeName(value) {
  return String(value || '')
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

function resolveSource(incomes, requestedId, requestedName) {
  const id = cleanText(requestedId, 150);
  const name = cleanText(requestedName, 150);
  if (id && id !== 'all') {
    const exact = incomes.find((item) => item.id === id);
    if (!exact) throw new Error('La source de revenu sélectionnée est introuvable. Je n’ai donc pas enregistré la dépense.');
    if (name) {
      const sameName = incomes.filter((item) => normalizeName(item.source) === normalizeName(name));
      // An explicit, valid ID disambiguates duplicated source names.
      if (sameName.length === 1 && sameName[0].id !== exact.id) throw new Error('Le nom de la source ne correspond pas à son identifiant. Je n’ai pas enregistré la dépense.');
    }
    return { id: exact.id, name: exact.source || 'Revenu sans nom' };
  }
  if (name && !['all', 'tous', 'tous les revenus', 'revenus'].includes(normalizeName(name))) {
    const normalized = normalizeName(name);
    const matches = incomes.filter((item) => normalizeName(item.source) === normalized);
    if (matches.length === 1) return { id: matches[0].id, name: matches[0].source };
    if (matches.length > 1) throw new Error(`Plusieurs revenus portent le nom « ${name} ». Précise lequel (date ou montant) avant l’enregistrement.`);
    throw new Error(`Je ne trouve pas de revenu nommé « ${name} ». Vérifie le nom exact de la source dans Pata.`);
  }
  return { id: 'all', name: 'Tous les revenus' };
}

function buildIncomeBalances(incomes, expenses) {
  return incomes.map((income) => {
    const spent = expenses
      .filter((expense) => expense.incomeSourceId === income.id)
      .reduce((sum, expense) => sum + (Number(expense.amount) || 0), 0);
    return {
      ...income,
      remaining: Math.max(0, (Number(income.amount) || 0) - spent),
    };
  });
}

function normalizeIncomeSpentTotals(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const totals = {};
  for (const [rawId, rawAmount] of Object.entries(value)) {
    const id = String(rawId || '').trim();
    const amount = Number(rawAmount);
    if (!id || id.includes('/') || !Number.isFinite(amount)) continue;
    totals[id] = Math.max(0, Math.round(amount));
  }
  return totals;
}

function calculateIncomeSpentTotals(expenses = []) {
  const totals = {};
  for (const expense of expenses) {
    const incomeId = String(expense?.incomeSourceId || '').trim();
    const amount = Number(expense?.amount);
    if (!incomeId || incomeId === 'external' || incomeId.includes('/') || !Number.isFinite(amount) || amount <= 0) continue;
    totals[incomeId] = (Number(totals[incomeId]) || 0) + amount;
  }
  return normalizeIncomeSpentTotals(totals);
}

function buildIncomeBalancesFromTotals(incomes, spentTotals = {}) {
  return incomes.map((income) => {
    const spent = Math.max(0, Number(spentTotals[income.id]) || 0);
    return {
      ...income,
      spent,
      remaining: Math.max(0, (Number(income.amount) || 0) - spent),
    };
  });
}

function applyIncomeSpendAllocations(spentTotals, allocations, direction = 1) {
  const next = { ...normalizeIncomeSpentTotals(spentTotals) };
  for (const allocation of allocations || []) {
    const incomeId = String(allocation?.income?.id || '').trim();
    const amount = Number(allocation?.amount);
    if (!incomeId || incomeId === 'external' || incomeId.includes('/') || !Number.isFinite(amount)) continue;
    next[incomeId] = Math.max(0, (Number(next[incomeId]) || 0) + direction * amount);
  }
  return next;
}

function getExpenseTypeForBudget(expense) {
  return ['consumption', 'project', 'savings', 'investment'].includes(expense?.expenseType)
    ? expense.expenseType : 'consumption';
}

export async function createExpenseForUser(uid, input, { countQuota = true, sourceOverride = null, idempotencyKey = null, idempotencyFingerprint = null, externalFunding = false, skipBudgetConfirmation = false, premiumOnly = false } = {}) {
  const amount = asPositiveMoney(input.amount, 'Dépense');
  const flowType = cleanText(input.flowType || (input.repaymentDebtId ? 'repayment' : 'normal'), 30);
  const cashWithdrawal = flowType === 'cash_withdrawal';
  if (!['normal', 'loan_given', 'repayment', 'cash_withdrawal'].includes(flowType)) throw new Error('Type de mouvement financier invalide.');
  const categoryId = cashWithdrawal ? 'other' : await assertExpenseCategory(uid, input.categoryId || input.category || (flowType === 'loan_given' ? 'loan_given' : flowType === 'repayment' ? 'debt_repayment' : 'other'));
  if (flowType === 'normal' && ['loan_given', 'debt_repayment'].includes(categoryId)) throw new Error('Utilise le type de mouvement correspondant pour enregistrer un prêt ou un remboursement.');
  if (flowType === 'loan_given' && categoryId !== 'loan_given') throw new Error('Catégorie de prêt accordé invalide.');
  if (flowType === 'repayment' && categoryId !== 'debt_repayment') throw new Error('Catégorie de remboursement invalide.');
  const person = cleanText(input.person, 100);
  const phone = cleanText(input.phone, 30);
  const dueDate = String(input.dueDate || '').trim();
  const repaymentDebtId = cleanText(input.repaymentDebtId, 150);
  if (flowType === 'loan_given' && !person) throw new Error('Indique le nom de la personne à qui tu as prêté cet argent.');
  if (flowType === 'loan_given' && dueDate && !/^\d{4}-\d{2}-\d{2}$/.test(dueDate)) throw new Error('La date d’échéance du prêt est invalide.');
  if (flowType === 'repayment' && (!repaymentDebtId || categoryId !== 'debt_repayment')) throw new Error('Choisis la dette à rembourser avant de continuer.');
  if (flowType !== 'repayment' && repaymentDebtId) throw new Error('Ce remboursement n’est pas associé à une dette valide.');
  if (cashWithdrawal && repaymentDebtId) throw new Error('Un retrait Mobile Money ne peut pas être classé comme remboursement de dette.');
  const cashWithdrawalProvider = cashWithdrawal ? cleanText(input.cashWithdrawalProvider, 30) : '';
  if (cashWithdrawal && !['mtn_momo', 'orange_money'].includes(cashWithdrawalProvider)) throw new Error('Opérateur Mobile Money invalide pour ce retrait.');
  const expenseType = cashWithdrawal ? 'consumption' : cleanText(input.expenseType || 'consumption', 30);
  if (!['consumption', 'project', 'savings', 'investment'].includes(expenseType)) throw new Error('Choisis une nature de sortie valide.');
  const projectId = cleanText(input.projectId, 150);
  if (expenseType === 'project' && !projectId) throw new Error('Sélectionne le projet concerné.');
  if (expenseType !== 'project' && projectId) throw new Error('Associe un projet uniquement à une sortie de type projet.');
  const note = cleanText(input.note, 250);
  const optionalMetadata = readOptionalTransactionMetadata(input);
  if (input.date && !/^\d{4}-\d{2}-\d{2}$/.test(String(input.date))) {
    throw new Error('Date invalide. Utilise le format AAAA-MM-JJ.');
  }
  const date = input.date || todayDouala();
  const userRef = userRefFor(uid);
  const incomesQuery = subcol(uid, 'incomes');
  const expensesQuery = subcol(uid, 'expenses');
  const now = new Date();
  const currentMonth = monthKey(now);
  const todayKey = todayDouala();
  const historyStart = new Date(`${todayKey}T12:00:00.000Z`);
  historyStart.setUTCDate(historyStart.getUTCDate() - 150);
  const recentHistoryStart = historyStart.toISOString().slice(0, 10);
  const selectedMonthStart = String(date).slice(0, 7) + '-01';
  const [selectedYear, selectedMonthNumber] = String(date).slice(0, 7).split('-').map(Number);
  const selectedMonthEnd = new Date(Date.UTC(selectedYear, selectedMonthNumber, 0)).toISOString().slice(0, 10);
  const expenseCollection = subcol(uid, 'expenses');
  const needsBudgetCheck = !cashWithdrawal && (flowType === 'loan_given' || expenseType === 'consumption');
  const newDebtRef = flowType === 'loan_given' ? subcol(uid, 'debts').doc() : null;
  const repaymentDebtRef = flowType === 'repayment' ? subcol(uid, 'debts').doc(repaymentDebtId) : null;
  const smsImportId = cleanText(input.smsImportId, 80);
  const cashPocketAmount = cashWithdrawal
    ? asPositiveMoney(input.cashPocketAmount === undefined ? amount : input.cashPocketAmount, 'Montant reçu en espèces')
    : amount;
  const cashWalletRef = cashWithdrawal ? (smsImportId ? subcol(uid, 'incomes').doc('cash_' + smsImportId) : subcol(uid, 'incomes').doc()) : null;
  const idempotencyRef = idempotencyKey
    ? subcol(uid, 'ai_actions').doc(String(idempotencyKey).replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 140))
    : null;

  return adminDb.runTransaction(async (transaction) => {
    const budgetQuery = subcol(uid, 'budgets').where('month', '==', String(date).slice(0, 7));
    const recentHistoryQuery = expensesQuery
      .where('date', '>=', recentHistoryStart)
      .where('date', '<=', todayKey)
      .orderBy('date', 'desc')
      .limit(500);
    const budgetSpendSummaryRef = subcol(uid, 'budgetSpendSummaries').doc(String(date).slice(0, 7));
    const budgetExpensesQuery = expensesQuery
      .where('date', '>=', selectedMonthStart)
      .where('date', '<=', selectedMonthEnd);
    const readTasks = [transaction.get(userRef), transaction.get(incomesQuery)];
    if (needsBudgetCheck) {
      readTasks.push(transaction.get(budgetQuery), transaction.get(budgetSpendSummaryRef), transaction.get(budgetExpensesQuery));
    }
    if (idempotencyRef) readTasks.push(transaction.get(idempotencyRef));
    if (newDebtRef) readTasks.push(transaction.get(subcol(uid, 'debts').where('status', 'in', ['active', 'partial', 'late'])));
    if (repaymentDebtRef) readTasks.push(transaction.get(repaymentDebtRef));
    if (cashWalletRef) readTasks.push(transaction.get(cashWalletRef));
    const readResults = await Promise.all(readTasks);
    const userSnap = readResults[0];
    const incomesSnap = readResults[1];
    const budgetsSnap = needsBudgetCheck ? readResults[2] : { docs: [] };
    const budgetSpendSummarySnap = needsBudgetCheck ? readResults[3] : null;
    const budgetExpensesSnap = needsBudgetCheck ? readResults[4] : null;
    const budgetExpenseRows = budgetExpensesSnap
      ? budgetExpensesSnap.docs.map((document) => ({ id: document.id, ...(document.data() || {}) }))
      : [];
    let readIndex = needsBudgetCheck ? 5 : 2;
    const idempotencySnap = idempotencyRef ? readResults[readIndex++] : null;
    const activeDebtsSnap = newDebtRef ? readResults[readIndex++] : null;
    const repaymentDebtSnap = repaymentDebtRef ? readResults[readIndex++] : null;
    const cashWalletSnap = cashWalletRef ? readResults[readIndex] : null;
    if (idempotencyRef && idempotencySnap?.exists) {
      const saved = idempotencySnap.data() || {};
      const previousFingerprint = String(saved.fingerprint || '');
      const currentFingerprint = String(idempotencyFingerprint || '');
      if (currentFingerprint && previousFingerprint !== currentFingerprint) {
        throw new Error('Cette ligne a déjà été enregistrée avec d’autres informations. Actualise les dépenses pour vérifier l’enregistrement, puis ajoute une nouvelle ligne si tu souhaites créer une autre dépense.');
      }
      return saved.result;
    }
    if (cashWalletSnap?.exists) throw new Error('Ce retrait est déjà enregistré dans la poche espèces. Actualise les opérations avant de recommencer.');
    if (!userSnap.exists) throw new Error('Profil utilisateur introuvable.');
    if (repaymentDebtRef) {
      if (!repaymentDebtSnap?.exists) throw new Error('Cette dette n’existe plus. Actualise la liste puis réessaie.');
      const debt = repaymentDebtSnap.data() || {};
      if (debt.type !== 'i_owe' || !['active', 'partial', 'late'].includes(debt.status)) throw new Error('Cette dette ne peut pas recevoir de remboursement.');
      if (amount > (Number(debt.remaining) || 0)) throw new Error('Le remboursement dépasse le solde restant de cette dette.');
    }

    const userData = userSnap.data();
    const recurringScanTimestamp = toDate(userData.recurringExpensePatternsScannedAt);
    const recurringScanDue = !recurringScanTimestamp
      || Date.now() - recurringScanTimestamp.getTime() >= 7 * 24 * 60 * 60 * 1000;
    let recentExpenses = [];
    if (recurringScanDue && !cashWithdrawal && flowType === 'normal' && expenseType === 'consumption') {
      const recentHistorySnap = await transaction.get(recentHistoryQuery);
      recentExpenses = recentHistorySnap.docs.map((document) => document.data() || {});
    }
    if (premiumOnly && !isPremium(userData)) throw new Error('Cette saisie rapide est réservée à Pata Premium. Ton abonnement doit être actif pour continuer.');
    const activeDebtCount = Number.isSafeInteger(Number(userData.activeDebtCount)) && userData.activeDebtCount !== null
      ? Number(userData.activeDebtCount) : (activeDebtsSnap?.size || 0);
    if (newDebtRef && !isPremium(userData) && activeDebtCount >= 2) throw new Error('Le compte gratuit est limité à 2 dettes ou prêts actifs. Passe à Premium pour en suivre davantage.');
    let repaymentCompleted = false;
    let projectName = '';
    if (expenseType === 'project') {
      if (!isPremium(userData)) throw new Error('La gestion des projets est réservée à Pata Premium.');
      const projectSnap = await transaction.get(subcol(uid, 'projects').doc(projectId));
      if (!projectSnap.exists || projectSnap.data()?.status === 'archived') throw new Error('Ce projet est introuvable ou archivé.');
      projectName = cleanText(projectSnap.data()?.name, 100);
    }
    let nextStats = userData.monthlyStats || {};
    if (nextStats.lastResetMonth !== currentMonth) {
      nextStats = {
        ...nextStats, expenses: 0, incomes: 0, budgets: 0, goals: 0,
        lastResetMonth: currentMonth,
      };
    }
    if (!['loan_given', 'cash_withdrawal'].includes(flowType) && countQuota && !isPremium(userData) && (Number(nextStats.expenses) || 0) >= FREE_EXPENSE_LIMIT) {
      throw new Error(`Limite gratuite atteinte (${FREE_EXPENSE_LIMIT} dépenses par mois). Passe Premium pour continuer.`);
    }

    const incomes = incomesSnap.docs.map((doc) => ({ id: doc.id, ...doc.data() }));
    let incomeSpentTotals = normalizeIncomeSpentTotals(userData.incomeSpentTotals);
    let legacyExpensesSnap = null;
    if (userData.incomeSpentTotalsVersion !== 1) {
      // Ancien compte : une seule migration lit l'historique complet. Les écritures
      // suivantes utilisent le résumé du profil et n'ouvrent plus cette collection.
      legacyExpensesSnap = await transaction.get(expensesQuery);
      incomeSpentTotals = calculateIncomeSpentTotals(legacyExpensesSnap.docs.map((document) => document.data() || {}));
    }
    const balances = buildIncomeBalancesFromTotals(incomes, incomeSpentTotals);
    let budgetSpendSummary = null;
    if (needsBudgetCheck) {
      if (budgetSpendSummarySnap?.exists
        && Number(budgetSpendSummarySnap.data()?.version) === BUDGET_SPEND_SUMMARY_VERSION) {
        budgetSpendSummary = normalizeBudgetSpendSummary(budgetSpendSummarySnap.data(), String(date).slice(0, 7));
      } else {
        // Initialise le résumé même sans enveloppe budgétaire : le traitement
        // quotidien des notifications pourra lui aussi éviter l'historique complet.
        const historyRows = legacyExpensesSnap
          ? legacyExpensesSnap.docs
            .filter((document) => String(document.data()?.date || '').slice(0, 7) === String(date).slice(0, 7))
            .map((document) => ({ id: document.id, ...(document.data() || {}) }))
          : budgetExpenseRows;
        budgetSpendSummary = buildBudgetSpendSummary(historyRows, String(date).slice(0, 7));
      }
    }
    const selectedSource = externalFunding
      ? { id: 'external', source: cleanText(input.externalFundingLabel, 80) || 'Solde Mobile Money' }
      : sourceOverride || resolveSource(incomes, input.incomeSourceId, input.incomeSourceName);
    const selectedIncomeSourceIds = Array.isArray(input.incomeSourceIds)
      ? [...new Set(input.incomeSourceIds.map((value) => cleanText(value, 150)).filter(Boolean))]
      : [];
    if (selectedIncomeSourceIds.length > 30) throw new Error('Tu peux sélectionner au maximum 30 sources de revenus.');
    if (selectedIncomeSourceIds.length && (flowType !== 'normal' || cashWithdrawal || externalFunding || selectedSource.id !== 'all')) {
      throw new Error('La sélection de plusieurs sources est réservée aux dépenses personnelles ordinaires.');
    }

    const eligibleBalances = balances.filter((income) => {
      const isBorrowedFunding = income.flowType === 'debt_borrowed' && income.availableAsFunding === true;
      const isUsableSource = income.neutralFlow !== true || isBorrowedFunding;
      return isUsableSource
        && (!income.projectId || income.projectId === projectId)
        && (!cashWithdrawal || (income.cashPocket !== true && !isBorrowedFunding && isUsableSource && incomeMatchesMobileMoneyProvider(income, cashWithdrawalProvider)));
    });

    let allocations;
    if (externalFunding) {
      // Une dépense reconnue depuis le portefeuille Mobile Money peut précéder
      // l'import de l'ancien solde dans Pata. Elle ne doit pas être rejetée
      // uniquement parce qu'aucune source de revenu Pata n'est encore liée.
      allocations = [{ income: { id: 'external', source: selectedSource.source }, amount }];
    } else if (selectedIncomeSourceIds.length) {
      const selectedBalances = selectedIncomeSourceIds.map((id) => eligibleBalances.find((income) => income.id === id));
      if (selectedBalances.some((income) => !income)) {
        throw new Error('Une des sources choisies n’existe plus ou ne peut pas financer une dépense. Actualise les revenus et réessaie.');
      }
      const available = selectedBalances.reduce((sum, income) => sum + Math.max(0, Number(income.remaining) || 0), 0);
      if (amount > available) {
        throw new Error('Fonds insuffisants sur les sources sélectionnées : ' + available.toLocaleString('fr-FR')
          + ' FCFA disponibles, contre ' + amount.toLocaleString('fr-FR') + ' FCFA demandés.');
      }
      let remaining = amount;
      allocations = [];
      // Débite uniquement les revenus cochés, dans l'ordre sélectionné.
      for (const income of selectedBalances) {
        if (remaining <= 0) break;
        if (income.remaining <= 0) continue;
        const allocated = Math.min(income.remaining, remaining);
        allocations.push({ income, amount: allocated });
        remaining -= allocated;
      }
      if (remaining > 0) throw new Error('Les sources sélectionnées ne couvrent pas entièrement cette dépense.');
    } else if (selectedSource.id === 'all') {
      const available = eligibleBalances.reduce((sum, item) => sum + item.remaining, 0);
      if (amount > available) {
        throw new Error(`Fonds insuffisants : ${available.toLocaleString('fr-FR')} FCFA disponibles au total, contre ${amount.toLocaleString('fr-FR')} FCFA demandés.`);
      }
      let remaining = amount;
      allocations = [];
      // The smallest available balances are consumed first, as intended by Pata.
      for (const income of [...eligibleBalances].sort((a, b) => a.remaining - b.remaining)) {
        if (remaining <= 0) break;
        if (income.remaining <= 0) continue;
        const allocated = Math.min(income.remaining, remaining);
        allocations.push({ income, amount: allocated });
        remaining -= allocated;
      }
    } else {
      const income = eligibleBalances.find((item) => item.id === selectedSource.id);
      if (!income) throw new Error('Cette source de revenu n’existe plus. Vérifie-la avant de réessayer.');
      if (income.projectId && income.projectId !== projectId) throw new Error('Ce revenu est réservé à un autre projet.');
      if (amount > income.remaining) {
        throw new Error(`Fonds insuffisants sur « ${income.source} » : ${income.remaining.toLocaleString('fr-FR')} FCFA disponibles.`);
      }
      allocations = [{ income, amount }];
    }
    const nextIncomeSpentTotals = applyIncomeSpendAllocations(incomeSpentTotals, allocations);

    if (flowType === 'repayment' && repaymentDebtSnap?.exists) {
      const linkedDebt = repaymentDebtSnap.data() || {};
      if (linkedDebt.linkStatus === 'accepted' && linkedDebt.counterpartyUid && linkedDebt.peerDebtId) {
        const counterpartyUid = String(linkedDebt.counterpartyUid);
        if (counterpartyUid === uid || counterpartyUid.includes('/')) throw new Error('Le compte lié à cette dette est invalide.');
        const counterpartyRef = adminDb.collection('users').doc(counterpartyUid);
        const counterpartyDebtRef = counterpartyRef.collection('debts').doc(String(linkedDebt.peerDebtId));
        const [counterpartySnap, counterpartyDebtSnap] = await Promise.all([
          transaction.get(counterpartyRef),
          transaction.get(counterpartyDebtRef),
        ]);
        if (!counterpartySnap.exists || !counterpartyDebtSnap.exists) throw new Error('Le compte associé à cette dette n’est plus disponible.');
        const counterpartyDebt = counterpartyDebtSnap.data() || {};
        if (counterpartyDebt.type !== 'owed_to_me'
          || counterpartyDebt.counterpartyUid !== uid
          || counterpartyDebt.peerDebtId !== repaymentDebtId
          || counterpartyDebt.linkStatus !== 'accepted') {
          throw new Error('Les deux côtés de cette dette ne sont plus correctement associés.');
        }

        const requestRef = counterpartyRef.collection('debtRequests').doc();
        const requesterName = String(userData.displayName || 'Un utilisateur Pata').trim().slice(0, 100);
        const pendingExpenses = [];
        allocations.forEach(({ income, amount: allocated }, index) => {
          const expenseRef = expenseCollection.doc();
          const rowNote = index === 0 ? note : note + (note ? ' ' : '') + '(Partagé)';
          transaction.create(expenseRef, {
            amount: allocated,
            categoryId,
            note: rowNote,
            date,
            incomeSourceId: income.id,
            incomeSourceName: income.source || 'Revenu sans nom',
            expenseType: 'consumption',
            flowType: 'repayment',
            neutralFlow: true,
            status: 'pending_confirmation',
            pendingConfirmation: true,
            repaymentDebtId,
            linkedDebtId: linkedDebt.peerDebtId,
            debtRequestId: requestRef.id,
            ...optionalMetadata,
            createdAt: FieldValue.serverTimestamp(),
          });
          pendingExpenses.push({
            expenseId: expenseRef.id,
            incomeSourceId: income.id,
            incomeSourceName: income.source || 'Revenu sans nom',
            amount: allocated,
          });
        });
        transaction.create(requestRef, {
          type: 'repayment',
          status: 'pending',
          requesterUid: uid,
          requesterName,
          sourceDebtId: repaymentDebtId,
          targetDebtId: String(linkedDebt.peerDebtId),
          repaymentExpenseId: pendingExpenses[0]?.expenseId || null,
          repaymentExpenseIds: pendingExpenses.map((item) => item.expenseId),
          allocations: pendingExpenses,
          counterpartyName: String(linkedDebt.person || ''),
          amount,
          date,
          dueDate: String(linkedDebt.dueDate || ''),
          createdAt: FieldValue.serverTimestamp(),
        });
        transaction.set(userRef, {
          incomeSpentTotals: nextIncomeSpentTotals,
          incomeSpentTotalsVersion: 1,
          incomeSpentTotalsUpdatedAt: FieldValue.serverTimestamp(),
        }, { merge: true });
        return {
          success: true,
          amount,
          date,
          categoryId,
          expenseType: 'consumption',
          flowType: 'repayment',
          repaymentDebtId,
          pendingConfirmation: true,
          requestId: requestRef.id,
          counterpartyUid,
          requesterName,
          allocations: pendingExpenses,
          recordsCreated: pendingExpenses.length,
          expenseIds: pendingExpenses.map((item) => item.expenseId),
          expenseId: pendingExpenses[0]?.expenseId || null,
        };
      }
    }

    // Vérifie les enveloppes budgétaires avant toute écriture. L'utilisateur garde le dernier mot.
    const plannedBySource = new Map();
    allocations.forEach(({ income, amount: allocated }) => {
      plannedBySource.set(income.id, (plannedBySource.get(income.id) || 0) + allocated);
    });
    const warnings = [];
    const budgetImpact = [];
    const budgetRows = budgetsSnap?.docs?.map((doc) => ({ id: doc.id, ...doc.data() })) || [];
    for (const budget of budgetRows) {
      if (cashWithdrawal || (flowType !== 'loan_given' && expenseType !== 'consumption') || budget.categoryId !== categoryId) continue;
      const sourceId = budget.incomeSourceId || 'all';
      const planned = sourceId === 'all' ? amount : (plannedBySource.get(sourceId) || 0);
      if (planned <= 0) continue;
      const spentBefore = calculateBudgetEnvelopeSpent(budget, budgetExpenseRows, String(date).slice(0, 7));
      const limit = Number(budget.amount) || 0;
      if (limit <= 0) continue;
      const spentAfter = spentBefore + planned;
      const remaining = limit - spentAfter;
      const percentUsed = (spentAfter / limit) * 100;
      const status = spentAfter > limit ? 'over_limit' : percentUsed >= 90 ? 'near_limit' : 'on_track';
      const sourceName = sourceId === 'all'
        ? 'Tous les revenus'
        : (incomes.find((income) => income.id === sourceId)?.source || 'Revenu');
      budgetImpact.push({
        budgetId: budget.id,
        categoryId,
        incomeSourceId: sourceId,
        incomeSourceName: sourceName,
        allocated: limit,
        alreadySpent: spentBefore,
        planned,
        after: spentAfter,
        remaining,
        percentUsed: Math.round(percentUsed * 10) / 10,
        status,
        runway: buildBudgetImpactRunway(budget, budgetExpenseRows, planned, remaining, date),
      });
      if (status !== 'on_track') {
        warnings.push({
          budgetId: budget.id,
          incomeSourceId: sourceId,
          source: sourceName,
          allocated: limit,
          alreadySpent: spentBefore,
          planned,
          after: spentAfter,
          remaining,
          excess: Math.max(0, spentAfter - limit),
          percentUsed: Math.round(percentUsed * 10) / 10,
          status,
        });
      }
    }
    if (warnings.length && input.confirmBudgetOverrun !== true && !skipBudgetConfirmation) {
      // Même si l'utilisateur doit confirmer la proximité ou le dépassement,
      // conserve la migration mensuelle pour ne pas relire l'historique.
      if (budgetSpendSummary) {
        transaction.set(budgetSpendSummaryRef, {
          ...budgetSpendSummary,
          updatedAt: FieldValue.serverTimestamp(),
        });
      }
      const warningText = warnings.map((item) => {
        const label = item.source || 'ce revenu';
        if (item.status === 'over_limit') {
          return label + ' : budget ' + item.allocated.toLocaleString('fr-FR') + ' FCFA, déjà dépensé '
            + item.alreadySpent.toLocaleString('fr-FR') + ' FCFA, après cette dépense '
            + item.after.toLocaleString('fr-FR') + ' FCFA (dépassement '
            + item.excess.toLocaleString('fr-FR') + ' FCFA)';
        }
        return label + ' : il restera seulement ' + Math.max(0, item.remaining).toLocaleString('fr-FR')
          + ' FCFA sur ' + item.allocated.toLocaleString('fr-FR') + ' FCFA (enveloppe utilisée à '
          + item.percentUsed + ' %)';
      }).join(' ; ');
      return {
        success: false,
        confirmationRequired: true,
        message: warnings.some((item) => item.status === 'over_limit')
          ? 'Attention : cette dépense dépasserait au moins une enveloppe. ' + warningText + '. Veux-tu quand même l’enregistrer ?'
          : 'Attention : cette dépense approche la limite d’une enveloppe. ' + warningText + '. Veux-tu quand même continuer ?',
        warnings,
        budgetImpact,
        amount,
        date,
        categoryId,
      };
    }
    const sharedExpenseId = allocations.length > 1 ? expenseCollection.doc().id : '';
    const created = [];
    allocations.forEach(({ income, amount: allocated }, index) => {
      const expenseRef = externalFunding && smsImportId && input.smsFeeRecord !== true
        ? expenseCollection.doc(smsImportId)
        : (sharedExpenseId && index === 0 ? expenseCollection.doc(sharedExpenseId) : expenseCollection.doc());
      transaction.create(expenseRef, {
        amount: allocated,
        categoryId,
        note: index === 0 ? note : `${note}${note ? ' ' : ''}(Partagé)`,
        date,
        incomeSourceId: income.id,
        incomeSourceName: income.source || 'Revenu sans nom',
        expenseType,
        flowType,
        neutralFlow: flowType === 'loan_given' || cashWithdrawal,
        ...(cashWithdrawal ? { cashWithdrawal: true, cashPocketIncomeId: cashWalletRef.id } : {}),
        ...(flowType === 'loan_given' ? { person, phone: phone || null, dueDate: dueDate || null, pendingDetails: !dueDate, debtId: newDebtRef.id } : {}),
        ...(flowType === 'repayment' ? { repaymentDebtId } : {}),
        projectId: expenseType === 'project' ? projectId : null,
        projectName: expenseType === 'project' ? projectName : null,
        ...(smsImportId ? {
          smsImportId,
          ...(index === 0 && input.smsPrincipalAmount != null ? { smsPrincipalAmount: Math.max(0, Math.round(Number(input.smsPrincipalAmount) || 0)) } : {}),
          ...(index === 0 && input.smsFeeAmount != null ? { smsFeeAmount: Math.max(0, Math.round(Number(input.smsFeeAmount) || 0)) } : {}),
          ...(index === 0 && input.smsFeeRecord === true ? { smsFeeRecord: true } : {}),
        } : {}),
        ...(sharedExpenseId ? {
          sharedExpenseId,
          sharedExpensePart: index + 1,
          ...(index > 0 ? { splitFromExpenseId: sharedExpenseId } : {}),
        } : {}),
        ...optionalMetadata,
        createdAt: FieldValue.serverTimestamp(),
        ...(input.automationId ? { automationId: input.automationId } : {}),
      });
      created.push({ expenseId: expenseRef.id, incomeSourceId: income.id, incomeSourceName: income.source || 'Revenu sans nom', amount: allocated });
    });

    if (cashWithdrawal) {
      const providerLabel = cashWithdrawalProvider === 'mtn_momo' ? 'MTN MoMo' : 'Orange Money';
      transaction.create(cashWalletRef, {
        amount: cashPocketAmount, source: 'Espèces · ' + providerLabel, categoryId: 'other_income',
        month: String(date).slice(0, 7), date, time: optionalMetadata.time || '',
        note: 'Espèces reçues après un retrait ' + providerLabel,
        details: 'Conversion du solde Mobile Money vers les espèces', paymentMethod: 'cash',
        neutralFlow: true, flowType: 'cash_withdrawal', cashPocket: true,
        cashPocketProvider: cashWithdrawalProvider,
        ...(smsImportId ? { smsImportId } : {}),
        cashPocketSourceIncomeIds: allocations.filter(({ income }) => income.id !== 'external').map(({ income }) => income.id),
        cashWithdrawalExpenseIds: created.map((item) => item.expenseId),
        createdAt: FieldValue.serverTimestamp(),
      });
    }

    if (flowType === 'loan_given') {
      transaction.create(newDebtRef, {
        type: 'owed_to_me', person, phone: phone || null, amount, remaining: amount,
        createdAt: FieldValue.serverTimestamp(), dueDate: dueDate || null,
        pendingDetails: !dueDate, ...(dueDate ? {} : { lastDetailsReminderAt: FieldValue.serverTimestamp() }),
        status: dueDate && dueDate < todayDouala() ? 'late' : 'active',
        note,
        transactionId: created[0]?.expenseId || null,
        incomeSourceId: created.length === 1 ? created[0].incomeSourceId : null,
        incomeSourceName: created.length === 1 ? created[0].incomeSourceName : null,
        fundingAllocations: created.map((item) => ({
          incomeSourceId: item.incomeSourceId,
          incomeSourceName: item.incomeSourceName,
          amount: item.amount,
        })),
      });
    } else if (repaymentDebtRef) {
      const debt = repaymentDebtSnap.data() || {};
      const remaining = Math.max(0, (Number(debt.remaining) || 0) - amount);
      const status = remaining <= 0 ? 'paid' : debt.dueDate && debt.dueDate < todayDouala() ? 'late' : 'partial';
      repaymentCompleted = remaining <= 0;
      const repaymentRef = repaymentDebtRef.collection('repayments').doc();
      transaction.create(repaymentRef, { date, amount, transactionId: created[0]?.expenseId || null, source: input.smsImportId ? 'sms' : 'manual' });
      transaction.update(repaymentDebtRef, { remaining, status, updatedAt: FieldValue.serverTimestamp() });
    }
    if (!['loan_given', 'cash_withdrawal'].includes(flowType)) {
      if (countQuota && !isPremium(userData)) nextStats = { ...nextStats, expenses: (Number(nextStats.expenses) || 0) + 1, lastResetMonth: currentMonth };
      transaction.set(userRef, {
        incomeSpentTotals: nextIncomeSpentTotals,
        incomeSpentTotalsVersion: 1,
        incomeSpentTotalsUpdatedAt: FieldValue.serverTimestamp(),
        lifetimeExpenseAmount: FieldValue.increment(amount),
        lifetimeExpenseCount: FieldValue.increment(1),
        ...(countQuota && !isPremium(userData) ? { monthlyStats: nextStats } : {}),
        ...(repaymentCompleted ? { activeDebtCount: FieldValue.increment(-1) } : {}),
      }, { merge: true });
    } else if (newDebtRef) {
      transaction.set(userRef, {
        incomeSpentTotals: nextIncomeSpentTotals,
        incomeSpentTotalsVersion: 1,
        incomeSpentTotalsUpdatedAt: FieldValue.serverTimestamp(),
        activeDebtCount: activeDebtCount + 1,
      }, { merge: true });
    } else {
      transaction.set(userRef, {
        incomeSpentTotals: nextIncomeSpentTotals,
        incomeSpentTotalsVersion: 1,
        incomeSpentTotalsUpdatedAt: FieldValue.serverTimestamp(),
      }, { merge: true });
    }

    // Apprend les paiements mensuels à partir de l'historique déjà chargé
    // dans cette transaction : aucune lecture Firestore supplémentaire.
    if (!cashWithdrawal && flowType === 'normal' && expenseType === 'consumption') {
      if (recurringScanDue) {
        const recentHistory = recentExpenses.map((expense) => ({ ...expense }));
        recentHistory.push({
        amount,
        categoryId,
        date,
        note,
        details: cleanText(input.details, 180),
        providerName: cleanText(input.providerName, 80),
        expenseType,
        flowType,
        neutralFlow: false,
      });
        const patterns = buildRecurringExpensePatterns(recentHistory, { referenceDate: todayDouala() });
        if (patterns.length) {
          for (const pattern of patterns) {
            transaction.set(userRef.collection('recurringExpenses').doc(pattern.id), {
              ...pattern,
              updatedAt: FieldValue.serverTimestamp(),
            }, { merge: true });
          }
        }
        transaction.set(userRef, {
          recurringExpensePatternsScannedAt: FieldValue.serverTimestamp(),
          recurringExpensePatternsScanVersion: 1,
          ...(patterns.length ? {
            hasRecurringExpensePatterns: true,
            recurringExpensePatternsUpdatedAt: FieldValue.serverTimestamp(),
          } : {}),
        }, { merge: true });
      }
    }

    if (budgetSpendSummary) {
      for (const [index, item] of created.entries()) {
        budgetSpendSummary = applyBudgetSpendDelta(budgetSpendSummary, {
          amount: item.amount,
          categoryId,
          date,
          incomeSourceId: item.incomeSourceId,
          expenseType,
          flowType,
          neutralFlow: flowType === 'loan_given' || cashWithdrawal,
        }, 1, { countOperation: index === 0 });
      }
      transaction.set(budgetSpendSummaryRef, {
        ...budgetSpendSummary,
        updatedAt: FieldValue.serverTimestamp(),
      });
    }

    const result = {
      success: true, amount, date, categoryId, expenseType, flowType,
      ...(newDebtRef ? { debtId: newDebtRef.id } : {}),
      ...(repaymentDebtRef ? {
        repaymentDebtId,
        repaymentCompleted,
        remaining: Math.max(0, (Number(repaymentDebtSnap?.data()?.remaining) || 0) - amount),
      } : {}),
      projectId: expenseType === 'project' ? projectId : null,
      projectName: projectName || null,
      allocations: created,
      recordsCreated: created.length,
      expenseIds: created.map((item) => item.expenseId),
      expenseId: created[0]?.expenseId || null,
      ...(cashWalletRef ? { cashPocketIncomeId: cashWalletRef.id } : {}),
      budgetImpact,
      ...(skipBudgetConfirmation && warnings.length ? { budgetWarnings: warnings } : {}),
    };
    if (idempotencyRef) transaction.create(idempotencyRef, { result, fingerprint: String(idempotencyFingerprint || '').slice(0, 64), createdAt: FieldValue.serverTimestamp() });
    return result;
  });
}

export async function updateExpenseForUser(uid, expenseId, input) {
  const id = cleanText(expenseId, 150);
  if (!id) throw new Error('Identifiant de dépense manquant.');
  const requestedAmount = input.amount === undefined ? null : asPositiveMoney(input.amount, 'Dépense');
  const requestedCategoryValue = input.categoryId ?? input.category;
  const validatedRequestedCategory = requestedCategoryValue === undefined
    ? undefined : await assertExpenseCategory(uid, requestedCategoryValue || 'other');
  if (input.date && !/^\d{4}-\d{2}-\d{2}$/.test(String(input.date))) {
    throw new Error('Date invalide. Utilise le format AAAA-MM-JJ.');
  }
  const expenseRef = subcol(uid, 'expenses').doc(id);
  const incomesRef = subcol(uid, 'incomes');
  const expensesRef = subcol(uid, 'expenses');
  const userRef = userRefFor(uid);

  return adminDb.runTransaction(async (transaction) => {
    const [expenseSnap, incomesSnap, userSnap] = await Promise.all([
      transaction.get(expenseRef),
      transaction.get(incomesRef),
      transaction.get(userRef),
    ]);
    if (!expenseSnap.exists) throw new Error('Dépense introuvable.');

    const previousData = expenseSnap.data();
    const sameDateRowsSnap = previousData.date
      ? await transaction.get(expensesRef.where('date', '==', String(previousData.date).slice(0, 10)))
      : { docs: [] };
    const sameDateRows = sameDateRowsSnap.docs.map((document) => ({ id: document.id, ...(document.data() || {}) }));
    const sameDateOperationKeys = getExpenseOperationKeys(sameDateRows);
    const editedRowIndex = sameDateRows.findIndex((row) => row.id === id);
    const operationKey = editedRowIndex >= 0 ? sameDateOperationKeys[editedRowIndex] : id;
    if (operationKey !== id) {
      throw new Error('Cette ligne fait partie d’une dépense partagée. Modifie la dépense principale pour conserver toute sa répartition.');
    }
    const previousParts = [
      { id, ...previousData },
      ...sameDateRows.filter((row, index) => row.id !== id && sameDateOperationKeys[index] === operationKey),
    ];
    const scheduledTransactionId = cleanText(previousData.scheduledTransactionId, 150);
    const scheduledTransactionRef = scheduledTransactionId
      ? subcol(uid, 'scheduledTransactions').doc(scheduledTransactionId)
      : null;
    const scheduledTransactionSnap = scheduledTransactionRef
      ? await transaction.get(scheduledTransactionRef)
      : null;
    if (previousData.flowType === 'loan_given' || previousData.repaymentDebtId) throw new Error('Modifie ou supprime ce mouvement depuis le module Dettes & prêts pour conserver le suivi du solde.');
    const amount = requestedAmount ?? asPositiveMoney(previousData.amount, 'Dépense');
    const previousCategoryId = cleanText(previousData.categoryId, 80) || 'other';
    const categoryId = validatedRequestedCategory === undefined
      ? (['airtime', 'telecom', 'telecom_internet'].includes(previousCategoryId) ? 'internet' : previousCategoryId)
      : validatedRequestedCategory;
    const note = input.note === undefined ? cleanText(previousData.note, 250) : cleanText(input.note, 250);
    const date = input.date || previousData.date || todayDouala();
    const expenseType = cleanText(input.expenseType === undefined ? previousData.expenseType || 'consumption' : input.expenseType, 30);
    if (!['consumption', 'project', 'savings', 'investment'].includes(expenseType)) throw new Error('Choisis une nature de sortie valide.');
    const projectId = expenseType === 'project'
      ? cleanText(input.projectId === undefined ? previousData.projectId : input.projectId, 150)
      : '';
    if (expenseType === 'project' && !projectId) throw new Error('Sélectionne le projet concerné.');
    if (expenseType !== 'project' && projectId) throw new Error('Associe un projet uniquement à une sortie de type projet.');
    let projectName = '';
    if (expenseType === 'project') {
      if (!userSnap.exists || !isPremium(userSnap.data())) throw new Error('La gestion des projets est réservée à Pata Premium.');
      const projectSnap = await transaction.get(subcol(uid, 'projects').doc(projectId));
      if (!projectSnap.exists || projectSnap.data()?.status === 'archived') throw new Error('Ce projet est introuvable ou archivé.');
      projectName = cleanText(projectSnap.data()?.name, 100);
    }
    const optionalMetadata = readOptionalTransactionMetadata(input, previousData);
    const newMonth = String(date).slice(0, 7);
    const previousMonth = String(previousData.date || date).slice(0, 7);
    const selectedMonthStart = newMonth + '-01';
    const [selectedYear, selectedMonthNumber] = newMonth.split('-').map(Number);
    const selectedMonthEnd = new Date(Date.UTC(selectedYear, selectedMonthNumber, 0)).toISOString().slice(0, 10);
    const needsBudgetCheck = expenseType === 'consumption';
    const newBudgetSummaryRef = subcol(uid, 'budgetSpendSummaries').doc(newMonth);
    const previousBudgetSummaryRef = subcol(uid, 'budgetSpendSummaries').doc(previousMonth);
    const newMonthExpensesQuery = expensesRef.where('date', '>=', selectedMonthStart).where('date', '<=', selectedMonthEnd);
    const [budgetSnap, newBudgetSummarySnap, previousBudgetSummarySnap, newMonthExpensesSnap] = await Promise.all([
      needsBudgetCheck
        ? transaction.get(subcol(uid, 'budgets').where('month', '==', newMonth))
        : Promise.resolve({ docs: [] }),
      transaction.get(newBudgetSummaryRef),
      previousMonth === newMonth ? Promise.resolve(null) : transaction.get(previousBudgetSummaryRef),
      needsBudgetCheck ? transaction.get(newMonthExpensesQuery) : Promise.resolve({ docs: [] }),
    ]);
    const budgetExpenseRows = newMonthExpensesSnap.docs.map((document) => ({ id: document.id, ...(document.data() || {}) }));
    const requestedSourceId = input.incomeSourceId === undefined
      ? (previousData.incomeSourceId || 'all') : input.incomeSourceId;
    const requestedSourceName = input.incomeSourceName === undefined
      ? (previousData.incomeSourceName || (requestedSourceId === 'all' ? 'Tous les revenus' : ''))
      : input.incomeSourceName;

    const userData = userSnap.exists ? userSnap.data() || {} : {};
    const incomes = incomesSnap.docs.map((doc) => ({ id: doc.id, ...doc.data() }));
    let incomeSpentTotals = normalizeIncomeSpentTotals(userData.incomeSpentTotals);
    if (userData.incomeSpentTotalsVersion !== 1) {
      const legacyExpensesSnap = await transaction.get(expensesRef);
      incomeSpentTotals = calculateIncomeSpentTotals(legacyExpensesSnap.docs.map((document) => document.data() || {}));
    }
    const baseSpentTotals = { ...incomeSpentTotals };
    for (const previousPart of previousParts) {
      const previousIncomeId = String(previousPart.incomeSourceId || '');
      const previousAmount = Math.max(0, Number(previousPart.amount) || 0);
      if (previousIncomeId && previousIncomeId !== 'external') {
        baseSpentTotals[previousIncomeId] = Math.max(0, (Number(baseSpentTotals[previousIncomeId]) || 0) - previousAmount);
      }
    }
    const balances = buildIncomeBalancesFromTotals(incomes, baseSpentTotals);
    let newBudgetSpendSummary = newBudgetSummarySnap.exists
      && Number(newBudgetSummarySnap.data()?.version) === BUDGET_SPEND_SUMMARY_VERSION
      ? normalizeBudgetSpendSummary(newBudgetSummarySnap.data(), newMonth)
      : null;
    let previousBudgetSpendSummary = previousMonth === newMonth
      ? newBudgetSpendSummary
      : (previousBudgetSummarySnap?.exists && Number(previousBudgetSummarySnap.data()?.version) === BUDGET_SPEND_SUMMARY_VERSION
        ? normalizeBudgetSpendSummary(previousBudgetSummarySnap.data(), previousMonth) : null);
    const previousWasConsumption = previousData.neutralFlow !== true
      && getExpenseTypeForBudget(previousData) === 'consumption';
    if (!newBudgetSpendSummary && previousData.neutralFlow !== true
      && (needsBudgetCheck || previousWasConsumption)) {
      const monthExpensesSnap = needsBudgetCheck ? newMonthExpensesSnap : await transaction.get(newMonthExpensesQuery);
      newBudgetSpendSummary = buildBudgetSpendSummary(
        monthExpensesSnap.docs.map((document) => ({ id: document.id, ...(document.data() || {}) })),
        newMonth,
      );
      if (previousMonth === newMonth) previousBudgetSpendSummary = newBudgetSpendSummary;
    }
    const selectedSource = resolveSource(incomes, requestedSourceId, requestedSourceName);
    const eligibleBalances = balances.filter((income) => (income.neutralFlow !== true || (income.flowType === 'debt_borrowed' && income.availableAsFunding === true))
      && (!income.projectId || income.projectId === projectId));
    let allocations = [];

    if (selectedSource.id === 'all') {
      const available = eligibleBalances.reduce((sum, item) => sum + item.remaining, 0);
      if (amount > available) {
        throw new Error(`Fonds insuffisants : ${available.toLocaleString('fr-FR')} FCFA disponibles au total, contre ${amount.toLocaleString('fr-FR')} FCFA demandés.`);
      }
      let remaining = amount;
      for (const income of [...eligibleBalances].sort((a, b) => a.remaining - b.remaining)) {
        if (remaining <= 0) break;
        if (income.remaining <= 0) continue;
        const allocated = Math.min(income.remaining, remaining);
        allocations.push({ income, amount: allocated });
        remaining -= allocated;
      }
    } else {
      const income = eligibleBalances.find((item) => item.id === selectedSource.id);
      if (!income) throw new Error('Cette source de revenu n’existe plus. Vérifie-la avant de réessayer.');
      if (income.projectId && income.projectId !== projectId) throw new Error('Ce revenu est réservé à un autre projet.');
      if (amount > income.remaining) {
        throw new Error(`Fonds insuffisants sur « ${income.source} » : ${income.remaining.toLocaleString('fr-FR')} FCFA disponibles.`);
      }
      allocations = [{ income, amount }];
    }

    if (!allocations.length) throw new Error('Aucun revenu disponible pour cette dépense.');
    const plannedBySource = new Map();
    allocations.forEach(({ income, amount: allocated }) => plannedBySource.set(income.id, (plannedBySource.get(income.id) || 0) + allocated));
    const budgetWarnings = [];
    const budgetImpact = [];
    for (const doc of budgetSnap.docs) {
      const budget = doc.data();
      if (expenseType !== 'consumption' || budget.categoryId !== categoryId) continue;
      const budgetSourceId = budget.incomeSourceId || 'all';
      const planned = budgetSourceId === 'all' ? amount : (plannedBySource.get(budgetSourceId) || 0);
      if (planned <= 0) continue;
      const previousPartIds = new Set(previousParts.map((part) => String(part.id || '')));
      const baselineExpenses = previousMonth === newMonth
        ? budgetExpenseRows.filter((expense) => !previousPartIds.has(String(expense.id || '')))
        : budgetExpenseRows;
      const alreadySpent = calculateBudgetEnvelopeSpent(budget, baselineExpenses, newMonth);
      const allocated = Number(budget.amount) || 0;
      if (allocated <= 0) continue;
      const spentAfter = alreadySpent + planned;
      const remaining = allocated - spentAfter;
      const percentUsed = (spentAfter / allocated) * 100;
      const status = spentAfter > allocated ? 'over_limit' : percentUsed >= 90 ? 'near_limit' : 'on_track';
      const sourceName = budgetSourceId === 'all'
        ? 'Tous les revenus'
        : (incomes.find((item) => item.id === budgetSourceId)?.source || 'Revenu');
      budgetImpact.push({
        budgetId: doc.id,
        categoryId,
        incomeSourceId: budgetSourceId,
        incomeSourceName: sourceName,
        allocated,
        alreadySpent,
        planned,
        after: spentAfter,
        remaining,
        percentUsed: Math.round(percentUsed * 10) / 10,
        status,
        runway: buildBudgetImpactRunway(budget, baselineExpenses, planned, remaining, date),
      });
      if (status !== 'on_track') {
        budgetWarnings.push({
          source: sourceName,
          incomeSourceId: budgetSourceId,
          allocated,
          alreadySpent,
          after: spentAfter,
          remaining,
          excess: Math.max(0, spentAfter - allocated),
          percentUsed: Math.round(percentUsed * 10) / 10,
          status,
        });
      }
    }
    if (budgetWarnings.length && input.confirmBudgetOverrun !== true) {
      // La migration du résumé doit être persistée même lorsque l'utilisateur
      // confirme une enveloppe qui approche de sa limite.
      if (newBudgetSpendSummary && (!newBudgetSummarySnap.exists || Number(newBudgetSummarySnap.data()?.version) !== BUDGET_SPEND_SUMMARY_VERSION)) {
        transaction.set(newBudgetSummaryRef, {
          ...newBudgetSpendSummary,
          updatedAt: FieldValue.serverTimestamp(),
        });
      }
      const details = budgetWarnings.map((item) => item.status === 'over_limit'
        ? item.source + ' : budget ' + item.allocated.toLocaleString('fr-FR') + ' FCFA, après modification '
          + item.after.toLocaleString('fr-FR') + ' FCFA (dépassement ' + item.excess.toLocaleString('fr-FR') + ' FCFA)'
        : item.source + ' : il ne restera que ' + Math.max(0, item.remaining).toLocaleString('fr-FR')
          + ' FCFA sur ' + item.allocated.toLocaleString('fr-FR') + ' FCFA (' + item.percentUsed + ' % utilisé)')
        .join(' ; ');
      return {
        success: false,
        confirmationRequired: true,
        message: budgetWarnings.some((item) => item.status === 'over_limit')
          ? 'Attention : cette modification dépasserait une enveloppe. ' + details + '. Veux-tu continuer ?'
          : 'Attention : cette modification approche la limite d’une enveloppe. ' + details + '. Veux-tu continuer ?',
        warnings: budgetWarnings,
        budgetImpact,
        amount,
        date,
        categoryId,
      };
    }
    const first = allocations[0];
    transaction.update(expenseRef, {
      amount: first.amount,
      categoryId,
      note,
      date,
      incomeSourceId: first.income.id,
      incomeSourceName: first.income.source || 'Revenu sans nom',
      awaitingIncomeSource: false,
      pendingIncomeSourceName: FieldValue.delete(),
      expenseType,
      projectId: expenseType === 'project' ? projectId : null,
      projectName: expenseType === 'project' ? projectName : null,
      sharedExpenseId: allocations.length > 1 ? id : FieldValue.delete(),
      sharedExpensePart: allocations.length > 1 ? 1 : FieldValue.delete(),
      ...optionalMetadata,
      updatedAt: FieldValue.serverTimestamp(),
    });

    // Si la première occurrence d'une dépense récurrente attendait une source future,
    // mémorise le choix effectué pour les occurrences suivantes.
    if (scheduledTransactionRef && scheduledTransactionSnap?.exists
      && scheduledTransactionSnap.data()?.recurrenceEnabled === true) {
      transaction.update(scheduledTransactionRef, {
        incomeSourceId: selectedSource.id === 'all' ? 'all' : selectedSource.id,
        incomeSourceName: selectedSource.id === 'all' ? 'Toutes les sources disponibles' : selectedSource.name,
        futureIncomeSourceName: FieldValue.delete(),
        updatedAt: FieldValue.serverTimestamp(),
      });
    }

    const nextIncomeSpentTotals = applyIncomeSpendAllocations(baseSpentTotals, allocations);
    transaction.set(userRef, {
      incomeSpentTotals: nextIncomeSpentTotals,
      incomeSpentTotalsVersion: 1,
      incomeSpentTotalsUpdatedAt: FieldValue.serverTimestamp(),
    }, { merge: true });

    const extraRecords = [];
    previousParts.slice(1).forEach((part) => transaction.delete(expensesRef.doc(part.id)));
    allocations.slice(1).forEach(({ income, amount: allocated }, index) => {
      const extraRef = expensesRef.doc();
      transaction.create(extraRef, {
        amount: allocated,
        categoryId,
        note: `${note}${note ? ' ' : ''}(Partagé ${index + 2})`,
        date,
        incomeSourceId: income.id,
        incomeSourceName: income.source || 'Revenu sans nom',
        expenseType,
        projectId: expenseType === 'project' ? projectId : null,
        projectName: expenseType === 'project' ? projectName : null,
        sharedExpenseId: id,
        sharedExpensePart: index + 2,
        ...optionalMetadata,
        createdAt: previousData.createdAt || FieldValue.serverTimestamp(),
        splitFromExpenseId: id,
      });
      extraRecords.push({ id: extraRef.id, incomeSourceId: income.id, incomeSourceName: income.source, amount: allocated });
    });

    if (previousMonth !== newMonth && previousBudgetSpendSummary) {
      for (const [index, previousPart] of previousParts.entries()) {
        previousBudgetSpendSummary = applyBudgetSpendDelta(
          previousBudgetSpendSummary,
          previousPart,
          -1,
          { countOperation: index === 0 },
        );
      }
      transaction.set(previousBudgetSummaryRef, {
        ...previousBudgetSpendSummary,
        updatedAt: FieldValue.serverTimestamp(),
      });
    }
    if (newBudgetSpendSummary) {
      if (previousMonth === newMonth) {
        for (const [index, previousPart] of previousParts.entries()) {
          newBudgetSpendSummary = applyBudgetSpendDelta(
            newBudgetSpendSummary,
            previousPart,
            -1,
            { countOperation: index === 0 },
          );
        }
      }
      const nextExpenseRows = [
        { amount: first.amount, categoryId, date, incomeSourceId: first.income.id, expenseType, neutralFlow: previousData.neutralFlow === true },
        ...extraRecords.map((item) => ({
          amount: item.amount, categoryId, date, incomeSourceId: item.incomeSourceId, expenseType, neutralFlow: false,
        })),
      ];
      for (const [index, row] of nextExpenseRows.entries()) {
        newBudgetSpendSummary = applyBudgetSpendDelta(
          newBudgetSpendSummary,
          row,
          1,
          { countOperation: index === 0 },
        );
      }
      transaction.set(newBudgetSummaryRef, {
        ...newBudgetSpendSummary,
        updatedAt: FieldValue.serverTimestamp(),
      });
    }

    return {
      success: true,
      expenseId: id,
      amount,
      date,
      categoryId,
      expenseType,
      projectId: expenseType === 'project' ? projectId : null,
      projectName: projectName || null,
      allocations: [
        { incomeSourceId: first.income.id, incomeSourceName: first.income.source, amount: first.amount },
        ...extraRecords,
      ],
      recordsCreated: allocations.length,
      budgetImpact,
    };
  });
}


/**
 * Move several complete expense operations onto one funding source in a
 * single Firestore transaction. Shared allocations are collapsed to one
 * root row, funding totals and monthly budget summaries are rebuilt exactly
 * once, and no partial reassignment can be committed.
 */

/**
 * Change the date of several complete expense operations without altering
 * their funding allocations. Shared expenses keep all their allocation rows.
 * Monthly budget summaries are moved atomically with the expense records.
 */
export async function updateExpenseOperationsDateForUser(uid, expenseIds, date, input = {}) {
  const ids = [...new Set((Array.isArray(expenseIds) ? expenseIds : [])
    .map((value) => cleanText(value, 150))
    .filter((value) => value && !value.includes('/')))];
  const targetDate = cleanText(date, 10);
  if (!ids.length) throw new Error('Sélectionne au moins une dépense.');
  if (ids.length > 50) throw new Error('Tu peux modifier la date de 50 opérations au maximum à la fois.');
  const parsedTargetDate = new Date(targetDate + 'T00:00:00.000Z');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(targetDate)
    || Number.isNaN(parsedTargetDate.getTime())
    || parsedTargetDate.toISOString().slice(0, 10) !== targetDate) {
    throw new Error('Date invalide. Choisis une date réelle au format AAAA-MM-JJ.');
  }

  const userRef = userRefFor(uid);
  const expensesRef = subcol(uid, 'expenses');
  const rootRefs = ids.map((id) => expensesRef.doc(id));

  return adminDb.runTransaction(async (transaction) => {
    const rootSnaps = await Promise.all(rootRefs.map((ref) => transaction.get(ref)));
    const missingIndex = rootSnaps.findIndex((snapshot) => !snapshot.exists);
    if (missingIndex >= 0) {
      throw new Error('Une dépense sélectionnée n’existe plus. Actualise la liste avant de continuer.');
    }

    const roots = rootSnaps.map((snapshot, index) => ({
      id: ids[index],
      ref: rootRefs[index],
      data: snapshot.data() || {},
    }));
    if (roots.some(({ data }) => data.neutralFlow === true || data.cashWithdrawal === true
      || data.flowType === 'loan_given' || data.debtId || data.repaymentDebtId)) {
      throw new Error('La sélection contient un mouvement protégé. Retire-le avant de modifier les dates.');
    }

    const dates = [...new Set(roots.map(({ data }) => String(data.date || '').slice(0, 10)).filter(Boolean))];
    const dailySnapshots = await Promise.all(dates.map((day) =>
      transaction.get(expensesRef.where('date', '==', day))
    ));
    const dailyRows = new Map(dates.map((day, index) => [
      day,
      dailySnapshots[index].docs.map((document) => ({ id: document.id, ...(document.data() || {}) })),
    ]));

    const operations = roots.map(({ id, ref, data }) => {
      const previousDate = String(data.date || '').slice(0, 10);
      const rows = dailyRows.get(previousDate) || [{ id, ...data }];
      const keys = getExpenseOperationKeys(rows);
      const rowIndex = rows.findIndex((row) => row.id === id);
      const key = rowIndex >= 0 ? keys[rowIndex] : id;
      if (key !== id) {
        throw new Error('Une dépense sélectionnée est une ligne secondaire. Actualise la liste pour sélectionner la dépense principale.');
      }
      const parts = rows.filter((row, index) => index === rowIndex || keys[index] === id);
      if (!parts.length || !parts.some((part) => part.id === id)) {
        throw new Error('Une répartition de dépense est incomplète. Aucun changement n’a été effectué.');
      }
      if (parts.some((part) => part.neutralFlow === true || part.cashWithdrawal === true
        || part.flowType === 'loan_given' || part.debtId || part.repaymentDebtId)) {
        throw new Error('Une opération partagée contient un mouvement protégé. Aucun changement n’a été effectué.');
      }
      return { id, ref, data, previousDate, parts };
    });

    const changedOperations = operations.filter((operation) => operation.previousDate !== targetDate);
    if (!changedOperations.length) {
      return { success: true, updatedCount: 0, recordsUpdated: 0, date: targetDate, unchanged: true };
    }

    const totalFundingRows = changedOperations.reduce((sum, operation) => sum + operation.parts.length, 0);
    if (totalFundingRows > 350) {
      throw new Error('Cette sélection contient trop de lignes de répartition. Traite au maximum 350 lignes à la fois.');
    }

    const budgetOperations = changedOperations.filter((operation) =>
      operation.data.neutralFlow !== true && getExpenseTypeForBudget(operation.data) === 'consumption'
    );
    const touchedMonths = [...new Set(budgetOperations.flatMap((operation) => [
      operation.previousDate.slice(0, 7),
      targetDate.slice(0, 7),
    ]).filter((month) => /^\d{4}-\d{2}$/.test(month)))];
    const monthData = new Map();

    // Read all summaries, budget definitions and any required migration rows
    // before the transaction starts writing.
    for (const month of touchedMonths) {
      const [year, monthNumber] = month.split('-').map(Number);
      const lastDay = new Date(Date.UTC(year, monthNumber, 0)).toISOString().slice(0, 10);
      const summaryRef = userRef.collection('budgetSpendSummaries').doc(month);
      const [summarySnap, budgetSnap, monthExpensesSnap] = await Promise.all([
        transaction.get(summaryRef),
        transaction.get(userRef.collection('budgets').where('month', '==', month)),
        transaction.get(expensesRef.where('date', '>=', month + '-01').where('date', '<=', lastDay)),
      ]);
      let summary = summarySnap.exists && Number(summarySnap.data()?.version) === BUDGET_SPEND_SUMMARY_VERSION
        ? normalizeBudgetSpendSummary(summarySnap.data(), month)
        : null;
      if (!summary) {
        summary = buildBudgetSpendSummary(
          monthExpensesSnap.docs.map((document) => ({ id: document.id, ...(document.data() || {}) })),
          month
        );
      }
      monthData.set(month, {
        summaryRef,
        summary,
        budgets: budgetSnap.docs.map((document) => ({ id: document.id, ...(document.data() || {}) })),
        expenses: monthExpensesSnap.docs.map((document) => ({ id: document.id, ...(document.data() || {}) })),
      });
    }

    // First remove the selected expense allocations from their former months.
    for (const operation of budgetOperations) {
      const oldMonth = monthData.get(operation.previousDate.slice(0, 7));
      if (!oldMonth) continue;
      for (const [index, part] of operation.parts.entries()) {
        oldMonth.summary = applyBudgetSpendDelta(
          oldMonth.summary,
          part,
          -1,
          { countOperation: index === 0 }
        );
      }
    }

    // Then add every allocation to the target month while preserving its
    // original category, funding source, amount and shared-expense structure.
    const targetMonth = monthData.get(targetDate.slice(0, 7));
    for (const operation of budgetOperations) {
      for (const [index, part] of operation.parts.entries()) {
        targetMonth.summary = applyBudgetSpendDelta(
          targetMonth.summary,
          { ...part, date: targetDate },
          1,
          { countOperation: index === 0 }
        );
      }
    }

    const budgetWarnings = [];
    if (targetMonth) {
      const selectedExpenseIds = new Set(budgetOperations.flatMap((operation) => operation.parts.map((part) => String(part.id || ''))));
      const movedRows = budgetOperations.flatMap((operation) => operation.parts.map((part) => ({ ...part, date: targetDate })));
      const targetRows = targetMonth.expenses.filter((expense) => !selectedExpenseIds.has(String(expense.id || ''))).concat(movedRows);
      for (const budget of targetMonth.budgets) {
        const categoryId = String(budget.categoryId || '');
        const allocated = Number(budget.amount) || 0;
        if (!categoryId || allocated <= 0) continue;
        const after = calculateBudgetEnvelopeSpent(budget, targetRows, targetDate.slice(0, 7));
        if (after > allocated) budgetWarnings.push({
          categoryId,
          source: String(budget.incomeSourceId || 'all') === 'all' ? 'tous les revenus' : 'ce revenu',
          allocated,
          after,
          excess: after - allocated,
        });
      }
    }

    if (budgetWarnings.length && input.confirmBudgetOverrun !== true) {
      const warningText = budgetWarnings.map((warning) =>
        warning.categoryId + ' : budget ' + warning.allocated.toLocaleString('fr-FR')
        + ' FCFA, après changement de date ' + warning.after.toLocaleString('fr-FR')
        + ' FCFA (dépassement ' + warning.excess.toLocaleString('fr-FR') + ' FCFA)'
      ).join(' ; ');
      return {
        success: false,
        confirmationRequired: true,
        message: 'Cette date ferait dépasser un ou plusieurs budgets mensuels. ' + warningText + '. Veux-tu quand même continuer ?',
        warnings: budgetWarnings,
        date: targetDate,
      };
    }

    for (const operation of changedOperations) {
      for (const part of operation.parts) {
        transaction.update(expensesRef.doc(part.id), {
          date: targetDate,
          updatedAt: FieldValue.serverTimestamp(),
        });
      }
    }
    for (const state of monthData.values()) {
      transaction.set(state.summaryRef, {
        ...state.summary,
        updatedAt: FieldValue.serverTimestamp(),
      });
    }

    return {
      success: true,
      updatedCount: changedOperations.length,
      recordsUpdated: totalFundingRows,
      date: targetDate,
      amount: changedOperations.reduce((sum, operation) =>
        sum + operation.parts.reduce((operationSum, part) => operationSum + Math.max(0, Number(part.amount) || 0), 0), 0),
    };
  });
}

export async function reassignExpenseOperationsToSourceForUser(uid, expenseIds, incomeSourceId, input = {}) {
  const ids = [...new Set((Array.isArray(expenseIds) ? expenseIds : [])
    .map((value) => cleanText(value, 150))
    .filter((value) => value && !value.includes('/')))];
  const targetId = cleanText(incomeSourceId, 150);
  if (!ids.length) throw new Error('Sélectionne au moins une dépense.');
  if (ids.length > 50) throw new Error('Tu peux rattacher au maximum 50 opérations en une fois.');
  if (!targetId || targetId === 'all' || targetId === 'external') throw new Error('Choisis une source de revenu précise.');

  const userRef = userRefFor(uid);
  const incomesRef = subcol(uid, 'incomes');
  const expensesRef = subcol(uid, 'expenses');
  const rootRefs = ids.map((id) => expensesRef.doc(id));

  return adminDb.runTransaction(async (transaction) => {
    const [userSnap, incomesSnap, ...rootSnaps] = await Promise.all([
      transaction.get(userRef),
      transaction.get(incomesRef),
      ...rootRefs.map((ref) => transaction.get(ref)),
    ]);
    if (!userSnap.exists) throw new Error('Profil utilisateur introuvable.');
    const missing = rootSnaps.findIndex((snapshot) => !snapshot.exists);
    if (missing >= 0) throw new Error('Une dépense sélectionnée n’existe plus. Actualise la liste avant de continuer.');

    const roots = rootSnaps.map((snapshot, index) => ({
      id: ids[index],
      ref: rootRefs[index],
      data: snapshot.data() || {},
    }));
    if (roots.some(({ data }) => data.neutralFlow === true || data.cashWithdrawal === true
      || data.flowType === 'loan_given' || data.debtId || data.repaymentDebtId)) {
      throw new Error('La sélection contient un mouvement protégé par le module Dettes & prêts ou un transfert neutre. Retire-le de la sélection.');
    }

    const dates = [...new Set(roots.map(({ data }) => String(data.date || '').slice(0, 10)).filter(Boolean))];
    const dailySnapshots = await Promise.all(dates.map((date) =>
      transaction.get(expensesRef.where('date', '==', date))
    ));
    const dailyRows = new Map(dates.map((date, index) => [
      date,
      dailySnapshots[index].docs.map((document) => ({ id: document.id, ...(document.data() || {}) })),
    ]));

    const operations = roots.map(({ id, ref, data }) => {
      const date = String(data.date || '').slice(0, 10);
      const rows = dailyRows.get(date) || [{ id, ...data }];
      const keys = getExpenseOperationKeys(rows);
      const rowIndex = rows.findIndex((row) => row.id === id);
      const key = rowIndex >= 0 ? keys[rowIndex] : id;
      if (key !== id) {
        throw new Error('Une dépense sélectionnée est une ligne secondaire. Actualise la liste pour sélectionner la dépense principale.');
      }
      const parts = rows.filter((row, index) => index === rowIndex || keys[index] === id);
      if (!parts.length || !parts.some((part) => part.id === id)) throw new Error('Une répartition de dépense est incomplète. Aucun changement n’a été effectué.');
      if (parts.some((part) => part.neutralFlow === true || part.cashWithdrawal === true
        || part.flowType === 'loan_given' || part.debtId || part.repaymentDebtId)) {
        throw new Error('Une opération partagée contient un mouvement protégé. Aucun changement n’a été effectué.');
      }
      const amount = parts.reduce((sum, part) => sum + Math.max(0, Number(part.amount) || 0), 0);
      if (!Number.isSafeInteger(amount) || amount <= 0) throw new Error('Une dépense sélectionnée contient un montant invalide.');
      return { id, ref, data, date, parts, amount };
    });

    const targetIncome = incomesSnap.docs
      .filter((document) => document.id === targetId)
      .map((document) => ({ id: document.id, ...document.data() }))[0];
    if (!targetIncome) throw new Error('Cette source de revenu n’existe plus. Actualise les soldes puis réessaie.');
    if (targetIncome.cashPocket === true) throw new Error('Cette poche espèces n’est pas encore une source de financement directe.');
    if (targetIncome.neutralFlow === true
      && !(targetIncome.flowType === 'debt_borrowed' && targetIncome.availableAsFunding === true)) {
      throw new Error('Cette source ne peut pas financer une dépense.');
    }
    if (operations.some((operation) => targetIncome.projectId
      && String(operation.data.projectId || '') !== String(targetIncome.projectId))) {
      throw new Error('Cette source est réservée à un autre projet. Sélectionne uniquement les dépenses de ce projet.');
    }

    const totalFundingRows = operations.reduce((sum, operation) => sum + operation.parts.length, 0);
    if (totalFundingRows > 350) {
      throw new Error('Cette sélection contient trop de lignes de répartition. Traite au maximum 350 lignes de financement à la fois.');
    }

    const userData = userSnap.data() || {};
    let spentTotals = normalizeIncomeSpentTotals(userData.incomeSpentTotals);
    if (userData.incomeSpentTotalsVersion !== 1) {
      const allExpensesSnapshot = await transaction.get(expensesRef);
      spentTotals = calculateIncomeSpentTotals(allExpensesSnapshot.docs.map((document) => document.data() || {}));
    }

    // Release every selected allocation first, then validate the total against
    // the resulting balance of the target source.
    const nextSpentTotals = { ...spentTotals };
    for (const operation of operations) {
      for (const part of operation.parts) {
        const previousSourceId = String(part.incomeSourceId || '');
        if (!previousSourceId || previousSourceId === 'all' || previousSourceId === 'external'
          || previousSourceId.startsWith('pending_source_')) continue;
        nextSpentTotals[previousSourceId] = Math.max(0,
          (Number(nextSpentTotals[previousSourceId]) || 0) - Math.max(0, Number(part.amount) || 0));
      }
    }
    const balancesAfterRelease = buildIncomeBalancesFromTotals(
      incomesSnap.docs.map((document) => ({ id: document.id, ...document.data() })),
      nextSpentTotals
    );
    const targetBalance = balancesAfterRelease.find((income) => income.id === targetId);
    const totalAmount = operations.reduce((sum, operation) => sum + operation.amount, 0);
    if (!targetBalance || totalAmount > targetBalance.remaining) {
      throw new Error('Solde insuffisant sur « ' + (targetIncome.source || 'ce revenu') + ' » : '
        + (targetBalance?.remaining || 0).toLocaleString('fr-FR')
        + ' FCFA disponibles après libération des dépenses sélectionnées, contre '
        + totalAmount.toLocaleString('fr-FR') + ' FCFA nécessaires.');
    }

    const months = [...new Set(operations
      .filter((operation) => operation.data.neutralFlow !== true && getExpenseTypeForBudget(operation.data) === 'consumption')
      .map((operation) => operation.date.slice(0, 7))
      .filter((month) => /^\d{4}-\d{2}$/.test(month)))];
    const monthData = new Map();
    for (const month of months) {
      const [year, monthNumber] = month.split('-').map(Number);
      const lastDay = new Date(Date.UTC(year, monthNumber, 0)).toISOString().slice(0, 10);
      const summaryRef = userRef.collection('budgetSpendSummaries').doc(month);
      const [budgetSnap, summarySnap, monthExpensesSnap] = await Promise.all([
        transaction.get(userRef.collection('budgets').where('month', '==', month)),
        transaction.get(summaryRef),
        transaction.get(expensesRef.where('date', '>=', month + '-01').where('date', '<=', lastDay)),
      ]);
      let summary = summarySnap.exists && Number(summarySnap.data()?.version) === BUDGET_SPEND_SUMMARY_VERSION
        ? normalizeBudgetSpendSummary(summarySnap.data(), month)
        : null;
      if (!summary) {
        summary = buildBudgetSpendSummary(
          monthExpensesSnap.docs.map((document) => ({ id: document.id, ...(document.data() || {}) })),
          month
        );
      }
      monthData.set(month, {
        summaryRef,
        summary,
        budgets: budgetSnap.docs.map((document) => ({ id: document.id, ...(document.data() || {}) })),
        expenses: monthExpensesSnap.docs.map((document) => ({ id: document.id, ...(document.data() || {}) })),
      });
    }

    // Remove the selected operations from each month's current budget totals
    // before calculating the resulting source and category totals.
    for (const operation of operations) {
      const month = monthData.get(operation.date.slice(0, 7));
      if (!month) continue;
      for (const [index, part] of operation.parts.entries()) {
        month.summary = applyBudgetSpendDelta(month.summary, part, -1, { countOperation: index === 0 });
      }
    }

    const budgetWarnings = [];
    for (const [monthKey, month] of monthData.entries()) {
      const monthOperations = operations.filter((operation) => operation.date.slice(0, 7) === monthKey
        && getExpenseTypeForBudget(operation.data) === 'consumption');
      if (monthOperations.length) {
        const selectedExpenseIds = new Set(monthOperations.flatMap((operation) => operation.parts.map((part) => String(part.id || ''))));
        const reassignedRows = monthOperations.flatMap((operation) => operation.parts.map((part) => ({ ...part, incomeSourceId: targetId })));
        const rowsAfterReassignment = month.expenses.filter((expense) => !selectedExpenseIds.has(String(expense.id || ''))).concat(reassignedRows);
        const affectedCategories = new Set(monthOperations.map((operation) => String(operation.data.categoryId || '')));
        for (const budget of month.budgets) {
          const categoryId = String(budget.categoryId || '');
          const budgetSourceId = String(budget.incomeSourceId || 'all');
          const allocated = Number(budget.amount) || 0;
          if (!affectedCategories.has(categoryId) || allocated <= 0 || (budgetSourceId !== 'all' && budgetSourceId !== targetId)) continue;
          const after = calculateBudgetEnvelopeSpent(budget, rowsAfterReassignment, monthKey);
          if (after > allocated) budgetWarnings.push({
            source: budgetSourceId === 'all' ? 'tous les revenus' : (targetIncome.source || 'ce revenu'),
            categoryId,
            allocated,
            after,
            excess: after - allocated,
            date: monthKey,
          });
        }
      }
      for (const operation of monthOperations) {
        month.summary = applyBudgetSpendDelta(month.summary, {
          amount: operation.amount,
          categoryId: operation.data.categoryId,
          date: operation.date,
          incomeSourceId: targetId,
          expenseType: operation.data.expenseType || 'consumption',
          neutralFlow: false,
        }, 1);
      }
    }

    if (budgetWarnings.length && input.confirmBudgetOverrun !== true) {
      const warningText = budgetWarnings.map((warning) =>
        warning.categoryId + ' : budget ' + warning.allocated.toLocaleString('fr-FR')
        + ' FCFA, après rattachement ' + warning.after.toLocaleString('fr-FR')
        + ' FCFA (dépassement ' + warning.excess.toLocaleString('fr-FR') + ' FCFA)'
      ).join(' ; ');
      return {
        success: false,
        confirmationRequired: true,
        message: 'Le rattachement ferait dépasser un ou plusieurs budgets. ' + warningText + '. Veux-tu quand même continuer ?',
        warnings: budgetWarnings,
        amount: totalAmount,
        sourceId: targetId,
      };
    }

    const newSpentTotals = { ...nextSpentTotals };
    newSpentTotals[targetId] = Math.max(0, (Number(newSpentTotals[targetId]) || 0) + totalAmount);
    transaction.set(userRef, {
      incomeSpentTotals: normalizeIncomeSpentTotals(newSpentTotals),
      incomeSpentTotalsVersion: 1,
      incomeSpentTotalsUpdatedAt: FieldValue.serverTimestamp(),
    }, { merge: true });

    for (const month of monthData.values()) {
      transaction.set(month.summaryRef, {
        ...month.summary,
        updatedAt: FieldValue.serverTimestamp(),
      });
    }

    for (const operation of operations) {
      transaction.update(operation.ref, {
        amount: operation.amount,
        incomeSourceId: targetId,
        incomeSourceName: targetIncome.source || 'Revenu sans nom',
        awaitingIncomeSource: false,
        pendingIncomeSourceName: FieldValue.delete(),
        sharedExpenseId: FieldValue.delete(),
        sharedExpensePart: FieldValue.delete(),
        splitFromExpenseId: FieldValue.delete(),
        updatedAt: FieldValue.serverTimestamp(),
      });
      for (const part of operation.parts) {
        if (part.id !== operation.id) transaction.delete(expensesRef.doc(part.id));
      }
    }

    return {
      success: true,
      updatedCount: operations.length,
      expenseCount: operations.length,
      amount: totalAmount,
      incomeSourceId: targetId,
      incomeSourceName: targetIncome.source || 'Revenu sans nom',
    };
  });
}


/**
 * Delete several complete expense operations in one transaction.
 * Related shared funding rows, income balances, budget summaries and activity
 * history are updated together so a failed operation cannot leave half a batch.
 */
export async function deleteExpenseOperationsForUser(uid, expenseIds) {
  const ids = [...new Set((Array.isArray(expenseIds) ? expenseIds : [])
    .map((value) => cleanText(value, 150))
    .filter((value) => value && !value.includes('/')))];
  if (!ids.length) throw new Error('Sélectionne au moins une dépense à supprimer.');
  if (ids.length > 50) throw new Error('Tu peux supprimer au maximum 50 opérations en une fois.');

  const userRef = userRefFor(uid);
  const expensesRef = subcol(uid, 'expenses');
  const rootRefs = ids.map((id) => expensesRef.doc(id));
  const activityRefs = ids.map(() => subcol(uid, 'activity_log').doc());

  return adminDb.runTransaction(async (transaction) => {
    const [userSnap, ...rootSnaps] = await Promise.all([
      transaction.get(userRef),
      ...rootRefs.map((ref) => transaction.get(ref)),
    ]);
    if (!userSnap.exists) throw new Error('Profil utilisateur introuvable.');
    const missing = rootSnaps.findIndex((snapshot) => !snapshot.exists);
    if (missing >= 0) throw new Error('Une dépense sélectionnée n’existe plus. Actualise la liste puis réessaie.');

    const roots = rootSnaps.map((snapshot, index) => ({
      id: ids[index],
      ref: rootRefs[index],
      data: snapshot.data() || {},
    }));
    if (roots.some(({ data }) => data.neutralFlow === true || data.cashWithdrawal === true
      || data.flowType === 'loan_given' || data.debtId || data.repaymentDebtId)) {
      throw new Error('La sélection contient un mouvement protégé par le module Dettes & prêts ou un transfert neutre. Retire-le de la sélection.');
    }

    const dates = [...new Set(roots.map(({ data }) => String(data.date || '').slice(0, 10)).filter(Boolean))];
    const dailySnapshots = await Promise.all(dates.map((date) =>
      transaction.get(expensesRef.where('date', '==', date))
    ));
    const dailyRows = new Map(dates.map((date, index) => [
      date,
      dailySnapshots[index].docs.map((document) => ({ id: document.id, ...(document.data() || {}) })),
    ]));

    const operations = roots.map(({ id, ref, data }) => {
      const date = String(data.date || '').slice(0, 10);
      const rows = dailyRows.get(date) || [{ id, ...data }];
      const keys = getExpenseOperationKeys(rows);
      const rowIndex = rows.findIndex((row) => row.id === id);
      const key = rowIndex >= 0 ? keys[rowIndex] : id;
      if (key !== id) {
        throw new Error('Une dépense sélectionnée est une ligne secondaire d’une opération partagée. Actualise la liste et sélectionne la dépense principale.');
      }
      const parts = rows.filter((row, index) => index === rowIndex || keys[index] === id);
      if (!parts.length || !parts.some((part) => part.id === id)) throw new Error('Une répartition de dépense est incomplète. Aucune suppression n’a été effectuée.');
      if (parts.some((part) => part.neutralFlow === true || part.cashWithdrawal === true
        || part.flowType === 'loan_given' || part.debtId || part.repaymentDebtId)) {
        throw new Error('Une opération partagée contient un mouvement protégé. Aucune suppression n’a été effectuée.');
      }
      const amount = parts.reduce((sum, part) => sum + Math.max(0, Number(part.amount) || 0), 0);
      if (!Number.isSafeInteger(amount) || amount <= 0) throw new Error('Une dépense sélectionnée contient un montant invalide.');
      return { id, ref, data, date, parts, amount };
    });

    const totalFundingRows = operations.reduce((sum, operation) => sum + operation.parts.length, 0);
    if (totalFundingRows > 350) {
      throw new Error('Cette sélection contient trop de lignes de répartition. Traite au maximum 350 lignes de financement à la fois.');
    }

    const userData = userSnap.data() || {};
    let nextSpentTotals = normalizeIncomeSpentTotals(userData.incomeSpentTotals);
    if (userData.incomeSpentTotalsVersion !== 1) {
      const allExpensesSnapshot = await transaction.get(expensesRef);
      nextSpentTotals = calculateIncomeSpentTotals(allExpensesSnapshot.docs.map((document) => document.data() || {}));
    }
    nextSpentTotals = { ...nextSpentTotals };
    for (const operation of operations) {
      for (const part of operation.parts) {
        const incomeId = String(part.incomeSourceId || '');
        if (!incomeId || incomeId === 'all' || incomeId === 'external'
          || incomeId.startsWith('pending_source_')) continue;
        nextSpentTotals[incomeId] = Math.max(0,
          (Number(nextSpentTotals[incomeId]) || 0) - Math.max(0, Number(part.amount) || 0));
      }
    }

    const months = [...new Set(operations
      .filter((operation) => operation.data.neutralFlow !== true && getExpenseTypeForBudget(operation.data) === 'consumption')
      .map((operation) => operation.date.slice(0, 7))
      .filter((month) => /^\d{4}-\d{2}$/.test(month)))];
    const monthData = new Map();
    for (const month of months) {
      const [year, monthNumber] = month.split('-').map(Number);
      const lastDay = new Date(Date.UTC(year, monthNumber, 0)).toISOString().slice(0, 10);
      const summaryRef = userRef.collection('budgetSpendSummaries').doc(month);
      const summarySnap = await transaction.get(summaryRef);
      let summary = summarySnap.exists && Number(summarySnap.data()?.version) === BUDGET_SPEND_SUMMARY_VERSION
        ? normalizeBudgetSpendSummary(summarySnap.data(), month)
        : null;
      if (!summary) {
        const monthExpensesSnap = await transaction.get(
          expensesRef.where('date', '>=', month + '-01').where('date', '<=', lastDay)
        );
        summary = buildBudgetSpendSummary(
          monthExpensesSnap.docs.map((document) => ({ id: document.id, ...(document.data() || {}) })),
          month
        );
      }
      monthData.set(month, { summaryRef, summary });
    }

    for (const operation of operations) {
      const month = monthData.get(operation.date.slice(0, 7));
      if (!month) continue;
      for (const [index, part] of operation.parts.entries()) {
        month.summary = applyBudgetSpendDelta(month.summary, part, -1, { countOperation: index === 0 });
      }
    }

    transaction.set(userRef, {
      incomeSpentTotals: normalizeIncomeSpentTotals(nextSpentTotals),
      incomeSpentTotalsVersion: 1,
      incomeSpentTotalsUpdatedAt: FieldValue.serverTimestamp(),
    }, { merge: true });

    for (const month of monthData.values()) {
      transaction.set(month.summaryRef, {
        ...month.summary,
        updatedAt: FieldValue.serverTimestamp(),
      });
    }

    operations.forEach((operation, index) => {
      transaction.create(activityRefs[index], {
        eventType: 'deleted',
        entityType: 'expense',
        entityId: operation.id,
        amount: operation.amount,
        date: operation.date,
        categoryId: cleanText(operation.data.categoryId, 80) || 'other',
        label: cleanText(operation.data.note, 120) || 'Dépense',
        deletedAt: FieldValue.serverTimestamp(),
      });
      for (const part of operation.parts) transaction.delete(expensesRef.doc(part.id));
    });

    return {
      success: true,
      deletedCount: operations.length,
      amount: operations.reduce((sum, operation) => sum + operation.amount, 0),
    };
  });
}

export async function deleteExpenseForUser(uid, expenseId) {
  const id = cleanText(expenseId, 150);
  if (!id) throw new Error('Identifiant de dépense manquant.');
  const expenseRef = subcol(uid, 'expenses').doc(id);
  const userRef = userRefFor(uid);
  const expensesRef = subcol(uid, 'expenses');
  const activityRef = subcol(uid, 'activity_log').doc();
  await adminDb.runTransaction(async (transaction) => {
    const [snapshot, userSnapshot] = await Promise.all([
      transaction.get(expenseRef),
      transaction.get(userRef),
    ]);
    if (!snapshot.exists) throw new Error('Dépense introuvable.');
    const data = snapshot.data() || {};
    const sameDateRowsSnap = data.date
      ? await transaction.get(expensesRef.where('date', '==', String(data.date).slice(0, 10)))
      : { docs: [] };
    const sameDateRows = sameDateRowsSnap.docs.map((document) => ({ id: document.id, ...(document.data() || {}) }));
    const sameDateOperationKeys = getExpenseOperationKeys(sameDateRows);
    const deletedRowIndex = sameDateRows.findIndex((row) => row.id === id);
    const operationKey = deletedRowIndex >= 0 ? sameDateOperationKeys[deletedRowIndex] : id;
    if (operationKey !== id) {
      throw new Error('Cette ligne fait partie d’une dépense partagée. Supprime la dépense principale pour supprimer toute sa répartition.');
    }
    const relatedRows = [
      { id, ...data },
      ...sameDateRows.filter((row, index) => row.id !== id && sameDateOperationKeys[index] === operationKey),
    ];
    if (data.flowType === 'loan_given' || data.repaymentDebtId) throw new Error('Ce mouvement est lié au module Dettes & prêts. Gère-le depuis cette rubrique pour préserver les soldes.');
    const userData = userSnapshot.exists ? userSnapshot.data() || {} : {};
    const expenseMonth = String(data.date || '').slice(0, 7);
    const budgetSummaryRef = expenseMonth
      ? subcol(uid, 'budgetSpendSummaries').doc(expenseMonth) : null;
    const budgetSummarySnap = budgetSummaryRef ? await transaction.get(budgetSummaryRef) : null;
    if (userData.incomeSpentTotalsVersion === 1) {
      const totals = normalizeIncomeSpentTotals(userData.incomeSpentTotals);
      for (const row of relatedRows) {
        const incomeId = String(row.incomeSourceId || '');
        if (incomeId && incomeId !== 'external') {
          totals[incomeId] = Math.max(0, (Number(totals[incomeId]) || 0) - Math.max(0, Number(row.amount) || 0));
        }
      }
      transaction.set(userRef, {
        incomeSpentTotals: totals,
        incomeSpentTotalsVersion: 1,
        incomeSpentTotalsUpdatedAt: FieldValue.serverTimestamp(),
      }, { merge: true });
    }
    if (budgetSummarySnap?.exists && Number(budgetSummarySnap.data()?.version) === BUDGET_SPEND_SUMMARY_VERSION) {
      let budgetSummary = normalizeBudgetSpendSummary(budgetSummarySnap.data(), expenseMonth);
      for (const [index, row] of relatedRows.entries()) {
        budgetSummary = applyBudgetSpendDelta(
          budgetSummary,
          row,
          -1,
          { countOperation: index === 0 },
        );
      }
      transaction.set(budgetSummaryRef, {
        ...budgetSummary,
        updatedAt: FieldValue.serverTimestamp(),
      });
    }
    transaction.create(activityRef, {
      eventType: 'deleted', entityType: 'expense', entityId: id,
      amount: Number(data.amount) || 0, date: String(data.date || '').slice(0, 10),
      categoryId: cleanText(data.categoryId, 80) || 'other',
      label: cleanText(data.note, 120) || 'Dépense',
      deletedAt: FieldValue.serverTimestamp(),
    });
    relatedRows.slice(1).forEach((row) => transaction.delete(expensesRef.doc(row.id)));
    transaction.delete(expenseRef);
  });
  return { success: true, expenseId: id, message: 'Dépense supprimée.' };
}

export async function deleteIncomeForUser(uid, incomeId) {
  const id = cleanText(incomeId, 150);
  if (!id) throw new Error('Identifiant de revenu manquant.');
  const incomeRef = subcol(uid, 'incomes').doc(id);
  const activityRef = subcol(uid, 'activity_log').doc();
  await adminDb.runTransaction(async (transaction) => {
    const snapshot = await transaction.get(incomeRef);
    if (!snapshot.exists) throw new Error('Revenu introuvable.');
    const data = snapshot.data() || {};
    if (data.flowType === 'debt_borrowed' || data.categoryId === 'debt_borrowed' || data.debtId || data.repaymentDebtId) {
      throw new Error('Ce revenu est lié au module Dettes & prêts. Gère-le depuis cette rubrique pour préserver les soldes.');
    }
    transaction.create(activityRef, {
      eventType: 'deleted', entityType: 'income', entityId: id,
      amount: Number(data.amount) || 0, date: String(data.date || data.month || '').slice(0, 10),
      categoryId: cleanText(data.categoryId, 80) || 'other_income',
      label: cleanText(data.source, 120) || 'Revenu',
      deletedAt: FieldValue.serverTimestamp(),
    });
    transaction.delete(incomeRef);
  });
  return { success: true, incomeId: id, message: 'Revenu supprimé.' };
}

export async function deleteDebtForUser(uid, debtId) {
  const id = cleanText(debtId, 150);
  if (!id || id.includes('/')) throw new Error('Identifiant de dette ou de prêt invalide.');

  const userRef = userRefFor(uid);
  const debtRef = subcol(uid, 'debts').doc(id);
  const activityRef = subcol(uid, 'activity_log').doc();
  const incomesRef = subcol(uid, 'incomes');
  const expensesRef = subcol(uid, 'expenses');

  return adminDb.runTransaction(async (transaction) => {
    const [userSnap, debtSnap, repaymentSnap] = await Promise.all([
      transaction.get(userRef),
      transaction.get(debtRef),
      transaction.get(debtRef.collection('repayments').limit(1)),
    ]);
    if (!userSnap.exists || !debtSnap.exists) throw new Error('Cette dette ou ce prêt est introuvable.');

    const userData = userSnap.data() || {};
    const debt = debtSnap.data() || {};
    if (!['i_owe', 'owed_to_me'].includes(debt.type)) throw new Error('Le type de dette ne peut pas être supprimé depuis cette rubrique.');
    if (['pending', 'accepted'].includes(String(debt.linkStatus || ''))
      || debt.peerDebtId || debt.linkedDebtId) {
      throw new Error('Cette dette est liée ou en attente de synchronisation avec un autre compte Pata. Termine ou annule la liaison avant de la supprimer.');
    }
    const originalAmount = Math.max(0, Number(debt.amount) || 0);
    const remaining = Math.max(0, Number(debt.remaining) || 0);
    const alreadyRepaid = Math.max(0, originalAmount - remaining);
    const hasRepaymentHistory = alreadyRepaid > 0 || !repaymentSnap.empty || debt.status === 'paid';
    if (hasRepaymentHistory) {
      if (remaining > 0) {
        throw new Error('Cette dette a déjà été partiellement remboursée et il reste un montant à payer. Pata la conserve pour que tu n’oublies pas ce solde.');
      }
      const transactionId = cleanText(debt.transactionId, 150);
      const archivedLedgerRef = transactionId
        ? (debt.type === 'i_owe' ? incomesRef.doc(transactionId) : expensesRef.doc(transactionId))
        : null;
      const archivedLedgerSnap = archivedLedgerRef ? await transaction.get(archivedLedgerRef) : null;
      const wasActive = ['active', 'partial', 'late'].includes(String(debt.status || ''));
      transaction.update(debtRef, {
        archived: true,
        archivedAt: FieldValue.serverTimestamp(),
        status: 'paid',
        remaining: 0,
        updatedAt: FieldValue.serverTimestamp(),
      });
      if (archivedLedgerRef && archivedLedgerSnap?.exists && debt.convertedToIncome !== true) transaction.update(archivedLedgerRef, {
        debtArchived: true,
        debtArchivedAt: FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp(),
      });
      if (wasActive) transaction.set(userRef, {
        activeDebtCount: Math.max(0, (Number(userData.activeDebtCount) || 0) - 1),
      }, { merge: true });
      transaction.create(activityRef, {
        eventType: 'archived',
        entityType: debt.type === 'i_owe' ? 'debt' : 'loan',
        entityId: id,
        amount: originalAmount,
        label: cleanText(debt.person || debt.bankName, 120) || (debt.type === 'i_owe' ? 'Dette soldée' : 'Prêt soldé'),
        deletedAt: FieldValue.serverTimestamp(),
      });
      return {
        success: true,
        debtId: id,
        archived: true,
        deletedTransactionCount: 0,
        message: 'Dossier retiré de la liste. Les remboursements et les opérations financières restent conservés dans ton historique.',
      };
    }

    const transactionId = cleanText(debt.transactionId, 150);
    const isPayableDebt = debt.type === 'i_owe';
    const ledgerRef = transactionId
      ? (isPayableDebt ? incomesRef.doc(transactionId) : expensesRef.doc(transactionId))
      : null;
    const ledgerSnap = ledgerRef ? await transaction.get(ledgerRef) : null;

    const nowMonth = monthKey();
    const profilePatch = {};
    let deletedTransactionCount = 0;

    if (isPayableDebt) {
      // Si l'emprunt a déjà été corrigé en revenu ordinaire, on conserve ce revenu :
      // seule l'ancienne fiche de dette est supprimée.
      if (ledgerSnap?.exists && debt.convertedToIncome !== true) {
        const income = ledgerSnap.data() || {};
        if (income.repaymentDebtId || income.flowType === 'repayment_received') {
          throw new Error('Cette écriture est liée à un remboursement. Elle doit rester dans l’historique.');
        }
        const linkedExpenses = transactionId
          ? await transaction.get(expensesRef.where('incomeSourceId', '==', transactionId))
          : { docs: [] };
        if (linkedExpenses.docs.length) {
          throw new Error('Cet emprunt a déjà financé une ou plusieurs dépenses. Supprimer la dette ferait perdre le lien entre ces dépenses et leur source d’argent. Conserve le dossier pour préserver ton historique.');
        }
        if (income.flowType === 'debt_borrowed' || income.categoryId === 'debt_borrowed' || income.debtId === id) {
          transaction.delete(ledgerRef);
          deletedTransactionCount = 1;
          // Les anciennes dettes neutres n'étaient pas intégrées aux compteurs du profil.
          if (income.neutralFlow !== true) {
            const incomeMonth = String(income.month || income.date || '').slice(0, 7);
            const stats = normalizeMonthlyStatsForMonth(userData.monthlyStats || {}, nowMonth);
            if (incomeMonth === nowMonth) {
              profilePatch.monthlyStats = {
                ...stats,
                incomes: Math.max(0, (Number(stats.incomes) || 0) - 1),
                lastResetMonth: nowMonth,
              };
            }
            profilePatch.lifetimeIncomeAmount = FieldValue.increment(-(Number(income.amount) || 0));
            profilePatch.lifetimeIncomeCount = FieldValue.increment(-1);
          }
        } else {
          throw new Error('L’écriture liée à cette dette a changé de nature. Corrige-la dans Revenus avant de supprimer le dossier.');
        }
      }
    } else if (ledgerSnap?.exists) {
      const mainExpense = ledgerSnap.data() || {};
      if (mainExpense.pendingConfirmation === true || mainExpense.debtRequestId) {
        throw new Error('Ce prêt attend une confirmation dans Pata. La liaison doit être terminée avant sa suppression.');
      }
      if (mainExpense.flowType !== 'loan_given' || (mainExpense.debtId && mainExpense.debtId !== id)) {
        throw new Error('L’écriture liée à ce prêt n’est plus reconnue comme un prêt accordé. Elle doit être vérifiée avant suppression.');
      }

      let relatedRows = [{ id: transactionId, ...mainExpense }];
      const sharedExpenseId = cleanText(mainExpense.sharedExpenseId, 150);
      if (sharedExpenseId) {
        const sharedSnap = await transaction.get(expensesRef.where('sharedExpenseId', '==', sharedExpenseId));
        relatedRows = sharedSnap.docs.map((document) => ({ id: document.id, ...(document.data() || {}) }));
        if (!relatedRows.some((row) => row.id === transactionId)) relatedRows.unshift({ id: transactionId, ...mainExpense });
      }
      if (relatedRows.some((row) => row.flowType !== 'loan_given' || (row.debtId && row.debtId !== id)
        || row.repaymentDebtId || row.pendingConfirmation === true)) {
        throw new Error('Les écritures de ce prêt sont partagées ou liées à une autre opération. Pata les conserve pour éviter de modifier d’autres soldes.');
      }

      if (userData.incomeSpentTotalsVersion === 1) {
        const totals = normalizeIncomeSpentTotals(userData.incomeSpentTotals);
        for (const row of relatedRows) {
          const sourceId = String(row.incomeSourceId || '').trim();
          if (!sourceId || sourceId === 'external' || sourceId.includes('/')) continue;
          totals[sourceId] = Math.max(0, (Number(totals[sourceId]) || 0) - Math.max(0, Number(row.amount) || 0));
        }
        profilePatch.incomeSpentTotals = totals;
        profilePatch.incomeSpentTotalsVersion = 1;
        profilePatch.incomeSpentTotalsUpdatedAt = FieldValue.serverTimestamp();
      }

      const loanMonth = String(mainExpense.date || '').slice(0, 7);
      if (loanMonth && /^\d{4}-\d{2}$/.test(loanMonth)) {
        const budgetSummaryRef = subcol(uid, 'budgetSpendSummaries').doc(loanMonth);
        const budgetSummarySnap = await transaction.get(budgetSummaryRef);
        if (budgetSummarySnap.exists) {
          let budgetSummary;
          if (Number(budgetSummarySnap.data()?.version) === BUDGET_SPEND_SUMMARY_VERSION) {
            budgetSummary = normalizeBudgetSpendSummary(budgetSummarySnap.data(), loanMonth);
          } else {
            const [year, monthNumber] = loanMonth.split('-').map(Number);
            const monthEnd = new Date(Date.UTC(year, monthNumber, 0)).toISOString().slice(0, 10);
            const monthExpensesSnap = await transaction.get(
              expensesRef.where('date', '>=', loanMonth + '-01').where('date', '<=', monthEnd)
            );
            budgetSummary = buildBudgetSpendSummary(
              monthExpensesSnap.docs.map((document) => ({ id: document.id, ...(document.data() || {}) })),
              loanMonth
            );
          }
          for (const row of relatedRows) {
            budgetSummary = applyBudgetSpendDelta(budgetSummary, row, -1, { countOperation: false });
          }
          transaction.set(budgetSummaryRef, {
            ...budgetSummary,
            updatedAt: FieldValue.serverTimestamp(),
          });
        }
      }

      const countedExpenseRows = relatedRows.filter((row) => row.neutralFlow !== true);
      if (countedExpenseRows.length) {
        const countedAmount = countedExpenseRows.reduce((sum, row) => sum + (Number(row.amount) || 0), 0);
        profilePatch.lifetimeExpenseAmount = FieldValue.increment(-countedAmount);
        profilePatch.lifetimeExpenseCount = FieldValue.increment(-countedExpenseRows.length);
        const expenseMonth = String(mainExpense.date || '').slice(0, 7);
        if (expenseMonth === nowMonth) {
          const stats = normalizeMonthlyStatsForMonth(userData.monthlyStats || {}, nowMonth);
          profilePatch.monthlyStats = {
            ...stats,
            expenses: Math.max(0, (Number(stats.expenses) || 0) - countedExpenseRows.length),
            lastResetMonth: nowMonth,
          };
        }
      }
      relatedRows.forEach((row) => transaction.delete(expensesRef.doc(row.id)));
      deletedTransactionCount = relatedRows.length;
    }

    const wasActive = ['active', 'partial', 'late'].includes(String(debt.status || ''));
    if (wasActive) {
      profilePatch.activeDebtCount = Math.max(0, (Number(userData.activeDebtCount) || 0) - 1);
    }
    if (Object.keys(profilePatch).length) transaction.set(userRef, profilePatch, { merge: true });

    transaction.create(activityRef, {
      eventType: 'deleted',
      entityType: isPayableDebt ? 'debt' : 'loan',
      entityId: id,
      amount: originalAmount,
      date: String(debt.createdAt?.toDate ? debt.createdAt.toDate().toISOString().slice(0, 10) : debt.dueDate || '').slice(0, 10),
      label: cleanText(debt.person || debt.bankName, 120) || (isPayableDebt ? 'Dette contractée' : 'Prêt accordé'),
      deletedAt: FieldValue.serverTimestamp(),
    });
    transaction.delete(debtRef);

    return {
      success: true,
      debtId: id,
      deletedTransactionCount,
      message: isPayableDebt ? 'Dette supprimée.' : 'Prêt supprimé.',
    };
  });
}

function addFrequency(date, frequency, anchorDay = date.getUTCDate()) {
  const next = new Date(date.getTime());
  if (frequency === 'daily') next.setUTCDate(next.getUTCDate() + 1);
  else if (frequency === 'weekly') next.setUTCDate(next.getUTCDate() + 7);
  else if (frequency === 'monthly') {
    const targetDay = Math.max(1, Math.min(31, Number(anchorDay) || next.getUTCDate()));
    next.setUTCDate(1);
    next.setUTCMonth(next.getUTCMonth() + 1);
    const lastDay = new Date(Date.UTC(next.getUTCFullYear(), next.getUTCMonth() + 1, 0)).getUTCDate();
    next.setUTCDate(Math.min(targetDay, lastDay));
  }
  return next;
}

function advancePastMissedRuns(dueDate, frequency, now, endDate, anchorDay = dueDate.getUTCDate()) {
  let next = new Date(dueDate.getTime());
  let count = 0;
  do {
    next = addFrequency(next, frequency, anchorDay);
    count += 1;
  } while (next <= now && count < 5000);
  if (count >= 5000) throw new Error('Fréquence d’automatisation invalide ou trop ancienne.');
  if (endDate && next > endDate) return { nextRun: null, completed: true };
  return { nextRun: next.toISOString(), completed: false };
}

export async function runAutomationForUser(uid, now = new Date()) {
  const automationSnapshot = await subcol(uid, 'automations').get();
  let executed = 0;
  let skipped = 0;
  let completed = 0;

  for (const automationDoc of automationSnapshot.docs) {
    const autoRef = automationDoc.ref;
    let result;
    try {
      result = await adminDb.runTransaction(async (transaction) => {
      const freshAuto = await transaction.get(autoRef);
      if (!freshAuto.exists) return 'ignored';
      const auto = freshAuto.data();
      if (auto.active === false) return 'ignored';

      const dueDate = toDate(auto.nextRun);
      if (!dueDate || dueDate > now) return 'ignored';
      const endDate = toDate(auto.endDate);
      if (endDate && dueDate > endDate) {
        transaction.update(autoRef, { active: false, nextRun: null, lastRunStatus: 'COMPLETED', lastRunMessage: 'Période terminée.', updatedAt: FieldValue.serverTimestamp() });
        return 'completed';
      }
      if (!FREQUENCIES.includes(auto.frequency) || !Number.isFinite(Number(auto.amount)) || Number(auto.amount) <= 0) {
        transaction.update(autoRef, { active: false, lastRunAt: now.toISOString(), lastRunStatus: 'ERROR', lastRunMessage: 'Paramètres invalides : automatisation mise en pause.', updatedAt: FieldValue.serverTimestamp() });
        return 'skipped';
      }
      const anchorDay = Number(auto.anchorDay) || dueDate.getUTCDate();
      const nextInfo = advancePastMissedRuns(dueDate, auto.frequency, now, endDate, anchorDay);
      const userRef = userRefFor(uid);
      const expensesRef = subcol(uid, 'expenses');
      const [userSnap, incomesSnap] = await Promise.all([
        transaction.get(userRef),
        transaction.get(subcol(uid, 'incomes')),
      ]);
      if (!userSnap.exists) throw new Error('Profil utilisateur introuvable.');
      const userData = userSnap.data();
      const currentMonth = monthKey(now);
      let monthlyStats = { ...(userData.monthlyStats || {}) };
      if (monthlyStats.lastResetMonth !== currentMonth) {
        monthlyStats = { ...monthlyStats, expenses: 0, incomes: 0, budgets: 0, goals: 0, vitalForecasts: 0, durationForecasts: 0, lastResetMonth: currentMonth };
      }
      const freeQuotaReached = !isPremium(userData) && (Number(monthlyStats.expenses) || 0) >= FREE_EXPENSE_LIMIT;
      const incomes = incomesSnap.docs.map((doc) => ({ id: doc.id, ...doc.data() }));
      let incomeSpentTotals = normalizeIncomeSpentTotals(userData.incomeSpentTotals);
      const needsSpendMigration = userData.incomeSpentTotalsVersion !== 1;
      let spendSummaryPersisted = !needsSpendMigration;
      if (needsSpendMigration) {
        const legacyExpensesSnap = await transaction.get(expensesRef);
        incomeSpentTotals = calculateIncomeSpentTotals(legacyExpensesSnap.docs.map((document) => document.data() || {}));
      }
      const balances = buildIncomeBalancesFromTotals(incomes, incomeSpentTotals);
      const amount = Math.round(Number(auto.amount));
      let allocations = [];
      const sourceId = auto.incomeSourceId || 'all';
      if (!freeQuotaReached && sourceId === 'all') {
        let remaining = amount;
        const available = balances.reduce((sum, item) => sum + item.remaining, 0);
        if (available >= amount) {
          for (const income of [...balances].sort((a, b) => a.remaining - b.remaining)) {
            if (remaining <= 0) break;
            if (income.remaining <= 0) continue;
            const allocated = Math.min(income.remaining, remaining);
            allocations.push({ income, amount: allocated });
            remaining -= allocated;
          }
        }
      } else if (!freeQuotaReached) {
        const income = balances.find((item) => item.id === sourceId);
        if (income && income.remaining >= amount) allocations = [{ income, amount }];
      }

      let status = 'SKIPPED';
      let message = freeQuotaReached
        ? `Dépense non enregistrée : la limite mensuelle de ${FREE_EXPENSE_LIMIT} dépenses du compte gratuit est atteinte. Passe à Premium pour continuer.`
        : `Fonds insuffisants sur la source « ${auto.incomeSourceName || (sourceId === 'all' ? 'Tous les revenus' : sourceId)} ».`;
      if (allocations.length) {
        const expenseDate = new Intl.DateTimeFormat('en-CA', {
          timeZone: 'Africa/Douala', year: 'numeric', month: '2-digit', day: '2-digit',
        }).format(now);
        const monthStart = expenseDate.slice(0, 7) + '-01';
        const [budgetSnapshot, monthExpensesSnapshot] = await Promise.all([
          transaction.get(subcol(uid, 'budgets').where('month', '==', expenseDate.slice(0, 7))),
          transaction.get(expensesRef.where('date', '>=', monthStart).where('date', '<=', expenseDate)),
        ]);
        const monthExpenses = monthExpensesSnapshot.docs.map((document) => document.data() || {});
        const plannedBySource = new Map();
        allocations.forEach(({ income, amount: allocated }) => plannedBySource.set(income.id, (plannedBySource.get(income.id) || 0) + allocated));
        const budgetWarnings = [];
        for (const budgetDoc of budgetSnapshot.docs) {
          const budget = budgetDoc.data();
          if (budget.categoryId !== auto.categoryId) continue;
          const budgetSource = budget.incomeSourceId || 'all';
          const planned = budgetSource === 'all' ? amount : (plannedBySource.get(budgetSource) || 0);
          if (planned <= 0) continue;
          const alreadySpent = monthExpenses.filter((item) => !item.neutralFlow
            && getExpenseTypeForBudget(item) === 'consumption'
            && item.categoryId === auto.categoryId
            && (budgetSource === 'all' || item.incomeSourceId === budgetSource))
            .reduce((sum, item) => sum + (Number(item.amount) || 0), 0);
          const allocated = Number(budget.amount) || 0;
          if (allocated > 0 && alreadySpent + planned > allocated) {
            const sourceLabel = budgetSource === 'all' ? 'tous les revenus' : (incomes.find((item) => item.id === budgetSource)?.source || 'ce revenu');
            budgetWarnings.push(`${sourceLabel} : budget ${allocated.toLocaleString('fr-FR')} FCFA, après cette opération ${ (alreadySpent + planned).toLocaleString('fr-FR')} FCFA`);
          }
        }
        if (budgetWarnings.length) {
          message = `Dépense non enregistrée : elle dépasserait le budget prévu. ${budgetWarnings.join(' ; ')}. Tu peux ajuster le budget ou enregistrer manuellement après confirmation.`;
        } else {
        const plannedExpenses = allocations.map(({ income, amount: allocated }, index) => {
          // Deterministic ID: retries of the same due occurrence cannot duplicate a charge.
          const runStamp = String(dueDate.getTime());
          const expenseId = `auto_${autoRef.id}_${runStamp}_${index}`.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 140);
          const expenseRef = subcol(uid, 'expenses').doc(expenseId);
          return {
            ref: expenseRef,
            data: {
              amount: allocated,
              categoryId: cleanText(auto.categoryId, 80) || 'other',
              note: cleanText(auto.note, 250) || 'Dépense automatique',
              date: expenseDate,
              incomeSourceId: income.id,
              incomeSourceName: income.source || 'Revenu sans nom',
              automationId: autoRef.id,
              automationDueAt: dueDate.toISOString(),
              createdAt: FieldValue.serverTimestamp(),
            },
          };
        });
        const automatedSharedExpenseId = plannedExpenses.length > 1 ? plannedExpenses[0].ref.id : '';
        if (automatedSharedExpenseId) {
          plannedExpenses.forEach((item, index) => {
            item.data.sharedExpenseId = automatedSharedExpenseId;
            item.data.sharedExpensePart = index + 1;
            if (index > 0) item.data.splitFromExpenseId = automatedSharedExpenseId;
          });
        }
        // Reads are completed before writes. A retry sees the original record instead of charging twice.
        const existingRuns = await Promise.all(plannedExpenses.map((item) => transaction.get(item.ref)));
        const existingCount = existingRuns.filter((snapshot) => snapshot.exists).length;
        if (existingCount > 0 && existingCount !== plannedExpenses.length) {
          throw new Error('Exécution partielle déjà détectée pour cette échéance. Vérification manuelle nécessaire.');
        }
        if (existingCount === plannedExpenses.length) {
          status = 'EXECUTED';
          message = 'Cette occurrence avait déjà été enregistrée; aucun doublon n’a été créé.';
        } else {
          plannedExpenses.forEach((item) => transaction.create(item.ref, item.data));
          status = 'EXECUTED';
          message = `Dépense automatique enregistrée : ${amount.toLocaleString('fr-FR')} FCFA.`;
          if (!isPremium(userData)) monthlyStats.expenses = (Number(monthlyStats.expenses) || 0) + 1;
          transaction.set(userRef, {
            incomeSpentTotals: applyIncomeSpendAllocations(incomeSpentTotals, allocations),
            incomeSpentTotalsVersion: 1,
            incomeSpentTotalsUpdatedAt: FieldValue.serverTimestamp(),
            lifetimeExpenseAmount: FieldValue.increment(amount),
            lifetimeExpenseCount: FieldValue.increment(1),
            ...(!isPremium(userData) ? { monthlyStats } : {}),
          }, { merge: true });
          spendSummaryPersisted = true;
        }
        }
      }

      const update = {
        nextRun: nextInfo.nextRun,
        active: !nextInfo.completed,
        lastRunAt: now.toISOString(),
        lastDueAt: dueDate.toISOString(),
        lastRunStatus: nextInfo.completed && status === 'SKIPPED' ? 'COMPLETED' : status,
        lastRunMessage: nextInfo.completed && status === 'SKIPPED' ? 'Période terminée.' : message,
        runCount: (Number(auto.runCount) || 0) + (status === 'EXECUTED' ? 1 : 0),
        updatedAt: FieldValue.serverTimestamp(),
      };
      transaction.update(autoRef, update);
      if (needsSpendMigration && !spendSummaryPersisted) {
        transaction.set(userRef, {
          incomeSpentTotals,
          incomeSpentTotalsVersion: 1,
          incomeSpentTotalsUpdatedAt: FieldValue.serverTimestamp(),
        }, { merge: true });
      }
      if (status === 'EXECUTED') return 'executed';
      if (nextInfo.completed) return 'completed';
      return 'skipped';
      });
    } catch (automationError) {
      console.error(`[AUTOMATION] ${autoRef.id} (${uid}) :`, automationError.message);
      skipped += 1;
      continue;
    }

    if (result === 'executed') executed += 1;
    else if (result === 'skipped') skipped += 1;
    else if (result === 'completed') completed += 1;
  }

  return { executed, skipped, completed, checked: automationSnapshot.size };
}

const WEEKLY_CATEGORY_LABELS = {
  gift_donation: 'Don / Cadeau',
  airtime: 'Télécom / Internet',
  food: 'Alimentation', transport: 'Transport', housing: 'Logement', internet: 'Internet',
  health: 'Santé', leisure: 'Loisirs', investment: 'Investissement',
  contribution: 'Cotisations', savings: 'Épargne', other: 'Autres',
};

function shiftDateKey(dateKey, days) {
  const [year, month, day] = dateKey.split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1, day + days));
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}-${String(date.getUTCDate()).padStart(2, '0')}`;
}

export async function generateWeeklyReportForUser(uid, now = new Date()) {
  const today = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Africa/Douala', year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(now);
  const [year, month, day] = today.split('-').map(Number);
  const weekdayIndex = new Date(Date.UTC(year, month - 1, day)).getUTCDay();
  const daysSinceMonday = (weekdayIndex + 6) % 7;
  const currentWeekStart = shiftDateKey(today, -daysSinceMonday);
  const weekStart = shiftDateKey(currentWeekStart, -7);
  const weekEnd = shiftDateKey(currentWeekStart, -1);
  const previousWeekStart = shiftDateKey(currentWeekStart, -14);
  const previousWeekEnd = shiftDateKey(currentWeekStart, -8);
  const userRef = userRefFor(uid);
  const reportRef = userRef.collection('weekly_reports').doc(weekStart);
  const existingReport = await reportRef.get();
  if (existingReport.exists) return { generated: false, weekStart, weekEnd };

  const [incomesSnapshot, expensesSnapshot, categoriesSnapshot] = await Promise.all([
    subcol(uid, 'incomes').where('date', '>=', previousWeekStart).where('date', '<=', weekEnd).get(),
    subcol(uid, 'expenses').where('date', '>=', previousWeekStart).where('date', '<=', weekEnd).get(),
    subcol(uid, 'categories').get(),
  ]);

  const customCategoryNames = new Map(categoriesSnapshot.docs
    .filter((doc) => doc.data().type === 'expense')
    .map((doc) => [doc.id, cleanText(doc.data().name, 80)]));
  const incomes = incomesSnapshot.docs.map((doc) => ({ id: doc.id, ...doc.data() }));
  const expenses = expensesSnapshot.docs.map((doc) => ({ id: doc.id, ...doc.data() }));
  const inRange = (date, start, end) => typeof date === 'string' && date >= start && date <= end;
  const currentIncome = incomes.filter((item) => inRange(item.date, weekStart, weekEnd));
  const currentExpense = expenses.filter((item) => inRange(item.date, weekStart, weekEnd));
  const previousIncome = incomes.filter((item) => inRange(item.date, previousWeekStart, previousWeekEnd));
  const previousExpense = expenses.filter((item) => inRange(item.date, previousWeekStart, previousWeekEnd));

  const sum = (items) => items.reduce((total, item) => total + (Number(item.amount) || 0), 0);
  const totalIncome = sum(currentIncome.filter(isIncomeCountedAsSource));
  const totalExpense = sum(currentExpense.filter((item) => item.neutralFlow !== true
    && item.flowType !== 'loan_given' && item.categoryId !== 'loan_given'));
  const previousIncomeTotal = sum(previousIncome.filter(isIncomeCountedAsSource));
  const previousExpenseTotal = sum(previousExpense.filter((item) => item.neutralFlow !== true
    && item.flowType !== 'loan_given' && item.categoryId !== 'loan_given'));
  const previousCategories = {};
  previousExpense.filter((item) => item.neutralFlow !== true
    && item.flowType !== 'loan_given' && item.categoryId !== 'loan_given').forEach((item) => {
    const rawCategoryId = cleanText(item.categoryId, 80) || 'other';
    const categoryId = ['airtime', 'telecom', 'telecom_internet'].includes(rawCategoryId) ? 'internet' : rawCategoryId;
    previousCategories[categoryId] = (previousCategories[categoryId] || 0) + (Number(item.amount) || 0);
  });
  const categories = {};
  currentExpense.filter((item) => item.neutralFlow !== true
    && item.flowType !== 'loan_given' && item.categoryId !== 'loan_given').forEach((item) => {
    const rawCategoryId = cleanText(item.categoryId, 80) || 'other';
    const categoryId = ['airtime', 'telecom', 'telecom_internet'].includes(rawCategoryId) ? 'internet' : rawCategoryId;
    categories[categoryId] = (categories[categoryId] || 0) + (Number(item.amount) || 0);
  });
  const categoryBreakdown = Object.entries(categories)
    .map(([categoryId, amount]) => ({
      categoryId,
      label: customCategoryNames.get(categoryId) || WEEKLY_CATEGORY_LABELS[categoryId] || categoryId,
      amount,
    }))
    .sort((a, b) => b.amount - a.amount);
  const expenseChangePercent = previousExpenseTotal > 0
    ? Math.round(((totalExpense - previousExpenseTotal) / previousExpenseTotal) * 100)
    : null;
  const currentCategoryById = new Map(categoryBreakdown.map((item) => [item.categoryId, item]));
  const allCategoryIds = new Set([...currentCategoryById.keys(), ...Object.keys(previousCategories)]);
  const categoryChanges = [...allCategoryIds].map((categoryId) => {
    const current = currentCategoryById.get(categoryId);
    const amount = current?.amount || 0;
    const previousAmount = previousCategories[categoryId] || 0;
    const change = amount - previousAmount;
    return {
      categoryId,
      label: current?.label || customCategoryNames.get(categoryId) || WEEKLY_CATEGORY_LABELS[categoryId] || categoryId,
      amount,
      previousAmount,
      change,
      changePercent: previousAmount > 0 ? Math.round(change / previousAmount * 100) : (amount > 0 ? null : 0),
    };
  }).sort((a, b) => b.change - a.change);
  const advice = [];
  if (totalIncome === 0 && totalExpense > 0) {
    advice.push('Aucun revenu encaissé n’a été enregistré cette semaine, alors que des dépenses courantes apparaissent. Pata a isolé les catégories concernées dans ce bilan.');
  } else if (totalIncome > 0 && totalExpense > totalIncome) {
    advice.push('Les sorties enregistrées dépassent les entrées encaissées cette semaine de ' + (totalExpense - totalIncome).toLocaleString('fr-FR') + ' FCFA. Cela ne signifie pas automatiquement un déficit : ces sorties peuvent aussi provenir de fonds déjà disponibles ou de revenus antérieurs.');
  } else if (totalIncome > 0) {
    advice.push(`Après les dépenses enregistrées, il reste ${Math.max(0, totalIncome - totalExpense).toLocaleString('fr-FR')} FCFA sur les entrées encaissées cette semaine. Ce total peut inclure un emprunt en argent qui reste à rembourser.`);
  }
  if (expenseChangePercent !== null && expenseChangePercent > 10) {
    const mainIncreases = categoryChanges.filter((item) => item.change > 0).slice(0, 3);
    advice.push(mainIncreases.length
      ? `Les dépenses ont augmenté de ${expenseChangePercent}%. Cette hausse vient principalement de ${mainIncreases.map((item) => item.label + ' (+' + item.change.toLocaleString('fr-FR') + ' FCFA)').join(', ')}. Ces catégories expliquent l’essentiel de l’écart avec la semaine précédente.`
      : `Les dépenses ont augmenté de ${expenseChangePercent}%, sans hausse concentrée dans une seule catégorie. Pata a comparé les catégories et les montants sont détaillés ci-dessous.`);
  } else if (expenseChangePercent !== null && expenseChangePercent < -10) {
    const mainDecreases = categoryChanges.filter((item) => item.change < 0).sort((a, b) => a.change - b.change).slice(0, 3);
    advice.push(mainDecreases.length
      ? `Les dépenses ont diminué de ${Math.abs(expenseChangePercent)}%. Les baisses les plus importantes concernent ${mainDecreases.map((item) => item.label + ' (' + Math.abs(item.change).toLocaleString('fr-FR') + ' FCFA de moins)').join(', ')}.`
      : `Les dépenses ont diminué de ${Math.abs(expenseChangePercent)}% sur la semaine.`);
  }
  if (categoryBreakdown[0]) {
    advice.push(`La première catégorie de dépenses est ${categoryBreakdown[0].label} (${categoryBreakdown[0].amount.toLocaleString('fr-FR')} FCFA).`);
  }

  const report = {
    weekStart, weekEnd, previousWeekStart, previousWeekEnd,
    totalIncome, totalExpense, net: totalIncome - totalExpense,
    previousIncome: previousIncomeTotal, previousExpense: previousExpenseTotal,
    expenseChangePercent,
    categories: categoryBreakdown,
    categoryChanges,
    advice,
    currency: 'XAF',
    generatedAt: FieldValue.serverTimestamp(),
  };
  const generated = await adminDb.runTransaction(async (transaction) => {
    const existing = await transaction.get(reportRef);
    if (existing.exists) return false;
    transaction.create(reportRef, report);
    return true;
  });
  return { generated, weekStart, weekEnd, totalIncome, totalExpense, net: totalIncome - totalExpense, expenseChangePercent };
}

export const AI_TOOLS = [
  {
    type: 'function',
    function: {
      name: 'add_expense',
      description: 'Enregistrer une dépense demandée explicitement par l’utilisateur. Utilise l’ID exact de la source de revenu lorsqu’elle est nommée. N’invente jamais une source.',
      parameters: {
        type: 'object',
        properties: {
          amount: { type: 'integer', description: 'Montant entier en FCFA.' },
          categoryId: { type: 'string', description: 'Identifiant de catégorie standard ou catégorie personnalisée connue dans le profil.' },
          note: { type: 'string' },
          expenseType: { type: 'string', enum: ['consumption', 'project', 'savings', 'investment'], description: 'Nature obligatoire à choisir selon le contexte : consumption pour nourriture, transport, loyer et besoins quotidiens ; project pour une réalisation identifiée comme construction, achat prévu d’un téléphone ou ordinateur ; savings pour de l’argent mis de côté ; investment pour une somme affectée à une activité ou un actif. Ne classe pas l’épargne ou les projets comme consommation.' },
          projectId: { type: 'string', description: 'ID exact du projet Premium si la sortie est liée à un projet.' },
          flowType: { type: 'string', enum: ['normal', 'loan_given', 'repayment'], description: 'normal pour une dépense, loan_given pour un prêt accordé, repayment pour le remboursement d’une dette due.' },
          person: { type: 'string', description: 'Nom exact du bénéficiaire d’un prêt accordé.' },
          phone: { type: 'string' },
          dueDate: { type: 'string', description: 'Date d’échéance YYYY-MM-DD pour un prêt accordé.' },
          repaymentDebtId: { type: 'string', description: 'ID exact de la dette à rembourser, fourni dans le contexte Pata.' },
          date: { type: 'string', description: 'Date YYYY-MM-DD uniquement si elle a été indiquée; sinon omettre.' },
          incomeSourceId: { type: 'string', description: 'ID exact de la source dans les données, ou all si toutes les sources.' },
          incomeSourceName: { type: 'string', description: 'Nom exact de la source, utilisé uniquement pour retrouver/confirmer son ID.' },
          confirmBudgetOverrun: { type: 'boolean', description: 'Mettre true uniquement si l’utilisateur a explicitement accepté après avoir vu l’avertissement de dépassement.' },
        },
        required: ['amount', 'categoryId'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'update_expense',
      description: 'Modifier une dépense existante uniquement à la demande explicite de l’utilisateur. Utilise l’ID EXACT fourni dans les dépenses récentes. Vérifie à nouveau les soldes et les sources avant d’enregistrer.',
      parameters: {
        type: 'object',
        properties: {
          expenseId: { type: 'string' }, amount: { type: 'integer' },
          categoryId: { type: 'string', description: 'Identifiant de catégorie standard ou personnalisée.' },
          expenseType: { type: 'string', enum: ['consumption', 'project', 'savings', 'investment'], description: 'Conserve la nature réelle de la sortie lors de la modification : consommation quotidienne, projet, épargne ou investissement.' },
          projectId: { type: 'string', description: 'ID exact du projet Premium si la sortie est liée à un projet.' },
          note: { type: 'string' }, date: { type: 'string' },
          incomeSourceId: { type: 'string' }, incomeSourceName: { type: 'string' },
          confirmBudgetOverrun: { type: 'boolean', description: 'Mettre true uniquement après que l’utilisateur a explicitement accepté l’avertissement de dépassement.' },
        },
        required: ['expenseId'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'delete_expense',
      description: 'Supprimer une dépense existante uniquement si l’utilisateur le demande clairement. Utilise son ID EXACT depuis les données Pata.',
      parameters: {
        type: 'object',
        properties: { expenseId: { type: 'string' } },
        required: ['expenseId'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'add_income',
      description: 'Enregistrer un nouveau revenu lorsque l’utilisateur demande de l’ajouter. Ne pas l’appeler pour une simple hypothèse ou un revenu utilisé uniquement pour calculer un budget.',
      parameters: {
        type: 'object',
        properties: {
          amount: { type: 'integer' }, source: { type: 'string' },
          categoryId: { type: 'string', enum: INCOME_CATEGORIES },
          note: { type: 'string' }, date: { type: 'string' },
          projectId: { type: 'string', description: 'ID exact du projet auquel ce revenu est réservé, si demandé.' },
        },
        required: ['amount', 'source', 'categoryId'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'add_debt',
      description: 'Enregistrer une nouvelle dette contractée. Avant de créer, demande à l’utilisateur s’il a reçu de l’argent réellement utilisable ou des biens/services à crédit. Elle crée un suivi Dettes & prêts et ne devient jamais un revenu gagné. Le créancier peut être une personne physique ou une banque. Associe un projet uniquement si l’utilisateur le demande et si son ID exact est fourni.',
      parameters: {
        type: 'object',
        properties: {
          amount: { type: 'integer' }, counterpartyType: { type: 'string', enum: ['person', 'bank'] },
          person: { type: 'string' }, bankName: { type: 'string' }, phone: { type: 'string' },
          dueDate: { type: 'string', description: 'Date d’échéance YYYY-MM-DD.' },
          availableAsFunding: { type: 'boolean', description: 'true uniquement si l’utilisateur a réellement reçu de l’argent utilisable ; false pour des biens ou services pris à crédit.' },
          date: { type: 'string', description: 'Date de réception YYYY-MM-DD si précisée.' },
          projectId: { type: 'string', description: 'ID exact du projet, uniquement si demandé.' }, note: { type: 'string' },
        },
        required: ['amount', 'counterpartyType', 'dueDate', 'availableAsFunding'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'set_financial_targets',
      description: 'Définir les objectifs financiers mensuels : cible de revenus, plafond de dépenses courantes, plafond de nouvelles dettes et résolution personnelle. Ne crée que les montants explicitement décidés par l’utilisateur.',
      parameters: {
        type: 'object',
        properties: {
          month: { type: 'string' }, incomeTarget: { type: 'integer', minimum: 0 },
          expenseLimit: { type: 'integer', minimum: 0 }, debtLimit: { type: 'integer', minimum: 0 },
          resolution: { type: 'string' },
        },
        required: [],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'apply_budget_plan',
      description: 'Créer ou mettre à jour les enveloppes budgétaires. Ne crée JAMAIS un revenu fictif pour un budget. Associe le budget à une source existante uniquement si elle est précisée.',
      parameters: {
        type: 'object',
        properties: {
          month: { type: 'string', description: 'Mois YYYY-MM; sinon mois courant.' },
          incomeSourceId: { type: 'string', description: 'ID exact d’un revenu existant ou all.' },
          plan: {
            type: 'array', minItems: 1, items: {
              type: 'object', properties: {
                categoryId: { type: 'string', description: 'Identifiant de catégorie standard ou personnalisée.' },
                amount: { type: 'integer' },
              }, required: ['categoryId', 'amount'],
            },
          },
        },
        required: ['plan'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'create_goal',
      description: 'Créer un objectif d’épargne demandé explicitement.',
      parameters: {
        type: 'object',
        properties: {
          name: { type: 'string' }, targetAmount: { type: 'integer' },
          deadline: { type: 'string', description: 'Date YYYY-MM-DD si connue.' },
          categoryId: { type: 'string', enum: ['savings', 'transport', 'food', 'housing', 'health', 'other'] },
        },
        required: ['name', 'targetAmount'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'add_automation',
      description: 'Créer une dépense récurrente automatique. Si le jour de démarrage ou la source manque et change le sens de la demande, demande une précision au lieu de l’inventer.',
      parameters: {
        type: 'object',
        properties: {
          amount: { type: 'integer' }, categoryId: { type: 'string', description: 'Identifiant de catégorie standard ou personnalisée.' },
          frequency: { type: 'string', enum: FREQUENCIES }, note: { type: 'string' },
          startDate: { type: 'string', description: 'Date YYYY-MM-DD du premier déclenchement si donnée.' },
          endDate: { type: 'string', description: 'Date limite YYYY-MM-DD si donnée.' },
          incomeSourceId: { type: 'string' }, incomeSourceName: { type: 'string' },
        },
        required: ['amount', 'categoryId', 'frequency'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'pause_automation',
      description: 'Mettre en pause une automatisation existante précisément identifiée.',
      parameters: { type: 'object', properties: { automationId: { type: 'string' } }, required: ['automationId'] },
    },
  },
  {
    type: 'function',
    function: {
      name: 'resume_automation',
      description: 'Réactiver une automatisation en pause; sa prochaine exécution sera programmée selon sa fréquence.',
      parameters: { type: 'object', properties: { automationId: { type: 'string' } }, required: ['automationId'] },
    },
  },
  {
    type: 'function',
    function: {
      name: 'update_goal',
      description: 'Modifier un objectif existant lorsque l’utilisateur le demande clairement.',
      parameters: {
        type: 'object',
        properties: {
          goalId: { type: 'string' }, name: { type: 'string' },
          targetAmount: { type: 'integer' }, deadline: { type: 'string' },
        }, required: ['goalId'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'create_duration_forecast',
      description: 'Créer une prévision enregistrée de durée de vie du capital quand l’utilisateur le demande clairement. Il faut un capital et au moins une dépense quotidienne, hebdomadaire ou mensuelle. Les montants sont en FCFA.',
      parameters: {
        type: 'object',
        properties: {
          name: { type: 'string' }, capital: { type: 'integer' }, dailyExpense: { type: 'integer' },
          weeklyExpense: { type: 'integer' }, monthlyExpense: { type: 'integer' },
        },
        required: ['capital'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'get_subscription_status',
      description: 'Consulter l’état réel de l’abonnement Premium de l’utilisateur, sa date de début connue, sa date d’expiration et le nombre de jours restants. À utiliser quand il demande son statut ou sa durée.',
      parameters: { type: 'object', properties: {} },
    },
  },
  {
    type: 'function',
    function: {
      name: 'activate_premium_from_balance',
      description: 'Acheter ou renouveler Premium avec le solde Pata uniquement si l’utilisateur le demande clairement. Prix fixe de 2 500 FCFA par mois. Vérifier le solde avant de valider. Si insuffisant, expliquer précisément le manque et proposer la recharge du portefeuille.',
      parameters: {
        type: 'object',
        properties: { months: { type: 'integer', minimum: 1, maximum: 12, description: 'Nombre de mois demandé.' } },
        required: ['months'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'remember_user_context',
      description: 'Mémoriser une préférence financière, un objectif, une contrainte ou une correction explicitement déclarée pour personnaliser les prochains échanges. Ne mémorise aucune supposition. sourceQuote doit être une citation textuelle exacte provenant d’un message utilisateur.',
      parameters: {
        type: 'object',
        properties: {
          kind: { type: 'string', enum: ['preference', 'financial_goal', 'constraint', 'correction', 'context'] },
          fact: { type: 'string' }, sourceQuote: { type: 'string' },
        }, required: ['kind', 'fact', 'sourceQuote'],
      },
    },
  },
];

async function addDebt(uid, args, idempotencyKey = null, premiumOnly = false) {
  const amount = asPositiveMoney(args.amount, 'Dette');
  const counterpartyType = args.counterpartyType === 'bank' ? 'bank' : 'person';
  const creditorName = cleanText(counterpartyType === 'bank' ? (args.bankName || args.person) : args.person, 100);
  if (!creditorName) throw new Error(counterpartyType === 'bank' ? 'Indique le nom de la banque créancière.' : 'Indique le nom de la personne qui t’a prêté cet argent.');
  const dueDate = String(args.dueDate || '').trim();
  if (typeof args.availableAsFunding !== 'boolean') throw new Error('Avant d’enregistrer cette dette, précise si tu as reçu de l’argent ou des biens/services à crédit.');
  const availableAsFunding = args.availableAsFunding;
  if (dueDate && !/^\d{4}-\d{2}-\d{2}$/.test(dueDate)) throw new Error('La date d’échéance de cette dette est invalide.');

  const date = /^\d{4}-\d{2}-\d{2}$/.test(String(args.date || '')) ? String(args.date) : todayDouala();
  const projectId = cleanText(args.projectId, 150);
  if (projectId.includes('/')) throw new Error('Identifiant de projet invalide.');
  const userRef = userRefFor(uid);
  const incomeRef = subcol(uid, 'incomes').doc();
  const debtRef = subcol(uid, 'debts').doc();
  const actionRef = idempotencyKey ? subcol(uid, 'ai_actions').doc(String(idempotencyKey).replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 140)) : null;
  return adminDb.runTransaction(async (transaction) => {
    const reads = [
      transaction.get(userRef),
      transaction.get(subcol(uid, 'debts').where('status', 'in', ['active', 'partial', 'late'])),
    ];
    if (actionRef) reads.push(transaction.get(actionRef));
    const snaps = await Promise.all(reads);
    const userSnap = snaps[0];
    const activeDebtsSnap = snaps[1];
    const actionSnap = actionRef ? snaps[2] : null;
    if (actionSnap?.exists) return actionSnap.data().result;
    if (!userSnap.exists) throw new Error('Profil utilisateur introuvable.');
    const userData = userSnap.data() || {};
    const premium = isPremium(userData);
    if (premiumOnly && !premium) throw new Error('Pata Quick Capture est réservé à Pata Premium. Ton abonnement doit être actif pour continuer.');
    const activeDebtCount = Number.isSafeInteger(Number(userData.activeDebtCount)) && userData.activeDebtCount !== null
      ? Number(userData.activeDebtCount) : activeDebtsSnap.size;
    if (!premium && activeDebtCount >= 2) throw new Error('Le compte gratuit est limité à 2 dettes ou prêts actifs. Passe à Premium pour en suivre davantage.');
    let projectName = '';
    if (projectId) {
      if (!premium) throw new Error('L’association d’un emprunt à un projet est réservée à Pata Premium.');
      const projectSnap = await transaction.get(subcol(uid, 'projects').doc(projectId));
      if (!projectSnap.exists || projectSnap.data()?.status === 'archived') throw new Error('Le projet choisi est introuvable ou archivé.');
      projectName = cleanText(projectSnap.data()?.name, 100);
    }
    const note = cleanText(args.note, 250);
    const bankFields = counterpartyType === 'bank' ? { bankName: creditorName } : {};
    const incomeStats = availableAsFunding ? normalizeMonthlyStatsForMonth(userData.monthlyStats || {}, monthKey()) : null;
    const incomeQuotaStats = availableAsFunding ? incrementFreeQuota(userData, 'incomes') : null;
    const nextIncomeStats = availableAsFunding
      ? (incomeQuotaStats || {
        ...incomeStats,
        incomes: (Number(incomeStats?.incomes) || 0) + 1,
        lastResetMonth: monthKey(),
      })
      : null;
    const result = {
      success: true,
      message: availableAsFunding
        ? `Emprunt de ${amount.toLocaleString('fr-FR')} FCFA reçu en argent auprès de « ${creditorName} ». Compté dans tes sources de revenus encaissés et toujours suivi comme dette à rembourser.`
        : `Dette de ${amount.toLocaleString('fr-FR')} FCFA auprès de « ${creditorName} » enregistrée. Les biens ou services pris à crédit restent suivis comme dette, sans augmenter tes revenus ni ta trésorerie.`,
      amount, person: creditorName, counterpartyType, debtId: debtRef.id, incomeId: incomeRef.id, dueDate: dueDate || null, date,
      pendingDetails: !dueDate,
      ...(projectId ? { projectId, projectName } : {}),
    };
    transaction.create(incomeRef, {
      amount, source: creditorName, categoryId: 'debt_borrowed', month: date.slice(0, 7), date, note,
      flowType: 'debt_borrowed', neutralFlow: !availableAsFunding, availableAsFunding, person: creditorName, counterpartyType, ...bankFields,
      phone: cleanText(args.phone, 30) || null, dueDate: dueDate || null, pendingDetails: !dueDate, debtId: debtRef.id,
      ...(projectId ? { projectId, projectName } : {}), createdAt: FieldValue.serverTimestamp(),
    });
    transaction.create(debtRef, {
      type: 'i_owe', person: creditorName, counterpartyType, ...bankFields,
      phone: cleanText(args.phone, 30) || null, amount, remaining: amount, availableAsFunding,
      createdAt: FieldValue.serverTimestamp(), dueDate: dueDate || null,
      pendingDetails: !dueDate, ...(dueDate ? {} : { lastDetailsReminderAt: FieldValue.serverTimestamp() }),
      status: dueDate && dueDate < todayDouala() ? 'late' : 'active',
      note, transactionId: incomeRef.id,
      ...(projectId ? { projectId, projectName } : {}),
    });
    transaction.update(userRef, {
      activeDebtCount: activeDebtCount + 1,
      ...(availableAsFunding ? {
        monthlyStats: nextIncomeStats,
        lifetimeIncomeAmount: FieldValue.increment(amount),
        lifetimeIncomeCount: FieldValue.increment(1),
      } : {}),
    });
    if (actionRef) transaction.create(actionRef, { result, createdAt: FieldValue.serverTimestamp() });
    return result;
  });
}

async function setFinancialTargets(uid, args) {
  const month = /^\d{4}-\d{2}$/.test(String(args.month || '')) ? String(args.month) : monthKey();
  const update = { month, status: 'active', updatedAt: FieldValue.serverTimestamp(), source: 'assistant' };
  let provided = 0;
  for (const field of ['incomeTarget', 'expenseLimit', 'debtLimit']) {
    if (args[field] === undefined || args[field] === null || args[field] === '') continue;
    const amount = Number(args[field]);
    if (!Number.isSafeInteger(amount) || amount < 0 || amount > 1000000000) throw new Error('Les objectifs doivent être des montants entiers positifs ou nuls en FCFA.');
    update[field] = amount;
    provided += 1;
  }
  if (args.resolution !== undefined) {
    update.resolution = cleanText(args.resolution, 300);
    if (update.resolution) provided += 1;
  }
  if (!provided) throw new Error('Indique au moins un objectif mensuel ou une résolution à enregistrer.');
  const userRef = userRefFor(uid);
  const targetRef = subcol(uid, 'financialTargets').doc(month);
  await adminDb.runTransaction(async (transaction) => {
    const userSnap = await transaction.get(userRef);
    if (!userSnap.exists) throw new Error('Profil utilisateur introuvable.');
    transaction.set(targetRef, update, { merge: true });
  });
  return {
    success: true, message: `Tes objectifs financiers de ${month} ont été enregistrés.`, month,
    ...(update.incomeTarget !== undefined ? { incomeTarget: update.incomeTarget } : {}),
    ...(update.expenseLimit !== undefined ? { expenseLimit: update.expenseLimit } : {}),
    ...(update.debtLimit !== undefined ? { debtLimit: update.debtLimit } : {}),
    ...(update.resolution ? { resolution: update.resolution } : {}),
  };
}

async function addIncome(uid, args) {
  const amount = asPositiveMoney(args.amount, 'Revenu');
  const source = cleanText(args.source, 100);
  if (!source) throw new Error('Le nom de la source du revenu est obligatoire.');
  const categoryId = INCOME_CATEGORIES.includes(args.categoryId) ? args.categoryId : 'other_income';
  const date = /^\d{4}-\d{2}-\d{2}$/.test(String(args.date || '')) ? args.date : todayDouala();
  const userRef = userRefFor(uid);
  const ref = subcol(uid, 'incomes').doc();
  const projectId = cleanText(args.projectId, 150);
  await adminDb.runTransaction(async (transaction) => {
    const userSnap = await transaction.get(userRef);
    if (!userSnap.exists) throw new Error('Profil utilisateur introuvable.');
    let projectName = '';
    if (projectId) {
      if (!isPremium(userSnap.data())) throw new Error('L’association d’un revenu à un projet est réservée à Pata Premium.');
      const projectSnap = await transaction.get(subcol(uid, 'projects').doc(projectId));
      if (!projectSnap.exists || projectSnap.data()?.status === 'archived') throw new Error('Le projet choisi est introuvable ou archivé.');
      projectName = cleanText(projectSnap.data()?.name, 100);
    }
    const stats = incrementFreeQuota(userSnap.data(), 'incomes', 1);
    transaction.create(ref, {
      amount, source, categoryId, note: cleanText(args.note, 250), date,
      ...(projectId ? { projectId, projectName } : {}),
      month: date.slice(0, 7), createdAt: FieldValue.serverTimestamp(),
    });
    transaction.set(userRef, { lifetimeIncomeAmount: FieldValue.increment(amount), lifetimeIncomeCount: FieldValue.increment(1), ...(stats ? { monthlyStats: stats } : {}) }, { merge: true });
  });
  return { message: `Revenu « ${source} » enregistré.`, amount, source, incomeId: ref.id, date, ...(projectId ? { projectId } : {}) };
}

async function applyBudgetPlan(uid, args) {
  if (!Array.isArray(args.plan) || !args.plan.length || args.plan.length > 20) {
    throw new Error('Le plan doit contenir entre 1 et 20 catégories.');
  }
  const month = /^\d{4}-\d{2}$/.test(String(args.month || '')) ? args.month : monthKey();
  const sourceId = cleanText(args.incomeSourceId || 'all', 150) || 'all';
  const incomeCollection = subcol(uid, 'incomes');
  const normalizedPlan = await Promise.all(args.plan.map(async (item) => ({
    categoryId: await assertExpenseCategory(uid, item.categoryId || 'other'),
    amount: asPositiveMoney(item.amount, 'Budget'),
  })));
  if (new Set(normalizedPlan.map((item) => item.categoryId)).size !== normalizedPlan.length) {
    throw new Error('Le plan contient plusieurs fois la même catégorie. Regroupe les montants avant de réessayer.');
  }

  const budgets = subcol(uid, 'budgets');
  const userRef = userRefFor(uid);
  const result = await adminDb.runTransaction(async (transaction) => {
    const userSnapshot = await transaction.get(userRef);
    if (!userSnapshot.exists) throw new Error('Profil utilisateur introuvable.');
    if (sourceId !== 'all') {
      const incomeSnapshot = await transaction.get(incomeCollection.doc(sourceId));
      if (!incomeSnapshot.exists) throw new Error('La source choisie pour ce budget est introuvable. Aucun budget n’a été modifié.');
    }
    const writes = [];
    for (const item of normalizedPlan) {
      const query = budgets
        .where('month', '==', month)
        .where('categoryId', '==', item.categoryId)
        .where('incomeSourceId', '==', sourceId);
      const existing = await transaction.get(query);
      if (!existing.empty) {
        writes.push({ ref: existing.docs[0].ref, data: { amount: item.amount, updatedAt: FieldValue.serverTimestamp() }, create: false });
      } else {
        writes.push({ ref: budgets.doc(), data: {
          ...item, month, incomeSourceId: sourceId,
          createdAt: FieldValue.serverTimestamp(),
        }, create: true });
      }
    }
    const newCount = writes.filter((write) => write.create).length;
    const nextStats = newCount ? incrementFreeQuota(userSnapshot.data(), 'budgets', newCount) : null;
    writes.forEach((write) => {
      if (write.create) transaction.create(write.ref, write.data);
      else transaction.update(write.ref, write.data);
    });
    if (nextStats) transaction.update(userRef, { monthlyStats: nextStats });
    return writes.length;
  });
  return { message: `${result} enveloppe(s) budgétaire(s) enregistrée(s) pour ${month}.`, count: result, month, incomeSourceId: sourceId };
}

async function addGoal(uid, args) {
  const name = cleanText(args.name, 100);
  if (!name) throw new Error('Le nom de l’objectif est obligatoire.');
  const targetAmount = asPositiveMoney(args.targetAmount, 'Objectif');
  const startDate = args.startDate || todayDouala();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(startDate))) throw new Error('Date de début invalide. Utilise AAAA-MM-JJ.');
  if (args.deadline && !/^\d{4}-\d{2}-\d{2}$/.test(String(args.deadline))) throw new Error('Date d’échéance invalide. Utilise AAAA-MM-JJ.');
  const deadline = args.deadline || null;
  if (deadline && deadline <= startDate) throw new Error('La date d’échéance doit être après le début.');
  const categoryId = ['savings', 'transport', 'food', 'housing', 'health', 'other'].includes(args.categoryId) ? args.categoryId : 'savings';
  const userRef = userRefFor(uid);
  const goalsRef = subcol(uid, 'goals');
  const reservationsRef = subcol(uid, 'goal_quota_reservations');
  const ref = goalsRef.doc();
  await adminDb.runTransaction(async (transaction) => {
    const [userSnap, goalsSnap, reservationsSnap] = await Promise.all([transaction.get(userRef), transaction.get(goalsRef), transaction.get(reservationsRef)]);
    if (!userSnap.exists) throw new Error('Profil utilisateur introuvable.');
    const userData = userSnap.data();
    const premium = isPremium(userData);
    const stats = incrementFreeQuota(userData, 'goals', 1);
    let effectiveDeadline = deadline;
    if (!premium && !effectiveDeadline) {
      const defaultEnd = new Date(`${startDate}T12:00:00`);
      const day = defaultEnd.getDate();
      defaultEnd.setDate(1);
      defaultEnd.setMonth(defaultEnd.getMonth() + 2);
      defaultEnd.setDate(Math.min(day, new Date(defaultEnd.getFullYear(), defaultEnd.getMonth() + 1, 0).getDate()));
      effectiveDeadline = `${defaultEnd.getFullYear()}-${String(defaultEnd.getMonth() + 1).padStart(2, '0')}-${String(defaultEnd.getDate()).padStart(2, '0')}`;
    }
    if (!premium && effectiveDeadline) {
      const start = new Date(`${startDate}T12:00:00`);
      const maxDeadline = new Date(start);
      const day = maxDeadline.getDate();
      maxDeadline.setDate(1);
      maxDeadline.setMonth(maxDeadline.getMonth() + 2);
      maxDeadline.setDate(Math.min(day, new Date(maxDeadline.getFullYear(), maxDeadline.getMonth() + 1, 0).getDate()));
      if (new Date(`${effectiveDeadline}T12:00:00`) > maxDeadline) throw new Error('Avec le compte gratuit, un objectif peut durer jusqu’à deux mois. Passe à Premium pour une durée plus longue.');
      const monthKeys = (first, last) => {
        const cursor = new Date(`${first.slice(0, 7)}-01T12:00:00`);
        const end = new Date(`${last.slice(0, 7)}-01T12:00:00`);
        const keys = [];
        while (cursor <= end && keys.length < 36) { keys.push(`${cursor.getFullYear()}-${String(cursor.getMonth() + 1).padStart(2, '0')}`); cursor.setMonth(cursor.getMonth() + 1); }
        return keys;
      };
      const occupied = new Set(monthKeys(startDate, effectiveDeadline));
      const reserved = reservationsSnap.docs.some((document) => occupied.has(document.id));
      const legacyOverlap = goalsSnap.docs.some((doc) => {
        const item = doc.data();
        if (item.type !== 'goal' || item.closed || item.withdrawnAt || !/^\d{4}-\d{2}-\d{2}$/.test(String(item.startDate || '')) || !/^\d{4}-\d{2}-\d{2}$/.test(String(item.deadline || ''))) return false;
        return monthKeys(item.startDate, item.deadline).some((month) => occupied.has(month));
      });
      if (reserved || legacyOverlap) throw new Error('Un autre objectif couvre déjà une partie de cette période. Termine-le ou passe à Premium pour planifier plusieurs objectifs.');
      for (const month of occupied) transaction.create(reservationsRef.doc(month), { goalId: ref.id, month, createdAt: FieldValue.serverTimestamp() });
    }
    transaction.create(ref, {
      name, type: 'goal', categoryId, targetAmount,
      startDate, deadline: effectiveDeadline, frequencyDays: 7, penaltyAmount: 700,
      debtBalance: 0, pinned: false, createdAt: FieldValue.serverTimestamp(),
    });
    if (stats) transaction.update(userRef, { monthlyStats: stats });
  });
  return { message: `Objectif « ${name} » créé.`, goalId: ref.id, targetAmount, deadline };
}

async function addAutomation(uid, args) {
  const amount = asPositiveMoney(args.amount, 'Automatisation');
  if (!FREQUENCIES.includes(args.frequency)) throw new Error('Fréquence invalide.');
  const categoryId = await assertExpenseCategory(uid, args.categoryId || 'other');
  const incomesSnapshot = await subcol(uid, 'incomes').get();
  const selectedSource = resolveSource(incomesSnapshot.docs.map((doc) => ({ id: doc.id, ...doc.data() })), args.incomeSourceId, args.incomeSourceName);
  if (args.startDate && !/^\d{4}-\d{2}-\d{2}$/.test(args.startDate)) throw new Error('Date de démarrage invalide. Utilise AAAA-MM-JJ.');
  if (args.endDate && !/^\d{4}-\d{2}-\d{2}$/.test(args.endDate)) throw new Error('Date de fin invalide. Utilise AAAA-MM-JJ.');
  let firstRun;
  if (args.startDate && /^\d{4}-\d{2}-\d{2}$/.test(args.startDate)) {
    firstRun = new Date(`${args.startDate}T00:00:00.000Z`);
  } else {
    // Aligne la première échéance sur le contrôle quotidien Vercel à 00:00 UTC.
    const now = new Date();
    const todayStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
    firstRun = addFrequency(todayStart, args.frequency, todayStart.getUTCDate());
  }
  const endDate = args.endDate && /^\d{4}-\d{2}-\d{2}$/.test(args.endDate)
    ? new Date(`${args.endDate}T23:59:59.999Z`) : null;
  if (endDate && endDate < firstRun) throw new Error('La date de fin doit être postérieure au premier déclenchement.');
  const ref = subcol(uid, 'automations').doc();
  await ref.set({
    amount, categoryId, note: cleanText(args.note, 250), frequency: args.frequency,
    nextRun: firstRun.toISOString(), endDate: endDate?.toISOString() || null,
    anchorDay: args.startDate ? new Date(`${args.startDate}T00:00:00.000Z`).getUTCDate() : new Date().getUTCDate(),
    incomeSourceId: selectedSource.id, incomeSourceName: selectedSource.name,
    active: true, runCount: 0, createdAt: FieldValue.serverTimestamp(),
  });
  return {
    message: `Automatisation créée : ${amount.toLocaleString('fr-FR')} FCFA, ${args.frequency}.`,
    automationId: ref.id, nextRun: firstRun.toISOString(), incomeSourceName: selectedSource.name,
  };
}

async function updateGoal(uid, args) {
  const ref = subcol(uid, 'goals').doc(cleanText(args.goalId, 150));
  const snap = await ref.get();
  if (!snap.exists) throw new Error('Objectif introuvable.');
  const patch = { updatedAt: FieldValue.serverTimestamp() };
  if (args.name !== undefined) {
    const name = cleanText(args.name, 100);
    if (!name) throw new Error('Le nom de l’objectif ne peut pas être vide.');
    patch.name = name;
  }
  if (args.targetAmount !== undefined) patch.targetAmount = asPositiveMoney(args.targetAmount, 'Objectif');
  if (args.deadline !== undefined) {
    if (args.deadline && !/^\d{4}-\d{2}-\d{2}$/.test(args.deadline)) throw new Error('Date d’échéance invalide.');
    patch.deadline = args.deadline || null;
  }
  if (Object.keys(patch).length === 1) throw new Error('Aucune modification n’a été fournie.');
  await ref.update(patch);
  return { message: `Objectif « ${patch.name || snap.data().name} » mis à jour.`, goalId: ref.id };
}

async function setAutomationActive(uid, args, active) {
  const ref = subcol(uid, 'automations').doc(cleanText(args.automationId, 150));
  const snap = await ref.get();
  if (!snap.exists) throw new Error('Automatisation introuvable.');
  const data = snap.data();
  const patch = { active, updatedAt: FieldValue.serverTimestamp() };
  if (active) {
    const now = new Date();
    const todayStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
    const frequency = FREQUENCIES.includes(data.frequency) ? data.frequency : 'weekly';
    const next = addFrequency(todayStart, frequency, Number(data.anchorDay) || todayStart.getUTCDate());
    patch.nextRun = next.toISOString();
    if (frequency === 'monthly') patch.anchorDay = Number(data.anchorDay) || todayStart.getUTCDate();
  }
  await ref.update(patch);
  return { message: active ? 'Automatisation réactivée.' : 'Automatisation mise en pause.', automationId: ref.id, nextRun: patch.nextRun || data.nextRun };
}

async function rememberUserContext(uid, args, userMessages) {
  const fact = cleanText(args.fact, 300);
  const quote = cleanText(args.sourceQuote, 500);
  const kind = ['preference', 'financial_goal', 'constraint', 'correction', 'context'].includes(args.kind) ? args.kind : 'context';
  const quoteFound = userMessages.some((message) => String(message || '').includes(quote));
  if (!fact || quote.length < 5 || !quoteFound) {
    throw new Error('Je ne mémorise pas cette information : je n’ai pas retrouvé sa formulation exacte dans tes messages.');
  }
  const ref = subcol(uid, 'ai_memory').doc('profile');
  const snapshot = await ref.get();
  const currentFacts = Array.isArray(snapshot.data()?.facts) ? snapshot.data().facts : [];
  const normalized = normalizeName(fact);
  const updatedFacts = currentFacts.filter((item) => !(item.kind === kind && normalizeName(item.fact) === normalized));
  updatedFacts.push({ kind, fact, sourceQuote: quote, updatedAt: new Date().toISOString() });
  await ref.set({ facts: updatedFacts.slice(-25), updatedAt: FieldValue.serverTimestamp() }, { merge: true });
  return { message: 'Préférence ou information personnelle enregistrée pour les prochains échanges.', kind };
}

async function createDurationForecast(uid, args) {
  const capital = asPositiveMoney(args.capital, 'Capital à prévoir');
  const dailyExpense = Math.max(0, Math.round(Number(args.dailyExpense) || 0));
  const weeklyExpense = Math.max(0, Math.round(Number(args.weeklyExpense) || 0));
  const monthlyExpense = Math.max(0, Math.round(Number(args.monthlyExpense) || 0));
  const averageDaily = dailyExpense + weeklyExpense / 7 + monthlyExpense / 30.4375;
  if (averageDaily <= 0) throw new Error('Indique au moins une dépense quotidienne, hebdomadaire ou mensuelle.');
  const days = Math.floor(capital / averageDaily);
  const userRef = userRefFor(uid);
  const now = new Date();
  const name = cleanText(args.name, 100) || 'Prévision sans titre';
  const result = {
    id: `forecast_${now.getTime()}`, name, capital, dailyExpense, weeklyExpense, monthlyExpense,
    averageDaily: Math.round(averageDaily), estimatedDays: days,
    estimatedEndDate: new Date(now.getTime() + days * 86400000).toISOString().slice(0, 10),
    createdAt: now.toISOString(),
  };
  await adminDb.runTransaction(async (transaction) => {
    const userSnap = await transaction.get(userRef);
    if (!userSnap.exists) throw new Error('Profil utilisateur introuvable.');
    const data = userSnap.data();
    const stats = incrementFreeQuota(data, 'durationForecasts', 1);
    const forecasts = Array.isArray(data.durationForecasts) ? data.durationForecasts : [];
    transaction.update(userRef, { durationForecasts: [...forecasts, result].slice(-50), ...(stats ? { monthlyStats: stats } : {}) });
  });
  return { ...result, message: `Prévision « ${name} » enregistrée. Avec ${capital.toLocaleString('fr-FR')} FCFA et ce rythme de dépenses, ton argent devrait durer environ ${days} jour(s).` };
}

async function getSubscriptionStatus(uid) {
  const userSnap = await userRefFor(uid).get();
  if (!userSnap.exists) throw new Error('Profil utilisateur introuvable.');
  const data = userSnap.data();
  const expiry = toDate(data.premiumUntil);
  const active = Boolean(expiry && expiry > new Date());
  const lastPayment = toDate(data.lastPaymentDate);
  const daysLeft = active ? Math.max(0, Math.ceil((expiry.getTime() - Date.now()) / 86400000)) : 0;
  return {
    active,
    daysLeft,
    expiresAt: expiry?.toISOString() || null,
    startedAt: lastPayment?.toISOString() || null,
    balance: Number(data.balance) || 0,
    message: active
      ? `Ton abonnement Premium est actif. Il te reste ${daysLeft} jour(s), jusqu’au ${expiry.toLocaleDateString('fr-FR')}.`
      : 'Ton abonnement Premium n’est pas actif actuellement.',
  };
}

async function activatePremiumFromBalance(uid, args, idempotencyKey = null) {
  const months = Math.floor(Number(args.months));
  if (!Number.isInteger(months) || months < 1 || months > 12) throw new Error('Choisis une durée comprise entre 1 et 12 mois.');
  const amount = 2500 * months;
  const userRef = userRefFor(uid);
  const paymentRef = adminDb.collection('subscriptionPayments').doc();
  const actionRef = idempotencyKey ? subcol(uid, 'ai_actions').doc(String(idempotencyKey).replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 140)) : null;

  return adminDb.runTransaction(async (transaction) => {
    const reads = [transaction.get(userRef)];
    if (actionRef) reads.push(transaction.get(actionRef));
    const [userSnap, actionSnap] = await Promise.all(reads);
    if (actionRef && actionSnap?.exists) return actionSnap.data().result;
    if (!userSnap.exists) throw new Error('Profil utilisateur introuvable.');
    const userData = userSnap.data();
    const balance = Number(userData.balance) || 0;
    if (balance < amount) {
      const missing = amount - balance;
      throw new Error(`Ton solde Pata est de ${balance.toLocaleString('fr-FR')} FCFA. Il manque ${missing.toLocaleString('fr-FR')} FCFA pour payer ${months} mois de Premium. Tu peux recharger ton portefeuille depuis la page « Portefeuille ».`);
    }
    const now = new Date();
    const currentExpiry = toDate(userData.premiumUntil);
    const baseDate = currentExpiry && currentExpiry > now ? currentExpiry : now;
    const expiresAt = new Date(baseDate.getTime() + months * 30 * 86400000);
    const result = {
      success: true, months, amount, balanceAfter: balance - amount,
      expiresAt: expiresAt.toISOString(),
      message: `C’est confirmé : Premium est activé pour ${months} mois. Ton accès est valable jusqu’au ${expiresAt.toLocaleDateString('fr-FR')}.`,
    };
    transaction.update(userRef, {
      balance: balance - amount,
      premiumUntil: expiresAt.toISOString(),
      lastPaymentDate: now.toISOString(),
      lastPaymentAmount: amount,
      lastPaymentMethod: 'balance',
      premiumLastStartDate: now.toISOString(),
    });
    transaction.create(paymentRef, {
      transId: paymentRef.id, userId: uid, amount, months,
      status: 'CONFIRMED', method: 'balance',
      createdAt: FieldValue.serverTimestamp(), confirmedAt: FieldValue.serverTimestamp(),
    });
    if (actionRef) transaction.create(actionRef, { result, createdAt: FieldValue.serverTimestamp() });
    return result;
  });
}

export async function executeAITool(uid, toolName, rawArgs, userMessages = [], options = {}) {
  let args = rawArgs;
  if (typeof args === 'string') {
    try { args = JSON.parse(args); } catch { throw new Error('Arguments de l’action invalides.'); }
  }
  if (!args || typeof args !== 'object' || Array.isArray(args)) throw new Error('Arguments de l’action invalides.');

  switch (toolName) {
    case 'add_expense': {
      const result = await createExpenseForUser(uid, args, { idempotencyKey: options.idempotencyKey || null });
      if (result.confirmationRequired) return result;
      const allocationText = (result.allocations || []).map((item) => `${item.amount.toLocaleString('fr-FR')} FCFA depuis « ${item.incomeSourceName} »`).join(' + ');
      return { ...result, message: `Dépense enregistrée : ${result.amount.toLocaleString('fr-FR')} FCFA. Répartition : ${allocationText}.` };
    }
    case 'update_expense': return updateExpenseForUser(uid, args.expenseId, args);
    case 'delete_expense': return deleteExpenseForUser(uid, args.expenseId);
    case 'add_income': return addIncome(uid, args);
    case 'add_debt': return addDebt(uid, args, options.idempotencyKey || null, options.premiumOnly === true);
    case 'set_financial_targets': return setFinancialTargets(uid, args);
    case 'apply_budget_plan': return applyBudgetPlan(uid, args);
    case 'create_goal': return addGoal(uid, args);
    case 'add_automation': return addAutomation(uid, args);
    case 'pause_automation': return setAutomationActive(uid, args, false);
    case 'resume_automation': return setAutomationActive(uid, args, true);
    case 'update_goal': return updateGoal(uid, args);
    case 'create_duration_forecast': return createDurationForecast(uid, args);
    case 'get_subscription_status': return getSubscriptionStatus(uid);
    case 'activate_premium_from_balance': return activatePremiumFromBalance(uid, args, options.idempotencyKey || null);
    case 'remember_user_context': return rememberUserContext(uid, args, userMessages);
    default: throw new Error(`Action non prise en charge : ${toolName}`);
  }
}
