"""Skill-Detektoren: konkrete Schwaechstellen aus den Partien extrahieren.

Pass 1 (ohne Engine): Haengende Figuren, Matt-Technik (Endspiele K+X vs. K),
Eroeffnungs-Schwaechen, Zeitnot.
Pass 2 (mit Engine): verpasste Matts, verspielte Gewinnstellungen.
"""
import io
import re

import chess
import chess.pgn

from . import storage

PIECE_VALUES = {chess.PAWN: 1, chess.KNIGHT: 3, chess.BISHOP: 3,
                chess.ROOK: 5, chess.QUEEN: 9, chess.KING: 0}

COMBO_NAMES = {
    frozenset({chess.QUEEN}): ("K+D", "Mattsetzen mit Dame"),
    frozenset({chess.ROOK}): ("K+T", "Mattsetzen mit Turm"),
    frozenset({chess.BISHOP, chess.BISHOP}): ("K+L+L", "Mattsetzen mit zwei Laeufern"),
    frozenset({chess.KNIGHT, chess.BISHOP}): ("K+S+L", "Mattsetzen mit Springer und Laeufer"),
}


def _material(board, color):
    return sum(v * len(board.pieces(pt, color)) for pt, v in PIECE_VALUES.items())


def _parse_clock(comment):
    m = re.search(r"%clk\s+(\d+):(\d+):(\d+)", comment or "")
    if not m:
        return None
    return int(m.group(1)) * 3600 + int(m.group(2)) * 60 + int(m.group(3))


def _game_link(g):
    gid = (g.get("id") or "").split(":", 1)[-1]
    if g.get("source") == "lichess":
        return "https://lichess.org/%s" % gid
    return "https://www.chess.com/game/live/%s" % gid


def _replay(g, username):
    """Replay einer Partie und sammelt Roh-Events. Liefert dict oder None."""
    node = chess.pgn.read_game(io.StringIO(g.get("pgn", "")))
    if node is None:
        return None
    color = g.get("color")
    if color not in ("white", "black"):
        return None
    user_color = chess.WHITE if color == "white" else chess.BLACK

    result = g.get("result", "*")
    user_win = (result == "1-0" and color == "white") or (result == "0-1" and color == "black")
    user_draw = result == "1/2-1/2"

    blunders = []          # {fen, san, mat_lost}
    mate_scenarios = {}    # combo_key -> {"combo":str, "label":str, "converted":bool, "status":str, "fen":str}
    clocks = []            # remaining seconds after each user move
    low_clock_moves = []   # user moves with < 20s remaining
    user_fens = []         # FENs, an denen der User am Zug ist (fuer Pass 2)
    user_moves = []        # tatsaechlich gespielter Zug je user_fen (UCI)

    board = node.board()
    cur = node.next()
    while cur is not None and cur.move is not None:
        move = cur.move
        turn = board.turn
        is_user = (turn == user_color)

        # --- vor dem Zug: Matt-Szenario erkennen (User am Zug mit K+X vs. nacktem K)
        if is_user:
            user_fens.append(board.fen())
            user_moves.append(move.uci())
            user_pieces = frozenset(pt for pt in [chess.QUEEN, chess.ROOK, chess.BISHOP, chess.KNIGHT]
                                    if board.pieces(pt, user_color))
            opp_has_pieces = any(board.pieces(pt, not user_color) for pt in
                                 [chess.QUEEN, chess.ROOK, chess.BISHOP, chess.KNIGHT, chess.PAWN])
            if not opp_has_pieces and user_pieces and user_pieces in COMBO_NAMES:
                key = user_pieces
                if key not in mate_scenarios:
                    combo, label = COMBO_NAMES[key]
                    mate_scenarios[key] = {"combo": combo, "label": label,
                                           "converted": False, "status": "offen", "fen": board.fen()}
            mat_before = _material(board, user_color)

        board.push(move)

        # --- nach dem Zug
        if is_user:
            # Blunder: Materialverlust ohne Kompensation (User-Zug + Gegner-Antwort)
            nxt = cur.next()
            if nxt is not None and nxt.move is not None:
                temp = board.copy()
                temp.push(nxt.move)
                mat_after = _material(temp, user_color)
                lost = mat_before - mat_after
                if lost >= 2:
                    blunders.append({"fen": board.fen(), "san": cur.san(), "lost": lost})
            clock = _parse_clock(cur.comment)
            if clock is not None:
                clocks.append(clock)
                if clock < 20:
                    low_clock_moves.append({"fen": board.fen(), "clock": clock})

        cur = cur.next()

    final_board = board
    is_stalemate = final_board.is_stalemate()

    # Matt-Szenarien abschliessen
    for key, sc in mate_scenarios.items():
        if user_win:
            sc["converted"] = True
            sc["status"] = "umgewandelt"
        elif is_stalemate:
            sc["status"] = "patt"
        else:
            sc["status"] = "nicht umgewandelt"

    # Zeitnot: auf Zeit verloren? (verloren UND Termination weist auf Zeit hin)
    term = (g.get("termination") or "").lower()
    lost_on_time = (result in ("1-0", "0-1")) and not user_win and \
                   ("forfeit" in term or "timeout" in term or "time" in term)

    mat_user_end = _material(final_board, user_color)
    mat_opp_end = _material(final_board, not user_color)

    return {
        "blunders": blunders,
        "mate_scenarios": mate_scenarios,
        "clocks": clocks,
        "low_clock_moves": low_clock_moves,
        "user_fens": user_fens,
        "user_moves": user_moves,
        "lost_on_time": lost_on_time,
        "lost_on_time_ahead": lost_on_time and mat_user_end > mat_opp_end,
        "user_win": user_win,
        "user_draw": user_draw,
        "mat_user_end": mat_user_end,
        "mat_opp_end": mat_opp_end,
        "result": result,
    }


_REPLAY_CACHE = {}


def _replay_cached(g, username):
    """Gecachte Variante: Partien sind nach dem Laden unveraenderlich.

    Der Schluessel enthaelt den Nutzer, weil dieselbe Partie aus Sicht zweier
    Nutzer (weiss/schwarz) unterschiedlich ausgewertet wird.
    """
    gid = (storage.current_user_id() or "-", g.get("id"), g.get("color"))
    if gid in _REPLAY_CACHE:
        return _REPLAY_CACHE[gid]
    r = _replay(g, username)
    if len(_REPLAY_CACHE) > 20000:
        _REPLAY_CACHE.clear()
    _REPLAY_CACHE[gid] = r
    return r


def weak_openings(games):
    """Eroeffnungen mit schwacher Punktequote (< 40 %, min. 5 Partien), schlechteste zuerst."""
    agg = {}
    for g in games:
        name = g.get("opening") or g.get("eco") or ""
        if not name:
            continue
        r = g.get("result")
        score = 0.5 if r == "1/2-1/2" else (1.0 if ((r == "1-0" and g.get("color") == "white") or
                                                     (r == "0-1" and g.get("color") == "black")) else 0.0)
        d = agg.setdefault(name, {"w": 0.0, "n": 0})
        d["w"] += score
        d["n"] += 1
    weak = [{"name": k, "n": v["n"], "score": v["w"] / v["n"]}
            for k, v in agg.items() if v["n"] >= 5 and (v["w"] / v["n"]) < 0.4]
    weak.sort(key=lambda x: x["score"])
    return weak


def run_pass1(games, username):
    # Zeitkontroll-Filter
    from . import elo
    games = elo.filter_games(games, storage.get_all_settings())

    findings = []

    # 1) Haengende Figuren / Materialverlust
    blunders_total = 0
    blunders_examples = []
    for g in games:
        ev = _replay_cached(g, username)
        if not ev:
            continue
        for b in ev["blunders"]:
            blunders_total += 1
            if len(blunders_examples) < 5:
                blunders_examples.append({"fen": b["fen"], "link": _game_link(g),
                                          "detail": "Materialverlust (%s Bauerneinheiten)" % b["lost"]})
    if blunders_total >= 3:
        findings.append({
            "kind": "blunders",
            "title": "Figurensicherheit",
            "count": blunders_total,
            "examples": blunders_examples,
            "text": ("In %d Situationen hast du eine Figur oder einen Bauern ohne Kompensation "
                     "verloren (haengende Figur). Uebe, nach jedem Zug zu pruefen: Was ist "
                     "angegriffen, was haengt, was kann der Gegner als Naechstes schlagen?") % blunders_total,
            "links": [{"label": "Lichess-Puzzle: Haengende Figur",
                       "url": "https://lichess.org/training/hangingPiece"}],
        })

    # 2) Matt-Technik (K+X vs. nacktem Koenig)
    mate_agg = {}
    mate_examples = {}
    for g in games:
        ev = _replay_cached(g, username)
        if not ev:
            continue
        for key, sc in ev["mate_scenarios"].items():
            label = sc["label"]
            mate_agg.setdefault(label, {"total": 0, "converted": 0, "patt": 0, "failed": 0})
            mate_agg[label]["total"] += 1
            mate_examples.setdefault(label, [])
            if sc["status"] == "umgewandelt":
                mate_agg[label]["converted"] += 1
            elif sc["status"] == "patt":
                mate_agg[label]["patt"] += 1
                if len(mate_examples[label]) < 3:
                    mate_examples[label].append({"fen": sc["fen"], "link": _game_link(g), "detail": "Patt"})
            else:
                mate_agg[label]["failed"] += 1
                if len(mate_examples[label]) < 3:
                    mate_examples[label].append({"fen": sc["fen"], "link": _game_link(g), "detail": "nicht umgewandelt"})

    for label, a in sorted(mate_agg.items(), key=lambda kv: -kv[1]["total"]):
        total = a["total"]
        bad = a["patt"] + a["failed"]
        if bad == 0:
            continue
        findings.append({
            "kind": "mate",
            "title": label,
            "count": total,
            "examples": mate_examples.get(label, []),
            "text": ("Von %d Endspielen %s hast du %d nicht sauber zu Ende gespielt "
                     "(%d mal Patt, %d mal nicht verwandelt). Uebe genau dieses Mattsetzen "
                     "gegen einen nackten Koenig.") % (total, label, bad, a["patt"], a["failed"]),
            "links": [{"label": "Lichess-Practice: Mattsetzen ueben",
                       "url": "https://lichess.org/practice"},
                      {"label": "Lichess-Puzzle: Matt in 1",
                       "url": "https://lichess.org/training/mateIn1"}],
        })

    # 3) Eroeffnungs-Schwaechen
    weak = weak_openings(games)
    if weak:
        top = weak[:3]
        txt = "Diese Eroeffnungen laufen fuer dich schlecht: "
        txt += ", ".join("%s (%.0f%%, %d Partien)" % (w["name"], w["score"] * 100, w["n"]) for w in top)
        txt += (". Studiere die Hauptvarianten dieser Eroeffnungen oder wechsle bewusst "
                "auf ein System, das dir besser liegt.")
        findings.append({
            "kind": "opening",
            "title": "Eroeffnungs-Schwaeche",
            "count": len(weak),
            "examples": [],
            "text": txt,
            "links": [{"label": "Lichess-Analysebrett (mit Eroeffnungs-Explorer)",
                       "url": "https://lichess.org/analysis"}],
        })

    # 4) Zeitnot
    time_total = 0
    time_ahead = 0
    for g in games:
        ev = _replay_cached(g, username)
        if not ev:
            continue
        if ev["lost_on_time"]:
            time_total += 1
            if ev["lost_on_time_ahead"]:
                time_ahead += 1
    if time_total >= 3:
        findings.append({
            "kind": "time",
            "title": "Zeitmanagement",
            "count": time_total,
            "examples": [],
            "text": ("Du hast %d Partien auf Zeit verloren (%d davon mit Materialvorteil!). "
                     "Uebe schnelleres Abspielen bekannter Stellungen oder waere bewusst "
                     "eine groessere Zeitreserve in der Eroeffnung.") % (time_total, time_ahead),
            "links": [{"label": "Lichess-Practice (schnelle Muster)",
                       "url": "https://lichess.org/practice"}],
        })

    return findings


def _engine_hits(games, username):
    """Engine-Funde: verpasste Matts und verspielte Gewinnstellungen.

    Liefert zwei Listen mit FEN, Partie-Link und Detailtext. Beide Detektoren
    teilen sich diese Auswertung, damit die Regel nur an einer Stelle steht.
    """
    evals = storage.load_all_evals()
    missed, squandered = [], []
    for g in games:
        ev = _replay_cached(g, username)
        if not ev:
            continue
        moves = ev.get("user_moves") or []
        for idx, fen in enumerate(ev.get("user_fens", [])):
            e = evals.get(fen)
            if not e:
                continue
            if e["mate_ply"] and e["mate_ply"] > 0:
                # python-chess liefert die Mattdistanz in ZÜGEN (UCI "mate N"), nicht in Halbzügen.
                mate_in = e["mate_ply"]
                board = chess.Board(fen)
                san = ""
                if e.get("best_uci"):
                    try:
                        san = board.san(chess.Move.from_uci(e["best_uci"]))
                    except (ValueError, AssertionError):
                        san = ""

                # Wurde das Matt tatsaechlich gespielt? Dann ist nichts verpasst.
                played = moves[idx] if idx < len(moves) else ""
                played_san = ""
                if played:
                    try:
                        played_san = board.san(chess.Move.from_uci(played))
                    except (ValueError, AssertionError):
                        played_san = ""
                if played and played == e.get("best_uci"):
                    continue
                if played:
                    try:
                        after = board.copy()
                        after.push(chess.Move.from_uci(played))
                    except (ValueError, AssertionError):
                        after = None
                    if after is not None:
                        if after.is_checkmate():
                            continue  # selbst matt gesetzt (ggf. anderer Mattzug)
                        nxt = evals.get(after.fen())
                        if nxt and nxt.get("mate_ply") is not None and nxt["mate_ply"] < 0:
                            continue  # Matt bleibt bestehen (Gegner wird matt)

                missed.append({
                    "fen": fen,
                    "link": _game_link(g),
                    "detail": "Matt in %d verpasst" % mate_in,
                    "mate_in": mate_in,
                    "san": san,
                    "played": played,
                    "played_san": played_san,
                    "move_no": board.fullmove_number,
                    "white_to_move": board.turn == chess.WHITE,
                    "source": g.get("source"),
                    "game_id": g.get("id"),
                    "played_at": g.get("played_at"),
                    "result": g.get("result"),
                    "color": g.get("color"),
                    "opp": g.get("black") if g.get("color") == "white" else g.get("white"),
                })
            elif e["score_cp"] and e["score_cp"] >= 300 and not ev["user_win"]:
                squandered.append({"fen": fen, "link": _game_link(g),
                                   "detail": "Bewertung +%.1f, Partie nicht gewonnen" % (e["score_cp"] / 100.0)})
    return missed, squandered


def missed_mates(games, username):
    """Alle verpassten Matts, sortiert nach Mattdistanz (kürzeste zuerst)."""
    missed, _ = _engine_hits(games, username)
    missed.sort(key=lambda x: (x["mate_in"], -(x["played_at"] or 0)))
    return missed


def run_pass2(games, username):
    """Engine-gestuetzte Detektoren (nutzt den Eval-Cache)."""
    evals = storage.load_all_evals()
    if not evals:
        return []
    findings = []
    missed_mates, squandered = _engine_hits(games, username)

    if len(missed_mates) >= 2:
        findings.append({
            "kind": "missed_mate",
            "title": "Matt verpasst",
            "count": len(missed_mates),
            "examples": missed_mates[:5],
            "text": ("In %d Stellungen war ein erzwungenes Matt moeglich, du hast es aber "
                     "uebersehen. Uebe Mattbilder und Taktik: ein-, zwei- und dreizuegige Matts.") % len(missed_mates),
            "links": [{"label": "Lichess-Puzzle: Matt in 1",
                       "url": "https://lichess.org/training/mateIn1"},
                      {"label": "Lichess-Puzzle: Matt in 2",
                       "url": "https://lichess.org/training/mateIn2"}],
        })
    if len(squandered) >= 2:
        findings.append({
            "kind": "squandered",
            "title": "Gewinnstellung verspielt",
            "count": len(squandered),
            "examples": squandered[:5],
            "text": ("In %d Partien hattest du laut Engine klaren Vorteil, konntest ihn aber "
                     "nicht verwerten. Uebe das Abwickeln von Gewinnstellungen und die "
                     "Endspieltechnik (Umwandlung, Freibauern).") % len(squandered),
            "links": [{"label": "Lichess-Practice: Endspiele",
                       "url": "https://lichess.org/practice"}],
        })

    return findings
