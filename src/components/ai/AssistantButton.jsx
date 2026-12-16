'use client';

import { useEffect, useState } from 'react';
import { BrainCircuit } from 'lucide-react';
import { AssistantChat } from './AssistantChat';
import { fitAssistantPrompt } from '@/lib/ai/promptLimits.mjs';
import { useBlockingDialog } from '@/hooks/useBlockingDialog';

export function AssistantButton({ showLauncher = true }) {
  const [open, setOpen] = useState(false);
  const [initialPrompt, setInitialPrompt] = useState('');
  const [initialPromptWasTruncated, setInitialPromptWasTruncated] = useState(false);
  const blockingDialogOpen = useBlockingDialog();

  useEffect(() => {
    const handleOpen = (event) => {
      const fitted = fitAssistantPrompt(event.detail?.prompt);
      setInitialPrompt(fitted.text);
      setInitialPromptWasTruncated(fitted.truncated || event.detail?.promptWasTruncated === true);
      setOpen(true);
    };
    window.addEventListener('pata:assistant-open', handleOpen);
    return () => window.removeEventListener('pata:assistant-open', handleOpen);
  }, []);

  return (
    <>
      {showLauncher && !blockingDialogOpen && (
      <button
        onClick={() => setOpen(true)}
        data-pata-tour="assistant-entry"
        className="pata-assistant-launcher fixed bottom-[calc(5.5rem+env(safe-area-inset-bottom))] right-[5.35rem] z-[96] flex h-12 w-12 items-center justify-center rounded-2xl border border-brand-800/10 bg-[#075b43] text-white shadow-lg shadow-emerald-950/20 transition hover:bg-[#064b38] active:scale-95 sm:h-14 sm:w-14 lg:bottom-6 lg:right-24"
        aria-label="Ouvrir l'assistante Mč"
      >
        <BrainCircuit size={26} />
        <span className="absolute -top-1 -right-1 flex h-3 w-3">
          <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-brand-400 opacity-75"></span>
          <span className="relative inline-flex rounded-full h-3 w-3 bg-brand-500"></span>
        </span>
      </button>
      )}
      <AssistantChat open={open} initialPrompt={initialPrompt} initialPromptWasTruncated={initialPromptWasTruncated} onClose={() => { setOpen(false); setInitialPrompt(''); setInitialPromptWasTruncated(false); }} />
    </>
  );
}
