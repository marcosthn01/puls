// Tests für Komplett-Backup und Essens-Notspeicher (ohne Browser)
import assert from 'node:assert/strict';
import { test } from 'node:test';

import * as B from '../app/backup.js';
import { deriveRawKey, newKey, openBox, sealBox } from '../app/crypto.js';

const salt = Buffer.from('0123456789abcdef').toString('base64');
const cacheFor = async (pass) => ({ salt, iter: 1000, key: await deriveRawKey(pass, salt, 1000) });
const meal = (id, extra = {}) => ({ id, date: '2026-12-01', time: '12:00', type: 'mittagessen', title: `Essen ${id}`, photo: false, items: [], ...extra });

test('Notspeicher: IndexedDB und localStorage werden nach id zusammengeführt, der Notspeicher ist neuer', () => {
  const idb = [meal('a'), meal('b', { title: 'alt' })];
  const spare = [meal('b', { title: 'neu' }), meal('c')];
  const all = B.mergeMeals(idb, spare);
  assert.deepEqual(all.map((m) => m.id), ['a', 'b', 'c']);
  assert.equal(all.find((m) => m.id === 'b').title, 'neu');
  // kaputte Einträge und fehlende Listen stören nicht
  assert.deepEqual(B.mergeMeals(null, [null, { title: 'ohne id' }, meal('x')]).map((m) => m.id), ['x']);
  assert.deepEqual(B.mergeMeals([meal('a')], undefined).map((m) => m.id), ['a']);
});

test('Morgen-Check: ein Tag wird vereinigt – Häkchen und Uhrzeiten aus beiden, sonst gilt das Gerät', () => {
  const local = { _done: true, koffein: true, note: 'hier', _t: { alkohol: ['22:00'], kaffee: ['08:00'] } };
  const backup = { _done: true, alkohol: true, note: 'dort', _t: { alkohol: ['20:10', '22:00'], sauna: ['18:00'] } };
  const d = B.mergeDay(local, backup);
  assert.equal(d.koffein, true);
  assert.equal(d.alkohol, true);
  assert.equal(d.note, 'hier');
  assert.deepEqual(d._t, { alkohol: ['20:10', '22:00'], sauna: ['18:00'], kaffee: ['08:00'] });
  assert.deepEqual(B.mergeDay(undefined, backup), backup);
  assert.deepEqual(B.mergeDay(local, null), local);
  // P19: Anstrengung je Einheit – fehlende Einheiten aus dem Backup, sonst gilt das Gerät
  const r = B.mergeDay({ _rpe: { 1: 7 }, _feel: { energy: 2 } }, { _rpe: { 1: 4, 2: 8 }, _feel: { energy: 5, mood: 3 } });
  assert.deepEqual(r._rpe, { 1: 7, 2: 8 });
  assert.deepEqual(r._feel, { energy: 2 });
});

test('Backup ins leere Gerät: alles kommt genau so zurück', () => {
  const data = {
    journal: { '2026-11-30': { _done: true, alkohol: true, _t: { alkohol: ['21:30', '20:10'] } } },
    profile: { goal: 'muskeln', weight: 81.5 },
    goals: { train: 5 },
    settings: { birthYear: 1990 },
    reportAuto: false,
    customQ: [{ id: 'c_1', label: 'Lesen' }],
    illness: { pos: [{ s: '2026-11-10', src: 'user' }], neg: ['2026-10-02'] },
    illAsked: ['2026-10-02'],
    unbekannt: 'bleibt draußen',
  };
  const payload = B.backupPayload({ data, meals: [meal('m1', { photo: true }), meal('m2')], photos: { m1: 'data:image/jpeg;base64,AAA', weg: 'data:x' }, created: '2026-12-02T10:00:00Z' });
  assert.equal(payload.kind, B.KIND);
  assert.equal(payload.data.unbekannt, undefined);
  assert.deepEqual(Object.keys(payload.food.photos), ['m1']); // Fotos ohne Mahlzeit fallen weg
  const res = B.mergeBackup({ data: {}, food: { meals: [], photos: {} } }, payload);
  const { unbekannt, ...known } = data;
  assert.deepEqual(res.data, known); // auch die Reihenfolge der Uhrzeiten bleibt unangetastet
  assert.deepEqual(res.meals, payload.food.meals);
  assert.deepEqual(res.photos, payload.food.photos);
  assert.deepEqual(res.added, { days: 1, meals: 2, photos: 1, other: Object.keys(known).length - 1 });
});

test('Backup ins volle Gerät: nichts wird überschrieben, nur ergänzt', () => {
  const local = {
    data: {
      journal: { '2026-11-30': { _done: true, koffein: true }, '2026-12-01': { _done: true } },
      profile: { goal: 'abnehmen' },
      reportAuto: true,
      customQ: [{ id: 'c_1', label: 'Lesen (neu)' }],
      illness: { pos: [{ s: '2026-11-10', src: 'user', e: '2026-11-12' }], neg: ['2026-10-02'] },
      illAsked: ['a'],
    },
    food: { meals: [meal('m1', { title: 'hier' })], photos: {} },
  };
  const backup = B.backupPayload({
    data: {
      journal: { '2026-11-30': { _done: true, alkohol: true }, '2026-11-29': { _done: true, sauna: true }, '2026-12-01': { _done: true } },
      profile: { goal: 'muskeln', weight: 80 },
      reportAuto: false,
      customQ: [{ id: 'c_1', label: 'Lesen' }, { id: 'c_2', label: 'Yoga' }],
      illness: { pos: [{ s: '2026-11-10', src: 'user' }, { s: '2026-09-01', src: 'answer' }], neg: ['2026-10-02', '2026-08-01'] },
      illAsked: ['a', 'b'],
    },
    meals: [meal('m1', { title: 'dort', photo: true }), meal('m2', { photo: true })],
    photos: { m1: 'data:1', m2: 'data:2' },
  });
  const res = B.mergeBackup(local, backup);
  assert.deepEqual(res.data.journal['2026-11-30'], { _done: true, koffein: true, alkohol: true });
  assert.deepEqual(res.data.journal['2026-11-29'], { _done: true, sauna: true });
  assert.equal(res.added.days, 2); // 30. geändert, 29. neu, 1. gleich
  assert.deepEqual(res.data.profile, { goal: 'abnehmen', weight: 80 });
  assert.equal(res.data.reportAuto, undefined); // Einzelwert schon da → bleibt
  assert.deepEqual(res.data.customQ.map((q) => q.label), ['Lesen (neu)', 'Yoga']);
  assert.deepEqual(res.data.illness.pos, [{ s: '2026-11-10', src: 'user', e: '2026-11-12' }, { s: '2026-09-01', src: 'answer' }]);
  assert.deepEqual(res.data.illness.neg, ['2026-10-02', '2026-08-01']);
  assert.deepEqual(res.data.illAsked, ['a', 'b']);
  assert.deepEqual(res.meals.map((m) => m.id), ['m2']); // m1 gibt es schon – das Gerät gewinnt
  assert.deepEqual(res.photos, { m1: 'data:1', m2: 'data:2' }); // fehlendes Foto zu m1 kommt dazu
  // Ein zweites Mal ändert nichts mehr
  const after = { data: { ...local.data, ...res.data }, food: { meals: [...local.food.meals, ...res.meals], photos: res.photos } };
  const again = B.mergeBackup(after, backup);
  assert.deepEqual(again.data, {});
  assert.deepEqual(again.added, { days: 0, meals: 0, photos: 0, other: 0 });
});

test('Backup: gleicher Inhalt in anderer Reihenfolge gilt nicht als neu, Reihenfolge des Geräts bleibt', () => {
  const local = {
    data: {
      journal: { '2026-11-30': { koffein: true, _done: true, _t: { alkohol: ['22:00', '20:10'] } } },
      profile: { weight: 80, goal: 'muskeln' },
      illness: { neg: [], pos: [{ s: '2026-11-10', src: 'user' }] },
    },
    food: { meals: [], photos: {} },
  };
  const backup = {
    data: {
      journal: { '2026-11-30': { _done: true, koffein: true, _t: { alkohol: ['20:10', '22:00'] } } },
      profile: { goal: 'muskeln', weight: 80 },
      illness: { pos: [{ src: 'user', s: '2026-11-10' }], neg: [] },
    },
    food: { meals: [], photos: {} },
  };
  const res = B.mergeBackup(local, backup);
  assert.deepEqual(res.data, {});
  assert.deepEqual(res.added, { days: 0, meals: 0, photos: 0, other: 0 });
  // Neues Feld: wird hinten angehängt, die Reihenfolge des Geräts bleibt
  const res2 = B.mergeBackup(local, { ...backup, data: { ...backup.data, profile: { goal: 'muskeln', height: 182 } } });
  assert.deepEqual(Object.keys(res2.data.profile), ['weight', 'goal', 'height']);
  assert.equal(res2.added.other, 1);
});

test('Backup: verschlüsselt mit dem vorhandenen Schlüssel, ohne Klartext, mit Passwort wieder lesbar', async () => {
  const cache = await cacheFor('test-passwort-123');
  const big = 'data:image/jpeg;base64,' + Buffer.alloc(600 * 1024, 7).toString('base64'); // großes Foto: kein Stapel-Überlauf
  const payload = B.backupPayload({ data: { profile: { goal: 'muskeln' }, journal: { '2026-11-30': { alkohol: true } } }, meals: [meal('m1', { title: 'Lachs', photo: true })], photos: { m1: big } });
  const env = await B.sealBackup(payload, cache);
  const text = JSON.stringify(env);
  assert.ok(!/muskeln|Lachs|alkohol|2026-11-30/.test(text));
  assert.equal(env.kind, B.KIND);
  assert.equal(env.box.salt, cache.salt);
  // gleicher Schlüssel (schnell) und nur Passwort (neues Gerät) – beides klappt
  assert.deepEqual(await B.openBackup(env, null, cache), payload);
  assert.deepEqual(await B.openBackup(JSON.parse(text), 'test-passwort-123', null), payload);
  await assert.rejects(B.openBackup(env, 'falsches-passwort', null), /WRONG_PASSPHRASE/);
  await assert.rejects(B.openBackup(env, null, null), /NEED_PASSPHRASE/);
  assert.throws(() => B.checkBackup({ hallo: 1 }), /NO_BACKUP/);
  // Andere verschlüsselte Inhalte (z. B. Infekt-Angaben) gelten nicht als Backup
  await assert.rejects(B.openBackup({ ...env, box: await sealBox({ pos: [] }, cache) }, null, cache), /NO_BACKUP/);
});

test('Demo-Backup: eigener Schlüssel aus festem Demo-Passwort', async () => {
  const k = await newKey(B.DEMO_PASS, 1000);
  assert.equal(k.iter, 1000);
  assert.equal(Buffer.from(k.salt, 'base64').length, 16);
  const env = await B.sealBackup(B.backupPayload({ data: { journal: {} }, demo: true }), k);
  assert.equal(env.demo, true);
  assert.equal((await B.openBackup(env, B.DEMO_PASS, null)).demo, true);
  // Großer Inhalt: Base64 in Stücken liefert dasselbe wie Buffer
  const box = await sealBox({ x: 'y'.repeat(300000) }, k);
  assert.equal((await openBox(box, null, k)).data.x.length, 300000);
});
