'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { LifeBuoy } from 'lucide-react';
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
      className="fixed bottom-[calc(9.4rem+env(safe-area-inset-bottom))] right-4 z-[95] flex h-12 w-12 items-center justify-center rounded-2xl border border-[#0b5c46]/15 bg-white text-[#075b43] shadow-lg shadow-slate-900/10 transition hover:bg-[#f0f7f2] active:scale-95 sm:right-6 lg:bottom-24"
    >
      <LifeBuoy size={23} strokeWidth={2.1}/>
      <span className="absolute -right-1 -top-1 h-3.5 w-3.5 rounded-full border-2 border-white bg-[#0b8f61]"/>
    </Link>
  );
}
