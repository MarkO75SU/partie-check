/**
 * Skill-Detektoren - Portierung von legacy/python/services/detectors.py.
 *
 * Pass 1 (ohne Engine): haengende Figuren, Matt-Technik (Endspiele K+X vs. K),
 * Eroeffnungs-Schwaechen, Zeitnot.
 * Pass 2 (mit Engine): verpasste Matts, verspielte Gewinnstellungen.
 */
import { Chess } from "chess.js";

import { filterGames } from "./elo.js";
import { parsePgn } from "./pgn.js";
import { pyFixed } from "./util.js";

const PIECE_VALUES = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 0 };

const COMBO_NAMES = {
  q: ["K+D", "Mattsetzen mit Dame"],
  r: ["K+T", "Mattsetzen mit Turm"],
  b: ["K+L+L", "Mattsetzen mit zwei Läufern"],
  bn: ["K+S+L", "Mattsetzen mit Springer und Läufer"],
};

/** Material und Figurenarten direkt aus dem FEN lesen (schneller als board()). */
function pieceStats(fen) {
  const field = String(fen || "").split(" ")[0];
  const out = {
    w: { material: 0, types: new Set() },
    b: { material: 0, types: new Set() },
  };
  for (const ch of field) {
    if (ch === "/" || (ch >= "1" && ch <= "8")) continue;
    const lower = ch.toLowerCase();
    const color = ch === lower ? "b" : "w";
    const value = PIECE_VALUES[lower];
    if (value === undefined) continue;
    out[color].material += value;
    out[color].types.add(lower);
  }
  return out;
}

/**
 * FEN vereinheitlichen: das en-passant-Feld nur behalten, wenn ein Schlagen
 * moeglich ist. python-chess setzt es nach jedem Doppelschritt, chess.js nicht -
 * ohne diese Normalisierung wuerden Engine-Cache-Treffer verloren gehen.
 */
export function canonicalFen(fen) {
  const parts = String(fen || "").split(" ");
  if (parts.length < 4 || parts[3] === "-") return fen;
  try {
    const chess = new Chess(fen);
    const hasEp = chess.moves({ verbose: true }).some((m) => m.flags && m.flags.includes("e"));
    if (!hasEp) {
      parts[3] = "-";
      return parts.join(" ");
    }
  } catch (_) {
    return fen;
  }
  return fen;
}

function parseClock(comment) {
  const m = /%clk\s+(\d+):(\d+):(\d+)/.exec(comment || "");
  if (!m) return null;
  return Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]);
}

function gameLink(g) {
  const gid = String(g.id || "").split(":").slice(1).join(":");
  if (g.source === "lichess") return "https://lichess.org/" + gid;
  return "https://www.chess.com/game/live/" + gid;
}

function uciOf(move) {
  return move.from + move.to + (move.promotion || "");
}

function toSan(fen, uci) {
  if (!uci) return "";
  try {
    const chess = new Chess(fen);
    const move = chess.move(uci);
    return move ? move.san : "";
  } catch (_) {
    return "";
  }
}

/** Replay einer Partie, sammelt Roh-Events. Liefert Objekt oder null. */
export function replay(g) {
  const parsed = parsePgn(g.pgn || "");
  const { headers, moves } = parsed;
  if (!moves.length) return null;
  const color = g.color;
  if (color !== "white" && color !== "black") return null;

  let chess;
  try {
    chess = headers.FEN ? new Chess(headers.FEN) : new Chess();
  } catch (_) {
    return null;
  }

  const userColorFen = color === "white" ? "w" : "b";
  const result = g.result !== null && g.result !== undefined
    ? g.result
    : (headers.Result || "*");
  const userWin = (result === "1-0" && color === "white") || (result === "0-1" && color === "black");
  const userDraw = result === "1/2-1/2";

  const blunders = [];
  const mateScenarios = new Map();
  const clocks = [];
  const lowClockMoves = [];
  const userFens = [];
  const userMoves = [];

  let pendingBlunder = null;

  for (let i = 0; i < moves.length; i++) {
    const san = moves[i].san;
    let fenBefore;
    try {
      fenBefore = canonicalFen(chess.fen());
    } catch (_) {
      break;
    }
    const isUser = chess.turn() === userColorFen;

    let move;
    try {
      move = chess.move(san);
    } catch (_) {
      break; // unlesbarer Zug: Partie endet hier (wie ein abgebrochenes PGN)
    }
    if (!move) break;

    const fenAfter = canonicalFen(chess.fen());
    const statsBefore = pieceStats(fenBefore);

    if (isUser) {
      userFens.push(fenBefore);
      userMoves.push(uciOf(move));

      // Matt-Szenario: User am Zug mit K+X gegen nackten Koenig.
      const own = statsBefore[color === "white" ? "w" : "b"];
      const opp = statsBefore[color === "white" ? "b" : "w"];
      const userPieces = ["q", "r", "b", "n"].filter((t) => own.types.has(t));
      const comboKey = userPieces.join("");
      const oppHasPieces = ["q", "r", "b", "n", "p"].some((t) => opp.types.has(t));
      if (!oppHasPieces && comboKey && COMBO_NAMES[comboKey] && !mateScenarios.has(comboKey)) {
        const [combo, label] = COMBO_NAMES[comboKey];
        mateScenarios.set(comboKey, {
          combo, label, converted: false, status: "offen", fen: fenBefore,
        });
      }
    }

    // Blunder: Materialverlust nach eigenem Zug + Gegnerantwort.
    if (pendingBlunder) {
      const afterReply = pieceStats(fenAfter)[color === "white" ? "w" : "b"].material;
      const lost = pendingBlunder.matBefore - afterReply;
      if (lost >= 2) {
        blunders.push({ fen: pendingBlunder.fen, san: pendingBlunder.san, lost });
      }
      pendingBlunder = null;
    }
    if (isUser && i + 1 < moves.length) {
      pendingBlunder = {
        matBefore: statsBefore[color === "white" ? "w" : "b"].material,
        san: move.san,
        fen: fenAfter,
      };
    }

    if (isUser) {
      const clock = parseClock(moves[i].comment);
      if (clock !== null) {
        clocks.push(clock);
        if (clock < 20) lowClockMoves.push({ fen: fenAfter, clock });
      }
    }
  }

  const isStalemate = chess.isStalemate();

  for (const sc of mateScenarios.values()) {
    if (userWin) {
      sc.converted = true;
      sc.status = "umgewandelt";
    } else if (isStalemate) {
      sc.status = "patt";
    } else {
      sc.status = "nicht umgewandelt";
    }
  }

  const term = String(g.termination || "").toLowerCase();
  const lostOnTime = (result === "1-0" || result === "0-1") && !userWin &&
    (term.includes("forfeit") || term.includes("timeout") || term.includes("time"));

  const endStats = pieceStats(canonicalFen(chess.fen()));
  const matUserEnd = endStats[color === "white" ? "w" : "b"].material;
  const matOppEnd = endStats[color === "white" ? "b" : "w"].material;

  const scenarios = {};
  for (const [key, value] of mateScenarios) {
    scenarios[key] = value;
  }

  return {
    blunders,
    mate_scenarios: scenarios,
    clocks,
    low_clock_moves: lowClockMoves,
    user_fens: userFens,
    user_moves: userMoves,
    lost_on_time: lostOnTime,
    lost_on_time_ahead: lostOnTime && matUserEnd > matOppEnd,
    user_win: userWin,
    user_draw: userDraw,
    mat_user_end: matUserEnd,
    mat_opp_end: matOppEnd,
    result,
  };
}

const REPLAY_CACHE = new Map();

/** Gecachte Variante - Partien sind nach dem Laden unveraendert. */
export function replayCached(g) {
  const key = String(g.id) + "|" + String(g.color);
  if (REPLAY_CACHE.has(key)) return REPLAY_CACHE.get(key);
  const value = replay(g);
  if (REPLAY_CACHE.size > 20000) REPLAY_CACHE.clear();
  REPLAY_CACHE.set(key, value);
  return value;
}

export function clearReplayCache() {
  REPLAY_CACHE.clear();
}

/**
 * Replay-Cache vorwaermen. Das Nachspielen mit chess.js kostet ~10 ms pro Partie;
 * bei tausenden Partien wuerde die Oberflaeche sonst minutenlang einfrieren.
 * Deshalb wird in Bloecken gearbeitet und zwischen den Bloecken abgegeben.
 */
export async function warmReplay(games, onProgress = null, chunk = 20) {
  const total = games.length;
  let done = 0;
  for (const g of games) {
    replayCached(g);
    done += 1;
    if (done % chunk === 0) {
      if (onProgress) onProgress(done, total);
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
  }
  if (onProgress) onProgress(total, total);
}


/** Eroeffnungen mit schwacher Punktequote (< 40 %, min. 5 Partien). */
export function weakOpenings(games) {
  const agg = new Map();
  for (const g of games) {
    const name = g.opening || g.eco || "";
    if (!name) continue;
    const r = g.result;
    const score = r === "1/2-1/2"
      ? 0.5
      : (r === "1-0" && g.color === "white") || (r === "0-1" && g.color === "black") ? 1.0 : 0.0;
    const entry = agg.get(name) || { w: 0, n: 0 };
    entry.w += score;
    entry.n += 1;
    agg.set(name, entry);
  }
  const weak = [];
  for (const [name, v] of agg) {
    if (v.n >= 5 && v.w / v.n < 0.4) weak.push({ name, n: v.n, score: v.w / v.n });
  }
  weak.sort((a, b) => a.score - b.score);
  return weak;
}

export function runPass1(games, username, settings = {}, opts = {}) {
  const filtered = filterGames(games, settings);
  const findings = [];

  // 1) Haengende Figuren / Materialverlust
  let blundersTotal = 0;
  let blundersGames = 0;
  const blundersExamples = [];
  for (const g of filtered) {
    const ev = replayCached(g);
    if (!ev) continue;
    let inGame = 0;
    for (const b of ev.blunders) {
      blundersTotal += 1;
      inGame += 1;
      if (blundersExamples.length < 5) {
        blundersExamples.push({
          fen: b.fen,
          link: gameLink(g),
          detail: `Materialverlust (${b.lost} Bauerneinheiten)`,
        });
      }
    }
    if (inGame > 0) blundersGames += 1;
  }
  if (blundersTotal >= 3) {
    const perGame = blundersGames ? blundersTotal / blundersGames : 0;
    const finding = {
      kind: "blunders",
      title: "Figurensicherheit",
      count: blundersTotal,
      examples: blundersExamples,
      text: `In ${blundersTotal} Situationen hast du eine Figur oder einen Bauern ohne Kompensation ` +
        "verloren (hängende Figur). Übe, nach jedem Zug zu prüfen: Was ist " +
        "angegriffen, was hängt, was kann der Gegner als Nächstes schlagen?",
      links: [{ label: "Lichess-Puzzle: Hängende Figur", url: "https://lichess.org/training/hangingPiece" }],
    };
    // Nur fuer die Oberflaeche: Verteilung auf Partien macht die Zahl einordbar.
    // Der Paritaetstest ruft ohne `opts` auf und vergleicht unveraendert.
    if (opts.extra) {
      finding.games = blundersGames;
      finding.total_games = filtered.length;
      finding.per_game = Math.round(perGame * 10) / 10;
      finding.text = `In ${blundersTotal} Situationen hast du eine Figur oder einen Bauern ohne ` +
        `Kompensation verloren (hängende Figur) – verteilt auf ${blundersGames} von ` +
        `${filtered.length} Partien, also Ø ${String(perGame.toFixed(1)).replace(".", ",")} ` +
        "pro betroffener Partie. Übe, nach jedem Zug zu prüfen: Was ist angegriffen, " +
        "was hängt, was kann der Gegner als Nächstes schlagen?";
    }
    findings.push(finding);
  }

  // 2) Matt-Technik (K+X vs. nacktem Koenig)
  const mateAgg = new Map();
  const mateExamples = new Map();
  // Der Paritaetstest vergleicht die Beispielliste mit Python (dort 3).
  // Fuer die Oberflaeche sammeln wir mit opts.extra mehr Beispiele.
  const exampleCap = opts.extra ? 12 : 3;
  for (const g of filtered) {
    const ev = replayCached(g);
    if (!ev) continue;
    for (const sc of Object.values(ev.mate_scenarios)) {
      const label = sc.label;
      if (!mateAgg.has(label)) {
        mateAgg.set(label, { total: 0, converted: 0, patt: 0, failed: 0 });
        mateExamples.set(label, []);
      }
      const agg = mateAgg.get(label);
      agg.total += 1;
      if (sc.status === "umgewandelt") agg.converted += 1;
      else if (sc.status === "patt") {
        agg.patt += 1;
        const list = mateExamples.get(label);
        if (list.length < exampleCap) list.push({ fen: sc.fen, link: gameLink(g), detail: "Patt" });
      } else {
        agg.failed += 1;
        const list = mateExamples.get(label);
        if (list.length < exampleCap) {
          list.push({ fen: sc.fen, link: gameLink(g), detail: "nicht umgewandelt" });
        }
      }
    }
  }

  const ordered = [...mateAgg.entries()].sort((a, b) => b[1].total - a[1].total);
  for (const [label, a] of ordered) {
    const bad = a.patt + a.failed;
    if (bad === 0) continue;
    findings.push({
      kind: "mate",
      title: label,
      count: a.total,
      examples: mateExamples.get(label) || [],
      text: `Von ${a.total} Endspielen ${label} hast du ${bad} nicht sauber zu Ende gespielt ` +
        `(${a.patt} mal Patt, ${a.failed} mal nicht verwandelt). Übe genau dieses Mattsetzen ` +
        "gegen einen nackten König.",
      links: [
        { label: "Lichess-Practice: Mattsetzen üben", url: "https://lichess.org/practice" },
        { label: "Lichess-Puzzle: Matt in 1", url: "https://lichess.org/training/mateIn1" },
      ],
    });
  }

  // 3) Eroeffnungs-Schwaechen
  const weak = weakOpenings(filtered);
  if (weak.length) {
    const top = weak.slice(0, 3);
    let txt = "Diese Eroeffnungen laufen für dich schlecht: ";
    txt += top.map((w) => `${w.name} (${pyFixed(w.score * 100, 0)}%, ${w.n} Partien)`).join(", ");
    txt += ". Studiere die Hauptvarianten dieser Eroeffnungen oder wechsle bewusst " +
      "auf ein System, das dir besser liegt.";
    findings.push({
      kind: "opening",
      title: "Eröffnungs-Schwäche",
      count: weak.length,
      examples: [],
      text: txt,
      links: [{ label: "Lichess-Analysebrett (mit Eröffnungs-Explorer)", url: "https://lichess.org/analysis" }],
    });
  }

  // 4) Zeitnot
  let timeTotal = 0;
  let timeAhead = 0;
  for (const g of filtered) {
    const ev = replayCached(g);
    if (!ev) continue;
    if (ev.lost_on_time) {
      timeTotal += 1;
      if (ev.lost_on_time_ahead) timeAhead += 1;
    }
  }
  if (timeTotal >= 3) {
    findings.push({
      kind: "time",
      title: "Zeitmanagement",
      count: timeTotal,
      examples: [],
      text: `Du hast ${timeTotal} Partien auf Zeit verloren (${timeAhead} davon mit Materialvorteil!). ` +
        "Übe schnelleres Abspielen bekannter Stellungen oder wäre bewusst " +
        "eine größere Zeitreserve in der Eröffnung.",
      links: [{ label: "Lichess-Practice (schnelle Muster)", url: "https://lichess.org/practice" }],
    });
  }

  return findings;
}

/** Engine-Funde: verpasste Matts und verspielte Gewinnstellungen. */
export function engineHits(games, username, evals, digest = null) {
  const missed = [];
  const squandered = [];
  for (const g of games) {
    // digest liefert die bereits gespeicherten Zugdaten (ohne chess.js-Replay).
    const ev = digest ? digest(g) : replayCached(g);
    if (!ev) continue;
    const moves = ev.user_moves || [];
    (ev.user_fens || []).forEach((fen, idx) => {
      const e = evals.get(fen);
      if (!e) return;
      if (e.mate_ply && e.mate_ply > 0) {
        const mateIn = e.mate_ply;
        const san = toSan(fen, e.best_uci);
        const played = idx < moves.length ? moves[idx] : "";
        const playedSan = played ? toSan(fen, played) : "";

        if (played && played === e.best_uci) return;

        if (played) {
          let after = null;
          try {
            after = new Chess(fen);
            const mv = after.move(played);
            if (!mv) after = null;
          } catch (_) {
            after = null;
          }
          if (after) {
            if (after.isCheckmate()) return;
            const nxt = evals.get(canonicalFen(after.fen()));
            if (nxt && nxt.mate_ply !== null && nxt.mate_ply !== undefined && nxt.mate_ply < 0) {
              return;
            }
          }
        }

        const chess = new Chess(fen);
        const parts = fen.split(" ");
        missed.push({
          fen,
          link: gameLink(g),
          detail: `Matt in ${mateIn} verpasst`,
          mate_in: mateIn,
          san,
          played,
          played_san: playedSan,
          move_no: Number(parts[5] || 1),
          white_to_move: parts[1] === "w",
          source: g.source,
          game_id: g.id,
          played_at: g.played_at,
          result: g.result,
          color: g.color,
          opp: g.color === "white" ? g.black : g.white,
        });
        void chess;
      } else if (e.score_cp && e.score_cp >= 300 && !ev.user_win) {
        squandered.push({
          fen,
          link: gameLink(g),
          detail: `Bewertung +${pyFixed(e.score_cp / 100.0, 1)}, Partie nicht gewonnen`,
        });
      }
    });
  }
  return { missed, squandered };
}

/** Alle verpassten Matts, sortiert nach Mattdistanz (kuerzeste zuerst). */
export function missedMates(games, username, evals, digest = null) {
  const { missed } = engineHits(games, username, evals, digest);
  missed.sort((a, b) => a.mate_in - b.mate_in || (b.played_at || 0) - (a.played_at || 0));
  return missed;
}

/** SAN-Zug in UCI umrechnen (fuer den Vergleich in den Uebungen). */
export function sanToUci(fen, san) {
  if (!fen || !san) return null;
  try {
    const chess = new Chess(fen);
    const move = chess.move(san);
    if (!move) return null;
    return move.from + move.to + (move.promotion || "");
  } catch (_) {
    return null;
  }
}

export function runPass2(games, username, evals) {
  if (!evals.size) return [];
  const findings = [];
  const { missed, squandered } = engineHits(games, username, evals);

  if (missed.length >= 2) {
    findings.push({
      kind: "missed_mate",
      title: "Matt verpasst",
      count: missed.length,
      examples: missed.slice(0, 5),
      text: `In ${missed.length} Stellungen war ein erzwungenes Matt möglich, du hast es aber ` +
        "übersehen. Übe Mattbilder und Taktik: ein-, zwei- und dreizügige Matts.",
      links: [
        { label: "Lichess-Puzzle: Matt in 1", url: "https://lichess.org/training/mateIn1" },
        { label: "Lichess-Puzzle: Matt in 2", url: "https://lichess.org/training/mateIn2" },
      ],
    });
  }
  if (squandered.length >= 2) {
    findings.push({
      kind: "squandered",
      title: "Gewinnstellung verspielt",
      count: squandered.length,
      examples: squandered.slice(0, 5),
      text: `In ${squandered.length} Partien hattest du laut Engine klaren Vorteil, konntest ihn aber ` +
        "nicht verwerten. Übe das Abwickeln von Gewinnstellungen und die " +
        "Endspieltechnik (Umwandlung, Freibauern).",
      links: [{ label: "Lichess-Practice: Endspiele", url: "https://lichess.org/practice" }],
    });
  }
  return findings;
}
