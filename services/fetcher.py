"""Lichess- & Chess.com-Fetcher. Sanft: offizielle APIs, Cache, Backoff, User-Agent."""
import contextvars
import io
import json
import re
import time
from datetime import datetime, timezone

import chess.pgn
import httpx

from . import storage

UA = "fide-rechner/0.1 (personal local tool; contact: local)"

_DEFAULT_STATUS = {"state": "idle", "message": "", "done": 0, "total": 0, "source": None}
STATUS = dict(_DEFAULT_STATUS)
# Ein Status je Nutzer - Downloads laufen pro Konto getrennt.
STATUS_BY_USER = {}
_CURRENT_STATUS = contextvars.ContextVar("fetch_status", default=None)


def status_for(user_id):
    if not user_id:
        return STATUS
    st = STATUS_BY_USER.get(user_id)
    if st is None:
        st = dict(_DEFAULT_STATUS)
        STATUS_BY_USER[user_id] = st
    return st


def get_status(user_id):
    return dict(status_for(user_id))


def is_running(user_id):
    return status_for(user_id).get("state") == "running"


def _set_status(state, message="", done=0, total=0, source=None):
    st = _CURRENT_STATUS.get() or STATUS
    st.update({"state": state, "message": message, "done": done, "total": total, "source": source})


def set_current_user(user_id):
    """Status-Kontext im aktuellen Thread auf diesen Nutzer setzen.

    Muss vor dem Download gesetzt werden, damit auch fruehe Fehler (z. B. beim
    Lesen der Einstellungen) im richtigen Nutzerstatus landen.
    """
    _CURRENT_STATUS.set(status_for(user_id))


def set_error(message):
    """Fehlerstatus setzen, damit das Frontend nicht ewig auf 'running' wartet."""
    _set_status("error", message)


def _is_true(value):
    return str(value).strip().lower() in ("true", "1", "yes", "on")


def _get(url, params=None, retries=2, timeout=90):
    for attempt in range(retries):
        try:
            r = httpx.get(url, params=params, headers={"User-Agent": UA},
                          timeout=timeout, follow_redirects=True)
        except httpx.RequestError as e:
            if attempt == retries - 1:
                raise
            time.sleep(min(8, 2 ** attempt))
            continue
        if r.status_code == 429:
            wait = float(r.headers.get("Retry-After", 5))
            time.sleep(wait)
            continue
        r.raise_for_status()
        return r
    raise RuntimeError("Rate limited: %s" % url)


def _parse_utc(date_str, time_str):
    if not date_str:
        return None
    t = (date_str + " " + (time_str or "00:00:00")).replace(".", "-", 2)
    # Format: YYYY-MM-DD HH:MM:SS
    m = re.match(r"(\d{4})[-.](\d{2})[-.](\d{2})[ T]?(\d{2}):(\d{2}):(\d{2})", t)
    if not m:
        return None
    dt = datetime(int(m.group(1)), int(m.group(2)), int(m.group(3)),
                  int(m.group(4)), int(m.group(5)), int(m.group(6)), tzinfo=timezone.utc)
    return int(dt.timestamp())


def _game_from_headers(node, source, username, tc=None, end_time=None, game_id=None):
    h = node.headers
    uname_l = username.lower()
    white = h.get("White", "")
    black = h.get("Black", "")
    if white.lower() == uname_l:
        color = "white"
    elif black.lower() == uname_l:
        color = "black"
    else:
        color = None

    def _int(s):
        try:
            return int(s)
        except (TypeError, ValueError):
            return None

    white_elo = _int(h.get("WhiteElo"))
    black_elo = _int(h.get("BlackElo"))
    user_elo = white_elo if color == "white" else black_elo
    opp_elo = black_elo if color == "white" else white_elo

    played = end_time if end_time else _parse_utc(h.get("UTCDate"), h.get("UTCTime"))

    if game_id is None:
        game_id = h.get("GameId") or h.get("Site", "")
    if source == "chesscom":
        game_id = str(game_id).split("/")[-1] if game_id else ""

    return {
        "id": "%s:%s" % (source, game_id),
        "source": source,
        "played_at": played,
        "white": white,
        "black": black,
        "white_elo": white_elo,
        "black_elo": black_elo,
        "result": h.get("Result", "*"),
        "color": color,
        "user_elo": user_elo,
        "opp_elo": opp_elo,
        "time_control": tc or h.get("TimeControl", ""),
        "termination": h.get("Termination", ""),
        "eco": h.get("ECO", ""),
        "opening": h.get("Opening", ""),
        "pgn": str(node),
    }


def _store_lichess_pgn(text, username, progress_cb=None):
    """Parsed einen Lichess-PGN-Stream und speichert alle Partien."""
    games = []
    pgn_io = io.StringIO(text)
    while True:
        node = chess.pgn.read_game(pgn_io)
        if node is None:
            break
        g = _game_from_headers(node, "lichess", username)
        if g["color"] is None:
            continue
        games.append(g)
    if progress_cb:
        progress_cb(len(games), None)
    storage.upsert_games(games)
    return len(games)


def _month_start(dt):
    return dt.replace(day=1, hour=0, minute=0, second=0, microsecond=0)


def _next_month(dt):
    if dt.month == 12:
        return dt.replace(year=dt.year + 1, month=1, day=1)
    return dt.replace(month=dt.month + 1, day=1)


def fetch_lichess(username, tc_filter=None, progress_cb=None):
    """Lade Lichess-Rapid in Monats-Blöcken (sanft, vermeidet grosse Einzel-Requests)."""
    _set_status("running", "Lade Lichess-Partien (monatsweise)...", source="lichess")
    base = "https://lichess.org/api/games/user/%s" % username

    created_ms = None
    try:
        prof = _get("https://lichess.org/api/user/%s" % username).json()
        storage.set_setting("current_lichess_rapid",
                            str(prof.get("perfs", {}).get("rapid", {}).get("rating", "")))
        created_ms = prof.get("createdAt")
    except Exception as e:
        _set_status("running", "Profil nicht lesbar: %s" % e, source="lichess")

    # Startpunkt: letzte gespeicherte Partie (minus 1 Tag Überlappung) oder Kontoerstellung
    last = storage.last_played_at("lichess")
    if last:
        start = datetime.fromtimestamp(last - 86400, tz=timezone.utc)
    elif created_ms:
        start = datetime.fromtimestamp(created_ms / 1000, tz=timezone.utc)
    else:
        start = datetime(2024, 1, 1, tzinfo=timezone.utc)
    start = _month_start(start)
    now = datetime.now(timezone.utc)

    chunks = []
    cur = start
    while cur <= now:
        nxt = _next_month(cur)
        chunks.append((cur, nxt))
        cur = nxt

    _set_status("running", "Lichess: %d Monats-Blöcke" % len(chunks),
                total=len(chunks), source="lichess")
    stored = 0
    for i, (c_start, c_end) in enumerate(chunks):
        params = {"rated": "true", "perfType": "rapid", "moves": "true",
                  "clocks": "true", "opening": "true",
                  "since": str(int(c_start.timestamp() * 1000)),
                  "until": str(int(c_end.timestamp() * 1000))}
        n_this = 0
        try:
            r = _get(base, params=params, timeout=90)
            n_this = _store_lichess_pgn(r.text, username, progress_cb=progress_cb)
            stored += n_this
        except Exception as e:
            _set_status("running", "Block %d/%d: %s" % (i + 1, len(chunks), e),
                        done=i + 1, total=len(chunks), source="lichess")
            continue
        _set_status("running", "Lichess: Block %d/%d (%d Partien)" % (i + 1, len(chunks), n_this),
                    done=i + 1, total=len(chunks), source="lichess")
        if progress_cb:
            progress_cb(stored, len(chunks))
    _set_status("done", "Lichess: %d Partien gespeichert" % stored, source="lichess")
    return stored


def fetch_chesscom(username, delay=0.6, progress_cb=None):
    """Lade alle Rapid-Partien (10|0) via offizielle public API (Archive)."""
    _set_status("running", "Lade Chess.com-Archive...", source="chesscom")
    archives = _get("https://api.chess.com/pub/player/%s/games/archives" % username).json().get("archives", [])
    _set_status("running", "Chess.com: %d Monats-Archive gefunden" % len(archives),
                total=len(archives), source="chesscom")
    stored = 0
    for i, url in enumerate(archives):
        if i > 0:
            time.sleep(delay)
        try:
            data = _get(url).json()
        except Exception as e:
            _set_status("running", "Archiv %d/%d: %s" % (i + 1, len(archives), e),
                        done=i + 1, total=len(archives), source="chesscom")
            continue
        batch = []
        for g in data.get("games", []):
            if g.get("time_class") != "rapid":
                continue
            if not g.get("pgn"):
                continue
            node = chess.pgn.read_game(io.StringIO(g["pgn"]))
            if node is None:
                continue
            game = _game_from_headers(node, "chesscom", username,
                                      tc=g.get("time_control"), end_time=g.get("end_time"),
                                      game_id=g.get("uuid"))
            if game["color"] is None:
                continue
            batch.append(game)
            stored += 1
        storage.upsert_games(batch)
        _set_status("running", "Chess.com: Archiv %d/%d" % (i + 1, len(archives)),
                    done=i + 1, total=len(archives), source="chesscom")
        if progress_cb:
            progress_cb(stored, len(archives))
    try:
        stats = _get("https://api.chess.com/pub/player/%s/stats" % username).json()
        storage.set_setting("current_chesscom_rapid", str(stats.get("chess_rapid", {}).get("last", {}).get("rating", "")))
    except Exception:
        pass
    _set_status("done", "Chess.com: %d Partien gespeichert" % stored, source="chesscom")
    return stored


def fetch_all(user):
    """Fuehre alle aktivierten Quellen aus. Wird in einem Thread aufgerufen.

    ``user`` ist der Nutzerdatensatz (``id`` + ``db_path``). Der Datenbank-
    Kontext muss vom Aufrufer gesetzt sein; der Status wird pro Nutzer gefuehrt.
    """
    user_id = user.get("id") if isinstance(user, dict) else None
    set_current_user(user_id)
    s = storage.get_all_settings()
    username = (s.get("username") or "").strip()
    if not username:
        _set_status("error", "Bitte zuerst unter Einstellungen deinen Lichess-/Chess.com-Nutzernamen eintragen.")
        return 0
    total = 0
    if _is_true(s.get("lichess_enabled", "true")):
        total += fetch_lichess(username)
    if _is_true(s.get("chesscom_enabled", "true")):
        total += fetch_chesscom(username)
    _set_status("done", "Fertig: %d neue Partien gespeichert" % total)
    return total
