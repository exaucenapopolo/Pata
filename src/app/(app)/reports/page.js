/* eslint-disable react/no-unescaped-entities */
'use client';

import { useEffect, useMemo, useState } from 'react';
import { Download, FileSpreadsheet, FileText, BarChart3, Wallet, Target, PiggyBank, MessageCircle, CalendarRange, TrendingUp, TrendingDown } from 'lucide-react';
import { BarChart, Bar, XAxis, YAxis, Tooltip, ResponsiveContainer, PieChart, Pie, Cell, LineChart, Line, CartesianGrid } from 'recharts';
import { Button } from '@/components/ui/Button';
import { MonthPicker } from '@/components/ui/MonthPicker';
import { DateRangePicker } from '@/components/layout/NativeDatePicker';
import { Card, CardTitle } from '@/components/ui/Card';
import { EmptyState } from '@/components/ui/EmptyState';
import { useExpenses } from '@/hooks/useExpenses';
import { useIncomes } from '@/hooks/useIncomes';
import { useAllBudgets } from '@/hooks/useAllBudgets';
import { useGoals } from '@/hooks/useGoals';
import { useProfile } from '@/hooks/useProfile';
import { useAuth } from '@/hooks/useAuth';
import { useLanguage } from '@/context/LanguageContext';
import { useDeposits } from '@/hooks/useDeposits';
import { useCustomCategories } from '@/hooks/useCustomCategories';
import { useWeeklyReport } from '@/hooks/useWeeklyReport';
import { convertCurrencyAmount, formatCurrency, formatDate, getPreferredCurrencyCode, getPreferredLocale, resolveCategory, normalizeExpenseCategoryId } from '@/lib/utils';
import { buildCategorySpendingAnalysis } from '@/lib/finance/categorySpendingAnalysis.mjs';
import { buildPreviousReportRange, getMondayWeekStart, isReportMonthFullyCovered } from '@/lib/finance/reportPeriods.mjs';
import { isIncomeCountedAsSource } from '@/lib/finance/incomeBalances.mjs';
import { usePersistentPageState } from '@/hooks/usePersistentPageState';
import { useAppDialog } from '@/hooks/useAppDialog';

const iso = (date) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
const monthFirst = (date) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-01`;
const monthLast = (date) => iso(new Date(date.getFullYear(), date.getMonth() + 1, 0));
const currentYear = () => String(new Date().getFullYear());
const EXPENSE_TYPE_LABELS = {
  consumption: 'Dépense courante',
  project: 'Sortie de projet',
  savings: 'Épargne',
  investment: 'Investissement',
};
const getExpenseType = (item) => Object.prototype.hasOwnProperty.call(EXPENSE_TYPE_LABELS, item.expenseType)
  ? item.expenseType : 'consumption';
const escapeHtml = (value) => String(value ?? '').replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));

export default function ReportsPage() {
  const { language } = useLanguage();
  const isEnglish = language === 'en';
  const { appAlert, dialog } = useAppDialog();

  const { incomes } = useIncomes();
  const { budgets } = useAllBudgets();
  const { goals } = useGoals();
  const { deposits: walletDeposits } = useDeposits();
  const { profile } = useProfile();
  const { user } = useAuth();
  const { customCategories } = useCustomCategories('expense');

  const [periodType, setPeriodType] = usePersistentPageState('reports', 'periodType', 'month', user?.uid);
  const [month, setMonth] = usePersistentPageState('reports', 'month', iso(new Date()).slice(0, 7), user?.uid);
  const [year, setYear] = usePersistentPageState('reports', 'year', currentYear(), user?.uid);
  const [customStart, setCustomStart] = usePersistentPageState('reports', 'customStart', monthFirst(new Date()), user?.uid);
  const [customEnd, setCustomEnd] = usePersistentPageState('reports', 'customEnd', iso(new Date()), user?.uid);
  const [selectedDay, setSelectedDay] = usePersistentPageState('reports', 'selectedDay', iso(new Date()), user?.uid);
  const [selectedWeekDate, setSelectedWeekDate] = usePersistentPageState('reports', 'selectedWeekDate', iso(new Date()), user?.uid);
  const [comparePeriods, setComparePeriods] = usePersistentPageState('reports', 'comparePeriods', false, user?.uid);
  const [selectedAnalysisCategoryId, setSelectedAnalysisCategoryId] = usePersistentPageState('reports', 'selectedAnalysisCategoryId', '', user?.uid);
  const [smsSummary, setSmsSummary] = useState(null);
  const [smsSummaryLoading, setSmsSummaryLoading] = useState(false);
  const [goalDepositTotals, setGoalDepositTotals] = useState({});
  const [weekendReport, setWeekendReport] = useState(null);
  const [weekendReportLoading, setWeekendReportLoading] = useState(true);
  const selectedWeekStart = getMondayWeekStart(selectedWeekDate);
  const { report: weeklyReport } = useWeeklyReport(periodType === 'week' ? selectedWeekStart : null);

  const weeklyReportAdvice = (weeklyReport?.advice || []).map((item) => {
    if (String(item).includes('Vérifie les catégories qui ont le plus progressé')) {
      return 'Pata a comparé les dépenses par catégorie et présente les principales évolutions juste en dessous.';
    }
    if (String(item).includes('vérifie que tous tes revenus ont bien été saisis')) {
      return 'Aucun revenu ordinaire n’a été enregistré cette semaine, alors que des dépenses courantes apparaissent. Pata a isolé les mouvements concernés dans ce bilan.';
    }
    return item;
  });

  useEffect(() => {
    let active = true;
    if (!user) {
      setWeekendReport(null);
      setWeekendReportLoading(false);
      return () => { active = false; };
    }
    setWeekendReportLoading(true);
    const loadWeekendReport = async () => {
      try {
        const token = await user.getIdToken();
        const response = await fetch('/api/reports/weekend', {
          method: 'GET',
          credentials: 'same-origin',
          headers: { Authorization: 'Bearer ' + token },
        });
        const result = await response.json().catch(() => ({}));
        if (!response.ok || !result.success) throw new Error(result.error || 'Impossible de charger le bilan du week-end.');
        if (active) setWeekendReport(result);
      } catch (error) {
        console.warn('[PATA WEEKEND REPORT]', error?.message || error);
        if (active) setWeekendReport(null);
      } finally {
        if (active) setWeekendReportLoading(false);
      }
    };
    void loadWeekendReport();
    return () => { active = false; };
  }, [user]);

  const range = useMemo(() => {
    const now = new Date();
    if (periodType === 'day') return { start: selectedDay, end: selectedDay, label: `Journée du ${formatDate(selectedDay)}` };
    if (periodType === 'week') {
      const [weekYear, weekMonth, weekDay] = selectedWeekDate.split('-').map(Number);
      const day = new Date(weekYear, weekMonth - 1, weekDay);
      const offset = (day.getDay() + 6) % 7;
      day.setDate(day.getDate() - offset);
      const end = new Date(day); end.setDate(end.getDate() + 6);
      return { start: iso(day), end: iso(end), label: `Semaine du ${formatDate(iso(day))} au ${formatDate(iso(end))}` };
    }
    if (periodType === 'year') return { start: `${year}-01-01`, end: `${year}-12-31`, label: `Année ${year}` };
    if (periodType === 'custom') return { start: customStart, end: customEnd, label: `Du ${formatDate(customStart)} au ${formatDate(customEnd)}` };
    const [y, m] = month.split('-').map(Number);
    const date = new Date(y, m - 1, 1);
    return { start: monthFirst(date), end: monthLast(date), label: date.toLocaleDateString(getPreferredLocale(), { month: 'long', year: 'numeric' }) };
  }, [periodType, selectedDay, selectedWeekDate, year, customStart, customEnd, month]);

  const rangeValid = Boolean(range.start && range.end && range.start <= range.end);
  useEffect(() => {
    let active = true;
    if (!user || !rangeValid) {
      setSmsSummary(null);
      setSmsSummaryLoading(false);
      return () => { active = false; };
    }
    setSmsSummary(null);
    setSmsSummaryLoading(true);
    const loadSmsSummary = async () => {
      try {
        const token = await user.getIdToken();
        const response = await fetch('/api/sms-import', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
          body: JSON.stringify({ action: 'summary', startDate: range.start, endDate: range.end }),
          cache: 'no-store',
        });
        const result = await response.json().catch(() => ({}));
        if (!response.ok || !result.success) throw new Error(result.error || 'Le bilan des imports SMS est indisponible.');
        if (active) setSmsSummary(result.summary || null);
      } catch (error) {
        console.warn('[PATA REPORT SMS SUMMARY]', error?.message || error);
        if (active) setSmsSummary(null);
      } finally {
        if (active) setSmsSummaryLoading(false);
      }
    };
    void loadSmsSummary();
    return () => { active = false; };
  }, [user, range.start, range.end, rangeValid]);

  useEffect(() => {
    let active = true;
    if (!goals.length || !user || !rangeValid) {
      setGoalDepositTotals({});
      return () => { active = false; };
    }
    const load = async () => {
      try {
        const token = await user.getIdToken();
        const response = await fetch('/api/goals/deposits-summary', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
          body: JSON.stringify({ goalIds: goals.map((goal) => goal.id), startDate: range.start, endDate: range.end }),
        });
        const result = await response.json().catch(() => ({}));
        if (!response.ok || !result.success) throw new Error(result.error || 'Impossible de calculer les montants des objectifs.');
        if (!active) return;
        setGoalDepositTotals(Object.fromEntries((result.summaries || []).map((item) => [item.goalId, item.unavailable ? null : Number(item.saved) || 0])));
      } catch (error) {
        console.warn('[PATA REPORT GOAL SUMMARIES]', error.message || error);
        if (active) setGoalDepositTotals({});
      }
    };
    void load();
    return () => { active = false; };
  }, [goals, user, range.start, range.end, rangeValid]);
  const comparisonRange = useMemo(
    () => comparePeriods && rangeValid ? buildPreviousReportRange(range.start, range.end, periodType) : null,
    [comparePeriods, range, rangeValid, periodType],
  );
  const reportsLoadStart = comparisonRange && comparisonRange.start < range.start ? comparisonRange.start : range.start;
  const reportsLoadEnd = comparisonRange && comparisonRange.end > range.end ? comparisonRange.end : range.end;
  const { expenses } = useExpenses({
    startDate: reportsLoadStart,
    endDate: reportsLoadEnd,
    limit: 1000,
  });
  const periodExpenses = useMemo(() => rangeValid ? expenses.filter((item) => item.date >= range.start && item.date <= range.end) : [], [expenses, range, rangeValid]);
  const periodIncomes = useMemo(() => rangeValid ? incomes.filter((item) => {
    const date = item.date || `${item.month || ''}-01`;
    return date >= range.start && date <= range.end;
  }) : [], [incomes, range, rangeValid]);
  const comparisonExpenses = useMemo(() => comparisonRange
    ? expenses.filter((item) => item.date >= comparisonRange.start && item.date <= comparisonRange.end) : [], [expenses, comparisonRange]);
  const comparisonIncomes = useMemo(() => comparisonRange ? incomes.filter((item) => {
    const date = item.date || `${item.month || ''}-01`;
    return date >= comparisonRange.start && date <= comparisonRange.end;
  }) : [], [incomes, comparisonRange]);
  const comparisonFinancialIncomes = comparisonIncomes.filter(isIncomeCountedAsSource);
  const comparisonFinancialExpenses = comparisonExpenses.filter((item) => !item.neutralFlow);
  const smsImportCount = Math.max(0, Number(smsSummary?.transactionCount) || 0);
  const smsIncomeTotal = Math.max(0, Number(smsSummary?.income) || 0);
  const smsExpenseTotal = Math.max(0, Number(smsSummary?.expenses) || 0);
  const smsFeesTotal = Math.max(0, Number(smsSummary?.fees) || 0);

  const comparisonTotalIncome = comparisonFinancialIncomes.reduce((sum, item) => sum + (Number(item.amount) || 0), 0);
  const comparisonTotalExpense = comparisonFinancialExpenses.reduce((sum, item) => sum + (Number(item.amount) || 0), 0);
  const comparisonNet = comparisonTotalIncome - comparisonTotalExpense;
  const financialIncomes = periodIncomes.filter(isIncomeCountedAsSource);
  const financialExpenses = periodExpenses.filter((item) => !item.neutralFlow);
  const totalIncome = financialIncomes.reduce((sum, item) => sum + (Number(item.amount) || 0), 0);
  const totalExpense = financialExpenses.reduce((sum, item) => sum + (Number(item.amount) || 0), 0);
  const cashBalanceMovement = periodIncomes.reduce((sum, item) => sum + (Number(item.amount) || 0), 0) - periodExpenses.reduce((sum, item) => sum + (Number(item.amount) || 0), 0);
  const expenseTypeTotals = financialExpenses.reduce((totals, item) => {
    totals[getExpenseType(item)] += Number(item.amount) || 0;
    return totals;
  }, { consumption: 0, project: 0, savings: 0, investment: 0 });
  const net = totalIncome - totalExpense;
  const savingsRate = totalIncome > 0 ? (net / totalIncome) * 100 : null;
  const periodDayCount = rangeValid ? Math.max(1, Math.round((new Date(`${range.end}T00:00:00`) - new Date(`${range.start}T00:00:00`)) / 86400000) + 1) : 0;
  const averageDailyExpense = periodDayCount ? totalExpense / periodDayCount : 0;
  const highestSpendingDay = useMemo(() => {
    const days = new Map();
    financialExpenses.forEach((expense) => {
      const date = String(expense.date || '').slice(0, 10);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return;
      const current = days.get(date) || { date, total: 0, count: 0, categories: new Map(), items: [] };
      const amount = Number(expense.amount) || 0;
      const categoryId = normalizeExpenseCategoryId(expense.categoryId || 'other');
      current.total += amount;
      current.count += 1;
      current.categories.set(categoryId, (current.categories.get(categoryId) || 0) + amount);
      current.items.push(expense);
      days.set(date, current);
    });
    const ranked = [...days.values()].sort((a, b) => b.total - a.total || a.date.localeCompare(b.date));
    if (!ranked.length) return null;
    const peak = ranked[0];
    const [topCategoryId, topCategoryAmount] = [...peak.categories.entries()].sort((a, b) => b[1] - a[1])[0] || ['other', 0];
    const topExpenses = peak.items.slice().sort((a, b) => (Number(b.amount) || 0) - (Number(a.amount) || 0)).slice(0, 3).map((expense) => ({
      amount: Number(expense.amount) || 0,
      description: String(expense.note || expense.details || expense.categoryId || 'Dépense').trim().slice(0, 75),
    }));
    return { ...peak, topCategoryId, topCategoryAmount, topExpenses };
  }, [financialExpenses]);

  const categoryData = useMemo(() => {
    const map = new Map();
    financialExpenses.filter((expense) => getExpenseType(expense) === 'consumption').forEach((expense) => {
      const categoryId = normalizeExpenseCategoryId(expense.categoryId);
      const category = resolveCategory(categoryId, 'expense', customCategories);
      const current = map.get(categoryId) || { id: categoryId, name: category.label, value: 0, color: category.color || '#94a3b8', count: 0 };
      current.value += Number(expense.amount) || 0; current.count += 1; map.set(categoryId, current);
    });
    return [...map.values()].sort((a, b) => b.value - a.value);
  }, [financialExpenses, customCategories]);

  const categorySpendingAnalysis = useMemo(() => buildCategorySpendingAnalysis({
    expenses: periodExpenses,
    categories: customCategories,
    budgets,
    targets: Array.isArray(profile?.categoryTargets) ? profile.categoryTargets : [],
    today: iso(new Date()),
    rangeStart: range.start,
    rangeEnd: range.end,
  }), [periodExpenses, customCategories, budgets, profile?.categoryTargets, range.start, range.end]);

  const weeklyCategoryAnalysis = useMemo(() => {
    if (periodType !== 'week' || !comparePeriods || !comparisonRange) return [];
    const eligible = (item) => item.neutralFlow !== true
      && item.flowType !== 'loan_given' && item.categoryId !== 'loan_given'
      && item.categoryId !== 'debt_repayment';
    const sumByCategory = (rows) => {
      const map = new Map();
      rows.filter(eligible).forEach((item) => {
        const id = normalizeExpenseCategoryId(item.categoryId || 'other');
        map.set(id, (map.get(id) || 0) + (Number(item.amount) || 0));
      });
      return map;
    };
    const current = sumByCategory(periodExpenses);
    const previous = sumByCategory(comparisonExpenses);
    const ids = new Set([...current.keys(), ...previous.keys()]);
    return [...ids].map((id) => {
      const amount = current.get(id) || 0;
      const previousAmount = previous.get(id) || 0;
      const category = resolveCategory(id, 'expense', customCategories);
      return { id, label: category.label, amount, previousAmount, change: amount - previousAmount };
    }).sort((a, b) => Math.abs(b.change) - Math.abs(a.change)).slice(0, 6);
  }, [periodType, comparePeriods, comparisonRange, periodExpenses, comparisonExpenses, customCategories]);

  // Par défaut, afficher la catégorie la plus dépensière ; l’utilisateur peut en choisir une autre.
  const selectedCategoryAnalysis = useMemo(
    () => categorySpendingAnalysis.find((item) => item.id === selectedAnalysisCategoryId)
      || categorySpendingAnalysis[0] || null,
    [categorySpendingAnalysis, selectedAnalysisCategoryId],
  );

  const sourceData = useMemo(() => {
    const map = new Map();
    financialIncomes.forEach((income) => {
      const key = income.source || 'Autre revenu';
      map.set(key, (map.get(key) || 0) + (Number(income.amount) || 0));
    });
    return [...map.entries()].map(([name, value]) => ({ name, value })).sort((a,b) => b.value-a.value);
  }, [financialIncomes]);

  const evolution = useMemo(() => {
    if (!rangeValid) return [];
    const start = new Date(`${range.start}T00:00:00`);
    const end = new Date(`${range.end}T00:00:00`);
    const span = Math.floor((end - start) / 86400000) + 1;
    if (span <= 45) {
      return Array.from({ length: span }, (_, index) => {
        const date = new Date(start); date.setDate(date.getDate() + index); const key = iso(date);
        return { label: key.slice(8), revenus: financialIncomes.filter((item) => (item.date || `${item.month}-01`) === key).reduce((sum,item) => sum + Number(item.amount || 0),0), depenses: financialExpenses.filter((item) => item.date === key).reduce((sum,item) => sum + Number(item.amount || 0),0) };
      });
    }
    const cursor = new Date(start.getFullYear(), start.getMonth(), 1);
    const last = new Date(end.getFullYear(), end.getMonth(), 1);
    const result = [];
    while (cursor <= last) {
      const key = `${cursor.getFullYear()}-${String(cursor.getMonth()+1).padStart(2,'0')}`;
      result.push({ label: cursor.toLocaleDateString(getPreferredLocale(), { month: 'short' }), revenus: financialIncomes.filter((item) => (item.date || `${item.month}-01`).startsWith(key)).reduce((sum,item) => sum + Number(item.amount || 0),0), depenses: financialExpenses.filter((item) => (item.date || '').startsWith(key)).reduce((sum,item) => sum + Number(item.amount || 0),0) });
      cursor.setMonth(cursor.getMonth()+1);
    }
    return result;
  }, [range, rangeValid, financialIncomes, financialExpenses]);

  const periodMonths = useMemo(() => {
    if (!rangeValid) return [];
    const start = new Date(`${range.start.slice(0,7)}-01T00:00:00`);
    const end = new Date(`${range.end.slice(0,7)}-01T00:00:00`);
    const result = [];
    while (start <= end && result.length < 36) { result.push(`${start.getFullYear()}-${String(start.getMonth()+1).padStart(2,'0')}`); start.setMonth(start.getMonth()+1); }
    return result;
  }, [range, rangeValid]);
  const periodBudgets = budgets.filter((item) => periodMonths.includes(item.month) && Number(item.amount) > 0);
  const budgetAnalysis = useMemo(() => periodBudgets.map((budget) => {
    const category = resolveCategory(budget.categoryId, 'expense', customCategories);
    const spent = financialExpenses.filter((expense) => getExpenseType(expense) === 'consumption'
      && expense.categoryId === budget.categoryId
      && expense.date >= range.start && expense.date <= range.end
      && expense.date?.slice(0, 7) === budget.month
      && (budget.incomeSourceId === 'all' || !budget.incomeSourceId || expense.incomeSourceId === budget.incomeSourceId))
      .reduce((sum, expense) => sum + (Number(expense.amount)||0), 0);
    const allocated = Number(budget.amount) || 0;
    const isFullMonth = isReportMonthFullyCovered(range.start, range.end, budget.month);
    return {
      id: budget.id, category: category.label, month: budget.month,
      allocated, spent, isFullMonth,
      remaining: isFullMonth ? allocated - spent : null,
    };
  }), [periodBudgets, financialExpenses, periodMonths, customCategories, range.start, range.end]);

  const periodGoalRows = goals.filter((goal) => goal.type === 'piggybank'
    || (String(goal.startDate || '') <= range.end && String(goal.deadline || '') >= range.start));
  const goalAnalysis = periodGoalRows.map((goal) => {
    const saved = Object.prototype.hasOwnProperty.call(goalDepositTotals, goal.id) ? goalDepositTotals[goal.id] : null;
    return { id: goal.id, name: goal.name || 'Objectif', target: Number(goal.targetAmount)||0, saved: saved == null ? null : Number(saved), deadline: goal.deadline || '' };
  }).filter((item) => item.saved === null || item.saved > 0);
  const goalSavingsUnavailable = goalAnalysis.some((item) => item.saved === null);
  const totalSavedGoals = goalAnalysis.reduce((sum, item) => sum + (Number(item.saved) || 0), 0);
  const periodWalletDeposits = walletDeposits.filter((item) => {
    const date = item.createdAt?.toDate ? item.createdAt.toDate().toISOString().slice(0,10) : String(item.createdAt || '').slice(0,10);
    return date >= range.start && date <= range.end && String(item.status || '').toUpperCase() === 'CONFIRMED';
  });
  const walletAdded = periodWalletDeposits.reduce((sum, item) => sum + (Number(item.amount)||0), 0);

  const askAssistant = () => {
    const unit = isEnglish ? 'XAF' : 'FCFA';
    const topCategories = categoryData.slice(0, 4).map((item) => item.name + ': ' + item.value + ' ' + unit).join('; ') || (isEnglish ? 'none' : 'aucune');
    const topBudgets = budgetAnalysis.slice(0, 4).map((item) => item.category + ' (' + item.month + '): ' + item.spent + '/' + item.allocated + ' ' + unit).join('; ') || (isEnglish ? 'none' : 'aucun');
    const topGoals = goalAnalysis.slice(0, 3).map((item) => item.name + ': ' + (item.saved == null ? 'indisponible' : item.saved) + '/' + item.target + ' ' + unit).join('; ') || (isEnglish ? 'none' : 'aucun');
    const comparisonText = comparePeriods && comparisonRange
      ? (isEnglish ? ' Previous period (' + comparisonRange.start + ' to ' + comparisonRange.end + '): income ' + comparisonTotalIncome + ', expenses ' + comparisonTotalExpense + ', net ' + comparisonNet + ' ' + unit + '.'
        : ' Période précédente (' + comparisonRange.start + ' au ' + comparisonRange.end + ') : revenus ' + comparisonTotalIncome + ', dépenses ' + comparisonTotalExpense + ', différence ' + comparisonNet + ' ' + unit + '.')
      : '';
    const prompt = isEnglish
      ? 'Analyze my Pata report for ' + range.label + '. Income: ' + totalIncome + ' XAF. Expenses: ' + totalExpense + ' XAF. Cash movement: ' + cashBalanceMovement + ' XAF. Income minus counted expenses: ' + net + ' XAF. Main categories: ' + topCategories + '. Period budgets: ' + topBudgets + '. Goal deposits in this period: ' + topGoals + '. Current Pata wallet balance: ' + (Number(profile?.balance)||0) + ' XAF.' + comparisonText + ' Give 3 measurable observations and practical actions. Use only these figures; do not invent or change transactions.'
      : 'Analyse mon rapport Pata pour ' + range.label + '. Revenus : ' + totalIncome + ' FCFA. Dépenses : ' + totalExpense + ' FCFA. Variation du solde : ' + cashBalanceMovement + ' FCFA. Revenus moins dépenses comptabilisées : ' + net + ' FCFA. Principales catégories : ' + topCategories + '. Enveloppes mensuelles concernées : ' + topBudgets + '. Versements aux objectifs durant cette période : ' + topGoals + '. Solde actuel du portefeuille Pata : ' + (Number(profile?.balance)||0) + ' FCFA.' + comparisonText + ' Donne 3 constats chiffrés et des actions concrètes. N’invente aucune donnée et ne modifie aucune opération.';
    window.dispatchEvent(new CustomEvent('pata:assistant-open', { detail: { prompt: prompt.slice(0, 1700) } }));
  };
  const askCategoryAnalysis = (category) => {
    const operations = periodExpenses
      .filter((item) => normalizeExpenseCategoryId(item.categoryId || 'other') === category.id
        && !item.neutralFlow && item.flowType !== 'loan_given'
        && item.categoryId !== 'loan_given' && item.categoryId !== 'debt_repayment'
        && getExpenseType(item) === 'consumption')
      .sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')))
      .slice(0, 8)
      .map((item) => `${String(item.date || '').slice(0, 10)} : ${String(item.note || item.details || 'Sans description').slice(0, 45)} (${Number(item.amount) || 0} FCFA)`);
    const prompt = `Analyse mes dépenses en ${category.name} pour ${range.label}. Total : ${category.total} FCFA sur ${category.count} achat(s), moyenne : ${category.average} FCFA ; petits achats : ${category.smallCount} pour ${category.smallTotal} FCFA. Exemples enregistrés : ${operations.join(' ; ') || 'aucun détail'}. Identifie uniquement les tendances prouvées, sans supposer les raisons des achats ni modifier mes opérations. Propose des économies réalistes.`;
    window.dispatchEvent(new CustomEvent('pata:assistant-open', { detail: { prompt: prompt.slice(0, 1700) } }));
  };

  const exportLabels = isEnglish ? {
    movement: 'Transaction', nature: 'Type', date: 'Date', label: 'Description', categorySource: 'Category / source', amount: 'Amount', detail: 'Details',
    income: 'Income', cashWithdrawal: 'Cash from Mobile Money withdrawal — neutral transfer', borrowed: 'Borrowed money received — counted as cash income, still repayable', inKindDebt: 'Goods or services taken on credit — not cash income', unknownDebt: 'Debt — type not specified', neutralIncome: 'Neutral financial movement', projectIncome: 'Income assigned to a project', generalIncome: 'Regular income',
    outflow: 'Outflow', cashTransfer: 'Mobile Money withdrawal to cash — neutral transfer', loanGiven: 'Loan given — neutral transaction', expense: 'Expense', walletTopup: 'Wallet top-up', pataTopup: 'Pata top-up',
    budget: 'Budget', everydayExpense: 'Everyday expense', consumedAllocated: 'Amount spent / allocated', allocated: 'allocated', goal: 'Goal', savings: 'Savings', accumulatedSavings: 'Total saved', target: 'target',
  } : {
    movement: 'Mouvement', nature: 'Nature', date: 'Date', label: 'Libellé', categorySource: 'Catégorie / source', amount: 'Montant', detail: 'Détail',
    income: 'Revenu', cashWithdrawal: 'Espèces issues d’un retrait — transfert neutre', borrowed: 'Emprunt en argent reçu — revenu encaissé, dette à rembourser', inKindDebt: 'Biens ou services pris à crédit — hors revenus encaissés', unknownDebt: 'Dette — nature non précisée', neutralIncome: 'Mouvement financier neutre', projectIncome: 'Revenu réservé à un projet', generalIncome: 'Revenu général',
    outflow: 'Sortie', cashTransfer: 'Retrait Mobile Money vers espèces — transfert neutre', loanGiven: 'Prêt accordé — mouvement neutre', expense: 'Dépense', walletTopup: 'Recharge portefeuille', pataTopup: 'Recharge Pata',
    budget: 'Budget', everydayExpense: 'Dépense courante', consumedAllocated: 'Montant consommé / alloué', allocated: 'alloués', goal: 'Objectif', savings: 'Épargne', accumulatedSavings: 'Épargne cumulée', target: 'visés',
  };
  const getRows = () => [
    [exportLabels.movement, exportLabels.nature, exportLabels.date, exportLabels.label, exportLabels.categorySource, `${exportLabels.amount} (${getPreferredCurrencyCode()})`, exportLabels.detail],
    ...periodIncomes.map((item) => [exportLabels.income,
      item.cashPocket ? exportLabels.cashWithdrawal
        : (item.flowType === 'debt_borrowed' || item.categoryId === 'debt_borrowed')
          ? item.availableAsFunding === true ? exportLabels.borrowed : item.availableAsFunding === false ? exportLabels.inKindDebt : exportLabels.unknownDebt
          : item.neutralFlow ? exportLabels.neutralIncome
            : item.projectId ? exportLabels.projectIncome : exportLabels.generalIncome,
      item.date || item.month, item.source || exportLabels.income, item.categoryId || '', convertCurrencyAmount(Number(item.amount)||0), item.note || '']),
    ...periodExpenses.map((item) => [exportLabels.outflow, item.cashWithdrawal ? exportLabels.cashTransfer : item.neutralFlow ? exportLabels.loanGiven : translateText(EXPENSE_TYPE_LABELS[getExpenseType(item)], language), item.date || '', item.note || exportLabels.expense, resolveCategory(item.categoryId, 'expense', customCategories).label, convertCurrencyAmount(Number(item.amount)||0), item.incomeSourceName || '']),
    ...periodWalletDeposits.map((item) => [exportLabels.movement, exportLabels.walletTopup, item.createdAt?.toDate ? item.createdAt.toDate().toISOString().slice(0,10) : '', exportLabels.pataTopup, item.status || '', convertCurrencyAmount(Number(item.amount)||0), item.phone || '']),
    ...budgetAnalysis.map((item) => [exportLabels.budget, exportLabels.everydayExpense, item.month, item.category,
      item.isFullMonth ? exportLabels.consumedAllocated : (isEnglish ? 'Spent in selected period' : 'Dépensé sur la période'),
      convertCurrencyAmount(item.spent),
      `${formatCurrency(item.allocated)} ${isEnglish ? 'monthly envelope' : 'enveloppe mensuelle'}`]),
    ...goalAnalysis.map((item) => [exportLabels.goal, exportLabels.savings, item.deadline, item.name, exportLabels.accumulatedSavings, item.saved == null ? 'Indisponible' : convertCurrencyAmount(item.saved), `${formatCurrency(item.target)} ${exportLabels.target}`]),
  ];
  const exportPdf = () => {
    const rows = getRows();
    const table = rows.map((row,index) => `<tr>${row.map((cell) => `<${index===0?'th':'td'}>${escapeHtml(cell)}</${index===0?'th':'td'}>`).join('')}</tr>`).join('');
    const popup = window.open('', '_blank', 'width=1100,height=850');
    if (!popup) { void appAlert(isEnglish ? 'Allow pop-ups to create the PDF.' : 'Autorise les fenêtres contextuelles pour créer le PDF.', { kind: 'warning', title: isEnglish ? 'Pop-up blocked' : 'Fenêtre bloquée' }); return; }
    popup.document.write(`<!doctype html><html lang="${language}"><head><meta charset="utf-8"><title>${isEnglish ? 'Pata report' : 'Rapport Pata'}</title><style>body{font:12px Arial,sans-serif;color:#172033;padding:28px}h1{font-size:24px;margin-bottom:4px}h2{font-size:15px;margin-top:24px}.muted{color:#64748b}.kpis{display:flex;gap:12px;margin:20px 0}.kpi{flex:1;padding:12px;background:#f1f5f9;border-radius:8px}table{width:100%;border-collapse:collapse;margin-top:16px}th,td{border:1px solid #dbe2ea;padding:7px;text-align:left}th{background:#edf2f7}tr:nth-child(even){background:#f8fafc}@media print{body{padding:10mm}}</style></head><body><h1>${isEnglish ? 'Pata financial report' : 'Rapport financier Pata'}</h1><p class="muted">${escapeHtml(profile?.displayName || (isEnglish ? 'User' : 'Utilisateur'))} · ${escapeHtml(range.label)} · ${(isEnglish ? 'Generated on ' : 'Généré le ')}${new Date().toLocaleDateString(getPreferredLocale())}</p><div class="kpis"><div class="kpi">${isEnglish ? 'Income' : 'Revenus'}<br><b>${escapeHtml(formatCurrency(totalIncome))}</b></div><div class="kpi">${isEnglish ? 'Expenses' : 'Dépenses'}<br><b>${escapeHtml(formatCurrency(totalExpense))}</b></div><div class="kpi">${isEnglish ? 'Difference' : 'Différence'}<br><b>${escapeHtml(formatCurrency(net))}</b></div></div><h2>${isEnglish ? 'Detailed transactions' : 'Opérations détaillées'}</h2><table>${table}</table><script>window.onload=()=>window.print()</script></body></html>`);
    popup.document.close();
  };
  const exportExcel = () => {
    const rows = getRows();
    const html = `<!doctype html><html><head><meta charset="utf-8"></head><body><h2>${isEnglish ? 'Pata report' : 'Rapport Pata'} — ${escapeHtml(range.label)}</h2><table border="1">${rows.map((row) => `<tr>${row.map((cell) => `<td>${escapeHtml(cell)}</td>`).join('')}</tr>`).join('')}</table></body></html>`;
    const blob = new Blob([html], { type: 'application/vnd.ms-excel;charset=utf-8;' });
    const url = URL.createObjectURL(blob); const link = document.createElement('a'); link.href = url; link.download = `pata-rapport-${range.start}-${range.end}.xls`; link.click(); URL.revokeObjectURL(url);
  };

  return (
    <div className="space-y-5">
      <header className="pata-page-heading flex flex-wrap items-end justify-between gap-3">
        <div data-pata-tour="reports-overview"><h1 className="pata-page-title text-2xl font-bold text-slate-900">Rapports financiers</h1></div>
        <div className="flex flex-wrap gap-2"><Button variant="outline" onClick={exportPdf}><FileText size={15}/> PDF</Button><Button variant="outline" onClick={exportExcel}><FileSpreadsheet size={15}/> Excel</Button></div>
      </header>

      <Card>
        <div className="mb-3 flex items-center gap-2"><CalendarRange size={17} className="text-slate-500"/><CardTitle>Période du rapport</CardTitle></div>
        <div className="flex flex-wrap gap-2">
          {[['day','Jour'],['week','Semaine'],['month','Mois'],['year','Année'],['custom','Période personnalisée']].map(([value,label]) => <button key={value} onClick={() => setPeriodType(value)} className={`pata-filter-pill rounded-lg px-3 py-2 text-xs font-semibold ${periodType===value?'is-active bg-brand-700 text-white':'bg-slate-100 text-slate-700 hover:bg-brand-50'}`}>{label}</button>)}
        </div>
        <div className="mt-3 grid gap-3 sm:grid-cols-2">
          {periodType==='day' && <label className="text-xs font-medium text-slate-500">Journée<input type="date" value={selectedDay} onChange={(e)=>setSelectedDay(e.target.value)} className="pata-field mt-1 h-11 w-full rounded-xl border border-slate-200 px-3 text-sm text-slate-800"/></label>}
          {periodType==='week' && <label className="text-xs font-medium text-slate-500">Semaine contenant le<input type="date" value={selectedWeekDate} onChange={(e)=>setSelectedWeekDate(e.target.value)} className="pata-field mt-1 h-11 w-full rounded-xl border border-slate-200 px-3 text-sm text-slate-800"/></label>}
          {periodType==='month' && <label className="text-xs font-medium text-slate-500">{isEnglish ? 'Month' : 'Mois'}<MonthPicker value={month} onChange={setMonth} className="mt-1 w-full"/></label>}
          {periodType==='year' && <label className="text-xs font-medium text-slate-500">Année<input type="number" min="2000" max="2100" value={year} onChange={(e)=>setYear(e.target.value)} className="pata-field mt-1 h-11 w-full rounded-xl border border-slate-200 px-3 text-sm text-slate-800"/></label>}
          {periodType==='custom' && <div className="sm:col-span-2"><DateRangePicker startDate={customStart} endDate={customEnd} onChange={({ startDate, endDate }) => { setCustomStart(startDate); setCustomEnd(endDate); }} language={isEnglish ? 'en' : 'fr'} /></div>}
        </div>
        <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
          <p className="text-sm font-semibold text-slate-800">{range.label}</p>
          <button type="button" onClick={() => setComparePeriods((value) => !value)} aria-pressed={comparePeriods} className={'rounded-lg border px-3 py-2 text-xs font-semibold transition ' + (comparePeriods ? 'border-brand-600 bg-brand-50 text-brand-800' : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50')}>
            {comparePeriods ? 'Masquer la comparaison' : 'Comparer avec la période précédente'}
          </button>
        </div>
        {!rangeValid && <p className="mt-1 text-xs text-red-600">La date de début doit être antérieure ou égale à la date de fin.</p>}
        {comparePeriods && comparisonRange && <p className="mt-1 text-xs text-slate-500">Comparaison automatique avec la période précédente : {comparisonRange.start} au {comparisonRange.end}.</p>}
      </Card>

      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        <div className="min-w-0 rounded-xl border border-slate-200 bg-white px-3 py-3"><p className="text-[10px] leading-4 text-slate-500">Revenus encaissés</p><p className="mt-1 break-words text-sm font-extrabold tabular-nums text-emerald-700 sm:text-base">{formatCurrency(totalIncome)}</p><p className="mt-1 text-[10px] text-slate-500">{financialIncomes.length} opération(s)</p></div>
        <div className="min-w-0 rounded-xl border border-slate-200 bg-white px-3 py-3"><p className="text-[10px] leading-4 text-slate-500">Dépenses comptabilisées</p><p className="mt-1 break-words text-sm font-extrabold tabular-nums text-red-600 sm:text-base">{formatCurrency(totalExpense)}</p><p className="mt-1 text-[10px] text-slate-500">{financialExpenses.length} opération(s)</p></div>
        <div className="min-w-0 rounded-xl border border-slate-200 bg-white px-3 py-3"><p className="text-[10px] leading-4 text-slate-500">Variation du solde</p><p className={`mt-1 break-words text-sm font-extrabold tabular-nums sm:text-base ${cashBalanceMovement>=0?'text-slate-900':'text-red-600'}`}>{formatCurrency(cashBalanceMovement)}</p></div>
        <div className="min-w-0 rounded-xl border border-slate-200 bg-white px-3 py-3"><p className="text-[10px] leading-4 text-slate-500">Dépense moyenne / jour</p><p className="mt-1 break-words text-sm font-extrabold tabular-nums text-slate-950 sm:text-base">{formatCurrency(averageDailyExpense)}</p></div>
      </div>
      <Card>
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div>
            <CardTitle>Importations SMS Mobile Money</CardTitle>
            <p className="mt-1 text-[11px] text-slate-500">Opérations confirmées pendant la période sélectionnée.</p>
          </div>
          <span className="rounded-lg bg-slate-100 px-2.5 py-1 text-xs font-semibold text-slate-700">{smsSummaryLoading ? '…' : smsImportCount} transaction(s)</span>
        </div>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          <div className="rounded-lg bg-slate-50 p-3">
            <p className="text-[10px] leading-4 text-slate-500">Transactions détectées</p>
            <p className="mt-1 text-lg font-bold tabular-nums text-slate-900">{smsSummaryLoading ? '…' : smsImportCount}</p>
          </div>
          <div className="rounded-lg bg-slate-50 p-3">
            <p className="text-[10px] leading-4 text-slate-500">Revenus importés</p>
            <p className="mt-1 text-sm font-bold tabular-nums text-emerald-700">{formatCurrency(smsIncomeTotal)}</p>
          </div>
          <div className="rounded-lg bg-slate-50 p-3">
            <p className="text-[10px] leading-4 text-slate-500">Dépenses importées</p>
            <p className="mt-1 text-sm font-bold tabular-nums text-red-600">{formatCurrency(smsExpenseTotal)}</p>
          </div>
          <div className="rounded-lg bg-slate-50 p-3">
            <p className="text-[10px] leading-4 text-slate-500">Frais Mobile Money</p>
            <p className="mt-1 text-sm font-bold tabular-nums text-slate-900">{formatCurrency(smsFeesTotal)}</p>
          </div>
        </div>
        <p className="mt-2 text-[10px] leading-4 text-slate-500">Les frais sont inclus dans les dépenses comptabilisées ou enregistrés comme une sortie distincte lorsqu’ils accompagnent un revenu ou un retrait d’espèces.</p>
      </Card>

      {comparePeriods && comparisonRange && (
        <Card>
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <CardTitle>Comparaison avec la période précédente</CardTitle>
            <span className="text-[11px] text-slate-500">{comparisonRange.start} au {comparisonRange.end}</span>
          </div>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <div className="rounded-lg bg-slate-50 p-3"><p className="text-xs text-slate-500">Revenus précédents</p><p className="mt-1 text-sm font-bold text-emerald-700">{formatCurrency(comparisonTotalIncome)}</p><p className="mt-1 text-[10px] text-slate-500">Écart : {formatCurrency(totalIncome - comparisonTotalIncome)}</p></div>
            <div className="rounded-lg bg-slate-50 p-3"><p className="text-xs text-slate-500">Dépenses précédentes</p><p className="mt-1 text-sm font-bold text-red-600">{formatCurrency(comparisonTotalExpense)}</p><p className="mt-1 text-[10px] text-slate-500">Écart : {formatCurrency(totalExpense - comparisonTotalExpense)}</p></div>
            <div className="rounded-lg bg-slate-50 p-3"><p className="text-xs text-slate-500">Solde net précédent</p><p className="mt-1 text-sm font-bold">{formatCurrency(comparisonNet)}</p><p className="mt-1 text-[10px] text-slate-500">Écart : {formatCurrency(net - comparisonNet)}</p></div>
            <div className="rounded-lg bg-slate-50 p-3"><p className="text-xs text-slate-500">Opérations précédentes</p><p className="mt-1 text-sm font-bold">{comparisonIncomes.length + comparisonExpenses.length}</p><p className="mt-1 text-[10px] text-slate-500">La période principale reste séparée.</p></div>
          </div>
        </Card>
      )}

      {weekendReport && rangeValid && weekendReport.startDate >= range.start && weekendReport.endDate <= range.end && (
      <Card>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <CardTitle>Bilan du week-end</CardTitle>
            {weekendReport && <p className="mt-1 text-xs text-slate-500">
              Du vendredi {formatDate(weekendReport.startDate)} au dimanche {formatDate(weekendReport.endDate)}
              {' · '}{weekendReport.isCurrentWeekend ? 'Week-end en cours' : 'Dernier week-end terminé'}
            </p>}
          </div>
          {weekendReport && <span className="rounded-lg bg-slate-100 px-3 py-1.5 text-[11px] font-semibold text-slate-600">
            {weekendReport.isCurrentWeekend ? 'En cours' : 'Terminé'}
          </span>}
        </div>
        {weekendReportLoading ? (
          <p className="mt-3 text-sm text-slate-500">Chargement du bilan de vendredi à dimanche…</p>
        ) : weekendReport ? (
          <>
            <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-3">
              <div className="rounded-lg bg-slate-50 p-3">
                <p className="text-xs text-slate-500">Revenus enregistrés</p>
                <p className="mt-1 text-lg font-bold text-emerald-700">{formatCurrency(weekendReport.incomeTotal)}</p>
                <p className="mt-1 text-[11px] text-slate-500">{weekendReport.incomeCount} opération(s)</p>
              </div>
              <div className="rounded-lg bg-slate-50 p-3">
                <p className="text-xs text-slate-500">Dépenses enregistrées</p>
                <p className="mt-1 text-lg font-bold text-red-600">{formatCurrency(weekendReport.expenseTotal)}</p>
                <p className="mt-1 text-[11px] text-slate-500">{weekendReport.expenseCount} opération(s)</p>
              </div>
              <div className="rounded-lg bg-slate-50 p-3">
                <p className="text-xs text-slate-500">Différence</p>
                <p className="mt-1 text-lg font-bold text-slate-900">{formatCurrency(weekendReport.net)}</p>
                <p className="mt-1 text-[11px] text-slate-500">Revenus moins dépenses</p>
              </div>
            </div>
            {weekendReport.byCategory?.length > 0 && (
              <div className="mt-3 rounded-lg border border-slate-200 p-3">
                <p className="mb-2 text-xs font-semibold text-slate-700">Où sont parties les dépenses ?</p>
                <div className="space-y-2">
                  {weekendReport.byCategory.slice(0, 5).map((item) => (
                    <div key={item.categoryId} className="flex items-center justify-between gap-3 text-xs">
                      <span className="min-w-0 text-slate-600">{resolveCategory(item.categoryId, 'expense', customCategories).label}</span>
                      <strong className="shrink-0 text-slate-900">{formatCurrency(item.amount)}</strong>
                    </div>
                  ))}
                </div>
              </div>
            )}
            {weekendReport.byDay?.length > 0 && (
              <div className="mt-3 flex flex-wrap gap-2">
                {weekendReport.byDay.map((item) => (
                  <div key={item.date} className="rounded-lg bg-slate-50 px-3 py-2 text-xs">
                    <span className="text-slate-500">{formatDate(item.date)}</span>
                    <strong className="ml-2 text-slate-800">{formatCurrency(item.amount)}</strong>
                  </div>
                ))}
              </div>
            )}
            {weekendReport.expenseCount === 0 && weekendReport.incomeCount === 0 && (
              <p className="mt-3 text-xs leading-5 text-slate-500">
                Aucune opération n’est enregistrée pour ce week-end. Vérifie si tu as bien ajouté les revenus et les dépenses concernés afin que ton bilan soit complet.
              </p>
            )}
          </>
        ) : (
          <p className="mt-3 text-sm text-slate-500">Le bilan du week-end n’est pas disponible pour le moment.</p>
        )}
      </Card>
      )}

      <Card>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <p className="text-xs font-semibold text-slate-500">Journée où tu as le plus dépensé</p>
            {highestSpendingDay ? (
              <>
                <h2 className="mt-1 text-lg font-bold text-slate-900">{formatDate(highestSpendingDay.date)}</h2>
                <p className="mt-1 text-sm text-slate-700">{formatCurrency(highestSpendingDay.total)} sur {highestSpendingDay.count} opération(s).</p>
              </>
            ) : (
              <p className="mt-2 text-sm text-slate-500">Aucune dépense enregistrée sur cette période.</p>
            )}
          </div>
          {highestSpendingDay && (
            <div className="min-w-[150px] rounded-xl bg-slate-50 p-3">
              <p className="text-[10px] font-semibold uppercase tracking-wide text-slate-500">Catégorie principale ce jour-là</p>
              <p className="mt-1 text-sm font-bold text-slate-900">{resolveCategory(highestSpendingDay.topCategoryId, 'expense', customCategories).label}</p>
              <p className="mt-1 text-xs text-slate-600">{formatCurrency(highestSpendingDay.topCategoryAmount)}</p>
            </div>
          )}
        </div>
        {highestSpendingDay?.topExpenses?.length > 0 && (
          <div className="mt-3 border-t border-slate-100 pt-3">
            <p className="text-xs font-semibold text-slate-800">Les opérations les plus élevées de cette journée</p>
            <div className="mt-2 space-y-2">
              {highestSpendingDay.topExpenses.map((item, index) => (
                <div key={index} className="flex items-start justify-between gap-3 text-xs">
                  <span className="min-w-0 text-slate-600">{item.description || 'Dépense enregistrée'}</span>
                  <strong className="shrink-0 tabular-nums text-slate-800">{formatCurrency(item.amount)}</strong>
                </div>
              ))}
            </div>
          </div>
        )}
        {highestSpendingDay && (
          <div className="mt-3 border-t border-slate-100 pt-3">
            <p className="text-xs font-semibold text-slate-800">Comment éviter un pic similaire ?</p>
            <p className="mt-1 text-xs leading-5 text-slate-600">
              La catégorie indiquée explique la plus grande part des sorties de cette journée ; elle ne suffit pas à établir la cause de chaque achat.
              Pour mieux maîtriser ce type de journée, repère les opérations qui étaient prévues, fixe une limite quotidienne réaliste et reporte les achats non urgents lorsque ton budget est déjà entamé.
            </p>
          </div>
        )}
      </Card>

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {[
          ['Consommation courante', expenseTypeTotals.consumption],
          ['Projets', expenseTypeTotals.project],
          ['Épargne', expenseTypeTotals.savings],
          ['Investissements', expenseTypeTotals.investment],
        ].map(([label, amount]) => <Card key={label}><p className="text-xs font-medium text-slate-500">{label}</p><p className="mt-2 text-lg font-bold text-slate-900">{formatCurrency(amount)}</p></Card>)}
      </div>

      {periodType === 'week' && weeklyReport?.weekStart === selectedWeekStart && (
        <Card>
          <div className="mb-3 flex flex-wrap items-start justify-between gap-2">
            <div>
              <CardTitle>Bilan hebdomadaire automatique</CardTitle>
              <p className="mt-1 text-xs text-slate-500">Semaine du {formatDate(weeklyReport.weekStart)} au {formatDate(weeklyReport.weekEnd)}{comparePeriods ? ' · Comparaison avec la semaine précédente' : ''}</p>
            </div>
            {comparePeriods && weeklyReport.expenseChangePercent !== null && weeklyReport.expenseChangePercent !== undefined && (
              <span className={`rounded-lg px-3 py-1.5 text-xs font-semibold ${weeklyReport.expenseChangePercent > 0 ? 'bg-red-50 text-red-700' : 'bg-emerald-50 text-emerald-700'}`}>
                {weeklyReport.expenseChangePercent > 0 ? '+' : ''}{weeklyReport.expenseChangePercent} % de sorties
              </span>
            )}
          </div>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <div className="rounded-lg bg-slate-50 p-3"><p className="text-xs text-slate-500">Revenus</p><p className="mt-1 text-sm font-bold text-emerald-700">{formatCurrency(weeklyReport.totalIncome)}</p></div>
            <div className="rounded-lg bg-slate-50 p-3"><p className="text-xs text-slate-500">Dépenses</p><p className="mt-1 text-sm font-bold text-red-600">{formatCurrency(weeklyReport.totalExpense)}</p></div>
            {comparePeriods && <>
              <div className="rounded-lg bg-slate-50 p-3"><p className="text-xs text-slate-500">Semaine précédente · revenus</p><p className="mt-1 text-sm font-bold">{formatCurrency(comparisonTotalIncome)}</p></div>
              <div className="rounded-lg bg-slate-50 p-3"><p className="text-xs text-slate-500">Semaine précédente · dépenses</p><p className="mt-1 text-sm font-bold">{formatCurrency(comparisonTotalExpense)}</p></div>
            </>}
          </div>
          {Array.isArray(weeklyReport.advice) && weeklyReport.advice.length > 0 && (
            <div className="mt-3 rounded-lg border border-slate-200 p-3">
              <p className="mb-2 text-xs font-semibold text-slate-700">À retenir</p>
              <ul className="list-disc space-y-1 pl-5 text-sm text-slate-600">{weeklyReportAdvice.map((item, index) => <li key={index}>{item}</li>)}</ul>
            </div>
          )}
          {comparePeriods && weeklyCategoryAnalysis.length > 0 && (
            <div className="mt-3 rounded-lg border border-slate-200 p-3">
              <p className="mb-2 text-xs font-semibold text-slate-700">Ce qui explique l’évolution des dépenses</p>
              <div className="space-y-2">
                {weeklyCategoryAnalysis.slice(0, 4).map((item) => <div key={item.id} className="flex items-center justify-between gap-3 text-xs">
                  <span className="min-w-0 flex-1 text-slate-700">{item.label}</span>
                  <span className="shrink-0 text-right"><strong className="text-slate-900">{formatCurrency(item.amount)}</strong><span className={'ml-2 ' + (item.change > 0 ? 'text-red-600' : item.change < 0 ? 'text-emerald-700' : 'text-slate-400')}>{item.change > 0 ? '+' : ''}{formatCurrency(item.change)}</span></span>
                </div>)}
              </div>
              <p className="mt-2 text-[11px] leading-4 text-slate-500">Ces montants comparent chaque catégorie avec la semaine précédente. Pata a effectué cette comparaison pour toi.</p>
            </div>
          )}
          {Array.isArray(weeklyReport.categories) && weeklyReport.categories.length > 0 && (
            <div className="mt-3">
              <p className="mb-2 text-xs font-semibold text-slate-700">Principales dépenses courantes</p>
              <div className="flex flex-wrap gap-2">{weeklyReport.categories.slice(0, 4).map((item) => <span key={item.categoryId} className="rounded-lg bg-slate-50 px-3 py-2 text-xs text-slate-700">{item.label} · {formatCurrency(item.amount)}</span>)}</div>
            </div>
          )}
        </Card>
      )}

      <Card>
        <div className="mb-3 flex items-center justify-between gap-2"><CardTitle>Évolution des revenus et des sorties</CardTitle><span className="text-[11px] text-slate-400">Par jour ou par mois selon la période</span></div>
        {evolution.length ? <div className="h-64"><ResponsiveContainer width="100%" height="100%"><LineChart data={evolution}><CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0"/><XAxis dataKey="label" tick={{fontSize:10}}/><YAxis tick={{fontSize:10}} tickFormatter={(value)=>formatCurrency(value)}/><Tooltip formatter={(value)=>formatCurrency(value)}/><Line type="monotone" dataKey="revenus" name="Revenus" stroke="#059669" strokeWidth={2} dot={false}/><Line type="monotone" dataKey="depenses" name="Dépenses" stroke="#dc2626" strokeWidth={2} dot={false}/></LineChart></ResponsiveContainer></div> : <EmptyState icon={BarChart3} title="Aucune donnée sur cette période"/>}
      </Card>

      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <CardTitle className="mb-3">Dépenses courantes par catégorie</CardTitle>
          {categoryData.length ? <><div className="h-52"><ResponsiveContainer width="100%" height="100%"><PieChart><Pie data={categoryData} dataKey="value" nameKey="name" innerRadius={48} outerRadius={78} paddingAngle={2}>{categoryData.map((item,index)=><Cell key={item.id || index} fill={item.color}/>)}</Pie><Tooltip formatter={(value)=>formatCurrency(value)}/></PieChart></ResponsiveContainer></div><div className="mt-2 space-y-2">{categoryData.slice(0,8).map((item)=> <div key={item.id} className="flex items-center justify-between gap-3 text-sm"><span>{item.name} <span className="text-xs text-slate-400">({item.count})</span></span><strong>{formatCurrency(item.value)}</strong></div>)}</div></> : <EmptyState icon={Wallet} title="Aucune dépense dans cette période"/>}
        </Card>
        <Card>
          <CardTitle className="mb-3">Origine des revenus</CardTitle>
          {sourceData.length ? <div className="space-y-3">{sourceData.map((item)=> <div key={item.name}><div className="mb-1 flex justify-between gap-3 text-sm"><span>{item.name}</span><strong>{formatCurrency(item.value)}</strong></div><div className="h-2 overflow-hidden rounded-full bg-slate-100"><div className="h-full rounded-full bg-emerald-600" style={{width:`${totalIncome?Math.min(100,item.value/totalIncome*100):0}%`}}/></div></div>)}</div> : <EmptyState icon={TrendingUp} title="Aucun revenu sur cette période"/>}
        </Card>
      </div>

      <Card>
        <div className="mb-1 flex flex-wrap items-center justify-between gap-3">
          <CardTitle>Prévision et explication par catégorie</CardTitle>
          {categorySpendingAnalysis.length > 1 && (
            <select
              aria-label="Catégorie à analyser"
              value={selectedCategoryAnalysis?.id || ''}
              onChange={(event) => setSelectedAnalysisCategoryId(event.target.value)}
              className="max-w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700"
            >
              {categorySpendingAnalysis.map((item) => (
                <option key={item.id} value={item.id}>{item.name} · {formatCurrency(item.total)}</option>
              ))}
            </select>
          )}
        </div>
        <p className="mb-4 text-xs text-slate-500">Les opérations, achats et montants sont strictement limités à la période choisie. Une projection n’apparaît que pour le mois en cours lorsque les données sont suffisantes.</p>
        {categorySpendingAnalysis.length ? (
          selectedCategoryAnalysis ? (
            <div className="space-y-4">
              <div className="border-b border-slate-100 pb-3 last:border-0 last:pb-0">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div><p className="text-sm font-semibold text-slate-800">{selectedCategoryAnalysis.name}</p><p className="text-xs text-slate-500">{selectedCategoryAnalysis.count} achat(s) · moyenne {formatCurrency(selectedCategoryAnalysis.average)}</p></div>
                  <strong className="text-sm">{formatCurrency(selectedCategoryAnalysis.total)}</strong>
                </div>
                {selectedCategoryAnalysis.smallCount > 0 && <p className="mt-1 text-xs text-slate-600">{selectedCategoryAnalysis.smallCount} petit(s) achat(s) de 1 000 FCFA ou moins : {formatCurrency(selectedCategoryAnalysis.smallTotal)}</p>}
                {selectedCategoryAnalysis.targets?.map((target) => <p key={target.period} className={'mt-1 text-xs font-medium ' + (target.status === 'over' ? 'text-amber-700' : 'text-emerald-700')}>Objectif {target.period === 'daily' ? 'du jour' : target.period === 'weekly' ? 'de la semaine' : 'du mois'} : {formatCurrency(target.actual)} / {formatCurrency(target.amount)} · {target.status === 'over' ? 'objectif dépassé' : 'objectif respecté pour le moment'}</p>)}
                <p className="mt-1 text-xs text-slate-600">{selectedCategoryAnalysis.projectionReliable ? `Projection fin de mois : ${formatCurrency(selectedCategoryAnalysis.projected)}` : 'Projection indisponible : pas encore assez de jours observés.'}</p>
                {selectedCategoryAnalysis.budget != null && <p className={`mt-1 text-xs font-medium ${selectedCategoryAnalysis.budgetStatus === 'at-risk' ? 'text-amber-700' : 'text-emerald-700'}`}>{selectedCategoryAnalysis.budgetStatus === 'at-risk' ? 'Risque de dépasser' : selectedCategoryAnalysis.budgetStatus === 'on-track' ? 'Budget actuellement respecté selon le rythme observé' : 'Prévision non disponible'} · enveloppe {formatCurrency(selectedCategoryAnalysis.budget)}</p>}
                {selectedCategoryAnalysis.dailyBudgetPace != null && <p className="mt-1 text-xs text-slate-500">Rythme indicatif de l’enveloppe : {formatCurrency(selectedCategoryAnalysis.dailyBudgetPace)} par jour · {formatCurrency(selectedCategoryAnalysis.weeklyBudgetPace)} par semaine</p>}
                {selectedCategoryAnalysis.largest.slice(0, 2).map((entry, index) => <p key={entry.date + entry.amount + index} className="mt-1 text-xs text-slate-500">{entry.date} · {entry.description} : {formatCurrency(entry.amount)}</p>)}
                <button type="button" onClick={() => askCategoryAnalysis(selectedCategoryAnalysis)} className="mt-2 text-xs font-semibold text-blue-700 hover:underline">Expliquer cette catégorie</button>
              </div>
            </div>
          ) : <p className="text-sm text-slate-500">Aucune dépense courante à analyser pour le moment.</p>
        ) : <p className="text-sm text-slate-500">Aucune dépense courante à analyser pour cette période.</p>}
        <button type="button" onClick={askAssistant} className="mt-4 text-sm font-semibold text-blue-700 hover:underline">Demander à Pata pourquoi mes dépenses évoluent ainsi</button>
      </Card>

      <Card>
        <div className="mb-3 flex items-center justify-between"><CardTitle>Respect des budgets</CardTitle><span className="text-xs text-slate-400">{periodBudgets.length} enveloppe(s)</span></div>
        <p className="mb-3 text-[11px] text-slate-500">Les enveloppes sont mensuelles. Les dépenses affichées sont limitées du {range.start} au {range.end} ; le reste mensuel n’est calculé que lorsqu’un mois entier est sélectionné.</p>
        {budgetAnalysis.length ? <>
          <div className="space-y-3 md:hidden">{budgetAnalysis.map((item) => <div key={`mobile-${item.id}`} className="rounded-xl border border-slate-200 p-3">
            <div className="flex items-start justify-between gap-2"><div><p className="text-sm font-semibold">{item.category}</p><p className="text-[11px] text-slate-400">{item.month}</p></div>
              <span className={`text-xs font-semibold ${item.isFullMonth ? (item.remaining < 0 ? 'text-red-600' : 'text-emerald-700') : 'text-slate-500'}`}>{item.isFullMonth ? (item.remaining < 0 ? `Dépassé de ${formatCurrency(Math.abs(item.remaining))}` : `Reste ${formatCurrency(item.remaining)}`) : 'Suivi de la période'}</span></div>
            <div className="mt-3 grid grid-cols-2 gap-2"><div className="rounded-lg bg-slate-50 p-2"><p className="text-[10px] text-slate-500">Enveloppe mensuelle</p><p className="mt-1 text-sm font-semibold">{formatCurrency(item.allocated)}</p></div><div className="rounded-lg bg-slate-50 p-2"><p className="text-[10px] text-slate-500">Dépensé sur la période</p><p className="mt-1 text-sm font-semibold">{formatCurrency(item.spent)}</p></div></div>
          </div>)}</div>
          <div className="hidden md:block overflow-x-auto"><table className="w-full text-left text-sm"><thead><tr className="border-b border-slate-200 text-xs text-slate-500"><th className="py-2 pr-3">Catégorie</th><th className="py-2 pr-3">Enveloppe mensuelle</th><th className="py-2 pr-3">Dépensé sur la période</th><th className="py-2">Écart / suivi</th></tr></thead>
            <tbody>{budgetAnalysis.map((item) => <tr key={item.id} className="border-b border-slate-100"><td className="py-2.5 pr-3">{item.category}<span className="block text-[11px] text-slate-400">{item.month}</span></td><td className="py-2.5 pr-3">{formatCurrency(item.allocated)}</td><td className="py-2.5 pr-3">{formatCurrency(item.spent)}</td><td className={`py-2.5 font-semibold ${item.isFullMonth ? (item.remaining < 0 ? 'text-red-600' : 'text-emerald-700') : 'text-slate-500'}`}>{item.isFullMonth ? (item.remaining < 0 ? `Dépassement ${formatCurrency(Math.abs(item.remaining))}` : `Reste ${formatCurrency(item.remaining)}`) : 'Période partielle : pas de reste mensuel'}</td></tr>)}</tbody>
          </table></div>
        </> : <p className="text-sm text-slate-500">Aucun budget enregistré pour les mois de cette période.</p>}
      </Card>

      <div className="grid gap-4 md:grid-cols-2">
        <Card>
          <div className="mb-3 flex items-center gap-2"><Target size={17} className="text-slate-500"/><CardTitle>Objectifs d’épargne</CardTitle></div>
          <div className="mb-3 grid grid-cols-2 gap-2"><div className="rounded-lg bg-slate-50 p-3"><p className="text-xs text-slate-500">Objectifs concernés</p><p className="mt-1 text-xl font-bold">{goalAnalysis.length}</p></div><div className="rounded-lg bg-slate-50 p-3"><p className="text-xs text-slate-500">Versements sur la période</p><p className="mt-1 text-xl font-bold text-emerald-700">{goalSavingsUnavailable ? 'Partiellement indisponible' : formatCurrency(totalSavedGoals)}</p></div></div>
          {goalAnalysis.length ? <div className="space-y-3">{goalAnalysis.map((item)=><div key={item.id}><div className="flex justify-between gap-2 text-sm"><span className="font-medium">{item.name}</span><strong>{item.saved == null ? 'Indisponible' : formatCurrency(item.saved) + ' versés'}{item.target?' · cible ' + formatCurrency(item.target):''}</strong></div>{item.deadline && <p className="mt-1 text-[11px] text-slate-500">Échéance de l’objectif : {formatDate(item.deadline)}</p>}</div>)}</div> : <p className="text-sm text-slate-500">Aucun versement d’objectif enregistré sur cette période.</p>}
        </Card>
        <Card>
          <div className="mb-3 flex items-center gap-2"><PiggyBank size={17} className="text-slate-500"/><CardTitle>Portefeuille Pata</CardTitle></div>
          <div className="rounded-lg bg-slate-50 p-3"><p className="text-xs text-slate-500">Solde actuel</p><p className="mt-1 text-2xl font-bold">{formatCurrency(Number(profile?.balance)||0)}</p></div>
          <div className="mt-3 flex justify-between text-sm"><span className="text-slate-500">Recharges confirmées sur la période</span><strong>{formatCurrency(walletAdded)}</strong></div>
          <p className="mt-1 text-xs text-slate-500">Ce portefeuille est un solde interne Pata, distinct des comptes Mobile Money.</p>
        </Card>
      </div>

      <Card>
        <div className="mb-3 flex items-center justify-between gap-2"><CardTitle>Opérations de la période</CardTitle><span className="text-xs text-slate-400">{periodIncomes.length + periodExpenses.length} ligne(s)</span></div>
        {periodIncomes.length + periodExpenses.length === 0 ? <EmptyState icon={Wallet} title="Aucune opération à afficher"/> : <><div className="max-h-[70vh] space-y-2 overflow-y-auto md:hidden">{[...periodIncomes.map((item)=>({...item,_type:'Revenu',_label:item.source||'Revenu',_amount:Number(item.amount)||0})),...periodExpenses.map((item)=>({...item,_type:'Dépense',_label:item.note||resolveCategory(item.categoryId,'expense',customCategories).label,_amount:Number(item.amount)||0}))].sort((a,b)=>String(b.date||'').localeCompare(String(a.date||''))).map((item)=><div key={`mobile-${item._type}-${item.id}`} className="flex items-start justify-between gap-3 rounded-xl border border-slate-200 p-3"><div className="min-w-0"><p className="break-words text-sm font-semibold">{item._label}</p><p className={`mt-1 text-xs ${item._type==='Revenu'?'text-emerald-700':'text-red-600'}`}>{item._type} · {item.date||item.month}</p></div><strong className="shrink-0 text-sm">{formatCurrency(item._amount)}</strong></div>)}</div><div className="hidden max-h-80 overflow-y-auto md:block"><table className="w-full text-left text-sm"><thead className="sticky top-0 bg-slate-50 text-xs text-slate-500"><tr><th className="px-2 py-2">Date</th><th className="px-2 py-2">Type</th><th className="px-2 py-2">Libellé</th><th className="px-2 py-2 text-right">Montant</th></tr></thead><tbody>{[...periodIncomes.map((item)=>({...item,_type:'Revenu',_label:item.source||'Revenu',_amount:Number(item.amount)||0})),...periodExpenses.map((item)=>({...item,_type:'Dépense',_label:item.note||resolveCategory(item.categoryId,'expense',customCategories).label,_amount:Number(item.amount)||0}))].sort((a,b)=>String(b.date||'').localeCompare(String(a.date||''))).map((item)=><tr key={`${item._type}-${item.id}`} className="border-t border-slate-100"><td className="px-2 py-2.5 text-xs text-slate-500">{item.date||item.month}</td><td className={`px-2 py-2.5 text-xs ${item._type==='Revenu'?'text-emerald-700':'text-red-600'}`}>{item._type}</td><td className="max-w-[260px] truncate px-2 py-2.5">{item._label}</td><td className="px-2 py-2.5 text-right font-semibold">{formatCurrency(item._amount)}</td></tr>)}</tbody></table></div></>}
      </Card>

      <Card className="border border-slate-200 bg-white">
        <div className="flex flex-wrap items-center justify-between gap-3"><div><CardTitle>Analyse personnalisée avec Mč</CardTitle><p className="mt-1 text-xs text-slate-500">L’assistante recevra les chiffres et les catégories de ce rapport pour aller plus loin.</p></div><Button onClick={askAssistant}><MessageCircle size={15}/> Analyser ce rapport</Button></div>
      </Card>
      {dialog}
    </div>
  );
}
