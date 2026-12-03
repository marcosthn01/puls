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

// ------------------------------------------------------------------ Lange Zeiträume: Wochen- und Monatsmittel

/** Montag der Woche (JJJJ-MM-TT) – Wochen beginnen wie im Kalender am Montag. */
export function weekStart(iso) {
  const t = new Date(`${iso}T12:00:00Z`);
  t.setUTCDate(t.getUTCDate() - ((t.getUTCDay() + 6) % 7));
  return t.toISOString().slice(0, 10);
}

/**
 * Zeitraum → Bündelung: bis 3 Monate jeder Tag, 6 Monate und 1 Jahr Wochenmittel, „Alles“ ab 400 Tagen Monatsmittel.
 * Gibt es höchstens 90 Tage (``n``), bleibt es bei einzelnen Tagen – ein paar Wochenpunkte sagen weniger.
 */
export function rangeBucket(range, n) {
  if ((range && range <= 90) || n <= 90) return null;
  return !range && n > 400 ? 'month' : 'week';
}

/**
 * Tage zu Wochen- bzw. Monatsmitteln (``by``: 'week' | 'month'). ``fields``: { Name: (Tag) → Zahl|null }.
 * Ergebnis je Bündel: { key, from, to, n, last (letzter Tag), values: { Name: Mittel|null } } – Lücken zählen nicht mit.
 */
export function bucketMeans(rows, by, fields) {
  const out = [];
  let cur = null;
  for (const r of rows || []) {
    if (!r?.date) continue;
    const key = by === 'month' ? r.date.slice(0, 7) : weekStart(r.date);
    if (!cur || cur.key !== key) {
      cur = { key, from: r.date, to: r.date, n: 0, last: r, sums: {}, counts: {} };
      out.push(cur);
    }
    cur.to = r.date;
    cur.last = r;
    cur.n++;
    for (const [name, get] of Object.entries(fields)) {
      const v = get(r);
      if (typeof v === 'number' && Number.isFinite(v)) {
        cur.sums[name] = (cur.sums[name] || 0) + v;
        cur.counts[name] = (cur.counts[name] || 0) + 1;
      }
    }
  }
  return out.map(({ sums, counts, ...b }) => ({ ...b, values: Object.fromEntries(Object.keys(fields).map((k) => [k, counts[k] ? sums[k] / counts[k] : null])) }));
}

// ------------------------------------------------------------------ Achsen: Gitterlinien mit Werten, Wert am letzten Punkt

/** 2–3 runde Gitterwerte zwischen ``lo`` und ``hi`` (Raster 1-2-4-5, ab 10 auch 25). */
export function niceTicks(lo, hi) {
  if (!Number.isFinite(lo) || !Number.isFinite(hi) || hi <= lo) return [];
  const range = hi - lo;
  const base = 10 ** Math.floor(Math.log10(range / 10));
  for (const mag of [base, base * 10, base * 100]) {
    for (const k of [1, 2, 2.5, 4, 5]) {
      if (k === 2.5 && mag < 10) continue;
      const step = k * mag;
      const out = [];
      // nicht direkt an den Rand (die Schrift läge sonst auf der Achse oder über dem Diagramm)
      for (let v = Math.ceil(lo / step) * step; v <= hi; v += step) if (v > lo + range * 0.04 && v < hi - range * 0.02) out.push(Math.round(v * 1000) / 1000);
      if (out.length >= 2 && out.length <= 3) return out;
    }
  }
  return [lo + range / 3, lo + (2 * range) / 3].map((v) => Math.round(v));
}

const deNum = (v) => {
  if (!Number.isFinite(v)) return '';
  const r = Math.abs(v) >= 10 || Number.isInteger(v) ? Math.round(v) : Math.round(v * 10) / 10;
  return String(r).replace('.', ',');
};

/** Gestrichelte Gitterlinien mit Wert links darüber; die Einheit steht nur an der obersten.
 *  ``lines`` kommt unter die Daten, ``labels`` darüber (mit Rand in Kartenfarbe, damit Säulen sie nicht verdecken). */
function gridLines(ticks, y, unit, fmt = deNum, x0 = 0) {
  const top = Math.max(...ticks);
  return {
    lines: ticks.map((v) => `<line class="gl" x1="${x0}" x2="${W}" y1="${f1(y(v))}" y2="${f1(y(v))}" stroke="var(--grid)" stroke-dasharray="2 4"/>`).join(''),
    labels: ticks.map((v) => `<text x="${x0 + 2}" y="${f1(y(v) - 3)}" class="axis gv" text-anchor="start">${esc(fmt(v))}${unit && v === top ? ` ${esc(unit)}` : ''}</text>`).join(''),
  };
}

/** Wert am letzten Punkt einer Linie: kleiner Punkt und die Zahl rechts daneben. */
function endLabel(px, py, text, color) {
  if (!text) return '';
  return `<circle class="endpt" cx="${f1(px)}" cy="${f1(py)}" r="3.2" fill="${color}" stroke="var(--card)" stroke-width="1.5"/><text class="endval" x="${f1(px + 6)}" y="${f1(py + 4)}" text-anchor="start">${esc(text)}</text>`;
}

/** Säulen. values: [{v, color, opacity}], refs: [{v, color, dash, label}], line: Linie darüber (z. B. 7-Tage-Schnitt).
 *  Gitterlinien mit Werten (bei refs ohne Beschriftung: deren Wert) und der letzte Wert über der letzten Säule.
 *  Die Werte stehen links in einem eigenen Rand, damit keine Säule sie verdeckt; die Einheit steht oben links. */
export function bars({ values, labels = [], height = 130, max = null, min = 0, refs = [], every = 1, unit = '', line = null, fmt = null, last = true }) {
  const top = unit ? 16 : 14;
  const bottom = height - 18;
  const n = values.length || 1;
  const nums = values.map((x) => x.v).filter((v) => v != null);
  const hi = max ?? Math.max(1, ...nums, ...refs.map((r) => r.v), ...(line || []).filter((v) => v != null)) * 1.12;
  const show = fmt || ((v) => (hi > 25 ? String(Math.round(v)) : deNum(Math.round(v * 10) / 10)));
  const y = (v) => bottom - ((Math.max(min, v) - min) / (hi - min || 1)) * (bottom - top);
  // Bezugslinien (z. B. Recovery 34/67) sind zugleich das Gitter – ohne eigene Beschriftung mit ihrem Wert
  const ticks = refs.length ? [] : niceTicks(min, hi);
  const left = [...ticks.map(show), ...refs.filter((r) => !r.label).map((r) => show(r.v))];
  // Rand links nach der längsten Zahl (ca. 6 Einheiten je Zeichen)
  const gut = left.length ? Math.min(40, 6 + Math.max(...left.map((t) => String(t).length)) * 6) : 0;
  const step = (W - gut) / n;
  const bw = Math.max(2, step * 0.62);
  const x = (i) => gut + step * i + step / 2;
  const rects = values
    .map((b, i) =>
      b.v == null
        ? ''
        : `<rect class="bar" style="--i:${i}" x="${f1(x(i) - bw / 2)}" y="${f1(y(b.v))}" width="${f1(bw)}" height="${f1(Math.max(1.5, bottom - y(b.v)))}" rx="${f1(Math.min(3, bw / 2))}" fill="${b.color}"${b.opacity != null ? ` fill-opacity="${b.opacity}"` : ''}/>`,
    )
    .join('');
  const refLines = refs.map((r) => `<line x1="0" x2="${W}" y1="${f1(y(r.v))}" y2="${f1(y(r.v))}" stroke="${r.color}" stroke-width="1" ${r.dash ? 'stroke-dasharray="4 4"' : ''}/>`).join('');
  const refLabels = refs
    .map((r) => `<text x="${r.label ? W - 2 : 2}" y="${f1(y(r.v) - 3)}" text-anchor="${r.label ? 'end' : 'start'}" class="axis gv"${r.label ? ` fill="${r.color}"` : ''}>${esc(r.label || show(r.v))}</text>`)
    .join('');
  const grid = ticks.length ? gridLines(ticks, y, '', show) : { lines: '', labels: '' };
  let path = '';
  if (line) {
    const pts = line.map((v, i) => (v == null ? null : `${f1(x(i))},${f1(y(v))}`));
    path = `<polyline class="draw" pathLength="1" points="${pts.filter(Boolean).join(' ')}" fill="none" stroke="var(--text)" stroke-opacity=".8" stroke-width="1.6" stroke-linejoin="round"/>`;
  }
  // Wert der letzten Säule (heute bzw. die neueste Woche)
  let lastVal = '';
  const li = last ? values.map((b) => b.v).findLastIndex((v) => v != null) : -1;
  if (li >= 0) {
    const lx = x(li);
    const anchor = lx > W - 12 ? 'end' : 'middle';
    lastVal = `<text class="endval" x="${f1(anchor === 'end' ? W : lx)}" y="${f1(Math.max(10, y(values[li].v) - 4))}" text-anchor="${anchor}">${esc(show(values[li].v))}</text>`;
  }
  return `<svg class="chart" viewBox="0 0 ${W} ${height}" preserveAspectRatio="xMidYMid meet" role="img">
    ${grid.lines}${refLines}${rects}${path}${grid.labels}${refLabels}${lastVal}${axisLabels(labels, x, height - 4, every)}
    ${unit ? `<text x="2" y="9" class="axis" text-anchor="start">${esc(unit)}</text>` : ''}
  </svg>`;
}

/** Linien mit optionalem Normalbereich (band: {lo: [], hi: []}). Gitterlinien mit Werten, Wert am letzten Punkt
 *  der Hauptlinie (``endIdx`` wählt eine andere Serie, ``fmt`` formatiert ihn, ``end: false`` schaltet ihn ab). */
export function lines({ series, labels = [], height = 140, band = null, every = 1, unit = '', minPad = 0.08, dots = false, fixed = null, end = true, endIdx = null, fmt = null }) {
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
  const right = end ? 30 : 6; // Platz für den Wert am letzten Punkt
  const x = (i) => (n === 1 ? W / 2 : 6 + (i / (n - 1)) * (W - 6 - right));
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
  const show = fmt || ((v) => (hi - lo > 8 ? String(Math.round(v)) : deNum(Math.round(v * 10) / 10)));
  const grid = gridLines(niceTicks(lo, hi), y, unit, show);
  let endMark = '';
  const es = endIdx != null ? series[endIdx] : main;
  if (end && es) {
    const k = es.values.findLastIndex((v) => v != null);
    if (k >= 0) endMark = endLabel(x(k), y(es.values[k]), show(es.values[k]), es.color);
  }
  return `<svg class="chart" viewBox="0 0 ${W} ${height}" preserveAspectRatio="xMidYMid meet" role="img">
    ${grid.lines}${bandPath}${area}${paths}${pulse}${grid.labels}${endMark}${axisLabels(labels, x, height - 4, every)}
  </svg>`;
}

const STAGE = [
  { key: 3, label: 'Wach', color: 'var(--awake)' },
  { key: 2, label: 'REM', color: 'var(--rem)' },
  { key: 1, label: 'Leicht', color: 'var(--light)' },
  { key: 0, label: 'Tief', color: 'var(--deep)' },
];

/** Schlafphasen als Stufenlinie: dünne Linie für die Wechsel, darauf je Phase ein Farbsegment.
 *  levels: [[startMin, endMin, level], …] ab Einschlafen. */
export function hypnogram(levels, bedMin, clock) {
  const height = 150;
  const left = 44;
  const top = 8;
  const rowH = 30;
  const valid = levels.filter((l) => Array.isArray(l) && l[1] > l[0] && STAGE.some((s) => s.key === l[2])).sort((a, b) => a[0] - b[0]);
  if (!valid.length) return '<p class="muted small">Keine Schlafphasen.</p>';
  const end = Math.max(...valid.map((l) => l[1]));
  const x = (m) => left + (m / end) * (W - left - 4);
  const rowY = (lvl) => top + STAGE.findIndex((s) => s.key === lvl) * rowH + rowH / 2;
  // Stufenlinie über alle Phasen (Lücken bleiben offen)
  let d = '';
  let prev = null;
  for (const [s, e, lvl] of valid) {
    const yy = f1(rowY(lvl));
    d += prev && Math.abs(prev[1] - s) <= 1 ? `L${f1(x(s))},${yy}` : `M${f1(x(s))},${yy}`;
    d += `L${f1(x(e))},${yy}`;
    prev = [s, e];
  }
  const step = `<path class="hstep" d="${d}" fill="none" stroke="var(--muted)" stroke-opacity=".55" stroke-width="1.4" stroke-linejoin="round"/>`;
  const segs = valid
    .map(([s, e, lvl]) => {
      const st = STAGE.find((x2) => x2.key === lvl);
      const w = Math.max(1.5, x(e) - x(s));
      return `<rect x="${f1(x(s))}" y="${f1(rowY(lvl) - 4)}" width="${f1(w)}" height="8" rx="${f1(Math.min(4, w / 2))}" fill="${st.color}"/>`;
    })
    .join('');
  const rows = STAGE.map((s) => `<line x1="${left}" x2="${W}" y1="${f1(rowY(s.key))}" y2="${f1(rowY(s.key))}" stroke="var(--grid)" stroke-opacity=".6"/><text x="0" y="${f1(rowY(s.key) + 4)}" class="axis" text-anchor="start">${s.label}</text>`).join('');
  const hours = [];
  const first = Math.ceil(bedMin / 60) * 60;
  for (let t = first; t < bedMin + end; t += 120) {
    hours.push(`<line x1="${f1(x(t - bedMin))}" x2="${f1(x(t - bedMin))}" y1="${top}" y2="${top + 4 * rowH}" stroke="var(--grid)" stroke-dasharray="2 4"/><text x="${f1(x(t - bedMin))}" y="${height - 4}" class="axis" text-anchor="middle">${clock(t)}</text>`);
  }
  return `<svg class="chart hypno" viewBox="0 0 ${W} ${height}" role="img" aria-label="Schlafphasen">${rows}${hours.join('')}${step}${segs}</svg>`;
}

/**
 * Puls und HRV in der Nacht (5-Min.-Werte ab dem Einschlafen, null = Lücke) – gleiche Zeitachse wie das Hypnogramm
 * (links 44 px Rand, ``end`` = Länge der Nacht in Min.), damit beide Karten untereinander passen. Puls mit Achse links,
 * HRV mit eigener Skala (Werte im Tooltip). Der Tiefpunkt (``low``: { min, bpm }) ist markiert.
 */
export function nightCurve({ hr = [], hrv = [], bed, end, low = null, step = 5 }, clock) {
  const height = 150;
  const left = 44;
  const top = 14;
  const bottom = height - 18;
  const n = Math.max(hr.length, hrv.length);
  // Achse = Länge der Nacht wie im Hypnogramm; Werte danach (Kurve länger als die Phasen) fallen weg statt am Rand zu kleben
  const span = end > 0 ? end : Math.max(n * step, 1);
  const x = (m) => left + (Math.min(span, Math.max(0, m)) / span) * (W - left - 4);
  const at = (k) => k * step + step / 2; // Mitte des 5-Min.-Fensters
  const ok = (v) => Number.isFinite(v);
  const inside = (k) => at(k) <= span;
  hr = hr.map((v, k) => (ok(v) && inside(k) ? v : null));
  hrv = hrv.map((v, k) => (ok(v) && inside(k) ? v : null));
  const scale = (vals, pad) => {
    const lo = Math.min(...vals) - pad;
    const hi = Math.max(...vals) + pad;
    return { lo, hi, y: (v) => bottom - ((v - lo) / (hi - lo || 1)) * (bottom - top) };
  };
  const hrs = hr.filter(ok);
  const hvs = hrv.filter(ok);
  if (hrs.length < 2 && hvs.length < 2) return '';
  const H = hrs.length >= 2 ? scale(hrs, 4) : null;
  const V = hvs.length >= 2 ? scale(hvs, 6) : null;
  const path = (vals, y) => {
    let d = '';
    let pen = false;
    vals.forEach((v, k) => {
      if (!ok(v)) {
        pen = false;
        return;
      }
      d += `${pen ? 'L' : 'M'}${f1(x(at(k)))},${f1(y(v))}`;
      pen = true;
    });
    return d;
  };
  const hours = [];
  if (Number.isFinite(bed)) {
    for (let t = Math.ceil(bed / 60) * 60; t < bed + span; t += 120) {
      hours.push(`<line x1="${f1(x(t - bed))}" x2="${f1(x(t - bed))}" y1="${top}" y2="${bottom}" stroke="var(--grid)" stroke-dasharray="2 4"/><text x="${f1(x(t - bed))}" y="${height - 4}" class="axis" text-anchor="middle">${clock(t)}</text>`);
    }
  }
  const ticks = H ? niceTicks(H.lo, H.hi) : [];
  const grid = ticks
    .map((v) => `<line x1="${left}" x2="${W}" y1="${f1(H.y(v))}" y2="${f1(H.y(v))}" stroke="var(--grid)" stroke-opacity=".6"/><text x="0" y="${f1(H.y(v) + 4)}" class="axis" text-anchor="start">${esc(deNum(v))}${v === Math.max(...ticks) ? ' bpm' : ''}</text>`)
    .join('');
  const hvLine = V ? `<path d="${path(hrv, V.y)}" fill="none" stroke="var(--c-sleep)" stroke-width="1.5" stroke-opacity=".9" stroke-linecap="round" stroke-linejoin="round"/>` : '';
  const hrLine = H ? `<path class="draw" pathLength="1" d="${path(hr, H.y)}" fill="none" stroke="var(--c-hr)" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>` : '';
  let mark = '';
  if (H && low && ok(low.min) && ok(low.bpm)) {
    const px = x(low.min);
    const py = H.y(low.bpm);
    const label = `Tief ${Math.round(low.bpm)}${Number.isFinite(bed) ? ` · ${clock(bed + low.min)}` : ''}`;
    const anchor = px > W - 70 ? 'end' : px < left + 40 ? 'start' : 'middle';
    mark = `<line x1="${f1(px)}" x2="${f1(px)}" y1="${f1(py)}" y2="${bottom}" stroke="var(--green)" stroke-opacity=".6" stroke-dasharray="2 3"/><circle class="nc-low" cx="${f1(px)}" cy="${f1(py)}" r="4" fill="var(--green)" stroke="var(--card)" stroke-width="1.5"/><text x="${f1(px)}" y="${f1(Math.min(bottom - 4, py + 16))}" class="axis endval" text-anchor="${anchor}" stroke="var(--halo, var(--card))" stroke-width="3" stroke-linejoin="round" paint-order="stroke">${esc(label)}</text>`;
  }
  // Tooltip: Uhrzeit, Puls und HRV je 5-Min.-Fenster
  const pts = [];
  for (let k = 0; k < n; k++) {
    const h = hr[k];
    const v = hrv[k];
    if (!ok(h) && !ok(v)) continue;
    const py = H && ok(h) ? H.y(h) : V && ok(v) ? V.y(v) : bottom;
    pts.push(`${f1(x(at(k)))}:${f1(py)}:${Math.round((bed || 0) + at(k))}:${ok(h) ? Math.round(h) : -1}:${ok(v) ? Math.round(v) : -1}`);
  }
  return `<div class="tipwrap"><svg class="chart nightc" viewBox="0 0 ${W} ${height}" role="img" aria-label="Puls und HRV in der Nacht" data-tip="night" data-pts="${pts.join('|')}">${grid}${hours.join('')}${hvLine}${hrLine}${mark}
    <g class="tipcur" visibility="hidden"><line x1="0" x2="0" y1="${top}" y2="${bottom}" stroke="var(--text)" stroke-opacity=".5" stroke-width="1"/><circle r="3.5" cx="0" cy="0" fill="var(--text)" stroke="var(--card)" stroke-width="1.5"/></g></svg><div class="tip" hidden></div></div>`;
}

/** Zone eines Pulswerts (0–4) oder −1 unter Zone 1. */
const zoneOfHr = (v, zones) => {
  for (let z = zones.length - 1; z >= 0; z--) if (v >= zones[z].lo) return z;
  return -1;
};

/** Welche Pulszonen in der Kurve vorkommen (für die Legende): Indizes 0–4. */
export function zonesIn(series, zones) {
  const seen = new Set();
  for (const [, v] of series || []) {
    const z = zoneOfHr(v, zones);
    if (z >= 0) seen.add(z);
  }
  return [...seen].sort((a, b) => a - b);
}

/**
 * Tagespuls, abschnittsweise in Zonenfarben. series: [[minuteOfDay, bpm], …].
 * ``acts``: Trainings als hinterlegte Bänder mit Symbol [{ from, to, label, icon }] (Minuten ab Mitternacht).
 * Antippen oder (nach kurzem Halten) Ziehen zeigt Uhrzeit, Puls, Zone und Training (siehe wireTips).
 */
export function hrCurve(series, zones, colors, { acts = [] } = {}) {
  const height = 160;
  const top = 22; // oben Platz für die Trainings-Symbole
  const bottom = height - 18;
  const vals = series.map((p) => p[1]);
  const lo = Math.min(...vals) - 6;
  const hi = Math.max(...vals, zones[0].lo) + 8;
  const x = (m) => (m / 1440) * W;
  const y = (v) => bottom - ((v - lo) / (hi - lo)) * (bottom - top);
  const color = (v) => {
    const z = zoneOfHr(v, zones);
    return z >= 0 ? colors[z] : 'var(--muted)';
  };
  // Zusammenhängende Abschnitte gleicher Farbe als eine Linie (weniger Elemente, weichere Kurve)
  const runs = [];
  let cur = null;
  for (let k = 1; k < series.length; k++) {
    const [m0, v0] = series[k - 1];
    const [m1, v1] = series[k];
    if (m1 - m0 > 30) {
      cur = null;
      continue;
    }
    const c = color(Math.max(v0, v1));
    if (!cur || cur.c !== c) {
      cur = { c, pts: [[m0, v0]] };
      runs.push(cur);
    }
    cur.pts.push([m1, v1]);
  }
  // unter Zone 1 gedämpft, damit Z1 (ebenfalls grau) sich abhebt
  const segs = runs.map((r) => `<polyline points="${r.pts.map(([m, v]) => `${f1(x(m))},${f1(y(v))}`).join(' ')}" fill="none" stroke="${r.c}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"${r.c === 'var(--muted)' ? ' stroke-opacity=".5"' : ''}/>`).join('');
  const bands = acts
    .filter((a) => Number.isFinite(a.from) && Number.isFinite(a.to) && a.to > a.from)
    .map((a) => {
      const x0 = x(Math.max(0, a.from));
      const x1 = x(Math.min(1440, a.to));
      const cx = (x0 + x1) / 2;
      const icon = a.icon ? String(a.icon).replace('<svg ', `<svg x="${f1(cx - 7)}" y="3" width="14" height="14" class="actic" `) : '';
      return `<rect class="actband" x="${f1(x0)}" y="${top - 4}" width="${f1(Math.max(2, x1 - x0))}" height="${f1(bottom - top + 4)}" rx="3" fill="var(--strain)" fill-opacity=".14"/>${icon}`;
    })
    .join('');
  // Gitter: 2–3 runde Pulswerte links, Zonen-Grenzen (Z1, Z3, Z5) rechts beschriftet
  const zl = [zones[0], zones[2], zones[4]].filter((z) => z.lo < hi && z.lo > lo);
  // runde Werte, die fast auf einer Zonen-Grenze liegen, weglassen (sonst stehen zwei Zahlen übereinander)
  const ticks = niceTicks(lo, hi).filter((v) => zl.every((z) => Math.abs(y(v) - y(z.lo)) > 12));
  const grid = ticks.length ? gridLines(ticks, y, 'bpm') : { lines: '', labels: '' };
  const zoneLines = zl
    .map((z) => `<line x1="0" x2="${W}" y1="${f1(y(z.lo))}" y2="${f1(y(z.lo))}" stroke="var(--grid)" stroke-opacity=".7"/><text x="${W - 2}" y="${f1(y(z.lo) - 3)}" class="axis gv" text-anchor="end">Z${z.zone} ${z.lo}</text>`)
    .join('');
  const hours = [0, 6, 12, 18, 24].map((h) => `<text x="${f1(Math.min(W - 10, Math.max(10, x(h * 60))))}" y="${height - 4}" class="axis" text-anchor="middle">${h}:00</text>`).join('');
  // Daten für den Tooltip: höchstens ~300 Punkte (x, y in Diagramm-Einheiten, Minute, Puls)
  const every = Math.max(1, Math.ceil(series.length / 300));
  const pts = series.filter((_, k) => k % every === 0 || k === series.length - 1).map(([m, v]) => `${f1(x(m))}:${f1(y(v))}:${Math.round(m)}:${Math.round(v)}:${zoneOfHr(v, zones) + 1}`).join('|');
  const tipActs = acts.map((a) => ({ f: Math.round(a.from), t: Math.round(a.to), l: String(a.label || '') }));
  return `<div class="tipwrap"><svg class="chart hrc" viewBox="0 0 ${W} ${height}" role="img" aria-label="Puls im Tagesverlauf" data-tip="hr" data-pts="${pts}" data-acts="${esc(JSON.stringify(tipActs))}">${bands}${grid.lines}${zoneLines}${segs}${grid.labels}${hours}
    <g class="tipcur" visibility="hidden"><line x1="0" x2="0" y1="${top - 4}" y2="${bottom}" stroke="var(--text)" stroke-opacity=".5" stroke-width="1"/><circle r="3.5" cx="0" cy="0" fill="var(--text)" stroke="var(--card)" stroke-width="1.5"/></g></svg><div class="tip" hidden></div></div>`;
}

/**
 * Pulskurve einer Einheit in Zonenfarben (aus den 10-Min.-Werten des Tages): Zonen als zarte Bänder mit Grenze rechts,
 * Beginn und Ende als gestrichelte Linien mit Uhrzeit. curve: { from, to, pts: [[Minute, bpm]] } (engine.actCurve).
 * Antippen oder (nach kurzem Halten) Ziehen zeigt Uhrzeit, Puls und Zone (wie hrCurve).
 */
export function actHrCurve(curve, zones, colors, { label = '' } = {}) {
  const height = 150;
  const top = 8;
  const bottom = height - 18;
  const { from, to } = curve;
  const pts = (curve.pts || []).filter((p) => Number.isFinite(p[0]) && Number.isFinite(p[1]));
  if (pts.length < 2) return '';
  const m0 = Math.min(from, pts[0][0]);
  const m1 = Math.max(to, pts[pts.length - 1][0]);
  const vals = pts.map((p) => p[1]);
  const lo = Math.min(...vals) - 6;
  const hi = Math.max(...vals, zones[0].lo) + 8;
  const x = (m) => 6 + ((m - m0) / (m1 - m0 || 1)) * (W - 12);
  const y = (v) => bottom - ((Math.min(hi, Math.max(lo, v)) - lo) / (hi - lo)) * (bottom - top);
  const color = (v) => {
    const z = zoneOfHr(v, zones);
    return z >= 0 ? colors[z] : 'var(--muted)';
  };
  // Zonen als Bänder (nur der sichtbare Teil), Grenzen rechts beschriftet – zu nahe Beschriftungen fallen weg
  const bands = zones
    .map((z, k) => {
      const y0 = y(Math.min(hi, z.hi));
      const y1 = y(Math.max(lo, z.lo));
      return z.hi <= lo || z.lo >= hi || y1 - y0 < 1 ? '' : `<rect x="0" y="${f1(y0)}" width="${W}" height="${f1(y1 - y0)}" fill="${colors[k]}" fill-opacity=".07"/>`;
    })
    .join('');
  // Beschriftung über der Linie, ganz oben darunter (sonst ragt sie bei großer Achsenschrift aus dem Bild)
  let lastY = Infinity;
  let zoneLabels = '';
  const zoneLines = zones
    .filter((z) => z.lo > lo && z.lo < hi)
    .map((z) => {
      const yy = y(z.lo);
      const ly = yy - 17 < 0 ? yy + 13 : yy - 3;
      // über der Kurve, mit Rand in Kartenfarbe – bleibt lesbar, wenn die Kurve durchläuft
      if (lastY - ly >= 14) {
        zoneLabels += `<text x="${W - 2}" y="${f1(ly)}" class="axis gv" text-anchor="end" stroke="var(--halo, var(--card))" stroke-width="3" stroke-linejoin="round" paint-order="stroke">Z${z.zone} ${z.lo}</text>`;
        lastY = ly;
      }
      return `<line x1="0" x2="${W}" y1="${f1(yy)}" y2="${f1(yy)}" stroke="var(--grid)" stroke-opacity=".7"/>`;
    })
    .join('');
  // Abschnitte gleicher Farbe als eine Linie, darauf die Messpunkte
  const runs = [];
  let cur = null;
  for (let k = 1; k < pts.length; k++) {
    const [a0, v0] = pts[k - 1];
    const [a1, v1] = pts[k];
    if (a1 - a0 > 30) {
      cur = null;
      continue;
    }
    const c = color(Math.max(v0, v1));
    if (!cur || cur.c !== c) {
      cur = { c, pts: [[a0, v0]] };
      runs.push(cur);
    }
    cur.pts.push([a1, v1]);
  }
  const segs = runs.map((r) => `<polyline points="${r.pts.map(([m, v]) => `${f1(x(m))},${f1(y(v))}`).join(' ')}" fill="none" stroke="${r.c}" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"${r.c === 'var(--muted)' ? ' stroke-opacity=".55"' : ''}/>`).join('');
  const dots = pts.map(([m, v]) => `<circle cx="${f1(x(m))}" cy="${f1(y(v))}" r="3" fill="${color(v)}" stroke="var(--card)" stroke-width="1.2"/>`).join('');
  // Beginn und Ende der Einheit
  const clock = (m) => clockOf(Math.round(m)); // erst runden: 17:59,6 → 18:00, nicht 17:00
  const mark = (m, anchor) => `<line x1="${f1(x(m))}" x2="${f1(x(m))}" y1="${top}" y2="${bottom}" stroke="var(--strain)" stroke-opacity=".6" stroke-dasharray="3 3"/><text x="${f1(anchor === 'end' ? Math.min(W, x(m) + 2) : Math.max(0, x(m) - 2))}" y="${height - 4}" class="axis" text-anchor="${anchor}">${clock(m)}</text>`;
  const ticks = niceTicks(lo, hi).filter((v) => zones.every((z) => z.lo <= lo || z.lo >= hi || Math.abs(y(v) - y(z.lo)) > 12));
  const grid = ticks.length ? gridLines(ticks, y, 'bpm') : { lines: '', labels: '' };
  const every = Math.max(1, Math.ceil(pts.length / 300));
  const tipPts = pts.filter((_, k) => k % every === 0 || k === pts.length - 1).map(([m, v]) => `${f1(x(m))}:${f1(y(v))}:${Math.round(m)}:${Math.round(v)}:${zoneOfHr(v, zones) + 1}`).join('|');
  const tipActs = [{ f: Math.round(from), t: Math.round(to), l: String(label || '') }];
  return `<div class="tipwrap"><svg class="chart hrc axc" viewBox="0 0 ${W} ${height}" role="img" aria-label="Puls während der Einheit" data-tip="hr" data-pts="${tipPts}" data-acts="${esc(JSON.stringify(tipActs))}">${bands}${grid.lines}${zoneLines}${mark(from, 'start')}${mark(to, 'end')}${segs}${dots}${zoneLabels}${grid.labels}
    <g class="tipcur" visibility="hidden"><line x1="0" x2="0" y1="${top}" y2="${bottom}" stroke="var(--text)" stroke-opacity=".5" stroke-width="1"/><circle r="3.5" cx="0" cy="0" fill="var(--text)" stroke="var(--card)" stroke-width="1.5"/></g></svg><div class="tip" hidden></div></div>`;
}

// ------------------------------------------------------------------ Tooltip: antippen oder halten und ziehen

const TIP_HOLD = 220; // so lange halten, bis Ziehen den Tooltip bewegt (vorher bleibt es ein Wischen)
const TIP_MOVE = 8; // mehr Bewegung vor dem Halten = Wischen/Scrollen, kein Tooltip
const tip = { el: null, timer: 0, start: null, scrub: false, until: 0, roots: new WeakSet(), cache: new WeakMap() };

/** Läuft gerade (oder eben noch) ein Ziehen im Diagramm? Dann kein Tag-Wechsel per Wischen. */
export const tipBusy = () => tip.scrub || Date.now() < tip.until;

const clockOf = (min) => {
  const m = ((Math.round(min) % 1440) + 1440) % 1440;
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
};

function tipData(svg) {
  let d = tip.cache.get(svg);
  if (!d) {
    const pts = String(svg.dataset.pts || '')
      .split('|')
      .filter(Boolean)
      .map((s) => s.split(':').map(Number));
    let acts = [];
    try {
      acts = JSON.parse(svg.dataset.acts || '[]');
    } catch {
      acts = [];
    }
    d = { pts, acts };
    tip.cache.set(svg, d);
  }
  return d;
}

function showTip(svg, clientX) {
  const { pts, acts } = tipData(svg);
  if (!pts.length) return;
  const r = svg.getBoundingClientRect();
  if (!r.width) return;
  const vx = ((clientX - r.left) / r.width) * W;
  // nächster Punkt (Punkte sind nach Zeit sortiert)
  let a = 0;
  let b = pts.length - 1;
  while (b - a > 1) {
    const mid = (a + b) >> 1;
    if (pts[mid][0] < vx) a = mid;
    else b = mid;
  }
  const p = Math.abs(pts[a][0] - vx) <= Math.abs(pts[b][0] - vx) ? pts[a] : pts[b];
  const [px, py, min, bpm, zone] = p;
  const cur = svg.querySelector('.tipcur');
  if (cur) {
    cur.setAttribute('visibility', 'visible');
    cur.querySelector('line')?.setAttribute('x1', px);
    cur.querySelector('line')?.setAttribute('x2', px);
    cur.querySelector('circle')?.setAttribute('cx', px);
    cur.querySelector('circle')?.setAttribute('cy', py);
  }
  const box = svg.parentElement?.querySelector('.tip');
  if (!box) return;
  const act = acts.find((x) => min >= x.f && min <= x.t);
  // Nachtkurve: der 5. Wert ist die HRV (−1 = keine Messung)
  if (svg.dataset.tip === 'night') box.innerHTML = `<b>${esc(clockOf(min))}</b>${bpm >= 0 ? ` · ${bpm} bpm` : ''}${zone >= 0 ? ` · HRV ${zone} ms` : ''}`;
  else box.innerHTML = `<b>${esc(clockOf(min))}</b> · ${bpm} bpm${zone > 0 ? ` · Zone ${zone}` : ''}${act ? `<span>${esc(act.l)}</span>` : ''}`;
  box.hidden = false;
  const w = box.offsetWidth || 120;
  const left = Math.max(0, Math.min(r.width - w, (px / W) * r.width - w / 2));
  box.style.left = `${Math.round(left)}px`;
}

function hideTips(except = null) {
  document.querySelectorAll('.tipwrap').forEach((w) => {
    if (w === except) return;
    const box = w.querySelector('.tip');
    if (box) box.hidden = true;
    w.querySelector('.tipcur')?.setAttribute('visibility', 'hidden');
  });
}

/**
 * Tooltip-Gesten einmal am Container anmelden. Tippen zeigt den Wert; erst nach kurzem Halten bewegt Ziehen
 * den Cursor (und die Seite scrollt nicht) – schnelles Wischen bleibt Tag-Wechsel bzw. Scrollen.
 */
export function wireTips(root) {
  if (!root?.addEventListener || tip.roots.has(root)) return; // je Container einmal (Seite und Blatt)
  tip.roots.add(root);
  const svgOf = (e) => e.target?.closest?.('.tipwrap svg[data-tip]');
  root.addEventListener('pointerdown', (e) => {
    const svg = svgOf(e);
    clearTimeout(tip.timer);
    if (!svg) {
      hideTips();
      return;
    }
    hideTips(svg.parentElement);
    tip.start = { x: e.clientX, y: e.clientY, svg, id: e.pointerId, moved: false };
    if (e.pointerType === 'mouse') return showTip(svg, e.clientX);
    tip.timer = setTimeout(() => {
      if (!tip.start || tip.start.moved) return;
      tip.scrub = true;
      showTip(svg, tip.start.x);
      if (navigator.vibrate) navigator.vibrate(6);
    }, TIP_HOLD);
  });
  root.addEventListener('pointermove', (e) => {
    const svg = svgOf(e);
    if (e.pointerType === 'mouse' && !tip.start) {
      if (svg) showTip(svg, e.clientX);
      return;
    }
    if (!tip.start || e.pointerId !== tip.start.id) return;
    if (tip.scrub) return showTip(tip.start.svg, e.clientX);
    if (Math.hypot(e.clientX - tip.start.x, e.clientY - tip.start.y) > TIP_MOVE) {
      tip.start.moved = true;
      clearTimeout(tip.timer);
    }
  });
  const up = (e) => {
    clearTimeout(tip.timer);
    const s = tip.start;
    tip.start = null;
    if (!s || e.pointerId !== s.id) return;
    if (tip.scrub) {
      tip.scrub = false;
      tip.until = Date.now() + 400; // das touchend danach ist kein Wischen
      return;
    }
    if (e.type === 'pointerup' && !s.moved) showTip(s.svg, e.clientX); // Tippen
  };
  root.addEventListener('pointerup', up);
  root.addEventListener('pointercancel', up);
  root.addEventListener('pointerleave', (e) => {
    if (e.pointerType === 'mouse' && svgOf(e)) hideTips();
  }, true);
}

const noScroll = (e) => {
  if (tip.scrub && e.cancelable) e.preventDefault();
};

/**
 * Beim Ziehen im Diagramm scrollt die Seite nicht mit. Der blockierende touchmove-Listener sitzt nur am
 * Diagramm selbst (nicht an der ganzen Seite), damit normales Scrollen nie auf JavaScript warten muss.
 * Nach jedem Zeichnen neuer Diagramme aufrufen.
 */
export function armTips(scope) {
  scope?.querySelectorAll?.('.tipwrap svg[data-tip]').forEach((svg) => {
    if (svg.dataset.armed) return;
    svg.dataset.armed = '1';
    svg.addEventListener('touchmove', noScroll, { passive: false });
  });
}

/** Einschlaf-/Aufwachzeiten als Balken je Nacht. nights: [{bed, wake, label}] Minuten relativ zu Mitternacht.
 *  ``every``: jede wievielte Nacht beschriftet ist (bei 1 oder 3 Monaten weniger). */
export function sleepWindows(nights, clock, { every = 2 } = {}) {
  const height = 150;
  const top = 8;
  const bottom = height - 18;
  const valid = nights.filter((n) => n.bed != null && n.wake != null);
  if (!valid.length) return '<p class="muted small">Noch keine Daten.</p>';
  const lo = Math.floor((Math.min(...valid.map((n) => n.bed)) - 30) / 60) * 60;
  const hi = Math.ceil((Math.max(...valid.map((n) => n.wake)) + 30) / 60) * 60;
  const step = (W - 40) / nights.length;
  const bw = Math.max(1.5, step * 0.55);
  const x = (i) => 40 + step * i + step / 2;
  const y = (m) => top + ((m - lo) / (hi - lo)) * (bottom - top);
  const rects = nights
    .map((n, i) => (n.bed == null || n.wake == null ? '' : `<rect x="${f1(x(i) - bw / 2)}" y="${f1(y(n.bed))}" width="${f1(bw)}" height="${f1(y(n.wake) - y(n.bed))}" rx="${f1(Math.min(3, bw / 2))}" fill="var(--sleep)" fill-opacity=".85"/>`))
    .join('');
  // 2–3 Uhrzeit-Linien (bei langen Nächten alle 3 bzw. 4 Std.)
  const span = hi - lo;
  const tick = span <= 360 ? 120 : span <= 720 ? 180 : 240;
  const ticks = [];
  for (let t = Math.ceil(lo / tick) * tick; t <= hi; t += tick) ticks.push(`<text x="0" y="${f1(y(t) + 4)}" class="axis" text-anchor="start">${clock(t)}</text><line x1="36" x2="${W}" y1="${f1(y(t))}" y2="${f1(y(t))}" stroke="var(--grid)" stroke-dasharray="2 4"/>`);
  const labels = nights.map((n, i) => (i % every === 0 ? `<text x="${f1(x(i))}" y="${height - 4}" class="axis" text-anchor="middle">${esc(n.label)}</text>` : '')).join('');
  return `<svg class="chart" viewBox="0 0 ${W} ${height}" role="img" aria-label="Schlafenszeiten">${ticks.join('')}${rects}${labels}</svg>`;
}

// ------------------------------------------------------------------ Körperwerte: 7 Nächte als Punkte im eigenen Band

/**
 * Punktreihe wie Apple Vitals: helles Band = dein Normalbereich, je Nacht ein Punkt; Ausreißer farbig
 * (rot = schlechte Richtung, gelb = außerhalb, aber nicht schlecht), heute etwas größer.
 * nights: [{ value, status, bad }], lo/hi: Band.
 */
export function dotStrip({ nights, lo, hi, height = 34 }) {
  const vals = nights.map((n) => n.value).filter((v) => v != null);
  if (!vals.length) return '';
  const has = Number.isFinite(lo) && Number.isFinite(hi) && hi > lo;
  const a = Math.min(...vals, ...(has ? [lo] : []));
  const b = Math.max(...vals, ...(has ? [hi] : []));
  const pad = Math.max((b - a || 1) * 0.18, has ? (hi - lo) * 0.45 : 0);
  const y0 = a - pad;
  const y1 = b + pad;
  const top = 4;
  const bottom = height - 4;
  const y = (v) => bottom - ((v - y0) / (y1 - y0)) * (bottom - top);
  const n = nights.length;
  const x = (k) => 12 + (k / Math.max(1, n - 1)) * (W - 24);
  const band = has ? `<rect x="0" y="${f1(y(hi))}" width="${W}" height="${f1(Math.max(2, y(lo) - y(hi)))}" rx="6" fill="var(--band)"/>` : '';
  const dots = nights
    .map((p, k) => {
      if (p.value == null) return `<circle cx="${f1(x(k))}" cy="${f1(height / 2)}" r="2" fill="var(--track)"/>`;
      const c = p.bad ? 'var(--bad)' : p.status === 'high' || p.status === 'low' ? 'var(--yellow)' : p.status === 'ok' ? 'var(--text)' : 'var(--muted)';
      return `<circle cx="${f1(x(k))}" cy="${f1(y(p.value))}" r="${k === n - 1 ? 5.2 : 3.8}" fill="${c}"${k === n - 1 ? ' stroke="var(--card)" stroke-width="2"' : ''}/>`;
    })
    .join('');
  return `<svg class="chart dotstrip" viewBox="0 0 ${W} ${height}" role="img" aria-label="Letzte ${n} Nächte">${band}${dots}</svg>`;
}
