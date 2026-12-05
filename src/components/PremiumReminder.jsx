'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { Capacitor } from '@capacitor/core';
import { ArrowRight, BellRing, Check, Crown, Smartphone, Wallet, Sparkles } from 'lucide-react';
import { Modal } from '@/components/ui/Modal';
import { useAuth } from '@/hooks/useAuth';
import { useProfile } from '@/hooks/useProfile';
import { isPremiumActive, shouldShowPremiumReminder } from '@/lib/premiumReminderPolicy';

const DISPLAY_DELAY_MS = 12000;

export function PremiumReminder() {
  const { user } = useAuth();
  const { profile, loading } = useProfile();
  const pathname = usePathname();
  const [open, setOpen] = useState(false);
  const [reminderType, setReminderType] = useState('premium');

  useEffect(() => {
    if (loading || !user?.uid || !profile) { setOpen(false); return undefined; }
    if (pathname === '/premium' || pathname.startsWith('/premium/')) { setOpen(false); return undefined; }
    const premiumActive = isPremiumActive(profile.premiumUntil);
    let nextReminderType = 'premium';
    if (premiumActive) {
      const androidBrowser = typeof window !== 'undefined' && /android/i.test(window.navigator.userAgent || '');
      if (Capacitor.isNativePlatform() || !androidBrowser) { setOpen(false); return undefined; }
      nextReminderType = 'install';
    }

    const storageKey = (nextReminderType === 'install' ? 'pata-premium-app-reminder-last-shown:' : 'pata-premium-reminder-last-shown:') + user.uid;
    let lastShown = null;
    try { lastShown = window.localStorage.getItem(storageKey); } catch { /* Stockage facultatif. */ }
    if (!shouldShowPremiumReminder(lastShown)) { setOpen(false); return undefined; }

    const timer = window.setTimeout(() => {
      try { window.localStorage.setItem(storageKey, String(Date.now())); } catch { /* Stockage facultatif. */ }
      setReminderType(nextReminderType);
      setOpen(true);
    }, DISPLAY_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [loading, user?.uid, profile, pathname]);

  if (!open) return null;
  const installReminder = reminderType === 'install';
  const benefits = installReminder
    ? [
        { icon: BellRing, text: 'Détection des opérations Mobile Money après autorisation' },
        { icon: Smartphone, text: 'Saisie rapide et widget Android' },
      ]
    : [
        { icon: Wallet, text: 'Plus de capacité pour tes revenus, dépenses et budgets' },
        { icon: Sparkles, text: 'Un accès élargi aux analyses et à l’assistante Mč' },
      ];

  return (
    <Modal open={open} onClose={() => setOpen(false)} title={installReminder ? 'Application Android Pata' : 'Découvrir Premium'} className="max-w-md">
      <div className="space-y-4">
        <div className="flex items-start gap-3">
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-slate-100 text-slate-700 dark:bg-[#203229] dark:text-emerald-200">
            {installReminder ? <Smartphone size={19}/> : <Crown size={19}/>}
          </span>
          <div className="min-w-0">
            <p className="text-[14px] font-bold leading-5 text-slate-900 dark:text-white">
              {installReminder ? 'Ton accès Premium est actif.' : 'Continue à développer ton suivi financier.'}
            </p>
            <p className="mt-1 text-[12px] leading-5 text-slate-600 dark:text-slate-300">
              {installReminder
                ? 'Installe Pata sur Android pour utiliser les fonctions conçues pour ton téléphone.'
                : 'Pata Premium ajoute des capacités sans retirer les fonctions essentielles de la version gratuite.'}
            </p>
          </div>
        </div>
        <div className="divide-y divide-slate-100 border-y border-slate-100 dark:divide-slate-800 dark:border-slate-800">
          {benefits.map(({ icon: Icon, text }) => (
            <div key={text} className="flex items-center gap-3 py-3">
              <Icon size={16} className="shrink-0 text-slate-500 dark:text-slate-400"/>
              <p className="text-[12px] leading-5 text-slate-700 dark:text-slate-200">{text}</p>
              <Check size={15} className="ml-auto shrink-0 text-emerald-700 dark:text-emerald-300"/>
            </div>
          ))}
        </div>
        {!installReminder && <p className="text-[12px] font-semibold text-slate-800 dark:text-slate-100">À partir de 2 500 FCFA / mois</p>}
        <div className="flex items-center gap-2 pt-1">
          <button type="button" onClick={() => setOpen(false)} className="min-h-11 flex-1 rounded-xl border border-slate-200 px-3 text-[12px] font-semibold text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800">Plus tard</button>
          <Link href={installReminder ? '/telecharger' : '/premium'} onClick={() => setOpen(false)} className="inline-flex min-h-11 flex-1 items-center justify-center gap-2 rounded-xl bg-[#075b43] px-3 text-[12px] font-bold text-white hover:bg-[#064b38]">
            {installReminder ? 'Télécharger' : 'Voir Premium'} <ArrowRight size={15}/>
          </Link>
        </div>
      </div>
    </Modal>
  );
}
