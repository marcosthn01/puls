// Puls – Oberfläche. Lädt data.enc.json, entschlüsselt sie auf dem Gerät und zeigt die Auswertung.

import * as E from './engine.js';
import { actHrCurve, arcGauge, armTips, bars, bucketMeans, dotStrip, esc, hrCurve, hypnogram, innerOrb, lines, nightCurve, rangeBucket, ring, sleepWindows, strainGauge, orb, startOrbs, tipBusy, wakeMotion, wireTips, zonesIn, holdMotion, MOTION_MS } from './charts.js';
import { isBox, newKey, openBox, sealBox } from './crypto.js';
import * as Backup from './backup.js';
import * as Inf from './infekt.js';
import * as Coach from './coach.js';
import * as Hud from './hud.js';
import * as T from './training.js';
import * as Sp from './sport.js';
import * as Food from './food.js';
import * as Life from './lifestyle.js';
import { cachedStorage } from './lscache.js';
import * as H from './heute.js';
import * as U from './ui.js';

const VERSION = '5.36.0';
const DATA_URL = 'data.enc.json';
const WORKFLOW = 'sync.yml';
const LS = {
  pass: 'puls.pass',
  key: 'puls.key',
  settings: 'puls.settings',
  demo: 'puls.demo',
  gh: 'puls.gh',
  range: 'puls.range',
  journal: 'puls.journal',
  onboarded: 'puls.onboarded',
  lastTrigger: 'puls.lastTrigger',
  push: 'puls.push',
  setupHidden: 'puls.setupHidden',
  pushPrefs: 'puls.pushPrefs',
  profile: 'puls.profile',
  customQ: 'puls.customQ',
  goals: 'puls.goals',
  reportAuto: 'puls.reportAuto',
  theme: Hud.THEME_KEY,
  splits: 'puls.splits',
  feel: 'puls.feel',
  padPending: 'puls.padPending',
  illness: 'puls.illness',
  illAsked: 'puls.illAsked2',
  sportAsked: 'puls.sportAsked',
  recipes: 'puls.recipes',
  illSent: 'puls.illSent',
  illLast: 'puls.illLast',
  mfa: 'puls.mfa',
  ics: 'puls.ics',
  backupAt: 'puls.backupAt',
  needHint: 'puls.needHint',
  recHint: 'puls.recHint',
  layout: 'puls.layout', // Heute: Reihenfolge, ausgeblendete Karten, Kennzahlen
  reportSeen: 'puls.reportSeen',
  lifeTip: 'puls.lifeTip', // Erklär-Blatt beim Lifestyle-Loggen schon einmal gesehen
  pauses: 'puls.pauses', // Krankheitsmodus und Urlaub: [{ s, u, e?, k, inf?, f? }]
  sickAsked: 'puls.sickAsked', // Vorschlag „Krankheitsmodus“ zuletzt abgelehnt am …
  streakSeen: 'puls.streakSeen', // schon gefeierte Serien-Meilensteine
  yearSeen: 'puls.yearSeen', // Jahresrückblick dieses Jahres schon geöffnet
};

const PUSH_KINDS = [
  ['morning', 'Morgenbericht', 'sobald deine Nacht da ist: Recovery, Schlaf, HRV, Training und Schlafenszeit'],
  ['evening', 'Abendbericht', '20–22:30 Uhr: dein Training laut Garmin, Strain, Schritte und wann du ins Bett solltest'],
  ['midday', 'Bewegung & Stress', 'mittags, wenn du deutlich weniger gelaufen bist als sonst oder dein Stress über deinem Normalwert liegt – höchstens 3-mal pro Woche'],
  ['afternoon', 'Trainingsziel', '14–18:30 Uhr: was bis zum Ziel fehlt'],
  ['steps', 'Schritte', 'früher Abend: fehlende Schritte oder „geschafft“'],
  ['bedtime', 'Schlafenszeit', 'kurz bevor du ins Bett solltest'],
  ['weekly', 'Woche', 'freitags Wochenziel, sonntags Wochenbericht'],
  ['pad', 'Walking-Pad', 'kurze Bestätigung nach dem Laufen'],
  ['monthly', 'Monat & Jahr', 'am 1. des Monats dein Monatsrückblick, ab 1. Dezember einmal der Hinweis auf deinen Jahresrückblick'],
];

/** localStorage mit Zwischenspeicher (siehe lscache.js): jeder Schlüssel wird nur einmal gelesen.
 *  Ändert ein anderer Tab etwas (storage-Ereignis), wird neu gelesen. */
const ls = cachedStorage();
addEventListener('storage', (e) => ls.forget(e.key));
// Bis 5.8.0 wurden Rückfragen beim Antippen als erledigt gemerkt, ohne die Antwort zu speichern
ls.del('puls.illAsked');

// Darstellung: „Premium“ (Standard) oder „Sci-Fi“
document.documentElement.dataset.theme = Hud.themeFor(ls.get(LS.theme, 'premium'));

const state = {
  view: 'loading',
  tab: 'heute',
  backTab: 'heute',
  store: null,
  model: null,
  sel: null,
  demo: !!ls.get(LS.demo),
  demoJournal: {},
  error: null,
  fault: null, // letzter Lade-/Auswertungsfehler für „Diagnose senden“ (ohne Werte)
  stale: null, // { kind } – gezeigt wird der letzte Stand, weil frische Daten gerade nicht kamen
  lastFetch: 0,
  syncing: false,
  range: [7, 30, 90, 180, 365, 0].includes(ls.get(LS.range)) ? ls.get(LS.range) : 30, // 0 = alles
  // Nächstes Zeichnen: 'full' = Aufbau mit Hochzählen (erster Start, neue Daten), 'soft' = kurz überblenden (Tab, Tag)
  animate: 'full',
  sheet: null,
  onboarding: null,
  showAllInsights: false,
  showAllMetrics: false,
  recChart: 'hrv', // Verlauf auf Recovery: HRV, Ruhepuls oder Recovery
  recapYm: null, // Monatsrückblick: gewählter Monat (null = letzter ganzer Monat)
  chat: { busy: false, stream: null, status: '', error: '' },
  sync: null, // { t0, stage } während eines Abrufs
  quick: false, // gezeigt wird der Sofortstart-Stand aus dem Speicher, der frische Abruf läuft noch
};

const app = document.getElementById('app');
const tabbar = document.getElementById('tabbar');
const sheetEl = document.getElementById('sheet');
const ptrEl = document.getElementById('ptr');

// ------------------------------------------------------------------ Symbole

const svg = (body) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;
const I = {
  home: svg('<path d="M3 11l9-7 9 7"/><path d="M5 10v10h14V10"/><path d="M10 20v-6h4v6"/>'),
  recovery: svg('<path d="M12 21s-7-4.4-7-10a4 4 0 0 1 7-2.6A4 4 0 0 1 19 11c0 5.6-7 10-7 10z"/><path d="M8 12h2l1.5-2.5L13 14l1.5-2H16"/>'),
  sleep: svg('<path d="M20 14.5A8 8 0 1 1 9.5 4a6.5 6.5 0 0 0 10.5 10.5z"/>'),
  strain: svg('<path d="M13 2L4 14h7l-1 8 9-12h-7z"/>'),
  coach: svg('<path d="M21 12a8 8 0 0 1-11.8 7L4 20l1.1-4.4A8 8 0 1 1 21 12z"/><path d="M8.5 11h.01M12 11h.01M15.5 11h.01"/>'),
  trends: svg('<path d="M3 3v18h18"/><path d="M7 15l4-4 3 3 5-6"/>'),
  gear: svg('<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/>'),
  back: svg('<path d="M15 18l-6-6 6-6"/>'),
  chevron: svg('<path d="M9 18l6-6-6-6"/>'),
  bed: svg('<path d="M3 18v-6a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v6"/><path d="M3 14h18"/><path d="M7 10V7h4v3"/><path d="M3 18v2M21 18v2"/>'),
  info: svg('<circle cx="12" cy="12" r="9"/><path d="M12 11v5"/><path d="M12 8h.01"/>'),
  check: svg('<circle cx="12" cy="12" r="9"/><path d="M8 12.5l2.5 2.5L16 9.5"/>'),
  alert: svg('<path d="M12 3l10 18H2z"/><path d="M12 10v4"/><path d="M12 17h.01"/>'),
  journal: svg('<path d="M5 4h11a3 3 0 0 1 3 3v13H8a3 3 0 0 1-3-3z"/><path d="M5 17a3 3 0 0 1 3-3h11"/><path d="M9 8h6"/>'),
  sync: svg('<path d="M21 12a9 9 0 1 1-2.6-6.4"/><path d="M21 3v6h-6"/>'),
  bell: svg('<path d="M6 8a6 6 0 1 1 12 0c0 7 3 9 3 9H3s3-2 3-9"/><path d="M10.3 21a1.9 1.9 0 0 0 3.4 0"/>'),
  send: svg('<path d="M22 2L11 13"/><path d="M22 2l-7 20-4-9-9-4z"/>'),
  plus: svg('<path d="M12 5v14M5 12h14"/>'),
  camera: svg('<path d="M4 8h3l1.6-2.4A1.5 1.5 0 0 1 9.9 5h4.2a1.5 1.5 0 0 1 1.3.6L17 8h3a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V9a1 1 0 0 1 1-1z"/><circle cx="12" cy="13" r="3.6"/>'),
  pen: svg('<path d="M4 20h4L19 9l-4-4L4 16z"/><path d="M13.5 6.5l4 4"/>'),
  close: svg('<path d="M6 6l12 12M18 6L6 18"/>'),
  fridge: svg('<rect x="5" y="3" width="14" height="18" rx="2"/><path d="M5 10h14M9 6v2M9 13v3"/>'),
  trash: svg('<path d="M4 7h16M10 11v6M14 11v6"/><path d="M6 7l1 13h10l1-13M9 7V4h6v3"/>'),
  run: svg('<circle cx="14" cy="4.5" r="1.8"/><path d="M8 21l3-6 3 2 1 4"/><path d="M6 12l3-4 5 1 2 4 3 1"/>'),
  bike: svg('<circle cx="6" cy="16" r="3.5"/><circle cx="18" cy="16" r="3.5"/><path d="M6 16l4-8h5l3 8"/><path d="M9 8h3"/>'),
  lift: svg('<path d="M6 7v10M18 7v10M3 9v6M21 9v6M6 12h12"/>'),
  walk: svg('<circle cx="12" cy="4.5" r="1.8"/><path d="M10 21l1.5-6L9 12l1-4 4 1 2 4"/><path d="M14 21l-1-5"/>'),
  swim: svg('<path d="M2 18c2 0 2-1.5 4-1.5S8 18 10 18s2-1.5 4-1.5 2 1.5 4 1.5 2-1.5 4-1.5"/><circle cx="16" cy="7" r="1.8"/><path d="M5 13l5-5 4 3 3-1"/>'),
  act: svg('<path d="M3 12h4l3-8 4 16 3-8h4"/>'),
  drop: svg('<path d="M12 3s6 6.6 6 11a6 6 0 0 1-12 0c0-4.4 6-11 6-11z"/>'),
  coffee: svg('<path d="M5 9h11v5a5 5 0 0 1-5 5h-1a5 5 0 0 1-5-5z"/><path d="M16 10h1.5a2.5 2.5 0 0 1 0 5H16"/><path d="M8 3.5c0 1 1 1.2 1 2.2M11.5 3.5c0 1 1 1.2 1 2.2"/>'),
  fork: svg('<path d="M7 3v8a2 2 0 0 0 2 2v8"/><path d="M11 3v8a2 2 0 0 1-2 2"/><path d="M17 21V3c-2 1-3 3.5-3 6.5V13h3"/>'),
  steth: svg('<path d="M6 3v5a4 4 0 0 0 8 0V3"/><path d="M10 12v3a5 5 0 0 0 10 0v-2"/><circle cx="20" cy="11" r="2"/>'),
  bowl: svg('<path d="M3 11h18a9 9 0 0 1-18 0z"/><path d="M8 7c1-2 3-2 4-3M13 7c.5-1.3 2-1.8 3-2.5"/>'),
  user: svg('<circle cx="12" cy="8.5" r="3.6"/><path d="M4.5 20c1.4-3.6 4.2-5.4 7.5-5.4s6.1 1.8 7.5 5.4"/>'),
  watch: svg('<rect x="7" y="6" width="10" height="12" rx="3"/><path d="M9 6l.6-3h4.8l.6 3M9 18l.6 3h4.8l.6-3"/>'),
  heart: svg('<path d="M12 20s-7-4.4-7-10a4 4 0 0 1 7-2.6A4 4 0 0 1 19 10c0 5.6-7 10-7 10z"/>'),
  steps: svg('<path d="M7 16c-1.6 0-2.5-1.3-2.5-3.2S5.6 7 7.4 7 9.6 9.3 9.4 11.4 8.6 16 7 16z"/><path d="M5.3 18.5h3.4"/><path d="M16.6 13c1.6 0 2.5-1.3 2.5-3.2S18 4 16.2 4 14 6.3 14.2 8.4 15 13 16.6 13z"/><path d="M14.9 15.5h3.4"/>'),
  stress: svg('<path d="M4 15a8 8 0 1 1 16 0"/><path d="M12 15l3.5-4.5"/><path d="M4 19h16"/>'),
  snow: svg('<path d="M12 3v18M4.2 7.5l15.6 9M4.2 16.5l15.6-9"/><path d="M9.5 4.5L12 7l2.5-2.5M9.5 19.5L12 17l2.5 2.5"/>'),
  flame: svg('<path d="M12 21c-3.9 0-6.5-2.6-6.5-6.2 0-3.4 2.4-5.2 3.4-8.3.9 1.8 2 2.8 3.1 3.3.4-2.3 1.4-4.4 3.5-6.3.4 3.3 3 5.5 3 10.3 0 4-2.9 7.2-6.5 7.2z"/>'),
  wine: svg('<path d="M8 3h8l-.4 5.2a3.6 3.6 0 0 1-7.2 0z"/><path d="M12 11.8V20"/><path d="M8.5 20.5h7"/>'),
  phone: svg('<rect x="7" y="2.5" width="10" height="19" rx="2.5"/><path d="M11 18.5h2"/>'),
  sauna: svg('<path d="M3 20h18"/><path d="M5 20v-4h14v4"/><path d="M8 12.5c-1.2-1.3 1.2-2.4 0-3.8M12 12.5c-1.2-1.3 1.2-2.4 0-3.8M16 12.5c-1.2-1.3 1.2-2.4 0-3.8"/>'),
  cold: svg('<path d="M12 3v18M4.2 7.5l15.6 9M4.2 16.5l15.6-9"/><path d="M9.6 4.6 12 7l2.4-2.4M9.6 19.4 12 17l2.4 2.4"/>'),
  lotus: svg('<circle cx="12" cy="5.5" r="2"/><path d="M12 8.5v5"/><path d="M7 13.5l5-2 5 2"/><path d="M4.5 18.5c2.4-1 4.8-1.6 7.5-1.6s5.1.6 7.5 1.6"/>'),
  nap: svg('<path d="M3 19v-5.5h18V19"/><path d="M3 13.5V9.5"/><path d="M7 13.5a2 2 0 1 1 0-.1"/><path d="M13.5 4h4l-4 4.5h4"/>'),
  pill: svg('<path d="M10.2 20.3a4.5 4.5 0 0 1-6.4-6.4l10-10a4.5 4.5 0 0 1 6.4 6.4z"/><path d="M8.8 8.8l6.4 6.4"/>'),
  bag: svg('<rect x="3.5" y="7" width="17" height="12.5" rx="2.2"/><path d="M9 7V5h6v2"/><path d="M3.5 12.5h17"/>'),
  thermo: svg('<path d="M10 14.5V5a2 2 0 0 1 4 0v9.5a4 4 0 1 1-4 0z"/><path d="M12 9.5v6"/>'),
  meal: svg('<path d="M7 3v8a2 2 0 0 0 2 2v8"/><path d="M11 3v8a2 2 0 0 1-2 2"/><path d="M15.5 21v-8.5"/><path d="M15.5 3c2.2 1.2 3 3.5 3 6s-1 3.5-3 3.5"/>'),
  custom: svg('<circle cx="12" cy="12" r="7.5"/><path d="M12 8.5v7M8.5 12h7"/>'),
  calendar: svg('<rect x="3.5" y="5" width="17" height="15.5" rx="2.5"/><path d="M3.5 10h17M8 3v4M16 3v4"/><path d="M8 14h.01M12 14h.01M16 14h.01M8 17.5h.01M12 17.5h.01"/>'),
  star: svg('<path d="M12 3.6l2.6 5.3 5.8.8-4.2 4.1 1 5.8-5.2-2.7-5.2 2.7 1-5.8-4.2-4.1 5.8-.8z"/>'),
  lungs: svg('<path d="M12 4v8"/><path d="M12 12c-1.5-1-3-1-3 1v5c0 1.7-1.6 2.5-3 1.8C4.7 19.2 4 17.8 4 16v-3.5C4 9 6 7 8 7c1.6 0 2.5 1.6 2.5 3"/><path d="M12 12c1.5-1 3-1 3 1v5c0 1.7 1.6 2.5 3 1.8 1.3-.6 2-2 2-3.8v-3.5C20 9 18 7 16 7c-1.6 0-2.5 1.6-2.5 3"/>'),
  trophy: svg('<path d="M8 21h8M12 16v5"/><path d="M7 4h10v5a5 5 0 0 1-10 0z"/><path d="M7 6H4v1a3 3 0 0 0 3 3M17 6h3v1a3 3 0 0 1-3 3"/>'),
  share: svg('<path d="M12 15V3"/><path d="M8 7l4-4 4 4"/><path d="M5 12v7a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-7"/>'),
};
const actIcon = (a = {}) => {
  const type = String(a.type || '');
  const kind = Sp.activityKind(a);
  if (kind === 'run') return I.run;
  if (kind === 'bike') return I.bike;
  if (kind === 'gym') return I.lift;
  if (/walk|hik/.test(type)) return I.walk;
  if (/swim/.test(type)) return I.swim;
  return I.act;
};

// ------------------------------------------------------------------ Formatierung

const pad = (n) => String(n).padStart(2, '0');
const de1 = (v) => (v == null ? '–' : (Math.round(v * 10) / 10).toFixed(1).replace('.', ','));
const int = (v) => (v == null ? '–' : Math.round(v).toLocaleString('de-DE'));
const todayIso = () => {
  const d = new Date();
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};
/** Jetzt in Ortszeit – für den Schlafplaner („Jetzt ins Bett“). */
const nowLocal = () => {
  const d = new Date();
  return { date: `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`, minutes: d.getHours() * 60 + d.getMinutes() };
};
const asDate = (iso) => new Date(iso + 'T12:00:00');
// Datumsformate einmal anlegen und wiederverwenden (toLocaleDateString baut bei jedem Aufruf ein neues)
const FMT = {
  weekday: new Intl.DateTimeFormat('de-DE', { weekday: 'long' }),
  long: new Intl.DateTimeFormat('de-DE', { weekday: 'short', day: 'numeric', month: 'long' }),
  full: new Intl.DateTimeFormat('de-DE', { day: 'numeric', month: 'long', year: 'numeric' }),
  clock: new Intl.DateTimeFormat('de-DE', { hour: '2-digit', minute: '2-digit' }),
};
function dayTitle(iso) {
  const t = todayIso();
  if (iso === t) return 'Heute';
  if (iso === E.addDays(t, -1)) return 'Gestern';
  return FMT.weekday.format(asDate(iso));
}
const longDate = (iso) => FMT.long.format(asDate(iso));
const shortDate = (iso) => `${Number(iso.slice(8, 10))}.${Number(iso.slice(5, 7))}.`;
const wdShort = (iso) => ['So', 'Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa'][E.weekday(iso)];
function ago(ts) {
  if (!ts) return 'unbekannt';
  const min = (Date.now() - new Date(ts).getTime()) / 60000;
  if (min < 1.5) return 'gerade eben';
  if (min < 60) return `vor ${Math.round(min)} Min.`;
  if (min < 60 * 24) return `vor ${Math.round(min / 60)} Std.`;
  return `vor ${Math.round(min / 1440)} Tg.`;
}
const zoneColor = (z) => ({ green: 'var(--green)', yellow: 'var(--yellow)', red: 'var(--red)' })[z] || 'var(--muted)';
const zoneHex = (z) => ({ green: '#16ec06', yellow: '#ffde00', red: '#ff0026' })[z] || '#8b9198';
const HEX = { sleep: '#7ba1bb', strain: '#0093e7' };
/** Ring mit schwebender Kugel im Inneren. */
const orbRing = (ringSvg, hex, px = 120, co = null) => {
  const core = `<div class="ringorb">${Hud.hudDeco(hex)}${innerOrb(hex, px)}${ringSvg}</div>`;
  if (!co) return core;
  const { left, right } = Hud.callouts(co);
  return `<div class="ringstage"><div class="hco l">${left}</div>${core}<div class="hco r">${right}</div></div>`;
};
const zoneName = (z) => ({ green: 'Grün', yellow: 'Gelb', red: 'Rot' })[z] || '';
const scoreColor = (s) => (s >= 67 ? 'var(--green)' : s >= 34 ? 'var(--yellow)' : 'var(--red)');
/** Farbe des Schlaf-Scores: ab 70 (hoch) grün, ab 55 gelb, darunter rot. */
const sleepScoreColor = (v) => (v >= 70 ? 'var(--green)' : v >= 55 ? 'var(--yellow)' : 'var(--red)');
const sriClass = (v) => (v == null ? '' : v >= E.SRI_GOAL ? 'up' : v < 60 ? 'down' : '');
const sign = (v, digits = 0) => {
  const txt = Math.abs(v).toFixed(digits);
  const zero = Number(txt) === 0;
  return `${zero ? '±' : v > 0 ? '+' : '−'}${txt.replace('.', ',')}`;
};
const clockDE = (m) => E.fmtClock(m);
const isNum = E.isNum;
const fmtVal = (v, digits) => (digits === 'dur' ? E.fmtDur(v) : digits ? de1(v) : int(v));

const ZONE_TEXT = {
  green: 'Gut erholt – heute verkraftest du viel.',
  yellow: 'Halbwegs erholt – moderate Belastung ist okay.',
  red: 'Noch in der Erholung – heute ruhig angehen.',
};

/** Kurze Erklärungen für die (i)-Knöpfe. */
const INFO = {
  life: ['Lifestyle', 'Tippe ein Symbol an, wenn es passiert – Kaffee, Alkohol, spätes Essen, Sauna … Puls merkt sich die Uhrzeit und rechnet aus, wie deine Nacht danach ausfällt: HRV, Recovery, Ruhepuls und Tiefschlaf – alle Verhalten in einem Modell, bereinigt um Training, Schlafdauer und Wochenende. Ab 3 Nächten je Seite siehst du eine Tendenz, ab 5 und einem klaren Ergebnis ist es belastbar. Bei Kaffee zählt das Restkoffein beim Einschlafen (Halbwertszeit 5 Std., über 30 mg stört es) – daraus kommt „Letzter Kaffee bis“. Alles bleibt auf deinem iPhone.'],
  training: ['Training heute', 'Puls lernt aus deinen Garmin-Aktivitäten der letzten 6 Wochen, was du trainierst (z. B. Gym im Push/Pull-Wechsel und Rad), wie lange du fährst und mit welchem Puls. Daraus und aus Recovery, HRV-Trend, Schlaf, Trainingslast und Infekt-Zeichen wird die Empfehlung: Rad mit Dauer und Puls, Gym mit Volumen und Wiederholungen in Reserve. Benenne deine Gym-Einheiten in Garmin „Push“ und „Pull“ – oder tippe es einmal hier an.'],
  illness: ['Infekt-Frühwarnung', 'Ein lernendes Modell: Jede Nacht vergleicht Puls Ruhepuls, HRV, Atemfrequenz, Hauttemperatur und Sauerstoff mit deinem eigenen Normalwert und rechnet aus, wie wahrscheinlich in den nächsten 3 Tagen ein Infekt beginnt. Startwerte kommen aus Studien (Ruhepuls und Atmung steigen oft 1–3 Tage vor den Symptomen); mit jedem Infekt, den du erlebst, lernt Puls dein persönliches Muster. Alkohol, Reisen und harte Trainingstage rechnet es heraus. Ab „erhöht“ zeigt Puls nie volle Recovery an. Eine Schätzung, keine Diagnose.'],
  recovery: ['Recovery', 'Wie erholt dein Körper heute ist (0–100 %). Grün = bereit für harte Belastung, Gelb = moderat, Rot = Erholung. Berechnet aus deiner HRV (über mehrere Nächte gefiltert), deinem Ruhepuls und deinem Schlaf gegen deinen Bedarf – verglichen mit deinen letzten 30 gesunden Nächten. Das ± zeigt, wie genau der Wert heute ist. Kleine Änderungen, die im normalen Schwanken liegen, heißen „unverändert“.'],
  strain: ['Strain', 'Wie stark du Herz und Kreislauf heute belastest (0–21) – der ganze Tag zählt. Der äußere Bogen ist dein Tagesziel: dein gewohntes Training, angepasst an deine Recovery, plus dein normaler Alltag. Steigt deine Trainingslast schon schnell, deckelt Puls das Ziel. Ab 14 ist ein harter Tag, ab 18 sehr hart.'],
  sleep: ['Schlaf', 'Wie viel deines Schlafbedarfs du geschafft hast. Deine Basis lernt Puls aus Nächten, in denen du ausschlafen konntest. Der Bedarf steigt nach harten Tagen und wenn dir Schlaf fehlt, ein Nickerchen senkt ihn. Der Schlafplaner sagt dir, wann du ins Bett solltest.'],
  sleepscore: ['Schlaf-Score', 'Wie gut deine Nacht war (0–100) – Puls rechnet ihn selbst aus Messwerten, es ist nicht Garmins Bewertung. Punkte gibt es für die Dauer gegen deinen Bedarf (35), Effizienz (15), wenige Unterbrechungen (15), Tief- und REM-Schlaf gegen deinen eigenen Schnitt der letzten 30 Tage (je 10), regelmäßige Schlafzeiten (10) und Timing passend zu deinem Chronotyp (5). Liefert deine Uhr die Puls-Kurve der Nacht, kommt Erholsamkeit dazu (5): wann dein Puls zur Ruhe kam – dann rechnet Puls alle Teile auf 100 um. Fehlt ein Teil, zählen die anderen mehr. Ab 85 sehr hoch, ab 70 hoch, ab 55 mittel, ab 40 niedrig, darunter sehr niedrig.'],
  nighthr: ['Puls & HRV in der Nacht', 'Deine Uhr misst nachts laufend Puls und HRV. Puls zeigt sie in 5-Minuten-Schritten auf derselben Zeitachse wie die Schlafphasen darunter. Wichtig ist, wann dein Puls am tiefsten war (Erholungs-Index): Kommt er in der ersten Hälfte der Nacht zur Ruhe, hat sich dein Körper gut erholt. Erst kurz vor dem Aufwachen heißt oft: Er war lange beschäftigt – mit spätem Essen, Alkohol, hartem Training am Abend oder einem Infekt. Puls vergleicht den Zeitpunkt mit deinen letzten 30 Nächten; er zählt im Schlaf-Score (Erholsamkeit) und ein wenig in der Recovery. Die Kurven behält Puls 14 Tage, Tiefpunkt und Zeitpunkt dauerhaft.'],
  breath: ['Atmung in der Nacht', 'Atemfrequenz im Schlaf (Atemzüge pro Minute) und – wenn deine Uhr nachts den Sauerstoff misst (Pulsoximetrie in den Einstellungen der Uhr) – wie oft er um mindestens 3 Prozentpunkte gegen den Wert davor gesunken ist (Abfälle pro Stunde) und wie lange er unter 90 % lag. Puls schaut auf die letzten 30 Nächte: Einzelne Nächte zählen nicht, erst Wiederholungen. „Beobachten“ heißt: mehrere auffällige Nächte oder eine steigende Atemfrequenz. „Ärztlich abklären“ heißt: Der Sauerstoff sinkt in vielen Nächten sehr oft – das kann auf Atemaussetzer hindeuten. Am Handgelenk gemessen, kein medizinischer Befund.'],
  chrono: ['Rhythmus & Chronotyp', 'Der Sleep Regularity Index (SRI) misst Minute für Minute, ob du zur gleichen Uhrzeit wie am Vortag schläfst oder wach bist (100 = jeden Tag gleich). In großen Studien (UK Biobank) sagt er das Sterberisiko stärker voraus als die Schlafdauer – Ziel ab 80. Dein Chronotyp ist deine Schlafmitte an freien Tagen (Wochenende), korrigiert um Nachholschlaf (nach Roenneberg). Sozialer Jetlag ist der Abstand zwischen deiner Schlafmitte an freien und an Arbeitstagen – ab 1 Std. lohnt es sich, ihn zu verkleinern.'],
  hrv: ['HRV', 'Herzfrequenzvariabilität: wie flexibel dein Herzschlag ist, gemessen im Schlaf. Höher als normal = gut erholt. Niedriger = Stress, Infekt, Alkohol oder Ermüdung.'],
  body: ['Körperwerte', 'Je Wert die letzten 7 Nächte als Punkte, das helle Band ist dein persönlicher Normalbereich. Liegt ein Wert daneben, schaut Puls auf den Vortag: Alkohol, Sauna, spätes Essen, Reisen oder ein harter Trainingstag erklären viele Ausreißer. Mehrere auffällige Werte zugleich ohne solchen Grund deuten eher auf einen Infekt hin. Der Gesundheits-Check darunter vergleicht 7 Tage mit deinen 2 Monaten davor.'],
  stress: ['Stress', 'Die Uhr misst über den Tag deine HRV und leitet daraus einen Stresswert ab (0–100) – das ist ein Messwert. Garmins eigene Bewertungen wie Body Battery nutzt Puls bewusst nicht; Erholung und Belastung rechnet Puls selbst aus.'],
  age: ['Puls-Alter', 'Eine Schätzung, wie alt dein Körper wirkt – aus Cardio-Fitness, Ruhepuls, Schlafdauer, Schlafrhythmus (SRI), Krafttraining und Schritten der letzten 30 Tage. Jeder Faktor zählt so viel, wie er in großen Studien das Sterberisiko verändert – verglichen mit Menschen in deinem Alter, gedämpft und höchstens ±5 Jahre. Kein medizinischer Wert.'],
  cardio: ['Cardio-Fitness', 'Wie viel Sauerstoff dein Körper bei voller Belastung aufnehmen kann (VO₂max, ml pro kg und Minute) – der stärkste einzelne Faktor für ein langes, gesundes Leben. Puls schätzt sie selbst, ohne Labortest: aus gleichmäßigen Fahrten mit Leistungsmesser (Puls gegen Watt, verlängert bis zu deinem Max-Puls), aus Läufen und zügigen Touren mit GPS. Ohne solche Einheiten gibt es nur eine grobe Schätzung. Die Spanne zeigt, wie genau sie ist. Garmins eigene VO₂max nutzt Puls nicht.'],
  load: ['Trainingslast', 'Wie viel du zuletzt trainiert hast im Vergleich zu deinem gewohnten Training. Es zählt nur Training (Garmin-Aktivitäten und Walking-Pad), nicht der Alltag – sonst würde jede Trainingsspitze verwässert. Unter 0,8 erholst du dich, 0,8–1,0 hältst du deine Fitness, 1,0–1,3 baust du auf, darüber steigerst du schnell. Die gestrichelten Linien zeigen die nächsten 4 Tage: mit deinem Plan von heute oder mit Pause. Monotonie: wie gleichförmig deine Woche war (ab 2 sehr gleichförmig); Wochenbelastung = Wochenlast × Monotonie, deine Schwelle ist dein eigener 90-%-Wert. Ein grober Hinweis, keine Vorhersage von Verletzungen.'],
  form: ['Fitness & Form', 'Fitness ist der Schnitt deiner Trainingslast der letzten rund 6 Wochen, Ermüdung der der letzten 7 Tage (Banister-Modell). Form = Fitness − Ermüdung: positiv heißt frisch, negativ heißt, du steckst mitten im Training. Für einen wichtigen Tag lohnt es sich, ein paar Tage vorher weniger zu machen, damit die Form steigt.'],
  hrvstatus: ['HRV-Status', 'Dein HRV-Niveau (über mehrere Nächte gefiltert) gegen deinen Normalbereich aus den letzten 60 Tagen: Schnitt ± eine halbe Streuung – die kleinste Änderung, die etwas bedeutet. Darunter: höchstens moderat trainieren. Darüber ist meist gut – steigt aber gleichzeitig deine Last schnell, kann es auch Ermüdung sein, dann locker. Die Schwankung (CV) zeigt, wie unruhig deine HRV über 7 Nächte war; ist sie deutlich höher als sonst, besser kein Maximaltraining (nach Javaloyes 2019 und Plews 2012).'],
  pad: ['Walking-Pad', 'Schritte von deinem Walking-Pad – von Hand eingetragen (Kilometer aus PitPat, umgerechnet mit deiner Schrittlänge) oder über Apple Health und den Kurzbefehl. Wenn du am Schreibtisch läufst, zählt die Uhr kaum mit, weil der Arm still bleibt. Puls zieht ab, was die Uhr in der Zeit schon gezählt hat, und addiert nur den Rest. So zählt nichts doppelt.'],
  food: ['Tages-Check Ernährung', 'Puls vergleicht, was du gegessen hast, mit deinen Tageszielen (aus deinem Garmin-Verbrauch, Training und Ziel) und prüft Eiweiß und seine Verteilung, Ballaststoffe (≥ 30 g), Obst & Gemüse (≥ 400 g), Zucker (WHO: unter 10 % der Kalorien), gesättigte Fette (unter 10 %), Salz (max. 6 g), Alkohol, Hochverarbeitetes und das Timing (letzte Mahlzeit 3 Std. vor dem Schlafen, höchstens 30 mg Restkoffein beim Einschlafen). Der Score kommt abends, wenn der Tag komplett ist. Die Werte schätzt Claude aus deinen Fotos – gut für Tendenzen, nicht aufs Gramm.'],
  report: ['Dein Bericht – passend zur Uhrzeit', 'Der KI-Coach (Claude) schaut sich alle deine Werte an – wie ein Arzt, Trainer und Ernährungscoach zusammen – und schreibt je nach Tageszeit: morgens (4–11 Uhr) Nacht, Erholung und Plan für heute; mittags (11–15 Uhr) Bilanz des Vormittags und was noch ansteht; nachmittags (15–18 Uhr) Training und Essen bis zum Abend; abends (ab 18 Uhr) Tagesbilanz mit deinem Training, Schlafenszeit und Ausblick auf morgen. Ein neuer Bericht entsteht nur, wenn du die App in einer neuen Tageszeit öffnest (oder ein Training dazukommt) – höchstens etwa 4 am Tag, je ca. 5–15 Cent über deinen Claude-Schlüssel (mit Sonnet etwa die Hälfte). Keine ärztliche Diagnose.'],
  nutrition: ['Ernährung heute', 'Dein Bedarf = Alltagsbasis + Training. Alltagsbasis: dein von Garmin gemessener Tagesverbrauch der letzten 2 Wochen ohne das Training – so zählt nichts doppelt. Training rechnet Puls selbst: Minuten in deinen Pulszonen × Kalorien pro Minute (Keytel 2005, nur der Teil über dem Ruheumsatz). Heute kommt die noch geplante Einheit bis zu deinem Strain-Ziel dazu (ab 20 Uhr nicht mehr). Dann dein Ziel. Eiweiß je nach Ziel 1,4–2,0 g pro kg, Kohlenhydrate 3–7 g pro kg je nach Strain, Fett mindestens 0,8 g pro kg. Trinken: 35 ml pro kg, minus Wasser im Essen (0,33 L je 1.000 kcal, ohne Einträge 0,9 L) und aus dem Stoffwechsel (0,13 L je 1.000 kcal), plus Schweiß 0,5–1,0 L je Trainingsstunde. Richtwerte, keine Diät.'],
  'food-gaps': ['Deine Lücken diese Woche', 'Puls mittelt die Vitamine und Mineralstoffe deiner vollständig eingetragenen Tage der letzten 7 Tage (mind. 2 Mahlzeiten, 800 kcal; heute zählt erst ab 20 Uhr mit; Tage fast nur mit Rezepten zählen nicht, weil dort keine Schätzung vorliegt). Liegt ein Wert unter 70 % des Tagesbedarfs (DGE), zeigt Puls ihn – die größten Lücken zuerst – mit drei guten Quellen aus einer festen Tabelle, passend zu deiner Ernährungsform. Ab 3 vollständigen Tagen. Die Werte schätzt Claude aus deinen Fotos.'],
  health: ['Gesundheits-Check', 'Wie ein Arzt auf Trends schaut: Ruhepuls, HRV, Atemfrequenz und Schlaf der letzten Tage werden mit deinen eigenen Werten der 2 Monate davor verglichen. Dazu prüft Puls Schlafrhythmus (SRI), Blutsauerstoff, Hauttemperatur, Bewegung und Schritte gegen feste Richtwerte. Einzelne schlechte Nächte sind normal; wichtig sind Veränderungen über Tage. Bei Hinweisen der Stufe „Arzt“ bitte ärztlich abklären lassen.'],
  journal: ['Morgen-Check', 'Tippe jeden Morgen an, was gestern war (z. B. Alkohol, spätes Essen). Nach ein paar Wochen zeigt Puls, was deine Recovery wirklich hebt oder senkt.'],
};

let toastTimer = null;
/**
 * Kurze Meldung unten. Mit ``onTap`` (Funktion) zum Antippen (z. B. „Analyse fertig – ansehen“),
 * mit ``{ label, run }`` als Meldung plus Knopf daneben (z. B. „Rückgängig“).
 */
function toast(text, onTap = null) {
  document.querySelector('.toast')?.remove();
  const action = onTap && typeof onTap === 'object' ? onTap : null;
  const tap = typeof onTap === 'function' ? onTap : null;
  const el = document.createElement(tap ? 'button' : 'div');
  el.className = tap ? 'toast tap' : action ? 'toast act' : 'toast';
  if (action) {
    el.setAttribute('role', 'status');
    const msg = document.createElement('span');
    msg.textContent = text;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'toast-act';
    btn.dataset.toastAct = '1';
    btn.textContent = action.label || 'Rückgängig';
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      el.remove();
      action.run();
    });
    el.append(msg, btn);
  } else el.textContent = text;
  if (tap) {
    el.addEventListener('click', () => {
      el.remove();
      tap();
    });
  }
  document.body.appendChild(el);
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.remove(), tap || action ? 8000 : 3500);
}

// ------------------------------------------------------------------ Eingaben beim Neuzeichnen behalten

// Was beim letzten Zeichnen drinstand (Chips an/aus, Abschnitte offen) – geändert hat es dann der Nutzer
const baseOn = new WeakMap();
const baseOpen = new WeakMap();
function markBase(root) {
  root.querySelectorAll('[data-q]').forEach((el) => baseOn.set(el, el.classList.contains('on')));
  root.querySelectorAll('details').forEach((el) => baseOpen.set(el, el.open));
}
/** Stabiler Name eines Elements: id, sonst seine data-Attribute, sonst Art und Reihenfolge. */
function fieldKeys(root, sel) {
  const seen = {};
  return [...root.querySelectorAll(sel)].map((el) => {
    let k = el.id ? `#${el.id}` : Object.keys(el.dataset).length ? `${el.tagName}${JSON.stringify(Object.entries(el.dataset).sort())}` : el.tagName;
    if (el.tagName === 'DETAILS') k = `details:${el.querySelector('summary')?.textContent.trim() || ''}`;
    seen[k] = (seen[k] || 0) + 1;
    return [`${k}~${seen[k]}`, el];
  });
}
const FIELDS = 'input:not([type=file]):not([type=hidden]):not([type=button]):not([type=submit]), textarea, select';
function fieldDirty(el) {
  if (el.type === 'checkbox' || el.type === 'radio') return el.checked !== el.defaultChecked;
  if (el.tagName === 'SELECT') {
    const def = [...el.options].find((o) => o.defaultSelected) || el.options[0];
    return el.value !== (def?.value ?? '');
  }
  return el.value !== el.defaultValue;
}
/** Merkt Eingaben, die der Nutzer gemacht hat: Feldwerte, Chips, offene Abschnitte, Fokus mit Cursor und Scroll. */
function snapFields(root, { idsOnly = false } = {}) {
  const snap = { fields: {}, chips: {}, open: {}, focus: null, scroll: root.querySelector('.sheet')?.scrollTop || 0 };
  for (const [k, el] of fieldKeys(root, FIELDS)) {
    if (idsOnly && !el.id && el !== document.activeElement) continue; // das Feld, in dem du gerade tippst, immer
    if (fieldDirty(el)) snap.fields[k] = el.type === 'checkbox' || el.type === 'radio' ? { checked: el.checked } : { value: el.value };
  }
  for (const [k, el] of fieldKeys(root, '[data-q]')) if (baseOn.has(el) && el.classList.contains('on') !== baseOn.get(el)) snap.chips[k] = el.classList.contains('on');
  for (const [k, el] of fieldKeys(root, 'details')) if (baseOpen.has(el) && el.open !== baseOpen.get(el)) snap.open[k] = el.open;
  const a = document.activeElement;
  if (a && a !== document.body && root.contains(a) && a.matches(FIELDS)) {
    const hit = fieldKeys(root, FIELDS).find(([, el]) => el === a);
    let sel = null;
    try {
      sel = a.selectionStart == null ? null : [a.selectionStart, a.selectionEnd];
    } catch {
      sel = null; // Zahl- und Zeitfelder kennen keinen Cursor
    }
    if (hit) snap.focus = { key: hit[0], sel };
  }
  return snap;
}
function restoreFields(root, snap) {
  if (!snap) return;
  for (const [k, el] of fieldKeys(root, FIELDS)) {
    const v = snap.fields[k];
    if (!v) continue;
    if ('checked' in v) el.checked = v.checked;
    else if (el.tagName !== 'SELECT' || [...el.options].some((o) => o.value === v.value)) el.value = v.value;
  }
  for (const [k, el] of fieldKeys(root, '[data-q]')) if (k in snap.chips) el.classList.toggle('on', snap.chips[k]);
  for (const [k, el] of fieldKeys(root, 'details')) if (k in snap.open) el.open = snap.open[k];
  const sheet = root.querySelector('.sheet');
  if (sheet && snap.scroll) sheet.scrollTop = snap.scroll;
  if (snap.focus) {
    const el = fieldKeys(root, FIELDS).find(([k]) => k === snap.focus.key)?.[1];
    if (el) {
      el.focus({ preventScroll: true });
      try {
        if (snap.focus.sel) el.setSelectionRange(...snap.focus.sel);
      } catch {
        /* Feld ohne Cursor */
      }
      if (!['checkbox', 'radio'].includes(el.type) && el.tagName !== 'SELECT' && fieldDirty(el)) commitOnBlur(el);
    }
  }
}
/** Mitten im Tippen neu gebaut: Safari meldet „change“ (speichert) dann nicht mehr – beim Verlassen nachholen. */
function commitOnBlur(el) {
  let done = false;
  el.addEventListener('change', () => (done = true), { once: true });
  el.addEventListener('blur', () => !done && el.isConnected && el.dispatchEvent(new Event('change', { bubbles: true })), { once: true });
}

// ------------------------------------------------------------------ Journal (Morgen-Check)

const profile = () => ls.get(LS.profile, {});
const lifeIcon = (id) => I[Life.byId[id]?.icon] || I.custom;
const extraQ = () => questions().filter((q) => q.id.startsWith('c_'));
const lifeInsights = () => Life.lifestyleInsights(state.model, journal(), extraQ());
// Demo: alles, was du antippst, bleibt nur im Speicher – deine echten Angaben bleiben unberührt
const ownSplits = () => (state.demo ? state.demoSplits || {} : ls.get(LS.splits, {}));
function saveSplits(v) {
  if (state.demo) state.demoSplits = v;
  else ls.set(LS.splits, v);
}
const sportAsked = () => (state.demo ? state.demoSportAsked || [] : ls.get(LS.sportAsked, []));
function addSportAsked(id) {
  const v = [...new Set([...sportAsked(), String(id)])].slice(-200);
  if (state.demo) state.demoSportAsked = v;
  else ls.set(LS.sportAsked, v);
}
const icsUrl = () => (state.demo ? '' : ls.get(LS.ics, ''));
const splitLabels = () => ({ ...(state.store?.labels || {}), ...ownSplits() });
/** „Angeschlagen“: { date, until } – gilt ab dem Tag des Antippens bis zum Entfernen, höchstens 3 Tage. */
const feelState = () => (state.demo ? state.demoFeel : ls.get(LS.feel, {})) || {};
function saveFeel(v) {
  if (state.demo) state.demoFeel = v;
  else ls.set(LS.feel, v);
}
function feelOn(date) {
  const f = feelState();
  if (!f?.date || !date) return null;
  // Der letzte Datentag steht für „jetzt“ – auch morgens, bevor die Nacht von heute da ist
  const last = state.model?.days?.[state.model.days.length - 1]?.date;
  const now = Life.logDate();
  const d = date === last && now > date ? now : date;
  return d >= f.date && d <= (f.until || f.date) ? 'sick' : null;
}
const reportExtra = () => (feelOn(state.model.days[state.model.days.length - 1].date) || sickNow().on ? 'krank' : '');
const planFor = (i) => T.trainingPlan(state.model, i, { labels: splitLabels(), feel: feelOn(state.model.days[i].date), journal: journal(), sick: sickFor(i) });

// ------------------------------------------------------------------ Krankheitsmodus und Pausen

/** Pausen (krank, Urlaub) – in der Demo nur im Speicher. */
const pauses = () => E.cleanPauses(state.demo ? state.demoPauses || [] : ls.get(LS.pauses, []));
function savePauses(v) {
  const clean = E.cleanPauses(v);
  if (state.demo) state.demoPauses = clean;
  else {
    ls.set(LS.pauses, clean);
    queueStateSync(); // Benachrichtigungen und Widget pausieren mit
  }
}
/** „Heute“ für den Modus: der Tag laut Uhrzeit (bis 4 Uhr der Vortag) – auch wenn die Daten von heute noch fehlen. */
const sickDate = () => Life.logDate();
/** Datum eines Tages im Modell; der letzte Datentag steht für heute. */
function modeDate(i) {
  const m = state.model;
  const d = m.days[i].date;
  return i === m.days.length - 1 && sickDate() > d ? sickDate() : d;
}
/** Rückkehr-Plan für Tag ``i`` (null ohne Krankheitsmodus). */
const sickFor = (i) => (state.model && !state.model.empty ? E.returnPlan(state.model, i, pauses(), { sickToday: feelOn(state.model.days[i].date) === 'sick', date: modeDate(i) }) : null);
/** Krankheitsmodus jetzt: { on, pause, day, left, expired }. */
const sickNow = () => E.sickMode(pauses(), sickDate());
const questions = () => E.journalQuestions(ls.get(LS.customQ, []));
// Das Tagebuch wird nur gelesen (Änderungen über saveJournal): einmal entpacken, nicht bei jedem Neuzeichnen mehrfach
// Ohne Einträge immer dasselbe leere Objekt – sonst verpassen die gemerkten Auswertungen (Lifestyle, Rückblicke) jeden Treffer
const NO_JOURNAL = Object.freeze({});
const journal = () => (state.demo ? state.demoJournal : ls.shared(LS.journal, NO_JOURNAL));

// ------------------------------------------------------------------ Infekt-Lernen: deine Angaben

/** Eigene Angaben: { pos: [{s, e?, src}], neg: [Datum] } – Infekte und „war nicht krank“. */
/** Schon beantwortete Rückfragen (Demo nur im Speicher, damit nichts hängen bleibt). */
const illAsked = () => (state.demo ? state.demoAsked || [] : ls.get(LS.illAsked, []));
function setIllAsked(v) {
  if (state.demo) state.demoAsked = v;
  else ls.set(LS.illAsked, v);
}
const illLocal = () => (state.demo ? state.demoIll || { pos: [], neg: [] } : ls.get(LS.illness, { pos: [], neg: [] }));
function saveIll(v) {
  if (state.demo) state.demoIll = v;
  else ls.set(LS.illness, v);
}
/** Alles, was das Modell lernt: eigene Angaben + „krank“ aus dem Morgen-Check + Störfaktoren (Alkohol, unterwegs). */
function illnessLabels() {
  const own = illLocal();
  const j = journal();
  const pos = [...(own.pos || [])];
  const conf = {};
  const since = E.addDays(todayIso(), -400);
  for (const [date, e] of Object.entries(j)) {
    if (!e) continue;
    if (e.krank) pos.push({ s: date, src: 'journal' });
    if (date < since) continue;
    const a = (e._t?.alkohol || []).length || (e.alkohol ? 1 : 0);
    const c = {};
    if (a) c.a = a;
    if (e.unterwegs) c.u = 1;
    if (Object.keys(c).length) conf[date] = c;
  }
  // Krankheitsmodus: zählt als Infekt (vorläufig, solange er läuft) – außer du hast „kein Infekt“ gesagt
  const today = todayIso();
  for (const p of pauses()) {
    if (p.k !== 'krank' || p.inf === 0 || p.s > today) continue;
    const end = E.pauseEnd(p) < today ? E.pauseEnd(p) : today;
    if (!pos.some((x) => x.s === p.s && x.src !== 'journal')) pos.push({ s: p.s, e: end, src: 'sick' });
  }
  return { pos, neg: [...(own.neg || [])], conf };
}
/** Fürs Modell: dazu die Krank-Einträge aus deinem Kalender (kommen vom Abruf). */
const illnessForModel = (store = state.store) => ({ ...illnessLabels(), cal: store?.illness?.cal || [] });
/** Zum Abruf: deine Angaben + die private iCal-Adresse (leer = Kalender getrennt). */
const illnessUpload = () => ({ ...illnessLabels(), ics: icsUrl() });
function analyzeInput(store) {
  // Von dir korrigierte Sportarten (z. B. Krafttraining → Indoor-Rad) gelten sofort, nicht erst nach dem Abruf
  const fixed = Sp.applySportLabels(store, { ...(store.labels || {}), ...ownSplits() });
  // Anstrengung je Einheit (Tagebuch, nur auf dem Gerät) fließt in die Gym-Last
  return { ...fixed, illness: illnessForModel(store), rpe: Life.rpeMap(journal()) };
}
let modelGen = 0; // zählt jedes sofort gerechnete Modell – eine Rechnung in Etappen merkt so, dass sie überholt ist
function analyzeStore(store, settings) {
  modelGen++;
  state.model = E.analyze(analyzeInput(store), settings);
}
function refreshModel() {
  if (state.store) analyzeStore(state.store, ls.get(LS.settings, {}));
  render();
}
function saveJournal(date, answers) {
  if (state.demo) state.demoJournal = { ...state.demoJournal, [date]: answers };
  else ls.set(LS.journal, { ...ls.get(LS.journal, {}), [date]: answers });
}

// ------------------------------------------------------------------ Daten laden

/** Gewählter Tag vor dem Tausch: bleibt gewählt (oder wieder der neueste). */
function selKeep() {
  return {
    prevDate: state.model && !state.model.empty && state.sel != null ? state.model.days[state.sel]?.date : null,
    wasLatest: !state.model || state.model.empty || state.sel === state.model.days.length - 1,
  };
}

function setStore(store, { animate = true } = {}) {
  slice.id++; // eine noch laufende Auswertung in Etappen ist damit überholt
  const keep = selKeep();
  state.store = store;
  adoptStore(store);
  if (!state.demo) noteAcks();
  analyzeStore(store, ls.get(LS.settings, {}));
  showStore(keep, animate);
}

const slice = { id: 0 };
/**
 * Wie setStore, aber die Auswertung läuft in Etappen: beim Laden mit vielen Tagen sonst ein langer Block, in dem
 * nichts reagiert. Bis sie fertig ist, bleibt die Ansicht, wie sie war. false: ein neuerer Stand oder die Demo kam
 * dazwischen (oder ``stop()``).
 */
async function setStoreSliced(store, { animate = true, stop = () => false } = {}) {
  const id = ++slice.id;
  const gone = () => id !== slice.id || state.demo || stop();
  adoptStore(store);
  const gen = modelGen;
  const model = await E.analyzeSliced(analyzeInput(store), ls.get(LS.settings, {}), { stop: gone });
  if (!model || gone()) return false;
  const keep = selKeep();
  const before = { store: state.store, model: state.model, sel: state.sel };
  state.store = store;
  if (!state.demo) noteAcks();
  // Inzwischen sofort neu gerechnet (z. B. Einstellung geändert): mit dem jetzigen Stand noch einmal
  if (gen !== modelGen) analyzeStore(store, ls.get(LS.settings, {}));
  else state.model = model;
  const sel = state.model.empty ? 0 : selFor(keep);
  if (!state.model.empty) state.sel = sel; // Modell und gewählter Tag passen jederzeit zusammen
  // Teure, gemerkte Teile von „Heute“ vorab in eigenen Etappen – das erste Zeichnen bleibt kurz
  const warm = [() => (E.setInfluenceFood(foodList()), E.strongestLever(state.model, journal())), yearHintRow, () => highlightsFor(state.model, sel)];
  for (const fn of state.model.empty ? [] : [...warm, null]) {
    await E.nextTask();
    if (state.store !== store) return false; // Demo oder ein anderer Stand wurde schon gezeigt
    if (gone()) {
      // Ein neuerer Stand ist unterwegs: diesen nicht mehr einblenden (sonst zwei Einblendungen nacheinander) – alles wie vorher
      Object.assign(state, before);
      return false;
    }
    if (fn) safe(fn);
  }
  showStore(keep, animate);
  return true;
}

/** Was die Daten mitbringen und dieses Gerät noch nicht kennt (neues Gerät) – vor dem Auswerten. */
function adoptStore(store) {
  prunePadPending(store);
  // Neues Gerät: gelernte Infekte aus den (verschlüsselten) Daten übernehmen
  if (!state.demo && ls.get(LS.illness, null) == null && store.illness) {
    ls.set(LS.illness, { pos: (store.illness.pos || []).filter((x) => x.src !== 'journal'), neg: store.illness.neg || [] });
    // … samt Kalender-Adresse (sonst trennte der erste Abruf dieses Geräts den Kalender)
    if (ls.get(LS.ics, null) == null && /^https:\/\/\S+$/.test(String(store.illness.ics || ''))) ls.set(LS.ics, store.illness.ics);
  }
  // … und die Einstellungen, die der Abruf von deinem anderen Gerät kennt (sonst schickte dieses Gerät leere)
  const plain = (v) => v && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).length;
  if (!state.demo && ls.get(LS.settings, null) == null && plain(store.settings)) ls.set(LS.settings, store.settings);
  if (!state.demo && ls.get(LS.pushPrefs, null) == null && plain(store.pushPrefs)) ls.set(LS.pushPrefs, store.pushPrefs);
  if (!state.demo && ls.get(LS.goals, null) == null && plain(store.goals)) ls.set(LS.goals, store.goals);
  if (!state.demo && ls.get(LS.pauses, null) == null && Array.isArray(store.pauses) && store.pauses.length) ls.set(LS.pauses, E.cleanPauses(store.pauses));
}

/** Welcher Tag nach dem Tausch gewählt ist. */
function selFor({ prevDate, wasLatest }) {
  const last = state.model.days.length - 1;
  return wasLatest || prevDate == null || state.model.index[prevDate] == null ? last : state.model.index[prevDate];
}

function showStore(keep, animate) {
  state.lastFetch = Date.now();
  if (state.model.empty) {
    state.view = 'nodata';
  } else {
    state.sel = selFor(keep);
    state.view = 'main';
    if (!ls.get(LS.onboarded) && state.onboarding == null) state.onboarding = 0;
  }
  state.animate = animate ? 'full' : false;
  render();
  if (!state.demo && ls.get(LS.onboarded)) askPersist();
}

// Ohne Daten: nach 5, 15 und 60 s von selbst nochmal versuchen (danach beim Zurückkehren in die App oder mit Netz)
const RETRY_S = [5, 15, 60];
const retry = { n: 0, timer: null };
function scheduleRetry() {
  clearTimeout(retry.timer);
  if (retry.n >= RETRY_S.length) return;
  retry.timer = setTimeout(() => !state.demo && loadData({ silent: true }), RETRY_S[retry.n++] * 1000);
}
function resetRetry() {
  clearTimeout(retry.timer);
  retry.n = 0;
}

/** Fehler merken – nur Art, Fehlertyp und Stelle im Code, keine Werte (Zahlen im Text werden zu #). */
function noteFault(kind, err = null, status = null) {
  const where = String(err?.stack || '')
    .split('\n')
    .map((l) => /([\w$.<>]*)(?: \[as [^\]]*\])?[@ (]*(?:\S*\/)?([\w.-]+\.m?js):(\d+):(\d+)/.exec(l))
    .filter(Boolean)
    .slice(0, 4)
    .map((x) => `${x[1] || '?'} ${x[2]}:${x[3]}`);
  state.fault = { kind, status, name: err?.name || '', msg: String(err?.message || '').replace(/\d+(?:[.,]\d+)?/g, '#').slice(0, 160), where };
}

/** Laden hat nicht geklappt: mit Daten den letzten Stand zeigen (mit Hinweis), ohne Daten die Fehleransicht. */
function loadFailed(kind, { silent = false, status = null, err = null } = {}) {
  noteFault(kind, err, status);
  if (state.view === 'lock') {
    // Beim Passwort-Eingeben nichts neu zeichnen
    if (!silent) toast(kind === 'offline' ? 'Keine Verbindung.' : `Laden fehlgeschlagen${status ? ` (${status})` : ''}.`);
    return;
  }
  if (state.store) {
    if (!silent) toast(kind === 'offline' ? 'Keine Verbindung – zeige den letzten Stand.' : `Laden fehlgeschlagen${status ? ` (${status})` : ''} – zeige den letzten Stand.`);
    if (state.stale?.kind !== kind && !DATA_FAULTS.includes(state.stale?.kind)) {
      state.stale = { kind };
      if (state.view === 'main') render();
    }
  } else {
    state.view = 'error';
    state.error = kind;
    render();
  }
  scheduleRetry();
}

const DATA_FAULTS = ['data', 'decrypt', 'analyze', 'gzip']; // Daten kamen an, ließen sich aber nicht öffnen/auswerten
let loading = null;
/** Daten holen und öffnen. Läuft schon ein Abruf, wird auf ihn gewartet. */
function loadData(opts = {}) {
  if (state.demo) return startDemo();
  loading ||= fetchData(opts).finally(() => {
    loading = null;
  });
  return loading;
}

let fetchCtl = null; // laufender Abruf { ctl, t0 } – hängt er, bricht die Rückkehr in die App ihn ab
/** Hängenden Abruf (länger als 3 s) abbrechen, damit gleich ein neuer starten kann. */
async function restartHangingLoad() {
  if (!fetchCtl || Date.now() - fetchCtl.t0 < 3000) return;
  fetchCtl.ctl.abort('neu');
  await loading;
}

/** Vom Inline-Script in index.html schon gestarteter Abruf (nur beim Öffnen, höchstens 20 s alt) – oder null. */
function takePrefetch() {
  const pre = window.__pulsPre;
  window.__pulsPre = null;
  return pre?.net && pre.ctl && Date.now() - pre.t0 < 20e3 ? pre : null;
}

async function fetchData({ silent = false, swap: swapNew = false } = {}) {
  let res;
  let box;
  const pre = takePrefetch();
  const ctl = pre?.ctl || new AbortController();
  fetchCtl = { ctl, t0: pre?.t0 || Date.now() };
  const failed = (err) => (ctl.signal.reason === 'neu' ? null : loadFailed(err?.name === 'AbortError' || ctl.signal.aborted ? 'timeout' : 'offline', { silent, err }));
  // Server antwortet gar nicht: nicht ewig im Kreisel (30 s bis zur Antwort, 2 Min. für die Daten selbst)
  let timer = setTimeout(() => ctl.abort(), Math.max(0, 30e3 - (Date.now() - fetchCtl.t0)));
  let error = null;
  try {
    // no-cache statt no-store: der Browser fragt mit ETag/Last-Modified nach – unverändert kommt nur „304“ ohne Inhalt
    res = await (pre?.net || fetch(DATA_URL, { cache: 'no-cache', signal: ctl.signal }));
    clearTimeout(timer);
    timer = setTimeout(() => ctl.abort(), 120e3);
    box = await res.json().catch((err) => (err?.name === 'SyntaxError' ? undefined : Promise.reject(err)));
  } catch (err) {
    error = err;
  } finally {
    clearTimeout(timer);
    fetchCtl = null;
  }
  // Der Sofortstart zeigt gleich den letzten Stand: abwarten – außer es kam ein anderer, gültiger Stand (der gilt dann)
  if (quickRun && (error || !res.ok || !isBox(box) || box.iv === state.box?.iv)) await quickRun;
  if (error) return state.demo ? null : failed(error);
  // Nach dem Sofortstart (letzter Stand aus dem Speicher): ein neuer Stand kommt ohne Animation, mit kurzem „Aktualisiert“
  const swap = (state.quick || swapNew) && !!state.model;
  state.quick = false;
  if (state.demo) return; // inzwischen läuft die Demo: nichts dazwischenschieben, keine Neuversuche
  if (res.status === 404) {
    resetRetry();
    state.stale = null;
    if (!state.store) {
      state.view = 'nodata';
      state.error = null;
      render();
    }
    return;
  }
  if (!res.ok) return loadFailed('server', { silent, status: res.status });
  if (!isBox(box)) return loadFailed('invalid', { silent }); // kein JSON oder nicht unsere Box (z. B. WLAN-Anmeldeseite)
  if (silent && state.view === 'lock') {
    state.box = box; // beim Passwort-Eingeben nichts neu zeichnen – Entsperren nimmt dann diesen Stand
    return;
  }
  // Aus dem Speicher des Service Workers: erst den letzten Stand zeigen, dann gleich frisch nachladen
  const old = res.headers.get('x-puls-stale') === '1';
  // Grund vom Service Worker (offline, Server-Fehler, falsche Antwort); nur langsam: einfach „letzter Stand“
  const oldKind = { offline: 'offline', server: 'server', invalid: 'invalid' }[res.headers.get('x-puls-why')] || 'cache';
  if (old) scheduleRetry();
  else resetRetry();
  // Antippen des Hinweises (oder „Erneut laden“) brachte nichts Neues: kurz Bescheid geben
  // (Nicht beim Öffnen nach dem Sofortstart – da hast du nichts angetippt.)
  if (old && !silent && state.store && !swap) toast('Noch nichts Neues erreichbar – Puls versucht es gleich nochmal.');
  const wasStale = state.stale;
  if (state.store && state.box && state.box.iv === box.iv) {
    // unverändert – ein kaputter neuer Stand bleibt kaputt, der Hinweis darauf bleibt
    if (!DATA_FAULTS.includes(wasStale?.kind)) state.stale = old ? { kind: oldKind } : null;
    if (!old) state.lastFetch = Date.now();
    if (wasStale?.kind !== state.stale?.kind && state.view === 'main') render();
    return;
  }
  state.stale = old ? { kind: oldKind } : null;
  state.box = box;
  await unlock(box, ls.get(LS.pass), { animate: swap ? false : !silent || !state.model, swap });
  if (old) state.lastFetch = 0; // gleich wieder fragen, sobald du zurückkommst
  applyIntent(); // z. B. Widget-Tipp, während noch die Fehleransicht zu sehen war
}

/**
 * Sofortstart (wie WHOOP/Oura): beim Öffnen den letzten Stand aus dem Speicher des Service Workers sofort zeigen,
 * während der frische Abruf parallel läuft. Nur mit gemerktem Schlüssel (Passwort ableiten dauert). Kam der frische
 * Stand schon an, passiert nichts. Kein „letzter Stand“-Hinweis: der kommt nur, wenn das Netz wirklich nicht liefert.
 */
async function quickStart() {
  if (state.demo || typeof caches === 'undefined') return false;
  const cache = ls.get(LS.key);
  if (!cache?.key) return false;
  const pre = window.__pulsPre?.cached;
  const hit = await (pre ||
    caches.has('puls-data').then((has) => (has ? caches.open('puls-data').then((c) => c.match(new URL(DATA_URL, location.href).pathname)) : null)));
  if (!hit || state.box || state.demo) return false;
  const box = await hit.json().catch(() => null);
  if (!isBox(box) || box.salt !== cache.salt || box.iter !== cache.iter) return false;
  const { data } = await openBox(box, null, cache);
  if (state.box || state.demo || state.view !== 'loading') return false; // frische Daten oder Demo waren schneller
  const store = E.sanitizeStore(data);
  state.box = box;
  // In Etappen auswerten; kommt währenddessen ein anderer Stand vom Netz (state.box neu), gilt der
  if (!(await setStoreSliced(store, { stop: () => state.box !== box }))) return false;
  state.quick = true;
  state.lastFetch = 0; // nicht frisch: beim Zurückkommen gleich wieder fragen
  applyIntent();
  return true;
}
let quickRun = null; // laufender Sofortstart (Promise) – der frische Abruf wartet bei gleichem Stand auf ihn

/** Fehleransicht ohne Daten: Laden oder Auswerten ging schief. */
function showError(kind, err) {
  noteFault(kind, err);
  state.view = 'error';
  state.error = kind;
  render();
}

async function unlock(box, passphrase, { animate = true, swap = false } = {}) {
  let opened;
  try {
    opened = await openBox(box, passphrase, ls.get(LS.key));
  } catch (e) {
    if (state.demo) return; // während des Entschlüsselns die Demo gestartet
    // Nur ein fehlendes oder falsches Passwort führt zum Sperrbildschirm
    if (e.message === 'WRONG_PASSPHRASE' || e.message === 'NEED_PASSPHRASE') {
      if (e.message === 'WRONG_PASSPHRASE') state.error = passphrase && passphrase === ls.get(LS.pass) ? 'changed' : 'wrong';
      state.view = 'lock';
      render();
      return;
    }
    return dataFailed({ BAD_DATA: 'data', NO_GZIP: 'gzip' }[e.message] || 'decrypt', e);
  }
  ls.set(LS.key, opened.cache);
  if (passphrase) ls.set(LS.pass, passphrase);
  if (state.demo) return; // während des Entschlüsselns die Demo gestartet
  const prev = { store: state.store, model: state.model, view: state.view, sel: state.sel };
  try {
    const store = E.sanitizeStore(opened.data);
    state.error = null;
    const fresh = prev.store && store.generated !== prev.store.generated;
    // Neue Werte nach einem Abruf zählen wieder hoch (sonst nur beim ersten Zeichnen der Sitzung) –
    // nur in den Tages-Ansichten; Coach, Trends und Einstellungen bauen sich dabei nicht neu auf
    const shown = await setStoreSliced(store, { animate: animate || (fresh && state.syncing && prev.view === 'main' && DAY_TABS.includes(state.tab)) });
    if (shown && fresh && (state.syncing || swap)) toast('Aktualisiert.');
  } catch (e) {
    // Neue Daten lassen sich nicht auswerten: den letzten guten Stand behalten (oder keinen)
    Object.assign(state, prev);
    dataFailed(e.message === 'BAD_DATA' ? 'data' : 'analyze', e);
  }
}

/** Daten kamen an, lassen sich aber nicht öffnen oder auswerten. */
function dataFailed(kind, err) {
  if (!state.store) return showError(kind, err);
  noteFault(kind, err);
  state.stale = { kind };
  toast('Die neuen Daten lassen sich nicht öffnen – zeige den letzten Stand.');
  if (state.view === 'main') render();
}

async function startDemo() {
  resetRetry();
  state.stale = null;
  const { makeDemoStore } = await import('./demo.js');
  // 120 Tage Vorgeschichte: Langzeit-Trends und Jahresrückblick („seit Mai“) zeigen sich auch in der Demo
  const store = makeDemoStore({ now: new Date(), history: 120 });
  state.demo = true;
  state.demoJournal = store.journal || {};
  state.demoFood = demoFood();
  state.demoFeel = {};
  state.demoSplits = {};
  state.demoSportAsked = [];
  state.demoPauses = [];
  state.demoGoals = {};
  state.demoSickAsked = null;
  state.demoStreakSeen = {};
  state.demoYearSeen = null;
  ls.set(LS.demo, true);
  setStore(store);
}

function stopDemo() {
  state.demo = false;
  ls.del(LS.demo);
  state.store = null;
  state.model = null;
  state.box = null;
  state.view = 'loading';
  state.tab = 'heute';
  render();
  loadData();
}

// ------------------------------------------------------------------ GitHub: Sync auslösen

function defaultRepo() {
  const m = /^([^.]+)\.github\.io$/.exec(location.hostname);
  if (!m) return '';
  const seg = location.pathname.split('/').filter(Boolean)[0];
  return seg ? `${m[1]}/${seg}` : '';
}
const ghConfig = () => ({ repo: defaultRepo(), branch: 'main', token: '', ...ls.get(LS.gh, {}) });
const ghHeaders = (token) => ({ Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' });

async function dispatch(inputs = {}) {
  const gh = ghConfig();
  // Quelle „app“: Du hast Puls offen – fällige Benachrichtigungen werden dann nur still abgehakt
  if (!inputs.source) inputs = { ...inputs, source: 'app' };
  const own = ls.get(LS.splits, {});
  if (Object.keys(own).length && inputs.labels == null) inputs = { ...inputs, labels: JSON.stringify(own) };
  // Laufband-Einträge, die noch nicht in den Daten sind, bei jedem Abruf mitschicken (doppelt schadet nicht)
  const walks = [...new Set([...(inputs.walk ? [inputs.walk] : []), ...padPending().map((p) => p.walk)])];
  if (walks.length) inputs = { ...inputs, walk: walks.join('\n') };
  // Zustand der App verschlüsselt mitschicken (Eingabe „illness“) – bis der Abruf ihn bestätigt, bei jedem Start
  const cache = ls.get(LS.key);
  let illLast = null;
  if (cache?.key && inputs.illness == null) {
    try {
      const block = await stateBlock();
      inputs = { ...inputs, illness: JSON.stringify(await sealBox(block, cache)) };
      illLast = block.h.ill || null;
    } catch {
      /* ohne Zustand starten – der nächste Abruf schickt ihn */
    }
  }
  const res = await fetch(`https://api.github.com/repos/${gh.repo}/actions/workflows/${WORKFLOW}/dispatches`, {
    method: 'POST',
    headers: ghHeaders(gh.token),
    body: JSON.stringify({ ref: gh.branch || 'main', inputs }),
  });
  if (res.status !== 204) {
    const msg = {
      401: 'GitHub-Schlüssel ungültig oder abgelaufen.',
      403: 'Dem GitHub-Schlüssel fehlt „Actions: Read and write“.',
      404: 'Repo nicht gefunden – beim Schlüssel „puls“ ausgewählt?',
      422: 'GitHub lehnt den Start ab.',
    }[res.status];
    throw new Error(msg || `GitHub antwortet mit ${res.status}.`);
  }
  if (illLast) ls.set(LS.illLast, illLast); // zuletzt geschickter Stand (siehe stateBlock)
}

// ------------------------------------------------------------------ Zustand der App für den Abruf
//
// Einstellungen, Push-Auswahl, Abo, Infekt-Angaben und ein Garmin-Code reisen verschlüsselt mit jedem
// Abruf. Erledigt ist etwas erst, wenn data.enc.json die Bestätigung trägt (status.ack) – GitHub ersetzt
// wartende Läufe durch neuere, dann ginge es sonst verloren.

/** Kurze Prüfsumme (SHA-256, 16 Hex-Zeichen): Daran erkennt die App, was der Abruf schon hat. */
async function shortHash(v) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(typeof v === 'string' ? v : JSON.stringify(v)));
  return [...new Uint8Array(buf).slice(0, 8)].map((b) => b.toString(16).padStart(2, '0')).join('');
}
const serverAck = () => {
  const a = state.store?.status?.ack;
  return a && typeof a === 'object' ? a : {};
};
const MFA_MS = 30 * 60e3; // so lange gilt ein Garmin-Code
function pendingMfa() {
  const m = ls.get(LS.mfa);
  if (m?.code && Date.now() - m.at < MFA_MS) return m;
  if (m) ls.del(LS.mfa);
  return null;
}
/**
 * Einstellungen fürs Abruf-Konto: dazu Wochenziele (auch die Standardwerte, die die App zeigt – sonst fehlte die
 * Zielbilanz im Sonntags-Push) und Pausen (Push und Widget pausieren mit, nur wenn gesetzt).
 */
function appSettings() {
  const set = { settings: ls.get(LS.settings, {}), prefs: ls.get(LS.pushPrefs, {}) };
  set.goals = E.normGoals(ls.get(LS.goals, {}));
  const p = E.cleanPauses(ls.get(LS.pauses, []));
  if (p.length) set.pauses = p;
  return set;
}

/**
 * Der Block: Einstellungen und Push-Auswahl immer, alles andere nur, solange es unbestätigt ist.
 * Hat ein anderes Gerät inzwischen eigene Infekt-Angaben oder ein eigenes Abo geschickt, bleibt es dabei –
 * sonst stritten zwei Geräte bei jedem Öffnen darum (mit Test-Nachricht bei jedem Abo-Wechsel).
 */
async function stateBlock(ack = serverAck()) {
  const set = appSettings();
  const block = { v: 2, set, h: { set: await shortHash(set) } };
  const ill = illnessUpload();
  const illH = await shortHash(ill);
  const anyIll = ill.pos.length || ill.neg.length || Object.keys(ill.conf).length || ill.ics;
  const illSent = ls.get(LS.illSent, '');
  // eigener Stand unbestätigt – oder der Abruf hat keinen bzw. noch einen älteren von diesem Gerät
  const illMine = illH !== illSent || !ack.illHash || ack.illHash === ls.get(LS.illLast, '');
  if (illH !== ack.illHash && illMine && (anyIll || illSent)) {
    block.ill = ill;
    block.h.ill = illH;
  }
  const p = ls.get(LS.push);
  if (p?.sub && p.subHash && p.subHash !== ack.subHash && !p.ok && ack.subBad !== p.subHash) {
    block.sub = p.sub;
    block.h.sub = p.subHash;
  }
  const mfa = pendingMfa();
  if (mfa && mfa.h !== ack.mfa) {
    block.mfa = mfa.code;
    block.h.mfa = mfa.h;
  }
  // Anstrengung je Einheit (letzte 180 Tage) für den Abend-Push – nur verschlüsselt, der Abruf speichert sie nicht
  const rpe = recentRpe();
  if (Object.keys(rpe).length) block.rpe = rpe;
  // Stärkster Hebel (aus dem Tagebuch, nur auf dem Gerät) für den Vorschlag im Sonntags-Push – nur verschlüsselt
  const lever = leverForPush();
  block.lever = lever;
  return block;
}
/** { label, v, what } des stärksten Hebels – oder null. */
function leverForPush() {
  if (!state.model || state.model.empty) return null;
  const lv = safe(() => E.strongestLever(state.model, journal(), questions()), null);
  if (!lv?.main || !Number.isFinite(lv.main.value)) return null;
  return { label: String(Life.byId[lv.id]?.label || lv.label || '').slice(0, 40), v: Math.round(lv.main.value), what: lv.main.label === 'Recovery' ? 'Recovery' : 'HRV' };
}
/** Anstrengungen der letzten 180 Tage: { Id: 1–10 } – höchstens die neuesten 400 (der Block muss klein bleiben). */
function recentRpe() {
  const since = E.addDays(todayIso(), -E.RPE.calibDays);
  const j = journal();
  const all = Life.rpeMap(Object.fromEntries(Object.keys(j).filter((d) => d >= since).sort().map((d) => [d, j[d]])));
  const ids = Object.keys(all);
  return ids.length > 400 ? Object.fromEntries(ids.slice(-400).map((id) => [id, all[id]])) : all;
}

/** Was der Abruf bestätigt hat, gilt als erledigt. Merkt sich außerdem, ob die Einstellungen noch offen sind. */
async function noteAcks() {
  const ack = serverAck();
  try {
    const m = ls.get(LS.mfa);
    if (m && (m.h === ack.mfa || Date.now() - m.at >= MFA_MS)) ls.del(LS.mfa);
    if (ack.illHash && ack.illHash === (await shortHash(illnessUpload()))) ls.set(LS.illSent, ack.illHash);
    const p = ls.get(LS.push);
    if (p?.subHash) {
      // bestätigt · der Abruf kennt gar kein Abo mehr (Zustand weg): noch einmal schicken · sonst wie bisher
      // (ein anderes Abo heißt: ein anderes Gerät hat sich angemeldet – darum wird nicht gestritten)
      const ok = p.subHash === ack.subHash ? true : !ack.subHash && ack.subBad !== p.subHash ? false : !!p.ok;
      if (ok !== !!p.ok) ls.set(LS.push, { ...p, ok });
    }
    const open = (await shortHash(appSettings())) !== ack.settingsHash;
    if (open !== state.settingsOpen) {
      state.settingsOpen = open;
      if (state.tab === 'settings' && state.view === 'main' && !state.sheet) render();
    }
  } catch {
    /* nächstes Mal */
  }
}

/** Ist noch etwas unbestätigt? */
async function stateOpen() {
  const b = await stateBlock();
  return b.h.set !== serverAck().settingsHash || !!(b.ill || b.sub || b.mfa);
}

/** Garmin-Login pausiert (Sperrzeit nach abgelehntem Login) bis … – oder 0. */
function blockedUntil() {
  const t = new Date(state.store?.status?.auth_block_until || 0).getTime();
  return Number.isFinite(t) && t > Date.now() ? t : 0;
}
/** Anmeldung gestört oder Sperrzeit: keine automatischen Abrufe, nur „Neu anmelden“. */
function authPaused() {
  const a = state.store?.status?.auth;
  return (!!a && a !== 'ok') || !!blockedUntil();
}

let stateTimer = null;
let stateWaiting = false;
/** Einstellungen & Co. geändert: gebündelt einen Abruf starten – läuft gerade einer, gleich danach. */
function queueStateSync(delay = 2000) {
  if (state.demo || !ghConfig().token) return;
  state.settingsOpen = true;
  clearTimeout(stateTimer);
  stateTimer = setTimeout(() => {
    if (authPaused() && !pendingMfa()) return; // geht mit „Neu anmelden“ mit
    if (state.syncing) stateWaiting = true;
    else triggerSync({}, { quiet: true });
  }, delay);
}

/** Garmin-Code: verschlüsselt im Zustand, bis der Abruf ihn bestätigt (ohne Schlüssel wie früher direkt). */
async function sendMfa(code) {
  if (!ls.get(LS.key)?.key) return triggerSync({ mfa_code: code });
  const at = Date.now();
  ls.set(LS.mfa, { code, at, h: await shortHash(`mfa:${code}:${at}`) });
  if (state.syncing) {
    stateWaiting = true;
    toast('Code gemerkt – er geht gleich nach dem laufenden Abruf raus.');
  } else triggerSync({}, { mfa: true });
}

/** Startet den Garmin-Abruf und lädt nach, sobald neue Daten da sind. */
const sleepMs = (ms) => new Promise((r) => setTimeout(r, ms));
const SYNC_STAGES = [
  ['Garmin-Daten holen', 'Garmin wird abgefragt'],
  ['Benachrichtigungen', 'Wird ausgewertet'],
  ['Morgenwache starten', 'Wird ausgewertet'],
  ['Zwischenspeicher sichern', 'Wird bereitgestellt'],
  ['Seite bauen', 'Wird bereitgestellt'],
  ['upload-pages-artifact', 'Wird bereitgestellt'],
  ['Veröffentlichen', 'Wird bereitgestellt'],
];

/** Den gerade gestarteten Abruf bei GitHub finden bzw. seinen Stand holen (nur kleine Antworten). */
async function ghRun(gh, { since, id }) {
  const base = `https://api.github.com/repos/${gh.repo}/actions`;
  if (id) {
    const res = await fetch(`${base}/runs/${id}`, { headers: ghHeaders(gh.token), cache: 'no-store' });
    return res.ok ? res.json() : null;
  }
  const res = await fetch(`${base}/workflows/${WORKFLOW}/runs?event=workflow_dispatch&per_page=5`, { headers: ghHeaders(gh.token), cache: 'no-store' });
  if (!res.ok) return null;
  const runs = (await res.json()).workflow_runs || [];
  return runs.find((r) => new Date(r.created_at).getTime() >= since - 20000) || null;
}
async function ghStage(gh, run) {
  if (run.status !== 'in_progress') return 'GitHub startet den Abruf';
  try {
    const res = await fetch(`https://api.github.com/repos/${gh.repo}/actions/runs/${run.id}/jobs`, { headers: ghHeaders(gh.token), cache: 'no-store' });
    const job = res.ok ? ((await res.json()).jobs || []).find((j) => j.name === 'sync') : null;
    const step = job?.steps?.find((st) => st.status === 'in_progress');
    if (!job || job.status === 'queued') return 'GitHub startet den Abruf';
    const hit = step && SYNC_STAGES.find(([k]) => step.name.includes(k));
    return hit ? hit[1] : 'Wird vorbereitet';
  } catch {
    return state.sync?.stage || 'Läuft';
  }
}

/**
 * Hat der fertige Lauf neue Daten veröffentlicht? true (Schritt „Veröffentlichen“ geklappt), false (übersprungen
 * oder fehlgeschlagen – dann gibt es nichts Neues zu holen) oder null (unbekannt, z. B. GitHub-API gestört).
 */
async function ghPublished(gh, run) {
  try {
    const res = await fetch(`https://api.github.com/repos/${gh.repo}/actions/runs/${run.id}/jobs`, { headers: ghHeaders(gh.token), cache: 'no-store' });
    const job = res.ok ? ((await res.json()).jobs || []).find((j) => j.name === 'sync') : null;
    const steps = (job?.steps || []).filter((st) => /^Veröffentlichen/.test(st.name || ''));
    if (!steps.length) return null;
    return steps.some((st) => st.conclusion === 'success');
  } catch {
    return null;
  }
}

/** Abruf starten und bis zum Ende verfolgen: Stufe und Sekunden sichtbar, Fehler werden gemeldet. */
async function triggerSync(inputs = {}, { quiet = false, mfa = false } = {}) {
  if (state.demo || state.syncing) return;
  const gh = ghConfig();
  if (!gh.token || !gh.repo) {
    if (!quiet) openSheet({ type: 'setup-sync' });
    return;
  }
  state.syncing = true;
  state.sync = { t0: Date.now(), stage: 'GitHub startet den Abruf' };
  ls.set(LS.lastTrigger, Date.now());
  renderChrome();
  const ticker = setInterval(updateSyncBanner, 1000);
  const before = state.store?.generated;
  const arrived = () => state.store?.generated && state.store.generated !== before;
  try {
    await dispatch(inputs);
    if (!quiet) toast(inputs.mfa_code || mfa ? 'Code gesendet – Anmeldung läuft.' : inputs.source === 'login' ? 'Neue Anmeldung bei Garmin läuft …' : 'Hole neue Daten von Garmin …');
    let run = null;
    let apiOk = true;
    for (let k = 0; k < 80 && !arrived(); k++) {
      await sleepMs(k < 4 ? 2000 : 3000);
      if (apiOk) {
        try {
          run = await ghRun(gh, run ? { id: run.id } : { since: state.sync.t0 });
        } catch {
          run = null;
        }
        if (!run && k >= 8) apiOk = false; // GitHub-API nicht erreichbar: nur noch nach Daten schauen
      }
      if (run?.status === 'completed') {
        // Fertig: erst nachsehen, ob der Lauf etwas veröffentlicht hat – sonst genügt ein Blick auf die Daten.
        // Mit Veröffentlichung: holen, bis der neue Stand da ist (GitHub Pages braucht manchmal ein paar Sekunden;
        // jeder Versuch ohne Neues ist nur ein „304“ ohne Inhalt).
        state.sync.stage = 'Fast fertig';
        updateSyncBanner();
        const tries = (await ghPublished(gh, run)) === false ? 1 : 8;
        for (let j = 0; j < tries && !arrived(); j++) {
          await loadData({ silent: true });
          if (!arrived() && j < tries - 1) await sleepMs(3000);
        }
        if (run.conclusion !== 'success' && !arrived()) {
          if (!quiet || run.conclusion === 'failure') toast('Der Abruf hat nicht geklappt – zieh nach unten, um es nochmal zu versuchen.');
        } else if (run.conclusion !== 'success') {
          toast('Garmin hat nicht alles geliefert – du siehst den letzten Stand.');
        }
        break;
      }
      if (run) {
        state.sync.stage = await ghStage(gh, run);
        updateSyncBanner();
      }
      // Ohne GitHub-API alle ~9 s nach Daten schauen, sonst nur alle ~30 s zur Sicherheit
      if ((!apiOk && k % 3 === 2) || k % 10 === 9) await loadData({ silent: true });
    }
    if (arrived()) {
      const auth = state.store.status?.auth;
      if (auth === 'mfa') toast('Garmin will einen Code – siehe Einstellungen.');
      else if (auth === 'error') toast('Garmin meldet ein Anmeldeproblem.');
    }
  } catch (e) {
    if (!quiet) toast(e.message || 'Sync konnte nicht gestartet werden.');
  } finally {
    clearInterval(ticker);
    state.syncing = false;
    state.sync = null;
    renderChrome();
    // Während des Abrufs Geändertes (Einstellungen, Code …) gleich hinterherschicken, falls noch offen
    if (stateWaiting) {
      stateWaiting = false;
      stateOpen()
        .then((open) => open && queueStateSync(500))
        .catch(() => {});
    }
  }
}

/** Morgens, wenn die Nacht noch fehlt: auf den Abruf der Morgenwache achten und dann sofort laden. */
let nightTimer = null;
function nightMissing() {
  const m = state.model;
  if (state.demo || !m || m.empty || state.view !== 'main') return false;
  const now = new Date();
  const mins = now.getHours() * 60 + now.getMinutes();
  if (mins < 4 * 60 || mins >= 12 * 60 + 30) return false;
  const last = m.days[m.days.length - 1];
  return !(last.date === todayIso() && last.sleep);
}
function watchNight() {
  if (nightTimer) return;
  let seen = null;
  nightTimer = setInterval(async () => {
    if (!nightMissing()) {
      clearInterval(nightTimer);
      nightTimer = null;
      return;
    }
    if (document.visibilityState !== 'visible' || state.syncing) return;
    const gh = ghConfig();
    if (!gh.token) return loadData({ silent: true });
    try {
      const res = await fetch(`https://api.github.com/repos/${gh.repo}/actions/workflows/${WORKFLOW}/runs?per_page=1&status=completed`, { headers: ghHeaders(gh.token), cache: 'no-store' });
      const run = res.ok ? ((await res.json()).workflow_runs || [])[0] : null;
      if (run && seen && run.id !== seen) await loadData({ silent: true });
      if (run) seen = run.id;
    } catch {
      /* nächstes Mal */
    }
  }, 30000);
}

function autoSync() {
  if (state.demo || state.view !== 'main' || state.syncing || !ghConfig().token) return;
  // Anmeldung gestört oder Sperrzeit: kein automatischer Abruf (der könnte einen Passwort-Login auslösen)
  if (authPaused()) return;
  const age = Date.now() - new Date(state.store?.generated || 0).getTime();
  if (age < 5 * 60e3 || Date.now() - ls.get(LS.lastTrigger, 0) < 3 * 60e3) return;
  triggerSync({}, { quiet: true });
}

async function refresh() {
  if (state.demo) return toast('Demo-Daten');
  if (ghConfig().token && authPaused()) {
    await loadData({ silent: true }); // vielleicht klappt es inzwischen wieder
    if (authPaused()) {
      toast(state.store?.status?.auth === 'mfa' ? 'Garmin wartet auf deinen Code – gib ihn in den Einstellungen ein.' : 'Garmin-Anmeldung nötig – tippe in den Einstellungen auf „Neu anmelden“.');
      setTab('settings');
      return;
    }
  }
  if (ghConfig().token) {
    ls.del(LS.lastTrigger);
    triggerSync();
  } else {
    await loadData({ silent: true });
    toast('Neu geladen.');
  }
}

// ------------------------------------------------------------------ Benachrichtigungen

const isStandalone = () => window.matchMedia?.('(display-mode: standalone)').matches || navigator.standalone === true;
const pushReady = () => !!ls.get(LS.push) && typeof Notification !== 'undefined' && Notification.permission === 'granted';

function b64urlToBytes(s) {
  const pad2 = '='.repeat((4 - (s.length % 4)) % 4);
  const raw = atob((s + pad2).replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
}

async function enablePush() {
  if (!('serviceWorker' in navigator) || !('PushManager' in window) || typeof Notification === 'undefined') {
    toast(isStandalone() ? 'Dein iPhone unterstützt das noch nicht (ab iOS 16.4).' : 'Öffne Puls dafür vom Home-Bildschirm aus.');
    return;
  }
  if (!ghConfig().token) {
    openSheet({ type: 'setup-sync' });
    toast('Zuerst „Automatisch aktualisieren“ einrichten.');
    return;
  }
  const perm = await Notification.requestPermission();
  if (perm !== 'granted') {
    toast('Benachrichtigungen wurden nicht erlaubt.');
    return;
  }
  try {
    const res = await fetch(`push.json?t=${Date.now()}`, { cache: 'no-store' });
    if (!res.ok) throw new Error('Puls ist dafür noch nicht bereit – nach dem nächsten Abruf erneut versuchen.');
    const { publicKey } = await res.json();
    const reg = await navigator.serviceWorker.ready;
    let sub = await reg.pushManager.getSubscription();
    if (sub && ls.get(LS.push)?.publicKey !== publicKey) {
      await sub.unsubscribe();
      sub = null;
    }
    sub ||= await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64urlToBytes(publicKey) });
    if (!ls.get(LS.key)?.key) throw new Error('Puls ist dafür noch nicht bereit – nach dem nächsten Abruf erneut versuchen.');
    // Das Abo geht verschlüsselt mit dem Zustand raus – bis der Abruf es bestätigt, bei jedem Start
    await savePushSub(publicKey, sub);
    // Anmeldung gestört: kein Abruf (der könnte einen Passwort-Login auslösen) – das Abo geht mit „Neu anmelden“ mit
    const paused = authPaused();
    if (!paused) await dispatch({});
    closeSheet();
    render();
    toast(paused ? 'Fertig – die Test-Nachricht kommt, sobald die Garmin-Anmeldung wieder klappt.' : 'Fertig – in ca. 1 Minute kommt eine Test-Nachricht.');
  } catch (e) {
    toast(e.message || 'Hat nicht geklappt.');
  }
}

/** Abo merken (für den Zustand). Bestätigt ist es erst, wenn status.ack.subHash passt. */
async function savePushSub(publicKey, sub) {
  const json = typeof sub.toJSON === 'function' ? sub.toJSON() : sub;
  const subHash = await shortHash(json);
  ls.set(LS.push, { publicKey, at: Date.now(), sub: json, subHash, ok: serverAck().subHash === subHash });
  return subHash;
}

/**
 * Beim Start: Passt das Abo noch zum Schlüssel auf dem Server? Neuer Schlüssel (Zustand auf dem Server
 * war weg) oder vom Push-Dienst abgelehntes Abo: neu abonnieren. Unbestätigt oder verloren: mitschicken
 * (das Abo selbst gilt weiter – neu abonnieren klappt auf dem iPhone oft nur nach Antippen).
 */
async function checkPush() {
  const p = ls.get(LS.push);
  if (state.demo || !p || !state.store || state.stale || !ghConfig().token) return;
  if (!('serviceWorker' in navigator) || !('PushManager' in window) || typeof Notification === 'undefined' || Notification.permission !== 'granted') return;
  let dropped = false;
  try {
    const res = await fetch(`push.json?t=${Date.now()}`, { cache: 'no-store' });
    if (!res.ok) return;
    const { publicKey } = await res.json();
    if (typeof publicKey !== 'string' || !publicKey) return;
    const reg = await Promise.race([navigator.serviceWorker.ready, sleepMs(5000).then(() => null)]);
    if (!reg?.pushManager) return;
    const ack = serverAck();
    let sub = await reg.pushManager.getSubscription();
    const bad = !!p.subHash && ack.subBad === p.subHash; // vom Push-Dienst abgelehnt
    if (sub && (p.publicKey !== publicKey || bad)) {
      await sub.unsubscribe().catch(() => {});
      sub = null;
      dropped = true;
    }
    sub ||= await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64urlToBytes(publicKey) });
    const json = sub.toJSON();
    const subHash = await shortHash(json);
    if (subHash !== p.subHash || publicKey !== p.publicKey || !p.sub) ls.set(LS.push, { publicKey, at: Date.now(), sub: json, subHash, ok: ack.subHash === subHash });
    if (ack.subHash !== subHash && !ls.get(LS.push)?.ok) queueStateSync();
  } catch {
    // Neu abonnieren ging nicht (z. B. nur nach Antippen erlaubt): „Benachrichtigungen“ wieder anbieten
    if (dropped) {
      ls.del(LS.push);
      if (state.view === 'main') render();
    }
  }
}

// ------------------------------------------------------------------ Navigation

const DAY_TABS = ['heute', 'schlaf', 'recovery', 'belastung', 'essen'];
// Fünf Tabs unten; Coach, Trends und Einstellungen sind Unterseiten mit „Zurück“ (Knöpfe in der Kopfzeile)
const TAB_LIST = [
  ['heute', 'Heute', I.home],
  ['schlaf', 'Schlaf', I.sleep],
  ['recovery', 'Recovery', I.recovery],
  ['belastung', 'Strain', I.strain],
  ['essen', 'Essen', I.meal],
];
const SUB_TABS = ['coach', 'trends', 'settings'];

function setTab(tab) {
  if (tab === state.tab) return;
  if (state.tab === 'heute') markReportSeen(); // gelesener Bericht rückt beim nächsten Mal an seinen Platz
  if (!SUB_TABS.includes(tab)) state.backTab = tab;
  else if (!SUB_TABS.includes(state.tab)) state.backTab = state.tab;
  state.tab = tab;
  state.animate = 'soft';
  state.foodOnLast = false; // Essen startet am letzten Tag wieder bei „Heute“
  if (tab === 'settings') state.storageInfo = undefined;
  render();
  window.scrollTo({ top: 0 });
  if (tab === 'coach') scrollChat();
}
function selectDay(i) {
  if (!state.model || i < 0 || i > state.model.days.length - 1) return;
  // Im Essen-Tab von „Heute“ (ohne Garmin-Tag) zurück auf den letzten Datentag
  if (i === state.sel && !foodTodayExtra()) return;
  state.foodOnLast = true;
  state.sel = i;
  state.animate = 'soft';
  render();
}
/** Essen-Tab: auf „Heute“ wechseln, auch wenn Garmin den Tag noch nicht hat. */
function showFoodToday() {
  state.sel = state.model.days.length - 1;
  state.foodOnLast = false;
  state.animate = 'soft';
  render();
}

function renderTabbar() {
  tabbar.hidden = state.view !== 'main' || state.onboarding != null;
  tabbar.innerHTML = TAB_LIST.map(([id, label, icon]) => `<button data-tab="${id}" class="${state.tab === id ? 'on' : ''}" aria-label="${label}">${icon}<span>${label}</span></button>`).join('');
}

// ------------------------------------------------------------------ Rahmen

/** „25 Min.“, „3 Std.“, „2 Tg.“ – wie lange etwas schon so ist. */
function sinceText(ts) {
  const min = ts ? (Date.now() - new Date(ts).getTime()) / 60000 : NaN;
  if (!Number.isFinite(min)) return 'Kurzem';
  if (min < 60) return `${Math.max(1, Math.round(min))} Min.`;
  if (min < 60 * 24) return `${Math.round(min / 60)} Std.`;
  return `${Math.round(min / 1440)} Tg.`;
}
/** Garmin war beim letzten Abruf nicht erreichbar (status.sync) – seit dem letzten echten Garmin-Stand. */
const garminDown = () => !state.demo && state.store?.status?.sync === 'garmin_down';
const garminDownText = () => `Garmin nicht erreichbar seit ${sinceText(state.store?.garminAt || state.store?.generated)}`;

/** Kurz für unter das Uhr-Symbol: „jetzt“, „25 Min.“, „3 Std.“. */
const agoShort = (ts) => (!ts ? '–' : Date.now() - new Date(ts).getTime() < 90e3 ? 'jetzt' : sinceText(ts));
function syncChip() {
  const st = state.store?.status || {};
  const gen = state.store?.generated;
  const stale = gen && Date.now() - new Date(gen).getTime() > 3 * 3600e3;
  const down = !state.syncing && garminDown();
  const cls = state.syncing ? 'busy' : st.auth && st.auth !== 'ok' ? 'bad' : stale || down ? 'warn' : '';
  // Kompakt unter dem Uhr-Symbol, damit der Coach-Knopf daneben passt; Garmin weg: zwei kurze Zeilen
  const label = state.demo ? 'Demo' : state.syncing ? 'lädt …' : down ? `<span>Garmin weg</span><span>${esc(sinceText(state.store?.garminAt || state.store?.generated))}</span>` : esc(agoShort(gen));
  const aria = down ? garminDownText() : state.demo ? 'Demo' : state.syncing ? 'Aktualisiere' : `Aktualisieren · Stand ${ago(gen)}`;
  return `<button class="chip sync${down ? ' down' : ''}" id="syncchip" data-act="refresh" aria-label="${esc(aria)}"><span class="wchip">${I.watch}<span class="dot ${cls}"></span></span><span class="cs-t">${label}</span></button>`;
}
/** Coach als Chat-Knopf rechts oben (statt eigenem Tab). */
const coachBtn = () => (state.view === 'main' && Coach.aiEnabled() ? `<button class="hdbtn coachbtn" data-tab="coach" aria-label="Coach fragen">${I.coach}</button>` : '');
const trendsBtn = () => `<button class="hdbtn" data-tab="trends" aria-label="Trends und Wochenbericht">${I.trends}</button>`;
/** Nur den Sync-Status neu zeichnen (ohne die Seite neu aufzubauen, z. B. während des Chats). */
function renderChrome() {
  if (state.tab === 'heute' && state.view === 'main') return render();
  const chip = document.getElementById('syncchip');
  if (chip) chip.outerHTML = syncChip();
  // Einstellungen: nur den Abruf-Knopf auffrischen – ganz neu zeichnen würde gerade Getipptes stören
  const btn = document.getElementById('garminbtn');
  if (btn) btn.outerHTML = garminButton();
}

function weekStrip() {
  const days = state.model.days;
  const last = days.length - 1;
  const end = Math.min(last, Math.max(state.sel + 3, 6));
  // Essen-Tab ohne Garmin-Tag von heute: hinten ein Feld „heute“
  const today = foodTodayPossible() && end === last ? todayIso() : null;
  const extra = foodTodayExtra();
  const start = Math.max(0, end - (today ? 5 : 6));
  const cells = [];
  for (let k = start; k <= end; k++) {
    const d = days[k];
    const dot = d.zone ? `class="wdot" style="background:${zoneColor(d.zone)};box-shadow:0 0 8px ${zoneColor(d.zone)}"` : 'class="wdot none"';
    cells.push(`<button class="wd ${k === state.sel && !extra ? 'on' : ''}" data-day="${k}" aria-label="${longDate(d.date)}"><span class="wn">${wdShort(d.date)}</span><i ${dot}></i><span class="wnum">${Number(d.date.slice(8))}</span></button>`);
  }
  if (today) cells.push(`<button class="wd ${extra ? 'on' : ''}" data-act="food-today" aria-label="Heute"><span class="wn">${wdShort(today)}</span><i class="wdot none"></i><span class="wnum">${Number(today.slice(8))}</span></button>`);
  return `<nav class="week">${cells.join('')}</nav>`;
}

function dayHeader() {
  const d = state.model.days[state.sel];
  const last = state.model.days.length - 1;
  const extra = foodTodayExtra();
  const canNext = state.sel < last || (foodTodayPossible() && !extra);
  return `<header class="top v4">
    <div class="hd-l"><button class="avatar" data-act="settings" aria-label="Einstellungen">${I.user}</button>${['heute', 'recovery'].includes(state.tab) ? trendsBtn() : ''}</div>
    <div class="datepill">
      <button data-act="day-prev" aria-label="Vorheriger Tag" ${state.sel <= 0 && !extra ? 'disabled' : ''}>${I.back}</button>
      <span><b>${extra ? 'Heute' : dayTitle(d.date)}</b></span>
      <button data-act="day-next" aria-label="Nächster Tag" ${canNext ? '' : 'disabled'}>${I.chevron}</button>
    </div>
    <div class="hd-r">${syncChip()}${coachBtn()}</div>
  </header>${weekStrip()}`;
}

function simpleHeader(title, back = false, right = null) {
  return `<header class="top v4 simple">
    <div class="hd-l">${back ? `<button class="avatar plain" data-act="back" aria-label="Zurück">${I.back}</button>` : `<button class="avatar" data-act="settings" aria-label="Einstellungen">${I.user}</button>`}</div>
    <div class="ptitle">${title}${state.demo && right != null ? '<i class="demo-tag">DEMO</i>' : ''}</div>
    <div class="hd-r">${right ?? syncChip() + coachBtn()}</div>
  </header>`;
}

const syncLabel = () => `${state.sync?.stage || 'Hole neue Daten von Garmin'} …`;
function syncSecs() {
  const s = Math.max(0, Math.round((Date.now() - (state.sync?.t0 || Date.now())) / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}
/** Nur Text und Sekunden im Abruf-Hinweis auffrischen (ohne die Seite neu aufzubauen). */
function updateSyncBanner() {
  const el = document.getElementById('syncbanner');
  if (!el || !state.sync) return;
  el.querySelector('.sb-t').textContent = syncLabel();
  el.querySelector('.sb-s').textContent = syncSecs();
}

function statusBanner() {
  if (state.demo) return '';
  if (state.syncing) return `<div class="banner sync" id="syncbanner"><span class="spinner small"></span><span class="sb-t">${esc(syncLabel())}</span><span class="sb-s">${syncSecs()}</span></div>`;
  const st = state.store?.status || {};
  if (st.auth === 'mfa') return `<button class="banner warn" data-act="settings"><b>Garmin wartet auf einen Code.</b> Tippe hier, um ihn einzugeben.</button>`;
  if (st.auth === 'error') return `<button class="banner bad" data-act="settings"><b>Garmin-Anmeldung fehlgeschlagen.</b> Tippe für Hilfe.</button>`;
  const last = state.model.days[state.model.days.length - 1];
  if (state.sel === state.model.days.length - 1 && nightMissing()) {
    watchNight();
    const auto = ghConfig().token
      ? pushReady()
        ? 'Puls schaut alle 3 Minuten nach und schickt dir eine Mitteilung, sobald sie da ist.'
        : 'Puls schaut alle 3 Minuten nach – sie erscheint dann hier von selbst.'
      : 'Zieh danach hier nach unten, um sie zu holen.';
    return `<div class="banner night"><b>Deine Nacht ist noch nicht bei Garmin.</b> Die Uhr schickt sie meist kurz nach dem Aufwachen – schneller geht's, wenn du kurz Garmin Connect öffnest. ${auto}</div>`;
  }
  if (state.sel === state.model.days.length - 1 && last.date < todayIso()) {
    return `<div class="banner warn">Noch keine Daten von heute. Öffne kurz Garmin Connect, damit die Uhr synchronisiert.</div>`;
  }
  return '';
}

// ------------------------------------------------------------------ Fehler abfangen

// Ausgeblendete Karten: nur Anzahl, Fehlertyp und Stelle im Code – nie Werte
// n zählt verschiedene Karten (nicht jedes Neuzeichnen – sonst wächst die Zahl jede Minute)
const cardErrors = { n: 0, last: [], seen: new Set() };
/** Karte bauen; wirft sie einen Fehler, fehlt nur diese Karte (statt der ganzen Seite). */
function safe(fn, fallback = '') {
  try {
    return fn();
  } catch (err) {
    const stack = String(err?.stack || '');
    // Erkennungszeichen: Fehlertyp + Code-Stellen (darin auch die Stelle, an der die Karte gebaut wird)
    const key = `${err?.name}|${(stack.match(/[\w.-]+\.m?js:\d+:\d+/g) || []).join('<')}`;
    if (cardErrors.seen.has(key)) return fallback;
    cardErrors.seen.add(key);
    cardErrors.n = cardErrors.seen.size;
    const at = /([\w$.<>]*)(?: \[as [^\]]*\])?[@ (]*(?:\S*\/)?([\w.-]+\.m?js):(\d+)/.exec(stack.split('\n').find((l) => /\.m?js:\d+/.test(l)) || '');
    const item = `${err?.name || 'Fehler'}${at ? ` · ${at[1] || '?'} ${at[2]}:${at[3]}` : ''}`;
    if (!cardErrors.last.includes(item)) cardErrors.last = [...cardErrors.last, item].slice(-5);
    console.error(`Puls: Karte ausgeblendet (${err?.name || 'Fehler'})`);
    return fallback;
  }
}

const FAULT_TEXT = {
  offline: 'Keine Verbindung und noch keine gespeicherten Daten. Sobald du wieder Netz hast, lädt Puls von selbst.',
  timeout: 'Der Server antwortet gerade nicht.',
  server: 'Der Server hat gerade ein Problem.',
  invalid: 'Statt deiner Daten kam eine andere Seite an – vielleicht musst du dich erst im WLAN anmelden.',
  data: 'Deine Daten sind beschädigt oder haben ein unbekanntes Format. Meist hilft der nächste Garmin-Abruf.',
  decrypt: 'Deine Daten ließen sich nicht entschlüsseln.',
  analyze: 'Deine Daten ließen sich nicht auswerten.',
  // Ältere iOS-Versionen (vor 16.4) können die gepackten Daten (Format v2) nicht entpacken
  gzip: 'Dein iPhone kann die neuen, gepackten Daten nicht öffnen. Bitte aktualisiere iOS (ab Version 16.4) – danach klappt es wieder.',
};
const LOAD_FAULTS = ['offline', 'timeout', 'server', 'invalid'];

function viewError() {
  const kind = state.error;
  const load = LOAD_FAULTS.includes(kind);
  const status = kind === 'server' && state.fault?.status ? ` (Fehler ${state.fault.status})` : '';
  return `<div class="lock">
    <img class="logo" src="icons/icon-192.png" alt="">
    <h1>Puls</h1>
    <p>${esc((FAULT_TEXT[kind] || 'Da ist etwas schiefgegangen.').replace(/\.$/, `${status}.`))}${load && retry.n < RETRY_S.length ? ' Puls versucht es gleich von selbst nochmal.' : ''}</p>
    <button class="btn" data-act="reload">${load ? 'Erneut versuchen' : 'Erneut laden'}</button>
    <button class="btn ghost" data-act="diag">Diagnose senden</button>
    <button class="linkbtn" data-act="demo">Demo-Daten ansehen</button>
  </div>`;
}

/** Wann der gezeigte Stand entstand: „14:05“, „gestern 14:05“ oder „30.11. 14:05“. */
function standLabel(ts) {
  const t = ts ? new Date(ts) : null;
  if (!t || Number.isNaN(t.getTime())) return 'unbekannt';
  const iso = `${t.getFullYear()}-${pad(t.getMonth() + 1)}-${pad(t.getDate())}`;
  const clock = `${pad(t.getHours())}:${pad(t.getMinutes())}`;
  if (iso === todayIso()) return clock;
  if (iso === E.addDays(todayIso(), -1)) return `gestern ${clock}`;
  return `${shortDate(iso)} ${clock}`;
}
/** Hinweis, wenn gerade nicht der frische Stand zu sehen ist (offline, Server-Fehler, kaputte neue Daten). */
function staleChip() {
  if (!state.stale || state.demo) return '';
  const kind = state.stale.kind === 'cache' && navigator.onLine === false ? 'offline' : state.stale.kind;
  const why = { offline: 'Offline', timeout: 'Keine Antwort', server: 'Server-Fehler', invalid: 'Falsche Antwort', data: 'Neue Daten fehlerhaft', decrypt: 'Neue Daten fehlerhaft', analyze: 'Neue Daten fehlerhaft', gzip: 'iOS-Update nötig' }[kind];
  return `<button class="chip stalechip" data-act="reload" aria-label="Neu laden">${I.alert}<span>${why ? `${why} · ` : ''}letzter Stand von ${esc(standLabel(state.store?.generated))}</span></button>`;
}

/** Technische Angaben zum Weiterschicken – ohne Gesundheitswerte, Daten oder Passwort. */
function diagText() {
  const f = state.fault;
  const sw = 'serviceWorker' in navigator ? (navigator.serviceWorker.controller ? 'aktiv' : 'nicht aktiv') : 'nicht möglich';
  return [
    'Puls-Diagnose (ohne Gesundheitswerte)',
    `Version: ${VERSION}`,
    `Ansicht: ${state.view} · Bereich: ${state.tab}`,
    `Fehler: ${f ? [f.kind, f.status, f.name, f.msg].filter(Boolean).join(' · ') : 'keiner'}`,
    f?.where?.length ? `Stelle: ${f.where.join(' < ')}` : '',
    `Ausgeblendete Karten: ${cardErrors.n}${cardErrors.last.length ? ` (${cardErrors.last.join('; ')})` : ''}`,
    coverageDiag(),
    `Daten: ${state.box ? 'geladen' : 'keine'}${state.store ? ', geöffnet' : ''}${state.stale ? `, letzter Stand (${state.stale.kind})` : ''}`,
    `Service Worker: ${sw} · Netz: ${navigator.onLine ? 'ja' : 'nein'} · Home-Bildschirm: ${isStandalone() ? 'ja' : 'nein'}`,
    `Browser: ${navigator.userAgent}`,
  ]
    .filter(Boolean)
    .join('\n');
}
/** Abdeckung ohne Werte: nur wie viele der letzten 30 Nächte einen Messwert haben, und wie viele Felder Garmin schickt. */
function coverageDiag() {
  const m = state.model;
  if (!m || m.empty || !state.store) return '';
  const c = safe(() => E.dataCoverage(m), null);
  if (!c) return '';
  const inv = state.store.inventory;
  const count = (k) => (inv && typeof inv[k] === 'object' && inv[k] ? Object.keys(inv[k]).length : 0);
  return `Feindaten (30 Tage): ${c.items.map((x) => `${x.key} ${x.n}/${x.of}`).join(', ')} · Felder: Schlaf ${count('sleep')}, HRV ${count('hrv')}, Tag ${count('stats')}`;
}
async function sendDiag() {
  const text = diagText();
  if (navigator.share) {
    try {
      await navigator.share({ title: 'Puls-Diagnose', text });
      return;
    } catch (err) {
      if (err?.name === 'AbortError') return;
    }
  }
  try {
    await navigator.clipboard.writeText(text);
    toast('Diagnose kopiert – z. B. in eine Nachricht einfügen.');
  } catch {
    prompt('Diese Diagnose kopieren:', text);
  }
}

// ------------------------------------------------------------------ Diagramme erst beim Einscrollen zeichnen

const lazy = { n: 0, fns: new Map(), io: null };
/** Platzhalter mit der Höhe des Diagramms; gezeichnet wird, sobald er in die Nähe des sichtbaren Bereichs kommt. */
function lazyChart(fn, height = 140) {
  const id = `lz${++lazy.n}`;
  lazy.fns.set(id, fn);
  return `<div class="lazyc" data-lazy="${id}" style="aspect-ratio:340/${height}"></div>`;
}
function lazyFill(el) {
  const fn = lazy.fns.get(el.dataset.lazy);
  lazy.fns.delete(el.dataset.lazy);
  lazy.io?.unobserve(el);
  if (!fn || !el.isConnected) return;
  const parent = el.parentElement;
  el.outerHTML = U.nbspUnits(safe(fn, ''));
  if (parent) {
    fitAxes(parent);
    armTips(parent);
    Hud.watchNewCharts(parent);
  }
}
/** Nach dem Zeichnen der Seite: Sichtbares sofort, den Rest beim Einscrollen (IntersectionObserver). */
function lazyMount(root) {
  lazy.io?.disconnect();
  lazy.io = null;
  const els = [...root.querySelectorAll('[data-lazy]')];
  if (!els.length) return;
  const near = (window.innerHeight || 800) * 1.15;
  const later = [];
  for (const el of els) (el.getBoundingClientRect().top < near ? lazyFill : (x) => later.push(x))(el);
  if (!later.length) return;
  if (typeof IntersectionObserver !== 'function') return later.forEach(lazyFill);
  lazy.io = new IntersectionObserver((entries) => {
    for (const en of entries) if (en.isIntersecting) lazyFill(en.target);
  }, { rootMargin: '300px 0px' });
  later.forEach((el) => lazy.io.observe(el));
}
function lazyReset() {
  lazy.io?.disconnect();
  lazy.io = null;
  lazy.fns.clear();
}

/**
 * Diagramme sind 340 Einheiten breit und werden auf die Kartenbreite skaliert – die Achsen-Schrift
 * soll trotzdem echt 11 px groß sein (auch auf schmalen iPhones). CSS rechnet mit --axis-k.
 */
function fitAxes(root) {
  for (const svg of root.querySelectorAll('svg.chart')) {
    const w = svg.getBoundingClientRect().width;
    const vb = svg.viewBox?.baseVal?.width;
    if (w > 0 && vb) svg.style.setProperty('--axis-k', Math.max(1, vb / w).toFixed(3));
  }
}

let appShown = ''; // welche Seite gerade gezeichnet ist (Ansicht + Tab)
/** Seite zeichnen. Dieselbe Seite neu (neue Daten, Abruf, Bericht): aufgeklappte Abschnitte, Felder mit id und das Feld, in dem du tippst, behalten. */
function paintApp(shown, html) {
  const snap = appShown === shown ? snapFields(app, { idsOnly: true }) : null;
  app.innerHTML = U.nbspUnits(html); // Zahl und Einheit nie getrennt umbrechen („72 bpm“)
  appShown = shown;
  markBase(app);
  restoreFields(app, snap);
  fitAxes(app);
}
let fullAt = { shown: '', t: 0 }; // letzter voller Aufbau (Seite, Zeit)
function render() {
  renderTabbar();
  renderSheet(); // offenes Blatt nur neu, wenn ein anderes dran ist – Eingaben bleiben
  renderOnboarding();
  E.setInfluenceFood(foodList()); // Koffein aus dem Essen zählt im Einfluss-Modell mit
  let anim = state.animate;
  state.animate = false;
  // Dieselbe Seite gleich danach noch einmal (z. B. Abruf-Hinweis kommt oder geht): den Aufbau nicht abbrechen
  if (!anim && fullAt.shown === `${state.view}|${state.tab}` && performance.now() - fullAt.t < 250) anim = 'again';
  document.body.classList.toggle('chatmode', state.view === 'main' && state.tab === 'coach');
  if (state.view === 'loading') {
    appShown = '';
    app.innerHTML = '<div class="lock"><div class="spinner"></div></div>';
    return;
  }
  if (state.view === 'lock') {
    appShown = '';
    app.innerHTML = viewLock();
    return;
  }
  if (state.view === 'error') {
    appShown = '';
    app.innerHTML = viewError();
    return;
  }
  if (state.view === 'nodata') {
    // Auch ohne Daten (z. B. Garmin-Code in den Einstellungen) bleibt, was du eingibst
    paintApp(`nodata|${state.tab}`, state.tab === 'settings' ? simpleHeader('Einstellungen', true) + viewSettings() : viewNoData());
    return;
  }
  const draft = document.getElementById('askbox')?.value || '';
  lazyReset(); // Diagramme der vorigen Seite vergessen
  const views = { heute: viewToday, schlaf: viewSleep, recovery: viewRecovery, belastung: viewStrain, essen: viewFood, coach: viewCoach, trends: viewTrends, settings: viewSettings };
  let head;
  if (DAY_TABS.includes(state.tab)) head = safe(dayHeader, '') || simpleHeader('Puls');
  else if (state.tab === 'coach') head = simpleHeader('Coach', true, Coach.aiReady() ? `<button class="chip" data-act="chat-new" aria-label="Neuer Chat">${I.plus}Neu</button>` : syncChip());
  else head = simpleHeader(state.tab === 'trends' ? 'Trends' : 'Einstellungen', true);
  // Bricht ein ganzer Bereich ab, bleibt der Rest der App bedienbar
  const body = safe(() => views[state.tab](!!anim), null) ?? card('', `<h3>Dieser Bereich lässt sich gerade nicht anzeigen.</h3><p class="muted small">Die anderen Bereiche funktionieren weiter.</p><button class="btn ghost" data-act="diag" style="margin-top:12px">Diagnose senden</button>`);
  const top = `${state.tab !== 'coach' ? staleChip() : ''}${state.tab === 'heute' ? safe(statusBanner) : ''}`;
  // Voller Aufbau nur beim ersten Zeichnen und mit neuen Daten; Tab- und Tageswechsel blenden nur kurz über
  const full = anim === 'full' || anim === 'again';
  if (anim === 'full') fullAt = { shown: `${state.view}|${state.tab}`, t: performance.now() };
  paintApp(`${state.view}|${state.tab}`, `${head}<div class="screen${full ? ' anim' : anim ? ' fade' : ''}">${top}${body}</div>`);
  lazyMount(app);
  armTips(app); // Diagramme mit Tooltip, die nicht erst beim Einscrollen kommen
  if (draft && document.getElementById('askbox')) document.getElementById('askbox').value = draft;
  if (full) animateCounts();
  // Kugeln und Lichter bewegen sich nach einem Aufbau kurz, dann Standbild (Antippen/Scrollen weckt sie)
  wakeMotion(anim ? MOTION_MS : 0);
  startOrbs(app);
  Hud.afterRender(app, full);
  queueMicrotask(maybeReport);
}

function animateCounts() {
  app.querySelectorAll('[data-count]').forEach((el) => {
    const target = Number(el.dataset.count);
    const digits = Number(el.dataset.digits || 0);
    const suffix = el.dataset.suffix || '';
    const sep = el.dataset.sep === '1';
    const t0 = performance.now();
    const step = (t) => {
      const k = Math.min(1, (t - t0) / 1100);
      const e = 1 - (1 - k) ** 4;
      const v = target * e;
      el.textContent = (sep ? Math.round(v).toLocaleString('de-DE') : v.toFixed(digits).replace('.', ',')) + suffix;
      if (k < 1) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  });
}

function viewLock() {
  const err = { wrong: 'Das Passwort stimmt nicht.', changed: 'Das Passwort wurde geändert – bitte neu eingeben.' }[state.error] || '';
  return `<form class="lock" data-form="unlock">
    <img class="logo" src="icons/icon-192.png" alt="">
    <h1>Puls</h1>
    <p>Deine Daten sind verschlüsselt. Gib einmal dein Daten-Passwort ein – danach nie wieder.</p>
    <input id="pass" type="password" autocomplete="current-password" placeholder="Daten-Passwort" required>
    ${err ? `<p class="error">${err}</p>` : ''}
    <button class="btn" type="submit">Entsperren</button>
    <button class="linkbtn" type="button" data-act="demo">Erst mal mit Demo-Daten ansehen</button>
  </form>`;
}

function viewNoData() {
  const auth = state.store?.status?.auth;
  const text =
    state.error === 'offline'
      ? 'Keine Verbindung und noch keine gespeicherten Daten.'
      : auth === 'mfa'
        ? 'Garmin hat dir einen Bestätigungscode geschickt. Gib ihn in den Einstellungen ein (innerhalb von 30 Min.).'
        : auth === 'error'
          ? 'Die Garmin-Anmeldung ist fehlgeschlagen. Prüfe E-Mail und Passwort in den GitHub-Secrets.'
          : 'Noch keine Daten da. Sobald der erste Garmin-Abruf gelaufen ist, erscheinen sie hier.';
  return `<div class="lock">
    <img class="logo" src="icons/icon-192.png" alt="">
    <h1>Puls</h1>
    <p>${text}</p>
    <button class="btn" data-act="reload">Erneut laden</button>
    <button class="btn ghost" data-act="demo">Demo-Daten ansehen</button>
    <button class="linkbtn" data-act="settings">Einstellungen</button>
  </div>`;
}

// ------------------------------------------------------------------ Bausteine

const infoBtn = (key) => `<button class="infobtn" data-info="${key}" aria-label="Erklärung">i</button>`;
const card = (title, body, cls = '', info = '') => `<section class="card ${cls}">${title ? `<h2>${title}${info ? infoBtn(info) : ''}</h2>` : ''}${body}</section>`;
const insightHtml = (x) => `<div class="insight ${x.tone}"><b>${esc(x.title)}</b><p>${esc(x.text)}</p></div>`;
function tile(k, v, unit = '', s = '') {
  return `<div class="tile"><div class="k">${k}</div><div class="v">${v}${unit ? `<small>${unit}</small>` : ''}</div>${s ? `<div class="s">${s}</div>` : ''}</div>`;
}
function rowLink(icon, color, title, sub, act, extra = '') {
  return `<button class="rowlink" ${act}><span class="ic" style="color:${color}">${icon}</span><span class="rl"><b>${title}</b>${sub ? `<span>${sub}</span>` : ''}</span>${extra}<span class="chev">${I.chevron}</span></button>`;
}
/** Zeiträume im Verlauf: [Tage (0 = alles), kurz, lang]. Ab 6 Monaten als Wochen- bzw. Monatsmittel. */
const RANGES = [[7, '1 W', '1 Woche'], [30, '1 M', '1 Monat'], [90, '3 M', '3 Monate'], [180, '6 M', '6 Monate'], [365, '1 J', '1 Jahr'], [0, 'Alles', 'alle Daten']];
function rangeSeg() {
  return `<div class="seg ranges" role="group" aria-label="Zeitraum">${RANGES.map(([r, short, long]) => `<button data-range="${r}" class="${state.range === r ? 'on' : ''}" aria-label="${long}" aria-pressed="${state.range === r}">${short}</button>`).join('')}</div>`;
}
/** Zeitraum als Satzanfang. */
const rangeText = () => ({ 7: 'Diese Woche', 30: 'Im letzten Monat', 90: 'In den letzten 3 Monaten', 180: 'In den letzten 6 Monaten', 365: 'Im letzten Jahr' })[state.range] || 'Seit Beginn deiner Daten';
/** Einzelne Tage mit Punkten (bis 1 Monat). */
const denseRange = () => state.range > 0 && state.range <= 30;
const monthShort = (iso) => `${E.MONTHS[Number(iso.slice(5, 7)) - 1].slice(0, 3)}${iso.slice(5, 7) === '01' ? ` ${iso.slice(2, 4)}` : ''}`;
/** Was die Verlaufs-Diagramme je Woche bzw. Monat mitteln. */
const AGG_FIELDS = {
  hrv: (x) => x.hrv,
  level: (x) => x.hrvStatus?.level,
  lo: (x) => x.hrvNormal?.[0],
  hi: (x) => x.hrvNormal?.[1],
  rhr: (x) => x.rhr,
  recovery: (x) => x.recovery,
  sleepMin: (x) => x.sleepMin,
  perf: (x) => x.perf,
  need: (x) => (x.sleepMin != null ? x.need?.total : null),
  bed: (x) => x.sleep?.bed,
  wake: (x) => x.sleep?.wake,
  strain: (x) => x.strain,
  score: (x) => x.sleepScore?.value,
};
/**
 * Verlauf im gewählten Zeitraum: ``raw`` die Tage, ``span`` die Punkte im Diagramm – bis 3 Monate die Tage selbst,
 * darüber Wochen- bzw. Monatsmittel (``agg``) im Format eines Tages, damit alle Karten sie gleich zeichnen.
 */
function trendSpan() {
  const i = state.sel;
  const r = state.range;
  const raw = state.model.days.slice(r ? Math.max(0, i - r + 1) : 0, i + 1);
  const by = rangeBucket(r, raw.length);
  // 6 M / 1 J / Alles mit erst wenigen Wochen Daten: einzelne Tage, Beschriftung wie bei 1 bzw. 3 Monaten
  if (!by) return { span: raw, raw, agg: null, labels: raw.map((x) => (r === 7 ? wdShort(x.date) : shortDate(x.date))), every: r === 7 ? 1 : r === 30 || (!(r && r <= 90) && raw.length <= 45) ? 7 : 21 };
  const span = bucketMeans(raw, by, AGG_FIELDS).map((b) => {
    const v = b.values;
    const rec = v.recovery == null ? null : Math.round(v.recovery);
    return {
      date: b.from,
      i: b.last.i,
      agg: by,
      hrv: v.hrv,
      hrvStatus: v.level == null ? null : { level: v.level },
      hrvNormal: v.lo != null && v.hi != null ? [v.lo, v.hi] : null,
      rhr: v.rhr,
      rhr3: null,
      recovery: rec,
      zone: rec == null ? null : E.zoneOf(rec),
      sleepMin: v.sleepMin,
      perf: v.perf,
      need: { total: v.need },
      sleep: v.bed != null && v.wake != null ? { bed: v.bed, wake: v.wake } : null,
      strain: v.strain,
      sleepScore: v.score == null ? null : { value: Math.round(v.score) },
    };
  });
  return { span, raw, agg: by, labels: span.map((x) => (by === 'month' ? monthShort(x.date) : shortDate(x.date))), every: Math.max(1, Math.ceil(span.length / 5)) };
}
/** Legende: was ein Punkt im Verlauf ist. */
const pointName = (agg, night = true) => (agg === 'month' ? 'Monatsschnitt' : agg === 'week' ? 'Wochenschnitt' : night ? 'Nacht' : 'Tag');

function dials(d, anim) {
  const y = state.model.days[d.i - 1];
  const cmp = (cur, prev, fmt, betterUp = true) => {
    if (cur == null || prev == null) return '<span class="capsub">&nbsp;</span>';
    const diff = cur - prev;
    // Pfeil = Richtung, Farbe = Bewertung; unter 3 % grau
    const cls = U.changeTone(cur, prev, betterUp);
    return `<span class="capsub ${cls === 'flat' ? 'muted' : cls}">${diff > 0 ? '▲' : diff < 0 ? '▼' : '•'} ${fmt(Math.abs(diff))} ggü. gestern</span>`;
  };
  const caps = [
    cmp(d.perf, y?.perf, (v) => `${Math.round(v)}`),
    cmp(d.recovery, y?.recovery, (v) => `${Math.round(v)}`),
    d.target ? `<span class="capsub muted">${esc(shortPlan(planFor(d.i)))}</span>` : '<span class="capsub">&nbsp;</span>',
  ];
  const R = { size: 104, stroke: 10, labelSize: 30, anim };
  return `<section class="rings v4">
    <button class="ringbox" data-tab="schlaf">${orbRing(ring({ ...R, value: d.perf, max: 100, color: 'var(--sleep)', label: d.perf == null ? '–' : `${Math.round(d.perf)}%`, count: d.perf == null ? null : Math.round(d.perf), suffix: '%' }), HEX.sleep, 64)}<span class="cap">Schlaf <i>›</i></span>${caps[0]}</button>
    <button class="ringbox" data-tab="recovery">${orbRing(ring({ ...R, value: d.recovery, max: 100, color: zoneColor(d.zone), label: d.recovery == null ? '–' : `${d.recovery}%`, count: d.recovery, suffix: '%' }), zoneHex(d.zone), 64)}<span class="cap">Recovery <i>›</i></span>${caps[1]}</button>
    <button class="ringbox" data-tab="belastung">${orbRing(ring({ ...R, value: d.strain, max: 21, color: 'var(--strain)', label: de1(d.strain), count: d.strain, digits: 1 }), HEX.strain, 64)}<span class="cap">Strain <i>›</i></span>${caps[2]}</button>
  </section>`;
}

// ------------------------------------------------------------------ Heute

/** HUD-Leiste: EKG-Linie im Takt des Ruhepulses der letzten Nacht (nur Zukunfts-Darstellung). */
function telemetry(d) {
  const gen = state.store?.generated;
  const fresh = state.demo || (gen && Date.now() - new Date(gen).getTime() < 3 * 3600e3);
  const bpm = d.rhr ?? d.rhrRef ?? 60;
  return `<div class="telemetry" aria-hidden="true">
    <span class="tl-l"><i class="${fresh ? 'on' : ''}"></i><span class="tl-tag">Bio-Link</span></span>
    <canvas class="ecg" data-bpm="${Math.round(bpm)}" data-color="${zoneHex(d.zone)}"></canvas>
    <span class="tl-r"><b>${d.rhr ?? '–'}</b> bpm</span>
  </div>`;
}

function setupState() {
  return {
    sync: !!ghConfig().token,
    coach: Coach.viaApp() || !!Coach.coachConfig().apiKey,
    // KI-Funktionen ausgeschaltet: der Coach zählt nicht als offener Einrichtungs-Schritt
    ai: Coach.aiEnabled(),
    push: pushReady(),
    pad: !!state.model?.days?.slice(-14).some((d) => d.pad),
  };
}

/** Einrichtung als schmale Zeile unter den Ringen: drei Punkte für Abruf, Coach und Mitteilungen. */
function setupLine() {
  if (state.demo) return '';
  const s = setupState();
  if (ls.get(LS.setupHidden) && s.sync) return '';
  const steps = s.ai ? [s.sync, s.coach, s.push] : [s.sync, s.push];
  const done = steps.filter(Boolean).length;
  if (done === steps.length) return '';
  const dots = steps.map((ok) => `<i class="${ok ? 'on' : ''}"></i>`).join('');
  // Ausblenden erst, wenn der automatische Abruf läuft (vorher bliebe die Zeile trotz „×“ stehen)
  const hide = s.sync ? `<button class="infobtn" data-act="setup-hide" aria-label="Ausblenden">×</button>` : '';
  return `<div class="setupline"><button class="sl-main" data-act="setup-list"><span class="sl-dots">${dots}</span><span class="sl-t"><b>Puls einrichten · ${done} von ${steps.length}</b><span>${!s.sync ? 'Automatisch aktualisieren' : s.ai && !s.coach ? 'KI-Coach aktivieren' : 'Benachrichtigungen'} als Nächstes</span></span><span class="chev">${I.chevron}</span></button>${hide}</div>`;
}
/** Blatt mit den drei Einrichtungs-Schritten (früher die große Karte auf „Heute“). */
function setupListBody() {
  const s = setupState();
  const item = (ok, icon, title, sub, act) =>
    `<button class="setup-item ${ok ? 'ok' : ''}" ${ok ? 'disabled' : act}><span class="ic">${ok ? I.check : icon}</span><span class="rl"><b>${title}</b><span>${ok ? 'Erledigt' : sub}</span></span>${ok ? '' : `<span class="chev">${I.chevron}</span>`}</button>`;
  return `<h3>Puls fertig einrichten</h3>
    <div class="card setup" style="margin-top:12px">
    ${item(s.sync, I.sync, 'Automatisch aktualisieren', 'Frische Daten bei jedem Öffnen · 2 Min.', 'data-act="setup-sync"')}
    ${s.ai ? item(s.coach, I.coach, 'KI-Coach aktivieren', 'Frag alles zu Training & Schlaf · 3 Min.', 'data-act="setup-coach"') : ''}
    ${item(s.push, I.bell, 'Benachrichtigungen', 'Morgen- und Abendbericht, tagsüber Schritte & Training', 'data-act="setup-push"')}
    </div>
    <button class="btn ghost" data-act="sheet-close">Später</button>`;
}

// ------------------------------------------------------------------ Heute: Anordnung nach Tageszeit

const layout = () => H.normLayout(ls.get(LS.layout, null));
const saveLayout = (L) => ls.set(LS.layout, H.normLayout(L));

/** Neuer Bericht steht oben, bis du „Heute“ verlässt – dann rückt er an seinen Platz. */
let reportOnTop = null;
function markReportSeen() {
  if (!reportOnTop) return;
  ls.set(LS.reportSeen, reportOnTop);
  reportOnTop = null;
}
/** Bericht von heute (oder null) und ob er neu ist bzw. gerade entsteht. */
function reportState(m, i) {
  if (state.demo || i !== m.days.length - 1 || !Coach.canAsk()) return { today: null, fresh: false };
  const cached = Coach.cachedReport();
  const today = cached && cached.date === m.days[i].date ? cached : null;
  const outdated = today && (today.phase || 'morgen') !== Coach.reportPhase().key;
  const fresh = (reportRun.busy && (!today || outdated)) || (!!today && !outdated && today.at != null && ls.get(LS.reportSeen, null) !== today.at);
  return { today, fresh };
}

/** Hinweise: einer pro Thema, Schlaf zusammengefasst, ohne das, was der Bericht schon sagt. */
function todayInsights(m, i, rep) {
  const all = safe(() => E.buildInsights(m, i, journal()), []);
  return H.pickInsights(all, rep ? H.reportText(rep.report) : '');
}
function insightsCard(list) {
  if (!list.length) return '';
  const max = list.filter((x) => x.tone === 'bad').length >= 2 ? 2 : 1;
  const shown = state.showAllInsights ? list : list.slice(0, max);
  const more = list.length > max ? `<button class="h2link" data-act="more-insights">${state.showAllInsights ? 'Weniger' : `Alle ${list.length}`}</button>` : '';
  return `<section class="card insights" data-card="insights"><h2>Hinweise${more}</h2>${shown.map(insightHtml).join('')}</section>`;
}

/** Morgen-Check als Zeile: offen immer, erledigt nur morgens. */
function journalRow(m, i, slot) {
  if (i <= 0) return '';
  const date = E.addDays(m.days[i].date, -1);
  const a = journal()[date];
  const yes = a?._done ? questions().filter((q) => a[q.id]).map((q) => q.label) : null;
  if (yes && slot !== 'morgen' && i === m.days.length - 1) return '';
  return yes
    ? `<section class="card slim" data-card="journal">${rowLink(I.check, 'var(--green)', 'Morgen-Check erledigt', esc(yes.join(' · ') || 'Nichts Besonderes'), `data-act="journal" data-date="${date}"`)}</section>`
    : `<section class="card slim journal-cta" data-card="journal">${rowLink(I.journal, 'var(--sleep)', 'Morgen-Check', `Was war ${dayTitle(date) === 'Gestern' ? 'gestern' : 'am Vortag'}? · 10 Sek.`, `data-act="journal" data-date="${date}"`)}</section>`;
}

/** Morgen-Skalen: Energie, Muskelkater (mit Region), Stimmung – je 1–5, ein Tipp, sofort gespeichert. */
function feelBlock(date) {
  const f = Life.feelOf(journal(), date) || {};
  const row = (sc) => {
    const dots = [1, 2, 3, 4, 5].map((v) => `<button class="feel-b${f[sc.id] === v ? ' on' : ''}" data-act="feel" data-k="${sc.id}" data-v="${v}" data-date="${date}" aria-pressed="${f[sc.id] === v}" aria-label="${esc(sc.label)} ${v} von 5">${v}</button>`).join('');
    const where = sc.id === 'sore' && f.sore >= 2
      ? `<div class="feel-where"><span class="muted small">Wo?</span>${Life.SORE_REGIONS.map(([id, label]) => `<button class="feel-r${f.where?.includes(id) ? ' on' : ''}" data-act="feel-where" data-r="${id}" data-date="${date}" aria-pressed="${!!f.where?.includes(id)}">${esc(label)}</button>`).join('')}</div>`
      : '';
    return `<div class="feel-row" data-feel="${sc.id}"><div class="feel-top"><b>${esc(sc.label)}</b><small>1 ${esc(sc.lo)} · 5 ${esc(sc.hi)}</small></div><div class="feel-dots" role="group" aria-label="${esc(sc.label)}">${dots}</div>${where}</div>`;
  };
  return `<div class="feel"><p class="feel-h">Wie fühlst du dich heute Morgen? <span class="muted small">freiwillig</span></p>${Life.FEEL_SCALES.map(row).join('')}</div>`;
}

/** Schlafenszeit als eigene Karte (am Nachmittag und Abend). */
function bedCard(m, i) {
  const h = new Date().getHours();
  if (i !== m.days.length - 1 || (h >= 4 && h < 15)) return '';
  const plan = E.bedtimePlan(m, i);
  return plan ? `<section class="card slim" data-card="bed">${bedRow(plan)}</section>` : '';
}

/** Zuklappbare Karte (Laufband, Trainingswoche, Wochenziele): Zustand bleibt gespeichert. */
function foldCard(id, icon, title, sub, body, L) {
  return `<details class="card fold" data-fold="${id}"${L.open.includes(id) ? ' open' : ''}><summary><span class="ic">${icon}</span><span class="rl"><b>${title}</b>${sub ? `<span>${sub}</span>` : ''}</span><span class="chev">${I.chevron}</span></summary><div class="fold-body">${body}</div></details>`;
}

function viewToday(anim) {
  const m = state.model;
  const i = state.sel;
  const d = m.days[i];
  const isLatest = i === m.days.length - 1;
  const L = layout();
  // Vergangene Tage: Rückblick oben; heute nach Uhrzeit
  const slot = isLatest ? H.daySlot(new Date().getHours()) : 'abend';
  // Bericht ausgeblendet: weder oben noch als Filter für die Hinweise
  const rep = L.hidden.includes('report') ? { today: null, fresh: false } : reportState(m, i);
  // nur für den letzten Tag merken – ein Blick auf einen Vortag ändert nichts am neuen Bericht
  if (isLatest) reportOnTop = rep.fresh && rep.today ? rep.today.at : null;
  const setupShown = !!safe(setupLine);

  // Aktive Kontextkarten: Rückfragen, Infekt-Warnung, Gesundheits-Hinweis, neuer Bericht
  const context = [
    isLatest ? safe(() => sickCard(m, i)) : '',
    isLatest ? safe(() => sickSuggestCard(m)) : '',
    isLatest ? safe(() => illQuestionCard(m)) : '',
    isLatest ? safe(() => sportQuestionCard(m)) : '',
    isLatest ? safe(() => watchSyncRow(m)) : '',
    isLatest ? safe(yearHintRow) : '',
    safe(() => hrAlertRow(m, i)),
    safe(() => illnessRow(m, i)),
    safe(() => healthRow(m, i)),
    rep.fresh ? safe(() => reportCard(m, i)) : '',
  ].join('');

  const cards = {
    journal: () => journalRow(m, i, slot),
    rpe: () => (isLatest ? rpeCard(m) : ''),
    report: () => (!isLatest || rep.fresh || !Coach.aiEnabled() || (setupShown && !Coach.canAsk()) ? '' : reportCard(m, i)),
    training: () => trainingCard(m, i, slot),
    life: () => (isLatest ? lifestyleCard() : ''),
    // Schlafenszeit steht in eigener Karte: im Rückblick nicht noch einmal
    review: () => reviewCard(m, i, { tonight: L.hidden.includes('bed') || !safe(() => bedCard(m, i)) }),
    bed: () => bedCard(m, i),
    metrics: () => metricsCard(m, i, L),
    highlights: () => highlightsCard(m, i),
    // Eine erledigte Einheit steht schon in der Training-Karte
    acts: () => (isLatest && !L.hidden.includes('training') && soloDone(safe(() => planFor(i), null), d) ? '' : dayCard(d, { sleep: false })),
    food: () => (isLatest ? nutritionRow(m, i) : ''),
    insights: () => insightsCard(todayInsights(m, i, rep.today)),
    week: () => weekTrainingCard(m, i, L),
    goals: () => goalsCard(m, i, L),
    pad: () => (isLatest ? padLogRow(d, L) : ''),
  };
  // Jede Karte für sich: ein Fehler blendet nur diese Karte aus
  const body = H.todayOrder(L, slot).map((id) => safe(() => cards[id]?.() || '')).join('');
  return `${safe(() => telemetry(d))}${safe(() => dials(d, anim))}${setupShown ? safe(setupLine) : ''}${context}${body}
    <button class="linkbtn editlink" data-act="layout">${I.pen}<span>Heute bearbeiten</span></button>`;
}

/** „Uhr zuletzt synchronisiert vor 9 Std. – Garmin Connect kurz öffnen“: nur wenn die Uhr selbst länger nicht synchronisiert hat. */
function watchSyncRow(m) {
  const d = m.days[m.days.length - 1];
  const st = E.watchSyncState(state.store, new Date(), { nightMissing: d?.date === todayIso() && !d.sleep });
  if (!st?.stale) return '';
  return `<section class="card slim"><div class="rp-note watchsync"><i style="background:var(--yellow)"></i><div><b>${esc(st.text)}.</b> Sonst fehlen Nacht, Schritte und Training, bis die Uhr ihre Daten schickt.</div></div></section>`;
}

/** Die Uhr hat einen ungewöhnlich hohen oder tiefen Puls in Ruhe gemeldet (Garmin: abnormalHeartRateAlertsCount) – heute oder gestern. */
function hrAlertRow(m, i) {
  const hit = [m.days[i], m.days[i - 1]].find((x) => isNum(x?.stats?.hrAlerts) && x.stats.hrAlerts > 0);
  if (!hit) return '';
  const n = hit.stats.hrAlerts;
  const when = hit === m.days[i] ? (i === m.days.length - 1 ? 'heute' : 'an diesem Tag') : 'am Vortag';
  return `<section class="card slim"><div class="rp-note hralert"><i style="background:var(--yellow)"></i><div><b>Deine Uhr hat ${when} ${n === 1 ? 'einmal' : `${n}-mal`} einen ungewöhnlichen Puls in Ruhe gemeldet.</b> Meist harmlos (Kaffee, Aufregung, Armband verrutscht). Kommt es öfter vor oder fühlst du dich unwohl, lass es ärztlich abklären.</div></div></section>`;
}

function healthRow(m, i) {
  const ht = E.healthTrends(m, i, profile());
  return ht.flags.length
    ? `<section class="card slim">${rowLink(I.alert, ht.verdict === 'arzt' ? 'var(--red)' : 'var(--yellow)', esc(ht.flags[0].title), ht.flags.length > 1 ? `+ ${ht.flags.length - 1} weitere${ht.flags.length > 2 ? '' : 'r'} Hinweis${ht.flags.length > 2 ? 'e' : ''} · Körperwerte` : 'Körperwerte · 7 Tage vs. deine Basis', 'data-tab="recovery"')}</section>`
    : '';
}

/** Blatt „Heute bearbeiten“: Karten ein-/ausblenden, sortieren, Kennzahlen wählen, nach Tageszeit ordnen. */
function layoutBody() {
  const L = layout();
  const names = Object.fromEntries(H.CARDS);
  const rows = L.order
    .map((id, k) => {
      const off = L.hidden.includes(id);
      return `<div class="lo-row ${off ? 'off' : ''}"><button class="lo-tg" data-act="lo-toggle" data-id="${id}" aria-label="${esc(names[id])} ${off ? 'einblenden' : 'ausblenden'}"><span class="lo-box">${off ? '' : I.check}</span><span>${esc(names[id])}</span></button>
        <button class="lo-mv" data-act="lo-move" data-id="${id}" data-dir="-1" aria-label="Nach oben" ${k === 0 ? 'disabled' : ''}>${I.back}</button><button class="lo-mv dn" data-act="lo-move" data-id="${id}" data-dir="1" aria-label="Nach unten" ${k === L.order.length - 1 ? 'disabled' : ''}>${I.chevron}</button></div>`;
    })
    .join('');
  const mets = H.METRICS.map(([k, label]) => `<button class="qchip ${L.metrics.includes(k) ? 'on' : ''}" data-act="lo-metric" data-id="${k}">${esc(label)}</button>`).join('');
  return `<h3>Heute bearbeiten</h3>
    <label class="toggle lo-auto"><span><b>Nach Tageszeit ordnen</b><small>Morgens Morgen-Check, Bericht und Training oben, tagsüber Training und Lifestyle, abends Rückblick und Schlafenszeit.</small></span><input type="checkbox" data-act="lo-auto" ${L.auto ? 'checked' : ''}><i></i></label>
    <p class="ilm-h">Karten <small>Haken = sichtbar · Pfeile = Reihenfolge</small></p>
    <div class="lo-list">${rows}</div>
    <p class="ilm-h" id="lo-metrics">Kennzahlen <small>4 bis 6 wählen</small></p>
    <div class="qchips lo-mets">${mets}</div>
    <button class="btn" data-act="sheet-close">Fertig</button>
    <button class="btn ghost" data-act="lo-reset">Zurücksetzen</button>`;
}

// ------------------------------------------------------------------ Kennzahlen (ein Block statt Kacheln + „Mein Dashboard“)

const STAT_UI = {
  hrv: [I.heart, 'recovery'],
  rhr: [I.heart, 'recovery'],
  resp: [I.lungs, 'recovery'],
  perf: [I.sleep, 'schlaf'],
  sleep: [I.sleep, 'schlaf'],
  restorative: [I.sleep, 'schlaf'],
  strain: [I.strain, 'belastung'],
  kcal: [I.flame, 'belastung'],
  steps: [I.steps, 'belastung'],
  stress: [I.stress, 'recovery'],
  sit: [I.act, 'belastung'],
};

/** Wochen-Link zu den Trends (ein Tipp): Urteil der Woche und 7 Recovery-Punkte. */
function weekLink(m, i) {
  const w = i === m.days.length - 1 ? safe(() => E.weeklyAssessment(m, i), null) : null;
  const dots = m.days.slice(Math.max(0, i - 6), i + 1).map((x) => `<i style="background:${x.zone ? zoneColor(x.zone) : 'var(--track)'}"></i>`).join('');
  return `<button class="kweek" data-tab="trends" aria-label="Trends öffnen"><span class="kw-t">${w ? `Woche <b>${esc(w.verdict.label)}</b>` : '<b>Trends</b>'}</span><span class="weekdots">${dots}</span><span class="chev">${I.chevron}</span></button>`;
}

function metricsCard(m, i, L) {
  const d = m.days[i];
  const rows = E.keyStats(m, i, { partial: d.date === todayIso() });
  const by = Object.fromEntries(rows.map((r) => [r.key, r]));
  const v = safe(() => E.vitals(m, i), { items: [], outside: 0 });
  const has = (k) => (k === 'body' ? v.items.length > 0 : !!by[k]);
  const keys = L.metrics.filter(has);
  // Gewählte Kennzahl fehlt an diesem Tag (z. B. kein Stress gemessen): mit anderen auffüllen
  for (const [k] of H.METRICS) if (keys.length < H.MIN_METRICS && !keys.includes(k) && has(k)) keys.push(k);
  const arrow = (r) => (r.trend ? `<i class="arr ${r.good == null ? 'muted' : r.good ? 'up' : 'down'}">${r.trend === 'up' ? '▲' : r.trend === 'down' ? '▼' : '•'}</i>` : '');
  // Stress öffnet direkt sein Blatt, die übrigen Werte ihren Tab
  const goTo = (k) => (k === 'stress' ? 'data-act="sheet-stress"' : `data-tab="${STAT_UI[k]?.[1] || 'heute'}"`);
  const cell = (k) => {
    if (k === 'body') {
      const measured = v.items.filter((x) => x.status !== 'na').length;
      return `<button class="kmc" data-tab="recovery"><span class="kmc-k">Körperwerte</span><b class="${v.outside ? 'down' : ''}">${v.outside ? `${v.outside} auffällig` : 'Normal'}</b><span class="kmc-s">${measured - v.outside}/${measured} Werte normal</span></button>`;
    }
    const r = by[k];
    const countable = typeof r.digits === 'number' && isNum(r.value);
    const ca = countable ? ` data-count="${r.digits ? r.value.toFixed(r.digits) : Math.round(r.value)}" data-digits="${r.digits}"${!r.digits && r.value >= 1000 ? ' data-sep="1"' : ''}` : '';
    return `<button class="kmc" ${goTo(k)}><span class="kmc-k">${r.label}</span><b><span${ca}>${fmtVal(r.value, r.digits)}</span>${r.unit ? `<small>${r.unit}</small>` : ''}${arrow(r)}</b><span class="kmc-s">${r.base == null ? (r.trend ? '&nbsp;' : 'läuft noch') : `Ø ${fmtVal(r.base, r.digits)}`}</span></button>`;
  };
  // „Alle Werte“: die übrigen Kennzahlen als Liste
  const rest = rows.filter((r) => !keys.includes(r.key));
  const all = state.showAllMetrics
    ? `<div class="kall">${rest
        .map((r) => `<button class="kall-row" ${goTo(r.key)}><span class="dr-ic">${STAT_UI[r.key]?.[0] || I.act}</span><span>${r.label}</span><b>${fmtVal(r.value, r.digits)}${r.unit ? `<small>${r.unit}</small>` : ''}</b><span class="muted">${r.base == null ? 'läuft' : `Ø ${fmtVal(r.base, r.digits)}`}</span>${arrow(r)}</button>`)
        .join('')}</div>${note('Ø = dein Schnitt der letzten 30 Tage · Pfeil = Richtung, grün = besser als sonst, rot = schlechter, grau = kaum anders (unter 3 %)')}`
    : '';
  return `<section class="card kmetrics" data-card="metrics"><h2>Kennzahlen<button class="infobtn editbtn" data-act="layout" aria-label="Kennzahlen wählen">${I.gear}</button></h2>
    ${keys.length ? `<div class="kgrid">${keys.map(cell).join('')}</div>` : '<p class="muted small">Für diesen Tag gibt es noch keine Werte.</p>'}
    ${all}
    <div class="kfoot">${rest.length ? `<button class="linkbtn kmore" data-act="metrics-all" aria-expanded="${state.showAllMetrics ? 'true' : 'false'}">${state.showAllMetrics ? 'Weniger Werte' : 'Alle Werte'}</button>` : '<span></span>'}${weekLink(m, i)}</div>
  </section>`;
}

/** Ernährung als eine Zeile mit Balken: gegessen gegen dein Ziel. */
function nutritionRow(m, i) {
  const n = foodPlan(m.days[i].date) || { missing: 'weight' };
  if (n.missing) {
    return `<section class="card slim" data-card="food">${rowLink(I.bowl, 'var(--green)', 'Ernährung', 'Gewicht & Ziel eintragen – dann rechnet Puls deinen Bedarf', 'data-act="profile"')}</section>`;
  }
  const foodDay = todayIso();
  const eaten = Food.mealsOn(foodList(), foodDay);
  const et = Food.dayTotals(eaten);
  const pct = Math.min(100, (100 * et.kcal) / n.kcal);
  const over = et.kcal > n.kcal * 1.05;
  return `<section class="card nline" data-card="food"><button class="nl-main" data-tab="essen"><span class="ic">${I.bowl}</span><span class="nl-txt"><b>${eaten.length ? `${int(et.kcal)} von ${int(n.kcal)} kcal` : `Ziel ${int(n.kcal)} kcal`}</b><span class="nl-bar"><i style="width:${pct.toFixed(0)}%;background:${over ? 'var(--yellow)' : 'var(--green)'}"></i></span><span class="nl-sub">${eaten.length ? `Eiweiß ${Math.round(et.p)}/${n.protein} g · ${eaten.length} ${eaten.length === 1 ? 'Eintrag' : 'Einträge'}` : `Noch nichts eingetragen · Eiweiß ${n.protein} g`}</span></span></button><button class="nl-cam" data-act="food-photo" data-date="${foodDay}" aria-label="Essen fotografieren">${I.camera}</button></section>`;
}

// ------------------------------------------------------------------ Training heute, Infekt-Frühwarnung

const shortPlan = (p) => (p.kind === 'rest' ? 'Heute Pause' : p.kind === 'free' && p.sick?.on ? p.title.replace(' · ', ' ') : p.kind === 'done' ? 'Training erledigt' : p.kind === 'none' || p.kind === 'free' ? '' : p.kind === 'bike' ? `Rad ${p.min} Min.` : p.title.replace(' · ', ' '));
const KIND_IC = { bike: () => I.bike, gym: () => I.lift, rest: () => I.bed, done: () => I.check, none: () => I.watch, free: () => I.act };

/** Heute genau eine erledigte Einheit (ohne Laufband): Training-Karte und „Aktivitäten“ zeigen dasselbe. */
const soloDone = (p, d) => p?.kind === 'done' && d.acts?.length === 1 && !d.pad;

function trainingCard(m, i, slot = 'tag') {
  const p = planFor(i);
  const d = m.days[i];
  const isToday = i === m.days.length - 1;
  const sub = p.kind === 'gym' ? p.sub.split(' – ') : [p.sub];
  const gym = p.profile.gym;
  const ask =
    isToday && gym?.unlabeled && gym.unlabeled.id != null
      ? `<div class="tr-ask"><span>${gym.guess ? `Letztes Gym (${esc(shortDate(gym.unlabeled.date))}) als <b>${T.SPLITS[gym.guess]}</b> gezählt – stimmt das?` : `Dein letztes Gym (${esc(shortDate(gym.unlabeled.date))}) war …`}</span>${['push', 'pull', 'legs'].map((k) => `<button class="qchip ${gym.guess === k ? 'on' : ''}" data-act="split" data-id="${esc(String(gym.unlabeled.id))}" data-split="${k}">${T.SPLITS[k]}</button>`).join('')}</div>`
      : '';
  const sick = feelOn(d.date) === 'sick';
  const mode = !!p.sick?.on; // Krankheitsmodus: Knöpfe stehen in der Karte oben
  // Genau eine Einheit erledigt: die Karte öffnet sie direkt (und ersetzt die Zeile unter „Aktivitäten“)
  const single = isToday && soloDone(p, d);
  const open = single ? 'data-act="act" data-idx="0"' : 'data-tab="belastung"';
  // Abends nach dem Training (oder am Ruhetag) reicht eine Zeile – „angeschlagen“ gibt es auch unter Recovery
  if (isToday && slot === 'abend' && !ask && (!sick || mode) && (p.kind === 'done' || p.kind === 'rest')) {
    // Mehrere Einheiten stehen schon unter „Aktivitäten“: keine zweite Zeile
    if (p.kind === 'done' && !single && d.acts?.length && !layout().hidden.includes('acts')) return '';
    return `<section class="card slim" data-card="training">${rowLink(KIND_IC[p.kind]?.() || I.act, p.kind === 'done' ? 'var(--green)' : 'var(--sleep)', esc(p.title), esc(sub[0] || ''), open)}</section>`;
  }
  // Begründung und Alternative zum Aufklappen – die Karte bleibt kurz
  const why = p.bullets.length || p.alt ? `<details class="tr-more"><summary>Warum?</summary>${p.bullets.length ? `<ul class="tr-why">${p.bullets.map((b) => `<li>${esc(b)}</li>`).join('')}</ul>` : ''}${p.alt ? `<p class="tr-alt">${esc(p.alt)}</p>` : ''}</details>` : '';
  // Angeschlagen: daneben der Schalter für den Krankheitsmodus
  const feel = mode
    ? ''
    : sick
      ? `<button class="feelbtn on" data-act="feel">${I.alert}<span>Du fühlst dich angeschlagen – tippe, wenn es dir wieder gut geht</span></button>${sickSwitch()}`
      : `<button class="feelchip" data-act="feel">${I.alert}<span>Angeschlagen?</span></button>`;
  return `<section class="card train lv-${p.level || p.kind}" data-card="training">
    <h2>Training ${isToday ? 'heute' : 'an diesem Tag'}${infoBtn('training')}</h2>
    ${single ? `<button class="tr-main tap" ${open}>` : '<div class="tr-main">'}<span class="tr-ic k-${p.kind}">${KIND_IC[p.kind]?.() || I.act}</span><div><b>${esc(p.title)}</b>${sub[0] ? `<span>${esc(sub[0])}</span>` : ''}</div>${single ? '</button>' : '</div>'}
    ${sub[1] ? `<p class="tr-how">${esc(sub[1])}</p>` : ''}
    ${ask}
    ${isToday && (p.kind !== 'done' || sick) && (feel || why) ? `<div class="tr-foot${why && feel ? '' : ' solo'}${sick && !mode ? ' sick' : ''}">${why}${feel}</div>` : why && !isToday ? `<div class="tr-foot solo">${why}</div>` : ''}
  </section>`;
}

/** Schlafenszeit als Zeile: vorher „Ins Bett um …“, danach „Jetzt ins Bett“, später „Noch … Schlaf möglich“. */
function bedRow(plan) {
  const t = E.bedtimeText(plan, nowLocal());
  return rowLink(I.bed, t.key === 'plan' ? 'var(--sleep)' : 'var(--yellow)', esc(t.title), esc(t.sub), 'data-tab="schlaf"');
}

/** Trainingswoche Mo–So: was an welchem Tag (wie im eigenen Kalender), Anzahl und Vorwoche. */
function weekTrainingCard(m, i, L = layout()) {
  const w = T.trainingWeek(m, i, splitLabels());
  const sel = m.days[i].date;
  const cells = w.days
    .map((d) => {
      const wd = ['Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa', 'So'][(E.weekday(d.date) + 6) % 7];
      const chips = d.sessions.length
        ? d.sessions.slice(0, 2).map((x) => `<i class="wk-chip k-${x.kind}" title="${esc(x.label)}">${esc(x.short || x.label)}</i>`).join('')
        : `<i class="wk-chip k-none">${d.future ? '' : '–'}</i>`;
      const idx = m.index[d.date];
      return `<button class="wk-day ${d.date === sel ? 'on' : ''} ${d.future ? 'future' : ''}" ${idx != null ? `data-goto="${idx}"` : 'disabled'}><span>${wd}</span>${chips}</button>`;
    })
    .join('');
  const parts = Object.entries(w.byLabel).sort((a, b) => b[1] - a[1]).map(([k, n]) => `${n}× ${esc(k)}`);
  const diff = w.count - w.prevCount;
  return foldCard(
    'week',
    I.calendar,
    'Trainingswoche',
    `${w.count} ${w.count === 1 ? 'Training' : 'Trainings'} · Vorwoche ${w.prevCount}`,
    `<div class="wk-grid">${cells}</div>
    <p class="note">${parts.length ? parts.join(' · ') : 'Noch kein Training diese Woche'} · Vorwoche ${w.prevCount}${diff ? ` (${diff > 0 ? '+' : '−'}${Math.abs(diff)})` : ''}</p>`,
    L,
  );
}

// ------------------------------------------------------------------ Lifestyle-Log (wie ein Tagebuch per Knopfdruck)

const QUICK = ['koffein', 'alkohol', 'spaetessen', 'bildschirm', 'stress', 'sauna', 'meditation', 'kalt'];

/** Die vier Knöpfe auf „Heute“: was du am häufigsten einträgst (sonst die Standard-Auswahl), in fester Reihenfolge. */
function quickLife() {
  const n = {};
  for (const e of Object.values(journal())) for (const [id, ts] of Object.entries(e?._t || {})) if (Life.byId[id] && Array.isArray(ts)) n[id] = (n[id] || 0) + ts.length;
  const used = Object.keys(n).filter((id) => n[id] > 0).sort((a, b) => n[b] - n[a]);
  const pick = [...new Set([...used, ...QUICK])].slice(0, 4);
  const pos = (id) => (QUICK.includes(id) ? QUICK.indexOf(id) : 100 + Life.BEHAVIORS.findIndex((b) => b.id === id));
  return pick.sort((a, b) => pos(a) - pos(b));
}
// ------------------------------------------------------------------ Laufband (Kilometer aus PitPat)

/** Eingetragene Läufe, die noch nicht in den Daten angekommen sind: [{walk, date, s, t}]. */
const padPending = () => ls.get(LS.padPending, []);

function prunePadPending(store) {
  const list = padPending();
  if (!list.length) return;
  const keep = list.filter((p) => {
    const samples = store?.days?.[p.date]?.pad?.samples || [];
    const arrived = samples.some((x) => Array.isArray(x) && x[0] === p.s);
    return !arrived && Date.now() - p.t < 3 * 86400e3;
  });
  if (keep.length !== list.length) ls.set(LS.padPending, keep);
}

const padStrideNow = () => E.padStride(state.model, state.store?.profile?.height ?? profile().height ?? null);

/** Eingaben im Blatt lesen: Kilometer, Minuten, Start und Ende. */
function padForm() {
  const num = (id) => Number(String(document.getElementById(id)?.value || '').replace(',', '.'));
  const km = num('pad-km');
  const min = Math.round(num('pad-min'));
  const [h, m] = String(document.getElementById('pad-end')?.value || '').split(':').map(Number);
  if (!(km >= 0.1 && km <= 30) || !(min >= 1 && min <= 600) || !Number.isFinite(h) || !Number.isFinite(m)) return null;
  const end = new Date();
  end.setHours(h, m, 0, 0);
  if (end.getTime() > Date.now() + 10 * 60e3) end.setDate(end.getDate() - 1); // „Fertig um 23:10“ kurz nach Mitternacht
  const start = new Date(end.getTime() - min * 60e3);
  return { km, min, start, end };
}

function padEstimate() {
  const { stride, from } = padStrideNow();
  const f = padForm();
  const src = { garmin: 'aus deinen Garmin-Daten', height: 'aus deiner Größe', default: 'Durchschnitt' }[from];
  if (!f) return `Deine Schrittlänge: ${Math.round(stride * 100)} cm (${src}).`;
  const speed = f.km / (f.min / 60);
  return `≈ <b>${int(E.padSteps(f.km, f.min, stride))} Schritte</b> · ${de1(speed)} km/h · Schrittlänge ${Math.round(stride * 100)} cm (${src}, ans Tempo angepasst)`;
}

async function sendPadLog() {
  const f = padForm();
  if (!f) return toast('Bitte Kilometer und Minuten eintragen.');
  if (state.demo) return toast(`Demo: ≈ ${int(E.padSteps(f.km, f.min, padStrideNow().stride))} Schritte – übertragen wird nichts.`);
  const gh = ghConfig();
  if (!gh.token) {
    closeSheet();
    openSheet({ type: 'setup-sync' });
    return toast('Zuerst „Automatisch aktualisieren“ einrichten – darüber kommt der Lauf zu Puls.');
  }
  const pad2 = (n) => String(n).padStart(2, '0');
  const date = `${f.start.getFullYear()}-${pad2(f.start.getMonth() + 1)}-${pad2(f.start.getDate())}`;
  const s = f.start.getHours() * 3600 + f.start.getMinutes() * 60;
  const walk = `${f.start.toISOString()};${f.end.toISOString()};${f.km} km`;
  ls.set(LS.padPending, [...padPending().filter((p) => !(p.date === date && p.s === s)), { walk, date, s, t: Date.now() }]);
  const steps = E.padSteps(f.km, f.min, padStrideNow().stride);
  closeSheet();
  render();
  toast(`Laufband eingetragen: ≈ ${int(steps)} Schritte – in etwa einer Minute in deinem Tag.`);
  if (state.syncing) {
    dispatch({ walk }).catch(() => {}); // läuft schon ein Abruf: zusätzlich starten; sonst beim nächsten Abruf
  } else {
    ls.del(LS.lastTrigger);
    triggerSync({ walk }, { quiet: true });
  }
}

function padLogRow(d, L = layout()) {
  const pend = padPending().filter((p) => p.date === d.date);
  const sub = pend.length ? `${pend.length === 1 ? 'Eintrag wird' : `${pend.length} Einträge werden`} übertragen …` : d.pad ? `Heute ${int(d.pad.total)} Schritte` : 'Kilometer aus PitPat eintragen';
  const body = `${d.pad ? `<p class="small">${int(d.pad.total)} Schritte auf dem Laufband${d.pad.minutes ? ` in ${d.pad.minutes} Min.` : ''}.</p>` : '<p class="small muted">Lauf mit Kilometern und Minuten eintragen – Puls rechnet die Schritte und holt sie in deinen Tag.</p>'}
    <button class="btn ghost" data-act="pad-log" style="margin-top:10px">${d.pad ? 'Weiteren Lauf eintragen' : 'Lauf eintragen'}</button>`;
  return foldCard('pad', I.walk, 'Laufband', sub, body, L);
}

function lifestyleCard() {
  const date = Life.logDate();
  const e = journal()[date] || {};
  const tile = (id) => {
    const b = Life.byId[id];
    const n = (e._t?.[id] || []).length;
    return `<button class="lf-btn ${n ? 'on' : ''}" data-act="life" data-id="${id}" aria-label="${esc(b.label)} jetzt eintragen"><span class="lf-ic">${lifeIcon(id)}${n ? `<b>${n}</b>` : ''}</span><span class="lf-l">${esc(b.label)}</span></button>`;
  };
  const logged = Life.BEHAVIORS.flatMap((b) => (e._t?.[b.id] || []).map((t) => ({ b, t }))).sort((a, b) => (Life.toMin(a.t) ?? 0) - (Life.toMin(b.t) ?? 0));
  // stärkster belastbarer Hebel aus dem gemeinsamen Modell (HRV der Nacht danach)
  const lever = state.model && !state.model.empty ? safe(() => E.strongestLever(state.model, journal()), null) : null;
  const top = lever ? [{ label: Life.byId[lever.id]?.label || extraQ().find((q) => q.id === lever.id)?.label || lever.label, v: lever.main.value, what: lever.main.label }] : [];
  const newbie = !Object.values(journal()).some((x) => x?._t && Object.values(x._t).some((t) => t?.length));
  // Vier Knöpfe plus „Mehr“ (alle Verhalten, auch mit anderer Uhrzeit)
  return `<section class="card lifecard" data-card="life">
    <h2>Lifestyle${infoBtn('life')}</h2>
    <div class="lf-grid">${quickLife().map(tile).join('')}<button class="lf-btn add" data-act="life-more" aria-label="Mehr eintragen, auch mit anderer Uhrzeit"><span class="lf-ic">${I.plus}</span><span class="lf-l">Mehr</span></button></div>
    ${logged.length ? `<div class="lf-today">${logged.map(({ b, t }) => `<button class="lf-chip" data-act="life-del" data-id="${b.id}" data-t="${t}" aria-label="${esc(b.label)} ${t} löschen">${lifeIcon(b.id)}<span>${t}</span><i>×</i></button>`).join('')}</div>` : newbie ? '<p class="lf-hint">Antippen, wenn es passiert – Puls merkt sich die Uhrzeit.</p>' : ''}
    ${top.length ? `<div class="lf-more"><button class="linkbtn" data-tab="trends">Größter Hebel: ${top.map((x) => `${esc(x.label)} ${x.what} ${x.v > 0 ? '+' : '−'}${Math.abs(Math.round(x.v))} %`).join('')} ›</button></div>` : ''}
  </section>`;
}

/** Wie deine Gewohnheiten die Recovery am Morgen danach verändern (wie Journal-Insights bei Whoop). */
/** Verhalten eintragen (Uhrzeit jetzt oder angegeben) und, wenn sinnvoll, sofort einordnen. */
function logLife(id, time = null) {
  const now = new Date();
  const cur = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
  const hhmm = time || cur;
  const min = Life.toMin(hhmm); // nach Mitternacht (vor 4 Uhr) schon +1440
  // Nach 4 Uhr nachgetragene Uhrzeit nach Mitternacht (um 10 Uhr „00:10“): gehört zur letzten Nacht.
  // Noch in der Nacht (vor 4 Uhr) gehört jede Uhrzeit zum laufenden Log-Tag.
  const past = !!time && min >= 1440 && now.getHours() >= 4;
  const date = past ? E.addDays(Life.logDate(now), -1) : Life.logDate(now);
  saveJournal(date, Life.addLog(journal()[date], id, hhmm));
  const m = state.model;
  const isLast = m && !m.empty && !past;
  const bed = isLast ? E.bedtimePlan(m, m.days.length - 1)?.options?.[0]?.bed : null;
  const lines = isLast ? Life.adviceFor(id, min, lifeInsights(), { bedMin: bed, cups: Life.timesOf(journal()[date], 'koffein') }) : [];
  if (navigator.vibrate) navigator.vibrate(12);
  // Erklär-Blatt nur beim allerersten Mal (nicht im Demo) – sonst kurze Meldung mit „Rückgängig“.
  // Den Tipp gibt es jederzeit per langem Drücken auf das Symbol.
  if (lines.length && !state.demo && !ls.get(LS.lifeTip, false)) {
    ls.set(LS.lifeTip, true);
    openSheet({ type: 'logged', id, time: hhmm, date, lines });
  } else {
    if (state.sheet?.type === 'lifemore') closeSheet();
    toast(`${Life.byId[id].label} eingetragen · ${hhmm}${past ? ' (letzte Nacht)' : ''}`, {
      label: 'Rückgängig',
      run: () => {
        saveJournal(date, Life.removeLog(journal()[date], id, hhmm));
        render();
      },
    });
  }
  render();
}

/** Tipp zu einem Verhalten ohne Eintragen (langes Drücken auf das Symbol). */
function lifeTip(id) {
  const now = new Date();
  const min = now.getHours() * 60 + now.getMinutes();
  const m = state.model;
  const bed = m && !m.empty ? E.bedtimePlan(m, m.days.length - 1)?.options?.[0]?.bed : null;
  const cur = Life.toMin(nowHHMM()) ?? min;
  // Restkoffein: heutige Tassen plus eine jetzt
  const cups = id === 'koffein' ? [...Life.timesOf(journal()[Life.logDate(now)], 'koffein'), cur] : null;
  const lines = m && !m.empty ? Life.adviceFor(id, cur, lifeInsights(), { bedMin: bed, cups }) : [];
  if (!state.demo) ls.set(LS.lifeTip, true); // Erklärung gesehen – „Jetzt eintragen“ zeigt sie nicht noch einmal
  openSheet({ type: 'lifetip', id, lines });
}

const ILL_TONE = ['ok', 'watch', 'warn', 'bad'];
const pct0 = (p) => `${Math.round(p * 100)} %`;
const matchText = (mt) => (mt ? `So sah es ${mt.before > 0 ? `${mt.before === 1 ? 'einen Tag' : `${mt.before} Tage`} vor` : mt.before === 0 ? 'zu Beginn' : 'im Verlauf'} deines Infekts am ${shortDate(mt.date)} aus (Ähnlichkeit ${Math.round(mt.sim * 100)} %).` : '');

function illnessRow(m, i) {
  if (i === m.days.length - 1 && sickNow().on) return ''; // Krankheitsmodus: die Karte oben sagt alles
  const r = E.illnessRisk(m, i, { feel: feelOn(m.days[i].date), journal: journal() });
  if (r.level < 1) return '';
  const top = r.signals.slice(0, 2).map((x) => x.label).join(' · ');
  const sub = [top, r.match ? `wie vor deinem Infekt am ${shortDate(r.match.date)}` : ''].filter(Boolean).join(' · ');
  return `<section class="card slim ill-row tone-${ILL_TONE[r.level]}">${rowLink(I.alert, r.level >= 2 ? 'var(--red)' : 'var(--yellow)', `Infekt-Risiko ${r.p != null ? pct0(r.p) : ''} · ${r.label}`, esc(sub), 'data-tab="recovery"')}</section>`;
}

function illnessCard(m, i) {
  const r = E.illnessRisk(m, i, { feel: feelOn(m.days[i].date), journal: journal() });
  const seg = [0, 1, 2, 3].map((k) => `<i class="${k <= r.level ? `on t${r.level}` : ''}"></i>`).join('');
  const sick = feelOn(m.days[i].date) === 'sick';
  const rel = r.rel != null ? (r.rel >= 1.5 ? `${de1(r.rel)}× dein Normal` : r.rel <= 0.7 ? 'unter deinem Normal' : 'wie sonst') : '';
  const body = r.calibrating
    ? '<p class="small muted">Puls lernt noch deine Normalwerte – nach etwa 10 Nächten mit Ruhepuls und HRV geht es los.</p>'
    : r.signals.length
      ? `<ul class="ill-sig">${r.signals.map((x) => `<li><i class="p${Math.min(3, x.pts || 1)}"></i>${esc(x.text)}</li>`).join('')}</ul>`
      : '<p class="small muted">Ruhepuls, HRV, Atmung und Temperatur liegen in deinem Normalbereich.</p>';
  return card(
    'Infekt-Frühwarnung',
    `<div class="ill-top"><div class="ill-meter">${seg}</div><b class="ill-lvl t${r.level}">${esc(r.label[0].toUpperCase() + r.label.slice(1))}</b>${r.p != null ? `<span class="ill-p"><b>${pct0(r.p)}</b><small>Risiko 3 Tage${rel ? ` · ${rel}` : ''}</small></span>` : ''}</div>
    ${body}
    ${r.match ? `<p class="ill-match">${I.trends}<span>${esc(matchText(r.match))}</span></p>` : ''}
    ${r.against.length && r.level >= 1 ? `<p class="small muted" style="margin-top:6px">Spricht dagegen: ${esc(r.against.join(', '))}.</p>` : ''}
    ${r.note ? `<p class="small" style="margin-top:8px">${esc(r.note)}</p>` : ''}
    ${r.modifiers.length ? `<p class="small" style="margin-top:6px"><b>Anfälliger gerade:</b> ${esc(r.modifiers.map((x) => x.text).join(' · '))}</p>` : ''}
    ${r.advice.length ? `<ul class="ntips">${r.advice.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>` : ''}
    ${i === m.days.length - 1 && !sickNow().on ? `<button class="feelbtn ${sick ? 'on' : ''}" data-act="feel">${I.alert}<span>${sick ? 'Du fühlst dich angeschlagen – tippe, wenn es dir wieder gut geht' : 'Ich fühle mich angeschlagen'}</span></button>` : ''}
    ${i === m.days.length - 1 ? sickSwitch() : ''}
    ${m.illness ? rowLink(I.trends, 'var(--text)', 'So lernt Puls', illLearnSub(m.illness), 'data-act="ill-model"') : ''}`,
    'illcard',
    'illness',
  );
}

/** Untertitel des Einstiegs „So lernt Puls“. */
const illLearnSub = (h) => {
  const n = h.episodes.length;
  return n ? `Dein Infekt-Modell · aus ${n === 1 ? '1 Infekt' : `${n} Infekten`} gelernt` : 'Dein Infekt-Modell · Infekte nachtragen';
};

/** Was Puls über deine Infekte gelernt hat – und wie gut es dich bisher kennt (Blatt hinter „So lernt Puls“). */
function illModelBody(m) {
  const h = m.illness;
  if (!h) return '';
  const n = h.episodes.length;
  const bt = h.backtest;
  const t = (k, v, sub) => `<div class="tile"><div class="k">${k}</div><div class="v">${v}</div>${sub ? `<div class="s">${sub}</div>` : ''}</div>`;
  const tiles = `<div class="grid ilm-grid">
    ${t('Gelernt', String(n), n === 1 ? 'Infekt' : 'Infekte')}
    ${t('Erkannt', n ? `${bt.hits}/${bt.n}` : '–', 'vorher, im Rückblick')}
    ${t('Vorlauf', bt.lead != null ? `${de1(bt.lead)}` : '–', 'Tage vor Beginn')}
    ${t('Fehlalarme', de1(bt.faMonth), 'pro Monat')}</div>`;
  const maxMu = Math.max(1.5, ...Inf.FEATURES.map((f) => h.mu[f.key]?.post || 0));
  const weights = Inf.FEATURES.map((f) => {
    const w = h.mu[f.key];
    if (!w || (f.with && !w.has)) return ''; // optionale Signale nur, wenn deine Uhr sie liefert
    const changed = w.n > 0 && Math.abs(w.post - w.prior) >= 0.1;
    return `<div class="ilm-w"><span>${esc(f.label)}</span><div class="ilm-bar"><i class="prior" style="left:${(100 * w.prior) / maxMu}%"></i><b style="width:${(100 * w.post) / maxMu}%"></b></div><em>${changed ? (w.post > w.prior ? 'bei dir stärker' : 'bei dir schwächer') : w.n ? 'wie in Studien' : 'Studienwert'}</em></div>`;
  }).join('');
  const early = h.earliest.filter((e) => e.hits).slice(0, 2);
  const lines = [];
  if (early.length) lines.push(`Bei dir schlägt zuerst an: ${early.map((e) => `${e.label} (${e.hits} von ${e.of}${e.lead != null ? `, Ø ${de1(e.lead)} Tage vorher` : ''})`).join(', ')}.`);
  for (const tr of h.triggers) if (tr.yes && tr.share != null) lines.push(`${tr.yes} von ${tr.of} Infekten kamen nach: ${tr.label} (sonst nur in ${Math.round(tr.share * 100)} % der Wochen).`);
  for (const c of Inf.CONFOUNDERS) {
    const e = h.confEffect?.[c.key]?.hrv;
    const sdv = h.scale?.hrv;
    if (e?.n >= 3 && e.post >= 0.3 && sdv) lines.push(`${c.label}: senkt deine HRV am Morgen danach um etwa ${Math.round(100 * (1 - Math.exp(-e.post * sdv)))} % (${e.n} Nächte gemessen) – Puls rechnet das heraus, damit es nicht falsch warnt.`);
  }
  const list = h.episodes
    .slice()
    .reverse()
    .slice(0, 8)
    .map((e) => `<span class="ilm-ep">${shortDate(e.s)}${e.e && e.e !== e.s ? `–${shortDate(e.e)}` : ''}${e.src === 'journal' ? ' · Morgen-Check' : e.src === 'feel' ? ' · angeschlagen' : e.src === 'kalender' ? ' · Kalender' : e.src === 'sick' ? ' · Krankheitsmodus' : ''}${e.src !== 'journal' && e.src !== 'kalender' && e.src !== 'sick' ? `<button data-act="ill-del" data-date="${e.s}" aria-label="Entfernen">×</button>` : ''}</span>`)
    .join('');
  return `<div class="ilmcard"><p class="small">${n ? `Puls hat aus ${n === 1 ? 'deinem Infekt' : `${n} Infekten`} gelernt, wie sich ein Infekt bei <b>dir</b> ankündigt. Jeder weitere macht es genauer.` : 'Noch kein Infekt gelernt – Puls warnt mit Werten aus Studien. Trag frühere Infekte nach, dann lernt es dein Muster.'} Warnschwelle: ${pct0(h.threshold)} (${h.tuned ? 'für dich eingestellt' : 'Standard'}).</p>
    ${n ? tiles : ''}
    <p class="ilm-h">Gewicht der Signale <small>Strich = Studien · Balken = bei dir</small></p>${weights}
    ${lines.length ? `<ul class="ntips">${lines.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>` : ''}
    ${list ? `<div class="ilm-list">${list}</div>` : ''}
    <button class="rowlink ilm-cal" data-act="ill-cal"><span class="ic">${I.calendar}</span><span class="rl"><b>Google Kalender</b><span>${icsUrl() ? `verbunden – „Krank“-Einträge kommen automatisch${(state.store?.illness?.cal || []).length ? ` (${state.store.illness.cal.length} gefunden)` : ''}` : 'Krank-Einträge automatisch übernehmen'}</span></span><span class="chev">${I.chevron}</span></button>
    <div class="ilm-btns"><button class="btn ghost" data-act="ill-add">Infekt nachtragen</button><button class="linkbtn" data-act="ill-method">So funktioniert’s</button></div></div>`;
}

/** Puls fragt nach auffälligen Phasen, damit es lernen kann (eine Frage auf einmal). */
function illQuestionCard(m) {
  const h = m.illness;
  if (!h) return '';
  const asked = new Set(illAsked());
  const c = h.candidates.find((x) => !asked.has(x.date));
  if (!c) return '';
  // Jede Antwort macht die Frühwarnung genauer: Puls lernt, wie sich ein Infekt bei dir ankündigt
  return `<section class="card illq"><p><span class="illq-k">Puls lernt dich kennen</span>Um den <b>${esc(longDate(c.date))}</b> waren ${esc(c.signals.join(' und ') || 'mehrere Werte')} auffällig${c.days > 1 ? ` (${c.days} Tage)` : ''}. Warst du da krank oder angeschlagen?</p>
    <div class="illq-btns three"><button class="btn" data-act="ill-yes" data-date="${c.date}">Ja, krank</button><button class="btn ghost" data-act="ill-no" data-date="${c.date}">Nein</button><button class="btn ghost" data-act="ill-skip" data-date="${c.date}">Weiß nicht</button></div></section>`;
}

// ------------------------------------------------------------------ Krankheitsmodus: Schalter, Karte, Vorschlag, Rückfrage

/** Schalter „Ich bin krank“ (Heute bei „angeschlagen“, Recovery, Wochenziele). */
function sickSwitch() {
  const s = sickNow();
  const sub = s.on ? `Krankheitsmodus seit ${shortDate(s.pause.s)} · Tag ${s.day}` : 'Pausiert Strain-Ziel, Wochenziele, Serien und Erinnerungen – mit Plan zurück ins Training';
  return `<label class="toggle sk-switch"><span><b>Ich bin krank</b><small>${esc(sub)}</small></span><input type="checkbox" data-act="sick-toggle" ${s.on ? 'checked' : ''}><i></i></label>`;
}

const SICK_STEPS = [
  ['rest', 'Ruhe', 'bis 2 Tage ohne Symptome'],
  ['easy', 'Locker', 'Zone 1–2'],
  ['build', 'Steigern', 'Werte zurück'],
];

/** „Zurück zur Basis“: letzte Nacht gegen deine Basis ohne Infekt-Phasen. */
function baseRows(base) {
  if (!base?.items?.length) return '<p class="small muted">Noch keine Nacht mit Ruhepuls oder HRV – sobald deine Uhr sie schickt, siehst du hier den Abstand zu deiner Basis.</p>';
  return `<div class="sk-base">${base.items
    .map((x) => `<div class="sk-row${x.ok ? ' ok' : ''}"><span>${esc(x.label)}</span><b>${esc(x.text)}</b><small>${x.ok ? `${I.check}zurück` : `Ziel ${esc(x.goal)}`}</small></div>`)
    .join('')}</div>`;
}

/** Karte oben auf „Heute“: Tag, Rückkehr-Stufe, Abstand zur Basis, Symptome heute, Beenden. */
function sickCard(m, i) {
  if (i !== m.days.length - 1) return '';
  const r = sickFor(i);
  if (!r) return sickExpiredCard();
  const at = SICK_STEPS.findIndex(([k]) => k === r.stage);
  const steps = SICK_STEPS.map(([k, label, sub], n) => `<li class="${n < at ? 'done' : n === at ? 'on' : ''}"><i>${n < at ? I.check : n + 1}</i><b>${label}</b><small>${sub}</small></li>`).join('');
  const head = r.stage === 'rest' ? 'Pause – Ruhe ist jetzt dein Training' : r.stage === 'easy' ? 'Locker bewegen in Zone 1–2' : 'Langsam steigern';
  const need = E.SICK.free - r.free;
  const next =
    r.stage === 'rest'
      ? r.free
        ? `Noch ${need === 1 ? 'ein Tag' : `${need} Tage`} ohne Symptome, dann darfst du locker los.`
        : 'Locker los geht es nach 2 Tagen ohne Symptome. Bei Fieber kein Sport.'
      : r.stage === 'easy'
        ? r.base?.back
          ? 'Ruhepuls und HRV sind zurück. Bleibt es morgen ohne Symptome, darfst du langsam steigern.'
          : 'Steigern, sobald Ruhepuls ≤ Basis + 3 und HRV ≥ Basis − 10 %.'
        : 'Ruhepuls und HRV sind zurück. Fühlst du dich gesund, beende den Krankheitsmodus.';
  const symptoms = feelOn(m.days[i].date) === 'sick';
  const left = r.left > 0 ? ` · noch ${r.left} ${r.left === 1 ? 'Tag' : 'Tage'}, dann fragt Puls nach` : '';
  return `<section class="card sickcard" data-card="sick">
    <p class="illq-k">Krankheitsmodus · Tag ${r.day}</p>
    <h3 class="sk-head">${esc(head)}</h3>
    <ol class="sk-steps">${steps}</ol>
    <p class="small">${esc(next)}</p>
    <p class="sk-h">Zurück zur Basis${r.base?.date && r.base.date !== m.days[i].date ? ` <small>Nacht vom ${esc(shortDate(r.base.date))}</small>` : ''}</p>
    ${baseRows(r.base)}
    <p class="sk-h">Wie geht es dir heute?</p>
    <div class="sk-q"><button class="qchip ${r.freeToday ? 'on' : ''}" data-act="sick-free" data-v="1">Ohne Symptome</button><button class="qchip ${symptoms ? 'on' : ''}" data-act="sick-free" data-v="0">Noch Symptome</button></div>
    <p class="small muted sk-note">Strain-Ziel, Wochenziele, Serien und Erinnerungen pausieren – der Morgenbericht kommt weiter${left}.</p>
    <button class="btn ghost" data-act="sick-end-ask">Wieder gesund</button>
  </section>`;
}

/** Nach 14 Tagen ohne „Wieder gesund“ ist der Modus aus – Puls fragt nach. */
function sickExpiredCard() {
  const s = sickNow();
  if (!s.expired || !s.pause) return '';
  return `<section class="card illq"><p><span class="illq-k">Krankheitsmodus beendet</span>Dein Krankheitsmodus vom <b>${esc(shortDate(s.pause.s))}</b> ist nach ${E.SICK.days} Tagen ausgelaufen – Ziele und Erinnerungen laufen wieder. Bist du wieder gesund?</p>
    <div class="illq-btns"><button class="btn" data-act="sick-end-ask">Ja, wieder gesund</button><button class="btn ghost" data-act="sick-extend">Noch krank</button></div></section>`;
}

/** Tage mit „angeschlagen“ (Antippen merkt sich das Datum, der laufende Zeitraum zählt ganz). */
function feelDays() {
  const out = (illLocal().pos || []).filter((x) => x.src === 'feel').map((x) => x.s);
  const f = feelState();
  if (f?.date) for (let d = f.date; d <= (f.until || f.date) && d <= sickDate(); d = E.addDays(d, 1)) out.push(d);
  return out;
}
const sickAsked = () => (state.demo ? state.demoSickAsked || null : ls.get(LS.sickAsked, null));

/** Vorschlag „Krankheitsmodus einschalten?“ – ab Infekt-Stufe „hoch“ oder 2 Tagen angeschlagen, einmal je Episode. */
function sickSuggestCard(m) {
  const i = m.days.length - 1;
  const sg = E.sickSuggest(m, i, { feelDays: feelDays(), journal: journal(), pauses: pauses(), asked: sickAsked() });
  if (!sg) return '';
  return `<section class="card illq sk-sug"><p><span class="illq-k">Krankheitsmodus</span><b>${esc(sg.text)}</b> Schalte den Krankheitsmodus ein: Strain-Ziel, Wochenziele, Serien und Erinnerungen pausieren, und Puls begleitet dich Schritt für Schritt zurück ins Training.</p>
    <div class="illq-btns"><button class="btn" data-act="sick-on">Ja, ich bin krank</button><button class="btn ghost" data-act="sick-later">Nein, danke</button></div></section>`;
}

/** Blatt: Krankheitsmodus beenden – war es ein Infekt? (Ja = Puls lernt daraus) */
function sickEndBody() {
  const s = sickNow();
  if (!s.pause) return '<p class="muted">Der Krankheitsmodus ist schon aus.</p>';
  return `<h3>Wieder gesund?</h3>
    <p class="muted small">War das ein Infekt – Erkältung, Grippe, Corona oder Ähnliches? Dann lernt Puls daraus, wie sich ein Infekt bei dir ankündigt. Bei etwas anderem (z. B. Verletzung) lernt es nichts daraus.</p>
    <div class="illq-btns"><button class="btn" data-act="sick-end" data-inf="1">Ja, ein Infekt</button><button class="btn ghost" data-act="sick-end" data-inf="0">Nein, etwas anderes</button></div>
    <button class="btn ghost" data-act="sheet-close">Noch nicht</button>`;
}

/** Ein Eintrag der Pausen-Liste ändern (gleicher Beginn und gleiche Art). */
function patchPause(p, patch) {
  savePauses(pauses().map((x) => (x.s === p.s && x.k === p.k ? { ...x, ...patch } : x)));
}
/** Modell neu rechnen (Krankheitsmodus zählt als Infekt-Phase) und zeichnen. */
function sickChanged(msg) {
  if (state.store) analyzeStore(state.store, ls.get(LS.settings, {}));
  render();
  if (msg) toast(msg);
}

/** Aktionen des Krankheitsmodus und der Urlaubs-Pause (aus der Seite und aus Blättern). */
function sickAction(act, t) {
  const today = sickDate();
  const s = sickNow();
  if (act === 'sick-on' || (act === 'sick-toggle' && t.checked)) {
    if (s.on) return render();
    // Abgelaufene, unbeantwortete Modi sind damit vorbei – sonst käme ihre Rückfrage nach dem neuen wieder
    const old = pauses().map((p) => (p.k === 'krank' && !p.e && p.u < today ? { ...p, e: p.u } : p));
    savePauses([...old.filter((p) => !(p.k === 'krank' && p.s === today)), { s: today, k: 'krank', u: E.addDays(today, E.SICK.days - 1) }]);
    if (state.sheet?.type === 'goals') renderSheet(true);
    return sickChanged('Krankheitsmodus an – gute Besserung!');
  }
  if (act === 'sick-toggle' || act === 'sick-end-ask') {
    if (!s.pause) return render();
    // Am ersten Tag wieder aus: ein Versehen – ohne Rückfrage entfernen
    if (s.on && s.pause.s === today) {
      savePauses(pauses().filter((p) => !(p.k === 'krank' && p.s === today)));
      if (state.sheet?.type === 'goals') renderSheet(true);
      return sickChanged('Krankheitsmodus aus.');
    }
    render();
    return openSheet({ type: 'sick-end' });
  }
  if (act === 'sick-end') {
    if (!s.pause) return closeSheet();
    const inf = t.dataset.inf === '1' ? 1 : 0;
    // Ende: gestern (heute zählt wieder normal) – abgelaufen: das geplante Ende
    const y = E.addDays(today, -1);
    const e = s.on ? (y < s.pause.s ? s.pause.s : y) : E.pauseEnd(s.pause);
    patchPause(s.pause, { e, inf });
    if (feelOn(today) === 'sick') saveFeel({});
    closeSheet();
    return sickChanged(inf ? 'Willkommen zurück! Puls lernt aus diesem Infekt. Ziele und Erinnerungen laufen wieder.' : 'Willkommen zurück! Ziele und Erinnerungen laufen wieder.');
  }
  if (act === 'sick-extend') {
    if (!s.pause) return render();
    const u = E.addDays(today, E.SICK.extend - 1);
    // Nach 60 Tagen beginnt ein neuer Abschnitt
    if (u > E.addDays(s.pause.s, E.SICK.maxLen)) {
      patchPause(s.pause, { e: E.pauseEnd(s.pause) });
      savePauses([...pauses(), { s: today, k: 'krank', u }]);
    } else patchPause(s.pause, { u });
    return sickChanged('Krankheitsmodus 7 Tage verlängert – gute Besserung!');
  }
  if (act === 'sick-free') {
    if (!s.on) return render();
    const free = t.dataset.v === '1';
    const f = (s.pause.f || []).filter((d) => d !== today);
    // Symptome heute: die Reihe davor zählt nicht mehr – auch für Push und Widget, die das Gefühl nicht kennen
    patchPause(s.pause, { f: free ? [...f, today] : f.filter((d) => d > today) });
    if (free && feelOn(today) === 'sick') saveFeel({});
    if (!free && feelOn(today) !== 'sick') saveFeel({ date: today, until: E.addDays(today, 2) });
    const r = sickFor(state.model.days.length - 1);
    render();
    if (free) toast(r && r.free >= E.SICK.free ? 'Zwei Tage ohne Symptome – locker bewegen ist jetzt okay.' : 'Notiert – noch ein Tag ohne Symptome, dann darfst du locker los.');
    else toast('Notiert – heute weiter Ruhe.');
    return;
  }
  if (act === 'sick-later') {
    if (state.demo) state.demoSickAsked = today;
    else ls.set(LS.sickAsked, today);
    render();
    return toast('Okay – Puls fragt in den nächsten Tagen nicht noch einmal.');
  }
  if (act === 'pause-away') {
    const from = document.getElementById('away-s')?.value || today;
    const to = document.getElementById('away-e')?.value || E.addDays(from, E.SICK.away - 1);
    if (to < from) return toast('Das Ende liegt vor dem Beginn.');
    if (to > E.addDays(from, E.SICK.maxLen)) return toast(`Höchstens ${E.SICK.maxLen} Tage am Stück.`);
    savePauses([...pauses().filter((p) => !(p.k === 'urlaub' && p.s === from)), { s: from, k: 'urlaub', u: to, e: to }]);
    renderSheet(true);
    render();
    return toast('Urlaub eingetragen – Wochenziele und Serien pausieren.');
  }
  if (act === 'pause-del') {
    savePauses(pauses().filter((p) => !(p.s === t.dataset.s && p.k === t.dataset.k)));
    renderSheet(true);
    render();
  }
}

// ------------------------------------------------------------------ Sportart prüfen (Garmin hat sich vertan?)

/** Einheit nach Garmin-ID (und Datum) im aktuellen Modell finden. */
function findAct(id, date) {
  const days = state.model?.days || [];
  const pool = date ? days.filter((d) => d.date === date) : days;
  for (const d of pool) for (const a of d.acts || []) if (String(a.id) === String(id)) return a;
  return null;
}

/** Deine eigenen Sportarten (ohne Kraft), häufigste zuerst – für die Vorschläge. */
function ownSports(m) {
  const n = {};
  for (const d of m.days.slice(-90)) for (const a of d.acts || []) if (Sp.activityKind(a) !== 'gym' && a.type) n[a.type] = (n[a.type] || 0) + 1;
  const list = Object.entries(n).sort((x, y) => y[1] - x[1]).map(([k]) => k);
  for (const k of ['indoor_cycling', 'cycling']) if (!list.includes(k)) list.push(k);
  return list.slice(0, 2);
}

function setSport(id, sport) {
  if (!id) return;
  const labels = { ...ownSplits() };
  labels[String(id)] = sport === 'garmin' ? 'sport:garmin' : `sport:${sport}`;
  saveSplits(labels);
  addSportAsked(id);
  closeSheet();
  refreshModel();
  // gleich mitschicken, damit Kalender, Widget und Push es auch wissen
  if (!state.demo && ghConfig().token && !authPaused()) dispatch({}).catch(() => {});
  toast(sport === 'garmin' ? 'Wieder so, wie Garmin es gespeichert hat.' : sport === 'ok' ? 'Alles klar.' : `Gespeichert: ${Sp.sportLabel({ type: sport })} – gilt jetzt überall in Puls.`);
}

/** Rückfrage auf „Heute“: Krafttraining mit kaum Sätzen in den letzten 3 Tagen – war es etwas anderes? */
function sportQuestionCard(m) {
  const asked = new Set(sportAsked());
  for (const d of m.days.slice(-3).reverse()) {
    for (const a of d.acts || []) {
      const odd = Sp.suspicious(a);
      if (!odd || a.id == null || asked.has(String(a.id))) continue;
      const when = d.date === todayIso() ? 'heute' : d.date === E.addDays(todayIso(), -1) ? 'gestern' : longDate(d.date);
      const sugg = ownSports(m);
      return `<section class="card illq"><h2>Sportart prüfen</h2>
        <p>Garmin hat deine Einheit ${esc(when)} um ${esc(a.start || '')} als <b>Krafttraining</b> gespeichert. ${esc(odd.replace(' – war das wirklich Krafttraining?', '.'))} Was war es?</p>
        <div class="illq-btns">${sugg.map((k) => `<button class="btn" data-act="sport-q" data-id="${esc(String(a.id))}" data-sport="${k}">${esc(Sp.sportLabel({ type: k }))}</button>`).join('')}</div>
        <div class="illq-btns" style="margin-top:8px"><button class="btn ghost" data-act="sport-pick" data-id="${esc(String(a.id))}" data-date="${d.date}">Andere …</button><button class="btn ghost" data-act="sport-ok" data-id="${esc(String(a.id))}">Stimmt so</button></div>
        <p class="note">Puls übernimmt deine Antwort überall – und zählt die Einheit richtig für Training, Woche und Kalender.</p></section>`;
    }
  }
  return '';
}

// ------------------------------------------------------------------ Anstrengung (RPE) nach der Einheit

/** Ohne Anstrengung: Atmen, Meditation, Gehen. */
const NO_RPE = /breath|medit|walking/;
/**
 * Offene Frage nach der Anstrengung: die jüngste Einheit (ab 10 Min.) ohne Antwort, die vor höchstens
 * 36 Stunden zu Ende war – oder null. Ältere fragt Puls nicht mehr (Erinnerung wird ungenau).
 */
function rpeOpen(m) {
  const j = journal();
  const now = Date.now();
  for (const d of m.days.slice(-3).reverse()) {
    const acts = [...(d.acts || [])].sort((a, b) => (E.parseClock(b.start) ?? 0) - (E.parseClock(a.start) ?? 0));
    for (const a of acts) {
      if (a.id == null || (a.dur || 0) < 600 || NO_RPE.test(String(a.type || ''))) continue;
      const end = new Date(`${d.date}T00:00:00`).getTime() + ((E.parseClock(a.start) ?? 0) * 60 + a.dur) * 1000;
      if (now - end > E.RPE.expire * 3600e3) return null;
      if (end > now) continue; // läuft noch
      if (!Life.rpeAnswered(j, d.date, a.id)) return { d, a };
    }
  }
  return null;
}

/** „Wie hart war Pull?“ – 1 bis 10, ein Tipp. Der Vorschlag kommt aus deinem Puls (bzw. Sätzen und Wiederholungen). */
function rpeCard(m) {
  const q = rpeOpen(m);
  if (!q) return '';
  const { d, a } = q;
  const split = safe(() => T.splitNamer(m, splitLabels())(a), null);
  const what = split || Sp.sportLabel(a);
  const when = d.date === todayIso() ? 'heute' : d.date === E.addDays(todayIso(), -1) ? 'gestern' : longDate(d.date);
  const sug = safe(() => E.rpeSuggest(m, a), null);
  const id = esc(String(a.id));
  const btn = (v) => `<button class="rpe-b${v === sug ? ' sugg' : ''}" data-act="rpe" data-id="${id}" data-date="${d.date}" data-v="${v}" aria-label="${v} von 10${v === sug ? ' (Vorschlag)' : ''}">${v}</button>`;
  return `<section class="card illq rpeq" data-card="rpe"><span class="illq-k">Anstrengung</span><h2 class="rpe-t">Wie hart war ${esc(what)}?</h2>
    <p class="muted small">${esc(Sp.activityTitle(a) !== what ? `${Sp.activityTitle(a)} · ` : '')}${esc(when)}${a.start ? ` um ${esc(a.start)}` : ''} · ${Math.round(a.dur / 60)} Min.</p>
    <div class="rpe-row" role="group" aria-label="Anstrengung 1 bis 10">${Array.from({ length: 10 }, (_, k) => btn(k + 1)).join('')}</div>
    <div class="rpe-ends"><span>1 ganz locker</span><span>5 fordernd</span><span>10 maximal</span></div>
    ${sug ? `<p class="note">Umrandet: Vorschlag aus ${a.rpeEst != null ? 'Sätzen, Wiederholungen und deinem Puls' : 'deinem Puls'}. Tipp, was sich für dich richtig anfühlt.</p>` : ''}
    <button class="linkbtn rpe-skip" data-act="rpe" data-id="${id}" data-date="${d.date}" data-v="0">Überspringen</button></section>`;
}

/** Antwort speichern (0 = übersprungen) – zählt sofort für die Last; der Abend-Push bekommt sie verschlüsselt mit dem nächsten Abruf. */
function saveRpe(date, id, v) {
  saveJournal(date, Life.setRpe(journal()[date], id, v));
  refreshModel();
  if (v > 0) queueStateSync(4000);
  toast(v > 0 ? `Gespeichert: Anstrengung ${v} von 10.` : 'Okay – Puls fragt dazu nicht mehr.');
}

// ------------------------------------------------------------------ Tagesrückblick, Wochenziele

function reviewCard(m, i, { tonight = true } = {}) {
  const d = m.days[i];
  const isToday = d.date === todayIso();
  if (isToday && new Date().getHours() < 18) return '';
  const r = E.dayReview(m, i, { now: nowLocal(), paused: !!safe(() => sickFor(i), null) });
  if (!r) return '';
  return card(isToday ? 'Dein Tag im Rückblick' : 'Rückblick', `<h3 class="rv-title">${esc(r.title)}</h3><ul class="ntips">${r.items.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>${r.tonight && tonight ? `<p class="small" style="margin-top:10px">${esc(r.tonight)}</p>` : ''}`);
}

/** Wochenziele (Demo nur im Speicher). */
const goalsRaw = () => (state.demo ? state.demoGoals || {} : ls.get(LS.goals, {}));
function saveGoals(g) {
  if (state.demo) state.demoGoals = g;
  else {
    ls.set(LS.goals, g);
    queueStateSync(); // Sonntags-Push rechnet mit denselben Zielen
  }
}
const streakSeen = () => (state.demo ? state.demoStreakSeen || {} : ls.get(LS.streakSeen, {}));

/** Serien: Flamme mit Tagen – eingefroren (Schneeflocke), solange pausiert ist. */
function streakRow(st) {
  const list = [st.target, st.bed, st.check].filter(Boolean);
  return `<div class="st-row">${list
    .map((x) => `<span class="st-chip${x.n ? ' on' : ''}${st.paused ? ' frozen' : ''}" title="${esc(x.label)}">${st.paused ? I.snow : I.flame}<b>${x.n}</b><small>${esc(x.label)}${st.paused ? ' · eingefroren' : x.today === 'hit' ? ' · heute ✓' : ''}</small></span>`)
    .join('')}</div>`;
}

/** Neue Meilensteine (7, 30, 100 Tage) einmal feiern. */
function celebrateStreaks(st) {
  const { hits, seen } = E.streakMilestones(st, streakSeen());
  if (JSON.stringify(seen) !== JSON.stringify(streakSeen())) {
    if (state.demo) state.demoStreakSeen = seen;
    else ls.set(LS.streakSeen, seen);
  }
  const top = hits.sort((a, b) => b.m - a.m)[0];
  if (top) setTimeout(() => toast(`🔥 ${top.m} Tage in Folge: ${top.label}! Weiter so.`), 400);
}

function goalsCard(m, i, L = layout()) {
  if (m.days[i].date !== todayIso() && i !== m.days.length - 1) return '';
  const opts = { journal: journal(), pauses: pauses() };
  const g = E.weekGoals(m, i, goalsRaw(), opts);
  const st = safe(() => E.streaks(m, i, opts), null);
  if (st && i === m.days.length - 1) safe(() => celebrateStreaks(st));
  const COL = { train: 'var(--strain)', sleep: 'var(--sleep)', steps: 'var(--green)', z2: 'var(--z2)', kraft: 'var(--strain)', bed: 'var(--sleep)', alc: 'var(--yellow)', caf: 'var(--yellow)' };
  // Bis heute fällig: am Mittwoch zählen Mo–Mi (heute erst, wenn es geschafft ist) – kein „0/7“
  const mini = (x) => {
    const max = x.kind === 'max' ? Math.max(1, x.goal) : x.due;
    const label = x.kind === 'max' ? `${x.done}/${x.goal}` : x.due ? `${x.done}/${x.due}` : `${x.done}`;
    const sub = x.kind === 'max' ? esc(x.sub) : x.due ? `${esc(x.sub)} · fällig bis heute` : `${esc(x.sub)} · noch nichts fällig`;
    const color = x.kind === 'max' && !x.ok ? 'var(--red)' : COL[x.key] || 'var(--green)';
    return `<div class="goal${x.ok ? ' ok' : ''}">${ring({ value: Math.min(x.done, max || 1), max: max || 1, color, size: 64, stroke: 6, label, labelSize: label.length > 4 ? 13 : 16 })}<b>${esc(x.label)}${x.reached && x.kind !== 'max' ? ` ${I.check}` : ''}</b><span>${sub}</span></div>`;
  };
  const flame = st?.best?.n ? ` · ${st.best.n} ${st.best.n === 1 ? 'Tag' : 'Tage'} ${st.best.label}` : '';
  // Grund der Pause: heute – bzw. für die ganze Woche, was in ihr pausiert
  const reason = (dates) => {
    const kinds = new Set(dates.map((dt) => E.pauseOn(pauses(), dt)?.k).filter(Boolean));
    return kinds.has('krank') ? 'Krankheitsmodus' : kinds.has('urlaub') ? 'Urlaub' : 'Infekt oder unterwegs';
  };
  const why = g.allPaused ? reason(Array.from({ length: g.days }, (_, k) => E.addDays(g.start, k))) : reason([modeDate(i)]);
  if (g.allPaused) {
    return foldCard(
      'goals',
      I.check,
      'Wochenziele',
      `Pausiert – ${why}`,
      `<p class="small">Diese Woche pausiert bisher alles (${why}). Ziele und Serien laufen weiter, sobald es vorbei ist – nichts reißt.</p>${st ? streakRow(st) : ''}<button class="linkbtn" data-act="goals">Ziele und Pausen ändern</button>`,
      L,
    );
  }
  const counted = g.items.filter((x) => x.kind === 'max' || x.due > 0);
  const sum = g.pausedToday
    ? `Pausiert – ${why}${counted.length ? ` · bisher ${g.met} von ${g.of}` : ''}`
    : counted.length
      ? `Bis heute fällig: ${g.met} von ${g.of} geschafft`
      : 'Neue Woche – noch nichts fällig';
  return foldCard(
    'goals',
    I.check,
    'Wochenziele',
    `${sum}${flame}`,
    `${st ? streakRow(st) : ''}
    <div class="goals">${g.items.map(mini).join('')}</div>
    ${g.paused ? `<p class="small muted gl-note">${g.paused} ${g.paused === 1 ? 'Tag' : 'Tage'} pausiert (krank, Urlaub oder unterwegs) – sie zählen nicht, die Wochenziele sind entsprechend kleiner.</p>` : ''}
    <button class="linkbtn" data-act="goals">Ziele ändern</button>`,
    L,
  );
}

/** Blatt „Wochenziele“: Vorlagen, Werte Mo–Fr / Sa–So, Verhalten, Pausen (krank, Urlaub). */
function goalsSheet() {
  const g = E.normGoals(goalsRaw());
  const today = sickDate();
  const num = (k, v, { step = 1, min = 0, max = 99999, mode = 'numeric', ph = '' } = {}) => `<input data-goal="${k}" type="number" inputmode="${mode}" step="${step}" min="${min}" max="${max}" value="${v ?? ''}"${ph ? ` placeholder="${ph}"` : ''}>`;
  const tpls = Object.entries(E.GOAL_TEMPLATES)
    .map(([id, t]) => `<button class="gl-tpl${g.tpl === id ? ' on' : ''}" data-act="goal-tpl" data-id="${id}"><b>${esc(t.label)}</b><small>${esc(t.text)}</small></button>`)
    .join('');
  const away = pauses()
    .filter((p) => p.k === 'urlaub' && E.pauseEnd(p) >= today)
    .map((p) => `<span class="ilm-ep">Urlaub ${shortDate(p.s)}–${shortDate(E.pauseEnd(p))}<button data-act="pause-del" data-s="${p.s}" data-k="urlaub" aria-label="Urlaub entfernen">×</button></span>`)
    .join('');
  return `<h3>Wochenziele</h3>
    <p class="muted small">Gezählt wird, was bis heute fällig ist. Kranke Tage, Urlaub und Reisetage zählen nicht.</p>
    <p class="gl-h">Vorlagen</p><div class="gl-tpls">${tpls}</div>
    <p class="gl-h">Bewegung</p>
    <label class="field"><span>Trainingstage pro Woche</span>${num('train', g.train, { min: 0, max: 7 })}</label>
    <div class="fields2">
      <label class="field"><span>Schritte Mo–Fr</span>${num('steps', g.steps, { step: 500, min: 500, max: 50000 })}</label>
      <label class="field"><span>Schritte Sa–So</span>${num('stepsWe', g.stepsWe, { step: 500, min: 500, max: 50000, ph: 'wie Mo–Fr' })}</label>
      <label class="field"><span>Zone 2 (Min./Woche)</span>${num('z2', g.z2 || '', { step: 10, max: 1500, ph: 'aus' })}</label>
      <label class="field"><span>Kraft (Min./Woche)</span>${num('kraft', g.kraft || '', { step: 10, max: 1500, ph: 'aus' })}</label>
    </div>
    <p class="gl-h">Schlaf</p>
    <div class="fields2">
      <label class="field"><span>Std. pro Nacht Mo–Fr</span>${num('sleepH', g.sleepH, { step: 0.25, min: 4, max: 12, mode: 'decimal' })}</label>
      <label class="field"><span>Std. pro Nacht Sa–So</span>${num('sleepHWe', g.sleepHWe, { step: 0.25, min: 4, max: 12, mode: 'decimal', ph: 'wie Mo–Fr' })}</label>
    </div>
    <label class="toggle"><span><b>Pünktlich ins Bett</b><small>±30 Min. um deine geplante Schlafenszeit</small></span><input type="checkbox" data-goal="bed" ${g.bed ? 'checked' : ''}><i></i></label>
    <p class="gl-h">Verhalten <small>aus deinem Lifestyle-Log</small></p>
    <label class="field"><span>Alkohol höchstens … Abende pro Woche</span>${num('alc', g.alc, { max: 7, ph: 'kein Ziel' })}</label>
    <label class="toggle"><span><b>Kein Kaffee nach 14 Uhr</b><small>zählt, wenn du Kaffee nach 14 Uhr einträgst</small></span><input type="checkbox" data-goal="caf" ${g.caf ? 'checked' : ''}><i></i></label>
    <button class="btn" data-act="goals-save">Speichern</button>
    <p class="gl-h">Pausen <small>Ziele und Serien frieren ein</small></p>
    ${sickSwitch()}
    <div class="fields2">
      <label class="field"><span>Urlaub ab</span><input id="away-s" type="date" value="${today}"></label>
      <label class="field"><span>bis</span><input id="away-e" type="date" value="${E.addDays(today, E.SICK.away - 1)}"></label>
    </div>
    <button class="btn ghost" data-act="pause-away">Urlaub eintragen</button>
    ${away ? `<div class="ilm-list">${away}</div>` : ''}`;
}

/** Vorlage übernehmen: Felder füllen und speichern. */
function applyGoalTemplate(id) {
  const t = E.GOAL_TEMPLATES[id];
  if (!t) return;
  saveGoals({ ...t.goals, tpl: id });
  for (const el of sheetEl.querySelectorAll('[data-goal]')) {
    const v = t.goals[el.dataset.goal];
    if (el.type === 'checkbox') el.checked = v === true;
    else el.value = v == null || v === 0 ? '' : String(v);
  }
  sheetEl.querySelectorAll('.gl-tpl').forEach((b) => b.classList.toggle('on', b.dataset.id === id));
  render();
  toast(`Vorlage „${t.label}“ übernommen – du kannst jeden Wert anpassen.`);
}

// ------------------------------------------------------------------ Tagesbericht, Ernährung, Gesundheit

const rich = (t) => U.nbspUnits(esc(t || '')).replace(/\*\*(.+?)\*\*/g, '<b>$1</b>');
const reportRun = { busy: false, error: null, tried: new Set() };

function reportCard(m, i) {
  const d = m.days[i];
  if (state.demo || !Coach.aiEnabled()) return '';
  const cfg = Coach.coachConfig();
  if (!Coach.viaApp() && !cfg.apiKey) {
    return `<section class="card slim">${rowLink(I.journal, 'var(--green)', 'Dein persönlicher Bericht', 'Wie beim Arzt: morgens, mittags, nachmittags und abends passend zur Uhrzeit · KI-Coach einrichten', 'data-act="setup-coach"')}</section>`;
  }
  const now = Coach.reportPhase();
  const cached = Coach.cachedReport();
  const fresh = cached && cached.key === Coach.reportKey(m, profile(), reportExtra());
  const today = cached && cached.date === d.date ? cached : null;
  const ph = Coach.PHASES[today?.phase || 'morgen'] || Coach.PHASES.morgen;
  const outdated = today && (today.phase || 'morgen') !== now.key;
  if (reportRun.busy && (!today || outdated)) {
    return `<section class="card report"><div class="rp-top"><span class="rp-badge">Dein ${esc(now.label)}</span></div><div class="rp-wait"><span class="spinner small"></span><span>Dein Coach schaut sich deine Werte von heute an … <span class="muted">(ca. 30–60 Sek.)</span></span></div></section>`;
  }
  if (!today) {
    if (d.recovery == null) return `<section class="card slim">${rowLink(I.journal, 'var(--muted)', 'Bericht folgt', 'Sobald deine Nacht da ist, schreibt dein Coach den Bericht.', 'data-act="sync"')}</section>`;
    const err = reportRun.error ? `<p class="small" style="color:var(--red);margin:6px 0">${esc(reportRun.error)}</p>` : '';
    return `<section class="card report"><div class="rp-top"><span class="rp-badge">Dein ${esc(now.label)}</span></div>${err}<p class="small muted">Dein Coach wertet deinen Tag bis jetzt, die letzten Wochen und deine Angaben aus – passend zur Uhrzeit.</p><button class="btn" data-act="report-refresh" style="margin-top:10px">${esc(now.label)} erstellen</button></section>`;
  }
  const r = today.report;
  const sec = (key, icon, title) => {
    const x = r[key];
    const pts = x.punkte.slice(0, 2);
    return `<details class="rp-sec"><summary><span class="dt-ic">${icon}</span>${title}</summary><p>${rich(x.text)}</p>${pts.length ? `<ul>${pts.map((p) => `<li>${rich(p)}</li>`).join('')}</ul>` : ''}</details>`;
  };
  const level = { arzt: ['var(--red)', 'Ärztlich abklären'], beobachten: ['var(--yellow)', 'Beobachten'], info: ['var(--muted)', 'Info'] };
  const rank = { arzt: 0, beobachten: 1, info: 2 };
  const hs = [...r.hinweise].sort((a, b) => (rank[a.stufe] ?? 2) - (rank[b.stufe] ?? 2)).slice(0, 2);
  // Sichtbar: der wichtigste Hinweis (und jeder „ärztlich abklären“), der Rest steht im aufgeklappten Bericht
  const shownNotes = hs.filter((h, k) => k === 0 || h.stufe === 'arzt');
  const noteHtml = (list) => (list.length ? `<div class="rp-notes">${list.map((h) => `<div class="rp-note"><i style="background:${(level[h.stufe] || level.info)[0]}"></i><div><b>${(level[h.stufe] || level.info)[1]}</b> ${rich(h.text)}</div></div>`).join('')}</div>` : '');
  const when = FMT.clock.format(new Date(today.at));
  const label = Coach.MODELS[today.model]?.label || 'Claude';
  const stale = outdated ? `Gleich kommt dein ${esc(now.label)} (oder ↻ tippen)` : fresh ? '' : 'Neue Daten seit dem Bericht · ↻ für neuen';
  return `<section class="card report">
    <div class="rp-top"><span class="rp-badge">Dein ${esc(ph.label)}</span>${infoBtn('report')}<button class="iconbtn small" data-act="report-refresh" aria-label="Neu erstellen" ${reportRun.busy ? 'disabled' : ''}>${reportRun.busy ? '<span class="spinner small"></span>' : I.sync}</button></div>
    <h3 class="rp-head">${rich(r.schlagzeile)}</h3>
    <div class="rp-focus"><span>${esc(ph.focus)}</span>${rich(r.fokus)}</div>
    ${noteHtml(shownNotes)}
    <details class="rp-more"><summary>Ganzen Bericht lesen</summary>
      <p class="rp-sum">${rich(r.einschaetzung)}</p>
      ${noteHtml(hs.filter((h) => !shownNotes.includes(h)))}
      ${sec('koerper', I.steth, 'Körper & Gesundheit')}${sec('training', I.strain, ph.sections.training)}${sec('ernaehrung', I.bowl, ph.sections.ernaehrung)}${sec('schlaf', I.sleep, ph.sections.schlaf)}
      <p class="muted small rp-foot">Erstellt ${when} · ${esc(label)} · keine ärztliche Diagnose</p>
    </details>
    ${stale ? `<p class="muted small rp-stale">${stale}</p>` : ''}
  </section>`;
}

/** Startet den Tagesbericht einmal pro neuer Nacht automatisch (wenn der Coach eingerichtet ist). */
function maybeReport() {
  if (state.view !== 'main' || state.tab !== 'heute' || state.demo || reportRun.busy) return;
  const m = state.model;
  if (!m || m.empty || state.sel !== m.days.length - 1) return;
  const d = m.days[m.days.length - 1];
  if (d.recovery == null || d.date !== todayIso() || !Coach.aiReady() || ls.get(LS.reportAuto, true) === false) return;
  // Bericht auf „Heute“ ausgeblendet: nicht im Hintergrund erstellen (kostet API-Guthaben)
  if (layout().hidden.includes('report')) return;
  const key = Coach.reportKey(m, profile(), reportExtra());
  const cached = Coach.cachedReport();
  if (cached?.key === key || reportRun.tried.has(key)) return;
  reportRun.tried.add(key);
  makeReport();
}

async function makeReport() {
  if (reportRun.busy || !Coach.canAsk()) return;
  reportRun.busy = true;
  reportRun.error = null;
  if (state.tab === 'heute') render();
  try {
    await Coach.dailyReport(coachApp);
  } catch (err) {
    reportRun.error = err?.cancelled ? null : err?.message || 'Bericht konnte nicht erstellt werden.';
  } finally {
    reportRun.busy = false;
    if (state.tab === 'heute' && !state.sheet) render();
  }
}

/** Essen-Tab: wie Puls deinen Bedarf rechnet (Wasser, Kaffee-Grenze, letzte Mahlzeit, Tipps) – Kalorien und Makros stehen oben. */
function nutritionPlanCard(m, i, date = m.days[i].date) {
  const n = foodPlan(date);
  if (!n) return '';
  const mini = [
    [I.drop, String(n.water).replace('.', ','), 'L', 'Trinken'],
    n.caffeineCut ? [I.coffee, n.caffeineCut, '', 'Kaffee bis'] : null,
    n.lastMeal ? [I.fork, n.lastMeal, '', 'Essen bis'] : null,
  ].filter(Boolean);
  const tips = n.tips.filter((t) => t.key !== 'koffein').slice(0, 2);
  return card(
    'Dein Bedarf heute',
    `<div class="nhero"><div class="nk"><b>${int(n.kcal)}</b><small>kcal</small></div><span class="ntag">${esc(n.goal === 'gesund' ? n.strainWord : n.goalLabel)}</span></div>
    <div class="nmini">${mini.map(([ic, v, u, l]) => `<div class="nmi"><span class="dt-ic">${ic}</span><span><b>${v}${u ? `<small>${u}</small>` : ''}</b><em>${l}</em></span></div>`).join('')}</div>
    ${tips.length ? `<ul class="ntips">${tips.map((t) => `<li>${esc(t.text)}</li>`).join('')}</ul>` : ''}
    <details class="disclose"><summary>Warum diese Werte</summary><p>${esc(n.basis)}</p><button class="linkbtn" data-act="profile">Ziel & Gewicht ändern</button></details>`,
    'nutrition',
    'nutrition',
  );
}

// ------------------------------------------------------------------ Essen: Foto → Nährwerte (Claude), Tagebuch, Auswertung

/** Speicher für Mahlzeiten und Vorschaubilder – nur auf diesem iPhone (IndexedDB, sonst localStorage ohne Fotos). */
const FoodDB = (() => {
  let dbp = null;
  const LS_FOOD = 'puls.food'; // Notspeicher, wenn IndexedDB nicht will (voll, gesperrt)
  /** Verbindung vergessen (und schließen) – der nächste Zugriff öffnet neu. */
  const reset = () => {
    const old = dbp;
    dbp = null;
    old?.then((db) => db.close(), () => {});
  };
  const open = () => {
    if (dbp) return dbp;
    const p = new Promise((resolve, reject) => {
      if (!('indexedDB' in self)) return reject(new Error('kein IndexedDB'));
      const r = indexedDB.open('puls-food', 1);
      r.onupgradeneeded = () => {
        r.result.createObjectStore('meals', { keyPath: 'id' });
        r.result.createObjectStore('photos');
      };
      r.onsuccess = () => {
        const db = r.result;
        // iOS schließt die Verbindung gern im Hintergrund – dann beim nächsten Zugriff neu öffnen
        db.onclose = () => {
          if (dbp === p) dbp = null;
        };
        db.onversionchange = () => {
          db.close();
          if (dbp === p) dbp = null;
        };
        resolve(db);
      };
      r.onerror = () => reject(r.error);
    });
    dbp = p;
    p.catch(() => {
      if (dbp === p) dbp = null;
    });
    return p;
  };
  /** Eine Transaktion; ``fn`` gibt die Anfrage zurück oder eine Funktion, die am Ende das Ergebnis liefert. */
  const run = async (name, mode, fn, again = true) => {
    try {
      const db = await open();
      return await new Promise((resolve, reject) => {
        const tx = db.transaction(name, mode);
        const req = fn(tx.objectStore(name));
        tx.oncomplete = () => resolve(typeof req === 'function' ? req() : req?.result);
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error || new Error('abgebrochen'));
      });
    } catch (err) {
      if (!again) throw err;
      reset(); // einmal mit frischer Verbindung versuchen
      return run(name, mode, fn, false);
    }
  };
  const spare = () => {
    const v = ls.get(LS_FOOD, []);
    return Array.isArray(v) ? v : [];
  };
  /** Einträge aus dem Notspeicher nehmen (nur genau diese Fassung – inzwischen Neueres bleibt). */
  const dropSpare = (gone) => {
    const list = spare();
    const left = list.filter((m) => !(gone.has(m.id) && (gone.get(m.id) == null || gone.get(m.id) === JSON.stringify(m))));
    if (left.length === list.length) return;
    if (left.length) ls.set(LS_FOOD, left);
    else ls.del(LS_FOOD);
  };
  return {
    async all() {
      const extra = spare();
      let rows;
      try {
        rows = (await run('meals', 'readonly', (st) => st.getAll())) || [];
      } catch {
        return extra;
      }
      if (extra.length) {
        // Datenbank geht wieder: Notspeicher zurückschreiben
        try {
          await run('meals', 'readwrite', (st) => {
            for (const m of extra) st.put(m);
          });
          dropSpare(new Map(extra.map((m) => [m.id, JSON.stringify(m)])));
        } catch {
          /* bleibt im Notspeicher */
        }
      }
      return Backup.mergeMeals(rows, extra);
    },
    async put(meal) {
      try {
        await run('meals', 'readwrite', (st) => st.put(meal));
        dropSpare(new Map([[meal.id, null]])); // ältere Fassung im Notspeicher würde sonst gewinnen
      } catch {
        try {
          localStorage.setItem(LS_FOOD, JSON.stringify([...spare().filter((m) => m.id !== meal.id), meal]));
        } catch {
          throw new Error('Kein Platz mehr auf diesem iPhone – die Mahlzeit ist nicht gespeichert.');
        } finally {
          ls.forget(LS_FOOD);
        }
      }
    },
    async del(id) {
      dropSpare(new Map([[id, null]]));
      try {
        await run('meals', 'readwrite', (st) => st.delete(id));
        await run('photos', 'readwrite', (st) => st.delete(id));
      } catch {
        /* egal */
      }
    },
    async photo(id) {
      try {
        return await run('photos', 'readonly', (st) => st.get(id));
      } catch {
        return null;
      }
    },
    /** Alle Vorschaubilder { id: Data-URL } – fürs Backup (neue Vorschauen liegen als Blob vor und werden zu Text). */
    async photos() {
      let all;
      try {
        all =
          (await run('photos', 'readonly', (st) => {
            const keys = st.getAllKeys();
            const vals = st.getAll();
            return () => Object.fromEntries(keys.result.map((k, i) => [k, vals.result[i]]));
          })) || {};
      } catch {
        return {};
      }
      for (const [k, v] of Object.entries(all)) if (v && typeof v !== 'string') all[k] = await blobToDataUrl(v);
      return all;
    },
    /** Vorschau speichern: Blob (neu) oder Data-URL (alt, aus Backups). */
    async putPhoto(id, pic) {
      try {
        await run('photos', 'readwrite', (st) => st.put(pic, id));
      } catch {
        // Manche iPhones speichern keine Blobs in IndexedDB – dann als Text versuchen
        if (!pic || typeof pic === 'string') return;
        const text = await blobToDataUrl(pic);
        try {
          if (text) await run('photos', 'readwrite', (st) => st.put(text, id));
        } catch {
          /* ohne Foto weiter */
        }
      }
    },
    async clear() {
      try {
        await run('meals', 'readwrite', (st) => st.clear());
        await run('photos', 'readwrite', (st) => st.clear());
      } catch {
        /* egal */
      }
      ls.del(LS_FOOD);
    },
  };
})();

state.food = [];
state.thumbs = {};
state.foodJob = null;
const foodList = () => (state.demo ? state.demoFood || [] : state.food);

async function loadFood() {
  state.food = await FoodDB.all();
  if (state.view === 'main' && ['essen', 'heute'].includes(state.tab) && !state.sheet) render();
}
const foodLoaded = loadFood().catch(() => {});

async function saveMeal(meal) {
  if (state.demo) {
    state.demoFood = [...(state.demoFood || []).filter((m) => m.id !== meal.id), meal];
    return;
  }
  state.food = [...state.food.filter((m) => m.id !== meal.id), meal];
  try {
    await FoodDB.put(meal);
  } catch (err) {
    toast(err.message);
  }
  askPersist(); // spätestens mit der ersten Mahlzeit: Speicher dauerhaft machen
}
async function deleteMeal(id) {
  if (state.demo) {
    state.demoFood = (state.demoFood || []).filter((m) => m.id !== id);
    return;
  }
  state.food = state.food.filter((m) => m.id !== id);
  dropThumb(state.thumbs[id]);
  delete state.thumbs[id];
  await FoodDB.del(id);
}
const findMeal = (id) => foodList().find((m) => m.id === id) || null;

/** Vorschaubilder der sichtbaren Mahlzeiten nachladen (danach einmal neu zeichnen). */
function wantThumbs(meals) {
  const missing = meals.filter((m) => m.photo && state.thumbs[m.id] === undefined);
  if (!missing.length) return;
  for (const m of missing) state.thumbs[m.id] = null;
  Promise.all(missing.map(async (m) => (state.thumbs[m.id] = (await FoodDB.photo(m.id)) || ''))).then(() => {
    if (state.sheet?.type === 'meal') renderSheet(true);
    else if (state.tab === 'essen') render();
  });
}

/** Ziele des Tages aus Puls (Verbrauch, Training, Ziel) – oder null ohne Gewicht. */
function foodPlan(date) {
  const m = state.model;
  if (!m || m.empty) return null;
  const today = date === todayIso();
  let i = m.days.findIndex((d) => d.date === date);
  // Heute noch ohne Garmin-Tag (morgens vor dem Abruf): Ziel vom letzten Tag
  if (i < 0 && today && m.days[m.days.length - 1].date < date) i = m.days.length - 1;
  if (i < 0) return null;
  const now = new Date();
  const own = m.days[i].date === date;
  const n = E.nutritionPlan(m, i, profile(), journal(), { partial: today && own, nowMin: today ? now.getHours() * 60 + now.getMinutes() : null });
  if (n.missing) return null;
  // Getränkeziel mit dem, was an dem Tag eingetragen ist (Wasser im Essen)
  const water = Food.drinkGoal(n, Food.mealsOn(foodList(), date), { isToday: today });
  return water != null ? { ...n, water } : n;
}

/** Was Claude für den persönlichen Tipp wissen soll: Ziele, Ernährungsform, was heute schon gegessen wurde. */
function foodAbout(date) {
  const p = profile();
  const plan = foodPlan(date);
  const meals = Food.mealsOn(foodList(), date);
  const t = Food.dayTotals(meals);
  const lines = [];
  if (p.goal) lines.push(`Ziel: ${E.GOALS[p.goal] || p.goal}.`);
  if (p.diet && p.diet !== 'alles') lines.push(`Ernährung: ${E.DIETS[p.diet] || p.diet}.`);
  if (p.food) lines.push(`Vorlieben/Unverträglichkeiten: ${p.food}`);
  if (p.health) lines.push(`Gesundheit: ${p.health}`);
  if (plan) lines.push(`Tagesziele von Puls: ${plan.kcal} kcal, Eiweiß ${plan.protein} g, Kohlenhydrate ${plan.carbs} g, Fett ${plan.fat} g, Ballaststoffe ≥ 30 g; ${plan.strainWord}${plan.trainMin ? `, ${plan.trainMin} Min. Training` : ''}${plan.lastMeal ? `; letzte große Mahlzeit bis ${plan.lastMeal}` : ''}.`);
  lines.push(meals.length ? `Heute schon gegessen: ${meals.map((m) => `${m.time} ${m.title}`).join('; ')} – zusammen ${Math.round(t.kcal)} kcal, Eiweiß ${Math.round(t.p)} g.` : 'Heute noch nichts eingetragen.');
  return lines.join('\n');
}

const nowHHMM = () => {
  const d = new Date();
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
};
/** Heute vor 20 Uhr: der Tag läuft noch und zählt nicht in die Wochen-Mittel der Nährstoffe (Lücken). */
const openFoodDay = () => (new Date().getHours() < 20 ? todayIso() : null);

// Fotos aus der Mediathek (oder Kamera-Fallback ohne Speichern in der Galerie: capture)
const foodInput = Object.assign(document.createElement('input'), { type: 'file', accept: 'image/*', multiple: true });
foodInput.hidden = true;
document.body.append(foodInput);
foodInput.addEventListener('change', async () => {
  const files = [...(foodInput.files || [])].slice(0, 4);
  foodInput.value = '';
  if (!files.length) return;
  if (state.camMode === 'fridge') {
    const images = [];
    for (const f of files) images.push((await photoFromFile(f)).image);
    return startRecipeJob({ images });
  }
  addFoodPhotos(files);
});
function pickFromLibrary(mode, { camera = false } = {}) {
  state.camMode = mode;
  if (camera) foodInput.setAttribute('capture', 'environment');
  else foodInput.removeAttribute('capture');
  foodInput.click();
}

/** Essen fotografieren – mit der Kamera in der App (nichts landet in deiner Galerie). */
function pickFoodPhoto(date) {
  if (state.foodJob?.busy) return toast('Moment – die letzte Mahlzeit wird noch ausgewertet.');
  if (!Coach.aiEnabled()) return toast(Coach.AI_OFF_MSG);
  if (Coach.viaApp() && !state.demo) {
    // Über die Claude-App: das Foto hängst du dort an – Puls braucht dafür keine Kamera
    const d = date || todayIso();
    return startMealJob({ images: [], thumb: null, date: d, time: d === todayIso() ? nowHHMM() : '12:00', photoInApp: true });
  }
  if (!state.demo && !Coach.coachConfig().apiKey) return openSheet({ type: 'setup-coach' });
  state.foodDate = date || todayIso();
  Cam.open({
    mode: 'meal',
    title: 'Essen',
    hint: 'Alles aufs Bild, was du isst und trinkst. Verpackt? Gern auch Etikett oder Barcode.',
    onDone: ({ images, thumb }) => startMealJob({ images, thumb, date: state.foodDate, time: state.foodDate === todayIso() ? nowHHMM() : '12:00' }),
  });
}

/** Kamera in der App: Sucher, Auslöser, bis zu 4 Fotos – Bilder bleiben nur im Speicher der App. */
const Cam = (() => {
  let root = null;
  let stream = null;
  let shots = [];
  let opts = null;
  const stop = () => {
    stream?.getTracks().forEach((t) => t.stop());
    stream = null;
  };
  function close() {
    stop();
    root?.remove();
    root = null;
    document.body.classList.remove('cam-open');
    holdMotion('cam', false);
    shots.forEach((x) => dropThumb(x.thumb)); // verworfene Fotos nicht im Speicher halten
    shots = [];
  }
  function drawShots() {
    if (!root) return;
    root.querySelector('.cam-shots').innerHTML = shots.map((x) => (x.thumb ? `<img src="${thumbSrc(x.thumb)}" alt="">` : '<i class="cam-wait"></i>')).join('');
    const done = root.querySelector('[data-cam=done]');
    done.disabled = !shots.length;
    done.textContent = shots.length ? `Fertig (${shots.length})` : 'Fertig';
  }
  function shoot() {
    const v = root?.querySelector('video');
    if (!v?.videoWidth || shots.length >= 4) return;
    // Bild jetzt festhalten; die Vorschau entsteht gleich danach aus dem verkleinerten Bild
    const shot = { image: '', thumb: null };
    shot.ready = photoFrom(v, v.videoWidth, v.videoHeight, { thumb: true })
      .then((out) => Object.assign(shot, out))
      .catch(() => {}) // dieses Foto fällt weg
      .then(drawShots);
    shots.push(shot);
    const fl = root.querySelector('.cam-flash');
    fl.classList.remove('on');
    void fl.offsetWidth;
    fl.classList.add('on');
    navigator.vibrate?.(15);
    drawShots();
    if (shots.length >= 4) finish();
  }
  async function finish() {
    if (!shots.length) return;
    const list = shots;
    shots = []; // gehört jetzt der Auswertung
    const cb = opts.onDone;
    close();
    await Promise.all(list.map((x) => x.ready));
    list.slice(1).forEach((x) => dropThumb(x.thumb)); // nur die erste Vorschau wird gebraucht
    const images = list.map((x) => x.image).filter(Boolean);
    if (!images.length) return toast('Foto konnte nicht gelesen werden.');
    cb({ images, thumb: list[0].thumb });
  }
  async function open(o) {
    opts = o;
    shots = [];
    if (!navigator.mediaDevices?.getUserMedia) return pickFromLibrary(o.mode, { camera: true });
    root = document.createElement('div');
    root.className = 'cam';
    root.innerHTML = `<video playsinline muted autoplay></video>
      <div class="cam-top"><button class="cam-btn" data-cam="close" aria-label="Schließen">${I.close || '✕'}</button><b>${esc(o.title)}</b><button class="cam-btn txt" data-cam="lib">Mediathek</button></div>
      <p class="cam-hint">${esc(o.hint || '')}</p>
      <div class="cam-bottom"><div class="cam-shots"></div><button class="cam-shutter" data-cam="shoot" aria-label="Foto"></button><button class="cam-done" data-cam="done" disabled>Fertig</button></div>
      <div class="cam-flash"></div>`;
    document.body.append(root);
    document.body.classList.add('cam-open');
    holdMotion('cam', true); // der Sucher liegt über allem
    root.addEventListener('click', (e) => {
      const a = e.target.closest('[data-cam]')?.dataset.cam;
      if (a === 'close') close();
      if (a === 'shoot') shoot();
      if (a === 'done') finish();
      if (a === 'lib') {
        const mode = opts.mode;
        close();
        pickFromLibrary(mode);
      }
    });
    try {
      stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1440 } }, audio: false });
      if (!root) return stop();
      const v = root.querySelector('video');
      v.srcObject = stream;
      await v.play().catch(() => {});
    } catch {
      // Keine Kamera-Erlaubnis: iPhone-Kamera direkt (speichert auch nicht in der Galerie)
      const mode = opts.mode;
      close();
      toast('Kamera-Zugriff nicht erlaubt – ich öffne die iPhone-Kamera.');
      pickFromLibrary(mode, { camera: true });
    }
  }
  return { open, close };
})();

// ---------------------------------------------------------------- Fotos: einmal dekodieren, Speicher gleich freigeben

const PHOTO_SIDE = 1568; // fürs Erkennen durch Claude
const THUMB_SIDE = 420; // Vorschau in der App

/** Bild/Video verkleinert auf eine neue Leinwand zeichnen. */
function scaledCanvas(src, w, h, maxSide) {
  const k = Math.min(1, maxSide / Math.max(w, h));
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(w * k));
  c.height = Math.max(1, Math.round(h * k));
  c.getContext('2d').drawImage(src, 0, 0, c.width, c.height);
  return c;
}
/** Leinwand-Speicher sofort freigeben (iOS hält ihn sonst lange fest). */
const freeCanvas = (c) => {
  c.width = 0;
  c.height = 0;
};
/** Vorschau als JPEG-Blob (kleiner als eine Data-URL); ohne toBlob als Data-URL. */
function thumbBlob(c) {
  return new Promise((resolve) => {
    if (typeof c.toBlob !== 'function') return resolve(c.toDataURL('image/jpeg', 0.72));
    c.toBlob((b) => resolve(b || c.toDataURL('image/jpeg', 0.72)), 'image/jpeg', 0.72);
  });
}
/**
 * Aus einem Bild (Datei, Video-Bild) einmal das Bild für Claude (Base64-JPEG, max. 1568 px) und auf Wunsch
 * die Vorschau (aus der verkleinerten Leinwand, nicht noch einmal aus dem Original) machen.
 */
async function photoFrom(src, w, h, { thumb = false } = {}) {
  const big = scaledCanvas(src, w, h, PHOTO_SIDE);
  const image = big.toDataURL('image/jpeg', 0.82).split(',')[1];
  let small = null;
  if (thumb) small = scaledCanvas(big, big.width, big.height, THUMB_SIDE);
  freeCanvas(big);
  if (!small) return { image, thumb: null };
  const t = await thumbBlob(small);
  freeCanvas(small);
  return { image, thumb: t };
}
/** Foto-Datei einmal dekodieren (über <img>, das die Ausrichtung des iPhone-Fotos beachtet). */
async function photoFromFile(file, opts) {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    return await photoFrom(img, img.naturalWidth, img.naturalHeight, opts);
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** Vorschaubilder: neu als Blob, ältere als Data-URL (beide bleiben lesbar). Blob-Adressen werden gemerkt. */
const thumbUrls = new WeakMap();
function thumbSrc(t) {
  if (!t) return '';
  if (typeof t === 'string') return t;
  if (typeof Blob === 'undefined' || !(t instanceof Blob)) return '';
  let u = thumbUrls.get(t);
  if (!u) {
    u = URL.createObjectURL(t);
    thumbUrls.set(t, u);
  }
  return u;
}
/** Blob-Adresse eines Vorschaubilds wieder freigeben. */
function dropThumb(t) {
  const u = t && typeof t === 'object' ? thumbUrls.get(t) : null;
  if (!u) return;
  URL.revokeObjectURL(u);
  thumbUrls.delete(t);
}
function clearThumbs() {
  for (const t of Object.values(state.thumbs || {})) dropThumb(t);
  state.thumbs = {};
}
/** Blob → Data-URL (fürs Backup, das Text braucht). */
function blobToDataUrl(b) {
  return new Promise((resolve) => {
    const r = new FileReader();
    r.onload = () => resolve(typeof r.result === 'string' ? r.result : '');
    r.onerror = () => resolve('');
    r.readAsDataURL(b);
  });
}

/** Uhrzeit der Mahlzeit: Aufnahmezeit des Fotos, wenn sie zum Tag passt – sonst jetzt (bzw. mittags). */
function photoTime(files, date) {
  const t = Math.max(...files.map((f) => f.lastModified || 0));
  if (t) {
    const d = new Date(t);
    const iso = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
    if (iso === date) return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }
  return date === todayIso() ? nowHHMM() : '12:00';
}

async function addFoodPhotos(files) {
  const date = state.foodDate || todayIso();
  const job = { id: Food.newId(), date, time: photoTime(files, date), busy: true, step: 'Bereite Foto vor …' };
  state.foodJob = job;
  openSheet({ type: 'food-wait' });
  try {
    job.images = [];
    for (const [k, f] of files.entries()) {
      // jedes Foto nur einmal dekodieren; die Vorschau kommt aus dem ersten
      const out = await photoFromFile(f, { thumb: k === 0 });
      job.images.push(out.image);
      if (out.thumb) job.thumb = out.thumb;
    }
    if (state.sheet?.type === 'food-wait') renderSheet(true);
    await runFoodJob(job);
  } catch (err) {
    job.busy = false;
    job.error = err?.message || 'Foto konnte nicht gelesen werden.';
    if (state.sheet?.type === 'food-wait') renderSheet(true);
  }
}
function startMealJob({ images, thumb, date, time, photoInApp = false }) {
  const job = { id: Food.newId(), date, time, images, thumb, busy: true, photoInApp };
  state.foodJob = job;
  openSheet({ type: 'food-wait' });
  return runFoodJob(job);
}

/** Barcodes aus dem Foto: exakte Herstellerwerte aus Open Food Facts (bei Fehler bleiben Claudes Werte). */
async function offProduct(code) {
  try {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 7000);
    const res = await fetch(`https://world.openfoodfacts.org/api/v2/product/${code}.json?fields=product_name,brands,nutriments`, { signal: ctl.signal });
    clearTimeout(timer);
    if (!res.ok) return null;
    const j = await res.json();
    return j?.status === 1 ? j.product : null;
  } catch {
    return null;
  }
}
async function enrichMeal(meal) {
  const items = await Promise.all(meal.items.map(async (x) => (x.code && x.src !== 'etikett' ? Food.applyProduct(x, await offProduct(x.code)) : x)));
  return { ...meal, items };
}

/** Analyse fertig, aber ein anderes Blatt ist offen (oder die Kamera): nichts darüberlegen, nur Bescheid geben. */
const sheetBusyElsewhere = () => (state.sheet && state.sheet.type !== 'food-wait') || document.body.classList.contains('cam-open');
/** Hinweis zum Antippen – bei offener Kamera erst danach, sonst läge er unsichtbar darunter. */
function toastWhenFree(text, onTap) {
  if (document.body.classList.contains('cam-open')) return setTimeout(() => toastWhenFree(text, onTap), 600);
  toast(text, onTap);
}

async function runFoodJob(job) {
  job.busy = true;
  job.error = null;
  job.step = 'Claude erkennt dein Essen …';
  if (state.sheet?.type === 'food-wait') renderSheet(true);
  try {
    if (state.demo) throw new Error('In der Demo gibt es keine Foto-Analyse – richte dafür den KI-Coach ein.');
    const { result, model } = await Coach.analyzeMeal({ images: job.images || [], text: job.text || '', time: job.time, about: foodAbout(job.date), meals: job.addTo || null, photoInApp: !!job.photoInApp });
    job.step = 'Gleiche mit der Datenbank ab …';
    if (state.sheet?.type === 'food-wait') renderSheet(true);
    let meal = await enrichMeal(Food.mealFromAnalysis(result, { id: job.id, date: job.date, time: job.time, src: job.images?.length || job.photoInApp ? 'foto' : 'text', note: job.text || '', model }));
    // Nachschlag zu einer bestehenden Mahlzeit?
    const target = job.addTo && result.zu_mahlzeit && result.zu_mahlzeit !== 'neu' ? findMeal(result.zu_mahlzeit) : null;
    if (target && target.date === job.date) {
      meal = Food.mergeAddon(target, meal);
      toast(`Zu „${target.title}“ hinzugefügt.`);
    }
    meal.photo = meal.photo || !!job.thumb;
    if (job.thumb) {
      if (state.thumbs[meal.id] !== job.thumb) dropThumb(state.thumbs[meal.id]); // Nachschlag: alte Vorschau freigeben
      state.thumbs[meal.id] = job.thumb;
      if (!state.demo) await FoodDB.putPhoto(meal.id, job.thumb);
    }
    await saveMeal(meal);
    state.foodJob = null;
    if (state.tab === 'essen' || state.tab === 'heute') render();
    const show = () => openSheet({ type: 'meal', id: meal.id, fresh: true });
    if (sheetBusyElsewhere()) toastWhenFree('Analyse fertig – ansehen', show);
    else show();
  } catch (err) {
    if (err?.cancelled) {
      if (state.foodJob === job) state.foodJob = null;
      return;
    }
    job.busy = false;
    job.error = err?.message || 'Die Analyse hat nicht geklappt.';
    if (state.sheet?.type === 'food-wait') renderSheet(true);
    else if (state.foodJob === job) toastWhenFree('Die Analyse hat nicht geklappt – ansehen', () => state.foodJob && openSheet({ type: 'food-wait' }));
  }
}

/** Korrektur („nur die Hälfte“, „Vollkornnudeln“) oder Antwort auf die Rückfrage: Claude rechnet neu. */
async function correctMeal(id, text) {
  const meal = findMeal(id);
  if (!meal || !text.trim()) return;
  const here = () => state.sheet?.type === 'meal' && state.sheet.id === id;
  state.foodFix = { id, busy: true };
  renderSheet(true);
  try {
    const previous = { titel: meal.title, mahlzeit: meal.type, lebensmittel: meal.items.map((x) => ({ name: x.name, menge: x.menge, gramm: x.g, kcal: x.kcal, eiweiss: x.p, kohlenhydrate: x.c, fett: x.f })), fazit: meal.fazit };
    const { result, model } = await Coach.analyzeMeal({ text, time: meal.time, about: foodAbout(meal.date), previous });
    // Wasser-Eintrag von Claude umgerechnet: ab jetzt ein normaler Eintrag (sonst überschriebe der nächste Wasser-Tipp ihn)
    const next = await enrichMeal(Food.mealFromAnalysis(result, { id, date: meal.date, time: meal.time, src: Food.isWater(meal) ? 'text' : meal.src, note: [meal.note, text].filter(Boolean).join(' · '), model }));
    next.photo = meal.photo;
    await saveMeal(next);
    state.foodFix = null;
    // Korrektur ist drin: Feld leeren (bei Fehler bleibt der Text zum erneuten Versuch)
    const fx = here() && document.getElementById('food-fix');
    if (fx) fx.value = '';
    toast('Neu berechnet.');
    if (Coach.viaApp() && !state.sheet) openSheet({ type: 'meal', id });
  } catch (err) {
    state.foodFix = err?.cancelled ? null : { id, error: err?.message || 'Hat nicht geklappt.' };
    if (err?.cancelled && !state.sheet) openSheet({ type: 'meal', id });
  }
  if (here()) renderSheet(true);
  if (state.tab === 'essen' || state.tab === 'heute') render();
}

// ---------------------------------------------------------------- Ansicht „Essen“

// Makros als Serien: eigene Farben, keine Ampel (grün/gelb/rot heißt bei Puls Bewertung)
const MAC = [
  ['p', 'Eiweiß', 'protein', 'var(--c-prot)'],
  ['c', 'Kohlenhydrate', 'carbs', 'var(--c-carb)'],
  ['f', 'Fett', 'fat', 'var(--c-fat)'],
];
const fmt1 = (v) => (v >= 100 ? int(v) : de1(v));

function mealThumb(m) {
  const src = m.photo ? thumbSrc(state.thumbs[m.id]) : '';
  return src ? `<img class="fd-thumb" src="${src}" alt="">` : `<span class="fd-thumb ic">${m.type === 'getraenk' ? I.drop : I.meal}</span>`;
}

function mealRow(m) {
  const t = Food.mealTotals(m);
  // Wasser hat keine Nährwerte – dort zählt nur die Menge
  const water = Food.isWater(m);
  const sub = water ? [esc(m.time), 'ohne Kalorien'] : [esc(m.time), `Eiweiß ${Math.round(t.p)} g`, `KH ${Math.round(t.c)} g`, `Fett ${Math.round(t.f)} g`];
  return `<button class="fd-meal" data-act="meal-open" data-id="${m.id}">${mealThumb(m)}
    <span class="fd-main"><b>${esc(m.title)}</b><small>${sub.map((x) => x.replace(/ /g, '\u00a0')).join(' · ')}</small></span>
    <span class="fd-kcal">${water ? `${de1(t.h2o / 1000)}<small>L</small>` : `${int(t.kcal)}<small>kcal</small>`}</span></button>`;
}

function foodAddButtons(date) {
  // Ohne KI-Funktionen: kein Foto und kein Nachtragen per Text (beides wertet Claude aus) – „Häufig“ und Wasser gehen weiter
  if (!Coach.aiEnabled()) return '<p class="muted small fd-aioff">Foto und Nachtragen brauchen die KI-Funktionen (in den Einstellungen ausgeschaltet). Ohne sie: „Häufig“, „Wie gestern“ und Wasser.</p>';
  return `<div class="fd-add"><button class="btn" data-act="food-photo" data-date="${date}">${I.camera}Foto</button><button class="btn ghost" data-act="food-text" data-date="${date}">${I.pen}Nachtragen</button></div>`;
}

// ---------------------------------------------------------------- Schnell eintragen: Häufig, Favoriten, Wasser (ohne Claude)

/**
 * Leiste „Häufig“ unter Foto/Nachtragen (nur heute): Favoriten und häufigste Mahlzeiten, dazu „Wie gestern“.
 * Ein Tipp trägt sofort ein (offline); danach Portion ½/1/1½ oder Rückgängig.
 */
function quickBar(date) {
  const list = foodList();
  const type = Food.guessType(nowHHMM());
  const today = Food.mealsOn(list, date);
  const yday = today.some((x) => x.type === type && !Food.isWater(x)) ? [] : Food.sameAsYesterday(list, date, type);
  const chips = Food.frequentMeals(list).map(({ meal, fav, n }) => {
    const kc = Food.mealTotals(meal).kcal;
    return `<button class="qchip fd-qc${fav ? ' fav' : ''}" data-act="food-quick" data-id="${esc(meal.id)}" aria-label="${esc(`${meal.title}, ${int(kc)} kcal eintragen${fav ? ', Favorit' : `, ${n}× gegessen`}`)}">${fav ? I.star : ''}<span>${esc(meal.title)}</span><small>${int(kc)}</small></button>`;
  });
  if (yday.length) chips.unshift(`<button class="qchip fd-qc yday" data-act="food-yday" data-type="${type}">${I.sync}<span>Wie gestern: ${esc(Food.MEAL_TYPES[type])}</span></button>`);
  const q = state.foodQuick;
  const done =
    q && q.date === date && Date.now() - q.at < 120e3
      ? `<div class="fd-qdone" role="status"><span class="dt-ic">${I.check}</span><span class="fd-qt"><b>${esc(q.title)}</b> eingetragen</span><span class="fd-portions" role="group" aria-label="Portion">${Food.PORTIONS.map((p) => `<button class="qchip${p === q.portion ? ' on' : ''}" data-act="food-portion" data-p="${p}" aria-pressed="${p === q.portion}">${Food.portionText(p)}</button>`).join('')}</span><button class="linkbtn" data-act="food-quick-undo">Rückgängig</button></div>`
      : '';
  if (!chips.length && !done) return '';
  return `<div class="fd-quick">${chips.length ? `<span class="fd-qh">Häufig</span><div class="fd-chips" role="group" aria-label="Häufig gegessen">${chips.join('')}</div>` : ''}${done}</div>`;
}

/** Vorlagen kopieren und speichern (Portion × Nährwerte) – merkt sich den Eintrag für Portion und Rückgängig. */
async function quickLog(sources, date, portion = 1, ids = null) {
  if (!sources.length) return;
  const today = date === todayIso();
  const meals = sources.map((src, k) => Food.copyMeal(src, { date, time: today ? nowHHMM() : src.time, portion, id: ids?.[k] }));
  for (const meal of meals) await saveMeal(meal);
  const title = sources.length === 1 ? sources[0].title : `${Food.MEAL_TYPES[sources[0].type] || 'Mahlzeit'} wie gestern`;
  state.foodQuick = { date, ids: meals.map((x) => x.id), src: sources.map((x) => x.id), portion, title, at: Date.now() };
  render();
}

/** Wasser antippen (+250/+500 ml): ein Wasser-Eintrag je Tag, ohne Nährwerte. */
async function logWater(ml, date = todayIso()) {
  const meal = Food.addWater(foodList(), { date, time: date === todayIso() ? nowHHMM() : '12:00', ml });
  const before = findMeal(meal.id);
  await saveMeal(meal);
  const total = Food.dayTotals(Food.mealsOn(foodList(), date)).h2o; // alle Getränke des Tages
  toast(`+${ml} ml Wasser · ${date === todayIso() ? 'heute' : 'an dem Tag'} ${de1(total / 1000)} L getrunken`, {
    label: 'Rückgängig',
    run: async () => {
      if (before) await saveMeal(before);
      else await deleteMeal(meal.id);
      render();
    },
  });
  render();
}

/** Essen-Tab: Garmin hat heute noch keinen Tag (morgens vor dem Abruf) – „Heute“ gibt es trotzdem. */
function foodTodayPossible() {
  const m = state.model;
  return state.tab === 'essen' && !!m && !m.empty && m.days[m.days.length - 1].date < todayIso();
}
/** Gerade „Heute“ im Essen-Tab (statt des letzten Garmin-Tags)? */
function foodTodayExtra() {
  return foodTodayPossible() && state.sel === state.model.days.length - 1 && !state.foodOnLast;
}

function viewFood() {
  const m = state.model;
  const d = m.days[state.sel];
  const date = foodTodayExtra() ? todayIso() : d.date;
  const isToday = date === todayIso();
  const meals = Food.mealsOn(foodList(), date);
  wantThumbs(meals);
  const plan = foodPlan(date);
  const now = new Date();
  const review = Food.dayReview(meals, { sex: m.settings.sex, plan, isToday, nowMin: now.getHours() * 60 + now.getMinutes() });
  const t = review?.totals || Food.dayTotals([]);
  const parts = [];

  if (!state.demo && Coach.aiMode() === 'api' && !Coach.coachConfig().apiKey) {
    parts.push(safe(() => `<section class="card slim">${rowLink(I.camera, 'var(--green)', 'Foto-Analyse aktivieren', 'Essen fotografieren – Claude erkennt Lebensmittel, Portionen und Nährwerte. Braucht deinen KI-Coach.', 'data-act="setup-coach"')}</section>`));
  }

  // Bilanz: Kalorien gegen das Ziel – ohne Ziel kein Ring, nur die große Zahl
  const kcalT = plan?.kcal || null;
  const left = kcalT ? kcalT - t.kcal : null;
  const over = kcalT && t.kcal > kcalT * 1.05;
  // Trinken: eingetragen gegen dein Getränkeziel, Wasser mit einem Tipp
  const drunk = t.h2o / 1000;
  const goalL = plan?.water || null;
  const drink = `<div class="fd-drink"><span class="fd-dl">${I.drop}<b>${de1(drunk)}</b><small>${goalL ? ` / ${de1(goalL)}` : ''}\u00a0L</small></span><span class="fd-dbar" aria-hidden="true"><i style="width:${goalL ? Math.min(100, (100 * drunk) / goalL).toFixed(0) : 0}%"></i></span><button class="qchip fd-wb" data-act="water" data-ml="250" data-date="${date}" aria-label="250 ml Wasser eintragen">+250 ml</button><button class="qchip fd-wb" data-act="water" data-ml="500" data-date="${date}" aria-label="500 ml Wasser eintragen">+500 ml</button></div>`;
  let top;
  if (kcalT) {
    const R = 52;
    const C = 2 * Math.PI * R;
    const ringPct = Math.min(1, t.kcal / kcalT);
    const ringSvg = `<svg viewBox="0 0 120 120" class="fd-ring"><circle cx="60" cy="60" r="${R}" class="trk"/>${ringPct > 0 ? `<circle cx="60" cy="60" r="${R}" class="val${over ? ' over' : ''}" stroke-dasharray="${(C * ringPct).toFixed(1)} ${C.toFixed(1)}" transform="rotate(-90 60 60)"/>` : ''}</svg>`;
    top = `<div class="fd-top"><div class="fd-ringbox">${ringSvg}<div class="fd-rtxt"><b>${int(t.kcal)}</b><small>von ${int(kcalT)} kcal</small></div></div>
      <div class="fd-left"><b class="${over ? 'warn' : ''}">${left >= 0 ? int(left) : int(-left)}</b><small>${left >= 0 ? (isToday ? 'kcal noch offen' : 'kcal unter Ziel') : 'kcal über Ziel'}</small></div></div>`;
  } else {
    top = `<div class="fd-top nogoal"><div class="fd-big"><b>${int(t.kcal)}</b><small>kcal${isToday ? ' heute' : ''}</small></div>
      <button class="btn ghost fd-goal" data-act="profile">Ziel festlegen</button></div>`;
  }
  // Makros als gestapelte Anteile an den Kalorien
  const sh = Food.macroShares(t);
  const stack = MAC.map(([k, , , col]) => (sh[k] ? `<i style="width:${sh[k]}%;background:${col}"></i>` : '')).join('');
  const legend = MAC.map(([k, label, pk, col]) => {
    const target = plan?.[pk];
    return `<div><span class="fd-ml"><i style="background:${col}"></i>${k === 'c' ? 'Kohlenhydr.' : label}</span><b>${Math.round(t[k])}${target ? `<small> / ${target}</small>` : ''}\u00a0g</b><small>${sh[k]}\u00a0% der kcal</small></div>`;
  }).join('');
  const macros = `<div class="fd-stack" role="img" aria-label="${MAC.map(([k, label]) => `${label} ${sh[k]} %`).join(', ')} der Kalorien">${stack}</div><div class="fd-leg">${legend}</div>`;
  parts.push(safe(() => `<section class="card fd-hero">
    ${top}
    ${macros}
    ${drink}
    ${foodAddButtons(date)}
    ${isToday ? quickBar(date) : ''}
    ${isToday ? askLink(meals.length ? 'Was soll ich heute noch essen?' : 'Was soll ich heute essen?') : ''}
  </section>`));

  // Mahlzeiten nach Art
  if (meals.length) {
    const groups = Object.keys(Food.MEAL_TYPES)
      .sort((a, b) => Food.typeRank(a) - Food.typeRank(b))
      .map((type) => [type, meals.filter((x) => x.type === type)])
      .filter(([, list]) => list.length);
    parts.push(
      safe(() => card(
        'Mahlzeiten',
        groups.map(([type, list]) => `<div class="fd-group"><div class="fd-gh"><span>${Food.MEAL_TYPES[type]}</span><span>${int(list.reduce((s2, x) => s2 + Food.mealTotals(x).kcal, 0))} kcal</span></div>${list.map(mealRow).join('')}</div>`).join(''),
      )),
    );
  } else {
    parts.push(safe(() => card('Mahlzeiten', `<p class="muted small">${isToday ? 'Noch nichts eingetragen. Ein Foto reicht – Claude erkennt Lebensmittel, Portionen und Nährwerte selbst. Schreiben musst du nichts. „Nachtragen“ ist für alles ohne Foto, z. B. „hab mir noch einen Nachschlag geholt“.' : 'An diesem Tag ist nichts eingetragen – mit „Nachtragen“ kannst du es nachholen.'}</p>`)));
  }

  // Tages-Check mit Tipps
  if (review?.items.length) {
    const ic = { good: ['var(--green)', I.check], warn: ['var(--yellow)', I.alert], info: ['var(--muted)', I.info || I.check] };
    const rows = review.items
      .sort((a, b) => ({ warn: 0, info: 1, good: 2 })[a.tone] - { warn: 0, info: 1, good: 2 }[b.tone])
      .map((x) => `<li class="fd-tip ${x.tone}"><span class="dt-ic" style="color:${ic[x.tone][0]}">${ic[x.tone][1]}</span><span>${esc(x.text)}</span></li>`)
      .join('');
    const score = review.score != null ? `<div class="fd-score"><b style="color:${review.score >= 80 ? 'var(--green)' : review.score >= 60 ? 'var(--yellow)' : 'var(--red)'}">${review.score}</b><small>Ernährungs-Score</small></div>` : '';
    parts.push(safe(() => card(review.done ? 'Tages-Check' : 'Bis jetzt', `${score}<ul class="fd-tips">${rows}</ul>`, '', 'food')));
  }
  // Bedarf mit Wasser, Kaffee-Grenze und Tipps (stand früher groß auf „Heute“)
  if (isToday) parts.push(safe(() => nutritionPlanCard(m, m.days.length - 1, date)));

  // Nährstoffe
  if (meals.length) {
    const sumRow = (label, v, unit, goal, bad = false) => `<div class="trow"><span class="tl">${label}</span><span class="tv">${fmt1(v)} ${unit}</span><span class="td muted">${goal}</span><span class="ts" style="color:${bad ? 'var(--yellow)' : 'var(--muted)'}">${bad ? '!' : ''}</span></div>`;
    const kc = Math.max(1, t.kcal);
    const rows = [
      sumRow('Ballaststoffe', t.fib, 'g', 'Ziel ≥ 30 g', review?.done && t.fib < 20),
      sumRow('Zucker', t.sug, 'g', `${Math.round((400 * t.sug) / kc)} % der kcal`, t.kcal > 600 && (t.sug * 4) / kc > 0.1),
      sumRow('Gesättigte Fette', t.sat, 'g', `${Math.round((900 * t.sat) / kc)} % der kcal`, t.kcal > 600 && (t.sat * 9) / kc > 0.12),
      sumRow('Salz', t.salt, 'g', 'max. 6 g', t.salt > 6),
      sumRow('Obst & Gemüse', t.veg, 'g', 'Ziel ≥ 400 g', review?.done && t.veg < 250),
      t.caf ? sumRow('Koffein', t.caf, 'mg', plan?.caffeineCut ? `bis ${plan.caffeineCut}` : '', false) : '',
      t.alc ? sumRow('Alkohol', t.alc, 'g', 'am besten 0', true) : '',
    ].join('');
    const micro = (review?.micro || [])
      .map((x) => {
        const pct = Math.round(100 * (x.pct || 0));
        // tagsüber neutral – bewertet wird erst, wenn der Tag komplett ist
        const col = pct >= 80 ? 'var(--green)' : !review?.done ? 'var(--strain)' : pct >= 50 ? 'var(--yellow)' : 'var(--red)';
        return `<div class="fd-mic"><span>${x.label}</span><div class="fd-bar"><i style="width:${Math.min(100, pct)}%;background:${col}"></i></div><span class="fd-mv">${pct} %</span></div>`;
      })
      .join('');
    parts.push(safe(() => card('Nährstoffe', `<div class="trows">${rows}</div><h3 class="subhead">Vitamine & Mineralstoffe</h3><p class="cardsub">% vom Tagesbedarf</p>${micro}<p class="note">Vom Foto geschätzt – gut für Tendenzen, nicht aufs Milligramm. Richtwerte: DGE, WHO, EFSA.</p>`)));
  }

  // Woche
  const wk = Food.weekStats(foodList(), date, (x) => foodPlan(x), { openDay: openFoodDay() });
  if (wk.days.some((x) => x.meals)) {
    const max = Math.max(1, ...wk.days.map((x) => Math.max(x.totals?.kcal || 0, x.target?.kcal || 0)));
    const bars = wk.days
      .map((x) => {
        const h = x.totals ? (100 * x.totals.kcal) / max : 0;
        const th = x.target?.kcal ? (100 * x.target.kcal) / max : null;
        const ok = x.target?.kcal && x.totals && Math.abs(x.totals.kcal - x.target.kcal) <= x.target.kcal * 0.1;
        return `<div class="fd-wd${x.date === date ? ' on' : ''}"><div class="fd-wcol">${th != null ? `<i class="tg" style="bottom:${th.toFixed(0)}%"></i>` : ''}<i class="v${ok ? ' ok' : ''}" style="height:${h.toFixed(0)}%"></i></div><span>${wdShort(x.date)}</span></div>`;
      })
      .join('');
    const facts = [
      wk.kcal != null ? `Ø ${int(wk.kcal)} kcal` : null,
      wk.p != null ? `Ø ${wk.p} g Eiweiß` : null,
      wk.proteinOf ? `Eiweiß-Ziel an ${wk.proteinDays} von ${wk.proteinOf} Tagen` : null,
      wk.veg != null ? `Ø ${wk.veg} g Obst & Gemüse` : null,
    ].filter(Boolean);
    parts.push(safe(() => card('Diese Woche', `<div class="fd-week">${bars}</div><p class="small" style="margin-top:8px">${facts.length ? esc(facts.join(' · ')) : 'Noch kein Tag vollständig eingetragen.'}</p><p class="note">${wk.logged} von 7 Tagen vollständig eingetragen (mind. 2 Mahlzeiten). Strich = dein Kalorienziel.</p>`)));
  }
  // Nährstoff-Lücken der Woche (Ø der vollständigen Tage) mit Lebensmitteln passend zur Ernährungsform
  const gaps = Food.weekGaps(wk, { sex: m.settings.sex, diet: profile().diet });
  if (gaps.gaps.length) parts.push(safe(() => gapsCard(gaps)));

  // Zusammenhänge mit Schlaf und Recovery: die Karte erst, wenn es Ergebnisse gibt – vorher eine Zeile
  if (foodList().length) {
    const fx = Food.foodEffects(foodList(), m.days, (x) => foodPlan(x));
    const ready = fx.factors.filter((x) => x.ready);
    const pct = (v, unit = ' %') => (v == null ? '–' : `${v > 0 ? '+' : v < 0 ? '−' : '±'}${Math.abs(v)}${unit}`);
    if (ready.length) {
      const body = ready.map((x) => `<div class="trow${x.solid ? '' : ' tend'}"><span class="tl">${x.label}<small class="muted">${x.solid ? ' · belastbar' : ' · Tendenz'}</small></span><span class="tv">Recovery ${pct(x.rec, '')}</span><span class="td muted">HRV ${pct(x.hrv)}</span><span class="ts muted">${x.n[0]}/${x.n[1]} T.</span></div>`).join('') + `<p class="note">Nacht danach, alle Merkmale in einem Modell – ${E.ADJUSTED}. Belastbar = 90-%-Intervall ohne 0 und deutlich nach der Korrektur für viele Vergleiche, sonst Tendenz.</p>`;
      parts.push(safe(() => card('Was dein Essen mit dir macht', body)));
    } else {
      // Genug Tage, aber noch kein Vergleich: je Gruppe („mit“ und „ohne“) braucht es 14 Tage – zeig den nächsten
      const pr = Food.effectsProgress(fx);
      const what = pr.near ? `braucht je ${pr.of} Tage mit und ohne – am weitesten: ${esc(pr.near.label)}` : 'sammelt noch Tage';
      parts.push(`<p class="fx-wait">Was dein Essen mit dir macht: ${what} <span>(${pr.n}/${pr.of})</span></p>`);
    }
  }

  // Was koche ich? Rezepte passend zu Zielen – auch aus dem, was im Kühlschrank ist (nur mit KI-Funktionen)
  if (!Coach.aiEnabled()) return parts.join('');
  const last = ls.get(LS.recipes, null);
  parts.push(
    safe(() => card(
      'Was koche ich?',
      `<p class="muted small">Rezepte, die zu deinen Zielen und zu dem passen, was dir heute noch fehlt – mit Nährwerten pro Portion.</p>
      <div class="fd-add"><button class="btn" data-act="recipe-fridge">${I.fridge}Kühlschrank</button><button class="btn ghost" data-act="recipe-ideas">${I.meal}Ideen</button></div>
      ${last?.rezepte?.length ? `<button class="linkbtn" data-act="recipe-last">Letzte Vorschläge ansehen (${last.rezepte.length})</button>` : ''}`,
    )),
  );
  parts.push(safe(() => `<section class="card slim">${rowLink(I.coach, 'var(--green)', 'Frag den Coach', 'z. B. „Was soll ich heute noch essen?“', 'data-ask="Was soll ich heute noch essen, damit mein Tag ernährungsmäßig passt?"')}</section>`));
  return parts.join('');
}

/** Karte „Deine Lücken diese Woche“: Nährstoffe unter 70 % des Bedarfs, je 3 Lebensmittel. */
function gapsCard(g) {
  const rows = g.gaps
    .map((x) => {
      const pct = Math.round(100 * x.pct);
      return `<div class="fd-gap"><div class="fd-mic"><span>${esc(x.label)}</span><div class="fd-bar"><i style="width:${Math.min(100, pct)}%;background:${pct >= 50 ? 'var(--yellow)' : 'var(--red)'}"></i></div><span class="fd-mv">${pct} %</span></div>${x.foods.length ? `<p class="fd-gf">Gut dafür: ${esc(x.foods.join(' · '))}</p>` : ''}</div>`;
    })
    .join('');
  return card('Deine Lücken diese Woche', `<p class="cardsub">Ø von ${g.days} vollständigen Tagen, % vom Tagesbedarf</p>${rows}<p class="note">Vom Foto geschätzt – gut für Tendenzen. Lebensmittel passend zu deiner Ernährung${profile().diet && profile().diet !== 'alles' ? ` (${esc(E.DIETS[profile().diet] || '')})` : ''}.</p>${askLink('Wie schließe ich meine Lücken diese Woche?')}`, '', 'food-gaps');
}

// ---------------------------------------------------------------- Rezepte

/** Was die Rezepte wissen müssen: Ziele, was heute noch offen ist, nächste Mahlzeit, Geschmack. */
function recipeAbout() {
  const date = todayIso();
  const plan = foodPlan(date);
  const t = Food.dayTotals(Food.mealsOn(foodList(), date));
  const now = new Date();
  const h = now.getHours();
  const next = h < 10 ? 'Frühstück' : h < 14 ? 'Mittagessen' : h < 17 ? 'Snack oder frühes Abendessen' : 'Abendessen';
  const recent = foodList()
    .filter((m) => m.date >= E.addDays(date, -3) && !Food.isWater(m))
    .map((m) => m.title)
    .slice(-8);
  const lines = [foodAbout(date)];
  if (plan) lines.push(`Heute noch offen: ${Math.max(0, Math.round(plan.kcal - t.kcal))} kcal, Eiweiß ${Math.max(0, Math.round(plan.protein - t.p))} g, Kohlenhydrate ${Math.max(0, Math.round(plan.carbs - t.c))} g, Fett ${Math.max(0, Math.round(plan.fat - t.f))} g, Ballaststoffe ${Math.max(0, Math.round(30 - t.fib))} g, Obst & Gemüse ${Math.max(0, Math.round(400 - t.veg))} g.`);
  lines.push(`Jetzt ist ${nowHHMM()} Uhr – als Nächstes: ${next}.`);
  if (recent.length) lines.push(`Zuletzt gegessen (bitte nicht wiederholen): ${recent.join('; ')}.`);
  const gaps = Food.gapsLine(Food.weekGaps(Food.weekStats(foodList(), date, undefined, { openDay: openFoodDay() }), { sex: state.model?.settings?.sex, diet: profile().diet }));
  if (gaps) lines.push(`${gaps} Bitte Rezepte, die diese Lücken schließen.`);
  return lines.join('\n');
}

async function startRecipeJob({ images = [], wish = '', photoInApp = false } = {}) {
  if (state.recipeJob?.busy) return toast('Moment – die Vorschläge kommen gleich.');
  const fridge = images.length > 0 || photoInApp;
  state.recipeJob = { busy: true, images, wish, fridge, photoInApp };
  openSheet({ type: 'recipes' });
  try {
    if (state.demo) throw new Error('In der Demo gibt es keine Rezept-Vorschläge – richte dafür den KI-Coach ein.');
    const out = await Coach.suggestRecipes({ images, wish, about: recipeAbout(), photoInApp });
    ls.set(LS.recipes, { at: Date.now(), fridge, erkannt: out.erkannt || '', rezepte: out.rezepte.slice(0, 5) });
    state.recipeJob = null;
  } catch (err) {
    if (err?.cancelled) {
      state.recipeJob = null;
      if (state.tab === 'essen') render();
      return;
    }
    state.recipeJob = { ...state.recipeJob, busy: false, error: err?.message || 'Hat nicht geklappt.' };
  }
  // Über die Claude-App war das Übergabe-Blatt offen: Ergebnis (oder Fehler) wieder zeigen
  if (Coach.viaApp() && !state.sheet) openSheet({ type: 'recipes' });
  else if (state.sheet?.type === 'recipes') renderSheet(true);
  if (state.tab === 'essen') render();
}

function recipesSheet() {
  const j = state.recipeJob;
  if (j?.busy) return `<h3>${j.fridge ? 'Was kann ich daraus kochen?' : 'Rezept-Ideen'}</h3><div class="rp-wait"><span class="spinner small"></span><span>${j.fridge ? 'Claude schaut in deinen Kühlschrank …' : 'Claude sucht passende Rezepte …'} <span class="muted">(ca. 20–40 Sek.)</span></span></div>`;
  if (j?.error) return `<h3>Rezepte</h3><p class="error">${esc(j.error)}</p><div class="illq-btns"><button class="btn" data-act="recipe-retry">Nochmal versuchen</button><button class="btn ghost" data-act="sheet-close">Schließen</button></div>`;
  const last = ls.get(LS.recipes, null);
  if (!last?.rezepte?.length) return '<p class="muted">Noch keine Vorschläge.</p>';
  const cards = last.rezepte
    .map((r, k) => {
      const pp = r.pro_portion || {};
      const missing = (r.zutaten || []).filter((z) => !z.vorhanden);
      return `<div class="rc"><div class="rc-head"><b>${esc(r.name)}</b><span class="muted small">${Math.round(r.dauer_min || 0)} Min. · ${Math.round(pp.kcal || 0)} kcal · ${Math.round(pp.eiweiss || 0)} g Eiweiß pro Portion</span></div>
        <p class="small">${esc(r.kurz || '')}</p>
        <details class="rc-more"><summary>Zutaten & Zubereitung</summary>
          <ul class="rc-z">${(r.zutaten || []).map((z) => `<li class="${z.vorhanden ? 'ok' : 'buy'}"><span>${z.vorhanden ? '✓' : '+'}</span>${esc(z.menge)} ${esc(z.name)}</li>`).join('')}</ul>
          ${missing.length ? `<p class="muted small">Einkaufen: ${esc(missing.map((z) => z.name).join(', '))}</p>` : ''}
          <ol class="rc-s">${(r.schritte || []).map((x) => `<li>${esc(x)}</li>`).join('')}</ol>
          <p class="muted small">Pro Portion (${Math.round(pp.gramm || 0)} g): KH ${Math.round(pp.kohlenhydrate || 0)} g · Fett ${Math.round(pp.fett || 0)} g · Ballaststoffe ${Math.round(pp.ballaststoffe || 0)} g · ${Math.round(r.portionen || 1)} ${Math.round(r.portionen || 1) === 1 ? 'Portion' : 'Portionen'}</p>
        </details>
        <button class="btn ghost small" data-act="recipe-log" data-idx="${k}">Gekocht & gegessen – eintragen</button></div>`;
    })
    .join('');
  return `<h3>${last.fridge ? 'Aus deinem Kühlschrank' : 'Rezept-Ideen für dich'}</h3>${last.erkannt ? `<p class="muted small">Erkannt: ${esc(last.erkannt)}</p>` : ''}${cards}
    <div class="illq-btns" style="margin-top:10px"><button class="btn ghost" data-act="recipe-ideas">Andere Ideen</button><button class="btn ghost" data-act="recipe-fridge">${I.fridge}Kühlschrank</button></div>`;
}

// ---------------------------------------------------------------- Sheets: Warten, Text, Mahlzeit

function foodSheet(sh) {
  if (sh.type === 'food-wait') {
    const j = state.foodJob;
    if (!j) return '';
    return `<div class="fd-wait">${j.thumb ? `<img class="fd-photo" src="${thumbSrc(j.thumb)}" alt="">` : ''}
      ${j.error ? `<p class="error">${esc(j.error)}</p><div class="illq-btns"><button class="btn" data-act="food-retry">Nochmal versuchen</button><button class="btn ghost" data-act="food-cancel">Abbrechen</button></div>` : `<div class="rp-wait"><span class="spinner small"></span><span>${esc(j.step || 'Claude erkennt dein Essen …')} <span class="muted">(ca. 10–30 Sek.)</span></span></div>`}</div>`;
  }
  if (sh.type === 'food-text') {
    const date = sh.date || todayIso();
    const meals = Food.mealsOn(foodList(), date);
    return `<h3>Nachtragen</h3><p class="muted small">Für alles ohne Foto – auch im Nachhinein. Schreib einfach, was du (noch) gegessen oder getrunken hast. Gehört es zu einer Mahlzeit (Nachschlag, Dessert …), ordnet Claude es selbst zu.</p>
      <label class="field"><span>Was gab es?</span><textarea id="food-text" rows="3" placeholder="z. B. „Hab mir noch einen Nachschlag Nudeln geholt“ oder „um 16 Uhr ein Stück Käsekuchen und ein Latte“"></textarea></label>
      <div class="fields2"><label class="field"><span>Uhrzeit</span><input id="food-time" type="time" value="${date === todayIso() ? nowHHMM() : '12:00'}"></label>
      <label class="field"><span>Gehört zu</span><select id="food-to"><option value="auto">Claude entscheidet</option>${meals.map((m) => `<option value="${m.id}">${esc(m.time)} ${esc(m.title)}</option>`).join('')}<option value="neu">Neue Mahlzeit</option></select></label></div>
      <button class="btn" data-act="food-text-go" data-date="${date}">Eintragen</button>`;
  }
  if (sh.type === 'recipe-ask') {
    return `<h3>Rezept-Ideen</h3><p class="muted small">Passend zu deinen Zielen und zu dem, was dir heute noch fehlt. Optional: ein Wunsch.</p>
      <label class="field"><span>Wunsch (optional)</span><textarea id="recipe-wish" rows="2" placeholder="z. B. schnell, max. 20 Minuten · vegetarisch · Meal Prep für 3 Tage · was mit Lachs"></textarea></label>
      <button class="btn" data-act="recipe-go">Vorschläge holen</button>`;
  }
  if (sh.type === 'recipes') return recipesSheet();
  if (sh.type === 'meal') {
    const m = findMeal(sh.id);
    if (!m) return '<p class="muted">Diese Mahlzeit gibt es nicht mehr.</p>';
    wantThumbs([m]);
    const t = Food.mealTotals(m);
    const fix = state.foodFix?.id === m.id ? state.foodFix : null;
    const photo = m.photo && state.thumbs[m.id] ? `<img class="fd-photo" src="${thumbSrc(state.thumbs[m.id])}" alt="">` : '';
    const conf = { hoch: 'sicher erkannt', mittel: 'gut geschätzt', niedrig: 'grob geschätzt' }[m.conf];
    const items = m.items
      .map(
        (x, k) => `<div class="fd-item"><div class="fd-in"><b>${x.add ? '+ ' : ''}${esc(x.name)}</b><small>${esc(x.menge || '')} · ${int(x.kcal)} kcal · E ${Math.round(x.p)} · KH ${Math.round(x.c)} · F ${Math.round(x.f)}</small><small class="fd-src ${x.src || 'tabelle'}">${esc(Food.SOURCES[x.src] || Food.SOURCES.tabelle)}</small></div>
        <label class="fd-g"><input type="number" inputmode="decimal" min="0" step="5" value="${Math.round(x.g)}" data-food-g="${k}" data-id="${m.id}"><span>g</span></label>
        <button class="iconbtn small" data-act="food-item-del" data-id="${m.id}" data-idx="${k}" aria-label="Entfernen">${I.trash}</button></div>`,
      )
      .join('');
    const fav = Food.isFav(foodList(), m);
    const star = Food.isWater(m) ? '' : `<button class="iconbtn fd-fav${fav ? ' on' : ''}" data-act="meal-fav" data-id="${m.id}" aria-pressed="${fav}" aria-label="${fav ? 'Favorit entfernen' : 'Als Favorit merken'}">${I.star}</button>`;
    return `${photo}<div class="fd-titlerow"><input class="fd-title" data-food-title="${m.id}" value="${esc(m.title)}" aria-label="Name der Mahlzeit">${star}</div>
      <div class="fd-meta"><select data-food-type="${m.id}">${Object.entries(Food.MEAL_TYPES).map(([k, l]) => `<option value="${k}" ${k === m.type ? 'selected' : ''}>${l}</option>`).join('')}</select>
        <input type="time" data-food-time="${m.id}" value="${esc(m.time)}"><span class="muted small">${esc(conf || '')}</span></div>
      <div class="grid" style="margin-top:10px">${tile('Kalorien', int(t.kcal), 'kcal')}${tile('Eiweiß', Math.round(t.p), 'g')}${tile('Kohlenhydrate', Math.round(t.c), 'g')}${tile('Fett', Math.round(t.f), 'g')}${tile('Ballaststoffe', de1(t.fib), 'g')}${tile('Zucker', Math.round(t.sug), 'g')}</div>
      ${m.fazit || m.tipp ? `<div class="rp-focus" style="margin-top:12px"><span>Fazit</span>${esc(m.fazit)}${m.tipp ? `<br><b>Tipp:</b> ${esc(m.tipp)}` : ''}</div>` : ''}
      ${m.ask ? `<div class="fd-ask"><b>Rückfrage:</b> ${esc(m.ask)}${m.askOpts?.length ? `<div class="fd-answers">${m.askOpts.map((a) => `<button class="qchip" data-act="food-answer" data-id="${m.id}" data-a="${esc(a)}" ${fix?.busy ? 'disabled' : ''}>${esc(a)}</button>`).join('')}</div>` : ''}</div>` : ''}
      <h3 class="subhead">Lebensmittel</h3><p class="cardsub">Menge ändern rechnet alles neu</p>${items || '<p class="muted small">Nichts erkannt.</p>'}
      <label class="field" style="margin-top:12px"><span>${m.ask ? (m.askOpts?.length ? 'Andere Antwort oder Korrektur' : 'Antwort oder Korrektur') : 'Stimmt etwas nicht?'}</span><textarea id="food-fix" rows="2" placeholder="z. B. „nur die Hälfte gegessen“, „Vollkornnudeln“, „dazu ein Glas Cola“"></textarea></label>
      ${fix?.error ? `<p class="error">${esc(fix.error)}</p>` : ''}
      <button class="btn ghost fd-refix" data-act="food-fix" data-id="${m.id}" ${fix?.busy ? 'disabled' : fix?.error ? '' : 'hidden'}>${fix?.busy ? '<span class="spinner small"></span> Rechne neu …' : 'Neu berechnen'}</button>
      <button class="btn" data-act="sheet-close" style="margin-top:8px">Fertig</button>
      <button class="linkbtn danger fd-del" data-act="food-del" data-id="${m.id}">Mahlzeit löschen</button>
      <p class="note">${Food.isWater(m) ? 'Mit den Wasser-Knöpfen eingetragen – ohne Claude. Bleibt nur auf diesem iPhone.' : `Werte von Claude geschätzt${m.model ? ` (${esc(Coach.MODELS[m.model]?.label || m.model)})` : ''}. Foto bleibt nur auf diesem iPhone.`}</p>`;
  }
  return '';
}

/** Demo: ein paar Beispiel-Mahlzeiten für heute und gestern. */
function demoFood() {
  const mk = (date, time, mahlzeit, titel, list, fazit, tipp) =>
    Food.mealFromAnalysis(
      {
        titel,
        mahlzeit,
        lebensmittel: list.map(([name, menge, gramm, kcal, eiweiss, kohlenhydrate, fett, ballaststoffe, zucker, obst_gemuese_gramm = 0, getraenk_ml = 0, koffein_mg = 0]) => ({ name, menge, gramm, kcal, eiweiss, kohlenhydrate, fett, ballaststoffe, zucker, gesaettigte_fette: fett * 0.3, salz: 0.4, alkohol: 0, koffein_mg, obst_gemuese_gramm, getraenk_ml, verarbeitung: 'frisch' })),
        mikro: { vitamin_c_mg: 25, vitamin_d_ug: 1, vitamin_b12_ug: 0.8, folat_ug: 70, eisen_mg: 2.5, zink_mg: 2.5, magnesium_mg: 90, calcium_mg: 220, kalium_mg: 700, omega3_g: 0.05 },
        sicherheit: 'hoch',
        rueckfrage: '',
        fazit,
        tipp,
      },
      { id: `demo-${date}-${time}`, date, time },
    );
  const today = todayIso();
  const y = E.addDays(today, -1);
  const oats = [['Haferflocken', '60 g', 60, 222, 8, 35, 4, 6, 1], ['Skyr', '200 g', 200, 126, 22, 8, 0.4, 0, 8], ['Heidelbeeren', '1 Handvoll', 100, 42, 0.6, 7.4, 0.6, 4.9, 7.4, 100]];
  const bowl = [['Hähnchenbrust', '150 g', 150, 165, 35, 0, 2, 0, 0], ['Basmatireis (gekocht)', '200 g', 200, 260, 5, 57, 0.6, 1, 0], ['Brokkoli & Paprika', '200 g', 200, 62, 5, 9, 0.8, 5, 5, 200], ['Olivenöl', '1 EL', 10, 88, 0, 0, 10, 0, 0]];
  // Zwei Tage mehr: zeigen „Häufig“ (gleiches Frühstück) und „Deine Lücken diese Woche“
  const older = [2, 3].flatMap((k) => {
    const d = E.addDays(today, -k);
    return [
      mk(d, '07:35', 'fruehstueck', 'Haferflocken mit Skyr und Beeren', oats, 'Ballaststoffe und Eiweiß – starker Start.', ''),
      mk(d, '12:30', 'mittagessen', k === 3 ? 'Hähnchen-Reis-Bowl mit Gemüse' : 'Vollkornnudeln mit Tomatensoße', k === 3 ? bowl : [['Vollkornnudeln (gekocht)', '250 g', 250, 350, 13, 65, 2.5, 10, 2], ['Tomatensoße', '150 g', 150, 75, 2, 10, 3, 2, 8, 150], ['Parmesan', '15 g', 15, 60, 5, 0, 4, 0, 0]], 'Satt machend, viele Ballaststoffe.', ''),
      mk(d, '19:00', 'abendessen', 'Linsensuppe mit Brot', [['Linsensuppe', '400 g', 400, 360, 22, 48, 8, 14, 4, 120], ['Vollkornbrot', '1 Scheibe', 50, 110, 4, 19, 1, 3.5, 1.5]], 'Pflanzliches Eiweiß und Ballaststoffe.', ''),
    ];
  });
  return [
    ...older,
    mk(y, '07:40', 'fruehstueck', 'Haferflocken mit Skyr und Beeren', oats, 'Ballaststoffe und Eiweiß – starker Start.', 'Mittags noch eine Portion Gemüse.'),
    mk(y, '12:45', 'mittagessen', 'Hähnchen-Reis-Bowl mit Gemüse', bowl, 'Ausgewogen, viel Eiweiß.', 'Abends reicht eine leichte Mahlzeit.'),
    mk(y, '19:30', 'abendessen', 'Lachs mit Kartoffeln und Spinat', [['Lachsfilet', '150 g', 150, 300, 30, 0, 20, 0, 0], ['Kartoffeln', '250 g', 250, 180, 5, 38, 0.3, 4, 1], ['Blattspinat', '150 g', 150, 35, 4, 2, 0.6, 3.5, 0.6, 150]], 'Omega-3 und Kalium – gut für die Nacht.', 'Perfektes Abendessen vor dem Schlafen.'),
    mk(today, '07:30', 'fruehstueck', 'Vollkornbrot mit Ei und Avocado', [['Vollkornbrot', '2 Scheiben', 100, 220, 8, 38, 2, 7, 3], ['Eier', '2 Stück', 120, 170, 14, 1, 12, 0, 0.5], ['Avocado', '½ Stück', 70, 112, 1.4, 1, 10, 4.7, 0.3, 70]], 'Gute Fette, Eiweiß und Ballaststoffe.', 'Mittags Gemüse einplanen.'),
    mk(today, '08:00', 'getraenk', 'Cappuccino', [['Cappuccino mit Vollmilch', '1 Tasse', 200, 90, 5, 7, 4.5, 0, 7, 0, 200, 80]], 'Koffein am Morgen – passt.', 'Letzten Kaffee bis zum frühen Nachmittag.'),
  ];
}

/** Gesundheits-Check (Blatt aus den Körperwerten): 7 Tage gegen deine 2 Monate davor. */
function healthTrendsBody(m, i) {
  const h = E.healthTrends(m, i, profile());
  if (!h.items.length) return '';
  const col = { good: 'var(--green)', ok: 'var(--muted)', watch: 'var(--yellow)' };
  const word = { good: 'gut', ok: 'normal', watch: 'auffällig' };
  const fmt = (x) => `${x.value >= 1000 ? int(x.value) : String(x.value).replace('.', ',')}${x.unit ? `\u00a0${x.unit}` : ''}`;
  const delta = (x) => (x.delta == null ? (x.key === 'im' ? 'Ziel 150' : '') : `${x.delta > 0 ? '+' : x.delta < 0 ? '−' : '±'}${String(Math.abs(x.delta)).replace('.', ',')} vs. ${String(x.base).replace('.', ',')}`);
  const rows = h.items.map((x) => `<div class="trow"><span class="tl">${x.label}</span><span class="tv">${fmt(x)}</span><span class="td muted">${delta(x)}</span><span class="ts" style="color:${col[x.status]}">${word[x.status]}</span></div>`).join('');
  const lv = { arzt: ['var(--red)', 'Arzt'], beobachten: ['var(--yellow)', 'Beobachten'], info: ['var(--muted)', 'Info'] };
  const flags = h.flags.map((f) => `<div class="rp-note"><i style="background:${lv[f.level][0]}"></i><div><b>${f.title}</b> ${esc(f.text)}</div></div>`).join('');
  const head = h.verdict === 'gut' ? `<div class="okline"><span class="dt-ic" style="color:var(--green)">${I.check}</span>Keine auffälligen Trends – deine Werte sind stabil.</div>` : `<div class="rp-notes" style="margin-bottom:10px">${flags}</div>`;
  return `${head}<div class="trows">${rows}</div><p class="note">Letzte 7 Tage im Vergleich zu deinen eigenen Werten der ${h.ready ? '2 Monate' : 'Tage'} davor. Keine Diagnose.</p>`;
}

function driversLine(d) {
  const dr = E.recoveryDrivers(d);
  if (!dr.length) return '';
  // Pfeil = Richtung des Werts, Farbe = Bewertung
  const arrow = { up: '▲', down: '▼', flat: '•' };
  const chip = (x) => `<span class="dchip ${x.neutral ? '' : x.good ? 'good' : 'bad'}"><i>${arrow[x.dir] || '•'}</i>${esc(x.label)}</span>`;
  return `<div class="drivers">${dr.map(chip).join('')}</div>`;
}

const note = (text) => (text ? `<p class="note">${U.nbspUnits(text)}</p>` : '');
const trendWord = (t, upGood = true) => {
  if (!t) return '';
  if (t.dir === 'flat') return 'stabil';
  const good = (t.dir === 'up') === upGood;
  return `<span class="${good ? 'up' : 'down'}">${t.dir === 'up' ? 'steigend' : 'fallend'}</span>`;
};

function dayCard(d, { sleep = true } = {}) {
  const rows = [];
  const clock = (min) => clockDE(((min % 1440) + 1440) % 1440);
  if (sleep && d.sleep && isNum(d.sleep.bed) && isNum(d.sleep.wake)) {
    rows.push(pillRow('sleep', I.sleep, E.fmtDur(d.sleepMin), 'Schlaf', clock(d.sleep.wake), clock(d.sleep.bed), 'data-tab="schlaf"'));
  }
  for (const a of d.acts) {
    const start = E.parseClock(a.start);
    const end = start != null && a.dur ? clock(start + a.dur / 60) : '';
    const title = Sp.activityTitle(a);
    const label = Sp.sportLabel(a);
    const sub = [title !== label ? label : '', ...Sp.sportMeta(a)].filter(Boolean).join(' · ');
    rows.push(pillRow('strain', actIcon(a), de1(a.strain), `${esc(title)}${sub ? `<small>${esc(sub)}</small>` : ''}`, end, a.start || '', `data-act="act" data-idx="${d.acts.indexOf(a)}"`));
  }
  if (d.pad) rows.push(pillRow('pad', I.walk, int(d.pad.total), 'Walking-Pad', d.pad.units.length ? clock(d.pad.units[d.pad.units.length - 1][1]) : '', d.pad.units.length ? clock(d.pad.units[0][0]) : '', 'data-info="pad"'));
  if (!rows.length) return '';
  return `<section class="card acts" data-card="acts"><h2>Aktivitäten</h2>${rows.join('')}</section>`;
}

function pillRow(kind, icon, value, name, top, bottom, attr) {
  return `<button class="prow" ${attr}><span class="pill ${kind}">${icon}<b>${value}</b></span><span class="pname">${name}</span><span class="ptimes"><span>${top}</span><span>${bottom}</span></span></button>`;
}

/** Walking-Pad-Einheiten (von PitPat über Apple Health). */
function padRow(p) {
  const times = p.units.map(([s, e]) => `${E.fmtClock(s)}–${E.fmtClock(e)}`).join(', ');
  const meta = [times, p.minutes ? `${p.minutes} Min.` : ''].filter(Boolean).join(' · ');
  const counted = p.total - p.added;
  const sub = counted > 50 ? `Uhr hatte ${int(counted)} davon schon gezählt` : 'Uhr hatte davon nichts gezählt';
  return `<div class="act tap" data-info="pad" role="button"><div class="ic" style="color:var(--strain)">${I.walk}</div>
    <div class="body"><div class="name">Walking-Pad</div><div class="meta">${esc(meta)}</div><div class="meta">${sub}</div></div>
    <div class="st">${int(p.total)}<small>Schritte</small></div></div>`;
}

function actRow(a, idx) {
  const title = Sp.activityTitle(a);
  const label = Sp.sportLabel(a);
  const meta = [title !== label ? label : '', a.start, E.fmtDurLong(a.dur / 60), ...Sp.sportMeta(a), a.avgHr ? `Ø ${a.avgHr} bpm` : ''].filter(Boolean).join(' · ');
  return `<div class="act tap" role="button" data-act="act" data-idx="${idx}"><div class="ic" style="color:var(--strain)">${actIcon(a)}</div>
    <div class="body"><div class="name">${esc(title)}</div><div class="meta">${esc(meta)}</div></div>
    <div class="st">${de1(a.strain)}<small>Strain</small></div></div>`;
}

// ------------------------------------------------------------------ Einheit: Rückblick wie bei WHOOP

const ZONE_COLORS = ['var(--z1)', 'var(--z2)', 'var(--z3)', 'var(--z4)', 'var(--z5)'];
const n2 = (v) => (v == null ? '–' : (Math.round(v * 100) / 100).toFixed(2).replace('.', ','));
const ZONE_SRC = {
  curve: 'aus deiner Pulskurve · Zonen nach deinem Ruhe- und Maximalpuls',
  zones: 'aus Garmins Zonenzeiten, auf deine Puls-Zonen umgerechnet',
  avg: 'grob geschätzt aus dem Ø-Puls',
};

/** Blatt einer Einheit: Strain-Ring, Pulskurve, Zonen mit bpm, Vergleich mit früheren Einheiten, Rekorde, Effizienz, Nacht danach. */
function actSheet(d, a, idx) {
  const m = state.model;
  const S = m.settings;
  const title = Sp.activityTitle(a);
  const label = Sp.sportLabel(a);
  const from = E.parseClock(a.start);
  const time = from != null ? `${clockDE(from)}${a.dur ? `–${clockDE(from + a.dur / 60)}` : ''}` : '';
  const rec = safe(() => Sp.workoutRecap(m, a, { split: T.splitNamer(m, splitLabels()), date: d.date }), null);
  const parts = [];

  // Kopf: Strain-Ring, Sportart, Uhrzeit von–bis
  const meta = [a.dur ? E.fmtDurLong(a.dur / 60) : '', a.avgHr ? `Ø ${a.avgHr} bpm` : '', isNum(a.rpe) ? `Anstrengung ${a.rpe}/10` : ''].filter(Boolean).join(' · ');
  parts.push(`<div class="ax-hero">${ring({ value: a.strain, max: 21, color: 'var(--strain)', size: 104, stroke: 9, label: de1(a.strain), sub: 'Strain', labelSize: 30 })}
    <div class="ax-head"><span class="ax-sport">${actIcon(a)}${esc(label)}</span><h3>${esc(title)}</h3>
    <p class="muted small">${esc(longDate(d.date))}${time ? ` · ${time}` : ''}</p>${meta ? `<p class="ax-meta">${meta}</p>` : ''}</div></div>`);
  const odd = sportAsked().includes(String(a.id)) ? null : Sp.suspicious(a);
  if (a.typeGarmin) parts.push(`<p class="small sp-note">Von dir korrigiert – Garmin hatte „${esc(Sp.sportLabel({ type: a.typeGarmin }))}“ gespeichert.</p>`);
  else if (odd) parts.push(`<p class="small sp-note warn">${esc(odd)}</p>`);
  parts.push(`<button class="linkbtn" data-act="sport-pick" data-id="${esc(String(a.id ?? ''))}" data-date="${esc(d.date)}" data-idx="${idx}">Falsche Sportart? Ändern</button>`);

  // Rekorde und Jubiläen
  const chips = rec ? [...rec.records.map((r) => `<span class="ax-chip rec">${I.trophy}<span>${esc(r.label)} · <b>${esc(r.text)}</b></span></span>`), rec.milestone ? `<span class="ax-chip ms">${I.star}<span>${esc(rec.milestone.text)}</span></span>` : ''].filter(Boolean) : [];
  if (chips.length) parts.push(`<div class="ax-chips">${chips.join('')}</div>`);

  // Pulskurve (nur an Detail-Tagen) und Zeit in deinen Puls-Zonen
  const zones = E.hrZones(d.rhrRef, S.maxHr);
  const curve = safe(() => E.actCurve(d, a), null);
  const chart = curve ? safe(() => actHrCurve(curve, zones, ZONE_COLORS, { label: title })) : '';
  if (chart) {
    const seen = zonesIn(curve.pts, zones);
    const below = curve.pts.some(([, v]) => v < zones[0].lo);
    const legend = `${below ? '<span><i style="background:var(--muted);opacity:.5"></i>unter Z1</span>' : ''}${seen.map((k) => `<span><i style="background:${ZONE_COLORS[k]}"></i>Z${zones[k].zone}</span>`).join('')}`;
    parts.push(`<h3 class="subhead">Puls</h3>${chart}${legend ? `<div class="legend">${legend}</div>` : ''}`);
  }
  const az = safe(() => E.actZones(a, d, S), null);
  if (az) {
    const row = (name, span, color, z) => `<div class="zonebar ax-z"><span>${name}${span ? `<small>${span}</small>` : ''}</span><div class="bar"><i style="width:${z.pct}%;background:${color}"></i></div><span class="m">${z.min} Min.<small>${z.pct} %</small></span></div>`;
    const rows = [az.below.min > 0 ? row('unter Z1', '', 'var(--muted)', az.below) : '', ...az.zones.map((z, k) => row(`Z${z.zone}`, `${z.lo}–${z.hi}`, ZONE_COLORS[k], z))].join('');
    parts.push(`<h3 class="subhead">Zeit in Pulszonen</h3><p class="cardsub">${ZONE_SRC[az.src] || ''}</p><div class="ax-zones">${rows}</div>${chart ? '' : '<p class="muted small" style="margin-top:6px">Die Pulskurve gibt es für die letzten 14 Tage.</p>'}`);
  }

  // Vergleich mit den letzten 5 gleichen Einheiten
  const c = rec?.compare;
  if (c) {
    const fmt = (v, r) => (r.digits ? de1(v) : int(v));
    const was = c.n === 1 ? 'vorher' : 'Ø';
    const rows = c.rows.map((r) => `<div class="ax-row"><span>${esc(r.label)}</span><b>${fmt(r.cur, r)}${r.unit ? `<small> ${r.unit}</small>` : ''}</b><span class="muted">${was} ${fmt(r.avg, r)}</span><em>${sign(r.delta, r.digits)}</em></div>`).join('');
    parts.push(`<h3 class="subhead">Im Vergleich</h3><p class="cardsub">${c.n === 1 ? `mit deiner letzten Einheit (${esc(c.one || c.label)})` : `mit dem Schnitt der letzten ${c.n} ${esc(c.label)}`}</p><div class="ax-cmp">${rows}</div>`);
  }

  // Rad: Leistung je Puls und „Watt bei Puls X“ (Regression über 8 Wochen)
  const e = rec?.eff;
  if (e) {
    const cells = [
      `<div class="mcell"><span>Leistung je Puls</span><b>${n2(e.ef)}<small> W/bpm</small></b><em class="muted">${e.efAvg != null ? `Ø ${n2(e.efAvg)}` : 'noch kein Vergleich'}</em></div>`,
      e.wRef != null ? `<div class="mcell"><span>Watt bei Puls ${e.ref}</span><b>${e.wRef}<small> W</small></b><em class="muted">${e.then ? `vor ${e.then.weeks} Wo. ${e.then.wRef} W` : `${e.n} Fahrten, 8 Wochen`}</em></div>` : '',
    ].filter(Boolean);
    const t = e.then;
    const verdict = !t
      ? ''
      : Math.abs(t.dHr) < 2
        ? `<span class="dchip">Bei gleicher Leistung etwa gleicher Puls wie vor ${t.weeks} Wochen</span>`
        : `<span class="dchip ${t.dHr < 0 ? 'good' : 'bad'}"><i>${t.dHr < 0 ? '▼' : '▲'}</i>Bei gleicher Leistung ${Math.abs(t.dHr)} bpm ${t.dHr < 0 ? 'weniger' : 'mehr'} Puls als vor ${t.weeks} Wochen</span>`;
    parts.push(`<h3 class="subhead">Effizienz</h3><p class="cardsub">Leistung je Herzschlag – steigt sie, bist du fitter</p><div class="mgrid ${cells.length > 1 ? 'two' : 'one'}">${cells.join('')}</div>${verdict ? `<div class="drivers ax-verdict">${verdict}</div>` : ''}`);
  }

  // Gym: Sätze und Wiederholungen je Übung gegenüber der letzten gleichen Einheit
  const g = rec?.gym;
  const ex = g ? g.rows : Sp.exercises(a);
  if (ex.length || (g?.prev && g.reps)) {
    const delta = (cur, old, unit) => (cur != null && old != null && cur !== old ? ` <em class="ax-d ${cur > old ? 'up' : 'down'}">${cur > old ? '+' : '−'}${Math.abs(cur - old)}${unit}</em>` : '');
    const vol = (sets, reps) => `${sets ? `${sets} Sätze` : ''}${sets && reps ? ' · ' : ''}${reps ? `${reps} Wdh.` : ''}`;
    const items = ex
      .map((x) => {
        if (x.gone) return `<li class="gone"><span>${esc(x.name)}<small>diesmal nicht erkannt · zuletzt ${vol(x.prevSets, x.prevReps) || '–'}</small></span><b>–</b></li>`;
        const was = g?.prev ? (x.fresh ? 'neu' : x.prevSets != null || x.prevReps != null ? `zuletzt ${vol(x.prevSets, x.prevReps)}` : '') : '';
        return `<li><span>${esc(x.name)}${was ? `<small>${was}</small>` : ''}</span><b>${vol(x.sets, x.reps)}${delta(x.reps, x.prevReps, '')}</b></li>`;
      })
      .join('');
    const sub = g?.prev ? `gegenüber ${g.split ? `deinem letzten ${esc(g.split)}` : 'deiner letzten Einheit'} am ${shortDate(g.prev.date)}` : 'von der Uhr erkannt';
    const total = g?.prev && (g.reps || g.sets) ? `<p class="small ax-total">Insgesamt <b>${vol(g.sets, g.reps)}</b>${delta(g.reps, g.prevReps, '')}<span class="muted"> · zuletzt ${vol(g.prevSets, g.prevReps) || '–'}</span></p>` : '';
    parts.push(`<h3 class="subhead">Übungen</h3><p class="cardsub">${sub}</p>${items ? `<ul class="exlist ax-ex">${items}</ul>` : ''}${total}`);
  }

  // Nacht danach: HRV gegenüber deinem Normal (sonst nach gleichen Einheiten)
  const nt = rec?.night;
  if (nt?.pending) parts.push(`<div class="ax-night">${I.sleep}<span>Wie deine Nacht darauf reagiert, siehst du morgen früh hier.</span></div>`);
  else if (nt) parts.push(`<div class="ax-night">${I.sleep}<span><b>Nacht danach:</b> HRV ${sign(nt.hrv)} ms zu deinem Normal${nt.usual != null ? ` (sonst ${sign(nt.usual)})` : ''}</span></div>`);

  // Alle übrigen Messwerte als kompakte Liste
  const ml = E.muscleLoad(a);
  const facts = [
    ['Max. Puls', a.maxHr ? `${a.maxHr} bpm` : null],
    ...Sp.sportFacts(a).map((f) => [f.k, `${f.v}${f.u ? ` ${f.u}` : ''}`]),
    ['Kalorien', a.kcal != null ? `${int(a.kcal)} kcal` : null],
    ['Muskeln', ml ? `${de1(ml.score)} ${ml.level}` : null],
  ].filter(([, v]) => v);
  if (facts.length) parts.push(`<h3 class="subhead">Werte</h3><dl class="ax-list">${facts.map(([k, v]) => `<div><dt>${esc(k)}</dt><dd>${esc(v)}</dd></div>`).join('')}</dl>`);
  parts.push('<button class="btn ghost" data-act="sheet-close" style="margin-top:16px">Schließen</button>');
  return parts.join('');
}


// ------------------------------------------------------------------ Recovery

function viewRecovery(anim) {
  const m = state.model;
  const i = state.sel;
  const d = m.days[i];
  const isLatest = i === m.days.length - 1;
  const parts = [];
  // Rund um den Ring: Woche und Monat (HRV, Ruhepuls & Co. stehen einmal in den Körperwerten)
  const wk = m.days.slice(Math.max(0, i - 6), i + 1);
  const wkRec = wk.map((x) => x.recovery).filter(isNum);
  const best30 = m.days.slice(Math.max(0, i - 29), i + 1).map((x) => x.recovery).filter(isNum);
  parts.push(safe(() => `<section class="hero" style="--glow:${zoneColor(d.zone)}">
    ${orbRing(ring({ value: d.recovery, max: 100, color: zoneColor(d.zone), size: 200, stroke: 19, label: d.recovery == null ? '–' : `${d.recovery}%`, sub: d.recovery == null ? 'keine Daten' : `Recovery · ${zoneName(d.zone)}`, labelSize: 48, count: d.recovery, suffix: '%', anim, glow: true }), zoneHex(d.zone), 156, [
      { k: 'Ø 7 Tage', v: wkRec.length ? Math.round(E.mean(wkRec)) : null, u: '%' },
      { k: 'Grüne Tage', v: wk.some((x) => x.zone) ? `${wk.filter((x) => x.zone === 'green').length}/${wk.length}` : null },
      { k: 'Infekt-Risiko', v: isNum(d.ill?.p) ? Math.round(d.ill.p * 100) : null, u: '%' },
      { k: 'Bester (30 T.)', v: best30.length ? Math.max(...best30) : null, u: '%' },
    ])}
    <p class="hero-text">${d.recovery == null ? 'Für diesen Tag fehlen die Schlafdaten.' : esc(heroText(d))} ${infoBtn('recovery')}</p>
    ${d.recovery != null ? recoveryCompare(m, i) : ''}
    ${driversLine(d)}
    ${d.recovery != null ? askLink(!isLatest ? `Warum war meine Recovery am ${shortDate(d.date)} so?` : d.zone === 'red' ? 'Warum ist meine Recovery heute so niedrig?' : d.zone === 'green' ? 'Wie nutze ich meine gute Recovery heute?' : 'Was kann ich heute für meine Recovery tun?') : ''}
    ${d.recovery != null && !ls.get(LS.recHint, false) ? `<div class="need-hint"><span>Neu: Puls rechnet Recovery jetzt genauer – deine HRV zählt über mehrere Nächte gefiltert, Krankheitstage verfälschen deinen Normalwert nicht mehr und Schlaf zählt gegen deinen Bedarf. Deine Werte können sich deshalb etwas verschieben.</span><button class="infobtn" data-act="rec-hint" aria-label="Ausblenden">×</button></div>` : ''}
  </section>`));
  parts.push(safe(() => factorsCard(m, i)));
  parts.push(safe(() => illnessCard(m, i)));
  parts.push(safe(() => bodyValuesCard(m, i)));
  parts.push(safe(() => feelRecCard(m, i)));
  parts.push(safe(() => recTiles(m, i)));
  parts.push(safe(() => `<h2 class="section">Verlauf</h2>${rangeSeg()}`));
  parts.push(safe(() => recTrendCard(m, i)));
  parts.push(safe(() => influencesCard(m, 3)));
  parts.push(safe(() => `<section class="card slim">${rowLink(I.trends, 'var(--text)', 'Trends & Wochenbericht', 'Kalender, Einflüsse, lange Verläufe', 'data-tab="trends"')}</section>`));
  return parts.join('');
}

/** Gefühl vs. Recovery (30 Tage): deine Energie am Morgen gegen die gemessene Recovery – erst ab einer Angabe sichtbar. */
function feelRecCard(m, i) {
  const r = Life.feelVsRecovery(m, journal(), i, 30);
  if (!r) return '';
  const cells = r.pairs
    .map((p) => `<span class="fvr-c${p.diff === 0 ? ' ok' : ''}" style="--z:${zoneColor(p.zone)}" title="${esc(shortDate(p.date))}: Energie ${p.energy} von 5 · Recovery ${p.recovery} %">${p.energy}</span>`)
    .join('');
  const few = r.n < 5;
  const lean = r.lean > 0.4
    ? 'Du fühlst dich oft fitter, als deine Recovery zeigt. An roten Tagen trotzdem vorsichtig sein – der Körper zeigt Belastung oft, bevor du sie spürst.'
    : r.lean < -0.4
      ? 'Du fühlst dich oft schlechter, als deine Recovery zeigt. Stress, Stimmung oder Dinge, die die Uhr nicht sieht, können das erklären – hör auch auf dein Gefühl.'
      : 'Dein Gefühl und deine Recovery passen meist zusammen.';
  return card('Gefühl vs. Recovery', `<div class="row between"><div class="bignum">${Math.round(r.rate * 100)}<small> %</small></div><div class="muted small" style="text-align:right">stimmen überein<br>${r.n} Morgen in 30 Tagen</div></div>
    <div class="fvr">${cells}</div>
    ${note(`${few ? `Noch wenige Angaben – ab 5 Morgen wird es aussagekräftig. ` : `${lean} `}Energie 1–2 zählt wie rot, 3 wie gelb, 4–5 wie grün. Die Zahl im Feld ist deine Energie, die Farbe die Recovery.`)}`, 'fvr-card');
}

/** Verlauf auf Recovery: eine Karte, umschaltbar zwischen HRV, Ruhepuls und Recovery. */
function recTrendCard(m, i) {
  const d = m.days[i];
  const { span, raw, labels, every, agg } = trendSpan();
  const k = ['hrv', 'rhr', 'recovery'].includes(state.recChart) ? state.recChart : 'hrv';
  const chips = [['hrv', 'HRV'], ['rhr', 'Ruhepuls'], ['recovery', 'Recovery']]
    .map(([key, label]) => `<button class="qchip ${k === key ? 'on' : ''}" data-act="rec-chart" data-k="${key}" aria-pressed="${k === key}">${label}</button>`)
    .join('');
  let body = '';
  if (k === 'hrv') {
    // Linie = gefiltertes HRV-Niveau – dasselbe, das der HRV-Status gegen den Normalbereich prüft
    const hs = d.hrvStatus;
    const hrvNote = hs?.state && d.hrvNormal
      ? `HRV-Niveau ${Math.round(hs.level)} ms – ${hs.state === 'low' ? '<span class="down">unter</span>' : hs.state === 'high' ? '<span class="up">über</span>' : 'in'} deinem Normalbereich (${Math.round(d.hrvNormal[0])}–${Math.round(d.hrvNormal[1])}). Trend: ${trendWord(E.trend(raw.map((x) => x.hrv))) || '–'}. Höher ist besser.`
      : 'Höher ist besser. Der Normalbereich erscheint nach 3 Wochen Daten.';
    body = `${lazyChart(() => lines({
      series: [
        { values: span.map((x) => x.hrv), color: 'var(--c-hr)', width: 1.2, opacity: 0.5, dots: denseRange() },
        { values: span.map((x) => x.hrvStatus?.level ?? null), color: 'var(--c-hr)', width: 2.5 },
      ],
      band: { lo: span.map((x) => x.hrvNormal?.[0] ?? null), hi: span.map((x) => x.hrvNormal?.[1] ?? null) },
      labels,
      every,
      unit: 'ms',
    }))}<div class="legend"><span>● ${pointName(agg)}</span><span>— Niveau (gefiltert)</span><span><i style="background:var(--band)"></i>dein Normalbereich</span></div>${note(hrvNote)}`;
  } else if (k === 'rhr') {
    const rhrs = raw.map((x) => x.rhr).filter(isNum);
    // Wochen- und Monatsmittel: eine Linie (der 3-Tage-Schnitt glättet dort nichts mehr)
    const series = agg ? [{ values: span.map((x) => x.rhr), color: 'var(--c-hr)', width: 2.5 }] : [{ values: span.map((x) => x.rhr), color: 'var(--c-hr)', width: 1.2, opacity: 0.55, dots: denseRange() }, { values: span.map((x) => x.rhr3), color: 'var(--c-hr)', width: 2.5 }];
    body = `${lazyChart(() => lines({ series, labels, every, unit: 'bpm' }))}
      <div class="legend">${agg ? `<span>— ${pointName(agg)}</span>` : '<span>● Nacht</span><span>— 3-Tage-Schnitt</span>'}</div>
      ${rhrs.length ? note(`Schnitt ${de1(E.mean(rhrs))} bpm · niedrigster ${Math.min(...rhrs)}, höchster ${Math.max(...rhrs)}. Trend: ${trendWord(E.trend(raw.map((x) => x.rhr)), false) || '–'}. Niedriger ist besser – ein Anstieg um 3+ bpm deutet auf Stress, Alkohol oder einen Infekt.`) : ''}`;
  } else {
    const recs = raw.map((x) => x.recovery).filter(isNum);
    body = `${lazyChart(() => bars({ values: span.map((x) => ({ v: x.recovery, color: zoneColor(x.zone) })), labels, every, max: 100, refs: [{ v: 67, color: 'var(--grid)', dash: true }, { v: 34, color: 'var(--grid)', dash: true }] }), 130)}
      ${recs.length ? note(`Ø ${Math.round(E.mean(recs))} %${agg ? ` · Säule = ${pointName(agg)}` : ''} · <span class="up">${raw.filter((x) => x.zone === 'green').length} grün</span>, <span style="color:var(--yellow)">${raw.filter((x) => x.zone === 'yellow').length} gelb</span>, <span class="down">${raw.filter((x) => x.zone === 'red').length} rot</span>${agg ? ' Tage' : ''}`) : ''}`;
  }
  return `<section class="card rectrend" aria-label="Verlauf ${k === 'hrv' ? 'HRV' : k === 'rhr' ? 'Ruhepuls' : 'Recovery'}"><div class="qchips rt-chips" role="group">${chips}${k === 'hrv' ? infoBtn('hrv') : ''}</div>${body}</section>`;
}

/** Kacheln als Einstieg in Puls-Alter und Stress (Details im Blatt). */
function recTiles(m, i) {
  const d = m.days[i];
  const out = [];
  if (i === m.days.length - 1) {
    const a = safe(() => E.healthAge(m, undefined, profile()), null);
    if (a) out.push(`<button class="tile tap" data-act="sheet-age"><div class="k">Puls-Alter</div><div class="v ${a.diff <= 0 ? 'up' : 'down'}">${de1(a.pulsAge)}</div><div class="s">${de1(Math.abs(a.diff))} J. ${a.diff <= 0 ? 'jünger' : 'älter'}</div><span class="chev">${I.chevron}</span></button>`);
  }
  const s = E.stressSummary(d);
  if (s.series?.length || s.minutes || s.avg != null) {
    // heute der letzte Messwert (wie im Blatt), an älteren Tagen der Tagesschnitt
    const now = d.date === todayIso() || !isNum(s.avg) ? E.stressNow(d) : null;
    const v = now?.value ?? (isNum(s.avg) ? Math.round(s.avg) : null);
    const lvl = isNum(v) ? E.stressLevel(v) : '';
    const sub = lvl ? `${lvl} · ${now ? 'zuletzt' : 'Ø Tag'}` : 'Tagesverlauf';
    out.push(`<button class="tile tap" data-act="sheet-stress"><div class="k">Stress</div><div class="v">${v ?? '–'}</div><div class="s">${esc(sub)}</div><span class="chev">${I.chevron}</span></button>`);
  }
  return out.length ? `<div class="grid two rec-tiles">${out.join('')}</div>` : '';
}

/** Satz unter dem Ring – passend zur Coach-Empfehlung (ein Alarmsystem: Infekt-Modell plus Last). */
function heroText(d) {
  const level = d.ill?.level ?? 0;
  if (d.alarm) return level >= 3 ? 'Deutliche Infekt-Zeichen in der Nacht – heute ist Ruhe das beste Training.' : 'Infekt-Zeichen und hohe Last zusammen – heute ist Ruhe das beste Training.';
  if (level >= 2) return 'Infekt-Zeichen erhöht – heute nur locker bewegen.';
  return ZONE_TEXT[d.zone];
}

function recoveryCompare(m, i) {
  const d = m.days[i];
  const ch = E.recoveryChange(m, i);
  const last30 = m.days.slice(Math.max(0, i - 29), i + 1).map((x) => x.recovery).filter(isNum);
  const avg = last30.length ? Math.round(E.mean(last30)) : null;
  const rank = last30.length >= 7 ? last30.filter((v) => v < d.recovery).length / last30.length : null;
  const bits = [
    isNum(d.recUnc) ? `${d.recovery} % ± ${d.recUnc}` : '',
    ch ? (ch.same ? `unverändert seit gestern (${m.days[i - 1].recovery} %)` : ch.text) : '',
    avg != null ? `Ø 30 Tage ${avg} %` : '',
    rank != null ? (rank >= 0.8 ? 'einer deiner besten Tage' : rank <= 0.2 ? 'einer deiner schwächeren Tage' : '') : '',
  ].filter(Boolean);
  return bits.length ? `<p class="hero-sub">${bits.join(' · ')}</p>` : '';
}

function factorsCard(m, i) {
  const d = m.days[i];
  if (!d.comps.length) return '';
  const kalman = d.recMethod === 'kalman';
  const sh = kalman ? E.recoveryShares(m, i) : null;
  const share = (k) => (sh && isNum(sh.shares[k]) ? ` <span class="w">${Math.max(0, Math.round(100 * sh.shares[k]))} %</span>` : '');
  const pts = (x) => {
    if (!isNum(x)) return '';
    const r = Math.round(x);
    return ` · <span class="${r > 0 ? 'up' : r < 0 ? 'down' : 'muted'}">${r > 0 ? '+' : r < 0 ? '−' : '±'}${Math.abs(r)} ${Math.abs(r) === 1 ? 'Punkt' : 'Punkte'}</span>`;
  };
  const rows = d.comps
    .map((c) => {
      if (c.key === 'hrv') {
        const lvl = kalman && isNum(c.level) ? c.level : c.value;
        const delta = 100 * (lvl / c.ref - 1);
        const hrvTone = U.changeTone(lvl, c.ref, true);
        const cmp = kalman && isNum(c.level)
          ? `Niveau ${Math.round(c.level)} ms · normal ${Math.round(c.ref)} ms · <span class="${hrvTone}">${sign(delta)} %</span>${pts(c.pts)}${d.hrvAcute ? ' · <span class="down">heute deutlich unter deinem Verlauf</span>' : ''}`
          : `normal ${Math.round(c.ref)} ms · <span class="${hrvTone}">${sign(delta)} %</span>${pts(c.pts)}`;
        return factor(`HRV${share('hrv')}`, `${Math.round(c.value)} ms`, cmp, c.score, 'hrv');
      }
      if (c.key === 'rhr') {
        const delta = c.value - c.ref;
        return factor(`Ruhepuls${share('rhr')}`, `${Math.round(c.value)} bpm`, `normal ${de1(c.ref)} bpm · <span class="${U.changeTone(c.value, c.ref, false)}">${sign(delta, 1)}</span>${pts(c.pts)}`, c.score);
      }
      if (c.key === 'calm') {
        // Erholungs-Index: wann der Puls zur Ruhe kam (Anteil der Nacht) gegen deine letzten Nächte
        const diff = Math.round(100 * (c.value - c.ref));
        return factor(`Puls-Tief${share('calm')}`, c.clock != null ? clockDE(c.clock) : `${Math.round(100 * c.value)} %`, `nach ${Math.round(100 * c.value)} % der Nacht · sonst ${Math.round(100 * c.ref)} %${Math.abs(diff) >= 5 ? ` · <span class="${diff > 0 ? 'down' : 'up'}">${diff > 0 ? 'später' : 'früher'}</span>` : ''}${pts(c.pts)}`, c.score, 'nighthr');
      }
      return factor(`Schlaf${share('sleep')}`, `${Math.round(d.perf)} %`, `${E.fmtDur(c.value)} von ${E.fmtDur(c.ref)} Std. Bedarf${pts(c.pts)}`, c.score);
    })
    .join('');
  const hrvLearning = d.hrv != null && !d.comps.some((c) => c.key === 'hrv')
    ? factor('HRV', `${Math.round(d.hrv)} ms`, `lernt noch – zählt ab ${E.RECOVERY.minNights} Nächten (bisher ${d.base.hrvDays})`, null, 'hrv')
    : '';
  const pens = d.penalties
    .map((p) => (p.key === 'resp' ? factor(`Atemfrequenz${share('vitals')}`, `${de1(d.resp)} /Min.`, `<span class="down">${sign(p.delta, 1)} über normal · −${Math.round(p.points)} Punkte</span>`, null) : factor(`Hauttemperatur${share('vitals')}`, `${sign(p.delta, 1)} °C`, `<span class="down">erhöht · −${Math.round(p.points)} Punkte</span>`, null)))
    .join('');
  const neutral = Math.round(E.recNeutral());
  const foot = kalman
    ? `Punkte = Abstand zu einem ganz normalen Tag (${neutral} %).${sh ? ` Die Prozente zeigen, wie viel jeder Wert in den letzten ${sh.n} Tagen ohne Infekt zu deinen Recovery-Schwankungen beigetragen hat.` : ''}${isNum(d.recUnc) ? ` Genauigkeit heute ± ${d.recUnc} Punkte.` : ''}`
    : `${d.base.hrvDays < E.RECOVERY.calibNights ? `Lernt noch: ${d.base.hrvDays} von ${E.RECOVERY.calibNights} Nächten` : 'Für den HRV-Filter fehlen noch Nächte direkt hintereinander'} – bis dahin rechnet Puls einfacher (HRV 50 %, Ruhepuls 20 %, Schlaf 30 %, nur diese Nacht).${isNum(d.recUnc) ? ` Genauigkeit heute ± ${d.recUnc} Punkte.` : ''}`;
  return card('Woraus sie sich ergibt', `${hrvLearning}${rows}${pens}<p class="muted small" style="margin-top:8px">${foot}</p>`);
}

function factor(name, val, cmp, score, info = '') {
  return `<div class="factor"><div class="name">${name}${info ? infoBtn(info) : ''}</div><div class="val">${val}</div><div class="cmp">${cmp}</div>
    ${score == null ? '' : `<div class="meter"><i style="width:${Math.round(score)}%;background:${scoreColor(score)}"></i></div>`}</div>`;
}

/** Körperwerte (Körper-Check + Gesundheits-Check in einer Karte): je Wert 7 Nächte im eigenen Band, bei Ausreißern die passenden Einträge vom Vortag. */
function bodyValuesCard(m, i) {
  const bv = E.bodyValues(m, i, { journal: journal() });
  if (!bv.items.length) return '';
  const isLatest = i === m.days.length - 1;
  const ht = safe(() => E.healthTrends(m, i, profile()), null);
  const flags = ht?.flags || [];
  const ok = bv.outside === 0;
  const cause = E.causeText(bv.today.causes, { today: isLatest });
  // Ohne Messwerte dieser Nacht (Uhr nicht getragen) oder solange Puls noch lernt: kein „Alles normal“
  const missing = bv.items.every((x) => x.status === 'none');
  const learning = !missing && !bv.measured;
  const tone = missing || learning ? 'na' : ok ? 'ok' : 'bad';
  const title = missing ? 'Für diese Nacht fehlen Messwerte' : learning ? 'Puls lernt noch deine Normalwerte' : ok ? 'Alles im Normalbereich' : `${bv.outside} ${bv.outside === 1 ? 'Wert' : 'Werte'} auffällig`;
  const head = `<div class="bc-head ${tone}"><span class="ic">${missing ? I.watch : learning ? I.info : ok ? I.check : I.alert}</span><div><b>${title}</b>${cause ? `<span class="bc-cause">${esc(cause[0].toUpperCase() + cause.slice(1))}</span>` : ''}</div></div>`;
  const lv = { arzt: 'var(--red)', beobachten: 'var(--yellow)', info: 'var(--muted)' };
  const flagHtml = flags.length ? `<div class="rp-notes bv-flags">${flags.map((f) => `<div class="rp-note"><i style="background:${lv[f.level]}"></i><div><b>${f.title}</b> ${esc(f.text)}</div></div>`).join('')}</div>` : '';
  const rows = bv.items
    .map((x) => {
      const val = x.value == null ? '–' : fmtVital(x);
      const range = x.status === 'na' ? 'lernt noch' : x.lo != null ? `normal ${fmtRange(x)}` : '';
      // Ursachen älterer Ausreißer (die der gewählten Nacht stehen oben im Kopf)
      const notes = x.nights.slice(0, -1).filter((n) => n.bad && n.causes.length).map((n) => `${wdShort(n.date)}: ${E.causeText(n.causes, { today: false })}`);
      const out = x.outliers ? `${x.outliers} von ${x.nights.length} Nächten auffällig` : '';
      return `<div class="bv-row${x.bad ? ' bad' : ''}"><div class="bv-top"><span class="vl">${x.label}</span><span class="vr">${range}</span><b class="vv${x.bad ? ' down' : ''}">${val}</b></div>
        ${x.status === 'na' ? '' : dotStrip({ nights: x.nights, lo: x.lo, hi: x.hi })}
        ${out || notes.length ? `<p class="bv-cause">${[out, ...notes].filter(Boolean).map(esc).join(' · ')}</p>` : ''}</div>`;
    })
    .join('');
  const more = ht?.items?.length ? rowLink(I.trends, flags.length ? (ht.verdict === 'arzt' ? 'var(--red)' : 'var(--yellow)') : 'var(--text)', 'Gesundheits-Check', `7 Tage gegen deine ${ht.ready ? '2 Monate' : 'Tage'} davor${flags.length ? ` · ${flags.length} ${flags.length === 1 ? 'Hinweis' : 'Hinweise'}` : ''}`, 'data-act="sheet-health"') : '';
  return `<section class="card bodyvals"><h2>Körperwerte${infoBtn('body')}</h2>${head}${flagHtml}<div class="bvals">${rows}</div>${more}</section>`;
}
const fmtVital = (x) => (x.delta ? `${sign(x.value, 1)} ${x.unit}` : `${x.digits ? de1(x.value) : Math.round(x.value)} ${x.unit}`);
const fmtRange = (x) => (x.delta ? `${sign(x.lo, 1)} bis ${sign(x.hi, 1)}` : x.digits ? `${de1(x.lo)}–${de1(x.hi)}` : `${Math.round(x.lo)}–${Math.round(x.hi)}`);

/** Stress-Monitor (im Blatt hinter der Stress-Kachel). */
function stressBody(d) {
  const m = state.model;
  const s = E.stressSummary(d);
  if (!s.series?.length && !s.minutes && s.avg == null) return '';
  const now = E.stressNow(d);
  const isToday = d.date === todayIso();
  const gauge = now
    ? arcGauge({ value: now.value, max: 100, label: String(now.value), sub: isToday && now.at != null ? `${now.level} · ${clockDE(now.at)}` : `${now.level} · zuletzt` })
    : '';
  let chart = '';
  if (s.series?.length) {
    const slots = (series) => {
      const arr = new Array(144).fill(null);
      for (const [min, v] of series || []) arr[Math.floor(min / 10)] = v;
      return arr;
    };
    const labels = new Array(144).fill('').map((_, k) => (k % 36 === 0 ? `${k / 6}:00` : ''));
    chart = `${lines({ series: [{ values: slots(s.series), color: 'var(--awake)', width: 1.8 }], labels, every: 1, fixed: [0, 100], height: 130 })}
      <div class="legend"><span><i style="background:var(--awake)"></i>Stress (von der Uhr aus der HRV gemessen)</span></div>`;
  }
  let split = '';
  if (s.minutes) {
    const total = s.minutes.rest + s.minutes.low + s.minutes.med + s.minutes.high || 1;
    const seg = (v, c) => `<i style="width:${(100 * v) / total}%;background:${c}"></i>`;
    split = `<div class="stressbar">${seg(s.minutes.rest, 'var(--strain)')}${seg(s.minutes.low, '#1ee08e')}${seg(s.minutes.med, 'var(--yellow)')}${seg(s.minutes.high, 'var(--red)')}</div>
      <div class="legend"><span>Ruhe ${E.fmtDur(s.minutes.rest)}</span><span>Niedrig ${E.fmtDur(s.minutes.low)}</span><span>Mittel ${E.fmtDur(s.minutes.med)}</span><span>Hoch ${E.fmtDur(s.minutes.high)}</span></div>`;
  }
  const week = E.stressDays(m, d.i, 7);
  const weekChart = week.some((x) => x.v != null)
    ? `<h3 class="subhead">Letzte 7 Tage</h3>${bars({ values: week.map((x) => ({ v: x.v, color: x.v == null ? 'var(--track)' : x.v >= 50 ? 'var(--red)' : x.v >= 26 ? 'var(--yellow)' : 'var(--green)' })), labels: week.map((x) => wdShort(x.date)), max: 70, height: 96 })}`
    : '';
  const peak = E.stressPeak(s.series);
  const notes = [peak && peak.avg >= 35 ? `Am meisten Stress zwischen ${clockDE(peak.from)} und ${clockDE(peak.to)} Uhr (Ø ${Math.round(peak.avg)}).` : ''].filter(Boolean).join(' ');
  return `<div class="stressmon">${gauge}${chart}${split}${weekChart}${note(notes)}<button class="btn ghost breathe-btn" data-act="breathe">${I.lungs}Atemübung starten</button></div>`;
}

/** Bis zu diesem Tag erklärt das Blatt, warum sich das Puls-Alter mit P20 verschoben haben kann. */
const AGE_NEW_UNTIL = '2027-02-01';

/** Puls-Alter (im Blatt hinter der Kachel). */
function ageBody(m) {
  const p = profile();
  const a = E.healthAge(m, undefined, p);
  if (!a) return '';
  const younger = a.diff <= 0;
  const color = younger ? '#1ee08e' : '#ffb13d';
  const rows = a.items
    .map((x) => {
      const pos = Math.max(4, Math.min(96, 50 - (x.years / 5) * 46));
      return `<div class="agerow2"><div class="ar-top"><span>${x.label}</span><b>${esc(x.value)}</b><em class="${x.years < 0 ? 'up' : x.years > 0 ? 'down' : 'muted'}">${sign(x.years, 1)} J.</em></div><div class="ar-track"><i style="left:${pos}%"></i></div></div>`;
    })
    .join('');
  const worst = a.items.find((x) => x.years > 0.3);
  const pace = E.paceOfAging(m, undefined, { profile: p });
  // Cardio-Fitness zählt nur aus Einheiten geschätzt – fehlt das Gewicht, dazu auffordern
  const fit = a.items.some((x) => x.key === 'vo2') ? null : E.vo2maxEstimate(m, undefined, p, { trend: false });
  const hint = fit?.needWeight ? rowLink(I.heart, 'var(--c-strain)', 'Cardio-Fitness fehlt noch', 'Trag dein Gewicht ein – dann zählt deine Fitness aus den Fahrten mit', 'data-act="profile"') : '';
  const isNew = todayIso() < AGE_NEW_UNTIL ? `<p class="small muted age-new">Neu: Puls rechnet das Puls-Alter jetzt mit den Risiken aus großen Studien und mit deiner Cardio-Fitness. Dein Wert kann sich dadurch verschoben haben – das liegt an der Rechnung, nicht an deinem Körper.</p>` : '';
  return `<div class="agecard"><div class="agehero">
      <div class="ah-side"><b class="${younger ? 'up' : 'down'}">${de1(Math.abs(a.diff))}</b><span>Jahre ${younger ? 'jünger' : 'älter'}</span></div>
      ${orb({ size: 156, color, label: de1(a.pulsAge), sub: 'Puls-Alter' })}
      ${pace ? `<div class="ah-side"><b class="${pace.pace <= 1 ? 'up' : 'down'}">${pace.pace < 0 ? '−' : ''}${de1(Math.abs(pace.pace))}x</b><span>Tempo des Alterns</span></div>` : `<div class="ah-side"><b>${a.age}</b><span>Echtes Alter</span></div>`}
    </div>
    ${pace ? `<p class="ah-note">Echtes Alter ${a.age} · Tempo: ${pace.pace <= 1 ? 'du alterst langsamer als die Zeit' : 'du alterst gerade schneller als die Zeit'} (letzte ${pace.days} Tage)</p>` : ''}
    <div class="ar-legend"><span>älter</span><span>jünger</span></div>
    ${rows}${worst ? `<p class="small" style="margin-top:10px">Größter Hebel: <b>${worst.label}</b> – ${esc(worst.better)}</p>` : ''}${hint}${isNew}</div>`;
}

/** Normstufen-Skala der Cardio-Fitness: Abschnitte nach Perzentil, Marke an deiner Stelle. */
function vo2Scale(pct) {
  const cuts = [...E.VO2_LEVELS.map((x) => x.from), 100];
  const cols = ['var(--red)', 'var(--yellow)', 'var(--muted)', 'var(--green)', 'var(--green)', 'var(--green)'];
  const segs = E.VO2_LEVELS.map((x, k) => `<i style="width:${cuts[k + 1] - cuts[k]}%;background:${cols[k]}"${pct >= cuts[k] && (pct < cuts[k + 1] || k === E.VO2_LEVELS.length - 1) ? ' class="on"' : ''}></i>`).join('');
  return `<div class="vo2scale" role="img" aria-label="Perzentil ${pct} von 100">${segs}<b style="left:${Math.max(1, Math.min(99, pct))}%"></b></div><div class="vo2legend"><span>niedrig</span><span>mittel</span><span>sehr gut</span></div>`;
}
const VO2_TONE = { vlow: 'var(--red)', low: 'var(--yellow)', mid: 'var(--text)', good: 'var(--green)', vgood: 'var(--green)', top: 'var(--green)' };

/** Cardio-Fitness: Puls' eigene VO₂max-Schätzung mit Spanne, Normstufe, Fitness-Alter und Trend. */
function cardioCard(m, i) {
  const f = E.vo2maxEstimate(m, i, profile());
  if (!f) return '';
  if (f.value == null) {
    const sub = f.needWeight
      ? 'Trag dein Gewicht ein – dann schätzt Puls sie aus deinen Fahrten mit Leistungsmesser'
      : `Braucht gleichmäßige Fahrten mit Leistungsmesser, Läufe oder zügige Touren mit GPS (ab 20 Min.)${f.needWaist ? ' – oder deine Taille für eine grobe Schätzung' : ''}`;
    return `<section class="card slim cardio">${rowLink(I.heart, 'var(--c-strain)', 'Cardio-Fitness', sub, 'data-act="profile"')}</section>`;
  }
  const S = m.settings;
  const cell = (k, v, sub, cls = '') => `<div class="mcell"><span>${k}</span><b class="${cls}">${v}</b><em class="muted">${sub}</em></div>`;
  const tr = f.trend;
  const cells = [
    cell('Fitness-Alter', `${f.fitAge}<small> J.</small>`, S.birthYear ? `echt ${S.age}` : 'Alter fehlt', !S.birthYear ? '' : f.fitAge < S.age ? 'up' : f.fitAge > S.age ? 'down' : ''),
    cell('Typisch', de1(f.norm), S.birthYear ? `für ${S.age} J.` : `für ${S.age} J. (angenommen)`),
    tr ? cell('Trend', sign(tr.delta, 1), `${tr.days} Tage`, tr.delta > 0.4 ? 'up' : tr.delta < -0.4 ? 'down' : '') : cell('Spanne', `±${de1(f.sd)}`, 'ml/kg/min'),
  ].join('');
  const src = E.vo2SourceText(f);
  const what = f.parts.some((x) => x.key === 'bike') ? (f.parts.some((x) => x.key === 'run' || x.key === 'walk') ? 'Leistung bzw. Tempo' : 'Leistung') : 'Tempo';
  const hrMax = { user: `deinem Max-Puls (${S.maxHr}, von dir eingetragen)`, measured: `deinem Max-Puls (${S.maxHr}, in deinen Einheiten gemessen)`, formula: `deinem Max-Puls (${S.maxHr}, nur nach Formel – trag ihn unter Einstellungen ein, wenn du ihn kennst, dann wird die Spanne kleiner)` }[f.maxHrSrc];
  const how = f.rough
    ? f.needWeight
      ? `Grobe Schätzung aus ${src}, weil dein Gewicht fehlt – mit Gewicht rechnet Puls sie genauer aus deinen Fahrten mit Leistungsmesser.`
      : `Grobe Schätzung aus ${src}, weil passende Einheiten fehlen. Genauer wird sie mit gleichmäßigen Fahrten mit Leistungsmesser, Läufen oder zügigen Touren mit GPS (ab 20 Min.).`
    : `Aus ${src} der letzten Wochen: Puls gegen ${what}, verlängert bis zu ${hrMax}.`;
  const waist = f.needWeight
    ? rowLink(I.heart, 'var(--c-strain)', 'Gewicht eintragen', 'Dann schätzt Puls sie aus deinen Fahrten mit Leistungsmesser', 'data-act="profile"')
    : f.rough && f.needWaist
      ? rowLink(I.heart, 'var(--c-strain)', 'Taille eintragen', 'Macht die grobe Schätzung genauer', 'data-act="profile"')
      : '';
  return card(
    'Cardio-Fitness',
    `<div class="row between"><div class="bignum">${de1(f.value)} <small class="muted">ml/kg/min</small></div><div style="color:${VO2_TONE[f.level.key]};font-weight:750">${f.level.label}</div></div>
    <p class="cardsub">Spanne ${de1(f.lo)}–${de1(f.hi)} · VO₂max, von Puls geschätzt${f.rough ? ' · <b>grobe Schätzung</b>' : ''}</p>
    ${vo2Scale(f.level.pct)}
    <div class="mgrid" style="margin-top:12px">${cells}</div>
    ${note(`Besser als ${f.level.pct} % der ${S.sex === 'female' ? 'Frauen' : 'Männer'} in deinem Alter. +1 ml/kg/min ≈ ${de1(f.perMl)} Jahre jünger im Puls-Alter. ${how}`)}${waist}
    ${askLink('Wie verbessere ich meine Cardio-Fitness?')}`,
    'cardio',
    'cardio',
  );
}

/**
 * Alle Einflüsse auf die Recovery in einer Liste – aus einem gemeinsamen Modell (Lifestyle/Morgen-Check und Muster aus
 * deinen Daten), bereinigt um Training, Schlafdauer und Wochenende. Belastbare zuerst, dann Tendenzen.
 */
function influenceList(m) {
  const ins = lifeInsights();
  const fmt = (v, d = 0) => {
    const r = d ? Math.round(v * 10) / 10 : Math.round(v);
    return `${r > 0 ? '+' : r < 0 ? '−' : '±'}${Math.abs(r).toString().replace('.', ',')}`;
  };
  // Intervall immer mit Namen der Größe (sonst liest es sich wie das Intervall der Recovery daneben)
  const range = (h) => (Number.isFinite(h.lo) && Number.isFinite(h.hi) ? `${h.label} 90 %: ${fmt(h.lo)} bis ${fmt(h.hi)} %` : '');
  // Kopfzahl = die Größe, die über „belastbar“ entscheidet (HRV der Nacht danach, ohne HRV die Recovery)
  const head = (x) => x.main || { key: 'recovery', label: 'Recovery', value: x.diff, lo: x.lo, hi: x.hi };
  const items = ins.items
    .filter((x) => !x.pending)
    .map((x) => {
      const eff = ['rhr', 'deep']
        .map((k) => x.effects[k] && `${x.effects[k].label} ${fmt(x.effects[k].diff, x.effects[k].digits)}${x.effects[k].unit === '%-Pkt.' ? ' %-Pkt.' : ` ${x.effects[k].unit}`}`)
        .concat(Life.calmText(x.effects.calm))
        .filter(Boolean)
        .join(' · ');
      const need = x.solid ? '' : Life.needText(x);
      const h = head(x);
      const sub = [range(h), h.key === 'hrv' ? `Recovery ${fmt(x.diff)} %` : '', eff, `${x.ny} gegen ${U.plural(x.nn, 'Nacht', 'Nächte')}`, x.solid ? 'belastbar' : `Tendenz${need ? ` – ${need}` : ''}`].filter(Boolean).join(' · ');
      return { key: `l-${x.id}`, label: x.label, diff: h.value, what: h.label, solid: x.solid, ny: x.ny, icon: lifeIcon(x.id), sub };
    });
  const inf = E.computeInfluences(m.days, journal());
  for (const x of inf.ready ? inf.items : []) {
    const h = head(x);
    items.push({ key: `d-${x.id}`, label: x.title, diff: h.value, what: h.label, solid: x.solid, ny: x.na, icon: I.trends, sub: [range(h), h.key === 'hrv' ? `Recovery ${fmt(x.diff)} %` : '', `${x.na} gegen ${x.nb} Tage`, x.solid ? 'belastbar' : 'Tendenz'].filter(Boolean).join(' · ') });
  }
  items.sort((a, b) => Number(b.solid) - Number(a.solid) || Math.abs(b.diff) - Math.abs(a.diff));
  return { items, ins, pending: ins.items.filter((x) => x.pending && x.ny > 0) };
}

/** Eine Einfluss-Karte: auf Recovery die Top 3, in den Trends alles (mit Koffein, Alkohol nach Menge, spätem Essen). */
function influencesCard(m, limit = Infinity) {
  const { items, ins, pending } = influenceList(m);
  const full = limit === Infinity;
  const solidN = items.filter((x) => x.solid).length;
  // Fortschritt bis zur ersten belastbaren Aussage: das Verhalten, dem am wenigsten fehlt
  const next = [...ins.items.filter((x) => !x.solid && x.need && x.need.yes + x.need.no > 0 && x.ny > 0)].sort((a, b) => a.need.yes + a.need.no - (b.need.yes + b.need.no))[0];
  const nextText = next && Life.needText(next) ? `${esc(next.label)}: ${esc(Life.needText(next))}` : '';
  if (!items.length && !full) return `<p class="fx-wait">Was deine Erholung beeinflusst: erscheint nach ein paar Wochen Morgen-Check oder Lifestyle-Log${pending.length ? ` <span>(${pending.length === 1 ? `${U.plural(1, 'Verhalten', 'Verhalten')} sammelt` : `${U.plural(pending.length, 'Verhalten', 'Verhalten')} sammeln`} schon)</span>` : ''}</p>`;
  const max = Math.max(10, ...items.map((x) => Math.abs(x.diff)));
  // auf Recovery nur Name, Balken und Wirkung – die Einzelheiten stehen in den Trends; Tendenzen blasser
  const row = (x) => {
    const w = Math.min(50, (Math.abs(x.diff) / max) * 50);
    return `<div class="li-row${full ? '' : ' compact'}${x.solid ? '' : ' tend'}"><span class="li-ic ${x.diff >= 0 ? 'good' : 'bad'}">${x.icon}</span><div class="li-main"><div class="li-top"><b>${esc(x.label)}</b><em class="${x.solid ? impactTone(x.diff) : 'flat'}">${sign(x.diff)} %<small> ${x.what}${x.solid ? '' : ' · Tendenz'}</small></em></div>
      <div class="li-bar"><i class="${x.diff >= 0 ? 'pos' : 'neg'}" style="width:${w.toFixed(1)}%"></i></div>
      ${full ? `<span class="li-sub">${esc(x.sub)}</span>` : ''}</div></div>`;
  };
  const list = items.slice(0, limit).map(row).join('');
  const more = !full && items.length > limit ? `<button class="linkbtn" data-tab="trends">Alle ${items.length} ansehen</button>` : '';
  const head = `<p class="cardsub">${solidN ? `${solidN} belastbar` : 'Noch nichts belastbar – bisher Tendenzen'} · Wirkung auf die Nacht danach, ${E.ADJUSTED}</p>`;
  let extra = '';
  if (full) {
    const fmt = (v) => `${v > 0 ? '+' : v < 0 ? '−' : '±'}${Math.abs(Math.round(v))}`;
    const c = ins.caffeine;
    const doseText = `Tasse ≈ ${c.dose} mg, Halbwertszeit 5 Std.`;
    const caf = c.cutoff != null
      ? `<div class="li-special"><span class="li-ic bad">${I.coffee}</span><div><b>Letzter Kaffee bis ${Life.hhmm(c.cutoff)}</b><span>Bei dir belastbar – je 50 mg Restkoffein beim Einschlafen: ${[c.per50.recovery != null ? `Recovery ${fmt(c.per50.recovery)} %` : '', c.per50.hrvPct != null ? `HRV ${fmt(c.per50.hrvPct)} %` : ''].filter(Boolean).join(', ') || 'schlechtere Nacht'}. Bis ${Life.hhmm(c.cutoff)} sind beim Einschlafen höchstens 30 mg übrig (${doseText}).</span></div></div>`
      : c.until != null
        ? `<div class="li-special"><span class="li-ic">${I.coffee}</span><div><b>Letzter Kaffee bis ${Life.hhmm(c.until)}</b><span>Dann sind bei deiner üblichen Schlafenszeit (${Life.hhmm(c.bed)}) höchstens 30 mg Koffein übrig – darüber stört es messbar den Tiefschlaf (${doseText}). ${c.status === 'pending' ? `Tippe deinen Kaffee beim Trinken an, dann rechnet Puls dein Restkoffein${c.logged ? ` (bisher ${c.logged} ${c.logged === 1 ? 'Tag' : 'Tage'})` : ''}.` : `Dein eigener Effekt: ${esc(Life.statusText(c))}.`}</span></div></div>`
        : `<div class="li-special"><span class="li-ic">${I.coffee}</span><div><b>Letzter Kaffee: wird gelernt</b><span>Sobald Puls deine Schlafenszeit kennt, rechnet es aus, bis wann Kaffee passt (höchstens 30 mg Restkoffein beim Einschlafen).</span></div></div>`;
    const alc = ins.alcohol.solid ? ins.alcohol.groups.filter((g) => g.recovery != null) : [];
    const alcRow = alc.length ? `<div class="li-special"><span class="li-ic bad">${I.wine}</span><div><b>Alkohol nach Menge</b><span>${alc.map((g) => `${g.drinks === 2 ? 'ab 2 Gläsern' : '1 Glas'}: ${fmt(g.recovery)} % Recovery${g.hrv != null ? `, HRV ${fmt(g.hrv)} ms` : ''}`).join(' · ')}</span></div></div>` : '';
    const meal = ins.meal?.solid ? `<div class="li-special"><span class="li-ic ${ins.meal.recovery >= 0 ? '' : 'bad'}">${I.meal}</span><div><b>Essen kurz vor dem Schlafen</b><span>Weniger als 3 Std. davor: Recovery ${fmt(ins.meal.recovery)} %${ins.meal.rhr != null ? `, Ruhepuls ${String(Math.round(ins.meal.rhr * 10) / 10).replace('.', ',')} bpm` : ''} (${ins.meal.n} gegen ${ins.meal.m} Nächte).</span></div></div>` : '';
    extra = `${caf}${alcRow}${meal}${pending.length ? `<p class="note">Noch zu wenig Daten: ${pending.map((x) => `${esc(x.label)} (${esc(Life.needText(x) || 'sammelt')})`).join(' · ')}</p>` : ''}<p class="note">Ein Modell für alles: jedes Verhalten ${E.ADJUSTED} und gegen die anderen Verhalten gerechnet. Die große Zahl ist die HRV der Nacht danach – sie reagiert direkt, die Recovery glättet über mehrere Nächte. Belastbar = mindestens 5 Tage mit und 5 ohne, 90-%-Intervall der HRV ohne 0, auch nach der Korrektur für viele Vergleiche deutlich (q < 0,1), und die Recovery zeigt in dieselbe Richtung. Sonst Tendenz.</p>`;
  } else if (!solidN && nextText) {
    extra = `<p class="small muted">Bis zur ersten belastbaren Aussage – ${nextText}.</p>`;
  }
  const empty = !items.length ? '<p class="small muted">Sobald du ein Verhalten mindestens 3× mit und 3× ohne geloggt hast, siehst du hier eine Tendenz – belastbar wird es ab 5× mit und 5× ohne.</p>' : '';
  return card('Was deine Erholung beeinflusst', `${items.length ? head : ''}${empty}${list}${more}${extra}`, 'licard', 'life');
}

/** Bewertung eines Einflusses in Recovery-Punkten: unter 3 Punkten grau. */
const impactTone = (diff) => (Math.abs(diff) < 3 ? 'flat' : diff > 0 ? 'up' : 'down');

function impactBar(diff) {
  const w = Math.min(50, Math.abs(diff) * 1.4);
  const col = { up: 'var(--ok)', down: 'var(--bad)', flat: 'var(--flat)' }[impactTone(diff)];
  const style = diff >= 0 ? `left:50%;width:${w}%;background:${col}` : `left:${50 - w}%;width:${w}%;background:${col}`;
  return `<span class="ib"><i style="${style}"></i><u></u></span>`;
}

// ------------------------------------------------------------------ Schlaf

function viewSleep(anim) {
  const m = state.model;
  const i = state.sel;
  const d = m.days[i];
  const s = d.sleep;
  const isLatest = i === m.days.length - 1;
  const parts = [];

  if (s) {
    const sc = d.sleepScore;
    parts.push(safe(() => `<section class="hero" style="--glow:var(--sleep)">
      ${orbRing(ring({ value: d.perf, max: 100, color: 'var(--sleep)', size: 184, stroke: 17, label: `${Math.round(d.perf)}%`, sub: 'Performance', labelSize: 48, count: Math.round(d.perf), suffix: '%', anim, glow: true, extra: sc ? { text: `Score ${sc.value}`, color: sleepScoreColor(sc.value) } : null }), HEX.sleep, 142, [
        { k: 'Effizienz', v: isNum(d.eff) ? Math.round(d.eff * 100) : null, u: '%' },
        { k: 'Tief', v: isNum(d.stages?.deep) ? Math.round(d.stages.deep) : null, u: '%' },
        { k: 'REM', v: isNum(d.stages?.rem) ? Math.round(d.stages.rem) : null, u: '%' },
        { k: 'Erholsam', v: isNum(d.restorative) ? E.fmtDur(d.restorative) : null, u: 'h' }, // restorative ist schon in Minuten
      ])}
      <div class="hero-stats">
        <div><span>${E.fmtDur(d.sleepMin)}</span><small>geschlafen</small></div>
        <div><span>${E.fmtDur(d.need.total)}</span><small>Bedarf</small></div>
        <div><span>${isNum(s.bed) ? clockDE(s.bed) : '–'}</span><small>Beginn</small></div>
        <div><span>${isNum(s.wake) ? clockDE(s.wake) : '–'}</span><small>Ende</small></div>
      </div>${napMinOf(s) ? `<p class="muted small nap-line">+${napMinOf(s)} Min. Nickerchen</p>` : ''}
      ${askLink(!isLatest ? `Wie war meine Nacht zum ${shortDate(d.date)}?` : (d.sleepDebt ?? 0) >= 120 ? 'Wie baue ich meine Schlafschuld ab?' : 'Wie schlafe ich heute Nacht besser?')}</section>`));
  } else {
    const ws = isLatest ? safe(() => E.watchSyncState(state.store, new Date()), null) : null;
    parts.push(safe(() => card('', `<h3>Keine Schlafdaten für diese Nacht</h3><p class="muted small">${ws ? `Uhr zuletzt synchronisiert vor ${esc(ws.ago)}${ws.ago.endsWith('.') ? '' : '.'} ` : ''}Öffne kurz Garmin Connect, damit die Uhr synchronisiert.</p>`)));
  }

  if (s) parts.push(safe(() => sleepScoreCard(d)));
  parts.push(safe(() => isLatest ? tonightCard(E.bedtimePlan(m, i), m.settings) : card('Bedarf in dieser Nacht', needRows(d.need))));
  // Puls & HRV der Nacht über dem Hypnogramm (gleiche Zeitachse); ohne Messwerte bleibt die Karte weg
  if (s) parts.push(safe(() => nightHrCard(d)));
  if (s?.levels?.length) parts.push(safe(() => card('Schlafphasen', hypnogram(s.levels, s.bed, clockDE))));
  if (s) parts.push(safe(() => stagesCard(d)));
  if (s) {
    const t = [];
    if (d.restorative != null) t.push(tile('Erholsam', E.fmtDur(d.restorative), 'Std.', 'Tief + REM'));
    if (d.eff != null) t.push(tile('Effizienz', Math.round(d.eff * 100), '%'));
    if (d.sri != null) t.push(tile('Rhythmus', `<span class="${sriClass(d.sri)}">${d.sri}</span>`, '', `SRI 7 Tage · Ziel ab ${E.SRI_GOAL}`));
    if (d.sleepDebt != null) {
      const extra = E.debtExtra(d.debtRaw); // derselbe Zuschlag wie im Bedarf der nächsten Nacht
      t.push(tile('Schlafschuld', E.fmtDur(d.sleepDebt), 'Std.', extra ? `+${extra} Min. Bedarf` : 'kein Zuschlag'));
    }
    // Schlaf-Score statt der Übergangs-Kachel „Wachphasen“ (die stecken jetzt im Beiträger „Unterbrechungen“)
    if (d.sleepScore) t.push(tile('Schlaf-Score', `<span style="color:${sleepScoreColor(d.sleepScore.value)}">${d.sleepScore.value}</span>`, '', d.sleepScore.label));
    if (s.resp != null) t.push(tile('Atmung', de1(s.resp), '/Min.', isNum(s.respLo) && isNum(s.respHi) ? `${de1(s.respLo)}–${de1(s.respHi)} in der Nacht` : ''));
    parts.push(safe(() => card('Kennzahlen', `<div class="grid">${t.join('')}</div>`)));
  }
  parts.push(safe(() => breathCard(m, i)));
  parts.push(safe(() => chronoCard(m, i)));

  const { span, raw, labels, every, agg } = trendSpan();
  parts.push(safe(() => `<h2 class="section">Verlauf</h2>${rangeSeg()}`));
  parts.push(
    safe(() => card(
      'Schlaf und Bedarf',
      `${lazyChart(() => bars({
        // Serie immer in Schlaf-Farbe; wie gut die Nacht war, zeigt die Deckkraft
        values: span.map((n) => ({ v: n.sleepMin != null ? n.sleepMin / 60 : null, color: n.perf == null ? 'var(--track)' : 'var(--c-sleep)', opacity: n.perf == null || n.perf >= 85 ? null : n.perf >= 70 ? 0.6 : 0.32 })),
        line: span.map((n) => (isNum(n.need?.total) ? n.need.total / 60 : null)),
        labels,
        every,
        min: 0,
        unit: 'Std.',
        fmt: (v) => E.fmtDur(v * 60),
      }), 130)}<div class="legend"><span><i style="background:var(--c-sleep)"></i>≥ 85 %</span><span><i style="background:var(--c-sleep);opacity:.6"></i>70–84 %</span><span><i style="background:var(--c-sleep);opacity:.32"></i>&lt; 70 %</span><span>— Bedarf</span>${agg ? `<span>Säule = ${pointName(agg)}</span>` : ''}</div>${sleepNote(raw)}`,
    )),
  );
  parts.push(safe(() => sleepScoreTrend(span, labels, every, raw)));
  // Schlafenszeiten im gewählten Zeitraum (ab 6 Monaten als Wochen- bzw. Monatsmittel)
  const beds = raw.map((n) => n.sleep?.bed).filter(isNum);
  const wakes = raw.map((n) => n.sleep?.wake).filter(isNum);
  const sri14 = d.sri14 != null ? ` Regelmäßigkeit (SRI, 14 Tage): <span class="${sriClass(d.sri14)}">${d.sri14}</span> – Ziel ab ${E.SRI_GOAL}.` : '';
  parts.push(safe(() => card('Schlafenszeiten', `${lazyChart(() => sleepWindows(span.map((n, k) => ({ bed: n.sleep?.bed ?? null, wake: n.sleep?.wake ?? null, label: labels[k] })), clockDE, { every }), 150)}
    ${beds.length >= 3 ? note(`${rangeText()} im Schnitt eingeschlafen um ${clockDE(E.mean(beds))} (±${Math.round(E.sd(beds) || 0)} Min.), aufgewacht um ${clockDE(E.mean(wakes))} (±${Math.round(E.sd(wakes) || 0)} Min.). Je gleichmäßiger, desto besser deine Recovery.${sri14}`) : ''}`)));
  return parts.join('');
}

const SCORE_PART_NAMES = { eff: 'Effizienz', wake: 'Unterbrechungen', deep: 'Tiefschlaf', rem: 'REM-Schlaf', reg: 'Regelmäßigkeit (braucht 5 Nächte am Stück)', timing: 'Timing (braucht ein paar Wochen)' };

/** Schlaf-Score mit seinen Beiträgern (Punkte je Teil, zusammen = Score) und dem größten Abzug als Satz. */
function sleepScoreCard(d) {
  const sc = d.sleepScore;
  if (!sc) return '';
  const head = `<div class="ss-head"><b style="color:${sleepScoreColor(sc.value)}">${sc.value}</b><span><em>${esc(sc.label[0].toUpperCase() + sc.label.slice(1))}</em><small>${sc.text ? `Größter Abzug ${esc(sc.text)}` : 'Kein großer Abzug – eine runde Nacht.'}</small></span></div>`;
  const rows = sc.parts.map((p) => factor(p.label, `${p.points}<small>/${p.max}</small>`, `${esc(p.value)} · ${esc(p.sub)}`, (100 * p.points) / p.max)).join('');
  const miss = sc.missing.map((k) => SCORE_PART_NAMES[k]).filter(Boolean);
  const foot = sc.reweighted && miss.length ? `<p class="muted small" style="margin-top:8px">Ohne ${esc(miss.length > 1 ? `${miss.slice(0, -1).join(', ')} und ${miss.at(-1)}` : miss[0])} – die anderen Teile zählen dafür mehr.</p>` : '';
  return card('Schlaf-Score', `${head}${rows}${foot}`, 'sleepscore', 'sleepscore');
}

/**
 * Puls & HRV in der Nacht: Kurve (gleiche Zeitachse wie das Hypnogramm darunter), Satz zum Tiefpunkt
 * („Dein Puls kam erst um 5:40 zur Ruhe“) und die Feinwerte. Fehlen die Messwerte, bleibt die Karte weg statt leer.
 */
function nightHrCard(d) {
  const s = d.sleep;
  const nh = d.nightHr;
  const curve = (k) => (Array.isArray(s?.[k]) && s[k].filter(isNum).length >= 2 ? s[k] : null);
  const hr = curve('hrC');
  const hrv = curve('hrvC');
  if (!s || (!nh && !hr && !hrv)) return '';
  const lv = Array.isArray(s.levels) ? s.levels.filter((l) => Array.isArray(l) && l[1] > l[0]) : [];
  const end = lv.length ? Math.max(...lv.map((l) => l[1])) : isNum(s.bed) && isNum(s.wake) && s.wake > s.bed ? s.wake - s.bed : null;
  const low = nh && isNum(nh.lowMin) ? { min: nh.lowMin, bpm: nh.lo } : null;
  const legend = [hr ? '<span><i style="background:var(--c-hr)"></i>Puls</span>' : '', hrv ? '<span><i style="background:var(--c-sleep)"></i>HRV</span>' : '', hr && low ? '<span><i style="background:var(--green)"></i>Tiefpunkt</span>' : ''].join('');
  const chart = hr || hrv ? `${lazyChart(() => nightCurve({ hr: hr || [], hrv: hrv || [], bed: s.bed, end, low }, clockDE), 150)}<div class="legend">${legend}</div>` : '';
  const tone = !nh ? '' : nh.state === 'good' ? 'var(--green)' : nh.state === 'later' ? 'var(--yellow)' : 'var(--red)';
  const head = nh ? `<div class="rp-note nh-text"><i style="background:${tone}"></i><div><b>${esc(nh.text)}</b>${nh.tip ? ` ${esc(nh.tip)}` : ''}</div></div>` : '';
  const t = [];
  if (nh) t.push(tile('Puls-Tief', int(nh.lo), 'bpm', `${nh.clock != null ? `um ${clockDE(nh.clock)}` : `nach ${Math.round(100 * nh.at)} %`}${isNum(nh.avg) ? ` · Ø\u00a0${int(nh.avg)}` : ''}`));
  if (isNum(s.hrvDeep)) t.push(tile('HRV', int(s.hrvDeep), 'ms', 'im Tiefschlaf'));
  if (isNum(s.restless)) t.push(tile('Unruhe', int(s.restless), '×', 'unruhige Momente'));
  const tiles = t.length ? `<div class="grid" style="margin-top:10px">${t.join('')}</div>` : '';
  return card('Puls & HRV in der Nacht', `${head}${chart}${tiles}`, 'nighthr', 'nighthr');
}

/** Atmung in der Nacht: Atemfrequenz der letzten 30 Nächte, SpO₂-Abfälle und eine vorsichtige Einstufung. */
function breathCard(m, i) {
  const b = E.breathing(m, i);
  if (!b) return '';
  const color = b.level === 'doctor' ? 'var(--red)' : b.level === 'watch' ? 'var(--yellow)' : 'var(--green)';
  const label = b.label[0].toUpperCase() + b.label.slice(1);
  const head = `<div class="rp-note br-level ${b.level}"><i style="background:${color}"></i><div><b>${esc(label)}</b> ${esc(b.text)}</div></div>`;
  const reasons = b.reasons.length ? `<div class="rp-notes">${b.reasons.map((r) => `<div class="rp-note"><i style="background:${color}"></i><div>${esc(r)}</div></div>`).join('')}</div>` : '';
  const ns = b.nights;
  const chart = b.nResp >= 2
    ? lazyChart(() => lines({
      series: [
        { values: ns.map((n) => n.resp), color: 'var(--c-hr)', width: 2, dots: true },
        ...(isNum(b.resp.base) ? [{ values: ns.map(() => b.resp.base), color: 'var(--muted)', width: 1, dash: true }] : []),
      ],
      labels: ns.map((n) => shortDate(n.date)),
      every: 7,
      unit: '/Min.',
      fmt: de1, // kleine Spanne um 14/Min.: eine Nachkommastelle, sonst stünde zweimal „14“ an der Achse
    }), 140)
    : '';
  const last = ns[ns.length - 1];
  const t = [];
  if (isNum(b.resp.now)) t.push(tile('Atemfrequenz', de1(b.resp.now), '/Min.', isNum(b.resp.base) ? `normal ${de1(b.resp.base)}` : 'letzte Nacht'));
  const withSpo2 = !!(b.spo2 && last?.hasSpo2);
  // Spanne nur ohne SpO₂-Kacheln (sie steht auch bei den Kennzahlen) – so bleiben es höchstens drei Kacheln
  if (!withSpo2 && isNum(b.resp.lo) && isNum(b.resp.hi)) t.push(tile('Spanne', `${de1(b.resp.lo)}–${de1(b.resp.hi)}`, '/Min.', 'letzte Nacht'));
  if (withSpo2) {
    if (isNum(last.spo2Lo)) t.push(tile('SpO₂ Tief', int(last.spo2Lo), '%', isNum(last.t90) && last.t90 > 0 ? `${int(last.t90)} Min. unter 90 %` : 'nie unter 90 %'));
    if (isNum(last.odi)) t.push(tile('Abfälle', de1(last.odi), '/Std.', `SpO₂ · ${b.spo2.flagged} von ${b.nSpo2} Nächten ≥ ${E.BREATH.odi[0]}`));
  }
  const foot = `<p class="muted small" style="margin-top:8px">${b.nResp} von ${b.n} Nächten mit Atemfrequenz${b.spo2 ? `, ${b.nSpo2} mit SpO₂` : ' · SpO₂ nachts misst deine Uhr nur mit eingeschalteter Pulsoximetrie'}. ${esc(b.hint)}</p>`;
  return card('Atmung in der Nacht', `${head}${reasons}${chart}${isNum(b.resp.base) && b.nResp >= 2 ? '<div class="legend"><span><i style="background:var(--c-hr)"></i>Atemfrequenz</span><span>– – dein Normalwert</span></div>' : ''}${t.length ? `<div class="grid" style="margin-top:10px">${t.join('')}</div>` : ''}${foot}`, 'nightbreath', 'breath');
}

/** Schlaf-Score im Verlauf (Balken in der Farbe der Stufe). */
function sleepScoreTrend(span, labels, every, raw = span) {
  const vals = span.map((n) => n.sleepScore?.value ?? null);
  // Zählen immer über die Nächte – auch wenn das Diagramm Wochen- oder Monatsmittel zeigt
  const nums = raw.map((n) => n.sleepScore?.value ?? null).filter(isNum);
  if (nums.length < 2 || vals.filter(isNum).length < 2) return '';
  const good = nums.filter((v) => v >= 70).length;
  return card('Schlaf-Score', `${lazyChart(() => bars({ values: vals.map((v) => ({ v, color: v == null ? 'var(--track)' : sleepScoreColor(v) })), labels, every, max: 100, refs: [{ v: 85, color: 'var(--grid)', dash: true }, { v: 70, color: 'var(--grid)', dash: true }] }), 130)}
    <div class="legend"><span><i style="background:var(--green)"></i>ab 70 (hoch)</span><span><i style="background:var(--yellow)"></i>55–69</span><span><i style="background:var(--red)"></i>unter 55</span></div>
    ${note(`Ø ${Math.round(E.mean(nums))} · ${good} von ${nums.length} Nächten „hoch“ oder besser.`)}`, '', 'sleepscore');
}

/** Regelmäßigkeit (SRI) und Chronotyp mit sozialem Jetlag. */
function chronoCard(m, i) {
  const d = m.days[i];
  const ch = E.chronotype(m.days, i);
  if (!ch.ready && d.sri == null && d.sri14 == null) return '';
  const sriTile = (k, v) => tile(k, v == null ? '–' : `<span class="${sriClass(v)}">${v}</span>`, '', `Ziel ab ${E.SRI_GOAL}`);
  const t = [sriTile('SRI 7 Tage', d.sri), sriTile('SRI 14 Tage', d.sri14)];
  let head;
  if (ch.ready) {
    const k = E.CHRONOTYPES.findIndex((c) => c.key === ch.type);
    const scale = `<div class="chrono-scale">${E.CHRONOTYPES.map((c, j) => `<span class="${j === k ? 'on' : ''}">${c.short}</span>`).join('')}</div>`;
    head = `<div class="chrono-head"><b>${esc(ch.label)}</b><span>Schlafmitte an freien Tagen ${clockDE(ch.msfSc)}${ch.msfSc !== ch.msf ? ' (ohne Nachholschlaf)' : ''}</span></div>${scale}`;
    t.push(tile('Frei', clockDE(ch.msf), '', 'Schlafmitte Sa/So'), tile('Arbeit', clockDE(ch.msw), '', 'Schlafmitte Mo–Fr'));
    t.push(tile('Jetlag', `<span class="${ch.jetlag >= 60 ? 'down' : 'up'}">${E.fmtDur(ch.jetlag)}</span>`, 'Std.', ch.jetlag >= 60 ? 'sozial · zu viel' : 'sozial · gut'));
  } else {
    head = `<p class="muted small">Chronotyp: Puls braucht noch mehr Nächte aus den letzten 6 Wochen (${Math.min(ch.nFree, 3)} von 3 am Wochenende, ${Math.min(ch.nWork, 6)} von 6 unter der Woche).</p>`;
  }
  const hint = ch.ready && ch.jetlag >= 60
    ? `<div class="rp-note" style="margin-top:10px"><i style="background:var(--yellow)"></i><div><b>Sozialer Jetlag ${esc(E.fmtDurLong(ch.jetlag))}</b> Am Wochenende liegt deine Schlafmitte so viel später als unter der Woche – als würdest du jedes Wochenende eine Zeitzone reisen. Geh am Wochenende höchstens 1 Std. später ins Bett und steh höchstens 1 Std. später auf, morgens raus ans Tageslicht.</div></div>`
    : '';
  return card('Rhythmus & Chronotyp', `${head}<div class="grid" style="margin-top:10px">${t.join('')}</div>${hint}`, 'chrono', 'chrono');
}

function sleepNote(span) {
  const nights = span.filter((n) => n.sleepMin != null);
  if (nights.length < 2) return '';
  const avg = E.mean(nights.map((n) => n.sleepMin));
  const need = E.mean(nights.map((n) => n.need.total));
  const ok = nights.filter((n) => n.perf >= 85).length;
  return note(`Ø ${E.fmtDur(avg)} Std. Schlaf bei Ø ${E.fmtDur(need)} Std. Bedarf · ${ok} von ${nights.length} Nächten über 85 %.`);
}

/** Nickerchen eines Tages in ganzen Minuten (Garmin: sleep.nap in Sekunden). */
const napMinOf = (s) => (isNum(s?.nap) && s.nap >= 60 ? Math.round(s.nap / 60) : 0);

function needRows(need) {
  const row = (k, v) => `<div class="need-row"><span>${k}</span><span class="num">${v}</span></div>`;
  return [
    row('Basis', `${E.fmtDur(need.base)} Std.`),
    need.strain >= 1 ? row(need.strainFrom === 'target' ? '+ Belastung heute (Ziel)' : need.strainFrom ? '+ Belastung heute' : '+ harter Vortag', `${Math.round(need.strain)} Min.`) : '',
    need.debt >= 1 ? row('+ Schlafschuld', `${Math.round(need.debt)} Min.`) : '',
    need.recovery ? row('+ Erholung', `${need.recovery} Min.`) : '',
    need.nap >= 1 ? row('− Nickerchen', `${Math.round(need.nap)} Min.`) : '',
    `<div class="need-row total"><span>Bedarf</span><span class="num">${E.fmtDur(need.total)} Std.</span></div>`,
  ].join('');
}

function tonightCard(plan, S) {
  const t = E.bedtimeText(plan, nowLocal());
  const base = E.sleepBaseText(S);
  const hint = !ls.get(LS.needHint, false) && !S?.sleepBase?.manual;
  return `<section class="card"><h2>Schlafplaner · heute Nacht${infoBtn('sleep')}</h2>
    ${t.key !== 'plan' ? `<p class="bed-now"><b>${esc(t.title)}</b><span>${esc(t.sub)}</span></p>` : ''}
    <div class="bedtimes">${plan.options.map((o, k) => `<div class="bedtime ${k === 0 ? 'main' : ''}"><div class="l">${o.label}</div><div class="t">${clockDE(o.bed)}</div><div class="l">${E.fmtDur(o.sleepMin)} Std.</div></div>`).join('')}</div>
    <p class="muted small" style="margin:10px 0">Ins Bett gehen, um ${clockDE(plan.wake)} aufzustehen.</p>
    ${needRows(plan.need)}
    ${base ? `<p class="small need-base ${base.prior ? 'prior' : ''}">Dein Bedarf ${esc(base.short)}</p>` : ''}
    ${hint ? `<div class="need-hint"><span>Neu: Puls lernt deinen Bedarf jetzt selbst – aus Nächten, in denen du ausschlafen konntest (ohne Alkohol, nicht krank). Deine Zahl kann sich deshalb ändern.</span><button class="infobtn" data-act="need-hint" aria-label="Ausblenden">×</button></div>` : ''}
  </section>`;
}

function stagesCard(d) {
  const s = d.sleep;
  // Tief und REM: heller Bereich = dein eigener Normalbereich (Schnitt ± Streuung der letzten 30 Tage), sobald Puls ihn kennt
  const own = (key, fixed) => {
    const b = d.stageBase?.[key];
    return b && b.own >= 7 ? [Math.max(0, Math.round(b.mean - b.sd)), Math.min(100, Math.round(b.mean + b.sd))] : fixed;
  };
  const personal = ['deep', 'rem'].some((k) => d.stageBase?.[k]?.own >= 7);
  const rows = [
    ['Tief', d.stages.deep, 'var(--deep)', own('deep', [13, 23]), s.deep],
    ['REM', d.stages.rem, 'var(--rem)', own('rem', [20, 25]), s.rem],
    ['Leicht', d.stages.light, 'var(--light)', [45, 60], s.light],
  ]
    .filter((r) => r[1] != null)
    .map(([name, p, color, [lo, hi], secs]) => `<div class="stage"><span>${name}</span><div class="bar"><u style="left:${lo}%;width:${hi - lo}%"></u><i style="width:${Math.min(100, p)}%;background:${color}"></i></div><span class="pv">${Math.round(p)} % · ${E.fmtDur(secs / 60)}</span></div>`)
    .join('');
  const legend = personal ? 'heller Bereich = dein Normalbereich (30 Tage)' : 'heller Bereich = übliche Werte';
  return card('Phasen', `${rows}<p class="muted small" style="margin-top:6px">${s.awake != null ? `Wach: ${Math.round(s.awake / 60)} Min. · ` : ''}${legend}</p>`);
}

// ------------------------------------------------------------------ Belastung

const de2 = (v) => (isNum(v) ? v.toFixed(2).replace('.', ',') : '–');
const LOAD_WEEKS = 8;

/**
 * Trainingslast: Verhältnis akut zu chronisch (nur Training) der letzten 8 Wochen mit dem Band 0,8–1,3 und – heute –
 * gestrichelt die nächsten 4 Tage: „Plan heute“ (heute dein Ziel, danach wie gewohnt) und „Pause“.
 */
function loadCard(m, i, isToday) {
  const d = m.days[i];
  if (!d.load) {
    return d.pmc ? card('Trainingslast', '<p class="muted small">Puls vergleicht dein Training mit deinem gewohnten Niveau, sobald es 4 Wochen Daten mit Training gibt.</p>', '', 'load') : '';
  }
  const r = d.load.ratio;
  const t = E.loadTier(r);
  const color = r > E.LOAD.spike ? 'var(--red)' : t.key === 'over' ? 'var(--yellow)' : t.key === 'rest' ? 'var(--strain)' : 'var(--green)';
  const span = m.days.slice(Math.max(0, i - LOAD_WEEKS * 7 + 1), i + 1);
  const ahead = isToday ? 4 : 0;
  let pause = null;
  let plan = null;
  if (ahead) {
    const now = d.trainLoad ?? d.trainTrimp ?? 0;
    const lead = [...Array(span.length - 1).fill(null), r];
    const rest = E.loadForecast(m, i, [now, 0, 0, 0]);
    if (rest?.every(isNum)) pause = [...lead, ...rest];
    if (isNum(d.target?.trimp) && !d.alarm) {
      const C = d.load.chronicNow;
      const go = E.loadForecast(m, i, [Math.max(now, d.target.trimp), C, C, C]);
      if (go?.every(isNum)) plan = [...lead, ...go];
    }
  }
  const values = [...span.map((x) => x.load?.ratio ?? null), ...Array(ahead).fill(null)];
  const labels = [...span.map((x) => shortDate(x.date)), ...Array.from({ length: ahead }, (_, k) => shortDate(E.addDays(d.date, k + 1)))];
  const series = [{ values, color: 'var(--c-strain)', width: 2.5 }];
  if (plan) series.push({ values: plan, color: 'var(--c-strain)', width: 2, dash: true });
  if (pause) series.push({ values: pause, color: 'var(--muted)', width: 2, dash: true });
  const band = { lo: values.map(() => E.LOAD.tiers[0]), hi: values.map(() => E.LOAD.tiers[2]) };
  const legend = `<div class="legend"><span><i style="background:var(--band)"></i>0,8–1,3</span><span>— Verlauf</span>${plan ? '<span style="color:var(--c-strain)">- - Plan heute</span>' : ''}${pause ? '<span>- - Pause</span>' : ''}</div>`;
  const ahead4 = [plan && `mit deinem Plan heute etwa ${de2(plan[plan.length - 1])}`, pause && `mit Pause ${de2(pause[pause.length - 1])}`].filter(Boolean);
  const mono = d.mono && isNum(d.mono.value)
    ? `<p class="small" style="margin-top:6px">Monotonie <b>${de1(d.mono.value)}</b> ${d.mono.value >= 2 ? '– sehr gleichförmig' : '– abwechslungsreich'} · Wochenbelastung <b>${int(d.mono.foster)}</b>${isNum(d.mono.p90) ? ` ${d.mono.high ? '<span class="down">über</span>' : 'unter'} deiner Schwelle ${int(d.mono.p90)}` : ''}</p>`
    : '';
  return card('Trainingslast', `<div class="row between"><div class="bignum">${de2(r)}</div><div style="color:${color};font-weight:750">${t.label}</div></div>
    ${lazyChart(() => lines({ series, band, labels, every: 14, height: 150, fmt: (v) => v.toFixed(2).replace(/0$/, '').replace('.', ',') }), 150)}${legend}
    ${note(`${t.text} Verglichen werden deine letzten Tage mit deinem gewohnten Training – nur Training, ohne Alltag.${ahead4.length ? ` In 4 Tagen ${ahead4.join(', ')}.` : ''} Ein grober Hinweis, keine Vorhersage von Verletzungen.`)}${mono}`, '', 'load');
}

/** Fitness (42 Tage), Ermüdung (7 Tage) und Form = Fitness − Ermüdung, aus deiner Trainingslast. */
function formCard(m, i) {
  const d = m.days[i];
  if (!d.pmc?.ready) return '';
  const { ctl, atl, tsb } = d.pmc;
  const rel = ctl > 0 ? tsb / ctl : 0;
  const [word, text] = rel > 0.1
    ? ['frisch', 'Du bist ausgeruht – gut für einen harten Tag.']
    : rel < -0.3
      ? ['sehr müde', 'Die Ermüdung liegt weit über deiner Fitness – ein paar lockere Tage helfen.']
      : rel < -0.1
        ? ['im Training', 'Du trainierst gerade mehr, als du erholst – normal beim Aufbau, plane aber Ruhetage ein.']
        : ['ausgeglichen', 'Fitness und Ermüdung halten sich die Waage.'];
  const span = m.days.slice(Math.max(0, i - LOAD_WEEKS * 7 + 1), i + 1);
  const cell = (label, v, sub) => `<div class="mcell"><span>${label}</span><b>${v}</b><em class="muted">${sub}</em></div>`;
  return card('Fitness & Form', `<div class="mgrid">${cell('Fitness', int(ctl), '6 Wochen')}${cell('Ermüdung', int(atl), '7 Tage')}${cell('Form', sign(tsb), word)}</div>
    ${lazyChart(() => lines({ series: [{ values: span.map((x) => x.pmc?.ctl ?? null), color: 'var(--c-strain)', width: 2.5 }, { values: span.map((x) => x.pmc?.atl ?? null), color: 'var(--c-hr)', width: 1.6 }], labels: span.map((x) => shortDate(x.date)), every: 14 }), 140)}
    <div class="legend"><span style="color:var(--c-strain)">— Fitness</span><span style="color:var(--c-hr)">— Ermüdung</span></div>
    ${note(`${text} Fitness ist dein Trainings-Schnitt der letzten 6 Wochen, Ermüdung der letzten 7 Tage (TRIMP am Tag). Form = Fitness − Ermüdung.`)}`, '', 'form');
}

/** Persönliche Rekorde über alle Einheiten – Antippen öffnet die Einheit. */
function recordsCard(m) {
  const prs = Sp.personalRecords(m);
  if (!prs.length) return '';
  const year = todayIso().slice(0, 4);
  const when = (iso) => `${shortDate(iso)}${iso.slice(0, 4) !== year ? iso.slice(0, 4) : ''}`;
  const rows = prs
    .map((r) => `<button class="pr-row" data-act="act" data-idx="${r.idx}" data-date="${esc(r.date)}"><span class="pr-ic">${I.trophy}</span><span class="pr-main"><b>${esc(r.label)}</b><span>${esc(r.title)} · ${esc(when(r.date))}</span></span><span class="pr-val">${esc(r.text)}</span></button>`)
    .join('');
  const since = FMT.full.format(asDate(m.days[0].date));
  return card('Persönliche Rekorde', `${rows}${note(`Deine Bestwerte seit ${since}. Unplausible Messungen (z. B. GPS-Sprünge) zählen nicht. Antippen öffnet die Einheit.`)}`);
}

/** Rad-Effizienz: „Watt bei Puls X“ aus je 8 Wochen Fahrten mit Leistungsmesser – Veränderung über 3, 6 und 12 Monate. */
function effCard(m, i) {
  const t = Sp.efficiencyTrend(m, i);
  if (!t) return '';
  const cell = (c) =>
    `<div class="mcell"><span>${c.months} Monate</span><b class="${c.delta > 0 ? 'up' : c.delta < 0 ? 'down' : ''}">${c.delta == null ? '–' : `${sign(c.delta)}<small> W</small>`}</b><em class="muted">${c.delta == null ? 'zu wenig Daten' : `${sign(c.pct)} %`}</em></div>`;
  // Wochenraster: Wochen ohne genug Fahrten bleiben Lücken in der Linie (statt die Zeitachse zu stauchen)
  const pts = [];
  for (let e = t.points[0]?.i ?? i; e <= i; e += 7) pts.push(t.points.find((p) => p.i === e) || { i: e, date: m.days[e].date, w: null });
  const chart = t.points.length >= 2 ? lazyChart(() => lines({ series: [{ values: pts.map((p) => p.w), color: 'var(--c-strain)', width: 2.2, dots: pts.length <= 16 }], labels: pts.map((p) => shortDate(p.date)), every: Math.max(1, Math.ceil(pts.length / 5)), unit: 'W' }), 140) : '';
  return card('Rad-Effizienz', `<p class="cardsub">Watt bei Puls ${t.ref}: jetzt <b>${t.now} W</b></p><div class="mgrid">${t.changes.map(cell).join('')}</div>${chart}
    ${note(`So viel Leistung trittst du bei Puls ${t.ref} – aus deinen Fahrten mit Leistungsmesser, je 8 Wochen zusammen gerechnet (zuletzt ${t.n} Fahrten). Mehr Watt bei gleichem Puls heißt: Du bist fitter.`)}`);
}

function viewStrain(anim) {
  const m = state.model;
  const i = state.sel;
  const d = m.days[i];
  const S = m.settings;
  const zones = E.hrZones(d.rhrRef, S.maxHr);
  const isToday = d.date === todayIso();
  const coach = safe(() => E.buildCoach(m, i, { isToday }), {});
  const colors = ['var(--z1)', 'var(--z2)', 'var(--z3)', 'var(--z4)', 'var(--z5)'];
  const parts = [];
  // Krankheitsmodus: Strain-Ziel pausiert
  const sick = safe(() => sickFor(i), null);
  const tgt = sick ? null : d.target;

  parts.push(safe(() => `<section class="hero" style="--glow:var(--strain)">
    ${orbRing(ring({ value: d.strain, max: 21, color: 'var(--strain)', size: 184, stroke: 17, label: de1(d.strain), sub: 'Strain von 21', band: tgt ? [tgt.low, tgt.high] : null, labelSize: 48, count: d.strain, digits: 1, anim, glow: true }), HEX.strain, 142, [
      { k: 'Ziel', v: sick ? 'Pause' : tgt ? `${de1(tgt.low)}–${de1(tgt.high)}` : null },
      { k: 'Zone 4–5', v: d.zoneMin ? Math.round(d.zoneMin[3] + d.zoneMin[4]) : null, u: 'min' },
      { k: 'Training', v: d.acts.length, u: d.acts.length === 1 ? 'Einheit' : 'Einh.' },
      { k: 'Stress', v: isNum(d.stats?.stress) ? Math.round(d.stats.stress) : null },
    ])}
    <div class="hero-stats three">
      <div><span>${d.stats?.kcal != null ? int(d.stats.kcal) : '–'}</span><small>kcal</small></div>
      <div><span>${d.stats?.steps != null ? int(d.stats.steps) : '–'}</span><small>Schritte</small></div>
      <div><span>${d.zoneMin ? d.zoneMin.reduce((a, b) => a + b, 0) : '–'}</span><small>aktive Min.</small></div>
    </div></section>`));

  parts.push(
    safe(() => card(
      'Strain-Coach',
      sick
        ? `<p class="small"><b>Strain-Ziel pausiert</b> – Krankheitsmodus, Tag ${sick.day}. ${sick.stage === 'rest' ? 'Ruhe ist jetzt dein Training.' : sick.stage === 'easy' ? 'Locker in Zone 1–2 ist okay, ohne Ziel.' : 'Steigere langsam: erst die Dauer, dann die Intensität.'}</p>
      ${isToday ? '<button class="linkbtn" data-tab="heute">Rückkehr-Plan auf Heute ›</button>' : ''}`
        : `${d.target ? `<div class="row between"><span class="muted small">${isToday ? 'Dein Ziel heute' : 'Dein Ziel an diesem Tag'}</span><span class="target-pill">${de1(d.target.low)}–${de1(d.target.high)}</span></div>${strainGauge(d.strain, d.target)}` : '<p class="muted small">Ohne Recovery kein Ziel.</p>'}
      ${d.target && d.strain != null && isToday ? `<p class="small" style="margin-bottom:4px">Bisher <b>${de1(d.strain)}</b> von deinem Ziel <b>${de1(d.target.low)}–${de1(d.target.high)}</b>.</p>` : ''}
      ${d.target?.why ? `<p class="small muted" style="margin-bottom:4px">${esc(d.target.why)}</p>` : ''}
      ${coach.remaining ? `<p class="small"><b>${esc(coach.remaining.text)}</b></p>` : ''}
      ${coach.plan ? `<p class="small muted" style="margin-top:6px">${esc(coach.plan)}</p>` : ''}
      ${askLink(isToday ? 'Wie viel sollte ich heute noch trainieren?' : `Wie war meine Belastung am ${shortDate(d.date)}?`)}`,
      '',
      'strain',
    )),
  );

  if (d.acts.length) parts.push(safe(() => card('Aktivitäten', d.acts.map((a, k) => actRow(a, k)).join(''))));
  const series = d.raw.hr?.series;
  if (series?.length > 5) {
    const top = series.reduce((a, b) => (b[1] > a[1] ? b : a));
    // Trainings als Bänder hinter der Kurve; Legende nur mit Zonen, die heute vorkommen
    const acts = d.acts
      .map((a) => {
        const from = E.parseClock(a.start);
        return from == null || !a.dur ? null : { from, to: from + a.dur / 60, label: Sp.activityTitle(a), icon: actIcon(a) };
      })
      .filter(Boolean);
    const seen = zonesIn(series, zones);
    const below = series.some(([, v]) => v < zones[0].lo);
    const legend = `${below ? '<span><i style="background:var(--muted);opacity:.5"></i>unter Z1</span>' : ''}${seen.map((k) => `<span><i style="background:${colors[k]}"></i>Z${zones[k].zone}</span>`).join('')}${acts.length ? '<span><i style="background:var(--strain);opacity:.35"></i>Training</span>' : ''}`;
    parts.push(safe(() => card('Puls im Tagesverlauf', `${lazyChart(() => hrCurve(series, zones, colors, { acts }), 160)}${legend ? `<div class="legend">${legend}</div>` : ''}
      ${note(`Höchster Puls ${top[1]} bpm gegen ${clockDE(top[0])} Uhr · Ruhepuls ${d.rhrRef} bpm. Belastung zählt ab Zone 1 (${zones[0].lo} bpm) – je höher die Zone, desto mehr. Antippen oder halten und ziehen zeigt die Werte.`)}`)));
  }
  if (d.zoneMin && d.zoneMin.some((v) => v > 0)) {
    const max = Math.max(1, ...d.zoneMin);
    parts.push(safe(() => card('Zeit in Pulszonen', `${zones.map((z, k) => `<div class="zonebar"><span>Z${z.zone}</span><div class="bar"><i style="width:${(100 * d.zoneMin[k]) / max}%;background:${colors[k]}"></i></div><span class="m">${d.zoneMin[k]} Min.</span></div>`).join('')}
      <p class="muted small" style="margin-top:8px">${zones.map((z) => `Z${z.zone} ${z.lo}–${z.hi}`).join(' · ')} bpm</p>`)));
  }
  parts.push(safe(() => loadCard(m, i, isToday)));
  parts.push(safe(() => formCard(m, i)));
  parts.push(safe(() => cardioCard(m, i)));
  parts.push(safe(() => effCard(m, i)));
  parts.push(safe(() => recordsCard(m)));
  const { span, raw, labels, every, agg } = trendSpan();
  // 7-Tage-Schnitt nur bei einzelnen Tagen (Wochen- und Monatsmittel sind schon geglättet)
  const avg7 = agg
    ? null
    : span.map((x) => {
        const w = m.days.slice(Math.max(0, x.i - 6), x.i + 1).map((y) => y.strain).filter(isNum);
        return w.length >= 3 ? E.mean(w) : null;
      });
  parts.push(safe(() => `<h2 class="section">Verlauf</h2>${rangeSeg()}`));
  const strains = raw.filter((x) => x.strain != null);
  const peak = strains.length ? strains.reduce((a, b) => (b.strain > a.strain ? b : a)) : null;
  parts.push(safe(() => card('Strain', `${lazyChart(() => bars({ values: span.map((x) => ({ v: x.strain, color: 'var(--c-strain)' })), line: avg7, labels, every, max: 21 }), 130)}<div class="legend">${agg ? `<span><i style="background:var(--c-strain)"></i>${pointName(agg, false)}</span>` : '<span><i style="background:var(--c-strain)"></i>pro Tag</span><span>— 7-Tage-Schnitt</span>'}</div>
    ${peak ? note(`Ø ${de1(E.mean(strains.map((x) => x.strain)))} pro Tag · höchster ${de1(peak.strain)} am ${shortDate(peak.date)} · ${strains.filter((x) => x.strain >= 14).length} harte Tage (ab 14).`) : ''}`)));
  return parts.join('');
}

// ------------------------------------------------------------------ Trends (Unterseite)

function monthCard(m) {
  const r = E.monthlyAssessment(m);
  if (!r) return '';
  const c = r.current;
  const p = r.previous;
  const cell = (label, cur, prev, fmt, better) => {
    if (cur == null) return '';
    const delta = prev == null ? null : cur - prev;
    // Pfeil = Richtung, Farbe = Bewertung; unter 3 % und bei neutralen Werten (Strain) grau
    const tone = U.changeTone(cur, prev, better);
    const cls = delta == null || tone === 'flat' ? 'muted' : tone;
    return `<div class="mcell"><span>${label}</span><b>${fmt(cur)}</b><em class="${cls}">${delta == null ? '–' : `${delta > 0 ? '▲' : delta < 0 ? '▼' : '•'} ${fmt(Math.abs(delta))}`}</em></div>`;
  };
  return `<section class="card"><h2>Monatsbericht</h2>
    <div class="verdict ${r.verdict.tone}">${esc(r.verdict.label)}</div>
    <p style="margin:10px 0 12px">${esc(r.verdict.text)}</p>
    <div class="mgrid">
      ${cell('Recovery', c.recovery, p.recovery, (v) => `${Math.round(v)} %`, true)}
      ${cell('HRV', c.hrv, p.hrv, (v) => `${Math.round(v)} ms`, true)}
      ${cell('Ruhepuls', c.rhr, p.rhr, (v) => `${de1(v)}`, false)}
      ${cell('Schlaf', c.sleep, p.sleep, (v) => E.fmtDur(v), true)}
      ${cell('Strain', c.strain, p.strain, (v) => de1(v), null)}
      ${cell('Schritte', c.steps, p.steps, (v) => int(v), true)}
    </div>
    <p class="note">Letzte 30 Tage gegen die 30 davor · ${c.green} grüne Tage · ${c.training} Trainingstage${r.best ? ` · beste Recovery ${r.best.recovery} % am ${shortDate(r.best.date)}` : ''}</p>
  </section>`;
}

function habitsCard(m) {
  const t = E.journalTrends(journal(), questions(), m.days[m.days.length - 1].date, 30);
  if (!t.answered) return '';
  const max = Math.max(1, ...t.items.map((x) => x.count));
  const rows = t.items
    .map((x) => `<div class="hrow"><span>${esc(x.label)}</span><div class="hbar"><i style="width:${(100 * x.count) / max}%"></i></div><b>${x.count}×</b></div>`)
    .join('');
  return card('Gewohnheiten · 30 Tage', `${rows || '<p class="muted small">Noch nichts angekreuzt.</p>'}<p class="note">An ${t.answered} von 30 Tagen beantwortet.</p>`);
}

/** HRV-Status: gefiltertes HRV-Niveau gegen deinen Normalbereich (SWC, 60 Tage), dazu die Schwankung CV7. */
function hrvStatusCard(m, span) {
  const d = m.days[m.days.length - 1];
  const hs = d.hrvStatus;
  const lvl = span.map((x) => x.hrvStatus?.level ?? null);
  if (!lvl.some(isNum)) return '';
  const st = hs?.state;
  const busy = d.load?.ratio > E.LOAD.tiers[2];
  const [label, color, text] = st === 'low'
    ? ['Unter normal', 'var(--red)', 'Dein HRV-Niveau liegt unter deinem Normalbereich – heute höchstens moderat trainieren.']
    : st === 'high'
      ? busy
        ? ['Über normal', 'var(--yellow)', 'Über normal, aber deine Last steigt schnell – das kann Ermüdung sein. Heute locker.']
        : ['Über normal', 'var(--green)', 'Über normal – du verkraftest dein Training gut.']
      : st === 'normal'
        ? ['Normal', 'var(--text)', 'Im Normalbereich – trainiere nach Plan.']
        : [null, null, 'Der Normalbereich erscheint nach 3 Wochen Daten.'];
  const cv = isNum(hs?.cv)
    ? ` Schwankung über 7 Nächte (CV) ${de1(hs.cv)} %${hs.cvBand ? `, normal ${de1(hs.cvBand[0])}–${de1(hs.cvBand[1])} %` : ''}${hs.cvHigh ? ' – deutlich erhöht, heute kein Maximaltraining' : ''}.`
    : '';
  const head = label ? `<div class="row between"><div class="bignum">${int(hs.level)} <small class="muted">ms</small></div><div style="color:${color};font-weight:750">${label}</div></div>` : '';
  return card('HRV-Status · 3 Monate', `${head}${lazyChart(() => lines({ series: [{ values: lvl, color: 'var(--c-hr)', width: 2.5 }], band: { lo: span.map((x) => x.hrvStatus?.swc?.[0] ?? null), hi: span.map((x) => x.hrvStatus?.swc?.[1] ?? null) }, labels: span.map((x) => shortDate(x.date)), every: 21, unit: 'ms' }))}
    <div class="legend"><span>— HRV-Niveau (gefiltert)</span><span><i style="background:var(--band)"></i>dein Normalbereich</span></div>${note(`${text}${cv}`)}`, '', 'hrvstatus');
}

function viewTrends() {
  const m = state.model;
  const last = m.days.length - 1;
  const w = safe(() => E.weeklyAssessment(m, last), null); // fehlt er, fehlt nur die Wochenbericht-Karte
  // Tabelle aus denselben Deltas wie das Urteil (w.rows)
  const fmtRow = {
    recovery: [(v) => `${Math.round(v)} %`],
    hrv: [(v) => `${Math.round(v)} ms`],
    rhr: [(v) => `${de1(v)}`],
    sleep: [(v) => `${E.fmtDur(v)}`, (v) => `${v >= 0 ? '+' : '−'}${E.fmtDur(Math.abs(v))}`],
    strain: [(v) => de1(v)],
  };
  const row = (x) => {
    if (x.cur == null) return '';
    const [fmt, fmtDelta = (v) => sign(v, Math.abs(v) < 10 ? 1 : 0)] = fmtRow[x.key];
    // unter 3 % und neutrale Werte (Strain) grau
    const tone = x.delta == null || x.tone === 'flat' ? 'muted' : x.tone;
    return `<tr><td>${x.label}</td><td>${fmt(x.cur)}</td><td class="muted">${x.prev == null ? '–' : fmt(x.prev)}</td><td class="${tone}">${x.delta == null ? '' : fmtDelta(x.delta)}</td></tr>`;
  };
  const parts = [];
  // Jahresrückblick im Dezember und Januar ganz oben, sonst nach dem Monatsrückblick
  const yearTop = E.reviewFresh(todayIso());
  if (yearTop) parts.push(safe(yearCard));
  parts.push(safe(() => longTrendsCard(m)));
  parts.push(safe(() => `<section class="card"><h2>Wochenbericht</h2>
    <div class="verdict ${w.verdict.tone}">${esc(w.verdict.label)}</div>
    <p style="margin:10px 0">${esc(w.verdict.text)}</p>
    ${w.monthNote ? `<p class="wk-month">${I.trends}<span>${esc(w.monthNote.text)}</span></p>` : ''}
    <ul class="bullets">${w.bullets.map((b) => `<li>${esc(b)}</li>`).join('')}</ul>
    <table class="cmp-table"><tr><th></th><th>7 Tage</th><th>davor</th><th>Δ</th></tr>
      ${w.rows.map(row).join('')}
    </table></section>`));
  parts.push(safe(() => influencesCard(m)));
  parts.push(safe(() => monthCard(m)));
  parts.push(safe(() => monthRecapCard(m)));
  if (!yearTop) parts.push(safe(yearCard));
  parts.push(safe(() => calendarCard(m)));
  parts.push(safe(() => habitsCard(m)));
  parts.push(safe(() => journalListCard(m)));
  const span = m.days.slice(Math.max(0, last - 89));
  parts.push(safe(() => hrvStatusCard(m, span)));
  const weeks = [];
  for (let k = last; k >= 0 && weeks.length < 13; k -= 7) weeks.unshift(m.days.slice(Math.max(0, k - 6), k + 1));
  const wavg = (f) => weeks.map((wk) => {
    const v = wk.map(f).filter(isNum);
    return v.length ? E.mean(v) : null;
  });
  const wl = weeks.map((wk) => shortDate(wk[0].date));
  parts.push(safe(() => card('Wochenschnitt Recovery', lazyChart(() => bars({ values: wavg((x) => x.recovery).map((v) => ({ v, color: v == null ? 'var(--track)' : scoreColor(v) })), labels: wl, every: 3, max: 100 }), 130))));
  parts.push(safe(() => card('Wochenschnitt Schlaf', lazyChart(() => bars({ values: wavg((x) => (x.sleepMin == null ? null : x.sleepMin / 60)).map((v) => ({ v, color: 'var(--c-sleep)' })), labels: wl, every: 3, min: 0, unit: 'Std.', fmt: (v) => E.fmtDur(v * 60) }), 130))));
  return parts.join('');
}

// ------------------------------------------------------------------ Rückblicke: Highlights, Langzeit-Trends, Monat, Jahr

/** Teure Rückblick-Rechnungen nur einmal je Modell – neu bei neuen Daten, Tagebuch, Pausen oder Profil. */
const recapMemo = { deps: [], map: new Map() };
function memo(key, fn) {
  // ls.get liefert jedes Mal eine Kopie – Pausen und Profil darum als Text vergleichen
  const deps = [state.model, journal(), JSON.stringify(pauses()), JSON.stringify(profile())];
  if (deps.some((x, k) => x !== recapMemo.deps[k])) {
    recapMemo.deps = deps;
    recapMemo.map.clear();
  }
  if (!recapMemo.map.has(key)) recapMemo.map.set(key, fn());
  return recapMemo.map.get(key);
}

const HL_KIND = { week: 'Woche', month: '30 Tage', best: 'Bestwert', record: 'Rekord', streak: 'Serie' };

/** Highlights auf „Heute“: die 3 stärksten Veränderungen als Karussell – je 2 Balken (vorher/jetzt) und ein Satz. */
const highlightsFor = (m, i) => memo(`hl|${i}|${todayIso()}`, () => E.highlights(m, i, { journal: journal(), pauses: pauses(), partial: m.days[i].date === todayIso() }));
function highlightsCard(m, i) {
  const list = highlightsFor(m, i);
  if (!list?.length) return '';
  const item = (h) => {
    const vs = h.bars.map((b) => b.v).filter(isNum);
    const hi = Math.max(...vs);
    const lo = Math.min(...vs);
    // Balken ab 60 % des kleineren Werts: kleine Unterschiede bleiben sichtbar, die Reihenfolge stimmt
    const base = lo > 0 ? lo * 0.6 : 0;
    const w = (v) => (!isNum(v) ? 0 : hi > base ? 15 + (85 * (v - base)) / (hi - base) : 100);
    const rows = h.bars
      .map((b, k) => `<span class="hl-row${k ? ' now' : ''}"><span class="hl-l">${esc(b.label)}</span><span class="hl-bar"><i style="width:${w(b.v).toFixed(0)}%"></i></span><span class="hl-v">${esc(b.text)}</span></span>`)
      .join('');
    return `<button class="hl ${h.tone}" data-tab="${h.tab}"><span class="hl-k">${HL_KIND[h.kind] || ''}</span><b class="hl-t">${esc(h.title)}</b><span class="hl-bars">${rows}</span><span class="hl-p">${esc(h.text)}</span></button>`;
  };
  return `<section class="card hlcard" data-card="highlights"><h2>Highlights<small>${list.length === 1 ? 'das Auffälligste' : `die ${list.length} auffälligsten`}</small></h2><div class="hl-track${list.length === 1 ? ' solo' : ''}" data-hscroll>${list.map(item).join('')}</div></section>`;
}

/** Langzeit-Trends oben in „Trends“: letzte 3 Monate gegen das Jahr (ab 180 Tagen Daten). */
function longTrendsCard(m) {
  const last = m.days.length - 1;
  const lt = memo('long', () => E.longTrends(m, last, { profile: profile(), partial: m.days[last].date === todayIso() }));
  if (!lt) return '';
  if (!lt.ready) {
    const pct = Math.min(100, Math.round((100 * lt.have) / E.LONG.minDays));
    return card('Langzeit-Trends', `<p class="lt-wait">Ab ${E.LONG.minDays} Tagen vergleicht Puls deine letzten 3 Monate mit dem ganzen Jahr – so siehst du langsame Veränderungen, die im Alltag untergehen.</p><div class="lt-prog" role="progressbar" aria-valuemin="0" aria-valuemax="${E.LONG.minDays}" aria-valuenow="${lt.have}"><i style="width:${pct}%"></i></div><p class="note">${lt.have} von ${E.LONG.minDays} Tagen · noch ${lt.need} ${lt.need === 1 ? 'Tag' : 'Tage'}</p>`, 'longtrends');
  }
  if (!lt.items.length) return '';
  const base = lt.have >= E.LONG.year ? '1 Jahr' : `seit ${E.monthLabel(lt.from.slice(0, 7), false)}`;
  const baseShort = lt.have >= E.LONG.year ? 'Jahr' : base;
  const items = [...lt.items].sort((a, b) => Number(b.sig) - Number(a.sig) || Math.abs(b.z) - Math.abs(a.z));
  const row = (x) => {
    const cls = !x.sig ? 'muted' : x.tone === 'good' ? 'up' : x.tone === 'bad' ? 'down' : '';
    const arrow = x.deltaText.startsWith('±') || x.deltaText === 'gleich' ? '•' : x.delta > 0 ? '▲' : '▼';
    // zweizeilig: Name + Änderung oben, beide Werte darunter (passt auch auf 320 px)
    return `<button class="lt-row${x.sig ? ' sig' : ''}" data-tab="${x.tab}"><span class="lt-l">${esc(x.label)}</span><span class="lt-d ${cls}">${arrow} ${esc(x.deltaText)}</span><span class="lt-s">3 Monate <b>${esc(x.nowText)}</b> · ${esc(baseShort)} ${esc(x.baseText)}</span></button>`;
  };
  const good = items.filter((x) => x.sig && x.tone === 'good').map((x) => x.label);
  const bad = items.filter((x) => x.sig && x.tone === 'bad').map((x) => x.label);
  const list = (xs) => (xs.length > 1 ? `${xs.slice(0, -1).join(', ')} und ${xs.at(-1)}` : xs[0]);
  const head = !lt.sig
    ? 'Alles im normalen Auf und Ab – keine deutliche Veränderung gegenüber dem Jahr.'
    : [good.length ? `Besser geworden: ${list(good)}.` : '', bad.length ? `Schlechter geworden: ${list(bad)}.` : '', lt.sig > good.length + bad.length ? 'Farbig = deutlich verändert.' : ''].filter(Boolean).join(' ');
  const vs = lt.have >= E.LONG.year ? 'letzte 3 Monate gegen das Jahr' : `letzte 3 Monate gegen alles ${esc(base)}`;
  return `<section class="card longtrends"><h2>Langzeit-Trends<small>${vs}</small></h2>
    <p class="lt-head">${esc(head)}</p>
    <div class="lt-list">${items.map(row).join('')}</div>
    ${note(`Deutlich (farbig) ab einem halben Streuungsmaß deiner Wochenschnitte, grau = normales Auf und Ab.${lt.have < E.LONG.year ? ` Ehrlich gesagt: Deine Daten reichen erst bis ${esc(E.monthLabel(lt.from.slice(0, 7)))} zurück – das „Jahr“ ist noch kürzer.` : ''}`)}
  </section>`;
}

/** Monatsrückblick mit Archiv: Standard ist der letzte ganze Monat. */
function monthRecapCard(m) {
  const months = memo('months', () => E.recapMonths(m));
  if (!months.length) return '';
  const lastDate = m.days[m.days.length - 1].date;
  const running = months[0] === lastDate.slice(0, 7) && E.addDays(lastDate, 1).slice(0, 7) === months[0];
  const ym = months.includes(state.recapYm) ? state.recapYm : running && months[1] ? months[1] : months[0];
  const r = memo(`month|${ym}`, () => E.monthRecap(m, ym, { journal: journal() }));
  if (!r) return '';
  const thisYear = lastDate.slice(0, 4);
  const chipName = (x) => `${E.MONTHS[Number(x.slice(5, 7)) - 1].slice(0, 3)}${x.slice(0, 4) === thisYear ? '' : ` ${x.slice(2, 4)}`}`;
  const chips = months
    .slice(0, 13)
    .map((x) => `<button class="qchip ${x === ym ? 'on' : ''}" data-act="recap-month" data-ym="${x}" aria-pressed="${x === ym}" aria-label="${esc(E.monthLabel(x))}">${esc(chipName(x))}</button>`)
    .join('');
  const goto = (date) => (m.index[date] != null ? `data-goto="${m.index[date]}"` : '');
  const zoneSum = r.green + r.yellow + r.red;
  const zones = zoneSum
    ? `<div class="mr-zones" aria-hidden="true"><i class="g" style="flex:${r.green}"></i><i class="y" style="flex:${r.yellow}"></i><i class="r" style="flex:${r.red}"></i></div>
       <p class="mr-zl"><span class="up">${r.green} grün</span> · <span style="color:var(--yellow)">${r.yellow} gelb</span> · <span class="down">${r.red} rot</span></p>`
    : '';
  const bike = r.sports.find((s) => s.kind === 'bike' && s.km >= 1);
  const tiles = [
    tile('Grüne Tage', String(r.green), '', `von ${r.nights} ${r.nights === 1 ? 'Tag' : 'Tagen'}`),
    tile('Training', r.sessions ? E.fmtDur(r.hours * 60) : '0', r.sessions ? 'Std.' : '', `${r.sessions} ${r.sessions === 1 ? 'Einheit' : 'Einheiten'}`),
    bike ? tile('Rad', int(bike.km), 'km', bike.elev >= 1 ? `${int(bike.elev)} Hm` : `${bike.n} Fahrten`) : tile('Schlaf', r.sleep == null ? '–' : E.fmtDur(r.sleep), r.sleep == null ? '' : 'Std.', 'im Schnitt'),
  ].join('');
  const sports = r.sports.length
    ? `<div class="mr-sports">${r.sports
        .map((s) => `<div class="mr-sp"><span>${esc(s.label)}</span><b>${E.fmtDur(s.hours * 60)} Std.</b><span class="muted">${s.n}× ${s.km >= 1 ? `· ${int(s.km)} km` : ''}${s.elev >= 1 ? ` · ${int(s.elev)} Hm` : ''}</span></div>`)
        .join('')}</div>`
    : '';
  const days = [
    r.bestNight ? `<button class="mr-day" ${goto(r.bestNight.date)}><span class="ic" style="color:var(--sleep)">${I.sleep}</span><span><b>Beste Nacht</b><span>${esc(E.dayLabel(r.bestNight.date))} · ${isNum(r.bestNight.score) ? `Schlaf-Score ${r.bestNight.score}` : `${E.fmtDur(r.bestNight.sleepMin)} Std.`}</span></span></button>` : '',
    r.hardest ? `<button class="mr-day" ${goto(r.hardest.date)}><span class="ic" style="color:var(--strain)">${I.strain}</span><span><b>Härtester Tag</b><span>${esc(E.dayLabel(r.hardest.date))} · Strain ${de1(r.hardest.strain)}</span></span></button>` : '',
  ].join('');
  const tops = [...r.records.map((x) => `${x.label}: ${x.text}`), ...r.bests.map((x) => x.text)];
  const best = tops.length ? `<ul class="mr-best">${tops.slice(0, 4).map((t) => `<li><span class="ic">${I.trophy}</span>${esc(t)}</li>`).join('')}</ul>` : '';
  const cmp = r.prev
    ? `<table class="cmp-table mr-cmp"><tr><th></th><th>${esc(E.MONTHS[Number(r.ym.slice(5, 7)) - 1].slice(0, 3))}</th><th>${esc(E.MONTHS[Number(r.prev.ym.slice(5, 7)) - 1].slice(0, 3))}</th><th></th></tr>${r.rows
        .filter((x) => x.cur != null)
        .map((x) => `<tr><td>${esc(x.label)}</td><td>${esc(x.curText)}</td><td class="muted">${esc(x.prevText)}</td><td class="${x.delta == null || x.tone === 'flat' ? 'muted' : x.tone}">${x.delta == null ? '' : x.delta > 0 ? '▲' : x.delta < 0 ? '▼' : '•'}</td></tr>`)
        .join('')}</table>`
    : '<p class="muted small">Vergleich mit dem Vormonat ab dem zweiten Monat mit Daten.</p>';
  const life = r.lifestyle ? `<p class="mr-life ${r.lifestyle.good === true ? 'up' : ''}"><span class="ic">${I.journal}</span><span>${esc(r.lifestyle.text)}</span></p>` : '';
  return `<section class="card mrcard" id="monat"><h2>Monatsrückblick</h2>
    <div class="qchips mr-chips" role="group" aria-label="Monat wählen" data-hscroll>${chips}</div>
    <div class="mr-head"><b>${esc(r.label)}</b>${r.partial ? '<span class="mr-tag">läuft noch</span>' : r.from.slice(8) !== '01' ? `<span class="mr-tag">ab ${esc(E.dayLabel(r.from))}</span>` : ''}</div>
    ${zones}<div class="grid mr-tiles">${tiles}</div>${sports}<div class="mr-days">${days}</div>${best}${cmp}${life}
  </section>`;
}

/** Jahresrückblick für das Jahr (ab 1. Dezember das laufende, sonst das vorige) – mindestens 3 Karten. */
function yearReviewFor(year) {
  const rv = memo(`year|${year}`, () => E.yearReview(state.model, year, { journal: journal(), profile: profile() }));
  return rv && rv.cards.length >= 3 ? rv : null;
}

/** Einstieg in den Jahresrückblick (Trends). */
function yearCard() {
  const y = E.reviewYear(todayIso());
  const rv = yearReviewFor(y);
  if (!rv) return '';
  return `<section class="card yrcard"><button class="yr-open" data-act="year-open" data-year="${y}"><span class="yr-k">Jahresrückblick</span><b>${esc(rv.title)}</b><span class="yr-s">${esc(rv.sub)} · ${rv.cards.length} Karten zum Durchwischen</span><span class="yr-go">Ansehen ${I.chevron}</span></button></section>`;
}

/** Zuletzt geöffneter Jahresrückblick (die Demo merkt es sich nur für sich). */
const yearSeen = () => (state.demo ? state.demoYearSeen ?? null : ls.get(LS.yearSeen, null));

/** Hinweis auf „Heute“ im Dezember und Januar, bis du den Rückblick einmal geöffnet hast. */
function yearHintRow() {
  const today = todayIso();
  if (!E.reviewFresh(today)) return '';
  const y = E.reviewYear(today);
  if (yearSeen() === y) return '';
  const rv = yearReviewFor(y);
  if (!rv) return '';
  return `<section class="card slim yrhint">${rowLink(I.star, 'var(--sleep)', `${esc(rv.title)} ist da`, `Dein Jahresrückblick${rv.since ? ` ${esc(rv.sub)}` : ''} – ${rv.cards.length} Karten zum Durchwischen`, `data-act="year-open" data-year="${y}"`)}</section>`;
}

// --- Story „Dein 2026“: Vollbild-Karten zum Wischen

let story = null; // { el, review, idx, busy, share }
const STORY_IC = { train: () => I.lift, bike: () => I.bike, sleep: () => I.sleep, heart: () => I.heart, age: () => I.recovery, ill: () => I.thermo, green: () => I.flame, life: () => I.journal };

function storyFazitHtml(rv = story?.review, busy = !!story?.busy) {
  if (!rv) return '';
  const f = Coach.cachedYearFazit(rv);
  if (f) return `<div class="st-fazit"><span class="st-fk">Fazit vom Coach</span><p>${esc(f.fazit)}</p><p class="st-vs"><b>Fürs neue Jahr:</b> ${esc(f.vorsatz)}</p></div>`;
  if (busy) return '<div class="st-fazit busy"><span class="st-fk">Fazit vom Coach</span><p>Der Coach schreibt …</p></div>';
  if (!Coach.aiEnabled()) return '';
  return `<button class="st-btn ghost" data-st="fazit">${I.coach}<span>Fazit vom Coach<small>kostet ein paar Cent über deinen Claude-Schlüssel</small></span></button>`;
}

function storyHtml(rv) {
  const n = rv.cards.length;
  const slide = (c, k) => `<section class="st-card k-${c.key}${c.tone ? ` ${c.tone}` : ''}" aria-roledescription="Karte" aria-label="${k + 1} von ${n}: ${esc(c.title)}">
      <div class="st-in">
        <span class="st-ic">${(STORY_IC[c.key] || (() => I.star))()}</span>
        <span class="st-kick">${esc(c.title)}</span>
        <b class="st-big">${esc(c.big)}</b>
        <span class="st-unit">${esc(c.unit)}</span>
        <p class="st-sub">${esc(c.sub)}</p>
        ${k === n - 1 ? `<div class="st-end"><div class="st-fz">${storyFazitHtml(rv, false)}</div><button class="st-btn" data-st="share">${I.share}<span>Als Bild teilen<small>ohne Gesundheits-Rohwerte</small></span></button></div>` : ''}
      </div>
    </section>`;
  return `<header class="st-top">
      <div class="st-prog">${rv.cards.map((_, k) => `<i class="${k === 0 ? 'on' : ''}"></i>`).join('')}</div>
      <div class="st-bar"><span class="st-title"><b>${esc(rv.title)}</b> · ${esc(rv.sub)}</span>
        <button class="st-x" data-st="share" aria-label="Als Bild teilen">${I.share}</button>
        <button class="st-x" data-st="close" aria-label="Schließen">${I.close}</button></div>
    </header>
    <div class="st-track" tabindex="-1">${rv.cards.map(slide).join('')}</div>
    <div class="st-sharebox" hidden></div>`;
}

function storyGo(k) {
  if (!story) return;
  const track = story.el.querySelector('.st-track');
  const n = story.review.cards.length;
  const to = Math.max(0, Math.min(n - 1, k));
  track.scrollTo({ left: to * track.clientWidth, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
  storySync(to);
}

function storySync(idx) {
  if (!story || idx === story.idx) return;
  story.idx = idx;
  story.el.querySelectorAll('.st-prog i').forEach((x, k) => x.classList.toggle('on', k <= idx));
}

function storyKey(e) {
  if (!story) return;
  if (e.key === 'Escape') return story.el.querySelector('.st-sharebox:not([hidden])') ? storyShareClose() : closeStory();
  if (e.key === 'ArrowRight') storyGo(story.idx + 1);
  else if (e.key === 'ArrowLeft') storyGo(story.idx - 1);
}

/** Öffnet „Dein <Jahr>“ als Vollbild-Story (merkt sich, dass du ihn gesehen hast). */
function openStory(year = E.reviewYear(todayIso())) {
  const rv = yearReviewFor(year);
  if (!rv) return toast('Für den Jahresrückblick fehlen noch Daten.');
  closeStory();
  if (state.demo) state.demoYearSeen = year;
  else ls.set(LS.yearSeen, year);
  const el = document.createElement('div');
  el.id = 'story';
  el.className = 'story';
  el.setAttribute('role', 'dialog');
  el.setAttribute('aria-modal', 'true');
  el.setAttribute('aria-label', `${rv.title} – Jahresrückblick`);
  el.innerHTML = U.nbspUnits(storyHtml(rv));
  document.body.append(el);
  document.documentElement.classList.add('story-open');
  story = { el, review: rv, idx: 0, busy: false, share: null };
  const track = el.querySelector('.st-track');
  let raf = 0;
  track.addEventListener('scroll', () => {
    cancelAnimationFrame(raf);
    raf = requestAnimationFrame(() => storySync(Math.round(track.scrollLeft / Math.max(1, track.clientWidth))));
  }, { passive: true });
  el.addEventListener('click', onStoryClick);
  document.addEventListener('keydown', storyKey);
  el.querySelector('.st-x[data-st="close"]').focus({ preventScroll: true });
  if (state.view === 'main' && state.tab === 'heute') render(); // Hinweis auf „Heute“ verschwindet
}

function closeStory() {
  if (!story) return;
  document.removeEventListener('keydown', storyKey);
  if (story.share?.url) URL.revokeObjectURL(story.share.url);
  story.el.remove();
  story = null;
  document.documentElement.classList.remove('story-open');
}

async function onStoryClick(e) {
  if (!story) return;
  const b = e.target.closest('[data-st]');
  if (b) {
    const act = b.dataset.st;
    if (act === 'close') return closeStory();
    if (act === 'share') return storyShare();
    if (act === 'share-go') return storyShareGo();
    if (act === 'share-close') return storyShareClose();
    if (act === 'fazit') return storyFazit();
    return;
  }
  // Antippen: linkes Drittel zurück, sonst weiter (wie bei Stories gewohnt)
  const box = e.target.closest('.st-sharebox');
  if (box) {
    if (e.target === box) storyShareClose(); // neben die Vorschau getippt
    return;
  }
  if (e.target.closest('.st-top, .st-fazit, a, button')) return;
  const w = story.el.clientWidth;
  storyGo(story.idx + (e.clientX < w / 3 ? -1 : 1));
}

async function storyFazit() {
  const rv = story?.review;
  if (!rv || story.busy) return;
  if (!Coach.aiEnabled()) return toast(Coach.AI_OFF_MSG);
  if (Coach.viaApp()) {
    // Das Übergabe-Blatt liegt unter der Story: erst schließen, das Fazit steht danach im Rückblick
    closeStory();
    try {
      await Coach.yearFazit(rv);
      toast('Fazit gespeichert – du siehst es im Rückblick.');
    } catch (err) {
      if (!err?.cancelled) toast(err?.message || 'Das Fazit ging gerade nicht.');
    }
    return;
  }
  if (!Coach.coachConfig().apiKey) {
    closeStory();
    return openSheet({ type: 'setup-coach' });
  }
  story.busy = true;
  const box = () => story?.el.querySelector('.st-fz');
  box() && (box().innerHTML = storyFazitHtml());
  try {
    await Coach.yearFazit(rv);
  } catch (err) {
    toast(err?.message || 'Das Fazit ging gerade nicht – bitte später nochmal.');
  }
  if (!story) return;
  story.busy = false;
  box() && (box().innerHTML = U.nbspUnits(storyFazitHtml()));
}

// --- Teilen als Bild: nur grobe Erfolge (E.shareLines), keine Gesundheits-Rohwerte

/** Zeichnet das Teilen-Bild (1080 × 1350) aus den freigegebenen Zeilen. */
function drawShareCard(lines, { since = false } = {}) {
  const [title, ...rest] = lines;
  const sub = since ? rest.shift() : '';
  const W = 1080;
  const H = 1350;
  const cv = document.createElement('canvas');
  cv.width = W;
  cv.height = H;
  const g = cv.getContext('2d');
  const bg = g.createLinearGradient(0, 0, W, H);
  bg.addColorStop(0, '#0d0f14');
  bg.addColorStop(1, '#1d1533');
  g.fillStyle = bg;
  g.fillRect(0, 0, W, H);
  const glow = (x, y, r, c) => {
    const rg = g.createRadialGradient(x, y, 0, x, y, r);
    rg.addColorStop(0, c);
    rg.addColorStop(1, 'rgba(0,0,0,0)');
    g.fillStyle = rg;
    g.fillRect(0, 0, W, H);
  };
  glow(880, 220, 520, 'rgba(154,134,255,0.35)');
  glow(160, 1180, 560, 'rgba(22,236,6,0.16)');
  const font = (w, px) => `${w} ${px}px "Puls Display", "Barlow Condensed", "Helvetica Neue", Arial, sans-serif`;
  g.textBaseline = 'alphabetic';
  g.fillStyle = 'rgba(255,255,255,0.6)';
  g.font = font(700, 40);
  g.fillText('P U L S', 96, 130);
  g.fillStyle = '#ffffff';
  g.font = font(700, 150);
  g.fillText(title, 96, 330);
  let y = 330;
  if (sub) {
    g.fillStyle = 'rgba(255,255,255,0.62)';
    g.font = font(600, 56);
    g.fillText(sub, 100, (y += 84));
  }
  y += 70;
  const max = W - 156 - 96;
  g.font = font(600, 64);
  for (const line of rest.slice(0, 7)) {
    // Zu lang: auf zwei Zeilen umbrechen
    const words = line.split(' ');
    const out = [''];
    for (const w of words) {
      const t = out[out.length - 1] ? `${out[out.length - 1]} ${w}` : w;
      if (g.measureText(t).width > max && out[out.length - 1]) out.push(w);
      else out[out.length - 1] = t;
    }
    y += 104;
    g.fillStyle = '#9a86ff';
    g.beginPath();
    g.arc(118, y - 22, 12, 0, Math.PI * 2);
    g.fill();
    g.fillStyle = '#ffffff';
    out.slice(0, 2).forEach((t, k) => g.fillText(t, 156, y + k * 72));
    y += (Math.min(2, out.length) - 1) * 72;
  }
  g.fillStyle = 'rgba(255,255,255,0.5)';
  g.font = font(600, 40);
  g.fillText('Mein Jahr mit Puls', 96, H - 96);
  return cv;
}

/** Teilen: erst Vorschau zeigen – geteilt wird nur auf deinen Tipp. */
async function storyShare() {
  if (!story) return;
  const rv = story.review;
  const lines = E.shareLines(rv);
  // Schrift der App fürs Bild laden (ohne: Systemschrift)
  await Promise.all(['700 150px "Puls Display"', '600 64px "Puls Display"'].map((f) => Promise.resolve(document.fonts?.load?.(f)).catch(() => null)));
  if (!story) return;
  const cv = drawShareCard(lines, { since: !!rv.since });
  const blob = await new Promise((res) => cv.toBlob(res, 'image/png'));
  if (!story) return;
  if (!blob) return toast('Das Bild ließ sich nicht erstellen.');
  if (story.share?.url) URL.revokeObjectURL(story.share.url);
  story.share = { blob, url: URL.createObjectURL(blob), name: `puls-${rv.year}.png` };
  const box = story.el.querySelector('.st-sharebox');
  box.innerHTML = `<div class="st-sh-in" role="dialog" aria-label="Bild teilen"><img src="${story.share.url}" alt="Vorschau: ${esc(lines.join(', '))}"><p class="muted small">Im Bild stehen nur grobe Erfolge – keine Werte wie Ruhepuls, HRV, Puls-Alter, Infekte oder dein Tagebuch.</p><button class="st-btn" data-st="share-go">${I.share}<span>Teilen</span></button><button class="st-btn ghost" data-st="share-close"><span>Abbrechen</span></button></div>`;
  box.hidden = false;
}

function storyShareClose() {
  const box = story?.el.querySelector('.st-sharebox');
  if (box) box.hidden = true;
}

async function storyShareGo() {
  const sh = story?.share;
  if (!sh) return;
  const file = new File([sh.blob], sh.name, { type: 'image/png' });
  try {
    if (navigator.canShare?.({ files: [file] })) {
      await navigator.share({ files: [file], title: story.review.title });
      storyShareClose();
      return;
    }
  } catch (err) {
    if (err?.name === 'AbortError') return;
  }
  // Kein Teilen-Menü (z. B. am Rechner): Bild herunterladen
  const a = document.createElement('a');
  a.href = sh.url;
  a.download = sh.name;
  document.body.append(a);
  a.click();
  a.remove();
  storyShareClose();
  toast('Bild gespeichert.');
}

function calendarCard(m) {
  const last = m.days.length - 1;
  const lastDate = m.days[last].date;
  const offset = (E.weekday(lastDate) + 6) % 7;
  const total = 5 * 7;
  const startDate = E.addDays(lastDate, -(total - 7 + offset));
  const cells = [];
  for (let k = 0; k < total; k++) {
    const date = E.addDays(startDate, k);
    if (date > lastDate) {
      cells.push('<span class="cal empty"></span>');
      continue;
    }
    const idx = m.index[date];
    if (idx == null) {
      cells.push(`<span class="cal none"><span>${Number(date.slice(8))}</span></span>`);
      continue;
    }
    const d = m.days[idx];
    const tr = T.sessionsOn(d, T.effectiveLabels(m, splitLabels()).map);
    const mark = tr.length ? `<em class="k-${tr[0].kind}">${esc(tr[0].short || tr[0].label)}${tr.length > 1 ? '+' : ''}</em>` : '';
    cells.push(`<button class="cal ${d.zone ? 'z' : 'none'} ${idx === state.sel ? 'on' : ''}" data-goto="${idx}"${d.zone ? ` style="--z:${zoneColor(d.zone)}"` : ''}><span>${Number(date.slice(8))}</span>${d.recovery != null ? `<small>${d.recovery}</small>` : ''}${mark}</button>`);
  }
  return card('Kalender · Recovery und Training', `<div class="calgrid">${['Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa', 'So'].map((x) => `<span class="calh">${x}</span>`).join('')}${cells.join('')}</div>`);
}

function journalListCard(m) {
  const j = journal();
  const last = m.days.length - 1;
  const rows = [];
  for (let k = last - 1; k >= Math.max(0, last - 7); k--) {
    const date = m.days[k].date;
    const a = j[date];
    const yes = a?._done ? questions().filter((q) => a[q.id]).map((q) => q.label) : null;
    rows.push(`<button class="jrow" data-act="journal" data-date="${date}"><span class="jd">${wdShort(date)} ${shortDate(date)}</span><span class="jt ${yes ? '' : 'muted'}">${yes ? esc(yes.join(' · ') || 'Nichts Besonderes') : 'offen – antippen'}</span><span class="go">›</span></button>`);
  }
  return card('Morgen-Check · letzte Tage', rows.join(''));
}

// ------------------------------------------------------------------ Coach (Chat)

const coachApp = {
  model: () => state.model,
  journal,
  trainingOpts: () => ({ labels: splitLabels(), feel: feelOn(state.model.days[state.model.days.length - 1].date), sick: sickFor(state.model.days.length - 1) }),
  reportExtra,
  saveJournal: (date, answers) => saveJournal(date, answers),
  saveSettings: (patch) => {
    const user = { ...ls.get(LS.settings, {}), ...patch };
    ls.set(LS.settings, user);
    analyzeStore(state.store, user);
    queueStateSync(); // Widget und Benachrichtigungen rechnen mit denselben Einstellungen
  },
  profile,
  foodBlock: () => Food.foodBlock(foodList(), todayIso(), foodPlan(todayIso()), { sex: state.model?.settings?.sex, diet: profile().diet, openDay: openFoodDay() }),
  saveProfile: (patch) => {
    ls.set(LS.profile, { ...profile(), ...patch });
  },
  changed: () => {},
};

/** Was der Coach für seine Vorschläge wissen muss (Essen und „angeschlagen“ liegen nur auf dem Gerät). */
function coachOpts() {
  const m = state.model;
  const last = m.days.length - 1;
  return {
    meals: Food.mealsOn(foodList(), todayIso()).length,
    illLevel: safe(() => E.illnessRisk(m, last, { feel: feelOn(m.days[last].date), journal: journal() }).level, null),
    now: new Date(),
  };
}
const askChip = (q, act = '') => `<button class="qchip" ${act || `data-ask="${esc(q)}"`}>${esc(q)}</button>`;

/** Ohne Schlüssel: ein Beispiel-Gespräch, damit klar ist, was der Coach kann. */
function coachExample() {
  const q = state.chatDraft;
  state.chatDraft = '';
  const sugg = safe(() => Coach.suggestions(state.model, coachOpts()), Coach.SUGGESTIONS.slice(0, 3));
  return `<div class="chat">
      <p class="chat-note">Beispiel – so sieht ein Gespräch mit deinem Coach aus:</p>
      <div class="msg user">Soll ich heute trainieren?</div>
      <div class="msg bot"><p><b>Ja, aber locker.</b> Deine Recovery ist gelb (58 %), deine HRV liegt 6 % unter deinem Normal und dir fehlen 2 Std. Schlaf aus den letzten Nächten.</p><ul><li><b>Training:</b> Pull mit 20 % weniger Volumen, 2–3 Wiederholungen in Reserve.</li><li><b>Schlaf:</b> heute um 22:15 ins Bett.</li></ul><p>Soll ich dir den Rest der Woche planen?</p></div>
    </div>
    <section class="card coach-empty">
      <div class="bigic">${I.coach}</div>
      <h3>Dein persönlicher Coach</h3>
      <p class="muted">Frag alles zu Training, Schlaf, Erholung und Essen – der Coach kennt deine Daten der letzten 90 Tage.${q ? ` Deine Frage „${esc(q)}“ beantwortet er, sobald er aktiv ist.` : ''}</p>
      <div class="suggest center">${sugg.map((x) => askChip(x, 'data-act="setup-coach"')).join('')}</div>
      <button class="btn" data-act="setup-coach" style="margin-top:16px">Coach aktivieren</button>
    </section>`;
}

// Aktionen, die Claude fragen – mit ausgeschalteten KI-Funktionen kommt nur ein Hinweis, keine Anfrage und kein Fehler
const AI_ACTS = new Set(['report-refresh', 'food-text', 'food-text-go', 'food-retry', 'food-fix', 'food-answer', 'recipe-fridge', 'recipe-ideas', 'recipe-go', 'recipe-retry', 'chat-new']);
function aiBlocked(act) {
  if (!AI_ACTS.has(act) || Coach.aiEnabled()) return false;
  toast(Coach.AI_OFF_MSG);
  return true;
}
/** KI-Modus wechseln: direkt (Schlüssel), über die Claude-App (Abo, auch Pro) oder aus. Der Schlüssel bleibt immer gespeichert. */
const AI_MODE_TEXT = {
  api: ['Direkt', 'Mit deinem Schlüssel aus der Claude-Konsole – alles automatisch, auch der Tagesbericht. Kostet API-Guthaben (bei Max und Ultra monatlich inklusive).'],
  app: ['Claude-App', 'Mit deinem Claude-Abo, auch Pro: Puls kopiert die Anfrage mit deinen Daten, du fügst sie in der Claude-App ein und Claudes Antwort wieder hier. Kein API-Guthaben nötig.'],
  off: ['Aus', 'Puls fragt Claude nicht und zeigt dazu keine Fehler. Alle anderen Auswertungen laufen weiter.'],
};
function setAi(on) {
  setAiMode(on ? (Coach.coachConfig().lastMode || 'api') : 'off');
}
function setAiMode(mode) {
  const prev = Coach.aiMode();
  if (mode === prev) return;
  Coach.setAiMode(mode);
  if (mode !== 'off') Coach.saveCoachConfig({ lastMode: mode });
  if (state.chat?.error) state.chat = { ...state.chat, error: '' };
  reportRun.error = null;
  const key = !!Coach.coachConfig().apiKey;
  toast(
    mode === 'off'
      ? 'KI-Funktionen aus – Puls fragt Claude nicht mehr.'
      : mode === 'app'
        ? 'Über die Claude-App – läuft mit deinem Abo.'
        : key || state.demo
          ? 'Direkt mit deinem Schlüssel.'
          : 'Direkt – jetzt noch deinen Schlüssel eintragen.',
  );
  render();
}

// ---------------------------------------------------------------- Über die Claude-App (Modus für Pro)
// Puls stellt die Anfrage mit allen Daten zusammen, du fügst sie in der Claude-App ein und Claudes Antwort hier.
// Danach läuft alles wie mit Schlüssel: Mahlzeit, Bericht, Rezepte und Fazit landen an derselben Stelle.

const CLAUDE_NEW = 'https://claude.ai/new';

/** Wird von coach.js aufgerufen: Blatt zeigen und warten, bis eine gültige Antwort eingefügt ist. */
function handoffAsk({ kind, title, prompt, photo, check }) {
  cancelHandoff();
  return new Promise((resolve, reject) => {
    state.handoff = { kind, title, prompt, photo, check, resolve, reject, error: '', copied: false };
    openSheet({ type: 'handoff', key: kind });
  });
}
Coach.setHandoff(handoffAsk);

/** Coach-Frage über die Claude-App: nur kopieren und öffnen, die Unterhaltung läuft in Claude weiter. */
function chatViaApp(question) {
  const q = String(question || '').trim();
  if (!state.model || state.model.empty) return toast('Noch keine Daten für den Coach.');
  const prompt = safe(() => Coach.chatHandoff(q || 'Wie bin ich heute drauf, und was ist heute am wichtigsten?', coachApp), '');
  if (!prompt) return toast('Die Frage ließ sich gerade nicht vorbereiten.');
  cancelHandoff();
  state.handoff = { kind: 'chat', title: 'Coach', prompt, photo: false, check: null, resolve: null, reject: null, error: '', copied: false, question: q };
  openSheet({ type: 'handoff', key: 'chat' });
}

/** Offene Übergabe abbrechen (Blatt zu, anderes Blatt, neue Übergabe) – die wartende Funktion bekommt „abgebrochen“. */
function cancelHandoff() {
  const h = state.handoff;
  if (!h) return;
  state.handoff = null;
  if (h.reject) {
    const err = new Error('Abgebrochen.');
    err.cancelled = true;
    h.reject(err);
  }
}

/** Text in die Zwischenablage – zuerst die moderne Schnittstelle, sonst der alte Weg über ein Textfeld. */
async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.cssText = 'position:fixed;top:0;left:0;opacity:0';
      document.body.appendChild(ta);
      ta.select();
      ta.setSelectionRange(0, text.length);
      const ok = document.execCommand('copy');
      ta.remove();
      return ok;
    } catch {
      return false;
    }
  }
}

function handoffCopy() {
  const h = state.handoff;
  if (!h) return;
  // Kopieren startet noch im Tipp (iOS verlangt das), Claude öffnet gleich danach
  copyText(h.prompt).then((ok) => {
    if (state.handoff !== h) return;
    h.copied = ok;
    h.manual = !ok;
    if (!ok) h.error = 'Kopieren hat nicht geklappt – markiere den Text unten und kopiere ihn von Hand.';
    renderSheet(true);
  });
  window.open(CLAUDE_NEW, '_blank', 'noopener');
}

async function handoffPaste() {
  const h = state.handoff;
  if (!h) return;
  try {
    const text = await navigator.clipboard.readText();
    const box = document.getElementById('ho-answer');
    if (box) box.value = text;
    handoffSubmit(text);
  } catch {
    h.error = 'Einfügen ging nicht automatisch – tippe lange ins Feld und wähle „Einsetzen“.';
    renderSheet(true);
  }
}

function handoffSubmit(text) {
  const h = state.handoff;
  if (!h?.check) return;
  const t = String(text ?? document.getElementById('ho-answer')?.value ?? '');
  if (!t.trim()) {
    h.error = 'Füge zuerst Claudes Antwort ein.';
    return renderSheet(true);
  }
  try {
    h.check(t);
  } catch (err) {
    h.error = err?.message || 'Die Antwort ließ sich nicht lesen.';
    return renderSheet(true);
  }
  state.handoff = null;
  closeSheet();
  h.resolve();
}

function handoffBody() {
  const h = state.handoff;
  if (!h) return '<p class="muted">Nichts mehr offen.</p><button class="btn ghost" data-act="sheet-close">Schließen</button>';
  const chat = h.kind === 'chat';
  const err = h.error ? `<p class="error">${esc(h.error)}</p>` : '';
  const attach = h.photo ? ' Häng das Foto an (<b>+</b> → Kamera oder Fotos),' : '';
  const steps = [
    `<li><b>Kopieren und Claude öffnen.</b> Puls kopiert ${chat ? 'deine Frage mit allen Daten' : 'den Auftrag mit allen Daten'}.${h.copied ? ' <span class="up">Kopiert ✓</span>' : ''}</li>`,
    `<li><b>In Claude:</b>${attach} tippe ins Textfeld → <b>Einsetzen</b> → senden.</li>`,
    chat ? '<li>Lies die Antwort in Claude und frag dort einfach weiter.</li>' : '<li><b>Zurück in Puls:</b> unter Claudes Antwort aufs Kopier-Symbol tippen, dann hier einfügen.</li>',
  ];
  const manual = h.manual ? `<label class="field"><span>Auftrag (zum Kopieren)</span><textarea readonly rows="4">${esc(h.prompt)}</textarea></label>` : '';
  const answer = chat
    ? '<button class="btn ghost" data-act="sheet-close">Fertig</button>'
    : `<label class="field"><span>Claudes Antwort</span><textarea id="ho-answer" rows="4" placeholder="Hier einfügen"></textarea></label>
      <div class="illq-btns"><button class="btn" data-act="ho-go">Übernehmen</button><button class="btn ghost" data-act="ho-paste">Einfügen</button></div>
      <button class="linkbtn" data-act="sheet-close">Abbrechen</button>`;
  return `<h3>${esc(h.title)}</h3><p class="cardsub">über die Claude-App · mit deinem Claude-Abo</p>
    ${h.question ? `<p class="small">„${esc(h.question)}“</p>` : ''}
    <ol class="ho-steps">${steps.join('')}</ol>
    <button class="btn" data-act="ho-copy">Kopieren & Claude öffnen</button>
    ${manual}${err}${answer}`;
}

/** KI-Funktionen ausgeschaltet: kein Chat, kein Beispiel – nur der Weg zurück zum Schalter. */
function coachOff() {
  return `<section class="card coach-empty">
      <div class="bigic">${I.coach}</div>
      <h3>KI-Funktionen ausgeschaltet</h3>
      <p class="muted">Coach, Tagesbericht, Foto-Analyse und Rezepte sind aus. Puls fragt Claude nicht und zeigt dazu keine Fehler. Alle anderen Auswertungen laufen wie gewohnt.</p>
      <button class="btn" data-act="ai-on" style="margin-top:16px">Wieder einschalten</button>
    </section>`;
}

/** Coach über die Claude-App: Frage stellen, Puls packt deine Daten dazu, die Unterhaltung läuft in Claude. */
function coachViaApp() {
  const sugg = safe(() => Coach.suggestions(state.model, coachOpts()), Coach.SUGGESTIONS.slice(0, 3));
  const draft = state.chatDraft || '';
  state.chatDraft = '';
  return `<div class="chat" id="chat">
      <div class="msg bot"><p><b>Frag mich über die Claude-App.</b> Puls packt deine aktuellen Werte, Wochen und Angaben zu deiner Frage – du fügst alles in Claude ein und sprichst dort mit mir weiter. Läuft über dein Claude-Abo (auch Pro).</p></div>
      <div class="suggest">${sugg.map((q) => askChip(q)).join('')}</div>
    </div>
    <form class="composer" data-form="ask">
      <textarea id="askbox" rows="1" placeholder="Deine Frage an den Coach …" enterkeyhint="send">${esc(draft)}</textarea>
      <button class="sendbtn" type="submit" aria-label="In Claude fragen">${I.send}</button>
    </form>`;
}

function viewCoach() {
  if (!Coach.aiEnabled()) return coachOff();
  if (Coach.viaApp()) return coachViaApp();
  const cfg = Coach.coachConfig();
  if (!cfg.apiKey) return coachExample();
  const chat = Coach.loadChat();
  const msgs = Coach.visibleMessages(chat);
  const opts = safe(coachOpts, {});
  const bubbles = msgs.map((m) => (m.role === 'user' ? `<div class="msg user">${esc(m.text)}</div>` : `<div class="msg bot">${Coach.md(m.text)}</div>`)).join('');
  const sugg = safe(() => Coach.suggestions(state.model, opts), Coach.SUGGESTIONS.slice(0, 3));
  const welcome = `<div class="msg bot"><p>Hi! Ich kenne deine Garmin-Daten und deine Recovery. Frag mich einfach – zum Beispiel:</p></div>
    <div class="suggest">${sugg.map((q) => askChip(q)).join('')}</div>`;
  const live = state.chat.busy
    ? `<div class="msg bot" id="livebubble">${state.chat.stream ? Coach.md(state.chat.stream) : `<span class="typing"><i></i><i></i><i></i></span>`}${state.chat.status && !state.chat.stream ? `<p class="muted small">${esc(state.chat.status)}</p>` : ''}</div>`
    : '';
  const err = state.chat.error ? `<div class="msg err">${esc(state.chat.error)}</div>` : '';
  // Nach jeder Antwort zwei passende Folgefragen
  const asked = msgs.filter((x) => x.role === 'user').map((x) => x.text);
  const follow =
    !state.chat.busy && msgs.length && msgs[msgs.length - 1].role === 'assistant'
      ? `<div class="suggest follow">${safe(() => Coach.followUps(asked[asked.length - 1] || '', state.model, { ...opts, asked }), []).map((q) => askChip(q)).join('')}</div>`
      : '';
  const draft = state.chatDraft || '';
  state.chatDraft = '';
  return `<div class="chat" id="chat">${msgs.length ? '' : welcome}${bubbles}${live}${err}${follow}</div>
    <form class="composer" data-form="ask">
      <textarea id="askbox" rows="1" placeholder="Frag deinen Coach …" enterkeyhint="send">${esc(draft)}</textarea>
      <button class="sendbtn" type="submit" ${state.chat.busy ? 'disabled' : ''} aria-label="Senden">${I.send}</button>
    </form>`;
}

/** „Frag den Coach“ in den Karten: öffnet den Chat mit vorbelegter Frage (abschicken entscheidest du). */
const askLink = (q) => (!Coach.aiEnabled() ? '' : `<button class="asklink" data-coach-q="${esc(q)}">${I.coach}<span>Frag den Coach: ${esc(q)}</span></button>`);

function scrollChat() {
  requestAnimationFrame(() => window.scrollTo({ top: document.body.scrollHeight }));
}

const chatUi = {
  update() {
    if (state.tab === 'coach') {
      render();
      scrollChat();
    }
  },
  stream(text) {
    state.chat.stream = text;
    if (text) state.chat.status = '';
    const el = document.getElementById('livebubble');
    if (el && text) {
      el.innerHTML = Coach.md(text);
      scrollChat();
    }
  },
  status(text) {
    state.chat.status = text;
    if (state.tab === 'coach' && !state.chat.stream) render();
  },
};

async function askCoach(text) {
  const q = text.trim();
  if (Coach.viaApp()) return q ? chatViaApp(q) : null;
  if (!q || state.chat.busy) return;
  if (!state.model || state.model.empty) return toast('Noch keine Daten für den Coach.');
  state.chat = { busy: true, stream: null, status: '', error: '' };
  render();
  scrollChat();
  try {
    await Coach.ask(q, coachApp, chatUi);
  } catch (e) {
    state.chat.error = e.message;
  } finally {
    state.chat.busy = false;
    state.chat.stream = null;
    if (state.tab === 'coach') {
      render();
      scrollChat();
    }
  }
}

// ------------------------------------------------------------------ Sheets (Morgen-Check, Erklärungen, Einrichtung)

function openSheet(sheet) {
  if (sheet?.type !== 'handoff') cancelHandoff();
  state.sheet = sheet;
  renderSheet(true);
}
function closeSheet() {
  cancelHandoff();
  if (state.sheet?.type === 'backup' && !state.backup?.busy) state.backup = null; // Datei nicht im Speicher halten
  state.sheet = null;
  renderSheet(true);
}

/** Welches Blatt offen ist: Typ + Datum + Id (+ Nummer/Thema). */
const sheetKey = (sh) => (sh ? [sh.type, sh.date, sh.id, sh.idx, sh.key, sh.time].map((x) => x ?? '').join('|') : '');
let sheetShown = '';

/** Detailblätter hinter Recovery: Infekt-Modell, Puls-Alter, Stress, Gesundheits-Check (Erklärung steht direkt drin). */
function detailSheet(sh) {
  const m = state.model;
  if (!m || m.empty) return '';
  const close = '<button class="btn ghost" data-act="sheet-close" style="margin-top:14px">Schließen</button>';
  const why = (k) => `<p class="muted small sh-why">${INFO[k][1]}</p>`;
  const idx = sh.date != null && m.index[sh.date] != null ? m.index[sh.date] : state.sel;
  if (sh.type === 'ill-model') return `<h3>Dein Infekt-Modell</h3><p class="cardsub">So lernt Puls, wie sich ein Infekt bei dir ankündigt</p>${illModelBody(m) || '<p class="muted">Noch keine Daten.</p>'}${close}`;
  if (sh.type === 'age') return `<h3>Puls-Alter</h3><p class="cardsub">aus den letzten 30 Tagen</p>${ageBody(m) || '<p class="muted">Noch zu wenig Daten.</p>'}${why('age')}${close}`;
  if (sh.type === 'stress') {
    const d = m.days[idx];
    return `<h3>Stress-Monitor</h3><p class="cardsub">${esc(dayTitle(d.date))}</p>${stressBody(d) || '<p class="muted">Für diesen Tag hat die Uhr keinen Stress gemessen.</p>'}${why('stress')}${close}`;
  }
  return `<h3>Gesundheits-Check</h3><p class="cardsub">7 Tage gegen deine eigenen Werte</p>${healthTrendsBody(m, idx) || '<p class="muted">Noch zu wenig Daten.</p>'}${why('health')}${close}`;
}

/**
 * Blatt zeichnen. Ohne ``force`` nur, wenn ein anderes Blatt dran ist – so löschen Hintergrund-Neuaufbauten
 * (neue Daten, Abruf, Bericht) keine Eingaben. Mit ``force`` (Fortschritt, nach dem Speichern) wird neu gebaut,
 * Feldwerte, Chips, offene Abschnitte, Fokus und Cursor bleiben dabei erhalten.
 */
function renderSheet(force = false) {
  const sh = state.sheet;
  const key = sheetKey(sh);
  if (!force && key === sheetShown) return;
  const snap = sh && key === sheetShown ? snapFields(sheetEl) : null;
  sheetShown = key;
  holdMotion('sheet', !!sh); // solange ein Blatt offen ist, ruht alles dahinter
  if (!sh) {
    sheetEl.innerHTML = '';
    sheetEl.hidden = true;
    return;
  }
  let body = '';
  if (sh.type === 'journal') {
    const answers = journal()[sh.date] || {};
    const dayName = dayTitle(sh.date) === 'Gestern' ? 'gestern' : `am ${longDate(sh.date)}`;
    const t = answers._t || {};
    // Gefühl heute Morgen (freiwillig) steht oben – nur, wenn der Check zu heute Morgen gehört
    const fd = E.addDays(sh.date, 1);
    body = `<h3>Morgen-Check</h3>${fd === todayIso() ? feelBlock(fd) : ''}<p class="muted">Was war ${dayName}? Antippen, was passt.</p>
      <div class="lf-grid big">${questions().map((q) => `<button class="lf-btn qchip ${answers[q.id] ? 'on' : ''}" data-q="${q.id}"><span class="lf-ic">${lifeIcon(q.id)}${t[q.id]?.length ? `<b>${t[q.id].length}</b>` : ''}</span><span class="lf-l">${esc(Life.byId[q.id]?.ask || q.label)}</span>${t[q.id]?.length ? `<small>${t[q.id].join(' · ')}</small>` : ''}</button>`).join('')}<button class="lf-btn add" data-act="q-add"><span class="lf-ic">${I.plus}</span><span class="lf-l">Eigene Frage</span></button></div>
      <button class="btn" data-act="sheet-save">Speichern</button>
      <button class="btn ghost" data-act="sheet-none">Nichts davon</button>`;
  } else if (sh.type === 'logged') {
    const b = Life.byId[sh.id];
    body = `<div class="lg-head"><span class="lf-ic on">${lifeIcon(sh.id)}</span><div><h3>${esc(b.label)} · ${esc(sh.time)}</h3><p class="muted small">Eingetragen</p></div></div>
      <ul class="lg-list">${sh.lines.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>
      <p class="muted small">${esc(Life.why(sh.id))}</p>
      <button class="btn" data-act="sheet-close">Alles klar</button>
      <button class="btn ghost" data-act="life-undo" data-id="${sh.id}" data-t="${esc(sh.time)}" data-date="${esc(sh.date || '')}">Doch nicht – rückgängig</button>`;
  } else if (sh.type === 'lifetip') {
    const b = Life.byId[sh.id];
    body = `<div class="lg-head"><span class="lf-ic">${lifeIcon(sh.id)}</span><div><h3>${esc(b.label)}</h3><p class="muted small">Was das für dich heißt</p></div></div>
      ${sh.lines.length ? `<ul class="lg-list">${sh.lines.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>` : ''}
      <p class="muted small">${esc(Life.why(sh.id))}</p>
      <button class="btn" data-act="life-now" data-id="${sh.id}">Jetzt eintragen</button>
      <button class="btn ghost" data-act="sheet-close">Schließen</button>`;
  } else if (sh.type === 'lifemore') {
    const now = new Date();
    const cur = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
    body = `<h3>Eintragen</h3><p class="muted small">Für heute – auch mit anderer Uhrzeit, falls du es vergessen hast.</p>
      <label class="field"><span>Uhrzeit</span><input id="life-time" type="time" value="${cur}"></label>
      <div class="lf-grid big">${Life.BEHAVIORS.map((b) => `<button class="lf-btn" data-act="life-at" data-id="${b.id}"><span class="lf-ic">${lifeIcon(b.id)}</span><span class="lf-l">${esc(b.label)}</span></button>`).join('')}</div>
      <button class="btn ghost" data-act="sheet-close">Fertig</button>`;
  } else if (sh.type === 'info') {
    const [title, text] = INFO[sh.key] || ['', ''];
    body = `<h3>${title}</h3><p style="margin:10px 0 18px">${text}</p><button class="btn ghost" data-act="sheet-close">Verstanden</button>`;
  } else if (sh.type === 'setup-sync') {
    const gh = ghConfig();
    const url = `https://github.com/settings/personal-access-tokens/new?name=Puls+Sync&description=Startet+den+Garmin-Abruf+der+Puls-App&target_name=${encodeURIComponent((gh.repo || 'x/').split('/')[0])}&expires_in=365&actions=write`;
    body = `<h3>Automatisch aktualisieren</h3>
      <p class="muted">Damit Puls bei jedem Öffnen sofort neue Daten holt, braucht die App einen GitHub-Schlüssel, der nur den Abruf starten darf.</p>
      <ol class="steps">
        <li>Tippe auf <b>Schlüssel erstellen</b> – GitHub öffnet sich mit allem vorausgefüllt.</li>
        <li>Bei <b>Repository access</b>: <b>Only select repositories</b> → <b>puls</b> wählen.</li>
        <li>Ganz unten <b>Generate token</b>, dann den Schlüssel kopieren.</li>
        <li>Zurück zu Puls und hier einfügen.</li>
      </ol>
      <a class="btn ghost" href="${url}" target="_blank" rel="noopener">Schlüssel erstellen ↗</a>
      <input id="gh-token" type="password" autocomplete="off" placeholder="github_pat_…" value="${esc(gh.token)}" style="margin-top:10px">
      <button class="btn" data-act="save-sync">Speichern & testen</button>`;
  } else if (sh.type === 'handoff') {
    body = handoffBody();
  } else if (sh.type === 'setup-coach') {
    const cfg = Coach.coachConfig();
    body = `<h3>KI-Coach aktivieren</h3>
      <p class="muted">Der Coach nutzt Claude von Anthropic. Dafür brauchst du einen eigenen Schlüssel – er bleibt nur auf diesem iPhone.</p>
      <ol class="steps">
        <li>Tippe auf <b>Schlüssel erstellen</b> und melde dich an bzw. lege ein Konto an.</li>
        <li>Unter <b>Billing</b> etwas Guthaben aufladen (z. B. 5 €). Eine Frage kostet ca. 2–4 Cent.</li>
        <li><b>Create Key</b> tippen, Namen „Puls“ eingeben, Schlüssel kopieren.</li>
        <li>Hier einfügen.</li>
      </ol>
      <a class="btn ghost" href="https://console.anthropic.com/settings/keys" target="_blank" rel="noopener">Schlüssel erstellen ↗</a>
      <input id="coach-key" type="password" autocomplete="off" placeholder="sk-ant-…" value="${esc(cfg.apiKey)}" style="margin-top:10px">
      <button class="btn" data-act="save-coach">Speichern & testen</button>`;
  } else if (sh.type === 'breathe') {
    body = `<h3>Atemübung</h3><p class="muted small">4 Sekunden ein, 6 Sekunden aus – senkt Puls und Stress spürbar. 2 Minuten.</p>
      <div class="breath"><div class="breath-orb"></div><div class="breath-txt" id="breath-txt">Bereit</div></div>
      <div class="breath-time" id="breath-time">2:00</div>
      <button class="btn" data-act="breath-start" id="breath-btn">Start</button>
      <button class="btn ghost" data-act="sheet-close">Schließen</button>`;
  } else if (sh.type === 'sick-end') {
    body = sickEndBody();
  } else if (sh.type === 'goals') {
    body = goalsSheet();
  } else if (sh.type === 'act') {
    const d = (sh.date && state.model.days[state.model.index[sh.date]]) || state.model.days[state.sel];
    const a = d?.acts[sh.idx];
    if (a) body = actSheet(d, a, sh.idx);
  } else if (['food-wait', 'food-text', 'meal', 'recipe-ask', 'recipes'].includes(sh.type)) {
    body = foodSheet(sh);
  } else if (sh.type === 'sport-pick') {
    const a = findAct(sh.id, sh.date);
    if (a) {
      const garmin = a.typeGarmin ?? a.type;
      const cur = a.type;
      body = `<h3>Welche Sportart war das?</h3>
        <p class="muted small">Garmin hat „${esc(Sp.sportLabel({ type: garmin }))}“ gespeichert (${esc(longDate(sh.date))}, ${esc(a.start || '')}, ${Math.round((a.dur || 0) / 60)} Min.). Deine Auswahl gilt überall in Puls – Tag, Woche, Trainingsplan, Kalender, Widget und Coach.</p>
        <div class="sp-grid">${Sp.CHOICES.map((k) => `<button class="sp-choice${k === cur ? ' on' : ''}" data-act="sport-set" data-id="${esc(String(sh.id))}" data-sport="${k}">${actIcon({ type: k })}<span>${esc(Sp.sportLabel({ type: k }))}</span></button>`).join('')}</div>
        ${a.typeGarmin ? `<button class="btn ghost" data-act="sport-set" data-id="${esc(String(sh.id))}" data-sport="garmin" style="margin-top:12px">Wie Garmin: ${esc(Sp.sportLabel({ type: garmin }))}</button>` : ''}
        <p class="note">Tipp: Ändere es auch in Garmin Connect (Aktivität öffnen → Stift → Aktivitätstyp) – Puls übernimmt Änderungen der letzten 2 Wochen automatisch.</p>`;
    }
  } else if (sh.type === 'profile') {
    const p = profile();
    const gp = state.store?.profile || {};
    const opt = (v, label, cur) => `<option value="${v}" ${String(cur ?? '') === String(v) ? 'selected' : ''}>${label}</option>`;
    body = `<h3>Über dich</h3>
      <p class="muted small">Damit Puls dich wie ein persönlicher Arzt, Trainer und Ernährungscoach beraten kann. Alles bleibt auf diesem iPhone und geht nur an deinen KI-Coach.</p>
      <div class="fields2" style="margin-top:12px">
        <label class="field"><span>Dein Ziel</span><select data-profile="goal">${opt('', 'bitte wählen', p.goal)}${Object.entries(E.GOALS).map(([k, v]) => opt(k, v, p.goal)).join('')}</select></label>
        <label class="field"><span>Ernährung</span><select data-profile="diet">${Object.entries(E.DIETS).map(([k, v]) => opt(k, v, p.diet || 'alles')).join('')}</select></label>
        <label class="field"><span>Gewicht (kg)</span><input data-profile="weight" type="number" inputmode="decimal" step="0.1" min="30" max="300" placeholder="${gp.weight ? `Garmin: ${String(gp.weight).replace('.', ',')}` : 'z. B. 78'}" value="${p.weight || ''}"></label>
        <label class="field"><span>Größe (cm)</span><input data-profile="height" type="number" inputmode="numeric" min="120" max="230" placeholder="${gp.height ? `Garmin: ${gp.height}` : 'z. B. 180'}" value="${p.height || ''}"></label>
        <label class="field"><span>Taille (cm, optional)</span><input data-profile="waist" type="number" inputmode="numeric" min="50" max="200" placeholder="auf Höhe Bauchnabel" value="${p.waist || ''}"></label>
      </div>
      <label class="field"><span>Training & Wünsche</span><textarea data-profile="training" rows="2" placeholder="z. B. 3× Kraft, 2× Laufen · Halbmarathon im April · Rücken stärken">${esc(p.training || '')}</textarea></label>
      <label class="field"><span>Essen</span><textarea data-profile="food" rows="2" placeholder="z. B. kein Fisch, Laktoseintoleranz, esse gern Pasta, wenig Zeit mittags">${esc(p.food || '')}</textarea></label>
      <label class="field"><span>Gesundheit (optional)</span><textarea data-profile="health" rows="2" placeholder="z. B. Bluthochdruck, Betablocker, Knieprobleme, Heuschnupfen">${esc(p.health || '')}</textarea></label>
      <button class="btn" data-act="profile-done" style="margin-top:12px">Fertig</button>`;
  } else if (sh.type === 'ill-add') {
    const first = state.model?.days?.[0]?.date || '';
    body = `<h3>Infekt nachtragen</h3>
      <p class="muted small">Wann ging es los – der erste Tag mit Symptomen (Halskratzen, Schnupfen, Fieber …)? Je mehr Infekte Puls kennt, desto früher und genauer warnt es dich. Puls kennt deine Werte ab ${first ? esc(longDate(first)) : 'dem ersten Abruf'}.</p>
      <div class="fields2" style="margin-top:12px">
        <label class="field"><span>Erster Tag</span><input id="ill-s" type="date" min="${first}" max="${todayIso()}"></label>
        <label class="field"><span>Wieder gesund (optional)</span><input id="ill-e" type="date" min="${first}" max="${todayIso()}"></label>
      </div>
      <button class="btn" data-act="ill-save" style="margin-top:12px">Speichern</button>`;
  } else if (sh.type === 'ill-cal') {
    const has = !!icsUrl();
    body = `<h3>Krank-Einträge aus Google Kalender</h3>
      <p class="muted small">Du trägst „Krank“ in deinen Kalender ein? Dann übernimmt Puls das bei jedem Abruf automatisch – auch „Erkältung“, „Grippe“, „Fieber“ oder „Infekt“. Andere Termine liest Puls nicht aus.</p>
      ${has ? '<p class="small" style="margin-top:8px"><b>Verbunden.</b> Neue Einträge kommen beim nächsten Abruf dazu.</p>' : `<ol class="steps small">
        <li>In Safari <b>calendar.google.com</b> öffnen und unten „Desktop“ wählen (oder am Computer).</li>
        <li>Zahnrad → <b>Einstellungen</b> → links deinen Kalender antippen → <b>Kalender integrieren</b>.</li>
        <li><b>Privatadresse im iCal-Format</b> kopieren (nicht die öffentliche).</li>
        <li>Hier einfügen → Speichern.</li>
      </ol>
      <label class="field" style="margin-top:10px"><span>Privatadresse im iCal-Format</span><input id="ics-url" type="url" inputmode="url" autocomplete="off" placeholder="https://calendar.google.com/calendar/ical/…/basic.ics"></label>`}
      <p class="muted small" style="margin-top:8px">Die Adresse geht verschlüsselt zum Abruf (wie deine Daten) und steht nirgends lesbar.</p>
      <button class="btn" data-act="${has ? 'ics-remove' : 'ics-save'}" style="margin-top:12px">${has ? 'Trennen' : 'Speichern'}</button>`;
  } else if (sh.type === 'ill-method') {
    body = `<h3>So lernt deine Infekt-Frühwarnung</h3>
      <ol class="steps small">
        <li><b>Dein Normal:</b> Für jedes Signal (Ruhepuls, HRV, Atemfrequenz, Hauttemperatur, Sauerstoff) rechnet Puls deinen Normalbereich aus den letzten 2 Monaten – ohne Krankheitstage, robust gegen Ausreißer.</li>
        <li><b>Abweichung:</b> Jede Nacht: Wie weit liegt der Wert daneben? Zwei Nächte zählen zusammen – Infekte zeigen sich über mehrere Nächte, Ausreißer nur in einer.</li>
        <li><b>Störfaktoren:</b> Alkohol, Reisen und harte Trainingstage senken die HRV auch ohne Infekt. Puls misst, wie stark bei dir, und rechnet es heraus.</li>
        <li><b>Wahrscheinlichkeit:</b> Startwissen aus Studien + dein Muster → Wie wahrscheinlich beginnt in 3 Tagen ein Infekt? Schlafmangel und Lastspitzen erhöhen die Anfälligkeit.</li>
        <li><b>Lernen:</b> Jeder Infekt (Morgen-Check „krank“, „Ich fühle mich angeschlagen“, nachgetragen oder auf Nachfrage bestätigt) zeigt Puls, welche Signale <i>bei dir</i> zuerst anschlagen. Jedes „Nein“ zeigt, was nur ein Ausreißer war.</li>
        <li><b>Selbstkontrolle:</b> Im Rückblick prüft Puls, ob es deine Infekte vorher erkannt hätte – ohne den jeweiligen Infekt zu kennen – und stellt die Warnschwelle so ein, dass es möglichst viele erkennt und selten falsch warnt.</li>
      </ol>
      <h4>Studien, auf denen das Startwissen beruht</h4>
      <ul class="steps small">
        <li>Alavi et al. 2022, <i>Nature Medicine</i>: Ruhepuls-Alarm per Smartwatch – 80 % der COVID-Fälle erkannt, im Median 3 Tage vor Symptombeginn.</li>
        <li>Mishra et al. 2020, <i>Nature Biomedical Engineering</i>: Ruhepuls steigt bei vielen schon vor den Symptomen.</li>
        <li>Grzesiak et al. 2021, <i>JAMA Network Open</i>: Grippe und Erkältung (Rhinovirus) per Handgelenk-Sensor vor Symptombeginn erkennbar (Ruhepuls, HRV, Temperatur).</li>
        <li>Natarajan et al. 2020/2021, <i>npj Digital Medicine</i>: Atemfrequenz, Puls und HRV verändern sich bei Infekten messbar.</li>
        <li>Quer et al. 2021, <i>Nature Medicine</i> (DETECT): Sensorwerte plus Symptome zusammen erkennen am besten.</li>
        <li>Prather et al. 2015, <i>Sleep</i>: Wer ≤ 6 Std. schläft, erkältet sich nach Virus-Kontakt etwa 4× so oft.</li>
        <li>Gabbett 2016, <i>Br J Sports Med</i>; Nieman (Sport-Immunologie): Lastspitzen und sehr harte Einheiten erhöhen das Infektrisiko.</li>
        <li>Pietilä et al. 2018, <i>JMIR Mental Health</i>: Alkohol senkt die nächtliche HRV dosisabhängig.</li>
      </ul>
      <p class="muted small">Eine Schätzung, keine Diagnose. Bei Fieber, Atemnot oder Brustschmerz: ärztlich abklären.</p>
      <button class="btn" data-act="sheet-close" style="margin-top:12px">Fertig</button>`;
  } else if (sh.type === 'pad-log') {
    const now = new Date();
    const hm = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
    body = `<h3>Laufband eintragen</h3>
      <p class="muted small">Kilometer und Minuten aus PitPat abtippen. Puls rechnet mit deiner Schrittlänge in Schritte um und zieht ab, was die Uhr in der Zeit schon gezählt hat.</p>
      <div class="fields2" style="margin-top:12px">
        <label class="field"><span>Kilometer</span><input id="pad-km" type="number" inputmode="decimal" step="0.01" min="0.1" max="30" placeholder="z. B. 2,4"></label>
        <label class="field"><span>Minuten</span><input id="pad-min" type="number" inputmode="numeric" step="1" min="1" max="600" placeholder="z. B. 40"></label>
      </div>
      <label class="field"><span>Fertig um</span><input id="pad-end" type="time" value="${hm}"></label>
      <p class="small pad-est" id="pad-est">${padEstimate()}</p>
      <button class="btn" data-act="pad-send" style="margin-top:12px">Eintragen</button>`;
  } else if (sh.type === 'setup-pad') {
    const gh = ghConfig();
    const url = `https://api.github.com/repos/${gh.repo || 'DEIN-NAME/puls'}/actions/workflows/${WORKFLOW}/dispatches`;
    const copy = (label, value) => `<button class="copyrow" data-act="copy" data-copy="${esc(value)}"><span>${label}</span><b>Kopieren</b></button>`;
    body = `<h3>Walking-Pad</h3><p class="cardsub">mit PitPat</p>
      <p class="muted">Am Schreibtisch zählt die Uhr kaum mit, weil dein Arm still bleibt. So kommen die Schritte von PitPat automatisch in Puls. Einmal einrichten, ca. 5 Minuten.</p>
      ${gh.token ? '' : '<p class="small" style="margin:8px 0"><b>Zuerst:</b> „Automatisch aktualisieren“ einrichten – der Kurzbefehl nutzt denselben Schlüssel.</p>'}
      <div class="padalt"><b>Am einfachsten:</b> Nach dem Laufen auf „Heute“ → <b>Laufband</b> antippen und Kilometer und Minuten aus PitPat abtippen. Das klappt immer, auch wenn PitPat nichts an Apple Health schickt.<button class="btn ghost" data-act="pad-log" style="margin-top:10px">Laufband jetzt eintragen</button></div>
      <p class="muted small" style="margin-top:14px">Oder automatisch über Apple Health und einen Kurzbefehl:</p>
      <h4>1 · PitPat</h4>
      <p class="small">In PitPat die Verbindung zu <b>Apple Health</b> einschalten und alles erlauben. Danach einmal laufen und die Einheit in PitPat beenden. Prüfen: Health-App → Profilbild → <b>Apps</b>: Steht dort <b>PitPat</b>? Erst dann taucht PitPat im Kurzbefehl als Quelle auf. Steht dort nichts, schickt PitPat keine Daten – dann nimm den Eintrag von Hand.</p>
      <h4>2 · Kurzbefehl bauen</h4><p class="cardsub">2 Aktionen</p>
      <ol class="steps small">
        <li>App <b>Kurzbefehle</b> → <b>+</b>. Oben auf den Namen tippen → <b>Puls Walking-Pad</b>.</li>
        <li>Aktion <b>Health-Messungen suchen</b>: Typ <b>Schritte</b>. Über <b>Filter hinzufügen</b>: <b>Quelle</b> ist <b>PitPat</b> und <b>Startdatum</b> ist <b>heute</b>. Liefert PitPat nur Kilometer: Typ <b>Gehen- und Laufdistanz</b> nehmen und unten hinter <b>Wert</b> noch <b> km</b> tippen.</li>
        <li>Aktion <b>Inhalte von URL abrufen</b>. Ins URL-Feld die Adresse einfügen ↓ (steht dort „Health-Messungen“, vorher löschen).</li>
        <li>Pfeil <b>›</b> antippen: Methode <b>POST</b> · <b>Header hinzufügen</b>: Schlüssel <b>Authorization</b>, Text = Schlüssel ↓.</li>
        <li><b>Haupttext anfordern: JSON</b> → <b>Neues Feld hinzufügen</b> → Text: <b>ref</b> = <b>main</b>. Nochmal → Wörterbuch: <b>inputs</b> → darin Text: <b>walk</b>.</li>
        <li>Ins Feld <b>walk</b>: Variable <b>Health-Messungen</b> → antippen → <b>Startdatum</b>, dann <b>;</b> tippen, wieder Health-Messungen → <b>Enddatum</b>, <b>;</b>, Health-Messungen → <b>Wert</b>.</li>
        <li>Unten <b>▶</b> antippen und Zugriff auf Health und GitHub <b>erlauben</b>.</li>
      </ol>
      ${copy('URL', url)}
      ${copy('Schlüssel (Authorization)', gh.token ? `Bearer ${gh.token}` : '')}
      <h4>3 · Automatisch starten</h4>
      <p class="small">Kurzbefehle → <b>Automation</b> → <b>+</b> → <b>App</b> → <b>PitPat</b> → <b>Wird geschlossen</b> → <b>Sofort ausführen</b> → Kurzbefehl <b>Puls Walking-Pad</b>.</p>
      <p class="muted small" style="margin-top:10px">Etwa 1 Minute nach dem Laufen steht die Einheit unter Heute → Aktivitäten. Was die Uhr in der Zeit schon gezählt hat, zieht Puls ab – nichts zählt doppelt.</p>
      <button class="btn" data-act="sheet-close" style="margin-top:12px">Fertig</button>`;
  } else if (sh.type === 'setup-plan') {
    const gh = ghConfig();
    const url = `https://api.github.com/repos/${gh.repo || 'DEIN-NAME/puls'}/actions/workflows/${WORKFLOW}/dispatches`;
    const copy = (label, value) => `<button class="copyrow" data-act="copy" data-copy="${esc(value)}"><span>${label}</span><b>Kopieren</b></button>`;
    body = `<h3>Pünktliche Benachrichtigungen</h3>
      <p class="muted">GitHub lässt geplante Läufe oft aus oder startet sie spät. Ein Kurzbefehl auf deinem iPhone stößt Puls zu festen Uhrzeiten an – dann kommen Morgenbericht, Mittag und Abend pünktlicher. Puls prüft selbst, ob etwas fällig ist, und fragt Garmin nur dann.</p>
      ${gh.token ? '' : '<p class="small" style="margin:8px 0"><b>Zuerst:</b> „Automatisch aktualisieren“ einrichten – der Kurzbefehl nutzt denselben Schlüssel.</p>'}
      <h4>1 · Kurzbefehl bauen</h4><p class="cardsub">1 Aktion</p>
      <ol class="steps small">
        <li>App <b>Kurzbefehle</b> → <b>+</b>. Oben auf den Namen tippen → <b>Puls anstoßen</b>.</li>
        <li>Aktion <b>Inhalte von URL abrufen</b>. Ins URL-Feld die Adresse einfügen ↓.</li>
        <li>Pfeil <b>›</b> antippen: Methode <b>POST</b> · <b>Header hinzufügen</b>: Schlüssel <b>Authorization</b>, Text = Schlüssel ↓.</li>
        <li><b>Haupttext anfordern: JSON</b> → <b>Neues Feld hinzufügen</b> → Text: <b>ref</b> = <b>${esc(gh.branch || 'main')}</b>. Nochmal → Wörterbuch: <b>inputs</b> → darin Text: <b>source</b> = <b>plan</b>.</li>
        <li>Unten <b>▶</b> antippen und den Zugriff auf GitHub <b>erlauben</b>.</li>
      </ol>
      ${copy('URL', url)}
      ${copy('Schlüssel (Authorization)', gh.token ? `Bearer ${gh.token}` : '')}
      <h4>2 · Zu festen Zeiten starten</h4>
      <p class="small">Kurzbefehle → <b>Automation</b> → <b>+</b> → <b>Tageszeit</b> → <b>07:00</b>, täglich → <b>Sofort ausführen</b> → Kurzbefehl <b>Puls anstoßen</b>. Genauso für <b>12:00</b>, <b>16:00</b> und <b>21:00</b>.</p>
      <p class="muted small" style="margin-top:10px">Morgens wartet Puls auf deine Nacht, falls sie noch nicht bei Garmin ist. Ist gerade nichts fällig, endet der Lauf nach wenigen Sekunden. Der Schlüssel bleibt im Kurzbefehl auf deinem iPhone.</p>
      <button class="btn" data-act="sheet-close" style="margin-top:12px">Fertig</button>`;
  } else if (sh.type === 'backup') {
    const b = state.backup || {};
    const n = (k, one, many) => `${k} ${k === 1 ? one : many}`;
    const status = b.busy
      ? '<div class="rp-wait"><span class="spinner small"></span><span>Backup wird erstellt …</span></div>'
      : b.error
        ? `<p class="error">${esc(b.error)}</p><button class="btn" data-act="backup">Nochmal versuchen</button>`
        : b.file
          ? `<div class="okline bk-ready"><span class="dt-ic" style="color:var(--green)">${I.check}</span><span><b>Fertig</b> · ${mbText(b.file.size)} MB · ${n(b.days, 'Tag', 'Tage')} · ${n(b.meals, 'Mahlzeit', 'Mahlzeiten')}${b.photos ? ` · ${n(b.photos, 'Foto', 'Fotos')}` : ''}</span></div><button class="btn" data-act="backup-save">Sichern</button>`
          : '';
    body = `<h3>Komplett-Backup</h3>
      <p class="muted small">${state.demo ? 'Demo: Gesichert werden nur die Demo-Daten, verschlüsselt mit einem Demo-Schlüssel.' : 'Alles, was nur auf diesem iPhone liegt: Morgen-Check und Lifestyle, Profil, Ziele, Einstellungen, Infekt-Angaben, eigene Fragen und dein Essen mit Fotos. Die Datei ist mit deinem Daten-Passwort verschlüsselt.'} Puls lädt sie nirgends hoch – leg sie z. B. in „Dateien“ oder iCloud Drive ab.</p>
      <div class="bk-status">${status}</div>
      <p class="muted small">Einspielen: Einstellungen → Komplett-Backup → Einspielen. Was schon auf dem iPhone ist, bleibt – das Backup ergänzt nur, was fehlt.</p>
      <button class="btn ghost" data-act="sheet-close" style="margin-top:8px">Schließen</button>`;
  } else if (['ill-model', 'age', 'stress', 'health'].includes(sh.type)) {
    body = detailSheet(sh);
  } else if (sh.type === 'setup-list') {
    body = setupListBody();
  } else if (sh.type === 'layout') {
    body = layoutBody();
  } else if (sh.type === 'setup-push') {
    body = `<h3>Benachrichtigungen</h3>
      <p class="muted">Puls meldet sich nur, wenn es etwas zu sagen gibt:</p>
      <ul class="steps"><li><b>Morgens</b>, sobald deine Nacht da ist: Recovery, Ziel und Schlaf.</li><li><b>Mittags</b>: wenn du deutlich weniger gelaufen bist als sonst oder dein Stress über deinem Normalwert liegt.</li><li><b>Nachmittags</b>: wie viel Training bis zu deinem Ziel fehlt.</li><li><b>Früher Abend</b>: wie viele Schritte noch fehlen.</li><li><b>Abends</b>: dein Abendbericht und wann du ins Bett solltest.</li></ul>
      <p class="muted small">Nur wenn es etwas zu sagen gibt – jede Art einzeln abschaltbar in den Einstellungen. Ist mehreres auf einmal fällig, kommt eine Nachricht.</p>
      ${isStandalone() ? '' : '<p class="small" style="margin:8px 0"><b>Wichtig:</b> Das klappt nur, wenn du Puls vom Home-Bildschirm aus öffnest.</p>'}
      <button class="btn" data-act="enable-push" style="margin-top:12px">Benachrichtigungen erlauben</button>`;
  }
  sheetEl.hidden = false;
  // Gleiches Blatt neu: ohne Hochfahr-Animation, sonst springt es bei jedem Fortschritt
  const still = snap ? ' still' : '';
  sheetEl.innerHTML = `<div class="backdrop${still}" data-act="sheet-close"></div><div class="sheet${still}" role="dialog"><div class="grab"></div>${U.nbspUnits(body)}</div>`;
  markBase(sheetEl);
  restoreFields(sheetEl, snap);
  if (snap && sh.type === 'pad-log') document.getElementById('pad-est').innerHTML = padEstimate();
  if (sh.type === 'meal') syncFoodFix(); // Text im Korrektur-Feld blieb erhalten → Knopf wieder zeigen
  if (sh.type === 'age') startOrbs(sheetEl);
  fitAxes(sheetEl);
  armTips(sheetEl); // Pulskurve einer Einheit: Antippen zeigt die Werte
}

/** „Heute bearbeiten“: Karte ein-/ausblenden, verschieben, Kennzahl wählen, Tageszeit an/aus, zurücksetzen. */
function layoutAction(act, t) {
  let L = layout();
  if (act === 'lo-toggle') L = H.toggleCard(L, t.dataset.id);
  if (act === 'lo-move') L = H.moveCard(L, t.dataset.id, Number(t.dataset.dir));
  if (act === 'lo-auto') L = { ...L, auto: !!t.checked };
  if (act === 'lo-reset') L = H.normLayout({ open: L.open });
  if (act === 'lo-metric') {
    const r = H.toggleMetric(L, t.dataset.id);
    if (!r.ok) toast(L.metrics.includes(t.dataset.id) ? `Mindestens ${H.MIN_METRICS} Kennzahlen.` : `Höchstens ${H.MAX_METRICS} Kennzahlen.`);
    L = r.layout;
  }
  saveLayout(L);
  renderSheet(true);
  render();
}

let breathTimer = null;
function startBreath() {
  const box = sheetEl.querySelector('.breath');
  const txt = document.getElementById('breath-txt');
  const time = document.getElementById('breath-time');
  const btn = document.getElementById('breath-btn');
  if (!box || !txt) return;
  clearInterval(breathTimer);
  box.classList.add('run');
  btn.hidden = true;
  const t0 = Date.now();
  const total = 120;
  const tick = () => {
    if (!document.body.contains(box)) return clearInterval(breathTimer);
    const sec = (Date.now() - t0) / 1000;
    const phase = sec % 10;
    txt.textContent = phase < 4 ? 'Einatmen' : 'Ausatmen';
    const left = Math.max(0, Math.ceil(total - sec));
    time.textContent = `${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}`;
    if (sec >= total) {
      clearInterval(breathTimer);
      box.classList.remove('run');
      txt.textContent = 'Geschafft';
      btn.hidden = false;
      btn.textContent = 'Nochmal';
    }
  };
  tick();
  breathTimer = setInterval(tick, 250);
}

function saveProfileFields() {
  const p = { ...profile() };
  sheetEl.querySelectorAll('[data-profile]').forEach((el) => {
    const k = el.dataset.profile;
    const v = el.value.trim();
    if (k === 'weight') {
      const n = Number(v.replace(',', '.'));
      if (v && n >= 30 && n <= 300) p.weight = Math.round(n * 10) / 10;
      else if (!v) delete p.weight;
    } else if (k === 'height') {
      const n = Number(v);
      if (v && n >= 120 && n <= 230) p.height = Math.round(n);
      else if (!v) delete p.height;
    } else if (k === 'waist') {
      // Taille: nur für die grobe Schätzung der Cardio-Fitness (HUNT-Modell), bleibt auf dem Gerät
      const n = Number(v.replace(',', '.'));
      if (v && n >= 50 && n <= 200) p.waist = Math.round(n);
      else if (!v) delete p.waist;
    } else if (v) p[k] = v.slice(0, 600);
    else delete p[k];
  });
  ls.set(LS.profile, p);
}

// Blatt nach unten wischen schließt es – nur wenn es ganz oben steht, sonst scrollt es wie gewohnt.
// Ab 120 px oder bei schnellem Wischen zu, sonst federt es zurück.
let swipe = null;
sheetEl.addEventListener('touchstart', (e) => {
  const el = e.target.closest('.sheet');
  swipe = null;
  if (!el || e.touches.length !== 1 || el.scrollTop > 0) return;
  if (e.target.closest('input, textarea, select, [contenteditable], .no-swipe')) return;
  const p = e.touches[0];
  swipe = { el, bd: sheetEl.querySelector('.backdrop'), x0: p.clientX, y0: p.clientY, ys: p.clientY, t0: e.timeStamp, dy: 0, last: p.clientY, on: false };
}, { passive: true });
sheetEl.addEventListener('touchmove', (e) => {
  if (!swipe) return;
  if (tipBusy() && !swipe.on) {
    swipe = null; // gerade in der Pulskurve gezogen (Tooltip) – kein Wischen
    return;
  }
  const p = e.touches[0];
  const dy = p.clientY - swipe.y0;
  const dx = p.clientX - swipe.x0;
  if (!swipe.on) {
    if (Math.abs(dx) < 8 && Math.abs(dy) < 8) {
      // Schon die ersten Pixel nach unten abfangen: sonst beginnt iOS das Gummiband-Scrollen und lässt sich nicht mehr stoppen
      if (dy > 0 && dy >= Math.abs(dx) && e.cancelable) e.preventDefault();
      return;
    }
    // nach oben oder zur Seite: normales Scrollen, kein Wischen
    if (dy <= 0 || Math.abs(dx) > dy || swipe.el.scrollTop > 0) {
      swipe = null;
      return;
    }
    swipe.on = true;
    swipe.y0 = p.clientY; // ohne Sprung ab hier ziehen
    swipe.el.style.animation = 'none';
    swipe.el.style.transition = 'none';
  }
  e.preventDefault();
  swipe.last = p.clientY;
  swipe.dy = Math.max(0, p.clientY - swipe.y0);
  swipe.el.style.transform = `translateY(${swipe.dy}px)`;
  if (swipe.bd) swipe.bd.style.opacity = String(Math.max(0.2, 1 - swipe.dy / 400));
}, { passive: false });
const swipeEnd = (e) => {
  const sw = swipe;
  swipe = null;
  if (!sw?.on) return;
  const { el, bd } = sw;
  // Strecke ab Fingerauflegen und Zeit seitdem: ein schneller kurzer Wisch schließt auch
  if (U.swipeCloses(sw.dy, Infinity) || U.swipeCloses(sw.last - sw.ys, e.timeStamp - sw.t0)) {
    el.style.transition = 'transform 0.2s ease-in';
    el.style.transform = 'translateY(100%)';
    if (bd) bd.style.opacity = '0';
    setTimeout(() => {
      if (sheetEl.contains(el)) closeSheet();
    }, 190);
  } else {
    el.style.transition = 'transform 0.32s cubic-bezier(0.2, 0.9, 0.3, 1.2)';
    el.style.transform = '';
    if (bd) bd.style.opacity = '';
  }
};
sheetEl.addEventListener('touchend', swipeEnd);
sheetEl.addEventListener('touchcancel', (e) => {
  if (swipe?.on) Object.assign(swipe, { dy: 0, last: swipe.ys }); // abgebrochen: zurückfedern
  swipeEnd(e);
});

/** „Neu berechnen“ nur zeigen, wenn im Korrektur-Feld etwas steht (oder gerade gerechnet wird / ein Fehler da ist). */
function syncFoodFix() {
  const fx = sheetEl.querySelector('#food-fix');
  const btn = sheetEl.querySelector('.fd-refix');
  if (!fx || !btn || btn.disabled) return;
  const fix = state.foodFix;
  btn.hidden = !fx.value.trim() && !(fix?.error && fix.id === btn.dataset.id);
}
sheetEl.addEventListener('input', (e) => {
  if (e.target.id === 'food-fix') syncFoodFix();
  if (/^pad-/.test(e.target.id || '')) {
    const est = document.getElementById('pad-est');
    if (est) est.innerHTML = padEstimate();
  }
});
sheetEl.addEventListener('change', async (e) => {
  if (e.target.matches('[data-profile]')) saveProfileFields();
  const el = e.target;
  const id = el.dataset.id || el.dataset.foodTitle || el.dataset.foodType || el.dataset.foodTime;
  const meal = id ? findMeal(id) : null;
  if (!meal) return;
  let next = null;
  if (el.dataset.foodG != null) {
    const grams = Number(String(el.value).trim().replace(',', '.'));
    next = Food.scaleItem(meal, Number(el.dataset.foodG), String(el.value).trim() && isNum(grams) ? grams : NaN);
    if (next === meal) {
      // leer, 0 oder unverändert: nichts speichern, alten Wert wieder anzeigen (sonst hält renderSheet die Eingabe fest)
      if (!(grams > 0)) toast('Menge über 0 g eintragen – zum Entfernen den Mülleimer antippen.');
      el.value = el.defaultValue;
      return renderSheet(true);
    }
  } else if (el.dataset.foodTitle != null) next = { ...meal, title: el.value.trim().slice(0, 90) || meal.title };
  else if (el.dataset.foodType != null) next = { ...meal, type: el.value };
  else if (el.dataset.foodTime != null && /^\d{2}:\d{2}$/.test(el.value)) next = { ...meal, time: el.value };
  if (!next) return;
  await saveMeal(next);
  if (el.dataset.foodG != null) renderSheet(true);
  render();
});

sheetEl.addEventListener('click', async (e) => {
  const chip = e.target.closest('[data-q]');
  if (chip) {
    chip.classList.toggle('on');
    return;
  }
  const t = e.target.closest('[data-act]');
  if (!t) return;
  const act = t.dataset.act;
  if (aiBlocked(act)) return;
  if (act === 'ho-copy') return handoffCopy();
  if (act === 'ho-paste') return handoffPaste();
  if (act === 'ho-go') return handoffSubmit();
  if (act === 'sheet-close') closeSheet();
  if (act === 'feel' || act === 'feel-where') {
    const date = t.dataset.date;
    const cur = Life.feelOf(journal(), date) || {};
    const w = cur.where || [];
    const r = t.dataset.r;
    const patch = act === 'feel' ? { [t.dataset.k]: cur[t.dataset.k] === Number(t.dataset.v) ? null : Number(t.dataset.v) } : { where: w.includes(r) ? w.filter((x) => x !== r) : [...w, r] };
    const now = new Date();
    saveJournal(date, Life.setFeel(journal()[date], patch, `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`));
    renderSheet(true); // Häkchen im Check bleiben (snapFields)
    return render(); // Training heute richtet sich nach Muskelkater und Energie
  }
  if (['setup-sync', 'setup-coach', 'setup-push'].includes(act) && state.sheet?.type === 'setup-list') return openSheet({ type: act });
  if (act.startsWith('lo-')) return layoutAction(act, t);
  if (/^(sick|pause)-/.test(act)) return sickAction(act, t);
  if (act === 'goal-tpl') return applyGoalTemplate(t.dataset.id);
  if (act === 'sport-pick') return openSheet({ type: 'sport-pick', id: t.dataset.id, date: t.dataset.date });
  if (act === 'meal-fav') {
    const meal = findMeal(t.dataset.id);
    if (!meal) return;
    const on = !Food.isFav(foodList(), meal);
    for (const x of Food.toggleFav(foodList(), meal)) await saveMeal(x);
    toast(on ? 'Favorit – steht jetzt oben bei „Häufig“.' : 'Kein Favorit mehr.');
    renderSheet(true);
    return render();
  }
  if (act === 'food-retry' && state.foodJob) return runFoodJob(state.foodJob);
  if (act === 'food-cancel') {
    dropThumb(state.foodJob?.thumb); // verworfene Vorschau nicht im Speicher halten
    state.foodJob = null;
    return closeSheet();
  }
  if (act === 'recipe-fridge') {
    closeSheet();
    if (Coach.viaApp()) return startRecipeJob({ photoInApp: true });
    return Cam.open({ mode: 'fridge', title: 'Kühlschrank', hint: 'Kühlschrank, Vorrat oder Zutaten fotografieren – gern mehrere Fotos.', onDone: ({ images }) => startRecipeJob({ images }) });
  }
  if (act === 'recipe-ideas') return openSheet({ type: 'recipe-ask' });
  if (act === 'recipe-go') return startRecipeJob({ wish: document.getElementById('recipe-wish')?.value.trim() || '' });
  if (act === 'recipe-retry' && state.recipeJob) return startRecipeJob({ images: state.recipeJob.images || [], wish: state.recipeJob.wish || '', photoInApp: !!state.recipeJob.photoInApp });
  if (act === 'recipe-log') {
    const r = ls.get(LS.recipes, null)?.rezepte?.[Number(t.dataset.idx)];
    if (!r) return;
    const meal = Food.mealFromRecipe(r, { date: todayIso(), time: nowHHMM(), portions: 1 });
    await saveMeal(meal);
    toast('Eingetragen – Menge bei Bedarf anpassen.');
    render();
    return openSheet({ type: 'meal', id: meal.id });
  }
  if (act === 'food-text-go') {
    const text = document.getElementById('food-text')?.value.trim();
    if (!text) return toast('Schreib kurz, was es gab.');
    if (state.foodJob?.busy) return toast('Moment – die letzte Mahlzeit wird noch ausgewertet.');
    const date = t.dataset.date || todayIso();
    const to = document.getElementById('food-to')?.value || 'auto';
    const dayMeals = Food.mealsOn(foodList(), date);
    const addTo = to === 'neu' || !dayMeals.length ? null : to === 'auto' ? dayMeals : dayMeals.filter((m) => m.id === to);
    const job = { id: Food.newId(), date, time: document.getElementById('food-time')?.value || nowHHMM(), text, images: [], addTo, busy: true };
    state.foodJob = job;
    openSheet({ type: 'food-wait' });
    return runFoodJob(job);
  }
  if (act === 'food-item-del') {
    const meal = findMeal(t.dataset.id);
    if (!meal) return;
    await saveMeal(Food.removeItem(meal, Number(t.dataset.idx)));
    renderSheet(true);
    return render();
  }
  if (act === 'food-fix') return correctMeal(t.dataset.id, document.getElementById('food-fix')?.value || '');
  if (act === 'food-answer') {
    const meal = findMeal(t.dataset.id);
    if (!meal) return;
    return correctMeal(meal.id, `Rückfrage: ${meal.ask} – Antwort: ${t.dataset.a}`);
  }
  if (act === 'food-del') {
    // Ohne Nachfrage löschen – dafür mit „Rückgängig“ (Mahlzeit und Foto kommen zurück)
    const meal = findMeal(t.dataset.id);
    if (!meal) return;
    const pic = meal.photo && !state.demo ? await FoodDB.photo(meal.id) : null;
    await deleteMeal(meal.id);
    closeSheet();
    toast('Mahlzeit gelöscht.', {
      label: 'Rückgängig',
      run: async () => {
        await saveMeal(meal);
        if (pic) await FoodDB.putPhoto(meal.id, pic);
        delete state.thumbs[meal.id]; // Vorschau neu laden
        render();
      },
    });
    return render();
  }
  if (act === 'food-photo') {
    closeSheet();
    return pickFoodPhoto(t.dataset.date);
  }
  if (act === 'sport-set') return setSport(t.dataset.id, t.dataset.sport);
  if (act === 'backup') return makeBackup();
  if (act === 'backup-save') return saveBackup();
  if (act === 'life-at') {
    const time = document.getElementById('life-time')?.value || null;
    logLife(t.dataset.id, time);
  }
  if (act === 'life-now') {
    closeSheet();
    return logLife(t.dataset.id);
  }
  if (act === 'life-undo') {
    const date = t.dataset.date || Life.logDate();
    saveJournal(date, Life.removeLog(journal()[date], t.dataset.id, t.dataset.t));
    closeSheet();
    render();
  }
  if (act === 'breath-start') startBreath();
  if (act === 'breathe') return openSheet({ type: 'breathe' });
  // Infekt-Modell im Blatt: nachtragen, Kalender, Methode, Eintrag entfernen
  if (['ill-add', 'ill-cal', 'ill-method'].includes(act)) return openSheet({ type: act });
  if (act === 'ill-del') {
    const own = illLocal();
    saveIll({ ...own, pos: (own.pos || []).filter((x) => x.s !== t.dataset.date) });
    refreshModel();
    return renderSheet(true);
  }
  if (act === 'pad-log') openSheet({ type: 'pad-log' });
  if (act === 'ics-save' || act === 'ics-remove') {
    const url = act === 'ics-remove' ? '' : String(document.getElementById('ics-url')?.value || '').trim();
    if (act === 'ics-save' && !/^https:\/\/\S+$/.test(url)) return toast('Bitte die Adresse vollständig einfügen (beginnt mit https://).');
    if (state.demo) {
      // Demo: deine echte Kalender-Verbindung bleibt, wie sie ist
      closeSheet();
      return toast('Demo: nichts verbunden.');
    }
    if (url) ls.set(LS.ics, url);
    else ls.del(LS.ics);
    closeSheet();
    render();
    toast(url ? 'Verbunden – Puls gleicht deinen Kalender beim Abruf ab.' : 'Kalender getrennt.');
    ls.del(LS.lastTrigger);
    if (!authPaused()) triggerSync({}, { quiet: true }); // sonst geht es mit „Neu anmelden“ mit
  }
  if (act === 'ill-save') {
    const sDate = document.getElementById('ill-s')?.value;
    const eDate = document.getElementById('ill-e')?.value;
    if (!sDate) return toast('Bitte den ersten Tag wählen.');
    const own = illLocal();
    saveIll({ ...own, pos: [...(own.pos || []).filter((x) => x.s !== sDate), { s: sDate, ...(eDate && eDate >= sDate ? { e: eDate } : {}), src: 'user' }] });
    closeSheet();
    toast('Gespeichert – Puls lernt daraus.');
    refreshModel();
  }
  if (act === 'pad-send') sendPadLog();
  if (act === 'goals-save') {
    const raw = { ...E.normGoals(goalsRaw()) };
    sheetEl.querySelectorAll('[data-goal]').forEach((el) => {
      const k = el.dataset.goal;
      if (el.type === 'checkbox') return (raw[k] = el.checked);
      const txt = el.value.trim().replace(',', '.');
      const v = txt === '' ? null : Number(txt);
      // leer = aus (Zone 2, Kraft), wie Mo–Fr (Wochenende) bzw. kein Ziel (Alkohol)
      raw[k] = Number.isFinite(v) ? v : ['z2', 'kraft'].includes(k) ? 0 : null;
    });
    const g = E.normGoals(raw);
    // Vorlage nur, solange ihre Werte gelten
    const tpl = E.GOAL_TEMPLATES[g.tpl];
    if (tpl && Object.entries(tpl.goals).some(([k, v]) => g[k] !== v)) delete g.tpl;
    saveGoals(g);
    closeSheet();
    render();
    toast('Wochenziele gespeichert.');
  }
  if (act === 'q-add') {
    const label = (prompt('Eigene Frage für den Morgen-Check, z. B. „Ashwagandha“ oder „Lesen vor dem Schlafen“:') || '').trim().slice(0, 40);
    if (label) {
      const list = ls.get(LS.customQ, []);
      list.push({ id: `c_${Date.now().toString(36)}`, label });
      ls.set(LS.customQ, list);
      renderSheet(true); // angetippte Chips bleiben an
    }
  }
  if (act === 'profile-done') {
    saveProfileFields();
    closeSheet();
    render();
    toast('Gespeichert – deine Empfehlungen sind jetzt persönlicher.');
  }
  if (act === 'copy') {
    const text = t.dataset.copy;
    if (!text) return toast('Zuerst „Automatisch aktualisieren“ einrichten.');
    try {
      await navigator.clipboard.writeText(text);
      toast('Kopiert.');
    } catch {
      prompt('Kopieren:', text);
    }
  }
  if (act === 'sheet-save' || act === 'sheet-none') {
    const prev = journal()[state.sheet.date] || {};
    const answers = { _done: true, ...Life.keptOf(prev) }; // Uhrzeiten, Anstrengung und Morgen-Skalen bleiben
    if (act === 'sheet-save') sheetEl.querySelectorAll('.qchip.on').forEach((c) => (answers[c.dataset.q] = true));
    saveJournal(state.sheet.date, answers);
    closeSheet();
    render();
    toast('Gespeichert – danke!');
  }
  if (act === 'save-sync') {
    const token = document.getElementById('gh-token').value.trim();
    if (!token) return toast('Bitte den Schlüssel einfügen.');
    t.disabled = true;
    t.textContent = 'Teste …';
    const gh = ghConfig();
    try {
      const res = await fetch(`https://api.github.com/repos/${gh.repo}/actions/workflows/${WORKFLOW}`, { headers: ghHeaders(token) });
      if (!res.ok) throw new Error(res.status === 404 ? 'Repo nicht gefunden – „puls“ beim Schlüssel ausgewählt?' : 'Schlüssel ungültig.');
      ls.set(LS.gh, { ...ls.get(LS.gh, {}), token });
      closeSheet();
      render();
      toast('Klappt! Puls holt jetzt bei jedem Öffnen frische Daten.');
      ls.del(LS.lastTrigger);
      triggerSync({}, { quiet: true });
    } catch (err) {
      toast(err.message || 'Test fehlgeschlagen.');
      t.disabled = false;
      t.textContent = 'Speichern & testen';
    }
  }
  if (act === 'save-coach') {
    const key = document.getElementById('coach-key').value.trim();
    if (!key) return toast('Bitte den Schlüssel einfügen.');
    t.disabled = true;
    t.textContent = 'Teste …';
    const r = await Coach.testKey(key);
    if (r.ok) {
      Coach.saveCoachConfig({ apiKey: key });
      closeSheet();
      setTab('coach');
      render();
      toast('Coach ist bereit.');
    } else {
      toast(r.msg);
      t.disabled = false;
      t.textContent = 'Speichern & testen';
    }
  }
  if (act === 'enable-push') enablePush();
});

// ------------------------------------------------------------------ Einführung (erster Start)

const ONBOARDING = [
  { color: 'var(--green)', value: 78, max: 100, label: '78%', title: 'Recovery', text: 'Jeden Morgen: Wie erholt bist du? Grün heißt Gas geben, Gelb moderat, Rot Pause.' },
  { color: 'var(--strain)', value: 11.4, max: 21, label: '11,4', band: [12, 15], title: 'Strain', text: 'Wie sehr du dich heute belastest (0–21). Der äußere Bogen ist dein Tagesziel.' },
  { color: 'var(--sleep)', value: 92, max: 100, label: '92%', title: 'Schlaf', text: 'Wie viel deines Schlafbedarfs du geschafft hast – und wann du heute ins Bett solltest.' },
  { color: 'var(--green)', icon: true, title: 'Coach', text: 'Oben rechts die Sprechblase antippen und einfach fragen: „Soll ich heute trainieren?“ Der Coach kennt deine Daten.' },
];

function renderOnboarding() {
  let el = document.getElementById('onboarding');
  const show = state.onboarding != null && state.view === 'main';
  holdMotion('intro', show); // die Einführung liegt über allem
  if (!show) {
    el?.remove();
    return;
  }
  if (!el) {
    el = document.createElement('div');
    el.id = 'onboarding';
    document.body.appendChild(el);
  }
  const k = state.onboarding;
  const s = ONBOARDING[k];
  const visual = s.icon ? `<div class="ob-icon">${I.coach}</div>` : ring({ value: s.value, max: s.max, color: s.color, size: 170, stroke: 14, label: s.label, band: s.band || null, labelSize: 48, glow: true });
  el.innerHTML = `<div class="ob">
    <button class="ob-skip" data-ob="done">Überspringen</button>
    <div class="ob-visual">${visual}</div>
    <h2>${s.title}</h2><p>${s.text}</p>
    <div class="ob-dots">${ONBOARDING.map((_, j) => `<i class="${j === k ? 'on' : ''}"></i>`).join('')}</div>
    <button class="btn" data-ob="${k === ONBOARDING.length - 1 ? 'done' : 'next'}">${k === ONBOARDING.length - 1 ? 'Los geht’s' : 'Weiter'}</button>
  </div>`;
}

document.addEventListener('click', (e) => {
  const t = e.target.closest('[data-ob]');
  if (!t) return;
  if (t.dataset.ob === 'next') state.onboarding += 1;
  else {
    state.onboarding = null;
    ls.set(LS.onboarded, true);
    askPersist();
  }
  render();
});

// ------------------------------------------------------------------ Speicher: dauerhaft machen, Komplett-Backup

let persistAsked = false;
/** Den Browser bitten, den Speicher von Puls nicht von selbst zu räumen (z. B. bei Platzmangel). */
async function askPersist() {
  if (persistAsked || state.demo) return;
  persistAsked = true;
  try {
    if (!navigator.storage?.persist || (await navigator.storage.persisted?.())) return;
    await navigator.storage.persist();
    state.storageInfo = undefined;
  } catch {
    /* geht nicht – dafür gibt es das Backup */
  }
}

async function readStorage() {
  const out = { usage: null, persisted: null };
  try {
    out.usage = (await navigator.storage.estimate()).usage ?? null;
  } catch {
    /* unbekannt */
  }
  try {
    out.persisted = await navigator.storage.persisted();
  } catch {
    /* unbekannt */
  }
  return out;
}
const mbText = (bytes) => (bytes < 0.1 * 1048576 ? 'unter 0,1' : de1(bytes / 1048576));
/** „Speicher 3,2 MB · dauerhaft ja“ – wird beim Öffnen der Einstellungen einmal gelesen. */
function storageLine() {
  if (state.storageInfo === undefined) {
    state.storageInfo = null;
    readStorage().then((info) => {
      state.storageInfo = info;
      if (state.tab === 'settings') render();
    });
  }
  const s = state.storageInfo;
  const parts = [];
  if (s?.usage != null) parts.push(`Speicher ${mbText(s.usage)} MB`);
  if (s?.persisted != null) parts.push(`dauerhaft ${s.persisted ? 'ja' : 'nein'}`);
  const at = !state.demo && ls.get(LS.backupAt, 0);
  if (!state.demo) parts.push(at ? `letztes Backup ${ago(at)}` : 'noch kein Backup');
  return parts.length ? `<p class="small bk-line">${parts.join(' · ')}</p>` : '';
}

/** Was ins Backup gehört: Puls-Teil → Schlüssel im Speicher des Geräts. */
const BACKUP_LS = {
  journal: LS.journal,
  profile: LS.profile,
  goals: LS.goals,
  pauses: LS.pauses,
  settings: LS.settings,
  splits: LS.splits,
  pushPrefs: LS.pushPrefs,
  reportAuto: LS.reportAuto,
  ics: LS.ics,
  customQ: LS.customQ,
  illness: LS.illness,
  illAsked: LS.illAsked,
  sportAsked: LS.sportAsked,
  layout: LS.layout,
};

/** Was gerade auf dem Gerät liegt – in der Demo nur die Demo-Daten. */
async function backupLocal() {
  if (state.demo) return { data: { journal: state.demoJournal, illness: state.demoIll, illAsked: state.demoAsked, pauses: state.demoPauses }, food: { meals: state.demoFood || [], photos: {} } };
  const data = {};
  for (const [k, key] of Object.entries(BACKUP_LS)) {
    const v = ls.get(key, null);
    if (v != null) data[k] = v;
  }
  return { data, food: { meals: await FoodDB.all(), photos: await FoodDB.photos() } };
}

/** Backup bauen und verschlüsseln (mit dem Schlüssel deines Daten-Passworts), danach „Sichern“ anbieten. */
async function makeBackup() {
  if (state.backup?.busy) return;
  state.backup = { busy: true };
  openSheet({ type: 'backup' });
  try {
    const cache = state.demo ? await newKey(Backup.DEMO_PASS, 100000) : ls.get(LS.key);
    if (!cache?.key) throw new Error('Öffne Puls zuerst mit deinem Daten-Passwort – damit wird das Backup verschlüsselt.');
    const local = await backupLocal();
    const payload = Backup.backupPayload({ data: local.data, meals: local.food.meals, photos: local.food.photos, demo: state.demo });
    const env = await Backup.sealBackup(payload, cache);
    const file = new File([JSON.stringify(env)], `puls-backup-${todayIso()}${state.demo ? '-demo' : ''}.json`, { type: 'application/json' });
    state.backup = { file, days: Object.keys(payload.data.journal || {}).length, meals: payload.food.meals.length, photos: Object.keys(payload.food.photos).length };
  } catch (err) {
    state.backup = { error: err?.message || 'Das Backup hat nicht geklappt.' };
  }
  if (state.sheet?.type === 'backup') renderSheet(true);
}

/** Datei übers Teilen-Blatt sichern (Dateien, iCloud Drive …), sonst herunterladen. Kein Upload. */
async function saveBackup() {
  const f = state.backup?.file;
  if (!f) return;
  const done = () => {
    if (!state.demo) ls.set(LS.backupAt, Date.now());
    state.storageInfo = undefined;
  };
  try {
    if (navigator.canShare?.({ files: [f] })) {
      await navigator.share({ files: [f], title: 'Puls-Backup' });
      done();
      return toast('Backup gesichert.');
    }
  } catch (err) {
    if (err?.name === 'AbortError') return; // im Teilen-Blatt abgebrochen
  }
  const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(f), download: f.name });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  done();
}

const backupInput = Object.assign(document.createElement('input'), { type: 'file', accept: 'application/json,.json' });
backupInput.hidden = true;
backupInput.id = 'backup-file';
document.body.append(backupInput);
backupInput.addEventListener('change', () => {
  const f = backupInput.files?.[0];
  backupInput.value = '';
  if (f) restoreBackup(f);
});

/** Backup einspielen: entschlüsseln und zusammenführen – nichts auf dem Gerät wird überschrieben. */
async function restoreBackup(file) {
  let env;
  try {
    env = Backup.checkBackup(JSON.parse(await file.text()));
  } catch {
    return toast('Das ist keine Puls-Backup-Datei.');
  }
  if (!!env.demo !== state.demo) return toast(env.demo ? 'Das ist ein Demo-Backup – es lässt sich nur in der Demo einspielen.' : 'In der Demo lassen sich nur Demo-Backups einspielen.');
  let payload;
  try {
    payload = await Backup.openBackup(env, state.demo ? Backup.DEMO_PASS : ls.get(LS.pass), state.demo ? null : ls.get(LS.key));
  } catch (err) {
    if (err?.message === 'NO_BACKUP') return toast('Das ist keine Puls-Backup-Datei.');
    if (err?.message === 'BAD_DATA') return toast('Die Backup-Datei ist beschädigt – nichts geändert.');
    const pass = prompt(err?.message === 'WRONG_PASSPHRASE' ? 'Dieses Backup ist mit einem anderen Passwort verschlüsselt. Dein Daten-Passwort von damals:' : 'Dein Daten-Passwort für dieses Backup:');
    if (!pass) return toast('Nichts geändert.');
    try {
      payload = await Backup.openBackup(env, pass, null);
    } catch {
      return toast('Das Passwort passt nicht – nichts geändert.');
    }
  }
  try {
    const res = Backup.mergeBackup(await backupLocal(), payload);
    if (state.demo) {
      if (res.data.journal) state.demoJournal = res.data.journal;
      if (res.data.illness) state.demoIll = res.data.illness;
      if (res.data.illAsked) state.demoAsked = res.data.illAsked;
      if (res.data.pauses) state.demoPauses = E.cleanPauses(res.data.pauses);
      if (res.meals.length) state.demoFood = [...(state.demoFood || []), ...res.meals];
    } else {
      for (const [k, v] of Object.entries(res.data)) ls.set(BACKUP_LS[k], v);
      for (const m of res.meals) await FoodDB.put(m);
      for (const [id, url] of Object.entries(res.photos)) await FoodDB.putPhoto(id, url);
      state.food = await FoodDB.all();
      clearThumbs();
    }
    state.storageInfo = undefined;
    if (state.store) analyzeStore(state.store, ls.get(LS.settings, {}));
    render();
    if (!state.demo && res.added.other) queueStateSync();
    const { days, meals, other } = res.added;
    const what = [days ? `${days} ${days === 1 ? 'Tag' : 'Tage'}` : '', meals ? `${meals} ${meals === 1 ? 'Mahlzeit' : 'Mahlzeiten'}` : '', other ? 'Angaben & Einstellungen' : ''].filter(Boolean);
    toast(what.length ? `Eingespielt: ${what.join(', ')}.` : 'Alles schon da – nichts geändert.');
  } catch (err) {
    toast(err?.message || 'Einspielen hat nicht geklappt.');
  }
}

// ------------------------------------------------------------------ Einstellungen (Unterseite)

/** Geheimer Link zum Trainingskalender: kal-<HMAC(Passwort)>.ics – derselbe Name wie im Abruf. */
async function calendarUrl() {
  const pass = ls.get(LS.pass);
  if (!pass || !crypto?.subtle) return null;
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey('raw', enc.encode(pass), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', key, enc.encode('puls-kalender-v1')));
  const hex = [...sig].map((b) => b.toString(16).padStart(2, '0')).join('').slice(0, 24);
  return new URL(`kal-${hex}.ics`, location.href.split('#')[0].split('?')[0]).href;
}

/** Schlüssel und Adresse fürs Widget (aus dem Daten-Passwort abgeleitet, wie im Abruf). */
async function widgetSetup() {
  const pass = ls.get(LS.pass);
  if (!pass || !crypto?.subtle) return null;
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey('raw', enc.encode(pass), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const hex = async (msg) => [...new Uint8Array(await crypto.subtle.sign('HMAC', key, enc.encode(msg)))].map((b) => b.toString(16).padStart(2, '0')).join('');
  const base = location.href.split('#')[0].split('?')[0];
  const url = new URL(`w-${(await hex('puls-widget-v1')).slice(0, 24)}.json`, base).href;
  return { url, keyHex: await hex('puls-widget-key-v1'), app: new URL('./', base).href };
}

let widgetMod = null; // widget.js – erst in den Einstellungen geladen (schnellerer Start)
function widgetCard() {
  if (state.demo) return '';
  if (state.widget === undefined) {
    state.widget = null;
    Promise.all([widgetSetup(), import('./widget.js')])
      .then(([w, mod]) => {
        widgetMod = mod;
        state.widget = w || '';
        if (state.tab === 'settings') render();
      })
      .catch(() => (state.widget = ''));
  }
  if (!state.widget) return '';
  return `<section class="card"><h2>iPhone-Widgets</h2>
    <p class="small">Schlaf, Recovery, Strain, HRV, Ruhepuls, Schritte, Training und Woche auf dem Home- und Sperrbildschirm – über die kostenlose App <b>Scriptable</b>. Die Daten bleiben verschlüsselt.</p>
    <ol class="steps">
      <li><a href="https://apps.apple.com/app/scriptable/id1405459188" target="_blank" rel="noopener">Scriptable</a> aus dem App Store laden.</li>
      <li>Hier <b>Widget-Code kopieren</b> tippen.</li>
      <li>Scriptable öffnen → <b>+</b> → einfügen → Namen <b>Puls</b> geben → <b>Fertig</b>. <i>Schon eingerichtet?</i> Script „Puls“ öffnen, alles markieren und den neuen Code einfügen.</li>
      <li>Homebildschirm lange drücken → <b>+</b> → <b>Scriptable</b> → nach links wischen bis <b>groß</b> (oder mittel/klein) → hinzufügen.</li>
      <li>Widget lange drücken → <b>Widget bearbeiten</b> → Script: <b>Puls</b>.</li>
    </ol>
    <button class="btn" data-act="widget-copy">Widget-Code kopieren</button>
    <h4 style="margin-top:14px">Puls aus dem Widget öffnen</h4>
    <p class="small">iOS lässt Widgets anderer Apps eigentlich keine Web-App öffnen. Zwei Wege zum Ausprobieren – in Scriptable das Script <b>Puls</b> antippen:</p>
    <ul class="steps small">
      <li><b>„Puls direkt öffnen – testen“:</b> Klappt es, springen die Ringe zu Schlaf, Recovery oder Strain, und im großen Widget erscheinen Lifestyle-Knöpfe, die direkt eintragen.</li>
      <li><b>„Über Kurzbefehl öffnen – testen“:</b> vorher in Kurzbefehle einen Kurzbefehl <b>Puls öffnen</b> mit der Aktion <b>App öffnen → Puls</b> anlegen. Findet „App öffnen“ Puls nicht, geht dieser Weg nicht.</li>
    </ul>
    <p class="muted small">Klappt beides nicht, zeigt ein Tippen die große Ansicht in Scriptable – leg dann das Puls-Symbol direkt neben das Widget.</p>
    <h4 style="margin-top:14px">Sperrbildschirm</h4>
    <p class="small">Sperrbildschirm lange drücken → <b>Anpassen</b> → <b>Sperrbildschirm</b> → Widget-Feld → <b>Scriptable</b> → antippen → Script: <b>Puls</b>. Über <b>Parameter</b> wählst du, was es zeigt:</p>
    <ul class="steps small">
      <li><b>Rund:</b> leer oder <code>recovery</code>, <code>schlaf</code>, <code>strain</code> – drei runde nebeneinander sehen aus wie bei Whoop.</li>
      <li><b>Rechteckig:</b> leer = alle drei Ringe, <code>training</code> = Recovery mit deinem Training heute.</li>
    </ul>
    <p class="muted small" style="margin-top:8px">Widgets aktualisieren sich etwa alle 15–20 Minuten – wann genau, entscheidet iOS.</p>
  </section>`;
}

function calSubscribeCard() {
  if (state.demo) return '';
  if (state.calUrl === undefined) {
    state.calUrl = null;
    calendarUrl()
      .then((u) => {
        state.calUrl = u || '';
        if (state.tab === 'settings') render();
      })
      .catch(() => (state.calUrl = ''));
  }
  const url = state.calUrl;
  if (!url) return '';
  const webcal = url.replace(/^https:/, 'webcal:');
  return `<section class="card"><h2>Trainingskalender</h2>
    <p class="small">Jedes Training als ganztägiges Ereignis – „Push“, „Pull“, „Cardio · Rad“ – in deinem Kalender. Neue Trainings kommen automatisch dazu.</p>
    <div class="calurl"><code>${esc(url)}</code></div>
    <button class="btn" data-act="cal-copy">Link kopieren</button>
    <details style="margin-top:10px"><summary>In Google Kalender abonnieren</summary><p>1. Am Computer <b>calendar.google.com</b> öffnen (in der Google-App auf dem iPhone geht das Abonnieren nicht).<br>2. Links bei „Weitere Kalender“ auf <b>+</b> → <b>Per URL</b>.<br>3. Link einfügen → <b>Kalender hinzufügen</b>. Fertig – „Puls Training“ erscheint auch in der Google-App. Google lädt Abos alle paar Stunden neu.</p></details>
    <details><summary>In Apple Kalender abonnieren</summary><p>Auf dem iPhone hier tippen: <a href="${esc(webcal)}">Kalender abonnieren</a> → <b>Abonnieren</b>. Unter Einstellungen → Kalender → Accounts → Abrufen kannst du „Alle 15 Minuten“ wählen.</p></details>
    <p class="muted small" style="margin-top:8px">Der Link ist geheim: Wer ihn kennt, sieht nur Datum und Art deiner Trainings – keine Gesundheitswerte. Push/Pull: Tippe in „Training heute“ einmal an, was dein letztes Gym war – Puls ergänzt den Rest im Wechsel.</p>
  </section>`;
}

/** Abruf-Knopf der Garmin-Karte: „Jetzt aktualisieren“ – oder bei gestörter Anmeldung nur „Neu anmelden“. */
function garminButton() {
  const paused = !state.demo && authPaused();
  const blocked = blockedUntil();
  const inner = paused
    ? `<button class="btn" data-act="relogin" style="margin-top:10px" ${blocked || state.syncing ? 'disabled' : ''}>${state.syncing ? 'Anmeldung läuft …' : 'Neu anmelden'}</button>
    <p class="muted small" style="margin-top:8px">${blocked ? `Nach einem abgelehnten Login wartet Puls bis ${E.fmtClock(new Date(blocked).getHours() * 60 + new Date(blocked).getMinutes())} Uhr – sonst sperrt Garmin dein Konto.` : 'Automatische Abrufe pausieren, bis die Anmeldung wieder klappt. Garmin schickt dir danach evtl. einen Code.'}</p>`
    : `<button class="btn" data-act="sync" style="margin-top:10px" ${state.syncing ? 'disabled' : ''}>${state.syncing ? 'Aktualisiere …' : 'Jetzt aktualisieren'}</button>`;
  return `<div id="garminbtn">${inner}</div>`;
}

function viewSettings() {
  const m = state.model;
  const S = m && !m.empty ? m.settings : E.resolveSettings(ls.get(LS.settings, {}), state.store?.profile || {}, []);
  const user = ls.get(LS.settings, {});
  const st = state.store?.status || {};
  const setup = setupState();
  const cfg = Coach.coachConfig();
  const aiMode = Coach.aiMode();
  const authText = { ok: 'verbunden', mfa: 'wartet auf Code', error: 'Anmeldung fehlgeschlagen' }[st.auth] || 'unbekannt';
  const opt = (v, label, cur) => `<option value="${v}" ${String(cur) === String(v) ? 'selected' : ''}>${label}</option>`;
  const status = (ok) => `<span class="${ok ? 'up' : 'muted'}">${ok ? 'aktiv' : 'aus'}</span>`;

  const look = Hud.isHud() ? 'scifi' : 'premium';
  return `
  <section class="card"><h2>Darstellung</h2>
    <div class="seg look">${[['premium', 'Premium'], ['scifi', 'Sci-Fi']].map(([k, l]) => `<button data-look="${k}" class="${look === k ? 'on' : ''}">${l}</button>`).join('')}</div>
    <p class="muted small">${look === 'premium' ? 'Ruhig und minimalistisch. Bewegung nur in den Ringen und Kugeln.' : 'Volles HUD: Hologramm-Rahmen, Partikel-Hintergrund, Systemstart beim Öffnen.'}</p>
  </section>

  <section class="card"><h2>Einrichtung</h2>
    <button class="setrow" data-act="setup-sync"><span>Automatisch aktualisieren</span>${status(setup.sync)}</button>
    <div class="ai-mode"><b>KI-Funktionen (Claude)</b><small>Coach, Tagesbericht, Foto-Analyse, Rezepte und Jahres-Fazit</small>
      <div class="seg" role="group" aria-label="KI-Funktionen">${Coach.AI_MODES.map((k) => `<button data-ai-mode="${k}" class="${aiMode === k ? 'on' : ''}" aria-pressed="${aiMode === k}">${AI_MODE_TEXT[k][0]}</button>`).join('')}</div>
      <p class="muted small">${AI_MODE_TEXT[aiMode][1]}${aiMode !== 'api' && cfg.apiKey ? ' Dein Schlüssel bleibt gespeichert.' : ''}</p></div>
    ${aiMode === 'api' ? `<button class="setrow" data-act="setup-coach"><span>KI-Coach (Schlüssel)</span>${status(!!cfg.apiKey)}</button>` : ''}
    <button class="setrow" data-act="setup-push"><span>Benachrichtigungen</span>${status(setup.push)}</button>
    <button class="setrow" data-act="setup-pad"><span>Walking-Pad (PitPat)</span>${status(setup.pad)}</button>
    ${aiMode === 'api' && cfg.apiKey ? `<label class="field" style="margin-top:12px"><span>Coach-Modell</span><select data-coach-model>${Object.entries(Coach.MODELS).map(([id, mm]) => opt(id, `${mm.label} – ${mm.note}`, cfg.model)).join('')}</select></label>
    <label class="toggle"><span><b>Tagesbericht automatisch</b><small>jeden Morgen, sobald die Nacht da ist · ca. 5–15 Cent</small></span><input type="checkbox" data-report-auto ${ls.get(LS.reportAuto, true) === false ? '' : 'checked'}><i></i></label>` : ''}
  </section>

  <section class="card"><h2>Essen</h2>
    <p class="muted small">Mahlzeiten und Foto-Vorschauen bleiben nur auf diesem iPhone. Zur Analyse geht das Foto einmal an Claude: direkt über deinen Schlüssel (ca. 2–4 Cent pro Foto mit Opus, mit Sonnet etwa die Hälfte) oder über die Claude-App mit deinem Abo.</p>
    <div class="illq-btns"><button class="btn ghost" data-act="food-export">Exportieren</button><button class="btn ghost" data-act="food-wipe">Alles löschen</button></div>
  </section>

  <section class="card"><h2>Komplett-Backup</h2>
    <p class="muted small">Morgen-Check, Profil, Ziele, Einstellungen, Infekt-Angaben, eigene Fragen und Essen mit Fotos liegen nur auf diesem iPhone. Das Backup sichert alles in eine verschlüsselte Datei – Puls lädt sie nirgends hoch.</p>
    ${storageLine()}
    <div class="illq-btns"><button class="btn" data-act="backup">Erstellen</button><button class="btn ghost" data-act="backup-restore">Einspielen</button></div>
  </section>

  ${setup.push ? `<section class="card"><h2>Benachrichtigungen</h2>
    ${PUSH_KINDS.map(([k, label, sub]) => `<label class="toggle"><span><b>${label}</b><small>${sub}</small></span><input type="checkbox" data-pushpref="${k}" ${ls.get(LS.pushPrefs, {})[k] === false ? '' : 'checked'}><i></i></label>`).join('')}
    <button class="setrow" data-act="setup-plan"><span>Pünktlicher mit Kurzbefehl</span><span class="muted">Anleitung</span></button>
  </section>` : ''}

  ${widgetCard()}
  ${calSubscribeCard()}

  <section class="card"><h2>Garmin</h2>
    <p class="small">Letzter Abruf: <b>${state.demo ? 'Demo' : ago(state.store?.generated)}</b> · Garmin: <b>${authText}</b></p>
    ${garminDown() ? `<p class="small warnline">${esc(garminDownText())} – Puls zeigt den letzten Stand und versucht es von selbst wieder.</p>` : ''}
    ${watchSyncLine()}
    ${garminButton()}
    ${safe(() => coverageBlock(m))}
    <details ${st.auth === 'mfa' ? 'open' : ''}><summary>Garmin-Code eingeben</summary>
      <p>Nur nötig, wenn Garmin dir einen Bestätigungscode per E-Mail schickt.</p>
      <input id="mfa" type="text" inputmode="numeric" autocomplete="one-time-code" placeholder="123456" style="margin:10px 0">
      <button class="btn ghost" data-act="mfa">Code senden</button>
    </details>
  </section>

  <section class="card"><h2>Über dich</h2>
    <button class="setrow" data-act="profile"><span>Ziel, Gewicht, Ernährung & Gesundheit</span><span class="${profile().goal && (profile().weight || state.store?.profile?.weight) ? 'up' : 'muted'}">${profile().goal ? esc(E.GOALS[profile().goal] || '') : 'ausfüllen'}</span></button>
    <div class="fields2" style="margin-top:10px">
      <label class="field"><span>Geschlecht</span><select data-setting="sex">${opt('', `Auto: ${S.sex === 'female' ? 'weiblich' : 'männlich'}`, user.sex || '')}${opt('male', 'männlich', user.sex)}${opt('female', 'weiblich', user.sex)}</select></label>
      <label class="field"><span>Geburtsjahr</span><input data-setting="birthYear" type="number" inputmode="numeric" min="1930" max="2015" placeholder="${S.birthYear || 'z. B. 1990'}" value="${user.birthYear || ''}"></label>
      <label class="field"><span>Max-Puls</span><input data-setting="maxHr" type="number" inputmode="numeric" min="140" max="230" placeholder="auto: ${S.maxHrAuto}" value="${user.maxHr || ''}"></label>
      <label class="field"><span>Schlafbedarf (Std.)</span><input data-setting="sleepNeedH" type="number" inputmode="decimal" step="0.25" min="6" max="10" placeholder="auto: ${String(Math.round((S.sleepNeedAuto / 60) * 4) / 4).replace('.', ',')}" value="${user.sleepNeed ? user.sleepNeed / 60 : ''}"></label>
      <label class="field"><span>Weckzeit</span><input data-setting="wakeTime" type="time" value="${user.wakeTime || ''}"></label>
      <label class="field"><span>Hauptsport</span><select data-setting="sport">${Object.entries(E.SPORTS).map(([k, v]) => opt(k, v, S.sport)).join('')}</select></label>
    </div>
    <p class="muted small">Leer lassen = automatisch aus deinen Daten.${!state.demo && ghConfig().token && state.settingsOpen ? ' Geht mit dem nächsten Abruf auch an Widget und Benachrichtigungen.' : ''}</p>
  </section>

  <section class="card"><h2>So rechnet Puls</h2>
    <details><summary>Recovery</summary><p>${recoveryMethod()}</p></details>
    <details><summary>Strain</summary><p>Herz-Kreislauf-Belastung aus deinem Tagespuls (Banister-TRIMP), logarithmisch von 0 bis 21. Ruhetag 4–8, Training 10–14, sehr hart ab 17.</p></details>
    <details><summary>Training heute</summary><p>Puls schaut sich deine Garmin-Aktivitäten der letzten 6 Wochen an: was du trainierst (Gym, Rad …), wie oft, wie lange deine Fahrten sind und mit welchem Puls. Gym oder Rad hängt davon ab, was länger her ist als üblich und ob die Muskeln vom Vortag noch Ruhe brauchen (rund 48 Std.); bei Push/Pull kommt der jeweils andere Split. Die Dosis: Recovery unter 34 % locker, unter 50 % moderat, ab 80 % hart – eine Stufe weniger bei kurzer Nacht oder deutlich gestiegener Last (über 1,5), nicht hart bei Last über 1,3. HRV-Status nach der SWC-Regel (Javaloyes 2019): HRV-Niveau unter deinem Normalbereich höchstens moderat; darüber bei Last über 1,3 locker (kann Ermüdung sein); stark schwankende HRV (CV deutlich über deinem Normalband) kein Maximaltraining. Rad: Dauer aus deiner typischen Fahrt, passend zum Ziel-Strain, Puls aus deinen eigenen lockeren, normalen und zügigen Fahrten. Gym: −40 %, −20 %, volles Volumen oder +1 Satz, mit Wiederholungen in Reserve (HRV-gesteuertes Training, Autoregulation über RIR). Erholung je Split: nach einer harten Einheit (Anstrengung ab ${E.RPE.hard} oder deutlich mehr Last als sonst) 72 Std., sonst 48 Std. Dein Gefühl am Morgen zählt mit: Muskelkater ab 4 von 5 in einer Region heißt ein Split, der sie schont (Brust/Schulter: Pull statt Push), Energie 1–2 trotz grüner Recovery heißt 20 % weniger Volumen.</p></details>
    <details><summary>Infekt-Frühwarnung</summary><p>Ein lernendes Modell (Bayes). <b>Basis:</b> Für Ruhepuls, HRV, Atemfrequenz, Hauttemperatur und Sauerstoff rechnet Puls deinen Normalwert aus den Tagen −60 bis −3 – Median und MAD (robust gegen Ausreißer), ohne Krankheitstage, ab 10 Nächten. Jede Nacht zählt die Abweichung davon, zwei Nächte geglättet. <b>Störfaktoren:</b> Alkohol, unterwegs schlafen und harte Trainingstage verschieben die Werte auch ohne Infekt – wie stark bei dir, misst Puls an deinen Tagen und zieht es ab. <b>Gelernte Verschiebungen:</b> Startwerte aus Studien (wie weit ein Signal vor einem Infekt abweicht) zählen wie 2 Infekte; jeder echte Infekt rückt sie zu deinem Muster. Daraus, aus der Grundrate (Studien: 2,5 Infekte im Jahr, plus deine eigene Häufigkeit) und Risikofaktoren (wenig Schlaf, Lastspitze) entsteht die Wahrscheinlichkeit, dass in den nächsten 3 Tagen ein Infekt beginnt. „Angeschlagen“ oder „krank“ im Morgen-Check zählt stark (Chance × 6). <b>Persönliche Schwelle:</b> Standard 15 %; ab 2 Infekten stellt der Rückblick sie so ein, dass möglichst viele Infekte vorher erkannt werden und Fehlalarme selten sind. Ab der halben Schwelle „beobachten“, ab der Schwelle „erhöht“ (Recovery höchstens 55 %, nur lockeres Training), ab dem 2,5-Fachen (mind. 40 %) „hoch“ (Recovery höchstens 33 %, Pause).</p></details>
    <details><summary>Trainingslast</summary><p>${loadMethod()}</p></details>
    <details><summary>Ziel-Strain</summary><p>Training heute = dein gewohntes Training (chronische Last) × (1 + 0,5 × (Recovery − 50) ÷ 50): bei 50 % so viel wie gewohnt, bei 100 % das 1,5-Fache, bei 0 % die Hälfte. Höchstens so viel, dass deine Trainingslast danach 1,3 nicht übersteigt – an roten Tagen 1,0. Dazu kommt dein normaler Alltag (Median der letzten 4 Wochen), denn der Strain-Ring zählt den ganzen Tag; der Ring selbst bleibt, wie er ist. Bereich ±1,5 (gedeckelt: die Grenze ist das obere Ende). In den ersten 4 Wochen: Mitte = 5,5 + 0,125 × Recovery. Warnsignale deckeln das Ziel (Alarm 7, Infekt-Zeichen 9). Den Grund nennt die Strain-Karte.</p></details>
    <details><summary>Schlafbedarf</summary><p><b>Basis:</b> Puls lernt sie selbst (Garmins Schlafbedarf zählt nicht) – aus deinen freien Nächten der letzten 90 Tage: mindestens 1 Std. später aufgewacht als an Werktagen üblich, vorher weniger als 1 Std. Schlafschuld, kein Alkohol am Vorabend, nicht krank. Basis = (Anzahl × Median + 5 × 8 Std.) ÷ (Anzahl + 5), zwischen 7 und 9 Std. – bei wenigen freien Nächten bleibt sie nah am Startwert 8 Std. <b>Bedarf:</b> Basis + 2 Min. je Strain-Punkt über 10 am Vortag + ein Drittel deiner Schlafschuld (max. 60 Min.) + 15 Min. nach roter Recovery − Nickerchen am Vortag (max. 60 Min.). Für heute Nacht rechnet Puls mit mindestens der Mitte deines Ziel-Strains. <b>Schlafschuld:</b> jede Nacht Basis − Schlaf − Nickerchen dazu, die alte Schuld verblasst um knapp ein Fünftel (× e<sup>−1/5</sup>); bis zu 1 Std. Vorrat zählt mit. <b>Schlafenszeit</b> = Weckzeit − Bedarf ÷ Schlafeffizienz − 10 Min.; „spätestens“ gilt für 85 % des Bedarfs.</p></details>
    <details><summary>Schlaf-Score</summary><p>Puls rechnet ihn selbst aus Messwerten – Garmins Schlaf-Bewertung zählt nicht. 0–100 Punkte aus 7 Beiträgern: <b>Dauer</b> gegen deinen Bedarf (35; je 10 % zu wenig kosten 25 % der Punkte), <b>Effizienz</b> (15; voll ab 95 % Schlaf zwischen Einschlafen und Aufwachen, null bei 75 %), <b>Unterbrechungen</b> (15; aus Wachphasen ab der zweiten und Wachminuten über 15), <b>Tief</b>- und <b>REM-Schlaf</b> (je 10; z-Wert gegen deinen eigenen Schnitt der letzten 30 Tage statt fester Grenzen – am Handgelenk wären feste Grenzen Dauerwarnungen; Startwerte von 16 % Tief und 21 % REM zählen wie 5 Nächte mit, damit die Basis anfangs nicht springt), <b>Regelmäßigkeit</b> (10; SRI der letzten 7 Tage, voll ab 80) und <b>Timing</b> (5; Schlafmitte bis 1 Std. neben deinem Chronotyp voll, ab 3 Std. null). Liefert deine Uhr die Puls-Kurve der Nacht, kommt <b>Erholsamkeit</b> dazu (5; wann dein Puls zur Ruhe kam, siehe „Puls & Atmung in der Nacht“) – dann rechnet Puls die 105 Punkte auf 100 um. Fehlt ein Teil – etwa eine Nacht ohne Schlafphasen –, zählen die anderen anteilig mehr. Die Punkte der Beiträger ergeben zusammen genau den Score; der größte Abzug steht als Satz dabei. Ab 85 sehr hoch, ab 70 hoch, ab 55 mittel, ab 40 niedrig, darunter sehr niedrig.</p></details>
    <details><summary>Regelmäßigkeit & Chronotyp</summary><p><b>Sleep Regularity Index (SRI, Phillips 2017):</b> Puls legt jede Nacht als Minutenraster von 12 bis 12 Uhr an (Schlaf von Einschlafen bis Aufwachen, an den letzten 14 Tagen ohne die Wachphasen der Nacht) und zählt, in wie vielen Minuten du im selben Zustand warst wie 24 Std. davor: SRI = −100 + 200 × Anteil gleicher Minuten. 100 = jeden Tag gleich, 0 = Zufall. Über 7 und 14 Tage, Ziel ab 80. Nickerchen fehlen, weil Garmin für sie keine Uhrzeit liefert. <b>Chronotyp</b> (nach Roenneberg): deine Schlafmitte an freien Tagen (Nächte auf Samstag und Sonntag, Median der letzten 6 Wochen), korrigiert um Nachholschlaf – in 5 Stufen von „ausgeprägter Frühtyp“ (vor 2:30) bis „ausgeprägter Spättyp“ (ab 5:30). <b>Sozialer Jetlag</b> = Abstand der Schlafmitte an freien und an Arbeitstagen; ab 1 Std. gibt Puls einen Hinweis.</p></details>
    <details><summary>Tagesbericht</summary><p>Jeden Morgen bekommt der KI-Coach (Claude) alle deine Werte: Recovery mit Bestandteilen, Schlaf, die letzten 14 Tage, den Gesundheits-Check, deinen Morgen-Check, die berechneten Ernährungsziele und deine Angaben (Ziel, Training, Essen, Gesundheit). Er schreibt daraus eine persönliche Einschätzung wie ein Sportarzt, Trainer und Ernährungscoach. Die Zahlen rechnet Puls selbst – der Coach erklärt und verknüpft sie.</p></details>
    <details><summary>Gesundheits-Check</summary><p>Schnitt der letzten 7 Tage (Schlaf: 14 Tage) gegen deine eigenen Werte der bis zu 60 Tage davor: Ruhepuls (auffällig ab +4 bpm, Arzt ab +8 bpm über eine Woche oder dauerhaft über 90), HRV (auffällig ab −12 %), Atemfrequenz (Infekt-Frühzeichen), Schlaf (Hinweis unter 6 Std.). Dazu feste Richtwerte: Schlafrhythmus (SRI der letzten 14 Tage unter 60, Ziel ab 80), Blutsauerstoff (mehrere Nächte unter 92 % → Schlafapnoe abklären), Hauttemperatur (mehrere Nächte über +0,5 °C), Bewegung (WHO: 150 Min./Woche), Schritte (ab 8.000 am Tag gut) und Cardio-Fitness (gegen den Median für dein Alter und Geschlecht).</p></details>
    <details><summary>Ernährung</summary><p>Verbrauch = Alltagsbasis + Training. Alltagsbasis = dein Garmin-Gesamtverbrauch ohne Training (Median der letzten 14 Tage; an vergangenen Tagen der gemessene Tag selbst). Training = Minuten ab Zone 1 × kcal/min nach Keytel 2005 (Puls, Gewicht, Alter, Geschlecht), netto über dem Ruheumsatz; heute plus die noch geplante Einheit bis zum Ziel-Strain als Zone-2-Training (ab 20 Uhr nicht mehr). Ziel: Abnehmen −18 % (an roten Tagen −10 %), Muskelaufbau +8 %. Eiweiß 1,4–2,0 g/kg (ISSN), Kohlenhydrate 3–7 g/kg je nach Belastung (ACSM), Fett mindestens 0,8 g/kg, Ballaststoffe 30 g, Trinken 35 ml/kg − Wasser im Essen (0,33 L je 1.000 kcal gegessen, ohne Einträge 0,9 L) − Oxidationswasser (0,13 L je 1.000 kcal) + Schweiß 0,5–1,0 L je Trainingsstunde nach Zone, Lücken der Woche unter 70 % des Bedarfs, letzter Kaffee so, dass beim Einschlafen höchstens 30 mg Koffein übrig sind (Halbwertszeit 5 Std.: Schlafenszeit − 5 Std. · log2(Dosis / 30), bei 100 mg rund 8 ¾ Std. vorher). Bei BMI über 27 wird mit dem Normalgewicht gerechnet.</p></details>
    <details><summary>Persönliche Einflüsse</summary><p>${influenceMethod()}</p></details>
    <details><summary>Puls & Atmung in der Nacht</summary><p>${nightMethod()}</p></details>
    <details><summary>Cardio-Fitness</summary><p>${cardioMethod()}</p></details>
    <details><summary>Puls-Alter</summary><p>${ageMethod()}</p></details>
    <p class="muted small" style="margin-top:10px">Puls ist kein Medizinprodukt. Bei Beschwerden zum Arzt.</p>
  </section>

  <section class="card"><h2>Gerät</h2>
    <button class="btn ghost" data-act="journal-export">Morgen-Check sichern</button>
    <button class="btn ghost" data-act="journal-import">Morgen-Check einfügen</button>
    <button class="btn ghost" data-act="replay-onboarding">Einführung nochmal zeigen</button>
    ${state.demo ? '<button class="btn" data-act="demo-off">Demo beenden</button>' : '<button class="btn ghost" data-act="demo">Demo-Daten ansehen</button>'}
    <button class="btn danger" data-act="logout">Abmelden</button>
    <p class="muted small" style="margin-top:10px">Puls ${VERSION}${cardErrors.n ? ` · ${cardErrors.n === 1 ? 'eine Karte' : `${cardErrors.n} Karten`} wegen eines Fehlers ausgeblendet – <button class="linkbtn inline" data-act="diag">Diagnose senden</button>` : ''}</p>
  </section>`;
}

/** Wann die Uhr zuletzt mit Garmin Connect synchronisiert hat (beim letzten Abruf gelesen). */
function watchSyncLine() {
  const ws = safe(() => E.watchSyncState(state.store, new Date()), null);
  if (!ws) return '';
  return `<p class="small${ws.stale ? ' warnline' : ''}">Uhr zuletzt synchronisiert: <b>vor ${esc(ws.ago)}</b>${ws.stale ? ' – Garmin Connect kurz öffnen' : ''}</p>`;
}

/** Welche Messwerte deine Uhr liefert („Hauttemperatur: 0 von 30 Nächten“) und welche Felder Garmin schickt (nur die Anzahl). */
function coverageBlock(m) {
  if (!m || m.empty) return '';
  const c = E.dataCoverage(m);
  if (!c.nights) return '';
  const rows = c.items
    .map((x) => `<div class="need-row"><span>${esc(x.label)}</span><span class="num${x.n ? '' : ' muted'}">${x.of ? `${x.n} von ${x.of} ${x.unit}` : '–'}</span></div>`)
    .join('');
  const inv = state.store?.inventory;
  const count = (k) => (inv && typeof inv[k] === 'object' && inv[k] ? Object.keys(inv[k]).length : 0);
  const parts = [['sleep', 'Schlaf'], ['hrv', 'HRV'], ['stats', 'Tageswerte']].filter(([k]) => count(k)).map(([k, l]) => `${l} ${count(k)}`);
  const invLine = parts.length ? ` Garmin schickt zurzeit diese Zahl an Feldern: ${parts.join(', ')}.` : '';
  return `<details class="coverage"><summary>Was deine Uhr liefert (30 Tage)</summary>${rows}<p class="muted small" style="margin-top:8px">Fehlt ein Wert ganz, misst ihn deine Uhr nicht oder er ist ausgeschaltet (z. B. Pulsoximetrie in der Nacht). Puls blendet die passende Karte dann aus.${invLine}</p></details>`;
}

/** „So rechnet Puls“ – persönliche Einflüsse und Restkoffein, direkt aus den Konstanten der Engine. */
function influenceMethod() {
  const P = E.INFL;
  const C = E.CAF;
  return `Ein gemeinsames Modell je Zielgröße: <b>HRV</b> der Nacht danach (zählt für „belastbar“), dazu Recovery, Ruhepuls, Tiefschlaf und Puls-Tief. Zielwert ist die Abweichung von deinem eigenen Mittel der ${P.baseDays} Nächte davor (bereinigt um die Einflüsse in diesen Nächten). Alle Verhalten aus Morgen-Check und Lifestyle-Log (auch eigene Fragen) stehen gleichzeitig im Modell – zusammen mit Strain am Vortag, Schlafdauer, Wochenende und Abweichung der Bettzeit. So vermischen sich Alkohol, Wochenende und späte Bettzeit nicht. Rechnung: Ridge-Regression, die Stärke λ per Kreuzvalidierung über ${P.folds} Zeitblöcke, Fenster bis ${P.window} Tage, jüngere Tage zählen mehr (Halbwertszeit ${P.halfLife} Tage). Infekt-Tage bleiben draußen. Danach Empirical-Bayes-Schrumpfung (seltene Verhalten werden zur Mitte gezogen) und ein 90-%-Intervall. <b>Belastbar</b> erst ab ${P.solidN} Tagen mit und ${P.solidN} ohne, wenn das Intervall die 0 nicht enthält, nach Benjamini-Hochberg q < ${String(P.q).replace('.', ',')} (Schutz vor Zufallstreffern bei vielen Vergleichen) und die Recovery in dieselbe Richtung zeigt. Ab ${P.showN} Tagen je Seite siehst du eine Tendenz. <b>Koffein:</b> Restkoffein beim Einschlafen = Σ Dosis · 2^(−Std. / ${C.halfH}) aus Lifestyle-Log (Tasse ≈ ${C.cup} mg) und Essen, als stetiger Einfluss. Über ${C.limit} mg stört es den Schlaf messbar; „Letzter Kaffee bis“ = Schlafenszeit − ${C.halfH} Std. · log2(Dosis / ${C.limit}).`;
}

/** „So rechnet Puls“ – Cardio-Fitness, direkt aus den Konstanten der Engine. */
function cardioMethod() {
  const V = E.VO2;
  const C = Sp.CARDIO;
  const pc = (x) => `${Math.round(x * 100)} %`;
  return `Puls schätzt deine VO₂max selbst – Garmins eigene VO₂max zählt nicht. <b>Rad:</b> gleichmäßige Fahrten mit Leistungsmesser ab ${C.minMin} Min. (Normleistung ÷ Ø-Leistung unter ${de1(C.steady)}, Ø-Puls ${pc(C.hrr[0])}–${pc(C.hrr[1])} der Herzfrequenzreserve) der letzten ${V.rideWeeks} Wochen. Puls legt eine Gerade durch Ø-Puls gegen Ø-Leistung, verlängert sie bis zu deinem Max-Puls und rechnet die Leistung dort nach ACSM um: VO₂ = 10,8 × Watt ÷ kg + 7. Liegen deine Fahrten eng beieinander, stützt sich die Steigung auf eine Gerade durch deinen Ruhepuls (Swain: Anteil der Herzfrequenzreserve ≈ Anteil der Sauerstoffreserve, ±${pc(V.priorRel)}). Ohne Gewicht im Profil keine Rad-Schätzung. <b>Gehen und Laufen:</b> Tempo und Steigung mit GPS (Anstieg minus halber Abstieg) über die ACSM-Gleichungen – Gehen 0,1 × m/min + 1,8 × m/min × Steigung + 3,5, Laufen 0,2 × m/min + 0,9 × m/min × Steigung + 3,5 – und dann über deinen Puls auf die volle Belastung hochgerechnet. Laufband und Halle zählen nicht (Tempo und Steigung unsicher). <b>Ohne solche Einheiten</b> nur eine grobe Schätzung: 15,3 × Max-Puls ÷ Ruhepuls (Uth 2004, nur mit gemessenem Max-Puls) bzw. das HUNT-Modell (Nes 2011) aus Alter, Taille, Ruhepuls und deiner Aktivität (Häufigkeit × Anstrengung × Dauer der letzten 6 Wochen). <b>Zusammen:</b> je Quelle der Median der letzten ${V.weeks} Wochen, gewichtet nach Genauigkeit (inverse Varianz). Die Spanne enthält die Unsicherheit des Max-Pulses (nach Formel ±${V.maxHrSd.formula} bpm, gemessen ±${V.maxHrSd.measured} bpm) – mindestens ±${V.minSd}. Trend: Theil-Sen-Steigung über ${V.trendDays} Tage. <b>Einordnung:</b> gegen den Median deiner Alters- und Geschlechtsgruppe im FRIEND-Register (Laufband; auf dem Rad liegen Werte meist etwas niedriger), Stufen nach Perzentil wie bei ACSM (unter 20 sehr niedrig, ab 40 mittel, ab 60 gut, ab 80 sehr gut, ab 95 hervorragend; Streuung angenähert). Fitness-Alter = das Alter, für das dein Wert der Median wäre. Eine Schätzung (typisch ±3–6 ml/kg/min), kein Labortest.`;
}

/** „So rechnet Puls“ – Erholungs-Index und Atmung in der Nacht, direkt aus den Konstanten der Engine. */
function nightMethod() {
  const N = E.NIGHT_HR;
  const B = E.BREATH;
  const pc = (x) => `${Math.round(x * 100)} %`;
  return `Von Garmin nimmt Puls nur Messwerte: Puls, HRV, Atmung und Sauerstoff im Schlaf – keine Bewertungen. <b>Erholungs-Index:</b> Puls sucht den tiefsten 5-Minuten-Schnitt deines Pulses im Schlaf und schaut, wann er kam. Bis ${pc(N.good)} der Nacht ist voll gut, ab ${pc(N.zero)} zählt er nichts mehr; ab ${N.minBase} eigenen Nächten zählt zur Hälfte, wie viel später als sonst (Median deiner letzten ${N.baseNights} Nächte) er kam. Er geht mit ${E.SLEEP_EXTRA.calm} von 105 Punkten als „Erholsamkeit“ in den Schlaf-Score und mit kleinem Gewicht (${pc(E.RECOVERY.w.calm)}) in die Recovery. Der tiefste Nachtpuls ist außerdem ein schwaches Infekt-Signal – neben dem Ruhepuls zählt er nur halb. <b>HRV im Tiefschlaf:</b> Median der HRV-Messungen in den Tiefschlaf-Phasen. <b>Atmung:</b> Atemfrequenz der letzten ${B.nights} Nächte gegen deinen Normalwert. „Beobachten“, wenn ${B.respNights} der letzten 7 Nächte ≥ ${B.respUp} Atemzüge/Min. über normal liegen, die Atemfrequenz über 30 Nächte um ≥ ${de1(B.slope)}/Min. steigt oder im Schnitt über ${B.respHigh}/Min. liegt. <b>Sauerstoff:</b> Abfälle = Sinken um ≥ 3 Prozentpunkte unter den Wert der Minuten davor, je Stunde Messzeit. Auffällig ab ${B.odi[0]} pro Stunde oder ${B.t90[0]} Min. unter 90 %, deutlich ab ${B.odi[1]} bzw. ${B.t90[1]} Min. – „beobachten“ ab ${B.watch} auffälligen Nächten, „ärztlich abklären“ ab ${B.doctor} deutlichen Nächten. Einzelne Nächte stufen nie hoch. Am Handgelenk gemessen: Bewegung und ein locker sitzendes Armband stören die Werte.`;
}

/** „So rechnet Puls“ – Puls-Alter, direkt aus den Konstanten der Engine. */
function ageMethod() {
  const R = E.AGE_RISK;
  const n2 = (v) => String(v).replace('.', ',');
  return `Jeder Faktor zählt so viel, wie er in großen Studien das Sterberisiko verändert – verglichen mit dem, was für dein Alter und Geschlecht typisch ist. Umrechnung über die Gompertz-Kurve (das Sterberisiko verdoppelt sich etwa alle 8 Jahre): Jahre = ${n2(R.gompertz)} × ln(Risiko), gedämpft mit ${n2(R.alpha)} (die Faktoren hängen zusammen), je Faktor höchstens ±${R.cap} Jahre. <b>Cardio-Fitness</b> (6 Wochen): Risiko ×${n2(R.vo2.rr)} je 3,5 ml/kg/min über dem Median (Kodama 2009) – zählt nur, wenn sie aus deinen Einheiten geschätzt ist; sonst zählen deine Ausdauer-Minuten (Zone 1 einfach, ab Zone 2 doppelt; Arem 2015, Bezug ${R.move.ref} Min./Woche). <b>Ruhepuls</b>: ×${n2(R.rhr.rr)} je ${R.rhr.per} bpm (Zhang 2016), Bezug ${R.rhr.ref.male} bpm (Männer) bzw. ${R.rhr.ref.female} bpm (Frauen) nachts am Handgelenk. <b>Schritte</b>: Kurve nach Paluch 2022 (3.500 → ×1, 5.800 → ×0,60, 7.800 → ×0,55, 10.900 → ×0,47; ab 60 Jahren flach ab 7.800), Bezug ${int(R.steps.ref.young)} bzw. ab 60 Jahren ${int(R.steps.ref.old)} am Tag. <b>Schlafdauer</b>: U-förmig nach Cappuccio 2010 – unter ${R.sleep.lo} Std. ×${n2(R.sleep.short)}, über ${R.sleep.hi} Std. ×${n2(R.sleep.long)} je ${n2(R.sleep.per)} Std. <b>Schlafrhythmus</b> (SRI, 30 Tage): Median ${R.sri.median} (Windred 2024), 5. Perzentil ×${n2(R.sri.low)}, 95. Perzentil ×${n2(R.sri.high)} (Cribb 2023). <b>Krafttraining</b>: 30–60 Min. pro Woche ×${n2(R.strength.knots[1][1])}, darüber flacher (Momma 2022), Bezug ${R.strength.ref} Min. <b>Tempo des Alterns</b>: Theil-Sen-Steigung deines Puls-Alters über die letzten 90 Tage (wöchentliche Werte), geviertelt (×${n2(R.paceDamp)}), weil die 30-Tage-Werte schwanken; 1,0 = ein Jahr pro Jahr, begrenzt auf −1 bis 3. Eine Schätzung, kein medizinischer Wert.`;
}

/** „So rechnet Puls“ – Trainingslast, direkt aus den Konstanten der Engine. */
function loadMethod() {
  const L = E.LOAD;
  const n = (v) => String(Math.round(v * 1000) / 1000).replace('.', ',');
  const n1 = (v) => v.toFixed(1).replace('.', ',');
  const H = E.HRV_STATUS;
  return `<b>Nur Training:</b> Die Last zählt Garmin-Aktivitäten und das Walking-Pad – nicht den Alltag. Im 24-Std.-Puls steckt fast die Hälfte Alltag; der würde jede Trainingsspitze verwässern. Der Strain-Ring zählt weiter den ganzen Tag. `
    + `<b>TRIMP je Aktivität</b> (Banister) aus der Form deines Pulses statt nur aus dem Ø-Puls: aus deiner eigenen Pulskurve im Zeitfenster der Aktivität, sonst aus Garmins Minuten je Pulszone (Zonenmitte nach Karvonen), beides aufs Niveau deines Ø-Pulses geschoben (höchstens ±${n(L.shift)}) – so zählen harte Intervalle so viel, wie sie wirklich kosten. Walking-Pad: deine Pulskurve in der Lauf-Zeit, sonst Gehen mit ${Math.round(L.padHrr * 100)} % der Herzfrequenzreserve. `
    + `<b>Anstrengung</b> (Session-RPE, Foster 2001): Nach jeder Einheit fragt Puls „Wie hart war es? 1–10“ (bis ${E.RPE.expire} Std. danach). sRPE = Anstrengung × Minuten. Beim Gym unterschätzt der Puls die Last – dort zählt das Größere aus Puls-TRIMP und a × sRPE. Den Faktor a eicht Puls an deinen Radfahrten (Median von TRIMP ÷ sRPE, ab ${E.RPE.calibMin} Fahrten mit Angabe, sonst ${n(E.RPE.a0)}). Ohne Angabe schätzt Puls die Anstrengung aus Sätzen, Wiederholungen und der Muskel-Belastung (${E.RPE.est[0]}–${E.RPE.est[1]}). Der Strain-Ring bleibt beim Puls. Liegt deine Anstrengung bei ${E.RPE.drift.n} Einheiten in Folge deutlich über dem, was dein Puls zeigt (gegen deinen eigenen üblichen Abstand), gibt es einen Hinweis und ein schwaches Signal fürs Infekt-Modell – nicht nach Alkohol. `
    + `<b>Verhältnis</b> akut zu chronisch als gleitende Schnitte (EWMA, Williams 2017): akut λ = ${n(L.acute)}, chronisch λ = 2 ÷ 29; entkoppelt – akut von gestern gegen chronisch von vor ${L.lag} Tagen, damit die letzte Woche nicht in beiden steckt. Ab ${L.minDays} Tagen Daten. Tage ohne Messung (Uhr nicht getragen) zählen nicht als Ruhetag – die Schnitte bleiben stehen; nach mehr als ${L.maxGap} Tagen ohne Messung lernt Puls neu.Unter ${n1(L.tiers[0])} Erholen, bis ${n1(L.tiers[1])} Erhalten, bis ${n1(L.tiers[2])} Aufbauen, darüber Überlastung, ab ${n1(L.spike)} eine Lastspitze. Das Verhältnis ist ein grober Hinweis, keine Vorhersage von Verletzungen (Impellizzeri 2020). Die Prognose rechnet 4 Tage weiter: „Plan heute“ = heute dein Ziel, danach wie gewohnt; „Pause“ = ab jetzt kein Training. `
    + `<b>Fitness, Ermüdung, Form</b> (Banister): gleitende Schnitte mit ${L.ctl} bzw. ${L.atl} Tagen, Form = Fitness − Ermüdung; frisch ab +10 % der Fitness, „im Training“ ab −10 %, sehr müde ab −30 %. `
    + `<b>Monotonie</b> (Foster 1998) = Ø ÷ Streuung der Trainingslast der letzten 7 Tage (Ruhetage zählen mit 0, Tage ohne Messung nicht); Wochenbelastung = Wochenlast × Monotonie. Deine Schwelle ist dein eigenes ${Math.round(L.pctl * 100)}. Perzentil der letzten ${L.pctlDays} Tage. `
    + `<b>HRV-Status</b> (SWC-Regel, Javaloyes 2019): dein HRV-Niveau aus dem Kalman-Filter gegen deinen Normalbereich μ ± ${n(H.swc)} σ der Nächte der letzten ${H.days} Tage (ohne Infekt-Phasen, ab ${H.min} Nächten). Schwankung: CV = Streuung ÷ Mittel von ln RMSSD über 7 Nächte, mit eigenem Normalband; „deutlich erhöht“ ab μ + ${n(H.cvHigh)} σ.`;
}

/** „So rechnet Puls“ – Recovery, direkt aus den Konstanten der Engine. */
function recoveryMethod() {
  const R = E.RECOVERY;
  const n = (v) => String(v).replace('.', ',');
  const pct = (v) => Math.round(v * 100);
  return `<b>Normalwerte:</b> Für HRV, Ruhepuls, Atemfrequenz und Hauttemperatur nimmt Puls Median und Streuung (1,4826 × MAD, robust gegen Ausreißer) deiner letzten ${R.baseNights} gültigen Nächte, höchstens ${R.baseSpan} Tage zurück. Krankheitsphasen zählen nicht mit: ${Inf.MASK_BEFORE} Tage vor bis ${Inf.MASK_AFTER} Tage nach einem markierten Infekt und Tage, an denen die Infekt-Frühwarnung mindestens „erhöht“ zeigt – dieselbe Maske wie im Infekt-Modell. So hebt ein Infekt deine Recovery danach nicht künstlich an. `
    + `<b>HRV-Filter:</b> Eine einzelne Nacht schwankt stark. Ein Kalman-Filter schätzt dein HRV-Niveau (ln RMSSD) aus allen Nächten. Wie viel eine Nacht zählt, lernt er aus deinen Schwankungen von Tag zu Tag: Messrauschen r = (1,4826 × MAD der Tagesdifferenzen)² ÷ 2, Niveau-Rauschen q = ${n(R.q)} × r. Liegt eine Nacht – oder zwei Nächte zusammen, jede für sich deutlich darunter – mehr als ${n(R.innov)} Standardabweichungen unter dem erwarteten Niveau, zeigt Puls einen akuten Einbruch (z. B. nach Alkohol), und das Niveau folgt deutlich schneller – der Filter glättet echte Einbrüche nicht weg. `
    + `<b>Zusammensetzung:</b> Drei z-Werte (Abstand zum Normalwert in eigenen Streuungen): HRV-Niveau, Ruhepuls (niedriger ist besser) und Schlaf gegen deinen Bedarf ((Schlaf − Bedarf) ÷ deine Streuung davon, ${R.sleepSd[0]}–${R.sleepSd[1]} Min.). S = ${n(R.w.hrv.toFixed(2))} × z HRV + ${n(R.w.rhr.toFixed(2))} × z Ruhepuls + ${n(R.w.sleep.toFixed(2))} × z Schlaf – korrigiert um die Korrelation der z-Werte (letzte ${R.corrDays} Tage, zur Einheitsmatrix geschrumpft mit λ = ${n(R.lambda)}), damit zwei Werte, die dasselbe sagen, nicht doppelt zählen. Atemfrequenz und Hauttemperatur ziehen ab, wenn sie mehr als ${n(R.pen.resp.from)} Streuungen über normal liegen. Recovery = 100 × Φ(S + ${n(R.offset)}): Ein ganz normaler Tag ergibt ${Math.round(E.recNeutral())} %, im Schnitt landen echte Tage bei 55–60 %. Die Punkte in „Woraus sie sich ergibt“ zeigen den Abstand zu diesem normalen Tag, die Prozente den echten Anteil an deinen Schwankungen. `
    + `<b>Genauigkeit:</b> Das ± kommt aus Messfehler (HRV-Filter, ±${R.noise.sleep} Min. Schlaf am Handgelenk) und der Zahl deiner Nächte. Änderungen unter der kleinsten bedeutsamen Änderung (${pct(R.swc)} % deiner eigenen Streuung, mindestens ${R.swcMin} Punkte) heißen „unverändert“. `
    + `<b>Wenig Daten:</b> In den ersten ${R.calibNights} Nächten rechnet Puls wie bisher (HRV ${pct(R.oldWeights.hrv)} %, Ruhepuls ${pct(R.oldWeights.rhr)} %, Schlaf ${pct(R.oldWeights.sleep)} %, nur die einzelne Nacht). HRV und Ruhepuls zählen ab ${R.minNights} eigenen Nächten, vorher „lernt noch“ (kein Garmin-Normalbereich als Ersatz). `
    + `<b>Warnsignale:</b> Es gibt nur ein Alarmsystem – die Infekt-Frühwarnung plus deine Trainingslast. Ab „erhöht“ höchstens ${R.cap.ill} % und nur locker, ab „hoch“ (oder „erhöht“ zusammen mit einer Lastspitze: Trainingslast über ${n(R.loadSpike)}) höchstens ${R.cap.alarm} % und Pause. Grün ab ${E.ZONE_LIMITS.green} %, Gelb ab ${E.ZONE_LIMITS.yellow} %.`;
}

function saveSetting(el) {
  const user = ls.get(LS.settings, {});
  const key = el.dataset.setting;
  const v = el.value.trim();
  if (key === 'sleepNeedH') {
    const h = Number(v.replace(',', '.'));
    if (v && h >= 5 && h <= 11) user.sleepNeed = Math.round(h * 60);
    else delete user.sleepNeed;
  } else if (['birthYear', 'maxHr'].includes(key)) {
    if (v && Number(v) > 0) user[key] = Number(v);
    else delete user[key];
  } else if (v) user[key] = v;
  else delete user[key];
  ls.set(LS.settings, user);
  if (state.store) analyzeStore(state.store, user);
  queueStateSync(); // gebündelt: mehrere Felder hintereinander ergeben einen Abruf
  render();
  toast('Gespeichert.');
}

// ------------------------------------------------------------------ Ereignisse

// Lifestyle-Symbol lange drücken (0,5 s): Tipp ansehen, ohne einzutragen
const lifePress = { timer: null, fired: false, x: 0, y: 0 };
app.addEventListener('pointerdown', (e) => {
  const b = e.target.closest('.lf-btn[data-act="life"]');
  clearTimeout(lifePress.timer);
  lifePress.fired = false;
  if (!b) return;
  lifePress.x = e.clientX;
  lifePress.y = e.clientY;
  lifePress.timer = setTimeout(() => {
    lifePress.fired = true;
    if (navigator.vibrate) navigator.vibrate(8);
    lifeTip(b.dataset.id);
  }, 500);
});
app.addEventListener('pointermove', (e) => {
  if (lifePress.timer && Math.hypot(e.clientX - lifePress.x, e.clientY - lifePress.y) > 10) clearTimeout(lifePress.timer);
});
for (const ev of ['pointerup', 'pointercancel']) app.addEventListener(ev, () => clearTimeout(lifePress.timer));
// Nach langem Drücken keinen Klick mehr auslösen – der träfe sonst den Hintergrund des neuen Blatts und schlösse es sofort
app.addEventListener('touchend', (e) => {
  if (lifePress.fired && e.cancelable) e.preventDefault();
}, { passive: false });
app.addEventListener('contextmenu', (e) => {
  if (e.target.closest('.lf-btn[data-act="life"]')) e.preventDefault();
});

app.addEventListener('click', async (e) => {
  const t = e.target.closest('[data-act],[data-tab],[data-range],[data-day],[data-goto],[data-info],[data-ask],[data-look],[data-coach-q],[data-ai-mode]');
  if (!t) return;
  if (t.dataset.aiMode) return setAiMode(t.dataset.aiMode);
  if (t.dataset.look) {
    Hud.setTheme(t.dataset.look);
    ls.forget(LS.theme); // setTheme schreibt selbst in den Speicher
    state.animate = 'soft';
    render();
    return;
  }
  if (t.dataset.info) return openSheet({ type: 'info', key: t.dataset.info });
  if (t.dataset.tab) return setTab(t.dataset.tab);
  if (t.dataset.day) return selectDay(Number(t.dataset.day));
  if ((t.dataset.ask || t.dataset.coachQ) && !Coach.aiEnabled()) return toast(Coach.AI_OFF_MSG);
  if ((t.dataset.ask || t.dataset.coachQ) && Coach.viaApp()) return chatViaApp(t.dataset.ask || t.dataset.coachQ);
  if (t.dataset.ask) return askCoach(t.dataset.ask);
  if (t.dataset.coachQ) {
    state.chatDraft = t.dataset.coachQ;
    if (state.tab === 'coach') render();
    else setTab('coach');
    const box = document.getElementById('askbox');
    if (box) {
      box.focus({ preventScroll: true });
      box.setSelectionRange(box.value.length, box.value.length);
    }
    return;
  }
  if (t.dataset.goto) {
    state.sel = Number(t.dataset.goto);
    state.tab = 'heute';
    state.animate = 'soft';
    render();
    window.scrollTo({ top: 0 });
    return;
  }
  if (t.dataset.range) {
    state.range = Number(t.dataset.range);
    ls.set(LS.range, state.range);
    render();
    return;
  }
  if (/^(sick|pause)-/.test(t.dataset.act || '')) return sickAction(t.dataset.act, t);
  if (aiBlocked(t.dataset.act)) return;
  switch (t.dataset.act) {
    case 'ai-on':
      setAi(true);
      break;
    case 'refresh':
      refresh();
      break;
    case 'settings':
      setTab('settings');
      break;
    case 'back':
      setTab(state.view === 'main' ? state.backTab || 'heute' : 'heute');
      break;
    case 'journal':
      openSheet({ type: 'journal', date: t.dataset.date });
      break;
    case 'life':
      if (lifePress.fired) {
        lifePress.fired = false; // langes Drücken hat schon den Tipp geöffnet
        break;
      }
      logLife(t.dataset.id);
      break;
    case 'life-del': {
      const date = Life.logDate();
      saveJournal(date, Life.removeLog(journal()[date], t.dataset.id, t.dataset.t));
      render();
      break;
    }
    case 'life-more':
      openSheet({ type: 'lifemore' });
      break;
    case 'feel': {
      const on = feelOn(state.model.days[state.model.days.length - 1].date) === 'sick';
      // Tag des Antippens (nach Mitternacht bis 4 Uhr noch der Vortag), gilt bis zum Entfernen, höchstens 3 Tage
      const date = Life.logDate();
      saveFeel(on ? {} : { date, until: E.addDays(date, 2) });
      const own = illLocal();
      // Am selben Tag wieder entfernt = Versehen: Infekt-Eintrag zurücknehmen; an späteren Tagen bleibt er
      const pos = (own.pos || []).filter((x) => !(x.src === 'feel' && x.s === date));
      if (!on && !pos.some((x) => x.s <= date && (x.e || E.addDays(x.s, 3)) >= date)) pos.push({ s: date, src: 'feel' });
      saveIll({ ...own, pos });
      if (state.store) analyzeStore(state.store, ls.get(LS.settings, {}));
      toast(on ? 'Schön, dass es dir besser geht.' : 'Notiert – Puls plant heute Ruhe ein.');
      render();
      break;
    }
    case 'split': {
      const labels = { ...ownSplits() };
      labels[t.dataset.id] = t.dataset.split;
      saveSplits(labels);
      render();
      break;
    }
    case 'more-insights':
      state.showAllInsights = !state.showAllInsights;
      render();
      break;
    case 'metrics-all':
      state.showAllMetrics = !state.showAllMetrics;
      render();
      break;
    case 'setup-list':
    case 'layout':
      openSheet({ type: t.dataset.act });
      break;
    case 'setup-sync':
    case 'setup-coach':
    case 'setup-push':
    case 'setup-pad':
    case 'setup-plan':
      openSheet({ type: t.dataset.act });
      break;
    case 'profile':
      openSheet({ type: 'profile' });
      break;
    case 'pad-log':
      openSheet({ type: 'pad-log' });
      break;
    case 'ill-yes':
    case 'ill-no':
    case 'ill-skip': {
      const act = t.dataset.act;
      const date = t.dataset.date;
      setIllAsked([...new Set([...illAsked(), date])].slice(-200));
      const own = illLocal();
      if (act === 'ill-yes') saveIll({ ...own, pos: [...(own.pos || []), { s: E.addDays(date, 1), src: 'answer' }] });
      if (act === 'ill-no') saveIll({ ...own, neg: [...new Set([...(own.neg || []), date])] });
      toast(act === 'ill-yes' ? 'Danke – Puls lernt dein Infekt-Muster.' : act === 'ill-no' ? 'Danke – Puls merkt sich, dass das kein Infekt war.' : 'Okay, Puls fragt dazu nicht mehr.');
      refreshModel();
      break;
    }
    case 'food-quick': {
      // Häufig/Favorit: sofort eintragen, ohne Claude und offline
      const src = findMeal(t.dataset.id);
      if (src) await quickLog([src], todayIso());
      break;
    }
    case 'food-yday':
      await quickLog(Food.sameAsYesterday(foodList(), todayIso(), t.dataset.type), todayIso());
      break;
    case 'food-portion': {
      const q = state.foodQuick;
      if (!q) break;
      const src = q.src.map(findMeal);
      const keep = q.ids.map(findMeal);
      if (!src.some((sm, k) => sm && keep[k])) break;
      // gleiche Einträge (IDs) mit neuer Portion – die Uhrzeit bleibt; Quelle k gehört zu Kopie k
      for (const [k, sm] of src.entries()) if (sm && keep[k]) await saveMeal({ ...Food.copyMeal(sm, { date: q.date, time: keep[k].time, portion: Number(t.dataset.p), id: q.ids[k] }), fav: keep[k].fav });
      state.foodQuick = { ...q, portion: Number(t.dataset.p), at: Date.now() };
      render();
      break;
    }
    case 'food-quick-undo': {
      const q = state.foodQuick;
      state.foodQuick = null;
      for (const id of q?.ids || []) await deleteMeal(id);
      render();
      break;
    }
    case 'water':
      await logWater(Number(t.dataset.ml) || 250, t.dataset.date || todayIso());
      break;
    case 'food-photo':
      pickFoodPhoto(t.dataset.date);
      break;
    case 'food-text':
      if (!state.demo && !Coach.viaApp() && !Coach.coachConfig().apiKey) openSheet({ type: 'setup-coach' });
      else openSheet({ type: 'food-text', date: t.dataset.date || todayIso() });
      break;
    case 'food-export': {
      // Demo: nur die Demo-Mahlzeiten – dein echtes Tagebuch bleibt außen vor
      const blob = new Blob([JSON.stringify({ app: 'Puls', version: VERSION, exported: new Date().toISOString(), ...(state.demo ? { demo: true } : {}), meals: foodList() }, null, 1)], { type: 'application/json' });
      const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(blob), download: `puls-essen-${todayIso()}${state.demo ? '-demo' : ''}.json` });
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 5000);
      break;
    }
    case 'food-wipe':
      if (state.demo) {
        // Demo: nur die Demo-Mahlzeiten leeren, das echte Tagebuch (IndexedDB) bleibt unberührt
        if (confirm('Alle Demo-Mahlzeiten löschen? Dein echtes Essens-Tagebuch bleibt erhalten.')) {
          state.demoFood = [];
          toast('Demo-Mahlzeiten gelöscht.');
          render();
        }
        break;
      }
      if (confirm('Alle Mahlzeiten und Fotos auf diesem iPhone löschen?')) {
        await FoodDB.clear();
        state.food = [];
        clearThumbs();
        state.storageInfo = undefined;
        toast('Essens-Tagebuch gelöscht.');
        render();
      }
      break;
    case 'backup':
      makeBackup();
      break;
    case 'backup-restore':
      backupInput.click();
      break;
    case 'recipe-fridge':
      if (Coach.viaApp() && !state.demo) startRecipeJob({ photoInApp: true });
      else if (!state.demo && !Coach.coachConfig().apiKey) openSheet({ type: 'setup-coach' });
      else Cam.open({ mode: 'fridge', title: 'Kühlschrank', hint: 'Kühlschrank, Vorrat oder Zutaten fotografieren – gern mehrere Fotos.', onDone: ({ images }) => startRecipeJob({ images }) });
      break;
    case 'recipe-ideas':
      if (!state.demo && !Coach.viaApp() && !Coach.coachConfig().apiKey) openSheet({ type: 'setup-coach' });
      else openSheet({ type: 'recipe-ask' });
      break;
    case 'recipe-last':
      openSheet({ type: 'recipes' });
      break;
    case 'meal-open':
      openSheet({ type: 'meal', id: t.dataset.id });
      break;
    case 'sport-q':
      setSport(t.dataset.id, t.dataset.sport);
      break;
    case 'rpe':
      saveRpe(t.dataset.date, t.dataset.id, Number(t.dataset.v));
      break;
    case 'sport-ok':
      addSportAsked(t.dataset.id);
      toast('Alles klar – bleibt Krafttraining.');
      render();
      break;
    case 'sport-pick':
      openSheet({ type: 'sport-pick', id: t.dataset.id, date: t.dataset.date });
      break;
    case 'ill-del': {
      const own = illLocal();
      saveIll({ ...own, pos: (own.pos || []).filter((x) => x.s !== t.dataset.date) });
      refreshModel();
      break;
    }
    case 'ill-add':
      openSheet({ type: 'ill-add' });
      break;
    case 'ill-model':
      openSheet({ type: 'ill-model' });
      break;
    case 'sheet-age':
    case 'sheet-stress':
    case 'sheet-health':
      openSheet({ type: t.dataset.act.slice(6), date: state.model.days[state.sel]?.date });
      break;
    case 'rec-chart':
      state.recChart = t.dataset.k;
      render();
      break;
    case 'recap-month':
      state.recapYm = t.dataset.ym;
      render();
      break;
    case 'year-open':
      openStory(Number(t.dataset.year) || undefined);
      break;
    case 'ill-method':
      openSheet({ type: 'ill-method' });
      break;
    case 'ill-cal':
      openSheet({ type: 'ill-cal' });
      break;
    case 'report-refresh':
      makeReport();
      break;
    case 'breathe':
    case 'goals':
      openSheet({ type: t.dataset.act });
      break;
    case 'act':
      openSheet({ type: 'act', idx: Number(t.dataset.idx), date: t.dataset.date || state.model.days[state.sel]?.date });
      break;
    case 'day-prev':
      selectDay(foodTodayExtra() ? state.sel : state.sel - 1);
      break;
    case 'day-next':
      if (state.sel === state.model.days.length - 1 && foodTodayPossible()) showFoodToday();
      else selectDay(state.sel + 1);
      break;
    case 'food-today':
      showFoodToday();
      break;
    case 'need-hint':
      ls.set(LS.needHint, true);
      render();
      break;
    case 'rec-hint':
      ls.set(LS.recHint, true);
      render();
      break;
    case 'setup-hide':
      ls.set(LS.setupHidden, true);
      render();
      toast('Ausgeblendet – du findest alles in den Einstellungen.');
      break;
    case 'chat-new':
      Coach.resetChat();
      state.chat = { busy: false, stream: null, status: '', error: '' };
      render();
      break;
    case 'reload':
      if (state.view === 'error') {
        state.view = 'loading';
        render();
      }
      state.error = null;
      resetRetry();
      await loadData();
      break;
    case 'diag':
      sendDiag();
      break;
    case 'demo':
      startDemo();
      break;
    case 'demo-off':
      stopDemo();
      break;
    case 'sync':
      ls.del(LS.lastTrigger);
      triggerSync();
      break;
    case 'mfa': {
      const code = document.getElementById('mfa')?.value.trim();
      if (!/^\d{4,8}$/.test(code || '')) toast('Bitte den Code aus der Garmin-E-Mail eingeben.');
      else sendMfa(code);
      break;
    }
    case 'relogin':
      if (blockedUntil()) toast('Garmin-Login pausiert – bitte später noch einmal.');
      else {
        ls.del(LS.lastTrigger);
        triggerSync({ source: 'login' });
      }
      break;
    case 'replay-onboarding':
      state.onboarding = 0;
      render();
      break;
    case 'journal-export': {
      const text = JSON.stringify(journal()); // in der Demo nur die Demo-Antworten
      try {
        await navigator.clipboard.writeText(text);
        toast('Kopiert – z. B. in Notizen einfügen.');
      } catch {
        prompt('Diesen Text kopieren:', text);
      }
      break;
    }
    case 'journal-import': {
      const text = prompt('Gesicherte Antworten einfügen:');
      if (!text) break;
      try {
        const data = JSON.parse(text);
        if (typeof data !== 'object' || data === null || Array.isArray(data)) throw new Error('Format');
        if (state.demo) state.demoJournal = { ...state.demoJournal, ...data }; // Demo: nichts Echtes überschreiben
        else ls.set(LS.journal, { ...ls.get(LS.journal, {}), ...data });
        toast(`${U.plural(Object.keys(data).length, 'Tag', 'Tage')} übernommen.`);
        render();
      } catch {
        toast('Das sieht nicht nach gesicherten Antworten aus.');
      }
      break;
    }
    case 'widget-copy':
      if (state.widget && widgetMod) {
        const code = widgetMod.widgetScript(state.widget);
        navigator.clipboard?.writeText(code).then(
          () => toast('Widget-Code kopiert – jetzt in Scriptable einfügen.'),
          () => toast('Kopieren ging nicht.'),
        );
      }
      break;
    case 'cal-copy':
      if (state.calUrl) {
        navigator.clipboard?.writeText(state.calUrl).then(
          () => toast('Link kopiert.'),
          () => toast('Kopieren ging nicht – Link bitte markieren.'),
        );
      }
      break;
    case 'logout':
      if (confirm('Passwort und Schlüssel auf diesem Gerät löschen? Morgen-Check-Antworten bleiben.')) {
        [LS.pass, LS.key, LS.demo].forEach(ls.del);
        Object.assign(state, { demo: false, store: null, model: null, box: null, view: 'loading', tab: 'heute' });
        render();
        loadData();
      }
      break;
    default:
  }
});

tabbar.addEventListener('click', (e) => {
  const t = e.target.closest('[data-tab]');
  if (t) setTab(t.dataset.tab);
});

function savePushPref(el) {
  const prefs = { ...ls.get(LS.pushPrefs, {}), [el.dataset.pushpref]: el.checked };
  ls.set(LS.pushPrefs, prefs);
  // geht verschlüsselt mit dem Zustand raus – mehrere Schalter hintereinander ergeben einen Abruf
  queueStateSync(1500);
  toast('Gespeichert – gilt ab dem nächsten Abruf.');
}

// Zuklappbare Karten auf „Heute“: offen/zu bleibt gespeichert (toggle steigt nicht auf – daher capture)
app.addEventListener(
  'toggle',
  (e) => {
    const el = e.target;
    if (!el.matches?.('details[data-fold]')) return;
    const L = layout();
    const id = el.dataset.fold;
    if (el.open === L.open.includes(id)) return;
    saveLayout({ ...L, open: el.open ? [...L.open, id] : L.open.filter((x) => x !== id) });
  },
  true,
);

app.addEventListener('change', (e) => {
  if (e.target.matches('[data-pushpref]')) savePushPref(e.target);
  if (e.target.matches('[data-report-auto]')) {
    ls.set(LS.reportAuto, e.target.checked);
    toast(e.target.checked ? 'Tagesbericht kommt jeden Morgen automatisch.' : 'Tagesbericht nur noch auf Knopfdruck.');
  }
  if (e.target.matches('[data-setting]')) saveSetting(e.target);
  if (e.target.matches('[data-coach-model]')) {
    Coach.saveCoachConfig({ model: e.target.value });
    toast('Coach-Modell gespeichert.');
  }
});

app.addEventListener('submit', async (e) => {
  e.preventDefault();
  if (e.target.dataset.form === 'unlock') {
    const pass = document.getElementById('pass').value;
    const btn = e.target.querySelector('button[type=submit]');
    btn.disabled = true;
    btn.textContent = 'Entschlüssle …';
    if (!state.box) await loadData();
    if (state.box) await unlock(state.box, pass);
  }
  if (e.target.dataset.form === 'ask') {
    const box = document.getElementById('askbox');
    const text = box.value;
    box.value = '';
    askCoach(text);
  }
});

app.addEventListener('keydown', (e) => {
  if (e.target.id === 'askbox' && e.key === 'Enter' && !e.shiftKey) {
    e.preventDefault();
    e.target.form.requestSubmit();
  }
});
app.addEventListener('input', (e) => {
  if (e.target.id === 'askbox') {
    e.target.style.height = 'auto';
    e.target.style.height = `${Math.min(140, e.target.scrollHeight)}px`;
  }
});

// Gesten: links/rechts wischen = Tag wechseln, oben nach unten ziehen = aktualisieren
let touch = null;
app.addEventListener(
  'touchstart',
  (e) => {
    // In waagerecht scrollenden Leisten (Highlights, Monate) wischt der Finger die Leiste, nicht den Tag
    touch = e.touches.length === 1 && !e.target.closest?.('[data-hscroll]') ? { x: e.touches[0].clientX, y: e.touches[0].clientY, top: window.scrollY <= 0, pull: 0 } : null;
  },
  { passive: true },
);
app.addEventListener(
  'touchmove',
  (e) => {
    if (!touch || !touch.top || state.view !== 'main' || state.tab === 'coach' || tipBusy()) return;
    const dy = e.touches[0].clientY - touch.y;
    const dx = Math.abs(e.touches[0].clientX - touch.x);
    if (dy > 0 && dy > dx) {
      touch.pull = dy;
      const p = Math.min(1, dy / 90);
      ptrEl.style.opacity = String(p);
      ptrEl.style.transform = `translate(-50%, ${Math.min(dy, 110) * 0.6}px) rotate(${p * 270}deg)`;
      ptrEl.classList.toggle('ready', dy > 90);
    }
  },
  { passive: true },
);
app.addEventListener(
  'touchend',
  (e) => {
    if (!touch) return;
    const t = touch;
    touch = null;
    ptrEl.style.opacity = '0';
    ptrEl.style.transform = 'translate(-50%, 0)';
    ptrEl.classList.remove('ready');
    if (t.pull > 90 && !tipBusy()) {
      refresh();
      return;
    }
    if (state.view !== 'main' || !DAY_TABS.includes(state.tab)) return;
    if (tipBusy()) return; // gerade im Diagramm gezogen (Tooltip) – kein Tag-Wechsel
    const dx = e.changedTouches[0].clientX - t.x;
    const dy = e.changedTouches[0].clientY - t.y;
    if (Math.abs(dx) < 70 || Math.abs(dy) > 45) return;
    if (dx > 0) selectDay(foodTodayExtra() ? state.sel : state.sel - 1);
    else if (state.sel === state.model.days.length - 1 && foodTodayPossible()) {
      if (!foodTodayExtra()) showFoodToday();
    } else selectDay(state.sel + 1);
  },
  { passive: true },
);

// Tooltips in Diagrammen (Tagespuls): Tippen zeigt den Wert, Halten und Ziehen fährt die Kurve ab
wireTips(app);
wireTips(sheetEl);

// Beim Öffnen und Zurückkehren: Daten nachladen und ggf. frischen Abruf anstoßen
// ------------------------------------------------------------------ Aufruf aus dem Widget

/** ?tab=schlaf · ?log=koffein · ?log=wasser · ?open=laufband · ?open=monat · ?open=jahr – einmal ausführen, dann aus der Adresse nehmen. */
function takeIntent() {
  const q = new URLSearchParams(location.search);
  const it = { tab: q.get('tab'), log: q.get('log'), open: q.get('open') };
  if (!it.tab && !it.log && !it.open) return null;
  history.replaceState(null, '', location.pathname + location.hash);
  return it;
}
let intent = takeIntent();
function applyIntent() {
  if (!intent || state.view !== 'main' || state.onboarding != null || !state.model || state.model.empty) return;
  const it = intent;
  intent = null;
  closeSheet();
  state.sel = state.model.days.length - 1;
  if (it.tab && [...DAY_TABS, 'coach', 'trends'].includes(it.tab)) setTab(it.tab);
  if (it.log && Life.byId[it.log]) {
    setTab('heute');
    logLife(it.log);
  }
  if (it.log === 'wasser') {
    // Widget: ein Glas Wasser (250 ml) – offline, ohne Claude
    setTab('essen');
    foodLoaded.then(() => logWater(250));
  }
  if (it.open === 'laufband') {
    setTab('heute');
    openSheet({ type: 'pad-log' });
  }
  // Monats- und Jahresrückblick (Mitteilung am Monatsersten bzw. ab 1. Dezember)
  if (it.open === 'monat' || it.open === 'jahr') {
    state.recapYm = null;
    setTab('trends');
  }
  render();
  if (it.open === 'monat') requestAnimationFrame(() => document.getElementById('monat')?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
  if (it.open === 'jahr') openStory();
  // Aus einer Mitteilung (Morgen-/Abendbericht): zum Bericht springen
  if (it.tab === 'heute' && !it.log && !it.open) requestAnimationFrame(() => document.querySelector('.card.report')?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
}

// Mitteilung angetippt, während Puls schon offen war: der Service Worker schickt die Adresse
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.addEventListener('message', (e) => {
    // Das Netz war zu langsam, der Service Worker hat inzwischen einen neuen Stand: ohne Animation austauschen
    if (e.data?.type === 'data') {
      if (!state.demo && state.store) loadData({ silent: true, swap: true });
      return;
    }
    if (e.data?.type !== 'open' || typeof e.data.url !== 'string') return;
    try {
      const q = new URL(e.data.url, location.href).searchParams;
      const it = { tab: q.get('tab'), log: q.get('log'), open: q.get('open') };
      if (it.tab || it.log || it.open) {
        intent = it;
        applyIntent();
      }
    } catch {
      /* ungültige Adresse */
    }
  });
}

document.addEventListener('visibilitychange', async () => {
  if (document.visibilityState === 'hidden' && state.tab === 'heute') markReportSeen();
  if (document.visibilityState === 'visible') {
    intent = takeIntent() || intent;
    applyIntent();
  }
  if (document.visibilityState !== 'visible' || state.demo) return;
  // Hängt die App beim Laden, ohne Daten oder mit Fehler: beim Zurückkommen gleich nochmal
  if (['loading', 'nodata', 'error'].includes(state.view)) {
    resetRetry();
    await restartHangingLoad();
    await loadData({ silent: true });
    if (state.view === 'main') autoSync();
    return;
  }
  if (state.view !== 'main') return;
  if (state.stale || Date.now() - state.lastFetch > 60e3) await loadData({ silent: true });
  autoSync();
});
// Netz wieder da: letzten Stand bzw. Fehleransicht gleich ersetzen
window.addEventListener('online', () => {
  if (state.demo || !(state.stale || ['loading', 'nodata', 'error'].includes(state.view))) return;
  resetRetry();
  loadData({ silent: true });
});
setInterval(() => {
  if (document.visibilityState === 'visible' && state.view === 'main' && !state.demo && !state.syncing && !state.chat.busy) loadData({ silent: true });
}, 5 * 60e3);
// Neue Tageszeit (z. B. 18 Uhr → Abendbericht): bei offener App einmal neu zeichnen, dann folgt der passende Bericht
let lastPhase = Coach.reportPhase().key;
setInterval(() => {
  const k = Coach.reportPhase().key;
  if (k === lastPhase) return;
  lastPhase = k;
  if (document.visibilityState === 'visible' && state.view === 'main' && state.tab === 'heute' && !state.sheet) render();
}, 60e3);

/** Würde ein Neuladen gerade etwas kaputt machen (offenes Blatt, Foto-Analyse, Coach-Antwort, Eingabe)? */
function updateBlocked({ hidden = false } = {}) {
  if (state.sheet || state.foodJob || state.chat.busy || document.body.classList.contains('cam-open')) return true;
  if (document.getElementById('askbox')?.value.trim()) return true;
  const el = document.activeElement;
  if (!el || !el.matches?.('input, textarea, select, [contenteditable="true"]')) return false;
  // Beim Wechsel in den Hintergrund zählt ein fokussiertes Feld nur, wenn schon etwas darin steht
  return !hidden || el.isContentEditable || fieldDirty(el);
}

if ('serviceWorker' in navigator && location.protocol === 'https:') {
  // Neue Version: sobald der neue Service Worker übernimmt, neu laden – aber nie mitten in einer Eingabe.
  // Sonst ein Hinweis zum Antippen; von selbst lädt Puls dann beim nächsten Wechsel in den Hintergrund.
  const hadController = !!navigator.serviceWorker.controller;
  let pending = false;
  let reloaded = false;
  const reloadNow = () => {
    if (reloaded) return;
    reloaded = true;
    location.reload();
  };
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    // Erster Start: die Daten kamen noch am Service Worker vorbei – einmal über ihn holen, damit Puls auch offline startet
    if (!hadController) {
      if (state.store && !state.demo) loadData({ silent: true }); // nicht auf dem Sperrbildschirm (Passwortfeld bliebe sonst nicht)
      return;
    }
    if (pending || reloaded) return;
    pending = true;
    if (!updateBlocked()) return reloadNow();
    document.getElementById('updnote')?.remove();
    const note = document.createElement('button');
    note.id = 'updnote';
    note.className = 'updnote';
    note.textContent = 'Neue Version – tippen zum Laden';
    note.addEventListener('click', () => {
      if ((state.foodJob?.busy || state.chat.busy) && !confirm('Gerade läuft noch eine Auswertung. Trotzdem neu laden?')) return;
      reloadNow();
    });
    document.body.appendChild(note);
  });
  document.addEventListener('visibilitychange', () => {
    if (pending && document.visibilityState === 'hidden' && !updateBlocked({ hidden: true })) reloadNow();
  });
  navigator.serviceWorker
    .register('sw.js', { updateViaCache: 'none' })
    .then((reg) => {
      const check = () => reg.update().catch(() => {});
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') check();
      });
      setInterval(check, 30 * 60e3);
    })
    .catch(() => {});
}

// Für den Selbsttest (tests/live_check.mjs): nur Anzahlen, keine Werte
window.__puls = {
  version: VERSION,
  summary() {
    const m = state.model;
    if (!m || m.empty) return { version: VERSION, view: state.view, status: state.store?.status || null, days: 0, cardErrors: cardErrors.n, fault: state.fault?.kind || null };
    const count = (f) => m.days.filter(f).length;
    return {
      version: VERSION,
      view: state.view,
      status: state.store?.status || null,
      days: m.days.length,
      cardErrors: cardErrors.n, // ausgeblendete Karten (nur Anzahl)
      latestIsToday: m.days[m.days.length - 1].date === todayIso(),
      sleep: count((d) => d.sleep),
      levels: count((d) => d.sleep?.levels?.length),
      hrv: count((d) => d.hrv != null),
      rhr: count((d) => d.rhr != null),
      hist: count((d) => Array.isArray(d.raw.hr?.hist)),
      series: count((d) => d.raw.hr?.series?.length),
      stressSeries: count((d) => d.stressSeries?.length),
      acts: m.days.reduce((s, d) => s + d.acts.length, 0),
      recovery: count((d) => d.recovery != null),
      zones: { green: count((d) => d.zone === 'green'), yellow: count((d) => d.zone === 'yellow'), red: count((d) => d.zone === 'red') },
      healthAge: !!E.healthAge(m, undefined, profile()),
      training: (() => {
        // Nur Anzahlen und Garmin-Typen (keine Werte): greift die Erkennung Gym/Rad?
        const acts = m.days.slice(-42).flatMap((d) => d.acts);
        const kinds = { gym: 0, bike: 0, run: 0, other: 0 };
        for (const a of acts) kinds[T.activityKind(a)]++;
        const gymActs = acts.filter((a) => T.activityKind(a) === 'gym');
        return { kinds, types: [...new Set(acts.map((a) => a.type))], kindByType: Object.fromEntries(acts.map((a) => [a.type, T.activityKind(a)])), withPower: acts.filter((a) => a.pwr != null).length, gymWithSplit: gymActs.filter((a) => T.splitOf(a)).length, planKind: T.trainingPlan(m, m.days.length - 1).kind };
      })(),
      coachContextChars: E.coachContext(m, journal()).length,
      // Infekt-Modell: läuft es? (nur Anzahl der Tage mit Wahrscheinlichkeit, keine Infekte)
      illnessDays: m.days.filter((d) => d.ill?.p != null).length,
      // Feindaten der Nacht: in wie vielen der letzten 30 Tage vorhanden (nur Anzahlen) und Felder je Abruf-Teil
      fine: Object.fromEntries(E.dataCoverage(m).items.map((x) => [x.key, x.n])),
      curves: count((d) => d.sleep?.hrC?.length || d.sleep?.hrvC?.length),
      inventory: Object.fromEntries(['sleep', 'hrv', 'stats'].map((k) => [k, Object.keys(state.store?.inventory?.[k] || {}).length])),
      watchSyncH: (() => {
        const w = E.watchSyncState(state.store, new Date());
        return w ? Math.round(w.hours) : null;
      })(),
    };
  },
  skipOnboarding() {
    state.onboarding = null;
    ls.set(LS.onboarded, true);
    render();
  },
};

(async () => {
  Hud.enablePings();
  Hud.boot();
  render();
  // Sofortstart aus dem Speicher und frischer Abruf laufen parallel (wer zuerst da ist, zeichnet)
  quickRun = quickStart()
    .catch(() => false)
    .finally(() => (quickRun = null));
  await loadData();
  applyIntent();
  autoSync();
  checkPush();
})();
