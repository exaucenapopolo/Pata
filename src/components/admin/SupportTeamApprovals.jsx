'use client';

import { useCallback, useEffect, useState } from 'react';
import { Check, Loader2, RefreshCw, ShieldCheck, X } from 'lucide-react';

const dateLabel = (value) => {
  if (!value) return 'À l’instant';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? 'À l’instant' : date.toLocaleString('fr-FR', { dateStyle: 'medium', timeStyle: 'short' });
};

export function SupportTeamApprovals({ api }) {
  const [requests, setRequests] = useState([]);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState('');
  const [error, setError] = useState('');
  const [feedback, setFeedback] = useState('');

  const load = useCallback(async (quiet = false) => {
    if (!quiet) setLoading(true);
    try {
      const result = await api('admin/support/team-requests');
      setRequests(result.requests || []);
      setError('');
    } catch (loadError) {
      setError(loadError.message || 'Impossible de charger les demandes d’accès.');
    } finally {
      if (!quiet) setLoading(false);
    }
  }, [api]);

  useEffect(() => {
    void load();
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') void load(true);
    }, 30000);
    return () => window.clearInterval(timer);
  }, [load]);

  const decide = async (requestId, action) => {
    setBusyId(requestId);
    setError('');
    setFeedback('');
    try {
      await api('admin/support/team-requests/' + action, 'POST', { requestId });
      setRequests((current) => current.filter((item) => item.id !== requestId));
      setFeedback(action === 'approve' ? 'Accès support activé. Le membre peut maintenant ouvrir la boîte de réception.' : 'Demande refusée.');
    } catch (decisionError) {
      setError(decisionError.message || 'Impossible de traiter cette demande.');
    } finally {
      setBusyId('');
    }
  };

  return (
    <section className="mb-4 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-start gap-3"><span className="flex h-10 w-10 items-center justify-center rounded-xl bg-[#eef7f0] text-[#0b684c]"><ShieldCheck size={20}/></span><div><h2 className="text-sm font-bold text-slate-900">Demandes d’accès à l’équipe support</h2><p className="mt-1 text-xs leading-5 text-slate-500">Seul l’administrateur principal peut confirmer les nouveaux agents. Ils n’obtiennent aucun accès aux autres outils administrateur.</p></div></div>
        <button type="button" onClick={() => load()} disabled={loading} className="inline-flex h-9 items-center gap-2 rounded-lg border border-slate-200 px-3 text-xs font-semibold text-slate-600 disabled:opacity-50"><RefreshCw size={14} className={loading ? 'animate-spin' : ''}/> Actualiser</button>
      </div>
      {error && <p role="alert" className="mt-3 rounded-lg border border-red-100 bg-red-50 p-2.5 text-xs text-red-700">{error}</p>}
      {feedback && <p role="status" className="mt-3 rounded-lg border border-[#d6e9db] bg-[#f0f7f2] p-2.5 text-xs text-[#075b43]">{feedback}</p>}
      <div className="mt-3 space-y-2">
        {requests.map((item) => <article key={item.id} className="flex flex-col gap-3 rounded-xl border border-slate-100 bg-[#fafcfb] p-3 sm:flex-row sm:items-center sm:justify-between"><div className="min-w-0"><p className="break-all text-sm font-semibold text-slate-900">{item.email}</p><p className="mt-1 text-[11px] text-slate-500">Proposé par {item.requestedByName} · {item.requestedByEmail}</p><p className="mt-1 text-[10px] text-slate-400">{dateLabel(item.createdAt)}</p></div><div className="flex shrink-0 gap-2"><button type="button" onClick={() => decide(item.id, 'reject')} disabled={busyId === item.id} className="inline-flex h-9 flex-1 items-center justify-center gap-1.5 rounded-lg border border-slate-200 px-3 text-xs font-semibold text-slate-600 hover:bg-slate-50 disabled:opacity-50"><X size={14}/> Refuser</button><button type="button" onClick={() => decide(item.id, 'approve')} disabled={busyId === item.id} className="inline-flex h-9 flex-1 items-center justify-center gap-1.5 rounded-lg bg-[#0b5c46] px-3 text-xs font-semibold text-white hover:bg-[#064b38] disabled:opacity-50">{busyId === item.id ? <Loader2 size={14} className="animate-spin"/> : <Check size={14}/>} Approuver</button></div></article>)}
        {!loading && !requests.length && <p className="rounded-xl border border-dashed border-slate-200 py-5 text-center text-xs text-slate-500">Aucune demande en attente.</p>}
        {loading && !requests.length && <p className="py-5 text-center text-xs text-slate-500"><Loader2 size={15} className="mr-1 inline animate-spin"/>Chargement des demandes…</p>}
      </div>
    </section>
  );
}
