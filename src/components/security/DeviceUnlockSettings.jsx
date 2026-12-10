'use client';

import { useCallback, useEffect, useState } from 'react';
import { Capacitor, registerPlugin } from '@capacitor/core';
import { Fingerprint, ShieldCheck, Smartphone } from 'lucide-react';

const PataSecurity = registerPlugin('PataSecurity');

export function DeviceUnlockSettings() {
  const [state, setState] = useState({ available: false, enabled: false, loading: true, saving: false, error: '' });

  const refresh = useCallback(async () => {
    if (Capacitor.getPlatform() !== 'android') {
      setState((current) => ({ ...current, loading: false }));
      return;
    }
    setState((current) => ({ ...current, loading: true, error: '' }));
    try {
      const result = await PataSecurity.getStatus();
      setState({ available: result.available === true, enabled: result.enabled === true, loading: false, saving: false, error: '' });
    } catch (error) {
      setState((current) => ({ ...current, loading: false, error: error?.message || 'Impossible de vérifier la sécurité de cet appareil.' }));
    }
  }, []);

  useEffect(() => {
    void refresh();
    const onRefresh = () => void refresh();
    window.addEventListener('pata:native-lock-updated', onRefresh);
    return () => window.removeEventListener('pata:native-lock-updated', onRefresh);
  }, [refresh]);

  const toggle = async () => {
    if (state.loading || state.saving || !state.available) return;
    const next = !state.enabled;
    setState((current) => ({ ...current, saving: true, error: '' }));
    try {
      const result = await PataSecurity.setEnabled({ enabled: next });
      setState({ available: result.available === true, enabled: result.enabled === true, loading: false, saving: false, error: '' });
      window.dispatchEvent(new Event('pata:native-lock-updated'));
    } catch (error) {
      setState((current) => ({ ...current, saving: false, error: error?.message || 'Impossible de modifier le verrouillage de Pata.' }));
    }
  };

  if (Capacitor.getPlatform() !== 'android') {
    return (
      <section className="rounded-2xl border border-slate-200 bg-white p-4">
        <div className="flex items-start gap-3">
          <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-[#edf5f0] text-[#0b5c46]">
            <Fingerprint size={20}/>
          </span>
          <div className="min-w-0 flex-1">
            <h3 className="text-sm font-bold text-slate-900">Verrouillage biométrique</h3>
            <p className="mt-1 text-xs leading-5 text-slate-500">
              L’empreinte digitale et le code de verrouillage du téléphone sont disponibles dans l’application Android installée. Sur le site et la PWA, le code secret à 4 chiffres ci-dessous protège ton espace et se redemande après 10 minutes en arrière-plan.
            </p>
            <a href="/telecharger" className="mt-3 inline-flex min-h-9 items-center rounded-lg border border-slate-200 px-3 text-xs font-semibold text-slate-700 transition hover:bg-slate-50">
              Découvrir l’application Android
            </a>
          </div>
        </div>
      </section>
    );
  }

  return (
    <section className="rounded-2xl border border-slate-200 bg-white p-4">
      <div className="flex items-start gap-3">
        <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-[#edf5f0] text-[#0b5c46] dark:bg-[#173329] dark:text-emerald-300">
          <Fingerprint size={20}/>
        </span>
        <div className="min-w-0 flex-1">
          <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100">Déverrouillage avec le téléphone</h3>
          <p className="mt-1 text-xs leading-5 text-slate-500 dark:text-slate-400">
            Utilise l’empreinte digitale ou le verrouillage sécurisé de ton Android. Pour désactiver cette protection, Android te demandera de confirmer avec ton empreinte ou le code de ton téléphone. Pata la redemandera après 10 minutes en arrière-plan.
          </p>
        </div>
      </div>
      <div className="mt-3 flex items-center justify-between gap-3 rounded-xl bg-slate-50 px-3 py-3 dark:bg-[#101b15]">
        <div className="min-w-0">
          <p className="text-xs font-semibold text-slate-800 dark:text-slate-100">{state.enabled ? 'Protection du téléphone activée' : 'Protection du téléphone désactivée'}</p>
          <p className="mt-1 text-[10px] leading-4 text-slate-500 dark:text-slate-400">
            {state.loading ? 'Vérification de l’appareil…' : state.available ? 'Empreinte, reconnaissance biométrique forte ou code Android.' : 'Configure d’abord un verrouillage d’écran dans les paramètres Android.'}
          </p>
        </div>
        <button type="button" onClick={toggle} disabled={state.loading || state.saving || !state.available} aria-pressed={state.enabled}
          className={state.enabled
            ? 'shrink-0 rounded-full bg-emerald-700 px-3.5 py-2 text-[11px] font-bold text-white transition disabled:opacity-50'
            : 'shrink-0 rounded-full border border-slate-300 bg-white px-3.5 py-2 text-[11px] font-bold text-slate-700 transition disabled:opacity-50 dark:border-slate-600 dark:bg-[#18251f] dark:text-slate-200'}>
          {state.saving ? 'Enregistrement…' : state.enabled ? 'Désactiver' : 'Activer'}
        </button>
      </div>
      {state.enabled && (
        <p className="mt-3 flex items-start gap-2 text-[11px] leading-5 text-emerald-800 dark:text-emerald-300">
          <ShieldCheck size={14} className="mt-0.5 shrink-0"/>
          <span>Ce mode remplace la saisie du PIN à l’ouverture après délai. Pour le désactiver, confirme avec ton empreinte ou le code écran Android. Ton PIN reste conservé séparément.</span>
        </p>
      )}
      {!state.available && !state.loading && (
        <p className="mt-2 flex items-start gap-2 text-[11px] leading-5 text-slate-500 dark:text-slate-400">
          <Smartphone size={14} className="mt-0.5 shrink-0"/>
          <span>Le verrouillage natif nécessite un code, un schéma, un mot de passe ou une biométrie configurée sur le téléphone.</span>
        </p>
      )}
      {state.error && <p role="alert" className="mt-2 text-xs text-red-600">{state.error}</p>}
    </section>
  );
}
