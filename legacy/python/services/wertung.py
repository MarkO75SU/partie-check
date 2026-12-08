"""Turnierleistung, FIDE-Erstwertung und DWZ (Erst-DWZ + Folge-DWZ).

DWZ: Wertungsordnung des DSB, gültig ab 8. Juni 2026.
FIDE: Rating Regulations, gültig ab 1. März 2024 (Änderung 1. Oktober 2025).

Geprüft am 13.11.2026 gegen:
  - deutschland-rechner.de/dwz-rechner (Stand 23.09.2026, Sekundärquelle),
  - DSB WO 2026, Abschnitte 3.3-3.6, Anhang 1.2/1.3, Anhang 4,
  - FIDE Handbook B.02, Abschnitte 7.1.4, 7.2.1, 8.1-8.3.

Bewusste Abweichung zum ersten Entwurf: ``fide_initial`` rechnet nach FIDE 8.2
(Ra inklusive zweier fiktiver Remis-Gegner mit 1800, Höchstwert 2200), nicht
nur mit der Turnierleistung. Die reine Leistung liefert ``fide_performance``.

Nicht abgebildet: Sonderwertung (>300 über DWZ, 3.6.3), Gegner ohne DWZ,
gemeinsame Iteration mehrerer Neulinge (Anhang 1.1), Verfall von Restpartien,
FIDE-Elo als erste DWZ, Schnell-/Blitzschach.
"""
from __future__ import annotations

import math
from dataclasses import dataclass
from statistics import NormalDist

_N = NormalDist()
SIGMA = 200 * 2 ** 0.5  # Normalverteilungsmodell von DWZ und FIDE (~282,84)

# --- Parameter ------------------------------------------------------------
FIDE_FLOOR = 1400          # Untergrenze seit 01.03.2024 (vorher 1000)
FIDE_MAX_INITIAL = 2200    # 8.2.3: Höchstwert der Erstwertung
FIDE_HYPO_OPP = 1800.0     # 8.2.2: zwei fiktive Gegner, beide Remis
FIDE_MIN_GAMES = 5         # 7.1.4
DWZ_FLOOR = 1100           # kleinste DWZ
DWZ_MIN_GAMES = 5          # 3.4
DWZ_MIN_POINTS = 0.5       # mindestens ein halber Punkt
K_MAX = 80.0


def _round_half_up(x: float, digits: int = 0) -> float:
    """Kaufmännisch runden (0,5 vom Nullpunkt weg), nicht Python-Banker's Round."""
    f = 10 ** digits
    return math.copysign(math.floor(abs(x) * f + 0.5) / f, x)


@dataclass
class Game:
    opp: float     # Wertung des Gegners (Elo bzw. DWZ, je nach Rechner)
    score: float   # 1, 0.5, 0


def expected(own: float, opp: float) -> float:
    """Gewinnerwartung P(D), D = own - opp (Normalverteilung, sigma = 200*sqrt(2))."""
    return _N.cdf((own - opp) / SIGMA)


def _points(games: list[Game]) -> float:
    return sum(g.score for g in games)


def _avg_opp(games: list[Game]) -> float:
    return sum(g.opp for g in games) / len(games)


# --- Turnierleistung ------------------------------------------------------
def fide_performance(games: list[Game]) -> float:
    """Ø Gegner + dp(Prozentscore), dp auf ±800 begrenzt (FIDE 8.1.1)."""
    p = _points(games) / len(games)
    dp = 800.0 if p >= 1 else -800.0 if p <= 0 else SIGMA * _N.inv_cdf(p)
    return _avg_opp(games) + max(-800.0, min(800.0, dp))


def dwz_performance(games: list[Game]) -> float | None:
    """Rh: Wertung, bei der die Punkterwartung genau der Punktzahl entspricht.

    100 % -> fiktives Remis gegen den Gegnerschnitt, 0 Punkte -> None (3.6).
    """
    pts = _points(games)
    if pts <= 0:
        return None
    gs = list(games)
    if pts >= len(gs):
        gs.append(Game(_avg_opp(games), 0.5))
        pts += 0.5
    lo, hi = -2000.0, 6000.0
    for _ in range(80):
        mid = (lo + hi) / 2
        if sum(expected(mid, g.opp) for g in gs) < pts:
            lo = mid
        else:
            hi = mid
    return (lo + hi) / 2


# --- FIDE-Erstwertung -----------------------------------------------------
def fide_initial(games: list[Game]) -> dict:
    """Erstwertung nach FIDE 8.2: Ru = Ra + dp.

    Ra ist der Schnitt der Gegner zuzüglich zweier fiktiver Gegner mit 1800,
    gegen die je ein Remis gewertet wird. Veröffentlicht wird ab 1400 (7.2.1).
    """
    n, pts = len(games), _points(games)
    if n < FIDE_MIN_GAMES:
        return {"status": "zu wenige Partien", "need": FIDE_MIN_GAMES - n,
                "points": pts}
    if pts <= 0:
        # 8.2.1: ein Null-Ergebnis im ersten Turnier wird gestrichen.
        return {"status": "keine Punkte", "points": pts}

    ra = (sum(g.opp for g in games) + 2 * FIDE_HYPO_OPP) / (n + 2)
    p = (pts + 1.0) / (n + 2)  # zwei fiktive Remis = ein Punkt
    dp = max(-800.0, min(800.0, SIGMA * _N.inv_cdf(p)))
    ru = int(min(FIDE_MAX_INITIAL, _round_half_up(ra + dp)))
    return {
        "status": "veröffentlicht" if ru >= FIDE_FLOOR
        else f"unter Untergrenze {FIDE_FLOOR}: wird nicht veröffentlicht",
        "published": ru >= FIDE_FLOOR,
        "initial": ru,                    # Ru nach 8.2.3
        "performance": int(_round_half_up(fide_performance(games))),
        "ra": round(ra, 1),               # Gegnerschnitt inkl. 2 x 1800
        "p": round(p, 4),                 # Punktquote inkl. 2 Remis
        "dp": int(_round_half_up(dp)),
        "games": n,
        "points": pts,
    }


# --- DWZ ------------------------------------------------------------------
def dwz_first(games: list[Game]) -> dict:
    """Erst-DWZ (Index 1), kleinste Erst-DWZ ist 1100 (3.4)."""
    n, pts = len(games), _points(games)
    if n < DWZ_MIN_GAMES or pts < DWZ_MIN_POINTS:
        return {"status": "keine Erst-DWZ",
                "grund": f"mind. {DWZ_MIN_GAMES} Partien und {DWZ_MIN_POINTS} Punkte nötig"}
    ri = max(0.0, dwz_performance(games))
    if ri < 1100:
        r1 = 1100 + 9 * 0.08 * ri / 11
    elif ri < 2000:
        r1 = ri + 0.08 * (2000 - ri)
    else:
        r1 = ri
    return {"status": "ok", "leistung": int(_round_half_up(ri)),
            "erst_dwz": max(int(DWZ_FLOOR), int(_round_half_up(r1)))}


_K0 = {
    "jung":   [60, 60, 48, 46, 44, 42, 40, 38, 36, 34, 32],  # <=25 J., DWZ < 2200
    "alt":    [60, 60, 44, 42, 40, 38, 36, 34, 32, 30, 28],  # >=26 J., DWZ < 2000
    "stark":  [60, 60, 41, 39, 37, 35, 33, 31, 29, 27, 25],  # >=26 J. ab 2000 / <=25 J. ab 2200
}


def dwz_k(dwz: float, index: int, age: int, w: float, we: float) -> float:
    """Entwicklungsfaktor K = K0 · b + a, auf 0,1 gerundet, höchstens 80 (Anhang 1.3)."""
    if age <= 25:
        row = _K0["stark"] if dwz >= 2200 else _K0["jung"]
    else:
        row = _K0["stark"] if dwz >= 2000 else _K0["alt"]
    k0 = row[min(max(index, 1), 11) - 1]
    a = 0.0
    if w >= we:
        if age <= 20 and dwz < 2000:
            a = (2000 - dwz) / 30
        elif age >= 21 and dwz < 1600:
            a = 4.0
    b = (dwz + 800) / 2400 if (w < we and dwz < 1600) else 1.0
    return min(K_MAX, _round_half_up(k0 * b + a, 1))


def dwz_update(dwz: float, index: int, age: int, games: list[Game]) -> dict:
    """Folge-DWZ: Rn = R0 + K · (W − We), Untergrenze 1100 (3.5)."""
    w = _points(games)
    we = sum(expected(dwz, g.opp) for g in games)
    k = dwz_k(dwz, index, age, w, we)
    rn = max(int(DWZ_FLOOR), int(_round_half_up(dwz + k * (w - we))))
    return {"punkte": w, "erwartung": round(we, 3), "K": k,
            "neue_dwz": rn, "index": index + 1}


# --- Persönliche Plattform-Kalibrierung -----------------------------------
# T ist ein PLATZHALTER, kein Messwert. Sobald eine echte Brett-Turnierleistung
# vorliegt (dwz_performance bzw. fide_performance), T auf diesen Wert setzen
# und die Anker auf die Online-Wertungen desselben Zeitraums legen.
T_FIDE_EST = 800
PLATFORM_ANCHOR = {"lichess": 952, "chesscom": 437}  # Online-Rating zum Kalibrierzeitpunkt
BAND_BASE = 250      # Skalenunsicherheit
BAND_GROWTH = 0.10   # zusätzliche Unsicherheit je Punkt Abstand zum Anker


def personal_fide(rating: float, source: str, target: float = T_FIDE_EST,
                  slope: float = 1.0, anchor: float | None = None) -> dict:
    """Beide Plattformen liefern beim Ankerwert exakt ``target``.

    Danach zählt nur die Veränderung des jeweiligen Online-Ratings. ``anchor``
    überschreibt den Modul-Standard (z. B. mit dem aktuell gespeicherten
    Online-Rating), damit die Anker nicht veralten.
    """
    ref = PLATFORM_ANCHOR[source] if anchor is None else float(anchor)
    est = target + slope * (rating - ref)
    band = BAND_BASE + BAND_GROWTH * abs(rating - ref)
    return {
        "estimate": int(_round_half_up(est)),
        "low": int(_round_half_up(est - band)),
        "high": int(_round_half_up(est + band)),
        "official": False,
        "label": "interne Schätzung, nicht FIDE-fähig",
    }


def personal_fide_settings(rating: float, source: str,
                           settings: dict | None = None) -> dict:
    """``personal_fide`` mit Zielwert und Anker aus den Einstellungen.

    Reihenfolge für den Anker: ``anchor_<source>`` -> ``current_<source>_rapid``
    -> ``PLATFORM_ANCHOR``. So veraltet der Anker nicht, solange er leer bleibt.
    """
    from . import storage  # lokal, damit das Rechenmodul ohne DB nutzbar bleibt

    settings = settings or storage.get_all_settings()

    def _num(value, fallback):
        try:
            return float(str(value).strip())
        except (TypeError, ValueError):
            return fallback

    target = _num(settings.get("t_fide_est"), T_FIDE_EST)
    anchor = _num(settings.get("anchor_" + source), None)
    if anchor is None:
        anchor = _num(settings.get("current_" + source + "_rapid"), None)

    out = personal_fide(rating, source, target=target, anchor=anchor)
    out["target"] = round(target, 1)
    out["anchor"] = round(float(anchor if anchor is not None
                                else PLATFORM_ANCHOR[source]), 1)
    return out


if __name__ == "__main__":
    # Referenzbeispiel des DWZ-Rechners: 1650-12, 41 J. -> 1667
    ex = [Game(1720, 1), Game(1580, .5), Game(1810, 0), Game(1690, 1), Game(1540, .5)]
    print("Erwachsener :", dwz_update(1650, 12, 41, ex))
    print("Jugendlicher:", dwz_update(1650, 12, 15, ex))   # -> 1677

    # Eigene Lage: 5 Partien gegen ~1200er, 0,5 Punkte
    mine = [Game(1200, 0), Game(1150, .5), Game(1250, 0), Game(1180, 0), Game(1220, 0)]
    print("FIDE-Erst  :", fide_initial(mine))
    print("Erst-DWZ    :", dwz_first(mine))
