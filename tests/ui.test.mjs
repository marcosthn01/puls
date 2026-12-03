// Tests für die Anzeige-Regeln (app/ui.js) und den Feinschliff aus P14: Pfeil/Farbe, Zahl+Einheit, Schrift-Skala, Wisch-Geste.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';

const U = await import('../app/ui.js');
const { TYPE_SCALE, typeSize } = await import('../app/charts.js');
const CSS = fs.readFileSync(new URL('../app/styles.css', import.meta.url), 'utf8');
const SW = fs.readFileSync(new URL('../app/sw.js', import.meta.url), 'utf8');
const NB = ' ';

test('Richtung: unter 3 % vom alten Wert gilt als gleich', () => {
  assert.equal(U.changeDir(72, 71), 'flat'); // 1,4 %
  assert.equal(U.changeDir(30, 29), 'up'); // 3,4 %
  assert.equal(U.changeDir(50, 60), 'down');
  assert.equal(U.changeDir(5, 5), 'flat');
  assert.equal(U.changeDir(1, 0), 'up');
  assert.equal(U.changeDir(null, 5), null);
  assert.equal(U.changeDir(5, undefined), null);
});

test('Bewertung: Farbe nach „besser“, neutral bleibt grau (weniger Strain ist nicht rot)', () => {
  assert.equal(U.changeTone(80, 60, true), 'up');
  assert.equal(U.changeTone(60, 80, true), 'down');
  // Ruhepuls: niedriger ist besser
  assert.equal(U.changeTone(50, 55, false), 'up');
  assert.equal(U.changeTone(58, 52, false), 'down');
  // Strain: kein Urteil
  assert.equal(U.changeTone(8, 14, null), 'flat');
  assert.equal(U.changeTone(14, 8, null), 'flat');
  // kleine Änderung: grau
  assert.equal(U.changeTone(57, 58, true), 'flat');
  assert.equal(U.changeTone(null, 58, true), 'flat');
  assert.deepEqual(U.ARROW, { up: '▲', down: '▼', flat: '•' });
});

test('Zahl und Einheit: geschütztes Leerzeichen, aber nie in Tags, Attributen oder Eingabefeldern', () => {
  assert.equal(U.nbspUnits('Heute 72 bpm, 7,5 Std. und 30 %'), `Heute 72${NB}bpm, 7,5${NB}Std. und 30${NB}%`);
  assert.equal(U.nbspUnits('5 min und 12 kcal, 3 g'), `5${NB}min und 12${NB}kcal, 3${NB}g`);
  // kein Wortanfang als Einheit verwechseln
  assert.equal(U.nbspUnits('5 gute Tage, 3 mal'), '5 gute Tage, 3 mal');
  assert.equal(U.nbspUnits('12 %-Punkte'), `12${NB}%-Punkte`);
  // SVG-Pfad (m/l/h sind dort Befehle) und Attribute bleiben unberührt
  const svg = '<path d="M 5 l 3 h 2" aria-label="5 g"/><text>48 ms</text>';
  assert.equal(U.nbspUnits(svg), `<path d="M 5 l 3 h 2" aria-label="5 g"/><text>48${NB}ms</text>`);
  // Textfeld: dein Text bleibt, wie du ihn getippt hast
  const ta = '<textarea id="x">2 l Wasser</textarea><p>2 l</p>';
  assert.equal(U.nbspUnits(ta), `<textarea id="x">2 l Wasser</textarea><p>2${NB}l</p>`);
  assert.equal(U.nbspUnits(null), '');
});

test('Einzahl und Mehrzahl', () => {
  assert.equal(U.plural(1, 'Nacht', 'Nächte'), `1${NB}Nacht`);
  assert.equal(U.plural(3, 'Nacht', 'Nächte'), `3${NB}Nächte`);
  assert.equal(U.plural(0, 'Tag', 'Tage'), `0${NB}Tage`);
});

test('Wisch-Geste: ab 120 px oder schnell genug, sonst zurückfedern', () => {
  assert.equal(U.swipeCloses(130, 900), true);
  assert.equal(U.swipeCloses(119, 900), false);
  assert.equal(U.swipeCloses(60, 80), true); // schneller Wisch: 0,75 px/ms
  assert.equal(U.swipeCloses(30, 20), false); // zu kurz, auch wenn schnell
  assert.equal(U.swipeCloses(-200, 100), false); // nach oben = scrollen
  assert.equal(U.swipeCloses(80, 400), false);
});

test('Schrift-Skala: Ringe rasten auf die Größen der App ein (nie unter 11 px)', () => {
  assert.deepEqual(TYPE_SCALE, [11, 12, 13, 15, 16, 20, 24, 48]);
  assert.equal(typeSize(10.8), 11);
  assert.equal(typeSize(17.3), 16);
  assert.equal(typeSize(19.4), 20);
  assert.equal(typeSize(40), 48);
  for (const px of TYPE_SCALE) assert.ok(CSS.includes(`: ${px}px;`), `Token ${px}px fehlt`);
});

test('styles.css: Schriftgrößen nur über Tokens, keine unter 11 px', () => {
  const sizes = [...CSS.matchAll(/font-size:\s*([^;}]+)/g)].map((m) => m[1].trim().replace(/\s*!important$/, ''));
  // Achsen und Endwert: Token mal Skalierung des Diagramms (--axis-k aus app.js), damit sie echt 11 bzw. 12 px groß bleiben
  const raw = sizes.filter((v) => !/^var\(--t-(xs|s|sm|base|md|lg|xl|hero)\)$/.test(v) && v !== 'inherit' && !/^calc\(var\(--t-(xs|s)\) \* var\(--axis-k, 1\)\)$/.test(v));
  // Ausnahmen über der Skala: das Wort-Zeichen der Start-Animation (34 px) und die Story-Zahl im Jahresrückblick (72–128 px)
  assert.deepEqual(raw, ['34px', 'clamp(72px, 26vw, 128px)'], raw.join(', '));
  const tokens = Object.fromEntries([...CSS.matchAll(/--t-([a-z]+):\s*(\d+)px/g)].map((m) => [m[1], Number(m[2])]));
  assert.ok(Object.values(tokens).every((v) => v >= 11), JSON.stringify(tokens));
});

test('styles.css: Farb-Tokens für Serien und Bewertung, Tab-Beschriftung hell genug', () => {
  for (const t of ['--c-sleep', '--c-strain', '--c-hr', '--ok', '--warn', '--bad', '--c-prot', '--c-carb', '--c-fat']) assert.match(CSS, new RegExp(`${t}:`), t);
  assert.match(CSS, /:root:not\(\[data-theme="hud"\]\) \.tabbar button \{ color: #8b939b; \}/);
  // Trefferfläche der Info-Knöpfe und Datums-Pfeile
  assert.match(CSS, /\.infobtn::after \{ content: ''; position: absolute; inset: -1[35]px; \}/);
  assert.match(CSS, /\.datepill button::before \{ inset: -7px; \}/);
});

test('styles.css: Trefferflächen werden nicht beschnitten, Meldungen lassen Tipps durch', () => {
  // Sci-Fi: clip-path an der Datums-Pille würde die 44-px-Fläche der Pfeile abschneiden – die Form liegt auf ::after
  const pill = CSS.match(/\[data-theme="hud"\] \.datepill \{[^}]*\}/)?.[0] || '';
  assert.ok(pill && !/clip-path/.test(pill), pill);
  assert.match(CSS, /\[data-theme="hud"\] \.datepill::after \{[^}]*pointer-events: none;[^}]*clip-path:/);
  // Meldung mit „Rückgängig“: nur der Knopf fängt Tipps ab
  assert.ok(!/\.toast\.act \{[^}]*pointer-events: auto/.test(CSS));
  assert.match(CSS, /\.toast-act \{[^}]*pointer-events: auto;/);
});

test('Service Worker hält ui.js offline bereit', () => {
  assert.match(SW, /'ui\.js'/);
});
