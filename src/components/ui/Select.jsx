'use client';

import { cn } from '@/lib/utils';

export function Select({ label, error, className, id, children, ...rest }) {
  const selectId = id || rest.name;

  return (
    <div className="w-full min-w-0">
      {label && (
        <label htmlFor={selectId} className="mb-1.5 block text-sm font-semibold text-slate-700">
          {label}
        </label>
      )}
      <select
        id={selectId}
        className={cn(
          'pata-field h-12 min-h-12 w-full min-w-0 rounded-xl border border-slate-200 bg-white px-4 text-base leading-5 text-slate-900 shadow-sm shadow-slate-950/[0.02] outline-none transition focus:border-brand-500 focus:ring-4 focus:ring-brand-100/70 disabled:cursor-not-allowed disabled:bg-slate-50 disabled:text-slate-500',
          error && 'border-red-500 focus:border-red-500 focus:ring-red-100',
          className
        )}
        {...rest}
      >
        {children}
      </select>
      {error && <p className="mt-1.5 text-xs text-red-600">{error}</p>}
    </div>
  );
}
