/** FIDE-Elo-Simulation + Lichess/Chess.com -> FIDE Umrechnung (Port von elo.py). */
import { preRatings } from "./analyse.js";
import { personalFideSettings } from "./wertung.js";
import { isTrue, pyFixed, pyRound } from "./util.js";

const K_JUNIOR_MAX = 2300;
const K_MASTER = 2400;
const OFFSET_REF_RATING = 1500;
const OFFSET_MIN = -250;
const OFFSET_MAX = 0;

/** Offset-Modell: FIDE = OnlineRating + offset(rating). */
export function fideOffset(source, rating = null, settings) {
  const base = Number(source === "lichess" ? settings.lichess_offset : settings.chesscom_offset);
  if (rating === null || rating === undefined) return base;
  const slope = Number(settings.offset_slope);
  const offset = base + (slope * (Number(rating) - OFFSET_REF_RATING)) / 400.0;
  return Math.max(OFFSET_MIN, Math.min(OFFSET_MAX, offset));
}

export function toFide(rating, source, settings) {
  if (rating === null || rating === undefined) return null;
  return pyRound(Number(rating) + fideOffset(source, rating, settings), 0);
}

/** Zeitkontroll-Filter (leer = alle). Chess.com ist beim Download schon gefiltert. */
/** Zeitklasse einer Partie (bullet, blitz, rapid, classical, daily/korrespondenz). */
export function gameClass(g) {
  const stored = String(g.time_class || "").trim().toLowerCase();
  if (stored) return stored === "correspondence" ? "daily" : stored;
  const raw = String(g.time_control || "").trim();
  const secs = Number((raw.match(/^(\d+)/) || [])[1] || 0);
  if (!secs) {
    if (g.source === "chesscom" && raw === "1") return "daily";
    return "unknown";
  }
  if (secs < 180) return "bullet";
  if (secs < 600) return "blitz";
  if (secs < 1800) return "rapid";
  return "classical";
}

/** Ausgewaehlte Zeitklassen; null = alte Filterregel (nur lichess_tc). */
export function selectedClasses(settings) {
  try {
    const list = JSON.parse(settings.time_classes || "[]");
    if (Array.isArray(list) && list.length) return list.map((x) => String(x).toLowerCase());
  } catch (_) {
    /* unlesbar -> alte Regel */
  }
  return null;
}

export function filterGames(games, settings) {
  const classes = selectedClasses(settings);
  if (classes) {
    return games.filter((g) => classes.includes(gameClass(g)));
  }
  // Rueckfall fuer aeltere Einstellungen und die Paritaets-Fixtures.
  const lichessTc = String(settings.lichess_tc || "").trim();
  return games.filter((g) => {
    if (g.source === "lichess" && lichessTc && g.time_control !== lichessTc) return false;
    return true;
  });
}

/** Erwartungswert nach FIDE, mit 400-Punkte-Kappung. */
export function expectedScore(ra, rb) {
  const diff = Math.max(-400, Math.min(400, Number(rb) - Number(ra)));
  return 1.0 / (1.0 + 10.0 ** (diff / 400.0));
}

export function kFactor(gamesPlayed, rating, reachedMaster, settings) {
  if (reachedMaster) return 10.0;
  if (isTrue(settings.youth) && rating < K_JUNIOR_MAX) return 40.0;
  if (gamesPlayed < Number(settings.k40_games)) return 40.0;
  return 20.0;
}

/** Simuliere FIDE-Elo Partie fuer Partie (K-Stufen 40/20/10, 400er-Kappung). */
export function simulate(games, source = null, settings) {
  const pre = preRatings(games);
  let list = source ? games.filter((g) => g.source === source) : games.slice();
  list = filterGames(list, settings);

  list = list.slice().sort((a, b) => {
    const ta = a.played_at || 0;
    const tb = b.played_at || 0;
    if (ta !== tb) return ta - tb;
    const ia = String(a.id || "");
    const ib = String(b.id || "");
    return ia < ib ? -1 : ia > ib ? 1 : 0;
  });

  const startSetting = String(settings.start_rating || "").trim();
  let rating;
  if (startSetting) {
    rating = Number(startSetting);
  } else {
    let firstOpp = null;
    if (list.length) {
      const firstPre = pre.get(list[0].id);
      firstOpp = toFide(firstPre ? firstPre[1] : list[0].opp_elo, list[0].source, settings);
    }
    rating = firstOpp !== null && firstOpp !== undefined ? firstOpp : 1000.0;
  }

  const start = rating;
  let reachedMaster = rating >= K_MASTER;
  let rated = 0;
  const points = [];

  for (const g of list) {
    const preVals = pre.get(g.id) || [null, g.opp_elo];
    const ownPre = preVals[0];
    const opp = toFide(preVals[1], g.source, settings);
    if (opp === null) continue;
    let score;
    if (g.result === "1-0") score = g.color === "white" ? 1.0 : 0.0;
    else if (g.result === "0-1") score = g.color === "white" ? 0.0 : 1.0;
    else if (g.result === "1/2-1/2") score = 0.5;
    else continue;

    const k = kFactor(rated, rating, reachedMaster, settings);
    const exp = expectedScore(rating, opp);
    const delta = k * (score - exp);
    rating += delta;
    rated += 1;
    if (rating >= K_MASTER) reachedMaster = true;
    points.push({
      t: g.played_at,
      rating: pyRound(rating, 1),
      delta: pyRound(delta, 1),
      opp,
      online: ownPre !== null ? ownPre : g.user_elo,
      result: g.result,
      k,
      color: g.color,
    });
  }

  return {
    source,
    start: pyRound(start, 1),
    final: points.length ? pyRound(rating, 1) : pyRound(start, 1),
    games: points.length,
    points,
  };
}

/** Aktuelle Punktzahl: Online-Rating -> FIDE (niveauabhaengiger Offset). */
export function estimate(settings) {
  const out = { lichess: null, chesscom: null };
  const lrRaw = String(settings.current_lichess_rapid || "").trim();
  const crRaw = String(settings.current_chesscom_rapid || "").trim();

  if (lrRaw) {
    const lr = Math.trunc(Number(lrRaw));
    const fide = toFide(lr, "lichess", settings);
    const band = Math.trunc(Number(settings.lichess_uncertainty));
    const off = fideOffset("lichess", lr, settings);
    out.lichess = {
      online: lr,
      fide,
      low: pyRound(fide - band, 0),
      high: pyRound(fide + band, 0),
      offset: pyRound(off, 1),
      band,
      method: `Lichess-Rapid: FIDE = Lichess ${off >= 0 ? "+" : ""}${pyFixed(off, 0)} bei ${lr}, Konfidenz +/-${band}`,
      warning:
        "Kein offizieller Wert. Das Band ist eine grobe Faustregel, " +
        "keine statistisch hergeleitete Unsicherheit.",
    };
    out.lichess.personal = personalFideSettings(lr, "lichess", settings);
  }

  if (crRaw) {
    const cr = Math.trunc(Number(crRaw));
    const fide = toFide(cr, "chesscom", settings);
    const band = Math.trunc(Number(settings.chesscom_uncertainty));
    const off = fideOffset("chesscom", cr, settings);
    out.chesscom = {
      online: cr,
      fide,
      low: pyRound(fide - band, 0),
      high: pyRound(fide + band, 0),
      offset: pyRound(off, 1),
      band,
      method: `Chess.com-Rapid: FIDE = Chess.com ${off >= 0 ? "+" : ""}${pyFixed(off, 0)} bei ${cr}, Konfidenz +/-${band}`,
      warning:
        "Sehr grobe Schaetzung. Chess.com-Rapid und FIDE liegen " +
        "unterschiedlich weit auseinander, je nach Niveau und Population.",
    };
    out.chesscom.personal = personalFideSettings(cr, "chesscom", settings);
  }
  return out;
}
