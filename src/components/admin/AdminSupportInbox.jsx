'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { ArrowLeft, Check, CheckCheck, CheckCircle2, ChevronDown, LifeBuoy, Loader2, MailPlus, MessageSquarePlus, RefreshCw, Search, Send, UserRound, X, XCircle } from 'lucide-react';
import { SupportThread } from '@/components/support/SupportThread';
import { SUPPORT_AGENTS, getSupportAgent } from '@/lib/support/agents.mjs';

const dateLabel = (value) => {
  if (!value) return '';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '' : date.toLocaleString('fr-FR', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });
};

export function AdminSupportInbox({ api, user = null, embedded = false, onExit = null }) {
  const [requestedId, setRequestedId] = useState('');
  const [items, setItems] = useState([]);
  const [selectedId, setSelectedId] = useState('');
  const [selected, setSelected] = useState(null);
  const [filter, setFilter] = useState('open');
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [hasMore, setHasMore] = useState(false);
  const [nextCursor, setNextCursor] = useState(null);
  const [error, setError] = useState('');
  const [composeOpen, setComposeOpen] = useState(false);
  const [recipientEmail, setRecipientEmail] = useState('');
  const [recipient, setRecipient] = useState(null);
  const [recipientResults, setRecipientResults] = useState([]);
  const [recipientLoading, setRecipientLoading] = useState(false);
  const [assignedAgentId, setAssignedAgentId] = useState(SUPPORT_AGENTS[0].id);
  const [assignmentLoading, setAssignmentLoading] = useState(false);
  const [statusLoading, setStatusLoading] = useState(false);
  const [paymentClaimReply, setPaymentClaimReply] = useState('');
  const [agentPickerOpen, setAgentPickerOpen] = useState(false);
  const [inviteOpen, setInviteOpen] = useState(false);
  const [inviteEmail, setInviteEmail] = useState('');
  const [inviteLoading, setInviteLoading] = useState(false);
  const [inviteFeedback, setInviteFeedback] = useState('');

  useEffect(() => {
    const readLocation = () => setRequestedId(new URLSearchParams(window.location.search).get('conversation') || '');
    readLocation();
    window.addEventListener('popstate', readLocation);
    return () => window.removeEventListener('popstate', readLocation);
  }, []);

  const load = useCallback(async (quiet = false, cursor = null, append = false) => {
    if (append) setLoadingMore(true);
    else if (!quiet) setLoading(true);
    try {
      const cursorQuery = cursor
        ? '&afterId=' + encodeURIComponent(cursor.id) + '&afterUpdatedAt=' + encodeURIComponent(cursor.updatedAt)
        : '';
      const result = await api('support/conversations?limit=50' + cursorQuery);
      const next = result.conversations || [];
      setItems((current) => {
        const freshIds = new Set(next.map((item) => item.id));
        const preserved = current.filter((item) => !freshIds.has(item.id));
        const merged = new Map(next.map((item) => [item.id, item]));
        preserved.forEach((item) => { if (!merged.has(item.id)) merged.set(item.id, item); });
        return [...merged.values()].sort((a, b) => Date.parse(b.updatedAt || 0) - Date.parse(a.updatedAt || 0));
      });
      setSelected((current) => {
        const match = next.find((item) => item.id === (requestedId || current?.id || selectedId));
        return match || current;
      });
      if (requestedId) {
        setSelectedId(requestedId);
        setComposeOpen(false);
      }
      setHasMore(result.hasMore === true);
      setNextCursor(result.nextCursor || null);
      setError('');
    } catch (loadError) {
      setError(loadError.message || 'Impossible de charger les demandes de support.');
    } finally {
      if (append) setLoadingMore(false);
      else if (!quiet) setLoading(false);
    }
  }, [api, requestedId, selectedId]);

  const loadMore = () => {
    if (!nextCursor || loadingMore) return;
    void load(false, nextCursor, true);
  };

  useEffect(() => {
    const sendPresence = () => {
      if (document.visibilityState !== 'visible') return;
      void api('support/presence', 'POST', {}).catch(() => {});
    };
    sendPresence();
    const presenceTimer = window.setInterval(sendPresence, 25000);
    const onVisible = () => sendPresence();
    document.addEventListener('visibilitychange', onVisible);
    void load();
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') void load(true);
    }, 20000);
    return () => {
      window.clearInterval(timer);
      window.clearInterval(presenceTimer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [api, load]);

  useEffect(() => {
    if (!requestedId) return;
    setSelectedId(requestedId);
    setComposeOpen(false);
    const match = items.find((item) => item.id === requestedId);
    if (match) setSelected(match);
  }, [requestedId, items]);

  const unread = items.filter((item) => item.unreadForAdmin === true).length;
  const awaitingReply = items.filter((item) => item.status !== 'closed' && (item.unreadForAdmin === true || item.lastMessageSender === 'user')).length;
  const replied = items.filter((item) => item.status !== 'closed' && item.lastMessageSender === 'admin' && item.unreadForAdmin !== true).length;
  const visible = useMemo(() => items.filter((item) => {
    const statusMatches = filter === 'all'
      || (filter === 'open' && item.status !== 'closed')
      || (filter === 'waiting' && item.status !== 'closed' && (item.unreadForAdmin === true || item.lastMessageSender === 'user'))
      || (filter === 'replied' && item.status !== 'closed' && item.lastMessageSender === 'admin' && item.unreadForAdmin !== true)
      || (filter === 'claims' && item.category === 'payment_claim');
    const query = search.trim().toLowerCase();
    const textMatches = !query || [item.userName, item.userEmail, item.lastMessagePreview].some((value) => String(value || '').toLowerCase().includes(query));
    return statusMatches && textMatches;
  }), [items, filter, search]);

  const updateAddress = (conversationId = '') => {
    if (typeof window === 'undefined') return;
    const url = new URL(window.location.href);
    if (conversationId) url.searchParams.set('conversation', conversationId);
    else url.searchParams.delete('conversation');
    window.history.replaceState({}, '', url.toString());
    setRequestedId(conversationId);
  };

  const choose = (item) => {
    setAgentPickerOpen(false);
    setSelectedId(item.id);
    setSelected(item);
    setComposeOpen(false);
    setRecipient(null);
    setRecipientResults([]);
    updateAddress(item.id);
  };

  const backToList = () => {
    setAgentPickerOpen(false);
    setSelectedId('');
    setSelected(null);
    setComposeOpen(false);
    setRecipient(null);
    updateAddress('');
  };

  const startCompose = () => {
    setAgentPickerOpen(false);
    setSelectedId('');
    setSelected(null);
    setRecipient(null);
    setRecipientResults([]);
    setRecipientEmail('');
    setAssignedAgentId(SUPPORT_AGENTS[0].id);
    setError('');
    setComposeOpen(true);
    updateAddress('');
  };

  const findRecipient = async (event) => {
    event.preventDefault();
    const query = recipientEmail.trim();
    if (query.length < 2) return;
    setRecipientLoading(true);
    setRecipient(null);
    setRecipientResults([]);
    setError('');
    try {
      const result = await api('support/users?q=' + encodeURIComponent(query));
      const matches = result.users || (result.user ? [result.user] : []);
      setRecipientResults(matches);
      if (matches.length === 1) setRecipient(matches[0]);
      if (!matches.length) setError('Aucun utilisateur Pata ne correspond à cette recherche.');
    } catch (lookupError) {
      setError(lookupError.message || 'Impossible de retrouver cet utilisateur.');
    } finally {
      setRecipientLoading(false);
    }
  };

  const assignSupportAgent = async (agentId) => {
    const agent = SUPPORT_AGENTS.find((item) => item.id === agentId);
    if (!agent || !selectedId || assignmentLoading) return;
    setAssignmentLoading(true);
    setError('');
    try {
      const result = await api('support/assign', 'POST', { conversationId: selectedId, supportAgentId: agent.id });
      if (result.conversation) onConversationUpdated(result.conversation);
      setAgentPickerOpen(false);
    } catch (assignmentError) {
      setError(assignmentError.message || 'Impossible de changer le conseiller attribué.');
    } finally {
      setAssignmentLoading(false);
    }
  };

  const toggleConversationStatus = async () => {
    if (!selectedId || !selected || statusLoading) return;
    const nextStatus = selected.status === 'closed' ? 'open' : 'closed';
    setStatusLoading(true);
    setError('');
    try {
      await api(nextStatus === 'closed' ? 'support/close' : 'support/reopen', 'POST', { conversationId: selectedId });
      onConversationUpdated({ ...selected, status: nextStatus });
    } catch (statusError) {
      setError(statusError.message || 'Impossible de modifier le statut de cette conversation.');
    } finally {
      setStatusLoading(false);
    }
  };

  const decidePaymentClaim = async (decision) => {
    if (!selectedId || !selected || selected.category !== 'payment_claim' || statusLoading) return;
    const message = paymentClaimReply.trim() || (decision === 'accepted'
      ? 'Après vérification, ta réclamation de paiement a été acceptée par le support Pata. Consulte ton portefeuille et cette conversation pour suivre la suite.'
      : 'Après vérification des informations disponibles, ta réclamation de paiement n’a pas pu être acceptée. Réponds à cette conversation pour toute précision supplémentaire.');
    setStatusLoading(true);
    setError('');
    try {
      await api('support/payment-claim/decision', 'POST', { conversationId: selectedId, decision, message });
      onConversationUpdated({
        ...selected,
        status: 'closed',
        paymentClaim: {
          ...selected.paymentClaim,
          status: decision,
          decisionMessage: message,
          decidedAt: new Date().toISOString(),
        },
        lastMessagePreview: message.slice(0, 160),
        lastMessageSender: 'admin',
        unreadForUser: true,
      });
      setPaymentClaimReply('');
    } catch (decisionError) {
      setError(decisionError.message || 'Impossible de traiter cette réclamation.');
    } finally {
      setStatusLoading(false);
    }
  };

  const requestStaffAccess = async (event) => {
    event.preventDefault();
    const email = inviteEmail.trim().toLowerCase();
    if (!email) return;
    setInviteLoading(true);
    setInviteFeedback('');
    try {
      const result = await api('support/team/request', 'POST', { email });
      setInviteFeedback(result.message || 'Demande envoyée à l’administrateur principal.');
      setInviteEmail('');
    } catch (requestError) {
      setInviteFeedback(requestError.message || 'La demande n’a pas pu être envoyée.');
    } finally {
      setInviteLoading(false);
    }
  };

  const onCreated = (conversation) => {
    if (!conversation?.id) return;
    setItems((current) => [conversation, ...current.filter((item) => item.id !== conversation.id)]);
    setSelectedId(conversation.id);
    setSelected(conversation);
    setComposeOpen(false);
    setRecipient(null);
    updateAddress(conversation.id);
    void load(true);
  };

  const onConversationUpdated = (updatedConversation) => {
    if (!updatedConversation?.id) return;
    setItems((current) => current.map((item) => item.id === updatedConversation.id
      ? { ...item, ...updatedConversation }
      : item));
    setSelected((current) => current?.id === updatedConversation.id
      ? { ...current, ...updatedConversation }
      : current);
  };

  return (
    <section className={embedded ? 'pata-admin-support-inbox flex h-full min-h-0 flex-col gap-3' : 'space-y-4'}>
      {!selectedId && !composeOpen && (
        <header className="flex shrink-0 flex-wrap items-center justify-between gap-3 rounded-2xl border border-[#dce9df] bg-white px-3 py-3 shadow-sm sm:px-4">
          <div className="flex min-w-0 items-center gap-3">
            <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[#eaf4ed] text-[#075b43]"><MessageSquarePlus size={20}/></span>
            <div className="min-w-0"><h1 className="truncate text-base font-bold text-slate-900 sm:text-lg">Support</h1><p className="text-[11px] text-slate-500">Gestion des demandes et des échanges</p></div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <span className="rounded-full bg-slate-100 px-2.5 py-1.5 text-[10px] font-semibold text-slate-700" aria-label="Nombre de conversations non lues">{unread} conversation(s) non lue(s)</span>
            <button type="button" onClick={() => { setInviteOpen((value) => !value); setInviteFeedback(''); }} className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-slate-200 px-3 text-xs font-semibold text-slate-700 hover:bg-slate-50"><MailPlus size={14}/> Ajouter un membre</button>
            <button type="button" onClick={startCompose} className="inline-flex h-9 items-center gap-2 rounded-xl bg-[#0b5c46] px-3 text-xs font-semibold text-white hover:bg-[#064b38]"><MessageSquarePlus size={15}/> Nouvelle discussion</button>
            {onExit && <button type="button" onClick={onExit} className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 text-xs font-semibold text-slate-600 hover:bg-slate-50" aria-label="Fermer le support et revenir à l’application"><X size={14}/> Fermer le support</button>}
          </div>
        </header>
      )}

      {inviteOpen && (
        <div className="shrink-0 rounded-xl border border-slate-200 bg-white px-3 py-2.5">

          <form onSubmit={requestStaffAccess} className="w-full border-t border-slate-100 pt-3">
            <label className="block text-[11px] font-semibold text-slate-700" htmlFor="support-agent-email">Adresse e-mail du membre proposé</label>
            <div className="mt-1.5 flex flex-col gap-2 sm:flex-row">
              <input id="support-agent-email" type="email" required maxLength={180} value={inviteEmail} onChange={(event) => setInviteEmail(event.target.value)} placeholder="collegue@exemple.com" className="h-10 min-w-0 flex-1 rounded-xl border border-slate-200 bg-slate-50 px-3 text-sm outline-none focus:border-[#0b5c46] focus:bg-white"/>
              <button type="submit" disabled={inviteLoading || !inviteEmail.trim()} className="inline-flex h-10 items-center justify-center gap-2 rounded-xl bg-[#0b5c46] px-4 text-xs font-semibold text-white disabled:opacity-50">{inviteLoading ? <Loader2 size={15} className="animate-spin"/> : <Send size={15}/>} Envoyer la demande</button>
            </div>
            <p className="mt-2 text-[10px] text-slate-500">L’accès n’est pas immédiat : l’administrateur principal doit valider la demande dans l’espace administrateur.</p>
            {inviteFeedback && <p role="status" className="mt-2 rounded-lg bg-[#eff7f1] p-2 text-xs text-[#075b43]">{inviteFeedback}</p>}
          </form>
        </div>
      )}

      {error && <p role="alert" className="rounded-xl border border-red-200 bg-red-50 p-3 text-xs text-red-700">{error}</p>}

      {selectedId ? (
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-white">
          {selected?.category === 'payment_claim' && (
            <section className="shrink-0 border-b border-emerald-100 bg-[#f6faf7] p-3 sm:p-4">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="rounded-full bg-emerald-100 px-2.5 py-1 text-[10px] font-bold text-emerald-900">Réclamation de paiement</span>
                    <span className={'rounded-full px-2.5 py-1 text-[10px] font-semibold ' + (selected.paymentClaim?.status === 'accepted' ? 'bg-emerald-100 text-emerald-800' : selected.paymentClaim?.status === 'rejected' ? 'bg-rose-100 text-rose-800' : 'bg-amber-100 text-amber-800')}>{selected.paymentClaim?.status === 'accepted' ? 'Acceptée' : selected.paymentClaim?.status === 'rejected' ? 'Refusée' : 'À traiter'}</span>
                  </div>
                  <p className="mt-2 break-all text-xs font-semibold text-slate-800">{selected.paymentClaim?.provider || 'Prestataire'} · {selected.paymentClaim?.amount?.toLocaleString('fr-FR') || '—'} {selected.paymentClaim?.currency || 'XAF'}</p>
                  <p className="mt-1 break-all text-[10px] text-slate-500">Référence : {selected.paymentClaim?.reference || '—'} · Statut reçu : {selected.paymentClaim?.providerStatus || selected.paymentClaim?.canonicalStatus || '—'}</p>
                </div>
                {selected.paymentClaim?.status === 'pending' && (
                  <div className="w-full min-w-0 space-y-2 sm:max-w-md">
                    <textarea value={paymentClaimReply} onChange={(event) => setPaymentClaimReply(event.target.value)} rows={2} maxLength={1000} placeholder="Message ou explication à envoyer au client (facultatif)…" className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs outline-none focus:border-[#0b5c46]"/>
                    <div className="flex gap-2">
                      <button type="button" onClick={() => void decidePaymentClaim('accepted')} disabled={statusLoading} className="inline-flex h-10 flex-1 items-center justify-center gap-1.5 rounded-xl bg-[#0b684c] px-3 text-[11px] font-semibold text-white disabled:opacity-50">{statusLoading ? <Loader2 size={14} className="animate-spin"/> : <CheckCircle2 size={14}/>} Accepter</button>
                      <button type="button" onClick={() => void decidePaymentClaim('rejected')} disabled={statusLoading} className="inline-flex h-10 flex-1 items-center justify-center gap-1.5 rounded-xl border border-rose-200 bg-white px-3 text-[11px] font-semibold text-rose-700 disabled:opacity-50"><XCircle size={14}/> Refuser</button>
                    </div>
                  </div>
                )}
              </div>
            </section>
          )}
          <div className="min-h-0 flex-1 overflow-hidden">
          <SupportThread
            key={selectedId}
            user={user}
            conversationId={selectedId}
            conversation={selected}
            adminMode
            adminFullscreen
            apiOverride={api}
            onBack={backToList}
            onConversationUpdated={onConversationUpdated}
            adminHeaderAddon={(
              <>
                <label className="flex min-w-0 items-center gap-2 rounded-xl border border-slate-200 bg-white px-2 py-1.5">
                  <img src={selected?.supportAgentAvatar || getSupportAgent(selectedId).avatar} alt="" className="h-8 w-8 shrink-0 rounded-full object-cover"/>
                  <span className="min-w-0"><span className="block text-[9px] font-semibold text-slate-500">Conseiller attribué</span><select aria-label="Conseiller attribué" value={selected?.supportAgentId || getSupportAgent(selectedId).id} onChange={(event) => void assignSupportAgent(event.target.value)} disabled={assignmentLoading} className="max-w-[170px] bg-transparent text-[11px] font-semibold text-slate-800 outline-none disabled:opacity-60">{SUPPORT_AGENTS.map((agent) => <option key={agent.id} value={agent.id}>{agent.name}</option>)}</select></span>
                </label>
                <button type="button" onClick={() => void toggleConversationStatus()} disabled={statusLoading} className={'inline-flex h-10 shrink-0 items-center justify-center gap-1.5 rounded-xl px-3 text-[11px] font-semibold transition disabled:opacity-50 ' + (selected?.status === 'closed' ? 'bg-emerald-50 text-emerald-800 hover:bg-emerald-100' : 'bg-rose-50 text-rose-700 hover:bg-rose-100')}>{statusLoading ? <Loader2 size={14} className="animate-spin"/> : selected?.status === 'closed' ? <RefreshCw size={14}/> : <X size={14}/>} {selected?.status === 'closed' ? 'Réouvrir' : 'Clôturer'}</button>
              </>
            )}
          />
          </div>
        </div>
      ) : composeOpen ? (
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-white">
          {recipient ? (
            <SupportThread
              key={'new-to-' + recipient.id}
              user={user}
              targetUser={recipient}
              supportAgentId={assignedAgentId}
              adminMode
              adminFullscreen
              apiOverride={api}
              autoFocusReply
              onBack={backToList}
              onConversationCreated={onCreated}
              onConversationUpdated={onConversationUpdated}
              adminHeaderAddon={(
                <label className="flex min-w-0 items-center gap-2 rounded-xl border border-slate-200 bg-white px-2 py-1.5">
                  <img src={SUPPORT_AGENTS.find((agent) => agent.id === assignedAgentId)?.avatar || SUPPORT_AGENTS[0].avatar} alt="" className="h-8 w-8 shrink-0 rounded-full object-cover"/>
                  <span className="min-w-0"><span className="block text-[9px] font-semibold text-slate-500">Conseiller attribué</span><select aria-label="Conseiller attribué" value={assignedAgentId} onChange={(event) => setAssignedAgentId(event.target.value)} className="max-w-[170px] bg-transparent text-[11px] font-semibold text-slate-800 outline-none">{SUPPORT_AGENTS.map((agent) => <option key={agent.id} value={agent.id}>{agent.name}</option>)}</select></span>
                </label>
              )}
            />
          ) : (
            <section className="flex min-h-0 flex-1 flex-col overflow-hidden">
              <header className="flex shrink-0 items-center gap-3 border-b border-slate-100 px-3 py-3 sm:px-4">
                <button type="button" onClick={backToList} aria-label="Retour aux conversations" className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full border border-slate-200 text-slate-600 hover:bg-slate-50"><ArrowLeft size={19}/></button>
                <div className="min-w-0 flex-1"><h2 className="text-sm font-bold text-slate-900">Nouvelle discussion</h2><p className="text-[11px] text-slate-500">Choisir un utilisateur Pata</p></div>
              </header>
              <div className="min-h-0 flex-1 overflow-y-auto p-4 sm:p-6">
                <form onSubmit={findRecipient} className="mx-auto max-w-xl rounded-2xl border border-slate-200 bg-[#f8faf8] p-4">
                  <label htmlFor="support-recipient-email" className="block text-xs font-semibold text-slate-800">Nom ou adresse e-mail du client</label>
                  <div className="mt-2 flex flex-col gap-2 sm:flex-row"><input id="support-recipient-email" type="search" required minLength={2} value={recipientEmail} onChange={(event) => { setRecipientEmail(event.target.value); setRecipient(null); setRecipientResults([]); }} placeholder="Rechercher un nom ou un e-mail…" className="h-11 min-w-0 flex-1 rounded-xl border border-slate-200 bg-white px-3 text-sm outline-none focus:border-[#0b5c46]"/><button type="submit" disabled={recipientLoading || recipientEmail.trim().length < 2} className="inline-flex h-11 items-center justify-center gap-2 rounded-xl bg-[#0b5c46] px-4 text-xs font-semibold text-white disabled:opacity-50">{recipientLoading ? <Loader2 size={15} className="animate-spin"/> : <Search size={15}/>} Rechercher</button></div>
                  <p className="mt-2 text-[10px] text-slate-500">Tu peux rechercher avec le nom, le prénom ou l’adresse e-mail. Seuls les comptes correspondants sont affichés.</p>
                </form>
                {recipientResults.length > 0 && <div className="mx-auto mt-3 max-w-xl space-y-2" aria-label="Résultats de recherche">{recipientResults.map((person) => <button key={person.id} type="button" onClick={() => setRecipient(person)} className="flex w-full items-center gap-3 rounded-xl border border-slate-200 bg-white p-3 text-left transition hover:border-[#b9d9c5] hover:bg-[#f5faf6]">{person.photoURL ? <img src={person.photoURL} alt="" className="h-11 w-11 shrink-0 rounded-full object-cover"/> : <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-[#edf4ef] text-sm font-bold text-[#0b5c46]">{String(person.displayName || 'U').trim().slice(0,1).toUpperCase()}</span>}<span className="min-w-0 flex-1"><strong className="block truncate text-sm text-slate-900">{person.displayName}</strong><span className="block truncate text-xs text-slate-500">{person.email || 'Adresse e-mail non renseignée'}</span></span><Check size={18} className="text-[#0b684c]"/></button>)}</div>}
              </div>
            </section>
          )}
        </div>
      ) : (
        <div className="grid min-h-0 flex-1 gap-3 overflow-hidden lg:grid-cols-[minmax(280px,380px)_minmax(0,1fr)]">
        <aside className="flex h-full min-h-0 flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
          <div className="border-b border-slate-100 p-3">
            <div className="relative"><Search size={15} className="absolute left-3 top-2.5 text-slate-400"/><input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Rechercher un client…" aria-label="Rechercher une conversation" className="h-9 w-full rounded-lg border border-slate-200 pl-9 pr-3 text-xs outline-none focus:border-[#0b5c46]"/></div>
            <div className="mt-2 grid grid-cols-5 gap-1 rounded-xl bg-slate-100 p-1">{[['open','Ouvertes'],['waiting','À traiter'],['replied','Répondues'],['claims','Réclamations'],['all','Toutes']].map(([id, label]) => <button key={id} type="button" onClick={() => setFilter(id)} aria-pressed={filter === id} className={'rounded-lg px-1.5 py-2 text-[10px] font-semibold ' + (filter === id ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-500 hover:text-slate-800')}>{label}</button>)}</div>
            <div className="mt-2 flex items-center justify-between text-[10px] text-slate-500"><span>{visible.length} conversation(s)</span><span>{awaitingReply} à traiter · {replied} répondues</span></div>
          </div>
          <div className="min-h-0 flex-1 space-y-1 overflow-y-auto p-2">
            {loading && !items.length && <p className="py-8 text-center text-xs text-slate-500"><Loader2 size={15} className="mr-1 inline animate-spin"/>Chargement…</p>}
            {visible.map((item) => (
              <button key={item.id} type="button" onClick={() => choose(item)} aria-current={selectedId === item.id ? 'true' : undefined} className={'w-full rounded-xl border p-3 text-left transition ' + (selectedId === item.id ? 'border-[#b9d9c5] bg-[#eff7f1]' : 'border-transparent hover:bg-slate-50')}>
                <span className="flex items-start justify-between gap-2"><span className="flex min-w-0 items-center gap-2">{item.userPhotoURL ? <img src={item.userPhotoURL} alt={item.userName || 'Photo du client'} loading="lazy" referrerPolicy="no-referrer" className="h-9 w-9 shrink-0 rounded-full object-cover"/> : <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[#edf4ef] text-xs font-bold text-[#0b5c46]">{String(item.userName || 'U').trim().slice(0,1).toUpperCase()}</span>}<span className="min-w-0"><span className="block truncate text-xs font-bold text-slate-900">{item.userName || 'Utilisateur Pata'}</span><span className="mt-0.5 block truncate text-[10px] text-slate-500">{item.userEmail || item.userId}</span></span></span>{item.unreadForAdmin && <span className="mt-1 h-2.5 w-2.5 shrink-0 rounded-full bg-[#0b8f61]" aria-label="Nouveau message"/>}</span>
                {item.category === 'payment_claim' && <span className="mt-2 inline-flex rounded-full bg-emerald-50 px-2 py-1 text-[9px] font-bold text-emerald-800">Réclamation paiement · {item.paymentClaim?.status === 'accepted' ? 'Acceptée' : item.paymentClaim?.status === 'rejected' ? 'Refusée' : 'À traiter'}</span>}
                <p className="mt-1 line-clamp-2 text-[11px] leading-4 text-slate-600">{item.lastMessageSender === 'admin' ? 'Vous : ' : ''}{item.lastMessagePreview || 'Nouvelle demande'}</p>
                <div className="mt-2 flex items-center justify-between gap-2"><span className="text-[9px] text-slate-400">{dateLabel(item.lastMessageAt || item.updatedAt)}</span><span className={'rounded-full px-2 py-0.5 text-[9px] font-semibold ' + (item.status === 'closed' ? 'bg-slate-100 text-slate-500' : item.unreadForAdmin ? 'bg-amber-50 text-amber-800' : item.lastMessageSender === 'admin' ? 'bg-[#eef7f0] text-[#0b684c]' : 'bg-blue-50 text-blue-700')}>{item.status === 'closed' ? 'Clôturée' : item.unreadForAdmin ? 'Nouveau' : item.lastMessageSender === 'admin' ? 'Répondu' : 'En attente'}</span></div>
              </button>
            ))}
            {!loading && !visible.length && <div className="px-3 py-10 text-center"><LifeBuoy size={24} className="mx-auto text-slate-300"/><p className="mt-2 text-xs font-semibold text-slate-600">Aucune conversation</p><p className="mt-1 text-[10px] text-slate-400">Les nouveaux messages apparaîtront ici.</p></div>}
            {hasMore && <button type="button" onClick={loadMore} disabled={loadingMore} className="flex h-10 w-full items-center justify-center gap-2 rounded-xl border border-dashed border-slate-300 px-3 text-[11px] font-semibold text-slate-600 transition hover:border-[#9dc9ae] hover:bg-[#f5faf6] disabled:opacity-50">{loadingMore ? <Loader2 size={14} className="animate-spin"/> : <RefreshCw size={14}/>} Charger les conversations précédentes</button>}
          </div>
          <div className="border-t border-slate-100 px-3 py-2.5"><button type="button" onClick={() => load()} disabled={loading} className="inline-flex h-9 w-full items-center justify-center gap-2 rounded-lg border border-slate-200 text-xs font-semibold text-slate-600 disabled:opacity-50"><RefreshCw size={14} className={loading ? 'animate-spin' : ''}/> Actualiser</button></div>
        </aside>
          <div className="hidden min-h-0 flex-1 flex-col items-center justify-center rounded-2xl border border-dashed border-slate-300 bg-white p-8 text-center lg:flex">
            <LifeBuoy size={34} className="mx-auto text-slate-300"/>
            <p className="mt-4 text-sm font-semibold text-slate-700">Choisis une conversation</p>
            <p className="mt-1 text-xs text-slate-500">Les messages et les pièces jointes s’afficheront ici.</p>
          </div>
        </div>
      )}
    </section>
  );
}
