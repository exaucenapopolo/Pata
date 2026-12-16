'use client';

import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
import { cn } from '@/lib/utils';
import { bodyScrollLockManager } from '@/lib/ui/bodyScrollLock.mjs';

export function Modal({ open, onClose, title, children, footer, className, bodyClassName, backdropClassName, fullScreen = false, priority = false }) {
  const [mounted, setMounted] = useState(false);
  const onCloseRef = useRef(onClose);

  useEffect(() => setMounted(true), []);
  useEffect(() => { onCloseRef.current = onClose; }, [onClose]);

  useEffect(() => {
    if (!open) return undefined;
    const handler = (event) => {
      if (event.key === 'Escape') onCloseRef.current?.();
    };
    const releaseScrollLock = bodyScrollLockManager.acquire(document.body);
    window.addEventListener('keydown', handler);
    return () => {
      window.removeEventListener('keydown', handler);
      releaseScrollLock();
    };
  }, [open]);

  if (!open || !mounted) return null;

  return createPortal(
    <div
      className={cn(
        'pata-modal-backdrop fixed inset-0 flex bg-slate-950/40 pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)] backdrop-blur-[2px]',
        priority ? 'z-[130]' : 'z-50',
        fullScreen ? 'items-stretch justify-center px-0' : 'items-end justify-center px-0 sm:items-center sm:px-4 sm:py-4',
        backdropClassName
      )}
      onPointerDown={(event) => { if (event.target === event.currentTarget) onCloseRef.current?.(); }}
    >
      <section
        role="dialog"
        aria-modal="true"
        aria-labelledby={title ? 'pata-dialog-title' : undefined}
        aria-label={title || 'Fenêtre de dialogue'}
        className={cn(
          'pata-modal-sheet flex max-h-[calc(100dvh-env(safe-area-inset-top)-env(safe-area-inset-bottom))] w-full max-w-md flex-col overflow-hidden rounded-t-[26px] border border-slate-200/90 bg-white shadow-[0_20px_60px_rgba(8,39,70,0.18)] sm:max-h-[90dvh] sm:rounded-3xl',
          fullScreen && 'h-full max-h-full max-w-none rounded-none sm:max-h-full sm:rounded-none',
          className
        )}
        onPointerDown={(event) => event.stopPropagation()}
      >
        {!fullScreen && <div className="pata-modal-handle sm:hidden" aria-hidden="true" />}
        <header className="flex min-h-14 shrink-0 items-center justify-between gap-3 border-b border-slate-100 px-4 py-3 sm:px-5">
          <h2 id="pata-dialog-title" className="min-w-0 text-sm font-bold tracking-tight text-slate-900 sm:text-base">{title}</h2>
          <button onClick={() => onCloseRef.current?.()} type="button" className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full bg-slate-100 text-slate-600 transition-colors active:bg-slate-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-400" aria-label="Fermer">
            <X size={18} />
          </button>
        </header>
        <div className={cn('min-h-0 flex-1 overflow-y-auto overscroll-contain p-4 sm:p-5', bodyClassName)}>{children}</div>
        {footer ? <div className="pata-modal-footer flex shrink-0 items-center gap-2 border-t border-slate-100 bg-white px-4 py-3 sm:px-5">{footer}</div> : null}
      </section>
    </div>,
    document.body
  );
}
