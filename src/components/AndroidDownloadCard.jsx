'use client';

import { useEffect, useState } from 'react';
import { Download, LoaderCircle } from 'lucide-react';
import { trackAndroidDownloadClick } from '@/lib/analytics/androidDownload';

export function AndroidDownloadCard() {
  const [release, setRelease] = useState(null);
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    let active = true;
    fetch('/android-version.json', { cache: 'no-store' })
      .then((response) => response.ok ? response.json() : null)
      .then((data) => { if (active) setRelease(data); })
      .catch(() => { if (active) setRelease(null); })
      .finally(() => { if (active) setLoaded(true); });
    return () => { active = false; };
  }, []);

  if (!loaded) return <div className="flex min-h-[54px] w-full items-center justify-center gap-2 rounded-xl bg-[#0b5c46] px-4 text-sm font-semibold text-white/80"><LoaderCircle size={17} className="animate-spin"/> Vérification de la version…</div>;
  if (!release?.downloadAvailable || !release.apkUrl) return <button type="button" disabled className="flex min-h-[54px] w-full items-center justify-center rounded-xl bg-slate-200 px-4 text-sm font-semibold text-slate-500 dark:bg-slate-700 dark:text-slate-300">Le téléchargement sera bientôt disponible</button>;

  return (
    <div>
      <a href={release.apkUrl} onClick={() => trackAndroidDownloadClick({ version: release.version, versionCode: release.versionCode, source: 'download_page' })}
        className="flex min-h-[54px] w-full items-center justify-center gap-2.5 rounded-xl bg-[#075b43] px-4 text-[14px] font-bold text-white shadow-sm transition hover:bg-[#064b38] active:scale-[.99]">
        <Download size={18}/> Télécharger l’application
      </a>
      <div className="mt-2 flex items-center justify-center gap-2 text-[10px] text-slate-500 dark:text-slate-400"><span>Android</span><span aria-hidden="true">·</span><span>Version {release.version}</span><span aria-hidden="true">·</span><span>APK officiel Pata</span></div>
    </div>
  );
}
