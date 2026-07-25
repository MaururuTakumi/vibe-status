#!/usr/bin/env python3
"""Start the local Vibe Status dashboard and register projects."""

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
DEFAULT_PORT = 7787
CACHE_DIR = Path(
    os.environ.get(
        "VIBE_STATUS_CACHE_DIR",
        Path.home() / ".cache" / "vibe-status",
    )
).expanduser()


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
        "dashboard root is not configured. Run ./install.sh in the Vibe Status checkout"
    )


def validate_port(port: int) -> int:
    if not 1 <= port <= 65535:
        raise RuntimeError("port must be between 1 and 65535")
    return port


def local_url(port: int) -> str:
    return f"http://127.0.0.1:{port}/"


def health_ok(port: int) -> bool:
    try:
        with urlopen(f"{local_url(port)}api/health", timeout=0.6) as response:
            payload = json.loads(response.read().decode("utf-8"))
            return response.status == 200 and payload.get("status") == "ok"
    except (URLError, TimeoutError, ValueError, OSError):
        return False


def pid_file(port: int) -> Path:
    return CACHE_DIR / f"server-{port}.pid"


def legacy_pid_file(port: int) -> Path | None:
    return CACHE_DIR / "server.pid" if port == DEFAULT_PORT else None


def log_file(port: int) -> Path:
    return CACHE_DIR / f"server-{port}.log"


def read_pid(port: int) -> int | None:
    candidates = [pid_file(port)]
    legacy = legacy_pid_file(port)
    if legacy:
        candidates.append(legacy)
    for candidate in candidates:
        try:
            return int(candidate.read_text(encoding="utf-8").strip())
        except (FileNotFoundError, ValueError):
            continue
    return None


def process_alive(pid: int | None) -> bool:
    if not pid:
        return False
    try:
        os.kill(pid, 0)
        return True
    except OSError:
        return False


def start_server(root: Path, port: int) -> tuple[int | None, bool]:
    port = validate_port(port)
    if health_ok(port):
        return read_pid(port), True

    CACHE_DIR.mkdir(parents=True, exist_ok=True)
    current_pid_file = pid_file(port)
    old_pid = read_pid(port)
    if old_pid and not process_alive(old_pid):
        current_pid_file.unlink(missing_ok=True)
        legacy = legacy_pid_file(port)
        if legacy:
            legacy.unlink(missing_ok=True)

    cli = root / "bin" / "asd.js"
    if not cli.is_file():
        raise RuntimeError(f"dashboard CLI was not found: {cli}")

    current_log_file = log_file(port)
    log_handle = current_log_file.open("a", encoding="utf-8")
    process = subprocess.Popen(
        ["node", str(cli), "serve", "--port", str(port)],
        cwd=root,
        stdin=subprocess.DEVNULL,
        stdout=log_handle,
        stderr=subprocess.STDOUT,
        start_new_session=True,
        close_fds=True,
    )
    log_handle.close()
    current_pid_file.write_text(f"{process.pid}\n", encoding="utf-8")

    for _ in range(60):
        if health_ok(port):
            return process.pid, False
        if process.poll() is not None:
            break
        time.sleep(0.1)

    current_pid_file.unlink(missing_ok=True)
    raise RuntimeError(
        f"dashboard could not start on port {port}. "
        f"Another process may be using it; retry with --port {port + 1}. "
        f"Log: {current_log_file}"
    )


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


def stop_server(port: int) -> bool:
    port = validate_port(port)
    current_pid_file = pid_file(port)
    pid = read_pid(port)
    if not process_alive(pid):
        current_pid_file.unlink(missing_ok=True)
        legacy = legacy_pid_file(port)
        if legacy:
            legacy.unlink(missing_ok=True)
        return False
    os.kill(pid, signal.SIGTERM)
    current_pid_file.unlink(missing_ok=True)
    legacy = legacy_pid_file(port)
    if legacy:
        legacy.unlink(missing_ok=True)
    return True


def add_port_argument(command: argparse.ArgumentParser) -> None:
    command.add_argument(
        "--port",
        type=int,
        default=int(os.environ.get("VIBE_STATUS_PORT", DEFAULT_PORT)),
    )


def parser() -> argparse.ArgumentParser:
    result = argparse.ArgumentParser(description=__doc__)
    subparsers = result.add_subparsers(dest="command", required=True)

    start = subparsers.add_parser("start")
    start.add_argument("--project", default=os.getcwd())
    start.add_argument("--name")
    start.add_argument("--site-url")
    add_port_argument(start)

    launch = subparsers.add_parser("launch")
    launch.add_argument("--site-url")
    add_port_argument(launch)

    status = subparsers.add_parser("status")
    add_port_argument(status)

    stop = subparsers.add_parser("stop")
    add_port_argument(stop)
    return result


def ready_payload(
    *,
    root: Path,
    port: int,
    pid: int | None,
    reused: bool,
    site_url: str | None,
    project: Path | None = None,
) -> dict[str, object]:
    url = local_url(port)
    return {
        "status": "ready",
        "project": str(project) if project else None,
        "dashboard_root": str(root),
        "pid": pid,
        "reused_server": reused,
        "local_url": url,
        "private_site_url": site_url,
        "launch_url": f"{site_url}/launch" if site_url else url,
    }


def main() -> int:
    args = parser().parse_args()
    port = validate_port(args.port)

    if args.command == "stop":
        print(json.dumps({"stopped": stop_server(port), "port": port}))
        return 0

    if args.command == "status":
        print(
            json.dumps(
                {
                    "healthy": health_ok(port),
                    "pid": read_pid(port),
                    "local_url": local_url(port),
                }
            )
        )
        return 0

    root = dashboard_root()
    site_url = configured_site_url(args.site_url)

    if args.command == "launch":
        pid, reused = start_server(root, port)
        print(
            json.dumps(
                ready_payload(
                    root=root,
                    port=port,
                    pid=pid,
                    reused=reused,
                    site_url=site_url,
                ),
                ensure_ascii=False,
            )
        )
        return 0

    project = Path(args.project).expanduser().resolve()
    if not project.is_dir():
        raise RuntimeError(f"project directory was not found: {project}")

    init_project(root, project, args.name)
    pid, reused = start_server(root, port)
    print(
        json.dumps(
            ready_payload(
                root=root,
                port=port,
                pid=pid,
                reused=reused,
                site_url=site_url,
                project=project,
            ),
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
