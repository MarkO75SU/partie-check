/**
 * Stockfish als Web-Worker (WASM) - Ersatz fuer legacy/python/services/engine.py.
 *
 * Die Engine liegt als statische Datei unter /engine/stockfish.js (+ .wasm)
 * und laeuft im Browser. Analysierte Stellungen landen im lokalen Cache
 * (Tabelle ``analysis``), damit Training ohne erneute Suche funktioniert.
 */
import * as db from "./db.js";
import { replayCached } from "./detectors.js";
import { filterGames } from "./elo.js";

export const QUICK_STEP = 4;
export const QUICK_CAP = 400;
export const DEEP_STEP = 2;
export const DEEP_CAP = 1200;
const IDLE_RELEASE_MS = 120000;
const SEARCH_GRACE_MS = 200;

const WORKER_URL = "/engine/stockfish.js";

/* ------------------------------------------------------- Eigene Engine */

/** Bytes als Base64 (chunkweise, damit grosse WASM-Dateien nicht den Stack sprengen). */
export function bytesToBase64(bytes) {
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const chunk = 0x8000;
  let binary = "";
  for (let i = 0; i < view.length; i += chunk) {
    binary += String.fromCharCode.apply(null, view.subarray(i, i + chunk));
  }
  return btoa(binary);
}

/**
 * Ersetzt den WASM-Dateinamen im Engine-Skript durch eine data:-URL.
 *
 * Hintergrund: Stockfish laedt seine WASM-Datei relativ zum eigenen
 * Skript-Pfad. Ein aus Dateien geladener Build laeuft aber aus einem
 * Blob-Worker, dessen Pfad ins Leere zeigt. Der Emscripten-Loader erkennt
 * data:-URLs und ueberspringt dann jede Pfadbildung - deshalb dieser Weg.
 *
 * Builds, die die WASM-Datei bereits eingebettet haben (single-file),
 * brauchen keine Ersetzung; dann meldet die Funktion `hits: 0`.
 */
export function patchWasmPath(source, wasmDataUrl) {
  let hits = 0;
  const patched = source.replace(/(["'])([\w.\-/]+\.wasm)\1/g, (match, quote) => {
    hits += 1;
    return quote + wasmDataUrl + quote;
  });
  return { source: patched, hits };
}

/** Aus Dateien geladene Engine als Blob-Worker-URL vorbereiten. */
export async function buildCustomWorkerUrl(stored, kind = "pair") {
  if (!stored || !stored.js) {
    throw new Error("Eigene Engine: die JS-Datei fehlt im Browser-Speicher.");
  }
  let text = new TextDecoder().decode(stored.js);
  if (kind !== "single") {
    if (!stored.wasm) {
      throw new Error("Eigene Engine: die WASM-Datei fehlt. Bitte beide Dateien laden " +
        "oder den Einzeldatei-Modus waehlen.");
    }
    const dataUrl = "data:application/octet-stream;base64," + bytesToBase64(stored.wasm);
    text = patchWasmPath(text, dataUrl).source;
  }
  const blob = new Blob([text], { type: "text/javascript" });
  return URL.createObjectURL(blob);
}

class EngineService {
  constructor() {
    this.worker = null;
    this.queue = [];
    this.running = false;
    this.stopped = false;
    this.status = { state: "idle", done: 0, total: 0, message: "" };
    this.startedAt = 0;
    this.idleTimer = null;
    this.ready = null;
    this.activeSearch = null;
    this.uciName = "";
    this.workerUrl = null;
    this.blobUrls = [];
    this.source = "builtin";
    this.customName = "";
    this.mode = null;
  }

  /* ----------------------------------------------------------- Worker */

  /** Worker-Adresse bestimmen: mitgelieferte Datei oder gespeicherte Engine. */
  async _resolveWorker() {
    if (this.worker || this.workerUrl) return;
    const settings = db.getAllSettings();
    this.source = settings.engine_source === "custom" ? "custom" : "builtin";
    this.customName = settings.engine_custom_name || "";
    if (this.source === "builtin") {
      this.workerUrl = WORKER_URL;
      return;
    }
    const stored = await db.loadCustomEngine();
    this.workerUrl = await buildCustomWorkerUrl(stored, settings.engine_custom_kind || "pair");
    this.blobUrls.push(this.workerUrl);
  }

  _ensureWorker() {
    if (this.worker) {
      clearTimeout(this.idleTimer);
      return this.worker;
    }
    const worker = new Worker(this.workerUrl || WORKER_URL);
    this.worker = worker;
    this.uciName = "";

    worker.onmessage = (event) => {
      const line = String(event.data || "");
      this._handleLine(line);
    };
    worker.onerror = (event) => {
      const message = event && event.message ? event.message : "Engine-Worker fehlgeschlagen";
      this.status = { state: "error", done: 0, total: 0, message };
      this._failActive(new Error(message));
    };
    return worker;
  }

  _send(cmd) {
    const worker = this._ensureWorker();
    worker.postMessage(cmd);
  }

  _handleLine(line) {
    if (!line) return;
    if (line.startsWith("id name ") && !this.uciName) {
      this.uciName = line.slice(8).trim();
    }
    if (line === "uciok" && this._uciOk) {
      this._uciOk();
      this._uciOk = null;
    }
    const search = this.activeSearch;
    if (!search) return;

    if (line.startsWith("info ") && line.includes(" score ")) {
      const depthM = /\bdepth (\d+)/.exec(line);
      const cpM = /\bscore cp (-?\d+)/.exec(line);
      const mateM = /\bscore mate (-?\d+)/.exec(line);
      const pvM = /\bpv (\S+)/.exec(line);
      search.info = {
        depth: depthM ? Number(depthM[1]) : search.info.depth,
        cp: cpM ? Number(cpM[1]) : null,
        mate: mateM ? Number(mateM[1]) : null,
        best: pvM ? pvM[1] : search.info.best,
      };
    } else if (line.startsWith("bestmove")) {
      const mv = line.split(/\s+/)[1];
      const info = search.info;
      if (mv && mv !== "(none)") info.best = mv;
      search.resolve(info);
      this.activeSearch = null;
    }
  }

  _failActive(err) {
    if (this.activeSearch) {
      this.activeSearch.reject(err);
      this.activeSearch = null;
    }
  }

  _options() {
    const s = db.getAllSettings();
    return {
      depth: Math.max(1, Number(s.engine_depth) || 12),
      seconds: Math.max(0, Number(s.engine_seconds) || 0),
      hash: Math.max(16, Number(s.engine_hash) || 256),
      threads: Math.max(1, Number(s.engine_threads) || 4),
    };
  }

  _uciReady(timeoutMs = 30000) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this._uciOk = null;
        reject(new Error("Engine antwortet nicht (Zeitlimit)."));
      }, timeoutMs);
      this._uciOk = () => {
        clearTimeout(timer);
        resolve(this.uciName);
      };
      this._send("uci");
    });
  }

  async _prepare() {
    await this._resolveWorker();
    const worker = this._ensureWorker();
    if (!this._prepared) {
      const opts = this._options();
      try {
        worker.postMessage("setoption name Hash value " + opts.hash);
        worker.postMessage("setoption name Threads value " + opts.threads);
      } catch (_) {
        /* Einzel-Thread-Build ignoriert Threads */
      }
      await this._uciReady();
      this._prepared = true;
    }
    return worker;
  }

  /** Eine Stellung analysieren; liefert {cp, mate, best, depth}. */
  async _search(fen) {
    await this._prepare();
    const opts = this._options();
    return new Promise((resolve, reject) => {
      this.activeSearch = {
        info: { depth: 0, cp: null, mate: null, best: null },
        resolve,
        reject,
      };
      this._send("position fen " + fen);
      if (opts.seconds > 0) {
        this._send("go movetime " + Math.round(opts.seconds * 1000));
      } else {
        this._send("go depth " + opts.depth);
      }
    });
  }

  /* --------------------------------------------------------- Steuerung */

  isAvailable() {
    return typeof Worker !== "undefined";
  }

  getStatus() {
    return {
      ...this.status,
      eta_s: this._eta(),
      mode: this.mode || null,
      engine: this.uciName || (this.source === "custom"
        ? (this.customName || "Eigene Engine")
        : "Stockfish (WASM)"),
      source: this.source,
      custom_name: this.customName,
    };
  }

  _eta() {
    if (this.status.state !== "running") return null;
    const done = this.status.done || 0;
    const total = this.status.total || 0;
    if (done <= 0 || total <= done) return null;
    const elapsed = (Date.now() - this.startedAt) / 1000;
    if (elapsed <= 0) return null;
    return Math.round((total - done) * elapsed / done);
  }

  async test() {
    try {
      await this._prepare();
      const fallback = this.source === "custom"
        ? (this.customName || "Eigene Engine")
        : "Stockfish (WASM)";
      const name = this.uciName || fallback;
      return { ok: true, name, source: this.source };
    } catch (err) {
      return { ok: false, error: err.message || String(err), source: this.source };
    }
  }

  /** Noch nicht analysierte Stellungen einreihen; liefert Anzahl. */
  analyze(fens, mode = null) {
    this.mode = mode;
    const uniq = [...new Set(fens)];
    const pending = uniq.filter((fen) => !db.hasEval(fen));
    if (!pending.length) {
      this.status = { state: "done", done: 0, total: 0,
        message: "Alle Stellungen bereits analysiert" };
      return 0;
    }
    this.stopped = false;
    this.queue.push(...pending);
    if (this.status.state !== "running") {
      this.status = { state: "running", done: 0, total: 0, message: "Analysiere..." };
      this.startedAt = Date.now();
    }
    this.status.total = (this.status.done || 0) + this.queue.length + (this.running ? 1 : 0);
    this.status.message = "Analysiere...";
    if (!this.running) this._runLoop();
    return pending.length;
  }

  async _runLoop() {
    this.running = true;
    try {
      while (this.queue.length && !this.stopped) {
        const fen = this.queue.shift();
        try {
          const info = await this._search(fen);
          const mate = info.mate !== null && info.mate !== undefined ? info.mate : null;
          const cp = mate === null ? info.cp : null;
          if (cp !== null || mate !== null) {
            db.setEval(fen, cp, mate, info.best || null, info.depth || 0);
          }
        } catch (err) {
          if (this.worker === null) throw err;
          /* einzelne Stellung ueberspringen */
        }
        this.status.done = (this.status.done || 0) + 1;
        if (this.queue.length === 0 && !this.stopped) {
          this.status.state = "done";
          this.status.total = this.status.done;
          this.status.message = "Analyse abgeschlossen";
        }
      }
    } catch (err) {
      this.status = { state: "error", done: this.status.done || 0,
        total: this.status.total || 0, message: err.message || String(err) };
      this.queue = [];
    } finally {
      this.running = false;
      if (this.stopped && this.status.state === "running") {
        this.status.state = "done";
      }
      await db.flush();
      this._scheduleIdleRelease();
    }
  }

  stop() {
    const dropped = this.queue.length;
    this.queue = [];
    this.stopped = true;
    if (this.activeSearch) {
      try {
        this._send("stop");
      } catch (_) {
        /* egal */
      }
    }
    this.status = {
      state: "done",
      done: this.status.done || 0,
      total: this.status.done || 0,
      message: "Analyse abgebrochen",
    };
    return dropped;
  }

  _scheduleIdleRelease() {
    clearTimeout(this.idleTimer);
    if (this.status.state === "running") return;
    this.idleTimer = setTimeout(() => {
      this.terminate();
    }, IDLE_RELEASE_MS);
  }

  terminate() {
    clearTimeout(this.idleTimer);
    if (this.worker) {
      try {
        this.worker.terminate();
      } catch (_) {
        /* egal */
      }
    }
    this.worker = null;
    this._prepared = false;
    this.activeSearch = null;
    this.uciName = "";
    for (const url of this.blobUrls) {
      try {
        URL.revokeObjectURL(url);
      } catch (_) {
        /* egal */
      }
    }
    this.blobUrls = [];
    this.workerUrl = null;
  }

  /** Nach Aenderungen an der Engine-Auswahl: alten Worker und Blob-URLs verwerfen. */
  invalidate() {
    this.terminate();
    this._uciOk = null;
  }
}

export const engine = new EngineService();

/** Kritische Stellungen (User am Zug) fuer die Engine-Analyse sammeln. */
export function collectFens(games, username, mode = "quick") {
  const quick = mode !== "deep";
  const step = quick ? QUICK_STEP : DEEP_STEP;
  const cap = quick ? QUICK_CAP : DEEP_CAP;
  const fens = [];
  for (const g of games) {
    const ev = replayCached(g);
    if (!ev) continue;
    if (quick && !(ev.blunders.length || ev.lost_on_time ||
      Object.keys(ev.mate_scenarios).length || !ev.user_win)) {
      continue;
    }
    const list = ev.user_fens || [];
    for (let i = 0; i < list.length; i += step) {
      fens.push(list[i]);
      if (fens.length >= cap) return fens;
    }
  }
  return fens;
}

export { filterGames };
