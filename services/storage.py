"""Persistenz-Schicht: SQLite-DB + Einstellungen.

Mehrbenutzer-Betrieb: Jede Anfrage laeuft im Kontext genau eines Nutzers.
Der Kontext (Datenbankdatei + Nutzerdatensatz) wird von der Auth-Middleware
gesetzt (``set_db``) und am Ende der Anfrage wieder zurueckgesetzt. Ohne
Kontext verweigert die Schicht den Zugriff - so kann kein Endpunkt versehentlich
in der Datenbank des Betreibers landen.
"""
import contextvars
import json
import os
import sqlite3
import threading

from . import paths

DATA_DIR = paths.DATA_DIR
DB_PATH = paths.OWNER_DB

_lock = threading.Lock()

# AKTUELLER Nutzerkontext. None = kein Nutzer (Zugriff wird abgelehnt).
_DB_PATH = contextvars.ContextVar("fide_db_path", default=None)
_CURRENT_USER = contextvars.ContextVar("fide_user", default=None)

BOOL_KEYS = ("lichess_enabled", "chesscom_enabled", "combine_sources", "youth")

DEFAULTS = {
    # Kein Standard-Nutzername: neue Konten sollen nicht versehentlich die
    # Partien des Betreibers laden.
    "username": "",
    "lichess_enabled": "true",
    "chesscom_enabled": "true",
    "combine_sources": "false",
    # Umrechnung Lichess-Rapid -> FIDE (Offset-Modell, FIDE = Lichess + offset)
    "lichess_offset": "-120",
    # Umrechnung Chess.com-Rapid -> FIDE. Auch Chess.com liegt ueber FIDE,
    # daher negativer Offset. Der frueher hier gespeicherte Wert +250 hatte
    # die falsche Richtung (siehe Migration in init_db).
    "chesscom_offset": "-150",
    # Niveauabhaengigkeit des Offsets in Punkten je 400 Ratingpunkte Abstand
    # zur Referenzwertung 1500. 0 = konstantes Offset.
    "offset_slope": "40",
    # Breite der Konfidenzbaender der Schaetzung (Punkte, +/-)
    "lichess_uncertainty": "150",
    "chesscom_uncertainty": "200",
    # Start-Rating der Simulation ("" = automatisch: FIDE-Aequivalent des ersten Gegners)
    "start_rating": "",
    "k40_games": "30",
    # FIDE-Jugendregel: K=40 fuer Spieler unter 18, solange Wertung < 2300
    "youth": "false",
    # Zeitkontrollen (leer = alle). Lichess "600+0" = 10+0; Chess.com "600" = 10|0
    "lichess_tc": "600+0",
    "engine_path": "",
    "engine_threads": "4",
    "engine_hash": "256",
    "engine_depth": "12",
    "engine_seconds": "0.25",
    "current_lichess_rapid": "",
    "current_chesscom_rapid": "",
    # Persoenliche Plattform-Kalibrierung (Wertung in wertung.py)
    # t_fide_est = Zielwert beim Anker; erst setzen, wenn eine echte
    # Brett-Turnierleistung vorliegt.
    "t_fide_est": "800",
    # Anker = Online-Rating zum Kalibrierzeitpunkt. Leer = aktuelles Rating
    # aus current_*_rapid, damit der Anker nicht veraltet.
    "anchor_lichess": "",
    "anchor_chesscom": "",
    # Lichess-Import: OAuth-Token mit Scope study:write (wird maskiert ausgeliefert)
    "lichess_token": "",
    "study_visibility": "unlisted",
    # Vom Lichess-Import erzeugte Studien (JSON-Liste), fuer spaeteres Aufraeumen
    "lichess_studies": "[]",
}


def _normalize_setting(key, value):
    """Booleans einheitlich als 'true'/'false' speichern/lesen.

    Das Frontend sendet echte JSON-Booleans; ohne Normalisierung landet
    ``str(True) == "True"`` in der DB, während die Abfragen auf ``"true"``
    prüfen – dadurch wurden Lichess/Chess.com als deaktiviert behandelt und
    der Download speicherte 0 neue Partien.
    """
    if isinstance(value, bool):
        return "true" if value else "false"
    if key in BOOL_KEYS:
        s = str(value).strip().lower()
        if s in ("true", "1", "yes", "on"):
            return "true"
        if s in ("false", "0", "no", "off", ""):
            return "false"
    return value if isinstance(value, str) else str(value)


# ---- Nutzerkontext -------------------------------------------------------

def set_db(path, user=None):
    """Datenbank + Nutzer fuer den aktuellen Kontext setzen.

    Liefert ein Token, das mit ``reset_db`` wieder zurueckgesetzt wird.
    """
    if not path:
        raise ValueError("Datenbankpfad fehlt.")
    return (_DB_PATH.set(path), _CURRENT_USER.set(user))


def reset_db(token):
    try:
        db_token, user_token = token
    except (TypeError, ValueError):
        return
    _CURRENT_USER.reset(user_token)
    _DB_PATH.reset(db_token)


def current_db():
    path = _DB_PATH.get()
    if not path:
        raise RuntimeError("Kein Nutzerkontext gesetzt - Zugriff verweigert.")
    return path


def current_user():
    """Aktueller Nutzer als dict (oder None)."""
    return _CURRENT_USER.get()


def current_user_id():
    user = _CURRENT_USER.get()
    return user.get("id") if user else None


def _connect():
    path = current_db()
    directory = os.path.dirname(path)
    if directory:
        os.makedirs(directory, exist_ok=True)
    conn = sqlite3.connect(path)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode=WAL")
    conn.execute("PRAGMA synchronous=NORMAL")
    return conn


def init_db(path=None):
    """Schema anlegen. Ohne ``path`` wird die Datenbank des aktuellen Kontexts genommen."""
    if not path:
        current_db()  # fail-closed: ohne Kontext keine Initialisierung
    token = set_db(path) if path else None
    with _lock:
        conn = _connect()
        try:
            conn.executescript(
                """
                CREATE TABLE IF NOT EXISTS games (
                    id TEXT PRIMARY KEY,
                    source TEXT NOT NULL,
                    played_at INTEGER,
                    white TEXT,
                    black TEXT,
                    white_elo INTEGER,
                    black_elo INTEGER,
                    result TEXT,
                    color TEXT,
                    user_elo INTEGER,
                    opp_elo INTEGER,
                    time_control TEXT,
                    termination TEXT,
                    eco TEXT,
                    opening TEXT,
                    pgn TEXT
                );
                CREATE INDEX IF NOT EXISTS idx_games_played ON games(played_at);
                CREATE INDEX IF NOT EXISTS idx_games_source ON games(source);
                CREATE TABLE IF NOT EXISTS settings (
                    key TEXT PRIMARY KEY,
                    value TEXT
                );
                CREATE TABLE IF NOT EXISTS analysis (
                    fen TEXT PRIMARY KEY,
                    score_cp INTEGER,
                    mate_ply INTEGER,
                    best_uci TEXT,
                    depth INTEGER
                );
                """
            )
            # Alte, falsch gespeicherte Booleans ("True"/"False") normalisieren.
            for key in BOOL_KEYS:
                conn.execute(
                    "UPDATE settings SET value = lower(value) "
                    "WHERE key=? AND lower(value) IN ('true','false')",
                    (key,),
                )
            # Einmalige Migration: chesscom_offset hatte den Default +250 und
            # damit die falsche Richtung (Online-Wertungen liegen ueber FIDE).
            # Nur unveraenderte Altwerte werden ersetzt, eigene Werte bleiben.
            if conn.execute(
                "SELECT 1 FROM settings WHERE key='migration_chesscom_offset_v2'"
            ).fetchone() is None:
                row = conn.execute(
                    "SELECT value FROM settings WHERE key='chesscom_offset'"
                ).fetchone()
                if row is not None and str(row["value"]).strip() in ("250", "+250", "250.0"):
                    conn.execute(
                        "UPDATE settings SET value='-150' WHERE key='chesscom_offset'"
                    )
                conn.execute(
                    "INSERT OR REPLACE INTO settings(key,value) "
                    "VALUES('migration_chesscom_offset_v2','1')"
                )
            conn.commit()
        finally:
            conn.close()
            if token is not None:
                reset_db(token)


def get_setting(key, default=None):
    val = get_raw_setting(key)
    if val is None:
        return DEFAULTS.get(key, default)
    return _normalize_setting(key, val)


def get_raw_setting(key):
    conn = _connect()
    try:
        row = conn.execute("SELECT value FROM settings WHERE key=?", (key,)).fetchone()
        return row["value"] if row else None
    finally:
        conn.close()


def set_setting(key, value):
    value = _normalize_setting(key, value)
    with _lock:
        conn = _connect()
        try:
            conn.execute(
                "INSERT INTO settings(key,value) VALUES(?,?) "
                "ON CONFLICT(key) DO UPDATE SET value=excluded.value",
                (key, value),
            )
            conn.commit()
        finally:
            conn.close()


def get_all_settings():
    conn = _connect()
    try:
        rows = conn.execute("SELECT key, value FROM settings").fetchall()
        stored = {r["key"]: r["value"] for r in rows}
    finally:
        conn.close()
    merged = dict(DEFAULTS)
    merged.update(stored)
    for key in BOOL_KEYS:
        if key in merged:
            merged[key] = _normalize_setting(key, merged[key])
    return merged


_GAME_SQL = """INSERT OR REPLACE INTO games
    (id, source, played_at, white, black, white_elo, black_elo, result,
     color, user_elo, opp_elo, time_control, termination, eco, opening, pgn)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)"""


def _game_tuple(g):
    return (
        g["id"], g["source"], g.get("played_at"), g.get("white"),
        g.get("black"), g.get("white_elo"), g.get("black_elo"),
        g.get("result"), g.get("color"), g.get("user_elo"),
        g.get("opp_elo"), g.get("time_control"), g.get("termination"),
        g.get("eco"), g.get("opening"), g.get("pgn"),
    )


def upsert_game(g):
    upsert_games([g])


def upsert_games(games):
    """Batch-Insert in einer Transaktion (deutlich schneller als Einzel-Commits)."""
    if not games:
        return
    with _lock:
        conn = _connect()
        try:
            conn.executemany(_GAME_SQL, [_game_tuple(g) for g in games])
            conn.commit()
        finally:
            conn.close()


def count_games(source=None):
    conn = _connect()
    try:
        if source:
            row = conn.execute("SELECT COUNT(*) c FROM games WHERE source=?", (source,)).fetchone()
        else:
            row = conn.execute("SELECT COUNT(*) c FROM games").fetchone()
        return row["c"]
    finally:
        conn.close()


def get_games(source=None):
    """Alle Partien, chronologisch sortiert."""
    conn = _connect()
    try:
        if source:
            rows = conn.execute(
                "SELECT * FROM games WHERE source=? ORDER BY played_at, id", (source,)
            ).fetchall()
        else:
            rows = conn.execute("SELECT * FROM games ORDER BY played_at, id").fetchall()
        return [dict(r) for r in rows]
    finally:
        conn.close()


def last_played_at(source=None):
    conn = _connect()
    try:
        if source:
            row = conn.execute(
                "SELECT MAX(played_at) m FROM games WHERE source=?", (source,)
            ).fetchone()
        else:
            row = conn.execute("SELECT MAX(played_at) m FROM games").fetchone()
        return row["m"]
    finally:
        conn.close()


# ---- Engine-Eval-Cache (FEN -> Wert) ----

def has_eval(fen):
    conn = _connect()
    try:
        row = conn.execute("SELECT 1 FROM analysis WHERE fen=?", (fen,)).fetchone()
        return row is not None
    finally:
        conn.close()


def get_eval(fen):
    conn = _connect()
    try:
        row = conn.execute("SELECT * FROM analysis WHERE fen=?", (fen,)).fetchone()
        return dict(row) if row else None
    finally:
        conn.close()


def set_eval(fen, score_cp, mate_ply, best_uci, depth):
    with _lock:
        conn = _connect()
        try:
            conn.execute(
                "INSERT OR REPLACE INTO analysis(fen, score_cp, mate_ply, best_uci, depth) "
                "VALUES(?,?,?,?,?)",
                (fen, score_cp, mate_ply, best_uci, depth),
            )
            conn.commit()
        finally:
            conn.close()


def eval_count():
    conn = _connect()
    try:
        row = conn.execute("SELECT COUNT(*) c FROM analysis").fetchone()
        return row["c"]
    finally:
        conn.close()


def load_all_evals():
    """Alle Evals als dict {fen: {mate_ply, score_cp, best_uci}} in den Speicher laden."""
    conn = _connect()
    try:
        rows = conn.execute("SELECT fen, mate_ply, score_cp, best_uci FROM analysis").fetchall()
        return {r["fen"]: {"mate_ply": r["mate_ply"], "score_cp": r["score_cp"],
                           "best_uci": r["best_uci"]} for r in rows}
    finally:
        conn.close()



