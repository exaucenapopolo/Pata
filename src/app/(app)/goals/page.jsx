/* eslint-disable react/no-unescaped-entities */
'use client';

import { useEffect, useState, useMemo } from 'react';
import { useLanguage } from '@/context/LanguageContext';
import confetti from 'canvas-confetti';
import {
  Plus, Target, Trash2, AlertTriangle, Banknote, Pencil, Lightbulb,
  Info, CheckCircle2, TrendingUp, ShieldAlert, ArrowDownToLine, Landmark,
  MessageCircle, CalendarDays, PiggyBank, Pin, CalendarCheck, Zap, Unlock, ChevronDown
} from 'lucide-react';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import { Card } from '@/components/ui/Card';
import { Modal } from '@/components/ui/Modal';
import { EmptyState } from '@/components/ui/EmptyState';
import { CategoryManager } from '@/components/ui/CategoryManager';
import { CloudinaryImageField } from '@/components/ui/CloudinaryImageField';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { WithdrawalHistory } from '@/components/WithdrawalHistory';
import { NextBestAction } from '@/components/NextBestAction';
import { useAuth } from '@/hooks/useAuth';
import { useProfile } from '@/hooks/useProfile';
import { useGoals, useDeposits } from '@/hooks/useGoals';
import { useCustomCategories } from '@/hooks/useCustomCategories';
import { createGoal, updateGoal, deleteGoal, toggleGoalPin } from '@/lib/firestore/goals';
import { computeGoalPlan, resolveFrequencyDays, GOAL_LATE_PENALTY_RATE } from '@/lib/goalCalc';
import { adviceIconColor } from '@/lib/advisor';
import { formatCurrency, formatDate, resolveCategory } from '@/lib/utils';
import { translateText } from '@/lib/i18n/translations';
import { playSuccess } from '@/lib/sound';
import { usePersistentPageState } from '@/hooks/usePersistentPageState';
import { useAppDialog } from '@/hooks/useAppDialog';
import { PaymentMethodFields, continueUnifiedPayment, getUnifiedPaymentStatus, getPaymentQuote } from '@/components/payments/PaymentMethodFields';

const todayIso = () => new Date().toISOString().slice(0, 10);

const FREQUENCY_PRESETS = [
  { v: '1', label: 'Chaque jour' }, { v: '3', label: 'Tous les 3 j' },
  { v: '7', label: 'Chaque sem.' }, { v: '14', label: 'Toutes les 2 sem.' },
  { v: '30', label: 'Chaque mois' },
];

const ADVICE_ICONS = { success: CheckCircle2, danger: AlertTriangle, warning: AlertTriangle, tip: Lightbulb, info: Info };

function ProgressCircle({ value = 0, size = 100 }) {
  const strokeWidth = 8;
  const radius = (size - strokeWidth) / 2;
  const circumference = 2 * Math.PI * radius;
  const safe = Math.min(100, Math.max(0, value));
  const offset = circumference - (safe / 100) * circumference;
  const color = safe >= 100 ? '#10b981' : safe >= 60 ? '#3b82f6' : safe >= 30 ? '#f59e0b' : '#ef4444';

  return (
    <div className="relative inline-flex items-center justify-center" style={{ width: size, height: size }}>
      <svg width={size} height={size} className="-rotate-90">
        <circle cx={size / 2} cy={size / 2} r={radius} stroke="#e2e8f0" strokeWidth={strokeWidth} fill="none" />
        <circle cx={size / 2} cy={size / 2} r={radius} stroke={color} strokeWidth={strokeWidth} fill="none" strokeDasharray={circumference} strokeDashoffset={offset} strokeLinecap="round" className="transition-all duration-700 ease-out" />
      </svg>
      <div className="absolute inset-0 flex flex-col items-center justify-center">
        <span className="text-xl font-bold" style={{ color }}>{safe.toFixed(0)}%</span>
      </div>
    </div>
  );
}

function buildGoalAdvices(plan, balance, goalName, language = 'fr') {
  const isEnglish = language === 'en';
  if (!plan) return [];
  if (plan.type === 'piggybank') {
    return [{ type: 'info', message: isEnglish ? `This is your flexible savings pot. You can deposit money whenever you like. Current total: ${formatCurrency(plan.totalDeposited)}.` : `C'est ta caisse libre. Tu peux y déposer de l'argent à tout moment. Total actuel : ${formatCurrency(plan.totalDeposited)}.` }];
  }

  const advices = [];
  if (plan.notStarted) {
    advices.push({ type: 'info', message: isEnglish ? `This goal is scheduled to start on ${formatDate(plan.startDate)}.` : `Cet objectif est programmé pour commencer le ${formatDate(plan.startDate)}.` });
    return advices;
  }
  if (plan.isReached && !plan.isLate) {
    advices.push({ type: 'success', message: isEnglish ? `Your goal “${goalName}” has been reached. You can withdraw your money at any time.` : `Ton objectif « ${goalName} » est atteint. Tu peux retirer ton argent à tout moment.` });
    return advices;
  }
  if (plan.isLate) {
    const missedLabel = isEnglish ? `${plan.missedPayments} missed payment${plan.missedPayments > 1 ? 's' : ''}` : `${plan.missedPayments} échéance${plan.missedPayments > 1 ? 's' : ''} manquée${plan.missedPayments > 1 ? 's' : ''}`;
    advices.push({
      type: 'danger',
      message: plan.penaltyEnabled
        ? (isEnglish ? `${missedLabel}: a late adjustment of ${formatCurrency(plan.penalty)} is due under the option you enabled. It is calculated only on the amount still unpaid at each missed due date.` : `${missedLabel} : une pénalité de ${formatCurrency(plan.penalty)} est prévue selon l’option que tu as activée. Elle est calculée uniquement sur la somme restée impayée à chaque échéance.`)
        : (isEnglish ? `${missedLabel}. No late penalty is enabled for this goal. Pata will keep reminding you about missed payments; no amount will be deducted.` : `${missedLabel}. Aucune pénalité de retard n’est activée pour cette épargne. Pata continuera à t’envoyer des rappels ; aucun montant ne sera déduit.`),
    });
  } else if (plan.totalDeposited >= plan.expectedAmount) {
    advices.push({ type: 'success', message: isEnglish ? `You are up to date: ${formatCurrency(plan.totalDeposited)} paid in. Keep it up.` : `Tu es à jour : ${formatCurrency(plan.totalDeposited)} versés. Continue comme ça.` });
  } else {
    advices.push({ type: 'info', message: isEnglish ? `You still need to pay ${formatCurrency(plan.expectedAmount - plan.totalDeposited)} to stay up to date.` : `Il te reste ${formatCurrency(plan.expectedAmount - plan.totalDeposited)} à verser pour être à jour.` });
  }
  if (balance >= plan.amountPerPayment) {
    advices.push({ type: 'tip', message: isEnglish ? `Your balance covers the next payment of ${formatCurrency(plan.amountPerPayment)}.` : `Ton solde couvre le prochain paiement de ${formatCurrency(plan.amountPerPayment)}.` });
  } else if (balance === 0) {
    advices.push({ type: 'tip', message: isEnglish ? 'Top up your wallet to fund this goal.' : 'Recharge ton portefeuille pour financer cet objectif.' });
  }
  return advices;
}

function ConfirmWithdrawModal({ goal, actionType, onClose, onConfirm, busy }) {
  const deposits = useDeposits(goal.id);
  const { language } = useLanguage();
  const isEnglish = language === 'en';
  const payoutDestination = goal.payoutDestination || null;
  const plan = computeGoalPlan(goal, deposits);
  const isPiggybank = goal.type === 'piggybank';
  const isCancel = actionType === 'cancel';
  const latePenalty = isPiggybank ? 0 : Number(plan.penalty) || 0;
  const cancelPenalty = isCancel && !isPiggybank ? Math.round(plan.totalDeposited * 0.10) : 0;
  const netRefund = Math.max(0, plan.totalDeposited - plan.totalDebt - latePenalty - cancelPenalty);

  const waNumber = '14236752034';
  const waMessage = encodeURIComponent(isEnglish
    ? `Hello Pata team,\n\nI would like to ${isCancel ? 'cancel' : 'close'} my ${isPiggybank ? 'flexible savings pot' : 'savings goal'} "${goal.name}".\n\n- Total saved: ${formatCurrency(plan.totalDeposited)}\n` +
      (plan.totalDebt > 0 ? `- Debt: ${formatCurrency(plan.totalDebt)}\n` : '') +
      (latePenalty > 0 ? `- Late adjustment (7% of missed amount): ${formatCurrency(latePenalty)}\n` : '') +
      (cancelPenalty > 0 ? `- Early closure fee (10%): ${formatCurrency(cancelPenalty)}\n` : '') +
      `- Net amount to receive: ${formatCurrency(netRefund)}\n\nThank you.`
    : `Bonjour l'équipe Pata,\n\nJe souhaite ${isCancel ? 'annuler' : 'clôturer'} mon ${isPiggybank ? 'épargne libre' : 'objectif'} "${goal.name}".\n\n` +
      `- Total épargné : ${formatCurrency(plan.totalDeposited)}\n` +
      (plan.totalDebt > 0 ? `- Dettes : ${formatCurrency(plan.totalDebt)}\n` : '') +
      (latePenalty > 0 ? `- Ajustement de retard (7 % du montant manqué) : ${formatCurrency(latePenalty)}\n` : '') +
      (cancelPenalty > 0 ? `- Frais de clôture anticipée (10%) : ${formatCurrency(cancelPenalty)}\n` : '') +
      `- Net à recevoir : ${formatCurrency(netRefund)}\n\nMerci.`
  );

  return (
    <Modal open onClose={onClose} title={isPiggybank ? "Casser la tirelire" : (isCancel ? "Annuler l'objectif" : "Retirer mon épargne")}>
      <div className="space-y-4">
        <div className="flex items-start gap-3 rounded-xl bg-slate-50 p-3">
          <Info className="mt-0.5 shrink-0 text-slate-500" size={18} />
          <p className="text-sm text-slate-700">
            {isPiggybank ? "Ta demande sera vérifiée avant l’envoi de l’argent sur ton numéro Mobile Money."
              : isCancel ? "L’annulation entraîne des frais de clôture de 10 %, auxquels s’ajoutent les éventuels ajustements liés aux échéances déjà dus. Le net sera vérifié avant l’envoi."
              : "Les ajustements liés aux échéances déjà dus seront déduits du solde à retirer. Le net sera vérifié avant l’envoi."}
          </p>
        </div>
        <div className="space-y-2 rounded-xl border border-slate-200 p-3">
          <div className="flex justify-between text-sm"><span className="text-slate-500">Total épargné</span><span className="font-medium text-slate-800">{formatCurrency(plan.totalDeposited)}</span></div>
          {plan.totalDebt > 0 && (<div className="flex justify-between text-sm text-red-600"><span>Dettes</span><span className="font-medium">- {formatCurrency(plan.totalDebt)}</span></div>)}
          {latePenalty > 0 && (<div className="flex justify-between text-sm text-red-600"><span>Ajustement de retard (7 % du montant manqué)</span><span className="font-medium">- {formatCurrency(latePenalty)}</span></div>)}
          {cancelPenalty > 0 && (<div className="flex justify-between text-sm text-red-600"><span>Frais de clôture anticipée (10%)</span><span className="font-medium">- {formatCurrency(cancelPenalty)}</span></div>)}
          <div className="mt-2 flex justify-between border-t border-slate-200 pt-2 text-base font-bold">
            <span className="text-slate-800">Net à recevoir</span><span className="text-brand-600">{formatCurrency(netRefund)}</span>
          </div>
        </div>
        <div className="rounded-xl border border-slate-200 bg-slate-50 p-3">
          <p className="text-xs font-semibold text-slate-500">Destination de réception enregistrée</p>
          {payoutDestination ? (
            <p className="mt-1 text-sm font-semibold text-slate-900">{payoutDestination.countryCode} · {payoutDestination.operator} · {payoutDestination.phone}</p>
          ) : (
            <p className="mt-1 text-sm text-amber-800">Aucune destination enregistrée. Modifie ton épargne pour ajouter le numéro de réception avant de demander le retrait.</p>
          )}
        </div>
        <div className="flex flex-col gap-2">
          <Button onClick={() => onConfirm(actionType, {})} disabled={busy || netRefund < 100 || !payoutDestination} className="w-full">{busy ? 'Traitement…' : 'Confirmer'}</Button>
          <Button variant="outline" onClick={() => window.open(`https://wa.me/${waNumber}?text=${waMessage}`, '_blank')} className="w-full text-green-600 border-green-200 hover:bg-green-50"><MessageCircle size={16} /> Envoyer sur WhatsApp</Button>
          <Button variant="ghost" onClick={onClose} className="w-full">Fermer</Button>
        </div>
      </div>
    </Modal>
  );
}

function GoalDetail({ goal, onClose, onAskWithdraw, onNotify }) {
  const { user } = useAuth();
  const { profile } = useProfile();
  const { language } = useLanguage();
  const { customCategories } = useCustomCategories('goal');
  const deposits = useDeposits(goal.id);
  const plan = computeGoalPlan(goal, deposits);
  const category = resolveCategory(goal.categoryId, 'goal', customCategories);
  const advices = buildGoalAdvices(plan, profile?.balance || 0, goal.name, language);
  const isPiggybank = goal.type === 'piggybank';
  const purposeLabels = {
    personal: 'Pour moi-même',
    family: 'Pour ma famille / le foyer',
    child: 'Pour un enfant',
    partner: 'Pour mon conjoint / ma conjointe',
    emergency: 'Réserve d’urgence',
    project: 'Pour un projet précis',
    other: 'Autre usage ou bénéficiaire',
  };

  const [amount, setAmount] = useState('');
  const [walletGoalQuote, setWalletGoalQuote] = useState(null);
  const [walletQuoteLoading, setWalletQuoteLoading] = useState(false);
  const [walletQuoteError, setWalletQuoteError] = useState('');
  const [repayAmount, setRepayAmount] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [directAmount, setDirectAmount] = useState('');
  const [directPaying, setDirectPaying] = useState(false);
  const [directError, setDirectError] = useState('');
  const [directNotice, setDirectNotice] = useState('');
  const [directReference, setDirectReference] = useState('');
  const [directPaymentSelection, setDirectPaymentSelection] = useState({ countryCode: 'CM', currency: 'XAF', operator: '', operatorCode: '', phone: '' });
  const [directPaymentQuote, setDirectPaymentQuote] = useState(null);
  const [directQuoteLoading, setDirectQuoteLoading] = useState(false);
  const [directQuoteError, setDirectQuoteError] = useState('');

  useEffect(() => {
    let active = true;
    const value = Number(amount);
    if (!user || !Number.isSafeInteger(value) || value < 100) {
      setWalletGoalQuote(null);
      setWalletQuoteError('');
      setWalletQuoteLoading(false);
      return () => { active = false; };
    }
    setWalletQuoteLoading(true);
    setWalletQuoteError('');
    getPaymentQuote(user, { operation: 'goal-wallet', goalId: goal.id, amount: value })
      .then((quote) => { if (active) setWalletGoalQuote(quote); })
      .catch((error) => { if (active) { setWalletGoalQuote(null); setWalletQuoteError(error.message || 'Impossible de calculer la réserve de retrait.'); } })
      .finally(() => { if (active) setWalletQuoteLoading(false); });
    return () => { active = false; };
  }, [user, goal.id, amount]);

  useEffect(() => {
    let active = true;
    const value = Number(directAmount);
    if (!user || !Number.isSafeInteger(value) || value < 100
      || !directPaymentSelection.countryCode || !directPaymentSelection.currency
      || !directPaymentSelection.operator || (!['CM', 'BF', 'NE'].includes(directPaymentSelection.countryCode) && !directPaymentSelection.operatorCode)
      || !String(directPaymentSelection.phone || '').replace(/\D/g, '').length) {
      setDirectPaymentQuote(null);
      setDirectQuoteError('');
      setDirectQuoteLoading(false);
      return () => { active = false; };
    }
    setDirectQuoteLoading(true);
    setDirectQuoteError('');
    getPaymentQuote(user, { operation: 'goal', goalId: goal.id, amount: value, ...directPaymentSelection })
      .then((quote) => { if (active) setDirectPaymentQuote(quote); })
      .catch((error) => { if (active) { setDirectPaymentQuote(null); setDirectQuoteError(error.message || 'Impossible de calculer les frais.'); } })
      .finally(() => { if (active) setDirectQuoteLoading(false); });
    return () => { active = false; };
  }, [user, goal.id, directAmount, directPaymentSelection.countryCode, directPaymentSelection.currency, directPaymentSelection.operator, directPaymentSelection.operatorCode, directPaymentSelection.phone]);

  useEffect(() => {
    if (!user || !directReference) return undefined;
    let active = true;
    const verify = async () => {
      try {
        const result = await getUnifiedPaymentStatus(user, directReference);
        if (!active) return;
        if (result.status === 'CONFIRMED') {
          setDirectNotice('Paiement confirmé. Ton épargne a été mise à jour.');
          setDirectReference('');
          playSuccess();
        } else if (result.status === 'FAILED') {
          setDirectError('Le paiement a échoué. Ton objectif n’a pas été crédité.');
          setDirectReference('');
        }
      } catch (verificationError) {
        console.warn('[PATA GOAL DIRECT PAYMENT STATUS]', verificationError?.message || verificationError);
      }
    };
    void verify();
    const timer = window.setInterval(verify, 6000);
    return () => { active = false; window.clearInterval(timer); };
  }, [user, directReference]);

  const balance = profile?.balance || 0;

  const handleAction = async (endpoint, payload, successMsg) => {
    setError(''); setBusy(true);
    try {
      const token = await user.getIdToken();
      const res = await fetch(`/api/goals/${endpoint}`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: JSON.stringify({ goalId: goal.id, ...payload }) });
      const data = await res.json();
      if (!data.success) throw new Error(data.error || 'Erreur.');
      setAmount(''); setRepayAmount('');
      onClose();
      if (successMsg) await onNotify(successMsg, { kind: 'success', title: 'Opération effectuée' });
    } catch (err) { setError(err.message); } finally { setBusy(false); }
  };

  const onFundFromWallet = async (e) => {
    e.preventDefault(); setError(''); setSaving(true);
    try {
      const token = await user.getIdToken();
      const res = await fetch('/api/wallet/fund-goal', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: JSON.stringify({ goalId: goal.id, amount: Number(amount) }) });
      const data = await res.json();
      if (!data.success) throw new Error(data.error || 'Impossible de verser cette somme.');
      if (data.totalDebited > Number(profile?.balance || 0)) throw new Error('Solde Pata insuffisant pour le versement et sa réserve de retrait.');
      
      // 🎵 Son de succès
      playSuccess();
      setAmount('');

      // 🎉 Confettis si objectif atteint
      const newTotal = plan.totalDeposited + Number(amount);
      if (newTotal >= goal.targetAmount) {
        confetti({
          particleCount: 150,
          spread: 70,
          origin: { y: 0.6 },
          colors: ['#059669', '#10b981', '#34d399', '#fbbf24']
        });
      }
    } catch (err) { setError(err.message); } finally { setSaving(false); }
  };

  const onDirectPayment = async (event) => {
    event.preventDefault();
    setDirectError('');
    setDirectNotice('');
    const value = Number(directAmount);
    if (!Number.isSafeInteger(value) || value < 100) {
      setDirectError('Saisis un montant entier d’au moins 100 FCFA.');
      return;
    }
    setDirectPaying(true);
    try {
      const token = await user.getIdToken();
      const response = await fetch('/api/goals/pay-direct', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
        body: JSON.stringify({ goalId: goal.id, amount: value, ...directPaymentSelection }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok || !data.success) throw new Error(data.error || 'Impossible de préparer le paiement direct.');
      const result = await continueUnifiedPayment(user, data);
      setDirectAmount('');
      if (result?.status === 'CONFIRMED') {
        playSuccess();
        setDirectNotice('Versement confirmé. Ton épargne a été mise à jour.');
      } else {
        if (result?.reference) setDirectReference(result.reference);
        setDirectNotice('Paiement en attente. Ton objectif sera crédité automatiquement après confirmation.');
      }
    } catch (err) {
      setDirectError(err.message || 'Le paiement direct est indisponible pour le moment.');
    } finally { setDirectPaying(false); }
  };

  return (
    <Modal open onClose={onClose} title={goal.name} className="max-w-lg">
      <div className="space-y-5">
        <div className="flex flex-col items-center gap-1">
          {isPiggybank ? (<div className="flex h-24 w-24 items-center justify-center rounded-full bg-brand-50 text-brand-600"><PiggyBank size={48} /></div>) : (<ProgressCircle value={plan.progress} size={120} />)}
          <div className="mt-2 flex items-center gap-2"><span className="h-2 w-2 rounded-full" style={{ backgroundColor: category.color }} /><span className="text-xs font-medium text-slate-500">{category.label}</span></div>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-3.5">
          <p className="mb-2 text-[10px] font-bold uppercase tracking-wide text-slate-400">Informations sur cette épargne</p>
          <div className="space-y-2 text-sm">
            <div className="flex items-start justify-between gap-3"><span className="text-slate-500">Destination</span><strong className="text-right text-slate-800">{purposeLabels[goal.purposeType || 'personal'] || 'Pour moi-même'}</strong></div>
            {goal.beneficiaryName && <div className="flex items-start justify-between gap-3"><span className="text-slate-500">Bénéficiaire</span><strong className="text-right text-slate-800">{goal.beneficiaryName}</strong></div>}
            {goal.beneficiaryRelation && <div className="flex items-start justify-between gap-3"><span className="text-slate-500">Lien</span><strong className="text-right text-slate-800">{goal.beneficiaryRelation}</strong></div>}
            {goal.description && <div className="border-t border-slate-100 pt-2"><p className="text-xs text-slate-500">Description</p><p className="mt-1 whitespace-pre-wrap text-sm leading-6 text-slate-700">{goal.description}</p></div>}
            {goal.rulesEnabled && goal.rulesText && <div className="rounded-lg bg-amber-50 p-3"><p className="text-xs font-semibold text-amber-900">Règles ou engagements indiqués</p><p className="mt-1 whitespace-pre-wrap text-xs leading-5 text-amber-800">{goal.rulesText}</p><p className="mt-1 text-[10px] leading-4 text-amber-700">Note informative : ces règles ne bloquent pas automatiquement les opérations.</p></div>}
          </div>
        </div>

        {!isPiggybank && (
          <div className="rounded-xl bg-slate-50 border border-slate-200 p-4 space-y-3">
            <div className="flex items-center justify-between"><span className="text-sm text-slate-600">Objectif ciblé</span><span className="font-bold text-slate-900">{formatCurrency(goal.targetAmount)}</span></div>
            <div className="flex items-center justify-between"><span className="text-sm text-slate-600">Déjà épargné</span><span className="font-bold text-brand-600">{formatCurrency(plan.totalDeposited)}</span></div>
            <div className="flex items-center justify-between border-t border-slate-200 pt-2"><span className="text-sm text-slate-600">Reste à épargner</span><span className="font-bold text-slate-900">{formatCurrency(plan.remaining)}</span></div>
            <div className="bg-white rounded-lg p-2 border border-slate-100 mt-2">
              <p className="text-xs text-slate-500 mb-1">Ton plan de paiement :</p>
              <p className="text-sm font-semibold text-slate-800">{plan.totalPayments} paiements de <span className="text-brand-600">{formatCurrency(plan.amountPerPayment)}</span> tous les {plan.frequencyDays} jours.</p>
              {plan.nextPaymentDate && (<p className="text-xs text-brand-600 mt-1 flex items-center gap-1"><CalendarCheck size={12} /> Prochain paiement : {formatDate(plan.nextPaymentDate)}</p>)}
            </div>
            <div className="mt-2">
              <p className="text-xs font-semibold text-slate-500 mb-1 flex items-center gap-1"><Zap size={12} /> Pour aller plus vite :</p>
              <div className="grid grid-cols-3 gap-1 text-center text-[10px] text-slate-600">
                <div className="bg-white border border-slate-100 rounded py-1"><span className="block font-bold text-slate-800">{formatCurrency(plan.perDay)}</span> / jour</div>
                <div className="bg-white border border-slate-100 rounded py-1"><span className="block font-bold text-slate-800">{formatCurrency(plan.perWeek)}</span> / sem.</div>
                <div className="bg-white border border-slate-100 rounded py-1"><span className="block font-bold text-slate-800">{formatCurrency(plan.perMonth)}</span> / mois</div>
              </div>
            </div>
          </div>
        )}

        {isPiggybank && (
          <div className="rounded-xl border border-brand-200 bg-brand-50 p-4">
            <p className="text-xs font-semibold uppercase tracking-wide text-brand-700 mb-1">Total dans la caisse</p>
            <p className="text-3xl font-bold text-brand-800">{formatCurrency(plan.totalDeposited)}</p>
            {plan.hasTarget && (
              <div className="mt-3 space-y-1.5">
                <div className="flex items-center justify-between gap-2 text-xs"><span className="text-brand-800">Cible : {formatCurrency(plan.targetAmount)}</span><strong className="text-brand-900">{Math.round(plan.progress)}%</strong></div>
                <div className="h-2 overflow-hidden rounded-full bg-white/80"><div className="h-full rounded-full bg-brand-700 transition-all" style={{ width: `${plan.progress}%` }}/></div>
                <p className="text-[11px] text-brand-800">Encore {formatCurrency(plan.remaining)} pour atteindre ta cible. Aucun délai ne t’est imposé.</p>
              </div>
            )}
            {!plan.hasTarget && <p className="mt-1 text-xs text-brand-800">Caisse libre, sans cible ni échéance imposée.</p>}
          </div>
        )}

        {(!plan.isReached || isPiggybank) && (
          <form onSubmit={onDirectPayment} className="rounded-xl border border-brand-200 bg-white p-3.5">
            <div className="mb-3">
              <h3 className="text-sm font-bold text-slate-900">Payer directement par téléphone</h3>
              <p className="mt-1 text-xs leading-5 text-slate-500">Verse directement sur cette épargne. La commission Pata, les frais du réseau et la réserve de retrait sont calculés avant le paiement.</p>
            </div>
            <Input label="Montant à ajouter à ton épargne (FCFA)" type="number" min="100" step="1" required value={directAmount} onChange={(event) => setDirectAmount(event.target.value)} />
            <div className="mt-3 rounded-lg border border-slate-200 bg-slate-50 p-3">
              <div className="flex items-center justify-between gap-3 text-xs text-slate-600"><span>Montant crédité</span><strong>{directAmount && Number.isSafeInteger(Number(directAmount)) && Number(directAmount) >= 100 ? formatCurrency(Number(directAmount)) : '—'}</strong></div>
              <div className="mt-2 flex items-center justify-between gap-3 text-xs text-slate-600"><span>Commission Pata (2 %)</span><strong>{directPaymentQuote ? formatCurrency(directPaymentQuote.pataFee) : '—'}</strong></div>
              {directPaymentQuote?.payoutReserveXAF > 0 && <div className="mt-2 flex items-center justify-between gap-3 text-xs text-slate-600"><span>Réserve des frais de retrait</span><strong>{formatCurrency(directPaymentQuote.payoutReserveXAF)}</strong></div>}
              {directPaymentQuote && <div className="mt-2 flex items-center justify-between gap-3 text-xs text-slate-600"><span>Frais d’encaissement</span><strong>{new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 }).format(directPaymentQuote.providerFee)} {directPaymentQuote.providerFeeCurrency}</strong></div>}
              {directQuoteLoading && <p className="mt-2 text-xs text-slate-500">Calcul des frais du réseau et du retrait…</p>}
              {directQuoteError && <p role="alert" className="mt-2 text-xs text-red-600">{directQuoteError}</p>}
              <div className="mt-2 flex items-center justify-between gap-3 border-t border-slate-200 pt-2 text-sm font-bold text-slate-900"><span>Total à payer</span><span>{directPaymentQuote ? (directPaymentQuote.totalToPayCurrency === 'XAF' ? formatCurrency(directPaymentQuote.totalToPay) : new Intl.NumberFormat(undefined, { style: 'currency', currency: directPaymentQuote.totalToPayCurrency, maximumFractionDigits: 0 }).format(directPaymentQuote.totalToPay)) : directQuoteLoading ? 'Calcul…' : '—'}</span></div>
            </div>
            <PaymentMethodFields user={user} value={directPaymentSelection} onChange={setDirectPaymentSelection} amountXAF={directPaymentQuote?.totalToPayXAF || 0} disabled={directPaying} />
            {directError && <p role="alert" className="mt-2 text-xs leading-5 text-red-600">{directError}</p>}
            {directNotice && <p role="status" className="mt-2 rounded-lg bg-emerald-50 px-3 py-2 text-xs leading-5 text-emerald-800">{directNotice}</p>}
            <div className="mt-3 flex justify-end"><Button type="submit" disabled={directPaying || directQuoteLoading || !directPaymentQuote || !directAmount || !Number.isSafeInteger(Number(directAmount)) || Number(directAmount) < 100}><Banknote size={14}/>{directPaying ? 'Préparation…' : 'Payer et verser à cette épargne'}</Button></div>
          </form>
        )}

        {!isPiggybank && plan.notStarted && (<div className="flex items-center gap-2 rounded-xl border border-blue-200 bg-blue-50 p-3 text-sm text-blue-700"><CalendarDays size={16} /><span>Démarre le {formatDate(plan.startDate)}</span></div>)}

        {!isPiggybank && plan.totalDebt > 0 && (
          <div className="flex flex-col gap-2 rounded-xl border border-red-200 bg-red-50 p-3">
            <div className="flex items-start gap-2"><Landmark size={16} className="mt-0.5 shrink-0 text-red-600" /><p className="text-sm text-red-700">Ancienne avance enregistrée : <strong>{formatCurrency(plan.totalDebt)}</strong>. Elle sera déduite du retrait si elle n'est pas remboursée avant.</p></div>
            <div className="flex gap-2 items-end mt-2">
              <Input label="Montant à rembourser" type="number" min="1" value={repayAmount} onChange={e => setRepayAmount(e.target.value)} className="flex-1" />
              <Button onClick={() => handleAction('repay', { amount: Number(repayAmount) }, 'Prêt remboursé.')} disabled={busy || !repayAmount || Number(repayAmount) > balance}>Rembourser</Button>
            </div>
          </div>
        )}

        {advices.length > 0 && (
          <div className="rounded-xl border border-slate-200 p-3.5">
            <div className="mb-2 flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-wider text-slate-400"><Lightbulb size={12} /> Assistant</div>
            <div className="space-y-2">{advices.map((a, i) => { const Icon = ADVICE_ICONS[a.type] || Info; return (<div key={i} className="flex items-start gap-2"><Icon size={14} className={`mt-0.5 shrink-0 ${adviceIconColor(a.type)}`} /><p className="text-sm leading-relaxed text-slate-700">{a.message}</p></div>); })}</div>
            <Button type="button" variant="outline" size="sm" className="mt-3 w-full" onClick={() => { const prompt = `Analyse mon épargne « ${goal.name} ». Type : ${isPiggybank ? 'tirelire libre' : 'objectif daté'}. Total déjà épargné : ${plan.totalDeposited} FCFA. Solde de mon portefeuille : ${balance} FCFA. ${isPiggybank ? '' : `Cible : ${goal.targetAmount} FCFA. Début : ${goal.startDate}. Échéance : ${goal.deadline}. Reste : ${plan.remaining} FCFA.`} Donne-moi un conseil réaliste et explique les prochaines étapes. Ne modifie rien sans me demander.`; window.dispatchEvent(new CustomEvent('pata:assistant-open', { detail: { prompt } })); }}>Demander une analyse à Mč</Button>
          </div>
        )}

        {(!plan.isReached || isPiggybank) && (
          <form onSubmit={onFundFromWallet} className="rounded-xl border border-slate-200 p-3.5">
            <div className="mb-3 flex items-center justify-between rounded-lg bg-brand-50 px-3 py-2"><span className="text-xs text-slate-600">Solde disponible</span><span className="text-sm font-semibold text-brand-700">{formatCurrency(balance)}</span></div>
            <div className="mb-3 space-y-2">
              <Input label="Montant à ajouter à l’épargne" type="number" min="100" max={balance} required value={amount} onChange={(e) => setAmount(e.target.value)} />
              <p className="text-xs text-slate-500">La commission Pata et les frais d’encaissement ont déjà été payés lors de la recharge du portefeuille. Ce transfert réserve uniquement les frais de retrait nécessaires pour cette épargne.</p>
              {walletGoalQuote && <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs text-slate-600">
                <div className="flex justify-between gap-3"><span>Montant ajouté à l’épargne</span><strong>{formatCurrency(walletGoalQuote.amount)}</strong></div>
                <div className="mt-1 flex justify-between gap-3"><span>Réserve des frais de retrait</span><strong>{formatCurrency(walletGoalQuote.payoutReserveXAF)}</strong></div>
                <div className="mt-2 flex justify-between gap-3 border-t border-slate-200 pt-2 font-bold text-slate-900"><span>Total débité du portefeuille</span><strong>{formatCurrency(walletGoalQuote.totalToPayXAF)}</strong></div>
              </div>}
              {walletQuoteLoading && <p className="text-xs text-slate-500">Calcul de la réserve de retrait…</p>}
              {walletQuoteError && <p role="alert" className="text-xs text-red-600">{walletQuoteError}</p>}
              {walletGoalQuote && walletGoalQuote.totalToPayXAF > balance && <p className="text-xs text-red-600">Ton solde ne couvre pas le versement et la réserve de retrait.</p>}
            </div>
            <div className="flex justify-end"><Button type="submit" disabled={saving || walletQuoteLoading || !walletGoalQuote || walletGoalQuote.totalToPayXAF > balance || balance <= 0}><Banknote size={14} /> {saving ? 'Versement…' : 'Verser'}</Button></div>
            {error && <p className="mt-2 text-sm text-red-600">{error}</p>}
          </form>
        )}



        <div className="space-y-2">
          {plan.isReached || isPiggybank ? (
            <Button onClick={() => { onClose(); onAskWithdraw(goal, isPiggybank ? 'cancel' : 'withdraw'); }} className="w-full" disabled={busy}><ArrowDownToLine size={16} /> {isPiggybank ? 'Casser la tirelire' : "Retirer l'épargne"}</Button>
          ) : (
            <Button onClick={() => { onClose(); onAskWithdraw(goal, 'cancel'); }} variant="outline" className="w-full text-red-600 hover:bg-red-50" disabled={busy}><ShieldAlert size={16} /> Clôturer (frais de 10 %)</Button>
          )}
        </div>

        <div>
          <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-500">Historique</p>
          {deposits.length === 0 ? (<p className="text-xs text-slate-500">Aucun dépôt.</p>) : (
            <ul className="max-h-40 divide-y divide-slate-100 overflow-y-auto">{deposits.map((d) => (<li key={d.id} className="flex items-center justify-between py-2"><div><span className="text-xs text-slate-500">{formatDate(d.date)}</span>{d.incomeSourceName && <span className="text-[10px] text-slate-400 ml-1">({d.incomeSourceName})</span>}{d.source === 'loan' && <span className="text-[10px] text-amber-600 font-bold ml-1">(PRÊT)</span>}</div><span className={`text-sm font-semibold ${d.source === 'loan' ? 'text-amber-600' : 'text-brand-600'}`}>+ {formatCurrency(d.amount)}</span></li>))}</ul>
          )}
        </div>
      </div>
    </Modal>
  );
}

function GoalFormModal({ open, onClose, goal, onSaved }) {
  const { user } = useAuth();
  const { language } = useLanguage();
  const isEnglish = language === 'en';
  const { profile } = useProfile();
  const premiumUntil = profile?.premiumUntil?.toDate ? profile.premiumUntil.toDate() : new Date(profile?.premiumUntil || 0);
  const premiumActive = Number.isFinite(premiumUntil.getTime()) && premiumUntil > new Date();
  const editing = !!goal;

  const initial = editing ? {
    name: goal.name || '',
    imageUrl: goal.imageUrl || '',
    payoutSelection: goal.payoutDestination || { countryCode: 'CM', currency: 'XAF', operator: 'MTN Mobile Money', operatorCode: 'mtn', phone: '' },
    type: goal.type || 'goal',
    targetAmount: String(goal.targetAmount || ''),
    categoryId: goal.categoryId || 'savings',
    startDate: goal.startDate || todayIso(),
    deadline: goal.deadline || todayIso(),
    frequencyDays: String(goal.frequencyDays || 7),
    penaltyAmount: '',
    penaltyEnabled: goal.penaltyEnabled === true,
    purposeType: goal.purposeType || 'personal',
    beneficiaryName: goal.beneficiaryName || '',
    beneficiaryRelation: goal.beneficiaryRelation || '',
    description: goal.description || '',
    rulesEnabled: goal.rulesEnabled === true,
    rulesText: goal.rulesText || '',
    piggyTargetEnabled: goal.type === 'piggybank' && Number(goal.targetAmount) > 0,
  } : {
    name: '',
    imageUrl: '',
    payoutSelection: { countryCode: 'CM', currency: 'XAF', operator: 'MTN Mobile Money', operatorCode: 'mtn', phone: '' },
    type: 'goal',
    targetAmount: '',
    categoryId: 'savings',
    startDate: todayIso(),
    deadline: new Date(new Date().setMonth(new Date().getMonth() + 2)).toISOString().slice(0, 10),
    frequencyDays: '7',
    penaltyAmount: '',
    penaltyEnabled: false,
    purposeType: 'personal',
    beneficiaryName: '',
    beneficiaryRelation: '',
    description: '',
    rulesEnabled: false,
    rulesText: '',
    piggyTargetEnabled: false,
  };

  const [type, setType] = useState(initial.type);
  const [name, setName] = useState(initial.name);
  const [imageUrl, setImageUrl] = useState(initial.imageUrl);
  const [payoutSelection, setPayoutSelection] = useState(initial.payoutSelection);
  const [targetAmount, setTargetAmount] = useState(initial.targetAmount);
  const [categoryId, setCategoryId] = useState(initial.categoryId);
  const [startDate, setStartDate] = useState(initial.startDate);
  const [deadline, setDeadline] = useState(initial.deadline);
  const [frequencyPreset, setFrequencyPreset] = useState(initial.frequencyDays);
  const [frequencyCustom, setFrequencyCustom] = useState('');
  const [penaltyEnabled, setPenaltyEnabled] = useState(initial.penaltyEnabled);
  const [purposeType, setPurposeType] = useState(initial.purposeType);
  const [beneficiaryName, setBeneficiaryName] = useState(initial.beneficiaryName);
  const [beneficiaryRelation, setBeneficiaryRelation] = useState(initial.beneficiaryRelation);
  const [description, setDescription] = useState(initial.description);
  const [rulesEnabled, setRulesEnabled] = useState(initial.rulesEnabled);
  const [rulesText, setRulesText] = useState(initial.rulesText);
  const [piggyTargetEnabled, setPiggyTargetEnabled] = useState(initial.piggyTargetEnabled);
  const [optionsOpen, setOptionsOpen] = useState(Boolean(initial.beneficiaryName || initial.description || initial.rulesEnabled));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  const start = new Date(startDate);
  const end = new Date(deadline);
  const freeMaxDate = new Date(start);
  const startDay = freeMaxDate.getDate();
  freeMaxDate.setDate(1);
  freeMaxDate.setMonth(freeMaxDate.getMonth() + 2);
  freeMaxDate.setDate(Math.min(startDay, new Date(freeMaxDate.getFullYear(), freeMaxDate.getMonth() + 1, 0).getDate()));
  const deadlineMax = `${freeMaxDate.getFullYear()}-${String(freeMaxDate.getMonth() + 1).padStart(2, '0')}-${String(freeMaxDate.getDate()).padStart(2, '0')}`;
  const durationDays = Math.max(1, Math.ceil((end - start) / 86400000));
  const frequencyDays = resolveFrequencyDays(frequencyPreset, frequencyCustom);
  const totalPayments = Math.max(1, Math.ceil(durationDays / frequencyDays));
  const amountPerPayment = targetAmount ? Math.round(Number(targetAmount) / totalPayments) : 0;

  const onSubmit = async (event) => {
    event.preventDefault();
    setError('');
    if (!name.trim()) return setError(isEnglish ? 'A name is required.' : 'Le nom est requis.');

    let payload = {
      name: name.trim(),
      imageUrl,
      payoutDestination: payoutSelection,
      type,
      categoryId,
      purposeType,
      beneficiaryName: beneficiaryName.trim(),
      beneficiaryRelation: beneficiaryRelation.trim(),
      description: description.trim(),
      rulesEnabled,
      rulesText: rulesEnabled ? rulesText.trim() : '',
    };

    if (type === 'goal') {
      const target = Math.round(Number(targetAmount));
      if (!Number.isSafeInteger(target) || target <= 0) return setError(isEnglish ? 'A valid target amount is required.' : 'Le montant cible est requis.');
      if (end <= start) return setError(isEnglish ? 'The end date must be after the start date.' : 'La date de fin doit être après la date de début.');
      if (frequencyPreset === 'custom' && (!Number.isFinite(Number(frequencyCustom)) || Number(frequencyCustom) < 1)) {
        return setError(isEnglish ? 'Choose a valid contribution frequency.' : 'Indique une fréquence de versement valide.');
      }
      payload = {
        ...payload,
        targetAmount: target,
        startDate,
        deadline,
        frequencyDays,
        penaltyEnabled,
      };
    } else {
      payload.targetAmount = piggyTargetEnabled && Number(targetAmount) > 0 ? Math.round(Number(targetAmount)) : null;
    }

    setSaving(true);
    try {
      if (editing) await updateGoal(user.uid, goal.id, payload);
      else {
        await createGoal(user.uid, payload);
        onSaved?.();
      }
      onClose();
    } catch (err) {
      setError(isEnglish ? 'Could not save this savings goal.' : (err.message || 'Impossible d’enregistrer cette épargne.'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal open={open} onClose={onClose} title={editing ? "Modifier l’épargne" : "Nouvelle épargne"} className="max-w-xl">
      <form onSubmit={onSubmit} className="space-y-3">
        {!editing && (
          <div className="grid grid-cols-2 gap-2">
            <button type="button" onClick={() => setType('goal')} className={`flex min-h-20 flex-col items-center justify-center rounded-xl border p-3 transition ${type === 'goal' ? 'border-brand-500 bg-brand-50' : 'border-slate-200 bg-white hover:bg-slate-50'}`}>
              <Target size={20} className={type === 'goal' ? 'text-brand-700' : 'text-slate-400'}/>
              <span className={`mt-1 text-xs font-bold ${type === 'goal' ? 'text-brand-700' : 'text-slate-600'}`}>Objectif avec échéance</span>
            </button>
            <button type="button" onClick={() => setType('piggybank')} className={`flex min-h-20 flex-col items-center justify-center rounded-xl border p-3 transition ${type === 'piggybank' ? 'border-brand-500 bg-brand-50' : 'border-slate-200 bg-white hover:bg-slate-50'}`}>
              <PiggyBank size={20} className={type === 'piggybank' ? 'text-brand-700' : 'text-slate-400'}/>
              <span className={`mt-1 text-xs font-bold ${type === 'piggybank' ? 'text-brand-700' : 'text-slate-600'}`}>Caisse / tirelire libre</span>
            </button>
          </div>
        )}

        <CloudinaryImageField value={imageUrl} onChange={setImageUrl} folder="pata/goals" language={language} label="Photo de ton objectif ou de ton achat" clickablePreview previewClassName="relative block aspect-[16/7] w-full overflow-hidden rounded-2xl border border-slate-200 bg-slate-100 text-slate-400" />
        <Input label="Nom de l’épargne" required value={name} onChange={(event) => setName(event.target.value)} placeholder={type === 'goal' ? 'Ex. Acheter un ordinateur' : 'Ex. Caisse familiale'} />
        <div className="rounded-xl border border-slate-200 bg-slate-50 p-3">
          <h3 className="text-sm font-bold text-slate-900">Où souhaites-tu recevoir ton épargne ?</h3>
          <p className="mt-1 text-xs leading-5 text-slate-500">Ces coordonnées serviront à calculer les frais de retrait avant tes versements. Tu pourras les modifier tant qu’aucun retrait n’est en cours.</p>
          <div className="mt-3">
            <PaymentMethodFields user={user} title="Destination de retrait" mode="payout" value={payoutSelection} onChange={setPayoutSelection} amountXAF={Number(targetAmount) || 0} disabled={saving}/>
          </div>
        </div>
        <div><p className="mb-2 text-sm font-medium text-slate-700">Catégorie</p><CategoryManager type="goal" value={categoryId} onChange={setCategoryId}/></div>

        <section className="overflow-hidden rounded-2xl border border-slate-200 bg-slate-50/70">
          <button type="button" onClick={() => setOptionsOpen((value) => !value)} aria-expanded={optionsOpen} className="flex min-h-12 w-full items-center justify-between gap-3 px-3 py-3 text-left">
            <span><strong className="block text-sm font-semibold text-slate-800">Personnaliser cette épargne</strong><span className="mt-0.5 block text-xs text-slate-500">Bénéficiaire, raison et règles facultatives</span></span>
            <ChevronDown size={18} className={'shrink-0 text-slate-500 transition-transform ' + (optionsOpen ? 'rotate-180' : '')}/>
          </button>
          {optionsOpen && (
            <div className="space-y-3 border-t border-slate-200 px-3 pb-3 pt-3">
              <label className="block text-xs font-semibold text-slate-600">
                Cette épargne est destinée à…
                <select value={purposeType} onChange={(event) => setPurposeType(event.target.value)} className="mt-1.5 h-11 w-full rounded-xl border border-slate-200 bg-white px-3 text-sm font-normal text-slate-800 outline-none focus:border-brand-500 focus:ring-2 focus:ring-brand-100">
                  <option value="personal">Moi-même</option>
                  <option value="family">Ma famille / le foyer</option>
                  <option value="child">Un enfant</option>
                  <option value="partner">Mon conjoint / ma conjointe</option>
                  <option value="emergency">Une réserve d’urgence</option>
                  <option value="project">Un projet précis</option>
                  <option value="other">Autre personne ou usage</option>
                </select>
              </label>
              <div className="grid gap-3 sm:grid-cols-2">
                <Input label="Bénéficiaire (facultatif)" value={beneficiaryName} onChange={(event) => setBeneficiaryName(event.target.value)} placeholder="Nom de la personne"/>
                <Input label="Lien avec toi (facultatif)" value={beneficiaryRelation} onChange={(event) => setBeneficiaryRelation(event.target.value)} placeholder="Ex. enfant, parent…"/>
              </div>
              <label className="block text-xs font-semibold text-slate-600">
                Description ou objectif personnel (facultatif)
                <textarea maxLength="500" rows={2} value={description} onChange={(event) => setDescription(event.target.value)} placeholder="À quoi servira cette épargne ? Une précision utile…" className="mt-1.5 w-full resize-y rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-sm font-normal text-slate-800 outline-none placeholder:text-slate-400 focus:border-brand-500 focus:ring-2 focus:ring-brand-100"/>
              </label>
              <label className="flex min-h-11 items-center gap-3 rounded-xl border border-slate-200 bg-white px-3 py-2">
                <input type="checkbox" checked={rulesEnabled} onChange={(event) => setRulesEnabled(event.target.checked)} className="h-4 w-4 rounded border-slate-300 text-brand-700 focus:ring-brand-500"/>
                <span><strong className="block text-xs font-semibold text-slate-800">Ajouter des règles ou engagements</strong><span className="text-[10px] text-slate-500">Désactivé par défaut. Tu peux préciser tes propres conditions.</span></span>
              </label>
              {rulesEnabled && (
                <label className="block text-xs font-semibold text-slate-600">
                  Règles ou engagements facultatifs
                  <textarea maxLength="1200" rows={3} value={rulesText} onChange={(event) => setRulesText(event.target.value)} placeholder="Ex. contributions prévues, usage réservé à un projet…" className="mt-1.5 w-full resize-y rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-sm font-normal text-slate-800 outline-none placeholder:text-slate-400 focus:border-brand-500 focus:ring-2 focus:ring-brand-100"/>
                  <span className="mt-1 block text-[10px] font-normal text-slate-400">Ces règles sont des notes de référence. Pata ne bloque pas automatiquement les retraits en fonction de ce texte.</span>
                </label>
              )}
            </div>
          )}
        </section>

        {type === 'goal' && (
          <>
            <Input label="Montant cible (FCFA)" type="number" min="1" required value={targetAmount} onChange={(event) => setTargetAmount(event.target.value)}/>
            <div className="rounded-xl border border-slate-200 bg-slate-50/60 p-3">
              <p className="mb-2 flex items-center gap-2 text-sm font-medium text-slate-700"><CalendarDays size={16} className="text-brand-700"/> Période</p>
              <div className="grid grid-cols-2 gap-3">
                <Input label="Date de début" type="date" required value={startDate} onChange={(event) => setStartDate(event.target.value)}/>
                <Input label="Date de fin" type="date" min={startDate} max={!premiumActive ? deadlineMax : undefined} required value={deadline} onChange={(event) => setDeadline(event.target.value)}/>
              </div>
              <p className="mt-2 text-xs text-slate-500">Durée : <strong className="text-slate-700">{durationDays} jours</strong>. {!premiumActive && <span>Le compte gratuit permet un objectif d’une durée maximale de deux mois.</span>}</p>
            </div>
            <div>
              <p className="mb-2 text-sm font-medium text-slate-700">Fréquence des versements</p>
              <div className="flex flex-wrap gap-2">
                {FREQUENCY_PRESETS.map(({ v, label }) => <button type="button" key={v} onClick={() => setFrequencyPreset(v)} className={`rounded-full border px-3 py-1.5 text-xs font-medium ${frequencyPreset === v ? 'border-brand-500 bg-brand-50 text-brand-700' : 'border-slate-300 bg-white text-slate-700'}`}>{label}</button>)}
                <button type="button" onClick={() => setFrequencyPreset('custom')} className={`rounded-full border px-3 py-1.5 text-xs font-medium ${frequencyPreset === 'custom' ? 'border-brand-500 bg-brand-50 text-brand-700' : 'border-slate-300 bg-white text-slate-700'}`}>Personnalisée</button>
              </div>
              {frequencyPreset === 'custom' && <div className="mt-2"><Input label="Tous les X jours" type="number" min="1" value={frequencyCustom} onChange={(event) => setFrequencyCustom(event.target.value)}/></div>}
            </div>
            <div className="rounded-xl border border-brand-100 bg-brand-50/60 p-3 text-sm"><span className="font-medium text-brand-800">Aperçu : </span><strong className="text-slate-800">{totalPayments} versements de {formatCurrency(amountPerPayment)}</strong></div>
            <div className="rounded-xl border border-slate-200 bg-white p-3">
              <label className="flex items-start gap-3">
                <input type="checkbox" checked={penaltyEnabled} onChange={(event) => setPenaltyEnabled(event.target.checked)} className="mt-0.5 h-4 w-4 rounded border-slate-300 text-brand-700 focus:ring-brand-500"/>
                <span>
                  <strong className="block text-xs font-semibold text-slate-800">Activer les pénalités de retard</strong>
                  <span className="mt-1 block text-[11px] leading-5 text-slate-500">Option facultative. Si tu la désactives, aucune pénalité ne sera calculée ni déduite. Pata continuera simplement à t’envoyer des rappels en cas de versement manqué.</span>
                </span>
              </label>
              {penaltyEnabled && <p className="mt-2 border-t border-slate-100 pt-2 text-[11px] leading-5 text-slate-600">Le montant éventuel correspond à 7 % de la part restée impayée à chaque échéance manquée. Il est à ton avantage et ne constitue pas un prélèvement au profit de Pata.</p>}
            </div>
          </>
        )}

        {type === 'piggybank' && (
          <div className="space-y-3 rounded-xl border border-brand-100 bg-brand-50/50 p-3.5">
            <div><p className="flex items-center gap-2 text-sm font-semibold text-brand-800"><PiggyBank size={16}/> Mode Caisse / tirelire</p><p className="mt-1 text-xs leading-5 text-slate-600">Dépose ce que tu veux, quand tu veux. Tu peux laisser la caisse sans cible ou définir un montant à atteindre, sans échéance imposée.</p></div>
            <label className="flex min-h-11 items-center gap-3 rounded-xl border border-slate-200 bg-white px-3 py-2">
              <input type="checkbox" checked={piggyTargetEnabled} onChange={(event) => setPiggyTargetEnabled(event.target.checked)} className="h-4 w-4 rounded border-slate-300 text-brand-700 focus:ring-brand-500"/>
              <span><strong className="block text-xs font-semibold text-slate-800">Définir une cible facultative</strong><span className="text-[10px] text-slate-500">Tu peux l’ajouter ou la retirer plus tard.</span></span>
            </label>
            {piggyTargetEnabled && <Input label="Montant cible (FCFA)" type="number" min="1" value={targetAmount} onChange={(event) => setTargetAmount(event.target.value)} placeholder="Ex. 100000"/>}
          </div>
        )}

        {error && <p role="alert" className="rounded-lg bg-red-50 p-2 text-sm text-red-700">{error}</p>}
        <Button type="submit" className="w-full" disabled={saving}>{saving ? 'Enregistrement…' : editing ? 'Enregistrer les modifications' : "Créer l’épargne"}</Button>
      </form>
    </Modal>
  );
}
function GoalCard({ goal, onOpen, onEdit, onAskWithdraw, onTogglePin, onDelete }) {
  const { customCategories } = useCustomCategories('goal');
  const deposits = useDeposits(goal.id);
  const plan = computeGoalPlan(goal, deposits);
  const category = resolveCategory(goal.categoryId, 'goal', customCategories);
  const isPiggybank = goal.type === 'piggybank';
  let statusColor = '#3b82f6'; let statusLabel = 'En cours';
  if (isPiggybank) { statusColor = '#14b8a6'; statusLabel = 'Tirelire'; }
  else if (plan.notStarted) { statusColor = '#94a3b8'; statusLabel = 'Programmé'; }
  else if (plan.isLate) { statusColor = '#ef4444'; statusLabel = plan.isReached ? 'Cible atteinte · frais dus' : 'En retard'; }
  else if (plan.isReached) { statusColor = '#10b981'; statusLabel = 'Atteint'; }

  return (
    <Card
      role="button"
      tabIndex={0}
      onClick={onOpen}
      onKeyDown={(event) => { if (event.target === event.currentTarget && (event.key === 'Enter' || event.key === ' ')) { event.preventDefault(); onOpen(); } }}
      className={`flex cursor-pointer flex-col transition-shadow focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-300 ${goal.pinned ? 'ring-2 ring-brand-500 shadow-md' : ''}`}
    >
      {goal.imageUrl && <div className="-mx-4 -mt-4 mb-4 h-36 overflow-hidden rounded-t-2xl bg-slate-100 sm:h-44"><img src={goal.imageUrl} alt={goal.name || 'Photo de l’objectif'} className="h-full w-full object-cover" loading="lazy" referrerPolicy="no-referrer"/></div>}
      <div className="mb-3 flex items-start justify-between gap-2">
        <button type="button" onClick={(event) => { event.stopPropagation(); onOpen(); }} className="min-w-0 flex-1 rounded-lg text-left focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-300">
          <div className="flex items-center gap-2"><span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ backgroundColor: category?.color || '#94a3b8' }} /><p className="truncate text-lg font-bold text-slate-900">{goal.name}</p></div>
          {!isPiggybank && (<p className="mt-1 text-xs text-slate-500">{formatCurrency(goal.targetAmount)} — {formatCurrency(plan.amountPerPayment)} / {plan.frequencyDays} j</p>)}
          {isPiggybank && goal.targetAmount > 0 && <p className="mt-1 text-xs text-slate-500">Cible : {formatCurrency(goal.targetAmount)}</p>}
          <p className="mt-1 text-[10px] font-semibold text-brand-700">Ouvrir la fiche et l’historique →</p>
        </button>
        <div className="flex shrink-0 items-center gap-1">
          <button type="button" onClick={(event) => { event.stopPropagation(); onTogglePin(goal.id, goal.pinned); }} className={`rounded-lg p-1.5 transition-colors ${goal.pinned ? 'text-amber-500 hover:bg-amber-50' : 'text-slate-300 hover:bg-slate-100'}`} title={goal.pinned ? "Désépingler" : "Épingler"} aria-label={goal.pinned ? "Désépingler" : "Épingler"}><Pin size={18} className={goal.pinned ? 'fill-current' : ''} /></button>
          <button type="button" onClick={(event) => { event.stopPropagation(); onEdit(); }} className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100" aria-label="Modifier l’épargne"><Pencil size={16} /></button>
        </div>
      </div>
      <div className="mb-2"><span className="inline-block rounded-full px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide text-white" style={{ backgroundColor: statusColor }}>{statusLabel}</span></div>

      {isPiggybank ? (
        <div className="mb-4 flex items-center justify-between gap-3"><div className="flex h-11 w-11 items-center justify-center rounded-2xl bg-brand-50 text-brand-700"><PiggyBank size={22} /></div><div className="min-w-0 flex-1 text-right"><p className="text-xs text-slate-500">Total épargné</p><p className="text-lg font-bold text-brand-700">{formatCurrency(plan.totalDeposited)}</p>{plan.hasTarget && <p className="text-[10px] text-slate-500">{Math.round(plan.progress)}% de la cible</p>}</div></div>
      ) : (
        <div className="mb-4 flex items-center gap-4">
          <ProgressCircle value={plan.progress} size={70} />
          <div className="flex-1 space-y-1">
            <div className="flex justify-between text-sm"><span className="text-slate-500">Épargné</span><span className="font-semibold text-brand-600">{formatCurrency(plan.totalDeposited)}</span></div>
            {plan.totalDebt > 0 && (<div className="flex justify-between text-sm"><span className="text-red-500">Dettes</span><span className="font-semibold text-red-600">{formatCurrency(plan.totalDebt)}</span></div>)}
            {plan.penalty > 0 && (<div className="flex justify-between text-sm"><span className="text-red-500">Pénalité de retard</span><span className="font-semibold text-red-600">{formatCurrency(plan.penalty)}</span></div>)}
            <div className="flex justify-between text-xs pt-1 border-t border-slate-100"><span className="text-slate-400">Échéance</span><span className="font-medium text-slate-600">{formatDate(goal.deadline)}</span></div>
          </div>
        </div>
      )}

      <div className="mt-auto space-y-2">
        <Button type="button" variant="outline" className="w-full" onClick={(event) => { event.stopPropagation(); const prompt = `Analyse mon épargne « ${goal.name} » dans Pata. Type : ${isPiggybank ? 'caisse / tirelire' : 'objectif daté'}. Montant épargné : ${plan.totalDeposited} FCFA. ${isPiggybank ? (goal.targetAmount ? `Cible : ${goal.targetAmount} FCFA.` : 'Aucune cible définie.') : `Cible : ${goal.targetAmount} FCFA. Échéance : ${goal.deadline || 'non précisée'}. Reste : ${plan.remaining} FCFA.`} Ajustements de régularité actuels : ${plan.penalty || 0} FCFA. Donne-moi un bilan court et des conseils concrets sans modifier mes données.`; window.dispatchEvent(new CustomEvent('pata:assistant-open', { detail: { prompt } })); }}><MessageCircle size={15}/> Analyser avec Mč</Button>
        <Button variant="outline" className="w-full" onClick={(event) => { event.stopPropagation(); onOpen(); }}><TrendingUp size={16} /> {isPiggybank ? 'Ouvrir la caisse' : 'Voir détails et verser'}</Button>
        {isPiggybank ? (
          <Button className="w-full bg-slate-900 text-white hover:bg-slate-800" onClick={(event) => { event.stopPropagation(); onAskWithdraw(goal, 'cancel'); }}><Unlock size={16} /> Casser la tirelire</Button>
        ) : plan.isReached ? (
          <Button className="w-full bg-brand-600 hover:bg-brand-700 text-white" onClick={(event) => { event.stopPropagation(); onAskWithdraw(goal, 'withdraw'); }}><ArrowDownToLine size={16} /> Retirer</Button>
        ) : (
          <Button variant="outline" className="w-full text-red-600 border-red-200 hover:bg-red-50" onClick={(event) => { event.stopPropagation(); onAskWithdraw(goal, 'cancel'); }}><ShieldAlert size={16} /> Annuler l'objectif</Button>
        )}
      </div>
    </Card>
  );
}

export default function GoalsPage() {
  const { appAlert, dialog } = useAppDialog();
  const { user } = useAuth();
  const { language } = useLanguage();
  const isEnglish = language === 'en';
  const { profile } = useProfile();
  const { goals } = useGoals();
  const [open, setOpen] = usePersistentPageState('goals', 'editorOpen', false, user?.uid);
  const [nextAction, setNextAction] = useState(null);
  const [editingGoal, setEditingGoal] = usePersistentPageState('goals', 'editingGoal', null, user?.uid);
  const [selected, setSelected] = usePersistentPageState('goals', 'selectedGoal', null, user?.uid);
  const [confirmGoal, setConfirmGoal] = useState(null);
  const [confirmType, setConfirmType] = useState(null);
  const [confirmBusy, setConfirmBusy] = useState(false);
  const [deleteGoalId, setDeleteGoalId] = useState(null);

  const sortedGoals = useMemo(() => {
    return [...goals].filter((goal) => !goal.closed).sort((a, b) => {
      if (a.pinned && !b.pinned) return -1;
      if (!a.pinned && b.pinned) return 1;
      const dateA = a.createdAt?.toDate ? a.createdAt.toDate() : new Date(a.createdAt);
      const dateB = b.createdAt?.toDate ? b.createdAt.toDate() : new Date(b.createdAt);
      return dateB - dateA;
    });
  }, [goals]);

  const currentMonthKey = new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Douala', year: 'numeric', month: '2-digit' }).format(new Date());
  const goalExpiry = profile?.premiumUntil?.toDate ? profile.premiumUntil.toDate() : new Date(profile?.premiumUntil || 0);
  const premiumActive = Number.isFinite(goalExpiry.getTime()) && goalExpiry > new Date();
  const usedGoalQuota = profile?.monthlyStats?.lastResetMonth === currentMonthKey ? Number(profile?.monthlyStats?.goals) || 0 : 0;
  const goalQuotaReached = !premiumActive && usedGoalQuota >= 1;
  const openCreate = () => { if (goalQuotaReached) return; setEditingGoal(null); setOpen(true); };
  const openEdit = (goal) => { setEditingGoal(goal); setOpen(true); };
  const closeForm = () => { setOpen(false); setEditingGoal(null); };
  const askWithdraw = (goal, type) => { setConfirmGoal(goal); setConfirmType(type); };
  const handleTogglePin = async (id, currentStatus) => { await toggleGoalPin(user.uid, id, currentStatus); };

  const handleConfirmAction = async (action, payoutDetails) => {
    if (!confirmGoal || !confirmType) return;
    setConfirmBusy(true);
    try {
      const token = await user.getIdToken();
      const res = await fetch(`/api/goals/${confirmType}`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: JSON.stringify({ goalId: confirmGoal.id, ...payoutDetails }) });
      const data = await res.json();
      if (data.success) {
        await appAlert(isEnglish ? `Request submitted for ${formatCurrency(data.amount)}. Payment will be made after review.` : `Demande envoyée pour ${formatCurrency(data.amount)}. Le paiement sera effectué après vérification.`, { kind: 'success', title: isEnglish ? 'Request submitted' : 'Demande envoyée' });
        setConfirmGoal(null); setConfirmType(null); setSelected(null);
      } else { await appAlert(translateText(data.error || 'Erreur.', language), { kind: 'danger', title: isEnglish ? 'Request failed' : 'Demande impossible' }); }
    } catch (error) { await appAlert(translateText(error.message || 'Erreur.', language), { kind: 'danger', title: isEnglish ? 'Request failed' : 'Demande impossible' }); } finally { setConfirmBusy(false); }
  };

  const handleDeleteGoal = async () => {
    if (!deleteGoalId) return;
    try { await deleteGoal(user.uid, deleteGoalId); setDeleteGoalId(null); }
    catch (error) { await appAlert(translateText(error.message || 'Impossible de supprimer cette épargne.', language), { kind: 'danger', title: isEnglish ? 'Could not delete savings' : 'Suppression impossible' }); }
  };

  return (
    <div className="space-y-6">
      {nextAction && <NextBestAction key={nextAction.sequence} actionKey="goal-created" title={isEnglish ? 'Your savings space is ready' : 'Ton espace d’épargne est prêt'} description={isEnglish ? 'Add your first deposit to track progress toward your goal.' : 'Ajoute ton premier versement pour suivre la progression de ton objectif.'} href="/goals" cta={isEnglish ? 'View my savings' : 'Voir mon épargne'} />}
      <div className="pata-page-heading flex flex-wrap items-end justify-between gap-3">
        <div><h1 className="pata-page-title text-2xl font-bold text-slate-900">Épargne & Objectifs</h1><p className="text-sm text-slate-500">Gère tes objectifs datés ou ta tirelire libre.</p></div>
        <Button onClick={openCreate} data-pata-tour="goal-create" disabled={goalQuotaReached} className={goalQuotaReached ? 'opacity-50 grayscale' : ''}><Plus size={16} /> {goalQuotaReached ? 'Limite atteinte' : 'Créer une épargne'}</Button>
      </div>
      {!premiumActive && (
        <div className={`pata-quota-panel rounded-xl border p-3 ${goalQuotaReached ? 'border-amber-200 bg-amber-50' : 'border-slate-200 bg-white'}`}>
          <div className="flex flex-wrap items-center justify-between gap-2"><div><p className="text-sm font-semibold text-slate-800">Création d’épargne ce mois-ci</p><p className="text-xs text-slate-500">{usedGoalQuota} sur 1 autorisée avec le compte gratuit. Un objectif gratuit peut durer jusqu’à deux mois.</p></div><span className="text-sm font-bold text-slate-700">{Math.min(usedGoalQuota, 1)}/1</span></div>
          {goalQuotaReached && <div className="mt-3 flex flex-wrap items-center justify-between gap-2"><p className="text-xs text-amber-800">Tu as utilisé ta création gratuite de ce mois.</p><Button size="sm" onClick={() => window.location.assign('/premium')}>Passer à Premium</Button></div>}
        </div>
      )}

      <WithdrawalHistory type="savings" />

      {goals.length === 0 ? (
        <EmptyState icon={Target} title="Aucune épargne" description="Crée un objectif ou une tirelire pour commencer." action={<Button onClick={openCreate} disabled={goalQuotaReached}><Plus size={16} /> {goalQuotaReached ? "Limite atteinte" : "Créer"}</Button>} />
      ) : (
        <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-2">
          {sortedGoals.map((g) => (<GoalCard key={g.id} goal={g} onOpen={() => setSelected(g)} onEdit={() => openEdit(g)} onAskWithdraw={askWithdraw} onTogglePin={handleTogglePin} onDelete={() => setDeleteGoalId(g.id)} />))}
        </div>
      )}

      {open && <GoalFormModal key={editingGoal?.id || 'new'} open={open} onClose={closeForm} goal={editingGoal} onSaved={() => setNextAction({ sequence: Date.now() })} />}
      {selected && (<GoalDetail goal={selected} onClose={() => setSelected(null)} onAskWithdraw={(g, type) => { setSelected(null); askWithdraw(g, type); }} onNotify={appAlert} />)}
      {confirmGoal && confirmType && (<ConfirmWithdrawModal goal={confirmGoal} actionType={confirmType} onClose={() => { setConfirmGoal(null); setConfirmType(null); }} onConfirm={handleConfirmAction} busy={confirmBusy} />)}

      <ConfirmDialog open={!!deleteGoalId} onClose={() => setDeleteGoalId(null)} onConfirm={handleDeleteGoal} title="Supprimer cet objectif ?" message="Une épargne qui contient encore de l’argent ne peut pas être supprimée directement. Retire d’abord les fonds depuis sa fiche. La suppression ne rend pas une création gratuite." confirmWord="SUPPRIMER" confirmLabel="Supprimer définitivement" variant="danger" />
      {dialog}
    </div>
  );
}