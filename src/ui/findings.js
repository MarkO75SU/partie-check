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
      ex = '<div class="examples">' + shown.map((e, i) =>
        '<div class="ex-board"><div class="board-' + container.id + "-" + f.kind + "-" + i + '"></div>' +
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
  });
  if (!short) {
    list.forEach((f) => {
      (f.examples || []).slice(0, 6).forEach((e, i) => {
        const sel = ".board-" + container.id + "-" + f.kind + "-" + i;
        const el = document.querySelector(sel);
        if (el) {
          try { Chessground(el, { fen: e.fen, viewOnly: true, coordinates: false }); } catch (_) { /* egal */ }
        }
      });
    });
  }
}


export { renderFindings };
