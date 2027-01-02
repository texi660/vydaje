// Vymyšlená data pro ukázku. Nikdy se neukládají.
import { categorize } from './categories.js';
import { shiftMonth } from './summary.js';

export const DEMO_BUDGETS = { celkem: 4200000, jidlo: 800000, restaurace: 250000, nakupy: 400000 };
export const DEMO_RATES = { '2000-01-01': { EUR: 24.4, USD: 21 } };

const REGULAR = [
  [1, 'Pronajímatel', -1650000, 'CZK', 'sporitelna', 'bydleni'],
  [2, 'Spotify', -16900, 'CZK'], [3, 'ČEZ', -145000, 'CZK', 'sporitelna'], [5, 'Fitness Praha', -89000, 'CZK'],
  [10, 'Zaměstnavatel', 5200000, 'CZK', 'sporitelna', 'mzda'], [11, 'Revolut', -2500000, 'CZK', 'sporitelna', 'prevod'],
  [12, 'Dobití z účtu', 2500000, 'CZK', 'revolut', 'prevod'], [15, 'ChatGPT', -2000, 'USD'], [18, 'Vodafone', -59900, 'CZK'],
];
const SHOPS = [
  ['Lidl', 38000], ['Albert', 24000], ['Kavárna Místo', 14500], ['DPP', 4000], ['Rohlik.cz', 132000], ['Bistro U Rohu', 21900],
  ['Bolt', 16500], ['Alza.cz', 119000], ['Lékárna Dr. Max', 28900], ['Kino Aero', 19000], ['dm drogerie', 41200],
];
const ABROAD = [['Hotel Wien Mitte', 14200, 'EUR'], ['Café Central', 1850, 'EUR'], ['Billa Wien', 2340, 'EUR'], ['Steam', 1999, 'USD']];

// V ukázce čeká pár obchodů na kontrolu, ať je vidět fronta. Alza se ptá pokaždé.
export const DEMO_RULES = { 'out:alza': 'ask' };
const TO_CHECK = ['dm drogerie', 'Dárkový obchod', 'Bistro U Rohu', 'Alza.cz'];

export function demoTransactions(today) {
  const list = [];
  let n = 0;
  let seed = 7;
  const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const add = (month, day, title, amount, currency, source = 'revolut', category) => {
    const date = `${month}-${String(day).padStart(2, '0')}`;
    if (date > today) return;
    const tx = { id: `demo${n++}`, source, date, time: '', amount, currency, title, note: '', hint: amount > 0 ? 'income' : 'expense' };
    list.push({ ...tx, category: category || categorize(tx), check: TO_CHECK.includes(title) && date >= shiftMonth(today.slice(0, 7), -1) });
  };
  for (let back = 5; back >= 0; back--) {
    const month = shiftMonth(today.slice(0, 7), -back);
    REGULAR.forEach(([day, ...rest]) => add(month, day, ...rest));
    for (let day = 1; day <= 28; day++) {
      for (let k = random() < 0.35 ? 2 : 1; k > 0; k--) {
        const [title, price] = SHOPS[Math.floor(random() ** 1.4 * SHOPS.length)];
        add(month, day, title, -Math.round(price * (0.6 + random() * 0.8) / 100) * 100, 'CZK');
      }
    }
    if (back % 2 === 0) ABROAD.forEach(([title, price, currency], i) => add(month, 6 + i, title, -price, currency));
    add(month, 20, 'Dárkový obchod', -36000, 'CZK');
    add(month, 9, 'Trh na náměstí', -35000, 'CZK', 'rucne', 'jidlo');
  }
  return list;
}
