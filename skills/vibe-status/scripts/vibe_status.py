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
LOCAL_URL = f"http://127.0.0.1:{DEFAULT_PORT}/"
HEALTH_URL = f"{LOCAL_URL}api/health"
CACHE_DIR = Path(
    os.environ.get("VIBE_STATUS_CACHE_DIR", Path.home() / ".cache" / "vibe-status")
).expanduser()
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
        "dashboard root is not configured. Run ./install.sh in the Vibe Status checkout"
    )


def validate_port(port: int) -> int:
    if not 1 <= port <= 65535:
        raise RuntimeError("port must be between 1 and 65535")
    return port


def local_url(port: int = DEFAULT_PORT) -> str:
    return f"http://127.0.0.1:{port}/"


def health_response(port: int = DEFAULT_PORT) -> dict[str, object] | None:
    url = HEALTH_URL if port == DEFAULT_PORT else f"{local_url(port)}api/health"
    try:
        with urlopen(url, timeout=0.6) as response:
            payload = json.loads(response.read().decode("utf-8"))
            if (
                response.status == 200
                and isinstance(payload, dict)
                and payload.get("status") == "ok"
            ):
                return payload
    except (URLError, TimeoutError, ValueError, OSError):
        pass
    return None


def verified_identity(
    health: dict[str, object] | None,
) -> dict[str, object] | None:
    if not health:
        return None
    pid = health.get("pid")
    if (
        health.get("service") == "vibe-status"
        and isinstance(pid, int)
        and not isinstance(pid, bool)
        and pid > 0
    ):
        return health
    return None


def verified_health(port: int = DEFAULT_PORT) -> dict[str, object] | None:
    return verified_identity(health_response(port))


def health_ok(port: int = DEFAULT_PORT) -> bool:
    return health_response(port) is not None


def pid_file(port: int = DEFAULT_PORT) -> Path:
    return PID_FILE if port == DEFAULT_PORT else CACHE_DIR / f"server-{port}.pid"


def legacy_pid_file(port: int) -> Path | None:
    candidate = CACHE_DIR / f"server-{port}.pid"
    return candidate if port == DEFAULT_PORT and candidate != PID_FILE else None


def log_file(port: int = DEFAULT_PORT) -> Path:
    return LOG_FILE if port == DEFAULT_PORT else CACHE_DIR / f"server-{port}.log"


def read_pid(port: int = DEFAULT_PORT) -> int | None:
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


def remove_pid_files(port: int) -> None:
    pid_file(port).unlink(missing_ok=True)
    legacy = legacy_pid_file(port)
    if legacy:
        legacy.unlink(missing_ok=True)


def process_alive(pid: int | None) -> bool:
    if not pid:
        return False
    try:
        os.kill(pid, 0)
        return True
    except OSError:
        return False


def start_server(root: Path, port: int = DEFAULT_PORT) -> tuple[int | None, bool]:
    port = validate_port(port)
    CACHE_DIR.mkdir(parents=True, exist_ok=True)
    health = health_response(port)
    identity = verified_identity(health)
    if health:
        if not identity:
            return read_pid(port), True
        server_pid = int(identity["pid"])
        pid_file(port).write_text(f"{server_pid}\n", encoding="utf-8")
        return server_pid, True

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
    for _ in range(60):
        identity = verified_health(port)
        if identity and identity["pid"] == process.pid:
            pid_file(port).write_text(f"{process.pid}\n", encoding="utf-8")
            return process.pid, False
        if process.poll() is not None:
            break
        time.sleep(0.1)
    raise RuntimeError(
        f"dashboard could not start on port {port}. "
        f"Another process may be using it; retry with --port {port + 1}. "
        f"Log: {current_log_file}"
    )


def init_project(root: Path, project: Path, name: str | None) -> None:
    command = ["node", str(root / "bin" / "asd.js"), "init", "--project", str(project)]
    if name:
        command.extend(["--name", name])
    result = subprocess.run(command, cwd=root, text=True, capture_output=True, check=False)
    if result.returncode != 0:
        raise RuntimeError(result.stderr.strip() or result.stdout.strip())


def configured_site_url(explicit_url: str | None) -> str | None:
    value = explicit_url or os.environ.get("VIBE_STATUS_SITE_URL")
    if not value and SITE_URL_FILE.is_file():
        value = SITE_URL_FILE.read_text(encoding="utf-8").strip()
    return value.rstrip("/") if value else None


def stop_server_result(port: int = DEFAULT_PORT) -> dict[str, object]:
    port = validate_port(port)
    file_pid = read_pid(port)
    health = health_response(port)
    identity = verified_identity(health)
    if health and not identity:
        return {"stopped": False, "reason": "unverified_server", "pid": file_pid}
    if not health:
        remove_pid_files(port)
        return {"stopped": False, "reason": "health_unavailable", "pid": file_pid}
    if identity["pid"] != file_pid:
        remove_pid_files(port)
        return {
            "stopped": False,
            "reason": "pid_mismatch",
            "pid": file_pid,
            "health_pid": identity["pid"],
        }
    if not process_alive(file_pid):
        remove_pid_files(port)
        return {"stopped": False, "reason": "process_not_alive", "pid": file_pid}
    os.kill(file_pid, signal.SIGTERM)
    remove_pid_files(port)
    return {"stopped": True, "reason": "terminated", "pid": file_pid}


def stop_server(port: int = DEFAULT_PORT) -> bool:
    return bool(stop_server_result(port)["stopped"])


def server_status(port: int = DEFAULT_PORT) -> dict[str, object]:
    file_pid = read_pid(port)
    health = health_response(port)
    identity = verified_identity(health)
    health_pid = int(identity["pid"]) if identity else None
    return {
        "healthy": health is not None,
        "verified": identity is not None,
        "pid_matches": health_pid is not None and health_pid == file_pid,
        "pid": file_pid,
        "health_pid": health_pid,
        "service": identity.get("service") if identity else None,
        "local_url": local_url(port),
    }


def add_port_argument(command: argparse.ArgumentParser) -> None:
    command.add_argument(
        "--port", type=int, default=int(os.environ.get("VIBE_STATUS_PORT", DEFAULT_PORT))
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
    add_port_argument(subparsers.add_parser("status"))
    add_port_argument(subparsers.add_parser("stop"))
    return result


def ready_payload(*, root: Path, port: int, pid: int | None, reused: bool, site_url: str | None, project: Path | None = None) -> dict[str, object]:
    url = local_url(port)
    return {
        "status": "ready", "project": str(project) if project else None,
        "dashboard_root": str(root), "pid": pid, "reused_server": reused,
        "local_url": url, "private_site_url": site_url,
        "launch_url": f"{site_url}/launch" if site_url else url,
    }


def main() -> int:
    args = parser().parse_args()
    port = validate_port(args.port)
    if args.command == "stop":
        print(json.dumps(stop_server_result(port)))
        return 0
    if args.command == "status":
        print(json.dumps(server_status(port)))
        return 0
    root = dashboard_root()
    site_url = configured_site_url(args.site_url)
    if args.command == "launch":
        pid, reused = start_server(root, port)
        print(json.dumps(ready_payload(root=root, port=port, pid=pid, reused=reused, site_url=site_url), ensure_ascii=False))
        return 0
    project = Path(args.project).expanduser().resolve()
    if not project.is_dir():
        raise RuntimeError(f"project directory was not found: {project}")
    init_project(root, project, args.name)
    pid, reused = start_server(root, port)
    print(json.dumps(ready_payload(root=root, port=port, pid=pid, reused=reused, site_url=site_url, project=project), ensure_ascii=False))
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except Exception as error:  # noqa: BLE001
        print(json.dumps({"status": "error", "message": str(error)}, ensure_ascii=False))
        raise SystemExit(1)
