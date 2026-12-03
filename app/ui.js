// Puls – kleine Anzeige-Regeln ohne DOM: Pfeil und Farbe bei Veränderungen, geschützte Leerzeichen,
// Einzahl/Mehrzahl und die Wisch-Geste für Blätter. Reine Funktionen (tests/ui.test.mjs).

/** Unter dieser relativen Änderung gilt ein Wert als gleich geblieben (grau, kein Rot/Grün). */
export const FLAT_REL = 0.03;

/** Pfeil = Richtung. Die Farbe kommt getrennt aus der Bewertung. */
export const ARROW = { up: '▲', down: '▼', flat: '•' };

const num = (v) => typeof v === 'number' && Number.isFinite(v);

/** Richtung einer Änderung: 'up', 'down' oder 'flat' (unter 3 % vom alten Wert). */
export function changeDir(cur, prev, rel = FLAT_REL) {
  if (!num(cur) || !num(prev)) return null;
  const diff = cur - prev;
  const ref = Math.abs(prev) || Math.abs(cur);
  if (diff === 0 || (ref > 0 && Math.abs(diff) < rel * ref)) return 'flat';
  return diff > 0 ? 'up' : 'down';
}

/**
 * Bewertung einer Änderung als CSS-Klasse: 'up' (gut), 'down' (schlecht), 'flat' (grau).
 * betterUp = null → neutral (z. B. Strain: weniger ist nicht schlecht, mehr nicht gut).
 */
export function changeTone(cur, prev, betterUp = true, rel = FLAT_REL) {
  const dir = changeDir(cur, prev, rel);
  if (!dir || dir === 'flat' || betterUp == null) return 'flat';
  return (dir === 'up') === betterUp ? 'up' : 'down';
}

// Einheiten, vor denen nie umgebrochen werden soll („72 bpm“, „7,5 Std.“, „30 %“)
const UNITS = '%|‰|ms|bpm|spm|kcal|kJ|kg|g|mg|µg|km|cm|mm|m|ml|l|min|Min\\.|Std\\.|h|s|°C|°|W|U\\/min|km\\/h|Uhr|x';
const UNIT_RE = new RegExp(`(\\d) (?=(?:${UNITS})(?![\\p{L}\\d]))`, 'gu');

/**
 * Setzt ein geschütztes Leerzeichen zwischen Zahl und Einheit. Bei HTML nur im sichtbaren Text –
 * nie in Tags/Attributen (SVG-Pfade!) und nie in Eingabefeldern (<textarea>), damit getippter Text bleibt.
 */
export function nbspUnits(text) {
  if (text == null) return '';
  const s = String(text);
  if (!s.includes('<')) return s.replace(UNIT_RE, '$1\u00a0');
  return s
    .split(/(<textarea[\s\S]*?<\/textarea>|<[^>]*>)/i)
    .map((part, i) => (i % 2 ? part : part.replace(UNIT_RE, '$1\u00a0')))
    .join('');
}

/** „1 Mahlzeit“ / „3 Mahlzeiten“ – Zahl plus richtige Form. */
export const plural = (n, one, many) => `${n}\u00a0${n === 1 ? one : many}`;

/** Wisch-Geste nach unten: ab 120 px oder bei schnellem Wischen (≥ 0,6 px/ms über mind. 40 px) schließen. */
export const SWIPE = { dist: 120, speed: 0.6, minDist: 40 };
export function swipeCloses(dy, ms) {
  if (!num(dy) || dy <= 0) return false;
  if (dy >= SWIPE.dist) return true;
  return num(ms) && ms > 0 && dy >= SWIPE.minDist && dy / ms >= SWIPE.speed;
}
