import test from 'node:test';
import assert from 'node:assert/strict';
import { callouts, ecgShape, hudDeco, tickPath } from '../app/hud.js';

test('EKG-Form: R-Zacke ist der höchste Punkt, Grundlinie flach', () => {
  const pts = Array.from({ length: 1000 }, (_, k) => ecgShape(k / 1000));
  const max = Math.max(...pts);
  const at = pts.indexOf(max) / 1000;
  assert.ok(max > 0.9 && max < 1.1);
  assert.ok(at > 0.3 && at < 0.33);
  assert.ok(Math.abs(ecgShape(0.9)) < 0.01);
  assert.ok(Math.min(...pts) > -0.4);
});

test('Skala: 72 Striche minus 8 Lücken', () => {
  assert.equal((tickPath().match(/M/g) || []).length, 64);
});

test('Ring-Ebenen tragen die Farbe und schließen sauber', () => {
  const html = hudDeco('#1ee08e');
  assert.match(html, /^<div class="hx" aria-hidden="true" style="--hx:#1ee08e">/);
  assert.equal((html.match(/<div/g) || []).length, (html.match(/<\/div>/g) || []).length);
  assert.equal((html.match(/<svg/g) || []).length, 3);
});

test('Messwerte: leere Werte fallen weg, zwei links, zwei rechts, Text wird maskiert', () => {
  const { left, right } = callouts([
    { k: 'HRV', v: 47, u: 'ms' },
    { k: 'Leer', v: null },
    { k: 'Ruhepuls', v: 53, u: 'bpm' },
    { k: '<b>', v: '1&2' },
    { k: 'Null', v: 0 },
  ]);
  assert.equal((left.match(/class="co"/g) || []).length, 2);
  assert.equal((right.match(/class="co"/g) || []).length, 2);
  assert.ok(!left.includes('Leer'));
  assert.ok(right.includes('&lt;b&gt;') && right.includes('1&amp;2'));
  assert.ok(right.includes('<b>0</b>'));
});

test('Darstellung: Standard ist Premium, nur „scifi“ schaltet das HUD ein', async () => {
  const { themeFor, isHud } = await import('../app/hud.js');
  assert.equal(themeFor(null), 'premium');
  assert.equal(themeFor('premium'), 'premium');
  assert.equal(themeFor('hud'), 'premium');
  assert.equal(themeFor('scifi'), 'hud');
  assert.equal(isHud(), false); // ohne Seite (Node) nie HUD
});

// ---------------------------------------------------------------- Akku: Bewegung nur kurz, dann Standbild (P09)

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// Ersatz für den Bildtakt des Browsers (in Node gibt es keinen)
const fakeFrames = () => {
  globalThis.requestAnimationFrame = (fn) => setTimeout(() => fn(performance.now()), 4);
  globalThis.cancelAnimationFrame = (id) => clearTimeout(id);
};

// Jeder Test bekommt eine eigene Instanz des Moduls (eigene Uhr, eigener Zustand)
const freshCharts = (tag) => import(`../app/charts.js?${tag}`);

test('Bewegung: läuft nach dem Aufbau kurz, endet von selbst; die Uhr steht im Standbild still', async () => {
  const C = await freshCharts('ende');
  assert.ok(C.MOTION_MS >= 6000 && C.MOTION_MS <= 8000, 'Standbild nach 6–8 s');
  const seen = [];
  C.onMotion((on) => seen.push(on));
  assert.equal(C.motionOn(), false);
  C.wakeMotion(150);
  assert.equal(C.motionOn(), true);
  C.wakeMotion(10); // Wecken verlängert nur, es kürzt nie
  await sleep(60);
  assert.equal(C.motionOn(), true);
  await sleep(160);
  assert.equal(C.motionOn(), false, 'nach Ablauf Standbild');
  const t = C.motionTime();
  await sleep(40);
  assert.equal(C.motionTime(), t, 'Standbild: gleiche Zeit, gleiches Bild');
  assert.deepEqual(seen, [true, false]);
});

test('Bewegung: ein offenes Blatt (oder die Kamera) hält alles an, Schließen weckt kurz', async () => {
  const C = await freshCharts('blatt');
  const seen = [];
  C.onMotion((on) => seen.push(on));
  try {
    C.wakeMotion(5000);
    C.holdMotion('sheet', true);
    assert.equal(C.motionOn(), false);
    C.wakeMotion(5000); // Antippen im Blatt weckt nichts dahinter
    assert.equal(C.motionOn(), false);
    C.holdMotion('cam', true);
    C.holdMotion('sheet', false);
    assert.equal(C.motionOn(), false, 'die Kamera liegt noch darüber');
    C.holdMotion('cam', false);
    assert.equal(C.motionOn(), true);
    assert.deepEqual(seen, [true, false, true]);
  } finally {
    C.holdMotion('ende', true); // Zeitgeber anhalten
  }
});

test('Takt: alle Leinwände zeichnen gemeinsam, höchstens 15 Bilder pro Sekunde, im Standbild keins', async () => {
  fakeFrames();
  const C = await freshCharts('takt');
  const a = [];
  const b = [];
  C.onTick((t, dt) => (a.push([t, dt]), true));
  C.onTick((t) => (b.push(t), true));
  try {
    C.wakeMotion(5000);
    await sleep(600);
    const frames = a.length;
    assert.ok(frames >= 3, `zu wenige Bilder: ${frames}`);
    assert.ok(frames <= 0.6 * 15 + 1, `zu viele Bilder: ${frames} in 0,6 s`);
    // ein Bild für alle: dieselbe Uhrzeit je Bild
    assert.deepEqual(a.map((x) => x[0]), b);
    // die Uhr läuft nicht schneller als die Wirklichkeit
    assert.ok(a.at(-1)[0] <= 0.65);
    C.holdMotion('sheet', true);
    const n = a.length;
    await sleep(150);
    assert.equal(a.length, n, 'im Standbild wird nichts gezeichnet');
  } finally {
    C.holdMotion('sheet', true);
  }
});

test('Takt: ist nichts zu sehen, schläft der Takt; kickMotion weckt ihn', async () => {
  fakeFrames();
  const C = await freshCharts('schlaf');
  let n = 0;
  let busy = false;
  C.onTick(() => (n++, busy));
  try {
    C.wakeMotion(5000);
    await sleep(120);
    const idle = n;
    assert.ok(idle <= 2, `ohne Sichtbares darf der Takt nicht weiterlaufen (${idle})`);
    busy = true;
    C.kickMotion();
    await sleep(600); // nach dem Wecken wird es sanft schneller
    assert.ok(n >= idle + 3, `nach kickMotion zu wenige Bilder (${n - idle})`);
  } finally {
    C.holdMotion('sheet', true);
  }
});

test('„Bewegung reduzieren“: nichts bewegt sich', async () => {
  const C = await freshCharts('still');
  const mm = globalThis.matchMedia;
  globalThis.matchMedia = () => ({ matches: true });
  try {
    C.wakeMotion(5000);
    assert.equal(C.motionOn(), false);
  } finally {
    globalThis.matchMedia = mm;
    C.holdMotion('sheet', true);
  }
});

test('EKG: eine gemeinsame Liste; nicht mehr angezeigte Leinwände fallen im nächsten Bild heraus', async () => {
  const H = await import('../app/hud.js');
  // kein Takt nötig: ecgTick wird hier direkt aufgerufen (im Browser ruft ihn der gemeinsame Takt)
  const before = H.activeEcgs();
  const drawn = [];
  const cvs = [0, 1, 2].map((k) => ({ isConnected: true, k }));
  const es = cvs.map((cv) => H.trackEcg(cv, (dt) => drawn.push([cv.k, dt])));
  assert.equal(H.activeEcgs(), before + 3);
  es[1].visible = false; // außerhalb des Bildschirms: nicht zeichnen
  assert.equal(H.ecgTick(0.08), true);
  assert.deepEqual(drawn, [[0, 0.08], [2, 0.08]]);
  // Seite neu gezeichnet: die alten Leinwände hängen nicht mehr im Dokument
  cvs.forEach((cv) => (cv.isConnected = false));
  drawn.length = 0;
  assert.equal(H.ecgTick(0.08), false);
  assert.equal(drawn.length, 0);
  assert.equal(H.activeEcgs(), before, 'keine alte Leinwand bleibt im Speicher');
});

test('EKG: entsteht die Linie im Standbild (Neuzeichnen ohne Antippen), ist sie nicht leer', async () => {
  const H = await import('../app/hud.js');
  const C = await import('../app/charts.js'); // dieselbe Instanz wie in hud.js
  assert.equal(C.motionOn(), false, 'in diesem Test ruht alles');
  // kleinste Seite: Sci-Fi-Darstellung, eine EKG-Leinwand, die Striche mitschreibt
  const strokes = [];
  const ctx = new Proxy({}, { get: (o, k) => (k in o ? o[k] : k === 'stroke' ? () => strokes.push(1) : () => {}), set: (o, k, v) => ((o[k] = v), true) });
  const cv = { dataset: { bpm: '55', color: '#1ee08e' }, clientWidth: 200, clientHeight: 26, isConnected: true, getContext: () => ctx };
  const scope = { querySelectorAll: (sel) => (sel.startsWith('canvas.ecg') ? [cv] : []) };
  const saved = { document: globalThis.document, window: globalThis.window };
  globalThis.document = { documentElement: { dataset: { theme: 'hud' } }, createElement: () => ({ setAttribute() {}, getContext: () => null, remove() {} }), body: { prepend() {} } };
  globalThis.window = { devicePixelRatio: 2 };
  try {
    H.afterRender(scope, false);
    assert.equal(cv.dataset.run, '1');
    assert.ok(strokes.length >= 1, 'ruhende Linie gezeichnet');
    assert.ok(H.activeEcgs() >= 1, 'beim Wecken läuft der Stift weiter');
  } finally {
    cv.isConnected = false;
    H.ecgTick(0); // alte Leinwand fällt heraus
    globalThis.document = saved.document;
    globalThis.window = saved.window;
  }
});

test('CSS: Ringende ohne Dauer-Pulsieren, Ruhe hält die Dauer-Animationen an, Wechsel nur kurz überblendet', async () => {
  const fs = await import('node:fs');
  const css = fs.readFileSync(new URL('../app/styles.css', import.meta.url), 'utf8');
  // Lichtpunkt am Ringende: kein endloses Pulsieren mit drop-shadow (erzwang 60-mal pro Sekunde Layout)
  assert.doesNotMatch(css, /tippulse/);
  for (const rule of css.match(/[^}]*\.ringtip[^{]*\{[^}]*\}/g) || []) assert.doesNotMatch(rule, /infinite/, rule.trim());
  // Ruhe (Standbild): Lichtschleier, HUD-Ringe und schwebende Kugeln stehen still
  const rest = (css.match(/[^}]*\.rest [^{]*\{[^}]*animation-play-state:\s*paused[^}]*\}/g) || []).join('\n');
  for (const sel of ['.ringorb > .orb.inner', '.orbwrap', '.hx > svg', '.rings.v4::before', '.rings.v4::after', '.hero::before', '.chart .pulse']) {
    assert.ok(rest.includes(sel), `${sel} ruht nicht`);
  }
  // Tab- und Tageswechsel: 150-ms-Überblendung, Ringe höchstens 500 ms
  assert.match(css, /\.screen\.fade \{ animation: \w+ 0\.15s/);
  const ring = /\.screen\.fade \.ringval\.anim \{ animation-duration: ([\d.]+)s/.exec(css);
  assert.ok(ring && Number(ring[1]) <= 0.5);
});
