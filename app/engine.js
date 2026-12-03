// Puls – Auswertung deiner Garmin-Daten.
// Reines Modul ohne DOM: läuft im Browser und in den Node-Tests (tests/engine.test.mjs).
// Methodik in Kurzform steht in der App unter Einstellungen → "So rechnet Puls".

import * as Infekt from './infekt.js';
import * as Sp from './sport.js';

export const HR_BIN_START = 30;
export const HR_BIN_WIDTH = 5;
export const ZONE_LIMITS = { green: 67, yellow: 34 };

const STRAIN_C = 30;
const STRAIN_TMAX = 600;
const STRAIN_LN = Math.log(1 + STRAIN_TMAX / STRAIN_C);

// ---------------------------------------------------------------- Hilfsfunktionen

export const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
export const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const round1 = (v) => Math.round(v * 10) / 10;
const firstNum = (...vals) => vals.find(isNum) ?? null;

export function mean(a) {
  return a.length ? a.reduce((s, v) => s + v, 0) / a.length : null;
}
export function sd(a) {
  if (a.length < 2) return null;
  const m = mean(a);
  return Math.sqrt(a.reduce((s, v) => s + (v - m) ** 2, 0) / (a.length - 1));
}
export function median(a) {
  if (!a.length) return null;
  const s = [...a].sort((x, y) => x - y);
  const k = Math.floor(s.length / 2);
  return s.length % 2 ? s[k] : (s[k - 1] + s[k]) / 2;
}
export function normCdf(z) {
  const t = 1 / (1 + 0.2316419 * Math.abs(z));
  const d = 0.3989423 * Math.exp((-z * z) / 2);
  const p = d * t * (0.3193815 + t * (-0.3565638 + t * (1.781478 + t * (-1.821256 + t * 1.330274))));
  return z > 0 ? 1 - p : p;
}

export function addDays(iso, n) {
  const d = new Date(iso + 'T12:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
export const weekday = (iso) => new Date(iso + 'T12:00:00Z').getUTCDay(); // 0 = Sonntag
/** Echter Kalendertag im Format JJJJ-MM-TT (nicht „meta“, „2026-1-5“ oder „2026-02-30“). */
export function isDayKey(k) {
  if (typeof k !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(k)) return false;
  const t = new Date(k + 'T12:00:00Z');
  return !Number.isNaN(t.getTime()) && t.toISOString().slice(0, 10) === k;
}
const isWeekend = (iso) => [0, 6].includes(weekday(iso));

export function fmtClock(min) {
  const m = ((Math.round(min) % 1440) + 1440) % 1440;
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
}
export function fmtDur(min) {
  const r = Math.round(Math.abs(min));
  return `${min < 0 ? '−' : ''}${Math.floor(r / 60)}:${String(r % 60).padStart(2, '0')}`;
}
export function fmtDurLong(min) {
  const r = Math.round(Math.abs(min));
  const h = Math.floor(r / 60);
  const m = r % 60;
  if (!h) return `${m} Min.`;
  return m ? `${h} Std. ${m} Min.` : `${h} Std.`;
}
export function parseClock(text) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(text || '').trim());
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
}
const pct = (v) => `${Math.round(v)} %`;
const signed = (v, digits = 0) => `${v > 0 ? '+' : v < 0 ? '−' : '±'}${Math.abs(v).toFixed(digits).replace('.', ',')}`;
const de = (v, digits = 1) => v.toFixed(digits).replace('.', ',');

// ---------------------------------------------------------------- Belastung (Strain)

/** Banister-TRIMP pro Minute. Unter 15 % Herzfrequenzreserve zählt nichts, bis 30 % steigt es weich an. */
export function trimpWeight(hrr, sex) {
  if (!(hrr > 0.15)) return 0;
  const ramp = Math.min(1, (hrr - 0.15) / 0.15);
  const [a, b] = sex === 'female' ? [0.86, 1.67] : [0.64, 1.92];
  const x = Math.min(hrr, 1.05);
  return ramp * x * a * Math.exp(b * x);
}
export function strainFromTrimp(t) {
  return Math.min(21, (21 * Math.log(1 + Math.max(0, t) / STRAIN_C)) / STRAIN_LN);
}
export function trimpFromStrain(s) {
  return STRAIN_C * (Math.exp((clamp(s, 0, 21) * STRAIN_LN) / 21) - 1);
}
const binMid = (i) => HR_BIN_START + i * HR_BIN_WIDTH + HR_BIN_WIDTH / 2;

export function trimpFromHist(hist, rhr, hrMax, sex) {
  let t = 0;
  hist.forEach((minutes, i) => {
    if (minutes > 0) t += minutes * trimpWeight((binMid(i) - rhr) / (hrMax - rhr), sex);
  });
  return t;
}
function activityTrimp(act, rhr, hrMax, sex) {
  if (!isNum(act.avgHr) || !isNum(act.dur)) return 0;
  return (act.dur / 60) * trimpWeight((act.avgHr - rhr) / (hrMax - rhr), sex);
}

/** Pulszonen nach Karvonen (Herzfrequenzreserve): Z1 50–60 %, … Z5 90–100 %. */
export function hrZones(rhr, hrMax) {
  const hr = [0.5, 0.6, 0.7, 0.8, 0.9, 1.0].map((p) => Math.round(rhr + p * (hrMax - rhr)));
  return [1, 2, 3, 4, 5].map((zone, i) => ({ zone, lo: hr[i], hi: hr[i + 1] }));
}
export function zoneMinutes(hist, zones) {
  const out = [0, 0, 0, 0, 0];
  hist.forEach((minutes, i) => {
    const bpm = binMid(i);
    for (let z = 4; z >= 0; z--) {
      if (bpm >= zones[z].lo) {
        out[z] += minutes;
        break;
      }
    }
  });
  return out.map((m) => Math.round(m));
}
/** Minuten in einer bestimmten Intensität, um eine TRIMP-Menge zu sammeln. */
function minutesFor(trimp, hrr, sex) {
  return Math.max(5, Math.round(trimp / trimpWeight(hrr, sex) / 5) * 5);
}

// ---------------------------------------------------------------- Einstellungen

export const SPORTS = {
  mix: 'Gemischt',
  laufen: 'Laufen',
  rad: 'Radfahren',
  kraft: 'Krafttraining',
};

export function resolveSettings(user = {}, profile = {}, rawDays = [], year = new Date().getFullYear()) {
  const sex = user.sex || profile.sex || 'male';
  const birthYear = Number(user.birthYear) || profile.birthYear || null;
  const age = birthYear ? year - birthYear : 35;
  const tanaka = Math.round(208 - 0.7 * age);
  const actMax = rawDays
    .flatMap((d) => (d.acts || []).map((a) => a.maxHr))
    .filter(isNum)
    .sort((a, b) => b - a);
  let observed = actMax.length >= 2 ? actMax[1] : actMax[0] ?? null;
  if (observed) observed = Math.min(observed, tanaka + 15);
  const maxHrAuto = Math.max(tanaka, observed || 0);
  // Schlafbedarf: von dir eingestellt oder aus deinen freien Nächten gelernt (setzt analyze, siehe learnSleepBase)
  const manualNeed = Number(user.sleepNeed) || null;
  return {
    sex,
    birthYear,
    age,
    maxHrAuto,
    maxHr: Number(user.maxHr) || maxHrAuto,
    sleepNeedAuto: SLEEP_PRIOR,
    sleepNeed: manualNeed || SLEEP_PRIOR,
    sleepBase: { base: manualNeed || SLEEP_PRIOR, n: 0, median: null, workWake: null, free: [], manual: !!manualNeed },
    wakeTime: parseClock(user.wakeTime) != null ? user.wakeTime : null,
    sport: SPORTS[user.sport] ? user.sport : 'mix',
  };
}

// ---------------------------------------------------------------- Schlafbedarf und Schlafschuld

export const SLEEP_PRIOR = 480; // Startwert 8 Std. – zählt wie 5 freie Nächte
const PRIOR_WEIGHT = 5;
const BASE_DAYS = 90; // gelernt aus den freien Nächten der letzten 90 Tage
const DEBT_KEEP = Math.exp(-1 / 5); // Schlafschuld verblasst jede Nacht um knapp ein Fünftel
const DEBT_FLOOR = -60; // höchstens 1 Std. Schlaf „auf Vorrat“
const DEBT_FREE = 60; // freie Nacht nur mit weniger Schuld davor (sonst schläfst du Schuld ab)

/** Zuschlag im Bedarf aus der Schlafschuld: ein Drittel, höchstens 60 Min. – dieselbe Größe wie die Anzeige. */
export const debtExtra = (D) => Math.round(Math.min(60, Math.max(0, isNum(D) ? D : 0) / 3));

/** Nickerchen eines Tages in Minuten (Garmin: sleep.nap in Sekunden). */
const napMin = (sleep) => (isNum(sleep?.nap) && sleep.nap > 0 ? sleep.nap / 60 : 0);

/** Schuld-Speicher nach einer Nacht: alte Schuld verblasst, dazu Basis − Schlaf − Nickerchen am Vortag. Ohne Nacht nur verblassen. */
function debtStep(prev, base, sleepMin, napBefore) {
  const kept = (prev || 0) * DEBT_KEEP;
  if (sleepMin == null) return kept;
  return Math.max(DEBT_FLOOR, kept + base - sleepMin - Math.min(180, napBefore || 0));
}

/** Tage nach Alkohol am Vorabend und Krankheitstage (deine Angaben, Morgen-Check, Kalender) – zählen nicht als freie Nacht. */
function nightLabels(illness) {
  const alcohol = new Set();
  const sick = new Set();
  const conf = isObj(illness?.conf) ? illness.conf : {};
  for (const [date, c] of Object.entries(conf)) if (isObj(c) && c.a > 0) alcohol.add(date);
  const eps = [...(Array.isArray(illness?.pos) ? illness.pos : []), ...(Array.isArray(illness?.cal) ? illness.cal : [])];
  for (const x of eps) {
    if (!isObj(x) || !isDayKey(x.s)) continue;
    const end = isDayKey(x.e) && x.e >= x.s ? x.e : addDays(x.s, 3);
    for (let d = x.s, k = 0; d <= end && k < 60; d = addDays(d, 1), k++) sick.add(d);
  }
  return { alcohol, sick };
}

/**
 * Schlafbedarf-Basis aus „freien Nächten“ der letzten 90 Tage: mindestens 60 Min. später aufgewacht als an
 * Werktagen üblich (Median Mo–Fr), vorher weniger als 60 Min. Schlafschuld, kein Alkohol am Vorabend, nicht krank.
 * B = (n · Median + 5 · 480) ÷ (n + 5), begrenzt auf 7–9 Std. – bei wenigen Nächten bleibt sie nah am Startwert.
 * ``nights``: [{ date, sleepMin, wake, nap }] aufsteigend, lückenlos (fehlende Nacht: sleepMin null).
 * Die Vorschuld misst Puls gegen die Basis, die alle spät aufgewachten Nächte zusammen ergäben – nicht gegen den
 * Startwert allein: sonst hielte ein zu hoher Startwert die Schuld künstlich hoch und keine Nacht zählte je als frei.
 */
export function learnSleepBase(nights, { illness = null, prior = SLEEP_PRIOR } = {}) {
  const none = { base: prior, n: 0, median: null, workWake: null, free: [] };
  const from = Math.max(0, nights.length - BASE_DAYS);
  const work = nights.slice(from).filter((x) => x.sleepMin != null && isNum(x.wake) && weekday(x.date) >= 1 && weekday(x.date) <= 5);
  if (work.length < 5) return none;
  const workWake = median(work.map((x) => x.wake));
  const { alcohol, sick } = nightLabels(illness);
  const cand = [];
  for (let k = from; k < nights.length; k++) {
    const x = nights[k];
    const eve = addDays(x.date, -1);
    if (x.sleepMin == null || !isNum(x.wake) || x.wake < workWake + 60) continue;
    if (alcohol.has(eve) || sick.has(x.date) || sick.has(eve)) continue;
    cand.push(k);
  }
  const shrink = (ks) => {
    if (!ks.length) return { m: null, b: prior };
    const m = median(ks.map((k) => nights[k].sleepMin));
    return { m, b: clamp((ks.length * m + PRIOR_WEIGHT * prior) / (ks.length + PRIOR_WEIGHT), 420, 540) };
  };
  const ref = shrink(cand).b;
  const debt = [];
  let D = 0;
  nights.forEach((x, k) => {
    D = debtStep(D, ref, x.sleepMin, k > 0 ? nights[k - 1].nap : 0);
    debt.push(D);
  });
  const free = cand.filter((k) => (k > 0 ? debt[k - 1] : 0) < DEBT_FREE);
  const { m, b: base } = shrink(free);
  return {
    base: Math.round(base),
    n: free.length,
    median: m == null ? null : Math.round(m),
    workWake: Math.round(workWake),
    free: free.map((k) => nights[k].date),
  };
}

/**
 * Bedarf für die Nacht, die am Tag ``j`` endet (j darf = days.length sein: heute Nacht).
 * Basis + 2 Min. je Strain-Punkt über 10 am Vortag + ein Drittel der Schlafschuld (max. 60 Min.)
 * + 15 Min. nach roter Recovery − Nickerchen am Vortag (max. 60 Min.). ``strain`` ersetzt den Strain des Vortags.
 */
export function needForNight(j, days, S, { strain: strainNow = null } = {}) {
  const y = days[j - 1];
  const base = S.sleepNeed;
  const st = isNum(strainNow) ? strainNow : y?.strain;
  const strain = isNum(st) ? Math.round(Math.max(0, st - 10) * 2) : 0;
  const debt = debtExtra(y?.debtRaw);
  const recovery = y?.recovery != null && y.recovery < ZONE_LIMITS.yellow ? 15 : 0;
  const nap = Math.round(Math.min(60, napMin(y?.raw?.sleep)));
  return { base, strain, debt, recovery, nap, total: base + strain + debt + recovery - nap };
}

// ---------------------------------------------------------------- Schlaf-Regelmäßigkeit (SRI) und Chronotyp

const NOON = 720; // eine Nacht = Fenster von 12 Uhr am Vortag bis 12 Uhr (Minuten relativ zu Mitternacht)
export const SRI_GOAL = 80;

/**
 * Schlaf einer Nacht als Minuten-Abschnitte im Fenster 0…1440 (12 Uhr am Vortag bis 12 Uhr): von bed bis wake,
 * an Detail-Tagen ohne die Wachphasen aus ``levels``. Nickerchen fehlen – Garmin liefert für sie keine Uhrzeit.
 */
export function asleepIntervals(sl) {
  if (!sl || !isNum(sl.bed) || !isNum(sl.wake) || sl.wake <= sl.bed) return null;
  const start = sl.bed + NOON;
  const a = clamp(start, 0, 1440);
  const b = clamp(sl.wake + NOON, 0, 1440);
  if (b <= a) return null;
  let iv = [[a, b]];
  for (const l of Array.isArray(sl.levels) ? sl.levels : []) {
    if (!isLevel(l) || l[2] !== 3) continue;
    const x = start + l[0]; // levels: Minuten ab dem Einschlafen
    const y = start + l[1];
    iv = iv.flatMap(([p, q]) => (y <= p || x >= q ? [[p, q]] : [[p, Math.max(p, x)], [Math.min(q, y), q]].filter(([u, v]) => v > u)));
  }
  return iv;
}
const ivLen = (iv) => iv.reduce((s, [a, b]) => s + b - a, 0);
function ivOverlap(A, B) {
  let s = 0;
  for (const [a, b] of A) for (const [c, e] of B) s += Math.max(0, Math.min(b, e) - Math.max(a, c));
  return s;
}
/** Minuten, in denen du in zwei aufeinanderfolgenden Nächten (24 Std. versetzt) im selben Zustand warst (beide Schlaf oder beide wach). */
export const sriAgree = (A, B) => 1440 - (ivLen(A) + ivLen(B) - 2 * ivOverlap(A, B));

/**
 * Sleep Regularity Index (Phillips 2017): SRI = −100 + 200 ÷ (M · (N − 1)) · Σδ – δ = 1, wenn eine Minute
 * im selben Zustand ist wie 24 Std. davor, M = 1440 Minuten, N − 1 = Paare aufeinanderfolgender Nächte.
 * ``agrees``: gleiche Minuten je Paar (fehlende Paare zählen nicht). 100 = jeden Tag genau gleich, 0 = Zufall.
 */
export function sriFrom(agrees) {
  const v = agrees.filter(isNum);
  return v.length ? -100 + (200 * v.reduce((s, x) => s + x, 0)) / (1440 * v.length) : null;
}

/** SRI über die letzten ``n`` Nächte bis Tag i (``cur`` = Tag i, falls noch nicht in ``days``); mindestens ``minPairs`` Paare. */
function sriWindow(days, i, n, cur = days[i], minPairs = Math.ceil((n - 1) * 0.6)) {
  const agrees = [];
  for (let k = Math.max(1, i - n + 2); k <= i; k++) {
    const v = (k === i ? cur : days[k])?.sriAgree;
    if (isNum(v)) agrees.push(v);
  }
  return agrees.length >= minPairs ? Math.round(sriFrom(agrees)) : null;
}

/** SRI eines Zeitraums aus einem fertigen Modell (z. B. 30 Tage fürs Puls-Alter). */
export function sriSpan(model, i, n) {
  return sriWindow(model.days, i, n);
}

/** Chronotyp nach Schlafmitte an freien Tagen (MSF_sc, Roenneberg) – 5 Stufen. Grenzen in Minuten nach Mitternacht. */
export const CHRONOTYPES = [
  { max: 150, key: 'early2', label: 'Ausgeprägter Frühtyp', short: 'Sehr früh' },
  { max: 210, key: 'early', label: 'Leichter Frühtyp', short: 'Früh' },
  { max: 270, key: 'mid', label: 'Normaltyp', short: 'Mittel' },
  { max: 330, key: 'late', label: 'Leichter Spättyp', short: 'Spät' },
  { max: Infinity, key: 'late2', label: 'Ausgeprägter Spättyp', short: 'Sehr spät' },
];

/**
 * Chronotyp nach Roenneberg (MCTQ) aus den Nächten der letzten 6 Wochen bis Tag i: Schlafmitte an freien Tagen
 * (Nächte auf Samstag und Sonntag, MSF) und an Arbeitstagen (MSW), Median. Wer frei länger schläft, holt Schlaf nach –
 * das rechnet MSF_sc = MSF − (SD_frei − SD_Woche) ÷ 2 heraus (SD_Woche = (5 · SD_Arbeit + 2 · SD_frei) ÷ 7).
 * Sozialer Jetlag = |MSF − MSW|. Ab 3 freien und 6 Arbeitsnächten.
 */
export function chronotype(days, i = days.length - 1, span = 42) {
  const work = [];
  const free = [];
  for (let k = Math.max(0, i - span + 1); k <= i; k++) {
    const s = days[k]?.sleep;
    if (!s || !isNum(s.bed) || !isNum(s.wake) || s.wake <= s.bed) continue;
    const wd = weekday(days[k].date);
    (wd === 0 || wd === 6 ? free : work).push({ mid: (s.bed + s.wake) / 2, len: s.wake - s.bed });
  }
  if (free.length < 3 || work.length < 6) return { ready: false, nFree: free.length, nWork: work.length };
  const msf = median(free.map((x) => x.mid));
  const msw = median(work.map((x) => x.mid));
  const sdf = median(free.map((x) => x.len));
  const sdw = median(work.map((x) => x.len));
  const sdWeek = (5 * sdw + 2 * sdf) / 7;
  const msfSc = sdf > sdw ? msf - (sdf - sdWeek) / 2 : msf;
  const type = CHRONOTYPES.find((c) => msfSc < c.max);
  return { ready: true, msf: Math.round(msf), msw: Math.round(msw), msfSc: Math.round(msfSc), sdf: Math.round(sdf), sdw: Math.round(sdw), jetlag: Math.round(Math.abs(msf - msw)), type: type.key, label: type.label, short: type.short, nFree: free.length, nWork: work.length };
}

// ---------------------------------------------------------------- Schlaf-Score (eigener, keine Garmin-Bewertung)

/** Gewichte der Beiträger (zusammen 100). Fehlt ein Beiträger, verteilt Puls sein Gewicht auf die anderen. */
export const SLEEP_WEIGHTS = { dur: 35, eff: 15, wake: 15, deep: 10, rem: 10, reg: 10, timing: 5 };
const STAGE_PRIOR = { deep: { mean: 16, sd: 5 }, rem: { mean: 21, sd: 5 } }; // Startwerte am Handgelenk, zählen wie 5 Nächte
export const SLEEP_LEVELS = [
  { min: 85, key: 'veryhigh', label: 'sehr hoch' },
  { min: 70, key: 'high', label: 'hoch' },
  { min: 55, key: 'mid', label: 'mittel' },
  { min: 40, key: 'low', label: 'niedrig' },
  { min: -Infinity, key: 'verylow', label: 'sehr niedrig' },
];
export const sleepLevel = (v) => (isNum(v) ? SLEEP_LEVELS.find((l) => v >= l.min) : null);

/** Hat die Nacht Schlafphasen? (Tief, REM und Leicht von Garmin – fehlen sie oder sind alle 0, zählt der Phasenanteil nicht.) */
export const hasStages = (sl) => !!sl && isNum(sl.deep) && isNum(sl.rem) && sl.deep + sl.rem + (isNum(sl.light) ? sl.light : 0) > 0;

/**
 * Deine Basis für Tief- und REM-Anteil (%) aus den Nächten der 30 Tage vor Tag i – gemischt mit Startwerten
 * (Tief 16 ± 5 %, REM 21 ± 5 %), die wie 5 Nächte zählen. ``own`` = Zahl deiner Nächte.
 */
export function stageBaseline(days, i) {
  const out = {};
  for (const key of ['deep', 'rem']) {
    const v = [];
    for (let k = Math.max(0, i - 30); k < i; k++) {
      const x = days[k];
      if (x?.sleep && hasStages(x.sleep) && isNum(x.stages?.[key])) v.push(x.stages[key]);
    }
    const p = STAGE_PRIOR[key];
    const n = v.length;
    const m = n ? (n * mean(v) + PRIOR_WEIGHT * p.mean) / (n + PRIOR_WEIGHT) : p.mean;
    const s2 = n >= 3 ? ((n - 1) * sd(v) ** 2 + PRIOR_WEIGHT * p.sd ** 2) / (n - 1 + PRIOR_WEIGHT) : p.sd ** 2;
    out[key] = { mean: m, sd: Math.max(2.5, Math.sqrt(s2)), own: n };
  }
  return out;
}

/** Gewichte auf ganze Punkte verteilen, die genau ``total`` ergeben (größte Reste zuerst). */
function apportion(values, total) {
  const fl = values.map(Math.floor);
  let rest = total - fl.reduce((s, v) => s + v, 0);
  const order = values.map((v, k) => [v - fl[k], k]).sort((a, b) => b[0] - a[0]);
  for (let j = 0; rest > 0 && j < order.length; j++, rest--) fl[order[j][1]]++;
  return fl;
}

const minText = (m) => (Math.abs(m) < 120 ? `${Math.round(Math.abs(m))} Min.` : fmtDurLong(Math.abs(m)));

/**
 * Eigener Schlaf-Score 0–100 einer Nacht – aus Messwerten, nicht aus Garmins Bewertung. Beiträger (Punkte):
 * Dauer gegen deinen Bedarf 35, Effizienz 15, Unterbrechungen (Wachphasen und Wachminuten) 15, Tief- und REM-Anteil
 * je 10 (z-Wert gegen deine 30-Tage-Basis statt fester Grenzen), Regelmäßigkeit (SRI der letzten 7 Tage) 10 und
 * Timing (Schlafmitte gegen deinen Chronotyp) 5. Fehlt ein Teil (z. B. Nacht ohne Phasen), wird umgewichtet.
 * Die Punkte der Beiträger ergeben zusammen genau den Score. ``model`` braucht nur ``days`` bis zum Vortag.
 */
export function sleepScore(d, model) {
  const sl = d?.sleep;
  if (!sl || !isNum(d.sleepMin) || !isNum(d.need?.total) || d.need.total <= 0) return null;
  const days = model?.days || [];
  const i = isNum(d.i) ? d.i : days.length;
  const parts = [];
  const add = (key, label, f, value, sub, why) => parts.push({ key, label, f: clamp(f, 0, 1), value, sub, why });

  // Dauer gegen Bedarf
  const r = d.sleepMin / d.need.total;
  const short = d.need.total - d.sleepMin;
  add('dur', 'Dauer', 1 - 2.5 * (1 - r), `${fmtDur(d.sleepMin)} Std.`, `von ${fmtDur(d.need.total)} Std. Bedarf · ${Math.round(100 * Math.min(1, r))} %`, short >= 1 ? `${minText(short)} weniger geschlafen als dein Bedarf` : 'Bedarf gedeckt');

  // Effizienz: Anteil Schlaf an der Zeit vom Einschlafen bis zum Aufwachen
  if (isNum(d.eff) && isNum(d.inBed)) {
    add('eff', 'Effizienz', (d.eff - 0.75) / 0.2, `${Math.round(d.eff * 100)} %`, `${fmtDurLong(d.inBed - d.sleepMin)} wach zwischen Einschlafen und Aufwachen`, `nur ${Math.round(d.eff * 100)} % der Nacht geschlafen`);
  }

  // Unterbrechungen: Wachphasen (Garmin awakeCount) und Wachminuten nach dem Einschlafen
  const lv = Array.isArray(sl.levels) ? sl.levels.filter((l) => isLevel(l) && l[2] === 3) : [];
  const waso = isNum(sl.awake) ? sl.awake / 60 : lv.length ? lv.reduce((s, l) => s + l[1] - l[0], 0) : null;
  const count = isNum(sl.awakeCount) ? sl.awakeCount : lv.length ? lv.length : null;
  if (waso != null || count != null) {
    const pc = count != null ? clamp((count - 1) / 6, 0, 1) : null;
    const pw = waso != null ? clamp((waso - 15) / 45, 0, 1) : null;
    const pen = pc != null && pw != null ? (pc + pw) / 2 : pc ?? pw;
    const phases = count != null ? `${count} ${count === 1 ? 'Wachphase' : 'Wachphasen'}` : null;
    const awake = waso != null ? `${Math.round(waso)} Min. wach` : null;
    const why = `${[phases, awake].filter(Boolean).join(', ')} nach dem Einschlafen`;
    // Anzeige: Wert und Unterzeile ohne Doppelung („2 Wachphasen · 36 Min. wach nach dem Einschlafen“)
    add('wake', 'Unterbrechungen', 1 - pen, phases || awake, phases && awake ? `${awake} nach dem Einschlafen` : 'nach dem Einschlafen', why);
  }

  // Tief und REM gegen deine eigene Basis
  if (hasStages(sl)) {
    const base = d.stageBase || stageBaseline(days, i);
    for (const [key, label, word] of [['deep', 'Tiefschlaf', 'Tiefschlaf'], ['rem', 'REM-Schlaf', 'REM-Schlaf']]) {
      const p = d.stages?.[key];
      if (!isNum(p)) continue;
      const b = base[key];
      const z = (p - b.mean) / b.sd;
      const ref = b.own >= 7 ? `sonst ${Math.round(b.mean)} %` : `Basis ${Math.round(b.mean)} % (lernt noch, ${b.own} ${b.own === 1 ? 'Nacht' : 'Nächte'})`;
      add(key, label, z >= 0 ? 1 : 1 + 0.4 * z, `${Math.round(p)} %`, ref, `weniger ${word} als sonst (${Math.round(p)} % statt ${Math.round(b.mean)} %)`);
    }
  }

  // Regelmäßigkeit: SRI der letzten 7 Tage; der Satz nennt, was heute Nacht anders war
  if (isNum(d.sri)) {
    const prev = days.slice(Math.max(0, i - 14), i).map((x) => x?.sleep).filter((s) => s && isNum(s.bed) && isNum(s.wake));
    let why = `unregelmäßige Schlafzeiten in den letzten 7 Tagen (SRI ${d.sri}, Ziel ab ${SRI_GOAL})`;
    if (prev.length >= 5 && isNum(sl.bed) && isNum(sl.wake)) {
      const db = sl.bed - median(prev.map((s) => s.bed));
      const dw = sl.wake - median(prev.map((s) => s.wake));
      if (Math.max(Math.abs(db), Math.abs(dw)) >= 30) {
        why = Math.abs(db) >= Math.abs(dw) ? `${minText(db)} ${db > 0 ? 'später' : 'früher'} eingeschlafen als sonst` : `${minText(dw)} ${dw > 0 ? 'später' : 'früher'} aufgewacht als sonst`;
      }
    }
    add('reg', 'Regelmäßigkeit', (d.sri - 40) / 40, `SRI ${d.sri}`, `letzte 7 Tage · Ziel ab ${SRI_GOAL}`, why);
  }

  // Timing: Schlafmitte gegen deinen Chronotyp (aus den Nächten davor)
  const ch = chronotype(days, i - 1);
  if (ch.ready && isNum(sl.bed) && isNum(sl.wake)) {
    const mid = (sl.bed + sl.wake) / 2;
    const dm = mid - ch.msfSc;
    add('timing', 'Timing', 1 - (Math.abs(dm) - 60) / 120, `Mitte ${fmtClock(mid)}`, `dein Chronotyp: ${fmtClock(ch.msfSc)}`, `Schlafmitte ${minText(dm)} ${dm < 0 ? 'früher' : 'später'} als dein Chronotyp (${fmtClock(ch.msfSc)})`);
  }

  // Umgewichten und auf ganze Punkte verteilen: Summe der Beiträger = Score
  const wsum = parts.reduce((s, p) => s + SLEEP_WEIGHTS[p.key], 0);
  const maxes = apportion(parts.map((p) => (100 * SLEEP_WEIGHTS[p.key]) / wsum), 100);
  parts.forEach((p, k) => {
    p.max = maxes[k];
    p.points = clamp(Math.round(p.f * p.max), 0, p.max);
    p.minus = p.max - p.points;
  });
  const value = parts.reduce((s, p) => s + p.points, 0);
  const lvl = sleepLevel(value);
  const top = parts.filter((p) => p.minus >= 2).sort((a, b) => b.minus - a.minus)[0] || null;
  return {
    value,
    level: lvl.key,
    label: lvl.label,
    parts,
    missing: Object.keys(SLEEP_WEIGHTS).filter((k) => !parts.some((p) => p.key === k)),
    reweighted: wsum < 100,
    top: top ? { key: top.key, minus: top.minus, why: top.why } : null,
    text: top ? `−${top.minus} P.: ${top.why}` : null,
  };
}

// ---------------------------------------------------------------- Tagesberechnung

export function zoneOf(rec) {
  if (rec == null) return null;
  return rec >= ZONE_LIMITS.green ? 'green' : rec >= ZONE_LIMITS.yellow ? 'yellow' : 'red';
}
const P = (z) => 100 * normCdf(z + 0.15);

/** Walking-Pad (z. B. PitPat über Apple Health): was die Uhr nicht gezählt hat. */
function padInfo(raw) {
  const p = raw.pad;
  if (!p || !isNum(p.total) || p.total <= 0) return null;
  return { total: p.total, added: isNum(p.add) ? p.add : p.total, minutes: p.min ?? null, units: p.units || [] };
}

/**
 * Schrittlänge in Metern fürs Laufband (wie walkpad.personal_stride beim Abruf): Garmins Tagesdistanz ÷
 * Uhr-Schritte der letzten 30 Tage – Garmin rechnet mit deiner Größe und Kalibrierung –, sonst 41,5 %
 * der Körpergröße.
 */
export function padStride(model, height = null) {
  let steps = 0;
  let dist = 0;
  for (const d of (model?.days || []).slice(-31)) {
    const n = d.stats?.watchSteps ?? d.stats?.steps;
    const m = d.stats?.dist;
    if (isNum(n) && isNum(m) && n >= 2000 && m > 0) {
      steps += n;
      dist += m;
    }
  }
  const clamp = (v) => Math.min(0.95, Math.max(0.5, v));
  if (steps >= 20000) return { stride: clamp(dist / steps), from: 'garmin' };
  if (isNum(height) && height >= 120 && height <= 230) return { stride: clamp(height * 0.00415), from: 'height' };
  return { stride: 0.72, from: 'default' };
}

/** Kilometer → Schritte; langsamer gehen = kürzere Schritte (Schrittlänge ~ Tempo^0,5, Bezug 5 km/h). */
export function padSteps(km, minutes, stride) {
  let s = stride;
  if (minutes > 0) s = stride * (Math.min(7, Math.max(2, km / (minutes / 60))) / 5) ** 0.5;
  return Math.round((km * 1000) / s);
}

/** Schritte = Uhr + Walking-Pad (ohne Doppelzählung). Die Uhr-Schritte bleiben als watchSteps erhalten. */
function withPad(raw) {
  const st = raw.stats || {};
  const p = padInfo(raw);
  if (!p || p.added <= 0) return st;
  return { ...st, steps: (isNum(st.steps) ? st.steps : 0) + p.added, watchSteps: st.steps ?? null, padSteps: p.added };
}

/** Ziel-Strain aus Recovery, Trainingslast und Warnsignalen. */
function setTarget(d) {
  if (d.recovery != null) {
    let c = 5.5 + 0.125 * d.recovery;
    const notes = [];
    const ratio = d.load?.ratio;
    if (ratio > 1.5) {
      c -= 2;
      notes.push('spike');
    } else if (ratio > 1.3) {
      c -= 1;
      notes.push('high');
    } else if (ratio != null && ratio < 0.8 && d.recovery >= 50) {
      c += 1;
      notes.push('low');
    }
    if (d.alarm) {
      c = Math.min(c, 7);
      notes.push('alarm');
    }
    c = clamp(c, 4, 19);
    d.target = { low: round1(c - 1.5), high: round1(c + 1.5), notes };
  } else {
    d.target = null;
  }

}

function computeDay(i, date, raw, days, S) {
  const win = (n, f) => {
    const out = [];
    for (let k = Math.max(0, i - n); k < i; k++) {
      const v = f(days[k]);
      if (isNum(v)) out.push(v);
    }
    return out;
  };

  const sl = raw.sleep && isNum(raw.sleep.dur) ? raw.sleep : null;
  const d = {
    date,
    i,
    wd: weekday(date),
    raw,
    sleep: sl,
    stats: withPad(raw),
    pad: padInfo(raw),
    hrv: firstNum(raw.hrv?.avg, sl?.hrv),
    rhr: firstNum(sl?.rhr, raw.stats?.rhr, raw.hr?.rhr),
    resp: firstNum(sl?.resp),
    skinTemp: firstNum(sl?.skinTemp),
  };

  // Belastung
  const rhrHist = win(30, (x) => x.rhr);
  d.rhrRef = Math.round(median(d.rhr != null ? [...rhrHist, d.rhr] : rhrHist) ?? 60);
  const hist = Array.isArray(raw.hr?.hist) ? raw.hr.hist : null;
  d.acts = (raw.acts || []).map((a) => {
    const trimp = activityTrimp(a, d.rhrRef, S.maxHr, S.sex);
    return { ...a, trimp, strain: strainFromTrimp(trimp) };
  });
  if (hist) d.trimp = trimpFromHist(hist, d.rhrRef, S.maxHr, S.sex);
  else if (d.acts.length) d.trimp = d.acts.reduce((s, a) => s + a.trimp, 15);
  else d.trimp = null;
  d.strain = d.trimp == null ? null : strainFromTrimp(d.trimp);
  d.zoneMin = hist ? zoneMinutes(hist, hrZones(d.rhrRef, S.maxHr)) : null;
  d.stressSeries = raw.stressDay?.stress || null;

  // Schlaf
  if (sl) {
    d.sleepMin = sl.dur / 60;
    d.inBed = isNum(sl.bed) && isNum(sl.wake) && sl.wake > sl.bed ? sl.wake - sl.bed : null;
    d.eff = d.inBed ? clamp(d.sleepMin / d.inBed, 0, 1) : null;
    const share = (s) => (isNum(s) ? (100 * s) / sl.dur : null);
    d.stages = { deep: share(sl.deep), light: share(sl.light), rem: share(sl.rem) };
    d.restorative = isNum(sl.deep) && isNum(sl.rem) ? (sl.deep + sl.rem) / 60 : null;
  } else {
    d.sleepMin = null;
  }
  d.need = needForNight(i, days, S);
  d.perf = sl ? clamp((100 * d.sleepMin) / d.need.total, 0, 100) : null;

  // Regelmäßigkeit (SRI, 7 und 14 Tage) und eigener Schlaf-Score mit Beiträgern
  d.sleepIv = asleepIntervals(sl);
  d.sriAgree = d.sleepIv && days[i - 1]?.sleepIv ? sriAgree(days[i - 1].sleepIv, d.sleepIv) : null;
  d.sri = sriWindow(days, i, 7, d);
  d.sri14 = sriWindow(days, i, 14, d);
  d.stageBase = stageBaseline(days, i);
  d.sleepScore = sl ? sleepScore(d, { days }) : null;

  // Basiswerte der letzten 30 Tage (ohne heute). HRV erst ab 5 eigenen Nächten – vorher „lernt noch“
  // (kein Garmin-Normalband als Ersatz: Puls rechnet jede Bewertung selbst)
  const lnHist = win(30, (x) => (x.hrv ? Math.log(x.hrv) : null));
  const hrvBase = lnHist.length >= 5 ? { mean: mean(lnHist), sd: Math.max(0.06, sd(lnHist) ?? 0.06), n: lnHist.length, src: 'own' } : null;
  const rhrBase = rhrHist.length >= 5 ? { mean: mean(rhrHist), sd: Math.max(2, sd(rhrHist)) } : null;
  const respHist = win(30, (x) => x.resp);
  const respBase = respHist.length >= 5 ? { mean: mean(respHist), sd: sd(respHist) } : null;
  d.base = { hrv: hrvBase, rhr: rhrBase, resp: respBase, calibrating: lnHist.length < 14, hrvDays: lnHist.length };

  // Recovery
  const comps = [];
  if (d.hrv != null && hrvBase) {
    const z = clamp((Math.log(d.hrv) - hrvBase.mean) / hrvBase.sd, -3, 3);
    comps.push({ key: 'hrv', w: 0.5, z, score: P(z), value: d.hrv, ref: Math.exp(hrvBase.mean) });
  }
  if (d.rhr != null && rhrBase) {
    const z = clamp((rhrBase.mean - d.rhr) / rhrBase.sd, -3, 3);
    comps.push({ key: 'rhr', w: 0.2, z, score: P(z), value: d.rhr, ref: rhrBase.mean });
  }
  if (sl) {
    // Eigene Schlafqualität (nicht Garmins Schlaf-Score): Effizienz und Anteil Tief- + REM-Schlaf
    const effQ = d.eff != null ? clamp((d.eff - 0.75) / 0.2, 0, 1) : 0.7;
    const restor = isNum(d.stages?.deep) && isNum(d.stages?.rem) ? d.stages.deep + d.stages.rem : null;
    const resQ = restor != null ? clamp((restor - 25) / 20, 0, 1) : effQ;
    const quality = 100 * (0.6 * effQ + 0.4 * resQ);
    comps.push({ key: 'sleep', w: 0.3, score: 0.7 * d.perf + 0.3 * quality, value: d.sleepMin, ref: d.need.total, quality });
  }
  const penalties = [];
  if (d.resp != null && respBase) {
    const delta = d.resp - respBase.mean;
    d.respDelta = delta;
    if (delta > 0.7) penalties.push({ key: 'resp', points: Math.min(15, (delta - 0.7) * 15), delta });
  }
  if (d.skinTemp != null && d.skinTemp > 0.5) {
    penalties.push({ key: 'temp', points: Math.min(10, (d.skinTemp - 0.5) * 20), delta: d.skinTemp });
  }
  d.comps = comps;
  d.penalties = penalties;
  if (comps.some((c) => c.key === 'hrv' || c.key === 'sleep')) {
    const w = comps.reduce((s, c) => s + c.w, 0);
    const raw0 = comps.reduce((s, c) => s + c.w * c.score, 0) / w;
    const pen = penalties.reduce((s, p) => s + p.points, 0);
    d.recovery = Math.round(clamp(raw0 - pen, 1, 99));
    d.recoveryPartial = !comps.some((c) => c.key === 'hrv');
  } else {
    d.recovery = null;
  }
  d.zone = zoneOf(d.recovery);

  // Warnsignale (Infekt, Überlastung, Alkohol …)
  const hrvComp = comps.find((c) => c.key === 'hrv');
  d.flags = {
    rhrUp: !!(rhrBase && d.rhr != null && d.rhr - rhrBase.mean >= Math.max(3, 1.5 * rhrBase.sd)),
    hrvDown: !!(hrvComp && hrvComp.z <= -1.5),
    respUp: !!(d.respDelta != null && d.respDelta >= 1.0),
    tempUp: !!(d.skinTemp != null && d.skinTemp >= 0.5),
  };
  d.alarm = Object.values(d.flags).filter(Boolean).length >= 2;

  // Trainingslast: akut (7 Tage) zu chronisch (28 Tage), ohne heute
  const acute = win(7, (x) => x.trimp);
  const chronic = win(28, (x) => x.trimp);
  d.load =
    acute.length >= 4 && chronic.length >= 14 && mean(chronic) > 0
      ? { acute: mean(acute), chronic: mean(chronic), ratio: mean(acute) / mean(chronic) }
      : null;

  setTarget(d);

  // Trends inkl. heute
  const span = (n, f) => {
    const out = [];
    for (let k = Math.max(0, i - n + 1); k < i; k++) {
      const v = f(days[k]);
      if (isNum(v)) out.push(v);
    }
    const v = f(d);
    if (isNum(v)) out.push(v);
    return out;
  };
  const ln7 = span(7, (x) => (x.hrv ? Math.log(x.hrv) : null));
  d.hrv7 = ln7.length >= 4 ? Math.exp(mean(ln7)) : null;
  const ln60 = win(60, (x) => (x.hrv ? Math.log(x.hrv) : null));
  if (ln60.length >= 21 && d.hrv7) {
    const m = mean(ln60);
    const s = sd(ln60);
    d.hrvNormal = [Math.exp(m - 0.5 * s), Math.exp(m + 0.5 * s)];
    d.hrvTrend = d.hrv7 < d.hrvNormal[0] ? 'low' : d.hrv7 > d.hrvNormal[1] ? 'high' : 'normal';
  }
  const rhr3 = span(3, (x) => x.rhr);
  d.rhr3 = rhr3.length >= 2 ? mean(rhr3) : null;

  // Schlafschuld als Speicher (Basis − Schlaf − Nickerchen, verblasst jede Nacht): dieselbe Größe wie der Zuschlag im Bedarf
  const prev = days[i - 1];
  d.debtRaw = debtStep(prev?.debtRaw ?? 0, S.sleepNeed, d.sleepMin, napMin(prev?.raw?.sleep));
  let counted = 0;
  for (let k = Math.max(0, i - 6); k <= i; k++) if ((k === i ? d : days[k]).sleepMin != null) counted++;
  d.sleepDebt = counted >= 3 ? Math.max(0, Math.round(d.debtRaw)) : null;

  return d;
}

/** Infekt-Frühwarnung (zweiter Durchlauf, lernendes Modell): bei deutlichen Frühzeichen nie „voll erholt“. */
function applyIllness(days, illness) {
  const fit = Infekt.fitIllness(days, illness || {});
  days.forEach((d, i) => {
    d.ill = fit.days[i];
    if (d.recovery != null && d.ill.level >= 2) {
      const cap = d.ill.level >= 3 ? 33 : 55;
      if (d.recovery > cap) {
        d.recoveryRaw = d.recovery;
        d.recovery = cap;
        d.zone = zoneOf(cap);
        setTarget(d);
      }
    }
  });
  return fit.model;
}

// ---------------------------------------------------------------- Infekt-Frühwarnung

export const ILL_LEVELS = Infekt.LEVEL_LABELS;
export const ILL_LABELS = { rhr: 'Ruhepuls', hrv: 'HRV', resp: 'Atemfrequenz', temp: 'Hauttemperatur', spo2: 'Sauerstoffsättigung', feel: 'Dein Gefühl' };
export { illnessBlock } from './infekt.js';

/**
 * Infekt-Radar für einen Tag: das lernende Modell (model.illness, d.ill) plus deine Angabe
 * „angeschlagen“ (Gefühl heute oder „krank“ im Morgen-Check) – Symptome zählen wie in DETECT (Quer 2021)
 * stark: Chance × 6.
 */
export function illnessRisk(model, i = model.days.length - 1, { feel = null, journal = {} } = {}) {
  const d = model.days[i];
  const ill = d.ill || { p: null, level: 0, signals: [], against: [], confounders: [], modifiers: [], match: null };
  const m = model.illness || null;
  const th = m?.levels || [0.075, 0.15, 0.4];
  const yesterday = addDays(d.date, -1);
  const symptoms = feel === 'sick' || !!journal?.[yesterday]?.krank || !!journal?.[d.date]?.krank;
  let p = ill.p;
  // Symptome: Chance × 6, mindestens „erhöht“ – wer sich krank fühlt, ist es meist auch
  if (symptoms) p = Math.max(th[1], p == null ? 0.6 : 1 / (1 + Math.exp(-(Math.log(p / (1 - p)) + Math.log(6)))));
  const level = p == null ? 0 : p >= th[2] ? 3 : p >= th[1] ? 2 : p >= th[0] ? 1 : 0;
  const signals = [...(ill.signals || [])];
  if (symptoms) signals.unshift({ key: 'feel', label: ILL_LABELS.feel, pts: 3, text: feel === 'sick' ? 'Du fühlst dich angeschlagen' : 'Im Morgen-Check: krank / angeschlagen', value: null });
  const advice =
    level >= 3
      ? ['Heute kein Training – Ruhe ist jetzt das beste Training.', 'Viel trinken, früh ins Bett, Alkohol meiden.', 'Fieber, Atemnot oder Brustschmerz: ärztlich abklären. Erst 1–2 Tage nach den Symptomen wieder locker anfangen.']
      : level >= 2
        ? ['Heute höchstens locker bewegen (Rad oder Spaziergang, Puls niedrig) – kein Gym-Volumen.', 'Viel trinken, 30–60 Min. früher schlafen.', 'Morgen früh schaut Puls wieder nach.']
        : level >= 1
          ? ['Training ist okay, aber nicht ans Limit gehen.', 'Achte heute auf Schlaf und Flüssigkeit.']
          : [];
  const note = ill.confounders?.length ? `Herausgerechnet: ${ill.confounders.map((c) => c.text).join('; ')}.` : null;
  return {
    level,
    label: ILL_LEVELS[level],
    p,
    rel: p != null && m ? p / m.base : null,
    score: p == null ? 0 : Math.round(p * 100),
    signals,
    against: ill.against || [],
    confounders: ill.confounders || [],
    modifiers: ill.modifiers || [],
    match: ill.match || null,
    calibrating: ill.calibrating,
    symptoms,
    advice,
    note,
    history: m,
    date: d.date,
  };
}

// ---------------------------------------------------------------- Gesamtauswertung

export const MAX_DAYS = 800; // mehr als der Abruf speichert (730) – schützt vor Endlos-Schleifen bei kaputten Schlüsseln

const isObj = (x) => !!x && typeof x === 'object' && !Array.isArray(x);
const isPair = (p) => Array.isArray(p) && isNum(p[0]) && isNum(p[1]);
const isLevel = (l) => isPair(l) && [0, 1, 2, 3].includes(l[2]); // [Start, Ende, 0 Tief/1 Leicht/2 REM/3 Wach]

/**
 * Garmins eigene Bewertungen, die ältere Abrufe gespeichert haben (Schlaf-Score, Schlafbedarf, Body Battery, HRV-Status und
 * -Normalband, Trainingslast/-effekt, VO₂max, Laktatschwelle). Puls rechnet jede Bewertung selbst – sie fallen weg.
 */
const GARMIN_SCORES = { sleep: ['score', 'bb', 'need', 'needActual'], hrv: ['status', 'low', 'high'], stressDay: ['bb'], acts: ['load', 'te', 'ate'], profile: ['vo2max', 'lthr'] };
const without = (obj, keys) => Object.fromEntries(Object.entries(obj).filter(([k]) => !keys.includes(k)));

function dropGarminScores(day) {
  let d = day;
  for (const f of ['sleep', 'hrv', 'stressDay']) {
    if (isObj(d[f]) && GARMIN_SCORES[f].some((k) => k in d[f])) d = { ...d, [f]: without(d[f], GARMIN_SCORES[f]) };
  }
  if (isObj(d.stats) && Object.keys(d.stats).some((k) => k.startsWith('bb'))) d = { ...d, stats: Object.fromEntries(Object.entries(d.stats).filter(([k]) => !k.startsWith('bb'))) };
  if (Array.isArray(d.acts) && d.acts.some((a) => GARMIN_SCORES.acts.some((k) => k in a))) d = { ...d, acts: d.acts.map((a) => without(a, GARMIN_SCORES.acts)) };
  return d;
}

/** Liste säubern: nur passende Einträge; keine Liste → Feld weg. */
function cleanList(obj, key, ok) {
  if (!isObj(obj) || !(key in obj)) return obj;
  const { [key]: list, ...rest } = obj;
  return Array.isArray(list) ? { ...rest, [key]: list.filter(ok) } : rest;
}

/**
 * Entschlüsselte Daten vor der Auswertung prüfen: nur echte Tage bis morgen (JJJJ-MM-TT), jeder Tag ein Objekt,
 * Aktivitäten, Schlafphasen und Tagesverläufe als Listen, keine Garmin-Bewertungen. Alles andere bleibt unverändert.
 * Kein Objekt → Fehler BAD_DATA.
 */
export function sanitizeStore(store, { now = new Date() } = {}) {
  if (!isObj(store)) throw new Error('BAD_DATA');
  const pad2 = (n) => String(n).padStart(2, '0');
  const tomorrow = addDays(`${now.getFullYear()}-${pad2(now.getMonth() + 1)}-${pad2(now.getDate())}`, 1);
  const days = {};
  for (const [k, raw] of Object.entries(isObj(store.days) ? store.days : {})) {
    if (!isDayKey(k) || k > tomorrow || !isObj(raw)) continue;
    let d = raw;
    // Teilbereiche, die der Abruf immer als Objekt schreibt: sonst weg (statt „NaN“ in den Karten)
    for (const f of ['sleep', 'hrv', 'stats', 'hr', 'stressDay']) {
      if (f in d && !isObj(d[f])) {
        const { [f]: _, ...rest } = d;
        d = rest;
      }
    }
    if ('acts' in d) d = { ...d, acts: Array.isArray(d.acts) ? d.acts.filter(isObj) : [] };
    d = dropGarminScores(d);
    if (isObj(d.sleep)) d = { ...d, sleep: cleanList(d.sleep, 'levels', isLevel) };
    if (isObj(d.hr)) d = { ...d, hr: cleanList(d.hr, 'series', isPair) };
    if (isObj(d.stressDay)) d = { ...d, stressDay: cleanList(d.stressDay, 'stress', isPair) };
    days[k] = d;
  }
  const out = { ...store, days };
  if (isObj(store.profile) && GARMIN_SCORES.profile.some((k) => k in store.profile)) out.profile = without(store.profile, GARMIN_SCORES.profile);
  if ('illness' in store) {
    const ill = store.illness;
    if (!isObj(ill)) delete out.illness;
    else {
      out.illness = { ...ill };
      for (const [key, ok] of [['pos', isObj], ['neg', (x) => typeof x === 'string'], ['cal', isObj]]) {
        if (key in ill) out.illness[key] = Array.isArray(ill[key]) ? ill[key].filter(ok) : [];
      }
    }
  }
  return out;
}

export function analyze(store, userSettings = {}) {
  const keys = Object.keys(store?.days || {}).filter(isDayKey).sort();
  if (!keys.length) return { empty: true, status: store?.status || null, generated: store?.generated || null };
  const lastKey = keys[keys.length - 1];
  const oldest = addDays(lastKey, -(MAX_DAYS - 1));
  const dates = [];
  for (let d = keys[0] < oldest ? oldest : keys[0]; d <= lastKey && dates.length < MAX_DAYS; d = addDays(d, 1)) dates.push(d);
  const raws = dates.map((date) => store.days[date] || {});
  const S = resolveSettings(userSettings, store.profile || {}, raws, Number(dates[dates.length - 1].slice(0, 4)));
  // Schlafbedarf aus deinen freien Nächten lernen (Garmins Schlafbedarf zählt nicht – Puls rechnet selbst)
  const nights = raws.map((raw, i) => {
    const sl = isObj(raw.sleep) ? raw.sleep : null;
    return { date: dates[i], sleepMin: sl && isNum(sl.dur) ? sl.dur / 60 : null, wake: isNum(sl?.wake) ? sl.wake : null, nap: napMin(sl) };
  });
  const learned = learnSleepBase(nights, { illness: store.illness });
  S.sleepNeedAuto = learned.base;
  S.sleepNeed = S.sleepBase.manual ? S.sleepNeed : learned.base;
  S.sleepBase = { ...learned, base: S.sleepNeed, learned: learned.base, manual: S.sleepBase.manual };
  const days = [];
  dates.forEach((date, i) => days.push(computeDay(i, date, raws[i], days, S)));
  const illness = applyIllness(days, store.illness);
  return {
    empty: false,
    settings: S,
    days,
    illness,
    index: Object.fromEntries(dates.map((d, i) => [d, i])),
    generated: store.generated || null,
    status: store.status || null,
    profile: store.profile || {},
    influences: computeInfluences(days),
  };
}

// ---------------------------------------------------------------- Schlafenszeit

export function bedtimePlan(model, i) {
  const { days, settings: S } = model;
  const d = days[i];
  // Heute ist noch nicht vorbei: Puls rechnet mit mindestens der Mitte deines Ziel-Strains
  let strain = d.strain;
  let strainFrom = 'actual';
  if (i === days.length - 1 && d.target) {
    const mid = (d.target.low + d.target.high) / 2;
    if (!isNum(strain) || strain < mid) {
      strain = mid;
      strainFrom = 'target';
    }
  }
  const need = { ...needForNight(i + 1, days, S, { strain }), strainFrom };
  const tomorrow = addDays(d.date, 1);
  const weekend = isWeekend(tomorrow);
  const recent = days.slice(Math.max(0, i - 27), i + 1).filter((x) => isNum(x.sleep?.wake));
  let wake;
  let wakeSource;
  if (S.wakeTime) {
    wake = parseClock(S.wakeTime);
    wakeSource = 'setting';
  } else {
    const same = recent.filter((x) => isWeekend(x.date) === weekend).map((x) => x.sleep.wake);
    if (same.length >= 3) wake = median(same);
    else if (recent.length) wake = median(recent.map((x) => x.sleep.wake));
    else wake = 420;
    wakeSource = 'auto';
  }
  wake = Math.round(wake);
  const effs = days.slice(Math.max(0, i - 13), i + 1).map((x) => x.eff).filter(isNum);
  const eff = clamp(effs.length ? median(effs) : 0.9, 0.8, 0.97);
  const options = [
    { key: 'peak', label: 'Optimal', pct: 100 },
    { key: 'perform', label: 'Gut', pct: 85 },
    { key: 'min', label: 'Minimum', pct: 70 },
  ].map((o) => {
    const sleepMin = Math.round((need.total * o.pct) / 100);
    // ganze Minuten, damit nirgends „22:60“ entsteht
    return { ...o, sleepMin, bed: Math.round(wake - sleepMin / eff - 10) };
  });
  // bed/late/wake: Minuten relativ zu Mitternacht nach ``date`` (−60 = 23:00 am Abend davor)
  return { date: d.date, need, wake, wakeSource, eff, weekend, options, bed: options[0].bed, late: options[1].bed };
}

/**
 * Wo du heute Abend stehst: vor der geplanten Zeit („plan“), danach bis „spätestens“ („now“: jetzt ins Bett),
 * danach („late“) wie viel Schlaf bis zum Aufstehen noch möglich ist (``left`` Min.).
 * ``p`` = { date, bed, late, wake, eff } wie aus bedtimePlan · ``now`` = { date: 'JJJJ-MM-TT', minutes } Ortszeit.
 * Ohne eigene Abhängigkeiten – das iPhone-Widget nutzt genau diese Funktion.
 */
export function bedtimeStatus(p, now) {
  if (!p || !now || typeof p.date !== 'string' || typeof now.date !== 'string') return null;
  const next = new Date(p.date + 'T12:00:00Z');
  next.setUTCDate(next.getUTCDate() + 1);
  const rel = now.date === p.date ? now.minutes - 1440 : now.date === next.toISOString().slice(0, 10) ? now.minutes : null;
  if (rel == null || rel >= p.wake - 30) return null;
  if (rel < p.bed) return { key: 'plan', rel };
  if (rel < p.late) return { key: 'now', rel };
  return { key: 'late', rel, left: Math.max(0, Math.round(((p.wake - rel - 10) * p.eff) / 5) * 5) };
}

/** Schlafenszeit als Text – für App, Abendbericht, Push und Widget gleich. ``now`` wie bei bedtimeStatus (ohne: Plan). */
export function bedtimeText(plan, now = null) {
  const st = bedtimeStatus(plan, now);
  const need = fmtDur(plan.need.total);
  if (st?.key === 'now') {
    return { key: 'now', title: `Jetzt ins Bett – spätestens ${fmtClock(plan.late)}`, sub: `Geplant war ${fmtClock(plan.bed)} für ${need} Std. Schlaf`, line: `Jetzt ins Bett – spätestens ${fmtClock(plan.late)}.` };
  }
  if (st?.key === 'late') {
    return { key: 'late', title: `Noch ${fmtDur(st.left)} Std. Schlaf möglich`, sub: `Am besten gleich ins Bett · Aufstehen ${fmtClock(plan.wake)}`, line: `Noch ${fmtDur(st.left)} Std. Schlaf möglich – am besten gleich ins Bett.`, left: st.left };
  }
  return { key: 'plan', title: `Ins Bett um ${fmtClock(plan.bed)}`, sub: `${need} Std. Schlaf · spätestens ${fmtClock(plan.late)}`, line: `Ins Bett um ${fmtClock(plan.bed)} für ${need} Std. Schlaf.` };
}

/** Wie Puls deinen Schlafbedarf kennt – für App und Coach: „7:50 – gelernt aus 23 Nächten“. */
export function sleepBaseText(S) {
  const b = S?.sleepBase;
  if (!b) return null;
  if (b.manual) return { short: `${fmtDur(b.base)} Std. – von dir eingestellt`, prior: false };
  if (b.n >= 10) return { short: `${fmtDur(b.base)} Std. – gelernt aus ${b.n} freien Nächten`, prior: false };
  const n = b.n === 1 ? 'einer freien Nacht' : `${b.n} freien Nächten`;
  return { short: b.n ? `${fmtDur(b.base)} Std. – noch nah am Startwert 8 Std. (erst aus ${n})` : `${fmtDur(b.base)} Std. – Startwert, noch keine freie Nacht`, prior: true };
}

// ---------------------------------------------------------------- Coach

const PLANS = {
  green: {
    laufen: 'Intervalle oder Tempolauf, z. B. 5 × 4 Min. in Zone 4 ({z4}) mit 3 Min. Trabpause.',
    rad: 'Intervalle auf dem Rad, z. B. 4 × 8 Min. in Zone 4 ({z4}) mit 4 Min. locker dazwischen.',
    kraft: 'Schweres Krafttraining: Grundübungen mit 3–6 Wiederholungen, volle Intensität möglich.',
    mix: 'Harte Einheit möglich: Intervalle in Zone 4 ({z4}) oder schweres Krafttraining.',
  },
  yellow: {
    laufen: 'Lockerer Dauerlauf 40–60 Min. in Zone 2 ({z2}). Keine Intervalle.',
    rad: 'Grundlagenfahrt 60–90 Min. in Zone 2 ({z2}).',
    kraft: 'Moderates Krafttraining: 8–12 Wiederholungen, 2 Wiederholungen Reserve lassen.',
    mix: 'Moderat trainieren: Zone 2 ({z2}) oder Kraft mit Reserve. Keine Maximalbelastung.',
  },
  red: {
    laufen: 'Heute kein Lauftraining. 20–40 Min. Spaziergang, Puls unter {z1top}.',
    rad: 'Höchstens 30–45 Min. ganz locker rollen, Puls unter {z1top}.',
    kraft: 'Kein schweres Krafttraining. Mobility und Dehnen, 20–30 Min.',
    mix: 'Aktive Erholung: Spaziergang, Mobility oder Dehnen. Puls unter {z1top} halten.',
  },
};

const HEADLINES = {
  green: 'Bereit für Belastung – gib heute Gas.',
  yellow: 'Solide – trainiere moderat.',
  red: 'Erholung hat heute Vorrang.',
};

/** Trainings-Coach eines Tages. isToday = false: Tag ist vorbei – Ergebnis statt „Noch …“. */
export function buildCoach(model, i, { isToday = true } = {}) {
  const d = model.days[i];
  const S = model.settings;
  const zones = hrZones(d.rhrRef, S.maxHr);
  const range = (z) => `${zones[z - 1].lo}–${zones[z - 1].hi} bpm`;
  if (d.recovery == null) {
    return {
      state: 'nodata',
      headline: 'Noch keine Schlafdaten.',
      text: 'Öffne kurz Garmin Connect, damit die Uhr synchronisiert – Puls holt die Daten dann automatisch.',
    };
  }
  const zone = d.alarm ? 'red' : d.zone;
  const plan = PLANS[zone][S.sport]
    .replace('{z1top}', `${zones[0].hi} bpm`)
    .replace('{z2}', range(2))
    .replace('{z4}', range(4));

  const notes = [];
  if (d.target.notes.includes('alarm')) {
    notes.push('Mehrere Körperwerte auffällig – schone dich heute.');
  }
  if (d.target.notes.includes('spike')) {
    notes.push('Deine Last ist stark gestiegen – Ziel gesenkt.');
  } else if (d.target.notes.includes('high')) {
    notes.push('Last steigt schnell – Ziel leicht gesenkt.');
  } else if (d.target.notes.includes('low')) {
    notes.push('Zuletzt wenig trainiert – heute ist mehr drin.');
  }

  let remaining = null;
  const current = d.strain ?? 0;
  if (!isToday) {
    const { low, high } = d.target;
    const word = current < low ? (low - current <= 1.5 ? 'knapp unter Ziel' : 'unter Ziel') : current > high ? (current - high <= 1.5 ? 'knapp über Ziel' : 'über Ziel') : 'im Ziel';
    remaining = { done: true, past: true, short: `Ergebnis ${de(current)}`, text: `Ergebnis: ${de(current)} – ${word} ${de(low)}–${de(high)}.` };
  } else if (current < d.target.low) {
    const delta = trimpFromStrain(d.target.low) - trimpFromStrain(current);
    remaining = {
      z2: minutesFor(delta, 0.65, S.sex),
      z4: minutesFor(delta, 0.85, S.sex),
      short: `noch ${minutesFor(delta, 0.65, S.sex)} Min. Zone 2`,
      text: `Noch ca. ${minutesFor(delta, 0.65, S.sex)} Min. in Zone 2 (${range(2)}) oder ${minutesFor(delta, 0.85, S.sex)} Min. in Zone 4 (${range(4)}).`,
    };
  } else if (current > d.target.high) {
    remaining = { done: true, short: 'Ziel überschritten', text: 'Über dem Zielbereich – ab jetzt Erholung.' };
  } else {
    remaining = { done: true, short: 'Ziel erreicht', text: 'Im Zielbereich – Training für heute erledigt.' };
  }

  return { state: zone, headline: d.alarm ? 'Warnsignale – heute Pause.' : HEADLINES[zone], plan, notes, remaining, zones };
}

// ---------------------------------------------------------------- Erkenntnisse des Tages

export function buildInsights(model, i, journal = null) {
  const d = model.days[i];
  const days = model.days;
  const out = [];
  const add = (tone, title, text, prio = 5) => out.push({ tone, title, text, prio });

  // Verhalten von gestern (Morgen-Check) mit gemessenem Effekt verknüpfen
  const yAnswers = journal?.[addDays(d.date, -1)];
  if (yAnswers?._done && d.recovery != null) {
    const impacts = journalImpacts(model, journal).filter((x) => !x.pending && yAnswers[x.id] && Math.abs(x.diff) >= 3);
    for (const x of impacts.slice(0, 2)) {
      add(x.diff < 0 ? 'warn' : 'good', `${x.label} gestern`, `Kostet dich im Schnitt ${Math.abs(Math.round(x.diff))} % Recovery.`.replace('Kostet', x.diff < 0 ? 'Kostet' : 'Bringt'), x.diff < 0 ? 2 : 6);
    }
  }

  if (d.alarm) {
    const parts = [];
    if (d.flags.rhrUp) parts.push(`Ruhepuls ${signed(d.rhr - d.base.rhr.mean)}`);
    if (d.flags.hrvDown) parts.push(`HRV ${signed(100 * (d.hrv / Math.exp(d.base.hrv.mean) - 1))} %`);
    if (d.flags.respUp) parts.push(`Atmung ${signed(d.respDelta, 1)}`);
    if (d.flags.tempUp) parts.push(`Temperatur ${signed(d.skinTemp, 1)} °C`);
    add('bad', 'Warnsignal: Infekt oder Überlastung?', `${parts.join(', ')}. Heute schonen, viel trinken, früh schlafen.`, 0);
  } else if (d.flags.rhrUp) {
    add('warn', 'Ruhepuls erhöht', `${d.rhr} bpm, ${signed(d.rhr - d.base.rhr.mean)} über normal. Oft: spätes Essen, Alkohol, Stress.`, 2);
  }
  if (d.flags.respUp && !d.alarm) {
    add('warn', 'Atemfrequenz erhöht', `${signed(d.respDelta, 1)} Atemzüge/Min. über normal – ein Infekt kündigt sich oft so an.`, 2);
  }

  if (d.hrvTrend === 'low') {
    let streak = 0;
    for (let k = i; k >= 0 && days[k].hrvTrend === 'low'; k--) streak++;
    add(streak >= 3 ? 'bad' : 'warn', 'HRV-Trend zu niedrig', `${streak > 1 ? `Seit ${streak} Tagen` : 'Gerade'} unter deinem Normalbereich – Zeichen für Ermüdung. 1–2 lockere Tage einplanen.`, 1);
  } else if (d.hrvTrend === 'high') {
    add('good', 'HRV-Trend stark', 'Über deinem Normalbereich – du verkraftest die Belastung gut.', 6);
  }

  if (d.load) {
    const r = d.load.ratio;
    if (r > 1.5) add('bad', 'Belastungsspitze', `${Math.round((r - 1) * 100)} % mehr Last als üblich – Verletzungsrisiko steigt.`, 1);
    else if (r > 1.3) add('warn', 'Belastung steigt schnell', 'Erst weiter steigern, wenn deine HRV mitzieht.', 3);
    else if (r >= 0.8) add('good', 'Trainingslast optimal', 'Genau im richtigen Bereich für Fortschritt.', 8);
    else add('info', 'Weniger Training als üblich', 'Bei guter Recovery darfst du wieder steigern.', 7);
  }

  if (d.sleep) {
    if (d.perf < 85) add('warn', 'Zu wenig Schlaf', `${fmtDur(d.sleepMin)} von ${fmtDur(d.need.total)} Std. geschafft (${pct(d.perf)}).`, 3);
    const beds = days.slice(Math.max(0, i - 28), i).map((x) => x.sleep?.bed).filter(isNum);
    if (beds.length >= 7 && isNum(d.sleep.bed)) {
      const late = d.sleep.bed - median(beds);
      if (late >= 45) add('info', 'Später eingeschlafen', `${fmtDurLong(late)} später als üblich.`, 6);
    }
    // Tief und REM gegen deine eigene Basis (keine festen Grenzen: am Handgelenk wären das Dauerwarnungen)
    const low = (key) => {
      const b = d.stageBase?.[key];
      const v = d.stages?.[key];
      return hasStages(d.sleep) && isNum(v) && b && b.own >= 7 && (v - b.mean) / b.sd <= -1.5 ? Math.round(b.mean) : null;
    };
    const deepRef = low('deep');
    const remRef = low('rem');
    if (deepRef != null) add('info', 'Weniger Tiefschlaf als sonst', `${pct(d.stages.deep)} statt sonst ${deepRef} %. Hilft: kühles Zimmer, kein Alkohol oder Sport spät abends.`, 6);
    if (remRef != null) add('info', 'Weniger REM-Schlaf als sonst', `${pct(d.stages.rem)} statt sonst ${remRef} %. REM kommt vor allem morgens – länger schlafen hilft.`, 7);
    const sc = d.sleepScore;
    // Score-Warnung nur, wenn der Grund nicht schon „Zu wenig Schlaf“ ist (sonst zweimal dieselbe Aussage)
    if (sc && sc.value < 55 && sc.top && !(sc.top.key === 'dur' && d.perf < 85)) add('warn', `Schlaf-Score ${sc.value} – ${sc.label}`, `Größter Abzug: ${sc.top.why}.`, 3);
  }
  if (d.sleepDebt != null) {
    if (d.sleepDebt >= 180) add('warn', 'Schlafschuld', `Dir fehlen ${fmtDurLong(d.sleepDebt)} Schlaf – dein Bedarf steigt deshalb um ${debtExtra(d.debtRaw)} Min. Ein paar Abende früher ins Bett.`, 3);
    else if (d.sleepDebt < 30) add('good', 'Kaum Schlafschuld', 'Du hast zuletzt so viel geschlafen, wie du brauchst.', 8);
  }
  if (d.sri != null) {
    if (d.sri < 60) add('warn', 'Unregelmäßiger Schlaf', `Schlaf-Regelmäßigkeit (SRI) ${d.sri} von 100 – Ziel ab ${SRI_GOAL}. Jeden Tag ähnliche Einschlaf- und Aufstehzeiten verbessern HRV und Tiefschlaf.`, 4);
    else if (d.sri >= 85) add('good', 'Sehr regelmäßiger Schlaf', `SRI ${d.sri} – einer der stärksten Hebel für gute Recovery.`, 8);
  }

  const y = days[i - 1];
  if (y && d.sleep && isNum(d.sleep.bed)) {
    const late = y.acts.filter((a) => {
      const start = parseClock(a.start);
      return start != null && start + a.dur / 60 - 1440 > d.sleep.bed - 180;
    });
    if (late.length && d.comps.find((c) => c.key === 'hrv')?.z < -0.5) {
      add('info', 'Training zu spät', `Gestern ${late[0].start} Uhr – deine HRV ist heute niedriger. Lieber früher trainieren.`, 5);
    }
  }
  if (y?.stats?.stress >= 45) add('info', 'Stressiger Tag gestern', 'Heute 10 Min. Atemübung oder ein Spaziergang ohne Handy.', 6);

  let greens = 0;
  for (let k = i; k >= 0 && days[k].zone === 'green'; k--) greens++;
  if (greens >= 3) add('good', `${greens} grüne Tage in Folge`, 'Gute Phase für harte Trainingsreize.', 7);

  if (d.base.calibrating) add('info', 'Puls lernt dich noch kennen', `${d.base.hrvDays} von 14 Nächten – danach werden die Werte genauer.`, 9);

  return out.sort((a, b) => a.prio - b.prio);
}

// ---------------------------------------------------------------- Einflüsse auf die Recovery

export function computeInfluences(days) {
  const withRec = days.filter((d) => d.recovery != null);
  if (withRec.length < 14) return { ready: false, n: withRec.length };
  const items = [];
  const test = (id, cond, phrase) => {
    const yes = [];
    const no = [];
    for (const d of days) {
      if (d.recovery == null) continue;
      const c = cond(d);
      if (c === true) yes.push(d.recovery);
      else if (c === false) no.push(d.recovery);
    }
    if (yes.length >= 5 && no.length >= 5) {
      const a = mean(yes);
      const b = mean(no);
      if (Math.abs(a - b) >= 4) items.push({ id, diff: a - b, a, b, na: yes.length, nb: no.length, ...phrase(a, b) });
    }
  };
  const prev = (d) => days[d.i - 1];

  const beds = withRec.map((d) => d.sleep?.bed).filter(isNum);
  if (beds.length >= 10) {
    const m = median(beds);
    test('bed', (d) => (isNum(d.sleep?.bed) ? d.sleep.bed < m : null), (a, b) => ({
      title: `Einschlafen vor ${fmtClock(m)}`,
      text: `Wenn du vor ${fmtClock(m)} einschläfst, liegt deine Recovery im Schnitt bei ${pct(a)} – sonst bei ${pct(b)}.`,
    }));
  }
  const lens = withRec.map((d) => d.sleepMin).filter(isNum);
  if (lens.length >= 10) {
    const m = median(lens);
    test('len', (d) => (d.sleepMin != null ? d.sleepMin >= m : null), (a, b) => ({
      title: `Mehr als ${fmtDur(m)} Std. Schlaf`,
      text: `Mit mindestens ${fmtDur(m)} Std. Schlaf liegt deine Recovery bei ${pct(a)}, mit weniger bei ${pct(b)}.`,
    }));
  }
  test('strain', (d) => {
    const s = prev(d)?.strain;
    if (s == null) return null;
    return s >= 14 ? true : s <= 10 ? false : null;
  }, (a, b) => ({
    title: 'Harter Vortag (Strain ≥ 14)',
    text: `Nach harten Tagen liegt deine Recovery bei ${pct(a)}, nach lockeren Tagen (Strain ≤ 10) bei ${pct(b)}.`,
  }));
  test('late', (d) => {
    const p = prev(d);
    if (!p?.acts?.length || !isNum(d.sleep?.bed)) return null;
    return p.acts.some((a) => {
      const st = parseClock(a.start);
      return st != null && st + a.dur / 60 - 1440 > d.sleep.bed - 180;
    });
  }, (a, b) => ({
    title: 'Training weniger als 3 Std. vor dem Schlafen',
    text: `Nach späten Einheiten liegt deine Recovery bei ${pct(a)}, nach früheren Einheiten bei ${pct(b)}.`,
  }));
  test('weekend', (d) => isWeekend(d.date), (a, b) => ({
    title: 'Wochenend-Nächte',
    text: `Nach Freitag- und Samstagnacht liegt deine Recovery bei ${pct(a)}, unter der Woche bei ${pct(b)}.`,
  }));
  const stresses = days.map((d) => d.stats?.stress).filter(isNum);
  if (stresses.length >= 10) {
    const m = median(stresses);
    test('stress', (d) => (isNum(prev(d)?.stats?.stress) ? prev(d).stats.stress > m : null), (a, b) => ({
      title: `Stressiger Vortag (Stress > ${Math.round(m)})`,
      text: `Nach stressigen Tagen liegt deine Recovery bei ${pct(a)}, nach ruhigeren bei ${pct(b)}.`,
    }));
  }
  const steps = days.map((d) => d.stats?.steps).filter(isNum);
  if (steps.length >= 10) {
    const m = median(steps);
    test('steps', (d) => (isNum(prev(d)?.stats?.steps) ? prev(d).stats.steps >= m : null), (a, b) => ({
      title: `Mehr als ${Math.round(m / 100) * 100} Schritte am Vortag`,
      text: `Nach aktiven Tagen liegt deine Recovery bei ${pct(a)}, nach weniger Bewegung bei ${pct(b)}.`,
    }));
  }
  test('sri', (d) => (d.sri == null ? null : d.sri >= SRI_GOAL ? true : d.sri < 65 ? false : null), (a, b) => ({
    title: 'Regelmäßige Schlafzeiten',
    text: `In Wochen mit festem Rhythmus (SRI ab ${SRI_GOAL}) liegt deine Recovery bei ${pct(a)}, bei unregelmäßigem Schlaf (SRI unter 65) bei ${pct(b)}.`,
  }));

  return { ready: true, n: withRec.length, items: items.sort((x, y) => Math.abs(y.diff) - Math.abs(x.diff)) };
}

// ---------------------------------------------------------------- Wochenvergleich

export function weeklySummary(model, i) {
  const agg = (arr) => {
    const vals = (f) => arr.map(f).filter(isNum);
    const zones = arr.map((d) => d.zone);
    return {
      n: arr.length,
      recovery: mean(vals((d) => d.recovery)),
      strain: mean(vals((d) => d.strain)),
      sleep: mean(vals((d) => d.sleepMin)),
      hrv: mean(vals((d) => d.hrv)),
      rhr: mean(vals((d) => d.rhr)),
      green: zones.filter((z) => z === 'green').length,
      yellow: zones.filter((z) => z === 'yellow').length,
      red: zones.filter((z) => z === 'red').length,
    };
  };
  const days = model.days;
  return {
    current: agg(days.slice(Math.max(0, i - 6), i + 1)),
    previous: agg(days.slice(Math.max(0, i - 13), Math.max(0, i - 6))),
  };
}

// ---------------------------------------------------------------- Körper-Check (Vitalwerte)

export function vitals(model, i) {
  const d = model.days[i];
  const days = model.days;
  const hist = (f) => {
    const out = [];
    for (let k = Math.max(0, i - 30); k < i; k++) {
      const v = f(days[k]);
      if (isNum(v)) out.push(v);
    }
    return out;
  };
  const items = [];
  const add = (key, label, unit, value, values, { k, minSd, badHigh = false, badLow = false, digits = 0 }) => {
    if (value == null) return;
    if (values.length < 5) {
      items.push({ key, label, unit, value, digits, status: 'na' });
      return;
    }
    const m = mean(values);
    const s = Math.max(minSd, sd(values));
    const lo = m - k * s;
    const hi = m + k * s;
    const status = value > hi ? 'high' : value < lo ? 'low' : 'ok';
    items.push({ key, label, unit, value, digits, lo, hi, mean: m, status, bad: (status === 'high' && badHigh) || (status === 'low' && badLow) });
  };
  add('hrv', 'HRV', 'ms', d.hrv, hist((x) => x.hrv), { k: 1.5, minSd: 3, badLow: true });
  add('rhr', 'Ruhepuls', 'bpm', d.rhr, hist((x) => x.rhr), { k: 1.5, minSd: 2, badHigh: true });
  add('resp', 'Atemfrequenz', '/Min.', d.resp, hist((x) => x.resp), { k: 2, minSd: 0.4, badHigh: true, digits: 1 });
  add('spo2', 'Blutsauerstoff', '%', d.sleep?.spo2 ?? null, hist((x) => x.sleep?.spo2), { k: 2, minSd: 1, badLow: true });
  if (d.skinTemp != null) {
    const status = d.skinTemp > 0.5 ? 'high' : d.skinTemp < -0.5 ? 'low' : 'ok';
    items.push({ key: 'temp', label: 'Hauttemperatur', unit: '°C', value: d.skinTemp, digits: 1, lo: -0.5, hi: 0.5, mean: 0, status, bad: status === 'high', delta: true });
  }
  const measured = items.filter((x) => x.status !== 'na');
  return { items, outside: items.filter((x) => x.bad).length, measured: measured.length };
}

// ---------------------------------------------------------------- Statistiken vs. 30 Tage

export function keyStats(model, i, { partial = false } = {}) {
  const d = model.days[i];
  const dayTotals = new Set(['strain', 'kcal', 'steps']);
  const days = model.days;
  const avg = (f) => {
    const v = [];
    for (let k = Math.max(0, i - 30); k < i; k++) {
      const x = f(days[k]);
      if (isNum(x)) v.push(x);
    }
    return v.length >= 5 ? mean(v) : null;
  };
  const rows = [
    ['hrv', 'HRV', 'ms', (x) => x.hrv, true, 0],
    ['rhr', 'Ruhepuls', 'bpm', (x) => x.rhr, false, 0],
    ['resp', 'Atemfrequenz', '/Min.', (x) => x.resp, false, 1],
    ['perf', 'Schlafperformance', '%', (x) => x.perf, true, 0],
    ['sleep', 'Schlafdauer', 'Std.', (x) => x.sleepMin, true, 'dur'],
    ['restorative', 'Erholsamer Schlaf', 'Std.', (x) => x.restorative, true, 'dur'],
    ['strain', 'Strain', '', (x) => x.strain, null, 1],
    ['kcal', 'Kalorien', 'kcal', (x) => x.stats?.kcal, null, 0],
    ['steps', 'Schritte', '', (x) => x.stats?.steps, true, 0],
    ['stress', 'Stress', '', (x) => x.stats?.stress, false, 0],
  ];
  return rows
    .map(([key, label, unit, f, higherBetter, digits]) => {
      const value = f(d);
      if (!isNum(value)) return null;
      const base = avg(f);
      const delta = base == null ? null : value - base;
      const rel = base ? delta / base : 0;
      const trend = delta == null || (partial && dayTotals.has(key)) ? null : Math.abs(rel) < 0.03 ? 'flat' : delta > 0 ? 'up' : 'down';
      const good = higherBetter == null || !trend || trend === 'flat' ? null : (trend === 'up') === higherBetter;
      return { key, label, unit, value, base, trend, good, digits };
    })
    .filter(Boolean);
}

// ---------------------------------------------------------------- Morgen-Check (Journal)

export const JOURNAL_QUESTIONS = [
  { id: 'alkohol', label: 'Alkohol' },
  { id: 'spaetessen', label: 'Spät gegessen' },
  { id: 'koffein', label: 'Koffein nach 14 Uhr' },
  { id: 'bildschirm', label: 'Handy im Bett' },
  { id: 'stress', label: 'Stressiger Tag' },
  { id: 'krank', label: 'Krank / angeschlagen' },
  { id: 'sauna', label: 'Sauna' },
  { id: 'kalt', label: 'Kalte Dusche / Eisbad' },
  { id: 'meditation', label: 'Meditation / Atemübung' },
  { id: 'magnesium', label: 'Magnesium' },
  { id: 'nickerchen', label: 'Nickerchen' },
  { id: 'unterwegs', label: 'Unterwegs / fremdes Bett' },
  { id: 'sex', label: 'Sex' },
];

/** Verhalten an Tag D wirkt auf die Recovery am Morgen von D+1. */
export function journalImpacts(model, journal, questions = JOURNAL_QUESTIONS) {
  const out = [];
  for (const q of questions) {
    const yes = [];
    const no = [];
    for (const [date, answers] of Object.entries(journal || {})) {
      if (!answers?._done) continue;
      const idx = model.index?.[addDays(date, 1)];
      const rec = idx != null ? model.days[idx].recovery : null;
      if (rec == null) continue;
      (answers[q.id] ? yes : no).push(rec);
    }
    if (yes.length >= 3 && no.length >= 3) {
      out.push({ ...q, diff: mean(yes) - mean(no), yes: mean(yes), no: mean(no), ny: yes.length, nn: no.length, solid: yes.length >= 5 && no.length >= 5 });
    } else if (yes.length) {
      out.push({ ...q, pending: true, ny: yes.length, nn: no.length });
    }
  }
  return out.sort((a, b) => (a.pending ? 1 : 0) - (b.pending ? 1 : 0) || Math.abs(b.diff || 0) - Math.abs(a.diff || 0));
}

/** Eigene Fragen des Nutzers ergänzen die festen (ids beginnen mit „c_“). */
export function journalQuestions(custom = []) {
  const extra = (Array.isArray(custom) ? custom : []).filter((q) => q && typeof q.id === 'string' && q.id.startsWith('c_') && typeof q.label === 'string');
  return [...JOURNAL_QUESTIONS, ...extra];
}

/** Wie oft jedes Verhalten in den letzten ``days`` Tagen vorkam (nur beantwortete Tage zählen). */
export function journalTrends(journal, questions, endDate, days = 30) {
  const dates = [];
  for (let k = 1; k <= days; k++) dates.push(addDays(endDate, -k));
  const answered = dates.filter((d) => journal?.[d]?._done);
  return {
    answered: answered.length,
    items: questions
      .map((q) => ({ id: q.id, label: q.label, count: answered.filter((d) => journal[d][q.id]).length }))
      .filter((x) => x.count > 0)
      .sort((a, b) => b.count - a.count),
  };
}

// ---------------------------------------------------------------- Wochenbericht

export function weeklyAssessment(model, i) {
  const w = weeklySummary(model, i);
  const c = w.current;
  const p = w.previous;
  const d = model.days[i];
  const r = d.load?.ratio ?? null;
  let verdict;
  if (c.recovery == null) {
    verdict = { label: 'Zu wenig Daten', tone: 'info', text: 'Für eine Bewertung braucht es mindestens ein paar Nächte mit Recovery.' };
  } else if (r != null && r > 1.3 && p.recovery != null && c.recovery < p.recovery - 5) {
    verdict = { label: 'Überlastet', tone: 'bad', text: 'Deine Belastung steigt, während deine Recovery sinkt. Plane 2–3 lockere Tage und mehr Schlaf ein, bevor du wieder steigerst.' };
  } else if (c.recovery < 45) {
    verdict = { label: 'Erholung nötig', tone: 'warn', text: 'Deine Recovery lag im Schnitt unter 45 %. Am schnellsten hilft mehr und regelmäßigerer Schlaf, dazu weniger Intensität.' };
  } else if (r != null && r < 0.8) {
    verdict = { label: 'Erholungswoche', tone: 'info', text: 'Du hast weniger trainiert als üblich. Wenn du dich fit fühlst, kannst du nächste Woche wieder steigern.' };
  } else if (c.recovery >= 60 && (r == null || r <= 1.3)) {
    verdict = { label: 'Optimal', tone: 'good', text: 'Belastung und Erholung sind im Gleichgewicht – so baust du Fitness auf, ohne dich zu überlasten.' };
  } else {
    verdict = { label: 'Ausgewogen', tone: 'info', text: 'Solide Woche. Mit etwas mehr Schlaf ist mehr Recovery drin.' };
  }
  const bullets = [];
  const span = model.days.slice(Math.max(0, i - 6), i + 1);
  const needs = span.filter((x) => x.sleepMin != null).map((x) => x.need.total - x.need.debt);
  if (c.sleep != null && needs.length) {
    const gap = c.sleep - mean(needs);
    bullets.push(
      gap < -15
        ? `Du hast im Schnitt ${fmtDur(c.sleep)} Std. geschlafen – ${fmtDurLong(-gap)} weniger als du pro Nacht brauchst.`
        : `Du hast im Schnitt ${fmtDur(c.sleep)} Std. geschlafen und damit deinen Bedarf gut gedeckt.`,
    );
  }
  const rec = span.filter((x) => x.recovery != null);
  if (rec.length >= 3) {
    const best = rec.reduce((a, b) => (b.recovery > a.recovery ? b : a));
    const worst = rec.reduce((a, b) => (b.recovery < a.recovery ? b : a));
    const name = (x) => new Date(x.date + 'T12:00:00Z').toLocaleDateString('de-DE', { weekday: 'long', timeZone: 'UTC' });
    bullets.push(`Beste Recovery am ${name(best)} (${best.recovery} %), schwächste am ${name(worst)} (${worst.recovery} %).`);
  }
  if (c.strain != null) {
    const trained = span.filter((x) => x.acts.length).length;
    bullets.push(`${trained} Trainingstag${trained === 1 ? '' : 'e'}, Ø Strain ${de(c.strain)}${p.strain != null ? ` (Vorwoche ${de(p.strain)})` : ''}.`);
  }
  return { ...w, verdict, bullets };
}

// ---------------------------------------------------------------- Puls-Alter (wie Whoops Healthspan)

/** Schätzt ein „biologisches“ Alter aus Fitness, Schlaf und Aktivität der letzten 30 Tage.
 *  Jede Größe verschiebt das Alter um wenige Jahre (gedeckelt), grob nach Studienlage. */
export function healthAge(model, i = model.days.length - 1) {
  const S = model.settings;
  if (!S.birthYear) return null;
  const all = model.days.slice(Math.max(0, i - 29), i + 1);
  const full = model.days.slice(Math.max(0, i - 30), i); // ganze Tage (ohne heute)
  if (all.filter((d) => d.sleep).length < 14) return null;
  const avg = (arr, f) => {
    const v = arr.map(f).filter(isNum);
    return v.length >= 7 ? mean(v) : null;
  };
  const items = [];
  const add = (key, label, value, years, better) => items.push({ key, label, value, years: Math.round(years * 10) / 10, better });

  const rhr = avg(all, (d) => d.rhr);
  if (rhr != null) add('rhr', 'Ruhepuls', `${Math.round(rhr)} bpm`, clamp((rhr - 60) * 0.15, -2.5, 3), 'Regelmäßiges Ausdauertraining senkt den Ruhepuls.');
  const sleepH = avg(all, (d) => (d.sleepMin != null ? d.sleepMin / 60 : null));
  if (sleepH != null) {
    const y = sleepH < 7 ? clamp((7 - sleepH) * 1.2, 0, 3) : sleepH > 9 ? clamp((sleepH - 9) * 1, 0, 2) : -0.5;
    add('sleep', 'Schlafdauer', `${fmtDur(sleepH * 60)} Std.`, y, '7–9 Stunden pro Nacht sind ideal.');
  }
  // Schlafrhythmus: SRI über 30 Tage (UK Biobank: unregelmäßiger Schlaf sagt die Sterblichkeit stärker voraus als die Dauer)
  const sri30 = sriWindow(model.days, i, 30, model.days[i], 14);
  if (sri30 != null) add('sri', 'Schlafrhythmus', `SRI ${sri30}`, clamp((70 - sri30) / 20, -1.5, 1.5), `Jeden Tag ähnliche Einschlaf- und Aufstehzeiten, auch am Wochenende (Ziel: SRI ab ${SRI_GOAL}).`);
  const z13 = avg(full, (d) => (d.zoneMin ? d.zoneMin[0] + d.zoneMin[1] + d.zoneMin[2] : null));
  if (z13 != null) add('z13', 'Zonen 1–3 (Woche)', `${fmtDur(z13 * 7)} Std.`, clamp(1.2 - ((z13 * 7) / 150) * 1.4, -1.5, 1.2), 'Mindestens 2,5 Std. pro Woche mit leicht erhöhtem Puls (zügiges Gehen, lockeres Radeln).');
  const z45 = avg(full, (d) => (d.zoneMin ? d.zoneMin[3] + d.zoneMin[4] : null));
  if (z45 != null) add('z45', 'Zonen 4–5 (Woche)', `${fmtDur(z45 * 7)} Std.`, clamp(0.6 - (z45 * 7) / 40, -1.2, 0.6), 'Ein bis zwei kurze, harte Einheiten (Intervalle) pro Woche halten das Herz jung.');
  if (full.length >= 14) {
    const strengthMin = full.reduce((t, d) => t + d.acts.filter((a) => Sp.activityKind(a) === 'gym').reduce((u, a) => u + (a.dur || 0) / 60, 0), 0);
    const week = (strengthMin * 7) / full.length;
    add('strength', 'Krafttraining (Woche)', `${fmtDur(week)} Std.`, clamp(0.6 - week / 90, -1.2, 0.6), 'Zwei Kraft-Einheiten pro Woche schützen Muskeln, Knochen und Stoffwechsel.');
  }
  const steps = avg(full, (d) => d.stats?.steps);
  if (steps != null) add('steps', 'Schritte', `${Math.round(steps / 100) * 100}/Tag`, clamp(((7000 - steps) / 2000) * 0.7, -1.2, 1.5), 'Ab 7.000–8.000 Schritten am Tag sinkt das Risiko deutlich.');

  if (items.length < 3) return null;
  const diff = items.reduce((t, x) => t + x.years, 0);
  return { age: S.age, pulsAge: Math.round((S.age + diff) * 10) / 10, diff: Math.round(diff * 10) / 10, items: items.sort((a, b) => b.years - a.years) };
}

export const isStrength = (type) => /strength|weight|krafttraining|hiit|functional/i.test(type || '');

/**
 * Tempo des Alterns: wie schnell sich dein Puls-Alter verändert – 1,0 = ein Jahr pro Jahr.
 * Geglättet aus 4 Wochenwerten jetzt gegen 4 Wochenwerte 60 Tage früher.
 */
export function paceOfAging(model, i = model.days.length - 1, back = 60) {
  const at = (k) => {
    const v = [0, 7, 14, 21].map((o) => healthAge(model, k - o)?.pulsAge).filter(isNum);
    return v.length >= 3 ? mean(v) : null;
  };
  if (i - back < 27) return null;
  const now = at(i);
  const then = at(i - back);
  if (now == null || then == null) return null;
  const pace = clamp(1 + ((now - then) * 365) / back / 4, -1, 3);
  return { pace: Math.round(pace * 10) / 10, now: Math.round(now * 10) / 10, then: Math.round(then * 10) / 10, days: back };
}

/** Muskel-Belastung einer Kraft- oder HIIT-Einheit (0–10), aus Dauer und Puls-Belastung (eigener Strain). */
export function muscleLoad(a) {
  if (Sp.activityKind(a) !== 'gym') return null;
  const min = (a.dur || 0) / 60;
  const intensity = isNum(a.strain) ? clamp(a.strain / 14, 0, 1.2) : 0.5;
  const score = clamp((min / 60) * 4 + intensity * 4.5, 0, 10);
  return { score: Math.round(score * 10) / 10, level: score >= 7 ? 'hoch' : score >= 4 ? 'mittel' : 'niedrig' };
}

// ---------------------------------------------------------------- Monatsbericht, Tagesrückblick, Ziele

function windowStats(days) {
  const avg = (f) => {
    const v = days.map(f).filter(isNum);
    return v.length ? mean(v) : null;
  };
  return {
    n: days.length,
    recovery: avg((d) => d.recovery),
    green: days.filter((d) => d.zone === 'green').length,
    hrv: avg((d) => d.hrv),
    rhr: avg((d) => d.rhr),
    sleep: avg((d) => d.sleepMin),
    strain: avg((d) => d.strain),
    steps: avg((d) => d.stats?.steps),
    training: days.filter((d) => d.acts.length).length,
  };
}

/** Monatsbericht: letzte 30 Tage gegen die 30 davor. */
export function monthlyAssessment(model, i = model.days.length - 1) {
  const cur = model.days.slice(Math.max(0, i - 29), i + 1);
  const prev = model.days.slice(Math.max(0, i - 59), Math.max(0, i - 29));
  const c = windowStats(cur);
  const p = windowStats(prev);
  if (c.recovery == null) return null;
  const dRec = p.recovery != null ? c.recovery - p.recovery : null;
  const dHrv = p.hrv != null && c.hrv != null ? (100 * (c.hrv - p.hrv)) / p.hrv : null;
  let verdict;
  if (dRec == null) verdict = { label: 'Erster Monat', tone: 'info', text: 'Ab nächstem Monat siehst du hier den Vergleich zum Vormonat.' };
  else if (dRec >= 4 && (dHrv ?? 0) >= 0) verdict = { label: 'Aufwärtstrend', tone: 'good', text: 'Recovery und HRV steigen – dein Körper verkraftet die Belastung besser als im Vormonat.' };
  else if (dRec <= -4 || (dHrv ?? 0) <= -8) verdict = { label: 'Abwärtstrend', tone: 'warn', text: 'Deine Erholung war schlechter als im Vormonat. Prüfe Schlafdauer, Stress und ob die Belastung zu schnell gestiegen ist.' };
  else verdict = { label: 'Stabil', tone: 'info', text: 'Ähnlich wie im Vormonat – eine gute Basis, um gezielt an einer Stellschraube zu drehen.' };
  const withRec = cur.filter((d) => d.recovery != null);
  const best = withRec.reduce((a, b) => (b.recovery > a.recovery ? b : a), withRec[0]);
  const hard = cur.filter((d) => d.strain != null).reduce((a, b) => (!a || b.strain > a.strain ? b : a), null);
  return { current: c, previous: p, verdict, best: best ? { date: best.date, recovery: best.recovery } : null, hardest: hard ? { date: hard.date, strain: hard.strain } : null };
}

/** Tagesrückblick (abends): Belastung gegen Ziel, Bewegung, Stress und was heute Nacht wichtig ist. ``now`` wie bei bedtimeStatus. */
export function dayReview(model, i = model.days.length - 1, { now = null } = {}) {
  const d = model.days[i];
  if (d.strain == null) return null;
  const st = d.stats || {};
  const items = [];
  let title;
  if (d.target) {
    if (d.strain < d.target.low) title = `Strain ${d.strain.toFixed(1).replace('.', ',')} – unter deinem Ziel`;
    else if (d.strain > d.target.high) title = `Strain ${d.strain.toFixed(1).replace('.', ',')} – über deinem Ziel`;
    else title = `Strain ${d.strain.toFixed(1).replace('.', ',')} – genau im Ziel`;
  } else title = `Strain ${d.strain.toFixed(1).replace('.', ',')}`;
  if (d.acts.length) items.push(`${d.acts.length} ${d.acts.length === 1 ? 'Aktivität' : 'Aktivitäten'}, zusammen ${fmtDurLong(d.acts.reduce((t, a) => t + (a.dur || 0) / 60, 0))}`);
  if (isNum(st.steps)) items.push(`${Math.round(st.steps).toLocaleString('de-DE')} Schritte${isNum(st.stepGoal) ? (st.steps >= st.stepGoal ? ' – Ziel geschafft' : ` – ${Math.round(st.stepGoal - st.steps).toLocaleString('de-DE')} unter Ziel`) : ''}`);
  if (isNum(st.stress)) {
    const lv = stressLevel(st.stress);
    items.push(`Stress Ø ${st.stress} (${lv === 'Ruhe' ? lv : lv.toLowerCase()})`);
  }
  let tonight = null;
  if (i === model.days.length - 1) {
    const plan = bedtimePlan(model, i);
    const t = bedtimeText(plan, now);
    if (t.key === 'now') tonight = `Heute Nacht brauchst du ${fmtDur(plan.need.total)} Std. Schlaf – jetzt ins Bett, spätestens ${fmtClock(plan.late)}.`;
    else if (t.key === 'late') tonight = t.line;
    else tonight = `Heute Nacht brauchst du ${fmtDur(plan.need.total)} Std. Schlaf – ins Bett um ${fmtClock(plan.bed)}.`;
  }
  return { title, items, tonight };
}

/** Wochenziele (Mo–heute): Trainingstage, Schlafnächte, Schrittziel-Tage. */
export function weekGoals(model, i, goals = {}) {
  const g = { train: 4, sleepH: 7.5, steps: 8000, ...goals };
  const last = model.days[i];
  const back = (weekday(last.date) + 6) % 7;
  const week = model.days.slice(Math.max(0, i - back), i + 1);
  return {
    goals: g,
    days: week.length,
    train: { done: week.filter((d) => d.acts.length || (d.strain ?? 0) >= 12).length, goal: g.train },
    sleep: { done: week.filter((d) => d.sleepMin != null && d.sleepMin >= g.sleepH * 60).length, goal: 7 },
    steps: { done: week.filter((d) => (d.stats?.steps ?? 0) >= g.steps).length, goal: 7 },
  };
}

/** Stress der letzten Tage als Tageswerte (für Woche/Monat). */
export function stressDays(model, i, n = 7) {
  return model.days.slice(Math.max(0, i - n + 1), i + 1).map((d) => ({ date: d.date, v: isNum(d.stats?.stress) ? d.stats.stress : null }));
}

/** Stress-Stufe wie auf der Uhr (0–25 Ruhe, 26–50 niedrig, 51–75 mittel, ab 76 hoch) – für Tagesschnitt und Momentwert. */
export function stressLevel(v) {
  if (!isNum(v)) return null;
  const r = Math.round(v);
  return r >= 76 ? 'Hoch' : r >= 51 ? 'Mittel' : r >= 26 ? 'Niedrig' : 'Ruhe';
}

/** Aktueller Stress: letzter Messwert der Tageskurve, sonst Tagesschnitt. */
export function stressNow(d) {
  const s = d.stressSeries;
  const v = s?.length ? s[s.length - 1][1] : isNum(d.stats?.stress) ? d.stats.stress : null;
  if (!isNum(v)) return null;
  return { value: Math.round(v), level: stressLevel(v), at: s?.length ? s[s.length - 1][0] : null };
}

// ---------------------------------------------------------------- Stress des Tages

export function stressSummary(d) {
  const st = d.stats || {};
  const parts = ['stressRest', 'stressLow', 'stressMed', 'stressHigh'].map((k) => (isNum(st[k]) ? st[k] / 60 : null));
  const known = parts.every(isNum);
  return {
    avg: isNum(st.stress) ? st.stress : null,
    minutes: known ? { rest: Math.round(parts[0]), low: Math.round(parts[1]), med: Math.round(parts[2]), high: Math.round(parts[3]) } : null,
    series: d.stressSeries,
  };
}

// ---------------------------------------------------------------- Ernährung

export const GOALS = {
  gesund: 'Gesund & fit bleiben',
  abnehmen: 'Abnehmen',
  muskeln: 'Muskeln aufbauen',
  ausdauer: 'Ausdauer verbessern',
  leistung: 'Wettkampf & Leistung',
};
export const DIETS = { alles: 'Alles', vegetarisch: 'Vegetarisch', vegan: 'Vegan', pescetarisch: 'Pescetarisch' };

/**
 * Tagesziele für Energie, Makros und Wasser – aus Garmin-Verbrauch, Belastung und Ziel.
 * Grundlagen: Mifflin-St-Jeor (Grundumsatz), ISSN/ACSM (Eiweiß 1,4–2,2 g/kg, Kohlenhydrate 3–8 g/kg je
 * nach Belastung), DGE (Ballaststoffe, Wasser ~35 ml/kg + Sport), Koffein ≥ 8 Std. vor dem Schlafen.
 */
export function nutritionPlan(model, i, profile = {}, journal = {}, { partial = i === model.days.length - 1 } = {}) {
  const d = model.days[i];
  const S = model.settings;
  const kg = Number(profile.weight) || model.profile?.weight || null;
  const cm = Number(profile.height) || model.profile?.height || null;
  if (!isNum(kg) || kg < 30) return { missing: 'weight' };
  const goal = GOALS[profile.goal] ? profile.goal : 'gesund';
  const bmr = 10 * kg + 6.25 * (cm || (S.sex === 'female' ? 165 : 178)) - 5 * S.age + (S.sex === 'female' ? -161 : 5);
  const refKg = cm && kg / (cm / 100) ** 2 > 27 ? Math.round(25 * (cm / 100) ** 2) : kg; // Bezugsgewicht bei Übergewicht

  // Verbrauch: dein typischer Garmin-Gesamtverbrauch, angepasst an die heutige Belastung
  const past = model.days.slice(Math.max(0, i - 14), i).map((x) => x.stats?.kcal).filter((v) => isNum(v) && v > bmr);
  const base = past.length >= 4 ? median(past) : bmr * 1.45;
  const strains = model.days.slice(Math.max(0, i - 28), i).map((x) => x.strain).filter(isNum);
  const avgStrain = strains.length ? mean(strains) : 10;
  const target = d.target ? (d.target.low + d.target.high) / 2 : avgStrain;
  const strainBasis = partial ? Math.max(target, d.strain ?? 0) : d.strain ?? target;
  let burn = partial ? base * (1 + clamp((strainBasis - avgStrain) * 0.03, -0.1, 0.25)) : isNum(d.stats?.kcal) ? d.stats.kcal : base;
  if (partial && isNum(d.stats?.kcal)) burn = Math.max(burn, d.stats.kcal);

  const red = d.alarm || d.zone === 'red';
  const adjust = { gesund: 0, abnehmen: red ? -0.1 : -0.18, muskeln: 0.08, ausdauer: 0, leistung: 0.03 }[goal];
  const kcalTarget = Math.max(bmr * 1.1, burn * (1 + adjust));

  const protein = Math.round((refKg * { gesund: 1.4, abnehmen: 2.0, muskeln: 1.9, ausdauer: 1.6, leistung: 1.8 }[goal]) / 5) * 5;
  const cPerKg = strainBasis >= 17 ? 7 : strainBasis >= 14 ? 6 : strainBasis >= 10 ? 4.5 : strainBasis >= 7 ? 3.5 : 3;
  let carbs = refKg * Math.max(2, cPerKg - (goal === 'abnehmen' ? 1 : 0));
  let fat = (kcalTarget - protein * 4 - carbs * 4) / 9;
  const fatMin = 0.8 * refKg;
  if (fat < fatMin) {
    fat = fatMin;
    carbs = Math.max(2 * refKg, (kcalTarget - protein * 4 - fat * 9) / 4);
  }
  carbs = Math.round(carbs / 5) * 5;
  fat = Math.round(fat / 5) * 5;
  const kcal = Math.round((protein * 4 + carbs * 4 + fat * 9) / 50) * 50;

  // Training heute (gemacht oder noch geplant)
  const doneMin = d.acts.reduce((s, a) => s + (a.dur || 0) / 60, 0);
  const coach = d.recovery != null ? buildCoach(model, i) : null;
  const planMin = partial && coach?.remaining && !coach.remaining.done ? coach.remaining.z2 : 0;
  const trainMin = Math.round(doneMin + planMin);
  const water = Math.round((kg * 0.035 + (trainMin / 60) * 0.6) * 10) / 10;

  const plan = i === model.days.length - 1 ? bedtimePlan(model, i) : null;
  const bed = plan?.options[1].bed ?? null; // „Gut“-Zeit: realistisch spätestes Zubettgehen
  const caffeineCut = bed != null ? fmtClock(bed - 8 * 60) : null;
  const lastMeal = bed != null ? fmtClock(bed - 3 * 60) : null;
  const perMeal = Math.round((0.4 * refKg) / 5) * 5;

  const tips = [];
  const add = (key, text) => tips.push({ key, text });
  if (trainMin >= 30) {
    add('training', `Vor dem Training Kohlenhydrate, danach ${perMeal}–${perMeal + 10} g Eiweiß.`);
  }
  add('protein', `Eiweiß auf 4 Mahlzeiten à ${perMeal} g verteilen.`);
  if (red) add('red', 'Erholungstag: viel Gemüse, Obst und Wasser, kein Alkohol.');
  const y = journal?.[addDays(d.date, -1)];
  if (y?._done && y.alkohol) add('alkohol', 'Nach Alkohol gestern: 0,5 L extra trinken, mit etwas Salz.');
  if (caffeineCut) add('koffein', `Letzter Kaffee bis ${caffeineCut}, letzte große Mahlzeit bis ${lastMeal}.`);
  if (profile.diet === 'vegan') add('vegan', 'Vegan: Soja, Linsen und Seitan kombinieren, an B12 denken.');
  if (profile.diet === 'vegetarisch') add('vegetarisch', 'Eier, Milchprodukte und Hülsenfrüchte decken das Eiweiß.');
  if (goal === 'abnehmen') add('abnehmen', `Defizit ca. ${Math.round(burn - kcal)} kcal – viel Eiweiß schützt die Muskeln.`);

  const strainWord = strainBasis >= 17 ? 'sehr harter Tag' : strainBasis >= 14 ? 'harter Tag' : strainBasis >= 10 ? 'Trainingstag' : 'ruhiger Tag';
  const basis = `Verbrauch ca. ${Math.round(burn / 10) * 10} kcal (dein Garmin-Schnitt ${Math.round(base / 10) * 10} kcal, angepasst an Strain ${strainBasis.toFixed(1).replace('.', ',')} = ${strainWord}). Ziel „${GOALS[goal]}“: ${adjust ? `${adjust > 0 ? '+' : '−'}${Math.round(Math.abs(adjust) * 100)} %` : 'ausgeglichen'}. Eiweiß ${(protein / refKg).toFixed(1).replace('.', ',')} g/kg, Kohlenhydrate ${(carbs / refKg).toFixed(1).replace('.', ',')} g/kg${refKg !== kg ? ` (bezogen auf ${refKg} kg Normalgewicht)` : ''}.`;

  return { kcal, protein, carbs, fat, water, fiber: 30, burn: Math.round(burn), base: Math.round(base), bmr: Math.round(bmr), goal, goalLabel: GOALS[goal], strainBasis, strainWord, trainMin, perMeal, caffeineCut, lastMeal, tips, basis, kg, refKg };
}

// ---------------------------------------------------------------- Gesundheits-Check (Trends wie beim Arzt)

/**
 * Letzte 7 Tage gegen deine eigene Basis (die bis zu 60 Tage davor) – plus Hinweise, wann ein Arzt draufschauen sollte.
 * Schwellen orientieren sich an üblichen Faustregeln aus Sportmedizin und Schlafmedizin; keine Diagnose.
 */
export function healthTrends(model, i = model.days.length - 1) {
  const days = model.days;
  const recent = days.slice(Math.max(0, i - 6), i + 1);
  const two = days.slice(Math.max(0, i - 13), i + 1);
  const base = days.slice(Math.max(0, i - 67), Math.max(0, i - 6));
  const avg = (arr, f, min = 3) => {
    const v = arr.map(f).filter(isNum);
    return v.length >= min ? mean(v) : null;
  };
  const items = [];
  const flags = [];
  const flag = (level, key, title, text) => flags.push({ level, key, title, text });
  const ready = base.filter((x) => x.rhr != null).length >= 14;
  const r1 = (v) => Math.round(v * 10) / 10;

  const item = (key, label, unit, now, ref, { digits = 0, goodUp, warnAbs, warnRel, text }) => {
    if (now == null) return null;
    const delta = ref != null ? now - ref : null;
    const rel = ref ? delta / ref : null;
    let status = 'ok';
    if (delta != null) {
      const bad = goodUp ? -delta : delta;
      const badRel = goodUp ? -rel : rel;
      if ((warnAbs != null && bad >= warnAbs) || (warnRel != null && badRel >= warnRel)) status = 'watch';
      else if ((warnAbs != null && -bad >= warnAbs * 0.6) || (warnRel != null && -badRel >= warnRel * 0.6)) status = 'good';
    }
    const it = { key, label, unit, value: digits ? r1(now) : Math.round(now), base: ref == null ? null : digits ? r1(ref) : Math.round(ref), delta: delta == null ? null : digits ? r1(delta) : Math.round(delta), status, text };
    items.push(it);
    return it;
  };

  const rhrNow = avg(recent, (x) => x.rhr);
  const rhrBase = ready ? avg(base, (x) => x.rhr, 14) : null;
  const rhr = item('rhr', 'Ruhepuls', 'bpm', rhrNow, rhrBase, { goodUp: false, warnAbs: 4, text: 'Steigt bei Infekten, Stress, Übertraining und Schlafmangel; sinkt mit besserer Fitness.' });
  if (rhr && rhrBase != null && rhrNow - rhrBase >= 8) flag('arzt', 'rhr', 'Ruhepuls seit Tagen deutlich erhöht', `Seit einer Woche im Schnitt ${Math.round(rhrNow - rhrBase)} bpm über deinem Normalwert. Wenn du dich krank fühlst, Fieber, Herzstolpern oder Atemnot hast: ärztlich abklären lassen und bis dahin nicht hart trainieren.`);
  else if (rhr?.status === 'watch') flag('beobachten', 'rhr', 'Ruhepuls erhöht', `Seit 7 Tagen ${Math.round(rhrNow - rhrBase)} bpm über deiner Basis – oft Stress, wenig Schlaf, Alkohol oder ein beginnender Infekt. Belastung etwas zurückfahren.`);
  if (rhrNow != null && rhrNow > 90) flag('arzt', 'rhr-high', 'Ruhepuls über 90', 'Ein dauerhaft so hoher Ruhepuls sollte ärztlich angeschaut werden.');

  const hrvNow = avg(recent, (x) => x.hrv);
  const hrvBase = ready ? avg(base, (x) => x.hrv, 14) : null;
  const hrv = item('hrv', 'HRV', 'ms', hrvNow, hrvBase, { goodUp: true, warnRel: 0.12, text: 'Höher = Nervensystem gut erholt. Fällt bei Belastung, Stress, Alkohol und Infekten.' });
  if (hrv?.status === 'watch') flag('beobachten', 'hrv', 'HRV unter deinem Normalbereich', `Die Woche liegt ${Math.round(-100 * (hrvNow / hrvBase - 1))} % unter deiner Basis. Zeichen für zu wenig Erholung – Schlaf und lockere Tage priorisieren.`);

  const respNow = avg(recent, (x) => x.resp);
  const respBase = ready ? avg(base, (x) => x.resp, 10) : null;
  const resp = item('resp', 'Atemfrequenz', '/Min.', respNow, respBase, { digits: 1, goodUp: false, warnAbs: 0.8, text: 'Im Schlaf sehr stabil – ein Anstieg ist ein frühes Infektzeichen.' });
  const respHigh = respBase != null ? recent.filter((x) => isNum(x.resp) && x.resp - respBase >= 2).length : 0;
  if (respHigh >= 3) flag('arzt', 'resp', 'Atemfrequenz mehrere Nächte erhöht', 'In mindestens 3 Nächten 2 Atemzüge pro Minute über normal. Zusammen mit Husten, Fieber oder Atemnot ärztlich abklären.');
  else if (resp?.status === 'watch') flag('beobachten', 'resp', 'Atemfrequenz leicht erhöht', 'Kann ein frühes Infektzeichen sein – auf Symptome achten, Training locker halten.');

  const sleepNow = avg(two, (x) => (x.sleepMin != null ? x.sleepMin / 60 : null), 5);
  // Schlaf vergleicht 14 Tage – die Basis endet deshalb vor diesen 14 Tagen (keine Überlappung)
  const sleepBaseDays = days.slice(Math.max(0, i - 67), Math.max(0, i - 13));
  const sleepBase = ready ? avg(sleepBaseDays, (x) => (x.sleepMin != null ? x.sleepMin / 60 : null), 14) : null;
  item('sleep', 'Schlaf (14 Tage)', 'Std.', sleepNow, sleepBase, { digits: 1, goodUp: true, warnAbs: 0.5, text: 'Erwachsene brauchen 7–9 Std. Dauerhaft unter 6 Std. erhöht Infekt-, Herz- und Stoffwechselrisiken.' });
  if (sleepNow != null && sleepNow < 6) flag('beobachten', 'sleep', 'Zu wenig Schlaf', `Seit 2 Wochen im Schnitt nur ${fmtDur(sleepNow * 60)} Std. – das bremst Erholung, Leistung und Abnehmen.`);

  // Schlafrhythmus: Sleep Regularity Index der letzten 14 Tage (statt der Schwankung der Einschlafzeit)
  const sri = days[i]?.sri14;
  if (isNum(sri)) {
    items.push({ key: 'rhythm', label: 'Schlafrhythmus (SRI)', unit: '', value: sri, base: null, delta: null, status: sri < 60 ? 'watch' : sri >= SRI_GOAL ? 'good' : 'ok', text: `Wie gleich deine Schlaf- und Wachzeiten von Tag zu Tag sind (Sleep Regularity Index, 14 Tage, 0–100). Ab ${SRI_GOAL} ist ideal.` });
    if (sri < 60) flag('beobachten', 'rhythm', 'Unregelmäßiger Schlafrhythmus', `Deine Schlaf-Regelmäßigkeit (SRI) liegt bei ${sri} von 100 – Ziel ab ${SRI_GOAL}. Feste Zeiten (auch am Wochenende) verbessern Tiefschlaf und HRV.`);
  }

  const spo = two.map((x) => x.sleep?.spo2).filter(isNum);
  if (spo.length >= 5) {
    const low = spo.filter((v) => v < 92).length;
    items.push({ key: 'spo2', label: 'Blutsauerstoff nachts', unit: '%', value: Math.round(mean(spo)), base: null, delta: null, status: low >= 3 ? 'watch' : 'ok', text: 'Normal sind 95–100 %. Garmin misst am Handgelenk – einzelne tiefe Werte sind oft Messfehler.', lowNights: low });
    if (low >= 3) flag('arzt', 'spo2', 'Blutsauerstoff nachts öfter niedrig', `In ${low} von ${spo.length} Nächten im Schnitt unter 92 %. Wenn du schnarchst, tagsüber müde bist oder morgens Kopfschmerzen hast: beim Arzt Schlafapnoe abklären lassen.`);
  }

  const temps = recent.filter((x) => isNum(x.skinTemp) && x.skinTemp >= 0.6).length;
  if (temps >= 2) flag('beobachten', 'temp', 'Hauttemperatur erhöht', `In ${temps} Nächten mehr als 0,5 °C über normal – möglicher Infekt (bei Frauen auch zyklusbedingt).`);

  const imWeek = recent.reduce((s, x) => s + (x.stats?.imMod || 0) + 2 * (x.stats?.imVig || 0), 0);
  if (recent.some((x) => isNum(x.stats?.imMod))) {
    items.push({ key: 'im', label: 'Intensitätsminuten (7 Tage)', unit: 'Min.', value: Math.round(imWeek), base: 150, delta: null, status: imWeek >= 150 ? 'good' : imWeek < 75 ? 'watch' : 'ok', text: 'WHO-Empfehlung: mindestens 150 Min. moderate Bewegung pro Woche (intensive zählt doppelt).' });
    if (imWeek < 75) flag('beobachten', 'im', 'Wenig Bewegung diese Woche', `Nur ${Math.round(imWeek)} von empfohlenen 150 Intensitätsminuten. Zügiges Gehen oder lockeres Radfahren zählt schon.`);
  }

  const stepsNow = avg(recent.slice(0, -1), (x) => x.stats?.steps, 3);
  if (stepsNow != null) items.push({ key: 'steps', label: 'Schritte (Ø)', unit: '', value: Math.round(stepsNow / 100) * 100, base: null, delta: null, status: stepsNow >= 8000 ? 'good' : stepsNow < 5000 ? 'watch' : 'ok', text: 'Ab ca. 7.000–8.000 Schritten am Tag sinkt das Sterberisiko deutlich (Meta-Analysen).' });


  const order = { arzt: 0, beobachten: 1, info: 2 };
  flags.sort((a, b) => order[a.level] - order[b.level]);
  const verdict = flags.some((f) => f.level === 'arzt') ? 'arzt' : flags.length ? 'beobachten' : 'gut';
  return { ready, items, flags, verdict };
}

// ---------------------------------------------------------------- Kontext für den KI-Coach

const fmtN = (v, digits = 0) => (isNum(v) ? (digits ? v.toFixed(digits).replace('.', ',') : String(Math.round(v))) : '–');

/** Kompakte Text-Zusammenfassung aller Daten für den Coach (ohne Rohdaten). */
export function coachContext(model, journal = {}, i = model.days.length - 1, profile = {}, training = '') {
  const S = model.settings;
  const d = model.days[i];
  const lines = [];
  const L = (t = '') => lines.push(t);
  const zones = hrZones(d.rhrRef, S.maxHr);
  const wd = (iso) => ['So', 'Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa'][weekday(iso)];

  L(`Datenstand: ${model.generated || 'unbekannt'} · Heute ist ${wd(d.date)}, ${d.date}.`);
  L(`Profil: ${S.sex === 'female' ? 'weiblich' : 'männlich'}, ${S.age} Jahre, Max-Puls ${S.maxHr}, Ruhepuls-Basis ${d.rhrRef} bpm, Hauptsport ${SPORTS[S.sport]}, Schlafbedarf-Basis ${sleepBaseText(S)?.short || `${fmtDur(S.sleepNeed)} Std.`}.`);
  L(`Pulszonen (Herzfrequenzreserve): ${zones.map((z) => `Z${z.zone} ${z.lo}–${z.hi}`).join(', ')} bpm.`);
  const kg = Number(profile?.weight) || model.profile?.weight;
  const cm = Number(profile?.height) || model.profile?.height;
  const me = [
    profile?.goal && GOALS[profile.goal] ? `Ziel: ${GOALS[profile.goal]}` : 'Ziel: nicht angegeben',
    kg ? `Gewicht ${fmtN(kg, 1)} kg` : 'Gewicht unbekannt',
    cm ? `Größe ${cm} cm${kg ? `, BMI ${fmtN(kg / (cm / 100) ** 2, 1)}` : ''}` : null,
    profile?.diet && DIETS[profile.diet] ? `Ernährung: ${DIETS[profile.diet]}` : null,
  ].filter(Boolean);
  L(`Angaben des Nutzers: ${me.join(', ')}.`);
  const free = [['Training & Wünsche', profile?.training], ['Essen (Vorlieben, Unverträglichkeiten)', profile?.food], ['Gesundheit (Vorerkrankungen, Medikamente, Beschwerden)', profile?.health]]
    .filter(([, v]) => typeof v === 'string' && v.trim())
    .map(([k, v]) => `${k}: ${v.trim().slice(0, 400)}`);
  if (free.length) L(`<nutzerangaben>\n${free.join('\n')}\n</nutzerangaben>`);
  L();

  L('## Heute');
  if (d.recovery != null) {
    L(`Recovery ${d.recovery} % (${{ green: 'grün', yellow: 'gelb', red: 'rot' }[d.zone]})${d.base.calibrating ? ' – noch in Kalibrierung' : ''}.`);
    for (const c of d.comps) {
      if (c.key === 'hrv') L(`- HRV ${fmtN(c.value)} ms, normal ${fmtN(c.ref)} ms (${signed(100 * (c.value / c.ref - 1))} %), Teilscore ${fmtN(c.score)}/100.`);
      if (c.key === 'rhr') L(`- Ruhepuls ${fmtN(c.value)} bpm, normal ${fmtN(c.ref, 1)} bpm, Teilscore ${fmtN(c.score)}/100.`);
      if (c.key === 'sleep') L(`- Schlaf ${fmtDur(c.value)} von ${fmtDur(c.ref)} Std. Bedarf (${fmtN(d.perf)} %), Qualität ${fmtN(c.quality)}, Teilscore ${fmtN(c.score)}/100.`);
    }
    if (isNum(d.hrv) && !d.comps.some((c) => c.key === 'hrv')) L(`- HRV ${fmtN(d.hrv)} ms zählt noch nicht: Puls lernt die eigene Basis (${d.base.hrvDays} von 5 Nächten).`);
    for (const p of d.penalties) L(`- Abzug ${p.key === 'resp' ? 'Atemfrequenz' : 'Hauttemperatur'}: −${fmtN(p.points)} Punkte (${signed(p.delta, 1)}).`);
    if (d.alarm) L(`- WARNSIGNALE aktiv: ${Object.entries(d.flags).filter(([, v]) => v).map(([k]) => k).join(', ')}.`);
    L(`Ziel-Strain heute ${fmtN(d.target.low, 1)}–${fmtN(d.target.high, 1)}${d.target.notes.length ? ` (Anpassung: ${d.target.notes.join(', ')})` : ''}.`);
  } else {
    L('Recovery: noch keine Schlafdaten für heute.');
  }
  L(`Strain bisher ${fmtN(d.strain, 1)} von 21${d.acts.length ? `; Aktivitäten (Sportart laut Garmin): ${d.acts.map((a) => `${Sp.sportLine(a)}, ${a.start} ${Math.round(a.dur / 60)} Min. Ø${a.avgHr || '–'} bpm (Strain ${fmtN(a.strain, 1)})`).join('; ')}` : ''}.`);
  if (!training) {
    const coach = buildCoach(model, i);
    if (coach.plan) L(`App-Empfehlung Training: ${coach.plan} ${coach.remaining?.text || ''}`);
  }
  const st = d.stats || {};
  L(`Tageswerte: Schritte ${fmtN(st.steps)}${st.padSteps ? ` (davon ${fmtN(st.padSteps)} vom Walking-Pad, das die Uhr nicht gezählt hat)` : ''}, Kalorien ${fmtN(st.kcal)}, Stress Ø ${fmtN(st.stress)} (Uhr-Messung aus der HRV am Tag).`);
  if (i === model.days.length - 1) {
    const plan = bedtimePlan(model, i);
    L(`Schlaf heute Nacht: Bedarf ${fmtDur(plan.need.total)} Std. (Basis ${fmtDur(plan.need.base)}, +${plan.need.strain} Belastung${plan.need.strainFrom === 'target' ? ' (Mitte Ziel-Strain angenommen)' : ''}, +${plan.need.debt} Schlafschuld, +${plan.need.recovery} Erholung${plan.need.nap ? `, −${plan.need.nap} Nickerchen` : ''}). Aufstehen ${fmtClock(plan.wake)} → ins Bett ${plan.options.map((o) => `${o.label} ${fmtClock(o.bed)}`).join(', ')}.`);
  }
  if (d.sleep) {
    const s = d.sleep;
    // Fehlende Werte weglassen statt „0 %“ oder einer leeren Uhrzeit
    const night = [
      isNum(s.bed) && isNum(s.wake) ? `${fmtClock(s.bed)}–${fmtClock(s.wake)}` : null,
      `Tief ${fmtN(d.stages?.deep)} %, REM ${fmtN(d.stages?.rem)} %, Leicht ${fmtN(d.stages?.light)} %`,
      isNum(s.awake) ? `Wach ${fmtN(s.awake / 60)} Min.` : null,
      isNum(s.awakeCount) ? `Wachphasen ${fmtN(s.awakeCount)}` : null,
      isNum(d.eff) ? `Effizienz ${fmtN(d.eff * 100)} %` : null,
      isNum(d.sri) ? `Regelmäßigkeit SRI ${d.sri} (7 Tage)${isNum(d.sri14) ? `, ${d.sri14} (14 Tage)` : ''}` : null,
      `Schlafschuld ${fmtDur(d.sleepDebt || 0)} Std.`,
    ].filter(Boolean);
    L(`Letzte Nacht: ${night.join(', ')}`.replace(/\.?$/, '.'));
    const sc = d.sleepScore;
    if (sc) L(`Schlaf-Score (von Puls berechnet, 0–100): ${sc.value} (${sc.label}) – ${sc.parts.map((p) => `${p.label} ${p.points}/${p.max}`).join(', ')}${sc.reweighted ? ' (umgewichtet, es fehlen Teile)' : ''}${sc.top ? `; größter Abzug ${sc.text}` : ''}.`);
  }
  const ch = chronotype(model.days, i);
  if (ch.ready) L(`Chronotyp: ${ch.label} (Schlafmitte an freien Tagen ${fmtClock(ch.msfSc)}, korrigiert um Nachholschlaf; an Arbeitstagen ${fmtClock(ch.msw)}), sozialer Jetlag ${fmtDur(ch.jetlag)} Std.${ch.jetlag >= 60 ? ' – ab 1 Std. ein Hinweis.' : ''}`);
  const v = vitals(model, i);
  L(`Körper-Check: ${v.items.map((x) => `${x.label} ${x.digits ? fmtN(x.value, 1) : fmtN(x.value)} ${x.unit} (${x.status})`).join(', ')}.`);
  if (d.load) L(`Trainingslast: akut/chronisch ${d.load.ratio.toFixed(2)} (optimal 0,8–1,3).`);
  if (d.hrv7) L(`HRV-Trend: 7-Tage-Schnitt ${fmtN(d.hrv7)} ms${d.hrvNormal ? `, Normalbereich ${fmtN(d.hrvNormal[0])}–${fmtN(d.hrvNormal[1])} ms (${d.hrvTrend})` : ''}.`);
  const ins = buildInsights(model, i, journal);
  if (ins.length) L(`Hinweise der App: ${ins.map((x) => `${x.title} (${x.text})`).join(' | ')}`);
  L();
  if (training) {
    L(training);
    L();
  }

  const ht = healthTrends(model, i);
  if (ht.items.length) {
    L(`## Gesundheits-Check (letzte 7 Tage gegen die ${ht.ready ? 'bis zu 60 Tage davor' : 'wenigen Tage davor – Basis noch dünn'})`);
    L(ht.items.map((x) => `${x.label} ${x.value}${x.unit ? ` ${x.unit}` : ''}${x.base != null ? ` (Basis ${x.base}${x.delta != null ? `, ${signed(x.delta, x.key === 'resp' || x.key === 'sleep' ? 1 : 0)}` : ''})` : ''} [${x.status}]`).join('; ') + '.');
    for (const f of ht.flags) L(`- ${f.level.toUpperCase()}: ${f.title} – ${f.text}`);
    L();
  }
  const np = nutritionPlan(model, i, profile || {}, journal);
  if (np.missing) {
    L('## Ernährung: Gewicht fehlt – Puls kann noch keine Zielwerte berechnen (Nutzer kann es unter Einstellungen → Über dich eintragen).');
  } else {
    L(`## Ernährung heute (von Puls berechnet – diese Zahlen verwenden): ${np.kcal} kcal, Eiweiß ${np.protein} g, Kohlenhydrate ${np.carbs} g, Fett ${np.fat} g, Ballaststoffe ${np.fiber} g, Wasser ${fmtN(np.water, 1)} L. ${np.basis}${np.caffeineCut ? ` Koffein bis ${np.caffeineCut}, letzte große Mahlzeit bis ${np.lastMeal}.` : ''} Training heute ca. ${np.trainMin} Min.`);
  }
  L();

  const w = weeklyAssessment(model, model.days.length - 1);
  L(`## Woche: ${w.verdict.label}. ${w.bullets.join(' ')}`);
  const ha = healthAge(model, model.days.length - 1);
  if (ha) L(`Puls-Alter ${fmtN(ha.pulsAge, 1)} (echtes Alter ${ha.age}): ${ha.items.map((x) => `${x.label} ${x.value} ${signed(x.years, 1)} Jahre`).join(', ')}.`);
  const pace = paceOfAging(model);
  if (pace) L(`Tempo des Alterns ${fmtN(pace.pace, 1)}x (Puls-Alter vor ${pace.days} Tagen ${fmtN(pace.then, 1)}, jetzt ${fmtN(pace.now, 1)}).`);
  const mon = monthlyAssessment(model);
  if (mon) L(`Monat: ${mon.verdict.label} – Recovery Ø ${fmtN(mon.current.recovery)} % (Vormonat ${fmtN(mon.previous.recovery)} %), HRV Ø ${fmtN(mon.current.hrv)} ms (Vormonat ${fmtN(mon.previous.hrv)}), ${mon.current.training} Trainingstage.`);
  const imp = journalImpacts(model, journal).filter((x) => !x.pending);
  const inf = model.influences.ready ? model.influences.items : [];
  if (imp.length || inf.length) {
    L(`Einflüsse auf die Recovery (Prozentpunkte, Tage mit vs. ohne): ${[...imp.map((x) => `${x.label} ${signed(x.diff)} (${x.ny}/${x.nn})`), ...inf.map((x) => `${x.title} ${signed(x.diff)} (${x.na}/${x.nb})`)].join(', ')}.`);
  }
  L();

  L('## Letzte 14 Tage (Datum | Recovery | HRV | Ruhepuls | Schlaf Std. | Schlaf-% | Schlaf-Score (von Puls berechnet) | Strain | Schritte | Stress | Training | Morgen-Check des Vortags)');
  for (let k = Math.max(0, i - 13); k <= i; k++) {
    const x = model.days[k];
    const j = journal?.[addDays(x.date, -1)];
    const jtxt = j?._done ? JOURNAL_QUESTIONS.filter((q) => j[q.id]).map((q) => q.label).join('+') || 'nichts' : '';
    L(`${wd(x.date)} ${x.date} | ${x.recovery ?? '–'} | ${fmtN(x.hrv)} | ${fmtN(x.rhr)} | ${x.sleepMin != null ? fmtDur(x.sleepMin) : '–'} | ${fmtN(x.perf)} | ${fmtN(x.sleepScore?.value)} | ${fmtN(x.strain, 1)} | ${fmtN(x.stats?.steps)} | ${fmtN(x.stats?.stress)} | ${x.acts.map((a) => `${Sp.activityTitle(a)}${Sp.activityTitle(a) !== Sp.sportLabel(a) ? ` (${Sp.sportLabel(a)})` : ''} ${Math.round(a.dur / 60)}′`).join(', ') || '–'} | ${jtxt}`);
  }
  const last30 = model.days.slice(Math.max(0, i - 29), i + 1);
  const m30 = (f) => mean(last30.map(f).filter(isNum));
  L(`30-Tage-Schnitt: Recovery ${fmtN(m30((x) => x.recovery))} %, HRV ${fmtN(m30((x) => x.hrv))} ms, Ruhepuls ${fmtN(m30((x) => x.rhr), 1)}, Schlaf ${fmtDur(m30((x) => x.sleepMin) || 0)} Std., Strain ${fmtN(m30((x) => x.strain), 1)}, Schritte ${fmtN(m30((x) => x.stats?.steps))}.`);
  L(`Daten vorhanden ab ${model.days[0].date} (${model.days.length} Tage).`);
  return lines.join('\n');
}

/** Detailansicht eines Tages für das Coach-Tool get_day_details. */
export function dayDetails(model, date, journal = {}) {
  const i = model.index[date];
  if (i == null) return { error: `Keine Daten für ${date}. Verfügbar: ${model.days[0].date} bis ${model.days[model.days.length - 1].date}.` };
  const d = model.days[i];
  const coach = buildCoach(model, i, { isToday: i === model.days.length - 1 });
  return {
    date,
    recovery: d.recovery,
    zone: d.zone,
    components: d.comps.map((c) => ({ key: c.key, value: c.value, normal: c.ref, subscore: Math.round(c.score) })),
    penalties: d.penalties,
    warnings: d.alarm ? d.flags : null,
    strain: d.strain != null ? Math.round(d.strain * 10) / 10 : null,
    target: d.target,
    coach: coach.state === 'nodata' ? coach.text : { headline: coach.headline, plan: coach.plan, remaining: coach.remaining?.text },
    sleep: d.sleep
      ? {
          start: isNum(d.sleep.bed) ? fmtClock(d.sleep.bed) : null,
          end: isNum(d.sleep.wake) ? fmtClock(d.sleep.wake) : null,
          hours: fmtDur(d.sleepMin),
          need: fmtDur(d.need.total),
          needParts: d.need,
          performance: Math.round(d.perf),
          stagesPct: { deep: d.stages.deep && Math.round(d.stages.deep), rem: d.stages.rem && Math.round(d.stages.rem), light: d.stages.light && Math.round(d.stages.light) },
          awakeMin: d.sleep.awake != null ? Math.round(d.sleep.awake / 60) : null,
          awakenings: d.sleep.awakeCount ?? null,
          efficiencyPct: d.eff != null ? Math.round(d.eff * 100) : null,
          regularitySri7: d.sri,
          regularitySri14: d.sri14,
          sleepScore: d.sleepScore ? { value: d.sleepScore.value, level: d.sleepScore.label, parts: Object.fromEntries(d.sleepScore.parts.map((p) => [p.key, `${p.points}/${p.max} – ${p.value}`])), biggestDeduction: d.sleepScore.text } : null,
          respiration: d.resp,
          spo2: d.sleep.spo2 ?? null,
        }
      : null,
    activities: d.acts.map((a) => ({ name: a.name, sport: Sp.sportLabel(a), type: a.type, start: a.start, minutes: Math.round(a.dur / 60), km: a.dist ? Math.round(a.dist / 100) / 10 : null, avgHr: a.avgHr, maxHr: a.maxHr, strain: Math.round(a.strain * 10) / 10, facts: Object.fromEntries(Sp.sportFacts(a).map((f) => [f.k, `${f.v}${f.u ? ` ${f.u}` : ''}`])), exercises: Sp.exercises(a) })),
    hrZoneMinutes: d.zoneMin,
    stats: d.stats,
    walkingPad: d.pad ? { steps: d.pad.total, addedToWatch: d.pad.added, minutes: d.pad.minutes, sessions: d.pad.units.map(([s, e, n]) => `${fmtClock(s)}–${fmtClock(e)}: ${n} Schritte`) } : null,
    stress: stressSummary(d).minutes,
    insights: buildInsights(model, i, journal).map((x) => `${x.title}: ${x.text}`),
    morningCheckPreviousDay: journal?.[addDays(date, -1)] || null,
  };
}

/** Tabelle mehrerer Tage für das Coach-Tool get_days. */
export function daysTable(model, from, to, journal = {}) {
  const out = [];
  for (const d of model.days) {
    if (d.date < from || d.date > to) continue;
    const j = journal?.[d.date];
    out.push({
      date: d.date,
      recovery: d.recovery,
      hrv: d.hrv,
      rhr: d.rhr,
      sleepHours: d.sleepMin != null ? Math.round((d.sleepMin / 60) * 10) / 10 : null,
      sleepPerf: d.perf != null ? Math.round(d.perf) : null,
      sleepScore: d.sleepScore?.value ?? null,
      strain: d.strain != null ? Math.round(d.strain * 10) / 10 : null,
      steps: d.stats?.steps ?? null,
      ...(d.pad ? { walkingPad: { steps: d.pad.total, addedToWatch: d.pad.added, minutes: d.pad.minutes } } : {}),
      stress: d.stats?.stress ?? null,
      activities: d.acts.map((a) => `${Sp.sportLabel(a)}${Sp.activityTitle(a) !== Sp.sportLabel(a) ? ` „${Sp.activityTitle(a)}“` : ''} ${Math.round(a.dur / 60)}min`),
      behaviorsThisDay: j?._done ? JOURNAL_QUESTIONS.filter((q) => j[q.id]).map((q) => q.label) : null,
    });
  }
  return out;
}

// ---------------------------------------------------------------- Kontext für die Oberfläche

/** Was die Recovery heute gehoben bzw. gebremst hat – stärkster Einfluss zuerst. */
export function recoveryDrivers(d) {
  const out = [];
  for (const c of d.comps || []) {
    if (c.key === 'hrv') {
      const p = 100 * (c.value / c.ref - 1);
      out.push({ key: 'hrv', label: `HRV ${signed(p)} %`, good: p >= 0, neutral: Math.abs(p) < 3, impact: c.w * (c.score - 56) });
    } else if (c.key === 'rhr') {
      const diff = Math.round(c.value - c.ref);
      out.push({ key: 'rhr', label: `Ruhepuls ${signed(diff)} bpm`, good: diff <= 0, neutral: Math.abs(diff) <= 1, impact: c.w * (c.score - 56) });
    } else if (c.key === 'sleep') {
      out.push({ key: 'sleep', label: `Schlaf ${Math.round(d.perf)} %`, good: d.perf >= 85, neutral: d.perf >= 80 && d.perf < 90, impact: c.w * (c.score - 80) });
    }
  }
  for (const p of d.penalties || []) {
    out.push({ key: p.key, label: p.key === 'resp' ? `Atmung ${signed(p.delta, 1)}` : `Temperatur ${signed(p.delta, 1)} °C`, good: false, impact: -p.points });
  }
  return out.sort((a, b) => Math.abs(b.impact) - Math.abs(a.impact));
}

/** Trend der letzten 7 Werte gegenüber den 7 davor. */
export function trend(values, rel = 0.03) {
  const v = values.filter(isNum);
  if (v.length < 8) return null;
  const a = mean(v.slice(-7));
  const b = mean(v.slice(-14, -7));
  if (!b) return null;
  const change = (a - b) / Math.abs(b);
  return { dir: change > rel ? 'up' : change < -rel ? 'down' : 'flat', change, recent: a, before: b };
}

/** Zeitraum mit dem höchsten Stress (2-Stunden-Fenster) aus der 10-Minuten-Kurve. */
export function stressPeak(series) {
  if (!series || series.length < 12) return null;
  let best = null;
  for (let k = 0; k + 12 <= series.length; k++) {
    const win = series.slice(k, k + 12);
    if (win[11][0] - win[0][0] > 150) continue;
    const m = mean(win.map((p) => p[1]));
    if (!best || m > best.avg) best = { from: win[0][0], to: win[11][0] + 10, avg: m };
  }
  return best;
}
