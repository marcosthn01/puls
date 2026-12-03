// Tests der Auswertung: node --test tests/
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { canGunzip, decryptBox, isBox, openBox } from '../app/crypto.js';
import { makeDemoStore } from '../app/demo.js';
import * as E from '../app/engine.js';
import * as Sp from '../app/sport.js';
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

test('Zielbelastung folgt der Recovery – anfangs aus der Recovery, dann aus deinem gewohnten Training', () => {
  // erste 4 Wochen: Mitte = 5,5 + 0,125 × Recovery
  const early = model.days.filter((d) => d.target?.notes.length === 1 && d.target.notes[0] === 'learning');
  assert.ok(early.length >= 10);
  for (const d of early) assert.ok(Math.abs((d.target.low + d.target.high) / 2 - E.clamp(5.5 + 0.125 * d.recovery, 4, 19)) < 0.06, d.date);
  // danach: Training heute = C · (1 + 0,5 · (R − 50) ÷ 50), C = gewohnte (chronische) Last – mehr Recovery, mehr Ziel
  const own = model.days.filter((d) => d.target && d.load && !d.target.notes.some((n) => n !== 'low'));
  assert.ok(own.length >= 30);
  for (const d of own) assert.ok(Math.abs(d.target.trimp - d.load.chronicNow * (1 + (0.5 * (d.recovery - 50)) / 50)) <= 0.5, d.date);
  const hi = own.filter((d) => d.recovery >= 60);
  const lo = own.filter((d) => d.recovery < 50);
  assert.ok(E.mean(hi.map((d) => d.target.trimp / d.load.chronicNow)) > E.mean(lo.map((d) => d.target.trimp / d.load.chronicNow)) + 0.1);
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

test('Einflüsse finden die eingebauten Muster', () => {
  assert.ok(model.influences.ready);
  const items = model.influences.items;
  // Schlafdauer wirkt in der Demo auf die HRV: belastbar positiv; harter Vortag senkt die Recovery
  const len = items.find((x) => x.id === 'len');
  assert.ok(len && len.solid && len.diff > 0, JSON.stringify(len));
  const strain = items.find((x) => x.id === 'strain');
  assert.ok(strain && strain.diff < 0);
  // Wochenende wirkt in der Demo nur über Alkohol und späte Bettzeit – bereinigt bleibt kein belastbarer Effekt
  const weekend = items.find((x) => x.id === 'weekend');
  assert.ok(weekend && !weekend.solid && weekend.status === 'tendenz');
  for (const x of items) assert.ok(x.lo <= x.diff + 1e-9 && x.diff <= x.hi + 1e-9, x.id);
  // mit Tagebuch: dasselbe Modell, Alkohol herausgerechnet
  const withJ = E.computeInfluences(model.days, store.journal);
  assert.ok(withJ.ready && withJ.items.every((x) => ['belastbar', 'tendenz'].includes(x.status)));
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
obj = json.load(open(sys.argv[1]))
print(json.dumps([encrypt_json(obj, "test-passwort-123", iterations=1000), encrypt_json(obj, "test-passwort-123", iterations=1000, compress=False)]))
`, plain]).toString();
  // v2 (gzip, neu) und v1 (ungepackt, ältere Dateien) – beide lesbar
  const [box, boxV1] = JSON.parse(out);
  assert.deepEqual([box.v, box.z, boxV1.v, boxV1.z], [2, 'gzip', 1, undefined]);
  const { data, cache } = await openBox(box, 'test-passwort-123', null);
  assert.deepEqual(data, { hallo: 'Grüße', n: [1, 2, 3] });
  const again = await openBox(box, null, cache); // mit gespeichertem Schlüssel, ohne Passwort
  assert.deepEqual(again.data, data);
  assert.deepEqual((await openBox(boxV1, 'test-passwort-123', null)).data, data);
  await assert.rejects(openBox(box, 'falsch-falsch', null), /WRONG_PASSPHRASE/);
  await assert.rejects(openBox(box, null, null), /NEED_PASSPHRASE/);
});

test('Datenbox v2: gzip in der App, Fehler sind BAD_DATA, ohne Entpacker NO_GZIP', async () => {
  const { webcrypto } = await import('node:crypto');
  const zlib = await import('node:zlib');
  const raw = Buffer.alloc(32, 9);
  const key = await webcrypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt']);
  const iv = Buffer.alloc(12, 3);
  const seal = async (bytes, extra = {}) => ({ v: 2, z: 'gzip', ...extra, salt: 's', iter: 1, iv: iv.toString('base64'), data: Buffer.from(await webcrypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, bytes)).toString('base64') });
  const cache = { salt: 's', iter: 1, key: raw.toString('base64') };
  const obj = { days: { '2026-01-01': { rhr: 50, note: 'Grüße' } } };
  assert.deepEqual((await openBox(await seal(zlib.gzipSync(JSON.stringify(obj))), null, cache)).data, obj);
  // Kaputtes gzip oder unbekannte Packart: Inhalt kaputt, kein falsches Passwort
  await assert.rejects(openBox(await seal(Buffer.from('kein gzip')), null, cache), /BAD_DATA/);
  await assert.rejects(openBox(await seal(Buffer.from('{}'), { z: 'brotli' }), null, cache), /BAD_DATA/);
  // Eigener Schreiber (notify.mjs): sealBox mit zip → v2, ohne → v1; beides wieder lesbar
  const { sealBox } = await import('../app/crypto.js');
  const p2 = await sealBox(obj, cache, { zip: true });
  const p1 = await sealBox(obj, cache);
  assert.deepEqual([p2.v, p2.z, p1.v, p1.z], [2, 'gzip', 1, undefined]);
  assert.deepEqual((await openBox(p2, null, cache)).data, obj);
  assert.deepEqual((await openBox(p1, null, cache)).data, obj);
  // Älteres iOS ohne DecompressionStream: eigene Meldung statt „falsches Passwort“; v1 geht weiter
  const DS = globalThis.DecompressionStream;
  try {
    delete globalThis.DecompressionStream;
    assert.equal(canGunzip(), false);
    await assert.rejects(openBox(p2, null, cache), /NO_GZIP/);
    assert.deepEqual((await openBox(p1, null, cache)).data, obj);
  } finally {
    globalThis.DecompressionStream = DS;
  }
  assert.equal(canGunzip(), true);
});

test('Körper-Check: normale Tage grün, Erkältung auffällig', () => {
  const normal = E.vitals(model, last);
  assert.ok(normal.items.find((x) => x.key === 'hrv'));
  // stärkster Alarm-Tag (mit Puls-Kurve der Nacht warnt das Modell schon einen Tag früher, dann erst mit einem Signal)
  const sickIdx = model.days.reduce((best, d, k) => (d.alarm && (best < 0 || (d.ill?.p ?? 0) > (model.days[best].ill?.p ?? 0)) ? k : best), -1);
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
  // bereinigt um Schlafdauer und Wochenende bleibt der direkte Effekt (vorher steckten Bettzeit und Wochenende mit drin)
  assert.ok(alk && !alk.pending && alk.solid && alk.status === 'belastbar' && alk.diff < -3, JSON.stringify(alk));
  assert.ok(alk.hi < 0.5 && alk.lo < alk.diff);
  assert.ok(alk.effects.hrv.pct < -3);
  assert.deepEqual(E.journalImpacts(model, {}), []);
  const yesterday = E.addDays(model.days[last].date, -1);
  const j = { ...store.journal, [yesterday]: { _done: true, alkohol: true } };
  const ins = E.buildInsights(model, last, j);
  const a = ins.find((x) => x.title === 'Alkohol gestern');
  assert.ok(a, ins.map((x) => x.title).join());
  assert.match(a.text, /bereinigt um Training, Schlafdauer und Wochenende/);
  // Tendenzen werden nicht als Einsicht gezeigt
  const tend = imp.find((x) => !x.pending && !x.solid);
  if (tend) {
    const k = { ...store.journal, [yesterday]: { _done: true, [tend.id]: true } };
    assert.ok(!E.buildInsights(model, last, k).some((x) => x.title === `${tend.label} gestern`));
  }
});

test('Wochenbericht liefert Urteil und Stichpunkte', () => {
  const w = E.weeklyAssessment(model, last);
  assert.ok(['Optimal', 'Ausgewogen', 'Überlastet', 'Erholung nötig', 'Erholungswoche', 'Schwächere Woche'].includes(w.verdict.label));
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
  // P20: ohne Gewicht keine Rad-Schätzung → statt Cardio-Fitness zählen die Ausdauer-Minuten
  for (const k of ['rhr', 'sleep', 'sri', 'strength', 'steps', 'move']) assert.ok(keys.includes(k), k);
  assert.ok(!keys.includes('vo2') && !keys.includes('z13') && !keys.includes('z45'));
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
  // mit Phasen, genug Verlauf und Puls-Kurve der Nacht: alle sieben Beiträger plus Erholsamkeit, zusammen 100
  const full = model.days[last].sleepScore;
  assert.deepEqual(full.parts.map((p) => p.key).sort(), Object.keys({ ...E.SLEEP_WEIGHTS, ...E.SLEEP_EXTRA }).sort());
  assert.equal(full.parts.find((p) => p.key === 'dur').max, 33); // 35 von 105 → 33 von 100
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
  delete sl.hrLo; delete sl.hrLoAt; // ohne Puls-Kurve: nur die sieben festen Beiträger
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

// ---------------------------------------------------------------- P12: Recovery-Kern (Simulationen aus dem Audit als Tests)

function simRng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const simGauss = (r) => () => {
  let u = 0;
  for (let k = 0; k < 12; k++) u += r();
  return u - 6;
};
/** Stabile Person ohne echte Veränderung (stable_sim.mjs): lnRMSSD-Rauschen 0,10, Ruhepuls 1,8 bpm (r ≈ −0,5), Schlaf 35 Min. */
function stablePerson(seed = 7, n = 400) {
  const g = simGauss(simRng(seed));
  const days = {};
  for (let k = 0; k < n; k++) {
    const date = E.addDays('2025-01-01', k);
    const zh = g();
    const zr = -0.5 * zh + Math.sqrt(0.75) * g();
    const hrv = Math.exp(Math.log(55) + 0.1 * zh);
    const rhr = Math.round(52 + 1.8 * zr);
    const dur = (450 + 35 * g()) * 60;
    const bed = -60 + 25 * g();
    days[date] = {
      sleep: { dur: Math.round(dur), bed: Math.round(bed), wake: Math.round(bed + dur / 60 / 0.93), deep: Math.round(dur * 0.17), rem: Math.round(dur * 0.22), light: Math.round(dur * 0.61), rhr, resp: 14.5 + 0.3 * g() },
      hrv: { avg: Math.round(hrv * 10) / 10 },
      stats: { steps: 8000 },
      hr: { hist: Array.from({ length: 39 }, (_, i) => (i < 5 ? 60 : i < 9 ? 600 : i < 12 ? 120 : 0)) },
    };
  }
  return { days };
}
/** HRV mit langsamem Random Walk und echten Einbrüchen (kalman.mjs): alle 120 Tage −0,25 für 4 Nächte. */
function dipPerson(seed, n = 780) {
  const g = simGauss(simRng(seed));
  let x = Math.log(55);
  const days = {};
  const truth = [];
  for (let t = 0; t < n; t++) {
    x += 0.02 * g() - 0.02 * (x - Math.log(55));
    const dip = t % 120 >= 60 && t % 120 < 64 ? -0.25 : 0;
    truth.push(x + dip);
    const y = x + dip + 0.1 * g();
    const dur = (470 + 30 * g()) * 60;
    days[E.addDays('2024-01-01', t)] = { sleep: { dur: Math.round(dur), bed: -60, wake: Math.round(-60 + dur / 60 / 0.93), rhr: Math.round(52 + 1.5 * g()), resp: 14.5 + 0.3 * g() }, hrv: { avg: Math.round(Math.exp(y) * 10) / 10 }, stats: { steps: 8000 }, hr: { hist: Array(39).fill(0) } };
  }
  return { store: { days }, truth };
}
const DEMO120 = makeDemoStore({ now: new Date('2026-12-02T08:00:00'), days: 120 });
const demo120 = E.analyze(DEMO120, {});

test('P12 Kalman: ein Schritt filtert Rauschen, ein echter Einbruch (−0,25) kommt nach 2 Nächten an', () => {
  const r = 0.01;
  const kf = {};
  for (let t = 0; t < 60; t++) E.kalmanStep(kf, Math.log(55) + (t % 2 ? 0.1 : -0.1), r, t);
  // eine laute Nacht verschiebt das Niveau nur wenig
  const before = kf.m;
  const one = E.kalmanStep(structuredClone(kf), Math.log(55) + 0.15, r, 60);
  assert.ok(one.level - before < 0.06 && !one.acute);
  // echter Einbruch: Hinweis spätestens in Nacht 2, Niveau folgt deutlich
  const n1 = E.kalmanStep(kf, Math.log(55) - 0.25, r, 60);
  const n2 = E.kalmanStep(kf, Math.log(55) - 0.25, r, 61);
  assert.ok(n1.acute || n2.acute);
  assert.ok(before - n2.level >= 0.15, `Reaktion ${before - n2.level}`);
  assert.ok(n2.prior > n2.level);
});

test('P12 Kalman: eine normale Nacht nach einem tiefen Einbruch ist kein neuer Einbruch', () => {
  const r = 0.01;
  const kf = {};
  for (let t = 0; t < 60; t++) E.kalmanStep(kf, Math.log(55) + (t % 2 ? 0.1 : -0.1), r, t);
  const dip = E.kalmanStep(kf, Math.log(55) - 0.5, r, 60);
  assert.ok(dip.acute && dip.expected === dip.prior);
  const back = E.kalmanStep(kf, Math.log(55), r, 61);
  assert.equal(back.acute, false);
  assert.equal(back.two, null);
  // zwei mäßig tiefe Nächte zusammen: Hinweis, gemessen am Niveau vor der ersten Nacht
  const kf2 = {};
  for (let t = 0; t < 60; t++) E.kalmanStep(kf2, Math.log(55) + (t % 2 ? 0.1 : -0.1), r, t);
  const ref = kf2.m;
  const a = E.kalmanStep(kf2, Math.log(55) - 0.22, r, 60);
  const b = E.kalmanStep(kf2, Math.log(55) - 0.22, r, 61);
  assert.ok(!a.acute && b.acute && b.two < b.nu);
  assert.equal(b.expected, ref);
});

test('P12 Uhr nur jede zweite Nacht getragen: HRV-Filter lernt trotzdem', () => {
  const s = structuredClone(DEMO120);
  Object.keys(s.days).sort().forEach((k, j) => {
    if (j % 2) {
      if (s.days[k].hrv) delete s.days[k].hrv.avg;
      if (s.days[k].sleep) delete s.days[k].sleep.hrv;
    }
  });
  const m = E.analyze(s, {});
  const d = m.days.at(-1);
  assert.ok(d.base.hrvDays >= E.RECOVERY.calibNights);
  assert.equal(d.recMethod, 'kalman');
  assert.ok(d.base.r > 0);
  // nie ein akuter Hinweis, wenn die Nacht über dem Erwarteten liegt
  for (const x of [...m.days, ...demo120.days]) if (x.hrvAcute) assert.ok(x.hrv < x.hrvExpected, x.date);
});

test('P12 Kalman (kalman.mjs): genauer als die Einzelnacht, erkennt echte Einbrüche nach 2 Nächten, kaum Fehl-Hinweise', () => {
  let se1 = 0;
  let seK = 0;
  let cnt = 0;
  let dips = 0;
  let seen = 0;
  let hinted = 0;
  let fa = 0;
  let nights = 0;
  const react = [];
  for (const seed of [1, 2, 3, 4, 5, 6]) {
    const { store: s, truth } = dipPerson(seed);
    const m = E.analyze(s, { birthYear: 1990 });
    m.days.forEach((d, t) => {
      if (t < 90 || !d.hrvLevel) return;
      se1 += (Math.log(d.hrv) - truth[t]) ** 2;
      seK += (Math.log(d.hrvLevel) - truth[t]) ** 2;
      cnt++;
      if (!(t % 120 >= 58 && t % 120 < 70)) {
        nights++;
        if (d.hrvAcute) fa++;
      }
    });
    for (let t = 180; t < m.days.length - 2; t += 120) {
      dips++;
      const acute = m.days[t].hrvAcute || m.days[t + 1].hrvAcute;
      const z = m.days[t + 1].comps.find((c) => c.key === 'hrv')?.z;
      if (acute) hinted++;
      if (acute || z <= -1) seen++;
      react.push(Math.log(m.days[t + 1].hrvLevel) - Math.log(m.days[t - 1].hrvLevel));
    }
  }
  const rmse1 = Math.sqrt(se1 / cnt);
  const rmseK = Math.sqrt(seK / cnt);
  assert.ok(rmseK < 0.7 * rmse1, `RMSE Filter ${rmseK.toFixed(3)} vs. Einzelnacht ${rmse1.toFixed(3)}`);
  assert.ok(E.mean(react) <= -0.15, `Reaktion nach 2 Nächten ${E.mean(react).toFixed(3)} (wahr −0,25)`);
  assert.ok(seen / dips >= 0.8, `erkannt ${seen}/${dips}`);
  assert.ok(hinted / dips >= 0.6, `Hinweis ${hinted}/${dips}`);
  assert.ok(fa / nights < 0.03, `Fehl-Hinweise ${(100 * fa / nights).toFixed(1)} %`);
});

test('P12 stabile Person (stable_sim.mjs): selten Zonenwechsel, höchstens 2 rote Tage', () => {
  const m = E.analyze(stablePerson(7), { birthYear: 1990, sleepNeed: 480 });
  const ds = m.days.slice(60);
  assert.equal(ds.length, 340);
  let flips = 0;
  for (let k = 1; k < ds.length; k++) if (ds[k].zone !== ds[k - 1].zone) flips++;
  const red = ds.filter((d) => d.zone === 'red').length;
  assert.ok(flips / (ds.length - 1) < 0.25, `Zonenwechsel ${flips}`);
  assert.ok(red <= 2, `rote Tage ${red}`);
  assert.ok(ds.every((d) => d.recMethod === 'kalman'));
  // ohne echte Veränderung kaum Alarm und kaum akute Hinweise
  assert.ok(ds.filter((d) => d.alarm).length <= 2);
  assert.ok(ds.filter((d) => d.hrvAcute).length <= 10);
  // einzelne Warn-Hinweise (Ruhepuls, Atmung) nur bei deutlichen Signalen – und nie mit „+0 über normal“
  let single = 0;
  for (const d of ds) {
    for (const x of E.buildInsights(m, d.i)) {
      if (x.title === 'Ruhepuls erhöht' || x.title === 'Atemfrequenz erhöht') single++;
      if (x.title === 'Ruhepuls erhöht') assert.ok(Math.round(d.rhr - d.base.rhr.mean) >= 1, d.date);
      if (x.title === 'Atemfrequenz erhöht') assert.ok(d.respDelta > 0, d.date);
    }
  }
  assert.ok(single <= 20, `Einzel-Hinweise ${single}`);
});

test('P12 Gewichte (weights.mjs): Schlaf erklärt mindestens 20 % der Recovery-Schwankung', () => {
  const sh = E.recoveryShares(demo120, demo120.days.length - 1, 120);
  assert.ok(sh && sh.n >= 60, JSON.stringify(sh));
  assert.ok(sh.shares.sleep >= 0.2, `Schlaf ${sh.shares.sleep}`);
  assert.ok(sh.shares.hrv > sh.shares.rhr, 'HRV bleibt der größte Faktor');
  const total = Object.values(sh.shares).reduce((s, v) => s + v, 0);
  assert.ok(Math.abs(total - 1) < 1e-9);
  // auch bei der stabilen Person (nur Rauschen) trägt Schlaf mindestens 20 %
  const ms = E.analyze(stablePerson(7), { birthYear: 1990, sleepNeed: 480 });
  assert.ok(E.recoveryShares(ms, ms.days.length - 1, 340).shares.sleep >= 0.2);
});

test('P12 Demo: Ø Recovery 50–62, Unsicherheit sichtbar, Punkte ergeben die Recovery', () => {
  for (const m of [model, demo120]) {
    const recs = m.days.map((d) => d.recovery).filter(E.isNum);
    const avg = E.mean(recs);
    assert.ok(avg >= 50 && avg <= 62, `Ø ${avg}`);
    for (const d of m.days) {
      if (d.recovery == null) continue;
      assert.ok(d.recUnc >= 2 && d.recUnc <= 20, `± ${d.recUnc}`);
      if (d.recMethod !== 'kalman' || d.recoveryRaw != null || d.recovery <= 1 || d.recovery >= 99) continue;
      const sum = E.recNeutral() + d.comps.reduce((s, c) => s + c.pts, 0) + d.penalties.reduce((s, p) => s + p.pts, 0);
      assert.ok(Math.abs(sum - d.recovery) <= 0.51, `${d.date}: ${sum} vs ${d.recovery}`);
    }
  }
  const d = demo120.days.at(-1);
  assert.equal(d.recMethod, 'kalman');
  assert.ok(d.comps.find((c) => c.key === 'hrv').level > 0);
  assert.equal(E.recNeutral().toFixed(1), (100 * E.normCdf(E.RECOVERY.offset)).toFixed(1));
});

test('P12 Basis ohne Krankheitsphase (v3.mjs): nach der Demo-Erkältung höchstens 3 Punkte mehr Recovery', () => {
  const pos = Object.entries(DEMO120.journal).filter(([, e]) => e.krank).map(([s]) => ({ s, src: 'journal' }));
  const illness = { pos, neg: [], conf: {} };
  const A = E.analyze({ ...DEMO120, illness }, {});
  const ep = A.illness.episodes[0];
  assert.ok(ep, 'Erkältung als Episode');
  const o = A.index[ep.s];
  const end = A.index[ep.e];
  // Infekt-Phase ist maskiert (−3 … +5) und fließt nicht in die Basis
  for (let k = o - 3; k <= end + 5; k++) assert.ok(A.days[k].masked, A.days[k].date);
  // Vergleich: dieselben Daten ohne die Messwerte der Infekt-Phase
  const copy = structuredClone(DEMO120);
  for (let k = o - 3; k <= end + 5; k++) {
    const day = copy.days[A.days[k].date];
    if (day.hrv) delete day.hrv.avg;
    delete day.sleep.hrv;
    delete day.sleep.rhr;
    delete day.sleep.resp;
    if (day.stats) delete day.stats.rhr;
    if (day.hr) delete day.hr.rhr;
  }
  const B = E.analyze({ ...copy, illness }, {});
  let maxUp = -99;
  for (let i = end + 6; i < Math.min(A.days.length, end + 36); i++) {
    const a = A.days[i].recovery;
    const b = B.days[i].recovery;
    if (a != null && b != null) maxUp = Math.max(maxUp, a - b);
  }
  assert.ok(maxUp <= 3, `höchstens ${maxUp} Punkte höher`);
});

test('P12 Ein Alarmsystem: Infekt-Modell plus Last, Coach zeigt dieselbe Zone wie der Ring', () => {
  const pos = Object.entries(DEMO120.journal).filter(([, e]) => e.krank).map(([s]) => ({ s, src: 'journal' }));
  for (const m of [demo120, E.analyze({ ...DEMO120, illness: { pos, neg: [], conf: {} } }, {})]) {
    let alarms = 0;
    m.days.forEach((d, i) => {
      if (d.recovery == null) return;
      const level = d.ill?.level ?? 0;
      assert.equal(d.alarm, level >= 3 || (level >= 2 && d.load?.ratio > 1.5), d.date);
      assert.equal(d.flags.load, !!(d.load?.ratio > 1.5));
      const sig = new Set((d.ill?.signals || []).map((s) => s.key));
      assert.equal(d.flags.rhrUp, sig.has('rhr'));
      assert.equal(d.flags.hrvDown, sig.has('hrv'));
      if (d.alarm) {
        alarms++;
        assert.ok(d.recovery <= 33 && d.zone === 'red', d.date);
      } else if (level >= 2) assert.ok(d.recovery <= 55, d.date);
      const c = E.buildCoach(m, i, { isToday: false });
      assert.equal(c.state, d.zone, d.date);
      if (d.alarm || level >= 2) assert.equal(c.plan, E.buildCoach({ ...m, days: m.days.map((x, k) => (k === i ? { ...x, zone: 'red', alarm: true } : x)) }, i, { isToday: false }).plan);
    });
    assert.ok(alarms >= 1, 'die Demo-Erkältung löst Alarm aus');
  }
});

test('P12 Wenig Historie: bisheriger Rechenweg, grobe Unsicherheit, dann Kalman', () => {
  const m = E.analyze(makeDemoStore({ now: NOW, days: 30 }), {});
  const early = m.days.filter((d) => d.recovery != null && d.base.hrvDays < E.RECOVERY.calibNights);
  assert.ok(early.length >= 5);
  for (const d of early) {
    assert.equal(d.recMethod, 'simple');
    assert.ok(d.base.calibrating);
    assert.ok(d.recUnc >= 6);
  }
  assert.equal(m.days.at(-1).recMethod, 'kalman');
  // Anteile erst ab 14 Tagen mit Filter
  const kalmanDays = m.days.filter((d) => d.recMethod === 'kalman' && d.recovery != null && !d.masked).length;
  assert.equal(E.recoveryShares(m, m.days.length - 1) == null, kalmanDays < 14);
  const short = E.analyze(makeDemoStore({ now: NOW, days: 20 }), {});
  assert.equal(E.recoveryShares(short, short.days.length - 1), null);
});

test('P12 Änderung unter der kleinsten bedeutsamen Änderung heißt „unverändert“', () => {
  const mk = (vals) => ({ days: vals.map((v) => ({ recovery: v })) });
  const flat = [60, 62, 58, 61, 59, 60, 61, 59, 60, 62];
  const same = E.recoveryChange(mk([...flat, 62]), flat.length);
  assert.equal(same.same, true);
  assert.equal(same.text, 'unverändert');
  assert.equal(same.swc, E.RECOVERY.swcMin);
  const up = E.recoveryChange(mk([...flat, 74]), flat.length);
  assert.equal(up.same, false);
  assert.equal(up.text, '+12 seit gestern');
  const down = E.recoveryChange(mk([...flat, 50]), flat.length);
  assert.equal(down.text, '−12 seit gestern');
  // große eigene Streuung → größere Schwelle
  const wild = [30, 80, 35, 85, 40, 75, 30, 90, 35, 80];
  assert.ok(E.recoveryChange(mk([...wild, 72]), wild.length).same);
  assert.equal(E.recoveryChange(mk([null, 50]), 1), null);
});

test('P12 Treiber, Coach-Kontext und Tagesdetails nutzen echte Punkte', () => {
  const i = demo120.days.length - 1;
  const d = demo120.days[i];
  const dr = E.recoveryDrivers(d);
  for (const c of d.comps) {
    const x = dr.find((y) => y.key === c.key);
    assert.equal(x.impact, c.pts);
    assert.equal(x.neutral, Math.abs(c.z) < E.RECOVERY.swc);
  }
  for (let k = 1; k < dr.length; k++) assert.ok(Math.abs(dr[k - 1].impact) >= Math.abs(dr[k].impact));
  const ctx = E.coachContext(demo120, DEMO120.journal);
  assert.match(ctx, new RegExp(`Recovery ${d.recovery} % ± ${d.recUnc}`));
  assert.match(ctx, /gefiltertes Niveau \d+ ms/);
  assert.match(ctx, /[+−]\d+ Punkte/);
  const dd = E.dayDetails(demo120, d.date, DEMO120.journal);
  assert.equal(dd.recovery.uncertainty ?? dd.uncertainty, d.recUnc);
});

test('P12 Akuter HRV-Einbruch: eigener Hinweis, wenn kein Alarm', () => {
  const i = demo120.days.findIndex((d) => d.hrvAcute && !d.alarm && d.recovery != null);
  assert.ok(i > 0, 'Demo enthält eine Alkohol-Nacht mit akutem Einbruch');
  const ins = E.buildInsights(demo120, i, DEMO120.journal);
  assert.ok(ins.some((x) => x.title === 'HRV heute deutlich unter deinem Verlauf'), JSON.stringify(ins.map((x) => x.title)));
  assert.ok(demo120.days[i].hrvExpected > demo120.days[i].hrv);
});

test('P14 Treiber: Pfeil zeigt die Richtung des Werts, die Farbe die Bewertung', () => {
  for (const d of demo120.days.slice(-40)) {
    for (const x of E.recoveryDrivers(d)) {
      assert.ok(['up', 'down', 'flat'].includes(x.dir), `${x.key}: ${x.dir}`);
      const n = Number(String(x.label).match(/[+−-]?\d+(?:,\d+)?/)?.[0]?.replace('−', '-').replace(',', '.'));
      if (x.key === 'hrv' || x.key === 'rhr') {
        // Vorzeichen im Text und Pfeil passen zusammen
        if (n > 0) assert.equal(x.dir, 'up', x.label);
        if (n < 0) assert.equal(x.dir, 'down', x.label);
      }
    }
  }
  // höherer Ruhepuls: Pfeil hoch, Bewertung schlecht
  const d = { comps: [{ key: 'rhr', value: 60, ref: 54, z: 2, pts: -8 }, { key: 'hrv', value: 40, level: 40, ref: 50, z: -1.5, pts: -6 }], penalties: [{ key: 'temp', delta: 0.6, points: 4 }] };
  const dr = Object.fromEntries(E.recoveryDrivers(d).map((x) => [x.key, x]));
  assert.equal(dr.rhr.dir, 'up');
  assert.equal(dr.rhr.good, false);
  assert.equal(dr.hrv.dir, 'down');
  assert.equal(dr.temp.dir, 'up');
});

// ---------------------------------------------------------------- P15: Wochen-Urteil aus den Tabellen-Deltas, Körperwerte mit Ursachen

/** 14 einfache Tage: Vorwoche ``a``, aktuelle Woche ``b`` (je {recovery, hrv, rhr, sleepMin, strain}). */
function weekModel(a, b) {
  const days = [];
  for (let k = 0; k < 14; k++) {
    const v = k < 7 ? a : b;
    const date = E.addDays('2026-11-01', k);
    days.push({ i: k, date, ...v, zone: E.zoneOf(v.recovery), acts: [], need: { total: 480, debt: 0 }, load: null, stats: {} });
  }
  return { days, index: Object.fromEntries(days.map((d, k) => [d.date, k])) };
}

test('P15 Wochen-Urteil: 4 rote Kernwerte sind nie „Ausgewogen“', () => {
  const good = { recovery: 72, hrv: 60, rhr: 50, sleepMin: 470, strain: 10 };
  const worse = { recovery: 56, hrv: 50, rhr: 55, sleepMin: 410, strain: 10 };
  const w = E.weeklyAssessment(weekModel(good, worse), 13);
  // dieselben Farben wie die Tabelle in der App (U.changeTone): alle vier Kernwerte rot
  assert.deepEqual(w.rows.filter((x) => x.core).map((x) => x.tone), ['down', 'down', 'down', 'down']);
  assert.equal(w.reds, 4);
  assert.notEqual(w.verdict.label, 'Ausgewogen');
  assert.notEqual(w.verdict.label, 'Optimal');
  assert.equal(w.verdict.label, 'Schwächere Woche');
  assert.match(w.verdict.text, /Recovery, HRV, Ruhepuls und Schlaf waren alle schlechter/);
  // zwei rote reichen schon
  const two = E.weeklyAssessment(weekModel(good, { ...good, hrv: 50, rhr: 55 }), 13);
  assert.equal(two.reds, 2);
  assert.equal(two.verdict.label, 'Schwächere Woche');
  // ein roter: „Ausgewogen“, aber ehrlich mit dem einen Wert; Strain zählt nicht (neutral)
  const one = E.weeklyAssessment(weekModel(good, { ...good, sleepMin: 410, strain: 16 }), 13);
  assert.equal(one.reds, 1);
  assert.equal(one.verdict.label, 'Ausgewogen');
  assert.match(one.verdict.text, /nur Schlaf/);
  // alles gleich und gut: „Optimal“
  assert.equal(E.weeklyAssessment(weekModel(good, good), 13).verdict.label, 'Optimal');
});

test('P15 Woche und Monat laufen auseinander: steht ausdrücklich da', () => {
  const rows = [{ key: 'recovery', delta: -8 }];
  const days = [];
  for (let k = 0; k < 60; k++) days.push({ i: k, date: E.addDays('2026-10-01', k), recovery: k < 30 ? 50 : 62, hrv: k < 30 ? 50 : 55, rhr: 52, sleepMin: 450, strain: 8, zone: 'yellow', acts: [], stats: {} });
  const m = { days };
  const n = E.weekMonthNote(m, 59, { label: 'Schwächere Woche', tone: 'warn' }, rows);
  assert.ok(n, 'schwache Woche im Aufwärtstrend');
  assert.match(n.text, /^Woche und Monat laufen auseinander: Diese Woche liegt deine Recovery 8 Punkte unter der Vorwoche, über 30 Tage aber 12 Punkte über dem Vormonat/);
  assert.match(n.text, /Ausrutscher/);
  // gleiche Richtung: kein Satz
  assert.equal(E.weekMonthNote(m, 59, { label: 'Optimal', tone: 'good' }, [{ key: 'recovery', delta: 5 }]), null);
  // ohne Vormonat: kein Satz
  assert.equal(E.weekMonthNote({ days: days.slice(30) }, 29, { label: 'Schwächere Woche', tone: 'warn' }, rows), null);
  // Vormonat mit zu wenig Nächten (unter 14): kein Satz – ein einzelner Tag ist kein Monat
  assert.equal(E.weekMonthNote({ days: days.slice(20) }, 39, { label: 'Schwächere Woche', tone: 'warn' }, rows), null);
  assert.ok(E.weekMonthNote({ days: days.slice(14) }, 45, { label: 'Schwächere Woche', tone: 'warn' }, rows));
  // bessere (nicht „gute“) Woche im Abwärtstrend
  const down = days.map((d, k) => ({ ...d, recovery: k < 30 ? 62 : 50 }));
  const up = E.weekMonthNote({ days: down }, 59, { label: 'Ausgewogen', tone: 'info' }, [{ key: 'recovery', delta: 6 }]);
  assert.match(up.text, /eine bessere Woche dreht den Trend noch nicht\.$/);
});

/** Demo-Modell mit erzwungenem Ruhepuls-Ausreißer heute (und ruhigem Vortag ohne Einträge). */
function rhrOutlier() {
  const m = structuredClone(model);
  const bv = E.bodyValues(m, last);
  const rhr = bv.items.find((x) => x.key === 'rhr');
  m.days[last].rhr = Math.round(rhr.hi + 5);
  m.days[last].ill = { ...(m.days[last].ill || {}), confounders: [] };
  m.days[last - 1].strain = 5;
  return m;
}

test('P15 Körperwerte: 7 Nächte im eigenen Band, Ausreißer markiert', () => {
  const bv = E.bodyValues(model, last);
  assert.ok(bv.items.length >= 3);
  for (const x of bv.items) {
    assert.equal(x.nights.length, 7);
    assert.equal(x.nights[6].date, model.days[last].date);
    if (x.status !== 'na' && x.status !== 'none') assert.ok(x.lo < x.hi, x.key);
  }
  // Band und Bewertung von heute wie im Körper-Check
  const v = E.vitals(model, last);
  for (const it of v.items) {
    const b = bv.items.find((x) => x.key === it.key);
    assert.equal(b.status, it.status, it.key);
    if (it.lo != null) assert.ok(Math.abs(b.lo - it.lo) < 1e-9);
  }
  assert.equal(bv.outside, v.outside);
});

test('P15 Ursachen: Alkohol am Vortag passt zum hohen Ruhepuls', () => {
  const m = rhrOutlier();
  const yesterday = E.addDays(m.days[last].date, -1);
  // ohne Einträge: auffällig, aber keine Ursache
  const none = E.bodyValues(m, last, { journal: {} });
  assert.ok(none.items.find((x) => x.key === 'rhr').bad);
  assert.deepEqual(none.today.causes, []);
  assert.equal(E.bodyLine(none), `${none.outside} ${none.outside === 1 ? 'Körperwert' : 'Körperwerte'} auffällig (${none.today.bad.join(', ')}).`);
  // Alkohol gestern (Morgen-Check): wahrscheinliche Ursache
  const j = { [yesterday]: { _done: true, alkohol: true } };
  const bv = E.bodyValues(m, last, { journal: j });
  const rhr = bv.items.find((x) => x.key === 'rhr');
  assert.deepEqual(rhr.nights[6].causes.map((c) => c.key), ['alkohol']);
  assert.deepEqual(bv.today.causes.map((c) => c.key), ['alkohol']);
  assert.match(E.bodyLine(bv), /Körperwerte? auffällig \(.*Ruhepuls.*\) – passt zu Alkohol gestern\.$/);
  // zwei Gläser aus dem Schnell-Log: Menge im Satz
  const j2 = { [yesterday]: { alkohol: true, _t: { alkohol: ['19:30', '21:00'] } } };
  assert.match(E.bodyLine(E.bodyValues(m, last, { journal: j2 })), /passt zu 2 Gläsern Alkohol gestern/);
  // Sauna hebt den Ruhepuls, Kälte nicht (keine Ursache)
  assert.match(E.bodyLine(E.bodyValues(m, last, { journal: { [yesterday]: { _done: true, sauna: true } } })), /passt zu Sauna gestern/);
  assert.deepEqual(E.bodyValues(m, last, { journal: { [yesterday]: { _done: true, kalt: true } } }).today.causes, []);
  // harter Vortag (Strain ≥ 14) zählt auch ohne Eintrag
  m.days[last - 1].strain = 16.2;
  assert.match(E.bodyLine(E.bodyValues(m, last, { journal: {} })), /passt zu hartem Training gestern/);
  // Server ohne Tagebuch: Alkohol aus dem Infekt-Modell (Störfaktor der Nacht) reicht
  m.days[last - 1].strain = 5;
  m.days[last].ill.confounders = [{ key: 'alkohol', label: 'Alkohol am Abend', text: '' }];
  assert.match(E.bodyLine(E.bodyValues(m, last)), /passt zu Alkohol gestern/);
  // ältere Nacht: „am Vortag“
  assert.equal(E.causeText([{ dat: 'Alkohol' }, { dat: 'Sauna' }], { today: false }), 'passt zu Alkohol und Sauna am Vortag');
});

test('P15 Ursachen nur in passender Richtung: hohe HRV braucht keine Erklärung', () => {
  const m = structuredClone(model);
  const hrv = E.bodyValues(m, last).items.find((x) => x.key === 'hrv');
  m.days[last].hrv = hrv.hi + 15; // besser als normal
  const yesterday = E.addDays(m.days[last].date, -1);
  const bv = E.bodyValues(m, last, { journal: { [yesterday]: { _done: true, alkohol: true } } });
  const it = bv.items.find((x) => x.key === 'hrv');
  assert.equal(it.status, 'high');
  assert.equal(it.bad, false);
  assert.deepEqual(it.nights[6].causes, []);
  assert.ok(!bv.today.bad.includes('HRV'));
});

// ------------------------------------------------------------------ P16: Bedarf aus Trainings-kcal statt Strain-Faktor

test('P16: Keytel 2005 (ohne VO2max) – Koeffizienten und Netto über Ruheumsatz', () => {
  const man = { kg: 80, age: 35, sex: 'male', bmr: 1780 };
  // Mann: (−55,0969 + 0,6309·HF + 0,1988·kg + 0,2017·Alter) / 4,184 kcal/min
  assert.ok(Math.abs(E.keytelKcalMin(150, man) - (-55.0969 + 0.6309 * 150 + 0.1988 * 80 + 0.2017 * 35) / 4.184) < 1e-9);
  assert.ok(Math.abs(E.keytelKcalMin(150, man) - 14.94) < 0.01);
  // Frau: (−20,4022 + 0,4472·HF − 0,1263·kg + 0,074·Alter) / 4,184
  const woman = { kg: 60, age: 30, sex: 'female', bmr: 1350 };
  assert.ok(Math.abs(E.keytelKcalMin(150, woman) - (-20.4022 + 0.4472 * 150 - 0.1263 * 60 + 0.074 * 30) / 4.184) < 1e-9);
  // netto: Ruheumsatz (Grundumsatz je Minute) ist schon in der Alltagsbasis
  assert.ok(Math.abs(E.netKcalMin(150, man) - (E.keytelKcalMin(150, man) - 1780 / 1440)) < 1e-9);
  assert.equal(E.netKcalMin(40, man), 0);
  // Trainingslast: nur Minuten ab Zone 1, Schweiß 0,5–1,0 L je Stunde nach Zone
  const S = { maxHr: 185, sex: 'male', age: 35 };
  const bin = (bpm) => Math.floor((bpm - E.HR_BIN_START) / E.HR_BIN_WIDTH);
  const hist = new Array(40).fill(0);
  hist[bin(62)] = 800; // Ruhe/Alltag zählt nicht
  hist[bin(142)] = 60; // 1 Std. Zone 2
  const load = E.trainingLoad({ rhrRef: 55, raw: { hr: { hist } }, acts: [] }, S, man);
  assert.equal(load.min, 60);
  assert.equal(load.kcal, Math.round(60 * E.netKcalMin(142.5, man)));
  assert.equal(load.sweat, E.SWEAT_L_H[1]);
  // ohne Tagespuls: aus den Aktivitäten (Ø-Puls × Dauer)
  const acts = E.trainingLoad({ rhrRef: 55, raw: {}, acts: [{ avgHr: 150, dur: 3600 }, { avgHr: 90, dur: 3600 }] }, S, man);
  assert.equal(acts.min, 60);
  assert.equal(acts.kcal, Math.round(60 * E.netKcalMin(150, man)));
});

{
  // Heutiger Tag mit eigenem Tagespuls: Strain 10 bzw. 14 aus Minuten bei 140 bpm, ohne Garmin-Tagesverbrauch
  const S = model.settings;
  const d = model.days[last];
  const bin = (bpm) => Math.floor((bpm - E.HR_BIN_START) / E.HR_BIN_WIDTH);
  const base = new Array(40).fill(0);
  base[bin(58)] = 600;
  base[bin(75)] = 500;
  base[bin(95)] = 60;
  const trimp = (h) => E.trimpFromHist(h, d.rhrRef, S.maxHr, S.sex);
  const dayWith = (hist, extra = {}) => {
    const day = { ...d, strain: E.strainFromTrimp(trimp(hist)), acts: [], stats: { ...d.stats, kcal: undefined }, raw: { ...d.raw, hr: { ...d.raw.hr, hist } }, ...extra };
    return { ...model, days: [...model.days.slice(0, last), day] };
  };
  const withStrain = (target) => {
    const hist = [...base];
    const k = bin(140);
    const mid = E.HR_BIN_START + k * E.HR_BIN_WIDTH + E.HR_BIN_WIDTH / 2;
    hist[k] = (E.trimpFromStrain(target) - trimp(base)) / E.trimpWeight((mid - d.rhrRef) / (S.maxHr - d.rhrRef), S.sex);
    return dayWith(hist);
  };
  const prof = { weight: 80, height: 180, goal: 'muskeln' };

  test('P16: Strain 14 gegenüber 10 ergibt mindestens +450 kcal Bedarf (gemacht und geplant)', () => {
    const m10 = withStrain(10);
    const m14 = withStrain(14);
    assert.ok(Math.abs(m10.days[last].strain - 10) < 0.05 && Math.abs(m14.days[last].strain - 14) < 0.05);
    // abends (keine geplante Einheit mehr): nur das gemachte Training
    const a = E.nutritionPlan(m10, last, prof, {}, { partial: true, nowMin: 21 * 60 });
    const b = E.nutritionPlan(m14, last, prof, {}, { partial: true, nowMin: 21 * 60 });
    assert.equal(a.trainPlanKcal, 0);
    assert.ok(b.burn - a.burn >= 450, `Verbrauch ${a.burn} → ${b.burn}`);
    assert.ok(b.kcal - a.kcal >= 450, `Bedarf ${a.kcal} → ${b.kcal}`);
    assert.equal(b.alltag, a.alltag); // die Alltagsbasis hängt nicht vom heutigen Training ab
    // der alte Faktor (1 + 0,03·ΔStrain, max. +25 %) hätte hier höchstens 12 % gebracht
    assert.ok(b.burn - a.burn > a.alltag * 0.12);
    // morgens: geplante Einheit bis zum Ziel-Strain (Zone 2) – Ziel 14 statt 10
    const rest = dayWith(base);
    const plan = (lo, hi) => ({ ...rest, days: [...rest.days.slice(0, last), { ...rest.days[last], target: { ...d.target, low: lo, high: hi } }] });
    const p10 = E.nutritionPlan(plan(9, 11), last, prof, {}, { partial: true, nowMin: 8 * 60 });
    const p14 = E.nutritionPlan(plan(13, 15), last, prof, {}, { partial: true, nowMin: 8 * 60 });
    assert.ok(p14.trainPlanKcal - p10.trainPlanKcal >= 450, `${p10.trainPlanKcal} → ${p14.trainPlanKcal}`);
    assert.ok(p14.kcal - p10.kcal >= 450, `${p10.kcal} → ${p14.kcal}`);
    assert.match(p14.basis, /geplante Einheit bis Strain 14,0/);
    // ab 20 Uhr plant Puls keine Einheit mehr ein
    assert.equal(E.nutritionPlan(plan(13, 15), last, prof, {}, { partial: true, nowMin: 21 * 60 }).trainPlanKcal, 0);
    // Getränke: mehr Training → mehr Schweiß → höheres Getränkeziel
    assert.ok(b.sweat > a.sweat && b.water > a.water);
  });

  test('P16: Garmins Tagesverbrauch ist nur Alltagsbasis – Training zählt nicht doppelt', () => {
    const person = { kg: 80, age: S.age, sex: S.sex };
    const ref = E.nutritionPlan(model, last, prof, {}, { partial: false });
    person.bmr = ref.bmr;
    // Garmin rechnet das Training schon in den Tagesverbrauch ein: 2.400 kcal Alltag + Puls' Trainings-kcal
    const days = model.days.map((x, k) => (k < last ? { ...x, stats: { ...x.stats, kcal: 2400 + E.trainingLoad(x, S, person).kcal } } : x));
    const m = { ...withStrain(14), days: [...days.slice(0, last), withStrain(14).days[last]] };
    const p = E.nutritionPlan(m, last, prof, {}, { partial: true, nowMin: 21 * 60 });
    assert.ok(Math.abs(p.base - 2400) <= 1, `Alltagsbasis ${p.base}`);
    assert.ok(Math.abs(p.burn - (2400 + p.trainDoneKcal)) <= 1);
    assert.match(p.basis, /Alltagsbasis 2\.400 kcal \(Garmin-Messung ohne Training\)/);
    // vergangener Tag: der gemessene Tag selbst (Garmin-Gesamt), Training nicht noch einmal oben drauf
    const k = model.days.findIndex((x, j) => j > 20 && j < last && x.acts.length && (x.zoneMin?.[1] ?? 0) > 20);
    const past = E.nutritionPlan(m, k, prof, {}, { partial: false });
    assert.equal(past.burn, m.days[k].stats.kcal);
    assert.ok(past.trainKcal > 0);
    // heute mit Garmin-Wert über der Prognose: der Messwert gilt
    const high = { ...m, days: [...m.days.slice(0, last), { ...m.days[last], stats: { ...m.days[last].stats, kcal: 6000 } }] };
    const h = E.nutritionPlan(high, last, prof, {}, { partial: true, nowMin: 21 * 60 });
    assert.equal(h.burn, 6000);
    assert.match(h.basis, /Garmin misst heute schon mehr/);
  });
}

test('P16-Review: Coach rechnet wie die App – ab 20 Uhr keine geplante Einheit, Kraft unter Zone 1 ist kein „kein Training“', () => {
  const prof = { weight: 80, height: 180, goal: 'muskeln' };
  const line = (nowMin) => E.coachContext(model, {}, last, prof, '', { nowMin }).split('\n').find((l) => l.startsWith('## Ernährung heute'));
  const app = (nowMin) => E.nutritionPlan(model, last, prof, {}, { partial: true, nowMin });
  // Ziel-Strain noch nicht erreicht: morgens mit Einheit, abends ohne – Coach und App gleich
  assert.ok(model.days[last].strain < model.days[last].target.low);
  assert.match(line(8 * 60), /geplante Einheit/);
  assert.doesNotMatch(line(21 * 60), /geplante Einheit/);
  assert.match(line(8 * 60), new RegExp(`: ${app(8 * 60).kcal} kcal,`));
  assert.match(line(21 * 60), new RegExp(`: ${app(21 * 60).kcal} kcal,`));
  // abends zählen auch keine geplanten Trainingsminuten mehr
  const late = app(21 * 60);
  const doneMin = Math.round(model.days[last].acts.reduce((s, a) => s + a.dur / 60, 0));
  assert.equal(late.trainMin, doneMin);
  assert.ok(app(8 * 60).trainMin > doneMin);
  // Krafttraining mit Puls unter Zone 1: Training wird genannt, bringt aber keine Extra-kcal
  assert.ok(model.days[last].acts.length && late.trainDoneKcal < 10); // Demo: Kraft mit Ø 110 bpm
  assert.match(late.basis, /Training ohne Extra-kcal \(Puls unter Zone 1\)/);
});

// ---------------------------------------------------------------- P17: Trainingslast neu

test('P17 Doppelter Trainingsumfang ergibt ein Verhältnis über 1,5 (nur Training, entkoppelte EWMA)', () => {
  const s = structuredClone(DEMO120);
  const n = demo120.days.length - 1;
  for (let k = n - 7; k < n; k++) {
    const day = s.days[demo120.days[k].date];
    if (day.acts) day.acts = [...day.acts, ...day.acts.map((a) => ({ ...a, id: a.id + 5000 }))];
  }
  const m = E.analyze(s, {});
  assert.ok(demo120.days[n].load.ratio < 1.3, String(demo120.days[n].load.ratio));
  assert.ok(m.days[n].load.ratio > 1.5, String(m.days[n].load.ratio));
  // bisherige Rechnung (24-Std.-TRIMP, 7 zu 28 Tage): der Alltag verdünnt dieselbe Woche bis unter 1,3
  const full = m.days.slice(0, n).map((d) => d.lifeTrimp + d.trainTrimp);
  assert.ok(E.mean(full.slice(-7)) / E.mean(full.slice(-28)) < 1.3);
  // der Strain-Ring (ganzer Tag) bleibt unverändert – nur Last und Ziel ändern sich
  assert.equal(m.days[n - 1].strain, demo120.days[n - 1].strain);
  // entkoppelt: chronisch ist 7 Tage alt und kennt die doppelte Woche noch nicht
  assert.ok(Math.abs(m.days[n].load.chronic - demo120.days[n].load.chronic) < 1e-9);
  assert.ok(m.days[n].load.acute > 1.6 * demo120.days[n].load.acute);
});

test('P17 Trainings-TRIMP nur aus Aktivitäten und Walking-Pad, der Alltag läuft getrennt', () => {
  for (const d of demo120.days) {
    assert.ok(Math.abs(d.trainTrimp - d.acts.reduce((t, a) => t + a.trimp, 0) - d.padTrimp) < 1e-9, d.date);
    if (!d.acts.length && !d.pad) assert.equal(d.trainTrimp, 0);
    if (E.isNum(d.trimp)) assert.ok(Math.abs(d.lifeTrimp - Math.max(0, d.trimp - d.trainTrimp)) < 1e-9);
  }
  // Demo: ohne Pulsanstieg am Laufband zählt das Pad (fast) nichts; ohne Kurve Gehen mit 30 % HRR
  const pad = { units: [[840, 885, 4000]], minutes: 45 };
  const tw = E.trimpWeight(E.LOAD.padHrr, 'male');
  assert.ok(Math.abs(E.padTrimp(pad, { rhr: 51, hrMax: 189, sex: 'male' }) - 45 * tw) < 1e-9);
  // in einer Aktivität: nicht doppelt
  assert.equal(E.padTrimp(pad, { rhr: 51, hrMax: 189, sex: 'male', acts: [{ start: '14:10', dur: 1800 }] }), 0);
  // mit Pulskurve: die Kurve zählt (110 bpm ≈ 43 % HRR)
  const series = [[840, 110], [850, 110], [860, 110], [870, 110], [880, 110]];
  const curve = E.padTrimp(pad, { rhr: 51, hrMax: 189, sex: 'male', series });
  assert.ok(Math.abs(curve - 45 * E.trimpWeight((110 - 51) / 138, 'male')) < 1e-6, String(curve));
  // nur Minuten (von Hand, ohne Zeiten)
  assert.ok(Math.abs(E.padTrimp({ minutes: 30 }, { rhr: 51, hrMax: 189, sex: 'male' }) - 30 * tw) < 1e-9);
});

test('P17 4×4-Intervall: aus Garmins Zonenminuten etwa 79 statt 68 TRIMP aus dem Ø-Puls', () => {
  // 16 Min. hart (90 % HRR), 12 Min. mittel (60 %), 15 Min. locker (50 %) – wie audit/science/acwr_dilution.mjs
  const rhr = 51;
  const hrMax = 189;
  const hr = (h) => rhr + h * (hrMax - rhr);
  const avg = Math.round(hr((15 * 0.5 + 12 * 0.6 + 16 * 0.9) / 43));
  const act = { start: '18:00', dur: 43 * 60, avgHr: avg, zones: [15 * 60, 12 * 60, 0, 0, 16 * 60] };
  const z = E.activitySegments(act, { rhr, hrMax });
  assert.equal(z.src, 'zones');
  const tz = E.trimpOfSegments(z.segs, 'male');
  const ta = E.trimpOfSegments(E.activitySegments({ ...act, zones: null }, { rhr, hrMax }).segs, 'male');
  assert.ok(Math.abs(tz - 79) <= 1.5, `Zonen ${tz}`);
  assert.ok(Math.abs(ta - 68) <= 1.5, `Ø-Puls ${ta}`);
  // Niveau bleibt beim Ø-Puls, die Minuten bei der Dauer
  assert.ok(Math.abs(z.segs.reduce((t, [m]) => t + m, 0) - 43) < 1e-9);
  assert.ok(Math.abs(z.segs.reduce((t, [m, h]) => t + m * h, 0) / 43 - (avg - rhr) / (hrMax - rhr)) < 1e-9);
  // eigene Pulskurve geht vor Garmins Zonen: 10 Min. Einfahren, dann zügig
  const series = [[1080, hr(0.35)], [1090, hr(0.75)], [1100, hr(0.75)], [1110, hr(0.75)], [1120, hr(0.75)], [1130, hr(0.75)]];
  const ride = { start: '18:00', dur: 3600, avgHr: Math.round(hr((0.35 + 5 * 0.75) / 6)), zones: [600, 0, 3000, 0, 0] };
  const c = E.activitySegments(ride, { rhr, hrMax, series });
  assert.equal(c.src, 'curve');
  const tc = E.trimpOfSegments(c.segs, 'male');
  const tavg = E.trimpOfSegments(E.activitySegments({ ...ride, zones: null }, { rhr, hrMax }).segs, 'male');
  assert.ok(tc > tavg * 1.03, `${tc} vs ${tavg}`);
  // Kurve deckt die Aktivität nicht ab: zurück zu den Zonen
  assert.equal(E.activitySegments(ride, { rhr, hrMax, series: series.slice(0, 2) }).src, 'zones');
  // in der Engine: Demo-Tage mit Kurve rechnen aus der Kurve
  const withCurve = demo120.days.slice(-14).flatMap((d) => d.acts);
  assert.ok(withCurve.length && withCurve.every((a) => a.trimpSrc === 'curve'));
});

test('P17 Monotonie und Wochenbelastung laufen auf der Trainingslast (Demo etwa 1,55, Gym mit Anstrengung)', () => {
  const n = demo120.days.length - 1;
  const d = demo120.days[n];
  const w = demo120.days.slice(n - 7, n).map((x) => x.trainLoad);
  assert.ok(Math.abs(d.mono.value - E.mean(w) / E.sd(w)) < 1e-9);
  // P19: Gym zählt mit der geschätzten Anstrengung – die Woche wird gleichmäßiger (nur Puls: etwa 1,3)
  assert.ok(Math.abs(d.mono.value - 1.55) < 0.15, String(d.mono.value));
  const wp = demo120.days.slice(n - 7, n).map((x) => x.trainTrimp);
  assert.ok(Math.abs(E.mean(wp) / E.sd(wp) - 1.3) < 0.15);
  assert.ok(Math.abs(d.mono.foster - d.mono.value * w.reduce((a, b) => a + b, 0)) < 1e-6);
  // aus dem 24-Std.-TRIMP wäre sie doppelt so hoch – der Alltag ist jeden Tag gleich
  const w24 = demo120.days.slice(n - 7, n).map((x) => x.trimp);
  assert.ok(E.mean(w24) / E.sd(w24) > 2);
  // persönliche Schwelle: 90. Perzentil der eigenen Wochenbelastung (letzte 180 Tage)
  const hist = demo120.days.slice(Math.max(0, n - 180), n).map((x) => x.mono?.foster).filter(E.isNum);
  assert.ok(Math.abs(d.mono.p90 - E.quantile(hist, 0.9)) < 1e-9);
  const high = demo120.days.filter((x) => x.mono?.high).length;
  assert.ok(high > 0 && high < demo120.days.length * 0.2, String(high));
});

test('P17 Fitness, Ermüdung, Form und Prognose', () => {
  const days = demo120.days;
  const n = days.length - 1;
  for (const d of days.filter((x) => x.pmc)) assert.ok(Math.abs(d.pmc.tsb - (d.pmc.ctl - d.pmc.atl)) < 1e-9);
  // Fitness (42 Tage) ist ruhiger als Ermüdung (7 Tage)
  const step = (k) => days.slice(60).map((d, j) => Math.abs(d.pmc[k] - days[59 + j].pmc[k]));
  assert.ok(E.mean(step('ctl')) * 3 < E.mean(step('atl')));
  // Prognose: mit dem echten Training von heute kommt genau das Verhältnis von morgen heraus
  for (let i = 40; i < n; i++) {
    const f = E.loadForecast(demo120, i, [days[i].trainLoad])?.[0];
    if (f != null && days[i + 1].load) assert.ok(Math.abs(f - days[i + 1].load.ratio) < 1e-6, days[i].date);
  }
  // Pause: das Verhältnis sinkt jeden Tag
  const pause = E.loadForecast(demo120, n, [0, 0, 0, 0]);
  assert.equal(pause.length, 4);
  pause.forEach((r, k) => assert.ok(r < (k ? pause[k - 1] : days[n].load.ratio)));
  // Stufen
  assert.deepEqual([0.5, 0.9, 1.2, 1.4].map((r) => E.loadTier(r).label), ['Erholen', 'Erhalten', 'Aufbauen', 'Überlastung']);
  assert.equal(E.loadTier(1.3).key, 'build');
});

test('P17 Ziel-Strain: an Trainingstagen zu mindestens 40 % erreicht, Obergrenze 1,3 (rot 1,0)', () => {
  const ds = demo120.days.slice(30, -1).filter((d) => d.target && E.isNum(d.strain) && d.acts.length);
  const hit = ds.filter((d) => d.strain >= d.target.low && d.strain <= d.target.high).length;
  assert.ok(hit / ds.length >= 0.4, `${hit} von ${ds.length}`);
  // Deckel: mit dem Ziel-Training bleibt das Verhältnis morgen bei höchstens 1,3 bzw. 1,0 (rot)
  let caps = 0;
  for (const m of [model, demo120]) {
    m.days.forEach((d, i) => {
      if (!d.target?.notes.some((x) => x === 'cap' || x === 'capRed')) return;
      caps++;
      const lim = d.target.notes.includes('capRed') ? 1.0 : 1.3;
      assert.ok(E.loadForecast(m, i, [d.target.trimp])[0] <= lim + 0.01, d.date);
      assert.match(d.target.why, /Gedeckelt|Pause/);
      if (d.target.notes.includes('capRed')) assert.equal(d.zone, 'red');
      // die Grenze ist das obere Ende des Bereichs
      // (Last mit Anstrengung → Puls-TRIMP des Rings über deinen gewohnten Anteil)
      assert.ok(Math.abs(d.target.high - E.strainFromTrimp(d.target.base + d.target.trimp * d.target.share)) < 0.11, d.date);
    });
  }
  assert.ok(caps >= 3, String(caps));
  // Grund steht immer dabei
  for (const d of demo120.days) if (d.target) assert.ok(d.target.why && d.target.why.length > 10, d.date);
});

test('P17 HRV-Status: Kalman-Niveau gegen μ60 ± 0,5 σ, dazu CV7 mit eigenem Normalband', () => {
  const days = demo120.days;
  const mask = days.map((d) => d.masked);
  let checked = 0;
  days.forEach((d, i) => {
    const hs = d.hrvStatus;
    if (!hs?.state) return;
    const xs = [];
    for (let k = Math.max(0, i - 60); k < i; k++) if (!mask[k] && days[k].hrv > 0) xs.push(Math.log(days[k].hrv));
    const mu = E.mean(xs);
    const sd = E.sd(xs);
    assert.ok(Math.abs(Math.log(hs.swc[0]) - (mu - 0.5 * sd)) < 1e-9 && Math.abs(Math.log(hs.swc[1]) - (mu + 0.5 * sd)) < 1e-9, d.date);
    if (d.hrvLevel) assert.ok(Math.abs(hs.level - d.hrvLevel) < 1e-9);
    assert.equal(hs.state, hs.level < hs.swc[0] ? 'low' : hs.level > hs.swc[1] ? 'high' : 'normal');
    assert.equal(d.hrvTrend, hs.state);
    assert.deepEqual(d.hrvNormal, hs.swc);
    checked++;
  });
  assert.ok(checked > 80);
  // Erkältung: Niveau unter normal, Schwankung deutlich erhöht
  const sick = days.filter((d) => (d.ill?.level ?? 0) >= 3);
  assert.ok(sick.length && sick.every((d) => d.hrvStatus.state === 'low'));
  assert.ok(sick.some((d) => d.hrvStatus.cvHigh));
  // CV7 = Streuung ÷ Mittel von ln RMSSD über 7 Nächte
  const n = days.length - 1;
  const w = days.slice(n - 6, n + 1).filter((d) => d.hrv > 0).map((d) => Math.log(d.hrv));
  assert.ok(Math.abs(days[n].hrvStatus.cv - (100 * E.sd(w)) / E.mean(w)) < 1e-9);
  // „deutlich erhöht“ ist selten
  assert.ok(days.filter((d) => d.hrvStatus?.cvHigh).length < days.length * 0.15);
});

test('P17 Coach-Kontext und Tageswerte nennen Last, Form, Monotonie und HRV-Status', () => {
  const n = demo120.days.length - 1;
  const ctx = E.coachContext(demo120, {}, n);
  assert.match(ctx, /Trainingslast \(nur Training\): Verhältnis akut\/chronisch \d,\d\d .*→ (Erholen|Erhalten|Aufbauen|Überlastung)/);
  assert.match(ctx, /Fitness \d+, Ermüdung \d+, Form [+−±]\d+/);
  assert.match(ctx, /Monotonie \d,\d/);
  assert.match(ctx, /HRV-Status \(SWC-Regel\): Niveau \d+ ms/);
  assert.match(ctx, /Grund: /);
  const det = E.dayDetails(demo120, demo120.days[n].date);
  assert.ok(det.trainingLoad.ratio > 0 && det.fitness && det.hrvStatus.state);
  assert.ok('trainingTrimp' in E.daysTable(demo120, demo120.days[n].date, demo120.days[n].date)[0]);
  // keine Garmin-Bewertungen in den neuen Teilen
  assert.deepEqual(garminScoresIn({ ratio: demo120.days[n].load, pmc: demo120.days[n].pmc, mono: demo120.days[n].mono, hrv: demo120.days[n].hrvStatus }), []);
});

test('P17-Review: Tage ohne Messung sind keine Ruhetage – nach einer Lücke keine falsche Lastspitze', () => {
  const n = demo120.days.length - 1;
  const s = structuredClone(DEMO120);
  // 10 Tage ohne Uhr (kein Puls, keine Aktivität, kein Walking-Pad)
  for (let k = n - 22; k < n - 12; k++) delete s.days[demo120.days[k].date];
  const m = E.analyze(s, {});
  for (let k = n - 22; k < n - 12; k++) {
    assert.equal(m.days[k].loadGap, k - (n - 23));
    assert.equal(m.days[k].ew, m.days[n - 23].ew); // Schnitte bleiben stehen
  }
  // ohne Halten läge das Verhältnis danach tagelang über 1,5 (Lastspitze, Infekt-Faktor, Alarm)
  const after = m.days.slice(n - 12).map((d) => d.load?.ratio).filter(E.isNum);
  assert.ok(after.length >= 10);
  assert.ok(after.filter((r) => r > E.LOAD.spike).length <= 1, after.map((r) => r.toFixed(2)).join(' '));
  assert.ok(E.mean(after) < 1.3, String(E.mean(after)));
  // Monotonie nur aus gemessenen Tagen (mind. 4 von 7), die Woche hochgerechnet
  const d = m.days[n - 16];
  const w = m.days.slice(n - 23, n - 16).filter((x) => !x.loadGap).map((x) => x.trainLoad);
  assert.ok(w.length < 4 ? d.mono === null : Math.abs(d.mono.week - E.mean(w) * 7) < 1e-9);
  assert.equal(m.days[n - 13].mono, null); // nur Lücke in den 7 Tagen davor
  // mehr als 14 Tage ohne Messung: Puls lernt neu (Verhältnis erst wieder nach 4 Wochen)
  const s2 = structuredClone(DEMO120);
  for (let k = n - 50; k < n - 30; k++) delete s2.days[demo120.days[k].date];
  const m2 = E.analyze(s2, {});
  assert.equal(m2.days[n - 31].ew, null);
  assert.equal(m2.days[n - 30].ew.n, 1);
  assert.ok(m2.days.slice(n - 30, n - 2).every((x) => x.load === null));
  assert.ok(m2.days[n].load);
});

// ---------------------------------------------------------------- P19: Anstrengung (Session-RPE) und Gym-Last

test('P19 Gym mit niedrigem Puls und Anstrengung 8: Last über dem Puls-TRIMP, Eichung a aus Rad-Einheiten', () => {
  const s = structuredClone(DEMO120);
  // eine Gym-Einheit ohne Pulskurve (älter als 14 Tage) mit niedrigem Puls: Ø 85 bpm
  const gymDay = demo120.days.find((d, k) => k > 40 && k < 90 && d.acts.some((a) => a.type === 'strength_training'));
  const gym = gymDay.acts.find((a) => a.type === 'strength_training');
  const raw = s.days[gymDay.date].acts.find((a) => a.id === gym.id);
  raw.avgHr = 85;
  // Anstrengung 5 für alle Fahrten, 8 für das Gym
  const rides = demo120.days.flatMap((d) => d.acts).filter((a) => a.type === 'cycling');
  const rpe = Object.fromEntries(rides.map((a) => [a.id, 5]));
  rpe[gym.id] = 8;
  const m = E.analyze({ ...s, rpe }, {});
  const g = m.days[m.index[gymDay.date]].acts.find((a) => a.id === gym.id);
  // a = Median(TRIMP ÷ sRPE) der Fahrten (ab 20 Min., letzte 180 Tage, höchstens 30)
  const q = m.days.flatMap((d) => d.acts).filter((a) => a.type === 'cycling' && a.dur >= 1200).map((a) => a.trimp / (5 * (a.dur / 60)));
  assert.equal(m.rpe.cal.src, 'rides');
  assert.ok(Math.abs(m.rpe.cal.a - E.median(q.slice(-30))) < 1e-9, `${m.rpe.cal.a}`);
  assert.ok(g.trimp < 15, `Puls-TRIMP ${g.trimp}`);
  assert.equal(g.rpe, 8);
  assert.equal(g.loadSrc, 'rpe');
  assert.ok(Math.abs(g.trainLoad - m.rpe.cal.a * 8 * (g.dur / 60)) < 1e-9);
  assert.ok(g.trainLoad > 5 * g.trimp, `${g.trainLoad} gegen ${g.trimp}`);
  // die Last fließt in die Trainingslast (P17), der Strain-Ring bleibt beim Puls
  const d = m.days[m.index[gymDay.date]];
  assert.ok(Math.abs(d.trainLoad - d.acts.reduce((t, a) => t + a.trainLoad, 0) - d.padTrimp) < 1e-9);
  assert.ok(d.trainLoad > d.trainTrimp);
  assert.equal(d.strain, E.analyze(s, {}).days[m.index[gymDay.date]].strain);
  assert.ok(m.days[m.index[gymDay.date] + 1].load?.acute > E.analyze(s, {}).days[m.index[gymDay.date] + 1].load?.acute);
  // die Eichung kommt nur aus Fahrten: Gym- und Lauf-Angaben ändern a nicht …
  const more = E.analyze({ ...s, rpe: { ...rpe, ...Object.fromEntries(demo120.days.flatMap((x) => x.acts).filter((a) => a.type !== 'cycling').map((a) => [a.id, 10])) } }, {});
  assert.equal(more.rpe.cal.a, m.rpe.cal.a);
  // … andere Anstrengung auf dem Rad schon (4 statt 5 → a × 5/4)
  const r4 = E.analyze({ ...s, rpe: { ...Object.fromEntries(rides.map((a) => [a.id, 4])), [gym.id]: 8 } }, {});
  assert.ok(Math.abs(r4.rpe.cal.a - m.rpe.cal.a * 1.25) < 1e-9);
  // weniger als 3 Fahrten mit Anstrengung: Startwert
  const few = E.analyze({ ...s, rpe: { [rides[0].id]: 5, [rides[1].id]: 5, [gym.id]: 8 } }, {});
  assert.deepEqual(few.rpe.cal, { a: E.RPE.a0, n: 2, src: 'prior' });
  // Gym mit hohem Puls und niedriger Anstrengung: der Puls zählt (max)
  assert.equal(E.actLoad({ type: 'strength_training', dur: 3600, trimp: 200 }, 2, { a: 0.2 }).load, 200);
  // P19-Review: eigene Angabe auf dem Rad ist eine eigene Angabe (nicht „geschätzt“), die Last bleibt beim Puls
  const rideDay = m.days.findLastIndex((x) => x.acts.some((a) => a.type === 'cycling'));
  const ride = m.days[rideDay].acts.find((a) => a.type === 'cycling');
  assert.equal(ride.rpe, 5);
  assert.equal(ride.rpeEst, null);
  assert.equal(ride.trainLoad, ride.trimp);
  assert.match(E.coachContext(m, {}, rideDay), /Anstrengung 5\/10 \(eigene Angabe\)/);
  // Ungültige Angaben fallen weg
  assert.deepEqual(E.cleanRpe({ a: 0, b: 11, c: 7.5, d: '6', e: null, f: 3 }), { d: 6, f: 3 });
});

test('P19 Ohne Eingabe: Anstrengung aus Sätzen, Wiederholungen und Muskel-Belastung geschätzt', () => {
  const base = { type: 'strength_training', dur: 3600, strain: 6 };
  const few = E.rpeEstimate({ ...base, sets: 8, reps: 80 });
  const many = E.rpeEstimate({ ...base, sets: 24, reps: 220 });
  const heavy = E.rpeEstimate({ ...base, sets: 24, reps: 120 });
  assert.ok(few < many && many < heavy, `${few} ${many} ${heavy}`);
  assert.ok(E.rpeEstimate({ ...base, strain: 12 }) > E.rpeEstimate({ ...base, strain: 3 }));
  for (const x of [few, many, heavy, E.rpeEstimate({ ...base, dur: 600, strain: 0 }), E.rpeEstimate({ ...base, dur: 3 * 3600, sets: 80, reps: 160, strain: 20 })]) {
    assert.ok(x >= E.RPE.est[0] && x <= E.RPE.est[1] && Number.isInteger(x * 2), String(x));
  }
  assert.equal(E.rpeEstimate({ type: 'cycling', dur: 3600 }), null);
  // in der Demo (keine Angaben): Gym zählt mit der Schätzung, Rad bleibt beim Puls
  const n = demo120.days.length - 1;
  const acts = demo120.days.slice(n - 30).flatMap((d) => d.acts);
  const gyms = acts.filter((a) => a.type === 'strength_training');
  assert.ok(gyms.length > 5 && gyms.every((a) => a.rpeEst != null && a.rpe == null && a.trainLoad >= a.trimp));
  assert.ok(gyms.some((a) => a.loadSrc === 'est'));
  assert.ok(acts.filter((a) => a.type === 'cycling').every((a) => a.trainLoad === a.trimp && a.loadSrc === 'puls'));
  assert.deepEqual(demo120.rpe.cal, { a: E.RPE.a0, n: 0, src: 'prior' });
  // Vorschlag für die Frage: Gym aus der Schätzung, sonst aus dem Strain bzw. der Eichung
  const g = gyms[gyms.length - 1];
  assert.equal(E.rpeSuggest(demo120, g), Math.round(g.rpeEst));
  const ride = acts.filter((a) => a.type === 'cycling').pop();
  assert.equal(E.rpeSuggest(demo120, ride), E.rpeFromStrain(ride.strain));
  assert.deepEqual([0, 4, 10, 18, 21].map(E.rpeFromStrain), [1, 3, 6, 10, 10]);
  // keine Garmin-Bewertungen in den neuen Feldern
  assert.deepEqual(garminScoresIn(E.dayDetails(demo120, demo120.days[n - 1].date).activities), []);
});

test('P19 Anstrengung dauerhaft über dem Puls-Strain (3 Einheiten): Hinweis – nicht nach Alkohol', () => {
  const s = structuredClone(DEMO120);
  const n = demo120.days.length - 1;
  // sonst: Anstrengung = Erwartung aus dem Strain + 1 (persönlicher Abstand), zuletzt 3 Einheiten deutlich härter
  const all = demo120.days.flatMap((d) => d.acts.filter((a) => a.dur >= 600).map((a) => ({ a, date: d.date })));
  const rpe = Object.fromEntries(all.map(({ a }) => [a.id, Math.min(10, E.rpeFromStrain(a.strain) + 1)]));
  const m0 = E.analyze({ ...s, rpe }, {});
  assert.ok(m0.days.every((d) => !d.rpeDrift), 'gleichmäßig: kein Hinweis');
  const last3 = all.slice(-3);
  const hard = { ...rpe, ...Object.fromEntries(last3.map(({ a }) => [a.id, Math.min(10, E.rpeFromStrain(a.strain) + 4)])) };
  const m = E.analyze({ ...s, rpe: hard }, {});
  const d = m.days[n];
  assert.ok(d.rpeDrift, 'Hinweis nach 3 harten Einheiten');
  assert.equal(d.rpeDrift.n, 3);
  assert.ok(d.rpeDrift.delta >= 1.5);
  assert.deepEqual(d.rpeDrift.items.map((x) => x.id).sort(), last3.map(({ a }) => a.id).sort());
  const ins = E.buildInsights(m, n).find((x) => x.title === 'Training fühlt sich härter an');
  assert.ok(ins && ins.tone === 'warn' && ins.topic === 'load');
  assert.match(E.coachContext(m, {}, n), /fühlten sich härter an, als der Puls zeigt/);
  // nur 2 harte Einheiten: kein Hinweis
  const two = E.analyze({ ...s, rpe: { ...rpe, ...Object.fromEntries(last3.slice(1).map(({ a }) => [a.id, hard[a.id]])) } }, {});
  assert.equal(two.days[n].rpeDrift, null);
  // Alkohol am Abend vor einer der Einheiten: die zählt nicht – dann fehlt die dritte harte Einheit
  const conf = { [E.addDays(last3[1].date, -1)]: { a: 2 } };
  const drunk = E.analyze({ ...s, rpe: hard, illness: { conf } }, {});
  assert.equal(drunk.days[n].rpeDrift, null);
  // ohne Anstrengungen: nie
  assert.ok(demo120.days.every((x) => x.rpeDrift === null));
});

test('P19 Ziel-Strain: Last mit Anstrengung wird für den Ring auf deinen Puls-Anteil umgerechnet', () => {
  for (const d of demo120.days) {
    if (!d.target || d.target.trimp == null) continue;
    assert.ok(d.target.share > 0.2 && d.target.share <= 1, d.date);
    if (!d.target.notes.some((x) => x === 'cap' || x === 'capRed') && !d.target.notes.some((x) => x === 'alarm' || x === 'ill')) {
      const c = E.clamp(E.strainFromTrimp(d.target.base + d.target.trimp * d.target.share), 4, 19);
      assert.ok(Math.abs((d.target.low + d.target.high) / 2 - c) < 0.11, d.date);
    }
  }
  // ohne Gym (nur Puls): Anteil 1 – alles wie vorher
  const s = structuredClone(DEMO120);
  for (const day of Object.values(s.days)) if (day.acts) day.acts = day.acts.filter((a) => a.type !== 'strength_training');
  const m = E.analyze(s, {});
  assert.ok(m.days.filter((d) => d.target?.trimp != null).every((d) => Math.abs(d.target.share - 1) < 1e-9));
});

// ---------------------------------------------------------------- P20 Cardio-Fitness und Puls-Alter

/**
 * Demo mit Fahrten nach bekannter Beziehung Puls/Leistung: Ø-Puls = Ruhepuls + Versatz + (Max − Ruhepuls) · %VO₂R
 * (Swain: %HFR = %VO₂R), Sauerstoff nach ACSM 10,8 · W/kg + 7. Die Leistungen streuen über 55–82 % der Reserve.
 */
function p20Store({ vo2max = 50, maxHr = 190, kg = 75, offset = 0, pwr = true, noise = true } = {}) {
  const s = structuredClone(DEMO120);
  const base = E.analyze(s, { maxHr });
  let n = 0;
  const rhr = [];
  for (const d of base.days) {
    for (const a of d.acts) {
      if (a.type !== 'cycling') continue;
      const raw = s.days[d.date].acts.find((x) => x.id === a.id);
      const hrr = 0.55 + (0.27 * ((n * 7) % 10)) / 9;
      const w = Math.round(((hrr * (vo2max - 3.5) - 3.5) * kg) / 10.8);
      const e = noise ? [0, 1.5, -1, -2, 1, 2, -1.5, 0.5][(n * 3) % 8] : 0;
      const hr = d.rhrRef + offset + ((maxHr - d.rhrRef) * ((10.8 * w) / kg + 3.5)) / (vo2max - 3.5) + e;
      Object.assign(raw, { dur: Math.max(raw.dur, 1800), pwr: pwr ? w : undefined, np: pwr ? Math.round(w * 1.03) : undefined, avgHr: Math.round(hr), maxHr: Math.min(maxHr - 5, Math.round(hr) + 8) });
      rhr.push(d.rhrRef);
      n++;
    }
  }
  return { s, n, rhr: E.mean(rhr) };
}

test('P20 Rad mit Leistung: VO₂max aus Puls gegen Watt liegt ±1 ml/kg/min am Sollwert', () => {
  const cases = [
    { vo2max: 50, kg: 75 },
    { vo2max: 38, kg: 90 },
    { vo2max: 58, kg: 68 },
    { vo2max: 50, kg: 75, maxHr: 200 },
    // Gerade nicht durch den Ruhepuls (Versatz ±5–6 bpm): Sollwert = Leistung, bei der sie den Max-Puls erreicht
    { vo2max: 50, kg: 75, offset: 6 },
    { vo2max: 44, kg: 82, offset: -5 },
  ];
  for (const c of cases) {
    const M = c.maxHr || 190;
    const { s, n, rhr } = p20Store(c);
    assert.ok(n >= 20, `${n} Fahrten`);
    const m = E.analyze(s, { maxHr: M });
    assert.equal(m.settings.maxHrSrc, 'user');
    const i = m.days.length - 1;
    const f = E.vo2maxEstimate(m, i, { weight: c.kg });
    const target = 3.5 + ((c.vo2max - 3.5) * (M - rhr - (c.offset || 0))) / (M - rhr);
    assert.ok(Math.abs(f.value - target) <= 1, `${JSON.stringify(c)}: ${f.value} statt ${target.toFixed(1)}`);
    assert.equal(f.rough, false);
    assert.equal(f.source, 'bike');
    assert.deepEqual(f.parts.map((p) => p.key), ['bike']);
    assert.ok(f.parts[0].n >= 10);
    // Spanne ehrlich: mindestens ±3, Grenzen passen zur Streuung
    assert.ok(f.sd >= E.VO2.minSd && f.sd <= 6, `sd ${f.sd}`);
    assert.ok(Math.abs(f.hi - f.lo - 2 * f.sd) < 0.15);
    // Normstufe und Fitness-Alter folgen aus dem Wert
    const lvl = E.vo2Level(f.value, m.settings.age, m.settings.sex);
    assert.equal(f.level.key, lvl.key);
    assert.ok(Math.abs(f.fitAge - E.fitnessAge(f.value, m.settings.sex)) <= 1);
  }
  // Gewicht aus dem Profil zählt vor Garmins Gewicht (anderes Gewicht → andere Schätzung)
  const { s } = p20Store({ vo2max: 50, kg: 75 });
  const m = E.analyze({ ...s, profile: { ...s.profile, weight: 90 } }, { maxHr: 190 });
  const i = m.days.length - 1;
  assert.ok(Math.abs(E.vo2maxEstimate(m, i, { weight: 75 }).value - 50) <= 1);
  assert.ok(E.vo2maxEstimate(m, i, {}).value < 46, 'Garmin-Gewicht 90 kg als Rückfall');
});

test('P20 Trend über 90 Tage: gleichbleibend ≈ 0, steigende Fitness deutlich positiv', () => {
  const flat = p20Store({ vo2max: 46 });
  const mf = E.analyze(flat.s, { maxHr: 190 });
  const tf = E.vo2maxEstimate(mf, mf.days.length - 1, { weight: 75 }).trend;
  assert.ok(tf && Math.abs(tf.delta) <= 1, JSON.stringify(tf));
  assert.equal(tf.days, 90);
  // VO₂max steigt in 120 Tagen von 46 auf 54
  const s = structuredClone(DEMO120);
  const base = E.analyze(s, { maxHr: 190 });
  let n = 0;
  base.days.forEach((d, j) => {
    for (const a of d.acts) {
      if (a.type !== 'cycling') continue;
      const v = 46 + (8 * j) / (base.days.length - 1);
      const raw = s.days[d.date].acts.find((x) => x.id === a.id);
      const w = Math.round((((0.55 + (0.27 * ((n++ * 7) % 10)) / 9) * (v - 3.5) - 3.5) * 75) / 10.8);
      Object.assign(raw, { dur: Math.max(raw.dur, 1800), pwr: w, np: w, avgHr: Math.round(d.rhrRef + ((190 - d.rhrRef) * ((10.8 * w) / 75 + 3.5)) / (v - 3.5)), maxHr: 180 });
    }
  });
  const m = E.analyze(s, { maxHr: 190 });
  const i = m.days.length - 1;
  const f = E.vo2maxEstimate(m, i, { weight: 75 });
  assert.ok(f.trend.delta >= 3 && f.trend.delta <= 7, JSON.stringify(f.trend));
  // fitter → Puls-Alter sinkt, Tempo des Alterns unter 1
  const p = E.paceOfAging(m, i, { profile: { weight: 75 } });
  assert.ok(p.pace < 1 && p.pace >= -1, JSON.stringify(p));
  assert.ok(p.now < p.then);
  assert.ok(p.days >= 60 && p.n >= 6);
});

test('P20 Ohne Leistung oder Gewicht: gekennzeichneter Rückfall (Uth, HUNT) oder Aufforderung', () => {
  // Fahrten ohne Leistungsmesser, Max-Puls von dir: Uth 15,3 · Max ÷ Ruhepuls – grobe Schätzung
  const { s } = p20Store({ pwr: false });
  const m = E.analyze(s, { maxHr: 190 });
  const i = m.days.length - 1;
  const rhr = E.median(m.days.slice(i - 41, i + 1).map((d) => d.rhrRef).filter(E.isNum));
  const u = E.vo2maxEstimate(m, i, { weight: 75 });
  assert.equal(u.rough, true);
  assert.deepEqual(u.parts.map((p) => p.key), ['uth']);
  assert.ok(Math.abs(u.value - (15.3 * 190) / rhr) < 0.06, `${u.value}`);
  assert.ok(u.sd >= 6, 'grobe Schätzung mit breiter Spanne');
  assert.equal(u.trend, null);
  assert.equal(u.needWaist, true);
  assert.match(E.cardioLine(m, i, { weight: 75 }), /grobe Schätzung; aus Max-Puls ÷ Ruhepuls \(Uth\)/);
  // mit Taille dazu das HUNT-Modell (Nes 2011), Aktivitätsindex aus deinen Einheiten
  const h = E.vo2maxEstimate(m, i, { weight: 75, waist: 86 });
  assert.deepEqual(h.parts.map((p) => p.key), ['uth', 'hunt']);
  const pa = E.paIndex(m, i);
  const S = m.settings;
  const hunt = 100.27 - 0.296 * S.age - 0.369 * 86 - 0.155 * rhr + 0.226 * pa.value;
  assert.ok(Math.abs(h.parts[1].value - hunt) < 0.06, `${h.parts[1].value} gegen ${hunt}`);
  assert.ok([0, 0.1, 0.38, 0.75, 1].includes(pa.dur) && [1, 5, 10].includes(pa.intensity) && [0, 1, 2.5, 5].includes(pa.freq));
  assert.equal(h.rough, true);
  assert.equal(h.needWaist, false);
  // grobe Schätzung zählt nicht ins Puls-Alter (der Ruhepuls zählt schon) – dafür die Ausdauer-Minuten
  const ha = E.healthAge(m, i, { weight: 75, waist: 86 });
  assert.ok(!ha.items.some((x) => x.key === 'vo2'));
  assert.ok(ha.items.some((x) => x.key === 'move'));
  // Max-Puls nur nach Formel und keine Taille: keine Zahl
  const mf = E.analyze(s, {});
  assert.equal(mf.settings.maxHrSrc, 'formula');
  const none = E.vo2maxEstimate(mf, i, { weight: 75 });
  assert.equal(none.value, null);
  assert.equal(none.rough, true);
  assert.equal(none.needWaist, true);
  assert.match(E.cardioLine(mf, i, { weight: 75 }), /noch keine Schätzung/);
  // HUNT für Frauen mit eigenen Koeffizienten
  const fem = E.analyze({ ...s, profile: { ...s.profile, sex: 'female' } }, {});
  const hf = E.vo2maxEstimate(fem, i, { waist: 80 });
  const pf = E.paIndex(fem, i).value;
  assert.deepEqual(hf.parts.map((p) => p.key), ['hunt']);
  assert.ok(Math.abs(hf.value - (74.736 - 0.247 * fem.settings.age - 0.259 * 80 - 0.114 * rhr + 0.226 * 0 + 0.198 * pf)) < 0.06);
  // Fahrten mit Leistung, aber ohne Gewicht: keine Rad-Schätzung, Aufforderung zum Eintragen
  const nw = E.vo2maxEstimate(demo120, demo120.days.length - 1, {});
  assert.equal(nw.needWeight, true);
  assert.equal(nw.value, null);
  assert.match(E.cardioLine(demo120, demo120.days.length - 1, {}), /Gewicht fehlt/);
  assert.ok(!E.healthTrends(demo120, demo120.days.length - 1, {}).items.some((x) => x.key === 'vo2'));
  // mit Gewicht aus dem Profil: Rad-Schätzung und Gesundheits-Check-Zeile
  const yes = E.vo2maxEstimate(demo120, demo120.days.length - 1, { weight: 78 });
  assert.equal(yes.needWeight, false);
  assert.equal(yes.source, 'bike');
  const tr = E.healthTrends(demo120, demo120.days.length - 1, { weight: 78 }).items.find((x) => x.key === 'vo2');
  assert.equal(tr.value, yes.value);
  assert.equal(tr.base, yes.norm);
});

test('P20 Gehen und Laufen: ACSM mit Steigung, nur draußen und gleichmäßig', () => {
  // Laufen 3 m/s flach: 0,2 · 180 + 3,5 = 39,5
  const run = Sp.gaitVo2({ type: 'running', dur: 1800, moving: 1800, dist: 5400, elev: 0 });
  assert.equal(run.mode, 'run');
  assert.ok(Math.abs(run.vo2 - 39.5) < 1e-9);
  // Gehen 84 m/min mit 5 % Steigung: 0,1 · 84 + 1,8 · 84 · 0,05 + 3,5
  const walk = Sp.gaitVo2({ type: 'hiking', dur: 3600, moving: 3600, dist: 5040, elev: 252, elevDn: 0 });
  assert.equal(walk.mode, 'walk');
  assert.ok(Math.abs(walk.vo2 - (8.4 + 1.8 * 84 * 0.05 + 3.5)) < 1e-9);
  // bergab spart nur die Hälfte
  const loop = Sp.gaitVo2({ type: 'hiking', dur: 3600, moving: 3600, dist: 5040, elev: 252, elevDn: 252 });
  assert.ok(Math.abs(loop.grade - 126 / 5040) < 1e-9);
  assert.equal(Sp.gaitVo2({ type: 'treadmill_running', dur: 1800, dist: 5400 }), null);
  assert.equal(Sp.gaitVo2({ type: 'walking', dur: 3600, moving: 2500, dist: 5040 }), null, 'zu viele Pausen');
  assert.equal(Sp.gaitVo2({ type: 'hiking', dur: 3600, dist: 3000, elev: 600 }), null, 'zu steil');
  assert.equal(Sp.gaitVo2({ type: 'running', dur: 900, dist: 2700 }), null, 'unter 20 Min.');
  // Rad: gleichmäßig, ab 20 Min., Ø-Puls 50–90 % der Reserve
  assert.deepEqual(Sp.steadyRide({ type: 'cycling', dur: 2400, avgHr: 150, pwr: 200, np: 205 }, 55, 190), { w: 200, hr: 150, hrr: 95 / 135 });
  assert.equal(Sp.steadyRide({ type: 'cycling', dur: 2400, avgHr: 150, pwr: 200, np: 230 }, 55, 190), null, 'Intervalle');
  assert.equal(Sp.steadyRide({ type: 'cycling', dur: 1000, avgHr: 150, pwr: 200 }, 55, 190), null);
  assert.equal(Sp.steadyRide({ type: 'cycling', dur: 2400, avgHr: 105, pwr: 120 }, 55, 190), null, 'zu locker');
  assert.equal(Sp.steadyRide({ type: 'cycling', dur: 2400, avgHr: 150 }, 55, 190), null, 'ohne Leistung');
  // Läufe mit Tempo fließen in die Schätzung ein (Ø-Puls als Anteil der Reserve)
  const s = structuredClone(DEMO120);
  const keys = Object.keys(s.days).sort().slice(-35);
  keys.forEach((k, j) => {
    if (j % 5) return;
    s.days[k].acts = [...(s.days[k].acts || []), { id: 9000 + j, type: 'running', name: 'Lauf', start: '07:00', dur: 2400, moving: 2400, dist: 7200, elev: 0, avgHr: 150, maxHr: 170 }];
  });
  const m = E.analyze(s, { maxHr: 190 });
  const i = m.days.length - 1;
  const f = E.vo2maxEstimate(m, i, {});
  assert.deepEqual(f.parts.map((p) => p.key), ['run']);
  const rhr = m.days[m.index[keys[keys.length - 5]]].rhrRef;
  assert.ok(Math.abs(f.value - (3.5 + (39.5 - 3.5) / ((150 - rhr) / (190 - rhr)))) < 1.5, `${f.value}`);
  assert.equal(f.rough, false);
});

test('P20 Puls-Alter: monoton in Ruhepuls und VO₂max, Kappen ±5 Jahre, Gompertz 11,5 · ln(RR) gedämpft', () => {
  // Faktoren einzeln
  let prev = -Infinity;
  for (const bpm of [40, 50, 60, 70, 80, 90, 100]) {
    const y = E.ageYears(E.ageRisk.rhr(bpm, 'male'));
    assert.ok(y > prev, `Ruhepuls ${bpm}`);
    prev = y;
  }
  prev = Infinity;
  for (const v of [25, 32, 40, 48, 55, 62]) {
    const y = E.ageYears(E.ageRisk.vo2(v, 40, 'female'));
    assert.ok(y < prev || y === -5, `VO₂max ${v}`);
    prev = y;
  }
  assert.ok(Math.abs(E.ageYears(1.09) - 11.5 * 0.5 * Math.log(1.09)) < 1e-12);
  assert.equal(E.ageYears(1e6), 5);
  assert.equal(E.ageYears(1e-6), -5);
  assert.equal(E.ageYears(E.ageRisk.rhr(200, 'male')), 5);
  assert.equal(E.ageRisk.rhr(62, 'male'), 1);
  assert.equal(E.ageRisk.vo2(E.vo2Norm(45, 'male'), 45, 'male'), 1);
  // Schlaf U-förmig, Schritte bis zum Plateau, Krafttraining J-förmig
  assert.equal(E.ageRisk.sleep(8), 1);
  assert.ok(E.ageRisk.sleep(5.5) > 1 && E.ageRisk.sleep(10.5) > 1 && E.ageRisk.sleep(4) > E.ageRisk.sleep(5.5));
  assert.ok(E.ageRisk.steps(3000, 40) > E.ageRisk.steps(7000, 40) && E.ageRisk.steps(7000, 40) > E.ageRisk.steps(11000, 40));
  assert.equal(E.ageRisk.steps(12000, 70), E.ageRisk.steps(9000, 70), 'ab 60 Plateau');
  assert.ok(E.ageRisk.sri(60) > 1 && E.ageRisk.sri(95) < 1);
  assert.ok(E.ageRisk.strength(45) < E.ageRisk.strength(0) && E.ageRisk.strength(45) <= E.ageRisk.strength(180));
  // VO₂max im Modell: fitter = jünger, die Kappe greift bei 85 ml/kg/min
  let last = Infinity;
  for (const v of [40, 50, 60, 85]) {
    const { s } = p20Store({ vo2max: v, kg: 70 });
    const m = E.analyze(s, { maxHr: 190 });
    const ha = E.healthAge(m, m.days.length - 1, { weight: 70 });
    const it = ha.items.find((x) => x.key === 'vo2');
    assert.ok(it, `vo2 bei ${v}`);
    assert.ok(ha.pulsAge < last, `${v}: ${ha.pulsAge}`);
    last = ha.pulsAge;
    if (v === 85) assert.equal(it.years, -5);
    assert.ok(ha.items.every((x) => Math.abs(x.years) <= 5));
    assert.ok(Math.abs(ha.diff - ha.items.reduce((t, x) => t + x.years, 0)) < 0.051);
  }
  // Ruhepuls im Modell: höher = älter
  last = -Infinity;
  let lastYears = -Infinity;
  for (const up of [0, 8, 16, 60]) {
    const s = structuredClone(DEMO120);
    for (const d of Object.values(s.days)) {
      if (E.isNum(d.sleep?.rhr)) d.sleep.rhr += up;
      if (E.isNum(d.stats?.rhr)) d.stats.rhr += up;
      if (E.isNum(d.hr?.rhr)) d.hr.rhr += up;
    }
    const m = E.analyze(s, {});
    const ha = E.healthAge(m, m.days.length - 1, {});
    const it = ha.items.find((x) => x.key === 'rhr');
    assert.ok(it.years > lastYears, `+${up}: ${it.years}`);
    assert.ok(ha.pulsAge >= last, `+${up}: ${ha.pulsAge}`);
    lastYears = it.years;
    last = ha.pulsAge;
  }
});

test('P20 Theil-Sen ist robust gegen Ausreißer, Tempo des Alterns bleibt im Rahmen', () => {
  const xs = Array.from({ length: 20 }, (_, k) => k);
  const ys = xs.map((x) => 2 * x + 1);
  assert.deepEqual(E.theilSen(xs, ys), { slope: 2, intercept: 1, n: 20 });
  // 4 von 20 Werten grob daneben
  const bad = ys.map((y, k) => (k === 2 ? y - 60 : k === 16 ? y + 90 : k === 18 ? y + 120 : k === 19 ? y + 150 : y));
  const ts = E.theilSen(xs, bad);
  const mx = E.mean(xs);
  const my = E.mean(bad);
  const ols = xs.reduce((t, x, k) => t + (x - mx) * (bad[k] - my), 0) / xs.reduce((t, x) => t + (x - mx) ** 2, 0);
  assert.ok(Math.abs(ts.slope - 2) < 0.15, `Theil-Sen ${ts.slope}`);
  assert.ok(Math.abs(ols - 2) > 1, `kleinste Quadrate ${ols}`);
  assert.ok(Math.abs(ts.intercept - 1) < 1.5);
  assert.equal(E.theilSen([1], [2]), null);
  assert.equal(E.theilSen([1, 1], [2, 3]), null);
  // Tempo des Alterns in Demo und mit Gewicht
  for (const prof of [{}, { weight: 78 }]) {
    const p = E.paceOfAging(demo120, demo120.days.length - 1, { profile: prof });
    assert.ok(p && p.pace >= -1 && p.pace <= 3, JSON.stringify(p));
    assert.ok(p.days >= 60 && p.n >= 6);
  }
});

test('P20 Normstufe, Fitness-Alter und Coach-Kontext ohne Garmin-Score', () => {
  // Median der Gruppe = 50. Perzentil, Fitness-Alter = eigenes Alter
  for (const sex of ['male', 'female']) {
    for (const age of [25, 35, 45, 55, 65]) {
      const n = E.vo2Norm(age, sex);
      const l = E.vo2Level(n, age, sex);
      assert.equal(l.pct, 50);
      assert.equal(l.key, 'mid');
      assert.ok(Math.abs(E.fitnessAge(n, sex) - age) <= 1, `${sex} ${age}: ${E.fitnessAge(n, sex)}`);
    }
  }
  assert.ok(E.vo2Norm(30, 'male') > E.vo2Norm(50, 'male') && E.vo2Norm(30, 'male') > E.vo2Norm(30, 'female'));
  assert.ok(E.fitnessAge(55, 'male') < E.fitnessAge(40, 'male'));
  assert.equal(E.vo2Level(70, 30, 'male').key, 'top');
  assert.equal(E.vo2Level(25, 30, 'male').key, 'vlow');
  // +1 ml/kg/min ≈ 0,2 Jahre (Kodama: 13 % je MET, gedämpft)
  const f = E.vo2maxEstimate(demo120, demo120.days.length - 1, { weight: 78 });
  assert.equal(f.perMl, 0.2);
  // Coach-Kontext: eigene Schätzung mit Spanne, keine Garmin-Werte
  const i = demo120.days.length - 1;
  const ctx = E.coachContext(demo120, {}, i, { weight: 78, waist: 86 });
  assert.match(ctx, /Cardio-Fitness \(VO₂max, von Puls geschätzt\): \d+,\d ml\/kg\/min \(Spanne \d+,\d–\d+,\d; aus \d+ Fahrten mit Leistungsmesser\)/);
  assert.match(ctx, /Fitness-Alter \d+/);
  assert.match(ctx, /Puls-Alter/);
  assert.doesNotMatch(ctx, GARMIN_SCORE_TEXT);
  assert.doesNotMatch(E.coachContext(demo120, {}, i, {}), GARMIN_SCORE_TEXT);
  // Tageswerte und Tabellen enthalten keine VO₂max-Felder (Garmin-Grundsatz)
  assert.deepEqual(garminScoresIn(E.daysTable(demo120, demo120.days[0].date, demo120.days[i].date)), []);
  assert.deepEqual(garminScoresIn(E.dayDetails(demo120, demo120.days[i].date, DEMO120.journal)), []);
});

test('P20 Review: Gewicht fehlt trotz grober Schätzung, Perzentil 1–99, Tempo geviertelt, Bezug „typisch“', () => {
  // Max-Puls eingetragen, Fahrten mit Leistung, aber kein Gewicht: grobe Schätzung (Uth) – und trotzdem zum Gewicht auffordern
  const m = E.analyze(DEMO120, { maxHr: 188 });
  const i = m.days.length - 1;
  const f = E.vo2maxEstimate(m, i, {});
  assert.equal(f.rough, true);
  assert.equal(f.needWeight, true);
  assert.ok(f.value != null);
  assert.match(E.cardioLine(m, i, {}), /grobe Schätzung.*Gewicht fehlt/);
  const ht = E.healthTrends(m, i, {}).items.find((x) => x.key === 'vo2');
  assert.equal(ht.label, 'Cardio-Fitness (grob)');
  // grobe Schätzung zählt nicht ins Puls-Alter
  assert.ok(!E.healthAge(m, i, {}).items.some((x) => x.key === 'vo2'));
  // Perzentil nie 0 oder 100 („besser als 100 %“)
  assert.equal(E.vo2Level(95, 30, 'male').pct, 99);
  assert.equal(E.vo2Level(8, 30, 'male').pct, 1);
  assert.equal(E.vo2Level(95, 30, 'male').key, 'top');
  // Tempo des Alterns: Theil-Sen-Steigung, geviertelt
  const p = E.paceOfAging(demo120, demo120.days.length - 1, { profile: { weight: 78 } });
  const raw = 1 + ((p.now - p.then) / p.days) * 365;
  assert.ok(Math.abs(p.pace - E.clamp(1 + (raw - 1) * E.AGE_RISK.paceDamp, -1, 3)) <= 0.15, `${JSON.stringify(p)} roh ${raw}`);
  // Coach-Kontext: Cardio-Fitness gegen das Typische, nicht gegen die eigene Basis
  const ctx = E.coachContext(demo120, {}, demo120.days.length - 1, { weight: 78 });
  assert.match(ctx, /Cardio-Fitness [\d.]+ ml\/kg\/min \(typisch für Alter und Geschlecht [\d.]+, [+−±][\d,]+\)/);
  assert.doesNotMatch(ctx, GARMIN_SCORE_TEXT);
});

// ---------------------------------------------------------------- P21: Puls in der Nacht (Erholungs-Index), Atmung, Abdeckung

/** 40 Nächte mit Phasen, HRV/Ruhepuls mit etwas Streuung und Puls-Tief nach ``atOf(k)`` (Anteil der Nacht; null = ohne Kurve). */
function calmStore(atOf, n = 40) {
  const s = stageStore(n, () => ({ dur: 450, wake: 420 }), () => ({ deep: 17, rem: 21 }));
  Object.keys(s.days).sort().forEach((date, k) => {
    const d = s.days[date];
    d.hrv.avg = 55 + (((k * 7) % 5) - 2);
    d.sleep.rhr = 52 + (k % 3);
    const at = atOf(k);
    if (at != null) Object.assign(d.sleep, { hrLo: 47 + (k % 3), hrLoAt: at, hrAvg: 55 });
  });
  return s;
}
const usualAt = (k) => 0.3 + ((k * 3) % 5) * 0.025; // 30–40 % der Nacht

test('P21 Erholungs-Index: Puls-Tief vor der Hälfte der Nacht ist gut, kurz vor dem Aufwachen schlecht', () => {
  assert.equal(E.nightHr(null), null);
  assert.equal(E.nightHr({ hrLo: 48 }), null, 'ohne Zeitpunkt kein Index');
  const night = { hrLo: 48, bed: -60, wake: 420, dur: 450 * 60 };
  const early = E.nightHr({ ...night, hrLoAt: 0.3 });
  assert.equal(early.state, 'good');
  assert.equal(early.f, 1);
  assert.equal(early.lowMin, 144);
  assert.equal(early.clock, 84);
  assert.match(early.text, /^Dein Puls kam um 01:24 zur Ruhe – früh in der Nacht/);
  assert.equal(early.tip, '');
  const late = E.nightHr({ ...night, hrLoAt: 0.9 });
  assert.equal(late.state, 'late');
  assert.equal(late.f, 0);
  assert.match(late.text, /^Dein Puls kam erst um 06:12 zur Ruhe – kurz vor dem Aufwachen\.$/);
  assert.match(late.tip, /Spätes Essen/);
  // ohne eigene Basis zählt nur die feste Grenze: 60 % der Nacht → 3/4 der Punkte
  const mid = E.nightHr({ ...night, hrLoAt: 0.6 });
  assert.equal(mid.state, 'later');
  assert.ok(Math.abs(mid.f - 0.75) < 1e-9);
  // ohne Uhrzeit der Nacht: Anteil statt Uhrzeit
  assert.match(E.nightHr({ hrLo: 50, hrLoAt: 0.8 }).text, /nach 80 % der Nacht/);

  // gegen die eigene Basis: sonst nach 30–40 %, heute nach 62 %
  const m = E.analyze(calmStore((k) => (k === 39 ? 0.62 : usualAt(k))), {});
  const nh = m.days.at(-1).nightHr;
  assert.equal(nh.n, 30);
  assert.ok(Math.abs(nh.base - 0.35) < 0.03, `Basis ${nh.base}`);
  assert.equal(nh.state, 'later');
  assert.match(nh.text, /^Dein Puls kam erst um 03:56 zur Ruhe \(sonst nach 3\d % der Nacht\)\.$/);
  assert.ok(nh.f < mid.f, 'später als sonst kostet zusätzlich');
  // zu wenige eigene Nächte: keine Basis
  const few = E.analyze(calmStore((k) => (k >= 35 ? usualAt(k) : null)), {});
  assert.equal(few.days.at(-1).nightHr.base, null);
  assert.equal(few.days[30].nightHr, null);
});

test('P21 Erholungs-Index im Schlaf-Score (Erholsamkeit) und als kleiner Recovery-Beitrag', () => {
  const ok = E.analyze(calmStore(usualAt), {});
  const lateM = E.analyze(calmStore((k) => (k === 39 ? 0.85 : usualAt(k))), {});
  const none = E.analyze(calmStore(() => null), {});
  const a = ok.days.at(-1);
  const b = lateM.days.at(-1);
  const c = none.days.at(-1);
  // Schlaf-Score: Erholsamkeit als achter Beiträger, Summe bleibt 100
  const calm = b.sleepScore.parts.find((p) => p.key === 'calm');
  assert.ok(calm, 'Beiträger Erholsamkeit');
  assert.equal(calm.label, 'Erholsamkeit');
  assert.equal(b.sleepScore.parts.reduce((s, p) => s + p.max, 0), 100);
  assert.equal(b.sleepScore.parts.reduce((s, p) => s + p.points, 0), b.sleepScore.value);
  assert.equal(b.sleepScore.reweighted, false);
  assert.ok(calm.minus >= 4, `Abzug ${calm.minus}`);
  assert.match(calm.why, /Puls kam erst spät zur Ruhe/);
  assert.ok(b.sleepScore.value < a.sleepScore.value);
  // ohne Puls-Kurve: Score wie bisher (sieben Beiträger mit den festen Gewichten)
  assert.ok(!c.sleepScore.parts.some((p) => p.key === 'calm'));
  assert.deepEqual(Object.fromEntries(c.sleepScore.parts.map((p) => [p.key, p.max])), E.SLEEP_WEIGHTS);
  // Recovery: kleiner Beitrag gegen die eigene Basis, nicht in den z-Werten der Körperwerte
  const ca = a.comps.find((x) => x.key === 'calm');
  const cb = b.comps.find((x) => x.key === 'calm');
  assert.equal(a.recMethod, 'kalman');
  assert.ok(ca && cb);
  assert.ok(cb.pts < 0 && cb.pts > -12, `Punkte ${cb.pts}`);
  assert.ok(b.recovery < a.recovery);
  assert.ok(!('calm' in b.rz));
  assert.ok(!c.comps.some((x) => x.key === 'calm'));
  assert.equal(c.recovery, E.analyze(calmStore(() => null), {}).days.at(-1).recovery);
  const drv = E.recoveryDrivers(b).find((x) => x.key === 'calm');
  assert.equal(drv.label, 'Puls-Tief später');
  assert.equal(drv.good, false);
});

/** 30 Nächte mit Atemfrequenz und SpO₂: f(k) → Felder der Nacht (resp, odi, spo2Min90, spo2Lo …). */
function breathStore(f, n = 30) {
  const s = sleepStore(n, () => ({ dur: 450, wake: 420 }));
  Object.keys(s.days).sort().forEach((date, k) => {
    Object.assign(s.days[date].sleep, f(k) || {});
  });
  return E.analyze(s, {});
}
const calmBreath = (k) => ({ resp: 14 + (((k * 7) % 5) - 2) * 0.15, respLo: 11, respHi: 18, odi: 1 + (k % 3) * 0.5, spo2Min90: 0, spo2Lo: 91 });

test('P21 Atmung nachts: unauffällig – beobachten nur bei Wiederholung – ärztlich abklären bei wiederholten Sauerstoff-Abfällen', () => {
  const ok = E.breathing(breathStore(calmBreath));
  assert.equal(ok.level, 'ok');
  assert.equal(ok.label, 'unauffällig');
  assert.deepEqual(ok.reasons, []);
  assert.equal(ok.nResp, 30);
  assert.equal(ok.nSpo2, 30);
  assert.match(ok.hint, /Handgelenk/);
  assert.ok(Math.abs(ok.resp.base - 14) < 0.3);
  assert.deepEqual([ok.resp.lo, ok.resp.hi], [11, 18]);

  // eine einzelne schlechte Nacht stuft nicht hoch
  const one = E.breathing(breathStore((k) => (k === 20 ? { ...calmBreath(k), odi: 30, spo2Min90: 45, spo2Lo: 78 } : calmBreath(k))));
  assert.equal(one.level, 'ok');
  assert.equal(one.spo2.lo, 78);
  assert.equal(one.nights.filter((x) => x.strong).length, 1);

  // mehrere Nächte mit ≥ 5 Abfällen pro Stunde → beobachten
  const watch = E.breathing(breathStore((k) => (k % 6 === 0 ? { ...calmBreath(k), odi: 8 } : calmBreath(k))));
  assert.equal(watch.level, 'watch');
  assert.equal(watch.label, 'beobachten');
  assert.match(watch.reasons.join(' '), /In 5 von 30 Nächten sank dein Sauerstoff öfter/);

  // wiederholt sehr viele Abfälle → ärztlich abklären
  const doc = E.breathing(breathStore((k) => (k % 6 === 0 ? { ...calmBreath(k), odi: 22, spo2Min90: 35 } : calmBreath(k))));
  assert.equal(doc.level, 'doctor');
  assert.equal(doc.label, 'ärztlich abklären');
  assert.match(doc.text, /ärztlich abklären/);

  // Atemfrequenz: 3 der letzten 7 Nächte deutlich schneller → beobachten; 2 Nächte nicht
  const fast = (nights) => E.breathing(breathStore((k) => (nights.includes(k) ? { ...calmBreath(k), resp: 17 } : calmBreath(k))));
  assert.equal(fast([24, 27, 29]).level, 'watch');
  assert.match(fast([24, 27, 29]).reasons[0], /In 3 der letzten 7 Nächte atmest du deutlich schneller als sonst/);
  assert.equal(fast([27, 29]).level, 'ok');
  // langsamer Anstieg über Wochen → beobachten
  const rise = E.breathing(breathStore((k) => ({ resp: 13 + k * 0.1 })));
  assert.equal(rise.level, 'watch');
  assert.ok(rise.reasons.some((r) => /steigt seit Wochen/.test(r)));
  assert.equal(rise.spo2, null, 'ohne Pulsoximetrie kein SpO₂-Teil');

  // zu wenige Nächte mit Messwerten → keine Einstufung
  assert.equal(E.breathing(breathStore((k) => (k < 24 ? {} : calmBreath(k)))), null);
  assert.equal(E.breathing(breathStore(() => ({}))), null);
});

test('P21 Abdeckung, Uhr-Sync-Hinweis und Nachtkurven im Speicher', () => {
  // Abdeckung: Atemfrequenz in 10 von 30 Nächten, Hauttemperatur nie
  const m = breathStore((k) => (k % 3 === 0 ? { resp: 14 } : {}));
  const cov = E.dataCoverage(m);
  assert.equal(cov.nights, 30);
  const by = Object.fromEntries(cov.items.map((x) => [x.key, x]));
  assert.deepEqual([by.resp.n, by.resp.of, by.resp.unit], [10, 30, 'Nächten']);
  assert.equal(by.temp.n, 0);
  assert.equal(by.sit.unit, 'Tagen');
  assert.ok(E.dataCoverage({ days: [] }).items.every((x) => x.n === 0 && x.of === 0));

  // Uhr-Sync: beim letzten Abruf schon 4 Std. alt, jetzt 13 Std. → Hinweis
  const now = new Date('2026-11-09T21:00:00Z');
  const st = E.watchSyncState({ watchSync: '2026-11-09T08:00:00Z', garminAt: '2026-11-09T12:00:00Z' }, now);
  assert.equal(st.stale, true);
  assert.equal(Math.round(st.hours), 13);
  assert.equal(st.text, 'Uhr zuletzt synchronisiert vor 13 Std. – Garmin Connect kurz öffnen');
  // Abruf kurz nach der Synchronisierung: der Abruf ist alt, nicht die Uhr → kein Hinweis
  assert.equal(E.watchSyncState({ watchSync: '2026-11-09T08:00:00Z', garminAt: '2026-11-09T08:30:00Z' }, now).stale, false);
  // letzte Nacht fehlt: schon nach 3 Std.
  const morning = new Date('2026-11-09T12:00:00Z');
  assert.equal(E.watchSyncState({ watchSync: '2026-11-09T08:00:00Z', garminAt: '2026-11-09T11:00:00Z' }, morning).stale, false);
  assert.equal(E.watchSyncState({ watchSync: '2026-11-09T08:00:00Z', garminAt: '2026-11-09T11:00:00Z' }, morning, { nightMissing: true }).stale, true);
  assert.match(E.watchSyncState({ watchSync: '2026-11-06T08:00:00Z' }, now).text, /vor 4 Tagen/);
  assert.equal(E.watchSyncState({}, now), null);
  assert.equal(E.watchSyncState({ watchSync: 'kaputt' }, now), null);

  // Nachtkurven: Lücken (null) bleiben, kaputte Einträge werden zur Lücke – die Zeitachse verrutscht nicht
  const clean = E.sanitizeStore({ days: { '2026-11-01': { sleep: { dur: 27000, hrC: [52, null, 'x', 49, Infinity], hrvC: 'kaputt' } } } }, { now: new Date('2026-11-02T08:00:00') });
  assert.deepEqual(clean.days['2026-11-01'].sleep.hrC, [52, null, null, 49, null]);
  assert.ok(!Array.isArray(clean.days['2026-11-01'].sleep.hrvC));
});

// ------------------------------------------------------------------ P22: ein bereinigtes Einfluss-Modell

const Inf = await import('../app/einfluss.js');

/** Kleiner Zufallsgenerator mit Startwert (reproduzierbar). */
function rngOf(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

test('P22: Restkoffein reproduziert die Gardiner-Beispiele (31,6 mg und 34,9 mg) und „Letzter Kaffee bis“', () => {
  // Gardiner 2023: 107 mg, 8,8 Std. vor dem Schlafen → 31,6 mg; 217,5 mg, 13,2 Std. davor → 34,9 mg
  assert.equal(Math.round(Inf.restCaffeine([{ mg: 107, min: 0 }], 8.8 * 60) * 10) / 10, 31.6);
  assert.equal(Math.round(Inf.restCaffeine([{ mg: 217.5, min: 0 }], 13.2 * 60) * 10) / 10, 34.9);
  // mehrere Dosen addieren sich, nach dem Zeitpunkt zählen sie voll, ohne Uhrzeit nichts
  assert.equal(Inf.restCaffeine([{ mg: 100, min: 600 }, { mg: 100, min: 900 }], 1200), 100 * 2 ** -2 + 100 * 2 ** -1);
  assert.equal(Inf.restCaffeine([{ mg: 80, min: 1300 }], 1200), 80);
  assert.equal(Inf.restCaffeine([], 1200), 0);
  // „Letzter Kaffee bis“ = Bett − 5 Std. · log2(Dosis / 30): dann bleiben genau 30 mg
  const until = Inf.caffeineUntil(23 * 60, 100);
  assert.ok(Math.abs(until - (23 * 60 - 300 * Math.log2(100 / 30))) < 1e-9);
  assert.ok(Math.abs(Inf.restCaffeine([{ mg: 100, min: until }], 23 * 60) - 30) < 1e-9);
  assert.equal(Inf.caffeineLead(30), 0);
  assert.equal(Inf.caffeineLead(20), 0);
  // Uhrzeiten nach Mitternacht (bis 4 Uhr) liegen am Abend davor
  assert.equal(Inf.clockMin('00:30'), 1470);
  assert.equal(Inf.clockMin('14:00'), 840);
  // Essen mit Koffein bis 45 Min. neben einer geloggten Tasse ist dieselbe Tasse (nicht doppelt)
  const doses = Inf.caffeineDoses([900, 1200], [{ mg: 60, min: 920 }, { mg: 40, min: 600 }]);
  assert.deepEqual(doses.map((d) => [d.mg, d.min, d.src]).sort((a, b) => a[1] - b[1]), [[40, 600, 'food'], [60, 920, 'food'], [100, 1200, 'log']]);
});

test('P22: Benjamini-Hochberg und p-Werte', () => {
  // sortiert 0,001 · 0,03 · 0,04 · 0,5 → p · m / Rang, von hinten monoton: 0,004 · 0,0533 · 0,0533 · 0,5
  const q = Inf.bhQ([0.001, 0.04, 0.03, 0.5]);
  const want = [0.004, 0.04 * 4 / 3, 0.04 * 4 / 3, 0.5];
  q.forEach((v, k) => assert.ok(Math.abs(v - want[k]) < 1e-12, `${k}: ${v}`));
  assert.ok(Math.abs(Inf.pValue(1.96, 1e6) - 0.05) < 0.002);
  assert.ok(Math.abs(Inf.pValue(2.228, 10) - 0.05) < 0.004); // t-Verteilung mit 10 Freiheitsgraden
});

test('P22: ohne echten Effekt im Schnitt höchstens 0,3 fälschlich belastbare Verhalten (Morgen-Check, 45 Tage)', () => {
  // nach audit/science/journal_fdr.mjs: Recovery rein zufällig, 13 Fragen je 25 % „ja“ (vorher 2,8 „gesichert“)
  const r = rngOf(5);
  const g = () => {
    let u = 0;
    for (let k = 0; k < 12; k++) u += r();
    return u - 6;
  };
  let solid = 0;
  let insight = 0;
  const runs = 200;
  for (let run = 0; run < runs; run++) {
    const N = 45;
    const days = [];
    const index = {};
    const journal = {};
    for (let k = 0; k < N; k++) {
      const date = E.addDays('2026-01-01', k);
      index[date] = k;
      days.push({ date, recovery: Math.round(E.clamp(62 + 18 * g(), 1, 99)) });
      const ans = { _done: true };
      for (const q of E.JOURNAL_QUESTIONS) ans[q.id] = r() < (q.id === 'krank' ? 0.05 : 0.25);
      journal[E.addDays(date, -1)] = ans;
    }
    const imp = E.journalImpacts({ days, index }, journal).filter((x) => !x.pending);
    solid += imp.filter((x) => x.solid).length;
    insight += imp.filter((x) => x.solid && Math.abs(x.diff) >= 3).length; // was buildInsights zeigen würde
  }
  assert.ok(solid / runs <= 0.3, `Ø ${solid / runs} belastbar`);
  assert.ok(insight / runs <= 0.3, `Ø ${insight / runs} Einsichten`);
});

test('P22: ein Modell für alle – journalImpacts, computeInfluences, Lifestyle und stärkster Hebel lesen dieselbe Quelle', async () => {
  const L = await import('../app/lifestyle.js');
  const fit = E.influenceFit(model, store.journal);
  assert.equal(E.influenceFit(model, store.journal), fit, 'gemerkt');
  const imp = E.journalImpacts(model, store.journal).find((x) => x.id === 'alkohol');
  const life = L.lifestyleInsights(model, store.journal).items.find((x) => x.id === 'alkohol');
  assert.equal(imp.diff, fit.byId.alkohol.effects.recovery.diff);
  assert.equal(life.diff, imp.diff);
  assert.equal(life.solid, imp.solid);
  const strain = E.computeInfluences(model.days, store.journal).items.find((x) => x.id === 'strain');
  assert.ok(Math.abs(strain.diff - fit.byId.strain.effects.recovery.diff * 5) < 1e-9); // je 5 Strain
  const lever = E.strongestLever(model, store.journal);
  assert.ok(lever && lever.solid && lever.kind === 'beh' && lever.main.key === 'hrv' && lever.label);
  const solids = fit.items.filter((x) => x.kind === 'beh' && x.solid);
  assert.ok(solids.every((x) => Math.abs(x.main.value) <= Math.abs(lever.main.value) + 1e-9));
  // „belastbar“ heißt: das 90-%-Intervall der HRV (entscheidende Größe) schließt die 0 aus
  for (const x of solids) assert.ok(x.main.lo > 0 || x.main.hi < 0, x.id);
  assert.equal(E.strongestLever(model, {}), null); // ohne Tagebuch kein Verhalten
  // Status: belastbar nur mit 5/5 Tagen, sonst Tendenz oder „sammelt“
  for (const x of fit.items.filter((y) => y.kind === 'beh')) {
    if (x.status === 'belastbar') assert.ok(x.ny >= 5 && x.nn >= 5);
    if (x.ny < 3 || x.nn < 3) assert.equal(x.status, 'pending');
  }
  // Coach-Kontext nennt das Modell und unterscheidet belastbar/Tendenz
  const ctx = E.coachContext(model, store.journal);
  assert.match(ctx, /bereinigt um Training, Schlafdauer und Wochenende/);
  assert.match(ctx, /Alkohol −\d+ \(−\d+ bis [−+±]\d+, HRV −\d+ % \(−\d+ bis −\d+\); belastbar\)/);
});

test('P22: λ per Kreuzvalidierung – reines Rauschen wird stark geschrumpft, ein klarer Effekt kaum', () => {
  // Regression: der Vergleich mit Infinity ergab NaN, dadurch blieb λ immer beim kleinsten Wert
  const r = rngOf(3);
  const g = () => {
    let u = 0;
    for (let k = 0; k < 12; k++) u += r();
    return u - 6;
  };
  const pick = (eff, P) => {
    const days = [];
    const rows = [];
    const regs = Array.from({ length: P }, (_, j) => ({ id: `b${j}`, kind: 'beh' }));
    for (let m = 0; m < 120; m++) {
      const x = regs.map(() => (r() < 0.3 ? 1 : 0));
      days.push({ date: E.addDays('2026-01-01', m), y: 10 + g() - eff * x[0] });
      rows.push({ m, x });
    }
    return Inf.fitDesign({ days, rows, regs, targets: [{ key: 'y', get: (d) => d.y }] }).fits.y.lambda;
  };
  const noise = Array.from({ length: 10 }, () => pick(0, 14));
  assert.ok(noise.filter((l) => l >= 1).length >= 8, noise.join(' '));
  const strong = Array.from({ length: 10 }, () => pick(3, 2));
  assert.ok(strong.filter((l) => l <= 0.1).length >= 8, strong.join(' '));
});

test('P22: bereinigt um Wochenende – Alkohol nur am Wochenende, ohne eigenen Effekt, wird nicht belastbar', () => {
  // Wochenend-Nächte senken die HRV um 1 SD (≈ −10 %), Alkohol fällt meist aufs Wochenende: roh ≈ −6 %, bereinigt ≈ 0
  const r = rngOf(17);
  const g = () => {
    let u = 0;
    for (let k = 0; k < 12; k++) u += r();
    return u - 6;
  };
  let solid = 0;
  let sum = 0;
  const runs = 40;
  for (let run = 0; run < runs; run++) {
    const days = [];
    const index = {};
    const journal = {};
    for (let k = 0; k < 120; k++) {
      const date = E.addDays('2026-01-05', k);
      index[date] = k;
      const we = [0, 6].includes(new Date(`${date}T12:00:00Z`).getUTCDay());
      journal[E.addDays(date, -1)] = { _done: true, alkohol: r() < (we ? 0.7 : 0.08), stress: r() < 0.25 };
      const z = g() - (we ? 1 : 0);
      days.push({ date, i: k, hrv: 55 * Math.exp(0.1 * z), recovery: 62 + 15 * z + 8 * g() });
    }
    const a = E.influenceFit({ days, index }, journal).byId.alkohol;
    if (a.solid) solid++;
    sum += a.main.value;
  }
  assert.ok(solid / runs <= 0.1, `${solid} von ${runs} belastbar`);
  assert.ok(Math.abs(sum / runs) < 1.5, `Ø ${(sum / runs).toFixed(2)} %`);
});

test('P22: stärkster Hebel nur aus Verhalten, an denen man drehen kann (nicht „Krank“, „Unterwegs“)', () => {
  const r = rngOf(21);
  const days = [];
  const index = {};
  const journal = {};
  for (let k = 0; k < 120; k++) {
    const date = E.addDays('2026-01-01', k);
    index[date] = k;
    const e = { _done: true, krank: r() < 0.3, alkohol: r() < 0.3 };
    journal[E.addDays(date, -1)] = e;
    const z = (r() - 0.5) * 0.4 - (e.krank ? 0.5 : 0) - (e.alkohol ? 0.15 : 0);
    days.push({ date, i: k, hrv: 50 * Math.exp(z), recovery: 60 + 40 * z });
  }
  const fit = E.influenceFit({ days, index }, journal);
  assert.ok(fit.byId.krank.solid && fit.byId.alkohol.solid, JSON.stringify([fit.byId.krank.status, fit.byId.alkohol.status]));
  assert.ok(Math.abs(fit.byId.krank.main.value) > Math.abs(fit.byId.alkohol.main.value));
  assert.equal(E.strongestLever({ days, index }, journal).id, 'alkohol');
});

test('P22: Rechenzeit bei 365 Tagen und 25 Regressoren unter 30 ms, danach gemerkt', () => {
  const big = makeDemoStore({ now: NOW, days: 365 });
  const m = E.analyze(big, {});
  const r = rngOf(7);
  const journal = {};
  for (const [d, e] of Object.entries(big.journal)) {
    const x = { ...e };
    for (let k = 0; k < 8; k++) x[`c_q${k}`] = r() < 0.3; // 8 eigene Fragen → 25 Regressoren
    journal[d] = x;
  }
  const times = [];
  let fit = null;
  for (let k = 0; k < 6; k++) {
    const t = performance.now();
    fit = E.influenceFit(m, { ...journal }, { food: null }); // neue Identität → wirklich rechnen
    times.push(performance.now() - t);
  }
  assert.equal(fit.items.length, 25);
  const best = Math.min(...times);
  assert.ok(best < 30, `${times.map((x) => x.toFixed(1)).join(' / ')} ms`);
  const j = { ...journal };
  E.influenceFit(m, j, { food: null });
  const t = performance.now();
  E.influenceFit(m, j, { food: null });
  assert.ok(performance.now() - t < 2, 'gemerkt');
  // ein neuer Eintrag im selben Tagebuch-Objekt rechnet neu
  j['2099-01-01'] = { _done: true };
  assert.notEqual(E.influenceFit(m, j, { food: null }), fit);
});

test('P22: Koffein aus dem Essen zählt als Restkoffein; „Kaffee bis“ im Ernährungsplan aus der Halbwertszeit', () => {
  const plan = E.nutritionPlan(model, last, { weight: 80, height: 180 }, store.journal);
  assert.ok(plan.caffeineCut && Number.isFinite(plan.bedMin));
  const want = Math.floor(Inf.caffeineUntil(plan.bedMin, plan.cafDose) / 15) * 15;
  assert.equal(plan.caffeineCut, E.fmtClock(want));
  // Essen-Einträge mit Koffein: Dosis aus dem Essen (Median ab 3 Tassen) und Tage mit Koffein-Zeiten
  const food = [];
  for (let k = 1; k <= 20; k++) {
    const date = model.days[last - k].date;
    food.push({ date, time: k % 2 ? '16:30' : '09:00', type: 'getraenk', items: [{ name: 'Espresso', g: 40, kcal: 2, caf: 60 }] });
  }
  const fit = E.influenceFit(model, store.journal, { food });
  assert.equal(fit.caffeine.dose, 60);
  assert.ok(fit.caffeine.logged >= 18, String(fit.caffeine.logged));
  assert.equal(fit.caffeine.until, Math.floor(Inf.caffeineUntil(fit.caffeine.bed, 60) / 15) * 15);
});

// --- P23: Krankheitsmodus, Rückkehr-Plan, Serien, Wochenziele je Wochentag ---

const WED = makeDemoStore({ now: new Date('2026-11-11T21:00:00') }); // Mittwoch
const wedModel = E.analyze(WED, {});
const wed = wedModel.days.length - 1;
const at = (m, k) => m.days[k].date;

/** Modell, in dem die letzten ``n`` Tage sauber im Ziel liegen (Strain 10 bei Ziel 8–12). */
function inTargetModel(base, n = 12) {
  const m = structuredClone(base);
  const i = m.days.length - 1;
  for (let k = i - n + 1; k <= i; k++) Object.assign(m.days[k], { target: { low: 8, high: 12 }, strain: 10, alarm: false, ill: { level: 0 } });
  return m;
}

test('P23: Eine Serie friert bei Pause ein, statt zu reißen', () => {
  assert.equal(E.weekday(at(wedModel, wed)), 3);
  const m = inTargetModel(wedModel);
  const i = m.days.length - 1;
  m.days[i - 3].strain = 2; // ein verpasster Tag
  const plain = E.streaks(m, i, { pauses: [] });
  assert.equal(plain.target.n, 3); // heute, gestern, vorgestern – dann gerissen
  assert.equal(plain.target.today, 'hit');
  // derselbe Tag im Urlaub: zählt nicht, die Serie läuft weiter (eingefroren statt gerissen)
  const away = [{ s: at(m, i - 3), u: at(m, i - 3), e: at(m, i - 3), k: 'urlaub' }];
  const frozen = E.streaks(m, i, { pauses: away });
  assert.ok(frozen.target.n >= 3 + 8, `n=${frozen.target.n}`);
  // krank ab heute: heute pausiert, die Zahl bleibt stehen
  const sick = [{ s: at(m, i), k: 'krank' }];
  const st = E.streaks(m, i, { pauses: sick });
  assert.equal(st.target.today, 'paused');
  assert.equal(st.paused, true);
  assert.equal(st.target.n, 2);
  // auch ohne App-Pause: unterwegs im Lifestyle-Log und Infekt-Phasen frieren ein
  const j = { [at(m, i - 3)]: { _t: { unterwegs: ['09:00'] } } };
  assert.ok(E.streaks(m, i, { journal: j }).target.n >= 11);
  assert.ok(E.pausedDays(m, { conf: { [at(m, i - 3)]: { u: 1 } } }).has(at(m, i - 3)));
  // Ruhetag empfohlen (Warnsignal) und eingehalten zählt; heute offen reißt nichts
  const r = inTargetModel(wedModel);
  Object.assign(r.days[i - 1], { alarm: true, strain: 3 });
  Object.assign(r.days[i], { strain: 4 });
  const rs = E.streaks(r, i);
  assert.equal(rs.target.today, 'open');
  assert.ok(rs.target.n >= 11);
  // Morgen-Check: der Check für gestern zählt heute; ohne Tagebuch keine Serie
  const check = {};
  for (let k = 1; k <= 5; k++) check[E.addDays(at(m, i), -k)] = { _done: true };
  const cs = E.streaks(m, i, { journal: check });
  assert.equal(cs.check.n, 5);
  assert.equal(cs.check.today, 'hit');
  assert.equal(E.streaks(m, i).check, null);
  delete check[E.addDays(at(m, i), -3)];
  assert.equal(E.streaks(m, i, { journal: check }).check.n, 2);
  // … aber nicht, wenn der Tag dazwischen pausiert war
  assert.equal(E.streaks(m, i, { journal: check, pauses: [{ s: at(m, i - 2), e: at(m, i - 2), k: 'urlaub' }] }).check.n, 4);
  // Pünktlich im Bett: ±30 Min. um die Schlafenszeit des Vortags
  const b = structuredClone(wedModel);
  for (let k = i - 4; k <= i; k++) b.days[k].sleep = { ...(b.days[k].sleep || {}), bed: E.bedtimePlan(b, k - 1).bed + 20 };
  b.days[i - 5].sleep = { ...(b.days[i - 5].sleep || {}), bed: E.bedtimePlan(b, i - 6).bed + 90 };
  assert.equal(E.streaks(b, i).bed.n, 5);
});

test('P23: Meilensteine 7/30/100 einmal feiern, nach dem Reißen wieder', () => {
  const st = (n) => ({ target: { key: 'target', label: 'Im Ziel', n }, bed: { key: 'bed', label: 'Pünktlich im Bett', n: 0 }, check: null });
  let r = E.streakMilestones(st(7), {});
  assert.deepEqual(r.hits, [{ key: 'target', label: 'Im Ziel', m: 7 }]);
  assert.deepEqual(E.streakMilestones(st(8), r.seen).hits, []);
  r = E.streakMilestones(st(31), r.seen);
  assert.deepEqual(r.hits.map((x) => x.m), [30]);
  r = E.streakMilestones(st(2), r.seen); // gerissen
  assert.deepEqual(r.hits, []);
  assert.deepEqual(E.streakMilestones(st(7), r.seen).hits.map((x) => x.m), [7]);
});

test('P23: „Bis heute fällig“ am Mittwoch – kein „0/7“', () => {
  const d = wedModel.days[wed];
  const g = E.weekGoals(wedModel, wed, { train: 4, sleepH: 7, steps: 5000 }, { journal: {} });
  assert.equal(g.start, E.addDays(d.date, -2)); // Montag
  assert.equal(g.days, 3);
  // Schlaf: Mo, Di und heute (die Nacht ist da) sind fällig – nicht 7
  assert.equal(g.sleep.goal, 7);
  assert.equal(g.sleep.due, d.sleep ? 3 : 2);
  const nights = [0, 1, 2].filter((k) => (wedModel.days[wed - k].sleepMin ?? 0) >= 7 * 60).length;
  assert.equal(g.sleep.done, nights);
  // Schritte: heute zählt erst, wenn geschafft
  const metToday = (d.stats?.steps ?? 0) >= 5000;
  assert.equal(g.steps.due, 2 + (metToday ? 1 : 0));
  // Training: anteilig – 4 pro Woche → am Mittwoch 2 fällig
  assert.equal(g.train.goal, 4);
  assert.equal(g.train.due, 2);
  assert.ok(g.items.every((x) => x.kind === 'max' || x.due <= 3), JSON.stringify(g.items));
  assert.equal(g.of, g.items.filter((x) => x.kind === 'max' || x.due > 0).length);
  // Montag im Urlaub: zählt nicht, das Wochenziel wird kleiner
  const p = E.weekGoals(wedModel, wed, { train: 4, sleepH: 7, steps: 5000 }, { journal: {}, pauses: [{ s: g.start, e: g.start, k: 'urlaub' }] });
  assert.equal(p.paused, 1);
  assert.equal(p.train.goal, 3);
  assert.equal(p.train.due, 1);
  assert.equal(p.sleep.due, g.sleep.due - 1);
  // ganze Woche krank: alles pausiert
  const all = E.weekGoals(wedModel, wed, {}, { pauses: [{ s: g.start, k: 'krank' }] });
  assert.equal(all.allPaused, true);
  assert.equal(E.goalBalance(all), 'Wochenziele pausiert – erst gesund werden bzw. ankommen.');
  // altes Format läuft weiter
  assert.equal(E.weekGoals(wedModel, wed, { train: 5 }).train.goal, 5);
});

test('P23: Wochenziele je Wochentag, Minuten-Ziele und Verhalten aus dem Lifestyle-Log', () => {
  const sun = wedModel.days.map((x) => x.date).filter((x) => E.weekday(x) === 0).pop();
  const si = wedModel.index[sun];
  // Sa–So eigener Wert: unter der Woche unerreichbar, am Wochenende leicht
  const g = E.weekGoals(wedModel, si, { sleepH: 12, sleepHWe: 4, steps: 50000, stepsWe: 500 }, { journal: {} });
  const we = [si - 1, si].filter((k) => (wedModel.days[k].sleepMin ?? 0) >= 240).length;
  assert.equal(g.sleep.done, we);
  assert.match(g.sleep.sub, /12 Std\. Mo–Fr · 4 Std\. Sa–So/);
  assert.match(g.steps.sub, /50k Mo–Fr · 500 Sa–So/);
  // Zone 2 und Kraft in Minuten (auf 5 gerundet), als Wochensumme
  const z = E.weekGoals(wedModel, si, { z2: 150, kraft: 60 }, { journal: {} });
  const z2 = z.items.find((x) => x.key === 'z2');
  const kraft = z.items.find((x) => x.key === 'kraft');
  assert.equal(z2.goal, 150);
  assert.equal(z2.due, 150); // sonntags ist die ganze Woche fällig
  assert.ok(z2.done >= 0 && kraft.goal === 60);
  // Alkohol höchstens 1×, kein Kaffee nach 14 Uhr (Kaffee am Morgen zählt nicht)
  const start = E.addDays(sun, -6);
  const journal = {
    [start]: { _t: { alkohol: ['20:00'], koffein: ['08:30'] } },
    [E.addDays(start, 1)]: { alkohol: true, _t: { koffein: ['15:10'] } },
  };
  const b = E.weekGoals(wedModel, si, { alc: 1, caf: true }, { journal });
  const alc = b.items.find((x) => x.key === 'alc');
  const caf = b.items.find((x) => x.key === 'caf');
  assert.deepEqual([alc.done, alc.goal, alc.ok], [2, 1, false]);
  assert.equal(caf.due - caf.done, 1);
  // ohne Tagebuch (Server): Alkohol aus den Störfaktoren, Kaffee-Ziel fällt weg
  const srv = E.weekGoals(wedModel, si, { alc: 3, caf: true }, { conf: { [start]: { a: 2 } } });
  assert.equal(srv.items.find((x) => x.key === 'alc').done, 1);
  assert.equal(srv.items.find((x) => x.key === 'caf'), undefined);
  // Vorlagen und Prüfung der Werte
  for (const t of Object.values(E.GOAL_TEMPLATES)) assert.deepEqual(E.normGoals(t.goals), { ...t.goals });
  assert.deepEqual(E.normGoals({ train: 'x', sleepH: 30, steps: 9000, z2: -5, alc: 9, caf: 'ja', tpl: 'fit' }), { ...E.GOAL_DEFAULTS, steps: 9000, tpl: 'fit' });
  assert.equal(E.normGoals({ tpl: 'quatsch' }).tpl, undefined);
  // Zielbilanz und Hebel als Satz
  assert.match(E.goalBalance(b), /^Wochenziele: \d von \d geschafft \(.*Alkohol 2\/1.*\)\.$/);
  assert.equal(E.leverTip({ label: 'Alkohol', v: -11.6, what: 'HRV' }), 'Dein stärkster Hebel: Alkohol – danach ist deine HRV im Schnitt 12 % tiefer. Nächste Woche an 1–2 Abenden mehr darauf verzichten.');
  assert.match(E.leverTip({ label: 'Sauna', v: 8, what: 'Recovery' }), /Recovery im Schnitt 8 % höher\. Plane es nächste Woche 2–3-mal ein\./);
  assert.equal(E.leverTip({ label: 'x', v: 0.2 }), '');
  assert.equal(E.leverTip(null), '');
});

test('P23: Krankheitsmodus – Pausen prüfen, Ablauf nach 14 Tagen, Rückkehr-Plan', () => {
  // Prüfen: Unsinn fällt weg, Ende höchstens 60 Tage, symptomfreie Tage sortiert
  const clean = E.cleanPauses([
    { s: '2026-11-05', k: 'krank', f: ['2026-11-07', '2026-11-06', '2026-11-06', '2026-11-01', 'x'], inf: 1 },
    { s: '2026-10-01', k: 'urlaub', u: '2027-05-01' },
    { s: 'gestern', k: 'krank' },
    { s: '2026-11-01', k: 'faul' },
    null,
  ]);
  assert.deepEqual(clean, [
    { s: '2026-10-01', u: '2026-11-30', k: 'urlaub' },
    { s: '2026-11-05', u: '2026-11-18', k: 'krank', inf: 1, f: ['2026-11-06', '2026-11-07'] },
  ]);
  // 14 Tage, dann sicher aus – mit Rückfrage (expired); beendet: weder an noch abgelaufen
  const p = [{ s: '2026-11-01', k: 'krank' }];
  assert.deepEqual(E.sickMode(p, '2026-11-01'), { on: true, pause: { s: '2026-11-01', u: '2026-11-14', k: 'krank' }, day: 1, left: 13, expired: false });
  assert.equal(E.sickMode(p, '2026-11-14').on, true);
  const gone = E.sickMode(p, '2026-11-15');
  assert.deepEqual([gone.on, gone.expired], [false, true]);
  const done = E.sickMode([{ s: '2026-11-01', e: '2026-11-04', k: 'krank' }], '2026-11-15');
  assert.deepEqual([done.on, done.expired], [false, false]);
  assert.equal(E.sickMode([{ s: '2026-11-01', k: 'urlaub' }], '2026-11-02').on, false);
  // Rückkehr: Ruhe bis 2 symptomfreie Tage → locker (Werte noch nicht zurück) → steigern
  const m = structuredClone(wedModel);
  const i = m.days.length - 1;
  const today = at(m, i);
  const d = m.days[i];
  const s = E.addDays(today, -4);
  assert.equal(E.returnPlan(m, i, []), null);
  const rest = E.returnPlan(m, i, [{ s, k: 'krank', f: [today] }]);
  assert.deepEqual([rest.stage, rest.day, rest.free, rest.freeToday], ['rest', 5, 1, true]);
  d.rhr = d.base.rhr.mean + 6; // Ruhepuls noch 6 bpm drüber
  const f2 = [E.addDays(today, -1), today];
  const easy = E.returnPlan(m, i, [{ s, k: 'krank', f: f2 }]);
  assert.equal(easy.stage, 'easy');
  assert.equal(easy.base.back, false);
  assert.equal(easy.base.items.find((x) => x.key === 'rhr').ok, false);
  assert.match(easy.base.items.find((x) => x.key === 'rhr').text, /^\+6 bpm$/);
  d.rhr = d.base.rhr.mean + 2;
  d.hrv = Math.exp(d.base.hrv.mean) * 0.95;
  // Werte zurück, aber erst der erste lockere Tag: noch nicht steigern (locker kommt vor steigern)
  const first = E.returnPlan(m, i, [{ s, k: 'krank', f: f2 }]);
  assert.equal(first.stage, 'easy');
  assert.equal(first.base.back, true);
  const f3 = [E.addDays(today, -2), ...f2];
  const build = E.returnPlan(m, i, [{ s, k: 'krank', f: f3 }]);
  assert.equal(build.stage, 'build');
  assert.equal(build.base.back, true);
  // Symptome heute: wieder Ruhe; gestern frei, heute noch nicht angetippt: zählt bis gestern
  assert.equal(E.returnPlan(m, i, [{ s, k: 'krank', f: f2 }], { sickToday: true }).stage, 'rest');
  assert.equal(E.freeRun({ s, f: [E.addDays(today, -2), E.addDays(today, -1)] }, today), 2);
  // „heute“ über das letzte Datum hinaus (die Daten von heute fehlen noch)
  const next = E.addDays(today, 1);
  assert.equal(E.returnPlan(m, i, [{ s: next, k: 'krank' }]), null);
  assert.equal(E.returnPlan(m, i, [{ s: next, k: 'krank' }], { date: next }).day, 1);
});

test('P23: Krankheitsmodus vorschlagen – ab Stufe „hoch“ oder 2 Tagen angeschlagen, einmal je Episode', () => {
  const m = structuredClone(wedModel);
  const i = m.days.length - 1;
  const today = at(m, i);
  m.days[i].ill = { level: 3 };
  assert.equal(E.sickSuggest(m, i).why, 'level');
  // abgelehnt: 10 Tage Ruhe; danach wieder
  assert.equal(E.sickSuggest(m, i, { asked: E.addDays(today, -3) }), null);
  assert.equal(E.sickSuggest(m, i, { asked: E.addDays(today, -10) }).why, 'level');
  // läuft schon / gerade erst beendet: nicht fragen
  assert.equal(E.sickSuggest(m, i, { pauses: [{ s: E.addDays(today, -1), k: 'krank' }] }), null);
  assert.equal(E.sickSuggest(m, i, { pauses: [{ s: E.addDays(today, -9), e: E.addDays(today, -4), k: 'krank' }] }), null);
  assert.equal(E.sickSuggest(m, i, { pauses: [{ s: E.addDays(today, -20), e: E.addDays(today, -12), k: 'krank' }] }).why, 'level');
  // 2 Tage angeschlagen (oder „krank“ im Morgen-Check)
  m.days[i].ill = { level: 1 };
  assert.equal(E.sickSuggest(m, i, { feelDays: [today] }), null);
  assert.equal(E.sickSuggest(m, i, { feelDays: [today, E.addDays(today, -1)] }).why, 'feel');
  assert.equal(E.sickSuggest(m, i, { journal: { [E.addDays(today, -1)]: { krank: true }, [E.addDays(today, -2)]: { krank: true } } }).why, 'feel');
  assert.equal(E.sickSuggest(m, i, { feelDays: [E.addDays(today, -1), E.addDays(today, -3)] }), null);
});

test('P23: Rückblick im Krankheitsmodus ohne Strain- und Schrittziel', () => {
  const m = inTargetModel(wedModel);
  m.days[wed].stats = { ...(m.days[wed].stats || {}), steps: 2000, stepGoal: 8000 };
  assert.match(E.dayReview(m, wed).title, /genau im Ziel$/);
  assert.ok(E.dayReview(m, wed).items.some((x) => /unter Ziel/.test(x)));
  const r = E.dayReview(m, wed, { paused: true });
  assert.match(r.title, /^Strain 10,0 – Ziel pausiert/);
  assert.ok(r.items.includes('2.000 Schritte'));
  assert.ok(r.tonight);
});

// ---------------------------------------------------------------- P24: Rückblicke (Highlights, Langzeit-Trends, Monat, Jahr)

const P24S = { birthYear: 1990, sleepNeed: 480 };
/** Stabile Person (400 Tage ab 2025-01-01) mit Änderung ``f(day)`` an den letzten ``n`` Tagen. */
function changed(seed, n, f) {
  const st = stablePerson(seed);
  for (const k of Object.keys(st.days).sort().slice(-n)) f(st.days[k]);
  return E.analyze(st, P24S);
}

test('P24: Highlights – höchstens 3, höchstens einer negativ (auch wenn alles schlechter wird)', () => {
  for (const seed of [7, 11, 23]) {
    const plain = E.highlights(E.analyze(stablePerson(seed), P24S));
    assert.ok(plain.length <= 3);
    assert.ok(plain.filter((h) => h.tone === 'bad').length <= 1);
    // die letzten 10 Tage: Ruhepuls +6, HRV −30 %, 90 Min. weniger Schlaf, 3.000 Schritte
    const worse = changed(seed, 10, (d) => {
      d.sleep.rhr += 6;
      d.hrv.avg *= 0.7;
      d.sleep.dur -= 90 * 60;
      d.stats.steps = 3000;
    });
    const hl = E.highlights(worse);
    assert.ok(hl.length >= 1 && hl.length <= 3);
    assert.equal(hl.filter((h) => h.tone === 'bad').length, 1, `seed ${seed}: genau ein negativer Eintrag`);
    for (const h of hl) {
      assert.equal(h.bars.length, 2);
      assert.ok(h.text && h.title && h.tab);
      assert.ok(h.bars.every((b) => b.label && b.text));
    }
    // je Messgröße nur einmal
    assert.equal(new Set(hl.map((h) => h.metric)).size, hl.length);
  }
});

test('P24: Highlights – eine Verbesserung steht vor einer etwas stärkeren Verschlechterung', () => {
  // HRV +30 % (z ≈ 6) gegen 2.400 Schritte weniger (z = −8): negativ zählt nur 70 %
  const m = changed(11, 7, (d) => {
    d.hrv.avg *= 1.3;
    d.stats.steps = 5600;
  });
  const hl = E.highlights(m);
  assert.ok(hl.some((h) => h.metric === 'hrv' && h.tone === 'good'));
  assert.equal(hl[0].tone, 'good');
  // kurze Historie (unter 2 Wochen): nichts
  assert.deepEqual(E.highlights(E.analyze(stablePerson(7, 10), P24S)), []);
});

test('P24: Langzeit-Trends – erkennt einen eingebauten Ruhepuls-Abfall um 3 bpm, stabile Person ohne Ausschlag', () => {
  for (const seed of [7, 11, 23]) {
    const stable = E.longTrends(E.analyze(stablePerson(seed), P24S));
    assert.equal(stable.ready, true);
    const r0 = stable.items.find((x) => x.key === 'rhr');
    assert.equal(r0.sig, false, `seed ${seed}: stabiler Ruhepuls ist nicht „deutlich“`);
    // die letzten 90 Tage 3 bpm niedriger
    const lt = E.longTrends(changed(seed, 90, (d) => (d.sleep.rhr -= 3)));
    const r = lt.items.find((x) => x.key === 'rhr');
    assert.equal(r.sig, true);
    assert.equal(r.tone, 'good');
    assert.ok(r.delta < -1.8 && r.delta > -2.6, `Δ ${r.delta}`); // 90 von 365 Tagen: −3 · (1 − 90/365) ≈ −2,3
    assert.ok(r.z <= -0.5);
    assert.match(r.deltaText, /^−\d/);
  }
  // unter 180 Tagen: noch nicht bereit, mit Rest-Tagen
  const short = E.longTrends(E.analyze(stablePerson(7, 120), P24S));
  assert.deepEqual([short.ready, short.have, short.need, short.items.length], [false, 120, 60, 0]);
});

test('P24: Monatsrückblick stimmt mit der Handrechnung', () => {
  const st = stablePerson(7);
  const act = (date, a) => (st.days[date].acts = [...(st.days[date].acts || []), { id: date, start: '17:00', ...a }]);
  act('2025-11-03', { name: 'Rennrad', type: 'road_biking', dur: 7200, dist: 60000, elev: 800 });
  act('2025-11-10', { name: 'Rolle', type: 'indoor_cycling', dur: 3600, dist: 25000, elev: 0 });
  act('2025-11-15', { name: 'Kraft', type: 'strength_training', dur: 3000 });
  act('2025-11-20', { name: 'Lauf', type: 'running', dur: 2700, dist: 8000, elev: 50 });
  act('2025-10-05', { name: 'Rennrad', type: 'road_biking', dur: 3600, dist: 30000, elev: 300 });
  const m = E.analyze(st, P24S);
  assert.deepEqual(['road_biking', 'indoor_cycling', 'strength_training', 'running'].map((type) => Sp.activityKind({ type })), ['bike', 'bike', 'gym', 'run']);
  const r = E.monthRecap(m, '2025-11');
  const nov = m.days.filter((d) => d.date.startsWith('2025-11'));
  assert.equal(nov.length, 30);
  assert.equal(r.label, 'November 2025');
  assert.equal(r.partial, false);
  // Zonen und Mittel von Hand
  assert.equal(r.green, nov.filter((d) => d.zone === 'green').length);
  assert.equal(r.yellow, nov.filter((d) => d.zone === 'yellow').length);
  assert.equal(r.red, nov.filter((d) => d.zone === 'red').length);
  const avg = (f) => nov.reduce((s, d) => s + f(d), 0) / nov.length;
  assert.ok(Math.abs(r.rhr - avg((d) => d.rhr)) < 1e-9);
  assert.ok(Math.abs(r.sleep - avg((d) => d.sleepMin)) < 1e-9);
  // Training: 4 Einheiten, 16.500 s = 4,583 Std.; km nur draußen (60 + 8), Höhenmeter 800 + 50
  assert.equal(r.sessions, 4);
  assert.ok(Math.abs(r.hours - 16500 / 3600) < 1e-9);
  assert.ok(Math.abs(r.km - 68) < 1e-9);
  assert.equal(r.elev, 850);
  const by = Object.fromEntries(r.sports.map((s) => [s.kind, s]));
  assert.deepEqual([by.bike.n, by.bike.hours, by.bike.km, by.bike.elev], [2, 3, 60, 800]);
  assert.deepEqual([by.gym.n, by.run.n, by.run.km, by.run.elev], [1, 1, 8, 50]);
  assert.equal(r.sports[0].kind, 'bike'); // nach Stunden sortiert
  // beste Nacht (höchster Schlaf-Score, bei Gleichstand die frühere) und härtester Tag (höchster Strain)
  const best = nov.reduce((a, b) => (b.sleepScore.value > a.sleepScore.value ? b : a));
  assert.deepEqual(r.bestNight, { date: best.date, score: best.sleepScore.value, sleepMin: best.sleepMin });
  const hard = nov.reduce((a, b) => (b.strain > a.strain ? b : a));
  assert.deepEqual(r.hardest, { date: hard.date, strain: hard.strain });
  // Vormonat: 1 Einheit, 30 km
  assert.equal(r.prev.ym, '2025-10');
  assert.deepEqual([r.prev.sessions, r.prev.km, r.prev.elev], [1, 30, 300]);
  const oct = m.days.filter((d) => d.date.startsWith('2025-10'));
  const row = r.rows.find((x) => x.key === 'rhr');
  assert.ok(Math.abs(row.prev - oct.reduce((s, d) => s + d.rhr, 0) / oct.length) < 1e-9);
  assert.ok(Math.abs(row.delta - (row.cur - row.prev)) < 1e-9);
  assert.equal(r.rows.find((x) => x.key === 'hours').tone, 'flat'); // Training: neutral bewertet
  // Text für die Mitteilung
  const t = E.monthRecapText(r);
  assert.equal(t.title, 'Dein November 📅');
  assert.match(t.body, new RegExp(`^${r.green} grüne Tage · 4 Trainings, 4:35 Std\\. \\(60 km Rad, 800 Hm\\)\\.`));
  assert.match(t.body, /Gegenüber Oktober|ähnlich wie im Oktober/);
  // Monat ohne Daten: null · Monatsliste neueste zuerst
  assert.equal(E.monthRecap(m, '2024-06'), null);
  assert.deepEqual(E.recapMonths(m).slice(0, 3), ['2026-02', '2026-01', '2025-12']);
  // laufender Monat
  assert.equal(E.monthRecap(m, '2026-02').partial, true);
  assert.equal(E.prevMonth('2026-01'), '2025-12');
});

test('P24: Monatsrückblick – Lifestyle-Highlight nur mit Tagebuch', () => {
  const m = E.analyze(stablePerson(7), P24S);
  assert.equal(E.monthRecap(m, '2025-11').lifestyle, null);
  const journal = {};
  for (const d of m.days) if (d.date.startsWith('2025-11') && Number(d.date.slice(8)) % 3 === 0) journal[d.date] = { _done: true, meditation: true };
  const life = E.monthRecap(m, '2025-11', { journal }).lifestyle;
  assert.ok(life && life.n >= 3);
  assert.match(life.text, /Meditation|stärkster Hebel|Am häufigsten/);
});

/** Store um ``n`` Tage verschieben (anderer Datenbeginn). */
const shiftStore = (st, n) => ({ ...st, days: Object.fromEntries(Object.entries(st.days).map(([k, v]) => [E.addDays(k, n), v])) });

test('P24: Jahresrückblick – Karten, ehrlich „seit <Monat>“ und Jahr-Wahl', () => {
  // ganzes Jahr 2025
  const full = E.yearReview(E.analyze(stablePerson(7), P24S), 2025);
  assert.equal(full.title, 'Dein 2025');
  assert.equal(full.since, null);
  assert.equal(full.sub, 'das ganze Jahr');
  assert.ok(full.cards.length >= 3 && full.cards.length <= 8);
  assert.equal(new Set(full.cards.map((c) => c.key)).size, full.cards.length);
  const sleep = full.cards.find((c) => c.key === 'sleep');
  assert.ok(sleep);
  // Nächte mit vollem Bedarf: als Zahl – oder, wenn es kaum welche gab, ehrlich im Satz (dann nicht im geteilten Bild)
  if (sleep.title === 'Genug geschlafen') assert.ok(Number(sleep.big) <= 365 && /^\d+ % /.test(sleep.share));
  else assert.ok(/^(Nur [1-9]\d* von \d+ Nächten deckten|Keine deiner \d+ Nächte deckte) /.test(sleep.sub) && sleep.share === null);
  // Veränderungen, die gerundet null sind: „±0“ statt „−0“
  const [rhrM, sleepM, trainM] = ['rhr', 'sleep', 'train'].map((k) => E.TREND_METRICS.find((x) => x.key === k));
  assert.deepEqual([E.metricDelta(rhrM, -0.02), E.metricDelta(rhrM, -0.3), E.metricDelta(sleepM, -0.2), E.metricDelta(sleepM, 75), E.metricDelta(trainM, 0.25 / 7)], ['±0,0 bpm', '−0,3 bpm', '±0 Min.', '+1 Std. 15 Min.', '+15 Min./Woche']);
  assert.ok(full.cards.some((c) => c.key === 'heart'));
  assert.equal(full.cards.find((c) => c.key === 'ill')?.big, '0');
  // Daten erst ab 14. Mai: „seit Mai“
  const part = E.yearReview(E.analyze(shiftStore(stablePerson(7, 230), 133), P24S), 2025);
  assert.equal(part.since, 'Mai');
  assert.equal(part.sub, 'seit Mai');
  assert.ok(E.shareLines(part).includes('seit Mai'));
  assert.equal(E.yearReview(E.analyze(stablePerson(7), P24S), 2023), null);
  // ab 1. Dezember das laufende Jahr, sonst das vorige; Hinweis im Dezember und Januar
  assert.deepEqual(['2026-12-01', '2026-11-30', '2027-01-15'].map(E.reviewYear), [2026, 2025, 2026]);
  assert.deepEqual(['2026-12-01', '2027-01-31', '2027-02-01', '2026-11-30'].map(E.reviewFresh), [true, true, false, false]);
});

test('P24: Jahresrückblick der Demo mit Trainings, Infekt und Teilen-Text ohne Rohwerte', () => {
  const st = makeDemoStore({ now: new Date('2026-12-03T08:00:00'), history: 120 });
  // wie in der App: „krank“ aus dem Morgen-Check wird zum Infekt-Label
  const pos = Object.entries(st.journal).filter(([, e]) => e?.krank).map(([s]) => ({ s, src: 'journal' }));
  const m = E.analyze({ ...st, illness: { pos } }, {});
  const profile = { birthYear: 1988, sex: 'male', weight: 78, height: 182 };
  const rv = E.yearReview(m, 2026, { journal: st.journal, profile });
  assert.ok(rv.cards.length >= 6 && rv.cards.length <= 8, `${rv.cards.length} Karten`);
  assert.equal(rv.since, MONTHS_DE[Number(m.days[0].date.slice(5, 7)) - 1]);
  for (const key of ['train', 'bike', 'sleep', 'heart', 'green']) assert.ok(rv.cards.some((c) => c.key === key), key);
  const ill = rv.cards.find((c) => c.key === 'ill');
  assert.ok(ill && Number(ill.big) >= 1, `Infekte: ${ill?.big}`);
  assert.match(ill.sub, /bemerkt|ersten Krankheitstag/);
  // nie „Nur 0 von …“
  assert.doesNotMatch(rv.cards.find((c) => c.key === 'sleep').sub, /Nur 0 /);
  const lines = E.shareLines(rv);
  assert.equal(lines[0], 'Dein 2026');
  const text = lines.join('\n');
  // keine Gesundheits-Rohwerte: kein bpm/ms, kein Puls-Alter, keine Infekte, kein Tagebuch
  assert.doesNotMatch(text, /bpm|\bms\b|Puls-Alter|Infekt|Jahre|%\s*(Recovery|HRV)/);
  for (const c of rv.cards.filter((x) => ['heart', 'age', 'ill', 'life'].includes(x.key))) {
    assert.ok(!text.includes(c.sub), `${c.key}: Satz nicht im Bild`);
    if (c.key !== 'heart') assert.equal(c.share, null);
  }
  const heart = rv.cards.find((c) => c.key === 'heart');
  assert.doesNotMatch(heart.share, /\d/); // nur Worte: gesunken, gestiegen, stabil
  assert.ok(lines.length <= 2 + rv.cards.length);
});
const MONTHS_DE = ['Januar', 'Februar', 'März', 'April', 'Mai', 'Juni', 'Juli', 'August', 'September', 'Oktober', 'November', 'Dezember'];

test('P24: Demo-Vorgeschichte ändert die letzten 90 Tage nicht', () => {
  const a = makeDemoStore({ now: NOW });
  const b = makeDemoStore({ now: NOW, history: 120 });
  assert.equal(Object.keys(b.days).length, Object.keys(a.days).length + 120);
  for (const [date, day] of Object.entries(a.days)) assert.deepEqual(b.days[date], day, date);
});

test('P24 Review: Teilen-Text nur mit Erfolgen, kein „0 Hm“, Einzahl im Monats-Push', () => {
  // Ruhepuls steigt im Jahr um 4 bpm: kein „Ruhepuls gestiegen“ im geteilten Bild
  const st = stablePerson(11);
  for (const k of Object.keys(st.days)) if (k >= '2025-10-01') st.days[k].sleep.rhr += 4;
  // eine Radfahrt ohne Höhenmeter
  st.days['2025-06-10'].acts = [{ id: 'r1', start: '17:00', name: 'Rad', type: 'road_biking', dur: 3600, dist: 30000, elev: 0 }];
  const rv = E.yearReview(E.analyze(st, P24S), 2025);
  const heart = rv.cards.find((c) => c.key === 'heart');
  assert.ok(heart && heart.tone === 'bad', 'Ruhepuls gestiegen');
  assert.ok(heart.share === null || !/gestiegen.*Ruhepuls|Ruhepuls gestiegen|HRV gesunken|stabil/.test(heart.share), heart.share);
  const lines = E.shareLines(rv).join('\n');
  assert.doesNotMatch(lines, /Ruhepuls gestiegen|HRV gesunken/);
  const bike = rv.cards.find((c) => c.key === 'bike');
  assert.equal(bike.share, '30 km Rad');
  assert.equal(bike.sub, '1 Fahrt');
  // genau ein grüner Tag im Monat: Einzahl
  const t = E.monthRecapText({ ym: '2026-11', green: 1, sessions: 0, hours: 0, sports: [], records: [], bests: [], bestNight: null, hardest: null, prev: null, rows: [] });
  assert.match(t.body, /^1 grüner Tag · kein Training\./);
});

test('P25 analyzeSliced: gleiches Modell wie analyze, Pausen nach Zeitbudget, Abbruch per stop()', async () => {
  const s = makeDemoStore({ now: NOW, days: 200 });
  const settings = { sport: 'rad' };
  const plain = (m) => JSON.stringify({ ...m, influences: undefined });
  const a = E.analyze(s, settings);
  let pauses = 0;
  const b = await E.analyzeSliced(s, settings, { budget: 0, pause: async () => void pauses++ });
  assert.equal(plain(b), plain(a));
  assert.ok(pauses > 3 * 150, `Pausen je Tag in allen drei Schleifen (${pauses})`);
  // Abbruch: nach der zweiten Pause kommt nichts mehr
  let n = 0;
  const stopped = await E.analyzeSliced(s, settings, { budget: 0, pause: async () => void n++, stop: () => n >= 2 });
  assert.equal(stopped, null);
  assert.equal(n, 2);
  // Ohne Tage wie analyze
  assert.deepEqual(await E.analyzeSliced({ days: {} }), E.analyze({ days: {} }));
  // nextTask löst auf (MessageChannel/setTimeout in Node)
  await E.nextTask();
  // Median: Zahlen schnell, sonst wie bisher (null/Text: Sortierung mit Vergleichsfunktion)
  assert.equal(E.median([3, 1, 2]), 2);
  assert.equal(E.median([4, 1, 3, 2]), 2.5);
  assert.equal(E.median([]), null);
  assert.equal(E.median([2, null, 1]), 1);
});
