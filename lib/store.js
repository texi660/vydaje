// Data v zařízení (IndexedDB). Ke každé změně se ve stejné transakci zapíše značka, podle které se pak synchronizuje.
import { RESET, merge, nextStamp, settingsDiff, settingsRecords, setSetting } from './merge.js';

const request = (r) => new Promise((ok, fail) => { r.onsuccess = () => ok(r.result); r.onerror = () => fail(r.error); });
const TABLES = ['transactions', 'settings', 'marks', 'sync'];

let opened;
const open = () => (opened ??= new Promise((ok, fail) => {
  const r = indexedDB.open('vydaje', 2);
  r.onupgradeneeded = (e) => {
    if (e.oldVersion < 1) {
      r.result.createObjectStore('transactions', { keyPath: 'id' });
      r.result.createObjectStore('settings');
    }
    r.result.createObjectStore('marks', { keyPath: 'name' });
    r.result.createObjectStore('sync');
  };
  r.onsuccess = () => { r.result.onversionchange = () => r.result.close(); ok(r.result); };
  r.onerror = () => fail(r.error);
  r.onblocked = () => fail(new Error('Starší verze aplikace je otevřená v jiném okně.'));
}));

async function write(run) {
  const db = await open();
  const t = db.transaction(TABLES, 'readwrite');
  const done = new Promise((ok, fail) => { t.oncomplete = () => ok(); t.onerror = t.onabort = () => fail(t.error || new Error('Zápis se nepovedl.')); });
  done.catch(() => {});
  let result;
  try {
    result = await run(Object.fromEntries(TABLES.map((n) => [n, t.objectStore(n)])));
  } catch (e) {
    try { t.abort(); } catch { /* transakce už skončila */ }
    throw e;
  }
  await done;
  return result;
}

// Nastavení, které právě drží aplikace v paměti. Změny se počítají proti němu,
// aby starší paměť nesmazala to, co mezitím přinesla synchronizace.
let base = {};

export async function loadAll() {
  const db = await open();
  const t = db.transaction(['transactions', 'settings']);
  const [transactions, settings] = await Promise.all([request(t.objectStore('transactions').getAll()), request(t.objectStore('settings').get('main'))]);
  base = structuredClone(settings || {});
  return { transactions, settings: settings || {} };
}

const DEVICE_ONLY = ['lastCategory', 'lastImport', 'lastBackup'];
const mark = async (db, name, change, reset, now = Date.now()) => {
  const old = await request(db.marks.get(name));
  db.marks.put({ name, x: false, ...change, m: Math.max(old?.m ?? 0, change.m), s: nextStamp(now, old, reset), d: true });
};

// auto = zařadila aplikace při importu, takže ustoupí ruční opravě z druhého zařízení.
export async function save(transactions, settings, auto = false) {
  const next = settings && structuredClone(settings);
  await write(async (db) => {
    const reset = await request(db.marks.get(RESET));
    for (const tx of transactions) {
      if (auto && (await request(db.marks.get(`t:${tx.id}`)))?.m === 1) continue;
      db.transactions.put(tx);
      await mark(db, `t:${tx.id}`, { m: auto ? 0 : 1 }, reset);
    }
    if (!next) return;
    let stored = await request(db.settings.get('main')) || {};
    for (const [name, value] of settingsDiff(base, next)) {
      stored = setSetting(stored, name, value);
      await mark(db, name, { m: 1, x: value === undefined }, reset);
    }
    for (const k of DEVICE_ONLY) if (next[k] !== undefined) stored[k] = next[k];
    db.settings.put(stored, 'main');
  });
  if (next) base = next;
}

export const remove = (id) => write(async (db) => {
  db.transactions.delete(id);
  await mark(db, `t:${id}`, { m: 1, x: true }, await request(db.marks.get(RESET)));
});

// Nahradí všechno. everywhere = platí i pro ostatní zařízení, jinak jen tady.
export async function replaceAll(transactions, settings, everywhere = false) {
  await write(async (db) => {
    const old = await request(db.marks.getAll());
    db.transactions.clear(); db.settings.clear(); db.marks.clear();
    const names = new Set([...transactions.map((t) => `t:${t.id}`), ...settingsRecords(settings).keys()]);
    let s = 1;
    if (everywhere) {
      s = old.reduce((n, r) => Math.max(n, r.s), Date.now()) + 1;
      db.marks.put({ name: RESET, s, m: 1, d: true });
      for (const r of old) if (r.name !== RESET && !names.has(r.name)) db.marks.put({ name: r.name, s: r.s, m: -1, x: true, d: true });
      s += 1;
    }
    transactions.forEach((t) => db.transactions.put(t));
    db.settings.put(settings, 'main');
    for (const name of names) db.marks.put({ name, s, m: 1, x: false, d: true });
  });
  base = structuredClone(settings);
}

// ---------- pro synchronizaci ----------
export async function getSync() {
  const db = await open();
  return request(db.transaction('sync').objectStore('sync').get('state'));
}
export const setSync = (change) => write(async (db) => {
  if (change === null) { db.sync.delete('state'); return; }
  const old = await request(db.sync.get('state'));
  if (old) db.sync.put({ ...old, ...change }, 'state'); // po odpojení už nic nezakládat
});

// Značky i s hodnotami. Data z doby před synchronizací značku nemají, dostanou nejstarší čas.
async function snapshot(db) {
  const [marks, transactions, settings] = await Promise.all([request(db.marks.getAll()), request(db.transactions.getAll()), request(db.settings.get('main'))]);
  const all = new Map(marks.map((r) => [r.name, r]));
  const values = settingsRecords(settings);
  for (const t of transactions) values.set(`t:${t.id}`, t);
  for (const [name, v] of values) all.set(name, { ...(all.get(name) || { name, s: 1, m: 1, x: false, d: true }), v });
  return { all, settings: settings || {} };
}

// Nové připojení: všechno se porovná znovu. Místní „smazat všude“ z dřívějška už neplatí.
export const connect = (state) => write(async (db) => {
  const { all } = await snapshot(db);
  db.marks.clear();
  for (const [name, { v, ...r }] of all) if (name !== RESET && r.m >= 0) db.marks.put({ ...r, d: true });
  db.sync.put({ ...state, fresh: true }, 'state');
});

export const applyRemote = (incoming, syncChange, vault) => write(async (db) => {
  const state = await request(db.sync.get('state'));
  if (state?.vault !== vault) return 0; // mezitím odpojeno
  const { all, settings } = await snapshot(db);
  const { values, marks } = merge(all, incoming, state.fresh);
  let next = settings;
  for (const [name, v] of values) {
    if (!name.startsWith('t:')) next = setSetting(next, name, v);
    else if (v === undefined) db.transactions.delete(name.slice(2));
    else db.transactions.put(v);
  }
  if (next !== settings) db.settings.put(next, 'main');
  for (const [name, r] of marks) {
    if (!r) { db.marks.delete(name); continue; }
    const { v, ...rest } = r;
    db.marks.put(rest);
  }
  db.sync.put({ ...state, ...syncChange }, 'state');
  return values.size;
});

export async function waiting() {
  const db = await open();
  const t = db.transaction(TABLES);
  const { all } = await snapshot(Object.fromEntries(TABLES.map((n) => [n, t.objectStore(n)])));
  // „Smazat všude“ jde první, aby ho druhé zařízení nevidělo až po nových datech.
  return [...all.values()].filter((r) => r.d).sort((a, b) => (b.name === RESET) - (a.name === RESET));
}
export const sent = (records) => write(async (db) => {
  for (const r of records) {
    const now = await request(db.marks.get(r.name));
    if (now && (now.s !== r.s || now.m !== r.m)) continue; // mezitím změněno, pošle se znovu
    if (r.m < 0) { db.marks.delete(r.name); continue; }
    const { v, ...rest } = r;
    db.marks.put({ ...rest, d: false });
  }
});
