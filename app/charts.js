// Kleine SVG-Diagramme ohne Bibliothek. Alle Funktionen liefern SVG-Text.

const W = 340;
const f1 = (v) => Math.round(v * 10) / 10;

/** Schrift-Skala der App (wie --t-* in styles.css): Nebenzeilen in Ringen rasten auf diese Größen ein. */
export const TYPE_SCALE = [11, 12, 13, 15, 16, 20, 24, 48];
export const typeSize = (v) => TYPE_SCALE.reduce((a, b) => (Math.abs(b - v) < Math.abs(a - v) ? b : a));

export function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}

/** Ring mit Wert (z. B. Recovery 0–100, Strain 0–21). ``band`` = [von, bis] als dünner Außenbogen.
 *  ``count`` lässt die Zahl beim Erscheinen hochzählen, ``anim`` füllt den Ring animiert.
 *  ``extra`` = { text, color }: zweite Zahl unter der Unterzeile (z. B. „Score 78“ am Schlaf-Ring). */
export function ring({ value, max, color, size = 132, stroke = 11, label = '', sub = '', band = null, labelSize = 34, count = null, digits = 0, suffix = '', anim = false, glow = false, extra = null }) {
  const r = (size - stroke) / 2 - (band ? 5 : 0);
  const c = 2 * Math.PI * r;
  const frac = value == null ? 0 : Math.max(0, Math.min(1, value / max));
  const mid = size / 2;
  let bandArc = '';
  if (band) {
    const rb = r + stroke / 2 + 5;
    const cb = 2 * Math.PI * rb;
    const a = Math.max(0, band[0] / max);
    const b = Math.min(1, band[1] / max);
    bandArc = `<circle cx="${mid}" cy="${mid}" r="${f1(rb)}" fill="none" stroke="${color}" stroke-opacity=".55" stroke-width="3"
      stroke-dasharray="${f1((b - a) * cb)} ${f1(cb)}" stroke-dashoffset="${f1(-a * cb)}" transform="rotate(-90 ${mid} ${mid})" stroke-linecap="round"/>`;
  }
  const arcEl = (cls, width, extra = '') =>
    `<circle class="${cls}${anim ? ' anim' : ''}" style="--c:${f1(c)}" cx="${mid}" cy="${mid}" r="${f1(r)}" fill="none" stroke="${color}" stroke-width="${width}" stroke-linecap="round"
      stroke-dasharray="${f1(c)} ${f1(c)}" stroke-dashoffset="${f1(c * (1 - frac))}" transform="rotate(-90 ${mid} ${mid})"${extra}/>`;
  // Leuchtunterlage (nur in der Zukunfts-Darstellung sichtbar) + Wertbogen
  const valArc = frac > 0 ? arcEl('ringval ringglow', f1(stroke * 2.3), ' stroke-opacity=".16"') + arcEl('ringval', stroke) : '';
  const countAttr = count != null && anim ? ` data-count="${count}" data-digits="${digits}" data-suffix="${esc(suffix)}"` : '';
  let tip = '';
  if (frac > 0.02 && frac < 0.995) {
    const a = -Math.PI / 2 + frac * 2 * Math.PI;
    tip = `<circle class="ringtip" cx="${f1(mid + r * Math.cos(a))}" cy="${f1(mid + r * Math.sin(a))}" r="${f1(stroke * 0.3)}" fill="#fff"/>`;
  }
  const style = glow && frac > 0 ? ` style="filter:drop-shadow(0 0 ${Math.round(size / 16)}px ${color})"` : '';
  const ex = extra?.text ? extra : null;
  const lift = ex ? Math.round(labelSize * 0.24) : 0; // mit zweiter Zahl rückt alles etwas nach oben
  const subY = mid - lift + labelSize * 0.18 + Math.max(16, labelSize * 0.5);
  const exSize = Math.max(12, typeSize(labelSize * 0.36));
  const subSize = Math.max(11, typeSize(labelSize * 0.33));
  return `<svg class="ring" viewBox="0 0 ${size} ${size}" width="${size}" height="${size}" role="img" aria-label="${esc(label)} ${esc(sub)}${ex ? ` ${esc(ex.text)}` : ''}"${style}>
    <circle class="rtrack" cx="${mid}" cy="${mid}" r="${f1(r)}" fill="none" stroke="var(--track)" stroke-width="${stroke}" pathLength="100"/>
    ${valArc}
    ${tip}
    ${bandArc}
    <text x="${mid}" y="${f1(mid - lift + (sub ? labelSize * 0.18 : labelSize * 0.35))}" text-anchor="middle" class="ring-label" style="font-size:${labelSize}px"${countAttr}>${esc(label)}</text>
    ${sub ? `<text x="${mid}" y="${f1(subY)}" text-anchor="middle" class="ring-sub" style="font-size:${subSize}px">${esc(sub)}</text>` : ''}
    ${ex ? `<text x="${mid}" y="${f1(subY + exSize + 6)}" text-anchor="middle" class="ring-extra" style="font-size:${exSize}px${ex.color ? `;fill:${ex.color}` : ''}">${esc(ex.text)}</text>` : ''}
  </svg>`;
}

/** Strain-Coach: Skala 0–21 mit Zielbereich und aktuellem Wert. */
export function strainGauge(value, target) {
  const h = 54;
  const x = (v) => 8 + (Math.max(0, Math.min(21, v)) / 21) * (W - 16);
  const band = target ? `<rect x="${f1(x(target.low))}" y="18" width="${f1(x(target.high) - x(target.low))}" height="10" rx="5" fill="var(--strain)" fill-opacity=".35"/>` : '';
  const marker =
    value == null
      ? ''
      : `<circle cx="${f1(x(value))}" cy="23" r="9" fill="var(--strain)" stroke="var(--bg)" stroke-width="3"/>`;
  const ticks = [0, 7, 14, 21].map((t) => `<text x="${f1(x(t))}" y="${h - 4}" text-anchor="middle" class="axis">${t}</text>`).join('');
  return `<svg class="chart" viewBox="0 0 ${W} ${h}" role="img" aria-label="Strain und Zielbereich">
    <rect x="8" y="20" width="${W - 16}" height="6" rx="3" fill="var(--track)"/>${band}${marker}${ticks}</svg>`;
}

/** Wertebalken mit Normalbereich (Körper-Check). */
export function rangeBar(value, lo, hi, color) {
  const span = hi - lo || 1;
  const a = lo - span * 0.6;
  const b = hi + span * 0.6;
  const p = (v) => (100 * (Math.max(a, Math.min(b, v)) - a)) / (b - a);
  return `<div class="rbar"><i class="rband" style="left:${p(lo).toFixed(1)}%;width:${(p(hi) - p(lo)).toFixed(1)}%"></i><b style="left:${p(value).toFixed(1)}%;background:${color}"></b></div>`;
}

function axisLabels(labels, x, y, every) {
  return labels
    .map((l, i) => (l && i % every === 0 ? `<text x="${f1(x(i))}" y="${y}" text-anchor="middle" class="axis">${esc(l)}</text>` : ''))
    .join('');
}

/** Säulen. values: [{v, color}], refs: [{v, color, dash, label}] */
let gradId = 0;

/** Halbkreis-Anzeige (z. B. Stress jetzt): farbiger Verlauf, Zeiger als Punkt. */
export function arcGauge({ value, max = 100, label = '', sub = '', size = 220 }) {
  const w = size;
  const h = size * 0.62;
  const r = size * 0.4;
  const cx = w / 2;
  const cy = size * 0.5;
  const start = Math.PI;
  const frac = value == null ? 0 : Math.max(0, Math.min(1, value / max));
  const pt = (f) => [cx + r * Math.cos(start + f * Math.PI), cy + r * Math.sin(start + f * Math.PI)];
  const [x0, y0] = pt(0);
  const [x1, y1] = pt(1);
  const [px, py] = pt(frac);
  const id = `ag${++gradId}`;
  return `<svg class="arcgauge" viewBox="0 0 ${w} ${f1(h)}" width="100%" style="max-width:${w}px" role="img" aria-label="${esc(label)} ${esc(sub)}">
    <defs><linearGradient id="${id}" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#3d9cff"/><stop offset=".45" stop-color="#1ee08e"/><stop offset=".72" stop-color="#ffc23d"/><stop offset="1" stop-color="#ff5148"/></linearGradient></defs>
    <path d="M${f1(x0)},${f1(y0)} A${f1(r)},${f1(r)} 0 0 1 ${f1(x1)},${f1(y1)}" fill="none" stroke="var(--track)" stroke-width="${f1(size * 0.06)}" stroke-linecap="round"/>
    <path class="draw" pathLength="1" d="M${f1(x0)},${f1(y0)} A${f1(r)},${f1(r)} 0 0 1 ${f1(x1)},${f1(y1)}" fill="none" stroke="url(#${id})" stroke-width="${f1(size * 0.06)}" stroke-linecap="round" opacity=".9"/>
    ${value == null ? '' : `<circle class="agdot" cx="${f1(px)}" cy="${f1(py)}" r="${f1(size * 0.045)}" fill="#fff" stroke="#000" stroke-width="3"/>`}
    <text x="${cx}" y="${f1(cy - size * 0.06)}" text-anchor="middle" class="ag-val">${esc(label)}</text>
    <text x="${cx}" y="${f1(cy + size * 0.07)}" text-anchor="middle" class="ag-sub">${esc(sub)}</text>
  </svg>`;
}



/** Schwebende Kugel (Puls-Alter): Platzhalter, die Animation startet startOrbs(). */
export function orb({ size = 168, color = '#1ee08e', label = '', sub = '' }) {
  return `<div class="orbwrap" style="--orb:${color};width:${size}px;height:${size}px"><canvas class="orb" data-orb="${color}" width="${size * 2}" height="${size * 2}" style="width:${size}px;height:${size}px"></canvas><div class="orb-txt"><b>${esc(label)}</b><span>${esc(sub)}</span></div></div>`;
}

/** Kleine Kugel, die im Inneren eines Rings schwebt (ohne Rand und Umlaufbahn). */
export function innerOrb(color, px = 120) {
  return `<canvas class="orb inner" data-orb="${color}" data-soft="1" data-plain="1" width="${px * 2}" height="${px * 2}" aria-hidden="true"></canvas>`;
}

// ------------------------------------------------------------------ Ruhe: Bewegung nur kurz, dann Standbild

/** So lange bewegen sich Kugeln und Lichter nach dem Aufbau einer Seite, danach steht ein Standbild (spart Akku). */
export const MOTION_MS = 6000;
/** Antippen, Scrollen oder Zurückkommen in die App weckt die Bewegung so lange. */
export const WAKE_MS = 4000;
const FPS = 12; // höchstens so viele Bilder pro Sekunde (die Bewegungen sind langsam, mehr sieht man nicht)
const EASE_OUT = 3000; // die letzten ms vor dem Standbild wird alles sanft langsamer
const reducedMotion = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
const nowMs = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());
const pageVisible = () => typeof document === 'undefined' || document.visibilityState !== 'hidden';
const mo = { on: false, until: 0, timer: 0, holds: new Set(), subs: new Set(), ticks: new Set(), wired: false, t: 0, last: 0, speed: 0, raf: 0, wait: 0 };

/** Bewegt sich gerade etwas? (sonst Standbild) */
export const motionOn = () => mo.on;
/** Gemeinsame Uhr in Sekunden: läuft nur bei Bewegung (Standbild = gleiche Zeit = gleiches Bild). */
export const motionTime = () => mo.t;

function motionCheck() {
  clearTimeout(mo.timer);
  mo.timer = 0;
  const now = nowMs();
  const on = !mo.holds.size && now < mo.until && pageVisible() && !reducedMotion();
  if (on !== mo.on) {
    mo.on = on;
    if (on) mo.last = now; // die Uhr läuft nur, solange sich etwas bewegt
    else stopTicks();
    if (typeof document !== 'undefined') document.documentElement.classList.toggle('rest', !on);
    for (const fn of mo.subs) {
      try {
        fn(on);
      } catch {
        /* eine Animation darf die anderen nicht stören */
      }
    }
    if (on) kickMotion();
  }
  if (on) mo.timer = setTimeout(motionCheck, mo.until - now + 20);
}

function wireMotion() {
  if (mo.wired || typeof document === 'undefined') return;
  mo.wired = true;
  document.documentElement.classList.toggle('rest', !mo.on);
  const wake = () => wakeMotion();
  document.addEventListener('pointerdown', wake, { capture: true, passive: true });
  window.addEventListener('scroll', wake, { passive: true });
  // Ein einziger Listener für alle Animationen: im Hintergrund ruht alles, beim Zurückkommen kurz wach
  document.addEventListener('visibilitychange', () => (pageVisible() ? wake() : motionCheck()));
}

/** Bewegung für ``ms`` laufen lassen (verlängert, kürzt nie). */
export function wakeMotion(ms = WAKE_MS) {
  wireMotion();
  mo.until = Math.max(mo.until, nowMs() + ms);
  // läuft schon: der Zeitgeber prüft beim Ablauf das neue Ende – bei schnellem Scrollen kein Mehraufwand
  if (!mo.on || !mo.timer) motionCheck();
}

/** Bewegung anhalten, solange etwas darüber liegt (Blatt, Kamera, Einführung). */
export function holdMotion(key, on) {
  on = !!on;
  if (on === mo.holds.has(key)) return;
  if (on) mo.holds.add(key);
  else {
    mo.holds.delete(key);
    mo.until = Math.max(mo.until, nowMs() + WAKE_MS);
  }
  wireMotion();
  motionCheck();
}

/** Meldet Wechsel zwischen Bewegung und Standbild: fn(true|false). Liefert eine Abmelde-Funktion. */
export function onMotion(fn) {
  mo.subs.add(fn);
  return () => mo.subs.delete(fn);
}

/** Uhr weiterdrehen: volle Geschwindigkeit, vor dem Standbild sanft langsamer, nach dem Wecken sanft schneller. */
function advance(now) {
  if (now <= mo.last) return 0;
  const dt = Math.min(0.25, (now - mo.last) / 1000);
  const left = mo.until - now;
  const target = left >= EASE_OUT ? 1 : Math.max(0, left / EASE_OUT) ** 2;
  mo.speed += Math.max(-dt / 0.6, Math.min(dt / 0.4, target - mo.speed));
  mo.last = now;
  mo.t += dt * mo.speed;
  return dt * mo.speed;
}

/**
 * Ein gemeinsamer Takt für alle bewegten Leinwände (Kugeln, EKG, Hintergrund): alle zeichnen im selben Bild,
 * höchstens 12-mal pro Sekunde, beim Ausklingen seltener. fn(t, dt) liefert true, wenn es etwas zu zeichnen gab.
 */
export function onTick(fn) {
  mo.ticks.add(fn);
  kickMotion();
  return () => mo.ticks.delete(fn);
}
function tick(now) {
  mo.raf = 0;
  if (!mo.on || !mo.ticks.size) return;
  const dt = advance(now);
  let busy = false;
  for (const fn of mo.ticks) {
    try {
      if (fn(mo.t, dt)) busy = true;
    } catch {
      /* weiter mit den anderen */
    }
  }
  if (!busy) return; // nichts zu sehen: erst wieder, wenn etwas erscheint (kickMotion)
  // gleich große Schritte: bei halber Geschwindigkeit halb so viele Bilder (mindestens 4 pro Sekunde)
  const wait = Math.min(250, 1000 / FPS / Math.max(0.2, mo.speed));
  mo.wait = setTimeout(() => {
    mo.wait = 0;
    mo.raf = requestAnimationFrame(tick);
  }, wait - 6);
}
/** Takt (wieder) starten, z. B. wenn neue Leinwände da sind oder sichtbar werden. */
export function kickMotion() {
  if (mo.on && !mo.raf && !mo.wait && mo.ticks.size && typeof requestAnimationFrame === 'function') mo.raf = requestAnimationFrame(tick);
}
function stopTicks() {
  clearTimeout(mo.wait);
  mo.wait = 0;
  if (mo.raf) cancelAnimationFrame(mo.raf);
  mo.raf = 0;
}

// ------------------------------------------------------------------ Kugeln

const orbs = new Set(); // { cv, ctx, o, seen }
const orbOf = new WeakMap(); // Leinwand → Kugel
let orbIO = null;

function drawOrb(r, t) {
  const { ctx, o } = r;
  ctx.clearRect(0, 0, o.W2, o.W2);
  if (document.documentElement.dataset.theme === 'hud') drawHolo(ctx, o, t);
  else {
    // Premium: weiches Licht wie gehabt, darüber ein feines, sich drehendes Gitter
    drawSoft(ctx, o, t);
    const R = o.W2 * 0.4;
    holoWire(ctx, o, t, { c: o.W2 / 2, cy: o.W2 / 2, R, k: o.plain ? 0.75 : 0.9, lw: o.W2 / (o.plain ? 260 : 330), front: 0.3, back: 0.06, dots: false, scan: 0.38 });
  }
}

/** Nicht mehr angezeigte Kugeln vergessen (sonst hielten sie die alte Seite im Speicher). */
function pruneOrbs() {
  for (const r of orbs) {
    if (r.cv.isConnected) continue;
    orbs.delete(r);
    orbOf.delete(r.cv);
    orbIO?.unobserve(r.cv);
    if (r.o.base) r.o.base.width = r.o.base.height = 0; // vorgezeichnete Ebenen gleich freigeben (iOS hält Leinwände lange)
  }
}

onTick((t) => {
  pruneOrbs();
  let any = false;
  for (const r of orbs) {
    if (!r.seen) continue;
    any = true;
    drawOrb(r, t);
  }
  return any;
});

/** Zeichnet alle Kugeln auf der Seite. Klassisch: weiches Licht mit kreisenden Lichtpunkten.
 *  Zukunft: Hologramm – Drahtgitter-Kugel mit Scan-Linie, beim Puls-Alter mit Umlaufbahnen und Projektor.
 *  Jede neue Kugel zeigt sofort ein Bild; bewegt wird nur kurz (siehe wakeMotion). */
export function startOrbs(root = document) {
  pruneOrbs();
  root.querySelectorAll('canvas[data-orb]:not([data-run])').forEach((cv) => {
    cv.dataset.run = '1';
    const ctx = cv.getContext('2d');
    if (!ctx) return;
    const color = cv.dataset.orb;
    const o = { W2: cv.width, rgb: hexRgb(color), color, soft: cv.dataset.soft === '1', plain: cv.dataset.plain === '1' };
    const nDots = o.plain ? 40 : 90;
    o.dots = Array.from({ length: nDots }, (_, j) => {
      const th = Math.acos(1 - (2 * (j + 0.5)) / nDots);
      const ph = j * 2.39996;
      // Winkel einmal ausrechnen, nicht in jedem Bild
      return { th, ph, s: 0.6 + ((j * 37) % 10) / 10, st: Math.sin(th), ct: Math.cos(th), sp: Math.sin(ph), cp: Math.cos(ph) };
    });
    const r = { cv, ctx, o, seen: true };
    drawOrb(r, mo.t); // Standbild sofort (bei „Bewegung reduzieren“ bleibt es dabei)
    if (reducedMotion()) return;
    orbs.add(r);
    orbOf.set(cv, r);
    // Nur zeichnen, solange die Kugel zu sehen ist
    if (typeof IntersectionObserver === 'function') {
      orbIO ||= new IntersectionObserver((entries) => {
        for (const en of entries) {
          const x = orbOf.get(en.target);
          if (x) x.seen = en.isIntersecting;
        }
        kickMotion();
      });
      orbIO.observe(cv);
    }
  });
  kickMotion();
}

/** Außenleuchten und Kugelkörper (ändern sich nie). */
function softBaseOn(g, o, c, R, k) {
  const { W2, rgb, plain } = o;
  const glow = g.createRadialGradient(c, c, R * 0.7, c, c, R * (plain ? 1.05 : 1.25));
  glow.addColorStop(0, `rgba(${rgb},${0.35 * k})`);
  glow.addColorStop(1, `rgba(${rgb},0)`);
  g.fillStyle = glow;
  g.fillRect(0, 0, W2, W2);
  g.save();
  g.beginPath();
  g.arc(c, c, R, 0, Math.PI * 2);
  g.clip();
  const body = g.createRadialGradient(c - R * 0.35, c - R * 0.4, R * 0.1, c, c, R);
  body.addColorStop(0, `rgba(${rgb},${0.55 * k})`);
  body.addColorStop(0.55, `rgba(${rgb},${0.18 * k})`);
  body.addColorStop(1, plain ? `rgba(${rgb},0)` : 'rgba(4,8,8,0.95)');
  g.fillStyle = body;
  g.fillRect(c - R, c - R, 2 * R, 2 * R);
  g.restore();
}
/** Die festen Ebenen auf einer eigenen kleinen Leinwand (null, wenn das nicht geht – dann direkt zeichnen). */
function softBase(o, c, R, k) {
  try {
    const b = document.createElement('canvas');
    b.width = b.height = o.W2;
    const g = b.getContext('2d');
    if (!g) return null;
    softBaseOn(g, o, c, R, k);
    return b;
  } catch {
    return null;
  }
}

function drawSoft(ctx, o, t) {
  const { W2, rgb, color, soft, plain } = o;
  const c = W2 / 2;
  const R = W2 * 0.4;
  const k = soft ? 0.5 : 1;
  // Außenleuchten und Kugel bewegen sich nicht: einmal vorzeichnen, dann nur noch einsetzen
  if (o.base === undefined) o.base = softBase(o, c, R, k);
  if (o.base) ctx.drawImage(o.base, 0, 0);
  else softBaseOn(ctx, o, c, R, k);
  ctx.save();
  ctx.beginPath();
  ctx.arc(c, c, R, 0, Math.PI * 2);
  ctx.clip();
  // wandernde Lichtschleier
  ctx.globalCompositeOperation = 'screen';
  for (let j = 0; j < 3; j++) {
    const a = t * (0.25 + j * 0.11) + j * 2.1;
    const bx = c + Math.cos(a) * R * 0.38;
    const by = c + Math.sin(a * 1.3) * R * 0.32;
    const rr = R * (0.55 - j * 0.08);
    const g = ctx.createRadialGradient(bx, by, 0, bx, by, rr);
    g.addColorStop(0, `rgba(${rgb},${(0.32 - j * 0.07) * (soft ? 0.7 : 1)})`);
    g.addColorStop(1, `rgba(${rgb},0)`);
    ctx.fillStyle = g;
    ctx.fillRect(bx - rr, by - rr, 2 * rr, 2 * rr); // außerhalb des Schleiers ist nichts zu zeichnen (spart Rechenzeit)
  }
  // Lichtpunkte auf einer sich drehenden Kugelschale
  const rot = t * 0.22;
  const cr = Math.cos(rot);
  const sr = Math.sin(rot);
  ctx.fillStyle = '#fff';
  for (const d of o.dots) {
    // Drehung um rot: cos/sin(ph + rot) aus den vorberechneten Werten
    const x3 = d.st * (d.cp * cr - d.sp * sr);
    const y3 = d.ct;
    const z3 = d.st * (d.sp * cr + d.cp * sr);
    const depth = (z3 + 1) / 2;
    const tw = 0.55 + 0.45 * Math.sin(t * 2 * d.s + d.ph);
    ctx.globalAlpha = (0.08 + depth * 0.6) * tw * k;
    ctx.beginPath();
    ctx.arc(c + x3 * R * 0.86, c + y3 * R * 0.86, (0.8 + depth * 1.8) * (W2 / 336) * d.s, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();
  ctx.globalCompositeOperation = 'source-over';
  if (plain) return;
  // Rand und Umlaufbahn
  ctx.strokeStyle = `rgba(${rgb},0.55)`;
  ctx.lineWidth = W2 / 160;
  ctx.beginPath();
  ctx.arc(c, c, R, 0, Math.PI * 2);
  ctx.stroke();
  ctx.save();
  ctx.translate(c, c);
  ctx.rotate(-0.35);
  ctx.strokeStyle = 'rgba(255,255,255,0.12)';
  ctx.lineWidth = W2 / 320;
  ctx.beginPath();
  ctx.ellipse(0, 0, R * 1.18, R * 0.34, 0, 0, Math.PI * 2);
  ctx.stroke();
  const oa = t * 0.9;
  ctx.fillStyle = '#fff';
  ctx.shadowColor = color;
  ctx.shadowBlur = W2 / 30;
  ctx.beginPath();
  ctx.arc(Math.cos(oa) * R * 1.18, Math.sin(oa) * R * 0.34, W2 / 110, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

/** Hologramm-Kugel: Drahtgitter (vorne hell, hinten schwach), Lichtpunkte, wandernde Scan-Linie. */
function drawHolo(ctx, o, t) {
  const { W2, rgb, color, plain } = o;
  const big = !plain;
  const c = W2 / 2;
  const R = W2 * (big ? 0.31 : 0.4);
  const cy = big ? c - W2 * 0.05 : c;
  const k = big ? 1 : 0.85;
  const lw = W2 / (big ? 260 : 210);
  // Licht im Kern
  const core = ctx.createRadialGradient(c, cy, 0, c, cy, R * 1.25);
  core.addColorStop(0, `rgba(${rgb},${0.3 * k})`);
  core.addColorStop(0.55, `rgba(${rgb},${0.1 * k})`);
  core.addColorStop(1, `rgba(${rgb},0)`);
  ctx.fillStyle = core;
  ctx.fillRect(0, 0, W2, W2);

  if (big) {
    // Projektor: Lichtkegel von unten, Sockel-Ellipse
    const by = cy + R * 1.42;
    const cone = ctx.createLinearGradient(0, by, 0, cy);
    cone.addColorStop(0, `rgba(${rgb},0.22)`);
    cone.addColorStop(1, `rgba(${rgb},0)`);
    ctx.fillStyle = cone;
    ctx.beginPath();
    ctx.moveTo(c - R * 0.42, by);
    ctx.lineTo(c - R * 0.95, cy + R * 0.2);
    ctx.lineTo(c + R * 0.95, cy + R * 0.2);
    ctx.lineTo(c + R * 0.42, by);
    ctx.closePath();
    ctx.fill();
    ctx.lineWidth = lw * 1.2;
    ctx.strokeStyle = `rgba(${rgb},0.75)`;
    ctx.beginPath();
    ctx.ellipse(c, by, R * 0.46, R * 0.1, 0, 0, Math.PI * 2);
    ctx.stroke();
    ctx.strokeStyle = `rgba(${rgb},0.3)`;
    ctx.beginPath();
    ctx.ellipse(c, by, R * 0.66, R * 0.15, 0, 0, Math.PI * 2);
    ctx.stroke();
    // umlaufende Markierungen auf dem Sockel
    ctx.fillStyle = '#fff';
    for (let j = 0; j < 3; j++) {
      const a = t * 1.2 + (j * Math.PI * 2) / 3;
      ctx.globalAlpha = 0.45 + 0.45 * Math.sin(a);
      ctx.beginPath();
      ctx.arc(c + Math.cos(a) * R * 0.66, by + Math.sin(a) * R * 0.15, lw * 1.4, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = 1;
  }

  holoWire(ctx, o, t, { c, cy, R, k, lw, front: 0.55, back: 0.13, dots: true, scan: 0.7 });

  // Rand
  ctx.strokeStyle = `rgba(${rgb},${0.6 * k})`;
  ctx.lineWidth = lw;
  ctx.beginPath();
  ctx.arc(c, cy, R, 0, Math.PI * 2);
  ctx.stroke();
  if (!big) return;

  // Zwei geneigte Umlaufbahnen mit Lichtpunkten
  ctx.save();
  ctx.translate(c, cy);
  for (const [rot, speed, rx, ry] of [[-0.32, 0.8, 1.32, 0.3], [0.5, -0.55, 1.18, 0.22]]) {
    ctx.save();
    ctx.rotate(rot);
    ctx.strokeStyle = 'rgba(255,255,255,0.16)';
    ctx.lineWidth = lw * 0.8;
    ctx.setLineDash([lw * 3, lw * 4]);
    ctx.beginPath();
    ctx.ellipse(0, 0, R * rx, R * ry, 0, 0, Math.PI * 2);
    ctx.stroke();
    ctx.setLineDash([]);
    const a = t * speed;
    ctx.fillStyle = '#fff';
    ctx.shadowColor = color;
    ctx.shadowBlur = W2 / 28;
    ctx.beginPath();
    ctx.arc(Math.cos(a) * R * rx, Math.sin(a) * R * ry, lw * 2.4, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }
  ctx.restore();
}

/** Punkte des Drahtgitters auf der Einheitskugel (6 Längen-, 5 Breitenkreise, je 31 Punkte als x,y,z) – einmal berechnet. */
const WIRE = (() => {
  const N = 30;
  const lines = [];
  for (let m = 0; m < 6; m++) {
    const ph = (m * Math.PI) / 6;
    const pts = [];
    for (let j = 0; j <= N; j++) {
      const th = (j / N) * Math.PI * 2;
      pts.push(Math.sin(th) * Math.cos(ph), Math.cos(th), Math.sin(th) * Math.sin(ph));
    }
    lines.push(pts);
  }
  for (const y of [-0.7, -0.38, 0, 0.38, 0.7]) {
    const rr = Math.sqrt(1 - y * y);
    const pts = [];
    for (let j = 0; j <= N; j++) {
      const a = (j / N) * Math.PI * 2;
      pts.push(rr * Math.cos(a), y, rr * Math.sin(a));
    }
    lines.push(pts);
  }
  return lines;
})();

/** Drahtgitter-Kugel (Längen- und Breitenkreise, vorne hell, hinten schwach), optional Lichtpunkte
 *  und eine Scan-Linie, die langsam auf und ab wandert. */
function holoWire(ctx, o, t, { c, cy, R, k, lw, front: fa, back: ba, dots, scan }) {
  const { W2, rgb } = o;
  const spin = t * 0.32;
  const tilt = -0.42;
  const cs = Math.cos(spin);
  const sn = Math.sin(spin);
  const ct = Math.cos(tilt);
  const st = Math.sin(tilt);
  const proj = (x, y, z) => {
    const x1 = x * cs + z * sn;
    const z1 = -x * sn + z * cs;
    const y2 = y * ct - z1 * st;
    const z2 = y * st + z1 * ct;
    return [c + x1 * R, cy - y2 * R, z2];
  };
  // Drahtgitter: Längen- und Breitenkreise, vorne/hinten getrennt
  const back = new Path2D();
  const front = new Path2D();
  for (const line of WIRE) {
    let a = proj(line[0], line[1], line[2]);
    for (let j = 3; j < line.length; j += 3) {
      const b = proj(line[j], line[j + 1], line[j + 2]);
      const p = a[2] + b[2] > 0 ? front : back;
      p.moveTo(a[0], a[1]);
      p.lineTo(b[0], b[1]);
      a = b;
    }
  }
  ctx.lineWidth = lw;
  ctx.strokeStyle = `rgba(${rgb},${ba * k})`;
  ctx.stroke(back);
  ctx.strokeStyle = `rgba(${rgb},${fa * k})`;
  ctx.stroke(front);

  // Lichtpunkte auf der Oberfläche
  if (dots) for (const d of o.dots) {
    const [x, y, z] = proj(d.st * d.cp, d.ct, d.st * d.sp);
    if (z < -0.1) continue;
    const tw = 0.5 + 0.5 * Math.sin(t * 2.2 * d.s + d.ph);
    ctx.fillStyle = `rgba(230,255,255,${((0.15 + z * 0.75) * tw * k).toFixed(3)})`;
    const s = (0.6 + z * 1.3) * (W2 / 300) * d.s;
    ctx.fillRect(x - s, y - s, s * 2, s * 2);
  }

  // Scan-Linie wandert auf und ab
  const sy = Math.sin(t * 0.85) * 0.86;
  const hw = Math.sqrt(1 - sy * sy) * R;
  const Y = cy - sy * R;
  const band = ctx.createLinearGradient(0, Y - R * 0.22, 0, Y);
  band.addColorStop(0, `rgba(${rgb},0)`);
  band.addColorStop(1, `rgba(${rgb},${0.3 * scan * k})`);
  ctx.fillStyle = band;
  ctx.fillRect(c - hw, Y - R * 0.22, hw * 2, R * 0.22);
  ctx.strokeStyle = `rgba(255,255,255,${scan * k})`;
  ctx.lineWidth = lw * 1.1;
  ctx.beginPath();
  ctx.moveTo(c - hw, Y);
  ctx.lineTo(c + hw, Y);
  ctx.stroke();

}

function hexRgb(hex) {
  const h = String(hex).replace('#', '');
  const n = parseInt(h.length === 3 ? h.replace(/./g, (x) => x + x) : h, 16);
  return Number.isFinite(n) ? `${(n >> 16) & 255},${(n >> 8) & 255},${n & 255}` : '30,224,142';
}

export function bars({ values, labels = [], height = 130, max = null, min = 0, refs = [], every = 1, unit = '', line = null }) {
  const top = unit ? 16 : 10;
  const bottom = height - 18;
  const n = values.length || 1;
  const nums = values.map((x) => x.v).filter((v) => v != null);
  const hi = max ?? Math.max(1, ...nums, ...refs.map((r) => r.v), ...(line || []).filter((v) => v != null)) * 1.12;
  const step = W / n;
  const bw = Math.max(2, step * 0.62);
  const y = (v) => bottom - ((Math.max(min, v) - min) / (hi - min || 1)) * (bottom - top);
  const x = (i) => step * i + step / 2;
  const rects = values
    .map((b, i) =>
      b.v == null
        ? ''
        : `<rect class="bar" style="--i:${i}" x="${f1(x(i) - bw / 2)}" y="${f1(y(b.v))}" width="${f1(bw)}" height="${f1(Math.max(1.5, bottom - y(b.v)))}" rx="${f1(Math.min(3, bw / 2))}" fill="${b.color}"${b.opacity != null ? ` fill-opacity="${b.opacity}"` : ''}/>`,
    )
    .join('');
  const refLines = refs
    .map(
      (r) => `<line x1="0" x2="${W}" y1="${f1(y(r.v))}" y2="${f1(y(r.v))}" stroke="${r.color}" stroke-width="1" ${r.dash ? 'stroke-dasharray="4 4"' : ''}/>
      ${r.label ? `<text x="${W - 2}" y="${f1(y(r.v) - 4)}" text-anchor="end" class="axis" fill="${r.color}">${esc(r.label)}</text>` : ''}`,
    )
    .join('');
  let path = '';
  if (line) {
    const pts = line.map((v, i) => (v == null ? null : `${f1(x(i))},${f1(y(v))}`));
    path = `<polyline class="draw" pathLength="1" points="${pts.filter(Boolean).join(' ')}" fill="none" stroke="var(--text)" stroke-opacity=".8" stroke-width="1.6" stroke-linejoin="round"/>`;
  }
  return `<svg class="chart" viewBox="0 0 ${W} ${height}" preserveAspectRatio="xMidYMid meet" role="img">
    ${refLines}${rects}${path}${axisLabels(labels, x, height - 4, every)}
    ${unit ? `<text x="2" y="9" class="axis" text-anchor="start">${esc(unit)}</text>` : ''}
  </svg>`;
}

/** Linien mit optionalem Normalbereich (band: {lo: [], hi: []}). */
export function lines({ series, labels = [], height = 140, band = null, every = 1, unit = '', minPad = 0.08, dots = false, fixed = null }) {
  const top = 10;
  const bottom = height - 18;
  const all = series.flatMap((s) => s.values).concat(band ? [...band.lo, ...band.hi] : []).filter((v) => v != null);
  if (!all.length) return '<p class="muted small">Noch keine Daten.</p>';
  let lo = fixed ? fixed[0] : Math.min(...all);
  let hi = fixed ? fixed[1] : Math.max(...all);
  const pad = fixed ? 0 : (hi - lo || 1) * minPad;
  lo -= pad;
  hi += pad;
  const n = Math.max(...series.map((s) => s.values.length), 1);
  const x = (i) => (n === 1 ? W / 2 : 6 + (i / (n - 1)) * (W - 12));
  const y = (v) => bottom - ((v - lo) / (hi - lo)) * (bottom - top);
  const pathOf = (vals) => {
    let d = '';
    let pen = false;
    vals.forEach((v, i) => {
      if (v == null) {
        pen = false;
        return;
      }
      d += `${pen ? 'L' : 'M'}${f1(x(i))},${f1(y(v))}`;
      pen = true;
    });
    return d;
  };
  let bandPath = '';
  if (band) {
    const upper = band.hi.map((v, i) => (v == null ? null : [x(i), y(v)])).filter(Boolean);
    const lower = band.lo.map((v, i) => (v == null ? null : [x(i), y(v)])).filter(Boolean).reverse();
    if (upper.length > 1) {
      bandPath = `<path d="M${upper.map((p) => p.map(f1).join(',')).join('L')}L${lower.map((p) => p.map(f1).join(',')).join('L')}Z" fill="var(--band)"/>`;
    }
  }
  // Weicher Farbverlauf unter der Hauptlinie (die breiteste Linie ohne Strichelung)
  const main = series.filter((s) => !s.dash).sort((a, b) => (b.width || 2) - (a.width || 2))[0];
  let area = '';
  if (main) {
    const pts = main.values.map((v, i) => (v == null ? null : [x(i), y(v)])).filter(Boolean);
    if (pts.length > 2) {
      const id = `g${++gradId}`;
      area = `<defs><linearGradient id="${id}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${main.color}" stop-opacity=".28"/><stop offset="1" stop-color="${main.color}" stop-opacity="0"/></linearGradient></defs>
        <path class="area" d="M${f1(pts[0][0])},${f1(bottom)}L${pts.map((p) => p.map(f1).join(',')).join('L')}L${f1(pts[pts.length - 1][0])},${f1(bottom)}Z" fill="url(#${id})"/>`;
    }
  }
  // Lichtimpuls, der die Hauptlinie entlangläuft (nur Zukunfts-Darstellung)
  const pulse = main && main.values.filter((v) => v != null).length > 2 ? `<path class="pulse" pathLength="1" d="${pathOf(main.values)}" fill="none" stroke="${main.color}" stroke-width="${(main.width || 2) + 1.5}" stroke-linecap="round"/>` : '';
  const paths = series
    .map(
      (s) => `<path ${s.dash ? '' : 'class="draw" pathLength="1"'} d="${pathOf(s.values)}" fill="none" stroke="${s.color}" stroke-width="${s.width || 2}" stroke-linecap="round" stroke-linejoin="round" ${s.dash ? 'stroke-dasharray="3 4"' : ''} ${s.opacity ? `stroke-opacity="${s.opacity}"` : ''}/>
      ${dots || s.dots ? s.values.map((v, i) => (v == null ? '' : `<circle cx="${f1(x(i))}" cy="${f1(y(v))}" r="2.2" fill="${s.color}"/>`)).join('') : ''}`,
    )
    .join('');
  const ticks = [lo + pad, hi - pad]
    .map((v) => `<text x="2" y="${f1(y(v) + (v === hi - pad ? 10 : -3))}" class="axis" text-anchor="start">${Math.round(v)}${unit ? ' ' + esc(unit) : ''}</text>`)
    .join('');
  return `<svg class="chart" viewBox="0 0 ${W} ${height}" preserveAspectRatio="xMidYMid meet" role="img">
    ${bandPath}${area}${paths}${pulse}${ticks}${axisLabels(labels, x, height - 4, every)}
  </svg>`;
}

const STAGE = [
  { key: 3, label: 'Wach', color: 'var(--awake)' },
  { key: 2, label: 'REM', color: 'var(--rem)' },
  { key: 1, label: 'Leicht', color: 'var(--light)' },
  { key: 0, label: 'Tief', color: 'var(--deep)' },
];

/** Schlafphasen-Verlauf. levels: [[startMin, endMin, level], …] ab Einschlafen. */
export function hypnogram(levels, bedMin, clock) {
  const height = 150;
  const left = 44;
  const top = 6;
  const rowH = 30;
  const end = Math.max(...levels.map((l) => l[1]));
  const x = (m) => left + (m / end) * (W - left - 4);
  const rowY = (lvl) => top + STAGE.findIndex((s) => s.key === lvl) * rowH;
  const rects = levels
    .map(([s, e, lvl]) => {
      const st = STAGE.find((x2) => x2.key === lvl);
      return `<rect x="${f1(x(s))}" y="${rowY(lvl) + 4}" width="${f1(Math.max(1, x(e) - x(s)))}" height="${rowH - 8}" rx="2" fill="${st.color}"/>`;
    })
    .join('');
  const labels = STAGE.map((s) => `<text x="0" y="${rowY(s.key) + rowH / 2 + 4}" class="axis" text-anchor="start">${s.label}</text>`).join('');
  const hours = [];
  const first = Math.ceil(bedMin / 60) * 60;
  for (let t = first; t < bedMin + end; t += 120) {
    hours.push(`<text x="${f1(x(t - bedMin))}" y="${height - 4}" class="axis" text-anchor="middle">${clock(t)}</text>`);
  }
  return `<svg class="chart" viewBox="0 0 ${W} ${height}" role="img" aria-label="Schlafphasen">${labels}${rects}${hours.join('')}</svg>`;
}

/** Tagespuls mit Zonenfarben. series: [[minuteOfDay, bpm], …] */
export function hrCurve(series, zones, colors) {
  const height = 150;
  const top = 8;
  const bottom = height - 18;
  const vals = series.map((p) => p[1]);
  const lo = Math.min(...vals) - 6;
  const hi = Math.max(...vals, zones[0].lo) + 8;
  const x = (m) => (m / 1440) * W;
  const y = (v) => bottom - ((v - lo) / (hi - lo)) * (bottom - top);
  const color = (v) => {
    for (let z = 4; z >= 0; z--) if (v >= zones[z].lo) return colors[z];
    return 'var(--muted)';
  };
  const segs = [];
  for (let k = 1; k < series.length; k++) {
    const [m0, v0] = series[k - 1];
    const [m1, v1] = series[k];
    if (m1 - m0 > 30) continue;
    segs.push(`<line x1="${f1(x(m0))}" y1="${f1(y(v0))}" x2="${f1(x(m1))}" y2="${f1(y(v1))}" stroke="${color(Math.max(v0, v1))}" stroke-width="2" stroke-linecap="round"/>`);
  }
  const grid = [zones[0].lo, zones[2].lo, zones[4].lo]
    .filter((v) => v < hi)
    .map((v) => `<line x1="0" x2="${W}" y1="${f1(y(v))}" y2="${f1(y(v))}" stroke="var(--grid)" stroke-dasharray="2 4"/><text x="${W - 2}" y="${f1(y(v) - 3)}" class="axis" text-anchor="end">${v}</text>`)
    .join('');
  const hours = [0, 6, 12, 18, 24].map((h) => `<text x="${f1(Math.min(W - 10, Math.max(10, x(h * 60))))}" y="${height - 4}" class="axis" text-anchor="middle">${h}:00</text>`).join('');
  return `<svg class="chart" viewBox="0 0 ${W} ${height}" role="img" aria-label="Puls im Tagesverlauf">${grid}${segs.join('')}${hours}</svg>`;
}

/** Einschlaf-/Aufwachzeiten als Balken je Nacht. nights: [{bed, wake, label}] Minuten relativ zu Mitternacht. */
export function sleepWindows(nights, clock) {
  const height = 150;
  const top = 8;
  const bottom = height - 18;
  const valid = nights.filter((n) => n.bed != null);
  if (!valid.length) return '<p class="muted small">Noch keine Daten.</p>';
  const lo = Math.floor((Math.min(...valid.map((n) => n.bed)) - 30) / 60) * 60;
  const hi = Math.ceil((Math.max(...valid.map((n) => n.wake)) + 30) / 60) * 60;
  const step = (W - 40) / nights.length;
  const bw = step * 0.55;
  const x = (i) => 40 + step * i + step / 2;
  const y = (m) => top + ((m - lo) / (hi - lo)) * (bottom - top);
  const rects = nights
    .map((n, i) => (n.bed == null ? '' : `<rect x="${f1(x(i) - bw / 2)}" y="${f1(y(n.bed))}" width="${f1(bw)}" height="${f1(y(n.wake) - y(n.bed))}" rx="3" fill="var(--sleep)" fill-opacity=".85"/>`))
    .join('');
  const ticks = [];
  for (let t = lo; t <= hi; t += 120) ticks.push(`<text x="0" y="${f1(y(t) + 4)}" class="axis" text-anchor="start">${clock(t)}</text><line x1="36" x2="${W}" y1="${f1(y(t))}" y2="${f1(y(t))}" stroke="var(--grid)" stroke-dasharray="2 4"/>`);
  const labels = nights.map((n, i) => (i % 2 === 0 ? `<text x="${f1(x(i))}" y="${height - 4}" class="axis" text-anchor="middle">${esc(n.label)}</text>` : '')).join('');
  return `<svg class="chart" viewBox="0 0 ${W} ${height}" role="img" aria-label="Schlafenszeiten">${ticks.join('')}${rects}${labels}</svg>`;
}
