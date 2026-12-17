'use client';

import Link from 'next/link';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Banknote, Plus, RefreshCw, CheckCircle2, Clock, XCircle, AlertCircle, AlertTriangle, ShieldCheck, RotateCcw, Ban, ImagePlus, X, Loader2 } from 'lucide-react';
import { Card, CardTitle } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import { EmptyState } from '@/components/ui/EmptyState';
import { useAuth } from '@/hooks/useAuth';
import { useProfile } from '@/hooks/useProfile';
import { useDeposits } from '@/hooks/useDeposits';
import { formatCurrency, formatDate, getPreferredLocale } from '@/lib/utils';
import { AssistantShortcut } from '@/components/ai/AssistantShortcut';
import { usePersistentPageState } from '@/hooks/usePersistentPageState';
import { PaymentMethodFields, continueUnifiedPayment, getUnifiedPaymentStatus, getPaymentQuote } from '@/components/payments/PaymentMethodFields';
import { CLOUDINARY_CLOUD_NAME, CLOUDINARY_UPLOAD_PRESET } from '@/lib/profile/cloudinaryAvatar.mjs';
import { isPaymentClaimableStatus, normalizePaymentStatus, resolvePaymentStatus } from '@/lib/payments/paymentStatus.mjs';

const QUICK_AMOUNTS = [500, 1000, 2000, 5000, 10000, 25000];

function statusInfo(value, createdAt) {
  switch (resolvePaymentStatus(value, createdAt)) {
    case 'CONFIRMED': return { Icon: CheckCircle2, color: 'text-emerald-700', label: 'Réussi' };
    case 'FAILED': return { Icon: XCircle, color: 'text-red-600', label: 'Échoué' };
    case 'CANCELLED': return { Icon: Ban, color: 'text-slate-600', label: 'Annulé' };
    case 'EXPIRED': return { Icon: Clock, color: 'text-red-600', label: 'Expiré' };
    case 'PROCESSING': return { Icon: RefreshCw, color: 'text-blue-700', label: 'En cours de traitement' };
    case 'OTP_REQUIRED': return { Icon: ShieldCheck, color: 'text-amber-700', label: 'Validation requise' };
    case 'RECONCILIATION_REQUIRED': return { Icon: AlertTriangle, color: 'text-orange-700', label: 'Vérification nécessaire' };
    case 'REFUNDED': return { Icon: RotateCcw, color: 'text-sky-700', label: 'Remboursé' };
    case 'REVERSED': return { Icon: RotateCcw, color: 'text-orange-700', label: 'Paiement reversé' };
    case 'PENDING': return { Icon: Clock, color: 'text-amber-700', label: 'En attente' };
    default: return { Icon: AlertCircle, color: 'text-slate-500', label: 'Statut inconnu' };
  }
}

async function uploadPaymentClaimScreenshot(file) {
  const allowed = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'];
  if (!file || !allowed.includes(String(file.type || '').toLowerCase()) || file.size < 1 || file.size > 8 * 1024 * 1024) {
    throw new Error('Chaque capture doit être une image JPG, PNG, WEBP ou GIF de 8 Mo maximum.');
  }
  const form = new FormData();
  form.append('file', file, file.name || 'capture-paiement');
  form.append('upload_preset', CLOUDINARY_UPLOAD_PRESET);
  form.append('folder', 'pata/support');
  const response = await fetch('https://api.cloudinary.com/v1_1/' + CLOUDINARY_CLOUD_NAME + '/auto/upload', { method: 'POST', body: form });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok || !payload.secure_url || !['image', 'raw'].includes(payload.resource_type)) {
    throw new Error(payload?.error?.message || 'La capture n’a pas pu être envoyée. Réessaie.');
  }
  const uploadedUrl = new URL(payload.secure_url);
  if (uploadedUrl.protocol !== 'https:' || uploadedUrl.hostname !== 'res.cloudinary.com' || !uploadedUrl.pathname.startsWith('/' + CLOUDINARY_CLOUD_NAME + '/') || !uploadedUrl.pathname.includes('/pata/support/')) {
    throw new Error('Le fichier reçu par le service d’images est invalide.');
  }
  return {
    name: String(file.name || 'Capture de paiement').slice(0, 120),
    mimeType: String(file.type || 'image/jpeg').toLowerCase(),
    bytes: file.size,
    url: uploadedUrl.toString(),
  };
}

export default function WalletPage() {
  const { user } = useAuth();
  const { profile } = useProfile();
  const { deposits, loading } = useDeposits();

  const [amount, setAmount] = usePersistentPageState('wallet', 'amount', '1000', user?.uid);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [paymentNotice, setPaymentNotice] = useState('');
  const [paymentSelection, setPaymentSelection] = useState({ countryCode: 'CM', currency: 'XAF', operator: '', operatorCode: '', phone: '' });
  const [paymentQuote, setPaymentQuote] = useState(null);
  const [quoteLoading, setQuoteLoading] = useState(false);
  const [quoteError, setQuoteError] = useState('');
  const [walletTransactions, setWalletTransactions] = useState([]);
  const [transactionsLoading, setTransactionsLoading] = useState(true);
  const [claimFor, setClaimFor] = useState(null);
  const [claimText, setClaimText] = useState('Bonjour, je souhaite signaler un problème concernant cette transaction. Merci de vérifier la situation.');
  const [claimFiles, setClaimFiles] = useState([]);
  const [claimLoading, setClaimLoading] = useState(false);
  const [claimError, setClaimError] = useState('');
  const [claimNotice, setClaimNotice] = useState('');
  const [paymentClaimMessages, setPaymentClaimMessages] = useState([]);

  const pollRef = useRef(null);

  useEffect(() => {
    let active = true;
    const loadWalletTransactions = async () => {
      if (!user) { setTransactionsLoading(false); return; }
      try {
        const token = await user.getIdToken();
        const response = await fetch('/api/wallet/transactions', {
          headers: { Authorization: 'Bearer ' + token },
        });
        const result = await response.json().catch(() => ({}));
        if (!response.ok || !result.success) throw new Error(result.error || 'Impossible de charger les opérations.');
        if (active) setWalletTransactions(result.transactions || []);
      } catch (loadError) {
        if (active) console.warn('[PATA WALLET TRANSACTIONS]', loadError.message || loadError);
      } finally {
        if (active) setTransactionsLoading(false);
      }
    };
    loadWalletTransactions();
    return () => { active = false; };
  }, [user]);

  useEffect(() => {
    if (!user) { setPaymentClaimMessages([]); return undefined; }
    let active = true;
    const loadPaymentClaimMessages = async () => {
      try {
        const token = await user.getIdToken();
        const response = await fetch('/api/support/conversations?limit=50', {
          headers: { Authorization: 'Bearer ' + token },
          cache: 'no-store',
        });
        const result = await response.json().catch(() => ({}));
        if (!response.ok || !result.success) return;
        const decisions = (result.conversations || [])
          .filter((conversation) => conversation.category === 'payment_claim'
            && ['accepted', 'rejected'].includes(conversation.paymentClaim?.status)
            && String(conversation.paymentClaim?.decisionMessage || '').trim())
          .sort((a, b) => Date.parse(b.paymentClaim?.decidedAt || b.updatedAt || 0) - Date.parse(a.paymentClaim?.decidedAt || a.updatedAt || 0));
        if (active) setPaymentClaimMessages(decisions);
      } catch (loadError) {
        if (active) console.warn('[PATA WALLET PAYMENT CLAIM MESSAGES]', loadError?.message || loadError);
      }
    };
    void loadPaymentClaimMessages();
    return () => { active = false; };
  }, [user]);

  const balance = profile?.balance || 0;
  const parsedAmount = Number(amount);
  const validAmount = /^\d+$/.test(String(amount)) && Number.isSafeInteger(parsedAmount) && parsedAmount >= 100;
  const serviceFee = validAmount ? Math.round(parsedAmount * 0.02) : 0;
  const totalToPay = paymentQuote?.totalToPayXAF || (validAmount ? parsedAmount + serviceFee : 0);
  const localQuoteTotal = paymentQuote && paymentQuote.totalToPayCurrency !== 'XAF'
    ? new Intl.NumberFormat(undefined, { style: 'currency', currency: paymentQuote.totalToPayCurrency, maximumFractionDigits: 0 }).format(Math.round(paymentQuote.totalToPay))
    : formatCurrency(totalToPay);

  useEffect(() => {
    let active = true;
    if (!user || !validAmount || !paymentSelection.countryCode || !paymentSelection.currency
      || !paymentSelection.operator || (!['CM', 'BF', 'NE'].includes(paymentSelection.countryCode) && !paymentSelection.operatorCode) || !String(paymentSelection.phone || '').replace(/\D/g, '').length) {
      setPaymentQuote(null);
      setQuoteError('');
      setQuoteLoading(false);
      return () => { active = false; };
    }
    setQuoteLoading(true);
    setQuoteError('');
    getPaymentQuote(user, { operation: 'wallet', amount: parsedAmount, ...paymentSelection })
      .then((quote) => { if (active) setPaymentQuote(quote); })
      .catch((err) => { if (active) { setPaymentQuote(null); setQuoteError(err.message || 'Impossible de calculer les frais.'); } })
      .finally(() => { if (active) setQuoteLoading(false); });
    return () => { active = false; };
  }, [user, validAmount, parsedAmount, paymentSelection.countryCode, paymentSelection.currency, paymentSelection.operator, paymentSelection.operatorCode, paymentSelection.phone]);

  const pendingDeposits = useMemo(
    () => deposits.filter((d) => ['PENDING', 'PROCESSING', 'OTP_REQUIRED', 'UNKNOWN'].includes(resolvePaymentStatus(d.status, d.createdAt))),
    [deposits]
  );
  const pendingKey = pendingDeposits.map((d) => d.id).sort().join(',');

  const verifyTransaction = useCallback(
    async (transId) => {
      if (!user) return false;
      try {
        const data = await getUnifiedPaymentStatus(user, transId);
        if (data.status === 'CONFIRMED') {
          setPaymentNotice('Recharge confirmée. Ton portefeuille a été crédité.');
          return true;
        }
        if (['FAILED', 'CANCELLED', 'EXPIRED'].includes(normalizePaymentStatus(data.status))) {
          setPaymentNotice(data.status === 'CANCELLED' ? 'Paiement annulé. Aucun montant n’a été crédité.' : data.status === 'EXPIRED' ? 'Le délai de paiement a expiré. Aucun montant n’a été crédité.' : 'Le paiement a échoué. Aucun montant n’a été crédité.');
        }
        return false;
      } catch {
        return false;
      }
    },
    [user]
  );

  useEffect(() => {
    if (pollRef.current) { clearInterval(pollRef.current); pollRef.current = null; }
    if (!pendingKey) return;

    const ids = pendingKey.split(',').filter(Boolean);
    ids.forEach((id) => verifyTransaction(id));
    pollRef.current = setInterval(() => {
      ids.forEach((id) => verifyTransaction(id));
    }, 10000);

    return () => {
      if (pollRef.current) { clearInterval(pollRef.current); pollRef.current = null; }
    };
  }, [pendingKey, verifyTransaction]);

  const openPaymentClaim = (deposit) => {
    setClaimFor(deposit);
    setClaimText('Bonjour, je souhaite signaler un problème concernant cette transaction. Merci de vérifier la situation.');
    setClaimFiles([]);
    setClaimError('');
  };

  const submitPaymentClaim = async (event) => {
    event.preventDefault();
    if (!user || !claimFor || claimLoading) return;
    if (!claimText.trim() && !claimFiles.length) {
      setClaimError('Explique brièvement le problème ou joins une capture de confirmation.');
      return;
    }
    setClaimLoading(true);
    setClaimError('');
    try {
      const attachments = [];
      for (const file of claimFiles.slice(0, 2)) attachments.push(await uploadPaymentClaimScreenshot(file));
      const token = await user.getIdToken();
      const response = await fetch('/api/support/messages', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
        body: JSON.stringify({
          text: claimText.trim(),
          attachments,
          category: 'payment_claim',
          paymentClaim: {
            reference: claimFor.id,
            amount: Number(claimFor.amount) || 0,
            currency: String(claimFor.currency || 'XAF').toUpperCase(),
            provider: String(claimFor.provider || claimFor.method || 'Prestataire de paiement').slice(0, 60),
            providerStatus: String(claimFor.providerStatus || claimFor.status || '').slice(0, 80),
            canonicalStatus: normalizePaymentStatus(claimFor.status),
          },
          clientMessageId: (window.crypto?.randomUUID?.() || ('claim' + Date.now().toString(36) + Math.random().toString(36).slice(2))).replace(/[^A-Za-z0-9_-]/g, '').slice(0, 100),
        }),
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok || !result.success) throw new Error(result.error || 'Impossible d’envoyer la réclamation.');
      setClaimFor(null);
      setClaimFiles([]);
      setClaimNotice('Ta réclamation a été transmise au support Pata. Tu pourras suivre la réponse dans tes messages de support.');
    } catch (submissionError) {
      setClaimError(submissionError.message || 'La réclamation n’a pas pu être envoyée.');
    } finally {
      setClaimLoading(false);
    }
  };

  const onSubmit = async (e) => {
    e.preventDefault();
    setError('');
    setPaymentNotice('');
    const amountNum = Number(amount);
    if (!/^\d+$/.test(String(amount)) || !Number.isSafeInteger(amountNum) || amountNum < 100) {
      return setError('Saisis un montant entier, sans virgule ni point, d’au moins 100 FCFA.');
    }
    setSubmitting(true);
    try {
      const token = await user.getIdToken();
      const res = await fetch('/api/fapshi/checkout', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ amount: amountNum, description: 'Recharge de solde', ...paymentSelection }),
      });
      const data = await res.json();
      if (!data.success) throw new Error(data.error || 'Recharge indisponible pour le moment.');
      const result = await continueUnifiedPayment(user, data);
      if (result?.reference && result.status !== 'CONFIRMED') setPaymentNotice('Paiement en attente de validation. Ton portefeuille sera crédité automatiquement après confirmation.');
      if (result?.status === 'CONFIRMED') setPaymentNotice('Recharge confirmée. Ton portefeuille a été mis à jour.');
    } catch (err) {
      setError('Impossible de lancer la recharge pour le moment. Vérifie ta connexion puis réessaie.');
      setSubmitting(false);
    }
  };

  return (
    <div className="space-y-4">
      <div className="pata-page-heading flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="pata-page-title text-2xl font-bold text-slate-900">Portefeuille</h1>
        </div>
        <AssistantShortcut label="Comprendre mon portefeuille" prompt="Explique-moi le fonctionnement de mon portefeuille Pata, la différence entre solde disponible, recharge initiée, paiement confirmé et argent affecté aux objectifs. Aide-moi à vérifier mes opérations sans en créer ni en modifier aucune." />
      </div>

      <Card className="border border-slate-200 bg-white">
        <div className="flex items-center justify-between">
          <div>
            <p className="text-xs font-semibold uppercase tracking-wider text-slate-500">Solde disponible</p>
            <p className="mt-1 text-3xl font-bold tracking-tight text-slate-950">{formatCurrency(balance)}</p>
          </div>
          <Banknote size={32} className="text-slate-300" />
        </div>
      </Card>

      <Card>
        <CardTitle className="mb-3">Recharger mon solde</CardTitle>
        <form onSubmit={onSubmit} className="space-y-3">
          <div>
            <label className="mb-1 block text-sm font-medium text-slate-700">Montant (FCFA)</label>
            <input
              type="text"
              inputMode="numeric"
              pattern="[0-9]+"
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
              className="pata-field h-11 w-full rounded-xl border border-slate-200 bg-white px-3 text-sm"
              required
            />
            <div className="mt-2 flex flex-wrap gap-2">
              {QUICK_AMOUNTS.map((v) => (
                <button
                  type="button"
                  key={v}
                  onClick={() => setAmount(String(v))}
                  className="pata-filter-pill rounded-full border border-slate-300 px-3 py-1 text-xs font-medium text-slate-700 transition hover:border-brand-500 hover:text-brand-600"
                >
                  {v.toLocaleString(getPreferredLocale())}
                </button>
              ))}
            </div>
          </div>
          <PaymentMethodFields user={user} value={paymentSelection} onChange={setPaymentSelection} amountXAF={paymentQuote?.totalToPayXAF || totalToPay} disabled={submitting} />
          <div className="rounded-xl border border-slate-200 bg-slate-50 p-3">
            <div className="flex items-center justify-between gap-3 text-xs text-slate-600"><span>Montant crédité au portefeuille</span><strong className="tabular-nums text-slate-900">{validAmount ? formatCurrency(parsedAmount) : '—'}</strong></div>
            <div className="mt-2 flex items-center justify-between gap-3 text-xs text-slate-600"><span>Commission Pata (2 %)</span><strong className="tabular-nums text-slate-900">{validAmount ? formatCurrency(serviceFee) : '—'}</strong></div>
            {paymentQuote && <div className="mt-2 flex items-center justify-between gap-3 text-xs text-slate-600"><span>Frais d’encaissement</span><strong className="tabular-nums text-slate-900">{new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 }).format(paymentQuote.providerFee)} {paymentQuote.providerFeeCurrency}</strong></div>}
            {quoteLoading && <p className="mt-2 text-xs text-slate-500">Calcul des frais du réseau sélectionné…</p>}
            {quoteError && <p role="alert" className="mt-2 text-xs leading-5 text-red-600">{quoteError}</p>}
            <div className="mt-3 flex items-center justify-between gap-3 border-t border-slate-200 pt-3 text-sm font-bold text-slate-950"><span>Total à payer</span><span className="tabular-nums">{validAmount ? (paymentQuote ? localQuoteTotal : (quoteLoading ? 'Calcul…' : formatCurrency(totalToPay))) : '—'}</span></div>
            {paymentQuote?.feeChargeMode === 'DEDUCTED' && <p className="mt-2 text-[11px] leading-4 text-slate-500">Les frais sont retenus par l’opérateur selon le tarif de ce réseau. Le montant crédité reste celui indiqué ci-dessus.</p>}
          </div>
          {error && <p className="text-sm text-red-600">{error}</p>}
          {paymentNotice && <p role="status" className="rounded-lg bg-emerald-50 px-3 py-2 text-xs leading-5 text-emerald-800">{paymentNotice}</p>}
          <Button type="submit" className="w-full" disabled={submitting || quoteLoading || Boolean(quoteError) || !paymentQuote}>
            <Plus size={16} /> {submitting ? 'Ouverture…' : validAmount ? 'Payer ' + localQuoteTotal : 'Recharger'}
          </Button>
          <p className="text-xs leading-5 text-slate-500">Le montant saisi sera crédité sur ton portefeuille après confirmation. La commission Pata de 2 % et les frais exacts du réseau sélectionné sont calculés avant la validation.</p>
        </form>
      </Card>

      {walletTransactions.length > 0 && (
        <Card>
          <CardTitle className="mb-3">Autres opérations du portefeuille</CardTitle>
          {transactionsLoading ? <p className="py-3 text-xs text-slate-500">Chargement…</p> : (
            <ul className="divide-y divide-slate-100">
              {walletTransactions.map((transaction) => (
                <li key={transaction.id} className="flex items-center justify-between gap-3 py-3">
                  <div className="min-w-0">
                    <p className="truncate text-sm font-semibold text-slate-800">{transaction.description || (transaction.type === 'COTISATION_CHAT_ACCESS' ? 'Déblocage du chat d’une cotisation' : 'Opération du portefeuille')}</p>
                    {transaction.groupName && <p className="mt-0.5 truncate text-xs text-slate-500">{transaction.groupName}</p>}
                    <p className="mt-0.5 text-[10px] text-slate-400">{transaction.createdAt ? new Date(transaction.createdAt).toLocaleString(getPreferredLocale()) : 'Date non disponible'}</p>
                  </div>
                  <span className="shrink-0 text-sm font-bold text-red-600">− {formatCurrency(transaction.amount)}</span>
                </li>
              ))}
            </ul>
          )}
        </Card>
      )}

      {claimNotice && <p role="status" className="rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-2.5 text-xs text-emerald-800">{claimNotice}</p>}
      {paymentClaimMessages.length > 0 && (
        <Card>
          <div className="mb-3 flex items-center justify-between gap-3">
            <CardTitle>Messages du support</CardTitle>
            <span className="rounded-full bg-slate-100 px-2.5 py-1 text-[10px] font-semibold text-slate-600">{paymentClaimMessages.length}</span>
          </div>
          <div className="space-y-3">
            {paymentClaimMessages.map((conversation) => {
              const claim = conversation.paymentClaim || {};
              const accepted = claim.status === 'accepted';
              return (
                <article key={conversation.id} className="rounded-xl border border-slate-200 bg-slate-50 p-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className={'rounded-full px-2.5 py-1 text-[10px] font-semibold ' + (accepted ? 'bg-emerald-100 text-emerald-800' : 'bg-rose-100 text-rose-800')}>{accepted ? 'Réclamation acceptée' : 'Réclamation refusée'}</span>
                    <span className="text-[10px] text-slate-400">{claim.decidedAt ? formatDate(new Date(claim.decidedAt)) : ''}</span>
                  </div>
                  <p className="mt-2 text-[11px] text-slate-500">Transaction {claim.reference || '—'} · {formatCurrency(claim.amount || 0)}</p>
                  <p className="mt-2 whitespace-pre-wrap text-xs leading-5 text-slate-700">{claim.decisionMessage}</p>
                  <Link href={'/support?conversation=' + encodeURIComponent(conversation.id)} className="mt-3 inline-flex text-xs font-semibold text-emerald-800 underline">Voir toute la conversation</Link>
                </article>
              );
            })}
          </div>
        </Card>
      )}
      <Card>
        <div className="mb-3 flex items-center justify-between">
          <CardTitle>Historique</CardTitle>
          {pendingDeposits.length > 0 && (
            <span className="flex items-center gap-1 text-xs font-medium text-amber-600">
              <RefreshCw size={12} className="animate-spin" /> Vérification
            </span>
          )}
        </div>
        {loading ? (
          <div className="flex justify-center py-8">
            <div className="h-6 w-6 animate-spin rounded-full border-2 border-brand-600 border-t-transparent" />
          </div>
        ) : deposits.length === 0 ? (
          <EmptyState
            icon={Banknote}
            title="Aucune recharge"
            description="Effectue ta première recharge pour alimenter ton solde."
          />
        ) : (
          <ul className="divide-y divide-slate-100">
            {deposits.map((d) => {
              const { Icon, color, label } = statusInfo(d.status, d.createdAt);
              return (
                <li key={d.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
                  <div>
                    <p className="text-sm font-semibold text-slate-800">{formatCurrency(d.amount)}</p>
                    <p className="text-xs text-slate-500">
                      {formatDate(d.createdAt?.toDate ? d.createdAt.toDate() : d.createdAt)}
                    </p>
                    {d.provider && <p className="mt-0.5 text-[10px] text-slate-400">{String(d.provider).toUpperCase()}</p>}
                    {d.providerStatus && d.providerStatus !== d.status && <p className="mt-0.5 text-[10px] text-slate-400">Statut prestataire : {String(d.providerStatus)}</p>}
                  </div>
                  <div className="flex items-center gap-3">
                    <span className={`flex items-center gap-1 text-xs font-medium ${color}`}>
                      <Icon size={14} /> {label}
                    </span>
                    {['PENDING', 'PROCESSING', 'OTP_REQUIRED', 'UNKNOWN', 'RECONCILIATION_REQUIRED'].includes(resolvePaymentStatus(d.status, d.createdAt)) && (
                      <button type="button" onClick={() => verifyTransaction(d.id)} className="rounded-lg border border-slate-300 px-2 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50">
                        Vérifier
                      </button>
                    )}
                    {isPaymentClaimableStatus(resolvePaymentStatus(d.status, d.createdAt)) && (
                      <button type="button" onClick={() => openPaymentClaim(d)} className="rounded-lg border border-emerald-200 bg-emerald-50 px-2.5 py-1.5 text-xs font-semibold text-emerald-800 hover:bg-emerald-100">
                        Signaler
                      </button>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </Card>
      {claimFor && (
        <div className="fixed inset-0 z-[260] flex items-end justify-center bg-slate-950/55 p-0 sm:items-center sm:p-4">
          <section role="dialog" aria-modal="true" aria-labelledby="payment-claim-title" className="max-h-[92dvh] w-full max-w-lg overflow-y-auto rounded-t-3xl bg-white p-4 shadow-2xl sm:rounded-2xl sm:p-5">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h2 id="payment-claim-title" className="text-base font-bold text-slate-900">Signaler un problème de paiement</h2>
                <p className="mt-1 text-xs text-slate-500">{formatCurrency(claimFor.amount)} · {formatDate(claimFor.createdAt?.toDate ? claimFor.createdAt.toDate() : claimFor.createdAt)}</p>
                <p className="mt-1 text-[11px] text-slate-500">Référence : {claimFor.id}</p>
              </div>
              <button type="button" onClick={() => { if (!claimLoading) setClaimFor(null); }} aria-label="Fermer" className="rounded-lg p-2 text-slate-500 hover:bg-slate-100"><X size={18}/></button>
            </div>
            <form onSubmit={submitPaymentClaim} className="mt-4 space-y-3">
              <div className="rounded-xl bg-slate-50 p-3 text-xs text-slate-600">
                <p><strong>Compte utilisé :</strong> {user?.email || 'Ton adresse de compte sera jointe automatiquement.'}</p>
                <p className="mt-1"><strong>Statut enregistré :</strong> {statusInfo(claimFor.status, claimFor.createdAt).label}</p>
              </div>
              <label className="block text-xs font-semibold text-slate-700">Explique le problème
                <textarea value={claimText} onChange={(event) => setClaimText(event.target.value)} maxLength={2000} rows={4} className="mt-1.5 w-full rounded-xl border border-slate-200 p-3 text-sm font-normal outline-none focus:border-emerald-600" placeholder="Décris ce qui s’est passé pendant le paiement…"/>
              </label>
              <div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-slate-700">Captures de confirmation</span>
                  <span className="text-[10px] text-slate-500">{claimFiles.length}/2</span>
                </div>
                <input type="file" accept="image/jpeg,image/png,image/webp,image/gif" multiple disabled={claimLoading || claimFiles.length >= 2} onChange={(event) => {
                  const selected = Array.from(event.target.files || []);
                  setClaimFiles((current) => [...current, ...selected].slice(0, 2));
                  event.target.value = '';
                }} className="mt-2 block w-full text-xs text-slate-600 file:mr-3 file:rounded-lg file:border-0 file:bg-emerald-50 file:px-3 file:py-2 file:text-xs file:font-semibold file:text-emerald-800"/>
                {claimFiles.length > 0 && <div className="mt-2 space-y-1.5">{claimFiles.map((file, index) => <div key={index} className="flex items-center gap-2 rounded-lg border border-slate-200 px-2.5 py-2 text-xs"><ImagePlus size={14} className="shrink-0 text-emerald-700"/><span className="min-w-0 flex-1 truncate">{file.name}</span><span className="shrink-0 text-slate-400">{(file.size / 1024 / 1024).toFixed(1)} Mo</span><button type="button" onClick={() => setClaimFiles((current) => current.filter((_, itemIndex) => itemIndex !== index))} disabled={claimLoading} aria-label="Retirer cette capture" className="rounded p-1 text-slate-400 hover:bg-slate-100"><X size={14}/></button></div>)}</div>}
                <p className="mt-1.5 text-[10px] leading-4 text-slate-500">Deux images maximum, 8 Mo par image. Les fichiers seront envoyés de manière sécurisée sur Cloudinary.</p>
                <p className="mt-2 text-[10px] text-slate-500">Tu peux également joindre notre support au <a href="tel:+14236752034" className="font-semibold text-emerald-800 underline">+1 (423) 675-2034</a>.</p>
              </div>
              {claimError && <p role="alert" className="rounded-lg bg-red-50 p-2.5 text-xs text-red-700">{claimError}</p>}
              <div className="flex gap-2 pt-1">
                <button type="button" onClick={() => setClaimFor(null)} disabled={claimLoading} className="h-11 flex-1 rounded-xl border border-slate-200 text-xs font-semibold text-slate-700 disabled:opacity-50">Annuler</button>
                <button type="submit" disabled={claimLoading} className="inline-flex h-11 flex-1 items-center justify-center gap-2 rounded-xl bg-[#075b43] px-3 text-xs font-semibold text-white disabled:opacity-50">{claimLoading ? <Loader2 size={15} className="animate-spin"/> : <ImagePlus size={15}/>} {claimLoading ? 'Envoi…' : 'Envoyer au support'}</button>
              </div>
            </form>
          </section>
        </div>
      )}
    </div>
  );
              }
