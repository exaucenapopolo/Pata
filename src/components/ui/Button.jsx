'use client';

import { cn } from '@/lib/utils';

export function Button({ children, variant = 'primary', size = 'md', className, disabled, type = 'button', ...rest }) {
  const variants = {
    primary: 'bg-brand-700 text-white shadow-sm focus-visible:ring-2 focus-visible:ring-brand-400 focus-visible:ring-offset-2 disabled:bg-slate-300 disabled:text-slate-500 disabled:shadow-none',
    secondary: 'border border-slate-200 bg-slate-100/80 text-slate-700 shadow-none focus-visible:ring-2 focus-visible:ring-slate-300 focus-visible:ring-offset-2 disabled:opacity-50',
    ghost: 'bg-transparent text-slate-600 focus-visible:ring-2 focus-visible:ring-brand-200 focus-visible:ring-offset-2 disabled:opacity-50',
    danger: 'bg-red-700 text-white shadow-sm focus-visible:ring-2 focus-visible:ring-red-300 focus-visible:ring-offset-2 disabled:opacity-50',
    outline: 'border border-slate-200 bg-white/75 text-slate-700 focus-visible:ring-2 focus-visible:ring-slate-300 focus-visible:ring-offset-2 disabled:opacity-50',
  };

  const sizes = {
    sm: 'min-h-12 px-3.5 text-xs',
    md: 'min-h-12 px-4 text-sm',
    lg: 'min-h-12 px-5 text-sm sm:px-6',
  };

  return (
    <button
      type={type}
      disabled={disabled}
      data-variant={variants[variant] ? variant : 'primary'}
      className={cn(
        'pata-button inline-flex min-w-0 items-center justify-center gap-2 rounded-xl font-semibold tracking-[-0.01em] touch-manipulation transition-[transform,background-color,border-color,box-shadow,filter] duration-150 active:scale-[0.98] active:brightness-[.96] focus-visible:outline-none disabled:cursor-not-allowed disabled:active:scale-100 disabled:active:brightness-100',
        variants[variant] || variants.primary,
        sizes[size] || sizes.md,
        className
      )}
      {...rest}
    >
      {children}
    </button>
  );
}
