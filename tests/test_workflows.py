"""Datenschutz-Regeln für die GitHub-Workflows und ihre Logs.

Bei einem öffentlichen Repo kann jeder die Logs lesen. Darum:
- Kein Schritt installiert Pakete (npm, pip …), während Secrets in seiner Umgebung stehen:
  Install-Skripte und fremder Paketcode sollen das Daten-Passwort nie sehen.
- Kein Schritt druckt Secrets oder Ableitungen davon (z. B. einen Hash) ins Log.
- web-push kommt fest gepinnt aus sync/package-lock.json (npm ci --ignore-scripts).
- Die Skripte loggen keine Nachrichten-Arten, Prüfnummern, Daten, Zonen oder Sportarten.
"""

from __future__ import annotations

import json
import re
from pathlib import Path

import yaml

ROOT = Path(__file__).resolve().parents[1]
WORKFLOW_DIR = ROOT / ".github" / "workflows"
WORKFLOWS = sorted(WORKFLOW_DIR.glob("*.yml")) + sorted(WORKFLOW_DIR.glob("*.yaml"))

SECRET_RE = re.compile(r"\$\{\{\s*(?:secrets\.|github\.token)")
INSTALL_RE = re.compile(
    r"\b(?:npm|pnpm|yarn)\s+(?:install|ci|i|add)\b|\bnpx\b|\bpip3?\s+install\b|-m\s+pip\s+install\b"
    r"|\bpipx\b|\buv\s+(?:pip|add|sync)\b|\bpoetry\s+install\b|\bgem\s+install\b|\bapt(?:-get)?\s+install\b"
)
# Befehle, die etwas ins Log schreiben oder ein Secret umrechnen
LEAK_RE = re.compile(
    r"\b(?:echo|printf|sha\d*sum|md5sum|openssl|base64|xxd|od|hexdump|tee|cut)\b"
    r"|GITHUB_STEP_SUMMARY|::(?:notice|warning|error|debug)|\bprint\(|console\.log"
)
XTRACE_RE = re.compile(r"\bset\s+-[a-z]*x|\bset\s+-o\s+xtrace|\bbash\s+-[a-z]*x")


def load(path: Path) -> dict:
    return yaml.safe_load(path.read_text(encoding="utf-8"))


def steps(wf: dict):
    """(Job, Schritt, Umgebung inkl. Workflow- und Job-Ebene) für jeden Schritt."""
    for job_id, job in (wf.get("jobs") or {}).items():
        for step in job.get("steps") or []:
            env = {**(wf.get("env") or {}), **(job.get("env") or {}), **(step.get("env") or {})}
            yield job_id, step, env


def problems(wf: dict) -> list[str]:
    found = []
    for job_id, step, env in steps(wf):
        name = f"{job_id}/{step.get('name') or step.get('uses') or step.get('run', '')[:40]}"
        run = str(step.get("run") or "")
        secret_vars = [k for k, v in env.items() if SECRET_RE.search(str(v))]
        if SECRET_RE.search(run):
            found.append(f"{name}: Secret direkt im Skript")
        if not secret_vars:
            continue
        if INSTALL_RE.search(run):
            found.append(f"{name}: installiert Pakete mit Secrets in der Umgebung ({', '.join(secret_vars)})")
        if XTRACE_RE.search(run) or XTRACE_RE.search(str(step.get("shell") or "")):
            found.append(f"{name}: Befehls-Mitschnitt (set -x) mit Secrets")
        for line in run.splitlines():
            if any(re.search(rf"\b{re.escape(k)}\b", line) for k in secret_vars) and LEAK_RE.search(line):
                found.append(f"{name}: schreibt ein Secret oder eine Ableitung davon ins Log: {line.strip()}")
    return found


def test_alle_workflows_sind_gueltiges_yaml():
    assert WORKFLOWS, "keine Workflows gefunden"
    for path in WORKFLOWS:
        wf = load(path)
        assert isinstance(wf, dict) and wf.get("jobs"), path.name
        assert "on" in wf or True in wf, path.name  # YAML 1.1 liest „on“ als True


def test_pruefung_erkennt_bekannte_fehler():
    # So sah der frühere Passwort-Prüf-Workflow aus: Hash des Passworts gegen eine öffentliche Eingabe
    leak = yaml.safe_load(
        """
jobs:
  check:
    steps:
      - env:
          DATA_PASSPHRASE: ${{ secrets.DATA_PASSPHRASE }}
          WANT: ${{ inputs.fingerprint }}
        run: |
          got=$(printf '%s' "$DATA_PASSPHRASE" | sha256sum | cut -c1-16)
          if [ "$got" = "$WANT" ]; then echo "stimmt"; fi
"""
    )
    assert any("Ableitung" in p for p in problems(leak))
    install = yaml.safe_load(
        """
jobs:
  sync:
    env:
      DATA_PASSPHRASE: ${{ secrets.DATA_PASSPHRASE }}
    steps:
      - run: |
          npm install --no-save web-push@3.6.7
          node sync/notify.mjs send .puls-cache
"""
    )
    assert any("installiert" in p for p in problems(install))
    inline = yaml.safe_load("jobs: {a: {steps: [{run: 'echo ${{ secrets.X }}'}]}}")
    assert any("direkt" in p for p in problems(inline))
    ok = yaml.safe_load(
        """
jobs:
  sync:
    steps:
      - run: npm ci --ignore-scripts
      - env:
          DATA_PASSPHRASE: ${{ secrets.DATA_PASSPHRASE }}
        run: node sync/notify.mjs send .puls-cache
"""
    )
    assert problems(ok) == []


def test_keine_installation_mit_secrets_und_keine_secret_ableitungen_im_log():
    for path in WORKFLOWS:
        assert problems(load(path)) == [], path.name


def test_kein_workflow_prueft_passwort_per_fingerabdruck():
    assert not (WORKFLOW_DIR / "passwort.yml").exists()
    for path in WORKFLOWS:
        assert "sha256sum" not in path.read_text(encoding="utf-8"), path.name


def test_npm_nur_gepinnt_und_ohne_install_skripte():
    for path in WORKFLOWS:
        wf = load(path)
        for job_id, job in wf["jobs"].items():
            job_steps = job.get("steps") or []
            runs = [str(s.get("run") or "") for s in job_steps]
            uses_npm = any(re.search(r"\bnpm\s+(?:install|ci|i)\b", r) for r in runs)
            for r in runs:
                for line in r.splitlines():
                    if re.search(r"\bnpm\s+ci\b", line):
                        assert "--ignore-scripts" in line, f"{path.name}/{job_id}: {line}"
                    m = re.search(r"\bnpm\s+(?:install|i)\b(.*)", line)
                    if m:
                        assert "--ignore-scripts" in line, f"{path.name}/{job_id}: {line}"
                        pkgs = [a for a in m.group(1).split() if not a.startswith("-")]
                        assert pkgs, f"{path.name}/{job_id}: npm install ohne feste Pakete"
                        for p in pkgs:
                            assert re.fullmatch(r"(?:@[\w.-]+/)?[\w.-]+@\d+\.\d+\.\d+", p), f"{path.name}/{job_id}: {p} nicht gepinnt"
            if uses_npm and path.name == "sync.yml":
                nodes = [s for s in job_steps if str(s.get("uses", "")).startswith("actions/setup-node@")]
                assert nodes, f"{job_id}: Node ohne actions/setup-node"
                version = str((nodes[0].get("with") or {}).get("node-version", ""))
                assert re.fullmatch(r"\d+(?:\.\d+){0,2}", version), f"{job_id}: Node-Version nicht fest ({version!r})"


def test_web_push_kommt_aus_dem_lockfile():
    wf = load(WORKFLOW_DIR / "sync.yml")
    send = [s for _, s, _ in steps(wf) if "notify.mjs send" in str(s.get("run") or "")]
    assert len(send) == 1 and "npm" not in send[0]["run"]
    ci = [s for _, s, _ in steps(wf) if re.search(r"\bnpm\s+ci\b", str(s.get("run") or ""))]
    assert ci and all(s.get("working-directory") == "sync" and not s.get("env") for s in ci)
    # Installation vor dem Versand, im selben Job
    sync_steps = wf["jobs"]["sync"]["steps"]
    sync_ci = next(s for s in sync_steps if s in ci)
    assert sync_steps.index(sync_ci) < sync_steps.index(send[0])
    # Wie früher (npm im Versand-Schritt): ein npm-Ausfall darf Abruf und Veröffentlichen nicht stoppen
    node = next(s for s in sync_steps if str(s.get("uses", "")).startswith("actions/setup-node@"))
    assert sync_ci.get("continue-on-error") is True and node.get("continue-on-error") is True

    pkg = json.loads((ROOT / "sync" / "package.json").read_text())
    lock = json.loads((ROOT / "sync" / "package-lock.json").read_text())
    assert pkg["dependencies"] == {"web-push": "3.6.7"}
    for name, version in pkg["dependencies"].items():
        assert re.fullmatch(r"\d+\.\d+\.\d+", version), f"{name} nicht fest gepinnt"
    assert lock["lockfileVersion"] >= 2
    assert lock["packages"][""]["dependencies"] == pkg["dependencies"]
    assert lock["packages"]["node_modules/web-push"]["version"] == "3.6.7"
    for key, entry in lock["packages"].items():
        if not key:
            continue
        assert re.fullmatch(r"\d+\.\d+\.\d+", entry["version"]), key
        assert entry["resolved"].startswith("https://registry.npmjs.org/"), key
        assert entry["integrity"].startswith("sha512-"), key


def test_artefakte_nur_einen_tag():
    for path in WORKFLOWS:
        for _, step, _ in steps(load(path)):
            uses = str(step.get("uses") or "")
            if uses.startswith(("actions/upload-pages-artifact@", "actions/upload-artifact@")):
                assert (step.get("with") or {}).get("retention-days") == 1, f"{path.name}: {uses}"


# --- Log-Hygiene der Skripte (das Log ist öffentlich) ---

PY_LOG = re.compile(r"\b(?:log|print)\(")
JS_LOG = re.compile(r"\b(?:log|console\.log)\(")
# Eingesetzte Werte, die nicht ins Log gehören: Datum, Prüfnummer, Zone, Art, Sportart, Grund
PY_BAD = re.compile(r"isoformat|\bdate\b|\bday\b|days\[|first|next|older|zone|kind|typeKey|sport|^n$", re.I)
JS_BAD = re.compile(r"kind|reason|date|zone|planKind|illness|types|^summary$|^w$|^s$", re.I)


def placeholders(line: str, js: bool) -> list[str]:
    return re.findall(r"\$\{([^{}]*)\}" if js else r"\{([^{}]*)\}", line)


def test_sync_skripte_loggen_keine_daten_arten_oder_zonen():
    for path in sorted((ROOT / "sync").glob("*.py")):
        for no, line in enumerate(path.read_text(encoding="utf-8").splitlines(), 1):
            if PY_LOG.search(line) and not line.lstrip().startswith(("def ", "#")):
                bad = [x for x in placeholders(line, js=False) if PY_BAD.search(x.strip())]
                assert not bad, f"{path.name}:{no}: {line.strip()}"
                assert "Prüfung" not in line, f"{path.name}:{no}: {line.strip()}"
    for path in (ROOT / "sync" / "notify.mjs", ROOT / "tests" / "live_check.mjs"):
        for no, line in enumerate(path.read_text(encoding="utf-8").splitlines(), 1):
            if JS_LOG.search(line) and not line.lstrip().startswith("//"):
                bad = [x for x in placeholders(line, js=True) if JS_BAD.search(x.strip())]
                assert not bad, f"{path.name}:{no}: {line.strip()}"
                assert not re.search(r"JSON\.stringify\((?:summary|w)\b|SUMMARY:", line), f"{path.name}:{no}: {line.strip()}"


def test_pruefung_der_logzeilen_erkennt_alte_fehler():
    alt_py = [
        'log(f"Nacht ist da (Prüfung {n}).")',
        'log(f"Hole {len(days)} Tag(e): {days[0]} bis {days[-1]}.")',
        "log(f\"Verlauf vollständig: deine Daten reichen zurück bis {h.get('first') or '–'}.\")",
    ]
    for line in alt_py:
        assert "Prüfung" in line or any(PY_BAD.search(x.strip()) for x in placeholders(line, js=False)), line
    alt_js = [
        "log(`Benachrichtigung gesendet: ${msg.kind}.`);",
        "log(`Geplanter Lauf: ${decision.sync ? 'a' : 'b'} (${decision.reason}).`);",
        "console.log(`Widget: lesbar, Stand ${w.date}.`);",
    ]
    for line in alt_js:
        assert any(JS_BAD.search(x.strip()) for x in placeholders(line, js=True)), line


def test_sync_wartet_auf_tests_und_veroeffentlicht_nur_gespeicherte_daten():
    job = load(WORKFLOW_DIR / "sync.yml")["jobs"]["sync"]
    assert set(job["needs"]) == {"plan", "tests"}
    cond = job["if"]
    assert "!cancelled()" in cond and "needs.tests.result != 'failure'" in cond
    assert "needs.plan.outputs.sync == 'true'" in cond  # geplante Läufe weiter nur mit Anlass
    publish = "steps.sync.outputs.publish == 'true'"
    named = {str(s.get("name") or s.get("uses")): s for s in job["steps"]}
    upload = next(s for k, s in named.items() if k.startswith("actions/upload-pages-artifact@"))
    for step in (named["Seite bauen"], upload, named["Veröffentlichen"]):
        assert publish in str(step.get("if")), step
    # Die weiteren Veröffentlichungs-Versuche hängen am ersten (übersprungen = kein Versuch)
    assert "steps.deploy1.outcome == 'failure'" in str(named["Veröffentlichen (2. Versuch)"].get("if"))


def test_app_erkennt_veroeffentlichung_am_laufende():
    """Die App (ghPublished in app/app.js) liest am Lauf-Ende die Schritte „Veröffentlichen…“ im Job „sync“."""
    job = load(WORKFLOW_DIR / "sync.yml")["jobs"]["sync"]
    names = [str(s.get("name") or "") for s in job["steps"]]
    deploys = [n for n in names if n.startswith("Veröffentlichen")]
    assert deploys and all("deploy-pages" in str(s.get("uses")) for s in job["steps"] if str(s.get("name") or "").startswith("Veröffentlichen"))
    app = (ROOT / "app" / "app.js").read_text(encoding="utf-8")
    body = app[app.index("async function ghPublished"):]
    body = body[: body.index("\n}\n")]
    assert "j.name === 'sync'" in body and "/^Veröffentlichen/" in body


def test_wache_sichert_die_erneuerte_anmeldung_vor_dem_abruf():
    """Garmin wechselt beim Erneuern den Token: die Wache sichert ihn, bevor sie den Abruf startet."""
    steps_ = load(WORKFLOW_DIR / "wache.yml")["jobs"]["wache"]["steps"]
    named = {str(s.get("name")): s for s in steps_}
    save = named["Garmin-Anmeldung sichern"]
    assert str(save["uses"]).startswith("actions/cache/save@") and "always()" in save["if"]
    assert save["with"]["path"] == ".puls-tokens" and save["with"]["key"].startswith("garmin-tokens-")
    order = [str(s.get("name")) for s in steps_]
    assert order.index("Auf die Nacht warten") < order.index("Garmin-Anmeldung sichern") < order.index("Abruf starten")
    assert order.index("Garmin-Anmeldung sichern") < order.index("An neue Wache übergeben")
    assert "--tokens .puls-tokens" in named["Auf die Nacht warten"]["run"]
    # Die Daten selbst sichert die Wache nie (ein alter Stand würde neuere Läufe überschreiben)
    for s in steps_:
        if str(s.get("uses", "")).startswith("actions/cache/save@"):
            assert s["with"]["path"] != ".puls-cache" and not s["with"]["key"].startswith("puls-")
    # Der Abruf liest den Token-Speicher der Wache mit
    sync_steps = load(WORKFLOW_DIR / "sync.yml")["jobs"]["sync"]["steps"]
    names = [str(s.get("name")) for s in sync_steps]
    restore = sync_steps[names.index("Garmin-Anmeldung der Wache laden")]
    assert restore["with"]["path"] == ".puls-tokens" and restore["with"]["restore-keys"] == "garmin-tokens-"
    assert names.index("Garmin-Anmeldung der Wache laden") < names.index("Garmin-Daten holen")
    assert "--tokens .puls-tokens" in sync_steps[names.index("Garmin-Daten holen")]["run"]


def test_dispatch_eingaben_bleiben_bei_hoechstens_zehn():
    """GitHub erlaubte lange nur 10 Eingaben – der Zustand der App fährt deshalb im Feld „illness“ mit."""
    wf = load(WORKFLOW_DIR / "sync.yml")
    on = wf.get("on") or wf.get(True)
    assert len(on["workflow_dispatch"]["inputs"]) <= 10


def test_geplanter_lauf_startet_morgens_die_wache_statt_eines_abrufs():
    """P07: Der Planer entscheidet ab 04:00 (wie die Wache) – fehlt die Nacht, startet er die Morgenwache."""
    wf = load(WORKFLOW_DIR / "sync.yml")
    on = wf.get("on") or wf.get(True)
    plan = wf["jobs"]["plan"]
    # Zeitplan und Kurzbefehl (source=plan) gehen durch den Planer, die App nicht
    assert "github.event_name == 'schedule'" in plan["if"] and "inputs.source == 'plan'" in plan["if"]
    cond = wf["jobs"]["sync"]["if"]
    assert "inputs.source != 'plan'" in cond and "needs.plan.outputs.sync == 'true'" in cond
    named = {str(s.get("name")): s for s in plan["steps"]}
    start = named["Morgenwache starten"]
    assert start["if"] == "steps.plan.outputs.watch == 'true'" and start.get("continue-on-error") is True
    assert "gh workflow run wache.yml" in start["run"] and "gh run list" in start["run"]  # keine zweite Wache
    order = [str(s.get("name")) for s in plan["steps"]]
    assert order.index("Planen") < order.index("Morgenwache starten")
    # Der Zeitplan deckt 04:08 Ortszeit im Winter (03:08 UTC) und im Sommer (02:08 UTC) ab
    crons = [c["cron"] for c in on["schedule"]]
    hours = set()
    for c in crons:
        minute, hour = c.split()[:2]
        assert not re.fullmatch(r"0+", minute), f"volle Stunde: {c}"
        for part in hour.split(","):
            a, _, b = part.partition("-")
            hours.update(range(int(a), int(b or a) + 1))
    assert {2, 3} <= hours
    # tagsüber und abends lückenlos (Nachholen braucht Läufe in jedem Fenster)
    assert set(range(10, 24)) <= hours
    # source bleibt das Feld für App, Wache, Verlauf und Kurzbefehl – keine neue Eingabe
    assert "plan" in on["workflow_dispatch"]["inputs"]["source"]["description"]
