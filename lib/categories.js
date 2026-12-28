import { fold } from './statement.js';

// kind: expense = útrata, income = příjem, transfer = do přehledu se nepočítá
export const CATEGORIES = [
  { id: 'jidlo', name: 'Potraviny', kind: 'expense', icon: 'shopping-basket', color: '#2a9d4a' },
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
  jidlo: 'albert,lidl,kaufland,tesco,billa,penny,globus,rohlik,kosik,makro,potraviny,pekarna,reznictvi,zabka,dm drogerie,rossmann,teta drogerie,spar,aldi,carrefour',
  restaurace: 'restaurace,restaurant,bistro,kavarna,cafe,coffee,starbucks,costa,mcdonald,kfc,burger,pizza,sushi,wolt,foodora,bolt food,uber eats,pivovar,hospoda,bageterie,pub',
  doprava: 'dpp,pid,litacka,dopravni podnik,ceske drahy,regiojet,leo express,flixbus,bolt,uber,liftago,taxi,shell,omv,mol,orlen,benzina,eni,parking,parkovani,nextbike,lime',
  bydleni: 'najem,najemne,cez,pre,innogy,e.on,prazska plynarenska,vodovody,ikea,hornbach,obi,bauhaus,svj',
  nakupy: 'alza,amazon,mall.cz,datart,czc,zalando,h&m,zara,decathlon,aliexpress,ebay,notino,about you,sportisimo,temu,allegro,apple store',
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
  .map(({ category, word }) => ({ category, pattern: new RegExp(`(^|[^a-z0-9])${escapeRegex(word)}($|[^a-z0-9])`) }));

// Název obchodu bez čísel poboček, aby jedna oprava platila pro všechny.
export function merchantKey(title) {
  const base = fold(title).replace(/^(platba od|payment from|prevod od( uzivatele)?|to|from)\s+/, '');
  const words = base.replace(/[^\p{L}\d&.\s-]/gu, ' ').split(/\s+/).filter((w) => w && !/\d/.test(w));
  return words.slice(0, 3).join(' ') || base;
}

const isOwnName = (title, ownName) => {
  const words = fold(ownName).split(' ').filter((w) => w.length > 1);
  const text = ` ${fold(title).replace(/[^\p{L}\d]+/gu, ' ')} `;
  return words.length > 1 && words.every((w) => text.includes(` ${w} `));
};

export function categorize(tx, learned = {}, ownName = '') {
  const kinds = tx.amount > 0 ? 'in' : 'out';
  const rule = learned[`${kinds}:${merchantKey(tx.title)}`];
  if (rule && byId[rule]) return rule;
  if (tx.hint === 'transfer' || isOwnName(tx.title, ownName)) return 'prevod';
  if (tx.hint === 'cash') return 'hotovost';
  if (tx.hint === 'fee') return 'poplatky';
  if (tx.hint === 'salary') return 'mzda';
  if (tx.hint === 'income') return 'prijem';
  const text = fold(tx.title);
  return RULES.find((r) => r.pattern.test(text))?.category || 'ostatni';
}

export const ruleKey = (tx) => `${tx.amount > 0 ? 'in' : 'out'}:${merchantKey(tx.title)}`;
