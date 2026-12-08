"""FIDE-Elo-Simulation + Lichess/Chess.com -> FIDE Umrechnung."""
from . import analyse, storage, wertung

# FIDE-Grenzen fuer die K-Faktor-Wahl (Handbook B.02, 8.3)
K_JUNIOR_MAX = 2300.0   # Jugendliche: K=40 nur unterhalb dieser Wertung
K_MASTER = 2400.0       # einmal erreicht -> dauerhaft K=10

# Niveauabhaengigkeit des Online->FIDE-Offsets. Die Werte sind Faustregeln,
# keine Messung: der Abstand ist bei 1500 verankert und waechst zu niedrigeren
# Wertungen hin, weil die Online-Skalen dort typischerweise staerker
# aufgeblaeht sind. ``offset_slope`` = 0 ergibt wieder ein konstantes Offset.
OFFSET_REF_RATING = 1500.0
OFFSET_MIN = -250.0
OFFSET_MAX = 0.0


def fide_offset(source, rating=None, settings=None):
    """Offset-Modell: FIDE = OnlineRating + offset(rating).

    ``rating`` ist die Online-Wertung, fuer die umgerechnet wird; ohne Angabe
    gilt der Basiswert bei ``OFFSET_REF_RATING``. Der Offset wird auf
    [``OFFSET_MIN``, ``OFFSET_MAX``] begrenzt, damit extreme Online-Werte keine
    unsinnigen FIDE-Zahlen erzeugen.
    """
    settings = settings or storage.get_all_settings()
    if source == "lichess":
        base = float(settings.get("lichess_offset", -120))
    else:
        base = float(settings.get("chesscom_offset", -150))
    if rating is None:
        return base
    slope = float(settings.get("offset_slope", 40))
    offset = base + slope * (float(rating) - OFFSET_REF_RATING) / 400.0
    return max(OFFSET_MIN, min(OFFSET_MAX, offset))


def to_fide(rating, source, settings=None):
    if rating is None:
        return None
    return round(float(rating) + fide_offset(source, rating, settings))


def filter_games(games, settings=None):
    """Zeitkontroll-Filter anwenden (leer = alle)."""
    settings = settings or storage.get_all_settings()
    lichess_tc = (settings.get("lichess_tc") or "").strip()
    out = []
    for g in games:
        if g.get("source") == "lichess" and lichess_tc:
            if g.get("time_control") != lichess_tc:
                continue
        # chess.com: nur rapid (bereits beim Fetch gefiltert)
        out.append(g)
    return out


def expected_score(ra, rb):
    """Erwartungswert nach FIDE, inkl. 400-Punkte-Regel.

    Ratingdifferenzen ueber 400 werden fuer die Berechnung auf 400 gekappt
    (FIDE Handbook B.02, 8.3.1) - sonst wuerde der Erwartungswert bei sehr
    ungleichen Gegnern unrealistisch stark in Richtung 0 bzw. 1 laufen.
    """
    diff = max(-400.0, min(400.0, float(rb) - float(ra)))
    return 1.0 / (1.0 + 10.0 ** (diff / 400.0))


def k_factor(games_played, rating, reached_master, settings=None):
    """FIDE-K-Faktor fuer die naechste Partie.

    Reihenfolge entspricht den FIDE-Regeln:

    - K=10, sobald die Wertung einmal 2400 erreicht hat (bleibt bestehen,
      auch wenn sie spaeter wieder faellt)
    - K=40 fuer Jugendliche unter 2300 (Setting ``youth``)
    - K=40 fuer die ersten ``k40_games`` gewerteten Partien
    - sonst K=20
    """
    settings = settings or storage.get_all_settings()
    if reached_master:
        return 10.0
    youth = str(settings.get("youth", "false")).strip().lower() == "true"
    if youth and rating < K_JUNIOR_MAX:
        return 40.0
    if games_played < int(settings.get("k40_games", 30)):
        return 40.0
    return 20.0


def simulate(games, source=None):
    """Simuliere FIDE-Elo Partie fuer Partie.

    Wendet die FIDE-Regeln an, soweit sie aus Online-Daten ableitbar sind:
    400-Punkte-Kappung, K-Faktor-Stufen (40/20/10) und die
    Jugend-Regel (K=40 unter 2300, wenn ``youth`` aktiv ist).

    Returns dict {source, start, final, points, games}.
    points: [{t, rating, delta, opp, result, k}]
    """
    settings = storage.get_all_settings()
    # Vorwertungen NACH der Quellen-Eigenschaft (Chess.com liefert Nachwerte).
    # Vor dem Filtern bilden, damit die Serie vollständig bleibt.
    pre = analyse.pre_ratings(games)
    if source:
        games = [g for g in games if g["source"] == source]
    games = filter_games(games, settings)

    # chronologisch sortieren
    games = sorted(games, key=lambda g: (g.get("played_at") or 0, g.get("id") or ""))

    # Start-Rating
    start_setting = (settings.get("start_rating") or "").strip()
    if start_setting:
        rating = float(start_setting)
    else:
        first_opp = None
        if games:
            first_pre = pre.get(games[0].get("id"))
            first_opp = to_fide(first_pre[1] if first_pre else games[0].get("opp_elo"),
                                games[0]["source"], settings)
        rating = first_opp if first_opp is not None else 1000.0

    start = rating
    reached_master = rating >= K_MASTER
    rated = 0  # zaehlt nur wirklich gewertete Partien (nicht die uebersprungenen)

    points = []
    for g in games:
        own_pre, opp_pre = pre.get(g.get("id"), (None, g.get("opp_elo")))
        opp = to_fide(opp_pre, g["source"], settings)
        if opp is None:
            continue
        result = g.get("result")
        color = g.get("color")
        if result == "1-0":
            score = 1.0 if color == "white" else 0.0
        elif result == "0-1":
            score = 0.0 if color == "white" else 1.0
        elif result == "1/2-1/2":
            score = 0.5
        else:
            continue
        k = k_factor(rated, rating, reached_master, settings)
        exp = expected_score(rating, opp)
        delta = k * (score - exp)
        rating += delta
        rated += 1
        if rating >= K_MASTER:
            reached_master = True
        points.append({
            "t": g.get("played_at"),
            "rating": round(rating, 1),
            "delta": round(delta, 1),
            "opp": opp,
            "online": own_pre if own_pre is not None else g.get("user_elo"),
            "result": result,
            "k": k,
            "color": color,
        })

    return {
        "source": source,
        "start": round(start, 1),
        "final": round(rating, 1) if points else round(start, 1),
        "games": len(points),
        "points": points,
    }


def estimate(settings=None):
    """Aktuelle Punktzahl: Online-Rating -> FIDE (niveauabhaengiger Offset)."""
    settings = settings or storage.get_all_settings()
    out = {"lichess": None, "chesscom": None}
    lr = settings.get("current_lichess_rapid", "") or ""
    cr = settings.get("current_chesscom_rapid", "") or ""
    if lr:
        lr = int(lr)
        f = to_fide(lr, "lichess", settings)
        band = int(float(settings.get("lichess_uncertainty", 150)))
        off = fide_offset("lichess", lr, settings)
        out["lichess"] = {
            "online": lr,
            "fide": f,
            "low": round(f - band),
            "high": round(f + band),
            "offset": round(off, 1),
            "band": band,
            "method": "Lichess-Rapid: FIDE = Lichess %+.0f bei %d, Konfidenz +/-%d"
                      % (off, lr, band),
            "warning": "Kein offizieller Wert. Das Band ist eine grobe Faustregel, "
                       "keine statistisch hergeleitete Unsicherheit.",
        }
        out["lichess"]["personal"] = wertung.personal_fide_settings(lr, "lichess", settings)
    if cr:
        cr = int(cr)
        f = to_fide(cr, "chesscom", settings)
        band = int(float(settings.get("chesscom_uncertainty", 200)))
        off = fide_offset("chesscom", cr, settings)
        out["chesscom"] = {
            "online": cr,
            "fide": f,
            "low": round(f - band),
            "high": round(f + band),
            "offset": round(off, 1),
            "band": band,
            "method": "Chess.com-Rapid: FIDE = Chess.com %+.0f bei %d, Konfidenz +/-%d"
                      % (off, cr, band),
            "warning": "Sehr grobe Schaetzung. Chess.com-Rapid und FIDE liegen "
                       "unterschiedlich weit auseinander, je nach Niveau und Population.",
        }
        out["chesscom"]["personal"] = wertung.personal_fide_settings(cr, "chesscom", settings)
    return out
