// Napodobenina Firebase v paměti: přihlášení, obnovení tokenu, commit a runQuery v rozsahu, který aplikace používá.
export function fakeFirebase({ email = 'ja@example.com', password = 'tajne-heslo', uid = 'U1' } = {}) {
  const docs = new Map();
  const state = { docs, offline: false, limit: false, reads: 0, writes: 0, revoked: false, raw: [] };
  let clock = Date.parse('2027-01-02T10:00:00Z');
  let tokens = 1;
  const reply = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  const fail = (status, kind, message = kind) => reply(status, { error: { code: status, status: kind, message } });
  const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

  state.fetch = async (url, { method = 'GET', headers = {}, body } = {}) => {
    if (state.offline) throw new TypeError('Failed to fetch');
    state.raw.push(String(body ?? ''));
    const u = new URL(url);
    if (u.host === 'identitytoolkit.googleapis.com') {
      const b = JSON.parse(body);
      if (b.email !== email || b.password !== password) return fail(400, 'INVALID_ARGUMENT', 'INVALID_LOGIN_CREDENTIALS');
      state.raw.pop();
      return reply(200, { idToken: `t${tokens}`, refreshToken: 'r1', expiresIn: '3600', localId: uid });
    }
    if (u.host === 'securetoken.googleapis.com') {
      if (state.revoked) return fail(400, 'INVALID_ARGUMENT', 'TOKEN_EXPIRED');
      return reply(200, { id_token: `t${tokens}`, refresh_token: 'r1', expires_in: '3600', user_id: uid });
    }
    if (new Headers(headers).get('Authorization') !== `Bearer t${tokens}`) return fail(401, 'UNAUTHENTICATED');
    if (state.limit) return fail(429, 'RESOURCE_EXHAUSTED');
    const path = decodeURIComponent(u.pathname).replace('/v1/', '');
    const allowed = (p) => p.includes(`/documents/ucty/${uid}`);
    if (method === 'GET') {
      if (!allowed(path)) return fail(403, 'PERMISSION_DENIED');
      state.reads++;
      return docs.has(path) ? reply(200, docs.get(path)) : fail(404, 'NOT_FOUND');
    }
    const data = JSON.parse(body);
    if (path.endsWith(':commit')) {
      clock += 5;
      const time = new Date(clock).toISOString();
      for (const w of data.writes) {
        const name = w.delete || w.update.name;
        if (!allowed(name)) return fail(403, 'PERMISSION_DENIED');
        const c = w.currentDocument;
        if (c?.exists === false && docs.has(name)) return fail(409, 'ALREADY_EXISTS');
        if (c?.updateTime && docs.get(name)?.updateTime !== c.updateTime) return fail(400, 'FAILED_PRECONDITION');
      }
      for (const w of data.writes) {
        state.writes++;
        if (w.delete) { docs.delete(w.delete); continue; }
        const fields = { ...w.update.fields };
        for (const t of w.updateTransforms || []) fields[t.fieldPath] = { timestampValue: time };
        docs.set(w.update.name, { name: w.update.name, fields, updateTime: time });
      }
      return reply(200, { commitTime: time });
    }
    const parent = path.replace(':runQuery', '');
    if (!allowed(parent)) return fail(403, 'PERMISSION_DENIED');
    const q = data.structuredQuery;
    const prefix = `${parent}/${q.from[0].collectionId}/`;
    let rows = [...docs.values()].filter((d) => d.name.startsWith(prefix));
    if (q.orderBy) rows = rows.filter((d) => d.fields.u).sort((a, b) => cmp(a.fields.u.timestampValue, b.fields.u.timestampValue) || cmp(a.name, b.name));
    if (q.startAt) {
      const [t, r] = q.startAt.values;
      rows = rows.filter((d) => { const c = cmp(d.fields.u.timestampValue, t.timestampValue) || (r ? cmp(d.name, r.referenceValue) : 0); return q.startAt.before ? c >= 0 : c > 0; });
    }
    rows = rows.slice(0, q.limit);
    state.reads += Math.max(1, rows.length);
    return reply(200, rows.length ? rows.map((document) => ({ document })) : [{ readTime: new Date(clock).toISOString() }]);
  };
  state.expireTokens = () => { tokens++; };
  return state;
}
