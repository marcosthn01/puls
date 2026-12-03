// Tests für den localStorage-Zwischenspeicher (ohne Browser)
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { cachedStorage } from '../app/lscache.js';
import * as E from '../app/engine.js';
import * as Life from '../app/lifestyle.js';
import * as T from '../app/training.js';
import { makeDemoStore } from '../app/demo.js';

/** Speicher-Ersatz, der Lesezugriffe zählt; ``fail`` lässt Lesen/Schreiben scheitern (privater Modus, voll). */
function fakeStorage(init = {}) {
  const data = new Map(Object.entries(init));
  const s = {
    reads: {},
    fail: { get: false, set: false },
    getItem(k) {
      if (s.fail.get) throw new Error('SecurityError');
      s.reads[k] = (s.reads[k] || 0) + 1;
      return data.has(k) ? data.get(k) : null;
    },
    setItem(k, v) {
      if (s.fail.set) throw new Error('QuotaExceededError');
      data.set(k, String(v));
    },
    removeItem(k) {
      data.delete(k);
    },
    raw: data,
  };
  return s;
}

test('Zwischenspeicher: jeder Schlüssel wird nur einmal gelesen, get liefert eigene Kopien', () => {
  const st = fakeStorage({ 'puls.journal': JSON.stringify({ '2026-12-01': { _done: true } }) });
  const ls = cachedStorage(() => st);
  const a = ls.get('puls.journal', {});
  const b = ls.get('puls.journal', {});
  assert.equal(st.reads['puls.journal'], 1);
  assert.deepEqual(a, b);
  assert.notEqual(a, b, 'get: jedes Mal eine eigene Kopie');
  a['2026-12-01'].krank = true; // Ändern ohne set landet nicht im Speicher
  assert.equal(ls.get('puls.journal')['2026-12-01'].krank, undefined);
  // Fehlendes und kaputtes wie bisher: Rückfallwert
  assert.deepEqual(ls.get('fehlt', { x: 1 }), { x: 1 });
  st.raw.set('kaputt', '{nicht json');
  assert.equal(ls.get('kaputt', 7), 7);
  st.raw.set('null', 'null');
  assert.equal(ls.get('null', 3), 3);
});

test('Tagebuch: pro Neuzeichnen höchstens ein Lesezugriff, entpackt wird nur bei Änderungen', () => {
  const st = fakeStorage({ 'puls.journal': JSON.stringify({ '2026-12-01': { _done: true, koffein: true } }) });
  const ls = cachedStorage(() => st);
  let parses = 0;
  const parse = JSON.parse;
  JSON.parse = (...x) => (parses++, parse(...x));
  try {
    // „Heute“ fragt das Tagebuch mehrfach ab (Insights, Infekt, Training, Ernährung …)
    const first = ls.shared('puls.journal', {});
    for (let k = 0; k < 8; k++) assert.equal(ls.shared('puls.journal', {}), first, 'dasselbe Objekt');
    assert.equal(parses, 1);
    assert.equal(st.reads['puls.journal'], 1);
    // Speichern: neuer Stand, wieder genau einmal entpackt
    ls.set('puls.journal', { ...ls.get('puls.journal', {}), '2026-12-02': { _done: true } });
    parses = 0;
    const next = ls.shared('puls.journal', {});
    assert.notEqual(next, first);
    assert.ok(next['2026-12-02']);
    ls.shared('puls.journal', {});
    assert.equal(parses, 1);
    assert.equal(st.reads['puls.journal'], 1, 'nach set nicht erneut aus dem Speicher gelesen');
  } finally {
    JSON.parse = parse;
  }
  ls.del('puls.journal');
  assert.deepEqual(ls.shared('puls.journal', {}), {});
  assert.equal(st.raw.has('puls.journal'), false);
});

test('Zwischenspeicher: anderer Tab oder anderes Modul schreibt vorbei – forget liest neu', () => {
  const st = fakeStorage({ 'puls.look': JSON.stringify('premium') });
  const ls = cachedStorage(() => st);
  assert.equal(ls.get('puls.look'), 'premium');
  st.raw.set('puls.look', JSON.stringify('scifi')); // z. B. Hud.setTheme oder ein anderer Tab
  assert.equal(ls.get('puls.look'), 'premium', 'ohne Hinweis bleibt der gemerkte Wert');
  ls.forget('puls.look');
  assert.equal(ls.get('puls.look'), 'scifi');
  st.raw.set('puls.look', JSON.stringify('premium'));
  ls.forget(); // storage-Ereignis ohne Schlüssel (localStorage.clear): alles neu lesen
  assert.equal(ls.get('puls.look'), 'premium');
});

test('Zwischenspeicher: privater Modus und voller Speicher brechen nichts', () => {
  const st = fakeStorage({ a: '1' });
  const ls = cachedStorage(() => st);
  st.fail.get = true;
  assert.equal(ls.get('a', 0), 0, 'Lesen scheitert: wie leer');
  st.fail.get = false;
  ls.forget('a');
  assert.equal(ls.get('a', 0), 1);
  // Schreiben scheitert: danach gilt, was wirklich gespeichert ist
  st.fail.set = true;
  ls.set('a', 2);
  assert.equal(ls.get('a', 0), 1);
  st.fail.set = false;
  ls.set('a', 3);
  assert.equal(ls.get('a', 0), 3);
  assert.equal(st.raw.get('a'), '3');
  // ganz ohne localStorage (z. B. gesperrt): kein Absturz
  const none = cachedStorage(() => {
    throw new Error('kein Speicher');
  });
  assert.equal(none.get('x', 5), 5);
  none.set('x', 1);
  none.del('x');
});

test('Geteiltes Tagebuch: keine Auswertung verändert es (sonst wäre das Teilen unsicher)', () => {
  const deepFreeze = (o) => {
    if (o && typeof o === 'object' && !Object.isFrozen(o)) {
      Object.freeze(o);
      for (const v of Object.values(o)) deepFreeze(v);
    }
    return o;
  };
  const store = makeDemoStore({ now: new Date('2026-12-03T08:00:00'), days: 120 });
  const j = deepFreeze(structuredClone(store.journal || {}));
  assert.ok(Object.keys(j).length > 10, 'Demo-Tagebuch hat Einträge');
  const m = E.analyze(store, {});
  const i = m.days.length - 1;
  const q = E.journalQuestions([]);
  // Module sind strikt: jede Änderung an einem eingefrorenen Objekt würde hier werfen
  E.buildInsights(m, i, j);
  E.journalImpacts(m, j, q);
  E.journalTrends(j, q, m.days[i].date, 30);
  E.illnessRisk(m, i, { feel: null, journal: j });
  E.nutritionPlan(m, i, {}, j, { partial: true });
  E.coachContext(m, j);
  Life.lifestyleInsights(m, j, []);
  T.trainingPlan(m, i, { labels: {}, feel: null, journal: j });
});
