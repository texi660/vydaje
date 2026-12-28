import { readTable } from './lib/table.js';
import { readStatement, parseAmount, fold } from './lib/statement.js';
import { CATEGORIES, byId, categorize, ruleKey, merchantKey } from './lib/categories.js';
import { makeConverter } from './lib/rates.js';
import { summarize, compareToPrevious, shiftMonth, monthOf } from './lib/summary.js';
import * as store from './lib/store.js';
import { demoTransactions, DEMO_RATES } from './lib/demo.js';

const $ = (id) => document.getElementById(id);
const localToday = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

const state = {
  view: 'prehled', month: monthOf(localToday()), list: [], settings: {}, rates: {}, convert: null,
  demo: false, query: '', category: '', allMonths: false, shown: 150,
};

// ---------- pomocné ----------
function h(tag, props, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'width') el.style.width = v;
    else if (k === 'height') el.style.height = v;
    else if (k in el && k !== 'list') el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  el.append(...children.flat().filter((c) => c != null && c !== false));
  return el;
}
const formats = {};
function money(cents, currency = 'CZK', exact = currency !== 'CZK') {
  const key = currency + exact;
  try {
    formats[key] ??= new Intl.NumberFormat('cs-CZ', { style: 'currency', currency, minimumFractionDigits: exact ? 2 : 0, maximumFractionDigits: exact ? 2 : 0 });
    return formats[key].format(cents / 100);
  } catch { return `${(cents / 100).toFixed(2)} ${currency}`; }
}
const asDate = (iso) => new Date(`${iso}T12:00:00`);
const monthName = (m, withYear = true) => asDate(`${m}-01`).toLocaleDateString('cs-CZ', withYear ? { month: 'long', year: 'numeric' } : { month: 'long' });
const dayName = (d) => asDate(d).toLocaleDateString('cs-CZ', { weekday: 'long', day: 'numeric', month: 'long' });
const shortDay = (d) => asDate(d).toLocaleDateString('cs-CZ', { day: 'numeric', month: 'numeric' });
const plural = (n, one, few, many) => `${n.toLocaleString('cs-CZ')} ${n === 1 ? one : n > 1 && n < 5 ? few : many}`;
const SOURCES = { revolut: 'Revolut', sporitelna: 'Spořitelna', rucne: 'Ručně' };

let toastTimer;
function toast(text) {
  $('toast').textContent = text;
  $('toast').className = 'on';
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => ($('toast').className = ''), 3500);
}

async function persist(changed = [], settings = false) {
  if (state.demo) return true;
  try {
    await store.save(changed, settings ? state.settings : undefined);
    return true;
  } catch (e) {
    console.error(e);
    toast('Uložení se nepovedlo. Zkontroluj volné místo v telefonu.');
    return false;
  }
}

// ---------- přehled ----------
function overview() {
  const s = summarize(state.list, state.month, state.convert);
  const today = localToday();
  const diff = compareToPrevious(state.list, state.month, today, state.convert);
  const currencies = Object.entries(s.byCurrency).filter(([, v]) => v).sort((a, b) => b[1] - a[1]);
  const first = state.list.reduce((m, t) => (t.date < m ? t.date : m), today);

  const head = h('header', { className: 'hero' },
    state.demo && h('div', { className: 'demo' }, 'Ukázka s vymyšlenými daty', h('button', { onclick: endDemo }, 'Ukončit')),
    h('div', { className: 'months' },
      h('button', { 'aria-label': 'Předchozí měsíc', disabled: state.month <= monthOf(first), onclick: () => go({ month: shiftMonth(state.month, -1) }) }, '‹'),
      h('h1', {}, monthName(state.month)),
      h('button', { 'aria-label': 'Další měsíc', disabled: state.month >= monthOf(today), onclick: () => go({ month: shiftMonth(state.month, 1) }) }, '›')),
    h('p', { className: 'label' }, 'Utraceno'),
    h('p', { className: 'total' }, money(s.spent)),
    diff && h('p', { className: 'diff' }, comparison(diff)),
    currencies.length > 1 && h('p', { className: 'currencies' }, currencies.map(([c, v]) => h('span', {}, money(v, c)))),
    s.income > 0 && h('dl', {},
      h('div', {}, h('dt', {}, 'Příjem'), h('dd', {}, money(s.income))),
      h('div', {}, h('dt', {}, s.income >= s.spent ? 'Zbývá' : 'Chybí'), h('dd', {}, money(Math.abs(s.income - s.spent))))));

  if (!state.list.length) return [head, welcome()];

  const max = s.categories[0]?.czk || 1;
  const unsorted = s.byCategory.ostatni > 0;
  return [head, h('main', {},
    s.missingRate > 0 && h('p', { className: 'note' }, `V součtu chybí ${plural(s.missingRate, 'pohyb', 'pohyby', 'pohybů')}, protože k ${s.missingRate === 1 ? 'němu' : 'nim'} není kurz ČNB.`),
    needsBackup() && h('button', { className: 'note', onclick: backup }, 'Od poslední zálohy přibyla data. ', h('b', {}, 'Zálohovat teď')),
    h('section', {}, h('h2', {}, 'Za co'),
      s.categories.length ? h('div', { className: 'bars' }, s.categories.map((c) =>
        h('button', { onclick: () => go({ view: 'pohyby', category: c.id, query: '', allMonths: false }) },
          h('span', {}, c.name), h('span', { className: 'num' }, money(c.czk)),
          h('i', { className: 'track' }, h('i', { width: `${Math.max(1.5, (c.czk / max) * 100)}%` })))))
        : h('p', { className: 'muted' }, 'V tomhle měsíci zatím žádná útrata není.'),
      unsorted && h('p', { className: 'muted' }, 'Klepni na Nezařazené a přiřaď kategorie. Příště se stejný obchod zařadí sám.'),
      s.withdrawn > 0 && h('p', { className: 'muted' }, `Z bankomatu vybráno ${money(s.withdrawn)}, ručně zapsáno ${money(s.cashSpent)}. Výběr se do útraty nepočítá, zapisuj proto hotovostní nákupy.`)),
    trend(today),
    s.expenses.length > 0 && h('section', {}, h('h2', {}, 'Největší výdaje'), h('div', { className: 'rows' }, s.expenses.slice(0, 5).map((t) => row(t, true)))))];
}

function comparison({ change, day, previous }) {
  const pct = Math.round(Math.abs(change) * 100);
  const what = day ? `ke ${day}. ${+previous.slice(5)}.` : monthName(previous, false);
  if (!pct) return `Stejně jako ${what}`;
  return `O ${pct} % ${change > 0 ? 'víc' : 'míň'} než ${what}`;
}

function trend(today) {
  const months = Array.from({ length: 6 }, (_, i) => shiftMonth(monthOf(today), i - 5));
  const values = months.map((m) => summarize(state.list, m, state.convert).spent);
  if (values.filter((v) => v > 0).length < 2) return null;
  const max = Math.max(...values, 1);
  return h('section', {}, h('h2', {}, 'Posledních 6 měsíců'),
    h('div', { className: 'columns' }, months.map((m, i) => h('button', {
      'aria-label': `${monthName(m)}: ${money(values[i])}`, 'aria-pressed': String(m === state.month), onclick: () => go({ month: m }),
    }, h('span', { className: 'num' }, values[i] > 0 ? `${Math.round(values[i] / 100000).toLocaleString('cs-CZ')}` : '0'),
      h('i', { height: `${Math.max(0, values[i] / max) * 110}px` }),
      h('span', {}, asDate(`${m}-01`).toLocaleDateString('cs-CZ', { month: 'short' }))))),
    h('p', { className: 'muted' }, 'Útrata v tisících korun. Klepnutím otevřeš měsíc.'));
}

const welcome = () => h('main', {}, h('section', { className: 'welcome' },
  h('h2', {}, 'Začni výpisem z banky'),
  h('p', {}, 'Nahraj výpis z Revolutu nebo ze spořitelny. Data zůstanou jen v tomhle telefonu.'),
  h('button', { className: 'primary', onclick: pickFiles }, 'Nahrát výpisy'),
  h('button', { onclick: startDemo }, 'Prohlédnout ukázku')));

// ---------- pohyby ----------
function row(t, withDay) {
  const c = byId[t.category] || byId.ostatni;
  const czk = t.currency !== 'CZK' ? state.convert(t.amount, t.currency, t.date) : null;
  return h('button', { className: `row ${c.kind}`, onclick: () => editSheet(t) },
    h('span', { className: 'what' }, h('b', {}, t.title), h('small', {}, [c.name, withDay ? shortDay(t.date) : SOURCES[t.source]].join(' · '))),
    h('span', { className: 'num' }, `${t.amount > 0 ? '+' : ''}${money(t.amount, t.currency, true)}`, czk !== null && h('small', {}, money(czk))));
}

function filtered() {
  const q = fold(state.query);
  return state.list.filter((t) =>
    (state.allMonths || monthOf(t.date) === state.month) && (!state.category || t.category === state.category) &&
    (!q || fold(`${t.title} ${t.note}`).includes(q)))
    .sort((a, b) => (b.date + b.time).localeCompare(a.date + a.time));
}

function movements() {
  const results = h('div', { id: 'results' });
  const fill = () => {
    const list = filtered();
    const days = [];
    for (const t of list.slice(0, state.shown)) {
      if (days.at(-1)?.date !== t.date) days.push({ date: t.date, items: [] });
      days.at(-1).items.push(t);
    }
    results.replaceChildren(...(list.length ? [
      ...days.map((d) => h('section', {}, h('h2', { className: 'day' }, dayName(d.date)), h('div', { className: 'rows' }, d.items.map((t) => row(t))))),
      list.length > state.shown ? h('button', { onclick: () => { state.shown += 300; fill(); } }, `Zobrazit další (zbývá ${list.length - state.shown})`) : '',
    ] : [h('p', { className: 'muted empty' }, 'Nic tu není. Zkus jiný měsíc nebo kategorii.')]));
  };
  fill();
  const select = h('select', { id: 'filter', 'aria-label': 'Kategorie', onchange: (e) => { state.category = e.target.value; state.shown = 150; fill(); } },
    h('option', { value: '' }, 'Všechny kategorie'), options(state.category));
  return [h('main', { className: 'list' }, h('h1', {}, 'Pohyby'),
    h('div', { className: 'filters' },
      h('input', { id: 'search', type: 'search', placeholder: 'Hledat obchod', 'aria-label': 'Hledat obchod', value: state.query, oninput: (e) => { state.query = e.target.value; state.shown = 150; fill(); } }),
      select,
      h('div', { className: 'segmented' },
        h('button', { 'aria-pressed': String(!state.allMonths), onclick: () => go({ allMonths: false }) }, monthName(state.month)),
        h('button', { 'aria-pressed': String(state.allMonths), onclick: () => go({ allMonths: true }) }, 'Vše'))),
    results)];
}

const GROUPS = { expense: 'Útrata', income: 'Příjem', transfer: 'Nepočítá se' };
const options = (selected) => Object.entries(GROUPS).map(([kind, label]) => h('optgroup', { label },
  CATEGORIES.filter((c) => c.kind === kind).map((c) => h('option', { value: c.id, selected: c.id === selected }, c.name))));

// ---------- detail a ruční zápis ----------
function openSheet(title, ...content) {
  $('sheet').replaceChildren(h('div', { className: 'sheet-head' }, h('h2', {}, title), h('button', { 'aria-label': 'Zavřít', onclick: closeSheet }, '✕')), ...content);
  if (!$('sheet').open) $('sheet').showModal();
}
const closeSheet = () => $('sheet').close();
const field = (label, input) => h('label', {}, h('span', {}, label), input);

function editSheet(t) {
  if (t.source === 'rucne') return manualSheet(t);
  const key = ruleKey(t);
  const same = state.list.filter((x) => x.id !== t.id && x.source !== 'rucne' && ruleKey(x) === key);
  const select = h('select', { id: 'category' }, options(t.category));
  const all = h('input', { type: 'checkbox', id: 'all', checked: true });
  openSheet(t.title,
    h('p', { className: 'sheet-amount num' }, money(t.amount, t.currency, true)),
    h('p', { className: 'muted' }, [dayName(t.date), SOURCES[t.source], t.note].filter(Boolean).join(' · ')),
    field('Kategorie', select),
    h('label', { className: 'check' }, all, h('span', {}, `Zařadit tak vždy „${merchantKey(t.title)}“${same.length ? ` (i ${plural(same.length, 'další pohyb', 'další pohyby', 'dalších pohybů')})` : ''}`)),
    h('button', {
      className: 'primary', onclick: async () => {
        const changed = all.checked ? [t, ...same] : [t];
        const before = changed.map((x) => x.category);
        const rules = state.settings.rules;
        changed.forEach((x) => (x.category = select.value));
        if (all.checked) state.settings.rules = { ...rules, [key]: select.value };
        if (!await persist(changed, true)) { changed.forEach((x, i) => (x.category = before[i])); state.settings.rules = rules; return; }
        closeSheet();
        render();
      },
    }, 'Uložit'));
}

function manualSheet(t) {
  const amount = h('input', { id: 'amount', inputMode: 'decimal', autocomplete: 'off', placeholder: '0', required: true, value: t ? String(Math.abs(t.amount) / 100).replace('.', ',') : '' });
  const currency = h('select', { id: 'currency', 'aria-label': 'Měna' }, ['CZK', 'EUR', 'USD'].map((c) => h('option', { selected: c === (t?.currency || 'CZK') }, c)));
  const title = h('input', { id: 'title', maxLength: 80, placeholder: 'Třeba trh nebo oběd', value: t?.title || '' });
  const category = h('select', { id: 'category' }, options(t?.category || 'jidlo'));
  const date = h('input', { id: 'date', type: 'date', required: true, max: localToday(), value: t?.date || localToday() });
  openSheet(t ? 'Upravit výdaj' : 'Nový výdaj', h('form', {
    onsubmit: async (e) => {
      e.preventDefault();
      const value = parseAmount(amount.value);
      if (!value) { toast('Zadej částku.'); amount.focus(); return; }
      const sign = byId[category.value].kind === 'income' ? 1 : -1;
      const tx = {
        id: t?.id || `r${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`, source: 'rucne', date: date.value, time: t?.time || '', note: '', hint: '',
        amount: sign * Math.abs(value), currency: currency.value, title: title.value.trim() || byId[category.value].name, category: category.value,
      };
      if (!await persist([tx])) return;
      state.list = [...state.list.filter((x) => x.id !== tx.id), tx];
      closeSheet();
      toast('Uloženo');
      go({ month: monthOf(tx.date) });
    },
  },
  h('div', { className: 'amount' }, amount, currency), field('Za co', title), field('Kategorie', category), field('Datum', date),
  h('button', { className: 'primary' }, 'Uložit'),
  t && h('button', { type: 'button', className: 'danger', onclick: async () => {
    if (!state.demo) { try { await store.remove(t.id); } catch { toast('Smazání se nepovedlo.'); return; } }
    state.list = state.list.filter((x) => x.id !== t.id);
    closeSheet();
    render();
  } }, 'Smazat')));
  if (!t) amount.focus();
}

// ---------- import a data ----------
const picker = (accept, multiple, run) => {
  const input = h('input', { type: 'file', accept, multiple, hidden: true, onchange: () => { run([...input.files]); input.remove(); } });
  document.body.append(input);
  input.click();
};
function pickFiles() {
  if (state.demo) { toast('Nejdřív ukonči ukázku.'); return; }
  picker('.csv,.xlsx,.xls,.txt,text/csv,text/plain,text/comma-separated-values,application/vnd.ms-excel,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', true, importFiles);
}

async function importFiles(files) {
  const known = new Map(state.list.map((t) => [t.id, t]));
  const added = [];
  const report = [];
  for (const file of files) {
    try {
      const s = readStatement(await readTable(new Uint8Array(await file.arrayBuffer())));
      const fresh = s.transactions.filter((t) => !known.has(t.id));
      fresh.forEach((t) => { t.category = categorize(t, state.settings.rules, state.settings.ownName); known.set(t.id, t); added.push(t); });
      const transfers = fresh.filter((t) => byId[t.category].kind === 'transfer').length;
      report.push(h('div', { className: 'result' }, h('b', {}, `${SOURCES[s.source]}: ${plural(fresh.length, 'nový pohyb', 'nové pohyby', 'nových pohybů')}`),
        h('small', {}, [
          s.transactions.length - fresh.length && `${s.transactions.length - fresh.length} už tu bylo`,
          transfers && `${plural(transfers, 'převod nebo výběr', 'převody nebo výběry', 'převodů nebo výběrů')} mimo útratu`,
          s.unfinished && `${s.unfinished} nedokončených vynecháno`,
          s.unreadable && `${plural(s.unreadable, 'řádek', 'řádky', 'řádků')} nešlo přečíst`,
        ].filter(Boolean).join(' · '))));
    } catch (e) {
      console.error(e);
      report.push(h('div', { className: 'result bad' }, h('b', {}, `${file.name}: ${e.message || 'soubor nejde přečíst.'}`),
        e.columns?.length > 0 && h('small', {}, `Sloupce v souboru: ${e.columns.join(', ')}`)));
    }
  }
  if (added.length) {
    const before = state.settings;
    state.settings = { ...before, lastImport: Date.now() };
    if (!await persist(added, true)) { state.settings = before; return; }
    state.list = [...state.list, ...added];
    navigator.storage?.persist?.();
    state.month = monthOf(added.reduce((m, t) => (t.date > m ? t.date : m), ''));
    state.view = 'prehled';
  }
  render();
  openSheet('Import hotový', ...report, added.length > 0 && h('button', { className: 'primary', onclick: () => { closeSheet(); backup(); } }, 'Uložit zálohu'), h('button', { onclick: closeSheet }, 'Zavřít'));
}

const needsBackup = () => !state.demo && state.list.length > 0 && (state.settings.lastImport || 0) > (state.settings.lastBackup || 0);

async function backup() {
  if (state.demo) { toast('Ukázku není potřeba zálohovat.'); return; }
  const { rules, ownName, lastImport } = state.settings;
  const data = JSON.stringify({ app: 'vydaje', version: 1, transactions: state.list, settings: { rules, ownName, lastImport } });
  const file = new File([data], `vydaje-zaloha-${localToday()}.json`, { type: 'application/json' });
  try {
    if (navigator.canShare?.({ files: [file] })) await navigator.share({ files: [file] });
    else {
      const url = URL.createObjectURL(file);
      h('a', { href: url, download: file.name }).click();
      setTimeout(() => URL.revokeObjectURL(url), 60000);
    }
  } catch (e) {
    if (e.name !== 'AbortError') toast('Zálohu se nepovedlo uložit.');
    return;
  }
  state.settings.lastBackup = Date.now();
  await persist([], true);
  toast('Záloha předána k uložení');
  render();
}

const restore = () => picker('.json,application/json', false, async ([file]) => {
  let data;
  try {
    data = JSON.parse(await file.text());
    const ok = (t) => t && typeof t.id === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(t.date) && Number.isInteger(t.amount) && typeof t.title === 'string' && /^[A-Z]{3}$/.test(t.currency) && byId[t.category];
    if (data.app !== 'vydaje' || !Array.isArray(data.transactions) || !data.transactions.every(ok)) throw new Error('tvar');
  } catch { toast('Tohle není záloha z téhle aplikace.'); return; }
  confirmSheet('Obnovit ze zálohy?', `Záloha obsahuje ${plural(data.transactions.length, 'pohyb', 'pohyby', 'pohybů')} a nahradí všechno, co je teď v telefonu (${plural(state.list.length, 'pohyb', 'pohyby', 'pohybů')}).`, 'Obnovit', async () => {
    const settings = { ...data.settings, lastBackup: Date.now() };
    await store.replaceAll(data.transactions, settings);
    Object.assign(state, { list: data.transactions, settings });
  });
});

function confirmSheet(title, text, action, run) {
  openSheet(title, h('p', {}, text),
    h('button', { className: 'danger', onclick: async () => {
      try { await run(); toast('Hotovo'); } catch (e) { console.error(e); toast('Nepovedlo se to, data zůstala beze změny.'); }
      closeSheet();
      render();
    } }, action),
    h('button', { onclick: closeSheet }, 'Zrušit'));
}

function dataView() {
  const last = Object.keys(state.rates).sort().at(-1);
  const name = h('input', { id: 'own', autocomplete: 'name', value: state.settings.ownName || '', onchange: async () => {
    state.settings.ownName = name.value.trim();
    const changed = state.demo ? [] : state.list.filter((t) => ['ostatni', 'prijem'].includes(t.category) && categorize(t, state.settings.rules, state.settings.ownName) === 'prevod');
    changed.forEach((t) => (t.category = 'prevod'));
    if (await persist(changed, true)) toast(changed.length ? `Jako převod označeno: ${changed.length}` : 'Uloženo');
  } });
  return [h('main', { className: 'list' }, h('h1', {}, 'Výpisy a data'),
    h('section', {}, h('h2', {}, 'Nahrát výpisy'),
      h('p', {}, h('b', {}, 'Revolut: '), 'Účty, vyber měnu, Více, Výpis, formát Excel. Zopakuj pro každou měnu.'),
      h('p', {}, h('b', {}, 'Spořitelna: '), 'v George na webu otevři historii účtu a exportuj seznam transakcí do CSV.'),
      h('p', { className: 'muted' }, 'Můžeš vybrat víc souborů najednou. Co už tu je, se podruhé nepřidá.'),
      h('button', { className: 'primary', onclick: pickFiles }, 'Vybrat soubory')),
    h('section', {}, h('h2', {}, 'Tvoje jméno'),
      field('Jak je uvedené u účtu', name),
      h('p', { className: 'muted' }, 'Platby na tohle jméno se berou jako převod mezi vlastními účty, ne jako útrata.')),
    h('section', {}, h('h2', {}, 'Záloha'),
      h('p', {}, 'Data jsou jen v tomhle telefonu. Zálohu si ulož třeba do iCloudu, bez ní je po ztrátě telefonu nebo smazání aplikace neobnovíš.'),
      h('p', { className: 'muted' }, state.settings.lastBackup ? `Poslední záloha: ${new Date(state.settings.lastBackup).toLocaleDateString('cs-CZ')}` : 'Zatím žádná záloha.'),
      h('button', { onclick: backup }, 'Uložit zálohu'),
      h('button', { onclick: () => (state.demo ? toast('Nejdřív ukonči ukázku.') : restore()) }, 'Obnovit ze zálohy')),
    h('section', {}, h('h2', {}, 'Kurzy ČNB'),
      h('p', { className: 'muted' }, state.demo ? 'Ukázka počítá s vymyšlenými kurzy.' : last ? `Poslední kurz je z ${asDate(last).toLocaleDateString('cs-CZ')}.` : 'Kurzy se zatím nenačetly. Eura a dolary proto nejsou v korunovém součtu.')),
    h('section', {}, h('h2', {}, 'Ostatní'),
      h('button', { onclick: state.demo ? endDemo : startDemo }, state.demo ? 'Ukončit ukázku' : 'Prohlédnout ukázku'),
      !state.demo && state.list.length > 0 && h('button', { className: 'danger', onclick: () => confirmSheet('Smazat všechna data?', 'Pohyby i naučené kategorie z telefonu zmizí. Vrátíš je jen ze zálohy.', 'Smazat všechno', async () => {
        await store.replaceAll([], {});
        Object.assign(state, { list: [], settings: {} });
      }) }, 'Smazat všechna data')))];
}

// ---------- ukázka ----------
let real;
function startDemo() {
  real = { list: state.list, settings: state.settings, convert: state.convert };
  Object.assign(state, { demo: true, list: demoTransactions(localToday()), settings: {}, convert: makeConverter(DEMO_RATES) });
  go({ view: 'prehled', month: monthOf(localToday()), category: '', query: '' });
}
function endDemo() {
  Object.assign(state, real, { demo: false });
  go({ view: 'prehled', month: monthOf(localToday()), category: '', query: '' });
}

// ---------- vykreslení ----------
function go(change) {
  const moved = change.view && change.view !== state.view;
  Object.assign(state, change, { shown: 150 });
  render();
  if (moved) scrollTo(0, 0);
}
const VIEWS = { prehled: overview, pohyby: movements, data: dataView };
function render() {
  $('app').replaceChildren(...VIEWS[state.view]().filter(Boolean));
  const tab = (view, label) => h('button', { 'aria-current': state.view === view ? 'page' : null, onclick: () => go({ view, category: '', query: '' }) }, label);
  $('nav').replaceChildren(tab('prehled', 'Přehled'), tab('pohyby', 'Pohyby'), h('button', { className: 'add', onclick: () => manualSheet() }, 'Přidat'), tab('data', 'Výpisy'));
}

async function start() {
  try {
    Object.assign(state, await store.loadAll().then(({ transactions, settings }) => ({ list: transactions, settings })));
  } catch (e) {
    console.error(e);
    $('app').replaceChildren(h('main', { className: 'list' }, h('h1', {}, 'Data se nepodařilo otevřít'), h('p', {}, 'Zavři aplikaci a otevři ji znovu. V anonymním okně fungovat nemusí.')));
    return;
  }
  state.convert = makeConverter({});
  render();
  try {
    const response = await fetch('data/rates.json');
    if (response.ok) state.rates = await response.json();
  } catch (e) { console.warn('Kurzy nejsou dostupné', e); }
  const convert = makeConverter(state.rates);
  if (state.demo) real.convert = convert; else state.convert = convert;
  if (!$('sheet').open && state.view !== 'data') render();
}
$('sheet').addEventListener('click', (e) => { if (e.target === $('sheet')) closeSheet(); });
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch((e) => console.warn(e));
start();
