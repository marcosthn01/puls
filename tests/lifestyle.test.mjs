import assert from 'node:assert/strict';
import { test } from 'node:test';

import { addDays } from '../app/engine.js';
import * as L from '../app/lifestyle.js';

// Kleines Modell: Tage mit Recovery/HRV/Ruhepuls; das Verhalten an Tag D wirkt auf den Morgen D+1.
function makeModel(n, night) {
  const days = [];
  const index = {};
  const start = '2026-09-01';
  for (let i = 0; i < n; i++) {
    const date = addDays(start, i);
    index[date] = i;
    days.push({ date, recovery: 70, hrv: 60, rhr: 52, perf: 85, stages: { deep: 18 }, sleep: { bed: -60 }, ...(night ? night(i, date) : {}) });
  }
  return { days, index };
}
const jitter = (i) => ((i * 7) % 5) - 2; // −2 … +2, damit die Streuung nicht null ist

test('Schnell-Log: Kaffee am Morgen ist kein „Kaffee nach 14 Uhr“, am Abend schon', () => {
  let e = L.addLog({}, 'koffein', '08:00');
  assert.deepEqual(e._t.koffein, ['08:00']);
  assert.equal('koffein' in e, false);
  e = L.addLog(e, 'koffein', '18:05');
  assert.equal(e.koffein, true);
  e = L.removeLog(e, 'koffein', '18:05');
  assert.equal('koffein' in e, false);
  assert.equal(L.removeLog({ _done: true, _t: { koffein: ['18:05'] }, koffein: true }, 'koffein', '18:05').koffein, false);
  const a = L.addLog(L.addLog({}, 'alkohol', '21:00'), 'alkohol', '20:00');
  assert.deepEqual(a._t.alkohol, ['20:00', '21:00']);
  assert.equal(a.alkohol, true);
  assert.deepEqual(L.timesOf(a, 'alkohol'), [1200, 1260]);
});

test('Nach Mitternacht bis 4 Uhr zählt der Eintrag noch zum Vortag', () => {
  assert.equal(L.logDate(new Date('2026-11-10T02:30:00')), '2026-11-09');
  assert.equal(L.logDate(new Date('2026-11-10T07:30:00')), '2026-11-10');
});

test('Persönliche Koffein-Grenze: später Kaffee kostet Recovery', () => {
  const journal = {};
  const lastCup = {};
  for (let i = 0; i < 30; i++) lastCup[i] = i % 3 === 0 ? '18:00' : i % 3 === 1 ? '10:00' : '15:00';
  const model = makeModel(31, (i) => (i > 0 && lastCup[i - 1] === '18:00' ? { recovery: 50 + jitter(i), stages: { deep: 13 } } : { recovery: 70 + jitter(i) }));
  for (let i = 0; i < 30; i++) journal[model.days[i].date] = L.addLog({ _done: true }, 'koffein', lastCup[i]);

  const c = L.caffeineCutoff(model, journal);
  assert.equal(c.cutoff, 18); // zwischen 15 und 18 Uhr gibt es keine Daten: die weniger strenge Grenze
  assert.ok(c.drop >= 18 && c.drop <= 22, `drop ${c.drop}`);
  assert.equal(c.nLate, 10);

  const ins = L.lifestyleInsights(model, journal);
  const k = ins.items.find((x) => x.id === 'koffein');
  assert.ok(k && !k.pending && k.diff < -7 && k.solid, JSON.stringify(k?.diff)); // „nach 14 Uhr“ enthält auch die 15-Uhr-Tassen

  const late = L.adviceFor('koffein', 18 * 60 + 5, ins, { bedMin: 23 * 60 });
  assert.match(late[0], /noch etwa 5\d % davon aktiv/);
  assert.match(late[1], /nach 18 Uhr im Schnitt \d+ % Recovery/);
  assert.match(L.adviceFor('koffein', 9 * 60, ins, { bedMin: 23 * 60 }).join(' '), /vor deiner persönlichen Grenze von 18 Uhr/);
  assert.match(L.lifestyleBlock(model, journal), /Persönliche Koffein-Grenze: nach 18 Uhr/);
});

test('Alkohol nach Menge und spätes Essen', () => {
  const drinks = (i) => (i % 4 === 0 ? 2 : i % 4 === 1 ? 1 : 0);
  const model = makeModel(41, (i) => {
    const d = i > 0 ? drinks(i - 1) : 0;
    return { recovery: 72 - 6 * d * d + jitter(i), hrv: 62 - 5 * d + jitter(i) };
  });
  const journal = {};
  for (let i = 0; i < 40; i++) {
    let e = { _done: true };
    for (let k = 0; k < drinks(i); k++) e = L.addLog(e, 'alkohol', `2${k}:00`);
    journal[model.days[i].date] = e;
  }
  const a = L.alcoholDose(model, journal);
  const [one, two] = a.groups;
  assert.equal(a.none, 20);
  assert.ok(one.recovery <= -4 && one.recovery >= -8, `1 Glas ${one.recovery}`);
  assert.ok(two.recovery <= -20, `2 Gläser ${two.recovery}`);
  assert.ok(two.hrv <= -8);
  assert.match(L.adviceFor('alkohol', 22 * 60, L.lifestyleInsights(model, journal), { bedMin: 23 * 60 }).join(' '), /ab 2 Gläsern −\d+ %.*Weniger als 3 Std\./);

  // Spätes Essen: Schlafbeginn 23:00 (bed −60 Min. relativ zum Aufwachtag)
  const meal = makeModel(21, (i) => (i > 0 && (i - 1) % 2 === 0 ? { recovery: 62 + jitter(i), rhr: 56 } : { recovery: 70 + jitter(i), rhr: 52 }));
  const mj = {};
  for (let i = 0; i < 20; i++) mj[meal.days[i].date] = L.addLog({ _done: true }, 'spaetessen', i % 2 === 0 ? '21:30' : '18:30');
  const m = L.lateMeal(meal, mj);
  assert.equal(m.n, 10);
  assert.ok(m.recovery <= -6 && m.rhr >= 3, JSON.stringify(m));
});

test('Zu wenige Nächte: keine Behauptung, nur „lernt noch“', () => {
  const model = makeModel(5);
  const journal = { [model.days[0].date]: L.addLog({}, 'koffein', '19:00') };
  const ins = L.lifestyleInsights(model, journal);
  assert.equal(ins.caffeine.cutoff, null);
  assert.ok(ins.items.every((x) => x.pending));
  assert.match(L.adviceFor('koffein', 19 * 60, ins, { bedMin: 23 * 60 }).join(' '), /Faustregel/);
});

test('Nach Mitternacht: Kaffee um 00:40 ist spät (24:40), nicht früh am Morgen', () => {
  const e = L.addLog({ _done: true }, 'koffein', '00:40');
  assert.equal(e.koffein, true);
  assert.deepEqual(L.timesOf(e, 'koffein'), [24 * 60 + 40]);
  // zeitlich sortiert: die Tasse nach Mitternacht ist die letzte
  const two = L.addLog(L.addLog({}, 'koffein', '00:40'), 'koffein', '15:30');
  assert.deepEqual(two._t.koffein, ['15:30', '00:40']);
  assert.equal(L.timesOf(two, 'koffein').at(-1), 1480);
  assert.equal(L.hhmm(1480), '00:40');
  assert.equal(L.toMin('03:59'), 1439 + 240);
  assert.equal(L.toMin('04:00'), 240);
  // schon gespeicherte Zeiten (alte Reihenfolge) werden beim Lesen richtig gewertet
  assert.deepEqual(L.timesOf({ _t: { koffein: ['00:40', '15:30'] } }, 'koffein'), [930, 1480]);
});

test('Späte Mahlzeit nach Mitternacht zählt als „kurz vor dem Schlafen“', () => {
  // Nacht nach einem geraden Tag = ungerader Morgen: dort schlechtere Recovery; Schlaf ab 01:00
  const model = makeModel(30, (i) => ({ recovery: (i % 2 === 1 ? 55 : 75) + jitter(i), sleep: { bed: 60 } }));
  const journal = {};
  for (let i = 0; i < 20; i++) journal[model.days[i].date] = L.addLog({ _done: true }, 'spaetessen', i % 2 === 0 ? '00:15' : '20:00');
  const meal = L.lateMeal(model, journal);
  assert.ok(meal && meal.n === 10 && meal.m === 10);
  assert.ok(meal.recovery < 0);
});

test('Hinweis beim Loggen: gerundete Uhrzeit, höchstens 100 %, eigener Satz nach der Schlafenszeit', () => {
  const ins = { caffeine: { cutoff: null, logged: 0 }, items: [] };
  // gebrochene Minuten aus dem Schlafplan → keine „22:60“
  const a = L.adviceFor('koffein', 18 * 60, ins, { bedMin: -60.4 }).join(' ');
  assert.match(a, /\(23:00\)/);
  assert.doesNotMatch(a, /:60/);
  // Schlafenszeit 23:00 schon vorbei (23:30 bzw. 00:40) → kein „103 % aktiv“
  for (const minute of [23 * 60 + 30, 24 * 60 + 40]) {
    const t = L.adviceFor('koffein', minute, ins, { bedMin: -60 }).join(' ');
    assert.doesNotMatch(t, /\d{3} %/);
    assert.match(t, /Schlafenszeit \(23:00\) ist schon vorbei/);
  }
  assert.match(L.adviceFor('spaetessen', 23 * 60 + 30, {}, { bedMin: 23 * 60 }).join(' '), /schon vorbei/);
  // vor der Schlafenszeit wie bisher
  assert.match(L.adviceFor('koffein', 21 * 60, ins, { bedMin: -60 }).join(' '), /noch etwa 76 % davon aktiv/);
  assert.match(L.adviceFor('spaetessen', 20 * 60, {}, { bedMin: 23 * 60 }).join(' '), /^3 Std\. bis zur Schlafenszeit/);
});

test('Ältere Einträge: Kaffee um 00:40 ohne Ja-Feld zählt in der Auswertung als spät', () => {
  // Nacht nach einem geraden Tag = ungerader Morgen mit schlechterer Recovery
  const model = makeModel(30, (i) => ({ recovery: (i % 2 === 1 ? 55 : 75) + jitter(i) }));
  const journal = {};
  for (let i = 0; i < 20; i++) {
    // so hat die alte Version gespeichert: Uhrzeit 00:40, aber koffein = false (galt als früh)
    journal[model.days[i].date] = i % 2 === 0 ? { _done: true, koffein: false, _t: { koffein: ['00:40'] } } : { _done: true, koffein: false };
  }
  const caf = L.lifestyleInsights(model, journal).items.find((x) => x.id === 'koffein');
  assert.equal(caf.ny, 10);
  assert.equal(caf.nn, 10);
  assert.ok(caf.diff < 0);
});

test('P19 Anstrengung je Einheit: speichern, überspringen (0), nur gültige Werte zählen', () => {
  let e = L.setRpe(undefined, 4711, 8);
  e = L.setRpe(e, 'x9', 0);
  e = L.setRpe(e, 'bad', 11);
  assert.deepEqual(e._rpe, { 4711: 8, x9: 0 });
  const j = { '2026-11-01': e, '2026-11-02': { _rpe: { a: 3, b: 'sieben', c: 5.5 } }, '2026-11-03': { _done: true } };
  assert.deepEqual(L.rpeMap(j), { 4711: 8, a: 3 }); // übersprungen und Unsinn fehlen
  assert.ok(L.rpeAnswered(j, '2026-11-01', 'x9'), 'übersprungen gilt als beantwortet');
  assert.ok(!L.rpeAnswered(j, '2026-11-03', 4711));
  // Uhrzeiten, Anstrengung und Morgen-Skalen bleiben beim Speichern des Morgen-Checks
  assert.deepEqual(L.keptOf({ _t: { kaffee: ['08:00'] }, _rpe: { 1: 6 }, _feel: { energy: 3 }, alkohol: true, _done: true }), { _t: { kaffee: ['08:00'] }, _rpe: { 1: 6 }, _feel: { energy: 3 } });
});

test('P19 Morgen-Skalen: 1–5 je Reihe, Region nur bei Muskelkater, ohne Region gilt er überall', () => {
  let e = L.setFeel({ _done: true }, { energy: 2, sore: 4, where: ['chest', 'nase'] }, '07:10');
  assert.deepEqual(e._feel, { energy: 2, sore: 4, where: ['chest'], at: '07:10' });
  assert.equal(e._done, true);
  const f = L.feelOf({ d: e }, 'd');
  assert.equal(L.soreAt(f, 'chest'), 4);
  assert.equal(L.soreAt(f, 'legs'), 1);
  assert.equal(L.soreAt({ sore: 4, where: [] }, 'legs'), 4);
  // ungültig bleibt weg, null löscht, ohne Muskelkater keine Region
  e = L.setFeel(e, { mood: 9, sore: null });
  assert.deepEqual(L.feelOf({ d: e }, 'd'), { energy: 2, sore: null, mood: null, where: [] });
  assert.equal(L.feelOf({ d: { _feel: { energy: 0 } } }, 'd'), null);
  assert.equal(L.feelOf({}, 'd'), null);
});

test('P19 Gefühl vs. Recovery: Energie 1–2 ↔ rot, 3 ↔ gelb, 4–5 ↔ grün, Übereinstimmung in 30 Tagen', () => {
  const zone = (r) => (r >= 67 ? 'green' : r >= 34 ? 'yellow' : 'red');
  const recs = [80, 75, 50, 20, 90, 40, 70, 25];
  const m = makeModel(40, (i) => (i >= 32 ? { recovery: recs[i - 32], zone: zone(recs[i - 32]) } : { zone: 'green' }));
  const energy = [5, 2, 3, 1, 4, 5, 4, 3]; // passt: 0, 2, 3, 4, 6 · daneben: 1 (grün, aber leer: 2 Stufen), 5 (gelb/voll), 7 (rot/mittel)
  const j = Object.fromEntries(energy.map((v, k) => [m.days[32 + k].date, { _feel: { energy: v } }]));
  j[m.days[2].date] = { _feel: { energy: 1 } }; // außerhalb der 30 Tage
  const r = L.feelVsRecovery(m, j, 39, 30);
  assert.equal(r.n, 8);
  assert.equal(r.agree, 5);
  assert.equal(r.rate, 5 / 8);
  assert.equal(r.near, 7 / 8); // höchstens eine Stufe daneben
  assert.ok(Math.abs(r.lean - (-2 + 1 + 1) / 8) < 1e-12);
  // nur „leer“ an grünen Tagen: du fühlst dich schlechter, als die Recovery zeigt
  const low = Object.fromEntries(m.days.slice(32, 40).filter((d) => d.zone === 'green').map((d) => [d.date, { _feel: { energy: 2 } }]));
  assert.ok(L.feelVsRecovery(m, low, 39).lean < -0.4);
  assert.equal(L.feelVsRecovery(m, {}, 39), null);
});

test('P21 Spätes Essen verschiebt den Puls-Tiefpunkt der Nacht (Erholungs-Index)', () => {
  const meal = makeModel(21, (i) => {
    const late = i > 0 && (i - 1) % 2 === 0;
    return { recovery: (late ? 62 : 70) + jitter(i), rhr: late ? 56 : 52, nightHr: { lowMin: (late ? 300 : 150) + 5 * jitter(i) } };
  });
  const mj = {};
  for (let i = 0; i < 20; i++) mj[meal.days[i].date] = L.addLog({ _done: true }, 'spaetessen', i % 2 === 0 ? '21:30' : '18:30');
  const m = L.lateMeal(meal, mj);
  assert.ok(m.calm >= 120 && m.calm <= 180, JSON.stringify(m));
  const ins = L.lifestyleInsights(meal, mj);
  assert.match(L.adviceFor('spaetessen', 21 * 60, ins, { bedMin: 23 * 60 }).join(' '), /Puls-Tief \d+ Min\. später\./);
  assert.equal(L.calmText({ diff: 45 }), 'Puls-Tief 45 Min. später');
  assert.equal(L.calmText({ diff: -12 }), 'Puls-Tief 12 Min. früher');
  assert.equal(L.calmText({ diff: 5 }), '');
  assert.equal(L.calmText(null), '');
  // ohne Puls-Kurve: kein Wert, kein Satz
  const plain = makeModel(21, (i) => (i > 0 && (i - 1) % 2 === 0 ? { recovery: 62 + jitter(i), rhr: 56 } : { recovery: 70 + jitter(i), rhr: 52 }));
  assert.equal(L.lateMeal(plain, mj).calm, null);
  assert.doesNotMatch(L.adviceFor('spaetessen', 21 * 60, L.lifestyleInsights(plain, mj), { bedMin: 23 * 60 }).join(' '), /Puls-Tief/);
});
