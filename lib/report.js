// Měsíční shrnutí: čím se měsíc liší od obvyklého a proč. Jen počty a součty, žádné hodnocení.
import { merchantKey } from './categories.js';
import { summarize, shiftMonth, monthOf } from './summary.js';

const MIN_CHANGE = 50000; // 500 Kč
const MIN_SHARE = 0.2;
const median = (values) => {
  const a = [...values].sort((x, y) => x - y);
  const mid = a.length >> 1;
  return !a.length ? 0 : a.length % 2 ? a[mid] : (a[mid - 1] + a[mid]) / 2;
};

// Podle účtu: poslední den s pohybem v každém měsíci.
function coverage(list) {
  const out = {};
  for (const t of list) {
    if (t.source === 'rucne') continue;
    const months = (out[t.source] ??= {});
    const m = monthOf(t.date);
    months[m] = Math.max(months[m] || 0, +t.date.slice(8));
  }
  return out;
}
// Výpis nejspíš nesahá do konce měsíce: nic pozdějšího tu není a účet se odmlčel výrazně dřív než jindy.
function isCut(months, month) {
  const all = Object.keys(months);
  if (all.some((m) => m > month)) return false;
  return months[month] < median(all.filter((m) => m < month).map((m) => months[m])) - 7;
}

export function monthReport(list, month, convert) {
  const s = summarize(list, month, convert);
  if (!s.count) return null;
  const sources = coverage(list);
  const first = list.reduce((d, t) => (t.source !== 'rucne' && t.date < d ? t.date : d), '9999-99-99');
  // Měsíc, ve kterém data teprve začínají, bývá neúplný.
  const start = +first.slice(8) <= 5 ? monthOf(first) : shiftMonth(monthOf(first), 1);
  const previous = [1, 2, 3, 4, 5, 6].map((n) => shiftMonth(month, -n)).filter((m) => m >= start);

  const missing = Object.keys(sources).filter((id) => {
    const before = previous.filter((m) => sources[id][m]).length;
    return sources[id][month] ? isCut(sources[id], month) : before > 0 && before >= previous.length / 2;
  });
  const needed = Object.keys(sources).filter((id) => sources[id][month]);
  const base = previous.filter((m) => needed.every((id) => sources[id][m])).map((m) => summarize(list, m, convert)).filter((x) => x.count);
  const compared = !missing.length && base.length >= 3;
  const result = { spent: s.spent, unsorted: Math.max(0, s.byCategory.ostatni || 0), missing, compared, usual: 0, diff: 0, changes: [], biggest: [] };
  if (!compared) return { ...result, biggest: s.expenses.filter((t) => t.category !== 'ostatni').slice(0, 3) };

  result.usual = median(base.map((b) => b.spent));
  result.diff = s.spent - result.usual;
  const ids = new Set([s, ...base].flatMap((x) => Object.keys(x.byCategory)));
  ids.delete('ostatni');
  const all = [...ids].map((id) => {
    const now = s.byCategory[id] || 0;
    const usual = median(base.map((b) => b.byCategory[id] || 0));
    return { id, now, usual, diff: now - usual };
  }).filter((c) => Math.abs(c.diff) >= MIN_CHANGE && Math.abs(c.diff) >= c.usual * MIN_SHARE).sort((a, b) => Math.abs(b.diff) - Math.abs(a.diff));
  result.changes = [...all.filter((c) => c.diff > 0).slice(0, 3), ...all.filter((c) => c.diff < 0).slice(0, 1)]
    .map((c) => ({ ...c, reason: reasonFor(c, s, base) }));
  return result;
}

// Platby jedné kategorie podle obchodu. Vratky se do počtu návštěv nepočítají.
function byMerchant(expenses, category) {
  const out = new Map();
  for (const t of expenses) {
    if (t.category !== category) continue;
    const key = merchantKey(t.title) || t.title;
    if (!out.has(key)) out.set(key, { name: t.title, amount: 0, count: 0, max: 0 });
    const m = out.get(key);
    m.amount += t.czk;
    if (t.czk > 0) m.count++;
    if (t.czk > m.max) { m.max = t.czk; m.name = t.title; }
  }
  return out;
}

function reasonFor({ id, diff }, s, base) {
  const now = byMerchant(s.expenses, id);
  const past = base.map((b) => byMerchant(b.expenses, id));
  const shops = [...new Set([now, ...past].flatMap((m) => [...m.keys()]))].map((key) => {
    const before = past.map((m) => m.get(key));
    const seen = before.filter((m) => m?.count);
    return {
      name: (now.get(key) || seen[0] || before.find(Boolean)).name, seen: seen.length,
      amount: now.get(key)?.amount || 0, count: now.get(key)?.count || 0, max: now.get(key)?.max || 0,
      usualAmount: median(before.map((m) => m?.amount || 0)), usualCount: Math.round(median(before.map((m) => m?.count || 0))),
      usualAverage: median(seen.map((m) => m.amount / m.count)),
    };
  });
  const sign = Math.sign(diff);
  const top = shops.sort((a, b) => sign * (b.amount - b.usualAmount - a.amount + a.usualAmount))[0];
  const visits = { type: 'visits', name: top.name, count: top.count, usualCount: top.usualCount };
  if (sign > 0) {
    // O kolik je největší platba výš, než je u obchodu běžné.
    const extra = top.max - (top.usualCount ? top.usualAverage : 0);
    if (extra >= diff / 2) return { type: 'single', name: top.name, amount: top.max };
    if (!top.seen && top.count) return { type: 'new', name: top.name, count: top.count, amount: top.amount };
  }
  if (sign * (top.count - top.usualCount) > 0) return visits;
  const average = top.count ? top.amount / top.count : 0;
  if (top.count && top.seen && sign * (average - top.usualAverage) > 0) return { type: 'price', name: top.name, average, usualAverage: top.usualAverage };
  return { type: 'amount', name: top.name, amount: top.amount - top.usualAmount };
}
