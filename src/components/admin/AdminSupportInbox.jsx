'use client';

import { useCallback, useEffect, useState } from 'react';
import { LifeBuoy, Loader2, RefreshCw, Search } from 'lucide-react';
import { SupportThread } from '@/components/support/SupportThread';

const dateLabel = (value) => {
  if (!value) return '';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '' : date.toLocaleString('fr-FR', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });
};

export function AdminSupportInbox({ api }) {
  const [requestedId, setRequestedId] = useState('');
  const [items, setItems] = useState([]);
  const [selectedId, setSelectedId] = useState(requestedId);
  const [selected, setSelected] = useState(null);
  const [filter, setFilter] = useState('open');
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  useEffect(() => {
    const readLocation = () => setRequestedId(new URLSearchParams(window.location.search).get('conversation') || '');
    readLocation();
    window.addEventListener('popstate', readLocation);
    return () => window.removeEventListener('popstate', readLocation);
  }, []);

  const load = useCallback(async (quiet = false) => {
    if (!quiet) setLoading(true);
    try {
      const result = await api('support/conversations?limit=50');
      const next = result.conversations || [];
      setItems(next);
      setSelected((current) => {
        const match = next.find((item) => item.id === (requestedId || current?.id || selectedId));
        return match || current;
      });
      if (!selectedId && !requestedId && next[0]) {
        setSelectedId(next[0].id);
        setSelected(next[0]);
      }
      setError('');
    } catch (loadError) {
      setError(loadError.message || 'Impossible de charger les demandes de support.');
    } finally {
      if (!quiet) setLoading(false);
    }
  }, [api, requestedId, selectedId]);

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
    const match = items.find((item) => item.id === requestedId);
    if (match) setSelected(match);
  }, [requestedId, items]);

  const visible = items.filter((item) => {
    const statusMatches = filter === 'all' || (filter === 'unread' ? item.unreadForAdmin === true : item.status !== 'closed');
    const query = search.trim().toLowerCase();
    const textMatches = !query || [item.userName, item.userEmail, item.lastMessagePreview].some((value) => String(value || '').toLowerCase().includes(query));
    return statusMatches && textMatches;
  });
  const unread = items.filter((item) => item.unreadForAdmin === true).length;

  const choose = (item) => {
    setSelectedId(item.id);
    setRequestedId(item.id);
    setSelected(item);
    if (typeof window !== 'undefined') {
      const url = new URL(window.location.href);
      url.searchParams.set('tab', 'support');
      url.searchParams.set('conversation', item.id);
      window.history.replaceState({}, '', url.toString());
    }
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

  return (
    <section className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold text-slate-900">Service client</h2>
          <p className="mt-1 text-xs text-slate-500">Conversations reçues dans Pata · Actualisation automatique</p>
        </div>
        <div className="flex items-center gap-2">
          <span className="rounded-full bg-emerald-50 px-3 py-1.5 text-xs font-semibold text-emerald-800">{unread} non lue(s)</span>
          <button type="button" onClick={() => load()} disabled={loading} className="inline-flex h-9 items-center gap-2 rounded-lg border border-slate-200 bg-white px-3 text-xs font-semibold text-slate-700 disabled:opacity-50"><RefreshCw size={14} className={loading ? 'animate-spin' : ''}/> Actualiser</button>
        </div>
      </div>
      {error && <p role="alert" className="rounded-xl border border-red-200 bg-red-50 p-3 text-xs text-red-700">{error}</p>}
      <div className="grid min-h-[min(76dvh,820px)] gap-3 lg:grid-cols-[minmax(250px,340px)_minmax(0,1fr)]">
        <aside className="flex min-h-0 flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white">
          <div className="border-b border-slate-100 p-3">
            <div className="relative">
              <Search size={15} className="absolute left-3 top-2.5 text-slate-400"/>
              <input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Rechercher un client…" className="h-9 w-full rounded-lg border border-slate-200 pl-9 pr-3 text-xs outline-none focus:border-[#0b5c46]"/>
            </div>
            <div className="mt-2 grid grid-cols-3 gap-1 rounded-lg bg-slate-100 p-1">
              {[['open','Ouvertes'],['unread','Non lues'],['all','Toutes']].map(([id,label]) => <button key={id} type="button" onClick={() => setFilter(id)} className={'rounded-md px-2 py-1.5 text-[10px] font-semibold ' + (filter === id ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-500')}>{label}</button>)}
            </div>
          </div>
          <div className="min-h-0 flex-1 space-y-1 overflow-y-auto p-2">
            {loading && !items.length && <p className="py-8 text-center text-xs text-slate-500"><Loader2 size={15} className="mr-1 inline animate-spin"/>Chargement…</p>}
            {visible.map((item) => (
              <button key={item.id} type="button" onClick={() => choose(item)} className={'w-full rounded-xl border p-3 text-left transition ' + (selectedId === item.id ? 'border-[#b9d9c5] bg-[#eff7f1]' : 'border-transparent hover:bg-slate-50')}>
                <div className="flex items-start justify-between gap-2">
                  <span className="min-w-0"><span className="block truncate text-xs font-bold text-slate-900">{item.userName || 'Utilisateur Pata'}</span><span className="mt-0.5 block truncate text-[10px] text-slate-500">{item.userEmail || item.userId}</span></span>
                  {item.unreadForAdmin && <span className="mt-1 h-2.5 w-2.5 shrink-0 rounded-full bg-[#0b8f61]"/>}
                </div>
                <p className="mt-2 line-clamp-2 text-[11px] leading-4 text-slate-600">{item.lastMessagePreview || 'Nouvelle demande'}</p>
                <div className="mt-2 flex items-center justify-between gap-2"><span className="text-[9px] text-slate-400">{dateLabel(item.updatedAt)}</span><span className={'rounded-full px-2 py-0.5 text-[9px] font-semibold ' + (item.status === 'closed' ? 'bg-slate-100 text-slate-500' : 'bg-emerald-50 text-emerald-700')}>{item.status === 'closed' ? 'Clôturée' : 'Ouverte'}</span></div>
              </button>
            ))}
            {!loading && !visible.length && <div className="px-3 py-10 text-center"><LifeBuoy size={24} className="mx-auto text-slate-300"/><p className="mt-2 text-xs font-semibold text-slate-600">Aucune conversation</p><p className="mt-1 text-[10px] text-slate-400">Les nouvelles demandes apparaîtront ici.</p></div>}
          </div>
        </aside>
        <div className="flex min-h-0 flex-col">
          {selectedId ? (
            <>
              <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                <p className="text-xs text-slate-500">Conversation sélectionnée · {selected?.userEmail || ''}</p>
                {selected?.status !== 'closed' && <button type="button" onClick={closeConversation} className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-[11px] font-semibold text-slate-600 hover:bg-slate-50">Clôturer la conversation</button>}
              </div>
              <SupportThread
                key={selectedId}
                user={null}
                conversationId={selectedId}
                conversation={selected}
                adminMode
                apiOverride={api}
                onConversationUpdated={(updatedConversation) => {
                  if (!updatedConversation?.id) return;
                  setSelected((current) => current?.id === updatedConversation.id
                    ? { ...current, ...updatedConversation } : updatedConversation);
                  setItems((current) => current.map((item) => item.id === updatedConversation.id
                    ? { ...item, ...updatedConversation } : item));
                }}
              />
            </>
          ) : (
            <div className="grid min-h-[420px] flex-1 place-items-center rounded-2xl border border-dashed border-slate-300 bg-white p-6 text-center"><div><LifeBuoy size={34} className="mx-auto text-slate-300"/><p className="mt-3 text-sm font-semibold text-slate-700">Choisis une conversation</p><p className="mt-1 text-xs text-slate-500">Les messages et les pièces jointes s’afficheront ici.</p></div></div>
          )}
        </div>
      </div>
    </section>
  );
}
