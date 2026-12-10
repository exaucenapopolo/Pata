'use client';

import { useCallback, useEffect, useState } from 'react';
import { LockKeyhole, ShieldCheck, Mail } from 'lucide-react';
import { PinPad } from '@/components/security/PinPad';
import { useAuth } from '@/hooks/useAuth';
import { useLanguage } from '@/context/LanguageContext';

async function call(user, path, body) {
  const token = await user.getIdToken();
  const response = await fetch('/api/' + path, {
    method: body ? 'POST' : 'GET',
    headers: { Authorization: 'Bearer ' + token, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || !data.success) throw new Error(data.error || 'Une erreur est survenue.');
  return data;
}

export function PinSecuritySettings() {
  const { user } = useAuth();
  const { language } = useLanguage();
  const isEnglish = language === 'en';
  const [enabled, setEnabled] = useState(false);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [currentPin, setCurrentPin] = useState('');
  const [disablePin, setDisablePin] = useState('');
  const [disableMode, setDisableMode] = useState(false);
  const [pin, setPin] = useState('');
  const [confirmPin, setConfirmPin] = useState('');
  const [resetSent, setResetSent] = useState(false);
  const [code, setCode] = useState('');

  const refresh = useCallback(async () => {
    if (!user) { setLoading(false); return; }
    setLoading(true);
    try {
      const data = await call(user, 'security/pin/status');
      setEnabled(data.enabled === true);
    } catch (err) {
      setError(isEnglish ? 'Could not verify the passcode.' : (err.message || 'Impossible de vérifier le code secret.'));
    } finally {
      setLoading(false);
    }
  }, [user, isEnglish]);

  useEffect(() => { void refresh(); }, [refresh]);

  const savePin = async (event) => {
    event.preventDefault();
    setError('');
    setMessage('');
    if (pin.length !== 4 || pin !== confirmPin) {
      setError(isEnglish ? 'Both passcodes must contain the same 4 digits.' : 'Les deux codes doivent contenir les mêmes 4 chiffres.');
      return;
    }
    if (enabled && currentPin.length !== 4) {
      setError(isEnglish ? 'Enter your current passcode.' : 'Saisis ton code PIN actuel.');
      return;
    }
    setSaving(true);
    try {
      await call(user, 'security/pin/set', { pin, currentPin });
      setEnabled(true);
      setPin('');
      setConfirmPin('');
      setCurrentPin('');
      window.dispatchEvent(new Event('pata:pin-updated'));
      try { localStorage.removeItem('pata-pin-last-background:' + user.uid); } catch { /* stockage local indisponible */ }
      setMessage(isEnglish ? 'Your passcode has been saved.' : 'Ton code PIN est enregistré.');
    } catch (err) {
      setError(err.message);
    } finally {
      setSaving(false);
    }
  };

  const disablePinProtection = async () => {
    if (disablePin.length !== 4 || saving) {
      setError(isEnglish ? 'Enter your current 4-digit passcode.' : 'Saisis ton code PIN actuel à 4 chiffres.');
      return;
    }
    setSaving(true);
    setError('');
    setMessage('');
    try {
      await call(user, 'security/pin/disable', { currentPin: disablePin });
      setEnabled(false);
      setDisableMode(false);
      setDisablePin('');
      setCurrentPin('');
      setPin('');
      setConfirmPin('');
      setResetSent(false);
      setCode('');
      try { localStorage.removeItem('pata-pin-last-background:' + user.uid); } catch { /* stockage local indisponible */ }
      window.dispatchEvent(new Event('pata:pin-updated'));
      setMessage(isEnglish ? 'Passcode protection has been disabled.' : 'La protection par code PIN est désactivée.');
    } catch (err) {
      setError(err.message || (isEnglish ? 'Could not disable the passcode.' : 'Impossible de désactiver le code PIN.'));
      setDisablePin('');
    } finally {
      setSaving(false);
    }
  };

  const requestReset = async () => {
    setSaving(true);
    setError('');
    setMessage('');
    try {
      const data = await call(user, 'security/pin/reset/request', {});
      setResetSent(true);
      setMessage('Un code a été envoyé à ' + (data.maskedEmail || 'ton adresse e-mail') + '. Il expire dans 15 minutes.');
    } catch (err) {
      setError(err.message);
    } finally {
      setSaving(false);
    }
  };

  const confirmReset = async (event) => {
    event.preventDefault();
    setSaving(true);
    setError('');
    setMessage('');
    if (code.length !== 6 || pin.length !== 4 || pin !== confirmPin) {
      setError(isEnglish ? 'Check the 6-digit code and both new passcode entries.' : 'Vérifie le code à 6 chiffres et les deux nouveaux codes PIN.');
      setSaving(false);
      return;
    }
    try {
      await call(user, 'security/pin/reset/confirm', { code, pin });
      setEnabled(true);
      setCode('');
      setPin('');
      setConfirmPin('');
      setCurrentPin('');
      setResetSent(false);
      window.dispatchEvent(new Event('pata:pin-updated'));
      try { localStorage.removeItem('pata-pin-last-background:' + user.uid); } catch { /* stockage local indisponible */ }
      setMessage(isEnglish ? 'Your new passcode has been saved.' : 'Ton nouveau code PIN est enregistré.');
    } catch (err) {
      setError(err.message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <section className="space-y-4 py-1">
      <div className="flex items-start gap-3">
        <span className="mt-0.5 text-brand-700"><LockKeyhole size={19}/></span>
        <div>
          <h3 className="text-sm font-bold text-slate-900">Code PIN à 4 chiffres</h3>
          <p className="mt-1 text-xs leading-5 text-slate-500">Pata demande ce code lorsque tu reviens dans l’application après 10 minutes en arrière-plan.</p>
          <p className="mt-2 flex items-center gap-1.5 text-[11px] font-semibold text-slate-600">
            {loading ? 'Vérification…' : enabled ? <><ShieldCheck size={14} className="text-brand-700"/> Protection activée</> : 'Protection désactivée'}
          </p>
        </div>
      </div>

      {loading ? <p className="text-xs text-slate-400">Vérification de la protection…</p> : (
        <>
          {enabled && disableMode ? (
            <div className="space-y-3 border-t border-slate-200/80 pt-4">
              <p className="text-xs leading-5 text-slate-600">Pour désactiver définitivement le verrouillage par PIN, confirme une dernière fois avec ton code actuel.</p>
              <PinPad value={disablePin} onChange={setDisablePin} label="Confirme ton code PIN actuel" disabled={saving}/>
              <div className="flex flex-wrap gap-2">
                <button type="button" onClick={disablePinProtection} disabled={saving || disablePin.length !== 4} className="min-h-10 rounded-lg bg-slate-900 px-4 text-xs font-bold text-white transition hover:bg-slate-800 disabled:opacity-50">{saving ? 'Vérification…' : 'Confirmer et désactiver'}</button>
                <button type="button" onClick={() => { setDisableMode(false); setDisablePin(''); setError(''); setMessage(''); }} disabled={saving} className="min-h-10 rounded-lg px-3 text-xs font-semibold text-slate-500">Annuler</button>
              </div>
            </div>
          ) : (
            <form onSubmit={resetSent ? confirmReset : savePin} className="space-y-3 border-t border-slate-200/80 pt-4">
              {enabled && !resetSent && <PinPad value={currentPin} onChange={setCurrentPin} label="Code PIN actuel" disabled={saving}/>}
              {resetSent && <input type="text" inputMode="numeric" autoComplete="off" autoCorrect="off" spellCheck={false} maxLength={6} value={code} onChange={(event) => setCode(event.target.value.replace(/\D/g, '').slice(0, 6))} placeholder="Code reçu par e-mail" className="h-11 w-full rounded-xl border border-slate-200 bg-white/75 px-3 text-center tracking-[.3em] outline-none focus:border-brand-500"/>}
              <div className="grid gap-4 sm:grid-cols-2">
                <PinPad value={pin} onChange={setPin} label={resetSent ? 'Nouveau PIN' : enabled ? 'Nouveau PIN' : 'Choisir un PIN'} disabled={saving}/>
                <PinPad value={confirmPin} onChange={setConfirmPin} label="Confirmer le PIN" disabled={saving}/>
              </div>
              <div className="flex flex-wrap gap-2">
                <button disabled={saving || pin.length !== 4 || confirmPin.length !== 4 || (enabled && !resetSent && currentPin.length !== 4) || (resetSent && code.length !== 6)} className="min-h-10 rounded-lg bg-brand-700 px-4 text-xs font-bold text-white transition hover:bg-brand-800 disabled:opacity-50">
                  {saving ? 'Enregistrement…' : enabled ? 'Enregistrer le nouveau PIN' : 'Activer mon code PIN'}
                </button>
                {enabled && !resetSent && <button type="button" onClick={() => { setDisableMode(true); setDisablePin(''); setError(''); setMessage(''); }} disabled={saving} className="min-h-10 rounded-lg border border-slate-200 px-3 text-xs font-semibold text-slate-600 transition hover:bg-slate-50">Désactiver le PIN</button>}
                {enabled && !resetSent && <button type="button" onClick={requestReset} disabled={saving} className="inline-flex min-h-10 items-center gap-2 px-2 text-xs font-semibold text-slate-500 disabled:opacity-50"><Mail size={14}/> Code oublié ?</button>}
                {resetSent && <button type="button" onClick={() => { setResetSent(false); setCode(''); setError(''); setMessage(''); }} className="min-h-10 px-2 text-xs font-semibold text-slate-500">Annuler</button>}
              </div>
            </form>
          )}
        </>
      )}

      {message && <p role="status" className="text-xs leading-5 text-slate-600">{message}</p>}
      {error && <p role="alert" className="text-xs leading-5 text-red-700">{error}</p>}
    </section>
  );
}
