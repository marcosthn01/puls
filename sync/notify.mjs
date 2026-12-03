// Zeitplan-Entscheidung und Benachrichtigungen aufs iPhone (Web Push) – läuft in GitHub Actions.
//
//   node sync/notify.mjs plan .puls-cache   → entscheidet, ob ein geplanter Lauf Garmin abfragen soll
//   node sync/notify.mjs send .puls-cache   → verschickt fällige Benachrichtigungen
//
// Nachrichten (je höchstens einmal am Tag, nur wenn es etwas zu sagen gibt):
//   morning   – Morgenbericht, sobald die neue Nacht da ist (ab 04:00): Recovery, Schlaf, HRV, Training,
//               Schlafenszeit; ab 11 Uhr nur noch als Kurzfassung (meist in der Mittags-Nachricht)
//   evening   – Abendbericht (20–22:30 Uhr): Training mit Sportart und einem Satz zum Rückblick (Rekord, Vergleich),
//               Strain gegenüber Ziel, Schritte, Schlafenszeit
//   midday    – Stress deutlich über deiner Basis, sonst: deutlich weniger Schritte als sonst um diese
//               Zeit (höchstens 3-mal in 7 Tagen)
//   afternoon – Trainingsziel (14–18:30 Uhr): wie viel noch fehlt oder „erreicht“
//   weekly    – freitags Intensitätsminuten der Woche, sonntags Wochenbericht
//   steps     – früher Abend: noch fehlende Schritte oder „geschafft“
//   bedtime   – kurz vor der empfohlenen Schlafenszeit
//   pad       – nach dem Walking-Pad (vom iPhone-Kurzbefehl): Schritte heute
//   monthly   – am 1. des Monats (8–21 Uhr) der Rückblick auf den Vormonat; ab 1. Dezember einmal im Jahr
//               zusätzlich der Hinweis auf den Jahresrückblick (Art „year“, gehört zur Auswahl „monthly“)
// Krankheitsmodus (aus der App, ``pauses``): Mittags-, Nachmittags- (Trainingsziel), Schritt- und Freitags-
// Nachrichten pausieren; Morgen- und Abendbericht kommen weiter (mit Rückkehr-Plan statt Training). Nach dem
// geplanten Ende (14 Tage) ist der Modus sicher aus, auch wenn die App nicht geöffnet wird.
// Jede Art hat ein Gültigkeitsfenster (WINDOWS): Lässt GitHub einen geplanten Lauf aus, holt der nächste
// im Fenster sie nach. Sind in einem Lauf mehrere fällig, kommt eine gebündelte Nachricht.
// Schlüssel, Abo und Versandstatus liegen verschlüsselt im Zwischenspeicher (push.enc.json) und als
// Sicherung zusätzlich verschlüsselt in data.enc.json (Feld „push“): Fehlt der Zwischenspeicher, geht
// es mit denselben Schlüsseln weiter. Neue Schlüssel gibt es nur, wenn es nirgends einen Zustand gibt.
// Einstellungen und Push-Auswahl kommen aus den Daten (dort legt der Abruf den Zustand der App ab).
// Im Log stehen keine Gesundheitswerte, Daten oder Nachrichten-Arten – nur Anzahlen.

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { openBox, sealBox } from '../app/crypto.js';
import * as E from '../app/engine.js';
import * as T from '../app/training.js';
import * as Sp from '../app/sport.js';

const tz = process.env.PULS_TIMEZONE || 'Europe/Berlin';
const site = (process.env.PULS_SITE_URL || 'https://example.github.io/puls').replace(/\/$/, '') + '/';
const log = (m) => console.log(m);
const b64 = (buf) => Buffer.from(buf).toString('base64');
const unb64 = (s) => new Uint8Array(Buffer.from(s, 'base64'));

// ------------------------------------------------------------------ Verschlüsselung (wie crypto_box.py)
// Format v1: JSON verschlüsselt · v2: JSON erst mit gzip gepackt (z: 'gzip'). Gelesen wird beides.

async function aesKey(passphrase, salt, iterations) {
  const material = await crypto.subtle.importKey('raw', new TextEncoder().encode(passphrase), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'PBKDF2', salt, iterations, hash: 'SHA-256' }, material, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}
export async function seal(obj, passphrase, iterations = 200_000, { zip = false } = {}) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await aesKey(passphrase, salt, iterations);
  let plain = Buffer.from(JSON.stringify(obj));
  if (zip) plain = zlib.gzipSync(plain, { level: 9 });
  const data = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, plain);
  return { ...(zip ? { v: 2, z: 'gzip' } : { v: 1 }), alg: 'AES-256-GCM', kdf: 'PBKDF2-SHA256', iter: iterations, salt: b64(salt), iv: b64(iv), data: b64(data) };
}
export async function unseal(box, passphrase) {
  const key = await aesKey(passphrase, unb64(box.salt), box.iter);
  let plain = Buffer.from(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(box.iv) }, key, unb64(box.data)));
  if (box.z === 'gzip') plain = zlib.gunzipSync(plain);
  else if (box.z != null) throw new Error('unbekannte Packart');
  return JSON.parse(plain.toString('utf8'));
}

// ------------------------------------------------------------------ Zeit

// Nur für Tests: feste Uhrzeit (PULS_NOW, ISO-Zeitpunkt) – in GitHub Actions nie gesetzt
const clock = () => (process.env.PULS_NOW ? new Date(process.env.PULS_NOW) : new Date());

/** Datum, Minute des Tages und Wochentag in der Zeitzone des Nutzers. */
export function localNow(date = clock(), zone = tz) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
      .formatToParts(date)
      .map((p) => [p.type, p.value]),
  );
  const iso = `${parts.year}-${parts.month}-${parts.day}`;
  return { date: iso, minutes: Number(parts.hour) * 60 + Number(parts.minute), weekday: E.weekday(iso) };
}

/** Morgens: fehlt die Nacht noch bei Garmin? Dann soll die Morgenwache übernehmen (wache.py: 04:00–12:30). */
export const NIGHT_WATCH = [4 * 60, 12 * 60 + 30];

// Gültigkeitsfenster je Art (Ortszeit, Minuten). GitHub lässt viele geplante Läufe aus: Was fällig und
// noch nicht erledigt ist, holt der nächste Lauf im Fenster nach – Texte werden dabei frisch gerechnet.
export const WINDOWS = {
  morning: [NIGHT_WATCH[0], 14 * 60 + 30], // ab 11 Uhr als Kurzfassung (meist mit dem Mittag gebündelt)
  midday: [12 * 60, 14 * 60 + 30],
  afternoon: [14 * 60, 18 * 60 + 30],
  weekly: [14 * 60, 21 * 60],
  steps: [18 * 60, 20 * 60 + 30],
  evening: [20 * 60, 22 * 60 + 30], // Abendbericht
  bedtime: [19 * 60, 24 * 60], // genauer: bedtimeWindow
  monthly: [8 * 60, 21 * 60], // am Monatsersten
  year: [8 * 60, 21 * 60], // ab 1. Dezember, einmal im Jahr
};
const SHORT_FROM = 11 * 60; // ab hier wird der Morgenbericht zur Kurzfassung
const LATE_AFTERNOON = 17 * 60; // ab hier klingt der Trainings-Hinweis nach „heute noch“
export const MIDDAY_MAX_WEEK = 3; // höchstens so viele Mittags-Hinweise in 7 Tagen
const inWin = (m, [a, b]) => m >= a && m < b;
/** Monatserster? (dann kommt der Monatsrückblick) */
const firstOfMonth = (date) => date.slice(8, 10) === '01';
/** Jahres-Hinweis offen: im Dezember, solange er dieses Jahr noch nicht kam. */
const yearOpen = (sent, date) => date.slice(5, 7) === '12' && !String(sent?.year || '').startsWith(date.slice(0, 4));

/** Welche Arten der Nutzer bekommen möchte (Standard: alle). */
export const KINDS = {
  morning: 'Morgenbericht',
  evening: 'Abendbericht',
  midday: 'Bewegung & Stress mittags',
  afternoon: 'Trainingsziel am Nachmittag',
  steps: 'Schritte am Abend',
  bedtime: 'Schlafenszeit',
  weekly: 'Wochenbericht & Wochenziel',
  pad: 'Walking-Pad',
  monthly: 'Monats- & Jahresrückblick',
};
const wants = (state, kind) => state?.prefs?.[kind] !== false;
/** Im Krankheitsmodus pausiert: Bewegung/Stress mittags, Trainingsziel, Schritte (und freitags das Wochenziel). */
export const SICK_PAUSED = ['midday', 'afternoon', 'steps'];

function bedtimeWindow(model, now) {
  if (!model || model.empty) return false;
  const i = model.days.length - 1;
  if (model.days[i].date !== now.date) return false;
  const bed = E.bedtimePlan(model, i).bed; // relativ zu Mitternacht nach heute
  const rel = now.minutes - 1440;
  return rel >= bed - 75 && rel <= bed + 15;
}

// ------------------------------------------------------------------ Entscheidungen (rein, getestet)

export function needsNightWatch(model, now) {
  if (!inWin(now.minutes, NIGHT_WATCH)) return false;
  const last = model && !model.empty ? model.days[model.days.length - 1] : null;
  return !(last && last.date === now.date && last.sleep);
}

/**
 * Arten, die jetzt in ihrem Fenster liegen und heute noch offen sind (gewünscht, nicht erledigt).
 * Der Morgenbericht zählt erst, wenn die Nacht in den Daten ist (morningDone) – davor wartet die Wache.
 */
export function openKinds({ now, state, model }) {
  if (!state?.subscription) return [];
  const sent = state.sent || {};
  const sick = E.sickMode(state.pauses, now.date).on;
  const open = (k) => wants(state, k) && sent[k] !== now.date && inWin(now.minutes, WINDOWS[k]) && !(sick && SICK_PAUSED.includes(k));
  const out = ['midday', 'afternoon', 'steps', 'evening'].filter(open);
  if (state.morningDone === now.date && open('morning')) out.unshift('morning');
  if ((now.weekday === 0 || (now.weekday === 5 && !sick)) && open('weekly')) out.push('weekly');
  if (open('bedtime') && bedtimeWindow(model, now)) out.push('bedtime');
  if (firstOfMonth(now.date) && open('monthly')) out.push('monthly');
  if (wants(state, 'monthly') && yearOpen(sent, now.date) && inWin(now.minutes, WINDOWS.year)) out.push('year');
  return out;
}

/**
 * Was ein geplanter Lauf tun soll: Garmin abfragen (sync), die Morgenwache starten (watch) oder nichts.
 * Morgens ab 04:00 (wie die Wache): Fehlt die Nacht, wartet die Wache auf sie – kein voller Abruf.
 * Sonst nur mit Anlass: eine fällige, noch nicht erledigte Nachricht in ihrem Fenster.
 */
export function planRun({ now, state, model }) {
  if (inWin(now.minutes, NIGHT_WATCH) && state?.morningDone !== now.date) {
    if (needsNightWatch(model, now)) return { sync: false, watch: true, kind: 'morning', reason: 'Morgen: Nacht fehlt noch – Morgenwache starten' };
    return { sync: true, watch: false, kind: 'morning', reason: 'Morgen: neue Nacht abholen' };
  }
  if (!state?.subscription) return { sync: false, watch: false, reason: 'keine Benachrichtigungen eingerichtet' };
  const kinds = openKinds({ now, state, model });
  return kinds.length ? { sync: true, watch: false, kind: kinds[0], kinds, reason: `fällig: ${kinds.join(', ')}` } : { sync: false, watch: false, reason: 'nichts fällig' };
}

/**
 * Wie ein Lauf mit fälligen Nachrichten umgeht: „send“ (senden), „quiet“ (still abhaken – du hast die
 * App gerade offen) oder „off“ (Code-Push: gar nichts, auch nichts abhaken). Still nur, wenn die App
 * den Lauf gestartet hat (source=app, bei „Neu anmelden“ source=login). Zeitplan, Morgenwache,
 * Verlauf-Etappen, Diagnose, Kurzbefehl und Starts von Hand zählen wie geplante Läufe.
 */
export function notifyMode(event, inputs = {}) {
  if (event === 'push') return 'off';
  const source = String(inputs?.source || '').trim().toLowerCase();
  if (event === 'workflow_dispatch' && (source === 'app' || source === 'login')) return 'quiet';
  return 'send';
}

/** Ist dies ein geplanter Lauf (Zeitplan oder Kurzbefehl mit source=plan)? Dann entscheidet planRun. */
export function isPlanned(event, inputs = {}) {
  return event === 'schedule' || String(inputs?.source || '').trim().toLowerCase() === 'plan';
}

const round = (v) => Math.round(v);
const zoneWord = { green: 'Grün 💚', yellow: 'Gelb 💛', red: 'Rot ❤️' };
const de1 = (v) => v.toFixed(1).replace('.', ',');
const n0 = (v) => Math.round(v).toLocaleString('de-DE');

// ------------------------------------------------------------------ Mittags-Hinweis (persönlich)

const MOVE_STEPS = 300; // ab so vielen Schritten je 15 Min. gilt ein Abschnitt als Bewegung
const DAY_MS = 864e5;
const ageDays = (from, to) => Math.round((Date.parse(`${to}T12:00:00Z`) - Date.parse(`${from}T12:00:00Z`)) / DAY_MS);
const weekendDay = (iso) => [0, 6].includes(E.weekday(iso));
const stepSlots = (d) => (Array.isArray(d?.raw?.stepsDay) && d.raw.stepsDay.length === 96 ? d.raw.stepsDay : null);

/** 15-Minuten-Abschnitte mit Bewegung: viele Schritte oder eine Einheit (plus 15 Min. danach). */
export function movingSlots(d) {
  const out = new Set();
  stepSlots(d)?.forEach((n, k) => E.isNum(n) && n >= MOVE_STEPS && out.add(k));
  for (const a of d?.acts || []) {
    const start = E.parseClock(a?.start);
    if (start == null || !E.isNum(a.dur)) continue;
    for (let k = Math.floor(start / 15); k <= Math.floor((start + a.dur / 60 + 15) / 15) && k < 96; k++) out.add(k);
  }
  return out;
}

/** Mittlerer Stress zwischen ``from`` und ``to`` (Minuten) ohne Bewegungs-Abschnitte; unter 3 Werten: null. */
export function calmStress(d, from, to) {
  const moving = movingSlots(d);
  const pts = (d?.stressSeries || []).filter((p) => p[0] >= from && p[0] <= to && E.isNum(p[1]) && !moving.has(Math.floor(p[0] / 15)));
  return pts.length >= 3 ? E.mean(pts.map((p) => p[1])) : null;
}

/**
 * Stress der letzten Stunde gegen deine Basis: Median derselben Uhrzeit an den Vortagen (bis 14 Tage,
 * so lange liegt die Stress-Kurve vor), jeweils ohne Bewegung. Stufen wie auf der Uhr: ab 51 erhöht,
 * ab 76 hoch. Gemeldet wird ab „erhöht“ und mindestens 15 über deiner Basis; ohne Basis nur ab „hoch“.
 */
export function stressCheck(model, i, now) {
  const d = model.days[i];
  const from = now.minutes - 70;
  const value = calmStress(d, from, now.minutes);
  if (value == null) return null;
  const prev = [];
  for (let k = i - 1; k >= 0 && ageDays(model.days[k].date, d.date) <= 14; k--) {
    const v = calmStress(model.days[k], from, now.minutes);
    if (v != null) prev.push(v);
  }
  const base = prev.length >= 3 ? E.median(prev) : null;
  const level = value >= 76 ? 'hoch' : value >= 51 ? 'erhöht' : null;
  const high = base != null ? level != null && value - base >= 15 : level === 'hoch';
  return { value, base, level, high };
}

/**
 * Erwartete Schritte bis zur Uhrzeit: Median gleicher Wochentage der letzten 6 Wochen (Schritte je
 * 15 Min. von Garmin). Gibt es davon noch keine 3, der Median gleicher Tagesart (Werktag/Wochenende)
 * der letzten 3 Wochen. Tage ohne Uhr (unter 500 Schritte) zählen nicht. Zu wenig Verlauf: null.
 */
export function expectedSteps(model, i, minutes) {
  const d = model.days[i];
  const slots = Math.max(0, Math.min(96, Math.floor(minutes / 15)));
  const same = [];
  const kind = [];
  for (let k = i - 1; k >= 0; k--) {
    const x = model.days[k];
    const age = ageDays(x.date, d.date);
    if (age > 42) break;
    const s = stepSlots(x);
    if (!s) continue;
    const total = s.reduce((a, n) => a + (E.isNum(n) ? n : 0), 0);
    if (total < 500) continue;
    const upTo = s.slice(0, slots).reduce((a, n) => a + (E.isNum(n) ? n : 0), 0);
    if (E.weekday(x.date) === E.weekday(d.date)) same.push(upTo);
    if (age <= 21 && weekendDay(x.date) === weekendDay(d.date)) kind.push(upTo);
  }
  if (same.length >= 3) return E.median(same);
  if (kind.length >= 3) return E.median(kind);
  return null;
}

/** Mittags-Hinweis: Stress deutlich über deiner Basis, sonst deutlich weniger Schritte als sonst um diese Zeit. */
export function middayHint(model, i, now) {
  const d = model.days[i];
  const st = d.stats || {};
  const stress = stressCheck(model, i, now);
  if (stress?.high) {
    const base = stress.base != null ? ` Sonst um diese Zeit Ø ${round(stress.base)}.` : '';
    return { kind: 'midday', title: `Stress seit einer Stunde ${stress.level} (Ø ${round(stress.value)}) 😮‍💨`, body: `Gönn dir 2 Minuten: 4 Sekunden einatmen, 6 Sekunden ausatmen. Senkt Puls und Stress messbar.${base}`, tag: 'midday' };
  }
  const steps = E.isNum(st.steps) ? st.steps : null;
  if (steps == null) return null;
  const goal = E.isNum(st.stepGoal) && st.stepGoal > 0 ? st.stepGoal : 8000;
  const usual = expectedSteps(model, i, now.minutes);
  const tip = `Ein Spaziergang in der Mittagspause bringt dich auf Kurs zu deinem Ziel von ${n0(goal)} – 15 Minuten sind ca. 1.500 Schritte.`;
  if (usual != null) {
    // nur deutlich unter deinem Üblichen (unter 60 %) – ein normaler Bürotag löst nichts aus
    if (usual < 1000 || steps >= 0.6 * usual) return null;
    return { kind: 'midday', title: `Erst ${n0(steps)} Schritte heute 👟`, body: `Sonst bist du um diese Zeit bei etwa ${n0(Math.round(usual / 100) * 100)}. ${tip}`, tag: 'midday' };
  }
  // noch kein eigener Verlauf: wie bisher gegen dein Tagesziel
  if (steps >= goal * 0.35) return null;
  return { kind: 'midday', title: `Erst ${n0(steps)} Schritte heute 👟`, body: tip, tag: 'midday' };
}

/** Mittags-Hinweise der letzten 7 Tage (aus dem Push-Zustand). */
export const recentHints = (hints, date) => (Array.isArray(hints) ? hints : []).filter((x) => typeof x === 'string' && x >= E.addDays(date, -6) && x <= date);

/** Intensitätsminuten der aktuellen Woche (Mo–heute), wie Garmin sie zählt. */
function weekIntensity(model) {
  const days = model.days;
  const last = days[days.length - 1];
  const back = (E.weekday(last.date) + 6) % 7;
  let sum = 0;
  for (let k = Math.max(0, days.length - 1 - back); k < days.length; k++) {
    const st = days[k].stats || {};
    sum += (st.imMod || 0) + 2 * (st.imVig || 0);
  }
  return sum;
}

const pct = (v, ref) => (v != null && ref ? Math.round(100 * (v / ref - 1)) : null);
const signed = (n, unit = '') => `${n >= 0 ? '+' : '−'}${Math.abs(n)}${unit}`;
const zoneDot = { green: '💚', yellow: '💛', red: '❤️' };

/** Schlaf-Score als Satz (Puls' eigener Score, wie in der App): „Schlaf-Score 78 (hoch) – größter Abzug: …“. */
export function sleepScoreLine(d) {
  const sc = d?.sleepScore;
  if (!sc) return '';
  return `Schlaf-Score ${sc.value} (${sc.label})${sc.top && sc.top.minus >= 4 ? ` – größter Abzug: ${sc.top.why}` : ''}.`;
}

/** Morgenbericht als Push: Recovery, Nacht, Schlaf-Score, Körperwerte gegenüber deinem Normalbereich, Training, Schlafenszeit. */
export function morningReport(model, i = model.days.length - 1, { pauses = [] } = {}) {
  const d = model.days[i];
  const ill = d.ill?.level ?? 0;
  const sick = E.returnPlan(model, i, pauses);
  if (sick) return sickMorning(model, i, sick);
  const plan = T.trainingPlan(model, i, { labels: model.labels || {} });
  const lines = [];
  const sleep = d.sleepMin != null ? `Schlaf ${E.fmtDur(d.sleepMin)} Std.${d.perf != null ? ` (${round(d.perf)} % vom Bedarf)` : ''}` : '';
  const hrvBase = d.base?.hrv ? Math.exp(d.base.hrv.mean) : null;
  const hp = pct(d.hrv, hrvBase);
  const rd = d.rhr != null && d.base?.rhr ? round(d.rhr - d.base.rhr.mean) : null;
  const body = [d.hrv != null ? `HRV ${round(d.hrv)} ms${hp != null ? ` (${signed(hp, ' %')})` : ''}` : '', d.rhr != null ? `Ruhepuls ${round(d.rhr)}${rd != null ? ` (${signed(rd)})` : ''}` : ''].filter(Boolean).join(' · ');
  if (sleep) lines.push(sleep);
  const ss = sleepScoreLine(d);
  if (ss) lines.push(ss);
  if (body) lines.push(body);
  // Auffällige Körperwerte mit wahrscheinlicher Ursache vom Vortag (Alkohol/Reisen aus dem Abruf, harter Tag aus dem Strain)
  const bodyNote = ill < 2 && !d.alarm ? E.bodyLine(E.bodyValues(model, i)) : '';
  if (bodyNote) lines.push(bodyNote);
  let title;
  if (ill >= 2) {
    const sig = (d.ill.signals || []).filter((x) => ['rhr', 'hrv', 'resp', 'temp', 'spo2'].includes(x.key)).slice(0, 2).map((x) => x.text).join(', ');
    const p = d.ill.p != null ? ` · ${Math.round(d.ill.p * 100)} %` : '';
    const match = d.ill.match ? ` Sieht aus wie vor deinem Infekt am ${Number(d.ill.match.date.slice(8, 10))}.${Number(d.ill.match.date.slice(5, 7))}.` : '';
    title = `⚠️ Morgenbericht · Infekt-Frühwarnung ${E.ILL_LEVELS[ill]}${p}`;
    lines.unshift(`${sig ? `${sig}.` : ''}${match} ${ill >= 3 || d.alarm ? 'Heute Pause, viel trinken, früh schlafen.' : 'Heute nur locker – kein Gym-Volumen.'}`.trim());
  } else if (d.alarm) {
    title = `⚠️ Morgenbericht · Recovery ${d.recovery} %`;
    lines.unshift('Mehrere Körperwerte auffällig – heute schonen, viel trinken, früh schlafen.');
  } else {
    title = `☀️ Morgenbericht · Recovery ${d.recovery} % ${zoneDot[d.zone] || ''}`.trim();
    const line = plan.kind === 'done' ? `Training erledigt: ${plan.title.replace(/^Erledigt: /, '')}` : T.planLine(plan) ? `Training: ${T.planLine(plan)}` : '';
    if (line) lines.push(`${line}${d.target && plan.kind !== 'rest' && plan.kind !== 'done' ? ` · Ziel-Strain ${round(d.target.low)}–${round(d.target.high)}` : ''}`);
    if (ill === 1) lines.push(`Infekt-Risiko ${E.ILL_LEVELS[1]} – heute nicht ans Limit.`);
  }
  const bed = E.bedtimePlan(model, i)?.bed;
  if (bed != null) lines.push(`Heute ins Bett um ${E.fmtClock(bed)}.`);
  return { title, body: lines.join('\n') };
}

/** „Zurück zur Basis: Ruhepuls +5 bpm (bis +3), HRV −14 % (ab −10 %)“ – leer ohne Werte. */
export function baseLine(base) {
  const xs = (base?.items || []).filter((x) => x.key === 'rhr' || x.key === 'hrv');
  if (!xs.length) return '';
  return `Zurück zur Basis: ${xs.map((x) => `${x.label} ${x.text}${x.ok ? ' ✓' : ` (${x.goal})`}`).join(', ')}.`;
}

/**
 * Morgenbericht im Krankheitsmodus: Tag und Recovery, Rückkehr-Stufe, Abstand zur Basis, Schlaf (mit Score) und
 * Schlafenszeit – kein Trainingsziel.
 */
function sickMorning(model, i, sick) {
  const d = model.days[i];
  const stage = { rest: 'Heute Pause – Ruhe ist jetzt dein Training.', easy: '2 Tage ohne Symptome: heute locker in Zone 1–2 (20–30 Min.).', build: 'Werte zurück an deiner Basis: langsam steigern, erst halbe Dosis.' }[sick.stage];
  const lines = [stage];
  const bl = baseLine(sick.base);
  if (bl) lines.push(bl);
  if (d.sleepMin != null) lines.push(`Schlaf ${E.fmtDur(d.sleepMin)} Std.${d.perf != null ? ` (${round(d.perf)} % vom Bedarf)` : ''}`);
  const ss = sleepScoreLine(d);
  if (ss) lines.push(ss);
  const bed = E.bedtimePlan(model, i)?.bed;
  if (bed != null) lines.push(`Heute früh ins Bett: ${E.fmtClock(bed)}.`);
  const rec = d.recovery != null ? ` · Recovery ${d.recovery} %` : '';
  return { title: `🤒 Morgenbericht · Krankheitsmodus Tag ${sick.day}${rec}`, body: lines.join('\n') };
}

/** Kurzfassung des Morgenberichts (ab 11 Uhr, meist in der Mittags-Nachricht): Recovery, Schlaf, Training, Bett. */
export function morningShort(model, i = model.days.length - 1, { pauses = [] } = {}) {
  const d = model.days[i];
  const full = morningReport(model, i, { pauses });
  const ill = d.ill?.level ?? 0;
  const title = full.title.replace('Morgenbericht · ', '');
  const parts = [];
  if (E.sickMode(pauses, d.date).on) parts.push(full.body.split('\n')[0]);
  else if (ill >= 2 || d.alarm) parts.push(full.body.split('\n')[0]);
  else {
    if (d.sleepMin != null) parts.push(`Schlaf ${E.fmtDur(d.sleepMin)} Std.`);
    if (d.sleepScore) parts.push(`Schlaf-Score ${d.sleepScore.value}`);
    const plan = T.trainingPlan(model, i, { labels: model.labels || {} });
    const line = plan.kind === 'done' ? 'Training erledigt' : T.planLine(plan);
    if (line) parts.push(plan.kind === 'done' ? line : `Training: ${line}`);
  }
  const bed = E.bedtimePlan(model, i)?.bed;
  if (bed != null) parts.push(`ins Bett um ${E.fmtClock(bed)}`);
  return { title, body: parts.join(' · ') };
}

/** Abendbericht als Push: Training mit Sportart laut Garmin und Rückblick-Satz, Strain gegenüber Ziel, Schritte, Schlafenszeit (wie in der App). */
export function eveningReport(model, i = model.days.length - 1, now = null, { pauses = [] } = {}) {
  const d = model.days[i];
  const st = d.stats || {};
  const strain = d.strain ?? 0;
  const sick = E.sickMode(pauses, d.date);
  // Krankheitsmodus: kein Ziel-Strain
  const t = sick.on ? null : d.target;
  const state = !t ? '' : strain < t.low ? `unter Ziel ${round(t.low)}–${round(t.high)}` : strain <= t.high + 0.5 ? 'im Ziel ✓' : 'über dem Ziel';
  const title = `🌙 Abendbericht · Strain ${de1(strain)}${state ? ` ${state}` : ''}`;
  const lines = [];
  const acts = (d.acts || []).filter((a) => (a.dur || 0) >= 600);
  if (acts.length) {
    lines.push(
      `Training: ${acts
        .map((a) => {
          const meta = Sp.sportMeta(a)[0];
          return `${Sp.sportLabel(a)} ${Math.round(a.dur / 60)} Min.${meta ? ` · ${meta}` : ''}${a.avgHr ? ` · Ø ${a.avgHr} bpm` : ''}${E.isNum(a.rpe) ? ` · Anstrengung ${a.rpe}/10` : ''}`;
        })
        .join('; ')}`,
    );
    // Ein Satz zum Rückblick: Rekord, Jubiläum, Effizienz, Gym-Fortschritt oder Strain gegen den Schnitt
    // (ein Fehler im Rückblick darf den Bericht nicht kosten – dann eben ohne den Satz)
    let recap = '';
    try {
      const split = T.splitNamer(model, model.labels || {});
      recap = Sp.bestRecapLine(acts.map((a) => Sp.workoutRecap(model, a, { split })));
    } catch {
      recap = '';
    }
    if (recap) lines.push(recap);
  } else if (sick.on) {
    lines.push(`Krankheitsmodus, Tag ${sick.day}: Ruhe zählt – gut gemacht.`);
  } else {
    const plan = T.trainingPlan(model, i, { labels: model.labels || {} });
    lines.push(plan.kind === 'rest' ? 'Ruhetag wie geplant – gut für die Erholung.' : 'Heute kein Training – morgen ist es wieder fällig.');
  }
  const goal = E.isNum(st.stepGoal) && st.stepGoal > 0 ? st.stepGoal : 8000;
  if (E.isNum(st.steps) && !sick.on) lines.push(`${n0(st.steps)} von ${n0(goal)} Schritten${st.steps >= goal ? ' ✓' : ''}${E.isNum(st.stress) ? ` · Stress Ø ${round(st.stress)}` : ''}`);
  const ill = d.ill?.level ?? 0;
  if (ill >= 1) lines.push(`Infekt-Risiko ${E.ILL_LEVELS[ill]} – heute besonders früh schlafen, kein Alkohol.`);
  else if (d.rpeDrift) lines.push('Dein Training fühlt sich zuletzt härter an, als dein Puls zeigt – heute früh schlafen hilft.');
  const plan = E.bedtimePlan(model, i);
  const bt = E.bedtimeText(plan, now);
  lines.push(bt.key === 'plan' ? `Heute Nacht: ins Bett um ${E.fmtClock(plan.bed)} für ${E.fmtDur(plan.need.total)} Std. Schlaf.` : bt.line);
  return { title, body: lines.join('\n') };
}

/**
 * Sonntags-Wochenbericht: Urteil der Woche, Zielbilanz (Wochenziele aus der App, Alkohol aus den Störfaktoren der Daten –
 * das Tagebuch bleibt auf dem Gerät) und ein Vorschlag aus dem stärksten Hebel (P22, von der App verschlüsselt
 * mitgeschickt). Ohne Hebel: das Ziel, das am weitesten zurückliegt.
 */
export function weeklyReport(model, i, { goals = null, pauses = [], lever = null, conf = null } = {}) {
  const w = E.weeklyAssessment(model, i);
  if (w.current.recovery == null) return null;
  const lines = [`Ø Recovery ${round(w.current.recovery)} % · ${w.current.green} grüne Tage. ${w.verdict.text}`];
  const wg = goals ? E.weekGoals(model, i, goals, { pauses, conf }) : null;
  const bal = E.goalBalance(wg);
  if (bal) lines.push(bal);
  let tip = E.leverTip(lever);
  if (!tip && wg && !wg.allPaused) {
    const behind = wg.items.filter((x) => x.kind !== 'max' && x.due > 0 && x.done < (x.kind === 'week' ? x.goal : x.due)).sort((a, b) => a.done / (a.kind === 'week' ? a.goal : a.due) - b.done / (b.kind === 'week' ? b.goal : b.due))[0];
    if (behind) tip = `Nächste Woche zuerst: ${behind.label} (${behind.sub}).`;
  }
  if (tip) lines.push(tip);
  return { title: `Deine Woche: ${w.verdict.label}`, body: lines.join('\n') };
}

/** Monatsrückblick auf den Vormonat (am Monatsersten): grüne Tage, Training, beste Nacht, härtester Tag, Vergleich. */
export function monthlyMessage(model, now) {
  const ym = E.prevMonth(now.date.slice(0, 7));
  const t = E.monthRecapText(E.monthRecap(model, ym));
  return t ? { kind: 'monthly', ...t, tag: 'monthly', url: `${site}?tab=trends&open=monat` } : null;
}

/** Einmaliger Hinweis ab 1. Dezember: Der Jahresrückblick ist da (nur mit mindestens 3 Karten). */
export function yearMessage(model, now) {
  const year = E.reviewYear(now.date);
  const rv = E.yearReview(model, year);
  if (!rv || rv.cards.length < 3) return null;
  const names = rv.cards.slice(0, 4).map((c) => c.title);
  return { kind: 'year', title: `${rv.title} ist da ✨`, body: `Dein Jahresrückblick${rv.since ? ` ${rv.sub}` : ''}: ${names.join(', ')} und mehr – zum Durchwischen in Puls.`, tag: 'year', url: `${site}?open=jahr` };
}

/**
 * Was jetzt fällig ist: ``messages`` (zu senden) und ``checked`` (Arten, die heute geprüft sind und
 * nichts zu sagen haben – zählen als erledigt, damit nicht jeder Lauf erneut Garmin fragt).
 * ``sent`` je Art das Datum, an dem sie erledigt wurde · ``hints`` Daten der letzten Mittags-Hinweise ·
 * ``pauses`` Krankheitsmodus/Urlaub, ``goals`` Wochenziele, ``lever`` stärkster Hebel, ``conf`` Störfaktoren (aus den Daten).
 */
export function evaluate(model, now, sent = {}, prefs = {}, { hints = [], pauses = [], goals = null, lever = null, conf = null } = {}) {
  const out = [];
  const checked = [];
  if (!model || model.empty) return { messages: out, checked };
  const want = (k) => prefs?.[k] !== false;
  const due = (k) => want(k) && sent?.[k] !== now.date && inWin(now.minutes, WINDOWS[k]);
  const i = model.days.length - 1;
  const d = model.days[i];
  if (d.date !== now.date) return { messages: out, checked };
  const st = d.stats || {};
  const goal = E.isNum(st.stepGoal) && st.stepGoal > 0 ? st.stepGoal : 8000;
  const steps = E.isNum(st.steps) ? st.steps : null;
  // Krankheitsmodus: Bewegung, Trainingsziel, Schritte und das Freitags-Ziel pausieren (gelten als erledigt)
  const sick = E.sickMode(pauses, now.date).on;
  if (sick) for (const k of [...SICK_PAUSED, ...(now.weekday === 5 ? ['weekly'] : [])]) if (due(k)) checked.push(k);
  const live = (k) => due(k) && !(sick && (SICK_PAUSED.includes(k) || (k === 'weekly' && now.weekday === 5)));

  // Morgenbericht, sobald die Nacht da ist – ab 11 Uhr als Kurzfassung
  if (due('morning') && d.recovery != null) {
    const short = now.minutes >= SHORT_FROM;
    out.push({ kind: 'morning', ...(short ? morningShort(model, i, { pauses }) : morningReport(model, i, { pauses })), short, tag: 'morning', url: `${site}?tab=heute` });
  }

  // Mittag: Stress deutlich über deiner Basis? Sonst: deutlich weniger Bewegung als sonst? Höchstens 3 in 7 Tagen.
  if (live('midday')) {
    const capped = recentHints(hints, now.date).length >= MIDDAY_MAX_WEEK;
    const msg = capped ? null : middayHint(model, i, now);
    if (msg) out.push(msg);
    else if (capped || steps != null || d.stressSeries?.length) checked.push('midday');
  }

  // Nachmittag (14–18:30 Uhr): Trainingsziel – ab 17 Uhr als „heute noch“
  if (live('afternoon') && d.target) {
    const coach = E.buildCoach(model, i);
    const strain = d.strain ?? 0;
    const late = now.minutes >= LATE_AFTERNOON;
    let msg = null;
    if (d.alarm || d.zone === 'red') {
      if (strain > d.target.high) msg = { title: 'Genug für heute', body: `Strain ${de1(strain)} – an einem roten Tag ist jetzt Erholung dran.` };
    } else if (strain < d.target.low) {
      const z2 = coach.remaining.z2;
      msg = late
        ? { title: `Heute fehlen noch ${z2} Min. bis zu deinem Ziel 🏃`, body: `Strain bisher ${de1(strain)} von ${round(d.target.low)}–${round(d.target.high)}. ${coach.remaining.text} Klappt es heute nicht mehr, ist das okay – morgen geht es weiter.` }
        : { title: `Noch ${z2} Min. bis zu deinem Ziel 🏃`, body: `Strain bisher ${de1(strain)} von ${round(d.target.low)}–${round(d.target.high)}. ${coach.remaining.text}` };
    } else if (strain <= d.target.high) {
      msg = { title: 'Ziel-Strain erreicht 💪', body: `${de1(strain)} – perfekt im Zielbereich. Ab jetzt locker bleiben.` };
    }
    if (msg) out.push({ kind: 'afternoon', ...msg, tag: 'afternoon' });
    // Roter Tag, Strain noch im Rahmen: bis 17 Uhr offen lassen – „Genug für heute“ kann noch kommen
    else if (late || !(d.alarm || d.zone === 'red')) checked.push('afternoon');
  } else if (live('afternoon')) {
    // Ohne Nacht kein Ziel: nichts zu sagen – erledigt, sonst fragte jeder Lauf bis 18:30 erneut Garmin
    checked.push('afternoon');
  }

  // Freitag: Intensitätsminuten der Woche · Sonntag: Wochenbericht mit Zielbilanz und Vorschlag
  if (live('weekly') && (now.weekday === 5 || now.weekday === 0)) {
    let msg = null;
    if (now.weekday === 5) {
      const im = weekIntensity(model);
      if (im < 150) msg = { title: `Noch ${150 - im} Intensitätsminuten diese Woche`, body: `Bisher ${im} von 150. Am Wochenende z. B. ${Math.ceil((150 - im) / 2 / 5) * 5} Min. zügig Radfahren oder Joggen (zählt doppelt).` };
    } else {
      msg = weeklyReport(model, i, { goals, pauses, lever, conf });
    }
    if (msg) out.push({ kind: 'weekly', ...msg, tag: 'weekly' });
    else checked.push('weekly');
  }

  // Abendbericht: Bilanz des Tages und die Nacht (ohne Nacht heute gibt es nichts zu berichten)
  const evening = due('evening') && d.recovery != null;
  if (evening) out.push({ kind: 'evening', ...eveningReport(model, i, now, { pauses }), tag: 'evening', url: `${site}?tab=heute` });
  else if (due('evening')) checked.push('evening');

  // Früher Abend: Schritte (im Abendbericht stehen sie ohnehin – dann erledigt)
  if (live('steps') && steps != null) {
    if (evening) checked.push('steps');
    else if (steps < goal) {
      const left = goal - steps;
      out.push({ kind: 'steps', title: `Noch ${n0(left)} Schritte bis zu deinem Ziel 👟`, body: `${n0(steps)} von ${n0(goal)} – das sind ca. ${Math.max(5, Math.round(left / 100 / 5) * 5)} Min. Spazieren.`, tag: 'steps' });
    } else {
      out.push({ kind: 'steps', title: 'Schrittziel geschafft 🎉', body: `${n0(steps)} von ${n0(goal)} Schritten – stark!`, tag: 'steps' });
    }
  }

  // Schlafenszeit (kommt im selben Lauf der Abendbericht, steht sie dort schon – dann erledigt)
  if (want('bedtime') && sent?.bedtime !== now.date && bedtimeWindow(model, now)) {
    const plan = E.bedtimePlan(model, i);
    const t = E.bedtimeText(plan, now);
    if (evening) checked.push('bedtime');
    // until: nach der Schlafenszeit ist die Erinnerung veraltet (Lebensdauer beim Push-Dienst)
    else if (t.key === 'now') out.push({ kind: 'bedtime', title: 'Jetzt ins Bett 🌙', body: `Spätestens ${E.fmtClock(plan.late)} – geplant war ${E.fmtClock(plan.bed)} für ${E.fmtDur(plan.need.total)} Std. Schlaf.`, tag: 'bedtime', until: 1440 + plan.late });
    else out.push({ kind: 'bedtime', title: 'Zeit runterzufahren 🌙', body: `Ins Bett um ${E.fmtClock(plan.bed)} für ${E.fmtDur(plan.need.total)} Std. Schlaf (spätestens ${E.fmtClock(plan.late)}).`, tag: 'bedtime', until: 1440 + plan.bed + 15 });
  }

  // Monatserster: Rückblick auf den Vormonat (genau einmal; ohne Daten im Vormonat gilt er als erledigt)
  if (firstOfMonth(now.date) && due('monthly')) {
    const msg = monthlyMessage(model, now);
    if (msg) out.push(msg);
    else checked.push('monthly');
  }
  // Ab 1. Dezember: einmal im Jahr der Hinweis auf „Dein <Jahr>“ (gehört zur Auswahl „Monat & Jahr“)
  if (want('monthly') && yearOpen(sent, now.date) && inWin(now.minutes, WINDOWS.year)) {
    const msg = yearMessage(model, now);
    if (msg) out.push(msg);
    else checked.push('year');
  }
  return { messages: out, checked };
}

/** Welche Nachrichten jetzt fällig sind (ohne Bündeln). */
export function dueMessages(model, now, sent = {}, prefs = {}, opts = {}) {
  return evaluate(model, now, sent, prefs, opts).messages;
}

// Reihenfolge im Bündel: die Kurzfassung des Morgens hängt hinter dem Mittags-Hinweis
const ORDER = { morning: 0, midday: 1, afternoon: 3, weekly: 4, monthly: 5, year: 6, steps: 7, evening: 8, bedtime: 9 };
const rank = (m) => (m.kind === 'morning' && m.short ? 2 : (ORDER[m.kind] ?? 10));
// Ende der Gültigkeit (Minuten Ortszeit): eigenes „until“, sonst das Ende des Fensters der Art
const endOf = (m) => (E.isNum(m?.until) ? m.until : WINDOWS[m?.kind]?.[1] ?? null);

/** Mehrere fällige Nachrichten eines Laufs als eine: Titel der wichtigsten, darunter die übrigen. */
export function bundle(msgs) {
  const list = [...(msgs || [])].sort((a, b) => rank(a) - rank(b));
  if (list.length <= 1) return list[0] || null;
  const [head, ...rest] = list;
  return {
    kind: 'bundle',
    kinds: list.map((m) => m.kind),
    title: head.title,
    body: [head.body, ...rest.map((m) => [m.title, m.body].filter(Boolean).join('\n'))].filter(Boolean).join('\n\n'),
    tag: head.tag,
    until: Math.max(...list.map((m) => endOf(m) ?? 0)),
    ...(list.find((m) => m.url) ? { url: list.find((m) => m.url).url } : {}),
  };
}

/** Wie lange der Push-Dienst eine Nachricht aufheben darf: bis zum Ende ihres Fensters (30 Min. bis 6 Std.). */
export function ttlFor(msg, now) {
  const end = endOf(msg) ?? now.minutes + 360;
  return Math.max(30 * 60, Math.min(6 * 3600, (end - now.minutes) * 60));
}

/** Bestätigung, wenn der iPhone-Kurzbefehl neue Walking-Pad-Schritte geschickt hat. */
export function padMessage(model, now, seen = 0, prefs = {}) {
  if (!model || model.empty || prefs?.pad === false) return null;
  const d = model.days[model.days.length - 1];
  if (d.date !== now.date || !d.pad || d.pad.total <= (seen || 0)) return null;
  const st = d.stats || {};
  const goal = E.isNum(st.stepGoal) && st.stepGoal > 0 ? st.stepGoal : 8000;
  let body = '';
  if (E.isNum(st.steps)) body = st.steps >= goal ? `Heute insgesamt ${n0(st.steps)} von ${n0(goal)} – Ziel geschafft 🎉` : `Heute insgesamt ${n0(st.steps)} von ${n0(goal)} – noch ${n0(goal - st.steps)}.`;
  if (d.pad.added <= 0) body = `Deine Uhr hatte sie schon mitgezählt. ${body}`.trim();
  return { kind: 'pad', title: `👟 Walking-Pad: ${n0(d.pad.total)} Schritte heute`, body, tag: 'pad', total: d.pad.total };
}

// ------------------------------------------------------------------ Ablauf in GitHub Actions

function validSubscription(sub) {
  return sub && typeof sub.endpoint === 'string' && sub.endpoint.startsWith('https://') && sub.keys && typeof sub.keys.p256dh === 'string' && typeof sub.keys.auth === 'string';
}

function eventInputs() {
  const p = process.env.GITHUB_EVENT_PATH;
  if (!p || !fs.existsSync(p)) return {};
  try {
    return JSON.parse(fs.readFileSync(p, 'utf8')).inputs || {};
  } catch {
    return {};
  }
}

/** Erst in eine Hilfsdatei schreiben, dann umbenennen – bricht der Lauf ab, bleibt die alte Datei ganz. */
export function writeAtomic(file, text) {
  const tmp = `${file}.tmp-${process.pid}`;
  try {
    fs.writeFileSync(tmp, text);
    fs.renameSync(tmp, file);
  } finally {
    if (fs.existsSync(tmp)) fs.rmSync(tmp, { force: true });
  }
}

// Abgeleitete Schlüssel je Salt merken: data.enc.json und der Zustand der App teilen sich einen
const keys = new Map();
async function openWith(box, pass) {
  const id = `${box.salt}|${box.iter}`;
  const { data, cache } = await openBox(box, pass, keys.get(id) || null);
  keys.set(id, cache);
  return { data, cache };
}

/** data.enc.json aus dem Zwischenspeicher: { data, cache } oder null (fehlt). Nicht lesbar: Fehler. */
export async function readStore(cacheDir, pass) {
  const file = path.join(cacheDir, 'data.enc.json');
  if (!fs.existsSync(file)) return null;
  const { data, cache } = await openWith(JSON.parse(fs.readFileSync(file, 'utf8')), pass);
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('kein Objekt');
  return { data, cache };
}

/** Zustand der Benachrichtigungen: zuerst push.enc.json, sonst die Sicherung in den Daten. */
export async function loadState(cacheDir, pass, store = null) {
  const file = path.join(cacheDir, 'push.enc.json');
  if (fs.existsSync(file)) {
    try {
      const state = await unseal(JSON.parse(fs.readFileSync(file, 'utf8')), pass);
      if (state?.vapid) return { state, from: 'cache' };
    } catch {
      log('Benachrichtigungen: Zwischenspeicher nicht lesbar.');
    }
  }
  const backup = store?.data?.push;
  if (backup && typeof backup === 'object') {
    try {
      const { data } = await openWith(backup, pass);
      if (data?.vapid) return { state: data, from: 'data' };
    } catch {
      log('Benachrichtigungen: Sicherung in den Daten nicht lesbar.');
    }
  }
  return { state: null, from: null };
}

/**
 * Dürfen neue Schlüssel erzeugt werden? Nur, wenn es nirgends einen Zustand gibt – neue Schlüssel
 * machen jedes bestehende Abo ungültig. Sind die Daten da (ohne Sicherung), gab es keinen. Fehlen
 * sie, weil der Abruf gerade nicht laden konnte, fragt Puls die Seite: Gibt es dort push.json, wird
 * nichts angelegt.
 */
export async function mayCreateKeys({ store, storeBroken, siteUrl = process.env.PULS_SITE_URL, fetchFn = globalThis.fetch }) {
  if (storeBroken) return false;
  if (store) return !store.data?.push; // Sicherung da, aber nicht lesbar: lieber nichts überschreiben
  if (!siteUrl) return true;
  try {
    const res = await fetchFn(`${siteUrl.replace(/\/$/, '')}/push.json?t=${Date.now()}`, { signal: AbortSignal.timeout(20000) });
    if (res.status === 404) return true;
    return false;
  } catch {
    return false;
  }
}

/** Zustand der App (Eingabe „illness“, verschlüsselt, Format v2) – oder null. */
export async function readAppState(raw, pass) {
  const text = String(raw || '').trim();
  if (!text) return null;
  try {
    const { data } = await openWith(JSON.parse(text), pass);
    return data && data.v === 2 ? data : null; // ältere Apps: nur Infekt-Angaben (übernimmt der Abruf)
  } catch {
    log('Benachrichtigungen: Zustand der App nicht lesbar.');
    return null;
  }
}

const HASH = /^[0-9a-f]{8,64}$/;
const cleanPrefs = (prefs) => Object.fromEntries(Object.keys(KINDS).map((k) => [k, prefs?.[k] !== false]));

/** Einstellungen fürs Modell: aus den Daten (vom Abruf gespeichert), sonst wie früher aus dem Push-Zustand. */
export function settingsFor(data, state) {
  const s = data?.settings;
  return s && typeof s === 'object' && !Array.isArray(s) ? s : state?.settings || {};
}
export function prefsFor(data, state) {
  const p = data?.pushPrefs;
  return p && typeof p === 'object' && !Array.isArray(p) ? cleanPrefs(p) : state?.prefs;
}

/** Pausen (Krankheitsmodus, Urlaub) und Wochenziele: aus den Daten – dort legt der Abruf den Zustand der App ab. */
export const pausesFor = (data) => E.cleanPauses(data?.pauses);
export function goalsFor(data) {
  const g = data?.goals;
  return g && typeof g === 'object' && !Array.isArray(g) ? E.normGoals(g) : null;
}
/** Störfaktoren aus den Daten (Alkohol, unterwegs) – das Tagebuch selbst bleibt auf dem Gerät. */
export function confFor(data) {
  const c = data?.illness?.conf;
  return c && typeof c === 'object' && !Array.isArray(c) ? c : null;
}
/** Stärkster Hebel aus dem App-Zustand (nur Name, Effekt in %, Zielgröße) – oder null. */
export function cleanLever(raw) {
  if (!raw || typeof raw !== 'object' || typeof raw.label !== 'string' || !E.isNum(raw.v) || Math.abs(raw.v) > 300) return null;
  const label = raw.label.replace(/[\u0000-\u001f]/g, '').trim().slice(0, 40);
  return label ? { label, v: Math.round(raw.v * 10) / 10, what: raw.what === 'Recovery' ? 'Recovery' : 'HRV' } : null;
}

/**
 * Anstrengung je Einheit aus dem App-Zustand übernehmen: neue Angaben ergänzen die alten (mehrere Geräte),
 * behalten werden nur Einheiten, die es in den Daten noch gibt. Bleibt verschlüsselt im Push-Zustand.
 */
export function mergeRpe(prev, incoming, data = null) {
  const out = { ...E.cleanRpe(prev), ...E.cleanRpe(incoming) };
  const days = data?.days && typeof data.days === 'object' ? Object.values(data.days) : null;
  if (!days) return out;
  const ids = new Set(days.flatMap((d) => (Array.isArray(d?.acts) ? d.acts : []).map((a) => String(a?.id))));
  return Object.fromEntries(Object.entries(out).filter(([id]) => ids.has(id)));
}
/** Daten fürs Modell – mit deinen Anstrengungen (zählen für die Gym-Last wie in der App). */
export function withRpe(data, state) {
  const rpe = E.cleanRpe(state?.rpe);
  return data && Object.keys(rpe).length ? { ...data, rpe } : data;
}

/** Auswertung wie in der App – mit denselben Einstellungen. */
export function modelFrom(data, settings) {
  if (!data) return null;
  const model = E.analyze(data, settings || {});
  if (!model.empty) model.labels = data.labels || {};
  return model;
}

/**
 * Push-Zustand als Sicherung in data.enc.json legen und das Abo in status.ack bestätigen.
 * Geschrieben wird nur, wenn sich etwas geändert hat. Salt und Schlüssel bleiben (die App muss nicht neu rechnen).
 */
export async function saveToStore(cacheDir, store, state, pass) {
  const data = store.data;
  let old = null;
  try {
    old = data.push ? JSON.stringify((await openWith(data.push, pass)).data) : null;
  } catch {
    old = null;
  }
  const status = data.status && typeof data.status === 'object' && !Array.isArray(data.status) ? data.status : {};
  const before = JSON.stringify(status.ack || {});
  const ack = { ...(status.ack && typeof status.ack === 'object' ? status.ack : {}) };
  // subHash: dieses Abo ist gespeichert · subBad: dieses Abo hat der Push-Dienst abgelehnt (App abonniert neu)
  for (const [key, value] of [['subHash', state.subscription ? state.subHash : null], ['subBad', state.subscription ? null : state.subBad]]) {
    if (HASH.test(String(value || ''))) ack[key] = value;
    else delete ack[key];
  }
  if (old === JSON.stringify(state) && JSON.stringify(ack) === before) return false;
  data.push = await sealBox(state, store.cache);
  data.status = status;
  if (Object.keys(ack).length) status.ack = ack;
  else delete status.ack;
  // Gepackt (v2) wie vom Abruf – sonst wüchse die Datei bis zum nächsten Abruf auf das Siebenfache
  writeAtomic(path.join(cacheDir, 'data.enc.json'), JSON.stringify(await sealBox(data, store.cache, { zip: true })));
  return true;
}

// ---------------------------------------------------------------- Widget-Datei (für Scriptable)

/** Name der Widget-Datei: w-<HMAC(Passwort)>.json – die App rechnet denselben Namen aus. */
export const widgetFileName = (pass) => `w-${crypto.createHmac('sha256', pass).update('puls-widget-v1').digest('hex').slice(0, 24)}.json`;

/** Verschlüsseln wie in app/widget.js beschrieben (HMAC-SHA256-Schlüsselstrom + MAC). */
export function sealWidget(obj, pass) {
  const key = crypto.createHmac('sha256', pass).update('puls-widget-key-v1').digest();
  const iv = crypto.randomBytes(16);
  const pt = Buffer.from(JSON.stringify(obj), 'utf8');
  const ct = Buffer.alloc(pt.length);
  for (let blk = 0; blk * 32 < pt.length; blk++) {
    const seed = Buffer.concat([iv, Buffer.from([(blk >>> 24) & 255, (blk >>> 16) & 255, (blk >>> 8) & 255, blk & 255])]);
    const ks = crypto.createHmac('sha256', key).update(seed).digest();
    for (let j = 0; j < 32 && blk * 32 + j < pt.length; j++) ct[blk * 32 + j] = pt[blk * 32 + j] ^ ks[j];
  }
  const mac = crypto.createHmac('sha256', key).update(Buffer.concat([iv, ct])).digest();
  return { v: 1, iv: iv.toString('base64'), ct: ct.toString('base64'), mac: mac.toString('base64') };
}

/** Was das Widget zeigt: Ringe, Körperwerte, Training heute, Woche, Infekt-Stufe, Serie – nur Kennzahlen. */
export function widgetPayload(model, { pauses = [], conf = null } = {}) {
  const i = model.days.length - 1;
  const d = model.days[i];
  const labels = model.labels || {};
  const sick = E.returnPlan(model, i, pauses);
  const plan = T.trainingPlan(model, i, { labels, sick });
  // Längste laufende Serie ohne Tagebuch (Im Ziel, Pünktlich im Bett) – fürs Flammen-Symbol
  let streak = null;
  try {
    const st = E.streaks(model, i, { pauses, conf });
    streak = st.best && st.best.n > 0 ? { n: st.best.n, k: st.best.key, p: st.paused ? 1 : 0 } : null;
  } catch {
    streak = null;
  }
  const wk = T.trainingWeek(model, i, labels);
  // Schlafenszeit und Bedarf für heute Nacht: dieselbe Rechnung wie in der App (bedtimePlan)
  const sp = E.bedtimePlan(model, i);
  const bed = d.recovery != null ? sp.bed : null;
  const short = sick ? (plan.kind === 'rest' ? 'Pause' : sick.stage === 'easy' ? 'Locker Z1–2' : 'Steigern') : plan.kind === 'rest' ? 'Pause' : plan.kind === 'bike' ? `Rad ${plan.min} Min.` : plan.kind === 'gym' ? plan.title.replace(' · ', ' ') : plan.kind === 'done' ? 'Training erledigt' : '';
  const sub = plan.kind === 'bike' ? plan.sub.replace(', längere Anstiege gern kräftig', '') : plan.kind === 'gym' ? plan.volume : (plan.sub || '').split(' – ')[0];
  const lvl = d.ill?.level ?? 0;
  const r0 = (v) => (v == null || !Number.isFinite(v) ? null : Math.round(v));
  const r1 = (v) => (v == null || !Number.isFinite(v) ? null : Math.round(v * 10) / 10);
  const st = d.stats || {};
  const prev = i > 0 ? model.days[i - 1] : null;
  const WD = ['Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa', 'So'];
  return {
    v: 2,
    date: d.date,
    at: model.generated,
    recovery: d.recovery,
    zone: d.zone,
    recY: prev?.recovery ?? null,
    sleep: d.perf == null ? null : Math.round(d.perf),
    sleepScore: d.sleepScore ? d.sleepScore.value : null, // Puls' eigener Schlaf-Score (0–100)
    sleepMin: r0(d.sleepMin),
    needMin: r0(sp.need.total),
    strain: r1(d.strain),
    target: d.target && !sick ? [d.target.low, d.target.high] : null, // Krankheitsmodus: Strain-Ziel pausiert
    hrv: r0(d.hrv),
    hrvBase: d.base?.hrv ? r0(Math.exp(d.base.hrv.mean)) : null,
    rhr: r0(d.rhr),
    rhrBase: d.base?.rhr ? r0(d.base.rhr.mean) : null,
    steps: r0(st.steps),
    stepGoal: r0(st.stepGoal),
    stress: r0(st.stress),
    plan: (plan.kind === 'none' || plan.kind === 'free') && !sick ? null : { title: plan.title, sub, short, kind: plan.kind === 'free' ? 'rest' : plan.kind },
    ill: { level: lvl, label: E.ILL_LEVELS[lvl] },
    sick: sick ? { day: sick.day, stage: sick.stage } : null,
    streak,
    bed: bed != null ? E.fmtClock(bed) : null,
    // fürs Widget: „Jetzt ins Bett“ und „Noch … Schlaf möglich“ mit derselben Funktion wie die App (bedtimeStatus)
    bp: bed != null ? { date: sp.date, bed: sp.bed, late: sp.late, wake: sp.wake, eff: Math.round(sp.eff * 1000) / 1000 } : null,
    week: `${wk.count} ${wk.count === 1 ? 'Training' : 'Trainings'}${Object.keys(wk.byLabel).length ? ` (${Object.entries(wk.byLabel).map(([k, n]) => `${n}× ${k}`).join(', ')})` : ''}`,
    wkPrev: wk.prevCount,
    wk: wk.days.map((x, k) => {
      const idx = model.index[x.date];
      const s0 = x.sessions[0];
      return { d: WD[k], z: idx != null ? model.days[idx].zone || null : null, k: s0?.kind || null, l: s0 ? s0.label : null, n: x.sessions.length, f: x.future, t: x.date === d.date };
    }),
  };
}

function writeWidget(cacheDir, pass, model, opts) {
  const name = widgetFileName(pass);
  for (const f of fs.readdirSync(cacheDir)) if (/^w-[0-9a-f]+\.json$/.test(f) && f !== name) fs.unlinkSync(path.join(cacheDir, f));
  writeAtomic(path.join(cacheDir, name), JSON.stringify(sealWidget(widgetPayload(model, opts), pass)));
  log('Widget-Datei aktualisiert.');
}

function setOutput(key, value) {
  if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, `${key}=${value}\n`);
}

async function plan(cacheDir, pass) {
  if (!isPlanned(process.env.GITHUB_EVENT_NAME, eventInputs())) {
    setOutput('sync', 'true');
    setOutput('watch', 'false');
    log('Lauf: von der App oder von Hand gestartet.');
    return;
  }
  let store = null;
  try {
    store = pass ? await readStore(cacheDir, pass) : null;
  } catch {
    store = null;
  }
  const { state } = pass ? await loadState(cacheDir, pass, store) : { state: null };
  let model = null;
  try {
    model = modelFrom(withRpe(store?.data, state), settingsFor(store?.data, state));
  } catch {
    model = null;
  }
  const decision = planRun({ now: localNow(), state: state && { ...state, prefs: prefsFor(store?.data, state), pauses: pausesFor(store?.data) }, model });
  setOutput('sync', decision.sync ? 'true' : 'false');
  setOutput('watch', decision.watch ? 'true' : 'false');
  // Ohne Grund: der verrät im öffentlichen Log, welche Nachricht fällig ist
  log(`Geplanter Lauf: ${decision.sync ? 'Garmin abfragen' : decision.watch ? 'Morgenwache starten' : 'nichts zu tun'}.`);
}

const TEST_MSG = { kind: 'test', title: 'Puls ✓', body: 'Benachrichtigungen sind aktiv: morgens dein Morgenbericht, tagsüber Bewegung und Training, abends dein Abendbericht und die Schlaf-Erinnerung.', tag: 'test' };

async function send(cacheDir, pass) {
  const { default: webpush } = await import('web-push');
  fs.mkdirSync(cacheDir, { recursive: true });
  let store = null;
  let storeBroken = false;
  try {
    store = await readStore(cacheDir, pass);
  } catch {
    storeBroken = true;
    log('Benachrichtigungen: Daten nicht lesbar.');
  }
  let { state, from } = await loadState(cacheDir, pass, store);
  if (from === 'data') log('Benachrichtigungen: Zustand aus den Daten wiederhergestellt.');
  if (!state) {
    // Neue Schlüssel machen jedes Abo ungültig – deshalb nur, wenn es nirgends einen Zustand gibt
    if (!(await mayCreateKeys({ store, storeBroken }))) {
      log('Benachrichtigungen: bisheriger Zustand gerade nicht ladbar – nichts geändert.');
      return;
    }
    state = { vapid: webpush.generateVAPIDKeys(), subscription: null, settings: {}, sent: {} };
    log('Benachrichtigungen: neue Schlüssel erzeugt.');
  }
  state.sent ||= {};
  writeAtomic(path.join(cacheDir, 'push-public.json'), JSON.stringify({ publicKey: state.vapid.publicKey }));
  webpush.setVapidDetails(site, state.vapid.publicKey, state.vapid.privateKey);

  // Ins Log nur die Anzahl, nie die Art (sonst sieht man z. B., ob mittags Stress oder Bewegung kam)
  let sentCount = 0;
  const push = async (msg, ttl = 6 * 3600) => {
    try {
      await webpush.sendNotification(state.subscription, JSON.stringify({ url: site, ...msg }), { TTL: ttl, urgency: 'normal' });
      sentCount++;
      return true;
    } catch (err) {
      if (err?.statusCode === 404 || err?.statusCode === 410) {
        log('Benachrichtigungen: Abo abgelaufen – entfernt.');
        state.subBad = state.subHash || null;
        state.subscription = null;
        state.subHash = null;
      } else {
        log(`Benachrichtigung fehlgeschlagen (${err?.statusCode || err?.name || 'Fehler'}).`);
      }
      return false;
    }
  };
  /** Neues Abo übernehmen; eine Test-Nachricht nur, wenn es wirklich neu ist. */
  const subscribe = async (sub, hash) => {
    const same = state.subscription?.endpoint === sub.endpoint && state.subscription?.keys?.auth === sub.keys.auth;
    state.subscription = sub;
    state.subHash = HASH.test(String(hash || '')) ? hash : null;
    state.subBad = null;
    log('Benachrichtigungen: Abo gespeichert.');
    if (!same) await push(TEST_MSG);
  };

  const inputs = eventInputs();
  const walkRun = !!String(inputs.walk || '').trim();
  // Zustand der App (verschlüsselt): Einstellungen, Push-Auswahl, Abo
  const app = await readAppState(inputs.illness, pass);
  if (app?.set && typeof app.set === 'object') {
    if (app.set.settings && typeof app.set.settings === 'object') state.settings = app.set.settings;
    state.prefs = cleanPrefs(app.set.prefs);
  }
  if (app?.rpe && typeof app.rpe === 'object' && !Array.isArray(app.rpe)) state.rpe = mergeRpe(state.rpe, app.rpe, store?.data);
  // stärkster Hebel für den Sonntags-Bericht (null: keiner mehr)
  if (app && 'lever' in app) state.lever = cleanLever(app.lever);
  if (app?.sub) {
    if (validSubscription(app.sub)) await subscribe(app.sub, app.h?.sub);
    else log('Benachrichtigungen: übergebenes Abo ist ungültig.');
  }
  // Ältere App-Versionen schicken Abo und Auswahl noch unverschlüsselt
  const raw = String(inputs.push_subscription || '').trim();
  if (raw) {
    try {
      const parsed = JSON.parse(raw);
      if (parsed.settings && typeof parsed.settings === 'object') state.settings = parsed.settings;
      if (parsed.prefs && typeof parsed.prefs === 'object') {
        state.prefs = cleanPrefs(parsed.prefs);
        log('Benachrichtigungen: Auswahl gespeichert.');
      }
      if (parsed.subscription || parsed.endpoint) {
        const sub = parsed.subscription || parsed;
        if (!validSubscription(sub)) throw new Error('ungültig');
        await subscribe(sub, null);
      }
    } catch {
      log('Benachrichtigungen: übergebenes Abo ist ungültig.');
    }
  }

  try {
    const model = modelFrom(withRpe(store?.data, state), settingsFor(store?.data, state));
    const prefs = prefsFor(store?.data, state);
    const pauses = pausesFor(store?.data);
    const conf = confFor(store?.data);
    const now = localNow();
    const last = model && !model.empty ? model.days[model.days.length - 1] : null;
    if (last && last.date === now.date && last.recovery != null) state.morningDone = now.date;
    // send: senden · quiet: App ist offen, nur abhaken · off: Code-Push, gar nichts (siehe notifyMode)
    const mode = notifyMode(process.env.GITHUB_EVENT_NAME, inputs);
    const fromWatch = inputs.source === 'wache';
    const watch = !fromWatch && !walkRun && mode !== 'off' && needsNightWatch(model, now);
    setOutput('wait_night', watch ? 'true' : 'false');
    if (watch) log('Morgen: Nacht noch nicht bei Garmin – die Morgenwache übernimmt.');
    if (walkRun) {
      // Vom Kurzbefehl nach dem Laufen: nur die Walking-Pad-Bestätigung, sonst nichts abhaken.
      const msg = padMessage(model, now, state.padSeen?.[now.date], prefs);
      if (msg) {
        const ok = state.subscription ? await push(msg) : true;
        if (ok) state.padSeen = { [now.date]: msg.total };
        if (ok && state.subscription && inWin(now.minutes, WINDOWS.steps)) state.sent.steps = now.date;
      }
    }
    if (model && !model.empty) {
      try {
        writeWidget(cacheDir, pass, model, { pauses, conf });
      } catch (err) {
        log(`Widget-Datei nicht geschrieben (${err?.name || 'Fehler'}).`);
      }
    }
    if (!walkRun && mode !== 'off') {
      const { messages, checked } = evaluate(model, now, state.sent, prefs, { hints: state.midHints, pauses, goals: goalsFor(store?.data), lever: state.lever, conf });
      // Mehrere fällige Nachrichten gehen als eine raus. Wer die App gerade offen hat, sieht alles schon:
      // dann nur als erledigt merken.
      let ok = true;
      if (messages.length && mode === 'send' && state.subscription) {
        const msg = bundle(messages);
        ok = await push(msg, ttlFor(msg, now));
        if (ok && messages.some((x) => x.kind === 'midday')) state.midHints = [...recentHints(state.midHints, now.date), now.date];
      }
      if (ok) for (const x of messages) state.sent[x.kind] = now.date;
      for (const kind of checked) state.sent[kind] = now.date;
    }
  } catch (err) {
    log(`Benachrichtigungen: Daten nicht auswertbar (${err?.message || err}).`);
  }

  log(`${sentCount} Nachricht(en) gesendet.`);
  writeAtomic(path.join(cacheDir, 'push.enc.json'), JSON.stringify(await seal(state, pass)));
  // Sicherung in den Daten (falls der Zwischenspeicher fehlt) und Bestätigung des Abos für die App
  if (store) {
    try {
      if (await saveToStore(cacheDir, store, state, pass)) log('Benachrichtigungen: Sicherung in den Daten aktualisiert.');
    } catch (err) {
      log(`Benachrichtigungen: Sicherung in den Daten nicht geschrieben (${err?.name || 'Fehler'}).`);
    }
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const [cmd, cacheDir = '.puls-cache'] = process.argv.slice(2);
  const pass = process.env.DATA_PASSPHRASE;
  const run = cmd === 'plan' ? plan : send;
  if (!pass && cmd !== 'plan') {
    log('Benachrichtigungen: kein DATA_PASSPHRASE – übersprungen.');
  } else {
    run(cacheDir, pass).catch((err) => {
      log(`Benachrichtigungen: Fehler (${err?.message || err}).`);
      if (cmd === 'plan') setOutput('sync', 'true');
    });
  }
}
