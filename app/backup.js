// Lokale Daten sichern und zusammenführen: Komplett-Backup (verschlüsselt) und Essens-Notspeicher.
// Reine Funktionen ohne DOM und ohne Speicherzugriff – app.js liest und schreibt.

import { openBox, sealBox } from './crypto.js';

export const KIND = 'puls-backup';
export const VERSION = 1;
/** Fester Schlüssel nur für Demo-Backups (enthalten nur Demo-Daten). */
export const DEMO_PASS = 'puls-demo-backup';

/**
 * Was ins Backup kommt und wie es beim Einspielen zusammengeführt wird.
 * Grundsatz: Nichts, was schon auf dem Gerät ist, wird überschrieben – das Backup ergänzt nur.
 */
export const PARTS = {
  journal: 'days', // Morgen-Check und Lifestyle: je Datum vereinigt
  profile: 'fill', // Objekte: fehlende Felder ergänzen
  goals: 'fill',
  pauses: 'pauses', // Krankheitsmodus und Urlaub: je Beginn und Art vereinigt
  settings: 'fill',
  splits: 'fill',
  pushPrefs: 'fill',
  reportAuto: 'keep', // Einzelwert: nur, wenn hier noch nichts steht
  ics: 'keep',
  customQ: 'byId', // eigene Fragen
  illness: 'illness', // Infekt-Angaben
  illAsked: 'set', // beantwortete Rückfragen
  sportAsked: 'set',
  layout: 'keep', // Anordnung von „Heute“
};

const isObj = (v) => v != null && typeof v === 'object' && !Array.isArray(v);
/** Gleich unabhängig von der Reihenfolge der Schlüssel – sonst gilt ein unveränderter Tag als „eingespielt“. */
const canon = (v) => (Array.isArray(v) ? v.map(canon) : isObj(v) ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, canon(v[k])])) : v);
const same = (a, b) => JSON.stringify(canon(a)) === JSON.stringify(canon(b));
/** Fehlende Felder aus dem Backup ergänzen; Reihenfolge und Werte des Geräts bleiben. */
const fill = (local, backup) => {
  const out = { ...local };
  for (const [k, v] of Object.entries(backup)) if (!(k in out)) out[k] = v;
  return out;
};

/** Mahlzeiten aus IndexedDB und dem localStorage-Notspeicher nach id zusammenführen (der Notspeicher ist neuer). */
export function mergeMeals(primary = [], spare = []) {
  const out = new Map();
  for (const m of [...(Array.isArray(primary) ? primary : []), ...(Array.isArray(spare) ? spare : [])]) {
    if (m && m.id != null) out.set(m.id, m);
  }
  return [...out.values()];
}

/** Einen Tag aus Morgen-Check/Lifestyle vereinigen: Häkchen und Uhrzeiten aus beiden, sonst gilt das Gerät. */
export function mergeDay(local, backup) {
  if (!isObj(local)) return backup;
  if (!isObj(backup)) return local;
  const out = fill(local, backup);
  for (const [k, v] of Object.entries(backup)) if (k !== '_t' && v === true) out[k] = true;
  if (isObj(local._t) || isObj(backup._t)) {
    const t = { ...(isObj(local._t) ? local._t : {}) };
    for (const [id, list] of Object.entries(isObj(backup._t) ? backup._t : {})) {
      if (!Array.isArray(list)) continue;
      if (!Array.isArray(t[id])) t[id] = list;
      else {
        const add = list.filter((x) => !t[id].includes(x));
        if (add.length) t[id] = [...t[id], ...add].sort(); // nur neue Uhrzeiten, sonst bleibt die Liste wie sie ist
      }
    }
    out._t = t;
  }
  // Anstrengung je Einheit: fehlende Einheiten aus dem Backup, sonst gilt das Gerät
  if (isObj(local._rpe) && isObj(backup._rpe)) out._rpe = { ...backup._rpe, ...local._rpe };
  return out;
}

function mergePart(how, local, backup) {
  if (backup == null) return local;
  if (local == null) return backup;
  if (how === 'days') {
    if (!isObj(local) || !isObj(backup)) return local;
    const out = { ...local };
    for (const [date, day] of Object.entries(backup)) out[date] = date in local ? mergeDay(local[date], day) : day;
    return out;
  }
  if (how === 'fill') return isObj(local) && isObj(backup) ? fill(local, backup) : local;
  if (how === 'byId') {
    if (!Array.isArray(local) || !Array.isArray(backup)) return local;
    const ids = new Set(local.map((q) => q?.id));
    return [...local, ...backup.filter((q) => q?.id != null && !ids.has(q.id))];
  }
  if (how === 'set') {
    if (!Array.isArray(local) || !Array.isArray(backup)) return local;
    return [...new Set([...local, ...backup])].slice(-200);
  }
  if (how === 'illness') {
    if (!isObj(local) || !isObj(backup)) return local;
    const key = (x) => `${x?.src || ''}|${x?.s || ''}`;
    const pos = Array.isArray(local.pos) ? local.pos : [];
    const have = new Set(pos.map(key));
    return {
      ...fill(local, backup),
      pos: [...pos, ...(Array.isArray(backup.pos) ? backup.pos : []).filter((x) => x?.s && !have.has(key(x)))],
      neg: [...new Set([...(Array.isArray(local.neg) ? local.neg : []), ...(Array.isArray(backup.neg) ? backup.neg : [])])],
    };
  }
  if (how === 'pauses') {
    if (!Array.isArray(local) || !Array.isArray(backup)) return local;
    const key = (x) => `${x?.k || ''}|${x?.s || ''}`;
    const have = new Set(local.map(key));
    return [...local, ...backup.filter((x) => x?.s && x?.k && !have.has(key(x)))].sort((a, b) => (a.s < b.s ? -1 : a.s > b.s ? 1 : 0));
  }
  return local; // 'keep'
}

/** Inhalt des Backups aus den lokalen Daten (nur bekannte Teile, leere weg). */
export function backupPayload({ data = {}, meals = [], photos = {}, demo = false, created = new Date().toISOString() } = {}) {
  const parts = {};
  for (const k of Object.keys(PARTS)) if (data[k] != null) parts[k] = data[k];
  const list = mergeMeals(meals, []);
  const ids = new Set(list.map((m) => m.id));
  const pics = {};
  for (const [id, url] of Object.entries(photos || {})) if (ids.has(id) && typeof url === 'string' && url) pics[id] = url;
  return { kind: KIND, v: VERSION, created, demo: !!demo, data: parts, food: { meals: list, photos: pics } };
}

/**
 * Backup in den lokalen Stand einfügen. ``local`` und ``backup`` haben die Form { data, food: { meals, photos } }.
 * Ergebnis: nur, was sich ändert – geänderte Teile, neue Mahlzeiten, neue Fotos – und Zahlen für die Meldung.
 */
export function mergeBackup(local, backup) {
  const ld = local?.data || {};
  const bd = backup?.data || {};
  const data = {};
  for (const [k, how] of Object.entries(PARTS)) {
    const next = mergePart(how, ld[k], bd[k]);
    if (next != null && !same(next, ld[k])) data[k] = next;
  }
  const lj = isObj(ld.journal) ? ld.journal : {};
  const days = data.journal ? Object.keys(data.journal).filter((d) => !same(data.journal[d], lj[d])).length : 0;
  const have = new Set((local?.food?.meals || []).map((m) => m?.id));
  const meals = (backup?.food?.meals || []).filter((m) => m && m.id != null && !have.has(m.id));
  const all = new Set([...have, ...meals.map((m) => m.id)]);
  const lp = local?.food?.photos || {};
  const photos = {};
  for (const [id, url] of Object.entries(backup?.food?.photos || {})) if (all.has(id) && !lp[id] && typeof url === 'string' && url) photos[id] = url;
  const other = Object.keys(data).filter((k) => k !== 'journal').length;
  return { data, meals, photos, added: { days, meals: meals.length, photos: Object.keys(photos).length, other } };
}

/** Verschlüsselte Datei bauen: lesbar sind nur Art, Datum und ob es ein Demo-Backup ist. */
export async function sealBackup(payload, cache) {
  return { app: 'Puls', kind: KIND, v: VERSION, created: payload.created, demo: !!payload.demo, box: await sealBox(payload, cache) };
}

/** Prüft die Datei. Wirft NO_BACKUP, wenn es kein Puls-Backup ist. */
export function checkBackup(env) {
  if (!isObj(env) || env.kind !== KIND || !isObj(env.box) || typeof env.box.data !== 'string') throw new Error('NO_BACKUP');
  return env;
}

/** Backup öffnen – mit gemerktem Schlüssel oder Passwort (Fehler wie openBox: NEED_PASSPHRASE, WRONG_PASSPHRASE). */
export async function openBackup(env, passphrase, cache) {
  checkBackup(env);
  const { data } = await openBox(env.box, passphrase, cache);
  if (!isObj(data) || data.kind !== KIND) throw new Error('NO_BACKUP');
  return { ...data, data: isObj(data.data) ? data.data : {}, food: { meals: Array.isArray(data.food?.meals) ? data.food.meals : [], photos: isObj(data.food?.photos) ? data.food.photos : {} } };
}
