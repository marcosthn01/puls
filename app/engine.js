// Puls – Auswertung deiner Garmin-Daten.
// Reines Modul ohne DOM: läuft im Browser und in den Node-Tests (tests/engine.test.mjs).
// Methodik in Kurzform steht in der App unter Einstellungen → "So rechnet Puls".

import * as Infekt from './infekt.js';
import * as Sp from './sport.js';
import { changeTone } from './ui.js';
import { drinkTarget, mealTotals } from './food.js';
import { CAF, CONTROLS, INFL, caffeineDoses, caffeineLead, caffeineUntil, clockMin, controlValues, describe, fitDesign, mainEffect, medianBed, restCaffeine, windowFrom } from './einfluss.js';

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
  const n = a.length;
  if (!n) return null;
  // Nur Zahlen: als Float64Array sortieren (ohne Vergleichsfunktion, ~3× schneller, gleiches Ergebnis)
  const t = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const v = a[i];
    if (typeof v !== 'number' || !Number.isFinite(v)) return medianAny(a);
    t[i] = v;
  }
  t.sort();
  const k = n >> 1;
  return n % 2 ? t[k] : (t[k - 1] + t[k]) / 2;
}
function medianAny(a) {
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
// ---------------------------------------------------------------- Trainingslast (nur Training, ohne Alltag)

/**
 * Konstanten der Trainingslast (erklärt in Einstellungen → „So rechnet Puls“ → Trainingslast).
 * Last = Trainings-TRIMP aus Aktivitäten und Walking-Pad; der Alltag (Rest des 24-Std.-Pulses) zählt nicht mit,
 * sonst verdünnt er jede Trainingsspitze. Akut und chronisch als EWMA (Williams 2017), entkoppelt: akut von gestern
 * gegen chronisch von vor 7 Tagen. Fitness/Ermüdung/Form nach Banister (42 bzw. 7 Tage).
 */
export const LOAD = {
  acute: 2 / 8, // EWMA akut: λ = 2 ÷ (7 + 1)
  chronic: 2 / 29, // EWMA chronisch: λ = 2 ÷ (28 + 1)
  lag: 7, // entkoppelt: chronisch von vor 7 Tagen
  minDays: 28, // Verhältnis erst ab 4 Wochen Daten
  minChronic: 5, // darunter (TRIMP am Tag) ist das Verhältnis ohne Aussage
  maxGap: 14, // Tage ohne Messung halten die Schnitte an; nach längerer Pause lernt Puls dein Training neu
  tiers: [0.8, 1.0, Infekt.LOAD_LIMITS.high], // Erholen | Erhalten | Aufbauen | Überlastung (über 1,3)
  spike: Infekt.LOAD_LIMITS.spike, // ab 1,5 eine Lastspitze (zusammen mit Infekt-Stufe „erhöht“ ein Alarm)
  ctl: 42, // Fitness: Zeitkonstante in Tagen
  atl: 7, // Ermüdung: Zeitkonstante in Tagen
  pctl: 0.9, // persönliche Schwelle der Wochenbelastung: 90. Perzentil
  pctlDays: 180, // … aus den letzten 180 Tagen
  pctlMin: 28, // … ab 28 Wochenwerten
  zoneMid: [0.55, 0.65, 0.75, 0.85, 0.95], // Zonenmitte nach Karvonen (Anteil Herzfrequenzreserve)
  shift: 0.15, // Kurve bzw. Zonen höchstens so weit (HRR) aufs Niveau des Ø-Pulses schieben
  padHrr: 0.3, // Walking-Pad ohne Pulskurve: Gehen ≈ 30 % der Herzfrequenzreserve
  target: { k: 0.5, cap: 1.3, capRed: 1.0, width: 1.5, lifeDays: 28 },
};
export const LOAD_TIERS = [
  { key: 'rest', label: 'Erholen', text: 'Weniger als gewohnt. Gut zur Erholung – bleibt es länger so, sinkt deine Fitness langsam.' },
  { key: 'keep', label: 'Erhalten', text: 'Etwa so viel wie gewohnt – deine Fitness bleibt.' },
  { key: 'build', label: 'Aufbauen', text: 'Etwas mehr als gewohnt – so baust du Fitness auf.' },
  { key: 'over', label: 'Überlastung', text: 'Deutlich mehr als gewohnt. Das kann gut gehen – achte jetzt besonders auf Schlaf, HRV und dein Gefühl, bevor du weiter steigerst.' },
];
/** Stufe der Trainingslast: unter 0,8 Erholen, bis 1,0 Erhalten, bis 1,3 Aufbauen, darüber Überlastung. */
export function loadTier(ratio) {
  if (!isNum(ratio)) return null;
  const [a, b, c] = LOAD.tiers;
  return LOAD_TIERS[ratio < a ? 0 : ratio < b ? 1 : ratio <= c ? 2 : 3];
}

const sumMin = (segs) => segs.reduce((s, [m]) => s + m, 0);
/** Typischer Abstand der Kurvenpunkte in Minuten (Abruf: 10 Min.). */
function seriesStep(series) {
  const gaps = [];
  for (let k = 1; k < series.length; k++) {
    const g = series[k][0] - series[k - 1][0];
    if (g > 0) gaps.push(g);
  }
  return gaps.length ? clamp(median(gaps), 1, 30) : 10;
}
/** Abschnitte [Minuten, HRR] der Pulskurve im Zeitfenster [from, to) – null, wenn sie weniger als 80 % abdeckt. */
function curveSegments(series, from, to, hrr) {
  if (!Array.isArray(series) || series.length < 2 || !(to > from)) return null;
  const step = seriesStep(series);
  const segs = [];
  for (const p of series) {
    if (!Array.isArray(p) || !isNum(p[0]) || !isNum(p[1])) continue;
    const ov = Math.min(to, p[0] + step) - Math.max(from, p[0]);
    if (ov > 0) segs.push([ov, hrr(p[1])]);
  }
  return sumMin(segs) >= 0.8 * (to - from) ? segs : null;
}

/**
 * Abschnitte [Minuten, Anteil Herzfrequenzreserve] einer Aktivität – Grundlage des Trainings-TRIMP. Bevorzugt die eigene
 * Pulskurve im Zeitfenster der Aktivität, sonst Garmins Zonenminuten (``zones``, Sekunden je Zone 1–5) mit der
 * Zonenmitte nach Karvonen, sonst nur der Ø-Puls. Kurve und Zonen werden aufs Niveau des Ø-Pulses geschoben (höchstens
 * ±0,15): Garmins Zonengrenzen und die Ränder der 10-Min.-Werte verschieben sonst das Niveau – es bleibt die Form, und
 * die zählt: harte Abschnitte wiegen im TRIMP mehr als ihr Anteil am Ø-Puls (Intervalle).
 * ``shiftCurve: false`` lässt die Kurve, wie sie ist (für die Anzeige, damit Zonen und Kurve zusammenpassen).
 * Ergebnis: { segs, src: 'curve' | 'zones' | 'avg' } oder null.
 */
export function activitySegments(act, { rhr, hrMax, series = null, shiftCurve = true } = {}) {
  const dur = isNum(act?.dur) && act.dur > 0 ? act.dur / 60 : null;
  if (!dur || !isNum(rhr) || !(hrMax > rhr)) return null;
  const hrr = (bpm) => (bpm - rhr) / (hrMax - rhr);
  const start = parseClock(act.start);
  let segs = start != null ? curveSegments(series, start, start + dur, hrr) : null;
  let src = segs ? 'curve' : null;
  if (!segs && Array.isArray(act.zones) && act.zones.length === 5) {
    const mins = act.zones.map((z) => (isNum(z) && z > 0 ? z / 60 : 0));
    const tot = mins.reduce((s, m) => s + m, 0);
    if (tot >= 0.5 * dur) {
      segs = mins.map((m, k) => [m, LOAD.zoneMid[k]]).filter(([m]) => m > 0);
      // Zeit unter Zone 1 (Pausen, Aufwärmen): eine halbe Zone darunter
      if (dur - tot > 0.5) segs.push([dur - tot, LOAD.zoneMid[0] - 0.1]);
      src = 'zones';
    }
  }
  if (!segs) return isNum(act.avgHr) ? { segs: [[dur, hrr(act.avgHr)]], src: 'avg' } : null;
  const tot = sumMin(segs);
  if (isNum(act.avgHr) && (shiftCurve || src !== 'curve')) {
    const level = segs.reduce((s, [m, h]) => s + m * h, 0) / tot;
    const shift = clamp(hrr(act.avgHr) - level, -LOAD.shift, LOAD.shift);
    segs = segs.map(([m, h]) => [m, h + shift]);
  }
  return { segs: segs.map(([m, h]) => [(m * dur) / tot, h]), src };
}
export const trimpOfSegments = (segs, sex) => (segs || []).reduce((s, [m, h]) => s + m * trimpWeight(h, sex), 0);

function activityTrimp(act, rhr, hrMax, sex, series = null) {
  const seg = activitySegments(act, { rhr, hrMax, series });
  return { trimp: seg ? trimpOfSegments(seg.segs, sex) : 0, src: seg?.src ?? null };
}

/**
 * Walking-Pad als Training: Pulskurve in den Lauf-Zeiten (``units`` = [Start, Ende, Schritte] in Minuten), sonst Gehen
 * mit 30 % der Herzfrequenzreserve. Zeiten, die in einer Aktivität liegen, zählen nicht doppelt.
 */
export function padTrimp(pad, { rhr, hrMax, sex, series = null, acts = [] } = {}) {
  if (!pad || !isNum(rhr) || !(hrMax > rhr)) return 0;
  const hrr = (bpm) => (bpm - rhr) / (hrMax - rhr);
  const busy = acts.map((a) => [parseClock(a.start), parseClock(a.start) + (a.dur || 0) / 60]).filter(([s]) => s != null);
  const units = (pad.units || []).filter((u) => Array.isArray(u) && isNum(u[0]) && isNum(u[1]) && u[1] > u[0]);
  if (!units.length) return isNum(pad.minutes) && pad.minutes > 0 ? pad.minutes * trimpWeight(LOAD.padHrr, sex) : 0;
  let t = 0;
  for (const [s, e] of units) {
    if (busy.some(([a, b]) => s < b && e > a)) continue;
    const segs = curveSegments(series, s, e, hrr);
    t += segs ? trimpOfSegments(segs, sex) : (e - s) * trimpWeight(LOAD.padHrr, sex);
  }
  return t;
}

// ---------------------------------------------------------------- Anstrengung (Session-RPE) und Gym-Last

/**
 * Session-RPE (Foster 2001; für Kraft Day 2004): Anstrengung 1–10 × Minuten. Beim Krafttraining unterschätzt der Puls
 * die Last – die Gym-Last ist deshalb max(Puls-TRIMP, a · sRPE). a (TRIMP je RPE-Minute) lernt Puls aus deinen
 * Rad-Einheiten mit Anstrengung (Median von TRIMP ÷ sRPE, ab 3 Fahrten), bis dahin gilt ein Startwert. Ohne Eingabe
 * schätzt Puls die Anstrengung einer Gym-Einheit aus Sätzen, Wiederholungen und der Muskel-Belastung.
 */
export const RPE = {
  a0: 0.2, // Startwert: TRIMP je RPE-Minute (Rad um 60 % der Herzfrequenzreserve fühlt sich wie 5–6 an)
  calibMin: 3, // so viele Fahrten mit Anstrengung braucht die Kalibrierung
  calibDays: 180, // … aus den letzten 180 Tagen
  calibN: 30, // … höchstens die letzten 30
  minMin: 20, // Fahrten ab 20 Min. (kürzer: der Puls hinkt hinterher)
  ratio: [0.03, 1.5], // plausibles TRIMP ÷ sRPE einer Fahrt (sonst Tippfehler oder Messfehler)
  est: [3, 8], // Schätzung ohne Eingabe bleibt in diesem Bereich
  hard: 8, // ab dieser Anstrengung braucht ein Split eher 72 als 48 Std.
  drift: { n: 3, days: 10, delta: 1.5, hist: 3, histDays: 180 }, // „fühlt sich härter an“: 3 Einheiten je ≥ 1,5 über deinem Üblichen
  expire: 36, // Stunden: so lange fragt Puls nach einer Einheit
};

/** Regionen für Muskelkater im Morgen-Check (Brust/Schulter ↔ Push, Rücken ↔ Pull, Beine). */
export const SORE_LABELS = { chest: 'Brust/Schulter', back: 'Rücken', legs: 'Beine' };

/** Gültige Anstrengungen { Aktivitäts-Id: 1–10 } (alles andere fällt weg). */
export function cleanRpe(raw) {
  const out = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const [id, v] of Object.entries(raw)) {
    const n = Number(v);
    if (Number.isInteger(n) && n >= 1 && n <= 10) out[String(id)] = n;
  }
  return out;
}

/** Anstrengung, die der Puls-Strain einer Einheit nahelegt (allgemein: Strain 4 ≈ 3, 10 ≈ 6, 18 ≈ 10). */
export const rpeFromStrain = (strain) => (isNum(strain) ? clamp(Math.round(1 + strain / 2), 1, 10) : null);

/**
 * Geschätzte Anstrengung einer Gym-Einheit ohne Eingabe: Sätze (gegen 12 als Mitte), Wiederholungen je Satz
 * (schwer bei wenigen) und die Muskel-Belastung aus Dauer und Puls. Ergebnis 3–8 in halben Schritten oder null.
 */
export function rpeEstimate(a) {
  if (Sp.activityKind(a) !== 'gym' || !(a?.dur > 0)) return null;
  const ml = muscleLoad(a)?.score ?? 5;
  const { sets, reps } = Sp.gymVolume(a);
  let r = 4 + (ml - 5) * 0.3;
  if (isNum(sets) && sets > 0) {
    r += clamp((sets - 12) / 8, -1, 1.5);
    const rps = isNum(reps) && reps > 0 ? reps / sets : null;
    if (rps != null) r += rps <= 6 ? 0.5 : rps >= 15 ? -0.3 : 0;
  }
  return Math.round(clamp(r, RPE.est[0], RPE.est[1]) * 2) / 2;
}

/** a = Median(TRIMP ÷ sRPE) aus Rad-Einheiten mit Anstrengung (letzte 180 Tage), sonst der Startwert. */
export function rpeCalibration(days, rpe = {}) {
  const ratios = [];
  const lastDate = days[days.length - 1]?.date;
  const from = lastDate ? addDays(lastDate, -RPE.calibDays) : null;
  for (const d of days) {
    if (from && d.date < from) continue;
    for (const a of d.acts || []) {
      const r = rpe[String(a.id)];
      const min = (a.dur || 0) / 60;
      if (!r || Sp.activityKind(a) !== 'bike' || min < RPE.minMin || !(a.trimp > 0) || !a.trimpSrc) continue;
      const q = a.trimp / (r * min);
      if (q >= RPE.ratio[0] && q <= RPE.ratio[1]) ratios.push(q);
    }
  }
  const use = ratios.slice(-RPE.calibN);
  return use.length >= RPE.calibMin ? { a: median(use), n: use.length, src: 'rides' } : { a: RPE.a0, n: use.length, src: 'prior' };
}

/**
 * Last einer Einheit (TRIMP-Einheiten). Gym: max(Puls-TRIMP, a · sRPE) mit deiner Anstrengung, sonst der Schätzung.
 * Alle anderen Sportarten: das Puls-TRIMP (Rad ist die Eichung). Ergebnis: { load, src: 'puls'|'rpe'|'est', rpe, srpe }.
 */
export function actLoad(a, rpe = null, cal = { a: RPE.a0 }) {
  const trimp = isNum(a?.trimp) ? a.trimp : 0;
  const own = isNum(rpe) && rpe >= 1 && rpe <= 10 ? rpe : null;
  if (Sp.activityKind(a) !== 'gym') return { load: trimp, src: 'puls', rpe: own, own: own != null, srpe: own != null ? own * ((a?.dur || 0) / 60) : null };
  const r = own ?? rpeEstimate(a);
  if (r == null) return { load: trimp, src: 'puls', rpe: null, own: false, srpe: null };
  const srpe = r * ((a.dur || 0) / 60);
  const felt = cal.a * srpe;
  return { load: Math.max(trimp, felt), src: felt > trimp ? (own != null ? 'rpe' : 'est') : 'puls', rpe: r, own: own != null, srpe };
}

/**
 * Vorschlag für die Frage „Wie hart war …?“: Gym aus der Schätzung (der Puls unterschätzt Kraft), Rad mit Eichung aus
 * deinem TRIMP je Minute, sonst aus dem Strain. 1–10.
 */
export function rpeSuggest(model, a) {
  if (!a) return null;
  if (Sp.activityKind(a) === 'gym') {
    const e = rpeEstimate(a);
    return e != null ? clamp(Math.round(e), 1, 10) : rpeFromStrain(a.strain);
  }
  const cal = model?.rpe?.cal;
  const min = (a.dur || 0) / 60;
  if (Sp.activityKind(a) === 'bike' && cal?.src === 'rides' && min >= RPE.minMin && a.trimp > 0) return clamp(Math.round(a.trimp / (cal.a * min)), 1, 10);
  return rpeFromStrain(a.strain);
}

/**
 * Fühlen sich die letzten Einheiten härter an, als der Puls zeigt? Je Einheit mit Anstrengung: Abstand zur Erwartung
 * aus dem Strain, verglichen mit deinem üblichen Abstand bei dieser Sportart (mind. 3 frühere Einheiten). Liegen die
 * letzten 3 Einheiten (in 10 Tagen) alle ≥ 1,5 darüber, ist das ein Hinweis – Einheiten nach Alkohol zählen nicht.
 * ``conf`` = Störfaktoren { Datum: { a: Gläser } } (Alkohol am Vorabend). Ergebnis: { n, delta, items } oder null.
 */
function rpeDriftAt(days, i, rpe, conf = {}) {
  const D = RPE.drift;
  const from = addDays(days[i].date, -(D.days - 1));
  const recent = [];
  for (let k = i; k >= 0 && days[k].date >= from && recent.length < D.n; k--) {
    if ((conf[addDays(days[k].date, -1)]?.a || 0) > 0) continue; // nach Alkohol fühlt sich alles härter an
    const acts = [...(days[k].acts || [])].reverse();
    for (const a of acts) {
      if (recent.length >= D.n) break;
      if (rpe[String(a.id)] && (a.dur || 0) >= 600) recent.push({ k, a });
    }
  }
  if (recent.length < D.n) return null;
  const items = [];
  for (const { k, a } of recent) {
    const kind = Sp.activityKind(a);
    const res = (x) => rpe[String(x.id)] - rpeFromStrain(x.strain);
    const hist = [];
    const histFrom = addDays(days[k].date, -D.histDays);
    for (let j = k; j >= 0 && days[j].date >= histFrom; j--) {
      for (const x of days[j].acts || []) {
        if (x === a || !rpe[String(x.id)] || (x.dur || 0) < 600 || Sp.activityKind(x) !== kind || !isNum(x.strain)) continue;
        if (j === k && parseClock(x.start) >= parseClock(a.start)) continue; // nur frühere Einheiten
        if (recent.some((y) => y.a === x)) continue;
        hist.push(res(x));
      }
    }
    if (hist.length < D.hist || !isNum(a.strain)) return null;
    const delta = res(a) - median(hist);
    if (delta < D.delta) return null;
    items.push({ date: days[k].date, id: a.id, rpe: rpe[String(a.id)], delta });
  }
  return { n: items.length, delta: mean(items.map((x) => x.delta)), items };
}

/** Ein Tag weiter in den gleitenden Schnitten (ohne Startwert; ``val`` korrigiert die fehlende Vorgeschichte). */
const ewLam = { a: LOAD.acute, c: LOAD.chronic, ctl: 1 - Math.exp(-1 / LOAD.ctl), atl: 1 - Math.exp(-1 / LOAD.atl), cp: LOAD.chronic };
/** ``x`` = Trainingslast (mit Anstrengung), ``xp`` = nur Puls-TRIMP (chronisch, für den Ziel-Strain auf dem Ring). */
function ewStep(prev, x, xp = x) {
  const p = prev || { a: 0, c: 0, ctl: 0, atl: 0, cp: 0, n: 0 };
  const out = { n: p.n + 1 };
  for (const k of Object.keys(ewLam)) out[k] = (p[k] ?? 0) + ewLam[k] * ((k === 'cp' ? xp : x) - (p[k] ?? 0));
  return out;
}
/** Gleitender Schnitt mit Korrektur für die ersten Tage (wie ein Mittel über die vorhandenen Tage). */
export function ewVal(s, key) {
  if (!s || !s.n) return null;
  return s[key] / (1 - (1 - ewLam[key]) ** s.n);
}

/** Quantil q (0–1) mit linearer Interpolation. */
export function quantile(a, q) {
  const s = a.filter(isNum).sort((x, y) => x - y);
  if (!s.length) return null;
  const pos = (s.length - 1) * q;
  const lo = Math.floor(pos);
  return s[lo] + (s[Math.min(s.length - 1, lo + 1)] - s[lo]) * (pos - lo);
}

/**
 * Trainingslast am Morgen von Tag i (ohne heute): akut von gestern gegen chronisch von vor 7 Tagen (entkoppelt),
 * Fitness, Ermüdung und Form von gestern, Monotonie und Wochenbelastung der letzten 7 Tage (Foster 1998).
 */
function trainingLoadDay(d, i, days) {
  const y = days[i - 1]?.ew;
  const old = days[i - 1 - LOAD.lag]?.ew;
  d.load = null;
  if (y && old && y.n >= LOAD.minDays) {
    const acute = ewVal(y, 'a');
    const chronic = ewVal(old, 'c');
    if (chronic >= LOAD.minChronic) {
      const ratio = acute / chronic;
      d.load = { acute, chronic, chronicNow: ewVal(y, 'c'), ratio, tier: loadTier(ratio).key };
    }
  }
  if (y && y.n >= LOAD.atl) {
    const ctl = ewVal(y, 'ctl');
    const atl = ewVal(y, 'atl');
    d.pmc = { ctl, atl, tsb: ctl - atl, ready: y.n >= LOAD.ctl };
  } else d.pmc = null;
  d.mono = null;
  // Tage ohne Messung zählen nicht als Ruhetag; die Woche wird aus den gemessenen Tagen hochgerechnet
  const w = i >= 7 ? days.slice(i - 7, i).filter((x) => !x.loadGap).map((x) => x.trainLoad ?? x.trainTrimp ?? 0) : [];
  if (w.length >= 4) {
    const s = sd(w);
    const value = s > 1e-6 ? mean(w) / s : null;
    const week = mean(w) * 7;
    const foster = value != null ? week * value : null;
    const hist = [];
    for (let k = Math.max(0, i - LOAD.pctlDays); k < i; k++) if (isNum(days[k].mono?.foster)) hist.push(days[k].mono.foster);
    const p90 = hist.length >= LOAD.pctlMin ? quantile(hist, LOAD.pctl) : null;
    d.mono = { value, week, foster, p90, high: isNum(foster) && isNum(p90) && foster > p90 };
  }
}

/**
 * Wie sich das Verhältnis der nächsten Tage entwickelt, wenn du ``loads`` trainierst (TRIMP je Tag ab heute).
 * Der chronische Teil steht schon fest (er ist 7 Tage alt). Ergebnis: Verhältnis am Morgen von Tag i+1, i+2, …
 */
export function loadForecast(model, i, loads) {
  const days = model.days;
  const y = days[i - 1]?.ew;
  if (!days[i]?.load || !y) return null;
  let a = ewVal(y, 'a');
  return loads.map((x, k) => {
    a += LOAD.acute * (Math.max(0, x) - a);
    // Morgen von Tag i+k+1: chronisch vom Abend des Tags i+k−7
    const c = ewVal(days[i + k - LOAD.lag]?.ew, 'c');
    return isNum(c) && c >= LOAD.minChronic ? a / c : null;
  });
}

/** Alltags-TRIMP an einem normalen Tag: Median der letzten 4 Wochen (ohne heute), ab 7 Tagen. */
function lifeBase(days, i) {
  const xs = [];
  for (let k = Math.max(0, i - LOAD.target.lifeDays); k < i; k++) if (isNum(days[k].lifeTrimp) && isNum(days[k].trimp)) xs.push(days[k].lifeTrimp);
  return xs.length >= 7 ? median(xs) : null;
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
// ---------------------------------------------------------------- Energie im Training (Keytel 2005)

/**
 * Energieumsatz in kcal/min aus dem Puls – Keytel et al. 2005 (J Sports Sci 23:289–297), Modell ohne VO2max:
 * Mann −55,0969 + 0,6309·HF + 0,1988·kg + 0,2017·Alter, Frau −20,4022 + 0,4472·HF − 0,1263·kg + 0,074·Alter (kJ/min).
 */
export function keytelKcalMin(hr, { kg, age, sex }) {
  const kj = sex === 'female' ? -20.4022 + 0.4472 * hr - 0.1263 * kg + 0.074 * age : -55.0969 + 0.6309 * hr + 0.1988 * kg + 0.2017 * age;
  return Math.max(0, kj / 4.184);
}
/** Netto über dem Ruheumsatz (Grundumsatz je Minute) – der steckt schon in der Alltagsbasis. */
export const netKcalMin = (hr, person) => Math.max(0, keytelKcalMin(hr, person) - (person.bmr || 0) / 1440);

/** Schweiß in Litern je Trainingsstunde, Zone 1–5 (0,5–1,0 L/h nach Intensität). */
export const SWEAT_L_H = [0.5, 0.6, 0.75, 0.9, 1.0];
const hrZoneOf = (bpm, zones) => {
  if (bpm < zones[0].lo) return -1;
  let z = 4;
  while (z > 0 && bpm < zones[z].lo) z--;
  return z;
};

/**
 * Training eines Tages: kcal (netto über Ruheumsatz) und Schweiß aus den Pulsminuten ab Zone 1 (5-bpm-genau, wie die
 * Zonenminuten) – ohne Tagespuls aus den Aktivitäten (Ø-Puls × Dauer). person: { kg, age, sex, bmr }.
 */
export function trainingLoad(d, S, person) {
  const rhr = d.rhrRef ?? 60;
  const zones = hrZones(rhr, S.maxHr);
  const hist = Array.isArray(d.raw?.hr?.hist) ? d.raw.hr.hist : null;
  let kcal = 0;
  let sweat = 0;
  let min = 0;
  let trimp = 0; // TRIMP aus diesen Minuten (der Rest des Tages-TRIMP ist Alltag)
  const add = (bpm, minutes) => {
    const z = hrZoneOf(bpm, zones);
    if (z < 0 || !(minutes > 0)) return;
    kcal += minutes * netKcalMin(bpm, person);
    sweat += (minutes / 60) * SWEAT_L_H[z];
    min += minutes;
    trimp += minutes * trimpWeight((bpm - rhr) / (S.maxHr - rhr), S.sex);
  };
  if (hist) hist.forEach((m, i) => add(binMid(i), m));
  else for (const a of d.acts || []) if (isNum(a.avgHr) && isNum(a.dur)) add(a.avgHr, a.dur / 60);
  const everyday = isNum(d.trimp) ? Math.max(0, d.trimp - trimp) : null;
  return { kcal: Math.round(kcal), sweat: Math.round(sweat * 100) / 100, min: Math.round(min), trimp, everyday };
}

/**
 * Zeit einer Einheit in deinen Puls-Zonen (Karvonen, wie am Tag) – aus denselben Abschnitten wie ihr Strain:
 * Pulskurve im Zeitfenster (so wie gezeigt, ohne Verschiebung), sonst Garmins Zonenzeiten aufs Niveau des Ø-Pulses
 * umgerechnet, sonst nur der Ø-Puls.
 * Ergebnis: { zones: [{ zone, lo, hi, min, pct }], below: { min, pct }, src: 'curve' | 'zones' | 'avg' } oder null.
 */
export function actZones(act, d, S) {
  const rhr = d?.rhrRef;
  const hrMax = S?.maxHr;
  const series = Array.isArray(d?.raw?.hr?.series) ? d.raw.hr.series : null;
  const seg = activitySegments(act, { rhr, hrMax, series, shiftCurve: false });
  if (!seg) return null;
  const zones = hrZones(rhr, hrMax);
  const mins = [0, 0, 0, 0, 0, 0]; // Z1–Z5, dann unter Z1
  for (const [m, h] of seg.segs) {
    const z = hrZoneOf(rhr + h * (hrMax - rhr), zones);
    mins[z < 0 ? 5 : z] += m;
  }
  const tot = mins.reduce((s, m) => s + m, 0);
  if (!(tot > 0)) return null;
  const pct = apportion(mins.map((m) => (100 * m) / tot), 100);
  return { zones: zones.map((z, k) => ({ ...z, min: Math.round(mins[k]), pct: pct[k] })), below: { min: Math.round(mins[5]), pct: pct[5] }, src: seg.src };
}

/**
 * Pulskurve einer Einheit aus der 10-Min.-Kurve des Tages (nur an Detail-Tagen, die letzten 14): Punkte in der Mitte
 * jedes Abschnitts, mit ``pad`` Minuten davor und danach. Ergebnis: { from, to, pts: [[Minute, bpm]] } oder null.
 */
export function actCurve(d, act, pad = 10) {
  const s = Array.isArray(d?.raw?.hr?.series) ? d.raw.hr.series.filter((p) => Array.isArray(p) && isNum(p[0]) && isNum(p[1])) : null;
  const from = parseClock(act?.start);
  const len = isNum(act?.dur) ? act.dur / 60 : 0;
  if (!s || s.length < 2 || from == null || !(len > 0)) return null;
  const to = from + len;
  const step = seriesStep(s);
  const pts = s.map(([m, v]) => [m + step / 2, v]).filter(([m]) => m >= from - pad && m <= to + pad);
  // mindestens 2 Punkte innerhalb der Einheit – sonst lieber die Zonenbalken
  if (pts.filter(([m]) => m >= from && m <= to).length < 2) return null;
  return { from, to, pts };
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
    // Herkunft des Max-Pulses: von dir eingetragen, in deinen Einheiten gemessen oder nur nach Formel (Tanaka)
    maxHrSrc: Number(user.maxHr) ? 'user' : observed != null && observed >= tanaka ? 'measured' : 'formula',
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
/**
 * Zusätzliche Beiträger, die nur zählen, wenn die Uhr die Messwerte liefert (sonst bleibt der Score wie bisher):
 * Erholsamkeit = wann dein Puls in der Nacht zur Ruhe kam (Erholungs-Index). Mit ihm werden alle Teile auf 100 umgerechnet.
 */
export const SLEEP_EXTRA = { calm: 5 };

/**
 * Erholungs-Index (wie Ouras „Recovery Index“): wann in der Nacht dein Puls am tiefsten war (tiefster 5-Min.-Schnitt,
 * sleep.hrLoAt = Anteil der Nacht). Kommt der Puls vor der Hälfte der Nacht zur Ruhe, hat sich der Körper gut erholt;
 * kurz vor dem Aufwachen heißt: er war lange beschäftigt (spätes Essen, Alkohol, hartes Training, Infekt).
 * f (0–1): absolut (bis 50 % voll, ab 90 % null) und – ab 7 eigenen Nächten – gegen deine Basis (Median der letzten
 * 30 Nächte: bis 5 %-Punkte später voll, ab 35 später null), je zur Hälfte.
 */
export const NIGHT_HR = { good: 0.5, zero: 0.9, late: 0.75, later: 0.15, baseNights: 30, baseSpan: 60, minBase: 7 };

export function nightHr(sl, days = [], i = days.length) {
  if (!sl || !isNum(sl.hrLoAt) || !isNum(sl.hrLo)) return null;
  const at = clamp(sl.hrLoAt, 0, 1);
  const span = isNum(sl.bed) && isNum(sl.wake) && sl.wake > sl.bed ? sl.wake - sl.bed : isNum(sl.dur) ? sl.dur / 60 : null;
  const lowMin = span != null ? Math.round(at * span) : null;
  const clock = lowMin != null && isNum(sl.bed) ? sl.bed + lowMin : null;
  const prev = [];
  for (let k = i - 1; k >= Math.max(0, i - NIGHT_HR.baseSpan) && prev.length < NIGHT_HR.baseNights; k--) {
    const x = days[k]?.nightHr?.at;
    if (isNum(x)) prev.push(x);
  }
  const base = prev.length >= NIGHT_HR.minBase ? median(prev) : null;
  const abs = clamp(1 - (at - NIGHT_HR.good) / (NIGHT_HR.zero - NIGHT_HR.good), 0, 1);
  const rel = base != null ? clamp(1 - (at - base - 0.05) / 0.3, 0, 1) : null;
  const later = base != null ? at - base : null;
  const state = at >= NIGHT_HR.late || (later != null && later >= 2 * NIGHT_HR.later) ? 'late' : at >= NIGHT_HR.good || (later != null && later >= NIGHT_HR.later) ? 'later' : 'good';
  const when = clock != null ? `um ${fmtClock(clock)}` : `nach ${Math.round(at * 100)} % der Nacht`;
  const usual = base != null ? ` (sonst nach ${Math.round(base * 100)} % der Nacht)` : '';
  const text = state === 'good'
    ? `Dein Puls kam ${when} zur Ruhe – früh in der Nacht. Dein Körper konnte sich gut erholen.`
    : state === 'later'
      ? `Dein Puls kam erst ${when} zur Ruhe${usual || ` – nach ${Math.round(at * 100)} % der Nacht`}.`
      : `Dein Puls kam erst ${when} zur Ruhe – kurz vor dem Aufwachen${usual}.`;
  return {
    lo: sl.hrLo,
    at,
    avg: isNum(sl.hrAvg) ? sl.hrAvg : null,
    lowMin,
    clock,
    base,
    n: prev.length,
    later,
    f: rel != null ? (abs + rel) / 2 : abs,
    state,
    text,
    tip: state === 'good' ? '' : 'Spätes Essen, Alkohol und hartes Training am Abend halten den Puls oft länger hoch.',
    hrvDeep: isNum(sl.hrvDeep) ? sl.hrvDeep : null,
    restless: isNum(sl.restless) ? sl.restless : null,
  };
}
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

  // Erholsamkeit: wann der Puls in der Nacht zur Ruhe kam (nur mit Puls-Kurve der Nacht)
  const nh = d.nightHr;
  if (nh) {
    const pctAt = `${Math.round(nh.at * 100)} %`;
    add('calm', 'Erholsamkeit', nh.f, nh.clock != null ? `Puls-Tief ${fmtClock(nh.clock)}` : `Puls-Tief nach ${pctAt}`, `nach ${pctAt} der Nacht${nh.base != null ? ` · sonst ${Math.round(nh.base * 100)} %` : ' · gut: vor 50 %'}`, `Puls kam erst spät zur Ruhe (${nh.clock != null ? `${fmtClock(nh.clock)}, ` : ''}nach ${pctAt} der Nacht)`);
  }

  // Umgewichten und auf ganze Punkte verteilen: Summe der Beiträger = Score
  const W = { ...SLEEP_WEIGHTS, ...SLEEP_EXTRA };
  const wsum = parts.reduce((s, p) => s + W[p.key], 0);
  const maxes = apportion(parts.map((p) => (100 * W[p.key]) / wsum), 100);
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
    reweighted: Object.keys(SLEEP_WEIGHTS).some((k) => !parts.some((p) => p.key === k)),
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

/**
 * Ziel-Strain: Training heute T = C · (1 + 0,5 · (Recovery − 50) ÷ 50) mit C = deine gewohnte Trainingslast (chronisch),
 * höchstens so viel, dass das Verhältnis nach heute 1,3 nicht übersteigt (an roten Tagen 1,0). Dazu dein normaler
 * Alltag – so passt das Ziel zum Strain-Ring (der zählt den ganzen Tag). Ohne 4 Wochen Daten wie bisher aus der Recovery.
 * Warnsignale deckeln. ``notes`` nennen die Anpassung, ``why`` den Grund in einem Satz.
 */
function setTarget(d, i, days) {
  if (d.recovery == null) {
    d.target = null;
    return;
  }
  const R = d.recovery;
  const W = LOAD.target.width;
  const notes = [];
  const L = d.load;
  const base = lifeBase(days, i);
  const y = days[i - 1]?.ew;
  const c7 = ewVal(days[i - LOAD.lag]?.ew, 'c'); // nach heute zählt chronisch von vor 7 Tagen
  let c;
  let why;
  let trimp = null;
  let lo = null;
  let hi = null;
  let share = 1;
  if (L && base != null && y && isNum(c7) && c7 >= LOAD.minChronic) {
    const C = L.chronicNow;
    // Last mit Anstrengung (Gym) → Puls-TRIMP für den Ring: mit deinem gewohnten Anteil (Puls ÷ Last, chronisch)
    const Cp = ewVal(y, 'cp');
    share = isNum(Cp) && C > 0 ? clamp(Cp / C, 0.2, 1) : 1;
    const f = 1 + (LOAD.target.k * (R - 50)) / 50;
    trimp = C * f;
    const red = d.zone === 'red';
    const lim = red ? LOAD.target.capRed : LOAD.target.cap;
    const max = Math.max(0, (lim * c7 - (1 - LOAD.acute) * ewVal(y, 'a')) / LOAD.acute);
    why = `Recovery ${R} % – heute ${f >= 1.1 ? 'etwas mehr als' : f <= 0.9 ? 'weniger als' : 'etwa'} dein gewohntes Training.`;
    if (trimp > max) {
      trimp = max;
      notes.push(red ? 'capRed' : 'cap');
      const r = de(lim);
      why = max < 1
        ? `Heute nur locker oder Pause: Deine Last liegt schon über ${red ? 'deinem gewohnten Niveau' : `dem ${r}-Fachen deines gewohnten Niveaus`}.`
        : red
          ? 'Gedeckelt: An einem roten Tag soll deine Last nicht über dein gewohntes Niveau steigen.'
          : `Gedeckelt: Mehr würde deine Last über das ${r}-Fache deines gewohnten Niveaus heben.`;
      // gedeckelt: die Grenze ist das obere Ende des Bereichs
      hi = strainFromTrimp(base + max * share);
      lo = Math.max(0, hi - 2 * W);
      c = hi - W;
    } else {
      c = strainFromTrimp(base + trimp * share);
      if (L.ratio < LOAD.tiers[0] && R >= 50) notes.push('low');
    }
  } else {
    c = 5.5 + 0.125 * R;
    notes.push('learning');
    why = `Recovery ${R} %. Dein gewohntes Training kennt Puls ab 4 Wochen Daten – bis dahin zählt nur die Recovery.`;
  }
  let capped = null;
  if (d.alarm) {
    capped = 7;
    notes.push('alarm');
    why = 'Warnsignale – heute höchstens locker bewegen.';
  } else if ((d.ill?.level ?? 0) >= 2) {
    // Infekt-Stufe „erhöht“: nur locker – wie die Trainingsempfehlung
    capped = 9;
    notes.push('ill');
    why = 'Infekt-Zeichen – heute nur locker.';
  }
  if (capped != null && c > capped) {
    c = capped;
    lo = null;
    hi = null;
  }
  c = clamp(c, 4, 19);
  const low = round1(lo != null ? clamp(lo, 0, 21) : c - W);
  const high = round1(hi != null ? clamp(hi, low, 21) : c + W);
  d.target = { low, high, notes, why, trimp: isNum(trimp) ? Math.round(trimp) : null, base: base != null ? Math.round(base) : null, share };
}

/** Erster Durchlauf je Tag: Messwerte, Belastung, Schlaf, Trends – alles, was das Infekt-Modell braucht (ohne Recovery). */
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
    hrLo: firstNum(sl?.hrLo), // tiefster 5-Min.-Schnitt des Schlafpulses (optionales Infekt-Signal)
  };

  // Belastung
  const rhrHist = win(30, (x) => x.rhr);
  d.rhrRef = Math.round(median(d.rhr != null ? [...rhrHist, d.rhr] : rhrHist) ?? 60);
  const hist = Array.isArray(raw.hr?.hist) ? raw.hr.hist : null;
  const series = Array.isArray(raw.hr?.series) ? raw.hr.series : null;
  d.acts = (raw.acts || []).map((a) => {
    const { trimp, src } = activityTrimp(a, d.rhrRef, S.maxHr, S.sex, series);
    return { ...a, trimp, trimpSrc: src, strain: strainFromTrimp(trimp) };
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
  // Puls in der Nacht: Tiefpunkt und wann er kam (Erholungs-Index)
  d.nightHr = nightHr(sl, days, i);

  // Regelmäßigkeit (SRI, 7 und 14 Tage) und Basis für Tief- und REM-Anteil
  d.sleepIv = asleepIntervals(sl);
  d.sriAgree = d.sleepIv && days[i - 1]?.sleepIv ? sriAgree(days[i - 1].sleepIv, d.sleepIv) : null;
  d.sri = sriWindow(days, i, 7, d);
  d.sri14 = sriWindow(days, i, 14, d);
  d.stageBase = stageBaseline(days, i);

  // Trainings-TRIMP: nur Training (Aktivitäten + Walking-Pad), der Alltag läuft getrennt mit
  d.padTrimp = padTrimp(d.pad, { rhr: d.rhrRef, hrMax: S.maxHr, sex: S.sex, series, acts: d.acts });
  d.trainTrimp = d.acts.reduce((s, a) => s + a.trimp, 0) + d.padTrimp;
  d.lifeTrimp = d.trimp != null ? Math.max(0, d.trimp - d.trainTrimp) : null;
  // Tag ohne Puls, Aktivität und Walking-Pad (Uhr nicht getragen, Lücke im Abruf): unbekannt, kein Ruhetag – die
  // Schnitte bleiben stehen, sonst sähe das erste Training danach wie eine Lastspitze aus. Nach mehr als 14 Tagen
  // ohne Messung beginnt Puls neu (wie am Anfang: Verhältnis erst nach 4 Wochen).
  d.loadGap = d.trimp == null && !d.pad ? (days[i - 1]?.loadGap ?? 0) + 1 : 0;
  // Trainingslast (mit Anstrengung) und gleitende Schnitte folgen in loadDay – die Gym-Last braucht die Eichung aus
  // allen Rad-Einheiten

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
  // HRV-Status (Niveau gegen Normalbereich, hrvTrend/hrvNormal) folgt im zweiten Durchlauf – er braucht das Kalman-Niveau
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

/**
 * Trainingslast je Tag (nach computeDay, der Reihe nach): Last jeder Einheit (Gym mit Anstrengung, siehe actLoad),
 * gleitende Schnitte, Verhältnis, Fitness/Form, Monotonie – und ob sich die letzten Einheiten härter anfühlen als sonst.
 * ``ctx`` = { rpe: { Id: 1–10 }, cal: Eichung, conf: Störfaktoren }.
 */
function loadDay(d, i, days, ctx) {
  d.acts = d.acts.map((a) => {
    const L = actLoad(a, ctx.rpe[String(a.id)] ?? null, ctx.cal);
    return { ...a, trainLoad: L.load, loadSrc: L.src, rpe: L.own ? L.rpe : null, rpeEst: L.own || L.rpe == null ? null : L.rpe };
  });
  d.trainLoad = d.acts.reduce((s, a) => s + a.trainLoad, 0) + d.padTrimp;
  const prevEw = days[i - 1]?.ew ?? null;
  d.ew = !d.loadGap ? ewStep(prevEw, d.trainLoad, d.trainTrimp) : d.loadGap <= LOAD.maxGap ? prevEw : null; // Stand am Abend (inkl. heute)
  trainingLoadDay(d, i, days);
  d.rpeDrift = Object.keys(ctx.rpe).length ? rpeDriftAt(days, i, ctx.rpe, ctx.conf) : null;
}

// ---------------------------------------------------------------- Recovery-Kern

/**
 * Konstanten der Recovery an einer Stelle (erklärt in Einstellungen → „So rechnet Puls“ → Recovery).
 * HRV: lnRMSSD über ein lokales Niveau-Modell (Kalman-Filter) – r = (1,4826 · MAD der Tagesdifferenzen)² ÷ 2,
 * q = 0,025 · r. Basis für HRV, Ruhepuls, Atmung und Temperatur robust (Median, 1,4826 · MAD), ohne Infekt-Phasen.
 * S = c · Σ w · z (c korrigiert Korrelationen der z-Werte) − Abzüge; Recovery = 100 · Φ(S + offset).
 */
export const RECOVERY = {
  baseNights: 30, // Basis aus den letzten 30 gültigen Nächten …
  baseSpan: 60, // … höchstens 60 Tage zurück
  minNights: 5, // HRV und Ruhepuls zählen ab 5 eigenen Nächten
  calibNights: 14, // vorher rechnet Puls wie bisher (Teilwerte gewichtet: HRV 50 %, Ruhepuls 20 %, Schlaf 30 %)
  floor: { hrv: 0.06, rhr: 2, resp: 0.3, temp: 0.2 }, // Mindest-Streuung (ln HRV, bpm, Atemzüge/Min., °C)
  q: 0.025, // Kalman: Niveau-Rauschen q = 0,025 · r
  rSd: [0.04, 0.35], // Grenzen für die Mess-Streuung √r einer Nacht (ln HRV)
  pairGap: 3, // Tagesdifferenzen auch über bis zu 2 fehlende Nächte (das Niveau wandert in 3 Tagen kaum: 3 · q ≪ r)
  innov: 2.5, // Innovationstest: Abweichung vom erwarteten Niveau in Standardabweichungen (eine Nacht oder zwei zusammen)
  innovEach: 1, // beim Zwei-Nächte-Test muss jede Nacht für sich mindestens 1 Standardabweichung darunter liegen
  jump: 1, // dann darf das Niveau nach unten springen: P + r (stufenlos ab −2), der Filter glättet echte Einbrüche nicht weg
  w: { hrv: 0.34, rhr: 0.1, sleep: 0.14, calm: 0.05 }, // Gewicht je z-Wert in S (calm: Erholungs-Index, nur mit Puls-Kurve der Nacht)
  calmFloor: 0.08, // Mindest-Streuung des Puls-Tief-Zeitpunkts (Anteil der Nacht)
  calmMin: 7, // Erholungs-Index zählt ab 7 eigenen Nächten
  lambda: 0.3, // Korrelation der z-Werte, zur Einheitsmatrix geschrumpft
  corrDays: 90,
  corrMin: 20,
  sleepSd: [60, 120], // σ_Δ (Streuung von Schlaf − Bedarf) in Minuten: 1 Std. zu wenig zählt höchstens wie 1 z
  sleepZ: [-3, 1.5], // mehr Schlaf als nötig zählt nur begrenzt
  pen: { resp: { from: 1.5, per: 0.12, max: 0.4 }, temp: { from: 1.5, per: 0.1, max: 0.3 } }, // z-Abzüge in S
  offset: 0.32, // 100 · Φ(0,32) ≈ 63 %: ein Tag, an dem alles genau normal ist – Ø über echte Tage ≈ 55–60 %
  swc: 0.5, // kleinste bedeutsame Änderung: 0,5 × eigene Streuung
  swcMin: 3, // … für die Recovery mindestens 3 Punkte
  noise: { rhr: 0.5, sleep: 25 }, // Messfehler: halbe Ruhepuls-Streuung, ±25 Min. Schlaf am Handgelenk
  oldWeights: { hrv: 0.5, rhr: 0.2, sleep: 0.3 }, // bisheriger Pfad (wenig Historie)
  cap: { alarm: 33, ill: 55 }, // Obergrenze bei Alarm bzw. Infekt-Stufe „erhöht“
  loadSpike: LOAD.spike, // Lastspitze: Trainingslast über 1,5 – zusammen mit „erhöht“ ein Alarm
};
/** Recovery an einem Tag, an dem alles normal ist (≈ 63 %). */
export const recNeutral = () => 100 * normCdf(RECOVERY.offset);

/** Robuste Basis (Median, 1,4826 · MAD) aus den letzten gültigen Nächten vor Tag i – ohne maskierte Tage (Infekte). */
function robustBase(days, i, f, mask, floor, min = RECOVERY.minNights) {
  const v = [];
  for (let k = i - 1; k >= Math.max(0, i - RECOVERY.baseSpan) && v.length < RECOVERY.baseNights; k--) {
    if (mask?.[k]) continue;
    const x = f(days[k]);
    if (isNum(x)) v.push(x);
  }
  if (v.length < min) return null;
  const med = median(v);
  const mad = median(v.map((x) => Math.abs(x - med)));
  // ``mean`` heißt aus Kompatibilität so – es ist der Median
  return { mean: med, sd: Math.max(floor, 1.4826 * mad), n: v.length, src: 'own' };
}

/** Zahl gültiger HRV-Nächte für die Basis (für „lernt noch“). */
function baseCount(days, i, mask) {
  let n = 0;
  for (let k = i - 1; k >= Math.max(0, i - RECOVERY.baseSpan) && n < RECOVERY.baseNights; k--) if (!mask?.[k] && isNum(days[k].hrv) && days[k].hrv > 0) n++;
  return n;
}

/**
 * Mess-Streuung r einer Nacht (ln HRV) aus den Tagesdifferenzen: r = (1,4826 · MAD)² ÷ 2. Ab 10 Paaren.
 * Ein Paar = zwei gültige Nächte höchstens ``pairGap`` Tage auseinander (Uhr nicht jede Nacht getragen), nie über Infekt-Tage hinweg.
 */
function nightNoise(days, i, mask) {
  const dif = [];
  let next = null;
  for (let k = i - 1; k >= Math.max(0, i - 1 - RECOVERY.baseSpan); k--) {
    if (mask?.[k]) {
      next = null;
      continue;
    }
    const v = days[k].hrv;
    if (!(v > 0)) continue;
    const y = Math.log(v);
    if (next && next.k - k <= RECOVERY.pairGap) dif.push(next.y - y);
    next = { k, y };
  }
  if (dif.length < 10) return null;
  const med = median(dif);
  const s = clamp((1.4826 * median(dif.map((x) => Math.abs(x - med)))) / Math.SQRT2, ...RECOVERY.rSd);
  return s * s;
}

/**
 * Ein Schritt des Kalman-Filters (lokales Niveau) für lnRMSSD. Innovationstest: liegt die Nacht – oder der Schnitt der
 * letzten zwei Nächte gegen das Niveau davor – mehr als 2,5 Standardabweichungen unter dem Erwarteten, ist das ein
 * akuter Einbruch (z. B. nach Alkohol oder bei einem Infekt). Dann darf das Niveau springen (stufenlos ab −2), damit
 * der Filter echte Einbrüche nicht wegglättet. Nach oben kehrt es ruhig zurück.
 */
export function kalmanStep(kf, y, r, t) {
  if (kf.m == null) {
    Object.assign(kf, { m: y, P: r, t, prev: null });
    return { level: y, prior: y, expected: y, P: r, nu: 0, two: null, acute: false, jump: 0 };
  }
  const q = RECOVERY.q * r;
  let P = kf.P + q * Math.max(1, t - kf.t);
  const v = y - kf.m;
  const nu = v / Math.sqrt(P + r);
  // zwei Nächte zusammen gegen das Niveau vor der ersten (unabhängig davon, ob das Niveau gestern schon gesprungen ist) –
  // nur wenn jede der beiden Nächte für sich deutlich darunter liegt: eine normale Nacht nach einem Einbruch ist kein neuer
  const below = (x, p) => (x - p.m) / Math.sqrt(p.P + q + r) < -RECOVERY.innovEach;
  const pv = kf.prev && kf.prev.t === t - 1 && below(y, kf.prev) && below(kf.prev.y, kf.prev) ? kf.prev : null;
  const two = pv ? ((y + pv.y) / 2 - pv.m) / Math.sqrt(pv.P + 1.5 * q + r / 2) : null;
  const worst = Math.min(nu, two ?? Infinity);
  const jump = clamp(-worst - (RECOVERY.innov - 0.5), 0, 1);
  if (jump > 0) P += RECOVERY.jump * jump * r;
  kf.prev = { t, y, m: kf.m, P: kf.P + q * Math.max(0, t - 1 - kf.t) };
  const K = P / (P + r);
  const prior = kf.m;
  kf.m += K * v;
  kf.P = (1 - K) * P;
  kf.t = t;
  const acute = worst < -RECOVERY.innov;
  // erwartetes Niveau, gegen das der Einbruch zählt (beim Zwei-Nächte-Test das Niveau vor der ersten Nacht)
  const expected = acute && two != null && two < nu ? pv.m : prior;
  return { level: kf.m, prior, expected, P: kf.P, nu, two, acute, jump };
}

const corrOf = (a, b) => {
  const ma = mean(a);
  const mb = mean(b);
  let sab = 0;
  let saa = 0;
  let sbb = 0;
  a.forEach((x, k) => {
    sab += (x - ma) * (b[k] - mb);
    saa += (x - ma) ** 2;
    sbb += (b[k] - mb) ** 2;
  });
  return saa > 0 && sbb > 0 ? sab / Math.sqrt(saa * sbb) : 0;
};

/** Korrelation der z-Werte (letzte 90 Tage, ohne Infekte), zur Einheitsmatrix geschrumpft: (1 − λ) · r. */
function zCorr(days, i, mask) {
  const keys = ['hrv', 'rhr', 'sleep'];
  const out = {};
  for (let a = 0; a < keys.length; a++) {
    for (let b = a + 1; b < keys.length; b++) {
      const xs = [];
      const ys = [];
      for (let k = Math.max(0, i - RECOVERY.corrDays); k < i; k++) {
        const z = days[k].rz;
        if (!z || mask?.[k] || !isNum(z[keys[a]]) || !isNum(z[keys[b]])) continue;
        xs.push(z[keys[a]]);
        ys.push(z[keys[b]]);
      }
      out[`${keys[a]}-${keys[b]}`] = xs.length >= RECOVERY.corrMin ? (1 - RECOVERY.lambda) * clamp(corrOf(xs, ys), -0.5, 0.95) : 0;
    }
  }
  return out;
}

/** Penalties (Atmung, Temperatur) als z-Abzug in S. */
function vitalPenalties(d, base) {
  const out = [];
  if (d.resp != null && base.resp) {
    d.respDelta = d.resp - base.resp.mean;
    const z = d.respDelta / base.resp.sd;
    const p = RECOVERY.pen.resp;
    if (z > p.from) out.push({ key: 'resp', s: Math.min(p.max, p.per * (z - p.from)), z, delta: d.respDelta });
  }
  if (d.skinTemp != null) {
    const b = base.temp || { mean: 0, sd: 0.3 };
    const z = (d.skinTemp - b.mean) / b.sd;
    const p = RECOVERY.pen.temp;
    if (z > p.from && d.skinTemp > 0) out.push({ key: 'temp', s: Math.min(p.max, p.per * (z - p.from)), z, delta: d.skinTemp });
  }
  return out;
}

/**
 * Recovery eines Tages (zweiter Durchlauf, nach dem Infekt-Modell): robuste Basis ohne Infekt-Phasen,
 * Kalman-gefilterte HRV, z-Komposit mit Korrelations-Korrektur, Unsicherheit. Bei wenig Historie der bisherige Pfad.
 */
function recoveryDay(d, i, days, ctx) {
  const { mask, kf } = ctx;
  const F = RECOVERY.floor;
  const hrvBase = robustBase(days, i, (x) => (x.hrv > 0 ? Math.log(x.hrv) : null), mask, F.hrv);
  const rhrBase = robustBase(days, i, (x) => x.rhr, mask, F.rhr);
  const respBase = robustBase(days, i, (x) => x.resp, mask, F.resp);
  const tempBase = robustBase(days, i, (x) => x.skinTemp, mask, F.temp);
  const hrvDays = baseCount(days, i, mask);
  const sleepBase = robustBase(days, i, (x) => (x.sleep && isNum(x.need?.total) ? x.sleepMin - x.need.total : null), mask, 0);
  const sleepSd = clamp(sleepBase?.sd ?? RECOVERY.sleepSd[0], ...RECOVERY.sleepSd);

  // HRV-Filter läuft über alle Nächte (auch Infekte: er zeigt den Zustand von heute)
  const r = nightNoise(days, i, mask);
  let hf = null;
  if (d.hrv > 0) hf = kalmanStep(kf, Math.log(d.hrv), r ?? (hrvBase ? hrvBase.sd ** 2 : 0.01), i);
  d.hrvAcute = !!hf?.acute;
  d.hrvLevel = hf ? Math.exp(hf.level) : null; // gefiltertes Niveau (ms)
  d.hrvExpected = hf ? Math.exp(hf.expected) : null; // erwartet vor dieser Nacht (beim Zwei-Nächte-Einbruch: vor der ersten)

  const full = !!(hrvBase && hrvBase.n >= RECOVERY.calibNights && r != null);
  d.base = { hrv: hrvBase, rhr: rhrBase, resp: respBase, temp: tempBase, sleepSd, r, calibrating: hrvDays < RECOVERY.calibNights, hrvDays, method: full ? 'kalman' : 'simple' };
  d.recMethod = d.base.method;

  const comps = [];
  const neutral = recNeutral();
  const sleepZ = d.sleep && isNum(d.need?.total) ? clamp((d.sleepMin - d.need.total) / sleepSd, ...RECOVERY.sleepZ) : null;
  const penalties = vitalPenalties(d, { resp: respBase, temp: tempBase });
  d.rz = null;

  if (full) {
    const W = RECOVERY.w;
    if (hf && hrvBase) {
      const z = clamp((hf.level - hrvBase.mean) / hrvBase.sd, -3, 3);
      comps.push({ key: 'hrv', w: W.hrv, z, value: d.hrv, level: d.hrvLevel, ref: Math.exp(hrvBase.mean), err: hf.P / hrvBase.sd ** 2 + Math.PI / (2 * hrvBase.n) });
    }
    if (d.rhr != null && rhrBase) {
      const z = clamp((rhrBase.mean - d.rhr) / rhrBase.sd, -3, 3);
      comps.push({ key: 'rhr', w: W.rhr, z, value: d.rhr, ref: rhrBase.mean, err: RECOVERY.noise.rhr + Math.PI / (2 * rhrBase.n) });
    }
    if (sleepZ != null) {
      comps.push({ key: 'sleep', w: W.sleep, z: sleepZ, value: d.sleepMin, ref: d.need.total, err: (RECOVERY.noise.sleep / sleepSd) ** 2 });
    }
    // Kleiner Beitrag: kam der Puls früher zur Ruhe als sonst (Erholungs-Index gegen deine Basis)?
    const calmBase = d.nightHr ? robustBase(days, i, (x) => x.nightHr?.at, mask, RECOVERY.calmFloor, RECOVERY.calmMin) : null;
    if (calmBase && comps.length) {
      const z = clamp((calmBase.mean - d.nightHr.at) / calmBase.sd, -2.5, 2.5);
      comps.push({ key: 'calm', w: W.calm, z, value: d.nightHr.at, ref: calmBase.mean, clock: d.nightHr.clock, err: 0.25 + Math.PI / (2 * calmBase.n) });
    }
    d.rz = Object.fromEntries(comps.filter((c) => c.key !== 'calm').map((c) => [c.key, c.z]));
    if (comps.some((c) => c.key === 'hrv' || c.key === 'sleep')) {
      // Korrelation korrigieren: zwei Werte, die dasselbe sagen, zählen nicht doppelt
      const R = ctx.corr(i);
      const rho = (a, b) => R[`${a}-${b}`] ?? R[`${b}-${a}`] ?? 0;
      let ww = 0;
      let wRw = 0;
      comps.forEach((a) => {
        ww += a.w * a.w;
        comps.forEach((b) => {
          wRw += a.w * b.w * (a === b ? 1 : rho(a.key, b.key));
        });
      });
      const c = clamp(Math.sqrt(ww / wRw), 0.5, 1.1);
      for (const x of comps) {
        x.s = c * x.w * x.z;
        x.score = 100 * normCdf(x.z + RECOVERY.offset); // Teilwert 0–100 auf der Recovery-Skala (normal ≈ 63, fürs Balkendiagramm)
      }
      const S = comps.reduce((s, x) => s + x.s, 0) - penalties.reduce((s, p) => s + p.s, 0);
      const raw = 100 * normCdf(S + RECOVERY.offset);
      // Punkte je Bestandteil: Abstand zum normalen Tag, anteilig nach Beitrag zu S
      const slope = Math.abs(S) > 1e-9 ? (raw - neutral) / S : 100 * Math.exp(-(RECOVERY.offset ** 2) / 2) / Math.sqrt(2 * Math.PI);
      comps.forEach((x) => (x.pts = x.s * slope));
      penalties.forEach((p) => (p.pts = -p.s * slope));
      const dens = 100 * Math.exp(-((S + RECOVERY.offset) ** 2) / 2) / Math.sqrt(2 * Math.PI);
      const varS = comps.reduce((s, x) => s + (c * x.w) ** 2 * x.err, 0);
      d.recS = S;
      d.recCorr = c;
      d.recUnc = Math.max(2, Math.round(dens * Math.sqrt(varS)));
      d.recovery = Math.round(clamp(raw, 1, 99));
    } else {
      d.recovery = null;
    }
  } else {
    // Bisheriger Pfad bei wenig Historie: Teilwerte 0–100 aus der einzelnen Nacht, gewichtet gemittelt, Abzüge in Punkten
    const W = RECOVERY.oldWeights;
    if (d.hrv != null && hrvBase) {
      const z = clamp((Math.log(d.hrv) - hrvBase.mean) / hrvBase.sd, -3, 3);
      comps.push({ key: 'hrv', w: W.hrv, z, score: P(z), value: d.hrv, level: d.hrvLevel, ref: Math.exp(hrvBase.mean) });
    }
    if (d.rhr != null && rhrBase) {
      const z = clamp((rhrBase.mean - d.rhr) / rhrBase.sd, -3, 3);
      comps.push({ key: 'rhr', w: W.rhr, z, score: P(z), value: d.rhr, ref: rhrBase.mean });
    }
    if (d.sleep) {
      // Eigene Schlafqualität (nicht Garmins Schlaf-Score): Effizienz und Anteil Tief- + REM-Schlaf
      const effQ = d.eff != null ? clamp((d.eff - 0.75) / 0.2, 0, 1) : 0.7;
      const restor = isNum(d.stages?.deep) && isNum(d.stages?.rem) ? d.stages.deep + d.stages.rem : null;
      const resQ = restor != null ? clamp((restor - 25) / 20, 0, 1) : effQ;
      const quality = 100 * (0.6 * effQ + 0.4 * resQ);
      comps.push({ key: 'sleep', w: W.sleep, z: sleepZ, score: 0.7 * d.perf + 0.3 * quality, value: d.sleepMin, ref: d.need.total, quality });
    }
    // Abzüge wie bisher in Punkten: Atmung ab +0,7/Min. (max. 15), Hauttemperatur ab +0,5 °C (max. 10)
    const pens = [];
    if (d.respDelta != null && d.respDelta > 0.7) pens.push({ key: 'resp', pts: -Math.min(15, (d.respDelta - 0.7) * 15), delta: d.respDelta });
    if (d.skinTemp != null && d.skinTemp > 0.5) pens.push({ key: 'temp', pts: -Math.min(10, (d.skinTemp - 0.5) * 20), delta: d.skinTemp });
    penalties.length = 0;
    penalties.push(...pens);
    if (comps.some((c) => c.key === 'hrv' || c.key === 'sleep')) {
      const w = comps.reduce((s, c) => s + c.w, 0);
      comps.forEach((c) => (c.pts = (c.w * (c.score - neutral)) / w));
      const raw = neutral + comps.reduce((s, c) => s + c.pts, 0) + penalties.reduce((s, p) => s + p.pts, 0);
      d.recovery = Math.round(clamp(raw, 1, 99));
      // grobe Unsicherheit: eine Nacht ohne Filter, Basis aus wenigen Nächten
      d.recUnc = Math.round(clamp(30 / Math.sqrt(Math.max(1, hrvDays)), 6, 20));
    } else {
      d.recovery = null;
    }
  }
  for (const p of penalties) p.points = isNum(p.pts) ? -p.pts : 0; // Anzeige: Abzug in Punkten (positiv)
  d.comps = comps;
  d.penalties = penalties;
  d.recoveryPartial = d.recovery != null && !comps.some((c) => c.key === 'hrv');
  if (d.recovery == null) d.recUnc = null;
  d.zone = zoneOf(d.recovery);
}

/**
 * Warnsignale aus dem Infekt-Modell plus Lastsignal – ein Alarmsystem: Signale = was das Infekt-Modell an diesem Tag
 * auffällig findet; Alarm ab Stufe „hoch“ oder bei „erhöht“ zusammen mit einer Lastspitze (Trainingslast über 1,5).
 */
function warnings(d) {
  const sig = new Set((d.ill?.signals || []).map((s) => s.key));
  const level = d.ill?.level ?? 0;
  d.flags = {
    rhrUp: sig.has('rhr'),
    hrvDown: sig.has('hrv'),
    respUp: sig.has('resp'),
    tempUp: sig.has('temp'),
    load: !!(d.load?.ratio > RECOVERY.loadSpike),
    hrvAcute: !!d.hrvAcute,
  };
  d.alarm = level >= 3 || (level >= 2 && d.flags.load);
}

/**
 * HRV-Status nach der SWC-Regel (Javaloyes 2019, Plews 2013): dein HRV-Niveau (ln RMSSD, Kalman-Filter) gegen den
 * Normalbereich μ ± 0,5 σ deiner Nächte der letzten 60 Tage (ohne Infekt-Phasen) – darunter „low“, darüber „high“.
 * Dazu die Schwankung: CV7 = Streuung ÷ Mittel von ln RMSSD über 7 Nächte, mit eigenem Normalband aus den 60 Tagen davor.
 * Setzt auch ``hrvTrend`` und ``hrvNormal`` (Normalbereich in ms), damit alle Stellen dasselbe sagen.
 */
export const HRV_STATUS = { days: 60, min: 21, swc: 0.5, cvNights: 5, cvHigh: 1.5 }; // CV „deutlich erhöht“ ab μ + 1,5 σ
function hrvStatus(d, i, days, mask) {
  let ln = d.hrvLevel > 0 ? Math.log(d.hrvLevel) : null;
  // Nacht ohne Messung: Niveau von gestern oder vorgestern
  for (let k = i - 1; ln == null && k >= Math.max(0, i - 2); k--) ln = days[k].hrvStatus?.ln ?? null;
  const xs = [];
  const cvs = [];
  for (let k = Math.max(0, i - HRV_STATUS.days); k < i; k++) {
    if (mask?.[k]) continue;
    if (days[k].hrv > 0) xs.push(Math.log(days[k].hrv));
    if (isNum(days[k].hrvCv7)) cvs.push(days[k].hrvCv7);
  }
  const w7 = [];
  for (let k = Math.max(0, i - 6); k <= i; k++) if (days[k].hrv > 0) w7.push(Math.log(days[k].hrv));
  d.hrvCv7 = w7.length >= HRV_STATUS.cvNights ? (100 * sd(w7)) / mean(w7) : null;
  if (ln == null || xs.length < HRV_STATUS.min) {
    d.hrvStatus = ln != null ? { state: null, ln, level: Math.exp(ln), cv: d.hrvCv7 } : null;
    return;
  }
  const mu = mean(xs);
  const s = sd(xs);
  const lo = mu - HRV_STATUS.swc * s;
  const hi = mu + HRV_STATUS.swc * s;
  const state = ln < lo ? 'low' : ln > hi ? 'high' : 'normal';
  let cvBand = null;
  let cvState = null;
  if (cvs.length >= HRV_STATUS.min && isNum(d.hrvCv7)) {
    const m = mean(cvs);
    const sc = sd(cvs);
    cvBand = [Math.max(0, m - HRV_STATUS.swc * sc), m + HRV_STATUS.swc * sc];
    cvState = d.hrvCv7 > m + HRV_STATUS.cvHigh * sc ? 'high' : d.hrvCv7 > cvBand[1] ? 'up' : d.hrvCv7 < cvBand[0] ? 'low' : 'normal';
  }
  d.hrvStatus = { state, ln, level: Math.exp(ln), swc: [Math.exp(lo), Math.exp(hi)], mu: Math.exp(mu), n: xs.length, cv: d.hrvCv7, cvBand, cvState, cvHigh: cvState === 'high' };
  d.hrvTrend = state;
  d.hrvNormal = d.hrvStatus.swc;
}

/** Zweiter Durchlauf je Tag (der Reihe nach): Schlafbedarf, Schlaf-Score, Recovery, Warnsignale, HRV-Status, Ziel-Strain. */
function scoreDay(i, days, S, ctx) {
  const d = days[i];
  d.masked = !!ctx.mask[i]; // Infekt-Phase: zählt nicht als „normal“
  d.need = needForNight(i, days, S);
  d.perf = d.sleep ? clamp((100 * d.sleepMin) / d.need.total, 0, 100) : null;
  d.sleepScore = d.sleep ? sleepScore(d, { days }) : null;
  recoveryDay(d, i, days, ctx);
  warnings(d);
  // Infekt-Frühwarnung: bei deutlichen Frühzeichen nie „voll erholt“ – Alarm heißt rot (Coach und Ring zeigen dasselbe)
  const level = d.ill?.level ?? 0;
  const cap = d.alarm ? RECOVERY.cap.alarm : level >= 2 ? RECOVERY.cap.ill : null;
  if (d.recovery != null && cap != null && d.recovery > cap) {
    d.recoveryRaw = d.recovery;
    d.recovery = cap;
    d.zone = zoneOf(cap);
  }
  hrvStatus(d, i, days, ctx.mask);
  setTarget(d, i, days);
}

// ---------------------------------------------------------------- Infekt-Frühwarnung

export const ILL_LEVELS = Infekt.LEVEL_LABELS;
export const ILL_LABELS = { rhr: 'Ruhepuls', hrv: 'HRV', resp: 'Atemfrequenz', temp: 'Hauttemperatur', spo2: 'Sauerstoffsättigung', hrlo: 'Nachtpuls-Tief', feel: 'Dein Gefühl' };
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
/** Kurven der Nacht: kaputte Einträge werden zur Lücke (null) statt zu verschwinden – sonst verrutscht die Zeitachse. */
function cleanCurve(obj, key) {
  if (!isObj(obj) || !(key in obj)) return obj;
  const { [key]: list, ...rest } = obj;
  return Array.isArray(list) ? { ...rest, [key]: list.map((v) => (isNum(v) ? v : null)) } : rest;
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
    if (isObj(d.sleep)) d = { ...d, sleep: ['hrC', 'hrvC'].reduce((x, k) => cleanCurve(x, k), cleanList(d.sleep, 'levels', isLevel)) };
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
  const it = analyzeSteps(store, userSettings);
  let r = it.next();
  while (!r.done) r = it.next();
  return r.value;
}

const nowMs = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());
/** Nächster Task: andere Arbeit (Zeichnen, Tippen) kommt dazwischen. */
export function nextTask() {
  if (typeof globalThis.scheduler?.yield === 'function') return globalThis.scheduler.yield();
  if (typeof MessageChannel === 'function') {
    return new Promise((resolve) => {
      const ch = new MessageChannel();
      ch.port1.onmessage = () => {
        ch.port1.close();
        resolve();
      };
      ch.port2.postMessage(0);
    });
  }
  return new Promise((resolve) => setTimeout(resolve, 0));
}

/**
 * Wie analyze, aber in Etappen von höchstens ``budget`` ms: dazwischen bleibt die Seite bedienbar (beim Start mit
 * vielen Tagen sonst ein langer Block). Gleiches Ergebnis wie analyze. ``stop()`` = true bricht ab (Ergebnis null).
 */
export async function analyzeSliced(store, userSettings = {}, { budget = 40, pause = nextTask, stop = () => false } = {}) {
  const it = analyzeSteps(store, userSettings);
  let t = nowMs();
  let r = it.next();
  while (!r.done) {
    if (nowMs() - t >= budget) {
      await pause();
      if (stop()) {
        it.return();
        return null;
      }
      t = nowMs();
    }
    r = it.next();
  }
  return r.value;
}

// Die Rechnung selbst: ``yield`` markiert Stellen, an denen analyzeSliced eine Pause einlegen darf
function* analyzeSteps(store, userSettings) {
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
  yield;
  const days = [];
  for (let i = 0; i < dates.length; i++) {
    days.push(computeDay(i, dates[i], raws[i], days, S));
    yield;
  }
  // Trainingslast mit deiner Anstrengung (bleibt auf dem Gerät bzw. kommt verschlüsselt mit dem Zustand der App)
  const rpe = cleanRpe(store.rpe);
  const cal = rpeCalibration(days, rpe);
  const conf = isObj(store.illness?.conf) ? store.illness.conf : {};
  for (let i = 0; i < days.length; i++) {
    loadDay(days[i], i, days, { rpe, cal, conf });
    yield;
  }
  // Infekt-Modell braucht keine Recovery – es läuft vorher, damit die Recovery-Basis Infekt-Tage auslassen kann
  const fit = Infekt.fitIllness(days, store.illness || {});
  yield;
  const mask = Infekt.baseMask(days, store.illness || {}, { levels: fit.days.map((x) => x.level) });
  const ctx = { mask, kf: {}, corr: (i) => zCorr(days, i, mask) };
  INF_MASK.set(days, mask);
  yield;
  for (let i = 0; i < days.length; i++) {
    days[i].ill = fit.days[i];
    scoreDay(i, days, S, ctx);
    yield;
  }
  const illness = fit.model;
  let infl = null;
  return {
    // Muster aus deinen Daten ohne Tagebuch (die App rechnet mit Tagebuch: computeInfluences(days, journal)) – erst bei Bedarf
    get influences() {
      return (infl ??= computeInfluences(days));
    },
    empty: false,
    settings: S,
    days,
    illness,
    index: Object.fromEntries(dates.map((d, i) => [d, i])),
    generated: store.generated || null,
    status: store.status || null,
    profile: store.profile || {},
    rpe: { cal, n: Object.keys(rpe).length },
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
  // Coach und Ring zeigen dieselbe Zone (ein Alarm drückt die Recovery schon auf Rot); bei Infekt-Zeichen nur locker
  const zone = d.zone;
  const planZone = d.alarm || (d.ill?.level ?? 0) >= 2 ? 'red' : zone;
  const plan = PLANS[planZone][S.sport]
    .replace('{z1top}', `${zones[0].hi} bpm`)
    .replace('{z2}', range(2))
    .replace('{z4}', range(4));

  const notes = [];
  if (d.target.notes.includes('alarm')) {
    notes.push('Mehrere Körperwerte auffällig – schone dich heute.');
  } else if (d.target.notes.includes('ill')) {
    notes.push('Infekt-Zeichen erhöht – heute nur locker.');
  }
  if ((d.target.notes.includes('cap') || d.target.notes.includes('capRed')) && !d.target.notes.some((x) => x === 'alarm' || x === 'ill')) {
    notes.push(d.target.why); // bei Alarm/Infekt steht der Grund schon oben
  } else if (d.target.notes.includes('low')) {
    notes.push('Zuletzt weniger trainiert als gewohnt – heute darf es wieder mehr sein.');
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

  const headline = d.alarm ? 'Warnsignale – heute Pause.' : planZone !== zone ? 'Infekt-Zeichen – heute nur locker.' : HEADLINES[zone];
  return { state: zone, headline, plan, notes, remaining, zones };
}

// ---------------------------------------------------------------- Erkenntnisse des Tages

export function buildInsights(model, i, journal = null) {
  const d = model.days[i];
  const days = model.days;
  const out = [];
  // topic: Thema, damit „Heute“ höchstens einen Hinweis pro Thema zeigt (Schlaf zusammengefasst)
  const add = (tone, title, text, prio = 5, topic = 'info') => out.push({ tone, title, text, prio, topic });

  // Verhalten von gestern (Morgen-Check) mit gemessenem Effekt verknüpfen
  const yAnswers = journal?.[addDays(d.date, -1)];
  if (yAnswers?._done && d.recovery != null) {
    // nur belastbare Einflüsse (5/5 Tage, Intervall ohne 0, q < 0,1) – Tendenzen wären oft Zufall
    const big = (x) => Math.abs(x.diff) >= 3 || (x.main?.key === 'hrv' && Math.abs(x.main.value) >= 3);
    const impacts = journalImpacts(model, journal).filter((x) => !x.pending && x.solid && yAnswers[x.id] && big(x));
    for (const x of impacts.slice(0, 2)) {
      const h = x.main?.key === 'hrv' ? x.main : null;
      const down = (h ? h.value : x.diff) < 0;
      const text = h
        ? `${down ? 'Senkt' : 'Hebt'} deine HRV in der Nacht danach im Schnitt um ${Math.abs(Math.round(h.value))} %, Recovery ${signed(x.diff)} % (${ADJUSTED}).`
        : `${down ? 'Kostet' : 'Bringt'} dich im Schnitt ${Math.abs(Math.round(x.diff))} % Recovery (${ADJUSTED}).`;
      add(down ? 'warn' : 'good', `${x.label} gestern`, text, down ? 2 : 6, 'life');
    }
  }

  // Warnsignale kommen aus dem Infekt-Modell (dieselben Signale wie im Infekt-Radar) plus Lastspitze
  if (d.alarm) {
    const parts = (d.ill?.signals || []).slice(0, 3).map((x) => x.text).filter(Boolean);
    if (d.flags.load && d.load) parts.push(`Trainingslast ${de(d.load.ratio)}× deines gewohnten Niveaus`);
    add('bad', 'Warnsignal: Infekt oder Überlastung?', `${parts.length ? `${parts.join(', ')}. ` : ''}Heute schonen, viel trinken, früh schlafen.`, 0, 'ill');
  }
  // einzelne Signale als eigener Hinweis nur, wenn das Infekt-Modell sie deutlich findet und der Wert heute wirklich höher
  // liegt (schwache Signale sind geglättet über zwei Nächte – heute kann der Wert schon wieder normal sein)
  const strong = (k) => (d.ill?.signals || []).some((s) => s.key === k && s.pts >= 2);
  if (!d.alarm && d.flags.rhrUp && strong('rhr') && d.base?.rhr && Math.round(d.rhr - d.base.rhr.mean) >= 1) {
    add('warn', 'Ruhepuls erhöht', `${d.rhr} bpm, ${signed(d.rhr - d.base.rhr.mean)} über normal. Oft: spätes Essen, Alkohol, Stress.`, 2, 'ill');
  }
  if (d.flags.respUp && strong('resp') && !d.alarm && d.respDelta >= 0.05) {
    add('warn', 'Atemfrequenz erhöht', `${signed(d.respDelta, 1)} Atemzüge/Min. über normal – ein Infekt kündigt sich oft so an.`, 2, 'ill');
  }
  if (d.flags.hrvAcute && !d.alarm && d.base?.hrv) {
    add('warn', 'HRV heute deutlich unter deinem Verlauf', `${Math.round(d.hrv)} ms statt erwartet ${Math.round(d.hrvExpected ?? Math.exp(d.base.hrv.mean))} ms – oft nach Alkohol, spätem Essen, Stress oder vor einem Infekt. Zählt heute stärker in deine Recovery als eine normale Nacht.`, 2, 'hrv');
  }

  const ratio = d.load?.ratio ?? null;
  if (d.hrvTrend === 'low') {
    let streak = 0;
    for (let k = i; k >= 0 && days[k].hrvTrend === 'low'; k--) streak++;
    add(streak >= 3 ? 'bad' : 'warn', 'HRV-Trend zu niedrig', `Dein HRV-Niveau liegt ${streak > 1 ? `seit ${streak} Tagen` : 'gerade'} unter deinem Normalbereich – Zeichen für Ermüdung. 1–2 lockere Tage einplanen.`, 1, 'hrv');
  } else if (d.hrvTrend === 'high' && ratio > LOAD.tiers[2]) {
    // hohe HRV bei stark steigender Last: kann Übermüdung sein (Plews 2012, Javaloyes 2019)
    add('warn', 'HRV hoch bei viel Training', 'Dein HRV-Niveau liegt über normal, während deine Last schnell steigt – das kann auf Ermüdung hindeuten. Heute locker.', 2, 'hrv');
  } else if (d.hrvTrend === 'high') {
    add('good', 'HRV-Trend stark', 'Über deinem Normalbereich – du verkraftest die Belastung gut.', 6, 'hrv');
  }
  if (d.hrvStatus?.cvHigh && d.hrvTrend !== 'low') {
    add('info', 'HRV schwankt stark', 'Deine HRV schwankt diese Woche deutlich mehr als sonst – oft Stress, wenig Schlaf oder viel Training. Heute kein Maximaltraining.', 4, 'hrv');
  }

  // Anstrengung über dem, was der Puls zeigt – 3 Einheiten in Folge (ohne Einheiten nach Alkohol)
  if (d.rpeDrift) {
    add('warn', 'Training fühlt sich härter an', `Deine letzten ${d.rpeDrift.n} Einheiten waren für dich härter, als dein Puls zeigt (Ø ${signed(d.rpeDrift.delta, 1)} Punkte gegenüber sonst). Oft steckt Müdigkeit, Stress, Hitze oder ein beginnender Infekt dahinter – nimm heute etwas raus und schlaf genug.`, 2, 'load');
  }
  if (d.load) {
    const t = loadTier(ratio);
    // vorsichtig formuliert: das Verhältnis sagt Verletzungen nicht sicher voraus (Impellizzeri 2020)
    if (ratio > LOAD.spike) add('bad', 'Last deutlich gestiegen', `${Math.round((ratio - 1) * 100)} % mehr Training als gewohnt – achte auf Schlaf und HRV, bevor du weiter steigerst.`, 1, 'load');
    else if (t.key === 'over') add('warn', 'Last steigt schnell', 'Mehr als gewohnt – steigere erst weiter, wenn HRV und Schlaf mitziehen.', 3, 'load');
    else if (d.mono?.high) add('warn', 'Volle, gleichförmige Woche', 'Deine Wochenbelastung liegt über deiner persönlichen Schwelle – ein lockerer Tag oder Ruhetag tut jetzt gut.', 3, 'load');
    else if (t.key === 'rest') add('info', 'Weniger Training als gewohnt', 'Bei guter Recovery darfst du wieder steigern.', 7, 'load');
    else add('good', `Trainingslast: ${t.label}`, t.text, 8, 'load');
  }

  if (d.sleep) {
    if (d.perf < 85) add('warn', 'Zu wenig Schlaf', `${fmtDur(d.sleepMin)} von ${fmtDur(d.need.total)} Std. geschafft (${pct(d.perf)}).`, 3, 'sleep');
    const beds = days.slice(Math.max(0, i - 28), i).map((x) => x.sleep?.bed).filter(isNum);
    if (beds.length >= 7 && isNum(d.sleep.bed)) {
      const late = d.sleep.bed - median(beds);
      if (late >= 45) add('info', 'Später eingeschlafen', `${fmtDurLong(late)} später als üblich.`, 6, 'sleep');
    }
    // Tief und REM gegen deine eigene Basis (keine festen Grenzen: am Handgelenk wären das Dauerwarnungen)
    const low = (key) => {
      const b = d.stageBase?.[key];
      const v = d.stages?.[key];
      return hasStages(d.sleep) && isNum(v) && b && b.own >= 7 && (v - b.mean) / b.sd <= -1.5 ? Math.round(b.mean) : null;
    };
    const deepRef = low('deep');
    const remRef = low('rem');
    if (deepRef != null) add('info', 'Weniger Tiefschlaf als sonst', `${pct(d.stages.deep)} statt sonst ${deepRef} %. Hilft: kühles Zimmer, kein Alkohol oder Sport spät abends.`, 6, 'sleep');
    if (remRef != null) add('info', 'Weniger REM-Schlaf als sonst', `${pct(d.stages.rem)} statt sonst ${remRef} %. REM kommt vor allem morgens – länger schlafen hilft.`, 7, 'sleep');
    const sc = d.sleepScore;
    // Score-Warnung nur, wenn der Grund nicht schon „Zu wenig Schlaf“ ist (sonst zweimal dieselbe Aussage)
    if (sc && sc.value < 55 && sc.top && !(sc.top.key === 'dur' && d.perf < 85)) add('warn', `Schlaf-Score ${sc.value} – ${sc.label}`, `Größter Abzug: ${sc.top.why}.`, 3, 'sleep');
  }
  if (d.sleepDebt != null) {
    if (d.sleepDebt >= 180) add('warn', 'Schlafschuld', `Dir fehlen ${fmtDurLong(d.sleepDebt)} Schlaf – dein Bedarf steigt deshalb um ${debtExtra(d.debtRaw)} Min. Ein paar Abende früher ins Bett.`, 3, 'sleep');
    else if (d.sleepDebt < 30) add('good', 'Kaum Schlafschuld', 'Du hast zuletzt so viel geschlafen, wie du brauchst.', 8, 'sleep');
  }
  if (d.sri != null) {
    if (d.sri < 60) add('warn', 'Unregelmäßiger Schlaf', `Schlaf-Regelmäßigkeit (SRI) ${d.sri} von 100 – Ziel ab ${SRI_GOAL}. Jeden Tag ähnliche Einschlaf- und Aufstehzeiten verbessern HRV und Tiefschlaf.`, 4, 'sleep');
    else if (d.sri >= 85) add('good', 'Sehr regelmäßiger Schlaf', `SRI ${d.sri} – einer der stärksten Hebel für gute Recovery.`, 8, 'sleep');
  }

  const y = days[i - 1];
  if (y && d.sleep && isNum(d.sleep.bed)) {
    const late = y.acts.filter((a) => {
      const start = parseClock(a.start);
      return start != null && start + a.dur / 60 - 1440 > d.sleep.bed - 180;
    });
    if (late.length && d.comps.find((c) => c.key === 'hrv')?.z < -0.5) {
      add('info', 'Training zu spät', `Gestern ${late[0].start} Uhr – deine HRV ist heute niedriger. Lieber früher trainieren.`, 5, 'train');
    }
  }
  if (y?.stats?.stress >= 45) add('info', 'Stressiger Tag gestern', 'Heute 10 Min. Atemübung oder ein Spaziergang ohne Handy.', 6, 'stress');

  let greens = 0;
  for (let k = i; k >= 0 && days[k].zone === 'green'; k--) greens++;
  if (greens >= 3) add('good', `${greens} grüne Tage in Folge`, 'Gute Phase für harte Trainingsreize.', 7, 'zone');

  if (d.base.calibrating) add('info', 'Puls lernt dich noch kennen', `${d.base.hrvDays} von 14 Nächten – danach werden die Werte genauer.`, 9);

  return out.sort((a, b) => a.prio - b.prio);
}

// ---------------------------------------------------------------- Einflüsse auf die Recovery

/** Muster aus deinen Daten: die Störfaktoren des gemeinsamen Modells, je sinnvoller Einheit. */
const PATTERNS = {
  strain: { per: 5, title: 'Harter Vortag (+5 Strain)', lead: 'Je 5 Strain-Punkte mehr am Vortag' },
  len: { per: 1, title: 'Eine Stunde mehr Schlaf', lead: 'Je Stunde mehr Schlaf' },
  weekend: { per: 1, title: 'Wochenend-Nächte', lead: 'Nach Freitag- und Samstagnacht' },
  bed: { per: -1, title: 'Eine Stunde früher eingeschlafen', lead: 'Je Stunde früher eingeschlafen (bei gleicher Schlafdauer)' },
};

/**
 * Was deine Recovery beeinflusst – aus demselben Modell wie Morgen-Check und Lifestyle (influenceFit): Strain am
 * Vortag, Schlafdauer, Wochenende und Bettzeit, jeweils bereinigt um die anderen Faktoren und deine Verhalten.
 * Ohne ``journal`` nur die Störfaktoren (so rechnet analyze); die App gibt das Tagebuch mit.
 */
export function computeInfluences(days, journal = null) {
  const withRec = days.filter((d) => d.recovery != null);
  if (withRec.length < 14) return { ready: false, n: withRec.length };
  const fit = influenceFit({ days }, journal);
  const items = [];
  for (const id of Object.keys(PATTERNS)) {
    const it = fit.byId[id];
    const r = it?.effects.recovery;
    if (!it || !r) continue;
    const P = PATTERNS[id];
    const [lo, hi] = [r.lo * P.per, r.hi * P.per].sort((a, b) => a - b);
    const diff = r.diff * P.per;
    const main = mainEffect(it.effects, fit.primary, P.per);
    items.push({
      id,
      title: P.title,
      text: `${P.lead}: ${main && main.key === 'hrv' ? `HRV im Schnitt ${signed(main.value)} % (90 %: ${signed(main.lo)} bis ${signed(main.hi)}), ` : ''}Recovery ${signed(diff)} % (90 %: ${signed(lo)} bis ${signed(hi)}) – bereinigt um die anderen Faktoren.`,
      diff,
      lo,
      hi,
      main,
      na: it.ny,
      nb: it.nn,
      n: fit.n,
      status: it.status,
      solid: it.solid,
    });
  }
  items.sort((x, y) => Number(y.solid) - Number(x.solid) || Math.abs(y.diff) - Math.abs(x.diff));
  return { ready: true, n: withRec.length, items };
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

/** Körperwerte der Nacht: Messwert, Normalbereich (k × Streuung um den Schnitt der 30 Nächte davor), schlechte Richtung. */
const VITALS = [
  { key: 'hrv', label: 'HRV', unit: 'ms', get: (x) => x.hrv, k: 1.5, minSd: 3, badLow: true },
  { key: 'rhr', label: 'Ruhepuls', unit: 'bpm', get: (x) => x.rhr, k: 1.5, minSd: 2, badHigh: true },
  { key: 'resp', label: 'Atemfrequenz', unit: '/Min.', get: (x) => x.resp, k: 2, minSd: 0.4, badHigh: true, digits: 1 },
  { key: 'spo2', label: 'Blutsauerstoff', unit: '%', get: (x) => x.sleep?.spo2, k: 2, minSd: 1, badLow: true },
  // Hauttemperatur kommt schon als Abweichung von deinem Normal (± 0,5 °C ist normal)
  { key: 'temp', label: 'Hauttemperatur', unit: '°C', get: (x) => x.skinTemp, fixed: [-0.5, 0.5], badHigh: true, digits: 1, delta: true },
];

/** Normalbereich eines Werts für Nacht ``i`` (null = lernt noch, unter 5 Nächten). */
function vitalBand(days, i, v) {
  if (v.fixed) return { lo: v.fixed[0], hi: v.fixed[1], mean: (v.fixed[0] + v.fixed[1]) / 2 };
  const values = [];
  for (let k = Math.max(0, i - 30); k < i; k++) {
    const x = v.get(days[k]);
    if (isNum(x)) values.push(x);
  }
  if (values.length < 5) return null;
  const m = mean(values);
  const s = Math.max(v.minSd, sd(values));
  return { lo: m - v.k * s, hi: m + v.k * s, mean: m };
}

const vitalStatus = (value, band, v) => {
  if (!band) return { status: 'na', bad: false };
  const status = value > band.hi ? 'high' : value < band.lo ? 'low' : 'ok';
  return { status, bad: (status === 'high' && !!v.badHigh) || (status === 'low' && !!v.badLow) };
};

export function vitals(model, i) {
  const d = model.days[i];
  const items = [];
  for (const v of VITALS) {
    const value = v.get(d);
    if (!isNum(value)) continue;
    const band = vitalBand(model.days, i, v);
    const base = { key: v.key, label: v.label, unit: v.unit, value, digits: v.digits || 0, ...(v.delta ? { delta: true } : {}) };
    items.push(band ? { ...base, ...band, ...vitalStatus(value, band, v) } : { ...base, status: 'na' });
  }
  const measured = items.filter((x) => x.status !== 'na');
  return { items, outside: items.filter((x) => x.bad).length, measured: measured.length };
}

// ---------------------------------------------------------------- Körperwerte: 7 Nächte und mögliche Ursachen

/**
 * Was am Vortag eine Nacht verschieben kann und bei welchem Wert (Richtung). Alkohol, harter Tag und fremdes
 * Bett wie im Infekt-Modell (Infekt.CONFOUNDERS: welche Signale sie verschieben), dazu Sauna und spätes Essen.
 * ``dat``: so steht es im Satz „passt zu … gestern“.
 */
const DIR = Object.fromEntries(Infekt.FEATURES.map((f) => [f.key, f.dir > 0 ? 'high' : 'low']));
const confHits = (key) => Object.fromEntries(Object.keys(Infekt.CONFOUNDERS.find((c) => c.key === key)?.prior || {}).map((k) => [k, DIR[k]]));
export const NIGHT_CAUSES = [
  { key: 'alkohol', label: 'Alkohol', dat: 'Alkohol', hits: confHits('alkohol') },
  { key: 'hart', label: 'Harter Tag', dat: 'hartem Training', hits: confHits('hart') },
  { key: 'unterwegs', label: 'Unterwegs', dat: 'fremdem Bett', hits: confHits('unterwegs') },
  { key: 'sauna', label: 'Sauna', dat: 'Sauna', hits: { rhr: 'high', temp: 'high' } },
  { key: 'spaetessen', label: 'Spät gegessen', dat: 'spätem Essen', hits: { rhr: 'high', hrv: 'low' } },
];
const HARD_STRAIN = 14; // ab hier ein harter Tag (wie überall in Puls)

/**
 * Einträge des Vortags von Nacht ``k`` (Morgen-Check/Lifestyle, wenn ``journal`` da ist; sonst nur, was das
 * Infekt-Modell kennt: Alkohol und Reisen aus dem Abruf, harter Tag aus dem Strain).
 */
export function nightCauses(model, k, journal = null) {
  const d = model.days[k];
  if (!d) return [];
  const prevDate = addDays(d.date, -1);
  const e = journal?.[prevDate] || {};
  const conf = new Set((d.ill?.confounders || []).map((c) => c.key));
  const logged = (id) => !!e[id] || (e._t?.[id] || []).length > 0;
  const prev = model.days[k - 1]?.date === prevDate ? model.days[k - 1] : null;
  const out = [];
  for (const c of NIGHT_CAUSES) {
    let on = conf.has(c.key) || logged(c.key);
    let label = c.label;
    let dat = c.dat;
    if (c.key === 'alkohol' && on) {
      const n = (e._t?.alkohol || []).length;
      if (n >= 2) {
        label = `${n} Gläser Alkohol`;
        dat = `${n} Gläsern Alkohol`;
      }
    }
    if (c.key === 'hart' && !on && isNum(prev?.strain) && prev.strain >= HARD_STRAIN) on = true;
    if (c.key === 'hart' && on && isNum(prev?.strain)) label = `Harter Tag (Strain ${de(prev.strain)})`;
    if (on) out.push({ key: c.key, label, dat, hits: c.hits });
  }
  return out;
}

/**
 * Körperwerte wie Apple Vitals: je Wert die letzten ``n`` Nächte im eigenen Normalbereich (dem Band von Nacht
 * ``i``, wie im Körper-Check) – und bei schlechten Ausreißern die Einträge des Vortags, die dazu passen.
 * ``today``: was in Nacht ``i`` auffällig ist und wozu es passt.
 */
export function bodyValues(model, i = model.days.length - 1, { journal = null, n = 7 } = {}) {
  const days = model.days;
  const d = days[i];
  const from = Math.max(0, i - n + 1);
  const causeMemo = new Map();
  const causesOf = (k) => {
    if (!causeMemo.has(k)) causeMemo.set(k, nightCauses(model, k, journal));
    return causeMemo.get(k);
  };
  const items = [];
  for (const v of VITALS) {
    const nights = [];
    for (let k = from; k <= i; k++) nights.push({ i: k, date: days[k].date, value: isNum(v.get(days[k])) ? v.get(days[k]) : null });
    if (!nights.some((x) => x.value != null)) continue;
    const band = vitalBand(days, i, v);
    for (const x of nights) {
      Object.assign(x, x.value == null ? { status: 'none', bad: false } : vitalStatus(x.value, band, v));
      x.causes = x.bad ? causesOf(x.i).filter((c) => c.hits[v.key] === x.status) : [];
    }
    const value = isNum(v.get(d)) ? v.get(d) : null;
    const now = nights[nights.length - 1];
    items.push({ key: v.key, label: v.label, unit: v.unit, digits: v.digits || 0, delta: !!v.delta, value, ...(band || {}), status: value == null ? 'none' : now.status, bad: now.bad, nights, outliers: nights.filter((x) => x.bad).length });
  }
  const bad = items.filter((x) => x.bad);
  const causes = [];
  for (const x of bad) for (const c of x.nights[x.nights.length - 1].causes) if (!causes.some((y) => y.key === c.key)) causes.push(c);
  return {
    items,
    outside: bad.length,
    measured: items.filter((x) => x.status !== 'na' && x.status !== 'none').length,
    today: { date: d.date, bad: bad.map((x) => x.label), causes },
  };
}

const joinDe = (xs) => (xs.length > 1 ? `${xs.slice(0, -1).join(', ')} und ${xs[xs.length - 1]}` : xs[0] || '');

/** „passt zu Alkohol gestern“ (bzw. „am Vortag“ für ältere Nächte). Leer ohne Ursache. */
export function causeText(causes, { today = true } = {}) {
  if (!causes?.length) return '';
  return `passt zu ${joinDe(causes.map((c) => c.dat))} ${today ? 'gestern' : 'am Vortag'}`;
}

/** Ein Satz für Push und Coach: „2 Körperwerte auffällig (HRV, Ruhepuls) – passt zu Alkohol gestern.“ Leer, wenn alles normal ist. */
export function bodyLine(bv) {
  const t = bv?.today;
  if (!t?.bad.length) return '';
  const n = t.bad.length;
  const cause = causeText(t.causes);
  return `${n} ${n === 1 ? 'Körperwert' : 'Körperwerte'} auffällig (${t.bad.join(', ')})${cause ? ` – ${cause}` : ''}.`;
}

// ---------------------------------------------------------------- Statistiken vs. 30 Tage

export function keyStats(model, i, { partial = false } = {}) {
  const d = model.days[i];
  const dayTotals = new Set(['strain', 'kcal', 'steps', 'sit']);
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
    ['sit', 'Sitzzeit', 'Std.', (x) => x.stats?.sit, false, 'dur'], // Garmin: sedentarySeconds (in Min. gespeichert)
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

/**
 * Verhalten an Tag D wirkt auf die Recovery am Morgen von D+1 – aus dem gemeinsamen Modell (influenceFit): bereinigt um
 * Training, Schlafdauer, Wochenende und die anderen Verhalten. ``solid`` = belastbar (5/5 Tage, 90-%-Intervall ohne 0,
 * q < 0,1), sonst Tendenz; ``pending`` = noch keine 3 Tage mit und ohne.
 */
export function journalImpacts(model, journal, questions = JOURNAL_QUESTIONS) {
  const fit = influenceFit(model, journal);
  const out = [];
  for (const q of questions) {
    const it = fit.byId[q.id];
    if (!it?.ny) continue;
    const r = it.effects.recovery;
    if (it.status === 'pending' || !r) out.push({ ...q, pending: true, ny: it.ny, nn: it.nn, need: it.need });
    else out.push({ ...q, diff: r.diff, lo: r.lo, hi: r.hi, ny: it.ny, nn: it.nn, solid: it.solid, status: it.status, need: it.need, effects: it.effects, main: it.main });
  }
  return out.sort((a, b) => (a.pending ? 1 : 0) - (b.pending ? 1 : 0) || Number(!!b.solid) - Number(!!a.solid) || Math.abs(b.diff || 0) - Math.abs(a.diff || 0));
}

// ---------------------------------------------------------------- Persönliche Einflüsse: ein Modell für alles

/** Text zu allen Einflüssen: worum Puls bereinigt. */
export const ADJUSTED = 'bereinigt um Training, Schlafdauer und Wochenende';
/** Konstanten des Einfluss-Modells (für „So rechnet Puls“). */
export { INFL, CAF };

/** Zielgrößen der Nacht danach: HRV (primär, als ln), Recovery, Ruhepuls, Tiefschlaf-%, Puls-Tief (mit Nachtkurve). */
export const INFLUENCE_TARGETS = [
  { key: 'hrv', label: 'HRV', unit: 'ms', get: (x) => x.hrv, log: true, good: 1, digits: 0 },
  { key: 'recovery', label: 'Recovery', unit: '%', get: (x) => x.recovery, good: 1, digits: 0 },
  { key: 'rhr', label: 'Ruhepuls', unit: 'bpm', get: (x) => x.rhr, good: -1, digits: 1 },
  { key: 'deep', label: 'Tiefschlaf', unit: '%-Pkt.', get: (x) => x.stages?.deep, good: 1, digits: 1 },
  { key: 'calm', label: 'Puls-Tief', unit: 'Min.', get: (x) => x.nightHr?.lowMin, good: -1, digits: 0 },
];

let influenceFood = null;
/** Essen fürs Restkoffein (die App setzt es einmal je Darstellung; ohne Essen zählt nur das Lifestyle-Log). */
export function setInfluenceFood(food) {
  influenceFood = Array.isArray(food) && food.length ? food : null;
}

const NO_JOURNAL = Object.freeze({});
const INF_MEMO = new WeakMap();
const INF_MASK = new WeakMap(); // Infekt-Maske je Tagesliste (aus analyze): diese Tage zählen in keinem Einfluss

/** Koffein-Dosen aus dem Essen je Tag: [{ mg, min }]. */
function foodCaffeine(food) {
  const out = new Map();
  for (const meal of food || []) {
    if (!meal?.date) continue;
    let mg = 0;
    try {
      mg = mealTotals(meal).caf;
    } catch {
      mg = 0;
    }
    const min = clockMin(meal.time);
    if (!(mg > 0) || min == null) continue;
    if (!out.has(meal.date)) out.set(meal.date, []);
    out.get(meal.date).push({ mg, min });
  }
  return out;
}

/**
 * Das gemeinsame Einfluss-Modell (einfluss.js): ein Modell je Zielgröße mit allen Tags aus Morgen-Check und
 * Lifestyle-Log (eigene Fragen inklusive), Restkoffein zur Schlafenszeit, Strain am Vortag, Schlafdauer, Wochenende und
 * Abweichung der Bettzeit. Gemerkt je Tagesliste, Tagebuch und Essen – alle Karten lesen dasselbe Ergebnis.
 * Ergebnis: { n, primary, items, byId, caffeine, partial(target, id) }.
 */
export function influenceFit(model, journal = null, { food } = {}) {
  const days = model?.days;
  if (!Array.isArray(days) || !days.length) return { n: 0, primary: null, items: [], byId: {}, caffeine: null, partial: () => [] };
  const j = journal && Object.keys(journal).length ? journal : NO_JOURNAL;
  const fd = food === undefined ? influenceFood : food;
  const jn = Object.keys(j).length;
  const fn = fd?.length ?? 0;
  let cache = INF_MEMO.get(days);
  if (!cache) INF_MEMO.set(days, (cache = []));
  const hit = cache.find((c) => c.j === j && c.jn === jn && c.fd === fd && c.fn === fn);
  if (hit) return hit.res;
  const res = computeInfluenceFit(days, model.index, j, fd);
  cache.unshift({ j, jn, fd, fn, res });
  cache.length = Math.min(cache.length, 4);
  return res;
}

const PREV_DATES = new WeakMap();
/** Verhaltenstag je Morgen (Datum − 1), gemerkt je Tagesliste. */
function prevDates(days) {
  let r = PREV_DATES.get(days);
  if (!r || r.length !== days.length) PREV_DATES.set(days, (r = days.map((d) => addDays(d.date, -1))));
  return r;
}

function computeInfluenceFit(days, index, journal, food) {
  const n = days.length;
  const prev = prevDates(days);
  const idx = index || Object.fromEntries(days.map((d, i) => [d.date, i]));
  const from = windowFrom(days);
  const beds = medianBed(days, from);
  const typBed = 1440 + (beds.all ?? -60); // übliche Schlafenszeit auf der Uhr des Verhaltenstags
  // Tags: feste Fragen (Kaffee zählt als Restkoffein) und eigene Fragen, die im Tagebuch vorkommen
  const custom = new Set();
  for (let m = from; m < n; m++) {
    const e = journal[prev[m]];
    if (e && typeof e === 'object') for (const k in e) if (k.charCodeAt(0) === 99 && k.startsWith('c_')) custom.add(k);
  }
  const tagIds = [...JOURNAL_QUESTIONS.map((q) => q.id).filter((id) => id !== 'koffein'), ...[...custom].sort()];
  const ci = tagIds.length;
  const regs = [...tagIds.map((id) => ({ id, kind: 'beh' })), { id: 'koffein', kind: 'beh' }, ...CONTROLS.map((c) => ({ ...c }))];
  const cafFood = foodCaffeine(food);
  const rows = [];
  const cafDays = { logged: 0, doses: [] };
  for (let m = from; m < n; m++) {
    const d = days[m];
    const date = prev[m];
    if (idx[date] == null) continue;
    const e = journal[date] && typeof journal[date] === 'object' ? journal[date] : null;
    const x = new Array(regs.length).fill(null);
    const f = new Array(regs.length).fill(undefined);
    tagIds.forEach((id, k) => {
      const logged = Array.isArray(e?._t?.[id]) && e._t[id].length > 0;
      x[k] = e?.[id] || logged ? 1 : e?._done ? 0 : null;
    });
    // Restkoffein beim Einschlafen (mg; Regressor in 100 mg) – gezählt als „Kaffee nach 14 Uhr“ ja/nein
    const bed = isNum(d.sleep?.bed) ? 1440 + d.sleep.bed : typBed;
    const cups = (Array.isArray(e?._t?.koffein) ? e._t.koffein : []).map(clockMin).filter(isNum);
    const doses = caffeineDoses(cups, cafFood.get(date) || []);
    let C = null;
    let late = null;
    if (doses.length) {
      C = restCaffeine(doses, bed);
      late = !!e?.koffein || doses.some((z) => z.min >= 14 * 60 && z.mg >= CAF.limit);
      cafDays.logged++;
      for (const z of doses) if (z.src === 'food' && z.mg >= 20) cafDays.doses.push(z.mg);
    } else if (e?.koffein) {
      C = restCaffeine([{ mg: CAF.cup, min: CAF.noTime }], bed);
      late = true;
    } else if (e?._done) {
      C = 0;
      late = false;
    }
    x[ci] = C != null ? C / 100 : null;
    f[ci] = late == null ? null : late ? 1 : 0;
    controlValues(days, m, beds).forEach((v, k) => (x[ci + 1 + k] = v));
    rows.push({ m, x, f });
  }
  // Rohzählung für Verhalten ohne Modell (z. B. erst 1 Tag mit)
  regs.forEach((reg, k) => {
    if (reg.kind !== 'beh') return;
    const vals = rows.map((r) => (r.f[k] !== undefined ? r.f[k] : r.x[k])).filter((v) => v === 0 || v === 1);
    reg.ny = vals.filter((v) => v === 1).length;
    reg.nn = vals.length - reg.ny;
  });
  // Kaffee als Verhalten: Effekt eines typischen Tags mit Kaffee nach 14 Uhr gegen einen ohne (Restkoffein-Unterschied)
  const cm = (flag) => {
    const v = rows.filter((r) => r.f[ci] === flag && isNum(r.x[ci])).map((r) => r.x[ci]);
    return v.length ? mean(v) : null;
  };
  const lateMean = cm(1) ?? restCaffeine([{ mg: CAF.cup, min: CAF.noTime }], typBed) / 100;
  regs[ci].k = Math.max(0.05, lateMean - (cm(0) ?? 0));
  const fit = fitDesign({ days, rows, regs, targets: INFLUENCE_TARGETS, primary: ['hrv', 'recovery'], mask: INF_MASK.get(days) });
  const items = describe(fit, INFLUENCE_TARGETS);
  const byId = Object.fromEntries(items.map((x) => [x.id, x]));
  const dose = cafDays.doses.length >= 3 ? median(cafDays.doses) : CAF.cup;
  const cafItem = byId.koffein;
  const harm = cafItem?.solid && ((fit.primary === 'hrv' ? cafItem.effects.hrv?.diff : cafItem.effects.recovery?.diff) ?? 0) < 0;
  const caffeine = {
    logged: cafDays.logged,
    bed: typBed,
    dose: Math.round(dose),
    lead: caffeineLead(dose),
    until: Math.floor(caffeineUntil(typBed, dose) / 15) * 15, // auf die Viertelstunde abgerundet
    k: regs[ci].k * 100, // mg Restkoffein-Unterschied zwischen Tagen mit und ohne Kaffee nach 14 Uhr
    item: cafItem,
    // persönliche Grenze nur, wenn dein Restkoffein belastbar schadet – sonst die allgemeine Regel
    cutoff: harm ? Math.floor(caffeineUntil(typBed, dose) / 15) * 15 : null,
  };
  const partial = (key, id) => {
    const F = fit.fits[key];
    const k = regs.findIndex((r) => r.id === id);
    if (!F || k < 0) return [];
    return F.partial(k).map((p) => ({ date: addDays(days[p.m].date, -1), v: p.v, w: p.w }));
  };
  return { n: fit.n, primary: fit.primary, items, byId, caffeine, partial, fits: fit.fits, typHrv: fit.fits.hrv?.typ ?? null };
}

const NO_LEVER = new Set(['krank', 'unterwegs']);
/**
 * Stärkster belastbarer Hebel (größter Effekt auf die entscheidende Größe – HRV der Nacht danach, sonst Recovery):
 * für Wochenplan, Highlights und die Lifestyle-Karte. Mit ``label`` aus den Fragen.
 */
export function strongestLever(model, journal = null, questions = JOURNAL_QUESTIONS) {
  const fit = influenceFit(model, journal);
  const size = (x) => Math.abs(x.main?.value ?? x.diff ?? 0);
  // „Krank“ und „Unterwegs“ sind keine Hebel, an denen man drehen kann
  const best = fit.items.filter((x) => x.kind === 'beh' && x.solid && x.main && !NO_LEVER.has(x.id)).sort((a, b) => size(b) - size(a))[0];
  if (!best) return null;
  return { ...best, label: questions.find((q) => q.id === best.id)?.label || best.id };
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

/** Kernwerte des Wochenberichts: dieselben Zeilen wie die Tabelle in der App (besser = höher, außer Ruhepuls). */
export const WEEK_ROWS = [
  { key: 'recovery', label: 'Recovery', better: true, core: true },
  { key: 'hrv', label: 'HRV', better: true, core: true },
  { key: 'rhr', label: 'Ruhepuls', better: false, core: true },
  { key: 'sleep', label: 'Schlaf', better: true, core: true },
  { key: 'strain', label: 'Strain', better: null, core: false },
];

export function weeklyAssessment(model, i) {
  const w = weeklySummary(model, i);
  const c = w.current;
  const p = w.previous;
  const d = model.days[i];
  const r = d.load?.ratio ?? null;
  // Ein Urteil aus denselben Deltas wie die Tabelle: Farbe je Zeile wie in der App (unter 3 % grau)
  const rows = WEEK_ROWS.map((x) => {
    const cur = isNum(c[x.key]) ? c[x.key] : null;
    const prev = isNum(p[x.key]) ? p[x.key] : null;
    return { ...x, cur, prev, delta: cur != null && prev != null ? cur - prev : null, tone: changeTone(cur, prev, x.better) };
  });
  const reds = rows.filter((x) => x.core && x.tone === 'down');
  const greens = rows.filter((x) => x.core && x.tone === 'up');
  const redText = joinDe(reds.map((x) => x.label));
  let verdict;
  if (c.recovery == null) {
    verdict = { label: 'Zu wenig Daten', tone: 'info', text: 'Für eine Bewertung braucht es mindestens ein paar Nächte mit Recovery.' };
  } else if (r != null && r > 1.3 && p.recovery != null && c.recovery < p.recovery - 5) {
    verdict = { label: 'Überlastet', tone: 'bad', text: 'Deine Belastung steigt, während deine Recovery sinkt. Plane 2–3 lockere Tage und mehr Schlaf ein, bevor du wieder steigerst.' };
  } else if (c.recovery < 45) {
    verdict = { label: 'Erholung nötig', tone: 'warn', text: 'Deine Recovery lag im Schnitt unter 45 %. Am schnellsten hilft mehr und regelmäßigerer Schlaf, dazu weniger Intensität.' };
  } else if (reds.length >= 2) {
    verdict = { label: 'Schwächere Woche', tone: 'warn', text: `${redText} ${reds.length === 4 ? 'waren alle' : 'waren'} schlechter als in der Vorwoche. Mehr Schlaf und 1–2 lockere Tage bringen dich zurück.` };
  } else if (r != null && r < 0.8) {
    verdict = { label: 'Erholungswoche', tone: 'info', text: 'Du hast weniger trainiert als üblich. Wenn du dich fit fühlst, kannst du nächste Woche wieder steigern.' };
  } else if (c.recovery >= 60 && (r == null || r <= 1.3) && !reds.length) {
    verdict = { label: 'Optimal', tone: 'good', text: 'Belastung und Erholung sind im Gleichgewicht – so baust du Fitness auf, ohne dich zu überlasten.' };
  } else {
    verdict = { label: 'Ausgewogen', tone: 'info', text: reds.length ? `Solide Woche – nur ${redText} war schlechter als in der Vorwoche.` : greens.length >= 2 ? 'Solide Woche – mehrere Werte besser als in der Vorwoche.' : 'Solide Woche. Mit etwas mehr Schlaf ist mehr Recovery drin.' };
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
  return { ...w, verdict, bullets, rows, reds: reds.length, monthNote: weekMonthNote(model, i, verdict, rows) };
}

// ---------------------------------------------------------------- Cardio-Fitness (VO₂max, von Puls geschätzt)

/** FRIEND-Register (Kaminsky 2015, Laufband): Median der VO₂max je Lebensjahrzehnt 20–29 … 70–79 (ml/kg/min). */
export const VO2_NORM = { male: [48.0, 42.4, 37.8, 32.6, 28.2, 24.4], female: [37.6, 30.9, 27.7, 24.2, 20.9, 18.3] };
/** Stufen nach Perzentil in deiner Alters- und Geschlechtsgruppe (Einteilung wie ACSM/FRIEND). */
export const VO2_LEVELS = [
  { key: 'vlow', label: 'sehr niedrig', from: 0 },
  { key: 'low', label: 'niedrig', from: 20 },
  { key: 'mid', label: 'mittel', from: 40 },
  { key: 'good', label: 'gut', from: 60 },
  { key: 'vgood', label: 'sehr gut', from: 80 },
  { key: 'top', label: 'hervorragend', from: 95 },
];
export const VO2 = {
  weeks: 6, // Schätzung = Median der letzten 6 Wochen
  rideWeeks: 8, // Rad: Regression über die Fahrten der letzten 8 Wochen
  minRides: 2,
  priorRel: 0.15, // Vorwissen für die Steigung Puls/Watt: Gerade durch den Ruhepuls (Swain: %HFR ≈ %VO₂R) ±15 %
  hrSd: 4, // typische Streuung des Ø-Pulses bei gleicher Leistung (bpm)
  maxHrSd: { user: 4, measured: 4, formula: 10 }, // Unsicherheit des Max-Pulses (Tanaka-Formel ±10 bpm)
  sys: { bike: 2.5, run: 3.5, walk: 4.5 }, // persönliche Abweichung von den ACSM-Gleichungen (Wirkungsgrad, Laufökonomie)
  rand: { run: 3, walk: 4 }, // Streuung je Einheit
  uthSd: 6, // Uth 2004: 15,3 · Max-Puls ÷ Ruhepuls
  huntSd: { male: 5.7, female: 5.14 }, // Nes 2011 (HUNT): Standardfehler der Schätzung
  minSd: 3,
  cv: 0.25, // Streuung der Normwerte (Anteil vom Median) – Perzentil angenähert
  trendDays: 90,
  range: [12, 90], // plausible Werte
};
const VO2_PART = { bike: 'Rad mit Leistungsmesser', run: 'Läufe', walk: 'Gehen und Wandern', uth: 'Max-Puls ÷ Ruhepuls (Uth)', hunt: 'Alter, Taille, Ruhepuls, Aktivität (HUNT)' };

/** Typische VO₂max (Median) für Alter und Geschlecht – zwischen den Jahrzehnten linear, ab 75 fortgeschrieben. */
export function vo2Norm(age, sex) {
  const t = VO2_NORM[sex === 'female' ? 'female' : 'male'];
  const x = ((isNum(age) ? age : 35) - 25) / 10;
  if (x <= 0) return t[0];
  const k = Math.min(t.length - 2, Math.floor(x));
  return Math.max(10, t[k] + (t[k + 1] - t[k]) * (x - k));
}
/** Fitness-Alter: das Alter, für das deine VO₂max typisch wäre (20–90). */
export function fitnessAge(v, sex) {
  const t = VO2_NORM[sex === 'female' ? 'female' : 'male'];
  if (!isNum(v)) return null;
  if (v >= t[0]) return Math.max(20, Math.round(25 - ((v - t[0]) / (t[0] - t[1])) * 10));
  let lo = 25;
  let hi = 90;
  if (v <= vo2Norm(hi, sex)) return hi;
  for (let k = 0; k < 40; k++) {
    const mid = (lo + hi) / 2;
    if (vo2Norm(mid, sex) > v) lo = mid;
    else hi = mid;
  }
  return Math.round((lo + hi) / 2);
}
/** Normstufe: Perzentil gegen den Median deiner Gruppe (Streuung 25 % vom Median angenommen). */
export function vo2Level(v, age, sex) {
  const norm = vo2Norm(age, sex);
  // 1–99: „besser als 0 %“ oder „100 %“ wäre bei einer Schätzung Unsinn
  const pct = clamp(Math.round(100 * normCdf((v - norm) / (VO2.cv * norm))), 1, 99);
  const lvl = [...VO2_LEVELS].reverse().find((x) => pct >= x.from) || VO2_LEVELS[0];
  return { ...lvl, pct, norm: round1(norm) };
}

/** Theil-Sen-Gerade: Median aller paarweisen Steigungen – robust gegen Ausreißer. */
export function theilSen(xs, ys) {
  const pts = xs.map((x, k) => [x, ys[k]]).filter(([x, y]) => isNum(x) && isNum(y));
  if (pts.length < 2) return null;
  const slopes = [];
  for (let a = 0; a < pts.length; a++) for (let b = a + 1; b < pts.length; b++) if (pts[b][0] !== pts[a][0]) slopes.push((pts[b][1] - pts[a][1]) / (pts[b][0] - pts[a][0]));
  if (!slopes.length) return null;
  const slope = median(slopes);
  return { slope, intercept: median(pts.map(([x, y]) => y - slope * x)), n: pts.length };
}

/** Gewicht für die Schätzung: deins aus dem Profil (bleibt auf dem Gerät), sonst von Garmin. */
const bodyKg = (model, profile) => {
  const kg = Number(profile?.weight) || Number(model?.profile?.weight) || null;
  return kg && kg >= 30 && kg <= 300 ? kg : null;
};
const waistCm = (profile) => {
  const w = Number(profile?.waist);
  return w >= 50 && w <= 200 ? w : null;
};

/** Gleichmäßige Fahrten mit Leistung (Puls gegen Watt) – je Modell einmal. */
const ridePtsCache = new WeakMap();
function vo2Rides(model) {
  let p = ridePtsCache.get(model);
  if (!p) {
    p = [];
    model.days.forEach((d, i) => {
      for (const a of d.acts || []) {
        const r = Sp.steadyRide(a, d.rhrRef, model.settings.maxHr);
        if (r) p.push({ i, rhr: d.rhrRef, ...r });
      }
    });
    ridePtsCache.set(model, p);
  }
  return p;
}

/**
 * Rad: Regression Ø-Puls = a + s · Ø-Leistung über die Fahrten der 8 Wochen bis Tag k, verlängert bis zum Max-Puls
 * → Leistung bei VO₂max, dann ACSM: VO₂ = 10,8 · W/kg + 7. Die Steigung wird zu einer Geraden durch den Ruhepuls bei
 * Ruhe-Sauerstoff (3,5) gezogen – das trägt, solange deine Fahrten kaum unterschiedlich hart waren.
 */
function rideVo2At(model, k, kg, rides) {
  const win = rides.filter((r) => r.i <= k && r.i > k - VO2.rideWeeks * 7);
  const n = win.length;
  if (n < VO2.minRides) return null;
  const W = mean(win.map((r) => r.w));
  const H = mean(win.map((r) => r.hr));
  const R = mean(win.map((r) => r.rhr));
  let sxx = 0;
  let sxy = 0;
  for (const r of win) {
    sxx += (r.w - W) ** 2;
    sxy += (r.w - W) * (r.hr - H);
  }
  const w0 = (-3.5 * kg) / 10.8; // Leistung, bei der ACSM Ruhe-Sauerstoff ergibt
  const s0 = (H - R) / (W - w0);
  if (!(s0 > 0.05)) return null;
  // Gewicht des Vorwissens in W²: bei eng beieinander liegenden Fahrten trägt es, bei breiter Streuung die Daten
  const lam = (VO2.hrSd / (VO2.priorRel * s0)) ** 2;
  const s = (sxy + lam * s0) / (sxx + lam);
  if (!(s > 0.05)) return null;
  const a = H - s * W;
  const ss = win.reduce((t, r) => t + (r.hr - a - s * r.w) ** 2, 0);
  const sig2 = (ss + 2 * VO2.hrSd ** 2) / Math.max(1, n); // (n − 2) Freiheitsgrade + 2 aus dem Vorwissen
  const M = model.settings.maxHr;
  const wMax = W + (M - H) / s;
  const varW = sig2 / (n * s * s) + ((M - H) ** 2 / s ** 4) * (sig2 / (sxx + lam));
  const f = 10.8 / kg;
  const v = f * wMax + 7;
  if (!(v >= VO2.range[0] && v <= VO2.range[1])) return null;
  return { v, sd: Math.sqrt(f * f * varW + VO2.sys.bike ** 2), kHr: f / s, n, w: wMax };
}

/** HUNT-Aktivitätsindex (Häufigkeit × Intensität × Dauer) aus deinen Einheiten der letzten 6 Wochen. */
export function paIndex(model, i) {
  const S = model.settings;
  const from = Math.max(0, i - VO2.weeks * 7 + 1);
  const ses = [];
  for (let k = from; k <= i; k++) {
    const d = model.days[k];
    for (const a of d.acts || []) {
      if (!isNum(a.dur) || a.dur < 600) continue;
      // Wie hart: deine Anstrengung (1–10), sonst der Puls (Anteil der Herzfrequenzreserve)
      const rpe = isNum(a.rpe) ? a.rpe : isNum(a.rpeEst) ? a.rpeEst : null;
      const hrr = isNum(a.avgHr) && isNum(d.rhrRef) ? (a.avgHr - d.rhrRef) / (S.maxHr - d.rhrRef) : null;
      const score = rpe != null ? (rpe >= 9 ? 10 : rpe >= 4 ? 5 : 1) : hrr != null ? (hrr >= 0.8 ? 10 : hrr >= 0.5 ? 5 : 1) : null;
      ses.push({ min: a.dur / 60, score });
    }
  }
  const weeks = (i - from + 1) / 7;
  const perWeek = ses.length / weeks;
  const freq = perWeek < 0.75 ? 0 : perWeek < 1.75 ? 1 : perWeek < 3.5 ? 2.5 : 5;
  const mid = median(ses.map((x) => x.score).filter(isNum)) ?? 1;
  const intensity = [1, 5, 10].reduce((a, b) => (Math.abs(b - mid) < Math.abs(a - mid) ? b : a));
  const min = median(ses.map((x) => x.min)) ?? 0;
  const dur = min < 15 ? 0.1 : min < 30 ? 0.38 : min <= 60 ? 0.75 : 1;
  return { value: round1(freq * intensity * dur), perWeek: round1(perWeek), freq, intensity, dur };
}

/** Woraus die Schätzung stammt, als kurzer Satzteil („23 Fahrten mit Leistungsmesser und 4 Läufen“). */
export function vo2SourceText(f) {
  const one = (p) =>
    ({
      bike: `${p.n} ${p.n === 1 ? 'Fahrt' : 'Fahrten'} mit Leistungsmesser`,
      run: `${p.n} ${p.n === 1 ? 'Lauf' : 'Läufen'}`,
      walk: `${p.n} ${p.n === 1 ? 'Tour' : 'Touren'} zu Fuß`,
      uth: 'Max-Puls ÷ Ruhepuls (Uth)',
      hunt: 'Alter, Taille, Ruhepuls und Aktivität (HUNT-Modell)',
    })[p.key];
  return joinDe((f?.parts || []).map(one));
}

const vo2Cache = new WeakMap();

/**
 * Cardio-Fitness (VO₂max in ml/kg/min), von Puls geschätzt – Garmins eigene VO₂max zählt nicht.
 * (a) Rad mit Leistungsmesser, (b) Gehen und Laufen mit GPS-Tempo (ACSM, Ø-Puls als Anteil der Herzfrequenzreserve
 * = Anteil der Sauerstoffreserve, Swain), (c) Rückfall ohne passende Einheiten: Uth (nur mit gemessenem Max-Puls)
 * bzw. HUNT-Modell (mit Taille) – als grobe Schätzung gekennzeichnet. Quellen inverse-varianz-gewichtet,
 * je Quelle Median der letzten 6 Wochen; dazu Normstufe, Fitness-Alter und Trend über 90 Tage.
 */
export function vo2maxEstimate(model, i = model.days.length - 1, profile = {}, { trend = true } = {}) {
  if (!model?.days?.length || i < 0) return null;
  const kg = bodyKg(model, profile);
  const waist = waistCm(profile);
  let cache = vo2Cache.get(model);
  if (!cache) vo2Cache.set(model, (cache = new Map()));
  const ck = `${i}|${kg}|${waist}|${trend}`;
  if (cache.has(ck)) return cache.get(ck);
  const S = model.settings;
  const M = S.maxHr;
  const from = Math.max(0, i - VO2.weeks * 7 + 1);
  const src = S.maxHrSrc || 'formula';
  const parts = [];
  // (a) Rad: je Fahrt-Tag der letzten 6 Wochen eine Regression über 8 Wochen, davon der Median
  const rides = vo2Rides(model);
  const recentRides = rides.filter((r) => r.i >= from && r.i <= i);
  if (kg && recentRides.length) {
    const pts = [...new Set(recentRides.map((r) => r.i))].map((k) => rideVo2At(model, k, kg, rides)).filter(Boolean);
    if (pts.length) {
      const last = pts[pts.length - 1];
      parts.push({ key: 'bike', v: median(pts.map((p) => p.v)), sd: median(pts.map((p) => p.sd)), kHr: median(pts.map((p) => p.kHr)), n: last.n, w: last.w });
    }
  }
  // (b) Gehen und Laufen: je Einheit eine Schätzung, Median je Art
  const gait = { run: [], walk: [] };
  for (let k = from; k <= i; k++) {
    const d = model.days[k];
    if (!isNum(d.rhrRef)) continue;
    for (const a of d.acts || []) {
      const g = Sp.gaitVo2(a);
      if (!g || !isNum(a.avgHr)) continue;
      const hrr = (a.avgHr - d.rhrRef) / (M - d.rhrRef);
      if (!(hrr >= Sp.CARDIO.hrr[0] && hrr <= Sp.CARDIO.hrr[1])) continue;
      const v = 3.5 + (g.vo2 - 3.5) / hrr;
      if (v >= VO2.range[0] && v <= VO2.range[1]) gait[g.mode].push({ v, kHr: (v - 3.5) / (M - d.rhrRef) });
    }
  }
  for (const mode of ['run', 'walk']) {
    const g = gait[mode];
    if (g.length) parts.push({ key: mode, v: median(g.map((x) => x.v)), sd: Math.sqrt(VO2.sys[mode] ** 2 + VO2.rand[mode] ** 2 / g.length), kHr: median(g.map((x) => x.kHr)), n: g.length });
  }
  // (c) Rückfall ohne passende Einheiten: grobe Schätzung
  const rough = !parts.length;
  const rhrs = model.days.slice(from, i + 1).map((d) => d.rhrRef).filter(isNum);
  const rhr = rhrs.length ? median(rhrs) : null;
  if (rough && rhr) {
    if (src !== 'formula') parts.push({ key: 'uth', v: (15.3 * M) / rhr, sd: VO2.uthSd, kHr: 15.3 / rhr, n: 0 });
    if (waist && S.birthYear) {
      const pa = paIndex(model, i);
      const v = S.sex === 'female' ? 74.736 - 0.247 * S.age - 0.259 * waist - 0.114 * rhr + 0.198 * pa.value : 100.27 - 0.296 * S.age - 0.369 * waist - 0.155 * rhr + 0.226 * pa.value;
      if (v >= VO2.range[0] && v <= VO2.range[1]) parts.push({ key: 'hunt', v, sd: VO2.huntSd[S.sex === 'female' ? 'female' : 'male'], kHr: 0, n: 0, pa });
    }
  }
  const needWeight = !kg && recentRides.length > 0;
  let out;
  if (!parts.length) {
    out = { value: null, rough, needWeight, needWaist: !waist, maxHrSrc: src, parts: [] };
  } else {
    const wsum = parts.reduce((t, p) => t + 1 / p.sd ** 2, 0);
    const v = parts.reduce((t, p) => t + p.v / p.sd ** 2, 0) / wsum;
    const kHr = parts.reduce((t, p) => t + p.kHr / p.sd ** 2, 0) / wsum;
    // Der Max-Puls steckt in allen Belastungs-Schätzungen – seine Unsicherheit mittelt sich nicht heraus
    const sd = Math.max(VO2.minSd, Math.sqrt(1 / wsum + (kHr * VO2.maxHrSd[src]) ** 2));
    const lvl = vo2Level(v, S.age, S.sex);
    const main = parts.reduce((a, b) => (1 / b.sd ** 2 > 1 / a.sd ** 2 ? b : a));
    out = {
      value: round1(v),
      sd: round1(sd),
      lo: round1(v - sd),
      hi: round1(v + sd),
      rough,
      source: main.key,
      parts: parts.map((p) => ({ key: p.key, label: VO2_PART[p.key], value: round1(p.v), sd: round1(Math.sqrt(p.sd ** 2 + (p.kHr * VO2.maxHrSd[src]) ** 2)), n: p.n, share: Math.round((100 / p.sd ** 2 / wsum)) })),
      n: parts.reduce((t, p) => t + (p.n || 0), 0),
      level: { key: lvl.key, label: lvl.label, pct: lvl.pct },
      norm: lvl.norm,
      fitAge: fitnessAge(v, S.sex),
      perMl: round1(Math.abs(ageYears(Math.exp(Math.log(AGE_RISK.vo2.rr) / AGE_RISK.vo2.per)))),
      needWeight,
      needWaist: rough && !waist,
      maxHrSrc: src,
      kg,
      trend: null,
    };
    if (trend && !rough) {
      const xs = [];
      const ys = [];
      for (let k = i - VO2.trendDays; k <= i; k += 15) {
        const e = k === i ? out : k >= 0 ? vo2maxEstimate(model, k, profile, { trend: false }) : null;
        if (e?.value != null && !e.rough) {
          xs.push(k);
          ys.push(e.value);
        }
      }
      const ts = xs.length >= 4 && xs[xs.length - 1] - xs[0] >= 60 ? theilSen(xs, ys) : null;
      if (ts) out.trend = { delta: round1(ts.slope * VO2.trendDays), days: VO2.trendDays, from: round1(ts.intercept + ts.slope * (i - VO2.trendDays)) };
    }
  }
  cache.set(ck, out);
  return out;
}

// ---------------------------------------------------------------- Puls-Alter (wie Whoops Healthspan)

/**
 * Puls-Alter aus Risiko-Verhältnissen der Studien: Das Sterberisiko verdoppelt sich etwa alle 8 Jahre (Gompertz),
 * also entspricht ein Risiko-Verhältnis RR rund 11,5 · ln(RR) Jahren. Gedämpft mit α = 0,5 (die Faktoren hängen
 * zusammen, Studien messen anders als die Uhr), je Faktor höchstens ±5 Jahre, verglichen mit dem, was für dein Alter
 * und Geschlecht typisch ist.
 */
export const AGE_RISK = {
  gompertz: 11.5, // Jahre je Einheit ln(Risiko): 1 ÷ 0,087 (Verdopplung alle 8 Jahre)
  alpha: 0.5,
  cap: 5,
  rhr: { rr: 1.09, per: 10, ref: { male: 62, female: 65 } }, // Zhang 2016 (CMAJ): je 10 bpm; Bezug: typischer Ruhepuls am Handgelenk
  vo2: { rr: 0.87, per: 3.5 }, // Kodama 2009 (JAMA): je MET = 3,5 ml/kg/min; Bezug: FRIEND-Median
  steps: { knots: [[3553, 1], [5801, 0.6], [7842, 0.55], [10901, 0.47]], old: 7842, ref: { young: 7000, old: 6000 } }, // Paluch 2022 (Lancet Public Health)
  sleep: { lo: 7, hi: 9, short: 1.12, long: 1.3, per: 1.5 }, // Cappuccio 2010 (Sleep): je 1,5 Std. unter 7 bzw. über 9 Std.
  sri: { median: 81, sd: 9.3, low: 1.53, high: 0.9, z: 1.645 }, // Windred 2024 (Median, Streuung), Cribb 2023 (5./95. Perzentil)
  strength: { knots: [[0, 1], [30, 0.86], [60, 0.86], [140, 0.9]], ref: 15 }, // Momma 2022 (BJSM): Minuten pro Woche, J-förmig
  move: { knots: [[0, 1], [75, 0.8], [225, 0.69], [375, 0.63], [600, 0.61]], ref: 150 }, // Arem 2015 (JAMA IM): Minuten pro Woche (intensiv ×2)
  paceDamp: 0.25, // Tempo des Alterns: Steigung geviertelt wie bisher – 30-Tage-Schnitte schwanken, sonst klebt der Wert an −1 bzw. 3
};
/** Jahre aus einem Risiko-Verhältnis (gedämpft, gedeckelt). */
export const ageYears = (rr) => clamp(AGE_RISK.gompertz * AGE_RISK.alpha * Math.log(rr), -AGE_RISK.cap, AGE_RISK.cap);
/** Risiko-Kurve aus Stützstellen [x, RR], dazwischen log-linear, außerhalb flach. */
function knotRr(knots, x) {
  if (x <= knots[0][0]) return knots[0][1];
  for (let k = 1; k < knots.length; k++) {
    const [x1, r1] = knots[k];
    if (x <= x1) {
      const [x0, r0] = knots[k - 1];
      return Math.exp(Math.log(r0) + ((x - x0) / (x1 - x0)) * (Math.log(r1) - Math.log(r0)));
    }
  }
  return knots[knots.length - 1][1];
}
/** Risiko-Verhältnisse je Faktor (gegenüber dem Bezugswert 1). */
export const ageRisk = {
  rhr: (bpm, sex) => AGE_RISK.rhr.rr ** ((bpm - AGE_RISK.rhr.ref[sex === 'female' ? 'female' : 'male']) / AGE_RISK.rhr.per),
  vo2: (v, age, sex) => AGE_RISK.vo2.rr ** ((v - vo2Norm(age, sex)) / AGE_RISK.vo2.per),
  steps: (n, age) => {
    const R = AGE_RISK.steps;
    const old = age >= 60;
    const at = (x) => knotRr(R.knots, old ? Math.min(x, R.old) : x);
    return at(n) / at(old ? R.ref.old : R.ref.young);
  },
  sleep: (h) => {
    const R = AGE_RISK.sleep;
    return h < R.lo ? R.short ** ((R.lo - h) / R.per) : h > R.hi ? R.long ** ((h - R.hi) / R.per) : 1;
  },
  sri: (sri) => {
    const R = AGE_RISK.sri;
    const z = (sri - R.median) / R.sd;
    return Math.exp(z < 0 ? (-z / R.z) * Math.log(R.low) : (z / R.z) * Math.log(R.high));
  },
  strength: (min) => knotRr(AGE_RISK.strength.knots, min) / knotRr(AGE_RISK.strength.knots, AGE_RISK.strength.ref),
  move: (min) => knotRr(AGE_RISK.move.knots, min) / knotRr(AGE_RISK.move.knots, AGE_RISK.move.ref),
};

/**
 * Schätzt ein „biologisches“ Alter aus Cardio-Fitness, Ruhepuls, Schlaf, Schritten und Krafttraining der letzten
 * 30 Tage (Cardio-Fitness: 6 Wochen). Ohne Belastungs-Schätzung der Cardio-Fitness zählen stattdessen deine
 * Ausdauer-Minuten (die grobe Schätzung käme fast nur aus dem Ruhepuls, der schon zählt).
 */
export function healthAge(model, i = model.days.length - 1, profile = {}) {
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
  const add = (key, label, value, rr, better) => items.push({ key, label, value, rr: Math.round(rr * 1000) / 1000, years: Math.round(ageYears(rr) * 10) / 10, better });

  const fit = vo2maxEstimate(model, i, profile, { trend: false });
  if (fit?.value != null && !fit.rough) add('vo2', 'Cardio-Fitness', `${de(fit.value)} ml/kg/min`, ageRisk.vo2(fit.value, S.age, S.sex), 'Ausdauer hebt sie am stärksten: 2–3 Einheiten pro Woche, dazu einmal kurze, harte Intervalle.');
  const rhr = avg(all, (d) => d.rhr);
  if (rhr != null) add('rhr', 'Ruhepuls', `${Math.round(rhr)} bpm`, ageRisk.rhr(rhr, S.sex), 'Ausdauertraining, genug Schlaf und wenig Alkohol senken den Ruhepuls.');
  const sleepH = avg(all, (d) => (d.sleepMin != null ? d.sleepMin / 60 : null));
  if (sleepH != null) add('sleep', 'Schlafdauer', `${fmtDur(sleepH * 60)} Std.`, ageRisk.sleep(sleepH), '7–9 Stunden pro Nacht sind ideal.');
  // Schlafrhythmus: SRI über 30 Tage (UK Biobank: unregelmäßiger Schlaf sagt die Sterblichkeit stärker voraus als die Dauer)
  const sri30 = sriWindow(model.days, i, 30, model.days[i], 14);
  if (sri30 != null) add('sri', 'Schlafrhythmus', `SRI ${sri30}`, ageRisk.sri(sri30), `Jeden Tag ähnliche Einschlaf- und Aufstehzeiten, auch am Wochenende (Ziel: SRI ab ${SRI_GOAL}).`);
  if (full.length >= 14) {
    const strengthMin = full.reduce((t, d) => t + d.acts.filter((a) => Sp.activityKind(a) === 'gym').reduce((u, a) => u + (a.dur || 0) / 60, 0), 0);
    const week = (strengthMin * 7) / full.length;
    add('strength', 'Krafttraining (Woche)', `${fmtDur(week)} Std.`, ageRisk.strength(week), '30–60 Minuten Krafttraining pro Woche senken das Risiko am meisten.');
  }
  if (!items.some((x) => x.key === 'vo2')) {
    // Moderat = Zone 1 (50–60 % der Herzfrequenzreserve), intensiv = ab Zone 2 und zählt doppelt (WHO)
    const move = avg(full, (d) => (d.zoneMin ? d.zoneMin[0] + 2 * (d.zoneMin[1] + d.zoneMin[2] + d.zoneMin[3] + d.zoneMin[4]) : null));
    if (move != null) add('move', 'Ausdauer-Minuten (Woche)', `${fmtDur(move * 7)} Std.`, ageRisk.move(move * 7), 'Mindestens 150 Minuten pro Woche mit erhöhtem Puls – intensive Minuten zählen doppelt.');
  }
  const steps = avg(full, (d) => d.stats?.steps);
  if (steps != null) add('steps', 'Schritte', `${Math.round(steps / 100) * 100}/Tag`, ageRisk.steps(steps, S.age), S.age >= 60 ? 'Bis etwa 6.000–8.000 Schritte am Tag sinkt das Risiko deutlich.' : 'Bis etwa 8.000–10.000 Schritte am Tag sinkt das Risiko deutlich.');

  if (items.length < 3) return null;
  const diff = items.reduce((t, x) => t + x.years, 0);
  return { age: S.age, pulsAge: Math.round((S.age + diff) * 10) / 10, diff: Math.round(diff * 10) / 10, items: items.sort((a, b) => b.years - a.years), vo2: fit?.value != null ? fit : null };
}

export const isStrength = (type) => /strength|weight|krafttraining|hiit|functional/i.test(type || '');

/**
 * Tempo des Alterns: wie schnell sich dein Puls-Alter verändert – 1,0 = ein Jahr pro Jahr.
 * Theil-Sen-Steigung über die Wochenwerte der letzten 90 Tage (robust gegen einzelne Ausreißer-Wochen), geviertelt wie bisher.
 */
export function paceOfAging(model, i = model.days.length - 1, { back = 90, profile = {} } = {}) {
  const xs = [];
  for (let k = i - back; k <= i; k += 7) if (k >= 0) xs.push(k);
  if (xs[xs.length - 1] !== i) xs.push(i);
  const pts = xs.map((k) => [k, healthAge(model, k, profile)?.diff]).filter(([, y]) => isNum(y));
  if (pts.length < 6 || pts[pts.length - 1][0] - pts[0][0] < 60) return null;
  const ts = theilSen(pts.map((p) => p[0]), pts.map((p) => p[1]));
  if (!ts) return null;
  const age = model.settings.age;
  const pace = clamp(1 + ts.slope * 365 * AGE_RISK.paceDamp, -1, 3);
  const x0 = pts[0][0];
  return { pace: Math.round(pace * 10) / 10, now: Math.round((age + ts.intercept + ts.slope * i) * 10) / 10, then: Math.round((age + ts.intercept + ts.slope * x0) * 10) / 10, days: i - x0, n: pts.length };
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

/**
 * Laufen Woche und Monat auseinander? Dann sagt es Puls ausdrücklich (z. B. schwache Woche im Aufwärtstrend).
 * Gegenläufig: Urteil der Woche gut/schlecht gegen Monats-Trend – oder Recovery-Deltas mit je ≥ 3 Punkten in
 * entgegengesetzter Richtung. Ohne Vormonat kein Satz.
 */
export function weekMonthNote(model, i, verdict, rows) {
  const mon = monthlyAssessment(model, i);
  if (!mon || mon.previous.recovery == null || mon.current.recovery == null) return null;
  // Vormonat erst mit genug Nächten (sonst vergleicht ein einzelner Tag mit 30)
  const prevNights = model.days.slice(Math.max(0, i - 59), Math.max(0, i - 29)).filter((d) => isNum(d.recovery)).length;
  if (prevNights < 14) return null;
  const wRec = rows.find((x) => x.key === 'recovery')?.delta;
  const mRec = mon.current.recovery - mon.previous.recovery;
  const weekBad = ['bad', 'warn'].includes(verdict.tone);
  const weekGood = verdict.tone === 'good';
  const monthUp = mon.verdict.label === 'Aufwärtstrend';
  const monthDown = mon.verdict.label === 'Abwärtstrend';
  const opposite = isNum(wRec) && Math.abs(wRec) >= 3 && Math.abs(mRec) >= 3 && Math.sign(wRec) !== Math.sign(mRec);
  if (!(weekBad && monthUp) && !(weekGood && monthDown) && !opposite) return null;
  // schwache Woche im besseren Monat = Ausrutscher; gute Woche im schwächeren Monat = noch keine Wende
  const weekDown = opposite ? wRec < 0 : weekBad;
  const pts = (v) => `${Math.abs(Math.round(v))} ${Math.abs(Math.round(v)) === 1 ? 'Punkt' : 'Punkte'}`;
  // gegenläufige Recovery: mit Zahlen; sonst die beiden Urteile
  const wk = opposite ? `Diese Woche liegt deine Recovery ${pts(wRec)} ${wRec < 0 ? 'unter' : 'über'} der Vorwoche` : `Die Woche ist „${verdict.label}“`;
  const mo = opposite ? `über 30 Tage aber ${pts(mRec)} ${mRec < 0 ? 'unter' : 'über'} dem Vormonat` : `der Monat zeigt aber „${mon.verdict.label}“`;
  const tail = weekDown ? 'eher ein Ausrutscher als ein Trend.' : weekBad ? 'achte auf die nächsten Tage.' : `eine ${weekGood ? 'gute' : 'bessere'} Woche dreht den Trend noch nicht.`;
  return { text: `Woche und Monat laufen auseinander: ${wk}, ${mo} – ${tail}`, week: verdict.label, month: mon.verdict.label };
}

/**
 * Tagesrückblick (abends): Belastung gegen Ziel, Bewegung, Stress und was heute Nacht wichtig ist. ``now`` wie bei
 * bedtimeStatus. ``paused``: Krankheitsmodus – kein Strain- und kein Schrittziel.
 */
export function dayReview(model, i = model.days.length - 1, { now = null, paused = false } = {}) {
  const d = model.days[i];
  if (d.strain == null) return null;
  const st = d.stats || {};
  const items = [];
  let title;
  if (paused) title = `Strain ${d.strain.toFixed(1).replace('.', ',')} – Ziel pausiert, Ruhe zählt`;
  else if (d.target) {
    if (d.strain < d.target.low) title = `Strain ${d.strain.toFixed(1).replace('.', ',')} – unter deinem Ziel`;
    else if (d.strain > d.target.high) title = `Strain ${d.strain.toFixed(1).replace('.', ',')} – über deinem Ziel`;
    else title = `Strain ${d.strain.toFixed(1).replace('.', ',')} – genau im Ziel`;
  } else title = `Strain ${d.strain.toFixed(1).replace('.', ',')}`;
  if (d.acts.length) items.push(`${d.acts.length} ${d.acts.length === 1 ? 'Aktivität' : 'Aktivitäten'}, zusammen ${fmtDurLong(d.acts.reduce((t, a) => t + (a.dur || 0) / 60, 0))}`);
  if (isNum(st.steps)) items.push(`${Math.round(st.steps).toLocaleString('de-DE')} Schritte${isNum(st.stepGoal) && !paused ? (st.steps >= st.stepGoal ? ' – Ziel geschafft' : ` – ${Math.round(st.stepGoal - st.steps).toLocaleString('de-DE')} unter Ziel`) : ''}`);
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

// ---------------------------------------------------------------- Krankheitsmodus, Pausen, Serien, Wochenziele

export const { SICK, PAUSE_KINDS, cleanPauses, pauseOn, pauseEnd, sickMode, backToBase, freeRun, returnPlan } = Infekt;
const dayDiff = Infekt.dayDiff;

/**
 * Krankheitsmodus vorschlagen: ab Infekt-Stufe „hoch“ (Messwerte) oder wenn du dich an 2 Tagen in Folge angeschlagen
 * fühlst (``feelDays``: Tage mit „angeschlagen“, dazu „krank“ im Morgen-Check). Nervt nicht: höchstens einmal je Episode –
 * nicht, wenn du in den letzten 10 Tagen abgelehnt hast (``asked`` = Datum) oder ein Krankheitsmodus vor weniger als
 * 7 Tagen endete (die Werte brauchen nach dem Infekt noch, bis sie zurück sind).
 */
export function sickSuggest(model, i = model.days.length - 1, { feelDays = [], journal = null, pauses = [], asked = null } = {}) {
  const d = model.days[i];
  const date = d.date;
  if (sickMode(pauses, date).on) return null;
  if (asked && asked <= date && dayDiff(asked, date) < SICK.asked) return null;
  const recent = cleanPauses(pauses).some((p) => p.k === 'krank' && p.s <= date && dayDiff(pauseEnd(p), date) < SICK.quiet);
  if (recent) return null;
  const feel = new Set(feelDays);
  const sickOn = (dt) => feel.has(dt) || !!journal?.[dt]?.krank;
  const y = addDays(date, -1);
  if ((d.ill?.level ?? 0) >= 3) return { why: 'level', text: 'Deine Werte zeigen deutliche Infekt-Zeichen.' };
  if ((sickOn(date) && sickOn(y)) || (sickOn(y) && sickOn(addDays(date, -2)))) return { why: 'feel', text: 'Du fühlst dich seit 2 Tagen angeschlagen.' };
  return null;
}

/**
 * Pausierte Tage (Serien frieren ein, Wochenziele zählen sie nicht): Krankheitsmodus und Urlaub, bekannte Infekte
 * (aus dem Modell, höchstens 60 Tage je Infekt) und Tage unterwegs (Lifestyle-Log oder – ohne Tagebuch – die
 * Störfaktoren aus den Daten, ``conf``).
 */
export function pausedDays(model, { pauses = [], journal = null, conf = null } = {}) {
  const out = new Set();
  const days = model?.days || [];
  if (!days.length) return out;
  const first = days[0].date;
  const stop = addDays(days[days.length - 1].date, 7);
  const span = (s, e) => {
    const end = e < addDays(s, SICK.maxLen) ? e : addDays(s, SICK.maxLen);
    for (let dt = s < first ? first : s; dt <= end && dt <= stop; dt = addDays(dt, 1)) out.add(dt);
  };
  for (const p of cleanPauses(pauses)) span(p.s, pauseEnd(p));
  for (const e of model.illness?.episodes || []) if (isDayKey(e.s) && isDayKey(e.e)) span(e.s, e.e);
  for (const [dt, e] of Object.entries(isObj(journal) ? journal : {})) if (e && (e.unterwegs || e._t?.unterwegs?.length)) out.add(dt);
  for (const [dt, c] of Object.entries(isObj(conf) ? conf : {})) if (c?.u) out.add(dt);
  return out;
}

/** Verhalten an einem Tag laut Morgen-Check oder Lifestyle-Log. Kaffee zählt nur nach 14 Uhr (wie die Frage). */
export function behaved(entry, id) {
  if (!entry || typeof entry !== 'object') return false;
  const times = Array.isArray(entry._t?.[id]) ? entry._t[id] : [];
  if (id === 'koffein') return entry.koffein === true || times.some((t) => (clockMin(t) ?? 0) >= 14 * 60);
  return !!entry[id] || times.length > 0;
}

export const STREAK_MILESTONES = [7, 30, 100];
const STREAK_MAX = 400;
export const STREAK_LABELS = { target: 'Im Ziel', bed: 'Pünktlich im Bett', check: 'Morgen-Check' };

/**
 * Serien (rückwirkend aus deinen Daten): „Im Ziel“ (Strain im Zielbereich oder empfohlener Ruhetag eingehalten),
 * „Pünktlich im Bett“ (±30 Min. um die geplante Schlafenszeit) und „Morgen-Check“ (ausgefüllt). Pausierte Tage
 * (krank, unterwegs, Urlaub) und Tage ohne Messung frieren die Serie ein, statt sie zu reißen. Heute zählt, sobald
 * es geschafft ist; offen reißt es nichts. Ohne Tagebuch (``journal`` null) keine Morgen-Check-Serie.
 * Ergebnis: { target, bed, check, paused, best } – je Serie { key, label, n, today: 'hit'|'open'|'miss'|'paused' }.
 */
export function streaks(model, i = model.days.length - 1, { journal = null, pauses = [], conf = null } = {}) {
  const days = model.days;
  const paused = pausedDays(model, { pauses, journal, conf });
  const plans = new Map();
  const planBed = (k) => {
    if (!plans.has(k)) plans.set(k, bedtimePlan(model, k).bed);
    return plans.get(k);
  };
  const TOL = 0.5; // wie der Abendbericht: knapp drüber zählt noch
  const inTarget = (k, today) => {
    const d = days[k];
    if (!d.target || !isNum(d.strain)) return null;
    // Ruhetag empfohlen (Warnsignale, Infekt-Stufe „hoch“): eingehalten, solange der Strain nicht übers Ziel geht
    if (d.alarm || (d.ill?.level ?? 0) >= 3) return d.strain > d.target.high + TOL ? false : today ? null : true;
    if (d.strain > d.target.high + TOL) return false;
    if (d.strain >= d.target.low) return true;
    return today ? null : false;
  };
  const onTime = (k) => {
    const bed = days[k].sleep?.bed;
    if (k < 1 || !isNum(bed)) return null;
    return Math.abs(bed - planBed(k - 1)) <= 30;
  };
  const checked = (k, today) => (journal?.[addDays(days[k].date, -1)]?._done ? true : today ? null : false);
  const run = (key, fn) => {
    let n = 0;
    let today = 'open';
    for (let k = i; k >= 0 && i - k < STREAK_MAX; k--) {
      const isToday = k === i;
      if (paused.has(days[k].date)) {
        if (isToday) today = 'paused';
        continue;
      }
      const r = fn(k, isToday);
      if (isToday) today = r === true ? 'hit' : r === false ? 'miss' : 'open';
      if (r === false) break;
      if (r === true) n++;
    }
    return { key, label: STREAK_LABELS[key], n, today };
  };
  const target = run('target', inTarget);
  const bed = run('bed', onTime);
  const check = journal ? run('check', checked) : null;
  const all = [target, bed, check].filter(Boolean);
  return { target, bed, check, paused: paused.has(days[i].date), best: all.reduce((a, b) => (b.n > a.n ? b : a), all[0]) };
}

/**
 * Neue Meilensteine (7, 30, 100 Tage) gegenüber dem, was schon gefeiert wurde (``seen``: { Serie: Meilenstein }).
 * Reißt eine Serie, sinkt der Merker – beim nächsten Mal gibt es den Meilenstein wieder.
 * Ergebnis: { hits: [{ key, label, m }], seen }.
 */
export function streakMilestones(st, seen = {}) {
  const hits = [];
  const next = {};
  for (const s of [st?.target, st?.bed, st?.check]) {
    if (!s) continue;
    const reached = STREAK_MILESTONES.filter((m) => s.n >= m).pop() || 0;
    const before = isNum(seen?.[s.key]) ? seen[s.key] : 0;
    if (reached > before) hits.push({ key: s.key, label: s.label, m: reached });
    next[s.key] = reached;
  }
  return { hits, seen: next };
}

/** Standard-Wochenziele. Wochenende (Sa–So) mit eigenen Werten: sleepHWe/stepsWe (null = wie Mo–Fr). */
export const GOAL_DEFAULTS = { train: 4, sleepH: 7.5, sleepHWe: null, steps: 8000, stepsWe: null, z2: 0, kraft: 0, bed: false, alc: null, caf: false };
/** Vorlagen für die Wochenziele. */
export const GOAL_TEMPLATES = {
  fit: { label: 'Fitter werden', text: '4 Trainingstage, 150 Min. Zone 2, 60 Min. Kraft', goals: { train: 4, sleepH: 7.5, sleepHWe: 8, steps: 8000, stepsWe: 8000, z2: 150, kraft: 60, bed: false, alc: null, caf: false } },
  erholung: { label: 'Mehr Erholung', text: 'Mehr Schlaf, feste Bettzeit, kaum Alkohol, kein Kaffee nach 14 Uhr', goals: { train: 3, sleepH: 8, sleepHWe: 8.5, steps: 7000, stepsWe: 7000, z2: 0, kraft: 0, bed: true, alc: 1, caf: true } },
  abnehmen: { label: 'Abnehmen', text: 'Viel Bewegung, Kraft gegen Muskelverlust, wenig Alkohol', goals: { train: 4, sleepH: 7.5, sleepHWe: 8, steps: 10000, stepsWe: 8000, z2: 180, kraft: 90, bed: false, alc: 1, caf: false } },
};
const numIn = (v, lo, hi) => (isNum(Number(v)) && v !== '' && v !== null && Number(v) >= lo && Number(v) <= hi ? Number(v) : null);

/** Gespeicherte Wochenziele prüfen und ergänzen (auch das alte Format { train, sleepH, steps }). */
export function normGoals(raw = {}) {
  const x = isObj(raw) ? raw : {};
  const g = { ...GOAL_DEFAULTS };
  g.train = numIn(x.train, 0, 7) ?? g.train;
  g.sleepH = numIn(x.sleepH, 4, 12) ?? g.sleepH;
  g.sleepHWe = numIn(x.sleepHWe, 4, 12);
  g.steps = numIn(x.steps, 500, 50000) ?? g.steps;
  g.stepsWe = numIn(x.stepsWe, 500, 50000);
  g.z2 = numIn(x.z2, 0, 1500) ?? 0;
  g.kraft = numIn(x.kraft, 0, 1500) ?? 0;
  g.bed = x.bed === true;
  g.alc = numIn(x.alc, 0, 7);
  g.caf = x.caf === true;
  if (GOAL_TEMPLATES[x.tpl]) g.tpl = x.tpl;
  return g;
}

const isWeekendDay = (iso) => [0, 6].includes(weekday(iso));
const fmtH = (h) => String(Math.round(h * 100) / 100).replace('.', ',');
const fmtK = (n) => (n >= 1000 ? `${String(Math.round(n / 100) / 10).replace('.', ',')}k` : String(Math.round(n)));

/** Minuten in Zone 2 an einem Tag: aus dem Tagespuls, ohne ihn aus den Einheiten. */
function zone2Min(d, S) {
  if (Array.isArray(d.zoneMin)) return d.zoneMin[1] || 0;
  return (d.acts || []).reduce((t, a) => t + (actZones(a, d, S)?.zones?.[1]?.min || 0), 0);
}
const strengthMin = (d) => (d.acts || []).filter((a) => Sp.activityKind(a) === 'gym').reduce((t, a) => t + (a.dur || 0) / 60, 0);
const trainingDay = (d) => (d.acts || []).some((a) => (a.dur || 0) >= 600) || (d.strain ?? 0) >= 12;

/**
 * Wochenziele (Mo–So um Tag ``i``) mit „bis heute fällig“: Tagesziele (Schlaf, Schritte, Schlafenszeit, kein Kaffee
 * nach 14 Uhr) zählen nur Tage, die schon entschieden sind – vergangene, heute erst, wenn es geschafft ist (Schlaf
 * und Bettzeit: sobald die Nacht da ist; Kaffee: erst, wenn es schiefging). Wochenziele (Trainingstage, Zone-2- und
 * Kraftminuten) anteilig bis heute. Pausierte Tage (krank, unterwegs, Urlaub) zählen nicht und kürzen die Wochenziele.
 * ``journal`` null: Verhaltensziele aus dem Tagebuch fehlen (Ausnahme Alkohol über ``conf`` aus den Daten).
 * Ergebnis: { goals, start, days, paused, pausedToday, allPaused, items: [{ key, label, kind, done, due, goal, … }], met, of }.
 */
export function weekGoals(model, i, goals = {}, { journal = null, pauses = [], conf = null } = {}) {
  const g = normGoals(goals);
  const days = model.days;
  const last = days[i];
  const back = (weekday(last.date) + 6) % 7;
  const start = addDays(last.date, -back);
  const dates = Array.from({ length: 7 }, (_, k) => addDays(start, k));
  const paused = pausedDays(model, { pauses, journal, conf });
  const elapsed = dates.slice(0, back + 1);
  const active = elapsed.filter((dt) => !paused.has(dt));
  const weekActive = dates.filter((dt) => !paused.has(dt)).length;
  const dayOf = (dt) => (model.index?.[dt] != null ? days[model.index[dt]] : null);
  const today = last.date;
  const share = (n) => (weekActive ? (n * weekActive) / 7 : 0);
  const items = [];
  // Wochenziel: anteilig bis heute (am Mittwoch 3 von 7 Tagen)
  const weekly = (key, label, unit, perWeek, value, sub) => {
    if (!(perWeek > 0)) return;
    const step = unit === 'Min.' ? 5 : 1; // Minuten auf 5 gerundet
    const rnd = (v) => Math.round(v / step) * step;
    const goal = rnd(share(perWeek));
    const due = weekActive ? Math.min(goal, rnd((goal * active.length) / weekActive)) : 0;
    const done = Math.round(elapsed.reduce((t, dt) => t + (dayOf(dt) ? value(dayOf(dt)) : 0), 0));
    items.push({ key, label, kind: 'week', unit, done, due, goal, sub, ok: done >= due, reached: done >= goal });
  };
  // Tagesziel: ``hit(d, dt)`` → true/false; ``known(d, dt, hit)`` → zählt heute schon?
  const daily = (key, label, sub, hit, todayKnown) => {
    let done = 0;
    let due = 0;
    for (const dt of active) {
      const d = dayOf(dt);
      const h = d ? hit(d, dt) : false;
      if (dt === today && !todayKnown(d, h)) continue;
      due++;
      if (h) done++;
    }
    items.push({ key, label, kind: 'days', unit: 'Tage', done, due, goal: weekActive, sub, ok: done >= due, reached: done >= weekActive });
  };
  weekly('train', 'Training', 'Tage', g.train, (d) => (trainingDay(d) ? 1 : 0), `${g.train} Tage pro Woche`);
  const sleepGoal = (dt) => (isWeekendDay(dt) && g.sleepHWe != null ? g.sleepHWe : g.sleepH);
  const stepGoal = (dt) => (isWeekendDay(dt) && g.stepsWe != null ? g.stepsWe : g.steps);
  const we = (a, b, f) => (b != null && b !== a ? `${f(a)} Mo–Fr · ${f(b)} Sa–So` : f(a));
  daily('sleep', 'Schlaf', `Nächte ≥ ${we(g.sleepH, g.sleepHWe, (h) => `${fmtH(h)} Std.`)}`, (d, dt) => isNum(d.sleepMin) && d.sleepMin >= sleepGoal(dt) * 60, (d) => !!d?.sleep);
  daily('steps', 'Schritte', `Tage ≥ ${we(g.steps, g.stepsWe, fmtK)}`, (d, dt) => (d.stats?.steps ?? 0) >= stepGoal(dt), (d, h) => h);
  weekly('z2', 'Zone 2', 'Min.', g.z2, (d) => zone2Min(d, model.settings), `${g.z2} Min. pro Woche`);
  weekly('kraft', 'Kraft', 'Min.', g.kraft, strengthMin, `${g.kraft} Min. pro Woche`);
  if (g.bed) {
    const plans = new Map();
    const planBed = (k) => (plans.has(k) ? plans.get(k) : plans.set(k, bedtimePlan(model, k).bed).get(k));
    daily('bed', 'Bettzeit', '±30 Min. um deinen Plan', (d) => d.i >= 1 && isNum(d.sleep?.bed) && Math.abs(d.sleep.bed - planBed(d.i - 1)) <= 30, (d) => isNum(d?.sleep?.bed));
  }
  const confAlc = (dt) => (conf?.[dt]?.a || 0) > 0;
  const alcKnown = journal != null || isObj(conf);
  if (g.alc != null && alcKnown) {
    const done = elapsed.filter((dt) => (journal ? behaved(journal[dt], 'alkohol') : confAlc(dt))).length;
    items.push({ key: 'alc', label: 'Alkohol', kind: 'max', unit: 'Abende', done, due: g.alc, goal: g.alc, sub: `höchstens ${g.alc}× pro Woche`, ok: done <= g.alc, reached: done <= g.alc });
  }
  if (g.caf && journal) daily('caf', 'Kein Kaffee', 'nach 14 Uhr', (d, dt) => !behaved(journal[dt], 'koffein'), (d, h) => !h);
  const by = Object.fromEntries(items.map((x) => [x.key, x]));
  const counted = items.filter((x) => x.kind === 'max' || x.due > 0);
  return {
    goals: g,
    start,
    days: elapsed.length,
    paused: elapsed.length - active.length,
    pausedToday: paused.has(today),
    allPaused: !active.length,
    items,
    met: counted.filter((x) => x.ok).length,
    of: counted.length,
    // wie bisher: train/sleep/steps
    train: by.train || { done: 0, goal: 0, due: 0 },
    sleep: by.sleep,
    steps: by.steps,
  };
}

/** Zielbilanz als Satz (Sonntags-Push, Coach): „Wochenziele: 3 von 4 geschafft – Schlaf 5/7, …“. Leer ohne Ziele. */
export function goalBalance(wg) {
  if (!wg) return '';
  if (wg.allPaused) return 'Wochenziele pausiert – erst gesund werden bzw. ankommen.';
  const list = wg.items.filter((x) => x.kind === 'max' || x.due > 0);
  if (!list.length) return '';
  // Wochensummen zählen gegen das Wochenziel (sonntags ist anteilig = ganz), Tagesziele gegen das Fällige
  const shown = (x) => (x.kind === 'week' ? [x.goal, x.reached] : x.kind === 'max' ? [x.goal, x.ok] : [x.due, x.ok]);
  const met = list.filter((x) => shown(x)[1]).length;
  return `Wochenziele: ${met} von ${list.length} geschafft (${list.map((x) => `${x.label} ${x.done}/${shown(x)[0]}${shown(x)[1] ? ' ✓' : ''}`).join(', ')}).`;
}

/** Vorschlag aus dem stärksten Hebel (P22): { label, v (Effekt in %), what (HRV/Recovery) } – leer ohne Hebel. */
export function leverTip(lv) {
  if (!lv || typeof lv.label !== 'string' || !isNum(lv.v) || Math.round(lv.v) === 0) return '';
  const label = lv.label.slice(0, 40);
  const what = lv.what === 'Recovery' ? 'Recovery' : 'HRV';
  const pct = Math.abs(Math.round(lv.v));
  return lv.v < 0
    ? `Dein stärkster Hebel: ${label} – danach ist deine ${what} im Schnitt ${pct} % tiefer. Nächste Woche an 1–2 Abenden mehr darauf verzichten.`
    : `Dein stärkster Hebel: ${label} – danach ist deine ${what} im Schnitt ${pct} % höher. Plane es nächste Woche 2–3-mal ein.`;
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
 * Tagesziele für Energie, Makros und Getränke – aus Alltagsbasis (Garmin-Messung ohne Training), Trainings-kcal
 * (Puls, Keytel 2005 aus den Pulszonen bzw. der geplanten Einheit) und Ziel.
 * Grundlagen: Mifflin-St-Jeor (Grundumsatz), ISSN/ACSM (Eiweiß 1,4–2,2 g/kg, Kohlenhydrate 3–8 g/kg je
 * nach Belastung), DGE (Ballaststoffe, Wasser ~35 ml/kg), letzter Kaffee so, dass beim Einschlafen höchstens 30 mg
 * Restkoffein übrig sind (Halbwertszeit 5 Std., einfluss.js).
 */
export function nutritionPlan(model, i, profile = {}, journal = {}, { partial = i === model.days.length - 1, nowMin = null } = {}) {
  const d = model.days[i];
  const S = model.settings;
  const kg = Number(profile.weight) || model.profile?.weight || null;
  const cm = Number(profile.height) || model.profile?.height || null;
  if (!isNum(kg) || kg < 30) return { missing: 'weight' };
  const goal = GOALS[profile.goal] ? profile.goal : 'gesund';
  const bmr = 10 * kg + 6.25 * (cm || (S.sex === 'female' ? 165 : 178)) - 5 * S.age + (S.sex === 'female' ? -161 : 5);
  const refKg = cm && kg / (cm / 100) ** 2 > 27 ? Math.round(25 * (cm / 100) ** 2) : kg; // Bezugsgewicht bei Übergewicht

  // Verbrauch = Alltag + Training. Alltag: Garmins gemessener Gesamtverbrauch ohne das Training (Median der letzten
  // 14 Tage) – so zählt Training nicht doppelt. Training: Puls rechnet selbst aus den Pulsminuten (Keytel 2005).
  const person = { kg, age: S.age, sex: S.sex, bmr };
  const load = (x) => trainingLoad(x, S, person);
  const alltagOf = (x) => (isNum(x.stats?.kcal) && x.stats.kcal > bmr ? Math.max(bmr * 1.15, x.stats.kcal - load(x).kcal) : null);
  const past = model.days.slice(Math.max(0, i - 14), i).map(alltagOf).filter(isNum);
  const base = past.length >= 4 ? median(past) : bmr * 1.45;
  const strains = model.days.slice(Math.max(0, i - 28), i).map((x) => x.strain).filter(isNum);
  const avgStrain = strains.length ? mean(strains) : 10;
  const target = d.target ? (d.target.low + d.target.high) / 2 : avgStrain;
  const late = isNum(nowMin) && nowMin >= 20 * 60; // ab 20 Uhr plant Puls keine Einheit mehr – es zählt, was war
  const strainBasis = partial && !late ? Math.max(target, d.strain ?? 0) : d.strain ?? target;
  const done = load(d);
  // Heute: was bis zum Ziel-Strain noch fehlt, als Zone-2-Einheit (65 % Herzfrequenzreserve) gerechnet – ohne den
  // Teil, den dein Alltag ohnehin bringt (typischer Alltags-TRIMP der letzten 14 Tage). Ab 20 Uhr (nowMin) keine Einheit mehr.
  const z2hr = (d.rhrRef ?? 60) + 0.65 * (S.maxHr - (d.rhrRef ?? 60));
  const typEveryday = median(model.days.slice(Math.max(0, i - 14), i).map((x) => load(x).everyday).filter(isNum)) ?? 0;
  const soFar = done.trimp + Math.max(done.everyday ?? 0, typEveryday);
  const gap = partial && !late ? Math.max(0, trimpFromStrain(strainBasis) - soFar) : 0;
  const planMinKcal = gap > 0 ? gap / trimpWeight(0.65, S.sex) : 0;
  const planned = { min: Math.round(planMinKcal), kcal: Math.round(planMinKcal * netKcalMin(z2hr, person)), sweat: (planMinKcal / 60) * SWEAT_L_H[1] };
  const own = partial ? null : alltagOf(d); // vorbei: der gemessene Tag selbst
  const alltag = own ?? base;
  const alltagMeasured = own != null || past.length >= 4;
  const trainKcal = done.kcal + planned.kcal;
  let burn = alltag + trainKcal;
  if (partial && isNum(d.stats?.kcal)) burn = Math.max(burn, d.stats.kcal); // Garmin misst heute schon mehr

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
  const planMin = partial && !late && coach?.remaining && !coach.remaining.done ? coach.remaining.z2 : 0; // ab 20 Uhr nichts mehr geplant
  const trainMin = Math.round(doneMin + planMin);
  // Getränkeziel (ohne Wasser im Essen): 35 ml/kg − Essen − Oxidationswasser + Schweiß aus Zonen und Plan
  const sweat = Math.round((done.sweat + planned.sweat) * 100) / 100;
  const drink = { kg, burn: Math.round(burn), sweat };
  const water = drinkTarget(drink);

  const plan = i === model.days.length - 1 ? bedtimePlan(model, i) : null;
  const bed = plan?.options[1].bed ?? null; // „Gut“-Zeit: realistisch spätestes Zubettgehen
  // Letzter Kaffee: höchstens 30 mg Restkoffein beim Einschlafen (Halbwertszeit 5 Std., deine übliche Dosis)
  const cafDose = bed != null ? (influenceFit(model, journal).caffeine?.dose ?? CAF.cup) : CAF.cup;
  const caffeineCut = bed != null ? fmtClock(Math.floor(caffeineUntil(bed, cafDose) / 15) * 15) : null;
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
  const r10 = (v) => (Math.round(v / 10) * 10).toLocaleString('de-DE');
  // Training unter Zone 1 (z. B. Kraft mit niedrigem Puls): keine Extra-kcal – Keytel gilt dort nicht
  const trainText = trainKcal >= 10 ? ` + Training ${r10(trainKcal)} kcal (von Puls aus deinen Pulszonen${planned.kcal >= 10 ? `, davon ${r10(planned.kcal)} kcal für die geplante Einheit bis Strain ${strainBasis.toFixed(1).replace('.', ',')}` : ''})` : d.acts?.length ? ' + Training ohne Extra-kcal (Puls unter Zone 1)' : ' + kein Training';
  const more = burn > alltag + trainKcal + 5 ? ' – Garmin misst heute schon mehr' : '';
  const basis = `Verbrauch ca. ${r10(burn)} kcal = Alltagsbasis ${r10(alltag)} kcal (${alltagMeasured ? 'Garmin-Messung ohne Training' : 'geschätzt, noch zu wenig Garmin-Tage'})${trainText}${more}; ${strainWord}. Ziel „${GOALS[goal]}“: ${adjust ? `${adjust > 0 ? '+' : '−'}${Math.round(Math.abs(adjust) * 100)} %` : 'ausgeglichen'}. Eiweiß ${(protein / refKg).toFixed(1).replace('.', ',')} g/kg, Kohlenhydrate ${(carbs / refKg).toFixed(1).replace('.', ',')} g/kg${refKg !== kg ? ` (bezogen auf ${refKg} kg Normalgewicht)` : ''}.`;

  return { kcal, protein, carbs, fat, water, drink, sweat, fiber: 30, burn: Math.round(burn), base: Math.round(base), alltag: Math.round(alltag), trainKcal, trainDoneKcal: done.kcal, trainPlanKcal: planned.kcal, bmr: Math.round(bmr), goal, goalLabel: GOALS[goal], strainBasis, strainWord, trainMin, perMeal, caffeineCut, cafDose, bedMin: bed != null ? 1440 + bed : null, lastMeal, tips, basis, kg, refKg };
}

// ---------------------------------------------------------------- Gesundheits-Check (Trends wie beim Arzt)

/**
 * Letzte 7 Tage gegen deine eigene Basis (die bis zu 60 Tage davor) – plus Hinweise, wann ein Arzt draufschauen sollte.
 * Schwellen orientieren sich an üblichen Faustregeln aus Sportmedizin und Schlafmedizin; keine Diagnose.
 */
export function healthTrends(model, i = model.days.length - 1, profile = {}) {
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

  // Cardio-Fitness (von Puls geschätzt) gegen den Median für Alter und Geschlecht
  const fit = vo2maxEstimate(model, i, profile, { trend: false });
  if (fit?.value != null) {
    items.push({ key: 'vo2', label: fit.rough ? 'Cardio-Fitness (grob)' : 'Cardio-Fitness', unit: 'ml/kg/min', value: fit.value, base: fit.norm, delta: r1(fit.value - fit.norm), status: fit.level.pct >= 60 ? 'good' : fit.level.pct < 20 ? 'watch' : 'ok', rough: fit.rough, text: `Stärkster einzelner Faktor für ein langes Leben: je 3,5 ml/kg/min mehr etwa 13 % weniger Sterberisiko. Typisch für dein Alter: ${de(fit.norm)}. ${fit.rough ? 'Grobe Schätzung ohne passende Einheiten.' : `Spanne ${de(fit.lo)}–${de(fit.hi)}.`}` });
  }

  const order = { arzt: 0, beobachten: 1, info: 2 };
  flags.sort((a, b) => order[a.level] - order[b.level]);
  const verdict = flags.some((f) => f.level === 'arzt') ? 'arzt' : flags.length ? 'beobachten' : 'gut';
  return { ready, items, flags, verdict };
}

// ---------------------------------------------------------------- Kontext für den KI-Coach

const fmtN = (v, digits = 0) => (isNum(v) ? (digits ? v.toFixed(digits).replace('.', ',') : String(Math.round(v))) : '–');

/** Trainingslast in einer Zeile für den Coach (nur Training, ohne Alltag). */
export function loadLine(d) {
  const parts = [];
  if (d.load) {
    const t = loadTier(d.load.ratio);
    parts.push(`Verhältnis akut/chronisch ${fmtN(d.load.ratio, 2)} (EWMA, akut von gestern gegen chronisch von vor 7 Tagen) → ${t.label}; Stufen: unter 0,8 Erholen, bis 1,0 Erhalten, bis 1,3 Aufbauen, darüber Überlastung – ein grober Hinweis, keine Verletzungsvorhersage`);
  } else parts.push('Verhältnis akut/chronisch: noch zu wenig Daten (ab 4 Wochen)');
  if (d.pmc) parts.push(`Fitness ${fmtN(d.pmc.ctl)}, Ermüdung ${fmtN(d.pmc.atl)}, Form ${signed(d.pmc.tsb)} (TRIMP am Tag, 42 bzw. 7 Tage)`);
  if (d.mono && isNum(d.mono.value)) parts.push(`Monotonie ${fmtN(d.mono.value, 1)}, Wochenbelastung ${fmtN(d.mono.foster)}${isNum(d.mono.p90) ? ` (persönliche Schwelle ${fmtN(d.mono.p90)}${d.mono.high ? ', darüber' : ''})` : ''}`);
  if (isNum(d.trainTrimp)) parts.push(`Training heute bisher ${fmtN(d.trainTrimp)} TRIMP${isNum(d.trainLoad) && Math.round(d.trainLoad) !== Math.round(d.trainTrimp) ? ` (als Last ${fmtN(d.trainLoad)}: Gym zählt mit max(Puls-TRIMP, Anstrengung × Minuten × Eichung))` : ''}, Alltag ${fmtN(d.lifeTrimp)} TRIMP`);
  if (d.rpeDrift) parts.push(`die letzten ${d.rpeDrift.n} Einheiten fühlten sich härter an, als der Puls zeigt (Ø ${signed(d.rpeDrift.delta, 1)} Punkte Anstrengung gegenüber sonst)`);
  return `Trainingslast (nur Training): ${parts.join('; ')}.`;
}

/** Cardio-Fitness in einer Zeile für den Coach (Puls' eigene Schätzung – Garmins VO₂max zählt nicht). */
export function cardioLine(model, i, profile = {}) {
  const f = vo2maxEstimate(model, i, profile);
  if (!f) return '';
  const head = 'Cardio-Fitness (VO₂max, von Puls geschätzt)';
  if (f.value == null) {
    if (f.needWeight) return `${head}: Gewicht fehlt – mit Gewicht (Einstellungen → Über dich) schätzt Puls sie aus den Fahrten mit Leistungsmesser.`;
    return `${head}: noch keine Schätzung (braucht gleichmäßige Fahrten mit Leistungsmesser, Läufe oder zügige Touren mit GPS ab 20 Min., sonst Taille im Profil oder einen gemessenen Max-Puls).`;
  }
  const src = vo2SourceText(f);
  const tr = f.trend ? `; Trend ${f.trend.days} Tage ${signed(f.trend.delta, 1)}` : '';
  // Fahrten mit Leistung da, aber kein Gewicht: nur die grobe Schätzung – zum Eintragen auffordern
  const kg = f.needWeight ? ' Gewicht fehlt – mit Gewicht (Einstellungen → Über dich) schätzt Puls sie genauer aus den Fahrten mit Leistungsmesser.' : '';
  return `${head}: ${fmtN(f.value, 1)} ml/kg/min (Spanne ${fmtN(f.lo, 1)}–${fmtN(f.hi, 1)}${f.rough ? ', grobe Schätzung' : ''}; aus ${src}), Stufe „${f.level.label}“ (≈ ${f.level.pct}. Perzentil, typisch für Alter und Geschlecht ${fmtN(f.norm, 1)}), Fitness-Alter ${f.fitAge}; +1 ml/kg/min ≈ ${fmtN(f.perMl, 1)} Jahre jünger im Puls-Alter${tr}.${kg}`;
}

/** Kompakte Text-Zusammenfassung aller Daten für den Coach (ohne Rohdaten). */
export function coachContext(model, journal = {}, i = model.days.length - 1, profile = {}, training = '', { nowMin = null, split = null } = {}) {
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
    waistCm(profile) ? `Taille ${waistCm(profile)} cm` : null,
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
    const pts = (c) => `${signed(c.pts ?? 0)} Punkte`;
    L(`Recovery ${d.recovery} % ± ${d.recUnc ?? '–'} (${{ green: 'grün', yellow: 'gelb', red: 'rot' }[d.zone]})${d.recMethod !== 'kalman' ? ' – Puls lernt noch (bisheriger, einfacher Rechenweg)' : ''}; Bestandteile als Abstand zu einem ganz normalen Tag (${fmtN(recNeutral())} %):`);
    for (const c of d.comps) {
      if (c.key === 'hrv') L(`- HRV ${fmtN(c.value)} ms${isNum(c.level) ? `, gefiltertes Niveau ${fmtN(c.level)} ms` : ''}, normal ${fmtN(c.ref)} ms (${signed(100 * ((c.level ?? c.value) / c.ref - 1))} %), ${pts(c)}.`);
      if (c.key === 'rhr') L(`- Ruhepuls ${fmtN(c.value)} bpm, normal ${fmtN(c.ref, 1)} bpm, ${pts(c)}.`);
      if (c.key === 'sleep') L(`- Schlaf ${fmtDur(c.value)} von ${fmtDur(c.ref)} Std. Bedarf (${fmtN(d.perf)} %), ${pts(c)}.`);
      if (c.key === 'calm') L(`- Erholungs-Index: Puls-Tief nach ${fmtN(100 * c.value)} % der Nacht, sonst ${fmtN(100 * c.ref)} %, ${pts(c)}.`);
    }
    if (isNum(d.hrv) && !d.comps.some((c) => c.key === 'hrv')) L(`- HRV ${fmtN(d.hrv)} ms zählt noch nicht: Puls lernt die eigene Basis (${d.base.hrvDays} von 5 Nächten).`);
    if (d.hrvAcute) L('- HRV heute deutlich unter dem erwarteten Niveau (akuter Einbruch, z. B. Alkohol oder Infekt-Beginn).');
    for (const p of d.penalties) L(`- Abzug ${p.key === 'resp' ? 'Atemfrequenz' : 'Hauttemperatur'}: −${fmtN(p.points)} Punkte (${signed(p.delta, 1)}).`);
    if (d.alarm) L(`- WARNSIGNALE aktiv (Infekt-Modell und Last): ${Object.entries(d.flags).filter(([, v]) => v).map(([k]) => k).join(', ')}.`);
    L(`Ziel-Strain heute ${fmtN(d.target.low, 1)}–${fmtN(d.target.high, 1)}${isNum(d.target.trimp) ? ` (Training ≈ ${Math.round(d.target.trimp * (d.target.share ?? 1))} TRIMP über dem Alltag${(d.target.share ?? 1) < 0.99 ? `, als Trainingslast mit Anstrengung ≈ ${d.target.trimp}` : ''})` : ''}${d.target.notes.length ? ` – Anpassung: ${d.target.notes.join(', ')}` : ''}. Grund: ${d.target.why}`);
  } else {
    L('Recovery: noch keine Schlafdaten für heute.');
  }
  const effort = (a) => (isNum(a.rpe) ? `, Anstrengung ${a.rpe}/10 (eigene Angabe)` : isNum(a.rpeEst) ? `, Anstrengung geschätzt ${fmtN(a.rpeEst, 1)}/10` : '');
  L(`Strain bisher ${fmtN(d.strain, 1)} von 21${d.acts.length ? `; Aktivitäten (Sportart laut Garmin): ${d.acts.map((a) => `${Sp.sportLine(a)}, ${a.start} ${Math.round(a.dur / 60)} Min. Ø${a.avgHr || '–'} bpm (Strain ${fmtN(a.strain, 1)}${effort(a)})`).join('; ')}` : ''}.`);
  // Gefühl am Morgen (Morgen-Check, nur auf dem Gerät)
  const am = journal?.[d.date]?._feel;
  if (am && typeof am === 'object') {
    const sore = isNum(am.sore) && am.sore >= 2 ? `Muskelkater ${am.sore}/5${Array.isArray(am.where) && am.where.length ? ` (${am.where.map((w) => SORE_LABELS[w] || w).join(', ')})` : ''}` : isNum(am.sore) ? 'kein Muskelkater' : null;
    const parts = [isNum(am.energy) ? `Energie ${am.energy}/5` : null, sore, isNum(am.mood) ? `Stimmung ${am.mood}/5` : null].filter(Boolean);
    if (parts.length) L(`Gefühl heute Morgen (eigene Angabe): ${parts.join(', ')}.`);
  }
  // Rückblick der Einheiten von heute und gestern (Vergleich, Rekorde, Effizienz, Nacht danach)
  const recaps = [];
  for (let k = Math.max(0, i - 1); k <= i; k++)
    for (const a of model.days[k].acts || []) {
      try {
        recaps.push(Sp.recapText(Sp.workoutRecap(model, a, { split })));
      } catch {
        // ohne Rückblick dieser Einheit – der übrige Kontext bleibt
      }
    }
  if (recaps.some(Boolean)) L(`Einheiten im Vergleich (von Puls berechnet): ${recaps.filter(Boolean).slice(-3).join(' | ')}`);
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
    const nh = d.nightHr;
    if (nh) L(`Puls in der Nacht: Tief ${nh.lo} bpm${nh.clock != null ? ` um ${fmtClock(nh.clock)}` : ''} (nach ${fmtN(100 * nh.at)} % der Nacht${nh.base != null ? `, sonst ${fmtN(100 * nh.base)} %` : ''})${isNum(nh.avg) ? `, Ø ${nh.avg} bpm` : ''}${isNum(nh.hrvDeep) ? `; HRV im Tiefschlaf ${nh.hrvDeep} ms` : ''}${isNum(nh.restless) ? `; ${nh.restless} unruhige Momente` : ''}.`);
  }
  const dst = d.stats || {};
  const extra = [isNum(dst.sit) ? `Sitzzeit ${fmtDur(dst.sit)} Std.` : null, isNum(dst.spo2Lo) ? `tiefste SpO₂ des Tages ${dst.spo2Lo} %` : null, isNum(dst.hrAlerts) && dst.hrAlerts > 0 ? `${dst.hrAlerts}× Puls-Alarm der Uhr (ungewöhnlicher Puls in Ruhe)` : null].filter(Boolean);
  if (extra.length) L(`Tageswerte: ${extra.join(', ')}.`);
  const br = breathing(model, i);
  if (br) L(`Atmung nachts (30 Nächte, am Handgelenk gemessen): ${br.label}${isNum(br.resp.base) ? `, normal ${fmtN(br.resp.base, 1)}/Min.` : ''}${br.spo2 ? `, SpO₂-Abfälle in ${br.spo2.flagged} von ${br.nSpo2} Nächten` : ''}${br.reasons.length ? ` – ${br.reasons.join(' ')}` : ''}`.replace(/\.?$/, '.'));
  const ch = chronotype(model.days, i);
  if (ch.ready) L(`Chronotyp: ${ch.label} (Schlafmitte an freien Tagen ${fmtClock(ch.msfSc)}, korrigiert um Nachholschlaf; an Arbeitstagen ${fmtClock(ch.msw)}), sozialer Jetlag ${fmtDur(ch.jetlag)} Std.${ch.jetlag >= 60 ? ' – ab 1 Std. ein Hinweis.' : ''}`);
  const v = vitals(model, i);
  L(`Körper-Check: ${v.items.map((x) => `${x.label} ${x.digits ? fmtN(x.value, 1) : fmtN(x.value)} ${x.unit} (${x.status})`).join(', ')}.`);
  const bl = bodyLine(bodyValues(model, i, { journal }));
  if (bl) L(`Körperwerte: ${bl}`);
  L(loadLine(d));
  const hs = d.hrvStatus;
  if (hs?.state) {
    const cv = isNum(hs.cv) ? `; Schwankung CV7 ${fmtN(hs.cv, 1)} %${hs.cvBand ? ` (normal ${fmtN(hs.cvBand[0], 1)}–${fmtN(hs.cvBand[1], 1)} %${hs.cvHigh ? ', deutlich erhöht' : ''})` : ''}` : '';
    L(`HRV-Status (SWC-Regel): Niveau ${fmtN(hs.level)} ms (Kalman-gefiltert), Normalbereich ${fmtN(hs.swc[0])}–${fmtN(hs.swc[1])} ms → ${{ low: 'unter normal', high: 'über normal', normal: 'normal' }[hs.state]}${cv}; 7-Tage-Schnitt ${fmtN(d.hrv7)} ms.`);
  } else if (d.hrv7) L(`HRV: 7-Tage-Schnitt ${fmtN(d.hrv7)} ms (Normalbereich ab 3 Wochen Daten).`);
  const ins = buildInsights(model, i, journal);
  if (ins.length) L(`Hinweise der App: ${ins.map((x) => `${x.title} (${x.text})`).join(' | ')}`);
  L();
  if (training) {
    L(training);
    L();
  }

  const ht = healthTrends(model, i, profile || {});
  if (ht.items.length) {
    L(`## Gesundheits-Check (letzte 7 Tage gegen die ${ht.ready ? 'bis zu 60 Tage davor' : 'wenigen Tage davor – Basis noch dünn'})`);
    L(ht.items.map((x) => `${x.label} ${x.value}${x.unit ? ` ${x.unit}` : ''}${x.base != null ? ` (${x.key === 'vo2' ? 'typisch für Alter und Geschlecht' : 'Basis'} ${x.base}${x.delta != null ? `, ${signed(x.delta, ['resp', 'sleep', 'vo2'].includes(x.key) ? 1 : 0)}` : ''})` : ''} [${x.status}]`).join('; ') + '.');
    for (const f of ht.flags) L(`- ${f.level.toUpperCase()}: ${f.title} – ${f.text}`);
    L();
  }
  const np = nutritionPlan(model, i, profile || {}, journal, { nowMin }); // ab 20 Uhr ohne geplante Einheit – wie in der App
  if (np.missing) {
    L('## Ernährung: Gewicht fehlt – Puls kann noch keine Zielwerte berechnen (Nutzer kann es unter Einstellungen → Über dich eintragen).');
  } else {
    L(`## Ernährung heute (von Puls berechnet – diese Zahlen verwenden): ${np.kcal} kcal, Eiweiß ${np.protein} g, Kohlenhydrate ${np.carbs} g, Fett ${np.fat} g, Ballaststoffe ${np.fiber} g, Getränke ${fmtN(np.water, 1)} L (ohne Wasser im Essen). ${np.basis}${np.caffeineCut ? ` Koffein bis ${np.caffeineCut}, letzte große Mahlzeit bis ${np.lastMeal}.` : ''} Training heute ca. ${np.trainMin} Min.`);
  }
  L();

  const w = weeklyAssessment(model, model.days.length - 1);
  L(`## Woche: ${w.verdict.label}. ${w.bullets.join(' ')}${w.monthNote ? ` ${w.monthNote.text}` : ''}`);
  const cl = cardioLine(model, model.days.length - 1, profile || {});
  if (cl) L(cl);
  const ha = healthAge(model, model.days.length - 1, profile || {});
  if (ha) L(`Puls-Alter ${fmtN(ha.pulsAge, 1)} (echtes Alter ${ha.age}; Studien-Risiken über die Gompertz-Kurve, gedämpft, je Faktor höchstens ±5 Jahre): ${ha.items.map((x) => `${x.label} ${x.value} ${signed(x.years, 1)} Jahre (Risiko ×${fmtN(x.rr, 2)})`).join(', ')}.`);
  const pace = paceOfAging(model, model.days.length - 1, { profile: profile || {} });
  if (pace) L(`Tempo des Alterns ${fmtN(pace.pace, 1)}x (Theil-Sen über ${pace.days} Tage, Steigung geviertelt: Puls-Alter damals ${fmtN(pace.then, 1)}, jetzt ${fmtN(pace.now, 1)}).`);
  const mon = monthlyAssessment(model);
  if (mon) L(`Monat: ${mon.verdict.label} – Recovery Ø ${fmtN(mon.current.recovery)} % (Vormonat ${fmtN(mon.previous.recovery)} %), HRV Ø ${fmtN(mon.current.hrv)} ms (Vormonat ${fmtN(mon.previous.hrv)}), ${mon.current.training} Trainingstage.`);
  const imp = journalImpacts(model, journal).filter((x) => !x.pending);
  const infl = computeInfluences(model.days, journal);
  const inf = infl.ready ? infl.items : [];
  if (imp.length || inf.length) {
    const tag = (x) => (x.solid ? 'belastbar' : `Tendenz, ${x.ny ?? x.na}/${x.nn ?? x.nb} Tage`);
    const hrvTxt = (x) => (x.main?.key === 'hrv' ? `, HRV ${signed(x.main.value)} % (${signed(x.main.lo)} bis ${signed(x.main.hi)})` : '');
    L(`Einflüsse auf die Nacht danach (Recovery in Prozentpunkten am nächsten Morgen, dazu HRV in % – die HRV entscheidet über „belastbar“; ein gemeinsames Modell, ${ADJUSTED} und gegeneinander; 90-%-Intervall; nur „belastbar“ als Tatsache nennen): ${[...imp.map((x) => `${x.label} ${signed(x.diff)} (${signed(x.lo)} bis ${signed(x.hi)}${hrvTxt(x)}; ${tag(x)})`), ...inf.map((x) => `${x.title} ${signed(x.diff)} (${signed(x.lo)} bis ${signed(x.hi)}${hrvTxt(x)}; ${x.solid ? 'belastbar' : 'Tendenz'})`)].join(', ')}.`);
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
    uncertainty: d.recUnc,
    components: d.comps.map((c) => ({ key: c.key, value: c.value, ...(isNum(c.level) ? { level: Math.round(c.level) } : {}), normal: c.ref, z: isNum(c.z) ? Math.round(c.z * 100) / 100 : null, points: Math.round(c.pts ?? 0), subscore: isNum(c.score) ? Math.round(c.score) : null })),
    penalties: d.penalties.map((p) => ({ key: p.key, points: Math.round(p.points), delta: p.delta })),
    warnings: d.alarm ? d.flags : null,
    strain: d.strain != null ? Math.round(d.strain * 10) / 10 : null,
    target: d.target,
    trainingLoad: d.load ? { ratio: Math.round(d.load.ratio * 100) / 100, tier: loadTier(d.load.ratio).label, acute: Math.round(d.load.acute), chronic: Math.round(d.load.chronic) } : null,
    fitness: d.pmc ? { fitness: Math.round(d.pmc.ctl), fatigue: Math.round(d.pmc.atl), form: Math.round(d.pmc.tsb) } : null,
    trainingTrimp: Math.round(d.trainTrimp ?? 0),
    hrvStatus: d.hrvStatus?.state ? { level: Math.round(d.hrvStatus.level), normal: d.hrvStatus.swc.map(Math.round), state: d.hrvStatus.state, cv7: isNum(d.hrvStatus.cv) ? Math.round(d.hrvStatus.cv * 10) / 10 : null, cvHigh: !!d.hrvStatus.cvHigh } : null,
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
    activities: d.acts.map((a) => ({ name: a.name, sport: Sp.sportLabel(a), type: a.type, start: a.start, minutes: Math.round(a.dur / 60), km: a.dist ? Math.round(a.dist / 100) / 10 : null, avgHr: a.avgHr, maxHr: a.maxHr, strain: Math.round(a.strain * 10) / 10, effort: isNum(a.rpe) ? a.rpe : null, effortEstimated: isNum(a.rpeEst) ? a.rpeEst : null, loadTrimp: isNum(a.trainLoad) ? Math.round(a.trainLoad) : null, facts: Object.fromEntries(Sp.sportFacts(a).map((f) => [f.k, `${f.v}${f.u ? ` ${f.u}` : ''}`])), exercises: Sp.exercises(a) })),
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
      trainingTrimp: Math.round(d.trainTrimp ?? 0),
      loadRatio: d.load ? Math.round(d.load.ratio * 100) / 100 : null,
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

/**
 * Was die Recovery heute gehoben bzw. gebremst hat – stärkster Einfluss zuerst. ``impact`` sind echte Punkte gegenüber
 * einem normalen Tag; unter der kleinsten bedeutsamen Änderung (0,5 × eigene Streuung) gilt ein Wert als normal.
 */
export function recoveryDrivers(d) {
  const out = [];
  const flat = (c, alt) => (isNum(c.z) ? Math.abs(c.z) < RECOVERY.swc : alt);
  // dir = Richtung des Messwerts (Pfeil), good/neutral = Bewertung (Farbe)
  const dirOf = (x, eps) => (!isNum(x) || Math.abs(x) < eps ? 'flat' : x > 0 ? 'up' : 'down');
  for (const c of d.comps || []) {
    const impact = c.pts ?? 0;
    if (c.key === 'hrv') {
      const p = 100 * ((c.level ?? c.value) / c.ref - 1);
      out.push({ key: 'hrv', label: `HRV ${signed(p)} %`, good: impact >= 0, neutral: flat(c, Math.abs(p) < 3), impact, dir: dirOf(p, 0.5) });
    } else if (c.key === 'rhr') {
      const diff = Math.round(c.value - c.ref);
      out.push({ key: 'rhr', label: `Ruhepuls ${signed(diff)} bpm`, good: impact >= 0, neutral: flat(c, Math.abs(diff) <= 1), impact, dir: dirOf(diff, 1) });
    } else if (c.key === 'sleep') {
      const p = isNum(c.value) && c.ref > 0 ? 100 * (c.value / c.ref - 1) : null;
      out.push({ key: 'sleep', label: `Schlaf ${Math.round(d.perf)} %`, good: impact >= 0, neutral: flat(c, d.perf >= 80 && d.perf < 90), impact, dir: dirOf(p, 0.5) });
    } else if (c.key === 'calm') {
      // Pfeil nach oben = Puls kam später zur Ruhe (schlecht), nach unten = früher
      const p = Math.round(100 * (c.value - c.ref));
      out.push({ key: 'calm', label: `Puls-Tief ${p > 0 ? 'später' : p < 0 ? 'früher' : 'wie sonst'}`, good: impact >= 0, neutral: flat(c, Math.abs(p) < 5), impact, dir: dirOf(p, 5) });
    }
  }
  for (const p of d.penalties || []) {
    out.push({ key: p.key, label: p.key === 'resp' ? `Atmung ${signed(p.delta, 1)}` : `Temperatur ${signed(p.delta, 1)} °C`, good: false, impact: -p.points, dir: dirOf(p.delta, 0.05) });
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

// ---------------------------------------------------------------- Anteile und Änderungen der Recovery

/**
 * Echte Anteile der Bestandteile an der Schwankung deiner Recovery (letzte ``span`` Tage bis i): Kovarianz der
 * Punkte je Bestandteil mit der Summe ÷ Varianz der Summe – zusammen 100 %. Atmung und Temperatur zählen als „Körperwerte“.
 * Nur Tage mit dem vollen Rechenweg (nicht während Puls noch lernt) und ohne Infekt-Phasen. Ab 14 Tagen.
 */
export function recoveryShares(model, i = model.days.length - 1, span = 60) {
  const ds = model.days.slice(Math.max(0, i - span + 1), i + 1).filter((d) => d.recMethod === 'kalman' && d.recovery != null && !d.masked);
  if (ds.length < 14) return null;
  const keys = ['hrv', 'rhr', 'sleep', 'calm', 'vitals'];
  const pts = (d, k) => (k === 'vitals' ? d.penalties.reduce((s, p) => s + (p.pts || 0), 0) : d.comps.find((c) => c.key === k)?.pts ?? 0);
  const cols = keys.map((k) => ds.map((d) => pts(d, k)));
  const tot = ds.map((_, j) => cols.reduce((s, c) => s + c[j], 0));
  const mt = mean(tot);
  const vt = tot.reduce((s, v) => s + (v - mt) ** 2, 0);
  if (!(vt > 0)) return null;
  const shares = {};
  keys.forEach((k, j) => {
    const mc = mean(cols[j]);
    shares[k] = cols[j].reduce((s, v, n) => s + (v - mc) * (tot[n] - mt), 0) / vt;
  });
  return { shares, n: ds.length };
}

/**
 * Recovery gegenüber gestern: Änderungen unter der kleinsten bedeutsamen Änderung (SWC = 0,5 × deine Streuung der
 * letzten 30 Tage, mindestens 3 Punkte) heißen „unverändert“.
 */
export function recoveryChange(model, i = model.days.length - 1) {
  const d = model.days[i];
  const y = model.days[i - 1];
  if (d?.recovery == null || y?.recovery == null) return null;
  const last = model.days.slice(Math.max(0, i - 30), i).map((x) => x.recovery).filter(isNum);
  const swc = Math.max(RECOVERY.swcMin, Math.round(RECOVERY.swc * (sd(last) ?? 0)));
  const delta = d.recovery - y.recovery;
  const same = Math.abs(delta) < swc;
  return { delta, swc, same, text: same ? 'unverändert' : `${delta > 0 ? '+' : '−'}${Math.abs(delta)} seit gestern` };
}

// ---------------------------------------------------------------- Atmung in der Nacht

/**
 * Atmung nachts (30 Nächte): Atemfrequenz mit Spanne und – bei Pulsoximetrie im Schlaf – Sauerstoff-Abfälle.
 * Gemessen am Handgelenk, daher bewusst zurückhaltend: eine einzelne Nacht stuft nie hoch, erst wiederholte
 * Auffälligkeiten. SpO₂ einer Nacht auffällig: ≥ 5 Abfälle (≥ 3 %) pro Stunde oder ≥ 10 Min. unter 90 %;
 * deutlich: ≥ 15 pro Stunde oder ≥ 30 Min. (Grenzen wie beim Schlafapnoe-Screening, ODI ≥ 5 / ≥ 15).
 */
export const BREATH = { nights: 30, min: 7, odi: [5, 15], t90: [10, 30], respUp: 2, respHigh: 20, respNights: 3, watch: 4, doctor: 4, slope: 1.5 };
export const BREATH_LEVELS = { ok: 'unauffällig', watch: 'beobachten', doctor: 'ärztlich abklären' };
export const BREATH_HINT = 'Gemessen am Handgelenk: Bewegung, Kälte und ein locker sitzendes Armband können die Werte verfälschen. Kein medizinischer Befund.';

export function breathing(model, i = model.days.length - 1) {
  const days = (model?.days || []).slice(Math.max(0, i - BREATH.nights + 1), i + 1);
  const nights = days
    .filter((d) => d.sleep)
    .map((d) => {
      const sl = d.sleep;
      const odi = isNum(sl.odi) ? sl.odi : null;
      const t90 = isNum(sl.spo2Min90) ? sl.spo2Min90 : null;
      const hasSpo2 = odi != null || t90 != null;
      return {
        date: d.date,
        i: d.i,
        resp: isNum(d.resp) ? d.resp : null,
        lo: isNum(sl.respLo) ? sl.respLo : null,
        hi: isNum(sl.respHi) ? sl.respHi : null,
        spo2Lo: isNum(sl.spo2Lo) ? sl.spo2Lo : null,
        odi,
        t90,
        hasSpo2,
        flag: hasSpo2 && ((odi ?? 0) >= BREATH.odi[0] || (t90 ?? 0) >= BREATH.t90[0]),
        strong: hasSpo2 && ((odi ?? 0) >= BREATH.odi[1] || (t90 ?? 0) >= BREATH.t90[1]),
      };
    });
  const resp = nights.filter((n) => n.resp != null);
  const spo2 = nights.filter((n) => n.hasSpo2);
  if (resp.length < BREATH.min && spo2.length < BREATH.min) return null;

  const reasons = [];
  let level = 'ok';
  const up = (to) => {
    if (to === 'doctor' || (to === 'watch' && level === 'ok')) level = to;
  };
  // Atemfrequenz: letzte 7 Nächte gegen die Nächte davor, Trend über 30 Nächte, dauerhaft hoch
  let base = null;
  let trendPer30 = null;
  if (resp.length >= BREATH.min) {
    const recent = resp.slice(-7);
    const before = resp.slice(0, -7);
    base = median((before.length >= BREATH.min ? before : resp).map((n) => n.resp));
    const high = recent.filter((n) => n.resp - base >= BREATH.respUp);
    if (before.length >= BREATH.min && high.length >= BREATH.respNights) {
      up('watch');
      reasons.push(`In ${high.length} der letzten ${recent.length} Nächte atmest du deutlich schneller als sonst (normal ${de(base)}/Min.) – oft ein Infekt-Zeichen.`);
    }
    if (resp.length >= 14) {
      const ts = theilSen(resp.map((n) => n.i), resp.map((n) => n.resp));
      trendPer30 = ts ? ts.slope * 30 : null;
      if (trendPer30 != null && trendPer30 >= BREATH.slope) {
        up('watch');
        reasons.push(`Deine Atemfrequenz steigt seit Wochen (+${de(trendPer30)}/Min. in 30 Nächten).`);
      }
      const m14 = median(resp.slice(-14).map((n) => n.resp));
      if (m14 > BREATH.respHigh) {
        up('watch');
        reasons.push(`Im Schnitt über ${BREATH.respHigh} Atemzüge pro Minute im Schlaf (${de(m14)}/Min.) – höher als bei den meisten Erwachsenen.`);
      }
    }
  }
  // Sauerstoff: nur wiederholte Abfälle zählen
  const flagged = spo2.filter((n) => n.flag).length;
  const strong = spo2.filter((n) => n.strong).length;
  if (spo2.length >= BREATH.min) {
    if (strong >= BREATH.doctor) {
      up('doctor');
      reasons.push(`In ${strong} von ${spo2.length} Nächten sank dein Sauerstoff sehr oft (≥ ${BREATH.odi[1]} Abfälle pro Stunde oder ≥ ${BREATH.t90[1]} Min. unter 90 %).`);
    } else if (flagged >= BREATH.watch || strong >= 2) {
      up('watch');
      reasons.push(`In ${flagged} von ${spo2.length} Nächten sank dein Sauerstoff öfter (≥ ${BREATH.odi[0]} Abfälle pro Stunde oder ≥ ${BREATH.t90[0]} Min. unter 90 %).`);
    }
  }
  const text = level === 'doctor'
    ? 'Dein Sauerstoff sinkt im Schlaf wiederholt. Das kann auf Atemaussetzer hindeuten – lass es ärztlich abklären (z. B. mit einem Schlaf-Screening).'
    : level === 'watch'
      ? 'Einige Nächte fallen auf. Beobachte es weiter – oft stecken ein Infekt, Alkohol, die Schlafposition oder ein locker sitzendes Armband dahinter.'
      : 'In den letzten 30 Nächten keine wiederholten Auffälligkeiten.';
  const last = nights[nights.length - 1] || null;
  return {
    level,
    label: BREATH_LEVELS[level],
    text,
    reasons,
    hint: BREATH_HINT,
    nights,
    n: nights.length,
    nResp: resp.length,
    nSpo2: spo2.length,
    resp: { base, trend: trendPer30, now: last?.resp ?? null, lo: last?.lo ?? null, hi: last?.hi ?? null },
    spo2: spo2.length ? { flagged, strong, lo: Math.min(...spo2.map((n) => n.spo2Lo ?? 100)), odi: median(spo2.map((n) => n.odi).filter(isNum)) } : null,
  };
}

// ---------------------------------------------------------------- Abdeckung: welche Messwerte liefert deine Uhr?

/** Messwerte, die nicht jede Uhr (oder Einstellung) liefert – je Nacht bzw. Tag gezählt. */
export const COVERAGE = [
  { key: 'hrLo', label: 'Puls-Kurve der Nacht', get: (d) => d.sleep?.hrLo },
  { key: 'hrvDeep', label: 'HRV im Tiefschlaf', get: (d) => d.sleep?.hrvDeep },
  { key: 'restless', label: 'Unruhe im Schlaf', get: (d) => d.sleep?.restless },
  { key: 'resp', label: 'Atemfrequenz', get: (d) => d.resp },
  { key: 'respLo', label: 'Atemspanne', get: (d) => d.sleep?.respLo },
  { key: 'spo2', label: 'SpO₂ in der Nacht', get: (d) => d.sleep?.spo2Lo },
  { key: 'temp', label: 'Hauttemperatur', get: (d) => d.skinTemp },
  { key: 'sit', label: 'Sitzzeit', get: (d) => d.stats?.sit, day: true },
];

/** Abdeckung der letzten ``n`` Tage: { nights, items: [{ key, label, n, of, unit: 'Nächten'|'Tagen' }] }. */
export function dataCoverage(model, i = (model?.days?.length ?? 0) - 1, n = 30) {
  const days = (model?.days || []).slice(Math.max(0, i - n + 1), i + 1);
  const nights = days.filter((d) => d.sleep);
  const withStats = days.filter((d) => isObj(d.raw?.stats) && Object.keys(d.raw.stats).length);
  return {
    days: days.length,
    nights: nights.length,
    items: COVERAGE.map((c) => {
      const pool = c.day ? withStats : nights;
      return { key: c.key, label: c.label, n: pool.filter((d) => isNum(c.get(d))).length, of: pool.length, unit: c.day ? 'Tagen' : 'Nächten' };
    }),
  };
}

// ---------------------------------------------------------------- Wann hat die Uhr zuletzt synchronisiert?

const agoText = (h) => (h < 1 ? 'weniger als 1 Std.' : h < 48 ? `${Math.round(h)} Std.` : `${Math.round(h / 24)} Tagen`);

/**
 * Letzte Synchronisierung der Uhr mit Garmin Connect (store.watchSync, beim letzten Abruf gelesen) – häufigster Grund
 * für „fehlende“ Nächte. Hinweis nur, wenn die Uhr schon beim letzten Abruf länger nicht synchronisiert hatte (sonst
 * ist eher der Abruf alt) und jetzt seit ≥ 12 Std. – oder ≥ 3 Std., wenn die letzte Nacht fehlt.
 */
export function watchSyncState(store, now = new Date(), { nightMissing = false } = {}) {
  const t = Date.parse(store?.watchSync || '');
  if (!Number.isFinite(t)) return null;
  const hours = Math.max(0, (now.getTime() - t) / 3600000);
  const seen = Date.parse(store?.garminAt || store?.generated || '');
  const gap = Number.isFinite(seen) ? (seen - t) / 3600000 : hours;
  const stale = gap >= 2 && (hours >= 12 || (nightMissing && hours >= 3));
  return { at: new Date(t).toISOString(), hours, stale, ago: agoText(hours), text: `Uhr zuletzt synchronisiert vor ${agoText(hours)} – Garmin Connect kurz öffnen` };
}

// ---------------------------------------------------------------- Rückblicke: Highlights, Langzeit-Trends, Monat, Jahr

export const MONTHS = ['Januar', 'Februar', 'März', 'April', 'Mai', 'Juni', 'Juli', 'August', 'September', 'Oktober', 'November', 'Dezember'];
/** „November 2026“ (bzw. „November“) aus „2026-11“. */
export const monthLabel = (ym, year = true) => `${MONTHS[Number(String(ym).slice(5, 7)) - 1] || ''}${year ? ` ${String(ym).slice(0, 4)}` : ''}`;
/** Vormonat: „2026-10“ zu „2026-11“. */
export function prevMonth(ym) {
  const y = Number(ym.slice(0, 4));
  const m = Number(ym.slice(5, 7));
  return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, '0')}`;
}
/** „14. November“ aus „2026-11-14“. */
export const dayLabel = (iso) => `${Number(iso.slice(8, 10))}. ${MONTHS[Number(iso.slice(5, 7)) - 1]}`;

const actHours = (d) => (d.acts || []).reduce((t, a) => t + (isNum(a.dur) && a.dur > 0 ? a.dur : 0), 0) / 3600;
const imOf = (d) => (isNum(d.stats?.imMod) || isNum(d.stats?.imVig) ? (d.stats.imMod || 0) + 2 * (d.stats.imVig || 0) : null);
/** Tag mit Messung (Uhr getragen): Schlaf, Schritte oder Puls. */
const measured = (d) => d.sleepMin != null || isNum(d.stats?.steps) || d.trimp != null;
const deN = (v, digits = 0) => (digits ? de(v, digits) : Math.round(v).toLocaleString('de-DE'));

/**
 * Messgrößen für Highlights und Langzeit-Trends. ``better``: +1 höher ist besser, −1 niedriger, null neutral.
 * ``floor``: Mindest-Streuung der Wochenmittel (sehr ruhige Werte werden nicht gleich „signifikant“).
 * ``day``: zählt erst am Abend (Schritte, Training) – ein laufender Tag bleibt draußen. ``week``: als Wochensumme zeigen.
 */
export const TREND_METRICS = [
  { key: 'rhr', label: 'Ruhepuls', get: (d) => d.rhr, better: -1, floor: 0.5, unit: 'bpm', digits: 1, tab: 'recovery' },
  { key: 'hrv', label: 'HRV', get: (d) => d.hrv, better: 1, floor: 1.5, unit: 'ms', digits: 0, tab: 'recovery' },
  { key: 'recovery', label: 'Recovery', get: (d) => d.recovery, better: 1, floor: 2, unit: '%', digits: 0, tab: 'recovery', long: false },
  { key: 'sleep', label: 'Schlafdauer', get: (d) => d.sleepMin, better: 1, floor: 8, dur: true, tab: 'schlaf' },
  { key: 'bed', label: 'Einschlafzeit', get: (d) => (isNum(d.sleep?.bed) ? d.sleep.bed : null), better: null, floor: 8, clock: true, tab: 'schlaf' },
  { key: 'steps', label: 'Schritte', get: (d) => d.stats?.steps, better: 1, floor: 300, unit: '', digits: 0, day: true, tab: 'belastung' },
  { key: 'im', label: 'Intensitätsminuten', get: imOf, better: 1, floor: 2, week: true, unit: 'Min./Woche', digits: 0, day: true, tab: 'belastung' },
  { key: 'train', label: 'Training', get: (d) => (measured(d) ? actHours(d) : null), better: 1, floor: 0.04, week: true, hours: true, day: true, tab: 'belastung' },
  { key: 'strain', label: 'Strain', get: (d) => d.strain, better: null, floor: 0.3, unit: '', digits: 1, day: true, tab: 'belastung' },
];
const metricOf = (key) => TREND_METRICS.find((m) => m.key === key);

/** Wert einer Messgröße als Text („52,1 bpm“, „7:12 Std.“, „3:30 Std./Woche“, „23:10 Uhr“). */
export function metricText(m, v) {
  if (!isNum(v)) return '–';
  if (m.dur) return `${fmtDur(v)} Std.`;
  if (m.hours) return `${fmtDur(v * 7 * 60)} Std./Woche`;
  if (m.clock) return `${fmtClock(v)} Uhr`;
  const x = m.week ? v * 7 : v;
  return `${deN(x, m.digits)}${m.unit ? ` ${m.unit}` : ''}`;
}
/** Unterschied als Text mit Vorzeichen („−1,8 bpm“, „+24 Min.“, „18 Min. später“). */
export function metricDelta(m, d) {
  if (!isNum(d)) return '';
  if (m.clock) return Math.round(Math.abs(d)) < 1 ? 'gleich' : `${fmtDurLong(Math.abs(d))} ${d > 0 ? 'später' : 'früher'}`;
  // gerundet null: „±0“ statt „−0“
  const a = Math.abs(m.hours ? d * 7 * 60 : m.week ? d * 7 : d);
  const zero = m.dur || m.hours ? Math.round(a) < 1 : Number(a.toFixed(m.digits || 0)) === 0;
  const s = zero ? '±' : d > 0 ? '+' : '−';
  if (m.dur) return `${s}${fmtDurLong(a)}`;
  if (m.hours) return `${s}${fmtDurLong(a)}/Woche`;
  return `${s}${deN(a, m.digits || 0)}${m.unit ? ` ${m.unit}` : ''}`;
}

/** Mittel von ``get`` über die Tage end−len+1 … end (mind. ``minN`` Werte, sonst null). */
function blockMean(days, end, len, get, minN) {
  let s = 0;
  let n = 0;
  for (let k = Math.max(0, end - len + 1); k <= end; k++) {
    const v = days[k] ? get(days[k]) : null;
    if (isNum(v)) {
      s += v;
      n++;
    }
  }
  return end >= 0 && n >= minN ? s / n : null;
}
/** Mittel aufeinanderfolgender Blöcke (je ``len`` Tage), rückwärts ab ``end`` – höchstens ``count`` Blöcke mit genug Werten. */
function blockMeans(days, end, len, count, get, minN) {
  const out = [];
  for (let e = end; e >= len - 1 && out.length < count; e -= len) {
    const v = blockMean(days, e, len, get, minN);
    if (v != null) out.push(v);
  }
  return out;
}

/** Highlights: Schwellen und Gewichte (für „So rechnet Puls“). */
export const HL = { minZ: 0.8, negW: 0.7, weekMin: 4, monthMin: 15, sdWeeks: 26, sdMonths: 12, minWeeks: 6, minMonths: 3, record: 2.2, best: 1.8, bestWeeks: 8, streakMin: 7, max: 3, maxBad: 1 };
const HL_WORDS = {
  rhr: ['Ruhepuls niedriger', 'Ruhepuls höher'],
  hrv: ['HRV höher', 'HRV niedriger'],
  recovery: ['Bessere Recovery', 'Schwächere Recovery'],
  sleep: ['Mehr Schlaf', 'Weniger Schlaf'],
  steps: ['Mehr Schritte', 'Weniger Schritte'],
  im: ['Mehr intensive Minuten', 'Weniger intensive Minuten'],
  train: ['Mehr Training', 'Weniger Training'],
};
const HL_TIP = {
  rhr: 'Mehr Schlaf und ein, zwei lockere Tage bringen ihn zurück.',
  hrv: 'Mehr Schlaf und ein, zwei lockere Tage helfen am meisten.',
  recovery: 'Mehr Schlaf und ein, zwei lockere Tage helfen am meisten.',
  sleep: 'Eine feste Schlafenszeit hilft am meisten.',
  steps: 'Schon 20 Minuten Spazieren am Tag machen viel aus.',
  im: 'Zweimal 20 Minuten zügig Radfahren reichen schon.',
  train: 'Plane die nächsten Einheiten fest im Kalender ein.',
};
const STREAK_TAB = { target: 'belastung', bed: 'schlaf', check: 'heute' };

/** Bester 7-Tage-Schnitt vor ``end − 7`` (gleitend, mind. 4 Werte) – für „neuer Bestwert“. */
function bestWeekBefore(days, end, get, better) {
  let best = null;
  let windows = 0;
  for (let e = 6; e <= end - 7; e++) {
    const v = blockMean(days, e, 7, get, 4);
    if (v == null) continue;
    windows++;
    if (best == null || (better > 0 ? v > best : v < best)) best = v;
  }
  return { best, weeks: Math.floor(windows / 7) };
}

/** Bisheriger Bestwert einer Rekord-Art vor dem Tag ``i`` (Einheiten ab 10 Min. wie in sport.js). */
function recordBefore(model, key, i) {
  const r = Sp.RECORDS.find((x) => x.key === key);
  if (!r) return null;
  let best = null;
  for (let k = 0; k < i; k++) {
    for (const a of model.days[k].acts || []) {
      if (!isNum(a.dur) || a.dur < Sp.RECAP.minDur || Sp.activityKind(a) !== r.kind) continue;
      const v = r.get(a);
      if (isNum(v) && (best == null || r.cmp(v) > r.cmp(best))) best = v;
    }
  }
  return best == null ? null : { v: best, text: r.fmt(best) };
}

/**
 * Highlights für „Heute“: Woche gegen Vorwoche, 30 Tage gegen die 30 davor, neue Bestwerte (Rekorde der Einheiten, bester
 * 7-Tage-Schnitt) und laufende Serien. Gewicht = |Δ| ÷ Streuung der Wochen- bzw. Monatsmittel; positive zählen voll,
 * negative mit 0,7 – höchstens einer der drei ist negativ. ``partial``: der letzte Tag läuft noch (Schritte, Training
 * zählen erst ab gestern). Ergebnis: bis zu 3 × { key, kind, metric, tone, score, title, text, tab, bars: [vorher, jetzt] }.
 */
export function highlights(model, i = (model?.days?.length ?? 0) - 1, { journal = null, pauses = [], conf = null, partial = false } = {}) {
  const days = model?.days;
  if (!days?.length || i < 13) return [];
  const cands = [];
  const firstDate = days[0].date;
  for (const m of TREND_METRICS) {
    if (m.better == null || !HL_WORDS[m.key]) continue;
    const end = partial && m.day ? i - 1 : i;
    for (const [kind, len, minN, count, minBlocks] of [
      ['week', 7, HL.weekMin, HL.sdWeeks, HL.minWeeks],
      ['month', 30, HL.monthMin, HL.sdMonths, HL.minMonths],
    ]) {
      const cur = blockMean(days, end, len, m.get, minN);
      const prev = blockMean(days, end - len, len, m.get, minN);
      if (cur == null || prev == null) continue;
      // Streuung: Wochen aus Wochenmitteln; Monate aus Monatsmitteln – zu wenige Monate: die der Wochen (vorsichtiger)
      let hist = blockMeans(days, end - len, len, count, m.get, minN);
      let need = minBlocks;
      if (kind === 'month' && hist.length < minBlocks) {
        hist = blockMeans(days, end - 7, 7, HL.sdWeeks, m.get, HL.weekMin);
        need = HL.minWeeks;
      }
      if (hist.length < need) continue;
      const diff = cur - prev;
      const z = diff / Math.max(m.floor, sd(hist) ?? 0);
      if (Math.abs(z) < HL.minZ) continue;
      const good = Math.sign(diff) === m.better;
      const [period, before] = kind === 'week' ? ['Diese Woche', 'der Vorwoche'] : ['In den letzten 30 Tagen', 'den 30 Tagen davor'];
      const amount = m.key === 'recovery' ? `${Math.round(Math.abs(diff))} Punkte` : metricDelta(m, Math.abs(diff)).replace(/^[+±]/, '');
      const text = `${period} im Schnitt ${metricText(m, cur)} – ${amount} ${diff > 0 ? 'mehr' : 'weniger'} als in ${before}.${good ? '' : ` ${HL_TIP[m.key]}`}`;
      cands.push({
        key: `${kind}-${m.key}`,
        kind,
        metric: m.key,
        tone: good ? 'good' : 'bad',
        z: round1(z),
        score: Math.abs(z) * (good ? 1 : HL.negW),
        title: HL_WORDS[m.key][good ? 0 : 1],
        text,
        tab: m.tab,
        bars: [
          { label: kind === 'week' ? 'Vorwoche' : '30 Tage davor', v: m.week ? prev * 7 : prev, text: metricText(m, prev) },
          { label: kind === 'week' ? 'diese Woche' : 'letzte 30 Tage', v: m.week ? cur * 7 : cur, text: metricText(m, cur) },
        ],
      });
    }
    // Neuer Bestwert: bester 7-Tage-Schnitt seit Beginn (mind. 8 Wochen davor)
    if (['rhr', 'hrv', 'steps', 'sleep'].includes(m.key)) {
      const cur = blockMean(days, end, 7, m.get, HL.weekMin);
      const { best, weeks } = cur == null ? { best: null, weeks: 0 } : bestWeekBefore(days, end, m.get, m.better);
      if (best != null && weeks >= HL.bestWeeks && (m.better > 0 ? cur > best : cur < best) && Math.abs(cur - best) >= m.floor / 2) {
        cands.push({
          key: `best-${m.key}`,
          kind: 'best',
          metric: m.key,
          tone: 'good',
          score: HL.best,
          title: `Bestwert: ${m.label}`,
          text: `Mit ${metricText(m, cur)} im Schnitt war das deine beste Woche seit ${monthLabel(firstDate.slice(0, 7))} – bisher ${metricText(m, best)}.`,
          tab: m.tab,
          bars: [
            { label: 'bisher bestes', v: best, text: metricText(m, best) },
            { label: 'diese Woche', v: cur, text: metricText(m, cur) },
          ],
        });
      }
    }
  }
  // Rekorde der letzten 7 Tage (nur, wenn es schon einen Vergleich gab)
  for (const r of safeCall(() => Sp.personalRecords(model), [])) {
    if (r.i < i - 6 || r.i > i || r.n < 3) continue;
    const before = recordBefore(model, r.key, r.i);
    if (!before) continue;
    cands.push({
      key: `rec-${r.key}`,
      kind: 'record',
      metric: `rec-${r.key}`,
      tone: 'good',
      score: HL.record,
      title: `Neuer Rekord: ${r.label}`,
      text: `${r.title} am ${dayLabel(r.date)}: ${r.text} – bisher ${before.text}${before.text.endsWith('.') ? '' : '.'}`,
      tab: 'belastung',
      bars: [
        { label: 'bisher', v: before.v, text: before.text },
        { label: 'neu', v: r.value, text: r.text },
      ],
    });
  }
  // Laufende Serie (die längste, ab 7 Tagen)
  const st = safeCall(() => streaks(model, i, { journal, pauses, conf }), null);
  const s = st ? [st.target, st.bed, st.check].filter((x) => x && x.n >= HL.streakMin && x.today !== 'miss').sort((a, b) => b.n - a.n)[0] : null;
  if (s) {
    const next = STREAK_MILESTONES.find((x) => x > s.n) ?? s.n;
    cands.push({
      key: `streak-${s.key}`,
      kind: 'streak',
      metric: `streak-${s.key}`,
      tone: 'good',
      score: 1 + Math.min(1.2, 0.4 * Math.log2(s.n / HL.streakMin)),
      title: `${s.n} Tage: ${s.label}`,
      text: next > s.n ? `Deine Serie läuft – noch ${next - s.n} ${next - s.n === 1 ? 'Tag' : 'Tage'} bis ${next}.` : `Deine Serie läuft seit ${s.n} Tagen – stark.`,
      tab: STREAK_TAB[s.key] || 'heute',
      bars: [
        { label: 'nächstes Ziel', v: next, text: `${next} Tage` },
        { label: 'jetzt', v: s.n, text: `${s.n} Tage` },
      ],
    });
  }
  // Je Messgröße nur der stärkste; dann die besten drei, höchstens einer negativ
  cands.sort((a, b) => b.score - a.score);
  const out = [];
  const seen = new Set();
  let bad = 0;
  for (const c of cands) {
    if (seen.has(c.metric)) continue;
    if (c.tone === 'bad' && bad >= HL.maxBad) continue;
    seen.add(c.metric);
    if (c.tone === 'bad') bad++;
    out.push({ ...c, score: Math.round(c.score * 100) / 100 });
    if (out.length >= HL.max) break;
  }
  return out;
}

function safeCall(fn, fallback) {
  try {
    return fn();
  } catch {
    return fallback;
  }
}

/** Langzeit-Trends: Schwellen (für „So rechnet Puls“). */
export const LONG = { minDays: 180, recent: 90, year: 365, sig: 0.5, minRecent: 30, minYear: 90, minWeeks: 20, vo2Step: 14, vo2Recent: 3, vo2Min: 8 };

/**
 * Langsame Veränderungen: Schnitt der letzten 90 Tage gegen die letzten 365 Tage (ab 180 Tagen Daten) für Ruhepuls, HRV,
 * Schlafdauer, Einschlafzeit, Schritte, Intensitätsminuten, Trainingsstunden, Strain und Cardio-Fitness (Puls' eigene
 * Schätzung, alle 14 Tage). Deutlich („sig“) ab einem halben Streuungsmaß der Wochenmittel im Jahr.
 * Ergebnis: { ready, have, need, from, items: [{ key, label, now, base, delta, z, sig, tone, text, … }], sig }.
 */
export function longTrends(model, i = (model?.days?.length ?? 0) - 1, { profile = {}, partial = false } = {}) {
  const days = model?.days || [];
  const have = i + 1;
  if (!days.length || have < LONG.minDays) return { ready: false, have: Math.max(0, have), need: Math.max(0, LONG.minDays - have), items: [], sig: 0 };
  const items = [];
  const push = (m, now, base, spread) => {
    const delta = now - base;
    const z = spread > 0 ? delta / spread : 0;
    const sig = Math.abs(z) >= LONG.sig;
    const tone = !sig || m.better == null ? 'flat' : Math.sign(delta) === m.better ? 'good' : 'bad';
    items.push({ key: m.key, label: m.label, now, base, delta, spread, z: round1(z), sig, tone, better: m.better, nowText: metricText(m, now), baseText: metricText(m, base), deltaText: metricDelta(m, delta), tab: m.tab });
  };
  for (const m of TREND_METRICS) {
    if (m.long === false) continue;
    const end = partial && m.day ? i - 1 : i;
    const vals = (from) => {
      const out = [];
      for (let k = Math.max(0, from); k <= end; k++) {
        const v = m.get(days[k]);
        if (isNum(v)) out.push(v);
      }
      return out;
    };
    const recent = vals(end - LONG.recent + 1);
    const year = vals(end - LONG.year + 1);
    if (recent.length < LONG.minRecent || year.length < LONG.minYear) continue;
    const weeks = blockMeans(days, end, 7, 52, m.get, 4);
    if (weeks.length < LONG.minWeeks) continue;
    push(m, mean(recent), mean(year), Math.max(m.floor, sd(weeks)));
  }
  // Cardio-Fitness: Puls' eigene Schätzung (ohne grobe Rückfall-Schätzung) alle 14 Tage
  const vo2 = [];
  for (let k = i; k >= Math.max(0, i - LONG.year + 1); k -= LONG.vo2Step) {
    const e = safeCall(() => vo2maxEstimate(model, k, profile, { trend: false }), null);
    if (isNum(e?.value) && !e.rough) vo2.push({ k, v: e.value });
  }
  const vRecent = vo2.filter((x) => x.k > i - LONG.recent).map((x) => x.v);
  if (vRecent.length >= LONG.vo2Recent && vo2.length >= LONG.vo2Min) {
    const m = { key: 'vo2', label: 'Cardio-Fitness', better: 1, unit: 'ml/kg/min', digits: 1, tab: 'belastung' };
    push(m, mean(vRecent), mean(vo2.map((x) => x.v)), Math.max(0.5, sd(vo2.map((x) => x.v))));
  }
  return { ready: true, have, need: 0, from: days[Math.max(0, i - LONG.year + 1)].date, items, sig: items.filter((x) => x.sig).length };
}

// --- Monatsrückblick

const KIND_LABEL = { bike: 'Rad', gym: 'Gym', run: 'Laufen', other: 'Sonstiges' };
const INDOOR = /indoor|virtual|spinning|treadmill|trainer/i;
/** Strecke (km) und Höhenmeter einer Einheit – nur draußen und plausibel (wie die Rekorde). */
function actDistance(a) {
  if (INDOOR.test(a?.type || '')) return { km: 0, elev: 0 };
  const km = isNum(a.dist) && a.dist > 0 && a.dist <= Sp.PLAUSIBLE.bikeKm * 1000 ? a.dist / 1000 : 0;
  const elev = isNum(a.elev) && a.elev > 0 && a.elev <= Sp.PLAUSIBLE.elevMax ? a.elev : 0;
  return { km, elev };
}

/** Kennzahlen einer Tagesliste (Monat oder Jahr): Zonen, Mittel, Training nach Art. */
function periodStats(list) {
  const avg = (f, min = 1) => {
    const v = list.map(f).filter(isNum);
    return v.length >= min ? mean(v) : null;
  };
  const sports = {};
  let sessions = 0;
  let hours = 0;
  let km = 0;
  let elev = 0;
  for (const d of list) {
    for (const a of d.acts || []) {
      if (!isNum(a.dur) || a.dur <= 0) continue;
      const kind = Sp.activityKind(a);
      const s = (sports[kind] ||= { kind, label: KIND_LABEL[kind] || 'Sonstiges', n: 0, hours: 0, km: 0, elev: 0 });
      const dist = actDistance(a);
      s.n++;
      s.hours += a.dur / 3600;
      s.km += dist.km;
      s.elev += dist.elev;
      sessions++;
      hours += a.dur / 3600;
      km += dist.km;
      elev += dist.elev;
    }
  }
  return {
    n: list.length,
    nights: list.filter((d) => d.recovery != null).length,
    green: list.filter((d) => d.zone === 'green').length,
    yellow: list.filter((d) => d.zone === 'yellow').length,
    red: list.filter((d) => d.zone === 'red').length,
    recovery: avg((d) => d.recovery),
    hrv: avg((d) => d.hrv),
    rhr: avg((d) => d.rhr),
    sleep: avg((d) => d.sleepMin),
    steps: avg((d) => d.stats?.steps),
    strain: avg((d) => d.strain),
    sessions,
    hours,
    km,
    elev,
    sports: Object.values(sports).sort((a, b) => b.hours - a.hours),
  };
}

/** Monate mit Daten (neueste zuerst): ['2026-12', '2026-11', …]. */
export function recapMonths(model) {
  const set = new Set((model?.days || []).filter(measured).map((d) => d.date.slice(0, 7)));
  return [...set].sort().reverse();
}

const MONTH_ROWS = [
  { key: 'recovery', label: 'Recovery', better: true, fmt: (v) => `${Math.round(v)} %` },
  { key: 'hrv', label: 'HRV', better: true, fmt: (v) => `${Math.round(v)} ms` },
  { key: 'rhr', label: 'Ruhepuls', better: false, fmt: (v) => `${de(v, 1)} bpm` },
  { key: 'sleep', label: 'Schlaf', better: true, fmt: (v) => `${fmtDur(v)} Std.` },
  { key: 'green', label: 'Grüne Tage', better: true, fmt: (v) => `${Math.round(v)}` },
  { key: 'hours', label: 'Training', better: null, fmt: (v) => `${fmtDur(v * 60)} Std.` },
  { key: 'steps', label: 'Schritte', better: true, fmt: (v) => Math.round(v).toLocaleString('de-DE') },
];
// Monats-Bestwerte: nur ganze Monate (ab 20 Tagen mit Wert) gegen mindestens 2 frühere
const MONTH_BESTS = [
  { key: 'rhr', better: -1, text: 'Niedrigster Ruhepuls' },
  { key: 'hrv', better: 1, text: 'Höchste HRV' },
  { key: 'sleep', better: 1, text: 'Längste Nächte' },
  { key: 'green', better: 1, text: 'Meiste grüne Tage' },
];
const LEVER_SKIP = new Set(['krank', 'unterwegs']);

/** Wie oft ein Verhalten in einem Monat im Tagebuch steht (Morgen-Check oder Lifestyle-Log). */
function behaviorCount(journal, ym, id) {
  let n = 0;
  for (const [date, e] of Object.entries(journal || {})) if (date.slice(0, 7) === ym && behaved(e, id)) n++;
  return n;
}

/**
 * Monatsrückblick zum Kalendermonat ``ym`` („2026-11“): grüne Tage, Training nach Art (Stunden, km, Höhenmeter),
 * beste Nacht (Schlaf-Score), härtester Tag (Strain), Rekorde und Monats-Bestwerte, Vergleich mit dem Vormonat und – mit
 * Tagebuch – ein Lifestyle-Highlight. Ohne Daten im Monat: null.
 */
export function monthRecap(model, ym, { journal = null } = {}) {
  const days = (model?.days || []).filter((d) => d.date.slice(0, 7) === ym);
  if (!days.some(measured)) return null;
  const cur = periodStats(days);
  const pm = prevMonth(ym);
  const prevDays = model.days.filter((d) => d.date.slice(0, 7) === pm);
  const prev = prevDays.some(measured) ? periodStats(prevDays) : null;
  // Monat läuft noch: der letzte Datentag liegt im Monat und ist nicht sein letzter Tag
  const lastDate = model.days[model.days.length - 1].date;
  const partial = lastDate.slice(0, 7) === ym && addDays(lastDate, 1).slice(0, 7) === ym;
  // beste Nacht: höchster Schlaf-Score (bei Gleichstand die frühere), sonst die längste
  const scored = days.filter((d) => isNum(d.sleepScore?.value));
  const bestNight = scored.length
    ? scored.reduce((a, b) => (b.sleepScore.value > a.sleepScore.value ? b : a))
    : days.filter((d) => d.sleepMin != null).reduce((a, b) => (!a || b.sleepMin > a.sleepMin ? b : a), null);
  const hard = days.filter((d) => isNum(d.strain)).reduce((a, b) => (!a || b.strain > a.strain ? b : a), null);
  const records = safeCall(() => Sp.personalRecords(model), [])
    .filter((r) => r.date.slice(0, 7) === ym && r.n >= 3)
    .map((r) => ({ key: r.key, label: r.label, text: r.text, date: r.date }));
  // Monats-Bestwerte gegen alle früheren ganzen Monate
  const bests = [];
  const full = (s) => s && s.nights >= 20;
  if (full(cur)) {
    const earlier = recapMonths(model)
      .filter((x) => x < ym)
      .map((x) => periodStats(model.days.filter((d) => d.date.slice(0, 7) === x)))
      .filter(full);
    if (earlier.length >= 2) {
      for (const b of MONTH_BESTS) {
        const v = cur[b.key];
        const others = earlier.map((s) => s[b.key]).filter(isNum);
        if (!isNum(v) || others.length < 2) continue;
        if (b.better > 0 ? v > Math.max(...others) : v < Math.min(...others)) bests.push({ key: b.key, text: `${b.text} seit ${monthLabel(model.days[0].date.slice(0, 7))}` });
      }
    }
  }
  const rows = MONTH_ROWS.map((r) => {
    const c = isNum(cur[r.key]) ? cur[r.key] : null;
    const p = prev && isNum(prev[r.key]) ? prev[r.key] : null;
    return { key: r.key, label: r.label, cur: c, prev: p, delta: c != null && p != null ? c - p : null, tone: changeTone(c, p, r.better), curText: c == null ? '–' : r.fmt(c), prevText: p == null ? '–' : r.fmt(p) };
  });
  // Lifestyle: der stärkste Hebel im Monat gegen den Vormonat – sonst das häufigste Verhalten
  let lifestyle = null;
  if (journal && Object.keys(journal).length) {
    const lever = safeCall(() => strongestLever(model, journal), null);
    if (lever && !LEVER_SKIP.has(lever.id)) {
      const n = behaviorCount(journal, ym, lever.id);
      const before = behaviorCount(journal, pm, lever.id);
      const hurts = (lever.main?.value ?? 0) < 0;
      const better = hurts ? n < before : n > before;
      lifestyle = { id: lever.id, label: lever.label, n, prev: before, good: better, text: `${lever.label}: ${n}× (${monthLabel(pm, false)} ${before}×) – dein stärkster Hebel${better ? ', gut so' : ''}.` };
    }
    if (!lifestyle) {
      const top = JOURNAL_QUESTIONS.filter((q) => !LEVER_SKIP.has(q.id))
        .map((q) => ({ ...q, n: behaviorCount(journal, ym, q.id) }))
        .sort((a, b) => b.n - a.n)[0];
      if (top && top.n >= 3) lifestyle = { id: top.id, label: top.label, n: top.n, prev: behaviorCount(journal, pm, top.id), good: null, text: `Am häufigsten im Log: ${top.label} (${top.n}×).` };
    }
  }
  return {
    ym,
    label: monthLabel(ym),
    partial,
    from: days.find(measured).date, // erster Tag mit Daten (Monat, in dem die Daten beginnen: nicht der 1.)
    ...cur,
    bestNight: bestNight ? { date: bestNight.date, score: bestNight.sleepScore?.value ?? null, sleepMin: bestNight.sleepMin } : null,
    hardest: hard ? { date: hard.date, strain: hard.strain } : null,
    records,
    bests,
    prev: prev ? { ym: pm, label: monthLabel(pm), ...prev } : null,
    rows,
    lifestyle,
  };
}

/** Monatsrückblick als kurzer Text (für die Mitteilung am Monatsersten). */
export function monthRecapText(r) {
  if (!r) return null;
  const lines = [];
  const train = r.sessions ? `${r.sessions} ${r.sessions === 1 ? 'Training' : 'Trainings'}, ${fmtDur(r.hours * 60)} Std.` : 'kein Training';
  const bike = r.sports.find((s) => s.kind === 'bike' && s.km >= 1);
  lines.push(`${r.green} ${r.green === 1 ? 'grüner Tag' : 'grüne Tage'} · ${train}${bike ? ` (${deN(bike.km)} km Rad${bike.elev >= 1 ? `, ${deN(bike.elev)} Hm` : ''})` : ''}.`);
  const best = [];
  if (r.bestNight) best.push(`beste Nacht am ${dayLabel(r.bestNight.date)}${isNum(r.bestNight.score) ? ` (Schlaf-Score ${r.bestNight.score})` : ''}`);
  if (r.hardest) best.push(`härtester Tag am ${dayLabel(r.hardest.date)} (Strain ${de(r.hardest.strain, 1)})`);
  if (best.length) lines.push(`${best.join(', ').replace(/^./, (c) => c.toUpperCase())}.`);
  const rec = [...r.records.map((x) => `${x.label} ${x.text}`), ...r.bests.map((x) => x.text)];
  if (rec.length) lines.push(`Bestwerte: ${rec.slice(0, 2).join(' · ')}.`);
  if (r.prev) {
    const parts = r.rows.filter((x) => ['rhr', 'hrv', 'sleep'].includes(x.key) && x.delta != null && x.tone !== 'flat').map((x) => `${x.label} ${x.tone === 'up' ? 'besser' : 'schlechter'} (${x.curText})`);
    lines.push(parts.length ? `Gegenüber ${monthLabel(r.prev.ym, false)}: ${parts.join(', ')}.` : `Ruhepuls, HRV und Schlaf ähnlich wie im ${monthLabel(r.prev.ym, false)}.`);
  }
  return { title: `Dein ${monthLabel(r.ym, false)} 📅`, body: lines.join('\n') };
}

// --- Jahresrückblick „Dein 2026“

/** Welcher Jahresrückblick gerade dran ist: ab 1. Dezember das laufende Jahr, sonst das vorige. */
export const reviewYear = (date) => Number(date.slice(0, 4)) - (date.slice(5, 7) === '12' ? 0 : 1);
/** Frisch (Hinweis auf „Heute“): im Dezember und Januar. */
export const reviewFresh = (date) => ['12', '01'].includes(date.slice(5, 7));

/** „1 Tag“, „1,5 Tage“, „2 Tage“. */
const leadText = (v) => `${Number.isInteger(Math.round(v * 10) / 10) ? Math.round(v) : de(v, 1)} ${Math.round(v * 10) === 10 ? 'Tag' : 'Tage'}`;

/** Längste Serie grüner Tage in einer Tagesliste: { n, from, to }. */
function greenRun(list) {
  let best = { n: 0, from: null, to: null };
  let run = 0;
  let from = null;
  for (const d of list) {
    if (d.zone === 'green') {
      if (!run) from = d.date;
      run++;
      if (run > best.n) best = { n: run, from, to: d.date };
    } else run = 0;
  }
  return best;
}

/**
 * Jahresrückblick: bis zu 8 Karten – Trainingsstunden, Rad-km und Höhenmeter, Nächte mit genug Schlaf, Ruhepuls und HRV
 * am Anfang gegen jetzt, Veränderung des Puls-Alters, Infekte (und wie früh Puls sie im Rückblick gesehen hat), längste
 * grüne Serie und – mit Tagebuch – der stärkste Lifestyle-Effekt. Beginnen die Daten erst im Laufe des Jahres, steht
 * ehrlich „seit <Monat>“ dabei. Ergebnis: { year, title, since, sub, days, cards: [{ key, title, big, unit, sub, share }] }.
 */
export function yearReview(model, year, { journal = null, profile = {} } = {}) {
  const y = String(year);
  const all = model?.days || [];
  const idx = [];
  all.forEach((d, k) => d.date.slice(0, 4) === y && idx.push(k));
  const list = idx.map((k) => all[k]);
  const data = list.filter(measured);
  if (!data.length) return null;
  const first = data[0].date;
  const since = first > `${y}-01-07` ? MONTHS[Number(first.slice(5, 7)) - 1] : null;
  const st = periodStats(list);
  const cards = [];
  // Training
  if (st.sessions) {
    const top = st.sports[0];
    cards.push({ key: 'train', title: 'Training', big: deN(st.hours), unit: 'Stunden Training', sub: `${st.sessions} Einheiten · am meisten ${top.label} (${deN(top.hours)} Std.)`, share: `${deN(st.hours)} Std. Training` });
  }
  // Rad: Kilometer und Höhenmeter (draußen); nur drinnen: Stunden auf dem Rad
  const bike = st.sports.find((s) => s.kind === 'bike');
  if (bike) {
    // Höhenmeter nur, wenn es nennenswert welche gab (sonst kein „0 Hm“)
    const hm = Math.round(bike.elev / 100) * 100;
    if (bike.km >= 1) cards.push({ key: 'bike', title: 'Auf dem Rad', big: deN(bike.km), unit: 'Kilometer', sub: `${hm ? `${deN(Math.round(bike.elev / 10) * 10)} Höhenmeter · ` : ''}${bike.n} ${bike.n === 1 ? 'Fahrt' : 'Fahrten'}`, share: `${deN(bike.km)} km Rad${hm ? ` · ${deN(hm)} Hm` : ''}` });
    else cards.push({ key: 'bike', title: 'Auf dem Rad', big: deN(bike.hours), unit: 'Stunden', sub: `${bike.n} Fahrten drinnen`, share: `${deN(bike.hours)} Std. Rad` });
  }
  // Schlaf: Nächte mit mindestens deinem Bedarf
  const nights = list.filter((d) => d.sleepMin != null && isNum(d.need?.total));
  if (nights.length >= 7) {
    const enough = nights.filter((d) => d.sleepMin >= d.need.total).length;
    const pctN = Math.round((100 * enough) / nights.length);
    const avgSleep = fmtDur(mean(nights.map((d) => d.sleepMin)));
    if (pctN >= 20) cards.push({ key: 'sleep', title: 'Genug geschlafen', big: String(enough), unit: `von ${nights.length} Nächten`, sub: `${pctN} % deiner Nächte deckten deinen Bedarf · Ø ${avgSleep} Std.`, share: `${pctN} % der Nächte genug Schlaf` });
    // Kaum eine Nacht mit vollem Bedarf: der Schnitt als Zahl, der Anteil ehrlich im Satz (nicht im geteilten Bild)
    else cards.push({ key: 'sleep', title: 'Dein Schlaf', big: avgSleep, unit: 'Std. pro Nacht im Schnitt', sub: `${enough ? `Nur ${enough} von ${nights.length} Nächten deckten` : `Keine deiner ${nights.length} Nächte deckte`} deinen vollen Bedarf (Ø ${fmtDur(mean(nights.map((d) => d.need.total)))} Std.) – hier steckt dein größtes Potenzial.`, tone: 'bad', share: null });
  }
  // Herz: die ersten 30 Tage mit Daten gegen die letzten 30 Tage
  const firstK = all.indexOf(data[0]);
  const lastK = idx[idx.length - 1];
  if (lastK - firstK >= 59) {
    const win = (from, f) => blockMean(all, from + 29, 30, f, 10);
    const r0 = win(firstK, (d) => d.rhr);
    const r1 = win(lastK - 29, (d) => d.rhr);
    const h0 = win(firstK, (d) => d.hrv);
    const h1 = win(lastK - 29, (d) => d.hrv);
    if (r0 != null && r1 != null) {
      const dr = r1 - r0;
      const hrvPart = h0 != null && h1 != null ? `HRV ${Math.round(h0)} → ${Math.round(h1)} ms` : '';
      // Ins geteilte Bild nur Erfolge in Worten: Ruhepuls gesunken, HRV gestiegen (sonst nichts)
      const wins = [dr <= -0.5 ? 'Ruhepuls gesunken' : '', h0 != null && h1 != null && h1 - h0 >= Math.max(1, h0 * 0.03) ? 'HRV gestiegen' : ''].filter(Boolean);
      cards.push({
        key: 'heart',
        title: 'Dein Herz',
        big: `${dr > 0 ? '+' : dr < 0 ? '−' : '±'}${de(Math.abs(dr), 1)}`,
        unit: 'bpm Ruhepuls',
        sub: `${monthLabel(all[firstK].date.slice(0, 7), false)} gegen jetzt: Ruhepuls ${de(r0, 1)} → ${de(r1, 1)} bpm${hrvPart ? ` · ${hrvPart}` : ''}`,
        tone: Math.abs(dr) < 0.5 ? 'flat' : dr < 0 ? 'good' : 'bad',
        share: wins.length ? wins.join(', ') : null,
      });
    }
  }
  // Puls-Alter: erster Wert im Jahr (braucht 30 Tage) gegen jetzt – mindestens 2 Monate auseinander
  const ageNow = safeCall(() => healthAge(model, lastK, profile), null);
  if (ageNow) {
    let then = null;
    for (let k = firstK + 29; k <= lastK - 60 && !then; k += 7) {
      const a = safeCall(() => healthAge(model, k, profile), null);
      if (a) then = { k, a };
    }
    if (then) {
      const ch = ageNow.pulsAge - then.a.pulsAge;
      cards.push({ key: 'age', title: 'Puls-Alter', big: `${ch > 0 ? '+' : ch < 0 ? '−' : '±'}${de(Math.abs(ch), 1)}`, unit: 'Jahre', sub: `${de(then.a.pulsAge, 1)} im ${monthLabel(all[then.k].date.slice(0, 7), false)} → ${de(ageNow.pulsAge, 1)} jetzt`, tone: ch < -0.2 ? 'good' : ch > 0.2 ? 'bad' : 'flat', share: null });
    }
  }
  // Infekte: wie früh Puls sie im Rückblick gesehen hat (ab Stufe „erhöht“, bis 3 Tage vorher)
  const eps = (model.illness?.episodes || []).filter((e) => String(e.s).slice(0, 4) === y);
  if (eps.length || data.length >= 90) {
    const leads = eps.map((e) => {
      const o = model.index?.[e.s];
      if (o == null) return null;
      for (let k = Math.max(0, o - 3); k <= o; k++) if ((all[k]?.ill?.level ?? 0) >= 2) return o - k;
      return null;
    });
    const early = leads.filter((x) => isNum(x) && x > 0);
    const sub = !eps.length
      ? 'Kein Infekt erfasst – gut durchs Jahr gekommen.'
      : early.length
        ? `Puls hat ${early.length === eps.length ? (eps.length === 1 ? 'ihn' : 'alle') : `${early.length} davon`} ${early.length > 1 ? 'im Schnitt ' : ''}${leadText(mean(early))} vorher bemerkt.`
        : 'Puls hat sie erst am ersten Krankheitstag gesehen – mit jedem Infekt lernt das Modell dazu.';
    cards.push({ key: 'ill', title: 'Infekte', big: String(eps.length), unit: eps.length === 1 ? 'Infekt' : 'Infekte', sub, share: null });
  }
  // Längste grüne Serie
  const run = greenRun(list);
  if (run.n >= 2) cards.push({ key: 'green', title: 'Grüne Serie', big: String(run.n), unit: 'Tage grün in Folge', sub: `${dayLabel(run.from)} bis ${dayLabel(run.to)}`, share: `${run.n} Tage grün in Folge` });
  // Stärkster Lifestyle-Effekt (nur mit Tagebuch – bleibt auf dem Gerät)
  if (journal && Object.keys(journal).length) {
    const lever = safeCall(() => strongestLever(model, journal), null);
    if (lever?.main && isNum(lever.main.value)) {
      const v = lever.main.value;
      const n = Object.entries(journal).filter(([date, e]) => date.slice(0, 4) === y && behaved(e, lever.id)).length;
      cards.push({ key: 'life', title: 'Stärkster Effekt', big: `${v > 0 ? '+' : '−'}${Math.abs(Math.round(v))} %`, unit: `${lever.main.label} nach ${lever.label}`, sub: `${n}× in ${y} – ${v < 0 ? 'hier lohnt sich Verzicht am meisten' : 'das tut dir nachweislich gut'}.`, tone: v < 0 ? 'bad' : 'good', share: null });
    }
  }
  return {
    year: Number(y),
    title: `Dein ${y}`,
    since,
    sub: since ? `seit ${since}` : 'das ganze Jahr',
    days: data.length,
    cards: cards.slice(0, 8),
  };
}

/** Text fürs geteilte Bild: nur Erfolge in groben Zahlen – keine Gesundheits-Rohwerte (bpm, ms, Puls-Alter, Infekte, Tagebuch). */
export function shareLines(review) {
  if (!review) return [];
  return [review.title, review.since ? `seit ${review.since}` : '', ...review.cards.map((c) => c.share).filter(Boolean)].filter(Boolean);
}
