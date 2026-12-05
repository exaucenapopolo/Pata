'use client';

import { createContext, useContext, useEffect, useState } from 'react';
import { Capacitor } from '@capacitor/core';
import {
  onAuthStateChanged,
  signInWithEmailAndPassword,
  createUserWithEmailAndPassword,
  signOut,
  GoogleAuthProvider,
  signInWithPopup,
  signInWithCredential,
} from 'firebase/auth';
import { auth } from '@/lib/firebase/client';
import { getOrCreatePataDeviceId, getPataDeviceLabel, getPataDeviceStorageKey } from '@/lib/security/deviceSession.mjs';

const AuthContext = createContext({ user: null, loading: true });

// Codes d'erreur "popup fermée par l'utilisateur" : ce ne sont pas de vrais échecs,
// l'utilisateur a simplement annulé. On ne doit pas afficher d'erreur.
const POPUP_DISMISSED_CODES = new Set([
  'auth/popup-closed-by-user',
  'auth/cancelled-popup-request',
  'auth/user-cancelled',
]);

const googleProvider = new GoogleAuthProvider();
googleProvider.setCustomParameters({ prompt: 'select_account' });

export function AuthProvider({ children }) {
  const [user, setUser] = useState(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let currentUser = null;
    let currentDeviceId = '';
    let heartbeatTimer = null;
    let heartbeatBusy = false;

    const stopHeartbeat = () => {
      if (heartbeatTimer) window.clearInterval(heartbeatTimer);
      heartbeatTimer = null;
      heartbeatBusy = false;
    };

    const sendDeviceHeartbeat = async (targetUser, deviceId, initialLogin = false) => {
      if (!targetUser || !deviceId || heartbeatBusy || auth.currentUser?.uid !== targetUser.uid) return;
      heartbeatBusy = true;
      try {
        const token = await targetUser.getIdToken();
        const response = await fetch('/api/security/devices/heartbeat', {
          method: 'POST',
          headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            deviceId,
            platform: Capacitor.isNativePlatform() ? Capacitor.getPlatform() : 'web',
            deviceName: getPataDeviceLabel(),
            initialLogin,
          }),
          cache: 'no-store',
        });
        const result = await response.json().catch(() => ({}));
        if (!response.ok || !result.success) throw new Error(result.error || 'Vérification de session indisponible.');
        if (result.revoked === true && auth.currentUser?.uid === targetUser.uid) {
          try { window.localStorage.removeItem(getPataDeviceStorageKey(targetUser.uid)); } catch { /* stockage local indisponible */ }
          if (Capacitor.isNativePlatform()) {
            try {
              const { PataQuickCapture } = await import('@/lib/quickCapture/nativePlugin');
              await PataQuickCapture.clearAuthSession();
            } catch (nativeError) {
              console.warn('La session native révoquée n’a pas pu être effacée :', nativeError?.message);
            }
          }
          await signOut(auth);
          window.location.replace('/login?reason=device-disconnected');
        }
      } catch (error) {
        console.warn('Session appareil Pata non actualisée :', error?.message || error);
      } finally {
        heartbeatBusy = false;
      }
    };

    const syncProfileActivity = async (targetUser) => {
      try {
        const token = await targetUser.getIdToken();
        const platform = Capacitor.isNativePlatform() ? Capacitor.getPlatform() : 'web';
        const passwordLoginEnabled = Array.isArray(targetUser.providerData)
          && targetUser.providerData.some((provider) => provider.providerId === 'password');
        await fetch('/api/profile/activity', {
          method: 'POST',
          headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
          body: JSON.stringify({ platform, passwordLoginEnabled }),
        });
      } catch (error) {
        console.warn('Activité du compte non synchronisée :', error?.message);
      }
    };

    const unsubscribe = onAuthStateChanged(auth, (nextUser) => {
      stopHeartbeat();
      currentUser = nextUser;
      setUser(nextUser);
      setLoading(false);
      if (!nextUser) {
        currentDeviceId = '';
        return;
      }
      currentDeviceId = getOrCreatePataDeviceId(nextUser.uid);
      void syncProfileActivity(nextUser);
      void sendDeviceHeartbeat(nextUser, currentDeviceId, true);
      heartbeatTimer = window.setInterval(() => {
        if (currentUser?.uid === nextUser.uid && document.visibilityState === 'visible') {
          void sendDeviceHeartbeat(nextUser, currentDeviceId, false);
        }
      }, 90_000);
    });

    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible' && currentUser && currentDeviceId) {
        void sendDeviceHeartbeat(currentUser, currentDeviceId, false);
      }
    };
    document.addEventListener('visibilitychange', onVisibilityChange);

    return () => {
      stopHeartbeat();
      document.removeEventListener('visibilitychange', onVisibilityChange);
      unsubscribe();
    };
  }, []);

  const login = (email, password) =>
    signInWithEmailAndPassword(auth, email, password);

  const register = (email, password) =>
    createUserWithEmailAndPassword(auth, email, password);

  const loginWithGoogle = async () => {
    try {
      if (Capacitor.isNativePlatform()) {
        // Ouvrir Google dans l'interface Android native, puis reprendre la
        // session dans Firebase JS pour garder le même compte et les mêmes données.
        const { FirebaseAuthentication } = await import('@capacitor-firebase/authentication');
        const nativeResult = await FirebaseAuthentication.signInWithGoogle({ skipNativeAuth: true });
        const idToken = nativeResult?.credential?.idToken;
        if (!idToken) throw new Error('Google n’a pas pu confirmer la connexion. Réessaie.');
        const googleCredential = GoogleAuthProvider.credential(idToken);
        const result = await signInWithCredential(auth, googleCredential);
        return result.user;
      }
      // Le site et la PWA conservent leur parcours de connexion actuel.
      const result = await signInWithPopup(auth, googleProvider);
      return result.user;
    } catch (err) {
      if (POPUP_DISMISSED_CODES.has(err.code)) return null;
      if (err.code === 'auth/popup-blocked') {
        const e = new Error('Le navigateur a bloqué la fenêtre Google. Autorise les fenêtres de connexion, puis réessaie.');
        e.code = err.code; throw e;
      }
      if (err.code === 'auth/unauthorized-domain') {
        const e = new Error('La connexion Google n’est pas autorisée pour cette adresse. Réessaie depuis le site Pata.');
        e.code = err.code; throw e;
      }
      if (err.code === 'auth/account-exists-with-different-credential') {
        const e = new Error('Un compte existe déjà avec cet email. Utilise la méthode de connexion déjà associée à ce compte.');
        e.code = err.code; throw e;
      }
      if (Capacitor.isNativePlatform()) {
        const e = new Error('La connexion Google sur cet appareil n’est pas encore configurée. Utilise temporairement ton adresse e-mail et ton mot de passe, ou connecte-toi sur le site Pata.');
        e.code = err.code || 'auth/native-google-failed'; throw e;
      }
      throw err;
    }
  };

  const logout = async () => {
    try {
      const currentUser = auth.currentUser;
      const uid = currentUser?.uid;
      if (currentUser && uid) {
        const deviceId = getOrCreatePataDeviceId(uid);
        const token = await currentUser.getIdToken();
        await fetch('/api/security/devices/logout', {
          method: 'POST',
          headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
          body: JSON.stringify({ deviceId }),
        });
      }
      if (uid && typeof window !== 'undefined') window.localStorage.removeItem('pata-pin-last-background:' + uid);
    } catch { /* sessionStorage peut être indisponible */ }
    if (Capacitor.isNativePlatform()) {
      try {
        const { PataQuickCapture } = await import('@/lib/quickCapture/nativePlugin');
        await PataQuickCapture.clearAuthSession();
      } catch (error) {
        console.warn('La session native de saisie rapide n’a pas pu être effacée :', error?.message);
      }
    }
    return signOut(auth);
  };

  return (
    <AuthContext.Provider
      value={{ user, loading, login, register, loginWithGoogle, logout }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export const useAuthContext = () => useContext(AuthContext);
