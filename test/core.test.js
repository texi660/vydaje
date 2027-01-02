import test from 'node:test';
import assert from 'node:assert/strict';
import { deflateRawSync } from 'node:zlib';
import { readTable } from '../lib/table.js';
import { readStatement, parseAmount, parseDate } from '../lib/statement.js';
import { categorize, ruleKey, findRule, needsCheck, isWaiting, applyRules, checkGroups } from '../lib/categories.js';
import { monthReport } from '../lib/report.js';
import { demoTransactions, DEMO_RATES } from '../lib/demo.js';
import { parseCnbYear, makeConverter } from '../lib/rates.js';
import { summarize, compareToPrevious, shiftMonth, cumulative, daysLeft } from '../lib/summary.js';

const utf8 = (s) => new TextEncoder().encode(s);
const EN = `Type,Product,Started Date,Completed Date,Description,Amount,Fee,Currency,State,Balance
Card Payment,Current,2026-10-01 08:15:42,2026-10-02 09:01:10,Lidl,-163.68,0.00,CZK,COMPLETED,170.09
Topup,Current,2026-10-01 07:00:00,2026-10-01 07:00:01,Payment from Me,5000.00,0.00,CZK,COMPLETED,5000
Exchange,Current,2026-10-03 07:00:00,2026-10-03 07:00:01,Exchanged to EUR,-2500.00,10.00,CZK,COMPLETED,1
Card Payment,Current,2026-10-04 10:00:00,,Netflix.com,-4.99,0.00,EUR,PENDING,
Card Payment,Current,2026-10-04 10:00:00,,Hotel,-90.00,0.00,EUR,REVERTED,
Card Refund,Current,2026-10-05 10:00:00,2026-10-05 10:00:00,Zalando,20.00,0.00,EUR,COMPLETED,5
ATM,Current,2026-10-06 10:00:00,2026-10-06 10:00:00,Cash withdrawal,-1000.00,0.00,CZK,COMPLETED,5
`;
const CS = `Typ,Produkt,Datum zahájení,Datum dokončení,Popis,Částka,Poplatek,Měna,State,Zůstatek
Platba kartou,Aktuální,2026-10-01 08:15:42,2026-10-01 08:15:43,Albert,-163.68,0.00,CZK,DOKONČENO,170.09
Dobíjení,Aktuální,2026-10-02 08:15:42,2026-10-02 08:15:43,Dobití,1000,0.00,CZK,DOKONČENO,170.09
Vrácení peněz na kartu,Aktuální,2026-10-02 09:15:42,2026-10-02 09:15:43,Alza,100,0.00,CZK,DOKONČENO,170.09
Platba kartou,Aktuální,2026-10-03 08:15:42,,Kino,-300,0.00,CZK,VRÁCENO,
`;
const GEORGE = `"Datum zaúčtování";"Název protiúčtu";"IBAN";"Protiúčet";"Bankovní kód protiúčtu";"Částka";"Měna";"Typ transakce";"Kategorie";"ID transakce"
"15.10.2026";"Zaměstnavatel";"";"123";"0800";"45 000,00";"CZK";"Mzda";"";"A1"
"16.10.2026";"Revolut Bank UAB";"";"456";"0300";"-20 000,00";"CZK";"Odchozí úhrada";"";"A2"
"17.10.2026";"Pronajímatel";"";"789";"0100";"-15 000,50";"CZK";"Trvalý příkaz";"";"A3"
`;
function utf16(s) {
  const b = new Uint8Array(2 + s.length * 2);
  b.set([0xff, 0xfe]);
  for (let i = 0; i < s.length; i++) { b[2 + i * 2] = s.charCodeAt(i) & 255; b[3 + i * 2] = s.charCodeAt(i) >> 8; }
  return b;
}
function zip(files) {
  const locals = []; const central = []; let offset = 0;
  for (const [name, text] of Object.entries(files)) {
    const data = deflateRawSync(Buffer.from(text));
    const l = Buffer.alloc(30); l.writeUInt32LE(0x04034b50); l.writeUInt16LE(8, 8); l.writeUInt32LE(data.length, 18); l.writeUInt16LE(name.length, 26);
    const c = Buffer.alloc(46); c.writeUInt32LE(0x02014b50); c.writeUInt16LE(8, 10); c.writeUInt32LE(data.length, 20); c.writeUInt16LE(name.length, 28); c.writeUInt32LE(offset, 42);
    locals.push(l, Buffer.from(name), data); central.push(c, Buffer.from(name)); offset += 30 + name.length + data.length;
  }
  const size = central.reduce((n, b) => n + b.length, 0);
  const e = Buffer.alloc(22); e.writeUInt32LE(0x06054b50); e.writeUInt16LE(central.length / 2, 10); e.writeUInt32LE(size, 12); e.writeUInt32LE(offset, 16);
  return new Uint8Array(Buffer.concat([...locals, ...central, e]));
}
const load = async (bytes) => readStatement(await readTable(bytes));

test('částky a data', () => {
  assert.equal(parseAmount('-1 234,56'), -123456);
  assert.equal(parseAmount('1,234.56'), 123456);
  assert.equal(parseAmount('−15\u00a0000,50 Kč'), -1500050);
  assert.equal(parseAmount(''), null);
  assert.equal(parseDate('5. 1. 2026').date, '2026-01-05');
  assert.deepEqual(parseDate('46023.5'), { date: '2026-01-01', time: '12:00:00' });
});

test('Revolut anglicky: převody, poplatek, vratka, nedokončené', async () => {
  const s = await load(utf8(EN));
  assert.equal(s.source, 'revolut');
  assert.equal(s.unfinished, 2);
  assert.deepEqual(s.transactions.map((t) => categorize(t)), ['jidlo', 'prevod', 'prevod', 'poplatky', 'nakupy', 'hotovost']);
});

test('Revolut česky', async () => {
  const s = await load(utf8(CS));
  assert.equal(s.unfinished, 1);
  assert.deepEqual(s.transactions.map((t) => categorize(t)), ['jidlo', 'prevod', 'nakupy']);
});

test('George v UTF-16 i windows-1250', async () => {
  const s = await load(utf16(GEORGE));
  assert.equal(s.source, 'sporitelna');
  assert.deepEqual(s.transactions.map((t) => [t.amount, categorize(t)]), [[4500000, 'mzda'], [-2000000, 'prevod'], [-1500050, 'ostatni']]);
  const plain = await load(utf16(GEORGE).subarray(2));
  assert.deepEqual(plain.transactions.map((t) => t.id), s.transactions.map((t) => t.id));
});

test('XLSX s buňkami i s CSV zabaleným do jedné buňky', async () => {
  const lines = EN.trim().split('\n');
  const cells = lines.map((l, r) => `<row r="${r + 1}">${l.split(',').map((v, c) => `<c r="${String.fromCharCode(65 + c)}${r + 1}" t="inlineStr"><is><t>${v}</t></is></c>`).join('')}</row>`).join('');
  const wrapped = lines.map((_, r) => `<row r="${r + 1}"><c r="A${r + 1}" t="s"><v>${r}</v></c></row>`).join('');
  const shared = `<sst>${lines.map((l) => `<si><t xml:space="preserve">${l}</t></si>`).join('')}</sst>`;
  const expected = (await load(utf8(EN))).transactions;
  assert.deepEqual((await load(zip({ 'xl/worksheets/sheet1.xml': `<worksheet><sheetData>${cells}</sheetData></worksheet>` }))).transactions, expected);
  assert.deepEqual((await load(zip({ 'xl/sharedStrings.xml': shared, 'xl/worksheets/sheet1.xml': `<worksheet><sheetData>${wrapped}</sheetData></worksheet>` }))).transactions, expected);
});

test('stejný soubor má stejná id, dva stejné nákupy zůstanou dva', async () => {
  const twice = EN + EN.split('\n')[1] + '\n';
  const a = await load(utf8(EN));
  const b = await load(utf8(twice));
  const ids = new Set([...a.transactions, ...b.transactions].map((t) => t.id));
  assert.equal(ids.size, a.transactions.length + 1);
});

test('neznámý výpis řekne sloupce bez čísel', () => {
  assert.throws(() => readStatement([['Den', 'Kolik', 'Kde', 'Proč', '123456789']]), (e) => e.columns.length === 4);
});

test('oprava kategorie platí pro další pobočku', () => {
  const learned = { [ruleKey({ title: 'Kocour 123', amount: -1 })]: 'zabava' };
  assert.equal(categorize({ title: 'KOCOUR 456', amount: -5, hint: 'expense' }, learned), 'zabava');
  assert.equal(categorize({ title: 'Bolt Food', amount: -5, hint: 'expense' }), 'restaurace');
  assert.equal(categorize({ title: 'Prezidentská galerie', amount: -5, hint: 'expense' }), 'ostatni');
});

test('kurzy ČNB: jednotky, změna hlavičky, víkend', () => {
  const rates = parseCnbYear('Datum|1 EUR|100 HUF|1 USD\n02.01.2026|24,000|6,000|20,000\nDatum|1 EUR|1 USD\n05.01.2026|25,000|21,000\n');
  const convert = makeConverter(rates);
  assert.equal(rates['2026-01-02'].HUF, 0.06);
  assert.equal(convert(1000, 'EUR', '2026-01-04'), 24000);
  assert.equal(convert(1000, 'USD', '2026-01-05'), 21000);
  assert.equal(convert(1000, 'EUR', '2025-12-31'), 24000);
  assert.equal(convert(1000, 'GBP', '2026-01-05'), null);
});

test('přehled: vratka snižuje útratu, převody se nepočítají', () => {
  const convert = makeConverter({ '2026-01-01': { EUR: 25 } });
  const t = (date, amount, category, currency = 'CZK') => ({ date, amount, category, currency, source: 'revolut' });
  const list = [t('2026-10-05', -10000, 'jidlo'), t('2026-11-03', -20000, 'jidlo'), t('2026-11-04', 5000, 'jidlo'), t('2026-11-05', -999900, 'prevod'), t('2026-11-06', 100000, 'mzda')];
  const s = summarize(list, '2026-11', convert);
  assert.equal(s.spent, 15000);
  assert.equal(s.income, 100000);
  assert.equal(compareToPrevious(list, '2026-11', '2026-11-10', convert).change, 0.5);
  assert.equal(shiftMonth('2026-01', -1), '2025-12');
});

test('převod na vlastní jméno není útrata', () => {
  const tx = { title: 'To Jan Novák', amount: -100000, hint: 'expense' };
  assert.equal(categorize(tx, {}, 'Jan Novák'), 'prevod');
  assert.equal(categorize(tx, {}, 'Jana Nováková'), 'ostatni');
  assert.equal(categorize(tx, {}, ''), 'ostatni');
});

test('průběh měsíce a zbývající dny', () => {
  const t = (date, amount, category) => ({ date, amount, category, currency: 'CZK' });
  const line = cumulative([t('2026-02-01', -100, 'jidlo'), t('2026-02-03', -50, 'jidlo'), t('2026-02-03', -900, 'prevod')], '2026-02', (a) => a, 4);
  assert.deepEqual(line, [100, 100, 150, 150]);
  assert.equal(daysLeft('2026-02-28'), 1);
});

const pay = (title, more = {}) => ({ id: title + Math.random(), title, amount: -10000, currency: 'CZK', hint: 'expense', source: 'revolut', date: '2026-12-01', time: '', note: '', ...more });

test('oprava platí pro všechny pobočky, ale ne pro jiný podnik', () => {
  const learn = (title, category) => ({ [ruleKey(pay(title))]: category });
  assert.equal(categorize(pay('dm drogerie')), 'drogerie');
  assert.equal(categorize(pay('dm drogerie markt Brno'), learn('dm drogerie', 'nakupy')), 'nakupy');
  assert.equal(categorize(pay('dm-drogerie markt'), learn('DM DROGERIE 123', 'nakupy')), 'nakupy');
  assert.equal(categorize(pay('LIDL 0456 BRNO'), learn('LIDL 0123 PRAHA', 'nakupy')), 'nakupy');
  assert.equal(categorize(pay('Kocour Brno'), learn('Kocour', 'zabava')), 'zabava');
  assert.equal(categorize(pay('Restaurace U Dvou přátel'), learn('Restaurace U Dvou koček', 'zabava')), 'restaurace');
  assert.equal(categorize(pay('Hotel Praha'), learn('Hotel Wien Mitte', 'zabava')), 'cestovani');
  assert.equal(categorize(pay('Hotel Praha'), learn('Hotel', 'zabava')), 'cestovani');
  assert.equal(categorize(pay('Bolt Food'), learn('Bolt', 'zabava')), 'restaurace');
  assert.equal(ruleKey(pay('Platba kartou')), null);
});

test('pravidla ze starší verze platí dál', () => {
  assert.equal(categorize(pay('LIDL 0123 PRAHA'), { 'out:lidl praha': 'zabava' }), 'zabava');
  assert.equal(categorize(pay('Restaurace U Dvou koček'), { 'out:restaurace u dvou': 'zabava' }), 'zabava');
  assert.equal(categorize(pay('dm drogerie markt'), { 'out:dm drogerie': 'nakupy' }), 'nakupy');
  assert.equal(findRule(pay('Lidl Brno'), { 'out:lidl': 'nakupy', 'out:lidl brno': 'zabava' }), 'out:lidl brno');
});

test('ptá se jen na nové obchody', () => {
  const rules = { 'out:lidl': 'jidlo', 'out:alza': 'ask' };
  assert.equal(needsCheck(pay('Lidl'), rules), false);
  assert.equal(needsCheck(pay('Albert'), rules), true);
  assert.equal(needsCheck(pay('Alza.cz'), rules), true);
  assert.equal(needsCheck(pay('Lidl', { amount: 5000, hint: 'refund' }), rules), false);
  assert.equal(categorize(pay('Lidl', { amount: 5000, hint: 'refund' }), { 'out:lidl': 'nakupy' }), 'nakupy');
  for (const hint of ['transfer', 'cash', 'fee', 'salary']) assert.equal(needsCheck(pay('Cokoliv', { hint })), false);
  assert.equal(needsCheck(pay('To Jan Novák'), {}, 'Jan Novák'), false);
});

test('fronta: skupiny podle obchodu, pokaždé se ptát po jedné platbě, staré pohyby jen nezařazené a drogerie', () => {
  const list = [pay('Lidl', { check: true, category: 'jidlo' }), pay('LIDL 12 Brno', { check: true, category: 'jidlo' }),
    pay('Alza.cz', { check: true, category: 'nakupy' }), pay('Alza.cz', { check: true, category: 'nakupy' }),
    pay('Albert', { category: 'jidlo' }), pay('dm drogerie', { category: 'jidlo' }), pay('Neznámý', { category: 'ostatni' }),
    pay('Jiný', { category: 'ostatni', check: false }), pay('Trh', { category: 'ostatni', source: 'rucne' })];
  const groups = checkGroups(list, { 'out:alza': 'ask' });
  assert.deepEqual(groups.map((g) => [g.list[0].title, g.list.length, g.category]).sort(), [['Alza.cz', 1, 'nakupy'], ['Alza.cz', 1, 'nakupy'], ['Lidl', 2, 'jidlo'], ['Neznámý', 1, null], ['dm drogerie', 1, 'drogerie']].sort());
  assert.equal(groups[0].category, null);
  const rules = { 'out:lidl': 'nakupy' };
  assert.equal(isWaiting(list[0], rules), false);
  assert.deepEqual(applyRules(list, rules).map((t) => t.category).slice(0, 3), ['nakupy', 'nakupy', 'nakupy']);
  assert.equal(applyRules(list, rules)[4], list[4]);
});

test('shrnutí ukázkového prosince sedí s přehledem', () => {
  const list = demoTransactions('2027-01-02');
  const convert = makeConverter(DEMO_RATES);
  const r = monthReport(list, '2026-12', convert);
  const s = summarize(list, '2026-12', convert);
  assert.equal(r.spent, s.spent);
  assert.equal(r.compared, true);
  assert.ok(r.changes.length);
  for (const c of r.changes) { assert.equal(c.now, s.byCategory[c.id] || 0); assert.ok(Math.abs(c.diff) >= 50000 && c.reason.name); }
  assert.ok(r.changes.filter((c) => c.diff > 0).length <= 3 && r.changes.filter((c) => c.diff < 0).length <= 1);
});

test('shrnutí: důvody, málo dat a chybějící výpis', () => {
  const days = (m, rows, source = 'revolut') => rows.map(([d, title, amount, category]) => pay(title, { date: `2026-${m}-${d}`, amount: -amount, category, source }));
  const usual = (m) => [...days(m, [['01', 'Lidl', 100000, 'jidlo'], ['14', 'Lidl', 100000, 'jidlo'], ['28', 'Lidl', 100000, 'jidlo'], ['05', 'Kino', 30000, 'zabava']]), ...days(m, [['03', 'ČEZ', 200000, 'bydleni']], 'sporitelna')];
  const base = ['06', '07', '08'].flatMap(usual);
  const plain = (a) => a;
  const reason = (rows) => monthReport([...base, ...usual('09'), ...days('09', rows)], '2026-09', plain).changes[0].reason;
  assert.deepEqual(monthReport([...base, ...usual('09')], '2026-09', plain).changes, []);
  assert.equal(reason([['20', 'IKEA', 900000, 'bydleni']]).type, 'single');
  assert.equal(reason([['20', 'Albert', 40000, 'jidlo'], ['21', 'Albert', 40000, 'jidlo'], ['22', 'Albert', 40000, 'jidlo']]).type, 'new');
  const more = reason([['20', 'Lidl', 100000, 'jidlo'], ['21', 'Lidl', 100000, 'jidlo']]);
  assert.deepEqual([more.type, more.count, more.usualCount], ['visits', 5, 3]);
  assert.equal(monthReport([...base.slice(5), ...usual('09')], '2026-09', plain).compared, false);
  const noBank = monthReport([...base, ...usual('09').slice(0, 4)], '2026-09', plain);
  assert.deepEqual([noBank.compared, noBank.missing], [false, ['sporitelna']]);
  const cut = monthReport([...base, ...usual('09').filter((t) => t.date < '2026-09-10')], '2026-09', plain);
  assert.deepEqual(cut.missing, ['revolut']);
  assert.equal(monthReport([], '2026-09', plain), null);
});
