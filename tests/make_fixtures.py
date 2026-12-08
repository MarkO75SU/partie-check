"""Erzeugt Testdaten fuer den Paritaetstest der Browser-Portierung.

Liest die echte Datenbank (nur lesend), waehlt eine Teilmenge Partien aus und
schreibt Erwartungswerte der Python-Implementierung nach tests/fixtures/.

Die Partien werden dabei anonymisiert (Namen ersetzt, Einstellungen entschaerft),
damit die Fixtures ins Repository duerfen und der Test in der CI laufen kann.

Aufruf:  python tests/make_fixtures.py
"""
import json
import os
import random
import re
import sys

BASE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
# Das Oracle (Rechenkerne der frueheren FastAPI-App) liegt im Wurzelverzeichnis
# und liest data/fide.db.
sys.path.insert(0, BASE)

from oracle import (analyse, detectors, elo, paths, storage,  # noqa: E402
                    wertung)
from oracle import lichess_export  # noqa: E402

OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "fixtures")
LIMIT_PER_SOURCE = 120
WITH_EVALS = 60


def main():
    os.makedirs(OUT, exist_ok=True)
    storage.set_db(paths.OWNER_DB)
    settings = storage.get_all_settings()
    games = storage.get_games()
    username = (settings.get("username") or "").strip()
    evals = storage.load_all_evals()

    # Partien mit Engine-Treffern bevorzugen, damit "verpasste Matts" geprueft werden.
    hits = []
    for g in games:
        ev = detectors._replay_cached(g, username)
        if not ev:
            continue
        if any(fen in evals for fen in ev.get("user_fens", [])):
            hits.append(g)
    random.seed(7)
    random.shuffle(hits)
    chosen = {g["id"]: g for g in hits[:WITH_EVALS]}

    by_source = {}
    for g in games:
        by_source.setdefault(g.get("source"), []).append(g)
    for source, gs in by_source.items():
        for g in gs[-LIMIT_PER_SOURCE:]:
            chosen.setdefault(g["id"], g)

    subset = sorted(chosen.values(), key=lambda g: (g.get("played_at") or 0, g["id"]))

    # --- Anonymisieren: Namen raus, damit die Fixtures ins Repository duerfen ---
    names = {}
    originals = {}
    def alias(name):
        key = str(name or "").strip().lower()
        if not key:
            return "?"
        if key not in names:
            names[key] = "user" if key == username.lower() else "spieler%d" % (len(names) + 1)
            originals[key] = str(name).strip()
        return names[key]

    def anonymize(g):
        out = dict(g)
        for field in ("white", "black"):
            out[field] = alias(g.get(field))
        pgn = g.get("pgn") or ""
        for field in ("White", "Black"):
            pgn = re.sub(r'\[' + field + r'\s+"[^"]*"\]',
                         '[' + field + ' "' + alias(g.get(field.lower())) + '"]', pgn)
        out["pgn"] = pgn
        # Chess.com schreibt Namen in den Termination-Text ("X won by resignation").
        term = str(g.get("termination") or "")
        if username:
            term = re.sub(re.escape(username), "user", term, flags=re.IGNORECASE)
        out["termination"] = term
        return out

    subset = [anonymize(g) for g in subset]
    username = "user"

    # Restliche Vorkommen (Termination-Kommentare, Site, Kommentare) ersetzen
    for g in subset:
        pgn = g.get("pgn") or ""
        for key, original in sorted(originals.items(), key=lambda kv: -len(kv[1])):
            if len(original) < 3:
                continue
            pgn = re.sub(re.escape(original), names[key], pgn, flags=re.IGNORECASE)
        g["pgn"] = pgn


    # Einstellungen fuer den Test entschaerfen (kein Token, keine Studien, kein Pfad)
    settings = dict(settings)
    for key in ("username", "username_lichess", "username_chesscom"):
        settings[key] = "user"
    settings["lichess_token"] = ""
    settings["lichess_studies"] = "[]"
    settings["engine_path"] = ""

    def strip(g):
        return {k: g.get(k) for k in (
            "id", "source", "played_at", "white", "black", "white_elo",
            "black_elo", "result", "color", "user_elo", "opp_elo",
            "time_control", "termination", "eco", "opening", "pgn")}

    expected = {
        "settings": settings,
        "username": username,
        "stats": _stats(subset),
        "elo": {
            "lichess": elo.simulate(subset, "lichess"),
            "chesscom": elo.simulate(subset, "chesscom"),
            "combined": elo.simulate(subset, None),
        },
        "estimate": elo.estimate(),
        "compare": {
            "lichess_90": analyse.compare(subset, "lichess", days=90),
            "lichess_all": analyse.compare(subset, "lichess", days=0),
            "chesscom_90": analyse.compare(subset, "chesscom", days=90),
            "chesscom_all": analyse.compare(subset, "chesscom", days=0),
        },
        "training": detectors.run_pass1(subset, username),
        "missed": detectors.missed_mates(subset, username),
        "pass2": detectors.run_pass2(subset, username),
        "export": _export_summary(subset, username),
        "replays": _replay_samples(subset[:40], username),
        "wertung": _wertung_samples(subset),
    }

    _write("games.json", [strip(g) for g in subset])
    _write("evals.json", [[fen, row["score_cp"], row["mate_ply"], row["best_uci"]]
                          for fen, row in storage.load_all_evals().items()])
    _write("expected.json", expected)

    total = sum(len(g.get("pgn") or "") for g in subset)
    print("Partien im Testset: %d, PGN-Bytes: %d" % (len(subset), total))
    print("Befunde Pass 1: %d, verpasste Matts: %d"
          % (len(expected["training"]), len(expected["missed"])))


def _stats(games):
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


def _export_summary(games, username):
    entries = lichess_export.collect(games, username)
    per_cat = {}
    for key, _ in lichess_export.CATEGORIES:
        items = [e for e in entries if key in e["tags"]]
        chunk = lichess_export.CHAPTERS_PER_STUDY
        per_cat[key] = {
            "games": len(items),
            "studies": (len(items) + chunk - 1) // chunk if items else 0,
        }
    return {
        "games": len({e["game"]["id"] for e in entries}),
        "categories": per_cat,
    }


def _replay_samples(games, username):
    out = {}
    for g in games:
        ev = detectors._replay_cached(g, username)
        if not ev:
            continue
        out[g["id"]] = {
            "blunders": ev["blunders"],
            "mate_scenarios": {str(k): v for k, v in ev["mate_scenarios"].items()},
            "clocks": ev["clocks"],
            "low_clock_moves": ev["low_clock_moves"],
            "user_fens": ev["user_fens"],
            "user_moves": ev["user_moves"],
            "lost_on_time": ev["lost_on_time"],
            "lost_on_time_ahead": ev["lost_on_time_ahead"],
            "mat_user_end": ev["mat_user_end"],
            "mat_opp_end": ev["mat_opp_end"],
        }
    return out


def _wertung_samples(games):
    rows = []
    for g in games[:200]:
        if g.get("user_elo") is None or g.get("opp_elo") is None:
            continue
        rows.append({"opp": g["opp_elo"], "score": analyse.user_score(g)})
    rows = [r for r in rows if r["score"] is not None]
    gs = [wertung.Game(r["opp"], r["score"]) for r in rows[:30]]
    out = {"games": rows[:30]}
    if len(gs) >= 5:
        out["fide_initial"] = wertung.fide_initial(gs)
        out["dwz_first"] = wertung.dwz_first(gs)
        out["fide_performance"] = wertung.fide_performance(gs)
        out["dwz_performance"] = wertung.dwz_performance(gs)
        out["dwz_update"] = wertung.dwz_update(1650, 12, 41, gs)
    return out


def _write(name, data):
    with open(os.path.join(OUT, name), "w", encoding="utf-8") as fh:
        json.dump(data, fh, ensure_ascii=False)
    print("geschrieben:", name)


if __name__ == "__main__":
    main()
