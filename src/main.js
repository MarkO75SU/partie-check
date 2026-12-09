/* Partie-Check – Einstiegspunkt: Tabs verdrahten, Module registrieren, starten. */
import * as db from "./db.js";
import { activateTab, goTo, onTab, resolveHash } from "./ui/tabs.js";
import { $, api, esc } from "./ui/base.js";
import { loadDashboard, renderOnboarding } from "./ui/dashboard.js";
import { loadVergleich, loadElo } from "./ui/compare.js";
import { loadTraining, loadMissedMates, loadEngine, pollEngineStatus } from "./ui/training.js";
import { loadGames } from "./ui/games.js";
import { loadSettings, loadLocalInfo } from "./ui/settings.js";
// Seiteneffekt-Modul: registriert die Export-Knoepfe.
import "./ui/export.js";

/* ---------- Tabs ---------- */
document.querySelectorAll(".tab").forEach((b) => {
  b.addEventListener("click", () => activateTab(b.dataset.tab));
});

onTab("dashboard", loadDashboard);
onTab("elo", loadElo);
onTab("vergleich", loadVergleich);
onTab("partien", () => loadGames(true));
onTab("training", () => { loadTraining(false); loadMissedMates(); pollEngineStatus(); });
onTab("settings", () => { loadSettings(); loadLocalInfo(); });
onTab("engine", loadEngine);

$("#banner-local").addEventListener("click", () => activateTab("settings"));

/* ---------- Kleinere Verdrahtungen ---------- */
$("#onboarding-steps").addEventListener("click", (event) => {
  const btn = event.target.closest("button[data-goto]");
  if (btn) goTo("settings", btn.dataset.goto);
});

$("#export-status").addEventListener("click", (event) => {
  if (event.target.closest("#export-go-token")) goTo("settings", "#h-lichess");
});

$("#training-go-token").addEventListener("click", (event) => {
  event.preventDefault();
  goTo("settings", "#h-lichess");
});

$("#elo-source").addEventListener("change", loadElo);
$("#elo-online").addEventListener("change", loadElo);
$("#cmp-source").addEventListener("change", loadVergleich);
$("#cmp-days").addEventListener("change", loadVergleich);

/* ---------- Start ---------- */
async function init() {
  await db.initDb();
  db.installAutoFlush();
  try {
    await db.requestPersistence();
  } catch (_) { /* optional */ }

  window.addEventListener("hashchange", () => {
    const target = resolveHash();
    if (!target) return;
    const panel = document.getElementById("tab-" + target.name);
    if (target.scrollTo && panel && panel.classList.contains("active")) {
      const el = document.getElementById(target.scrollTo);
      if (el) el.scrollIntoView({ behavior: "smooth", block: "start" });
      return;
    }
    activateTab(target.name, target.scrollTo);
  });

  const start = resolveHash();
  if (start) {
    activateTab(start.name, start.scrollTo);
  } else {
    loadDashboard();
  }

  // Nachspielen im Hintergrund vorbereiten, damit der Training-Tab spaeter
  // sofort da ist. Nur wenn Partien vorhanden sind.
  if (db.countGames() > 0) {
    setTimeout(() => {
      api("/api/training/warm", { method: "POST" }).catch(() => {});
    }, 1500);
  }
}

init().catch((err) => {
  console.error(err);
  const msg = err && err.message ? err.message : String(err);
  document.body.insertAdjacentHTML("afterbegin",
    '<div class="notice"><span class="x-red">✕</span> Start fehlgeschlagen: ' +
    esc(msg) + " – bei Speicherproblemen hilft: andere Tabs schliessen, " +
    "Seite neu laden, im Zweifel Privatmodus beenden.</div>");
});

export { renderOnboarding };
