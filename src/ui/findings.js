import { Chessground } from "../vendor/chessground.esm.js";
import { $, esc, partieLink, cardLinks } from "./base.js";
function renderFindings(container, findings, short) {
  if (!findings || !findings.length) {
    if (!short) container.innerHTML = '<p class="muted">Keine Befunde.</p>';
    else container.innerHTML = '<p class="muted">Noch keine Befunde.</p>';
    return;
  }
  const list = short ? findings.slice(0, 3) : findings;
  container.innerHTML = "";
  list.forEach((f) => {
    const el = document.createElement("div");
    el.className = "finding";
    let ex = "";
    if (!short && f.examples && f.examples.length) {
      const shown = f.examples.slice(0, 6);
      ex = '<div class="examples">' + shown.map((e) =>
        '<div class="ex-board"><div class="board-slot"></div>' +
        '<div class="cap"><span class="cap-text">' + esc(e.detail || "") + "</span>" +
        '<span class="cap-links">' + cardLinks(e.link) + "</span></div></div>"
      ).join("") + '</div>' +
        (f.count > shown.length
          ? '<p class="muted small">' + shown.length + " von " + f.count +
            " Fällen als Beispiel gezeigt.</p>"
          : "");
    }
    el.innerHTML =
      '<h3>' + esc(f.title) + ' <span class="count">(' + f.count + ')</span></h3>' +
      '<p>' + esc(f.text) + '</p>' +
      '<div class="links">' + (f.links || []).map((l) => '<a href="' + esc(l.url) + '" target="_blank" rel="noopener">' + esc(l.label) + '</a>').join("") + '</div>' +
      ex;
    container.appendChild(el);

    // Bretter direkt am Karten-Element aufbauen: mehrere Befunde koennen denselben
    // `kind` haben (z. B. alle Mattsetzen-Varianten), dann kollidieren ID-Selektoren.
    if (!short && f.examples && f.examples.length) {
      el.querySelectorAll(".ex-board").forEach((board, i) => {
        const example = f.examples[i];
        const slot = board.querySelector(".board-slot");
        if (!example || !example.fen || !slot) return;
        try {
          Chessground(slot, {
            fen: example.fen,
            orientation: example.color === "black" ? "black" : "white",
            viewOnly: true,
            coordinates: false,
          });
        } catch (_) { /* ungueltige FEN: Karte bleibt ohne Brett */ }
      });
    }
  });
}


export { renderFindings };
