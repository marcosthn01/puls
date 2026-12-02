// Tests für die Coach-Werkzeuge (ohne Netzwerk)
import assert from 'node:assert/strict';
import { test } from 'node:test';

globalThis.localStorage = {
  m: new Map(),
  getItem(k) { return this.m.has(k) ? this.m.get(k) : null; },
  setItem(k, v) { this.m.set(k, String(v)); },
  removeItem(k) { this.m.delete(k); },
};

const { makeDemoStore } = await import('../app/demo.js');
const E = await import('../app/engine.js');
const Coach = await import('../app/coach.js');

const store = makeDemoStore({ now: new Date('2026-11-09T19:00:00') });
let model = E.analyze(store, {});
const saved = { journal: {}, settings: {}, profile: {} };
const app = {
  model: () => model,
  journal: () => saved.journal,
  saveJournal: (d, a) => (saved.journal[d] = a),
  saveSettings: (p) => Object.assign(saved.settings, p),
  profile: () => saved.profile,
  saveProfile: (p) => Object.assign(saved.profile, p),
  changed: () => {},
};

test('Werkzeuge liefern Daten und prüfen Eingaben', () => {
  const days = Coach.runTool('get_days', { from: '2026-11-01', to: '2026-11-07' }, app);
  assert.equal(days.days.length, 7);
  assert.ok(Coach.runTool('get_days', { from: 'gestern', to: 'heute' }, app).error);
  assert.ok(Coach.runTool('get_day_details', { date: '2026-11-08' }, app).sleep);
  assert.ok(Coach.runTool('unbekannt', {}, app).error);
});

test('Morgen-Check und Einstellungen nur mit gültigen Werten', () => {
  assert.deepEqual(Coach.runTool('save_morning_check', { date: '2026-11-08', items: ['alkohol'] }, app).saved, true);
  assert.deepEqual(saved.journal['2026-11-08'], { _done: true, alkohol: true });
  assert.ok(Coach.runTool('save_morning_check', { date: '2026-11-08', items: ['bier'] }, app).error);
  assert.equal(Coach.runTool('update_settings', { wake_time: '06:30', sleep_need_hours: 8.5 }, app).saved, true);
  assert.deepEqual(saved.settings, { wakeTime: '06:30', sleepNeed: 510 });
  assert.ok(Coach.runTool('update_settings', { max_hr: 300 }, app).error);
});

test('Werkzeug-Definitionen sind gültig', () => {
  for (const t of Coach.TOOLS) {
    assert.ok(t.name && t.description && t.input_schema.type === 'object');
    assert.equal(t.eager_input_streaming, true);
  }
});

test('Markdown-Ausgabe ist sicher', () => {
  const html = Coach.md('**Fett** <script>x</script>\n- eins\n- zwei');
  assert.ok(html.includes('<b>Fett</b>') && html.includes('&lt;script&gt;') && html.includes('<ul><li>eins</li><li>zwei</li></ul>'));
});


test('Profil-Werkzeug speichert nur gültige Angaben', () => {
  assert.equal(Coach.runTool('update_profile', { weight_kg: 81.25, goal: 'abnehmen' }, app).saved, true);
  assert.deepEqual(saved.profile, { weight: 81.3, goal: 'abnehmen' });
  assert.ok(Coach.runTool('update_profile', { weight_kg: 12 }, app).error);
  assert.ok(Coach.runTool('update_profile', { goal: 'reich werden' }, app).error);
  assert.ok(Coach.runTool('update_profile', {}, app).error);
});

test('Tagesbericht: Schema und Schlüssel', () => {
  const schema = Coach.REPORT_SCHEMA;
  const check = (node) => {
    if (node.type === 'object') {
      assert.equal(node.additionalProperties, false);
      assert.deepEqual([...node.required].sort(), Object.keys(node.properties).sort());
      Object.values(node.properties).forEach(check);
    }
    if (node.type === 'array') check(node.items);
  };
  check(schema);
  const k1 = Coach.reportKey(model, {});
  assert.equal(k1, Coach.reportKey(model, {}));
  assert.notEqual(k1, Coach.reportKey(model, { weight: 80 }));
  assert.ok(k1.includes(model.days[model.days.length - 1].date));
  assert.equal(Coach.cachedReport(), null);
});

test('Morgen-Check über den Coach behält Uhrzeiten aus dem Schnell-Log und eigene Fragen', () => {
  const j = { '2026-11-07': { _t: { koffein: ['17:30'], alkohol: ['21:00', '22:00'] }, koffein: true, alkohol: true, c_abc: true, stress: true } };
  const a = { ...app, journal: () => j, saveJournal: (d, v) => (j[d] = v) };
  assert.equal(Coach.runTool('save_morning_check', { date: '2026-11-07', items: ['alkohol', 'koffein'] }, a).saved, true);
  assert.deepEqual(j['2026-11-07'], { _done: true, _t: { koffein: ['17:30'], alkohol: ['21:00', '22:00'] }, c_abc: true, alkohol: true, koffein: true });
  // neuer Tag ohne Eintrag: wie bisher
  Coach.runTool('save_morning_check', { date: '2026-11-06', items: [] }, a);
  assert.deepEqual(j['2026-11-06'], { _done: true });
});

test('Daten-Update im Chat: gleicher Tag bis vor „## Woche“, neuer Tag mit vollem Kontext', () => {
  const a = { ...app, profile: () => ({ weight: 80, goal: 'muskeln' }) };
  const day = model.days[model.days.length - 1].date;
  assert.equal(Coach.dataUpdate({ dataStamp: model.generated, dataDay: day, messages: [] }, a), null);
  const same = Coach.dataUpdate({ dataStamp: 'alt', dataDay: day, messages: [] }, a);
  assert.match(same.content, /^Neuer Datenstand/);
  assert.match(same.content, /## Heute/);
  assert.match(same.content, /## Gesundheits-Check|## Ernährung heute/);
  assert.match(same.content, /## Ernährung heute \(von Puls berechnet/);
  assert.doesNotMatch(same.content, /## Woche|## Letzte 14 Tage/);
  assert.equal(same.stamp, model.generated);
  assert.equal(same.day, day);
  const next = Coach.dataUpdate({ dataStamp: 'alt', dataDay: E.addDays(day, -1), messages: [] }, a);
  assert.match(next.content, /^Neuer Tag/);
  assert.match(next.content, /## Woche/);
  assert.match(next.content, /## Letzte 14 Tage/);
  // alter Chat ohne dataDay: Datum aus dem Datenstand
  assert.match(Coach.dataUpdate({ dataStamp: `${E.addDays(day, -1)}T20:00:00+01:00`, messages: [] }, a).content, /^Neuer Tag/);
});
