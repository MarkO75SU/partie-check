/**
 * Chess.com-Partien mit Auffaelligkeiten als Lichess-Studien exportieren.
 * Portierung von legacy/python/services/lichess_export.py - ohne Dateisystem, die PGNs
 * entstehen im Speicher und werden als Blob zum Download angeboten.
 *
 * Lichess-Limits: 64 Kapitel je Studie (63 Partien + leeres Startkapitel),
 * Import per API braucht den Scope ``study:write``, max. 30 Studien/Tag.
 */
import * as db from "./db.js";
import { replayCached, weakOpenings } from "./detectors.js";
import { parseHeaders, parseMoves, splitPgnStream } from "./pgn.js";

export const API = "https://lichess.org";
export const STUDY_MAX_CHAPTERS = 64;
export const CHAPTERS_PER_STUDY = STUDY_MAX_CHAPTERS - 1;
export const NAME_PREFIX = "Chess.com-Training – ";

export const CATEGORIES = [
  ["mate", "Mattsetzen"],
  ["missed", "Matt verpasst"],
  ["squandered", "Gewinnstellung verspielt"],
  ["time", "Zeitverlust"],
  ["opening", "Eröffnungsschwäche"],
];

/** Partien mit Auffaelligkeiten sammeln: Liste von {game, tags}. */
export function collect(games, username, evals = db.loadAllEvals()) {
  const weak = new Set(weakOpenings(games).map((w) => w.name));
  const out = [];

  for (const g of games) {
    if (g.source !== "chesscom") continue;
    const ev = replayCached(g);
    if (!ev) continue;

    const tags = {};

    const failed = Object.values(ev.mate_scenarios)
      .filter((sc) => sc.status !== "umgewandelt")
      .map((sc) => sc.combo);
    if (failed.length) {
      tags.mate = "Mattsetzen " + [...new Set(failed)].sort().join("/");
    }

    let missed = 0;
    let squandered = 0;
    for (const fen of ev.user_fens || []) {
      const e = evals.get(fen);
      if (!e) continue;
      if (e.mate_ply && e.mate_ply > 0) missed += 1;
      else if (e.score_cp && e.score_cp >= 300 && !ev.user_win) squandered += 1;
    }
    if (missed) tags.missed = "Matt verpasst (" + missed + ")";
    if (squandered) tags.squandered = "Gewinnstellung verspielt (" + squandered + ")";

    if (ev.lost_on_time) {
      tags.time = ev.lost_on_time_ahead
        ? "Zeitverlust trotz Materialvorteil"
        : "Zeitverlust";
    }

    const opening = g.opening || g.eco;
    if (opening && weak.has(opening)) tags.opening = "Eroeffnung: " + opening;

    if (Object.keys(tags).length) out.push({ game: g, tags });
  }
  return out;
}

function studyName(title, index, total) {
  let name = NAME_PREFIX + title;
  if (total > 1) name += ` (${index + 1}/${total})`;
  return name.slice(0, 100);
}

/**
 * Lichess benennt Studien-Kapitel nach dem Event-Tag. Ohne Anpassung steht dort
 * bei allen Chess.com-Partien "Live Chess" - deshalb hier "Weiss - Schwarz".
 */
export function pgnWithPlayers(game) {
  const raw = String(game.pgn || "").trim();
  if (!raw) return "";
  const header = (name) => {
    const m = new RegExp('^\\[' + name + '\\s+"([^"]*)"\\]', "m").exec(raw);
    return m ? m[1].trim() : "";
  };
  const white = header("White");
  const black = header("Black");
  const date = header("Date");
  if (!white && !black) return raw;
  const pair = [white || "?", black || "?"].join(" – ");
  const label = (date ? pair + " · " + date : pair).slice(0, 100);
  if (/^\[Event\s+"[^"]*"\]/m.test(raw)) {
    return raw.replace(/^\[Event\s+"[^"]*"\]/m, '[Event "' + label + '"]');
  }
  return '[Event "' + label + '"]\n' + raw;
}

/** Stabiler Fingerabdruck einer Studien-Sammlung (sortierte Partie-IDs). */
export function studyFingerprint(ids) {
  const text = ids.slice().sort().join("|");
  let hash = 5381;
  for (let i = 0; i < text.length; i++) {
    hash = ((hash * 33) ^ text.charCodeAt(i)) >>> 0;
  }
  return hash.toString(36) + "-" + ids.length.toString(36);
}

let blobUrls = [];

function revokeBlobs() {
  for (const url of blobUrls) {
    try {
      URL.revokeObjectURL(url);
    } catch (_) {
      /* egal */
    }
  }
  blobUrls = [];
}

/**
 * PGN-Batches je Befund bauen. Liefert die Vorschau-Struktur, die auch die
 * Oberflaeche erwartet, samt Download-URLs (Blob) fuer jede Studie.
 */
export function build(games, username) {
  const entries = collect(games, username);
  revokeBlobs();

  const categories = [];
  const uniqueGames = new Set(entries.map((e) => e.game.id));

  for (const [key, title] of CATEGORIES) {
    const items = entries.filter((e) => key in e.tags);
    if (!items.length) continue;
    items.sort((a, b) => (a.game.played_at || 0) - (b.game.played_at || 0));
    const chunks = [];
    for (let i = 0; i < items.length; i += CHAPTERS_PER_STUDY) {
      chunks.push(items.slice(i, i + CHAPTERS_PER_STUDY));
    }
    const studies = [];
    for (let idx = 0; idx < chunks.length; idx++) {
      const chunk = chunks[idx];
      const slug = chunks.length === 1 ? key : `${key}-${idx + 1}`;
      const pgn = chunk.map((e) => pgnWithPlayers(e.game)).join("\n\n") + "\n";
      const blob = new Blob([pgn], { type: "application/x-chess-pgn" });
      const url = URL.createObjectURL(blob);
      blobUrls.push(url);
      studies.push({
        slug,
        name: studyName(title, idx, chunks.length),
        games: chunk.length,
        fingerprint: studyFingerprint(chunk.map((e) => e.game.id)),
        bytes: new Blob([pgn]).size,
        download: url,
        pgn,
      });
    }
    categories.push({ key, title, games: items.length, studies });
  }

  return {
    games: uniqueGames.size,
    categories,
    studies: categories.reduce((sum, c) => sum + c.studies.length, 0),
    chapters_per_study: CHAPTERS_PER_STUDY,
  };
}

async function apiPost(path, fields, token) {
  const res = await fetch(API + path, {
    method: "POST",
    headers: {
      Authorization: "Bearer " + token,
      "Content-Type": "application/x-www-form-urlencoded",
      Accept: "application/json",
    },
    body: new URLSearchParams(fields).toString(),
  });
  const body = await res.text();
  if (!res.ok) {
    throw new Error("HTTP " + res.status + ": " + (body.slice(0, 300) || res.statusText));
  }
  return body.trim() ? JSON.parse(body) : {};
}

/** Neuen Lichess-Token pruefen: Nutzer + Scopes (POST /api/token/test). */
export async function testToken(token) {
  const res = await fetch(`${API}/api/token/test`, {
    method: "POST",
    headers: { "Content-Type": "text/plain" },
    body: String(token || "").trim(),
  });
  if (!res.ok) throw new Error("HTTP " + res.status + " beim Pruefen des Tokens");
  const data = await res.json();
  const info = data[String(token || "").trim()];
  if (!info) {
    return { ok: false, error: "Der Token ist ungueltig oder wurde widerrufen." };
  }
  const scopes = String(info.scopes || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  return {
    ok: true,
    user_id: info.userId || "",
    scopes,
    study_write: scopes.includes("study:write"),
  };
}

/** Neue Lichess-Studie anlegen (OAuth-Scope study:write). */
export async function createStudy(token, name, visibility = "unlisted") {
  const data = await apiPost("/api/study", {
    name: name.slice(0, 100),
    visibility,
    computer: "everyone",
    explorer: "everyone",
    cloneable: "everyone",
    shareable: "everyone",
    chat: "everyone",
  }, token);
  return data.id;
}

/** PGN in eine bestehende Studie importieren (Kapitel pro Partie). */
export async function importPgn(token, studyId, pgn) {
  return apiPost(`/api/study/${studyId}/import-pgn`, { pgn }, token);
}

/** Kapitel einer Studie als [{id, name, empty}]. */
export async function studyChapters(token, studyId) {
  const res = await fetch(`${API}/api/study/${studyId}.pgn`, {
    headers: {
      Authorization: "Bearer " + token,
      Accept: "application/x-chess-pgn",
    },
  });
  if (!res.ok) throw new Error("HTTP " + res.status + " beim Lesen der Studie");
  const text = await res.text();

  const out = [];
  for (const chunk of splitPgnStream(text)) {
    const headers = parseHeaders(chunk);
    const url = headers.ChapterURL || "";
    const chapterId = url ? url.replace(/\/+$/, "").split("/").pop() : "";
    out.push({
      id: chapterId,
      name: headers.ChapterName || "",
      empty: parseMoves(chunk).length === 0,
    });
  }
  return out;
}

export async function deleteChapter(token, studyId, chapterId) {
  const res = await fetch(`${API}/api/study/${studyId}/${chapterId}`, {
    method: "DELETE",
    headers: { Authorization: "Bearer " + token },
  });
  return res.status;
}

/** Leere Kapitel (das leere Startkapitel) einer Studie entfernen. */
export async function pruneEmptyChapters(token, studyId) {
  const chapters = await studyChapters(token, studyId);
  if (chapters.length <= 1) return 0;
  let removed = 0;
  for (const ch of chapters) {
    if (ch.empty && ch.id) {
      try {
        await deleteChapter(token, studyId, ch.id);
        removed += 1;
      } catch (_) {
        /* Kapitel evtl. schon weg */
      }
      await new Promise((resolve) => setTimeout(resolve, 300));
    }
  }
  return removed;
}

/** Alle gebauten Batches als Studien anlegen - ohne Doppelungen. */
export async function importAll(data, token, visibility, progressCb, opts = {}) {
  const existingNames = opts.existingNames || new Set();
  const registry = opts.registry || new Map();
  const results = [];
  for (const cat of data.categories) {
    for (const st of cat.studies) {
      if (!st.pgn) {
        results.push({ name: st.name, ok: false, error: "PGN fehlt - bitte neu erzeugen." });
        continue;
      }
      const known = st.fingerprint ? registry.get(st.fingerprint) : null;
      if (known && known.url) {
        const entry = { name: st.name, games: st.games, ok: true, skipped: true,
          reason: "bereits angelegt", study_id: known.id, url: known.url };
        results.push(entry);
        if (progressCb) progressCb(entry);
        continue;
      }
      if (existingNames.has(st.name)) {
        const entry = { name: st.name, games: st.games, ok: true, skipped: true,
          reason: "Studie mit diesem Namen existiert bereits auf Lichess" };
        results.push(entry);
        if (progressCb) progressCb(entry);
        continue;
      }
      const entry = { name: st.name, games: st.games, ok: false,
        fingerprint: st.fingerprint || "" };
      try {
        const studyId = await createStudy(token, st.name, visibility);
        entry.study_id = studyId;
        entry.url = `${API}/study/${studyId}`;
        await importPgn(token, studyId, st.pgn);
        entry.removed_empty = await pruneEmptyChapters(token, studyId);
        entry.ok = true;
      } catch (err) {
        entry.error = err.message || String(err);
      }
      results.push(entry);
      if (progressCb) progressCb(entry);
      await new Promise((resolve) => setTimeout(resolve, 400));
    }
  }
  return results;
}

/** Konto-ID zum Token (fuer die Studienliste des eigenen Kontos). */
export async function accountId(token) {
  const res = await fetch(`${API}/api/account`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!res.ok) throw new Error("HTTP " + res.status + " beim Kontoabruf");
  const data = await res.json();
  return String(data.id || data.username || "");
}

/** Namen der vorhandenen Studien eines Kontos (NDJSON von Lichess). */
export async function listStudyNames(token, username) {
  const res = await fetch(`${API}/api/study/by/${encodeURIComponent(username)}`, {
    headers: { Authorization: `Bearer ${token}`, Accept: "application/x-ndjson" },
  });
  if (!res.ok) throw new Error("HTTP " + res.status + " beim Abruf der Studien");
  const text = await res.text();
  const names = new Set();
  for (const line of text.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const item = JSON.parse(trimmed);
      if (item && item.name) names.add(String(item.name));
    } catch (_) {
      /* unlesbare Zeile ignorieren */
    }
  }
  return names;
}
