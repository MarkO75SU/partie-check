"""Plattform-Vergleich: Rating-Verlauf, Form und Trefferquote nach Gegnerstärke.

Reine Auswertung der gespeicherten Partien - keine Simulation, keine Schätzung.

Wichtig: Die Quellen liefern die Ratings unterschiedlich.
  * Lichess (PGN-Header): `user_elo`/`opp_elo` gelten VOR der Partie.
  * Chess.com (API):      `user_elo`/`opp_elo` gelten NACH der Partie.
Wer die Chess.com-Werte als Vorwertung liest, verschiebt den Ratingabstand pro
Partie um rund 2·|Änderung| - und zwar genau in Richtung des Ergebnisses
(Sieg => eigener Wert höher, Gegnerwert tiefer). Das erzeugt das Artefakt
"gewinnt nur gegen Schwächere, verliert nur gegen Stärkere".

Messwerte aus der Datenbank (vor der Korrektur):
  chesscom: Δ bei Siegen −18,3, bei Niederlagen +17,8  -> Schieflage 36,0
  nach +d : −9,8 / +9,8                                 -> Schieflage 19,6
  nach +2d: −1,6 / +1,6                                 -> Schieflage  3,3  (korrekt)
Bei Lichess bleibt die Schieflage in allen Varianten gleich (22,9) - sie ist
dort echt und kein Messfehler.

Die Korrektur ist eine NÄHERUNG: sie unterstellt, dass sich der Gegner
spiegelbildlich zum eigenen Rating bewegt. Das gilt nur, solange beide Seiten
denselben K-Faktor haben; bei Provisonalwertungen und wenigen Gegnerpartien
weicht es ab. Partien mit einem Sprung über `MAX_STEP` werden deshalb
verworfen, weil dort vermutlich Partien in der Serie fehlen.
"""
from __future__ import annotations

from .wertung import expected

# (von, bis, Label) für d = Gegner-Elo − eigene Elo, halboffen [von, bis)
BUCKETS = [
    (200, 10_000, "≥200 stärker"),
    (100, 200, "100–200 stärker"),
    (50, 100, "50–100 stärker"),
    (-50, 50, "±50 (gleich stark)"),
    (-100, -50, "50–100 schwächer"),
    (-200, -100, "100–200 schwächer"),
    (-10_000, -200, "≥200 schwächer"),
]

MA_WINDOW = 50        # gleitender Schnitt im Rating-Verlauf
EQUAL_BAND = 50       # |Δ| <= 50 gilt als "gleich stark"
MAX_STEP = 20         # größere Rating-Sprünge: Serie vermutlich lückenhaft
                      # (größter echter Schritt außerhalb der Provisonalphase: 16)
RATING_IS_POST = {"chesscom": True, "lichess": False}
DAY = 86_400


def user_score(g) -> float | None:
    """Eigener Punkt aus PGN-Ergebnis und Farbe: 1, 0.5, 0 oder None."""
    r = g.get("result")
    if r == "1/2-1/2":
        return 0.5
    if r == "1-0":
        return 1.0 if g.get("color") == "white" else 0.0
    if r == "0-1":
        return 0.0 if g.get("color") == "white" else 1.0
    return None


def _to_pre(rows, source):
    """Setzt `own`/`opp` auf die Vorwertung der Partie. Gibt (rows, verworfen)."""
    for r in rows:
        r["own_post"] = r["own"]
        r["opp_post"] = r["opp"]
        r["usable"] = True

    if not RATING_IS_POST.get(source, False):
        return rows, 0

    dropped = 0
    prev_post = None
    for r in rows:
        if prev_post is None:
            # Erste Partie der Serie: ihre Vorwertung ist nicht rekonstruierbar
            r["usable"] = False
            dropped += 1
        else:
            # Änderung in DIESER Partie = Nachwertung − Nachwertung der Vorpartie
            d = r["own_post"] - prev_post
            if abs(d) > MAX_STEP:
                r["usable"] = False
                dropped += 1
            else:
                r["own"] = prev_post
                r["opp"] = r["opp_post"] + d   # Gegner bewegte sich gegengleich
        prev_post = r["own_post"]
    return rows, dropped


def _prepare(games, source):
    rows = []
    for g in games:
        if source and g.get("source") != source:
            continue
        s = user_score(g)
        if s is None or g.get("user_elo") is None or g.get("opp_elo") is None:
            continue
        rows.append({
            "t": g.get("played_at") or 0,
            "own": float(g["user_elo"]),
            "opp": float(g["opp_elo"]),
            "score": s,
        })
    rows.sort(key=lambda x: x["t"])
    return _to_pre(rows, source)


def _pct(points, n):
    return round(100.0 * points / n, 1) if n else None


def _wdl(games):
    w = sum(1 for g in games if g["score"] == 1.0)
    d = sum(1 for g in games if g["score"] == 0.5)
    return w, d, len(games) - w - d


def _moving_average(values, window):
    out, total = [], 0.0
    for i, v in enumerate(values):
        total += v
        if i >= window:
            total -= values[i - window]
        out.append(round(total / min(i + 1, window), 1))
    return out


def _stats(sel):
    """Punktequote gegen die Elo-Erwartung für eine Auswahl von Partien."""
    n = len(sel)
    if not n:
        return {"games": 0, "wins": 0, "draws": 0, "losses": 0,
                "score_pct": None, "expected_pct": None, "delta_pct": None}
    w, d, l = _wdl(sel)
    exp = sum(expected(g["own"], g["opp"]) for g in sel) / n
    score_pct = _pct(sum(g["score"] for g in sel), n)
    return {
        "games": n,
        "wins": w, "draws": d, "losses": l,
        "score_pct": score_pct,
        "expected_pct": round(100.0 * exp, 1),
        "delta_pct": round(score_pct - 100.0 * exp, 1),
    }


def _delta_pct(sel):
    """Punkte minus Elo-Erwartung in Prozentpunkten. Rechnet die Gegnerstärke
    heraus - anders als die reine Punktequote, die beim Vergleich zweier
    Zeitfenster mit unterschiedlich starken Gegnern in die Irre führt."""
    if not sel:
        return None
    pts = sum(g["score"] for g in sel)
    exp = sum(expected(g["own"], g["opp"]) for g in sel)
    return round(100.0 * (pts - exp) / len(sel), 1)


def _form(games):
    if not games:
        return None
    w, d, l = _wdl(games)
    n = len(games)
    half = n // 2
    first = games[:half]
    second = games[half:]
    first_pct = _pct(sum(g["score"] for g in first), len(first)) if first else None
    second_pct = _pct(sum(g["score"] for g in second), len(second)) if second else None
    first_d = _delta_pct(first)
    second_d = _delta_pct(second)
    return {
        "n": n,
        "wins": w, "draws": d, "losses": l,
        "score_pct": _pct(sum(g["score"] for g in games), n),
        "delta_pct": _delta_pct(games),
        "avg_own": round(sum(g["own"] for g in games) / n, 1),
        "avg_opp": round(sum(g["opp"] for g in games) / n, 1),
        "first_half_pct": first_pct,
        "second_half_pct": second_pct,
        # Trend auf Basis von delta_pct: die Gegnerstärke ist herausgerechnet.
        # Die reine Quotendifferenz bleibt als Nebenwert erhalten.
        "first_half_delta": first_d,
        "second_half_delta": second_d,
        "trend": None if first_d is None or second_d is None
        else round(second_d - first_d, 1),
        "trend_basis": "delta_pct",
        "trend_score_pct": None if first_pct is None or second_pct is None
        else round(second_pct - first_pct, 1),
    }


def _buckets(games):
    rows = []
    for lo, hi, label in BUCKETS:
        sel = [g for g in games if lo <= (g["opp"] - g["own"]) < hi]
        row = {"label": label}
        row.update(_stats(sel))
        row["avg_diff"] = round(sum(g["opp"] - g["own"] for g in sel) / len(sel), 0) \
            if sel else None
        rows.append(row)
    return rows


def _split(games):
    """Dreiergruppe nach Ratingabstand: stärker / gleich (±50) / schwächer."""
    def band(lo, hi):
        return [g for g in games if lo <= (g["opp"] - g["own"]) < hi]

    return {
        "stronger": _stats(band(EQUAL_BAND, 10_000)),
        "even": _stats(band(-EQUAL_BAND, EQUAL_BAND)),
        "weaker": _stats(band(-10_000, -EQUAL_BAND)),
    }


def pre_ratings(games):
    """`id` -> (eigen_pre, gegner_pre) für die Vorwertung jeder Partie.

    Gedacht für Rechnungen, die nicht über `compare` laufen (z. B. die
    FIDE-Simulation in `elo.py`): dort wurde `opp_elo` bisher als Gegnerstärke
    verwendet, obwohl Chess.com die Nachwertung liefert (Fehler dort ~8–17
    Punkte, weil direkt nach der Partie gerechnet wird).

    Partien ohne rekonstruierbare Vorwertung fehlen im Ergebnis nicht, sie
    liefern die unveränderten Rohwerte.
    """
    groups = {}
    for g in games:
        groups.setdefault(g.get("source"), []).append(g)

    out = {}
    for source, gs in groups.items():
        rows = [{"id": g.get("id"),
                 "t": g.get("played_at") or 0,
                 "own": float(g["user_elo"]),
                 "opp": float(g["opp_elo"])}
                for g in gs
                if g.get("user_elo") is not None and g.get("opp_elo") is not None]
        rows.sort(key=lambda r: r["t"])
        analysed, _ = _to_pre(rows, source)
        for r in analysed:
            out[r["id"]] = (r["own"], r["opp"])
    return out


def compare(games, source=None, days=30, n=None, ma_window=MA_WINDOW):
    """Kennzahlen einer Quelle: Verlauf (alle Partien), Form/Buckets im Fenster.

    `days` = Zeitfenster in Tagen, gerechnet rückwärts ab der letzten Partie der
    Quelle (nicht ab "heute", damit alte Datenbestände nicht leer laufen).
    `days=0` oder `None` = alle Partien. `n` überschreibt das Fenster mit den
    letzten n Partien (Altverhalten).
    """
    rows, dropped = _prepare(games, source)
    usable = [g for g in rows if g["usable"]]
    if not rows:
        return {"source": source, "count": 0, "history": [], "form": None,
                "split": _split([]), "buckets": _buckets([]), "dropped": 0,
                "window": {"days": days, "n": 0, "since": None, "until": None},
                "first_played": None, "last_played": None}

    history = [{"t": g["t"], "r": round(g["own"])} for g in rows]
    for row, ma in zip(history, _moving_average([g["own"] for g in rows], ma_window)):
        row["ma"] = ma

    last_t = rows[-1]["t"]
    if n:
        win = usable[-max(1, int(n)):]
        since = win[0]["t"] if win else None
    elif days and int(days) > 0:
        since = last_t - int(days) * DAY
        win = [g for g in usable if g["t"] >= since]
    else:
        since = None
        win = usable

    near = _pct(sum(1 for g in win if abs(g["opp"] - g["own"]) <= EQUAL_BAND), len(win))
    return {
        "source": source,
        "count": len(rows),
        "first_played": rows[0]["t"],
        "last_played": last_t,
        "start_rating": round(rows[0]["own_post"]),
        # Aktuellster gespeicherter Stand: bei Chess.com die Nachwertung der
        # letzten Partie (= Wert aus den Einstellungen), bei Lichess die
        # Vorwertung, weil die API nichts anderes liefert.
        "current_rating": round(rows[-1]["own_post"]),
        "avg_opp": round(sum(g["opp"] for g in usable) / len(usable), 1) if usable else None,
        "score_pct": _pct(sum(g["score"] for g in usable), len(usable)),
        "history": history,
        # Partien ohne rekonstruierbare Vorwertung (erste Partie, Lücken)
        "dropped": dropped,
        "corrected": bool(RATING_IS_POST.get(source, False)),
        "window": {"days": int(days) if days else 0, "n": len(win),
                   "since": since, "until": last_t},
        "form": _form(win),
        "near_pct": near,
        "hint_narrow_pairing": bool(near is not None and near >= 90),
        "split": _split(win),
        "buckets": _buckets(win),
    }
