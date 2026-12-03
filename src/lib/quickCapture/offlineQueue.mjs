const DB_NAME = 'pata-offline-operations';
const STORE_NAME = 'operations';
const FINANCIAL_STORE_NAME = 'financial_operations';
const SNAPSHOT_STORE_NAME = 'snapshots';
const DB_VERSION = 3;

function openQueueDatabase() {
  if (typeof indexedDB === 'undefined') {
    return Promise.reject(new Error('Le stockage hors connexion n’est pas disponible sur cet appareil.'));
  }
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const database = request.result;
      if (!database.objectStoreNames.contains(STORE_NAME)) {
        const store = database.createObjectStore(STORE_NAME, { keyPath: 'id' });
        store.createIndex('uid', 'uid', { unique: false });
        store.createIndex('capturedAt', 'capturedAt', { unique: false });
      }
      if (!database.objectStoreNames.contains(FINANCIAL_STORE_NAME)) {
        const store = database.createObjectStore(FINANCIAL_STORE_NAME, { keyPath: 'id' });
        store.createIndex('uid', 'uid', { unique: false });
        store.createIndex('kind', 'kind', { unique: false });
        store.createIndex('capturedAt', 'capturedAt', { unique: false });
      }
      if (!database.objectStoreNames.contains(SNAPSHOT_STORE_NAME)) {
        const store = database.createObjectStore(SNAPSHOT_STORE_NAME, { keyPath: 'key' });
        store.createIndex('uid', 'uid', { unique: false });
        store.createIndex('updatedAt', 'updatedAt', { unique: false });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error('Impossible d’ouvrir la file hors connexion.'));
    request.onblocked = () => reject(new Error('La file hors connexion est utilisée par un autre onglet.'));
  });
}

function requestResult(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error('Échec du stockage hors connexion.'));
  });
}

export async function enqueueOfflineCapture({ uid, payload, nativeCaptureId = '', sharedImageData = '', capturedAt = new Date().toISOString() }) {
  if (!uid || !payload || !payload.idempotencyKey) {
    throw new Error('Compte ou identifiant de saisie manquant pour la sauvegarde hors connexion.');
  }
  const database = await openQueueDatabase();
  try {
    const transaction = database.transaction(STORE_NAME, 'readwrite');
    const committed = new Promise((resolve, reject) => {
      transaction.oncomplete = resolve;
      transaction.onerror = () => reject(transaction.error || new Error('La saisie n’a pas été conservée sur cet appareil.'));
      transaction.onabort = () => reject(transaction.error || new Error('La sauvegarde locale a été interrompue.'));
    });
    // Avoid an unhandled rejection if the individual put request fails first.
    committed.catch(() => {});
    const record = {
      id: String(payload.idempotencyKey),
      uid: String(uid),
      payload,
      nativeCaptureId: String(nativeCaptureId || ''),
      sharedImageData: String(sharedImageData || ''),
      capturedAt,
      attempts: 0,
    };
    await requestResult(transaction.objectStore(STORE_NAME).put(record));
    await committed;
    return record;
  } finally {
    database.close();
  }
}

export async function listOfflineCaptures(uid) {
  if (!uid) return [];
  const database = await openQueueDatabase();
  try {
    const transaction = database.transaction(STORE_NAME, 'readonly');
    const request = transaction.objectStore(STORE_NAME).index('uid').getAll(String(uid));
    const rows = await requestResult(request);
    return (Array.isArray(rows) ? rows : []).sort((a, b) => String(a.capturedAt).localeCompare(String(b.capturedAt)));
  } finally {
    database.close();
  }
}

export async function removeOfflineCapture(id) {
  if (!id) return;
  const database = await openQueueDatabase();
  try {
    const transaction = database.transaction(STORE_NAME, 'readwrite');
    transaction.objectStore(STORE_NAME).delete(String(id));
    await new Promise((resolve, reject) => {
      transaction.oncomplete = resolve;
      transaction.onerror = () => reject(transaction.error || new Error('Impossible de retirer une saisie synchronisée.'));
      transaction.onabort = () => reject(transaction.error || new Error('La suppression locale a été interrompue.'));
    });
  } finally {
    database.close();
  }
}


export function notifyOfflineFinancialQueueChanged() {
  if (typeof window !== 'undefined') window.dispatchEvent(new Event('pata:offline-financial-queue-updated'));
}

export async function enqueueOfflineFinancialOperation({ uid, kind, localId, payload, capturedAt = new Date().toISOString() }) {
  if (!uid || !['expense', 'income', 'cotisation_create', 'cotisation_join'].includes(kind) || !localId || !payload) {
    throw new Error('Opération financière incomplète : impossible de la conserver hors connexion.');
  }
  const database = await openQueueDatabase();
  const record = {
    id: String(localId), uid: String(uid), kind, localId: String(localId),
    payload, capturedAt, updatedAt: capturedAt, status: 'pending', attempts: 0, lastError: '',
  };
  try {
    const transaction = database.transaction(FINANCIAL_STORE_NAME, 'readwrite');
    const completed = new Promise((resolve, reject) => {
      transaction.oncomplete = resolve;
      transaction.onerror = () => reject(transaction.error || new Error('L’opération n’a pas été conservée sur cet appareil.'));
      transaction.onabort = () => reject(transaction.error || new Error('La sauvegarde locale a été interrompue.'));
    });
    completed.catch(() => {});
    await requestResult(transaction.objectStore(FINANCIAL_STORE_NAME).put(record));
    await completed;
    notifyOfflineFinancialQueueChanged();
    return record;
  } finally {
    database.close();
  }
}

export async function listOfflineFinancialOperations(uid) {
  if (!uid) return [];
  const database = await openQueueDatabase();
  try {
    const transaction = database.transaction(FINANCIAL_STORE_NAME, 'readonly');
    const rows = await requestResult(transaction.objectStore(FINANCIAL_STORE_NAME).index('uid').getAll(String(uid)));
    return (Array.isArray(rows) ? rows : []).sort((a, b) => String(a.capturedAt).localeCompare(String(b.capturedAt)));
  } finally {
    database.close();
  }
}

export async function updateOfflineFinancialOperation(id, patch = {}) {
  if (!id) return null;
  const database = await openQueueDatabase();
  try {
    const transaction = database.transaction(FINANCIAL_STORE_NAME, 'readwrite');
    const store = transaction.objectStore(FINANCIAL_STORE_NAME);
    const request = store.get(String(id));
    let updated = null;
    const completed = new Promise((resolve, reject) => {
      request.onsuccess = () => {
        if (!request.result) return;
        updated = { ...request.result, ...patch, updatedAt: new Date().toISOString() };
        store.put(updated);
      };
      request.onerror = () => reject(request.error || new Error('Impossible de retrouver l’opération locale.'));
      transaction.oncomplete = resolve;
      transaction.onerror = () => reject(transaction.error || new Error('Impossible de mettre à jour l’opération locale.'));
      transaction.onabort = () => reject(transaction.error || new Error('La mise à jour locale a été interrompue.'));
    });
    await completed;
    notifyOfflineFinancialQueueChanged();
    return updated;
  } finally {
    database.close();
  }
}

export async function removeOfflineFinancialOperation(id) {
  if (!id) return;
  const database = await openQueueDatabase();
  try {
    const transaction = database.transaction(FINANCIAL_STORE_NAME, 'readwrite');
    transaction.objectStore(FINANCIAL_STORE_NAME).delete(String(id));
    await new Promise((resolve, reject) => {
      transaction.oncomplete = resolve;
      transaction.onerror = () => reject(transaction.error || new Error('Impossible de retirer une opération synchronisée.'));
      transaction.onabort = () => reject(transaction.error || new Error('La suppression locale a été interrompue.'));
    });
    notifyOfflineFinancialQueueChanged();
  } finally {
    database.close();
  }
}


export async function saveOfflineSnapshot(uid, name, value) {
  if (!uid || !name || value === undefined) throw new Error('Cache local incomplet.');
  const database = await openQueueDatabase();
  try {
    const transaction = database.transaction(SNAPSHOT_STORE_NAME, 'readwrite');
    const completed = new Promise((resolve, reject) => {
      transaction.oncomplete = resolve;
      transaction.onerror = () => reject(transaction.error || new Error('Impossible de conserver les données consultées.'));
      transaction.onabort = () => reject(transaction.error || new Error('La sauvegarde locale a été interrompue.'));
    });
    completed.catch(() => {});
    transaction.objectStore(SNAPSHOT_STORE_NAME).put({
      key: String(uid) + ':' + String(name),
      uid: String(uid),
      name: String(name),
      value,
      updatedAt: new Date().toISOString(),
    });
    await completed;
    return true;
  } finally {
    database.close();
  }
}

export async function getOfflineSnapshot(uid, name, maxAgeMs = 30 * 24 * 60 * 60 * 1000) {
  if (!uid || !name) return null;
  const database = await openQueueDatabase();
  try {
    const transaction = database.transaction(SNAPSHOT_STORE_NAME, 'readonly');
    const request = transaction.objectStore(SNAPSHOT_STORE_NAME).get(String(uid) + ':' + String(name));
    const row = await requestResult(request);
    if (!row) return null;
    const updatedAt = Date.parse(row.updatedAt || '');
    if (!Number.isFinite(updatedAt) || Date.now() - updatedAt > maxAgeMs) return null;
    return row.value ?? null;
  } finally {
    database.close();
  }
}
