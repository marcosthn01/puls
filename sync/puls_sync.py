#!/usr/bin/env python3
"""Puls-Sync: holt deine Garmin-Daten, verdichtet sie und legt sie verschlüsselt ab.

Läuft automatisch in GitHub Actions (siehe .github/workflows/sync.yml).
Im Log stehen nie Gesundheitswerte oder Zugangsdaten – nur Anzahlen.

Lokal testen (Python 3.12+):
    pip install -r sync/requirements.txt
    DATA_PASSPHRASE=... GARMIN_EMAIL=... GARMIN_PASSWORD=... python sync/puls_sync.py
"""

from __future__ import annotations

import argparse
import base64
import datetime as dt
import json
import os
import re
import sys
import time
import traceback
import urllib.error
import urllib.request
from pathlib import Path
from typing import Any, Callable
from zoneinfo import ZoneInfo

sys.path.insert(0, str(Path(__file__).resolve().parent))

import crypto_box  # noqa: E402
from crypto_box import CryptoError, box_salt, check_passphrase, decrypt_json, encrypt_json, import_key, import_public, open_import  # noqa: E402
from garmin_auth import (  # noqa: E402
    LOGIN_BLOCK_H,
    MFA_FLAG,
    PENDING_FILE,
    AuthProblem,
    GarminUnavailable,
    MfaRequired,
    connect,
    error_class,
    save_tokens,
    write_atomic,
)
from garmin_data import (  # noqa: E402
    GARMIN_RATING_KEY,
    normalize_activity,
    normalize_stress,
    normalize_heart,
    normalize_hrv,
    normalize_profile,
    normalize_sleep,
    normalize_stats,
    normalize_steps,
    schema_of,
    strip_details,
    watch_sync,
)
import kalender  # noqa: E402
import walkpad  # noqa: E402

STORE_VERSION = 1
STORE_FILE = "data.enc.json"
DETAIL_DAYS = 14
STEPS_DAYS = 42  # Schritte je 15 Min. 6 Wochen lang: daraus rechnet der Mittags-Hinweis „sonst um diese Zeit“
MAX_DAYS = 730
REFRESH_DAYS = 3
REPAIR_WINDOW = 30
REPAIR_MAX = 5  # höchstens so viele Tage je Lauf nachholen
REPAIR_TRIES = 3  # je Tag höchstens so oft (Nächte ohne Uhr gibt es wirklich)
HISTORY_CHUNK = 60  # ältere Tage je Lauf beim Nachladen des Verlaufs
HISTORY_EMPTY_STOP = 21  # so viele Tage ohne Uhr-Daten am Stück = Anfang erreicht
PAUSE_S = 0.35
LOAD_TRIES = 3  # bisherige Daten: so oft versuchen, bevor der Lauf abbricht
LOAD_BACKOFF_S = (10, 30)
GUARD_SHARE = 0.8  # Sicherheitsnetz: weniger als 80 % der bisherigen Tage → nicht speichern

FAILED = object()


def log(msg: str) -> None:
    print(msg, flush=True)


def event_inputs() -> dict[str, Any]:
    """Eingaben eines manuellen Starts direkt aus der Event-Datei lesen.

    So taucht der Garmin-Code nirgends in Umgebungsvariablen oder Log-Köpfen auf.
    """
    path = os.getenv("GITHUB_EVENT_PATH")
    if not path or not Path(path).exists():
        return {}
    try:
        return json.loads(Path(path).read_text()).get("inputs") or {}
    except (OSError, ValueError):
        return {}


def truthy(value: Any) -> bool:
    return str(value).strip().lower() in {"1", "true", "yes", "ja"}


class StoreUnavailable(Exception):
    """Bisherige Daten gibt es, sie sind aber gerade nicht ladbar – dann nichts überschreiben."""


def _read_cache(cache_dir: Path) -> tuple[str | None, str | None]:
    """(Text, Problem) aus dem Zwischenspeicher; fehlt die Datei: (None, None)."""
    path = cache_dir / STORE_FILE
    if not path.exists():
        return None, None
    try:
        return path.read_text(), None
    except (OSError, ValueError) as e:
        return None, f"nicht lesbar ({type(e).__name__})"


def _fetch_site(site_url: str) -> tuple[str | None, str | None]:
    """(Text, Problem) von der Webseite; noch nie veröffentlicht (HTTP 404): (None, None)."""
    url = site_url.rstrip("/") + "/" + STORE_FILE + f"?t={int(time.time())}"
    try:
        with urllib.request.urlopen(url, timeout=30) as resp:  # noqa: S310 (eigene Seite)
            return resp.read().decode("utf-8"), None
    except urllib.error.HTTPError as e:
        return (None, None) if e.code == 404 else (None, f"Server antwortet mit {e.code}")
    except (urllib.error.URLError, TimeoutError, OSError, ValueError) as e:
        return None, f"nicht erreichbar ({type(e).__name__})"


def _open_store(text: str, passphrase: str) -> tuple[dict | None, bytes | None, str | None]:
    """(Daten, Salt, Problem). Problem „Passwort“ = verschlüsselt mit einem anderen Daten-Passwort."""
    try:
        box = json.loads(text)
    except ValueError as e:
        return None, None, f"beschädigt ({type(e).__name__})"
    if not isinstance(box, dict) or not all(isinstance(box.get(k), str) for k in ("salt", "iv", "data")):
        return None, None, "beschädigt"
    try:
        store = decrypt_json(box, passphrase)
    except CryptoError:  # Schlüssel passt nicht (anderes Daten-Passwort)
        return None, None, "Passwort"
    except ValueError as e:
        return None, None, f"beschädigt ({type(e).__name__})"
    if not isinstance(store, dict) or store.get("v") != STORE_VERSION:
        return None, None, "unbekanntes Format"
    return store, box_salt(box), None


def load_store(
    cache_dir: Path,
    site_url: str | None,
    passphrase: str,
    *,
    fresh_ok: bool = False,
    wait: Callable[[float], None] = time.sleep,
) -> tuple[dict, bytes | None]:
    """Bisherige Daten laden: erst Zwischenspeicher, dann die veröffentlichte Datei.

    Neu anfangen nur, wenn es wirklich nichts gibt (kein Zwischenspeicher und HTTP 404). Ist etwas
    da, aber nicht ladbar (Netz, Server, Entschlüsselung), wird es mehrmals versucht und dann
    ``StoreUnavailable`` geworfen – sonst würde ein leerer Speicher den Verlauf überschreiben.
    ``fresh_ok`` (Haken „Alle Tage neu laden“): Passen die Daten nur nicht zum Daten-Passwort
    (z. B. nach einem Passwort-Wechsel), fängt Puls bewusst neu an.
    """
    problems: list[tuple[str, str]] = []
    for attempt in range(max(1, LOAD_TRIES)):
        problems = []
        sources: list[tuple[str, Callable[[], tuple[str | None, str | None]]]] = [("Zwischenspeicher", lambda: _read_cache(cache_dir))]
        if site_url:
            sources.append(("Webseite", lambda: _fetch_site(site_url)))
        for label, read in sources:
            text, problem = read()
            if problem is None and text is not None and not text.strip():
                problem = "leer"
            if problem is None and text:
                store, salt, problem = _open_store(text, passphrase)
                if store is not None:
                    log(f"Bisherige Daten aus {label}: {len(store.get('days', {}))} Tage.")
                    return store, salt
            if problem:
                problems.append((label, problem))
        if not problems:
            log("Noch keine bisherigen Daten – Puls fängt neu an.")
            return {"v": STORE_VERSION, "days": {}}, None
        if fresh_ok and all(p == "Passwort" for _, p in problems):
            log("Bisherige Daten passen nicht zum Daten-Passwort – wie gewünscht fängt Puls neu an.")
            return {"v": STORE_VERSION, "days": {}}, None
        if all(p == "Passwort" for _, p in problems):
            break  # ein anderes Passwort wird durch Warten nicht richtig
        if attempt + 1 < LOAD_TRIES:
            pause = LOAD_BACKOFF_S[min(attempt, len(LOAD_BACKOFF_S) - 1)]
            log(f"Bisherige Daten gerade nicht ladbar – neuer Versuch in {pause} s.")
            wait(pause)
    detail = "; ".join(f"{label}: {problem}" for label, problem in problems)
    hint = (
        " Hast du DATA_PASSPHRASE geändert? Setz das alte wieder ein – oder fang bewusst neu an: Run workflow "
        "mit Haken bei „Alle Tage neu von Garmin laden“ (der bisherige Verlauf ist dann weg)."
        if any(p == "Passwort" for _, p in problems)
        else " Der nächste Lauf versucht es wieder."
    )
    raise StoreUnavailable(f"Bisherige Daten nicht ladbar ({detail}). Nichts wird überschrieben.{hint}")


def needs_repair(record: dict | None) -> bool:
    """Fehlt einem Tag die Nacht oder die HRV (oder fehlt er ganz)?"""
    return not isinstance(record, dict) or not record.get("sleep") or not record.get("hrv")


def repair_days(store: dict, today: dt.date) -> list[dt.date]:
    """Tage der letzten 30 ohne Schlaf oder HRV, neueste zuerst – je Tag höchstens REPAIR_TRIES Versuche."""
    tries = store.get("repair") if isinstance(store.get("repair"), dict) else {}
    out = []
    for i in range(REFRESH_DAYS, REPAIR_WINDOW):
        day = today - dt.timedelta(days=i)
        if needs_repair(store["days"].get(day.isoformat())) and int(tries.get(day.isoformat()) or 0) < REPAIR_TRIES:
            out.append(day)
    return out


def note_repairs(store: dict, days: list[dt.date], today: dt.date) -> None:
    """Nach dem Abruf: Versuche je Tag zählen (repariert = vergessen), alte Einträge aufräumen."""
    old = store.get("repair") if isinstance(store.get("repair"), dict) else {}
    window = {(today - dt.timedelta(days=i)).isoformat() for i in range(REFRESH_DAYS, REPAIR_WINDOW)}
    tries = {k: int(v or 0) for k, v in old.items() if k in window}
    for day in days:
        key = day.isoformat()
        if key not in window:
            continue
        if needs_repair(store["days"].get(key)):
            tries[key] = tries.get(key, 0) + 1
        else:
            tries.pop(key, None)
    if tries:
        store["repair"] = tries
    else:
        store.pop("repair", None)


def dates_to_fetch(store: dict, today: dt.date, backfill: int, full: bool) -> list[dt.date]:
    has_garmin = any(set(v) - {"pad"} for v in (store.get("days") or {}).values())
    if full or not has_garmin:
        return [today - dt.timedelta(days=i) for i in range(backfill - 1, -1, -1)]
    wanted = {today - dt.timedelta(days=i) for i in range(REFRESH_DAYS)}
    wanted.update(repair_days(store, today)[:REPAIR_MAX])
    return sorted(wanted)


def has_watch_data(record: dict | None) -> bool:
    """Hat die Uhr an dem Tag etwas gemessen (Schlaf, HRV, Schritte, Ruhepuls, Puls)?"""
    if not isinstance(record, dict):
        return False
    stats = record.get("stats") or {}
    return bool(record.get("sleep") or record.get("hrv") or record.get("hr") or (stats.get("steps") or 0) > 0 or stats.get("rhr"))


def history_batch(store: dict, today: dt.date, chunk: int) -> list[dt.date]:
    """Nächste ältere Tage für den Verlauf (neueste zuerst), bis der erste Tag deiner Uhr erreicht ist."""
    h = store.get("history") or {}
    if h.get("done"):
        return []
    if h.get("next"):
        start = dt.date.fromisoformat(h["next"])
    else:
        keys = sorted(k for k, v in (store.get("days") or {}).items() if has_watch_data(v))
        start = dt.date.fromisoformat(keys[0]) if keys else today
    limit = today - dt.timedelta(days=MAX_DAYS)
    out = []
    for i in range(1, max(1, chunk) + 1):
        day = start - dt.timedelta(days=i)
        if day <= limit:
            break
        out.append(day)
    return out


def advance_history(store: dict, day: dt.date, today: dt.date) -> None:
    """Fortschritt nach einem geholten Tag: nächster Starttag, Leerlauf-Zähler, Anfang erreicht?"""
    h = store.setdefault("history", {})
    if has_watch_data(store["days"].get(day.isoformat())):
        h["empty"] = 0
        h["first"] = day.isoformat()
    else:
        h["empty"] = int(h.get("empty") or 0) + 1
        store["days"].pop(day.isoformat(), None)
    h["next"] = day.isoformat()
    if h["empty"] >= HISTORY_EMPTY_STOP or day - dt.timedelta(days=1) <= today - dt.timedelta(days=MAX_DAYS):
        h["done"] = True


PROBE_DAYS = 120  # nach dem „Anfang“ noch so weit zurück stichprobenartig nachsehen (Lücken überbrücken)


def probe_older(fetch: Any, store: dict, today: dt.date) -> dt.date | None:
    """Gibt es vor der Lücke doch noch ältere Daten? Wöchentliche Stichproben + Aktivitäten-Liste."""
    h = store.get("history") or {}
    start = dt.date.fromisoformat(h.get("next") or today.isoformat())
    limit = today - dt.timedelta(days=MAX_DAYS)
    lo = max(limit + dt.timedelta(days=1), start - dt.timedelta(days=PROBE_DAYS))
    found: dt.date | None = None
    raw = fetch("get_activities_by_date", lo.isoformat(), (start - dt.timedelta(days=1)).isoformat())
    if isinstance(raw, list):
        for item in raw:
            parsed = normalize_activity(item)
            if parsed and (found is None or parsed[0] > found.isoformat()):
                found = dt.date.fromisoformat(parsed[0])
    day = start - dt.timedelta(days=7)
    while day >= lo:
        if found and day <= found:
            break
        probe = {}
        stats = fetch("get_stats", day.isoformat())
        if stats is not FAILED and (value := normalize_stats(stats)):
            probe["stats"] = value
        sleep = fetch("get_sleep_data", day.isoformat())
        if sleep is not FAILED and normalize_sleep(sleep, day, ZoneInfo(store.get("tz") or "Europe/Berlin"), keep_levels=False):
            probe["sleep"] = True
        if has_watch_data(probe):
            found = day
            break
        day -= dt.timedelta(days=7)
    return found


def set_output(key: str, value: str) -> None:
    path = os.environ.get("GITHUB_OUTPUT")
    if path:
        with open(path, "a", encoding="utf-8") as f:
            f.write(f"{key}={value}\n")


class Fetcher:
    """Garmin-Abfragen mit Pause dazwischen. Zählt Abfragen, Fehlschläge und Messwert-Antworten."""

    NOT_DATA = {"get_user_profile"}  # zählt nicht als echter Garmin-Stand

    def __init__(self, api: Any, errors: Any, pause: float = PAUSE_S):
        self.api = api
        self.too_many = error_class(errors, "GarminConnectTooManyRequestsError")
        self.auth_error = error_class(errors, "GarminConnectAuthenticationError")
        self.pause = pause
        self.calls = 0
        self.failures = 0
        self.ok = 0  # Messwert-Abfragen, die geantwortet haben

    def __call__(self, name: str, *args: Any) -> Any:
        self.calls += 1
        try:
            result = getattr(self.api, name)(*args)
        except (self.too_many, self.auth_error):
            self.failures += 1
            raise
        except Exception as e:  # einzelne fehlende Tage sind normal
            self.failures += 1
            log(f"  {name}: keine Daten ({type(e).__name__})")
            return FAILED
        finally:
            if self.pause:
                time.sleep(self.pause)
        if name not in self.NOT_DATA:
            self.ok += 1
        return result


def merge_part(record: dict, part: str, value: Any, past: bool) -> None:
    """Neuen Teil übernehmen. Vergangene Tage: eine leere oder lückenhafte Antwort löscht nichts (Garmin hakt manchmal)."""
    old = record.get(part)
    if past and old:
        if not value:
            return
        if isinstance(value, dict) and isinstance(old, dict):
            value = {**old, **value}
    if value:
        record[part] = value
    else:
        record.pop(part, None)


def note_watch_sync(store: dict, raw: Any) -> None:
    """Letzte Synchronisierung der Uhr (aus get_stats) merken – die neueste gewinnt."""
    at = watch_sync(raw)
    if at and at > str(store.get("watchSync") or ""):
        store["watchSync"] = at


INVENTORY_PARTS = {"sleep": "get_sleep_data", "hrv": "get_hrv_data", "stats": "get_stats"}


def note_inventory(store: dict, raws: dict[str, Any]) -> None:
    """Feld-Inventur: Aufbau der letzten echten Antworten (nur Schlüssel, Listenlängen, Typen – keine Werte)."""
    inv = store.get("inventory") if isinstance(store.get("inventory"), dict) else {}
    for part in INVENTORY_PARTS:
        raw = raws.get(part)
        if not isinstance(raw, dict) or not raw:
            continue
        dto = raw.get("dailySleepDTO") if part == "sleep" else None
        if part == "sleep" and not (isinstance(dto, dict) and (dto.get("sleepTimeSeconds") or 0) > 0):
            continue  # Nacht ohne Schlaf: die Listen fehlen dann ohnehin
        inv[part] = schema_of(raw, 3, GARMIN_RATING_KEY)
    if inv:
        store["inventory"] = inv


def sync_days(
    fetch: Fetcher, store: dict, days: list[dt.date], today: dt.date, tz: ZoneInfo, answered: set[str] | None = None
) -> int:
    """Tage holen und verdichten. ``answered`` sammelt die Tage, zu denen Garmin auf Schlaf oder HRV
    geantwortet hat (nur das zählt als Reparatur-Versuch)."""
    updated = 0
    for day in days:
        key = day.isoformat()
        detail = (today - day).days < DETAIL_DAYS
        calls = {
            "sleep": "get_sleep_data",
            "hrv": "get_hrv_data",
            "stats": "get_stats",
            "hr": "get_heart_rates",
        }
        if detail:  # Verläufe (Stress, Body Battery, Schritte) nur für die letzten 14 Tage
            calls["stressDay"] = "get_stress_data"
            calls["stepsDay"] = "get_steps_data"
        raws: dict[str, Any] = {}
        for part, method in calls.items():
            raw = fetch(method, key)
            if raw is FAILED:
                continue  # alten Stand behalten
            if answered is not None and part in ("sleep", "hrv"):
                answered.add(key)
            raws[part] = raw
        # Erst alles holen, dann verdichten: die Nacht braucht auch die HRV-Antwort (HRV im Tiefschlaf, HRV-Kurve)
        parts: dict[str, Callable[[Any], Any]] = {
            "sleep": lambda raw: normalize_sleep(raw, day, tz, keep_levels=detail, hrv=raws.get("hrv")),
            "hrv": normalize_hrv,
            "stats": normalize_stats,
            "hr": lambda raw: normalize_heart(raw, day, tz, keep_series=detail),
            "stressDay": lambda raw: normalize_stress(raw, day, tz),
            "stepsDay": lambda raw: normalize_steps(raw, day, tz),
        }
        record = dict(store["days"].get(key) or {})
        for part, raw in raws.items():
            merge_part(record, part, parts[part](raw), day < today)
        note_watch_sync(store, raws.get("stats"))
        if detail:  # Inventur nur aus aktuellen Antworten (nicht aus alten Tagen eines Verlauf-Laufs)
            note_inventory(store, raws)
        if record:
            store["days"][key] = record
            updated += 1
    return updated


DAYS_VERSION = 2  # 2: Feindaten der Nacht (Puls-Tief, HRV im Tiefschlaf, SpO₂, Atemspanne, Kurven)
REFETCH_CHUNK = 60  # so viele Nächte je Lauf rückwirkend neu holen (nur Schlaf und HRV)
REFETCH_MISSES = 3  # so viele Nächte am Stück ohne Antwort: für diesen Lauf aufhören


# Schlüssel, die es nur im neuen Format gibt: solche Nächte (z. B. aus einem Verlauf-Lauf) nicht noch einmal holen
NEW_NIGHT_KEYS = frozenset({"hrLo", "hrLoAt", "hrAvg", "hrvDeep", "restless", "spo2Lo", "spo2Min90", "odi", "respLo", "respHi"})


def refetch_batch(store: dict, skip: set[str], chunk: int = REFETCH_CHUNK) -> list[dt.date]:
    """Nächte, die noch im alten Format gespeichert sind (neueste zuerst) – nur Tage mit Schlaf, älter als der Stand."""
    cursor = store.get("refetch") if isinstance(store.get("refetch"), str) else None

    def old_format(v: Any) -> bool:
        sl = v.get("sleep") if isinstance(v, dict) else None
        return isinstance(sl, dict) and bool(sl) and not (NEW_NIGHT_KEYS & set(sl))

    keys = sorted(
        (k for k, v in (store.get("days") or {}).items()
         if _DATE.match(str(k)) and old_format(v) and k not in skip and (cursor is None or k < cursor)),
        reverse=True,
    )
    return [dt.date.fromisoformat(k) for k in keys[: max(0, chunk)]]


def refetch_nights(fetch: Any, store: dict, today: dt.date, tz: ZoneInfo, skip: set[str], chunk: int = REFETCH_CHUNK) -> int:
    """Gestaffelter Neuabruf nach einem Formatwechsel (DAYS_VERSION): je Lauf höchstens ``chunk`` Nächte, nur
    get_sleep_data und get_hrv_data. Der Stand (store["refetch"] = zuletzt erledigte Nacht) wird nach jeder Nacht
    gespeichert – bremst Garmin (429), geht der nächste Lauf dort weiter. Gibt die Zahl erneuerter Nächte zurück."""
    if store.get("daysV") == DAYS_VERSION:
        return 0
    done = 0
    misses = 0
    for day in refetch_batch(store, skip, chunk):
        key = day.isoformat()
        detail = (today - day).days < DETAIL_DAYS
        sleep_raw = fetch("get_sleep_data", key)
        hrv_raw = fetch("get_hrv_data", key)
        if sleep_raw is FAILED and hrv_raw is FAILED:
            misses += 1
            if misses >= REFETCH_MISSES:
                return done  # Garmin hakt: beim nächsten Lauf ab hier weiter
            continue
        misses = 0
        record = store["days"].setdefault(key, {})
        if sleep_raw is not FAILED:
            hrv_for_night = hrv_raw if hrv_raw is not FAILED else None
            merge_part(record, "sleep", normalize_sleep(sleep_raw, day, tz, keep_levels=detail, hrv=hrv_for_night), True)
        if hrv_raw is not FAILED:
            merge_part(record, "hrv", normalize_hrv(hrv_raw), True)
        store["refetch"] = key
        done += 1
    if not refetch_batch(store, skip, 1):
        store["daysV"] = DAYS_VERSION
        store.pop("refetch", None)
    return done


ACT_REFRESH_DAYS = 14
ACTS_VERSION = 2  # 2: Sportart + alle Messwerte (Leistung, Trittfrequenz, Sätze …) je Einheit

# Garmins eigene Bewertungen, die frühere Versionen gespeichert haben – Puls rechnet jede Bewertung selbst.
# Schlaf-Score, Body-Battery-Änderung und Schlafbedarf, HRV-Status und -Normalband, Body-Battery-Verlauf,
# Trainingslast und Trainingseffekt je Einheit, VO₂max und Laktatschwelle im Profil.
GARMIN_SCORES = {"sleep": ("score", "bb", "need", "needActual"), "hrv": ("status", "low", "high"), "stressDay": ("bb",)}
GARMIN_ACT_SCORES = ("load", "te", "ate")
GARMIN_PROFILE_SCORES = ("vo2max", "lthr")
CLEAN_VERSION = 2  # 1: Garmin-Bewertungen entfernt · 2: auch Garmins Schlafbedarf


def drop_garmin_scores(store: dict) -> int:
    """Garmins Bewertungen aus dem Speicher entfernen (Altbestand). Gibt die Zahl geänderter Tage zurück."""
    changed = 0
    for day in (store.get("days") or {}).values():
        if not isinstance(day, dict):
            continue
        hit = False
        for part, keys in GARMIN_SCORES.items():
            sub = day.get(part)
            if isinstance(sub, dict) and any(k in sub for k in keys):
                rest = {k: v for k, v in sub.items() if k not in keys}
                if rest:
                    day[part] = rest
                else:
                    day.pop(part)
                hit = True
        stats = day.get("stats")
        if isinstance(stats, dict) and any(str(k).startswith("bb") for k in stats):
            rest = {k: v for k, v in stats.items() if not str(k).startswith("bb")}
            if rest:
                day["stats"] = rest
            else:
                day.pop("stats")
            hit = True
        acts = day.get("acts")
        if isinstance(acts, list) and any(isinstance(a, dict) and any(k in a for k in GARMIN_ACT_SCORES) for a in acts):
            day["acts"] = [{k: v for k, v in a.items() if k not in GARMIN_ACT_SCORES} if isinstance(a, dict) else a for a in acts]
            hit = True
        changed += hit
    profile = store.get("profile")
    if isinstance(profile, dict):
        for k in GARMIN_PROFILE_SCORES:
            profile.pop(k, None)
    return changed


def refresh_all_activities(fetch: Fetcher, store: dict, today: dt.date) -> int | None:
    """Einmalig alle Einheiten seit dem ersten Tag neu holen, wenn Puls mehr Werte je Einheit speichert.

    Garmin liefert die Liste in einem Rutsch (eine Abfrage) – danach gilt store["actsV"]."""
    keys = sorted(k for k in store.get("days", {}) if _DATE.match(k))
    if not keys:
        store["actsV"] = ACTS_VERSION
        return 0
    first = dt.date.fromisoformat(keys[0])
    raw = fetch("get_activities_by_date", first.isoformat(), today.isoformat())
    if raw is FAILED or not isinstance(raw, list):
        return None
    days = [first + dt.timedelta(days=k) for k in range((today - first).days + 1)]
    if not empty_list_plausible(store, raw, days, today):
        return None  # leere Liste, obwohl Einheiten gespeichert sind: beim nächsten Mal noch einmal
    n = _apply_activities(store, raw, days)
    store["actsV"] = ACTS_VERSION
    return n


def empty_list_plausible(store: dict, raw: list, days: list[dt.date], today: dt.date | None) -> bool:
    """Eine leere Aktivitätenliste nur glauben, wenn an diesen Tagen (vor heute) bisher keine Einheit
    gespeichert war. Sonst ist es eher ein Aussetzer bei Garmin – dann bleibt der letzte Stand."""
    if raw:
        return True
    return not any(
        (store["days"].get(d.isoformat()) or {}).get("acts") for d in days if today is None or d < today
    )


def _apply_activities(store: dict, raw: list, days: list[dt.date]) -> int:
    grouped: dict[str, list[dict]] = {}
    for item in raw:
        parsed = normalize_activity(item)
        if parsed:
            date, act = parsed
            grouped.setdefault(date, []).append(act)
    for day in days:
        key = day.isoformat()
        acts = sorted(grouped.get(key, []), key=lambda a: a.get("start", ""))
        if acts:
            store["days"].setdefault(key, {})["acts"] = acts
        elif key in store["days"]:
            store["days"][key].pop("acts", None)
    return sum(len(v) for v in grouped.values())


def log_diagnosis(fetch: Fetcher, store: dict, today: dt.date, public_b64: str, out: Path | None = None) -> None:
    """Fehlersuche: Garmins Rohangaben zu den Einheiten der letzten Tage – nur verschlüsselt für den
    übergebenen öffentlichen Schlüssel (X25519) ins Log, damit im öffentlichen Log nichts lesbar ist."""
    if not re.fullmatch(r"[A-Za-z0-9+/]{43}=", public_b64):
        log("Diagnose: Schlüssel ungültig.")
        return
    start = (today - dt.timedelta(days=3)).isoformat()
    raw = fetch("get_activities_by_date", start, today.isoformat())
    keep = ("activityId", "activityName", "startTimeLocal", "activityType", "eventType", "sportTypeId", "duration",
            "deviceId", "manufacturer", "parent", "favorite", "summarizedExerciseSets", "totalSets", "avgPower",
            "averageBikingCadenceInRevPerMinute", "distance")
    garmin = [{k: item.get(k) for k in keep if k in item} for item in raw] if isinstance(raw, list) else str(raw)
    stored = {d: (store.get("days", {}).get(d) or {}).get("acts") for d in sorted(store.get("days", {})) if d >= start}
    kinds = {d: [kalender.activity_kind(a) for a in (acts or [])] for d, acts in stored.items()}
    # Alle Sportarten seit Tag 1 (Anzahl) – und Meditations-/Atem-/Yoga-Einheiten der letzten 30 Tage komplett,
    # die neueste davon samt Original-FIT-Datei (ZIP), um die enthaltenen Felder zu prüfen
    types: dict[str, int] = {}
    for day in (store.get("days") or {}).values():
        for a in (day or {}).get("acts") or []:
            types[str(a.get("type"))] = types.get(str(a.get("type")), 0) + 1
    recent = fetch("get_activities_by_date", (today - dt.timedelta(days=30)).isoformat(), today.isoformat())
    calm = [x for x in (recent if isinstance(recent, list) else []) if re.search(r"medit|yoga|breath|mindful|relax", json.dumps((x or {}).get("activityType") or {}).lower())]
    fit = None
    if calm:
        newest = max(calm, key=lambda x: str(x.get("startTimeLocal") or ""))
        blob = fetch("download_activity", str(newest.get("activityId")), fetch.api.ActivityDownloadFormat.ORIGINAL)
        if isinstance(blob, (bytes, bytearray)):
            fit = {"activityId": newest.get("activityId"), "zip": base64.b64encode(bytes(blob)).decode()}
    # Feld-Inventur: Aufbau der Antworten zu Schlaf, HRV und Tageswerten von heute und gestern – nur Schlüssel,
    # Listenlängen und Typen, keine Messwerte
    schema: dict[str, Any] = {}
    for label, day in (("heute", today), ("gestern", today - dt.timedelta(days=1))):
        schema[label] = {}
        for part, method in INVENTORY_PARTS.items():
            raw_part = fetch(method, day.isoformat())
            schema[label][part] = None if raw_part is FAILED else schema_of(raw_part, 4)
    payload = {"garmin": garmin, "stored": stored, "kinds": kinds, "labels": store.get("labels"), "types": types, "calm": calm, "fit": fit, "schema": schema}
    box = crypto_box.seal_import(payload, public_b64)
    log("Diagnose (verschlüsselt): " + json.dumps(box))
    if out is not None:
        out.write_text(json.dumps(box))  # landet verschlüsselt im Zweig „diag“


def sync_activities(fetch: Fetcher, store: dict, days: list[dt.date], today: dt.date | None = None) -> int:
    start, end = min(days).isoformat(), max(days).isoformat()
    raw = fetch("get_activities_by_date", start, end)
    if raw is FAILED or not isinstance(raw, list):
        return 0
    if not empty_list_plausible(store, raw, days, today):
        log("Einheiten: leere Liste von Garmin – der letzte Stand bleibt.")
        return 0
    return _apply_activities(store, raw, days)


_DATE = re.compile(r"^\d{4}-\d{2}-\d{2}$")


def clean_illness(data: Any) -> dict:
    """Nur bekannte Felder und Datumsangaben übernehmen (Infekte, Antworten „nicht krank“, Störfaktoren)."""
    if not isinstance(data, dict):
        raise ValueError("kein Objekt")
    pos = []
    for x in data.get("pos") or []:
        if isinstance(x, dict) and _DATE.match(str(x.get("s", ""))):
            item = {"s": x["s"], "src": str(x.get("src") or "user")[:12]}
            if _DATE.match(str(x.get("e", ""))):
                item["e"] = x["e"]
            pos.append(item)
    neg = sorted({str(x) for x in data.get("neg") or [] if _DATE.match(str(x))})
    conf = {}
    raw_conf = data.get("conf") if isinstance(data.get("conf"), dict) else {}
    for date in sorted(raw_conf)[-800:]:
        c = raw_conf[date]
        if not _DATE.match(str(date)) or not isinstance(c, dict):
            continue
        item = {}
        if isinstance(c.get("a"), (int, float)) and 0 < c["a"] <= 20:
            item["a"] = int(c["a"])
        if c.get("u"):
            item["u"] = 1
        if item:
            conf[date] = item
    return {"pos": pos[-200:], "neg": neg[-400:], "conf": conf}


def clean_cal(raw: Any) -> list[dict[str, str]]:
    """Kalender-Phasen [{s, e}] prüfen (nur Datumsangaben, höchstens 200)."""
    out = []
    for x in raw or []:
        if isinstance(x, dict) and _DATE.match(str(x.get("s", ""))):
            e = str(x.get("e", "")) if _DATE.match(str(x.get("e", ""))) and str(x.get("e")) >= x["s"] else x["s"]
            out.append({"s": x["s"], "e": e})
    return sorted(out, key=lambda x: x["s"])[-200:]


def clean_ics(raw: Any) -> str | None:
    """Private iCal-Adresse: nur https, ohne Leerzeichen; leer = entfernen."""
    url = str(raw or "").strip()
    if not url.startswith("https://") or len(url) > 600 or re.search(r"\s", url):
        return None
    return url


# ---------------------------------------------------------------- Zustand der App
#
# Die App schickt bei jedem Start eines Abrufs einen kleinen, verschlüsselten Zustandsblock (Eingabe
# „illness“, Format v2): {v: 2, set: {settings, prefs, goals, pauses}, ill, sub, mfa, h: {set, ill, sub, mfa}}.
# goals = Wochenziele, pauses = Krankheitsmodus/Urlaub (notify.mjs pausiert damit Erinnerungen).
# ``h`` sind Prüfsummen der App. Was übernommen ist, bestätigt der Abruf in status.ack
# (settingsHash, illHash, mfa; subHash schreibt notify.mjs). Bis dahin schickt die App es erneut –
# so geht nichts verloren, wenn GitHub einen wartenden Lauf durch einen neueren ersetzt.

STATE_VERSION = 2
_HASH = re.compile(r"^[0-9a-f]{8,64}$")
_CLOCK = re.compile(r"^([01]\d|2[0-3]):[0-5]\d$")


def read_app_state(raw: Any, passphrase: str) -> dict:
    """Block der App entschlüsseln. Ältere App-Versionen schicken dort nur die Infekt-Angaben."""
    payload = decrypt_json(json.loads(str(raw)), passphrase)
    if not isinstance(payload, dict):
        raise ValueError("kein Objekt")
    if payload.get("v") == STATE_VERSION:
        return payload
    return {"ill": payload}  # alt: ohne Prüfsummen, also ohne Bestätigung


def app_hashes(state: dict) -> dict[str, str]:
    """Gültige Prüfsummen aus dem Block (nur Hex-Zeichen)."""
    h = state.get("h") if isinstance(state.get("h"), dict) else {}
    return {k: str(v) for k, v in h.items() if k in ("set", "ill", "sub", "mfa") and _HASH.match(str(v))}


def _int_in(value: Any, lo: int, hi: int) -> int | None:
    if isinstance(value, bool) or not isinstance(value, (int, float, str)):
        return None
    try:
        n = int(round(float(value)))
    except (TypeError, ValueError):
        return None
    return n if lo <= n <= hi else None


def clean_settings(raw: Any) -> dict:
    """Einstellungen der App (wie in app.js gespeichert) – nur bekannte Felder mit gültigen Werten."""
    raw = raw if isinstance(raw, dict) else {}
    out: dict[str, Any] = {}
    if raw.get("sex") in ("male", "female"):
        out["sex"] = raw["sex"]
    for key, lo, hi in (("birthYear", 1900, 2100), ("maxHr", 100, 240), ("sleepNeed", 240, 720)):
        n = _int_in(raw.get(key), lo, hi)
        if n is not None:
            out[key] = n
    if _CLOCK.match(str(raw.get("wakeTime") or "")):
        out["wakeTime"] = raw["wakeTime"]
    if re.fullmatch(r"[a-z_]{1,20}", str(raw.get("sport") or "")):
        out["sport"] = raw["sport"]
    return out


def clean_prefs(raw: Any) -> dict[str, bool]:
    """Auswahl der Benachrichtigungen: {Art: an/aus}."""
    raw = raw if isinstance(raw, dict) else {}
    return {str(k): bool(v) for k, v in list(raw.items())[:30] if re.fullmatch(r"[a-z]{1,16}", str(k))}


_GOAL_NUMS = (("train", 0, 7), ("sleepH", 4, 12), ("sleepHWe", 4, 12), ("steps", 500, 50000), ("stepsWe", 500, 50000),
              ("z2", 0, 1500), ("kraft", 0, 1500), ("alc", 0, 7))


def clean_goals(raw: Any) -> dict:
    """Wochenziele der App (wie engine.normGoals): nur bekannte Felder mit gültigen Werten."""
    raw = raw if isinstance(raw, dict) else {}
    out: dict[str, Any] = {}
    for key, lo, hi in _GOAL_NUMS:
        v = raw.get(key)
        if isinstance(v, bool) or not isinstance(v, (int, float)):
            continue
        if lo <= v <= hi:
            out[key] = round(float(v), 2) if key in ("sleepH", "sleepHWe") else int(round(v))
    for key in ("bed", "caf"):
        if raw.get(key) is True:
            out[key] = True
    if raw.get("tpl") in ("fit", "erholung", "abnehmen"):
        out["tpl"] = raw["tpl"]
    return out


def clean_pauses(raw: Any) -> list[dict]:
    """Pausen der App (Krankheitsmodus, Urlaub) wie engine.cleanPauses: Daten, Art, Ende, bestätigter Infekt, symptomfreie Tage."""
    out = []
    for x in raw if isinstance(raw, list) else []:
        if not isinstance(x, dict) or not _DATE.match(str(x.get("s", ""))) or x.get("k") not in ("krank", "urlaub"):
            continue
        item: dict[str, Any] = {"s": x["s"], "k": x["k"]}
        for key in ("u", "e"):
            if _DATE.match(str(x.get(key, ""))) and str(x[key]) >= x["s"]:
                item[key] = x[key]
        if x.get("inf") in (0, 1) and not isinstance(x.get("inf"), bool):
            item["inf"] = x["inf"]
        raw_f = x.get("f") if isinstance(x.get("f"), list) else []
        free = sorted({str(d) for d in raw_f if _DATE.match(str(d)) and str(d) >= x["s"]})[-21:]
        if free:
            item["f"] = free
        out.append(item)
    return sorted(out, key=lambda p: p["s"])[-40:]


def apply_illness(store: dict, payload: Any) -> None:
    """Infekt-Angaben der App übernehmen; Kalender-Phasen bleiben, die iCal-Adresse nur, wenn mitgeschickt."""
    old = store.get("illness") or {}
    new = clean_illness(payload)
    ics = clean_ics(payload.get("ics")) if "ics" in payload else old.get("ics")
    if ics:
        new["ics"] = ics
    if old.get("cal"):
        new["cal"] = old["cal"]
    store["illness"] = new


def apply_app_state(store: dict, state: dict, cache_dir: Path) -> str | None:
    """Block übernehmen und in status.ack bestätigen. Gibt einen noch offenen Garmin-Code zurück."""
    h = app_hashes(state)
    ack = store.setdefault("status", {}).setdefault("ack", {})
    if not isinstance(ack, dict):
        ack = store["status"]["ack"] = {}
    if "ill" in state:
        try:
            apply_illness(store, state["ill"])
            log("Infekt-Lernen: Angaben aus der App übernommen.")
            if "ill" in h:
                ack["illHash"] = h["ill"]
        except (ValueError, TypeError, AttributeError):
            log("Infekt-Lernen: Angaben nicht lesbar – übersprungen.")
    if isinstance(state.get("set"), dict):
        store["settings"] = clean_settings(state["set"].get("settings"))
        store["pushPrefs"] = clean_prefs(state["set"].get("prefs"))
        for key, value in (("goals", clean_goals(state["set"].get("goals"))), ("pauses", clean_pauses(state["set"].get("pauses")))):
            if value:
                store[key] = value
            else:
                store.pop(key, None)
        log("App-Zustand: Einstellungen übernommen.")
        if "set" in h:
            ack["settingsHash"] = h["set"]
    code = str(state.get("mfa") or "").strip()
    if code and "mfa" in h:
        if h["mfa"] == ack.get("mfa"):
            return None  # schon verwendet – ein zweites Mal würde die Anmeldung stören
        ack["mfa"] = h["mfa"]  # angekommen (auch wenn kein Login mehr wartet)
        if re.fullmatch(r"\d{4,8}", code) and (cache_dir / PENDING_FILE).exists():
            return code
        log("Garmin-Code aus der App: es wartet kein Login darauf – übersprungen.")
    return None


def prune(store: dict, today: dt.date) -> None:
    days = store["days"]
    for key in list(days):
        age = (today - dt.date.fromisoformat(key)).days
        if age > MAX_DAYS or not days[key]:
            del days[key]
        elif age >= DETAIL_DAYS:
            days[key] = strip_details(days[key], keep_steps=age < STEPS_DAYS)


def counted_days(store: dict) -> list[str]:
    """Tage mit echten Messwerten oder Walking-Pad – nur die zählt das Sicherheitsnetz.

    Tage ohne Uhr (z. B. nur Garmins Standard-Schrittziel) räumt der Verlauf bewusst weg."""
    return [
        k for k, v in (store.get("days") or {}).items()
        if _DATE.match(str(k)) and (has_watch_data(v) or (isinstance(v, dict) and v.get("pad")))
    ]


def store_guard(store: dict) -> dict:
    """Stand beim Laden merken: Anzahl Tage (status.days), Verlauf-Anfang, Infekt-Angaben, Import-Schlüssel."""
    keys = counted_days(store)
    st = store.get("status") if isinstance(store.get("status"), dict) else {}
    try:
        before = int(st.get("days") or 0)
    except (TypeError, ValueError):
        before = 0
    return {
        "days": max(before, len(keys)),
        "keys": keys,
        "first": bool((store.get("history") or {}).get("first")),
        "illness": bool(store.get("illness")),
        "importKey": bool(store.get("importKey")),
    }


def unsafe_reason(store: dict, guard: dict | None, today: dt.date) -> str | None:
    """Warum diese Daten nicht gespeichert werden dürfen (oder None).

    Bewusstes Kürzen zählt nicht: Tage, die älter als MAX_DAYS geworden sind, fallen aus dem Vergleich."""
    if not guard:
        return None
    aged = sum(1 for k in guard["keys"] if (today - dt.date.fromisoformat(k)).days > MAX_DAYS)
    base = guard["days"] - aged
    have = len(counted_days(store))
    if base > 0 and have < GUARD_SHARE * base:
        return f"nur {have} statt {base} Tage"
    if guard["first"] and not (store.get("history") or {}).get("first"):
        return "der Verlauf-Anfang fehlt"
    if guard["illness"] and not store.get("illness"):
        return "die Infekt-Angaben fehlen"
    if guard["importKey"] and not store.get("importKey"):
        return "der Import-Schlüssel fehlt"
    return None


def write_store(
    store: dict,
    cache_dir: Path,
    passphrase: str,
    salt: bytes | None,
    extra_out: Path | None,
    *,
    guard: dict | None = None,
    today: dt.date | None = None,
) -> bool:
    """Verschlüsselt speichern. Sicherheitsnetz: sind gegenüber dem geladenen Stand (``guard``) viele
    Tage, der Verlauf-Anfang, die Infekt-Angaben oder der Import-Schlüssel weg, wird nichts geschrieben."""
    reason = unsafe_reason(store, guard, today or dt.date.today())
    if reason:
        log(f"SICHERHEITSNETZ: nicht gespeichert, weil {reason}. Die bisherigen Daten bleiben unverändert.")
        return False
    store.setdefault("status", {})["days"] = len(counted_days(store))
    kalender.apply_sport_labels(store)  # korrigierte Sportarten gelten überall (App, Kalender, Widget, Push)
    box = encrypt_json(store, passphrase, salt=salt)
    text = json.dumps(box, separators=(",", ":"))
    write_atomic(cache_dir / STORE_FILE, text)
    if extra_out:
        write_atomic(extra_out / STORE_FILE, text)
    log(f"Gespeichert: {len(store['days'])} Tage, {len(text) // 1024} KB (gepackt und verschlüsselt).")
    return True


def want_history_run(inputs: dict[str, Any]) -> bool:
    """Lädt dieser Lauf den Verlauf nach (Eingabe ``history``)?"""
    want = str(inputs.get("history") or "").strip().lower()
    return bool(want) and want not in ("0", "false", "nein")


def explicit_login(inputs: dict[str, Any]) -> bool:
    """Passwort-Login ausdrücklich gewünscht: Eingabe ``source=login`` („Neu anmelden“)."""
    return str(inputs.get("source") or "").strip().lower() == "login"


def login_allowed(inputs: dict[str, Any], env: dict[str, str], cache_dir: Path, fresh: bool) -> bool:
    """Darf dieser Lauf sich mit Passwort anmelden, wenn die gespeicherte Anmeldung abgelaufen ist?

    Ja beim allerersten Lauf, bei „Neu anmelden“ (``source=login``) und – wie bisher – wenn du den
    Abruf selbst startest (App: ``source=app``, ältere Apps und „Run workflow“ ohne ``source``),
    solange Garmin keinen Bestätigungscode verlangt. Zeitplan, Morgenwache, Verlauf und Kurzbefehl
    (``source=plan``, ``walk``) melden sich nie mit Passwort an.
    Die Sperrzeit nach einem abgelehnten Login und ein wartender Code gelten in jedem Fall.
    """
    if fresh or explicit_login(inputs):
        return True
    by_hand = (
        env.get("GITHUB_EVENT_NAME", "workflow_dispatch") == "workflow_dispatch"
        and str(inputs.get("source") or "").strip().lower() in ("", "app")
        and not inputs.get("walk")
    )
    return by_hand and not (cache_dir / MFA_FLAG).exists()


def login_blocked(store: dict, now: dt.datetime) -> bool:
    """Läuft die Sperrzeit nach einem abgelehnten Garmin-Login noch (status.auth_block_until)?"""
    until = (store.get("status") or {}).get("auth_block_until")
    try:
        return bool(until) and dt.datetime.fromisoformat(str(until)) > now
    except (TypeError, ValueError):
        return False


def mark_auth(store: dict, auth: str, now: dt.datetime, *, block: bool = False) -> None:
    """Anmelde-Stand in status: „mfa“ oder „error“, nach abgelehntem Login mit Sperrzeit."""
    st = store.setdefault("status", {})
    st["auth"] = auth
    st["checked"] = now.isoformat(timespec="seconds")
    if block:
        st["auth_block_until"] = (now + dt.timedelta(hours=LOGIN_BLOCK_H)).isoformat(timespec="seconds")
    elif not login_blocked(store, now):
        st.pop("auth_block_until", None)


def _where(e: BaseException) -> str:
    """Stelle eines unerwarteten Fehlers (Datei:Zeile) – ohne Inhalte, das Log ist öffentlich."""
    tb = traceback.extract_tb(e.__traceback__)
    return f"{Path(tb[-1].filename).name}:{tb[-1].lineno}" if tb else "?"


def run(
    *,
    garmin_module: Any,
    cache_dir: Path,
    site_url: str | None,
    out_dir: Path | None,
    env: dict[str, str],
    inputs: dict[str, Any],
    now: dt.datetime | None = None,
    pause: float = PAUSE_S,
    sleep: Callable[[float], None] = time.sleep,
    token_dirs: list[Path] | None = None,
) -> int:
    try:
        passphrase = check_passphrase(env.get("DATA_PASSPHRASE"))
    except CryptoError as e:
        log(f"FEHLER: {e} Lege das Secret DATA_PASSPHRASE an (mind. 10 Zeichen).")
        set_output("publish", "false")
        return 2

    tz = ZoneInfo(env.get("PULS_TIMEZONE") or "Europe/Berlin")
    now = now or dt.datetime.now(tz)
    today = now.date()
    cache_dir.mkdir(parents=True, exist_ok=True)

    try:
        store, salt = load_store(cache_dir, site_url, passphrase, fresh_ok=truthy(inputs.get("full_refresh")), wait=sleep)
    except StoreUnavailable as e:
        log(f"FEHLER: {e}")
        set_output("publish", "false")  # sonst ginge die Seite ohne Daten online
        return 1
    fresh = salt is None  # wirklich neu: es gab noch nie Daten
    guard = None if fresh else store_guard(store)

    # Einmalig: Garmins Bewertungen aus älteren Daten entfernen (nur die Anzahl Tage ins Log)
    if store.get("cleanV") != CLEAN_VERSION:
        n_clean = drop_garmin_scores(store)
        store["cleanV"] = CLEAN_VERSION
        if n_clean:
            log(f"Garmin-Bewertungen aus {n_clean} Tag(en) entfernt – Puls rechnet selbst.")

    def save() -> bool:
        ok = write_store(store, cache_dir, passphrase, salt, out_dir, guard=guard, today=today)
        set_output("publish", "true" if ok else "false")
        return ok

    # Walking-Pad-Schritte vom iPhone-Kurzbefehl (werden auch gespeichert, wenn Garmin hakt)
    walk_raw = inputs.get("walk")
    if walk_raw:
        samples = walkpad.parse_input(str(walk_raw), tz, walkpad.personal_stride(store, today))
        changed = walkpad.merge(store, samples)
        log(f"Walking-Pad: {len(samples)} Einträge erkannt, {changed} Tag(e) aktualisiert.")
        if not samples and str(walk_raw).strip(" ;|#\n"):
            log(f"Walking-Pad: Format nicht erkannt ({walkpad.describe_format(str(walk_raw))}).")
    walkpad.refresh(store, today, DETAIL_DAYS)

    # Öffentlicher Import-Schlüssel (für Krank-Einträge aus dem Kalender, ohne dein Passwort zu kennen)
    ikey = import_key(store)
    write_atomic(cache_dir / "import-key.json", json.dumps({"v": 1, "alg": "X25519-HKDF-SHA256-AES256GCM", "pub": import_public(ikey)}))
    log(f"Import-Schlüssel (öffentlich): {import_public(ikey)}")

    # Zustand der App (verschlüsselt): Einstellungen, Push-Auswahl, Infekt-Angaben, Garmin-Code
    app_code: str | None = None
    if inputs.get("illness"):
        try:
            app_code = apply_app_state(store, read_app_state(inputs["illness"], passphrase), cache_dir)
        except (CryptoError, ValueError, TypeError, AttributeError):
            log("App-Zustand: nicht lesbar – übersprungen.")

    # Krank-Einträge aus deinem Kalender: verschlüsselt geschickt (Import) …
    if inputs.get("import"):
        try:
            data = open_import(json.loads(str(inputs["import"])), ikey)
            store.setdefault("illness", {})["cal"] = clean_cal(data.get("cal") if isinstance(data, dict) else None)
            log("Infekt-Lernen: Kalender-Einträge übernommen.")
        except (CryptoError, ValueError, TypeError, AttributeError):
            log("Import: nicht lesbar – übersprungen.")
    # … oder bei jedem Lauf direkt aus der privaten iCal-Adresse (in der App hinterlegt)
    ics_url = (store.get("illness") or {}).get("ics")
    if ics_url:
        try:
            store["illness"]["cal"] = kalender.sick_episodes(kalender.fetch_ics(ics_url), today)
            log("Kalender: Krank-Einträge abgeglichen.")
        except Exception as e:  # noqa: BLE001 – Netz/Format: letzter Stand bleibt
            log(f"Kalender: nicht lesbar ({type(e).__name__}) – letzter Stand bleibt.")

    # Push/Pull-Markierungen aus der App (für den Trainingskalender)
    if inputs.get("labels"):
        store["labels"] = kalender.merge_labels(store.get("labels"), inputs.get("labels"))

    # Passwort-Login nur beim ersten Lauf, bei „Neu anmelden“ oder von Hand gestartet (ohne Code-Pflicht) –
    # automatische Läufe sollen bei Garmin keine Code-Mails und keine Kontosperre auslösen
    try:
        api = connect(
            garmin_module.Garmin,
            cache_dir=cache_dir,
            passphrase=passphrase,
            email=env.get("GARMIN_EMAIL") or None,
            password=env.get("GARMIN_PASSWORD") or None,
            secret_tokens=env.get("GARMIN_TOKENS") or None,
            mfa_code=str(inputs.get("mfa_code") or "").strip() or app_code,
            errors=garmin_module,
            allow_login=login_allowed(inputs, env, cache_dir, fresh),
            login_blocked=login_blocked(store, now),
            token_dirs=token_dirs or (),
            log=log,
        )
    except GarminUnavailable as e:
        # Garmin nicht erreichbar: kein Anmeldefehler – Anmelde-Stand und Zeitstempel bleiben
        log(f"WARNUNG: {e}")
        st = store.setdefault("status", {})
        st["sync"] = "garmin_down"
        st["checked"] = now.isoformat(timespec="seconds")
        return 0 if save() else 1
    except MfaRequired as e:
        log(f"AKTION NÖTIG: {e}")
        mark_auth(store, "mfa", now)
        save()
        return 3
    except AuthProblem as e:
        log(f"FEHLER: {e}")
        mark_auth(store, "error", now, block=e.block)
        save()
        return 1

    backfill = int(env.get("BACKFILL_DAYS") or 90)
    full = truthy(inputs.get("full_refresh"))
    days = dates_to_fetch(store, today, backfill, full)
    log(f"Hole {len(days)} Tag(e).")  # ohne Datum: das Log ist öffentlich

    too_many = error_class(garmin_module, "GarminConnectTooManyRequestsError")
    auth_error = error_class(garmin_module, "GarminConnectAuthenticationError")
    fetch = Fetcher(api, garmin_module, pause=pause)
    status = "ok"
    history_more: str | None = None
    crashed = False
    # Ab hier gilt: was schon geholt ist, wird immer gespeichert – auch wenn etwas schiefgeht
    try:
        try:
            profile = fetch("get_user_profile")
            if profile is not FAILED:
                normalized = normalize_profile(profile)
                if normalized:
                    store["profile"] = normalized
            answered: set[str] = set()
            updated = sync_days(fetch, store, days, today, tz, answered)
            # Reparatur-Versuche nur für Tage zählen, zu denen Garmin geantwortet hat (Ausfall kostet keinen)
            note_repairs(store, [d for d in days if d.isoformat() in answered], today)
            # Einheiten der letzten 2 Wochen immer neu holen: Änderungen in Garmin Connect (z. B. korrigierte
            # Sportart) kommen so an – eine einzige Abfrage
            act_days = sorted(set(days) | {today - dt.timedelta(days=k) for k in range(ACT_REFRESH_DAYS)})
            n_acts = sync_activities(fetch, store, act_days, today)
            log(f"Aktualisiert: {updated} Tage, {n_acts} Aktivitäten, {fetch.calls} Abfragen, {fetch.failures} ohne Antwort.")
            if store.get("actsV") != ACTS_VERSION:
                n_all = refresh_all_activities(fetch, store, today)
                log("Einheiten: alle Messwerte je Sportart neu geholt." if n_all is not None else "Einheiten: Neuabruf klappt beim nächsten Mal.")
            # Neues Format der Nächte: ältere Nächte gestaffelt neu holen (nicht in Verlauf-Läufen, die holen schon viel)
            if store.get("daysV") != DAYS_VERSION and fetch.ok and not want_history_run(inputs):
                try:
                    fetched = {d.isoformat() for d in days}
                    n_new = refetch_nights(fetch, store, today, tz, fetched)
                    if n_new:
                        left = len(refetch_batch(store, fetched, MAX_DAYS)) if store.get("daysV") != DAYS_VERSION else 0
                        log(f"Nächte im neuen Format: {n_new} neu geholt, {left} offen.")
                except too_many:
                    log("Nächte im neuen Format: Garmin bremst – geht beim nächsten Mal weiter.")
            if inputs.get("diag"):
                log_diagnosis(fetch, store, today, str(inputs["diag"]).strip(), cache_dir / "diag.json")
        except too_many:
            log("WARNUNG: Garmin bremst gerade (zu viele Anfragen). Gespeichert wird, was schon da ist.")
            status = "partial"
        except auth_error:
            log("WARNUNG: Garmin hat die Anmeldung während des Abrufs abgelehnt.")
            status = "partial"
        if fetch.ok == 0:
            status = "garmin_down"

        # Verlauf nachladen: ältere Tage in Etappen, bis der erste Tag deiner Uhr erreicht ist
        want_history = str(inputs.get("history") or "").strip().lower()
        if status == "ok" and want_history_run(inputs):
            chunk = int(want_history) if want_history.isdigit() else HISTORY_CHUNK
            batch = history_batch(store, today, min(chunk, 120))
            done_days: list[dt.date] = []
            try:
                for day in batch:
                    sync_days(fetch, store, [day], today, tz)
                    advance_history(store, day, today)
                    done_days.append(day)
                    if store["history"].get("done"):
                        break
                if done_days:
                    sync_activities(fetch, store, done_days, today)
            except too_many:
                log("Verlauf: Garmin bremst – geht beim nächsten Mal weiter, wo es aufgehört hat.")
                status = "partial"
            except auth_error:
                log("Verlauf: Garmin hat die Anmeldung abgelehnt – geht beim nächsten Mal weiter.")
                status = "partial"
            h = store.get("history") or {}
            loaded = len(done_days)  # nur echt geladene Tage zählen (die Stichprobe unten zählt nicht mit)
            # „Anfang“ erreicht? Einmal weiter zurück nachsehen, ob vor einer Lücke noch ältere Daten liegen
            if h.get("done") and not h.get("probed") and status == "ok":
                try:
                    older = probe_older(fetch, store, today)
                    h["probed"] = True
                    if older:
                        h.update({"done": False, "empty": 0, "next": (older + dt.timedelta(days=1)).isoformat()})
                        log("Verlauf: vor einer Lücke gibt es ältere Daten – es geht dort weiter.")
                        done_days = done_days or [older]
                    store["history"] = h
                except (too_many, auth_error):
                    status = "partial"
            if h.get("done"):
                log(f"Verlauf vollständig (davor bis {PROBE_DAYS} Tage stichprobenartig geprüft).")
            elif loaded:
                log(f"Verlauf: {loaded} ältere Tag(e) geladen – es geht weiter.")
            history_more = "true" if not h.get("done") and status == "ok" and done_days else "false"
    except Exception as e:  # noqa: BLE001 – unerwartet: trotzdem speichern, nur Art und Stelle ins Log
        log(f"FEHLER: Abruf abgebrochen ({type(e).__name__} in {_where(e)}). Gespeichert wird, was schon da ist.")
        status, crashed = "partial", True
        if history_more is not None:
            history_more = "false"
    finally:
        try:  # Tokens sichern und aufräumen – darf das Speichern nie verhindern
            save_tokens(api, cache_dir, passphrase)
            walkpad.refresh(store, today, DETAIL_DAYS)
            prune(store, today)
        except Exception as e:  # noqa: BLE001
            log(f"FEHLER: Aufräumen abgebrochen ({type(e).__name__} in {_where(e)}).")
            crashed = True
        if fetch.ok == 0:
            status = "garmin_down"
        store["v"] = STORE_VERSION
        store["tz"] = str(tz)
        stamp = now.isoformat(timespec="seconds")
        if status == "garmin_down":
            # Kein falsches „ok“: Zeitstempel bleiben beim letzten echten Garmin-Stand
            log(f"WARNUNG: Garmin antwortet nicht – {fetch.failures} von {fetch.calls} Abfragen ohne Antwort. Der letzte Stand bleibt.")
        else:
            store["generated"] = stamp
            store["garminAt"] = stamp  # letzter echter Garmin-Stand
        ack = (store.get("status") or {}).get("ack")
        store["status"] = {"auth": "ok", "sync": status, "checked": stamp}
        if isinstance(ack, dict) and ack:
            store["status"]["ack"] = ack  # Bestätigungen für die App bleiben
        saved = save()
        if history_more is not None:
            set_output("history_more", history_more if saved else "false")
    if not saved:
        return 1
    try:
        kalender.write_calendar(store, cache_dir, passphrase, now)
        log("Trainingskalender aktualisiert.")
    except Exception as e:  # der Kalender darf den Abruf nie stören
        log(f"Trainingskalender nicht geschrieben ({type(e).__name__}).")
    return 1 if crashed else 0


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--cache", default=".puls-cache", help="Ordner für Zwischenspeicher")
    parser.add_argument("--site-url", default=os.getenv("PULS_SITE_URL"), help="URL der App (Fallback für alte Daten)")
    parser.add_argument("--out", default=None, help="Zusätzlich hierhin schreiben (z. B. _site)")
    parser.add_argument("--tokens", default=None, help="Weiterer Ordner mit Garmin-Tokens (von der Morgenwache)")
    args = parser.parse_args(argv)

    import garminconnect  # erst hier, damit die Tests ohne Netzwerk laufen

    return run(
        garmin_module=garminconnect,
        cache_dir=Path(args.cache),
        site_url=args.site_url or None,
        out_dir=Path(args.out) if args.out else None,
        env=dict(os.environ),
        inputs=event_inputs(),
        token_dirs=[Path(args.tokens)] if args.tokens else None,
    )


if __name__ == "__main__":
    sys.exit(main())
