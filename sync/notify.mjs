// Zeitplan-Entscheidung und Benachrichtigungen aufs iPhone (Web Push) – läuft in GitHub Actions.
//
//   node sync/notify.mjs plan .puls-cache   → entscheidet, ob ein geplanter Lauf Garmin abfragen soll
//   node sync/notify.mjs send .puls-cache   → verschickt fällige Benachrichtigungen
//
// Nachrichten (je höchstens einmal am Tag, nur wenn es etwas zu sagen gibt):
//   morning   – Morgenbericht, sobald die neue Nacht da ist: Recovery, Schlaf, HRV, Training, Schlafenszeit
//   evening   – Abendbericht (20–22:30 Uhr): Training mit Sportart, Strain gegenüber Ziel, Schritte, Schlafenszeit
//   midday    – Stress seit einer Stunde hoch, sonst: noch kaum Schritte
//   afternoon – Trainingsziel: wie viel noch fehlt oder „erreicht“; Energie niedrig
//   weekly    – freitags Intensitätsminuten der Woche, sonntags Wochenbericht
//   steps     – früher Abend: noch fehlende Schritte oder „geschafft“
//   bedtime   – kurz vor der empfohlenen Schlafenszeit
//   pad       – nach dem Walking-Pad (vom iPhone-Kurzbefehl): Schritte heute
// Schlüssel, Abo und Versandstatus liegen verschlüsselt im Zwischenspeicher (push.enc.json) und als
// Sicherung zusätzlich verschlüsselt in data.enc.json (Feld „push“): Fehlt der Zwischenspeicher, geht
// es mit denselben Schlüsseln weiter. Neue Schlüssel gibt es nur, wenn es nirgends einen Zustand gibt.
// Einstellungen und Push-Auswahl kommen aus den Daten (dort legt der Abruf den Zustand der App ab).
// Im Log stehen keine Gesundheitswerte, Daten oder Nachrichten-Arten – nur Anzahlen.

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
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

async function aesKey(passphrase, salt, iterations) {
  const material = await crypto.subtle.importKey('raw', new TextEncoder().encode(passphrase), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'PBKDF2', salt, iterations, hash: 'SHA-256' }, material, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}
export async function seal(obj, passphrase, iterations = 200_000) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await aesKey(passphrase, salt, iterations);
  const data = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(JSON.stringify(obj)));
  return { v: 1, alg: 'AES-256-GCM', kdf: 'PBKDF2-SHA256', iter: iterations, salt: b64(salt), iv: b64(iv), data: b64(data) };
}
export async function unseal(box, passphrase) {
  const key = await aesKey(passphrase, unb64(box.salt), box.iter);
  const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(box.iv) }, key, unb64(box.data));
  return JSON.parse(new TextDecoder().decode(plain));
}

// ------------------------------------------------------------------ Zeit

/** Datum, Minute des Tages und Wochentag in der Zeitzone des Nutzers. */
export function localNow(date = new Date(), zone = tz) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
      .formatToParts(date)
      .map((p) => [p.type, p.value]),
  );
  const iso = `${parts.year}-${parts.month}-${parts.day}`;
  return { date: iso, minutes: Number(parts.hour) * 60 + Number(parts.minute), weekday: E.weekday(iso) };
}

const WINDOWS = {
  morning: [5 * 60, 11 * 60 + 30],
  midday: [12 * 60, 14 * 60 + 30], // Sommerzeit + Verspätung der Läufe
  afternoon: [15 * 60, 17 * 60 + 30],
  steps: [18 * 60, 20 * 60 + 30],
  report: [20 * 60, 22 * 60 + 30], // Abendbericht
  evening: [19 * 60, 24 * 60],
};
const inWin = (m, [a, b]) => m >= a && m < b;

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
};
const wants = (state, kind) => state?.prefs?.[kind] !== false;

function bedtimeWindow(model, now) {
  if (!model || model.empty) return false;
  const i = model.days.length - 1;
  if (model.days[i].date !== now.date) return false;
  const bed = E.bedtimePlan(model, i).options[0].bed; // relativ zu Mitternacht nach heute
  const rel = now.minutes - 1440;
  return rel >= bed - 75 && rel <= bed + 15;
}

// ------------------------------------------------------------------ Entscheidungen (rein, getestet)

/** Soll ein geplanter Lauf Garmin abfragen? Läufe ohne Anlass enden sofort. */
/** Morgens: fehlt die Nacht noch bei Garmin? Dann soll die Morgenwache übernehmen. */
export const NIGHT_WATCH = [4 * 60, 12 * 60 + 30];
export function needsNightWatch(model, now) {
  if (!inWin(now.minutes, NIGHT_WATCH)) return false;
  const last = model && !model.empty ? model.days[model.days.length - 1] : null;
  return !(last && last.date === now.date && last.sleep);
}

export function planRun({ now, state, model }) {
  const sent = state?.sent || {};
  const subscribed = !!state?.subscription;
  const open = (kind) => subscribed && wants(state, kind) && sent[kind] !== now.date;
  const m = now.minutes;
  if (inWin(m, WINDOWS.morning)) {
    if (state?.morningDone === now.date) return { sync: false, reason: 'Morgen-Abruf heute schon erledigt' };
    return { sync: true, reason: 'Morgen: auf die neue Nacht warten' };
  }
  if (!subscribed) return { sync: false, reason: 'keine Benachrichtigungen eingerichtet' };
  if (inWin(m, WINDOWS.midday)) return open('midday') ? { sync: true, reason: 'Mittag: Bewegung und Stress prüfen' } : { sync: false, reason: 'Mittag erledigt' };
  if (inWin(m, WINDOWS.afternoon)) {
    const weekly = (now.weekday === 0 || now.weekday === 5) && open('weekly');
    return open('afternoon') || weekly ? { sync: true, reason: 'Nachmittag: Trainingsziel prüfen' } : { sync: false, reason: 'Nachmittag erledigt' };
  }
  if (inWin(m, WINDOWS.report) && open('evening')) return { sync: true, reason: 'Abend: Abendbericht' };
  if (inWin(m, WINDOWS.steps) && open('steps')) return { sync: true, reason: 'Abend: Schritte prüfen' };
  if (inWin(m, WINDOWS.evening)) {
    if (open('bedtime') && bedtimeWindow(model, now)) return { sync: true, reason: 'Abend: bald Schlafenszeit' };
    return { sync: false, reason: 'Abend: nichts fällig' };
  }
  return { sync: false, reason: 'kein Zeitfenster' };
}

const round = (v) => Math.round(v);
const zoneWord = { green: 'Grün 💚', yellow: 'Gelb 💛', red: 'Rot ❤️' };
const de1 = (v) => v.toFixed(1).replace('.', ',');
const n0 = (v) => Math.round(v).toLocaleString('de-DE');

/** Stress der letzten Stunde aus der 10-Minuten-Kurve. */
function recentStress(d, now) {
  const pts = (d.stressSeries || []).filter((p) => p[0] >= now.minutes - 70 && p[0] <= now.minutes);
  return pts.length >= 3 ? E.mean(pts.map((p) => p[1])) : null;
}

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

/** Morgenbericht als Push: Recovery, Nacht, Körperwerte gegenüber deinem Normalbereich, Training, Schlafenszeit. */
export function morningReport(model, i = model.days.length - 1) {
  const d = model.days[i];
  const ill = d.ill?.level ?? 0;
  const plan = T.trainingPlan(model, i, { labels: model.labels || {} });
  const lines = [];
  const sleep = d.sleepMin != null ? `Schlaf ${E.fmtDur(d.sleepMin)} Std.${d.perf != null ? ` (${round(d.perf)} % vom Bedarf)` : ''}` : '';
  const hrvBase = d.base?.hrv ? Math.exp(d.base.hrv.mean) : null;
  const hp = pct(d.hrv, hrvBase);
  const rd = d.rhr != null && d.base?.rhr ? round(d.rhr - d.base.rhr.mean) : null;
  const body = [d.hrv != null ? `HRV ${round(d.hrv)} ms${hp != null ? ` (${signed(hp, ' %')})` : ''}` : '', d.rhr != null ? `Ruhepuls ${round(d.rhr)}${rd != null ? ` (${signed(rd)})` : ''}` : ''].filter(Boolean).join(' · ');
  if (sleep) lines.push(sleep);
  if (body) lines.push(body);
  let title;
  if (ill >= 2) {
    const sig = (d.ill.signals || []).filter((x) => ['rhr', 'hrv', 'resp', 'temp', 'spo2'].includes(x.key)).slice(0, 2).map((x) => x.text).join(', ');
    const p = d.ill.p != null ? ` · ${Math.round(d.ill.p * 100)} %` : '';
    const match = d.ill.match ? ` Sieht aus wie vor deinem Infekt am ${Number(d.ill.match.date.slice(8, 10))}.${Number(d.ill.match.date.slice(5, 7))}.` : '';
    title = `⚠️ Morgenbericht · Infekt-Frühwarnung ${E.ILL_LEVELS[ill]}${p}`;
    lines.unshift(`${sig ? `${sig}.` : ''}${match} ${ill >= 3 ? 'Heute Pause, viel trinken, früh schlafen.' : 'Heute nur locker – kein Gym-Volumen.'}`.trim());
  } else if (d.alarm) {
    title = `⚠️ Morgenbericht · Recovery ${d.recovery} %`;
    lines.unshift('Mehrere Körperwerte auffällig – heute schonen, viel trinken, früh schlafen.');
  } else {
    title = `☀️ Morgenbericht · Recovery ${d.recovery} % ${zoneDot[d.zone] || ''}`.trim();
    const line = plan.kind === 'done' ? `Training erledigt: ${plan.title.replace(/^Erledigt: /, '')}` : T.planLine(plan) ? `Training: ${T.planLine(plan)}` : '';
    if (line) lines.push(`${line}${d.target && plan.kind !== 'rest' && plan.kind !== 'done' ? ` · Ziel-Strain ${round(d.target.low)}–${round(d.target.high)}` : ''}`);
    if (ill === 1) lines.push(`Infekt-Risiko ${E.ILL_LEVELS[1]} – heute nicht ans Limit.`);
  }
  const bed = E.bedtimePlan(model, i)?.options?.[0]?.bed;
  if (bed != null) lines.push(`Heute ins Bett um ${E.fmtClock(bed)}.`);
  return { title, body: lines.join('\n') };
}

/** Abendbericht als Push: Training mit Sportart laut Garmin, Strain gegenüber Ziel, Schritte, Schlafenszeit. */
export function eveningReport(model, i = model.days.length - 1) {
  const d = model.days[i];
  const st = d.stats || {};
  const strain = d.strain ?? 0;
  const t = d.target;
  const state = !t ? '' : strain < t.low ? `unter Ziel ${round(t.low)}–${round(t.high)}` : strain <= t.high + 0.5 ? 'im Ziel ✓' : 'über dem Ziel';
  const title = `🌙 Abendbericht · Strain ${de1(strain)}${state ? ` ${state}` : ''}`;
  const lines = [];
  const acts = (d.acts || []).filter((a) => (a.dur || 0) >= 600);
  if (acts.length) {
    lines.push(
      `Training: ${acts
        .map((a) => {
          const meta = Sp.sportMeta(a)[0];
          return `${Sp.sportLabel(a)} ${Math.round(a.dur / 60)} Min.${meta ? ` · ${meta}` : ''}${a.avgHr ? ` · Ø ${a.avgHr} bpm` : ''}`;
        })
        .join('; ')}`,
    );
  } else {
    const plan = T.trainingPlan(model, i, { labels: model.labels || {} });
    lines.push(plan.kind === 'rest' ? 'Ruhetag wie geplant – gut für die Erholung.' : 'Heute kein Training – morgen ist es wieder fällig.');
  }
  const goal = E.isNum(st.stepGoal) && st.stepGoal > 0 ? st.stepGoal : 8000;
  if (E.isNum(st.steps)) lines.push(`${n0(st.steps)} von ${n0(goal)} Schritten${st.steps >= goal ? ' ✓' : ''}${E.isNum(st.stress) ? ` · Stress Ø ${round(st.stress)}` : ''}`);
  const ill = d.ill?.level ?? 0;
  if (ill >= 1) lines.push(`Infekt-Risiko ${E.ILL_LEVELS[ill]} – heute besonders früh schlafen, kein Alkohol.`);
  const plan = E.bedtimePlan(model, i);
  if (plan?.options?.[0]) lines.push(`Heute Nacht: ins Bett um ${E.fmtClock(plan.options[0].bed)} für ${E.fmtDur(plan.need.total)} Std. Schlaf.`);
  return { title, body: lines.join('\n') };
}

/** Welche Nachrichten jetzt fällig sind. ``state`` liefert Versandstatus und Wünsche. */
export function dueMessages(model, now, sent = {}, prefs = {}) {
  const out = [];
  if (!model || model.empty) return out;
  const want = (k) => prefs?.[k] !== false;
  const i = model.days.length - 1;
  const d = model.days[i];
  if (d.date !== now.date) return out;
  const st = d.stats || {};
  const goal = E.isNum(st.stepGoal) && st.stepGoal > 0 ? st.stepGoal : 8000;
  const steps = E.isNum(st.steps) ? st.steps : null;

  // Morgenbericht, sobald die Nacht da ist
  if (want('morning') && d.recovery != null && sent.morning !== now.date && now.minutes >= 5 * 60 && now.minutes < 13 * 60) {
    out.push({ kind: 'morning', ...morningReport(model, i), tag: 'morning', url: `${site}?tab=heute` });
  }

  // Mittag: Stress hoch? Sonst: zu wenig Bewegung?
  if (want('midday') && inWin(now.minutes, WINDOWS.midday) && sent.midday !== now.date) {
    const stress = recentStress(d, now);
    if (stress != null && stress >= 50) {
      out.push({ kind: 'midday', title: `Stress seit einer Stunde hoch (Ø ${round(stress)}) 😮‍💨`, body: 'Gönn dir 2 Minuten: 4 Sekunden einatmen, 6 Sekunden ausatmen. Senkt Puls und Stress messbar.', tag: 'midday' });
    } else if (steps != null && steps < goal * 0.35) {
      out.push({ kind: 'midday', title: `Erst ${n0(steps)} Schritte heute 👟`, body: `Ein Spaziergang in der Mittagspause bringt dich auf Kurs zu deinem Ziel von ${n0(goal)} – 15 Minuten sind ca. 1.500 Schritte.`, tag: 'midday' });
    }
  }

  // Nachmittag: Trainingsziel und Energie
  if (want('afternoon') && inWin(now.minutes, WINDOWS.afternoon) && sent.afternoon !== now.date && d.target) {
    const coach = E.buildCoach(model, i);
    const strain = d.strain ?? 0;
    let msg = null;
    if (d.alarm || d.zone === 'red') {
      if (strain > d.target.high) msg = { title: 'Genug für heute', body: `Strain ${de1(strain)} – an einem roten Tag ist jetzt Erholung dran.` };
    } else if (strain < d.target.low) {
      msg = { title: `Noch ${coach.remaining.z2} Min. bis zu deinem Ziel 🏃`, body: `Strain bisher ${de1(strain)} von ${round(d.target.low)}–${round(d.target.high)}. ${coach.remaining.text}` };
    } else if (strain <= d.target.high) {
      msg = { title: 'Ziel-Strain erreicht 💪', body: `${de1(strain)} – perfekt im Zielbereich. Ab jetzt locker bleiben.` };
    }
    if (msg) out.push({ kind: 'afternoon', ...msg, tag: 'afternoon' });
  }

  // Freitag: Intensitätsminuten der Woche · Sonntag: Wochenbericht
  if (want('weekly') && inWin(now.minutes, [15 * 60, 21 * 60]) && sent.weekly !== now.date) {
    if (now.weekday === 5) {
      const im = weekIntensity(model);
      if (im < 150) out.push({ kind: 'weekly', title: `Noch ${150 - im} Intensitätsminuten diese Woche`, body: `Bisher ${im} von 150. Am Wochenende z. B. ${Math.ceil((150 - im) / 2 / 5) * 5} Min. zügig Radfahren oder Joggen (zählt doppelt).`, tag: 'weekly' });
    } else if (now.weekday === 0) {
      const w = E.weeklyAssessment(model, i);
      if (w.current.recovery != null) out.push({ kind: 'weekly', title: `Deine Woche: ${w.verdict.label}`, body: `Ø Recovery ${round(w.current.recovery)} % · ${w.current.green} grüne Tage. ${w.verdict.text}`, tag: 'weekly' });
    }
  }

  // Abendbericht: Bilanz des Tages und die Nacht
  const evening = want('evening') && inWin(now.minutes, WINDOWS.report) && sent.evening !== now.date && d.recovery != null;
  if (evening) out.push({ kind: 'evening', ...eveningReport(model, i), tag: 'evening', url: `${site}?tab=heute` });

  // Früher Abend: Schritte (im Abendbericht stehen sie ohnehin)
  if (!evening && want('steps') && inWin(now.minutes, WINDOWS.steps) && sent.steps !== now.date && steps != null) {
    if (steps < goal) {
      const left = goal - steps;
      out.push({ kind: 'steps', title: `Noch ${n0(left)} Schritte bis zu deinem Ziel 👟`, body: `${n0(steps)} von ${n0(goal)} – das sind ca. ${Math.max(5, Math.round(left / 100 / 5) * 5)} Min. Spazieren.`, tag: 'steps' });
    } else {
      out.push({ kind: 'steps', title: 'Schrittziel geschafft 🎉', body: `${n0(steps)} von ${n0(goal)} Schritten – stark!`, tag: 'steps' });
    }
  }

  // Schlafenszeit
  if (want('bedtime') && sent.bedtime !== now.date && bedtimeWindow(model, now)) {
    const plan = E.bedtimePlan(model, i);
    out.push({ kind: 'bedtime', title: 'Zeit runterzufahren 🌙', body: `Ins Bett um ${E.fmtClock(plan.options[0].bed)} für ${E.fmtDur(plan.need.total)} Std. Schlaf (spätestens ${E.fmtClock(plan.options[1].bed)}).`, tag: 'bedtime' });
  }
  return out;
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
  writeAtomic(path.join(cacheDir, 'data.enc.json'), JSON.stringify(await sealBox(data, store.cache)));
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

/** Was das Widget zeigt: Ringe, Körperwerte, Training heute, Woche, Infekt-Stufe – nur Kennzahlen. */
export function widgetPayload(model) {
  const i = model.days.length - 1;
  const d = model.days[i];
  const labels = model.labels || {};
  const plan = T.trainingPlan(model, i, { labels });
  const wk = T.trainingWeek(model, i, labels);
  const bed = d.recovery != null ? E.bedtimePlan(model, i)?.options?.[0]?.bed : null;
  const short = plan.kind === 'rest' ? 'Pause' : plan.kind === 'bike' ? `Rad ${plan.min} Min.` : plan.kind === 'gym' ? plan.title.replace(' · ', ' ') : plan.kind === 'done' ? 'Training erledigt' : '';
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
    sleepMin: r0(d.sleepMin),
    needMin: r0(d.need?.total),
    strain: r1(d.strain),
    target: d.target ? [d.target.low, d.target.high] : null,
    hrv: r0(d.hrv),
    hrvBase: d.base?.hrv ? r0(Math.exp(d.base.hrv.mean)) : null,
    rhr: r0(d.rhr),
    rhrBase: d.base?.rhr ? r0(d.base.rhr.mean) : null,
    steps: r0(st.steps),
    stepGoal: r0(st.stepGoal),
    stress: r0(st.stress),
    plan: plan.kind === 'none' || plan.kind === 'free' ? null : { title: plan.title, sub, short, kind: plan.kind },
    ill: { level: lvl, label: E.ILL_LEVELS[lvl] },
    bed: bed != null ? E.fmtClock(bed) : null,
    week: `${wk.count} ${wk.count === 1 ? 'Training' : 'Trainings'}${Object.keys(wk.byLabel).length ? ` (${Object.entries(wk.byLabel).map(([k, n]) => `${n}× ${k}`).join(', ')})` : ''}`,
    wkPrev: wk.prevCount,
    wk: wk.days.map((x, k) => {
      const idx = model.index[x.date];
      const s0 = x.sessions[0];
      return { d: WD[k], z: idx != null ? model.days[idx].zone || null : null, k: s0?.kind || null, l: s0 ? s0.label : null, n: x.sessions.length, f: x.future, t: x.date === d.date };
    }),
  };
}

function writeWidget(cacheDir, pass, model) {
  const name = widgetFileName(pass);
  for (const f of fs.readdirSync(cacheDir)) if (/^w-[0-9a-f]+\.json$/.test(f) && f !== name) fs.unlinkSync(path.join(cacheDir, f));
  writeAtomic(path.join(cacheDir, name), JSON.stringify(sealWidget(widgetPayload(model), pass)));
  log('Widget-Datei aktualisiert.');
}

function setOutput(key, value) {
  if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, `${key}=${value}\n`);
}

async function plan(cacheDir, pass) {
  if (process.env.GITHUB_EVENT_NAME !== 'schedule') {
    setOutput('sync', 'true');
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
    model = modelFrom(store?.data, settingsFor(store?.data, state));
  } catch {
    model = null;
  }
  const decision = planRun({ now: localNow(), state: state && { ...state, prefs: prefsFor(store?.data, state) }, model });
  setOutput('sync', decision.sync ? 'true' : 'false');
  // Ohne Grund: der verrät im öffentlichen Log, welche Nachricht fällig ist
  log(`Geplanter Lauf: ${decision.sync ? 'Garmin abfragen' : 'nichts zu tun'}.`);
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
  const push = async (msg) => {
    try {
      await webpush.sendNotification(state.subscription, JSON.stringify({ url: site, ...msg }), { TTL: 6 * 3600, urgency: 'normal' });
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
    const model = modelFrom(store?.data, settingsFor(store?.data, state));
    const prefs = prefsFor(store?.data, state);
    const now = localNow();
    const last = model && !model.empty ? model.days[model.days.length - 1] : null;
    if (last && last.date === now.date && last.recovery != null) state.morningDone = now.date;
    // Von der Morgenwache gestartet zählt wie geplant: dann gibt es die Morgen-Benachrichtigung.
    const fromWatch = inputs.source === 'wache';
    const scheduled = process.env.GITHUB_EVENT_NAME === 'schedule' || fromWatch;
    const watch = !fromWatch && !walkRun && process.env.GITHUB_EVENT_NAME !== 'push' && needsNightWatch(model, now);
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
        writeWidget(cacheDir, pass, model);
      } catch (err) {
        log(`Widget-Datei nicht geschrieben (${err?.name || 'Fehler'}).`);
      }
    }
    for (const msg of walkRun ? [] : dueMessages(model, now, state.sent, prefs)) {
      // Wer die App gerade geöffnet hat, sieht alles schon – dann nur als erledigt merken.
      const ok = state.subscription && scheduled ? await push(msg) : true;
      if (ok) state.sent[msg.kind] = now.date;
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
