// Lifestyle-Log: Verhalten per Knopfdruck festhalten (mit Uhrzeit) und auswerten, wie es deine
// nächste Nacht beeinflusst – Recovery, HRV, Ruhepuls, Tiefschlaf und Schlaf.
//
// Speicherformat im Morgen-Check (bleibt auf dem Gerät): journal[Datum] = {
//   alkohol: true, koffein: true, …          (Ja/Nein wie bisher)
//   _t: { koffein: ['07:30', '18:05'], … }   (Uhrzeiten aus dem Schnell-Log)
//   _done: true                               (Morgen-Check ausgefüllt: fehlende Angaben = Nein)
//   _rpe: { '1234': 8 }                       (Anstrengung 1–10 nach der Einheit mit dieser Id; 0 = übersprungen)
//   _feel: { energy: 2, sore: 4, where: ['chest'], mood: 3, at: '07:12' }
//                                             (Morgen-Skalen 1–5 am Tag des Morgens; Muskelkater ohne Region = überall)
// }
// Verhalten an Tag D wirkt auf die Nacht D→D+1, also auf die Recovery am Morgen von D+1.
//
// Hintergrund für die Texte: Koffein hat eine Halbwertszeit von etwa 5 Stunden; 400 mg sogar 6 Std.
// vor dem Schlafen verkürzen den Schlaf messbar (Drake 2013), über 30 mg beim Einschlafen stören (Gardiner 2023).
// Alkohol senkt HRV und Tiefschlaf und hebt den Ruhepuls dosisabhängig (Pietilä 2018). Spätes Essen hebt den
// nächtlichen Puls.
//
// Die Auswertung kommt aus dem gemeinsamen Einfluss-Modell (engine.influenceFit): alle Verhalten zusammen,
// bereinigt um Training, Schlafdauer, Wochenende und Bettzeit; „belastbar“ erst ab 5/5 Tagen mit Intervall ohne 0.

import { ADJUSTED, addDays, fmtClock, influenceFit, isNum, mean } from './engine.js';
import { CAF, INFL, caffeineUntil, clockMin, restCaffeine } from './einfluss.js';

export const BEHAVIORS = [
  { id: 'koffein', label: 'Kaffee', ask: 'Kaffee nach 14 Uhr', icon: 'coffee', mode: 'count', unit: ['Tasse', 'Tassen'], late: 14 * 60 },
  { id: 'alkohol', label: 'Alkohol', ask: 'Alkohol', icon: 'wine', mode: 'count', unit: ['Glas', 'Gläser'] },
  { id: 'spaetessen', label: 'Spät gegessen', ask: 'Spät gegessen', icon: 'meal', mode: 'time' },
  { id: 'bildschirm', label: 'Handy im Bett', ask: 'Handy im Bett', icon: 'phone', mode: 'bool' },
  { id: 'stress', label: 'Stress', ask: 'Stressiger Tag', icon: 'stress', mode: 'bool' },
  { id: 'sauna', label: 'Sauna', ask: 'Sauna', icon: 'sauna', mode: 'time' },
  { id: 'kalt', label: 'Kälte', ask: 'Kalte Dusche / Eisbad', icon: 'cold', mode: 'time' },
  { id: 'meditation', label: 'Meditation', ask: 'Meditation / Atemübung', icon: 'lotus', mode: 'time' },
  { id: 'nickerchen', label: 'Nickerchen', ask: 'Nickerchen', icon: 'nap', mode: 'time' },
  { id: 'magnesium', label: 'Magnesium', ask: 'Magnesium', icon: 'pill', mode: 'bool' },
  { id: 'unterwegs', label: 'Unterwegs', ask: 'Unterwegs / fremdes Bett', icon: 'bag', mode: 'bool' },
  { id: 'sex', label: 'Sex', ask: 'Sex', icon: 'heart', mode: 'bool' },
  { id: 'krank', label: 'Angeschlagen', ask: 'Krank / angeschlagen', icon: 'thermo', mode: 'bool' },
];
export const byId = Object.fromEntries(BEHAVIORS.map((b) => [b.id, b]));

const WHY = {
  koffein: 'Koffein blockiert den Müdigkeitsstoff Adenosin; nach rund 5 Stunden ist erst die Hälfte abgebaut.',
  alkohol: 'Alkohol beschleunigt nachts den Puls, senkt die HRV und raubt Tief- und REM-Schlaf.',
  spaetessen: 'Verdauen in der Nacht hält den Puls hoch – der Körper erholt sich weniger.',
  bildschirm: 'Licht und Inhalte halten das Gehirn wach und verschieben das Einschlafen.',
  stress: 'Stress hält das Nervensystem im „Alarm“ – die HRV sinkt, der Schlaf wird leichter.',
  sauna: 'Sauna entspannt und kann die HRV heben; direkt vor dem Schlafen ist der Körper noch zu warm.',
  kalt: 'Kälte aktiviert kurz stark und kann danach die Entspannung fördern.',
  meditation: 'Ruhiges Atmen aktiviert den Erholungsnerv (Vagus) – oft steigt die HRV.',
  nickerchen: 'Kurze Nickerchen (bis 20 Min., vor 15 Uhr) helfen; lange oder späte stören die Nacht.',
  magnesium: 'Die Studienlage ist gemischt – deine Daten zeigen, ob es dir hilft.',
  unterwegs: 'Fremdes Bett, andere Zeiten: die erste Nacht woanders ist oft schlechter.',
  sex: 'Kann entspannen und das Einschlafen erleichtern.',
  krank: 'Ein Infekt senkt HRV und hebt Ruhepuls und Atmung.',
};
export const why = (id) => WHY[id] || '';

/**
 * Minuten ab Mitternacht des Log-Tags. Zeiten vor 04:00 liegen nach Mitternacht und zählen als
 * +1440 (Kaffee um 00:40 = 24:40, also spät – nicht früh am Morgen). Dieselbe Rechnung wie im Einfluss-Modell.
 */
const toMin = clockMin;
/** Uhrzeit aus Minuten (auch > 1440 oder mit Bruchteilen) – gerundet wie überall in Puls. */
const hhmm = (min) => fmtClock(min);
/** Uhrzeiten eines Tages in zeitlicher Reihenfolge (nach Mitternacht ans Ende). */
const byTime = (a, b) => (toMin(a) ?? 0) - (toMin(b) ?? 0);
const round1 = (v) => Math.round(v * 10) / 10;

/** Tag, zu dem ein Eintrag „jetzt“ gehört: nach Mitternacht bis 4 Uhr zählt noch der Vortag. */
export function logDate(now = new Date()) {
  const d = new Date(now);
  if (d.getHours() < 4) d.setDate(d.getDate() - 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** Eintrag mit Uhrzeit hinzufügen; Ja/Nein-Felder passend setzen. Gibt den neuen Tageseintrag zurück. */
export function addLog(entry, id, time) {
  const e = { ...(entry || {}), _t: { ...(entry?._t || {}) } };
  const list = [...(e._t[id] || []), time].sort(byTime);
  e._t[id] = list;
  derive(e, id);
  return e;
}

/** Einen Zeitpunkt wieder entfernen. */
export function removeLog(entry, id, time) {
  const e = { ...(entry || {}), _t: { ...(entry?._t || {}) } };
  const list = (e._t[id] || []).filter((t, k, arr) => !(t === time && arr.indexOf(time) === k));
  if (list.length) e._t[id] = list;
  else delete e._t[id];
  derive(e, id);
  return e;
}

function derive(e, id) {
  const times = (e._t?.[id] || []).map(toMin).filter(isNum);
  const b = byId[id];
  if (!b) return;
  if (b.late != null) {
    // „Kaffee nach 14 Uhr“: Ja nur bei später Tasse; frühe Tassen allein sind kein Ja
    if (times.some((m) => m >= b.late)) e[id] = true;
    else if (e._done) e[id] = false;
    else delete e[id];
  } else if (times.length) e[id] = true;
  else if (!e._done) delete e[id];
}

/** Uhrzeiten (Minuten) eines Verhaltens an einem Tag. */
export const timesOf = (entry, id) => (entry?._t?.[id] || []).map(toMin).filter(isNum).sort((a, b) => a - b);

// ---------------------------------------------------------------- Gefühl: Anstrengung nach der Einheit, Morgen-Skalen

/** Was beim Speichern des Morgen-Checks (Ja/Nein neu) erhalten bleibt: Uhrzeiten, Anstrengung, Morgen-Skalen. */
export const KEEP = ['_t', '_rpe', '_feel'];
export const keptOf = (entry) => Object.fromEntries(KEEP.filter((k) => entry?.[k] != null).map((k) => [k, entry[k]]));

/** Die drei Morgen-Skalen (je 1–5, ein Tipp). */
export const FEEL_SCALES = [
  { id: 'energy', label: 'Energie', lo: 'leer', hi: 'voller Energie' },
  { id: 'sore', label: 'Muskelkater', lo: 'keiner', hi: 'stark' },
  { id: 'mood', label: 'Stimmung', lo: 'mies', hi: 'super' },
];
/** Regionen für Muskelkater (passend zu den Splits: Brust/Schulter ↔ Push, Rücken ↔ Pull, Beine). */
export const SORE_REGIONS = [
  ['chest', 'Brust/Schulter'],
  ['back', 'Rücken'],
  ['legs', 'Beine'],
];
const REGION_IDS = SORE_REGIONS.map(([id]) => id);
const scale = (v, hi = 5) => (Number.isInteger(v) && v >= 1 && v <= hi ? v : null);

/** Anstrengung je Einheit aus dem Tagebuch: { Id: 1–10 } (übersprungene fehlen). */
export function rpeMap(journal = {}) {
  const out = {};
  for (const e of Object.values(journal || {})) {
    const r = e?._rpe;
    if (!r || typeof r !== 'object') continue;
    for (const [id, v] of Object.entries(r)) if (scale(v, 10)) out[id] = v;
  }
  return out;
}
/** Anstrengung einer Einheit eintragen (0 = übersprungen). Gibt den neuen Tageseintrag zurück. */
export function setRpe(entry, id, value) {
  const v = Number(value);
  const ok = Number.isInteger(v) && v >= 0 && v <= 10;
  return { ...(entry || {}), _rpe: { ...(entry?._rpe || {}), ...(ok ? { [String(id)]: v } : {}) } };
}
/** Schon beantwortet (oder übersprungen)? */
export const rpeAnswered = (journal, date, id) => journal?.[date]?._rpe?.[String(id)] != null;

/** Morgen-Skalen eines Tages, geprüft – oder null. */
export function feelOf(journal, date) {
  const f = journal?.[date]?._feel;
  if (!f || typeof f !== 'object') return null;
  const out = { energy: scale(f.energy), sore: scale(f.sore), mood: scale(f.mood), where: Array.isArray(f.where) ? f.where.filter((w) => REGION_IDS.includes(w)) : [] };
  return out.energy || out.sore || out.mood ? out : null;
}
/** Morgen-Skala setzen (``patch`` z. B. { energy: 2 } oder { where: ['chest'] }); null löscht einen Wert. */
export function setFeel(entry, patch = {}, at = null) {
  const f = { ...(entry?._feel || {}) };
  for (const [k, v] of Object.entries(patch)) {
    if (k === 'where') f.where = Array.isArray(v) ? [...new Set(v.filter((w) => REGION_IDS.includes(w)))] : [];
    else if (FEEL_SCALES.some((x) => x.id === k)) {
      if (scale(v)) f[k] = v;
      else delete f[k];
    }
  }
  if (!(f.sore >= 2)) delete f.where; // kein Muskelkater: keine Region
  if (at) f.at = at;
  return { ...(entry || {}), _feel: f };
}
/** Muskelkater in einer Region (1–5): ohne gewählte Region gilt er überall. */
export function soreAt(feel, region) {
  if (!feel?.sore) return null;
  return !feel.where?.length || feel.where.includes(region) ? feel.sore : 1;
}

/**
 * Gefühl gegen Recovery (letzte ``n`` Tage bis Tag i): Energie 1–2 ↔ rot, 3 ↔ gelb, 4–5 ↔ grün. Übereinstimmung =
 * gleiche Stufe. ``lean`` > 0: du fühlst dich meist besser, als die Recovery zeigt; < 0: schlechter.
 * Ergebnis: { n, agree, rate, near, lean, pairs: [{ date, energy, recovery, zone, diff }] } – oder null ohne Paare.
 */
export function feelVsRecovery(model, journal = {}, i = (model?.days?.length ?? 0) - 1, n = 30) {
  const pairs = [];
  const step = { red: 0, yellow: 1, green: 2 };
  for (let k = Math.max(0, i - n + 1); k <= i; k++) {
    const d = model.days[k];
    const f = feelOf(journal, d.date);
    if (!f?.energy || d.recovery == null || !(d.zone in step)) continue;
    const e = f.energy <= 2 ? 0 : f.energy === 3 ? 1 : 2;
    pairs.push({ date: d.date, energy: f.energy, recovery: d.recovery, zone: d.zone, diff: e - step[d.zone] });
  }
  if (!pairs.length) return null;
  const agree = pairs.filter((p) => p.diff === 0).length;
  return { n: pairs.length, agree, rate: agree / pairs.length, near: pairs.filter((p) => Math.abs(p.diff) <= 1).length / pairs.length, lean: mean(pairs.map((p) => p.diff)), pairs };
}

// ---------------------------------------------------------------- Auswertung

/** „Puls-Tief 40 Min. später“ – ab 10 Min. Unterschied, sonst leer. */
export function calmText(eff) {
  if (!eff || !isNum(eff.diff) || Math.abs(eff.diff) < 10) return '';
  return `Puls-Tief ${Math.round(Math.abs(eff.diff))} Min. ${eff.diff > 0 ? 'später' : 'früher'}`;
}

/** Fortschritt bis „belastbar“: „noch 2 Abende mit Alkohol“ (leer, wenn je 5 Tage da sind). */
export function needText(it) {
  if (!it?.need) return '';
  const parts = [];
  const what = /\s/.test(it.label || '') || /^[a-zäöü]/.test(it.label || '') ? `„${it.label}“` : it.label; // „Spät gegessen“ in Anführungszeichen
  if (it.need.yes) parts.push(`noch ${it.need.yes} ${it.need.yes === 1 ? 'Abend' : 'Abende'} mit ${what}`);
  if (it.need.no) parts.push(parts.length ? `${it.need.no} ohne` : `noch ${it.need.no} ${it.need.no === 1 ? 'Abend' : 'Abende'} ohne ${what}`);
  return parts.join(' und ');
}

/** Status als kurzer Text: „belastbar“ oder „Tendenz (12 Tage)“. */
export const statusText = (it) => (it?.solid ? 'belastbar' : `Tendenz (${it?.ny ?? 0} ${it?.ny === 1 ? 'Tag' : 'Tage'})`);

/**
 * Persönliche Einflüsse aus dem gemeinsamen Modell: je Verhalten der Effekt auf die Nacht danach (Recovery, HRV,
 * Ruhepuls, Tiefschlaf, Puls-Tief), bereinigt um Training, Schlafdauer, Wochenende, Bettzeit und die anderen
 * Verhalten. Dazu Restkoffein und „Letzter Kaffee bis“, Alkohol nach Menge und spätes Essen.
 */
// Gemerkt je Einfluss-Modell (influenceFit gibt für dieselben Tage, dasselbe Tagebuch und dasselbe Essen dasselbe
// Objekt zurück) und Tagebuch-Stand: neu zeichnen rechnet die Auswertung nicht noch einmal. Ergebnis nie verändern.
const LIFE_MEMO = new WeakMap();
export function lifestyleInsights(model, journal = {}, extra = []) {
  const fit = influenceFit(model, journal);
  const key = `${Object.keys(journal || {}).length}|${extra.map((q) => `${q.id}\u0001${q.label}`).join('\u0002')}`;
  const hit = LIFE_MEMO.get(fit);
  if (hit && hit.model === model && hit.journal === journal && hit.key === key) return hit.res;
  const res = lifestyleInsightsNow(model, journal, extra, fit);
  LIFE_MEMO.set(fit, { model, journal, key, res });
  return res;
}

function lifestyleInsightsNow(model, journal, extra, fit) {
  const list = [...BEHAVIORS, ...extra.map((q) => ({ id: q.id, label: q.label, ask: q.label, icon: 'custom', mode: 'bool' }))];
  const items = [];
  for (const b of list) {
    const it = fit.byId[b.id];
    const ny = it?.ny ?? 0;
    const nn = it?.nn ?? 0;
    const r = it?.effects.recovery;
    if (it && it.status !== 'pending' && r) {
      items.push({ ...b, ny, nn, effects: it.effects, main: it.main, diff: r.diff, lo: r.lo, hi: r.hi, solid: it.solid, status: it.status, need: it.need, why: why(b.id) });
    } else if (ny || b.mode !== 'bool') {
      const need = it?.need ?? { yes: INFL.solidN, no: INFL.solidN };
      items.push({ ...b, pending: true, ny, nn, need, why: why(b.id) });
    }
  }
  items.sort((a, b) => (a.pending ? 1 : 0) - (b.pending ? 1 : 0) || Number(!!b.solid) - Number(!!a.solid) || Math.abs(b.diff || 0) - Math.abs(a.diff || 0));
  return { items, caffeine: caffeineInfo(fit), alcohol: alcoholDose(model, journal, fit), meal: lateMeal(model, journal, fit), n: fit.n, primary: fit.primary };
}

/**
 * Koffein aus dem Modell: Restkoffein beim Einschlafen als stetiger Einfluss (statt einer Suche über Uhrzeit-Grenzen).
 * ``until`` = „Letzter Kaffee bis“ (Minuten) aus deiner üblichen Schlafenszeit und Dosis; ``cutoff`` nur, wenn dein
 * Restkoffein belastbar schadet (dann ist die Regel persönlich bestätigt).
 */
export function caffeineInfo(fit) {
  const c = fit?.caffeine;
  const it = c?.item;
  const r = it?.effects?.recovery;
  const h = it?.effects?.hrv;
  // Effekt je 50 mg Restkoffein beim Einschlafen (≈ eine Tasse 5 Std. vor dem Schlafen)
  const per50 = (v) => (isNum(v) && c?.k > 0 ? (v * 50) / c.k : null);
  return {
    logged: c?.logged ?? 0,
    bed: c?.bed ?? null,
    dose: c?.dose ?? CAF.cup,
    until: c?.until ?? null,
    cutoff: c?.cutoff ?? null,
    solid: !!it?.solid,
    status: it?.status ?? 'pending',
    ny: it?.ny ?? 0,
    nn: it?.nn ?? 0,
    need: it?.need ?? null,
    drop: isNum(r?.diff) ? Math.round(-r.diff) : null,
    deep: isNum(it?.effects?.deep?.diff) ? round1(-it.effects.deep.diff) : null,
    hrv: isNum(h?.diff) ? Math.round(-h.diff) : null,
    per50: { recovery: per50(r?.diff), hrvPct: isNum(h?.pct) && c?.k > 0 ? (h.pct * 50) / c.k : null },
  };
}

/** Was Kaffee nach 14 Uhr bei dir kostet: „9 % Recovery, 5 ms HRV und 1,5 %-Punkte Tiefschlaf“ (nur Verluste). */
function cafCost(c) {
  const parts = [];
  if (c?.drop >= 1) parts.push(`${c.drop} % Recovery`);
  if (c?.hrv >= 1) parts.push(`${c.hrv} ms HRV`);
  if (c?.deep > 0) parts.push(`${String(c.deep).replace('.', ',')} %-Punkte Tiefschlaf`);
  if (!parts.length) return 'messbar Erholung';
  return parts.length > 1 ? `${parts.slice(0, -1).join(', ')} und ${parts[parts.length - 1]}` : parts[0];
}

// Index Datum → Morgen danach, einmal je Tagesliste (statt je Tagebuch-Eintrag ein neues Datum zu rechnen)
const NEXT_IDX = new WeakMap();
function morningAfter(model, date) {
  if (!model.index || !Array.isArray(model.days)) return null;
  let m = NEXT_IDX.get(model.index);
  if (!m) {
    m = new Map();
    for (const [d, i] of Object.entries(model.index)) m.set(addDays(d, -1), i);
    NEXT_IDX.set(model.index, m);
  }
  return m.get(date) ?? null;
}

/** Teil-Residuen (Zielgröße ohne die übrigen Einflüsse) je Verhaltenstag. */
const partialBy = (fit, key, id) => new Map(fit.partial(key, id).map((p) => [p.date, p.v]));

/** Mittelwert-Unterschied zweier Gruppen mit Welch-Standardfehler; ``solid`` ab je 5 Werten und 90 % ohne 0. */
function contrast(a, b) {
  if (a.length < 3 || b.length < 3) return null;
  const ma = mean(a);
  const mb = mean(b);
  const v = (x, m) => x.reduce((s, y) => s + (y - m) ** 2, 0) / Math.max(1, x.length - 1);
  const se = Math.sqrt(v(a, ma) / a.length + v(b, mb) / b.length);
  const diff = ma - mb;
  return { diff, se, solid: a.length >= 5 && b.length >= 5 && Math.abs(diff) > 1.645 * se };
}

/**
 * Alkohol nach Menge: kein, 1 Glas, ab 2 Gläsern – auf den bereinigten Werten des Modells (ohne Training, Schlafdauer,
 * Wochenende und die anderen Verhalten). ``solid``: Alkohol ist belastbar.
 */
export function alcoholDose(model, journal = {}, fit = influenceFit(model, journal)) {
  const rec = partialBy(fit, 'recovery', 'alkohol');
  const hrv = partialBy(fit, 'hrv', 'alkohol');
  const g = { 0: [], 1: [], 2: [] };
  for (const [date, e] of Object.entries(journal || {})) {
    if (!rec.has(date)) continue;
    // Menge nur, wenn die Gläser einzeln geloggt sind; „Ja“ ohne Anzahl ist unklar
    const n = timesOf(e, 'alkohol').length;
    if (e?.alkohol && !n) continue;
    if (!e?._done && !n) continue;
    g[Math.min(2, n)].push(date);
  }
  const vals = (dates, m) => dates.map((d) => m.get(d)).filter(isNum);
  const typ = fit.typHrv;
  const out = [1, 2].map((k) => {
    const r = contrast(vals(g[k], rec), vals(g[0], rec));
    const h = contrast(vals(g[k], hrv), vals(g[0], hrv));
    return { drinks: k, n: g[k].length, recovery: r ? Math.round(r.diff) : null, hrv: h && typ ? Math.round(typ * (Math.exp(h.diff) - 1)) : null };
  });
  return { none: g[0].length, groups: out, solid: !!fit.byId.alkohol?.solid };
}

/**
 * Letzte Mahlzeit: weniger als 3 Std. vor dem Schlafen gegen früher (an Tagen mit geloggtem späten Essen) – Ruhepuls,
 * Recovery und Puls-Tief auf den bereinigten Werten. ``solid``: je 5 Nächte und Recovery-Unterschied deutlich (90 %).
 */
export function lateMeal(model, journal = {}, fit = influenceFit(model, journal)) {
  const rec = partialBy(fit, 'recovery', 'spaetessen');
  const rhr = partialBy(fit, 'rhr', 'spaetessen');
  const calm = partialBy(fit, 'calm', 'spaetessen');
  const close = [];
  const early = [];
  for (const [date, e] of Object.entries(journal || {})) {
    const idx = morningAfter(model, date);
    const x = idx != null ? model.days[idx] : null;
    const t = timesOf(e, 'spaetessen');
    if (!x || !t.length || !isNum(x.sleep?.bed) || !rec.has(date)) continue;
    const bed = 1440 + x.sleep.bed; // Schlafbeginn relativ zur Mitternacht des Aufwachtags → Minuten am Verhaltenstag
    (bed - t[t.length - 1] < 180 ? close : early).push(date);
  }
  const vals = (dates, m) => dates.map((d) => m.get(d)).filter(isNum);
  const r = contrast(vals(close, rec), vals(early, rec));
  if (!r) return null;
  const h = contrast(vals(close, rhr), vals(early, rhr));
  const c = contrast(vals(close, calm), vals(early, calm));
  return { n: close.length, m: early.length, recovery: Math.round(r.diff), rhr: h ? round1(h.diff) : null, calm: c ? Math.round(c.diff) : null, solid: r.solid };
}

/**
 * Schlafenszeit passend zum Zeitpunkt ``minute``: die nächste – oder die eben vergangene, wenn sie
 * höchstens 6 Std. zurückliegt (dann ist sie schon vorbei).
 */
function bedAround(bedMin, minute) {
  if (!isNum(bedMin) || !isNum(minute)) return null;
  let diff = (((bedMin - minute) % 1440) + 1440) % 1440;
  if (diff > 1440 - 6 * 60) diff -= 1440;
  return minute + diff;
}

/** „+3 %“ / „−3 %“ – Vorzeichen immer sichtbar. */
const sgn = (v, digits = 0) => {
  const r = digits ? Math.round(v * 10 ** digits) / 10 ** digits : Math.round(v);
  return `${r > 0 ? '+' : r < 0 ? '−' : '±'}${String(Math.abs(r)).replace('.', ',')}`;
};

/**
 * Persönlicher Hinweis direkt beim Loggen („Kaffee um 18:05 …“).
 * minute = Zeitpunkt in Minuten ab Mitternacht des Log-Tags (nach Mitternacht > 1440, siehe toMin).
 * bedMin = geplante Schlafenszeit in Minuten ab Mitternacht (auch negativ oder > 1440).
 * cups = Uhrzeiten (Minuten) aller Tassen von heute inklusive dieser – ohne Angabe nur diese Tasse.
 */
export function adviceFor(id, minute, insights, { bedMin = null, cups = null } = {}) {
  const lines = [];
  const bed = bedAround(bedMin, minute);
  const late = bed != null && bed <= minute; // Schlafenszeit schon vorbei
  if (id === 'koffein') {
    const c = insights?.caffeine;
    if (late) lines.push(`Deine Schlafenszeit (${hhmm(bed)}) ist schon vorbei – Koffein jetzt verschiebt das Einschlafen und kostet Tiefschlaf.`);
    else if (bed != null) {
      const list = (Array.isArray(cups) && cups.length ? cups : [minute]).filter(isNum);
      const rest = Math.round(restCaffeine(list.map((min) => ({ mg: CAF.cup, min })), bed));
      const until = Math.floor(caffeineUntil(bed, c?.dose ?? CAF.cup) / 15) * 15; // auf die Viertelstunde abgerundet
      if (rest > CAF.limit) lines.push(`Bis zu deiner Schlafenszeit (${hhmm(bed)}) sind noch etwa ${rest} mg Koffein aktiv – über ${CAF.limit} mg stören messbar den Tiefschlaf.`);
      else lines.push(`Bis zu deiner Schlafenszeit (${hhmm(bed)}) bleiben etwa ${rest} mg Koffein – unter ${CAF.limit} mg, das passt.${minute < until ? ` Letzter Kaffee heute bis ${hhmm(until)}.` : ''}`);
    }
    if (c?.cutoff != null) {
      lines.push(`Bei dir belastbar: Kaffee nach 14 Uhr kostet im Schnitt ${cafCost(c)} (${c.ny} gegen ${c.nn} Nächte, ${ADJUSTED}).`);
    } else if (minute >= 14 * 60) {
      lines.push(`Ob Restkoffein deine Nächte messbar stört, lernt Puls aus deinen Tassen${c?.logged ? ` (bisher ${c.logged} ${c.logged === 1 ? 'Tag' : 'Tage'})` : ''}.`);
    }
  } else if (id === 'alkohol') {
    const a = insights?.alcohol;
    const one = a?.groups?.find((g) => g.drinks === 1);
    const two = a?.groups?.find((g) => g.drinks === 2);
    if (a?.solid && (one?.recovery != null || two?.recovery != null)) {
      lines.push(`Bei dir: ${one?.recovery != null ? `1 Glas ${sgn(one.recovery)} % Recovery` : ''}${one?.recovery != null && two?.recovery != null ? ', ' : ''}${two?.recovery != null ? `ab 2 Gläsern ${sgn(two.recovery)} %${two.hrv != null ? ` (HRV ${sgn(two.hrv)} ms)` : ''}` : ''}.`);
    } else lines.push('Alkohol senkt bei fast allen HRV und Tiefschlaf – je später und je mehr, desto deutlicher. Ein Glas Wasser dazu hilft.');
    if (bed != null && bed - minute < 180) lines.push('Weniger als 3 Std. vor dem Schlafen wirkt er am stärksten auf die Nacht.');
  } else if (id === 'spaetessen') {
    const m = insights?.meal;
    if (late) lines.push(`Deine Schlafenszeit (${hhmm(bed)}) ist schon vorbei – ideal sind 3 Std. Abstand zwischen Essen und Schlafen.`);
    else if (bed != null) lines.push(`${(Math.round(((bed - minute) / 60) * 10) / 10).toString().replace('.', ',')} Std. bis zur Schlafenszeit – ideal sind 3 Std. Abstand.`);
    if (m?.solid) lines.push(`Bei dir: Essen weniger als 3 Std. vor dem Schlafen → Ruhepuls ${m.rhr != null ? `${sgn(m.rhr, 1)} bpm, ` : ''}Recovery ${sgn(m.recovery)} %${m.calm != null && Math.abs(m.calm) >= 10 ? `, ${calmText({ diff: m.calm })}` : ''}.`);
  } else if (id === 'nickerchen' && minute >= 15 * 60) {
    lines.push('Späte Nickerchen senken den Schlafdruck – heute Abend vielleicht etwas später müde.');
  } else if (id === 'sauna' && bed != null && bed - minute < 90) {
    lines.push('Direkt vor dem Schlafen: lauwarm abduschen, damit die Körpertemperatur sinken kann.');
  }
  // eigener Effekt nur, wenn er belastbar ist – Tendenzen wären oft Zufall
  const it = insights?.items?.find((x) => x.id === id && !x.pending);
  if (it?.solid && id !== 'koffein' && id !== 'alkohol') {
    lines.push(`Deine Daten: an solchen Tagen ist deine ${it.main?.key === 'hrv' ? `HRV in der Nacht danach im Schnitt ${sgn(it.main.value)} %, die Recovery ${sgn(it.diff)} %` : `Recovery am Morgen danach im Schnitt ${sgn(it.diff)} %`} (${it.ny} gegen ${it.nn} ${it.nn === 1 ? 'Nacht' : 'Nächte'}, ${ADJUSTED}).`);
  }
  return lines;
}

/** Zeile für den Coach: Lifestyle-Log der letzten Tage mit Uhrzeiten und deine persönlichen Einflüsse. */
export function lifestyleBlock(model, journal = {}, extra = [], days = 14) {
  const ins = lifestyleInsights(model, journal, extra);
  const L = ['## Lifestyle-Log (Schnell-Log mit Uhrzeiten und Morgen-Check, wirkt auf die Nacht danach)'];
  const last = model.days[model.days.length - 1].date;
  for (let k = days - 1; k >= 0; k--) {
    const date = addDays(last, -k);
    const e = journal?.[date];
    if (!e) continue;
    const parts = [];
    for (const b of BEHAVIORS) {
      const t = e._t?.[b.id] || [];
      if (t.length) parts.push(`${b.label} ${t.join('+')}`);
      else if (e[b.id]) parts.push(b.ask);
    }
    if (parts.length) L.push(`${date}: ${parts.join(', ')}`);
  }
  const shown = ins.items.filter((x) => !x.pending);
  if (shown.length) {
    const ci = (x) => (isNum(x.lo) && isNum(x.hi) ? ` [90 %: ${sgn(x.lo)} bis ${sgn(x.hi)}]` : '');
    const hrv = (x) => (x.main?.key === 'hrv' ? `, HRV ${sgn(x.main.value)} % [90 %: ${sgn(x.main.lo)} bis ${sgn(x.main.hi)}]` : '');
    L.push(`Persönliche Einflüsse (Recovery am Morgen danach und HRV der Nacht – die HRV entscheidet über „belastbar“; ein gemeinsames Modell ${ADJUSTED}, Bettzeit und die anderen Verhalten; belastbar = je 5 Tage mit und ohne, 90-%-Intervall ohne 0, FDR q < 0,1): ${shown.map((x) => `${x.label} Recovery ${sgn(x.diff)} %${ci(x)}${hrv(x)} (${x.ny}/${x.nn}, ${statusText(x)})`).join('; ')}.`);
  }
  const c = ins.caffeine;
  if (c.until != null) L.push(`Koffein: Restkoffein beim Einschlafen = Σ Dosis × 2^(−Std./5); über 30 mg stört es. Letzter Kaffee bis ${hhmm(c.until)} (Dosis ${c.dose} mg).${c.cutoff != null ? ` Bei dir belastbar: Kaffee nach 14 Uhr kostet ${cafCost(c)} (${c.ny} gegen ${c.nn} Nächte).` : ' Ein persönlicher Effekt ist noch nicht belastbar.'}`);
  const a = ins.alcohol.groups.filter((g) => g.recovery != null);
  if (a.length && ins.alcohol.solid) L.push(`Alkohol nach Menge (bereinigt): ${a.map((g) => `${g.drinks === 2 ? 'ab 2' : '1'} Glas ${sgn(g.recovery)} % Recovery${g.hrv != null ? `, HRV ${sgn(g.hrv)} ms` : ''} (${g.n} Nächte)`).join('; ')}.`);
  if (ins.meal?.solid) L.push(`Essen < 3 Std. vor dem Schlafen (bereinigt): Recovery ${sgn(ins.meal.recovery)} %, Ruhepuls ${ins.meal.rhr ?? '–'} bpm (${ins.meal.n} gegen ${ins.meal.m} ${ins.meal.m === 1 ? 'Nacht' : 'Nächte'}).`);
  const calm = shown.filter((x) => x.solid && calmText(x.effects.calm));
  if (calm.length) L.push(`Wann der Puls nachts zur Ruhe kommt (bereinigt): ${calm.map((x) => `${x.label}: ${calmText(x.effects.calm)}`).join('; ')}.`);
  return L.join('\n');
}

export { hhmm, toMin };
