// Schneller Start: App-Dateien sofort aus dem Speicher (im Hintergrund aufgefrischt),
// Daten zuerst aus dem Netz – aber höchstens 2,5 s warten, sonst erst der letzte Stand.
// Die Daten fragt Puls mit ETag/Last-Modified nach (cache: 'no-cache'): unverändert kommt nur „304“ ohne Inhalt.
// Neue Versionen kommen über eine neue VERSION: Installieren lädt alles frisch, die App lädt sich neu, sobald du nicht tippst.
const VERSION = 'puls-v5.34.0';
// Der letzte gute Datenstand liegt getrennt und überlebt Versionswechsel (sonst startet Puls nach einem Update offline leer)
const DATA_CACHE = 'puls-data';
const SHELL = [
  './', 'index.html', 'styles.css', 'app.js', 'engine.js', 'charts.js', 'crypto.js', 'demo.js', 'coach.js', 'hud.js', 'training.js', 'lifestyle.js', 'sport.js', 'food.js',
  'infekt.js', 'widget.js', 'backup.js', 'lscache.js', 'heute.js', 'ui.js', 'einfluss.js',
  'manifest.webmanifest', 'icons/icon.svg', 'icons/icon-192.png', 'icons/apple-touch-icon.png',
  'fonts/barlow-condensed-latin-500-normal.woff2', 'fonts/barlow-condensed-latin-600-normal.woff2',
  'fonts/barlow-condensed-latin-700-normal.woff2', 'fonts/barlow-condensed-latin-800-normal.woff2',
];
const DATA_WAIT_MS = 2500;

self.addEventListener('install', (e) => {
  // cache: 'reload' – nie eine alte Kopie aus dem Browser-Zwischenspeicher übernehmen
  e.waitUntil(caches.open(VERSION).then((c) => c.addAll(SHELL.map((u) => new Request(u, { cache: 'reload' })))).then(() => self.skipWaiting()));
});

/** Unsere verschlüsselte Datenbox {v, iv, data} aus der Antwort – oder null (z. B. HTML einer WLAN-Anmeldung oder von GitHub). */
async function boxOf(res) {
  if (!res || !res.ok) return null;
  try {
    const x = await res.clone().json();
    return !!x && typeof x === 'object' && !Array.isArray(x) && x.v != null && typeof x.iv === 'string' && typeof x.data === 'string' ? x : null;
  } catch {
    return null;
  }
}
const isBox = async (res) => !!(await boxOf(res));

const dataKey = () => new Request(new URL('data.enc.json', self.registration.scope).pathname);
/** Frisch aus dem Netz (eine Seitenanfrage lässt sich nicht mit Optionen kopieren – dann über die Adresse). */
const noStore = (e, url) => fetch(e.request.mode === 'navigate' ? url.href : e.request, { cache: 'no-store', credentials: 'same-origin' });

self.addEventListener('activate', (e) => {
  e.waitUntil(
    (async () => {
      const keys = await caches.keys();
      // Bis 5.12.0 lag der Datenstand im Versions-Speicher: einmal übernehmen (nur wenn er gültig ist)
      const data = await caches.open(DATA_CACHE);
      if (!(await data.match(dataKey()))) {
        for (const k of keys.filter((x) => x !== DATA_CACHE)) {
          const old = await (await caches.open(k)).match(dataKey());
          if (await isBox(old)) {
            await data.put(dataKey(), old);
            break;
          }
        }
      }
      await Promise.all(keys.filter((k) => k !== VERSION && k !== DATA_CACHE).map((k) => caches.delete(k)));
      await self.clients.claim();
    })(),
  );
});

/** Gespeicherte Antwort, markiert als „älterer Stand“ (die App zeigt das an und lädt gleich nochmal). ``why``: slow, offline, server, invalid. */
async function stale(res, why = '') {
  const headers = new Headers(res.headers);
  headers.set('x-puls-stale', '1');
  if (why) headers.set('x-puls-why', why);
  return new Response(await res.blob(), { status: res.status, statusText: res.statusText, headers });
}

// Zuletzt vom Netz bestätigter Stand: ist er gerade erst gekommen (Netz war nur zu langsam), gilt die Kopie als frisch
let confirmed = { iv: null, at: 0 };

function dataResponse(e, url) {
  const key = dataKey();
  const fromCache = async (why) => {
    const hit = await (await caches.open(DATA_CACHE)).match(key);
    if (!hit) return null;
    if (why === 'slow' && confirmed.iv && Date.now() - confirmed.at < 60e3 && (await boxOf(hit))?.iv === confirmed.iv) return hit;
    return stale(hit, why);
  };
  // Nur eine gültige Box wird zum neuen „letzten Stand“ – Fehlerseiten (503, HTML mit 200) nie. Gefragt wird ohne
  // „?t=…“ und mit Nachfrage beim Server (no-cache): unverändert antwortet er 304, der Browser nimmt seine Kopie.
  let done = false;
  const net = fetch(new URL(key.url, url).href, { cache: 'no-cache', credentials: 'same-origin' }).then(async (res) => {
    const box = await boxOf(res);
    if (box) {
      confirmed = { iv: box.iv, at: Date.now() };
      const copy = res.clone();
      const fresh = await caches
        .open(DATA_CACHE)
        .then(async (c) => {
          // Nur ein neuer Stand (neue iv) wird geschrieben – derselbe Stand bleibt einfach liegen
          if ((await boxOf(await c.match(key)))?.iv === box.iv) return false;
          await c.put(key, copy);
          return true;
        })
        .catch(() => false);
      // Die App zeigt schon den alten Stand (Netz war zu langsam): Bescheid geben, dass ein neuer da ist
      if (fresh && done) await tellClients({ type: 'data' });
    }
    return { res, ok: !!box };
  });
  e.waitUntil(net.then(() => {}, () => {})); // Netz im Hintergrund zu Ende laden, auch nach der Antwort
  return new Promise((resolve) => {
    const finish = (res) => {
      if (!done && res) {
        done = true;
        resolve(res);
      }
    };
    const timer = setTimeout(() => fromCache('slow').then(finish), DATA_WAIT_MS);
    net.then(
      async ({ res, ok }) => {
        clearTimeout(timer);
        // Server-Fehler oder falsche Antwort: lieber den letzten Stand; gibt es keinen, sieht die App den Fehler
        finish(ok ? res : (await fromCache(res.ok ? 'invalid' : 'server')) || res);
      },
      async () => {
        clearTimeout(timer);
        finish((await fromCache('offline')) || Response.error());
      },
    );
  });
}

async function tellClients(msg) {
  try {
    for (const c of await self.clients.matchAll({ type: 'window' })) c.postMessage(msg);
  } catch {
    /* ohne Fenster nichts zu tun */
  }
}

/** Laufzeitdateien vom Abruf (push.json, …): immer zuerst aus dem Netz, gespeichert nur als Notfall ohne Netz. */
async function runtimeResponse(e, url) {
  const key = new Request(url.pathname);
  try {
    const res = await noStore(e, url);
    if (res.ok) {
      const copy = res.clone();
      e.waitUntil(caches.open(VERSION).then((c) => c.put(key, copy)).catch(() => {}));
    }
    return res;
  } catch {
    const hit = await (await caches.open(VERSION)).match(key);
    if (hit) return stale(hit, 'offline');
    // Unbekannte Seite ohne Netz: lieber die App als eine Fehlerseite
    return (e.request.mode === 'navigate' && (await (await caches.open(VERSION)).match('index.html'))) || Response.error();
  }
}

/** Gehört die Adresse zur App selbst (Seite, Code, Symbole, Schriften)? */
function isAppFile(url) {
  const scope = new URL(self.registration.scope).pathname;
  const rel = url.pathname.startsWith(scope) ? url.pathname.slice(scope.length) : url.pathname;
  return rel === '' || SHELL.includes(rel) || /^(vendor|icons|fonts)\//.test(rel);
}

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;

  if (url.pathname.endsWith('/data.enc.json')) {
    e.respondWith(dataResponse(e, url));
    return;
  }
  if (!isAppFile(url)) {
    e.respondWith(runtimeResponse(e, url));
    return;
  }

  // App-Dateien: sofort aus dem Speicher, im Hintergrund beim Server nachfragen
  const wantsHtml = e.request.mode === 'navigate' || /(\/|\.html)$/.test(url.pathname);
  e.respondWith(
    caches.open(VERSION).then(async (shell) => {
      const cached = await shell.match(e.request, { ignoreSearch: true });
      const net = fetch(url.href, { cache: 'no-cache', credentials: 'same-origin' }).then((res) => {
        // Umgeleitet (WLAN-Anmeldung) oder HTML statt Code: nicht speichern
        const html = /text\/html/i.test(res.headers.get('content-type') || '');
        if (res.ok && !res.redirected && (wantsHtml || !html)) {
          const copy = res.clone();
          // Aufrufe aus dem Widget (?tab=…, ?log=…) nicht einzeln speichern
          shell.put(url.search && e.request.mode === 'navigate' ? url.origin + url.pathname : e.request, copy).catch(() => {});
        }
        return res;
      });
      if (cached) {
        e.waitUntil(net.then(() => {}, () => {}));
        return cached;
      }
      return net.catch(async () => (e.request.mode === 'navigate' ? (await shell.match('index.html')) || Response.error() : Response.error()));
    }),
  );
});

// Benachrichtigungen (vom Garmin-Abruf in GitHub Actions geschickt)
self.addEventListener('push', (e) => {
  let data = {};
  try {
    data = e.data ? e.data.json() : {};
  } catch {
    data = { title: 'Puls', body: e.data?.text() || '' };
  }
  e.waitUntil(
    self.registration.showNotification(data.title || 'Puls', {
      body: data.body || '',
      icon: 'icons/icon-192.png',
      badge: 'icons/icon-192.png',
      tag: data.tag || 'puls',
      data: { url: data.url || './' },
    }),
  );
});

self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const url = new URL(e.notification.data?.url || './', self.registration.scope).href;
  e.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((list) => {
      for (const c of list) {
        if (c.url.startsWith(self.registration.scope)) {
          c.postMessage({ type: 'open', url });
          return c.focus();
        }
      }
      return self.clients.openWindow(url);
    }),
  );
});
