import { readTable } from './lib/table.js';
import { readStatement, parseAmount, fold } from './lib/statement.js';
import { CATEGORIES, ASK, byId, categorize, ruleKey, findRule, needsCheck, applyRules, checkGroups } from './lib/categories.js';
import { makeConverter } from './lib/rates.js';
import { summarize, compareToPrevious, shiftMonth, monthOf, cumulative, daysLeft } from './lib/summary.js';
import { monthReport } from './lib/report.js';
import * as store from './lib/store.js';
import { demoTransactions, DEMO_RATES, DEMO_BUDGETS, DEMO_RULES } from './lib/demo.js';
import { icon, svg } from './lib/icons.js';
import { FIREBASE } from './lib/config.js';
import { makeSync } from './lib/sync.js';
import { makeSyncUi } from './lib/sync-ui.js';

const $ = (id) => document.getElementById(id);
// Velké okno má menu vlevo a dva sloupce, ještě širší i detail platby vedle seznamu. Stejné hranice jsou ve styles.css.
const wide = matchMedia('(min-width: 900px) and (min-height: 500px)');
const aside = matchMedia('(min-width: 1180px) and (min-height: 500px)');
const mouse = matchMedia('(hover: hover) and (pointer: fine)');
const localToday = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
const state = {
  view: 'prehled', month: monthOf(localToday()), list: [], settings: {}, rates: {}, convert: makeConverter({}),
  demo: false, query: '', category: '', account: '', allMonths: false, shown: 120, chart: 'mesic', scroll: {}, picked: '',
};
const ACCOUNTS = {
  revolut: { name: 'Revolut', icon: 'credit-card', color: '#3b5bdb' },
  sporitelna: { name: 'Spořitelna', icon: 'landmark', color: '#1f6fb5' },
  rucne: { name: 'Hotovost', icon: 'wallet', color: '#12875a' },
};

// ---------- pomocné ----------
function h(tag, props, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'css') for (const [name, value] of Object.entries(v)) el.style.setProperty(name, value);
    else if (k in el && k !== 'list') el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  el.append(...children.flat(3).filter((c) => c != null && c !== false));
  return el;
}
const formats = {};
function money(cents, currency = 'CZK', exact = currency !== 'CZK') {
  const key = currency + exact;
  try {
    formats[key] ??= new Intl.NumberFormat('cs-CZ', { style: 'currency', currency, currencyDisplay: 'narrowSymbol', minimumFractionDigits: exact ? 2 : 0, maximumFractionDigits: exact ? 2 : 0 });
    return formats[key].format(cents / 100).replace(/^-/, '−');
  } catch { return `${(cents / 100).toFixed(2)} ${currency}`; }
}
// Haléře ukazujeme jen tam, kde nějaké jsou.
const amountOf = (t) => money(t.amount, t.currency, t.currency !== 'CZK' || t.amount % 100 !== 0);
const asDate = (iso) => new Date(`${iso}T12:00:00`);
const capital = (s) => s[0].toUpperCase() + s.slice(1);
const monthName = (m, withYear = true) => asDate(`${m}-01`).toLocaleDateString('cs-CZ', withYear ? { month: 'long', year: 'numeric' } : { month: 'long' });
function dayName(d) {
  const today = localToday();
  if (d === today) return 'Dnes';
  const y = asDate(today); y.setDate(y.getDate() - 1);
  if (asDate(d).toDateString() === y.toDateString()) return 'Včera';
  return capital(asDate(d).toLocaleDateString('cs-CZ', { weekday: 'long', day: 'numeric', month: 'numeric' }));
}
const plural = (n, one, few, many) => `${n.toLocaleString('cs-CZ')} ${n === 1 ? one : n > 1 && n < 5 ? few : many}`;
const badge = ({ icon: name, color }, className = '') => h('span', { className: `badge ${className}`, css: { '--c': color } }, icon(name));
const label = (c) => c.short || c.name;

let toastTimer;
function toast(text) {
  const el = $('toast');
  el.textContent = text;
  // Jako popover se ukáže i nad otevřeným panelem.
  if (el.showPopover) { if (el.matches(':popover-open')) el.hidePopover(); el.showPopover(); }
  requestAnimationFrame(() => (el.className = 'on'));
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => ($('toast').className = ''), 3500);
}
let writes = 0;
async function persist(changed = [], settings = false, auto = false) {
  if (state.demo) return true;
  writes++;
  try {
    await store.save(changed, settings ? state.settings : undefined, auto);
    cloud?.soon();
    return true;
  } catch (e) {
    console.error(e);
    toast('Uložení se nepovedlo. Zkontroluj volné místo v zařízení.');
    return false;
  }
}
const loaded = (transactions, settings) => ({ list: applyRules(transactions, settings.rules), settings });
async function saveSettings(change) {
  const before = state.settings;
  state.settings = { ...before, ...change };
  if (await persist([], true)) return true;
  state.settings = before;
  return false;
}

// ---------- přehled ----------
const firstMonth = () => monthOf(state.list.reduce((m, t) => (t.date < m ? t.date : m), localToday()));
function moveMonth(by) {
  const next = shiftMonth(state.month, by);
  if (next < firstMonth() || next > monthOf(localToday())) return;
  go({ month: next }, by > 0 ? 'next' : 'prev');
}
const monthBar = () => h('div', { className: 'monthbar' },
  h('button', { className: 'round', 'aria-label': 'Předchozí měsíc', disabled: state.month <= firstMonth(), onclick: () => moveMonth(-1) }, icon('chevron-left')),
  h('h1', {}, capital(monthName(state.month))),
  h('button', { className: 'round', 'aria-label': 'Další měsíc', disabled: state.month >= monthOf(localToday()), onclick: () => moveMonth(1) }, icon('chevron-right')));

const demoBar = () => state.demo && h('div', { className: 'demobar' }, h('span', {}, 'Ukázka s vymyšlenými daty'), h('button', { onclick: endDemo }, 'Ukončit'));
const uploadButton = () => h('button', { className: 'upload', 'aria-label': 'Nahrát výpis', title: 'Nahrát výpis', onclick: pickFiles }, icon('upload'), h('span', {}, 'Nahrát výpis'));
const columns = (left, right) => h('div', { className: 'cols' }, h('div', {}, ...left.filter(Boolean)), h('div', {}, ...right.filter(Boolean)));
const card = (title, action, ...body) => h('section', {}, (title || action) && h('div', { className: 'head' }, h('h2', {}, title), action), h('div', { className: 'card' }, ...body));

function donut(s) {
  const total = s.categories.reduce((n, c) => n + c.czk, 0);
  const ring = svg('svg', { viewBox: '0 0 200 200', 'aria-hidden': 'true' }, svg('circle', { cx: 100, cy: 100, r: 84, class: 'ring' }));
  const length = 2 * Math.PI * 84;
  const parts = s.categories.filter((c) => c.czk / total >= 0.03);
  const rest = total - parts.reduce((n, c) => n + c.czk, 0);
  let at = 0;
  for (const c of [...parts, ...(rest > 0 ? [{ czk: rest, color: 'var(--rest)' }] : [])]) {
    const size = (c.czk / total) * length;
    const gap = parts.length > 1 ? 3 : 0;
    const arc = svg('circle', { cx: 100, cy: 100, r: 84, class: 'arc', 'stroke-dasharray': `${Math.max(1, size - gap)} ${length}`, 'stroke-dashoffset': -at });
    arc.style.stroke = c.color;
    ring.append(arc);
    at += size;
  }
  return ring;
}

function overview() {
  if (!state.list.length) return [h('main', {}, h('h1', { className: 'title' }, 'Přehled'), cloud?.note(), welcome())];
  const today = localToday();
  const s = summarize(state.list, state.month, state.convert);
  const diff = compareToPrevious(state.list, state.month, today, state.convert);
  const pct = diff && Math.round(Math.abs(diff.change) * 100);
  const other = Object.entries(s.byCurrency).filter(([c, v]) => c !== 'CZK' && v > 0);
  const accounts = Object.keys(ACCOUNTS).filter((id) => id !== 'rucne' || state.list.some((t) => t.source === id));
  const latest = state.list.filter((t) => monthOf(t.date) === state.month).sort(newest).slice(0, 4);

  const hero = h('div', { className: 'hero' }, h('div', { className: 'donut' }, donut(s),
    h('div', { className: 'center' }, h('span', {}, 'Utraceno'), h('strong', { className: 'num' }, money(s.spent)),
      diff && h('small', { className: diff.change > 0 && pct ? 'up' : 'down' }, pct ? `${diff.change > 0 ? '+' : '−'}${pct} %` : 'beze změny'))),
    diff && h('p', { className: 'muted' }, diff.day ? `Srovnání s útratou do ${diff.day}. ${+diff.previous.slice(5)}.` : `Srovnání s předchozím měsícem`),
    h('dl', {},
      h('div', {}, h('dt', {}, 'Příjmy'), h('dd', { className: 'num' }, money(s.income))),
      h('div', {}, h('dt', {}, 'Rozdíl'), h('dd', { className: 'num' }, money(s.income - s.spent)))));
  const foreign = other.length > 0 && h('p', { className: 'foot' }, 'V útratě je i ', other.map(([c, v], i) => [i ? ' a ' : '', h('b', { className: 'num' }, money(v, c))]), '.');
  swipe(hero, moveMonth);

  const top = h('div', { className: 'top' }, monthBar(), uploadButton());
  const missing = s.missingRate > 0 && h('p', { className: 'note' }, `V součtu chybí ${plural(s.missingRate, 'pohyb', 'pohyby', 'pohybů')} v cizí měně, protože zatím není kurz ČNB.`);
  const unsaved = needsBackup() && h('button', { className: 'note', onclick: backup }, 'Máš nezálohovaná data. ', h('b', {}, 'Zálohovat'));
  const perAccount = h('div', { className: 'accounts' }, accounts.map((id) => {
    const mine = summarize(state.list.filter((t) => t.source === id), state.month, state.convert);
    return h('button', { className: 'account', onclick: () => openMovements({ account: id }) }, badge(ACCOUNTS[id]), h('span', {}, ACCOUNTS[id].name), h('b', { className: 'num' }, money(mine.spent)));
  }));
  const categories = card('Kategorie', null, s.categories.length ? s.categories.map((c) => {
    const share = Math.round((c.czk / s.categories.reduce((n, x) => n + x.czk, 0)) * 100);
    return h('button', { className: 'row share', onclick: () => openMovements({ category: c.id }) }, badge(c),
      h('span', { className: 'what' }, h('b', {}, c.name), h('i', { className: 'bar' }, h('i', { css: { width: `${Math.max(2, (c.czk / s.categories[0].czk) * 100)}%`, background: c.color } }))),
      h('span', { className: 'sum num' }, h('b', {}, money(c.czk)), h('small', {}, `${share || '<1'} %`)));
  }) : h('p', { className: 'empty' }, 'Tenhle měsíc zatím bez útraty.'));
  const cash = s.withdrawn > 0 && h('p', { className: 'foot' }, `Z bankomatu vybráno ${money(s.withdrawn)}, hotově zapsáno ${money(s.cashSpent)}. Výběr se do útraty nepočítá.`);
  const recent = latest.length > 0 && card('Poslední pohyby', h('button', { className: 'link', onclick: () => openMovements({}) }, 'Všechny'), latest.map((t) => row(t)));
  const report = reportCard(today);
  if (wide.matches) return [h('main', { className: 'wide' }, demoBar(), top, cloud?.note(), columns([hero, checkNote(), perAccount, progress(today)], [missing, unsaved, report, categories, foreign, cash, recent]))];
  return [h('main', {}, ...[demoBar(), top, cloud?.note(), hero, missing, checkNote(), categories, foreign, cash, unsaved, report, perAccount, progress(today), recent].filter(Boolean))];
}

function progress(today) {
  const tabs = h('div', { className: 'segmented small' }, [['mesic', 'Měsíc'], ['pulrok', '6 měsíců']].map(([id, text]) =>
    h('button', { 'aria-pressed': String(state.chart === id), onclick: () => go({ chart: id }) }, text)));
  return card('Vývoj', tabs, state.chart === 'mesic' ? monthChart(today) : halfYear(today));
}
function monthChart(today) {
  const running = state.month === monthOf(today);
  const now = cumulative(state.list, state.month, state.convert, running ? +today.slice(8) : undefined);
  const before = cumulative(state.list, shiftMonth(state.month, -1), state.convert);
  const days = Math.max(before.length, cumulative([], state.month, state.convert).length);
  const max = Math.max(...now, ...before, 1) * 1.06;
  const point = (v, i) => [(i / (days - 1)) * 100, 100 - (Math.max(0, v) / max) * 100];
  const path = (list) => list.map((v, i) => `${i ? 'L' : 'M'}${point(v, i).map((n) => n.toFixed(2)).join(' ')}`).join('');
  const line = (d, cls) => svg('path', { d, class: cls, 'vector-effect': 'non-scaling-stroke' });
  const dot = h('i', { className: 'dot' });
  const rule = h('i', { className: 'rule' });
  const text = h('p', { className: 'reading' });
  const show = (i) => {
    const k = Math.max(0, Math.min(now.length - 1, i));
    const [x, y] = point(now[k], k);
    dot.style.left = rule.style.left = `${x}%`;
    dot.style.top = `${y}%`;
    text.replaceChildren(h('span', {}, `Do ${k + 1}. dne `), h('b', { className: 'num' }, money(now[k])), before[k] > 0 ? h('span', { className: 'muted' }, ` minule ${money(before[Math.min(k, before.length - 1)])}`) : '');
  };
  const plot = h('div', { className: 'plot' },
    svg('svg', { viewBox: '0 0 100 100', preserveAspectRatio: 'none', 'aria-hidden': 'true' },
      line(`${path(now)}L${point(0, now.length - 1)[0]} 100L0 100Z`, 'area'), line(path(before), 'before'), line(path(now), 'now')), rule, dot);
  const scrub = (e) => { const r = plot.getBoundingClientRect(); plot.classList.add('active'); show(Math.round(((e.clientX - r.left) / r.width) * (days - 1))); };
  const stop = () => { plot.classList.remove('active'); show(now.length - 1); };
  plot.addEventListener('pointerdown', scrub);
  plot.addEventListener('pointermove', (e) => (e.pointerType === 'mouse' || e.buttons) && scrub(e));
  ['pointerup', 'pointercancel', 'pointerleave'].forEach((n) => plot.addEventListener(n, stop));
  show(now.length - 1);
  return h('div', { className: 'chart' }, text, plot, h('div', { className: 'axis' }, h('span', {}, '1.'), h('span', {}, `${Math.round(days / 2)}.`), h('span', {}, `${days}.`)),
    h('div', { className: 'legend' }, h('span', { className: 'k-now' }, capital(monthName(state.month, false))), h('span', { className: 'k-before' }, capital(monthName(shiftMonth(state.month, -1), false)))));
}
function halfYear(today) {
  const months = Array.from({ length: 6 }, (_, i) => shiftMonth(monthOf(today), i - 5));
  const values = months.map((m) => summarize(state.list, m, state.convert).spent);
  const max = Math.max(...values, 1);
  return h('div', { className: 'chart' }, h('div', { className: 'columns' }, months.map((m, i) => h('button', {
    'aria-label': `${monthName(m)}: ${money(values[i])}`, 'aria-pressed': String(m === state.month), onclick: () => go({ month: m }),
  }, h('span', { className: 'num' }, Math.max(0, values[i] / 100000).toLocaleString('cs-CZ', { maximumFractionDigits: 0 })), h('i', { css: { height: `${Math.max(2, (values[i] / max) * 120)}px` } }),
  h('span', {}, asDate(`${m}-01`).toLocaleDateString('cs-CZ', { month: 'short' }))))), h('p', { className: 'muted' }, 'V tisících korun. Klepnutím otevřeš měsíc.'));
}

const welcome = () => h('div', { className: 'welcome' },
  h('div', { className: 'cluster' }, ['jidlo', 'doprava', 'restaurace', 'zabava', 'cestovani'].map((id) => badge(byId[id], 'big'))),
  h('h2', {}, 'Zjisti, za co utrácíš'),
  h('p', {}, 'Nahraj výpis z Revolutu nebo ze spořitelny. Data zůstanou ve tvých zařízeních.'),
  h('button', { className: 'primary', onclick: pickFiles }, 'Nahrát výpis'),
  cloud && !cloud.on() && h('button', { className: 'plain', onclick: cloud.open }, 'Mám data na jiném zařízení'),
  h('button', { className: 'plain', onclick: startDemo }, 'Prohlédnout ukázku'));

// ---------- pohyby ----------
const newest = (a, b) => (b.date + b.time).localeCompare(a.date + a.time);
function row(t, open = editSheet) {
  const c = byId[t.category] || byId.ostatni;
  const czk = t.currency !== 'CZK' ? state.convert(t.amount, t.currency, t.date) : null;
  return h('button', { className: `row ${c.kind}`, 'data-id': t.id, onclick: () => open(t) }, badge(c),
    h('span', { className: 'what' }, h('b', {}, t.title), h('small', {}, `${label(c)} · ${ACCOUNTS[t.source]?.name ?? ''}`)),
    h('span', { className: 'sum num' }, h('b', {}, `${t.amount > 0 ? '+' : ''}${amountOf(t)}`), czk !== null && h('small', {}, money(czk))));
}
const openMovements = (change) => { state.scroll.pohyby = 0; go({ view: 'pohyby', category: '', account: '', query: '', allMonths: false, ...change }); };

function filtered() {
  const q = fold(state.query);
  return state.list.filter((t) => (state.allMonths || monthOf(t.date) === state.month) && (!state.category || t.category === state.category) &&
    (!state.account || t.source === state.account) && (!q || fold(`${t.title} ${t.note}`).includes(q))).sort(newest);
}
function movements() {
  const results = h('div', { id: 'results' });
  const side = aside.matches && h('aside', { className: 'card side' });
  const pick = (t) => (side ? pickRow(t) : editSheet(t));
  const fill = () => {
    const list = filtered();
    const days = [];
    for (const t of list.slice(0, state.shown)) {
      if (days.at(-1)?.date !== t.date) days.push({ date: t.date, items: [], sum: 0 });
      days.at(-1).items.push(t);
      if (byId[t.category]?.kind === 'expense') days.at(-1).sum -= state.convert(t.amount, t.currency, t.date) ?? 0;
    }
    results.replaceChildren(...(list.length ? [...days.map((d) => h('section', { className: 'day' }, h('div', { className: 'head' }, h('h2', {}, dayName(d.date)), d.sum !== 0 && h('span', { className: 'num' }, money(-d.sum))), h('div', { className: 'card' }, d.items.map((t) => row(t, pick))))),
      list.length > state.shown ? h('button', { className: 'plain', onclick: () => { state.shown += 200; fill(); } }, 'Zobrazit starší') : '']
      : [h('div', { className: 'nothing' }, icon('search'), h('b', {}, 'Žádné pohyby'), h('p', {}, state.list.length ? 'Zkus jiný měsíc nebo zruš filtr.' : 'Nahraj výpis nebo přidej výdaj tlačítkem plus.'))]));
    if (side) { panel.el = side; panel.show(list.find((t) => t.id === state.picked) || list[0], results); }
  };
  fill();
  const present = new Set(state.list.map((t) => t.category));
  const chip = (text, on, change, dot) => h('button', { className: 'chip', 'aria-pressed': String(on), onclick: () => go({ ...change, shown: 120 }) }, dot && h('i', { css: { background: dot } }), text);
  const picked = byId[state.category];
  const chips = h('div', { className: 'chips' }, chip('Vše', !state.category && !state.account, { category: '', account: '' }),
    h('button', { className: 'chip', 'aria-pressed': String(!!picked), 'aria-haspopup': 'dialog', onclick: () => filterSheet(CATEGORIES.filter((c) => present.has(c.id) || c === picked)) },
      picked && h('i', { css: { background: picked.color } }), picked ? label(picked) : 'Kategorie', icon('chevron-down')),
    Object.entries(ACCOUNTS).map(([id, a]) => chip(a.name, state.account === id, { account: state.account === id ? '' : id })));
  queueMicrotask(() => requestAnimationFrame(() => { const on = [...chips.querySelectorAll('[aria-pressed=true]')].at(-1); if (on) chips.scrollLeft = on.offsetLeft - 90; }));
  const search = h('label', { className: 'search' }, icon('search'), h('input', { id: 'search', type: 'search', placeholder: 'Hledat obchod', 'aria-label': 'Hledat obchod', value: state.query, oninput: (e) => { panel.leave(); state.query = e.target.value; state.shown = 120; fill(); } }), h('kbd', { 'aria-hidden': 'true' }, '/'));
  const period = state.allMonths ? h('h2', {}, 'Všechny měsíce') : monthBar();
  const range = h('button', { className: 'link', onclick: () => go({ allMonths: !state.allMonths }) }, state.allMonths ? 'Po měsících' : 'Celé období');
  if (wide.matches) {
    return [h('main', { className: 'wide' }, demoBar(), h('div', { className: 'top' }, period, range, uploadButton()),
      h('div', { className: side ? 'cols list' : '' }, h('div', {}, h('div', { className: 'filters' }, search, chips), results), side))];
  }
  return [h('main', {}, demoBar(), h('div', { className: 'top' }, h('h1', { className: 'title' }, 'Pohyby'), uploadButton()), search, chips, h('div', { className: 'period' }, period, range), results)];
}
function filterSheet(list) {
  const set = (category) => { closeSheet(); go({ category, shown: 120 }); };
  openSheet('Kategorie', {}, categoryGrid(list, state.category, set), state.category && h('button', { className: 'plain', onclick: () => set('') }, 'Zobrazit všechny'));
}
// Detail platby vedle seznamu. Rozdělaná změna kategorie se uloží i při přechodu jinam.
const panel = {
  el: null, t: null, form: null,
  dirty() { return !!this.el?.isConnected && !!this.form?.dirty(); },
  show(t, rows = $('results')) {
    this.t = t; this.form = null;
    state.picked = t?.id || '';
    rows.querySelectorAll('.row').forEach((x) => (x.dataset.id === state.picked ? x.setAttribute('aria-current', 'true') : x.removeAttribute('aria-current')));
    this.el.hidden = !t;
    if (!t) return;
    const button = h('button', { className: 'primary', onclick: () => this.save() }, t.source === 'rucne' ? 'Upravit' : 'Uložit');
    if (t.source === 'rucne') { button.onclick = null; button.addEventListener('click', () => manualSheet(t)); this.el.replaceChildren(h('div', { className: 'body' }, detailHead(t)), button); return; }
    this.form = detailForm(t);
    this.el.replaceChildren(h('div', { className: 'body' }, ...this.form.nodes), button);
  },
  async save() { const { form } = this; if (form && await form.save()) render(); },
  leave() { if (this.dirty()) { const { form } = this; this.form = null; form.save().then(render); } },
};
function pickRow(t) {
  panel.leave();
  panel.show(t);
}

// ---------- rozpočty ----------
function budgets() {
  const today = localToday();
  const s = summarize(state.list, monthOf(today), state.convert);
  const limits = state.settings.budgets || {};
  const left = daysLeft(today);
  const item = (id, spent, look, name) => {
    const limit = limits[id];
    const rest = limit - spent;
    return h('button', { className: 'budget', onclick: () => budgetSheet(id, name) }, h('div', { className: 'line' }, badge(look), h('b', {}, name), h('span', { className: 'num' }, `${money(spent)} z ${money(limit)}`)),
      h('i', { className: 'bar' }, h('i', { css: { width: `${Math.min(100, Math.max(1, (spent / limit) * 100))}%`, background: rest < 0 ? 'var(--bad)' : 'var(--accent)' } })),
      h('small', { className: rest < 0 ? 'over' : '' }, rest < 0 ? `Překročeno o ${money(-rest)}` : `Zbývá ${money(rest)}, tedy ${money(rest / left)} na den`));
  };
  const set = CATEGORIES.filter((c) => limits[c.id]);
  const free = CATEGORIES.filter((c) => c.kind === 'expense' && !limits[c.id] && c.id !== 'ostatni');
  const head = [demoBar(), h('h1', { className: 'title' }, 'Rozpočty'), h('p', { className: 'subtitle' }, `${capital(monthName(monthOf(today)))}, ${left === 1 ? 'poslední den' : `zbývá ${plural(left, 'den', 'dny', 'dní')}`}`)];
  const whole = limits.celkem ? h('div', { className: 'card' }, item('celkem', s.spent, { icon: 'target', color: 'var(--accent-fill)' }, 'Celkem')) :
    h('button', { className: 'card promo', onclick: () => budgetSheet('celkem', 'Celkem') }, badge({ icon: 'target', color: 'var(--accent-fill)' }), h('span', {}, h('b', {}, 'Nastavit měsíční rozpočet'), h('small', {}, 'Uvidíš, kolik můžeš utratit každý den do konce měsíce.')));
  const mine = set.length > 0 && card('Kategorie', null, set.map((c) => item(c.id, s.byCategory[c.id] || 0, c, c.name)));
  const add = free.length > 0 && card('Přidat rozpočet', null, h('div', { className: 'grid' }, free.map((c) => h('button', { onclick: () => budgetSheet(c.id, c.name) }, badge(c), h('span', {}, label(c))))));
  if (wide.matches) return [h('main', { className: 'wide' }, ...head, columns([whole, add], [mine]))];
  return [h('main', {}, ...head, whole, mine, add)];
}
function average(id) {
  const months = [1, 2, 3].map((n) => summarize(state.list, shiftMonth(monthOf(localToday()), -n), state.convert)).filter((s) => s.count);
  return months.length ? months.reduce((n, s) => n + (id === 'celkem' ? s.spent : s.byCategory[id] || 0), 0) / months.length : 0;
}
function budgetSheet(id, name) {
  const current = state.settings.budgets?.[id];
  const pad = keypad(current ? String(current / 100) : '');
  const usual = Math.round(average(id) / 10000) * 10000;
  const save = async (value) => {
    const next = { ...state.settings.budgets };
    if (value) next[id] = value; else delete next[id];
    if (await saveSettings({ budgets: next })) { closeSheet(); render(); }
  };
  const done = () => { const v = parseAmount(pad.value()); if (v > 0) save(v); else toast('Zadej částku.'); };
  openSheet(`Rozpočet: ${name}`, { done, pad },
    h('div', { className: 'amount' }, pad.display, h('span', {}, 'Kč')),
    usual > 0 && h('button', { className: 'chip center-chip', onclick: () => pad.set(String(usual / 100)) }, `Tvůj průměr ${money(usual)}`),
    pad.keys, saveButton(done), current && h('button', { type: 'button', className: 'plain bad', onclick: () => save(0) }, 'Zrušit rozpočet'));
}

// ---------- panel zespodu ----------
let closing;
let active = {}; // ovládání otevřeného panelu pro klávesnici
function openSheet(title, { done, doneText = 'Hotovo', cancel = 'Zrušit', back = closeSheet, pad } = {}, ...content) {
  const sheet = $('sheet');
  const head = h('header', {}, h('i', { className: 'grab' }), h('button', { className: 'link', onclick: back }, cancel), h('h2', {}, title), done ? h('button', { className: 'link strong', onclick: done }, doneText) : h('span'));
  dragToClose(head, sheet);
  clearTimeout(closing);
  sheet.classList.remove('closing');
  sheet.style.transform = '';
  sheet.setAttribute('aria-label', title);
  sheet.replaceChildren(head, h('div', { className: 'body' }, ...content));
  active = { done, back, pad };
  if (!sheet.open) sheet.showModal();
  // Myší a klávesnicí se rovnou píše, na dotyku by to jen vysunulo klávesnici.
  if (mouse.matches) (pad?.display || sheet.querySelector('.body input:not([type=checkbox])') || sheet).focus();
}
function closeSheet() {
  const sheet = $('sheet');
  if (!sheet.open || sheet.classList.contains('closing')) return;
  sheet.classList.add('closing');
  closing = setTimeout(() => { sheet.close(); sheet.classList.remove('closing'); sheet.style.transform = ''; }, matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 220);
}
function dragToClose(handle, sheet) {
  let from = null;
  handle.addEventListener('pointerdown', (e) => { if (!e.target.closest('button') && !wide.matches) { from = e.clientY; handle.setPointerCapture(e.pointerId); sheet.classList.add('dragging'); } });
  handle.addEventListener('pointermove', (e) => { if (from !== null) sheet.style.transform = `translateY(${Math.max(0, e.clientY - from)}px)`; });
  const end = (e) => {
    if (from === null) return;
    sheet.classList.remove('dragging');
    if (e.type === 'pointerup' && e.clientY - from > 90) closeSheet(); else sheet.style.transform = '';
    from = null;
  };
  handle.addEventListener('pointerup', end);
  handle.addEventListener('pointercancel', end);
}
function swipe(el, run) {
  let start = null;
  el.addEventListener('touchstart', (e) => { start = e.touches.length === 1 ? [e.touches[0].clientX, e.touches[0].clientY] : null; }, { passive: true });
  el.addEventListener('touchend', (e) => {
    if (!start) return;
    const dx = e.changedTouches[0].clientX - start[0];
    const dy = e.changedTouches[0].clientY - start[1];
    if (Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(dy) * 1.8) run(dx < 0 ? 1 : -1);
    start = null;
  }, { passive: true });
}

function keypad(initial) {
  let value = initial.replace('.', ',');
  const display = h('output', { className: 'num', tabIndex: -1, 'aria-live': 'polite', 'aria-label': 'Částka' });
  const draw = () => {
    const [whole, part] = value.split(',');
    display.textContent = (whole ? Number(whole).toLocaleString('cs-CZ') : '0') + (part !== undefined ? `,${part}` : '');
    display.classList.toggle('zero', !value);
    display.classList.toggle('long', value.length > 7);
  };
  let untouched = !!initial;
  const press = (key, typed) => {
    // Na klávesnici první číslice předvyplněnou částku přepíše, jako když je označená.
    if (typed && untouched && key !== 'smaz') value = '';
    untouched = false;
    if (key === 'smaz') value = value.slice(0, -1);
    else if (key === ',') value = value.includes(',') ? value : `${value || '0'},`;
    else if (value.includes(',') ? value.split(',')[1].length < 2 : value.length < 8) value = value === '0' ? key : value + key;
    draw();
  };
  const keys = h('div', { className: 'keys' }, ['1', '2', '3', '4', '5', '6', '7', '8', '9', ',', '0', 'smaz'].map((k) =>
    h('button', { type: 'button', 'aria-label': k === 'smaz' ? 'Smazat číslici' : k === ',' ? 'Desetinná čárka' : null, onclick: () => press(k) }, k === 'smaz' ? icon('delete') : k)));
  draw();
  return { display, keys, press, value: () => value, set: (v) => { untouched = true; value = v.replace('.', ','); draw(); } };
}
const saveButton = (run) => h('button', { type: 'button', className: 'primary save', onclick: run }, 'Uložit', h('kbd', { 'aria-hidden': 'true' }, 'Enter'));
function categoryGrid(list, selected, onpick) {
  const grid = h('div', { className: 'grid', role: 'radiogroup', 'aria-label': 'Kategorie' }, list.map((c) => h('button', {
    type: 'button', role: 'radio', 'aria-checked': String(c.id === selected), onclick: (e) => {
      grid.querySelectorAll('[aria-checked]').forEach((b) => b.setAttribute('aria-checked', String(b === e.currentTarget)));
      onpick(c.id);
    } }, badge(c), h('span', {}, label(c)))));
  return grid;
}

// ---------- přidání a úprava ----------
function manualSheet(t) {
  let kind = t ? (byId[t.category].kind === 'income' ? 'income' : 'expense') : 'expense';
  let category = t?.category || state.settings.lastCategory || 'jidlo';
  let currency = t?.currency || 'CZK';
  if (byId[category].kind !== kind) category = kind === 'income' ? 'prijem' : 'jidlo';
  const pad = keypad(t ? String(Math.abs(t.amount) / 100) : '');
  const slot = h('div');
  const fill = () => slot.replaceChildren(categoryGrid(CATEGORIES.filter((c) => c.kind === kind && (c.id !== 'ostatni' || category === c.id)), category, (id) => (category = id)));
  fill();
  const kinds = h('div', { className: 'segmented' }, [['expense', 'Výdaj'], ['income', 'Příjem']].map(([id, text]) => h('button', { type: 'button', 'aria-pressed': String(kind === id), onclick: (e) => {
    kind = id;
    if (byId[category].kind !== kind) category = kind === 'income' ? 'prijem' : 'jidlo';
    kinds.querySelectorAll('button').forEach((b) => b.setAttribute('aria-pressed', String(b === e.currentTarget)));
    fill();
  } }, text)));
  const money3 = h('button', { type: 'button', className: 'currency', 'aria-label': 'Změnit měnu', onclick: () => { currency = { CZK: 'EUR', EUR: 'USD', USD: 'CZK' }[currency] || 'CZK'; money3.textContent = currency; if (mouse.matches) pad.display.focus(); } }, currency);
  const title = h('input', { id: 'title', maxLength: 80, placeholder: 'Poznámka', 'aria-label': 'Poznámka', autocomplete: 'off', enterKeyHint: 'done', value: t && t.title !== byId[t.category].name ? t.title : '', onkeydown: (e) => e.key === 'Enter' && !mouse.matches && title.blur() });
  const date = h('input', { id: 'date', type: 'date', 'aria-label': 'Datum', max: localToday(), value: t?.date || localToday() });
  const save = async () => {
    const value = parseAmount(pad.value());
    if (!value) { toast('Zadej částku.'); return; }
    if (!date.value) { toast('Vyber datum.'); return; }
    const tx = {
      id: t?.id || `r${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`, source: 'rucne', date: date.value, time: t?.time || new Date().toTimeString().slice(0, 8), note: '', hint: '',
      amount: (kind === 'income' ? 1 : -1) * Math.abs(value), currency, title: title.value.trim() || byId[category].name, category,
    };
    if (kind === 'expense') state.settings = { ...state.settings, lastCategory: category };
    if (!await persist([tx], true)) return;
    state.list = [...state.list.filter((x) => x.id !== tx.id), tx];
    closeSheet();
    toast(`Uloženo: ${money(Math.abs(tx.amount), currency, tx.amount % 100 !== 0)}`);
    go({ month: monthOf(tx.date) });
  };
  openSheet(t ? 'Upravit' : 'Nový pohyb', { done: save, doneText: 'Uložit', pad }, kinds, h('div', { className: 'amount' }, pad.display, money3), slot,
    h('div', { className: 'details' }, h('label', {}, icon('pencil'), title), h('label', {}, icon('calendar'), date)), pad.keys, saveButton(save),
    t && h('button', { className: 'plain bad', onclick: async () => {
      if (!state.demo) { try { writes++; await store.remove(t.id); cloud?.soon(); } catch { toast('Smazání se nepovedlo.'); return; } }
      state.list = state.list.filter((x) => x.id !== t.id);
      closeSheet();
      render();
    } }, 'Smazat pohyb'));
}

// Výběr kategorie pro výdaj nebo příchozí platbu. Vybraná je vždy jen jedna napříč skupinami.
function categoryChoice(incoming, selected, onpick, skip = '') {
  const groups = incoming ? [['Příjem', 'income'], ['Vratka výdaje', 'expense'], ['Nepočítat', 'transfer']] : [['Výdaj', 'expense'], ['Nepočítat', 'transfer']];
  const body = h('div', {});
  const grids = groups.map(([, kind]) => categoryGrid(CATEGORIES.filter((c) => c.kind === kind && c.id !== skip), selected, (id) => {
    grids.forEach((g, i) => byId[id].kind !== groups[i][1] && g.querySelectorAll('[aria-checked]').forEach((b) => b.setAttribute('aria-checked', 'false')));
    onpick(id);
  }));
  body.append(...groups.flatMap(([text], i) => [h('h3', {}, text), grids[i]]));
  return body;
}
const toggle = (title, detail, checked) => {
  const input = h('input', { type: 'checkbox', checked });
  return { input, el: h('label', { className: 'switch' }, h('span', {}, h('b', {}, title), detail && h('small', {}, detail)), input) };
};
// Zařadí pohyby a případně změní pravidla. Když se zápis nepovede, vrátí všechno zpátky.
async function assign(changes, rules = state.settings.rules) {
  const before = changes.map(([t]) => [t, t.category, t.check]);
  const old = state.settings;
  changes.forEach(([t, category]) => { t.category = category; t.check = false; });
  state.settings = { ...old, rules };
  if (await persist(changes.map(([t]) => t), true)) return true;
  before.forEach(([t, category, check]) => { t.category = category; t.check = check; });
  state.settings = old;
  return false;
}
const ruled = (key, rules) => state.list.filter((t) => t.source !== 'rucne' && findRule(t, rules) === key);

const detailHead = (t) => h('div', { className: 'detail' }, badge(byId[t.category] || byId.ostatni, 'big'), h('strong', { className: 'num' }, amountOf(t)), h('b', {}, t.title),
  h('small', {}, [asDate(t.date).toLocaleDateString('cs-CZ', { day: 'numeric', month: 'long', year: 'numeric' }), ACCOUNTS[t.source].name].join(' · ')), t.note && h('small', {}, t.note));
function detailForm(t) {
  const key = ruleKey(t);
  const rules = { ...state.settings.rules };
  const ask = rules[findRule(t, rules)] === ASK;
  const same = key ? ruled(key, { ...rules, [key]: t.category }).filter((x) => x !== t) : [];
  let category = t.category;
  const always = toggle('Pamatovat si pro tenhle obchod', ask ? 'Teď se aplikace ptá pokaždé' : same.length ? `Změní i ${plural(same.length, 'další pohyb', 'další pohyby', 'dalších pohybů')}` : 'Použije se při dalším importu', !ask);
  const save = async () => {
    const learn = key && always.input.checked;
    const changed = learn ? [t, ...same] : [t];
    if (!await assign(changed.map((x) => [x, category]), learn ? { ...rules, [key]: category } : undefined)) return false;
    toast(changed.length > 1 ? `Zařazeno: ${plural(changed.length, 'pohyb', 'pohyby', 'pohybů')}` : 'Uloženo');
    return true;
  };
  return { save, dirty: () => category !== t.category, nodes: [detailHead(t), ...(key ? [always.el] : []), categoryChoice(t.amount > 0, category, (id) => (category = id))] };
}
function editSheet(t) {
  if (t.source === 'rucne') return manualSheet(t);
  const form = detailForm(t);
  openSheet('Detail pohybu', { done: async () => { if (await form.save()) { closeSheet(); render(); } } }, ...form.nodes);
}

// ---------- ke kontrole ----------
const shops = (n) => plural(n, 'obchod', 'obchody', 'obchodů');
const asks = (n) => `${n === 1 ? 'Čeká' : n < 5 ? 'Čekají' : 'Čeká'} ${plural(n, 'položka', 'položky', 'položek')}`;
function checkNote() {
  const n = checkGroups(state.list, state.settings.rules).length;
  return n > 0 && h('button', { className: 'promo card check', onclick: openCheck }, badge({ icon: 'list-checks', color: 'var(--accent-fill)' }),
    h('span', { className: 'what wrap' }, h('b', {}, 'Ke kontrole'), h('small', {}, asks(n))), icon('chevron-right'));
}
const back = (view, text) => h('button', { className: 'back link', onclick: () => go({ view }) }, icon('chevron-left'), text);
function totalOf(list) {
  const sums = {};
  list.forEach((t) => (sums[t.currency] = (sums[t.currency] || 0) + t.amount));
  return Object.entries(sums).map(([c, v]) => money(v, c)).join(' + ');
}
async function confirmGroups(groups) {
  const rules = { ...state.settings.rules };
  const changes = new Map();
  for (const g of groups) {
    g.list.forEach((t) => changes.set(t, g.category));
    if (!g.key || (g.ask && !g.learn)) continue;
    rules[g.key] = g.askAlways ? ASK : g.category;
  }
  // Nové pravidlo platí i pro ostatní čekající pohyby, na které sedí.
  applyRules(state.list, rules).forEach((t, i) => { if (t !== state.list[i] && !changes.has(state.list[i])) changes.set(state.list[i], t.category); });
  if (!await assign([...changes], rules)) return false;
  const left = checkGroups(state.list, rules).length;
  toast(left ? `Zařazeno. ${asks(left)}` : 'Hotovo, všechno je zařazené');
  render();
  return true;
}
// V telefonu samostatná obrazovka, ve velkém okně panel nad Přehledem.
const openCheck = () => (wide.matches ? checkSheet() : go({ view: 'kontrola' }));
function checkList(after) {
  const groups = checkGroups(state.list, state.settings.rules);
  const known = groups.filter((g) => g.category);
  const confirm = async (list) => { if (await confirmGroups(list)) after?.(); };
  const line = (g) => {
    const c = byId[g.category];
    const title = g.list[0].title;
    return h('div', { className: 'row static' },
      h('button', { className: 'pick', onclick: () => groupSheet(g, after) }, badge(c || byId.ostatni),
        h('span', { className: 'what' }, h('b', {}, title), h('small', {}, c ? `${label(c)}?` : 'Vyber kategorii'),
          h('small', { className: 'num' }, [g.list.length > 1 ? plural(g.list.length, 'platba', 'platby', 'plateb') : asDate(g.list[0].date).toLocaleDateString('cs-CZ', { day: 'numeric', month: 'numeric' }), totalOf(g.list)].join(' · ')))),
      c ? h('button', { className: 'round yes', 'aria-label': `Potvrdit ${title}: ${c.name}`, title: 'Potvrdit', onclick: () => confirm([g]) }, icon('check'))
        : h('button', { className: 'round', 'aria-label': `Vybrat kategorii pro ${title}`, onclick: () => groupSheet(g, after) }, icon('chevron-right')));
  };
  return [groups.length ? h('p', { className: 'subtitle' }, 'Potvrzený obchod si aplikace zapamatuje a příště ho zařadí sama.')
    : h('div', { className: 'nothing' }, icon('check'), h('b', {}, 'Všechno je zařazené'), h('span', {}, 'Po dalším importu se tu objeví jen nové obchody.')),
  groups.length > known.length && card('Nepoznané', null, groups.filter((g) => !g.category).map(line)),
  known.length > 0 && card('Navržené', null, known.map(line)),
  known.length > 1 && h('button', { className: 'primary', onclick: () => confirm(known) }, `Potvrdit všechny navržené (${known.length})`)].filter(Boolean);
}
const checking = () => [h('main', {}, ...[demoBar(), back('prehled', 'Přehled'), h('h1', { className: 'title' }, 'Ke kontrole'), ...checkList()].filter(Boolean))];
function checkSheet() {
  const at = $('sheet').open ? checkSheet.at : 0;
  const box = h('div', { className: 'checklist' }, ...checkList(checkSheet));
  openSheet('Ke kontrole', { cancel: 'Zavřít' }, box);
  const body = box.parentElement;
  body.scrollTop = at;
  body.addEventListener('scroll', () => (checkSheet.at = body.scrollTop), { passive: true });
}
checkSheet.at = 0;
function groupSheet(g, after) {
  let category = g.category;
  const always = g.key && toggle('Pokaždé se zeptat', 'Pro obchody, kde kupuješ různé věci', g.ask);
  const save = async () => {
    if (!category) { toast('Vyber kategorii.'); return; }
    const ask = !!always && always.input.checked;
    if (await confirmGroups([{ ...g, category, askAlways: ask, learn: g.ask && !ask }])) (after || closeSheet)();
  };
  const shown = g.list.slice(0, 4);
  openSheet('Zařadit obchod', { done: save, back: after, cancel: after ? 'Zpět' : 'Zrušit' }, h('div', { className: 'detail' }, h('b', {}, g.list[0].title), h('strong', { className: 'num' }, totalOf(g.list)),
    shown.map((t) => h('small', {}, [asDate(t.date).toLocaleDateString('cs-CZ', { day: 'numeric', month: 'numeric', year: 'numeric' }), amountOf(t), t.note].filter(Boolean).join(' · '))),
    g.list.length > shown.length && h('small', {}, `a ${plural(g.list.length - shown.length, 'další', 'další', 'dalších')}`)),
  always && always.el, categoryChoice(g.list[0].amount > 0, category, (id) => (category = id), 'ostatni'));
}

// ---------- naučené obchody ----------
const rulesOf = () => Object.entries(state.settings.rules || {}).filter(([, v]) => v === ASK || byId[v]);
function ruleName(key) {
  const name = key.slice(key.indexOf(':') + 1);
  return ruled(key, state.settings.rules)[0]?.title || capital(name);
}
function merchants() {
  const list = rulesOf().map(([key, value]) => ({ key, value, name: ruleName(key) })).sort((a, b) => a.name.localeCompare(b.name, 'cs'));
  return [h('main', {}, demoBar(), back('vice', 'Více'), h('h1', { className: 'title' }, 'Naučené obchody'),
    list.length ? h('div', { className: 'card pairs' }, list.map((r) => h('button', { className: 'row', onclick: () => ruleSheet(r) }, badge(byId[r.value] || { icon: 'circle-question-mark', color: '#7c8290' }),
      h('span', { className: 'what' }, h('b', {}, r.name), h('small', {}, `${r.value === ASK ? 'Pokaždé se zeptat' : byId[r.value].name}${r.key.startsWith('in:') ? ' · příchozí' : ''}`)), icon('chevron-right'))))
      : h('div', { className: 'nothing' }, icon('store'), h('b', {}, 'Zatím nic'), h('span', {}, 'Obchody přibudou, jakmile potvrdíš jejich kategorii.')))];
}
function ruleSheet({ key, value, name }) {
  let category = value === ASK ? null : value;
  const mine = ruled(key, state.settings.rules);
  const ask = toggle('Pokaždé se zeptat', 'Pro obchody, kde kupuješ různé věci', value === ASK);
  const past = mine.length > 0 && toggle('Změnit i dosavadní pohyby', plural(mine.length, 'pohyb', 'pohyby', 'pohybů'), false);
  const save = async () => {
    if (!ask.input.checked && !category) { toast('Vyber kategorii.'); return; }
    const move = past && past.input.checked && category ? mine.map((t) => [t, category]) : [];
    if (!await assign(move, { ...state.settings.rules, [key]: ask.input.checked ? ASK : category })) return;
    closeSheet();
    render();
  };
  openSheet(name, { done: save }, h('div', { className: 'stackof' }, ask.el, past && past.el), categoryChoice(key.startsWith('in:'), category, (id) => { category = id; ask.input.checked = false; }, 'ostatni'),
    h('button', { className: 'plain bad', onclick: async () => {
      const { [key]: gone, ...rules } = state.settings.rules;
      if (!await assign([], rules)) return;
      closeSheet();
      toast('Zapomenuto. Dosavadní pohyby zůstaly beze změny.');
      render();
    } }, 'Zapomenout obchod'));
}

// ---------- měsíční shrnutí ----------
function reportCard(today) {
  if (state.month >= monthOf(today)) return null;
  const r = monthReport(state.list, state.month, state.convert);
  if (!r) return null;
  const line = (c, title, text, filter) => h('button', { className: 'row', onclick: () => openMovements(filter) }, badge(c), h('span', { className: 'what wrap' }, h('b', {}, title), text && h('small', {}, text)), icon('chevron-right'));
  const name = capital(monthName(state.month, false));
  const near = Math.abs(r.diff) < r.usual * 0.05;
  const head = !r.compared ? `${name}: ${money(r.spent)}` : near ? `${name}: ${money(r.spent)}, zhruba jako obvykle` : `${name}: ${money(r.spent)}, o ${money(Math.abs(r.diff))} ${r.diff > 0 ? 'víc' : 'míň'} než obvykle`;
  const note = r.missing.length ? `Srovnání chybí, protože tu není celý výpis: ${r.missing.map((id) => ACCOUNTS[id].name).join(', ')}.` : !r.compared ? 'Srovnání se ukáže, až tu budou aspoň tři předchozí celé měsíce.' : '';
  return card('Shrnutí měsíce', null, h('p', { className: 'sumup' }, h('b', {}, head), note && h('small', {}, note)),
    r.changes.map((c) => line(byId[c.id], `${label(byId[c.id])} ${money(c.now)}${c.usual > 0 ? `, o ${money(Math.abs(c.diff))} ${c.diff > 0 ? 'víc' : 'míň'}` : ''}`, reasonText(c), { category: c.id })),
    !r.compared && r.biggest.map((t) => line(byId[t.category], `${t.title} ${money(t.czk)}`, `${label(byId[t.category])}, mezi největšími výdaji`, { category: t.category })),
    r.unsorted > 0 && line(byId.ostatni, `Nezařazeno ${money(r.unsorted)}`, 'Po zařazení se shrnutí přepočítá.', { category: 'ostatni' }));
}
function reasonText({ usual, reason: r }) {
  const start = usual > 0 ? '' : 'Ve většině měsíců tu nic není. ';
  const times = (n) => (n ? `${n}×` : 'ani jednou');
  return start + {
    single: () => `Hlavně jedna platba, ${r.name} za ${money(r.amount)}.`,
    new: () => `Nový obchod ${r.name}, ${r.count}× celkem za ${money(r.amount)}.`,
    visits: () => `${r.name} ${times(r.count)}, obvykle ${times(r.usualCount)}.`,
    price: () => `${r.name}: průměrně ${money(r.average)} za platbu, obvykle ${money(r.usualAverage)}.`,
    amount: () => `Nejvíc ${r.amount > 0 ? 'přibylo' : 'ubylo'} u ${r.name}: ${money(Math.abs(r.amount))}.`,
  }[r.type]();
}

// ---------- import, záloha ----------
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
      fresh.forEach((t) => { t.category = categorize(t, state.settings.rules, state.settings.ownName); t.check = needsCheck(t, state.settings.rules, state.settings.ownName); known.set(t.id, t); added.push(t); });
      const transfers = fresh.filter((t) => byId[t.category].kind === 'transfer').length;
      const detail = [
        s.transactions.length - fresh.length && `${s.transactions.length - fresh.length} už tu bylo`,
        transfers && `${plural(transfers, 'převod nebo výběr', 'převody nebo výběry', 'převodů nebo výběrů')} mimo útratu`,
        s.unfinished && `${s.unfinished} nedokončených vynecháno`,
        s.unreadable && `${plural(s.unreadable, 'řádek', 'řádky', 'řádků')} nešlo přečíst`].filter(Boolean).join(' · ');
      report.push(h('div', { className: 'row static result' }, badge(ACCOUNTS[s.source]), h('span', { className: 'what wrap' }, h('b', {}, `${ACCOUNTS[s.source].name}: ${plural(fresh.length, 'nový pohyb', 'nové pohyby', 'nových pohybů')}`), detail && h('small', {}, detail))));
    } catch (e) {
      console.error(e);
      report.push(h('div', { className: 'row static result' }, badge({ icon: 'x', color: 'var(--bad)' }), h('span', { className: 'what wrap' }, h('b', {}, file.name), h('small', {}, e.message || 'Soubor nejde přečíst.'),
        e.columns?.length > 0 && h('small', { className: 'copy' }, `Sloupce: ${e.columns.join(', ')}`))));
    }
  }
  if (added.length) {
    const before = state.settings;
    state.settings = { ...before, lastImport: Date.now() };
    if (!await persist(added, true, true)) { state.settings = before; return; }
    const have = new Set(state.list.map((t) => t.id)); // mezitím mohla doběhnout synchronizace
    state.list = [...state.list, ...added.filter((t) => !have.has(t.id))];
    navigator.storage?.persist?.();
    go({ view: 'prehled', month: monthOf(added.reduce((m, t) => (t.date > m ? t.date : m), '')) });
  }
  const waits = checkGroups(state.list, state.settings.rules).length;
  openSheet(added.length ? 'Import hotový' : 'Nic nového', { cancel: 'Zavřít' }, h('div', { className: 'card inner' }, report),
    waits > 0 && h('button', { className: 'primary', onclick: () => { closeSheet(); openCheck(); } }, `Zkontrolovat zařazení (${waits})`),
    added.length > 0 && h('button', { className: waits ? 'plain' : 'primary', onclick: () => { closeSheet(); backup(); } }, 'Uložit zálohu'));
}
const needsBackup = () => !state.demo && state.list.length > 0 && (state.settings.lastImport || 0) > (state.settings.lastBackup || 0);
async function backup() {
  if (state.demo) { toast('Ukázku není potřeba zálohovat.'); return; }
  const { lastBackup, ...settings } = state.settings;
  const file = new File([JSON.stringify({ app: 'vydaje', version: 1, transactions: state.list, settings })], `vydaje-zaloha-${localToday()}.json`, { type: 'application/json' });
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
  await saveSettings({ lastBackup: Date.now() });
  toast('Záloha předána k uložení');
  render();
}
const restore = () => picker('.json,application/json', false, async ([file]) => {
  let data;
  try {
    data = JSON.parse(await file.text());
    const ok = (t) => t && typeof t.id === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(t.date) && typeof t.time === 'string' && Number.isInteger(t.amount) && typeof t.title === 'string' && /^[A-Z]{3}$/.test(t.currency) && byId[t.category] && ACCOUNTS[t.source];
    if (data.app !== 'vydaje' || !Array.isArray(data.transactions) || !data.transactions.every(ok)) throw new Error('tvar');
  } catch { toast('Tohle není záloha z téhle aplikace.'); return; }
  confirmSheet('Obnovit zálohu?', `V záloze je ${plural(data.transactions.length, 'pohyb', 'pohyby', 'pohybů')}. Nahradí všechno, co je teď v aplikaci (${plural(state.list.length, 'pohyb', 'pohyby', 'pohybů')})${cloud?.on() ? ', a to na všech připojených zařízeních' : ''}.`, 'Obnovit', async () => {
    const settings = { ...data.settings, lastBackup: Date.now() };
    await replace(data.transactions, settings, cloud?.on());
  });
});
async function replace(transactions, settings, everywhere) {
  writes++;
  await store.replaceAll(transactions, settings, everywhere);
  Object.assign(state, loaded(transactions, settings));
  cloud?.soon();
}
function confirmSheet(title, text, action, run, ...extra) {
  openSheet(title, {}, h('p', { className: 'question' }, text), h('button', { className: 'primary danger', onclick: async () => {
    try { await run(); toast('Hotovo'); } catch (e) { console.error(e); toast('Nepovedlo se to, data zůstala beze změny.'); }
    closeSheet();
    render();
  } }, action), ...extra);
}
function wipeSheet() {
  const everywhere = cloud?.on();
  confirmSheet('Smazat všechna data?', `Pohyby, rozpočty i naučené kategorie zmizí${everywhere ? ' ze všech připojených zařízení' : ' z tohohle zařízení'}. Vrátíš je jen ze zálohy.`, everywhere ? 'Smazat všude' : 'Smazat všechno', () => replace([], {}, everywhere),
    everywhere && h('button', { className: 'plain bad', onclick: async () => {
      try { await cloud.disconnect(); await replace([], {}, false); toast('Smazáno v tomhle zařízení'); } catch (e) { console.error(e); toast('Smazání se nepovedlo.'); }
      closeSheet();
      render();
    } }, 'Smazat jen tady a odpojit'));
}

// ---------- více ----------
function more() {
  const last = Object.keys(state.rates).sort().at(-1);
  const item = (look, name, detail, onclick, cls = '') => h('button', { className: `row ${cls}`, onclick }, badge(look), h('span', { className: 'what wrap' }, h('b', {}, name), detail && h('small', {}, detail)), icon('chevron-right'));
  const grey = '#6b7280';
  const head = [demoBar(), h('h1', { className: 'title' }, 'Více')];
  const files = card('Výpisy', null,
    item({ icon: 'upload', color: '#0f8f63' }, 'Nahrát výpisy', wide.matches && mouse.matches ? 'Revolut (Excel) nebo spořitelna (CSV). Můžeš je i přetáhnout do okna.' : 'Revolut (Excel) nebo spořitelna (CSV), i víc najednou', pickFiles),
    item({ icon: 'circle-question-mark', color: '#2b78e4' }, 'Kde výpis najdu', '', helpSheet));
  const sync = cloud && card('Synchronizace', null, item({ icon: 'cloud', color: '#3b5bdb' }, ...cloud.row(), openSync));
  const data = [card('Data v zařízení', null,
    item({ icon: 'download', color: '#7a56e0' }, 'Uložit zálohu', state.settings.lastBackup ? `Naposledy ${new Date(state.settings.lastBackup).toLocaleDateString('cs-CZ')}` : 'Zatím žádná záloha', backup),
    item({ icon: 'repeat', color: '#0f93a6' }, 'Obnovit ze zálohy', '', () => (state.demo ? toast('Nejdřív ukonči ukázku.') : restore())),
    !state.demo && state.list.length > 0 && item({ icon: 'trash-2', color: '#d03840' }, 'Smazat všechna data', '', wipeSheet)),
  h('p', { className: 'foot' }, cloud?.on() ? 'I se synchronizací si občas ulož zálohu. Pomůže, když přijdeš o šifrovací klíč.' : 'Smazáním ikony z plochy smažeš i data. Předtím si vždy ulož zálohu.')];
  const settings = [card('Nastavení', null,
    item({ icon: 'store', color: '#0f8f63' }, 'Naučené obchody', rulesOf().length ? shops(rulesOf().length) : 'Zatím žádné', () => go({ view: 'obchody' })),
    item({ icon: 'user', color: grey }, 'Moje jméno', state.settings.ownName || 'Pozná převody mezi tvými účty', nameSheet),
    item({ icon: 'play', color: '#c07d00' }, state.demo ? 'Ukončit ukázku' : 'Prohlédnout ukázku', '', state.demo ? endDemo : startDemo)),
  h('p', { className: 'foot' }, state.demo ? 'Ukázka počítá s vymyšlenými kurzy.' : last ? `Kurzy ČNB z ${asDate(last).toLocaleDateString('cs-CZ')}` : 'Kurzy ČNB se zatím nenačetly.')];
  if (wide.matches) return [h('main', { className: 'wide' }, ...head, columns([files, ...settings], [sync, ...data]))];
  return [h('main', {}, ...[...head, files, sync, ...data, ...settings].filter(Boolean))];
}
const openSync = () => (state.demo ? toast('Nejdřív ukonči ukázku.') : cloud.open());
const helpSheet = () => openSheet('Kde výpis najdu', { cancel: 'Zavřít' },
  h('div', { className: 'help' }, h('h3', {}, 'Revolut'), h('ol', {}, ['Otevři Účty a vyber měnu.', 'Klepni na Více a pak Výpis.', 'Zvol období a formát Excel.', 'Ulož soubor a zopakuj pro další měny.'].map((x) => h('li', {}, x))),
    h('h3', {}, 'Česká spořitelna'), h('ol', {}, ['Přihlas se do George na webu.', 'Otevři historii účtu.', 'Exportuj seznam transakcí do CSV.'].map((x) => h('li', {}, x)))),
  h('button', { className: 'primary', onclick: () => { closeSheet(); pickFiles(); } }, 'Vybrat soubory'));
function nameSheet() {
  const input = h('input', { id: 'own', autocomplete: 'name', placeholder: 'Jméno a příjmení', 'aria-label': 'Jméno a příjmení', value: state.settings.ownName || '' });
  openSheet('Moje jméno', { done: async () => {
    const ownName = input.value.trim();
    const changed = state.demo ? [] : state.list.filter((t) => ['ostatni', 'prijem'].includes(t.category) && categorize(t, state.settings.rules, ownName) === 'prevod');
    const before = changed.map((t) => t.category);
    const checks = changed.map((t) => t.check);
    changed.forEach((t) => { t.category = 'prevod'; t.check = false; });
    const old = state.settings;
    state.settings = { ...old, ownName };
    if (!await persist(changed, true)) { state.settings = old; changed.forEach((t, i) => { t.category = before[i]; t.check = checks[i]; }); return; }
    closeSheet();
    if (changed.length) toast(`Označeno jako převod: ${changed.length}`);
    render();
  } }, h('div', { className: 'details' }, h('label', {}, icon('user'), input)), h('p', { className: 'foot' }, 'Platby na tohle jméno se berou jako převod mezi vlastními účty, ne jako útrata.'));
}

// ---------- ukázka ----------
let real;
function startDemo() {
  real = { list: state.list, settings: state.settings, convert: state.convert };
  Object.assign(state, { demo: true, list: demoTransactions(localToday()), settings: { budgets: DEMO_BUDGETS, rules: DEMO_RULES }, convert: makeConverter(DEMO_RATES), scroll: {} });
  go({ view: 'prehled', month: monthOf(localToday()), category: '', account: '', query: '' });
}
function endDemo() {
  Object.assign(state, real, { demo: false, scroll: {} });
  go({ view: 'prehled', month: monthOf(localToday()), category: '', account: '', query: '' });
  cloud?.soon();
}

// ---------- synchronizace ----------
const cloud = FIREBASE.projectId ? makeSyncUi({
  sync: makeSync(FIREBASE, store), store, h, icon, openSheet, closeSheet, confirmSheet, toast, plural,
  paused: () => state.demo, refresh, redraw: () => { if (['vice', 'prehled'].includes(state.view)) render(); else drawSync(); },
}) : null;
// Načte do paměti, co přinesla synchronizace. Počká, až člověk dopíše nebo zavře panel.
let refreshing;
async function refresh() {
  clearTimeout(refreshing);
  const busy = () => $('sheet').open || document.activeElement?.id === 'search' || panel.dirty();
  if (busy()) { refreshing = setTimeout(refresh, 700); return; }
  const before = writes;
  const { transactions, settings } = await store.loadAll();
  if (before !== writes || busy()) { refreshing = setTimeout(refresh, 300); return; }
  if (state.demo) Object.assign(real, loaded(transactions, settings));
  else { Object.assign(state, loaded(transactions, settings)); render(); }
}

// ---------- vykreslení ----------
const VIEWS = { prehled: [overview, 'Přehled', 'chart-pie'], pohyby: [movements, 'Pohyby', 'list'], rozpocty: [budgets, 'Rozpočty', 'target'], vice: [more, 'Více', 'ellipsis'] };
// Podstránky nejsou v liště, zvýrazní se sekce, ze které se otevírají.
const SUBVIEWS = { kontrola: [checking, 'prehled'], obchody: [merchants, 'vice'] };
function go(change, direction = '') {
  panel.leave();
  const moved = change.view && change.view !== state.view;
  if (moved) state.scroll[state.view] = scrollY;
  const update = () => {
    Object.assign(state, change);
    render();
    if (moved) scrollTo(0, state.scroll[state.view] || 0);
  };
  if ((moved || direction) && document.startViewTransition && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
    document.documentElement.dataset.move = direction || 'fade';
    document.startViewTransition(update);
  } else update();
}
function render() {
  $('app').replaceChildren(...(VIEWS[state.view] || SUBVIEWS[state.view])[0]().filter(Boolean));
  $('nav').replaceChildren(...Object.entries(VIEWS).map(([id, [, text, name]]) => h('button', { 'aria-current': (SUBVIEWS[state.view]?.[1] || state.view) === id ? 'page' : null, onclick: () => (state.view === id ? scrollTo({ top: 0, behavior: 'smooth' }) : go({ view: id })) }, icon(name), h('span', {}, text))));
  drawSync();
}
function drawSync() {
  if (cloud) $('sync').replaceChildren(icon('cloud'), h('span', {}, ...cloud.row().map((text, i) => h(i ? 'small' : 'b', {}, text))));
}

async function start() {
  $('add').append(icon('plus'), h('span', {}, 'Přidat pohyb'), h('kbd', { 'aria-hidden': 'true' }, 'N'));
  $('sync').hidden = !cloud;
  $('sync').addEventListener('click', openSync);
  $('add').addEventListener('click', () => manualSheet());
  try {
    const { transactions, settings } = await store.loadAll();
    Object.assign(state, loaded(transactions, settings));
  } catch (e) {
    console.error(e);
    $('app').replaceChildren(h('main', {}, h('h1', { className: 'title' }, 'Data se nepodařilo otevřít'), h('p', {}, 'Zavři všechna okna s aplikací a otevři ji znovu. V anonymním okně fungovat nemusí.')));
    return;
  }
  render();
  cloud?.start();
  try {
    const response = await fetch('data/rates.json');
    if (response.ok) state.rates = await response.json();
  } catch (e) { console.warn('Kurzy nejsou dostupné', e); }
  const convert = makeConverter(state.rates);
  if (state.demo) real.convert = convert; else state.convert = convert;
  render();
}
// Tah z políčka ven taky končí kliknutím na pozadí, proto rozhoduje i začátek.
let pressed;
$('sheet').addEventListener('pointerdown', (e) => (pressed = e.target));
$('sheet').addEventListener('click', (e) => { if (e.target === $('sheet') && pressed === $('sheet')) closeSheet(); });
$('sheet').addEventListener('cancel', (e) => { e.preventDefault(); active.back(); });
[wide, aside].forEach((query) => query.addEventListener('change', () => { panel.leave(); render(); }));

// ---------- klávesnice a přetažení souboru ----------
// Česká klávesnice má na horní řadě písmena s háčky, číslici proto poznáme podle klávesy.
const digit = (e) => (/^\d$/.test(e.key) ? e.key : !e.shiftKey && /^Digit\d$/.test(e.code) ? e.code[5] : [',', '.'].includes(e.key) ? ',' : e.key === 'Backspace' ? 'smaz' : '');
document.addEventListener('keydown', (e) => {
  if (e.metaKey || e.ctrlKey || e.altKey || e.defaultPrevented || e.isComposing) return;
  const at = document.activeElement;
  const typing = at.matches('input:not([type=checkbox]), textarea, select');
  // Enter na vybrané volbě znamená hotovo, na ostatních tlačítkách zůstává stisknutím.
  const free = !at.matches('button, input[type=checkbox]') || at.matches('[aria-checked=true], [aria-pressed=true]');
  const sheet = $('sheet');
  if (sheet.open) {
    if (sheet.classList.contains('closing')) return;
    const key = !typing && active.pad && digit(e);
    if (key) { e.preventDefault(); active.pad.press(key, true); active.pad.display.focus(); }
    else if (e.key === 'Enter' && !e.repeat && active.done && (typing ? mouse.matches : free)) { e.preventDefault(); active.done(); }
    return;
  }
  if (typing) return;
  const key = e.key.toLowerCase();
  if (key === 'n' && !e.repeat) { e.preventDefault(); manualSheet(); return; }
  if (key === '/') {
    e.preventDefault();
    if (state.view !== 'pohyby') openMovements({});
    requestAnimationFrame(() => setTimeout(() => $('search')?.focus(), 60));
    return;
  }
  if ((key === 'arrowleft' || key === 'arrowright') && (state.view === 'prehled' || (state.view === 'pohyby' && !state.allMonths)) && state.list.length) { e.preventDefault(); moveMonth(key === 'arrowleft' ? -1 : 1); return; }
  if (state.view !== 'pohyby' || !panel.el?.isConnected) return;
  if (key === 'arrowup' || key === 'arrowdown') {
    e.preventDefault();
    const rows = [...$('results').querySelectorAll('.row')];
    const next = rows[rows.findIndex((x) => x.dataset.id === state.picked) + (key === 'arrowup' ? -1 : 1)];
    if (!next) return;
    next.focus({ preventScroll: true });
    next.scrollIntoView({ block: 'nearest' });
    pickRow(state.list.find((t) => t.id === next.dataset.id));
  } else if (key === 'enter' && panel.dirty() && (free || at.matches('.row'))) { e.preventDefault(); panel.save(); }
});
let over = 0;
const hasFiles = (e) => [...(e.dataTransfer?.types || [])].includes('Files');
const dropping = (on) => { if (!on) over = 0; $('drop').hidden = !on || $('sheet').open; };
document.addEventListener('dragenter', (e) => { if (hasFiles(e)) { e.preventDefault(); over++; dropping(true); } });
document.addEventListener('dragleave', (e) => { if (hasFiles(e) && --over <= 0) dropping(false); });
document.addEventListener('dragover', (e) => { if (hasFiles(e)) e.preventDefault(); });
document.addEventListener('drop', (e) => {
  if (!hasFiles(e)) return;
  e.preventDefault(); // jinak by prohlížeč soubor otevřel místo aplikace
  dropping(false);
  const files = [...e.dataTransfer.files];
  if ($('sheet').open || !files.length) return;
  if (state.demo) toast('Nejdřív ukonči ukázku.'); else importFiles(files);
});
document.addEventListener('touchstart', () => {}, { passive: true }); // iOS bez toho nepoužije :active
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch((e) => console.warn(e));
start();
