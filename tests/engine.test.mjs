// Tests der Auswertung: node --test tests/
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { decryptBox, isBox, openBox } from '../app/crypto.js';
import { makeDemoStore } from '../app/demo.js';
import * as E from '../app/engine.js';
import { GARMIN_SCORE_TEXT, garminScoresIn, withLegacyScores } from './garmin_guard.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const NOW = new Date('2026-11-09T21:00:00');
const store = makeDemoStore({ now: NOW });
const model = E.analyze(store, {});
const last = model.days.length - 1;

test('Strain-Skala ist monoton, begrenzt und umkehrbar', () => {
  let prev = -1;
  for (const t of [0, 10, 50, 100, 200, 400, 800, 5000]) {
    const s = E.strainFromTrimp(t);
    assert.ok(s <= 21 && (s > prev || s === 21));
    prev = s;
    if (s < 21) assert.ok(Math.abs(E.trimpFromStrain(s) - t) < 1e-6);
  }
  assert.equal(E.trimpWeight(0.1, 'male'), 0);
  assert.ok(E.trimpWeight(0.9, 'male') > E.trimpWeight(0.6, 'male'));
});

test('Pulszonen nach Herzfrequenzreserve', () => {
  const z = E.hrZones(50, 190);
  assert.deepEqual(z[0], { zone: 1, lo: 120, hi: 134 });
  assert.equal(z[4].hi, 190);
});

test('Recovery liegt im gültigen Bereich und streut realistisch', () => {
  const recs = model.days.map((d) => d.recovery).filter((v) => v != null);
  assert.ok(recs.length >= 85);
  assert.ok(recs.every((r) => r >= 1 && r <= 99));
  const avg = E.mean(recs);
  assert.ok(avg > 45 && avg < 75, `Schnitt ${avg}`);
  for (const zone of ['green', 'yellow', 'red']) assert.ok(model.days.some((d) => d.zone === zone), zone);
});

test('Erkältung in den Demo-Daten wird als Warnsignal erkannt', () => {
  const sick = model.days[last - 36];
  assert.ok(sick.alarm, 'alarm');
  assert.equal(sick.zone, 'red');
  assert.ok(sick.target.high <= 9);
  assert.equal(E.buildInsights(model, last - 36)[0].tone, 'bad');
});

test('Harte Tage haben mehr Strain als Ruhetage', () => {
  const rest = model.days.filter((d) => !d.acts.length && d.strain != null).map((d) => d.strain);
  const hard = model.days.filter((d) => d.acts.some((a) => a.name === 'Lange Radtour')).map((d) => d.strain);
  assert.ok(E.mean(hard) > E.mean(rest) + 4);
  assert.ok(E.mean(rest) > 3 && E.mean(rest) < 10);
});

test('Schlafbedarf schaukelt sich nicht auf', () => {
  for (const d of model.days) {
    assert.ok(d.need.total >= d.need.base && d.need.total <= d.need.base + 60 + 44 + 15, d.date);
  }
});

test('Zielbelastung folgt der Recovery', () => {
  const g = model.days.filter((d) => d.zone === 'green' && !d.target.notes.length);
  const r = model.days.filter((d) => d.zone === 'red' && !d.target.notes.length);
  assert.ok(E.mean(g.map((d) => d.target.low)) > E.mean(r.map((d) => d.target.low)) + 4);
});

test('Coach, Erkenntnisse und Schlafenszeit für heute', () => {
  const coach = E.buildCoach(model, last);
  assert.ok(['green', 'yellow', 'red'].includes(coach.state));
  assert.match(coach.plan, /bpm|Krafttraining/);
  const plan = E.bedtimePlan(model, last);
  assert.equal(plan.options.length, 3);
  assert.ok(plan.options[0].bed < plan.options[1].bed && plan.options[1].bed < plan.options[2].bed);
  const bed = ((plan.options[0].bed % 1440) + 1440) % 1440;
  assert.ok(bed > 19 * 60 || bed < 60, `Schlafenszeit ${E.fmtClock(bed)}`);
  for (const x of E.buildInsights(model, last)) assert.ok(x.title && x.text && ['good', 'info', 'warn', 'bad'].includes(x.tone));
});

test('Einflüsse finden das eingebaute Wochenend-Muster', () => {
  assert.ok(model.influences.ready);
  const weekend = model.influences.items.find((x) => x.id === 'weekend');
  assert.ok(weekend && weekend.diff < 0);
});

test('Tag ohne Schlafdaten: keine Recovery, Coach erklärt warum', () => {
  const copy = structuredClone(store);
  const lastKey = Object.keys(copy.days).sort().pop();
  delete copy.days[lastKey].sleep;
  delete copy.days[lastKey].hrv;
  const m = E.analyze(copy, {});
  const d = m.days[m.days.length - 1];
  assert.equal(d.recovery, null);
  assert.equal(E.buildCoach(m, m.days.length - 1).state, 'nodata');
  assert.ok(d.strain != null);
});

test('Wenige Tage: HRV lernt noch (kein Garmin-Normalband), Recovery nur aus Schlaf', () => {
  const keys = Object.keys(store.days).sort().slice(0, 7);
  // auch wenn ältere Daten noch Garmins HRV-Band enthalten: Puls nutzt es nicht
  const small = { ...store, days: Object.fromEntries(keys.map((k) => [k, { ...store.days[k], hrv: { ...store.days[k].hrv, low: 49, high: 66, status: 'BALANCED' } }])) };
  const m = E.analyze(small, {});
  for (const d of m.days.slice(0, 5)) {
    assert.equal(d.base.hrv, null);
    assert.ok(!d.comps.some((c) => c.key === 'hrv'));
    assert.ok(d.recovery != null && d.recoveryPartial);
  }
  assert.match(E.coachContext(m, {}, 2), /HRV \d+ ms zählt noch nicht: Puls lernt die eigene Basis \(2 von 5 Nächten\)/);
  assert.equal(m.days[5].base.hrv.src, 'own'); // ab 5 eigenen Nächten zählt die HRV
  assert.doesNotMatch(E.coachContext(m, {}, 5), /zählt noch nicht/);
  assert.ok(m.days[5].comps.some((c) => c.key === 'hrv') && !m.days[5].recoveryPartial);
  assert.ok(m.days[0].base.calibrating);
  assert.equal(m.influences.ready, false);
});

test('Einstellungen überschreiben Automatik', () => {
  const m = E.analyze(store, { maxHr: 200, sleepNeed: 450, sport: 'laufen', wakeTime: '06:00' });
  assert.equal(m.settings.maxHr, 200);
  assert.equal(m.days[5].need.base, 450);
  assert.equal(E.bedtimePlan(m, m.days.length - 1).wake, 360);
  assert.equal(E.analyze({ days: {} }).empty, true);
});

test('Python-Verschlüsselung lässt sich in der App öffnen', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'puls-'));
  const plain = join(dir, 'store.json');
  writeFileSync(plain, JSON.stringify({ hallo: 'Grüße', n: [1, 2, 3] }));
  const py = process.env.PYTHON || 'python3';
  const out = execFileSync(py, ['-c', `
import json, sys
sys.path.insert(0, ${JSON.stringify(join(here, '..', 'sync'))})
from crypto_box import encrypt_json
print(json.dumps(encrypt_json(json.load(open(sys.argv[1])), "test-passwort-123", iterations=1000)))
`, plain]).toString();
  const box = JSON.parse(out);
  const { data, cache } = await openBox(box, 'test-passwort-123', null);
  assert.deepEqual(data, { hallo: 'Grüße', n: [1, 2, 3] });
  const again = await openBox(box, null, cache); // mit gespeichertem Schlüssel, ohne Passwort
  assert.deepEqual(again.data, data);
  await assert.rejects(openBox(box, 'falsch-falsch', null), /WRONG_PASSPHRASE/);
  await assert.rejects(openBox(box, null, null), /NEED_PASSPHRASE/);
});

test('Körper-Check: normale Tage grün, Erkältung auffällig', () => {
  const normal = E.vitals(model, last);
  assert.ok(normal.items.find((x) => x.key === 'hrv'));
  const sickIdx = model.days.findIndex((d) => d.alarm);
  const sick = E.vitals(model, sickIdx);
  assert.ok(sick.outside >= 2, `auffällig: ${sick.outside}`);
  assert.ok(sick.items.find((x) => x.key === 'rhr').bad);
});

test('Statistiken vergleichen mit dem 30-Tage-Schnitt', () => {
  const rows = E.keyStats(model, last - 1);
  const hrv = rows.find((r) => r.key === 'hrv');
  assert.ok(hrv.base > 30 && hrv.base < 90);
  assert.ok(['up', 'down', 'flat'].includes(hrv.trend));
  const partial = E.keyStats(model, last, { partial: true });
  assert.equal(partial.find((r) => r.key === 'steps').trend, null);
});

test('Morgen-Check: Alkohol senkt in den Demo-Daten die Recovery', () => {
  const imp = E.journalImpacts(model, store.journal);
  const alk = imp.find((x) => x.id === 'alkohol');
  assert.ok(alk && !alk.pending && alk.diff < -10, JSON.stringify(alk));
  assert.deepEqual(E.journalImpacts(model, {}), []);
  const yesterday = E.addDays(model.days[last].date, -1);
  const j = { ...store.journal, [yesterday]: { _done: true, alkohol: true } };
  const ins = E.buildInsights(model, last, j);
  assert.ok(ins.some((x) => x.title === 'Alkohol gestern'));
});

test('Wochenbericht liefert Urteil und Stichpunkte', () => {
  const w = E.weeklyAssessment(model, last);
  assert.ok(['Optimal', 'Ausgewogen', 'Überlastet', 'Erholung nötig', 'Erholungswoche'].includes(w.verdict.label));
  assert.ok(w.bullets.length >= 2);
  assert.equal(w.current.n, 7);
});

test('Puls-Alter: plausibel und mit Begründung', () => {
  const a = E.healthAge(model);
  assert.ok(a && a.items.length >= 5);
  assert.ok(Math.abs(a.pulsAge - a.age) <= 15);
  assert.equal(Math.round((a.age + a.items.reduce((t, x) => t + x.years, 0)) * 10) / 10, a.pulsAge);
  assert.equal(E.healthAge({ ...model, settings: { ...model.settings, birthYear: null } }), null);
});

test('Stress-Zusammenfassung und Tagesverlauf aus den Daten', () => {
  const s = E.stressSummary(model.days[last - 1]);
  assert.ok(s.minutes && s.series.length > 50);
  assert.equal(s.battery, undefined); // Garmins Body Battery nutzt Puls bewusst nicht
  assert.equal(E.stressSummary(model.days[0]).series, null);
});

test('Coach-Kontext enthält alle wichtigen Abschnitte und bleibt kompakt', () => {
  const ctx = E.coachContext(model, store.journal);
  for (const s of ['## Heute', 'Recovery', 'Ziel-Strain', 'Pulszonen', '## Woche', '## Letzte 14 Tage', '30-Tage-Schnitt']) assert.ok(ctx.includes(s), s);
  assert.ok(ctx.length < 12000, `zu lang: ${ctx.length}`);
  const dd = E.dayDetails(model, model.days[last - 1].date, store.journal);
  assert.ok(dd.sleep && dd.components.length);
  assert.ok(E.dayDetails(model, '1999-01-01').error);
  assert.equal(E.daysTable(model, model.days[last - 6].date, model.days[last].date).length, 7);
});

test('Walking-Pad: Schritte werden ohne Doppelzählung addiert', () => {
  const d = model.days.find((x) => x.pad);
  assert.ok(d, 'Demo hat Walking-Pad-Tage');
  const raw = store.days[d.date];
  assert.equal(d.stats.steps, raw.stats.steps + raw.pad.add);
  assert.equal(d.stats.watchSteps, raw.stats.steps);
  assert.equal(d.stats.padSteps, raw.pad.add);
  assert.equal(d.pad.total, raw.pad.total);
  const det = E.dayDetails(model, d.date);
  assert.match(det.walkingPad.sessions[0], /^14:00–14:45: \d+ Schritte$/);
  assert.match(E.coachContext({ ...model, days: [...model.days.slice(0, d.i + 1)] }, {}), /vom Walking-Pad/);
  // Uhr hat alles gezählt: Schritte bleiben wie gemessen
  const copy = structuredClone(store);
  copy.days[d.date].pad.add = 0;
  const m = E.analyze(copy, {});
  assert.equal(m.days[d.i].stats.steps, raw.stats.steps);
  assert.ok(m.days[d.i].pad);
  // nur Walking-Pad, keine Uhr-Daten an dem Tag
  const only = E.analyze({ days: { '2026-11-09': { pad: { samples: [[0, 60, 500]], total: 500 } } } }, {});
  assert.equal(only.days[0].stats.steps, 500);
});

test('Ernährung: Ziele folgen Gewicht, Ziel und Belastung', () => {
  assert.deepEqual(E.nutritionPlan(model, last, {}), { missing: 'weight' });
  const base = E.nutritionPlan(model, last, { weight: 80, height: 180 });
  assert.ok(base.kcal > 1800 && base.kcal < 4500, base.kcal);
  assert.equal(base.protein, 110); // 1,4 g/kg
  assert.ok(Math.abs(base.protein * 4 + base.carbs * 4 + base.fat * 9 - base.kcal) <= 50);
  assert.ok(base.fat >= 0.8 * 80 - 5);
  const cut = E.nutritionPlan(model, last, { weight: 80, height: 180, goal: 'abnehmen' });
  const bulk = E.nutritionPlan(model, last, { weight: 80, height: 180, goal: 'muskeln' });
  assert.ok(cut.kcal < base.kcal && base.kcal < bulk.kcal);
  assert.equal(cut.protein, 160);
  assert.ok(cut.kcal >= cut.bmr * 1.1 - 50, 'nie unter Grundumsatz');
  // Bezugsgewicht bei Übergewicht
  assert.ok(E.nutritionPlan(model, last, { weight: 130, height: 175, goal: 'abnehmen' }).refKg < 80);
  // harter Tag braucht mehr Kohlenhydrate als Ruhetag
  const idx = model.days.map((d, k) => k).filter((k) => k > 40 && model.days[k].strain != null);
  const hard = idx.reduce((a, b) => (model.days[b].strain > model.days[a].strain ? b : a));
  const easy = idx.reduce((a, b) => (model.days[b].strain < model.days[a].strain ? b : a));
  const h = E.nutritionPlan(model, hard, { weight: 80 }, {}, { partial: false });
  const e = E.nutritionPlan(model, easy, { weight: 80 }, {}, { partial: false });
  assert.ok(h.carbs > e.carbs, `${h.carbs} > ${e.carbs}`);
  // Garmin-Gewicht als Ersatz
  assert.ok(!E.nutritionPlan({ ...model, profile: { weight: 75 } }, last, {}).missing);
  assert.match(base.caffeineCut, /^\d\d:\d\d$/);
});

test('Gesundheits-Check: Trends gegen die eigene Basis, Erkältung fällt auf', () => {
  const ok = E.healthTrends(model, last);
  assert.ok(ok.ready);
  for (const key of ['rhr', 'hrv', 'resp', 'sleep']) assert.ok(ok.items.find((x) => x.key === key), key);
  const cold = E.healthTrends(model, last - 34);
  assert.ok(cold.flags.length >= 1, JSON.stringify(cold.flags));
  assert.notEqual(cold.verdict, 'gut');
  // stark erhöhter Ruhepuls über eine Woche → Arzt
  const copy = structuredClone(store);
  const keys = Object.keys(copy.days).sort().slice(-7);
  for (const k of keys) {
    if (copy.days[k].sleep) copy.days[k].sleep.rhr = (copy.days[k].sleep.rhr || 52) + 12;
    if (copy.days[k].stats) copy.days[k].stats.rhr = (copy.days[k].stats.rhr || 52) + 12;
    if (copy.days[k].hr) copy.days[k].hr.rhr = (copy.days[k].hr.rhr || 52) + 12;
  }
  const sick = E.healthTrends(E.analyze(copy, {}));
  assert.equal(sick.verdict, 'arzt');
  assert.equal(sick.flags[0].key, 'rhr');
  // wenige Tage: noch keine Basis
  const small = { ...store, days: Object.fromEntries(Object.keys(store.days).sort().slice(-10).map((k) => [k, store.days[k]])) };
  assert.equal(E.healthTrends(E.analyze(small, {})).ready, false);
});

test('Coach-Kontext enthält Profil, Ernährung und Gesundheits-Check', () => {
  const ctx = E.coachContext(model, store.journal, last, { weight: 80, height: 180, goal: 'muskeln', health: 'Betablocker' });
  for (const s of ['Ziel: Muskeln aufbauen', '## Gesundheits-Check', '## Ernährung heute', '<nutzerangaben>', 'Betablocker']) assert.ok(ctx.includes(s), s);
  assert.ok(ctx.length < 12000);
  assert.match(E.coachContext(model, store.journal), /Gewicht fehlt/);
});

test('Neue Funktionen: Tempo des Alterns, Monatsbericht, Rückblick, Ziele, Stress, Gewohnheiten', () => {
  const pace = E.paceOfAging(model);
  assert.ok(pace && pace.pace >= -1 && pace.pace <= 3, JSON.stringify(pace));
  const keys = E.healthAge(model).items.map((x) => x.key);
  for (const k of ['z13', 'z45', 'strength']) assert.ok(keys.includes(k), k);
  const mon = E.monthlyAssessment(model);
  assert.ok(['Aufwärtstrend', 'Abwärtstrend', 'Stabil'].includes(mon.verdict.label));
  assert.equal(mon.current.n, 30);
  const rv = E.dayReview(model, last);
  assert.match(rv.title, /^Strain \d+,\d/);
  assert.match(rv.tonight, /ins Bett um \d\d:\d\d/);
  const g = E.weekGoals(model, last, { train: 5 });
  assert.equal(g.train.goal, 5);
  assert.ok(g.days >= 1 && g.days <= 7);
  const sn = E.stressNow(model.days[last - 1]);
  assert.ok(sn && sn.value >= 0 && sn.value <= 100 && sn.level);
  assert.equal(E.stressDays(model, last, 7).length, 7);
  const qs = E.journalQuestions([{ id: 'c_x', label: 'Lesen' }, { id: 'boese', label: 'X' }]);
  assert.equal(qs.length, E.JOURNAL_QUESTIONS.length + 1);
  const tr = E.journalTrends(store.journal, qs, model.days[last].date);
  assert.ok(tr.answered > 10 && tr.items[0].count >= tr.items[tr.items.length - 1].count);
  const strength = model.days.flatMap((d) => d.acts).find((a) => E.isStrength(a.type));
  if (strength) assert.ok(E.muscleLoad(strength).score > 0);
  assert.equal(E.muscleLoad({ type: 'running', dur: 3600 }), null);
});

test('Laufband: Kilometer → Schritte wie beim Abruf (walkpad.py)', () => {
  const days = Array.from({ length: 10 }, () => ({ stats: { steps: 8000, dist: 5840 } }));
  assert.equal(E.padStride({ days }).from, 'garmin');
  assert.ok(Math.abs(E.padStride({ days }).stride - 0.73) < 1e-9);
  // Walking-Pad-Schritte zählen nicht in die Schrittlänge: watchSteps hat Vorrang
  assert.ok(Math.abs(E.padStride({ days: days.map(() => ({ stats: { steps: 12000, watchSteps: 8000, dist: 5840 } })) }).stride - 0.73) < 1e-9);
  assert.ok(Math.abs(E.padStride({ days: [] }, 180).stride - 0.747) < 1e-9);
  assert.equal(E.padStride({ days: [] }).stride, 0.72);
  // gleiche Werte wie test_kilometers_from_pitpat_become_steps
  assert.equal(E.padSteps(2.4, 40, 0.75), Math.round(2400 / (0.75 * (3.6 / 5) ** 0.5)));
  assert.equal(E.padSteps(0.85, 0, 0.85), 1000);
  assert.equal(E.padSteps(5, 60, 0.75), Math.round(5000 / 0.75));
});

test('Infekt-Lernen: App verschlüsselt, Abruf (Python) entschlüsselt und säubert', async () => {
  const { sealBox } = await import('../app/crypto.js');
  const dir = mkdtempSync(join(tmpdir(), 'puls-'));
  const py = process.env.PYTHON || 'python3';
  // Schlüssel wie in der App: aus Passwort + Salt abgeleitet (hier mit wenigen Iterationen)
  const { deriveRawKey } = await import('../app/crypto.js');
  const salt = Buffer.from('0123456789abcdef').toString('base64');
  const cache = { salt, iter: 1000, key: await deriveRawKey('test-passwort-123', salt, 1000) };
  const labels = { pos: [{ s: '2026-10-04', src: 'journal' }, { s: 'kaputt' }], neg: ['2026-09-01'], conf: { '2026-11-01': { a: 2 }, '2026-11-02': { u: 1, x: 'egal' } } };
  const box = await sealBox(labels, cache);
  const file = join(dir, 'box.json');
  writeFileSync(file, JSON.stringify(box));
  const out = execFileSync(py, ['-c', `
import json, sys
sys.path.insert(0, ${JSON.stringify(join(here, '..', 'sync'))})
from crypto_box import decrypt_json
from puls_sync import clean_illness
print(json.dumps(clean_illness(decrypt_json(json.load(open(sys.argv[1])), "test-passwort-123"))))
`, file]).toString();
  assert.deepEqual(JSON.parse(out), { pos: [{ s: '2026-10-04', src: 'journal' }], neg: ['2026-09-01'], conf: { '2026-11-01': { a: 2 }, '2026-11-02': { u: 1 } } });
});

// ---------------------------------------------------------------- Kaputte oder unerwartete Daten

test('sanitizeStore: echte Daten (Demo mit Aktivitäten wie im Test real.mjs) bleiben unverändert', () => {
  const s = makeDemoStore({ now: NOW });
  const keys = Object.keys(s.days).sort();
  s.days[keys.at(-1)].acts = [{ id: 991, type: 'indoor_cycling', ptype: 2, name: 'Gym', start: '07:10', dur: 3300, moving: 3200, avgHr: 138, maxHr: 161, pwr: 182, np: 190, maxPwr: 410, cad: 88, maxCad: 104, resp: 27.5, kcal: 520, zones: [300, 1500, 1200, 300, 0] }];
  s.days[keys.at(-2)].acts = [{ id: 992, type: 'strength_training', name: 'Push', start: '18:00', dur: 3900, avgHr: 112, sets: 18, reps: 164, ex: [{ c: 'BENCH_PRESS', s: 4, r: 32 }] }];
  s.illness = { pos: [{ s: '2026-10-01', src: 'user' }], neg: ['2026-09-20'], cal: [{ s: '2026-08-01', e: '2026-08-04' }], ics: '' };
  s.labels = { 991: 'push' };
  const sorted = (o) => JSON.stringify(o, (k, v) => (v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort()) : v));
  assert.equal(sorted(E.sanitizeStore(s, { now: NOW })), sorted(s));
});

test('sanitizeStore: fremde Schlüssel, Zukunft, kaputte Tage und Listen fallen weg', () => {
  const s = makeDemoStore({ now: NOW, days: 20 });
  const keys = Object.keys(s.days).sort();
  const d = keys.at(-1);
  Object.assign(s.days, { meta: { x: 1 }, '2026-1-5': { stats: { steps: 1 } }, '2026-02-30': {}, '2027-06-01': { stats: { steps: 1 } }, [keys[0]]: null, [keys[1]]: [1, 2] });
  s.days['2026-11-10'] = { stats: { steps: 5 } }; // morgen ist erlaubt (Zeitzonen)
  s.days[d].acts = { 0: { type: 'cycling' } };
  s.days[keys[2]].acts = [null, 'x', { type: 'walking', dur: 60 }];
  s.days[d].sleep.levels = [[0, 30, 1], [0, null, 9], 'x', [30, 60, 3]];
  s.days[d].hr.series = [[0, 60], [10, null], 'x'];
  s.days[d].stressDay = { stress: 'kaputt', bb: [[0, 50], null] };
  s.days[keys[3]].sleep = [];
  s.days[keys[3]].hr = 'x';
  s.illness = { pos: 'x', neg: [null, '2026-10-01'], cal: [null, { s: '2026-09-01' }] };
  const c = E.sanitizeStore(s, { now: NOW });
  const ck = Object.keys(c.days);
  for (const k of ['meta', '2026-1-5', '2026-02-30', '2027-06-01', keys[0], keys[1]]) assert.ok(!ck.includes(k), k);
  assert.ok(ck.includes('2026-11-10'));
  assert.deepEqual(c.days[d].acts, []);
  assert.deepEqual(c.days[keys[2]].acts, [{ type: 'walking', dur: 60 }]);
  assert.deepEqual(c.days[d].sleep.levels, [[0, 30, 1], [30, 60, 3]]);
  assert.deepEqual(c.days[d].hr.series, [[0, 60]]);
  assert.equal(c.days[d].stressDay.stress, undefined);
  assert.equal(c.days[d].stressDay.bb, undefined); // Body Battery (Garmin-Bewertung) fällt weg
  assert.ok(!('sleep' in c.days[keys[3]]) && !('hr' in c.days[keys[3]]));
  assert.deepEqual(c.days[keys[3]].stats, s.days[keys[3]].stats); // der Rest des Tages bleibt
  assert.deepEqual(c.illness, { pos: [], neg: ['2026-10-01'], cal: [{ s: '2026-09-01' }] });
  assert.equal(s.days.meta.x, 1); // das Original bleibt unangetastet
  // Auswertung läuft durch
  const m = E.analyze(c, {});
  assert.equal(m.days.at(-1).date, '2026-11-10');
  // Kein Objekt: BAD_DATA; ohne days: leer, aber gültig
  for (const bad of [null, [], 'x', 3]) assert.throws(() => E.sanitizeStore(bad), /BAD_DATA/);
  assert.ok(E.analyze(E.sanitizeStore({ v: 1 }), {}).empty);
  assert.equal(E.sanitizeStore({ v: 1, illness: null }).illness, undefined);
});

test('analyze: fremder Tagesschlüssel (meta) hängt nicht, höchstens 800 Tage', () => {
  for (const key of ['meta', '2026-1-5', '2026-02-30', '9999-12-31']) {
    const s = makeDemoStore({ now: NOW, days: 60 });
    s.days[key] = { stats: { steps: 1 } };
    const t0 = performance.now();
    const m = E.analyze(s, {});
    assert.ok(performance.now() - t0 < 1000, `${key} zu langsam`);
    assert.ok(m.days.length <= E.MAX_DAYS);
  }
  const s = makeDemoStore({ now: NOW, days: 30 });
  s.days['2020-01-01'] = { stats: { steps: 1 } }; // Lücke von fast 7 Jahren
  const m = E.analyze(s, {});
  assert.equal(m.days.length, E.MAX_DAYS);
  assert.equal(m.days.at(-1).date, Object.keys(s.days).sort().at(-1));
  assert.ok(E.isDayKey('2028-02-29') && !E.isDayKey('2027-02-29') && !E.isDayKey('2026-13-01') && !E.isDayKey(20261201));
});

test('Datenbox: Form prüfen, kaputter Inhalt ist BAD_DATA statt „falsches Passwort“', async () => {
  const box = { v: 1, iter: 1000, salt: 'c2FsdA==', iv: 'aXY=', data: 'ZGF0YQ==' };
  assert.ok(isBox(box));
  for (const bad of [null, [], 'x', { v: 1, iv: 'a' }, { iv: 'a', data: 'b' }, { v: 1, iv: 1, data: 'b' }]) assert.ok(!isBox(bad));
  const { webcrypto } = await import('node:crypto');
  const raw = Buffer.alloc(32, 7);
  const key = await webcrypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt']);
  const iv = Buffer.alloc(12, 1);
  const seal = async (text) => ({ v: 1, iv: iv.toString('base64'), data: Buffer.from(await webcrypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(text))).toString('base64') });
  assert.deepEqual(await decryptBox(await seal('{"a":1}'), raw.toString('base64')), { a: 1 });
  await assert.rejects(decryptBox(await seal('<!doctype html>'), raw.toString('base64')), /BAD_DATA/);
  await assert.rejects(decryptBox({ v: 1, iv: '%%%', data: '!!!' }, raw.toString('base64')), /BAD_DATA/);
  // Mit gemerktem Schlüssel: kaputter Inhalt führt nicht zum Sperrbildschirm
  const cache = { salt: 's', iter: 1, key: raw.toString('base64') };
  await assert.rejects(openBox({ ...(await seal('kein json')), salt: 's', iter: 1 }, null, cache), /BAD_DATA/);
});

test('Stress-Stufe: eine Skala für Tagesschnitt und Momentwert (wie auf der Uhr)', () => {
  assert.deepEqual([0, 25, 26, 50, 51, 75, 76, 100].map(E.stressLevel), ['Ruhe', 'Ruhe', 'Niedrig', 'Niedrig', 'Mittel', 'Mittel', 'Hoch', 'Hoch']);
  assert.equal(E.stressLevel(null), null);
  const d = { stressSeries: null, stats: { stress: 45 } };
  assert.equal(E.stressNow(d).level, 'Niedrig');
  const m = { ...model, days: model.days.map((x, k) => (k === last ? { ...x, stats: { ...x.stats, stress: 45 } } : x)) };
  assert.ok(E.dayReview(m, last).items.includes('Stress Ø 45 (niedrig)'));
  assert.equal(E.keyStats(model, last - 1).find((r) => r.key === 'stress')?.label, 'Stress');
});

test('Schlafenszeit in ganzen Minuten (kein „22:60“)', () => {
  const plan = E.bedtimePlan(model, last);
  for (const o of plan.options) {
    assert.ok(Number.isInteger(o.bed) && Number.isInteger(o.sleepMin), JSON.stringify(o));
    assert.match(E.fmtClock(o.bed), /^([01]\d|2[0-3]):[0-5]\d$/);
  }
  assert.equal(E.fmtDur(479.5), '8:00');
  assert.equal(E.fmtClock(1379.6), '23:00');
});

test('Strain-Coach: vergangener Tag zeigt das Ergebnis statt „Noch …“', () => {
  const k = model.days.findIndex((x, j) => j < last && x.target && x.strain != null && x.strain < x.target.low && x.target.low - x.strain <= 1.5);
  const i = k >= 0 ? k : last - 1;
  const d = { ...model.days[i], strain: model.days[i].target.low - 1.1 };
  const m = { ...model, days: model.days.map((x, j) => (j === i ? d : x)) };
  const past = E.buildCoach(m, i, { isToday: false });
  const de = (v) => v.toFixed(1).replace('.', ',');
  assert.equal(past.remaining.text, `Ergebnis: ${de(d.strain)} – knapp unter Ziel ${de(d.target.low)}–${de(d.target.high)}.`);
  assert.doesNotMatch(past.remaining.text, /Noch/);
  assert.match(E.buildCoach(m, i).remaining.text, /^Noch ca\./);
  const high = { ...model, days: model.days.map((x, j) => (j === i ? { ...d, strain: d.target.high + 3 } : x)) };
  assert.match(E.buildCoach(high, i, { isToday: false }).remaining.text, / – über Ziel /);
  // Coach-Werkzeug für einen alten Tag: kein „Noch …“
  assert.doesNotMatch(JSON.stringify(E.dayDetails(m, d.date).coach), /Noch ca\./);
});

test('Coach-Kontext: fehlende Effizienz und Uhrzeiten ergeben kein „0 %“ und keinen leeren Teil', () => {
  const d = model.days[last];
  const bare = { ...d, eff: null, consistency: null, sleep: { ...d.sleep, bed: null, wake: null, score: null } };
  const m = { ...model, days: model.days.map((x, k) => (k === last ? bare : x)) };
  const line = E.coachContext(m, {}, last).split('\n').find((l) => l.startsWith('Letzte Nacht:'));
  assert.ok(line, 'Zeile fehlt');
  assert.doesNotMatch(line, /Effizienz|Letzte Nacht: ,|Garmin-Score/);
  assert.match(line, /^Letzte Nacht: Tief /);
  assert.match(E.coachContext(model, {}, last), /Letzte Nacht: \d\d:\d\d–\d\d:\d\d, .*Effizienz \d+ %/);
});

test('Gesundheits-Check: Schlaf-Basis überlappt nicht mit den 14 Tagen', () => {
  // 14 Tage zuletzt, davor eine Woche mit wenig Schlaf (i−13 … i−7), sonst 8 Std.
  const days = model.days.map((x, k) => ({ ...x, sleepMin: k >= last - 13 && k <= last - 7 ? 300 : 480 }));
  const sleep = E.healthTrends({ ...model, days }, last).items.find((x) => x.key === 'sleep');
  assert.equal(sleep.base, 8);
  assert.equal(sleep.value, 6.5);
});

// ---------------------------------------------------------------- Garmin-Bewertungen bleiben draußen

test('Guard: Coach-Kontext, Tagesdetails und Tabelle ohne Garmin-Bewertungen – auch aus älteren Daten', () => {
  assert.deepEqual(garminScoresIn(store), []); // die Demo liefert nur Messwerte
  const legacy = withLegacyScores(store);
  assert.ok(garminScoresIn(legacy).length > 100); // die Prüfung greift
  const clean = E.sanitizeStore(legacy, { now: NOW });
  assert.deepEqual(garminScoresIn(clean), []);
  assert.equal(legacy.profile.vo2max, 52); // das Original bleibt unangetastet
  const m = E.analyze(clean, {});
  assert.deepEqual(m.days.map((d) => d.recovery), model.days.map((d) => d.recovery)); // Altfelder ändern nichts
  const ctx = E.coachContext(m, store.journal);
  assert.doesNotMatch(ctx, GARMIN_SCORE_TEXT);
  assert.match(ctx, /Wachphasen \d/);
  for (const k of [1, 2, 20, 60]) {
    const d = m.days[m.days.length - k];
    const dd = E.dayDetails(m, d.date, store.journal);
    assert.deepEqual(garminScoresIn(dd), [], d.date);
    assert.ok(dd.components.every((c) => 'subscore' in c), d.date);
    if (dd.sleep) assert.equal(dd.sleep.awakenings, d.sleep.awakeCount);
  }
  assert.deepEqual(garminScoresIn(E.daysTable(m, m.days[0].date, m.days.at(-1).date)), []);
  // auch ohne Säubern nutzt die Auswertung Garmins Werte nicht
  const raw = E.analyze(legacy, {});
  assert.deepEqual(raw.days.map((d) => d.recovery), model.days.map((d) => d.recovery));
  assert.doesNotMatch(E.coachContext(raw, store.journal), GARMIN_SCORE_TEXT);
});
