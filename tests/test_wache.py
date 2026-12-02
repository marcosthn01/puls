"""Tests für die Morgenwache (wartet morgens auf die neue Nacht bei Garmin)."""

from __future__ import annotations

import datetime as dt
import sys
import types
from pathlib import Path
from zoneinfo import ZoneInfo

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "sync"))

import wache  # noqa: E402

TZ = ZoneInfo("Europe/Berlin")
DAY = dt.date(2026, 11, 10)


class Clock:
    """Uhr zum Vorspulen: ``sleep`` rückt die Zeit weiter statt zu warten."""

    def __init__(self, hour: int, minute: int = 0):
        self.t = dt.datetime(2026, 11, 10, hour, minute, tzinfo=TZ)
        self.slept = 0.0

    def now(self):
        return self.t

    def sleep(self, s):
        self.slept += s
        self.t += dt.timedelta(seconds=s)

    def elapsed(self):
        return self.slept


def sleep_raw(minutes: int | None):
    return {"dailySleepDTO": {"sleepTimeSeconds": None if minutes is None else minutes * 60}}


def test_fenster():
    assert not wache.in_window(dt.datetime(2026, 11, 10, 3, 59, tzinfo=TZ))
    assert wache.in_window(dt.datetime(2026, 11, 10, 4, 0, tzinfo=TZ))
    assert wache.in_window(dt.datetime(2026, 11, 10, 12, 29, tzinfo=TZ))
    assert not wache.in_window(dt.datetime(2026, 11, 10, 12, 30, tzinfo=TZ))


def test_nacht_erkannt():
    assert not wache.night_ready(None, DAY, TZ)
    assert not wache.night_ready(sleep_raw(None), DAY, TZ)
    assert not wache.night_ready(sleep_raw(20), DAY, TZ)  # kurzer Nickerchen-Schnipsel zählt nicht
    assert wache.night_ready(sleep_raw(7 * 60), DAY, TZ)


def test_findet_die_nacht_nach_einigen_pruefungen():
    clock = Clock(6, 30)
    answers = iter([False, False, True])
    result = wache.watch(lambda: next(answers), clock.now, clock.sleep, clock.elapsed, interval=180)
    assert result == "found"
    assert clock.slept == 360  # zweimal gewartet, beim dritten Mal da


def test_garmin_fehler_bricht_nicht_ab():
    clock = Clock(7)
    calls = {"n": 0}

    def check():
        calls["n"] += 1
        if calls["n"] == 1:
            raise ConnectionError("weg")
        return True

    assert wache.watch(check, clock.now, clock.sleep, clock.elapsed) == "found"


def test_endet_mit_dem_fenster():
    clock = Clock(12, 20)
    assert wache.watch(lambda: False, clock.now, clock.sleep, clock.elapsed, interval=180) == "window"
    assert clock.now().hour == 12 and clock.now().minute >= 30


def test_uebergabe_vor_dem_zeitlimit():
    clock = Clock(4)
    result = wache.watch(lambda: False, clock.now, clock.sleep, clock.elapsed, interval=180, budget=3600)
    assert result == "budget"
    assert 3600 <= clock.slept <= 3600 + 180


def test_ohne_fenster_nichts_zu_tun(monkeypatch, tmp_path, capsys):
    out = tmp_path / "out.txt"
    monkeypatch.setenv("GITHUB_OUTPUT", str(out))

    class Late(dt.datetime):
        @classmethod
        def now(cls, tz=None):
            return dt.datetime(2026, 11, 10, 15, 0, tzinfo=tz)

    monkeypatch.setattr(wache.dt, "datetime", Late)
    assert wache.main(["--cache", str(tmp_path)]) == 0
    assert "found=false" in out.read_text() and "again=false" in out.read_text()
    assert "nichts zu tun" in capsys.readouterr().out


def test_log_nur_fertig_oder_abgebrochen(capsys):
    # Keine einzelnen Prüfungen im öffentlichen Log: Anzahl und Uhrzeit würden die Aufwachzeit verraten
    clock = Clock(6, 30)
    answers = iter([False, False, True])
    assert wache.watch(lambda: next(answers), clock.now, clock.sleep, clock.elapsed, interval=180) == "found"
    out = capsys.readouterr().out
    assert out.splitlines() == ["Wache fertig – der Abruf startet."]
    assert "Prüfung" not in out and not any(ch.isdigit() for ch in out)

    clock = Clock(12, 20)
    assert wache.watch(lambda: False, clock.now, clock.sleep, clock.elapsed, interval=180) == "window"
    assert capsys.readouterr().out.splitlines() == ["Wache abgebrochen – Morgen-Fenster vorbei."]

    clock = Clock(4)
    assert wache.watch(lambda: False, clock.now, clock.sleep, clock.elapsed, interval=180, budget=600) == "budget"
    assert capsys.readouterr().out.splitlines() == ["Wache abgebrochen – eine neue Wache übernimmt."]


def test_garmin_fehler_nur_einmal_am_ende_ohne_nummer(capsys):
    clock = Clock(7)
    calls = {"n": 0}

    def check():
        calls["n"] += 1
        if calls["n"] <= 3:
            raise ConnectionError("weg")
        return True

    assert wache.watch(check, clock.now, clock.sleep, clock.elapsed) == "found"
    lines = capsys.readouterr().out.splitlines()
    assert lines == ["Garmin hat zwischendurch nicht geantwortet (ConnectionError).", "Wache fertig – der Abruf startet."]


class TooMany(Exception):
    pass


class AuthErr(Exception):
    pass


class HttpErr(Exception):
    """Wie GarminConnectConnectionError: HTTP-Status steckt in ``response``."""

    def __init__(self, code):
        super().__init__(code)
        self.response = types.SimpleNamespace(status_code=code)


def scripted(*answers):
    """check(), das der Reihe nach antwortet oder die angegebene Ausnahme wirft."""
    it = iter(answers)

    def check():
        a = next(it)
        if isinstance(a, BaseException):
            raise a
        return a

    return check


def recording(clock):
    slept = []

    def sleep(s):
        slept.append(s)
        clock.sleep(s)

    return slept, sleep


def test_garmin_bremst_pausen_15_30_60():
    clock = Clock(4)
    slept, sleep = recording(clock)
    check = scripted(TooMany(), TooMany(), TooMany(), TooMany(), True)
    assert wache.watch(check, clock.now, sleep, clock.elapsed, too_many=TooMany, auth_error=AuthErr) == "found"
    assert slept == [15 * 60, 30 * 60, 60 * 60, 60 * 60]


def test_nach_einer_antwort_wieder_normal():
    clock = Clock(6)
    slept, sleep = recording(clock)
    check = scripted(TooMany(), False, HttpErr(429), True)  # 429 auch ohne eigene Fehlerklasse erkannt
    assert wache.watch(check, clock.now, sleep, clock.elapsed, interval=180, too_many=TooMany) == "found"
    assert slept == [15 * 60, 180, 15 * 60]


def test_pause_nicht_ueber_die_laufzeit_hinaus():
    clock = Clock(4)
    slept, sleep = recording(clock)
    check = scripted(*[TooMany()] * 5)
    assert wache.watch(check, clock.now, sleep, clock.elapsed, interval=180, budget=1000, too_many=TooMany) == "budget"
    assert slept == [900, 180]


def test_anmeldung_abgelehnt_beendet_die_wache(capsys):
    for err in (AuthErr("401"), HttpErr(401)):
        clock = Clock(7)
        slept, sleep = recording(clock)
        assert wache.watch(scripted(ConnectionError("weg"), err), clock.now, sleep, clock.elapsed, auth_error=AuthErr) == "auth"
        assert slept == [wache.INTERVAL_S]
        lines = capsys.readouterr().out.splitlines()
        assert lines == ["Garmin hat zwischendurch nicht geantwortet (ConnectionError).", wache.END_MESSAGES["auth"]]
        assert not any(ch.isdigit() for ch in lines[-1])


def test_netzfehler_als_anmeldefehler_verpackt_beendet_die_wache_nicht():
    # garminconnect verpackt Netzfehler manchmal als Anmeldefehler – das ist kein Grund aufzuhören
    try:
        try:
            raise ConnectionError("weg")
        except ConnectionError as e:
            raise AuthErr("Failed to retrieve social profile") from e
    except AuthErr as e:
        wrapped = e
    clock = Clock(5)
    slept, sleep = recording(clock)
    assert wache.watch(scripted(wrapped, True), clock.now, sleep, clock.elapsed, auth_error=AuthErr) == "found"
    assert slept == [wache.INTERVAL_S]


def test_erneuerte_tokens_landen_im_eigenen_zwischenspeicher(monkeypatch, tmp_path, capsys):
    # Garmin wechselt beim Erneuern den Erneuerungs-Token – die Wache muss den neuen Stand sichern,
    # sonst meldet sich der nächste Abruf mit einem verbrauchten Token an.
    import json

    import garmin_auth

    pw = "ein-langes-test-passwort"
    cache, tokens = tmp_path / "cache", tmp_path / "tokens"
    garmin_auth._write_enc(cache / garmin_auth.TOKEN_FILE, {"tokens": json.dumps({"t": "alt"}), "saved": 1}, pw)

    class Client:
        def __init__(self):
            self.t = None

        def dumps(self):
            return json.dumps({"t": self.t})

    class Garmin:
        def __init__(self, *a, **k):
            self.client = Client()

        def login(self, tokenstore=None):
            self.client.t = "alt"

        def get_sleep_data(self, day):
            self.client.t = "neu"  # unterwegs erneuert
            return {"dailySleepDTO": {"sleepTimeSeconds": 7 * 3600}}

    monkeypatch.setitem(sys.modules, "garminconnect", types.SimpleNamespace(Garmin=Garmin))

    class Morning(dt.datetime):
        @classmethod
        def now(cls, tz=None):
            return dt.datetime(2026, 11, 10, 6, 30, tzinfo=tz)

    monkeypatch.setattr(wache.dt, "datetime", Morning)
    monkeypatch.setattr(wache, "normalize_sleep", lambda raw, day, tz, keep_levels: raw)
    monkeypatch.setenv("DATA_PASSPHRASE", pw)
    monkeypatch.setenv("GITHUB_OUTPUT", str(tmp_path / "out.txt"))
    assert wache.main(["--cache", str(cache), "--tokens", str(tokens)]) == 0
    assert "found=true" in (tmp_path / "out.txt").read_text()
    saved = garmin_auth._read_enc(tokens / garmin_auth.TOKEN_FILE, pw)
    assert json.loads(saved["tokens"]) == {"t": "neu"}
    assert "neu" not in capsys.readouterr().out
