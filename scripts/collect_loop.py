#!/usr/bin/env python3
"""Continuous 3-minute CFR Toscana collector loop for GitHub Actions."""

from __future__ import annotations

import datetime as dt
import json
import os
import shutil
import subprocess
import sys
import time

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
if SCRIPT_DIR not in sys.path:
    sys.path.insert(0, SCRIPT_DIR)

from fetch_cfr import fetch_cfr_data  # noqa: E402

TMP_JSON = "/tmp/live-cfr.json"
TMP_BRANCH_DIR = "/tmp/cfr-data-branch"


def run_cmd(args: list[str], cwd: str | None = None) -> None:
    res = subprocess.run(args, cwd=cwd, capture_output=True, text=True)
    if res.returncode != 0:
        err = (res.stderr or res.stdout or "").strip()
        raise RuntimeError(f"{' '.join(args[:3])} failed ({res.returncode}): {err}")


def publish_to_data_branch(json_path: str, repo: str, token: str) -> None:
    if os.path.exists(TMP_BRANCH_DIR):
        shutil.rmtree(TMP_BRANCH_DIR)
    os.makedirs(TMP_BRANCH_DIR, exist_ok=True)
    shutil.copyfile(json_path, os.path.join(TMP_BRANCH_DIR, "live-cfr.json"))

    remote_url = f"https://x-access-token:{token}@github.com/{repo}.git"
    commit_msg = f"Aggiornamento CFR {dt.datetime.now(dt.timezone.utc).strftime('%Y-%m-%d %H:%M UTC')}"

    run_cmd(["git", "init", "-b", "data"], cwd=TMP_BRANCH_DIR)
    run_cmd(["git", "config", "user.name", "github-actions[bot]"], cwd=TMP_BRANCH_DIR)
    run_cmd(["git", "config", "user.email", "41898282+github-actions[bot]@users.noreply.github.com"], cwd=TMP_BRANCH_DIR)
    run_cmd(["git", "add", "live-cfr.json"], cwd=TMP_BRANCH_DIR)
    run_cmd(["git", "commit", "-m", commit_msg], cwd=TMP_BRANCH_DIR)
    run_cmd(["git", "remote", "add", "origin", remote_url], cwd=TMP_BRANCH_DIR)
    run_cmd(["git", "push", "--force", "origin", "data"], cwd=TMP_BRANCH_DIR)


def write_output(key: str, value: str) -> None:
    gh_out = os.environ.get("GITHUB_OUTPUT", "")
    if gh_out:
        with open(gh_out, "a", encoding="utf-8") as f:
            f.write(f"{key}={value}\n")


def main() -> int:
    loop_seconds = int(os.environ.get("LOOP_SECONDS", "1500"))
    interval_seconds = int(os.environ.get("INTERVAL_SECONDS", "180"))
    token = os.environ.get("GH_TOKEN") or os.environ.get("GITHUB_TOKEN") or ""
    repo = os.environ.get("GITHUB_REPOSITORY", "")

    if not token or not repo:
        print("ERROR: GH_TOKEN and GITHUB_REPOSITORY must be set.", file=sys.stderr)
        return 1

    start_ts = time.monotonic()
    cycle = 0
    ok_cycles = 0

    while True:
        cycle += 1
        cycle_start = time.monotonic()
        print(f"[loop] Ciclo #{cycle} avviato (elapsed={cycle_start - start_ts:.0f}s / {loop_seconds}s)", flush=True)
        try:
            payload = fetch_cfr_data(include_series=True)
            hydro_n = len(payload.get("hydro", []))  # type: ignore[arg-type]
            pluvio_n = len(payload.get("pluvio", []))  # type: ignore[arg-type]
            if hydro_n <= 0 or pluvio_n <= 0:
                raise RuntimeError(f"Dati vuoti ricevuti dal CFR (hydro={hydro_n}, pluvio={pluvio_n})")

            with open(TMP_JSON, "w", encoding="utf-8") as f:
                json.dump(payload, f, ensure_ascii=False, separators=(",", ":"))

            publish_to_data_branch(TMP_JSON, repo, token)
            ok_cycles += 1
            dur = time.monotonic() - cycle_start
            print(
                f"[loop] Ciclo #{cycle} pubblicato | {payload.get('generatedAtRome')} | "
                f"hydro={hydro_n} pluvio={pluvio_n} alerts={len(payload.get('alerts', []))} | {dur:.1f}s",  # type: ignore[arg-type]
                flush=True,
            )
        except Exception as exc:
            dur = time.monotonic() - cycle_start
            print(f"[loop][warn] Ciclo #{cycle} fallito dopo {dur:.1f}s: {exc}", file=sys.stderr, flush=True)

        elapsed_total = time.monotonic() - start_ts
        if loop_seconds <= 0 or elapsed_total >= (loop_seconds - 45):
            break

        cycle_dur = time.monotonic() - cycle_start
        sleep_for = max(15.0, interval_seconds - cycle_dur)
        if elapsed_total + sleep_for >= loop_seconds:
            break

        print(f"[loop] Prossimo controllo tra {sleep_for:.0f}s...", flush=True)
        time.sleep(sleep_for)

    if ok_cycles == 0:
        print("ERROR: Nessun ciclo completato con successo.", file=sys.stderr)
        return 1

    if loop_seconds > 0:
        write_output("chain", "1")
        print(f"[loop] Completato ({ok_cycles}/{cycle} cicli riusciti). chain=1 impostato.", flush=True)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
