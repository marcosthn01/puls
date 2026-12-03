// Selbsttest gegen die echte, veröffentlichte App (läuft in .github/workflows/check.yml).
// Entsperrt die App mit DATA_PASSPHRASE, klickt alle Bereiche und Tage durch und meldet Fehler.
// Ins Log kommen nur OK/Fehler und Anzahlen – keine Werte, Daten, Zonen, Sportarten oder Infekt-Angaben
// (das Log ist bei einem öffentlichen Repo für alle lesbar).
import { chromium } from 'playwright';

const url = process.env.SITE_URL;
const pass = process.env.DATA_PASSPHRASE;
const errors = [];

// Zusammenfassung fürs Log: nur Version, Ansicht, Status und Anzahlen
// (keine Zonen-Verteilung, keine Sportarten, kein Trainingsplan, keine Infekt-Tage, kein Zeitpunkt)
function summaryLine(s) {
  if (!s) return 'Zusammenfassung: keine (App nicht geladen).';
  const st = s.status || {};
  const parts = [`Version ${s.version}`, `Ansicht ${s.view}`, `Anmeldung ${st.auth || '–'}`, `Abruf ${st.sync || '–'}`, `${s.days || 0} Tage`];
  const counts = { Schlaf: s.sleep, Schlafphasen: s.levels, HRV: s.hrv, Ruhepuls: s.rhr, 'Puls-Verlauf': s.series, 'Stress-Verlauf': s.stressSeries, Recovery: s.recovery, Aktivitäten: s.acts };
  for (const [k, v] of Object.entries(counts)) if (Number.isFinite(v)) parts.push(`${k} ${v}`);
  if (Number.isFinite(s.coachContextChars)) parts.push(`Coach-Kontext ${s.coachContextChars} Zeichen`);
  return `Zusammenfassung: ${parts.join(', ')}.`;
}

const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 393, height: 852 }, isMobile: true, hasTouch: true, deviceScaleFactor: 1 });
const page = await ctx.newPage();
page.on('pageerror', (e) => errors.push(`Fehler: ${e.message} | ${(e.stack || '').split('\n').slice(1, 3).join(' | ').trim()}`));
page.on('console', (m) => {
  if (m.type() === 'error') errors.push(`Konsole: ${m.text()}`);
});

await page.goto(url + `?t=${Date.now()}`, { waitUntil: 'networkidle' });
await page.waitForSelector('#pass, .rings, .lock h1', { timeout: 30000 });
if (await page.$('#pass')) {
  await page.fill('#pass', pass);
  await page.click('button[type=submit]');
}
await page.waitForTimeout(3000);
await page.evaluate(() => window.__puls?.skipOnboarding?.());
const summary = await page.evaluate(() => window.__puls?.summary());
console.log(summaryLine(summary));

if (summary?.view === 'main') {
  if (!(summary.illnessDays > 0)) errors.push('Infekt-Modell rechnet nicht (keine Tage mit Wahrscheinlichkeit).');
  // Wochenleiste Tag für Tag in eine Richtung durchklicken, bis es nicht weitergeht
  const walk = async (dir) => {
    let steps = 0;
    for (; steps < 800; steps++) {
      const moved = await page.evaluate((d) => {
        const cells = [...document.querySelectorAll('.wd')];
        const on = cells.findIndex((c) => c.classList.contains('on'));
        const next = cells[on + d];
        if (!next) return false;
        next.click();
        return true;
      }, dir);
      if (!moved) break;
    }
    return steps;
  };
  for (const tab of ['heute', 'schlaf', 'recovery', 'belastung']) {
    await page.click(`#tabbar [data-tab=${tab}]`);
    const back = await walk(-1);
    const forward = await walk(1);
    console.log(`Bereich ${tab}: ${forward + 1} Tage geöffnet (${back} zurück, ${forward} vor)`);
  }
  // Essen: Ansicht öffnet ohne Fehler (Tagebuch liegt nur auf dem iPhone – im Test-Browser leer)
  await page.click('#tabbar [data-tab=essen]');
  console.log('Essen: ' + ((await page.$('.fd-hero')) ? 'Ansicht bereit' : 'fehlt'));
  if (!(await page.$('.fd-hero'))) errors.push('Essen-Ansicht fehlt.');
  // Barcode-Datenbank aus der App heraus erreichbar (CORS)? Nur Hinweis – ohne bleiben Claudes Werte.
  const off = await page.evaluate(async () => {
    try {
      const r = await fetch('https://world.openfoodfacts.org/api/v2/product/3017624010701.json?fields=product_name,nutriments');
      const j = await r.json();
      return j?.status === 1 && j.product?.nutriments?.['energy-kcal_100g'] != null ? 'erreichbar' : `Antwort ohne Nährwerte (${r.status})`;
    } catch (e) {
      return `nicht erreichbar (${e.name})`;
    }
  });
  console.log('Open Food Facts: ' + off);
  // Coach ist seit 5.22 kein Tab mehr, sondern der Sprechblasen-Knopf oben rechts (erster Treffer, egal wo er sitzt)
  await page.click('[data-tab=coach] >> nth=0');
  // Der Coach-Schlüssel liegt nur auf dem iPhone – im Test-Browser gibt es ihn nie
  console.log('Coach: ' + ((await page.$('#askbox')) ? 'Chat bereit' : 'im Test-Browser ohne Schlüssel (auf dem iPhone separat eingerichtet)'));
  await page.click('#tabbar [data-tab=recovery]');
  await page.click('[data-tab=trends] >> nth=0');
  await page.click('[data-act=back]');
  await page.click('[data-act=settings]');
  await page.click('[data-act=back]');
  await page.click('#tabbar [data-tab=heute]');
  // Rückfrage „Puls lernt dich kennen“: Antwort-Knopf muss reagieren (im Test-Browser nur „Weiß ich nicht mehr“)
  const askDate = await page.evaluate(() => document.querySelector('.illq [data-act=ill-skip]')?.dataset.date || null);
  if (askDate) {
    await page.click('.illq [data-act=ill-skip]');
    await page.waitForTimeout(400);
    const after = await page.evaluate(() => document.querySelector('.illq [data-act=ill-skip]')?.dataset.date || null);
    if (after === askDate) errors.push('Rückfrage „Puls lernt dich kennen“: Knopf reagiert nicht.');
  }
  // Ob gerade eine Rückfrage offen ist, bleibt aus dem Log (verrät einen möglichen Infekt)
  console.log('Rückfrage: OK');
  const cta = await page.$('[data-act=journal]');
  if (cta) {
    await cta.click();
    await page.click('.backdrop', { position: { x: 20, y: 20 } });
  }
  for (const key of ['recovery', 'strain', 'sleep']) {
    const b = await page.$(`[data-info=${key}]`);
    if (b) {
      await b.click();
      await page.click('.backdrop', { position: { x: 20, y: 20 } });
    }
  }
  // Karten, die wegen eines Fehlers ausgeblendet wurden: nur die Anzahl ins Log (Einzelheiten per „Diagnose senden“ in der App)
  const hidden = await page.evaluate(() => window.__puls?.summary?.().cardErrors || 0);
  if (hidden) errors.push(`${hidden}× eine Karte wegen eines Fehlers ausgeblendet.`);
} else {
  errors.push(`App zeigt keine Daten (Ansicht: ${summary?.view}${summary?.fault ? `, Fehlerart: ${summary.fault}` : ''})`);
}

await browser.close();

// Trainingskalender unter dem geheimen Link: erreichbar? Nur die Anzahl ins Log (keine Sportarten).
{
  const { createHmac } = await import('node:crypto');
  const token = createHmac('sha256', pass).update('puls-kalender-v1').digest('hex').slice(0, 24);
  const res = await fetch(new URL(`kal-${token}.ics`, url.endsWith('/') ? url : url + '/'), { cache: 'no-store' });
  if (!res.ok) {
    errors.push(`Trainingskalender nicht erreichbar (${res.status}).`);
  } else {
    const ics = await res.text();
    const n = (re) => (ics.match(re) || []).length;
    console.log(`Trainingskalender: OK, ${n(/BEGIN:VEVENT/g)} Einträge.`);
    if (!ics.startsWith('BEGIN:VCALENDAR')) errors.push('Trainingskalender: Datei ist kein Kalender.');
  }
}

// Widget-Datei: erreichbar und mit dem Widget-Schlüssel lesbar? Nur OK/Fehler ins Log (kein Datum, keine Felder).
{
  const { createHmac } = await import('node:crypto');
  const { openWidgetBox } = await import('../app/widget.js');
  const name = `w-${createHmac('sha256', pass).update('puls-widget-v1').digest('hex').slice(0, 24)}.json`;
  const res = await fetch(new URL(name, url.endsWith('/') ? url : url + '/'), { cache: 'no-store' });
  if (!res.ok) {
    errors.push(`Widget-Datei nicht erreichbar (${res.status}).`);
  } else {
    try {
      const w = openWidgetBox(await res.json(), createHmac('sha256', pass).update('puls-widget-key-v1').digest('hex'));
      if (!w?.date) errors.push('Widget-Datei ohne Stand.');
      else console.log('Widget: OK, lesbar.');
    } catch (e) {
      errors.push(`Widget-Datei nicht lesbar: ${e.message}`);
    }
  }
}

// Datendatei: lesbar (Format v1 ungepackt oder v2 gzip) und bei unveränderter Datei 304 ohne Inhalt?
// Ins Log nur Format, Größe in KB und OK/Fehler – keine Werte, keine Daten.
{
  const { isBox, openBox } = await import('../app/crypto.js');
  const dataUrl = new URL('data.enc.json', url.endsWith('/') ? url : url + '/');
  const res = await fetch(dataUrl, { cache: 'no-store' });
  if (!res.ok) {
    errors.push(`Datendatei nicht erreichbar (${res.status}).`);
  } else {
    const text = await res.text();
    let box = null;
    try {
      box = JSON.parse(text);
    } catch {
      box = null;
    }
    if (!isBox(box)) {
      errors.push('Datendatei hat nicht die Form der Datenbox.');
    } else {
      try {
        const { data } = await openBox(box, pass, null);
        if (!data?.days) errors.push('Datendatei ohne Tage.');
        else console.log(`Datendatei: OK, Format v${box.v}${box.z ? ` (${box.z})` : ''}, ${Math.round(text.length / 1024)} KB.`);
      } catch (e) {
        errors.push(`Datendatei nicht lesbar: ${e.message}`);
      }
      // Bedingter Abruf wie in der App (ETag/Last-Modified): unverändert → 304 ohne Inhalt. Nur Hinweis, kein Fehler.
      const etag = res.headers.get('etag');
      const lm = res.headers.get('last-modified');
      if (etag || lm) {
        const again = await fetch(dataUrl, { cache: 'no-store', headers: { ...(etag ? { 'If-None-Match': etag } : {}), ...(lm ? { 'If-Modified-Since': lm } : {}) } });
        const body = again.status === 304 ? (await again.arrayBuffer()).byteLength : null;
        console.log(again.status === 304 ? `Datendatei: unverändert → 304 (${body} Bytes Inhalt).` : `Hinweis: unverändert kam ${again.status} statt 304 (Datei hat sich evtl. gerade geändert).`);
      } else {
        console.log('Hinweis: Server schickt weder ETag noch Last-Modified – jeder Abruf lädt die ganze Datei.');
      }
    }
  }
}

if (errors.length) {
  console.log(`\n${errors.length} Problem(e):`);
  for (const e of [...new Set(errors)]) console.log(' - ' + e);
  process.exit(1);
}
console.log('\nAlles in Ordnung: keine Fehler.');
