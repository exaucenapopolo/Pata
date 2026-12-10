'use client';

import { useEffect, useRef, useState } from 'react';
import { Check, Moon, Palette, Sun, Type } from 'lucide-react';

const BACKGROUNDS = [
  { id: 'sage', label: 'Sauge', description: 'Vert doux et naturel', color: '#edf5ef', image: 'radial-gradient(circle at 14% 18%, rgba(16,125,83,.18), transparent 42%), radial-gradient(circle at 88% 82%, rgba(95,155,120,.18), transparent 38%)' },
  { id: 'paper', label: 'Papier', description: 'Beige discret', color: '#f7f4ec', image: 'repeating-linear-gradient(135deg, rgba(178,151,105,.12) 0 1px, transparent 1px 9px)' },
  { id: 'mist', label: 'Brume', description: 'Bleu très léger', color: '#eff5f8', image: 'radial-gradient(ellipse at 82% 15%, rgba(82,145,184,.20), transparent 48%), linear-gradient(160deg, rgba(255,255,255,.7), transparent 65%)' },
  { id: 'grid', label: 'Quadrillage', description: 'Grille fine', color: '#f0f6f2', image: 'linear-gradient(rgba(91,137,112,.18) 1px, transparent 1px), linear-gradient(90deg, rgba(91,137,112,.18) 1px, transparent 1px)', size: '12px 12px' },
  { id: 'dots', label: 'Points', description: 'Motif ponctué', color: '#f0f6f2', image: 'radial-gradient(rgba(79,133,105,.42) 1px, transparent 1.2px)', size: '11px 11px' },
  { id: 'lavender', label: 'Lavande', description: 'Violet très doux', color: '#f4f2fa', image: 'radial-gradient(circle at 15% 18%, rgba(130,112,184,.2), transparent 44%), radial-gradient(circle at 88% 82%, rgba(106,137,190,.16), transparent 42%)' },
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
  const selectedFont = FONTS.find((option) => option.id === font) || FONTS[0];
  root.dataset.pataBackground = normalize(background, BACKGROUNDS, 'sage');
  root.dataset.pataFont = selectedFont.id;
  root.style.setProperty('--pata-app-font', selectedFont.family);
}

export function AppearanceSettings({ profile, theme, onThemeChange, save }) {
  const initial = {
    background: normalize(profile?.backgroundStyle, BACKGROUNDS, 'sage'),
    font: normalize(profile?.fontStyle, FONTS, 'inter'),
  };
  const [background, setBackground] = useState(initial.background);
  const [font, setFont] = useState(initial.font);
  const [savedSettings, setSavedSettings] = useState(initial);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const savedSettingsRef = useRef(initial);

  useEffect(() => {
    const next = {
      background: normalize(profile?.backgroundStyle, BACKGROUNDS, 'sage'),
      font: normalize(profile?.fontStyle, FONTS, 'inter'),
    };
    savedSettingsRef.current = next;
    setSavedSettings(next);
    setBackground(next.background);
    setFont(next.font);
  }, [profile?.backgroundStyle, profile?.fontStyle]);

  useEffect(() => { applyAppearance(background, font); }, [background, font]);
  useEffect(() => () => {
    const saved = savedSettingsRef.current;
    applyAppearance(saved.background, saved.font);
  }, []);

  const hasChanges = background !== savedSettings.background || font !== savedSettings.font;

  const handleSave = async () => {
    if (saving || !hasChanges) return;
    setSaving(true);
    setMessage('');
    setError('');
    const next = { background, font };
    try {
      await save({ backgroundStyle: background, fontStyle: font });
      savedSettingsRef.current = next;
      setSavedSettings(next);
      setMessage('Tes fonds et ta police sont enregistrés sur ton compte.');
    } catch (saveError) {
      setError(saveError?.message || 'Impossible d’enregistrer ton apparence. Réessaie.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-5">
      <p className="text-xs leading-5 text-slate-500">
        Personnalise l’écran de Pata. Les aperçus s’appliquent immédiatement ; enregistre pour retrouver tes choix sur tes autres appareils.
      </p>

      <section className="space-y-3">
        <div className="flex items-center gap-2"><Sun size={16} className="text-brand-700" /><h3 className="text-sm font-bold text-slate-800">Thème de l’application</h3></div>
        <div className="grid grid-cols-2 gap-3">
          <button type="button" onClick={() => onThemeChange('light')} aria-pressed={theme === 'light'} className={'rounded-2xl border p-3 text-left transition ' + (theme === 'light' ? 'border-brand-500 bg-brand-50 ring-1 ring-brand-200' : 'border-slate-200 bg-white')}>
            <span className="mb-3 block h-16 rounded-xl border border-slate-200 bg-white p-2"><span className="block h-2 w-9 rounded bg-emerald-600" /><span className="mt-2 block h-2 w-full rounded bg-slate-100" /><span className="mt-1 block h-2 w-3/4 rounded bg-slate-100" /></span>
            <span className="flex items-center justify-between gap-2 text-sm font-semibold text-slate-800">Mode clair {theme === 'light' && <Check size={15} className="text-brand-700" />}</span>
            <span className="mt-1 block text-[10px] text-slate-500">Surfaces lumineuses</span>
          </button>
          <button type="button" onClick={() => onThemeChange('dark')} aria-pressed={theme === 'dark'} className={'rounded-2xl border p-3 text-left transition ' + (theme === 'dark' ? 'border-brand-500 bg-brand-50 ring-1 ring-brand-200' : 'border-slate-200 bg-white')}>
            <span className="mb-3 block h-16 rounded-xl border border-slate-700 bg-[#17251e] p-2"><span className="block h-2 w-9 rounded bg-emerald-400" /><span className="mt-2 block h-2 w-full rounded bg-slate-700" /><span className="mt-1 block h-2 w-3/4 rounded bg-slate-700" /></span>
            <span className="flex items-center justify-between gap-2 text-sm font-semibold text-slate-800">Mode sombre {theme === 'dark' && <Check size={15} className="text-brand-700" />}</span>
            <span className="mt-1 block text-[10px] text-slate-500">Fonds profonds</span>
          </button>
        </div>
        <div className="flex items-center gap-2 text-[11px] text-slate-500"><Moon size={13} />Le thème clair ou sombre est enregistré dès sa sélection.</div>
      </section>

      <section className="space-y-3">
        <div className="flex items-center gap-2"><Palette size={16} className="text-brand-700" /><h3 className="text-sm font-bold text-slate-800">Fonds d’écran</h3></div>
        <p className="text-[11px] leading-4 text-slate-500">Choisis l’ambiance de l’arrière-plan de tes pages.</p>
        <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3">
          {BACKGROUNDS.map((option) => {
            const selected = background === option.id;
            return (
              <button key={option.id} type="button" onClick={() => { setBackground(option.id); setMessage(''); setError(''); }} aria-pressed={selected} className={'overflow-hidden rounded-xl border text-left transition ' + (selected ? 'border-brand-600 ring-2 ring-brand-100' : 'border-slate-200 hover:border-slate-300')}>
                <span className="block h-16 w-full border-b border-black/5" style={{ backgroundColor: option.color, backgroundImage: option.image, backgroundSize: option.size || 'cover' }} />
                <span className="flex items-center justify-between gap-1 px-2.5 py-2">
                  <span className="min-w-0"><span className="block truncate text-xs font-bold text-slate-800">{option.label}</span><span className="mt-0.5 block truncate text-[10px] text-slate-500">{option.description}</span></span>
                  {selected && <Check size={15} className="shrink-0 text-brand-700" />}
                </span>
              </button>
            );
          })}
        </div>
      </section>

      <section className="space-y-3">
        <div className="flex items-center gap-2"><Type size={16} className="text-brand-700" /><h3 className="text-sm font-bold text-slate-800">Police d’écriture</h3></div>
        <p className="text-[11px] leading-4 text-slate-500">La police choisie s’applique aux textes, menus et champs de saisie.</p>
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          {FONTS.map((option) => {
            const selected = font === option.id;
            return (
              <button key={option.id} type="button" onClick={() => { setFont(option.id); setMessage(''); setError(''); }} aria-pressed={selected} className={'flex min-w-0 items-center gap-3 rounded-xl border px-3 py-2.5 text-left transition ' + (selected ? 'border-brand-600 bg-brand-50 ring-1 ring-brand-100' : 'border-slate-200 bg-white hover:border-slate-300')}>
                <span className="min-w-0 flex-1"><span className="block text-xs font-bold text-slate-800">{option.label}</span><span className="mt-0.5 block text-[10px] text-slate-500">{option.description}</span></span>
                <span className="shrink-0 text-xl text-slate-700" style={{ fontFamily: option.family }}>Aa 123</span>
                {selected && <Check size={15} className="shrink-0 text-brand-700" />}
              </button>
            );
          })}
        </div>
      </section>

      {error && <p role="alert" className="rounded-xl bg-red-50 p-3 text-xs leading-5 text-red-700">{error}</p>}
      {message && <p role="status" className="rounded-xl bg-emerald-50 p-3 text-xs leading-5 text-emerald-800">{message}</p>}
      <button type="button" onClick={handleSave} disabled={saving || !hasChanges} className="flex min-h-11 w-full items-center justify-center gap-2 rounded-xl bg-brand-700 px-4 text-sm font-bold text-white transition hover:bg-brand-800 disabled:cursor-not-allowed disabled:opacity-45">
        {saving ? 'Enregistrement…' : 'Enregistrer les fonds et la police'}
      </button>
    </div>
  );
}
