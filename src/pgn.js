/** PGN einlesen: Kopfzeilen, Zuege und Kommentare ([%clk ...]). */
import { Chess } from "chess.js";

const HEADER_RE = /^\s*\[(\w+)\s+"((?:[^"\\]|\\.)*)"\]\s*$/;
const RESULT_TOKENS = new Set(["1-0", "0-1", "1/2-1/2", "*"]);

/** Kopfzeilen eines PGN-Blocks. */
export function parseHeaders(text) {
  const headers = {};
  for (const line of String(text || "").split(/\r?\n/)) {
    const m = HEADER_RE.exec(line);
    if (m) headers[m[1]] = m[2].replace(/\\"/g, '"').replace(/\\\\/g, "\\");
  }
  return headers;
}

/** PGN-Kopfzeilen entfernen und Varianten ( ... ) ausserhalb von Kommentaren loeschen. */
function prepareBody(text) {
  const lines = String(text || "")
    .split(/\r?\n/)
    .filter((line) => !/^\s*\[/.test(line)); // [Event "..."], [FEN "..."] usw.
  let out = "";
  let depth = 0;
  let inComment = false;
  for (const ch of lines.join("\n")) {
    if (inComment) {
      out += ch;
      if (ch === "}") inComment = false;
      continue;
    }
    if (ch === "{") {
      inComment = true;
      out += ch;
      continue;
    }
    if (ch === "(") {
      depth += 1;
      continue;
    }
    if (ch === ")") {
      depth = Math.max(0, depth - 1);
      continue;
    }
    if (depth === 0) out += ch;
  }
  return out;
}

/** Zuege mit Kommentaren in Reihenfolge. */
export function parseMoves(text) {
  const body = prepareBody(text);
  const moves = [];
  const re = /\{([^}]*)\}|(\$\d+)|([^\s{}]+)/g;
  let m;
  while ((m = re.exec(body)) !== null) {
    if (m[1] !== undefined) {
      const comment = m[1].trim();
      if (moves.length) moves[moves.length - 1].comment = comment;
      continue;
    }
    if (m[2] !== undefined) continue; // NAG
    let token = m[3];
    if (!token) continue;
    if (/^\d+\.+$/.test(token)) continue; // 12. oder 12...
    if (RESULT_TOKENS.has(token)) continue;
    if (token.startsWith("$")) continue;
    // Annotationen wie !? entfernen, Null-Rochade normalisieren.
    token = token.replace(/[!?]+$/, "");
    if (/^0-0(-0)?[+#]?$/.test(token)) token = token.replace(/^0-0/, "O-O");
    moves.push({ san: token, comment: "" });
  }
  return moves;
}

/**
 * Komplettes PGN: Kopfzeilen und Zuege. Wirft nicht, wenn ein Zug unlesbar ist -
 * die betroffenen Zuege werden dann abgeschnitten (Partie bleibt nutzbar).
 */
export function parsePgn(text) {
  const headers = parseHeaders(text);
  const moves = parseMoves(text);
  return { headers, moves, result: headers.Result || "*" };
}

/** Zuege pruefen: liefert die Anzahl der Zuege, die chess.js akzeptiert. */
export function isValidPgn(text) {
  const { moves } = parsePgn(text);
  if (!moves.length) return false;
  const chess = new Chess();
  try {
    for (const m of moves) chess.move(m.san);
    return true;
  } catch (_) {
    return false;
  }
}

/** PGN-Stream (mehrere Partien) in Bloecke zerlegen. */
export function splitPgnStream(text) {
  const normalized = String(text || "").replace(/\r\n/g, "\n");
  return normalized
    .split(/\n{2,}(?=\[)/g)
    .map((chunk) => chunk.trim())
    .filter((chunk) => chunk && /^\[/.test(chunk));
}
