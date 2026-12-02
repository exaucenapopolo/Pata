'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Check, CheckCheck, FileText, Loader2, Paperclip, Send, ShieldCheck, X } from 'lucide-react';
import { CLOUDINARY_CLOUD_NAME, CLOUDINARY_UPLOAD_PRESET } from '@/lib/profile/cloudinaryAvatar.mjs';
import { SUPPORT_ATTACHMENT_MAX_BYTES, SUPPORT_ATTACHMENT_MAX_COUNT } from '@/lib/support/policy.mjs';

const formatTime = (value) => {
  if (!value) return '';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '' : date.toLocaleString('fr-FR', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });
};

const messageReceipt = (message, adminMode) => {
  if (message.readAt) return { label: (adminMode ? 'Lu par le client' : 'Lu par Pata') + ' · ' + formatTime(message.readAt), read: true };
  // Older messages used deliveredAt for provider acceptance, not device delivery.
  if (message.notificationSentAt || message.deliveredAt) return { label: 'Notification envoyée', read: false };
  return { label: 'Envoyé', read: false };
};

async function uploadSupportFile(file) {
  if (!file || file.size < 1 || file.size > SUPPORT_ATTACHMENT_MAX_BYTES) {
    throw new Error('Chaque fichier doit peser 8 Mo maximum.');
  }
  const allowed = [
    'image/jpeg', 'image/png', 'image/webp', 'image/gif',
    'application/pdf', 'application/msword',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'application/vnd.ms-excel',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'text/plain', 'text/csv',
  ];
  if (!allowed.includes(String(file.type || '').toLowerCase())) {
    throw new Error('Format non pris en charge. Envoie une image, un PDF ou un document courant.');
  }
  const form = new FormData();
  form.append('file', file, file.name || 'piece-jointe');
  form.append('upload_preset', CLOUDINARY_UPLOAD_PRESET);
  form.append('folder', 'pata/support');
  const response = await fetch('https://api.cloudinary.com/v1_1/' + CLOUDINARY_CLOUD_NAME + '/auto/upload', {
    method: 'POST',
    body: form,
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok || !payload.secure_url || !['image', 'raw'].includes(payload.resource_type)) {
    throw new Error(payload?.error?.message || 'Impossible d’envoyer ce fichier. Réessaie avec un autre document.');
  }
  const uploadedUrl = new URL(payload.secure_url);
  if (uploadedUrl.protocol !== 'https:' || uploadedUrl.hostname !== 'res.cloudinary.com' || !uploadedUrl.pathname.includes('/pata/support/')) {
    throw new Error('Le fichier reçu ne peut pas être associé à cette conversation.');
  }
  return {
    name: String(file.name || 'Pièce jointe').slice(0, 120),
    mimeType: String(file.type || 'application/octet-stream').toLowerCase(),
    bytes: Number(payload.bytes || file.size),
    url: payload.secure_url,
  };
}

export function SupportThread({ user, conversationId = '', conversation = null, targetUser = null, adminMode = false, apiOverride = null, autoFocusReply = false, onConversationCreated, onConversationUpdated }) {
  const [messages, setMessages] = useState([]);
  const [text, setText] = useState('');
  const [attachments, setAttachments] = useState([]);
  const [uploading, setUploading] = useState(false);
  const [sending, setSending] = useState(false);
  const [loading, setLoading] = useState(Boolean(conversationId));
  const [error, setError] = useState('');
  const [adminOnline, setAdminOnline] = useState(false);
  const [cursor, setCursor] = useState({ id: '', timestamp: '' });
  const [hasMoreBefore, setHasMoreBefore] = useState(false);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const fileRef = useRef(null);
  const messageInputRef = useRef(null);
  const pendingMessageIdRef = useRef('');
  const pendingMessageSignatureRef = useRef('');
  const scrollRef = useRef(null);
  const preserveScrollRef = useRef(null);
  const conversationKey = conversationId || 'new';

  const api = useCallback(async (path, method = 'GET', body = null) => {
    if (typeof apiOverride === 'function') return apiOverride(path, method, body);
    if (!user) throw new Error('Reconnecte-toi pour utiliser le support.');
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
    if (!response.ok || !result.success) throw new Error(result.error || 'Le support est momentanément indisponible.');
    return result;
  }, [user, apiOverride]);

  const loadMessages = useCallback(async (initial = false) => {
    if (!conversationId) {
      setMessages([]);
      setLoading(false);
      return;
    }
    try {
      const query = new URLSearchParams({ conversationId });
      if (!initial && cursor.id && cursor.timestamp) {
        query.set('afterId', cursor.id);
        query.set('afterCreatedAt', cursor.timestamp);
      }
      const result = await api('support/messages?' + query.toString());
      setAdminOnline(result.adminOnline === true);
      setMessages((current) => {
        if (result.reset || initial) return result.messages || [];
        const byId = new Map(current.map((item) => [item.id, item]));
        (result.messages || []).forEach((item) => byId.set(item.id, item));
        return [...byId.values()].sort((a, b) => Date.parse(a.createdAt || 0) - Date.parse(b.createdAt || 0));
      });
      if (result.cursorMode !== 'after') setHasMoreBefore(result.hasMoreBefore === true);
      if (result.lastMessageId && result.lastMessageCursor && result.cursorMode !== 'before') {
        setCursor((current) => current.id === result.lastMessageId && current.timestamp === result.lastMessageCursor
          ? current : { id: result.lastMessageId, timestamp: result.lastMessageCursor });
      }
      onConversationUpdated?.(result.conversation);
    } catch (loadError) {
      if (initial) setError(loadError.message || 'Impossible de charger cette conversation.');
    } finally {
      setLoading(false);
    }
  }, [api, conversationId, cursor.id, cursor.timestamp, onConversationUpdated]);

  const loadOlderMessages = useCallback(async () => {
    if (!conversationId || !hasMoreBefore || loadingOlder || !messages.length) return;
    const oldest = messages[0];
    if (!oldest?.id || !oldest?.cursor) return;
    const node = scrollRef.current;
    preserveScrollRef.current = node
      ? { scrollHeight: node.scrollHeight, scrollTop: node.scrollTop }
      : null;
    setLoadingOlder(true);
    setError('');
    try {
      const query = new URLSearchParams({
        conversationId,
        beforeId: oldest.id,
        beforeCreatedAt: oldest.cursor,
      });
      const result = await api('support/messages?' + query.toString());
      setMessages((current) => {
        const byId = new Map(current.map((item) => [item.id, item]));
        (result.messages || []).forEach((item) => byId.set(item.id, item));
        return [...byId.values()].sort((a, b) => Date.parse(a.createdAt || 0) - Date.parse(b.createdAt || 0));
      });
      setHasMoreBefore(result.hasMoreBefore === true);
    } catch (olderError) {
      preserveScrollRef.current = null;
      setError(olderError.message || 'Impossible de charger les anciens messages.');
    } finally {
      setLoadingOlder(false);
    }
  }, [api, conversationId, hasMoreBefore, loadingOlder, messages]);

  useEffect(() => {
    setMessages([]);
    pendingMessageIdRef.current = '';
    pendingMessageSignatureRef.current = '';
    setCursor({ id: '', timestamp: '' });
    setHasMoreBefore(false);
    setLoadingOlder(false);
    preserveScrollRef.current = null;
    setError('');
    setLoading(Boolean(conversationId));
    void loadMessages(true);
  // The initial read is tied to the selected conversation, not the polling cursor.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [conversationKey, user?.uid]);

  useEffect(() => {
    if (!conversationId) return undefined;
    const poll = () => {
      if (document.visibilityState === 'visible') void loadMessages(false);
    };
    const timer = window.setInterval(poll, 12000);
    const onVisible = () => { if (document.visibilityState === 'visible') poll(); };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [conversationId, loadMessages]);

  useEffect(() => {
    const node = scrollRef.current;
    if (!node) return;
    if (preserveScrollRef.current) {
      const previous = preserveScrollRef.current;
      node.scrollTop = Math.max(0, node.scrollHeight - previous.scrollHeight + previous.scrollTop);
      preserveScrollRef.current = null;
    } else {
      node.scrollTop = node.scrollHeight;
    }
  }, [messages.length, conversationKey]);

  useEffect(() => {
    if (autoFocusReply && conversationId) {
      const frame = window.requestAnimationFrame(() => messageInputRef.current?.focus());
      return () => window.cancelAnimationFrame(frame);
    }
    return undefined;
  }, [autoFocusReply, conversationId]);

  const addFiles = async (event) => {
    const files = Array.from(event.target.files || []);
    event.target.value = '';
    if (!files.length) return;
    if (attachments.length + files.length > SUPPORT_ATTACHMENT_MAX_COUNT) {
      setError('Tu peux joindre au maximum 5 fichiers par message.');
      return;
    }
    setUploading(true);
    setError('');
    try {
      const uploaded = [];
      for (const file of files) uploaded.push(await uploadSupportFile(file));
      setAttachments((current) => [...current, ...uploaded].slice(0, SUPPORT_ATTACHMENT_MAX_COUNT));
    } catch (uploadError) {
      setError(uploadError.message || 'Une pièce jointe n’a pas pu être envoyée.');
    } finally {
      setUploading(false);
    }
  };

  const send = async (event) => {
    event.preventDefault();
    const cleanText = text.trim();
    if ((!cleanText && !attachments.length) || sending || uploading) return;
    setSending(true);
    setError('');
    try {
      const signature = JSON.stringify([cleanText, attachments.map((file) => [file.name, file.mimeType, file.bytes, file.url])]);
      if (!pendingMessageIdRef.current || pendingMessageSignatureRef.current !== signature) {
        const randomId = window.crypto?.randomUUID?.()
          || ('support' + Date.now().toString(36) + Math.random().toString(36).slice(2));
        pendingMessageIdRef.current = String(randomId).replace(/[^A-Za-z0-9_-]/g, '').slice(0, 100);
        pendingMessageSignatureRef.current = signature;
      }
      const result = await api('support/messages', 'POST', {
        conversationId: conversationId || undefined,
        targetUserId: adminMode && !conversationId ? targetUser?.id : undefined,
        clientMessageId: pendingMessageIdRef.current,
        text: cleanText,
        attachments,
      });
      pendingMessageIdRef.current = '';
      pendingMessageSignatureRef.current = '';
      setText('');
      setAttachments([]);
      if (!conversationId && result.conversation?.id) onConversationCreated?.(result.conversation);
      if (result.message) {
        setMessages((current) => [...current, result.message]);
        setCursor({
          id: result.message.id,
          timestamp: result.message.cursor || '',
        });
      }
      onConversationUpdated?.(result.conversation);
      if (result.message?.id) await loadMessages(true);
    } catch (sendError) {
      setError(sendError.message || 'Ton message n’a pas pu être envoyé. Réessaie.');
    } finally {
      setSending(false);
    }
  };

  const title = adminMode ? (targetUser?.displayName || conversation?.userName || 'Utilisateur Pata') : 'Service client Pata';
  const subtitle = adminMode
    ? (targetUser?.email || conversation?.userEmail || 'Conversation avec un utilisateur')
    : (adminOnline ? 'En ligne · Nous pouvons te répondre' : 'Écris-nous, nous te répondrons dès que possible');

  const messageCount = useMemo(() => messages.length, [messages.length]);

  return (
    <section className="flex min-h-[min(72dvh,760px)] flex-1 flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
      <header className="flex items-center gap-3 border-b border-slate-100 px-4 py-3">
        <div className="relative flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-[#eaf4ed] text-[#075b43]">
          <ShieldCheck size={20}/>
          <span className={'absolute bottom-0 right-0 h-3 w-3 rounded-full border-2 border-white ' + (adminMode ? 'bg-emerald-500' : adminOnline ? 'bg-emerald-500' : 'bg-slate-300')}/>
        </div>
        <div className="min-w-0 flex-1">
          <h2 className="truncate text-sm font-bold text-slate-900">{title}</h2>
          <p className="truncate text-[11px] text-slate-500">{subtitle}</p>
        </div>
        {adminMode && conversation?.status && <span className={'rounded-full px-2.5 py-1 text-[10px] font-semibold ' + (conversation.status === 'closed' ? 'bg-slate-100 text-slate-600' : 'bg-emerald-50 text-emerald-700')}>{conversation.status === 'closed' ? 'Clôturée' : 'Ouverte'}</span>}
      </header>

      <div ref={scrollRef} className="min-h-[280px] flex-1 space-y-3 overflow-y-auto bg-[#f5f8f6] px-3 py-4 sm:px-5">
        {!conversationId && !adminMode && (
          <div className="mx-auto max-w-sm rounded-2xl border border-[#dcebe1] bg-white p-4 text-center shadow-sm">
            <p className="text-sm font-semibold text-slate-800">Bienvenue au support Pata</p>
            <p className="mt-1 text-xs leading-5 text-slate-500">Explique-nous ce qui ne fonctionne pas. Tu peux joindre une capture d’écran ou un document pour nous aider à comprendre.</p>
          </div>
        )}
        {loading && <p className="py-8 text-center text-xs text-slate-500"><Loader2 className="mr-2 inline animate-spin" size={15}/>Chargement des messages…</p>}
        {hasMoreBefore && <div className="flex justify-center pb-2">
          <button type="button" onClick={() => void loadOlderMessages()} disabled={loadingOlder || loading} className="inline-flex min-h-9 items-center gap-2 rounded-full border border-slate-200 bg-white px-3 py-2 text-[11px] font-semibold text-slate-600 shadow-sm disabled:opacity-50">
            {loadingOlder ? <Loader2 size={13} className="animate-spin"/> : null}
            {loadingOlder ? 'Chargement…' : 'Voir les messages précédents'}
          </button>
        </div>}
        {conversationId && !loading && !messageCount && <p className="py-8 text-center text-xs text-slate-500">Aucun message dans cette conversation.</p>}
        {messages.map((message) => {
          const own = adminMode ? message.senderRole === 'admin' : message.senderRole === 'user';
          return (
            <div key={message.id} className={'flex ' + (own ? 'justify-end' : 'justify-start')}>
              <article className={'max-w-[88%] rounded-2xl px-3 py-2.5 shadow-sm sm:max-w-[78%] ' + (own ? 'rounded-br-md bg-[#dff2e6] text-slate-900' : 'rounded-bl-md border border-slate-100 bg-white text-slate-800')}>
                {adminMode && !own && <p className="mb-1 text-[10px] font-bold text-slate-500">{message.senderName || 'Utilisateur'}</p>}
                {message.text && <p className="whitespace-pre-wrap break-words text-[13px] leading-5">{message.text}</p>}
                {message.attachments?.length > 0 && (
                  <div className="mt-2 space-y-2">
                    {message.attachments.map((file) => (
                      <a key={file.url} href={file.url} target="_blank" rel="noreferrer" className="flex max-w-full items-center gap-2 rounded-xl border border-slate-200/80 bg-white/80 p-2 text-xs text-slate-700 hover:bg-white">
                        {file.mimeType?.startsWith('image/') ? <img src={file.url} alt={file.name} className="h-12 w-12 shrink-0 rounded-lg object-cover"/> : <FileText size={20} className="shrink-0 text-[#0b5c46]"/>}
                        <span className="min-w-0"><span className="block max-w-[190px] truncate font-semibold">{file.name}</span><span className="text-[10px] text-slate-500">{Math.max(1, Math.round((file.bytes || 0) / 1024))} Ko · Ouvrir</span></span>
                      </a>
                    ))}
                  </div>
                )}
                <div className="mt-1 flex items-center justify-end gap-1.5 text-[9px] text-slate-400">
                  <span>{formatTime(message.createdAt)}</span>
                  {own && (() => {
                    const status = messageReceipt(message, adminMode);
                    return <><span title={message.notificationSentAt ? 'Le service de notification a accepté l’envoi, mais cela ne confirme pas la réception sur l’appareil.' : undefined}>{status.label}</span>{status.read ? <CheckCheck size={13} className="text-[#0b8f61]"/> : <Check size={13} className="text-slate-400"/>}</>;
                  })()}
                </div>
              </article>
            </div>
          );
        })}
        {attachments.length > 0 && (
          <div className="ml-auto flex max-w-[90%] flex-wrap justify-end gap-2">
            {attachments.map((file) => <span key={file.url} className="inline-flex max-w-full items-center gap-2 rounded-lg border border-emerald-200 bg-white px-2 py-1.5 text-[10px] text-slate-600"><FileText size={13}/><span className="max-w-[150px] truncate">{file.name}</span><button type="button" onClick={() => setAttachments((current) => current.filter((item) => item.url !== file.url))} aria-label="Retirer la pièce jointe"><X size={13}/></button></span>)}
          </div>
        )}
        {uploading && <p className="text-right text-[11px] text-slate-500"><Loader2 size={13} className="mr-1 inline animate-spin"/>Envoi de la pièce jointe…</p>}
      </div>

      {error && <p role="alert" className="mx-3 mt-2 rounded-lg border border-red-100 bg-red-50 p-2 text-xs text-red-700">{error}</p>}
      <form onSubmit={send} className="border-t border-slate-100 bg-white p-3">
        <div className="flex items-end gap-2">
          <input ref={fileRef} type="file" multiple accept="image/*,.pdf,.doc,.docx,.xls,.xlsx,.csv,.txt" onChange={addFiles} className="sr-only"/>
          <button type="button" onClick={() => fileRef.current?.click()} disabled={uploading || attachments.length >= SUPPORT_ATTACHMENT_MAX_COUNT} aria-label="Joindre une capture ou un document" className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-slate-200 text-slate-600 hover:bg-slate-50 disabled:opacity-40"><Paperclip size={18}/></button>
          <textarea ref={messageInputRef} value={text} onChange={(event) => setText(event.target.value)} onKeyDown={(event) => { if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); void send(event); } }} rows={2} maxLength={3000} placeholder="Écris ton message…" className="max-h-32 min-h-10 flex-1 resize-y rounded-xl border border-slate-200 bg-slate-50 px-3 py-2.5 text-[13px] leading-5 outline-none focus:border-[#0b5c46] focus:bg-white" />
          <button type="submit" disabled={sending || uploading || (!text.trim() && !attachments.length)} aria-label="Envoyer le message" className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[#0b5c46] text-white transition hover:bg-[#064b38] disabled:opacity-45">{sending ? <Loader2 size={17} className="animate-spin"/> : <Send size={17}/>}</button>
        </div>
        <p className="mt-2 pl-1 text-[10px] text-slate-400">Images, PDF et documents · 8 Mo par fichier · 5 pièces jointes maximum</p>
      </form>
    </section>
  );
}
