import assert from 'node:assert/strict';
import { test } from 'node:test';

import { baseMask, fitIllness, illnessEpisodes, LOAD_LIMITS, MASK_AFTER, MASK_BEFORE, RPE_OR, sortedMad, sortedMedian, strainP85, windowBase } from '../app/infekt.js';
import { makeDemoStore } from '../app/demo.js';
import * as E from '../app/engine.js';

// Synthetische Tage: ruhige Werte mit Rauschen; Infekte mit persönlichem Muster
function rng(seed) {
  let s = seed;
  return () => {
    s = (s * 16807) % 2147483647;
    return (s - 1) / 2147483646;
  };
}
function makeDays(n, { episodes = [], alcohol = [], seed = 7, style = 'resp' } = {}) {
  const r = rng(seed);
  const g = () => {
    let u = 0;
    for (let k = 0; k < 6; k++) u += r();
    return (u - 3) / Math.sqrt(0.5);
  };
  const start = new Date('2025-06-01T12:00:00Z');
  const days = [];
  for (let i = 0; i < n; i++) {
    const date = new Date(start.getTime() + i * 864e5).toISOString().slice(0, 10);
    let rhr = 55 + g() * 1.5;
    let lnHrv = Math.log(60) + g() * 0.09;
    let resp = 14 + g() * 0.3;
    for (const o of episodes) {
      const k = i - o; // Tage relativ zum Infektbeginn
      if (k >= -2 && k <= 3) {
        const w = k < 0 ? (3 + k) / 3 : 1;
        if (style === 'resp') {
          resp += 1.2 * w; // bei dieser Person: Atmung reagiert stark, Ruhepuls kaum
          rhr += 0.6 * w;
        } else {
          rhr += 5 * w;
          lnHrv -= 0.2 * w;
        }
      }
    }
    if (alcohol.includes(i)) {
      lnHrv -= 0.18;
      rhr += 3.5;
    }
    days.push({ date, rhr, hrv: Math.exp(lnHrv), resp, skinTemp: null, stats: {}, strain: 8, sleepMin: 450, load: { ratio: 1 } });
  }
  return days;
}
const lab = (days, idx) => ({ pos: idx.map((i) => ({ s: days[i].date, src: 'user' })) });

test('Lernt das persönliche Muster: Atmung statt Ruhepuls – und warnt dadurch früher', () => {
  const eps = [80, 150, 220, 290];
  const days = makeDays(300, { episodes: eps, style: 'resp' });
  const known = fitIllness(days, lab(days, eps.slice(0, 3)));
  const naive = fitIllness(days, {});
  assert.ok(known.model.mu.resp.post > known.model.mu.resp.prior, 'Atmung zählt bei dieser Person mehr');
  assert.ok(known.model.mu.rhr.post < known.model.mu.rhr.prior, 'Ruhepuls zählt weniger');
  // Vor dem 4. Infekt (nicht gelernt): mit gelerntem Muster höhere Wahrscheinlichkeit
  const pre = 289;
  assert.ok(known.days[pre].p > naive.days[pre].p, `${known.days[pre].p} vs ${naive.days[pre].p}`);
  assert.equal(known.model.episodes.length, 3);
  assert.equal(known.model.earliest[0].key, 'resp');
  assert.ok(known.model.rate > 2.5 * 0 && known.model.backtest.n === 3);
});

test('Rückblick: erkennt frühere Infekte ohne sie zu kennen, zählt Fehlalarme, stellt die Schwelle ein', () => {
  const eps = [60, 130, 200, 270];
  const days = makeDays(300, { episodes: eps, style: 'classic', seed: 11 });
  const fit = fitIllness(days, lab(days, eps));
  const bt = fit.model.backtest;
  assert.equal(bt.n, 4);
  assert.ok(bt.hits >= 3, `Treffer ${bt.hits}`);
  assert.ok(bt.lead != null && bt.lead >= 0, `Vorlauf ${bt.lead}`);
  assert.ok(bt.faMonth < 1.5, `Fehlalarme/Monat ${bt.faMonth}`);
  assert.equal(fit.model.tuned, true);
  assert.ok([0.08, 0.1, 0.12, 0.15, 0.2, 0.25, 0.3].includes(fit.model.threshold));
  // Muster-Vergleich: am Tag vor dem letzten Infekt ähnelt es einem früheren
  const m = fit.days[269].match;
  assert.ok(m && eps.slice(0, 3).map((i) => days[i].date).includes(m.date), JSON.stringify(m));
});

test('Alkohol wird herausgerechnet: weniger Fehlalarme nach einem Abend mit Wein', () => {
  const alcohol = [];
  for (let i = 40; i < 300; i += 9) alcohol.push(i);
  const days = makeDays(300, { alcohol, seed: 5 });
  const conf = Object.fromEntries(alcohol.map((i) => [days[i - 1].date, { a: 2 }]));
  const without = fitIllness(days, {});
  const withConf = fitIllness(days, { conf });
  const avg = (fit) => alcohol.reduce((s, i) => s + fit.days[i].p, 0) / alcohol.length;
  assert.ok(avg(withConf) < avg(without) * 0.6, `${avg(withConf)} vs ${avg(without)}`);
  // Persönliche Wirkung gelernt (viele Abende): HRV-Effekt stärker als die Studien-Annahme
  assert.ok(withConf.model.confEffect.alkohol.hrv.n >= 20);
  assert.ok(withConf.days[alcohol[5]].confounders.some((c) => c.key === 'alkohol'));
});

test('Fragen zum Lernen: auffällige Phase ohne Label → Frage; „Nein“ → keine Frage mehr', () => {
  const days = makeDays(200, { episodes: [150], style: 'classic', seed: 3 });
  const open = fitIllness(days, {});
  const c = open.model.candidates.find((x) => Math.abs(new Date(x.date) - new Date(days[150].date)) <= 4 * 864e5);
  assert.ok(c, JSON.stringify(open.model.candidates));
  const answered = fitIllness(days, { neg: [c.date] });
  assert.ok(!answered.model.candidates.some((x) => x.date === c.date));
  const confirmed = fitIllness(days, { pos: [{ s: c.date }] });
  assert.ok(!confirmed.model.candidates.some((x) => x.date === c.date));
  assert.ok(confirmed.model.rate > open.model.rate, 'Basisrate lernt mit');
});

test('Zu wenig Daten: keine Wahrscheinlichkeit, keine Warnung', () => {
  const days = makeDays(8);
  const fit = fitIllness(days, {});
  assert.ok(fit.days.every((d) => d.p == null && d.level === 0 && d.calibrating));
});

test('Krank-Einträge aus dem Kalender zählen als gelernte Infekte (überlappende zusammengefasst)', () => {
  const eps = [120, 200];
  const days = makeDays(260, { episodes: eps, style: 'classic', seed: 9 });
  const fit = fitIllness(days, {
    cal: [{ s: days[120].date, e: days[123].date }, { s: days[200].date, e: days[204].date }],
    pos: [{ s: days[121].date, src: 'feel' }], // doppelt: gleicher Infekt, schon im Kalender
  });
  assert.equal(fit.model.episodes.length, 2);
  assert.ok(fit.model.episodes.every((e) => e.src === 'kalender'));
  assert.equal(fit.model.tuned, true);
});

test('Basis-Maske: Infekt −3 bis Ende +5, ab Stufe „erhöht“, laufender Infekt bis heute', () => {
  const days = makeDays(60);
  const eps = illnessEpisodes(days, { pos: [{ s: days[20].date, e: days[24].date }, { s: days[40].date }] });
  assert.deepEqual(eps.map((e) => [e.o, e.end]), [[20, 24], [40, 43]]); // ohne Ende: Beginn + 3 Tage
  const mask = baseMask(days, { pos: [{ s: days[20].date, e: days[24].date }] });
  for (let k = 0; k < 60; k++) assert.equal(mask[k], k >= 20 - MASK_BEFORE && k <= 24 + MASK_AFTER ? 1 : 0, `Tag ${k}`);
  // Stufen aus dem Modell: ab 2 maskiert, 1 nicht
  const levels = Array(60).fill(0);
  levels[50] = 2;
  levels[51] = 1;
  const m2 = baseMask(days, {}, { levels });
  assert.deepEqual([m2[49], m2[50], m2[51]], [0, 1, 0]);
  assert.equal(baseMask(days, {}, { levels, minLevel: 3 })[50], 0);
  // am Rand: Infekt läuft noch (Ende in der Zukunft) → bis zum letzten Tag maskiert
  const open = illnessEpisodes(days, { cal: [{ s: days[57].date, e: E.addDays(days[59].date, 6) }] });
  assert.deepEqual([open[0].o, open[0].end], [57, 59]);
  const mo = baseMask(days, { cal: [{ s: days[57].date, e: E.addDays(days[59].date, 6) }] });
  assert.ok(mo[54] && mo[59] && !mo[53]);
  // Label vor dem ersten Tag: zählt nicht
  assert.equal(illnessEpisodes(days, { pos: [{ s: '2020-01-01' }] }).length, 0);
});

test('Recovery und Infekt-Modell nutzen dieselbe Maske', () => {
  const store = makeDemoStore({ now: new Date('2026-12-02T08:00:00'), days: 120 });
  const pos = Object.entries(store.journal).filter(([, e]) => e.krank).map(([s]) => ({ s, src: 'journal' }));
  const illness = { pos, neg: [], conf: {} };
  const m = E.analyze({ ...store, illness }, {});
  const mask = baseMask(m.days, illness, { levels: m.days.map((d) => d.ill.level) });
  assert.ok(mask.some(Boolean));
  m.days.forEach((d, i) => assert.equal(d.masked, !!mask[i], d.date));
  // die Recovery-Basis (Median der letzten 30 gültigen Nächte) überspringt maskierte Nächte
  const ep = m.illness.episodes[0];
  const k = m.index[ep.e] + 6;
  const ln = [];
  for (let j = k - 1; j >= k - 60 && ln.length < 30; j--) if (!mask[j] && m.days[j].hrv > 0) ln.push(Math.log(m.days[j].hrv));
  ln.sort((a, b) => a - b);
  const med = ln.length % 2 ? ln[(ln.length - 1) / 2] : (ln[ln.length / 2 - 1] + ln[ln.length / 2]) / 2;
  assert.ok(Math.abs(m.days[k].base.hrv.mean - med) < 1e-9);
  assert.equal(m.days[k].base.hrv.n, ln.length);
});

test('P17 Lastspitze im Infekt-Modell nutzt das neue Verhältnis (nur Training, EWMA)', () => {
  // dieselben Grenzen wie die Trainingslast der Engine
  assert.equal(LOAD_LIMITS.high, E.LOAD.tiers[2]);
  assert.equal(LOAD_LIMITS.spike, E.LOAD.spike);
  const days = makeDays(120, { seed: 5 });
  days[100].load = { ratio: 1.6 };
  days[101].load = { ratio: 1.4 };
  const fit = fitIllness(days, {});
  const mod = (i) => fit.days[i].modifiers.find((x) => x.key === 'load');
  assert.equal(mod(100)?.or, 1.8);
  assert.equal(mod(101)?.or, 1.3);
  assert.equal(mod(99), undefined);
  assert.ok(fit.days[100].p > fit.days[99].p * 1.3 || fit.days[100].p > fit.days[102].p);
  // in der Engine: das Verhältnis der Infekt-Rechnung ist die Trainingslast (akut von gestern gegen chronisch von vor 7 Tagen)
  const m = E.analyze(makeDemoStore({ now: new Date('2026-12-02T08:00:00'), days: 120 }), {});
  const n = m.days.length - 1;
  const ew = (k, key) => E.ewVal(m.days[k].ew, key);
  assert.ok(Math.abs(m.days[n].load.ratio - ew(n - 1, 'a') / ew(n - 8, 'c')) < 1e-12);
});

test('P17-Review: Auslöser „Lastspitze im Training“ heißt wie überall Trainingslast über 1,5', () => {
  const eps = [80, 150, 220];
  const days = makeDays(260, { episodes: eps, style: 'rhr' });
  days[76].load = { ratio: 1.4 }; // vor dem 1. Infekt nur „mehr als gewohnt“
  days[146].load = { ratio: 1.6 }; // vor dem 2. Infekt eine Lastspitze
  const fit = fitIllness(days, lab(days, eps));
  const tr = fit.model.triggers.find((x) => x.key === 'load');
  assert.equal(tr.of, 3);
  assert.equal(tr.yes, 1);
});

test('P19 Anstrengung über dem Puls (3 Einheiten): schwaches Signal fürs Infekt-Modell – nicht nach Alkohol', () => {
  const days = makeDays(120, { seed: 9 });
  const drift = { n: 3, delta: 2, items: [] };
  days[100].rpeDrift = drift;
  days[110].rpeDrift = drift;
  const conf = { [days[109].date]: { a: 3 } }; // Abend davor mit Alkohol
  const fit = fitIllness(days, { conf });
  const mod = (i) => fit.days[i].modifiers.find((x) => x.key === 'rpe');
  assert.equal(mod(100)?.or, RPE_OR);
  assert.match(mod(100).text, /härter an, als dein Puls zeigt/);
  assert.equal(mod(99), undefined);
  assert.equal(mod(110), undefined, 'nach Alkohol kein Signal');
  // schwach: kleiner als Schlafmangel und Lastspitze, hebt die Stufe allein nicht an
  assert.ok(RPE_OR > 1 && RPE_OR < 1.3);
  const plain = fitIllness(makeDays(120, { seed: 9 }), { conf });
  assert.ok(fit.days[100].p > plain.days[100].p);
  assert.ok(fit.days[100].p < plain.days[100].p * RPE_OR + 1e-12);
  assert.equal(fit.days[100].level, plain.days[100].level);
  // in der Engine: ohne Angaben nie
  const m = E.analyze(makeDemoStore({ now: new Date('2026-12-02T08:00:00'), days: 120 }), {});
  assert.ok(m.days.every((x) => !x.ill?.modifiers?.some((y) => y.key === 'rpe')));
});

test('P21 Nachtpuls-Tief: optionales Signal – ohne Kurve unverändert, neben dem Ruhepuls zählt es nur halb', () => {
  const eps = [80, 150, 220];
  const plain = makeDays(240, { episodes: eps, style: 'rhr' });
  const withLo = plain.map((d, i) => ({ ...d, hrLo: d.rhr - 7 + (((i * 7) % 5) - 2) * 0.3 }));
  const noRhr = withLo.map((d) => ({ ...d, rhr: null }));
  const a = fitIllness(plain, lab(plain, eps.slice(0, 2)));
  const b = fitIllness(withLo, lab(withLo, eps.slice(0, 2)));
  const c = fitIllness(noRhr, lab(noRhr, eps.slice(0, 2)));
  // ohne Puls-Kurve der Nacht: Signal nicht vorhanden, nichts gelernt
  assert.equal(a.model.mu.hrlo.has, false);
  assert.equal(a.model.mu.hrlo.post, a.model.mu.hrlo.prior);
  assert.ok(a.days.every((d) => !d.signals.some((s) => s.key === 'hrlo')));
  // mit Kurve: zusätzliches Zeichen am Infektbeginn, mit eigenem Satz
  assert.equal(b.model.mu.hrlo.has, true);
  assert.ok(b.days[220].p > a.days[220].p);
  const lo = b.days[220].signals.find((s) => s.key === 'hrlo');
  assert.match(lo.text, /^Nachtpuls-Tief \+\d+ bpm über deinem Normalwert$/);
  // neben dem Ruhepuls nur halb so stark wie ohne ihn (eng verwandt – nicht doppelt zählen)
  const full = c.days[220].signals.find((s) => s.key === 'hrlo');
  assert.ok(Math.abs(lo.llr - full.llr / 2) < 1e-9, `${lo.llr} vs ${full.llr}`);
});

test('P21 Review: Alkohol wird auch beim Nachtpuls-Tief herausgerechnet (wie beim Ruhepuls)', () => {
  const alcohol = [];
  for (let i = 40; i < 300; i += 9) alcohol.push(i);
  const days = makeDays(300, { alcohol, seed: 5 }).map((d, i) => ({ ...d, hrLo: d.rhr - 7 + (((i * 7) % 5) - 2) * 0.3 }));
  const conf = Object.fromEntries(alcohol.map((i) => [days[i - 1].date, { a: 2 }]));
  const fit = fitIllness(days, { conf });
  assert.ok(fit.model.confEffect.alkohol.hrlo.prior > 0, 'Studienwert wie beim Ruhepuls');
  assert.ok(fit.model.confEffect.alkohol.hrlo.n >= 20);
  // nach Alkohol kein Nachtpuls-Tief als Infekt-Zeichen
  const flagged = alcohol.filter((i) => fit.days[i].signals.some((s) => s.key === 'hrlo')).length;
  assert.ok(flagged <= alcohol.length * 0.1, `${flagged} von ${alcohol.length}`);
});

// ---------------------------------------------------------------- P25: schneller rechnen, gleiche Ergebnisse

// So rechnete fitIllness bis 5.33: je Tag das Fenster neu sammeln und zweimal sortieren
const naiveMedian = (a) => {
  const s = [...a].sort((x, y) => x - y);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
function naiveBase(values, excluded) {
  return values.map((v, i) => {
    if (v == null) return null;
    const hist = [];
    for (let k = Math.max(0, i - 60); k <= i - 3; k++) if (!excluded[k] && values[k] != null) hist.push(values[k]);
    if (hist.length < 10) return null;
    const med = naiveMedian(hist);
    return { med, mad: naiveMedian(hist.map((x) => Math.abs(x - med))) };
  });
}
function naiveP85(strains) {
  return strains.map((_, i) => {
    const hist = strains.slice(Math.max(0, i - 61), Math.max(0, i - 1)).filter((x) => typeof x === 'number');
    return hist.length >= 14 ? [...hist].sort((a, b) => a - b)[Math.floor(hist.length * 0.85)] : null;
  });
}

test('P25 Gleitende Fenster: Median, MAD und 85-%-Wert genau wie mit Sortieren je Tag', () => {
  const r = rng(11);
  for (let run = 0; run < 25; run++) {
    const n = 40 + Math.floor(r() * 300);
    // viele gleiche Werte (gerundet), Lücken und ausgeschlossene Tage
    const step = [1, 0.5, 0.1, 0.01][run % 4];
    const values = Array.from({ length: n }, () => (r() < 0.12 ? null : Math.round((50 + (r() - 0.5) * 12) / step) * step));
    const excluded = Uint8Array.from({ length: n }, () => (r() < 0.1 ? 1 : 0));
    assert.deepEqual(windowBase(values, excluded), naiveBase(values, excluded));
    const strains = values.map((v) => (v == null ? null : v / 4));
    assert.deepEqual(strainP85(strains), naiveP85(strains));
  }
  // Kleine Felder direkt
  for (const a of [[1], [1, 2], [3, 1, 2], [5, 5, 5, 1], [1, 2, 9, 10], [-2, 0, 0, 7, 7, 7]]) {
    const s = [...a].sort((x, y) => x - y);
    const med = sortedMedian(s);
    assert.equal(med, naiveMedian(a));
    assert.equal(sortedMad(s, med), naiveMedian(a.map((x) => Math.abs(x - med))));
  }
});

test('P25 fitIllness: gleiche Eingaben → gemerktes Ergebnis; andere Werte oder Angaben → neu gerechnet', () => {
  const eps = [80, 150, 220];
  const days = makeDays(260, { episodes: eps });
  const a = fitIllness(days, lab(days, eps));
  assert.equal(fitIllness(days.map((d) => ({ ...d })), lab(days, eps)), a); // neue Objekte, gleiche Werte
  const b = fitIllness(days, lab(days, eps.slice(0, 2)));
  assert.notEqual(b, a);
  assert.notDeepEqual(b.model.episodes, a.model.episodes);
  const changed = days.map((d, i) => (i === 200 ? { ...d, rhr: d.rhr + 9 } : d));
  const c = fitIllness(changed, lab(days, eps.slice(0, 2)));
  assert.notEqual(c, b);
  assert.notEqual(c.days[200].p, b.days[200].p);
  // Ergebnis wie ohne Merken (frisch gerechnet, nachdem etwas anderes dazwischen lag)
  fitIllness(days, {});
  assert.deepEqual(fitIllness(changed, lab(days, eps.slice(0, 2))), c);
});
