// Všechna data leží jen v tomto zařízení (IndexedDB).
const request = (r) => new Promise((ok, fail) => { r.onsuccess = () => ok(r.result); r.onerror = () => fail(r.error); });

let opened;
const open = () => (opened ??= new Promise((ok, fail) => {
  const r = indexedDB.open('vydaje', 1);
  r.onupgradeneeded = () => {
    r.result.createObjectStore('transactions', { keyPath: 'id' });
    r.result.createObjectStore('settings');
  };
  r.onsuccess = () => ok(r.result);
  r.onerror = () => fail(r.error);
}));

async function write(run) {
  const db = await open();
  return new Promise((ok, fail) => {
    const t = db.transaction(['transactions', 'settings'], 'readwrite');
    t.oncomplete = () => ok();
    t.onerror = t.onabort = () => fail(t.error);
    run(t.objectStore('transactions'), t.objectStore('settings'));
  });
}

export async function loadAll() {
  const db = await open();
  const t = db.transaction(['transactions', 'settings']);
  const [transactions, settings] = await Promise.all([
    request(t.objectStore('transactions').getAll()),
    request(t.objectStore('settings').get('main')),
  ]);
  return { transactions, settings: settings || {} };
}

export const save = (transactions, settings) => write((tx, st) => { transactions.forEach((x) => tx.put(x)); if (settings) st.put(settings, 'main'); });
export const remove = (id) => write((tx) => tx.delete(id));
export const replaceAll = (transactions, settings) => write((tx, st) => { tx.clear(); st.clear(); transactions.forEach((x) => tx.put(x)); st.put(settings, 'main'); });
