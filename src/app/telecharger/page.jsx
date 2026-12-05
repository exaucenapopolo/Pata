import Link from 'next/link';
import { ArrowRight, BellRing, Check, Fingerprint, Smartphone, Wallet } from 'lucide-react';
import { AndroidDownloadCard } from '@/components/AndroidDownloadCard';

export const metadata = {
  title: 'Télécharger l’application Android',
  description: 'Installe l’application officielle Pata sur ton téléphone Android.',
  alternates: { canonical: '/telecharger' },
};

const FEATURES = [
  { icon: Wallet, title: 'Tes finances à portée de main', text: 'Revenus, dépenses, budgets et créances réunis dans Pata.' },
  { icon: BellRing, title: 'Mobile Money plus simple', text: 'Détection MTN MoMo et Orange Money après autorisation.' },
  { icon: Smartphone, title: 'Des fonctions Android dédiées', text: 'Saisie rapide, notification Pata et widget selon compatibilité.' },
];

export default function AndroidDownloadPage() {
  return (
    <main className="min-h-[100dvh] bg-[#f4f7f5] px-4 pb-10 pt-5 text-slate-950 dark:bg-[#0d1712] dark:text-white sm:px-6 sm:pt-8">
      <div className="mx-auto w-full max-w-[720px]">
        <header className="flex items-center justify-between gap-3">
          <Link href="/dashboard" className="inline-flex items-center gap-3" aria-label="Retour à Pata">
            <img src="/android-chrome-192x192.png" alt="" className="h-11 w-11 rounded-[14px]"/>
            <span><strong className="block text-[15px] font-extrabold">Pata</strong><span className="text-[11px] text-slate-500 dark:text-slate-400">Gestion financière</span></span>
          </Link>
          <span className="rounded-full border border-emerald-200 bg-white px-3 py-1.5 text-[10px] font-semibold text-emerald-800 dark:border-emerald-900 dark:bg-[#14231b] dark:text-emerald-300">Application officielle</span>
        </header>

        <section className="mt-7 overflow-hidden rounded-[28px] border border-slate-200/80 bg-white shadow-[0_12px_40px_rgba(21,44,31,.06)] dark:border-slate-800 dark:bg-[#14211a]">
          <div className="grid items-center gap-6 px-5 pb-6 pt-6 sm:grid-cols-[minmax(0,1fr)_190px] sm:px-8 sm:py-8">
            <div>
              <p className="text-[10px] font-bold uppercase tracking-[.15em] text-emerald-700 dark:text-emerald-300">Pata pour Android</p>
              <h1 className="mt-2 text-[30px] font-extrabold leading-[1.08] tracking-[-.045em] sm:text-[36px]">Ton argent. Toute ton application.</h1>
              <p className="mt-3 text-[13px] leading-6 text-slate-600 dark:text-slate-300">Installe Pata pour profiter d’un suivi financier pensé pour ton téléphone et de fonctions Android dédiées.</p>
              <div className="mt-4 flex flex-wrap gap-x-4 gap-y-2 text-[11px] text-slate-500 dark:text-slate-400">
                <span className="inline-flex items-center gap-1.5"><Check size={13} className="text-emerald-700"/> Compte et données conservés</span>
                <span className="inline-flex items-center gap-1.5"><Fingerprint size={13}/> Connexion sécurisée</span>
              </div>
            </div>
            <div className="mx-auto w-full max-w-[170px]">
              <div className="rounded-[28px] border-[5px] border-slate-800 bg-[#0d1812] p-2.5 shadow-lg dark:border-slate-600">
                <div className="mx-auto mb-3 h-1 w-12 rounded-full bg-slate-600"/>
                <div className="rounded-[17px] bg-[#f4f7f5] p-3 text-slate-900">
                  <div className="flex items-center gap-2"><img src="/android-chrome-192x192.png" alt="" className="h-7 w-7 rounded-lg"/><span className="text-[9px] font-extrabold">Ton espace Pata</span></div>
                  <div className="mt-3 rounded-xl bg-[#0b5c46] p-3 text-white"><p className="text-[7px] text-white/75">Vue d’ensemble</p><div className="mt-2 h-2 w-2/3 rounded-full bg-white/90"/><div className="mt-1.5 h-1.5 w-1/2 rounded-full bg-white/35"/></div>
                  <div className="mt-2 grid grid-cols-2 gap-2"><div className="rounded-lg bg-white p-2"><div className="h-1 w-8 rounded bg-slate-200"/><div className="mt-2 h-2 w-12 rounded bg-slate-700"/></div><div className="rounded-lg bg-white p-2"><div className="h-1 w-8 rounded bg-slate-200"/><div className="mt-2 h-2 w-10 rounded bg-emerald-700/70"/></div></div>
                  <div className="mt-2 rounded-lg bg-white p-2"><div className="h-1 w-14 rounded bg-slate-200"/><div className="mt-2 flex gap-1.5"><div className="h-5 flex-1 rounded-md bg-emerald-50"/><div className="h-5 flex-1 rounded-md bg-slate-100"/></div></div>
                </div>
              </div>
              <p className="mt-2 text-center text-[9px] text-slate-400">Aperçu illustratif</p>
            </div>
          </div>

          <div className="mx-5 mb-6 rounded-2xl bg-[#f3f7f4] p-3.5 dark:bg-[#1a2b21] sm:mx-8 sm:mb-8">
            <AndroidDownloadCard/>
            <p className="mt-2 text-center text-[10px] leading-4 text-slate-500 dark:text-slate-400">Après installation, connecte-toi avec ton compte Pata habituel.</p>
          </div>

          <div className="border-t border-slate-100 px-5 py-5 dark:border-slate-800 sm:px-8 sm:py-6">
            <h2 className="text-[14px] font-bold">Ce que l’application ajoute à ton téléphone</h2>
            <div className="mt-3 divide-y divide-slate-100 dark:divide-slate-800">
              {FEATURES.map(({ icon: Icon, title, text }) => (
                <article key={title} className="flex items-start gap-3 py-3">
                  <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-slate-100 text-slate-700 dark:bg-[#203229] dark:text-emerald-200"><Icon size={17}/></span>
                  <div><h3 className="text-[12px] font-semibold">{title}</h3><p className="mt-1 text-[11px] leading-5 text-slate-500 dark:text-slate-400">{text}</p></div>
                </article>
              ))}
            </div>
          </div>
        </section>

        <footer className="mt-5 flex flex-wrap justify-between gap-3 px-1 text-[11px]">
          <Link href="/premium" className="inline-flex items-center gap-1.5 font-semibold text-emerald-800 dark:text-emerald-300">Découvrir Pata Premium <ArrowRight size={13}/></Link>
          <Link href="/login" className="text-slate-500">Déjà un compte ? Se connecter</Link>
        </footer>
      </div>
    </main>
  );
}
