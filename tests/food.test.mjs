// Tests für den Essens-Tracker (ohne Netzwerk)
import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as Food from '../app/food.js';

globalThis.localStorage = {
  m: new Map(),
  getItem(k) {
    return this.m.has(k) ? this.m.get(k) : null;
  },
  setItem(k, v) {
    this.m.set(k, String(v));
  },
  removeItem(k) {
    this.m.delete(k);
  },
};

const item = (o) => ({ name: 'X', menge: '1', gramm: 100, kcal: 100, eiweiss: 0, kohlenhydrate: 0, zucker: 0, ballaststoffe: 0, fett: 0, gesaettigte_fette: 0, salz: 0, alkohol: 0, koffein_mg: 0, obst_gemuese_gramm: 0, getraenk_ml: 0, verarbeitung: 'frisch', ...o });
const analysis = (titel, list, extra = {}) => ({ titel, mahlzeit: 'mittagessen', lebensmittel: list, mikro: { vitamin_c_mg: 20, vitamin_d_ug: 1, vitamin_b12_ug: 1, folat_ug: 60, eisen_mg: 2, zink_mg: 2, magnesium_mg: 80, calcium_mg: 200, kalium_mg: 600, omega3_g: 0.1 }, sicherheit: 'hoch', rueckfrage: '', fazit: 'ok', tipp: 'weiter so', ...extra });
const plan = { kcal: 2600, protein: 140, carbs: 300, fat: 85, fiber: 30, water: 2.8, perMeal: 30, lastMeal: '19:30', caffeineCut: '14:30', goal: 'gesund' };

test('Analyse von Claude wird sauber übernommen (Grenzen, Art, Werte)', () => {
  const m = Food.mealFromAnalysis(
    analysis('Pasta', [item({ name: 'Spaghetti', gramm: 250, kcal: 390, eiweiss: 13, kohlenhydrate: 78, fett: 2, verarbeitung: 'quatsch' }), item({ name: 'Soße', kcal: -50, eiweiss: 'viel' })], { mahlzeit: 'brunch' }),
    { date: '2026-11-22', time: '13:10' },
  );
  assert.equal(m.title, 'Pasta');
  assert.equal(m.type, 'mittagessen'); // unbekannte Art → nach Uhrzeit
  assert.equal(m.items[0].proc, 'verarbeitet');
  assert.equal(m.items[1].kcal, 0); // negative/ungültige Werte → 0
  assert.equal(m.items[1].p, 0);
  assert.ok(m.id.startsWith('m'));
  assert.equal(Food.guessType('07:30'), 'fruehstueck');
  assert.equal(Food.guessType('19:00'), 'abendessen');
});

test('Menge ändern skaliert alle Nährwerte, Entfernen rechnet Mikros anteilig', () => {
  const m = Food.mealFromAnalysis(analysis('Bowl', [item({ name: 'Reis', gramm: 200, kcal: 260, kohlenhydrate: 57, eiweiss: 5 }), item({ name: 'Hähnchen', gramm: 150, kcal: 165, eiweiss: 35 })]), { date: '2026-11-22', time: '12:00' });
  const half = Food.scaleItem(m, 0, 100);
  assert.equal(half.items[0].g, 100);
  assert.equal(half.items[0].kcal, 130);
  assert.equal(half.items[0].c, 28.5);
  assert.equal(half.items[1].kcal, 165);
  assert.ok(half.micro.vitc < m.micro.vitc && half.micro.vitc > 0);
  const one = Food.removeItem(m, 0);
  assert.equal(one.items.length, 1);
  assert.equal(Food.mealTotals(one).kcal, 165);
});

test('Tagesbilanz: Ziele, Eiweiß, Timing, Zucker, Alkohol und Score', () => {
  const d = '2026-11-21';
  const meals = [
    Food.mealFromAnalysis(analysis('Frühstück', [item({ kcal: 500, eiweiss: 20, kohlenhydrate: 70, fett: 12, ballaststoffe: 6, zucker: 30 })], { mahlzeit: 'fruehstueck' }), { date: d, time: '07:30' }),
    Food.mealFromAnalysis(analysis('Mittag', [item({ kcal: 800, eiweiss: 35, kohlenhydrate: 90, fett: 30, ballaststoffe: 5, zucker: 10, salz: 4 })]), { date: d, time: '12:30' }),
    Food.mealFromAnalysis(analysis('Kaffee', [item({ kcal: 5, koffein_mg: 90, getraenk_ml: 250 })], { mahlzeit: 'getraenk' }), { date: d, time: '16:00' }),
    Food.mealFromAnalysis(analysis('Pizza & Bier', [item({ kcal: 1100, eiweiss: 40, kohlenhydrate: 120, fett: 45, zucker: 40, salz: 4, alkohol: 20, verarbeitung: 'hochverarbeitet' })], { mahlzeit: 'abendessen' }), { date: d, time: '21:15' }),
  ];
  const r = Food.dayReview(meals, { plan, sex: 'male', isToday: false });
  assert.equal(r.done, true);
  const keys = r.items.map((x) => `${x.tone}:${x.key}`);
  assert.ok(keys.includes('warn:protein'), keys.join());
  assert.ok(keys.includes('warn:late'));
  assert.ok(keys.includes('warn:caffeine'));
  assert.ok(keys.includes('warn:alcohol'));
  assert.ok(keys.includes('warn:salt'));
  assert.ok(keys.includes('warn:sugar'));
  assert.ok(keys.includes('warn:fiber'));
  assert.ok(r.score < 60, String(r.score));
  assert.equal(r.micro.length, 10);
  // tagsüber: noch kein Score, nur „offen“
  const live = Food.dayReview(meals.slice(0, 1), { plan, sex: 'male', isToday: true, nowMin: 9 * 60 });
  assert.equal(live.score, null);
  assert.ok(live.items.some((x) => x.key === 'kcal' && x.tone === 'info'));
  // guter Tag
  const good = [
    Food.mealFromAnalysis(analysis('A', [item({ kcal: 700, eiweiss: 45, kohlenhydrate: 80, fett: 20, ballaststoffe: 12, obst_gemuese_gramm: 200 })], { mahlzeit: 'fruehstueck' }), { date: d, time: '08:00' }),
    Food.mealFromAnalysis(analysis('B', [item({ kcal: 900, eiweiss: 50, kohlenhydrate: 110, fett: 28, ballaststoffe: 12, obst_gemuese_gramm: 150 })]), { date: d, time: '12:30' }),
    Food.mealFromAnalysis(analysis('C', [item({ kcal: 950, eiweiss: 45, kohlenhydrate: 100, fett: 35, ballaststoffe: 10, obst_gemuese_gramm: 150 })], { mahlzeit: 'abendessen' }), { date: d, time: '18:30' }),
  ];
  const g = Food.dayReview(good, { plan, sex: 'male', isToday: false });
  assert.ok(g.score >= 90, String(g.score));
  assert.ok(g.items.some((x) => x.key === 'protein-dist' && x.tone === 'good'));
});

test('Woche und Zusammenhänge erst mit genug Tagen', () => {
  const food = [];
  const days = [];
  const start = new Date('2026-09-01T12:00:00Z');
  for (let k = 0; k < 40; k++) {
    const d = new Date(start);
    d.setUTCDate(d.getUTCDate() + k);
    const date = d.toISOString().slice(0, 10);
    const late = k % 2 === 0;
    const afterLate = k % 2 === 1; // die Nacht nach einem späten Abendessen zählt für den nächsten Morgen
    days.push({ date, recovery: afterLate ? 50 : 70, hrv: afterLate ? 45 : 55, perf: 80 });
    food.push(Food.mealFromAnalysis(analysis('Mittag', [item({ kcal: 900, eiweiss: 40 })]), { date, time: '12:30' }));
    food.push(Food.mealFromAnalysis(analysis('Abend', [item({ kcal: 900, eiweiss: 40 })], { mahlzeit: 'abendessen' }), { date, time: late ? '22:00' : '18:00' }));
  }
  const fx = Food.foodEffects(food, days, () => plan);
  const late = fx.factors.find((x) => x.key === 'late');
  assert.equal(late.ready, true);
  assert.equal(late.rec, -20);
  assert.equal(late.hrv, -18);
  assert.equal(fx.factors.find((x) => x.key === 'alcohol').ready, false); // nie Alkohol → keine Gruppe
  // mit wenigen Tagen: nichts zeigen
  const few = Food.foodEffects(food.slice(0, 10), days, () => plan);
  assert.ok(few.factors.every((x) => !x.ready));
  const w = Food.weekStats(food, '2026-10-10', () => plan);
  assert.equal(w.logged, 7);
  assert.equal(w.kcal, 1800);
  assert.equal(w.proteinDays, 0);
  const block = Food.foodBlock(food, '2026-10-10', plan, { sex: 'male' });
  assert.match(block, /Ernährungstagebuch/);
  assert.match(block, /Heute bisher: 1800 kcal von 2600/);
});

test('Schema für Claude ist strikt (strukturierte Ausgabe) und die Anfrage enthält Foto und Person', async () => {
  const Coach = await import('../app/coach.js');
  const check = (node, path = 'root') => {
    if (node.type === 'object') {
      assert.equal(node.additionalProperties, false, path);
      assert.deepEqual([...node.required].sort(), Object.keys(node.properties).sort(), path);
      for (const [k, v] of Object.entries(node.properties)) check(v, `${path}.${k}`);
    }
    if (node.type === 'array') check(node.items, `${path}[]`);
  };
  check(Coach.FOOD_SCHEMA);
  // Antwort im Schema-Format → passt zu mealFromAnalysis
  const keys = Object.keys(Coach.FOOD_SCHEMA.properties.lebensmittel.items.properties);
  for (const k of ['gramm', 'kcal', 'eiweiss', 'getraenk_ml', 'verarbeitung']) assert.ok(keys.includes(k));

  // Anfrage abfangen (kein Netz): Bild als Base64-JPEG, Schema, System-Prompt gecacht
  Coach.saveCoachConfig({ apiKey: 'sk-ant-test', model: 'claude-opus-5-5' });
  let body = null;
  const orig = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    body = JSON.parse(init.body);
    return new Response(JSON.stringify({ type: 'error', error: { type: 'invalid_request_error', message: 'test' } }), { status: 400, headers: { 'content-type': 'application/json' } });
  };
  try {
    await assert.rejects(Coach.analyzeMeal({ images: ['QUJD'], time: '12:30', about: 'Ziel: Muskeln' }));
  } finally {
    globalThis.fetch = orig;
  }
  assert.equal(body.model, 'claude-opus-5-5');
  assert.equal(body.messages[0].content[0].type, 'image');
  assert.equal(body.messages[0].content[0].source.media_type, 'image/jpeg');
  assert.match(body.messages[0].content.at(-1).text, /Ziel: Muskeln/);
  assert.equal(body.output_config.format.type, 'json_schema');
  assert.equal(body.system[0].cache_control.type, 'ephemeral');
});

test('Open Food Facts: Herstellerwerte je 100 g × gegessene Menge', () => {
  const m = Food.mealFromAnalysis(analysis('Skyr', [item({ name: 'Skyr', gramm: 450, kcal: 280, eiweiss: 40, barcode: '4 000 400 123 456 7'.replace(/\s/g, '').slice(0, 13) })]), { date: '2026-11-22', time: '10:00' });
  assert.equal(m.items[0].code, '4000400123456');
  assert.equal(m.items[0].src, 'tabelle');
  const p = { product_name: 'Skyr Natur', brands: 'Arla, Arla Foods', nutriments: { 'energy-kcal_100g': 63, proteins_100g: 11, carbohydrates_100g: 4, sugars_100g: 4, fat_100g: 0.2, 'saturated-fat_100g': 0.1, salt_100g: 0.1 } };
  const x = Food.applyProduct(m.items[0], p);
  assert.equal(x.name, 'Arla Skyr Natur');
  assert.equal(x.kcal, 284);
  assert.equal(x.p, 49.5);
  assert.equal(x.src, 'off');
  assert.equal(Food.applyProduct(m.items[0], { nutriments: {} }), m.items[0]); // ohne Energie: unverändert
  assert.equal(Food.applyProduct(m.items[0], null), m.items[0]);
  // Energie nur in kJ
  assert.equal(Food.applyProduct(m.items[0], { nutriments: { energy_100g: 418.4 } }).kcal, 450);
});

test('Nachschlag wird an die Mahlzeit angehängt, Rezept wird zur Mahlzeit', () => {
  const lunch = Food.mealFromAnalysis(analysis('Nudeln', [item({ name: 'Nudeln', kcal: 400, eiweiss: 14 })]), { date: '2026-11-22', time: '12:30' });
  const more = Food.mealFromAnalysis(analysis('Nachschlag', [item({ name: 'Nudeln', kcal: 200, eiweiss: 7 })], { tipp: 'Abends leichter' }), { date: '2026-11-22', time: '12:50', note: 'Nachschlag' });
  const merged = Food.mergeAddon(lunch, more);
  assert.equal(merged.id, lunch.id);
  assert.equal(merged.time, '12:30');
  assert.equal(merged.items.length, 2);
  assert.equal(merged.items[1].add, true);
  assert.equal(Food.mealTotals(merged).kcal, 600);
  assert.equal(merged.micro.vitc, 40);
  assert.equal(merged.tipp, 'Abends leichter');
  const r = { name: 'Lachs-Bowl', kurz: '40 g Eiweiß', pro_portion: { gramm: 450, kcal: 620, eiweiss: 41, kohlenhydrate: 55, fett: 24, ballaststoffe: 9, zucker: 6, gesaettigte_fette: 4, salz: 1.8, obst_gemuese_gramm: 200 } };
  const meal = Food.mealFromRecipe(r, { date: '2026-11-22', time: '19:00', portions: 1.5 });
  assert.equal(meal.title, 'Lachs-Bowl');
  assert.equal(meal.type, 'abendessen');
  assert.equal(Food.mealTotals(meal).kcal, 930);
  assert.equal(meal.items[0].src, 'rezept');
  assert.equal(meal.items[0].menge, '1,5 Portionen');
});

test('Rezept-Schema ist strikt', async () => {
  const Coach = await import('../app/coach.js');
  const check = (node, path = 'root') => {
    if (node.type === 'object') {
      assert.equal(node.additionalProperties, false, path);
      assert.deepEqual([...node.required].sort(), Object.keys(node.properties).sort(), path);
      for (const [k, v] of Object.entries(node.properties)) check(v, `${path}.${k}`);
    }
    if (node.type === 'array') check(node.items, `${path}[]`);
  };
  check(Coach.RECIPE_SCHEMA);
  assert.ok(Coach.FOOD_SCHEMA.required.includes('zu_mahlzeit'));
});

test('Menge ändern ohne Verlust: 300 → 0 → 300 g und 300 → 1 → 300 g behalten Nährwerte und Mikros', () => {
  const m = Food.mealFromAnalysis(analysis('Pasta', [item({ name: 'Pasta', gramm: 300, kcal: 450, eiweiss: 15, kohlenhydrate: 90 }), item({ name: 'Salat', gramm: 100, kcal: 50 })], { mikro: { eisen_mg: 3 } }), { date: '2026-12-02', time: '12:00' });
  // 0 g bzw. leeres Feld wird nicht übernommen
  assert.equal(Food.scaleItem(m, 0, 0), m);
  assert.equal(Food.scaleItem(m, 0, NaN), m);
  assert.equal(Food.scaleItem(m, 0, -5), m);
  const back = Food.scaleItem(Food.scaleItem(m, 0, 0), 0, 300);
  assert.equal(back.items[0].kcal, 450);
  // über eine winzige Menge hin und zurück: Werte pro 100 g bleiben, Mikros auch
  const tiny = Food.scaleItem(m, 0, 1);
  assert.equal(tiny.items[0].kcal, 1.5);
  assert.deepEqual(tiny.items[0].per100, { ...tiny.items[0].per100, kcal: 150, p: 5, c: 30 });
  const again = Food.scaleItem(tiny, 0, 300);
  assert.equal(again.items[0].kcal, 450);
  assert.equal(again.items[0].p, 15);
  assert.equal(again.items[0].c, 90);
  assert.ok(Math.abs(again.micro.fe - 3) < 0.01, String(again.micro.fe));
  assert.equal(Food.mealTotals(again).kcal, 500);
  // alte Mahlzeit ohne per100 funktioniert wie bisher
  const old = { ...m, items: m.items.map(({ per100, ...x }) => x) };
  assert.equal(Food.scaleItem(old, 1, 200).items[1].kcal, 100);
  // ohne bisherige Menge (0 g) nur die Menge setzen, Nährwerte bleiben
  const noG = { ...m, items: [{ ...m.items[0], g: 0, kcal: 80 }] };
  const set = Food.scaleItem(noG, 0, 250);
  assert.equal(set.items[0].g, 250);
  assert.equal(set.items[0].kcal, 80);
  // Barcode-Werte ersetzen die alten Werte pro 100 g
  const off = Food.applyProduct(tiny.items[0], { nutriments: { 'energy-kcal_100g': 360 } });
  assert.equal(off.per100, undefined);
  assert.equal(off.kcal, 4);
});

test('Letzte Mahlzeit: Grenze nach Mitternacht („bis 00:30“) macht das Abendessen nicht zu spät', () => {
  const d = '2026-11-21';
  const dinner = Food.mealFromAnalysis(analysis('Abend', [item({ kcal: 700, eiweiss: 30 })], { mahlzeit: 'abendessen' }), { date: d, time: '22:30' });
  const lunch = Food.mealFromAnalysis(analysis('Mittag', [item({ kcal: 700, eiweiss: 30 })]), { date: d, time: '12:30' });
  const late = (p) => Food.dayReview([lunch, dinner], { plan: { ...plan, ...p }, isToday: false }).items.some((x) => x.key === 'late');
  assert.equal(late({ lastMeal: '00:30' }), false);
  assert.equal(late({ lastMeal: '22:00' }), true);
  assert.equal(late({ lastMeal: '23:00' }), false);
});

test('P14: Makros als Anteile an den Kalorien – zusammen genau 100 %', () => {
  assert.deepEqual(Food.macroShares({ p: 28, c: 47, f: 29 }), { p: 20, c: 33, f: 47 }); // 112 + 188 + 261 kcal
  assert.deepEqual(Food.macroShares({ p: 10, c: 10, f: 0 }), { p: 50, c: 50, f: 0 });
  assert.deepEqual(Food.macroShares({}), { p: 0, c: 0, f: 0 });
  assert.deepEqual(Food.macroShares(null), { p: 0, c: 0, f: 0 });
  for (const t of [{ p: 1, c: 1, f: 1 }, { p: 33.3, c: 12.7, f: 9.9 }, { p: 0.4, c: 0, f: 0.1 }]) {
    const s = Food.macroShares(t);
    assert.equal(s.p + s.c + s.f, 100, JSON.stringify(t));
  }
});

test('P14: Rückfrage mit Antworten zum Antippen (ohne Rückfrage keine Antworten)', async () => {
  const it = { name: 'Milchkaffee', menge: '1 Tasse', gramm: 250, kcal: 120, eiweiss: 6, kohlenhydrate: 9, fett: 6 };
  const base = { titel: 'Kaffee', mahlzeit: 'getraenk', lebensmittel: [it], mikro: {}, sicherheit: 'mittel', fazit: '', tipp: '' };
  const m = Food.mealFromAnalysis({ ...base, rueckfrage: 'Vollmilch oder fettarm?', antworten: ['Vollmilch', ' Fettarm ', 'Vollmilch', '', 'Hafer', 'Soja'] }, { date: '2026-12-03', time: '08:00' });
  assert.equal(m.ask, 'Vollmilch oder fettarm?');
  assert.deepEqual(m.askOpts, ['Vollmilch', 'Fettarm', 'Hafer']);
  const none = Food.mealFromAnalysis({ ...base, rueckfrage: '', antworten: ['Ja'] }, { date: '2026-12-03', time: '08:00' });
  assert.deepEqual(none.askOpts, []);
  // ältere Antworten von Claude ohne das Feld: kein Fehler
  const old = Food.mealFromAnalysis({ ...base, rueckfrage: 'Wie viel?' }, { date: '2026-12-03', time: '08:00' });
  assert.deepEqual(old.askOpts, []);
  const Coach = await import('../app/coach.js');
  assert.ok(Coach.FOOD_SCHEMA.required.includes('antworten'));
  assert.equal(Coach.FOOD_SCHEMA.properties.antworten.items.type, 'string');
});

test('P14: Fortschritt bis zum ersten Essens-Vergleich bleibt nicht bei „14/14“ hängen', () => {
  // unter 14 vollständigen Tagen zählen die Tage
  assert.deepEqual(Food.effectsProgress({ rows: 5, factors: [{ label: 'A', n: [1, 4] }] }), { n: 5, of: 14, near: null });
  assert.deepEqual(Food.effectsProgress({ rows: 30, factors: [] }), { n: 14, of: 14, near: null });
  assert.deepEqual(Food.effectsProgress(null), { n: 0, of: 14, near: null });
  // danach zählt der Faktor, dessen kleinere Gruppe am vollsten ist
  const fx = { rows: 20, factors: [{ label: 'Spät', n: [2, 18] }, { label: 'Gemüse', n: [9, 11] }, { label: 'Alkohol', n: [0, 20] }] };
  const p = Food.effectsProgress(fx);
  assert.equal(p.n, 9);
  assert.equal(p.near.label, 'Gemüse');
});
