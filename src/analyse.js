/**
 * Plattform-Vergleich: Rating-Verlauf, Form und Trefferquote nach Gegnerstaerke.
 * Portierung von legacy/python/services/analyse.py - reine Auswertung, keine Simulation.
 *
 * Wichtig: Lichess liefert die Ratings VOR der Partie, Chess.com NACH der
 * Partie. Die Korrektur dafuer ist in `toPre` beschrieben.
 */
import { expected } from "./wertung.js";
import { pyRound } from "./util.js";

export const BUCKETS = [
  [200, 10000, "≥200 stärker"],
  [100, 200, "100–200 stärker"],
  [50, 100, "50–100 stärker"],
  [-50, 50, "±50 (gleich stark)"],
  [-100, -50, "50–100 schwächer"],
  [-200, -100, "100–200 schwächer"],
  [-10000, -200, "≥200 schwächer"],
];

export const MA_WINDOW = 50;
const EQUAL_BAND = 50;
const MAX_STEP = 20;
const RATING_IS_POST = { chesscom: true, lichess: false };
const DAY = 86400;

/** Eigener Punkt aus PGN-Ergebnis und Farbe: 1, 0.5, 0 oder null. */
export function userScore(g) {
  const r = g.result;
  if (r === "1/2-1/2") return 0.5;
  if (r === "1-0") return g.color === "white" ? 1.0 : 0.0;
  if (r === "0-1") return g.color === "white" ? 0.0 : 1.0;
  return null;
}

function toPre(rows, source) {
  for (const r of rows) {
    r.own_post = r.own;
    r.opp_post = r.opp;
    r.usable = true;
  }
  if (!RATING_IS_POST[source]) return { rows, dropped: 0 };

  let dropped = 0;
  let prevPost = null;
  for (const r of rows) {
    if (prevPost === null) {
      r.usable = false;
      dropped += 1;
    } else {
      const d = r.own_post - prevPost;
      if (Math.abs(d) > MAX_STEP) {
        r.usable = false;
        dropped += 1;
      } else {
        r.own = prevPost;
        r.opp = r.opp_post + d; // Gegner bewegte sich gegengleich
      }
    }
    prevPost = r.own_post;
  }
  return { rows, dropped };
}

function prepare(games, source) {
  const rows = [];
  for (const g of games) {
    if (source && g.source !== source) continue;
    const s = userScore(g);
    if (s === null || g.user_elo === null || g.user_elo === undefined) continue;
    if (g.opp_elo === null || g.opp_elo === undefined) continue;
    rows.push({
      t: g.played_at || 0,
      own: Number(g.user_elo),
      opp: Number(g.opp_elo),
      score: s,
    });
  }
  rows.sort((a, b) => a.t - b.t);
  return toPre(rows, source);
}

const pct = (points, n) => (n ? pyRound((100.0 * points) / n, 1) : null);

function wdl(games) {
  const w = games.filter((g) => g.score === 1.0).length;
  const d = games.filter((g) => g.score === 0.5).length;
  return [w, d, games.length - w - d];
}

function movingAverage(values, window) {
  const out = [];
  let total = 0;
  values.forEach((v, i) => {
    total += v;
    if (i >= window) total -= values[i - window];
    out.push(pyRound(total / Math.min(i + 1, window), 1));
  });
  return out;
}

function stats(sel) {
  const n = sel.length;
  if (!n) {
    return {
      games: 0, wins: 0, draws: 0, losses: 0,
      score_pct: null, expected_pct: null, delta_pct: null,
    };
  }
  const [w, d, l] = wdl(sel);
  const exp = sel.reduce((s, g) => s + expected(g.own, g.opp), 0) / n;
  const scorePct = pct(sel.reduce((s, g) => s + g.score, 0), n);
  return {
    games: n,
    wins: w, draws: d, losses: l,
    score_pct: scorePct,
    expected_pct: pyRound(100.0 * exp, 1),
    delta_pct: pyRound(scorePct - 100.0 * exp, 1),
  };
}

function deltaPct(sel) {
  if (!sel.length) return null;
  const pts = sel.reduce((s, g) => s + g.score, 0);
  const exp = sel.reduce((s, g) => s + expected(g.own, g.opp), 0);
  return pyRound((100.0 * (pts - exp)) / sel.length, 1);
}

function form(games) {
  if (!games.length) return null;
  const [w, d, l] = wdl(games);
  const n = games.length;
  const half = Math.floor(n / 2);
  const first = games.slice(0, half);
  const second = games.slice(half);
  const firstPct = first.length ? pct(first.reduce((s, g) => s + g.score, 0), first.length) : null;
  const secondPct = second.length ? pct(second.reduce((s, g) => s + g.score, 0), second.length) : null;
  const firstD = deltaPct(first);
  const secondD = deltaPct(second);
  return {
    n,
    wins: w, draws: d, losses: l,
    score_pct: pct(games.reduce((s, g) => s + g.score, 0), n),
    delta_pct: deltaPct(games),
    avg_own: pyRound(games.reduce((s, g) => s + g.own, 0) / n, 1),
    avg_opp: pyRound(games.reduce((s, g) => s + g.opp, 0) / n, 1),
    first_half_pct: firstPct,
    second_half_pct: secondPct,
    first_half_delta: firstD,
    second_half_delta: secondD,
    trend: firstD === null || secondD === null ? null : pyRound(secondD - firstD, 1),
    trend_basis: "delta_pct",
    trend_score_pct: firstPct === null || secondPct === null ? null : pyRound(secondPct - firstPct, 1),
  };
}

function buckets(games) {
  return BUCKETS.map(([lo, hi, label]) => {
    const sel = games.filter((g) => lo <= g.opp - g.own && g.opp - g.own < hi);
    const row = { label, ...stats(sel) };
    row.avg_diff = sel.length
      ? pyRound(sel.reduce((s, g) => s + (g.opp - g.own), 0) / sel.length, 0)
      : null;
    return row;
  });
}

function split(games) {
  const band = (lo, hi) => games.filter((g) => lo <= g.opp - g.own && g.opp - g.own < hi);
  return {
    stronger: stats(band(EQUAL_BAND, 10000)),
    even: stats(band(-EQUAL_BAND, EQUAL_BAND)),
    weaker: stats(band(-10000, -EQUAL_BAND)),
  };
}

/** `id` -> [eigen_pre, gegner_pre] fuer die Vorwertung jeder Partie. */
export function preRatings(games) {
  const groups = new Map();
  for (const g of games) {
    const key = g.source;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(g);
  }
  const out = new Map();
  for (const [source, gs] of groups) {
    const rows = gs
      .filter((g) => g.user_elo !== null && g.user_elo !== undefined)
      .filter((g) => g.opp_elo !== null && g.opp_elo !== undefined)
      .map((g) => ({ id: g.id, t: g.played_at || 0, own: Number(g.user_elo), opp: Number(g.opp_elo) }));
    rows.sort((a, b) => a.t - b.t);
    const { rows: analysed } = toPre(rows, source);
    for (const r of analysed) out.set(r.id, [r.own, r.opp]);
  }
  return out;
}

/** Kennzahlen einer Quelle: Verlauf (alle Partien), Form/Buckets im Fenster. */
export function compare(games, source = null, days = 30, n = null, maWindow = MA_WINDOW) {
  const prepared = prepare(games, source);
  const rows = prepared.rows;
  const dropped = prepared.dropped;
  const usable = rows.filter((g) => g.usable);

  if (!rows.length) {
    return {
      source, count: 0, history: [], form: null,
      split: split([]), buckets: buckets([]), dropped: 0,
      window: { days, n: 0, since: null, until: null },
      first_played: null, last_played: null,
    };
  }

  const history = rows.map((g) => ({ t: g.t, r: pyRound(g.own, 0) }));
  const mas = movingAverage(rows.map((g) => g.own), maWindow);
  history.forEach((row, i) => {
    row.ma = mas[i];
  });

  const lastT = rows[rows.length - 1].t;
  let win;
  let since;
  if (n) {
    win = usable.slice(-Math.max(1, Math.trunc(n)));
    since = win.length ? win[0].t : null;
  } else if (days && Math.trunc(days) > 0) {
    since = lastT - Math.trunc(days) * DAY;
    win = usable.filter((g) => g.t >= since);
  } else {
    since = null;
    win = usable;
  }

  const near = pct(
    win.filter((g) => Math.abs(g.opp - g.own) <= EQUAL_BAND).length,
    win.length,
  );

  return {
    source,
    count: rows.length,
    first_played: rows[0].t,
    last_played: lastT,
    start_rating: pyRound(rows[0].own_post, 0),
    current_rating: pyRound(rows[rows.length - 1].own_post, 0),
    avg_opp: usable.length ? pyRound(usable.reduce((s, g) => s + g.opp, 0) / usable.length, 1) : null,
    score_pct: pct(usable.reduce((s, g) => s + g.score, 0), usable.length),
    history,
    dropped,
    corrected: Boolean(RATING_IS_POST[source]),
    window: { days: days ? Math.trunc(days) : 0, n: win.length, since, until: lastT },
    form: form(win),
    near_pct: near,
    hint_narrow_pairing: Boolean(near !== null && near >= 90),
    split: split(win),
    buckets: buckets(win),
  };
}
