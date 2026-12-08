"""Isolationstest: zwei Konten duerfen ihre Daten nicht gegenseitig sehen.

Start:  python tests/test_isolation.py
Nutzt ein temporaeres Datenverzeichnis (FIDA_DATA_DIR), laesst data/ unberuehrt.
"""
import os
import shutil
import sys
import tempfile

TMP = tempfile.mkdtemp(prefix="fide-saas-test-")
os.environ["FIDA_DATA_DIR"] = TMP
os.environ["FIDA_ALLOW_REGISTRATION"] = "1"
os.environ.pop("FIDA_API_KEY", None)
os.environ.pop("FIDE_API_KEY", None)
os.environ.pop("LICHESS_TOKEN", None)

BASE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, BASE)

from fastapi.testclient import TestClient  # noqa: E402

import app as appmod  # noqa: E402
from services import auth, paths, storage  # noqa: E402

PASSED = []


def check(condition, message):
    if not condition:
        raise AssertionError(message)
    PASSED.append(message)


def game(game_id, source, color):
    return {
        "id": "%s:%s" % (source, game_id), "source": source, "played_at": 1700000000,
        "white": "owner" if color == "white" else "opp", "black": "opp" if color == "white" else "owner",
        "white_elo": 1000, "black_elo": 1000, "result": "1-0",
        "color": color, "user_elo": 1000, "opp_elo": 1000,
        "time_control": "600", "termination": "won", "eco": "C40",
        "opening": "King's Knight", "pgn": "",
    }


def add_games(db_path, user, count, source="lichess"):
    token = storage.set_db(db_path, user)
    try:
        storage.init_db()
        storage.upsert_games([game("%s-%d" % (source, i), source, "white") for i in range(count)])
    finally:
        storage.reset_db(token)


def main():
    client = TestClient(appmod.app, base_url="http://127.0.0.1")

    # 1) Ohne Anmeldung: Seiten leiten zur Einrichtung, APIs sind gesperrt.
    r = client.get("/", follow_redirects=False)
    check(r.status_code == 303 and r.headers["location"] == "/setup",
          "Start ohne Konto leitet zur Einrichtung")
    check(client.get("/api/games/summary").status_code == 401,
          "API ohne Anmeldung liefert 401")
    remote = TestClient(appmod.app, base_url="http://example.com")
    r = remote.post("/api/auth/setup", json={"name": "fremd", "password": "fremdpass123"})
    check(r.json().get("ok") is False, "Ersteinrichtung ist von aussen gesperrt")

    # 2) Betreiberkonto anlegen (bestehende Datenbank).
    r = client.post("/api/auth/setup", json={"name": "owner", "password": "ownerpass123"})
    check(r.status_code == 200 and r.json().get("ok"), "Einrichtung legt Betreiberkonto an")
    check(auth.get_user_by_name("owner")["db_path"] == paths.OWNER_DB,
          "Betreiberkonto liegt auf der bestehenden Datenbank")
    check(client.post("/api/auth/setup", json={"name": "x", "password": "abcdefgh"}).json()["ok"] is False,
          "Einrichtung ist nur einmal moeglich")

    # 3) Betreiberdaten anlegen und sehen.
    add_games(paths.OWNER_DB, auth.get_user_by_name("owner"), 2)
    r = client.get("/api/games/summary").json()
    check(r["total"] == 2, "Betreiber sieht die eigenen 2 Partien")

    # 4) Zweites Konto registrieren.
    r = client.post("/api/auth/register", json={"name": "bob", "password": "bobpass1234",
                                                "platform": "bobchess"})
    check(r.status_code == 200 and r.json().get("ok"), "Registrierung legt Konto an")
    bob = auth.get_user_by_name("bob")
    check(bob["db_path"] != paths.OWNER_DB and os.path.isfile(bob["db_path"]),
          "Neues Konto bekommt eine eigene Datenbankdatei")
    check(client.get("/api/games/summary").json()["total"] == 0,
          "Neues Konto sieht keine Partien des Betreibers")
    check(client.get("/api/training").json()["findings"] == [],
          "Neues Konto sieht keine Trainingsbefunde des Betreibers")
    check(client.get("/api/settings").json().get("username") == "bobchess",
          "Neues Konto hat den eigenen Nutzernamen")
    check(client.get("/api/settings").json().get("lichess_token_source") == "",
          "Neues Konto erbt keinen Lichess-Token aus der .env")

    # 5) Eigenes Konto befuellen - Betreiber bleibt unberuehrt.
    add_games(bob["db_path"], bob, 3, source="chesscom")
    check(client.get("/api/games/summary").json()["total"] == 3,
          "Bob sieht nur die eigenen 3 Partien")
    check(client.get("/api/export/lichess").json()["games"] == 0,
          "Bobs Export enthaelt keine Betreiber-Partien")

    # 6) Zurueck zum Betreiber: dessen Daten sind unveraendert.
    client.post("/api/auth/logout")
    r = client.post("/api/auth/login", json={"name": "owner", "password": "ownerpass123"})
    check(r.status_code == 200 and r.json().get("ok"), "Betreiber kann sich wieder anmelden")
    check(client.get("/api/games/summary").json()["total"] == 2,
          "Betreiberdaten sind nach dem zweiten Konto unveraendert")
    check(client.get("/api/export/lichess/pgn/missed").status_code == 404,
          "Betreiber sieht keinen fremden Export")

    # 7) Passwort aendern und neues Passwort pruefen.
    r = client.post("/api/account/password", json={"old": "ownerpass123", "new": "neuespass99"})
    check(r.status_code == 200 and r.json().get("ok"), "Passwortwechsel funktioniert")
    client.post("/api/auth/logout")
    check(client.post("/api/auth/login", json={"name": "owner", "password": "ownerpass123"}).json()["ok"] is False,
          "Altes Passwort funktioniert nach dem Wechsel nicht mehr")
    check(client.post("/api/auth/login", json={"name": "owner", "password": "neuespass99"}).json()["ok"],
          "Neues Passwort funktioniert")

    # 8) Betreiberkonto ist vor Loeschung geschuetzt, fremdes Konto nicht.
    check(client.post("/api/account/delete", json={"old": "neuespass99"}).json()["ok"] is False,
          "Betreiberkonto kann nicht geloescht werden")

    client.post("/api/auth/logout")
    client.post("/api/auth/login", json={"name": "bob", "password": "bobpass1234"})
    bob_db = auth.get_user_by_name("bob")["db_path"]
    r = client.post("/api/account/delete", json={"old": "bobpass1234"})
    check(r.status_code == 200 and r.json().get("ok"), "Eigenes Konto kann geloescht werden")
    check(auth.get_user_by_name("bob") is None, "Konto ist nach dem Loeschen weg")
    check(not os.path.exists(bob_db), "Datenbankdatei des Kontos ist entfernt")
    check(os.path.isfile(paths.OWNER_DB), "Betreiber-Datenbank bleibt bestehen")

    print("OK - %d Pruefungen bestanden" % len(PASSED))
    for item in PASSED:
        print("  + " + item)


if __name__ == "__main__":
    try:
        main()
    finally:
        shutil.rmtree(TMP, ignore_errors=True)
