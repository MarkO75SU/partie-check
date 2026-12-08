/**
 * Paritaetstest: vergleicht die JS-Portierung mit den Ergebnissen der
 * Python-Implementierung auf denselben Partien.
 *
 *   python tests/make_fixtures.py
 *   node tests/parity.mjs
 *
 * Die Python-Seite ist das Orakel: alle fachlichen Zahlen muessen uebereinstimmen.
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { compare } from "../src/analyse.js";
import { missedMates, replay, runPass1, runPass2 } from "../src/detectors.js";
import { estimate, simulate } from "../src/elo.js";
import {
  dwzFirst,
  dwzPerformance,
  dwzUpdate,
  fideInitial,
  fidePerformance,
  Game,
} from "../src/wertung.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const FIXTURES = join(HERE, "fixtures");

// Fixtures enthalten echte Partien und sind deshalb nicht im Repository.
if (!existsSync(FIXTURES)) {
  console.error("Fixtures fehlen (sollten im Repo liegen). Neu erzeugen mit:");
  console.error("  python tests/make_fixtures.py");
  process.exit(1);
}

const load = (name) => JSON.parse(readFileSync(join(FIXTURES, name), "utf8"));

const games = load("games.json");
const expected = load("expected.json");
const evals = new Map(load("evals.json").map(([fen, score_cp, mate_ply, best_uci]) =>
  [fen, { score_cp, mate_ply, best_uci }]));

const errors = [];
let checks = 0;

function fail(path, message) {
  if (errors.length < 40) errors.push(path + ": " + message);
}

function isNum(v) {
  return typeof v === "number";
}

function cmp(label, exp, act, path = label) {
  checks += 1;
  if (isNum(exp) && isNum(act)) {
    if (Number.isNaN(exp) && Number.isNaN(act)) return;
    if (!Number.isFinite(exp) || !Number.isFinite(act)) {
      if (exp !== act) fail(path, `erwartet ${exp}, erhalten ${act}`);
      return;
    }
    const tol = 1e-6 * Math.max(1, Math.abs(exp), Math.abs(act));
    if (Math.abs(exp - act) > tol) fail(path, `erwartet ${exp}, erhalten ${act}`);
    return;
  }
  if (Array.isArray(exp) || Array.isArray(act)) {
    if (!Array.isArray(exp) || !Array.isArray(act)) {
      fail(path, `Array erwartet (${Array.isArray(exp) ? "exp" : "act"})`);
      return;
    }
    if (exp.length !== act.length) fail(path, `Laenge ${exp.length} != ${act.length}`);
    const n = Math.min(exp.length, act.length);
    for (let i = 0; i < n; i++) cmp(`${path}[${i}]`, exp[i], act[i]);
    return;
  }
  if (exp && act && typeof exp === "object" && typeof act === "object") {
    const ek = Object.keys(exp).sort();
    const ak = Object.keys(act).sort();
    const missing = ek.filter((k) => !ak.includes(k));
    const extra = ak.filter((k) => !ek.includes(k));
    if (missing.length) fail(path, "fehlende Schluessel: " + missing.join(","));
    if (extra.length) fail(path, "zusaetzliche Schluessel: " + extra.join(","));
    for (const k of ek) if (k in act) cmp(`${path}.${k}`, exp[k], act[k]);
    return;
  }
  if (exp !== act) fail(path, `erwartet ${JSON.stringify(exp)}, erhalten ${JSON.stringify(act)}`);
}

const settings = expected.settings;
const username = expected.username;

/* ---------------------------------------------------------------- Elo */
for (const source of ["lichess", "chesscom"]) {
  cmp(`elo.${source}`, expected.elo[source], simulate(games, source, settings));
}
cmp("elo.combined", expected.elo.combined, simulate(games, null, settings));
cmp("estimate", expected.estimate, estimate(settings));

/* ------------------------------------------------------------ Vergleich */
for (const [label, source, days] of [
  ["lichess_90", "lichess", 90],
  ["lichess_all", "lichess", 0],
  ["chesscom_90", "chesscom", 90],
  ["chesscom_all", "chesscom", 0],
]) {
  cmp(`compare.${label}`, expected.compare[label], compare(games, source, days));
}

/* ------------------------------------------------------------- Training */
cmp("training", expected.training, runPass1(games, username, settings));
cmp("missed", expected.missed, missedMates(games, username, evals));
cmp("pass2", expected.pass2, runPass2(games, username, evals));

/* --------------------------------------------------------------- Replay */
for (const [id, exp] of Object.entries(expected.replays)) {
  const game = games.find((g) => g.id === id);
  const act = replay(game);
  if (!act) {
    fail(`replay.${id}`, "kein Ergebnis");
    continue;
  }
  cmp(`replay.${id}.blunders`, exp.blunders, act.blunders);
  cmp(`replay.${id}.clocks`, exp.clocks, act.clocks);
  cmp(`replay.${id}.low_clock_moves`, exp.low_clock_moves, act.low_clock_moves);
  cmp(`replay.${id}.user_fens`, exp.user_fens, act.user_fens);
  cmp(`replay.${id}.user_moves`, exp.user_moves, act.user_moves);
  cmp(`replay.${id}.flags`, {
    lost_on_time: exp.lost_on_time,
    lost_on_time_ahead: exp.lost_on_time_ahead,
    mat_user_end: exp.mat_user_end,
    mat_opp_end: exp.mat_opp_end,
  }, {
    lost_on_time: act.lost_on_time,
    lost_on_time_ahead: act.lost_on_time_ahead,
    mat_user_end: act.mat_user_end,
    mat_opp_end: act.mat_opp_end,
  });
  const norm = (obj) => Object.values(obj)
    .map((s) => [s.label, s.status, s.converted, s.fen])
    .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  cmp(`replay.${id}.mate_scenarios`, norm(exp.mate_scenarios), norm(act.mate_scenarios));
}

/* -------------------------------------------------------------- Wertung */
const w = expected.wertung;
if (w.fide_initial) {
  const gs = w.games.map((g) => new Game(g.opp, g.score));
  cmp("wertung.fide_initial", w.fide_initial, fideInitial(gs));
  cmp("wertung.dwz_first", w.dwz_first, dwzFirst(gs));
  cmp("wertung.fide_performance", w.fide_performance, fidePerformance(gs));
  cmp("wertung.dwz_performance", w.dwz_performance, dwzPerformance(gs));
  cmp("wertung.dwz_update", w.dwz_update, dwzUpdate(1650, 12, 41, gs));
}

/* --------------------------------------------------------------- Ergebnis */
if (errors.length) {
  console.error(`FEHLER (${errors.length}${errors.length >= 40 ? "+" : ""}):`);
  for (const e of errors) console.error("  - " + e);
  process.exit(1);
}
console.log(`OK: ${checks} Vergleiche, keine Abweichung.`);
