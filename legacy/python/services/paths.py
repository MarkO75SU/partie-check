"""Zentrale Pfade der App.

Mit der Umgebungsvariablen ``FIDA_DATA_DIR`` laesst sich das komplette
Datenverzeichnis umlenken (z. B. auf ein persistentes Volume bei Hosting).
Ohne Angabe bleibt es beim Ordner ``data/`` im Repository-Wurzelverzeichnis
(die Python-Referenz selbst liegt unter ``legacy/python/``).
"""
import os

from . import env

# .env laden, bevor die Pfade gelesen werden (setzt keine vorhandenen Variablen).
env.load()

BASE_DIR = env.REPO_ROOT
DATA_DIR = os.path.abspath(os.environ.get("FIDA_DATA_DIR") or os.path.join(BASE_DIR, "data"))

# Bestehende Einzelnutzer-Datenbank = Konto des Betreibers.
OWNER_DB = os.path.join(DATA_DIR, "fide.db")
# Konten + Sitzungen (getrennt von den Schachdaten).
AUTH_DB = os.path.join(DATA_DIR, "auth.db")
# Je Nutzer eine eigene Datenbank, damit Daten nie vermischt werden.
USERS_DIR = os.path.join(DATA_DIR, "users")
# Exporte (PGN-Batches) je Nutzer.
EXPORT_DIR = os.path.join(DATA_DIR, "export")


def ensure_dirs():
    for path in (DATA_DIR, USERS_DIR, EXPORT_DIR):
        os.makedirs(path, exist_ok=True)


def user_db_path(user_id):
    """Datenbankdatei eines Nutzers (nur bekannte ID-Zeichen, kein Pfad-Trick)."""
    if not user_id or not all(c.isalnum() or c in "-_" for c in user_id):
        raise ValueError("Ungueltige Nutzer-ID.")
    ensure_dirs()
    return os.path.join(USERS_DIR, user_id + ".db")
