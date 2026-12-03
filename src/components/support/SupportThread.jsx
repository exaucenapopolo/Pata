'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, Check, CheckCheck, FileText, Loader2, MoreVertical, Paperclip, Palette, Reply, Send, Sparkles, Trash2, X } from 'lucide-react';
import { CLOUDINARY_CLOUD_NAME, CLOUDINARY_UPLOAD_PRESET } from '@/lib/profile/cloudinaryAvatar.mjs';
import { SUPPORT_ATTACHMENT_MAX_BYTES, SUPPORT_ATTACHMENT_MAX_COUNT } from '@/lib/support/policy.mjs';
import { getSupportAgent, SUPPORT_AGENTS, SUPPORT_WALLPAPERS } from '@/lib/support/agents.mjs';
import { reformulateSupportMessage, SUPPORT_REWRITE_OPTIONS } from '@/lib/support/localRewriter.mjs';

const formatTime = (value) => {
  if (!value) return '';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '' : date.toLocaleString('fr-FR', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });
};

const timestampMillis = (value) => {
  if (typeof value === 'number') return value;
  if (value && typeof value.toMillis === 'function') return value.toMillis();
  if (value && typeof value.seconds === 'number') return value.seconds * 1000 + (Number(value.nanoseconds) || 0) / 1e6;
  const parsed = Date.parse(value || '');
  return Number.isFinite(parsed) ? parsed : 0;
};

function ChatAvatar({ src, name, className = 'h-9 w-9' }) {
  if (src) return <img src={src} alt={name || 'Photo de profil'} loading="lazy" referrerPolicy="no-referrer" className={className + ' shrink-0 rounded-full border border-white/80 object-cover shadow-sm'}/>;
  return <span aria-label={name || 'Utilisateur'} className={className + ' flex shrink-0 items-center justify-center rounded-full border border-white/80 bg-[#eaf4ed] text-xs font-bold text-[#075b43] shadow-sm'}>{String(name || 'U').trim().slice(0, 1).toUpperCase()}</span>;
}

const messageReceipt = (message, adminMode) => {
  if (message.readAt) return { label: (adminMode ? 'Lu par le client' : 'Lu par Pata') + ' · ' + formatTime(message.readAt), read: true };
  // Older messages used deliveredAt for provider acceptance, not device delivery.
  if (message.notificationSentAt || message.deliveredAt) return { label: 'Notification envoyée', read: false, delivered: true };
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

export function SupportThread({ user, conversationId = '', conversation = null, targetUser = null, supportAgentId = '', adminMode = false, adminFullscreen = false, adminHeaderAddon = null, apiOverride = null, autoFocusReply = false, onBack = null, onConversationCreated, onConversationUpdated }) {
  const [messages, setMessages] = useState([]);
  const [text, setText] = useState('');
  const [attachments, setAttachments] = useState([]);
  const [replyTo, setReplyTo] = useState(null);
  const [messageActionsId, setMessageActionsId] = useState('');
  const [deletingMessageId, setDeletingMessageId] = useState('');
  const [rewriteOpen, setRewriteOpen] = useState(false);
  const [rewriteStyle, setRewriteStyle] = useState('professional');
  const [rewritePreview, setRewritePreview] = useState('');
  const [uploading, setUploading] = useState(false);
  const [sending, setSending] = useState(false);
  const [loading, setLoading] = useState(Boolean(conversationId));
  const [error, setError] = useState('');
  const [wallpaper, setWallpaper] = useState('savings');
  const [wallpaperPickerOpen, setWallpaperPickerOpen] = useState(false);
  const [wallpaperHydrated, setWallpaperHydrated] = useState(false);
  const [cursor, setCursor] = useState({ id: '', timestamp: '' });
  const [hasMoreBefore, setHasMoreBefore] = useState(false);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const fileRef = useRef(null);
  const messageInputRef = useRef(null);
  const pendingMessageIdRef = useRef('');
  const pendingMessageSignatureRef = useRef('');
  const pressTimerRef = useRef(null);
  const pointerStartRef = useRef(null);
  const longPressTriggeredRef = useRef(false);
  const scrollRef = useRef(null);
  const preserveScrollRef = useRef(null);
  const conversationKey = conversationId || 'new';
  const supportAgent = useMemo(() => SUPPORT_AGENTS.find((agent) => agent.id === (conversation?.supportAgentId || supportAgentId)) || getSupportAgent(conversationId || user?.uid || 'new-support'), [conversation?.supportAgentId, supportAgentId, conversationId, user?.uid]);
  const userPhotoURL = conversation?.userPhotoURL || targetUser?.photoURL || user?.photoURL || '';
  const wallpaperStorageKey = useMemo(() => 'pata-support-wallpaper:v1:' + (user?.uid || 'guest') + ':' + (conversationId || 'new'), [conversationId, user?.uid]);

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
      const counterpartSeenAt = adminMode ? result.conversation?.lastSeenByUserAt : result.conversation?.lastSeenByAdminAt;
      const counterpartSeenMillis = timestampMillis(counterpartSeenAt);
      const ownRole = adminMode ? 'admin' : 'user';
      setMessages((current) => {
        const byId = new Map((result.reset || initial ? [] : current).map((item) => [item.id, item]));
        (result.messages || []).forEach((item) => byId.set(item.id, item));
        return [...byId.values()]
          .map((message) => message.senderRole === ownRole && !message.readAt
            && counterpartSeenMillis > 0 && counterpartSeenMillis >= timestampMillis(message.createdAt)
            ? { ...message, readAt: counterpartSeenAt }
            : message)
          .sort((a, b) => Date.parse(a.createdAt || 0) - Date.parse(b.createdAt || 0));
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
  }, [adminMode, api, conversationId, cursor.id, cursor.timestamp, onConversationUpdated]);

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
      const counterpartSeenAt = adminMode ? result.conversation?.lastSeenByUserAt : result.conversation?.lastSeenByAdminAt;
      const counterpartSeenMillis = timestampMillis(counterpartSeenAt);
      const ownRole = adminMode ? 'admin' : 'user';
      setMessages((current) => {
        const byId = new Map(current.map((item) => [item.id, item]));
        (result.messages || []).forEach((item) => byId.set(item.id, item));
        return [...byId.values()]
          .map((message) => message.senderRole === ownRole && !message.readAt
            && counterpartSeenMillis > 0 && counterpartSeenMillis >= timestampMillis(message.createdAt)
            ? { ...message, readAt: counterpartSeenAt }
            : message)
          .sort((a, b) => Date.parse(a.createdAt || 0) - Date.parse(b.createdAt || 0));
      });
      setHasMoreBefore(result.hasMoreBefore === true);
    } catch (olderError) {
      preserveScrollRef.current = null;
      setError(olderError.message || 'Impossible de charger les anciens messages.');
    } finally {
      setLoadingOlder(false);
    }
  }, [adminMode, api, conversationId, hasMoreBefore, loadingOlder, messages]);

  useEffect(() => {
    setMessages([]);
    setReplyTo(null);
    setMessageActionsId('');
    setText('');
    setAttachments([]);
    setRewriteOpen(false);
    setRewritePreview('');
    if (pressTimerRef.current) window.clearTimeout(pressTimerRef.current);
    pointerStartRef.current = null;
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

  useEffect(() => {
    setWallpaperHydrated(false);
    setWallpaperPickerOpen(false);
    if (adminMode || typeof window === 'undefined') {
      setWallpaper('savings');
      setWallpaperHydrated(true);
      return undefined;
    }
    try {
      const saved = window.localStorage.getItem(wallpaperStorageKey);
      setWallpaper(SUPPORT_WALLPAPERS.some((item) => item.id === saved) ? saved : 'savings');
    } catch {
      setWallpaper('savings');
    }
    setWallpaperHydrated(true);
    return undefined;
  }, [adminMode, wallpaperStorageKey]);

  useEffect(() => {
    if (!wallpaperHydrated || adminMode || !user?.uid || typeof window === 'undefined') return;
    try {
      window.localStorage.setItem(wallpaperStorageKey, wallpaper);
    } catch {
      // La conversation reste utilisable si le stockage des préférences est indisponible.
    }
  }, [adminMode, user?.uid, wallpaper, wallpaperHydrated, wallpaperStorageKey]);

  useEffect(() => {
    if (!wallpaperPickerOpen) return undefined;
    const closeOnEscape = (event) => {
      if (event.key === 'Escape') setWallpaperPickerOpen(false);
    };
    document.addEventListener('keydown', closeOnEscape);
    return () => document.removeEventListener('keydown', closeOnEscape);
  }, [wallpaperPickerOpen]);


  const openLocalRewrite = () => {
    if (!text.trim()) return;
    setRewriteStyle('professional');
    setRewritePreview(reformulateSupportMessage(text, 'professional'));
    setRewriteOpen(true);
    setError('');
  };

  const applyLocalRewrite = () => {
    const clean = String(rewritePreview || '').trim();
    if (!clean) return;
    setText(clean);
    setRewriteOpen(false);
    window.requestAnimationFrame(() => messageInputRef.current?.focus());
  };

  const selectRewriteStyle = (style) => {
    setRewriteStyle(style);
    setRewritePreview(reformulateSupportMessage(text, style));
  };

  const selectWallpaper = (wallpaperId) => {
    setWallpaper(wallpaperId);
    setWallpaperPickerOpen(false);
    if (conversationId && !adminMode) {
      void api('support/wallpaper', 'POST', { conversationId, wallpaper: wallpaperId })
        .then((result) => onConversationUpdated?.(result.conversation))
        .catch((wallpaperError) => setError(wallpaperError.message || 'Impossible de synchroniser le fond de cette discussion.'));
    }
  };

  const buildReplyTarget = (message, senderName) => ({
    id: message.id,
    senderRole: message.senderRole === 'admin' ? 'admin' : 'user',
    senderName: String(senderName || 'Utilisateur').slice(0, 100),
    text: String(message.text || (message.attachments?.length ? 'Pièce jointe' : 'Message')).slice(0, 180),
  });

  const startMessageGesture = (event, messageId) => {
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    if (pressTimerRef.current) window.clearTimeout(pressTimerRef.current);
    pointerStartRef.current = { messageId, x: event.clientX, y: event.clientY };
    longPressTriggeredRef.current = false;
    if (event.pointerType !== 'mouse') {
      pressTimerRef.current = window.setTimeout(() => {
        longPressTriggeredRef.current = true;
        setMessageActionsId(messageId);
      }, 520);
    }
  };

  const moveMessageGesture = (event) => {
    const start = pointerStartRef.current;
    if (!start || start.messageId !== event.currentTarget?.dataset?.messageId) return;
    if (Math.abs(event.clientX - start.x) > 10 || Math.abs(event.clientY - start.y) > 10) {
      if (pressTimerRef.current) window.clearTimeout(pressTimerRef.current);
      pressTimerRef.current = null;
    }
  };

  const endMessageGesture = (event, message, senderName) => {
    if (pressTimerRef.current) window.clearTimeout(pressTimerRef.current);
    pressTimerRef.current = null;
    const start = pointerStartRef.current;
    if (start && start.messageId === message.id && !longPressTriggeredRef.current) {
      const deltaX = event.clientX - start.x;
      const deltaY = event.clientY - start.y;
      if (Math.abs(deltaX) >= 64 && Math.abs(deltaX) > Math.abs(deltaY) * 1.2) {
        setReplyTo(buildReplyTarget(message, senderName));
        setMessageActionsId('');
      }
    }
    pointerStartRef.current = null;
  };

  const cancelMessageGesture = () => {
    if (pressTimerRef.current) window.clearTimeout(pressTimerRef.current);
    pressTimerRef.current = null;
    pointerStartRef.current = null;
  };

  const deleteMessage = async (message) => {
    if (!conversationId || deletingMessageId) return;
    setDeletingMessageId(message.id);
    setError('');
    try {
      const result = await api('support/messages/delete', 'POST', {
        conversationId,
        messageId: message.id,
      });
      setMessages((current) => current.map((item) => item.id === message.id
        ? { ...item, text: '', attachments: [], isDeleted: true }
        : item));
      if (replyTo?.id === message.id) setReplyTo(null);
      setMessageActionsId('');
      onConversationUpdated?.(result.conversation);
    } catch (deleteError) {
      setError(deleteError.message || 'Impossible de supprimer ce message.');
    } finally {
      setDeletingMessageId('');
    }
  };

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
        supportAgentId: adminMode && !conversationId ? supportAgentId : undefined,
        replyToMessageId: replyTo?.id || undefined,
        wallpaper: !adminMode ? wallpaper : undefined,
        clientMessageId: pendingMessageIdRef.current,
        text: cleanText,
        attachments,
      });
      pendingMessageIdRef.current = '';
      pendingMessageSignatureRef.current = '';
      setText('');
      setAttachments([]);
      setReplyTo(null);
      setMessageActionsId('');
      setRewriteOpen(false);
      setRewritePreview('');
      if (!conversationId && result.conversation?.id) {
        if (!adminMode && user?.uid) {
          try {
            window.localStorage.setItem('pata-support-wallpaper:v1:' + user.uid + ':' + result.conversation.id, wallpaper);
          } catch {
            // La conversation reste utilisable si le stockage des préférences est indisponible.
          }
        }
        onConversationCreated?.(result.conversation);
      }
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

  const title = adminMode ? (targetUser?.displayName || conversation?.userName || 'Utilisateur Pata') : supportAgent.name;
  const subtitle = adminMode
    ? (targetUser?.email || conversation?.userEmail || 'Conversation avec un utilisateur')
    : '';

  const messageCount = useMemo(() => messages.length, [messages.length]);

  return (
    <section className={'pata-support-thread flex h-full min-h-0 flex-1 flex-col overflow-hidden bg-white ' + (adminFullscreen ? 'min-h-0' : 'md:min-h-0 md:rounded-2xl md:border md:border-slate-200 md:shadow-sm')}>
      <header className="pata-chat-header relative flex shrink-0 flex-wrap items-center gap-2 border-b border-slate-100 bg-white px-3 py-3 sm:gap-3 sm:px-4">
        {onBack && <button type="button" onClick={onBack} aria-label="Retour aux conversations" className="pata-chat-back flex h-11 w-11 shrink-0 items-center justify-center rounded-full border border-slate-200 bg-white text-slate-600 shadow-sm transition-colors hover:bg-slate-50 active:bg-emerald-50"><ArrowLeft size={21}/></button>}
        {adminMode ? (
          <ChatAvatar src={userPhotoURL} name={targetUser?.displayName || conversation?.userName || 'Utilisateur'} className="h-11 w-11"/>
        ) : (
          <ChatAvatar src={supportAgent.avatar} name={supportAgent.name} className="h-11 w-11"/>
        )}
        <div className="min-w-0 flex-1">
          <h2 className="truncate text-[15px] font-bold tracking-tight text-slate-900">{title}</h2>
          {adminMode && <p className="truncate text-xs text-slate-500">{subtitle}</p>}
        </div>
        {!adminMode && (
          <button type="button" onClick={() => setWallpaperPickerOpen((value) => !value)} aria-label="Choisir le fond de la conversation" aria-expanded={wallpaperPickerOpen} className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-slate-500 transition-colors hover:bg-slate-100 active:bg-emerald-50">
            <Palette size={20}/>
          </button>
        )}
        {adminMode && conversation?.status && <span className={'rounded-full px-2.5 py-1 text-[10px] font-semibold ' + (conversation.status === 'closed' ? 'bg-slate-100 text-slate-600' : 'bg-emerald-50 text-emerald-700')}>{conversation.status === 'closed' ? 'Clôturée' : 'Ouverte'}</span>}
        {adminMode && adminHeaderAddon && <div className="flex w-full min-w-0 shrink-0 flex-wrap items-center justify-end gap-2 border-t border-slate-100 pt-2 sm:ml-auto sm:w-auto sm:border-0 sm:pt-0">{adminHeaderAddon}</div>}
        {wallpaperPickerOpen && !adminMode && (
          <div className="pata-wallpaper-picker absolute right-2 top-[calc(100%-2px)] z-30 w-[min(290px,calc(100vw-24px))] rounded-2xl border border-slate-200 bg-white p-3 shadow-xl">
            <div className="mb-2 flex items-center justify-between gap-2">
              <p className="text-xs font-bold text-slate-800">Fond de discussion</p>
              <button type="button" onClick={() => setWallpaperPickerOpen(false)} aria-label="Fermer le choix du fond" className="flex h-8 w-8 items-center justify-center rounded-full text-slate-500 active:bg-slate-100"><X size={16}/></button>
            </div>
            <div className="grid grid-cols-3 gap-2">
              {SUPPORT_WALLPAPERS.map((option) => (
                <button key={option.id} type="button" onClick={() => selectWallpaper(option.id)} aria-pressed={wallpaper === option.id} className={'pata-wallpaper-option rounded-xl border p-1.5 text-left ' + (wallpaper === option.id ? 'is-selected border-[#0b7657]' : 'border-slate-200')}>
                  <span className={'pata-wallpaper-preview pata-chat-wallpaper block h-12 rounded-lg'} data-wallpaper={option.id}/>
                  <span className="mt-1.5 block text-[10px] font-semibold text-slate-700">{option.label}</span>
                </button>
              ))}
            </div>
            <p className="mt-2 text-[10px] leading-4 text-slate-400">Ton choix est conservé sur cet appareil pour cette conversation.</p>
          </div>
        )}
      </header>

      <div ref={scrollRef} data-wallpaper={adminMode ? (conversation?.wallpaper || 'savings') : wallpaper} className="pata-chat-wallpaper min-h-0 flex-1 space-y-4 overflow-y-auto overscroll-contain px-3 py-4 sm:px-5">
        {!conversationId && !adminMode && (
          <div className="pata-chat-welcome mx-auto flex max-w-[90%] flex-col items-center gap-2 py-3 text-center">
            <ChatAvatar src={supportAgent.avatar} name={supportAgent.name} className="h-14 w-14"/>
            <span className="rounded-full border border-emerald-900/10 bg-white/90 px-3 py-1 text-[10px] font-bold tracking-wide text-[#075b43] shadow-sm">SUPPORT PATA</span>
            <div className="pata-chat-bubble pata-chat-bubble-incoming rounded-[20px] rounded-tl-md px-4 py-3 text-left">
              <p className="text-sm font-semibold text-slate-800">Bonjour, bienvenue chez Pata.</p>
              <p className="mt-1 text-[13px] leading-5 text-slate-600">{supportAgent.name} ({supportAgent.role.toLowerCase()}) prend en charge cette discussion. Tu peux lui écrire directement ici.</p>
            </div>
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
          const messageAgent = message.senderRole === 'admin'
            ? SUPPORT_AGENTS.find((agent) => agent.id === message.senderAgentId)
            : null;
          const senderName = messageAgent?.name || message.senderName || (message.senderRole === 'admin' ? supportAgent.name : (conversation?.userName || targetUser?.displayName || 'Utilisateur'));
          const senderPhotoURL = message.senderRole === 'admin'
            ? (messageAgent?.avatar || supportAgent.avatar)
            : (message.senderPhotoURL || userPhotoURL);
          const canDeleteMessage = adminMode || message.senderUid === user?.uid;
          return (
            <div key={message.id} className={'relative flex items-end gap-2 ' + (own ? 'justify-end' : 'justify-start')}>
              {!own && <ChatAvatar src={senderPhotoURL} name={senderName}/>}
              <article
                data-message-id={message.id}
                onPointerDown={(event) => startMessageGesture(event, message.id)}
                onPointerMove={moveMessageGesture}
                onPointerUp={(event) => endMessageGesture(event, message, senderName)}
                onPointerCancel={cancelMessageGesture}
                onContextMenu={(event) => { event.preventDefault(); setMessageActionsId(message.id); }}
                className={'pata-chat-bubble relative max-w-[82%] touch-pan-y select-none rounded-[20px] px-3.5 py-2.5 sm:max-w-[78%] ' + (own ? 'pata-chat-bubble-own rounded-br-md bg-[#dff2e6] text-slate-900' : 'pata-chat-bubble-incoming rounded-bl-md border border-white/80 bg-white text-slate-800')}
              >
                {!own && <p className="mb-1 text-[10px] font-bold text-slate-500">{senderName}</p>}
                {message.isDeleted ? (
                  <p className="py-1 text-[12px] italic text-slate-500">Ce message a été supprimé.</p>
                ) : (
                  <>
                    {message.replyTo && (
                      <div className={'mb-2 rounded-xl border-l-2 px-3 py-2 ' + (own ? 'border-emerald-700 bg-white/65' : 'border-[#0b5c46] bg-[#f2f8f4]')}>
                        <p className="text-[10px] font-bold text-slate-600">{message.replyTo.senderName || 'Message cité'}</p>
                        <p className="mt-0.5 line-clamp-2 break-words text-[11px] leading-4 text-slate-600">{message.replyTo.text || 'Message'}</p>
                      </div>
                    )}
                    {message.text && <p className="whitespace-pre-wrap break-words text-[14px] leading-[1.55]">{message.text}</p>}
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
                  </>
                )}
                <div className="mt-1 flex items-center justify-end gap-1.5 text-[9px] text-slate-400">
                  <span>{formatTime(message.createdAt)}</span>
                  {own && !message.isDeleted && (() => {
                    const status = messageReceipt(message, adminMode);
                    return <><span title={message.notificationSentAt ? 'Notification acceptée par le service de distribution ; le passage au vert confirme la lecture dans la conversation.' : undefined}>{status.label}</span>{status.read || status.delivered ? <CheckCheck size={13} className={status.read ? 'text-[#0b8f61]' : 'text-red-500'}/> : <Check size={13} className="text-slate-400"/>}</>;
                  })()}
                  <button type="button" onClick={() => setMessageActionsId((current) => current === message.id ? '' : message.id)} aria-label="Options du message" aria-expanded={messageActionsId === message.id} className="ml-0.5 flex h-6 w-6 items-center justify-center rounded-full text-slate-400 transition hover:bg-black/5 hover:text-slate-700">
                    <MoreVertical size={13}/>
                  </button>
                </div>
              </article>
              {own && <ChatAvatar src={senderPhotoURL} name={senderName}/>}
              {messageActionsId === message.id && (
                <div className={'absolute bottom-2 z-30 flex min-w-[142px] flex-col overflow-hidden rounded-xl border border-slate-200 bg-white p-1 shadow-xl ' + (own ? 'right-12' : 'left-12')}>
                  <button type="button" onClick={() => { setReplyTo(buildReplyTarget(message, senderName)); setMessageActionsId(''); }} className="flex h-10 items-center gap-2 rounded-lg px-3 text-left text-xs font-semibold text-slate-700 hover:bg-slate-50">
                    <Reply size={15}/> Répondre
                  </button>
                  {canDeleteMessage && !message.isDeleted && (
                    <button type="button" onClick={() => void deleteMessage(message)} disabled={deletingMessageId === message.id} className="flex h-10 items-center gap-2 rounded-lg px-3 text-left text-xs font-semibold text-red-600 hover:bg-red-50 disabled:opacity-50">
                      {deletingMessageId === message.id ? <Loader2 size={15} className="animate-spin"/> : <Trash2 size={15}/>} Supprimer
                    </button>
                  )}
                </div>
              )}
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

      {error && <p role="alert" className="mx-3 my-2 rounded-xl border border-red-100 bg-red-50 px-3 py-2.5 text-xs text-red-700">{error}</p>}
      {uploading && <p className="shrink-0 px-4 py-1 text-[11px] text-slate-500"><Loader2 size={13} className="mr-1 inline animate-spin"/>Préparation de la pièce jointe…</p>}
      {replyTo && (
        <div className="mx-3 flex shrink-0 items-center gap-2 rounded-xl border border-emerald-100 bg-[#f2f8f4] px-3 py-2">
          <Reply size={16} className="shrink-0 text-[#0b684c]"/>
          <div className="min-w-0 flex-1 border-l-2 border-[#0b684c] pl-2">
            <p className="truncate text-[10px] font-bold text-[#0b684c]">Réponse à {replyTo.senderName}</p>
            <p className="truncate text-[11px] text-slate-600">{replyTo.text}</p>
          </div>
          <button type="button" onClick={() => setReplyTo(null)} aria-label="Annuler la réponse" className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-slate-500 hover:bg-white"><X size={15}/></button>
        </div>
      )}
      {adminMode && (
        <div className="relative z-20 shrink-0 border-t border-slate-100 bg-white px-3 pt-2 sm:px-4">
          <div className="flex justify-end">
            <button type="button" onClick={() => rewriteOpen ? setRewriteOpen(false) : openLocalRewrite()} disabled={!text.trim()} aria-expanded={rewriteOpen} className="inline-flex h-8 items-center gap-1.5 rounded-full border border-[#c9e1d0] bg-[#f2f8f4] px-3 text-[11px] font-semibold text-[#0b684c] transition hover:bg-[#e7f3eb] disabled:opacity-40">
              <Sparkles size={14}/> Reformuler
            </button>
          </div>
          {rewriteOpen && (
            <div className="mb-2 rounded-2xl border border-[#c9e1d0] bg-white p-3 shadow-lg">
              <div className="mb-2 flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="text-xs font-bold text-slate-800">Assistant d’écriture Pata</p>
                  <p className="mt-0.5 text-[10px] text-slate-500">Réécriture guidée par les règles du support Pata · sans ajout de délais ni de statuts</p>
                </div>
                <button type="button" onClick={() => setRewriteOpen(false)} aria-label="Fermer l’assistant de reformulation" className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-slate-500 hover:bg-slate-100"><X size={15}/></button>
              </div>
              <div className="grid grid-cols-4 gap-1.5">
                {SUPPORT_REWRITE_OPTIONS.map((option) => (
                  <button key={option.id} type="button" onClick={() => selectRewriteStyle(option.id)} aria-pressed={rewriteStyle === option.id} className={'min-h-8 rounded-lg border px-1.5 py-1 text-[9px] font-semibold transition ' + (rewriteStyle === option.id ? 'border-[#0b7657] bg-[#eff7f1] text-[#075b43]' : 'border-slate-200 text-slate-600 hover:bg-slate-50')}>
                    {option.label}
                  </button>
                ))}
              </div>
              <label className="mt-2 block">
                <span className="mb-1 block text-[10px] font-semibold text-slate-600">Aperçu modifiable avant l’envoi</span>
                <textarea value={rewritePreview} onChange={(event) => setRewritePreview(event.target.value)} rows={3} maxLength={3000} className="w-full resize-y rounded-xl border border-slate-200 bg-slate-50 p-2.5 text-xs leading-5 text-slate-800 outline-none focus:border-[#0b7657]"/>
              </label>
              <div className="mt-2 flex items-center justify-between gap-2">
                <span className="text-[9px] text-slate-400">Le texte original reste dans le brouillon jusqu’à validation.</span>
                <button type="button" onClick={applyLocalRewrite} disabled={!rewritePreview.trim()} className="h-9 shrink-0 rounded-full bg-[#075b43] px-3 text-[10px] font-semibold text-white disabled:opacity-40">Utiliser cette version</button>
              </div>
            </div>
          )}
        </div>
      )}
      <form onSubmit={send} className="pata-chat-composer flex shrink-0 items-end gap-2 border-t border-slate-100 bg-white px-3 py-2.5 sm:px-4">
        <input ref={fileRef} type="file" multiple accept="image/*,.pdf,.doc,.docx,.xls,.xlsx,.csv,.txt" onChange={addFiles} className="sr-only"/>
        <button type="button" onClick={() => fileRef.current?.click()} disabled={uploading || attachments.length >= SUPPORT_ATTACHMENT_MAX_COUNT} aria-label="Joindre un fichier" className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full text-slate-500 transition-colors active:bg-emerald-50 disabled:opacity-40"><Paperclip size={21}/></button>
        <div className="flex min-w-0 flex-1 items-end rounded-[24px] border border-slate-200 bg-slate-50 px-3 py-1.5 focus-within:border-[#0b5c46] focus-within:bg-white">
          <textarea ref={messageInputRef} value={text} onChange={(event) => setText(event.target.value)} onKeyDown={(event) => { if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); void send(event); } }} rows={1} maxLength={3000} placeholder="Écris un message…" className="max-h-32 min-h-9 flex-1 resize-none bg-transparent py-2 text-base leading-5 text-slate-900 outline-none placeholder:text-slate-400"/>
          {attachments.length > 0 && <span className="mb-1 ml-2 shrink-0 rounded-full bg-emerald-50 px-2 py-1 text-[10px] font-semibold text-emerald-800">{attachments.length}</span>}
        </div>
        <button type="submit" disabled={sending || uploading || (!text.trim() && !attachments.length)} aria-label="Envoyer le message" className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full bg-[#075b43] text-white shadow-sm transition-transform active:scale-95 disabled:opacity-40">{sending ? <Loader2 size={19} className="animate-spin"/> : <Send size={19}/>}</button>
      </form>
    </section>
  );
}
