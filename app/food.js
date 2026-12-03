// Essens-Tracker: Mahlzeiten (vom Foto oder Text, geschätzt von Claude), Tagesbilanz gegen die Ziele aus
// engine.nutritionPlan, Nährstoffe, Tipps, Wochen-Trends und der Zusammenhang mit Schlaf und Recovery.
// Reines Modul ohne DOM – läuft im Browser und in den Node-Tests (tests/food.test.mjs).
//
// Richtwerte: DGE-Referenzwerte für Erwachsene (Vitamine, Mineralstoffe, Ballaststoffe ≥ 30 g, Salz ≤ 6 g),
// WHO (freie Zucker < 10 % der Energie), EFSA (EPA+DHA 250 mg), 400 g+ Obst & Gemüse („5 am Tag“).
// Werte vom Foto sind Schätzungen – Puls zeigt sie als solche.

import { CAF, CONTROLS, caffeineLead, clockMin, controlValues, describe, fitDesign, medianBed, restCaffeine, windowFrom } from './einfluss.js';

/** Mahlzeit-Arten in Tagesreihenfolge. */
export const MEAL_TYPES = {
  fruehstueck: 'Frühstück',
  mittagessen: 'Mittagessen',
  abendessen: 'Abendessen',
  snack: 'Snack',
  getraenk: 'Getränk',
};
const TYPE_ORDER = ['fruehstueck', 'mittagessen', 'snack', 'abendessen', 'getraenk'];

/** Nährwerte je Lebensmittel (Kurzname → Bezeichnung, Einheit). */
export const NUTRIENTS = {
  kcal: ['Kalorien', 'kcal'],
  p: ['Eiweiß', 'g'],
  c: ['Kohlenhydrate', 'g'],
  f: ['Fett', 'g'],
  fib: ['Ballaststoffe', 'g'],
  sug: ['Zucker', 'g'],
  sat: ['Gesättigte Fette', 'g'],
  salt: ['Salz', 'g'],
  alc: ['Alkohol', 'g'],
  caf: ['Koffein', 'mg'],
  veg: ['Obst & Gemüse', 'g'],
  h2o: ['Getränke', 'ml'],
};
const ITEM_KEYS = Object.keys(NUTRIENTS);

/** Vitamine und Mineralstoffe: Bezeichnung, Einheit, Tages-Richtwert (Mann, Frau). */
export const MICROS = {
  vitc: ['Vitamin C', 'mg', 110, 95],
  vitd: ['Vitamin D', 'µg', 20, 20],
  b12: ['Vitamin B12', 'µg', 4, 4],
  fol: ['Folat', 'µg', 300, 300],
  fe: ['Eisen', 'mg', 11, 16],
  zn: ['Zink', 'mg', 14, 8],
  mg: ['Magnesium', 'mg', 350, 300],
  ca: ['Calcium', 'mg', 1000, 1000],
  k: ['Kalium', 'mg', 4000, 4000],
  o3: ['Omega-3 (EPA+DHA)', 'g', 0.25, 0.25],
};
export const microRef = (key, sex) => MICROS[key][sex === 'female' ? 3 : 2];

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const num = (v, max = 1e5) => (isNum(Number(v)) && Number(v) > 0 ? Math.min(Number(v), max) : 0);
const r1 = (v) => Math.round(v * 10) / 10;
const sum = (arr, f) => arr.reduce((s, x) => s + (f(x) || 0), 0);
const mean = (a) => (a.length ? a.reduce((s, x) => s + x, 0) / a.length : null);
export const toMin = (hhmm) => {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(hhmm || ''));
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
};
/** Uhrzeit als Abend-Minuten: vor 04:00 zählt als nach Mitternacht (+1440) – für Grenzen wie „Essen bis 00:30“. */
const eveningMin = (hhmm) => {
  const m = toMin(hhmm);
  return m != null && m < 4 * 60 ? m + 1440 : m;
};
/** Minuten als Uhrzeit (über Mitternacht hinweg). */
const clock = (min) => {
  const m = ((Math.round(min) % 1440) + 1440) % 1440;
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
};
/** Schlafenszeit des Plans (Abend-Minuten): plan.bedMin, sonst aus „Kaffee bis“ + Vorlauf einer Tasse. */
const planBed = (plan) => {
  let b = isNum(plan?.bedMin) ? plan.bedMin : null;
  if (b == null) {
    const cut = toMin(plan?.caffeineCut);
    if (cut == null) return null;
    b = cut + caffeineLead(isNum(plan?.cafDose) ? plan.cafDose : CAF.cup);
  }
  b = ((b % 1440) + 1440) % 1440;
  return b < 12 * 60 ? b + 1440 : b; // nach Mitternacht: Abend-Uhr
};
const fmtG = (v) => (v >= 100 ? String(Math.round(v)) : String(r1(v)).replace('.', ','));
const addDays = (iso, n) => {
  const d = new Date(iso + 'T12:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};

// ------------------------------------------------------------------ Analyse von Claude übernehmen

/** Antwort der Foto-/Text-Analyse (deutsche Schlüssel aus dem JSON-Schema) → Mahlzeit im Puls-Format. */
export function mealFromAnalysis(a, { id, date, time, src = 'foto', note = '', model = '' } = {}) {
  const items = (Array.isArray(a?.lebensmittel) ? a.lebensmittel : []).slice(0, 30).map((x) => ({
    name: String(x?.name || 'Lebensmittel').slice(0, 80),
    menge: String(x?.menge || '').slice(0, 60),
    g: num(x?.gramm, 5000),
    kcal: num(x?.kcal, 5000),
    p: num(x?.eiweiss, 500),
    c: num(x?.kohlenhydrate, 1000),
    f: num(x?.fett, 500),
    fib: num(x?.ballaststoffe, 200),
    sug: num(x?.zucker, 500),
    sat: num(x?.gesaettigte_fette, 300),
    salt: num(x?.salz, 50),
    alc: num(x?.alkohol, 300),
    caf: num(x?.koffein_mg, 2000),
    veg: num(x?.obst_gemuese_gramm, 3000),
    h2o: num(x?.getraenk_ml, 5000),
    proc: ['frisch', 'verarbeitet', 'hochverarbeitet'].includes(x?.verarbeitung) ? x.verarbeitung : 'verarbeitet',
    // Woher die Nährwerte stammen: Etikett auf dem Foto, Lebensmitteltabelle (Claude) – später ggf. Open Food Facts
    src: x?.quelle === 'etikett' ? 'etikett' : 'tabelle',
    code: /^\d{8,14}$/.test(String(x?.barcode || '').replace(/\D/g, '')) ? String(x.barcode).replace(/\D/g, '') : '',
  }));
  const m = a?.mikro || {};
  const micro = {
    vitc: num(m.vitamin_c_mg, 5000),
    vitd: num(m.vitamin_d_ug, 500),
    b12: num(m.vitamin_b12_ug, 500),
    fol: num(m.folat_ug, 5000),
    fe: num(m.eisen_mg, 200),
    zn: num(m.zink_mg, 200),
    mg: num(m.magnesium_mg, 3000),
    ca: num(m.calcium_mg, 5000),
    k: num(m.kalium_mg, 20000),
    o3: num(m.omega3_g, 50),
  };
  return {
    id: id || newId(),
    date,
    time,
    type: MEAL_TYPES[a?.mahlzeit] ? a.mahlzeit : guessType(time),
    title: String(a?.titel || items.map((x) => x.name).join(', ') || 'Mahlzeit').slice(0, 90),
    items,
    micro,
    conf: ['hoch', 'mittel', 'niedrig'].includes(a?.sicherheit) ? a.sicherheit : 'mittel',
    ask: String(a?.rueckfrage || '').slice(0, 200),
    // Antworten zum Antippen (fehlen sie, bleibt nur das Textfeld)
    askOpts: a?.rueckfrage && Array.isArray(a?.antworten) ? [...new Set(a.antworten.map((x) => String(x ?? '').trim().slice(0, 40)).filter(Boolean))].slice(0, 3) : [],
    fazit: String(a?.fazit || '').slice(0, 300),
    tipp: String(a?.tipp || '').slice(0, 300),
    src,
    note: String(note || '').slice(0, 500),
    model,
    at: Date.now(),
  };
}

/** Herkunft der Nährwerte eines Lebensmittels (für die Anzeige). */
export const SOURCES = {
  etikett: 'Nährwerttabelle vom Foto',
  off: 'Open Food Facts (Barcode)',
  tabelle: 'Lebensmitteltabelle (BLS/USDA-Werte)',
  rezept: 'Rezept',
  eigen: 'Von dir eingetragen',
};

/**
 * Produkt aus Open Food Facts übernehmen: Nährwerte je 100 g × gegessene Menge (exakte Herstellerangaben).
 * Koffein, Obst & Gemüse und Getränkemenge bleiben von Claude; ohne Energieangabe bleibt alles, wie es war.
 */
export function applyProduct(item, product) {
  const n = product?.nutriments || {};
  const per = (k) => (isNum(Number(n[`${k}_100g`])) ? Number(n[`${k}_100g`]) : null);
  const kcal100 = per('energy-kcal') ?? (per('energy') != null ? per('energy') / 4.184 : null);
  if (kcal100 == null || !(item.g > 0)) return item;
  const k = item.g / 100;
  const val = (key, fallback) => (per(key) != null ? r1(per(key) * k) : fallback);
  const name = [product.brands?.split(',')[0]?.trim(), product.product_name].filter(Boolean).join(' ');
  const rest = { ...item };
  delete rest.per100; // neue Nährwerte: alte Werte pro 100 g gelten nicht mehr
  return {
    ...rest,
    name: name ? name.slice(0, 80) : item.name,
    kcal: Math.round(kcal100 * k),
    p: val('proteins', item.p),
    c: val('carbohydrates', item.c),
    sug: val('sugars', item.sug),
    f: val('fat', item.f),
    sat: val('saturated-fat', item.sat),
    fib: val('fiber', item.fib),
    salt: val('salt', item.salt),
    src: 'off',
  };
}

/**
 * Nachgeholtes zu einer Mahlzeit hinzufügen („Nachschlag Nudeln“, „noch ein Dessert“): Lebensmittel anhängen,
 * Mikronährstoffe addieren, Tipp aktualisieren.
 */
export function mergeAddon(meal, addon) {
  const micro = Object.fromEntries(Object.keys(MICROS).map((k) => [k, r1((meal.micro?.[k] || 0) + (addon.micro?.[k] || 0))]));
  return {
    ...meal,
    items: [...meal.items, ...addon.items.map((x) => ({ ...x, add: true }))],
    micro,
    tipp: addon.tipp || meal.tipp,
    note: [meal.note, addon.note].filter(Boolean).join(' · ').slice(0, 500),
    at: Date.now(),
  };
}

/** Gekochtes Rezept als Mahlzeit eintragen (Nährwerte pro Portion × gegessene Portionen). */
export function mealFromRecipe(recipe, { date, time, portions = 1 } = {}) {
  const pp = recipe?.pro_portion || {};
  const k = Math.max(0.25, Math.min(6, Number(portions) || 1));
  const item = {
    name: String(recipe?.name || 'Rezept').slice(0, 80),
    menge: k === 1 ? '1 Portion' : `${String(k).replace('.', ',')} Portionen`,
    g: Math.round(num(pp.gramm, 3000) * k),
    kcal: Math.round(num(pp.kcal) * k),
    p: r1(num(pp.eiweiss) * k),
    c: r1(num(pp.kohlenhydrate) * k),
    f: r1(num(pp.fett) * k),
    fib: r1(num(pp.ballaststoffe) * k),
    sug: r1(num(pp.zucker) * k),
    sat: r1(num(pp.gesaettigte_fette) * k),
    salt: r1(num(pp.salz) * k),
    alc: 0,
    caf: 0,
    veg: Math.round(num(pp.obst_gemuese_gramm) * k),
    h2o: 0,
    proc: 'frisch',
    src: 'rezept',
    code: '',
  };
  return {
    id: newId(),
    date,
    time,
    type: guessType(time),
    title: item.name,
    items: [item],
    micro: Object.fromEntries(Object.keys(MICROS).map((key) => [key, 0])),
    conf: 'hoch',
    ask: '',
    fazit: String(recipe?.kurz || '').slice(0, 300),
    tipp: '',
    src: 'rezept',
    note: '',
    model: '',
    at: Date.now(),
  };
}

export const newId = () => `m${Date.now().toString(36)}${Math.floor(Math.random() * 1e6).toString(36)}`;

// ------------------------------------------------------------------ Schnell eintragen (ohne Claude, offline)

/** Portionen zum Antippen beim Kopieren. */
export const PORTIONS = [0.5, 1, 1.5];
const PORTION_TEXT = { 0.5: '½', 1: '1', 1.5: '1½' };
export const portionText = (p) => PORTION_TEXT[p] || String(p).replace('.', ',');

/** Wasser-Eintrag (Knöpfe +250/+500 ml) – ein Eintrag je Tag, ohne Nährwerte. */
export const isWater = (m) => m?.src === 'wasser';
/** Gleiche Mahlzeit = gleicher Titel (ohne Groß/Klein und doppelte Leerzeichen). */
export const mealKey = (m) => String(m?.title || '').trim().toLowerCase().replace(/\s+/g, ' ');

/**
 * Mahlzeit kopieren (Häufig, Favorit, „Wie gestern“): neue ID, neues Datum/Uhrzeit, alle Nährwerte und Mikros
 * × Portion. Werte pro 100 g bleiben, damit „Menge ändern“ weiter stimmt. Kein Foto, keine Rückfrage.
 */
export function copyMeal(meal, { date, time, portion = 1, id } = {}) {
  const k = clamp(Number(portion) || 1, 0.25, 4);
  const items = (meal?.items || []).map((x) => {
    const out = { ...x };
    delete out.add; // „+ Nachschlag“ gilt nur in der Vorlage
    for (const key of [...ITEM_KEYS, 'g']) out[key] = r1((x[key] || 0) * k);
    if (k !== 1) out.menge = x.menge ? `${portionText(k)} × ${x.menge}`.slice(0, 60) : `${Math.round(out.g)} g`;
    return out;
  });
  const micro = Object.fromEntries(Object.keys(MICROS).map((key) => [key, r4((meal?.micro?.[key] || 0) * k)]));
  const keepType = ['getraenk', 'snack'].includes(meal?.type);
  const out = {
    ...meal,
    id: id || newId(),
    date,
    time,
    type: keepType ? meal.type : guessType(time),
    items,
    micro,
    ask: '',
    askOpts: [],
    tipp: '',
    src: 'kopie',
    copyOf: meal?.copyOf || meal?.id || null,
    portion: k,
    at: Date.now(),
  };
  delete out.photo;
  return out;
}

/**
 * Die häufigsten Mahlzeiten (nach Titel) für die Leiste „Häufig“: Favoriten zuerst, dann wie oft, dann wie neu.
 * Mit Favorit oder mindestens ``min`` Einträgen. Vorlage ist der neueste Eintrag in ganzer Portion – eine ½- oder
 * 1½-Kopie nur, wenn es keine andere gibt (sonst würde aus ½ beim nächsten Mal ¼). Wasser zählt nicht.
 */
export function frequentMeals(food, { limit = 8, min = 2 } = {}) {
  const groups = new Map();
  const stamp = (x) => `${x.date || ''} ${x.time || ''} ${String(x.at || 0).padStart(15, '0')}`;
  const whole = (x) => x.portion == null || x.portion === 1;
  for (const m of food || []) {
    if (!m || isWater(m) || !m.items?.length) continue;
    const key = mealKey(m);
    if (!key) continue;
    const g = groups.get(key) || { key, n: 0, fav: false, meal: null };
    g.n += 1;
    if (m.fav) g.fav = true;
    const better = !g.meal || (whole(m) !== whole(g.meal) ? whole(m) : stamp(m) > stamp(g.meal));
    if (better) g.meal = m;
    groups.set(key, g);
  }
  return [...groups.values()]
    .filter((g) => g.fav || g.n >= min)
    .sort((a, b) => Number(b.fav) - Number(a.fav) || b.n - a.n || (`${b.meal.date} ${b.meal.time}` > `${a.meal.date} ${a.meal.time}` ? 1 : -1))
    .slice(0, limit);
}

/** Ist diese Mahlzeit (über ihren Titel) ein Favorit? */
export const isFav = (food, meal) => (food || []).some((m) => m.fav && mealKey(m) === mealKey(meal));

/**
 * Stern im Mahlzeit-Blatt: Favorit an (diese Mahlzeit merkt ihn sich) oder aus (alle mit diesem Titel).
 * Ergebnis: die geänderten Mahlzeiten zum Speichern.
 */
export function toggleFav(food, meal) {
  if (isFav(food, meal)) return (food || []).filter((m) => m.fav && mealKey(m) === mealKey(meal)).map((m) => ({ ...m, fav: false }));
  return [{ ...meal, fav: true }];
}

/** „Wie gestern“: die Mahlzeiten dieser Art vom Vortag (ohne Wasser). */
export function sameAsYesterday(food, date, type) {
  return mealsOn(food, addDays(date, -1)).filter((m) => m.type === type && !isWater(m) && m.items?.length);
}

/**
 * Wasser antippen: zum Wasser-Eintrag des Tages addieren (oder einen anlegen). Getränk ohne Nährwerte –
 * nur die Menge zählt fürs Trinkziel.
 */
export function addWater(food, { date, time, ml }) {
  const add = Math.round(num(ml, 5000));
  const old = (food || []).find((m) => m.date === date && isWater(m));
  const total = Math.max(0, Math.round((old ? mealTotals(old).h2o : 0) + add));
  const it = { ...Object.fromEntries(ITEM_KEYS.map((k) => [k, 0])), name: 'Wasser', menge: `${total} ml`, g: total, h2o: total, proc: 'frisch', src: 'eigen', code: '' };
  return {
    ...(old || {}),
    id: old?.id || newId(),
    date,
    time: old?.time || time,
    type: 'getraenk',
    title: 'Wasser',
    items: [it],
    micro: Object.fromEntries(Object.keys(MICROS).map((k) => [k, 0])),
    conf: '', // nicht geschätzt – von dir angetippt
    ask: '',
    askOpts: [],
    fazit: '',
    tipp: '',
    src: 'wasser',
    note: '',
    model: '',
    at: Date.now(),
  };
}

/**
 * Getränkeziel in Litern (nur was du trinkst, nicht das Wasser im Essen):
 * Gesamtwasser 35 ml/kg − Wasser aus dem Essen (0,33 L je 1.000 kcal gegessen; ohne Einträge 0,9 L)
 * − Oxidationswasser (0,13 L je 1.000 kcal Umsatz) + Schweiß (0,5–1,0 L je Trainingsstunde, siehe engine).
 * ``partial`` (heute, Tag läuft noch): Essen zählt erst, wenn es mehr Wasser bringt als der Ersatzwert.
 */
export function drinkTarget({ kg, burn = 0, sweat = 0, eatenKcal = null, partial = false } = {}) {
  if (!(Number(kg) > 0)) return null;
  const fromFood = Number(eatenKcal) > 0 ? (0.33 * eatenKcal) / 1000 : null;
  const food = fromFood == null ? 0.9 : partial ? Math.max(0.9, fromFood) : fromFood;
  const ox = (0.13 * Math.max(0, Number(burn) || 0)) / 1000;
  return Math.round(Math.max(1, 0.035 * kg - food - ox + Math.max(0, Number(sweat) || 0)) * 10) / 10;
}

/** Getränkeziel eines Tages mit dem, was eingetragen ist (heute: Prognose; vorbei: nur vollständige Tage). */
export function drinkGoal(plan, meals, { isToday = false } = {}) {
  if (!plan?.drink) return plan?.water ?? null;
  const t = dayTotals(meals || []);
  const eatenKcal = isToday ? t.kcal : loggedDay(meals || []) ? t.kcal : null;
  return drinkTarget({ ...plan.drink, eatenKcal, partial: isToday });
}

/** Mahlzeit-Art nach Uhrzeit, wenn Claude keine nennt. */
export function guessType(time) {
  const t = toMin(time) ?? 12 * 60;
  return t < 10.5 * 60 ? 'fruehstueck' : t < 14.5 * 60 ? 'mittagessen' : t < 17.5 * 60 ? 'snack' : 'abendessen';
}

const r4 = (v) => Math.round(v * 1e4) / 1e4;

/** Nährwerte pro 100 g eines Lebensmittels (gespeichert oder aus Menge und Werten), ohne Menge: null. */
function per100Of(it) {
  if (it.per100 && typeof it.per100 === 'object') return it.per100;
  if (!(it.g > 0)) return null;
  return Object.fromEntries(ITEM_KEYS.map((key) => [key, r4(((it[key] || 0) * 100) / it.g)]));
}

/**
 * Menge eines Lebensmittels ändern: alle Nährwerte (und die Mikros der Mahlzeit anteilig) skalieren.
 * Gerechnet wird immer von den Werten pro 100 g aus – so geht beim Hin- und Herändern nichts verloren.
 * 0 g oder ein leeres Feld werden nicht übernommen (zum Entfernen gibt es den Mülleimer).
 */
export function scaleItem(meal, idx, grams) {
  const it = meal.items[idx];
  if (!it || !isNum(grams) || grams <= 0) return meal;
  const g = Math.round(grams);
  if (g <= 0 || g === Math.round(it.g || 0)) return meal;
  const per100 = per100Of(it);
  const before = mealTotals(meal).kcal;
  const items = meal.items.map((x, j) => {
    if (j !== idx) return x;
    // Ohne bisherige Menge (0 g) gibt es keinen Bezug: nur die Menge setzen, Nährwerte bleiben
    if (!per100) return { ...x, g, menge: `${g} g` };
    const out = { ...x, g, per100, menge: `${g} g` };
    for (const key of ITEM_KEYS) out[key] = r1(((per100[key] || 0) * g) / 100);
    return out;
  });
  return withMicroScaled({ ...meal, items }, before);
}

/** Lebensmittel entfernen (Mikros anteilig nach Kalorien). */
export function removeItem(meal, idx) {
  const before = mealTotals(meal).kcal;
  return withMicroScaled({ ...meal, items: meal.items.filter((_, j) => j !== idx) }, before);
}

function withMicroScaled(meal, kcalBefore) {
  const after = mealTotals(meal).kcal;
  const k = kcalBefore > 0 ? after / kcalBefore : 1;
  // genauer als 0,1 speichern, damit kleine Mengen hin und zurück nichts verlieren
  const micro = Object.fromEntries(Object.entries(meal.micro || {}).map(([key, v]) => [key, r4((v || 0) * k)]));
  return { ...meal, micro };
}

// ------------------------------------------------------------------ Summen

export function mealTotals(meal) {
  const out = Object.fromEntries(ITEM_KEYS.map((k) => [k, 0]));
  out.g = 0;
  out.procKcal = 0;
  for (const it of meal?.items || []) {
    for (const k of ITEM_KEYS) out[k] += it[k] || 0;
    out.g += it.g || 0;
    if (it.proc === 'hochverarbeitet') out.procKcal += it.kcal || 0;
  }
  for (const k of Object.keys(out)) out[k] = r1(out[k]);
  return out;
}

/**
 * Anteile von Eiweiß, Kohlenhydraten und Fett an den Makro-Kalorien (4/4/9 kcal pro g) in ganzen Prozent,
 * zusammen genau 100 (größter Rest bekommt die Rundung). Ohne Makros: alle 0.
 */
export function macroShares(t) {
  const kc = { p: 4 * Math.max(0, t?.p || 0), c: 4 * Math.max(0, t?.c || 0), f: 9 * Math.max(0, t?.f || 0) };
  const sum = kc.p + kc.c + kc.f;
  if (!(sum > 0)) return { p: 0, c: 0, f: 0 };
  const raw = Object.entries(kc).map(([k, v]) => [k, (100 * v) / sum]);
  const out = Object.fromEntries(raw.map(([k, v]) => [k, Math.floor(v)]));
  let rest = 100 - Object.values(out).reduce((a, b) => a + b, 0);
  for (const [k] of raw.sort((a, b) => (b[1] % 1) - (a[1] % 1))) if (rest-- > 0) out[k] += 1;
  return out;
}

export function dayTotals(meals) {
  const out = Object.fromEntries([...ITEM_KEYS, 'g', 'procKcal'].map((k) => [k, 0]));
  const micro = Object.fromEntries(Object.keys(MICROS).map((k) => [k, 0]));
  for (const m of meals || []) {
    const t = mealTotals(m);
    for (const k of Object.keys(out)) out[k] += t[k];
    for (const k of Object.keys(micro)) micro[k] += m.micro?.[k] || 0;
  }
  for (const k of Object.keys(out)) out[k] = r1(out[k]);
  for (const k of Object.keys(micro)) micro[k] = Math.round(micro[k] * 100) / 100;
  return { ...out, micro, meals: (meals || []).length };
}

/** Mahlzeiten eines Tages, nach Uhrzeit sortiert. */
export function mealsOn(food, date) {
  return (food || []).filter((m) => m.date === date).sort((a, b) => (toMin(a.time) ?? 0) - (toMin(b.time) ?? 0));
}

/** Zählt als „richtig“ eingetragener Tag (für Vergleiche): mind. 2 Mahlzeiten und 800 kcal. */
export const loggedDay = (meals) => meals.filter((m) => m.type !== 'getraenk').length >= 2 && dayTotals(meals).kcal >= 800;

// ------------------------------------------------------------------ Tagesbilanz und Tipps

/**
 * Bilanz eines Tages gegen die Ziele von Puls (engine.nutritionPlan).
 * ctx: { sex, isToday, nowMin, plan } – plan liefert kcal/Eiweiß/KH/Fett/Wasser, letzte Mahlzeit, Koffein-Grenze.
 * Ergebnis: { totals, targets, pct, score, items: [{ tone: 'good'|'warn'|'info', key, text }], micro: [...] }
 */
export function dayReview(meals, ctx = {}) {
  if (!meals?.length) return null;
  const plan = ctx.plan && !ctx.plan.missing ? ctx.plan : null;
  const t = dayTotals(meals);
  const nowMin = ctx.isToday ? (ctx.nowMin ?? 24 * 60) : 24 * 60;
  const done = !ctx.isToday || nowMin >= 20 * 60; // Tagesbilanz erst abends endgültig
  const items = [];
  const add = (tone, key, text) => items.push({ tone, key, text });
  const targets = plan ? { kcal: plan.kcal, p: plan.protein, c: plan.carbs, f: plan.fat, fib: plan.fiber || 30, h2o: Math.round((plan.water || 2.5) * 1000) } : { fib: 30 };
  const pct = (k) => (targets[k] ? t[k] / targets[k] : null);
  let score = 100;

  // Kalorien
  if (plan) {
    const diff = t.kcal - plan.kcal;
    if (done) {
      if (Math.abs(diff) <= plan.kcal * 0.1) add('good', 'kcal', `Kalorien im Ziel: ${int(t.kcal)} von ${int(plan.kcal)} kcal.`);
      else if (diff > plan.kcal * 0.15) {
        add('warn', 'kcal', `${int(diff)} kcal über deinem Ziel (${int(t.kcal)} von ${int(plan.kcal)}).`);
        score -= 15;
      } else if (diff < -plan.kcal * 0.2) {
        add('warn', 'kcal', `${int(-diff)} kcal unter deinem Ziel – ${plan.goal === 'abnehmen' ? 'ein zu großes Defizit kostet Muskeln und Erholung' : 'zu wenig für deine Belastung'}.`);
        score -= 10;
      }
    } else {
      add('info', 'kcal', `Noch ${int(Math.max(0, -diff))} kcal bis zu deinem Tagesziel von ${int(plan.kcal)}.`);
    }
  }

  // Eiweiß gesamt und verteilt
  if (plan) {
    const left = plan.protein - t.p;
    if (t.p >= plan.protein * 0.9) add('good', 'protein', `Eiweiß geschafft: ${Math.round(t.p)} von ${plan.protein} g.`);
    else if (done) {
      add('warn', 'protein', `Eiweiß: ${Math.round(t.p)} von ${plan.protein} g – ${Math.round(left)} g fehlen (z. B. 250 g Skyr ≈ 28 g).`);
      score -= 15;
    } else add('info', 'protein', `Noch ${Math.round(left)} g Eiweiß offen – z. B. 250 g Skyr (≈ 28 g) oder 150 g Hähnchen (≈ 35 g).`);
    const per = plan.perMeal || 30;
    const rich = meals.filter((m) => mealTotals(m).p >= per * 0.75).length;
    if (done && rich >= 3) add('good', 'protein-dist', `Eiweiß gut verteilt: ${rich} Mahlzeiten mit ≥ ${Math.round(per * 0.75)} g.`);
  }

  // Ballaststoffe, Obst & Gemüse
  if (done && t.fib < 20) {
    add('warn', 'fiber', `Nur ${fmtG(t.fib)} g Ballaststoffe (Ziel ≥ 30 g) – Vollkorn, Hülsenfrüchte, Gemüse.`);
    score -= 8;
  } else if (t.fib >= 30) add('good', 'fiber', `Ballaststoffe top: ${fmtG(t.fib)} g.`);
  if (done && t.veg < 250) {
    add('warn', 'veg', `Obst & Gemüse: ${Math.round(t.veg)} g – Ziel sind 400 g und mehr („5 am Tag“).`);
    score -= 8;
  } else if (t.veg >= 400) add('good', 'veg', `${Math.round(t.veg)} g Obst & Gemüse – „5 am Tag“ geschafft.`);

  // Zucker, gesättigte Fette, Salz, hochverarbeitet (nur bei relevanter Menge)
  if (t.kcal >= 600) {
    const sugPct = (t.sug * 4) / t.kcal;
    if (sugPct > 0.1) {
      add('warn', 'sugar', `Zucker: ${Math.round(t.sug)} g = ${Math.round(sugPct * 100)} % der Kalorien (WHO: unter 10 %).`);
      score -= 8;
    }
    const satPct = (t.sat * 9) / t.kcal;
    if (satPct > 0.12) {
      add('warn', 'sat', `Gesättigte Fette: ${Math.round(satPct * 100)} % der Kalorien (Ziel unter 10 %) – öfter Olivenöl, Nüsse, Fisch.`);
      score -= 5;
    }
    const procPct = t.procKcal / t.kcal;
    if (procPct > 0.4) {
      add('warn', 'processed', `${Math.round(procPct * 100)} % der Kalorien aus hochverarbeiteten Lebensmitteln – je weniger, desto besser für Sättigung und Schlaf.`);
      score -= 8;
    }
  }
  if (t.salt > 6) {
    add('warn', 'salt', `Salz: ${fmtG(t.salt)} g (DGE: höchstens 6 g).`);
    score -= 5;
  }
  if (t.alc > 0) {
    add('warn', 'alcohol', `Alkohol: ${fmtG(t.alc)} g – kostet Tiefschlaf und HRV in der Nacht danach.`);
    score -= Math.min(20, 5 + t.alc / 4);
  }

  // Timing: letzte Mahlzeit und Koffein vs. Schlafenszeit
  const food = meals.filter((m) => m.type !== 'getraenk' && mealTotals(m).kcal >= 150);
  const last = food.length ? food[food.length - 1] : null;
  // Grenze relativ zur Schlafenszeit: „bis 00:30“ liegt nach Mitternacht, nicht am Morgen
  const cut = eveningMin(plan?.lastMeal);
  if (last && cut != null && (toMin(last.time) ?? 0) > cut && (toMin(last.time) ?? 0) > 17 * 60) {
    add('warn', 'late', `Letzte Mahlzeit um ${last.time} – später als 3 Std. vor dem Schlafen (bis ${plan.lastMeal}).`);
    score -= 8;
  }
  // Restkoffein zur Schlafenszeit (Halbwertszeit 5 Std.): über 30 mg stört es den Tiefschlaf messbar
  const bed = planBed(plan);
  const cafDoses = meals.map((m) => ({ mg: mealTotals(m).caf, min: clockMin(m.time), time: m.time })).filter((x) => x.mg > 0 && x.min != null);
  const rest = bed != null && cafDoses.length ? restCaffeine(cafDoses, bed) : null;
  if (rest != null && rest > CAF.limit) {
    const lastCaf = cafDoses.reduce((a, x) => (x.min > a.min ? x : a));
    add('warn', 'caffeine', `Koffein um ${lastCaf.time} – zur Schlafenszeit (${clock(bed)}) sind noch etwa ${Math.round(rest)} mg aktiv. Über 30 mg stören den Tiefschlaf${plan.caffeineCut ? `, darum Kaffee bis ${plan.caffeineCut}` : ''}.`);
    score -= 6;
  }

  // Trinken
  if (targets.h2o && t.h2o > 0) {
    if (t.h2o >= targets.h2o * 0.9) add('good', 'water', `Getrunken: ${fmtL(t.h2o)} von ${fmtL(targets.h2o)} L.`);
    else if (done) add('info', 'water', `Getrunken (eingetragen): ${fmtL(t.h2o)} von ${fmtL(targets.h2o)} L.`);
  }

  // Mikronährstoffe: Abdeckung des Tagesbedarfs (geschätzt)
  const micro = Object.keys(MICROS).map((k) => {
    const ref = microRef(k, ctx.sex);
    return { key: k, label: MICROS[k][0], unit: MICROS[k][1], value: t.micro[k], ref, pct: ref ? t.micro[k] / ref : null };
  });
  if (done && meals.filter((m) => !isWater(m)).length >= 3) {
    const low = micro.filter((x) => x.pct != null && x.pct < 0.5).map((x) => x.label);
    if (low.length) add('info', 'micro', `Wenig ${low.slice(0, 3).join(', ')} heute (geschätzt unter 50 % des Bedarfs).`);
  }

  score = Math.max(0, Math.min(100, Math.round(score)));
  return { totals: t, targets, pct: { kcal: pct('kcal'), p: pct('p'), c: pct('c'), f: pct('f'), fib: pct('fib'), h2o: pct('h2o') }, score: done ? score : null, done, items, micro };
}

const int = (v) => Math.round(v).toLocaleString('de-DE');
const fmtL = (ml) => (Math.round(ml / 100) / 10).toFixed(1).replace('.', ',');

// ------------------------------------------------------------------ Woche und Zusammenhänge

/**
 * Letzte 7 Tage bis ``date``: Summen je Tag und Schnitt der eingetragenen Tage.
 * ``openDay``: ein Tag, der noch läuft (heute vor dem Abend) – er zählt nicht in die Mikro-Mittel (Lücken).
 */
export function weekStats(food, date, targetFor = () => null, { openDay = null } = {}) {
  const days = [];
  for (let k = 6; k >= 0; k--) {
    const d = addDays(date, -k);
    const meals = mealsOn(food, d);
    const tot = meals.length ? dayTotals(meals) : null;
    days.push({ date: d, meals: meals.length, logged: loggedDay(meals), totals: tot, target: targetFor(d) });
  }
  const logged = days.filter((x) => x.logged);
  const avg = (f) => (logged.length ? Math.round(mean(logged.map(f))) : null);
  const withTarget = logged.filter((x) => x.target?.protein);
  // Mikro-Mittel nur aus vollständigen Tagen, deren Kalorien zu ≥ 80 % Mikro-Schätzungen haben
  // (Rezepte und Wasser bringen keine – sonst sähe ein Rezept-Tag wie eine Lücke aus)
  const microDays = logged.filter((x) => x.date !== openDay && microShare(mealsOn(food, x.date)) >= 0.8);
  const micro = microDays.length ? Object.fromEntries(Object.keys(MICROS).map((k) => [k, Math.round(mean(microDays.map((x) => x.totals.micro[k] || 0)) * 100) / 100])) : null;
  return {
    days,
    logged: logged.length,
    kcal: avg((x) => x.totals.kcal),
    p: avg((x) => x.totals.p),
    fib: avg((x) => x.totals.fib),
    veg: avg((x) => x.totals.veg),
    proteinDays: withTarget.filter((x) => x.totals.p >= x.target.protein * 0.9).length,
    proteinOf: withTarget.length,
    micro,
    microDays: microDays.length,
  };
}

/** Anteil der Kalorien eines Tages aus Mahlzeiten mit Mikro-Schätzung (Claude). */
function microShare(meals) {
  const kc = sum(meals, (m) => mealTotals(m).kcal);
  if (!(kc > 0)) return 0;
  return sum(meals.filter((m) => Object.values(m.micro || {}).some((v) => v > 0)), (m) => mealTotals(m).kcal) / kc;
}

// ------------------------------------------------------------------ Nährstoff-Lücken der Woche

/** Ab so vielen vollständigen Tagen (mit Mikro-Schätzung) zeigt Puls Lücken. */
export const GAP_MIN_DAYS = 3;
/** Unter diesem Anteil vom Tagesbedarf (Wochenschnitt) gilt ein Nährstoff als Lücke. */
export const GAP_LIMIT = 0.7;

/**
 * Feste Tabelle: gute Quellen je Nährstoff (beste zuerst, Werte nach BLS/DGE).
 * Art: m = Fleisch, f = Fisch, o = Ei/Milch, v = pflanzlich (geht immer).
 */
export const GAP_FOODS = {
  vitc: [['Paprika', 'v'], ['Brokkoli', 'v'], ['Kiwi', 'v'], ['Johannisbeeren', 'v'], ['Orange', 'v']],
  vitd: [['Hering', 'f'], ['Lachs', 'f'], ['Eier', 'o'], ['Pilze (UV-belichtet)', 'v'], ['Pflanzendrink mit Vitamin D', 'v'], ['Vitamin-D-Präparat (Winter)', 'v']],
  b12: [['Rindfleisch', 'm'], ['Lachs', 'f'], ['Emmentaler', 'o'], ['Eier', 'o'], ['Pflanzendrink mit B12', 'v'], ['B12-Präparat', 'v']],
  fol: [['Spinat', 'v'], ['Linsen', 'v'], ['Kichererbsen', 'v'], ['Feldsalat', 'v'], ['Brokkoli', 'v']],
  fe: [['Rindfleisch', 'm'], ['Linsen', 'v'], ['Haferflocken', 'v'], ['Kürbiskerne', 'v'], ['Tofu', 'v']],
  zn: [['Rindfleisch', 'm'], ['Haferflocken', 'v'], ['Kürbiskerne', 'v'], ['Emmentaler', 'o'], ['Linsen', 'v']],
  mg: [['Kürbiskerne', 'v'], ['Haferflocken', 'v'], ['Mandeln', 'v'], ['Vollkornbrot', 'v'], ['Bohnen', 'v']],
  ca: [['Emmentaler', 'o'], ['Joghurt', 'o'], ['Milch', 'o'], ['Grünkohl', 'v'], ['Tofu (mit Calcium)', 'v'], ['Mineralwasser mit viel Calcium', 'v']],
  k: [['Kartoffeln', 'v'], ['weiße Bohnen', 'v'], ['Spinat', 'v'], ['Bananen', 'v'], ['Avocado', 'v']],
  o3: [['Hering', 'f'], ['Lachs', 'f'], ['Makrele', 'f'], ['Algenöl', 'v'], ['Mikroalgen-Kapseln', 'v']],
};
const DIET_ALLOWS = { alles: 'mfov', pescetarisch: 'fov', vegetarisch: 'ov', vegan: 'v' };

/** Bis zu ``n`` Lebensmittel für einen Nährstoff, passend zur Ernährungsform (DIETS in engine.js). */
export function gapFoods(key, diet = 'alles', n = 3) {
  const ok = DIET_ALLOWS[diet] || DIET_ALLOWS.alles;
  return (GAP_FOODS[key] || []).filter(([, art]) => ok.includes(art)).slice(0, n).map(([name]) => name);
}

/**
 * „Deine Lücken diese Woche“: bis zu 3 Nährstoffe, die im Wochenschnitt (nur vollständige Tage) unter 70 % des
 * Bedarfs liegen – die größte Lücke zuerst, je 3 Lebensmittel passend zur Ernährungsform.
 * Ergebnis: { ready, days, gaps: [{ key, label, pct, value, ref, unit, foods }] }.
 */
export function weekGaps(week, { sex, diet = 'alles', limit = 3 } = {}) {
  const days = week?.microDays || 0;
  if (!week?.micro || days < GAP_MIN_DAYS) return { ready: false, days, gaps: [] };
  const gaps = Object.keys(MICROS)
    .map((key) => {
      const ref = microRef(key, sex);
      const value = week.micro[key] || 0;
      return { key, label: MICROS[key][0], unit: MICROS[key][1], value, ref, pct: ref ? value / ref : 1 };
    })
    .filter((x) => x.pct < GAP_LIMIT)
    .sort((a, b) => a.pct - b.pct)
    .slice(0, limit)
    .map((x) => ({ ...x, foods: gapFoods(x.key, diet) }));
  return { ready: true, days, gaps };
}

/** Lücken als eine Zeile für Coach und Rezepte. */
export function gapsLine(g) {
  if (!g?.ready || !g.gaps.length) return '';
  return `Lücken diese Woche (Ø von ${g.days} vollständigen Tagen, geschätzt, unter 70 % des Bedarfs): ${g.gaps.map((x) => `${x.label} ${Math.round(x.pct * 100)} %${x.foods.length ? ` (z. B. ${x.foods.join(', ')})` : ''}`).join('; ')}.`;
}

/** Mindestens so viele Tage je Gruppe, bevor Puls einen Unterschied zeigt. */
export const MIN_DAYS = 14;

/** Essens-Merkmale (key, Name, Gruppe mit, Gruppe ohne). */
const FOOD_FACTORS = [
  ['late', 'Späte letzte Mahlzeit', 'spät gegessen', 'rechtzeitig'],
  ['alcohol', 'Alkohol', 'mit Alkohol', 'ohne'],
  ['protein', 'Eiweiß-Ziel erreicht', 'erreicht', 'nicht erreicht'],
  ['sugar', 'Viel Zucker (> 10 %)', 'viel Zucker', 'wenig Zucker'],
  ['veg', '400 g+ Obst & Gemüse', '400 g+', 'weniger'],
];
/** Zielgrößen der Nacht danach: HRV (primär), Recovery, Schlafleistung. */
const FOOD_TARGETS = [
  { key: 'hrv', label: 'HRV', unit: 'ms', get: (x) => x.hrv, log: true, good: 1, digits: 0 },
  { key: 'recovery', label: 'Recovery', unit: '%', get: (x) => x.recovery, good: 1, digits: 0 },
  { key: 'perf', label: 'Schlafleistung', unit: '%', get: (x) => x.perf, good: 1, digits: 0 },
];
const FX_MEMO = new WeakMap();

/**
 * Was dein Essen mit Schlaf und Recovery macht – dasselbe Verfahren wie bei den Einflüssen (einfluss.js): ein Modell je
 * Zielgröße (HRV primär, Recovery, Schlafleistung am nächsten Morgen) mit allen Essens-Merkmalen zugleich, bereinigt
 * um Strain am Vortag, Schlafdauer, Wochenende und Bettzeit. Gezeigt erst ab MIN_DAYS Tagen je Gruppe; „belastbar“
 * erst mit 90-%-Intervall ohne 0 und q < 0,1, sonst Tendenz. days: model.days; planFor(date) → Ziele des Tages.
 */
export function foodEffects(food, days, planFor = () => null) {
  const list = food || [];
  let memo = FX_MEMO.get(days);
  if (memo && memo.food === list && memo.len === list.length && memo.planFor === planFor) return memo.res;
  const res = computeFoodEffects(list, days || [], planFor);
  if (days) FX_MEMO.set(days, { food: list, len: list.length, planFor, res });
  return res;
}

function computeFoodEffects(food, days, planFor) {
  // Merkmale je eingetragenem Tag (Tag D wirkt auf den Morgen D+1)
  const feat = new Map();
  for (const date of [...new Set(food.map((m) => m.date))].sort()) {
    const meals = mealsOn(food, date);
    if (!loggedDay(meals)) continue;
    const t = dayTotals(meals);
    const plan = planFor(date);
    const solid = meals.filter((m) => m.type !== 'getraenk' && mealTotals(m).kcal >= 150);
    const lastMin = solid.length ? toMin(solid[solid.length - 1].time) : null;
    const cut = eveningMin(plan?.lastMeal) ?? 20 * 60;
    feat.set(date, {
      late: lastMin != null && lastMin > cut,
      alcohol: t.alc > 0,
      protein: plan?.protein ? t.p >= plan.protein * 0.9 : null,
      sugar: t.kcal > 0 ? (t.sug * 4) / t.kcal > 0.1 : null,
      veg: t.veg >= 400,
    });
  }
  const from = windowFrom(days);
  const beds = medianBed(days, from);
  const regs = [...FOOD_FACTORS.map(([id]) => ({ id, kind: 'beh' })), ...CONTROLS.map((c) => ({ ...c }))];
  const rows = [];
  let logged = 0;
  for (let m = from; m < days.length; m++) {
    const f = feat.get(addDays(days[m].date, -1));
    if (f && days[m].recovery != null) logged++;
    const x = FOOD_FACTORS.map(([key]) => (f && typeof f[key] === 'boolean' ? (f[key] ? 1 : 0) : null));
    rows.push({ m, x: [...x, ...controlValues(days, m, beds)] });
  }
  const fit = rows.length && feat.size ? fitDesign({ days, rows, regs, targets: FOOD_TARGETS, primary: ['hrv', 'recovery'] }) : null;
  const items = fit ? describe(fit, FOOD_TARGETS) : [];
  const out = FOOD_FACTORS.map(([key, label, yes, no], k) => {
    const vals = rows.map((r) => r.x[k]).filter((v) => v === 0 || v === 1);
    const a = vals.filter((v) => v === 1).length;
    const it = items[k];
    const ready = a >= MIN_DAYS && vals.length - a >= MIN_DAYS && !!it?.effects?.recovery;
    const entry = { key, label, yes, no, n: [a, vals.length - a], ready };
    if (ready) {
      const r = it.effects.recovery;
      entry.rec = Math.round(r.diff);
      entry.lo = Math.round(r.lo);
      entry.hi = Math.round(r.hi);
      entry.hrv = isNum(it.effects.hrv?.pct) ? Math.round(it.effects.hrv.pct) : null;
      entry.perf = isNum(it.effects.perf?.diff) ? Math.round(it.effects.perf.diff) : null;
      entry.status = it.status;
      entry.solid = it.solid;
    }
    return entry;
  });
  return { rows: logged, factors: out };
}

/**
 * Wie weit der erste Vergleich ist (für die Zeile „sammelt noch Tage (n/14)“): unter MIN_DAYS vollständigen Tagen
 * zählen die Tage. Danach braucht jede Gruppe („mit“ und „ohne“) MIN_DAYS – dann zählt der Faktor, dessen kleinere
 * Gruppe am vollsten ist (``near``), sonst stünde dort ewig „14/14“.
 */
export function effectsProgress(fx) {
  const rows = fx?.rows || 0;
  const factors = (fx?.factors || []).filter((x) => Array.isArray(x?.n) && x.n.length === 2);
  if (rows < MIN_DAYS || !factors.length) return { n: Math.min(rows, MIN_DAYS), of: MIN_DAYS, near: null };
  const near = factors.reduce((a, x) => (Math.min(...x.n) > Math.min(...a.n) ? x : a));
  return { n: Math.min(MIN_DAYS, ...near.n), of: MIN_DAYS, near };
}

// ------------------------------------------------------------------ Für den KI-Coach

/** Ernährungstagebuch als Text für Coach und Bericht (heute ausführlich, dazu die letzten 7 Tage). */
export function foodBlock(food, date, plan, { sex, diet, openDay = null } = {}) {
  const meals = mealsOn(food, date);
  const L = ['## Ernährungstagebuch (vom Foto/Text, Werte von Claude geschätzt)'];
  if (!(food || []).length) {
    L.push('Noch nichts eingetragen.');
    return L.join('\n');
  }
  if (meals.length) {
    for (const m of meals) {
      const t = mealTotals(m);
      L.push(`- ${m.time} ${MEAL_TYPES[m.type] || ''}: ${m.title} – ${Math.round(t.kcal)} kcal, Eiweiß ${Math.round(t.p)} g, KH ${Math.round(t.c)} g, Fett ${Math.round(t.f)} g${t.alc ? `, Alkohol ${fmtG(t.alc)} g` : ''}${t.caf ? `, Koffein ${Math.round(t.caf)} mg` : ''}`);
    }
    const r = dayReview(meals, { sex, plan, isToday: true, nowMin: 24 * 60 });
    const t = r.totals;
    L.push(`Heute bisher: ${Math.round(t.kcal)} kcal${plan?.kcal ? ` von ${plan.kcal}` : ''}, Eiweiß ${Math.round(t.p)}${plan?.protein ? `/${plan.protein}` : ''} g, KH ${Math.round(t.c)} g, Fett ${Math.round(t.f)} g, Ballaststoffe ${fmtG(t.fib)} g, Zucker ${Math.round(t.sug)} g, Obst & Gemüse ${Math.round(t.veg)} g, Salz ${fmtG(t.salt)} g.`);
    const low = r.micro.filter((x) => x.pct != null && x.pct < 0.5).map((x) => x.label);
    if (low.length && meals.filter((m) => !isWater(m)).length >= 3) L.push(`Mikronährstoffe heute knapp (geschätzt): ${low.join(', ')}.`);
  } else {
    L.push('Heute noch nichts eingetragen.');
  }
  const w = weekStats(food, date, undefined, { openDay });
  if (w.logged) L.push(`Letzte 7 Tage (${w.logged} ${w.logged === 1 ? 'Tag' : 'Tage'} vollständig eingetragen): Ø ${w.kcal} kcal, Ø Eiweiß ${w.p} g, Ø Ballaststoffe ${w.fib} g, Ø Obst & Gemüse ${w.veg} g.`);
  const gaps = gapsLine(weekGaps(w, { sex, diet }));
  if (gaps) L.push(gaps);
  return L.join('\n');
}

/** Typische Mahlzeit-Reihenfolge für die Anzeige. */
export const typeRank = (t) => TYPE_ORDER.indexOf(t);
