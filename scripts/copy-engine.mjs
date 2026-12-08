/**
 * Kopiert die Stockfish-WASM-Dateien nach public/engine/.
 *
 * Verwendet wird der "lite-single"-Build: ~7 MB, laeuft ohne
 * Cross-Origin-Isolation (kein SharedArrayBuffer) in jedem modernen Browser.
 * Dadurch kann die App als reine statische Seite auf Vercel liegen.
 */
import { copyFileSync, existsSync, mkdirSync, readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "..");
const source = join(root, "node_modules", "stockfish", "src");
const target = join(root, "public", "engine");

if (!existsSync(source)) {
  console.warn("[copy-engine] stockfish nicht installiert - Engine-Dateien fehlen.");
  process.exit(0);
}

const files = readdirSync(source);
const js = files.find((f) => /^stockfish-[\d.]+-lite-single-[0-9a-f]+\.js$/.test(f));
if (!js) {
  console.warn("[copy-engine] Kein lite-single-Build gefunden - Engine bleibt deaktiviert.");
  process.exit(0);
}
const wasm = js.replace(/\.js$/, ".wasm");
if (!files.includes(wasm)) {
  console.warn("[copy-engine] wasm-Datei zu " + js + " fehlt.");
  process.exit(0);
}

mkdirSync(target, { recursive: true });
// Feste Namen: das Engine-Skript leitet den wasm-Namen aus dem eigenen ab.
copyFileSync(join(source, js), join(target, "stockfish.js"));
copyFileSync(join(source, wasm), join(target, "stockfish.wasm"));

// Lizenz mitliefern (GPLv3 verlangt die Weitergabe des Lizenztextes).
const copying = join(root, "node_modules", "stockfish", "Copying.txt");
if (existsSync(copying)) copyFileSync(copying, join(target, "Copying.txt"));

console.log("[copy-engine] " + js + " -> public/engine/stockfish.js (+ wasm)");
