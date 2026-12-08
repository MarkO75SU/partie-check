"""Liest eine lokale .env-Datei (ohne Zusatzabhaengigkeit).

Unterstuetzte Syntax: ``KEY=WERT`` je Zeile, ``#`` als Kommentar, optional
einfache oder doppelte Anfuehrungszeichen um den Wert. Bereits gesetzte
Umgebungsvariablen haben Vorrang (die Datei ueberschreibt nichts).

Die Python-Referenz liegt unter ``legacy/python/``; ``.env`` und ``data/``
bleiben im Repository-Wurzelverzeichnis (drei Ebenen hoeher).
"""
import os

REPO_ROOT = os.path.abspath(
    os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "..")
)
BASE_DIR = REPO_ROOT
ENV_PATH = os.path.join(REPO_ROOT, ".env")

# Reihenfolge = Vorrang. FIDA_API_KEY ist der in diesem Projekt genutzte Name.
LICHESS_TOKEN_VARS = ("FIDA_API_KEY", "FIDE_API_KEY", "LICHESS_TOKEN")


def load(path=ENV_PATH):
    """Variablen aus .env in os.environ setzen (ohne bestehende zu ueberschreiben)."""
    if not os.path.isfile(path):
        return 0
    loaded = 0
    try:
        with open(path, encoding="utf-8-sig") as fh:
            for raw in fh:
                line = raw.strip()
                if not line or line.startswith("#") or "=" not in line:
                    continue
                key, value = line.split("=", 1)
                key = key.strip()
                if key.startswith("export "):
                    key = key[len("export "):].strip()
                if not key or key in os.environ:
                    continue
                value = value.strip()
                if len(value) >= 2 and value[0] == value[-1] and value[0] in ("'", '"'):
                    value = value[1:-1]
                os.environ[key] = value
                loaded += 1
    except OSError:
        return loaded
    return loaded


def lichess_token():
    """Lichess-Token aus der Umgebung. Liefert (token, variablenname)."""
    for name in LICHESS_TOKEN_VARS:
        value = (os.environ.get(name) or "").strip().strip("'\"")
        if value:
            return value, name
    return "", ""
