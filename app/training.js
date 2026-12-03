// Trainings-Coach: lernt aus deinen Garmin-Aktivitäten, was du trainierst (Gym im Push/Pull-Wechsel,
// Rad), und empfiehlt für heute das Passende – mit Dauer (Rad) bzw. Volumen und Intensität (Gym).
//
// Grundlagen (vereinfacht, für Freizeitsportler):
// - HRV-gesteuertes Training: hart nur, wenn HRV und Recovery es zulassen; HRV-Niveau unter dem Normalbereich
//   (SWC) höchstens moderat, über dem Normalbereich bei stark steigender Last locker, stark schwankende HRV (CV)
//   kein Maximaltraining (Kiviniemi 2007, Plews 2012, Vesterinen 2016, Javaloyes 2019).
// - Autoregulation im Krafttraining über Wiederholungen in Reserve (RIR): an schlechten Tagen weniger
//   Sätze und nicht bis zum Versagen (Helms 2016, Zourdos 2016).
// - Zu wenig Schlaf senkt Kraft und Ausdauer und erhöht das Verletzungsrisiko (Fullagar 2015).
// - Trainingslast akut zu chronisch (EWMA, entkoppelt): über 1,3 steigt sie schnell – vorsichtig gelesen, das
//   Verhältnis sagt Verletzungen nicht sicher voraus (Gabbett 2016, Williams 2017, Impellizzeri 2020).
// - Infekt-Zeichen: kein intensives Training; „Neck-Check“ – Symptome unterhalb des Halses = Pause.
// - Dieselbe Muskelgruppe braucht rund 48 Stunden, nach sehr harten Einheiten eher 72 (Schoenfeld 2016,
//   McLester 2003). Hart heißt: Anstrengung ab 8 von 10 (Session-RPE, Foster 2001; Day 2004) oder deutlich mehr
//   Last als dein gewohntes Gym.
// - Muskelkater und Energie am Morgen: Wer sich trotz grüner Recovery leer fühlt, trainiert mit weniger Volumen;
//   starker Muskelkater in einer Region → der andere Split (Hooper 1995, Saw 2016: Gefühl ergänzt die Messung).

import { activityKind, activityTitle, shortLabel, sportLabel } from './sport.js';
import { LOAD, RPE, SORE_LABELS, clamp, fmtDur, hrZones, illnessRisk, isNum, median, strainFromTrimp, trimpFromStrain, trimpWeight } from './engine.js';
import { feelOf, soreAt } from './lifestyle.js';

export const KINDS = { gym: 'Gym', bike: 'Rad', run: 'Laufen', other: 'Sonstiges' };
export const SPLITS = { push: 'Push', pull: 'Pull', legs: 'Beine', upper: 'Oberkörper', lower: 'Unterkörper', full: 'Ganzkörper' };

// Art einer Aktivität: Garmins Sportart hat Vorrang (siehe sport.js)
export { activityKind };

/** Split einer Gym-Einheit: selbst markiert (labels[id]) oder aus dem Namen („Push“, „Pull“ …). */
export function splitOf(a, labels = {}) {
  if (a?.id != null && SPLITS[labels[a.id]]) return labels[a.id]; // nur Push/Pull …, keine Sportart-Korrektur
  const n = String(a?.name || '').toLowerCase();
  if (/push|drück|brust|chest|schulter/.test(n)) return 'push';
  if (/pull|zieh|rücken|back|bizeps/.test(n)) return 'pull';
  if (/bein|leg|lower|unterkörper/.test(n)) return 'legs';
  if (/oberkörper|upper/.test(n)) return 'upper';
  if (/ganzkörper|full/.test(n)) return 'full';
  return null;
}

/**
 * Push/Pull usw. für alle Gym-Einheiten: aus deiner Markierung oder dem Namen – dazwischen im Wechsel
 * ergänzt (Push → Pull → Push …), vorwärts und rückwärts ab der nächsten bekannten Einheit.
 * Ergebnis: { map: { id: split }, inferred: Set(ids) }. Ohne eine bekannte Einheit bleibt alles offen.
 */
const effCache = new WeakMap();
export function effectiveLabels(model, labels = {}) {
  const key = JSON.stringify(labels || {});
  const hit = effCache.get(model);
  if (hit && hit.key === key) return hit.value;
  const seq = [];
  for (const d of model.days || []) for (const a of d.acts || []) if (activityKind(a) === 'gym' && (a.dur || 0) >= 600 && a.id != null) seq.push(a);
  const split = seq.map((a) => splitOf(a, labels));
  const kinds = new Set(split.filter(Boolean));
  const order = kinds.has('legs') ? ['push', 'pull', 'legs'] : kinds.has('upper') || kinds.has('lower') ? ['upper', 'lower'] : ['push', 'pull'];
  const inferred = new Set();
  const step = (sp, dir) => (order.includes(sp) ? order[(order.indexOf(sp) + dir + order.length) % order.length] : null);
  for (let k = 1; k < seq.length; k++) {
    if (!split[k] && split[k - 1]) {
      split[k] = step(split[k - 1], 1);
      if (split[k]) inferred.add(seq[k].id);
    }
  }
  for (let k = seq.length - 2; k >= 0; k--) {
    if (!split[k] && split[k + 1]) {
      split[k] = step(split[k + 1], -1);
      if (split[k]) inferred.add(seq[k].id);
    }
  }
  const map = { ...labels };
  seq.forEach((a, k) => {
    if (split[k]) map[a.id] = split[k];
  });
  const value = { map, inferred };
  effCache.set(model, { key, value });
  return value;
}

/** Split-Namen („Push“, „Pull“ …) für den Rückblick einer Einheit (sport.js: workoutRecap) – mit ergänzten Splits. */
export function splitNamer(model, labels = {}) {
  const map = effectiveLabels(model, labels).map;
  return (a) => (activityKind(a) === 'gym' ? SPLITS[splitOf(a, map)] || null : null);
}

const quant = (arr, q) => {
  const a = arr.filter(isNum).sort((x, y) => x - y);
  if (!a.length) return null;
  const pos = (a.length - 1) * q;
  const lo = Math.floor(pos);
  return a[lo] + (a[Math.min(a.length - 1, lo + 1)] - a[lo]) * (pos - lo);
};
const round15 = (m) => Math.max(30, Math.round(m / 15) * 15);

/** Was und wie du trainierst – aus den letzten 6 Wochen (ohne heute). */
export function trainingProfile(model, i = model.days.length - 1, { labels = {}, weeks = 6 } = {}) {
  const S = model.settings;
  const eff = effectiveLabels(model, labels);
  const raw = labels;
  labels = eff.map;
  const sessions = [];
  for (let k = Math.max(0, i - weeks * 7); k <= i; k++) {
    const d = model.days[k];
    for (const a of d.acts || []) {
      const kind = activityKind(a);
      const min = (a.dur || 0) / 60;
      if (min < 10) continue;
      sessions.push({
        date: d.date,
        idx: k,
        today: k === i,
        kind,
        split: kind === 'gym' ? splitOf(a, labels) : null,
        id: a.id ?? null,
        name: activityTitle(a),
        sport: sportLabel(a),
        min,
        avgHr: a.avgHr ?? null,
        trimp: a.trimp ?? null,
        strain: a.strain ?? null,
      });
    }
  }
  const past = sessions.filter((x) => !x.today);
  // Pro Woche nur über die Tage rechnen, für die es Daten gibt (sonst wirken neue Nutzer untertrainiert)
  const avail = i - Math.max(0, i - weeks * 7);
  const spanWeeks = Math.min(weeks, Math.max(7, avail) / 7);
  const per = (kind) => {
    const list = past.filter((x) => x.kind === kind);
    if (!list.length) return null;
    const days = [...new Set(list.map((x) => x.idx))].sort((a, b) => a - b);
    const gaps = days.slice(1).map((v, j) => v - days[j]);
    const last = list[list.length - 1];
    const hrs = list.map((x) => x.avgHr);
    const perMin = list.filter((x) => isNum(x.trimp) && x.min > 0).map((x) => x.trimp / x.min);
    return {
      kind,
      count: list.length,
      perWeek: Math.round((list.length / spanWeeks) * 10) / 10,
      typicalMin: median(list.map((x) => x.min)),
      gap: gaps.length ? median(gaps) : 7,
      last,
      daysSince: i - last.idx,
      hr: { easy: quant(hrs, 0.25), normal: quant(hrs, 0.5), hard: quant(hrs, 0.8) },
      trimpPerMin: perMin.length ? median(perMin) : null,
    };
  };
  const gym = per('gym');
  const bike = per('bike');
  if (gym) {
    const splits = past.filter((x) => x.kind === 'gym').map((x) => x.split);
    gym.splits = [...new Set(splits.filter(Boolean))];
    gym.lastSplit = gym.last.split;
    // Zum Antippen: letzte Einheit ohne eigene Angabe (unbekannt oder nur im Wechsel ergänzt)
    gym.unlabeled = !splitOf(gym.last, raw) || eff.inferred.has(gym.last.id) ? gym.last : null;
    gym.guess = gym.unlabeled ? gym.last.split : null;
  }
  // Trainingstage in Folge bis gestern
  let streak = 0;
  for (let k = i - 1; k >= 0 && model.days[k].acts?.some((a) => (a.dur || 0) >= 600); k--) streak++;
  const today = sessions.filter((x) => x.today);
  const main = gym && bike ? (gym.count >= bike.count ? 'gym' : 'bike') : gym ? 'gym' : bike ? 'bike' : null;
  return { gym, bike, run: per('run'), main, streak, today, sessions: past.length, zones: hrZones(model.days[i].rhrRef, S.maxHr) };
}

/** Reihenfolge der Splits (Push → Pull, mit Beinen Push → Pull → Beine, oder Ober-/Unterkörper). */
const splitOrder = (gym) => (gym?.splits?.includes('legs') ? ['push', 'pull', 'legs'] : gym?.splits?.includes('upper') ? ['upper', 'lower'] : ['push', 'pull']);

/** Nächster Split im Wechsel (Push → Pull → Push … oder mit Beinen: Push → Pull → Beine). */
export function nextSplit(gym) {
  if (!gym) return null;
  const order = splitOrder(gym);
  const last = gym.lastSplit;
  if (!last || !order.includes(last)) return null;
  return order[(order.indexOf(last) + 1) % order.length];
}

/**
 * Welcher Split heute? Der fällige im Wechsel – außer seine Muskeln haben starken Muskelkater (ab 4 von 5) oder die
 * letzte Einheit braucht noch Erholung (48–72 Std.). Dann der nächste im Wechsel, der frei ist. Ergebnis:
 * { split, why } (why nur bei einem Wechsel), { none: true, why } (alle brauchen noch Zeit) oder null (ohne Split).
 */
export function pickSplit(gym, rec = {}, feel = null) {
  const first = nextSplit(gym);
  if (!first) return null;
  const order = splitOrder(gym);
  const at = order.indexOf(first);
  const cands = [...order.slice(at), ...order.slice(0, at)];
  const block = (sp) => {
    const regions = SPLIT_REGIONS[sp] || [];
    const region = regions.find((r) => (soreAt(feel, r) ?? 0) >= 4);
    if (region) return { sore: soreAt(feel, region), region };
    const r = rec[sp];
    return r && !r.ready ? { rec: r } : null;
  };
  const why0 = block(first);
  if (!why0) return { split: first, why: null };
  const free = cands.slice(1).find((sp) => !block(sp));
  // ohne gewählte Region gilt der Muskelkater überall – dann keine Region im Text
  const reason = why0.region
    ? `Muskelkater${feel?.where?.length ? ` ${SORE_LABELS[why0.region]}` : ''} (${why0.sore} von 5)`
    : `${SPLITS[first]} ${why0.rec.days === 1 ? 'gestern' : `vor ${why0.rec.days} Tagen`}${why0.rec.hard ? ` war hart${why0.rec.rpe ? ` (Anstrengung ${why0.rec.rpe}/10)` : ''}` : ''} – die Muskeln brauchen rund ${why0.rec.need} Stunden`;
  if (free) return { split: free, why: `${reason} – heute ${SPLITS[free]} statt ${SPLITS[first]}.` };
  const others = cands.slice(1);
  if (why0.region && others.every((sp) => block(sp)?.region)) return { none: true, split: first, why: `${reason} – heute schont ihn kein Split.` };
  return { none: true, split: first, why: `${reason}, und ${others.map((x) => SPLITS[x]).join('/')} braucht auch noch Zeit.` };
}

/** Muskel-Regionen je Split (für Muskelkater). */
export const SPLIT_REGIONS = { push: ['chest'], pull: ['back'], legs: ['legs'], upper: ['chest', 'back'], lower: ['legs'], full: ['chest', 'back', 'legs'] };

/**
 * Erholung je Split: letzte Einheit jedes Splits in den letzten 3 Tagen vor Tag i und wie lange sie braucht – 48 Std.,
 * nach einer harten Einheit 72 Std. (Anstrengung ab 8 bzw. Last ≥ 1,3 × dein übliches Gym). Ohne Uhrzeit des Trainings
 * heute rechnet Puls in ganzen Tagen. Ergebnis: { push: { days, need, ready, rpe, hard, date }, … }
 */
export function splitRecovery(model, i = model.days.length - 1, labels = {}) {
  const map = effectiveLabels(model, labels).map;
  const loads = [];
  for (let k = Math.max(0, i - 42); k < i; k++) for (const a of model.days[k].acts || []) if (activityKind(a) === 'gym' && (a.dur || 0) >= 600 && isNum(a.trainLoad)) loads.push(a.trainLoad);
  const typical = loads.length >= 3 ? median(loads) : null;
  const out = {};
  for (let k = i - 1; k >= Math.max(0, i - 3); k--) {
    for (const a of model.days[k].acts || []) {
      if (activityKind(a) !== 'gym' || (a.dur || 0) < 600) continue;
      const sp = splitOf(a, map);
      if (!sp || out[sp]) continue;
      const rpe = isNum(a.rpe) ? a.rpe : null;
      const hard = (rpe ?? a.rpeEst ?? 0) >= RPE.hard || (typical != null && isNum(a.trainLoad) && a.trainLoad >= 1.3 * typical);
      const need = hard ? 72 : 48;
      const days = i - k;
      out[sp] = { days, need, ready: days * 24 >= need, rpe, hard, date: model.days[k].date };
    }
  }
  return out;
}

const LEVELS = ['locker', 'moderat', 'normal', 'hart'];
const wd = (iso) => ['So', 'Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa'][new Date(iso + 'T12:00:00Z').getUTCDay()];
const when = (days, iso) => (days === 1 ? 'gestern' : days === 2 ? 'vorgestern' : `${wd(iso)}, vor ${days} Tagen`);

/**
 * Trainingsempfehlung für heute.
 * Ergebnis: { kind: 'gym'|'bike'|'rest'|'done'|'none', title, sub, level, bullets, alt, … }
 */
export function trainingPlan(model, i = model.days.length - 1, { labels = {}, feel = null, journal = {}, sick = null } = {}) {
  const d = model.days[i];
  const prof = trainingProfile(model, i, { labels });
  const ill = illnessRisk(model, i, { feel, journal });
  const base = { profile: prof, ill, date: d.date };
  // Krankheitsmodus (``sick`` = returnPlan): Pause, dann locker, dann steigern – kein Ziel-Strain
  if (sick?.on) return { ...base, ...sickPlan(model, i, sick), sick };
  if (d.recovery == null) {
    return { ...base, kind: 'none', title: 'Warte auf deine Nacht', sub: 'Sobald Schlaf und HRV da sind, steht hier dein Training.', bullets: [], level: null };
  }
  const bullets = [];
  const R = d.recovery;
  const hrvComp = d.comps?.find((c) => c.key === 'hrv');
  // gefiltertes HRV-Niveau (Kalman), sonst die Nacht selbst
  const hrvPct = hrvComp ? Math.round(100 * ((hrvComp.level ?? hrvComp.value) / hrvComp.ref - 1)) : null;
  const sleepShort = (isNum(d.sleepMin) && d.sleepMin < 6 * 60) || (isNum(d.perf) && d.perf < 70);
  const ratio = d.load?.ratio ?? null;

  const why = `Recovery ${R} %${hrvPct != null ? `, HRV ${hrvPct >= 0 ? '+' : '−'}${Math.abs(hrvPct)} % gegenüber normal` : ''}${isNum(d.sleepMin) ? `, ${fmtDur(d.sleepMin)} Std. Schlaf` : ''}.`;

  // 1) Krank oder deutliche Infekt-Zeichen: Pause
  if (ill.level >= 3 || feel === 'sick') {
    return {
      ...base,
      kind: 'rest',
      level: 'pause',
      title: 'Heute Pause',
      sub: feel === 'sick' ? 'Du fühlst dich angeschlagen – dein Körper braucht die Energie jetzt fürs Immunsystem.' : 'Deutliche Infekt-Zeichen in der Nacht.',
      bullets: [...ill.signals.filter((x) => x.key !== 'feel').slice(0, 3).map((x) => x.text), 'Training mit beginnendem Infekt verlängert ihn oft – und kann im Extremfall das Herz belasten (Myokarditis-Risiko).'],
      alt: 'Wenn du dich gut fühlst: 20–30 Min. Spazierengehen an der frischen Luft.',
    };
  }

  // 2) Heute schon trainiert?
  // (ab 30 Trainingsminuten gilt der Tag als erledigt – auch wenn der Strain knapp unter dem Ziel bleibt)
  const doneToday = prof.today.filter((x) => x.kind === 'gym' || x.kind === 'bike' || x.kind === 'run');
  const doneMin = doneToday.reduce((t, x) => t + x.min, 0);
  if (doneToday.length && d.target && ((d.strain ?? 0) >= d.target.low || doneMin >= 30)) {
    const f1 = (v) => v.toFixed(1).replace('.', ',');
    const inTarget = (d.strain ?? 0) >= d.target.low;
    return {
      ...base,
      kind: 'done',
      level: null,
      title: `Erledigt: ${doneToday.map((y) => (y.kind === 'gym' ? `Gym${y.split ? ` · ${SPLITS[y.split]}` : ''}` : `${y.sport} · ${Math.round(y.min)} Min.`)).join(' + ')}`,
      sub: inTarget
        ? `Strain ${f1(d.strain ?? 0)} – im Ziel ${f1(d.target.low)}–${f1(d.target.high)}. Jetzt zählt die Erholung.`
        : `Strain ${f1(d.strain ?? 0)} – knapp unter dem Ziel ${f1(d.target.low)}–${f1(d.target.high)}. Ein lockerer Spaziergang reicht, kein zweites Training nötig.`,
      bullets: ['Eiweiß in den nächsten 2 Stunden (ca. 30–40 g).', 'Heute Abend rechtzeitig ins Bett – siehe Schlafenszeit.'],
    };
  }

  // 3) Intensitätsstufe aus Recovery, HRV, Schlaf, Last und Infekt-Zeichen
  let lv = R < 34 ? 0 : R < 50 ? 1 : R < 80 ? 2 : 3;
  const reasons = [];
  if (R >= 80 && hrvComp && hrvComp.z < 0) lv = Math.min(lv, 2);
  if (d.hrvAcute && lv > 2) {
    lv = 2;
    reasons.push('Deine HRV liegt heute deutlich unter deinem Verlauf – solide, aber nicht hart.');
  }
  // HRV-Status nach der SWC-Regel (Javaloyes 2019): Niveau gegen deinen Normalbereich, dazu die Schwankung (CV)
  const hrvState = d.hrvStatus?.state ?? d.hrvTrend ?? null;
  if (hrvState === 'low' && lv > 1) {
    lv = 1;
    reasons.push('Dein HRV-Niveau liegt unter deinem Normalbereich – heute höchstens moderat.');
  }
  if (sleepShort && lv > 0) {
    lv--;
    reasons.push('Kurze Nacht – Kraft und Koordination sind heute schwächer, Verletzungsrisiko höher.');
  }
  // Last vorsichtig lesen: ein grober Hinweis, keine Verletzungsvorhersage (Impellizzeri 2020)
  if (hrvState === 'high' && ratio != null && ratio > LOAD.tiers[2] && lv > 0) {
    lv = 0;
    reasons.push('Deine HRV liegt über normal, während deine Last schnell steigt – das kann auf Ermüdung hindeuten. Heute locker.');
  } else if (ratio != null && ratio > LOAD.spike && lv > 0) {
    lv--;
    reasons.push(`Du hast zuletzt deutlich mehr trainiert als gewohnt (${ratio.toFixed(1).replace('.', ',')}× dein Niveau) – heute eher zurücknehmen.`);
  } else if (ratio != null && ratio > LOAD.tiers[2] && lv > 2) {
    lv = 2;
    reasons.push('Deine Last steigt schnell – heute solide, aber nicht hart.');
  }
  if (d.hrvStatus?.cvHigh && lv > 2) {
    lv = 2;
    reasons.push('Deine HRV schwankt gerade deutlich mehr als sonst – heute kein Maximaltraining.');
  }
  // Gefühl am Morgen (Morgen-Check): trotz grüner Recovery leer → 20 % weniger Volumen
  const am = feelOf(journal, d.date);
  if (am?.energy != null && am.energy <= 2 && d.zone === 'green' && lv > 1) {
    lv = 1;
    reasons.push(`Du fühlst dich heute leer (Energie ${am.energy} von 5) – trotz grüner Recovery 20 % weniger Volumen.`);
  }
  if (ill.level === 2 && lv > 0) {
    lv = 0;
    reasons.push('Infekt-Frühzeichen – nur locker, kein Gym-Volumen.');
  } else if (ill.level === 1) {
    if (lv > 1) lv = 1;
    const sig = ill.signals.filter((x) => ['rhr', 'hrv', 'resp', 'temp'].includes(x.key)).map((x) => x.label).join(' und ');
    reasons.push(`Leichte Infekt-Zeichen${sig ? ` (${sig})` : ''} – heute nicht ans Limit, morgen schaut Puls wieder nach.`);
  }
  if (prof.streak >= 3 && lv <= 1) reasons.push(`${prof.streak} Trainingstage in Folge – ein Ruhetag wäre auch völlig okay.`);

  // 4) Gym oder Rad?
  const { gym, bike } = prof;
  const yesterdayGym = gym && gym.daysSince === 1;
  const due = (x) => (x ? x.daysSince / Math.max(1, x.gap) : -1);
  let kind;
  if (!gym && !bike) kind = 'free';
  else if (!gym) kind = 'bike';
  else if (!bike) kind = 'gym';
  else if (lv === 0) kind = 'bike'; // an schlechten Tagen lieber locker radeln als Gewichte
  else if (yesterdayGym && !nextSplit(gym)) kind = 'bike';
  else kind = due(gym) >= due(bike) ? 'gym' : 'bike';
  if (kind === 'gym' && yesterdayGym && lv < 2 && bike) kind = 'bike';

  // Erholung je Split (48–72 Std.) und Muskelkater: ist der fällige Split noch nicht so weit, der nächste im Wechsel
  const pick = gym ? pickSplit(gym, splitRecovery(model, i, labels), am) : null;
  if (pick?.why && kind === 'gym') {
    if (pick.none && bike) kind = 'bike';
    else if (pick.none && lv > 1) lv = 1;
    reasons.unshift(pick.none ? `${pick.why} ${kind === 'bike' ? 'Heute lieber aufs Rad.' : 'Heute nur leicht.'}` : pick.why);
  }
  if (kind === 'gym' && !pick && am && Math.max(...['chest', 'back', 'legs'].map((r) => soreAt(am, r) ?? 0)) >= 4 && lv > 1) {
    lv = 1;
    reasons.unshift('Starker Muskelkater – heute weniger Volumen und nicht bis zum Versagen.');
  }

  let split = kind === 'gym' ? (pick && !pick.none ? pick.split : nextSplit(gym)) : null;
  const level = LEVELS[lv];
  const S = model.settings;
  const zones = prof.zones;
  // Strain eines Tages ohne Training (Alltag) – Grundlage für die Prognose am Morgen
  const restDays = [];
  for (let k = Math.max(0, i - 28); k < i; k++) {
    const x = model.days[k];
    if (!x.acts?.length && isNum(x.strain)) restDays.push(x.strain);
  }
  const dayBase = Math.max(d.strain ?? 0, restDays.length >= 3 ? median(restDays) : 6);

  // Rad: Dauer und Puls aus deinen eigenen Fahrten
  const bikePlan = () => {
    const typical = round15(bike?.typicalMin || 60);
    let min = lv === 0 ? 30 : lv === 1 ? Math.max(30, Math.min(45, typical - 15)) : lv === 2 ? typical : Math.min(120, typical + 15);
    const z2mid = (zones[1].lo + zones[1].hi) / 2;
    const normal = bike?.hr.normal ?? zones[2].lo;
    const hrTarget =
      lv === 0 ? zones[0].hi : lv === 1 ? Math.min(bike?.hr.easy ?? z2mid, z2mid) : lv === 2 ? normal : Math.max(bike?.hr.hard ?? zones[2].hi, normal + 3);
    const hrr = clamp((hrTarget - d.rhrRef) / (S.maxHr - d.rhrRef), 0.3, 0.9);
    const perMin = bike?.trimpPerMin && lv === 2 ? bike.trimpPerMin : trimpWeight(hrr, S.sex);
    const strainAfter = (m) => strainFromTrimp(trimpFromStrain(dayBase) + perMin * m);
    // Ans Tagesziel anpassen (in 15-Minuten-Schritten, innerhalb der Stufe)
    if (d.target && lv >= 1) {
      const lo = lv === 1 ? 30 : lv === 2 ? Math.max(30, typical - 15) : typical;
      const hi = lv === 1 ? 60 : lv === 2 ? typical + 15 : Math.min(120, typical + 30);
      while (min > lo && strainAfter(min) > d.target.high + 0.5) min -= 15;
      while (min < hi && strainAfter(min) < d.target.low) min += 15;
    }
    const feelWord = lv === 0 ? 'Ganz locker' : lv === 1 ? 'Locker' : lv === 2 ? 'Normal' : 'Zügig';
    const hrText = lv === 0 ? `Puls unter ${Math.round(hrTarget)} bpm` : `Puls im Schnitt um ${Math.round(hrTarget)} bpm`;
    return { min, hrTarget: Math.round(hrTarget), strainAfter: strainAfter(min), title: `Rad · ${min} Min.`, sub: `${feelWord} – ${hrText}${lv === 3 ? ', längere Anstiege gern kräftig' : ''}` };
  };

  // Gym: Volumen und Intensität (Push/Pull sind bei dir gleich lang – deshalb über Sätze und RIR)
  const gymPlan = () => {
    const sp = split || (pick && !pick.none ? pick.split : nextSplit(gym));
    const name = sp ? SPLITS[sp] : 'Push oder Pull';
    const dose = [
      { vol: '−40 % Volumen', how: 'Nur die Grundübungen, 2 Sätze statt 3–4, Gewicht −10 %, weit weg vom Versagen (3–4 Wdh. in Reserve).' },
      { vol: '−20 % Volumen', how: 'Je Übung einen Satz weniger, Gewichte halten, nicht bis zum Versagen (2–3 Wdh. in Reserve), Pausen nicht verkürzen.' },
      { vol: 'Volles Volumen', how: 'Normales Programm, letzte Sätze 1–2 Wdh. vor dem Versagen.' },
      { vol: 'Volles Volumen + 1 Satz', how: 'Ein Zusatzsatz bei den Grundübungen, letzte Sätze bis kurz vors Versagen; Zubehör gern als Supersätze. Guter Tag für ein neues Bestgewicht.' },
    ][lv];
    return { title: `Gym · ${name}`, sub: `${dose.vol} – ${dose.how}`, split: sp, splitName: name, volume: dose.vol };
  };

  let plan;
  if (kind === 'free') {
    plan = { title: lv >= 2 ? 'Trainingstag' : 'Lockerer Tag', sub: d.target ? `Ziel-Strain ${d.target.low.toFixed(1).replace('.', ',')}–${d.target.high.toFixed(1).replace('.', ',')}.` : '' };
  } else plan = kind === 'bike' ? bikePlan() : gymPlan();

  bullets.push(why);
  if (kind === 'gym' && gym) {
    bullets.push(`Letztes Gym ${when(gym.daysSince, gym.last.date)}${gym.lastSplit ? ` (${SPLITS[gym.lastSplit]})` : ''}${split ? ` – heute ist ${SPLITS[split]} dran.` : '.'}`);
  } else if (kind === 'bike' && bike) {
    const parts = [`Letzte Fahrt ${when(bike.daysSince, bike.last.date)}`];
    if (yesterdayGym) parts.push(`gestern Gym${gym.lastSplit ? ` (${SPLITS[gym.lastSplit]})` : ''} – die Muskeln brauchen rund 48 Stunden`);
    bullets.push(`${parts.join('; ')}.`);
    if (plan.strainAfter && d.target) bullets.push(`${plan.min} Min. bringen dich auf etwa Strain ${plan.strainAfter.toFixed(1).replace('.', ',')} (Ziel ${d.target.low.toFixed(1).replace('.', ',')}–${d.target.high.toFixed(1).replace('.', ',')}).`);
  }
  bullets.push(...reasons);

  // Alternative
  let alt = null;
  if (kind === 'gym' && bike) {
    const b = bikePlan();
    alt = `Lieber aufs Rad? ${b.min} Min. ${b.sub.split(' – ')[0].toLowerCase()} (${b.sub.split(' – ')[1]}).`;
  } else if (kind === 'bike' && gym) {
    if (lv === 0 || pick?.none) alt = 'Gym heute besser auslassen – oder nur leichte Technik und Mobilität.';
    else if (!yesterdayGym || nextSplit(gym)) {
      const g = gymPlan();
      alt = `Lieber Gym? ${g.splitName} – ${g.volume}.`;
    }
  }
  return { ...base, kind: kind === 'free' ? 'free' : kind, level, title: plan.title, sub: plan.sub, bullets: bullets.filter(Boolean).slice(0, 4), alt, min: plan.min ?? null, hrTarget: plan.hrTarget ?? null, split, volume: plan.volume ?? null, strainAfter: plan.strainAfter ?? null };
}

/**
 * Training im Krankheitsmodus nach dem Rückkehr-Plan: 'rest' Pause · 'easy' locker in Zone 1–2 (20–30 Min.,
 * Puls unter Zone 2) · 'build' langsam steigern (erst halbe Dosis). Strain-Ziel und Gym-Volumen pausieren.
 */
export function sickPlan(model, i, sick) {
  const d = model.days[i];
  const zones = hrZones(d.rhrRef ?? 60, model.settings?.maxHr ?? 190);
  const day = `Krankheitsmodus, Tag ${sick.day}`;
  const notBack = (sick.base?.items || []).filter((x) => (x.key === 'rhr' || x.key === 'hrv') && !x.ok).map((x) => `${x.label} ${x.text}`);
  if (sick.stage === 'build') {
    return {
      kind: 'free',
      level: 'moderat',
      title: 'Langsam steigern',
      sub: `${day} – Ruhepuls und HRV sind zurück an deiner Basis. Erst halbe Dosis, nach 2–3 guten Tagen wieder normal.`,
      bullets: ['Keine harten Intervalle und kein Maximalgewicht in dieser Woche.', 'Fühlst du dich wieder gesund, beende den Krankheitsmodus.'],
      alt: null,
    };
  }
  if (sick.stage === 'easy') {
    return {
      kind: 'free',
      level: 'locker',
      title: 'Locker · Zone 1–2',
      sub: `${day} – 20–30 Min. Rad oder Spazieren, Puls unter ${zones[1].hi} bpm.`,
      bullets: [
        `2 Tage ohne Symptome – locker bewegen ist okay.${notBack.length ? ` Noch nicht zurück: ${notBack.join(', ')}.` : ''}`,
        sick.base?.back ? 'Ruhepuls und HRV sind zurück – nach einem lockeren Tag ohne Symptome darfst du steigern.' : 'Steigern erst, wenn Ruhepuls ≤ Basis + 3 und HRV ≥ Basis − 10 %.',
        'Kommen Symptome zurück: wieder Pause.',
      ],
      alt: null,
    };
  }
  return {
    kind: 'rest',
    level: 'pause',
    title: 'Pause',
    sub: `${day} – Ruhe ist jetzt dein Training. Strain-Ziel und Erinnerungen pausieren.`,
    bullets: ['Viel trinken, früh schlafen, Alkohol meiden.', 'Locker anfangen erst nach 2 Tagen ohne Symptome.', 'Fieber, Atemnot oder Brustschmerz: ärztlich abklären.'],
    alt: 'Wenn du dich gut fühlst: 10–20 Min. an die frische Luft.',
  };
}

/** Kurztext für Benachrichtigung und Coach. */
export function planLine(p) {
  if (!p) return '';
  if (p.sick?.on) return p.kind === 'rest' ? `Pause (Krankheitsmodus, Tag ${p.sick.day})` : `${p.title} (Krankheitsmodus)`;
  return p.kind === 'rest' ? 'Heute Pause' : p.kind === 'none' ? '' : `${p.title}${p.sub ? ` – ${p.sub.split(' – ')[0]}` : ''}`;
}

/** Wochenbild deiner Trainings für den Coach. */
export function profileLine(prof) {
  const parts = [];
  const f = (v) => String(Math.round(v * 10) / 10).replace('.', ',');
  if (prof.gym) parts.push(`Gym ${f(prof.gym.perWeek)}×/Woche${prof.gym.splits?.length ? ` (Split ${prof.gym.splits.map((s) => SPLITS[s]).join('/')})` : ''}, typisch ${Math.round(prof.gym.typicalMin)} Min., Ø-Puls ${Math.round(prof.gym.hr.normal || 0)}; zuletzt ${prof.gym.last.date}${prof.gym.lastSplit ? ` (${SPLITS[prof.gym.lastSplit]})` : ''}`);
  if (prof.bike) parts.push(`Rad ${f(prof.bike.perWeek)}×/Woche, typisch ${Math.round(prof.bike.typicalMin)} Min., Ø-Puls locker ${Math.round(prof.bike.hr.easy || 0)} / normal ${Math.round(prof.bike.hr.normal || 0)} / zügig ${Math.round(prof.bike.hr.hard || 0)}; zuletzt ${prof.bike.last.date}`);
  if (prof.run) parts.push(`Laufen ${f(prof.run.perWeek)}×/Woche`);
  return parts.length ? parts.join('. ') + '.' : 'Noch keine Trainings in den letzten 6 Wochen.';
}


/** Abschnitt für den KI-Coach: was du trainierst, die Empfehlung von Puls und die Infekt-Frühwarnung. */
export function trainingBlock(model, i = model.days.length - 1, opts = {}) {
  const p = trainingPlan(model, i, opts);
  const ill = p.ill;
  const out = [];
  const L = (t) => out.push(t);
  L('## Training (von Puls aus den Garmin-Aktivitäten der letzten 6 Wochen gelernt)');
  L(`Was er trainiert: ${profileLine(p.profile)}`);
  if (p.kind !== 'none') {
    L(`Puls-Empfehlung heute: ${p.title}${p.sub ? ` – ${p.sub}` : ''}.${p.bullets.length ? ` Gründe: ${p.bullets.join(' ')}` : ''}${p.alt ? ` Alternative: ${p.alt}` : ''}`);
  }
  L(`Infekt-Frühwarnung: ${ill.label}${ill.signals.length ? ` (${ill.signals.map((x) => x.text).join('; ')})` : ''}.${ill.note ? ` ${ill.note}` : ''}`);
  if (ill.p != null) L(`Infekt-Risiko nächste 3 Tage: ${Math.round(ill.p * 100)} %${ill.rel ? ` (${ill.rel.toFixed(1).replace('.', ',')}× seine Basis)` : ''}.`);
  if (opts.feel === 'sick') L('Er hat heute angegeben, dass er sich angeschlagen fühlt.');
  if (p.sick?.on) {
    const st = { rest: 'Pause', easy: 'locker in Zone 1–2', build: 'langsam steigern' }[p.sick.stage];
    const back = (p.sick.base?.items || []).map((x) => `${x.label} ${x.text}`).join(', ');
    L(`Er ist im Krankheitsmodus (Tag ${p.sick.day}, ${p.sick.free} symptomfreie Tage, Rückkehr-Stufe: ${st}). Ziel-Strain und Wochenziele pausieren – rate nicht zu Training über die Stufe hinaus.${back ? ` Abstand zur Basis: ${back}.` : ''}`);
  }
  return out.join('\n');
}

/** Kurzname einer Einheit für Wochenübersicht und Kalender: „Push“, „Pull“, „Rad“ … */
export function sessionLabel(a, labels = {}) {
  const kind = activityKind(a);
  if (kind === 'gym') {
    const sp = splitOf(a, labels);
    return sp ? SPLITS[sp] : 'Gym';
  }
  if (kind === 'bike' || kind === 'run') return sportLabel(a);
  const n = String(a?.name || a?.type || 'Training').trim();
  return n.length > 14 ? `${n.slice(0, 13)}…` : n;
}

/** Trainings pro Tag (nur Einheiten ab 10 Min.): [{ kind, label, short, min }] – short passt in die Wochenleiste. */
export function sessionsOn(day, labels = {}) {
  return (day?.acts || [])
    .filter((a) => (a.dur || 0) >= 600)
    .map((a) => {
      const kind = activityKind(a);
      const label = sessionLabel(a, labels);
      // Gym: Split-Name („Push“) bleibt; sonst Kurzname der Sportart
      return { kind, label, short: shortLabel(label, kind === 'gym' ? '' : a?.type), min: Math.round((a.dur || 0) / 60), id: a.id ?? null };
    });
}

/** Trainingswoche Mo–So um den Tag ``i``: Tage, Anzahl und Vergleich mit der Vorwoche. */
export function trainingWeek(model, i = model.days.length - 1, labels = {}) {
  labels = effectiveLabels(model, labels).map;
  const date = model.days[i].date;
  const monday = (iso) => {
    const wdn = (new Date(iso + 'T12:00:00Z').getUTCDay() + 6) % 7;
    const d = new Date(iso + 'T12:00:00Z');
    d.setUTCDate(d.getUTCDate() - wdn);
    return d.toISOString().slice(0, 10);
  };
  const shift = (iso, n) => {
    const d = new Date(iso + 'T12:00:00Z');
    d.setUTCDate(d.getUTCDate() + n);
    return d.toISOString().slice(0, 10);
  };
  const build = (start) =>
    Array.from({ length: 7 }, (_, k) => {
      const iso = shift(start, k);
      const idx = model.index[iso];
      return { date: iso, future: iso > model.days[model.days.length - 1].date, sessions: idx == null ? [] : sessionsOn(model.days[idx], labels) };
    });
  const start = monday(date);
  const days = build(start);
  const prev = build(shift(start, -7));
  const count = (ds) => ds.reduce((t, d) => t + d.sessions.length, 0);
  const byLabel = {};
  for (const d of days) for (const s of d.sessions) byLabel[s.label] = (byLabel[s.label] || 0) + 1;
  return { start, days, count: count(days), trainingDays: days.filter((d) => d.sessions.length).length, prevCount: count(prev), byLabel };
}
