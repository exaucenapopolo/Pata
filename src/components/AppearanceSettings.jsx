'use client';

import { useEffect, useRef, useState } from 'react';
import { Check, Moon, Palette, Sun, Type } from 'lucide-react';

const BACKGROUNDS = [
  { id: 'sage', label: 'Sauge', description: 'Vert doux', color: '#edf5ef', image: 'radial-gradient(circle at 14% 18%, rgba(16,125,83,.15), transparent 44%), radial-gradient(circle at 88% 82%, rgba(95,155,120,.14), transparent 40%)' },
  { id: 'paper', label: 'Papier', description: 'Beige discret', color: '#f7f4ec', image: 'repeating-linear-gradient(135deg, rgba(178,151,105,.10) 0 1px, transparent 1px 9px)' },
  { id: 'mist', label: 'Brume', description: 'Bleu léger', color: '#eff5f8', image: 'radial-gradient(ellipse at 82% 15%, rgba(82,145,184,.18), transparent 48%), linear-gradient(160deg, rgba(255,255,255,.65), transparent 65%)' },
  { id: 'grid', label: 'Quadrillage', description: 'Grille fine', color: '#f0f6f2', image: 'linear-gradient(rgba(91,137,112,.15) 1px, transparent 1px), linear-gradient(90deg, rgba(91,137,112,.15) 1px, transparent 1px)', size: '12px 12px' },
  { id: 'dots', label: 'Points', description: 'Motif léger', color: '#f0f6f2', image: 'radial-gradient(rgba(79,133,105,.34) .9px, transparent 1px)', size: '11px 11px' },
  { id: 'lavender', label: 'Lavande', description: 'Violet doux', color: '#f4f2fa', image: 'radial-gradient(circle at 15% 18%, rgba(130,112,184,.17), transparent 44%), radial-gradient(circle at 88% 82%, rgba(106,137,190,.14), transparent 42%)' },
];

const FONTS = [
  { id: 'inter', label: 'Inter', description: 'Sobre et équilibrée', family: "'Inter', sans-serif" },
  { id: 'dm-sans', label: 'DM Sans', description: 'Moderne et lisible', family: "'DM Sans', sans-serif" },
  { id: 'manrope', label: 'Manrope', description: 'Nette et élégante', family: "'Manrope', sans-serif" },
  { id: 'nunito', label: 'Nunito', description: 'Arrondie et conviviale', family: "'Nunito', sans-serif" },
  { id: 'lato', label: 'Lato', description: 'Classique et compacte', family: "'Lato', sans-serif" },
  { id: 'source-sans', label: 'Source Sans 3', description: 'Claire et fonctionnelle', family: "'Source Sans 3', sans-serif" },
  { id: 'caveat', label: 'Caveat', description: 'Style manuscrit', family: "'Caveat', cursive" },
];

const normalize = (value, options, fallback) => options.some((option) => option.id === value) ? value : fallback;

function applyAppearance(background, font) {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  const selectedFont = FONTS.find((option) => option.id === font) || FONTS.find((option) => option.id === 'nunito');
  root.dataset.pataBackground = normalize(background, BACKGROUNDS, 'dots');
  root.dataset.pataFont = selectedFont.id;
  root.style.setProperty('--pata-app-font', selectedFont.family);
}

export function AppearanceSettings({ profile, theme, onThemeChange, save }) {
  const [background, setBackground] = useState(() => normalize(profile?.backgroundStyle, BACKGROUNDS, 'dots'));
  const [font, setFont] = useState(() => normalize(profile?.fontStyle, FONTS, 'nunito'));
  const [saveState, setSaveState] = useState('idle');
  const [error, setError] = useState('');
  const queueRef = useRef(Promise.resolve());
  const pendingRef = useRef(0);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);

  useEffect(() => {
    setBackground(normalize(profile?.backgroundStyle, BACKGROUNDS, 'dots'));
    setFont(normalize(profile?.fontStyle, FONTS, 'nunito'));
  }, [profile?.backgroundStyle, profile?.fontStyle]);

  useEffect(() => { applyAppearance(background, font); }, [background, font]);

  const persist = (field, value) => {
    if (field === 'background') setBackground(value);
    else setFont(value);
    setError('');
    setSaveState('saving');
    pendingRef.current += 1;

    const key = field === 'background' ? 'backgroundStyle' : 'fontStyle';
    const request = queueRef.current.catch(() => {}).then(() => save({ [key]: value }));
    queueRef.current = request;

    request.then(() => {
      pendingRef.current = Math.max(0, pendingRef.current - 1);
      if (mountedRef.current && pendingRef.current === 0) setSaveState('saved');
    }).catch((saveError) => {
      pendingRef.current = Math.max(0, pendingRef.current - 1);
      if (!mountedRef.current) return;
      setSaveState(pendingRef.current > 0 ? 'saving' : 'error');
      setError(saveError?.message || 'La préférence n’a pas pu être enregistrée. Vérifie ta connexion.');
    });
  };

  return (
    <div className="space-y-6">
      <p className="max-w-xl text-xs leading-5 text-slate-500">
        Choisis une apparence simple et confortable. Chaque changement est visible immédiatement et enregistré automatiquement sur ton compte.
      </p>

      <section className="space-y-3">
        <div className="flex items-center gap-2"><Sun size={15} className="text-brand-700" /><h3 className="text-sm font-bold text-slate-900">Thème</h3></div>
        <div className="flex flex-wrap gap-x-5 gap-y-2 border-b border-slate-200/80">
          <button type="button" onClick={() => onThemeChange('light')} aria-pressed={theme === 'light'} className={'inline-flex min-h-10 items-center gap-2 border-b-2 px-1 text-xs font-semibold transition ' + (theme === 'light' ? 'border-brand-700 text-brand-800' : 'border-transparent text-slate-500 hover:text-slate-800')}><Sun size={14}/> Clair</button>
          <button type="button" onClick={() => onThemeChange('dark')} aria-pressed={theme === 'dark'} className={'inline-flex min-h-10 items-center gap-2 border-b-2 px-1 text-xs font-semibold transition ' + (theme === 'dark' ? 'border-brand-700 text-brand-800' : 'border-transparent text-slate-500 hover:text-slate-800')}><Moon size={14}/> Sombre</button>
        </div>
      </section>

      <section className="space-y-3">
        <div className="flex items-center gap-2"><Palette size={15} className="text-brand-700" /><h3 className="text-sm font-bold text-slate-900">Fond d’écran</h3></div>
        <p className="text-[11px] leading-4 text-slate-500">Le fond reste visible derrière les contenus et les tableaux.</p>
        <div className="grid grid-cols-3 gap-x-3 gap-y-4 sm:grid-cols-6">
          {BACKGROUNDS.map((option) => {
            const selected = background === option.id;
            return (
              <button key={option.id} type="button" onClick={() => persist('background', option.id)} aria-pressed={selected} className="group flex min-w-0 flex-col items-center gap-1.5 text-center">
                <span className={'relative block h-12 w-full overflow-hidden rounded-lg border-2 transition ' + (selected ? 'border-brand-700 shadow-[0_0_0_2px_rgba(7,91,67,.10)]' : 'border-white/80 group-hover:border-slate-300')} style={{ backgroundColor: option.color, backgroundImage: option.image, backgroundSize: option.size || 'cover' }}>
                  {selected && <span className="absolute right-1 top-1 flex h-5 w-5 items-center justify-center rounded-full bg-white text-brand-800 shadow-sm"><Check size={12}/></span>}
                </span>
                <span className={'text-[11px] font-semibold ' + (selected ? 'text-brand-800' : 'text-slate-700')}>{option.label}</span>
                <span className="text-[9px] text-slate-400">{option.description}</span>
              </button>
            );
          })}
        </div>
      </section>

      <section className="space-y-3">
        <div className="flex items-center gap-2"><Type size={15} className="text-brand-700" /><h3 className="text-sm font-bold text-slate-900">Police d’écriture</h3></div>
        <div className="grid grid-cols-1 gap-x-5 sm:grid-cols-2">
          {FONTS.map((option) => {
            const selected = font === option.id;
            return (
              <button key={option.id} type="button" onClick={() => persist('font', option.id)} aria-pressed={selected} className={'flex min-w-0 items-center gap-3 border-b border-slate-200/70 py-2.5 text-left transition ' + (selected ? 'text-brand-800' : 'text-slate-700 hover:text-slate-950')}>
                <span className="min-w-0 flex-1"><span className="block text-xs font-semibold">{option.label}</span><span className="mt-0.5 block text-[10px] text-slate-500">{option.description}</span></span>
                <span className="shrink-0 text-lg" style={{ fontFamily: option.family }}>Aa 123</span>
                {selected && <Check size={14} className="shrink-0 text-brand-700"/>}
              </button>
            );
          })}
        </div>
      </section>

      <div className="min-h-5 text-[11px]" aria-live="polite">
        {saveState === 'saving' && <span className="text-slate-500">Enregistrement automatique…</span>}
        {saveState === 'saved' && <span className="inline-flex items-center gap-1.5 text-slate-500"><Check size={13} className="text-brand-700"/> Préférences enregistrées</span>}
        {error && <span role="alert" className="text-red-700">{error}</span>}
      </div>
    </div>
  );
}
