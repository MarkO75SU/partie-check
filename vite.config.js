import { resolve } from "node:path";

import { defineConfig } from "vite";

/**
 * Reine statische App: Vite buendelt JS/CSS, `public/` (Stockfish-WASM)
 * landet unveraendert in `dist/`. Kein Server, keine API-Routen - die
 * frueheren `/api/...`-Aufrufe beantwortet `src/api.js` im Browser.
 *
 * Zwei Seiten: die App selbst (index.html) und die Erklaerwebseite
 * (erklaerung.html), die ohne JavaScript auskommt.
 */
export default defineConfig({
  build: {
    outDir: "dist",
    target: "es2022",
    sourcemap: false,
    // Grosse WASM-Dateien nicht inline packen.
    assetsInlineLimit: 4096,
    chunkSizeWarningLimit: 1200,
    rollupOptions: {
      input: {
        app: resolve(process.cwd(), "index.html"),
        erklaerung: resolve(process.cwd(), "erklaerung.html"),
      },
    },
  },
  server: {
    port: 5173,
    open: false,
  },
  preview: {
    port: 4173,
  },
});
