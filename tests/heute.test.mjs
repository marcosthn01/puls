// Tests für den Aufbau von „Heute“: Tageszeit, eigene Anordnung, Kennzahlen, Hinweise ohne Doppelungen
import assert from 'node:assert/strict';
import { test } from 'node:test';

const H = await import('../app/heute.js');

test('Tageszeit: morgens bis 11, tagsüber bis 18, sonst abends', () => {
  assert.equal(H.daySlot(4), 'morgen');
  assert.equal(H.daySlot(7), 'morgen');
  assert.equal(H.daySlot(10), 'morgen');
  assert.equal(H.daySlot(11), 'tag');
  assert.equal(H.daySlot(17), 'tag');
  assert.equal(H.daySlot(18), 'abend');
  assert.equal(H.daySlot(22), 'abend');
  assert.equal(H.daySlot(2), 'abend');
});

test('Reihenfolge nach Tageszeit: Morgen-Check → Bericht → Training, abends Rückblick → Schlafenszeit', () => {
  const morgen = H.todayOrder(null, 'morgen');
  assert.deepEqual(morgen.slice(0, 4), ['journal', 'rpe', 'report', 'training']);
  const tag = H.todayOrder(null, 'tag');
  assert.deepEqual(tag.slice(0, 3), ['rpe', 'training', 'life']);
  const abend = H.todayOrder(null, 'abend');
  assert.deepEqual(abend.slice(0, 3), ['rpe', 'review', 'bed']);
  // jede Karte genau einmal
  for (const o of [morgen, tag, abend]) {
    assert.equal(new Set(o).size, o.length);
    assert.equal(o.length, H.CARDS.length);
  }
  // ohne „Nach Tageszeit“ gilt nur die eigene Reihenfolge
  assert.deepEqual(H.todayOrder({ auto: false }, 'abend'), H.DEFAULT_ORDER);
});

test('Anordnung: kaputte oder alte Werte ergeben den Standard, neue Karten kommen an ihre Stelle', () => {
  for (const raw of [null, undefined, 'x', 42, [], { order: 'kaputt', hidden: 7, metrics: {} }]) {
    const L = H.normLayout(raw);
    assert.deepEqual(L.order, H.DEFAULT_ORDER);
    assert.deepEqual(L.hidden, []);
    assert.deepEqual(L.metrics, H.DEFAULT_METRICS);
    assert.equal(L.auto, true);
  }
  // gespeicherte Reihenfolge ohne „goals“ und mit Unbekanntem
  const L = H.normLayout({ order: ['metrics', 'journal', 'unbekannt', 'week', 'pad'], hidden: ['acts', 'acts', 'nix'], open: ['week', 'metrics'] });
  assert.equal(L.order.length, H.DEFAULT_ORDER.length);
  assert.ok(!L.order.includes('unbekannt'));
  assert.equal(L.order[0], 'metrics');
  assert.equal(L.order.indexOf('goals'), L.order.indexOf('week') + 1, 'Wochenziele nach der Trainingswoche eingefügt');
  assert.deepEqual(L.hidden, ['acts']);
  assert.deepEqual(L.open, ['week'], 'nur zuklappbare Karten merken sich „offen“');
  // P19: gespeicherte Anordnung von vorher – die Anstrengungs-Frage kommt direkt nach dem Morgen-Check
  const old = H.normLayout({ order: ['metrics', 'journal', 'report', 'training'] });
  assert.equal(old.order.indexOf('rpe'), old.order.indexOf('journal') + 1);
});

test('Karten ein-/ausblenden und verschieben', () => {
  let L = H.toggleCard(null, 'insights');
  assert.ok(!H.todayOrder(L, 'tag').includes('insights'));
  L = H.toggleCard(L, 'insights');
  assert.ok(H.todayOrder(L, 'tag').includes('insights'));
  L = H.moveCard(null, 'food', -1);
  const k = L.order.indexOf('food');
  assert.equal(L.order[k + 1], 'acts');
  // an den Rändern passiert nichts
  assert.deepEqual(H.moveCard(null, H.DEFAULT_ORDER[0], -1).order, H.DEFAULT_ORDER);
  assert.deepEqual(H.moveCard(null, 'pad', 1).order, H.DEFAULT_ORDER);
  assert.deepEqual(H.moveCard(null, 'gibtsnicht', 1).order, H.DEFAULT_ORDER);
});

test('Kennzahlen: 4 bis 6 wählbar', () => {
  let r = H.toggleMetric(null, 'hrv');
  assert.equal(r.ok, false, 'weniger als 4 geht nicht');
  r = H.toggleMetric(null, 'stress');
  assert.equal(r.ok, true);
  r = H.toggleMetric(r.layout, 'sleep');
  assert.equal(r.ok, true);
  assert.equal(r.layout.metrics.length, 6);
  const full = H.toggleMetric(r.layout, 'resp');
  assert.equal(full.ok, false, 'mehr als 6 geht nicht');
  assert.equal(full.layout.metrics.length, 6);
  r = H.toggleMetric(r.layout, 'hrv');
  assert.equal(r.ok, true);
  assert.ok(!r.layout.metrics.includes('hrv'));
  assert.equal(H.toggleMetric(null, 'quatsch').ok, false);
  // zu viele gespeichert → gekürzt, zu wenige → aufgefüllt
  assert.equal(H.normLayout({ metrics: H.METRICS.map(([k]) => k) }).metrics.length, H.MAX_METRICS);
  assert.equal(H.normLayout({ metrics: ['sleep'] }).metrics.length, H.MIN_METRICS);
  assert.equal(H.normLayout({ metrics: ['sleep'] }).metrics[0], 'sleep');
});

const ins = (tone, title, topic, prio = 5) => ({ tone, title, text: `${title}.`, prio, topic });

test('Hinweise: höchstens einer pro Thema, Schlaf zusammengefasst', () => {
  const list = [
    ins('warn', 'Zu wenig Schlaf', 'sleep', 2),
    ins('warn', 'Später eingeschlafen', 'sleep', 4),
    ins('info', 'Wenig Tiefschlaf', 'sleep', 5),
    ins('good', 'Kaum Schlafschuld', 'sleep', 6),
    ins('bad', 'HRV deutlich unter Normal', 'hrv', 1),
    ins('good', 'HRV über deinem Normal', 'hrv', 6),
    ins('good', 'Trainingslast optimal', 'load', 7),
  ];
  const out = H.pickInsights(list);
  const topics = out.map((x) => x.topic);
  assert.equal(new Set(topics).size, topics.length, 'ein Hinweis pro Thema');
  const sleep = out.find((x) => x.topic === 'sleep');
  assert.equal(sleep.title, 'Zu wenig Schlaf');
  assert.equal(sleep.merged, 3, 'gute Nachricht fällt bei Warnungen weg');
  assert.match(sleep.text, /Außerdem: Später eingeschlafen, Wenig Tiefschlaf\./);
  assert.equal(sleep.tone, 'warn');
  assert.equal(out.find((x) => x.topic === 'hrv').tone, 'bad');
  assert.equal(out[0].topic, 'hrv', 'nach Wichtigkeit sortiert');
  // nur gute Nachrichten in einem Thema bleiben stehen
  assert.ok(out.some((x) => x.topic === 'load'));
});

test('Hinweise: was der KI-Bericht schon sagt, wird ausgeblendet', () => {
  const list = [ins('warn', 'Schlafschuld', 'sleep', 2), ins('warn', 'Stressiger Tag gestern', 'stress', 3), ins('info', 'Alkohol gestern', 'life', 4)];
  const report = { schlagzeile: 'Gut erholt', einschaetzung: 'Recovery 70 %.', fokus: 'Früh ins Bett.', schlaf: { text: 'Deine Schlafschuld wächst.', punkte: [] }, hinweise: [{ stufe: 'info', text: 'Der Alkohol von gestern drückt die HRV.' }] };
  const txt = H.reportText(report);
  assert.match(txt, /Schlafschuld wächst/);
  assert.match(txt, /Alkohol von gestern/);
  const out = H.pickInsights(list, txt);
  assert.deepEqual(out.map((x) => x.topic), ['stress']);
  assert.equal(H.pickInsights(list, '').length, 3);
  assert.equal(H.reportText(null), '');
  assert.equal(H.reportText({ hinweise: 'kaputt' }), '');
});

test('Hinweise: ernste Warnungen bleiben, auch wenn der Bericht das Thema nennt', () => {
  const list = [ins('bad', 'HRV-Trend zu niedrig', 'hrv', 1), ins('warn', 'Stressiger Tag gestern', 'stress', 3)];
  const out = H.pickInsights(list, 'Deine HRV liegt im Normalbereich, wenig Stress.');
  assert.deepEqual(out.map((x) => x.topic), ['hrv']);
});
