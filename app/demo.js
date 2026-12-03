// Erzeugt realistische Beispieldaten im selben Format wie der Garmin-Sync.
// Enthält typische Muster: Gym (Push/Pull) und Rad, spätere Wochenenden, eine Erkältung,
// damit alle Auswertungen der App sichtbar werden.

import { HR_BIN_START, HR_BIN_WIDTH, addDays } from './engine.js';

const BINS = 39;

function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const PLAN = {
  // Wochentag (0 = So): Training – Gym im Push/Pull-Wechsel und Rad
  0: { type: 'cycling', name: 'Lange Radtour', start: 10 * 60, dur: 95, hrr: 0.62 },
  1: { type: 'strength_training', name: 'Push', start: 18 * 60 + 30, dur: 65, hrr: 0.42 },
  2: { type: 'cycling', name: 'Rad', start: 18 * 60, dur: 50, hrr: 0.6 },
  3: { type: 'strength_training', name: 'Pull', start: 18 * 60 + 30, dur: 65, hrr: 0.42 },
  4: null,
  5: { type: 'strength_training', name: 'Push', start: 17 * 60, dur: 65, hrr: 0.42 },
  6: { type: 'cycling', name: 'Radtour', start: 9 * 60 + 30, dur: 75, hrr: 0.64 },
};

// Messwerte je Sportart (ohne Zufall, damit die übrige Demo gleich bleibt): Rad mit Leistungsmesser – über die
// Wochen etwas effizienter (mehr Watt bei gleichem Puls) –, Gym mit von der Uhr erkannten Übungen (Wdh. steigen langsam).
const GYM_EX = {
  Push: [['BENCH_PRESS', null, 4], ['SHOULDER_PRESS', null, 3], ['TRICEPS_EXTENSION', 'TRICEPS_PRESSDOWN', 3], ['LATERAL_RAISE', null, 3]],
  Pull: [['PULL_UP', null, 4], ['ROW', 'BENT_OVER_ROW', 4], ['PULL_DOWN', 'LAT_PULLDOWN', 3], ['CURL', 'HAMMER_CURL', 3]],
};
/**
 * Feindaten der Nacht wie aus garmin_data.night_details (eigener Zufall, damit die übrige Demo gleich bleibt):
 * Puls-Tief und wann es kam (spätes Essen, Alkohol, Infekt schieben es nach hinten), HRV im Tiefschlaf, Unruhe,
 * Atemspanne, SpO₂ – und für die letzten 14 Nächte die 5-Min.-Kurven von Puls und HRV.
 */
function demoNight(r2, { inBed, rhr, hrv, resp, sick, party, late, fatigue, curves }) {
  const g = () => (r2() + r2() + r2() - 1.5) * 1.15;
  const at = Math.min(0.94, Math.max(0.12, 0.36 + g() * 0.06 + (late ? 0.2 : 0) + (party ? 0.26 : 0) + sick * 0.3 + fatigue * 0.04));
  const hrLo = Math.round(rhr - 4 + g());
  const odi = Math.round((1.2 + r2() * 1.6 + sick * 2.5 + (party ? 1.5 : 0)) * 10) / 10;
  const out = {
    hrLo,
    hrLoAt: Math.round(at * 100) / 100,
    hrAvg: rhr + 3,
    hrvDeep: Math.round(hrv * 1.18 + g() * 3),
    restless: Math.round(16 + r2() * 18 + (party ? 12 : 0) + sick * 10),
    respLo: Math.round((resp - 2.6 + g() * 0.3) * 10) / 10,
    respHi: Math.round((resp + 4.2 + g() * 0.6) * 10) / 10,
    spo2Lo: Math.round(91 + r2() * 3 - sick * 3 - (party ? 2 : 0)),
    spo2Min90: party || sick > 0.4 ? Math.round(r2() * 4) : 0,
    odi,
  };
  if (curves) {
    const slots = Math.ceil(inBed / 5);
    const lowSlot = Math.round((at * inBed) / 5);
    const hrC = [];
    const hrvC = [];
    for (let k = 0; k < slots; k++) {
      // Puls sinkt vom Einschlafen bis zum Tief und steigt bis zum Aufwachen leicht an; HRV spiegelbildlich
      const before = k <= lowSlot ? 1 - k / Math.max(1, lowSlot) : 0;
      const after = k > lowSlot ? (k - lowSlot) / Math.max(1, slots - lowSlot) : 0;
      const gap = r2() < 0.03;
      hrC.push(gap ? null : Math.round(hrLo + 9 * before ** 1.4 + 5 * after + Math.abs(g()) * 1.4));
      hrvC.push(gap ? null : Math.round(hrv * (0.72 + 0.5 * (1 - before) - 0.25 * after) + g() * 3.5));
    }
    hrC[lowSlot] = hrLo;
    Object.assign(out, { hrC, hrvC });
  }
  return out;
}

function demoDetails(act, hrAbove, day, wd, n) {
  if (act.type === 'cycling') {
    const pwr = Math.round(hrAbove * 2 * (1 + day * 0.0008) + (((n * 37) % 11) - 5));
    const np = Math.round(pwr * (1.04 + (n % 3) * 0.01));
    return { pwr, np, maxPwr: Math.round(np * 2.1), cad: 84 + (n % 5), elev: Math.round(act.dur * (wd === 0 ? 8 : 5)) };
  }
  const plan = GYM_EX[act.name];
  if (!plan) return {};
  const perSet = 8 + Math.floor(day / 21) + (n % 2);
  const ex = plan.map(([c, sc, s]) => ({ c, ...(sc ? { sc } : {}), s, r: s * perSet - (c === 'PULL_UP' ? 2 * s : 0) }));
  return { sets: ex.reduce((t, x) => t + x.s, 0), reps: ex.reduce((t, x) => t + x.r, 0), ex };
}

function localDate(now) {
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}

/**
 * ``history``: zusätzliche ältere Tage vor den ``days`` Tagen (für Langzeit-Trends und Jahresrückblick). Sie haben
 * eigenen Zufall und beginnen mit etwas höherem Ruhepuls und tieferer HRV; die letzten ``days`` Tage bleiben genau
 * wie ohne ``history``.
 */
export function makeDemoStore({ now = new Date(), days = 90, seed = 11, history = 0 } = {}) {
  let r = history > 0 ? rng(seed + 4242) : rng(seed);
  let r2 = history > 0 ? rng(seed + 4242 + 9001) : rng(seed + 9001); // Feindaten (P21): eigener Zufall, die übrigen Demo-Werte bleiben gleich
  const gauss = () => {
    let u = 0;
    for (let k = 0; k < 6; k++) u += r();
    return (u - 3) / Math.sqrt(0.5);
  };
  // Zufallszahlen überspringen, wo früher Garmin-Bewertungen erzeugt wurden – so bleibt die Demo gleich
  const skip = (n) => {
    for (let k = 0; k < n; k++) r();
  };
  const today = localDate(now);
  const nowMin = now.getHours() * 60 + now.getMinutes();
  const rhrBase = 51;
  const hrMax = 189;
  const hrvBase = 58;
  let fatigue = 0;
  let prevB = {}; // Verhalten vom Vortag (Morgen-Check)
  const store = { v: 1, demo: true, tz: 'Europe/Berlin', generated: now.toISOString(), profile: { sex: 'male', birthYear: 1993 }, days: {}, journal: {}, status: { auth: 'ok', sync: 'ok' } };

  for (let n = days + history - 1; n >= 0; n--) {
    // Übergang von der Vorgeschichte: Zufall und Zustand wie bei einer Demo ohne ``history``
    if (history > 0 && n === days - 1) {
      r = rng(seed);
      r2 = rng(seed + 9001);
      fatigue = 0;
      prevB = {};
    }
    const old = n >= days ? (n - days + 1) / history : 0; // 1 = ältester Tag der Vorgeschichte
    const nh = n - days; // Tag in der Vorgeschichte (0 = jüngster)
    const date = addDays(today, -n);
    const wd = new Date(date + 'T12:00:00Z').getUTCDay();
    const isToday = n === 0;
    // Erkältung vor ~5 Wochen; in der Vorgeschichte eine zweite, etwa 2 Monate vor deren Ende
    const sick = n >= 34 && n <= 38 ? 1 - Math.abs(n - 36) / 3 : nh >= 58 && nh <= 62 ? 1 - Math.abs(nh - 60) / 3 : 0;
    const wkNight = wd === 6 || wd === 0; // Nacht Fr→Sa bzw. Sa→So
    const party = !!prevB.alkohol;
    const fx = (prevB.spaetessen ? -0.07 : 0) + (prevB.koffein ? -0.03 : 0) + (prevB.meditation ? 0.05 : 0) + (prevB.stress ? -0.04 : 0);

    // ---- Schlaf (Nacht, die heute endet)
    const bed = Math.round(-65 + (wkNight ? 65 : 0) + gauss() * 22 + (party ? 50 : 0) + (prevB.bildschirm ? 25 : 0));
    const wake = Math.round((wkNight ? 480 : 410) + gauss() * 14);
    const inBed = wake - bed;
    const eff = Math.min(0.97, 0.91 + gauss() * 0.025 - sick * 0.05);
    const dur = Math.round(inBed * eff);
    const deepPct = Math.max(0.07, 0.17 + gauss() * 0.03 - (party ? 0.05 : 0) - fatigue * 0.02 - (prevB.spaetessen || prevB.koffein ? 0.025 : 0));
    const remPct = Math.max(0.1, 0.22 + gauss() * 0.03 - (party ? 0.04 : 0));
    const hrv = Math.round(hrvBase * Math.exp(gauss() * 0.08 - fatigue * 0.12 - sick * 0.35 - (party ? 0.12 : 0) + fx + (dur - 450) / 1500 - old * 0.1));
    const rhr = Math.round(rhrBase + gauss() * 1.2 + fatigue * 2 + sick * 7 + (party ? 4 : 0) + old * 3);
    const resp = Math.round((14.2 + gauss() * 0.3 + sick * 1.6) * 10) / 10;
    const levels = [];
    if (n < 14) {
      let t = 0;
      while (t < inBed) {
        const cyc = [
          [1, 15 + r() * 15],
          [0, 15 + r() * 30 * (deepPct / 0.17)],
          [1, 15 + r() * 20],
          [2, 10 + r() * 25 * (t / inBed + 0.4)],
        ];
        if (r() < 0.35) cyc.push([3, 2 + r() * 6]);
        for (const [lvl, len] of cyc) {
          const e = Math.min(inBed, t + Math.round(len));
          if (e > t) levels.push([t, e, lvl]);
          t = e;
          if (t >= inBed) break;
        }
      }
    }
    skip(6); // früher Garmin-Schlaf-Score
    const awakeCount = Math.round(1 + r() * 3);
    const sleepStress = Math.round(14 + gauss() * 4 + sick * 12);
    skip(6); // früher Body Battery
    const sleep = {
      dur: dur * 60,
      bed,
      wake,
      deep: Math.round(dur * deepPct * 60),
      rem: Math.round(dur * remPct * 60),
      light: Math.round(dur * (1 - deepPct - remPct) * 60),
      awake: (inBed - dur) * 60,
      awakeCount,
      stress: sleepStress,
      resp,
      spo2: 95,
      rhr,
      hrv,
      // Sonntags ein Nickerchen am Nachmittag (Garmin: napTimeSeconds) – senkt den Bedarf der Nacht danach
      ...(wd === 0 && (!isToday || nowMin > 15 * 60) ? { nap: 25 * 60 } : {}),
      ...(n < 14 ? { levels } : {}),
      ...demoNight(r2, { inBed, rhr, hrv, resp, sick, party, late: !!prevB.spaetessen, fatigue, curves: n < 14 }),
    };

    // ---- Tag: Puls-Histogramm, Aktivität, Statistiken
    const minutes = new Array(1440).fill(null);
    const act0 = sick > 0.2 ? null : PLAN[wd];
    const act = act0 && !(isToday && act0.start + act0.dur > nowMin) ? act0 : null;
    const limit = isToday ? nowMin : 1440;
    for (let m = 0; m < limit; m++) {
      let hr;
      if (m < wake) hr = rhr + 2 + gauss() * 3;
      else if (m >= 1440 + bed - 30 && !isToday) hr = rhr + 4 + gauss() * 3;
      else hr = 72 + gauss() * 7 + sick * 6;
      if ((m > 7 * 60 + 40 && m < 8 * 60 + 5) || (m > 12 * 60 + 30 && m < 12 * 60 + 50) || (m > 17 * 60 + 20 && m < 17 * 60 + 45)) hr = 98 + gauss() * 6;
      if (act && m >= act.start && m < act.start + act.dur) {
        const prog = (m - act.start) / act.dur;
        const warm = Math.min(1, prog * 6);
        const interval = act.name === 'Intervalle' && Math.floor(prog * 10) % 2 === 1 ? 0.12 : 0;
        hr = rhr + (0.35 + (act.hrr - 0.35) * warm + interval) * (hrMax - rhr) + gauss() * 4;
      }
      minutes[m] = Math.round(hr);
    }
    const hist = new Array(BINS).fill(0);
    const series = [];
    for (let b = 0; b < 144; b++) {
      const chunk = minutes.slice(b * 10, b * 10 + 10).filter((v) => v != null);
      if (chunk.length) series.push([b * 10, Math.round(chunk.reduce((s, v) => s + v, 0) / chunk.length)]);
    }
    minutes.forEach((bpm) => {
      if (bpm == null) return;
      hist[Math.min(BINS - 1, Math.max(0, Math.floor((bpm - HR_BIN_START) / HR_BIN_WIDTH)))] += 1;
    });

    // Stress (0–100) im Tagesverlauf (nur letzte 14 Tage, wie beim echten Abruf)
    let stressDay;
    const stressMin = { rest: 0, low: 0, med: 0, high: 0 };
    {
      const stress = [];
      for (let b = 0; b < (isToday ? Math.floor(nowMin / 10) : 144); b++) {
        const m = b * 10;
        const hrv = minutes[m] ?? rhr;
        const asleep = m < wake || (!isToday && m >= 1440 + bed);
        let st = asleep ? 8 + r() * 10 : Math.max(0, Math.min(100, (hrv - rhr) * 1.4 + gauss() * 8 + (wd >= 1 && wd <= 5 && m > 540 && m < 1020 ? 12 : 0)));
        if (act && m >= act.start && m < act.start + act.dur) st = null; // während Sport kein Stresswert
        if (st != null) {
          stress.push([m, Math.round(st)]);
          const k = st <= 25 ? 'rest' : st <= 50 ? 'low' : st <= 75 ? 'med' : 'high';
          stressMin[k] += 10;
        }
      }
      if (n < 14) stressDay = { stress };
    }

    const acts = [];
    if (act) {
      const avgHr = Math.round(rhr + act.hrr * (hrMax - rhr));
      acts.push({
        id: 1000 + n,
        name: act.name,
        type: act.type,
        start: `${String(Math.floor(act.start / 60)).padStart(2, '0')}:${String(act.start % 60).padStart(2, '0')}`,
        dur: act.dur * 60,
        dist: act.type === 'running' ? Math.round(act.dur * 175) : act.type === 'cycling' ? Math.round(act.dur * 420) : undefined,
        avgHr,
        maxHr: Math.round(avgHr + 12 + r() * 8),
        kcal: Math.round(act.dur * (act.hrr * 14)),
        ...demoDetails(act, avgHr - rhr, days - n, wd, n),
      });
      skip(1); // früher Garmin-Trainingseffekt
    }
    const intensity = act ? act.hrr : 0;
    fatigue = Math.max(0, fatigue * 0.6 + intensity * intensity * (act ? act.dur / 60 : 0) * 0.9 - 0.08);

    if (n > 0) {
      const b = {};
      if ((wd === 6 && r() < 0.6) || (wd === 5 && r() < 0.35) || r() < 0.04) b.alkohol = true;
      if (r() < 0.2) b.spaetessen = true;
      if (r() < 0.3) b.koffein = true;
      if (r() < 0.45) b.bildschirm = true;
      if (wd >= 1 && wd <= 5 && r() < 0.25) b.stress = true;
      if (r() < 0.2) b.meditation = true;
      if (sick > 0.2 && (n <= 36 || (nh >= 0 && nh <= 60))) b.krank = true; // Symptome ab dem Höhepunkt – Körper-Signale kommen 1–2 Tage früher (wie in Studien)
      prevB = b;
      // gestern bleibt offen, damit der Morgen-Check in der Demo erscheint
      if (n > 1 && r() < 0.85) store.journal[date] = { _done: true, ...b };
    }

    const steps = Math.round((isToday ? nowMin / 1440 : 1) * (7200 + gauss() * 1800 + (act?.type === 'cycling' ? 0 : act ? 900 : 0) - sick * 3000));
    const dayStress = Math.round(Math.max(10, 28 + gauss() * 8 + sick * 10 + (wd >= 1 && wd <= 5 ? 6 : -4)));
    skip(12); // früher Body Battery (Höchst- und Tiefstwert)
    store.days[date] = {
      sleep,
      hrv: { avg: hrv, weekly: hrvBase },
      stats: {
        steps,
        stepGoal: 8000,
        kcal: Math.round(2100 + steps * 0.04 + (act ? act.dur * 9 : 0)),
        stress: dayStress,
        stressRest: stressMin.rest * 60,
        stressLow: stressMin.low * 60,
        stressMed: stressMin.med * 60,
        stressHigh: stressMin.high * 60,
        rhr,
        imMod: act ? Math.round(act.dur * 0.6) : Math.round(10 + r() * 15),
        imVig: act && act.hrr > 0.7 ? Math.round(act.dur * 0.5) : 0,
        // Sitzzeit (Garmin: sedentarySeconds, in Min.) und tiefste SpO₂ des Tages
        sit: Math.round((isToday ? nowMin / 1440 : 1) * ((wd >= 1 && wd <= 5 ? 610 : 430) + (r2() - 0.5) * 90)),
        spo2Lo: Math.round(90 + r2() * 4),
      },
      hr: { hist: hist.map((v) => Math.round(v * 10) / 10), rhr, ...(n < 14 ? { series } : {}) },
      ...(acts.length ? { acts } : {}),
      ...(stressDay ? { stressDay } : {}),
    };
    // Walking-Pad im Homeoffice: dienstags und donnerstags 14:00–14:45 (Uhr zählt am Schreibtisch kaum mit)
    if ((wd === 2 || wd === 4) && sick < 0.3 && (!isToday || nowMin > 15 * 60)) {
      const total = 3600 + (n % 5) * 220;
      const counted = 400 + (n % 3) * 150;
      store.days[date].pad = { samples: [[50400, 53100, total]], total, add: total - counted, units: [[840, 885, total]], min: 45 };
    }
  }
  // Letzte Synchronisierung der Uhr mit Garmin Connect (lastSyncTimestampGMT, UTC)
  store.watchSync = new Date(now.getTime() - 50 * 60000).toISOString().replace(/\.\d+Z$/, 'Z');
  return store;
}
