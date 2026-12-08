import { defineConfig } from "vite";

/**
 * Reine statische App: Vite buendelt JS/CSS, `public/` (Stockfish-WASM)
 * landet unveraendert in `dist/`. Kein Server, keine API-Routen - die
 * frueheren `/api/...`-Aufrufe beantwortet `src/api.js` im Browser.
 */
export default defineConfig({
  build: {
    outDir: "dist",
    target: "es2022",
    sourcemap: false,
    // Grosse WASM-Dateien nicht inline packen.
    assetsInlineLimit: 4096,
    chunkSizeWarningLimit: 1200,
  },
  server: {
    port: 5173,
    open: false,
  },
  preview: {
    port: 4173,
  },
});
