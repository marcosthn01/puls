"""Anmeldung bei Garmin – auch mit Bestätigungscode (MFA) komplett aus der Cloud.

Ablauf:
1. Gespeicherte Tokens aus dem Zwischenspeicher (verschlüsselt) → kein Login nötig.
2. Optional: Tokens aus dem Secret GARMIN_TOKENS.
3. Login mit GARMIN_EMAIL + GARMIN_PASSWORD – nur, wenn du es ausdrücklich willst
   (Eingabe ``source=login`` oder allererster Lauf). Verlangt Garmin einen Code, wird der halbe
   Login verschlüsselt gemerkt. Du startest den Workflow dann noch einmal mit dem Code (in der App
   oder auf GitHub) und er wird fertig.

Schutz vor einer Kontosperre bei Garmin:
- Wartet ein halber Login (jünger als 30 Min.) auf den Code, gibt es keinen neuen Passwort-Login.
- Nach einem abgelehnten Passwort-Login pausiert Puls weitere Versuche 6 Std. (``LOGIN_BLOCK_H``).
- Ist Garmin nur nicht erreichbar (Netz, Serverfehler), gilt die Anmeldung nicht als abgelaufen
  (``GarminUnavailable``) – dann kein Passwort-Login und keine Sperrzeit.

Garmin erneuert die Tokens regelmäßig (der Erneuerungs-Token wechselt dabei). Deshalb werden sie
am Ende jedes Laufs wieder gespeichert (``save_tokens``). Abruf und Morgenwache legen ihre Tokens in
getrennten Zwischenspeichern ab; angemeldet wird mit dem neuesten Stand (``token_dirs``).
"""

from __future__ import annotations

import json
import os
import time
from pathlib import Path
from typing import Any, Callable, Iterable

from crypto_box import CryptoError, decrypt_json, encrypt_json

TOKEN_FILE = "garmin_tokens.enc.json"
PENDING_FILE = "garmin_mfa_pending.enc.json"
MFA_FLAG = "garmin_needs_mfa"
PENDING_MAX_AGE_S = 30 * 60
LOGIN_BLOCK_H = 6  # so lange nach einem abgelehnten Passwort-Login keinen neuen versuchen


class AuthProblem(Exception):
    """Anmeldung nicht möglich – die Nachricht erklärt, was zu tun ist.

    ``block``: Garmin hat einen Passwort-Login abgelehnt → Sperrzeit setzen.
    """

    def __init__(self, message: str, *, block: bool = False):
        super().__init__(message)
        self.block = block


class MfaRequired(AuthProblem):
    pass


class GarminUnavailable(AuthProblem):
    """Garmin ist gerade nicht erreichbar oder bremst – die gespeicherte Anmeldung wurde nicht abgelehnt."""


class _NeverRaised(Exception):
    """Platzhalter, falls die Garmin-Bibliothek eine Fehlerklasse umbenennt."""


def error_class(errors: Any, name: str) -> type[BaseException]:
    """Fehlerklasse aus ``garminconnect`` holen – fehlt sie, eine, die nie geworfen wird."""
    cls = getattr(errors, name, None)
    return cls if isinstance(cls, type) and issubclass(cls, BaseException) else _NeverRaised


def http_status(e: BaseException) -> int | None:
    """HTTP-Status einer Garmin-Fehlermeldung, falls die Bibliothek ihn mitgibt (``response.status_code``)."""
    code = getattr(getattr(e, "response", None), "status_code", None)
    return code if isinstance(code, int) else None


def is_outage(e: BaseException) -> bool:
    """Nur ein Ausfall (Netz, Zeitüberschreitung, Serverfehler 5xx) und keine abgelehnte Anmeldung?

    garminconnect verpackt solche Fehler oft als Anmeldefehler, daher wird die Kette der Ursachen
    (``raise … from``) durchgesehen. Ein HTTP-Status unter 500 irgendwo heißt: Garmin hat geantwortet
    und abgelehnt. Im Zweifel: kein Ausfall (dann gilt wie bisher die Anmeldung als ungültig).
    """
    outage = False
    cur: BaseException | None = e
    for _ in range(8):  # Kette begrenzen (Ursachen können sich im Kreis verweisen)
        if cur is None:
            break
        code = http_status(cur)
        if code is not None:
            if code < 500:
                return False
            outage = True
        elif isinstance(cur, OSError):  # auch requests.ConnectionError/Timeout
            outage = True
        cur = cur.__cause__ or cur.__context__
    return outage


def _read_enc(path: Path, passphrase: str) -> Any:
    if not path.exists():
        return None
    try:
        return decrypt_json(json.loads(path.read_text()), passphrase)
    except (CryptoError, ValueError):
        return None


def write_atomic(path: Path, text: str) -> None:
    """Erst in eine Hilfsdatei schreiben, dann umbenennen – bricht der Lauf ab, bleibt die alte Datei ganz."""
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(f"{path.name}.tmp-{os.getpid()}")
    try:
        tmp.write_text(text)
        os.replace(tmp, path)
    finally:
        tmp.unlink(missing_ok=True)


def _write_enc(path: Path, obj: Any, passphrase: str) -> None:
    # Klein: ungepackt (v1) – so bleibt die Anmeldung auch mit älterem Code lesbar
    write_atomic(path, json.dumps(encrypt_json(obj, passphrase, iterations=200_000, compress=False)))


def save_tokens(api: Any, cache_dir: Path, passphrase: str) -> None:
    try:
        tokens = api.client.dumps()
    except Exception:
        return
    _write_enc(cache_dir / TOKEN_FILE, {"tokens": tokens, "saved": int(time.time())}, passphrase)


def cached_tokens(dirs: Iterable[tuple[str, Path]], passphrase: str) -> list[tuple[str, Any]]:
    """Gespeicherte Tokens aus mehreren Ordnern (Abruf, Morgenwache) – der neueste Stand zuerst."""
    found = []
    for label, folder in dirs:
        data = _read_enc(Path(folder) / TOKEN_FILE, passphrase)
        if isinstance(data, dict) and data.get("tokens"):
            try:
                saved = float(data.get("saved") or 0)
            except (TypeError, ValueError):
                saved = 0.0
            found.append((saved, label, data["tokens"]))
    found.sort(key=lambda x: -x[0])  # stabil: bei gleicher Zeit bleibt die Reihenfolge
    return [(label, tokens) for _, label, tokens in found]


def connect(
    garmin_cls: Callable[..., Any],
    *,
    cache_dir: Path,
    passphrase: str,
    email: str | None,
    password: str | None,
    secret_tokens: str | None,
    mfa_code: str | None,
    errors: Any,
    allow_login: bool = False,
    login_blocked: bool = False,
    token_dirs: Iterable[Path] = (),
    log: Callable[[str], None] = print,
) -> Any:
    """Gibt eine angemeldete Garmin-Instanz zurück oder wirft ``AuthProblem``.

    ``errors`` ist das Modul ``garminconnect`` (für die Fehlerklassen), damit die Tests
    eine Attrappe einsetzen können. ``allow_login``: Passwort-Login erlaubt (ausdrücklich
    gewünscht). ``login_blocked``: Sperrzeit nach einem abgelehnten Login läuft noch.
    ``token_dirs``: weitere Ordner mit gespeicherten Tokens (z. B. von der Morgenwache).
    """
    too_many = error_class(errors, "GarminConnectTooManyRequestsError")
    pending_path = cache_dir / PENDING_FILE
    flag_path = cache_dir / MFA_FLAG

    # 1) Login mit Code abschließen
    if mfa_code:
        pending = _read_enc(pending_path, passphrase)
        if not pending:
            raise AuthProblem(
                "Es wartet kein Garmin-Login auf einen Code. Melde dich neu an (GitHub → Actions → "
                "Run workflow, im Feld „source“: login) – Garmin schickt dir dann einen neuen."
            )
        if time.time() - pending.get("ts", 0) > PENDING_MAX_AGE_S:
            pending_path.unlink(missing_ok=True)
            raise AuthProblem(
                "Der Garmin-Code ist abgelaufen (älter als 30 Min.). Melde dich neu an "
                "(GitHub → Actions → Run workflow, im Feld „source“: login) – Garmin schickt dann einen neuen Code."
            )
        api = garmin_cls(email, password, return_on_mfa=True)
        try:
            api.resume_login(pending["state"], mfa_code.strip())
        except too_many:
            raise AuthProblem(
                f"Garmin blockt gerade zu viele Login-Versuche. Puls pausiert neue Logins {LOGIN_BLOCK_H} Std.",
                block=True,
            )
        except Exception as e:
            raise AuthProblem(f"Der Garmin-Code wurde nicht akzeptiert ({type(e).__name__}).") from e
        pending_path.unlink(missing_ok=True)
        flag_path.unlink(missing_ok=True)
        save_tokens(api, cache_dir, passphrase)
        log("Garmin: Anmeldung mit Code erfolgreich.")
        return api

    # 2) Gespeicherte Tokens
    folders = [("Zwischenspeicher", cache_dir)] + [("Zwischenspeicher der Wache", Path(d)) for d in token_dirs]
    sources = cached_tokens(folders, passphrase) + [("Secret GARMIN_TOKENS", secret_tokens)]
    outages = 0
    for label, tokens in sources:
        if not tokens:
            continue
        api = garmin_cls(return_on_mfa=True)
        try:
            api.login(tokenstore=tokens)
            save_tokens(api, cache_dir, passphrase)
            log(f"Garmin: angemeldet über {label}.")
            return api
        except too_many:
            raise GarminUnavailable("Garmin bremst gerade (zu viele Anfragen). Der nächste Lauf versucht es wieder.")
        except Exception as e:
            if is_outage(e):  # Garmin nicht erreichbar – die Tokens können noch gültig sein
                outages += 1
                log(f"Garmin: nicht erreichbar ({type(e).__name__}).")
            else:
                log(f"Garmin: {label} nicht mehr gültig ({type(e).__name__}).")
    unreachable = outages > 0  # ein Ausfall reicht: die zweite Quelle (Secret) ist oft nur veraltet

    # 3) Login mit E-Mail und Passwort
    # Wartet noch ein halber Login auf den Code: kein neuer Login (der schickt nur einen neuen Code)
    pending = _read_enc(pending_path, passphrase)
    if pending and time.time() - pending.get("ts", 0) <= PENDING_MAX_AGE_S:
        raise MfaRequired(
            "Garmin wartet noch auf deinen Bestätigungscode (gilt 30 Min.). Gib ihn in der App ein "
            "oder starte den Sync mit dem Code – ein neuer Login würde nur einen neuen Code auslösen."
        )
    if unreachable and not allow_login:
        # Kein Grund für einen neuen Login: Garmin war nur nicht erreichbar
        raise GarminUnavailable(
            "Garmin ist gerade nicht erreichbar. Die gespeicherte Anmeldung bleibt – der nächste Lauf versucht es wieder."
        )
    if not email or not password:
        raise AuthProblem(
            "Keine gültige Garmin-Anmeldung. Lege die Secrets GARMIN_EMAIL und GARMIN_PASSWORD an."
        )
    if login_blocked:
        raise AuthProblem(
            f"Garmin-Login pausiert: Nach einem abgelehnten Login wartet Puls {LOGIN_BLOCK_H} Std., "
            "damit Garmin dein Konto nicht sperrt. Danach klappt „Neu anmelden“ wieder."
        )
    if not allow_login:
        why = "Garmin verlangt einen Bestätigungscode." if flag_path.exists() else "Die Garmin-Anmeldung ist abgelaufen."
        raise AuthProblem(
            f"{why} Melde dich neu an: GitHub → Actions → Puls Sync → Run workflow, "
            "im Feld „source“: login. (Automatische Läufe melden sich nie mit Passwort an.)"
        )

    api = garmin_cls(email, password, return_on_mfa=True)
    try:
        status, state = api.login()
    except too_many:
        raise AuthProblem(
            f"Garmin blockt gerade zu viele Login-Versuche. Puls pausiert neue Logins {LOGIN_BLOCK_H} Std.",
            block=True,
        )
    except Exception as e:
        if is_outage(e):  # Netz oder Serverfehler: kein abgelehnter Login, daher keine Sperrzeit
            raise GarminUnavailable(
                f"Garmin ist gerade nicht erreichbar ({type(e).__name__}). Versuch die Anmeldung später noch einmal."
            ) from e
        raise AuthProblem(
            f"Garmin-Login fehlgeschlagen ({type(e).__name__}). Stimmen E-Mail und Passwort? "
            f"Puls versucht es frühestens in {LOGIN_BLOCK_H} Std. wieder.",
            block=True,
        ) from e

    if status == "needs_mfa":
        _write_enc(pending_path, {"state": state, "ts": int(time.time())}, passphrase)
        flag_path.parent.mkdir(parents=True, exist_ok=True)
        flag_path.write_text("1")
        raise MfaRequired(
            "Garmin hat dir gerade einen Bestätigungscode geschickt (E-Mail oder App). "
            "Starte den Sync innerhalb von 30 Minuten erneut und gib dabei den Code ein."
        )

    flag_path.unlink(missing_ok=True)
    save_tokens(api, cache_dir, passphrase)
    log("Garmin: Anmeldung mit E-Mail und Passwort erfolgreich.")
    return api
