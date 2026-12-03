import test from 'node:test';
import assert from 'node:assert/strict';
import * as S from '../app/sport.js';
import * as T from '../app/training.js';

test('Garmins Sportart hat Vorrang vor dem Namen', () => {
  // Indoor-Rad im Studio „Gym“: bleibt Rad
  assert.equal(S.activityKind({ type: 'indoor_cycling', name: 'Gym' }), 'bike');
  assert.equal(S.activityKind({ type: 'road_biking', name: 'Push' }), 'bike');
  assert.equal(S.activityKind({ type: 'treadmill_running', name: 'Kraft danach' }), 'run');
  assert.equal(S.activityKind({ type: 'strength_training', name: 'Radfahren' }), 'gym');
  // Unklare Art: der Name entscheidet
  assert.equal(S.activityKind({ type: 'fitness_equipment', name: 'Indoor-Rad' }), 'bike');
  assert.equal(S.activityKind({ type: 'fitness_equipment', name: 'Push' }), 'gym');
  assert.equal(S.activityKind({ type: 'other', name: 'Pull' }), 'gym');
  assert.equal(S.activityKind({ type: 'other', ptype: 2 }), 'bike');
  assert.equal(S.activityKind({ type: 'walking', name: 'Spaziergang' }), 'other');
  // training.js nutzt dieselbe Erkennung
  assert.equal(T.activityKind({ type: 'indoor_cycling', name: 'Gym' }), 'bike');
});

test('Name und Titel wie auf der Uhr', () => {
  assert.equal(S.sportLabel({ type: 'indoor_cycling' }), 'Indoor-Rad');
  assert.equal(S.sportLabel({ type: 'strength_training' }), 'Krafttraining');
  assert.equal(S.sportLabel({ type: 'pickleball' }), 'Pickleball');
  assert.equal(S.activityTitle({ type: 'indoor_cycling', name: 'Gym' }), 'Indoor-Rad');
  assert.equal(S.activityTitle({ type: 'indoor_cycling', name: 'Dortmund Indoor-Radfahren' }), 'Indoor-Rad');
  assert.equal(S.activityTitle({ type: 'strength_training', name: 'Push' }), 'Push');
  assert.equal(S.activityTitle({ type: 'road_biking', name: 'Feierabendrunde' }), 'Feierabendrunde');
  assert.equal(T.sessionLabel({ type: 'indoor_cycling', name: 'Gym', dur: 3000 }), 'Indoor-Rad');
});

test('Messwerte je Sportart', () => {
  const ride = { type: 'indoor_cycling', dur: 3000, moving: 2700, pwr: 182, np: 190, maxPwr: 410, cad: 88, dist: 0, resp: 28.4 };
  const keys = S.sportFacts(ride).map((f) => f.k);
  assert.deepEqual(keys.slice(0, 4), ['Ø Leistung', 'Norm. Leistung', 'Max. Leistung', 'Ø Kadenz']);
  assert.ok(!keys.includes('Distanz') && keys.includes('In Bewegung') && keys.includes('Ø Atmung'));
  assert.deepEqual(S.sportMeta(ride), ['182 W', '88 U/min']);
  const run = { type: 'running', dur: 3000, dist: 10000, spd: 3.333, cad: 168 };
  assert.equal(S.sportFacts(run).find((f) => f.k === 'Ø Pace').v, '5:00');
  const gym = { type: 'strength_training', name: 'Push', dur: 3900, sets: 18, reps: 164, ex: [{ c: 'BENCH_PRESS', s: 4, r: 32 }, { c: 'NEW_THING', s: 2 }] };
  assert.deepEqual(S.sportMeta(gym), ['18 Sätze', '164 Wiederholungen']);
  assert.deepEqual(S.exercises(gym), [{ name: 'Bankdrücken', sets: 4, reps: 32 }, { name: 'New thing', sets: 2, reps: null }]);
  assert.match(S.sportLine(gym), /^Push \(Krafttraining\), Sätze 18, Wiederholungen 164, Übungen: Bankdrücken 4×32/);
});

test('Training heute: nach Indoor-Rad gilt der Tag als erledigt – kein Gym obendrauf', async () => {
  const { makeDemoStore } = await import('../app/demo.js');
  const E = await import('../app/engine.js');
  const store = makeDemoStore();
  const days = Object.keys(store.days).sort();
  const last = days[days.length - 1];
  store.days[last].acts = [{ id: 1, type: 'indoor_cycling', name: 'Gym', start: '07:00', dur: 2700, avgHr: 118 }];
  const m = E.analyze(store, {});
  const plan = T.trainingPlan(m, m.days.length - 1);
  assert.equal(plan.kind, 'done');
  assert.match(plan.title, /^Erledigt: Indoor-Rad · 45 Min\.$/);
});

test('Sportart korrigieren: gilt für Auswertung und Plan, Garmins Angabe bleibt erhalten', () => {
  const store = { days: { '2026-11-10': { acts: [{ id: 25, type: 'strength_training', name: 'Krafttraining', dur: 1974, sets: 1, reps: 0 }] }, '2026-11-09': { stats: {} } } };
  const odd = S.suspicious(store.days['2026-11-10'].acts[0]);
  assert.match(odd, /in 33 Min\. nur 1 Satz erkannt/);
  const fixed = S.applySportLabels(store, { 25: 'sport:indoor_cycling', 3: 'push' });
  const a = fixed.days['2026-11-10'].acts[0];
  assert.equal(a.type, 'indoor_cycling');
  assert.equal(a.typeGarmin, 'strength_training');
  assert.equal(S.activityKind(a), 'bike');
  assert.equal(S.suspicious(a), null);
  assert.equal(store.days['2026-11-10'].acts[0].type, 'strength_training'); // Original unverändert
  // „wie Garmin“ nimmt die Korrektur zurück (auch wenn der Abruf sie schon eingetragen hat)
  const back = S.applySportLabels(fixed, { 25: 'sport:garmin' });
  assert.equal(back.days['2026-11-10'].acts[0].type, 'strength_training');
  assert.ok(!('typeGarmin' in back.days['2026-11-10'].acts[0]));
  // Sportart-Markierungen sind keine Push/Pull-Splits
  assert.equal(T.splitOf({ id: 25, name: 'Krafttraining' }, { 25: 'sport:indoor_cycling' }), null);
  // echte Kraft-Einheit mit vielen Sätzen ist nicht verdächtig
  assert.equal(S.suspicious({ id: 1, type: 'strength_training', dur: 4193, sets: 43, reps: 300 }), null);
});

test('Bekannte Sportart direkt, Wörter statt Wortteile: Bergsteigen ist kein Rad, Treppensteiger kein Gym', () => {
  assert.equal(S.activityKind({ type: 'mountaineering' }), 'other');
  assert.notEqual(S.activityKind({ type: 'mountaineering', name: 'Zugspitze' }), 'bike');
  assert.equal(S.activityKind({ type: 'stair_climbing' }), 'other');
  assert.equal(S.activityKind({ type: 'hiking', name: 'Push' }), 'other');
  // unbekannte Arten: nur ganze Wörter zählen
  assert.equal(S.activityKind({ type: 'motorcycling' }), 'other');
  assert.equal(S.activityKind({ type: 'horseback_riding' }), 'other');
  assert.equal(S.activityKind({ type: 'mountain_bike_ride' }), 'bike');
  assert.equal(S.activityKind({ type: 'e_bike_commute' }), 'bike');
  assert.equal(S.activityKind({ type: 'indoor_track_running' }), 'run');
  assert.equal(S.activityKind({ type: 'rock_climbing' }), 'gym');
  assert.equal(S.activityKind({ type: 'weightlifting' }), 'gym');
  // jede bekannte Garmin-Art landet genau bei ihrer Art
  for (const [type, [, kind]] of Object.entries(S.SPORTS)) {
    if (/^(other|fitness_equipment|indoor_cardio|multi_sport)$/.test(type)) continue;
    assert.equal(S.activityKind({ type, name: 'Gym Push Rad' }), kind, type);
  }
});

test('P14: Kurznamen für Wochenleiste und Kalender – höchstens 8 Zeichen, kein „…“', () => {
  assert.equal(S.shortLabel('Indoor-Rad', 'indoor_cycling'), 'Indoor');
  assert.equal(S.shortLabel('Krafttraining', 'strength_training'), 'Kraft');
  assert.equal(S.shortLabel('Laufband', 'treadmill_running'), 'Band');
  assert.equal(S.shortLabel('Push'), 'Push');
  assert.equal(S.shortLabel('Mobility am Abend'), 'Mobility');
  assert.equal(S.shortLabel('Schwimmtraining'), 'Schwimm.');
  assert.equal(S.shortLabel('Klettern (Halle)'), 'Klettern');
  for (const [type, [label]] of Object.entries(S.SPORTS)) {
    const s = S.shortLabel(label, type);
    assert.ok(s.length <= 8 && !s.includes('…'), `${type}: ${s}`);
  }
  // Einheit für die Wochenleiste: Gym behält den Split-Namen, Rad bekommt den Kurznamen
  const day = { acts: [{ type: 'indoor_cycling', name: 'Gym', dur: 3000 }, { type: 'strength_training', name: 'Push', dur: 3600 }] };
  const ses = T.sessionsOn(day);
  assert.equal(ses[0].label, 'Indoor-Rad');
  assert.equal(ses[0].short, 'Indoor');
  assert.equal(ses[1].short, 'Push');
  // Rad heißt jetzt auch „Ø Kadenz“ (wie beim Laufen)
  const keys = S.sportFacts({ type: 'cycling', dur: 3600, cad: 88 }).map((f) => f.k);
  assert.ok(keys.includes('Ø Kadenz') && !keys.includes('Ø Trittfrequenz'));
});

// --- P18: Einheit-Rückblick (Vergleich, Effizienz, Rekorde, Jubiläum, Nacht danach) ---

/** Kleines ausgewertetes Modell: ``n`` Tage ab 1.1.2026, Ruhepuls 50, HRV-Basis 60 ms; ``fill`` legt Einheiten an. */
function recapModel(n, fill) {
  const days = [];
  for (let i = 0; i < n; i++) days.push({ date: new Date(Date.UTC(2026, 0, 1 + i)).toISOString().slice(0, 10), acts: [], rhrRef: 50, hrv: 60, base: { hrv: { mean: Math.log(60) } } });
  fill(days);
  return { days, settings: { maxHr: 185, sex: 'm' }, index: Object.fromEntries(days.map((d, i) => [d.date, i])) };
}

/** 40 Fahrten (alle 3 Tage), Leistung je Puls steigt langsam (fitter); eine Fahrt mit GPS-Höhensprung. */
function bikeModel({ last = {} } = {}) {
  return recapModel(120, (days) => {
    for (let i = 0, n = 0; i < 118; i += 3, n++) {
      const hr = [125, 135, 145][n % 3];
      const w = Math.round((1.5 + 0.004 * i) * (hr - 50));
      const dur = 3600 + (n % 4) * 600; // 60–90 Min.
      days[i].acts.push({ id: `r${n}`, type: 'cycling', name: 'Radtour', start: '17:00', dur, avgHr: hr, maxHr: hr + 20, np: w, pwr: w - 4, maxPwr: 2 * w, dist: dur * 7, elev: 300 + (n % 3) * 100, strain: 8 + (n % 3) });
    }
    days[60].acts[0].elev = 4000; // 4000 Hm in 1 Std.: Messfehler, kein Rekord
    Object.assign(days[117].acts[0], { dur: 7200, dist: 50000, elev: 800, strain: 12 }, last);
  });
}

test('P18: Rad-Rückblick – Vergleich mit den letzten 5, Effizienz-Trend und Rekorde', () => {
  const m = bikeModel();
  const a = m.days[117].acts[0];
  const rec = S.workoutRecap(m, a);
  assert.equal(rec.kind, 'bike');
  assert.equal(rec.date, m.days[117].date);
  // Vergleich: Schnitt der letzten 5 Fahrten gleicher Sportart
  assert.equal(rec.compare.n, 5);
  assert.equal(rec.compare.label, 'Einheiten Radfahren');
  const prev5 = m.days.slice(0, 117).flatMap((d) => d.acts).slice(-5);
  const dur = rec.compare.rows.find((r) => r.key === 'dur');
  assert.equal(dur.cur, 120);
  assert.equal(dur.avg, Math.round(prev5.reduce((s, x) => s + x.dur / 60, 0) / 5));
  assert.equal(dur.delta, dur.cur - dur.avg);
  assert.deepEqual(rec.compare.rows.map((r) => r.key), ['dur', 'hr', 'strain', 'pwr']);
  assert.equal(rec.compare.rows.find((r) => r.key === 'pwr').label, 'Norm. Leistung');
  // Effizienz: Leistung je Puls und „Watt bei Puls X“ – bei gleicher Leistung weniger Puls als vor 6 Wochen
  assert.equal(rec.eff.ef, Math.round((a.np / a.avgHr) * 100) / 100);
  assert.ok(rec.eff.efAvg > 0 && rec.eff.efN === 5);
  assert.equal(rec.eff.ref, 135); // typischer Puls auf dem Rad
  assert.ok(rec.eff.wRef > rec.eff.then.wRef, JSON.stringify(rec.eff));
  assert.equal(rec.eff.then.weeks, 6);
  assert.ok(rec.eff.then.dHr <= -4 && rec.eff.then.dHr >= -12, JSON.stringify(rec.eff.then));
  // Rekorde: längste und weiteste Fahrt, meiste Höhenmeter – der GPS-Sprung (4000 Hm) zählt nicht
  const keys = rec.records.map((r) => r.key);
  assert.deepEqual(keys, ['bikeDur', 'bikeDist', 'bikeElev']);
  assert.equal(rec.records.find((r) => r.key === 'bikeDur').text, '2:00 Std.');
  assert.equal(rec.records.find((r) => r.key === 'bikeDur').prev, '1:30 Std.');
  assert.equal(rec.records.find((r) => r.key === 'bikeElev').prev, '500 m');
  assert.equal(S.RECORDS.find((r) => r.key === 'bikeElev').get(m.days[60].acts[0]), null);
  // Nacht danach: Tag 118 hat HRV wie die Basis
  assert.deepEqual(rec.night, { hrv: 0, usual: 0, n: 10 });
  // Satz für den Abend-Push: Rekord geht vor
  assert.equal(S.recapLine(rec), 'Neuer Rekord: längste Fahrt (2:00 Std.), weiteste Fahrt (50,0 km), meiste Höhenmeter (800 m).');
  assert.match(S.recapText(rec), /^Radtour \(Radfahren\) am 2026-04-28 17:00 – gegenüber Ø der letzten 5 Einheiten Radfahren: Dauer 120 Min\./);
  assert.match(S.recapText(rec), /Watt bei Puls 135 \(Regression 8 Wochen, \d+ Fahrten\) \d+ W, vor 6 Wochen \d+ W/);

  // Effizienz-Trend über 3/6/12 Monate: 3 Monate vorhanden und gestiegen, 6 und 12 Monate zu wenig Daten
  const tr = S.efficiencyTrend(m, 117);
  assert.equal(tr.ref, 135);
  assert.equal(tr.now, rec.eff.wRef);
  assert.deepEqual(tr.changes.map((c) => c.months), [3, 6, 12]);
  assert.ok(tr.changes[0].delta > 0 && tr.changes[0].pct > 0, JSON.stringify(tr.changes[0]));
  assert.equal(tr.changes[1].then, null);
  assert.equal(tr.changes[2].then, null);
  assert.ok(tr.points.every((p, k) => k === 0 || p.i - tr.points[k - 1].i === 7));
  // ohne Fahrt in den letzten 8 Wochen kein Trend
  assert.equal(S.efficiencyTrend(recapModel(30, () => {}), 29), null);

  // Persönliche Rekorde: höchste NP aus einer früheren Fahrt, Höhenmeter ohne den GPS-Sprung
  const pr = Object.fromEntries(S.personalRecords(m).map((r) => [r.key, r]));
  assert.equal(pr.bikeDur.date, m.days[117].date);
  assert.equal(pr.bikeElev.value, 800);
  assert.ok(pr.bikeNp.i < 117 && pr.bikeNp.value === Math.max(...m.days.flatMap((d) => d.acts).map((x) => x.np)));
});

test('P18: Rekord-Erkennung – Gleichstand, zu wenig frühere Werte und Messfehler lösen keinen Rekord aus', () => {
  // Gleichstand auf die angezeigte Genauigkeit: 90 Min. (5410 s gegen 5400 s), gleiche 100 m, gleiche Höhenmeter
  const tie = bikeModel({ last: { dur: 5410, dist: 37800, elev: 500 } });
  const rec = S.workoutRecap(tie, tie.days[117].acts[0]);
  assert.deepEqual(rec.records, []);
  // ohne Rekord: der Effizienz-Satz
  assert.match(S.recapLine(rec), /^Bei gleicher Leistung \d+ bpm weniger Puls als vor 6 Wochen\.$/);
  // Gleichstand in der Rekordliste: die frühere Einheit bleibt der Rekord
  const pr = S.personalRecords(tie).find((r) => r.key === 'bikeDur');
  assert.equal(pr.text, '1:30 Std.');
  assert.ok(pr.i < 117);
  // erst ab 3 früheren Fahrten: die dritte Fahrt ist kein Rekord, auch wenn sie die längste ist
  const early = recapModel(10, (days) => {
    for (let k = 0; k < 3; k++) days[k * 3].acts.push({ id: k, type: 'cycling', start: '17:00', dur: 3600 * (k + 1), avgHr: 130, strain: 8 });
  });
  assert.deepEqual(S.workoutRecap(early, early.days[6].acts[0]).records, []);
  // GPS-Sprung bei Distanz (300 km in 2 Std.) und Dauer über 14 Std. sind keine Rekorde
  const gps = bikeModel({ last: { dist: 300000 } });
  assert.ok(!S.workoutRecap(gps, gps.days[117].acts[0]).records.some((r) => r.key === 'bikeDist'));
  assert.equal(S.RECORDS.find((r) => r.key === 'bikeDur').get({ type: 'cycling', dur: 15 * 3600 }), null);
  // Indoor-Rad: keine Höhenmeter- oder Distanzrekorde (Rolle/Zwift)
  assert.equal(S.RECORDS.find((r) => r.key === 'bikeElev').get({ type: 'indoor_cycling', dur: 3600, elev: 500 }), null);
  // Normleistung über der Spitzenleistung ist ein Messfehler
  assert.equal(S.RECORDS.find((r) => r.key === 'bikeNp').get({ type: 'cycling', dur: 3600, np: 400, pwr: 380, maxPwr: 350 }), null);
});

/** 100 Gym-Einheiten im Wechsel Push/Pull, Wiederholungen steigen alle 20 Einheiten; Nächte nach Pull: HRV −3 ms. */
function gymModel({ last = null } = {}) {
  return recapModel(101, (days) => {
    for (let n = 0; n < 100; n++) {
      const pull = n % 2 === 1;
      const p = 8 + Math.floor(n / 20);
      const ex = pull ? [{ c: 'PULL_UP', s: 4, r: 4 * p }, { c: 'ROW', s: 4, r: 4 * p }] : [{ c: 'BENCH_PRESS', s: 4, r: 4 * p }, { c: 'SHOULDER_PRESS', s: 3, r: 3 * p }];
      days[n].acts.push({ id: `g${n}`, type: 'strength_training', name: pull ? 'Pull' : 'Push', start: '18:00', dur: 3600 + (n % 3) * 300, avgHr: 110 + (n % 5), ex, strain: 6 + (n % 3) / 2 });
      if (pull) days[n + 1].hrv = 57;
    }
    days[50].acts[0].reps = 2000; // Messfehler: kein Rekord
    days[100].hrv = 54; // Nacht nach der letzten Einheit
    if (last) Object.assign(days[99].acts[0], last);
    else days[99].acts[0].ex = [{ c: 'PULL_UP', s: 4, r: 52 }, { c: 'ROW', s: 4, r: 48 }, { c: 'CURL', s: 3, r: 30 }];
  });
}

test('P18: Gym-Rückblick – Sätze × Wiederholungen je Übung gegen den letzten Pull, Volumen-Rekord, 50. Pull, Nacht', () => {
  const m = gymModel();
  const split = (a) => a.name; // Split wie in der App (Push/Pull)
  const rec = S.workoutRecap(m, m.days[99].acts[0], { split });
  assert.equal(rec.kind, 'gym');
  assert.equal(rec.compare.label, 'Pull');
  assert.equal(rec.compare.n, 5);
  assert.deepEqual(rec.compare.rows.map((r) => r.key), ['dur', 'hr', 'strain', 'reps']);
  const reps = rec.compare.rows.find((r) => r.key === 'reps');
  assert.equal(reps.cur, 130);
  assert.equal(reps.avg, 96); // Schnitt der letzten 5 Pull (je 8 × 12)
  assert.equal(reps.delta, 34);
  // gegenüber dem letzten Pull (Tag 97), nicht dem Push dazwischen
  assert.equal(rec.gym.split, 'Pull');
  assert.equal(rec.gym.prev.date, m.days[97].date);
  assert.deepEqual(
    rec.gym.rows.map((r) => [r.name, r.sets, r.reps, r.prevSets, r.prevReps, !!r.fresh]),
    [
      ['Klimmzüge', 4, 52, 4, 48, false],
      ['Rudern', 4, 48, 4, 48, false],
      ['Bizeps-Curls', 3, 30, null, null, true],
    ],
  );
  assert.deepEqual([rec.gym.sets, rec.gym.reps, rec.gym.prevSets, rec.gym.prevReps], [11, 130, 8, 96]);
  // Volumen-Rekord gegen den besten gültigen Wert (2000 Wdh. sind ein Messfehler)
  assert.deepEqual(rec.records.map((r) => [r.key, r.text, r.prev]), [['gymVol', '130 Wdh.', '96 Wdh.']]);
  // Jubiläum: der 50. Pull
  assert.deepEqual(rec.milestone, { n: 50, text: '50. Pull' });
  // Nacht danach: HRV −6 ms (sonst −3 nach Pull)
  assert.deepEqual(rec.night, { hrv: -6, usual: -3, n: 10 });
  assert.match(S.recapText(rec), /Nacht danach: HRV −6 ms gegenüber seiner Basis \(nach gleichen Einheiten sonst −3 ms\)/);
  assert.match(S.recapText(rec), /Gym gegenüber letztem Pull am 2026-04-08: Sätze 11 \(vorher 8\), Wdh\. 130 \(vorher 96\); Übungen Sätze\/Wdh\.: Klimmzüge 4\/52 \(vorher 4\/48\)/);
  assert.equal(S.personalRecords(m).find((r) => r.key === 'gymVol').value, 130);

  // Gleichstand beim Volumen (96 = bisher bestes) ist kein Rekord; ohne Rekord zählt der Fortschritt zum letzten Pull
  const tie = gymModel({ last: { ex: [{ c: 'PULL_UP', s: 4, r: 48 }, { c: 'ROW', s: 4, r: 48 }] } });
  const r2 = S.workoutRecap(tie, tie.days[99].acts[0], { split });
  assert.deepEqual(r2.records, []);
  assert.equal(S.recapLine(r2), 'Jubiläum: 50. Pull.');
  // Mehrere Einheiten: der wichtigste Satz (Rekord vor Jubiläum)
  assert.equal(S.bestRecapLine([r2, rec]), 'Neuer Rekord: größtes Gym-Volumen (130 Wdh.).');
  assert.equal(S.bestRecapLine([null]), '');
  // Ohne Split: Vergleich mit allen Gym-Einheiten, Jubiläum zählt alle (100. Gym-Einheit)
  const all = S.workoutRecap(m, m.days[99].acts[0]);
  assert.equal(all.compare.label, 'Einheiten Krafttraining');
  assert.equal(all.gym.prev.date, m.days[98].date);
  assert.deepEqual(all.milestone, { n: 100, text: '100. Gym-Einheit' });
  // Letzte Einheit ohne Nacht danach: wartet auf morgen; kurze Einheiten (unter 10 Min.) bekommen keinen Rückblick
  const open = recapModel(3, (days) => days[2].acts.push({ type: 'cycling', start: '08:00', dur: 1800, avgHr: 120 }));
  assert.deepEqual(S.workoutRecap(open, open.days[2].acts[0]).night, { pending: true });
  assert.equal(S.workoutRecap(open, { type: 'cycling', start: '08:00', dur: 300 }), null);
});

test('P18: Rückblick im Coach-Kontext und Split-Namen aus training.js', async () => {
  const { makeDemoStore } = await import('../app/demo.js');
  const E = await import('../app/engine.js');
  const m = E.analyze(makeDemoStore({ now: new Date('2026-11-09T20:00:00') }), {});
  const i = m.days.findLastIndex((d) => d.acts.some((a) => a.dur >= 600));
  const split = T.splitNamer(m, {});
  const gym = m.days.flatMap((d) => d.acts).find((a) => S.activityKind(a) === 'gym');
  assert.ok(['Push', 'Pull', 'Beine', 'Ganzkörper', 'Oberkörper', 'Unterkörper'].includes(split(gym)), split(gym));
  assert.equal(split({ type: 'cycling' }), null);
  const ctx = E.coachContext(m, {}, i, {}, '', { split });
  assert.match(ctx, /Einheiten im Vergleich \(von Puls berechnet\): .+ – gegenüber/);
});

test('P18-Review: Dauer-Text, Uhrzeit am Kurvenende, Jubiläen nur bei vollständigem Verlauf', async () => {
  // knapp unter einer Stunde wird auf 1:00 gerundet – dann auch „Std.“
  assert.equal(S.durText(3590), '1:00 Std.');
  assert.equal(S.durText(3540), '59 Min.');
  assert.equal(S.durText(5400), '1:30 Std.');
  // Ende der Einheit mit Minuten-Bruchteil: 17:00 + 59,6 Min. → 18:00 (nicht 17:00)
  const E = await import('../app/engine.js');
  const { actHrCurve } = await import('../app/charts.js');
  const zones = E.hrZones(50, 185);
  const svg = actHrCurve({ from: 1020, to: 1079.6, pts: [[1015, 90], [1025, 120], [1035, 130], [1045, 140], [1055, 130], [1065, 120], [1075, 110], [1085, 95]] }, zones, ['a', 'b', 'c', 'd', 'e']);
  assert.deepEqual([...svg.matchAll(/class="axis" text-anchor="(?:start|end)">([^<]+)</g)].map((x) => x[1]), ['17:00', '18:00']);
  assert.ok(!/NaN|undefined/.test(svg));
  // Jubiläum: im vollen 730-Tage-Fenster fehlen ältere Einheiten – keine (sich wiederholenden) Jubiläen
  const pulls = (n) =>
    recapModel(n, (days) => {
      for (let i = 0; i < n; i += 3) days[i].acts.push({ id: `p${i}`, type: 'strength_training', name: 'Pull', start: '18:00', dur: 3600, avgHr: 110 });
    });
  const split = (a) => a.name;
  const short = pulls(160);
  assert.deepEqual(S.workoutRecap(short, short.days[147].acts[0], { split }).milestone, { n: 50, text: '50. Pull' });
  const full = pulls(730);
  const ms = full.days.flatMap((d) => d.acts).map((a) => S.workoutRecap(full, a, { split }).milestone).filter(Boolean);
  assert.deepEqual(ms, []);
});

test('P18-Review: Zeit in Puls-Zonen und Pulskurve einer Einheit', async () => {
  const E = await import('../app/engine.js');
  const S2 = { maxHr: 185 };
  // Kurve in 10-Min.-Schritten: 17:00–18:00 je 20 Min. in Z1 (≈125), Z2 (≈140), Z3 (≈150)
  const series = [];
  for (let m = 0; m < 1440; m += 10) series.push([m, m >= 1020 && m < 1040 ? 125 : m >= 1040 && m < 1060 ? 140 : m >= 1060 && m < 1080 ? 150 : 70]);
  const d = { rhrRef: 50, raw: { hr: { series } } };
  const a = { type: 'cycling', start: '17:00', dur: 3600, avgHr: 140, zones: [600, 600, 600, 600, 600] };
  const z = E.actZones(a, d, S2);
  assert.equal(z.src, 'curve');
  assert.deepEqual(z.zones.map((x) => x.min), [20, 20, 20, 0, 0]);
  assert.equal(z.zones.reduce((s, x) => s + x.pct, 0) + z.below.pct, 100);
  assert.deepEqual(z.zones.map((x) => [x.lo, x.hi]).slice(0, 2), [[118, 131], [131, 145]]);
  // ohne Kurve (älter als 14 Tage): Garmins Zonenzeiten, sonst der Ø-Puls
  assert.equal(E.actZones(a, { rhrRef: 50, raw: {} }, S2).src, 'zones');
  const avg = E.actZones({ ...a, zones: null }, { rhrRef: 50, raw: {} }, S2);
  assert.equal(avg.src, 'avg');
  assert.equal(avg.zones[1].min, 60);
  assert.equal(E.actZones({ ...a, zones: null, avgHr: null }, { rhrRef: 50, raw: {} }, S2), null);
  // Kurve: Punkte in der Mitte der Abschnitte, 10 Min. davor und danach
  const c = E.actCurve(d, a);
  assert.equal(c.from, 1020);
  assert.equal(c.to, 1080);
  assert.deepEqual(c.pts.map((p) => p[0]), [1015, 1025, 1035, 1045, 1055, 1065, 1075, 1085]);
  // zu kurz für zwei Punkte oder ohne Kurve: keine Kurve (dann die Zonenbalken)
  assert.equal(E.actCurve(d, { ...a, dur: 600 }), null);
  assert.equal(E.actCurve({ raw: {} }, a), null);
});
