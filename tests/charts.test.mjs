// Diagramme (P15): Gitterlinien mit Werten, Wert am letzten Punkt, Hypnogramm als Stufenlinie,
// Tagespuls in Zonenfarben mit Trainingsbändern und Tooltip-Daten, Schlafenszeiten, Körperwerte-Punktreihe.
import assert from 'node:assert/strict';
import { test } from 'node:test';

const C = await import('../app/charts.js');
const count = (s, re) => (s.match(re) || []).length;

test('niceTicks: 2–3 runde Werte innerhalb des Bereichs, nicht am Rand', () => {
  for (const [lo, hi] of [[42.3, 61.8], [0, 23.5], [0, 112], [48, 56.2], [13.1, 15.4], [0, 100], [-0.6, 0.7]]) {
    const t = C.niceTicks(lo, hi);
    assert.ok(t.length >= 2 && t.length <= 3, `${lo}..${hi}: ${t}`);
    for (const v of t) assert.ok(v > lo && v < hi, `${v} in ${lo}..${hi}`);
    // gleichmäßige Abstände
    if (t.length === 3) assert.ok(Math.abs(t[2] - t[1] - (t[1] - t[0])) < 1e-6, String(t));
  }
  assert.deepEqual(C.niceTicks(5, 5), []);
});

test('lines: Gitterlinien mit Werten (Einheit nur oben) und Wert am letzten Punkt', () => {
  const vals = [50, 52, 49, 55, 58, 54, 51];
  const svg = C.lines({ series: [{ values: vals, color: 'red', width: 2 }], labels: [], unit: 'ms' });
  const gv = [...svg.matchAll(/class="axis gv"[^>]*>([^<]+)</g)].map((m) => m[1]);
  assert.ok(gv.length >= 2 && gv.length <= 3, gv.join(','));
  assert.equal(gv.filter((x) => x.includes('ms')).length, 1, 'Einheit nur an der obersten Linie');
  assert.match(svg, /class="endval"[^>]*>51</);
  assert.equal(count(svg, /class="endpt"/g), 1);
  // Beschriftung liegt über der Kurve (nach dem Pfad)
  assert.ok(svg.indexOf('class="axis gv"') > svg.indexOf('class="draw"'));
  // ohne Endwert
  assert.doesNotMatch(C.lines({ series: [{ values: vals, color: 'red' }], end: false }), /endval/);
});

test('bars: Wert über der letzten Säule, Gitterwerte über den Säulen; Bezugslinien ersetzen das Gitter', () => {
  const svg = C.bars({ values: [6.5, 7.2, null, 8].map((v) => ({ v, color: 'blue' })), min: 0, unit: 'Std.' });
  assert.match(svg, /class="endval"[^>]*>8</);
  assert.ok(count(svg, /class="gl"/g) >= 2);
  assert.ok(svg.lastIndexOf('class="bar"') < svg.indexOf('class="axis gv"'), 'Gitterwerte nach den Säulen');
  // Gitterwerte stehen in einem eigenen Rand links: die erste Säule beginnt rechts davon
  const firstX = Number(svg.match(/<rect class="bar"[^>]* x="([\d.]+)"/)[1]);
  assert.ok(firstX >= 12, String(firstX));
  // Einheit einmal oben links, nicht an einem Gitterwert
  assert.equal(count(svg, />Std\.</g), 1);
  assert.ok(![...svg.matchAll(/class="axis gv"[^>]*>([^<]+)</g)].some((m) => m[1].includes('Std.')));
  const rec = C.bars({ values: [{ v: 60, color: 'g' }], max: 100, refs: [{ v: 67, color: 'x', dash: true }, { v: 34, color: 'x', dash: true }] });
  assert.equal(count(rec, /class="gl"/g), 0);
  assert.match(rec, />67</);
  assert.match(rec, />34</);
  // Werte der Bezugslinien liegen über den Säulen (werden nicht verdeckt)
  assert.ok(rec.indexOf('>67<') > rec.lastIndexOf('class="bar"'));
  // eigenes Format (z. B. Stunden)
  assert.match(C.bars({ values: [{ v: 7.5, color: 'b' }], fmt: (v) => `${Math.floor(v)}:${String(Math.round((v % 1) * 60)).padStart(2, '0')}` }), /class="endval"[^>]*>7:30</);
});

test('hypnogram: Stufenlinie über alle Phasen plus je Phase ein Farbsegment', () => {
  const svg = C.hypnogram([[0, 30, 1], [30, 90, 0], [90, 120, 2], [120, 125, 3], [125, 200, 1]], 1380, (m) => String(m));
  assert.match(svg, /class="chart hypno"/);
  const d = svg.match(/class="hstep" d="([^"]+)"/)[1];
  // senkrechte Wechsel: gleiche x-Koordinate zweimal hintereinander
  assert.match(d, /L([\d.]+),\d+L\1,/);
  assert.equal(count(d, /M/g), 1, 'ohne Lücke ein Pfad');
  assert.equal(count(svg, /<rect [^>]*fill="var\(--(deep|light|rem|awake)\)"/g), 5);
  for (const stage of ['Wach', 'REM', 'Leicht', 'Tief']) assert.match(svg, new RegExp(`>${stage}<`));
  // Lücke in den Daten → neuer Pfadanfang
  const gap = C.hypnogram([[0, 30, 1], [60, 90, 0]], 0, String);
  assert.equal(count(gap.match(/class="hstep" d="([^"]+)"/)[1], /M/g), 2);
});

const ZONES = [1, 2, 3, 4, 5].map((zone, i) => ({ zone, lo: [120, 134, 147, 161, 174][i], hi: [134, 147, 161, 174, 188][i] }));
const COLORS = ['var(--z1)', 'var(--z2)', 'var(--z3)', 'var(--z4)', 'var(--z5)'];

test('zonesIn: nur Zonen, die wirklich vorkommen', () => {
  assert.deepEqual(C.zonesIn([[0, 60], [5, 80], [10, 100]], ZONES), []);
  assert.deepEqual(C.zonesIn([[0, 60], [5, 125], [10, 150], [15, 130]], ZONES), [0, 2]);
  assert.deepEqual(C.zonesIn([], ZONES), []);
});

test('hrCurve: Abschnitte in Zonenfarben, Trainings als Bänder mit Symbol, Tooltip-Daten', () => {
  const series = [];
  for (let m = 0; m < 1440; m += 2) series.push([m, m >= 1080 && m < 1140 ? 150 : m >= 600 && m < 620 ? 125 : 62]);
  const svg = C.hrCurve(series, ZONES, COLORS, { acts: [{ from: 1080, to: 1140, label: 'Laufen', icon: '<svg viewBox="0 0 24 24"><path d="M0 0"/></svg>' }] });
  const strokes = new Set([...svg.matchAll(/<polyline [^>]*stroke="([^"]+)"/g)].map((m) => m[1]));
  assert.ok(strokes.has('var(--z1)') && strokes.has('var(--z3)') && strokes.has('var(--muted)'), [...strokes].join(','));
  assert.ok(!strokes.has('var(--z5)'));
  // unter Zone 1 gedämpft
  assert.match(svg, /stroke="var\(--muted\)"[^>]*stroke-opacity=".5"/);
  assert.equal(count(svg, /class="actband"/g), 1);
  assert.match(svg, /<svg x="[\d.]+" y="3" width="14" height="14" class="actic"/);
  assert.match(svg, /data-tip="hr"/);
  const pts = svg.match(/data-pts="([^"]+)"/)[1].split('|');
  assert.ok(pts.length <= 301, String(pts.length));
  assert.equal(pts[0].split(':').length, 5);
  const acts = JSON.parse(svg.match(/data-acts="([^"]+)"/)[1].replace(/&quot;/g, '"'));
  assert.deepEqual(acts, [{ f: 1080, t: 1140, l: 'Laufen' }]);
  assert.match(svg, /class="tipcur" visibility="hidden"/);
  assert.match(svg, /<div class="tip" hidden><\/div>/);
  // Zonen-Grenzen beschriftet
  assert.match(svg, />Z1 120</);
  assert.equal(C.tipBusy(), false);
});

test('sleepWindows: so viele Nächte wie übergeben (Zeitraum), Beschriftung nach every', () => {
  const nights = Array.from({ length: 30 }, (_, k) => ({ bed: -60 + (k % 3) * 10, wake: 420, label: `${k + 1}.` }));
  const svg = C.sleepWindows(nights, (m) => String(m), { every: 7 });
  assert.equal(count(svg, /<rect /g), 30);
  assert.equal(count(svg, /text-anchor="middle">\d+\.</g), 5); // 1., 8., 15., 22., 29.
  assert.match(C.sleepWindows([{ bed: null, wake: null, label: 'x' }], String), /Noch keine Daten/);
});

test('dotStrip: Band als Fläche, Ausreißer farbig, heute größer, nicht verzerrt', () => {
  const nights = [50, 52, 49, 51, 62, 50, 44].map((value, k) => ({ value, status: value > 58 ? 'high' : value < 46 ? 'low' : 'ok', bad: value < 46 }));
  const svg = C.dotStrip({ nights, lo: 46, hi: 56 });
  assert.doesNotMatch(svg, /preserveAspectRatio="none"/);
  assert.match(svg, /<rect [^>]*fill="var\(--band\)"/);
  assert.equal(count(svg, /<circle /g), 7);
  assert.match(svg, /fill="var\(--yellow\)"/); // hoch, aber nicht schlecht
  assert.match(svg, /r="5.2" fill="var\(--bad\)"/); // heute, schlecht
  // Band nimmt höchstens gut die Hälfte der Höhe ein
  const h = Number(svg.match(/<rect [^>]*height="([\d.]+)"/)[1]);
  assert.ok(h <= 34 * 0.6, String(h));
  assert.equal(C.dotStrip({ nights: [{ value: null }], lo: 1, hi: 2 }), '');
});

test('armTips: blockierender touchmove nur am Diagramm, je Diagramm einmal', () => {
  const calls = [];
  const svg = { dataset: {}, addEventListener: (type, fn, opt) => calls.push({ type, opt }) };
  const scope = { querySelectorAll: (sel) => (sel === '.tipwrap svg[data-tip]' ? [svg] : []) };
  C.armTips(scope);
  C.armTips(scope);
  assert.deepEqual(calls, [{ type: 'touchmove', opt: { passive: false } }]);
  assert.equal(svg.dataset.armed, '1');
  C.armTips(null); // ohne Bereich kein Fehler
});

test('P21 Nachtkurve: Puls und HRV auf der Zeitachse des Hypnogramms, Tiefpunkt markiert, Lücken offen', () => {
  const clock = (m) => `${String(Math.floor((((m % 1440) + 1440) % 1440) / 60)).padStart(2, '0')}:00`;
  assert.equal(C.nightCurve({ hr: [], hrv: [] }, clock), '');
  assert.equal(C.nightCurve({ hr: [55, null, null], hrv: [null] }, clock), '', 'ein Punkt reicht nicht');
  const hr = [58, 56, 54, null, 50, 49, 51, 53];
  const hrv = [40, 45, 52, 60, null, 66, 58, 50];
  const svg = C.nightCurve({ hr, hrv, bed: -60, end: 40, low: { min: 27, bpm: 49 } }, clock);
  assert.match(svg, /class="chart nightc"/);
  assert.match(svg, /data-tip="night"/);
  assert.match(svg, /class="nc-low"/);
  assert.match(svg, /Tief 49 · 23:00/);
  // Lücke bei null: Pfad beginnt neu (zwei M im Puls-Pfad)
  const hrPath = svg.match(/<path class="draw"[^>]*d="([^"]+)"/)[1];
  assert.equal(count(hrPath, /M/g), 2);
  // gleiche x-Skala wie das Hypnogramm (links 44, rechts 4, Länge der Nacht = end)
  const hyp = C.hypnogram([[0, 40, 1]], -60, clock);
  const xs = (s) => [...s.matchAll(/<line x1="([\d.]+)" x2="\1" y1="[\d.]+" y2="[\d.]+" stroke="var\(--grid\)" stroke-dasharray="2 4"/g)].map((m) => m[1]);
  assert.deepEqual(xs(svg), xs(hyp));
  // Tooltip-Daten: Uhrzeit, Puls, HRV (−1 = fehlt)
  const pts = svg.match(/data-pts="([^"]+)"/)[1].split('|').map((p) => p.split(':').map(Number));
  assert.equal(pts.length, 8);
  assert.deepEqual(pts[3].slice(2), [-60 + 17.5, -1, 60].map((v, k) => (k === 0 ? Math.round(v) : v)));
  assert.deepEqual(pts[4].slice(3), [50, -1]);
});

test('P21 Review: Nachtkurve länger als die Schlafphasen – Achse bleibt die des Hypnogramms, Rest fällt weg', () => {
  const clock = (m) => `${String(Math.floor((((m % 1440) + 1440) % 1440) / 60)).padStart(2, '0')}:00`;
  const hr = [58, 56, 54, 52, 50, 49, 51, 53, 55, 57];
  const svg = C.nightCurve({ hr, hrv: [], bed: -60, end: 40 }, clock);
  const pts = svg.match(/data-pts="([^"]+)"/)[1].split('|').map((p) => p.split(':').map(Number));
  assert.equal(pts.length, 8, 'nur Werte innerhalb der Nacht');
  // kein Punkt klebt am rechten Rand: x streng steigend
  pts.slice(1).forEach((p, k) => assert.ok(p[0] > pts[k][0]));
  const hyp = C.hypnogram([[0, 40, 1]], -60, clock);
  const xs = (s) => [...s.matchAll(/<line x1="([\d.]+)" x2="\1" y1="[\d.]+" y2="[\d.]+" stroke="var\(--grid\)" stroke-dasharray="2 4"/g)].map((m) => m[1]);
  assert.deepEqual(xs(svg), xs(hyp));
  // ohne Länge der Nacht: Achse aus der Kurve selbst
  assert.equal(C.nightCurve({ hr, hrv: [], bed: -60 }, clock).match(/data-pts="([^"]+)"/)[1].split('|').length, 10);
});

// P24: Zeiträume 6 M / 1 J / Alles – Wochen- bzw. Monatsmittel
test('P24: weekStart, rangeBucket und bucketMeans', () => {
  assert.equal(C.weekStart('2026-12-03'), '2026-11-30'); // Donnerstag → Montag
  assert.equal(C.weekStart('2026-11-30'), '2026-11-30');
  assert.equal(C.weekStart('2026-12-06'), '2026-11-30'); // Sonntag gehört zur Woche davor
  assert.equal(C.weekStart('2027-01-01'), '2026-12-28'); // über den Jahreswechsel
  assert.deepEqual([7, 30, 90].map((r) => C.rangeBucket(r, r)), [null, null, null]);
  assert.deepEqual([C.rangeBucket(180, 180), C.rangeBucket(365, 365), C.rangeBucket(0, 210), C.rangeBucket(0, 401)], ['week', 'week', 'week', 'month']);
  // erst wenige Wochen Daten: auch bei 6 M / 1 J / Alles einzelne Tage
  assert.deepEqual([C.rangeBucket(180, 60), C.rangeBucket(365, 90), C.rangeBucket(0, 45), C.rangeBucket(0, 91)], [null, null, null, 'week']);
  const day = (date, v, w = null) => ({ date, v, w });
  const rows = [day('2026-11-28', 10), day('2026-11-29', 20, 1), day('2026-11-30', 30), day('2026-12-01', null), day('2026-12-02', 50, 3)];
  const weeks = C.bucketMeans(rows, 'week', { v: (x) => x.v, w: (x) => x.w });
  assert.deepEqual(weeks.map((b) => [b.key, b.from, b.to, b.n]), [['2026-11-23', '2026-11-28', '2026-11-29', 2], ['2026-11-30', '2026-11-30', '2026-12-02', 3]]);
  assert.deepEqual(weeks.map((b) => b.values), [{ v: 15, w: 1 }, { v: 40, w: 3 }]); // Lücken zählen nicht mit
  assert.equal(weeks[1].last.date, '2026-12-02');
  const months = C.bucketMeans(rows, 'month', { v: (x) => x.v, w: (x) => x.w });
  assert.deepEqual(months.map((b) => [b.key, b.values.v, b.values.w]), [['2026-11', 20, 1], ['2026-12', 50, 3]]);
  // ohne Werte: null statt 0
  assert.deepEqual(C.bucketMeans([day('2026-12-01', null)], 'week', { v: (x) => x.v })[0].values, { v: null });
  assert.deepEqual(C.bucketMeans(null, 'week', {}), []);
});
