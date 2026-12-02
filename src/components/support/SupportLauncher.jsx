'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { MessageCircle, Headset } from 'lucide-react';
import { useAuth } from '@/hooks/useAuth';
import { isSupportAdminEmail } from '@/lib/support/policy.mjs';

export function SupportLauncher() {
  const { user, loading } = useAuth();
  const pathname = usePathname() || '/';
  if (loading || pathname.startsWith('/support') || pathname.startsWith('/admin')
    || pathname.startsWith('/login') || pathname.startsWith('/register') || pathname.startsWith('/forgot-password')) return null;

  const admin = isSupportAdminEmail(user?.email);
  return (
    <Link
      href={admin ? '/admin?tab=support' : '/support'}
      aria-label={admin ? 'Ouvrir la boîte de réception du support' : 'Contacter le service client Pata'}
      title={admin ? 'Boîte de réception support' : 'Service client Pata'}
      className="fixed bottom-[calc(9.4rem+env(safe-area-inset-bottom))] right-3 z-[95] inline-flex min-h-14 items-center gap-2.5 rounded-2xl border border-[#0b5c46]/15 bg-[#075b43] px-4 py-2.5 text-white shadow-xl shadow-emerald-950/25 transition hover:bg-[#064b38] active:scale-[0.98] sm:right-6 lg:bottom-24"
    >
      <span className="relative flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-white/15">
        <MessageCircle size={22} strokeWidth={2.2}/>
        <span className="absolute -right-0.5 -top-0.5 flex h-3.5 w-3.5 items-center justify-center rounded-full border-2 border-[#075b43] bg-emerald-300"><span className="h-1 w-1 rounded-full bg-emerald-950"/></span>
      </span>
      <span className="flex min-w-0 flex-col items-start leading-tight">
        <span className="text-[13px] font-extrabold tracking-tight">{admin ? 'Support Pata' : 'Besoin d’aide ?'}</span>
        <span className="mt-0.5 text-[10px] font-medium text-emerald-50/90">{admin ? 'Ouvrir la boîte support' : 'Écrire au service client'}</span>
      </span>
      <Headset size={17} className="ml-0.5 shrink-0 text-emerald-100"/>
    </Link>
  );
}
