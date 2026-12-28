import { byId, CATEGORIES } from './categories.js';

export const monthOf = (date) => date.slice(0, 7);

export function shiftMonth(month, by) {
  const [y, m] = month.split('-').map(Number);
  const n = y * 12 + m - 1 + by;
  return `${Math.floor(n / 12)}-${String((n % 12) + 1).padStart(2, '0')}`;
}

const daysIn = (month) => new Date(Date.UTC(+month.slice(0, 4), +month.slice(5), 0)).getUTCDate();

// Vratky mají útratovou kategorii a kladnou částku, proto útratu snižují.
export function summarize(transactions, month, convert, untilDay = 31) {
  const result = { spent: 0, income: 0, byCategory: {}, byCurrency: {}, withdrawn: 0, cashSpent: 0, missingRate: 0, transfers: 0, count: 0, expenses: [] };
  for (const tx of transactions) {
    if (monthOf(tx.date) !== month || +tx.date.slice(8) > untilDay) continue;
    const kind = byId[tx.category]?.kind ?? 'expense';
    const czk = convert(tx.amount, tx.currency, tx.date);
    result.count++;
    if (kind === 'transfer') result.transfers++;
    if (kind === 'expense') result.byCurrency[tx.currency] = (result.byCurrency[tx.currency] || 0) - tx.amount;
    if (czk === null) { if (kind !== 'transfer') result.missingRate++; continue; }
    if (tx.category === 'hotovost') result.withdrawn -= czk;
    if (kind === 'income') result.income += czk;
    if (kind !== 'expense') continue;
    result.spent -= czk;
    result.byCategory[tx.category] = (result.byCategory[tx.category] || 0) - czk;
    if (tx.source === 'rucne') result.cashSpent -= czk;
    result.expenses.push({ ...tx, czk: -czk });
  }
  result.categories = CATEGORIES.filter((c) => result.byCategory[c.id] > 0)
    .map((c) => ({ ...c, czk: result.byCategory[c.id] }))
    .sort((a, b) => b.czk - a.czk);
  result.expenses.sort((a, b) => b.czk - a.czk);
  return result;
}

// Rozběhnutý měsíc se srovnává se stejným počtem dnů měsíce předchozího.
export function compareToPrevious(transactions, month, today, convert) {
  const previous = shiftMonth(month, -1);
  const running = month === monthOf(today);
  const day = running && +today.slice(8) < daysIn(month) ? +today.slice(8) : 31;
  const before = summarize(transactions, previous, convert, day);
  if (!before.spent) return null;
  const now = summarize(transactions, month, convert);
  return { previous, day: day === 31 ? null : Math.min(day, daysIn(previous)), change: (now.spent - before.spent) / before.spent, before: before.spent };
}

// Součet útraty ke každému dni měsíce, pro graf průběhu. Vratka ho může i snížit.
export function cumulative(transactions, month, convert, lastDay = daysIn(month)) {
  const days = new Array(daysIn(month)).fill(0);
  for (const tx of transactions) {
    if (monthOf(tx.date) !== month || byId[tx.category]?.kind !== 'expense') continue;
    days[+tx.date.slice(8) - 1] -= convert(tx.amount, tx.currency, tx.date) ?? 0;
  }
  let total = 0;
  return days.slice(0, lastDay).map((d) => (total += d));
}

export const daysLeft = (today) => daysIn(monthOf(today)) - +today.slice(8) + 1;
