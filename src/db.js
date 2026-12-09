/**
 * SQLite im Browser (sql.js/WASM) mit Persistenz in IndexedDB.
 *
 * Die Datenbank liegt als Datei-Blob im Origin-Speicher des Browsers. Es gibt
 * keinen Server, der Partien speichert: Loeschen der Websitedaten loescht auch
 * die Partien. Deshalb bietet die Oberflaeche Backup (Export) und Import an.
 */
import initSqlJs from "sql.js";
import wasmUrl from "sql.js/dist/sql-wasm.wasm?url";

import { BOOL_KEYS, DEFAULTS, normalizeSetting } from "./settings.js";

const IDB_NAME = "fide-rechner";
const IDB_VERSION = 3;
const IDB_STORE = "sqlite";
const IDB_ENGINE = "engine";
const IDB_DERIVED = "derived";
const IDB_KEY = "fide.db";
const SAVE_DELAY = 400;

let SQL = null;
let db = null;
let saveTimer = null;
let saveChain = Promise.resolve();
let pending = false;
let lastSavedAt = 0;
let lastSize = 0;
let schemaReady = false;
let busy = false;
const listeners = new Set();

/* ---------------------------------------------------------------- IndexedDB */

function idbOpen() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(IDB_NAME, IDB_VERSION);
    req.onupgradeneeded = () => {
      const conn = req.result;
      if (!conn.objectStoreNames.contains(IDB_STORE)) {
        conn.createObjectStore(IDB_STORE);
      }
      // Eigene Engine-Dateien liegen getrennt von der SQLite-Datei: sie sind
      // gross und gehoeren nicht ins Backup der Partien.
      if (!conn.objectStoreNames.contains(IDB_ENGINE)) {
        conn.createObjectStore(IDB_ENGINE);
      }
      // Abgeleitete Auswertungen: ersparen das erneute Nachspielen nach einem Reload.
      if (!conn.objectStoreNames.contains(IDB_DERIVED)) {
        conn.createObjectStore(IDB_DERIVED);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
    // Tritt auf, wenn ein anderer Tab die Datenbank noch offen haelt und ein
    // Versionswechsel ansteht. Ohne Behandlung wartet der Browser endlos.
    req.onblocked = () => reject(new Error(
      "Der Browser-Speicher ist von einem anderen Tab blockiert. Bitte andere " +
      "Partie-Check-Tabs schliessen und die Seite neu laden."));
  });
}

async function idbGet(key, store = IDB_STORE) {
  const conn = await idbOpen();
  return new Promise((resolve, reject) => {
    const tx = conn.transaction(store, "readonly");
    const req = tx.objectStore(store).get(key);
    req.onsuccess = () => resolve(req.result || null);
    req.onerror = () => reject(req.error);
  });
}

async function idbSet(key, value, store = IDB_STORE) {
  const conn = await idbOpen();
  return new Promise((resolve, reject) => {
    const tx = conn.transaction(store, "readwrite");
    tx.objectStore(store).put(value, key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

async function idbDelete(key, store = IDB_STORE) {
  const conn = await idbOpen();
  return new Promise((resolve, reject) => {
    const tx = conn.transaction(store, "readwrite");
    tx.objectStore(store).delete(key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

/* -------------------------------------------------------------------- Schema */

const SCHEMA = `
CREATE TABLE IF NOT EXISTS games (
    id TEXT PRIMARY KEY,
    source TEXT NOT NULL,
    played_at INTEGER,
    white TEXT,
    black TEXT,
    white_elo INTEGER,
    black_elo INTEGER,
    result TEXT,
    color TEXT,
    user_elo INTEGER,
    opp_elo INTEGER,
    time_control TEXT,
    time_class TEXT,
    termination TEXT,
    eco TEXT,
    opening TEXT,
    pgn TEXT
);
CREATE INDEX IF NOT EXISTS idx_games_played ON games(played_at);
CREATE INDEX IF NOT EXISTS idx_games_source ON games(source);
CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY,
    value TEXT
);
CREATE TABLE IF NOT EXISTS analysis (
    fen TEXT PRIMARY KEY,
    score_cp INTEGER,
    mate_ply INTEGER,
    best_uci TEXT,
    depth INTEGER
);
`;

function ensureSchema() {
  db.exec(SCHEMA);
  // Alte, falsch gespeicherte Booleans ("True"/"False") normalisieren.
  for (const key of BOOL_KEYS) {
    db.run(
      "UPDATE settings SET value = lower(value) WHERE key=? AND lower(value) IN ('true','false')",
      [key],
    );
  }
  // Migration: frueherer Chess.com-Offset +250 hatte die falsche Richtung.
  const mig = db.exec("SELECT 1 FROM settings WHERE key='migration_chesscom_offset_v2'");
  if (!mig.length) {
    const row = db.exec("SELECT value FROM settings WHERE key='chesscom_offset'");
    const value = row.length ? String(row[0].values[0][0]).trim() : "";
    if (["250", "+250", "250.0"].includes(value)) {
      db.run("UPDATE settings SET value='-150' WHERE key='chesscom_offset'");
    }
    db.run("INSERT OR REPLACE INTO settings(key,value) VALUES('migration_chesscom_offset_v2','1')");
  }
  // Migration: Zeitklasse fuer bestehende Datenbanken nachruesten.
  const cols = db.exec("PRAGMA table_info(games)");
  const names = cols.length ? cols[0].values.map((v) => v[1]) : [];
  if (!names.includes("time_class")) {
    db.run("ALTER TABLE games ADD COLUMN time_class TEXT");
  }
  // Migration: Eroeffnungsnamen aus dem ECOUrl-Kopf nachziehen (Chess.com).
  const openMig = db.exec("SELECT 1 FROM settings WHERE key='migration_opening_v1'");
  if (!openMig.length) {
    const rows = db.exec(
      "SELECT id, pgn FROM games WHERE (opening IS NULL OR opening='') AND pgn LIKE '%ECOUrl%'"
    );
    if (rows.length) {
      const stmt = db.prepare("UPDATE games SET opening=? WHERE id=?");
      try {
        for (const [id, pgn] of rows[0].values) {
          const m = /\[ECOUrl\s+"[^"]*\/([^/"]+)"\]/.exec(String(pgn || ""));
          if (!m) continue;
          const name = decodeURIComponent(m[1])
            .replace(/-+/g, " ")
            .replace(/\b\w/g, (c) => c.toUpperCase())
            .replace(/\s*\d+\.\S*.*$/, "")
            .replace(/\s{2,}/g, " ")
            .trim();
          stmt.run([name, id]);
        }
      } finally {
        stmt.free();
      }
    }
    db.run("INSERT OR REPLACE INTO settings(key,value) VALUES('migration_opening_v1','1')");
  }
  schemaReady = true;
}

/* -------------------------------------------------------------- Speichern */

function emit(event) {
  for (const fn of listeners) {
    try {
      fn(event);
    } catch (_) {
      /* Zuhörer darf den Speichervorgang nicht stoppen */
    }
  }
}

export function onDbChange(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

function scheduleSave() {
  pending = true;
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    flush().catch((err) => console.error("Speichern fehlgeschlagen", err));
  }, SAVE_DELAY);
}

export function markDirty() {
  if (!db) return;
  scheduleSave();
}

export function flush() {
  saveChain = saveChain.then(async () => {
    if (!pending || !db) return;
    pending = false;
    const bytes = db.export();
    lastSize = bytes.byteLength;
    await idbSet(IDB_KEY, bytes);
    lastSavedAt = Date.now();
    emit({ type: "saved", bytes: lastSize, at: lastSavedAt });
  });
  return saveChain;
}

/** Beim Verlassen der Seite noch versuchen zu sichern (best effort). */
export function installAutoFlush() {
  const kick = () => {
    if (!pending) return;
    flush().catch(() => {
      /* Browser schliesst evtl. vorher - Backup bleibt die sichere Variante */
    });
  };
  window.addEventListener("pagehide", kick);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") kick();
  });
}

/* ---------------------------------------------------------------- Start */

export async function initDb() {
  if (db) return;
  SQL = await initSqlJs({ locateFile: () => wasmUrl });
  const stored = await idbGet(IDB_KEY);
  if (stored) {
    try {
      db = new SQL.Database(new Uint8Array(stored));
    } catch (err) {
      console.error("Gespeicherte Datenbank unlesbar - lege neue an.", err);
      db = new SQL.Database();
    }
  } else {
    db = new SQL.Database();
  }
  ensureSchema();
  // Einmalig sichern, damit die Datei sicher im IndexedDB liegt.
  markDirty();
}

/* -------------------------------------------------------------- Zugriff */

function rows(sql, params = []) {
  if (!db) throw new Error("Datenbank nicht geoeffnet.");
  const stmt = db.prepare(sql);
  try {
    stmt.bind(params);
    const out = [];
    while (stmt.step()) out.push(stmt.getAsObject());
    return out;
  } finally {
    stmt.free();
  }
}

function run(sql, params = []) {
  if (!db) throw new Error("Datenbank nicht geoeffnet.");
  db.run(sql, params);
  markDirty();
}

function firstValue(sql, params = []) {
  const r = rows(sql, params);
  return r.length ? r[0] : null;
}

/* --------------------------------------------------------- Einstellungen */

export function getRawSetting(key) {
  const row = firstValue("SELECT value FROM settings WHERE key=?", [key]);
  return row ? row.value : null;
}

export function getSetting(key, fallback = null) {
  const value = getRawSetting(key);
  if (value === null) return key in DEFAULTS ? DEFAULTS[key] : fallback;
  return normalizeSetting(key, value);
}

export function setSetting(key, value) {
  run(
    "INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
    [key, normalizeSetting(key, value)],
  );
}

export function getAllSettings() {
  const stored = {};
  for (const row of rows("SELECT key, value FROM settings")) stored[row.key] = row.value;
  const merged = { ...DEFAULTS, ...stored };
  for (const key of BOOL_KEYS) {
    if (key in merged) merged[key] = normalizeSetting(key, merged[key]);
  }
  return merged;
}

/* --------------------------------------------------------------- Partien */

const INSERT_GAME = `INSERT OR REPLACE INTO games
  (id, source, played_at, white, black, white_elo, black_elo, result,
   color, user_elo, opp_elo, time_control, time_class, termination, eco, opening, pgn)
  VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`;

function gameTuple(g) {
  return [
    g.id, g.source, g.played_at ?? null, g.white ?? null, g.black ?? null,
    g.white_elo ?? null, g.black_elo ?? null, g.result ?? null, g.color ?? null,
    g.user_elo ?? null, g.opp_elo ?? null, g.time_control ?? null,
    g.time_class ?? null, g.termination ?? null, g.eco ?? null, g.opening ?? null, g.pgn ?? null,
  ];
}

export function upsertGames(games) {
  if (!games || !games.length) return 0;
  if (!db) throw new Error("Datenbank nicht geoeffnet.");
  db.run("BEGIN");
  try {
    const stmt = db.prepare(INSERT_GAME);
    try {
      for (const g of games) stmt.run(gameTuple(g));
    } finally {
      stmt.free();
    }
    db.run("COMMIT");
  } catch (err) {
    db.run("ROLLBACK");
    throw err;
  }
  markDirty();
  return games.length;
}

export function countGames(source = null) {
  const row = source
    ? firstValue("SELECT COUNT(*) AS c FROM games WHERE source=?", [source])
    : firstValue("SELECT COUNT(*) AS c FROM games");
  return row ? row.c : 0;
}

export function getGames(source = null) {
  const list = source
    ? rows("SELECT * FROM games WHERE source=? ORDER BY played_at, id", [source])
    : rows("SELECT * FROM games ORDER BY played_at, id");
  return list;
}

export function lastPlayedAt(source = null) {
  const row = source
    ? firstValue("SELECT MAX(played_at) AS m FROM games WHERE source=?", [source])
    : firstValue("SELECT MAX(played_at) AS m FROM games");
  return row ? row.m : null;
}

export function deleteGames() {
  run("DELETE FROM games");
}

/* ----------------------------------------------------------- Engine-Cache */

export function hasEval(fen) {
  return firstValue("SELECT 1 AS x FROM analysis WHERE fen=?", [fen]) !== null;
}

export function setEval(fen, scoreCp, matePly, bestUci, depth) {
  run(
    "INSERT OR REPLACE INTO analysis(fen, score_cp, mate_ply, best_uci, depth) VALUES (?,?,?,?,?)",
    [fen, scoreCp ?? null, matePly ?? null, bestUci ?? null, depth ?? null],
  );
}

export function evalCount() {
  const row = firstValue("SELECT COUNT(*) AS c FROM analysis");
  return row ? row.c : 0;
}

export function loadAllEvals() {
  const map = new Map();
  for (const r of rows("SELECT fen, mate_ply, score_cp, best_uci FROM analysis")) {
    map.set(r.fen, { mate_ply: r.mate_ply, score_cp: r.score_cp, best_uci: r.best_uci });
  }
  return map;
}

export function clearEvals() {
  run("DELETE FROM analysis");
}

/* ------------------------------------------- Abgeleitete Auswertungen */

export async function saveDerived(obj) {
  await idbSet("analysis", obj, IDB_DERIVED);
}

export async function loadDerived() {
  return idbGet("analysis", IDB_DERIVED);
}

export async function clearDerived() {
  await idbDelete("analysis", IDB_DERIVED);
}

/* -------------------------------------------------- Eigene Engine-Dateien */

const ENGINE_JS = "engine.js";
const ENGINE_WASM = "engine.wasm";
const ENGINE_META = "engine.meta";

/**
 * Eigene Engine ablegen. Die Dateien liegen in IndexedDB, nicht in der
 * SQLite-Datei - so bleiben Backup-Groesse und Speichervorgaenge der Partien
 * unberuehrt.
 */
export async function saveCustomEngine({ js, wasm = null, name = "", kind = "pair" }) {
  if (!js || !js.byteLength) throw new Error("Die Engine-JS-Datei ist leer.");
  await idbSet(ENGINE_JS, new Uint8Array(js), IDB_ENGINE);
  if (wasm && wasm.byteLength) {
    await idbSet(ENGINE_WASM, new Uint8Array(wasm), IDB_ENGINE);
  } else {
    await idbDelete(ENGINE_WASM, IDB_ENGINE);
  }
  const meta = {
    name: name || "Eigene Engine",
    kind,
    js_size: js.byteLength,
    wasm_size: wasm && wasm.byteLength ? wasm.byteLength : 0,
    saved_at: Date.now(),
  };
  await idbSet(ENGINE_META, meta, IDB_ENGINE);
  return meta;
}

export async function loadCustomEngine() {
  const [js, wasm, meta] = await Promise.all([
    idbGet(ENGINE_JS, IDB_ENGINE),
    idbGet(ENGINE_WASM, IDB_ENGINE),
    idbGet(ENGINE_META, IDB_ENGINE),
  ]);
  return { js: js || null, wasm: wasm || null, meta: meta || null };
}

export async function customEngineInfo() {
  return idbGet(ENGINE_META, IDB_ENGINE);
}

export async function deleteCustomEngine() {
  await idbDelete(ENGINE_JS, IDB_ENGINE);
  await idbDelete(ENGINE_WASM, IDB_ENGINE);
  await idbDelete(ENGINE_META, IDB_ENGINE);
}

/* ----------------------------------------------------- Import / Backup */

export function exportBytes({ includeToken = true } = {}) {
  if (!db) throw new Error("Datenbank nicht geoeffnet.");
  if (includeToken) return db.export();
  // Kopie ohne Lichess-Token: die Originaldatei bleibt unberuehrt.
  const copy = new SQL.Database(db.export());
  try {
    copy.run("UPDATE settings SET value='' WHERE key='lichess_token'");
    return copy.export();
  } finally {
    copy.close();
  }
}

export async function importBytes(bytes) {
  if (!SQL) SQL = await initSqlJs({ locateFile: () => wasmUrl });
  let next;
  try {
    next = new SQL.Database(new Uint8Array(bytes));
  } catch (err) {
    throw new Error("Die Datei ist keine lesbare SQLite-Datenbank.");
  }
  const tables = next.exec("SELECT name FROM sqlite_master WHERE type='table'");
  const names = tables.length ? tables[0].values.map((v) => v[0]) : [];
  if (!names.includes("games") || !names.includes("settings")) {
    next.close();
    throw new Error("Das ist keine FIDE-Rechner-Datenbank (Tabellen games/settings fehlen).");
  }
  if (db) db.close();
  db = next;
  ensureSchema();
  pending = true;
  await flush();
  return dbInfo();
}

export async function resetDatabase() {
  if (db) db.close();
  db = new SQL.Database();
  ensureSchema();
  pending = true;
  await flush();
  emit({ type: "reset" });
}

export function dbInfo() {
  let size = lastSize;
  if (db) size = db.export().byteLength;
  return {
    bytes: size,
    games: countGames(),
    evals: evalCount(),
    saved_at: lastSavedAt,
  };
}

/** Ist der Speicher als "dauerhaft" markiert (Schutz vor automatischer Loeschung)? */
export async function isPersisted() {
  if (!navigator.storage || !navigator.storage.persisted) return false;
  try {
    return await navigator.storage.persisted();
  } catch (_) {
    return false;
  }
}

export async function requestPersistence() {
  if (!navigator.storage || !navigator.storage.persist) return false;
  try {
    if (await navigator.storage.persisted()) return true;
    return await navigator.storage.persist();
  } catch (_) {
    return false;
  }
}

export async function storageEstimate() {
  if (!navigator.storage || !navigator.storage.estimate) return null;
  try {
    const e = await navigator.storage.estimate();
    return { usage: e.usage || 0, quota: e.quota || 0 };
  } catch (_) {
    return null;
  }
}

/** Nur fuer den Import-Waehler: Datei einlesen. */
export function readFileBytes(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(new Uint8Array(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsArrayBuffer(file);
  });
}
