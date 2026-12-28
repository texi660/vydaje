// Kurzy ČNB. Tvar: { "2026-12-23": { EUR: 24.31, USD: 20.9, ... } } v korunách za jednotku měny.

export function parseCnbYear(text) {
  const rates = {};
  let columns = [];
  for (const line of text.split(/\r?\n/)) {
    const cells = line.trim().split('|');
    if (cells.length < 2) continue;
    const day = /^(\d{1,2})\.(\d{1,2})\.(\d{4})$/.exec(cells[0]);
    if (!day) {
      // Hlavička se může uprostřed roku změnit, když se změní seznam měn.
      columns = cells.map((c) => /^(\d+)\s+([A-Z]{3})$/.exec(c.trim()));
      continue;
    }
    const row = {};
    cells.forEach((cell, i) => {
      const column = columns[i];
      const value = Number(cell.replace(',', '.'));
      if (column && value > 0) row[column[2]] = Number((value / Number(column[1])).toPrecision(8));
    });
    rates[`${day[3]}-${day[2].padStart(2, '0')}-${day[1].padStart(2, '0')}`] = row;
  }
  return rates;
}

// O víkendech a svátcích platí poslední vyhlášený kurz.
export function makeConverter(rates) {
  const days = Object.keys(rates).sort();
  return (amount, currency, date) => {
    if (currency === 'CZK') return amount;
    let lo = 0;
    let hi = days.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (days[mid] <= date) lo = mid + 1; else hi = mid;
    }
    for (let i = lo - 1; i >= 0 && i > lo - 12; i--) {
      const rate = rates[days[i]][currency];
      if (rate) return Math.round(amount * rate);
    }
    const near = days.slice(lo, lo + 12).find((d) => rates[d][currency]);
    return near && lo === 0 ? Math.round(amount * rates[near][currency]) : null;
  };
}
