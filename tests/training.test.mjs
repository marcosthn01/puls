import assert from 'node:assert/strict';
import { test } from 'node:test';

import { makeDemoStore } from '../app/demo.js';
import * as E from '../app/engine.js';
import * as T from '../app/training.js';

const store = makeDemoStore({ now: new Date('2026-11-10T08:30:00') });
const model = E.analyze(store, {});
const last = model.days.length - 1;

test('Aktivitäten werden als Gym oder Rad erkannt', () => {
  assert.equal(T.activityKind({ type: 'strength_training', name: 'Krafttraining' }), 'gym');
  assert.equal(T.activityKind({ type: 'other', name: 'Pull' }), 'gym');
  assert.equal(T.activityKind({ type: 'road_biking' }), 'bike');
  assert.equal(T.activityKind({ type: 'indoor_cycling', name: 'Spinning' }), 'bike');
  assert.equal(T.activityKind({ type: 'virtual_ride' }), 'bike');
  assert.equal(T.activityKind({ type: 'running' }), 'run');
  assert.equal(T.splitOf({ name: 'Push Day' }), 'push');
  assert.equal(T.splitOf({ name: 'Rücken & Bizeps' }), 'pull');
  assert.equal(T.splitOf({ id: 7, name: 'Krafttraining' }, { 7: 'pull' }), 'pull');
  assert.equal(T.splitOf({ name: 'Krafttraining' }), null);
});

test('Profil: Gym im Push/Pull-Wechsel und Rad mit typischer Dauer', () => {
  const p = T.trainingProfile(model, last);
  assert.ok(p.gym.perWeek > 2 && p.bike.perWeek > 2);
  assert.deepEqual([...p.gym.splits].sort(), ['pull', 'push']);
  assert.ok(p.bike.typicalMin >= 60 && p.bike.typicalMin <= 95);
  assert.equal(T.nextSplit({ splits: ['push', 'pull'], lastSplit: 'push' }), 'pull');
  assert.equal(T.nextSplit({ splits: ['push', 'pull', 'legs'], lastSplit: 'pull' }), 'legs');
});

test('Empfehlung: nur Gym oder Rad, mit Dauer bzw. Volumen – nie Zone-4-Intervalle', () => {
  for (let k = last - 60; k <= last; k++) {
    const p = T.trainingPlan(model, k, { journal: store.journal });
    assert.ok(['gym', 'bike', 'rest', 'done', 'none'].includes(p.kind), `${model.days[k].date}: ${p.kind}`);
    const text = [p.title, p.sub, ...p.bullets, p.alt || ''].join(' ');
    assert.doesNotMatch(text, /Zone 4|Intervall/);
    if (p.kind === 'bike') {
      assert.ok(p.min >= 30 && p.min <= 120 && p.min % 15 === 0, `${p.min} Min.`);
      assert.match(p.sub, /Puls/);
    }
    if (p.kind === 'gym') assert.match(p.sub, /Volumen/);
  }
});

test('Nach Gym gestern an einem mittleren Tag: Rad statt derselben Muskeln', () => {
  const k = model.days.findIndex((d, idx) => idx > 30 && d.recovery != null && d.recovery >= 34 && d.recovery < 55 && model.days[idx - 1].acts.some((a) => T.activityKind(a) === 'gym') && !d.acts.length && (d.ill?.level ?? 0) === 0);
  assert.ok(k > 0, 'Testtag gefunden');
  assert.equal(T.trainingPlan(model, k).kind, 'bike');
});

test('Angeschlagen oder Infekt: Pause; schlechte Tage: weniger Volumen', () => {
  assert.equal(T.trainingPlan(model, last, { feel: 'sick' }).kind, 'rest');
  const peak = model.days.findIndex((d) => (d.ill?.level ?? 0) >= 3);
  assert.ok(peak > 0);
  assert.equal(T.trainingPlan(model, peak).kind, 'rest');
  const gymRed = model.days.findIndex((d, idx) => idx > 30 && d.recovery != null && d.recovery < 50 && T.trainingPlan(model, idx).kind === 'gym');
  if (gymRed > 0) assert.match(T.trainingPlan(model, gymRed).sub, /−(20|40) % Volumen/);
});

test('Infekt-Frühwarnung erkennt die Erkältung vor dem Höhepunkt und deckelt die Recovery', () => {
  const ps = model.days.map((d) => d.ill?.p ?? 0);
  const peak = ps.indexOf(Math.max(...ps));
  const first = model.days.findIndex((d) => (d.ill?.level ?? 0) >= 2);
  assert.ok(first >= 0 && first < peak, 'Warnung vor dem Höhepunkt');
  assert.ok(model.days[peak].ill.signals.some((x) => x.key === 'rhr'));
  for (const d of model.days) {
    if ((d.ill?.level ?? 0) >= 2 && d.recovery != null) assert.ok(d.recovery <= 55, d.date);
  }
  // Ohne Infekt-Labels: die auffällige Phase wird als Frage zum Lernen angeboten
  assert.equal(model.illness.candidates[0].date, model.days[first].date);
  const r = E.illnessRisk(model, last, { journal: store.journal });
  assert.ok(r.history && r.history.base > 0);
  assert.ok(E.illnessRisk(model, last, { feel: 'sick' }).level >= 1);
});

test('Hohe Werte allein ohne Ausreißer: keine Warnung', () => {
  const calm = model.days.slice(-20).filter((d) => (d.ill?.level ?? 0) === 0).length;
  assert.ok(calm >= 12, `${calm} ruhige Tage`);
});

test('Coach bekommt Profil, Empfehlung und Frühwarnung', () => {
  const block = T.trainingBlock(model, last, { journal: store.journal });
  assert.match(block, /Was er trainiert: Gym .*Push/);
  assert.match(block, /Puls-Empfehlung heute: (Rad|Gym|Heute Pause)/);
  assert.match(block, /Infekt-Frühwarnung: /);
  const ctx = E.coachContext(model, store.journal, last, {}, block);
  assert.match(ctx, /## Training/);
  assert.doesNotMatch(ctx, /App-Empfehlung Training/);
});

test('Push/Pull wird ab einer Markierung im Wechsel ergänzt – wie im Kalender', () => {
  const days = ['2026-11-02', '2026-11-04', '2026-11-06', '2026-11-09'].map((date, k) => ({
    date,
    acts: [{ id: 101 + 2 * k, type: 'strength_training', name: 'Krafttraining', dur: 3900 }],
  }));
  const m = { days };
  const eff = T.effectiveLabels(m, { 105: 'pull' });
  assert.deepEqual(eff.map, { 101: 'pull', 103: 'push', 105: 'pull', 107: 'push' });
  assert.deepEqual([...eff.inferred].sort(), [101, 103, 107]);
  assert.deepEqual(T.effectiveLabels(m, {}).map, {});
  const week = T.trainingWeek({ ...m, index: Object.fromEntries(days.map((d, k) => [d.date, k])) }, 3, { 105: 'pull' });
  assert.equal(week.count, 1); // Woche ab Mo 9.11.: nur das Push vom Montag
  assert.equal(week.days[0].sessions[0].label, 'Push');
  assert.equal(week.prevCount, 3);
});

test('Schlaf im Grund wird gerundet (479,5 Min. = „8:00“, nicht „7:60“)', () => {
  const i = model.days.findIndex((d, k) => k > 20 && d.recovery != null && !['rest', 'done', 'none'].includes(T.trainingPlan(model, k).kind));
  assert.ok(i > 0);
  const m = { ...model, days: model.days.map((d, k) => (k === i ? { ...d, sleepMin: 479.5 } : d)) };
  const why = T.trainingPlan(m, i).bullets[0];
  assert.match(why, /, 8:00 Std\. Schlaf\.$/);
  assert.doesNotMatch(why, /:60/);
});

test('Trainings pro Woche: bei wenigen Daten über die vorhandenen Tage gerechnet', () => {
  const full = T.trainingProfile(E.analyze(makeDemoStore({ now: new Date('2026-12-02T09:00:00'), days: 60 }), {}));
  const short = T.trainingProfile(E.analyze(makeDemoStore({ now: new Date('2026-12-02T09:00:00'), days: 14 }), {}));
  // 14 Tage Daten: nicht durch 6 Wochen teilen
  assert.ok(Math.abs(short.gym.perWeek - full.gym.perWeek) <= 1, `${short.gym.perWeek} vs ${full.gym.perWeek}`);
  assert.ok(short.gym.perWeek >= 2, String(short.gym.perWeek));
  // weniger als eine Woche: höchstens wie eine volle Woche, nicht hochgerechnet
  const tiny = T.trainingProfile(E.analyze(makeDemoStore({ now: new Date('2026-12-02T09:00:00'), days: 4 }), {}));
  for (const k of ['gym', 'bike']) if (tiny[k]) assert.ok(tiny[k].perWeek <= tiny[k].count, k);
});

test('P17 HRV-Status steuert die Dosis: über normal bei Last 1,4 locker, unter normal höchstens moderat, starke Schwankung nicht hart', () => {
  const k = model.days.findIndex((d, idx) => idx > 30 && d.load && d.hrvStatus?.state && (d.ill?.level ?? 0) === 0 && !d.acts.length && d.sleepMin >= 400 && d.perf >= 75 && T.trainingPlan(model, idx).level === 'normal');
  assert.ok(k > 0, 'Testtag gefunden');
  const d = model.days[k];
  const at = (patch) => ({ ...model, days: model.days.map((x, j) => (j === k ? { ...d, ...patch } : x)) });
  const hs = (state, extra = {}) => ({ hrvStatus: { ...d.hrvStatus, state, ...extra }, hrvTrend: state });
  // hohe HRV bei Last 1,4 → locker (kann Ermüdung sein)
  const high = T.trainingPlan(at({ ...hs('high'), load: { ...d.load, ratio: 1.4 } }), k);
  assert.equal(high.level, 'locker');
  assert.match(high.bullets.join(' '), /über normal, während deine Last schnell steigt/);
  // dieselbe Last bei normaler HRV: solide, nicht hart
  assert.equal(T.trainingPlan(at({ ...hs('normal'), load: { ...d.load, ratio: 1.4 } }), k).level, 'normal');
  // hohe HRV bei normaler Last: kein Grund zu bremsen
  assert.equal(T.trainingPlan(at({ ...hs('high'), load: { ...d.load, ratio: 1.0 } }), k).level, 'normal');
  // ln7 unter SWC → höchstens moderat – auch an einem sehr guten Tag
  assert.ok(['locker', 'moderat'].includes(T.trainingPlan(at(hs('low')), k).level));
  const great = { recovery: 88, zone: 'green', comps: d.comps.map((c) => (c.key === 'hrv' ? { ...c, z: 0.8 } : c)), load: { ...d.load, ratio: 1.0 } };
  assert.equal(T.trainingPlan(at({ ...great, ...hs('normal') }), k).level, 'hart');
  const low = T.trainingPlan(at({ ...great, ...hs('low') }), k);
  assert.equal(low.level, 'moderat');
  assert.match(low.bullets.join(' '), /HRV-Niveau liegt unter deinem Normalbereich/);
  // CV deutlich erhöht → kein Maximaltraining
  const cv = T.trainingPlan(at({ ...great, ...hs('normal', { cvHigh: true }) }), k);
  assert.equal(cv.level, 'normal');
  assert.match(cv.bullets.join(' '), /schwankt gerade deutlich mehr/);
});

test('P17 Last vorsichtig formuliert: keine Verletzungs-Vorhersage in Empfehlung und Hinweisen', () => {
  for (let k = last - 60; k <= last; k++) {
    const d = model.days[k];
    for (const ratio of [1.4, 1.7]) {
      const m = { ...model, days: model.days.map((x, j) => (j === k ? { ...d, load: d.load ? { ...d.load, ratio } : { ratio, acute: 1, chronic: 1, chronicNow: 1 } } : x)) };
      const p = T.trainingPlan(m, k);
      assert.doesNotMatch([p.title, p.sub, ...p.bullets].join(' '), /Verletzungsrisiko steigt|Überlastung droht/);
      const ins = E.buildInsights(m, k).filter((x) => x.topic === 'load');
      assert.ok(ins.every((x) => !/Verletzungsrisiko/.test(x.text)));
    }
  }
});

// ---------------------------------------------------------------- P19: Gefühl (Muskelkater, Energie, Anstrengung)

/** Freitag (fällig: Push nach dem Pull vom Mittwoch) ohne Rad im Profil, morgens vor dem Training. */
function fridayGym(m) {
  const noBike = { ...m, days: m.days.map((x) => ({ ...x, acts: x.acts.filter((a) => T.activityKind(a) === 'gym') })) };
  const k = noBike.days.findIndex((d, idx) => idx > 30 && d.wd === 5 && d.recovery != null && (d.ill?.level ?? 0) === 0 && T.trainingPlan(noBike, idx).kind === 'done');
  assert.ok(k > 0, 'Freitag gefunden');
  const days = noBike.days.map((x, j) => (j === k ? { ...x, acts: [] } : x));
  return { m: { ...noBike, days }, k, date: days[k].date };
}

test('P19 Muskelkater-Regel: Brust ab 4 von 5 → Pull statt Push, sonst bleibt Push', () => {
  const { m, k, date } = fridayGym(model);
  const base = T.trainingPlan(m, k, {});
  assert.equal(base.kind, 'gym');
  assert.equal(base.split, 'push');
  const sore = (feel) => T.trainingPlan(m, k, { journal: { [date]: { _feel: feel } } });
  const p = sore({ sore: 4, where: ['chest'] });
  assert.equal(p.kind, 'gym');
  assert.equal(p.split, 'pull');
  assert.match(p.title, /Pull/);
  assert.match(p.bullets.join(' '), /Muskelkater Brust\/Schulter \(4 von 5\) – heute Pull statt Push/);
  // Muskelkater woanders oder schwächer: Push bleibt
  assert.equal(sore({ sore: 4, where: ['legs'] }).split, 'push');
  assert.equal(sore({ sore: 3, where: ['chest'] }).split, 'push');
  // ohne Region gilt er überall – dann ist auch Pull verkatert: heute nur leicht
  const all = sore({ sore: 5 });
  assert.equal(all.kind, 'gym');
  assert.match(all.bullets.join(' '), /Muskelkater \(5 von 5\) – heute schont ihn kein Split\. Heute nur leicht\./);
  assert.ok(['locker', 'moderat'].includes(all.level));
  // reine Funktion: Wechsel nur bei Muskelkater ≥ 4 in der Region des fälligen Splits
  const gym = { splits: ['push', 'pull'], lastSplit: 'pull' };
  assert.equal(T.pickSplit(gym, {}, { sore: 4, where: ['chest'] }).split, 'pull');
  assert.equal(T.pickSplit(gym, {}, { sore: 4, where: ['back'] }).split, 'push');
  assert.equal(T.pickSplit(gym, {}, null).why, null);
});

test('P19 Erholung je Split: nach hartem Pull (Anstrengung 9) braucht der Rücken 72 statt 48 Std.', () => {
  const { m, k } = fridayGym(model);
  const wed = m.days[k - 2].acts.find((a) => T.activityKind(a) === 'gym');
  assert.equal(T.splitOf(wed, T.effectiveLabels(m).map), 'pull');
  const rec = T.splitRecovery(m, k);
  assert.equal(rec.pull.days, 2);
  assert.equal(rec.pull.need, 48);
  assert.equal(rec.pull.ready, true);
  // dieselbe Einheit mit Anstrengung 9: 72 Std. – am Freitag noch nicht erholt
  const hard = E.analyze({ ...store, rpe: { [wed.id]: 9 } }, {});
  const { m: m2, k: k2 } = fridayGym(hard);
  const r2 = T.splitRecovery(m2, k2);
  assert.equal(r2.pull.need, 72);
  assert.equal(r2.pull.ready, false);
  assert.equal(r2.pull.rpe, 9);
  // Muskelkater in der Brust und Pull noch müde: heute kein schweres Gym (ohne Rad: nur leicht)
  const p = T.trainingPlan(m2, k2, { journal: { [m2.days[k2].date]: { _feel: { sore: 4, where: ['chest'] } } } });
  assert.match(p.bullets.join(' '), /Muskelkater Brust\/Schulter \(4 von 5\), und Pull braucht auch noch Zeit\. Heute nur leicht\./);
  assert.ok(['locker', 'moderat'].includes(p.level));
  // mit Rad im Profil: dann lieber aufs Rad
  const withBike = { ...hard, days: hard.days.map((x, j) => (j === k2 ? { ...x, acts: [] } : x)) };
  const pb = T.trainingPlan(withBike, k2, { journal: { [withBike.days[k2].date]: { _feel: { sore: 4, where: ['chest'] } } } });
  assert.equal(pb.kind, 'bike');
  assert.match(pb.alt, /Gym heute besser auslassen/);
});

test('P19 Energie 1–2 bei grüner Recovery: −20 % Volumen, bei Gelb und mit Energie 3 nicht', () => {
  const { m, k, date } = fridayGym(model);
  const d = m.days[k];
  const great = { recovery: 88, zone: 'green', comps: d.comps.map((c) => (c.key === 'hrv' ? { ...c, z: 0.8 } : c)), load: d.load ? { ...d.load, ratio: 1.0 } : null, hrvStatus: d.hrvStatus ? { ...d.hrvStatus, state: 'normal', cvHigh: false } : null, hrvTrend: 'normal', hrvAcute: false, sleepMin: 470, perf: 95 };
  const g = { ...m, days: m.days.map((x, j) => (j === k ? { ...x, ...great } : x)) };
  const full = T.trainingPlan(g, k, {});
  assert.equal(full.kind, 'gym');
  assert.match(full.volume, /Volles Volumen/);
  const tired = T.trainingPlan(g, k, { journal: { [date]: { _feel: { energy: 2 } } } });
  assert.equal(tired.volume, '−20 % Volumen');
  assert.equal(tired.level, 'moderat');
  assert.match(tired.bullets.join(' '), /Energie 2 von 5\) – trotz grüner Recovery 20 % weniger Volumen/);
  assert.equal(T.trainingPlan(g, k, { journal: { [date]: { _feel: { energy: 1 } } } }).volume, '−20 % Volumen');
  assert.match(T.trainingPlan(g, k, { journal: { [date]: { _feel: { energy: 3 } } } }).volume, /Volles Volumen/);
  // gelbe Recovery: die Regel greift nicht (dort entscheidet schon die Recovery)
  const y = { ...m, days: m.days.map((x, j) => (j === k ? { ...x, ...great, recovery: 60, zone: 'yellow' } : x)) };
  assert.equal(T.trainingPlan(y, k, { journal: { [date]: { _feel: { energy: 2 } } } }).volume, T.trainingPlan(y, k, {}).volume);
});
