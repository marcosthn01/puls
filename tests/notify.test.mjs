// Tests für Zeitplan-Entscheidung und Benachrichtigungen (ohne Versand)
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { makeDemoStore } from '../app/demo.js';
import * as E from '../app/engine.js';
import { dueMessages, localNow, morningReport, needsNightWatch, planRun, readStore, saveToStore, seal, sleepScoreLine, unseal } from '../sync/notify.mjs';

const store = makeDemoStore({ now: new Date('2026-11-09T16:30:00') });
const model = E.analyze(store, {});
const today = model.days[model.days.length - 1].date;
const at = (h, m = 0, date = today) => ({ date, minutes: h * 60 + m, weekday: E.weekday(date) });
const sub = { subscription: { endpoint: 'https://x' } };

test('Morgens kommt der Morgenbericht genau einmal', () => {
  const m = dueMessages(model, at(7, 30), {}).find((x) => x.kind === 'morning');
  assert.ok(m && /Morgenbericht · Recovery \d+ %/.test(m.title) && /Training: (Rad|Gym|Heute Pause|Erledigt)/.test(m.body), m?.body);
  // Schlaf, HRV/Ruhepuls gegenüber normal und die Schlafenszeit stehen drin; Tippen öffnet die App auf „Heute“
  assert.match(m.body, /Schlaf \d+:\d\d Std\./);
  assert.match(m.body, /HRV \d+ ms \([+−]\d+ %\)/);
  assert.match(m.body, /Heute ins Bett um \d\d:\d\d/);
  assert.match(m.url, /\?tab=heute$/);
  assert.ok(!dueMessages(model, at(7, 30), { morning: today }).some((x) => x.kind === 'morning'));
  assert.ok(!dueMessages(model, at(15), {}).some((x) => x.kind === 'morning'));
  assert.deepEqual(dueMessages(model, at(8, 0, E.addDays(today, 1)), {}), []);
});

test('Morgenbericht nennt Puls\' eigenen Schlaf-Score als Satz – auch in der Kurzfassung', () => {
  const d = model.days[model.days.length - 1];
  const sc = d.sleepScore;
  assert.ok(sc && sc.value >= 0 && sc.value <= 100);
  const m = dueMessages(model, at(7, 30), {}).find((x) => x.kind === 'morning');
  assert.match(m.body, /^Schlaf-Score \d+ \((sehr hoch|hoch|mittel|niedrig|sehr niedrig)\)( – größter Abzug: .+)?\.$/m);
  assert.ok(m.body.includes(`Schlaf-Score ${sc.value} (${sc.label})`));
  // Reihenfolge: erst Schlaf, dann Score, dann Körperwerte
  const lines = m.body.split('\n');
  assert.ok(lines.findIndex((l) => l.startsWith('Schlaf-Score')) === lines.findIndex((l) => l.startsWith('Schlaf ')) + 1, m.body);
  const short = morningShort(model);
  assert.match(short.body, new RegExp(`Schlaf-Score ${sc.value}`));
  // großer Abzug kommt als Grund dazu, kleiner nicht
  assert.equal(sleepScoreLine({ sleepScore: { value: 52, label: 'niedrig', top: { minus: 12, why: '2 Std. 5 Min. weniger geschlafen als dein Bedarf' } } }), 'Schlaf-Score 52 (niedrig) – größter Abzug: 2 Std. 5 Min. weniger geschlafen als dein Bedarf.');
  assert.equal(sleepScoreLine({ sleepScore: { value: 91, label: 'sehr hoch', top: { minus: 3, why: 'x' } } }), 'Schlaf-Score 91 (sehr hoch).');
  assert.equal(sleepScoreLine({ sleepScore: null }), '');
  // ohne Score (keine Nacht) kein leerer Satz
  const copy = structuredClone(model);
  copy.days[copy.days.length - 1].sleepScore = null;
  assert.doesNotMatch(morningReport(copy).body, /Schlaf-Score/);
});

test('Nachmittags kommt ein Hinweis zum Trainingsziel', () => {
  const m = dueMessages(model, at(16), { morning: today }).find((x) => x.kind === 'afternoon');
  assert.ok(m, 'afternoon fehlt');
  assert.match(m.title, /Ziel|Min\.|Energie|Genug/);
  assert.ok(!dueMessages(model, at(16), { morning: today, afternoon: today }).some((x) => x.kind === 'afternoon'));
});

test('Abends kommt die Schlaf-Erinnerung kurz vor der Schlafenszeit', () => {
  const bed = E.bedtimePlan(model, model.days.length - 1).options[0].bed;
  const msgs = dueMessages(model, { ...at(0), minutes: 1440 + bed - 30 }, { morning: today, afternoon: today, evening: today });
  assert.equal(msgs.filter((x) => x.kind === 'bedtime').length, 1);
  assert.match(msgs.find((x) => x.kind === 'bedtime').body, /Ins Bett um \d\d:\d\d/);
  assert.ok(!dueMessages(model, { ...at(0), minutes: 1440 + bed - 150 }, { morning: today }).some((x) => x.kind === 'bedtime'));
});

test('Zeitplan: morgens bis die Nacht da ist, sonst nur mit Anlass', () => {
  assert.equal(planRun({ now: at(6), state: null, model }).sync, true);
  assert.equal(planRun({ now: at(6), state: { morningDone: today }, model }).sync, false);
  assert.equal(planRun({ now: at(16), state: null, model }).sync, false); // ohne Benachrichtigungen
  assert.equal(planRun({ now: at(16), state: { ...sub, sent: {} }, model }).sync, true);
  const weeklyDay = [0, 5].includes(at(16).weekday);
  assert.equal(planRun({ now: at(16), state: { ...sub, sent: { afternoon: today } }, model }).sync, weeklyDay);
  assert.equal(planRun({ now: at(16), state: { ...sub, sent: { afternoon: today, weekly: today } }, model }).sync, false);
  const bed = E.bedtimePlan(model, model.days.length - 1).options[0].bed;
  assert.equal(planRun({ now: { ...at(0), minutes: 1440 + bed - 30 }, state: { ...sub, sent: {} }, model }).sync, true);
  assert.equal(planRun({ now: { ...at(0), minutes: 1440 + bed - 100 }, state: { ...sub, sent: { steps: today, evening: today } }, model }).sync, false);
  assert.equal(planRun({ now: at(3, 50), state: { ...sub, sent: {} }, model }).sync, false); // vor 4 Uhr
  // Mittag und früher Abend (Morgen schon erledigt)
  const done = { ...sub, morningDone: today };
  assert.equal(planRun({ now: at(12, 47), state: { ...done, sent: { morning: today } }, model }).sync, true);
  assert.equal(planRun({ now: at(12, 47), state: { ...done, sent: { morning: today, midday: today } }, model }).sync, false);
  assert.equal(planRun({ now: at(12, 47), state: { morningDone: today }, model }).sync, false); // ohne Abo
  assert.equal(planRun({ now: at(18, 17), state: { ...sub, sent: {} }, model }).sync, true);
  assert.equal(planRun({ now: at(18, 17), state: { ...sub, sent: { steps: today, afternoon: today } }, model }).sync, false);
  // abgewählte Arten lösen keinen Lauf aus
  const off = { ...done, sent: { morning: today }, prefs: { midday: false, steps: false, afternoon: false } };
  assert.equal(planRun({ now: at(12, 47), state: off, model }).sync, false);
  assert.equal(planRun({ now: at(18, 17), state: off, model }).sync, false);
});

test('Morgenfenster ab 4 Uhr: um 04:08, 04:38 und 04:58 ist der Morgen dran', () => {
  const last = model.days[model.days.length - 1];
  const noNight = { ...model, days: [...model.days.slice(0, -1), { ...last, sleep: null }] };
  for (const [h, m] of [[4, 8], [4, 38], [4, 58]]) {
    // Nacht fehlt noch: Morgenwache statt vollem Abruf (auch ohne Benachrichtigungen und ohne Daten)
    for (const [st, mdl] of [[{ ...sub, sent: {} }, noNight], [null, null]]) {
      const r = planRun({ now: at(h, m), state: st, model: mdl });
      assert.equal(r.kind, 'morning');
      assert.deepEqual([r.sync, r.watch], [false, true], `${h}:${m}`);
    }
    // Nacht ist schon da: gleich abrufen
    const r = planRun({ now: at(h, m), state: { ...sub, sent: {} }, model });
    assert.deepEqual([r.kind, r.sync, r.watch], ['morning', true, false]);
  }
  // Wache und Planer haben dasselbe Fenster
  assert.equal(planRun({ now: at(3, 59), state: null, model: null }).sync || planRun({ now: at(3, 59), state: null, model: null }).watch, false);
  assert.equal(planRun({ now: at(12, 29), state: null, model: noNight }).watch, true);
  assert.equal(planRun({ now: at(12, 30), state: null, model: noNight }).watch, false);
  // Morgenbericht ab 4 Uhr, sobald die Nacht da ist
  assert.ok(dueMessages(model, at(4, 38), {}).some((x) => x.kind === 'morning'));
});

test('Morgen-Abruf erledigt, Bericht aber nicht verschickt: der nächste Lauf holt ihn nach', () => {
  // z. B. kam die Nacht mit einem Code-Push – der verschickt nichts
  const st = { ...sub, morningDone: today, sent: {} };
  const r = planRun({ now: at(9, 8), state: st, model });
  assert.deepEqual([r.sync, r.kind], [true, 'morning']);
  assert.equal(planRun({ now: at(9, 8), state: { ...st, sent: { morning: today } }, model }).sync, false);
});

/** Modell mit geänderten Werten für heute. */
function todayWith(stats = {}, stressDay) {
  const copy = structuredClone(store);
  const key = Object.keys(copy.days).sort().pop();
  Object.assign(copy.days[key].stats, stats);
  if (stressDay !== undefined) copy.days[key].stressDay = stressDay;
  return E.analyze(copy, {});
}

test('Mittags: Hinweis auf zu wenig Schritte oder hohen Stress', () => {
  const lazy = todayWith({ steps: 1200, stepGoal: 9000 }, null);
  const m = dueMessages(lazy, at(12, 30), { morning: today }).find((x) => x.kind === 'midday');
  assert.ok(m, 'midday fehlt');
  assert.match(m.title, /Erst 1\.200 Schritte/);
  assert.match(m.body, /9\.000/);
  assert.ok(!dueMessages(lazy, at(12, 30), { morning: today, midday: today }).some((x) => x.kind === 'midday'));
  assert.ok(!dueMessages(lazy, at(10, 30), { morning: today }).some((x) => x.kind === 'midday'));
  // genug gelaufen, wenig Stress: keine Nachricht
  const fine = todayWith({ steps: 6000, stepGoal: 9000 }, null);
  assert.ok(!dueMessages(fine, at(12, 30), { morning: today }).some((x) => x.kind === 'midday'));
  // hoher Stress in der letzten Stunde geht vor
  const stress = Array.from({ length: 8 }, (_, k) => [12 * 60 + 30 - 70 + k * 10, 70]);
  const tense = todayWith({ steps: 1200 }, { stress, bb: [] });
  assert.match(dueMessages(tense, at(12, 30), { morning: today }).find((x) => x.kind === 'midday').title, /Stress/);
});

test('Früher Abend: noch fehlende Schritte oder Ziel geschafft', () => {
  const short = todayWith({ steps: 5400, stepGoal: 8000 });
  const m = dueMessages(short, at(18, 20), { morning: today }).find((x) => x.kind === 'steps');
  assert.ok(m && /Noch 2\.600 Schritte/.test(m.title), m?.title);
  assert.match(m.body, /5\.400 von 8\.000 .* \d+ Min\./);
  const done = todayWith({ steps: 10400, stepGoal: 8000 });
  assert.match(dueMessages(done, at(18, 20), { morning: today }).find((x) => x.kind === 'steps').title, /geschafft/);
  assert.ok(!dueMessages(short, at(18, 20), { steps: today }).some((x) => x.kind === 'steps'));
  assert.ok(!dueMessages(short, at(21, 0), {}).some((x) => x.kind === 'steps'));
});

test('Abgewählte Benachrichtigungen kommen nicht', () => {
  const short = todayWith({ steps: 1200 });
  const prefs = { morning: false, midday: false, steps: false };
  assert.ok(!dueMessages(short, at(7, 30), {}, prefs).some((x) => x.kind === 'morning'));
  assert.ok(!dueMessages(short, at(12, 30), {}, prefs).some((x) => x.kind === 'midday'));
  assert.ok(!dueMessages(short, at(18, 20), {}, prefs).some((x) => x.kind === 'steps'));
  assert.ok(dueMessages(short, at(18, 20), {}, { midday: false }).some((x) => x.kind === 'steps'));
});

test('Freitags: Erinnerung an die Intensitätsminuten der Woche', () => {
  const friday = model.days.map((d) => d.date).filter((d) => E.weekday(d) === 5).pop();
  const keys = Object.keys(store.days).filter((k) => k <= friday);
  const copy = structuredClone(Object.fromEntries(keys.map((k) => [k, store.days[k]])));
  for (const k of keys.slice(-5)) Object.assign(copy[k].stats, { imMod: 10, imVig: 5 }); // Mo–Fr je 20
  const m5 = E.analyze({ ...store, days: copy }, {});
  const w = dueMessages(m5, at(16, 0, friday), {}).find((x) => x.kind === 'weekly');
  assert.ok(w, 'weekly fehlt');
  assert.equal(w.title, 'Noch 50 Intensitätsminuten diese Woche');
  assert.match(w.body, /Bisher 100 von 150/);
  for (const k of keys.slice(-5)) Object.assign(copy[k].stats, { imMod: 40, imVig: 0 });
  const m6 = E.analyze({ ...store, days: copy }, {});
  assert.ok(!dueMessages(m6, at(16, 0, friday), {}).some((x) => x.kind === 'weekly'));
});

test('Sonntags kommt der Wochenbericht', () => {
  const sunday = model.days.map((d) => d.date).filter((d) => E.weekday(d) === 0).pop();
  const keys = Object.keys(store.days).filter((k) => k <= sunday);
  const m2 = E.analyze({ ...store, days: Object.fromEntries(keys.map((k) => [k, store.days[k]])) }, {});
  const w = dueMessages(m2, at(17, 0, sunday), {}).find((x) => x.kind === 'weekly');
  assert.ok(w && w.title.startsWith('Deine Woche'));
});

test('Zustand wird verschlüsselt und wieder gelesen', async () => {
  const box = await seal({ a: 1, sub: { endpoint: 'https://x' } }, 'test-passwort-123', 1000);
  assert.ok(!JSON.stringify(box).includes('https://x'));
  assert.deepEqual(await unseal(box, 'test-passwort-123'), { a: 1, sub: { endpoint: 'https://x' } });
  await assert.rejects(unseal(box, 'falsch-falsch'));
});

test('Datenbox: v1 und v2 (gzip) werden gelesen, notify schreibt data.enc.json gepackt', async () => {
  const obj = { a: [1, 'ä'], days: { '2026-11-01': { rhr: 50 } } };
  const v1 = await seal(obj, 'test-passwort-123', 1000);
  const v2 = await seal(obj, 'test-passwort-123', 1000, { zip: true });
  assert.equal(v1.v, 1);
  assert.equal(v1.z, undefined);
  assert.deepEqual([v2.v, v2.z], [2, 'gzip']);
  assert.deepEqual(await unseal(v1, 'test-passwort-123'), obj);
  assert.deepEqual(await unseal(v2, 'test-passwort-123'), obj);
  await assert.rejects(unseal({ ...v1, z: 'brotli' }, 'test-passwort-123'));

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'puls-p25-'));
  try {
    // Alter Stand (v1) im Zwischenspeicher: lesbar; nach dem Speichern liegt er gepackt (v2) da – gleicher Salt
    const P = 'test-passwort-123';
    const old = await seal(structuredClone(store), P, 1000);
    fs.writeFileSync(path.join(dir, 'data.enc.json'), JSON.stringify(old));
    const got = await readStore(dir, P);
    assert.equal(Object.keys(got.data.days).length, Object.keys(store.days).length);
    assert.equal(await saveToStore(dir, got, { vapid: { publicKey: 'pk', privateKey: 'sk' }, sent: {} }, P), true);
    const box = JSON.parse(fs.readFileSync(path.join(dir, 'data.enc.json'), 'utf8'));
    assert.deepEqual([box.v, box.z, box.salt, box.iter], [2, 'gzip', old.salt, old.iter]); // Schlüssel bleibt
    const again = await readStore(dir, P);
    assert.equal(Object.keys(again.data.days).length, Object.keys(store.days).length);
    assert.ok(again.data.push && (await unseal(again.data.push, P)).vapid);
    // Gepackt deutlich kleiner als ungepackt
    const plain = JSON.stringify(await seal(again.data, P, 1000));
    assert.ok(JSON.stringify(box).length < plain.length * 0.35, `${JSON.stringify(box).length} / ${plain.length}`);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Lokale Zeit in Berlin', () => {
  const t = localNow(new Date('2026-11-09T21:15:00Z'), 'Europe/Berlin');
  assert.deepEqual(t, { date: '2026-11-09', minutes: 22 * 60 + 15, weekday: 1 });
});

test('Walking-Pad: Bestätigung nach dem Laufen, nur bei neuen Schritten', async () => {
  const { padMessage } = await import('../sync/notify.mjs');
  const m = todayWith({ steps: 5000, stepGoal: 8000 });
  const copy = structuredClone(store);
  const key = Object.keys(copy.days).sort().pop();
  Object.assign(copy.days[key].stats, { steps: 5000, stepGoal: 8000 });
  copy.days[key].pad = { samples: [[50400, 53100, 3600]], total: 3600, add: 3000, units: [[840, 885, 3600]], min: 45 };
  const withPad = E.analyze(copy, {});
  const msg = padMessage(withPad, at(15), 0);
  assert.equal(msg.title, '👟 Walking-Pad: 3.600 Schritte heute');
  assert.equal(msg.body, 'Heute insgesamt 8.000 von 8.000 – Ziel geschafft 🎉');
  assert.equal(padMessage(withPad, at(15), 3600), null); // schon gemeldet
  assert.equal(padMessage(withPad, at(15), 0, { pad: false }), null);
  assert.equal(padMessage(m, at(15), 0)?.kind ?? null, m.days[m.days.length - 1].pad ? 'pad' : null);
  copy.days[key].pad.add = 0;
  const counted = padMessage(E.analyze(copy, {}), at(15), 0);
  assert.match(counted.body, /^Deine Uhr hatte sie schon mitgezählt\. Heute insgesamt 5\.000 von 8\.000 – noch 3\.000\.$/);
});

test('Morgenwache: startet nur morgens und nur, wenn die Nacht von heute fehlt', () => {
  const last = model.days[model.days.length - 1];
  assert.ok(last.sleep, 'Demo hat eine Nacht');
  assert.equal(needsNightWatch(model, at(7)), false); // Nacht ist da
  const noNight = { ...model, days: [...model.days.slice(0, -1), { ...last, sleep: null }] };
  assert.equal(needsNightWatch(noNight, at(7)), true);
  assert.equal(needsNightWatch(noNight, at(3, 59)), false); // vor 4 Uhr
  assert.equal(needsNightWatch(noNight, at(12, 30)), false); // nach 12:30
  const yesterday = { ...model, days: model.days.slice(0, -1) };
  assert.equal(needsNightWatch(yesterday, at(8)), true); // heute noch gar kein Tag
  assert.equal(needsNightWatch(null, at(8)), true);
});

test('P15 Morgen-Push: auffällige Körperwerte mit Ursache vom Vortag („passt zu Alkohol gestern“)', () => {
  // normaler Morgen ohne Ausreißer: keine Zeile
  const plain = structuredClone(model);
  const li = plain.days.length - 1;
  const band = E.bodyValues(plain, li).items.find((x) => x.key === 'rhr');
  plain.days[li].rhr = Math.round(band.mean);
  plain.days[li].hrv = E.bodyValues(plain, li).items.find((x) => x.key === 'hrv').mean;
  assert.doesNotMatch(morningReport(plain).body, /auffällig/);
  // Ruhepuls weit über dem Band, Alkohol am Vorabend (kommt beim Abruf als Störfaktor ins Infekt-Modell)
  const m = structuredClone(plain);
  m.days[li].rhr = Math.round(band.hi + 6);
  m.days[li].ill = { ...(m.days[li].ill || {}), level: 0, confounders: [{ key: 'alkohol', label: 'Alkohol am Abend', text: '' }] };
  m.days[li - 1].strain = 4;
  const body = morningReport(m).body;
  assert.match(body, /^1 Körperwert auffällig \(Ruhepuls\) – passt zu Alkohol gestern\.$/m, body);
  // steht direkt nach den Körperwerten (HRV/Ruhepuls gegenüber normal)
  const lines = body.split('\n');
  assert.equal(lines.findIndex((l) => /auffällig/.test(l)), lines.findIndex((l) => /^HRV \d+ ms/.test(l)) + 1, body);
  // ohne Ursache nur die Werte
  m.days[li].ill.confounders = [];
  assert.match(morningReport(m).body, /^1 Körperwert auffällig \(Ruhepuls\)\.$/m);
  // mit Infekt-Warnung übernimmt die Warnung (keine doppelte Zeile)
  m.days[li].ill = { level: 2, signals: [{ key: 'rhr', pts: 2, text: 'Ruhepuls +6 bpm über deinem Normalwert' }], confounders: [] };
  assert.doesNotMatch(morningReport(m).body, /Körperwert auffällig/);
});

test('P15 Morgen-Push: Alkohol aus dem Abruf (illness.conf) erreicht die Ursache auch ohne Tagebuch', () => {
  const s2 = structuredClone(store);
  const keys = Object.keys(s2.days).sort();
  const day = keys[keys.length - 1];
  const prev = keys[keys.length - 2];
  s2.illness = { pos: [], neg: [], conf: { [prev]: { a: 2 } } };
  const m = E.analyze(s2, {});
  const li = m.days.length - 1;
  assert.ok(m.days[li].ill.confounders.some((c) => c.key === 'alkohol'));
  const causes = E.nightCauses(m, li);
  assert.ok(causes.some((c) => c.key === 'alkohol'));
  assert.equal(m.days[li].date, day);
});

test('Morgens mit Infekt-Zeichen: Warnung statt Trainingsplan', () => {
  const last = model.days[model.days.length - 1];
  const ill = { level: 2, score: 4, raw: 4, signals: [{ key: 'rhr', pts: 2, text: 'Ruhepuls +5 bpm über deinem Normalwert' }, { key: 'resp', pts: 2, text: 'Atemfrequenz +1,1 Atemzüge/Min. über normal' }] };
  const sickModel = { ...model, days: [...model.days.slice(0, -1), { ...last, ill }] };
  const m = dueMessages(sickModel, at(7, 30), {}).find((x) => x.kind === 'morning');
  assert.match(m.title, /Morgenbericht · Infekt-Frühwarnung erhöht/);
  assert.match(m.body, /Ruhepuls \+5 bpm/);
  assert.match(m.body, /nur locker/);
  // „erhöht“ plus Lastspitze ist ein Alarm (ein Alarmsystem wie in der App): Pause statt locker
  const alarmModel = { ...model, days: [...model.days.slice(0, -1), { ...last, ill, alarm: true }] };
  assert.match(morningReport(alarmModel).body, /Heute Pause/);
});

test('Abends kommt der Abendbericht mit Training, Schritten und Schlafenszeit', () => {
  const i = model.days.length - 1;
  const last = model.days[i];
  const ride = { id: 9, type: 'indoor_cycling', name: 'Gym', start: '17:30', dur: 3300, avgHr: 138, pwr: 182, cad: 88, strain: 9.5 };
  const m2 = { ...model, days: [...model.days.slice(0, -1), { ...last, acts: [ride], stats: { ...(last.stats || {}), steps: 9100, stepGoal: 10000, stress: 31 } }] };
  const msgs = dueMessages(m2, at(20, 30), { morning: today });
  const ev = msgs.find((x) => x.kind === 'evening');
  assert.ok(ev, 'Abendbericht fehlt');
  assert.match(ev.title, /^🌙 Abendbericht · Strain \d+,\d/);
  // Sportart genau wie von Garmin: Indoor-Rad, nicht „Gym“
  assert.match(ev.body, /Training: Indoor-Rad 55 Min\. · 182 W · Ø 138 bpm/);
  assert.match(ev.body, /9\.100 von 10\.000 Schritten · Stress Ø 31/);
  assert.match(ev.body, /Heute Nacht: ins Bett um \d\d:\d\d für \d+:\d\d Std\. Schlaf/);
  // Schritte stehen im Abendbericht – keine zweite Schritt-Nachricht im selben Lauf
  assert.ok(!msgs.some((x) => x.kind === 'steps'));
  assert.ok(!dueMessages(m2, at(20, 30), { morning: today, evening: today }).some((x) => x.kind === 'evening'));
  assert.ok(!dueMessages(m2, at(19, 0), { morning: today }).some((x) => x.kind === 'evening'));
  assert.ok(!dueMessages(m2, at(20, 30), { morning: today }, { evening: false }).some((x) => x.kind === 'evening'));
});

test('Abendbericht: Lauf wird zur passenden Zeit geplant', () => {
  const st = { subscription: { endpoint: 'https://x' }, sent: {}, morningDone: today };
  assert.equal(planRun({ now: at(20, 47), state: st, model }).sync, true);
  assert.equal(planRun({ now: at(20, 47), state: { ...st, sent: { evening: today, steps: today, bedtime: today } }, model }).sync, false);
});

// --- Log im öffentlichen Actions-Lauf: nie die Art einer Nachricht oder den Grund eines Laufs ---

const NOTIFY = fileURLToPath(new URL('../sync/notify.mjs', import.meta.url));
const KIND_WORDS = /\b(test|morning|evening|midday|afternoon|weekly|steps|bedtime|pad)\b|Mittag|Abendbericht|Stress|Bewegung|Schlafenszeit|Schritte|\(/;

// web-push-Attrappe: zufällige Schlüssel, Versand klappt (außer an „dead“-Adressen) und wird mitgeschrieben
const STUB = `import fs from 'node:fs';
export default {
  generateVAPIDKeys: () => ({ publicKey: 'pk-' + Math.random().toString(36).slice(2), privateKey: 'sk' }),
  setVapidDetails() {},
  async sendNotification(sub, body) {
    if (process.env.STUB_LOG) fs.appendFileSync(process.env.STUB_LOG, JSON.stringify({ endpoint: sub.endpoint, msg: JSON.parse(body) }) + '\\n');
    if (sub.endpoint.includes('dead')) { const e = new Error('weg'); e.statusCode = 410; throw e; }
    return { statusCode: 201 };
  },
};
`;
function writeStub(dir, stub) {
  fs.writeFileSync(path.join(dir, 'web-push.mjs'), STUB);
  fs.writeFileSync(path.join(dir, 'hooks.mjs'), `export async function resolve(s, c, next) { return s === 'web-push' ? { url: ${JSON.stringify(stub)}, shortCircuit: true } : next(s, c); }\n`);
  fs.writeFileSync(path.join(dir, 'register.mjs'), "import { register } from 'node:module';\nregister('./hooks.mjs', import.meta.url);\n");
}

// Startet notify.mjs wie in GitHub Actions, aber mit einer web-push-Attrappe (Versand klappt immer, ohne Netz)
function runNotify(cmd, env = {}, inputs = null) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'puls-notify-'));
  const stub = pathToFileURL(path.join(dir, 'web-push.mjs')).href;
  writeStub(dir, stub);
  const extra = {};
  if (inputs) {
    fs.writeFileSync(path.join(dir, 'event.json'), JSON.stringify({ inputs }));
    extra.GITHUB_EVENT_PATH = path.join(dir, 'event.json');
  }
  const r = spawnSync(process.execPath, ['--import', pathToFileURL(path.join(dir, 'register.mjs')).href, NOTIFY, cmd, path.join(dir, 'cache')], {
    env: { PATH: process.env.PATH, PULS_TIMEZONE: 'Europe/Berlin', GITHUB_OUTPUT: path.join(dir, 'out.txt'), ...extra, ...env },
    encoding: 'utf8',
  });
  const out = { stdout: r.stdout, stderr: r.stderr, status: r.status, output: fs.existsSync(path.join(dir, 'out.txt')) ? fs.readFileSync(path.join(dir, 'out.txt'), 'utf8') : '' };
  fs.rmSync(dir, { recursive: true, force: true });
  return out;
}

test('Log: geplanter Lauf ohne Grund (der verriete die fällige Nachricht)', () => {
  const r = runNotify('plan', { GITHUB_EVENT_NAME: 'schedule' });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^Geplanter Lauf: (Garmin abfragen|Morgenwache starten|nichts zu tun)\.\n$/);
  assert.match(r.output, /^sync=(true|false)\nwatch=(true|false)\n$/);
  // Morgens ohne Nacht: die Morgenwache übernimmt, kein voller Abruf
  const early = runNotify('plan', { GITHUB_EVENT_NAME: 'schedule', PULS_NOW: '2026-11-29T03:08:00Z' });
  assert.equal(early.stdout, 'Geplanter Lauf: Morgenwache starten.\n');
  assert.equal(early.output, 'sync=false\nwatch=true\n');
  // Kurzbefehl mit source=plan wird wie ein geplanter Lauf entschieden, die App startet sofort
  const short = runNotify('plan', { GITHUB_EVENT_NAME: 'workflow_dispatch', PULS_NOW: '2026-11-29T03:38:00Z' }, { source: 'plan' });
  assert.equal(short.output, 'sync=false\nwatch=true\n');
  const app = runNotify('plan', { GITHUB_EVENT_NAME: 'workflow_dispatch', PULS_NOW: '2026-11-29T03:38:00Z' }, { source: 'app' });
  assert.equal(app.output, 'sync=true\nwatch=false\n');
});

test('Log: gesendete Nachrichten nur als Anzahl, ohne Art', () => {
  const sub = { subscription: { endpoint: 'https://push.example/abc', keys: { p256dh: 'x', auth: 'y' } } };
  const r = runNotify('send', { GITHUB_EVENT_NAME: 'workflow_dispatch', DATA_PASSPHRASE: 'ein-langes-test-passwort' }, { push_subscription: JSON.stringify(sub) });
  assert.equal(r.status, 0, r.stderr);
  const lines = r.stdout.trim().split('\n');
  assert.ok(lines.includes('Benachrichtigungen: Abo gespeichert.'), r.stdout);
  assert.equal(lines.at(-1), '1 Nachricht(en) gesendet.'); // die Test-Nachricht nach dem Einrichten
  for (const line of lines.filter((l) => !l.startsWith('Morgen: Nacht noch nicht'))) assert.doesNotMatch(line.replace('Nachricht(en)', ''), KIND_WORDS, line);
});

// --- Zustand der App, Sicherung in den Daten, Schlüssel-Schutz (P06) ---

import { spawn } from 'node:child_process';
import http from 'node:http';
import crypto from 'node:crypto';
import { loadState, mayCreateKeys, modelFrom, readAppState, settingsFor } from '../sync/notify.mjs';

const PASS = 'ein-langes-test-passwort';
const SUB = { endpoint: 'https://push.example/abc', expirationTime: null, keys: { p256dh: 'x', auth: 'y' } };
const SETTINGS = { maxHr: 172, wakeTime: '05:45', sleepNeed: 510 };

/** notify.mjs in einem festen Ordner starten (Zwischenspeicher bleibt zwischen den Läufen). */
function notifyIn(dir, cmd, { env = {}, inputs = null } = {}) {
  const stub = pathToFileURL(path.join(dir, 'web-push.mjs')).href;
  writeStub(dir, stub);
  const extra = { STUB_LOG: path.join(dir, 'sent.jsonl') };
  if (inputs) {
    fs.writeFileSync(path.join(dir, 'event.json'), JSON.stringify({ inputs }));
    extra.GITHUB_EVENT_PATH = path.join(dir, 'event.json');
  }
  fs.rmSync(extra.STUB_LOG, { force: true });
  return new Promise((resolve) => {
    const child = spawn(process.execPath, ['--import', pathToFileURL(path.join(dir, 'register.mjs')).href, NOTIFY, cmd, path.join(dir, 'cache')], {
      env: { PATH: process.env.PATH, PULS_TIMEZONE: 'Europe/Berlin', DATA_PASSPHRASE: PASS, GITHUB_EVENT_NAME: 'workflow_dispatch', GITHUB_OUTPUT: path.join(dir, 'out.txt'), ...extra, ...env },
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (b) => (stdout += b));
    child.stderr.on('data', (b) => (stderr += b));
    child.on('close', (status) => {
      const sent = fs.existsSync(extra.STUB_LOG) ? fs.readFileSync(extra.STUB_LOG, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [];
      resolve({ stdout, stderr, status, sent });
    });
  });
}

const cacheFile = (dir, name) => path.join(dir, 'cache', name);
const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
async function writeData(dir, data) {
  fs.mkdirSync(path.join(dir, 'cache'), { recursive: true });
  fs.writeFileSync(cacheFile(dir, 'data.enc.json'), JSON.stringify(await seal(data, PASS, 1000)));
}
const readData = async (dir) => unseal(readJson(cacheFile(dir, 'data.enc.json')), PASS);
/** Zustandsblock wie app.js (stateBlock), verschlüsselt. */
const block = async (parts, h) => JSON.stringify(await seal({ v: 2, ...parts, h }, PASS, 1000));

/** Widget-Datei öffnen (Gegenstück zu sealWidget). */
function openWidget(box, pass) {
  const key = crypto.createHmac('sha256', pass).update('puls-widget-key-v1').digest();
  const iv = Buffer.from(box.iv, 'base64');
  const ct = Buffer.from(box.ct, 'base64');
  const pt = Buffer.alloc(ct.length);
  for (let blk = 0; blk * 32 < ct.length; blk++) {
    const ks = crypto.createHmac('sha256', key).update(Buffer.concat([iv, Buffer.from([(blk >>> 24) & 255, (blk >>> 16) & 255, (blk >>> 8) & 255, blk & 255])])).digest();
    for (let j = 0; j < 32 && blk * 32 + j < ct.length; j++) pt[blk * 32 + j] = ct[blk * 32 + j] ^ ks[j];
  }
  return JSON.parse(pt.toString('utf8'));
}

test('Fehlt der Zwischenspeicher: gleiche Schlüssel und gleiches Abo aus der Sicherung in den Daten', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'puls-p06-'));
  try {
    await writeData(dir, structuredClone(store));
    const inputs = { illness: await block({ set: { settings: SETTINGS, prefs: {} }, sub: SUB }, { set: 'aaaa1111bbbb2222', sub: 'cccc3333dddd4444' }) };
    const r1 = await notifyIn(dir, 'send', { inputs });
    assert.equal(r1.status, 0, r1.stderr);
    assert.ok(r1.stdout.includes('Benachrichtigungen: Abo gespeichert.'), r1.stdout);
    assert.equal(r1.sent.length, 1); // Test-Nachricht
    const key1 = readJson(cacheFile(dir, 'push-public.json')).publicKey;
    let data = await readData(dir);
    assert.ok(data.push && !JSON.stringify(data.push).includes('push.example'), 'Sicherung verschlüsselt');
    assert.equal(data.status.ack.subHash, 'cccc3333dddd4444');
    assert.equal(Object.keys(data.days).length, Object.keys(store.days).length); // Daten unverändert

    // Zwischenspeicher weg (GitHub hat ihn gelöscht) – der Abruf hat die Daten von der Seite geladen
    fs.rmSync(cacheFile(dir, 'push.enc.json'));
    fs.rmSync(cacheFile(dir, 'push-public.json'));
    const r2 = await notifyIn(dir, 'send');
    assert.equal(r2.status, 0, r2.stderr);
    assert.ok(r2.stdout.includes('Zustand aus den Daten wiederhergestellt'), r2.stdout);
    assert.ok(!r2.stdout.includes('neue Schlüssel'), r2.stdout);
    assert.equal(readJson(cacheFile(dir, 'push-public.json')).publicKey, key1);
    const st = await unseal(readJson(cacheFile(dir, 'push.enc.json')), PASS);
    assert.deepEqual(st.subscription, SUB);
    assert.equal(r2.sent.filter((x) => x.msg.kind === 'test').length, 0); // kein zweiter Test
    data = await readData(dir);
    assert.equal(data.status.ack.subHash, 'cccc3333dddd4444');

    // Dasselbe Abo noch einmal (Bestätigung noch nicht gesehen): keine zweite Test-Nachricht
    const r3 = await notifyIn(dir, 'send', { inputs });
    assert.equal(r3.sent.filter((x) => x.msg.kind === 'test').length, 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Neue Schlüssel nur, wenn es nirgends einen Zustand gibt', async () => {
  const site = http.createServer((req, res) => {
    if (req.url.startsWith('/da/push.json')) {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('{"publicKey":"pk-alt"}');
    } else {
      res.writeHead(404);
      res.end();
    }
  });
  await new Promise((r) => site.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${site.address().port}`;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'puls-p06-'));
  try {
    // Abruf konnte die Daten nicht laden (keine data.enc.json), auf der Seite gibt es aber push.json
    const r1 = await notifyIn(dir, 'send', { env: { PULS_SITE_URL: `${base}/da` } });
    assert.equal(r1.status, 0, r1.stderr);
    assert.ok(r1.stdout.includes('nichts geändert'), r1.stdout);
    assert.ok(!fs.existsSync(cacheFile(dir, 'push.enc.json')) && !fs.existsSync(cacheFile(dir, 'push-public.json')));
    // Seite antwortet nicht: auch nichts anlegen
    assert.equal(await mayCreateKeys({ store: null, storeBroken: false, siteUrl: 'http://127.0.0.1:9' }), false);
    // Daten nicht lesbar: nichts anlegen
    assert.equal(await mayCreateKeys({ store: null, storeBroken: true }), false);
    // Daten da, ihre Sicherung aber nicht lesbar: nichts überschreiben · Daten ohne Sicherung: es gab nie einen Zustand
    assert.equal(await mayCreateKeys({ store: { data: { push: { v: 1, salt: 'x', iv: 'y', data: 'z' } } }, storeBroken: false }), false);
    assert.equal(await mayCreateKeys({ store: { data: { days: {} } }, storeBroken: false }), true);
    // Noch nie veröffentlicht (404): erster Start, Schlüssel anlegen
    const r2 = await notifyIn(dir, 'send', { env: { PULS_SITE_URL: `${base}/neu` } });
    assert.ok(r2.stdout.includes('neue Schlüssel erzeugt'), r2.stdout);
    assert.ok(fs.existsSync(cacheFile(dir, 'push-public.json')));
  } finally {
    site.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Server und App rechnen mit denselben Einstellungen: gleicher Strain, gleiche Bettzeit', async () => {
  const i = model.days.length - 1;
  const data = { ...structuredClone(store), settings: SETTINGS };
  const server = modelFrom(data, settingsFor(data, { settings: {} }));
  const app = E.analyze(store, SETTINGS); // so rechnet app.js mit den Einstellungen vom Gerät
  const bed = (m) => E.fmtClock(E.bedtimePlan(m, i).options[0].bed);
  assert.equal(server.days[i].strain, app.days[i].strain);
  assert.equal(bed(server), bed(app));
  // Ohne die Einstellungen (wie früher auf dem Server) käme etwas anderes heraus
  const before = E.analyze(store, {});
  assert.ok(before.days[i].strain !== app.days[i].strain || bed(before) !== bed(app));
  assert.notEqual(bed(before), bed(app));
  // Ältere Push-Zustände ohne Daten-Einstellungen: wie bisher
  assert.deepEqual(settingsFor({}, { settings: { maxHr: 180 } }), { maxHr: 180 });

  // Ende-zu-Ende: Das Widget zeigt dasselbe wie die App
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'puls-p06-'));
  try {
    await writeData(dir, data);
    const r = await notifyIn(dir, 'send');
    assert.equal(r.status, 0, r.stderr);
    const file = fs.readdirSync(path.join(dir, 'cache')).find((f) => /^w-[0-9a-f]+\.json$/.test(f));
    const w = openWidget(readJson(cacheFile(dir, file)), PASS);
    assert.equal(w.strain, Math.round(app.days[i].strain * 10) / 10);
    assert.equal(w.bed, bed(app));
    // Bedarf und Schlafenszeit für heute Nacht: dieselbe Engine-Funktion wie in der App
    const plan = E.bedtimePlan(app, i);
    assert.equal(w.needMin, plan.need.total);
    assert.deepEqual(w.bp, { date: plan.date, bed: plan.bed, late: plan.late, wake: plan.wake, eff: Math.round(plan.eff * 1000) / 1000 });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Abgelehntes Abo wird gemeldet, damit die App neu abonniert', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'puls-p06-'));
  try {
    await writeData(dir, structuredClone(store));
    const dead = { ...SUB, endpoint: 'https://push.example/dead' };
    const r = await notifyIn(dir, 'send', { inputs: { illness: await block({ sub: dead }, { sub: 'deadbeefdeadbeef' }) } });
    assert.equal(r.status, 0, r.stderr);
    const data = await readData(dir);
    assert.equal(data.status.ack.subHash, undefined);
    assert.equal(data.status.ack.subBad, 'deadbeefdeadbeef');
    const { state } = await loadState(path.join(dir, 'cache'), PASS, null);
    assert.equal(state.subscription, null);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Zustand der App: nur Format v2 zählt, Kaputtes wird übersprungen', async () => {
  assert.equal(await readAppState('', PASS), null);
  assert.equal(await readAppState('{kaputt', PASS), null);
  assert.equal(await readAppState(JSON.stringify(await seal({ pos: [] }, PASS, 1000)), PASS), null); // alte App: nur Infekt-Angaben
  assert.equal(await readAppState(JSON.stringify(await seal({ v: 2 }, 'anderes-passwort-1', 1000)), PASS), null);
  assert.deepEqual(await readAppState(JSON.stringify(await seal({ v: 2, set: {} }, PASS, 1000)), PASS), { v: 2, set: {} });
});

test('Log bleibt ohne Werte, auch mit Zustand der App', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'puls-p06-'));
  try {
    await writeData(dir, structuredClone(store));
    const r = await notifyIn(dir, 'send', { inputs: { illness: await block({ set: { settings: SETTINGS, prefs: { midday: false } }, sub: SUB }, { set: 'aaaa1111bbbb2222', sub: 'cccc3333dddd4444' }) } });
    assert.equal(r.status, 0, r.stderr);
    assert.doesNotMatch(r.stdout, /05:45|172|510|push\.example|aaaa1111|cccc3333/);
    for (const line of r.stdout.trim().split('\n').filter((l) => !l.startsWith('Morgen: Nacht noch nicht'))) assert.doesNotMatch(line.replace('Nachricht(en)', ''), KIND_WORDS, line);
    // keine Hilfsdateien liegen geblieben (atomar geschrieben)
    assert.deepEqual(fs.readdirSync(path.join(dir, 'cache')).filter((f) => f.includes('.tmp-')), []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// --- P07: pünktlich und sinnvoll (Fenster, Nachholen, Bündeln, Quelle, Mittags-Hinweis) ---

import { bundle, evaluate, expectedSteps, isPlanned, middayHint, morningShort, notifyMode, openKinds, recentHints, stressCheck, ttlFor, MIDDAY_MAX_WEEK } from '../sync/notify.mjs';

test('Quelle: nur die App hakt still ab, Code-Pushes schicken nichts, alles andere zählt wie geplant', () => {
  assert.equal(notifyMode('push', {}), 'off');
  assert.equal(notifyMode('workflow_dispatch', { source: 'app' }), 'quiet');
  assert.equal(notifyMode('workflow_dispatch', { source: 'login' }), 'quiet'); // „Neu anmelden“ in der App
  for (const source of ['', 'wache', 'verlauf', 'plan', 'kurzbefehl']) assert.equal(notifyMode('workflow_dispatch', { source }), 'send', source);
  assert.equal(notifyMode('workflow_dispatch', { source: '', diag: 'abc' }), 'send'); // Diagnose
  assert.equal(notifyMode('schedule', {}), 'send');
  assert.ok(isPlanned('schedule', {}) && isPlanned('workflow_dispatch', { source: 'plan' }));
  assert.ok(!isPlanned('workflow_dispatch', { source: 'app' }) && !isPlanned('push', {}));
});

test('Zwei fällige Arten ergeben genau eine Nachricht (Morgen-Kurzfassung in der Mittags-Nachricht)', () => {
  const lazy = todayWith({ steps: 1200, stepGoal: 9000 }, null);
  const { messages } = evaluate(lazy, at(12, 30), {});
  assert.deepEqual(messages.map((x) => x.kind).sort(), ['midday', 'morning']);
  const morning = messages.find((x) => x.kind === 'morning');
  assert.ok(morning.short, 'nach 11 Uhr Kurzfassung');
  assert.doesNotMatch(morning.title, /Morgenbericht/);
  assert.match(morning.title, /Recovery \d+ %/);
  assert.match(morning.body, /^Schlaf \d+:\d\d Std\. · .*ins Bett um \d\d:\d\d$/);
  const one = bundle(messages);
  assert.equal(one.kind, 'bundle');
  assert.deepEqual(one.kinds, ['midday', 'morning']); // Mittag vorn, Morgen dahinter
  assert.match(one.title, /^Erst 1\.200 Schritte/);
  assert.ok(one.body.includes(morning.title) && one.body.includes(morning.body));
  assert.match(one.url, /\?tab=heute$/);
  // Eine Nachricht bleibt, wie sie ist
  assert.equal(bundle([morning]), morning);
  assert.equal(bundle([]), null);
  // Vor 11 Uhr der volle Morgenbericht
  assert.ok(!evaluate(lazy, at(10, 30), {}).messages.find((x) => x.kind === 'morning').short);
  assert.equal(morningShort(lazy).title, evaluate(lazy, at(11, 5), {}).messages.find((x) => x.kind === 'morning').title);
  // Lebensdauer beim Push-Dienst: bis zum Ende des Fensters (nichts Veraltetes am Abend)
  assert.equal(ttlFor(one, at(12, 30)), 2 * 3600);
  assert.equal(ttlFor({ kind: 'afternoon' }, at(18, 20)), 30 * 60);
});

test('Nachmittag: breites Fenster, Text passt zur Uhrzeit, verpasst wird nachgeholt', () => {
  const st = { ...sub, morningDone: today, sent: { morning: today, midday: today } };
  // 14:00–18:30 – um 14:20 und 17:40 offen, um 18:40 vorbei
  assert.deepEqual(openKinds({ now: at(14, 20), state: st, model }), ['afternoon']);
  assert.ok(openKinds({ now: at(17, 40), state: st, model }).includes('afternoon'));
  assert.ok(!openKinds({ now: at(18, 40), state: st, model }).includes('afternoon'));
  const early = dueMessages(model, at(15), { morning: today }).find((x) => x.kind === 'afternoon');
  const late = dueMessages(model, at(17, 40), { morning: today }).find((x) => x.kind === 'afternoon');
  assert.ok(early && late);
  if (/Min\./.test(early.title)) {
    assert.match(early.title, /^Noch \d+ Min\./);
    assert.match(late.title, /^Heute fehlen noch \d+ Min\./);
    assert.match(late.body, /morgen geht es weiter/);
  }
  assert.ok(!dueMessages(model, at(17, 55), { morning: today, afternoon: today }).some((x) => x.kind === 'afternoon'));
});

test('Geprüft ohne Anlass zählt als erledigt – kein Lauf nach dem anderen', () => {
  const fine = todayWith({ steps: 6000, stepGoal: 9000 }, null);
  const r = evaluate(fine, at(12, 30), { morning: today });
  assert.deepEqual(r.messages, []);
  assert.deepEqual(r.checked, ['midday']);
  // Abendbericht enthält die Schritte: Schritt-Nachricht ist damit erledigt
  const ev = evaluate(model, at(20, 15), { morning: today, afternoon: today });
  assert.ok(ev.messages.some((x) => x.kind === 'evening') && !ev.messages.some((x) => x.kind === 'steps'));
  assert.ok(ev.checked.includes('steps'));
  // Ohne Daten von heute wird nichts abgehakt
  assert.deepEqual(evaluate(model, at(12, 30, E.addDays(today, 1)), {}).checked, []);
});

test('Stress mittags: Uhr-Skala und eigene Basis, Bewegung zählt nicht', () => {
  const pts = (v, to = 12 * 60 + 30) => Array.from({ length: 8 }, (_, k) => [to - 70 + k * 10, v]);
  /** Vortage mit ruhigem Mittag (Basis ~30), heute ``v``. */
  function withBase(v, { base = 30, days = 14, extra = {} } = {}) {
    const copy = structuredClone(store);
    const keys = Object.keys(copy.days).sort();
    for (const k of keys.slice(-days - 1, -1)) copy.days[k].stressDay = { stress: pts(base), bb: [] };
    const key = keys.at(-1);
    Object.assign(copy.days[key].stats, { steps: 6000, stepGoal: 9000 });
    copy.days[key].stressDay = { stress: pts(v), bb: [] };
    Object.assign(copy.days[key], extra);
    return E.analyze(copy, {});
  }
  const i = model.days.length - 1;
  const midday = (m) => dueMessages(m, at(12, 30), { morning: today }).find((x) => x.kind === 'midday');
  // früher reichte Ø 50 – auf der Uhr ist das „niedrig“: kein Hinweis mehr
  assert.equal(midday(withBase(50)), undefined);
  const raised = midday(withBase(60));
  assert.match(raised.title, /^Stress seit einer Stunde erhöht \(Ø 60\)/);
  assert.match(raised.body, /Sonst um diese Zeit Ø 30\./);
  assert.match(midday(withBase(80)).title, /^Stress seit einer Stunde hoch \(Ø 80\)/);
  // gegen die eigene Basis: wer mittags immer bei 55 liegt, bekommt bei 60 nichts
  assert.equal(midday(withBase(60, { base: 55 })), undefined);
  assert.equal(stressCheck(withBase(60, { base: 55 }), i, at(12, 30)).base, 55);
  // ohne Basis (zu wenig Tage) nur ab „hoch“
  const noBase = (v) => {
    const copy = structuredClone(store);
    for (const k of Object.keys(copy.days)) delete copy.days[k].stressDay;
    const key = Object.keys(copy.days).sort().at(-1);
    Object.assign(copy.days[key].stats, { steps: 6000, stepGoal: 9000 });
    copy.days[key].stressDay = { stress: pts(v), bb: [] };
    return E.analyze(copy, {});
  };
  assert.equal(midday(noBase(70)), undefined);
  assert.match(midday(noBase(78)).title, /hoch \(Ø 78\)/);
  // Bewegung herausgerechnet: zügig gegangen (viele Schritte je 15 Min.) oder eine Einheit
  const walk = Array(96).fill(50);
  for (let k = 44; k < 50; k++) walk[k] = 1400; // 11:00–12:30
  assert.equal(midday(withBase(80, { extra: { stepsDay: walk } })), undefined);
  const ride = { id: 7, type: 'cycling', start: '11:15', dur: 3600, avgHr: 140 };
  assert.equal(midday(withBase(80, { extra: { acts: [ride] } })), undefined);
});

// Bürowochen simulieren: 6 Wochen Vorlauf, dann 4 Wochen, jeden Tag um 12:30 ein Mittags-Lauf
function officeStore({ weeks = 10, lazyFrom = null } = {}) {
  const end = '2026-11-29'; // Sonntag
  const days = weeks * 7;
  const s = makeDemoStore({ now: new Date(`${end}T12:30:00`), days });
  let seed = 7;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  const gauss = () => Array.from({ length: 6 }, rnd).reduce((a, b) => a + b, 0) - 3;
  for (const [date, day] of Object.entries(s.days)) {
    const wd = E.weekday(date);
    const weekend = wd === 0 || wd === 6;
    const lazy = lazyFrom && date >= lazyFrom && !weekend;
    const mult = Math.exp(0.18 * gauss()) * (lazy ? 0.4 : 1);
    const slots = Array.from({ length: 96 }, (_, k) => {
      const h = k / 4;
      let v = 0;
      if (weekend) v = h >= 8.5 && h < 22 ? (h >= 10 && h < 12 ? 500 : 180) : 0;
      else if (h >= 6.75 && h < 7.5) v = 120; // zu Hause
      else if (h >= 7.5 && h < 8) v = 300; // Weg zur Arbeit
      else if (h >= 8 && h < 12) v = 70; // Schreibtisch
      else if (h >= 12 && h < 12.5) v = 250; // Mittagspause
      else if (h >= 12.5 && h < 17) v = 70;
      else if (h >= 17 && h < 22) v = 160;
      return Math.max(0, Math.round(v * mult * (1 + 0.3 * gauss())));
    });
    const stress = [];
    for (let m = 0; m < 1440; m += 10) {
      const h = m / 60;
      const v = h < 6.75 || h >= 23 ? 10 + 4 * gauss() : !weekend && h >= 9 && h < 17 ? 36 + 9 * gauss() : 26 + 8 * gauss();
      stress.push([m, Math.max(0, Math.min(100, Math.round(v)))]);
    }
    delete day.pad;
    day.stepsDay = slots;
    day.stressDay = { stress, bb: [] };
    day.stats = { ...day.stats, steps: slots.reduce((a, b) => a + b, 0), stepGoal: 8000 };
  }
  return s;
}

/** Stand um 12:30 an ``date``: nur Tage bis dahin, heute nur bis 12:30. */
function middayModel(s, date) {
  const days = {};
  for (const k of Object.keys(s.days).sort()) if (k <= date) days[k] = structuredClone(s.days[k]);
  const d = days[date];
  d.stepsDay = d.stepsDay.map((v, k) => (k < 50 ? v : 0));
  d.stats.steps = d.stepsDay.reduce((a, b) => a + b, 0);
  d.stressDay.stress = d.stressDay.stress.filter((p) => p[0] <= 12 * 60 + 30);
  delete d.acts;
  return E.analyze({ ...s, days }, {});
}

function simulate(s, from, to) {
  let hints = [];
  const byWeek = {};
  let oldRule = 0;
  for (let date = from; date <= to; date = E.addDays(date, 1)) {
    const m = middayModel(s, date);
    const now = at(12, 30, date);
    const msg = dueMessages(m, now, { morning: date }, { bedtime: false }, { hints }).find((x) => x.kind === 'midday');
    const d = m.days[m.days.length - 1];
    if (d.stats.steps < 0.35 * 8000) oldRule++;
    const monday = E.addDays(date, -((E.weekday(date) + 6) % 7));
    byWeek[monday] ||= 0;
    if (msg) {
      byWeek[monday]++;
      hints = [...recentHints(hints, date), date];
      assert.ok(recentHints(hints, date).length <= MIDDAY_MAX_WEEK);
    }
  }
  return { byWeek, oldRule };
}

test('Mittags-Hinweis über 4 normale Bürowochen höchstens 3-mal pro Woche', () => {
  const s = officeStore();
  const i = Object.keys(s.days).sort().indexOf('2026-11-25');
  assert.ok(i > 0);
  // erwartete Schritte kommen aus dem eigenen Verlauf gleicher Wochentage
  const m = middayModel(s, '2026-11-25');
  const usual = expectedSteps(m, m.days.length - 1, 12 * 60 + 30);
  assert.ok(usual > 1500 && usual < 3500, String(usual));
  const { byWeek, oldRule } = simulate(s, '2026-11-02', '2026-11-29');
  assert.equal(Object.keys(byWeek).length, 4);
  for (const [week, n] of Object.entries(byWeek)) assert.ok(n <= 3, `${week}: ${n}`);
  const total = Object.values(byWeek).reduce((a, b) => a + b, 0);
  // die alte Regel (unter 35 % des Tagesziels) hätte fast jeden Werktag gemeldet
  assert.ok(oldRule >= 15, `alte Regel: ${oldRule}`);
  assert.ok(total <= 4, `neue Regel: ${total}`);
});

test('Mittags-Hinweis: träge Woche meldet sich, aber höchstens 3-mal in 7 Tagen', () => {
  const s = officeStore({ lazyFrom: '2026-11-23' });
  const { byWeek } = simulate(s, '2026-11-23', '2026-11-29');
  assert.equal(byWeek['2026-11-23'], 3);
  // ohne Verlauf (keine Schritte je 15 Min.) gilt wie bisher das Tagesziel
  const lazy = todayWith({ steps: 1200, stepGoal: 9000 }, null);
  assert.equal(expectedSteps(lazy, lazy.days.length - 1, 750), null);
  assert.ok(middayHint(lazy, lazy.days.length - 1, at(12, 30)));
  // Deckel erreicht: abgehakt, ohne Nachricht
  const capped = evaluate(lazy, at(12, 30), { morning: today }, {}, { hints: [E.addDays(today, -1), E.addDays(today, -3), E.addDays(today, -6)] });
  assert.deepEqual([capped.messages, capped.checked], [[], ['midday']]);
  // eine Woche später zählt der alte Hinweis nicht mehr
  assert.equal(evaluate(lazy, at(12, 30), { morning: today }, {}, { hints: [E.addDays(today, -7), E.addDays(today, -8), E.addDays(today, -9)] }).messages.length, 1);
});

// Ende-zu-Ende wie in GitHub Actions: feste Uhrzeit (PULS_NOW), web-push-Attrappe
const pushState = async (dir) => unseal(readJson(cacheFile(dir, 'push.enc.json')), PASS);
async function lazyNoonData(dir, hhmm = '12:30', steps = 1200) {
  const s = makeDemoStore({ now: new Date(`2026-11-09T${hhmm}:00`) });
  Object.assign(s.days['2026-11-09'].stats, { steps, stepGoal: 9000 });
  await writeData(dir, s);
}
const BERLIN = (hhmm) => `2026-11-09T${String(Number(hhmm.slice(0, 2)) - 1).padStart(2, '0')}:${hhmm.slice(3)}:00Z`; // Winterzeit

test('Code-Push: keine Nachricht und keine Markierung – der nächste Lauf schickt alles als eine Nachricht', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'puls-p07-'));
  try {
    await lazyNoonData(dir);
    const inputs = { illness: await block({ sub: SUB }, { sub: 'cccc3333dddd4444' }) };
    // Abo kam mit (Test-Nachricht), der Lauf selbst ist ein Code-Push
    const r1 = await notifyIn(dir, 'send', { env: { GITHUB_EVENT_NAME: 'push', PULS_NOW: BERLIN('12:30') }, inputs });
    assert.equal(r1.status, 0, r1.stderr);
    assert.deepEqual(r1.sent.map((x) => x.msg.kind), ['test']);
    let st = await pushState(dir);
    assert.deepEqual(st.sent, {});
    assert.equal(st.morningDone, '2026-11-09'); // die Nacht ist da – der Planer holt den Bericht nach
    // Verlauf-Etappe zählt wie ein geplanter Lauf: genau eine Nachricht mit beiden Arten
    const r2 = await notifyIn(dir, 'send', { env: { PULS_NOW: BERLIN('12:47') }, inputs: { source: 'verlauf' } });
    assert.equal(r2.sent.length, 1, JSON.stringify(r2.sent));
    assert.deepEqual(r2.sent[0].msg.kinds, ['midday', 'morning']);
    assert.match(r2.stdout, /^1 Nachricht\(en\) gesendet\.$/m);
    st = await pushState(dir);
    assert.deepEqual([st.sent.morning, st.sent.midday], ['2026-11-09', '2026-11-09']);
    assert.deepEqual(st.midHints, ['2026-11-09']);
    // nicht doppelt
    const r3 = await notifyIn(dir, 'send', { env: { GITHUB_EVENT_NAME: 'schedule', PULS_NOW: BERLIN('13:17') } });
    assert.equal(r3.sent.length, 0);
    for (const line of [...r2.stdout.trim().split('\n'), ...r3.stdout.trim().split('\n')]) assert.doesNotMatch(line.replace('Nachricht(en)', ''), KIND_WORDS, line);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('App offen (source=app): still abgehakt, nichts gesendet', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'puls-p07-'));
  try {
    await lazyNoonData(dir);
    const r = await notifyIn(dir, 'send', { env: { PULS_NOW: BERLIN('12:30') }, inputs: { source: 'app', illness: await block({ sub: SUB }, { sub: 'cccc3333dddd4444' }) } });
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(r.sent.map((x) => x.msg.kind), ['test']);
    const st = await pushState(dir);
    assert.deepEqual([st.sent.morning, st.sent.midday], ['2026-11-09', '2026-11-09']);
    assert.equal(st.midHints, undefined); // nicht gesendet – zählt nicht zum Wochen-Deckel
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Verpasster Nachmittag wird um 17:40 nachgeholt, aber nicht doppelt', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'puls-p07-'));
  try {
    await lazyNoonData(dir, '17:40', 7000);
    // Abo einrichten (Code-Push: sonst nichts), dann waren alle Läufe von 14 bis 17:40 Uhr ausgefallen
    await notifyIn(dir, 'send', { env: { GITHUB_EVENT_NAME: 'push', PULS_NOW: BERLIN('17:40') }, inputs: { illness: await block({ sub: SUB }, { sub: 'cccc3333dddd4444' }) } });
    const r1 = await notifyIn(dir, 'send', { env: { GITHUB_EVENT_NAME: 'schedule', PULS_NOW: BERLIN('17:40') } });
    assert.equal(r1.status, 0, r1.stderr);
    assert.equal(r1.sent.length, 1);
    assert.equal(r1.sent[0].msg.kind, 'afternoon');
    assert.match(r1.sent[0].msg.title, /^(Heute fehlen noch \d+ Min\.|Ziel-Strain erreicht|Genug)/);
    assert.equal((await pushState(dir)).sent.afternoon, '2026-11-09');
    const r2 = await notifyIn(dir, 'send', { env: { GITHUB_EVENT_NAME: 'schedule', PULS_NOW: BERLIN('17:55') } });
    assert.equal(r2.sent.length, 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Roter Tag: „Genug für heute“ bleibt bis 17 Uhr möglich', () => {
  const last = model.days[model.days.length - 1];
  const red = (strain) => ({ ...model, days: [...model.days.slice(0, -1), { ...last, zone: 'red', strain }] });
  const calm = red(last.target.low - 1);
  assert.deepEqual(evaluate(calm, at(15), { morning: today }).checked, []); // noch offen
  assert.ok(evaluate(calm, at(17, 10), { morning: today }).checked.includes('afternoon'));
  const much = evaluate(red(last.target.high + 2), at(15, 30), { morning: today }).messages.find((x) => x.kind === 'afternoon');
  assert.equal(much.title, 'Genug für heute');
});

test('Ohne Nacht kein Trainingsziel: Nachmittag gilt als geprüft (kein Garmin-Abruf alle 30 Min.)', () => {
  const copy = structuredClone(store);
  const key = Object.keys(copy.days).sort().at(-1);
  delete copy.days[key].sleep;
  delete copy.days[key].hrv;
  const noNight = E.analyze(copy, {});
  assert.equal(noNight.days.at(-1).target, null);
  const st = { ...sub, sent: { midday: today } };
  assert.deepEqual(openKinds({ now: at(14, 17), state: st, model: noNight }), ['afternoon']);
  const r = evaluate(noNight, at(14, 17), st.sent);
  assert.deepEqual([r.messages, r.checked], [[], ['afternoon']]);
  // danach ist nichts mehr offen
  assert.deepEqual(openKinds({ now: at(14, 47), state: { ...st, sent: { ...st.sent, afternoon: today } }, model: noNight }), []);
});

test('Abendbericht und Schlafenszeit im selben Lauf: eine Nachricht ohne doppelte Bettzeit', () => {
  const bed = E.bedtimePlan(model, model.days.length - 1).options[0].bed;
  const now = { ...at(0), minutes: 1440 + bed - 30 };
  assert.ok(now.minutes >= 20 * 60 && now.minutes < 22 * 60 + 30, 'Demo: Schlafenszeit im Abendfenster');
  const r = evaluate(model, now, { morning: today, afternoon: today });
  assert.deepEqual(r.messages.map((x) => x.kind), ['evening']);
  assert.ok(r.checked.includes('bedtime'));
  assert.match(bundle(r.messages).body, /ins Bett um \d\d:\d\d/);
  // Die Erinnerung allein verfällt kurz nach der Schlafenszeit, nicht erst um Mitternacht
  const only = evaluate(model, now, { morning: today, afternoon: today, evening: today }).messages;
  assert.deepEqual(only.map((x) => x.kind), ['bedtime']);
  assert.equal(ttlFor(only[0], now), 45 * 60);
  assert.equal(ttlFor(bundle([only[0], { kind: 'steps', title: 'x', body: 'y' }]), now), Math.max(45 * 60, (20 * 60 + 30 - now.minutes) * 60));
});

// --- Schlafenszeit: Push, Abendbericht und Widget rechnen wie die App (P10) ---

import { eveningReport, widgetPayload } from '../sync/notify.mjs';

test('Push-Bettzeit = App-Bettzeit, auch mit gelerntem Bedarf (Alkohol, krank) und nach der geplanten Zeit', () => {
  // Der Abruf speichert die Angaben der App (Infekte, Störfaktoren wie Alkohol) – beide lernen denselben Bedarf
  const conf = {};
  for (const [date, j] of Object.entries(store.journal)) if (j.alkohol) conf[date] = { a: 1 };
  const illness = { pos: [], neg: [], conf };
  const data = { ...structuredClone(store), illness, settings: {} };
  const server = modelFrom(data, settingsFor(data, {}));
  const app = E.analyze({ ...store, illness }, {}); // so rechnet app.js (illnessForModel)
  const i = app.days.length - 1;
  assert.equal(server.settings.sleepNeed, app.settings.sleepNeed);
  assert.equal(server.settings.sleepBase.n, app.settings.sleepBase.n);
  const plan = E.bedtimePlan(app, i);
  assert.deepEqual(E.bedtimePlan(server, i), plan);
  // vor der geplanten Zeit: Erinnerung mit derselben Uhrzeit wie in der App
  const before = { ...at(0), minutes: 1440 + plan.bed - 30 };
  const msg = dueMessages(server, before, { morning: today, afternoon: today, evening: today }).find((x) => x.kind === 'bedtime');
  assert.ok(msg.body.startsWith(`Ins Bett um ${E.fmtClock(plan.bed)} für ${E.fmtDur(plan.need.total)} Std. Schlaf`), msg.body);
  assert.equal(E.bedtimeText(plan, before).title, `Ins Bett um ${E.fmtClock(plan.bed)}`);
  // nach der geplanten Zeit (Lauf verspätet): „Jetzt ins Bett“ wie in der App
  const after = { ...at(0), minutes: 1440 + plan.bed + 10 };
  const late = dueMessages(server, after, { morning: today, afternoon: today, evening: today }).find((x) => x.kind === 'bedtime');
  assert.equal(late.title, 'Jetzt ins Bett 🌙');
  assert.match(late.body, new RegExp(`^Spätestens ${E.fmtClock(plan.late)}`));
  assert.equal(late.until, 1440 + plan.late); // gilt bis „spätestens“
  assert.equal(E.bedtimeText(plan, after).key, 'now');
  // Abendbericht: dieselbe Zeile wie die App
  assert.match(eveningReport(server, i, before).body, new RegExp(`Heute Nacht: ins Bett um ${E.fmtClock(plan.bed)} für ${E.fmtDur(plan.need.total)} Std\\. Schlaf\\.`));
  assert.ok(eveningReport(server, i, after).body.endsWith(E.bedtimeText(plan, after).line));
  // Widget: Bedarf heute Nacht und Bettzeit aus demselben Plan
  const w = widgetPayload(server);
  assert.equal(w.bed, E.fmtClock(plan.bed));
  assert.equal(w.needMin, plan.need.total);
  assert.equal(E.bedtimeStatus(w.bp, after).key, 'now');
});

// --- P18: Abendbericht mit einem Satz zum Einheit-Rückblick ---

test('P18: Abendbericht nennt den wichtigsten Rückblick-Satz (Rekord vor Jubiläum, Effizienz, Strain)', async () => {
  const Sp = await import('../app/sport.js');
  const T = await import('../app/training.js');
  const data = { ...structuredClone(store), settings: {} };
  const last = Object.keys(data.days).sort().at(-1);
  // längste Fahrt bisher (3 Std.) am letzten Tag
  data.days[last].acts = [{ id: 'p18', type: 'cycling', name: 'Lange Runde', start: '06:30', dur: 3 * 3600, avgHr: 128, maxHr: 150 }];
  const server = modelFrom(data, settingsFor(data, {}));
  const i = server.days.length - 1;
  const body = eveningReport(server, i, { ...at(20), date: server.days[i].date }).body.split('\n');
  assert.match(body[0], /^Training: Radfahren 180 Min\./);
  assert.match(body[1], /^Neuer Rekord: längste Fahrt \(3:00 Std\.\)/);
  // Satz = derselbe wie in der App (Split-Namen aus training.js)
  const split = T.splitNamer(server, server.labels || {});
  assert.equal(body[1], Sp.bestRecapLine(server.days[i].acts.map((a) => Sp.workoutRecap(server, a, { split }))));
  // ein Tag ohne Besonderes: keine leere Zeile, Bericht bleibt wie vorher
  for (let k = i - 20; k < i; k++) {
    const lines = eveningReport(server, k).body.split('\n');
    assert.ok(lines.every(Boolean));
    const acts = server.days[k].acts.filter((a) => a.dur >= 600);
    const recap = Sp.bestRecapLine(acts.map((a) => Sp.workoutRecap(server, a, { split })));
    if (acts.length) assert.equal(lines.includes(recap), !!recap);
    else assert.ok(!lines.some((l) => /Rekord|Jubiläum|bei gleicher Leistung/i.test(l)));
  }
});

// --- P19: Anstrengung aus dem Zustandsblock für den Abendbericht ---

test('P19: Anstrengung kommt verschlüsselt mit dem Zustand, steht im Abendbericht und zählt für die Last', async () => {
  const { mergeRpe, withRpe } = await import('../sync/notify.mjs');
  const data = { ...structuredClone(store), settings: {} };
  const dates = Object.keys(data.days).sort();
  const last = dates.at(-1);
  data.days[last].acts = [{ id: 'p19', type: 'strength_training', name: 'Pull', start: '17:00', dur: 3600, avgHr: 92, maxHr: 120, sets: 18, reps: 160 }];
  const gymOld = dates.slice(-20).flatMap((d) => (data.days[d].acts || []).filter((a) => a.type === 'strength_training').map((a) => String(a.id)))[0];
  // Zusammenführen: neue Angaben ergänzen, unbekannte Einheiten und Unsinn fallen weg
  const merged = mergeRpe({ [gymOld]: 6, weg: 5 }, { p19: 8, kaputt: 12 }, data);
  assert.deepEqual(merged, { [gymOld]: 6, p19: 8 });
  assert.deepEqual(mergeRpe(null, { a: 3 }), { a: 3 });
  // Abendbericht: „Anstrengung 8/10“ hinter der Einheit; die Last liegt über dem Puls-TRIMP
  const server = modelFrom(withRpe(data, { rpe: merged }), settingsFor(data, {}));
  const i = server.days.length - 1;
  const a = server.days[i].acts[0];
  assert.equal(a.rpe, 8);
  assert.ok(a.trainLoad > a.trimp);
  assert.match(eveningReport(server, i, { ...at(20), date: server.days[i].date }).body.split('\n')[0], /^Training: Krafttraining 60 Min\..* · Anstrengung 8\/10$/);
  const plain = modelFrom(data, settingsFor(data, {}));
  assert.doesNotMatch(eveningReport(plain, i, { ...at(20), date: plain.days[i].date }).body, /Anstrengung/);
  assert.equal(withRpe(data, {}), data);

  // Ganzer Lauf: Block mit Anstrengung → im (verschlüsselten) Push-Zustand, nichts davon im Log
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'puls-p19-'));
  try {
    await writeData(dir, data);
    const inputs = { illness: await block({ set: { settings: SETTINGS, prefs: {} }, rpe: { p19: 8, x: 'acht' } }, { set: 'aaaa1111bbbb2222' }) };
    const r = await notifyIn(dir, 'send', { inputs });
    assert.equal(r.status, 0, r.stderr);
    assert.doesNotMatch(r.stdout, /Anstrengung|rpe|p19|\b8\b/i);
    const st = await unseal(readJson(cacheFile(dir, 'push.enc.json')), PASS);
    assert.deepEqual(st.rpe, { p19: 8 });
    assert.ok(!fs.readFileSync(cacheFile(dir, 'push.enc.json'), 'utf8').includes('p19'), 'verschlüsselt');
    // nächster Lauf ohne Angabe im Block: bleibt
    const r2 = await notifyIn(dir, 'send', { inputs: { illness: await block({ set: { settings: SETTINGS, prefs: {} } }, { set: 'aaaa1111bbbb2222' }) } });
    assert.equal(r2.status, 0, r2.stderr);
    assert.deepEqual((await unseal(readJson(cacheFile(dir, 'push.enc.json')), PASS)).rpe, { p19: 8 });
    // die Daten selbst bekommen keine Anstrengung (Tagebuch bleibt auf dem Gerät; nur die verschlüsselte Push-Sicherung)
    const saved = await readData(dir);
    assert.equal(saved.rpe, undefined);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// --- P23: Krankheitsmodus, Sonntags-Bilanz mit Hebel, Widget mit Serie ---
import { SICK_PAUSED, cleanLever, confFor, goalsFor, pausesFor, weeklyReport } from '../sync/notify.mjs';

const SICK = [{ s: E.addDays(today, -2), k: 'krank' }];
const kindsAt = (m, t, sent, opts = {}) => dueMessages(m, t, sent, {}, opts).map((x) => x.kind);

test('P23: Im Krankheitsmodus keine Schritt-, Trainings- oder Mittags-Pushes – der Morgenbericht kommt weiter', () => {
  const lazy = todayWith({ steps: 1200, stepGoal: 9000 }, null);
  // ohne Modus kommen alle drei
  assert.ok(kindsAt(lazy, at(12, 30), { morning: today }).includes('midday'));
  assert.ok(kindsAt(model, at(16), { morning: today }).includes('afternoon'));
  assert.ok(kindsAt(lazy, at(18, 20), { morning: today }).includes('steps'));
  // im Modus keiner – aber abgehakt, damit nicht jeder Lauf erneut Garmin fragt
  const opts = { pauses: SICK };
  assert.deepEqual(kindsAt(lazy, at(12, 30), { morning: today }, opts), []);
  assert.ok(!kindsAt(model, at(16), { morning: today }, opts).includes('afternoon'));
  assert.ok(!kindsAt(lazy, at(18, 20), { morning: today }, opts).includes('steps'));
  assert.ok(evaluate(lazy, at(12, 30), { morning: today }, {}, opts).checked.includes('midday'));
  assert.ok(evaluate(model, at(16), { morning: today }, {}, opts).checked.includes('afternoon'));
  // Morgenbericht weiter: mit Tag, Rückkehr-Stufe und Abstand zur Basis, ohne Trainingsplan
  const m = dueMessages(model, at(7, 30), {}, {}, opts).find((x) => x.kind === 'morning');
  assert.ok(m, 'Morgenbericht fehlt');
  assert.match(m.title, /Krankheitsmodus Tag 3 · Recovery \d+ %$/);
  assert.match(m.body, /^Zurück zur Basis: /m);
  if (model.days.at(-1).sleepScore) assert.match(m.body, /^Schlaf-Score \d+/m);
  assert.doesNotMatch(m.body, /^Training: /m);
  assert.match(morningShort(model, model.days.length - 1, opts).title, /Krankheitsmodus/);
  // Planer: die pausierten Arten sind nicht offen (kein Abruf ihretwegen)
  const st = { subscription: {}, sent: { morning: today }, morningDone: today, pauses: SICK };
  for (const t of [at(12, 30), at(16), at(18, 20)]) assert.deepEqual(openKinds({ now: t, state: st, model }).filter((k) => SICK_PAUSED.includes(k)), []);
  assert.ok(openKinds({ now: at(16), state: { ...st, pauses: [] }, model }).includes('afternoon'));
  // nach 14 Tagen ohne Ende sicher aus, ebenso nach dem Beenden; Urlaub pausiert keine Erinnerungen
  assert.ok(kindsAt(lazy, at(12, 30), { morning: today }, { pauses: [{ s: E.addDays(today, -20), k: 'krank' }] }).includes('midday'));
  assert.ok(kindsAt(lazy, at(18, 20), { morning: today }, { pauses: [{ s: E.addDays(today, -5), e: E.addDays(today, -1), k: 'krank' }] }).includes('steps'));
  assert.ok(kindsAt(lazy, at(12, 30), { morning: today }, { pauses: [{ s: today, k: 'urlaub' }] }).includes('midday'));
});

test('P23: Abendbericht im Krankheitsmodus ohne Ziel-Strain und Schritte, Freitags-Ziel pausiert', () => {
  const i = model.days.length - 1;
  const ev = eveningReport(model, i, at(20), { pauses: SICK });
  assert.doesNotMatch(ev.title, /Ziel/);
  assert.doesNotMatch(ev.body, /Schritten/);
  if (!(model.days[i].acts || []).some((a) => a.dur >= 600)) assert.match(ev.body, /Krankheitsmodus, Tag 3/);
  assert.match(eveningReport(model, i, at(20)).body, /Schritten/);
  // Freitag: Intensitätsminuten-Erinnerung fällt im Modus weg
  const friday = model.days.map((d) => d.date).filter((d) => E.weekday(d) === 5).pop();
  const keys = Object.keys(store.days).filter((k) => k <= friday);
  const mf = E.analyze({ ...store, days: Object.fromEntries(keys.map((k) => [k, store.days[k]])) }, {});
  const fri = at(16, 0, friday);
  const sickFri = [{ s: E.addDays(friday, -1), k: 'krank' }];
  assert.ok(evaluate(mf, fri, {}, {}).messages.some((x) => x.kind === 'weekly') || evaluate(mf, fri, {}, {}).checked.includes('weekly'));
  const r = evaluate(mf, fri, {}, {}, { pauses: sickFri });
  assert.ok(!r.messages.some((x) => x.kind === 'weekly'));
  assert.ok(r.checked.includes('weekly'));
  assert.ok(!openKinds({ now: fri, state: { subscription: {}, sent: {}, pauses: sickFri }, model: mf }).includes('weekly'));
});

test('P23: Sonntags Wochenbericht mit Zielbilanz und Vorschlag aus dem stärksten Hebel', () => {
  const sunday = model.days.map((d) => d.date).filter((d) => E.weekday(d) === 0).pop();
  const keys = Object.keys(store.days).filter((k) => k <= sunday);
  const m2 = E.analyze({ ...store, days: Object.fromEntries(keys.map((k) => [k, store.days[k]])) }, {});
  const i = m2.days.length - 1;
  const goals = { train: 4, sleepH: 7, steps: 6000 };
  const lever = { label: 'Alkohol', v: -12, what: 'HRV' };
  const w = dueMessages(m2, at(17, 0, sunday), {}, {}, { goals, lever }).find((x) => x.kind === 'weekly');
  assert.ok(w && w.title.startsWith('Deine Woche'));
  assert.match(w.body, /^Wochenziele: \d von 3 geschafft \(Training \d+\/4( ✓)?, Schlaf \d\/7( ✓)?, Schritte \d\/7( ✓)?\)\.$/m);
  assert.match(w.body, /^Dein stärkster Hebel: Alkohol – danach ist deine HRV im Schnitt 12 % tiefer\./m);
  // ohne Hebel: das Ziel, das am weitesten zurückliegt
  assert.match(weeklyReport(m2, i, { goals: { train: 7, sleepH: 11, steps: 40000 } }).body, /^Nächste Woche zuerst: .+\.$/m);
  // ohne Ziele wie bisher; ganze Woche krank: Ziele pausiert
  assert.doesNotMatch(weeklyReport(m2, i, {}).body, /Wochenziele/);
  assert.match(weeklyReport(m2, i, { goals, pauses: [{ s: E.addDays(sunday, -6), k: 'krank', u: sunday }] }).body, /^Wochenziele pausiert/m);
  // Hebel und Ziele aus dem Zustand: nur gültige Werte
  assert.deepEqual(cleanLever({ label: 'Alkohol', v: -12.44, what: 'HRV', x: 1 }), { label: 'Alkohol', v: -12.4, what: 'HRV' });
  assert.equal(cleanLever({ label: 5, v: 3 }), null);
  assert.equal(cleanLever({ label: 'x', v: 'viel' }), null);
  assert.equal(cleanLever(null), null);
  assert.equal(goalsFor({}), null);
  assert.equal(goalsFor({ goals: { train: 99, steps: 9000 } }).train, E.GOAL_DEFAULTS.train);
  assert.deepEqual(pausesFor({ pauses: [{ s: '2026-11-01', k: 'krank' }, { s: 'kaputt', k: 'krank' }, { s: '2026-11-02', k: 'party' }] }), [{ s: '2026-11-01', u: '2026-11-14', k: 'krank' }]);
  assert.equal(confFor({ illness: { conf: [] } }), null);
});

test('P23: Widget zeigt den Krankheitsmodus statt Ziel und die längste Serie', () => {
  const w = widgetPayload(model, { pauses: SICK });
  assert.deepEqual(w.sick, { day: 3, stage: 'rest' });
  assert.equal(w.target, null);
  assert.equal(w.plan.kind, 'rest');
  assert.equal(w.plan.short, 'Pause');
  const plain = widgetPayload(model);
  assert.equal(plain.sick, null);
  assert.ok(Array.isArray(plain.target));
  assert.ok(plain.streak === null || (plain.streak.n > 0 && ['target', 'bed'].includes(plain.streak.k) && plain.streak.p === 0), JSON.stringify(plain.streak));
  if (w.streak) assert.equal(w.streak.p, 1); // heute pausiert: eingefroren
  assert.match(w.plan.sub, /^Krankheitsmodus, Tag 3$/);
});

test('P23 Ende-zu-Ende: Krankheitsmodus aus den Daten – Morgenbericht ja, Mittags-Hinweis nein, Hebel verschlüsselt', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'puls-p23-'));
  try {
    const s = makeDemoStore({ now: new Date('2026-11-09T12:30:00') });
    Object.assign(s.days['2026-11-09'].stats, { steps: 1200, stepGoal: 9000 });
    s.pauses = [{ s: '2026-11-08', k: 'krank', u: '2026-11-21' }]; // so legt der Abruf set.pauses ab
    await writeData(dir, s);
    const lever = { label: 'Alkohol', v: -12, what: 'HRV' };
    const r1 = await notifyIn(dir, 'send', { env: { GITHUB_EVENT_NAME: 'push', PULS_NOW: BERLIN('12:30') }, inputs: { illness: await block({ sub: SUB, lever }, { sub: 'cccc3333dddd4444' }) } });
    assert.equal(r1.status, 0, r1.stderr);
    assert.deepEqual((await pushState(dir)).lever, lever);
    assert.doesNotMatch(r1.stdout, /Alkohol|krank/i);
    const r2 = await notifyIn(dir, 'send', { env: { PULS_NOW: BERLIN('12:47') }, inputs: { source: 'verlauf' } });
    assert.equal(r2.status, 0, r2.stderr);
    assert.deepEqual(r2.sent.map((x) => x.msg.kind), ['morning']);
    assert.match(r2.sent[0].msg.title, /Krankheitsmodus Tag 2/);
    const st = await pushState(dir);
    assert.equal(st.sent.midday, '2026-11-09'); // abgehakt, nicht gesendet
    assert.equal(st.midHints, undefined);
    // Widget: Modus und Pause
    const file = fs.readdirSync(path.join(dir, 'cache')).find((f) => /^w-[0-9a-f]+\.json$/.test(f));
    const w = openWidget(readJson(cacheFile(dir, file)), PASS);
    assert.deepEqual(w.sick, { day: 2, stage: 'rest' });
    assert.equal(w.target, null);
    // ohne Modus wieder der Mittags-Hinweis
    s.pauses = [];
    await writeData(dir, s);
    const r3 = await notifyIn(dir, 'send', { env: { PULS_NOW: BERLIN('12:30') }, inputs: { source: 'verlauf' } });
    assert.equal(r3.status, 0, r3.stderr);
    assert.equal(r3.sent.length, 0); // midday ist heute schon abgehakt
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------- P24: Monatsrückblick am 1., Jahres-Hinweis ab 1. Dezember
import { KINDS, monthlyMessage, yearMessage } from '../sync/notify.mjs';

const DEC1 = E.analyze(makeDemoStore({ now: new Date('2026-12-01T09:00:00'), history: 60 }), {});
const DEC2 = E.analyze(makeDemoStore({ now: new Date('2026-12-02T09:00:00'), history: 60 }), {});
const NOV1 = E.analyze(makeDemoStore({ now: new Date('2026-11-01T09:00:00'), history: 60 }), {});
const kindsOf = (r) => r.messages.map((x) => x.kind);

test('P24: Monats-Push kommt genau einmal – am 1., im Fenster, nicht nochmal', () => {
  assert.equal(KINDS.monthly, 'Monats- & Jahresrückblick');
  const on1 = evaluate(NOV1, at(9, 0, '2026-11-01'), {});
  const msg = on1.messages.find((x) => x.kind === 'monthly');
  assert.ok(msg, 'am 1. fällig');
  assert.equal(msg.title, 'Dein Oktober 📅');
  assert.match(msg.body, /^\d+ grüne Tage · /);
  assert.match(msg.url, /\?tab=trends&open=monat$/);
  assert.deepEqual(monthlyMessage(NOV1, at(9, 0, '2026-11-01')), msg);
  // schon geschickt: nicht nochmal (auch nicht am Abend)
  assert.ok(!kindsOf(evaluate(NOV1, at(19, 0, '2026-11-01'), { monthly: '2026-11-01' })).includes('monthly'));
  // vor 8 Uhr und ab 21 Uhr nicht; am 2. nie
  assert.ok(!kindsOf(evaluate(NOV1, at(7, 30, '2026-11-01'), {})).includes('monthly'));
  assert.ok(!kindsOf(evaluate(NOV1, at(21, 0, '2026-11-01'), {})).includes('monthly'));
  assert.ok(!kindsOf(evaluate(DEC2, at(9, 0, '2026-12-02'), {})).includes('monthly'));
  // abgewählt: nichts
  assert.ok(!kindsOf(evaluate(NOV1, at(9, 0, '2026-11-01'), {}, { monthly: false })).includes('monthly'));
  // Zeitplan: am 1. offen, danach erledigt; nur mit Abo
  const st = { ...sub, morningDone: '2026-11-01', sent: { morning: '2026-11-01' } };
  assert.ok(openKinds({ now: at(9, 0, '2026-11-01'), state: st, model: NOV1 }).includes('monthly'));
  assert.ok(!openKinds({ now: at(9, 0, '2026-11-01'), state: { ...st, sent: { ...st.sent, monthly: '2026-11-01' } }, model: NOV1 }).includes('monthly'));
  assert.ok(!openKinds({ now: at(9, 0, '2026-11-02'), state: st, model: NOV1 }).includes('monthly'));
  assert.deepEqual(openKinds({ now: at(9, 0, '2026-11-01'), state: { sent: {} }, model: NOV1 }), []);
  // Eine Woche um den Monatswechsel, je Tag frische Daten und drei Läufe, abhaken wie im Versand: genau eine Monats-Nachricht
  const sent = {};
  const days = [];
  for (let k = 0; k < 7; k++) {
    const date = E.addDays('2026-10-28', k);
    const m = date === '2026-11-01' ? NOV1 : E.analyze(makeDemoStore({ now: new Date(`${date}T09:00:00`), history: 60 }), {});
    for (const h of [8, 12, 18]) {
      const r = evaluate(m, at(h, 0, date), sent);
      for (const x of r.messages) {
        if (x.kind === 'monthly') days.push(date);
        sent[x.kind] = date;
      }
      for (const x of r.checked) sent[x] = date;
    }
  }
  assert.deepEqual(days, ['2026-11-01']);
});

test('P24: Jahres-Hinweis einmal ab 1. Dezember, gebündelt mit dem Monatsrückblick', () => {
  const r = evaluate(DEC1, at(9, 0, '2026-12-01'), {});
  assert.deepEqual(kindsOf(r).filter((k) => ['monthly', 'year'].includes(k)), ['monthly', 'year']);
  const y = r.messages.find((x) => x.kind === 'year');
  assert.equal(y.title, 'Dein 2026 ist da ✨');
  assert.match(y.body, /^Dein Jahresrückblick seit \p{L}+: /u);
  assert.match(y.url, /\?open=jahr$/);
  assert.deepEqual(yearMessage(DEC1, at(9, 0, '2026-12-01')), y);
  const one = bundle(r.messages.filter((x) => ['monthly', 'year'].includes(x.kind)));
  assert.deepEqual(one.kinds, ['monthly', 'year']);
  assert.match(one.url, /open=monat/);
  // schon gezeigt (dieses Jahr): nicht nochmal – auch nicht an einem anderen Dezembertag
  assert.ok(!kindsOf(evaluate(DEC2, at(9, 0, '2026-12-02'), { year: '2026-12-01' })).includes('year'));
  // nicht verschickt am 1.? Dann am 2. Dezember (einmal im Dezember)
  assert.ok(kindsOf(evaluate(DEC2, at(9, 0, '2026-12-02'), {})).includes('year'));
  // im November nie, abgewählt nie
  assert.ok(!kindsOf(evaluate(NOV1, at(9, 0, '2026-11-01'), {})).includes('year'));
  assert.ok(!kindsOf(evaluate(DEC1, at(9, 0, '2026-12-01'), {}, { monthly: false })).includes('year'));
  // im nächsten Dezember wieder
  const st = { ...sub, sent: { year: '2026-12-01' } };
  assert.ok(!openKinds({ now: at(10, 0, '2026-12-15'), state: st, model: DEC1 }).includes('year'));
  assert.ok(openKinds({ now: at(10, 0, '2027-12-01'), state: st, model: DEC1 }).includes('year'));
});
