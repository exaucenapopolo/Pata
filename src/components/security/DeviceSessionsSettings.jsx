'use client';

import { useCallback, useEffect, useState } from 'react';
import { CheckCircle2, Clock3, Loader2, MonitorSmartphone, RefreshCw, ShieldAlert, Smartphone, XCircle } from 'lucide-react';
import { useAuth } from '@/hooks/useAuth';
import { getOrCreatePataDeviceId } from '@/lib/security/deviceSession.mjs';

function formatLastSeen(value) {
  if (!value) return 'Date inconnue';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return 'Date inconnue';
  return date.toLocaleString('fr-FR', { dateStyle: 'medium', timeStyle: 'short' });
}

function platformLabel(platform) {
  return platform === 'android' ? 'Application Android'
    : platform === 'ios' ? 'Application iOS' : 'Site web / PWA';
}

export function DeviceSessionsSettings() {
  const { user, logout } = useAuth();
  const [devices, setDevices] = useState([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [busyId, setBusyId] = useState('');
  const [message, setMessage] = useState('');

  const refresh = useCallback(async (silent = false) => {
    if (!user) {
      setDevices([]);
      setLoading(false);
      return;
    }
    if (!silent) setRefreshing(true);
    try {
      const currentDeviceId = getOrCreatePataDeviceId(user.uid);
      const token = await user.getIdToken();
      const response = await fetch('/api/security/devices/list?currentDeviceId=' + encodeURIComponent(currentDeviceId), {
        headers: { Authorization: 'Bearer ' + token },
        cache: 'no-store',
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok || !result.success || !Array.isArray(result.devices)) {
        throw new Error(result.error || 'Impossible de charger les appareils connectés.');
      }
      setDevices(result.devices);
      setMessage('');
    } catch (error) {
      setMessage(error.message || 'Impossible de vérifier les appareils connectés.');
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [user]);

  useEffect(() => {
    void refresh();
    const timer = window.setInterval(() => void refresh(true), 60_000);
    return () => window.clearInterval(timer);
  }, [refresh]);

  const disconnect = async (device) => {
    if (!user || !device?.deviceId || busyId) return;
    const current = device.isCurrentDevice === true;
    const confirmed = window.confirm(current
      ? 'Déconnecter cet appareil ? Tu vas quitter Pata sur cet appareil.'
      : 'Déconnecter « ' + (device.deviceName || 'cet appareil') + ' » de ton compte Pata ?');
    if (!confirmed) return;

    setBusyId(device.deviceId);
    setMessage('');
    try {
      const token = await user.getIdToken();
      const response = await fetch('/api/security/devices/revoke', {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
        body: JSON.stringify({ deviceId: device.deviceId }),
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok || !result.success) throw new Error(result.error || 'La déconnexion de cet appareil a échoué.');
      if (current) {
        await logout();
        window.location.assign('/login');
        return;
      }
      setMessage('Appareil déconnecté. S’il est hors ligne, la déconnexion sera appliquée dès sa prochaine connexion à Pata.');
      await refresh(true);
    } catch (error) {
      setMessage(error.message || 'Impossible de déconnecter cet appareil.');
    } finally {
      setBusyId('');
    }
  };

  return (
    <div className="space-y-3">
      <div className="flex items-start justify-between gap-3">
        <div>
          <p className="text-sm font-semibold text-slate-800">Appareils associés à ton compte</p>
          <p className="mt-1 text-xs leading-5 text-slate-500">Retrouve les téléphones et navigateurs qui ont ouvert ton compte Pata.</p>
        </div>
        <button type="button" onClick={() => void refresh()} disabled={refreshing} aria-label="Actualiser les appareils" className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-slate-200 text-slate-600 hover:bg-slate-50 disabled:opacity-50">
          {refreshing ? <Loader2 size={16} className="animate-spin"/> : <RefreshCw size={16}/>}
        </button>
      </div>

      {loading ? (
        <div className="flex items-center gap-2 py-6 text-xs text-slate-500"><Loader2 size={16} className="animate-spin"/> Chargement des appareils…</div>
      ) : devices.length === 0 ? (
        <div className="rounded-xl border border-slate-200 bg-slate-50 p-4 text-xs leading-5 text-slate-600">Aucun appareil n’est encore enregistré. Cet appareil sera ajouté automatiquement à ta prochaine vérification de session.</div>
      ) : (
        <div className="space-y-2">
          {devices.map((device) => {
            const online = device.isOnline === true && device.isRevoked !== true;
            const revoked = device.isRevoked === true;
            const current = device.isCurrentDevice === true;
            const Icon = device.platform === 'web' ? MonitorSmartphone : Smartphone;
            return (
              <article key={device.deviceId} className="rounded-xl border border-slate-200 bg-white p-3.5">
                <div className="flex items-start gap-3">
                  <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-slate-100 text-slate-600"><Icon size={19}/></div>
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <p className="truncate text-sm font-semibold text-slate-800">{device.deviceName || 'Appareil inconnu'}</p>
                      {current && <span className="rounded-full bg-emerald-50 px-2 py-0.5 text-[10px] font-semibold text-emerald-700">Cet appareil</span>}
                    </div>
                    <p className="mt-0.5 text-[11px] text-slate-500">{platformLabel(device.platform)}</p>
                    <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px]">
                      <span className={'inline-flex items-center gap-1 font-semibold ' + (revoked ? 'text-red-700' : online ? 'text-emerald-700' : 'text-slate-500')}>
                        {revoked ? <XCircle size={13}/> : online ? <CheckCircle2 size={13}/> : <Clock3 size={13}/>}
                        {revoked ? 'Déconnecté par toi' : online ? 'En ligne' : 'Hors ligne'}
                      </span>
                      <span className="text-slate-500">Dernière activité : {formatLastSeen(device.lastSeenAt)}</span>
                    </div>
                  </div>
                  {!revoked && (
                    <button type="button" onClick={() => void disconnect(device)} disabled={busyId === device.deviceId} className="shrink-0 rounded-lg border border-red-200 px-2.5 py-2 text-[11px] font-semibold text-red-700 hover:bg-red-50 disabled:opacity-50">
                      {busyId === device.deviceId ? <Loader2 size={14} className="animate-spin"/> : 'Déconnecter'}
                    </button>
                  )}
                </div>
              </article>
            );
          })}
        </div>
      )}

      {message && <p role="status" className="rounded-lg bg-slate-50 p-3 text-xs leading-5 text-slate-600">{message}</p>}
      <div className="flex items-start gap-2 rounded-xl border border-amber-200 bg-amber-50 p-3 text-[11px] leading-5 text-amber-900">
        <ShieldAlert size={15} className="mt-0.5 shrink-0"/>
        <p>Un appareil hors ligne sera déconnecté lorsqu’il rouvrira Pata et vérifiera sa session. Le statut « En ligne » correspond à une activité récente dans l’application.</p>
      </div>
    </div>
  );
}
