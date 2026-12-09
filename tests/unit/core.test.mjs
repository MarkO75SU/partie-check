import assert from "node:assert/strict";
import { test } from "node:test";

import { filterGames, gameClass, kFactor, expectedScore, fideOffset, selectedClasses } from "../../src/elo.js";
import { userScore } from "../../src/analyse.js";
import { pyFixed, pyRound, studyFingerprint } from "../../src/util.js";
import { parseHeaders, splitPgnStream } from "../../src/pgn.js";

/* ---------- Rundung wie Python ---------- */

test("pyRound rundet kaufmaennisch mit ties-to-even", () => {
  assert.equal(pyRound(2.5, 0), 2);
  assert.equal(pyRound(3.5, 0), 4);
  assert.equal(pyRound(-2.5, 0), -2);
  assert.equal(pyRound(1.2345, 2), 1.23);
  assert.equal(pyRound(1587.5, 0), 1588);
});

test("pyFixed erzeugt Python-Formatierung", () => {
  assert.equal(pyFixed(1.005, 2), "1.00");
  assert.equal(pyFixed(3.14159, 1), "3.1");
  assert.equal(pyFixed(0, 2), "0.00");
});

/* ---------- Zeitklassen ---------- */

test("gameClass leitet aus Zeitkontrolle und time_class ab", () => {
  assert.equal(gameClass({ time_control: "60+0" }), "bullet");
  assert.equal(gameClass({ time_control: "180+0" }), "blitz");
  assert.equal(gameClass({ time_control: "600+0" }), "rapid");
  assert.equal(gameClass({ time_control: "1800+0" }), "classical");
  assert.equal(gameClass({ time_class: "daily" }), "daily");
  assert.equal(gameClass({ time_class: "correspondence" }), "daily");
  assert.equal(gameClass({ time_control: "" }), "unknown");
});

test("selectedClasses liest JSON, sonst alte Regel", () => {
  assert.deepEqual(selectedClasses({ time_classes: '["rapid","blitz"]' }), ["rapid", "blitz"]);
  assert.equal(selectedClasses({ time_classes: "" }), null);
  assert.equal(selectedClasses({ time_classes: "kaputt" }), null);
});

test("filterGames nutzt die Auswahl oder faellt auf lichess_tc zurueck", () => {
  const games = [
    { source: "lichess", time_control: "600+0" },
    { source: "lichess", time_control: "180+0" },
    { source: "chesscom", time_control: "600" },
  ];
  assert.equal(filterGames(games, { time_classes: '["rapid"]' }).length, 2);
  assert.equal(filterGames(games, { time_classes: '["blitz"]' }).length, 1);
  assert.equal(filterGames(games, { lichess_tc: "600+0" }).length, 2);
});

/* ---------- FIDE-Regeln ---------- */

test("expectedScore kappt bei 400 Punkten", () => {
  assert.equal(expectedScore(1500, 1500), 0.5);
  assert.ok(Math.abs(expectedScore(1500, 1900) - 1 / 11) < 1e-12);
  assert.ok(Math.abs(expectedScore(1500, 2500) - 1 / 11) < 1e-12);
  assert.ok(Math.abs(expectedScore(2000, 1200) - 10 / 11) < 1e-12);
});

test("kFactor folgt der Reihenfolge der FIDE-Regeln", () => {
  const base = { k40_games: "30" };
  assert.equal(kFactor(0, 1500, false, base), 40);   // erste Partien
  assert.equal(kFactor(30, 1500, false, base), 20);  // danach
  assert.equal(kFactor(100, 1500, true, base), 10);  // 2400 erreicht

  // Jugend: K=40 unter 2300, unabhaengig von der Partienzahl
  assert.equal(kFactor(40, 2200, false, { ...base, youth: "true" }), 40);
  assert.equal(kFactor(40, 2300, false, { ...base, youth: "true" }), 20);
  assert.equal(kFactor(5, 2300, false, { ...base, youth: "true" }), 40); // noch in den ersten 30
});

test("fideOffset ist gekappt und niveauabhaengig", () => {
  const s = { lichess_offset: "-120", offset_slope: "40" };
  assert.equal(fideOffset("lichess", 1500, s), -120);
  assert.equal(fideOffset("lichess", 1900, s), -80);
  assert.equal(fideOffset("lichess", 3000, s), 0);
  assert.equal(fideOffset("lichess", 500, s), -220);
  assert.equal(fideOffset("lichess", 100, s), -250);
});

/* ---------- Punkte und PGN ---------- */

test("userScore bildet Ergebnis und Farbe ab", () => {
  assert.equal(userScore({ result: "1-0", color: "white" }), 1);
  assert.equal(userScore({ result: "1-0", color: "black" }), 0);
  assert.equal(userScore({ result: "1/2-1/2", color: "black" }), 0.5);
  assert.equal(userScore({ result: "*", color: "white" }), null);
});

test("splitPgnStream trennt Partien und parseHeaders liest Kopfzeilen", () => {
  const text = '[Event "A"]\n[White "x"]\n[Black "y"]\n\n1. e4 e5\n\n[Event "B"]\n\n1. d4 d5\n';
  const chunks = splitPgnStream(text);
  assert.equal(chunks.length, 2);
  assert.equal(parseHeaders(chunks[0]).White, "x");
  assert.equal(parseHeaders(chunks[1]).Event, "B");
});

test("studyFingerprint ist reihenfolgeunabhaengig und stabil", () => {
  const a = studyFingerprint(["b", "a", "c"]);
  const b = studyFingerprint(["c", "b", "a"]);
  assert.equal(a, b);
  assert.notEqual(a, studyFingerprint(["a", "b"]));
});
