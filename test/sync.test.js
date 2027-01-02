import test from 'node:test';
import assert from 'node:assert/strict';
import { IDBFactory, IDBKeyRange } from 'fake-indexeddb';
import { makeSync } from '../lib/sync.js';
import { newKey, readKey } from '../lib/vault.js';
import { fakeFirebase } from './fake-firebase.js';

globalThis.IDBKeyRange = IDBKeyRange;
const tx = (id, change = {}) => ({ id, source: 'revolut', date: '2026-12-01', time: '10:00:00', amount: -12345, currency: 'CZK', title: 'Lidl Brno', note: '', hint: 'expense', category: 'jidlo', ...change });

// Každé zařízení má vlastní databázi a vlastní kopii modulu store.js.
let n = 0;
async function device(cloud, before) {
  const factory = new IDBFactory();
  const store = {};
  const module = await import(`../lib/store.js?zarizeni=${++n}`);
  const use = (f) => (...a) => { globalThis.indexedDB = factory; return f(...a); };
  for (const [k, f] of Object.entries(module)) store[k] = use(f);
  if (before) await before(factory);
  await store.loadAll();
  const sync = makeSync({ projectId: 'p', apiKey: 'k' }, store, cloud.fetch);
  const d = {
    store, sync, run: () => sync.run(),
    list: async () => (await store.loadAll()).transactions.sort((a, b) => (a.id < b.id ? -1 : 1)),
    settings: async () => (await store.loadAll()).settings,
    set: async (change) => store.save([], { ...(await store.loadAll()).settings, ...change }),
    login: () => sync.signIn('ja@example.com', 'tajne-heslo'),
  };
  return d;
}
async function pair(prepareA, prepareB) {
  const cloud = fakeFirebase();
  const a = await device(cloud);
  const b = await device(cloud);
  await prepareA?.(a);
  await prepareB?.(b);
  const key = await newKey();
  await a.sync.create(await a.login(), key, null);
  await a.run();
  await b.sync.join(await b.login(), key);
  await b.run();
  await a.run();
  return { cloud, a, b, key };
}
const same = async (a, b) => {
  const pick = async (d) => { const { rules = {}, budgets = {}, ownName = '' } = await d.settings(); return { list: await d.list(), rules, budgets, ownName }; };
  assert.deepEqual(await pick(a), await pick(b));
};
const wait = (ms = 3) => new Promise((ok) => setTimeout(ok, ms));

test('klíč: překlep se pozná, zápis bez pomlček a malými písmeny projde', async () => {
  const key = await newKey();
  assert.match(key, /^([0-9A-Z]{4}-){6}[0-9A-Z]{4}$/);
  assert.ok(await readKey(` ${key.toLowerCase().replaceAll('-', ' ')} `));
  const wrong = (key[0] === 'A' ? 'B' : 'A') + key.slice(1);
  assert.equal(await readKey(wrong), null);
  assert.equal(await readKey(key.slice(0, -1)), null);
});

test('pohyby, pravidla, rozpočty i jméno se objeví na druhém zařízení, nastavení zařízení ne', async () => {
  const { a, b } = await pair(async (d) => {
    await d.store.save([tx('1'), tx('2')], { rules: { 'out:lidl': 'jidlo' }, budgets: { celkem: 100 }, ownName: 'Jan Novák', lastBackup: 5 });
  });
  await same(a, b);
  assert.equal((await b.list()).length, 2);
  assert.equal((await b.settings()).lastBackup, undefined);
});

test('v úložišti není nic čitelného', async () => {
  const { cloud, key } = await pair((d) => d.store.save([tx('1', { title: 'Tajny obchod' })], { ownName: 'Jan Novák', rules: { 'out:tajny obchod': 'zdravi' } }));
  const all = JSON.stringify([...cloud.docs.values()]) + cloud.raw.join('');
  const decoded = [...cloud.docs.values()].map((d) => atob(d.fields.d.bytesValue)).join('');
  for (const word of ['Tajny', 'tajny', 'Novák', 'zdravi', '12345', 'CZK', 'out:', key, key.replaceAll('-', '')]) assert.ok(!all.includes(word) && !decoded.includes(word), word);
});

test('data z obou zařízení se při prvním připojení spojí, stejný výpis bez duplicit', async () => {
  const { a, b } = await pair((d) => d.store.save([tx('1'), tx('2')], null, true), (d) => d.store.save([tx('2'), tx('3')], null, true));
  await same(a, b);
  assert.deepEqual((await a.list()).map((t) => t.id), ['1', '2', '3']);
});

test('platí pozdější úprava', async () => {
  const { a, b } = await pair((d) => d.store.save([tx('1')]));
  await a.store.save([tx('1', { category: 'nakupy' })]);
  await wait();
  await b.store.save([tx('1', { category: 'zabava' })]);
  await b.run(); await a.run(); await b.run();
  await same(a, b);
  assert.equal((await a.list())[0].category, 'zabava');
});

test('ruční opravu nepřepíše pozdější import, ať se synchronizuje v jakémkoliv pořadí', async () => {
  for (const order of ['ab', 'ba']) {
    const { a, b } = await pair();
    await a.store.save([tx('1', { category: 'nakupy' })]);
    await wait();
    await b.store.save([tx('1')], null, true);
    for (const d of [...order, ...order]) await (d === 'a' ? a : b).run();
    await same(a, b);
    assert.equal((await b.list())[0].category, 'nakupy');
  }
});

test('pravidla a rozpočty se slučují po jednom', async () => {
  const { a, b } = await pair();
  await a.set({ rules: { 'out:alza': 'nakupy' }, budgets: { jidlo: 500 } });
  await b.set({ rules: { 'out:dm': 'jidlo' }, budgets: { doprava: 300 } });
  await a.run(); await b.run(); await a.run();
  await same(a, b);
  assert.equal(Object.keys((await a.settings()).rules).length, 2);
  await a.set({ budgets: { doprava: 300 } });
  await a.run(); await b.run();
  assert.deepEqual((await b.settings()).budgets, { doprava: 300 });
});

test('uložení se starší pamětí nesmaže, co mezitím přinesla synchronizace', async () => {
  const { a, b } = await pair();
  const memory = await b.settings();
  await a.set({ rules: { 'out:alza': 'nakupy' } });
  await a.run(); await b.run();
  await b.store.save([], { ...memory, rules: { 'out:dm': 'jidlo' } });
  await b.run(); await a.run();
  await same(a, b);
  assert.equal(Object.keys((await a.settings()).rules).length, 2);
});

test('smazaný pohyb zmizí i na druhém zařízení', async () => {
  const { a, b } = await pair((d) => d.store.save([tx('1'), tx('2')]));
  await a.store.remove('1');
  await a.run(); await b.run(); await a.run();
  await same(a, b);
  assert.equal((await b.list()).length, 1);
});

test('změny bez internetu počkají a odešlou se', async () => {
  const { cloud, a, b } = await pair();
  cloud.offline = true;
  await a.store.save([tx('1')]);
  await assert.rejects(a.run(), { code: 'offline' });
  assert.equal((await a.store.waiting()).length, 1);
  cloud.offline = false;
  await a.run(); await b.run();
  await same(a, b);
  assert.equal((await a.store.waiting()).length, 0);
});

test('smazat všude: zmizí i neodeslané starší změny, nový import stejného výpisu projde', async () => {
  const { cloud, a, b } = await pair((d) => d.store.save([tx('1'), tx('2')]));
  await b.store.save([tx('3')]);
  await wait();
  await a.store.replaceAll([], {}, true);
  await a.run(); await b.run(); await a.run();
  await same(a, b);
  assert.equal((await b.list()).length, 0);
  assert.equal(cloud.docs.size, 2); // hlavička a záznam o smazání
  await b.store.save([tx('1')], null, true);
  await b.run(); await a.run();
  await same(a, b);
  assert.equal((await a.list()).length, 1);
});

test('obnovení zálohy nahradí data na obou zařízeních', async () => {
  const { a, b } = await pair((d) => d.store.save([tx('1'), tx('2')], { budgets: { jidlo: 1 } }));
  await a.store.replaceAll([tx('2', { category: 'zabava' }), tx('9')], { budgets: { doprava: 2 } }, true);
  await a.run(); await b.run(); await a.run();
  await same(a, b);
  assert.deepEqual((await b.list()).map((t) => t.id), ['2', '9']);
  assert.deepEqual((await b.settings()).budgets, { doprava: 2 });
});

test('záloha obnovená před připojením nesmaže data v úložišti', async () => {
  const { a, b } = await pair((d) => d.store.save([tx('1')]), (d) => d.store.replaceAll([tx('1', { category: 'zabava' }), tx('2')], {}));
  await same(a, b);
  assert.deepEqual((await a.list()).map((t) => t.id + t.category), ['1jidlo', '2jidlo']);
});

test('zařízení připojené po „smazat všude“ o svoje data nepřijde', async () => {
  const { cloud, a, key } = await pair((d) => d.store.save([tx('1')]));
  const c = await device(cloud);
  await c.store.save([tx('7')]);
  await wait();
  await a.store.replaceAll([], {}, true);
  await a.run();
  await c.sync.join(await c.login(), key);
  await c.run(); await a.run();
  await same(a, c);
  assert.equal((await a.list()).length, 1);
});

test('nový klíč: starý trezor se uklidí, druhé zařízení o něj požádá a připojí svá data', async () => {
  const { cloud, a, b } = await pair((d) => d.store.save([tx('1')]));
  await b.store.save([tx('2')]);
  const key = await newKey();
  const session = await a.login();
  const old = await a.sync.head(session);
  await a.sync.create(session, key, old);
  await a.run();
  assert.ok(![...cloud.docs.keys()].some((k) => k.includes(`trezor-${old.vault}`)));
  await assert.rejects(b.run(), { code: 'klic' });
  await assert.rejects(b.sync.join(await b.login(), await newKey()), { code: 'jiny-klic' });
  await b.sync.join(await b.login(), key);
  await b.run(); await a.run();
  await same(a, b);
  assert.equal((await a.list()).length, 2);
});

test('přihlášení: špatné heslo, vypršelý token, odvolaný přístup, opětovné přihlášení bez klíče', async () => {
  const { cloud, a, b } = await pair((d) => d.store.save([tx('1')]));
  await assert.rejects(a.sync.signIn('ja@example.com', 'x'), { code: 'heslo' });
  cloud.expireTokens();
  await a.run();
  cloud.expireTokens();
  cloud.revoked = true;
  await assert.rejects(a.run(), { code: 'prihlaseni' });
  cloud.revoked = false;
  assert.equal(await a.sync.resume(await a.login()), true);
  await a.run();
  await same(a, b);
  cloud.limit = true;
  await assert.rejects(a.run(), { code: 'limit' });
});

test('dvě zařízení nezaloží dva trezory zároveň', async () => {
  const cloud = fakeFirebase();
  const a = await device(cloud);
  const b = await device(cloud);
  await a.sync.create(await a.login(), await newKey(), null);
  await assert.rejects(b.sync.create(await b.login(), await newKey(), null), { code: 'existuje' });
});

test('klidová synchronizace čte dva dokumenty, 1 000 pohybů projde po stránkách', async () => {
  const many = Array.from({ length: 1000 }, (_, i) => tx(`m${String(i).padStart(4, '0')}`));
  const { cloud, a, b } = await pair((d) => d.store.save(many, null, true));
  await same(a, b);
  await a.run();
  const { reads, writes } = cloud;
  await a.run();
  assert.equal(cloud.reads - reads, 2);
  assert.equal(cloud.writes, writes);
});

test('data ze starší verze aplikace přežijí aktualizaci a synchronizují se', async () => {
  const cloud = fakeFirebase();
  const a = await device(cloud, (factory) => new Promise((ok, fail) => {
    const r = factory.open('vydaje', 1);
    r.onerror = () => fail(r.error);
    r.onupgradeneeded = () => { r.result.createObjectStore('transactions', { keyPath: 'id' }); r.result.createObjectStore('settings'); };
    r.onsuccess = () => {
      const t = r.result.transaction(['transactions', 'settings'], 'readwrite');
      t.objectStore('transactions').put(tx('1'));
      t.objectStore('settings').put({ budgets: { jidlo: 7 }, lastImport: 1 }, 'main');
      t.oncomplete = () => { r.result.close(); ok(); };
    };
  }));
  assert.equal((await a.list()).length, 1);
  const b = await device(cloud);
  const key = await newKey();
  await a.sync.create(await a.login(), key, null);
  await a.run();
  await b.sync.join(await b.login(), key);
  await b.run();
  await same(a, b);
  assert.deepEqual((await b.settings()).budgets, { jidlo: 7 });
});

test('náhodné změny na třech zařízeních skončí stejně', async () => {
  let seed = 7;
  const rnd = (k) => (seed = (seed * 48271) % 2147483647) % k;
  const { cloud, a, b, key } = await pair();
  const c = await device(cloud);
  await c.sync.join(await c.login(), key);
  const all = [a, b, c];
  for (let i = 0; i < 150; i++) {
    const d = all[rnd(3)];
    const id = `n${rnd(8)}`;
    const what = rnd(12);
    if (what < 4) await d.store.save([tx(id, { category: ['jidlo', 'nakupy', 'zabava'][rnd(3)] })]);
    else if (what < 5) await d.store.save([tx(id)], null, true);
    else if (what < 6) await d.store.remove(id);
    else if (what < 7) await d.set({ rules: { [`out:${rnd(4)}`]: 'jidlo' } });
    else if (what < 8 && rnd(4) === 0) await d.store.replaceAll([tx(id)], { budgets: { jidlo: i } }, true);
    else await d.run();
  }
  for (let i = 0; i < 3; i++) for (const d of all) await d.run();
  await same(a, b);
  await same(a, c);
});

test('potvrzení z fronty a „pokaždé se zeptat“ dorazí na druhé zařízení', async () => {
  const { a, b } = await pair(async (d) => d.store.save([tx('1', { check: true }), tx('2', { title: 'Alza.cz', category: 'nakupy', check: true })], {}, true),
    async (d) => d.store.save([tx('1', { check: true })], {}, true));
  await wait();
  await a.store.save([tx('1', { category: 'nakupy', check: false })], { rules: { 'out:lidl': 'nakupy', 'out:alza': 'ask' } });
  await a.run(); await b.run();
  await same(a, b);
  assert.deepEqual((await b.list()).map((t) => [t.category, t.check]), [['nakupy', false], ['nakupy', true]]);
  assert.equal((await b.settings()).rules['out:alza'], 'ask');
});
