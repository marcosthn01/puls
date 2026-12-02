// Tests für Zeitplan-Entscheidung und Benachrichtigungen (ohne Versand)
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { makeDemoStore } from '../app/demo.js';
import * as E from '../app/engine.js';
import { dueMessages, localNow, needsNightWatch, planRun, seal, unseal } from '../sync/notify.mjs';

const store = makeDemoStore({ now: new Date('2026-11-09T16:30:00') });
const model = E.analyze(store, {});
const today = model.days[model.days.length - 1].date;
const at = (h, m = 0, date = today) => ({ date, minutes: h * 60 + m, weekday: E.weekday(date) });
const sub = { subscription: { endpoint: 'https://x' } };

test('Morgens kommt der Morgenbericht genau einmal', () => {
  const m = dueMessages(model, at(7, 30), {}).find((x) => x.kind === 'morning');
  assert.ok(m && /Morgenbericht · Recovery \d+ %/.test(m.title) && /Training: (Rad|Gym|Heute Pause|Erledigt)/.test(m.body), m?.body);
  // Schlaf, HRV/Ruhepuls gegenüber normal und die Schlafenszeit stehen drin; Tippen öffnet die App auf „Heute“
  assert.match(m.body, /Schlaf \d+:\d\d Std\./);
  assert.match(m.body, /HRV \d+ ms \([+−]\d+ %\)/);
  assert.match(m.body, /Heute ins Bett um \d\d:\d\d/);
  assert.match(m.url, /\?tab=heute$/);
  assert.ok(!dueMessages(model, at(7, 30), { morning: today }).some((x) => x.kind === 'morning'));
  assert.ok(!dueMessages(model, at(15), {}).some((x) => x.kind === 'morning'));
  assert.deepEqual(dueMessages(model, at(8, 0, E.addDays(today, 1)), {}), []);
});

test('Nachmittags kommt ein Hinweis zum Trainingsziel', () => {
  const m = dueMessages(model, at(16), { morning: today }).find((x) => x.kind === 'afternoon');
  assert.ok(m, 'afternoon fehlt');
  assert.match(m.title, /Ziel|Min\.|Energie|Genug/);
  assert.ok(!dueMessages(model, at(16), { morning: today, afternoon: today }).some((x) => x.kind === 'afternoon'));
});

test('Abends kommt die Schlaf-Erinnerung kurz vor der Schlafenszeit', () => {
  const bed = E.bedtimePlan(model, model.days.length - 1).options[0].bed;
  const msgs = dueMessages(model, { ...at(0), minutes: 1440 + bed - 30 }, { morning: today, afternoon: today });
  assert.equal(msgs.filter((x) => x.kind === 'bedtime').length, 1);
  assert.match(msgs.find((x) => x.kind === 'bedtime').body, /Ins Bett um \d\d:\d\d/);
  assert.ok(!dueMessages(model, { ...at(0), minutes: 1440 + bed - 150 }, { morning: today }).some((x) => x.kind === 'bedtime'));
});

test('Zeitplan: morgens bis die Nacht da ist, sonst nur mit Anlass', () => {
  assert.equal(planRun({ now: at(6), state: null, model }).sync, true);
  assert.equal(planRun({ now: at(6), state: { morningDone: today }, model }).sync, false);
  assert.equal(planRun({ now: at(16), state: null, model }).sync, false); // ohne Benachrichtigungen
  assert.equal(planRun({ now: at(16), state: { ...sub, sent: {} }, model }).sync, true);
  const weeklyDay = [0, 5].includes(at(16).weekday);
  assert.equal(planRun({ now: at(16), state: { ...sub, sent: { afternoon: today } }, model }).sync, weeklyDay);
  assert.equal(planRun({ now: at(16), state: { ...sub, sent: { afternoon: today, weekly: today } }, model }).sync, false);
  const bed = E.bedtimePlan(model, model.days.length - 1).options[0].bed;
  assert.equal(planRun({ now: { ...at(0), minutes: 1440 + bed - 30 }, state: { ...sub, sent: {} }, model }).sync, true);
  assert.equal(planRun({ now: { ...at(0), minutes: 1440 + bed - 100 }, state: { ...sub, sent: { steps: today } }, model }).sync, false);
  assert.equal(planRun({ now: at(14, 45), state: { ...sub, sent: {} }, model }).sync, false);
  // Mittag und früher Abend
  assert.equal(planRun({ now: at(12, 17), state: { ...sub, sent: {} }, model }).sync, true);
  assert.equal(planRun({ now: at(12, 17), state: { ...sub, sent: { midday: today } }, model }).sync, false);
  assert.equal(planRun({ now: at(12, 17), state: null, model }).sync, false);
  assert.equal(planRun({ now: at(18, 17), state: { ...sub, sent: {} }, model }).sync, true);
  assert.equal(planRun({ now: at(18, 17), state: { ...sub, sent: { steps: today } }, model }).sync, false);
  // abgewählte Arten lösen keinen Lauf aus
  const off = { ...sub, sent: {}, prefs: { midday: false, steps: false } };
  assert.equal(planRun({ now: at(12, 17), state: off, model }).sync, false);
  assert.equal(planRun({ now: at(18, 17), state: off, model }).sync, false);
});

/** Modell mit geänderten Werten für heute. */
function todayWith(stats = {}, stressDay) {
  const copy = structuredClone(store);
  const key = Object.keys(copy.days).sort().pop();
  Object.assign(copy.days[key].stats, stats);
  if (stressDay !== undefined) copy.days[key].stressDay = stressDay;
  return E.analyze(copy, {});
}

test('Mittags: Hinweis auf zu wenig Schritte oder hohen Stress', () => {
  const lazy = todayWith({ steps: 1200, stepGoal: 9000 }, null);
  const m = dueMessages(lazy, at(12, 30), { morning: today }).find((x) => x.kind === 'midday');
  assert.ok(m, 'midday fehlt');
  assert.match(m.title, /Erst 1\.200 Schritte/);
  assert.match(m.body, /9\.000/);
  assert.ok(!dueMessages(lazy, at(12, 30), { morning: today, midday: today }).some((x) => x.kind === 'midday'));
  assert.ok(!dueMessages(lazy, at(10, 30), { morning: today }).some((x) => x.kind === 'midday'));
  // genug gelaufen, wenig Stress: keine Nachricht
  const fine = todayWith({ steps: 6000, stepGoal: 9000 }, null);
  assert.ok(!dueMessages(fine, at(12, 30), { morning: today }).some((x) => x.kind === 'midday'));
  // hoher Stress in der letzten Stunde geht vor
  const stress = Array.from({ length: 8 }, (_, k) => [12 * 60 + 30 - 70 + k * 10, 70]);
  const tense = todayWith({ steps: 1200 }, { stress, bb: [] });
  assert.match(dueMessages(tense, at(12, 30), { morning: today }).find((x) => x.kind === 'midday').title, /Stress/);
});

test('Früher Abend: noch fehlende Schritte oder Ziel geschafft', () => {
  const short = todayWith({ steps: 5400, stepGoal: 8000 });
  const m = dueMessages(short, at(18, 20), { morning: today }).find((x) => x.kind === 'steps');
  assert.ok(m && /Noch 2\.600 Schritte/.test(m.title), m?.title);
  assert.match(m.body, /5\.400 von 8\.000 .* \d+ Min\./);
  const done = todayWith({ steps: 10400, stepGoal: 8000 });
  assert.match(dueMessages(done, at(18, 20), { morning: today }).find((x) => x.kind === 'steps').title, /geschafft/);
  assert.ok(!dueMessages(short, at(18, 20), { steps: today }).some((x) => x.kind === 'steps'));
  assert.ok(!dueMessages(short, at(21, 0), {}).some((x) => x.kind === 'steps'));
});

test('Abgewählte Benachrichtigungen kommen nicht', () => {
  const short = todayWith({ steps: 1200 });
  const prefs = { morning: false, midday: false, steps: false };
  assert.ok(!dueMessages(short, at(7, 30), {}, prefs).some((x) => x.kind === 'morning'));
  assert.ok(!dueMessages(short, at(12, 30), {}, prefs).some((x) => x.kind === 'midday'));
  assert.ok(!dueMessages(short, at(18, 20), {}, prefs).some((x) => x.kind === 'steps'));
  assert.ok(dueMessages(short, at(18, 20), {}, { midday: false }).some((x) => x.kind === 'steps'));
});

test('Freitags: Erinnerung an die Intensitätsminuten der Woche', () => {
  const friday = model.days.map((d) => d.date).filter((d) => E.weekday(d) === 5).pop();
  const keys = Object.keys(store.days).filter((k) => k <= friday);
  const copy = structuredClone(Object.fromEntries(keys.map((k) => [k, store.days[k]])));
  for (const k of keys.slice(-5)) Object.assign(copy[k].stats, { imMod: 10, imVig: 5 }); // Mo–Fr je 20
  const m5 = E.analyze({ ...store, days: copy }, {});
  const w = dueMessages(m5, at(16, 0, friday), {}).find((x) => x.kind === 'weekly');
  assert.ok(w, 'weekly fehlt');
  assert.equal(w.title, 'Noch 50 Intensitätsminuten diese Woche');
  assert.match(w.body, /Bisher 100 von 150/);
  for (const k of keys.slice(-5)) Object.assign(copy[k].stats, { imMod: 40, imVig: 0 });
  const m6 = E.analyze({ ...store, days: copy }, {});
  assert.ok(!dueMessages(m6, at(16, 0, friday), {}).some((x) => x.kind === 'weekly'));
});

test('Sonntags kommt der Wochenbericht', () => {
  const sunday = model.days.map((d) => d.date).filter((d) => E.weekday(d) === 0).pop();
  const keys = Object.keys(store.days).filter((k) => k <= sunday);
  const m2 = E.analyze({ ...store, days: Object.fromEntries(keys.map((k) => [k, store.days[k]])) }, {});
  const w = dueMessages(m2, at(17, 0, sunday), {}).find((x) => x.kind === 'weekly');
  assert.ok(w && w.title.startsWith('Deine Woche'));
});

test('Zustand wird verschlüsselt und wieder gelesen', async () => {
  const box = await seal({ a: 1, sub: { endpoint: 'https://x' } }, 'test-passwort-123', 1000);
  assert.ok(!JSON.stringify(box).includes('https://x'));
  assert.deepEqual(await unseal(box, 'test-passwort-123'), { a: 1, sub: { endpoint: 'https://x' } });
  await assert.rejects(unseal(box, 'falsch-falsch'));
});

test('Lokale Zeit in Berlin', () => {
  const t = localNow(new Date('2026-11-09T21:15:00Z'), 'Europe/Berlin');
  assert.deepEqual(t, { date: '2026-11-09', minutes: 22 * 60 + 15, weekday: 1 });
});

test('Walking-Pad: Bestätigung nach dem Laufen, nur bei neuen Schritten', async () => {
  const { padMessage } = await import('../sync/notify.mjs');
  const m = todayWith({ steps: 5000, stepGoal: 8000 });
  const copy = structuredClone(store);
  const key = Object.keys(copy.days).sort().pop();
  Object.assign(copy.days[key].stats, { steps: 5000, stepGoal: 8000 });
  copy.days[key].pad = { samples: [[50400, 53100, 3600]], total: 3600, add: 3000, units: [[840, 885, 3600]], min: 45 };
  const withPad = E.analyze(copy, {});
  const msg = padMessage(withPad, at(15), 0);
  assert.equal(msg.title, '👟 Walking-Pad: 3.600 Schritte heute');
  assert.equal(msg.body, 'Heute insgesamt 8.000 von 8.000 – Ziel geschafft 🎉');
  assert.equal(padMessage(withPad, at(15), 3600), null); // schon gemeldet
  assert.equal(padMessage(withPad, at(15), 0, { pad: false }), null);
  assert.equal(padMessage(m, at(15), 0)?.kind ?? null, m.days[m.days.length - 1].pad ? 'pad' : null);
  copy.days[key].pad.add = 0;
  const counted = padMessage(E.analyze(copy, {}), at(15), 0);
  assert.match(counted.body, /^Deine Uhr hatte sie schon mitgezählt\. Heute insgesamt 5\.000 von 8\.000 – noch 3\.000\.$/);
});

test('Morgenwache: startet nur morgens und nur, wenn die Nacht von heute fehlt', () => {
  const last = model.days[model.days.length - 1];
  assert.ok(last.sleep, 'Demo hat eine Nacht');
  assert.equal(needsNightWatch(model, at(7)), false); // Nacht ist da
  const noNight = { ...model, days: [...model.days.slice(0, -1), { ...last, sleep: null }] };
  assert.equal(needsNightWatch(noNight, at(7)), true);
  assert.equal(needsNightWatch(noNight, at(3, 59)), false); // vor 4 Uhr
  assert.equal(needsNightWatch(noNight, at(12, 30)), false); // nach 12:30
  const yesterday = { ...model, days: model.days.slice(0, -1) };
  assert.equal(needsNightWatch(yesterday, at(8)), true); // heute noch gar kein Tag
  assert.equal(needsNightWatch(null, at(8)), true);
});

test('Morgens mit Infekt-Zeichen: Warnung statt Trainingsplan', () => {
  const last = model.days[model.days.length - 1];
  const ill = { level: 2, score: 4, raw: 4, signals: [{ key: 'rhr', pts: 2, text: 'Ruhepuls +5 bpm über deinem Normalwert' }, { key: 'resp', pts: 2, text: 'Atemfrequenz +1,1 Atemzüge/Min. über normal' }] };
  const sickModel = { ...model, days: [...model.days.slice(0, -1), { ...last, ill }] };
  const m = dueMessages(sickModel, at(7, 30), {}).find((x) => x.kind === 'morning');
  assert.match(m.title, /Morgenbericht · Infekt-Frühwarnung erhöht/);
  assert.match(m.body, /Ruhepuls \+5 bpm/);
  assert.match(m.body, /nur locker/);
});

test('Abends kommt der Abendbericht mit Training, Schritten und Schlafenszeit', () => {
  const i = model.days.length - 1;
  const last = model.days[i];
  const ride = { id: 9, type: 'indoor_cycling', name: 'Gym', start: '17:30', dur: 3300, avgHr: 138, pwr: 182, cad: 88, strain: 9.5 };
  const m2 = { ...model, days: [...model.days.slice(0, -1), { ...last, acts: [ride], stats: { ...(last.stats || {}), steps: 9100, stepGoal: 10000, stress: 31 } }] };
  const msgs = dueMessages(m2, at(20, 30), { morning: today });
  const ev = msgs.find((x) => x.kind === 'evening');
  assert.ok(ev, 'Abendbericht fehlt');
  assert.match(ev.title, /^🌙 Abendbericht · Strain \d+,\d/);
  // Sportart genau wie von Garmin: Indoor-Rad, nicht „Gym“
  assert.match(ev.body, /Training: Indoor-Rad 55 Min\. · 182 W · Ø 138 bpm/);
  assert.match(ev.body, /9\.100 von 10\.000 Schritten · Stress Ø 31/);
  assert.match(ev.body, /Heute Nacht: ins Bett um \d\d:\d\d für \d+:\d\d Std\. Schlaf/);
  // Schritte stehen im Abendbericht – keine zweite Schritt-Nachricht im selben Lauf
  assert.ok(!msgs.some((x) => x.kind === 'steps'));
  assert.ok(!dueMessages(m2, at(20, 30), { morning: today, evening: today }).some((x) => x.kind === 'evening'));
  assert.ok(!dueMessages(m2, at(19, 0), { morning: today }).some((x) => x.kind === 'evening'));
  assert.ok(!dueMessages(m2, at(20, 30), { morning: today }, { evening: false }).some((x) => x.kind === 'evening'));
});

test('Abendbericht: Lauf wird zur passenden Zeit geplant', () => {
  const st = { subscription: { endpoint: 'https://x' }, sent: {}, morningDone: today };
  assert.equal(planRun({ now: at(20, 47), state: st, model }).sync, true);
  assert.equal(planRun({ now: at(20, 47), state: { ...st, sent: { evening: today, steps: today, bedtime: today } }, model }).sync, false);
});

// --- Log im öffentlichen Actions-Lauf: nie die Art einer Nachricht oder den Grund eines Laufs ---

const NOTIFY = fileURLToPath(new URL('../sync/notify.mjs', import.meta.url));
const KIND_WORDS = /\b(test|morning|evening|midday|afternoon|weekly|steps|bedtime|pad)\b|Mittag|Abendbericht|Stress|Bewegung|Schlafenszeit|Schritte|\(/;

// web-push-Attrappe: zufällige Schlüssel, Versand klappt (außer an „dead“-Adressen) und wird mitgeschrieben
const STUB = `import fs from 'node:fs';
export default {
  generateVAPIDKeys: () => ({ publicKey: 'pk-' + Math.random().toString(36).slice(2), privateKey: 'sk' }),
  setVapidDetails() {},
  async sendNotification(sub, body) {
    if (process.env.STUB_LOG) fs.appendFileSync(process.env.STUB_LOG, JSON.stringify({ endpoint: sub.endpoint, msg: JSON.parse(body) }) + '\\n');
    if (sub.endpoint.includes('dead')) { const e = new Error('weg'); e.statusCode = 410; throw e; }
    return { statusCode: 201 };
  },
};
`;
function writeStub(dir, stub) {
  fs.writeFileSync(path.join(dir, 'web-push.mjs'), STUB);
  fs.writeFileSync(path.join(dir, 'hooks.mjs'), `export async function resolve(s, c, next) { return s === 'web-push' ? { url: ${JSON.stringify(stub)}, shortCircuit: true } : next(s, c); }\n`);
  fs.writeFileSync(path.join(dir, 'register.mjs'), "import { register } from 'node:module';\nregister('./hooks.mjs', import.meta.url);\n");
}

// Startet notify.mjs wie in GitHub Actions, aber mit einer web-push-Attrappe (Versand klappt immer, ohne Netz)
function runNotify(cmd, env = {}, inputs = null) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'puls-notify-'));
  const stub = pathToFileURL(path.join(dir, 'web-push.mjs')).href;
  writeStub(dir, stub);
  const extra = {};
  if (inputs) {
    fs.writeFileSync(path.join(dir, 'event.json'), JSON.stringify({ inputs }));
    extra.GITHUB_EVENT_PATH = path.join(dir, 'event.json');
  }
  const r = spawnSync(process.execPath, ['--import', pathToFileURL(path.join(dir, 'register.mjs')).href, NOTIFY, cmd, path.join(dir, 'cache')], {
    env: { PATH: process.env.PATH, PULS_TIMEZONE: 'Europe/Berlin', GITHUB_OUTPUT: path.join(dir, 'out.txt'), ...extra, ...env },
    encoding: 'utf8',
  });
  const out = { stdout: r.stdout, stderr: r.stderr, status: r.status, output: fs.existsSync(path.join(dir, 'out.txt')) ? fs.readFileSync(path.join(dir, 'out.txt'), 'utf8') : '' };
  fs.rmSync(dir, { recursive: true, force: true });
  return out;
}

test('Log: geplanter Lauf ohne Grund (der verriete die fällige Nachricht)', () => {
  const r = runNotify('plan', { GITHUB_EVENT_NAME: 'schedule' });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^Geplanter Lauf: (Garmin abfragen|nichts zu tun)\.\n$/);
  assert.match(r.output, /^sync=(true|false)\n$/);
});

test('Log: gesendete Nachrichten nur als Anzahl, ohne Art', () => {
  const sub = { subscription: { endpoint: 'https://push.example/abc', keys: { p256dh: 'x', auth: 'y' } } };
  const r = runNotify('send', { GITHUB_EVENT_NAME: 'workflow_dispatch', DATA_PASSPHRASE: 'ein-langes-test-passwort' }, { push_subscription: JSON.stringify(sub) });
  assert.equal(r.status, 0, r.stderr);
  const lines = r.stdout.trim().split('\n');
  assert.ok(lines.includes('Benachrichtigungen: Abo gespeichert.'), r.stdout);
  assert.equal(lines.at(-1), '1 Nachricht(en) gesendet.'); // die Test-Nachricht nach dem Einrichten
  for (const line of lines.filter((l) => !l.startsWith('Morgen: Nacht noch nicht'))) assert.doesNotMatch(line.replace('Nachricht(en)', ''), KIND_WORDS, line);
});

// --- Zustand der App, Sicherung in den Daten, Schlüssel-Schutz (P06) ---

import { spawn } from 'node:child_process';
import http from 'node:http';
import crypto from 'node:crypto';
import { loadState, mayCreateKeys, modelFrom, readAppState, settingsFor } from '../sync/notify.mjs';

const PASS = 'ein-langes-test-passwort';
const SUB = { endpoint: 'https://push.example/abc', expirationTime: null, keys: { p256dh: 'x', auth: 'y' } };
const SETTINGS = { maxHr: 172, wakeTime: '05:45', sleepNeed: 510 };

/** notify.mjs in einem festen Ordner starten (Zwischenspeicher bleibt zwischen den Läufen). */
function notifyIn(dir, cmd, { env = {}, inputs = null } = {}) {
  const stub = pathToFileURL(path.join(dir, 'web-push.mjs')).href;
  writeStub(dir, stub);
  const extra = { STUB_LOG: path.join(dir, 'sent.jsonl') };
  if (inputs) {
    fs.writeFileSync(path.join(dir, 'event.json'), JSON.stringify({ inputs }));
    extra.GITHUB_EVENT_PATH = path.join(dir, 'event.json');
  }
  fs.rmSync(extra.STUB_LOG, { force: true });
  return new Promise((resolve) => {
    const child = spawn(process.execPath, ['--import', pathToFileURL(path.join(dir, 'register.mjs')).href, NOTIFY, cmd, path.join(dir, 'cache')], {
      env: { PATH: process.env.PATH, PULS_TIMEZONE: 'Europe/Berlin', DATA_PASSPHRASE: PASS, GITHUB_EVENT_NAME: 'workflow_dispatch', GITHUB_OUTPUT: path.join(dir, 'out.txt'), ...extra, ...env },
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (b) => (stdout += b));
    child.stderr.on('data', (b) => (stderr += b));
    child.on('close', (status) => {
      const sent = fs.existsSync(extra.STUB_LOG) ? fs.readFileSync(extra.STUB_LOG, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [];
      resolve({ stdout, stderr, status, sent });
    });
  });
}

const cacheFile = (dir, name) => path.join(dir, 'cache', name);
const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
async function writeData(dir, data) {
  fs.mkdirSync(path.join(dir, 'cache'), { recursive: true });
  fs.writeFileSync(cacheFile(dir, 'data.enc.json'), JSON.stringify(await seal(data, PASS, 1000)));
}
const readData = async (dir) => unseal(readJson(cacheFile(dir, 'data.enc.json')), PASS);
/** Zustandsblock wie app.js (stateBlock), verschlüsselt. */
const block = async (parts, h) => JSON.stringify(await seal({ v: 2, ...parts, h }, PASS, 1000));

/** Widget-Datei öffnen (Gegenstück zu sealWidget). */
function openWidget(box, pass) {
  const key = crypto.createHmac('sha256', pass).update('puls-widget-key-v1').digest();
  const iv = Buffer.from(box.iv, 'base64');
  const ct = Buffer.from(box.ct, 'base64');
  const pt = Buffer.alloc(ct.length);
  for (let blk = 0; blk * 32 < ct.length; blk++) {
    const ks = crypto.createHmac('sha256', key).update(Buffer.concat([iv, Buffer.from([(blk >>> 24) & 255, (blk >>> 16) & 255, (blk >>> 8) & 255, blk & 255])])).digest();
    for (let j = 0; j < 32 && blk * 32 + j < ct.length; j++) pt[blk * 32 + j] = ct[blk * 32 + j] ^ ks[j];
  }
  return JSON.parse(pt.toString('utf8'));
}

test('Fehlt der Zwischenspeicher: gleiche Schlüssel und gleiches Abo aus der Sicherung in den Daten', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'puls-p06-'));
  try {
    await writeData(dir, structuredClone(store));
    const inputs = { illness: await block({ set: { settings: SETTINGS, prefs: {} }, sub: SUB }, { set: 'aaaa1111bbbb2222', sub: 'cccc3333dddd4444' }) };
    const r1 = await notifyIn(dir, 'send', { inputs });
    assert.equal(r1.status, 0, r1.stderr);
    assert.ok(r1.stdout.includes('Benachrichtigungen: Abo gespeichert.'), r1.stdout);
    assert.equal(r1.sent.length, 1); // Test-Nachricht
    const key1 = readJson(cacheFile(dir, 'push-public.json')).publicKey;
    let data = await readData(dir);
    assert.ok(data.push && !JSON.stringify(data.push).includes('push.example'), 'Sicherung verschlüsselt');
    assert.equal(data.status.ack.subHash, 'cccc3333dddd4444');
    assert.equal(Object.keys(data.days).length, Object.keys(store.days).length); // Daten unverändert

    // Zwischenspeicher weg (GitHub hat ihn gelöscht) – der Abruf hat die Daten von der Seite geladen
    fs.rmSync(cacheFile(dir, 'push.enc.json'));
    fs.rmSync(cacheFile(dir, 'push-public.json'));
    const r2 = await notifyIn(dir, 'send');
    assert.equal(r2.status, 0, r2.stderr);
    assert.ok(r2.stdout.includes('Zustand aus den Daten wiederhergestellt'), r2.stdout);
    assert.ok(!r2.stdout.includes('neue Schlüssel'), r2.stdout);
    assert.equal(readJson(cacheFile(dir, 'push-public.json')).publicKey, key1);
    const st = await unseal(readJson(cacheFile(dir, 'push.enc.json')), PASS);
    assert.deepEqual(st.subscription, SUB);
    assert.equal(r2.sent.filter((x) => x.msg.kind === 'test').length, 0); // kein zweiter Test
    data = await readData(dir);
    assert.equal(data.status.ack.subHash, 'cccc3333dddd4444');

    // Dasselbe Abo noch einmal (Bestätigung noch nicht gesehen): keine zweite Test-Nachricht
    const r3 = await notifyIn(dir, 'send', { inputs });
    assert.equal(r3.sent.filter((x) => x.msg.kind === 'test').length, 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Neue Schlüssel nur, wenn es nirgends einen Zustand gibt', async () => {
  const site = http.createServer((req, res) => {
    if (req.url.startsWith('/da/push.json')) {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('{"publicKey":"pk-alt"}');
    } else {
      res.writeHead(404);
      res.end();
    }
  });
  await new Promise((r) => site.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${site.address().port}`;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'puls-p06-'));
  try {
    // Abruf konnte die Daten nicht laden (keine data.enc.json), auf der Seite gibt es aber push.json
    const r1 = await notifyIn(dir, 'send', { env: { PULS_SITE_URL: `${base}/da` } });
    assert.equal(r1.status, 0, r1.stderr);
    assert.ok(r1.stdout.includes('nichts geändert'), r1.stdout);
    assert.ok(!fs.existsSync(cacheFile(dir, 'push.enc.json')) && !fs.existsSync(cacheFile(dir, 'push-public.json')));
    // Seite antwortet nicht: auch nichts anlegen
    assert.equal(await mayCreateKeys({ store: null, storeBroken: false, siteUrl: 'http://127.0.0.1:9' }), false);
    // Daten nicht lesbar: nichts anlegen
    assert.equal(await mayCreateKeys({ store: null, storeBroken: true }), false);
    // Daten da, ihre Sicherung aber nicht lesbar: nichts überschreiben · Daten ohne Sicherung: es gab nie einen Zustand
    assert.equal(await mayCreateKeys({ store: { data: { push: { v: 1, salt: 'x', iv: 'y', data: 'z' } } }, storeBroken: false }), false);
    assert.equal(await mayCreateKeys({ store: { data: { days: {} } }, storeBroken: false }), true);
    // Noch nie veröffentlicht (404): erster Start, Schlüssel anlegen
    const r2 = await notifyIn(dir, 'send', { env: { PULS_SITE_URL: `${base}/neu` } });
    assert.ok(r2.stdout.includes('neue Schlüssel erzeugt'), r2.stdout);
    assert.ok(fs.existsSync(cacheFile(dir, 'push-public.json')));
  } finally {
    site.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Server und App rechnen mit denselben Einstellungen: gleicher Strain, gleiche Bettzeit', async () => {
  const i = model.days.length - 1;
  const data = { ...structuredClone(store), settings: SETTINGS };
  const server = modelFrom(data, settingsFor(data, { settings: {} }));
  const app = E.analyze(store, SETTINGS); // so rechnet app.js mit den Einstellungen vom Gerät
  const bed = (m) => E.fmtClock(E.bedtimePlan(m, i).options[0].bed);
  assert.equal(server.days[i].strain, app.days[i].strain);
  assert.equal(bed(server), bed(app));
  // Ohne die Einstellungen (wie früher auf dem Server) käme etwas anderes heraus
  const before = E.analyze(store, {});
  assert.ok(before.days[i].strain !== app.days[i].strain || bed(before) !== bed(app));
  assert.notEqual(bed(before), bed(app));
  // Ältere Push-Zustände ohne Daten-Einstellungen: wie bisher
  assert.deepEqual(settingsFor({}, { settings: { maxHr: 180 } }), { maxHr: 180 });

  // Ende-zu-Ende: Das Widget zeigt dasselbe wie die App
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'puls-p06-'));
  try {
    await writeData(dir, data);
    const r = await notifyIn(dir, 'send');
    assert.equal(r.status, 0, r.stderr);
    const file = fs.readdirSync(path.join(dir, 'cache')).find((f) => /^w-[0-9a-f]+\.json$/.test(f));
    const w = openWidget(readJson(cacheFile(dir, file)), PASS);
    assert.equal(w.strain, Math.round(app.days[i].strain * 10) / 10);
    assert.equal(w.bed, bed(app));
    assert.equal(w.needMin, Math.round(app.days[i].need.total));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Abgelehntes Abo wird gemeldet, damit die App neu abonniert', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'puls-p06-'));
  try {
    await writeData(dir, structuredClone(store));
    const dead = { ...SUB, endpoint: 'https://push.example/dead' };
    const r = await notifyIn(dir, 'send', { inputs: { illness: await block({ sub: dead }, { sub: 'deadbeefdeadbeef' }) } });
    assert.equal(r.status, 0, r.stderr);
    const data = await readData(dir);
    assert.equal(data.status.ack.subHash, undefined);
    assert.equal(data.status.ack.subBad, 'deadbeefdeadbeef');
    const { state } = await loadState(path.join(dir, 'cache'), PASS, null);
    assert.equal(state.subscription, null);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Zustand der App: nur Format v2 zählt, Kaputtes wird übersprungen', async () => {
  assert.equal(await readAppState('', PASS), null);
  assert.equal(await readAppState('{kaputt', PASS), null);
  assert.equal(await readAppState(JSON.stringify(await seal({ pos: [] }, PASS, 1000)), PASS), null); // alte App: nur Infekt-Angaben
  assert.equal(await readAppState(JSON.stringify(await seal({ v: 2 }, 'anderes-passwort-1', 1000)), PASS), null);
  assert.deepEqual(await readAppState(JSON.stringify(await seal({ v: 2, set: {} }, PASS, 1000)), PASS), { v: 2, set: {} });
});

test('Log bleibt ohne Werte, auch mit Zustand der App', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'puls-p06-'));
  try {
    await writeData(dir, structuredClone(store));
    const r = await notifyIn(dir, 'send', { inputs: { illness: await block({ set: { settings: SETTINGS, prefs: { midday: false } }, sub: SUB }, { set: 'aaaa1111bbbb2222', sub: 'cccc3333dddd4444' }) } });
    assert.equal(r.status, 0, r.stderr);
    assert.doesNotMatch(r.stdout, /05:45|172|510|push\.example|aaaa1111|cccc3333/);
    for (const line of r.stdout.trim().split('\n').filter((l) => !l.startsWith('Morgen: Nacht noch nicht'))) assert.doesNotMatch(line.replace('Nachricht(en)', ''), KIND_WORDS, line);
    // keine Hilfsdateien liegen geblieben (atomar geschrieben)
    assert.deepEqual(fs.readdirSync(path.join(dir, 'cache')).filter((f) => f.includes('.tmp-')), []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
