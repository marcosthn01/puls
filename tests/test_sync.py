"""Tests für den Garmin-Sync ohne Netzwerk (Garmin wird durch eine Attrappe ersetzt)."""

from __future__ import annotations

import copy
import datetime as dt
import io
import json
import re
import shutil
import subprocess
import sys
import types
import urllib.error
from pathlib import Path
from zoneinfo import ZoneInfo

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "sync"))

import crypto_box  # noqa: E402
import garmin_auth  # noqa: E402
import garmin_data as gd  # noqa: E402
import puls_sync  # noqa: E402

TZ = ZoneInfo("Europe/Berlin")
PASS = "ein-sehr-geheimes-passwort"


def ms(y, m, d, hh, mm):
    return int(dt.datetime(y, m, d, hh, mm, tzinfo=TZ).timestamp() * 1000)


def gmt(y, m, d, hh, mm):
    t = dt.datetime(y, m, d, hh, mm, tzinfo=TZ).astimezone(dt.timezone.utc)
    return t.strftime("%Y-%m-%dT%H:%M:%S.0")


def sleep_payload(day: dt.date):
    prev = day - dt.timedelta(days=1)
    start = ms(prev.year, prev.month, prev.day, 23, 12)
    end = ms(day.year, day.month, day.day, 6, 58)
    return {
        "dailySleepDTO": {
            "calendarDate": day.isoformat(),
            "sleepTimeSeconds": 26100,
            "sleepStartTimestampGMT": start,
            "sleepEndTimestampGMT": end,
            "deepSleepSeconds": 5000,
            "lightSleepSeconds": 14000,
            "remSleepSeconds": 7100,
            "awakeSleepSeconds": 1860,
            "napTimeSeconds": 1500,
            "awakeCount": 2,
            "avgSleepStress": 14.3,
            "averageRespirationValue": 14.25,
            "averageSpO2Value": 95.0,
            "sleepScores": {"overall": {"value": 82, "qualifierKey": "GOOD"}},
            "sleepNeed": {"baseline": 480, "actual": 500},
        },
        "sleepLevels": [
            {"startGMT": gmt(prev.year, prev.month, prev.day, 23, 12), "endGMT": gmt(prev.year, prev.month, prev.day, 23, 40), "activityLevel": 1.0},
            {"startGMT": gmt(prev.year, prev.month, prev.day, 23, 40), "endGMT": gmt(day.year, day.month, day.day, 0, 30), "activityLevel": 0.0},
            {"startGMT": gmt(day.year, day.month, day.day, 0, 30), "endGMT": gmt(day.year, day.month, day.day, 1, 0), "activityLevel": 2.0},
        ],
        "restingHeartRate": 51,
        "avgOvernightHrv": 48.0,
        "bodyBatteryChange": 55,
    }


def heart_payload(day: dt.date):
    values = []
    t0 = ms(day.year, day.month, day.day, 0, 0)
    for i in range(720):  # alle 2 Minuten
        bpm = 52 if i < 210 else 75
        if 540 <= i < 570:  # 60 Minuten Training um 18 Uhr
            bpm = 150
        values.append([t0 + i * 120_000, bpm])
    values.append([t0 + 5, None])
    return {"heartRateValues": values, "maxHeartRate": 150, "minHeartRate": 52, "restingHeartRate": 52}


def test_crypto_roundtrip_and_wrong_password():
    box = crypto_box.encrypt_json({"a": [1, 2, "ä"]}, PASS, iterations=1000)
    assert crypto_box.decrypt_json(box, PASS) == {"a": [1, 2, "ä"]}
    with pytest.raises(crypto_box.CryptoError):
        crypto_box.decrypt_json(box, "falsches-passwort!")


def test_salt_is_reused_when_given():
    box1 = crypto_box.encrypt_json({}, PASS, iterations=1000)
    box2 = crypto_box.encrypt_json({}, PASS, salt=crypto_box.box_salt(box1), iterations=1000)
    assert box1["salt"] == box2["salt"] and box1["iv"] != box2["iv"]


ROOT = Path(__file__).resolve().parents[1]
NODE = shutil.which("node")


def _node(script: str, stdin: str = "") -> str:
    """Kleines ES-Modul mit Node ausführen (Pfade relativ zum Repo), Ausgabe zurück."""
    out = subprocess.run([NODE, "--input-type=module", "-e", script], input=stdin, capture_output=True, text=True, cwd=ROOT, timeout=120)
    assert out.returncode == 0, out.stderr[-2000:]
    return out.stdout


def test_box_v2_is_gzip_and_v1_still_readable():
    obj = {"days": {f"2026-01-{d:02d}": {"rhr": 50 + d % 3, "hrv": 40.5, "sleep": {"min": 420}} for d in range(1, 29)}}
    v2 = crypto_box.encrypt_json(obj, PASS, iterations=1000)
    v1 = crypto_box.encrypt_json(obj, PASS, iterations=1000, compress=False)
    assert v2["v"] == 2 and v2["z"] == "gzip"
    assert v1["v"] == 1 and "z" not in v1
    assert crypto_box.decrypt_json(v2, PASS) == obj
    assert crypto_box.decrypt_json(v1, PASS) == obj
    assert len(v2["data"]) < len(v1["data"])
    # Falsches Passwort bleibt CryptoError, kaputter Inhalt bei richtigem Passwort ist ValueError („beschädigt“)
    with pytest.raises(crypto_box.CryptoError):
        crypto_box.decrypt_json(v2, "falsches-passwort!")
    with pytest.raises(ValueError):
        crypto_box.decrypt_json({**v1, "z": "gzip"}, PASS)
    with pytest.raises(ValueError):
        crypto_box.decrypt_json({**v1, "z": "brotli"}, PASS)


def test_sync_writes_v2_and_reads_v1_store(tmp_path):
    mod, _ = fake_module()
    assert run(tmp_path, mod, GARMIN_EMAIL="a@b.de", GARMIN_PASSWORD="pw") == 0
    cache = tmp_path / "cache" / "data.enc.json"
    box = json.loads(cache.read_text())
    assert box["v"] == 2 and box["z"] == "gzip"
    # Älterer Stand im Zwischenspeicher (v1, ungepackt): wird gelesen und als v2 neu geschrieben
    store = crypto_box.decrypt_json(box, PASS)
    cache.write_text(json.dumps(crypto_box.encrypt_json(store, PASS, salt=crypto_box.box_salt(box), compress=False)))
    assert run(tmp_path, mod, now=NOW + dt.timedelta(hours=1)) == 0
    again = json.loads(cache.read_text())
    assert again["v"] == 2 and again["salt"] == box["salt"]
    assert set(store["days"]) <= set(crypto_box.decrypt_json(again, PASS)["days"])


@pytest.mark.skipif(NODE is None, reason="Node fehlt")
def test_box_v2_at_most_quarter_of_v1_for_730_days():
    # Realistische Werte wie in der App-Demo (730 Tage mit Nachtkurven, Schlafphasen, Einheiten)
    text = _node(
        "const { makeDemoStore } = await import('./app/demo.js');"
        "const s = makeDemoStore({ now: new Date('2026-12-02T08:00:00'), days: 730 }); delete s.journal; delete s.demo;"
        "process.stdout.write(JSON.stringify(s));"
    )
    store = json.loads(text)
    v1 = json.dumps(crypto_box.encrypt_json(store, PASS, iterations=1000, compress=False), separators=(",", ":"))
    v2 = json.dumps(crypto_box.encrypt_json(store, PASS, iterations=1000), separators=(",", ":"))
    assert len(v2) <= 0.25 * len(v1), (len(v1), len(v2))
    assert crypto_box.decrypt_json(json.loads(v2), PASS) == store


@pytest.mark.skipif(NODE is None, reason="Node fehlt")
def test_box_roundtrip_python_and_node():
    obj = {"a": [1, 2, "ä", "😀"], "b": {"c": None, "d": 1.5}}
    boxes = {"v1": crypto_box.encrypt_json(obj, PASS, iterations=1000, compress=False), "v2": crypto_box.encrypt_json(obj, PASS, iterations=1000)}
    # Python → Node: App (crypto.js) und notify.mjs (unseal) lesen beide Formate
    out = _node(
        "import { openBox, sealBox } from './app/crypto.js';"
        "import { unseal, seal } from './sync/notify.mjs';"
        "let t = ''; for await (const c of process.stdin) t += c; const { boxes, pass } = JSON.parse(t);"
        "const read = {};"
        "for (const [k, b] of Object.entries(boxes)) read[k] = { app: (await openBox(b, pass, null)).data, notify: await unseal(b, pass) };"
        "const { cache } = await openBox(boxes.v1, pass, null);"
        "const made = { appV1: await sealBox(read.v2.app, cache), appV2: await sealBox(read.v2.app, cache, { zip: true }),"
        " nodeV1: await seal(read.v2.app, pass, 1000), nodeV2: await seal(read.v2.app, pass, 1000, { zip: true }) };"
        "process.stdout.write(JSON.stringify({ read, made }));",
        json.dumps({"boxes": boxes, "pass": PASS}),
    )
    res = json.loads(out)
    for k in ("v1", "v2"):
        assert res["read"][k] == {"app": obj, "notify": obj}
    # Node → Python
    made = res["made"]
    assert made["appV1"]["v"] == 1 and made["appV2"]["v"] == 2 and made["appV2"]["z"] == "gzip" and made["nodeV2"]["z"] == "gzip"
    for box in made.values():
        assert crypto_box.decrypt_json(box, PASS) == obj


def test_short_passphrase_rejected():
    with pytest.raises(crypto_box.CryptoError):
        crypto_box.check_passphrase("kurz")


def test_normalize_sleep():
    day = dt.date(2026, 11, 8)
    s = gd.normalize_sleep(sleep_payload(day), day, TZ, keep_levels=True)
    assert s["bed"] == -48 and s["wake"] == 418
    assert s["dur"] == 26100 and s["deep"] == 5000 and s["awakeCount"] == 2 and s["awake"] == 1860
    assert "score" not in s and "bb" not in s  # Garmins Schlaf-Score und Body Battery nicht
    assert s["hrv"] == 48.0 and s["rhr"] == 51
    assert s["resp"] in (14.2, 14.3)
    assert "need" not in s and "needActual" not in s  # Garmins Schlafbedarf nicht – Puls lernt ihn selbst
    assert s["nap"] == 1500  # Nickerchen (Messwert) bleibt
    assert s["levels"][0] == [0, 28, 1] and s["levels"][1][2] == 0 and s["levels"][2][2] == 2


def test_normalize_sleep_without_levels_and_empty():
    day = dt.date(2026, 11, 8)
    assert "levels" not in gd.normalize_sleep(sleep_payload(day), day, TZ, keep_levels=False)
    assert gd.normalize_sleep({"dailySleepDTO": {}}, day, TZ, True) is None
    assert gd.normalize_sleep(None, day, TZ, True) is None


def test_normalize_hrv():
    raw = {"hrvSummary": {"lastNightAvg": 47, "weeklyAvg": 50, "status": "BALANCED", "lastNight5MinHigh": 70,
                          "baseline": {"balancedLow": 44, "balancedUpper": 58}}}
    # nur Messwerte: Garmins Status und Normalband bleiben weg
    assert gd.normalize_hrv(raw) == {"avg": 47.0, "weekly": 50.0, "peak": 70.0}
    assert gd.normalize_hrv({"hrvSummary": {}}) is None


def test_normalize_stats_drops_negative_stress():
    s = gd.normalize_stats({"totalSteps": 8123, "averageStressLevel": -1, "restingHeartRate": 53, "bodyBatteryHighestValue": 88})
    assert s == {"steps": 8123, "rhr": 53}


def test_normalize_heart_histogram_and_series():
    day = dt.date(2026, 11, 8)
    h = gd.normalize_heart(heart_payload(day), day, TZ, keep_series=True)
    assert len(h["hist"]) == gd.HR_BINS
    assert sum(h["hist"]) == pytest.approx(24 * 60, abs=3)
    bin150 = (150 - gd.HR_BIN_START) // gd.HR_BIN_WIDTH
    assert h["hist"][bin150] == pytest.approx(60, abs=0.5)
    assert len(h["series"]) == 144 and h["series"][108] == [1080, 150]


def test_normalize_stress():
    day = dt.date(2026, 11, 8)
    t0 = ms(2026, 11, 8, 9, 0)
    raw = {
        "stressValuesArray": [[t0, 30], [t0 + 180_000, 50], [t0 + 360_000, -1], [t0 + 900_000, 80]],
        "bodyBatteryValuesArray": [[t0, "MEASURED", 70, 3.0], [t0 + 600_000, "MEASURED", 66, 3.0]],
    }
    s = gd.normalize_stress(raw, day, TZ)
    assert s == {"stress": [[540, 40], [550, 80]]}  # Body Battery bleibt weg
    assert gd.normalize_stress({}, day, TZ) is None
    assert gd.normalize_stress({"bodyBatteryValuesArray": raw["bodyBatteryValuesArray"]}, day, TZ) is None


def test_normalize_activity():
    raw = {"activityId": 1, "activityName": "Lauf", "startTimeLocal": "2026-11-08 18:00:05",
           "activityType": {"typeKey": "running"}, "duration": 3600.4, "distance": 10012.3,
           "averageHR": 150, "maxHR": 171, "activityTrainingLoad": 120.6, "aerobicTrainingEffect": 3.4,
           "hrTimeInZone_1": 60, "hrTimeInZone_2": 600, "hrTimeInZone_3": 2000}
    date, act = gd.normalize_activity(raw)
    assert date == "2026-11-08" and act["start"] == "18:00" and act["dur"] == 3600 and act["avgHr"] == 150
    assert not {"load", "te", "ate"} & set(act)  # Trainingslast und -effekt rechnet Puls selbst
    assert act["zones"] == [60, 600, 2000, None, None]


def test_normalize_activity_keeps_sport_and_all_values():
    raw = {"activityId": 2, "activityName": "Gym", "startTimeLocal": "2026-11-10 07:00:00",
           "activityType": {"typeKey": "indoor_cycling", "parentTypeId": 2}, "duration": 3000, "movingDuration": 2950,
           "distance": 0, "averageHR": 138, "avgPower": 181.6, "maxPower": 402, "normPower": 189,
           "averageBikingCadenceInRevPerMinute": 87.6, "maxBikingCadenceInRevPerMinute": 110,
           "elevationGain": None, "averageSpeed": 0.0, "avgRespirationRate": 28.4}
    _, act = gd.normalize_activity(raw)
    assert act["type"] == "indoor_cycling" and act["ptype"] == 2
    assert act["pwr"] == 182 and act["maxPwr"] == 402 and act["np"] == 189 and act["cad"] == 88 and act["maxCad"] == 110
    assert act["moving"] == 2950 and act["resp"] == 28.4 and "elev" not in act
    gym = {"activityId": 3, "startTimeLocal": "2026-11-09 18:00:00", "activityType": {"typeKey": "strength_training"},
           "duration": 3900, "activeSets": 18, "totalSets": 20, "totalReps": 164,
           "summarizedExerciseSets": [{"category": "BENCH_PRESS", "sets": 4, "reps": 32}, {"category": "UNKNOWN", "sets": 0, "reps": 0}, "kaputt"]}
    _, g = gd.normalize_activity(gym)
    assert g["sets"] == 18 and g["reps"] == 164 and g["ex"] == [{"c": "BENCH_PRESS", "s": 4, "r": 32}]


def test_all_activities_are_fetched_again_once(tmp_path):
    mod, calls = fake_module()
    assert run(tmp_path, mod, GARMIN_EMAIL="a@b.de", GARMIN_PASSWORD="pw") == 0
    store = read_store(tmp_path)
    assert store["actsV"] == puls_sync.ACTS_VERSION
    # ältere Datei ohne Version: beim nächsten Lauf wird einmal alles neu geholt
    st = {"days": {"2026-10-01": {"acts": [{"id": 1, "type": "strength_training", "start": "18:00", "dur": 600}]}, "2026-11-09": {}}}
    fetched = []

    def fetch(name, *args):
        fetched.append((name, args))
        return [{"activityId": 1, "startTimeLocal": "2026-10-01 18:00:00", "duration": 3000,
                 "activityType": {"typeKey": "indoor_cycling"}, "avgPower": 170}]

    n = puls_sync.refresh_all_activities(fetch, st, dt.date(2026, 11, 9))
    assert n == 1 and st["actsV"] == puls_sync.ACTS_VERSION
    assert fetched == [("get_activities_by_date", ("2026-10-01", "2026-11-09"))]
    assert st["days"]["2026-10-01"]["acts"][0]["type"] == "indoor_cycling" and st["days"]["2026-10-01"]["acts"][0]["pwr"] == 170
    assert puls_sync.refresh_all_activities(lambda *a: puls_sync.FAILED, {"days": {"2026-10-01": {}}}, dt.date(2026, 11, 9)) is None


def test_dates_to_fetch():
    today = dt.date(2026, 11, 9)
    assert len(puls_sync.dates_to_fetch({"days": {}}, today, 90, False)) == 90
    full = {"sleep": {"dur": 1}, "hrv": {"avg": 50}}
    store = {"days": {(today - dt.timedelta(days=i)).isoformat(): dict(full) for i in range(40)}}
    assert puls_sync.dates_to_fetch(store, today, 90, False) == [today - dt.timedelta(days=i) for i in (2, 1, 0)]
    del store["days"][(today - dt.timedelta(days=10)).isoformat()]
    assert today - dt.timedelta(days=10) in puls_sync.dates_to_fetch(store, today, 90, False)


# --- Ende-zu-Ende mit Garmin-Attrappe -------------------------------------------------


class TooMany(Exception):
    pass


class AuthError(Exception):
    pass


def fake_module(needs_mfa=False, valid_tokens=("tok-1",), first_day=None, gap=None, login_error=None):
    def off(d):  # an diesem Tag hat die Uhr nichts gemessen
        d = dt.date.fromisoformat(d) if isinstance(d, str) else d
        return bool((first_day and d < first_day) or (gap and gap[0] <= d <= gap[1]))

    calls = []

    class FakeClient:
        def __init__(self):
            self.token = None

        def dumps(self):
            return json.dumps({"di_token": self.token, "di_refresh_token": "r", "di_client_id": "c"})

    class Garmin:
        def __init__(self, email=None, password=None, return_on_mfa=False, **_):
            self.email, self.password = email, password
            self.client = FakeClient()

        def login(self, tokenstore=None):
            calls.append(("login", bool(tokenstore)))
            if tokenstore:
                tok = json.loads(tokenstore).get("di_token")
                if tok not in valid_tokens:
                    raise AuthError("bad token")
                self.client.token = tok
                return None, None
            if login_error:
                raise login_error
            if needs_mfa:
                return "needs_mfa", {"cookie": "x"}
            self.client.token = "tok-1"
            return None, None

        def resume_login(self, state, code):
            calls.append(("resume", code))
            if code != "123456":
                raise AuthError("wrong code")
            self.client.token = "tok-1"

        def get_user_profile(self):
            return {"userData": {"gender": "MALE", "birthDate": "1992-04-01", "weight": 82400.0, "height": 183.0}}

        def get_sleep_data(self, d):
            if off(d):
                return {}
            return sleep_payload(dt.date.fromisoformat(d))

        def get_hrv_data(self, d):
            if off(d):
                return {}
            return {"hrvSummary": {"lastNightAvg": 50}}

        def get_stats(self, d):
            if off(d):
                return {"dailyStepGoal": 7500}  # Garmin liefert vor der Uhr nur das Standardziel
            return {"totalSteps": 9000, "restingHeartRate": 52}

        def get_heart_rates(self, d):
            if off(d):
                return {}
            return heart_payload(dt.date.fromisoformat(d))

        def get_stress_data(self, d):
            t0 = ms(*dt.date.fromisoformat(d).timetuple()[:3], 10, 0)
            return {"stressValuesArray": [[t0, 25]], "bodyBatteryValuesArray": [[t0, "MEASURED", 80, 3.0]]}

        def get_steps_data(self, d):
            day = dt.date.fromisoformat(d)
            # Uhr zählt 14:00–14:30 je 300 Schritte (Hände auf der Tastatur)
            return [{"startGMT": gmt(day.year, day.month, day.day, 14, m), "steps": 300} for m in (0, 15)]

        def get_activities_by_date(self, start, end):
            if off(end) and off(start):
                return []
            return [{"activityId": 7, "startTimeLocal": f"{end} 18:00:00", "duration": 3600, "averageHR": 150,
                     "activityType": {"typeKey": "running"}}]

    mod = types.SimpleNamespace(
        Garmin=Garmin,
        GarminConnectTooManyRequestsError=TooMany,
        GarminConnectAuthenticationError=AuthError,
    )
    return mod, calls


NOW = dt.datetime(2026, 11, 9, 7, 30, tzinfo=TZ)


def run(tmp_path, mod, inputs=None, event="schedule", now=None, site_url=None, waits=None, **env):
    base_env = {"DATA_PASSPHRASE": PASS, "GITHUB_EVENT_NAME": event, "BACKFILL_DAYS": "5"}
    base_env.update(env)
    return puls_sync.run(
        garmin_module=mod,
        cache_dir=tmp_path / "cache",
        site_url=site_url,
        out_dir=tmp_path / "site",
        env=base_env,
        inputs=inputs or {},
        now=now or NOW,
        pause=0,
        sleep=waits.append if waits is not None else (lambda _s: None),
    )


def read_store(tmp_path):
    box = json.loads((tmp_path / "site" / "data.enc.json").read_text())
    return crypto_box.decrypt_json(box, PASS)


def test_first_run_backfills_and_reuses_tokens(tmp_path):
    mod, calls = fake_module()
    assert run(tmp_path, mod, GARMIN_EMAIL="a@b.de", GARMIN_PASSWORD="pw") == 0
    store = read_store(tmp_path)
    assert len(store["days"]) == 5
    assert store["profile"] == {"sex": "male", "birthYear": 1992, "weight": 82.4, "height": 183}
    assert store["days"]["2026-11-09"]["acts"][0]["type"] == "running"
    assert "levels" in store["days"]["2026-11-09"]["sleep"]
    assert store["days"]["2026-11-09"]["stressDay"] == {"stress": [[600, 25]]}
    assert store["status"]["auth"] == "ok"
    first_salt = json.loads((tmp_path / "site" / "data.enc.json").read_text())["salt"]

    calls.clear()
    assert run(tmp_path, mod) == 0  # ohne Passwort: Tokens aus dem Zwischenspeicher
    assert calls == [("login", True)]
    assert json.loads((tmp_path / "site" / "data.enc.json").read_text())["salt"] == first_salt


def test_mfa_flow(tmp_path):
    mod, calls = fake_module(needs_mfa=True)
    creds = {"GARMIN_EMAIL": "a@b.de", "GARMIN_PASSWORD": "pw"}
    assert run(tmp_path, mod, event="workflow_dispatch", **creds) == 3
    assert read_store(tmp_path)["status"]["auth"] == "mfa"

    calls.clear()
    # Der halbe Login wartet noch auf den Code: kein neuer Login (der würde nur eine neue Code-Mail auslösen)
    assert run(tmp_path, mod, event="schedule", **creds) == 3
    assert calls == []
    assert read_store(tmp_path)["status"]["auth"] == "mfa"

    assert run(tmp_path, mod, inputs={"mfa_code": "123456"}, event="workflow_dispatch", **creds) == 0
    assert read_store(tmp_path)["status"]["auth"] == "ok"
    assert len(read_store(tmp_path)["days"]) == 5


def test_missing_passphrase(tmp_path):
    mod, _ = fake_module()
    assert run(tmp_path, mod, DATA_PASSPHRASE="") == 2


def test_no_credentials(tmp_path):
    mod, _ = fake_module()
    assert run(tmp_path, mod) == 1


def test_prune_strips_old_details():
    today = dt.date(2026, 11, 9)
    store = {"days": {
        "2026-10-01": {"sleep": {"dur": 1, "levels": [[0, 1, 1]]}, "hr": {"hist": [1], "series": [[0, 60]]}},
        "2026-11-08": {"sleep": {"dur": 1, "levels": [[0, 1, 1]]}},
        "2023-01-01": {"sleep": {"dur": 1}},
    }}
    puls_sync.prune(store, today)
    assert store["days"]["2026-10-01"] == {"sleep": {"dur": 1}, "hr": {"hist": [1]}}
    assert "levels" in store["days"]["2026-11-08"]["sleep"]
    assert "2023-01-01" not in store["days"]


WALK = "2026-11-09T14:00:00+01:00;2026-11-09T14:30:00+01:00;3000\n09.11.26, 9:00;09.11.26, 9:10;800"


def test_walkpad_steps_are_added_without_double_counting(tmp_path):
    mod, _ = fake_module()
    creds = {"GARMIN_EMAIL": "a@b.de", "GARMIN_PASSWORD": "pw"}
    assert run(tmp_path, mod, inputs={"walk": WALK}, event="workflow_dispatch", **creds) == 0
    day = read_store(tmp_path)["days"]["2026-11-09"]
    assert day["stepsDay"][56] == 300 and day["stepsDay"][57] == 300 and sum(day["stepsDay"]) == 600
    pad = day["pad"]
    assert pad["total"] == 3800
    assert pad["add"] == 3800 - 600  # was die Uhr in der Zeit schon gezählt hat, wird abgezogen
    assert pad["units"] == [[540, 550, 800], [840, 870, 3000]]
    assert pad["min"] == 40

    # derselbe Kurzbefehl noch einmal: nichts doppelt
    assert run(tmp_path, mod, inputs={"walk": WALK}, event="workflow_dispatch") == 0
    assert read_store(tmp_path)["days"]["2026-11-09"]["pad"]["total"] == 3800


def test_walkpad_saved_even_when_garmin_needs_code(tmp_path):
    mod, _ = fake_module(needs_mfa=True)
    creds = {"GARMIN_EMAIL": "a@b.de", "GARMIN_PASSWORD": "pw"}
    assert run(tmp_path, mod, inputs={"walk": WALK}, event="workflow_dispatch", **creds) == 3
    assert read_store(tmp_path)["days"]["2026-11-09"]["pad"]["total"] == 3800
    # danach normal: Garmin-Daten werden trotzdem vollständig nachgeladen
    assert run(tmp_path, mod, inputs={"mfa_code": "123456"}, event="workflow_dispatch", **creds) == 0
    assert len(read_store(tmp_path)["days"]) == 5


def test_prune_keeps_step_buckets_six_weeks():
    # Schritte je 15 Min. bleiben 6 Wochen (erwartete Schritte für den Mittags-Hinweis), danach weg
    steps = [0] * 95 + [10]
    store = {"days": {
        "2026-09-20": {"stepsDay": list(steps), "pad": {"samples": [[0, 60, 10]]}},
        "2026-10-01": {"stepsDay": list(steps), "stressDay": {"stress": [[600, 30]]}, "pad": {"samples": [[0, 60, 10]]}},
    }}
    puls_sync.prune(store, dt.date(2026, 11, 9))
    assert store["days"]["2026-09-20"] == {"pad": {"samples": [[0, 60, 10]]}}
    assert store["days"]["2026-10-01"] == {"stepsDay": steps, "pad": {"samples": [[0, 60, 10]]}}  # Stress-Kurve nicht
    assert puls_sync.STEPS_DAYS == 42 > puls_sync.DETAIL_DAYS


def test_app_source_may_log_in_like_before_but_plan_shortcut_never(tmp_path):
    # Die App schickt jetzt source=app: zählt wie „von Hand“ (wie bisher ohne source)
    env = {"GITHUB_EVENT_NAME": "workflow_dispatch"}
    cache = tmp_path
    assert puls_sync.login_allowed({"source": "app"}, env, cache, fresh=False)
    assert puls_sync.login_allowed({}, env, cache, fresh=False)
    for inputs in ({"source": "plan"}, {"source": "wache"}, {"source": "verlauf"}, {"source": "app", "walk": "x"}):
        assert not puls_sync.login_allowed(inputs, env, cache, fresh=False), inputs
    assert not puls_sync.login_allowed({"source": "app"}, {"GITHUB_EVENT_NAME": "schedule"}, cache, fresh=False)
    (cache / garmin_auth.MFA_FLAG).write_text("1")  # Garmin will einen Code: nur noch „Neu anmelden“
    assert not puls_sync.login_allowed({"source": "app"}, env, cache, fresh=False)
    assert puls_sync.login_allowed({"source": "login"}, env, cache, fresh=False)


def test_history_loads_back_to_the_first_day_of_the_watch(tmp_path, monkeypatch):
    out = tmp_path / "github_output"
    out.write_text("")
    monkeypatch.setenv("GITHUB_OUTPUT", str(out))
    mod, _ = fake_module(first_day=dt.date(2026, 10, 10))
    assert run(tmp_path, mod, GARMIN_EMAIL="a@b.de", GARMIN_PASSWORD="pw") == 0  # erster Lauf: letzte 5 Tage
    runs = 0
    while runs < 12:
        runs += 1
        assert run(tmp_path, mod, inputs={"history": "10"}, event="workflow_dispatch") == 0
        if out.read_text().strip().splitlines()[-1] == "history_more=false":
            break
    store = read_store(tmp_path)
    assert store["history"]["done"] is True
    assert store["history"]["first"] == "2026-10-10"
    assert min(store["days"]) == "2026-10-10"  # keine leeren Tage vor der Uhr
    assert len(store["days"]) == 31  # 10.10. bis 9.11.
    assert 4 <= runs <= 6  # 26 Tage + 21 leere Tage in Etappen zu 10
    # Weitere Läufe mit „history“ holen nichts mehr nach
    assert puls_sync.history_batch(store, dt.date(2026, 11, 9), 10) == []


def test_history_bridges_a_gap_of_several_weeks(tmp_path, monkeypatch):
    out = tmp_path / "github_output"
    out.write_text("")
    monkeypatch.setenv("GITHUB_OUTPUT", str(out))
    # Uhr ab 1.8., aber 25.9.–25.10. nicht getragen (Urlaub) – danach wieder
    mod, _ = fake_module(first_day=dt.date(2026, 8, 1), gap=(dt.date(2026, 9, 25), dt.date(2026, 10, 25)))
    assert run(tmp_path, mod, GARMIN_EMAIL="a@b.de", GARMIN_PASSWORD="pw") == 0
    for _ in range(20):
        assert run(tmp_path, mod, inputs={"history": "30"}, event="workflow_dispatch") == 0
        if out.read_text().strip().splitlines()[-1] == "history_more=false":
            break
    store = read_store(tmp_path)
    assert store["history"]["done"] is True
    assert store["history"]["first"] == "2026-08-01"
    assert min(store["days"]) == "2026-08-01"
    assert "2026-10-10" not in store["days"]  # in der Lücke nichts gespeichert


def test_log_has_no_dates_or_activity_types(tmp_path, monkeypatch, capsys):
    # Das Log ist öffentlich: kein Datum (Abruf, Verlauf, Lücken), keine Sportart
    monkeypatch.setenv("GITHUB_OUTPUT", str(tmp_path / "github_output"))
    mod, _ = fake_module(first_day=dt.date(2026, 8, 1), gap=(dt.date(2026, 9, 25), dt.date(2026, 10, 25)))
    assert run(tmp_path, mod, GARMIN_EMAIL="a@b.de", GARMIN_PASSWORD="pw") == 0
    for _ in range(20):
        assert run(tmp_path, mod, inputs={"history": "30"}, event="workflow_dispatch") == 0
        if (tmp_path / "github_output").read_text().strip().splitlines()[-1] == "history_more=false":
            break
    assert read_store(tmp_path)["history"]["done"] is True
    lines = [x for x in capsys.readouterr().out.splitlines() if not x.startswith("Import-Schlüssel")]
    out = "\n".join(lines)
    assert "Verlauf vollständig" in out and "vor einer Lücke" in out and "ältere Tag(e) geladen" in out
    assert re.search(r"^Hole \d+ Tag\(e\)\.$", out, re.M)
    assert not re.search(r"\d{4}-\d{2}-\d{2}|\d{1,2}\.\d{1,2}\.", out), out
    assert "running" not in out


def test_log_counts_only_really_loaded_history_days(tmp_path, monkeypatch, capsys):
    # Stichprobe beim letzten Mal gebremst: dieser Lauf lädt keinen Tag, findet aber ältere Daten
    out = tmp_path / "github_output"
    out.write_text("")
    monkeypatch.setenv("GITHUB_OUTPUT", str(out))
    mod, _ = fake_module(first_day=dt.date(2026, 8, 1), gap=(dt.date(2026, 9, 25), dt.date(2026, 10, 25)))
    real_probe = puls_sync.probe_older
    probes = []

    def probe_braked_once(fetch, store, today):
        probes.append(today)
        if len(probes) == 1:
            raise TooMany("bremst")
        return real_probe(fetch, store, today)

    monkeypatch.setattr(puls_sync, "probe_older", probe_braked_once)
    assert run(tmp_path, mod, GARMIN_EMAIL="a@b.de", GARMIN_PASSWORD="pw") == 0
    for _ in range(20):
        assert run(tmp_path, mod, inputs={"history": "30"}, event="workflow_dispatch") == 0
        if probes:
            break
    assert len(probes) == 1 and read_store(tmp_path)["history"]["done"] is True
    capsys.readouterr()
    assert run(tmp_path, mod, inputs={"history": "30"}, event="workflow_dispatch") == 0
    log = capsys.readouterr().out
    assert "vor einer Lücke" in log and "ältere Tag(e) geladen" not in log
    assert out.read_text().strip().splitlines()[-1] == "history_more=true"


def test_calendar_import_with_public_key_and_ical(tmp_path, monkeypatch):
    mod, _ = fake_module()
    creds = {"GARMIN_EMAIL": "a@b.de", "GARMIN_PASSWORD": "pw"}
    assert run(tmp_path, mod, **creds) == 0
    key_file = json.loads((tmp_path / "cache" / "import-key.json").read_text())
    # Von außen (ohne Passwort): Krank-Einträge mit dem öffentlichen Schlüssel verschlüsseln
    box = crypto_box.seal_import({"cal": [{"s": "2026-08-20", "e": "2026-08-23"}, {"s": "kaputt"}]}, key_file["pub"])
    assert run(tmp_path, mod, inputs={"import": json.dumps(box)}, event="workflow_dispatch") == 0
    store = read_store(tmp_path)
    assert store["illness"]["cal"] == [{"s": "2026-08-20", "e": "2026-08-23"}]
    # Gleicher Schlüssel beim nächsten Lauf (liegt im verschlüsselten Speicher)
    assert json.loads((tmp_path / "cache" / "import-key.json").read_text())["pub"] == key_file["pub"]
    # App schickt ihre Angaben + iCal-Adresse: Kalender-Phasen bleiben, Adresse wird gespeichert
    app_box = crypto_box.encrypt_json({"pos": [{"s": "2026-10-01", "src": "feel"}], "neg": [], "conf": {}, "ics": "https://calendar.example/basic.ics"}, PASS, iterations=1000)
    monkeypatch.setattr(puls_sync.kalender, "fetch_ics", lambda url: ICS if url.startswith("https://calendar.example") else "")
    assert run(tmp_path, mod, inputs={"illness": json.dumps(app_box)}, event="workflow_dispatch") == 0
    store = read_store(tmp_path)
    assert store["illness"]["ics"] == "https://calendar.example/basic.ics"
    assert store["illness"]["pos"] == [{"s": "2026-10-01", "src": "feel"}]
    assert store["illness"]["cal"] == [{"s": "2026-09-19", "e": "2026-09-24"}]  # aus der iCal-Datei
    # Ein falsch verschlüsselter Import ändert nichts
    assert run(tmp_path, mod, inputs={"import": json.dumps({"v": 1, "epk": "AA", "iv": "AA", "ct": "AA"})}, event="workflow_dispatch") == 0
    assert read_store(tmp_path)["illness"]["cal"] == [{"s": "2026-09-19", "e": "2026-09-24"}]


ICS = "BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nDTSTART;VALUE=DATE:20260919\r\nDTEND;VALUE=DATE:20260925\r\nSUMMARY:Krank\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n"


def test_diagnosis_is_only_readable_with_the_private_key(capsys):
    from cryptography.hazmat.primitives.asymmetric.x25519 import X25519PrivateKey

    key = X25519PrivateKey.generate()
    pub = crypto_box.import_public(key)
    store = {"days": {"2026-11-09": {"acts": [{"id": 1, "type": "indoor_cycling", "name": "Gym", "start": "07:00", "dur": 3000}]}}}

    def fetch(name, *args):
        return [{"activityId": 1, "activityName": "Gym", "activityType": {"typeKey": "indoor_cycling", "parentTypeId": 2}, "averageHR": 140}]

    puls_sync.log_diagnosis(fetch, store, dt.date(2026, 11, 9), pub)
    out = capsys.readouterr().out
    head, _, rest = out.partition("Diagnose (verschlüsselt): ")
    boxline, _, tail = rest.partition("\n")
    # Klartext nur außerhalb der Box prüfen (davor und danach) – Base64 enthält sonst ab und zu zufällig „Gym“
    assert "indoor_cycling" not in head + tail and "Gym" not in head + tail
    box = json.loads(boxline.strip())
    data = crypto_box.open_import(box, key)
    assert data["garmin"][0]["activityType"]["typeKey"] == "indoor_cycling" and "averageHR" not in data["garmin"][0]
    assert data["kinds"] == {"2026-11-09": ["bike"]}
    puls_sync.log_diagnosis(fetch, store, dt.date(2026, 11, 9), "kaputt")
    assert "ungültig" in capsys.readouterr().out


def test_exercises_keep_subcategory_and_drop_empty_unknown():
    raw = {"activityId": 4, "startTimeLocal": "2026-11-08 18:41:15", "activityType": {"typeKey": "strength_training"}, "duration": 4193,
           "summarizedExerciseSets": [{"category": "PULL_UP", "subCategory": "LAT_PULLDOWN", "reps": 50, "sets": 10},
                                      {"category": "UNKNOWN", "reps": 0, "sets": 1}, {"category": "UNKNOWN", "reps": 10, "sets": 1}]}
    _, act = gd.normalize_activity(raw)
    assert act["ex"] == [{"c": "PULL_UP", "sc": "LAT_PULLDOWN", "s": 10, "r": 50}, {"c": "UNKNOWN", "s": 1, "r": 10}]


# --- Ausfallsicherheit: kein leerer Speicher, kein falsches „ok“, keine gelöschten Nächte ----------

CREDS = {"GARMIN_EMAIL": "a@b.de", "GARMIN_PASSWORD": "pw"}
SITE = "https://beispiel.example/puls/"
DATA_CALLS = ["get_sleep_data", "get_hrv_data", "get_stats", "get_heart_rates", "get_stress_data", "get_steps_data",
              "get_activities_by_date"]


class Boom(Exception):
    pass


def github_output(tmp_path, monkeypatch):
    out = tmp_path / "github_output"
    out.write_text("")
    monkeypatch.setenv("GITHUB_OUTPUT", str(out))
    return out


def outputs(path):
    return dict(line.split("=", 1) for line in path.read_text().splitlines() if "=" in line)


def fake_site(monkeypatch, answer):
    """Veröffentlichte Seite als Attrappe: Text, HTTP-Status (Zahl) oder Ausnahme."""
    calls = []

    def urlopen(url, timeout=None):
        calls.append(url)
        if isinstance(answer, int):
            raise urllib.error.HTTPError(url, answer, "Fehler", {}, None)
        if isinstance(answer, BaseException):
            raise answer
        return io.BytesIO(answer.encode())

    monkeypatch.setattr(puls_sync.urllib.request, "urlopen", urlopen)
    return calls


def break_calls(monkeypatch, mod, names, exc=None):
    for name in names:
        def boom(self, *args, _e=exc):
            raise _e or Boom("503")
        monkeypatch.setattr(mod.Garmin, name, boom)


@pytest.mark.parametrize("answer", [urllib.error.URLError("weg"), 503, "{kaputt"])
def test_store_not_loadable_without_cache_writes_nothing(tmp_path, monkeypatch, answer):
    out = github_output(tmp_path, monkeypatch)
    site_calls = fake_site(monkeypatch, answer)
    mod, calls = fake_module()
    waits = []
    assert run(tmp_path, mod, site_url=SITE, waits=waits, **CREDS) == 1
    assert len(site_calls) == 3 and waits == [10, 30]  # 3 Versuche mit wachsender Pause
    assert not (tmp_path / "cache" / "data.enc.json").exists() and not (tmp_path / "site").exists()
    assert calls == []  # Garmin wird gar nicht erst gefragt
    assert outputs(out)["publish"] == "false"  # der Workflow veröffentlicht dann nichts


def test_site_404_without_cache_is_a_fresh_start(tmp_path, monkeypatch):
    out = github_output(tmp_path, monkeypatch)
    fake_site(monkeypatch, 404)
    mod, _ = fake_module()
    assert run(tmp_path, mod, site_url=SITE, **CREDS) == 0
    assert len(read_store(tmp_path)["days"]) == 5 and outputs(out)["publish"] == "true"


def test_cache_missing_loads_the_site_and_keeps_everything(tmp_path, monkeypatch):
    mod, _ = fake_module()
    assert run(tmp_path, mod, inputs={"labels": json.dumps({"7": "push"})}, BACKFILL_DAYS="20", **CREDS) == 0
    before = read_store(tmp_path)
    (tmp_path / "cache" / "data.enc.json").unlink()
    fake_site(monkeypatch, (tmp_path / "site" / "data.enc.json").read_text())
    assert run(tmp_path, mod, site_url=SITE, now=NOW + dt.timedelta(hours=1)) == 0
    after = read_store(tmp_path)
    assert after["labels"] == {"7": "push"} and after["importKey"] == before["importKey"]
    assert len(after["days"]) >= 20  # nichts verloren (die Reparatur holt ältere Tage dazu)


def test_other_passphrase_stops_until_full_refresh(tmp_path, monkeypatch):
    out = github_output(tmp_path, monkeypatch)
    mod, _ = fake_module()
    assert run(tmp_path, mod, **CREDS) == 0
    cache = tmp_path / "cache" / "data.enc.json"
    before = cache.read_text()
    new_pass = "ein-ganz-neues-passwort"
    waits = []
    assert run(tmp_path, mod, waits=waits, DATA_PASSPHRASE=new_pass, **CREDS) == 1
    assert cache.read_text() == before and outputs(out)["publish"] == "false"
    assert waits == []  # ein anderes Passwort wird durch Warten nicht richtig
    # Nach einem Passwort-Wechsel bewusst neu anfangen: Haken „Alle Tage neu laden“
    assert run(tmp_path, mod, inputs={"full_refresh": "true"}, DATA_PASSPHRASE=new_pass, **CREDS) == 0
    assert len(crypto_box.decrypt_json(json.loads(cache.read_text()), new_pass)["days"]) == 5


def test_garmin_down_is_not_ok_and_keeps_the_timestamps(tmp_path, monkeypatch, capsys):
    mod, _ = fake_module()
    assert run(tmp_path, mod, **CREDS) == 0
    before = read_store(tmp_path)
    assert before["garminAt"] == before["generated"] == NOW.isoformat(timespec="seconds")
    break_calls(monkeypatch, mod, DATA_CALLS + ["get_user_profile"])
    capsys.readouterr()
    later = NOW + dt.timedelta(hours=5)
    assert run(tmp_path, mod, inputs={"walk": WALK}, event="workflow_dispatch", now=later) == 0
    after = read_store(tmp_path)
    assert after["status"]["sync"] == "garmin_down" and after["status"]["checked"] == later.isoformat(timespec="seconds")
    assert after["generated"] == before["generated"] and after["garminAt"] == before["garminAt"]
    assert after["days"]["2026-11-08"]["sleep"] == before["days"]["2026-11-08"]["sleep"]
    assert after["days"]["2026-11-09"]["pad"]["total"] == 3800  # Walking-Pad kommt trotzdem an
    assert re.search(r"Garmin antwortet nicht – (\d+) von \1 Abfragen ohne Antwort", capsys.readouterr().out)


def test_garmin_braking_from_the_first_call_counts_as_down(tmp_path, monkeypatch):
    mod, _ = fake_module()
    assert run(tmp_path, mod, **CREDS) == 0
    break_calls(monkeypatch, mod, ["get_user_profile"], TooMany("429"))
    assert run(tmp_path, mod, now=NOW + dt.timedelta(hours=1)) == 0
    st = read_store(tmp_path)
    assert st["status"]["sync"] == "garmin_down" and st["generated"] == NOW.isoformat(timespec="seconds")


def test_some_answers_are_a_real_garmin_state(tmp_path, monkeypatch):
    mod, _ = fake_module()
    assert run(tmp_path, mod, **CREDS) == 0
    break_calls(monkeypatch, mod, ["get_hrv_data", "get_heart_rates"])
    later = NOW + dt.timedelta(hours=2)
    assert run(tmp_path, mod, now=later) == 0
    st = read_store(tmp_path)
    assert st["status"]["sync"] == "ok" and st["garminAt"] == st["generated"] == later.isoformat(timespec="seconds")


def test_empty_or_incomplete_answer_keeps_a_past_day(tmp_path, monkeypatch):
    mod, _ = fake_module()
    assert run(tmp_path, mod, **CREDS) == 0
    before = read_store(tmp_path)["days"]
    old = "2026-11-07"
    sleep, hrv, stats = mod.Garmin.get_sleep_data, mod.Garmin.get_hrv_data, mod.Garmin.get_stats
    monkeypatch.setattr(mod.Garmin, "get_sleep_data", lambda self, d: {} if d in (old, "2026-11-09") else sleep(self, d))
    monkeypatch.setattr(mod.Garmin, "get_hrv_data", lambda self, d: {} if d == old else hrv(self, d))
    monkeypatch.setattr(mod.Garmin, "get_stats", lambda self, d: {"dailyStepGoal": 8000} if d == old else stats(self, d))
    assert run(tmp_path, mod, now=NOW + dt.timedelta(hours=2)) == 0
    after = read_store(tmp_path)["days"]
    assert after[old]["sleep"] == before[old]["sleep"] and after[old]["hrv"] == before[old]["hrv"]
    assert after[old]["stats"]["steps"] == 9000 and after[old]["stats"]["stepGoal"] == 8000  # ergänzt, nichts gelöscht
    assert "sleep" not in after["2026-11-09"]  # für heute gilt Garmins aktuelle Antwort


def test_repair_fetches_lost_nights_five_per_run(tmp_path):
    mod, _ = fake_module()
    assert run(tmp_path, mod, BACKFILL_DAYS="30", **CREDS) == 0
    cache = tmp_path / "cache" / "data.enc.json"
    box = json.loads(cache.read_text())
    store = crypto_box.decrypt_json(box, PASS)
    lost = [(NOW.date() - dt.timedelta(days=i)).isoformat() for i in range(5, 13)]  # früher gelöschte Nächte
    for k in lost:
        del store["days"][k]["sleep"], store["days"][k]["hrv"]
    cache.write_text(json.dumps(crypto_box.encrypt_json(store, PASS, salt=crypto_box.box_salt(box))))
    assert run(tmp_path, mod, now=NOW + dt.timedelta(hours=1)) == 0
    assert sum("sleep" in read_store(tmp_path)["days"][k] for k in lost) == 5
    assert run(tmp_path, mod, now=NOW + dt.timedelta(hours=2)) == 0
    days = read_store(tmp_path)["days"]
    assert all("sleep" in days[k] and "hrv" in days[k] for k in lost)
    assert "repair" not in read_store(tmp_path)


def test_repair_gives_up_on_a_day_after_three_tries():
    today = dt.date(2026, 11, 9)
    full = {"sleep": {"dur": 1}, "hrv": {"avg": 50}}
    store = {"days": {(today - dt.timedelta(days=i)).isoformat(): dict(full) for i in range(30)}}
    off = today - dt.timedelta(days=6)  # Uhr nicht getragen: diese Nacht kommt nie
    store["days"][off.isoformat()] = {"stats": {"steps": 100}}
    for _ in range(puls_sync.REPAIR_TRIES):
        days = puls_sync.dates_to_fetch(store, today, 90, False)
        assert off in days
        puls_sync.note_repairs(store, days, today)
    assert off not in puls_sync.dates_to_fetch(store, today, 90, False)
    assert store["repair"] == {off.isoformat(): puls_sync.REPAIR_TRIES}


def drop_nights(tmp_path, days):
    """Nächte (Schlaf + HRV) im Zwischenspeicher löschen – wie früher durch eine leere Antwort."""
    cache = tmp_path / "cache" / "data.enc.json"
    box = json.loads(cache.read_text())
    store = crypto_box.decrypt_json(box, PASS)
    for k in days:
        store["days"][k].pop("sleep", None)
        store["days"][k].pop("hrv", None)
    cache.write_text(json.dumps(crypto_box.encrypt_json(store, PASS, salt=crypto_box.box_salt(box))))


def test_repair_tries_are_not_used_up_while_garmin_is_down(tmp_path, monkeypatch):
    mod, _ = fake_module()
    assert run(tmp_path, mod, BACKFILL_DAYS="30", **CREDS) == 0
    lost = [(NOW.date() - dt.timedelta(days=i)).isoformat() for i in (5, 6)]
    drop_nights(tmp_path, lost)
    sleep, hrv = mod.Garmin.get_sleep_data, mod.Garmin.get_hrv_data
    # Schlaf und HRV antworten nicht (die übrigen Abfragen schon): kein Reparatur-Versuch verbraucht
    break_calls(monkeypatch, mod, ["get_sleep_data", "get_hrv_data"], None)
    for h in range(1, 5):
        assert run(tmp_path, mod, now=NOW + dt.timedelta(hours=h)) == 0
    st = read_store(tmp_path)
    assert "repair" not in st and not any("sleep" in st["days"][k] for k in lost)
    monkeypatch.setattr(mod.Garmin, "get_sleep_data", sleep)
    monkeypatch.setattr(mod.Garmin, "get_hrv_data", hrv)
    assert run(tmp_path, mod, now=NOW + dt.timedelta(hours=6)) == 0
    st = read_store(tmp_path)
    assert all("sleep" in st["days"][k] and "hrv" in st["days"][k] for k in lost) and "repair" not in st


def test_empty_activity_list_does_not_erase_past_sessions(tmp_path, monkeypatch):
    mod, _ = fake_module()
    assert run(tmp_path, mod, **CREDS) == 0
    assert read_store(tmp_path)["days"]["2026-11-09"]["acts"][0]["type"] == "running"
    monkeypatch.setattr(mod.Garmin, "get_activities_by_date", lambda self, a, b: [])
    assert run(tmp_path, mod, now=NOW + dt.timedelta(days=1)) == 0
    assert read_store(tmp_path)["days"]["2026-11-09"]["acts"][0]["type"] == "running"
    # Auch der einmalige Neuabruf aller Einheiten glaubt keiner leeren Liste
    st = {"days": {"2026-10-01": {"acts": [{"id": 1, "type": "running"}]}}}
    assert puls_sync.refresh_all_activities(lambda *a: [], st, dt.date(2026, 11, 9)) is None and "actsV" not in st
    # Ohne gespeicherte Einheiten ist eine leere Liste plausibel
    assert puls_sync.empty_list_plausible({"days": {}}, [], [dt.date(2026, 11, 8)], dt.date(2026, 11, 9))


def test_auth_error_during_history_still_saves_walk_and_labels(tmp_path, monkeypatch):
    out = github_output(tmp_path, monkeypatch)
    mod, _ = fake_module()
    assert run(tmp_path, mod, BACKFILL_DAYS="40", **CREDS) == 0
    hrv = mod.Garmin.get_hrv_data

    def hrv_401_in_history(self, d):
        if d < "2026-09-30":
            raise AuthError("401")
        return hrv(self, d)

    monkeypatch.setattr(mod.Garmin, "get_hrv_data", hrv_401_in_history)
    inputs = {"history": "10", "walk": WALK, "labels": json.dumps({"7": "pull"})}
    assert run(tmp_path, mod, inputs=inputs, event="workflow_dispatch", now=NOW + dt.timedelta(hours=3)) == 0
    st = read_store(tmp_path)
    assert st["days"]["2026-11-09"]["pad"]["total"] == 3800 and st["labels"] == {"7": "pull"}
    assert st["status"]["sync"] == "partial"
    assert outputs(out)["history_more"] == "false" and outputs(out)["publish"] == "true"


def test_auth_error_in_the_probe_is_partial(tmp_path, monkeypatch):
    mod, _ = fake_module(first_day=dt.date(2026, 11, 1))
    assert run(tmp_path, mod, **CREDS) == 0

    def probe_401(*_a):
        raise AuthError("401")

    monkeypatch.setattr(puls_sync, "probe_older", probe_401)
    assert run(tmp_path, mod, inputs={"history": "30"}, event="workflow_dispatch") == 0
    st = read_store(tmp_path)
    assert st["history"]["done"] and not st["history"].get("probed") and st["status"]["sync"] == "partial"


def test_unexpected_error_after_login_still_saves(tmp_path, monkeypatch, capsys):
    out = github_output(tmp_path, monkeypatch)
    mod, _ = fake_module()
    assert run(tmp_path, mod, **CREDS) == 0
    tokens = tmp_path / "cache" / garmin_auth.TOKEN_FILE
    tokens_before = tokens.read_text()

    def broken(*_a, **_k):
        raise KeyError("2026-11-08")  # der Inhalt darf nicht ins öffentliche Log

    monkeypatch.setattr(puls_sync, "sync_activities", broken)
    capsys.readouterr()
    assert run(tmp_path, mod, inputs={"walk": WALK}, event="workflow_dispatch", now=NOW + dt.timedelta(hours=1)) == 1
    st = read_store(tmp_path)
    assert st["days"]["2026-11-09"]["pad"]["total"] == 3800 and st["status"]["sync"] == "partial"
    assert tokens.read_text() != tokens_before  # Tokens neu gespeichert
    log = capsys.readouterr().out
    assert "Abruf abgebrochen (KeyError in " in log and "2026-11-08" not in log and "Traceback" not in log
    assert outputs(out)["publish"] == "true"


def test_waiting_code_blocks_a_new_password_login(tmp_path):
    mod, calls = fake_module(needs_mfa=True)
    assert run(tmp_path, mod, event="workflow_dispatch", **CREDS) == 3
    calls.clear()
    # Solange der Code gilt, löst auch „Neu anmelden“ keinen Login (und keine neue Code-Mail) aus
    assert run(tmp_path, mod, inputs={"source": "login"}, event="workflow_dispatch", **CREDS) == 3
    assert calls == []
    # Nach 30 Min. ist der Code abgelaufen: dann darf „Neu anmelden“ wieder
    pending = tmp_path / "cache" / garmin_auth.PENDING_FILE
    state = garmin_auth._read_enc(pending, PASS)
    garmin_auth._write_enc(pending, {**state, "ts": state["ts"] - 31 * 60}, PASS)
    assert run(tmp_path, mod, inputs={"source": "login"}, event="workflow_dispatch", **CREDS) == 3
    assert calls == [("login", False)]


def test_password_login_only_when_asked_for(tmp_path):
    mod, _ = fake_module()
    assert run(tmp_path, mod, **CREDS) == 0  # allererster Lauf: Login mit Passwort erlaubt
    mod2, calls = fake_module(valid_tokens=("tok-2",))  # gespeicherte Anmeldung abgelaufen
    for event, inputs in (("schedule", {}), ("push", {}), ("workflow_dispatch", {"source": "wache"}),
                          ("workflow_dispatch", {"walk": "x"})):
        assert run(tmp_path, mod2, inputs=inputs, event=event, **CREDS) == 1
    assert calls and all(c == ("login", True) for c in calls)  # nur Token-Versuche, kein Passwort
    st = read_store(tmp_path)["status"]
    assert st["auth"] == "error" and "auth_block_until" not in st
    assert run(tmp_path, mod2, inputs={"source": "login"}, event="workflow_dispatch", **CREDS) == 0
    assert calls[-1] == ("login", False) and read_store(tmp_path)["status"]["auth"] == "ok"


def test_rejected_login_pauses_password_logins_for_six_hours(tmp_path):
    mod, _ = fake_module()
    assert run(tmp_path, mod, **CREDS) == 0
    mod2, calls = fake_module(valid_tokens=(), login_error=AuthError("401"))
    assert run(tmp_path, mod2, inputs={"source": "login"}, event="workflow_dispatch", **CREDS) == 1
    st = read_store(tmp_path)["status"]
    assert st["auth"] == "error" and st["auth_block_until"] == (NOW + dt.timedelta(hours=6)).isoformat(timespec="seconds")
    calls.clear()
    soon = NOW + dt.timedelta(hours=5)
    assert run(tmp_path, mod2, inputs={"source": "login"}, event="workflow_dispatch", now=soon, **CREDS) == 1
    assert ("login", False) not in calls  # Sperrzeit: kein Passwort-Login
    assert read_store(tmp_path)["status"]["auth_block_until"] == st["auth_block_until"]  # nicht verlängert
    mod3, calls3 = fake_module(valid_tokens=())
    later = NOW + dt.timedelta(hours=7)
    assert run(tmp_path, mod3, inputs={"source": "login"}, event="workflow_dispatch", now=later, **CREDS) == 0
    assert ("login", False) in calls3 and "auth_block_until" not in read_store(tmp_path)["status"]


def test_safety_net_refuses_a_much_smaller_store(tmp_path, monkeypatch, capsys):
    out = github_output(tmp_path, monkeypatch)
    mod, _ = fake_module()
    assert run(tmp_path, mod, BACKFILL_DAYS="40", **CREDS) == 0
    assert read_store(tmp_path)["status"]["days"] == 40
    cache = tmp_path / "cache" / "data.enc.json"
    before = cache.read_text()

    def lose_days(store, today):  # ein Fehler, der fast alle Tage verliert
        for k in sorted(store["days"])[:-5]:
            del store["days"][k]

    monkeypatch.setattr(puls_sync, "prune", lose_days)
    assert run(tmp_path, mod, now=NOW + dt.timedelta(hours=1)) == 1
    assert cache.read_text() == before and outputs(out)["publish"] == "false"
    assert "SICHERHEITSNETZ" in capsys.readouterr().out


def test_safety_net_rules_and_deliberate_trimming():
    today = dt.date(2026, 11, 9)
    old = {"days": {(today - dt.timedelta(days=i)).isoformat(): {"sleep": {"dur": 1}} for i in range(100)},
           "history": {"first": "2026-08-01"}, "illness": {"pos": [], "neg": [], "conf": {}}, "importKey": "k"}
    guard = puls_sync.store_guard(old)
    assert puls_sync.unsafe_reason(old, guard, today) is None
    changes = [lambda s: s.pop("history"), lambda s: s.pop("illness"), lambda s: s.pop("importKey"),
               lambda s: [s["days"].pop(k) for k in sorted(s["days"])[:25]]]
    for change in changes:
        s = copy.deepcopy(old)
        change(s)
        assert puls_sync.unsafe_reason(s, guard, today)
    # Bewusstes Kürzen (älter als MAX_DAYS) zählt nicht: hier fallen 29 von 100 Tagen weg
    later = today + dt.timedelta(days=puls_sync.MAX_DAYS - 70)
    s = copy.deepcopy(old)
    puls_sync.prune(s, later)
    assert len(s["days"]) < 80 and puls_sync.unsafe_reason(s, guard, later) is None


def test_safety_net_lets_the_history_drop_days_without_watch(tmp_path):
    # 40 Tage geholt, die Uhr gibt es aber erst seit 9 Tagen: der Verlauf räumt die leeren Tage weg
    mod, _ = fake_module(first_day=dt.date(2026, 11, 1))
    assert run(tmp_path, mod, BACKFILL_DAYS="40", **CREDS) == 0
    assert len(read_store(tmp_path)["days"]) == 40
    assert run(tmp_path, mod, inputs={"history": "60"}, event="workflow_dispatch") == 0
    st = read_store(tmp_path)
    assert len(st["days"]) < 32 and st["history"]["done"] and min(puls_sync.counted_days(st)) == "2026-11-01"


def outage(exc_cls=AuthError):
    """Wie garminconnect: ein Netzfehler, verpackt als Anmeldefehler (``raise … from``)."""
    try:
        try:
            raise ConnectionError("Netz weg")
        except ConnectionError as e:
            raise exc_cls("Failed to retrieve social profile") from e
    except exc_cls as e:
        return e


def http_error(code):
    e = Boom(code)
    e.response = types.SimpleNamespace(status_code=code)
    return e


def test_is_outage_tells_network_trouble_from_a_rejected_login():
    assert garmin_auth.is_outage(outage())
    assert garmin_auth.is_outage(http_error(503)) and garmin_auth.is_outage(TimeoutError())
    assert not garmin_auth.is_outage(AuthError("bad token"))  # im Zweifel: abgelehnt
    assert not garmin_auth.is_outage(http_error(401)) and not garmin_auth.is_outage(http_error(429))
    try:
        try:
            raise http_error(401)
        except Boom as inner:
            raise ConnectionError("verpackt") from inner
    except ConnectionError as e:
        assert not garmin_auth.is_outage(e)  # 401 irgendwo in der Kette = abgelehnt


def tokens_unreachable(monkeypatch, mod, exc_factory=outage):
    """Token-Login scheitert, weil Garmin nicht erreichbar ist; der Passwort-Login bleibt echt."""
    orig = mod.Garmin.login

    def login(self, tokenstore=None):
        if tokenstore:
            raise exc_factory()
        return orig(self, tokenstore)

    monkeypatch.setattr(mod.Garmin, "login", login)


def test_garmin_unreachable_at_login_is_garmin_down_not_an_expired_login(tmp_path, monkeypatch):
    out = github_output(tmp_path, monkeypatch)
    mod, calls = fake_module()
    assert run(tmp_path, mod, **CREDS) == 0
    before = read_store(tmp_path)
    tokens_unreachable(monkeypatch, mod)
    calls.clear()
    later = NOW + dt.timedelta(hours=2)
    assert run(tmp_path, mod, inputs={"walk": WALK}, event="workflow_dispatch", now=later, **CREDS) == 0
    st = read_store(tmp_path)
    assert calls == []  # kein Passwort-Login
    assert st["status"]["auth"] == "ok" and st["status"]["sync"] == "garmin_down"
    assert st["status"]["checked"] == later.isoformat(timespec="seconds")
    assert st["generated"] == before["generated"] and st["garminAt"] == before["garminAt"]
    assert st["days"]["2026-11-09"]["pad"]["total"] == 3800 and outputs(out)["publish"] == "true"


def test_garmin_braking_at_token_login_is_garmin_down(tmp_path, monkeypatch):
    mod, _ = fake_module()
    assert run(tmp_path, mod, **CREDS) == 0
    tokens_unreachable(monkeypatch, mod, lambda: TooMany("429"))
    assert run(tmp_path, mod, now=NOW + dt.timedelta(hours=1), **CREDS) == 0
    st = read_store(tmp_path)["status"]
    assert st["auth"] == "ok" and st["sync"] == "garmin_down"


def test_explicit_login_while_garmin_is_unreachable_sets_no_block(tmp_path, monkeypatch):
    mod, _ = fake_module()
    assert run(tmp_path, mod, **CREDS) == 0
    mod2, calls = fake_module(login_error=outage(Boom))
    tokens_unreachable(monkeypatch, mod2)
    assert run(tmp_path, mod2, inputs={"source": "login"}, event="workflow_dispatch", **CREDS) == 0
    assert calls == [("login", False)]  # ausdrücklich gewünscht: Passwort-Login wird versucht
    st = read_store(tmp_path)["status"]
    assert st["sync"] == "garmin_down" and "auth_block_until" not in st  # Netzfehler: keine Sperrzeit


def test_broken_token_saving_does_not_stop_saving_the_data(tmp_path, monkeypatch, capsys):
    mod, _ = fake_module()
    assert run(tmp_path, mod, **CREDS) == 0

    def broken(*_a):
        raise OSError("Platte voll")

    monkeypatch.setattr(puls_sync, "save_tokens", broken)
    capsys.readouterr()
    assert run(tmp_path, mod, inputs={"walk": WALK}, event="workflow_dispatch", now=NOW + dt.timedelta(hours=1)) == 1
    assert read_store(tmp_path)["days"]["2026-11-09"]["pad"]["total"] == 3800
    log = capsys.readouterr().out
    assert "Aufräumen abgebrochen (OSError in " in log and "Platte" not in log


def test_started_by_hand_may_log_in_again_unless_garmin_wants_a_code(tmp_path):
    mod, _ = fake_module()
    assert run(tmp_path, mod, **CREDS) == 0
    # „Jetzt synchronisieren“ in der App (workflow_dispatch ohne source): wie bisher Login mit Passwort
    mod2, calls = fake_module(valid_tokens=("tok-2",))
    assert run(tmp_path, mod2, event="workflow_dispatch", **CREDS) == 0
    assert calls[-1] == ("login", False) and read_store(tmp_path)["status"]["auth"] == "ok"
    # Verlangt Garmin einen Code (Merker gesetzt), nur noch „Neu anmelden“ bzw. Code-Eingabe
    (tmp_path / "cache" / garmin_auth.MFA_FLAG).write_text("1")
    mod3, calls3 = fake_module(valid_tokens=("tok-3",))
    assert run(tmp_path, mod3, event="workflow_dispatch", **CREDS) == 1
    assert calls3 and all(c == ("login", True) for c in calls3)


# --- Zustand der App: Einstellungen, Push-Auswahl, Infekt-Angaben, Garmin-Code mit Bestätigung -----------


def app_block(**parts):
    """Zustandsblock wie in app.js (stateBlock): verschlüsselt mit dem Daten-Schlüssel."""
    block = {"v": 2, "h": {}}
    for key, (value, h) in parts.items():
        block[key] = value
        block["h"][key] = h
    return json.dumps(crypto_box.encrypt_json(block, PASS, iterations=1000))


SETTINGS = {"maxHr": 172, "wakeTime": "05:45", "sleepNeed": 510, "sex": "male", "birthYear": 1990, "sport": "rad"}


def test_app_state_is_stored_and_confirmed_in_status(tmp_path, monkeypatch, capsys):
    mod, _ = fake_module()
    assert run(tmp_path, mod, **CREDS) == 0
    capsys.readouterr()
    junk = {**SETTINGS, "maxHr": "999", "evil": "<script>", "wakeTime": "25:99"}
    inputs = {"illness": app_block(
        set=({"settings": junk, "prefs": {"morning": True, "midday": False, "Böse Art": True}}, "aa11bb22cc33dd44"),
        ill=({"pos": [{"s": "2026-10-01", "src": "user"}], "neg": ["2026-10-20"], "conf": {}}, "1122334455667788"),
        sub=({"endpoint": "https://push.example/x"}, "99887766554433aa"),
    )}
    assert run(tmp_path, mod, inputs=inputs, event="workflow_dispatch", now=NOW + dt.timedelta(minutes=30)) == 0
    st = read_store(tmp_path)
    assert st["settings"] == {"sex": "male", "birthYear": 1990, "sleepNeed": 510, "sport": "rad"}  # ungültige Werte fallen weg
    assert st["pushPrefs"] == {"morning": True, "midday": False}
    assert st["illness"]["pos"] == [{"s": "2026-10-01", "src": "user"}] and st["illness"]["neg"] == ["2026-10-20"]
    # Bestätigung für die App; das Abo bestätigt erst notify.mjs (dort wird es gespeichert)
    assert st["status"]["ack"] == {"illHash": "1122334455667788", "settingsHash": "aa11bb22cc33dd44"}
    assert st["status"]["auth"] == "ok" and st["status"]["sync"] == "ok"
    log = capsys.readouterr().out
    assert "05:45" not in log and "172" not in log and "push.example" not in log
    # Die Bestätigung bleibt bei Läufen ohne Block und bei einem Garmin-Ausfall
    assert run(tmp_path, mod, now=NOW + dt.timedelta(hours=1)) == 0
    break_calls(monkeypatch, mod, DATA_CALLS + ["get_user_profile"])
    assert run(tmp_path, mod, now=NOW + dt.timedelta(hours=2)) == 0
    st = read_store(tmp_path)
    assert st["status"]["sync"] == "garmin_down" and st["status"]["ack"]["settingsHash"] == "aa11bb22cc33dd44"
    assert st["settings"] == {"sex": "male", "birthYear": 1990, "sleepNeed": 510, "sport": "rad"}


def test_app_state_with_valid_settings_and_old_illness_format(tmp_path):
    mod, _ = fake_module()
    inputs = {"illness": app_block(set=({"settings": SETTINGS, "prefs": {}}, "0123456789abcdef"))}
    assert run(tmp_path, mod, inputs=inputs, event="workflow_dispatch", **CREDS) == 0
    st = read_store(tmp_path)
    assert st["settings"] == SETTINGS and st["status"]["ack"] == {"settingsHash": "0123456789abcdef"}
    # Ältere App: nur Infekt-Angaben, ohne Prüfsumme → übernommen, aber ohne Bestätigung
    old = json.dumps(crypto_box.encrypt_json({"pos": [{"s": "2026-09-01", "src": "user"}], "neg": [], "conf": {}}, PASS, iterations=1000))
    assert run(tmp_path, mod, inputs={"illness": old}, event="workflow_dispatch", now=NOW + dt.timedelta(hours=1)) == 0
    st = read_store(tmp_path)
    assert st["illness"]["pos"] == [{"s": "2026-09-01", "src": "user"}] and "illHash" not in st["status"]["ack"]
    assert st["settings"] == SETTINGS  # ohne Block bleiben die Einstellungen
    # Kaputter Block ändert nichts
    bad = json.dumps(crypto_box.encrypt_json({"v": 2, "set": "kaputt"}, "ein-anderes-passwort", iterations=1000))
    assert run(tmp_path, mod, inputs={"illness": bad}, event="workflow_dispatch", now=NOW + dt.timedelta(hours=2)) == 0
    assert read_store(tmp_path)["settings"] == SETTINGS


def test_garmin_code_from_the_app_block_is_used_once(tmp_path):
    mod, calls = fake_module(needs_mfa=True)
    assert run(tmp_path, mod, event="workflow_dispatch", **CREDS) == 3
    calls.clear()
    code = app_block(mfa=("123456", "c0dec0dec0dec0de"))
    assert run(tmp_path, mod, inputs={"illness": code}, event="workflow_dispatch", **CREDS) == 0
    assert calls[0] == ("resume", "123456")
    st = read_store(tmp_path)["status"]
    assert st["auth"] == "ok" and st["ack"]["mfa"] == "c0dec0dec0dec0de"
    # Schickt die App den Code noch einmal (Bestätigung noch nicht gesehen): kein zweiter Versuch, kein Fehler
    calls.clear()
    assert run(tmp_path, mod, inputs={"illness": code}, event="workflow_dispatch", **CREDS) == 0
    assert ("resume", "123456") not in calls and read_store(tmp_path)["status"]["auth"] == "ok"
    # Neuer Code, aber kein Login wartet: nur bestätigen, die Anmeldung bleibt gültig
    other = app_block(mfa=("654321", "feedfeedfeedfeed"))
    assert run(tmp_path, mod, inputs={"illness": other}, event="workflow_dispatch", **CREDS) == 0
    st = read_store(tmp_path)["status"]
    assert st["auth"] == "ok" and st["ack"]["mfa"] == "feedfeedfeedfeed"


def test_wrong_code_from_the_app_is_confirmed_too(tmp_path):
    mod, _ = fake_module(needs_mfa=True)
    assert run(tmp_path, mod, event="workflow_dispatch", **CREDS) == 3
    assert run(tmp_path, mod, inputs={"illness": app_block(mfa=("111111", "abcdefabcdefabcd"))}, event="workflow_dispatch", **CREDS) == 1
    st = read_store(tmp_path)["status"]
    assert st["auth"] == "error" and st["ack"]["mfa"] == "abcdefabcdefabcd"  # angekommen – die App fragt nicht endlos


def test_newer_tokens_of_the_watch_are_preferred(tmp_path):
    mod, _ = fake_module(valid_tokens=("tok-1", "tok-w"))
    assert run(tmp_path, mod, **CREDS) == 0
    watch_dir = tmp_path / "wache"
    # Die Wache hat die Tokens später erneuert (Garmin wechselt dabei den Erneuerungs-Token)
    garmin_auth._write_enc(watch_dir / garmin_auth.TOKEN_FILE, {"tokens": json.dumps({"di_token": "tok-w"}), "saved": 4_000_000_000}, PASS)
    found = garmin_auth.cached_tokens([("Zwischenspeicher", tmp_path / "cache"), ("Wache", watch_dir)], PASS)
    assert [label for label, _ in found] == ["Wache", "Zwischenspeicher"]
    mod2, calls = fake_module(valid_tokens=("tok-w",))  # der alte Stand gilt nicht mehr
    assert puls_sync.run(garmin_module=mod2, cache_dir=tmp_path / "cache", site_url=None, out_dir=tmp_path / "site",
                         env={"DATA_PASSPHRASE": PASS, "GITHUB_EVENT_NAME": "schedule", "BACKFILL_DAYS": "5"},
                         inputs={}, now=NOW + dt.timedelta(hours=1), pause=0, token_dirs=[watch_dir]) == 0
    assert calls[0] == ("login", True) and read_store(tmp_path)["status"]["auth"] == "ok"
    # Ohne den Ordner der Wache wäre die Anmeldung abgelaufen
    mod3, _ = fake_module(valid_tokens=("tok-w",))
    garmin_auth._write_enc(tmp_path / "cache" / garmin_auth.TOKEN_FILE, {"tokens": json.dumps({"di_token": "tok-1"}), "saved": 1}, PASS)
    assert run(tmp_path, mod3, now=NOW + dt.timedelta(hours=2)) == 1


def test_files_are_written_atomically(tmp_path, monkeypatch):
    mod, _ = fake_module()
    assert run(tmp_path, mod, **CREDS) == 0
    cache = tmp_path / "cache" / "data.enc.json"
    before = cache.read_text()

    def broken(self, text, *a, **k):  # Platte voll mitten im Schreiben
        raise OSError("voll")

    monkeypatch.setattr(Path, "write_text", broken)
    with pytest.raises(OSError):
        garmin_auth.write_atomic(cache, "{}")
    monkeypatch.undo()
    assert cache.read_text() == before  # die alte Datei ist noch ganz
    assert not [p for p in (tmp_path / "cache").iterdir() if ".tmp-" in p.name]


def test_push_backup_and_subscription_ack_survive_later_runs(tmp_path, monkeypatch):
    """notify.mjs legt den Push-Zustand verschlüsselt in die Daten und bestätigt das Abo – der Abruf lässt beides stehen."""
    mod, _ = fake_module()
    assert run(tmp_path, mod, **CREDS) == 0
    cache = tmp_path / "cache" / "data.enc.json"
    box = json.loads(cache.read_text())
    store = crypto_box.decrypt_json(box, PASS)
    # so wie saveToStore in notify.mjs (gleiches Salt, Sicherung als eigene Box)
    backup = crypto_box.encrypt_json({"vapid": {"publicKey": "pk", "privateKey": "sk"}, "sent": {}}, PASS, salt=crypto_box.box_salt(box))
    store["push"] = backup
    store["status"]["ack"] = {"subHash": "cccc3333dddd4444", "settingsHash": "aa11bb22cc33dd44"}
    cache.write_text(json.dumps(crypto_box.encrypt_json(store, PASS, salt=crypto_box.box_salt(box))))
    assert run(tmp_path, mod, now=NOW + dt.timedelta(hours=1)) == 0
    st = read_store(tmp_path)
    assert st["push"] == backup and st["status"]["ack"]["subHash"] == "cccc3333dddd4444"
    # auch bei Garmin-Ausfall und Anmeldefehler
    break_calls(monkeypatch, mod, DATA_CALLS + ["get_user_profile"])
    assert run(tmp_path, mod, now=NOW + dt.timedelta(hours=2)) == 0
    st = read_store(tmp_path)
    assert st["status"]["sync"] == "garmin_down" and st["push"] == backup and st["status"]["ack"]["subHash"] == "cccc3333dddd4444"
    monkeypatch.undo()
    expired, _ = fake_module(valid_tokens=())
    assert run(tmp_path, expired, now=NOW + dt.timedelta(hours=3)) == 1
    st = read_store(tmp_path)
    assert st["status"]["auth"] == "error" and st["push"] == backup and st["status"]["ack"]["subHash"] == "cccc3333dddd4444"


# ---------------------------------------------------------------- Garmin-Bewertungen bleiben draußen

GARMIN_SCORE_KEYS = {"te", "ate", "load", "vo2max", "lthr"}


def garmin_scores_in(obj, path=""):
    """Alle Schlüssel, die nach einer Garmin-Bewertung aussehen (Score, Body Battery, Readiness,
    Trainingseffekt/-last, VO₂max, Laktatschwelle, HRV-Status/-Band, Schlafbedarf)."""
    found = []
    if isinstance(obj, dict):
        for k, v in obj.items():
            key = str(k)
            low = key.lower()
            here = f"{path}.{key}"
            if (
                key in GARMIN_SCORE_KEYS
                or key.startswith("bb")
                or any(w in low for w in ("score", "readiness", "battery", "vo2"))
                or (path.endswith("hrv") and key in ("status", "low", "high"))
                or (path.split(".")[-1] == "sleep" and key in ("need", "needActual"))  # Garmins Schlafbedarf
            ):
                found.append(here)
            found += garmin_scores_in(v, here)
    elif isinstance(obj, list):
        for i, v in enumerate(obj):
            found += garmin_scores_in(v, f"{path}[{i}]")
    return found


def test_guard_normalize_keeps_no_garmin_scores():
    """Von Garmin nur Messwerte: keine Bewertung kommt in den Speicher, egal was Garmin mitliefert."""
    day = dt.date(2026, 11, 8)
    t0 = ms(2026, 11, 8, 9, 0)
    sleep = sleep_payload(day)
    hrv = {"hrvSummary": {"lastNightAvg": 47, "weeklyAvg": 50, "status": "BALANCED", "lastNight5MinHigh": 70,
                          "baseline": {"balancedLow": 44, "balancedUpper": 58, "lowUpper": 40}}}
    stats = {"totalSteps": 8123, "restingHeartRate": 53, "averageStressLevel": 30, "bodyBatteryHighestValue": 88,
             "bodyBatteryLowestValue": 20, "bodyBatteryMostRecentValue": 60, "bodyBatteryAtWakeTime": 80,
             "bodyBatteryChargedValue": 55, "bodyBatteryDrainedValue": 40}
    stress = {"stressValuesArray": [[t0, 30]], "bodyBatteryValuesArray": [[t0, "MEASURED", 70, 3.0]]}
    act = {"activityId": 1, "startTimeLocal": "2026-11-08 18:00:05", "activityType": {"typeKey": "running"},
           "duration": 3600, "averageHR": 150, "activityTrainingLoad": 120.6, "aerobicTrainingEffect": 3.4,
           "anaerobicTrainingEffect": 1.2}
    profile = {"userData": {"gender": "MALE", "birthDate": "1992-04-01", "weight": 82400.0, "height": 183.0,
                            "vo2MaxRunning": 52, "lactateThresholdHeartRate": 168}}
    parts = {
        "sleep": gd.normalize_sleep(sleep, day, TZ, keep_levels=True),
        "hrv": gd.normalize_hrv(hrv),
        "stats": gd.normalize_stats(stats),
        "stressDay": gd.normalize_stress(stress, day, TZ),
        "act": gd.normalize_activity(act)[1],
        "profile": gd.normalize_profile(profile),
        "day": gd.build_day(day=day, tz=TZ, detail=True, sleep=sleep, hrv=hrv, stats=stats, heart=heart_payload(day)),
    }
    for name, value in parts.items():
        assert value, name  # Messwerte sind da …
        assert garmin_scores_in(value, name) == [], name  # … Bewertungen nicht
    assert parts["sleep"]["awakeCount"] == 2 and parts["hrv"]["avg"] == 47.0 and parts["stats"]["steps"] == 8123
    assert parts["profile"] == {"sex": "male", "birthYear": 1992, "weight": 82.4, "height": 183}
    # Die Prüfung selbst greift
    assert garmin_scores_in({"hrv": {"status": "BALANCED"}, "sleep": {"score": 1, "garminScore": 2}, "stats": {"bbHigh": 1}})
    assert garmin_scores_in({"need": 480}, "sleep") == ["sleep.need"]  # auch Garmins Schlafbedarf


def test_drop_garmin_scores_cleans_old_data():
    store = {
        "profile": {"sex": "male", "vo2max": 52, "lthr": 168, "weight": 80.0},
        "days": {
            "2026-11-01": {
                "sleep": {"dur": 26000, "score": 80, "bb": 50, "need": 480, "needActual": 500, "awakeCount": 2},
                "hrv": {"avg": 47.0, "status": "BALANCED", "low": 44.0, "high": 58.0},
                "stats": {"steps": 9000, "bbHigh": 90, "bbLow": 20},
                "stressDay": {"stress": [[600, 25]], "bb": [[600, 80]]},
                "acts": [{"id": 1, "dur": 3600, "load": 120, "te": 3.4, "ate": 1.2}, "kaputt"],
            },
            "2026-11-02": {"stressDay": {"bb": [[600, 80]]}, "stats": {"bbNow": 60}, "hr": {"rhr": 50}},
            "2026-11-03": {"sleep": {"dur": 26000}, "pad": {"total": 100}},
            "2026-11-04": "kaputt",
        },
    }
    assert puls_sync.drop_garmin_scores(store) == 2
    d1 = store["days"]["2026-11-01"]
    assert d1["sleep"] == {"dur": 26000, "awakeCount": 2} and d1["hrv"] == {"avg": 47.0}
    assert d1["stats"] == {"steps": 9000} and d1["stressDay"] == {"stress": [[600, 25]]}
    assert d1["acts"] == [{"id": 1, "dur": 3600}, "kaputt"]
    assert store["days"]["2026-11-02"] == {"hr": {"rhr": 50}}  # leere Teile fallen weg
    assert store["days"]["2026-11-03"] == {"sleep": {"dur": 26000}, "pad": {"total": 100}}
    assert store["profile"] == {"sex": "male", "weight": 80.0}
    assert garmin_scores_in(store) == []
    assert puls_sync.drop_garmin_scores(store) == 0  # nichts mehr zu tun


def test_sync_removes_old_garmin_scores_once(tmp_path, capsys):
    """Ältere Daten mit Garmin-Bewertungen: der nächste Abruf entfernt sie einmalig – Messwerte bleiben."""
    mod, _ = fake_module()
    assert run(tmp_path, mod, **CREDS) == 0
    cache = tmp_path / "cache" / "data.enc.json"
    box = json.loads(cache.read_text())
    store = crypto_box.decrypt_json(box, PASS)
    assert store["cleanV"] == puls_sync.CLEAN_VERSION and garmin_scores_in(store) == []
    # so sah der Speicher früher aus
    del store["cleanV"]
    store["profile"].update({"vo2max": 52, "lthr": 168})
    for key in ("2026-11-05", "2026-11-09"):
        day = store["days"][key]
        day["sleep"].update({"score": 82, "bb": 55, "need": 480, "needActual": 505})
        day["hrv"].update({"status": "BALANCED", "low": 44.0, "high": 58.0})
        day["stats"].update({"bbHigh": 90, "bbLow": 20})
        day.setdefault("stressDay", {})["bb"] = [[600, 80]]
        for act in day.get("acts") or []:
            act.update({"load": 121, "te": 3.4})
    store["days"]["2026-11-05"]["acts"] = [{"id": 5, "start": "18:00", "dur": 3600, "avgHr": 140, "load": 99, "ate": 1.0}]
    before = copy.deepcopy(store["days"]["2026-11-05"])
    cache.write_text(json.dumps(crypto_box.encrypt_json(store, PASS, salt=crypto_box.box_salt(box))))
    capsys.readouterr()
    assert run(tmp_path, mod, now=NOW + dt.timedelta(hours=1)) == 0
    st = read_store(tmp_path)
    assert garmin_scores_in(st) == [] and st["cleanV"] == puls_sync.CLEAN_VERSION
    old = st["days"]["2026-11-05"]  # nicht neu geholt: nur die Bewertungen sind weg
    assert "need" not in old["sleep"] and "needActual" not in old["sleep"]
    assert old["sleep"]["dur"] == before["sleep"]["dur"] and old["hrv"]["avg"] == before["hrv"]["avg"]
    assert old["stats"]["steps"] == before["stats"]["steps"] and old["stressDay"]["stress"] == before["stressDay"]["stress"]
    assert st["profile"] == {"sex": "male", "birthYear": 1992, "weight": 82.4, "height": 183}
    out = capsys.readouterr().out
    assert "Garmin-Bewertungen aus 2 Tag(en) entfernt" in out
    assert not re.search(r"\d{4}-\d{2}-\d{2}", out)
    assert run(tmp_path, mod, now=NOW + dt.timedelta(hours=2)) == 0
    assert "Garmin-Bewertungen" not in capsys.readouterr().out  # nur einmal


# --- P21: Feindaten der Nacht, Uhr-Sync, Inventur, gestaffelter Neuabruf -------------------------------------
#
# Form wie in garminconnect (typed.py): get_sleep_data → dailySleepDTO (mit lowest/highestRespirationValue) plus die
# rohen Listen; get_hrv_data → hrvSummary + hrvReadings (list[dict]); get_stats → u. a. sedentarySeconds.

def hr_at(m):
    """Schlafpuls: fällt bis Minute 170 nach dem Einschlafen auf das Tief und steigt danach langsam."""
    return 47 + abs(m - 170) / 10


def night_payload(day: dt.date):
    raw = sleep_payload(day)
    prev = day - dt.timedelta(days=1)
    start = ms(prev.year, prev.month, prev.day, 23, 12)
    end = ms(day.year, day.month, day.day, 6, 58)
    minutes = (end - start) // 60_000  # 466
    raw["sleepHeartRate"] = [{"value": round(hr_at(m), 1), "startGMT": start + m * 60_000} for m in range(0, minutes, 2)]
    raw["restlessMomentsCount"] = 31
    raw["dailySleepDTO"].update({"lowestRespirationValue": 11.0, "highestRespirationValue": 18.5})
    spo2 = []
    for m in range(minutes):
        v = 95
        if m in (100, 101, 200, 201, 300, 301):  # drei kurze Abfälle auf 91 (≥ 3 unter der Basis)
            v = 91
        if m in (400, 401, 402):  # ein Abfall unter 90
            v = 87
        t = dt.datetime.fromtimestamp((start + m * 60_000) / 1000, dt.timezone.utc)
        spo2.append({"epochTimestamp": t.strftime("%Y-%m-%dT%H:%M:%S.0"), "epochDuration": 60, "spo2Reading": v, "readingConfidence": 10})
    raw["wellnessEpochSPO2DataDTOList"] = spo2
    return raw


def hrv_payload(day: dt.date):
    prev = day - dt.timedelta(days=1)
    readings = []
    for k in range(0, 466, 5):
        t = dt.datetime(prev.year, prev.month, prev.day, 23, 12, tzinfo=TZ) + dt.timedelta(minutes=k)
        # Tiefschlaf laut sleep_payload: 23:40–00:30 → dort HRV 70, sonst 40
        deep = dt.datetime(prev.year, prev.month, prev.day, 23, 40, tzinfo=TZ) <= t < dt.datetime(day.year, day.month, day.day, 0, 30, tzinfo=TZ)
        readings.append({"hrvValue": 70 if deep else 40, "readingTimeGMT": t.astimezone(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.0"),
                         "readingTimeLocal": t.strftime("%Y-%m-%dT%H:%M:%S.0")})
    return {"hrvSummary": {"lastNightAvg": 50, "weeklyAvg": 52, "status": "BALANCED"}, "hrvReadings": readings}


NIGHT_KEYS = ("hrLo", "hrLoAt", "hrAvg", "hrvDeep", "restless", "spo2Lo", "spo2Min90", "odi", "respLo", "respHi")


def test_night_details_from_garmin_shape():
    day = dt.date(2026, 11, 8)
    s = gd.normalize_sleep(night_payload(day), day, TZ, keep_levels=True, hrv=hrv_payload(day))
    values = [hr_at(m) for m in range(0, 466, 2)]
    assert s["hrLo"] == 47
    assert s["hrLoAt"] == round((34 + 0.5) * 5 / 466, 2) == 0.37  # Tief im Abschnitt 170–175 Min.
    assert s["hrAvg"] == round(sum(values) / len(values))
    assert s["hrvDeep"] == 70  # Median der HRV in den Tiefschlaf-Phasen
    assert s["restless"] == 31 and s["respLo"] == 11.0 and s["respHi"] == 18.5
    assert s["spo2Lo"] == 87 and s["spo2Min90"] == 3
    assert s["odi"] == round(4 / (466 / 60), 1)  # 4 Abfälle in 7,8 Std. Messung
    # Kurven: 5-Min.-Werte ab Einschlafen, nur mit keep_levels
    assert len(s["hrC"]) == 93 and s["hrC"][34] == 47 and s["hrC"][0] == round((hr_at(0) + hr_at(2) + hr_at(4)) / 3)
    assert len(s["hrvC"]) == 94 and s["hrvC"][10] == 70 and s["hrvC"][0] == 40
    # Ohne keep_levels: Zusammenfassung ja, Kurven nein
    short = gd.normalize_sleep(night_payload(day), day, TZ, keep_levels=False, hrv=hrv_payload(day))
    assert all(k in short for k in NIGHT_KEYS) and "hrC" not in short and "hrvC" not in short


def test_night_details_accept_ms_or_text_times_and_skip_junk():
    day = dt.date(2026, 11, 8)
    raw = night_payload(day)
    # Puls mit Text-Zeiten, einzelne kaputte Einträge, unplausible Werte
    raw["sleepHeartRate"] = [{"value": x["value"], "startGMT": dt.datetime.fromtimestamp(x["startGMT"] / 1000, dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.0")} for x in raw["sleepHeartRate"]]
    raw["sleepHeartRate"] += ["kaputt", {"value": None, "startGMT": 1}, {"value": 300, "startGMT": raw["dailySleepDTO"]["sleepStartTimestampGMT"]}, {"value": "60"}]
    s = gd.normalize_sleep(raw, day, TZ, keep_levels=False, hrv={"hrvReadings": "kaputt"})
    assert s["hrLo"] == 47 and s["hrLoAt"] == 0.37 and "hrvDeep" not in s


def test_answer_without_the_arrays_runs_without_error():
    day = dt.date(2026, 11, 8)
    plain = gd.normalize_sleep(sleep_payload(day), day, TZ, keep_levels=True, hrv={"hrvSummary": {"lastNightAvg": 50}})
    assert plain["dur"] == 26100 and not any(k in plain for k in (*NIGHT_KEYS, "hrC", "hrvC"))
    for junk in (None, "kaputt", [], {"hrvReadings": None}, {"hrvReadings": [None, 1, {"hrvValue": "x"}]}):
        assert gd.normalize_sleep(sleep_payload(day), day, TZ, keep_levels=True, hrv=junk)["dur"] == 26100
    weird = sleep_payload(day)
    weird.update({"sleepHeartRate": "kaputt", "wellnessEpochSPO2DataDTOList": [{"spo2Reading": 95}], "restlessMomentsCount": None})
    weird["dailySleepDTO"]["restlessMomentsCount"] = 12  # Fallback in der Zusammenfassung
    s = gd.normalize_sleep(weird, day, TZ, keep_levels=True, hrv=None)
    assert s["restless"] == 12 and "spo2Lo" not in s and "hrLo" not in s
    # Ohne Schlafzeiten keine Kurven, aber auch kein Fehler
    no_times = night_payload(day)
    del no_times["dailySleepDTO"]["sleepStartTimestampGMT"]
    s = gd.normalize_sleep(no_times, day, TZ, keep_levels=True, hrv=hrv_payload(day))
    assert s["respLo"] == 11.0 and "hrLo" not in s and "hrC" not in s
    # Zu wenige SpO₂-Werte (keine Pulsoximetrie im Schlaf): keine SpO₂-Werte
    few = night_payload(day)
    few["wellnessEpochSPO2DataDTOList"] = few["wellnessEpochSPO2DataDTOList"][:20]
    assert "spo2Lo" not in gd.normalize_sleep(few, day, TZ, keep_levels=False)
    # Atemspanne aus den Epochen, wenn die Zusammenfassung sie nicht hat
    resp = sleep_payload(day)
    start = resp["dailySleepDTO"]["sleepStartTimestampGMT"]
    resp["wellnessEpochRespirationDataDTOList"] = [{"startTimeGMT": start + k * 120_000, "respirationValue": 12 + (k % 5)} for k in range(200)]
    s = gd.normalize_sleep(resp, day, TZ, keep_levels=False)
    assert s["respLo"] == 12.0 and s["respHi"] == 16.0


def test_lasting_night_summary_is_small_and_curves_only_14_days():
    day = dt.date(2026, 11, 8)
    s = gd.normalize_sleep(night_payload(day), day, TZ, keep_levels=True, hrv=hrv_payload(day))
    summary = {k: s[k] for k in NIGHT_KEYS}
    size = len(json.dumps(summary, separators=(",", ":")))
    assert size <= 150, size
    stats = gd.normalize_stats({"sedentarySeconds": 41_000, "lowestSpo2": 88, "abnormalHeartRateAlertsCount": 2})
    extra = {k: stats[k] for k in ("sit", "spo2Lo", "hrAlerts")}
    assert len(json.dumps(extra, separators=(",", ":"))) <= 40
    # Kurven bleiben nur 14 Tage (wie die Schlafphasen)
    today = dt.date(2026, 11, 30)
    store = {"days": {"2026-11-08": {"sleep": dict(s)}, "2026-11-29": {"sleep": dict(s)}}}
    puls_sync.prune(store, today)
    old = store["days"]["2026-11-08"]["sleep"]
    assert not {"hrC", "hrvC", "levels"} & set(old) and all(k in old for k in NIGHT_KEYS)
    assert {"hrC", "hrvC", "levels"} <= set(store["days"]["2026-11-29"]["sleep"])


def test_stats_sitting_lowest_spo2_alerts_and_watch_sync():
    s = gd.normalize_stats({"totalSteps": 9000, "sedentarySeconds": 34_560, "lowestSpo2": 89, "abnormalHeartRateAlertsCount": 0,
                            "lastSyncTimestampGMT": "2026-11-09T05:12:34.0"})
    assert s == {"steps": 9000, "sit": 576, "spo2Lo": 89}  # keine Alarme: Feld fehlt
    assert gd.normalize_stats({"abnormalHeartRateAlertsCount": 2, "sedentarySeconds": -5, "lowestSpo2": 12}) == {"hrAlerts": 2}
    assert gd.watch_sync({"lastSyncTimestampGMT": "2026-11-09T05:12:34.0"}) == "2026-11-09T05:12:34Z"
    assert gd.watch_sync({"lastSyncTimestampGMT": ms(2026, 11, 9, 6, 12)}) == "2026-11-09T05:12:00Z"
    for bad in (None, {}, {"lastSyncTimestampGMT": "gestern"}, {"lastSyncTimestampGMT": 1234}, "kaputt"):
        assert gd.watch_sync(bad) is None


def test_schema_has_only_structure_no_values():
    day = dt.date(2026, 11, 8)
    sch = gd.schema_of(night_payload(day), 4)
    assert sch["sleepHeartRate"]["len"] == 233 and sch["sleepHeartRate"]["item"] == {"value": "float", "startGMT": "int"}
    assert sch["dailySleepDTO"]["lowestRespirationValue"] == "float" and sch["restlessMomentsCount"] == "int"
    assert sch["wellnessEpochSPO2DataDTOList"]["item"]["spo2Reading"] == "int"
    text = json.dumps(sch)
    assert "95" not in text and "47" not in text and "2026" not in text  # keine Messwerte, keine Daten
    filtered = gd.schema_of(night_payload(day), 3, gd.GARMIN_RATING_KEY)
    assert garmin_scores_in(filtered) == [] and "sleepHeartRate" in filtered


def rich_module(**kw):
    """Garmin-Attrappe mit Feindaten der Nacht und den neuen Tageswerten; zählt die Abfragen je Methode."""
    mod, calls = fake_module(**kw)
    count: dict[str, list[str]] = {}
    base_sleep, base_hrv, base_stats = mod.Garmin.get_sleep_data, mod.Garmin.get_hrv_data, mod.Garmin.get_stats

    def sleep(self, d):
        count.setdefault("get_sleep_data", []).append(d)
        return night_payload(dt.date.fromisoformat(d)) if base_sleep(self, d) else {}

    def hrv(self, d):
        count.setdefault("get_hrv_data", []).append(d)
        return hrv_payload(dt.date.fromisoformat(d)) if base_hrv(self, d) else {}

    def stats(self, d):
        count.setdefault("get_stats", []).append(d)
        out = base_stats(self, d)
        out.update({"sedentarySeconds": 36_000, "lowestSpo2": 88, "lastSyncTimestampGMT": f"{d}T05:12:00.0"})
        return out

    mod.Garmin.get_sleep_data, mod.Garmin.get_hrv_data, mod.Garmin.get_stats = sleep, hrv, stats
    return mod, calls, count


def test_sync_stores_night_details_watch_sync_and_inventory(tmp_path):
    mod, _, _ = rich_module()
    assert run(tmp_path, mod, **CREDS) == 0
    store = read_store(tmp_path)
    today = store["days"]["2026-11-09"]
    assert today["sleep"]["hrLo"] == 47 and today["sleep"]["hrvDeep"] == 70 and len(today["sleep"]["hrC"]) == 93
    assert today["stats"]["sit"] == 600 and today["stats"]["spo2Lo"] == 88
    assert store["watchSync"] == "2026-11-09T05:12:00Z"  # die neueste Synchronisierung gewinnt
    inv = store["inventory"]
    assert inv["sleep"]["sleepHeartRate"]["len"] == 233 and inv["hrv"]["hrvReadings"]["len"] == 94 and "sedentarySeconds" in inv["stats"]
    assert garmin_scores_in(store) == []  # weder in den Tagen noch in der Inventur
    assert store["daysV"] == puls_sync.DAYS_VERSION  # alles schon im neuen Format geholt


def test_old_nights_are_fetched_again_60_per_run_only_sleep_and_hrv(tmp_path, capsys):
    plain, _ = fake_module()
    assert run(tmp_path, plain, BACKFILL_DAYS="130", **CREDS) == 0
    cache = tmp_path / "cache" / "data.enc.json"
    box = json.loads(cache.read_text())
    store = crypto_box.decrypt_json(box, PASS)
    assert "hrLo" not in store["days"]["2026-11-01"]["sleep"]
    del store["daysV"]  # so sieht ein Speicher von vor P21 aus
    cache.write_text(json.dumps(crypto_box.encrypt_json(store, PASS, salt=crypto_box.box_salt(box))))

    mod, _, count = rich_module()
    capsys.readouterr()
    assert run(tmp_path, mod, now=NOW + dt.timedelta(hours=1)) == 0
    st = read_store(tmp_path)
    normal = {(NOW.date() - dt.timedelta(days=k)).isoformat() for k in range(3)}
    refetched = [d for d in count["get_sleep_data"] if d not in normal]
    assert len(refetched) == puls_sync.REFETCH_CHUNK == 60 and refetched == sorted(refetched, reverse=True)
    assert sorted(d for d in count["get_hrv_data"] if d not in normal) == sorted(refetched)
    assert set(count["get_stats"]) == normal  # nur Schlaf und HRV werden neu geholt
    assert st["refetch"] == refetched[-1] and "daysV" not in st
    assert st["days"][refetched[0]]["sleep"]["hrLo"] == 47 and "hrLo" not in st["days"]["2026-08-01"]["sleep"]
    assert "hrC" not in st["days"][refetched[-1]]["sleep"]  # Kurven nur für die letzten 14 Tage
    assert st["days"]["2026-11-05"]["sleep"]["hrC"]  # … dort aber schon
    out = capsys.readouterr().out
    assert "Nächte im neuen Format: 60 neu geholt" in out and not re.search(r"\d{4}-\d{2}-\d{2}", out)

    # 429 mitten im zweiten Lauf: was geholt ist, bleibt; der nächste Lauf macht dort weiter
    stop = refetched[-1]
    seen: list[str] = []
    base = mod.Garmin.get_sleep_data

    def braking(self, d):
        if d < stop and d not in normal:
            seen.append(d)
            if len(seen) > 10:
                raise TooMany("429")
        return base(self, d)

    mod.Garmin.get_sleep_data = braking
    assert run(tmp_path, mod, now=NOW + dt.timedelta(hours=2)) == 0
    st = read_store(tmp_path)
    assert st["status"]["sync"] == "ok" and st["refetch"] == seen[9] and "daysV" not in st
    assert st["days"][seen[9]]["sleep"]["hrLo"] == 47 and "hrLo" not in st["days"][seen[10]]["sleep"]
    mod.Garmin.get_sleep_data = base
    for k in range(3, 6):
        assert run(tmp_path, mod, now=NOW + dt.timedelta(hours=k)) == 0
    st = read_store(tmp_path)
    assert st["daysV"] == puls_sync.DAYS_VERSION and "refetch" not in st
    assert all("hrLo" in v["sleep"] for v in st["days"].values() if v.get("sleep"))


def test_refetch_stops_when_garmin_does_not_answer():
    store = {"days": {f"2026-10-{d:02d}": {"sleep": {"dur": 26000}} for d in range(1, 31)}}
    calls = []

    def fetch(name, *args):
        calls.append(name)
        return puls_sync.FAILED

    assert puls_sync.refetch_nights(fetch, store, dt.date(2026, 11, 9), TZ, set()) == 0
    assert len(calls) == 2 * puls_sync.REFETCH_MISSES and "refetch" not in store and "daysV" not in store
    # Leerer Speicher: gleich fertig
    empty = {"days": {}}
    assert puls_sync.refetch_nights(fetch, empty, dt.date(2026, 11, 9), TZ, set()) == 0 and empty["daysV"] == puls_sync.DAYS_VERSION


def test_diagnosis_contains_the_field_inventory(capsys):
    from cryptography.hazmat.primitives.asymmetric.x25519 import X25519PrivateKey

    key = X25519PrivateKey.generate()
    pub = crypto_box.import_public(key)

    def fetch(name, *args):
        day = dt.date.fromisoformat(args[0]) if args and _is_date(args[0]) else dt.date(2026, 11, 9)
        if name == "get_sleep_data":
            return night_payload(day)
        if name == "get_hrv_data":
            return hrv_payload(day)
        if name == "get_stats":
            return {"totalSteps": 9000, "sedentarySeconds": 1, "lastSyncTimestampGMT": "2026-11-09T05:12:00.0"}
        return []

    puls_sync.log_diagnosis(fetch, {"days": {}}, dt.date(2026, 11, 9), pub)
    out = capsys.readouterr().out
    assert "sleepHeartRate" not in out  # auch die Feldnamen nur verschlüsselt
    data = crypto_box.open_import(json.loads(out.split("Diagnose (verschlüsselt): ", 1)[1].strip()), key)
    sch = data["schema"]
    assert sch["heute"]["sleep"]["sleepHeartRate"]["len"] == 233 and sch["gestern"]["hrv"]["hrvReadings"]["item"]["hrvValue"] == "int"
    assert sch["heute"]["stats"] == {"totalSteps": "int", "sedentarySeconds": "int", "lastSyncTimestampGMT": "str"}


def _is_date(x):
    return isinstance(x, str) and bool(re.fullmatch(r"\d{4}-\d{2}-\d{2}", x))


def test_odi_counts_dips_after_a_lasting_lower_level():
    # 30 Min. bei 96 %, dann dauerhaft 92 % (Lage gewechselt) mit zwei kurzen Abfällen auf 88 %
    pts = [(k * 60_000.0, 96.0) for k in range(30)]
    for k in range(30, 150):
        v = 88.0 if k in (80, 81, 120, 121) else 92.0
        pts.append((k * 60_000.0, v))
    # erster Abfall (96 → 92) zählt, danach gilt 92 als Basis – beide Abfälle auf 88 zählen auch
    assert gd._odi(pts) == 3
    # kurzer Abfall mit Erholung: genau einer
    assert gd._odi([(k * 60_000.0, 91.0 if k in (20, 21) else 95.0) for k in range(60)]) == 1


def test_refetch_skips_nights_already_in_the_new_format():
    days = {f"2026-10-{d:02d}": {"sleep": {"dur": 26000}} for d in range(1, 11)}
    days["2026-10-05"]["sleep"]["restless"] = 20  # z. B. schon von einem Verlauf-Lauf im neuen Format geholt
    days["2026-10-06"]["sleep"]["hrLo"] = 48
    days["2026-10-07"] = {"stats": {"steps": 100}}  # ohne Schlaf: nichts zu holen
    store = {"days": days}
    keys = [d.isoformat() for d in puls_sync.refetch_batch(store, {"2026-10-10"})]
    assert keys == ["2026-10-09", "2026-10-08", "2026-10-04", "2026-10-03", "2026-10-02", "2026-10-01"]


def test_inventory_skips_garmin_sleep_need_and_alerts_only_positive():
    day = dt.date(2026, 11, 8)
    inv = gd.schema_of(night_payload(day), 3, gd.GARMIN_RATING_KEY)
    assert "sleepNeed" not in inv["dailySleepDTO"] and "sleepScores" not in inv["dailySleepDTO"]
    assert "sleepTimeSeconds" in inv["dailySleepDTO"] and "lowestRespirationValue" in inv["dailySleepDTO"]
    # Puls-Alarme nur als positive Anzahl
    assert gd.normalize_stats({"abnormalHeartRateAlertsCount": -1, "totalSteps": 10}) == {"steps": 10}


def test_app_state_stores_week_goals_and_pauses(tmp_path):
    """P23: Wochenziele und Pausen (Krankheitsmodus, Urlaub) aus dem Block – für Push und Widget, ohne Unsinn."""
    mod, _ = fake_module()
    goals = {"train": 4, "sleepH": 7.5, "sleepHWe": 8.25, "steps": 9000, "stepsWe": None, "z2": 150, "kraft": 0,
             "bed": True, "alc": 1, "caf": "ja", "tpl": "fit", "boese": 1, "train2": 3}
    pauses = [
        {"s": "2026-11-05", "k": "krank", "u": "2026-11-18", "f": ["2026-11-07", "2026-11-06", "2026-11-06", "2026-11-01"], "inf": 1, "x": 1},
        {"s": "2026-10-01", "k": "urlaub", "u": "2026-10-07", "e": "2026-10-07"},
        {"s": "gestern", "k": "krank"},
        {"s": "2026-11-01", "k": "party"},
        {"s": "2026-11-02", "k": "krank", "inf": True},
    ]
    block = app_block(set=({"settings": SETTINGS, "prefs": {}, "goals": goals, "pauses": pauses}, "1111222233334444"))
    assert run(tmp_path, mod, inputs={"illness": block}, event="workflow_dispatch", **CREDS) == 0
    st = read_store(tmp_path)
    assert st["goals"] == {"train": 4, "sleepH": 7.5, "sleepHWe": 8.25, "steps": 9000, "z2": 150, "kraft": 0, "alc": 1, "bed": True, "tpl": "fit"}
    assert st["pauses"] == [
        {"s": "2026-10-01", "k": "urlaub", "u": "2026-10-07", "e": "2026-10-07"},
        {"s": "2026-11-02", "k": "krank"},
        {"s": "2026-11-05", "k": "krank", "u": "2026-11-18", "inf": 1, "f": ["2026-11-06", "2026-11-07"]},
    ]
    assert st["status"]["ack"]["settingsHash"] == "1111222233334444"
    # Ohne Ziele und Pausen im nächsten Block: entfernt (Modus beendet, Ziele zurückgesetzt)
    block2 = app_block(set=({"settings": SETTINGS, "prefs": {}}, "5555666677778888"))
    assert run(tmp_path, mod, inputs={"illness": block2}, event="workflow_dispatch", now=NOW + dt.timedelta(hours=1)) == 0
    st = read_store(tmp_path)
    assert "goals" not in st and "pauses" not in st
    assert puls_sync.clean_pauses("kaputt") == [] and puls_sync.clean_goals(None) == {}
    # Unsinn in „f“ darf den ganzen Zustand nicht kippen (sonst fielen auch Einstellungen weg)
    assert puls_sync.clean_pauses([{"s": "2026-11-05", "k": "krank", "f": 5}, {"s": "2026-11-06", "k": "urlaub", "f": "2026-11-07"}]) == [
        {"s": "2026-11-05", "k": "krank"},
        {"s": "2026-11-06", "k": "urlaub"},
    ]
