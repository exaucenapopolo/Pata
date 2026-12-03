'use client';

import { Sparkles } from 'lucide-react';
import { useLanguage } from '@/context/LanguageContext';
import { fitAssistantPrompt } from '@/lib/ai/promptLimits.mjs';

export function AssistantShortcut({
  label = 'Demander à Mč',
  prompt,
  promptEn,
  className = '',
}) {
  const { language } = useLanguage();
  const openAssistant = () => {
    if (typeof window === 'undefined') return;
    const fitted = fitAssistantPrompt(language === 'en'
      ? (promptEn || 'Help me understand this part of Pata and make a good decision.')
      : (prompt || 'Aide-moi à comprendre cette partie de Pata et à prendre une bonne décision.'));
    window.dispatchEvent(new CustomEvent('pata:assistant-open', {
      detail: { prompt: fitted.text, promptWasTruncated: fitted.truncated },
    }));
  };

  return (
    <button
      type="button"
      onClick={openAssistant}
      className={'inline-flex min-h-10 items-center justify-center gap-2 rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-700 shadow-sm transition hover:border-brand-200 hover:bg-brand-50 hover:text-brand-800 active:scale-[0.98] ' + className}
    >
      <Sparkles size={15} className="shrink-0 text-brand-700"/>
      <span>{label}</span>
    </button>
  );
}
