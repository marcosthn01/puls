// Tests für den Service Worker (app/sw.js) – ohne Browser: sw.js läuft in einer VM mit nachgebautem Cache und Netz.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import vm from 'node:vm';

const APP = new URL('../app/', import.meta.url);
const swSource = fs.readFileSync(new URL('sw.js', APP), 'utf8');
const appSource = fs.readFileSync(new URL('app.js', APP), 'utf8');
const SCOPE = 'https://puls.test/app/';
const DATA = `${SCOPE}data.enc.json`;
const BOX = { v: 1, alg: 'AES-256-GCM', kdf: 'PBKDF2-SHA256', iter: 1000, salt: 'c2FsdA==', iv: 'aXY=', data: 'ZGF0YQ==' };

const json = (obj, init = {}) => new Response(JSON.stringify(obj), { status: 200, headers: { 'content-type': 'application/json' }, ...init });
const html = (body = '<!doctype html><title>WLAN-Anmeldung</title>', status = 200) => new Response(body, { status, headers: { 'content-type': 'text/html' } });

/** sw.js mit nachgebautem Cache Storage starten. ``net(url, req)`` liefert die Netzantwort (oder wirft = offline). */
function startSW(net, caches0 = {}) {
  const store = new Map(Object.entries(caches0).map(([name, entries]) => [name, new Map(Object.entries(entries))]));
  const keyOf = (req, ignoreSearch = false) => {
    const u = new URL(typeof req === 'string' ? req : req.url, SCOPE);
    if (ignoreSearch) u.search = '';
    return u.href;
  };
  const cacheObj = (m) => ({
    async match(req, opts = {}) {
      const k = keyOf(req, opts.ignoreSearch);
      for (const [key, res] of m) if ((opts.ignoreSearch ? keyOf(key, true) : key) === k) return res.clone();
      return undefined;
    },
    async put(req, res) {
      m.set(keyOf(req), res);
    },
    async addAll(reqs) {
      for (const r of reqs) m.set(keyOf(r), await fetchMock(r));
    },
  });
  const caches = {
    async open(name) {
      if (!store.has(name)) store.set(name, new Map());
      return cacheObj(store.get(name));
    },
    async keys() {
      return [...store.keys()];
    },
    async delete(name) {
      return store.delete(name);
    },
    async match(req, opts) {
      for (const m of store.values()) {
        const hit = await cacheObj(m).match(req, opts);
        if (hit) return hit;
      }
      return undefined;
    },
  };
  const calls = [];
  const inits = [];
  async function fetchMock(req, init) {
    const url = keyOf(req);
    calls.push(url);
    inits.push(init || null);
    return net(url, req);
  }
  // Relative Adressen wie im Browser auflösen (Node kennt keine Basis-URL)
  class SWRequest extends Request {
    constructor(input, init) {
      super(typeof input === 'string' ? new URL(input, SCOPE).href : input, init);
    }
  }
  const handlers = {};
  const posted = [];
  const self = {
    addEventListener: (type, fn) => {
      handlers[type] = fn;
    },
    registration: { scope: SCOPE },
    clients: { claim: async () => {}, matchAll: async () => [{ postMessage: (m) => posted.push(m) }] },
    skipWaiting: async () => {},
  };
  const ctx = vm.createContext({
    self,
    caches,
    fetch: fetchMock,
    location: new URL(`${SCOPE}sw.js`),
    Request: SWRequest,
    Response,
    Headers,
    URL,
    // 2,5 s Wartezeit auf das Netz im Test verkürzt
    setTimeout: (fn, ms) => setTimeout(fn, ms === 2500 ? 30 : ms),
    clearTimeout,
    console,
  });
  vm.runInContext(swSource, ctx);
  const lifecycle = async (type) => {
    const waits = [];
    handlers[type]({ waitUntil: (p) => waits.push(p) });
    await Promise.all(waits);
  };
  /** Eine Anfrage durch den Service Worker schicken; null = nicht abgefangen. */
  const request = async (url, { mode = 'cors' } = {}) => {
    let res = null;
    const waits = [];
    handlers.fetch({ request: { url, method: 'GET', mode }, respondWith: (p) => (res = p), waitUntil: (p) => waits.push(p) });
    const out = res ? await res : null;
    await Promise.allSettled(waits);
    return out;
  };
  const cached = async (name, url) => {
    const res = store.get(name)?.get(url);
    return res ? res.clone().text() : null;
  };
  return { request, lifecycle, cached, names: () => [...store.keys()], calls, inits, posted, raw: (name, url) => store.get(name)?.get(url) };
}

const swVersion = /const VERSION = '([^']+)'/.exec(swSource)[1];

test('VERSION in sw.js passt zu app.js, alle Module stehen im Offline-Paket', () => {
  const appVersion = /const VERSION = '([^']+)'/.exec(appSource)[1];
  assert.equal(swVersion, `puls-v${appVersion}`);
  const shell = new Function(`return ${/const SHELL = (\[[\s\S]*?\]);/.exec(swSource)[1]}`)();
  const modules = fs.readdirSync(APP).filter((f) => f.endsWith('.js') && f !== 'sw.js');
  for (const f of modules) assert.ok(shell.includes(f), `${f} fehlt in SHELL (app/sw.js)`);
  for (const f of shell.filter((x) => x !== './')) assert.ok(fs.existsSync(new URL(f, APP)), `${f} aus SHELL gibt es nicht`);
});

test('index.html: modulepreload genau für die statisch geladenen Module (Widget und Demo erst bei Bedarf)', () => {
  const index = fs.readFileSync(new URL('index.html', APP), 'utf8');
  const pre = [...index.matchAll(/<link rel="modulepreload" href="([^"]+)">/g)].map((m) => m[1]).sort();
  const seen = new Set();
  const todo = ['app.js'];
  while (todo.length) {
    const f = todo.shift();
    if (seen.has(f)) continue;
    seen.add(f);
    for (const m of fs.readFileSync(new URL(f, APP), 'utf8').matchAll(/^import[^'"]*['"]\.\/([^'"]+)['"]/gm)) todo.push(m[1]);
  }
  assert.deepEqual(pre, [...seen].sort());
  assert.ok(!seen.has('widget.js') && !seen.has('demo.js'), 'widget.js und demo.js nur per import()');
  assert.match(appSource, /import\('\.\/widget\.js'\)/);
  // Der Abruf startet schon im Kopf der Seite – vor den Modulen
  assert.ok(index.indexOf("fetch('data.enc.json'") < index.indexOf('modulepreload'));
});

test('Daten: eine gültige Box kommt frisch und wird der neue letzte Stand', async () => {
  const sw = startSW(() => json(BOX));
  const res = await sw.request(`${DATA}?t=1`);
  assert.equal(res.headers.get('x-puls-stale'), null);
  assert.deepEqual(await res.json(), BOX);
  assert.deepEqual(JSON.parse(await sw.cached('puls-data', DATA)), BOX);
});

test('Daten: mit ETag nachfragen (no-cache, ohne ?t=), Speicher nur bei neuer iv neu schreiben', async () => {
  let netBox = BOX;
  const old = json({ ...BOX, mark: 1 }); // gleicher Stand (gleiche iv), am Merkmal erkennbar
  const sw = startSW(() => json(netBox), { 'puls-data': { [DATA]: old } });
  const res = await sw.request(`${DATA}?t=99`); // ältere App mit Zeitstempel: der Service Worker fragt trotzdem ohne
  assert.deepEqual(await res.json(), BOX);
  assert.equal(sw.calls.at(-1), DATA);
  assert.equal(sw.inits.at(-1)?.cache, 'no-cache');
  // gleiche iv: der gespeicherte Stand bleibt unangetastet (kein Schreiben bei jedem Öffnen)
  assert.equal(sw.raw('puls-data', DATA), old);
  assert.equal(JSON.parse(await sw.cached('puls-data', DATA)).mark, 1);
  // neue iv: wird der neue letzte Stand
  netBox = { ...BOX, iv: 'bmV1' };
  await sw.request(DATA);
  assert.equal(JSON.parse(await sw.cached('puls-data', DATA)).iv, 'bmV1');
  // App-Code fragt die Daten mit no-cache an (ETag/304) und hängt keinen Zeitstempel mehr an
  assert.match(appSource, /fetch\(DATA_URL, \{ cache: 'no-cache'/);
  assert.doesNotMatch(appSource, /DATA_URL\}\?t=/);
  const index = fs.readFileSync(new URL('index.html', APP), 'utf8');
  assert.match(index, /fetch\('data\.enc\.json', \{ cache: 'no-cache'/);
});

test('Daten: HTML mit 200 (WLAN-Anmeldung) – letzter Stand mit x-puls-stale, Speicher unverändert', async () => {
  const sw = startSW(() => html(), { 'puls-data': { [DATA]: json(BOX) } });
  const res = await sw.request(`${DATA}?t=2`);
  assert.equal(res.headers.get('x-puls-stale'), '1');
  assert.equal(res.headers.get('x-puls-why'), 'invalid'); // die App nennt den Grund im Hinweis
  assert.deepEqual(await res.json(), BOX);
  assert.deepEqual(JSON.parse(await sw.cached('puls-data', DATA)), BOX);
  // Auch JSON ohne Box-Form ({v, iv, data}) wird nie gespeichert
  const sw2 = startSW(() => json({ message: 'Not Found' }), { 'puls-data': { [DATA]: json(BOX) } });
  assert.equal((await sw2.request(DATA)).headers.get('x-puls-stale'), '1');
  assert.deepEqual(JSON.parse(await sw2.cached('puls-data', DATA)), BOX);
});

test('Daten: 503 – letzter Stand; ohne gespeicherten Stand sieht die App den Fehler selbst', async () => {
  const sw = startSW(() => html('<h1>503</h1>', 503), { 'puls-data': { [DATA]: json(BOX) } });
  const res = await sw.request(DATA);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('x-puls-stale'), '1');
  assert.equal(res.headers.get('x-puls-why'), 'server');
  const empty = startSW(() => html('<h1>503</h1>', 503));
  const res2 = await empty.request(DATA);
  assert.equal(res2.status, 503);
  assert.equal(await empty.cached('puls-data', DATA), null);
  const portal = startSW(() => html());
  assert.match(await (await portal.request(DATA)).text(), /WLAN/); // die App erkennt das und zeigt die Fehleransicht
  assert.equal(await portal.cached('puls-data', DATA), null);
});

test('Daten: offline – letzter Stand, ohne Stand ein Netzwerkfehler', async () => {
  const offline = () => {
    throw new TypeError('Failed to fetch');
  };
  const sw = startSW(offline, { 'puls-data': { [DATA]: json(BOX) } });
  const res = await sw.request(DATA);
  assert.equal(res.headers.get('x-puls-stale'), '1');
  assert.equal(res.headers.get('x-puls-why'), 'offline');
  const none = await startSW(offline).request(DATA);
  assert.equal(none.type, 'error');
  // Unbekannte Seite ohne Netz: die App statt einer Fehlerseite
  const page = startSW(offline, { [swVersion]: { [`${SCOPE}index.html`]: html('<!doctype html><title>Puls</title>') } });
  assert.match(await (await page.request(`${SCOPE}irgendwas`, { mode: 'navigate' })).text(), /Puls/);
  assert.equal((await page.request(`${SCOPE}irgendwas.json`)).type, 'error');
});

test('Daten: langsames Netz – erst der letzte Stand, die frische Box landet trotzdem im Speicher', async () => {
  const fresh = { ...BOX, iv: 'bmV1' };
  const sw = startSW(() => new Promise((r) => setTimeout(() => r(json(fresh)), 120)), { 'puls-data': { [DATA]: json(BOX) } });
  const res = await sw.request(DATA);
  assert.equal(res.headers.get('x-puls-stale'), '1');
  assert.equal(res.headers.get('x-puls-why'), 'slow');
  assert.deepEqual(await res.json(), BOX);
  assert.deepEqual(JSON.parse(await sw.cached('puls-data', DATA)), fresh);
});

test('Daten: Netz zu langsam, danach neuer Stand – die App erfährt es; eben bestätigt gilt die Kopie als frisch', async () => {
  const fresh = { ...BOX, iv: 'bmV1' };
  const sw = startSW(() => new Promise((r) => setTimeout(() => r(json(fresh)), 120)), { 'puls-data': { [DATA]: json(BOX) } });
  const res = await sw.request(DATA);
  assert.equal(res.headers.get('x-puls-why'), 'slow');
  assert.deepEqual(sw.posted.map((m) => m.type), ['data']);
  // Gleich noch einmal, Netz wieder langsam: die eben vom Netz bestätigte Kopie kommt ohne „älterer Stand“
  const res2 = await sw.request(DATA);
  assert.equal(res2.headers.get('x-puls-stale'), null);
  assert.deepEqual(await res2.json(), fresh);
  assert.equal(sw.posted.length, 1, 'gleicher Stand: keine zweite Meldung');
  // Schnelles Netz mit neuem Stand: keine Meldung (die App bekommt ihn direkt)
  const fast = startSW(() => json(fresh), { 'puls-data': { [DATA]: json(BOX) } });
  assert.deepEqual(await (await fast.request(DATA)).json(), fresh);
  assert.deepEqual(fast.posted, []);
  // App: Meldung „data“ lädt still nach und tauscht ohne Animation
  assert.match(appSource, /e\.data\?\.type === 'data'[\s\S]{0,120}loadData\(\{ silent: true, swap: true \}\)/);
});

test('Versionswechsel: der Datenstand überlebt; aus dem alten Versions-Speicher nur eine gültige Box', async () => {
  const sw = startSW(() => json(BOX), { 'puls-v5.11.0': { [DATA]: json(BOX), [`${SCOPE}app.js`]: new Response('alt') }, [swVersion]: {} });
  await sw.lifecycle('activate');
  assert.deepEqual(sw.names().sort(), ['puls-data', swVersion].sort());
  assert.deepEqual(JSON.parse(await sw.cached('puls-data', DATA)), BOX);
  // Vergifteter alter Stand (HTML) wird nicht übernommen
  const bad = startSW(() => json(BOX), { 'puls-v5.11.0': { [DATA]: html() } });
  await bad.lifecycle('activate');
  assert.equal(await bad.cached('puls-data', DATA), null);
  // Ein vorhandener Datenstand wird nie überschrieben oder gelöscht
  const keep = startSW(() => json(BOX), { 'puls-data': { [DATA]: json({ ...BOX, iv: 'bmV1' }) }, 'puls-v5.11.0': { [DATA]: json(BOX) } });
  await keep.lifecycle('activate');
  assert.equal(JSON.parse(await keep.cached('puls-data', DATA)).iv, 'bmV1');
});

test('push.json und andere Laufzeitdateien kommen zuerst aus dem Netz', async () => {
  let key = 'alt';
  const sw = startSW((url) => (url.includes('push.json') ? json({ publicKey: key }) : html('', 404)));
  assert.equal((await (await sw.request(`${SCOPE}push.json?t=1`)).json()).publicKey, 'alt');
  key = 'neu';
  const res = await sw.request(`${SCOPE}push.json?t=2`);
  assert.equal((await res.json()).publicKey, 'neu');
  // Offline: der zuletzt geholte Stand, als „älter“ markiert
  const off = startSW(() => {
    throw new TypeError('offline');
  }, { [swVersion]: { [`${SCOPE}push.json`]: json({ publicKey: 'neu' }) } });
  const r2 = await off.request(`${SCOPE}push.json?t=3`);
  assert.equal(r2.headers.get('x-puls-stale'), '1');
  assert.equal((await r2.json()).publicKey, 'neu');
});

test('App-Dateien: sofort aus dem Speicher; HTML statt Code wird nie gespeichert', async () => {
  const sw = startSW(() => html(), { [swVersion]: { [`${SCOPE}app.js`]: new Response('// gut', { headers: { 'content-type': 'text/javascript' } }) } });
  assert.equal(await (await sw.request(`${SCOPE}app.js`)).text(), '// gut');
  assert.equal(await sw.cached(swVersion, `${SCOPE}app.js`), '// gut'); // Hintergrund-Abfrage brachte HTML – nicht übernommen
  // Fremde Adressen und andere Methoden fasst der Service Worker nicht an
  assert.equal(await sw.request('https://api.anthropic.com/v1/messages'), null);
});

test('P25 Review: Demo/Import überholt eine laufende Rechnung in Etappen; leeres Tagebuch ist immer dasselbe Objekt', () => {
  // setStore (Demo, Import) zählt die Etappen-Rechnung weiter – ein älterer Stand kann danach nichts mehr überschreiben
  const body = appSource.slice(appSource.indexOf('function setStore('), appSource.indexOf('const slice = { id: 0 };'));
  assert.match(body, /slice\.id\+\+/);
  // Ohne Tagebuch-Einträge dasselbe (eingefrorene) leere Objekt: gemerkte Auswertungen treffen auch dann
  assert.match(appSource, /const NO_JOURNAL = Object\.freeze\(\{\}\);/);
  assert.match(appSource, /ls\.shared\(LS\.journal, NO_JOURNAL\)/);
});
