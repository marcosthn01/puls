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
  // Zahl und Einheit bleiben zusammen (kein Umbruch zwischen „72“ und „bpm“)
  assert.equal(Coach.md('Ruhepuls 72 bpm, **30 %** mehr'), '<p>Ruhepuls 72\u00a0bpm, <b>30\u00a0%</b> mehr</p>');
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
  // P20: Taille ändert den Bericht-Schlüssel, ohne Taille bleibt er wie bisher
  assert.notEqual(Coach.reportKey(model, { weight: 80 }), Coach.reportKey(model, { weight: 80, waist: 90 }));
  assert.equal(Coach.reportKey(model, { weight: 80 }), Coach.reportKey(model, { weight: 80, waist: undefined }));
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
  // P19: Anstrengung je Einheit und Morgen-Skalen bleiben
  j['2026-11-05'] = { _rpe: { 4711: 8 }, _feel: { energy: 2, sore: 4, where: ['chest'] }, stress: true };
  Coach.runTool('save_morning_check', { date: '2026-11-05', items: ['koffein'] }, a);
  assert.deepEqual(j['2026-11-05'], { _done: true, _rpe: { 4711: 8 }, _feel: { energy: 2, sore: 4, where: ['chest'] }, koffein: true });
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

// ------------------------------------------------------------------ Vorschläge und Folgefragen (P13)

const dayModel = (d) => ({ days: [{ date: '2026-12-02' }, { date: '2026-12-03', zone: 'green', sleepDebt: 0, hrvTrend: 'normal', ...d }] });
const at = (h) => new Date(2026, 11, 3, h, 15);

test('Vorschläge ändern sich mit der Zone', () => {
  const red = Coach.suggestions(dayModel({ zone: 'red' }), { now: at(8) });
  const green = Coach.suggestions(dayModel({ zone: 'green' }), { now: at(8) });
  const yellow = Coach.suggestions(dayModel({ zone: 'yellow' }), { now: at(8) });
  assert.equal(red.length, 3);
  assert.equal(red[0], 'Soll ich heute trainieren?');
  assert.equal(yellow[0], 'Wie viel Training passt heute?');
  assert.equal(green[0], 'Wie hart kann ich heute trainieren?');
  assert.notDeepEqual(red, green);
  for (const s of [red, green, yellow]) assert.equal(new Set(s).size, s.length);
});

test('Vorschläge: Schlafschuld, Infekt, fehlendes Essen, Abend', () => {
  const debt = Coach.suggestions(dayModel({ zone: 'red', sleepDebt: 300 }), { now: at(8) });
  assert.deepEqual(debt.slice(0, 2), ['Soll ich heute trainieren?', 'Wie baue ich meine Schlafschuld ab?']);
  const ill = Coach.suggestions(dayModel({ zone: 'red', alarm: true }), { now: at(8) });
  assert.equal(ill[0], 'Werde ich gerade krank?');
  const watch = Coach.suggestions(dayModel({ zone: 'yellow' }), { illLevel: 1, now: at(8) });
  assert.ok(watch.includes('Wie hoch ist mein Infekt-Risiko gerade?'));
  const hungry = Coach.suggestions(dayModel({ zone: 'green' }), { meals: 0, now: at(13) });
  assert.ok(hungry.includes('Was soll ich heute noch essen?'));
  assert.ok(!Coach.suggestions(dayModel({ zone: 'green' }), { meals: 0, now: at(8) }).includes('Was soll ich heute noch essen?'), 'morgens noch nicht');
  assert.ok(!Coach.suggestions(dayModel({ zone: 'green' }), { meals: 2, now: at(13) }).includes('Was soll ich heute noch essen?'));
  assert.ok(Coach.suggestions(dayModel({ zone: 'green' }), { now: at(21) }).includes('Wie schlafe ich heute Nacht gut?'));
  // ohne Daten: die festen Vorschläge
  assert.deepEqual(Coach.suggestions(null), Coach.SUGGESTIONS.slice(0, 3));
  assert.deepEqual(Coach.suggestions({ days: [] }), Coach.SUGGESTIONS.slice(0, 3));
  // mit dem echten Demo-Modell
  const real = Coach.suggestions(model, { meals: 0, illLevel: 0, now: at(12) });
  assert.equal(real.length, 3);
});

test('Folgefragen: zwei passende Chips, ohne schon Gefragtes', () => {
  const m = dayModel({ zone: 'yellow' });
  const sleep = Coach.followUps('Wie schlafe ich besser?', m, { now: at(9) });
  assert.deepEqual(sleep, ['Wann sollte ich heute ins Bett?', 'Was stört meinen Schlaf am meisten?']);
  const train = Coach.followUps('Soll ich heute ins Gym?', m, { now: at(9) });
  assert.equal(train.length, 2);
  assert.equal(train[0], 'Wie sieht mein Training morgen aus?');
  const asked = Coach.followUps('Wie schlafe ich besser?', m, { now: at(9), asked: ['Wann sollte ich heute ins Bett?'] });
  assert.equal(asked.length, 2);
  assert.ok(!asked.includes('Wann sollte ich heute ins Bett?'));
  // unbekanntes Thema: Vorschläge aus dem Modell, nie die Frage selbst
  const other = Coach.followUps('Wie bin ich heute drauf?', m, { now: at(9) });
  assert.equal(other.length, 2);
  assert.ok(!other.includes('Wie bin ich heute drauf?'));
  assert.equal(Coach.followUps('', null).length, 2);
  // „rad“ nur als eigenes Wort: „gerade“ ist keine Trainingsfrage, „aufs Rad“ schon
  assert.deepEqual(Coach.followUps('Warum ist meine HRV gerade niedrig?', m, { now: at(9) }), ['Was hilft meiner Erholung heute am meisten?', 'Wie war meine Woche insgesamt?']);
  assert.equal(Coach.followUps('Soll ich heute aufs Rad?', m, { now: at(9) })[0], 'Wie sieht mein Training morgen aus?');
});

test('P17 Vorschlag bei schnell steigender Trainingslast oder voller, gleichförmiger Woche', () => {
  const q = 'Trainiere ich gerade zu viel?';
  assert.ok(Coach.suggestions(dayModel({ zone: 'yellow', load: { ratio: 1.4 } }), { now: at(9) }).includes(q));
  assert.ok(Coach.suggestions(dayModel({ zone: 'yellow', load: { ratio: 1.0 }, mono: { high: true } }), { now: at(9) }).includes(q));
  assert.ok(!Coach.suggestions(dayModel({ zone: 'yellow', load: { ratio: 1.1 } }), { now: at(9) }).includes(q));
});

// P24: Jahresfazit – Text für den Coach, Schlüssel, Zwischenspeicher (der Aufruf selbst nur auf Knopfdruck)
test('P24: Jahresfazit – Prompt aus den Karten, Schlüssel ändert sich mit den Zahlen', () => {
  const rv = {
    year: 2026,
    title: 'Dein 2026',
    sub: 'seit Mai',
    days: 210,
    cards: [
      { key: 'train', title: 'Training', big: '198', unit: 'Stunden Training', sub: '120 Einheiten' },
      { key: 'green', title: 'Grüne Serie', big: '8', unit: 'Tage grün in Folge', sub: '3. bis 10. Oktober' },
    ],
  };
  const p = Coach.yearPrompt(rv);
  assert.match(p, /^Dein 2026 \(seit Mai, 210 Tage mit Daten\)\n- Training: 198 Stunden Training – 120 Einheiten\n- Grüne Serie: 8 Tage grün in Folge/);
  assert.equal(Coach.yearPrompt(null), '');
  assert.equal(Coach.yearPrompt({ ...rv, cards: [] }), '');
  const k = Coach.yearFazitKey(rv);
  assert.equal(k, Coach.yearFazitKey(structuredClone(rv)));
  assert.notEqual(k, Coach.yearFazitKey({ ...rv, cards: [{ ...rv.cards[0], big: '199' }, rv.cards[1]] }));
  // gespeichertes Fazit gilt nur für genau diese Zahlen
  assert.equal(Coach.cachedYearFazit(rv), null);
  localStorage.setItem('puls.yearFazit', JSON.stringify({ key: k, year: 2026, fazit: 'Starkes Jahr.', vorsatz: 'Früher ins Bett.' }));
  assert.equal(Coach.cachedYearFazit(rv).fazit, 'Starkes Jahr.');
  assert.equal(Coach.cachedYearFazit({ ...rv, days: 211 }), null);
  localStorage.removeItem('puls.yearFazit');
});

test('KI-Schalter: aus = keine Anfrage an Claude, Schlüssel bleibt gespeichert', async () => {
  const before = localStorage.getItem('puls.coach');
  localStorage.removeItem('puls.coach');
  // Standard: eingeschaltet, aber ohne Schlüssel nicht bereit
  assert.equal(Coach.aiEnabled(), true);
  assert.equal(Coach.aiReady(), false);
  Coach.saveCoachConfig({ apiKey: 'sk-ant-test' });
  assert.equal(Coach.aiReady(), true);
  // Ausschalten: Schlüssel bleibt, aber nichts geht mehr raus
  Coach.saveCoachConfig({ enabled: false });
  assert.equal(Coach.coachConfig().apiKey, 'sk-ant-test');
  assert.equal(Coach.aiEnabled(), false);
  assert.equal(Coach.aiReady(), false);
  await assert.rejects(() => Coach.dailyReport(app), (e) => e.message === Coach.AI_OFF_MSG);
  await assert.rejects(() => Coach.analyzeMeal({ text: 'Apfel' }), (e) => e.message === Coach.AI_OFF_MSG);
  await assert.rejects(() => Coach.suggestRecipes({ wish: 'schnell' }), (e) => e.message === Coach.AI_OFF_MSG);
  // Wieder einschalten: sofort bereit, ohne den Schlüssel neu einzugeben
  Coach.saveCoachConfig({ enabled: true });
  assert.equal(Coach.aiReady(), true);
  if (before == null) localStorage.removeItem('puls.coach');
  else localStorage.setItem('puls.coach', before);
});

test('KI-Modus: alter Ein/Aus-Schalter wird übernommen, Wechsel behält den Schlüssel', () => {
  const before = localStorage.getItem('puls.coach');
  localStorage.setItem('puls.coach', JSON.stringify({ apiKey: 'sk-ant-test', enabled: false }));
  assert.equal(Coach.aiMode(), 'off');
  Coach.setAiMode('app');
  assert.equal(Coach.aiMode(), 'app');
  assert.equal(Coach.viaApp(), true);
  assert.equal(Coach.aiEnabled(), true);
  assert.equal(Coach.aiReady(), false); // im Hintergrund fragt Puls über die App nie
  assert.equal(Coach.canAsk(), true);
  Coach.setAiMode('api');
  assert.equal(Coach.aiReady(), true);
  assert.equal(Coach.coachConfig().apiKey, 'sk-ant-test');
  Coach.setAiMode('quatsch');
  assert.equal(Coach.aiMode(), 'api');
  if (before == null) localStorage.removeItem('puls.coach');
  else localStorage.setItem('puls.coach', before);
});

test('extractJson: Codeblock, Text drumherum, kaputt', () => {
  assert.deepEqual(Coach.extractJson('Hier:\n```json\n{"a":1}\n```\nViel Spaß'), { a: 1 });
  assert.deepEqual(Coach.extractJson('Klar! {"a":{"b":[1,2]}} – fertig'), { a: { b: [1, 2] } });
  assert.throws(() => Coach.extractJson('Keine Ahnung'));
  assert.throws(() => Coach.extractJson('{"a":'));
});

test('Claude-App: Mahlzeit, Bericht und Rezepte laufen über die Übergabe statt über den Schlüssel', async () => {
  const before = localStorage.getItem('puls.coach');
  localStorage.setItem('puls.coach', JSON.stringify({ apiKey: '', mode: 'app' }));
  const meal = {
    titel: 'Müsli', mahlzeit: 'fruehstueck',
    lebensmittel: [{ name: 'Haferflocken', menge: '60 g', gramm: 60, kcal: 220, eiweiss: 8, kohlenhydrate: 35, zucker: 1, ballaststoffe: 6, fett: 4, gesaettigte_fette: 1, salz: 0, alkohol: 0, koffein_mg: 0, obst_gemuese_gramm: 0, getraenk_ml: 0, verarbeitung: 'frisch', quelle: 'tabelle', barcode: '' }],
    mikro: {}, sicherheit: 'hoch', rueckfrage: '', antworten: [], fazit: 'Gut.', tipp: 'Mehr Obst.', zu_mahlzeit: 'neu',
  };
  const seen = [];
  Coach.setHandoff(async ({ kind, prompt, photo, check }) => {
    seen.push({ kind, photo, prompt });
    // erst Unsinn: muss abgelehnt werden, das Blatt bliebe offen
    assert.throws(() => check('Sorry, kann ich nicht.'));
    if (kind === 'meal') check(`Gern!\n\`\`\`json\n${JSON.stringify(meal)}\n\`\`\``);
    if (kind === 'recipe') {
      assert.throws(() => check('{"erkannt":""}')); // ohne Rezepte unvollständig
      check(JSON.stringify({ erkannt: 'Eier', rezepte: [] }));
    }
    if (kind === 'report') {
      const sec = { text: 'ok', punkte: [] };
      check(JSON.stringify({ schlagzeile: 'Gut erholt', einschaetzung: 'Passt.', fokus: 'Locker trainieren.', koerper: sec, training: sec, ernaehrung: sec, schlaf: sec, hinweise: [] }));
    }
  });
  const m = await Coach.analyzeMeal({ time: '08:00', about: 'Ziel: fit', photoInApp: true });
  assert.equal(m.model, 'claude-app');
  assert.equal(m.result.titel, 'Müsli');
  assert.equal(seen[0].photo, true);
  assert.match(seen[0].prompt, /Foto/);
  assert.match(seen[0].prompt, /JSON-Schema/);
  assert.match(seen[0].prompt, /lebensmittel/);
  const r = await Coach.suggestRecipes({ wish: 'schnell', photoInApp: true });
  assert.equal(r.erkannt, 'Eier');
  const entry = await Coach.dailyReport(app);
  assert.equal(entry.model, 'claude-app');
  assert.equal(Coach.cachedReport().report.schlagzeile, 'Gut erholt');
  assert.match(seen[2].prompt, /<daten>/);
  // Abbrechen: die wartende Funktion bekommt den Fehler der Übergabe
  Coach.setHandoff(async () => {
    const err = new Error('Abgebrochen.');
    err.cancelled = true;
    throw err;
  });
  await assert.rejects(() => Coach.analyzeMeal({ text: 'Apfel' }), (e) => e.cancelled === true);
  // Chat: ein Text mit Rolle, Daten und Frage
  const chat = Coach.chatHandoff('Soll ich heute trainieren?', app);
  assert.match(chat, /<daten>/);
  assert.match(chat, /Soll ich heute trainieren\?$/);
  Coach.setHandoff(null);
  localStorage.removeItem('puls.report');
  if (before == null) localStorage.removeItem('puls.coach');
  else localStorage.setItem('puls.coach', before);
});
