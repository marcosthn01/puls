// Puls – Aufbau von „Heute“: Reihenfolge nach Tageszeit, eigene Anordnung, Hinweise ohne Doppelungen.
// Reine Funktionen ohne DOM und Speicher, damit sie sich testen lassen (tests/heute.test.mjs).

/** Karten, die du auf „Heute“ ein- und ausblenden und sortieren kannst: [id, Name]. */
export const CARDS = [
  ['journal', 'Morgen-Check'],
  ['rpe', 'Anstrengung nach dem Training'],
  ['report', 'Bericht vom Coach'],
  ['training', 'Training heute'],
  ['life', 'Lifestyle'],
  ['review', 'Rückblick am Abend'],
  ['bed', 'Schlafenszeit'],
  ['metrics', 'Kennzahlen'],
  ['highlights', 'Highlights'],
  ['acts', 'Aktivitäten'],
  ['food', 'Ernährung'],
  ['insights', 'Hinweise'],
  ['week', 'Trainingswoche'],
  ['goals', 'Wochenziele'],
  ['pad', 'Laufband'],
];
export const DEFAULT_ORDER = CARDS.map(([id]) => id);
/** Diese Karten sind zugeklappt, bis du sie öffnest. */
export const FOLDABLE = ['week', 'goals', 'pad'];

/** Kennzahlen für den Kennzahlen-Block: [id, Name]. */
export const METRICS = [
  ['hrv', 'HRV'],
  ['rhr', 'Ruhepuls'],
  ['body', 'Körperwerte'],
  ['steps', 'Schritte'],
  ['stress', 'Stress'],
  ['sleep', 'Schlafdauer'],
  ['resp', 'Atemfrequenz'],
  ['restorative', 'Erholsamer Schlaf'],
  ['perf', 'Schlafperformance'],
  ['strain', 'Strain'],
  ['kcal', 'Kalorien'],
  ['sit', 'Sitzzeit'],
];
export const DEFAULT_METRICS = ['hrv', 'rhr', 'body', 'steps'];
export const MIN_METRICS = 4;
export const MAX_METRICS = 6;

/** Tageszeit: morgens 4–11 Uhr, tagsüber 11–18 Uhr, abends ab 18 Uhr (und in der Nacht). */
export function daySlot(hour) {
  return hour >= 4 && hour < 11 ? 'morgen' : hour >= 11 && hour < 18 ? 'tag' : 'abend';
}

/** Was zur Tageszeit oben steht: morgens Morgen-Check → Bericht → Training, tagsüber Training → Lifestyle, abends Rückblick → Schlafenszeit.
 *  Die Frage nach der Anstrengung (nur nach einer neuen Einheit) steht morgens nach dem Morgen-Check, sonst ganz oben. */
export const SLOT_ORDER = {
  morgen: ['journal', 'rpe', 'report', 'training'],
  tag: ['rpe', 'training', 'life'],
  abend: ['rpe', 'review', 'bed'],
};

const uniq = (xs) => [...new Set(xs)];
const listOf = (v) => (Array.isArray(v) ? v : []);

/** Gespeicherte Anordnung prüfen und ergänzen – kaputt, alt oder leer ergibt den Standard. */
export function normLayout(raw) {
  const x = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const known = new Set(DEFAULT_ORDER);
  const order = uniq(listOf(x.order).filter((id) => known.has(id)));
  // neue Karten (spätere Versionen) an ihrer Standard-Stelle einfügen
  DEFAULT_ORDER.forEach((id, k) => {
    if (order.includes(id)) return;
    const before = DEFAULT_ORDER.slice(0, k).reverse().find((p) => order.includes(p));
    order.splice(before ? order.indexOf(before) + 1 : 0, 0, id);
  });
  const hidden = uniq(listOf(x.hidden).filter((id) => known.has(id)));
  const mk = new Set(METRICS.map(([k]) => k));
  let metrics = uniq(listOf(x.metrics).filter((k) => mk.has(k))).slice(0, MAX_METRICS);
  if (metrics.length < MIN_METRICS) metrics = uniq([...metrics, ...DEFAULT_METRICS, ...METRICS.map(([k]) => k)]).slice(0, MIN_METRICS);
  const open = uniq(listOf(x.open).filter((id) => FOLDABLE.includes(id)));
  return { auto: x.auto !== false, order, hidden, metrics, open };
}

/** Reihenfolge auf „Heute“: erst die Karten der Tageszeit (wenn „Nach Tageszeit“ an ist), dann der Rest in deiner Reihenfolge. */
export function todayOrder(layout, slot) {
  const L = normLayout(layout);
  const top = L.auto ? SLOT_ORDER[slot] || [] : [];
  return uniq([...top, ...L.order]).filter((id) => !L.hidden.includes(id));
}

/** Karte in der eigenen Reihenfolge um ``dir`` (−1 hoch, +1 runter) verschieben. */
export function moveCard(layout, id, dir) {
  const L = normLayout(layout);
  const k = L.order.indexOf(id);
  const j = k + dir;
  if (k < 0 || j < 0 || j >= L.order.length) return L;
  const order = [...L.order];
  [order[k], order[j]] = [order[j], order[k]];
  return { ...L, order };
}

/** Karte ein- oder ausblenden. */
export function toggleCard(layout, id) {
  const L = normLayout(layout);
  return { ...L, hidden: L.hidden.includes(id) ? L.hidden.filter((x) => x !== id) : [...L.hidden, id] };
}

/** Kennzahl an- oder abwählen (4 bis 6). Ergebnis: { layout, ok } – ok=false, wenn die Grenze erreicht ist. */
export function toggleMetric(layout, key) {
  const L = normLayout(layout);
  if (!METRICS.some(([k]) => k === key)) return { layout: L, ok: false };
  if (L.metrics.includes(key)) {
    if (L.metrics.length <= MIN_METRICS) return { layout: L, ok: false };
    return { layout: { ...L, metrics: L.metrics.filter((k) => k !== key) }, ok: true };
  }
  if (L.metrics.length >= MAX_METRICS) return { layout: L, ok: false };
  return { layout: { ...L, metrics: [...L.metrics, key] }, ok: true };
}

// ------------------------------------------------------------------ Hinweise

const TONE_RANK = { bad: 0, warn: 1, info: 2, good: 3 };
/** Woran man erkennt, dass der KI-Bericht ein Thema schon nennt. */
const SAID = {
  sleep: /schlafschuld|zu wenig schlaf|tiefschlaf|\brem\b|regelmäßig|\bsri\b|schlaf-score|eingeschlafen/,
  hrv: /\bhrv\b/,
  ill: /infekt|krank|ruhepuls|atem/,
  load: /trainingslast|belastung|\blast\b/,
  stress: /stress/,
  train: /spät trainier|training zu spät|früher trainier/,
  zone: /grüne tage|in folge/,
};

/**
 * Höchstens ein Hinweis pro Thema (``topic`` aus engine.buildInsights). Mehrere Schlaf-Hinweise werden einer;
 * gute Nachrichten fallen dabei weg, wenn es zum selben Thema eine Warnung gibt.
 * Was der KI-Bericht von heute schon nennt (``reportText``), wird ausgeblendet – ernste Warnungen (``bad``) bleiben immer.
 */
export function pickInsights(list, reportText = '') {
  const groups = new Map();
  for (const x of listOf(list)) {
    const t = x.topic || x.title;
    if (!groups.has(t)) groups.set(t, []);
    groups.get(t).push(x);
  }
  const out = [];
  for (const [topic, xs] of groups) {
    let items = [...xs].sort((a, b) => (a.prio ?? 5) - (b.prio ?? 5));
    if (items.some((x) => x.tone !== 'good')) items = items.filter((x) => x.tone !== 'good');
    const first = items[0];
    if (topic === 'sleep' && items.length > 1) {
      const tone = items.map((x) => x.tone).sort((a, b) => (TONE_RANK[a] ?? 2) - (TONE_RANK[b] ?? 2))[0];
      out.push({ ...first, tone, text: `${first.text} Außerdem: ${items.slice(1).map((x) => x.title).join(', ')}.`, merged: items.length });
    } else out.push(first);
  }
  const rt = String(reportText || '').toLowerCase();
  const said = (x) => {
    if (!rt || x.tone === 'bad') return false;
    if (x.topic === 'life') return rt.includes(String(x.title || '').replace(/ gestern$/, '').toLowerCase());
    return !!SAID[x.topic]?.test(rt);
  };
  return out.filter((x) => !said(x)).sort((a, b) => (a.prio ?? 5) - (b.prio ?? 5));
}

/** Der ganze Text eines Berichts (alle Felder), zum Vergleichen mit den Hinweisen. */
export function reportText(r) {
  if (!r || typeof r !== 'object') return '';
  const sec = (s) => (s ? [s.text, ...listOf(s.punkte)].join(' ') : '');
  return [r.schlagzeile, r.einschaetzung, r.fokus, sec(r.koerper), sec(r.training), sec(r.ernaehrung), sec(r.schlaf), ...listOf(r.hinweise).map((h) => h?.text)].filter(Boolean).join(' ');
}
