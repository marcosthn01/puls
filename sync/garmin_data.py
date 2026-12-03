"""Verdichtet die Garmin-Antworten auf das, was die App braucht.

Alle Funktionen hier sind rein (kein Netzwerk) und werden in tests/test_sync.py
mit Beispielantworten geprüft. Fehlt ein Feld, wird es einfach weggelassen.

Von Garmin kommen nur Messwerte. Garmins eigene Bewertungen (Schlaf-Score, Body Battery,
HRV-Status und -Band, Trainingseffekt und -last, VO₂max, Laktatschwelle) speichert Puls
bewusst nicht – jede Bewertung rechnet Puls selbst.

Zeitangaben für den Schlaf sind Minuten relativ zu Mitternacht des Aufwachtags:
-48 = 23:12 am Vorabend, 418 = 06:58.
"""

from __future__ import annotations

import datetime as dt
import re
import statistics
from typing import Any
from zoneinfo import ZoneInfo

HR_BIN_START = 30
HR_BIN_WIDTH = 5
HR_BINS = 39  # 30 … 224 bpm
SERIES_STEP_MIN = 10
MAX_GAP_MS = 5 * 60 * 1000

SLEEP_LEVELS = {0: 0, 1: 1, 2: 2, 3: 3}  # 0 Tief, 1 Leicht, 2 REM, 3 Wach


def num(value: Any) -> float | int | None:
    if isinstance(value, bool) or value is None:
        return None
    if isinstance(value, (int, float)):
        if value != value:  # NaN
            return None
        return value
    return None


def rnd(value: Any, digits: int = 1) -> float | int | None:
    v = num(value)
    if v is None:
        return None
    return int(round(v)) if digits == 0 else round(float(v), digits)


def compact(d: dict[str, Any]) -> dict[str, Any]:
    return {k: v for k, v in d.items() if v is not None and v != [] and v != {}}


def local_dt(ms: float, tz: ZoneInfo) -> dt.datetime:
    return dt.datetime.fromtimestamp(ms / 1000, tz)


def minutes_rel(local: dt.datetime, day: dt.date) -> int:
    """Minuten zwischen Mitternacht von ``day`` und ``local`` (Wanduhrzeit)."""
    wall = local.replace(tzinfo=None)
    return round((wall - dt.datetime.combine(day, dt.time())).total_seconds() / 60)


def parse_gmt(text: str) -> dt.datetime | None:
    """'2026-11-08T22:10:00.0' -> UTC-datetime."""
    if not isinstance(text, str) or len(text) < 19:
        return None
    try:
        return dt.datetime.strptime(text[:19], "%Y-%m-%dT%H:%M:%S").replace(
            tzinfo=dt.timezone.utc
        )
    except ValueError:
        return None


def _find_skin_temp(*sources: dict[str, Any]) -> float | None:
    for src in sources:
        if not isinstance(src, dict):
            continue
        for key, value in src.items():
            k = key.lower()
            if "skintemp" in k and ("deviation" in k or "delta" in k) and num(value) is not None:
                v = float(value)
                if -5 < v < 5:
                    return round(v, 2)
    return None


# ---------------------------------------------------------------- Feindaten der Nacht
#
# Aus Listen, die get_sleep_data und get_hrv_data ohnehin liefern. Die Feldnamen sind nicht an einer echten
# Antwort der Venu 4S geprüft (garminconnect typisiert nur die Zusammenfassung) – deshalb defensiv: Fehlt eine
# Liste oder hat sie ein anderes Format, fehlt nur der abgeleitete Wert, nie die Nacht. Die Inventur
# (schema_of) zeigt, was Garmin wirklich schickt.

NIGHT_STEP_MIN = 5  # Kurven der Nacht in 5-Minuten-Schritten
NIGHT_MIN_SLOTS = 12  # Puls-Tief erst ab 1 Std. Puls in der Nacht
SPO2_MIN_POINTS = 30  # SpO₂-Werte erst ab 30 Messungen in der Nacht
ODI_DROP = 3  # Abfall um mind. 3 %-Punkte unter die gleitende Basis
ODI_BASE_MS = 10 * 60 * 1000  # Basis = Median der letzten 10 Min. ohne Abfall


def ts_ms(value: Any) -> float | None:
    """Zeitpunkt in Millisekunden (UTC): Zahl in ms oder GMT-Text '2026-11-08T22:10:00.0'."""
    v = num(value)
    if v is not None:
        return float(v) if v > 1e11 else None  # Sekunden oder Unsinn: nicht raten
    t = parse_gmt(value)
    return t.timestamp() * 1000 if t else None


def _points(items: Any, value_keys: tuple[str, ...], time_keys: tuple[str, ...], lo: float, hi: float) -> list[tuple[float, float]]:
    """[(ms, Wert)] aus einer Garmin-Liste von Objekten, nach Zeit sortiert; unplausible Werte fallen weg."""
    out: list[tuple[float, float]] = []
    if not isinstance(items, list):
        return out
    for item in items:
        if not isinstance(item, dict):
            continue
        t = next((x for k in time_keys if (x := ts_ms(item.get(k))) is not None), None)
        v = next((x for k in value_keys if (x := num(item.get(k))) is not None), None)
        if t is not None and v is not None and lo <= v <= hi:
            out.append((t, float(v)))
    out.sort()
    return out


def _find_list(raw: dict[str, Any], primary: str, *needles: str) -> Any:
    """Liste unter ``primary`` – sonst die erste Liste, deren Name alle ``needles`` enthält (Groß/klein egal)."""
    if isinstance(raw.get(primary), list):
        return raw[primary]
    for key, value in raw.items():
        if isinstance(value, list) and needles and all(n in str(key).lower() for n in needles):
            return value
    return None


def _slots(points: list[tuple[float, float]], start_ms: float, end_ms: float) -> dict[int, float]:
    """Mittelwert je 5-Minuten-Abschnitt ab Einschlafen (nur Punkte innerhalb der Nacht)."""
    acc: dict[int, list[float]] = {}
    step = NIGHT_STEP_MIN * 60_000
    for t, v in points:
        if start_ms <= t < end_ms:
            acc.setdefault(int((t - start_ms) // step), []).append(v)
    return {k: sum(v) / len(v) for k, v in acc.items()}


def _curve(slots: dict[int, float]) -> list[int | None] | None:
    if not slots:
        return None
    return [round(slots[k]) if k in slots else None for k in range(max(slots) + 1)]


def _deep_intervals(raw: dict[str, Any]) -> list[tuple[float, float]]:
    out = []
    for item in raw.get("sleepLevels") or []:
        if not isinstance(item, dict) or num(item.get("activityLevel")) != 0:
            continue
        s, e = ts_ms(item.get("startGMT")), ts_ms(item.get("endGMT"))
        if s is not None and e is not None and e > s:
            out.append((s, e))
    return out


def _odi(points: list[tuple[float, float]]) -> int:
    """Zahl der Abfälle um mind. 3 %-Punkte unter die gleitende Basis (Median der 10 Min. davor, ohne Abfälle).
    Ein Abfall endet, wenn der Wert wieder bis 1 Punkt an seine Basis herankommt – oder nach 10 Min.: Dann gilt das
    neue Niveau als Basis (sonst zählte nach einem dauerhaft tieferen Niveau kein weiterer Abfall mehr)."""
    events = 0
    base_pts: list[tuple[float, float]] = []
    event_base: float | None = None
    event_at = 0.0
    for t, v in points:
        base_pts = [p for p in base_pts if p[0] >= t - ODI_BASE_MS]
        if event_base is not None:
            if v >= event_base - 1 or t - event_at > ODI_BASE_MS:
                event_base = None
                base_pts.append((t, v))
            continue
        if len(base_pts) >= 3:
            base = statistics.median(p[1] for p in base_pts)
            if v <= base - ODI_DROP:
                events += 1
                event_base, event_at = base, t
                continue
        base_pts.append((t, v))
    return events


def night_details(
    raw: dict[str, Any], hrv_raw: Any, start_ms: float | None, end_ms: float | None, keep_curves: bool
) -> dict[str, Any]:
    """Puls- und HRV-Verlauf, Unruhe, SpO₂ und Atemspanne einer Nacht – nur Messwerte, jede Bewertung rechnet die App.

    hrLo: tiefster 5-Min.-Schnitt des Schlafpulses, hrLoAt: Anteil der Nacht bis dahin (0–1), hrAvg: Schnitt,
    hrvDeep: Median der 5-Min.-HRV in Tiefschlaf-Phasen, restless: Unruhe-Momente, spo2Lo: tiefster SpO₂-Wert,
    spo2Min90: Minuten unter 90 %, odi: Abfälle ≥ 3 % je Stunde Messung, respLo/respHi: Atemspanne.
    Mit ``keep_curves`` (14 Tage) zusätzlich hrC/hrvC: 5-Min.-Werte ab Einschlafen (None = Lücke).
    """
    dto = raw.get("dailySleepDTO") if isinstance(raw.get("dailySleepDTO"), dict) else {}
    out: dict[str, Any] = {
        "restless": next((rnd(v, 0) for v in (raw.get("restlessMomentsCount"), dto.get("restlessMomentsCount")) if num(v) is not None), None),
        "respLo": rnd(dto.get("lowestRespirationValue")),
        "respHi": rnd(dto.get("highestRespirationValue")),
    }
    night = bool(start_ms and end_ms and end_ms > start_ms)
    if not night:
        return compact(out)
    dur_min = (end_ms - start_ms) / 60_000

    # Schlafpuls (etwa alle 2 Min.)
    hr = _points(_find_list(raw, "sleepHeartRate", "sleep", "heartrate"), ("value",), ("startGMT",), 25, 220)
    hr_slots = _slots(hr, start_ms, end_ms)
    if len(hr_slots) >= NIGHT_MIN_SLOTS:
        low = min(hr_slots, key=lambda k: (hr_slots[k], k))  # gleich tief: der frühere Abschnitt
        inside = [v for t, v in hr if start_ms <= t < end_ms]
        out["hrLo"] = round(hr_slots[low])
        out["hrLoAt"] = round(min(1.0, max(0.0, (low + 0.5) * NIGHT_STEP_MIN / dur_min)), 2)
        out["hrAvg"] = round(sum(inside) / len(inside))
        if keep_curves:
            out["hrC"] = _curve(hr_slots)

    # HRV (RMSSD) alle 5 Min. aus get_hrv_data
    readings = hrv_raw.get("hrvReadings") if isinstance(hrv_raw, dict) else None
    hrv = _points(readings, ("hrvValue", "value"), ("readingTimeGMT", "startGMT"), 1, 300)
    deep = _deep_intervals(raw)
    in_deep = [v for t, v in hrv if any(s <= t < e for s, e in deep)]
    if len(in_deep) >= 2:
        out["hrvDeep"] = round(statistics.median(in_deep))
    if keep_curves:
        hrv_slots = _slots(hrv, start_ms, end_ms)
        if len(hrv_slots) >= NIGHT_MIN_SLOTS:
            out["hrvC"] = _curve(hrv_slots)

    # SpO₂ (nur bei Pulsoximetrie im Schlaf)
    spo2 = _points(_find_list(raw, "wellnessEpochSPO2DataDTOList", "spo2", "epoch"), ("spo2Reading", "value"), ("epochTimestamp", "startGMT"), 50, 100)
    spo2 = [(t, v) for t, v in spo2 if start_ms <= t < end_ms]
    if len(spo2) >= SPO2_MIN_POINTS:
        gaps = [b[0] - a[0] for a, b in zip(spo2, spo2[1:]) if b[0] > a[0]]
        step_min = min(5.0, max(1.0, statistics.median(gaps) / 60_000)) if gaps else 1.0
        hours = len(spo2) * step_min / 60
        out["spo2Lo"] = round(min(v for _, v in spo2))
        out["spo2Min90"] = round(sum(step_min for _, v in spo2 if v < 90))
        out["odi"] = round(_odi(spo2) / hours, 1) if hours >= 1 else None

    # Atemspanne: aus der Zusammenfassung, sonst aus den Atem-Epochen
    if out.get("respLo") is None or out.get("respHi") is None:
        resp = _points(_find_list(raw, "wellnessEpochRespirationDataDTOList", "respiration"), ("respirationValue", "value"), ("startTimeGMT", "startGMT"), 4, 60)
        resp = [v for t, v in resp if start_ms <= t < end_ms]
        if len(resp) >= SPO2_MIN_POINTS:
            out["respLo"] = out.get("respLo") if out.get("respLo") is not None else rnd(min(resp))
            out["respHi"] = out.get("respHi") if out.get("respHi") is not None else rnd(max(resp))
    return compact(out)


# Schlüssel, die nach einer Garmin-Bewertung aussehen – die Inventur im Speicher lässt sie weg (Puls liest sie nie)
GARMIN_RATING_KEY = re.compile(r"score|readiness|battery|vo2|feedback|qualifier|insight|baseline|status|need|^bb", re.I)


def schema_of(value: Any, depth: int = 3, skip: re.Pattern[str] | None = None) -> Any:
    """Nur der Aufbau einer Antwort, keine Werte: Schlüsselnamen, Listenlängen und Typen.
    ``skip``: Schlüssel, die ganz wegfallen (z. B. Garmins Bewertungen)."""
    if isinstance(value, dict):
        if depth <= 0:
            return f"dict[{len(value)}]"
        return {str(k)[:60]: schema_of(v, depth - 1, skip) for k, v in list(value.items())[:150] if not (skip and skip.search(str(k)))}
    if isinstance(value, (list, tuple)):
        out: dict[str, Any] = {"len": len(value)}
        item = next((x for x in value if x is not None), None)
        if isinstance(item, dict):
            out["item"] = schema_of(item, max(depth - 1, 1), skip)
        elif item is not None:
            out["item"] = f"list[{len(item)}]" if isinstance(item, (list, tuple)) else _type_name(item)
        return out
    return _type_name(value)


def _type_name(value: Any) -> str:
    if value is None:
        return "null"
    if isinstance(value, bool):
        return "bool"
    if isinstance(value, int):
        return "int"
    if isinstance(value, float):
        return "float"
    if isinstance(value, str):
        return "str"
    return type(value).__name__


def watch_sync(raw: Any) -> str | None:
    """Wann die Uhr zuletzt mit Garmin Connect synchronisiert hat (stats.lastSyncTimestampGMT) – als UTC-Zeit."""
    if not isinstance(raw, dict):
        return None
    ms = ts_ms(raw.get("lastSyncTimestampGMT"))
    if ms is None:
        return None
    return dt.datetime.fromtimestamp(ms / 1000, dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def normalize_sleep(
    raw: dict[str, Any] | None, day: dt.date, tz: ZoneInfo, keep_levels: bool, hrv: Any = None
) -> dict[str, Any] | None:
    """Schlaf einer Nacht. ``hrv`` = Antwort von get_hrv_data (für die HRV im Tiefschlaf und die HRV-Kurve);
    ``keep_levels`` (14 Tage) behält Schlafphasen und die Puls-/HRV-Kurven der Nacht."""
    if not isinstance(raw, dict):
        return None
    dto = raw.get("dailySleepDTO") or {}
    duration = num(dto.get("sleepTimeSeconds"))
    if not duration or duration < 30 * 60:
        return None

    out: dict[str, Any] = {"dur": int(duration)}
    start_ms = num(dto.get("sleepStartTimestampGMT"))
    end_ms = num(dto.get("sleepEndTimestampGMT"))
    if start_ms and end_ms and end_ms > start_ms:
        out["bed"] = minutes_rel(local_dt(start_ms, tz), day)
        out["wake"] = minutes_rel(local_dt(end_ms, tz), day)

    for key, src in (
        ("deep", "deepSleepSeconds"),
        ("light", "lightSleepSeconds"),
        ("rem", "remSleepSeconds"),
        ("awake", "awakeSleepSeconds"),
        ("nap", "napTimeSeconds"),
    ):
        v = num(dto.get(src))
        if v is not None:
            out[key] = int(v)

    out["awakeCount"] = rnd(dto.get("awakeCount"), 0)
    out["stress"] = rnd(dto.get("avgSleepStress"))
    out["resp"] = rnd(dto.get("averageRespirationValue"))
    out["spo2"] = rnd(dto.get("averageSpO2Value") or dto.get("avgSpO2"))
    out["rhr"] = rnd(raw.get("restingHeartRate"), 0)
    out["hrv"] = rnd(raw.get("avgOvernightHrv") or dto.get("avgSleepHRV"))
    out["skinTemp"] = _find_skin_temp(dto, raw)

    # Garmins Schlafbedarf (sleepNeed) bleibt draußen: Puls lernt den Bedarf selbst aus deinen freien Nächten

    if keep_levels and start_ms:
        levels = []
        for item in raw.get("sleepLevels") or []:
            if not isinstance(item, dict):
                continue
            s, e = parse_gmt(item.get("startGMT")), parse_gmt(item.get("endGMT"))
            level = num(item.get("activityLevel"))
            if not s or not e or level is None or int(level) not in SLEEP_LEVELS:
                continue
            s_min = round((s.timestamp() * 1000 - start_ms) / 60000)
            e_min = round((e.timestamp() * 1000 - start_ms) / 60000)
            if e_min > s_min:
                levels.append([s_min, e_min, SLEEP_LEVELS[int(level)]])
        out["levels"] = levels

    # Feindaten der Nacht (Puls-Tief, HRV im Tiefschlaf, SpO₂, Atemspanne) – Kurven nur mit keep_levels
    out.update(night_details(raw, hrv, start_ms, end_ms, keep_curves=keep_levels))
    return compact(out)


def normalize_hrv(raw: dict[str, Any] | None) -> dict[str, Any] | None:
    if not isinstance(raw, dict):
        return None
    summary = raw.get("hrvSummary") or {}
    avg = num(summary.get("lastNightAvg"))
    if not avg:
        return None
    # Nur Messwerte – Garmins HRV-Status und Normalband nicht (Puls lernt die eigene Basis)
    return compact(
        {
            "avg": rnd(avg),
            "weekly": rnd(summary.get("weeklyAvg")),
            "peak": rnd(summary.get("lastNight5MinHigh")),
        }
    )


STATS_FIELDS = {
    "steps": ("totalSteps", 0),
    "stepGoal": ("dailyStepGoal", 0),
    "dist": ("totalDistanceMeters", 0),
    "kcal": ("totalKilocalories", 0),
    "activeKcal": ("activeKilocalories", 0),
    "floors": ("floorsAscended", 0),
    "imMod": ("moderateIntensityMinutes", 0),
    "imVig": ("vigorousIntensityMinutes", 0),
    "stress": ("averageStressLevel", 0),
    "stressMax": ("maxStressLevel", 0),
    "stressHigh": ("highStressDuration", 0),
    "stressMed": ("mediumStressDuration", 0),
    "stressLow": ("lowStressDuration", 0),
    "stressRest": ("restStressDuration", 0),
    "rhr": ("restingHeartRate", 0),
    "hrMin": ("minHeartRate", 0),
    "hrMax": ("maxHeartRate", 0),
    "respAwake": ("avgWakingRespirationValue", 1),
    "spo2": ("averageSpo2", 0),
}


def normalize_stats(raw: dict[str, Any] | None) -> dict[str, Any] | None:
    if not isinstance(raw, dict):
        return None
    out = {}
    for key, (src, digits) in STATS_FIELDS.items():
        v = rnd(raw.get(src), digits)
        if v is not None and not (key.startswith("stress") and v < 0):
            out[key] = v
    # Sitzzeit in Minuten, tiefster SpO₂-Wert des Tages, Puls-Alarme der Uhr (nur wenn es welche gab)
    sit = num(raw.get("sedentarySeconds"))
    if sit is not None and 0 <= sit <= 86400:
        out["sit"] = round(sit / 60)
    spo2 = rnd(raw.get("lowestSpo2"), 0)
    if spo2 is not None and 50 <= spo2 <= 100:
        out["spo2Lo"] = spo2
    alerts = rnd(raw.get("abnormalHeartRateAlertsCount"), 0)
    if alerts is not None and 0 < alerts < 1000:
        out["hrAlerts"] = alerts
    return out or None


def normalize_heart(
    raw: dict[str, Any] | None, day: dt.date, tz: ZoneInfo, keep_series: bool
) -> dict[str, Any] | None:
    """Tagespuls als Histogramm (Minuten je 5-bpm-Bereich) und optional als 10-Minuten-Kurve.

    Das Histogramm reicht, um die Belastung (TRIMP) mit beliebigem Max-Puls zu berechnen.
    """
    if not isinstance(raw, dict):
        return None
    points = []
    for item in raw.get("heartRateValues") or []:
        if not isinstance(item, (list, tuple)) or len(item) < 2:
            continue
        ts, bpm = num(item[0]), num(item[1])
        if ts and bpm and 25 < bpm < 240:
            points.append((float(ts), float(bpm)))
    if len(points) < 10:
        return None
    points.sort()

    gaps = [b[0] - a[0] for a, b in zip(points, points[1:]) if b[0] > a[0]]
    typical = statistics.median(gaps) if gaps else 120_000
    typical = min(max(typical, 15_000), MAX_GAP_MS)

    hist = [0.0] * HR_BINS
    for i, (ts, bpm) in enumerate(points):
        gap = points[i + 1][0] - ts if i + 1 < len(points) else typical
        if gap <= 0 or gap > MAX_GAP_MS:  # Uhr nicht getragen: nicht hochrechnen
            gap = typical
        idx = min(max(int((bpm - HR_BIN_START) // HR_BIN_WIDTH), 0), HR_BINS - 1)
        hist[idx] += gap / 60_000

    out: dict[str, Any] = {
        "hist": [round(m, 1) for m in hist],
        "max": rnd(raw.get("maxHeartRate"), 0),
        "min": rnd(raw.get("minHeartRate"), 0),
        "rhr": rnd(raw.get("restingHeartRate"), 0),
    }

    if keep_series:
        buckets: dict[int, list[float]] = {}
        for ts, bpm in points:
            local = local_dt(ts, tz)
            if local.date() != day:
                continue
            minute = local.hour * 60 + local.minute
            buckets.setdefault(minute // SERIES_STEP_MIN, []).append(bpm)
        out["series"] = [
            [b * SERIES_STEP_MIN, round(sum(v) / len(v))] for b, v in sorted(buckets.items())
        ]
    return compact(out)


def _bucket_series(points: list[tuple[float, float]], day: dt.date, tz: ZoneInfo) -> list[list[int]]:
    buckets: dict[int, list[float]] = {}
    for ts, value in points:
        local = local_dt(ts, tz)
        if local.date() != day:
            continue
        buckets.setdefault((local.hour * 60 + local.minute) // SERIES_STEP_MIN, []).append(value)
    return [[b * SERIES_STEP_MIN, round(sum(v) / len(v))] for b, v in sorted(buckets.items())]


def normalize_stress(raw: dict[str, Any] | None, day: dt.date, tz: ZoneInfo) -> dict[str, Any] | None:
    """Stress (0–100, von der Uhr aus der HRV gemessen) im Tagesverlauf, als 10-Minuten-Werte.

    Body Battery ist eine Garmin-Bewertung und bleibt weg."""
    if not isinstance(raw, dict):
        return None
    stress = []
    for item in raw.get("stressValuesArray") or []:
        if isinstance(item, (list, tuple)) and len(item) >= 2:
            ts, val = num(item[0]), num(item[1])
            if ts and val is not None and 0 <= val <= 100:  # -1/-2 = nicht messbar
                stress.append((float(ts), float(val)))
    return compact({"stress": _bucket_series(stress, day, tz)}) or None


def normalize_steps(raw: Any, day: dt.date, tz: ZoneInfo) -> list[int] | None:
    """Schritte je 15 Minuten (96 Werte, Ortszeit) – zum Abgleich mit dem Walking-Pad."""
    if not isinstance(raw, list):
        return None
    slots = [0] * 96
    seen = False
    for item in raw:
        if not isinstance(item, dict):
            continue
        start = parse_gmt(item.get("startGMT"))
        steps = num(item.get("steps"))
        if start is None or steps is None:
            continue
        local = start.astimezone(tz)
        if local.date() != day:
            continue
        seen = True
        slots[(local.hour * 60 + local.minute) // 15] += int(steps)
    return slots if seen else None


def _exercises(raw: Any) -> list[dict[str, Any]] | None:
    """Übungen einer Kraft-Einheit (Garmin erkennt sie am Handgelenk): Kategorie, Sätze, Wiederholungen."""
    if not isinstance(raw, list):
        return None
    out = []
    for item in raw:
        if not isinstance(item, dict):
            continue
        cat = item.get("category")
        if not isinstance(cat, str) or not cat:
            continue
        sub = item.get("subCategory")
        ex = compact({"c": cat[:40], "sc": sub[:40] if isinstance(sub, str) and sub else None, "s": rnd(item.get("sets"), 0), "r": rnd(item.get("reps"), 0)})
        if ex.get("r") or (ex.get("s") and cat != "UNKNOWN"):
            out.append(ex)
    return out[:20] or None


def normalize_activity(raw: dict[str, Any]) -> tuple[str, dict[str, Any]] | None:
    if not isinstance(raw, dict):
        return None
    start = raw.get("startTimeLocal")
    if not isinstance(start, str) or len(start) < 16:
        return None
    activity_type = raw.get("activityType") or {}
    if not isinstance(activity_type, dict):
        activity_type = {}
    zones = [rnd(raw.get(f"hrTimeInZone_{i}"), 0) for i in range(1, 6)]

    def first(*keys: str, digits: int = 0) -> float | int | None:
        for k in keys:
            v = rnd(raw.get(k), digits)
            if v is not None:
                return v
        return None

    act = compact(
        {
            "id": raw.get("activityId"),
            "name": raw.get("activityName") if isinstance(raw.get("activityName"), str) else None,
            # Sportart genau so, wie auf der Uhr gewählt (z. B. indoor_cycling) + übergeordnete Art
            "type": activity_type.get("typeKey"),
            "ptype": num(activity_type.get("parentTypeId")),
            "start": start[11:16],
            "dur": rnd(raw.get("duration"), 0),
            "moving": rnd(raw.get("movingDuration"), 0),
            "dist": rnd(raw.get("distance"), 0),
            "spd": rnd(raw.get("averageSpeed"), 2),
            "maxSpd": rnd(raw.get("maxSpeed"), 2),
            "elev": rnd(raw.get("elevationGain"), 0),
            "elevDn": rnd(raw.get("elevationLoss"), 0),
            "avgHr": rnd(raw.get("averageHR"), 0),
            "maxHr": rnd(raw.get("maxHR"), 0),
            "kcal": rnd(raw.get("calories"), 0),
            # Leistung und Trittfrequenz (Rad: U/min, Laufen: Schritte/min)
            "pwr": rnd(raw.get("avgPower"), 0),
            "maxPwr": rnd(raw.get("maxPower"), 0),
            "np": rnd(raw.get("normPower"), 0),
            "cad": first("averageBikingCadenceInRevPerMinute", "averageRunningCadenceInStepsPerMinute", "averageSwimCadenceInStrokesPerMinute"),
            "maxCad": first("maxBikingCadenceInRevPerMinute", "maxRunningCadenceInStepsPerMinute"),
            "steps": rnd(raw.get("steps"), 0),
            # Kraft: Sätze, Wiederholungen, von der Uhr erkannte Übungen
            "sets": first("activeSets", "totalSets"),
            "reps": rnd(raw.get("totalReps"), 0),
            "ex": _exercises(raw.get("summarizedExerciseSets")),
            # Schwimmen
            "lengths": rnd(raw.get("activeLengths"), 0),
            "swolf": rnd(raw.get("avgSwolf"), 0),
            "resp": rnd(raw.get("avgRespirationRate")),
            "zones": zones if any(z for z in zones) else None,
        }
    )
    if not act.get("dur"):
        return None
    return start[:10], act


def _weight_kg(value: Any) -> float | None:
    """Garmin speichert das Gewicht in Gramm."""
    v = num(value)
    if v is None or v <= 0:
        return None
    kg = v / 1000 if v > 500 else v
    return round(kg, 1) if 30 <= kg <= 300 else None


def normalize_profile(raw: dict[str, Any] | None) -> dict[str, Any]:
    if not isinstance(raw, dict):
        return {}
    user = raw.get("userData") or {}
    sleep = raw.get("userSleep") or {}
    gender = user.get("gender")
    birth = user.get("birthDate")
    birth_year = None
    if isinstance(birth, str) and len(birth) >= 4 and birth[:4].isdigit():
        birth_year = int(birth[:4])
    return compact(
        {
            "sex": {"MALE": "male", "FEMALE": "female"}.get(gender) if isinstance(gender, str) else None,
            "birthYear": birth_year,
            "weight": _weight_kg(user.get("weight")),
            "height": rnd(user.get("height"), 0) if (num(user.get("height")) or 0) > 100 else None,
            "sleepTime": rnd(sleep.get("sleepTime"), 0),
            "wakeTime": rnd(sleep.get("wakeTime"), 0),
        }
    )


def build_day(
    *,
    day: dt.date,
    tz: ZoneInfo,
    detail: bool,
    sleep: dict[str, Any] | None,
    hrv: dict[str, Any] | None,
    stats: dict[str, Any] | None,
    heart: dict[str, Any] | None,
) -> dict[str, Any]:
    record = compact(
        {
            "sleep": normalize_sleep(sleep, day, tz, keep_levels=detail),
            "hrv": normalize_hrv(hrv),
            "stats": normalize_stats(stats),
            "hr": normalize_heart(heart, day, tz, keep_series=detail),
        }
    )
    return record


SLEEP_DETAILS = {"levels", "hrC", "hrvC"}  # Schlafphasen und Kurven der Nacht nur 14 Tage


def strip_details(record: dict[str, Any], keep_steps: bool = False) -> dict[str, Any]:
    """Für ältere Tage nur noch Zusammenfassungen behalten (hält die Datei klein).

    ``keep_steps``: die Schritte je 15 Minuten bleiben (klein, 96 Zahlen) – für die erwarteten
    Schritte „sonst um diese Uhrzeit“ im Mittags-Hinweis."""
    out = dict(record)
    if isinstance(out.get("sleep"), dict) and set(out["sleep"]) & SLEEP_DETAILS:
        out["sleep"] = {k: v for k, v in out["sleep"].items() if k not in SLEEP_DETAILS}
    if isinstance(out.get("hr"), dict) and "series" in out["hr"]:
        out["hr"] = {k: v for k, v in out["hr"].items() if k != "series"}
    out.pop("stressDay", None)
    if not keep_steps:
        out.pop("stepsDay", None)
    return out
