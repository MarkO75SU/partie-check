import { $, api, de, esc, fmtBytes, partieLink } from "./base.js";
/* ---------- Partien ---------- */
const gamesState = { offset: 0, limit: 100, total: 0, items: [] };

function gamesParams(extra = {}) {
  return {
    source: $("#g-source").value,
    days: $("#g-days").value,
    color: $("#g-color").value,
    result: $("#g-result").value,
    q: $("#g-q").value.trim(),
    flagged: $("#g-flagged").checked ? "true" : "false",
    limit: String(gamesState.limit),
    offset: String(gamesState.offset),
    ...extra,
  };
}

async function loadGames(reset) {
  if (reset) {
    gamesState.offset = 0;
    gamesState.items = [];
  }
  $("#g-status").textContent = "Lade Partien …";
  const query = new URLSearchParams(gamesParams());
  let poll = null;
  try {
    poll = setInterval(async () => {
      try {
        const s = await api("/api/training/status");
        if (s.state === "running" && s.total) {
          $("#g-status").textContent = "Partien werden nachgespielt: " + s.done + " / " + s.total + " …";
        }
      } catch (_) { /* optional */ }
    }, 400);
    const data = await api("/api/games?" + query.toString());
    clearInterval(poll);
    gamesState.total = data.total;
    gamesState.items = reset ? data.items : gamesState.items.concat(data.items);
    gamesState.offset = gamesState.items.length;
    renderGames();
    $("#g-status").textContent = gamesState.total + " Partien" +
      (gamesState.total > gamesState.items.length
        ? " · " + gamesState.items.length + " angezeigt" : "");
    $("#g-more").hidden = gamesState.items.length >= gamesState.total;
  } catch (e) {
    clearInterval(poll);
    console.error(e);
    $("#g-status").textContent = "Fehler: " + e;
  }
}

/** Notfall: Eroeffnungsname aus dem ECOUrl-Kopf des gespeicherten PGN. */
function openingFromPgn(pgn) {
  const m = /\[ECOUrl\s+"[^"]*\/([^/"]+)"\]/.exec(String(pgn || ""));
  if (!m) return "";
  return decodeURIComponent(m[1]).replace(/-+/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
}

function resultLabel(g) {
  if (g.result === "1/2-1/2") return '<span class="res-draw">Remis</span>';
  const win = (g.result === "1-0" && g.color === "white") ||
    (g.result === "0-1" && g.color === "black");
  return win ? '<span class="res-win">Sieg</span>' : '<span class="res-loss">Niederlage</span>';
}

function flagHtml(f) {
  const parts = [];
  if (!f) return '<span class="muted">–</span>';
  if (f.blunders) parts.push('<span class="flag red">' + f.blunders + ' Figuren</span>');
  if (f.missed) parts.push('<span class="flag">' + f.missed + ' Matt verpasst</span>');
  if (f.squandered) parts.push('<span class="flag blue">' + f.squandered + ' Gewinn verspielt</span>');
  if (f.mate_failed) parts.push('<span class="flag">' + f.mate_failed + '× Mattsetzen offen</span>');
  if (f.lost_on_time) parts.push('<span class="flag">Zeitverlust</span>');
  return parts.join(" ") || '<span class="muted">–</span>';
}

function renderGames() {
  const tbody = $("#g-table tbody");
  if (!gamesState.items.length) {
    tbody.innerHTML = '<tr><td colspan="8" class="muted">Keine Partien für diese Filter.</td></tr>';
    return;
  }
  tbody.innerHTML = gamesState.items.map((g) => {
    const date = g.played_at
      ? new Date(g.played_at * 1000).toLocaleDateString("de-DE", { day: "2-digit", month: "2-digit", year: "numeric" })
      : "–";
    const source = g.source === "lichess" ? "Lichess" : "Chess.com";
    const openingName = String(g.opening || "").trim();
    const openingLabel = [g.eco, openingName].filter(Boolean).join(" · ") || "–";
    const opening = openingName
      ? '<a href="https://lichess.org/opening/' +
        encodeURIComponent(openingName.replace(/\s+/g, "_")) +
        '" target="_blank" rel="noopener" title="Eröffnung auf Lichess">' +
        esc(openingLabel) + "</a>"
      : esc(openingLabel);
    const color = g.color === "white" ? "weiß" : "schwarz";
    const elo = g.user_elo !== null && g.user_elo !== undefined ? g.user_elo : "–";
    const oppElo = g.opp_elo !== null && g.opp_elo !== undefined ? g.opp_elo : "–";
    return "<tr>" +
      '<td class="c-date">' + date + "</td>" +
      '<td class="c-source">' + source + "</td>" +
      '<td class="c-opp"><span class="opp">' + esc(g.opp || "?") + '</span><div class="subline">' +
        oppElo + " gegen " + elo + " · " + esc(g.time_control || "?") +
        '<span class="m-only"> · ' + source + " · " + color + " · " + date + "</span></div></td>" +
      '<td class="c-color">' + color + "</td>" +
      '<td class="c-result">' + resultLabel(g) + "</td>" +
      '<td class="c-opening subline">' + opening + "</td>" +
      '<td class="c-flags">' + flagHtml(g.flags) + "</td>" +
      '<td class="c-link">' + partieLink(g.link) + "</td>" +
      "</tr>";
  }).join("");
}

$("#g-apply").addEventListener("click", () => loadGames(true));
$("#g-more").addEventListener("click", () => loadGames(false));
$("#g-q").addEventListener("keydown", (e) => {
  if (e.key === "Enter") loadGames(true);
});
$("#g-pgn").addEventListener("click", async () => {
  const filters = gamesParams();
  delete filters.limit;
  delete filters.offset;
  const st = $("#g-status");
  st.textContent = "Baue PGN …";
  try {
    const r = await api("/api/games/pgn", { method: "POST", body: { filters } });
    if (!r.count) {
      st.textContent = "Keine Partien in der Auswahl.";
      return;
    }
    const a = document.createElement("a");
    a.href = r.download;
    a.download = "partie-check-auswahl.pgn";
    document.body.appendChild(a);
    a.click();
    a.remove();
    st.textContent = r.count + " Partien exportiert (" +
      Math.max(1, Math.round(r.bytes / 1024)) + " KB).";
  } catch (e) {
    st.textContent = "Fehler: " + e;
  }
});


export { loadGames };
