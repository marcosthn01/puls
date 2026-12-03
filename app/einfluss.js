// Persönliche Einflüsse – ein gemeinsames, bereinigtes Modell (Rechenkern ohne Abhängigkeiten).
// engine.js (Morgen-Check, Lifestyle-Log, Muster aus deinen Daten) und food.js (Essen) bauen daraus ihre
// Auswertung – so zeigen alle Karten, der Coach und die Hinweise dieselben Zahlen.
//
// Zielwert je Nacht D→D+1: Abweichung des Morgens D+1 vom eigenen 7-Tage-Mittel (die 7 Morgen davor). Die Verhalten
// dieser Vortage rechnet Puls aus dem Mittel heraus (iterativ) – sonst färbt häufiges Verhalten das eigene Mittel.
// HRV zählt als ln (Effekt in % bzw. ms; „HRV-z“ = in Einheiten deiner üblichen Abweichung) und ist die primäre
// Zielgröße; dazu Recovery, Ruhepuls und Tiefschlaf-%.
// Ridge-Regression mit λ per Kreuzvalidierung (5 Zeitblöcke), bis 365 Tage, jüngere Tage höher gewichtet
// (Halbwertszeit 120 Tage). Danach Empirical-Bayes-Schrumpfung der Verhaltens-Effekte (Streuung der echten Effekte
// aus allen Verhalten geschätzt, mindestens eine halbe Rest-Streuung), 90-%-Intervall und Benjamini-Hochberg über alle
// getesteten Einflüsse. „Belastbar“: mindestens 5 Tage mit und 5 ohne, Intervall ohne 0 und q < 0,1 – sonst „Tendenz“.
//
// Koffein (Halbwertszeit 5 Std.; Gardiner 2023): Restkoffein beim Einschlafen C = Σ Dosis · 2^(−Δt / 5 Std.).
// Über 30 mg stört es den Schlaf messbar. „Letzter Kaffee bis“ = Schlafenszeit − 5 Std. · log2(Dosis / 30).

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);

/** Stellschrauben des Modells (auch für „So rechnet Puls“). */
export const INFL = {
  window: 365, // Tage
  halfLife: 120, // Tage: so schnell verliert ein Tag die Hälfte seines Gewichts
  baseDays: 7, // eigenes Mittel aus den 7 Morgen davor …
  baseMin: 3, // … mit mindestens 3 Messwerten
  minRows: 14, // Nächte, ab denen ein Modell gerechnet wird
  solidN: 5, // je 5 Tage mit und ohne für „belastbar“
  showN: 3, // ab 3/3 eine Tendenz
  q: 0.1, // Benjamini-Hochberg
  z90: 1.645, // 90-%-Intervall
  folds: 5,
  lambdas: [0.001, 0.003, 0.01, 0.03, 0.1, 0.3, 1, 3], // relativ zur Zahl der Nächte (standardisierte Spalten)
  ctrlPen: 0.01, // Störfaktoren kaum bestraft – sie sollen voll bereinigen (sonst sickert z. B. Wochenende in Alkohol)
  tauMin: 0.5, // Prior der Verhaltens-Effekte: mindestens 0,5 × Rest-Streuung
  iter: 6, // Durchgänge für das bereinigte 7-Tage-Mittel
};

/** Koffein: Halbwertszeit (Std.), Grenze beim Einschlafen (mg), eine Tasse aus dem Lifestyle-Log (mg). */
export const CAF = {
  halfH: 5,
  limit: 30,
  cup: 100, // eine Tasse Kaffee ≈ 100 mg (EFSA: 90 mg Filterkaffee; Gardiner 2023: 107 mg)
  noTime: 15 * 60, // „Kaffee nach 14 Uhr“ ohne Uhrzeit: eine Tasse um 15 Uhr
  merge: 45, // Essen-Eintrag mit Koffein bis 45 Min. neben einer geloggten Tasse = dieselbe Tasse
};

/** Tageswechsel des Logs: bis 4 Uhr zählt noch der Vortag. */
const DAY_START = 4 * 60;
/** Minuten ab Mitternacht des Log-Tags; vor 04:00 liegt die Uhrzeit nach Mitternacht (+1440). */
export function clockMin(t) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(t || '').trim());
  if (!m) return null;
  const v = Number(m[1]) * 60 + Number(m[2]);
  return v < DAY_START ? v + 1440 : v;
}

// ---------------------------------------------------------------- Koffein

/** Restkoffein (mg) zur Minute ``atMin`` aus Dosen [{ mg, min }]; Dosen nach dem Zeitpunkt zählen voll. */
export function restCaffeine(doses, atMin) {
  if (!isNum(atMin)) return null;
  let c = 0;
  for (const d of doses || []) {
    if (!(d?.mg > 0) || !isNum(d.min)) continue;
    c += d.mg * 2 ** (-Math.max(0, atMin - d.min) / (CAF.halfH * 60));
  }
  return c;
}

/** So viele Minuten vor dem Einschlafen muss eine Dosis getrunken sein, damit höchstens 30 mg übrig bleiben. */
export const caffeineLead = (mg = CAF.cup) => (mg > CAF.limit ? CAF.halfH * 60 * Math.log2(mg / CAF.limit) : 0);
/** „Letzter Kaffee bis“ (Minuten) zur Schlafenszeit ``bedMin``. */
export const caffeineUntil = (bedMin, mg = CAF.cup) => (isNum(bedMin) ? bedMin - caffeineLead(mg) : null);

/**
 * Koffein-Dosen eines Tages aus Lifestyle-Log (je Tasse CAF.cup) und Essen ([{ mg, min }]). Ein Essen-Eintrag mit
 * Koffein bis 45 Min. neben einer geloggten Tasse ersetzt sie (dieselbe Tasse, nicht doppelt).
 */
export function caffeineDoses(cupMins = [], foodDoses = []) {
  const cups = cupMins.filter(isNum).map((min) => ({ mg: CAF.cup, min, src: 'log' }));
  const out = [];
  for (const f of foodDoses) {
    if (!(f?.mg > 0) || !isNum(f.min)) continue;
    let best = -1;
    cups.forEach((c, k) => {
      if (!c.used && Math.abs(c.min - f.min) <= CAF.merge && (best < 0 || Math.abs(c.min - f.min) < Math.abs(cups[best].min - f.min))) best = k;
    });
    if (best >= 0 && f.mg >= 20) cups[best].used = true;
    out.push({ mg: f.mg, min: f.min, src: 'food' });
  }
  return [...cups.filter((c) => !c.used).map(({ mg, min, src }) => ({ mg, min, src })), ...out].sort((a, b) => a.min - b.min);
}

// ---------------------------------------------------------------- Statistik

/** Standardnormalverteilung Φ(z) (Abramowitz & Stegun 7.1.26 über erf, Fehler < 2·10⁻⁷). */
export function phi(z) {
  const x = Math.abs(z) / Math.SQRT2;
  const t = 1 / (1 + 0.3275911 * x);
  const erf = 1 - t * (0.254829592 + t * (-0.284496736 + t * (1.421413741 + t * (-1.453152027 + t * 1.061405429)))) * Math.exp(-x * x);
  return z >= 0 ? 0.5 * (1 + erf) : 0.5 * (1 - erf);
}

/** Zweiseitiger p-Wert eines t-Werts mit ``df`` Freiheitsgraden (t → z nach Peizer-Pratt-Näherung). */
export function pValue(t, df) {
  if (!isNum(t)) return 1;
  const z = isNum(df) && df > 0 ? (t * (1 - 1 / (4 * df))) / Math.sqrt(1 + (t * t) / (2 * df)) : t;
  return Math.min(1, 2 * (1 - phi(Math.abs(z))));
}

/** Benjamini-Hochberg: q-Werte zu p-Werten (null bleibt null). */
export function bhQ(ps) {
  const idx = ps.map((p, k) => [p, k]).filter(([p]) => isNum(p)).sort((a, b) => a[0] - b[0]);
  const m = idx.length;
  const q = ps.map(() => null);
  let run = 1;
  for (let r = m - 1; r >= 0; r--) {
    run = Math.min(run, (idx[r][0] * m) / (r + 1));
    q[idx[r][1]] = Math.min(1, run);
  }
  return q;
}

/**
 * Cholesky-Zerlegung von G + λ · diag(pen) (symmetrisch, positiv definit) in eine flache untere Dreiecksmatrix.
 * ``buf`` wird wiederverwendet (die Kreuzvalidierung zerlegt viele kleine Matrizen).
 */
function cholesky(G, pen = null, lam = 0, buf = null) {
  const n = G.length;
  const L = buf && buf.length >= n * n ? buf : new Float64Array(n * n);
  for (let i = 0; i < n; i++) {
    const Gi = G[i];
    const ri = i * n;
    for (let j = 0; j <= i; j++) {
      const rj = j * n;
      let s = Gi[j] + (i === j && pen ? lam * pen[i] : 0);
      for (let k = 0; k < j; k++) s -= L[ri + k] * L[rj + k];
      if (i === j) L[ri + i] = Math.sqrt(Math.max(s, 1e-12));
      else L[ri + j] = s / L[rj + j];
    }
  }
  return { L, n };
}
function cholSolve({ L, n }, b) {
  const y = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    let s = b[i];
    const ri = i * n;
    for (let k = 0; k < i; k++) s -= L[ri + k] * y[k];
    y[i] = s / L[ri + i];
  }
  for (let i = n - 1; i >= 0; i--) {
    let s = y[i];
    for (let k = i + 1; k < n; k++) s -= L[k * n + i] * y[k];
    y[i] = s / L[i * n + i];
  }
  return y;
}
const quad = (G, b) => {
  let s = 0;
  for (let i = 0; i < b.length; i++) for (let j = 0; j < b.length; j++) s += b[i] * G[i][j] * b[j];
  return s;
};
const dot = (a, b) => {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i] * b[i];
  return s;
};

/**
 * Design einer Zeilen-Auswahl (gleich für alle Zielgrößen mit denselben Tagen – darum gemerkt): Gewichte,
 * standardisierte Spalten, Gram-Matrizen für Modell, Kreuzvalidierung und Sandwich.
 */
function design(use, regs, last) {
  const P = INFL;
  const n = use.length;
  const w = use.map((r) => 0.5 ** ((last - r.m) / P.halfLife));
  const wMean = w.reduce((s, v) => s + v, 0) / n;
  for (let k = 0; k < n; k++) w[k] /= wMean;

  // Spalten: fehlende Werte = gewichtetes Mittel der vorhandenen (tragen dann nichts zum Effekt bei)
  const cols = [];
  regs.forEach((reg, j) => {
    let sw = 0;
    let sx = 0;
    let n1 = 0;
    let n0 = 0;
    let nObs = 0;
    for (let k = 0; k < n; k++) {
      const v = use[k].x[j];
      if (isNum(v)) {
        sw += w[k];
        sx += w[k] * v;
        nObs++;
      }
      const fj = use[k].f?.[j];
      const f = fj !== undefined ? fj : reg.kind === 'beh' ? v : null; // eigener Zählwert (z. B. Kaffee nach 14 Uhr)
      if (f === 1 || f === true) n1++;
      else if (f === 0 || f === false) n0++;
    }
    if (!nObs) return;
    const mu = sx / sw;
    if (reg.kind === 'ctrl') {
      // stetige Störfaktoren: über/unter dem Mittel zählen als „mit“/„ohne“
      n1 = 0;
      for (let k = 0; k < n; k++) if (isNum(use[k].x[j]) && use[k].x[j] > mu) n1++;
      n0 = nObs - n1;
    }
    let ss = 0;
    for (let k = 0; k < n; k++) {
      const v = use[k].x[j];
      if (isNum(v)) ss += w[k] * (v - mu) ** 2;
    }
    const sd = Math.sqrt(ss / n);
    // ohne Streuung kein Effekt; Verhalten brauchen je 2 Tage mit und ohne
    if (!(sd > 1e-9) || (reg.kind === 'beh' && (n1 < 2 || n0 < 2))) return;
    cols.push({ j, mu, s: sd, n1, n0, nObs });
  });
  const p = cols.length + 1;
  const D = use.map((r) => {
    const row = new Float64Array(p);
    row[0] = 1;
    for (let i = 0; i < cols.length; i++) {
      const v = r.x[cols[i].j];
      row[i + 1] = isNum(v) ? (v - cols[i].mu) / cols[i].s : 0;
    }
    return row;
  });
  const pen = [0, ...cols.map((c) => (regs[c.j].kind === 'ctrl' ? P.ctrlPen : 1))];
  const gram = (from, to, sq = false) => {
    const G = Array.from({ length: p }, () => new Float64Array(p));
    for (let k = from; k < to; k++) {
      const wk = sq ? w[k] * w[k] : w[k];
      const d = D[k];
      for (let i = 0; i < p; i++) {
        const v = wk * d[i];
        if (!v) continue;
        const Gi = G[i];
        for (let jj = 0; jj <= i; jj++) Gi[jj] += v * d[jj];
      }
    }
    for (let i = 0; i < p; i++) for (let jj = 0; jj < i; jj++) G[jj][i] = G[i][jj];
    return G;
  };
  const folds = [];
  for (let f = 0; f < P.folds; f++) {
    const from = Math.floor((f * n) / P.folds);
    const to = Math.floor(((f + 1) * n) / P.folds);
    if (to > from) folds.push({ from, to, G: gram(from, to) });
  }
  const G = gram(0, n);
  const trainG = folds.map((fo) => G.map((row, i) => row.map((v, jj) => v - fo.G[i][jj])));
  return { n, w, cols, p, D, pen, G, folds, trainG, G2: gram(0, n, true), inv: new Map() };
}

/** A⁻¹, Freiheitsgrade und A⁻¹ G2 je λ (gemerkt im Design). */
function inverse(S, lam) {
  let r = S.inv.get(lam);
  if (r) return r;
  const { p, G, G2, pen, n } = S;
  const L = cholesky(G, pen, lam * n);
  const Ainv = Array.from({ length: p }, (_, i) => cholSolve(L, Array.from({ length: p }, (__, jj) => (i === jj ? 1 : 0))));
  let df = 0;
  for (let i = 0; i < p; i++) df += dot(Ainv[i], G[i]); // Spur von A⁻¹G (beide symmetrisch)
  const M = Ainv.map((row) => G2.map((col) => dot(row, col))); // A⁻¹ G2 (A⁻¹ symmetrisch)
  r = { L, Ainv, df, M };
  S.inv.set(lam, r);
  return r;
}

/**
 * Eine Zielgröße: Ridge-Regression mit Intercept auf das bereinigte 7-Tage-Mittel.
 * yRaw: Rohwert je Tag (Morgen) oder null; rows: [{ m, x: [Wert je Regressor | null], f?: [Zählwert 1/0/null] }];
 * regs: [{ kind: 'beh' | 'ctrl' }]; last: Index des jüngsten Morgens (für die Gewichte); cache: Designs je Tage-Auswahl.
 */
function fitTarget(yRaw, rows, regs, last, cache = new Map()) {
  const P = INFL;
  const has = (m) => m >= 0 && isNum(yRaw[m]);
  const prior = (m) => {
    let k = 0;
    for (let d = 1; d <= P.baseDays; d++) if (has(m - d)) k++;
    return k;
  };
  const use = rows.filter((r) => has(r.m) && prior(r.m) >= P.baseMin);
  const n = use.length;
  if (n < P.minRows) return null;
  const key = use.map((r) => r.m).join(',');
  let S = cache.get(key);
  if (!S) cache.set(key, (S = design(use, regs, last)));
  const { w, cols, p, D, pen, G, folds, trainG } = S;
  const cvec = (y, from, to) => {
    const c = new Float64Array(p);
    for (let k = from; k < to; k++) {
      const v = w[k] * y[k];
      const d = D[k];
      for (let i = 0; i < p; i++) c[i] += d[i] * v;
    }
    return c;
  };

  // bereinigtes 7-Tage-Mittel: Verhalten der Vortage herausrechnen, bis sich nichts mehr ändert
  const adj = yRaw.slice();
  const pos = new Map(use.map((r, k) => [r.m, k]));
  let beta = new Float64Array(p);
  let lam = P.lambdas[0];
  const buf = new Float64Array(p * p);
  let y = null;
  for (let it = 0; it < P.iter; it++) {
    y = use.map((r) => {
      let s = 0;
      let c = 0;
      for (let d = 1; d <= P.baseDays; d++) {
        if (has(r.m - d)) {
          s += adj[r.m - d];
          c++;
        }
      }
      return yRaw[r.m] - s / c;
    });
    const c = cvec(y, 0, n);
    const fv = it < 1
      ? folds.map((fo) => {
        const cf = cvec(y, fo.from, fo.to);
        let sy = 0;
        for (let k = fo.from; k < fo.to; k++) sy += w[k] * y[k] * y[k];
        return { cf, ctr: c.map((v, i) => v - cf[i]), sy };
      })
      : null;
    // λ per Kreuzvalidierung (Zeitblöcke): kleinster Vorhersagefehler – im ersten Durchgang, danach ändert sich nur
    // noch das bereinigte Mittel ein wenig
    let best = it < 1 ? Infinity : -Infinity;
    for (const l of it < 1 ? P.lambdas : []) {
      let err = 0;
      folds.forEach((fo, f) => {
        const b = cholSolve(cholesky(trainG[f], pen, l * n, buf), fv[f].ctr);
        err += fv[f].sy - 2 * dot(b, fv[f].cf) + quad(fo.G, b);
      });
      // erster Wert gewinnt immer (Infinity − x·Infinity wäre NaN), danach nur echte Verbesserungen
      if (!Number.isFinite(best) || err < best - 1e-12 * Math.abs(best)) {
        best = err;
        lam = l;
      }
    }
    const next = cholSolve(cholesky(G, pen, lam * n, buf), c);
    const change = Math.max(0, ...next.map((v, i) => Math.abs(v - beta[i])));
    beta = next;
    for (const r of use) {
      const k = pos.get(r.m);
      let fit = 0;
      for (let i = 1; i < p; i++) fit += D[k][i] * beta[i];
      adj[r.m] = yRaw[r.m] - fit;
    }
    if (it > 0 && change <= 1e-7 * (1 + Math.max(...beta.map(Math.abs)))) break;
  }

  // Unsicherheit: Sandwich σ² A⁻¹ (Dᵀ W² D) A⁻¹ (Gewichte wie Wichtigkeit, nicht wie Genauigkeit)
  const { Ainv, df, M } = inverse(S, lam);
  const resid = y.map((v, k) => v - dot(D[k], beta));
  let rss = 0;
  let ym = 0;
  for (let k = 0; k < n; k++) {
    rss += w[k] * resid[k] ** 2;
    ym += w[k] * y[k];
  }
  ym /= n;
  let sy2 = 0;
  for (let k = 0; k < n; k++) sy2 += w[k] * (y[k] - ym) ** 2;
  const sdY = Math.sqrt(sy2 / Math.max(1, n - 1));
  const nu = Math.max(2, n - df);
  const sigma = Math.max(Math.sqrt(rss / nu), 1e-9 * (sdY || 1), 1e-12);
  const cov = (i) => sigma ** 2 * dot(M[i], Ainv[i]);
  const coef = regs.map(() => null);
  cols.forEach((c, i) => {
    const b = beta[i + 1] / c.s;
    const se = Math.max(Math.sqrt(Math.max(cov(i + 1), 0)) / c.s, 1e-12);
    coef[c.j] = { b, se, p: pValue(b / se, nu), ny: c.n1, nn: c.n0, nObs: c.nObs, mu: c.mu };
  });
  // Teil-Residuen: Abweichung ohne die übrigen Regressoren (für Unterteilungen wie „1 Glas / ab 2 Gläsern“)
  const contrib = (j) => {
    const i = cols.findIndex((c) => c.j === j);
    return i < 0 ? use.map(() => 0) : use.map((_, k) => D[k][i + 1] * beta[i + 1]);
  };
  const partial = (j) => {
    const cj = contrib(j);
    return use.map((r, k) => ({ m: r.m, v: resid[k] + cj[k], w: w[k] }));
  };
  return { n, nEff: n ** 2 / w.reduce((s, v) => s + v * v, 0), lambda: lam, sigma, sdY, df, nu, coef, partial };
}

/**
 * Alle Zielgrößen eines Designs rechnen, schrumpfen und bewerten.
 * targets: [{ key, get(day) → Zahl | null, log? }] – log: Effekte in ln (z. B. HRV).
 * regs: [{ id, kind: 'beh' | 'ctrl', k?: Faktor je Verhalten (Effekt = b · k) }]
 * primary: Schlüssel-Reihenfolge der primären Zielgröße (erste mit Modell gewinnt); mask: Tage ohne Wertung (Infekt).
 * Ergebnis: { primary, n, fits: { key: { n, sigma, sdY, typ?, coef: [{ b, se, p, q, est, lo, hi, ny, nn }] } }, regs }
 */
export function fitDesign({ days, rows, regs, targets, primary = [], mask = null }) {
  const last = days.length - 1;
  const fits = {};
  const cache = new Map(); // Zielgrößen mit denselben Tagen teilen sich das Design
  for (const t of targets) {
    const yRaw = days.map((d, m) => {
      if (mask?.[m]) return null; // Infekt-Tage: weder Ziel noch eigenes Mittel
      const v = t.get(d);
      if (!isNum(v)) return null;
      return t.log ? (v > 0 ? Math.log(v) : null) : v;
    });
    const f = fitTarget(yRaw, rows, regs, last, cache);
    if (!f) continue;
    if (t.log) {
      // typischer Wert (für ms): gewichtetes Mittel der ln-Werte der Modell-Nächte
      const vals = rows.map((r) => yRaw[r.m]).filter(isNum);
      f.typ = vals.length ? Math.exp(vals.reduce((s, v) => s + v, 0) / vals.length) : null;
    }
    shrink(f, regs);
    fits[t.key] = f;
  }
  const prim = primary.find((k) => fits[k]) || targets.map((t) => t.key).find((k) => fits[k]) || null;
  return { primary: prim, n: prim ? fits[prim].n : 0, fits, regs };
}

/** Empirical Bayes für Verhalten, 90-%-Intervall, Benjamini-Hochberg über alle getesteten Einflüsse. */
function shrink(f, regs) {
  const P = INFL;
  const beh = [];
  regs.forEach((reg, j) => {
    const c = f.coef[j];
    if (!c) return;
    const k = isNum(reg.k) ? reg.k : 1;
    c.bk = c.b * k;
    c.sek = c.se * Math.abs(k);
    if (reg.kind === 'beh' && c.ny >= P.showN && c.nn >= P.showN) beh.push(c);
  });
  // Streuung der echten Verhaltens-Effekte: Momentenschätzer, mindestens eine halbe Rest-Streuung
  const mom = beh.length ? beh.reduce((s, c) => s + c.bk ** 2 - c.sek ** 2, 0) / beh.length : 0;
  const tau2 = Math.max((P.tauMin * f.sigma) ** 2, mom);
  f.tau = Math.sqrt(tau2);
  const tests = [];
  regs.forEach((reg, j) => {
    const c = f.coef[j];
    if (!c) return;
    if (reg.kind === 'beh') {
      const shr = tau2 / (tau2 + c.sek ** 2);
      const sdPost = Math.sqrt(shr) * c.sek;
      c.est = c.bk * shr;
      c.lo = c.est - P.z90 * sdPost;
      c.hi = c.est + P.z90 * sdPost;
      if (c.ny >= P.solidN && c.nn >= P.solidN) tests.push(j);
    } else {
      c.est = c.bk;
      c.lo = c.est - P.z90 * c.sek;
      c.hi = c.est + P.z90 * c.sek;
      if (c.nObs >= 2 * P.solidN) tests.push(j);
    }
  });
  const q = bhQ(tests.map((j) => f.coef[j].p));
  tests.forEach((j, k) => (f.coef[j].q = q[k]));
  regs.forEach((reg, j) => {
    const c = f.coef[j];
    if (!c) return;
    if (c.q === undefined) c.q = null;
    c.excl = c.lo > 0 || c.hi < 0;
    c.solid = c.q != null && c.q < P.q && c.excl;
  });
}

/** Status eines Einflusses auf der primären Zielgröße: belastbar, Tendenz oder (noch zu wenig Tage) offen. */
export function verdict(c) {
  if (!c) return 'pending';
  if (c.ny < INFL.showN || c.nn < INFL.showN) return 'pending';
  return c.solid && c.ny >= INFL.solidN && c.nn >= INFL.solidN ? 'belastbar' : 'tendenz';
}

// ---------------------------------------------------------------- Störfaktoren (für alle Modelle gleich)

const weekday = (iso) => new Date(iso + 'T12:00:00Z').getUTCDay();
const medianOf = (a) => {
  if (!a.length) return null;
  const s = [...a].sort((x, y) => x - y);
  const k = Math.floor(s.length / 2);
  return s.length % 2 ? s[k] : (s[k - 1] + s[k]) / 2;
};

/** Störfaktoren: Strain am Vortag, Schlafdauer, Wochenende (Nacht auf Sa/So), Abweichung der Bettzeit. */
export const CONTROLS = [
  { id: 'strain', kind: 'ctrl' },
  { id: 'len', kind: 'ctrl' },
  { id: 'weekend', kind: 'ctrl' },
  { id: 'bed', kind: 'ctrl' },
];

const isWeekendMorning = (iso) => [0, 6].includes(weekday(iso)); // Nacht auf Samstag bzw. Sonntag

/**
 * Übliche Einschlafzeit (Minuten relativ zur Mitternacht des Aufwachtags, Median) der Morgen ab ``from`` – getrennt
 * für Werktags- und Wochenend-Nächte (sonst steckt der Wochenend-Effekt doppelt in Bettzeit und Wochenende).
 */
export function medianBed(days, from = 0) {
  const all = [];
  const we = [];
  const wk = [];
  for (let m = Math.max(0, from); m < days.length; m++) {
    const b = days[m]?.sleep?.bed;
    if (!isNum(b)) continue;
    all.push(b);
    (isWeekendMorning(days[m].date) ? we : wk).push(b);
  }
  const med = medianOf(all);
  return { all: med, we: we.length >= 3 ? medianOf(we) : med, wk: wk.length >= 3 ? medianOf(wk) : med };
}

/** Werte der Störfaktoren für den Morgen ``m`` (Reihenfolge wie CONTROLS); fehlend = null. */
export function controlValues(days, m, beds) {
  const d = days[m];
  const prev = days[m - 1];
  const bed = d?.sleep?.bed;
  const weekend = isWeekendMorning(d.date);
  const ref = weekend ? beds?.we : beds?.wk;
  return [
    isNum(prev?.strain) ? prev.strain : null,
    isNum(d?.sleepMin) ? d.sleepMin / 60 : null,
    weekend ? 1 : 0,
    isNum(bed) && isNum(ref) ? (bed - ref) / 60 : null,
  ];
}

/** Fenster der Morgen (Index des ersten Morgens mit Vortag). */
export const windowFrom = (days) => Math.max(1, days.length - INFL.window);

/**
 * Ergebnis je Regressor in lesbarer Form: Effekte je Zielgröße (HRV in ms und %, „HRV-z“), Status und Fortschritt.
 * targets wie bei fitDesign, dazu label/unit/good/digits.
 */
export function describe(fit, targets) {
  const prim = fit.primary ? fit.fits[fit.primary] : null;
  return fit.regs.map((reg, j) => {
    const effects = {};
    for (const t of targets) {
      const F = fit.fits[t.key];
      const c = F?.coef[j];
      if (!c || !isNum(c.est)) continue;
      const base = { label: t.label, unit: t.unit, good: t.good, digits: t.digits, p: c.p, q: c.q, solid: c.solid, excl: c.excl };
      if (t.log) {
        const ms = (v) => (F.typ ? F.typ * (Math.exp(v) - 1) : null);
        const pc = (v) => 100 * (Math.exp(v) - 1);
        effects[t.key] = { ...base, diff: ms(c.est), lo: ms(c.lo), hi: ms(c.hi), pct: pc(c.est), pctLo: pc(c.lo), pctHi: pc(c.hi), b: c.est, bLo: c.lo, bHi: c.hi, z: F.sdY ? c.est / F.sdY : null, zLo: F.sdY ? c.lo / F.sdY : null, zHi: F.sdY ? c.hi / F.sdY : null };
      } else effects[t.key] = { ...base, diff: c.est, lo: c.lo, hi: c.hi };
    }
    const pc = prim?.coef[j] || null;
    const ny = pc?.ny ?? reg.ny ?? 0;
    const nn = pc?.nn ?? reg.nn ?? 0;
    // „belastbar“ heißt: primär (HRV) belastbar und die gezeigte Recovery zeigt in dieselbe Richtung
    const agree = fit.primary === 'recovery' || !effects.recovery || !isNum(pc?.est) || Math.sign(effects.recovery.diff) === Math.sign(pc.est);
    const c = pc ? { ...pc, ny, nn, solid: pc.solid && agree } : null;
    const status = reg.kind === 'ctrl' ? (c ? (c.solid ? 'belastbar' : 'tendenz') : 'pending') : verdict(c);
    return {
      id: reg.id,
      kind: reg.kind,
      ny,
      nn,
      status,
      solid: status === 'belastbar',
      need: { yes: Math.max(0, INFL.solidN - ny), no: Math.max(0, INFL.solidN - nn) },
      effects,
      main: mainEffect(effects, fit.primary),
      diff: effects.recovery?.diff ?? null,
      q: pc?.q ?? null,
    };
  });
}

/**
 * Die Zielgröße, die über „belastbar“ entscheidet, als Anzeige: HRV in % (mit 90-%-Intervall), ohne HRV die Recovery.
 * ``per``: Vielfaches des Effekts (z. B. je 5 Strain).
 */
export function mainEffect(effects, primary, per = 1) {
  const h = effects?.hrv;
  if (primary === 'hrv' && h && isNum(h.b)) {
    const pc = (v) => 100 * (Math.exp(per * v) - 1);
    const [lo, hi] = [pc(h.bLo), pc(h.bHi)].sort((a, b) => a - b);
    return { key: 'hrv', label: 'HRV', unit: '%', value: pc(h.b), lo, hi };
  }
  const r = effects?.recovery;
  if (r && isNum(r.diff)) {
    const [lo, hi] = [per * r.lo, per * r.hi].sort((a, b) => a - b);
    return { key: 'recovery', label: 'Recovery', unit: '%', value: per * r.diff, lo, hi };
  }
  return null;
}
