/**
 * Lichess- & Chess.com-Download direkt aus dem Browser.
 *
 * Beide oeffentlichen APIs erlauben CORS (Access-Control-Allow-Origin: *),
 * daher kann die App die Partien ohne eigenen Server holen. Gespeichert wird
 * ausschliesslich in die lokale SQLite-Datei im Browser.
 */
import * as db from "./db.js";
import { parseHeaders, splitPgnStream } from "./pgn.js";
import { isTrue } from "./util.js";

const LICHESS = "https://lichess.org";
const CHESSCOM = "https://api.chess.com/pub";

const SAVED_STATE = { state: "idle", message: "", done: 0, total: 0, source: null };
let running = false;

export function getStatus() {
  return { ...SAVED_STATE };
}

export function isRunning() {
  return running;
}

export function setError(message) {
  Object.assign(SAVED_STATE, { state: "error", message, done: 0, total: 0 });
}

function setStatus(state, message = "", done = 0, total = 0, source = null) {
  Object.assign(SAVED_STATE, { state, message, done, total, source });
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function get(url, { retries = 2, timeout = 90000, as = "json" } = {}) {
  for (let attempt = 0; attempt < retries; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeout);
    let res;
    try {
      res = await fetch(url, { signal: controller.signal, redirect: "follow" });
    } catch (err) {
      clearTimeout(timer);
      if (attempt === retries - 1) throw err;
      await sleep(Math.min(8000, 2 ** attempt * 1000));
      continue;
    }
    clearTimeout(timer);
    if (res.status === 429) {
      const wait = Number(res.headers.get("Retry-After") || 5) * 1000;
      await sleep(Math.min(wait, 30000));
      continue;
    }
    if (!res.ok) {
      throw new Error("HTTP " + res.status + " bei " + url);
    }
    return as === "json" ? res.json() : res.text();
  }
  throw new Error("Rate-Limit: " + url);
}

/** UTC-Zeitstempel aus "YYYY.MM.DD" + "HH:MM:SS". */
export function parseUtc(dateStr, timeStr) {
  if (!dateStr) return null;
  const m = /(\d{4})[-.](\d{2})[-.](\d{2})[ T]?(\d{2}):(\d{2}):(\d{2})/.exec(
    String(dateStr) + " " + (timeStr || "00:00:00"),
  );
  if (!m) return null;
  return Math.floor(Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]) / 1000);
}

function toInt(value) {
  const n = Number.parseInt(value, 10);
  return Number.isFinite(n) ? n : null;
}

/** Aus PGN-Kopfzeilen einen Datenbank-Datensatz bauen (wie _game_from_headers). */
export function gameFromHeaders(headers, source, username, opts = {}) {
  const uname = String(username || "").toLowerCase();
  const white = headers.White || "";
  const black = headers.Black || "";
  let color = null;
  if (white.toLowerCase() === uname) color = "white";
  else if (black.toLowerCase() === uname) color = "black";

  const whiteElo = toInt(headers.WhiteElo);
  const blackElo = toInt(headers.BlackElo);

  let gameId = opts.gameId;
  if (gameId === undefined || gameId === null || gameId === "") {
    gameId = headers.GameId || headers.Site || "";
  }
  if (source === "chesscom" && gameId) {
    gameId = String(gameId).split("/").pop();
  }

  return {
    id: source + ":" + gameId,
    source,
    played_at: opts.endTime ||
      parseUtc(headers.UTCDate || headers.Date, headers.UTCTime || "00:00:00"),
    white,
    black,
    white_elo: whiteElo,
    black_elo: blackElo,
    result: headers.Result || "*",
    color,
    user_elo: color === "white" ? whiteElo : blackElo,
    opp_elo: color === "white" ? blackElo : whiteElo,
    time_control: opts.tc || headers.TimeControl || "",
    time_class: opts.timeClass || classFromEvent(headers.Event) || "",
    termination: headers.Termination || "",
    eco: headers.ECO || "",
    opening: headers.Opening || openingFromEcoUrl(headers.ECOUrl) || "",
    pgn: "",
  };
}

/** Lichess schreibt die Zeitklasse in den Event-Tag, z. B. "Rated Blitz game". */
/** Chess.com liefert den Eroeffnungsnamen nur in der ECO-URL, z. B.
 *  https://www.chess.com/openings/Italian-Game-Giuoco-Piano */
function openingFromEcoUrl(url) {
  const raw = String(url || "").trim();
  if (!raw) return "";
  const slug = raw.split("/").filter(Boolean).pop() || "";
  if (!slug) return "";
  const words = decodeURIComponent(slug).replace(/-+/g, " ").trim();
  return words
    .replace(/\b\w/g, (c) => c.toUpperCase())
    .replace(/\s*\d+\.\S*.*$/, "")
    .replace(/\s{2,}/g, " ")
    .trim();
}

function classFromEvent(event) {
  const m = /(bullet|blitz|rapid|classical|correspondence)/i.exec(String(event || ""));
  if (!m) return "";
  const name = m[1].toLowerCase();
  return name === "correspondence" ? "daily" : name;
}

/** PGN-Stream in einzelne Partien zerlegen. */
function storeLichessPgn(text, username, progressCb) {
  const games = [];
  for (const chunk of splitPgnStream(text)) {
    const headers = parseHeaders(chunk);
    const game = gameFromHeaders(headers, "lichess", username);
    if (game.color === null) continue;
    game.pgn = chunk;
    games.push(game);
  }
  db.upsertGames(games);
  if (progressCb) progressCb(games.length, null);
  return games.length;
}

function monthStart(date) {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1));
}

function nextMonth(date) {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 1));
}

export async function fetchLichess(username, progressCb) {
  setStatus("running", "Lade Lichess-Partien (monatsweise)...", 0, 0, "lichess");
  const base = LICHESS + "/api/games/user/" + encodeURIComponent(username);

  let createdMs = null;
  try {
    const prof = await get(LICHESS + "/api/user/" + encodeURIComponent(username));
    const rapid = prof && prof.perfs && prof.perfs.rapid ? prof.perfs.rapid.rating : "";
    db.setSetting("current_lichess_rapid", rapid === undefined || rapid === null ? "" : String(rapid));
    createdMs = prof ? prof.createdAt : null;
  } catch (err) {
    setStatus("running", "Profil nicht lesbar: " + err.message, 0, 0, "lichess");
  }

  const last = db.lastPlayedAt("lichess");
  let start;
  if (last) start = new Date((last - 86400) * 1000);
  else if (createdMs) start = new Date(createdMs);
  else start = new Date(Date.UTC(2024, 0, 1));
  start = monthStart(start);
  const now = new Date();

  const chunks = [];
  let cur = start;
  while (cur <= now) {
    const nxt = nextMonth(cur);
    chunks.push([cur, nxt]);
    cur = nxt;
  }

  setStatus("running", "Lichess: " + chunks.length + " Monats-Blöcke", 0, chunks.length, "lichess");
  let stored = 0;
  for (let i = 0; i < chunks.length; i++) {
    const [cStart, cEnd] = chunks[i];
    const params = new URLSearchParams({
      rated: "true",
      moves: "true",
      clocks: "true",
      opening: "true",
      since: String(Math.floor(cStart.getTime())),
      until: String(Math.floor(cEnd.getTime())),
    });
    let nThis = 0;
    try {
      const text = await get(base + "?" + params.toString(), { as: "text" });
      nThis = storeLichessPgn(text, username, progressCb);
      stored += nThis;
      await db.flush();
    } catch (err) {
      setStatus("running", `Block ${i + 1}/${chunks.length}: ${err.message}`,
        i + 1, chunks.length, "lichess");
      continue;
    }
    setStatus("running", `Lichess: Block ${i + 1}/${chunks.length} (${nThis} Partien)`,
      i + 1, chunks.length, "lichess");
    if (progressCb) progressCb(stored, chunks.length);
  }
  setStatus("done", "Lichess: " + stored + " Partien gespeichert", stored, chunks.length, "lichess");
  return stored;
}

export async function fetchChesscom(username, delay = 600, progressCb) {
  setStatus("running", "Lade Chess.com-Archive...", 0, 0, "chesscom");
  const allArchives = (await get(CHESSCOM + "/player/" + encodeURIComponent(username) + "/games/archives"))
    .archives || [];

  // Inkrementell: nur ab dem Monat der letzten gespeicherten Partie laden.
  let archives = allArchives;
  const lastPlayed = db.lastPlayedAt("chesscom");
  if (lastPlayed) {
    const ref = new Date(lastPlayed * 1000);
    const minYear = ref.getUTCFullYear();
    const minMonth = ref.getUTCMonth() + 1;
    const filtered = allArchives.filter((url) => {
      const m = /\/(\d{4})\/(\d{2})$/.exec(String(url));
      if (!m) return true;
      const year = Number(m[1]);
      const month = Number(m[2]);
      return year > minYear || (year === minYear && month >= minMonth);
    });
    if (filtered.length) archives = filtered;
  }

  setStatus("running", "Chess.com: " + archives.length + " Monats-Archive" +
    (archives.length < allArchives.length
      ? " (" + (allArchives.length - archives.length) + " ältere übersprungen)"
      : " gefunden"),
    0, archives.length, "chesscom");

  let stored = 0;
  for (let i = 0; i < archives.length; i++) {
    if (i > 0) await sleep(delay);
    let data;
    try {
      data = await get(archives[i]);
    } catch (err) {
      setStatus("running", `Archiv ${i + 1}/${archives.length}: ${err.message}`,
        i + 1, archives.length, "chesscom");
      continue;
    }
    const batch = [];
    for (const g of data.games || []) {
      if (!g.pgn) continue;
      const headers = parseHeaders(g.pgn);
      const game = gameFromHeaders(headers, "chesscom", username, {
        tc: g.time_control,
        endTime: g.end_time,
        gameId: g.uuid,
        timeClass: g.time_class,
      });
      if (game.color === null) continue;
      game.pgn = g.pgn;
      batch.push(game);
      stored += 1;
    }
    db.upsertGames(batch);
    await db.flush();
    setStatus("running", `Chess.com: Archiv ${i + 1}/${archives.length}`,
      i + 1, archives.length, "chesscom");
    if (progressCb) progressCb(stored, archives.length);
  }

  try {
    const stats = await get(CHESSCOM + "/player/" + encodeURIComponent(username) + "/stats");
    const rating = stats && stats.chess_rapid && stats.chess_rapid.last
      ? stats.chess_rapid.last.rating
      : "";
    db.setSetting("current_chesscom_rapid", rating === undefined || rating === null ? "" : String(rating));
  } catch (_) {
    /* Statistik ist optional */
  }
  setStatus("done", "Chess.com: " + stored + " Partien gespeichert",
    stored, archives.length, "chesscom");
  return stored;
}

/** Namen je Plattform: leerer eigener Name faellt auf den gemeinsamen zurueck. */
/**
 * PGN-Datei einlesen: jede Partie wird mit den vorhandenen Kopfzeilen
 * uebernommen, die Farbe aus dem eigenen Namen abgeleitet.
 * Liefert { total, stored, skipped }.
 */
export async function importPgnText(text, names) {
  const known = new Set(
    [names.base, names.lichess, names.chesscom].filter(Boolean).map((n) => n.toLowerCase())
  );
  if (!known.size) throw new Error("Bitte zuerst einen Nutzernamen eintragen.");

  const batch = [];
  let total = 0;
  for (const chunk of splitPgnStream(text)) {
    total += 1;
    const headers = parseHeaders(chunk);
    const white = String(headers.White || "").trim().toLowerCase();
    const black = String(headers.Black || "").trim().toLowerCase();
    const source = known.has(white) || known.has(black) ? "lichess" : "chesscom";
    const name = known.has(white) ? headers.White : headers.Black;
    if (!name) continue;
    const game = gameFromHeaders(headers, source, name, {});
    if (!game || game.color === null) continue;
    game.pgn = chunk;
    game.id = source + ":" + (headers.Site && /[A-Za-z0-9]{6,}/.test(headers.Site)
      ? headers.Site.split("/").filter(Boolean).pop()
      : "pgn-" + batch.length + "-" + (game.played_at || 0));
    batch.push(game);
  }
  if (!batch.length) return { total, stored: 0, skipped: total };
  db.upsertGames(batch);
  await db.flush();
  return { total, stored: batch.length, skipped: total - batch.length };
}

export function namesFor(settings) {
  const base = String(settings.username || "").trim();
  const lichess = String(settings.username_lichess || "").trim() || base;
  const chesscom = String(settings.username_chesscom || "").trim() || base;
  return { base, lichess, chesscom };
}

/** Alle aktivierten Quellen laden. Wird im Hintergrund (Promise) ausgefuehrt. */
export async function fetchAll() {
  const settings = db.getAllSettings();
  const names = namesFor(settings);
  if (!names.lichess && !names.chesscom) {
    setError("Bitte zuerst unter Einstellungen deinen Lichess- bzw. Chess.com-Namen eintragen.");
    return 0;
  }
  running = true;
  let total = 0;
  try {
    if (isTrue(settings.lichess_enabled)) {
      if (names.lichess) {
        total += await fetchLichess(names.lichess);
      } else {
        setStatus("running", "Kein Lichess-Name hinterlegt - Lichess wird uebersprungen");
      }
    }
    if (isTrue(settings.chesscom_enabled)) {
      if (names.chesscom) {
        total += await fetchChesscom(names.chesscom);
      } else {
        setStatus("running", "Kein Chess.com-Name hinterlegt - Chess.com wird uebersprungen");
      }
    }
    await db.flush();
    setStatus("done", "Fertig: " + total + " neue Partien gespeichert");
  } catch (err) {
    setError("Download fehlgeschlagen: " + err.message);
  } finally {
    running = false;
  }
  return total;
}
