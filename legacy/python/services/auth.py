"""Konten, Passwoerter und Sitzungen (ohne externe Abhaengigkeiten)."""
import hashlib
import hmac
import os
import re
import secrets
import sqlite3
import threading
import time

from . import paths

_lock = threading.Lock()

SESSION_DAYS = 30
MIN_PASSWORD = 8
MAX_NAME = 32
NAME_RE = re.compile(r"^[A-Za-z0-9._-]{3,%d}$" % MAX_NAME)

# Einfache Brute-Force-Bremse (pro Prozess, pro Nutzername).
MAX_FAILURES = 8
FAILURE_WINDOW = 15 * 60
BLOCK_SECONDS = 5 * 60
_failures = {}


def _connect():
    paths.ensure_dirs()
    conn = sqlite3.connect(paths.AUTH_DB)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode=WAL")
    conn.execute("PRAGMA synchronous=NORMAL")
    return conn


def init_db():
    with _lock:
        conn = _connect()
        try:
            conn.executescript(
                """
                CREATE TABLE IF NOT EXISTS users (
                    id TEXT PRIMARY KEY,
                    name TEXT NOT NULL UNIQUE COLLATE NOCASE,
                    pass_hash TEXT NOT NULL,
                    is_owner INTEGER NOT NULL DEFAULT 0,
                    db_path TEXT NOT NULL,
                    created_at INTEGER NOT NULL
                );
                CREATE TABLE IF NOT EXISTS sessions (
                    token TEXT PRIMARY KEY,
                    user_id TEXT NOT NULL,
                    created_at INTEGER NOT NULL,
                    expires_at INTEGER NOT NULL
                );
                CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
                CREATE INDEX IF NOT EXISTS idx_sessions_expires ON sessions(expires_at);
                """
            )
            conn.commit()
        finally:
            conn.close()


# ---- Passwoerter ---------------------------------------------------------

def _hash_password(password, salt=None):
    salt = salt or secrets.token_hex(16)
    rounds = 240000
    digest = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"),
                                 bytes.fromhex(salt), rounds)
    return "pbkdf2_sha256$%d$%s$%s" % (rounds, salt, digest.hex())


def _check_password(password, stored):
    try:
        algo, rounds, salt, expected = (stored or "").split("$", 3)
        if algo != "pbkdf2_sha256":
            return False
        digest = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"),
                                     bytes.fromhex(salt), int(rounds))
        return hmac.compare_digest(digest.hex(), expected)
    except (ValueError, TypeError):
        return False


def _public(row):
    if row is None:
        return None
    return {
        "id": row["id"],
        "name": row["name"],
        "is_owner": bool(row["is_owner"]),
        "db_path": row["db_path"],
        "created_at": row["created_at"],
    }


# ---- Konten --------------------------------------------------------------

def validate_credentials(name, password):
    name = (name or "").strip()
    password = password or ""
    if not NAME_RE.match(name):
        raise ValueError("Nutzername: 3-%d Zeichen, erlaubt sind Buchstaben, Ziffern, "
                         "Punkt, Unterstrich und Bindestrich." % MAX_NAME)
    if len(password) < MIN_PASSWORD:
        raise ValueError("Das Passwort braucht mindestens %d Zeichen." % MIN_PASSWORD)
    return name, password


def count_users():
    conn = _connect()
    try:
        return conn.execute("SELECT COUNT(*) c FROM users").fetchone()["c"]
    finally:
        conn.close()


def get_user(user_id):
    conn = _connect()
    try:
        row = conn.execute("SELECT * FROM users WHERE id=?", (user_id,)).fetchone()
        return _public(row)
    finally:
        conn.close()


def get_user_by_name(name):
    conn = _connect()
    try:
        row = conn.execute("SELECT * FROM users WHERE name=?", (name,)).fetchone()
        return _public(row)
    finally:
        conn.close()


def create_user(name, password, db_path=None, is_owner=False):
    """Neues Konto anlegen. Liefert den Nutzerdatensatz (ohne Passwort)."""
    name, password = validate_credentials(name, password)
    uid = secrets.token_hex(12)
    db_path = db_path or paths.user_db_path(uid)
    with _lock:
        conn = _connect()
        try:
            conn.execute(
                "INSERT INTO users(id, name, pass_hash, is_owner, db_path, created_at) "
                "VALUES(?,?,?,?,?,?)",
                (uid, name, _hash_password(password), 1 if is_owner else 0,
                 db_path, int(time.time())),
            )
            conn.commit()
            row = conn.execute("SELECT * FROM users WHERE id=?", (uid,)).fetchone()
            return _public(row)
        except sqlite3.IntegrityError:
            raise ValueError("Dieser Nutzername ist bereits vergeben.")
        finally:
            conn.close()


def verify(name, password):
    """Name/Passwort pruefen. Liefert den Nutzer oder None."""
    conn = _connect()
    try:
        row = conn.execute("SELECT * FROM users WHERE name=?", ((name or "").strip(),)).fetchone()
        if row is None or not _check_password(password or "", row["pass_hash"]):
            return None
        return _public(row)
    finally:
        conn.close()


def set_password(user_id, password):
    if len(password or "") < MIN_PASSWORD:
        raise ValueError("Das Passwort braucht mindestens %d Zeichen." % MIN_PASSWORD)
    with _lock:
        conn = _connect()
        try:
            conn.execute("UPDATE users SET pass_hash=? WHERE id=?",
                         (_hash_password(password), user_id))
            conn.commit()
        finally:
            conn.close()


def delete_user(user_id):
    """Konto loeschen (nicht den Betreiber). Liefert den Datensatz fuer die Dateiaufraeumung."""
    with _lock:
        conn = _connect()
        try:
            row = conn.execute("SELECT * FROM users WHERE id=?", (user_id,)).fetchone()
            if row is None:
                return None
            if row["is_owner"]:
                raise ValueError("Das Betreiberkonto kann nicht geloescht werden.")
            conn.execute("DELETE FROM sessions WHERE user_id=?", (user_id,))
            conn.execute("DELETE FROM users WHERE id=?", (user_id,))
            conn.commit()
            return _public(row)
        finally:
            conn.close()


# ---- Sitzungen -----------------------------------------------------------

def create_session(user_id):
    token = secrets.token_urlsafe(32)
    now = int(time.time())
    expires = now + SESSION_DAYS * 86400
    with _lock:
        conn = _connect()
        try:
            conn.execute("DELETE FROM sessions WHERE expires_at < ?", (now,))
            conn.execute(
                "INSERT INTO sessions(token, user_id, created_at, expires_at) VALUES(?,?,?,?)",
                (token, user_id, now, expires),
            )
            conn.commit()
        finally:
            conn.close()
    return token, expires


def user_from_session(token):
    if not token:
        return None
    conn = _connect()
    try:
        row = conn.execute(
            "SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id "
            "WHERE s.token=? AND s.expires_at > ?",
            (token, int(time.time())),
        ).fetchone()
        return _public(row)
    finally:
        conn.close()


def delete_session(token):
    if not token:
        return
    with _lock:
        conn = _connect()
        try:
            conn.execute("DELETE FROM sessions WHERE token=?", (token,))
            conn.commit()
        finally:
            conn.close()


def delete_user_sessions(user_id, keep_token=None):
    with _lock:
        conn = _connect()
        try:
            if keep_token:
                conn.execute("DELETE FROM sessions WHERE user_id=? AND token<>?",
                             (user_id, keep_token))
            else:
                conn.execute("DELETE FROM sessions WHERE user_id=?", (user_id,))
            conn.commit()
        finally:
            conn.close()


# ---- Konfiguration -------------------------------------------------------

def registration_allowed():
    value = (os.environ.get("FIDA_ALLOW_REGISTRATION") or "1").strip().lower()
    return value not in ("0", "false", "no", "off")


def secure_cookies():
    value = (os.environ.get("FIDA_SECURE_COOKIES") or "0").strip().lower()
    return value in ("1", "true", "yes", "on")


# ---- Brute-Force-Bremse --------------------------------------------------

def _entry(key):
    now = time.time()
    item = _failures.get(key)
    if item and now - item["first"] > FAILURE_WINDOW:
        _failures.pop(key, None)
        item = None
    return item


def blocked(key):
    item = _entry(key)
    return bool(item and item.get("blocked_until", 0) > time.time())


def note_failure(key):
    now = time.time()
    item = _entry(key)
    if item is None:
        item = {"count": 0, "first": now, "blocked_until": 0}
        _failures[key] = item
    item["count"] += 1
    if item["count"] >= MAX_FAILURES:
        item["blocked_until"] = now + BLOCK_SECONDS


def clear_failures(key):
    _failures.pop(key, None)
