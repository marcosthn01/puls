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

// ------------------------------------------------------------------ P16: schneller eintragen, Trinkziel, Lücken

const NUTS = ['kcal', 'p', 'c', 'f', 'fib', 'sug', 'sat', 'salt', 'alc', 'caf', 'veg', 'h2o', 'g'];

test('P16: Kopie mit Portion 1,5 ergibt das 1,5-Fache aller Nährwerte (ohne Claude)', () => {
  const src = Food.mealFromAnalysis(
    analysis('Haferflocken mit Skyr', [
      item({ name: 'Haferflocken', gramm: 60, kcal: 222, eiweiss: 8, kohlenhydrate: 35, fett: 4, ballaststoffe: 6, zucker: 1, gesaettigte_fette: 0.7, salz: 0.1 }),
      item({ name: 'Skyr', gramm: 200, kcal: 126, eiweiss: 22, kohlenhydrate: 8, zucker: 8, salz: 0.2 }),
      item({ name: 'Heidelbeeren', gramm: 100, kcal: 42, kohlenhydrate: 7.4, ballaststoffe: 4.9, zucker: 7.4, obst_gemuese_gramm: 100 }),
      item({ name: 'Kaffee', gramm: 200, kcal: 4, koffein_mg: 80, getraenk_ml: 200 }),
    ], { mahlzeit: 'fruehstueck' }),
    { date: '2026-12-02', time: '07:40', id: 'orig' },
  );
  src.photo = true;
  src.ask = 'Wie viel Skyr?';
  const copy = Food.copyMeal(src, { date: '2026-12-03', time: '07:55', portion: 1.5 });
  assert.notEqual(copy.id, src.id);
  assert.equal(copy.date, '2026-12-03');
  assert.equal(copy.time, '07:55');
  assert.equal(copy.type, 'fruehstueck');
  assert.equal(copy.src, 'kopie');
  assert.equal(copy.copyOf, 'orig');
  assert.equal(copy.photo, undefined); // Foto gehört zum Original
  assert.equal(copy.ask, '');
  const a = Food.mealTotals(src);
  const b = Food.mealTotals(copy);
  for (const k of NUTS) assert.ok(Math.abs(b[k] - 1.5 * a[k]) <= 0.1 * src.items.length, `${k}: ${b[k]} vs ${1.5 * a[k]}`);
  for (const k of Object.keys(Food.MICROS)) assert.ok(Math.abs(copy.micro[k] - 1.5 * src.micro[k]) < 1e-3, k);
  assert.match(copy.items[1].menge, /^1½ × /);
  // Original bleibt unverändert, Portion 1 kopiert 1:1
  assert.equal(Food.mealTotals(src).kcal, a.kcal);
  const same = Food.copyMeal(src, { date: '2026-12-03', time: '12:00', portion: 1 });
  for (const k of NUTS) assert.equal(Food.mealTotals(same)[k], a[k], k);
  assert.equal(same.items[0].menge, src.items[0].menge);
  assert.equal(same.type, 'mittagessen'); // Art nach der Uhrzeit der Kopie
  // ½ Portion und danach Menge ändern rechnet weiter richtig (Werte pro 100 g)
  const half = Food.copyMeal(src, { date: '2026-12-03', time: '08:00', portion: 0.5 });
  assert.equal(Food.mealTotals(half).kcal, Math.round(a.kcal * 0.5 * 10) / 10);
  const back = Food.scaleItem(half, 1, 200);
  assert.equal(back.items[1].kcal, 126);
  // Getränke und Snacks behalten ihre Art
  const cap = Food.mealFromAnalysis(analysis('Cappuccino', [item({ kcal: 90, koffein_mg: 80, getraenk_ml: 200 })], { mahlzeit: 'getraenk' }), { date: '2026-12-02', time: '08:00' });
  assert.equal(Food.copyMeal(cap, { date: '2026-12-03', time: '15:00' }).type, 'getraenk');
});

test('P16: Häufig – Favoriten zuerst, dann wie oft; Wasser zählt nicht; „Wie gestern“', () => {
  const mk = (title, date, time, kcal = 300, extra = {}) => ({ ...Food.mealFromAnalysis(analysis(title, [item({ kcal })], { mahlzeit: Food.guessType(time) }), { date, time }), ...extra });
  const food = [
    mk('Müsli', '2026-11-30', '07:30'),
    mk('müsli ', '2026-12-01', '07:35'),
    mk('Müsli', '2026-12-02', '07:40', 350),
    mk('Bowl', '2026-11-30', '12:30'),
    mk('Bowl', '2026-12-01', '12:30'),
    mk('Pizza', '2026-11-29', '19:30'),
    mk('Lachs', '2026-11-28', '19:00', 500, { fav: true }),
    Food.addWater([], { date: '2026-12-01', time: '10:00', ml: 500 }),
    Food.addWater([], { date: '2026-12-02', time: '10:00', ml: 500 }),
  ];
  const f = Food.frequentMeals(food);
  assert.deepEqual(f.map((x) => x.key), ['lachs', 'müsli', 'bowl']); // Pizza nur 1×, Wasser nie
  assert.equal(f[0].fav, true);
  assert.equal(f[1].n, 3);
  assert.equal(f[1].meal.date, '2026-12-02'); // neueste Fassung ist die Vorlage
  assert.equal(Food.frequentMeals(food, { limit: 2 }).length, 2);
  // Stern: an für diesen Titel, aus für alle mit dem Titel
  const bowl = food.find((m) => m.title === 'Bowl');
  assert.equal(Food.isFav(food, bowl), false);
  const on = Food.toggleFav(food, bowl);
  assert.equal(on.length, 1);
  assert.equal(on[0].fav, true);
  const food2 = food.map((m) => (m.id === on[0].id ? on[0] : m));
  assert.equal(Food.isFav(food2, food2.find((m) => m.title === 'Bowl' && m.id !== on[0].id)), true);
  assert.deepEqual(Food.frequentMeals(food2).slice(0, 2).map((x) => x.key).sort(), ['bowl', 'lachs']);
  const off = Food.toggleFav(food2, bowl);
  assert.ok(off.every((m) => m.fav === false));
  // Kopien behalten den Favoriten (Original darf gelöscht werden)
  const lachs = food.find((m) => m.title === 'Lachs');
  assert.equal(Food.copyMeal(lachs, { date: '2026-12-03', time: '19:00' }).fav, true);
  // „Wie gestern“: Mahlzeiten dieser Art vom Vortag, ohne Wasser
  assert.deepEqual(Food.sameAsYesterday(food, '2026-12-03', 'fruehstueck').map((m) => m.title), ['Müsli']);
  assert.deepEqual(Food.sameAsYesterday(food, '2026-12-03', 'getraenk'), []);
  assert.deepEqual(Food.sameAsYesterday(food, '2026-12-02', 'mittagessen').map((m) => m.title), ['Bowl']);
});

test('P16: Wasser-Knöpfe – ein Getränk ohne Nährwerte je Tag, zählt nicht als Mahlzeit', () => {
  const w1 = Food.addWater([], { date: '2026-12-03', time: '09:00', ml: 250 });
  assert.equal(w1.type, 'getraenk');
  assert.equal(w1.title, 'Wasser');
  assert.ok(Food.isWater(w1));
  const t1 = Food.mealTotals(w1);
  assert.equal(t1.h2o, 250);
  for (const k of ['kcal', 'p', 'c', 'f', 'fib', 'sug', 'salt', 'caf', 'alc']) assert.equal(t1[k], 0, k);
  assert.ok(Object.values(w1.micro).every((v) => v === 0));
  const w2 = Food.addWater([w1], { date: '2026-12-03', time: '11:00', ml: 500 });
  assert.equal(w2.id, w1.id); // gleicher Eintrag, Menge addiert
  assert.equal(w2.time, '09:00');
  assert.equal(Food.mealTotals(w2).h2o, 750);
  assert.equal(w2.items[0].menge, '750 ml');
  const other = Food.addWater([w2], { date: '2026-12-04', time: '08:00', ml: 250 });
  assert.notEqual(other.id, w1.id);
  // Wasser macht keinen Tag „vollständig“ und zählt im Tagesbilanz-Check als Getrunkenes
  const lunch = Food.mealFromAnalysis(analysis('Mittag', [item({ kcal: 900, eiweiss: 40 })]), { date: '2026-12-03', time: '12:30' });
  assert.equal(Food.loggedDay([w2, lunch]), false);
  const r = Food.dayReview([lunch, w2], { plan: { ...plan, water: 1.7 }, sex: 'male', isToday: false });
  assert.ok(r.items.some((x) => x.key === 'water' && /0,8 von 1,7 L/.test(x.text)), JSON.stringify(r.items));
  // Menge ändern geht weiter (z. B. 750 → 500 ml)
  assert.equal(Food.mealTotals(Food.scaleItem(w2, 0, 500)).h2o, 500);
});

test('P16: Getränkeziel – 80 kg ohne Training 1,6–1,9 L, Schweiß und Essen zählen', () => {
  // 35 ml/kg − Essen (ohne Einträge 0,9 L) − Oxidationswasser (0,13 L je 1.000 kcal) + Schweiß
  for (const burn of [2200, 2400, 2600]) {
    const v = Food.drinkTarget({ kg: 80, burn });
    assert.ok(v >= 1.6 && v <= 1.9, `${burn} kcal → ${v} L`);
  }
  assert.ok(Food.drinkTarget({ kg: 80, burn: 2400, eatenKcal: 2400 }) >= 1.6 && Food.drinkTarget({ kg: 80, burn: 2400, eatenKcal: 2400 }) <= 1.9);
  assert.equal(Food.drinkTarget({ kg: 80, burn: 2400 }), 1.6);
  // früher: 35 ml/kg = 2,8 L als Getränkeziel – jetzt deutlich weniger
  assert.ok(Food.drinkTarget({ kg: 80, burn: 2400 }) < 2.8 - 0.8);
  // eine Stunde Training in Zone 2 (0,6 L Schweiß) und mehr Gewicht → mehr
  assert.equal(Food.drinkTarget({ kg: 80, burn: 2400, sweat: 0.6 }), 2.2);
  assert.ok(Food.drinkTarget({ kg: 95, burn: 2400 }) > Food.drinkTarget({ kg: 80, burn: 2400 }));
  // viel gegessen → mehr Wasser im Essen → weniger trinken; heute zählt Essen erst über dem Ersatzwert
  assert.ok(Food.drinkTarget({ kg: 80, burn: 2400, eatenKcal: 3500 }) < Food.drinkTarget({ kg: 80, burn: 2400 }));
  assert.equal(Food.drinkTarget({ kg: 80, burn: 2400, eatenKcal: 500, partial: true }), Food.drinkTarget({ kg: 80, burn: 2400 }));
  assert.equal(Food.drinkTarget({ kg: 0 }), null);
  assert.ok(Food.drinkTarget({ kg: 45, burn: 3000 }) >= 1); // nie unter 1 L
  // drinkGoal: mit den Einträgen des Tages (vorbei: nur vollständige Tage)
  const p = { water: 1.6, drink: { kg: 80, burn: 2400, sweat: 0 } };
  const day = [
    Food.mealFromAnalysis(analysis('A', [item({ kcal: 1500 })], { mahlzeit: 'fruehstueck' }), { date: '2026-12-02', time: '08:00' }),
    Food.mealFromAnalysis(analysis('B', [item({ kcal: 1500 })]), { date: '2026-12-02', time: '12:30' }),
  ];
  assert.equal(Food.drinkGoal(p, day), Food.drinkTarget({ kg: 80, burn: 2400, eatenKcal: 3000 }));
  assert.equal(Food.drinkGoal(p, day.slice(0, 1)), Food.drinkTarget({ kg: 80, burn: 2400 })); // unvollständig → Ersatzwert
  assert.equal(Food.drinkGoal({ water: 2.1 }, day), 2.1); // alter Plan ohne drink
});

test('P16: Lücken der Woche – Mikro-Mittel nur aus vollständigen Tagen, Lebensmittel passend zur Ernährungsform', () => {
  const low = { vitamin_c_mg: 60, vitamin_d_ug: 0.5, vitamin_b12_ug: 0.6, folat_ug: 200, eisen_mg: 5, zink_mg: 8, magnesium_mg: 250, calcium_mg: 800, kalium_mg: 3500, omega3_g: 0.02 };
  const food = [];
  for (let k = 0; k < 7; k++) {
    const date = new Date(Date.UTC(2026, 10, 26 + k)).toISOString().slice(0, 10); // 26.11. – 02.12.
    food.push(Food.mealFromAnalysis(analysis('Frühstück', [item({ kcal: 600 })], { mahlzeit: 'fruehstueck', mikro: low }), { date, time: '08:00' }));
    food.push(Food.mealFromAnalysis(analysis('Mittag', [item({ kcal: 800 })], { mikro: low }), { date, time: '12:30' }));
  }
  // ein unvollständiger Tag mit riesigen Werten darf nichts verfälschen
  food.push(Food.mealFromAnalysis(analysis('Fischöl', [item({ kcal: 50 })], { mahlzeit: 'snack', mikro: { ...low, omega3_g: 30, vitamin_d_ug: 400 } }), { date: '2026-11-25', time: '10:00' }));
  const w = Food.weekStats(food, '2026-12-02');
  assert.equal(w.logged, 7);
  assert.equal(w.microDays, 7);
  assert.equal(w.micro.vitd, 1); // 2 × 0,5 µg je Tag
  assert.equal(w.micro.o3, 0.04);
  // Rezept-Tage (keine Mikro-Schätzung) zählen nicht für die Mikros
  const recipe = { name: 'Linsencurry', pro_portion: { gramm: 400, kcal: 700, eiweiss: 30 } };
  const rf = [Food.mealFromRecipe(recipe, { date: '2026-12-03', time: '12:30' }), Food.mealFromRecipe(recipe, { date: '2026-12-03', time: '19:00' })];
  const w2 = Food.weekStats([...food, ...rf], '2026-12-03');
  assert.equal(w2.logged, 7);
  assert.equal(w2.microDays, 6);

  const g = Food.weekGaps(w, { sex: 'male', diet: 'alles' });
  assert.equal(g.ready, true);
  assert.ok(g.gaps.length >= 2 && g.gaps.length <= 3);
  assert.ok(g.gaps.every((x) => x.pct < 0.7));
  assert.deepEqual(g.gaps.map((x) => x.key), ['vitd', 'o3', 'b12']); // größte Lücke zuerst
  assert.ok(g.gaps.every((x, k) => k === 0 || g.gaps[k - 1].pct <= x.pct));
  assert.ok(g.gaps.every((x) => x.foods.length === 3));
  // Ernährungsform wird beachtet
  const animal = ['Rindfleisch', 'Lachs', 'Hering', 'Makrele', 'Eier', 'Emmentaler', 'Joghurt', 'Milch'];
  const meat = ['Rindfleisch'];
  const fish = ['Lachs', 'Hering', 'Makrele'];
  const vegan = Food.weekGaps(w, { sex: 'male', diet: 'vegan' });
  for (const x of vegan.gaps) assert.ok(x.foods.length >= 2 && x.foods.every((f) => !animal.includes(f)), `${x.key}: ${x.foods}`);
  const veg = Food.weekGaps(w, { sex: 'male', diet: 'vegetarisch' });
  for (const x of veg.gaps) assert.ok(x.foods.every((f) => !meat.includes(f) && !fish.includes(f)), `${x.key}: ${x.foods}`);
  assert.ok(veg.gaps.find((x) => x.key === 'vitd').foods.includes('Eier'));
  const pesc = Food.weekGaps(w, { sex: 'male', diet: 'pescetarisch' });
  for (const x of pesc.gaps) assert.ok(x.foods.every((f) => !meat.includes(f)), `${x.key}: ${x.foods}`);
  assert.ok(pesc.gaps.find((x) => x.key === 'o3').foods.includes('Hering'));
  // für jede Ernährungsform und jeden Nährstoff gibt es mindestens zwei passende Lebensmittel
  for (const diet of ['alles', 'pescetarisch', 'vegetarisch', 'vegan']) for (const k of Object.keys(Food.MICROS)) assert.ok(Food.gapFoods(k, diet).length >= 2, `${diet}/${k}`);
  // Frauen: höherer Eisenbedarf (16 mg) → Eisen wird zur Lücke
  assert.ok(Food.weekGaps(w, { sex: 'female', limit: 10 }).gaps.some((x) => x.key === 'fe'));
  assert.ok(!Food.weekGaps(w, { sex: 'male', limit: 10 }).gaps.some((x) => x.key === 'fe'));
  // zu wenige Tage: noch keine Lücken
  const few = Food.weekStats(food.filter((m) => m.date >= '2026-12-01'), '2026-12-02');
  assert.equal(Food.weekGaps(few, { sex: 'male' }).ready, false);
  // Coach-Block und Rezepte bekommen die Lücken
  const line = Food.gapsLine(g);
  assert.match(line, /Lücken diese Woche/);
  assert.match(line, /Vitamin D \d+ %/);
  const block = Food.foodBlock(food, '2026-12-02', plan, { sex: 'male', diet: 'vegan' });
  assert.match(block, /Lücken diese Woche/);
  assert.doesNotMatch(block.split('Lücken diese Woche')[1], /Lachs|Hering|Eier|Rindfleisch/);
});

test('P16-Review: Häufig nimmt die ganze Portion als Vorlage – ½ wird beim nächsten Mal nicht zu ¼', () => {
  const src = Food.mealFromAnalysis(analysis('Porridge', [item({ name: 'Hafer', gramm: 80, kcal: 300 })], { mahlzeit: 'fruehstueck' }), { date: '2026-12-01', time: '07:30', id: 'p1' });
  const half = Food.copyMeal(src, { date: '2026-12-02', time: '07:40', portion: 0.5 });
  const f = Food.frequentMeals([src, half]);
  assert.equal(f.length, 1);
  assert.equal(f[0].n, 2);
  assert.equal(f[0].meal.id, 'p1'); // ½-Kopie ist neuer, aber die ganze Portion bleibt Vorlage
  assert.equal(Food.mealTotals(f[0].meal).kcal, 300);
  // eine neuere ganze Kopie wird Vorlage
  const whole = Food.copyMeal(src, { date: '2026-12-03', time: '07:35', portion: 1 });
  assert.equal(Food.frequentMeals([src, half, whole])[0].meal.id, whole.id);
  // nur Teil-Portionen da: dann die neueste davon
  const big = Food.copyMeal(src, { date: '2026-12-03', time: '07:35', portion: 1.5 });
  assert.equal(Food.frequentMeals([half, big])[0].meal.id, big.id);
});

test('P16-Review: laufender Tag zählt nicht in die Wochen-Lücken; Wasser zählt nicht als Mahlzeit', () => {
  // je Mahlzeit gut 40 % des Bedarfs → vollständige Tage ~ 85 %, mit dem halben heutigen Tag ~ 64 %
  const rich = { vitamin_c_mg: 47, vitamin_d_ug: 8.5, vitamin_b12_ug: 1.7, folat_ug: 128, eisen_mg: 6, zink_mg: 6, magnesium_mg: 150, calcium_mg: 425, kalium_mg: 1700, omega3_g: 0.11 };
  const food = [];
  for (const date of ['2026-11-30', '2026-12-01', '2026-12-02']) {
    food.push(Food.mealFromAnalysis(analysis('A', [item({ kcal: 700 })], { mahlzeit: 'fruehstueck', mikro: rich }), { date, time: '08:00' }));
    food.push(Food.mealFromAnalysis(analysis('B', [item({ kcal: 900 })], { mikro: rich }), { date, time: '12:30' }));
  }
  // heute mittags: zwei Mahlzeiten, aber kaum Mikros – der Tag ist noch nicht vorbei
  const empty = Object.fromEntries(Object.keys(rich).map((k) => [k, 0.01]));
  food.push(Food.mealFromAnalysis(analysis('C', [item({ kcal: 500 })], { mahlzeit: 'fruehstueck', mikro: empty }), { date: '2026-12-03', time: '08:00' }));
  food.push(Food.mealFromAnalysis(analysis('D', [item({ kcal: 500 })], { mikro: empty }), { date: '2026-12-03', time: '12:30' }));
  const all = Food.weekStats(food, '2026-12-03');
  assert.equal(all.microDays, 4);
  const open = Food.weekStats(food, '2026-12-03', undefined, { openDay: '2026-12-03' });
  assert.equal(open.logged, 4); // Kalorien-Schnitt wie bisher
  assert.equal(open.microDays, 3);
  assert.equal(Food.weekGaps(open, { sex: 'male' }).gaps.length, 0);
  assert.ok(Food.weekGaps(all, { sex: 'male' }).gaps.length > 0); // ohne openDay zöge der halbe Tag die Werte runter
  assert.doesNotMatch(Food.foodBlock(food, '2026-12-03', plan, { sex: 'male', openDay: '2026-12-03' }), /Lücken diese Woche/);
  // zwei Mahlzeiten + Wasser: keine „Mikronährstoffe knapp“-Meldung (dafür braucht es 3 Mahlzeiten)
  const day = [...food.filter((m) => m.date === '2026-12-03'), Food.addWater([], { date: '2026-12-03', time: '10:00', ml: 500 })];
  const r = Food.dayReview(day, { plan, sex: 'male', isToday: false });
  assert.ok(!r.items.some((x) => x.key === 'micro'));
});

// ------------------------------------------------------------------ P22: dasselbe Verfahren wie bei den Einflüssen

test('P22: Koffein-Warnung nach Restkoffein zur Schlafenszeit (über 30 mg), nicht nach einer festen Uhrzeit', () => {
  const d = '2026-11-21';
  const cup = (time, mg) => Food.mealFromAnalysis(analysis('Kaffee', [item({ kcal: 5, koffein_mg: mg, getraenk_ml: 200 })], { mahlzeit: 'getraenk' }), { date: d, time });
  const meals = (cups) => [
    Food.mealFromAnalysis(analysis('Mittag', [item({ kcal: 800, eiweiss: 40 })]), { date: d, time: '12:30' }),
    ...cups,
  ];
  const p = { ...plan, bedMin: 23 * 60, caffeineCut: '14:15' };
  const keys = (cups) => Food.dayReview(meals(cups), { plan: p, isToday: false }).items.map((x) => `${x.tone}:${x.key}`);
  // 90 mg um 16 Uhr: zur Schlafenszeit 23 Uhr noch 34 mg → Warnung mit mg
  const r = Food.dayReview(meals([cup('16:00', 90)]), { plan: p, isToday: false });
  const w = r.items.find((x) => x.key === 'caffeine');
  assert.ok(w && w.tone === 'warn');
  assert.match(w.text, /zur Schlafenszeit \(23:00\) sind noch etwa 34 mg aktiv/);
  // kleiner Espresso (40 mg) um 16 Uhr: nur 15 mg → keine Warnung, obwohl nach „Kaffee bis“
  assert.ok(!keys([cup('16:00', 40)]).includes('warn:caffeine'));
  // zwei Tassen am Vormittag und Mittag addieren sich: 100 mg 08:00 + 100 mg 14:00 → 39 mg
  assert.ok(keys([cup('08:00', 100), cup('14:00', 100)]).includes('warn:caffeine'));
  assert.ok(!keys([cup('08:00', 100)]).includes('warn:caffeine'));
  // ohne Schlafenszeit im Plan: aus „Kaffee bis“ + Vorlauf einer Tasse
  const old = Food.dayReview(meals([cup('16:00', 90)]), { plan, isToday: false });
  assert.ok(old.items.some((x) => x.key === 'caffeine'));
});

test('P22: Essen-Einflüsse aus einem Modell mit Störfaktoren – belastbar oder Tendenz', () => {
  // Späte Mahlzeit an jedem zweiten Abend senkt die HRV um 18 %; Alkohol nie → keine Gruppe
  const food = [];
  const days = [];
  for (let k = 0; k < 60; k++) {
    const date = new Date(Date.UTC(2026, 8, 1 + k)).toISOString().slice(0, 10);
    const late = k % 2 === 0;
    const after = k % 2 === 1;
    const noise = ((k * 7) % 5) - 2;
    days.push({ date, recovery: (after ? 52 : 70) + noise, hrv: (after ? 45 : 55) + noise / 2, perf: 80 + noise, strain: 8 + (k % 3), sleepMin: 420 + 10 * noise, sleep: { bed: -60 + 5 * noise } });
    food.push(Food.mealFromAnalysis(analysis('Mittag', [item({ kcal: 900, eiweiss: 40 })]), { date, time: '12:30' }));
    food.push(Food.mealFromAnalysis(analysis('Abend', [item({ kcal: 900, eiweiss: 40 })], { mahlzeit: 'abendessen' }), { date, time: late ? '22:00' : '18:00' }));
  }
  const fx = Food.foodEffects(food, days, () => plan);
  const late = fx.factors.find((x) => x.key === 'late');
  assert.ok(late.ready && late.status === 'belastbar' && late.solid, JSON.stringify(late));
  assert.ok(late.rec <= -14 && late.rec >= -22, String(late.rec));
  assert.ok(late.hrv <= -14 && late.hrv >= -22, String(late.hrv));
  assert.ok(late.lo <= late.rec && late.rec <= late.hi);
  const alc = fx.factors.find((x) => x.key === 'alcohol');
  assert.equal(alc.ready, false);
  assert.equal(alc.status, undefined);
  // gemerkt: gleiche Liste, gleiche Tage → dasselbe Ergebnis
  const planFor = () => plan;
  assert.equal(Food.foodEffects(food, days, planFor), Food.foodEffects(food, days, planFor));
});
