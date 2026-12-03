// Sportarten: Puls übernimmt die Sportart, die du auf der Garmin-Uhr gewählt hast (activityType.typeKey),
// und zeigt alle Werte, die Garmin dazu misst (Leistung, Trittfrequenz, Tempo, Höhenmeter, Sätze …).
// Der Name der Aktivität entscheidet nur, wenn Garmin keine eindeutige Sportart liefert.
// Keine Abhängigkeiten – wird von Engine, Training, App und Abruf-Skripten genutzt.

/** Garmin-Sportart → deutscher Name und Art (gym | bike | run | other). */
export const SPORTS = {
  // Rad
  cycling: ['Radfahren', 'bike'],
  road_biking: ['Rennrad', 'bike'],
  indoor_cycling: ['Indoor-Rad', 'bike'],
  virtual_ride: ['Virtuelles Rad', 'bike'],
  mountain_biking: ['Mountainbike', 'bike'],
  gravel_cycling: ['Gravel', 'bike'],
  cyclocross: ['Cyclocross', 'bike'],
  e_bike_fitness: ['E-Bike', 'bike'],
  e_bike_mountain: ['E-MTB', 'bike'],
  e_enduro_mtb: ['E-Enduro', 'bike'],
  enduro_mtb: ['Enduro', 'bike'],
  downhill_biking: ['Downhill', 'bike'],
  recumbent_cycling: ['Liegerad', 'bike'],
  track_cycling: ['Bahnrad', 'bike'],
  bmx: ['BMX', 'bike'],
  hand_cycling: ['Handbike', 'bike'],
  indoor_hand_cycling: ['Indoor-Handbike', 'bike'],
  spinning: ['Spinning', 'bike'],
  // Laufen
  running: ['Laufen', 'run'],
  treadmill_running: ['Laufband', 'run'],
  indoor_running: ['Indoor-Laufen', 'run'],
  trail_running: ['Trailrun', 'run'],
  track_running: ['Bahnlauf', 'run'],
  street_running: ['Straßenlauf', 'run'],
  virtual_run: ['Virtueller Lauf', 'run'],
  ultra_run: ['Ultralauf', 'run'],
  obstacle_run: ['Hindernislauf', 'run'],
  // Kraft & Fitness
  strength_training: ['Krafttraining', 'gym'],
  hiit: ['HIIT', 'gym'],
  functional_strength_training: ['Funktionelles Krafttraining', 'gym'],
  bouldering: ['Bouldern', 'gym'],
  indoor_climbing: ['Klettern (Halle)', 'gym'],
  // Cardio-Geräte und Sonstiges
  indoor_cardio: ['Cardio', 'other'],
  fitness_equipment: ['Fitnessgerät', 'other'],
  elliptical: ['Crosstrainer', 'other'],
  stair_climbing: ['Treppensteiger', 'other'],
  indoor_rowing: ['Rudergerät', 'other'],
  rowing: ['Rudern', 'other'],
  walking: ['Gehen', 'other'],
  casual_walking: ['Spaziergang', 'other'],
  speed_walking: ['Walking', 'other'],
  indoor_walking: ['Gehen (Halle)', 'other'],
  hiking: ['Wandern', 'other'],
  mountaineering: ['Bergsteigen', 'other'],
  lap_swimming: ['Schwimmen (Bahn)', 'other'],
  open_water_swimming: ['Freiwasser', 'other'],
  swimming: ['Schwimmen', 'other'],
  yoga: ['Yoga', 'other'],
  pilates: ['Pilates', 'other'],
  breathwork: ['Atemübung', 'other'],
  meditation: ['Meditation', 'other'],
  tennis: ['Tennis', 'other'],
  padel: ['Padel', 'other'],
  squash: ['Squash', 'other'],
  badminton: ['Badminton', 'other'],
  table_tennis: ['Tischtennis', 'other'],
  soccer: ['Fußball', 'other'],
  basketball: ['Basketball', 'other'],
  volleyball: ['Volleyball', 'other'],
  golf: ['Golf', 'other'],
  boxing: ['Boxen', 'other'],
  mixed_martial_arts: ['Kampfsport', 'other'],
  dance: ['Tanzen', 'other'],
  inline_skating: ['Inlineskaten', 'other'],
  resort_skiing_snowboarding_ws: ['Ski/Snowboard', 'other'],
  resort_skiing: ['Ski alpin', 'other'],
  resort_snowboarding: ['Snowboard', 'other'],
  cross_country_skiing_ws: ['Langlauf', 'other'],
  backcountry_skiing: ['Skitour', 'other'],
  stand_up_paddleboarding_v2: ['SUP', 'other'],
  kayaking_v2: ['Kajak', 'other'],
  multi_sport: ['Multisport', 'other'],
  other: ['Sonstiges', 'other'],
};

// Garmins übergeordnete Sportarten (activityType.parentTypeId), falls die genaue Art unbekannt ist
const PARENT_KIND = { 1: 'run', 2: 'bike', 9: 'other', 26: 'other', 29: 'other' };

const lower = (v) => String(v || '').toLowerCase();
// Für unbekannte Garmin-Arten: ganze Wörter der Art („mountaineering“ ist kein „mountain“-Bike,
// „motorcycling“ und „horseback_riding“ kein Rad). Unterstriche trennen die Wörter.
const typeWords = (t) => t.replace(/[_-]+/g, ' ');
const GYM_T = /\b(strength|weight\w*|krafttraining|hiit|functional|crossfit|boulder\w*|climb\w*)\b/;
const BIKE_T = /\b(cycl\w*|e?bikes?|e?biking|ride|spinning|gravel|mtb|bmx)\b/;
const RUN_T = /\b(run|runs|running|treadmill)\b/;
const GYM_N = /\b(push|pull|gym|kraft|krafttraining|beine|legs|oberkörper|unterkörper|ganzkörper|hypertrophie)\b/;
const BIKE_N = /\b(rad|radtour|radfahren|indoor-rad|indoor-radfahren|bike|spinning|rennrad|mtb|ergometer|zwift|cycling)\b/;
const RUN_N = /\b(lauf|laufen|run|joggen|jogging)\b/;
const AMBIGUOUS = /^(other|fitness_equipment|indoor_cardio|generic|multi_sport)$/;

/**
 * Art einer Aktivität: Die Sportart von Garmin hat immer Vorrang (Indoor-Rad bleibt Rad, auch wenn die
 * Einheit „Gym“ heißt). Nur bei unklaren Arten (Fitnessgerät, Cardio, Sonstiges, leer) zählt der Name.
 */
export function activityKind(a) {
  const t = lower(a?.type);
  const n = lower(a?.name);
  const ambiguous = !t || AMBIGUOUS.test(t);
  const known = SPORTS[t];
  // Bekannte Sportart: so, wie Garmin sie meint (Bergsteigen und Treppensteiger bleiben „Sonstiges“)
  if (known && !ambiguous) return known[1];
  const w = typeWords(t);
  if (BIKE_T.test(w)) return 'bike';
  if (RUN_T.test(w)) return 'run';
  if (GYM_T.test(w)) return 'gym';
  if (ambiguous) {
    if (BIKE_N.test(n)) return 'bike';
    if (RUN_N.test(n)) return 'run';
    if (GYM_N.test(n)) return 'gym';
    if (t === 'fitness_equipment') return 'gym';
    const p = PARENT_KIND[a?.ptype];
    if (p) return p;
  }
  return 'other';
}

/** Deutscher Name der Sportart, wie auf der Uhr gewählt („Indoor-Rad“, „Krafttraining“ …). */
export function sportLabel(a) {
  const t = lower(a?.type);
  if (SPORTS[t]) return SPORTS[t][0];
  if (!t) return 'Training';
  const s = t.replace(/_v\d+$/, '').replace(/_/g, ' ');
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/** Kurznamen für enge Stellen (Wochenleiste, Kalender): höchstens 8 Zeichen. */
const SHORT = {
  cycling: 'Rad', road_biking: 'Rennrad', indoor_cycling: 'Indoor', virtual_ride: 'Rad', mountain_biking: 'MTB', gravel_cycling: 'Gravel',
  e_bike_fitness: 'E-Bike', e_bike_mountain: 'E-MTB', spinning: 'Spin', running: 'Lauf', treadmill_running: 'Band', indoor_running: 'Lauf',
  trail_running: 'Trail', virtual_run: 'Lauf', strength_training: 'Kraft', functional_strength_training: 'Kraft', indoor_climbing: 'Klettern',
  indoor_cardio: 'Cardio', fitness_equipment: 'Gerät', elliptical: 'Cross', stair_climbing: 'Treppe', indoor_rowing: 'Rudern',
  casual_walking: 'Gehen', speed_walking: 'Walking', indoor_walking: 'Gehen', lap_swimming: 'Bahnen', open_water_swimming: 'See',
  swimming: 'Schwimm.', breathwork: 'Atmen', meditation: 'Medit.', table_tennis: 'TT', basketball: 'Basket', volleyball: 'Volley',
  mixed_martial_arts: 'Kampf', inline_skating: 'Inline', resort_skiing_snowboarding_ws: 'Ski', resort_skiing: 'Ski', resort_snowboarding: 'Snowb.',
  cross_country_skiing_ws: 'Langl.', backcountry_skiing: 'Skitour',
};

/** Kurzer Name (≤ 8 Zeichen) für Wochenleiste und Kalender – ohne „…“ mitten im Wort. */
export function shortLabel(label, type = '') {
  const t = lower(type);
  if (SHORT[t]) return SHORT[t];
  const s = String(label || '').trim() || 'Training';
  if (s.length <= 8) return s;
  const first = s.split(/[\s\-(/]/)[0];
  if (first.length >= 2 && first.length <= 8) return first;
  return `${s.slice(0, 7)}.`;
}

const nameKind = (n) => (BIKE_N.test(n) ? 'bike' : RUN_N.test(n) ? 'run' : GYM_N.test(n) ? 'gym' : null);

/** Titel einer Einheit: eigener Name, wenn du einen vergeben hast – sonst die Sportart. */
export function activityTitle(a) {
  const name = String(a?.name || '').trim();
  const label = sportLabel(a);
  if (!name) return label;
  const t = lower(a?.type);
  if (!t || AMBIGUOUS.test(t)) return name; // Garmin weiß es nicht genauer – dein Name zählt
  // Name widerspricht der Sportart (z. B. das Studio heißt „Gym“, du warst aber auf dem Rad)
  const nk = nameKind(lower(name));
  if (nk && nk !== activityKind(a)) return label;
  // Garmins Standardnamen („Ort Indoor-Radfahren“, „Krafttraining“) bringen nichts Neues
  const generic = /(radfahren|rad|cycling|ride|krafttraining|strength training|strength|laufen|lauf|running|run|laufband|treadmill|gehen|walking|wandern|hiking|cardio|hiit|schwimmen|swimming|yoga)$/i.test(name);
  return generic && nk !== 'gym' ? label : generic && /^(krafttraining|strength( training)?)$/i.test(name) ? label : name;
}

const n1 = (v) => (Math.round(v * 10) / 10).toFixed(1).replace('.', ',');
const int = (v) => Math.round(v).toLocaleString('de-DE');
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const dur = (sec) => {
  const m = Math.round(sec / 60);
  return m >= 60 ? `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}` : `${m}`;
};
const pace = (mps) => {
  if (!isNum(mps) || mps <= 0) return null;
  const s = Math.round(1000 / mps);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};

/** Übungs-Kategorie von Garmin → Deutsch (Kraft-Einheiten mit Satz-Erkennung). */
const EXERCISES = {
  BENCH_PRESS: 'Bankdrücken',
  SQUAT: 'Kniebeuge',
  DEADLIFT: 'Kreuzheben',
  SHOULDER_PRESS: 'Schulterdrücken',
  ROW: 'Rudern',
  PULL_UP: 'Klimmzüge',
  PUSH_UP: 'Liegestütze',
  LUNGE: 'Ausfallschritte',
  CURL: 'Bizeps-Curls',
  TRICEPS_EXTENSION: 'Trizeps',
  LATERAL_RAISE: 'Seitheben',
  CHEST_FLY: 'Butterfly',
  LEG_CURL: 'Beinbeuger',
  LEG_RAISE: 'Beinheben',
  CALF_RAISE: 'Waden',
  CRUNCH: 'Crunches',
  PLANK: 'Plank',
  HIP_RAISE: 'Hüftheben',
  HIP_STABILITY: 'Hüfte',
  CORE: 'Rumpf',
  SHRUG: 'Shrugs',
  SIT_UP: 'Sit-ups',
  CARRY: 'Tragen',
  CARDIO: 'Cardio',
  TOTAL_BODY: 'Ganzkörper',
  OLYMPIC_LIFT: 'Olympisches Heben',
  FLYE: 'Butterfly',
  PULL_DOWN: 'Latzug',
  LEG_PRESS: 'Beinpresse',
  LEG_EXTENSION: 'Beinstrecker',
  UNKNOWN: 'Übung',
};
export const exerciseName = (c) => EXERCISES[String(c || '').toUpperCase()] || String(c || 'Übung').toLowerCase().replace(/_/g, ' ').replace(/^./, (x) => x.toUpperCase());

/**
 * Alle Messwerte einer Einheit, passend zur Sportart: [{ k, v, u }].
 * Reihenfolge = Wichtigkeit (Rad: Leistung, Trittfrequenz …; Laufen: Pace, Kadenz …; Kraft: Sätze …).
 */
export function sportFacts(a) {
  const kind = activityKind(a);
  const out = [];
  const add = (k, v, u = '') => {
    if (v != null && v !== '') out.push({ k, v, u });
  };
  const km = isNum(a?.dist) && a.dist >= 50 ? a.dist / 1000 : null;
  if (kind === 'bike') {
    add('Ø Leistung', isNum(a.pwr) ? int(a.pwr) : null, 'W');
    add('Norm. Leistung', isNum(a.np) ? int(a.np) : null, 'W');
    add('Max. Leistung', isNum(a.maxPwr) ? int(a.maxPwr) : null, 'W');
    add('Ø Kadenz', isNum(a.cad) ? int(a.cad) : null, 'U/min');
    add('Distanz', km != null ? n1(km) : null, 'km');
    add('Ø Tempo', isNum(a.spd) && km != null ? n1(a.spd * 3.6) : null, 'km/h');
    add('Max. Tempo', isNum(a.maxSpd) && km != null ? n1(a.maxSpd * 3.6) : null, 'km/h');
    add('Höhenmeter', isNum(a.elev) && a.elev >= 1 ? int(a.elev) : null, 'm');
  } else if (kind === 'run') {
    add('Distanz', km != null ? n1(km) : null, 'km');
    add('Ø Pace', km != null ? pace(a.spd) : null, 'min/km');
    add('Ø Kadenz', isNum(a.cad) ? int(a.cad) : null, 'spm');
    add('Ø Leistung', isNum(a.pwr) ? int(a.pwr) : null, 'W');
    add('Höhenmeter', isNum(a.elev) && a.elev >= 1 ? int(a.elev) : null, 'm');
    add('Schritte', isNum(a.steps) ? int(a.steps) : null);
  } else if (kind === 'gym') {
    add('Sätze', isNum(a.sets) ? int(a.sets) : null);
    add('Wiederholungen', isNum(a.reps) ? int(a.reps) : null);
  } else {
    add('Distanz', km != null ? n1(km) : null, 'km');
    add('Ø Tempo', isNum(a.spd) && km != null ? n1(a.spd * 3.6) : null, 'km/h');
    add('Ø Leistung', isNum(a.pwr) ? int(a.pwr) : null, 'W');
    add('Ø Frequenz', isNum(a.cad) ? int(a.cad) : null, '/min');
    add('Höhenmeter', isNum(a.elev) && a.elev >= 1 ? int(a.elev) : null, 'm');
    add('Bahnen', isNum(a.lengths) ? int(a.lengths) : null);
    add('Schritte', isNum(a.steps) ? int(a.steps) : null);
  }
  if (isNum(a?.moving) && isNum(a?.dur) && a.dur - a.moving >= 120) add('In Bewegung', dur(a.moving), a.moving >= 3600 ? 'Std.' : 'Min.');
  add('Ø Atmung', isNum(a?.resp) ? n1(a.resp) : null, '/min');
  return out;
}

/** Kurzzeile für Listen: die zwei, drei wichtigsten Werte der Sportart. */
export function sportMeta(a) {
  const f = sportFacts(a);
  const want = { bike: ['Ø Leistung', 'Ø Kadenz', 'Distanz'], run: ['Distanz', 'Ø Pace'], gym: ['Sätze', 'Wiederholungen'], other: ['Distanz', 'Ø Leistung'] }[activityKind(a)];
  return want
    .map((k) => f.find((x) => x.k === k))
    .filter(Boolean)
    .slice(0, 2)
    .map((x) => (x.k === 'Sätze' || x.k === 'Wiederholungen' ? `${x.v} ${x.k}` : `${x.v} ${x.u}`.trim()));
}

const SUB_EXERCISES = {
  LAT_PULLDOWN: 'Latzug',
  DUMBBELL_FLYE: 'Kurzhantel-Fliegende',
  JUMP_ROPE: 'Seilspringen',
  BARBELL_DEADLIFT: 'Kreuzheben (Langhantel)',
  ROMANIAN_DEADLIFT: 'Rumänisches Kreuzheben',
  BARBELL_BENCH_PRESS: 'Bankdrücken (Langhantel)',
  DUMBBELL_BENCH_PRESS: 'Bankdrücken (Kurzhantel)',
  INCLINE_DUMBBELL_BENCH_PRESS: 'Schrägbank (Kurzhantel)',
  BARBELL_BACK_SQUAT: 'Kniebeuge (Langhantel)',
  GOBLET_SQUAT: 'Goblet Squat',
  BENT_OVER_ROW: 'Vorgebeugtes Rudern',
  SEATED_CABLE_ROW: 'Rudern am Kabel',
  DUMBBELL_ROW: 'Kurzhantel-Rudern',
  CABLE_CROSSOVER: 'Kabelzug-Fliegende',
  TRICEPS_PRESSDOWN: 'Trizepsdrücken am Kabel',
  HAMMER_CURL: 'Hammer-Curls',
  CHIN_UP: 'Klimmzüge (Untergriff)',
};

/** Übungen einer Kraft-Einheit (von der Uhr erkannt): [{ name, sets, reps }]. */
export function exercises(a) {
  return (Array.isArray(a?.ex) ? a.ex : [])
    .filter((x) => x && (x.r || (x.s && x.c !== 'UNKNOWN')))
    .map((x) => ({ name: SUB_EXERCISES[x.sc] || exerciseName(x.c), sets: x.s || null, reps: x.r || null }));
}

// ------------------------------------------------------------------ Sportart korrigieren

/** Auswahl, wenn Garmin die falsche Sportart gespeichert hat (z. B. Krafttraining statt Indoor-Rad). */
export const CHOICES = ['indoor_cycling', 'cycling', 'road_biking', 'mountain_biking', 'strength_training', 'hiit', 'running', 'treadmill_running', 'walking', 'hiking', 'indoor_cardio', 'elliptical', 'indoor_rowing', 'yoga', 'lap_swimming', 'other'];

/** Deine Korrekturen anwenden: Markierung „sport:<art>“ je Einheit (Garmins Angabe bleibt in typeGarmin). */
export function applySportLabels(store, labels = {}) {
  if (!store?.days) return store;
  const fix = Object.entries(labels || {}).filter(([, v]) => typeof v === 'string' && v.startsWith('sport:'));
  if (!fix.length && !Object.values(store.days).some((d) => d?.acts?.some((a) => a.typeGarmin))) return store;
  const map = Object.fromEntries(fix);
  const days = {};
  for (const [date, d] of Object.entries(store.days)) {
    if (!d?.acts?.length) {
      days[date] = d;
      continue;
    }
    days[date] = {
      ...d,
      acts: d.acts.map((a) => {
        const v = map[String(a.id)];
        const garmin = a.typeGarmin ?? a.type;
        if (v && v !== 'sport:garmin') return { ...a, type: v.slice(6), typeGarmin: garmin };
        if (v === 'sport:garmin' || a.typeGarmin) {
          const { typeGarmin, ...rest } = a;
          return { ...rest, type: garmin };
        }
        return a;
      }),
    };
  }
  return { ...store, days };
}

/**
 * Sieht eine „Kraft“-Einheit eher nach etwas anderem aus? Die Uhr zählt beim Krafttraining Sätze –
 * erkennt sie in 15+ Minuten höchstens 2 Sätze und kaum Wiederholungen, war es meist eine andere Sportart
 * (z. B. Indoor-Rad mit dem falschen Profil gestartet).
 */
export function suspicious(a) {
  if (!a || a.typeGarmin || activityKind(a) !== 'gym' || !isNum(a.dur) || a.dur < 900 || !isNum(a.sets)) return null;
  if (a.sets > 2 || (a.reps ?? 0) > 10) return null;
  const min = Math.round(a.dur / 60);
  return `Deine Uhr hat in ${min} Min. nur ${a.sets === 1 ? '1 Satz' : `${a.sets} Sätze`} erkannt – war das wirklich Krafttraining?`;
}

/** Eine Zeile für den KI-Coach: Sportart, Dauer und die wichtigsten Messwerte. */
export function sportLine(a) {
  const f = sportFacts(a)
    .slice(0, 5)
    .map((x) => `${x.k} ${x.v}${x.u ? ` ${x.u}` : ''}`);
  const ex = exercises(a)
    .slice(0, 6)
    .map((x) => `${x.name}${x.sets ? ` ${x.sets}×` : ''}${x.reps ? `${x.reps}` : ''}`);
  const title = activityTitle(a);
  const label = sportLabel(a);
  return [title === label ? label : `${title} (${label})`, ...f, ex.length ? `Übungen: ${ex.join(', ')}` : ''].filter(Boolean).join(', ');
}

// ------------------------------------------------------------------ Rückblick einer Einheit
// Vergleich mit früheren Einheiten derselben Sportart bzw. desselben Splits, Rekorde (mit Plausibilitätsgrenzen gegen
// GPS-Sprünge und Messfehler), Jubiläen, Rad-Effizienz (Leistung je Puls) und der Effekt auf die Nacht danach.
// Arbeitet auf dem ausgewerteten Modell (engine.analyze): Tage mit acts (inkl. eigenem Strain), rhrRef, hrv, base.
// Bewertungen rechnet Puls selbst – von Garmin kommen nur Messwerte (Dauer, Puls, Leistung, Höhenmeter, Sätze …).

export const RECAP = {
  minDur: 600, // Einheiten unter 10 Min. zählen nicht
  compareN: 5, // Vergleich mit den letzten 5 Einheiten
  minPrev: 3, // Rekord erst ab 3 früheren gültigen Werten (die erste Fahrt ist kein Rekord)
  nightN: 10, // „sonst“: Nächte nach den letzten 10 gleichen Einheiten
  // Jubiläen nur, solange der Verlauf vollständig ist: Der Abruf behält 730 Tage – danach fallen die ältesten Einheiten
  // weg, die Zählung stimmt nicht mehr und dieselbe Zahl käme immer wieder („100. Pull“ alle paar Wochen).
  fullSpan: 700,
};

/** Rad-Effizienz: Leistung gegen Puls über 8 Wochen (lineare Regression mit Vorwissen für die Steigung). */
export const EFF = {
  weeks: 8, // Fenster der Regression
  back: 6, // Vergleich „vor 6 Wochen“
  minRides: 3, // so viele Fahrten mit Leistung braucht ein Fenster
  minMin: 20, // kürzere Fahrten: Puls hinkt der Leistung hinterher
  prior: 4, // Vorwissen für die Steigung zählt wie 4 Fahrten mit ±6 bpm Streuung
  watts: [30, 600], // plausible Ø- bzw. Normleistung
  refHr: 130, // Bezugspuls, solange es keine eigenen Fahrten gibt
};

/** Plausibilitätsgrenzen für Rekorde: GPS-Sprünge und Messfehler sollen keinen Rekord auslösen. */
export const PLAUSIBLE = { maxHours: 14, bikeKmh: 60, runKmh: 25, elevPerHour: 1500, elevMax: 6000, grade: 0.15, reps: 1500, sets: 80, repsPerSet: 60, runKm: 250, bikeKm: 500 };

const avg = (xs) => (xs.length ? xs.reduce((s, v) => s + v, 0) / xs.length : null);
const med = (xs) => {
  const a = xs.filter(isNum).sort((x, y) => x - y);
  if (!a.length) return null;
  const m = a.length >> 1;
  return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2;
};
const clampN = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const rnd = (v, d = 0) => (isNum(v) ? Math.round(v * 10 ** d) / 10 ** d : null);
const n2 = (v) => (Math.round(v * 100) / 100).toFixed(2).replace('.', ',');
const sgn = (v, d = 0) => {
  const t = Math.abs(v).toFixed(d);
  return `${Number(t) === 0 ? '±' : v > 0 ? '+' : '−'}${t.replace('.', ',')}`;
};
const lowerFirst = (s) => s.charAt(0).toLowerCase() + s.slice(1);
const clockMin = (s) => {
  const m = /^(\d{1,2}):(\d{2})/.exec(String(s || ''));
  return m ? Number(m[1]) * 60 + Number(m[2]) : 0;
};
/** Dauer als Text: „55 Min.“ bzw. „1:05 Std.“ */
export const durText = (sec) => `${dur(sec)} ${Math.round(sec / 60) >= 60 ? 'Std.' : 'Min.'}`;
const kmText = (m) => `${n1(m / 1000)} km`;
const isIndoor = (a) => /indoor|virtual|spinning|treadmill|trainer/.test(lower(a?.type));
const kmh = (a) => (isNum(a?.dist) && a.dist > 0 && isNum(a?.dur) && a.dur > 0 ? (a.dist / a.dur) * 3.6 : null);

/** Leistung einer Fahrt für Vergleiche: Normleistung, sonst Ø-Leistung – nur im plausiblen Bereich. */
export function ridePower(a) {
  const w = isNum(a?.np) && a.np > 0 ? a.np : isNum(a?.pwr) && a.pwr > 0 ? a.pwr : null;
  return w != null && w >= EFF.watts[0] && w <= EFF.watts[1] ? w : null;
}
/** Cardio-Fitness: welche Einheiten in die VO₂max-Schätzung eingehen (Auswertung in engine.vo2maxEstimate). */
export const CARDIO = {
  minMin: 20, // ab 20 Min. – kürzer hinkt der Puls hinterher
  steady: 1.1, // gleichmäßig: Normleistung ÷ Ø-Leistung unter 1,1
  hrr: [0.5, 0.9], // Ø-Puls zwischen 50 und 90 % der Herzfrequenzreserve
  walk: [50, 110], // Gehen: 3–6,6 km/h (m/min, ohne Pausen)
  run: [120, 400], // Laufen: ab 7,2 km/h
  maxGrade: 0.15, // mittlere Steigung höchstens 15 %
  moving: 0.85, // höchstens 15 % Pausen
};
const WALK_T = /^(walking|casual_walking|speed_walking|hiking)$/;
const NO_GPS = /indoor|treadmill|virtual/;

/** Gleichmäßige Fahrt mit Leistungsmesser für die VO₂max-Schätzung: { w, hr, hrr } oder null. */
export function steadyRide(a, rhr, hrMax) {
  if (activityKind(a) !== 'bike' || !isNum(a?.dur) || a.dur < CARDIO.minMin * 60) return null;
  if (!isNum(a.avgHr) || !isNum(rhr) || !isNum(hrMax) || hrMax - rhr < 40) return null;
  const w = isNum(a.pwr) && a.pwr >= EFF.watts[0] && a.pwr <= EFF.watts[1] ? a.pwr : null;
  if (w == null) return null;
  // Intervalle und Stop-and-go: der Ø-Puls passt dann nicht zur Ø-Leistung
  if (isNum(a.np) && a.np > 0 && a.np / w >= CARDIO.steady) return null;
  const hrr = (a.avgHr - rhr) / (hrMax - rhr);
  if (!(hrr >= CARDIO.hrr[0] && hrr <= CARDIO.hrr[1])) return null;
  return { w, hr: a.avgHr, hrr };
}

/**
 * Sauerstoffbedarf beim Gehen und Laufen nach ACSM (ml/kg/min) aus Tempo und Steigung:
 * Gehen 0,1 · v + 1,8 · v · Steigung + 3,5, Laufen 0,2 · v + 0,9 · v · Steigung + 3,5 (v in m/min).
 * Steigung = Anstieg minus halber Abstieg je Meter (bergab spart nur einen Teil). Über die ganze Dauer gemittelt
 * wie der Ø-Puls. Nur draußen mit GPS (Laufband: Tempo und Steigung unsicher). Liefert { vo2, mode, speed, grade } oder null.
 */
export function gaitVo2(a) {
  const t = lower(a?.type);
  if (!isNum(a?.dur) || a.dur < CARDIO.minMin * 60 || !isNum(a.dist) || a.dist <= 0 || NO_GPS.test(t)) return null;
  const kind = activityKind(a);
  const mode = kind === 'run' ? 'run' : WALK_T.test(t) ? 'walk' : null;
  if (!mode) return null;
  const moving = isNum(a.moving) && a.moving > 0 && a.moving <= a.dur ? a.moving : a.dur;
  if (moving / a.dur < CARDIO.moving) return null;
  const vMove = (a.dist / moving) * 60;
  const [lo, hi] = CARDIO[mode];
  if (vMove < lo || vMove > hi) return null;
  const v = (a.dist / a.dur) * 60;
  const up = isNum(a.elev) && a.elev > 0 ? Math.max(0, a.elev - 0.5 * (isNum(a.elevDn) ? a.elevDn : 0)) : 0;
  const grade = Math.min(CARDIO.maxGrade, up / a.dist);
  if (isNum(a.elev) && a.elev / a.dist > CARDIO.maxGrade) return null; // Höhen-Sprung oder Klettersteig
  const vo2 = mode === 'run' ? 0.2 * v + 0.9 * v * grade + 3.5 : 0.1 * v + 1.8 * v * grade + 3.5;
  return { vo2, mode, speed: vMove, grade };
}

/** Gym-Volumen: Wiederholungen insgesamt (Garmin misst kein Gewicht) und Sätze. */
export function gymVolume(a) {
  // dieselben Einträge wie in der Übungsliste (auch nicht erkannte Übungen mit Wdh. – Garmin zählt sie mit)
  const ex = Array.isArray(a?.ex) ? a.ex.filter((x) => x && (x.r || (x.s && x.c !== 'UNKNOWN'))) : [];
  const sum = (k) => ex.reduce((s, x) => s + (isNum(x[k]) ? x[k] : 0), 0);
  const reps = isNum(a?.reps) && a.reps > 0 ? a.reps : sum('r') || null;
  const sets = isNum(a?.sets) && a.sets > 0 ? a.sets : sum('s') || null;
  return { reps, sets };
}

/**
 * Rekord-Arten. ``get`` liefert den Wert nur, wenn er plausibel ist; ``cmp`` rundet auf die angezeigte Genauigkeit –
 * Gleichstand (gleiche Minute, gleiche 100 m, gleiches Watt) ist kein neuer Rekord.
 */
export const RECORDS = [
  { key: 'bikeDur', kind: 'bike', label: 'Längste Fahrt', get: (a) => (a.dur <= PLAUSIBLE.maxHours * 3600 && (kmh(a) == null || kmh(a) <= PLAUSIBLE.bikeKmh) ? a.dur : null), cmp: (v) => Math.round(v / 60), fmt: durText },
  {
    key: 'bikeDist',
    kind: 'bike',
    label: 'Weiteste Fahrt',
    get: (a) => (!isIndoor(a) && isNum(a.dist) && a.dist >= 1000 && a.dist <= PLAUSIBLE.bikeKm * 1000 && kmh(a) <= PLAUSIBLE.bikeKmh ? a.dist : null),
    cmp: (v) => Math.round(v / 100),
    fmt: kmText,
  },
  {
    key: 'bikeNp',
    kind: 'bike',
    label: 'Höchste NP',
    get: (a) => {
      // Normleistung nur über 20+ Min. aussagekräftig; nie über der Spitzenleistung, nie unter dem Schnitt
      if (!isNum(a.np) || a.dur < 1200 || a.np < 50 || a.np > EFF.watts[1]) return null;
      if (isNum(a.maxPwr) && a.np > a.maxPwr) return null;
      if (isNum(a.pwr) && (a.np < a.pwr - 2 || a.np > a.pwr * 1.6)) return null;
      return a.np;
    },
    cmp: (v) => Math.round(v),
    fmt: (v) => `${int(v)} W`,
  },
  {
    key: 'bikeElev',
    kind: 'bike',
    label: 'Meiste Höhenmeter',
    get: (a) => {
      if (isIndoor(a) || !isNum(a.elev) || a.elev < 1 || a.elev > PLAUSIBLE.elevMax) return null;
      if (a.elev / (a.dur / 3600) > PLAUSIBLE.elevPerHour) return null; // GPS-/Höhen-Sprung
      if (isNum(a.dist) && a.dist > 0 && a.elev / a.dist > PLAUSIBLE.grade) return null;
      return a.elev;
    },
    cmp: (v) => Math.round(v),
    fmt: (v) => `${int(v)} m`,
  },
  {
    key: 'gymVol',
    kind: 'gym',
    label: 'Größtes Gym-Volumen',
    get: (a) => {
      const { reps, sets } = gymVolume(a);
      if (!reps || reps > PLAUSIBLE.reps) return null;
      if (sets && (sets > PLAUSIBLE.sets || reps / sets > PLAUSIBLE.repsPerSet)) return null;
      return reps;
    },
    cmp: (v) => Math.round(v),
    fmt: (v) => `${int(v)} Wdh.`,
  },
  {
    key: 'runDist',
    kind: 'run',
    label: 'Weitester Lauf',
    get: (a) => (isNum(a.dist) && a.dist >= 1000 && a.dist <= PLAUSIBLE.runKm * 1000 && kmh(a) <= PLAUSIBLE.runKmh ? a.dist : null),
    cmp: (v) => Math.round(v / 100),
    fmt: kmText,
  },
];

const KIND_PLURAL = { bike: 'Fahrten', gym: 'Gym-Einheiten', run: 'Läufe', other: 'Einheiten' };
const KIND_ONE = { bike: 'Fahrt', gym: 'Gym-Einheit', run: 'Lauf', other: 'Einheit' };

/** Alle Einheiten (ab 10 Min.) in zeitlicher Reihenfolge: [{ a, i, idx, date, t }] – je Modell einmal. */
const sesCache = new WeakMap();
function sessionList(model) {
  let s = sesCache.get(model);
  if (!s) {
    s = [];
    (model?.days || []).forEach((d, i) =>
      (d?.acts || []).forEach((a, idx) => {
        if (a && isNum(a.dur) && a.dur >= RECAP.minDur) s.push({ a, i, idx, date: d.date, t: clockMin(a.start) });
      }),
    );
    s.sort((x, y) => x.i - y.i || x.t - y.t);
    sesCache.set(model, s);
  }
  return s;
}

/** Fahrten mit Leistung und Puls (ab 20 Min.): [{ i, a, w, hr, rhr }] – je Modell einmal. */
const ptsCache = new WeakMap();
function ridePoints(model) {
  let p = ptsCache.get(model);
  if (!p) {
    p = [];
    for (const x of sessionList(model)) {
      const a = x.a;
      if (activityKind(a) !== 'bike' || a.dur < EFF.minMin * 60 || !isNum(a.avgHr) || a.avgHr < 60 || a.avgHr > 220) continue;
      const w = ridePower(a);
      if (w == null) continue;
      p.push({ i: x.i, a, w, hr: a.avgHr, rhr: model.days[x.i]?.rhrRef });
    }
    // Vorwissen für die Steigung (Watt je bpm): Leistung je Schlag über dem Ruhepuls, Median aller Fahrten
    const k = med(p.filter((x) => isNum(x.rhr) && x.hr - x.rhr >= 15).map((x) => x.w / (x.hr - x.rhr)));
    p.prior = clampN(k ?? 2.5, 0.8, 6);
    // Bezugspuls: dein typischer Puls auf dem Rad, auf 5 gerundet („Watt bei Puls 130“)
    const h = med(p.map((x) => x.hr));
    p.ref = h != null ? clampN(Math.round(h / 5) * 5, 100, 170) : EFF.refHr;
    ptsCache.set(model, p);
  }
  return p;
}

/** Regression Leistung = a + b · Puls über die Fahrten; die Steigung wird zum Vorwissen gezogen, wenn der Puls kaum streut. */
function powerFit(pts, prior) {
  if (pts.length < EFF.minRides) return null;
  const w = avg(pts.map((x) => x.w));
  const hr = avg(pts.map((x) => x.hr));
  let sxx = 0;
  let sxy = 0;
  for (const x of pts) {
    sxx += (x.hr - hr) ** 2;
    sxy += (x.hr - hr) * (x.w - w);
  }
  const lam = EFF.prior * 36;
  const b = clampN((sxy + lam * prior) / (sxx + lam), 0.5, 8);
  return { n: pts.length, w, hr, b };
}
const wAt = (f, hr) => f.w + f.b * (hr - f.hr);
const hrAt = (f, w) => f.hr + (w - f.w) / f.b;

/** Fit über die 8 Wochen bis Tag ``end`` (einschließlich). */
function windowFit(model, end, weeks = EFF.weeks) {
  const p = ridePoints(model);
  return powerFit(p.filter((x) => x.i <= end && x.i > end - weeks * 7), p.prior);
}

function findSession(model, act, date = null) {
  const list = sessionList(model);
  let pos = list.findIndex((x) => x.a === act);
  if (pos < 0 && act?.id != null) pos = list.findIndex((x) => String(x.a.id) === String(act.id) && (!date || x.date === date));
  return pos;
}

/** Vergleichsgruppe: gleicher Split (Push, Pull …), sonst gleiche Sportart, bei zu wenig Daten gleiche Art (Rad, Lauf). */
function groupOf(a, split, prev) {
  const kind = activityKind(a);
  const sp = kind === 'gym' && split ? split(a) : null;
  if (sp) return { label: sp, one: sp, split: sp, test: (b) => activityKind(b) === 'gym' && split(b) === sp };
  const t = lower(a.type);
  const same = (b) => lower(b.type) === t && activityKind(b) === kind;
  if (kind === 'other' || prev.filter((x) => same(x.a)).length >= 2) return { label: `Einheiten ${sportLabel(a)}`, one: sportLabel(a), test: same };
  return { label: KIND_PLURAL[kind], one: KIND_ONE[kind], test: (b) => activityKind(b) === kind };
}

/** Jubiläum: 10., 25., 50., 100., 150. … Einheit (gezählt, seit Puls deine Daten hat). */
const isMilestone = (n) => n === 10 || n === 25 || (n >= 50 && n % 50 === 0);
/** Reicht der Verlauf bis an die Grenze des Abrufs (730 Tage)? Dann fehlen ältere Einheiten in der Zählung. */
function historyCut(model) {
  const d = model?.days || [];
  const t0 = Date.parse(d[0]?.date);
  const t1 = Date.parse(d[d.length - 1]?.date);
  return Number.isFinite(t0) && Number.isFinite(t1) && (t1 - t0) / 864e5 >= RECAP.fullSpan;
}

/** HRV der Nacht nach Tag i gegenüber deiner Basis (ms) – null, wenn die Nacht (noch) fehlt. */
function nightDelta(model, i) {
  const n = model.days?.[i + 1];
  if (!n || !isNum(n.hrv) || !isNum(n.base?.hrv?.mean)) return null;
  return n.hrv - Math.exp(n.base.hrv.mean);
}

/** Übungen zusammengefasst nach Name (Sätze und Wiederholungen addiert). */
function exByName(a) {
  const out = new Map();
  for (const x of exercises(a)) {
    const o = out.get(x.name) || { name: x.name, sets: null, reps: null };
    if (x.sets) o.sets = (o.sets || 0) + x.sets;
    if (x.reps) o.reps = (o.reps || 0) + x.reps;
    out.set(x.name, o);
  }
  return [...out.values()];
}

/**
 * Rückblick einer Einheit wie bei WHOOP: ``act`` ist eine Einheit aus ``model.days[…].acts``.
 * opts.split: (a) → Name des Splits („Push“, „Pull“ …) oder null – für den Vergleich von Gym-Einheiten.
 * Ergebnis (oder null, wenn die Einheit kürzer als 10 Min. ist):
 *   { kind, title, label, date, i, compare: { n, label, rows }, gym, eff, records, milestone, night }
 */
export function workoutRecap(model, act, { split = null, date = null } = {}) {
  const list = sessionList(model);
  const pos = findSession(model, act, date);
  if (pos < 0) return null;
  const me = list[pos];
  const a = me.a;
  const kind = activityKind(a);
  const before = list.slice(0, pos);
  const group = groupOf(a, split, before);
  const prev = before.filter((x) => group.test(x.a));
  const last = prev.slice(-RECAP.compareN);

  // Vergleich mit den letzten 5 gleichen Einheiten: Dauer, Ø-Puls, Strain (+ Leistung bzw. Wiederholungen)
  const fields = [
    { key: 'dur', label: 'Dauer', get: (b) => b.dur / 60, unit: 'Min.', digits: 0 },
    { key: 'hr', label: 'Ø Puls', get: (b) => (isNum(b.avgHr) ? b.avgHr : null), unit: 'bpm', digits: 0 },
    { key: 'strain', label: 'Strain', get: (b) => (isNum(b.strain) ? b.strain : null), unit: '', digits: 1 },
  ];
  if (kind === 'bike') fields.push({ key: 'pwr', label: isNum(a.np) ? 'Norm. Leistung' : 'Ø Leistung', get: ridePower, unit: 'W', digits: 0 });
  if (kind === 'gym') fields.push({ key: 'reps', label: 'Wiederholungen', get: (b) => gymVolume(b).reps, unit: '', digits: 0 });
  const rows = [];
  for (const f of fields) {
    const cur = f.get(a);
    const vals = last.map((x) => f.get(x.a)).filter(isNum);
    if (!isNum(cur) || !vals.length) continue;
    const c = rnd(cur, f.digits);
    const m = rnd(avg(vals), f.digits);
    rows.push({ key: f.key, label: f.label, cur: c, avg: m, delta: rnd(c - m, f.digits), unit: f.unit, digits: f.digits, n: vals.length }); // Abstand der angezeigten Werte
  }
  const compare = last.length && rows.length ? { n: last.length, label: group.label, one: group.one, rows } : null;

  // Gym: Sätze und Wiederholungen je Übung gegenüber der letzten gleichen Einheit (Push gegen Push)
  let gym = null;
  if (kind === 'gym') {
    const p = prev[prev.length - 1] || null;
    const cur = exByName(a);
    const old = p ? exByName(p.a) : [];
    const exRows = cur.map((x) => {
      const o = old.find((y) => y.name === x.name);
      return { ...x, prevSets: o?.sets ?? null, prevReps: o?.reps ?? null, fresh: !!p && !o };
    });
    for (const o of old) if (!cur.some((x) => x.name === o.name)) exRows.push({ name: o.name, sets: null, reps: null, prevSets: o.sets, prevReps: o.reps, gone: true });
    const v = gymVolume(a);
    const pv = p ? gymVolume(p.a) : { reps: null, sets: null };
    gym = { split: group.split || null, prev: p ? { date: p.date, i: p.i, title: activityTitle(p.a) } : null, rows: exRows, sets: v.sets, reps: v.reps, prevSets: pv.sets, prevReps: pv.reps };
  }

  // Rad: Effizienz (Leistung je Puls) und „Watt bei Puls 130“ aus der Regression über 8 Wochen
  let eff = null;
  if (kind === 'bike') {
    const pts = ridePoints(model);
    const pt = pts.find((x) => x.a === a);
    if (pt) {
      const efs = pts.filter((x) => x.i < me.i || (x.i === me.i && x.a !== a && clockMin(x.a.start) < me.t)).filter((x) => group.test(x.a)).slice(-RECAP.compareN).map((x) => x.w / x.hr);
      const now = windowFit(model, me.i);
      const then = windowFit(model, me.i - EFF.back * 7);
      const ref = pts.ref;
      eff = {
        w: pt.w,
        hr: pt.hr,
        ef: rnd(pt.w / pt.hr, 2),
        efAvg: efs.length ? rnd(avg(efs), 2) : null,
        efN: efs.length,
        ref,
        wRef: now ? Math.round(wAt(now, ref)) : null,
        n: now?.n ?? 0,
        // „bei gleicher Leistung“: bei deiner typischen Leistung (jetzt bei Bezugspuls) – stabiler als ganz am Rand der Daten
        then: now && then ? { weeks: EFF.back, wRef: Math.round(wAt(then, ref)), dHr: Math.round(ref - hrAt(then, wAt(now, ref))) } : null,
      };
    }
  }

  // Rekorde: besser als alle früheren gültigen Werte derselben Art (Gleichstand zählt nicht)
  const records = [];
  for (const r of RECORDS) {
    if (r.kind !== kind) continue;
    const v = r.get(a);
    if (v == null) continue;
    const olds = before.filter((x) => activityKind(x.a) === kind).map((x) => r.get(x.a)).filter(isNum);
    if (olds.length < RECAP.minPrev) continue;
    const best = Math.max(...olds.map(r.cmp));
    if (r.cmp(v) > best) records.push({ key: r.key, label: r.label, value: v, text: r.fmt(v), prev: r.fmt(olds.find((o) => r.cmp(o) === best)) });
  }

  // Jubiläum: die n-te Einheit dieser Art (Gym nach Split)
  const mGroup = kind === 'gym' && group.split ? group : kind === 'other' ? { test: (b) => lower(b.type) === lower(a.type) } : { test: (b) => activityKind(b) === kind };
  const count = before.filter((x) => mGroup.test(x.a)).length + 1;
  const noun = kind === 'gym' && group.split ? group.split : kind === 'other' ? `Einheit ${sportLabel(a)}` : KIND_ONE[kind];
  const milestone = isMilestone(count) && !historyCut(model) ? { n: count, text: `${count}. ${noun}` } : null;

  // Nacht danach: HRV gegenüber deiner Basis, „sonst“ nach den letzten gleichen Einheiten
  const hasNext = !!model.days?.[me.i + 1];
  const nd = nightDelta(model, me.i);
  const nights = [...new Set(prev.filter((x) => x.i !== me.i).map((x) => x.i))]; // ein Tag zählt einmal
  const usual = nights
    .map((k) => nightDelta(model, k))
    .filter(isNum)
    .slice(-RECAP.nightN);
  const night = !hasNext ? { pending: true } : nd == null ? null : { hrv: Math.round(nd), usual: usual.length >= 2 ? Math.round(avg(usual)) : null, n: usual.length };

  return { kind, title: activityTitle(a), label: sportLabel(a), date: me.date, i: me.i, start: a.start || '', group: group.label, count, compare, gym, eff, records, milestone, night };
}

/** Wichtigste Aussage einer Einheit: { prio (0 = am wichtigsten), text } oder null. */
function recapPick(rec) {
  if (!rec) return null;
  if (rec.records?.length) return { prio: 0, text: `Neuer Rekord: ${rec.records.map((r) => `${lowerFirst(r.label)} (${r.text})`).join(', ')}.` };
  if (rec.milestone) return { prio: 1, text: `Jubiläum: ${rec.milestone.text}.` };
  const t = rec.eff?.then;
  if (t && Math.abs(t.dHr) >= 2) return { prio: 2, text: `Bei gleicher Leistung ${Math.abs(t.dHr)} bpm ${t.dHr < 0 ? 'weniger' : 'mehr'} Puls als vor ${t.weeks} Wochen.` };
  const g = rec.gym;
  if (g?.prev && isNum(g.reps) && isNum(g.prevReps) && g.reps !== g.prevReps) {
    const d = g.reps - g.prevReps;
    return { prio: 3, text: `${g.split || rec.title}: ${Math.abs(d)} Wdh. ${d > 0 ? 'mehr' : 'weniger'} als beim letzten Mal.` };
  }
  const s = rec.compare?.rows.find((r) => r.key === 'strain');
  const c = rec.compare;
  if (s && Math.abs(s.delta) >= 1) return { prio: 4, text: `Strain ${n1(s.cur)} – ${n1(Math.abs(s.delta))} ${s.delta > 0 ? 'über' : 'unter'} ${c.n === 1 ? `der letzten Einheit (${c.one})` : `deinem Schnitt (letzte ${c.n} ${c.label})`}.` };
  return null;
}

/** Ein Satz für den Abend-Push: Rekord, Jubiläum, Effizienz, Gym-Fortschritt oder Strain gegen den Schnitt. */
export const recapLine = (rec) => recapPick(rec)?.text || '';

/** Der wichtigste Satz aus mehreren Einheiten (z. B. alle von heute) – leer, wenn es nichts Besonderes gibt. */
export function bestRecapLine(recs) {
  const picks = (recs || []).map(recapPick).filter(Boolean);
  return picks.length ? picks.reduce((a, b) => (b.prio < a.prio ? b : a)).text : '';
}

/** Ausführlich für den KI-Coach: Vergleich, Effizienz, Übungen, Rekorde, Jubiläum und Nacht danach. */
export function recapText(rec) {
  if (!rec) return '';
  const fmt = (v, d) => (d ? n1(v) : int(v));
  const parts = [];
  const c = rec.compare;
  const was = c?.n === 1 ? 'vorher' : 'Ø';
  if (c) parts.push(`${c.n === 1 ? `gegenüber der letzten Einheit (${c.one})` : `gegenüber Ø der letzten ${c.n} ${c.label}`}: ${c.rows.map((r) => `${r.label} ${fmt(r.cur, r.digits)}${r.unit ? ` ${r.unit}` : ''} (${was} ${fmt(r.avg, r.digits)})`).join(', ')}`);
  const e = rec.eff;
  if (e) {
    const bits = [`Leistung/Puls ${n2(e.ef)} W/bpm${e.efAvg != null ? ` (Ø ${n2(e.efAvg)})` : ''}`];
    if (e.wRef != null) bits.push(`Watt bei Puls ${e.ref} (Regression ${EFF.weeks} Wochen, ${e.n} Fahrten) ${e.wRef} W${e.then ? `, vor ${e.then.weeks} Wochen ${e.then.wRef} W` : ''}`);
    if (e.then) bits.push(`bei gleicher Leistung ${sgn(e.then.dHr)} bpm Puls gegenüber vor ${e.then.weeks} Wochen`);
    parts.push(`Effizienz: ${bits.join('; ')}`);
  }
  const g = rec.gym;
  if (g?.prev && (g.reps || g.sets || g.rows.length)) {
    const ex = g.rows.filter((r) => !r.gone).slice(0, 8).map((r) => `${r.name} ${r.sets ?? '–'}/${r.reps ?? '–'}${r.prevSets != null || r.prevReps != null ? ` (vorher ${r.prevSets ?? '–'}/${r.prevReps ?? '–'})` : ' (neu)'}`);
    parts.push(`Gym gegenüber ${g.split ? `letztem ${g.split}` : 'letzter Einheit'} am ${g.prev.date}: Sätze ${g.sets ?? '–'} (vorher ${g.prevSets ?? '–'}), Wdh. ${g.reps ?? '–'} (vorher ${g.prevReps ?? '–'})${ex.length ? `; Übungen Sätze/Wdh.: ${ex.join(', ')}` : ''}`);
  }
  if (rec.records.length) parts.push(`neue Rekorde: ${rec.records.map((r) => `${r.label} ${r.text} (bisher ${r.prev})`).join(', ')}`);
  if (rec.milestone) parts.push(`Jubiläum: ${rec.milestone.text}`);
  if (rec.night?.hrv != null) parts.push(`Nacht danach: HRV ${sgn(rec.night.hrv)} ms gegenüber seiner Basis${rec.night.usual != null ? ` (nach gleichen Einheiten sonst ${sgn(rec.night.usual)} ms)` : ''}`);
  const head = `${rec.title}${rec.title !== rec.label ? ` (${rec.label})` : ''} am ${rec.date}${rec.start ? ` ${rec.start}` : ''}`;
  return parts.length ? `${head} – ${parts.join('. ')}.` : '';
}

/** Persönliche Rekorde über alle Einheiten (der früheste gewinnt bei Gleichstand): [{ key, label, text, date, i, idx, n }]. */
export function personalRecords(model) {
  const list = sessionList(model);
  const out = [];
  for (const r of RECORDS) {
    let best = null;
    let n = 0;
    for (const x of list) {
      if (activityKind(x.a) !== r.kind) continue;
      const v = r.get(x.a);
      if (!isNum(v)) continue;
      n++;
      if (!best || r.cmp(v) > r.cmp(best.v)) best = { v, x };
    }
    if (best) out.push({ key: r.key, kind: r.kind, label: r.label, value: best.v, text: r.fmt(best.v), date: best.x.date, i: best.x.i, idx: best.x.idx, title: activityTitle(best.x.a), n });
  }
  return out;
}

/**
 * Rad-Effizienz im Verlauf: „Watt bei Puls X“ aus der Regression über je 8 Wochen, wöchentlich bis 12 Monate zurück.
 * Ergebnis: { ref, now, n, points: [{ i, date, w, n }], changes: [{ months, then, delta, pct, date }] } oder null.
 */
export function efficiencyTrend(model, i = (model?.days?.length ?? 0) - 1, { months = [3, 6, 12] } = {}) {
  if (!model?.days?.length || i < 0) return null;
  const pts = ridePoints(model);
  if (pts.length < EFF.minRides) return null;
  const ref = pts.ref;
  const span = Math.round(Math.max(...months) * 30.44) + 7;
  const points = [];
  for (let e = i; e >= Math.max(0, i - span); e -= 7) {
    const f = windowFit(model, e);
    if (f) points.push({ i: e, date: model.days[e].date, w: Math.round(wAt(f, ref)), n: f.n });
  }
  points.reverse();
  const now = points[points.length - 1];
  if (!now || now.i !== i) return null;
  const changes = months.map((m) => {
    const target = i - Math.round(m * 30.44);
    const p = points.filter((x) => Math.abs(x.i - target) <= 7).sort((x, y) => Math.abs(x.i - target) - Math.abs(y.i - target))[0];
    return p ? { months: m, then: p.w, delta: now.w - p.w, pct: Math.round((100 * (now.w - p.w)) / p.w), date: p.date } : { months: m, then: null, delta: null, pct: null, date: null };
  });
  return { ref, now: now.w, n: now.n, points, changes };
}
