"""FIDE-Rechner - Web-App (FastAPI) mit Mehrbenutzer-Betrieb.

Jeder Nutzer hat eine eigene SQLite-Datenbank. Der Datenbank-Kontext wird pro
Anfrage in der Auth-Middleware gesetzt; ohne Anmeldung gibt es keinen Zugriff
auf Partien, Einstellungen oder Exporte.
"""
import atexit
import json
import os
import re
import shutil
import threading
import time
from http.cookies import SimpleCookie
from typing import Optional

from fastapi import FastAPI, HTTPException, Request, Response
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel
from starlette.responses import JSONResponse, RedirectResponse

from services import (analyse, auth, detectors, elo, engine as eng,
                      env as envcfg, fetcher, lichess_export, paths, storage)

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
STATIC_DIR = os.path.join(BASE_DIR, "static")

SESSION_COOKIE = "fida_session"

envcfg.load()
paths.ensure_dirs()
auth.init_db()
# Bestehende Datenbank = Konto des Betreibers. Schema-Update, keine Datenänderung.
storage.init_db(paths.OWNER_DB)

app = FastAPI(title="FIDE-Rechner", version="2.0.0")
app.mount("/static", StaticFiles(directory=STATIC_DIR), name="static")


# ---------------- Authentifizierung ----------------

def _cookie_from_headers(headers):
    for key, value in headers or []:
        if key.lower() == b"cookie":
            jar = SimpleCookie()
            try:
                jar.load(value.decode("latin-1"))
            except Exception:
                return ""
            morsel = jar.get(SESSION_COOKIE)
            return morsel.value if morsel else ""
    return ""


PUBLIC_PATHS = {"/login", "/register", "/setup", "/healthz", "/favicon.ico"}
PUBLIC_API = {"/api/auth/state", "/api/auth/login", "/api/auth/register", "/api/auth/setup"}


class AuthMiddleware:
    """Setzt den Nutzerkontext und sperrt alles ausser den Auth-Seiten."""

    def __init__(self, asgi_app):
        self.app = asgi_app

    async def __call__(self, scope, receive, send):
        if scope.get("type") != "http":
            return await self.app(scope, receive, send)

        path = scope.get("path", "")
        token = _cookie_from_headers(scope.get("headers"))
        user = auth.user_from_session(token) if token else None
        public = (path in PUBLIC_PATHS or path.startswith("/static/")
                  or path in PUBLIC_API)

        if user is None:
            if public:
                return await self.app(scope, receive, send)
            if path.startswith("/api/"):
                response = JSONResponse({"detail": "Nicht angemeldet."}, status_code=401)
                return await response(scope, receive, send)
            target = "/setup" if auth.count_users() == 0 else "/login"
            response = RedirectResponse(target, status_code=303)
            return await response(scope, receive, send)

        context = storage.set_db(user["db_path"], user)
        try:
            return await self.app(scope, receive, send)
        finally:
            storage.reset_db(context)


app.add_middleware(AuthMiddleware)


def _user():
    user = storage.current_user()
    if not user:
        raise HTTPException(status_code=401, detail="Nicht angemeldet.")
    return user


def _set_session(response: Response, user):
    token, _ = auth.create_session(user["id"])
    response.set_cookie(
        SESSION_COOKIE, token,
        max_age=auth.SESSION_DAYS * 86400,
        httponly=True, samesite="lax", secure=auth.secure_cookies(), path="/",
    )


class AuthIn(BaseModel):
    name: str = ""
    password: str = ""
    platform: Optional[str] = None


class PasswordIn(BaseModel):
    old: str = ""
    new: str = ""


@app.get("/api/auth/state")
def auth_state():
    count = auth.count_users()
    return {"setup_required": count == 0,
            "registration_allowed": auth.registration_allowed(),
            "users": count}


@app.get("/api/auth/me")
def auth_me():
    user = _user()
    return {"id": user["id"], "name": user["name"], "is_owner": user["is_owner"]}


def _is_local_host(host):
    host = (host or "").strip().lower()
    return host in ("", "localhost", "127.0.0.1", "::1", "0.0.0.0", "[::1]") or host.startswith("127.")


def _setup_allowed(request: Request):
    if (os.environ.get("FIDA_SETUP_ALLOW_REMOTE") or "").strip().lower() in ("1", "true", "yes", "on"):
        return True
    return _is_local_host(request.url.hostname)


@app.post("/api/auth/setup")
def auth_setup(payload: AuthIn, request: Request, response: Response):
    """Erste Einrichtung: legt das Betreiberkonto auf der bestehenden Datenbank an."""
    if not _setup_allowed(request):
        return {"ok": False, "error": "Die Ersteinrichtung ist aus Sicherheitsgruenden nur lokal "
                                     "erlaubt. Setze fuer eine Remote-Einrichtung FIDA_SETUP_ALLOW_REMOTE=1."}
    if auth.count_users() > 0:
        return {"ok": False, "error": "Die Einrichtung ist bereits abgeschlossen."}
    try:
        user = auth.create_user(payload.name, payload.password,
                                db_path=paths.OWNER_DB, is_owner=True)
    except ValueError as exc:
        return {"ok": False, "error": str(exc)}
    storage.init_db(paths.OWNER_DB)
    _set_session(response, user)
    return {"ok": True, "name": user["name"]}


@app.post("/api/auth/register")
def auth_register(payload: AuthIn, response: Response):
    if not auth.registration_allowed():
        return {"ok": False, "error": "Die Registrierung ist auf diesem Server deaktiviert."}
    if auth.count_users() == 0:
        return {"ok": False, "error": "Bitte zuerst die Einrichtung abschliessen."}
    try:
        user = auth.create_user(payload.name, payload.password)
    except ValueError as exc:
        return {"ok": False, "error": str(exc)}
    storage.init_db(user["db_path"])
    platform = (payload.platform or "").strip()
    if platform:
        context = storage.set_db(user["db_path"], user)
        try:
            storage.set_setting("username", platform)
        finally:
            storage.reset_db(context)
    _set_session(response, user)
    return {"ok": True, "name": user["name"]}


@app.post("/api/auth/login")
def auth_login(payload: AuthIn, response: Response):
    key = (payload.name or "").strip().lower()
    if auth.blocked(key):
        return {"ok": False, "error": "Zu viele Fehlversuche. Bitte in ein paar Minuten erneut versuchen."}
    user = auth.verify(payload.name, payload.password)
    if user is None:
        auth.note_failure(key)
        return {"ok": False, "error": "Nutzername oder Passwort ist falsch."}
    auth.clear_failures(key)
    _set_session(response, user)
    return {"ok": True, "name": user["name"]}


@app.post("/api/auth/logout")
def auth_logout(request: Request, response: Response):
    auth.delete_session(request.cookies.get(SESSION_COOKIE) or "")
    response.delete_cookie(SESSION_COOKIE, path="/")
    return {"ok": True}


@app.post("/api/account/password")
def account_password(payload: PasswordIn, request: Request):
    user = _user()
    if auth.verify(user["name"], payload.old) is None:
        return {"ok": False, "error": "Das aktuelle Passwort ist falsch."}
    try:
        auth.set_password(user["id"], payload.new)
    except ValueError as exc:
        return {"ok": False, "error": str(exc)}
    auth.delete_user_sessions(user["id"], keep_token=request.cookies.get(SESSION_COOKIE) or "")
    return {"ok": True}


@app.post("/api/account/delete")
def account_delete(payload: PasswordIn, request: Request, response: Response):
    user = _user()
    if user["is_owner"]:
        return {"ok": False, "error": "Das Betreiberkonto kann nicht geloescht werden."}
    if auth.verify(user["name"], payload.old) is None:
        return {"ok": False, "error": "Das Passwort ist falsch."}
    record = auth.delete_user(user["id"])
    if record:
        _remove_user_files(record)
    with _engine_lock:
        service = _engines.pop(user["id"], None)
    if service is not None:
        service.shutdown()
    with _cache_lock:
        _caches.pop(user["id"], None)
    auth.delete_session(request.cookies.get(SESSION_COOKIE) or "")
    response.delete_cookie(SESSION_COOKIE, path="/")
    return {"ok": True}


def _remove_user_files(record):
    db_path = os.path.abspath(record.get("db_path") or "")
    data_root = os.path.abspath(paths.DATA_DIR)
    if not db_path.startswith(data_root + os.sep):
        return
    for suffix in ("", "-wal", "-shm"):
        try:
            os.remove(db_path + suffix)
        except OSError:
            pass
    export = os.path.join(paths.EXPORT_DIR, "lichess", record["id"])
    if os.path.isdir(export):
        shutil.rmtree(export, ignore_errors=True)


# ---------------- Seiten ----------------

def _page(name):
    return FileResponse(os.path.join(STATIC_DIR, name))


@app.get("/login")
def login_page():
    if auth.count_users() == 0:
        return RedirectResponse("/setup", status_code=303)
    return _page("auth.html")


@app.get("/register")
def register_page():
    if auth.count_users() == 0:
        return RedirectResponse("/setup", status_code=303)
    if not auth.registration_allowed():
        return RedirectResponse("/login", status_code=303)
    return _page("auth.html")


@app.get("/setup")
def setup_page():
    if auth.count_users() > 0:
        return RedirectResponse("/login", status_code=303)
    return _page("auth.html")


@app.get("/")
def index():
    return _page("index.html")


@app.get("/healthz")
def healthz():
    return {"ok": True}


# ---------------- In-Memory-Caches (je Nutzer) ----------------

_cache_lock = threading.Lock()
_caches = {}


def _cache():
    user = _user()
    with _cache_lock:
        entry = _caches.get(user["id"])
        if entry is None:
            entry = {"games": None, "pass1": None, "export": None,
                     "missed": None, "state": None, "settings": None}
            _caches[user["id"]] = entry
        return entry


def _data_state():
    return (storage.count_games(), storage.last_played_at())


def _settings_signature():
    """Signatur der filterrelevanten Einstellungen.

    Aendert sich z. B. der Nutzername oder ein Zeitkontroll-Filter, muessen
    Trainingsbefunde und Export-Vorschau neu berechnet werden.
    """
    settings = storage.get_all_settings()
    volatile = {"lichess_studies", "lichess_token"}
    return tuple(sorted((k, str(v)) for k, v in settings.items() if k not in volatile))


def _cached_games():
    cache = _cache()
    state = _data_state()
    signature = _settings_signature()
    if cache["state"] != state:
        cache["games"] = storage.get_games()
        cache["pass1"] = None
        cache["export"] = None
        cache["missed"] = None
        cache["state"] = state
        cache["settings"] = signature
    elif cache["settings"] != signature:
        cache["pass1"] = None
        cache["export"] = None
        cache["missed"] = None
        cache["settings"] = signature
    return cache["games"]


def _username():
    return (storage.get_all_settings().get("username") or "").strip()


# ---------------- Fetch ----------------

_fetch_lock = threading.Lock()
_fetch_running = set()


@app.post("/api/fetch")
def fetch_start():
    user = _user()
    with _fetch_lock:
        if user["id"] in _fetch_running:
            return {"started": False, "reason": "Laeuft bereits"}
        _fetch_running.add(user["id"])

    def run():
        context = storage.set_db(user["db_path"], user)
        fetcher.set_current_user(user["id"])
        try:
            fetcher.fetch_all(user)
        except Exception as exc:
            fetcher.set_error("Download fehlgeschlagen: %s" % exc)
        finally:
            storage.reset_db(context)
            with _fetch_lock:
                _fetch_running.discard(user["id"])

    threading.Thread(target=run, daemon=True).start()
    return {"started": True}


@app.get("/api/fetch/status")
def fetch_status():
    return fetcher.get_status(_user()["id"])


# ---------------- Spiele / Stats ----------------

@app.get("/api/games/summary")
def games_summary():
    return {
        "lichess": storage.count_games("lichess"),
        "chesscom": storage.count_games("chesscom"),
        "total": storage.count_games(),
    }


@app.get("/api/stats")
def stats():
    games = _cached_games()
    w = l = d = 0
    for g in games:
        r = g.get("result")
        if r == "1/2-1/2":
            d += 1
        elif (r == "1-0" and g.get("color") == "white") or (r == "0-1" and g.get("color") == "black"):
            w += 1
        elif r in ("1-0", "0-1"):
            l += 1
    return {"win": w, "loss": l, "draw": d, "total": w + l + d}


# ---------------- Elo ----------------

@app.get("/api/elo")
def get_elo(source: Optional[str] = None):
    games = _cached_games()
    settings = storage.get_all_settings()
    if source:
        return {"result": elo.simulate(games, source)}
    per = {}
    for s in ("lichess", "chesscom"):
        per[s] = elo.simulate(games, s)
    combined = elo.simulate(games, None) if str(settings.get("combine_sources", "false")).lower() == "true" else None
    return {"per_source": per, "combined": combined}


@app.get("/api/estimate")
def get_estimate():
    return elo.estimate()


@app.get("/api/vergleich")
def get_vergleich(days: int = 30, n: Optional[int] = None):
    """Rating-Verlauf, Form im Zeitfenster und Gegner-Buckets je Quelle.

    `days=0` = alle Partien. `n` (optional) schneidet stattdessen die letzten n
    Partien ab - für Quellen mit sehr unterschiedlicher Spielhäufigkeit ist das
    Zeitfenster die fairere Vergleichsbasis.
    """
    days = max(0, min(3650, int(days)))
    if n is not None:
        n = max(10, min(5000, int(n)))
    games = _cached_games()
    return {"days": days, "n": n,
            "by_source": {s: analyse.compare(games, s, days=days, n=n)
                          for s in ("lichess", "chesscom")}}


# ---------------- Training ----------------

@app.get("/api/training")
def get_training(deep: bool = False):
    username = _username()
    if not username:
        return {"findings": [], "eval_count": storage.eval_count(), "needs_username": True}
    games = _cached_games()
    cache = _cache()
    if cache["pass1"] is None:
        cache["pass1"] = detectors.run_pass1(games, username)
    findings = list(cache["pass1"])
    if deep or storage.eval_count() > 0:
        findings += detectors.run_pass2(games, username)
    return {"findings": findings, "eval_count": storage.eval_count()}


@app.get("/api/training/missed-mates")
def get_missed_mates(source: Optional[str] = None):
    """Alle im Engine-Cache gefundenen verpassten Matts, nach Mattdistanz sortiert."""
    username = _username()
    cache = _cache()
    if not username:
        return {"total": 0, "by_mate_in": {}, "items": [],
                "eval_count": storage.eval_count(), "needs_username": True}
    if cache["missed"] is None:
        settings = storage.get_all_settings()
        games = elo.filter_games(_cached_games(), settings)
        cache["missed"] = detectors.missed_mates(games, username)
    items = cache["missed"]
    if source in ("lichess", "chesscom"):
        items = [i for i in items if i.get("source") == source]
    by_in = {}
    for i in items:
        by_in[i["mate_in"]] = by_in.get(i["mate_in"], 0) + 1
    return {"total": len(items), "by_mate_in": by_in, "items": items,
            "eval_count": storage.eval_count()}


# ---------------- Lichess-Export ----------------

def _lichess_token():
    """Token aus den Einstellungen, sonst (nur beim Betreiber) aus der Umgebung/.env."""
    token = (storage.get_all_settings().get("lichess_token") or "").strip()
    if token:
        return token, "settings"
    user = storage.current_user() or {}
    if user.get("is_owner"):
        token, var = envcfg.lichess_token()
        if token:
            return token, "env:" + var
    return "", ""


def _export_payload():
    """PGN-Batches je Befund bauen (einmal pro Datenstand, dann gecacht)."""
    cache = _cache()
    if cache["export"] is None:
        settings = storage.get_all_settings()
        games = elo.filter_games(_cached_games(), settings)
        cache["export"] = lichess_export.build(games, _username(), _user()["id"])
    return cache["export"]


@app.get("/api/export/lichess")
def export_lichess_preview():
    settings = storage.get_all_settings()
    data = dict(_export_payload())
    token, source = _lichess_token()
    data["token_set"] = bool(token)
    data["token_source"] = source
    data["visibility"] = settings.get("study_visibility", "unlisted")
    return data


@app.get("/api/export/lichess/pgn/{slug}")
def export_lichess_pgn(slug: str):
    path = lichess_export.file_path(slug, _user()["id"])
    if not path:
        raise HTTPException(status_code=404, detail="PGN nicht gefunden")
    return FileResponse(path, media_type="application/x-chess-pgn",
                        filename="chesscom-%s.pgn" % slug)


class ImportIn(BaseModel):
    visibility: Optional[str] = None


STUDY_ID_RE = re.compile(r"^[A-Za-z0-9]{8}$")


def _stored_study_ids():
    raw = storage.get_all_settings().get("lichess_studies", "") or "[]"
    try:
        return [s["id"] for s in json.loads(raw) if isinstance(s, dict) and s.get("id")]
    except (ValueError, TypeError):
        return []


def _remember_studies(studies):
    """Neu erzeugte Studien in den Einstellungen merken (fuer das Aufraeumen)."""
    known = {}
    raw = storage.get_all_settings().get("lichess_studies", "") or "[]"
    try:
        for s in json.loads(raw):
            if isinstance(s, dict) and s.get("id"):
                known[s["id"]] = s
    except (ValueError, TypeError):
        known = {}
    for s in studies:
        sid = s.get("study_id")
        if not sid:
            continue
        old = known.get(sid, {})
        known[sid] = {
            "id": sid,
            "name": s.get("name") or old.get("name", ""),
            "url": s.get("url") or old.get("url", ""),
        }
    storage.set_setting("lichess_studies", json.dumps(list(known.values()), ensure_ascii=False))


@app.post("/api/export/lichess/import")
def export_lichess_import(payload: ImportIn = ImportIn()):
    settings = storage.get_all_settings()
    token, source = _lichess_token()
    if not token:
        return {"ok": False, "error": "Kein Lichess-Token gefunden. Entweder unter Einstellungen → Lichess-Import eintragen oder in der .env als FIDA_API_KEY ablegen."}
    visibility = (payload.visibility or settings.get("study_visibility") or "unlisted").strip()
    if visibility not in ("public", "unlisted", "private"):
        visibility = "unlisted"
    results = lichess_export.import_all(_export_payload(), token, visibility, _user()["id"])
    _remember_studies(results)
    return {
        "ok": True,
        "visibility": visibility,
        "token_source": source,
        "studies": results,
        "created": sum(1 for r in results if r.get("ok")),
        "failed": sum(1 for r in results if not r.get("ok")),
    }


class CleanupIn(BaseModel):
    study_ids: Optional[list] = None


@app.post("/api/export/lichess/cleanup")
def export_lichess_cleanup(payload: CleanupIn = CleanupIn()):
    """Leere Kapitel (das Startkapitel) in den erzeugten Studien entfernen."""
    token, _ = _lichess_token()
    if not token:
        return {"ok": False, "error": "Kein Lichess-Token gefunden."}
    ids = [i.strip() for i in (payload.study_ids or []) if isinstance(i, str)]
    ids = [i.rstrip("/").rsplit("/", 1)[-1] for i in ids]
    ids = [i for i in ids if STUDY_ID_RE.match(i)]
    if ids:
        _remember_studies([{"study_id": i, "name": "", "url": ""} for i in ids])
    else:
        ids = _stored_study_ids()
    if not ids:
        return {"ok": False, "error": "Keine Studien bekannt. Nach einem Import sind sie gespeichert."}
    results = []
    for sid in ids:
        try:
            removed = lichess_export.prune_empty_chapters(token, sid)
            results.append({"study_id": sid, "url": "https://lichess.org/study/" + sid,
                            "removed": removed, "ok": True})
        except Exception as e:
            results.append({"study_id": sid, "ok": False, "error": str(e)})
        time.sleep(0.3)
    return {"ok": True,
            "removed": sum(r.get("removed", 0) for r in results),
            "studies": results}


# ---------------- Engine ----------------

_engine_lock = threading.Lock()
_engines = {}


def _engine_service():
    user = _user()
    with _engine_lock:
        service = _engines.get(user["id"])
        if service is None:
            service = eng.EngineService(user["db_path"], user)
            _engines[user["id"]] = service
        return service


@atexit.register
def _shutdown_engines():
    for service in list(_engines.values()):
        try:
            service.shutdown()
        except Exception:
            pass


class AnalyzeIn(BaseModel):
    mode: str = "quick"


class SettingsIn(BaseModel):
    settings: dict
    clear_token: bool = False


@app.post("/api/engine/analyze")
def engine_analyze(payload: AnalyzeIn):
    if not eng.configured_engine_path():
        return {"ok": False, "error": "Keine Engine konfiguriert. Trage unter Einstellungen einen Engine-Pfad ein."}
    username = _username()
    if not username:
        return {"ok": False, "error": "Bitte zuerst unter Einstellungen deinen Lichess-/Chess.com-Nutzernamen eintragen."}
    settings = storage.get_all_settings()
    games = elo.filter_games(_cached_games(), settings)
    fens = eng.collect_fens(games, username, payload.mode)
    queued = _engine_service().analyze(fens)
    return {"ok": True, "queued": queued, "status": engine_status()}


@app.post("/api/engine/stop")
def engine_stop():
    dropped = _engine_service().stop()
    return {"ok": True, "dropped": dropped, "status": engine_status()}


@app.get("/api/engine/status")
def engine_status():
    service = _engine_service()
    s = dict(service.status)
    s["eta_s"] = service.eta_seconds()
    return s


@app.get("/api/engine/test")
def engine_test():
    return _engine_service().test()


@app.get("/api/engine/detect")
def engine_detect():
    """Suche nach einer lokalen Stockfish-Installation."""
    found = []
    for name in ("stockfish", "stockfish.exe", "stockfish-avx2", "stockfish-windows-x86-64-avx2.exe"):
        p = shutil.which(name)
        if p:
            found.append(p)
    # data/engine Ordner
    edir = os.path.join(paths.DATA_DIR, "engine")
    if os.path.isdir(edir):
        for fn in sorted(os.listdir(edir)):
            full = os.path.join(edir, fn)
            if os.path.isfile(full) and ("stockfish" in fn.lower()):
                found.append(full)
    return {"paths": list(dict.fromkeys(found))}


# ---------------- Settings ----------------

@app.get("/api/settings")
def get_settings():
    s = storage.get_all_settings()
    token, source = _lichess_token()
    # Token nie im Klartext ausliefern, nur "ist gesetzt" und woher er kommt.
    s["lichess_token_set"] = "true" if token else "false"
    s["lichess_token_source"] = source
    s["lichess_token"] = ""
    return s


@app.post("/api/settings")
def set_settings(payload: SettingsIn):
    if payload.clear_token:
        storage.set_setting("lichess_token", "")
    for k, v in payload.settings.items():
        if k not in storage.DEFAULTS:
            continue
        if k == "lichess_token" and not str(v).strip():
            continue  # leeres Feld = bestehenden Token behalten
        storage.set_setting(k, v)
    return {"ok": True}
