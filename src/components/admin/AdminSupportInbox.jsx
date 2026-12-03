'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { ArrowLeft, Check, CheckCheck, ChevronDown, LifeBuoy, Loader2, MailPlus, MessageSquarePlus, RefreshCw, Search, Send, UserRound } from 'lucide-react';
import { SupportThread } from '@/components/support/SupportThread';
import { SUPPORT_AGENTS, getSupportAgent } from '@/lib/support/agents.mjs';

const dateLabel = (value) => {
  if (!value) return '';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '' : date.toLocaleString('fr-FR', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });
};

export function AdminSupportInbox({ api, user = null, embedded = false }) {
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
      } else if (!selectedId && next[0]) {
        setSelectedId(next[0].id);
        setSelected(next[0]);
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
      || (filter === 'replied' && item.status !== 'closed' && item.lastMessageSender === 'admin' && item.unreadForAdmin !== true);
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

  const closeConversation = async () => {
    if (!selectedId || selected?.status === 'closed') return;
    try {
      await api('support/close', 'POST', { conversationId: selectedId });
      setSelected((current) => current ? { ...current, status: 'closed' } : current);
      setItems((current) => current.map((item) => item.id === selectedId ? { ...item, status: 'closed' } : item));
    } catch (closeError) {
      setError(closeError.message || 'Impossible de clôturer cette conversation.');
    }
  };

  const reopenConversation = async () => {
    if (!selectedId || selected?.status !== 'closed') return;
    try {
      await api('support/reopen', 'POST', { conversationId: selectedId });
      setSelected((current) => current ? { ...current, status: 'open' } : current);
      setItems((current) => current.map((item) => item.id === selectedId ? { ...item, status: 'open' } : item));
    } catch (reopenError) {
      setError(reopenError.message || 'Impossible de rouvrir cette conversation.');
    }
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
      <header className="flex shrink-0 flex-wrap items-center justify-between gap-3 rounded-2xl border border-[#dce9df] bg-white px-3 py-3 shadow-sm sm:px-4">
        <div className="flex min-w-0 items-center gap-3">
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[#eaf4ed] text-[#075b43]"><MessageSquarePlus size={20}/></span>
          <div className="min-w-0"><h1 className="truncate text-base font-bold text-slate-900 sm:text-lg">Conversations clients</h1><p className="text-[11px] text-slate-500">Historique et messages des utilisateurs</p></div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <span className="rounded-full bg-slate-100 px-2.5 py-1.5 text-[10px] font-semibold text-slate-700">{unread} non lu(s)</span>
          <button type="button" onClick={() => { setInviteOpen((value) => !value); setInviteFeedback(''); }} className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-slate-200 px-3 text-xs font-semibold text-slate-700 hover:bg-slate-50"><MailPlus size={14}/> Ajouter un membre</button>
          <button type="button" onClick={startCompose} className="inline-flex h-9 items-center gap-2 rounded-xl bg-[#0b5c46] px-3 text-xs font-semibold text-white hover:bg-[#064b38]"><MessageSquarePlus size={15}/> Nouvelle discussion</button>
        </div>
      </header>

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

      <div className="grid min-h-0 flex-1 gap-3 overflow-hidden lg:grid-cols-[minmax(260px,350px)_minmax(0,1fr)]">
        <aside className={(selectedId || composeOpen ? 'hidden lg:flex' : 'flex') + ' h-full min-h-0 flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm'}>
          <div className="border-b border-slate-100 p-3">
            <div className="relative"><Search size={15} className="absolute left-3 top-2.5 text-slate-400"/><input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Rechercher un client…" aria-label="Rechercher une conversation" className="h-9 w-full rounded-lg border border-slate-200 pl-9 pr-3 text-xs outline-none focus:border-[#0b5c46]"/></div>
            <div className="mt-2 grid grid-cols-4 gap-1 rounded-xl bg-slate-100 p-1">{[['open','Ouvertes'],['waiting','À traiter'],['replied','Répondues'],['all','Toutes']].map(([id, label]) => <button key={id} type="button" onClick={() => setFilter(id)} aria-pressed={filter === id} className={'rounded-lg px-1.5 py-2 text-[10px] font-semibold ' + (filter === id ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-500 hover:text-slate-800')}>{label}</button>)}</div>
            <div className="mt-2 flex items-center justify-between text-[10px] text-slate-500"><span>{visible.length} conversation(s)</span><span>{awaitingReply} à traiter · {replied} répondues</span></div>
          </div>
          <div className="min-h-0 flex-1 space-y-1 overflow-y-auto p-2">
            {loading && !items.length && <p className="py-8 text-center text-xs text-slate-500"><Loader2 size={15} className="mr-1 inline animate-spin"/>Chargement…</p>}
            {visible.map((item) => (
              <button key={item.id} type="button" onClick={() => choose(item)} aria-current={selectedId === item.id ? 'true' : undefined} className={'w-full rounded-xl border p-3 text-left transition ' + (selectedId === item.id ? 'border-[#b9d9c5] bg-[#eff7f1]' : 'border-transparent hover:bg-slate-50')}>
                <span className="flex items-start justify-between gap-2"><span className="flex min-w-0 items-center gap-2">{item.userPhotoURL ? <img src={item.userPhotoURL} alt={item.userName || 'Photo du client'} loading="lazy" className="h-9 w-9 shrink-0 rounded-full object-cover"/> : <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[#edf4ef] text-xs font-bold text-[#0b5c46]">{String(item.userName || 'U').trim().slice(0,1).toUpperCase()}</span>}<span className="min-w-0"><span className="block truncate text-xs font-bold text-slate-900">{item.userName || 'Utilisateur Pata'}</span><span className="mt-0.5 block truncate text-[10px] text-slate-500">{item.userEmail || item.userId}</span></span></span>{item.unreadForAdmin && <span className="mt-1 h-2.5 w-2.5 shrink-0 rounded-full bg-[#0b8f61]" aria-label="Nouveau message"/>}</span>
                <p className="mt-2 line-clamp-2 text-[11px] leading-4 text-slate-600">{item.lastMessageSender === 'admin' ? 'Vous : ' : ''}{item.lastMessagePreview || 'Nouvelle demande'}</p>
                <div className="mt-2 flex items-center justify-between gap-2"><span className="text-[9px] text-slate-400">{dateLabel(item.lastMessageAt || item.updatedAt)}</span><span className={'rounded-full px-2 py-0.5 text-[9px] font-semibold ' + (item.status === 'closed' ? 'bg-slate-100 text-slate-500' : item.unreadForAdmin ? 'bg-amber-50 text-amber-800' : item.lastMessageSender === 'admin' ? 'bg-[#eef7f0] text-[#0b684c]' : 'bg-blue-50 text-blue-700')}>{item.status === 'closed' ? 'Clôturée' : item.unreadForAdmin ? 'Nouveau' : item.lastMessageSender === 'admin' ? 'Répondu' : 'En attente'}</span></div>
              </button>
            ))}
            {!loading && !visible.length && <div className="px-3 py-10 text-center"><LifeBuoy size={24} className="mx-auto text-slate-300"/><p className="mt-2 text-xs font-semibold text-slate-600">Aucune conversation</p><p className="mt-1 text-[10px] text-slate-400">Les nouveaux messages apparaîtront ici.</p></div>}
            {hasMore && <button type="button" onClick={loadMore} disabled={loadingMore} className="flex h-10 w-full items-center justify-center gap-2 rounded-xl border border-dashed border-slate-300 px-3 text-[11px] font-semibold text-slate-600 transition hover:border-[#9dc9ae] hover:bg-[#f5faf6] disabled:opacity-50">{loadingMore ? <Loader2 size={14} className="animate-spin"/> : <RefreshCw size={14}/>} Charger les conversations précédentes</button>}
          </div>
          <div className="border-t border-slate-100 px-3 py-2.5"><button type="button" onClick={() => load()} disabled={loading} className="inline-flex h-9 w-full items-center justify-center gap-2 rounded-lg border border-slate-200 text-xs font-semibold text-slate-600 disabled:opacity-50"><RefreshCw size={14} className={loading ? 'animate-spin' : ''}/> Actualiser</button></div>
        </aside>

        <div className={(selectedId || composeOpen ? 'flex' : 'hidden lg:flex') + ' h-full min-h-0 min-w-0 flex-col'}>
          {composeOpen ? (
            <section className="flex h-full min-h-0 flex-1 flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
              <header className="flex items-center gap-3 border-b border-slate-100 px-3 py-3 sm:px-4"><button type="button" onClick={backToList} className="flex h-9 w-9 items-center justify-center rounded-lg border border-slate-200 text-slate-600 hover:bg-slate-50 lg:hidden" aria-label="Retour aux conversations"><ArrowLeft size={17}/></button><div className="flex h-9 w-9 items-center justify-center rounded-full bg-[#eaf4ed] text-[#075b43]"><UserRound size={18}/></div><div><h2 className="text-sm font-bold text-slate-900">Nouvelle conversation</h2><p className="text-[11px] text-slate-500">Écrire directement à un utilisateur Pata</p></div></header>
              <div className="min-h-0 flex-1 overflow-y-auto p-4 sm:p-6">
                <form onSubmit={findRecipient} className="mx-auto max-w-lg rounded-2xl border border-slate-200 bg-[#f8faf8] p-4">
                  <label htmlFor="support-recipient-email" className="block text-xs font-semibold text-slate-800">Nom ou adresse e-mail du client</label>
                  <div className="mt-2 flex flex-col gap-2 sm:flex-row"><input id="support-recipient-email" type="search" required minLength={2} value={recipientEmail} onChange={(event) => { setRecipientEmail(event.target.value); setRecipient(null); setRecipientResults([]); }} placeholder="Rechercher un nom ou un e-mail…" className="h-11 min-w-0 flex-1 rounded-xl border border-slate-200 bg-white px-3 text-sm outline-none focus:border-[#0b5c46]"/><button type="submit" disabled={recipientLoading || recipientEmail.trim().length < 2} className="inline-flex h-11 items-center justify-center gap-2 rounded-xl bg-[#0b5c46] px-4 text-xs font-semibold text-white disabled:opacity-50">{recipientLoading ? <Loader2 size={15} className="animate-spin"/> : <Search size={15}/>} Rechercher</button></div>
                  <p className="mt-2 text-[10px] text-slate-500">Tu peux rechercher avec le nom, le prénom ou l’adresse e-mail. Seuls les comptes correspondants sont affichés.</p>
                </form>
                {recipientResults.length > 0 && !recipient && <div className="mx-auto mt-3 max-w-lg space-y-2" aria-label="Résultats de recherche">{recipientResults.map((person) => <button key={person.id} type="button" onClick={() => setRecipient(person)} className="flex w-full items-center gap-3 rounded-xl border border-slate-200 bg-white p-3 text-left transition hover:border-[#b9d9c5] hover:bg-[#f5faf6]">{person.photoURL ? <img src={person.photoURL} alt="" className="h-11 w-11 shrink-0 rounded-full object-cover"/> : <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-[#edf4ef] text-sm font-bold text-[#0b5c46]">{String(person.displayName || 'U').trim().slice(0,1).toUpperCase()}</span>}<span className="min-w-0 flex-1"><strong className="block truncate text-sm text-slate-900">{person.displayName}</strong><span className="block truncate text-xs text-slate-500">{person.email || 'Adresse e-mail non renseignée'}</span></span><CheckCheck size={18} className="text-[#0b684c]"/></button>)}</div>}
                {recipient && <div className="mx-auto mt-4 max-w-lg rounded-2xl border border-[#c9e1d0] bg-[#f0f7f2] p-4"><div className="flex items-center gap-3">{recipient.photoURL ? <img src={recipient.photoURL} alt={recipient.displayName} className="h-11 w-11 shrink-0 rounded-full object-cover"/> : <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-white text-sm font-bold text-[#0b5c46]">{String(recipient.displayName || 'U').trim().slice(0,1).toUpperCase()}</span>}<div className="min-w-0 flex-1"><p className="truncate text-sm font-bold text-slate-900">{recipient.displayName}</p><p className="truncate text-xs text-slate-600">{recipient.email}</p></div><CheckCheck size={19} className="text-[#0b684c]"/></div><p className="mt-3 text-xs leading-5 text-slate-600">Le message sera enregistré dans sa conversation Pata et il recevra une notification.</p><button type="button" onClick={() => { setRecipient(null); }} className="mt-3 text-[11px] font-semibold text-[#0b5c46] underline">Changer d’utilisateur</button></div>}
                {recipient && <div className="mx-auto mt-4 max-w-lg rounded-2xl border border-slate-200 bg-white p-3"><p className="mb-2 text-xs font-semibold text-slate-800">Choisir le conseiller qui prendra cette discussion</p><div className="grid grid-cols-3 gap-2">{SUPPORT_AGENTS.map((agent) => <button key={agent.id} type="button" onClick={() => setAssignedAgentId(agent.id)} aria-pressed={assignedAgentId === agent.id} className={'flex min-w-0 flex-col items-center gap-1 rounded-xl border p-2 text-center ' + (assignedAgentId === agent.id ? 'border-[#0b7657] bg-[#eff7f1]' : 'border-slate-200 bg-white')}><img src={agent.avatar} alt={agent.name} className="h-10 w-10 rounded-full object-cover"/><strong className="text-[10px] text-slate-800">{agent.name}</strong><span className="text-[9px] text-slate-500">{agent.role}</span></button>)}</div></div>}
                {recipient && <div className="mx-auto mt-3 h-[68vh] min-h-[360px] max-h-[680px] max-w-lg overflow-hidden rounded-2xl"><SupportThread key={'new-to-' + recipient.id} user={user} targetUser={recipient} supportAgentId={assignedAgentId} adminMode apiOverride={api} autoFocusReply onBack={backToList} onConversationCreated={onCreated} onConversationUpdated={onConversationUpdated}/></div>}
              </div>
            </section>
          ) : selectedId ? (
            <section className="flex h-full min-h-0 flex-1 flex-col">
              <div className="mb-2 flex shrink-0 items-center justify-between gap-2 rounded-xl border border-slate-200 bg-white px-3 py-2">
                                <div className="relative min-w-0 flex-1">
                  <button type="button" onClick={() => setAgentPickerOpen((value) => !value)} aria-expanded={agentPickerOpen} aria-label="Choisir un conseiller avec sa photo" disabled={assignmentLoading} className="flex min-h-10 max-w-full items-center gap-2 rounded-xl px-1.5 py-1 text-left transition hover:bg-slate-50 disabled:opacity-60">
                    <img src={selected?.supportAgentAvatar || getSupportAgent(selectedId).avatar} alt="" className="h-9 w-9 shrink-0 rounded-full object-cover ring-2 ring-white shadow-sm"/>
                    <span className="min-w-0"><span className="block text-[9px] font-semibold text-slate-500">Conseiller attribué</span><strong className="block max-w-[145px] truncate text-xs text-slate-800">{selected?.supportAgentName || getSupportAgent(selectedId).name}</strong></span>
                    <ChevronDown size={15} className="shrink-0 text-slate-400"/>
                  </button>
                  {agentPickerOpen && (
                    <div className="absolute left-0 top-[calc(100%+8px)] z-40 w-[min(270px,calc(100vw-32px))] max-h-64 overflow-y-auto rounded-2xl border border-slate-200 bg-white p-2 shadow-2xl">
                      <p className="px-2 pb-2 pt-1 text-[10px] font-bold uppercase tracking-wide text-slate-500">Choisir un conseiller</p>
                      <div className="space-y-1">
                        {SUPPORT_AGENTS.map((agent) => {
                          const isAssigned = (selected?.supportAgentId || getSupportAgent(selectedId).id) === agent.id;
                          return (
                            <button key={agent.id} type="button" onClick={() => void assignSupportAgent(agent.id)} disabled={assignmentLoading} aria-pressed={isAssigned} className={'flex w-full items-center gap-3 rounded-xl p-2 text-left transition ' + (isAssigned ? 'bg-[#eff7f1] ring-1 ring-[#b9d9c5]' : 'hover:bg-slate-50')}>
                              <img src={agent.avatar} alt="" className="h-11 w-11 shrink-0 rounded-full object-cover"/>
                              <span className="min-w-0 flex-1"><strong className="block truncate text-xs text-slate-900">{agent.name}</strong><span className="mt-0.5 block truncate text-[10px] text-slate-500">{agent.role}</span></span>
                              {isAssigned && <Check size={16} className="shrink-0 text-[#0b684c]"/>}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </div><div className="flex min-w-0 flex-1 items-center justify-end gap-2">
                  <span className={'rounded-full px-2.5 py-1 text-[10px] font-semibold ' + (selected?.status === 'closed' ? 'bg-slate-100 text-slate-600' : 'bg-[#eef7f0] text-[#0b684c]')}>{selected?.status === 'closed' ? 'Clôturée' : 'Ouverte'}</span>
                  {selected?.status === 'closed'
                    ? <button type="button" onClick={reopenConversation} className="h-9 rounded-full border border-[#c9e1d0] px-3 text-[10px] font-semibold text-[#0b684c] transition-colors active:bg-[#eff7f1]">Réouvrir</button>
                    : <button type="button" onClick={closeConversation} className="h-9 rounded-full border border-slate-200 px-3 text-[10px] font-semibold text-slate-600 transition-colors active:bg-slate-50">Clôturer</button>}
                </div>
              </div>
              <SupportThread key={selectedId} user={user} conversationId={selectedId} conversation={selected} adminMode apiOverride={api} onBack={backToList} onConversationUpdated={onConversationUpdated}/>
            </section>
          ) : (
            <div className="grid h-full min-h-0 flex-1 place-items-center rounded-2xl border border-dashed border-slate-300 bg-white p-6 text-center"><div><LifeBuoy size={34} className="mx-auto text-slate-300"/><p className="mt-3 text-sm font-semibold text-slate-700">Choisis une conversation</p><p className="mt-1 text-xs text-slate-500">Les messages et les pièces jointes s’afficheront ici.</p><button type="button" onClick={startCompose} className="mt-4 inline-flex h-10 items-center gap-2 rounded-xl bg-[#0b5c46] px-4 text-xs font-semibold text-white"><MessageSquarePlus size={15}/> Écrire à un utilisateur</button></div></div>
          )}
        </div>
      </div>
    </section>
  );
}
