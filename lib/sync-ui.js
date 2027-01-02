// Obrazovky a časování synchronizace.
const TEXT = {
  offline: 'Čeká na připojení k internetu',
  heslo: 'E-mail nebo heslo nesedí.',
  pokusy: 'Moc pokusů za sebou. Zkus to za chvíli.',
  prihlaseni: 'Je potřeba se znovu přihlásit',
  klic: 'Šifrovací klíč se změnil, zadej nový',
  preklep: 'V klíči je překlep. Zkopíruj ho celý z Hesel.',
  'jiny-klic': 'Tenhle klíč k uloženým datům nepatří.',
  existuje: 'Synchronizaci mezitím založilo jiné zařízení. Zkus to znovu.',
  pravidla: 'Databáze tenhle účet nepustila. Zkontroluj pravidla ve Firebase.',
  limit: 'Denní limit Firebase je vyčerpaný, zkusí se to později',
  server: 'Nepovedlo se, zkusí se to znovu',
};
const ACTION = ['prihlaseni', 'klic'];
const textOf = (e) => TEXT[e.code] || TEXT.server;

export function makeSyncUi({ sync, store, h, icon, openSheet, closeSheet, confirmSheet, toast, plural, paused, refresh, redraw }) {
  let info = null; // stav připojení, null = vypnuto
  let error = null;
  let count = 0;
  let timer;
  let running = null;
  let again = false;

  const when = (ms) => {
    const d = new Date(ms);
    const time = d.toLocaleTimeString('cs-CZ', { hour: '2-digit', minute: '2-digit' });
    return d.toDateString() === new Date().toDateString() ? `dnes v ${time}` : `${d.toLocaleDateString('cs-CZ')} v ${time}`;
  };
  const queue = () => (count ? `Na odeslání ${count === 1 || count > 4 ? 'čeká' : 'čekají'} ${plural(count, 'změna', 'změny', 'změn')}` : '');
  function status() {
    if (error) return [TEXT[error] || TEXT.server, error === 'offline' && queue()].filter(Boolean).join('. ');
    if (info.bad) return `${plural(info.bad, 'záznam nejde', 'záznamy nejdou', 'záznamů nejde')} přečíst`;
    if (!info.last) return 'Poprvé se synchronizuje…';
    return queue() || `Naposledy ${when(info.last)}`;
  }
  async function look() {
    const before = JSON.stringify([info?.last, info?.bad, info?.vault, error, count]);
    info = await store.getSync() || null;
    count = info ? (await store.waiting()).length : 0;
    return before !== JSON.stringify([info?.last, info?.bad, info?.vault, error, count]);
  }

  async function once() {
    let changed = 0;
    const before = error;
    try {
      // Dvě okna téže aplikace se nesmí synchronizovat současně.
      const work = () => sync.run();
      ({ changed } = await (navigator.locks ? navigator.locks.request('vydaje-sync', work) : work()));
      error = null;
    } catch (e) {
      error = e.code || 'server';
      if (error === 'server') console.warn('Synchronizace', e);
      changed = 1; // část dat už mohla dorazit
    }
    await look();
    if (changed) await refresh();
    if (!changed || error || before) redraw();
  }
  function now() {
    clearTimeout(timer);
    if (!info || paused() || document.hidden) return Promise.resolve();
    if (running) { again = true; return running; }
    running = (async () => {
      do { again = false; await once(); } while (again && !error);
    })().catch((e) => console.error(e)).finally(() => { running = null; clearTimeout(timer); timer = setTimeout(now, error && error !== 'offline' ? 300_000 : 30_000); });
    return running;
  }
  function soon() {
    if (!info) return;
    clearTimeout(timer);
    if (running) again = true; else timer = setTimeout(now, 800);
  }
  async function start() {
    try { await look(); } catch (e) { console.error(e); return; }
    redraw();
    document.addEventListener('visibilitychange', () => (document.hidden ? clearTimeout(timer) : now()));
    addEventListener('online', now);
    now();
  }
  async function disconnect() {
    await store.setSync(null);
    info = null; error = null; count = 0;
  }

  // ---------- panely ----------
  const field = (name, props) => { const el = h('input', props); return [h('label', {}, icon(name), el), el]; };
  // Po dobu práce tlačítko drží stav, aby se nedalo odeslat dvakrát.
  function submit(text, run) {
    const message = h('p', { className: 'foot bad', role: 'alert' });
    const button = h('button', { type: 'submit', className: 'primary' }, text);
    const act = async (e) => {
      e?.preventDefault();
      if (button.disabled) return;
      button.disabled = true; button.textContent = 'Chvilku…'; message.textContent = '';
      try { await run(); } catch (x) { if (!x.code) console.error(x); message.textContent = x.code === 'offline' ? 'Nejsi připojený k internetu.' : textOf(x); }
      button.disabled = false; button.textContent = text;
    };
    return { act, parts: [message, button] };
  }
  async function connected() {
    error = null;
    await look();
    closeSheet();
    redraw();
    toast('Synchronizace je zapnutá');
    navigator.storage?.persist?.();
    now();
  }

  function loginSheet() {
    const [mailRow, mail] = field('user', { id: 'sync-mail', type: 'email', name: 'username', autocomplete: 'username', placeholder: 'E-mail', 'aria-label': 'E-mail', required: true, value: info?.email || '' });
    const [passRow, pass] = field('lock', { id: 'sync-pass', type: 'password', name: 'password', autocomplete: 'current-password', placeholder: 'Heslo', 'aria-label': 'Heslo', required: true });
    const { act, parts } = submit('Přihlásit se', async () => {
      const session = await sync.signIn(mail.value.trim(), pass.value);
      if (await sync.resume(session)) { await connected(); return; }
      const head = await sync.head(session);
      if (head) keySheet(session, head); else await newKeySheet(session);
    });
    openSheet('Synchronizace', {}, h('form', { onsubmit: act }, h('p', { className: 'question' }, 'Přihlas se účtem, který sis založil ve Firebase. Data se zašifrují ještě v zařízení.'),
      h('div', { className: 'details stack' }, mailRow, passRow), ...parts));
  }

  async function newKeySheet(session, old) {
    const key = await sync.newKey();
    const { act, parts } = submit('Mám ho uložený, zapnout', async () => { await sync.create(session, key, old); await connected(); });
    openSheet('Tvůj šifrovací klíč', {}, h('form', { onsubmit: act },
      h('p', { className: 'question' }, 'Ulož si ho do aplikace Hesla. Zadáš ho na každém dalším zařízení a znovu ho neukážu.'),
      h('output', { className: 'key num', id: 'sync-key' }, key),
      h('button', { type: 'button', className: 'plain', onclick: async () => { try { await navigator.clipboard.writeText(key); toast('Klíč je zkopírovaný'); } catch { toast('Zkopírovat nejde, podrž na klíči prst.'); } } }, 'Zkopírovat klíč'),
      ...parts));
  }

  function keySheet(session, head) {
    const [row, input] = field('lock', { id: 'sync-key-input', autocomplete: 'off', autocapitalize: 'characters', spellcheck: false, placeholder: 'XXXX-XXXX-…', 'aria-label': 'Šifrovací klíč', required: true });
    const { act, parts } = submit('Zapnout synchronizaci', async () => { await sync.join(session, input.value); await connected(); });
    openSheet('Šifrovací klíč', {}, h('form', { onsubmit: act },
      h('p', { className: 'question' }, 'Vlož klíč, který ti aplikace dala na prvním zařízení. Data z obou zařízení se spojí.'),
      h('div', { className: 'details' }, row), ...parts),
    h('button', { className: 'plain', onclick: () => lostSheet(session, head) }, 'Klíč nemám'));
  }
  const lostSheet = (session, head) => openSheet('Klíč nemáš?', {},
    h('p', { className: 'question' }, 'Bez klíče uložená data nikdo nepřečte. Můžeš založit nový a nahrát data z tohohle zařízení. Co je jen v úložišti a ne tady, se nenávratně ztratí. Na druhém zařízení pak zadáš nový klíč a jeho data se připojí.'),
    h('button', { className: 'primary danger', onclick: () => newKeySheet(session, head) }, 'Založit nový klíč'),
    h('button', { className: 'plain', onclick: () => keySheet(session, head) }, 'Zpátky'));

  function statusSheet() {
    const line = (name, value) => h('div', {}, h('dt', {}, name), h('dd', {}, value));
    const state = h('dd', {}, status());
    const button = h('button', { className: 'primary', onclick: async () => {
      button.disabled = true;
      await now();
      button.disabled = false;
      state.textContent = status();
    } }, 'Synchronizovat teď');
    openSheet('Synchronizace', { cancel: 'Zavřít' }, h('dl', { className: 'facts' }, line('Účet', info.email), h('div', {}, h('dt', {}, 'Stav'), state)), button,
      h('button', { className: 'plain bad', onclick: () => confirmSheet('Odpojit tohle zařízení?', `Data tu zůstanou, jen se přestanou propisovat. K novému připojení budeš potřebovat heslo i šifrovací klíč.${count ? ` ${queue()} a na druhé zařízení se nedostane.` : ''}`, 'Odpojit', disconnect) }, 'Odpojit tohle zařízení'));
  }

  return {
    on: () => !!info,
    row: () => (info ? [error && error !== 'offline' ? 'Synchronizace vázne' : 'Synchronizace zapnutá', status()] : ['Zapnout synchronizaci', 'Stejná data na iPhonu i Macu']),
    note: () => info && !paused() && ACTION.includes(error) && h('button', { className: 'note', onclick: loginSheet }, `${TEXT[error]}. `, h('b', {}, 'Přihlásit')),
    open: () => (!info || ACTION.includes(error) ? loginSheet() : statusSheet()),
    start, soon, disconnect,
  };
}
