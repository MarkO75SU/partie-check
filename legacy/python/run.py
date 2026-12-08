"""Startet den lokalen Server auf einem freien Port und oeffnet den Browser.

Normalerweise wird das Skript ueber ``start_app.bat`` gestartet. Direkt geht es
aber auch:

    python run.py                 # freien Port suchen (ab 8000), Browser oeffnen
    python run.py --port 8123     # festen Port bevorzugen
    python run.py --no-browser    # ohne Browser
    python run.py --no-kill       # laufende Instanz nicht beenden
"""
from __future__ import annotations

import argparse
import ctypes
import os
import signal
import socket
import subprocess
import sys
import threading
import time
import webbrowser
from ctypes import wintypes

import httpx
import uvicorn

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
try:
    from services import paths as _paths

    PID_FILE = os.path.join(_paths.DATA_DIR, "server.pid")
except Exception:  # pragma: no cover - Fallback, falls services nicht importierbar sind
    PID_FILE = os.path.join(BASE_DIR, "..", "..", "data", "server.pid")
HOST = os.environ.get("FIDA_HOST") or "127.0.0.1"
FIRST_PORT = 8000
PORT_TRIES = 20


def is_port_free(port: int, host: str = HOST) -> bool:
    """True, wenn sich der Port gerade binden laesst (also niemand darauf lauscht)."""
    if port <= 0:
        return False
    bind_host = "0.0.0.0" if host in ("0.0.0.0", "::") else "127.0.0.1"
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        try:
            sock.bind((bind_host, port))
        except OSError:
            return False
    return True


def pick_port(preferred: int | None = None) -> int:
    """Bevorzugten Port nehmen, sonst den naechsten freien ab 8000."""
    if preferred and is_port_free(preferred):
        return preferred
    if preferred:
        print("Port %d ist belegt, suche freien Port ..." % preferred)
    for port in range(FIRST_PORT, FIRST_PORT + PORT_TRIES):
        if is_port_free(port):
            return port
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.bind((HOST, 0))
        port = sock.getsockname()[1]
    print("Ports %d-%d belegt, nutze %d." % (FIRST_PORT, FIRST_PORT + PORT_TRIES - 1, port))
    return port


def _pid_is_python(pid: int) -> bool:
    """Nur beenden, wenn die PID noch zu einem Python-Prozess gehoert (PID-Recycling)."""
    if os.name != "nt":
        return True
    try:
        kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
        handle = kernel32.OpenProcess(0x1000, False, pid)  # PROCESS_QUERY_LIMITED_INFORMATION
        if not handle:
            return False
        try:
            buf = ctypes.create_unicode_buffer(1024)
            size = wintypes.DWORD(len(buf))
            if not kernel32.QueryFullProcessImageNameW(handle, 0, buf, ctypes.byref(size)):
                return False
            return os.path.basename(buf.value).lower().startswith("python")
        finally:
            kernel32.CloseHandle(handle)
    except OSError:
        return False


def _kill_pid(pid: int) -> None:
    try:
        if os.name == "nt":
            subprocess.run(["taskkill", "/F", "/T", "/PID", str(pid)],
                           capture_output=True, timeout=20)
        else:
            os.kill(pid, signal.SIGTERM)
    except (OSError, subprocess.SubprocessError):
        pass


def stop_previous_instance() -> None:
    """Beendet die zuletzt von hier gestartete Instanz (falls noch aktiv)."""
    try:
        with open(PID_FILE, "r", encoding="utf-8") as fh:
            old_pid = int((fh.read().strip() or "0"))
    except (OSError, ValueError):
        return
    if old_pid <= 1 or old_pid == os.getpid():
        return
    try:
        if not _pid_is_python(old_pid):
            try:
                os.remove(PID_FILE)  # verwaister Eintrag
            except OSError:
                pass
            return
        print("Beende vorherige Instanz (PID %d) ..." % old_pid)
        _kill_pid(old_pid)
        time.sleep(0.5)
    except Exception:
        pass


def _write_pid_file() -> None:
    try:
        os.makedirs(os.path.dirname(PID_FILE), exist_ok=True)
        with open(PID_FILE, "w", encoding="utf-8") as fh:
            fh.write(str(os.getpid()))
    except OSError:
        pass


def _remove_pid_file() -> None:
    try:
        with open(PID_FILE, "r", encoding="utf-8") as fh:
            if fh.read().strip() != str(os.getpid()):
                return
        os.remove(PID_FILE)
    except (OSError, ValueError):
        pass


def open_browser_when_ready(url: str, timeout: float = 60.0) -> None:
    """Wartet, bis der Server antwortet, und oeffnet dann den Browser."""
    deadline = time.time() + timeout
    while time.time() < deadline:
        try:
            if httpx.get(url + "/", timeout=2.0).status_code < 500:
                webbrowser.open(url)
                return
        except httpx.HTTPError:
            time.sleep(0.25)
    print("Server antwortet nicht - bitte %s manuell im Browser oeffnen." % url)


def main() -> int:
    parser = argparse.ArgumentParser(description="FIDE-Rechner lokal starten")
    parser.add_argument("--port", type=int, default=None,
                        help="bevorzugter Port (Standard: $PORT, sonst 8000, sonst naechster freier)")
    parser.add_argument("--host", default=HOST,
                        help="Bind-Adresse (Standard: $FIDA_HOST, sonst 127.0.0.1; "
                             "fuer SaaS 0.0.0.0)")
    parser.add_argument("--no-browser", action="store_true", help="Browser nicht oeffnen")
    parser.add_argument("--no-kill", action="store_true", help="vorherige Instanz laufen lassen")
    args = parser.parse_args()

    if not args.no_kill:
        stop_previous_instance()

    preferred = args.port
    if preferred is None and os.environ.get("PORT", "").strip().isdigit():
        preferred = int(os.environ["PORT"].strip())
    port = pick_port(preferred)
    url_host = "127.0.0.1" if args.host in ("0.0.0.0", "::") else args.host
    url = "http://%s:%d" % (url_host, port)
    print("FIDE-Rechner: %s (bindet an %s)" % (url, args.host))
    print("Beenden mit Strg+C (Fenster schliessen beendet den Server ebenfalls).\n")

    _write_pid_file()
    if not args.no_browser:
        threading.Thread(target=open_browser_when_ready, args=(url,), daemon=True).start()

    try:
        uvicorn.run("app:app", host=args.host, port=port, reload=False,
                    log_level="warning", access_log=False)
    except KeyboardInterrupt:
        pass
    except OSError as exc:
        print("\nStart fehlgeschlagen: %s" % exc)
        return 1
    finally:
        _remove_pid_file()
    return 0


if __name__ == "__main__":
    sys.exit(main())
