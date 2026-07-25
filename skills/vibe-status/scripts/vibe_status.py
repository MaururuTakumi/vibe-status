#!/usr/bin/env python3
"""Start the local Vibe Status dashboard and register the current project."""

from __future__ import annotations

import argparse
import json
import os
from pathlib import Path
import signal
import subprocess
import time
from urllib.error import URLError
from urllib.request import urlopen


SCRIPT_DIR = Path(__file__).resolve().parent
ROOT_FILE = SCRIPT_DIR / "dashboard-root.txt"
SITE_URL_FILE = SCRIPT_DIR / "site-url.txt"
LOCAL_URL = "http://127.0.0.1:7787/"
HEALTH_URL = f"{LOCAL_URL}api/health"
CACHE_DIR = Path.home() / ".cache" / "vibe-status"
PID_FILE = CACHE_DIR / "server.pid"
LOG_FILE = CACHE_DIR / "server.log"


def dashboard_root() -> Path:
    configured = os.environ.get("VIBE_STATUS_DASHBOARD_ROOT")
    if configured:
        return Path(configured).expanduser().resolve()
    if ROOT_FILE.is_file():
        value = ROOT_FILE.read_text(encoding="utf-8").strip()
        if value:
            return Path(value).expanduser().resolve()
    repository_root = SCRIPT_DIR.parents[2]
    if (repository_root / "bin" / "asd.js").is_file():
        return repository_root
    raise RuntimeError(
        "dashboard rootが未設定です。リポジトリで./install.shを実行してください"
    )


def health_ok() -> bool:
    try:
        with urlopen(HEALTH_URL, timeout=0.6) as response:
            payload = json.loads(response.read().decode("utf-8"))
            return response.status == 200 and payload.get("status") == "ok"
    except (URLError, TimeoutError, ValueError, OSError):
        return False


def read_pid() -> int | None:
    try:
        return int(PID_FILE.read_text(encoding="utf-8").strip())
    except (FileNotFoundError, ValueError):
        return None


def process_alive(pid: int | None) -> bool:
    if not pid:
        return False
    try:
        os.kill(pid, 0)
        return True
    except OSError:
        return False


def start_server(root: Path) -> tuple[int | None, bool]:
    if health_ok():
        return read_pid(), True

    cache = CACHE_DIR
    cache.mkdir(parents=True, exist_ok=True)
    old_pid = read_pid()
    if old_pid and not process_alive(old_pid):
        PID_FILE.unlink(missing_ok=True)

    cli = root / "bin" / "asd.js"
    if not cli.is_file():
        raise RuntimeError(f"dashboard CLIが見つかりません: {cli}")

    log_handle = LOG_FILE.open("a", encoding="utf-8")
    process = subprocess.Popen(
        ["node", str(cli), "serve", "--port", "7787"],
        cwd=root,
        stdin=subprocess.DEVNULL,
        stdout=log_handle,
        stderr=subprocess.STDOUT,
        start_new_session=True,
        close_fds=True,
    )
    log_handle.close()
    PID_FILE.write_text(f"{process.pid}\n", encoding="utf-8")

    for _ in range(60):
        if health_ok():
            return process.pid, False
        if process.poll() is not None:
            break
        time.sleep(0.1)

    raise RuntimeError(f"dashboardを起動できませんでした。ログ: {LOG_FILE}")


def init_project(root: Path, project: Path, name: str | None) -> None:
    command = [
        "node",
        str(root / "bin" / "asd.js"),
        "init",
        "--project",
        str(project),
    ]
    if name:
        command.extend(["--name", name])
    result = subprocess.run(
        command,
        cwd=root,
        text=True,
        capture_output=True,
        check=False,
    )
    if result.returncode != 0:
        raise RuntimeError(result.stderr.strip() or result.stdout.strip())


def configured_site_url(explicit_url: str | None) -> str | None:
    value = explicit_url or os.environ.get("VIBE_STATUS_SITE_URL")
    if not value and SITE_URL_FILE.is_file():
        value = SITE_URL_FILE.read_text(encoding="utf-8").strip()
    if not value:
        return None
    return value.rstrip("/")


def stop_server() -> bool:
    pid = read_pid()
    if not process_alive(pid):
        PID_FILE.unlink(missing_ok=True)
        return False
    os.kill(pid, signal.SIGTERM)
    PID_FILE.unlink(missing_ok=True)
    return True


def parser() -> argparse.ArgumentParser:
    result = argparse.ArgumentParser(description=__doc__)
    subparsers = result.add_subparsers(dest="command", required=True)

    start = subparsers.add_parser("start")
    start.add_argument("--project", default=os.getcwd())
    start.add_argument("--name")
    start.add_argument("--site-url")

    subparsers.add_parser("status")
    subparsers.add_parser("stop")
    return result


def main() -> int:
    args = parser().parse_args()
    if args.command == "stop":
        print(json.dumps({"stopped": stop_server()}))
        return 0

    if args.command == "status":
        print(
            json.dumps(
                {
                    "healthy": health_ok(),
                    "pid": read_pid(),
                    "local_url": LOCAL_URL,
                }
            )
        )
        return 0

    project = Path(args.project).expanduser().resolve()
    if not project.is_dir():
        raise RuntimeError(f"project directoryが見つかりません: {project}")

    root = dashboard_root()
    init_project(root, project, args.name)
    pid, reused = start_server(root)
    site_url = configured_site_url(args.site_url)
    launch_url = f"{site_url}/launch" if site_url else LOCAL_URL
    print(
        json.dumps(
            {
                "status": "ready",
                "project": str(project),
                "dashboard_root": str(root),
                "pid": pid,
                "reused_server": reused,
                "local_url": LOCAL_URL,
                "private_site_url": site_url,
                "launch_url": launch_url,
            },
            ensure_ascii=False,
        )
    )
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except Exception as error:  # noqa: BLE001
        print(json.dumps({"status": "error", "message": str(error)}, ensure_ascii=False))
        raise SystemExit(1)
