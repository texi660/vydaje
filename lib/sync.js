// Synchronizace přes Firebase (REST, bez knihoven). Ven odchází jen zašifrovaný obsah a otisky názvů.
import { deriveKeys, docId, newKey, randomId, seal, unseal } from './vault.js';

const PAGE = 300;
const BATCH = 200;
const OVERLAP = 10_000; // jednou zpětně ověří posledních 10 s, kdyby se zápisy dvou zařízení potkaly

export class SyncError extends Error {
  constructor(code, detail) { super(detail || code); this.code = code; }
}

export function makeSync({ projectId, apiKey }, store, net = (...a) => fetch(...a)) {
  const root = `projects/${projectId}/databases/(default)/documents`;
  const api = 'https://firestore.googleapis.com/v1/';
  let token = null; // { id, until, uid }

  async function call(url, options) {
    let r;
    try { r = await net(url, { ...options, cache: 'no-store', referrerPolicy: 'strict-origin-when-cross-origin', signal: AbortSignal.timeout(25_000) }); } catch { throw new SyncError('offline'); }
    const body = await r.json().catch(() => null);
    if (r.ok) return body;
    const error = (Array.isArray(body) ? body[0] : body)?.error || {};
    throw Object.assign(new SyncError('server', `${r.status} ${error.message || ''}`), { status: r.status, reason: error.message || '', kind: error.status || '' });
  }

  // ---------- přihlášení ----------
  async function signIn(email, password) {
    try {
      const r = await call(`https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=${apiKey}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password, returnSecureToken: true }),
      });
      token = { id: r.idToken, until: Date.now() + (r.expiresIn - 120) * 1000, uid: r.localId };
      return { email, uid: r.localId, refresh: r.refreshToken };
    } catch (e) {
      if (/INVALID_LOGIN|INVALID_PASSWORD|EMAIL_NOT_FOUND|INVALID_EMAIL/.test(e.reason)) throw new SyncError('heslo');
      if (/TOO_MANY/.test(e.reason)) throw new SyncError('pokusy');
      throw e;
    }
  }
  async function idToken(session, force) {
    if (!force && token && token.uid === session.uid && token.until > Date.now()) return token.id;
    try {
      const r = await call(`https://securetoken.googleapis.com/v1/token?key=${apiKey}`, {
        method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: session.refresh }).toString(),
      });
      token = { id: r.id_token, until: Date.now() + (r.expires_in - 120) * 1000, uid: r.user_id };
      if (r.refresh_token !== session.refresh) {
        session.refresh = r.refresh_token;
        if (session.vault) await store.setSync({ refresh: r.refresh_token });
      }
      return token.id;
    } catch (e) {
      if (e.status === 400 || e.status === 403) throw new SyncError('prihlaseni');
      throw e;
    }
  }

  // ---------- databáze ----------
  async function db(session, path, body) {
    const go = async (force) => call(api + path, {
      method: body ? 'POST' : 'GET', headers: { Authorization: `Bearer ${await idToken(session, force)}`, ...(body && { 'Content-Type': 'application/json' }) }, body: body && JSON.stringify(body),
    });
    try {
      try { return await go(false); } catch (e) { if (e.status === 401) return await go(true); throw e; }
    } catch (e) {
      if (e.status === 401) throw new SyncError('prihlaseni');
      if (e.status === 403) throw new SyncError('pravidla');
      if (e.status === 429) throw new SyncError('limit');
      throw e;
    }
  }
  const account = (session) => `${root}/ucty/${session.uid}`;
  const records = (session, vault = session.vault) => `${account(session)}/trezor-${vault}`;
  const commit = (session, writes) => db(session, `${root}:commit`, { writes });

  // Hlavička: který trezor platí a vzorek, na kterém se pozná správný klíč.
  async function head(session) {
    try {
      const d = await db(session, account(session));
      return { vault: d.fields.v.stringValue, check: d.fields.d.bytesValue, updateTime: d.updateTime };
    } catch (e) {
      if (e.status === 404) return null;
      throw e;
    }
  }
  async function keysFor(text, h) {
    const keys = await deriveKeys(text);
    if (!keys) throw new SyncError('preklep');
    try { await unseal(keys, h.vault, h.check); } catch { throw new SyncError('jiny-klic'); }
    return keys;
  }

  // ---------- připojení ----------
  async function join(session, text) {
    const h = await head(session);
    if (!h) throw new SyncError('server', 'chybí hlavička');
    await store.connect({ ...session, vault: h.vault, keys: await keysFor(text, h) });
  }
  // old = hlavička, kterou nový klíč nahrazuje. Nahradí se jen ona, ne trezor založený mezitím jinde.
  async function create(session, text, old) {
    const vault = randomId();
    const keys = await deriveKeys(text);
    const check = await seal(keys, vault, { ok: true });
    try {
      await commit(session, [{
        update: { name: account(session), fields: { v: { stringValue: vault }, d: { bytesValue: check } } },
        currentDocument: old ? { updateTime: old.updateTime } : { exists: false },
      }]);
    } catch (e) {
      if (e.status === 409 || e.kind === 'FAILED_PRECONDITION') throw new SyncError('existuje');
      throw e;
    }
    await store.connect({ ...session, vault, keys, cleanup: old?.vault });
  }
  // Opětovné přihlášení stejného účtu na zařízení, které už klíč má.
  async function resume(session) {
    const state = await store.getSync();
    if (state?.uid !== session.uid || (await head(session))?.vault !== state.vault) return false;
    await store.setSync({ email: session.email, refresh: session.refresh });
    return true;
  }

  // ---------- přenos ----------
  const field = (doc, name) => doc.fields?.[name];
  async function pull(session) {
    const from = session.cursor;
    const recheck = from && !session.rechecked && Date.now() - session.cursorAt > OVERLAP * 3;
    let start = from && (recheck
      ? { values: [{ timestampValue: new Date(Date.parse(from.time) - OVERLAP).toISOString() }], before: true }
      : { values: [{ timestampValue: from.time }, { referenceValue: from.doc }], before: false });
    const incoming = [];
    let bad = 0;
    let last = null;
    for (;;) {
      const rows = (await db(session, `${account(session)}:runQuery`, { structuredQuery: {
        from: [{ collectionId: `trezor-${session.vault}` }],
        orderBy: [{ field: { fieldPath: 'u' }, direction: 'ASCENDING' }, { field: { fieldPath: '__name__' }, direction: 'ASCENDING' }],
        ...(start && { startAt: start }), limit: PAGE,
      } })).filter((r) => r.document).map((r) => r.document);
      for (const d of rows) {
        const id = d.name.split('/').at(-1);
        try {
          const [name, s, m, x, v] = await unseal(session.keys, `${session.vault}/${id}`, field(d, 'd').bytesValue);
          incoming.push({ name, s, m, x: !!x, v: v ?? undefined });
        } catch { bad++; }
      }
      if (rows.length) {
        last = { time: field(rows.at(-1), 'u').timestampValue, doc: rows.at(-1).name };
        start = { values: [{ timestampValue: last.time }, { referenceValue: last.doc }], before: false };
      }
      if (rows.length < PAGE) break;
    }
    const moved = last && (!from || last.doc !== from.doc || last.time !== from.time);
    const before = from ? session.bad || 0 : 0;
    const change = { fresh: false, bad: recheck ? Math.max(before, bad) : before + bad };
    if (moved) Object.assign(change, { cursor: last, cursorAt: Date.now(), rechecked: false });
    else if (recheck) change.rechecked = true;
    return store.applyRemote(incoming, change, session.vault);
  }

  async function push(session) {
    const all = await store.waiting();
    for (let i = 0; i < all.length; i += BATCH) {
      const part = all.slice(i, i + BATCH);
      await commit(session, await Promise.all(part.map(async (r) => {
        const id = await docId(session.keys, r.name);
        const name = `${records(session)}/${id}`;
        if (r.m < 0) return { delete: name };
        const d = await seal(session.keys, `${session.vault}/${id}`, [r.name, r.s, r.m, r.x ? 1 : 0, r.x ? null : r.v ?? null]);
        return { update: { name, fields: { d: { bytesValue: d } } }, updateTransforms: [{ fieldPath: 'u', setToServerValue: 'REQUEST_TIME' }] };
      })));
      await store.sent(part);
    }
    return all.length;
  }

  // Po výměně klíče smaže záznamy, které by už nikdo nepřečetl.
  async function cleanup(session) {
    for (;;) {
      const rows = (await db(session, `${account(session)}:runQuery`, { structuredQuery: { from: [{ collectionId: `trezor-${session.cleanup}` }], select: { fields: [{ fieldPath: '__name__' }] }, limit: BATCH } })).filter((r) => r.document);
      if (rows.length) await commit(session, rows.map((r) => ({ delete: r.document.name })));
      if (rows.length < BATCH) break;
    }
    await store.setSync({ cleanup: undefined });
  }

  async function run() {
    let session = await store.getSync();
    if (!session) return { changed: 0 };
    const h = await head(session);
    if (h?.vault !== session.vault) throw new SyncError('klic');
    const changed = await pull(session);
    session = await store.getSync();
    if (!session) return { changed };
    await push(session);
    if (session.cleanup) await cleanup(session);
    await store.setSync({ last: Date.now() });
    return { changed };
  }

  return { signIn, head, newKey, join, create, resume, run };
}
