export function createExpenseBatchDraftRow(id, date = new Date().toISOString().slice(0, 10)) {
  return {
    id: String(id || ''),
    amount: '',
    categoryId: 'food',
    note: '',
    date: String(date || '').slice(0, 10),
    incomeSourceId: 'all',
    paymentMethod: '',
  };
}

export function getExpenseBatchTotal(rows = []) {
  return (Array.isArray(rows) ? rows : []).reduce((sum, row) => sum + Math.max(0, Number(row?.amount) || 0), 0);
}

export function getExpenseBatchSourceTotals(rows = []) {
  const totals = {};
  for (const row of Array.isArray(rows) ? rows : []) {
    const sourceId = String(row?.incomeSourceId || 'all');
    if (!sourceId || sourceId === 'all') continue;
    totals[sourceId] = (totals[sourceId] || 0) + Math.max(0, Number(row?.amount) || 0);
  }
  return totals;
}

export function validateExpenseBatchRows(rows = [], options = {}) {
  const entries = Array.isArray(rows) ? rows : [];
  const sourceBalances = Array.isArray(options.sourceBalances) ? options.sourceBalances : [];
  if (!options.balancesReady) return { valid: false, error: 'Pata doit terminer la vérification des soldes avant la saisie multiple.' };
  if (!entries.length) return { valid: false, error: 'Ajoute au moins une dépense.' };
  if (entries.length > 30) return { valid: false, error: 'Une saisie multiple peut contenir au maximum 30 dépenses à la fois.' };
  for (let index = 0; index < entries.length; index += 1) {
    const row = entries[index] || {};
    const amount = Number(row.amount);
    if (!Number.isSafeInteger(amount) || amount <= 0) return { valid: false, error: 'Dépense ' + (index + 1) + ' : indique un montant entier supérieur à zéro.' };
    if (!String(row.categoryId || '').trim()) return { valid: false, error: 'Dépense ' + (index + 1) + ' : choisis une catégorie.' };
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(row.date || ''))) return { valid: false, error: 'Dépense ' + (index + 1) + ' : date invalide.' };
  }
  if (Number.isFinite(options.freeRemaining) && entries.length > options.freeRemaining) {
    return { valid: false, error: 'Il te reste ' + options.freeRemaining + ' enregistrement(s) sur ton compte gratuit ce mois-ci. Réduis le nombre de lignes ou passe à Premium.' };
  }

  const balanceById = new Map(sourceBalances.map((source) => [String(source.id), Math.max(0, Number(source.remaining) || 0)]));
  const sourceTotals = getExpenseBatchSourceTotals(entries);
  for (const [sourceId, amount] of Object.entries(sourceTotals)) {
    if (!balanceById.has(sourceId)) return { valid: false, error: 'Une source choisie n’est plus disponible. Actualise les soldes puis vérifie les lignes.' };
    if (amount > balanceById.get(sourceId)) {
      const source = sourceBalances.find((item) => String(item.id) === sourceId);
      return { valid: false, error: 'Les dépenses rattachées à « ' + (source?.source || 'ce revenu') + ' » totalisent ' + amount.toLocaleString('fr-FR') + ' FCFA, mais il ne reste que ' + balanceById.get(sourceId).toLocaleString('fr-FR') + ' FCFA.' };
    }
  }
  const total = getExpenseBatchTotal(entries);
  const availableTotal = sourceBalances.reduce((sum, source) => sum + Math.max(0, Number(source.remaining) || 0), 0);
  if (total > availableTotal) {
    return { valid: false, error: 'Le total de ' + total.toLocaleString('fr-FR') + ' FCFA dépasse les revenus disponibles (' + availableTotal.toLocaleString('fr-FR') + ' FCFA).' };
  }
  return { valid: true, error: '', total, sourceTotals };
}

/**
 * The row identity stays stable across retries. The server separately checks
 * a content fingerprint to refuse a changed row that already committed.
 */
export function getExpenseBatchIdempotencyKey(row = {}) {
  const stableRowId = String(row.id || '').trim().replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 100);
  if (!stableRowId) throw new Error('Identifiant de ligne manquant pour la saisie multiple.');
  return 'batch_' + stableRowId;
}

export function getExpenseBatchFingerprint(row = {}) {
  const content = [
    row.amount,
    row.categoryId,
    row.date,
    row.note,
    row.incomeSourceId || 'all',
    ...(Array.isArray(row.incomeSourceIds) && row.incomeSourceIds.length
      ? ['sources:' + row.incomeSourceIds.map(String).join(',')]
      : []),
    row.paymentMethod || '',
  ].map((value) => String(value ?? '').trim()).join('\u001f');
  let hash = 2166136261;
  for (let index = 0; index < content.length; index += 1) {
    hash ^= content.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return 'fp_' + (hash >>> 0).toString(36).padStart(7, '0');
}

/**
 * Prépare une régularisation groupée : le total est distribué aussi également
 * que possible entre les catégories, sans perdre les FCFA restants.
 *
 * amountMode="remaining" interprète le montant saisi comme le solde réel
 * restant sur les sources sélectionnées et déduit les dépenses à régulariser.
 */
export function buildGroupedExpensePlan(options = {}) {
  const categories = [...new Set((Array.isArray(options.categoryIds) ? options.categoryIds : [])
    .map((value) => String(value || '').trim()).filter(Boolean))];
  const sourceIds = [...new Set((Array.isArray(options.sourceIds) ? options.sourceIds : [])
    .map((value) => String(value || '').trim()).filter(Boolean))];
  const availableSources = Array.isArray(options.availableSources) ? options.availableSources : [];

  if (!categories.length) return { valid: false, error: 'Sélectionne au moins une catégorie de dépense.' };
  if (categories.length > 30) return { valid: false, error: 'Tu peux répartir une dépense groupée sur 30 catégories au maximum.' };
  if (!sourceIds.length) return { valid: false, error: 'Choisis au moins une source de revenu pour financer ces dépenses.' };
  if (sourceIds.length > 30) return { valid: false, error: 'Tu peux sélectionner au maximum 30 sources de revenus.' };

  const sourcesById = new Map(availableSources.map((source) => [String(source.id), source]));
  const selectedSources = sourceIds.map((id) => sourcesById.get(id));
  if (selectedSources.some((source) => !source || source.balanceAvailable !== true
    || !Number.isSafeInteger(Number(source.remaining)) || Number(source.remaining) <= 0)) {
    return { valid: false, error: 'Une source sélectionnée n’est plus disponible. Actualise les soldes puis vérifie ta sélection.' };
  }

  const availableTotal = selectedSources.reduce((sum, source) => sum + Math.max(0, Number(source.remaining) || 0), 0);
  const amountMode = options.amountMode === 'remaining' ? 'remaining' : 'spent';
  const rawEnteredAmount = amountMode === 'remaining' ? options.remainingAmount : options.amount;
  if (rawEnteredAmount == null || String(rawEnteredAmount).trim() === '') {
    return { valid: false, error: amountMode === 'remaining'
      ? 'Indique le solde qui te reste réellement. Saisis 0 si tu n’as plus rien.'
      : 'Indique le montant que tu as dépensé.' };
  }
  const enteredAmount = Number(rawEnteredAmount);
  if (!Number.isSafeInteger(enteredAmount) || enteredAmount < 0) {
    return { valid: false, error: amountMode === 'remaining'
      ? 'Indique le montant entier qui te reste réellement sur les sources sélectionnées.'
      : 'Indique le montant entier que tu as dépensé.' };
  }

  const total = amountMode === 'remaining' ? availableTotal - enteredAmount : enteredAmount;
  if (amountMode === 'remaining' && enteredAmount > availableTotal) {
    return { valid: false, error: 'Le solde restant saisi dépasse le montant actuellement disponible sur les sources sélectionnées.' };
  }
  if (!Number.isSafeInteger(total) || total <= 0) {
    return { valid: false, error: 'Le montant à régulariser doit être supérieur à zéro.' };
  }
  if (total > availableTotal) {
    return { valid: false, error: 'Le montant à régulariser dépasse le solde disponible des sources sélectionnées (' + availableTotal.toLocaleString('fr-FR') + ' FCFA).' };
  }
  if (total < categories.length) {
    return { valid: false, error: 'Le montant est trop faible pour attribuer au moins 1 FCFA à chacune des catégories sélectionnées.' };
  }

  const baseAmount = Math.floor(total / categories.length);
  const remainder = total % categories.length;
  const rows = categories.map((categoryId, index) => ({
    categoryId,
    amount: baseAmount + (index < remainder ? 1 : 0),
  }));

  return {
    valid: true,
    error: '',
    amountMode,
    total,
    availableTotal,
    remainingAfter: availableTotal - total,
    sourceIds,
    sourceNames: selectedSources.map((source) => source.source || source.person || 'Revenu'),
    rows,
  };
}
