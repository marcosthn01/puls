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
    // höchstens 60 Min. Nickerchen weniger, höchstens 60 (Schuld) + 22 (Strain 21) + 15 (rote Recovery) mehr
    assert.ok(d.need.total >= d.need.base - 60 && d.need.total <= d.need.base + 60 + 22 + 15, d.date);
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
  // Puls' Schlaf-Score kommt nur aus Messwerten: Garmins alter Schlaf-Score ändert ihn nicht
  assert.deepEqual(raw.days.map((d) => d.sleepScore?.value ?? null), model.days.map((d) => d.sleepScore?.value ?? null));
  assert.doesNotMatch(E.coachContext(raw, store.journal), GARMIN_SCORE_TEXT);
});


// ---------------------------------------------------------------- Schlafbedarf und Schlafschuld (selbst gerechnet)

const HIST0 = Array(39).fill(0);
/** Nächte ab Montag, 2.3.2026: f(k, Datum, Wochentag) → { dur, wake, nap? } in Minuten (null = keine Nacht). */
function sleepStore(n, f, extra = {}) {
  const days = {};
  for (let k = 0; k < n; k++) {
    const date = E.addDays('2026-03-02', k);
    const x = f(k, date, E.weekday(date));
    days[date] = x
      ? { sleep: { dur: x.dur * 60, bed: x.wake - Math.round(x.dur / 0.93), wake: x.wake, ...(x.nap ? { nap: x.nap * 60 } : {}), ...(x.garminNeed ? { need: x.garminNeed } : {}) }, hrv: { avg: 55 }, hr: { hist: HIST0 } }
      : { hr: { hist: HIST0 } };
  }
  return { days, ...extra };
}
const weekendFree = (k, date, wd) => (wd === 0 || wd === 6 ? { dur: 500, wake: 480 } : { dur: 495, wake: 390 });

test('Schlafschuld: Anzeige und Zuschlag kommen aus derselben Größe (5 × 6:30, dann 2 × 9:00 bei 8 Std.)', () => {
  // Szenario aus dem Audit (audit/science/debt.mjs): früher 5:30 Std. Schuld angezeigt, aber nur 5–18 Min. Zuschlag
  const plan = [480, 480, 480, 480, 480, 480, 480, 480, 390, 390, 390, 390, 390, 540, 540, 480];
  const days = {};
  plan.forEach((min, k) => {
    days[E.addDays('2026-03-01', k)] = { sleep: { dur: min * 60, bed: -60, wake: -60 + Math.round(min / 0.93) }, hrv: { avg: 55 }, hr: { hist: HIST0 } };
  });
  const m = E.analyze({ days }, { birthYear: 1990, sleepNeed: 480 });
  const ds = m.days;
  for (let k = 1; k < ds.length; k++) {
    assert.equal(ds[k].need.debt, E.debtExtra(ds[k - 1].debtRaw), ds[k].date);
    if (ds[k - 1].sleepDebt != null) assert.ok(Math.abs(ds[k].need.debt - Math.min(60, ds[k - 1].sleepDebt / 3)) <= 1, ds[k].date);
  }
  // nach 5 kurzen Nächten: 5:14 Std. Schuld → voller Zuschlag von 60 Min. (statt 18)
  assert.equal(ds[12].sleepDebt, 314);
  assert.equal(ds[13].need.debt, 60);
  // zwei lange Nächte bauen ab: 3:17, dann 1:41 Std. → Zuschlag 34 Min.
  assert.deepEqual([ds[13].sleepDebt, ds[14].sleepDebt], [197, 101]);
  assert.equal(ds[15].need.debt, 34);
  assert.equal(ds[15].need.total, 480 + 34);
  // Schlaf in Höhe der Basis: Schuld verblasst nur langsam (e^−1/5 je Nacht), nie unter −60
  assert.equal(ds[15].sleepDebt, Math.round(ds[14].debtRaw * Math.exp(-1 / 5)));
  const plenty = E.analyze({ days: Object.fromEntries(Object.keys(days).map((k) => [k, { ...days[k], sleep: { ...days[k].sleep, dur: 600 * 60 } }])) }, { sleepNeed: 480 });
  assert.ok(plenty.days.every((d) => d.debtRaw >= -60));
  assert.equal(plenty.days.at(-1).sleepDebt, 0);
});

test('Basis aus freien Nächten: 10 Nächte zu 8:20 ergeben etwa 8:10', () => {
  const m = E.analyze(sleepStore(35, weekendFree), {});
  const b = m.settings.sleepBase;
  assert.equal(b.n, 10);
  assert.equal(b.median, 500);
  assert.equal(b.workWake, 390);
  assert.equal(b.base, Math.round((10 * 500 + 5 * 480) / 15)); // 493 = 8:13
  assert.ok(Math.abs(b.base - 490) <= 5);
  assert.equal(m.settings.sleepNeed, b.base);
  assert.equal(m.settings.sleepNeedAuto, b.base);
  assert.equal(m.days[3].need.base, b.base);
  assert.equal(E.bedtimePlan(m, m.days.length - 1).need.base, b.base);
  assert.deepEqual(E.sleepBaseText(m.settings), { short: '8:13 Std. – gelernt aus 10 freien Nächten', prior: false });
  assert.match(E.coachContext(m, {}), /Schlafbedarf-Basis 8:13 Std\. – gelernt aus 10 freien Nächten/);
  // Garmins Schlafbedarf in älteren Daten zählt nicht
  const garmin = E.analyze(sleepStore(35, (k, d, wd) => ({ ...weekendFree(k, d, wd), garminNeed: 600 })), {});
  assert.equal(garmin.settings.sleepBase.base, b.base);
});

test('Basis: Alkohol, krank und Schlafschuld davor zählen nicht als freie Nacht', () => {
  // Alkohol an zwei Freitagabenden → die Samstagsnächte fallen weg
  const conf = { '2026-03-06': { a: 2 }, '2026-03-13': { a: 1 }, '2026-03-14': { u: 1 } };
  const a = E.analyze(sleepStore(35, weekendFree, { illness: { conf } }), {});
  assert.equal(a.settings.sleepBase.n, 8);
  assert.ok(!a.settings.sleepBase.free.includes('2026-03-07') && !a.settings.sleepBase.free.includes('2026-03-14'));
  assert.ok(a.settings.sleepBase.free.includes('2026-03-15')); // „unterwegs“ allein schließt nicht aus
  // krank (Morgen-Check oder Kalender): Tag selbst und die 3 Tage danach
  const sick = E.analyze(sleepStore(35, weekendFree, { illness: { pos: [{ s: '2026-03-21', src: 'journal' }], cal: [{ s: '2026-03-28', e: '2026-03-28' }] } }), {});
  assert.deepEqual(sick.settings.sleepBase.free.filter((d) => d >= '2026-03-21' && d <= '2026-03-29'), []);
  assert.equal(sick.settings.sleepBase.n, 6);
  // eine Woche mit 6-Std.-Nächten: das Wochenende danach ist Nachholschlaf, keine freie Nacht
  const short = E.analyze(sleepStore(35, (k, d, wd) => (k >= 14 && k < 19 ? { dur: 360, wake: 390 } : weekendFree(k, d, wd))), {});
  assert.ok(!short.settings.sleepBase.free.includes('2026-03-21'));
  assert.ok(short.settings.sleepBase.free.includes('2026-03-14'));
});

test('Basis: bei wenigen freien Nächten nah am Startwert 8 Std. – deutlich gekennzeichnet', () => {
  // nur zwei Wochenendnächte (9 Std.) später aufgewacht
  const two = E.analyze(sleepStore(35, (k, d, wd) => (k === 5 || k === 6 ? { dur: 540, wake: 480 } : { dur: 480, wake: 390 })), {});
  assert.equal(two.settings.sleepBase.n, 2);
  assert.equal(two.settings.sleepBase.base, Math.round((2 * 540 + 5 * 480) / 7)); // 497
  const t = E.sleepBaseText(two.settings);
  assert.ok(t.prior);
  assert.match(t.short, /^8:17 Std\. – noch nah am Startwert 8 Std\. \(erst aus 2 freien Nächten\)$/);
  // keine freie Nacht (immer gleich früh auf) oder zu wenige Daten: Startwert
  const none = E.analyze(sleepStore(35, () => ({ dur: 430, wake: 390 })), {});
  assert.deepEqual([none.settings.sleepBase.n, none.settings.sleepBase.base], [0, 480]);
  assert.match(E.sleepBaseText(none.settings).short, /Startwert, noch keine freie Nacht/);
  assert.equal(E.analyze(sleepStore(3, weekendFree), {}).settings.sleepBase.base, 480);
  // begrenzt auf 7–9 Std.
  const long = E.analyze(sleepStore(70, (k, d, wd) => (wd === 0 || wd === 6 ? { dur: 660, wake: 600 } : { dur: 600, wake: 390 })), {});
  assert.equal(long.settings.sleepBase.base, 540);
  // selbst eingestellt: gilt, gelernt bleibt als „auto“ sichtbar
  const own = E.analyze(sleepStore(35, weekendFree), { sleepNeed: 450 });
  assert.deepEqual([own.settings.sleepNeed, own.settings.sleepNeedAuto, own.settings.sleepBase.manual], [450, 493, true]);
  assert.equal(own.days[10].need.base, 450);
  assert.equal(E.sleepBaseText(own.settings).short, '7:30 Std. – von dir eingestellt');
});

test('Nickerchen senken den Bedarf der Folgenacht (höchstens 60 Min.) und zählen in der Schuld', () => {
  const plain = E.analyze(sleepStore(35, weekendFree), {});
  const withNap = (min) => E.analyze(sleepStore(35, (k, d, wd) => ({ ...weekendFree(k, d, wd), ...(k === 20 || k === 34 ? { nap: min } : {}) })), {});
  const nap30 = withNap(30);
  // Nickerchen am Tag 20 → Nacht, die am Tag 21 endet
  assert.equal(nap30.days[21].need.nap, 30);
  assert.equal(nap30.days[21].need.total, plain.days[21].need.total - 30);
  assert.ok(nap30.days[21].perf >= plain.days[21].perf);
  assert.ok(nap30.days[21].debtRaw < plain.days[21].debtRaw - 29);
  // heute Mittag geschlafen → heute Nacht 30 Min. weniger
  const last = nap30.days.length - 1;
  const p = E.bedtimePlan(nap30, last);
  assert.equal(p.need.nap, 30);
  assert.equal(p.need.total, E.bedtimePlan(plain, last).need.total - 30);
  assert.match(E.coachContext(nap30, {}), /−30 Nickerchen/);
  // langes Nickerchen: höchstens 60 Min. weniger
  assert.equal(E.bedtimePlan(withNap(95), last).need.nap, 60);
});

test('Strain-Zuschlag: 2 Min. je Punkt über 10 – heute mindestens die Mitte des Ziel-Strains', () => {
  const S = { sleepNeed: 480 };
  const need = (strain, recovery = 50) => E.needForNight(1, [{ strain, recovery, debtRaw: 0, raw: {} }], S);
  assert.equal(need(8).strain, 0);
  assert.equal(need(16).strain, 12);
  assert.equal(need(21).strain, 22); // früher bis +44 Min.
  assert.equal(need(16, 20).total, 480 + 12 + 15);
  // heute morgens (Strain 3): Puls rechnet mit der Mitte des Ziels, nicht mit dem bisherigen Strain
  const d = model.days[last];
  const mid = (d.target.low + d.target.high) / 2;
  const morning = { ...model, days: model.days.map((x, k) => (k === last ? { ...x, strain: 3 } : x)) };
  const p = E.bedtimePlan(morning, last);
  assert.equal(p.need.strainFrom, 'target');
  assert.equal(p.need.strain, Math.round(Math.max(0, mid - 10) * 2));
  // abends über dem Ziel: der echte Strain zählt
  const hard = { ...model, days: model.days.map((x, k) => (k === last ? { ...x, strain: 18 } : x)) };
  assert.deepEqual([E.bedtimePlan(hard, last).need.strain, E.bedtimePlan(hard, last).need.strainFrom], [16, 'actual']);
  // vergangene Tage: ihr echter Strain
  assert.equal(E.bedtimePlan(model, last - 1).need.strainFrom, 'actual');
});

test('Um 22:30 nach geplanter Zeit 21:14 heißt es „Jetzt ins Bett“, danach „Noch … Schlaf möglich“', () => {
  const plan = { date: '2026-03-10', bed: -166, late: -81, wake: 390, eff: 0.9, need: { total: 510 } };
  const at = (h, m, date = '2026-03-10') => ({ date, minutes: h * 60 + m });
  assert.equal(E.fmtClock(plan.bed), '21:14');
  assert.deepEqual(E.bedtimeText(plan, at(21, 0)).title, 'Ins Bett um 21:14');
  assert.deepEqual(E.bedtimeText(plan, null).title, 'Ins Bett um 21:14');
  const now = E.bedtimeText(plan, at(22, 30));
  assert.equal(now.key, 'now');
  assert.equal(now.title, 'Jetzt ins Bett – spätestens 22:39');
  assert.equal(now.sub, 'Geplant war 21:14 für 8:30 Std. Schlaf');
  const late = E.bedtimeText(plan, at(23, 30));
  assert.equal(late.key, 'late');
  assert.equal(late.title, 'Noch 6:10 Std. Schlaf möglich'); // (06:30 − 23:30 − 10 Min.) × 90 % Effizienz
  assert.equal(E.bedtimeText(plan, at(0, 30, '2026-03-11')).title, 'Noch 5:15 Std. Schlaf möglich');
  // morgens oder an einem anderen Tag: kein Status, der Plan bleibt
  assert.equal(E.bedtimeStatus(plan, at(6, 10, '2026-03-11')), null);
  assert.equal(E.bedtimeStatus(plan, at(22, 30, '2026-03-09')), null);
  // mit dem echten Plan und im Tagesrückblick
  const p = E.bedtimePlan(model, last);
  assert.equal(p.bed, p.options[0].bed);
  assert.equal(p.late, p.options[1].bed);
  const after = { date: p.date, minutes: 1440 + p.bed + 1 };
  assert.equal(E.bedtimeStatus(p, after).key, 'now');
  assert.match(E.dayReview(model, last, { now: after }).tonight, /jetzt ins Bett, spätestens \d\d:\d\d\./);
  assert.match(E.dayReview(model, last, { now: { date: p.date, minutes: 1440 + p.bed - 60 } }).tonight, /ins Bett um \d\d:\d\d\./);
});

// ---------------------------------------------------------------- Schlaf-Score, Regelmäßigkeit (SRI) und Chronotyp

/** Wie sleepStore, aber mit Schlafphasen: g(k) → { deep, rem } in Prozent (null = Nacht ohne Phasen). */
function stageStore(n, f, g) {
  const s = sleepStore(n, f);
  Object.keys(s.days).sort().forEach((date, k) => {
    const sl = s.days[date].sleep;
    const p = sl && g(k);
    if (!p) return;
    sl.deep = Math.round((sl.dur * p.deep) / 100);
    sl.rem = Math.round((sl.dur * p.rem) / 100);
    sl.light = sl.dur - sl.deep - sl.rem;
    sl.awake = 20 * 60;
    sl.awakeCount = 2;
  });
  return s;
}

test('SRI: 7 gleiche Nächte = 100, abwechselnd ±3 Std. unter 40', () => {
  const same = E.analyze(sleepStore(7, () => ({ dur: 450, wake: 420 })), {});
  assert.equal(same.days.at(-1).sri, 100);
  // jede zweite Nacht 3 Std. früher, dazwischen 3 Std. später (6 Std. Versatz)
  const alt = E.analyze(sleepStore(7, (k) => ({ dur: 450, wake: 420 + (k % 2 ? 180 : -180) })), {});
  const v = alt.days.at(-1).sri;
  assert.ok(v != null && v < 40, `SRI ${v}`);
  // auch nur „normal / 3 Std. später“ im Wechsel ist deutlich unregelmäßiger als gleiche Nächte
  const half = E.analyze(sleepStore(7, (k) => ({ dur: 450, wake: 420 + (k % 2 ? 180 : 0) })), {}).days.at(-1).sri;
  assert.ok(half < 60 && half > v, `SRI ${half}`);
  // Formel: alle Minuten gleich = 100, nur die Hälfte (Zufall) = 0
  assert.equal(E.sriFrom([1440, 1440]), 100);
  assert.equal(E.sriFrom([720]), 0);
  assert.equal(E.sriFrom([]), null);
  // Wachphasen aus der Detailkurve zählen als wach (levels: Minuten ab dem Einschlafen, 3 = wach)
  assert.deepEqual(E.asleepIntervals({ bed: -60, wake: 420, levels: [[0, 100, 1], [100, 130, 3], [130, 480, 2]] }), [[660, 760], [790, 1140]]);
  assert.equal(E.asleepIntervals({ bed: 420, wake: 400 }), null);
  // zu wenige Nächte: kein Wert
  assert.equal(E.analyze(sleepStore(3, () => ({ dur: 450, wake: 420 })), {}).days.at(-1).sri, null);
  // 14 Tage
  assert.equal(E.analyze(sleepStore(14, () => ({ dur: 450, wake: 420 })), {}).days.at(-1).sri14, 100);
});

test('Schlaf-Score: Beiträger ergeben genau den Score, Stufen und Ø in den Demo-Daten', () => {
  const scored = model.days.filter((d) => d.sleepScore);
  assert.ok(scored.length >= 85);
  for (const d of scored) {
    const sc = d.sleepScore;
    assert.ok(sc.value >= 0 && sc.value <= 100, d.date);
    assert.equal(sc.parts.reduce((s, p) => s + p.points, 0), sc.value, d.date);
    assert.equal(sc.parts.reduce((s, p) => s + p.max, 0), 100, d.date);
    assert.ok(sc.parts.every((p) => p.points >= 0 && p.points <= p.max && p.minus === p.max - p.points), d.date);
    assert.equal(sc.label, E.sleepLevel(sc.value).label);
    if (sc.top) assert.equal(sc.text, `−${sc.top.minus} P.: ${sc.top.why}`);
  }
  // mit Phasen und genug Verlauf: alle sieben Beiträger mit den festen Gewichten
  const full = model.days[last].sleepScore;
  assert.deepEqual(Object.fromEntries(full.parts.map((p) => [p.key, p.max])), E.SLEEP_WEIGHTS);
  assert.equal(full.reweighted, false);
  // Kalibrierung: Ø etwa 70–85, nicht jede Nacht „sehr hoch“
  const avg = E.mean(scored.map((d) => d.sleepScore.value));
  assert.ok(avg > 68 && avg < 86, `Ø ${avg}`);
  assert.ok(scored.some((d) => d.sleepScore.value < 70));
  // die Erkältungsnächte sind schlechter als der Schnitt
  assert.ok(model.days[last - 36].sleepScore.value < avg);
  // Stufen
  assert.deepEqual([90, 85, 84, 70, 69, 55, 54, 40, 39].map((v) => E.sleepLevel(v).label), ['sehr hoch', 'sehr hoch', 'hoch', 'hoch', 'mittel', 'mittel', 'niedrig', 'niedrig', 'sehr niedrig']);
  assert.equal(E.sleepLevel(null), null);
});

test('Schlaf-Score: Nacht ohne Phasen wird umgewichtet, Summe bleibt der Score', () => {
  const copy = structuredClone(store);
  const k = Object.keys(copy.days).sort().at(-1);
  const sl = copy.days[k].sleep;
  delete sl.levels; delete sl.deep; delete sl.rem; delete sl.light;
  const sc = E.analyze(copy, {}).days.at(-1).sleepScore;
  assert.ok(sc.reweighted);
  assert.deepEqual(sc.missing, ['deep', 'rem']);
  assert.ok(!sc.parts.some((p) => p.key === 'deep' || p.key === 'rem'));
  assert.equal(sc.parts.reduce((s, p) => s + p.max, 0), 100);
  assert.equal(sc.parts.reduce((s, p) => s + p.points, 0), sc.value);
  // Dauer wiegt jetzt mehr (35 von 80 → 44 von 100)
  assert.equal(sc.parts.find((p) => p.key === 'dur').max, 44);
  // Phasen alle 0 (Uhr hat keine erkannt) zählt wie ohne Phasen
  const zero = structuredClone(store);
  Object.assign(zero.days[k].sleep, { deep: 0, rem: 0, light: 0 });
  delete zero.days[k].sleep.levels;
  assert.deepEqual(E.analyze(zero, {}).days.at(-1).sleepScore.missing, ['deep', 'rem']);
  // ältere Nächte ohne Detailkurve (nach 14 Tagen gekürzt) behalten ihren Score mit Phasen
  const old = structuredClone(store);
  for (const d of Object.values(old.days)) if (d.sleep) delete d.sleep.levels;
  const mo = E.analyze(old, {});
  const d0 = mo.days[last - 20];
  assert.ok(!d0.sleepScore.reweighted);
  assert.equal(d0.sleepScore.value, model.days[last - 20].sleepScore.value);
  // ohne Schlaf kein Score
  assert.equal(E.sleepScore({ sleep: null }, model), null);
});

test('Schlaf-Score: kurze Nacht – größter Abzug als Satz, Score fällt', () => {
  const copy = structuredClone(store);
  const k = Object.keys(copy.days).sort().at(-1);
  const sl = copy.days[k].sleep;
  sl.dur = 5 * 3600;
  sl.bed = sl.wake - Math.round(sl.dur / 60 / 0.92);
  delete sl.levels;
  const d = E.analyze(copy, {}).days.at(-1);
  const sc = d.sleepScore;
  assert.ok(sc.value < model.days[last].sleepScore.value - 15, `${sc.value}`);
  assert.equal(sc.top.key, 'dur');
  assert.match(sc.text, /^−\d+ P\.: (\d+ Min\.|\d+ Std\.( \d+ Min\.)?) weniger geschlafen als dein Bedarf$/);
  // zu kurz: „Zu wenig Schlaf“ reicht, keine zweite Score-Warnung mit derselben Aussage
  const titles = E.buildInsights(E.analyze(copy, {}), last).map((x) => x.title);
  assert.ok(titles.includes('Zu wenig Schlaf'), titles.join(' | '));
  assert.ok(!titles.some((t) => /^Schlaf-Score/.test(t)), titles.join(' | '));
  // lang genug, aber zerstückelt und ohne Tief/REM: Score-Warnung mit dem größten Abzug
  const rough = structuredClone(store);
  const rs = rough.days[k].sleep;
  Object.assign(rs, { bed: rs.bed - 200, awake: 200 * 60, awakeCount: 9, deep: Math.round(rs.dur * 0.03), rem: Math.round(rs.dur * 0.05) });
  rs.light = rs.dur - rs.deep - rs.rem;
  delete rs.levels;
  const mr = E.analyze(rough, {});
  const sr = mr.days.at(-1).sleepScore;
  assert.ok(sr.value < 55 && ['eff', 'wake'].includes(sr.top.key), JSON.stringify(sr.top));
  assert.equal(mr.days.at(-1).sleepScore.parts.find((p) => p.key === 'wake').value, '9 Wachphasen');
  assert.ok(E.buildInsights(mr, last).some((x) => x.title === `Schlaf-Score ${sr.value} – ${sr.label}` && x.text === `Größter Abzug: ${sr.top.why}.`));
  // später eingeschlafen als sonst → Satz bei der Regelmäßigkeit
  const late = structuredClone(store);
  const ls = late.days[k].sleep;
  ls.bed += 75; ls.wake += 75;
  delete ls.levels;
  const reg = E.analyze(late, {}).days.at(-1).sleepScore.parts.find((p) => p.key === 'reg');
  assert.match(reg.why, /^\d+ Min\. später (eingeschlafen|aufgewacht) als sonst$/);
});

test('Tief- und REM-Hinweis gegen die eigene Basis statt fester Grenzen', () => {
  // jemand mit dauerhaft 10 % Tiefschlaf (früher: feste Warnung unter 12 %) – das ist sein Normal
  const base = (k) => ({ deep: 10, rem: 20 });
  const m1 = E.analyze(stageStore(21, () => ({ dur: 450, wake: 420 }), base), {});
  const d1 = m1.days.at(-1);
  assert.ok(d1.stageBase.deep.own >= 7);
  assert.ok(Math.abs(d1.stageBase.deep.mean - 11) < 1.5, `${d1.stageBase.deep.mean}`);
  const t1 = E.buildInsights(m1, m1.days.length - 1).map((x) => x.title);
  assert.ok(!t1.includes('Weniger Tiefschlaf als sonst'), t1.join(' | '));
  const deep1 = d1.sleepScore.parts.find((p) => p.key === 'deep');
  assert.ok(deep1.points >= deep1.max - 2, JSON.stringify(deep1)); // kaum Abzug fürs eigene Normal
  // letzte Nacht deutlich weniger als sonst → Hinweis und Abzug
  const m2 = E.analyze(stageStore(21, () => ({ dur: 450, wake: 420 }), (k) => (k === 20 ? { deep: 3, rem: 8 } : base(k))), {});
  const d2 = m2.days.at(-1);
  const t2 = E.buildInsights(m2, m2.days.length - 1).map((x) => x.title);
  assert.ok(t2.includes('Weniger Tiefschlaf als sonst'), t2.join(' | '));
  assert.ok(t2.includes('Weniger REM-Schlaf als sonst'), t2.join(' | '));
  const deep2 = d2.sleepScore.parts.find((p) => p.key === 'deep');
  assert.ok(deep2.points < deep2.max, JSON.stringify(deep2));
  // wenige eigene Nächte: kein Hinweis, Score nutzt die Startwerte
  const m3 = E.analyze(stageStore(4, () => ({ dur: 450, wake: 420 }), (k) => (k === 3 ? { deep: 3, rem: 8 } : base(k))), {});
  assert.ok(!E.buildInsights(m3, 3).some((x) => /als sonst/.test(x.title)));
  assert.match(m3.days.at(-1).sleepScore.parts.find((p) => p.key === 'deep').sub, /^Basis \d+ % \(lernt noch, 3 Nächte\)$/);
});

test('Chronotyp (MSF_sc) und sozialer Jetlag aus Arbeits- und freien Nächten', () => {
  // Mo–Fr 22:26–6:30, Sa/So 23:49–9:30 (länger geschlafen)
  const f = (k, date, wd) => (wd === 0 || wd === 6 ? { dur: 540, wake: 570 } : { dur: 450, wake: 390 });
  const m = E.analyze(sleepStore(28, f), {});
  const ch = E.chronotype(m.days);
  assert.ok(ch.ready);
  assert.equal(ch.msw, 148); // Mitte Arbeitstage 2:28
  assert.equal(ch.msf, 280); // Mitte frei 4:40 (279,5 gerundet)
  assert.equal(ch.jetlag, 132);
  assert.ok(ch.msfSc < ch.msf - 30, 'Nachholschlaf wird herausgerechnet');
  assert.equal(ch.type, 'mid');
  assert.equal(ch.label, 'Normaltyp');
  // gleiche Zeiten jeden Tag: kein sozialer Jetlag
  const sameModel = E.analyze(sleepStore(28, () => ({ dur: 450, wake: 390 })), {});
  const same = E.chronotype(sameModel.days);
  assert.equal(same.jetlag, 0);
  // Coach-Kontext ohne Jetlag-Hinweis: Satz endet sauber („Std.“ statt „Std..“)
  const chLine = E.coachContext(sameModel, {}).split('\n').find((l) => l.startsWith('Chronotyp:'));
  assert.match(chLine, /sozialer Jetlag 0:00 Std\.$/);
  assert.equal(same.msfSc, same.msf);
  assert.equal(same.type, 'early2'); // Mitte 2:28 (vor 2:30) → ausgeprägter Frühtyp
  // zu wenige Nächte
  const few = E.chronotype(E.analyze(sleepStore(5, f), {}).days);
  assert.equal(few.ready, false);
  // fünf Stufen, sortiert
  assert.deepEqual(E.CHRONOTYPES.map((c) => c.key), ['early2', 'early', 'mid', 'late', 'late2']);
});

test('SRI ersetzt die Konstanz: Puls-Alter, Gesundheits-Check, Einflüsse, Coach-Kontext und Tagesdetails', () => {
  const age = E.healthAge(model);
  const it = age.items.find((x) => x.key === 'sri');
  assert.ok(it, 'Faktor Schlafrhythmus');
  assert.equal(it.label, 'Schlafrhythmus');
  assert.match(it.value, /^SRI \d+$/);
  assert.ok(!age.items.some((x) => /Konstanz|consist/i.test(`${x.key} ${x.label}`)));
  const ht = E.healthTrends(model, last);
  const rh = ht.items.find((x) => x.key === 'rhythm');
  assert.equal(rh.label, 'Schlafrhythmus (SRI)');
  assert.ok(rh.value >= 0 && rh.value <= 100);
  // unregelmäßige Woche → Hinweis im Gesundheits-Check und in den Erkenntnissen
  const copy = structuredClone(store);
  Object.keys(copy.days).sort().slice(-14).forEach((k, j) => {
    const sl = copy.days[k].sleep;
    if (!sl) return;
    const sh = j % 2 ? 180 : -150;
    sl.bed += sh; sl.wake += sh;
    delete sl.levels;
  });
  const mi = E.analyze(copy, {});
  assert.ok(mi.days.at(-1).sri < 60, `SRI ${mi.days.at(-1).sri}`);
  assert.ok(E.healthTrends(mi).flags.some((f) => f.key === 'rhythm'));
  assert.ok(E.buildInsights(mi, mi.days.length - 1).some((x) => x.title === 'Unregelmäßiger Schlaf'));
  // Einfluss „Regelmäßige Schlafzeiten“ nutzt den SRI
  const inf = mi.influences.items.find((x) => x.id === 'sri');
  if (inf) assert.equal(inf.title, 'Regelmäßige Schlafzeiten');
  // Coach-Kontext: Score und SRI von Puls, als solche gekennzeichnet
  const ctx = E.coachContext(model, store.journal);
  const sc = model.days[last].sleepScore;
  assert.ok(ctx.includes(`Schlaf-Score (von Puls berechnet, 0–100): ${sc.value} (${sc.label})`));
  assert.match(ctx, /Regelmäßigkeit SRI \d+ \(7 Tage\), \d+ \(14 Tage\)/);
  assert.match(ctx, /Chronotyp: .+sozialer Jetlag \d+:\d\d Std\./);
  assert.doesNotMatch(ctx, /\.\./);
  assert.doesNotMatch(ctx, /Konstanz/);
  // Tagesdetails und Tabelle
  const dd = E.dayDetails(model, model.days[last].date, store.journal);
  assert.equal(dd.sleep.sleepScore.value, sc.value);
  assert.equal(dd.sleep.regularitySri7, model.days[last].sri);
  assert.equal(Object.keys(dd.sleep.sleepScore.parts).length, sc.parts.length);
  assert.equal(E.daysTable(model, model.days[last].date, model.days[last].date)[0].sleepScore, sc.value);
});
