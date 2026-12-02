'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { MessageCircle } from 'lucide-react';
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
      className="fixed bottom-[calc(5.5rem+env(safe-area-inset-bottom))] right-4 z-[95] inline-flex h-14 w-14 items-center justify-center rounded-full border border-white/20 bg-[#075b43] text-white shadow-lg shadow-emerald-950/25 transition-[transform,box-shadow,background-color] hover:bg-[#064b38] hover:shadow-xl active:scale-95 focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-emerald-400/40 sm:right-6 lg:bottom-6"
    >
      <MessageCircle size={25} strokeWidth={2.1} aria-hidden="true"/>

    </Link>
  );
}
