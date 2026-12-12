'use client';

import { useEffect, useMemo, useState } from 'react';

let catalogCache = null;
let catalogCacheAt = 0;
let catalogPromise = null;
let catalogOwner = null;

async function loadPaymentCatalog(user) {
  const ownerKey = user?.uid || 'public';
  if (catalogCache && catalogOwner === ownerKey && Date.now() - catalogCacheAt < 10 * 60 * 1000) return catalogCache;
  if (catalogPromise && catalogOwner === ownerKey) return catalogPromise;
  catalogOwner = ownerKey;
  catalogPromise = (async () => {
    const headers = user ? { Authorization: 'Bearer ' + await user.getIdToken() } : {};
    const response = await fetch('/api/payments/catalog', { headers, cache: 'no-store' });
    const data = await response.json().catch(() => ({}));
    if (!response.ok || !data.success || !Array.isArray(data.countries)) {
      throw new Error(data.error || 'Impossible de charger les pays disponibles.');
    }
    const catalogCountries = Array.isArray(data.countries) ? data.countries : [];
    const cameroon = catalogCountries.find((item) => item.code === 'CM') || { code: 'CM', name: 'Cameroun', currency: 'XAF', operators: ['MTN Mobile Money', 'Orange Money'], operatorCodes: { 'MTN Mobile Money': 'mtn', 'Orange Money': 'orange' }, provider: 'FAPSHI' };
    const countries = [cameroon, ...catalogCountries.filter((item) => item.code !== 'CM')];
    const merged = { ...data, countries };
    catalogCache = merged;
    catalogCacheAt = Date.now();
    return merged;
  })();
  try { return await catalogPromise; }
  finally { catalogPromise = null; }
}

function localCurrency(value, currency) {
  const amount = Number(value);
  if (!Number.isFinite(amount)) return '—';
  try {
    return new Intl.NumberFormat(undefined, { style: 'currency', currency, maximumFractionDigits: 0 }).format(Math.round(amount));
  } catch {
    return Math.round(amount).toLocaleString() + ' ' + currency;
  }
}

export function PaymentMethodFields({ user, amountXAF = 0, value, onChange, disabled = false, title = 'Pays et moyen de paiement', mode = 'payin' }) {
  const [catalog, setCatalog] = useState(catalogCache && catalogOwner === (user?.uid || 'public') ? catalogCache : null);
  const [loading, setLoading] = useState(!catalog);
  const [error, setError] = useState('');
  const [catalogWarning, setCatalogWarning] = useState('');
  const [selection, setSelection] = useState(value || { countryCode: 'CM', currency: 'XAF', operator: '', operatorCode: '', phone: '' });

  useEffect(() => {
    let active = true;
    loadPaymentCatalog(user).then((data) => {
      if (!active) return;
      setCatalog(data);
      setError('');
      setCatalogWarning('');
      const countries = data.countries || [];
      const preferred = countries.find((item) => item.code === selection.countryCode) ||
        countries.find((item) => item.code === 'CM') || countries[0];
      if (preferred) {
        const next = {
          ...selection,
          countryCode: preferred.code,
          currency: preferred.currency,
          operator: preferred.operators.includes(selection.operator) ? selection.operator : (preferred.operators[0] || ''),
          operatorCode: (preferred.operatorCodes || {})[preferred.operators.includes(selection.operator) ? selection.operator : (preferred.operators[0] || '')] || '',
          provider: preferred.provider || (preferred.code === 'CM' ? 'FAPSHI' : ''),
        };
        setSelection(next);
        onChange?.(next);
      }
    }).catch((err) => {
      if (!active) return;
      const cameroon = { code: 'CM', name: 'Cameroun', currency: 'XAF', operators: ['MTN Mobile Money', 'Orange Money'], operatorCodes: { 'MTN Mobile Money': 'mtn', 'Orange Money': 'orange' }, provider: 'FAPSHI' };
      setCatalog({ countries: [cameroon], rates: { XAF: 1 } });
      setError('');
      setCatalogWarning('Le catalogue international est momentanément indisponible. Le paiement au Cameroun reste disponible.');
      const fallbackOperator = ['MTN Mobile Money', 'Orange Money'].includes(selection.operator) ? selection.operator : 'MTN Mobile Money';
      const next = { ...selection, countryCode: 'CM', currency: 'XAF', operator: fallbackOperator, operatorCode: fallbackOperator === 'Orange Money' ? 'orange' : 'mtn', provider: 'FAPSHI' };
      setSelection(next);
      onChange?.(next);
    })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [user]);

  const countries = catalog?.countries || [];
  const selectedCountry = useMemo(
    () => countries.find((item) => item.code === selection.countryCode) || null,
    [countries, selection.countryCode]
  );
  const rate = Number(catalog?.rates?.[selection.currency] || 0);
  const localAmount = rate > 0 ? Math.round(Number(amountXAF || 0) * rate) : 0;

  const update = (patch) => {
    const next = { ...selection, ...patch };
    setSelection(next);
    onChange?.(next);
  };

  return (
    <section className="space-y-3 rounded-xl border border-slate-200 bg-slate-50 p-3">
      <div>
        <h3 className="text-xs font-bold text-slate-800">{title}</h3>
        <p className="mt-1 text-[11px] leading-4 text-slate-500">Sélectionne d’abord ton pays. Les moyens disponibles et la devise sont chargés automatiquement.</p>
      </div>
      {catalogWarning && <p role="status" className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-[11px] leading-4 text-amber-800">{catalogWarning}</p>}
      {loading ? <p className="text-xs text-slate-500">Chargement des pays et des moyens de paiement…</p> : error ? (
        <p role="alert" className="text-xs text-red-600">{error}</p>
      ) : (
        <>
          <div className="grid gap-2 sm:grid-cols-2">
            <label className="block min-w-0">
              <span className="mb-1 block text-[11px] font-semibold text-slate-600">Pays</span>
              <select
                value={selection.countryCode}
                disabled={disabled || !countries.length}
                onChange={(event) => {
                  const country = countries.find((item) => item.code === event.target.value);
                  if (country) {
                    const operator = country.operators[0] || '';
                    update({ countryCode: country.code, currency: country.currency, operator, operatorCode: (country.operatorCodes || {})[operator] || '', provider: country.provider || '' });
                  }
                }}
                className="h-11 w-full rounded-xl border border-slate-200 bg-white px-3 text-sm text-slate-800 disabled:opacity-60"
              >
                {countries.map((country) => <option key={country.code} value={country.code}>{country.name}</option>)}
              </select>
            </label>
            <label className="block min-w-0">
              <span className="mb-1 block text-[11px] font-semibold text-slate-600">Réseau ou moyen disponible</span>
              <select
                value={selection.operator}
                disabled={disabled || !selectedCountry?.operators?.length}
                onChange={(event) => update({ operator: event.target.value, operatorCode: (selectedCountry?.operatorCodes || {})[event.target.value] || '' })}
                className="h-11 w-full rounded-xl border border-slate-200 bg-white px-3 text-sm text-slate-800 disabled:opacity-60"
              >
                {(selectedCountry?.operators || []).map((operator) => <option key={operator} value={operator}>{operator}</option>)}
              </select>
            </label>
          </div>
          <label className="block">
            <span className="mb-1 block text-[11px] font-semibold text-slate-600">Numéro de téléphone</span>
            <input
              type="tel"
              inputMode="tel"
              autoComplete="tel"
              value={selection.phone || ''}
              onChange={(event) => update({ phone: event.target.value })}
              placeholder="Numéro utilisé pour le paiement"
              disabled={disabled}
              className="h-11 w-full rounded-xl border border-slate-200 bg-white px-3 text-sm text-slate-800 placeholder:text-slate-400 disabled:opacity-60"
            />
          </label>
          {mode === 'payout' ? (
            <div className="rounded-lg border border-slate-200 bg-white px-3 py-2">
              <p className="text-[10px] text-slate-500">Réception des fonds</p>
              <p className="text-xs font-bold text-slate-800">{selection.currency || '—'} · {selection.operator || 'Réseau non sélectionné'}</p>
              <p className="mt-1 text-[10px] leading-4 text-slate-500">Les frais de retrait de ce réseau seront calculés et provisionnés avant les versements.</p>
            </div>
          ) : (
            <>
              <div className="flex items-center justify-between gap-3 rounded-lg border border-slate-200 bg-white px-3 py-2">
                <div>
                  <p className="text-[10px] text-slate-500">Devise du pays</p>
                  <p className="text-xs font-bold text-slate-800">{selection.currency || '—'}</p>
                </div>
                <div className="text-right">
                  <p className="text-[10px] text-slate-500">Estimation du total à payer</p>
                  <p className="text-sm font-extrabold text-slate-900">{rate > 0 ? localCurrency(localAmount, selection.currency) : 'Taux indisponible'}</p>
                </div>
              </div>
              <p className="text-[10px] leading-4 text-slate-400">L’estimation est indicative. Le serveur recalcule le montant avec le taux de change en vigueur au moment du paiement.</p>
            </>
          )}
        </>
      )}
    </section>
  );
}

export async function getPaymentQuote(user, payload) {
  if (!user) throw new Error('Connecte-toi pour calculer les frais.');
  const token = await user.getIdToken();
  const response = await fetch('/api/payments/quote', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
    body: JSON.stringify(payload || {}),
    cache: 'no-store',
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok || !result.success) throw new Error(result.error || 'Impossible de calculer les frais de cette opération.');
  return result;
}

export async function getUnifiedPaymentStatus(user, reference) {
  if (!user || !reference) throw new Error('Référence de paiement manquante.');
  const token = await user.getIdToken();
  const response = await fetch('/api/payments/status', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
    body: JSON.stringify({ reference, transId: reference }),
    cache: 'no-store',
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok || !result.success) throw new Error(result.error || 'Impossible de vérifier le paiement.');
  return result;
}

export async function continueUnifiedPayment(user, data) {
  if (!data?.success) throw new Error(data?.error || 'Le paiement n’a pas pu être préparé.');
  if (data.checkoutUrl) { window.location.assign(data.checkoutUrl); return data; }
  if (data.waveUrl) { window.location.assign(data.waveUrl); return data; }

  let current = data;
  if (current.status === 'OTP_REQUIRED') {
    const instruction = current.instructions
      || (current.ussdCode
        ? 'Compose ce code sur ton téléphone : ' + current.ussdCode + '\nPuis saisis le code de validation reçu.'
        : 'Saisis le code de validation reçu sur ton téléphone.');
    const otp = window.prompt(instruction);
    if (otp) {
      const token = await user.getIdToken();
      const response = await fetch('/api/payments/otp', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
        body: JSON.stringify({ reference: current.reference, otp: otp.trim() }),
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok || !result.success) throw new Error(result.error || 'Le code de validation n’a pas été accepté.');
      current = result;
      if (current.waveUrl) { window.location.assign(current.waveUrl); return current; }
    }
  }
  if (current.status === 'PENDING' || current.status === 'OTP_REQUIRED') {
    const instructions = current.instructions
      || (current.ussdCode
        ? 'Compose ce code sur ton téléphone : ' + current.ussdCode + '\nPuis confirme le paiement auprès de ton opérateur.'
        : 'Confirme la demande de paiement sur ton téléphone.');
    window.alert(instructions + '\n\nPata mettra ton opération à jour après confirmation du prestataire.');
  } else if (current.status === 'CONFIRMED') {
    window.alert('Paiement confirmé.');
  } else if (current.status === 'FAILED') {
    throw new Error('Le prestataire a refusé le paiement. Aucun solde ni objectif n’a été crédité.');
  }
  return current;
}
