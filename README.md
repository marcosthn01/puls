# Puls – dein Recovery-Coach für die Garmin Venu 4S

Eine private iPhone-App (Web-App für den Home-Bildschirm), die deine Garmin-Daten automatisch abholt
und so auswertet wie Whoop:

- **Recovery, Strain, Schlaf** als leuchtende Ringe, mit Tagesziel und Schlafplaner.
- **Eigener Schlaf-Score** (0–100) mit Beiträgern wie bei Oura: Dauer gegen deinen Bedarf, Effizienz,
  Unterbrechungen, Tief- und REM-Schlaf gegen deinen eigenen Schnitt, Regelmäßigkeit und Timing – der
  größte Abzug steht als Satz dabei. Dazu **Schlaf-Regelmäßigkeit (SRI)**, dein **Chronotyp** und
  dein **sozialer Jetlag** (Schlafmitte am Wochenende gegen unter der Woche).
- **Dein Bericht – wie beim Arzt, passend zur Uhrzeit:** Der KI-Coach schaut sich alle deine Werte an
  (Nacht, Tag bis jetzt, Trends der letzten Wochen, Morgen-Check, deine Angaben zu Ziel, Essen und Gesundheit)
  und schreibt je nach Tageszeit: **morgens** (4–11 Uhr) Nacht, Erholung und Plan für heute, **mittags**
  (11–15 Uhr) Bilanz des Vormittags und was noch ansteht, **nachmittags** (15–18 Uhr) Training und Essen bis
  zum Abend, **abends** (ab 18 Uhr) Tagesbilanz mit deinem Training, Schlafenszeit und Ausblick auf morgen –
  plus klare Hinweise, wann etwas ärztlich abgeklärt werden sollte. Ein neuer Bericht entsteht nur beim
  Öffnen in einer neuen Tageszeit oder nach einem neuen Training.
- **Essen wie bei Yazio/MyFitnessPal – nur per Foto:** Tab „Essen“ → Foto. Die Kamera läuft in der App –
  nichts landet in deiner Galerie. Schreiben musst du nichts; „Nachtragen“ ist für alles ohne Foto, auch im
  Nachhinein („hab mir noch einen Nachschlag geholt“ – Claude hängt es an die richtige Mahlzeit an).
  Datenquellen je Lebensmittel sichtbar: Nährwerttabelle vom Foto, Barcode → Open Food Facts (exakte
  Herstellerwerte) oder Lebensmitteltabelle (BLS/USDA-Werte). **Was koche ich?** – 3 Rezepte passend zu Zielen
  und dem, was heute noch fehlt; mit Kühlschrank-Foto aus dem, was da ist (mit Einkaufsliste), gekocht → ein Tipp
  trägt es als Mahlzeit ein.
  Claude erkennt jedes Lebensmittel, schätzt Portionen über Teller- und Besteckgröße, liest Nährwerttabellen
  und liefert Kalorien, Eiweiß, Kohlenhydrate, Fett, Ballaststoffe, Zucker, gesättigte Fette, Salz, Alkohol,
  Koffein, Obst & Gemüse, Getränkemenge und 10 Vitamine/Mineralstoffe – dazu ein Fazit und einen Tipp, der deine
  Ziele und den bisherigen Tag kennt. Unsicher? Dann stellt Claude genau eine Rückfrage – mit Antworten zum
  Antippen. Löschen geht ohne Nachfrage, dafür mit „Rückgängig“. Mengen lassen sich per
  Gramm korrigieren (rechnet alles neu) oder per Satz („nur die Hälfte“). Tages-Check mit Score (Eiweiß und
  Verteilung, Ballaststoffe, „5 am Tag“, Zucker < 10 %, Salz ≤ 6 g, Alkohol, Hochverarbeitetes, letzte Mahlzeit
  und Koffein vs. Schlafenszeit), Wochenansicht gegen dein Kalorienziel und – ab 14 Tagen je Gruppe – was spätes
  Essen, Alkohol, Zucker oder Eiweiß mit deiner Recovery und HRV in der Nacht danach machen. Coach und Bericht
  kennen dein Tagebuch. Fotos und Mahlzeiten bleiben auf dem iPhone (IndexedDB); ca. 2–4 Cent pro Foto mit Opus.
- **Ernährung heute:** Kalorien, Eiweiß, Kohlenhydrate, Fett und Getränke aus deiner Alltagsbasis (Garmin-Verbrauch
  ohne Training) plus Trainings-kcal, die Puls aus deinen Pulszonen rechnet (Keytel 2005), und deinem Ziel
  (abnehmen, Muskeln, Ausdauer …). Häufige Mahlzeiten und Favoriten trägst du mit einem Tipp ein (offline, ohne
  Claude), Wasser mit +250/+500 ml; die Karte „Deine Lücken diese Woche“ zeigt knappe Nährstoffe mit passenden
  Lebensmitteln.
- **Training heute:** Puls lernt aus deinen Garmin-Aktivitäten, was du trainierst (z. B. Gym im Push/Pull-Wechsel
  und Rad), und sagt dir jeden Tag konkret, was dran ist: „Rad · 75 Min., Puls um 138“ oder „Gym · Pull,
  −20 % Volumen, 2–3 Wdh. in Reserve“ – passend zu Recovery, HRV-Trend, Schlaf, Last und Infekt-Zeichen.
  Keine Zone-4-Intervalle, wenn du so etwas nie trainierst.
- **Sportart genau wie auf der Uhr:** Puls übernimmt die Sportart, die du auf der Garmin gewählt hast
  (Indoor-Rad bleibt Rad – auch wenn das Studio „Gym“ heißt), und zeigt alle Werte, die Garmin dazu misst:
  Leistung (Ø, normiert, max.), Trittfrequenz, Tempo/Pace, Höhenmeter, Zeit in Bewegung, Atmung,
  bei Kraft Sätze, Wiederholungen und die von der Uhr erkannten Übungen. Der Name einer Einheit zählt nur,
  wenn Garmin keine eindeutige Sportart liefert (z. B. „Fitnessgerät“).
- **Falsche Sportart auf der Uhr gestartet?** Puls merkt es (z. B. „Krafttraining“ mit nur 1 Satz in 33 Min.)
  und fragt nach – ein Tipp auf „Indoor-Rad“ korrigiert die Einheit überall (Tag, Woche, Trainingsplan,
  Kalender, Widget, Push, Coach). Jede Einheit lässt sich auch selbst ändern (Einheit antippen → „Falsche
  Sportart? Ändern“). Korrekturen in Garmin Connect der letzten 2 Wochen übernimmt Puls automatisch.
- **Lifestyle-Log wie ein Tagebuch:** Symbol-Knöpfe auf „Heute“ (Kaffee, Alkohol, spätes Essen, Handy im Bett,
  Stress, Sauna, Meditation, Kälte …) – antippen, wenn es passiert, Puls merkt sich die Uhrzeit. Danach zeigt
  Puls, wie jedes Verhalten deine Nacht verändert (HRV, Recovery, Ruhepuls, Tiefschlaf) – alle Verhalten in einem
  Modell, bereinigt um Training, Schlafdauer und Wochenende; „belastbar“ erst ab 5 Tagen mit und 5 ohne und einem
  klaren Ergebnis, sonst „Tendenz“. Dazu Restkoffein beim Einschlafen mit „Letzter Kaffee bis“ und Alkohol nach Menge. Beim Antippen kommt nur eine kurze Meldung mit „Rückgängig“;
  was das für heute Nacht bedeutet, zeigt Puls beim ersten Mal und jederzeit per langem Drücken auf das Symbol.
- **Bedienung:** Blätter schließt du per Wischen nach unten (oder Tippen daneben). Pfeile zeigen die Richtung
  eines Werts, die Farbe die Bewertung (grün besser, rot schlechter, grau unter 3 % Unterschied).
- **iPhone-Widgets** (Home- und Sperrbildschirm) über die kostenlose App Scriptable. Das große Widget
  zeigt alles auf einen Blick (drei Ringe, HRV, Ruhepuls, Schritte, Schlafbedarf, Training, Schlafenszeit,
  Woche Mo–So); der Sperrbildschirm zeigt runde Ringe (Parameter `recovery`/`schlaf`/`strain`) oder alle
  drei nebeneinander. Eingebaute Tests prüfen, ob ein Tippen Puls öffnen kann: direkt (inoffizieller
  `webapp://`-Weg von iOS – dann springen die Ringe in die Bereiche und Lifestyle-Knöpfe tragen direkt ein,
  `?tab=`, `?log=`, `?open=laufband`) oder über einen Kurzbefehl „Puls öffnen“ (App öffnen → Puls).
  Sonst zeigt ein Tippen die große Ansicht in Scriptable.
  Die Widget-Datei ist verschlüsselt (Schlüssel aus deinem Daten-Passwort); Code zum Kopieren und
  Anleitung unter Einstellungen → iPhone-Widgets.
- **Trainingswoche & Kalender:** Auf „Heute“ siehst du Mo–So, an welchen Tagen du was trainiert hast
  (Push, Pull, Rad …) und wie viele Trainings es diese Woche sind; der Monatskalender unter Trends
  zeigt Recovery und Training zusammen.
- **„Heute“ nach Tageszeit:** Morgens stehen Morgen-Check, Bericht und Training oben, tagsüber Training
  und Lifestyle, abends Rückblick und Schlafenszeit. Rückfragen, Infekt-Warnung und ein neuer Bericht
  stehen immer ganz oben. Kennzahlen (4–6 wählbar, „Alle Werte“ zum Aufklappen), Ernährung als eine
  Zeile, Trainingswoche, Wochenziele und Laufband zum Aufklappen. „Heute bearbeiten“ (ganz unten)
  blendet Karten ein und aus und sortiert sie – gespeichert nur auf dem Gerät.
- **Trainingskalender für Google/Apple:** Jedes Training landet automatisch als ganztägiges Ereignis
  („Push“, „Pull“, „Cardio · Indoor-Rad“, „Cardio · Rennrad“) in einem abonnierbaren Kalender (geheimer Link unter Einstellungen →
  Trainingskalender, ohne Gesundheitswerte). Push/Pull: einmal in der App antippen, Puls ergänzt den Rest
  im Wechsel.
- **Infekt-Frühwarnung, die dich kennenlernt** ([`infekt.js`](app/infekt.js)): Jede Nacht rechnet Puls
  aus Ruhepuls, HRV, Atemfrequenz, Hauttemperatur und Sauerstoff (gegen deine robuste Basis, zwei Nächte
  zusammen) die Wahrscheinlichkeit, dass in den nächsten 3 Tagen ein Infekt beginnt.
  - **Startwissen aus Studien** (Alavi 2022, Mishra 2020, Grzesiak 2021, Natarajan 2020/21, Quer 2021;
    Anfälligkeit: Prather 2015 Schlaf, Gabbett 2016 Lastspitzen) – als Bayes-Modell.
  - **Lernt aus deinen Infekten** („krank“ im Morgen-Check, „Ich fühle mich angeschlagen“, nachgetragen,
    auf Nachfrage bestätigt oder als „Krank“-Termin im **Google Kalender** – über die private iCal-Adresse,
    die verschlüsselt beim Abruf liegt; einmalige Importe gehen verschlüsselt mit dem öffentlichen
    Import-Schlüssel `import-key.json`, X25519 + AES-GCM): welche Signale bei *dir* wie stark anschlagen, wie oft du krank wirst.
    Fragt nach auffälligen Phasen („Warst du da krank?“) – jedes Nein zeigt, was nur ein Ausreißer war.
  - **Rechnet Störfaktoren heraus:** Alkohol, Reisen, harte Trainingstage – mit deiner gemessenen Wirkung.
  - **Erinnert sich:** „So sah es einen Tag vor deinem Infekt im Oktober aus.“
  - **Prüft sich selbst:** Rückblick ohne den jeweiligen Infekt (Treffer, Vorlauf, Fehlalarme) und eine
    persönlich eingestellte Warnschwelle. Ab „erhöht“ nie „voll erholt“, morgens eine Warnung mit
    Wahrscheinlichkeit. Deine Angaben gehen verschlüsselt zum Abruf, damit die Morgen-Push dasselbe
    Modell nutzt. Eine Schätzung, keine Diagnose.
- **Gesundheits-Check:** deine letzten 7 Tage gegen deine eigenen 2 Monate davor (Ruhepuls, HRV,
  Atmung, Schlaf), dazu Schlafrhythmus (SRI), Blutsauerstoff, Hauttemperatur, Bewegung und Schritte gegen
  feste Richtwerte – wie ein Arzt auf Trends schaut.
- **KI-Coach im Chat** (Claude): „Wie bin ich heute drauf?“, „Mach mir einen Trainingsplan“ – er kennt
  deine Daten, schlägt einzelne Tage nach und kann Morgen-Check und Einstellungen für dich eintragen.
  Die Sprechblase oben rechts öffnet ihn von überall; Vorschläge passen zu deinem Tag (rote Zone,
  Schlafschuld, Infekt-Risiko, noch nichts gegessen), nach jeder Antwort kommen zwei Folgefragen, und
  „Frag den Coach“ in Recovery, Schlaf, Strain und Essen öffnet ihn mit einer passenden Frage.
  Trends erreichst du mit einem Tipp über das Kurven-Symbol oben links auf Heute und Recovery.
- **Immer aktuell:** Beim Öffnen zeigt Puls sofort den letzten Stand und holt im Hintergrund frische
  Daten von Garmin (ca. 1 Minute, mit sichtbarem Fortschritt). Fehlt morgens die Nacht noch, wartet
  die Morgenwache darauf und holt sie, sobald sie bei Garmin ist – auch bei geschlossener App.
- **Benachrichtigungen** (jede einzeln abschaltbar, je höchstens einmal am Tag):
  - **Morgenbericht**, sobald die Nacht da ist (ab 4 Uhr): Recovery, Schlaf mit Schlaf-Score, HRV und Ruhepuls gegenüber
    deinem Normalbereich, auffällige Körperwerte mit möglicher Ursache („passt zu Alkohol gestern“), Training
    für heute, Schlafenszeit (bei Infekt-Zeichen als Frühwarnung).
    Kommt die Nacht erst nach 11 Uhr an, gibt es eine Kurzfassung – meist in der Mittags-Nachricht
  - mittags: „Erst 1.200 Schritte – sonst bist du um diese Zeit bei etwa 2.600“ (gegen den Median
    gleicher Wochentage der letzten 6 Wochen, erst unter 60 %) oder „Stress seit einer Stunde erhöht“
    (Uhr-Skala: ab 51 erhöht, ab 76 hoch, und mindestens 15 über deinem Normalwert zu dieser Uhrzeit;
    Zeiten mit Bewegung zählen nicht) – höchstens 3-mal in 7 Tagen
  - nachmittags (14–18:30 Uhr): wie viele Minuten bis zum Trainingsziel fehlen, oder „Ziel erreicht“
  - früher Abend: „Noch 2.600 Schritte bis zu deinem Ziel“ oder „Schrittziel geschafft“
  - **Abendbericht** (20–22:30 Uhr): dein Training mit Sportart und Messwerten laut Garmin, Strain gegenüber
    dem Ziel, Schritte, Stress und wann du ins Bett solltest – Tippen öffnet den ausführlichen Abendbericht
  - abends: Erinnerung zum Schlafengehen
  - freitags: fehlende Intensitätsminuten der Woche · sonntags: Wochenbericht
  - nach dem Walking-Pad: kurze Bestätigung mit deinen Schritten heute
  - am 1. des Monats (8–21 Uhr): **Monatsrückblick** auf den Vormonat · ab 1. Dezember einmal der Hinweis
    auf deinen **Jahresrückblick** (beides unter „Monat & Jahr“ abschaltbar)
  - Jede Nachricht hat ein Zeitfenster: Lässt GitHub einen geplanten Lauf aus, holt der nächste Lauf im
    Fenster sie nach (frisch gerechnet, nie veraltet). Ist mehreres auf einmal fällig, kommt **eine**
    Nachricht. Hast du Puls gerade offen, wird nur still abgehakt; Code-Änderungen schicken nichts.
- **Morgen-Check** (wie das Whoop-Journal) mit gemessenem Effekt, z. B. „Alkohol: −14 % Recovery“. Oben
  freiwillig drei Ein-Tipp-Reihen 1–5: Energie, Muskelkater (Brust/Schulter, Rücken, Beine) und Stimmung –
  sie steuern „Training heute“ (z. B. Muskelkater Brust ab 4 → Pull statt Push) und die Karte
  **Gefühl vs. Recovery** (30 Tage, wie oft beides übereinstimmt).
- **Anstrengung nach jeder Einheit** („Wie hart war Pull? 1–10“, bis 36 Std. danach): Beim Gym zählt
  das Größere aus Puls-TRIMP und Anstrengung × Minuten (geeicht an deinen Radfahrten) – der Puls
  unterschätzt Krafttraining. Ohne Angabe schätzt Puls sie aus Sätzen und Wiederholungen.
- **Körperwerte** (HRV, Ruhepuls, Atmung, SpO₂, Hauttemperatur): je Wert die letzten 7 Nächte in deinem
  eigenen Normalbereich; bei Ausreißern nennt Puls, was am Vortag dazu passt (Alkohol, Sauna, spätes Essen,
  Reisen, harter Trainingstag). **Stress** (Uhr-Messung aus der HRV) im Tagesverlauf, **Puls-Alter** (wie
  Whoops Healthspan), **Trainingslast**, **Wochenbericht** (Urteil aus denselben Werten wie die Tabelle) und
  **Kalender**.
- **Rückblicke:** Auf Heute die 3 auffälligsten **Highlights** (Woche gegen Vorwoche, 30 Tage gegen die 30
  davor, Bestwerte, Serien – höchstens eins davon negativ). In Trends die **Langzeit-Trends** (letzte 3 Monate
  gegen das Jahr, ab 180 Tagen Daten; deutlich ab einem halben Streuungsmaß der Wochenschnitte), der
  **Monatsrückblick** mit Archiv und ab 1. Dezember **„Dein <Jahr>“** zum Durchwischen (bei kürzeren Daten
  ehrlich „seit <Monat>“). Teilen nur auf deinen Tipp, als Bild ohne Gesundheits-Rohwerte; das Fazit vom
  Coach nur auf Knopfdruck. Verläufe auch über 6 Monate, 1 Jahr und alles (als Wochen- bzw. Monatsschnitte).
- **Cardio-Fitness** (VO₂max, von Puls selbst geschätzt): aus gleichmäßigen Fahrten mit Leistungsmesser
  (Puls gegen Watt, verlängert bis zum Max-Puls, ACSM), aus Läufen und zügigen Touren mit GPS – sonst als
  grobe Schätzung (Uth bzw. HUNT-Modell mit Taille). Mit Spanne, Stufe für Alter und Geschlecht (FRIEND),
  Fitness-Alter und Trend über 90 Tage. Braucht dein Gewicht (Einstellungen → Über dich).
- **Puls-Alter nach Studien-Risiken:** Cardio-Fitness, Ruhepuls, Schritte, Schlafdauer, Schlafrhythmus und
  Krafttraining zählen so viel, wie sie in großen Studien das Sterberisiko verändern (Gompertz: 11,5 × ln(Risiko),
  gedämpft, je Faktor höchstens ±5 Jahre). Tempo des Alterns als Theil-Sen-Steigung über 90 Tage (geviertelt).
- Einfache Bedienung: kurze Einführung beim ersten Start, (i)-Knöpfe erklären jeden Wert.

Die Berechnungen stehen in der App unter **Einstellungen → So rechnet Puls** und im Code in
[`app/engine.js`](app/engine.js).

## So funktioniert's

```
Venu 4S ──► Garmin-Connect-App ──► Garmin-Cloud
                                       │  GitHub Actions holt die Daten:
                                       │  beim Öffnen der App + morgens bis die Nacht da ist
                                       ▼
                 data.enc.json (gepackt, AES-256 verschlüsselt) auf GitHub Pages
                                       │
                                       ▼
                     Puls auf dem iPhone: entschlüsselt und rechnet auf dem Gerät
```

- Kein Server und keine Kosten: alles läuft kostenlos über GitHub.
- Deine Gesundheitsdaten liegen nur **verschlüsselt** im Netz. Entschlüsselt werden sie nur auf
  deinem iPhone, mit deinem Daten-Passwort.
- Garmin-Login und Daten-Passwort liegen als GitHub-Secrets im Repo. Im Log stehen nur Anzahlen und
  OK/Fehler – keine Werte, Daten, Zonen, Sportarten oder Arten von Benachrichtigungen.
- Bei einem öffentlichen Repo sieht aber jeder, **wann** die Läufe starten und wie lange sie dauern.
  Daraus lässt sich ungefähr ablesen, wann du die App öffnest und wann morgens deine Nacht bei Garmin
  ankommt (also grob deine Aufwachzeit).

## Einrichtung (ca. 15 Minuten, geht komplett am iPhone)

### 1. Eigenes Repo `puls` anlegen

1. Auf <https://github.com/new>:
   - Name `puls` eintragen,
   - **Public** wählen,
   - nichts weiter ankreuzen,
   - „Create repository“ tippen.
2. Claude Bescheid geben, dann kommt der Code dort hinein.

Warum öffentlich? GitHub Pages ist nur für öffentliche Repos kostenlos.

- Öffentlich sind nur der App-Code und die verschlüsselte Datendatei.
- Ohne dein Passwort ist die Datei nur Datensalat.

### 2. Drei Secrets anlegen

Im Repo: **Settings → Secrets and variables → Actions → New repository secret**

| Name | Inhalt |
|---|---|
| `GARMIN_EMAIL` | deine Garmin-Connect-E-Mail |
| `GARMIN_PASSWORD` | dein Garmin-Connect-Passwort |
| `DATA_PASSPHRASE` | ein **neues** Passwort nur für Puls (mind. 10 Zeichen, z. B. vier zufällige Wörter) |

Merk dir `DATA_PASSPHRASE`, du gibst es einmal in der App ein.

### 3. GitHub Pages einschalten

**Settings → Pages → Build and deployment → Source: „GitHub Actions“**.

### 4. Ersten Sync starten

**Actions → „Puls Sync“ → Run workflow → Run workflow**.

- Beim ersten Mal holt er die letzten 90 Tage. Das dauert ca. 3–6 Minuten.
- Dadurch sind die Auswertungen von Anfang an persönlich.

Falls Garmin einen **Bestätigungscode** schickt (E-Mail):

1. Den Lauf noch einmal starten.
2. Den Code ins Feld „Garmin-Bestätigungscode“ eintragen.
3. Das muss innerhalb von 30 Minuten passieren.

Danach merkt sich der Sync die Anmeldung.

Mit Passwort meldet sich Puls nur beim allerersten Lauf oder auf deinen ausdrücklichen Wunsch an
(Run workflow, im Feld „source“: `login`). Automatische Läufe tun das nie – so schickt Garmin keine
ungewollten Codes und sperrt dein Konto nicht.

### 5. App auf den Home-Bildschirm

1. In **Safari** <https://marcosthn01.github.io/puls/> öffnen.
2. Teilen-Symbol → **„Zum Home-Bildschirm“**.
3. Puls vom Home-Bildschirm starten und `DATA_PASSPHRASE` eingeben.

Das Passwort bleibt nur auf diesem iPhone gespeichert. Mit „Demo-Daten ansehen“ kannst du die App
schon vor dem ersten Sync ausprobieren.

### 6. In der App: „Puls fertig einrichten“

Auf der Startseite steht eine Karte mit drei Punkten. Jeder Punkt führt dich Schritt für Schritt durch:

1. **Automatisch aktualisieren** (2 Min., wichtig): Ein vorausgefüllter GitHub-Link erstellt einen
   Schlüssel, der nur den Abruf starten darf. Bei „Repository access“ → „Only select repositories“ →
   `puls`. Ohne diesen Schlüssel kann Puls keine neuen Daten holen.
2. **KI-Coach** (3 Min.): Schlüssel in der [Claude-Konsole](https://console.anthropic.com/settings/keys)
   erstellen, etwas Guthaben aufladen (eine Frage kostet ca. 2–4 Cent), in Puls einfügen.
   Der Coach nutzt standardmäßig Claude Opus 5.5; in den Einstellungen kannst du ein günstigeres
   Modell wählen. Das API-Guthaben ist getrennt vom Claude-Abo: Max und Ultra enthalten jeden Monat
   Guthaben, Pro nicht.
   **KI-Funktionen** (Einstellungen → Einrichtung) haben drei Modi, jederzeit umschaltbar; der Schlüssel
   bleibt immer gespeichert:
   - **Direkt**: mit dem Schlüssel, alles automatisch (auch der Tagesbericht). Für Max/Ultra oder mit
     aufgeladenem Guthaben.
   - **Claude-App**: mit dem Abo, auch Pro. Puls kopiert die Anfrage mit deinen Daten, du fügst sie in
     der Claude-App ein (beim Essen mit Foto) und Claudes Antwort wieder in Puls. Mahlzeit, Bericht,
     Rezepte und Jahres-Fazit landen dann genau wie im Modus „Direkt“ in der App; Coach-Fragen
     beantwortet Claude direkt in der Claude-App. Der Tagesbericht kommt hier auf Knopfdruck.
   - **Aus**: Puls fragt Claude nicht und zeigt dazu keine Fehler.
3. **Benachrichtigungen**: „Erlauben“ tippen. Klappt nur, wenn Puls vom Home-Bildschirm geöffnet ist.
   Welche du bekommst, wählst du danach unter Einstellungen → Benachrichtigungen. Damit sie pünktlich
   kommen, dort auch **Pünktlicher mit Kurzbefehl** einrichten (siehe „Gut zu wissen“).

Beide Schlüssel bleiben nur auf deinem iPhone gespeichert.

## Walking-Pad (PitPat) – optional

Am Schreibtisch zählt die Uhr kaum Schritte, weil der Arm still bleibt. Zwei Wege:

- **Von Hand (klappt immer):** Heute → **Laufband** → Kilometer und Minuten aus PitPat abtippen.
  Puls rechnet mit deiner Schrittlänge in Schritte um – aus Garmins Tagesdistanz ÷ Schritten der
  letzten 30 Tage, ans Tempo angepasst (langsamer = kürzere Schritte). Der Eintrag geht über den
  Abruf ([`walkpad.py`](sync/walkpad.py)); bis er in den Daten steht, schickt die App ihn bei jedem
  Abruf erneut mit.
- **Automatisch:** PitPat → Apple Health → iPhone-Kurzbefehl → Puls. Geht nur, wenn PitPat in
  Apple Health schreibt (Health → Profilbild → Apps → PitPat). Der Kurzbefehl kann Schritte oder
  „Gehen- und Laufdistanz“ mit `km` schicken. Anleitung mit Kopier-Knöpfen: Einstellungen →
  **Walking-Pad (PitPat)**.

- Doppelt zählt nichts: Puls zieht ab, was die Uhr in derselben Zeit schon gezählt hat
  (aus Garmins 15-Minuten-Schritten), und addiert nur den Rest.
- Die Schritte erscheinen unter Heute → Aktivitäten, zählen für Schrittziel, Benachrichtigungen,
  Statistiken und den Coach. Nach dem Laufen kommt auf Wunsch eine kurze Bestätigung.
- **Auf der Uhr selbst** und in Garmin Connect erscheinen sie nicht: Garmin übernimmt keine
  Schritte von anderen Apps in die Tagessumme.

## Gut zu wissen

- **Garmin liefert nur Messwerte, die Auswertung macht Puls:** übernommen werden Puls, HRV, Atmung,
  Hauttemperatur, SpO₂, Schlafphasen, Schritte, Aktivitäten (Dauer, Puls) und der Stresswert der Uhr
  (aus der HRV gemessen). Garmins eigene Bewertungen – Body Battery, Training Readiness, Trainingszustand,
  Garmins Schlaf-Score, HRV-Status und -Normalband, Trainingseffekt und -last, VO₂max-Schätzung, Laktatschwelle,
  Trainingsvorschläge – nutzt Puls bewusst **nicht** und speichert sie auch nicht (ältere Daten räumt der
  nächste Abruf einmalig auf). Bis 5 eigene Nächte da sind, zeigt die HRV „lernt noch“ und die Recovery
  stützt sich bis dahin auf den Schlaf.
  Recovery, Strain, Schlaf-Score, Schlafbedarf, Trainings-Empfehlung, Infekt-Modell, Cardio-Fitness, Puls-Alter und Lifestyle-Einflüsse
  rechnet Puls selbst; der KI-Coach (Claude) wertet auf dieser Grundlage aus.

- **Dein ganzer Verlauf seit Tag 1:** Der erste Abruf holt 90 Tage. Ältere Tage lädt ein Start von
  „Puls Sync“ mit `history` (z. B. 60) in Etappen nach – jede Etappe wird veröffentlicht und startet die
  nächste, bis 3 Wochen am Stück keine Uhr-Daten mehr kommen (= erster Tag deiner Uhr). Gespeichert
  werden bis zu 2 Jahre; ältere Tage kompakt (Schlaf, HRV, Ruhepuls, Tageswerte, Aktivitäten).

- **Daten kommen über die Garmin-Connect-App in die Cloud.**
  - Die Uhr synchronisiert im Hintergrund.
  - Morgens hilft es, Garmin Connect kurz zu öffnen.
  - Danach die Puls-App öffnen: Sie lädt beim Öffnen automatisch neu.
- **Wann abgerufen wird:** beim Öffnen der App; mit Benachrichtigungen zusätzlich, wenn eine Nachricht
  fällig ist. Geplant ist alle 30 Minuten ein kurzer Lauf; ohne Anlass endet er nach Sekunden, ohne
  Garmin zu fragen. GitHub startet geplante Läufe aber oft später oder lässt sie ganz aus (oft laufen
  nur 2–5 am Tag) – zuverlässiger ist der Kurzbefehl unten.
- **Morgenwache** ([`wache.yml`](.github/workflows/wache.yml)): Fehlt zwischen 4 und 12:30 Uhr die Nacht
  noch, startet der geplante Lauf die Wache statt eines vollen Abrufs (findet die App sie beim Öffnen
  nicht, ebenso). Die Wache prüft alle 3 Minuten bei Garmin (eine kleine Anfrage, nur mit gespeicherten
  Tokens). Sobald die Nacht da ist, startet sie den Abruf – dann kommt der Morgenbericht.
- **Pünktlicher mit Kurzbefehl** (optional, empfohlen): Eine iOS-Automation stößt Puls zu festen Zeiten
  an, z. B. um 7, 12, 16 und 21 Uhr. Puls entscheidet dann wie bei einem geplanten Lauf, ob etwas fällig
  ist (morgens ohne Nacht: Morgenwache). Einrichten musst du ihn selbst, er braucht deinen
  GitHub-Schlüssel – Anleitung mit Kopier-Knöpfen in der App unter Einstellungen → Benachrichtigungen →
  **Pünktlicher mit Kurzbefehl**:
  1. Kurzbefehle → **+** → Name **Puls anstoßen** → Aktion **Inhalte von URL abrufen** mit
     `https://api.github.com/repos/DEIN-NAME/puls/actions/workflows/sync.yml/dispatches`.
  2. Methode **POST**, Header **Authorization** = `Bearer <dein GitHub-Schlüssel>`, Haupttext JSON:
     `ref` = `main`, Wörterbuch `inputs` mit `source` = `plan`.
  3. Kurzbefehle → **Automation** → **+** → **Tageszeit** → 07:00, täglich → **Sofort ausführen** →
     **Puls anstoßen**. Dasselbe für 12:00, 16:00 und 21:00.
- **Schneller Start:** Die App-Dateien kommen aus dem Speicher des iPhones; die Daten wartet Puls
  höchstens 2,5 Sekunden aus dem Netz ab, sonst zeigt es erst den letzten Stand und lädt gleich nach.
- **Offline und Störungen:** Ohne Netz, bei Server-Fehlern oder einer WLAN-Anmeldeseite zeigt Puls den
  letzten guten Stand mit einem Hinweis samt Grund (z. B. „Offline · letzter Stand von 14:05“) und lädt
  von selbst nach, sobald es wieder geht. Gespeichert wird nur eine echte Datenbox – eine Fehlerseite
  ersetzt nie deine Daten. Gibt es noch keinen Stand oder sind die Daten beschädigt, erscheint eine
  Fehlerseite mit „Erneut versuchen“ und „Diagnose senden“ (technische Angaben ohne Gesundheitswerte,
  zum Weiterschicken).
- **Updates:** Eine neue Version lädt Puls nie mitten in einer Eingabe, Foto-Analyse oder Coach-Antwort.
  Dann erscheint oben „Neue Version – tippen zum Laden“; sonst kommt sie beim nächsten Wechsel aus der App.
- **Inoffizielle Schnittstelle:**
  - Garmin bietet Privatleuten keine offizielle API an.
  - Puls nutzt die Bibliothek [`garminconnect`](https://github.com/cyberjunky/python-garminconnect).
  - Ändert Garmin den Login, kann der Sync ein paar Tage ausfallen.
  - Neue Versionen der Bibliothek werden automatisch genutzt (`sync/requirements.txt`).
- **Fehlschläge:**
  - GitHub schickt dir eine E-Mail, wenn ein Sync fehlschlägt.
  - Die App zeigt dann oben einen Hinweis und weiter den letzten Stand.
- **Was nur auf dem iPhone liegt:** Morgen-Check und Lifestyle, Profil, Ziele, Einstellungen,
  Infekt-Angaben, eigene Fragen und das Essen mit Fotos. Ausnahme: deine Anstrengung je Einheit reist
  verschlüsselt mit jedem Abruf mit, damit der Abendbericht sie nennen kann (nur im verschlüsselten
  Push-Zustand gespeichert). Puls bittet das iPhone, diesen Speicher nicht
  von selbst zu räumen (Einstellungen: „Speicher … · dauerhaft ja/nein“). Unter Einstellungen →
  **Komplett-Backup** sicherst du alles in eine Datei, verschlüsselt mit deinem Daten-Passwort (z. B. in
  „Dateien“ oder iCloud Drive). Puls lädt sie nirgends hoch. „Einspielen“ führt zusammen: Was schon auf
  dem iPhone ist, bleibt, das Backup ergänzt nur, was fehlt.
- **Kein Medizinprodukt.** Bei Beschwerden zum Arzt.

## Fehlerbehebung

| Problem | Lösung |
|---|---|
| App zeigt „Noch keine Daten“ | Ist der erste Sync durchgelaufen (Actions-Tab, grüner Haken)? Ist Pages auf „GitHub Actions“ gestellt? |
| Sync rot: „DATA_PASSPHRASE fehlt“ | Secret anlegen (Schritt 2), mind. 10 Zeichen. |
| Sync rot: „Garmin-Login fehlgeschlagen“ | E-Mail und Passwort in den Secrets prüfen. Danach pausiert Puls neue Logins 6 Std. (Schutz vor einer Kontosperre), dann Run workflow mit `login` im Feld „source“. |
| Sync rot: „Bestätigungscode“ | Run workflow mit dem Code aus der Garmin-E-Mail (oder in der App unter Mehr). |
| Sync rot: „Anmeldung abgelaufen“ | Run workflow mit `login` im Feld „source“ – Puls meldet sich dann mit E-Mail und Passwort neu an. |
| Sync rot: „Bisherige Daten nicht ladbar“ | Puls überschreibt dann nichts und veröffentlicht nichts. Meist klappt der nächste Lauf. Nach einem Wechsel von `DATA_PASSPHRASE`: das alte wieder eintragen – oder bewusst neu anfangen mit Run workflow und Haken bei „Alle Tage neu von Garmin laden“ (der bisherige Verlauf ist dann weg). |
| Sync rot: „SICHERHEITSNETZ“ | Die neuen Daten hätten viel Verlauf verloren – Puls hat sie nicht gespeichert. Der alte Stand bleibt online. |
| App fragt plötzlich wieder nach dem Passwort | `DATA_PASSPHRASE` wurde geändert – neues Passwort eingeben. |
| Werte wirken falsch | Unter **Mehr** Max-Puls, Schlafbedarf und Weckzeit prüfen bzw. selbst setzen. |
| Alles neu laden | Run workflow mit Haken bei „Alle Tage neu von Garmin laden“. |
| Benachrichtigungen kommen spät oder gar nicht | GitHub lässt geplante Läufe oft aus. Einstellungen → Benachrichtigungen → **Pünktlicher mit Kurzbefehl** einrichten (z. B. 7, 12, 16 und 21 Uhr). Hast du Puls gerade offen, kommt nichts – das hakt Puls still ab. |

## Aufbau

```
app/          Web-App (ohne Build-Schritt, ohne externe Bibliotheken)
  engine.js   Auswertung: Recovery, Strain, Schlafbedarf, Schlaf-Score, SRI, Puls-Alter, Coach-Kontext
  app.js      Oberfläche
  heute.js    Aufbau von „Heute“: Tageszeit, eigene Anordnung, Hinweise ohne Doppelungen
  ui.js       Anzeige-Regeln: Pfeil = Richtung, Farbe = Bewertung (unter 3 % grau), Zahl+Einheit ohne Umbruch, Wisch-Geste
  sport.js    Sportarten wie auf der Garmin-Uhr + alle Messwerte je Einheit
  food.js     Essens-Tagebuch: Nährwerte, Tages-Check, Woche, Zusammenhang mit Recovery
  coach.js    KI-Coach (Claude, Werkzeuge, Chat-Verlauf, Bericht je Tageszeit)
  vendor/     Anthropic-SDK als Browser-Datei
  charts.js   Diagramme (SVG)
  crypto.js   Entschlüsselung (WebCrypto)
  backup.js   Komplett-Backup und Essens-Notspeicher zusammenführen
  demo.js     Beispieldaten
  sw.js       Offline-Fähigkeit
sync/         Garmin-Abruf (Python 3.12+)
  puls_sync.py    Ablauf: laden, abrufen, verdichten, verschlüsseln
  garmin_auth.py  Login inkl. Bestätigungscode und Token-Erneuerung
  garmin_data.py  Garmin-Antworten → kompaktes Tagesformat
  crypto_box.py   gzip + AES-256-GCM + PBKDF2 (Format v2; liest auch v1 – die App braucht dafür iOS 16.4 oder neuer)
  notify.mjs      Benachrichtigungen (Web Push)
  package.json, package-lock.json   web-push mit fest gepinnten Unterpaketen (npm ci ohne Secrets)
  walkpad.py      Walking-Pad-Schritte vom iPhone-Kurzbefehl (ohne Doppelzählung)
tests/        pytest (Sync), node --test (Auswertung, Coach, Benachrichtigungen), live_check.mjs
.github/workflows/sync.yml   Zeitplan, Sync, Benachrichtigungen, Veröffentlichung
.github/workflows/check.yml  Selbsttest der echten App
```

Lokal ausprobieren:

```bash
cd app && python3 -m http.server 8000   # http://localhost:8000 → „Demo-Daten ansehen“
pip install -r sync/requirements.txt pytest pyyaml && python -m pytest tests
node --test tests/*.test.mjs
```

## Design

Zwei Darstellungen, umschaltbar unter **Einstellungen → Darstellung**:

- **Premium** (Standard): ruhiges, tiefschwarzes Design im Stil von Whoop und Apple. Flache Karten,
  drei Ringe, viel Schwarz. Bewegung gibt es nur in den Emblemen: Die Kugeln in den Ringen und beim
  Puls-Alter haben ein feines, sich drehendes Drahtgitter mit einer langsamen Lichtlinie, und um
  die Ringe dreht sich eine hauchdünne Skala wie eine Uhren-Lünette.
- **Sci-Fi**: volles HUD mit Systemstart, Partikel-Hintergrund, Hologramm-Rahmen, Messwerten neben
  den großen Ringen, EKG-Linie und Lichteffekten.

Alles pausiert im Hintergrund und außerhalb des Bildschirms. Bei „Bewegung reduzieren“ bleibt es still.

Schrift für Zahlen und Überschriften: Barlow Condensed (SIL Open Font License, siehe
[`app/fonts/OFL-Barlow.txt`](app/fonts/OFL-Barlow.txt)). Datenschilder in der Systemschrift
`ui-monospace`. Code der Effekte: [`app/hud.js`](app/hud.js).
