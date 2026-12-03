/* eslint-disable react/no-unescaped-entities */
'use client';

import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import {
  TrendingUp, TrendingDown, Wallet, Target, PiggyBank, ChevronRight, Calculator,
  CheckCircle2, AlertTriangle, Lightbulb, Info, Landmark, Calendar, ArrowUpRight, ArrowDownLeft, Plus
} from 'lucide-react';
import { PieChart, Pie, Cell, ResponsiveContainer, Tooltip } from 'recharts';
import { Card, CardTitle, CardValue } from '@/components/ui/Card';
import { DateRangePicker } from '@/components/layout/NativeDatePicker';
import { ProgressBar } from '@/components/ui/ProgressBar';
import { EmptyState } from '@/components/ui/EmptyState';
import { CategoryImage } from '@/components/ui/CategoryImage';
import { AssistantShortcut } from '@/components/ai/AssistantShortcut';
import { useIncomes } from '@/hooks/useIncomes';
import { Capacitor } from '@capacitor/core';
import { PataQuickCapture } from '@/lib/quickCapture/nativePlugin';
import { useExpenses } from '@/hooks/useExpenses';
import { useDebts } from '@/hooks/useDebts';
import { useGoals } from '@/hooks/useGoals';
import { useProfile } from '@/hooks/useProfile';
import { useAuth } from '@/hooks/useAuth';
import { useLanguage } from '@/context/LanguageContext';
import { useCustomCategories } from '@/hooks/useCustomCategories';
import { generateAdvice, adviceIconColor } from '@/lib/advisor';
import { formatCurrency, formatDate, resolveCategory, getFirstOfMonth, normalizeExpenseCategoryId } from '@/lib/utils';
import { buildFinancialSuggestions, FINANCIAL_RESOLUTIONS, getPeriodBounds, getPeriodKey } from '@/lib/financialPlanning';
import { translateText } from '@/lib/i18n/translations';
import { isIncomeCountedAsSource, sumAvailableIncomeBalances } from '@/lib/finance/incomeBalances.mjs';
import { usePersistentPageState } from '@/hooks/usePersistentPageState';

const getDashboardExpenseType = (expense) => ['consumption', 'project', 'savings', 'investment'].includes(expense?.expenseType)
  ? expense.expenseType : 'consumption';

const todayIso = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

const DASHBOARD_FEATURES = [
  {
    eyebrow: 'Planifier',
    title: 'Des budgets réutilisables',
    description: 'Prépare tes enveloppes, enregistre plusieurs modèles et réutilise-les selon tes besoins.',
    href: '/budgets',
    action: 'Voir mes budgets',
    mobileAction: 'Budgets',
    icon: PiggyBank,
    tone: 'bg-emerald-50 text-emerald-700',
  },
  {
    eyebrow: 'Épargner à ton rythme',
    title: 'Objectifs ou caisse libre',
    description: 'Épargne pour toi ou un proche, avec une cible, des règles facultatives ou sans échéance.',
    href: '/goals',
    action: 'Organiser mon épargne',
    mobileAction: 'Épargne',
    icon: Target,
    tone: 'bg-blue-50 text-blue-700',
  },
  {
    eyebrow: 'Être accompagné',
    title: 'Mč, ton assistante financière',
    description: 'Pose tes questions, comprends tes chiffres et demande des actions adaptées à ta situation.',
    href: '/reports',
    action: 'Explorer mes analyses',
    mobileAction: 'Analyser',
    icon: Lightbulb,
    tone: 'bg-violet-50 text-violet-700',
  },
  {
    eyebrow: 'Garder une trace',
    title: 'Des opérations détaillées',
    description: 'Consulte chaque dépense et chaque revenu avec les informations utiles que tu choisis d’ajouter.',
    href: '/expenses',
    action: 'Voir mes opérations',
    mobileAction: 'Opérations',
    icon: Landmark,
    tone: 'bg-amber-50 text-amber-800',
  },
];

const DASHBOARD_USAGE_LINKS = [
  { href: '/expenses', label: 'Dépenses', english: 'Expenses', description: 'Retrouver mes dépenses', descriptionEn: 'Review my expenses', icon: Wallet, tone: 'bg-rose-50 text-rose-700' },
  { href: '/income', label: 'Revenus', english: 'Income', description: 'Suivre mes revenus', descriptionEn: 'Review my income', icon: TrendingUp, tone: 'bg-emerald-50 text-emerald-700' },
  { href: '/budgets', label: 'Budgets', english: 'Budgets', description: 'Ajuster mes enveloppes', descriptionEn: 'Adjust my budgets', icon: PiggyBank, tone: 'bg-blue-50 text-blue-700' },
  { href: '/goals', label: 'Épargne', english: 'Savings', description: 'Suivre mon épargne', descriptionEn: 'Track my savings', icon: Target, tone: 'bg-violet-50 text-violet-700' },
  { href: '/debts', label: 'Dettes & prêts', english: 'Debts & loans', description: 'Voir mes remboursements', descriptionEn: 'Review repayments', icon: Landmark, tone: 'bg-amber-50 text-amber-800' },
  { href: '/bills', label: 'Factures', english: 'Bills', description: 'Suivre mes échéances', descriptionEn: 'Track due dates', icon: Calendar, tone: 'bg-sky-50 text-sky-700' },
  { href: '/cotisations', label: 'Cotisations', english: 'Contributions', description: 'Gérer mes groupes', descriptionEn: 'Manage my groups', icon: Wallet, tone: 'bg-teal-50 text-teal-700' },
  { href: '/wallet', label: 'Portefeuille', english: 'Wallet', description: 'Consulter mon portefeuille', descriptionEn: 'Check my wallet', icon: Wallet, tone: 'bg-lime-50 text-lime-700' },
  { href: '/reports', label: 'Rapports', english: 'Reports', description: 'Consulter mes analyses', descriptionEn: 'Review my reports', icon: Lightbulb, tone: 'bg-purple-50 text-purple-700' },
  { href: '/calculator', label: 'Calculatrice', english: 'Calculator', description: 'Faire un calcul indépendant', descriptionEn: 'Perform a standalone calculation', icon: Calculator, tone: 'bg-slate-100 text-slate-700' },
  { href: '/premium', label: 'Premium', english: 'Premium', description: 'Découvrir les automatismes', descriptionEn: 'Explore automation', icon: CheckCircle2, tone: 'bg-emerald-50 text-emerald-800' },
];

const DASHBOARD_DEFAULT_FAVORITES = ['/budgets', '/goals'];

const ADVICE_ICONS = { success: CheckCircle2, danger: AlertTriangle, warning: AlertTriangle, tip: Lightbulb, info: Info };

export default function DashboardPage() {
  // L'identité doit être lue avant d'initialiser les états persistés.
  const { user } = useAuth();
  const [customStart, setCustomStart] = usePersistentPageState('dashboard', 'customStart', getFirstOfMonth(), user?.uid);
  const [customEnd, setCustomEnd] = usePersistentPageState('dashboard', 'customEnd', todayIso(), user?.uid);
  const [showCustomPeriod, setShowCustomPeriod] = usePersistentPageState('dashboard', 'showCustomPeriod', false, user?.uid);
  const [activeFeature, setActiveFeature] = usePersistentPageState('dashboard', 'activeFeature', 0, user?.uid);
  const [frequentPages, setFrequentPages] = useState([]);
  const [dashboardView, setDashboardView] = usePersistentPageState('dashboard', 'view', 'all', user?.uid);
  const [financialTarget, setFinancialTarget] = useState(null);
  const [targetPeriodType, setTargetPeriodType] = useState('month');
  const [targetDraft, setTargetDraft] = useState({ incomeTarget: '', expenseLimit: '', debtLimit: '', loanGivenLimit: '', resolutions: [] });
  const [targetLoading, setTargetLoading] = useState(true);
  const [targetSaving, setTargetSaving] = useState(false);
  const [targetError, setTargetError] = useState('');
  const [targetSaved, setTargetSaved] = useState(false);
  const [targetCollapsed, setTargetCollapsed] = useState(true);
  const { language } = useLanguage();
  const isEnglish = language === 'en';
  const targetPeriodKey = getPeriodKey(targetPeriodType, new Date());
  const targetPeriodBounds = getPeriodBounds(targetPeriodType, targetPeriodKey);

  useEffect(() => {
    if (!user?.uid) { setFrequentPages([]); return undefined; }
    const storageKey = 'pata-page-visits:' + user.uid;
    const refresh = () => {
      try {
        const saved = JSON.parse(localStorage.getItem(storageKey) || '{}');
        const now = Date.now();
        const next = DASHBOARD_USAGE_LINKS
          .map((item) => {
            const count = Math.max(0, Number(saved[item.href]?.count) || 0);
            const lastVisitedAt = Math.max(0, Number(saved[item.href]?.lastVisitedAt) || 0);
            const daysSinceVisit = lastVisitedAt ? Math.max(0, (now - lastVisitedAt) / 86400000) : 365;
            const recencyScore = count / (1 + daysSinceVisit / 21);
            return { ...item, count, lastVisitedAt, recencyScore };
          })
          .filter((item) => item.count >= 2)
          .sort((a, b) => b.recencyScore - a.recencyScore || b.lastVisitedAt - a.lastVisitedAt)
          .slice(0, 3);
        setFrequentPages(next);
      } catch {
        setFrequentPages([]);
      }
    };
    refresh();
    window.addEventListener('pata:page-usage-updated', refresh);
    window.addEventListener('storage', refresh);
    return () => {
      window.removeEventListener('pata:page-usage-updated', refresh);
      window.removeEventListener('storage', refresh);
    };
  }, [user?.uid]);

  useEffect(() => {
    if (!user?.uid) {
      return undefined;
    }
    try {
      const savedView = localStorage.getItem('pata-dashboard-view:' + user.uid);
      if (['all', 'goals', 'spending', 'assistant'].includes(savedView)) setDashboardView(savedView);
    } catch {
      // L'accueil reste utilisable sans stockage local.
    }
  }, [user?.uid]);

  useEffect(() => {
    let active = true;
    if (!user) {
      setFinancialTarget(null);
      setTargetDraft({ incomeTarget: '', expenseLimit: '', debtLimit: '', loanGivenLimit: '', resolutions: [] });
      setTargetLoading(false);
      return undefined;
    }
    setTargetLoading(true);
    const query = '?periodType=' + encodeURIComponent(targetPeriodType) + '&periodKey=' + encodeURIComponent(targetPeriodKey);
    user.getIdToken().then((token) => fetch('/api/financial-targets' + query, {
      headers: { Authorization: 'Bearer ' + token },
    })).then(async (response) => {
      const data = await response.json().catch(() => ({}));
      if (!response.ok || !data.success) throw new Error(data.error || 'Impossible de charger les objectifs.');
      if (!active) return;
      const target = data.target || null;
      setFinancialTarget(target);
      setTargetCollapsed(true);
      setTargetDraft({
        incomeTarget: target?.incomeTarget == null ? '' : String(target.incomeTarget),
        expenseLimit: target?.expenseLimit == null ? '' : String(target.expenseLimit),
        debtLimit: target?.debtLimit == null ? '' : String(target.debtLimit),
        loanGivenLimit: target?.loanGivenLimit == null ? '' : String(target.loanGivenLimit),
        resolutions: Array.isArray(target?.resolutions) ? target.resolutions : [],
      });
      setTargetError('');
    }).catch((error) => {
      if (active) setTargetError(error.message || 'Impossible de charger les objectifs financiers.');
    }).finally(() => {
      if (active) setTargetLoading(false);
    });
    return () => { active = false; };
  }, [user, targetPeriodType, targetPeriodKey]);

  const personalizedQuickLinks = useMemo(() => {
    const visited = frequentPages.filter((item) => item.href !== '/expenses' && item.href !== '/income');
    const selected = [...visited, ...DASHBOARD_DEFAULT_FAVORITES
      .map((href) => DASHBOARD_USAGE_LINKS.find((item) => item.href === href))
      .filter(Boolean)]
      .filter((item, index, all) => all.findIndex((candidate) => candidate.href === item.href) === index)
      .slice(0, 2);
    return selected;
  }, [frequentPages]);

  const hasFrequentDestinations = personalizedQuickLinks.some((item) => frequentPages.some((visited) => visited.href === item.href));

  const dashboardQuickActions = useMemo(() => [
    {
      href: '/expenses?new=1',
      label: isEnglish ? 'Add an expense' : 'Ajouter une dépense',
      description: isEnglish ? 'Record money out' : 'Enregistrer une sortie',
      icon: ArrowUpRight,
      tone: 'bg-rose-50 text-rose-700',
    },
    {
      href: '/income?new=1',
      label: isEnglish ? 'Add income' : 'Ajouter un revenu',
      description: isEnglish ? 'Record money in' : 'Enregistrer une entrée',
      icon: ArrowDownLeft,
      tone: 'bg-emerald-50 text-emerald-700',
    },
    ...personalizedQuickLinks.map((item) => ({
      href: item.href,
      label: isEnglish ? item.english : item.label,
      description: isEnglish ? item.descriptionEn : item.description,
      icon: item.icon,
      tone: item.tone,
    })),
  ], [personalizedQuickLinks, isEnglish]);

  const changeDashboardView = (nextView) => {
    setDashboardView(nextView);
    if (!user?.uid) return;
    try {
      localStorage.setItem('pata-dashboard-view:' + user.uid, nextView);
    } catch {
      // Le choix reste actif pendant la session.
    }
  };

  const startDate = showCustomPeriod ? customStart : getFirstOfMonth();
  const endDate = showCustomPeriod ? customEnd : todayIso();

  const dashboardDateWindow = (() => {
    const start = new Date(startDate + 'T12:00:00');
    const end = new Date(endDate + 'T12:00:00');
    const previousEnd = new Date(start.getTime() - 86400000);
    const previousStart = new Date(previousEnd.getTime() - Math.max(0, end.getTime() - start.getTime()));
    const targetStart = new Date(String(targetPeriodBounds.start || startDate) + 'T12:00:00');
    const targetEnd = new Date(String(targetPeriodBounds.end || endDate) + 'T12:00:00');
    const earliest = new Date(Math.min(previousStart.getTime(), targetStart.getTime()));
    const latest = new Date(Math.max(end.getTime(), targetEnd.getTime()));
    const key = (date) => date.getFullYear() + '-' + String(date.getMonth() + 1).padStart(2, '0') + '-' + String(date.getDate()).padStart(2, '0');
    return { start: key(earliest), end: key(latest) };
  })();

  const { incomes, loading: incomesLoading, balancesReady } = useIncomes();
  const { expenses, loading: expensesLoading } = useExpenses({ startDate: dashboardDateWindow.start, endDate: dashboardDateWindow.end, limit: 1000 });
  const { debts } = useDebts();
  const { goals } = useGoals();
  const { profile } = useProfile();
  const { customCategories } = useCustomCategories('expense');
  const confirmedIncomes = useMemo(() => incomes.filter((income) => income.offlinePending !== true), [incomes]);
  const confirmedExpenses = useMemo(() => expenses.filter((expense) => expense.offlinePending !== true), [expenses]);
  const hasFinancialActivity = incomes.length > 0 || expenses.length > 0 || goals.length > 0 || debts.length > 0;



  const targetSuggestions = useMemo(() => buildFinancialSuggestions({
    periodType: targetPeriodType, periodKey: targetPeriodKey, incomes: confirmedIncomes, expenses: confirmedExpenses, debts,
  }), [targetPeriodType, targetPeriodKey, confirmedIncomes, confirmedExpenses, expenses, debts]);
  const actualTargetPeriod = useMemo(() => {
    const inRange = (item) => item.date >= targetPeriodBounds.start && item.date <= targetPeriodBounds.end;
    const ordinaryIncomes = confirmedIncomes.filter((item) => inRange(item) && isIncomeCountedAsSource(item));
    const expensesInPeriod = confirmedExpenses.filter((item) => inRange(item));
    return {
      income: ordinaryIncomes.reduce((sum, item) => sum + (Number(item.amount) || 0), 0),
      expense: expensesInPeriod.filter((item) => item.neutralFlow !== true
        && item.flowType !== 'loan_given' && item.flowType !== 'repayment'
        && ['consumption', undefined].includes(item.expenseType)
        && !['loan_given', 'debt_repayment'].includes(item.categoryId))
        .reduce((sum, item) => sum + (Number(item.amount) || 0), 0),
      borrowed: confirmedIncomes.filter((item) => inRange(item)
        && (item.flowType === 'debt_borrowed' || item.categoryId === 'debt_borrowed'))
        .reduce((sum, item) => sum + (Number(item.amount) || 0), 0),
      granted: expensesInPeriod.filter((item) => item.flowType === 'loan_given' || item.categoryId === 'loan_given')
        .reduce((sum, item) => sum + (Number(item.amount) || 0), 0),
    };
  }, [confirmedIncomes, confirmedExpenses, targetPeriodBounds]);

  const userName = useMemo(() => {
    const raw = profile?.displayName?.trim();
    return raw ? raw.split(' ')[0] : 'toi';
  }, [profile]);

  const { prevStartDate, prevEndDate } = useMemo(() => {
    const start = new Date(startDate);
    const end = new Date(endDate);
    const durationMs = end.getTime() - start.getTime();
    const prevEnd = new Date(start.getTime() - 86400000);
    const prevStart = new Date(prevEnd.getTime() - durationMs);
    return {
      prevStartDate: prevStart.toISOString().slice(0, 10),
      prevEndDate: prevEnd.toISOString().slice(0, 10),
    };
  }, [startDate, endDate]);

  const periodExpenses = useMemo(
    () => confirmedExpenses.filter((e) => e.date >= startDate && e.date <= endDate),
    [confirmedExpenses, startDate, endDate]
  );
  const prevExpenses = useMemo(
    () => confirmedExpenses.filter((e) => e.date >= prevStartDate && e.date <= prevEndDate),
    [confirmedExpenses, prevStartDate, prevEndDate]
  );
  const periodIncomes = useMemo(
    () => confirmedIncomes.filter((i) => i.date >= startDate && i.date <= endDate),
    [confirmedIncomes, startDate, endDate]
  );
  const prevIncomes = useMemo(
    () => confirmedIncomes.filter((i) => i.date >= prevStartDate && i.date <= prevEndDate),
    [confirmedIncomes, prevStartDate, prevEndDate]
  );
  const periodBorrowedTotal = useMemo(
    () => periodIncomes.filter((item) => item.flowType === 'debt_borrowed' || item.categoryId === 'debt_borrowed')
      .reduce((sum, item) => sum + (Number(item.amount) || 0), 0),
    [periodIncomes]
  );
  const previousBorrowedTotal = useMemo(
    () => prevIncomes.filter((item) => item.flowType === 'debt_borrowed' || item.categoryId === 'debt_borrowed')
      .reduce((sum, item) => sum + (Number(item.amount) || 0), 0),
    [prevIncomes]
  );

  // Reprendre strictement les sources et les soldes vérifiés de la page Revenus.
  // Les statistiques d'entrées/sorties restent propres à la période sélectionnée,
  // mais le disponible n'est plus recalculé par une soustraction globale.
  const periodIncomeSources = useMemo(() => periodIncomes.filter((income) =>
    isIncomeCountedAsSource(income)
    && !income.cashPocket
    && income.flowType !== 'repayment_received'
    && income.categoryId !== 'debt_repayment_received'
  ), [periodIncomes]);
  const periodIncomeTotal = periodIncomeSources.reduce((sum, income) => sum + (Number(income.amount) || 0), 0);
  const periodExpenseTotal = periodExpenses.filter((expense) => !expense.neutralFlow).reduce((sum, expense) => sum + (Number(expense.amount) || 0), 0);
  const totalIncome = periodIncomeTotal;
  const totalExpense = periodExpenseTotal;
  const globalBalance = sumAvailableIncomeBalances(periodIncomeSources, balancesReady);
  const widgetDebtBalances = useMemo(() => debts.reduce((totals, debt) => {
    if (!['active', 'partial', 'late'].includes(debt.status) || Number(debt.remaining) <= 0) return totals;
    if (debt.type === 'owed_to_me') totals.receivable += Number(debt.remaining) || 0;
    if (debt.type === 'i_owe') totals.payable += Number(debt.remaining) || 0;
    return totals;
  }, { receivable: 0, payable: 0 }), [debts]);
  useEffect(() => {
    if (!Capacitor.isNativePlatform() || incomesLoading || expensesLoading || !balancesReady) return undefined;
    let active = true;
    const updateMonthWidget = async () => {
      try {
        const widgetState = await PataQuickCapture.isFinanceWidgetInstalled();
        if (widgetState?.installed !== true) return;
        const today = todayIso();
        const monthKey = today.slice(0, 7);
        const monthStart = monthKey + '-01';
        let incomeTotal = totalIncome;
        let expenseTotal = totalExpense;
        const premiumDate = profile?.premiumUntil?.toDate ? profile.premiumUntil.toDate() : new Date(profile?.premiumUntil || 0);
        const premiumActive = Number.isFinite(premiumDate.getTime()) && premiumDate > new Date();
        if (!premiumActive) {
          await PataQuickCapture.clearFinanceWidget();
          return;
        }
        if (startDate !== monthStart || endDate !== today) {
          const token = await user.getIdToken();
          const response = await fetch('/api/finance/global-summary?startDate=' + monthStart + '&endDate=' + today + '&excludeNeutral=true', {
            headers: { Authorization: 'Bearer ' + token },
          });
          const summary = await response.json().catch(() => ({}));
          if (!response.ok || !summary.success) throw new Error(summary.error || 'Résumé mensuel indisponible.');
          incomeTotal = Number(summary.totalIncome) || 0;
          expenseTotal = Number(summary.totalExpense) || 0;
        }
        if (!active) return;
        await PataQuickCapture.updateFinanceWidget({
          incomeTotal: Math.round(incomeTotal),
          expenseTotal: Math.round(expenseTotal),
          receivableTotal: Math.round(widgetDebtBalances.receivable),
          payableTotal: Math.round(widgetDebtBalances.payable),
          monthKey,
          uid: user.uid,
        });
      } catch (error) {
        console.warn('[PATA FINANCE WIDGET]', error?.message || error);
      }
    };
    void updateMonthWidget();
    return () => { active = false; };
  }, [totalIncome, totalExpense, widgetDebtBalances, startDate, endDate, incomesLoading, expensesLoading, balancesReady, profile?.premiumUntil, user]);
  const periodTypeTotals = periodExpenses.filter((expense) => !expense.neutralFlow).reduce((totals, expense) => {
    totals[getDashboardExpenseType(expense)] += Number(expense.amount) || 0;
    return totals;
  }, { consumption: 0, project: 0, savings: 0, investment: 0 });
  const periodConsumptionExpenses = useMemo(() => periodExpenses.filter((expense) => !expense.neutralFlow && getDashboardExpenseType(expense) === 'consumption'), [periodExpenses]);
  const previousConsumptionExpenses = useMemo(() => prevExpenses.filter((expense) => !expense.neutralFlow && getDashboardExpenseType(expense) === 'consumption'), [prevExpenses]);
  const incomeById = useMemo(() => new Map(confirmedIncomes.map((income) => [income.id, income])), [confirmedIncomes]);
  const previousIncomeSpend = useMemo(() => periodExpenses.reduce((sum, expense) => {
    const source = incomeById.get(expense.incomeSourceId);
    const isOrdinaryIncome = source && isIncomeCountedAsSource(source);
    return isOrdinaryIncome && String(source.date || source.month || '').slice(0, 10) < startDate
      ? sum + (Number(expense.amount) || 0) : sum;
  }, 0), [periodExpenses, incomeById, startDate]);
  const prevTotalIncome = prevIncomes.filter(isIncomeCountedAsSource).reduce((s, i) => s + (i.amount || 0), 0);
  const prevTotalExpense = prevExpenses.filter((expense) => !expense.neutralFlow).reduce((s, e) => s + (e.amount || 0), 0);

  const byCategory = useMemo(() => {
    const map = {};
    periodConsumptionExpenses.forEach((e) => {
      const categoryId = normalizeExpenseCategoryId(e.categoryId);
      map[categoryId] = (map[categoryId] || 0) + (e.amount || 0);
    });
    return Object.entries(map)
      .map(([id, value]) => {
        const cat = resolveCategory(id, 'expense', customCategories);
        return { id, name: cat?.label || id, value, color: cat?.color || '#94a3b8' };
      })
      .sort((a, b) => b.value - a.value);
  }, [periodConsumptionExpenses, customCategories]);

  const activePeriodTarget = targetPeriodBounds.start === startDate && targetPeriodBounds.end === endDate ? financialTarget : null;
  const advices = useMemo(
    () => generateAdvice({
      language,
      expenses: periodConsumptionExpenses,
      previousExpenses: previousConsumptionExpenses,
      totalIncome: periodIncomeTotal,
      previousIncome: prevTotalIncome,
      previousIncomeSpend,
      incomeTarget: Number(activePeriodTarget?.incomeTarget) || 0,
      expenseLimit: Number(activePeriodTarget?.expenseLimit) || 0,
      debtLimit: Number(activePeriodTarget?.debtLimit) || 0,
      borrowedDebtTotal: periodBorrowedTotal,
      previousBorrowedDebtTotal: previousBorrowedTotal,
      openDebtBalance: debts.filter((debt) => debt.type === 'i_owe' && ['active', 'partial', 'late'].includes(debt.status)).reduce((sum, debt) => sum + (Number(debt.remaining) || 0), 0),
      openReceivableBalance: debts.filter((debt) => debt.type === 'owed_to_me' && ['active', 'partial', 'late'].includes(debt.status)).reduce((sum, debt) => sum + (Number(debt.remaining) || 0), 0),
      goals,
      customCategories,
      userName,
    }),
    [periodConsumptionExpenses, previousConsumptionExpenses, periodIncomeTotal, prevTotalIncome, previousIncomeSpend, goals, customCategories, userName, activePeriodTarget, periodBorrowedTotal, previousBorrowedTotal, debts, language]
  );

  const topExpenses = useMemo(() => {
    return periodExpenses.filter((expense) => !expense.neutralFlow).sort((a, b) => b.amount - a.amount).slice(0, 5);
  }, [periodExpenses]);

  const openDebts = debts.filter((debt) => ['active', 'partial', 'late'].includes(debt.status) && Number(debt.remaining) > 0);
  const receivables = openDebts.filter((debt) => debt.type === 'owed_to_me');
  const payables = openDebts.filter((debt) => debt.type === 'i_owe');
  const receivableTotal = receivables.reduce((sum, debt) => sum + (Number(debt.remaining) || 0), 0);
  const payableTotal = payables.reduce((sum, debt) => sum + (Number(debt.remaining) || 0), 0);

  const saveFinancialTargets = async () => {
    if (!user || targetSaving) return;
    const fields = ['incomeTarget', 'expenseLimit', 'debtLimit', 'loanGivenLimit'];
    const payload = { periodType: targetPeriodType, periodKey: targetPeriodKey };
    let hasValue = Array.isArray(targetDraft.resolutions) && targetDraft.resolutions.length > 0;
    for (const field of fields) {
      const raw = String(targetDraft[field] ?? '').trim();
      if (!raw) { payload[field] = null; continue; }
      const amount = Number(raw);
      if (!Number.isSafeInteger(amount) || amount < 0 || amount > 1000000000) {
        setTargetError('Saisis des montants entiers positifs ou nuls en FCFA.');
        return;
      }
      payload[field] = amount;
      hasValue = true;
    }
    if (!hasValue) {
      setTargetError('Saisis au moins un objectif ou une résolution pour ce mois.');
      return;
    }
    payload.resolutions = Array.isArray(targetDraft.resolutions) ? targetDraft.resolutions : [];
    setTargetSaving(true);
    setTargetError('');
    setTargetSaved(false);
    try {
      const token = await user.getIdToken();
      const response = await fetch('/api/financial-targets', {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok || !data.success) throw new Error(data.error || 'Impossible d’enregistrer les objectifs.');
      setFinancialTarget({
        periodType: targetPeriodType,
        periodKey: targetPeriodKey,
        ...Object.fromEntries(fields.map((field) => [field, payload[field] == null ? undefined : payload[field]])),
        resolutions: payload.resolutions,
      });
      setTargetSaved(true);
      setTargetCollapsed(true);
    } catch (error) {
      setTargetError(error.message || 'Impossible d’enregistrer les objectifs.');
    } finally {
      setTargetSaving(false);
    }
  };

  const expenseChange = prevTotalExpense > 0 ? ((periodExpenseTotal - prevTotalExpense) / prevTotalExpense) * 100 : null;
  const incomeChange = prevTotalIncome > 0 ? ((periodIncomeTotal - prevTotalIncome) / prevTotalIncome) * 100 : null;

  return (
    <div className="space-y-6">
      <section className="pata-dashboard-hero relative overflow-hidden rounded-[28px] bg-gradient-to-br from-[#075b43] via-[#08674b] to-[#0c8060] p-5 text-white shadow-lg shadow-emerald-950/10 sm:p-7">
        <div className="pointer-events-none absolute -right-12 -top-16 h-56 w-56 rounded-full border-[28px] border-white/5" />
        <div className="pointer-events-none absolute -bottom-20 right-24 h-40 w-40 rounded-full border-[20px] border-white/5" />
        <div className="relative flex flex-wrap items-start justify-between gap-4">
          <div><p className="text-xs font-semibold tracking-wide text-emerald-100">TON ESPACE FINANCIER</p><h1 className="mt-2 text-xl font-bold tracking-tight sm:text-2xl">Bonjour {userName}</h1><p className="mt-1 max-w-sm text-xs leading-5 text-emerald-100 sm:text-sm">{hasFinancialActivity ? (isEnglish ? 'Your key financial information, clear and easy to find.' : 'Tes repères financiers importants, faciles à retrouver.') : (isEnglish ? 'Start with one operation. Pata will help you organise the next steps.' : 'Commence par une opération. Pata t’aidera à organiser la suite.')}</p><p className="mt-2 text-[10px] font-medium text-emerald-100">Période comptée : {formatDate(startDate)} → {formatDate(endDate)}</p></div>
          <div className="flex flex-wrap items-center gap-2">
            <AssistantShortcut label="Conseil personnalisé" prompt={`Fais un bilan de ma situation financière Pata uniquement pour la période du ${startDate} au ${endDate} inclus. Calcule les revenus et dépenses en ne prenant aucune opération antérieure au ${startDate} ni postérieure au ${endDate}. Explique les points forts, les risques et trois actions prioritaires adaptées à cette période. Ne mélange jamais ce bilan avec les mois précédents et ne modifie aucune donnée.`} promptEn={`Review my Pata financial situation only for the period from ${startDate} through ${endDate}, inclusive. Count no income or expense dated before ${startDate} or after ${endDate}. Explain strengths, risks and three practical priorities for this period. Never mix this with previous months and do not change any data.`} />
            <Link href="/reports" className="inline-flex min-h-9 items-center gap-1.5 rounded-xl border border-white/20 bg-white/10 px-3 text-xs font-semibold text-white transition hover:bg-white/15">Voir mon bilan <ChevronRight size={14}/></Link>
          </div>
        </div>
        <div className="relative mt-4 grid grid-cols-3 gap-2 border-t border-white/15 pt-3">
          <div className="min-w-0 rounded-xl border border-white/15 bg-white/10 px-2.5 py-2.5 sm:px-3">
            <p className="truncate text-[10px] font-medium text-emerald-100 sm:text-[11px]">Entrées de la période</p>
            <p className="mt-1 break-words text-sm font-bold leading-tight tracking-tight sm:text-xl">{formatCurrency(periodIncomeTotal)}</p>
          </div>
          <div className="min-w-0 rounded-xl border border-white/15 bg-white/10 px-2.5 py-2.5 sm:px-3">
            <p className="truncate text-[10px] font-medium text-emerald-100 sm:text-[11px]">Sorties de la période</p>
            <p className="mt-1 break-words text-sm font-bold leading-tight tracking-tight sm:text-xl">{formatCurrency(periodExpenseTotal)}</p>
          </div>
          <div className="min-w-0 rounded-xl border border-white/20 bg-white/15 px-2.5 py-2.5 sm:px-3">
            <p className="truncate text-[10px] font-semibold text-white sm:text-[11px]">Disponible (dettes incluses)</p>
            <p className="mt-1 break-words text-sm font-bold leading-tight tracking-tight sm:text-xl">{globalBalance == null ? '—' : formatCurrency(globalBalance)}</p>
          </div>
        </div>
      </section>
      <section data-pata-tour="dashboard-overview">
        <div className="mb-3 flex items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-bold text-slate-900">{hasFrequentDestinations ? (isEnglish ? 'Your usual spaces' : 'Tes espaces habituels') : (hasFinancialActivity ? (isEnglish ? 'Quick actions' : 'Actions rapides') : (isEnglish ? 'Start here' : 'Commencer ici'))}</h2>
            <p className="mt-0.5 text-[10px] text-slate-400">{hasFrequentDestinations ? (isEnglish ? 'Shortcuts adapt to the pages you visit most.' : 'Tes raccourcis suivent les rubriques que tu consultes le plus.') : (hasFinancialActivity ? (isEnglish ? 'The essentials, one tap away.' : 'Les actions essentielles, en un toucher.') : (isEnglish ? 'Add your first operation to get started.' : 'Enregistre ta première opération pour commencer.'))}</p>
          </div>
          {hasFrequentDestinations && <span className="shrink-0 rounded-full bg-brand-50 px-2.5 py-1 text-[9px] font-bold text-brand-700">{isEnglish ? 'For you' : 'Pour toi'}</span>}
        </div>
        <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
          {dashboardQuickActions.map((item) => {
            const Icon = item.icon;
            return (
              <Link key={item.href} href={item.href} className="pata-dashboard-quick-link group flex min-h-[94px] min-w-0 flex-col justify-between rounded-2xl border border-slate-200 bg-white p-3 shadow-[0_2px_10px_rgba(7,91,67,.035)] transition hover:-translate-y-0.5 hover:border-brand-200 hover:shadow-md active:scale-[0.98] sm:min-h-[102px] sm:p-3.5">
                <span className={'flex h-9 w-9 items-center justify-center rounded-xl ' + item.tone}><Icon size={18}/></span>
                <span className="min-w-0">
                  <strong className="block truncate text-[11px] font-bold text-slate-900 sm:text-xs">{item.label}</strong>
                  <span className="mt-0.5 block truncate text-[9px] text-slate-500 sm:text-[10px]">{item.description}</span>
                </span>
              </Link>
            );
          })}
        </div>
      </section>
      {openDebts.length > 0 && (
        <Link href="/debts" className="group flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-200 bg-white px-4 py-3.5 shadow-[0_2px_10px_rgba(7,91,67,.035)] transition hover:border-brand-200 hover:shadow-sm">
          <div className="flex min-w-0 items-center gap-3">
            <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-brand-50 text-brand-700"><Landmark size={19}/></span>
            <div className="min-w-0">
              <p className="text-sm font-bold text-slate-900">{isEnglish ? 'Debts and receivables' : 'Dettes et créances'}</p>
              <p className="mt-0.5 text-[10px] text-slate-500">{openDebts.length} {isEnglish ? 'active item(s)' : 'opération(s) en cours'}</p>
            </div>
          </div>
          <div className="flex items-center gap-4">
            <div className="text-right"><p className="text-[9px] font-medium text-slate-500">{isEnglish ? 'Owed to you' : 'On me doit'}</p><p className="text-sm font-extrabold text-emerald-700">{formatCurrency(receivableTotal)}</p></div>
            <div className="text-right"><p className="text-[9px] font-medium text-slate-500">{isEnglish ? 'You owe' : 'Je dois'}</p><p className="text-sm font-extrabold text-amber-700">{formatCurrency(payableTotal)}</p></div>
            <ChevronRight size={16} className="text-slate-400 transition group-hover:translate-x-0.5"/>
          </div>
        </Link>
      )}
      <nav aria-label={isEnglish ? 'Dashboard sections' : 'Rubriques du tableau de bord'} className="-mx-1 overflow-x-auto pb-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
        <div className="flex min-w-max gap-2 px-1" role="tablist">
          {[
            ['all', isEnglish ? 'All' : 'Tout'],
            ['goals', isEnglish ? 'Financial goals' : 'Objectifs financiers'],
            ['spending', isEnglish ? 'Top spending' : 'Dépenses principales'],
            ['assistant', isEnglish ? 'Assistant advice' : 'Conseils de Mč'],
          ].map(([value, label]) => (
            <button key={value} type="button" role="tab" aria-selected={dashboardView === value}
              onClick={() => changeDashboardView(value)}
              className={'min-h-10 shrink-0 rounded-xl border px-3.5 text-xs font-semibold transition ' + (dashboardView === value ? 'border-brand-700 bg-brand-700 text-white shadow-sm' : 'border-slate-200 bg-white text-slate-600 hover:border-brand-200 hover:bg-brand-50 hover:text-brand-800')}>
              {label}
            </button>
          ))}
        </div>
      </nav>
      {(dashboardView === 'all' || dashboardView === 'goals') && (
      <section className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:p-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div><h2 className="text-sm font-bold text-slate-900">Mes objectifs financiers</h2><p className="mt-1 text-xs text-slate-500">Pata étudie tes opérations et te propose des repères réalistes. Tu peux les accepter, les modifier ou choisir les tiens.</p></div>
          <div className="flex items-center gap-2">
            {targetSaved && <span className="text-xs font-semibold text-emerald-700">Enregistré</span>}
            <button type="button" onClick={() => setTargetCollapsed((value) => !value)} className="min-h-9 rounded-lg border border-slate-200 bg-white px-3 text-xs font-semibold text-slate-700 hover:bg-slate-50">
              {targetCollapsed ? (isEnglish ? 'Set up' : 'Configurer') : (isEnglish ? 'Hide details' : 'Masquer')}
            </button>
          </div>
        </div>
        {targetCollapsed && (
          <p className="mt-3 rounded-xl bg-brand-50/70 px-3 py-2.5 text-xs leading-5 text-slate-600">
            {financialTarget
              ? (isEnglish ? 'Your financial guide is saved. Open it whenever you want to adjust your targets or resolutions.' : 'Tes repères financiers sont enregistrés. Tu peux les ajuster quand ta situation évolue.')
              : (isEnglish ? 'Set one simple target or resolution. Pata will use it to make your financial guidance more relevant.' : 'Définis un repère simple ou une résolution. Pata s’en servira pour mieux adapter ses conseils à ta situation.')}
          </p>
        )}
        <div hidden={targetCollapsed}>
        <div className="mt-4 flex flex-wrap gap-2">
          {[
            ['day', 'Aujourd’hui'],
            ['week', 'Cette semaine'],
            ['month', 'Ce mois'],
          ].map(([value, label]) => <button key={value} type="button" onClick={() => { setTargetPeriodType(value); setTargetSaved(false); }} className={'rounded-lg px-3 py-2 text-xs font-semibold ' + (targetPeriodType === value ? 'bg-brand-700 text-white' : 'bg-slate-100 text-slate-700 hover:bg-slate-200')}>{label}</button>)}
        </div>
        <p className="mt-2 text-xs text-slate-500">{targetPeriodType === 'day' ? 'Objectifs pour la journée' : targetPeriodType === 'week' ? 'Objectifs pour la semaine' : 'Objectifs pour le mois'} · {targetPeriodBounds.start} au {targetPeriodBounds.end}</p>
        {targetLoading ? <p className="mt-4 text-xs text-slate-500">Chargement de tes repères…</p> : <>
          <div className="mt-4 rounded-xl border border-brand-100 bg-brand-50/50 p-3">
            <div className="flex flex-wrap items-center justify-between gap-2"><div><p className="text-sm font-bold text-slate-800">Propositions personnalisées de Pata</p><p className="mt-1 text-xs text-slate-600">Calculées à partir de tes revenus, dépenses et mouvements de prêts/dettes des 90 derniers jours.</p></div><button type="button" onClick={() => {
              setTargetDraft({
                incomeTarget: targetSuggestions.incomeTarget == null ? '' : String(targetSuggestions.incomeTarget),
                expenseLimit: targetSuggestions.expenseLimit == null ? '' : String(targetSuggestions.expenseLimit),
                debtLimit: String(targetSuggestions.debtLimit ?? 0),
                loanGivenLimit: targetSuggestions.loanGivenLimit == null ? '' : String(targetSuggestions.loanGivenLimit),
                resolutions: targetSuggestions.resolutions,
              }); setTargetSaved(false); setTargetError('');
            }} className="min-h-9 rounded-lg bg-white px-3 text-xs font-bold text-brand-800 shadow-sm hover:bg-brand-100">Utiliser ces propositions</button></div>
            {targetSuggestions.history.incomeCount || targetSuggestions.history.expenseCount ? <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4">
              <div className="rounded-lg bg-white p-2"><p className="text-[10px] text-slate-500">Revenu mensuel moyen</p><p className="mt-1 text-sm font-bold text-slate-900">{formatCurrency(targetSuggestions.history.averageMonthlyIncome)}</p></div>
              <div className="rounded-lg bg-white p-2"><p className="text-[10px] text-slate-500">Dépenses courantes moyennes</p><p className="mt-1 text-sm font-bold text-slate-900">{formatCurrency(targetSuggestions.history.averageMonthlyExpense)}</p></div>
              <div className="rounded-lg bg-white p-2"><p className="text-[10px] text-slate-500">Emprunts mensuels moyens</p><p className="mt-1 text-sm font-bold text-slate-900">{formatCurrency(targetSuggestions.history.averageMonthlyBorrowed)}</p></div>
              <div className="rounded-lg bg-white p-2"><p className="text-[10px] text-slate-500">Prêts accordés moyens</p><p className="mt-1 text-sm font-bold text-slate-900">{formatCurrency(targetSuggestions.history.averageMonthlyGrantedLoans)}</p></div>
            </div> : <p className="mt-3 text-xs text-slate-600">Il manque encore assez d’opérations pour calculer des montants personnalisés. Tu peux commencer avec tes propres montants ; Pata affinera ses propositions au fil de ton utilisation.</p>}
            {targetSuggestions.topCategories.length > 0 && <p className="mt-2 text-xs text-slate-600">Catégories les plus présentes : {targetSuggestions.topCategories.map((item) => translateText(item.label, language) + ' (' + formatCurrency(item.amount) + (isEnglish ? '/month)' : '/mois)')).join(' · ')}.</p>}
          </div>
          <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2">
            {[
              ['incomeTarget', 'Objectif de revenus'],
              ['expenseLimit', 'Plafond des dépenses courantes'],
              ['debtLimit', 'Plafond des nouvelles dettes contractées'],
              ['loanGivenLimit', 'Plafond des prêts accordés aux autres'],
            ].map(([field, label]) => <label key={field} className="block text-xs font-semibold text-slate-600">{label} (FCFA)
              <input type="number" min="0" step="1" inputMode="numeric" value={targetDraft[field]} onChange={(event) => { setTargetDraft((value) => ({ ...value, [field]: event.target.value })); setTargetSaved(false); }} placeholder="Montant à définir" className="mt-1.5 h-11 w-full rounded-xl border border-slate-200 bg-white px-3 text-sm font-medium text-slate-900"/>
            </label>)}
          </div>
          <div className="mt-4">
            <p className="text-xs font-bold text-slate-700">Mes résolutions suivies par Pata</p>
            <p className="mt-1 text-[11px] text-slate-500">Coche les engagements que tu choisis. Pata te les rappellera au bon moment, sans t’empêcher de décider.</p>
            <div className="mt-2 grid gap-2 sm:grid-cols-2">
              {FINANCIAL_RESOLUTIONS.map((item) => <label key={item.id} className="flex cursor-pointer items-start gap-2 rounded-lg border border-slate-200 bg-white p-2.5">
                <input type="checkbox" checked={targetDraft.resolutions.includes(item.id)} onChange={(event) => {
                  setTargetDraft((value) => ({ ...value, resolutions: event.target.checked ? [...value.resolutions, item.id] : value.resolutions.filter((id) => id !== item.id) })); setTargetSaved(false);
                }} className="mt-0.5 h-4 w-4 rounded border-slate-300 text-brand-700"/>
                <span><strong className="block text-xs text-slate-800">{translateText(item.label, language)}</strong><span className="mt-0.5 block text-[10px] leading-4 text-slate-500">{translateText(item.description, language)}</span></span>
              </label>)}
            </div>
          </div>
          <div className="mt-4 grid grid-cols-2 gap-2 sm:grid-cols-4">
            <div className="rounded-lg bg-slate-50 p-2"><p className="text-[10px] text-slate-500">Revenus réalisés</p><p className="mt-1 text-sm font-bold">{formatCurrency(actualTargetPeriod.income)}</p></div>
            <div className="rounded-lg bg-slate-50 p-2"><p className="text-[10px] text-slate-500">Dépenses courantes</p><p className="mt-1 text-sm font-bold">{formatCurrency(actualTargetPeriod.expense)}</p></div>
            <div className="rounded-lg bg-slate-50 p-2"><p className="text-[10px] text-slate-500">Dettes contractées</p><p className="mt-1 text-sm font-bold">{formatCurrency(actualTargetPeriod.borrowed)}</p></div>
            <div className="rounded-lg bg-slate-50 p-2"><p className="text-[10px] text-slate-500">Prêts accordés</p><p className="mt-1 text-sm font-bold">{formatCurrency(actualTargetPeriod.granted)}</p></div>
          </div>
          {targetError && <p role="alert" className="mt-3 text-xs text-red-600">{targetError}</p>}
          <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
            <button type="button" onClick={() => {
              const prompt = isEnglish
                ? `Analyze my financial goals for ${targetPeriodType} (${targetPeriodBounds.start} to ${targetPeriodBounds.end}). Last 90 days: average monthly income ${targetSuggestions.history.averageMonthlyIncome} XAF, average everyday expenses ${targetSuggestions.history.averageMonthlyExpense} XAF, average monthly borrowing ${targetSuggestions.history.averageMonthlyBorrowed} XAF, and average monthly loans given ${targetSuggestions.history.averageMonthlyGrantedLoans} XAF. Main categories: ${targetSuggestions.topCategories.map((item) => translateText(item.label, 'en') + ' ' + item.amount + ' XAF/month').join(', ')}. My chosen targets: income ${targetDraft.incomeTarget}, expenses ${targetDraft.expenseLimit}, new debts ${targetDraft.debtLimit}, and loans given ${targetDraft.loanGivenLimit} XAF. Selected resolutions: ${targetDraft.resolutions.join(', ')}. Give me practical advice tailored to my situation: ways to increase income, reduce spending in my highest-cost categories, stay within my limits and keep my commitments. Be realistic and supportive. Do not change any data.`
                : 'Analyse mes objectifs financiers pour ' + targetPeriodType + ' (' + targetPeriodBounds.start + ' au ' + targetPeriodBounds.end + '). Historique sur 90 jours : revenus mensuels moyens ' + targetSuggestions.history.averageMonthlyIncome + ' FCFA, dépenses courantes moyennes ' + targetSuggestions.history.averageMonthlyExpense + ' FCFA, emprunts mensuels moyens ' + targetSuggestions.history.averageMonthlyBorrowed + ' FCFA, prêts accordés mensuels moyens ' + targetSuggestions.history.averageMonthlyGrantedLoans + ' FCFA. Principales catégories : ' + targetSuggestions.topCategories.map((item) => item.label + ' ' + item.amount + ' FCFA/mois').join(', ') + '. Objectifs choisis : revenus ' + targetDraft.incomeTarget + ', dépenses ' + targetDraft.expenseLimit + ', nouvelles dettes ' + targetDraft.debtLimit + ', prêts accordés ' + targetDraft.loanGivenLimit + ' FCFA. Résolutions cochées : ' + targetDraft.resolutions.join(', ') + '. Donne-moi des conseils concrets et adaptés : actions pour augmenter mes revenus, réduire mes dépenses dans les catégories où je dépense le plus, respecter mes plafonds et tenir mes engagements. Explique des actions réalistes, sans culpabiliser ni modifier mes données.';
              window.dispatchEvent(new CustomEvent('pata:assistant-open', { detail: { prompt } }));
            }} className="min-h-10 rounded-xl border border-slate-200 bg-white px-4 text-xs font-bold text-brand-800 hover:bg-slate-50">Analyser avec l’IA</button>
            <button type="button" onClick={saveFinancialTargets} disabled={targetSaving} className="min-h-10 rounded-xl bg-brand-700 px-4 text-xs font-bold text-white transition hover:bg-brand-800 disabled:opacity-50">{targetSaving ? 'Enregistrement…' : 'Valider et enregistrer'}</button>
          </div>
        </>}
        </div>
      </section>
      )}
      {dashboardView === 'all' && (
      <section className="pata-feature-carousel overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm" aria-roledescription="carrousel de fonctionnalités" aria-label="Fonctionnalités principales de Pata">
        {DASHBOARD_FEATURES.map((feature, index) => {
          const Icon = feature.icon;
          const active = index === activeFeature;
          return active ? (
            <div key={feature.title} className="flex min-h-[104px] items-center gap-3 p-3 sm:min-h-[116px] sm:p-4" aria-live="polite">
              <span className={'flex h-11 w-11 shrink-0 items-center justify-center rounded-xl ' + feature.tone}><Icon size={21}/></span>
              <div className="min-w-0 flex-1">
                <p className="text-[9px] font-bold uppercase tracking-[0.15em] text-slate-400">{feature.eyebrow}</p>
                <h2 className="mt-0.5 text-sm font-bold text-slate-900 sm:text-base">{feature.title}</h2>
                <p className="mt-0.5 line-clamp-2 text-[10px] leading-4 text-slate-500 sm:text-xs sm:leading-5">{feature.description}</p>
              </div>
              <Link href={feature.href} className="inline-flex shrink-0 items-center rounded-lg border border-slate-200 px-2 py-1.5 text-[9px] font-semibold text-brand-800 transition hover:bg-brand-50 sm:px-2.5 sm:py-2 sm:text-[10px]"><span className="sm:hidden">{feature.mobileAction}</span><span className="hidden sm:inline">{feature.action}</span><ChevronRight size={12} className="ml-0.5"/></Link>
            </div>
          ) : null;
        })}
        <div className="flex items-center justify-between border-t border-slate-100 px-3 py-2">
          <span className="text-[9px] font-semibold uppercase tracking-wide text-slate-400">À découvrir dans Pata</span>
          <div className="flex items-center gap-1.5" role="group" aria-label="Choisir une fonctionnalité">
            {DASHBOARD_FEATURES.map((feature, index) => (
              <button key={feature.title} type="button" onClick={() => setActiveFeature(index)} aria-label={'Afficher : ' + feature.title} aria-pressed={index === activeFeature} className={'h-1.5 rounded-full transition-all ' + (index === activeFeature ? 'w-5 bg-brand-700' : 'w-1.5 bg-slate-300 hover:bg-slate-400')}/>
            ))}
          </div>
        </div>
      </section>
      )}
      {(dashboardView === 'all' || dashboardView === 'spending') && (
      <>
      <div className="flex flex-wrap items-center justify-between gap-2"><div><h2 className="text-base font-bold text-slate-900">{dashboardView === 'spending' ? 'Analyse des dépenses' : 'Vue d’ensemble'}</h2><p className="text-xs text-slate-500">{dashboardView === 'spending' ? 'Repère les catégories et opérations qui pèsent le plus.' : 'Activité et comparaisons financières.'}</p></div></div>

      <Card>
        <div className="flex flex-wrap items-center gap-3">
          <button
            onClick={() => setShowCustomPeriod(false)}
            className={`rounded-lg px-3 py-1.5 text-sm font-medium transition ${!showCustomPeriod ? 'bg-brand-600 text-white' : 'bg-slate-100 text-slate-700 hover:bg-slate-200'}`}
          >
            Ce mois
          </button>
          <button
            onClick={() => setShowCustomPeriod(true)}
            className={`flex items-center gap-1 rounded-lg px-3 py-1.5 text-sm font-medium transition ${showCustomPeriod ? 'bg-brand-600 text-white' : 'bg-slate-100 text-slate-700 hover:bg-slate-200'}`}
          >
            <Calendar size={14} /> Personnalisée
          </button>
        </div>

        {showCustomPeriod && (
          <div className="mt-3">
            <DateRangePicker
              startDate={customStart}
              endDate={customEnd}
              onChange={({ startDate, endDate }) => {
                setCustomStart(startDate);
                setCustomEnd(endDate);
              }}
              language={isEnglish ? 'en' : 'fr'}
            />
          </div>
        )}

        <p className="mt-2 text-xs text-slate-500">
          Période affichée : {formatDate(startDate)} → {formatDate(endDate)}
        </p>
      </Card>
      </>
      )}

      {dashboardView === 'spending' && (
      <>
      <div className="grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-4">
        <Card>
          <div className="flex items-center gap-2 text-brand-600">
            <TrendingUp size={16} />
            <CardTitle className="text-brand-600">Revenus</CardTitle>
          </div>
          <CardValue>{formatCurrency(periodIncomeTotal)}</CardValue>
          {incomeChange !== null && (
            <p className={`mt-1 text-xs font-medium ${incomeChange >= 0 ? 'text-brand-600' : 'text-red-500'}`}>
              {incomeChange >= 0 ? '↑' : '↓'} {Math.abs(incomeChange).toFixed(0)}% vs préc.
            </p>
          )}
        </Card>
        <Card>
          <div className="flex items-center gap-2 text-red-500">
            <TrendingDown size={16} />
            <CardTitle className="text-red-500">Sorties totales</CardTitle>
          </div>
          <CardValue>{formatCurrency(periodExpenseTotal)}</CardValue>
          {expenseChange !== null && (
            <p className={`mt-1 text-xs font-medium ${expenseChange <= 0 ? 'text-brand-600' : 'text-red-500'}`}>
              {expenseChange >= 0 ? '↑' : '↓'} {Math.abs(expenseChange).toFixed(0)}% vs préc.
            </p>
          )}
        </Card>
        <Card>
          <div className="flex items-center gap-2 text-slate-500">
            <Wallet size={16} />
            <CardTitle>Disponible (dettes incluses)</CardTitle>
          </div>
          <CardValue className={globalBalance == null ? 'text-slate-500' : 'text-slate-900'}>
            {globalBalance == null ? '—' : formatCurrency(globalBalance)}
          </CardValue>
          <p className="mt-1 text-xs text-slate-500">Somme des soldes restants des revenus de la période, calculée comme dans la page Revenus.</p>
        </Card>
        <Card>
          <div className="flex items-center gap-2 text-slate-500">
            <PiggyBank size={16} />
            <CardTitle>Fonds antérieurs utilisés</CardTitle>
          </div>
          <CardValue>{formatCurrency(previousIncomeSpend)}</CardValue>
          <p className="mt-1 text-xs leading-5 text-slate-500">
            Sorties de la période financées par des revenus reçus avant cette période.
          </p>
        </Card>
      </div>

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {[
          ['Dépenses réelles', periodTypeTotals.consumption],
          ['Projets', periodTypeTotals.project],
          ['Épargne', periodTypeTotals.savings],
          ['Investissements', periodTypeTotals.investment],
        ].map(([label, amount]) => <Card key={label}><p className="text-xs font-medium text-slate-500">{label}</p><p className="mt-2 text-lg font-bold text-slate-900">{formatCurrency(amount)}</p></Card>)}
      </div>

      {previousIncomeSpend > 0 && (
        <div className="rounded-xl border border-blue-100 bg-blue-50/70 px-4 py-3 text-sm leading-6 text-blue-900">
          Une partie de tes dépenses ({formatCurrency(previousIncomeSpend)}) a été financée par des revenus reçus avant la période affichée. Cet argent ne vient donc pas de revenus générés ce mois-ci : tu utilises une réserve déjà disponible.
        </div>
      )}
      </>
      )}

      {(dashboardView === 'assistant' || (dashboardView === 'all' && advices.length > 0)) && (
        <Card>
          <div className="mb-3 flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Lightbulb size={16} className="text-slate-400" />
              <CardTitle>Assistant</CardTitle>
            </div>
            <Link href="/reports" className="flex items-center text-xs font-medium text-brand-600 hover:underline">
              Détails <ChevronRight size={14} />
            </Link>
          </div>
          {advices.length === 0 ? <EmptyState icon={Lightbulb} title={isEnglish ? 'No advice yet' : 'Aucun conseil pour le moment'} description={isEnglish ? 'Pata will show advice here as your financial activity grows.' : 'Pata affichera ici des conseils à mesure que ton activité financière sera renseignée.'} /> : <div className="space-y-3">
            {advices.slice(0, 4).map((a) => {
              const Icon = ADVICE_ICONS[a.type] || Info;
              return (
                <div key={a.id} className="flex items-start gap-3">
                  <Icon size={16} className={`mt-0.5 shrink-0 ${adviceIconColor(a.type)}`} />
                  <p className="text-sm leading-relaxed text-slate-700">{a.message}</p>
                </div>
              );
            })}
          </div>}
        </Card>
      )}

      {(dashboardView === 'all' || dashboardView === 'spending' || dashboardView === 'goals') && <div className={'grid gap-4 ' + (dashboardView === 'all' ? 'lg:grid-cols-2' : '')}>
        {(dashboardView === 'all' || dashboardView === 'spending') && <Card>
          <div className="mb-4 flex items-center justify-between">
            <CardTitle>Consommation courante par catégorie</CardTitle>
            <Link href="/expenses" className="flex items-center text-xs font-medium text-brand-600 hover:underline">
              Voir tout <ChevronRight size={14} />
            </Link>
          </div>
          {byCategory.length === 0 ? (
            <EmptyState icon={Wallet} title="Aucune dépense courante sur cette période" description="Les projets, l’épargne et les investissements sont suivis séparément." />
          ) : (
            <>
              <div className="h-56">
                <ResponsiveContainer width="100%" height="100%">
                  <PieChart>
                    <Pie data={byCategory} dataKey="value" nameKey="name" innerRadius={45} outerRadius={75} paddingAngle={2}>
                      {byCategory.map((entry, i) => <Cell key={i} fill={entry.color} />)}
                    </Pie>
                    <Tooltip formatter={(v) => formatCurrency(v)} />
                  </PieChart>
                </ResponsiveContainer>
              </div>
              <ul className="mt-3 space-y-1.5">
                {byCategory.slice(0, 5).map((c) => (
                  <li key={c.name} className="flex items-center justify-between text-sm">
                    <span className="flex items-center gap-2">
                      <span className="h-2 w-2 rounded-full" style={{ backgroundColor: c.color }} />
                      {c.name}
                    </span>
                    <span className="font-medium text-slate-700">
                      {formatCurrency(c.value)}
                      <span className="ml-1 text-xs text-slate-400">({((c.value / (periodTypeTotals.consumption || 1)) * 100).toFixed(0)}%)</span>
                    </span>
                  </li>
                ))}
              </ul>
            </>
          )}
        </Card>}

        {(dashboardView === 'all' || dashboardView === 'goals') && <Card>
          <div className="mb-4 flex items-center justify-between">
            <CardTitle>Objectifs en cours</CardTitle>
            <Link href="/goals" className="flex items-center text-xs font-medium text-brand-600 hover:underline">
              Gérer <ChevronRight size={14} />
            </Link>
          </div>
          {goals.length === 0 ? (
            <EmptyState icon={Target} title="Aucun objectif" description="Crée ton premier objectif d'épargne." />
          ) : (
            <ul className="space-y-3">
              {goals.slice(0, 4).map((g) => {
                const daysLeft = g.deadline ? Math.max(0, Math.ceil((new Date(g.deadline) - new Date()) / 86400000)) : null;
                return (
                  <li key={g.id} className="flex items-center justify-between rounded-xl border border-slate-100 bg-slate-50 px-3 py-2.5">
                    <div>
                      <p className="text-sm font-semibold text-slate-800">{g.name}</p>
                      <p className="text-xs text-slate-500">
                        {g.type === 'piggybank' ? 'Tirelire libre' : `${formatCurrency(g.targetAmount)} — ${daysLeft} j restants`}
                      </p>
                    </div>
                    <Target size={18} className="text-brand-500" />
                  </li>
                );
              })}
            </ul>
          )}
        </Card>}
      </div>}

      {(dashboardView === 'all' || dashboardView === 'spending') && <Card>
        <div className="mb-4 flex items-center justify-between">
          <CardTitle>Sorties d’argent les plus élevées</CardTitle>
          <Link href="/expenses" className="flex items-center text-xs font-medium text-brand-600 hover:underline">
            Tout voir <ChevronRight size={14} />
          </Link>
        </div>
        {topExpenses.length === 0 ? (
          <EmptyState icon={Wallet} title="Aucune sortie sur cette période" />
        ) : (
          <ul className="divide-y divide-slate-100">
            {topExpenses.map((e) => {
              const cat = resolveCategory(e.categoryId, 'expense', customCategories);
              return (
                <li key={e.id} className="flex items-center justify-between py-3">
                  <div className="flex items-center gap-3">
                    <CategoryImage categoryId={e.categoryId} image={cat?.image} size="sm" />
                    <div>
                      <p className="text-sm font-semibold text-slate-800">{cat?.label || 'Autre'}</p>
                      <p className="text-xs text-slate-500">{formatDate(e.date)} · {({ consumption: 'Dépense courante', project: 'Projet', savings: 'Épargne', investment: 'Investissement' })[getDashboardExpenseType(e)]}</p>
                    </div>
                  </div>
                  <div className="text-right">
                    <p className="text-sm font-bold text-slate-800">{formatCurrency(e.amount)}</p>
                    {e.incomeSourceId && e.incomeSourceId !== 'all' && (
                       <p className="text-[10px] text-slate-400">{e.incomeSourceName}</p>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </Card>}
    </div>
  );
      }
