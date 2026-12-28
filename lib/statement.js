// Převod tabulky z výpisu na pohyby. Pohyb: { id, source, date, time, amount, currency, title, note, hint }.
// Částky jsou v haléřích/centech, aby součty seděly přesně.

export const fold = (s) =>
  String(s ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[_\s]+/g, ' ').trim();

export function parseAmount(value) {
  let s = String(value ?? '').replace(/[\s\u00a0\u202f]/g, '').replace(/[−–]/g, '-').replace(/[^\d.,+-]/g, '');
  if (!/\d/.test(s)) return null;
  const comma = s.lastIndexOf(',');
  const dot = s.lastIndexOf('.');
  if (comma > dot) s = s.replace(/\./g, '').replace(',', '.');
  else s = s.replace(/,/g, '');
  const n = Number(s);
  return Number.isFinite(n) ? Math.round(n * 100) : null;
}

const pad = (n) => String(n).padStart(2, '0');

export function parseDate(value) {
  const s = String(value ?? '').trim();
  let m = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:[T ]+(\d{1,2}:\d{2}(?::\d{2})?))?/.exec(s);
  if (m) return { date: `${m[1]}-${pad(m[2])}-${pad(m[3])}`, time: m[4] || '' };
  m = /^(\d{1,2})[./]\s*(\d{1,2})[./]\s*(\d{4})(?:\s+(\d{1,2}:\d{2}(?::\d{2})?))?/.exec(s);
  if (m) return { date: `${m[3]}-${pad(m[2])}-${pad(m[1])}`, time: m[4] || '' };
  if (/^\d{5}(\.\d+)?$/.test(s)) {
    // Excel ukládá datum jako počet dnů od 30. 12. 1899.
    const iso = new Date(Math.round((Number(s) - 25569) * 86400) * 1000).toISOString();
    return { date: iso.slice(0, 10), time: iso.slice(11, 19) };
  }
  return null;
}

const REVOLUT = {
  type: ['type', 'typ'],
  product: ['product', 'produkt'],
  started: ['started date', 'datum zahajeni'],
  completed: ['completed date', 'datum dokonceni'],
  description: ['description', 'popis'],
  amount: ['amount', 'castka'],
  fee: ['fee', 'poplatek'],
  currency: ['currency', 'mena'],
  state: ['state', 'stav'],
};

const SPORITELNA = {
  date: ['datum zauctovani', 'datum splatnosti', 'datum'],
  name: ['nazev protiuctu', 'nazev protistrany'],
  account: ['protiucet', 'cislo protiuctu'],
  iban: ['iban'],
  bank: ['bankovni kod protiuctu', 'kod banky protiuctu'],
  amount: ['castka'],
  currency: ['mena'],
  kind: ['typ transakce'],
  category: ['kategorie'],
  message: ['zprava pro prijemce', 'zprava pro me', 'poznamka', 'popis'],
  ref: ['id transakce', 'reference platby'],
};

function mapColumns(header, spec) {
  const names = header.map(fold);
  const map = {};
  for (const [key, options] of Object.entries(spec)) {
    const found = options.map((o) => names.indexOf(o)).find((i) => i >= 0);
    if (found !== undefined) map[key] = found;
  }
  return map;
}

const has = (map, ...keys) => keys.every((k) => k in map);

function findHeader(rows) {
  for (let i = 0; i < Math.min(rows.length, 25); i++) {
    const revolut = mapColumns(rows[i], REVOLUT);
    if (has(revolut, 'type', 'started', 'description', 'amount', 'currency')) return { source: 'revolut', map: revolut, at: i };
    const cs = mapColumns(rows[i], SPORITELNA);
    if (has(cs, 'date', 'amount', 'currency') && ('name' in cs || 'account' in cs)) return { source: 'sporitelna', map: cs, at: i };
  }
  return null;
}

// 53bitový otisk (cyrb53), stačí na rozpoznání stejného řádku při dalším importu.
export function hash(text) {
  let a = 0xdeadbeef;
  let b = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    a = Math.imul(a ^ c, 2654435761);
    b = Math.imul(b ^ c, 1597334677);
  }
  a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909);
  b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
  return (4294967296 * (2097151 & b) + (a >>> 0)).toString(36);
}

const UNFINISHED = /pending|revert|declin|fail|ceka|vracen[oay]?$|zruse|zamitn|nezdar/;

function revolutHint(type, description, amount) {
  const t = fold(type);
  const d = fold(description);
  if (/exchange|smen/.test(t)) return 'transfer';
  if (/^(card refund|vraceni|refund)/.test(t)) return 'refund';
  if (/topup|top-up|dobi/.test(t)) return 'transfer';
  if (/^atm|vyber|cash withdrawal/.test(t)) return 'cash';
  if (/^(fee|poplatek)/.test(t)) return 'fee';
  if (/pocket|savings|vault|sporen|kapsa|kapsy|trezor/.test(d) && /transfer|prevod/.test(t)) return 'transfer';
  return amount > 0 ? 'income' : 'expense';
}

function readRevolut(row, map) {
  const get = (k) => (k in map ? String(row[map[k]] ?? '').trim() : '');
  if (UNFINISHED.test(fold(get('state')))) return { skip: 'unfinished' };
  const when = parseDate(get('started')) || parseDate(get('completed'));
  const amount = parseAmount(get('amount'));
  if (!when || amount === null) return { skip: 'unreadable' };
  // Spořicí a investiční produkty jsou jen přesuny vlastních peněz.
  const side = /saving|deposit|sporic|vklad|pocket/.test(fold(get('product')));
  const currency = get('currency').toUpperCase();
  const title = get('description') || get('type');
  const out = [];
  if (amount) {
    out.push({ ...when, amount, currency, title, note: '', hint: side ? 'transfer' : revolutHint(get('type'), title, amount) });
  }
  const fee = Math.abs(parseAmount(get('fee')) || 0);
  if (fee) out.push({ ...when, amount: -fee, currency, title: `Poplatek: ${title}`, note: '', hint: 'fee' });
  return { out };
}

function readSporitelna(row, map) {
  const get = (k) => (k in map ? String(row[map[k]] ?? '').trim() : '');
  const when = parseDate(get('date'));
  const amount = parseAmount(get('amount'));
  if (!when || amount === null) return { skip: 'unreadable' };
  if (!amount) return { out: [] };
  const account = [get('account') || get('iban'), get('bank')].filter(Boolean).join('/');
  const title = get('name') || get('message') || get('kind') || account || 'Bez názvu';
  const note = [get('message'), get('kind')].filter((x) => x && x !== title).join(' · ');
  const all = fold([title, note, get('category')].join(' '));
  let hint = amount > 0 ? 'income' : 'expense';
  if (/revolut/.test(all)) hint = 'transfer';
  else if (/vyber.*(bankomat|hotovost)|(bankomat|hotovost).*vyber/.test(all)) hint = 'cash';
  else if (/mzda|vyplata|\bplat\b|salary/.test(all) && amount > 0) hint = 'salary';
  else if (/^(poplatek|cena za|vedeni uctu)/.test(fold(title))) hint = 'fee';
  return { out: [{ ...when, amount, currency: get('currency').toUpperCase(), title, note, hint, ref: get('ref'), account }] };
}

export function readStatement(rows) {
  const found = findHeader(rows);
  if (!found) {
    const error = new Error('Tenhle výpis nepoznávám.');
    error.columns = (rows.find((r) => r.filter((c) => c.trim()).length > 3) || rows[0] || []).filter((c) => c.trim() && !/\d{3,}/.test(c));
    throw error;
  }
  const read = found.source === 'revolut' ? readRevolut : readSporitelna;
  const seen = new Map();
  const result = { source: found.source, transactions: [], unfinished: 0, unreadable: 0 };
  for (const row of rows.slice(found.at + 1)) {
    const { out, skip } = read(row, found.map);
    if (skip) { result[skip]++; continue; }
    for (const { ref, account, ...tx } of out) {
      const key = [found.source, tx.date, tx.time, tx.amount, tx.currency, ref || `${tx.title}|${account || ''}|${tx.note}`].join('|');
      // Dva stejné nákupy ve stejný den jsou dva pohyby, proto pořadí v souboru.
      const n = (seen.get(key) || 0) + 1;
      seen.set(key, n);
      result.transactions.push({ id: hash(`${key}|${n}`), source: found.source, ...tx });
    }
  }
  return result;
}
