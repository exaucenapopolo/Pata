'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { ArrowLeft, LifeBuoy, Loader2, MessageSquarePlus, ShieldCheck } from 'lucide-react';
import { useAuth } from '@/hooks/useAuth';
import { SupportThread } from '@/components/support/SupportThread';
import { isSupportAdminEmail } from '@/lib/support/policy.mjs';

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
  const [selectedId, setSelectedId] = useState(requestedId);
  const [creatingNew, setCreatingNew] = useState(false);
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
    if (!user) throw new Error('Connecte-toi pour utiliser le service client.');
    const token = await user.getIdToken();
    const response = await fetch('/api/' + path, {
      method,
      cache: 'no-store',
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
      const next = result.conversations || [];
      setConversations(next);
      setSelectedId((current) => requestedId || current || next[0]?.id || '');
      setError('');
    } catch (loadError) {
      setError(loadError.message || 'Impossible de retrouver tes conversations.');
    } finally {
      if (!quiet) setLoading(false);
    }
  }, [api, requestedId, user]);

  useEffect(() => {
    if (!authLoading && !user) {
      setLoading(false);
      return;
    }
    if (!authLoading && user && isSupportAdminEmail(user.email)) {
      const conversation = new URLSearchParams(window.location.search).get('conversation');
      router.replace('/admin?tab=support' + (conversation ? '&conversation=' + encodeURIComponent(conversation) : ''));
      return;
    }
    if (user && !isSupportAdminEmail(user.email)) void loadConversations();
  }, [authLoading, user, router, loadConversations]);

  useEffect(() => {
    if (!user || isSupportAdminEmail(user.email)) return undefined;
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') void loadConversations(true);
    }, 30000);
    return () => window.clearInterval(timer);
  }, [user, loadConversations]);

  useEffect(() => {
    if (requestedId) {
      setSelectedId(requestedId);
      setCreatingNew(false);
    }
  }, [requestedId]);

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
    setConversations((current) => {
      const exists = current.some((item) => item.id === updatedConversation.id);
      return exists
        ? current.map((item) => item.id === updatedConversation.id ? { ...item, ...updatedConversation } : item)
        : [updatedConversation, ...current];
    });
  }, []);

  const selected = conversations.find((item) => item.id === selectedId) || null;
  const showThread = Boolean(selectedId) || creatingNew || conversations.length === 0;

  if (authLoading || loading) {
    return <main className="grid min-h-[70dvh] place-items-center p-6"><Loader2 size={25} className="animate-spin text-[#0b5c46]"/></main>;
  }

  if (!user) {
    return (
      <main className="grid min-h-screen place-items-center bg-[#f5f8f6] px-4 py-10">
        <section className="w-full max-w-md rounded-3xl border border-slate-200 bg-white p-7 text-center shadow-sm">
          <span className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-[#eaf4ed] text-[#075b43]"><LifeBuoy size={27}/></span>
          <h1 className="mt-5 text-xl font-bold text-slate-900">Service client Pata</h1>
          <p className="mt-2 text-sm leading-6 text-slate-600">Connecte-toi à ton compte pour démarrer une conversation et retrouver tes échanges avec notre équipe.</p>
          <Link href="/login?next=%2Fsupport" className="mt-5 inline-flex h-11 w-full items-center justify-center rounded-xl bg-[#0b5c46] text-sm font-semibold text-white">Se connecter</Link>
          <Link href="/" className="mt-3 inline-flex text-xs font-semibold text-slate-500 hover:text-slate-800">Retour à Pata</Link>
        </section>
      </main>
    );
  }

  return (
    <main className="min-h-[calc(100dvh-60px)] bg-[#f5f8f6] px-3 py-4 sm:px-5 sm:py-6">
      <div className="mx-auto max-w-6xl space-y-4">
        <header className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <Link href="/dashboard" aria-label="Retour à Pata" className="flex h-10 w-10 items-center justify-center rounded-xl border border-slate-200 bg-white text-slate-600 hover:bg-slate-50"><ArrowLeft size={18}/></Link>
            <div><p className="text-[10px] font-bold uppercase tracking-[0.15em] text-[#0b5c46]">PATA · ASSISTANCE</p><h1 className="text-xl font-bold tracking-tight text-slate-900">Service client</h1></div>
          </div>
          <div className="flex items-center gap-2">
            {selectedId && conversations.length > 0 && <button type="button" onClick={() => { setSelectedId(''); setCreatingNew(false); setAutoFocusReply(false); router.replace('/support', { scroll: false }); }} className="inline-flex h-10 items-center rounded-xl border border-slate-200 bg-white px-3 text-xs font-semibold text-slate-600 lg:hidden">Mes conversations</button>}
            <button type="button" onClick={() => selectConversation('')} className="inline-flex h-10 items-center gap-2 rounded-xl bg-[#0b5c46] px-3.5 text-xs font-semibold text-white hover:bg-[#064b38]"><MessageSquarePlus size={16}/> Nouvelle conversation</button>
          </div>
        </header>
        <div className="grid gap-3 lg:grid-cols-[280px_minmax(0,1fr)]">
          <aside className={'overflow-hidden rounded-2xl border border-slate-200 bg-white ' + ((selectedId || creatingNew) && conversations.length ? 'hidden lg:block' : 'block')}>
            <div className="border-b border-slate-100 p-4"><h2 className="text-sm font-bold text-slate-900">Tes conversations</h2><p className="mt-1 text-[11px] text-slate-500">Retrouve les échanges précédents avec notre équipe.</p></div>
            <div className="max-h-[60dvh] space-y-1 overflow-y-auto p-2">
              {conversations.map((item) => (
                <button key={item.id} type="button" onClick={() => selectConversation(item.id)} className={'w-full rounded-xl border p-3 text-left ' + (selectedId === item.id ? 'border-[#b9d9c5] bg-[#eff7f1]' : 'border-transparent hover:bg-slate-50')}>
                  <span className="flex items-center justify-between gap-2"><strong className="text-xs text-slate-800">{item.status === 'closed' ? 'Conversation clôturée' : 'Assistance Pata'}</strong>{item.unreadForUser && <span className="h-2.5 w-2.5 rounded-full bg-[#0b8f61]"/>}</span>
                  <span className="mt-1 block line-clamp-2 text-[11px] leading-4 text-slate-500">{item.lastMessagePreview || 'Démarrer la conversation'}</span>
                  <span className="mt-2 block text-[9px] text-slate-400">{dateLabel(item.updatedAt)}</span>
                </button>
              ))}
              {!conversations.length && <div className="px-4 py-7 text-center"><ShieldCheck size={24} className="mx-auto text-slate-300"/><p className="mt-2 text-xs font-semibold text-slate-600">Aucun échange pour le moment</p><p className="mt-1 text-[10px] text-slate-400">Écris-nous pour démarrer.</p></div>}
            </div>
          </aside>
          <div className={selectedId && conversations.length ? 'block' : 'block'}>
            {error && <p role="alert" className="mb-2 rounded-xl border border-red-200 bg-red-50 p-3 text-xs text-red-700">{error}</p>}
            {showThread ? (
              <SupportThread
                key={selectedId || 'new-support-conversation'}
                user={user}
                conversationId={selectedId}
                conversation={selected}
                autoFocusReply={autoFocusReply}
                onConversationCreated={onCreated}
                onConversationUpdated={onConversationUpdated}
              />
            ) : (
              <div className="grid min-h-[min(72dvh,760px)] place-items-center rounded-2xl border border-dashed border-slate-300 bg-white p-6 text-center">
                <div><LifeBuoy size={32} className="mx-auto text-slate-300"/><p className="mt-3 text-sm font-semibold text-slate-700">Comment pouvons-nous t’aider ?</p><p className="mt-1 text-xs text-slate-500">Choisis une conversation ou démarre un nouvel échange.</p><button type="button" onClick={() => selectConversation('')} className="mt-4 rounded-xl bg-[#0b5c46] px-4 py-2.5 text-xs font-semibold text-white">Écrire au support</button></div>
              </div>
            )}
          </div>
        </div>
        <p className="text-center text-[10px] text-slate-400">Les échanges sont enregistrés dans ton compte Pata. Ne partage jamais ton code PIN ni tes mots de passe.</p>
      </div>
    </main>
  );
}
