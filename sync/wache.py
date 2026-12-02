"""Morgenwache: wartet, bis die neue Nacht bei Garmin angekommen ist.

Läuft in GitHub Actions (``.github/workflows/wache.yml``), wenn ein Abruf morgens noch keine Nacht
gefunden hat. Fragt alle paar Minuten nur die Schlafdaten von heute ab (eine kleine Anfrage) und
meldet ``found=true``, sobald sie da sind – dann startet der Workflow den normalen Abruf, der die
Daten veröffentlicht und die Morgen-Benachrichtigung schickt.

Meldet sich nur mit gespeicherten Tokens an (nie mit Passwort), damit Garmin keine Codes verschickt.
Garmin erneuert die Tokens unterwegs – am Ende legt die Wache sie in ihren eigenen Zwischenspeicher
(``--tokens``), den der Workflow sichert. Abruf und Wache nehmen dann jeweils den neuesten Stand.
Bremst Garmin (HTTP 429), pausiert die Wache länger (15, 30, dann 60 Min.). Lehnt Garmin die
Anmeldung ab, hört sie auf – weiteres Fragen würde nur das Konto gefährden.
Ins Log kommen keine Gesundheitswerte.
"""

from __future__ import annotations

import argparse
import datetime as dt
import os
import sys
import time
from pathlib import Path
from typing import Any, Callable
from zoneinfo import ZoneInfo

sys.path.insert(0, str(Path(__file__).resolve().parent))

from crypto_box import CryptoError, check_passphrase  # noqa: E402
from garmin_auth import AuthProblem, connect, error_class, http_status, is_outage, save_tokens  # noqa: E402
from garmin_data import normalize_sleep  # noqa: E402

START_MIN = 4 * 60  # ab 04:00 Uhr
END_MIN = 12 * 60 + 30  # bis 12:30 Uhr
INTERVAL_S = 180
BUDGET_S = 5 * 3600 + 40 * 60  # GitHub beendet Jobs nach 6 Std. – vorher an eine neue Wache übergeben
BRAKE_PAUSES_S = (15 * 60, 30 * 60, 60 * 60)  # Garmin bremst (429): immer länger warten

END_MESSAGES = {
    "found": "Wache fertig – der Abruf startet.",
    "window": "Wache abgebrochen – Morgen-Fenster vorbei.",
    "budget": "Wache abgebrochen – eine neue Wache übernimmt.",
    "auth": "Wache beendet – Garmin hat die Anmeldung abgelehnt. Der nächste normale Abruf prüft die Anmeldung.",
}


def log(msg: str) -> None:
    print(msg, flush=True)


def in_window(now: dt.datetime) -> bool:
    m = now.hour * 60 + now.minute
    return START_MIN <= m < END_MIN


def night_ready(raw: Any, day: dt.date, tz: ZoneInfo) -> bool:
    """Ist die Nacht, die heute endet, vollständig bei Garmin?"""
    return normalize_sleep(raw, day, tz, keep_levels=False) is not None


def watch(
    check: Callable[[], bool],
    now: Callable[[], dt.datetime],
    sleep: Callable[[float], None],
    elapsed: Callable[[], float],
    interval: float = INTERVAL_S,
    budget: float = BUDGET_S,
    too_many: type[BaseException] | tuple[type[BaseException], ...] = (),
    auth_error: type[BaseException] | tuple[type[BaseException], ...] = (),
) -> str:
    """Prüft im Abstand ``interval``, bis die Nacht da ist.

    Ergebnis: ``found`` (Nacht da), ``window`` (Morgen-Fenster vorbei), ``budget``
    (Laufzeit fast aufgebraucht – eine neue Wache soll übernehmen) oder ``auth``
    (Garmin lehnt die Anmeldung ab – aufhören).

    Bremst Garmin (``too_many`` oder HTTP 429), wartet die Wache 15, 30, dann 60 Min.

    Ins Log kommt nur das Ende („fertig“/„abgebrochen“), keine einzelnen Prüfungen: deren Anzahl
    und Uhrzeit würden im öffentlichen Log verraten, wann du aufgewacht bist.
    """
    problems: set[str] = set()
    braked = 0  # wie oft Garmin nacheinander gebremst hat
    while True:
        if not in_window(now()):
            result = "window"
            break
        if elapsed() > budget:
            result = "budget"
            break
        pause = interval
        try:
            if check():
                result = "found"
                break
            braked = 0
        except Exception as e:  # Netzwerk, Garmin kurz weg: einfach weiter warten
            code = http_status(e)
            if (isinstance(e, auth_error) or code == 401) and not is_outage(e):
                result = "auth"  # weiter fragen würde nur das Konto gefährden
                break
            problems.add(type(e).__name__)
            if isinstance(e, too_many) or code == 429:
                pause = BRAKE_PAUSES_S[min(braked, len(BRAKE_PAUSES_S) - 1)]
                braked += 1
                # nicht über die Laufzeit hinaus schlafen (GitHub würde den Job hart beenden)
                pause = min(pause, max(interval, budget - elapsed()))
            else:
                braked = 0
        sleep(pause)
    if problems:
        log(f"Garmin hat zwischendurch nicht geantwortet ({', '.join(sorted(problems))}).")
    log(END_MESSAGES[result])
    return result


def set_output(key: str, value: str) -> None:
    path = os.environ.get("GITHUB_OUTPUT")
    if path:
        with open(path, "a", encoding="utf-8") as f:
            f.write(f"{key}={value}\n")


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--cache", default=".puls-cache")
    parser.add_argument("--tokens", default=None, help="Eigener Ordner für die Garmin-Tokens (wird gesichert)")
    args = parser.parse_args(argv)
    tokens_dir = Path(args.tokens) if args.tokens else None

    set_output("found", "false")
    set_output("again", "false")
    tz = ZoneInfo(os.environ.get("PULS_TIMEZONE") or "Europe/Berlin")
    clock = lambda: dt.datetime.now(tz)  # noqa: E731
    if not in_window(clock()):
        log("Außerhalb des Morgen-Fensters (04:00–12:30) – nichts zu tun.")
        return 0
    try:
        passphrase = check_passphrase(os.environ.get("DATA_PASSPHRASE"))
    except CryptoError as e:
        log(f"FEHLER: {e}")
        return 0

    import garminconnect  # erst hier, damit die Tests ohne Netzwerk laufen

    try:
        api = connect(
            garminconnect.Garmin,
            cache_dir=Path(args.cache),
            passphrase=passphrase,
            email=None,  # nur Tokens – kein Passwort-Login aus der Wache
            password=None,
            secret_tokens=os.environ.get("GARMIN_TOKENS") or None,
            mfa_code=None,
            errors=garminconnect,
            allow_login=False,
            token_dirs=[tokens_dir] if tokens_dir else (),
            log=log,
        )
    except AuthProblem as e:
        log(f"Wache: keine Anmeldung möglich ({e}). Der nächste normale Abruf prüft die Anmeldung.")
        return 0

    def check() -> bool:
        today = clock().date()
        return night_ready(api.get_sleep_data(today.isoformat()), today, tz)

    t0 = time.monotonic()
    try:
        result = watch(
            check,
            clock,
            time.sleep,
            lambda: time.monotonic() - t0,
            too_many=error_class(garminconnect, "GarminConnectTooManyRequestsError"),
            auth_error=error_class(garminconnect, "GarminConnectAuthenticationError"),
        )
    finally:
        # Unterwegs erneuerte Tokens sichern – sonst meldet sich der Abruf mit einem verbrauchten Stand an
        if tokens_dir:
            try:
                save_tokens(api, tokens_dir, passphrase)
            except Exception as e:  # noqa: BLE001 – darf die Wache nie stören
                log(f"Wache: Tokens nicht gesichert ({type(e).__name__}).")
    set_output("found", "true" if result == "found" else "false")
    set_output("again", "true" if result == "budget" else "false")
    return 0


if __name__ == "__main__":
    sys.exit(main())
