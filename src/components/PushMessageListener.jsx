'use client';

import { useEffect } from 'react';
import { Capacitor } from '@capacitor/core';
import { getMessaging, isSupported, onMessage } from 'firebase/messaging';
import app from '@/lib/firebase/client';
import { useAuth } from '@/hooks/useAuth';

export function PushMessageListener() {
  const { user } = useAuth();

  useEffect(() => {
    let active = true;
    let unsubscribe = null;

    const start = async () => {
      try {
        if (Capacitor.isNativePlatform() || !user || typeof window === 'undefined' || !('Notification' in window)) return;
        if (Notification.permission !== 'granted' || !(await isSupported())) return;
        const messaging = getMessaging(app);
        unsubscribe = onMessage(messaging, (payload) => {
          if (!active || Notification.permission !== 'granted') return;
          const title = payload.data?.title || payload.notification?.title || 'Pata';
          const image = payload.data?.imageUrl || payload.notification?.imageUrl || payload.notification?.image;
          const options = {
            body: payload.data?.body || payload.notification?.body || 'Ouvre Pata pour consulter ton suivi.',
            icon: '/pata-notification.svg',
            badge: '/pata-notification-badge.svg',
            ...(typeof image === 'string' && image.startsWith('https://') ? { image } : {}),
            tag: payload.data?.tag || 'pata-foreground',
            renotify: false,
            data: { url: payload.data?.url || '/dashboard', ...(payload.data?.conversationId ? { conversationId: payload.data.conversationId } : {}) },
            ...(payload.data?.source === 'support_chat' && payload.data?.conversationId ? { actions: [{ action: 'reply', title: 'Répondre' }] } : {}),
          };
          void (async () => {
            try {
              const registration = await navigator.serviceWorker.getRegistration('/');
              if (registration?.active && typeof registration.showNotification === 'function') {
                await registration.showNotification(title, options);
              } else if (Notification.permission === 'granted') {
                new Notification(title, options);
              }
            } catch (error) {
              console.warn('[PATA PUSH FOREGROUND]', error?.message || error);
            }
          })();
        });
      } catch (error) {
        console.warn('[PATA PUSH LISTENER]', error?.message || error);
      }
    };

    start();
    return () => {
      active = false;
      if (unsubscribe) unsubscribe();
    };
  }, [user]);

  return null;
}
