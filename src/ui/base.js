import { handle as localApi } from "../api.js";
/* Gemeinsame Helfer: DOM, Zahlen, API-Zugriff, Partie-Links. */
const $ = (sel) => document.querySelector(sel);
const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => (
  { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]
));

async function api(path, opts = {}) {
  return localApi(path, opts);
}


const de = (v) => (v === null || v === undefined ? "–" : String(v).replace(".", ","));

function partieLink(url, label = "Partie", compact = false) {
  if (!url) return "";
  const target = String(url);
  if (target.includes("chess.com/game/")) {
    // In schmalen Karten nur ein Ziel pro Zeile: die Quelle.
    const text = compact ? label : label + " (Chess.com)";
    return '<a href="' + esc(target) + '" target="_blank" rel="noopener" ' +
      'title="Partie auf Chess.com öffnen">' + text + "</a>" +
      (compact ? "" : " · " +
        '<a href="#" class="lichess-open" data-url="' + esc(target) + '" ' +
        'title="Auf Lichess analysieren (PGN aus der lokalen Datenbank)">Lichess (PGN)</a>');
  }
  return '<a href="' + esc(target) + '" target="_blank" rel="noopener">' + label + "</a>";
}

/**
 * Links fuer eine Trainingskarte: "Analysieren" oeffnet die Partie auf Lichess
 * (PGN, mit Spielernamen), "Partie" die Quelle. Eine reine FEN-URL zeigt bei
 * Lichess keine Namen - deshalb bewusst die ganze Partie.
 */
function cardLinks(url) {
  if (!url) return "";
  const target = String(url);
  if (target.includes("chess.com/game/")) {
    return '<a href="#" class="lichess-open" data-url="' + esc(target) + '" ' +
      'title="Partie auf Lichess oeffnen (PGN, mit Spielernamen)">Analysieren</a>' +
      '<a href="' + esc(target) + '" target="_blank" rel="noopener" ' +
      'title="Partie auf Chess.com oeffnen">Partie</a>';
  }
  return '<a href="' + esc(target) + '" target="_blank" rel="noopener">Analysieren</a>';
}

document.addEventListener("click", async (event) => {
  const link = event.target.closest("a.lichess-open");
  if (!link) return;
  event.preventDefault();
  const label = link.textContent;
  link.textContent = "Lade PGN …";
  try {
    const r = await api("/api/games/lichess", { method: "POST", body: { url: link.dataset.url } });
    if (!r.ok) {
      link.textContent = label;
      alert(r.error || "Partie konnte nicht geladen werden.");
      return;
    }
    if (r.url_ok) {
      window.open(r.url, "_blank", "noopener");
      link.textContent = label;
    } else {
      await navigator.clipboard.writeText(r.pgn);
      window.open("https://lichess.org/import", "_blank", "noopener");
      link.textContent = "PGN kopiert – einfügen";
    }
  } catch (err) {
    console.error(err);
    link.textContent = label;
  }
});


function fmtDur(sec) {
  if (sec == null) return "";
  if (sec < 90) return "ca. " + Math.max(5, Math.round(sec / 5) * 5) + " s";
  const min = Math.round(sec / 60);
  if (min < 60) return "ca. " + min + " Min";
  return "ca. " + Math.floor(min / 60) + " h " + (min % 60) + " Min";
}

function fmtBytes(n) {
  if (!n) return "0 B";
  if (n < 1024) return n + " B";
  if (n < 1024 * 1024) return (n / 1024).toFixed(1) + " KB";
  return (n / (1024 * 1024)).toFixed(1) + " MB";
}

export { $, esc, api, de, partieLink, cardLinks, fmtDur, fmtBytes };
