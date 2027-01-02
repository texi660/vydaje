// Pravidla slučování. Synchronizuje se po záznamech:
// t:<id> pohyb, r:<obchod> naučené pravidlo, b:<kategorie> rozpočet, s:ownName jméno, x:reset „starší záznamy neplatí“.
// Značka záznamu (mark): { name, s: čas změny, m: 1 ručně / 0 automaticky / −1 jen k úklidu, x: smazaný, d: čeká na odeslání }.
export const RESET = 'x:reset';
const FIELDS = { rules: 'r:', budgets: 'b:' };

// Nastavení jako jednotlivé záznamy. Ostatní položky (poslední import, záloha) patří jen zařízení.
export function settingsRecords(settings = {}) {
  const out = new Map();
  for (const [field, prefix] of Object.entries(FIELDS)) for (const [k, v] of Object.entries(settings[field] || {})) out.set(prefix + k, v);
  if (settings.ownName) out.set('s:ownName', settings.ownName);
  return out;
}
export function setSetting(settings, name, value) {
  const field = Object.keys(FIELDS).find((f) => name.startsWith(FIELDS[f]));
  const next = { ...settings };
  if (field) {
    next[field] = { ...next[field] };
    if (value === undefined) delete next[field][name.slice(2)]; else next[field][name.slice(2)] = value;
  } else if (name === 's:ownName') {
    if (value === undefined) delete next.ownName; else next.ownName = value;
  }
  return next;
}
// Co se v nastavení změnilo: [[název, nová hodnota nebo undefined]].
export function settingsDiff(before, after) {
  const a = settingsRecords(before);
  const b = settingsRecords(after);
  const out = [];
  for (const [k, v] of b) if (a.get(k) !== v) out.push([k, v]);
  for (const k of a.keys()) if (!b.has(k)) out.push([k, undefined]);
  return out;
}

const stable = (v) => JSON.stringify(v, (_, x) => (x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => (a < b ? -1 : 1))) : x)) ?? '';

// Ruční změna má přednost před automatickou, jinak platí pozdější. Shodu rozhodne obsah, aby obě zařízení došla ke stejnému výsledku.
export function compare(a, b) {
  return a.m - b.m || a.s - b.s || (a.x ? 1 : 0) - (b.x ? 1 : 0) || (stable(a.v) < stable(b.v) ? -1 : stable(a.v) > stable(b.v) ? 1 : 0);
}

export function nextStamp(now, mark, reset) {
  return Math.max(now, (mark?.s || 0) + 1, (reset?.s || 0) + 1);
}

// local: Map název → značka i s hodnotou v. incoming: totéž z úložiště. Vrací změny, které má zařízení zapsat.
// fresh = první připojení: místní data se slučují, ani starší „smazat všude“ je nesmaže.
export function merge(local, incoming, fresh = false) {
  const values = new Map(); // název → hodnota, undefined = smazat
  const marks = new Map(); // název → značka, null = zapomenout
  const now = (name) => (marks.has(name) ? marks.get(name) : local.get(name));
  const limit = incoming.reduce((n, r) => (r.name === RESET ? Math.max(n, r.s) : n), 0);
  const known = local.get(RESET)?.s || 0;
  const reset = Math.max(limit, known);
  if (limit > known) {
    marks.set(RESET, { name: RESET, s: limit, m: 1, d: false });
    for (const [name, r] of local) {
      if (name === RESET || r.s > limit) continue;
      if (fresh && !r.x && r.m >= 0) marks.set(name, { ...r, s: limit + 1, d: true });
      else { marks.set(name, null); if (!r.x && r.m >= 0) values.set(name, undefined); }
    }
  }
  for (const r of incoming) {
    if (r.name === RESET || r.s <= reset) continue;
    const mine = now(r.name);
    const order = mine ? compare(r, mine) : 1;
    if (order > 0) {
      marks.set(r.name, { name: r.name, s: r.s, m: r.m, x: r.x, v: r.v, d: false });
      if (!(r.x && (!mine || mine.x))) values.set(r.name, r.x ? undefined : r.v);
    } else if (!!mine.d !== order < 0) marks.set(r.name, { ...mine, d: order < 0 });
  }
  return { values, marks };
}
