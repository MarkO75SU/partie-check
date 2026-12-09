/**
 * Lokaler API-Router: bildet die frueheren Server-Endpunkte (/api/...) im
 * Browser ab. Statt fetch('/api/...') ruft die Oberflaeche `handle` auf.
 *
 * Es gibt keinen Server: alle Daten kommen aus der SQLite-Datei im Browser,
 * Netzwerkzugriffe gehen nur an Lichess/Chess.com (CORS) bzw. an die lokale
 * Stockfish-WASM.
 */
import { compare, userScore } from "./analyse.js";
import { clearReplayCache, missedMates, replayCached, runPass1, runPass2, warmReplay } from "./detectors.js";
import { estimate, filterGames, simulate } from "./elo.js";
import {
  Game, dwzFirst, dwzPerformance, fideInitial, fidePerformance,
} from "./wertung.js";
import { engine, collectFens } from "./engine.js";
import * as exportMod from "./export.js";
import * as fetcher from "./fetcher.js";
import * as db from "./db.js";
import { DEFAULTS } from "./settings.js";
import { toInt } from "./util.js";

const VOLATILE_SETTINGS = new Set(["lichess_studies", "lichess_token"]);

const cache = {
  games: null,
  state: null,
  signature: null,
  replaySig: null,
  pass1: null,
  exportData: null,
  missed: null,
  exercises: null,
  flags: null,
  digests: null,
  evalSig: null,
  warmed: false,
};

/** Fortschritt des Partie-Nachspielens (fuer die Oberflaeche). */
const replayState = { state: "idle", done: 0, total: 0 };

export function getReplayState() {
  return { ...replayState };
}

/** Signatur der abgeleiteten Ergebnisse: aendert sich nur, wenn neu gerechnet werden muss. */
/* Zwei Signaturen: Partiezustand (ohne Engine) und zusaetzlich Bewertungen. */
function gameSignature() {
  return [dataState(), replaySignature(), "v2"].join("|");
}

function evalSignature() {
  return [gameSignature(), db.evalCount()].join("|");
}

/** Gespeicherte Auswertungen uebernehmen - spart das Nachspielen nach einem Reload. */
async function hydrateDerived() {
  try {
    const stored = await db.loadDerived();
    if (!stored || stored.sigGame !== gameSignature()) return false;

    const digests = stored.digests || {};
    cache.digests = new Map();
    for (const [id, d] of Object.entries(digests)) {
      cache.digests.set(id, {
        user_fens: d.f || [],
        user_moves: d.m || [],
        user_win: Boolean(d.w),
      });
    }
    cache.flags = new Map(Object.entries(stored.flags || {}));
    cache.pass1 = stored.pass1 || null;
    cache.missed = stored.sigEval === evalSignature() ? stored.missed || null : null;
    cache.evalSig = stored.sigEval || null;

    cache.warmed = true;
    replayState.state = "done";
    replayState.done = 0;
    replayState.total = 0;
    return Boolean(cache.pass1);
  } catch (_) {
    return false;
  }
}

/** Zugdaten einer Partie aus dem Speicher (sonst Nachspielen). */
function digestFor(g) {
  if (cache.digests && cache.digests.has(g.id)) return cache.digests.get(g.id);
  return replayCached(g);
}

/** Ergebnisse sichern (nur nach vollstaendigem Durchlauf sinnvoll). */
async function persistDerived(games) {
  if (!cache.warmed || !cache.pass1) return;
  try {
    const evals = db.loadAllEvals();
    const flags = {};
    const digests = {};
    for (const g of games || []) {
      flags[g.id] = gameFlags(g, evals);
      const ev = digestFor(g);
      if (ev) {
        digests[g.id] = {
          f: ev.user_fens || [],
          m: ev.user_moves || [],
          w: ev.user_win ? 1 : 0,
        };
      }
    }
    await db.saveDerived({
      sigGame: gameSignature(),
      sigEval: evalSignature(),
      pass1: cache.pass1,
      missed: cache.missed,
      flags,
      digests,
      saved_at: Date.now(),
    });
  } catch (_) {
    /* Beschleunigung, kein Muss */
  }
}

/** Replay-Cache einmalig fuellen; danach sind alle Auswertungen schnelle Map-Zugriffe. */
let warming = null;

async function ensureReplay(games) {
  if (cache.warmed) return;
  if (warming) return warming; // laufenden Durchgang nicht ein zweites Mal starten
  if (await hydrateDerived()) return;
  replayState.state = "running";
  replayState.done = 0;
  replayState.total = games.length;
  warming = (async () => {
    try {
      await warmReplay(games, (done, total) => {
        replayState.done = done;
        replayState.total = total;
      });
      replayState.state = "done";
      cache.warmed = true;
    } catch (err) {
      replayState.state = "error";
      throw err;
    } finally {
      warming = null;
    }
  })();
  return warming;
}

function dataState() {
  return db.countGames() + "|" + db.lastPlayedAt();
}

function settingsSignature() {
  const settings = db.getAllSettings();
  return Object.keys(settings)
    .filter((key) => !VOLATILE_SETTINGS.has(key))
    .sort()
    .map((key) => key + "=" + String(settings[key]))
    .join("&");
}

function cachedGames() {
  const state = dataState();
  const signature = settingsSignature();
  const replaySig = replaySignature();
  if (cache.state !== state) {
    cache.games = db.getGames();
    cache.pass1 = null;
    cache.exportData = null;
    cache.missed = null;
    cache.exercises = null;
    cache.warmed = false;
    cache.state = state;
    cache.signature = signature;
    cache.replaySig = replaySig;
  } else {
    // Nur Aenderungen, die das Nachspielen wirklich beeinflussen, verwerfen
    // den Replay-Cache (z. B. Nutzername oder Zeitkontroll-Filter).
    if (cache.replaySig !== replaySig) {
      cache.pass1 = null;
      cache.exportData = null;
      cache.missed = null;
      cache.exercises = null;
      cache.warmed = false;
      clearReplayCache();
      cache.replaySig = replaySig;
    } else if (cache.signature !== signature) {
      cache.pass1 = null;
      cache.exportData = null;
      cache.missed = null;
      cache.exercises = null;
    }
    cache.signature = signature;
  }
  return cache.games;
}

/** Einstellungen, die das Partie-Nachspielen beeinflussen. */
function replaySignature() {
  const s = db.getAllSettings();
  return [s.username, s.username_lichess, s.username_chesscom, s.lichess_tc].join("|");
}

function username() {
  const s = db.getAllSettings();
  const base = String(s.username || "").trim();
  return String(s.username_lichess || "").trim() || base;
}

/** Ist ueberhaupt ein Name hinterlegt (fuer "needs_username"-Hinweise)? */
function hasUsername() {
  const s = db.getAllSettings();
  return Boolean(String(s.username || "").trim() ||
    String(s.username_lichess || "").trim() ||
    String(s.username_chesscom || "").trim());
}

export function invalidateAll() {
  cache.games = null;
  cache.state = null;
  cache.signature = null;
  cache.pass1 = null;
  cache.exportData = null;
  cache.missed = null;
  cache.exercises = null;
  cache.warmed = false;
  clearReplayCache();
}

/**
 * Nur die abgeleiteten Ergebnisse verwerfen, den Replay-Cache behalten.
 * Wird nach Einstellungsaenderungen benutzt, damit nicht 3000 Partien erneut
 * nachgespielt werden, obwohl sich an den Partien nichts geaendert hat.
 */
export function invalidateDerived() {
  cache.pass1 = null;
  cache.exportData = null;
  cache.missed = null;
  cache.exercises = null;
  cache.signature = null;
}

function stats() {
  const games = cachedGames();
  let win = 0;
  let loss = 0;
  let draw = 0;
  for (const g of games) {
    const r = g.result;
    if (r === "1/2-1/2") draw += 1;
    else if ((r === "1-0" && g.color === "white") || (r === "0-1" && g.color === "black")) win += 1;
    else if (r === "1-0" || r === "0-1") loss += 1;
  }
  return { win, loss, draw, total: win + loss + draw };
}

function exportPayload() {
  if (cache.exportData === null) {
    const settings = db.getAllSettings();
    const games = filterGames(cachedGames(), settings);
    cache.exportData = exportMod.build(games, username());
  }
  return cache.exportData;
}

function token() {
  const value = String(db.getAllSettings().lichess_token || "").trim();
  return value ? [value, "settings"] : ["", ""];
}

function storedStudyIds() {
  const raw = db.getAllSettings().lichess_studies || "[]";
  try {
    return JSON.parse(raw)
      .filter((s) => s && typeof s === "object" && s.id)
      .map((s) => s.id);
  } catch (_) {
    return [];
  }
}

function rememberStudies(studies) {
  const raw = db.getAllSettings().lichess_studies || "[]";
  let known = {};
  try {
    for (const s of JSON.parse(raw)) {
      if (s && typeof s === "object" && s.id) known[s.id] = s;
    }
  } catch (_) {
    known = {};
  }
  for (const s of studies) {
    const id = s.study_id;
    if (!id) continue;
    const old = known[id] || {};
    known[id] = {
      id,
      name: s.name || old.name || "",
      url: s.url || old.url || "",
      fingerprint: s.fingerprint || old.fingerprint || "",
      games: s.games ?? old.games ?? null,
      created_at: old.created_at || Date.now(),
    };
  }
  db.setSetting("lichess_studies", JSON.stringify(Object.values(known)));
}

/** Bereits angelegte Studien: Fingerabdruck -> Eintrag. */
function knownStudyRegistry() {
  const raw = db.getAllSettings().lichess_studies || "[]";
  const map = new Map();
  try {
    for (const s of JSON.parse(raw)) {
      if (s && s.fingerprint && s.url) map.set(s.fingerprint, s);
    }
  } catch (_) {
    /* unlesbar -> leer */
  }
  return map;
}

const STUDY_ID_RE = /^[A-Za-z0-9]{8}$/;

/* ------------------------------------------------------------ Partienliste */

function gameLink(g) {
  const gid = String(g.id || "").split(":").slice(1).join(":");
  return g.source === "lichess"
    ? "https://lichess.org/" + gid
    : "https://www.chess.com/game/live/" + gid;
}

/**
 * Beispielen die eigene Farbe zuordnen, damit die Bretter aus Sicht des
 * Spielers gedreht werden. Rein fuer die Oberflaeche - der Paritaetstest
 * bekommt diese Felder nicht zu sehen.
 */
function attachColors(findings, games) {
  const byLink = new Map();
  for (const g of games) byLink.set(gameLink(g), g.color);
  for (const f of findings || []) {
    for (const e of f.examples || []) {
      if (!e.color) e.color = byLink.get(e.link) || null;
    }
  }
  return findings;
}

function gameFlags(g, evals) {
  if (cache.flags && cache.flags.has(g.id)) return cache.flags.get(g.id);
  const ev = replayCached(g);
  const flags = { blunders: 0, missed: 0, squandered: 0, mate_failed: 0, lost_on_time: false };
  if (!ev) return flags;
  flags.blunders = ev.blunders.length;
  flags.mate_failed = Object.values(ev.mate_scenarios)
    .filter((sc) => sc.status !== "umgewandelt").length;
  flags.lost_on_time = Boolean(ev.lost_on_time);
  for (const fen of ev.user_fens || []) {
    const e = evals.get(fen);
    if (!e) continue;
    if (e.mate_ply && e.mate_ply > 0) flags.missed += 1;
    else if (e.score_cp && e.score_cp >= 100 && !ev.user_win) flags.squandered += 1;
  }
  return flags;
}

/** Partien nach Filtern auswaehlen (ohne Pagination). */
function filterGameList(params) {
  const games = cachedGames();
  const source = params.get("source") || "";
  const days = toInt(params.get("days"), 0);
  const color = params.get("color") || "";
  const result = params.get("result") || "";
  const q = String(params.get("q") || "").trim().toLowerCase();

  let until = 0;
  for (const g of games) if ((g.played_at || 0) > until) until = g.played_at || 0;
  const since = days && days > 0 ? until - days * 86400 : null;

  return games.filter((g) => {
    if (source && g.source !== source) return false;
    if (since !== null && (g.played_at || 0) < since) return false;
    if (color && g.color !== color) return false;
    if (result) {
      const win = (g.result === "1-0" && g.color === "white") ||
        (g.result === "0-1" && g.color === "black");
      const loss = (g.result === "1-0" && g.color === "black") ||
        (g.result === "0-1" && g.color === "white");
      if (result === "win" && !win) return false;
      if (result === "loss" && !loss) return false;
      if (result === "draw" && g.result !== "1/2-1/2") return false;
    }
    if (q) {
      const hay = [g.opening, g.eco, g.white, g.black, g.opp_elo, g.user_elo]
        .filter((v) => v !== null && v !== undefined).join(" ").toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  }).sort((a, b) => (b.played_at || 0) - (a.played_at || 0));
}

function listGames(params) {
  const evals = db.loadAllEvals();
  const flagged = params.get("flagged") === "true";
  const limit = Math.max(1, Math.min(500, toInt(params.get("limit"), 100)));
  const offset = Math.max(0, toInt(params.get("offset"), 0));

  const candidates = filterGameList(params);
  const items = [];
  let matched = 0;
  for (const g of candidates) {
    const base = {
      id: g.id,
      source: g.source,
      played_at: g.played_at,
      color: g.color,
      result: g.result,
      opp: g.color === "white" ? g.black : g.white,
      user_elo: g.user_elo,
      opp_elo: g.opp_elo,
      time_control: g.time_control,
      eco: g.eco,
      opening: g.opening,
      link: gameLink(g),
    };
    if (flagged) {
      base.flags = gameFlags(g, evals);
      const any = base.flags.blunders || base.flags.missed ||
        base.flags.squandered || base.flags.mate_failed || base.flags.lost_on_time;
      if (!any) continue;
      matched += 1;
      if (matched > offset && items.length < limit) items.push(base);
    } else {
      if (matched >= offset && items.length < limit) {
        base.flags = gameFlags(g, evals);
        items.push(base);
      }
      matched += 1;
    }
  }
  return { total: matched, games_in_db: candidates.length, items };
}

function pgnForGames(params) {
  const games = filterGameList(params);
  const pgn = games.map((g) => String(g.pgn || "").trim()).join("\n\n") + "\n";
  const blob = new Blob([pgn], { type: "application/x-chess-pgn" });
  if (apiBlobUrl) URL.revokeObjectURL(apiBlobUrl);
  apiBlobUrl = URL.createObjectURL(blob);
  return { count: games.length, bytes: blob.size, download: apiBlobUrl };
}

let apiBlobUrl = "";


/** Zentrale Verarbeitung: Pfad -> Antwortobjekt (wie die frueheren Endpunkte). */
export async function handle(path, opts = {}) {
  const url = new URL(path, "http://local");
  const route = url.pathname;
  const method = (opts.method || "GET").toUpperCase();
  const body = opts.body || {};

  /* ------------------------------------------------------------- Fetch */
  if (route === "/api/fetch" && method === "POST") {
    if (fetcher.isRunning()) return { started: false, reason: "Laeuft bereits" };
    fetcher.fetchAll().catch((err) => fetcher.setError(String(err)));
    return { started: true };
  }
  if (route === "/api/fetch/status") {
    return fetcher.getStatus();
  }

  /* ------------------------------------------------------------- Daten */
  if (route === "/api/games/summary") {
    return {
      lichess: db.countGames("lichess"),
      chesscom: db.countGames("chesscom"),
      total: db.countGames(),
    };
  }
  if (route === "/api/games") {
    if (url.searchParams.get("flagged") === "true") {
      await ensureReplay(cachedGames());
    }
    return listGames(url.searchParams);
  }
  if (route === "/api/games/pgn" && method === "POST") {
    return pgnForGames(new URLSearchParams(body.filters || {}));
  }
  if (route === "/api/games/lichess" && method === "POST") {
    const raw = String(body.url || body.id || "");
    const key = raw.split("/").filter(Boolean).pop() || "";
    const games = cachedGames();
    const game = games.find((g) => g.id === body.id) ||
      games.find((g) => g.source === "chesscom" && g.id.endsWith(key));
    if (!game) return { ok: false, error: "Partie nicht gefunden." };
    const pgn = String(game.pgn || "").replace(/\r\n/g, "\n");
    if (!pgn) return { ok: false, error: "Für diese Partie ist kein PGN gespeichert." };

    // Namen und Ergebnis mitgeben, damit Lichess die Spieler anzeigt.
    const head = [];
    for (const key2 of ["White", "Black", "WhiteElo", "BlackElo", "Result", "Date", "Event"]) {
      const m = new RegExp('^\\[' + key2 + '\\s+"([^"]*)"\\]', "m").exec(pgn);
      if (m && m[1]) head.push('[' + key2 + ' "' + m[1] + '"]');
    }
    // Uhr-Kommentare und Zugnummern weg - die braucht Lichess nicht.
    const moves = pgn
      .replace(/\[[^\]]*\]\s*/g, "")
      .replace(/\{[^}]*\}/g, "")
      .replace(/[0-9]+\.(\.\.)?\s*/g, "")
      .replace(/\s+/g, " ")
      .trim();
    const withNames = head.length ? head.join("\n") + "\n\n" + moves : moves;
    const base = "https://lichess.org/analysis/pgn/";
    let url = base + encodeURIComponent(withNames);
    // Sehr lange Partien: ohne Kopfzeilen bleibt die URL kuerzer.
    if (url.length > 6000 && head.length) {
      url = base + encodeURIComponent(moves);
      head.length = 0;
    }
    return { ok: true, url, url_ok: url.length <= 8000, pgn: withNames,
      names: head.length > 0, source: game.source, game_id: game.id };
  }
  if (route === "/api/stats") {
    return stats();
  }

  /* --------------------------------------------------------------- Elo */
  if (route === "/api/elo") {
    const games = cachedGames();
    const settings = db.getAllSettings();
    const source = url.searchParams.get("source");
    if (source) return { result: simulate(games, source, settings) };
    const per = {};
    for (const s of ["lichess", "chesscom"]) per[s] = simulate(games, s, settings);
    const combined = String(settings.combine_sources).toLowerCase() === "true"
      ? simulate(games, null, settings)
      : null;
    return { per_source: per, combined };
  }
  if (route === "/api/wertung") {
    const settings = db.getAllSettings();
    const games = filterGames(cachedGames(), settings);
    const rows = [];
    for (const g of games) {
      const score = userScore(g);
      const opp = Number(g.opp_elo);
      if (score === null || !opp) continue;
      rows.push(new Game(opp, score));
    }
    const safe = (fn) => {
      try { return fn(rows); } catch (_) { return null; }
    };
    return {
      games: rows.length,
      fide_performance: safe(fidePerformance),
      fide_initial: safe(fideInitial),
      dwz_performance: safe(dwzPerformance),
      dwz_first: safe(dwzFirst),
    };
  }
  if (route === "/api/estimate") {
    return estimate(db.getAllSettings());
  }
  if (route === "/api/vergleich") {
    const days = Math.max(0, Math.min(3650, toInt(url.searchParams.get("days"), 30)));
    let n = toInt(url.searchParams.get("n"), null);
    if (n !== null) n = Math.max(10, Math.min(5000, n));
    const games = cachedGames();
    const bySource = {};
    for (const s of ["lichess", "chesscom"]) {
      bySource[s] = compare(games, s, days, n);
    }
    return { days, n, by_source: bySource };
  }

  /* ---------------------------------------------------------- Training */
  if (route === "/api/training") {
    const name = username();
    if (!hasUsername()) {
      return { findings: [], eval_count: db.evalCount(), needs_username: true };
    }
    const games = cachedGames();
    const warm = url.searchParams.get("warm") !== "false";
    if (!warm && cache.pass1 === null) {
      return { findings: [], pending: true, eval_count: db.evalCount() };
    }
    await ensureReplay(games);
    if (cache.pass1 === null) {
      cache.pass1 = runPass1(games, name, db.getAllSettings(), { extra: true });
    }
    // Engine-Funde ohne Replay berechnen: die Zugdaten liegen im Speicher.
    if (cache.missed === null && db.evalCount() > 0) {
      cache.missed = missedMates(games, name, db.loadAllEvals(), digestFor);
    }
    let findings = cache.pass1.slice();
    if (url.searchParams.get("deep") === "true" || db.evalCount() > 0) {
      findings = findings.concat(runPass2(games, name, db.loadAllEvals()));
    }
    cache.evalSig = evalSignature();
    await persistDerived(games);
    return { findings: attachColors(findings, games), eval_count: db.evalCount() };
  }
  if (route === "/api/training/warm" && method === "POST") {
    const games = cachedGames();
    if (!games.length) return { started: false, reason: "keine Partien" };
    // Absichtlich nicht awaiten: die Oberflaeche soll sofort weiterarbeiten.
    ensureReplay(games)
      .then(() => persistDerived(games))
      .catch(() => { /* Fehler zeigt der Training-Tab */ });
    return { started: true, games: games.length, status: getReplayState() };
  }
  if (route === "/api/training/status") {
    return getReplayState();
  }
  if (route === "/api/training/missed-mates") {
    const name = username();
    if (!hasUsername()) {
      return { total: 0, by_mate_in: {}, items: [],
        eval_count: db.evalCount(), needs_username: true };
    }
    const settings = db.getAllSettings();
    const games = filterGames(cachedGames(), settings);
    await ensureReplay(games);
    if (cache.missed === null) {
      cache.missed = missedMates(games, name, db.loadAllEvals(), digestFor);
    }
    let items = cache.missed;
    const source = url.searchParams.get("source");
    if (source === "lichess" || source === "chesscom") {
      items = items.filter((i) => i.source === source);
    }
    const byIn = {};
    for (const item of items) {
      byIn[item.mate_in] = (byIn[item.mate_in] || 0) + 1;
    }
    await persistDerived(games);
    return { total: items.length, by_mate_in: byIn, items,
      eval_count: db.evalCount() };
  }
  /* ------------------------------------------------------ Lichess-Export */
  if (route === "/api/export/lichess" && method === "GET") {
    const settings = db.getAllSettings();
    await ensureReplay(filterGames(cachedGames(), settings));
    const data = { ...exportPayload() };
    const [tok, source] = token();
    data.token_set = Boolean(tok);
    data.token_source = source;
    data.visibility = settings.study_visibility || "unlisted";
    return data;
  }
  if (route === "/api/export/lichess/import" && method === "POST") {
    const settings = db.getAllSettings();
    await ensureReplay(filterGames(cachedGames(), settings));
    const [tok, source] = token();
    if (!tok) {
      return { ok: false,
        error: "Kein Lichess-Token hinterlegt. Unter Einstellungen → Lichess-Token steht die Anleitung (Scope study:write)." };
    }
    let visibility = String(body.visibility || settings.study_visibility || "unlisted").trim();
    if (!["public", "unlisted", "private"].includes(visibility)) visibility = "unlisted";
    // Doppelungen vermeiden: lokal bekannte Studien (Fingerabdruck) und - soweit
    // abrufbar - die bereits vorhandenen Studien des Kontos.
    const registry = knownStudyRegistry();
    let existingNames = new Set();
    let remoteChecked = false;
    try {
      const account = await exportMod.accountId(tok);
      if (account) {
        existingNames = await exportMod.listStudyNames(tok, account);
        remoteChecked = true;
      }
    } catch (_) {
      /* Liste ist optional: ohne sie greift nur der lokale Abgleich */
    }
    const results = await exportMod.importAll(exportPayload(), tok, visibility, null, {
      existingNames, registry,
    });
    rememberStudies(results);
    return {
      ok: true,
      visibility,
      token_source: source,
      remote_checked: remoteChecked,
      studies: results,
      created: results.filter((r) => r.ok && !r.skipped).length,
      skipped: results.filter((r) => r.skipped).length,
      failed: results.filter((r) => !r.ok).length,
    };
  }
  if (route === "/api/export/lichess/cleanup" && method === "POST") {
    const [tok] = token();
    if (!tok) return { ok: false, error: "Kein Lichess-Token hinterlegt." };
    let ids = (Array.isArray(body.study_ids) ? body.study_ids : [])
      .filter((i) => typeof i === "string")
      .map((i) => i.trim().replace(/\/+$/, "").split("/").pop())
      .filter((i) => STUDY_ID_RE.test(i));
    if (ids.length) {
      rememberStudies(ids.map((i) => ({ study_id: i, name: "", url: "" })));
    } else {
      ids = storedStudyIds();
    }
    if (!ids.length) {
      return { ok: false,
        error: "Keine Studien bekannt. Nach einem Import sind sie gespeichert." };
    }
    const results = [];
    for (const id of ids) {
      try {
        const removed = await exportMod.pruneEmptyChapters(tok, id);
        results.push({ study_id: id, url: "https://lichess.org/study/" + id,
          removed, ok: true });
      } catch (err) {
        results.push({ study_id: id, ok: false, error: err.message || String(err) });
      }
      await new Promise((resolve) => setTimeout(resolve, 300));
    }
    return { ok: true, removed: results.reduce((s, r) => s + (r.removed || 0), 0),
      studies: results };
  }

  /* ------------------------------------------------------------- Engine */
  if (route === "/api/engine/analyze" && method === "POST") {
    const name = username();
    if (!hasUsername()) {
      return { ok: false,
        error: "Bitte zuerst unter Einstellungen deinen Lichess- bzw. Chess.com-Namen eintragen." };
    }
    const settings = db.getAllSettings();
    const games = filterGames(cachedGames(), settings);
    await ensureReplay(games);
    const fens = collectFens(games, name, body.mode || "quick");
    const queued = engine.analyze(fens, body.mode || "quick");
    return { ok: true, queued, status: engine.getStatus() };
  }
  if (route === "/api/engine/stop" && method === "POST") {
    const dropped = engine.stop();
    return { ok: true, dropped, status: engine.getStatus() };
  }
  if (route === "/api/engine/status") {
    return engine.getStatus();
  }
  if (route === "/api/engine/test") {
    return engine.test();
  }
  if (route === "/api/engine/custom" && method === "GET") {
    const settings = db.getAllSettings();
    return {
      source: settings.engine_source,
      kind: settings.engine_custom_kind,
      name: settings.engine_custom_name,
      meta: await db.customEngineInfo(),
    };
  }
  if (route === "/api/engine/custom" && method === "POST") {
    if (!body.js) return { ok: false, error: "Keine Engine-JS-Datei empfangen." };
    const kind = body.kind === "single" ? "single" : "pair";
    const meta = await db.saveCustomEngine({
      js: body.js,
      wasm: body.wasm || null,
      name: body.name || "Eigene Engine",
      kind,
    });
    db.setSetting("engine_source", "custom");
    db.setSetting("engine_custom_name", meta.name);
    db.setSetting("engine_custom_kind", kind);
    engine.invalidate();
    const test = await engine.test();
    return { ok: true, meta, test, status: engine.getStatus() };
  }
  if (route === "/api/engine/custom" && method === "DELETE") {
    await db.deleteCustomEngine();
    db.setSetting("engine_source", "builtin");
    db.setSetting("engine_custom_name", "");
    engine.invalidate();
    return { ok: true, status: engine.getStatus() };
  }
  if (route === "/api/engine/source" && method === "POST") {
    const source = body.source === "custom" ? "custom" : "builtin";
    if (source === "custom" && !(await db.customEngineInfo())) {
      return { ok: false, error: "Es ist noch keine eigene Engine gespeichert." };
    }
    db.setSetting("engine_source", source);
    engine.invalidate();
    return { ok: true, status: engine.getStatus() };
  }
  if (route === "/api/engine/detect") {
    return { paths: [] };
  }

  /* --------------------------------------------------------- Einstellungen */
  if (route === "/api/settings" && method === "GET") {
    const settings = db.getAllSettings();
    const [tok, source] = token();
    settings.lichess_token_set = tok ? "true" : "false";
    settings.lichess_token_source = source;
    settings.lichess_token = "";
    return settings;
  }
  if (route === "/api/settings" && method === "POST") {
    if (body.clear_token) db.setSetting("lichess_token", "");
    let tokenChanged = false;
    let engineChanged = false;
    for (const [key, value] of Object.entries(body.settings || {})) {
      if (!(key in DEFAULTS)) continue;
      if (key === "lichess_token" && !String(value).trim()) continue;
      if (key === "lichess_token") tokenChanged = true;
      if (key.startsWith("engine_")) engineChanged = true;
      db.setSetting(key, value);
    }
    if (engineChanged) engine.invalidate();
    const result = { ok: true };
    if (tokenChanged) {
      try {
        result.token_check = await exportMod.testToken(db.getAllSettings().lichess_token);
      } catch (err) {
        result.token_check = { ok: false, error: err.message || String(err) };
      }
    }
    return result;
  }
  if (route === "/api/lichess/token/test" && method === "POST") {
    const [tok] = token();
    if (!tok) return { ok: false, error: "Kein Lichess-Token hinterlegt." };
    try {
      return await exportMod.testToken(tok);
    } catch (err) {
      return { ok: false, error: err.message || String(err) };
    }
  }

  /* -------------------------------------------------------- Lokale Daten */
  if (route === "/api/local/import-pgn" && method === "POST") {
    const text = String(body.text || "");
    if (!text.trim()) return { ok: false, error: "Die Datei ist leer." };
    const result = await fetcher.importPgnText(text, fetcher.namesFor(db.getAllSettings()));
    invalidateAll();
    return { ok: true, ...result, info: db.dbInfo() };
  }
  if (route === "/api/local/info") {
    const info = db.dbInfo();
    const estimate = await db.storageEstimate();
    return {
      ...info,
      persisted: await db.isPersisted(),
      storage: estimate,
    };
  }
  if (route === "/api/local/reset" && method === "POST") {
    await db.resetDatabase();
    invalidateAll();
    return { ok: true };
  }

  throw new Error("Unbekannter Endpunkt: " + route);
}
