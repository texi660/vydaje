// Stáhne kurzy ČNB za poslední tři roky do data/rates.json. Spouští GitHub Actions každý den.
import { readFile, writeFile } from 'node:fs/promises';
import { parseCnbYear } from '../lib/rates.js';

const URL_YEAR = 'https://www.cnb.cz/cs/financni-trhy/devizovy-trh/kurzy-devizoveho-trhu/kurzy-devizoveho-trhu/rok.txt?rok=';
const file = new URL('../data/rates.json', import.meta.url);
const all = JSON.parse(await readFile(file, 'utf8'));
const year = new Date().getFullYear();

for (const y of [year - 2, year - 1, year]) {
  const response = await fetch(URL_YEAR + y);
  if (!response.ok) throw new Error(`ČNB vrátila ${response.status} pro rok ${y}`);
  const rates = parseCnbYear(await response.text());
  const days = Object.keys(rates);
  if (y < year && days.length < 200) throw new Error(`Rok ${y} má jen ${days.length} dnů kurzů`);
  if (days.some((d) => !(rates[d].EUR > 5 && rates[d].EUR < 100 && rates[d].USD > 5 && rates[d].USD < 100))) throw new Error(`Podezřelé kurzy v roce ${y}`);
  Object.assign(all, rates);
}
const sorted = Object.keys(all).sort();
await writeFile(file, `{\n${sorted.map((d) => `"${d}":${JSON.stringify(all[d])}`).join(',\n')}\n}\n`);
console.log(`Kurzy: ${sorted.length} dnů, poslední ${sorted.at(-1)}`);
