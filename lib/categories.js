import { fold } from './statement.js';

// kind: expense = útrata, income = příjem, transfer = do přehledu se nepočítá
export const CATEGORIES = [
  { id: 'jidlo', name: 'Potraviny', kind: 'expense', icon: 'shopping-basket', color: '#2a9d4a' },
  { id: 'drogerie', name: 'Drogerie', kind: 'expense', icon: 'spray-can', color: '#6b8500' },
  { id: 'restaurace', name: 'Restaurace a kavárny', short: 'Restaurace', kind: 'expense', icon: 'utensils', color: '#e8641b' },
  { id: 'doprava', name: 'Doprava', kind: 'expense', icon: 'car', color: '#2b78e4' },
  { id: 'bydleni', name: 'Bydlení a energie', short: 'Bydlení', kind: 'expense', icon: 'house', color: '#7a56e0' },
  { id: 'nakupy', name: 'Nákupy', kind: 'expense', icon: 'shopping-bag', color: '#dc3f80' },
  { id: 'predplatne', name: 'Předplatné a telefon', short: 'Předplatné', kind: 'expense', icon: 'repeat', color: '#0f93a6' },
  { id: 'zdravi', name: 'Zdraví a sport', short: 'Zdraví', kind: 'expense', icon: 'heart-pulse', color: '#dd3f45' },
  { id: 'zabava', name: 'Zábava', kind: 'expense', icon: 'clapperboard', color: '#b23bc4' },
  { id: 'cestovani', name: 'Cestování', kind: 'expense', icon: 'plane', color: '#c07d00' },
  { id: 'poplatky', name: 'Poplatky', kind: 'expense', icon: 'percent', color: '#7d6a58' },
  { id: 'ostatni', name: 'Nezařazené', short: 'Jiné', kind: 'expense', icon: 'circle-question-mark', color: '#7c8290' },
  { id: 'mzda', name: 'Mzda', kind: 'income', icon: 'briefcase', color: '#12875a' },
  { id: 'prijem', name: 'Jiný příjem', short: 'Příjem', kind: 'income', icon: 'coins', color: '#2c8f75' },
  { id: 'prevod', name: 'Převod mezi účty', short: 'Převod', kind: 'transfer', icon: 'arrow-left-right', color: '#6b7280' },
  { id: 'hotovost', name: 'Výběr hotovosti', short: 'Výběr', kind: 'transfer', icon: 'banknote', color: '#6b7280' },
];

export const byId = Object.fromEntries(CATEGORIES.map((c) => [c.id, c]));

const WORDS = {
  jidlo: 'albert,lidl,kaufland,tesco,billa,penny,globus,rohlik,kosik,makro,potraviny,pekarna,reznictvi,zabka,spar,aldi,carrefour',
  drogerie: 'dm,dm drogerie,dm-drogerie,rossmann,teta drogerie,drogerie',
  restaurace: 'restaurace,restaurant,bistro,kavarna,cafe,coffee,starbucks,costa,mcdonald,kfc,burger,pizza,sushi,wolt,foodora,bolt food,uber eats,pivovar,hospoda,bageterie,pub',
  doprava: 'dpp,pid,litacka,dopravni podnik,ceske drahy,regiojet,leo express,flixbus,bolt,uber,liftago,taxi,shell,omv,mol,orlen,benzina,eni,parking,parkovani,nextbike,lime',
  bydleni: 'najem,najemne,cez,pre,innogy,e.on,prazska plynarenska,vodovody,ikea,hornbach,obi,bauhaus,svj',
  nakupy: 'alza,amazon,amzn,mall.cz,datart,czc,zalando,h&m,zara,decathlon,aliexpress,ebay,notino,about you,sportisimo,temu,allegro,apple store',
  predplatne: 'spotify,netflix,youtube,hbo,disney,apple.com,icloud,google one,google,openai,anthropic,claude,chatgpt,github,notion,adobe,microsoft,o2,t-mobile,vodafone,patreon,audible',
  zdravi: 'lekarna,dr.max,dr. max,benu,pilulka,fitness,gym,form factory,john reed,multisport,poliklinika,zubni,nemocnice,gymbeam,aktin,myprotein',
  zabava: 'cinema,kino,cinestar,steam,playstation,nintendo,xbox,goout,ticketmaster,ticketportal,divadlo,luxor,knihy',
  cestovani: 'booking,airbnb,ryanair,wizz,smartwings,lufthansa,easyjet,kiwi.com,hotel,hostel,letiste,airport,expedia',
};

const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const RULES = Object.entries(WORDS)
  .flatMap(([category, words]) => words.split(',').map((word) => ({ category, word })))
  // Delší shoda má přednost: „bolt food“ před „bolt“.
  .sort((a, b) => b.word.length - a.word.length)
  .map(({ category, word }) => ({ category, word, pattern: new RegExp(`(^|[^a-z0-9])${escapeRegex(word)}($|[^a-z0-9])`) }));

// Slova, která říkají jen druh podniku. Oprava jednoho hotelu nesmí platit pro všechny.
const GENERIC = new Set(('potraviny,pekarna,reznictvi,drogerie,restaurace,restaurant,bistro,kavarna,cafe,coffee,burger,pizza,sushi,pivovar,hospoda,bageterie,pub,' +
  'dopravni podnik,taxi,parking,parkovani,najem,najemne,vodovody,svj,lekarna,fitness,gym,poliklinika,zubni,nemocnice,cinema,kino,divadlo,knihy,hotel,hostel,letiste,airport').split(','));
const ALIAS = { 'dm drogerie': 'dm', 'dm-drogerie': 'dm', amzn: 'amazon' };
// Popisy bez názvu obchodu, třeba „Platba kartou“. Z těch se učit nedá.
const VAGUE = /^(platba|uhrada|prichozi|odchozi|prevod|bezhotovostni|trvaly prikaz|inkaso|okamzita|bez nazvu|card payment|payment|transfer)( |$)/;

const names = new Map();
function nameOf(title) {
  let found = names.get(title);
  if (found) return found;
  const base = fold(title).replace(/^(platba od|payment from|prevod od( uzivatele)?|to|from)\s+/, '');
  const words = base.replace(/[^\p{L}\d&.\s-]/gu, ' ').split(/\s+/).filter((w) => w && !/\d/.test(w));
  const full = words.join(' ') || base;
  const word = RULES.find((r) => !GENERIC.has(r.word) && r.pattern.test(base))?.word;
  const brand = word && (ALIAS[word] || word);
  found = { full, brand, length: word?.length || 0, key: brand || (VAGUE.test(full) ? null : full) };
  names.set(title, found);
  return found;
}
// Známá značka má jedno jméno ve všech pobočkách, jinak celý název bez čísel. null = obchod z názvu nepoznáš.
export const merchantKey = (title) => nameOf(title).key;
const side = (tx) => (tx.amount > 0 ? 'in:' : 'out:');
export const ruleKey = (tx) => { const key = merchantKey(tx.title); return key && side(tx) + key; };

// Klíč naučeného pravidla, které na pohyb sedí. Delší název má přednost; „Kocour“ platí i pro „Kocour Brno“.
export function findRule(tx, rules = {}, way = side(tx)) {
  const { full, brand, length } = nameOf(tx.title);
  const exact = way + full;
  if (Object.hasOwn(rules, exact)) return exact;
  const words = full.split(' ');
  for (let n = words.length - 1; n > 0; n--) {
    const name = words.slice(0, n).join(' ');
    if (name.length < Math.max(4, length) || GENERIC.has(name) || VAGUE.test(name)) break;
    if (Object.hasOwn(rules, way + name)) return way + name;
  }
  return brand && Object.hasOwn(rules, way + brand) ? way + brand : null;
}
export const ASK = 'ask'; // pravidlo „pokaždé se zeptat“
const learned = (tx, rules, way) => { const rule = rules?.[findRule(tx, rules, way)]; return byId[rule] ? rule : null; };

const isOwnName = (title, ownName) => {
  const words = fold(ownName).split(' ').filter((w) => w.length > 1);
  const text = ` ${fold(title).replace(/[^\p{L}\d]+/gu, ' ')} `;
  return words.length > 1 && words.every((w) => text.includes(` ${w} `));
};

export function categorize(tx, rules = {}, ownName = '') {
  const rule = learned(tx, rules) || (tx.hint === 'refund' && learned(tx, rules, 'out:'));
  if (rule) return rule;
  if (tx.hint === 'transfer' || isOwnName(tx.title, ownName)) return 'prevod';
  if (tx.hint === 'cash') return 'hotovost';
  if (tx.hint === 'fee') return 'poplatky';
  if (tx.hint === 'salary') return 'mzda';
  if (tx.hint === 'income') return 'prijem';
  const text = fold(tx.title);
  return RULES.find((r) => r.pattern.test(text))?.category || 'ostatni';
}

// ---------- fronta ke kontrole ----------
// Má se na nový pohyb aplikace zeptat? Ne, když ho zařadil výpis sám nebo potvrzené pravidlo.
export function needsCheck(tx, rules = {}, ownName = '') {
  if (['transfer', 'cash', 'fee', 'salary'].includes(tx.hint) || isOwnName(tx.title, ownName)) return false;
  return !learned(tx, rules) && !(tx.hint === 'refund' && learned(tx, rules, 'out:'));
}
// Pohyby z doby před frontou značku check nemají: ptáme se jen na nezařazené a na drogerie vedené jako potraviny.
export function isWaiting(tx, rules = {}) {
  if (tx.check === false || tx.source === 'rucne') return false;
  if (!tx.check && !(tx.category === 'ostatni' || (tx.category === 'jidlo' && categorize(tx) === 'drogerie'))) return false;
  return !learned(tx, rules);
}
// Pravidlo mohlo přijít z druhého zařízení až po importu. Pak platí i pro pohyby, které tu čekají.
export const applyRules = (list, rules = {}) => list.map((t) => {
  const rule = t.check === true && learned(t, rules);
  return rule ? { ...t, category: rule, check: false } : t;
});
// Skupiny podle obchodu, nejvyšší částka první. Kde se má aplikace ptát pokaždé, je každá platba zvlášť.
export function checkGroups(list, rules = {}) {
  const groups = new Map();
  for (const tx of list) {
    if (!isWaiting(tx, rules)) continue;
    const key = ruleKey(tx);
    const ask = rules[findRule(tx, rules)] === ASK;
    const id = key && !ask ? key : tx.id;
    const guess = tx.check ? tx.category : categorize(tx);
    if (!groups.has(id)) groups.set(id, { id, key, ask, category: guess === 'ostatni' ? null : guess, list: [] });
    groups.get(id).list.push(tx);
  }
  const size = (g) => Math.max(...g.list.map((t) => Math.abs(t.amount)));
  return [...groups.values()].map((g) => ({ ...g, list: g.list.sort((a, b) => b.date.localeCompare(a.date)) })).sort((a, b) => !!a.category - !!b.category || size(b) - size(a));
}
