// Hilfen für die Guard-Tests: Von Garmin kommen nur Messwerte, jede Bewertung rechnet Puls selbst.

const KEYS = new Set(['score', 'te', 'ate', 'load', 'vo2max', 'lthr', 'readiness']);

/** Alle Schlüssel, die nach einer Garmin-Bewertung aussehen (Pfad je Fund). */
export function garminScoresIn(obj, path = '') {
  const found = [];
  if (Array.isArray(obj)) obj.forEach((v, i) => found.push(...garminScoresIn(v, `${path}[${i}]`)));
  else if (obj && typeof obj === 'object') {
    for (const [k, v] of Object.entries(obj)) {
      const here = `${path}.${k}`;
      const garminNeed = /\.days\.[^.]+\.sleep$/.test(path) && ['need', 'needActual'].includes(k); // Garmins Schlafbedarf im Speicher
      if (KEYS.has(k) || k.startsWith('bb') || /garminscore|readiness|battery|vo2/i.test(k) || (/(^|\.)hrv$/.test(path) && ['status', 'low', 'high'].includes(k)) || garminNeed) found.push(here);
      found.push(...garminScoresIn(v, here));
    }
  }
  return found;
}

/** Wie ältere Daten aussahen: Garmins Bewertungen in jedem Tag und im Profil. */
export function withLegacyScores(store) {
  const s = structuredClone(store);
  s.profile = { ...(s.profile || {}), vo2max: 52, lthr: 168 };
  for (const d of Object.values(s.days)) {
    if (d.sleep) Object.assign(d.sleep, { score: 82, bb: 55, need: 600, needActual: 620 });
    if (d.hrv) Object.assign(d.hrv, { status: 'BALANCED', low: 20, high: 90 });
    if (d.stats) Object.assign(d.stats, { bbHigh: 90, bbLow: 20, bbNow: 60, bbWake: 85, bbCharged: 55, bbDrained: 40 });
    if (d.stressDay) d.stressDay.bb = [[600, 80]];
    for (const a of d.acts || []) Object.assign(a, { load: 120, te: 3.4, ate: 1.2 });
  }
  return s;
}

/** Text, der nach einer Garmin-Bewertung klingt (für den Coach-Kontext). Puls' eigener „Schlaf-Score (von Puls berechnet)“
 *  und die eigene „Cardio-Fitness (VO₂max, von Puls geschätzt)“ sind erlaubt. */
export const GARMIN_SCORE_TEXT = /Garmin-Score|VO₂(?!max, von Puls geschätzt)|VO2(?!max, von Puls geschätzt)|Body Battery|Battery|Readiness|Trainingseffekt|BALANCED|Garmin-Schlaf-Score|Garmins Schlaf-Score|Schlaf-Score(?! \(von Puls berechnet)/i;
