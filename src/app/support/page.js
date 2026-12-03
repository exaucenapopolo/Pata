'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { ArrowLeft, LifeBuoy, Loader2, MessageSquarePlus } from 'lucide-react';
import { useAuth } from '@/hooks/useAuth';
import { SupportThread } from '@/components/support/SupportThread';
import { AdminSupportInbox } from '@/components/admin/AdminSupportInbox';
import { getSupportAgent } from '@/lib/support/agents.mjs';

const dateLabel = (value) => {
  if (!value) return '';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '' : date.toLocaleString('fr-FR', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });
};

export default function SupportPage() {
  const { user, loading: authLoading } = useAuth();
  const router = useRouter();
  const [requestedId, setRequestedId] = useState('');
  const [autoFocusReply, setAutoFocusReply] = useState(false);
  const [conversations, setConversations] = useState([]);
  const [selectedId, setSelectedId] = useState('');
  const [creatingNew, setCreatingNew] = useState(false);
  const [supportStaff, setSupportStaff] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  useEffect(() => {
    const readLocation = () => {
      const params = new URLSearchParams(window.location.search);
      setRequestedId(params.get('conversation') || '');
      setAutoFocusReply(params.get('reply') === '1');
    };
    readLocation();
    window.addEventListener('popstate', readLocation);
    return () => window.removeEventListener('popstate', readLocation);
  }, []);

  const api = useCallback(async (path, method = 'GET', body = null) => {
    if (!user) throw new Error('Connecte-toi pour utiliser le support.');
    const token = await user.getIdToken();
    const response = await fetch('/api/' + path, {
      method,
      cache: 'no-store',
      credentials: 'same-origin',
      headers: {
        Authorization: 'Bearer ' + token,
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok || !result.success) throw new Error(result.error || 'Le service client est momentanément indisponible.');
    return result;
  }, [user]);

  const loadConversations = useCallback(async (quiet = false) => {
    if (!user) return;
    if (!quiet) setLoading(true);
    try {
      const result = await api('support/conversations?limit=30');
      if (result.adminMode === true) {
        setSupportStaff(true);
        setConversations([]);
        setError('');
        return;
      }
      setSupportStaff(false);
      const next = result.conversations || [];
      setConversations(next);
      setSelectedId((current) => requestedId || current || next[0]?.id || '');
      setError('');
    } catch (loadError) {
      setError(loadError.message || 'Impossible de retrouver tes conversations de support.');
    } finally {
      if (!quiet) setLoading(false);
    }
  }, [api, requestedId, user]);

  useEffect(() => {
    if (authLoading) return;
    if (!user) {
      setLoading(false);
      return;
    }
    void loadConversations();
  }, [authLoading, user, loadConversations]);

  useEffect(() => {
    if (!user || supportStaff) return undefined;
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') void loadConversations(true);
    }, 30000);
    return () => window.clearInterval(timer);
  }, [user, supportStaff, loadConversations]);

  useEffect(() => {
    if (!requestedId || supportStaff) return;
    setSelectedId(requestedId);
    setCreatingNew(false);
  }, [requestedId, supportStaff]);

  const selectConversation = (id) => {
    setSelectedId(id);
    setCreatingNew(!id);
    setAutoFocusReply(false);
    if (id) router.replace('/support?conversation=' + encodeURIComponent(id), { scroll: false });
    else router.replace('/support', { scroll: false });
  };

  const onCreated = (conversation) => {
    if (!conversation?.id) return;
    setSelectedId(conversation.id);
    setCreatingNew(false);
    setAutoFocusReply(false);
    setConversations((current) => [conversation, ...current.filter((item) => item.id !== conversation.id)]);
    router.replace('/support?conversation=' + encodeURIComponent(conversation.id), { scroll: false });
    void loadConversations(true);
  };

  const onConversationUpdated = useCallback((updatedConversation) => {
    if (!updatedConversation?.id) return;
    setConversations((current) => current.map((item) => item.id === updatedConversation.id
      ? { ...item, ...updatedConversation }
      : item));
  }, []);

  const selected = conversations.find((item) => item.id === selectedId) || null;
  const showThread = Boolean(selectedId) || creatingNew;
  const backToList = () => {
    setSelectedId('');
    setCreatingNew(false);
    setAutoFocusReply(false);
    router.replace('/support', { scroll: false });
  };

  if (authLoading || loading) {
    return <main className="grid h-[100dvh] place-items-center bg-[#f5f8f6] p-6"><Loader2 size={25} className="animate-spin text-[#0b5c46]"/></main>;
  }

  if (!user) {
    return (
      <main className="grid min-h-screen place-items-center bg-[#f5f8f6] px-4 py-10">
        <section className="w-full max-w-md rounded-3xl border border-slate-200 bg-white p-7 text-center shadow-sm">
          <span className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-[#eaf4ed] text-[#075b43]"><LifeBuoy size={27}/></span>
          <h1 className="mt-5 text-xl font-bold text-slate-900">Support Pata</h1>
          <p className="mt-2 text-sm leading-6 text-slate-600">Connecte-toi à ton compte pour démarrer une conversation et retrouver tes échanges avec notre équipe.</p>
          <Link href="/login?next=%2Fsupport" className="mt-5 inline-flex h-11 w-full items-center justify-center rounded-xl bg-[#0b5c46] text-sm font-semibold text-white">Se connecter</Link>
          <Link href="/" className="mt-3 inline-flex text-xs font-semibold text-slate-500 hover:text-slate-800">Retour à Pata</Link>
        </section>
      </main>
    );
  }

  if (supportStaff) {
    return (
      <main className="pata-support-page flex h-[100dvh] flex-col overflow-hidden bg-[#f2f7f3] px-0 py-0">
        <div className="mx-auto flex h-full min-h-0 w-full max-w-none flex-1 flex-col">
          <AdminSupportInbox api={api} user={user} embedded onExit={() => {
            if (typeof window !== 'undefined' && window.history.length > 1) router.back();
            else router.replace('/dashboard');
          }} />
        </div>
      </main>
    );
  }

  return (
    <main className="pata-support-page flex h-[100dvh] flex-col overflow-hidden bg-[#f5f8f6] text-slate-900">
      <div className="mx-auto flex min-h-0 w-full max-w-6xl flex-1 flex-col lg:py-5">
        <header className={(showThread ? 'hidden lg:flex' : 'flex') + ' shrink-0 items-center justify-between gap-3 border-b border-slate-200/80 bg-[#f5f8f6] px-4 pb-3 pt-[max(.75rem,env(safe-area-inset-top))] lg:mb-4 lg:border-0 lg:bg-transparent lg:px-0 lg:pt-0'}>
          <div className="flex min-w-0 items-center gap-3">
            <Link href="/dashboard" aria-label="Retour à Pata" className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full border border-slate-200 bg-white text-slate-600 shadow-sm transition-colors active:bg-emerald-50"><ArrowLeft size={19}/></Link>
            <div className="min-w-0">
              <p className="text-[10px] font-bold uppercase tracking-[0.16em] text-[#0b5c46]">PATA · SUPPORT</p>
              <h1 className="truncate text-xl font-bold tracking-tight text-slate-900">Messagerie</h1>
            </div>
          </div>
          <button type="button" onClick={() => selectConversation('')} className="inline-flex h-11 shrink-0 items-center gap-2 rounded-full bg-[#075b43] px-4 text-xs font-semibold text-white shadow-sm transition-transform active:scale-[.98]"><MessageSquarePlus size={17}/> Nouveau</button>
        </header>

        <div className="grid min-h-0 flex-1 gap-0 lg:grid-cols-[320px_minmax(0,1fr)] lg:gap-4">
          <aside className={(showThread ? 'hidden lg:flex' : 'flex') + ' pata-support-list min-h-0 flex-col overflow-hidden bg-white lg:rounded-2xl lg:border lg:border-slate-200 lg:shadow-sm'}>
            <div className="shrink-0 border-b border-slate-100 px-4 py-4">
              <h2 className="text-base font-bold tracking-tight text-slate-900">Tes conversations</h2>
              <p className="mt-1 text-xs text-slate-500">Retrouve ici tes échanges avec l’équipe Pata.</p>
            </div>
            <div className="min-h-0 flex-1 space-y-1 overflow-y-auto overscroll-contain p-2 sm:p-3">
              {conversations.map((item) => (
                <button key={item.id} type="button" onClick={() => selectConversation(item.id)} aria-current={selectedId === item.id ? 'true' : undefined} className={'flex min-h-[76px] w-full items-center gap-3 rounded-2xl px-3 py-3 text-left transition-colors active:bg-emerald-50 ' + (selectedId === item.id ? 'bg-[#eff7f1]' : 'hover:bg-slate-50')}>
                  <span className="relative flex h-12 w-12 shrink-0 items-center justify-center">
                    <img src={item.supportAgentAvatar || getSupportAgent(item.id).avatar} alt={item.supportAgentName || getSupportAgent(item.id).name} loading="lazy" className="h-11 w-11 rounded-full border-2 border-white object-cover shadow-sm"/>
                    {item.unreadForUser && <span className="absolute right-0 top-0 h-3 w-3 rounded-full border-2 border-white bg-[#0b8f61]"/>}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="flex items-center justify-between gap-2">
                      <strong className="truncate text-sm font-semibold text-slate-900">{item.supportAgentName || getSupportAgent(item.id).name}</strong>
                      <time className="shrink-0 text-[10px] text-slate-400">{dateLabel(item.updatedAt)}</time>
                    </span>
                    <span className="mt-1 block truncate text-xs text-slate-500">{item.status === 'closed' ? 'Conversation clôturée' : item.lastMessagePreview || 'Écris ton premier message'}</span>
                  </span>
                </button>
              ))}
              {!conversations.length && (
                <div className="flex h-full min-h-[260px] flex-col items-center justify-center px-7 py-10 text-center">
                  <span className="flex h-14 w-14 items-center justify-center rounded-full bg-[#eaf4ed] text-[#075b43]"><LifeBuoy size={26}/></span>
                  <p className="mt-4 text-base font-bold text-slate-900">Aucun message pour le moment</p>
                  <p className="mt-1 max-w-xs text-sm leading-5 text-slate-500">Commence une conversation avec notre équipe. Tes échanges resteront ici.</p>
                  <button type="button" onClick={() => selectConversation('')} className="mt-5 inline-flex h-12 items-center gap-2 rounded-full bg-[#075b43] px-5 text-sm font-semibold text-white shadow-sm active:scale-[.98]"><MessageSquarePlus size={17}/> Écrire au support</button>
                </div>
              )}
            </div>
          </aside>

          <div className={(showThread ? 'flex' : 'hidden lg:flex') + ' min-h-0 min-w-0 flex-col'}>
            {error && <p role="alert" className="mx-3 mb-2 shrink-0 rounded-xl border border-red-200 bg-red-50 p-3 text-xs text-red-700 lg:mx-0">{error}</p>}
            {showThread ? (
              <SupportThread key={selectedId || 'new-support-conversation'} user={user} conversationId={selectedId} conversation={selected} autoFocusReply={autoFocusReply} onBack={backToList} onConversationCreated={onCreated} onConversationUpdated={onConversationUpdated}/>
            ) : (
              <div className="hidden min-h-0 flex-1 flex-col items-center justify-center rounded-2xl border border-dashed border-slate-300 bg-white p-8 text-center lg:flex">
                <span className="flex h-14 w-14 items-center justify-center rounded-full bg-[#eaf4ed] text-[#075b43]"><LifeBuoy size={27}/></span>
                <p className="mt-4 text-base font-semibold text-slate-800">Choisis une conversation</p>
                <p className="mt-1 text-sm text-slate-500">Tes messages apparaîtront dans cet espace.</p>
              </div>
            )}
          </div>
        </div>
      </div>
    </main>
  );
}
