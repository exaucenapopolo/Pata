/* eslint-disable react/no-unescaped-entities */
'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { PiggyBank, Pencil, Landmark, ChevronRight, MessageCircle, BookmarkPlus, Trash2, Layers3, Pin, Plus, Sparkles } from 'lucide-react';
import { Card, CardTitle } from '@/components/ui/Card';
import { ProgressBar } from '@/components/ui/ProgressBar';
import { Button } from '@/components/ui/Button';
import { MonthPicker } from '@/components/ui/MonthPicker';
import { useLanguage } from '@/context/LanguageContext';
import { translateText } from '@/lib/i18n/translations';
import { Input } from '@/components/ui/Input';
import { Modal } from '@/components/ui/Modal';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { EmptyState } from '@/components/ui/EmptyState';
import { useAuth } from '@/hooks/useAuth';
import { useProfile } from '@/hooks/useProfile';
import { useBudgets } from '@/hooks/useBudgets';
import { useExpenses } from '@/hooks/useExpenses';
import { useIncomes } from '@/hooks/useIncomes';
import { upsertBudget, upsertBudgets, deleteBudget, getBudgetTemplates, saveBudgetTemplate, applyBudgetTemplate, removeBudgetTemplate, setBudgetPinned } from '@/lib/firestore/budgets';
import { saveCategoryTargets } from '@/lib/firestore/profile';
import { useCustomCategories } from '@/hooks/useCustomCategories';
import { formatCurrency, getLocalMonth, normalizeExpenseCategoryId } from '@/lib/utils';
import { buildBudgetSuggestions } from '@/lib/financialPlanning';
import { isIncomeCountedAsSource } from '@/lib/finance/incomeBalances.mjs';
import { isBudgetCountedExpense } from '@/lib/finance/budgetSpendSummary.mjs';
import { buildBudgetRunway } from '@/lib/finance/budgetRunway.mjs';
import { usePersistentPageState } from '@/hooks/usePersistentPageState';
import { NextBestAction } from '@/components/NextBestAction';
import { useAppDialog } from '@/hooks/useAppDialog';
import { CalculatorLauncher } from '@/components/finance/CalculatorPanel';
import { calculateBudgetPlan, restoreBudgetPlannerLine, calculateBudgetAvailableToAllocate, calculateBudgetEnvelopeTotals, isExpenseInBudgetTrackingPeriod } from '@/lib/finance/budgetPlanner.mjs';
import { buildBudgetRecommendations } from '@/lib/finance/budgetRecommendations.mjs';

const todayMonth = () => getLocalMonth();
const todayIso = () => {
  const date = new Date();
  return date.getFullYear() + '-' + String(date.getMonth() + 1).padStart(2, '0') + '-' + String(date.getDate()).padStart(2, '0');
};
const formatBudgetDate = (value, language = 'fr') => {
  const parts = String(value || '').slice(0, 10).split('-').map(Number);
  if (parts.length !== 3 || parts.some((part) => !Number.isInteger(part) || part <= 0)) return value || 'Date inconnue';
  const [year, month, day] = parts;
  const date = new Date(year, month - 1, day, 12);
  if (date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day) return value || 'Date inconnue';
  return date.toLocaleDateString(language === 'en' ? 'en-GB' : 'fr-FR', {
    day: '2-digit', month: 'long', year: 'numeric',
  });
};
const getMonthEndDate = (monthKey) => {
  const [year, monthNumber] = String(monthKey).split('-').map(Number);
  const lastDay = new Date(year, monthNumber, 0).getDate();
  return String(monthKey) + '-' + String(lastDay).padStart(2, '0');
};

export default function BudgetsPage() {
  const { user } = useAuth();
  const { language } = useLanguage();
  const isEnglish = language === 'en';
  const { profile } = useProfile();
  const { appConfirm, dialog } = useAppDialog();
  const [month, setMonth] = usePersistentPageState('budgets', 'month', todayMonth(), user?.uid);
  const [selectedIncome, setSelectedIncome] = usePersistentPageState('budgets', 'selectedIncome', 'all', user?.uid);
  const [targetCategoryId, setTargetCategoryId] = usePersistentPageState('budgets', 'targetCategoryId', '', user?.uid);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const requestedMonth = params.get('month') || '';
    const requestedIncomeId = params.get('incomeId') || '';
    if (/^\d{4}-\d{2}$/.test(requestedMonth)) setMonth(requestedMonth);
    if (requestedIncomeId && !requestedIncomeId.includes('/')) setSelectedIncome(requestedIncomeId);
  }, [setMonth, setSelectedIncome]);

  const { incomes, loading: incomesLoading } = useIncomes();
  const { budgets, loading: budgetsLoading } = useBudgets(month, selectedIncome);
  // Même requête que la page Dépenses pour le mois courant : le listener
  // Firestore partagé évite de relire les mêmes opérations en navigation.
  const { expenses } = useExpenses({ startDate: month + '-01', endDate: getMonthEndDate(month), limit: 1000 });
  const { categories: allExpenseCategories } = useCustomCategories('expense');
  const expenseCategories = allExpenseCategories;
  const categoryTargets = useMemo(() => (Array.isArray(profile?.categoryTargets) ? profile.categoryTargets : [])
    .filter((item) => item && typeof item.categoryId === 'string' && ['daily', 'weekly', 'monthly'].includes(item.period)
      && Number.isSafeInteger(Number(item.amount)) && Number(item.amount) > 0),
  [profile?.categoryTargets]);

  useEffect(() => {
    if (!targetCategoryId && expenseCategories[0]?.id) setTargetCategoryId(expenseCategories[0].id);
  }, [targetCategoryId, expenseCategories, setTargetCategoryId]);

  const [editing, setEditing] = useState(null);
  const [amount, setAmount] = usePersistentPageState('budgets', 'editAmount', '', user?.uid);
  const [saving, setSaving] = useState(false);
  const [details, setDetails] = useState(null);
  const [saveError, setSaveError] = useState('');
  const [nextAction, setNextAction] = useState(null);
  const [templates, setTemplates] = useState([]);
  const [templatesLoading, setTemplatesLoading] = useState(false);
  const [templateModalOpen, setTemplateModalOpen] = useState(false);
  const [templateName, setTemplateName] = usePersistentPageState('budgets', 'templateName', '', user?.uid);
  const [editingTemplateId, setEditingTemplateId] = usePersistentPageState('budgets', 'editingTemplateId', null, user?.uid);
  const [templateItems, setTemplateItems] = usePersistentPageState('budgets', 'templateItems', [], user?.uid);
  const [savingTemplate, setSavingTemplate] = useState(false);
  const [applyingTemplate, setApplyingTemplate] = useState('');
  const [templateMessage, setTemplateMessage] = useState('');
  const [budgetPersona, setBudgetPersona] = usePersistentPageState('budgets', 'budgetPersona', 'employee', user?.uid);
  const [applySuggestedAfterSave, setApplySuggestedAfterSave] = useState(false);
  const [createBudgetOpen, setCreateBudgetOpen] = useState(false);
  const [createBudgetIncomeSourceId, setCreateBudgetIncomeSourceId] = usePersistentPageState('budgets', 'createBudgetIncomeSourceId', '', user?.uid);
  const [createBudgetItems, setCreateBudgetItems] = usePersistentPageState('budgets', 'createBudgetItems', [{ categoryId: '', value: '', calculationType: 'amount', frequency: 'monthly' }], user?.uid);
  const [createBudgetMode, setCreateBudgetMode] = useState('create');
  const [targetPeriod, setTargetPeriod] = usePersistentPageState('budgets', 'targetPeriod', 'monthly', user?.uid);
  const [targetAmount, setTargetAmount] = usePersistentPageState('budgets', 'targetAmount', '', user?.uid);
  const [savingTarget, setSavingTarget] = useState(false);
  const [targetMessage, setTargetMessage] = useState('');
  const [creatingBudget, setCreatingBudget] = useState(false);
  const [createBudgetSuggestionMessage, setCreateBudgetSuggestionMessage] = useState('');
  const [deleteCompleteBudgetOpen, setDeleteCompleteBudgetOpen] = useState(false);
  const [deletingCompleteBudget, setDeletingCompleteBudget] = useState(false);
  const [deleteCompleteBudgetFeedback, setDeleteCompleteBudgetFeedback] = useState('');
  const [reallocationBusy, setReallocationBusy] = useState(false);
  const [reallocationMessage, setReallocationMessage] = useState('');

  const [pinMenuId, setPinMenuId] = useState(null);
  const [pinSavingId, setPinSavingId] = useState('');
  const pinPressTimerRef = useRef(null);
  const suppressPinClickRef = useRef(false);
  const clearPinPressTimer = () => {
    if (pinPressTimerRef.current) window.clearTimeout(pinPressTimerRef.current);
    pinPressTimerRef.current = null;
  };
  const startBudgetLongPress = (event, category) => {
    if (event.target.closest('button:not([data-pin-long-press]),a,input,select,textarea')) return;
    clearPinPressTimer();
    suppressPinClickRef.current = false;
    pinPressTimerRef.current = window.setTimeout(() => {
      suppressPinClickRef.current = true;
      setPinMenuId(category.id);
    }, 900);
  };
  const openBudgetDetails = (event, category) => {
    if (suppressPinClickRef.current) { suppressPinClickRef.current = false; event.preventDefault(); return; }
    setPinMenuId(null);
    setDetails(category);
  };
  const toggleBudgetPinned = async (category) => {
    setPinSavingId(category.id);
    try {
      await setBudgetPinned(user.uid, category.budgetId, !category.isPinned);
      setPinMenuId(null);
    } catch (pinError) {
      setTemplateMessage(pinError.message || 'Impossible de modifier cet épinglage.');
    } finally { setPinSavingId(''); }
  };

  useEffect(() => {
    let active = true;
    if (!user) return () => { active = false; };
    setTemplatesLoading(true);
    getBudgetTemplates()
      .then((items) => { if (active) setTemplates(items); })
      .catch((error) => { if (active) setTemplateMessage(error.message || 'Impossible de charger les modèles.'); })
      .finally(() => { if (active) setTemplatesLoading(false); });
    return () => { active = false; };
  }, [user]);

  const monthIncomes = useMemo(() => incomes.filter(i => i.month === month), [incomes, month]);
  const budgetIncomeSources = useMemo(() => monthIncomes.filter((income) =>
    isIncomeCountedAsSource(income)
    && !income.cashPocket
    && income.flowType !== 'repayment_received'
    && income.categoryId !== 'debt_repayment_received'
  ), [monthIncomes]);

  const templateBaseAmount = selectedIncome === 'all'
    ? budgetIncomeSources.reduce((sum, income) => sum + (income.balanceAvailable === true ? Math.max(0, Number(income.remaining) || 0) : 0), 0)
    : (() => {
      const source = budgetIncomeSources.find((income) => income.id === selectedIncome);
      return source?.balanceAvailable === true ? Math.max(0, Number(source.remaining) || 0) : 0;
    })();

  const monthExpenses = useMemo(() => {
    let filtered = expenses.filter((e) =>
      String(e.date || '').startsWith(month) && isBudgetCountedExpense(e)
    );
    // En vue globale, inclure toutes les parts des dépenses réparties entre plusieurs revenus.
    if (selectedIncome !== 'all') {
      filtered = filtered.filter(e => e.incomeSourceId === selectedIncome);
    }
    return filtered;
  }, [expenses, month, selectedIncome]);

  const enriched = useMemo(() => {
    return expenseCategories.map((c) => {
      const budget = budgets.find((b) => normalizeExpenseCategoryId(b.categoryId) === c.id);
      const categoryExpenses = monthExpenses.filter((expense) => normalizeExpenseCategoryId(expense.categoryId) === c.id);
      const budgetSourceExpenses = budget && budget.incomeSourceId && budget.incomeSourceId !== 'all'
        ? categoryExpenses.filter((expense) => expense.incomeSourceId === budget.incomeSourceId)
        : categoryExpenses;
      const trackedExpenses = budget
        ? budgetSourceExpenses.filter((expense) => isExpenseInBudgetTrackingPeriod(expense, budget, month))
        : categoryExpenses;
      const spent = trackedExpenses.reduce((sum, expense) => sum + Math.max(0, Number(expense.amount) || 0), 0);
      const allocated = budget?.amount || 0;
      const usage = allocated > 0 ? (spent / allocated) * 100 : spent > 0 ? 100 : 0;
      return {
        ...c,
        budgetId: budget?.id,
        isPinned: budget?.isPinned === true,
        allocated,
        budgetValue: budget?.value ?? allocated,
        budgetCalculationType: budget?.calculationType === 'percentage' ? 'percentage' : 'amount',
        budgetFrequency: ['daily', 'weekly', 'monthly'].includes(budget?.frequency) ? budget.frequency : 'monthly',
        spent,
        usage,
        remaining: allocated - spent,
        expenses: trackedExpenses,
      };
    });
  }, [budgets, monthExpenses, expenseCategories, month]);

  const currentMonthKey = todayMonth();
  const budgetExpiry = profile?.premiumUntil?.toDate ? profile.premiumUntil.toDate() : new Date(profile?.premiumUntil || 0);
  const budgetPremium = Number.isFinite(budgetExpiry.getTime()) && budgetExpiry > new Date();
  const usedBudgetQuota = profile?.monthlyStats?.lastResetMonth === currentMonthKey ? Number(profile?.monthlyStats?.budgets) || 0 : 0;
  const budgetQuotaReached = !budgetPremium && usedBudgetQuota >= 2;

  // Ne montrer que les catégories qui possèdent réellement une enveloppe pour
  // la source sélectionnée. Les catégories à zéro restent disponibles dans
  // l’éditeur de modèles, mais ne polluent pas la vue du budget actif.
  const budgetedCategories = useMemo(
    () => enriched.filter((category) => category.budgetId && Number(category.allocated) > 0)
      .sort((a, b) => Number(Boolean(b.isPinned)) - Number(Boolean(a.isPinned))),
    [enriched]
  );

  const budgetTotals = useMemo(
    () => calculateBudgetEnvelopeTotals(budgetedCategories),
    [budgetedCategories],
  );
  const totalAllocated = budgetTotals.allocated;
  const totalSpent = budgetTotals.spent;
  const budgetRemaining = budgetTotals.remaining;
  const selectedBudgetIncome = budgetIncomeSources.find((income) => income.id === selectedIncome) || null;
  const liveDetails = details ? (enriched.find((category) => category.id === details.id) || details) : null;
  const detailsRunway = useMemo(() => {
    if (!liveDetails) return null;
    const asOfDate = month === todayMonth() ? todayIso() : getMonthEndDate(month);
    return buildBudgetRunway({
      expenses: liveDetails.expenses || [],
      remaining: liveDetails.remaining,
      asOfDate,
    });
  }, [liveDetails, month]);
  const isCurrentBudgetMonth = month === todayMonth();
  const createBudgetIncome = budgetIncomeSources.find((income) => income.id === createBudgetIncomeSourceId);
  const createBudgetSelectedCategoryIds = new Set(createBudgetItems.map((item) => item.categoryId).filter(Boolean));
  const createBudgetAvailableToAllocate = calculateBudgetAvailableToAllocate({
    sourceRemaining: createBudgetIncome?.balanceAvailable === true ? Number(createBudgetIncome.remaining) || 0 : 0,
    budgets: createBudgetMode === 'edit' ? [] : budgets,
    expenses: monthExpenses,
    month,
    excludeCategoryIds: createBudgetMode === 'edit'
      ? budgets.map((budget) => String(budget.categoryId || ''))
      : [...createBudgetSelectedCategoryIds],
  });
  const createBudgetPlan = calculateBudgetPlan(createBudgetItems, createBudgetAvailableToAllocate);
  const createBudgetItemsTotal = createBudgetPlan.total;
  const templatePlan = calculateBudgetPlan(templateItems, templateBaseAmount);
  const spendingInsights = useMemo(
    () => budgetedCategories
      .filter((category) => Number(category.spent) > 0)
      .sort((a, b) => Number(b.spent) - Number(a.spent))
      .slice(0, 6),
    [budgetedCategories],
  );
  const highestCategorySpend = spendingInsights.length
    ? Math.max(...spendingInsights.map((category) => Number(category.spent) || 0))
    : 0;

  const persistCategoryTargets = async (nextTargets) => {
    setSavingTarget(true);
    setTargetMessage('');
    try {
      await saveCategoryTargets(user.uid, nextTargets);
      setTargetMessage(isEnglish ? 'Category target saved.' : 'Objectif de catégorie enregistré.');
    } catch (error) {
      setTargetMessage(error.message || (isEnglish ? 'Could not save this target.' : 'Impossible d’enregistrer cet objectif.'));
    } finally {
      setSavingTarget(false);
    }
  };

  const saveCategoryTarget = async (event) => {
    event.preventDefault();
    const amountValue = Number(targetAmount);
    if (!targetCategoryId || !Number.isSafeInteger(amountValue) || amountValue <= 0 || amountValue > 1000000000) {
      setTargetMessage(isEnglish ? 'Choose a category and enter a positive whole amount.' : 'Choisis une catégorie et saisis un montant entier positif.');
      return;
    }
    const nextTargets = categoryTargets.filter((item) => !(item.categoryId === targetCategoryId && item.period === targetPeriod));
    nextTargets.push({ categoryId: targetCategoryId, period: targetPeriod, amount: amountValue, updatedAt: new Date().toISOString() });
    await persistCategoryTargets(nextTargets);
    setTargetAmount('');
  };

  const removeCategoryTarget = async (target) => {
    const nextTargets = categoryTargets.filter((item) => !(item.categoryId === target.categoryId && item.period === target.period));
    await persistCategoryTargets(nextTargets);
  };

  const openEdit = (category) => {
    setEditing(category);
    setAmount(String(category.allocated || ''));
  };

  const openCreateBudget = (incomeSourceId = selectedIncome) => {
    const chosenSource = budgetIncomeSources.find((income) => income.id === incomeSourceId)
      || budgetIncomeSources[0];
    if (!chosenSource) {
      setTemplateMessage(isEnglish ? 'Add an income with a verified positive balance before creating a budget.' : 'Ajoute un revenu dont le solde restant est positif et vérifié avant de créer un budget.');
      return;
    }
    setCreateBudgetMode('create');
    setCreateBudgetSuggestionMessage('');
    setCreateBudgetIncomeSourceId(chosenSource.id);
    setSelectedIncome(chosenSource.id);
    setCreateBudgetItems([{ categoryId: expenseCategories[0]?.id || '', value: '', calculationType: 'amount', frequency: 'monthly' }]);
    setSaveError('');
    setCreateBudgetOpen(true);
  };

  const openEditBudgetPlan = () => {
    if (selectedIncome === 'all' || !budgetIncomeSources.some((income) => income.id === selectedIncome)) return;
    setCreateBudgetMode('edit');
    setCreateBudgetSuggestionMessage('');
    setCreateBudgetIncomeSourceId(selectedIncome);
    setCreateBudgetItems(budgets.map((budget) => restoreBudgetPlannerLine(budget)));
    setSaveError('');
    setCreateBudgetOpen(true);
  };

  const suggestCreateBudgetPlan = () => {
    const source = budgetIncomeSources.find((income) => income.id === createBudgetIncomeSourceId);
    const baseAmount = Math.round(Number(source?.balanceAvailable === true ? createBudgetAvailableToAllocate : 0) || 0);
    if (!source || source.balanceAvailable !== true || !Number.isSafeInteger(baseAmount) || baseAmount <= 0) {
      setCreateBudgetSuggestionMessage(isEnglish
        ? 'This income does not have a usable reference amount yet.'
        : 'Cette source ne possède pas encore de montant de référence exploitable.');
      return;
    }
    const recommendations = buildBudgetRecommendations({
      baseAmount,
      categories: expenseCategories,
      expenses,
      incomeSourceId: source.id,
      persona: budgetPersona,
    });
    if (!recommendations.length) {
      setCreateBudgetSuggestionMessage(isEnglish
        ? 'Pata cannot prepare a useful allocation for this amount. Enter your envelopes manually.'
        : 'Pata ne peut pas encore proposer une répartition exploitable pour ce montant. Tu peux saisir tes enveloppes manuellement.');
      return;
    }
    setCreateBudgetItems(recommendations.map((item) => ({
      categoryId: item.categoryId,
      value: String(item.value),
      calculationType: 'percentage',
      frequency: 'monthly',
    })));
    setCreateBudgetSuggestionMessage(isEnglish
      ? 'Suggested percentages combine this profile’s financial guidelines with expenses recorded against this income only. Review or change every line before saving.'
      : 'Les pourcentages proposés combinent des repères financiers de ce profil et les dépenses enregistrées sur cette source uniquement. Tu peux modifier chaque ligne avant de valider.');
    setSaveError('');
  };

  const onCreateBudget = async (event) => {
    event.preventDefault();
    const source = budgetIncomeSources.find((income) => income.id === createBudgetIncomeSourceId);
    const prepared = createBudgetPlan.rows.map((item) => ({
      categoryId: item.categoryId,
      amount: item.amount,
      value: item.value,
      calculationType: item.calculationType,
      frequency: item.frequency,
    }));
    const activeItems = prepared.filter((item) => item.amount > 0);
    const categoryIds = prepared.map((item) => item.categoryId);
    if (!source) {
      setSaveError(isEnglish ? 'This income source is no longer available. Choose another recorded income.' : 'Cette source de revenu n’est plus disponible. Choisis un autre revenu enregistré.');
      return;
    }
    if (budgetsLoading || selectedIncome !== createBudgetIncomeSourceId) {
      setSaveError(isEnglish ? 'Pata is checking the budgets already assigned to this income. Try again in a moment.' : 'Pata vérifie les budgets déjà rattachés à ce revenu. Réessaie dans un instant.');
      return;
    }
    if (createBudgetMode === 'create' && (!prepared.length || prepared.some((item) => !item.categoryId || item.amount <= 0))) {
      setSaveError(isEnglish ? 'Choose a category and enter a positive amount or percentage for each envelope.' : 'Choisis une catégorie et indique un montant ou un pourcentage positif pour chaque enveloppe.');
      return;
    }
    if (prepared.length > 30 || prepared.some((item) => !item.categoryId || !Number.isSafeInteger(item.amount) || item.amount < 0 || item.amount > 1_000_000_000)
      || new Set(categoryIds).size !== categoryIds.length) {
      setSaveError(isEnglish ? 'Check the category, amount, percentage and frequency on every line.' : 'Vérifie la catégorie, le montant, le pourcentage et la fréquence de chaque ligne.');
      return;
    }
    if (createBudgetMode === 'edit' && !prepared.length) {
      setSaveError(isEnglish
        ? 'To remove every envelope at once, close this editor and use “Delete entire budget”. You will need to type DELETE to confirm.'
        : 'Pour supprimer toutes les enveloppes à la fois, ferme cet éditeur et utilise « Supprimer tout le budget ». Tu devras taper SUPPRIMER pour confirmer.');
      return;
    }
    if (createBudgetIncome.balanceAvailable === true && createBudgetItemsTotal > createBudgetAvailableToAllocate) {
      const over = createBudgetItemsTotal - createBudgetAvailableToAllocate;
      const confirmed = await appConfirm(
        isEnglish
          ? 'The planned envelopes exceed the remaining available balance by ' + formatCurrency(over) + '. You can keep your plan, but future expenses may be difficult to fund. Save it anyway?'
          : 'Les enveloppes prévues dépassent le solde restant disponible de ' + formatCurrency(over) + '. Tu peux conserver ton plan, mais certaines dépenses risquent de ne plus être finançables. Veux-tu quand même enregistrer ce budget ?',
        { title: isEnglish ? 'Plan exceeds available income' : 'Budget supérieur au revenu disponible', kind: 'warning', confirmLabel: isEnglish ? 'Keep my budget' : 'Conserver mon budget' }
      );
      if (!confirmed) return;
    }
    setCreatingBudget(true);
    setSaveError('');
    try {
      const result = await upsertBudgets(user.uid, {
        items: prepared,
        month,
        incomeSourceId: createBudgetIncomeSourceId,
        replaceExisting: createBudgetMode === 'edit',
      });
      setSelectedIncome(createBudgetIncomeSourceId);
      setCreateBudgetOpen(false);
      setCreateBudgetMode('create');
      setCreateBudgetItems([{ categoryId: expenseCategories[0]?.id || '', value: '', calculationType: 'amount', frequency: 'monthly' }]);
      setNextAction({ sequence: Date.now() });
      setTemplateMessage(isEnglish
        ? 'Budget updated: ' + (result.createdCount || 0) + ' envelope(s) created, ' + (result.updatedCount || 0) + ' updated and ' + (result.deletedCount || 0) + ' removed.'
        : 'Budget mis à jour : ' + (result.createdCount || 0) + ' enveloppe(s) créée(s), ' + (result.updatedCount || 0) + ' mise(s) à jour et ' + (result.deletedCount || 0) + ' supprimée(s).');
    } catch (error) {
      setSaveError(error.message || (isEnglish ? 'Could not save this budget.' : 'Impossible d’enregistrer ce budget.'));
    } finally {
      setCreatingBudget(false);
    }
  };
  const openSuggestedBudget = () => {
    const items = buildBudgetSuggestions({ incomes, expenses, categories: expenseCategories, persona: budgetPersona, month });
    if (!items.length) {
      setTemplateMessage(isEnglish ? 'Record some income or expenses so Pata can calculate a personalized budget.' : 'Enregistre quelques revenus ou dépenses pour que Pata puisse calculer un budget personnalisé.');
      return;
    }
    const roleLabels = isEnglish ? { employee: 'employee', student: 'student', self_employed: 'self-employed', family: 'household', retired: 'retired' } : { employee: 'salarié', student: 'élève ou étudiant', self_employed: 'indépendant', family: 'foyer', retired: 'retraité' };
    setEditingTemplateId(null);
    setTemplateName((isEnglish ? 'Suggested budget — ' : 'Budget conseillé — ') + roleLabels[budgetPersona]);
    setTemplateItems(items.map((item) => ({ categoryId: item.categoryId, label: item.label, value: String(item.amount), calculationType: 'amount', frequency: 'monthly' })));
    setTemplateMessage(isEnglish ? 'Pata has prepared an initial allocation using your history. Adjust the amounts before confirming.' : 'Pata a préparé une première répartition avec ton historique. Modifie librement les montants avant de valider.');
    setApplySuggestedAfterSave(true);
    setTemplateModalOpen(true);
  };

  const openNewTemplate = () => {
    setEditingTemplateId(null);
    setApplySuggestedAfterSave(false);
    setTemplateName('');
    // enriched contient toutes les catégories visibles du budget, y compris celles
    // dont le montant alloué et les dépenses sont à zéro.
    setTemplateItems(enriched.map((category) => ({
      categoryId: category.id,
      label: category.label,
      value: String(Number(category.budgetValue) || 0),
      calculationType: category.budgetCalculationType || 'amount',
      frequency: category.budgetFrequency || 'monthly',
    })));
    setTemplateMessage('');
    setTemplateModalOpen(true);
  };

  const openEditTemplate = (template) => {
    setApplySuggestedAfterSave(false);
    setEditingTemplateId(template.id);
    setTemplateName(template.name || '');
    setTemplateItems((template.items || []).map((item) => {
      const category = expenseCategories.find((candidate) => candidate.id === item.categoryId);
      return {
        ...restoreBudgetPlannerLine(item),
        label: category?.label || item.categoryId,
      };
    }));
    setTemplateMessage('');
    setTemplateModalOpen(true);
  };

  const onSaveTemplate = async (event) => {
    event.preventDefault();
    const plan = calculateBudgetPlan(templateItems, templateBaseAmount);
    const items = plan.rows.map((item) => ({
      categoryId: item.categoryId,
      amount: item.amount,
      value: item.value,
      calculationType: item.calculationType,
      frequency: item.frequency,
    }));
    if (!items.length || items.some((item) => !item.categoryId || !Number.isSafeInteger(item.amount))) {
      setTemplateMessage(isEnglish ? 'The template must contain at least one valid category.' : 'Le modèle doit contenir au moins une catégorie valide.');
      return;
    }
    setSavingTemplate(true);
    setTemplateMessage('');
    try {
      const savedTemplateId = await saveBudgetTemplate(templateName, items, editingTemplateId);
      setTemplates(await getBudgetTemplates());
      if (applySuggestedAfterSave && !editingTemplateId) {
        const applied = await applyBudgetTemplate(savedTemplateId, month, selectedIncome);
        setTemplateMessage(isEnglish ? `Suggested budget saved and applied to ${month}: ${applied.createdCount || 0} budget limit(s) created, ${applied.updatedCount || 0} updated. You can still adjust each amount.` : 'Budget conseillé enregistré et appliqué à ' + month + ' : ' + (applied.createdCount || 0) + ' enveloppe(s) créée(s), ' + (applied.updatedCount || 0) + ' mise(s) à jour. Tu peux encore ajuster chaque montant.');
      } else {
        setTemplateMessage(editingTemplateId
          ? (isEnglish ? 'Template updated. Previously applied versions are unchanged.' : 'Modèle mis à jour. Les versions déjà appliquées ne sont pas modifiées.')
          : (isEnglish ? 'Template saved. This creation counts toward the free plan budget limit.' : 'Modèle enregistré. Cette création compte dans le quota de budgets du compte gratuit.'));
      }
      setTemplateModalOpen(false);
      setEditingTemplateId(null);
      setApplySuggestedAfterSave(false);
    } catch (error) {
      setTemplateMessage(isEnglish ? 'Could not save this template.' : (error.message || 'Impossible d’enregistrer ce modèle.'));
    } finally {
      setSavingTemplate(false);
    }
  };
  const applyTemplate = async (template) => {
    if (!Array.isArray(template.items) || !template.items.length) return;
    const existingCount = template.items.filter((item) => budgets.some((budget) => normalizeExpenseCategoryId(budget.categoryId) === normalizeExpenseCategoryId(item.categoryId))).length;
    const confirmed = existingCount > 0
      ? await appConfirm(isEnglish ? `Apply “${template.name}” to ${month}? Positive amounts will be created or updated. Categories set to zero will have their budget limit removed for this month. Other budgets will remain unchanged.` : 'Appliquer « ' + template.name + ' » à ' + month + ' ? Les montants positifs seront créés ou mis à jour. Les catégories à zéro supprimeront leur enveloppe de ce mois. Les autres budgets resteront inchangés.', { title: isEnglish ? 'Apply budget template' : 'Appliquer le modèle de budget', confirmLabel: isEnglish ? 'Apply template' : 'Appliquer le modèle' })
      : true;
    if (!confirmed) return;
    setApplyingTemplate(template.id);
    setTemplateMessage('');
    try {
      const result = await applyBudgetTemplate(template.id, month, selectedIncome);
      setTemplateMessage(isEnglish ? `Template applied to ${month}: ${result.createdCount || 0} budget limit(s) created, ${result.updatedCount || 0} updated, ${result.deletedCount || 0} zeroed limit(s) removed.` : 'Modèle appliqué à ' + month + ' : ' + (result.createdCount || 0) + ' enveloppe(s) créée(s), ' + (result.updatedCount || 0) + ' mise(s) à jour, ' + (result.deletedCount || 0) + ' mise(s) à zéro retirée(s).');
    } catch (error) {
      setTemplateMessage(isEnglish ? 'The template could not be applied. No partial changes were made.' : (error.message || 'Le modèle n’a pas pu être appliqué. Aucun changement partiel n’a été effectué.'));
    } finally {
      setApplyingTemplate('');
    }
  };

  const deleteTemplate = async (template) => {
    if (!(await appConfirm(isEnglish ? `Delete the template “${template.name}”? Budgets already applied will not be deleted.` : 'Supprimer le modèle « ' + template.name + ' » ? Cela ne supprimera aucun budget déjà appliqué.', { title: isEnglish ? 'Delete budget template?' : 'Supprimer ce modèle ?', kind: 'danger', confirmLabel: isEnglish ? 'Delete template' : 'Supprimer le modèle' }))) return;
    try {
      await removeBudgetTemplate(template.id);
      setTemplates((current) => current.filter((item) => item.id !== template.id));
      setTemplateMessage(isEnglish ? 'Template deleted. Budgets already applied have been kept.' : 'Modèle supprimé. Les budgets déjà appliqués sont conservés.');
    } catch (error) {
      setTemplateMessage(isEnglish ? 'Could not delete this template.' : (error.message || 'Impossible de supprimer ce modèle.'));
    }
  };

  const deleteCompleteBudget = async () => {
    if (!user?.uid || selectedIncome === 'all' || !budgets.length || budgetsLoading || deletingCompleteBudget) return;
    setDeletingCompleteBudget(true);
    setDeleteCompleteBudgetFeedback('');
    try {
      // Le serveur supprime toute la répartition en une seule transaction,
      // après avoir revérifié la source et le mois. Les dépenses restent intactes.
      const result = await upsertBudgets(user.uid, {
        items: [],
        month,
        incomeSourceId: selectedIncome,
        replaceExisting: true,
      });
      const deletedCount = Number.isFinite(Number(result?.deletedCount)) ? Number(result.deletedCount) : budgets.length;
      setDetails(null);
      setEditing(null);
      setDeleteCompleteBudgetOpen(false);
      setDeleteCompleteBudgetFeedback(isEnglish
        ? deletedCount + ' envelope(s) deleted. Your expenses and income history are unchanged.'
        : deletedCount + ' enveloppe(s) supprimée(s). Tes dépenses et l’historique de ton revenu sont conservés.');
    } catch (error) {
      setDeleteCompleteBudgetOpen(false);
      setDeleteCompleteBudgetFeedback(error.message || (isEnglish
        ? 'Could not delete this complete budget.'
        : 'Impossible de supprimer toutes les enveloppes de ce budget.'));
    } finally {
      setDeletingCompleteBudget(false);
    }
  };

  const rebalanceExceededEnvelope = async () => {
    if (!user?.uid || selectedIncome === 'all' || !liveDetails?.budgetId || liveDetails.remaining >= 0 || reallocationBusy) return;
    const deficit = Math.ceil(Math.abs(Number(liveDetails.remaining) || 0));
    const donors = enriched
      .filter((item) => item.id !== liveDetails.id && item.budgetId && Number(item.remaining) > 0)
      .sort((a, b) => Number(a.spent > 0) - Number(b.spent > 0) || Number(b.remaining) - Number(a.remaining));
    const available = donors.reduce((sum, item) => sum + Math.floor(Number(item.remaining) || 0), 0);
    if (!donors.length || available <= 0) {
      setReallocationMessage(isEnglish ? 'No unused allocation is available in another envelope for this same income source.' : 'Aucune somme disponible dans une autre enveloppe de cette même source de revenus.');
      return;
    }
    const moveLimit = Math.min(deficit, available);
    const confirmed = await appConfirm(
      (isEnglish ? 'Move up to ' : 'Déplacer jusqu’à ') + formatCurrency(moveLimit) + (isEnglish ? ' from other envelopes linked to the same income. The total allocation and income source stay unchanged.' : ' depuis les autres enveloppes liées au même revenu. Le total alloué et la source de revenus restent inchangés.'),
      { title: isEnglish ? 'Rebalance this budget?' : 'Rééquilibrer ce budget ?', confirmLabel: isEnglish ? 'Rebalance' : 'Rééquilibrer' }
    );
    if (!confirmed) return;
    setReallocationBusy(true);
    setReallocationMessage('');
    const changed = [];
    try {
      let remaining = moveLimit;
      for (const donor of donors) {
        if (remaining <= 0) break;
        const original = Math.max(0, Math.floor(Number(donor.allocated) || 0));
        const move = Math.min(remaining, Math.floor(Number(donor.remaining) || 0));
        if (!move) continue;
        const nextAmount = original - move;
        changed.push({
          categoryId: donor.id,
          amount: original,
          value: donor.budgetValue,
          calculationType: donor.budgetCalculationType,
          frequency: donor.budgetFrequency,
          budgetId: donor.budgetId,
        });
        if (nextAmount > 0) {
          await upsertBudget(user.uid, { categoryId: donor.id, amount: nextAmount, value: nextAmount, calculationType: 'amount', frequency: 'monthly', month, incomeSourceId: selectedIncome });
        } else {
          await deleteBudget(user.uid, donor.budgetId);
        }
        remaining -= move;
      }
      const moved = moveLimit - remaining;
      if (moved <= 0) throw new Error(isEnglish ? 'No amount could be moved.' : 'Aucun montant n’a pu être transféré.');
      const targetAmount = Math.max(0, Math.floor(Number(liveDetails.allocated) || 0)) + moved;
      await upsertBudget(user.uid, { categoryId: liveDetails.id, amount: targetAmount, value: targetAmount, calculationType: 'amount', frequency: 'monthly', month, incomeSourceId: selectedIncome });
      setDetails(null);
      setReallocationMessage((isEnglish ? 'Transferred: ' : 'Montant transféré : ') + formatCurrency(moved) + (isEnglish ? '. Total allocation preserved.' : '. Le total alloué est conservé.'));
    } catch (error) {
      for (const row of changed.reverse()) {
        try {
          await upsertBudget(user.uid, { categoryId: row.categoryId, amount: row.amount, value: row.value ?? row.amount, calculationType: row.calculationType || 'amount', frequency: row.frequency || 'monthly', month, incomeSourceId: selectedIncome });
        } catch { /* rollback is best effort; surface the original error */ }
      }
      setReallocationMessage(error?.message || (isEnglish ? 'Rebalancing failed.' : 'Le rééquilibrage a échoué.'));
    } finally {
      setReallocationBusy(false);
    }
  };

  const onSave = async (e) => {
    e.preventDefault();
    const value = Number(amount);
    if (!value || value < 0) return;
    setSaving(true);
    setSaveError('');
    try {
      if (value === 0 && editing.budgetId) {
        await deleteBudget(user.uid, editing.budgetId);
      } else if (value > 0) {
        await upsertBudget(user.uid, {
          categoryId: editing.id,
          amount: value,
          month,
          incomeSourceId: selectedIncome,
        });
      }
      if (value > 0) setNextAction({ sequence: Date.now() });
      setEditing(null);
    } catch (error) {
      setSaveError(isEnglish ? 'Could not save this budget.' : (error.message || 'Impossible d’enregistrer ce budget.'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-4">
      {nextAction && <NextBestAction key={nextAction.sequence} actionKey="budget-saved" title={isEnglish ? 'Budget ready to follow' : 'Ton budget est prêt à être suivi'} description={isEnglish ? 'As you record expenses, Pata can compare actual spending with the amount you planned.' : 'Au fil de tes dépenses, Pata pourra comparer les montants réels à ce que tu as prévu.'} href="/expenses" cta={isEnglish ? 'View my expenses' : 'Voir mes dépenses'} />}
      <div className="pata-page-heading flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="pata-page-title text-2xl font-bold text-slate-900">Budgets</h1>
          {!budgetPremium && <p className="mt-1 text-xs text-slate-500">Créations de budgets et modèles : {usedBudgetQuota} / 2 ce mois-ci.</p>}
        </div>
        <div className="flex w-full flex-wrap gap-2 sm:w-auto">
          <Button type="button" size="sm" onClick={() => openCreateBudget()} disabled={!expenseCategories.length || !budgetIncomeSources.length || budgetQuotaReached}>
            <Plus size={14}/> Ajouter des enveloppes
          </Button>
          {selectedIncome !== 'all' && budgets.length > 0 && (
            <>
              <Button type="button" size="sm" variant="outline" onClick={openEditBudgetPlan} disabled={budgetsLoading || deletingCompleteBudget}>
                <Pencil size={14}/> Modifier tout le budget
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => { setDeleteCompleteBudgetFeedback(''); setDeleteCompleteBudgetOpen(true); }}
                disabled={budgetsLoading || deletingCompleteBudget}
                className="border-red-200 text-red-700 hover:bg-red-50 hover:text-red-800"
              >
                <Trash2 size={14}/> Supprimer tout le budget
              </Button>
            </>
          )}
          <Button type="button" variant="outline" size="sm" onClick={() => {
            const prompt = isEnglish
              ? `Analyze my Pata budget for ${month}. Profile: ${budgetPersona}. Recorded income: ${monthIncomes.reduce((sum, item) => sum + (Number(item.amount) || 0), 0)} XAF. Current allocation: ${enriched.map((item) => `${translateText(item.label, 'en')}: planned ${item.allocated} XAF, spent ${item.spent} XAF`).join('; ')}. Identify the categories with the highest spending, budget limits that are too high or too low, and realistic adjustments for this profile. Do not change anything without my approval.`
              : 'Analyse mon budget Pata du mois ' + month + '. Profil : ' + budgetPersona + '. Revenus enregistrés : ' + monthIncomes.reduce((sum, item) => sum + (Number(item.amount) || 0), 0) + ' FCFA. Répartition actuelle : ' + enriched.map((item) => item.label + ' : prévu ' + item.allocated + ' FCFA, dépensé ' + item.spent + ' FCFA').join('; ') + '. Repère les catégories qui consomment le plus, les enveloppes trop élevées ou trop basses et propose des ajustements réalistes adaptés à ce profil. Ne modifie rien sans mon accord.';
            window.dispatchEvent(new CustomEvent('pata:assistant-open', { detail: { prompt } }));
          }}><MessageCircle size={15}/> Analyser avec l’IA</Button>
          <select value={budgetPersona} onChange={(event) => setBudgetPersona(event.target.value)} aria-label="Profil pour la proposition de budget" className="h-10 rounded-lg border border-slate-300 bg-white px-3 text-xs">
            <option value="employee">Salarié</option>
            <option value="student">Élève / étudiant</option>
            <option value="self_employed">Indépendant</option>
            <option value="family">Foyer / famille</option>
            <option value="retired">Retraité</option>
          </select>
          <Button type="button" variant="outline" size="sm" onClick={openSuggestedBudget} data-pata-tour="budget-plan" disabled={!enriched.length}><Layers3 size={15}/> Proposer un budget</Button>
          <Button type="button" variant="outline" size="sm" onClick={openNewTemplate} disabled={!enriched.length || (!budgetPremium && budgetQuotaReached)}><BookmarkPlus size={15}/> Enregistrer un modèle</Button>
          <MonthPicker value={month} onChange={setMonth} className="w-full sm:w-auto" />
          <select
            value={selectedIncome}
            onChange={(e) => setSelectedIncome(e.target.value)}
            className="h-10 rounded-lg border border-slate-300 bg-white px-3 text-sm max-w-[200px]"
          >
            <option value="all">Tous les revenus (Global)</option>
            {monthIncomes.map(inc => (
              <option key={inc.id} value={inc.id}>{inc.source}</option>
            ))}
          </select>
        </div>
      </div>
      {deleteCompleteBudgetFeedback && <p role="status" className="rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-xs leading-5 text-slate-700">{deleteCompleteBudgetFeedback}</p>}
      {!incomesLoading && budgetIncomeSources.length === 0 && (
        <p role="status" className="rounded-xl border border-slate-200 bg-white/70 px-3 py-2.5 text-xs leading-5 text-slate-600">
          Aucun revenu de cette période ne possède un solde restant vérifié et positif. Pata masquera les revenus épuisés lors de la création d’un budget.
        </p>
      )}
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        <div className="min-w-0 rounded-xl border border-slate-200 bg-white px-3 py-2.5"><p className="text-[10px] leading-4 text-slate-500">Alloué</p><p className="mt-1 break-words text-sm font-extrabold tabular-nums text-slate-950 sm:text-base">{formatCurrency(totalAllocated)}</p></div>
        <div className="min-w-0 rounded-xl border border-slate-200 bg-white px-3 py-2.5"><p className="text-[10px] leading-4 text-slate-500">Dépensé</p><p className="mt-1 break-words text-sm font-extrabold tabular-nums text-slate-950 sm:text-base">{formatCurrency(totalSpent)}</p></div>
        <div className="min-w-0 rounded-xl border border-slate-200 bg-white px-3 py-2.5"><p className="text-[10px] leading-4 text-slate-500">Restant</p><p className={'mt-1 break-words text-sm font-extrabold tabular-nums sm:text-base ' + (budgetRemaining < 0 ? 'text-red-700' : 'text-brand-800')}>{formatCurrency(budgetRemaining)}</p></div>
        <div className="min-w-0 rounded-xl border border-slate-200 bg-white px-3 py-2.5"><p className="text-[10px] leading-4 text-slate-500">Enveloppes actives</p><p className="mt-1 text-sm font-extrabold tabular-nums text-slate-950 sm:text-base">{budgetedCategories.length}</p></div>
      </div>

      <section className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
        <div className="mb-3">
          <h2 className="text-sm font-bold text-slate-900">Objectifs par catégorie (facultatifs)</h2>
          <p className="mt-1 text-xs leading-5 text-slate-500">Définis une limite quotidienne, hebdomadaire ou mensuelle pour une catégorie. C’est facultatif : Pata ne crée aucun objectif sans ton choix.</p>
        </div>
        <form onSubmit={saveCategoryTarget} className="grid gap-2 sm:grid-cols-4">
          <select value={targetCategoryId} onChange={(event) => setTargetCategoryId(event.target.value)} className="h-10 rounded-xl border border-slate-200 bg-white px-3 text-sm">
            {expenseCategories.map((category) => <option key={category.id} value={category.id}>{category.name}</option>)}
          </select>
          <select value={targetPeriod} onChange={(event) => setTargetPeriod(event.target.value)} className="h-10 rounded-xl border border-slate-200 bg-white px-3 text-sm">
            <option value="daily">Par jour</option><option value="weekly">Par semaine</option><option value="monthly">Par mois</option>
          </select>
          <div><Input type="number" data-pata-money="true" min="1" step="1" value={targetAmount} onChange={(event) => setTargetAmount(event.target.value)} placeholder="Montant en FCFA" /><CalculatorLauncher value={targetAmount} onApply={setTargetAmount}/></div>
          <Button type="submit" disabled={savingTarget || !expenseCategories.length}>{savingTarget ? 'Enregistrement…' : 'Définir l’objectif'}</Button>
        </form>
        {targetMessage && <p role="status" className="mt-2 text-xs text-slate-600">{targetMessage}</p>}
        {categoryTargets.length > 0 && <div className="mt-4 flex flex-wrap gap-2">
          {categoryTargets.map((target) => {
            const category = expenseCategories.find((item) => item.id === target.categoryId);
            return <div key={target.categoryId + ':' + target.period} className="inline-flex items-center gap-2 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs">
              <span className="font-semibold text-slate-800">{category?.name || target.categoryId}</span>
              <span className="text-slate-600">{target.period === 'daily' ? 'jour' : target.period === 'weekly' ? 'semaine' : 'mois'} · {formatCurrency(target.amount)}</span>
              <button type="button" onClick={() => removeCategoryTarget(target)} disabled={savingTarget} className="font-semibold text-slate-500 hover:text-red-700" aria-label="Supprimer cet objectif">×</button>
            </div>;
          })}
        </div>}
      </section>

      {(templates.length > 0 || templatesLoading) && (
        <section className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
          <div className="mb-3 flex items-center justify-between gap-3">
            <div><h2 className="flex items-center gap-2 text-sm font-bold text-slate-900"><Layers3 size={16} className="text-brand-700"/> Mes modèles de budget</h2><p className="mt-1 text-xs text-slate-500">Réutilise une répartition enregistrée sans ressaisir chaque montant.</p></div>
            <span className="rounded-full bg-slate-100 px-2.5 py-1 text-[10px] font-semibold text-slate-600">{templates.length}</span>
          </div>
          {templatesLoading ? <p className="py-3 text-xs text-slate-500">Chargement des modèles…</p> : (
            <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
              {templates.map((template) => (
                <article key={template.id} className="rounded-xl border border-slate-200 bg-slate-50/60 p-3">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="truncate text-sm font-semibold text-slate-900">{template.name}</p>
                      <p className="mt-1 text-[11px] text-slate-500">{template.categoryCount || template.items?.length || 0} catégories · {formatCurrency((template.items || []).reduce((sum, item) => sum + (Number(item.amount) || 0), 0))}</p>
                    </div>
                    <div className="flex shrink-0 items-center gap-1">
                      <button type="button" onClick={() => openEditTemplate(template)} className="rounded-lg p-1.5 text-slate-500 hover:bg-white hover:text-brand-700" aria-label={'Modifier ' + template.name} title="Modifier le modèle"><Pencil size={14}/></button>
                      <button type="button" onClick={() => deleteTemplate(template)} className="rounded-lg p-1.5 text-slate-400 hover:bg-red-50 hover:text-red-600" aria-label={'Supprimer ' + template.name} title="Supprimer le modèle"><Trash2 size={14}/></button>
                    </div>
                  </div>
                  <Button type="button" size="sm" className="mt-3 w-full" onClick={() => applyTemplate(template)} disabled={Boolean(applyingTemplate)}>{applyingTemplate === template.id ? 'Application…' : 'Appliquer à cette période'}</Button>
                </article>
              ))}
            </div>
          )}
          {templateMessage && <p role="status" className="mt-3 rounded-lg bg-brand-50 px-3 py-2 text-xs text-brand-800">{templateMessage}</p>}
        </section>
      )}

      {!budgetsLoading && selectedIncome !== 'all' && budgetIncomeSources.some((income) => income.id === selectedIncome) && budgetedCategories.length === 0 && (
        <section className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-brand-100 bg-[#edf6ef]/80 p-4">
          <div className="min-w-0">
            <p className="text-sm font-bold text-slate-900">Aucun budget pour {monthIncomes.find((income) => income.id === selectedIncome)?.source || 'ce revenu'}</p>
            <p className="mt-1 text-xs text-slate-600">Crée ses enveloppes ici, sans quitter cette page.</p>
          </div>
          <Button type="button" size="sm" onClick={() => openCreateBudget(selectedIncome)} disabled={budgetQuotaReached || !budgetIncomeSources.length}>
            <Plus size={14}/> Créer son budget
          </Button>
        </section>
      )}

      {totalAllocated === 0 && selectedIncome === 'all' && (
        <EmptyState
          icon={PiggyBank}
          title="Aucun budget défini"
          description="Crée directement ici tes premières enveloppes et relie-les à une source de revenus."
        />
      )}

      {spendingInsights.length > 0 && (
        <section className="pata-surface-card rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:p-5">
          <div className="mb-4 flex items-start justify-between gap-3">
            <div>
              <h2 className="text-base font-extrabold tracking-tight text-slate-900">{isEnglish ? 'Where does your money go?' : 'Où part ton argent ?'}</h2>
              <p className="mt-1 text-xs leading-5 text-slate-500">{isEnglish ? 'Your highest spending categories this month.' : 'Les catégories dans lesquelles tu dépenses le plus ce mois-ci.'}</p>
            </div>
            <span className="shrink-0 rounded-lg bg-emerald-50 px-2.5 py-1.5 text-[10px] font-bold text-emerald-800">{isEnglish ? 'TOP 6' : 'TOP 6'}</span>
          </div>
          <div className="space-y-3">
            {spendingInsights.map((category, index) => {
              const share = totalSpent > 0 ? Math.round((Number(category.spent) / totalSpent) * 100) : 0;
              const barWidth = highestCategorySpend > 0 ? Math.max(3, (Number(category.spent) / highestCategorySpend) * 100) : 0;
              return (
                <button
                  key={category.id}
                  type="button"
                  onClick={() => setDetails(category)}
                  className="group block w-full rounded-xl px-2 py-2 text-left transition hover:bg-slate-50 active:scale-[.995]"
                  aria-label={(isEnglish ? 'View spending details for ' : 'Voir les dépenses de la catégorie ') + translateText(category.label, language)}
                >
                  <span className="mb-1.5 flex items-center justify-between gap-3">
                    <span className="flex min-w-0 items-center gap-2">
                      <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-lg text-[10px] font-extrabold" style={{ backgroundColor: (category.color || '#075b43') + '18', color: category.color || '#075b43' }}>{index + 1}</span>
                      <span className="truncate text-sm font-semibold text-slate-800">{translateText(category.label, language)}</span>
                    </span>
                    <span className="shrink-0 text-right">
                      <strong className="block text-sm font-extrabold tabular-nums text-slate-900">{formatCurrency(category.spent)}</strong>
                      <span className="text-[10px] font-medium text-slate-400">{share}% {isEnglish ? 'of spending' : 'des dépenses'}</span>
                    </span>
                  </span>
                  <span className="block h-2 overflow-hidden rounded-full bg-slate-100">
                    <span className="block h-full rounded-full transition-all duration-300" style={{ width: barWidth + '%', backgroundColor: category.color || '#075b43' }}/>
                  </span>
                </button>
              );
            })}
          </div>
          <p className="mt-3 border-t border-slate-100 pt-3 text-[11px] text-slate-500">{isEnglish ? 'Tap a category to open its transactions and budget details.' : 'Appuie sur une catégorie pour consulter ses opérations et les détails de son budget.'}</p>
        </section>
      )}

      <div className="grid gap-3 sm:grid-cols-2">
        {budgetedCategories.map((c) => (
          <Card
            key={c.id}
            onPointerDown={(event) => startBudgetLongPress(event, c)}
            onPointerUp={clearPinPressTimer}
            onPointerLeave={clearPinPressTimer}
            onPointerCancel={clearPinPressTimer}
            onContextMenu={(event) => { event.preventDefault(); suppressPinClickRef.current = true; setPinMenuId(c.id); }}
          >
            <button type="button" data-pin-long-press="true" onClick={(event) => openBudgetDetails(event, c)} className="mb-2 flex w-full items-start justify-between text-left rounded-lg focus:outline-none focus:ring-2 focus:ring-brand-300">
              <div className="flex items-center gap-2">
                <span className="h-2.5 w-2.5 rounded-full" style={{ backgroundColor: c.color }} />
                <p className="text-sm font-semibold text-slate-800">{translateText(c.label, language)}</p>{c.isPinned && <Pin size={12} className="fill-current text-brand-600" aria-label="Épinglé"/>}
              </div>
              <span className="inline-flex items-center gap-1 text-xs text-slate-400">Détails <ChevronRight size={14} /></span>
            </button>
            <div className="mb-2 flex items-start justify-end">
              <button
                onClick={(event) => { event.stopPropagation(); setSaveError(''); openEdit(c); }}
                disabled={!c.budgetId && budgetQuotaReached}
                className={`rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700 ${!c.budgetId && budgetQuotaReached ? 'cursor-not-allowed opacity-30' : ''}`}
                aria-label="Modifier ou définir le budget"
                title={!c.budgetId && budgetQuotaReached ? 'Limite gratuite atteinte' : 'Modifier le budget'}
              >
                <Pencil size={14} />
              </button>
            </div>
            <div className="mb-2 flex items-baseline justify-between">
              <p className="text-lg font-bold text-slate-900">
                {formatCurrency(c.spent)}
                <span className="ml-1 text-xs font-normal text-slate-500">
                  / {formatCurrency(c.allocated)}
                </span>
              </p>
              <p
                className={
                  c.remaining < 0
                    ? 'text-xs font-semibold text-red-600'
                    : 'text-xs font-semibold text-brand-600'
                }
              >
                {c.remaining < 0
                  ? (isEnglish ? `${formatCurrency(Math.abs(c.remaining))} over budget` : `${formatCurrency(Math.abs(c.remaining))} dépassé`)
                  : (isEnglish ? `${formatCurrency(c.remaining)} remaining` : `${formatCurrency(c.remaining)} restant`)}
              </p>
            </div>
            <ProgressBar
              value={Math.min(100, c.usage)}
              color={c.usage > 100 ? '#ef4444' : c.usage > 80 ? '#f59e0b' : c.color}
            />
          {pinMenuId === c.id && (
              <div className="mt-3 flex justify-end border-t border-slate-100 pt-2">
                <button type="button" onClick={() => toggleBudgetPinned(c)} disabled={pinSavingId === c.id} className="inline-flex min-h-9 items-center gap-2 rounded-lg border border-brand-200 bg-brand-50 px-3 text-xs font-semibold text-brand-800 disabled:opacity-50">
                  <Pin size={13} className={c.isPinned ? 'fill-current' : ''}/>{c.isPinned ? 'Désépingler' : 'Épingler'}
                </button>
              </div>
            )}
          </Card>
        ))}
      </div>

      {budgetQuotaReached && <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-200 bg-amber-50 p-3"><p className="text-xs text-amber-800">Tu as utilisé les deux créations gratuites de budgets ou de modèles ce mois-ci. Tu peux toujours modifier tes modèles déjà enregistrés et tes enveloppes existantes.</p><Button size="sm" onClick={() => window.location.assign('/premium')}>Passer à Premium</Button></div>}

      <Modal open={templateModalOpen} onClose={() => { setTemplateModalOpen(false); setEditingTemplateId(null); }} title={editingTemplateId ? "Modifier le modèle de budget" : "Enregistrer un modèle de budget"} className="max-w-xl">
        <form onSubmit={onSaveTemplate} className="space-y-3">
          <div className="rounded-xl bg-brand-50 p-3 text-xs leading-5 text-brand-900">Le modèle conserve, pour chaque catégorie, le montant ou le pourcentage et la fréquence choisis. À l’application, Pata recalcule les montants selon le revenu sélectionné. Modifier ce modèle ne change pas les budgets déjà appliqués.</div>
          <Input label="Nom du modèle" placeholder="Ex. Budget personnel mensuel" maxLength="70" required value={templateName} onChange={(event) => setTemplateName(event.target.value)}/>
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 px-3 py-2.5">
            <p className="text-xs text-slate-500">{templateItems.length} catégories conservées</p>
            <strong className="text-xs text-slate-800">Total calculé : {formatCurrency(templatePlan.total)}</strong>
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => setTemplateItems((current) => {
                const category = expenseCategories.find((candidate) => !current.some((item) => item.categoryId === candidate.id));
                if (!category || current.length >= 30) return current;
                return [...current, {
                  categoryId: category.id,
                  label: category.label || category.name || category.id,
                  value: '',
                  calculationType: 'amount',
                  frequency: 'monthly',
                }];
              })}
              disabled={templateItems.length >= 30 || !expenseCategories.some((category) => !templateItems.some((item) => item.categoryId === category.id))}
            >
              <Plus size={14}/> Ajouter une catégorie
            </Button>
          </div>
          <div className="max-h-[48dvh] space-y-2 overflow-y-auto rounded-xl border border-slate-200 p-2">
            {templateItems.map((item, index) => {
              const value = item.value ?? item.amount ?? '';
              const calculated = templatePlan.rows[index];
              return (
                <section key={item.categoryId} className="space-y-2 rounded-lg border border-slate-100 p-2">
                  <div className="flex items-center gap-2">
                    <label className="min-w-0 flex-1 text-[11px] font-semibold text-slate-600">
                      Catégorie
                      <select
                        required
                        value={item.categoryId}
                        onChange={(event) => {
                          const selected = expenseCategories.find((category) => category.id === event.target.value);
                          setTemplateItems((current) => current.map((row, rowIndex) => rowIndex === index
                            ? { ...row, categoryId: event.target.value, label: selected?.label || selected?.name || event.target.value }
                            : row));
                        }}
                        className="mt-1 h-9 w-full rounded-lg border border-slate-200 bg-white px-2 text-xs font-medium text-slate-800"
                      >
                        {expenseCategories.map((category) => (
                          <option
                            key={category.id}
                            value={category.id}
                            disabled={templateItems.some((row, rowIndex) => rowIndex !== index && row.categoryId === category.id)}
                          >
                            {translateText(category.label || category.name || category.id, language)}
                          </option>
                        ))}
                      </select>
                    </label>
                    <button
                      type="button"
                      onClick={() => setTemplateItems((current) => current.filter((_, rowIndex) => rowIndex !== index))}
                      aria-label="Retirer cette catégorie du modèle"
                      title="Retirer cette catégorie"
                      className="mt-4 grid h-9 w-9 shrink-0 place-items-center rounded-lg text-slate-400 hover:bg-red-50 hover:text-red-600"
                    >
                      <Trash2 size={14}/>
                    </button>
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <label className="block text-[11px] font-semibold text-slate-600">
                      Calcul
                      <select
                        value={item.calculationType || 'amount'}
                        onChange={(event) => setTemplateItems((current) => current.map((row, rowIndex) => rowIndex === index ? { ...row, calculationType: event.target.value } : row))}
                        className="mt-1 h-9 w-full rounded-lg border border-slate-200 bg-white px-2 text-xs"
                      >
                        <option value="amount">Montant en FCFA</option>
                        <option value="percentage">Pourcentage du revenu</option>
                      </select>
                    </label>
                    <label className="block text-[11px] font-semibold text-slate-600">
                      Fréquence
                      <select
                        value={item.frequency || 'monthly'}
                        onChange={(event) => setTemplateItems((current) => current.map((row, rowIndex) => rowIndex === index ? { ...row, frequency: event.target.value } : row))}
                        className="mt-1 h-9 w-full rounded-lg border border-slate-200 bg-white px-2 text-xs"
                      >
                        <option value="daily">Par jour</option>
                        <option value="weekly">Par semaine</option>
                        <option value="monthly">Par mois</option>
                      </select>
                    </label>
                    <label className="col-span-2 block text-[11px] font-semibold text-slate-600">
                      {item.calculationType === 'percentage' ? 'Pourcentage par période (%)' : 'Montant par période (FCFA)'}
                      <input
                        data-pata-money={item.calculationType === 'amount' ? 'true' : 'false'}
                        type="number"
                        min="0"
                        max={item.calculationType === 'percentage' ? '100' : '1000000000'}
                        step={item.calculationType === 'percentage' ? '0.1' : '1'}
                        inputMode="decimal"
                        value={value}
                        onChange={(event) => setTemplateItems((current) => current.map((row, rowIndex) => rowIndex === index ? { ...row, value: event.target.value } : row))}
                        className="mt-1 h-9 w-full rounded-lg border border-slate-200 bg-white px-2.5 text-right text-sm font-semibold text-slate-800 outline-none focus:border-brand-500 focus:ring-2 focus:ring-brand-100"
                        aria-label={'Budget ' + item.label}
                      />
                    </label>
                    {item.calculationType === 'amount' && <CalculatorLauncher value={value} onApply={(result) => setTemplateItems((current) => current.map((row, rowIndex) => rowIndex === index ? { ...row, value: result } : row))}/>}
                  </div>
                  <div className="flex items-center justify-between gap-2 rounded-lg bg-slate-50 px-2.5 py-2 text-[11px]">
                    <span className="text-slate-500">Équivalent mensuel</span>
                    <strong className="tabular-nums text-slate-800">{formatCurrency(calculated?.amount || 0)}</strong>
                  </div>
                </section>
              );
            })}
            {!templateItems.length && <p className="rounded-lg border border-dashed border-slate-200 p-3 text-center text-xs text-slate-500">Aucune catégorie. Ajoute une enveloppe pour commencer ce modèle.</p>}
          </div>
          {templateMessage && <p role="alert" className="text-xs text-red-600">{templateMessage}</p>}
          <Button type="submit" className="w-full" disabled={savingTemplate || !templateName.trim() || !templateItems.length || templatePlan.rows.some((item) => !item.valid)}>
            {savingTemplate ? 'Enregistrement…' : editingTemplateId ? 'Enregistrer les modifications' : applySuggestedAfterSave ? 'Valider et appliquer ce budget' : 'Enregistrer le modèle'}
          </Button>
        </form>
      </Modal>
      <ConfirmDialog
        open={deleteCompleteBudgetOpen}
        onClose={() => { if (!deletingCompleteBudget) setDeleteCompleteBudgetOpen(false); }}
        onConfirm={deleteCompleteBudget}
        title={isEnglish ? 'Delete this complete budget?' : 'Supprimer tout ce budget ?'}
        message={isEnglish
          ? 'This permanently removes all ' + budgets.length + ' envelopes assigned to “' + (selectedBudgetIncome?.source || 'this income') + '” for ' + month + ' (' + formatCurrency(budgets.reduce((sum, item) => sum + (Number(item.amount) || 0), 0)) + ' allocated). Expense records, the income source and its history will be kept. This cannot be undone.'
          : 'Cette action supprimera définitivement les ' + budgets.length + ' enveloppe(s) rattachée(s) au revenu « ' + (selectedBudgetIncome?.source || 'ce revenu') + ' » pour ' + month + ' (' + formatCurrency(budgets.reduce((sum, item) => sum + (Number(item.amount) || 0), 0)) + ' alloué). Les dépenses, la source de revenu et son historique seront conservés. Cette action ne peut pas être annulée.'}
        confirmWord={isEnglish ? 'DELETE' : 'SUPPRIMER'}
        confirmLabel={isEnglish ? 'Delete all envelopes' : 'Supprimer toutes les enveloppes'}
        busy={deletingCompleteBudget}
      />
      <Modal open={!!liveDetails} onClose={() => setDetails(null)} title={liveDetails ? (isEnglish ? `Budget details — ${translateText(liveDetails.label, 'en')}` : `Détail du budget — ${translateText(liveDetails.label, language)}`) : ''} className="max-w-xl">
        {liveDetails && (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-xs text-slate-500">{translateText(liveDetails.label, language)} · {month}</p>
              <span className="rounded-lg bg-slate-100 px-2.5 py-1 text-[10px] font-semibold text-slate-600">
                {liveDetails.budgetFrequency === 'daily' ? 'Base quotidienne' : liveDetails.budgetFrequency === 'weekly' ? 'Base hebdomadaire' : 'Base mensuelle'}
              </span>
            </div>
            <div className="grid grid-cols-3 gap-2">
              <div className="rounded-lg bg-slate-50 p-3"><p className="text-[11px] text-slate-500">Alloué</p><p className="mt-1 text-sm font-bold text-slate-900">{formatCurrency(liveDetails.allocated)}</p></div>
              <div className="rounded-lg bg-slate-50 p-3"><p className="text-[11px] text-slate-500">Dépensé</p><p className="mt-1 text-sm font-bold text-red-600">{formatCurrency(liveDetails.spent)}</p></div>
              <div className="rounded-lg bg-slate-50 p-3"><p className="text-[11px] text-slate-500">Restant</p><p className={`mt-1 text-sm font-bold ${liveDetails.remaining < 0 ? 'text-red-600' : 'text-emerald-700'}`}>{formatCurrency(liveDetails.remaining)}</p></div>
            </div>
            {liveDetails.remaining < 0 && (
              <section className="rounded-xl border border-rose-200 bg-rose-50/70 p-3">
                <p className="text-sm font-bold text-rose-900">{isEnglish ? 'This envelope is over budget' : 'Cette enveloppe a dépassé son budget'}</p>
                <p className="mt-1 text-xs leading-5 text-rose-800">
                  {isEnglish ? 'Overrun: ' + formatCurrency(Math.abs(liveDetails.remaining)) + '. Pata can move unused amounts from other envelopes tied to the same income source.' : 'Dépassement : ' + formatCurrency(Math.abs(liveDetails.remaining)) + '. Pata peut transférer les sommes non utilisées d’autres enveloppes liées à cette même source de revenus.'}
                </p>
                {selectedIncome === 'all' ? (
                  <p className="mt-2 text-xs text-rose-800">{isEnglish ? 'Select a specific income source to safely rebalance its envelopes.' : 'Sélectionne une source de revenus précise pour rééquilibrer ses enveloppes sans mélanger les sources.'}</p>
                ) : (
                  <Button type="button" size="sm" className="mt-3 w-full" onClick={rebalanceExceededEnvelope} disabled={reallocationBusy}>
                    {reallocationBusy ? (isEnglish ? 'Rebalancing…' : 'Rééquilibrage…') : (isEnglish ? 'Move unused amounts from other envelopes' : 'Réaffecter depuis les autres enveloppes')}
                  </Button>
                )}
                {reallocationMessage && <p role="status" className="mt-2 text-xs leading-5 text-rose-800">{reallocationMessage}</p>}
              </section>
            )}
            <div className="rounded-lg border border-slate-200 p-3">
              <div className="flex justify-between text-xs text-slate-500"><span>Consommation</span><strong>{liveDetails.usage.toFixed(0)} %</strong></div>
              <ProgressBar value={Math.min(100, liveDetails.usage)} color={liveDetails.usage > 100 ? '#ef4444' : liveDetails.usage > 80 ? '#f59e0b' : liveDetails.color} />
              <p className="mt-2 text-xs leading-5 text-slate-500">{liveDetails.remaining < 0 ? `Tu as dépassé cette enveloppe de ${formatCurrency(Math.abs(liveDetails.remaining))}.` : `Il te reste ${formatCurrency(liveDetails.remaining)} pour cette catégorie.`}</p>
            </div>

            <section className="rounded-xl border border-brand-100 bg-brand-50/50 p-3">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div>
                  <h3 className="text-sm font-semibold text-slate-900">Prévision au rythme de tes dépenses</h3>
                  <p className="mt-1 text-[11px] leading-5 text-slate-600">Pata compte aussi les jours où tu n’as rien dépensé. La moyenne reflète donc ton rythme sur le calendrier, pas seulement les jours d’achat.</p>
                </div>
                {detailsRunway?.confidence && detailsRunway.confidence !== 'none' && (
                  <span className="rounded-lg bg-white px-2 py-1 text-[10px] font-semibold text-slate-600">
                    Fiabilité {detailsRunway.confidence === 'high' ? 'bonne' : detailsRunway.confidence === 'medium' ? 'moyenne' : 'limitée'}
                  </span>
                )}
              </div>
              {!isCurrentBudgetMonth ? (
                <p className="mt-3 rounded-lg bg-white/80 p-3 text-xs leading-5 text-slate-600">Les projections à 3, 7 et 30 jours sont réservées au mois en cours. Les dépenses historiques et leurs dates restent consultables ci-dessous.</p>
              ) : !detailsRunway?.hasUsablePace ? (
                <p className="mt-3 rounded-lg bg-white/80 p-3 text-xs leading-5 text-slate-600">
                  {liveDetails.remaining <= 0
                    ? 'Cette enveloppe est déjà épuisée.'
                    : 'Pas encore assez de dépenses datées dans cette enveloppe pour estimer une vitesse fiable. La prévision apparaîtra dès que Pata aura observé tes premières dépenses.'}
                </p>
              ) : (
                <>
                  <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4">
                    <div className="rounded-lg bg-white p-2.5"><p className="text-[10px] text-slate-500">Moyenne par jour</p><p className="mt-1 text-sm font-bold text-slate-900">{formatCurrency(detailsRunway.averageDailySpend)}</p></div>
                    <div className="rounded-lg bg-white p-2.5"><p className="text-[10px] text-slate-500">Jours avec dépense</p><p className="mt-1 text-sm font-bold text-slate-900">{detailsRunway.spendingDays} / {detailsRunway.observedDays}</p></div>
                    <div className="rounded-lg bg-white p-2.5"><p className="text-[10px] text-slate-500">Moyenne par jour actif</p><p className="mt-1 text-sm font-bold text-slate-900">{formatCurrency(detailsRunway.averageSpendPerActiveDay)}</p></div>
                    <div className="rounded-lg bg-white p-2.5"><p className="text-[10px] text-slate-500">Fréquence observée</p><p className="mt-1 text-sm font-bold text-slate-900">{detailsRunway.spendingDaysPerWeek.toLocaleString(isEnglish ? 'en-GB' : 'fr-FR', { maximumFractionDigits: 1 })} j/sem.</p></div>
                  </div>
                  <div className="mt-3 rounded-lg bg-white p-3">
                    <p className="text-[11px] font-medium text-slate-500">Épuisement estimé</p>
                    <p className="mt-1 text-sm font-bold text-slate-900">
                      {detailsRunway.daysUntilEmpty === 0
                        ? 'Enveloppe déjà épuisée'
                        : detailsRunway.daysUntilEmpty == null
                          ? 'Estimation indisponible'
                          : `Dans environ ${detailsRunway.daysUntilEmpty} jour(s), vers le ${formatBudgetDate(detailsRunway.estimatedExhaustionDate, language)}`}
                    </p>
                    <p className="mt-1 text-[10px] leading-4 text-slate-500">Estimation calculée à partir de ${detailsRunway.expenseCount} opération(s), sur ${detailsRunway.observedDays} jour(s) calendaires depuis la première dépense.</p>
                  </div>
                  <div className="mt-3 grid grid-cols-3 gap-2">
                    {detailsRunway.projections.map((projection) => (
                      <div key={projection.days} className="rounded-lg border border-brand-100 bg-white p-2.5">
                        <p className="text-[10px] text-slate-500">Dans ${projection.days} jours</p>
                        <p className={`mt-1 text-sm font-bold ${projection.projectedRemaining < 0 ? 'text-red-600' : 'text-emerald-700'}`}>
                          {projection.projectedRemaining < 0
                            ? `Déficit ${formatCurrency(Math.abs(projection.projectedRemaining))}`
                            : formatCurrency(projection.projectedRemaining)}
                        </p>
                        <p className="mt-1 text-[10px] text-slate-400">Sorties estimées : {formatCurrency(projection.projectedSpend)}</p>
                      </div>
                    ))}
                  </div>
                </>
              )}
            </section>

            <div>
              <div className="mb-2 flex items-center justify-between gap-3">
                <h3 className="text-sm font-semibold text-slate-800">Dépenses détaillées</h3>
                <span className="text-xs text-slate-500">{liveDetails.expenses.length} ligne(s) · {detailsRunway?.expenseCount ?? 0} opération(s) observée(s)</span>
              </div>
              {liveDetails.expenses.length === 0 ? (
                <p className="rounded-lg bg-slate-50 p-3 text-sm text-slate-500">Aucune dépense dans cette catégorie pour ce mois.</p>
              ) : (
                <ul className="max-h-80 divide-y divide-slate-100 overflow-y-auto rounded-lg border border-slate-100">
                  {liveDetails.expenses.slice().sort((a, b) => String(b.date || '').localeCompare(String(a.date || ''))).map((expense) => {
                    const expenseCategory = expenseCategories.find((category) => category.id === normalizeExpenseCategoryId(expense.categoryId));
                    const title = expense.title || expense.name || expense.description || expense.note || expense.details || liveDetails.label;
                    const metadata = [
                      formatBudgetDate(expense.date, language),
                      expenseCategory?.name ? translateText(expenseCategory.name, language) : translateText(liveDetails.label, language),
                      expense.paymentMethod ? 'Mode : ' + translateText(expense.paymentMethod, language) : '',
                      expense.incomeSourceName || (selectedBudgetIncome?.source && selectedIncome !== 'all' ? selectedBudgetIncome.source : ''),
                    ].filter(Boolean);
                    return (
                      <li key={expense.id} className="flex items-start justify-between gap-3 px-3 py-3">
                        <div className="min-w-0 flex-1">
                          <p className="break-words text-sm font-semibold text-slate-800">{title}</p>
                          <p className="mt-1 text-[10px] leading-4 text-slate-500">{metadata.join(' · ')}</p>
                          {(expense.details && expense.details !== title) && <p className="mt-1 whitespace-pre-wrap break-words text-[11px] leading-4 text-slate-600">{expense.details}</p>}
                          {(expense.locationLabel) && <p className="mt-1 text-[10px] text-slate-400">{expense.locationLabel}</p>}
                        </div>
                        <strong className="shrink-0 text-sm font-bold text-slate-900">{formatCurrency(expense.amount)}</strong>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
            <Button type="button" className="w-full" onClick={() => { const prompt = isEnglish ? `Help me improve my ${liveDetails.label} budget for ${month}. Planned amount: ${liveDetails.allocated} XAF. Recorded expenses: ${liveDetails.spent} XAF. Remaining: ${liveDetails.remaining} XAF. Average daily spend: ${detailsRunway?.averageDailySpend || 0} XAF. Estimated days remaining: ${detailsRunway?.daysUntilEmpty ?? 'unavailable'}. Analyze the transactions and suggest realistic changes without modifying my data.` : `Aide-moi à améliorer mon budget ${liveDetails.label} pour ${month}. Montant prévu : ${liveDetails.allocated} FCFA. Dépenses enregistrées : ${liveDetails.spent} FCFA. Reste : ${liveDetails.remaining} FCFA. Dépense quotidienne moyenne observée : ${detailsRunway?.averageDailySpend || 0} FCFA. Épuisement estimé dans : ${detailsRunway?.daysUntilEmpty ?? 'indisponible'} jour(s). Analyse les opérations et propose des changements réalistes sans modifier mes données.`; window.dispatchEvent(new CustomEvent('pata:assistant-open', { detail: { prompt } })); setDetails(null); }}>
              <MessageCircle size={15} /> Demander conseil à Mč
            </Button>
          </div>
        )}
      </Modal>

      <Modal
        open={createBudgetOpen}
        onClose={() => { if (!creatingBudget) { setCreateBudgetOpen(false); setCreateBudgetMode('create'); } }}
        title={createBudgetMode === 'edit' ? 'Modifier tout le budget' : 'Ajouter des enveloppes'}
        className="max-w-xl"
      >
        <form onSubmit={onCreateBudget} className="space-y-4">
          <label className="block text-xs font-semibold text-slate-700">
            Source de revenus
            <select
              required
              disabled={creatingBudget || createBudgetMode === 'edit'}
              value={createBudgetIncomeSourceId}
              onChange={(event) => {
                setCreateBudgetIncomeSourceId(event.target.value);
                setSelectedIncome(event.target.value);
              }}
              className="pata-field mt-1 h-11 w-full rounded-xl border px-3 text-sm font-normal text-slate-800 outline-none focus:border-brand-500"
            >
              {budgetIncomeSources.map((income) => (
                <option key={income.id} value={income.id}>
                  {(income.source || 'Revenu') + ' · ' + (income.balanceAvailable === true ? formatCurrency(income.remaining) + ' restant' : 'solde à vérifier')}
                </option>
              ))}
            </select>
          </label>

          {createBudgetIncome && (
            <div className="rounded-xl border border-brand-100 bg-brand-50/70 p-3">
              <div className="flex items-center justify-between gap-3">
                <span className="text-xs font-medium text-slate-600">Solde réellement restant après les dépenses</span>
                <strong className="text-sm font-extrabold tabular-nums text-slate-900">{createBudgetIncome.balanceAvailable === true ? formatCurrency(createBudgetIncome.remaining) : 'À vérifier'}</strong>
              </div>
              {budgetsLoading || selectedIncome !== createBudgetIncomeSourceId ? (
                <p className="mt-2 text-[11px] text-slate-500">Pata vérifie les enveloppes déjà prévues pour ce revenu…</p>
              ) : (
                <>
                  <div className="mt-2 flex items-center justify-between gap-3 text-[11px] text-slate-500">
                    <span>Réservé dans les autres enveloppes (non dépensé)</span>
                    <strong className="tabular-nums text-slate-700">{createBudgetIncome.balanceAvailable === true ? formatCurrency(Math.max(0, Number(createBudgetIncome.remaining) - createBudgetAvailableToAllocate)) : 'À vérifier'}</strong>
                  </div>
                  <div className="mt-2 flex items-center justify-between gap-3 border-t border-brand-100 pt-2 text-xs">
                    <span className="font-semibold text-slate-700">Disponible pour ce plan</span>
                    <strong className="font-extrabold tabular-nums text-brand-800">{createBudgetIncome.balanceAvailable === true ? formatCurrency(createBudgetAvailableToAllocate) : 'À vérifier'}</strong>
                  </div>
                </>
              )}
            </div>
          )}

          <div className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="min-w-0 flex-1">
                <p className="text-sm font-bold text-slate-800">Enveloppes par catégorie</p>
                <p className="mt-0.5 text-[11px] leading-4 text-slate-500">Pour chaque catégorie, choisis un montant ou un pourcentage du revenu, puis une fréquence. Pata affiche l’équivalent en FCFA avant validation.</p>
              </div>
              <div className="flex shrink-0 flex-wrap gap-1">
                <Button type="button" size="sm" variant="outline" onClick={suggestCreateBudgetPlan}
                  disabled={creatingBudget || !createBudgetIncome || Number(createBudgetIncome.amount) <= 0}>
                  <Sparkles size={14}/> Me proposer une répartition
                </Button>
                <button
                  type="button"
                  onClick={() => setCreateBudgetItems((current) => [...current, {
                    categoryId: expenseCategories.find((category) => !current.some((item) => item.categoryId === category.id))?.id || '',
                    value: '',
                    calculationType: 'amount',
                    frequency: 'monthly',
                  }])}
                  disabled={createBudgetItems.length >= expenseCategories.length || createBudgetItems.length >= 30}
                  className="inline-flex min-h-9 shrink-0 items-center gap-1 rounded-lg px-2 text-xs font-bold text-brand-700 hover:bg-brand-50 disabled:opacity-40"
                >
                  <Plus size={14}/> Ajouter
                </button>
              </div>
            </div>
            {createBudgetSuggestionMessage && (
              <p role="status" className="rounded-lg border border-brand-100 bg-brand-50/70 px-3 py-2 text-[11px] leading-5 text-brand-900">
                {createBudgetSuggestionMessage} La proposition reste modifiable et rien n’est enregistré avant ton clic sur « Enregistrer les enveloppes ».
              </p>
            )}
            <div className="max-h-[48dvh] space-y-2 overflow-y-auto pr-1">
              {createBudgetItems.map((item, index) => {
                const calculated = createBudgetPlan.rows[index];
                const frequencyLabel = item.frequency === 'daily' ? 'par jour' : item.frequency === 'weekly' ? 'par semaine' : 'par mois';
                const perPeriodAmount = item.calculationType === 'percentage'
                  ? Math.round(createBudgetAvailableToAllocate * (Number(item.value) || 0) / 100)
                  : Number(item.value) || 0;
                return (
                  <section key={index} className="space-y-2 rounded-xl border border-slate-200 p-3">
                    <div className="flex items-center gap-2">
                      <label className="min-w-0 flex-1 text-[11px] font-semibold text-slate-600">
                        Catégorie
                        <select
                          required
                          value={item.categoryId}
                          onChange={(event) => setCreateBudgetItems((current) => current.map((row, rowIndex) => rowIndex === index ? { ...row, categoryId: event.target.value } : row))}
                          className="pata-field mt-1 h-10 w-full min-w-0 rounded-lg border px-2 text-xs font-medium text-slate-800 outline-none"
                        >
                          <option value="">Choisir une catégorie</option>
                          {expenseCategories.map((category) => (
                            <option
                              key={category.id}
                              value={category.id}
                              disabled={createBudgetItems.some((row, rowIndex) => rowIndex !== index && row.categoryId === category.id)}
                            >
                              {translateText(category.label, language)}
                            </option>
                          ))}
                        </select>
                      </label>
                      <button
                        type="button"
                        onClick={() => setCreateBudgetItems((current) => current.filter((_, rowIndex) => rowIndex !== index))}
                        aria-label="Retirer cette catégorie"
                        className="mt-4 grid h-9 w-9 shrink-0 place-items-center rounded-lg text-slate-400 hover:bg-red-50 hover:text-red-600"
                      >
                        <Trash2 size={14}/>
                      </button>
                    </div>
                    <div className="grid grid-cols-2 gap-2">
                      <label className="block text-[11px] font-semibold text-slate-600">
                        Calcul
                        <select
                          value={item.calculationType || 'amount'}
                          onChange={(event) => setCreateBudgetItems((current) => current.map((row, rowIndex) => rowIndex === index ? { ...row, calculationType: event.target.value } : row))}
                          className="mt-1 h-10 w-full rounded-lg border border-slate-200 bg-white px-2 text-xs font-medium"
                        >
                          <option value="amount">Montant en FCFA</option>
                          <option value="percentage">Pourcentage du revenu</option>
                        </select>
                      </label>
                      <label className="block text-[11px] font-semibold text-slate-600">
                        Fréquence
                        <select
                          value={item.frequency || 'monthly'}
                          onChange={(event) => setCreateBudgetItems((current) => current.map((row, rowIndex) => rowIndex === index ? { ...row, frequency: event.target.value } : row))}
                          className="mt-1 h-10 w-full rounded-lg border border-slate-200 bg-white px-2 text-xs font-medium"
                        >
                          <option value="daily">Par jour</option>
                          <option value="weekly">Par semaine</option>
                          <option value="monthly">Par mois</option>
                        </select>
                      </label>
                      <label className="col-span-2 block text-[11px] font-semibold text-slate-600">
                        {item.calculationType === 'percentage' ? 'Pourcentage appliqué à chaque période (%)' : 'Montant par période (FCFA)'}
                        <input
                        data-pata-money={item.calculationType === 'amount' ? 'true' : 'false'}
                          type="number"
                          min="0"
                          max={item.calculationType === 'percentage' ? '100' : '1000000000'}
                          step={item.calculationType === 'percentage' ? '0.1' : '1'}
                          inputMode="decimal"
                          required
                          value={item.value ?? ''}
                          onChange={(event) => setCreateBudgetItems((current) => current.map((row, rowIndex) => rowIndex === index ? { ...row, value: event.target.value } : row))}
                          className="pata-field mt-1 h-10 w-full rounded-lg border px-3 text-right text-sm font-bold text-slate-800 outline-none"
                        />
                      </label>
                      {item.calculationType === 'amount' && <CalculatorLauncher value={item.value} onApply={(result) => setCreateBudgetItems((current) => current.map((row, rowIndex) => rowIndex === index ? { ...row, value: result } : row))}/>}

                    </div>
                    <div className="flex items-center justify-between gap-3 rounded-lg bg-slate-50 px-3 py-2 text-xs">
                      <span className="min-w-0 text-slate-500">
                        {item.calculationType === 'percentage'
                          ? (Number(item.value) || 0) + '% de ' + formatCurrency(createBudgetAvailableToAllocate) + ' · ' + formatCurrency(perPeriodAmount) + ' ' + frequencyLabel
                          : formatCurrency(perPeriodAmount) + ' ' + frequencyLabel}
                      </span>
                      <strong className="shrink-0 text-right tabular-nums text-slate-900">{formatCurrency(calculated?.amount || 0)} / mois</strong>
                    </div>
                  </section>
                );
              })}
              {!createBudgetItems.length && (
                <p className="rounded-xl border border-dashed border-slate-300 p-4 text-center text-xs text-slate-500">Aucune enveloppe. Ajoute une catégorie pour commencer ou enregistre pour supprimer tout le budget actuel.</p>
              )}
            </div>
          </div>

          <div className="rounded-xl border border-slate-200 bg-slate-50 p-3">
            <div className="flex items-center justify-between gap-3 text-sm">
              <span className="font-semibold text-slate-700">Total mensuel prévu</span>
              <strong className="text-base font-extrabold tabular-nums text-slate-900">{formatCurrency(createBudgetItemsTotal)}</strong>
            </div>
            <div className="mt-2 flex items-center justify-between gap-3 text-xs">
              <span className="text-slate-500">Solde disponible après les enveloppes</span>
              <strong className={createBudgetIncome?.balanceAvailable === true && createBudgetAvailableToAllocate - createBudgetItemsTotal < 0 ? 'text-amber-700' : 'text-emerald-700'}>
                {createBudgetIncome?.balanceAvailable === true ? formatCurrency(createBudgetAvailableToAllocate - createBudgetItemsTotal) : 'À vérifier'}
              </strong>
            </div>
            {createBudgetPlan.percentageTotal > 100 && (
              <p className="mt-2 text-[11px] leading-4 text-amber-700">Les pourcentages cumulés avec leur fréquence dépassent 100 % du revenu. Vérifie cette répartition avant de continuer.</p>
            )}
          </div>

          {saveError && <p role="alert" className="rounded-lg bg-red-50 p-2 text-xs text-red-700">{saveError}</p>}
          <div className="flex gap-2">
            <Button type="button" variant="outline" className="flex-1" onClick={() => setCreateBudgetOpen(false)} disabled={creatingBudget}>Fermer</Button>
            <Button
              type="submit"
              className="flex-1"
              disabled={creatingBudget || budgetsLoading || selectedIncome !== createBudgetIncomeSourceId
                || !createBudgetIncomeSourceId
                || (createBudgetMode === 'create' && !createBudgetItems.length)
                || createBudgetItems.some((item) => !item.categoryId || !Number.isFinite(Number(item.value)) || Number(item.value) < 0)
                || createBudgetPlan.rows.some((item) => !item.valid)}
            >
              {creatingBudget ? 'Enregistrement…' : createBudgetMode === 'edit' ? 'Enregistrer le budget complet' : 'Enregistrer les enveloppes'}
            </Button>
          </div>
        </form>
      </Modal>
      <Modal
        open={!!editing}
        onClose={() => setEditing(null)}
        title={editing ? `Budget — ${translateText(editing.label, language)}` : ''}
      >
        {editing && (
          <form onSubmit={onSave} className="space-y-3">
            <div className="rounded-lg bg-slate-50 p-3 text-sm text-slate-600 flex items-center gap-2">
              <Landmark size={16} />
              <span>
                {selectedIncome === 'all' 
                  ? (isEnglish ? 'Overall budget (all income)' : 'Budget Global (Tous les revenus)')
                  : (isEnglish ? `Income: ${monthIncomes.find(i => i.id === selectedIncome)?.source}` : `Revenu : ${monthIncomes.find(i => i.id === selectedIncome)?.source}`)}
              </span>
            </div>
            <div><Input
              label="Montant alloué (FCFA)"
              type="number"
              data-pata-money="true"
              min="0"
              step="1"
              required
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
            /><CalculatorLauncher value={amount} onApply={setAmount}/></div>
            <p className="text-xs text-slate-500">
              Mets 0 pour supprimer le budget de cette catégorie.
            </p>
            {saveError && <p role="alert" className="rounded-lg bg-red-50 p-2 text-sm text-red-700">{saveError}</p>}
            <Button type="submit" className="w-full" disabled={saving}>
              {saving ? 'Enregistrement…' : 'Enregistrer'}
            </Button>
          </form>
        )}
      </Modal>
      {dialog}
    </div>
  );
                                  }
