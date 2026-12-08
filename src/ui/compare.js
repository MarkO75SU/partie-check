import { $, api, de, esc } from "./base.js";
/* ---------- Elo Chart ---------- */
let chart = null;
async function loadElo() {
  const source = $("#elo-source").value;
  const showOnline = $("#elo-online").checked;
  const data = await api("/api/elo");
  let result;
  if (source === "combined") {
    result = data.combined;
    if (!result) {
      $("#elo-note").textContent = "Kombination ist in den Einstellungen deaktiviert.";
      return;
    }
  } else {
    result = data.per_source[source];
  }
  if (!result || !result.points.length) {
    $("#elo-note").textContent = "Keine Partien für diese Quelle vorhanden.";
    return;
  }
  const datasets = [{
    label: "Simuliertes FIDE-Elo",
    data: result.points.map((p) => ({ x: p.t * 1000, y: p.rating })),
    borderColor: "#39c98a",
    backgroundColor: "rgba(57,201,138,.08)",
    pointRadius: 0,
    borderWidth: 1.8,
    fill: true,
    tension: 0.15,
  }];
  if (showOnline) {
    datasets.push({
      label: "Online-Rating (Roh)",
      data: result.points.map((p) => ({ x: p.t * 1000, y: p.online })),
      borderColor: "#4f8cff",
      pointRadius: 0,
      borderWidth: 1,
      tension: 0.15,
    });
  }
  if (chart) chart.destroy();
  chart = new Chart($("#elo-chart"), {
    type: "line",
    data: { datasets },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      interaction: { mode: "nearest", intersect: false },
      scales: {
        x: {
          type: "linear",
          ticks: { color: "#8b93a1", callback: (v) => new Date(v).toLocaleDateString("de-DE", { month: "short", year: "2-digit" }) },
          grid: { color: "rgba(255,255,255,.05)" },
        },
        y: {
          ticks: { color: "#8b93a1" },
          grid: { color: "rgba(255,255,255,.05)" },
        },
      },
      plugins: { legend: { labels: { color: "#e6e8ec" } } },
    },
  });
  const settings = await api("/api/settings");
  $("#elo-note").textContent = "Start: " + result.start + " · Aktuell: " + result.final +
    " · " + result.games + " Partien. Simulation nach FIDE-K-Formel (K=40 für die ersten " +
    settings.k40_games + " Partien, danach K=20). Keine offizielle Wertung.";
}

/* ---------- Plattform-Vergleich ---------- */
let cmpChart = null;

async function loadVergleich() {
  const source = $("#cmp-source").value;
  const days = parseInt($("#cmp-days").value, 10);
  const data = await api("/api/vergleich?days=" + (isNaN(days) ? 90 : days));
  const r = data.by_source[source];
  const name = source === "lichess" ? "Lichess" : "Chess.com";
  if (!r || !r.count) {
    $("#cmp-cards").innerHTML = "";
    $("#cmp-note").textContent = "Keine Partien für " + name + " vorhanden.";
    $("#cmp-table tbody").innerHTML = "";
    if (cmpChart) { cmpChart.destroy(); cmpChart = null; }
    return;
  }
  const f = r.form;
  if (!f) {
    $("#cmp-cards").innerHTML = "";
    $("#cmp-note").textContent = "Keine Partien im gewählten Zeitfenster – Zeitfenster vergrößern.";
    $("#cmp-table tbody").innerHTML = "";
    $("#cmp-table-wrap").style.display = "none";
    if (cmpChart) { cmpChart.destroy(); cmpChart = null; }
    return;
  }
  $("#cmp-table-wrap").style.display = r.hint_narrow_pairing ? "none" : "";
  const winLabel = r.window.days ? "letzte " + r.window.days + " Tage" : "gesamter Zeitraum";
  const card = (label, value, note) =>
    '<div class="card"><div class="card-label">' + label + '</div>' +
    '<div class="card-value">' + value + '</div><div class="card-note">' + note + '</div></div>';
  $("#cmp-cards").innerHTML =
    card("Rating", de(r.current_rating), "Start " + de(r.start_rating) + " · " + r.count + " Partien") +
    card("Punktequote", de(r.score_pct) + " %", "alle " + r.count + " Partien") +
    card("Form (" + winLabel + ")", de(f.score_pct) + " %", f.n + " Partien · " + f.wins + " S · " + f.draws + " R · " + f.losses + " N") +
    card("Trend", (f.trend == null ? "–" : (f.trend > 0 ? "+" : "") + de(f.trend) + " Pp"),
      "Δ gegen Erwartung: 1. Hälfte " + de(f.first_half_delta) +
      " · 2. Hälfte " + de(f.second_half_delta));

  const datasets = [{
    label: name + "-Rating",
    data: r.history.map((h) => ({ x: h.t * 1000, y: h.r })),
    borderColor: "#4f8cff",
    pointRadius: 0,
    borderWidth: 1.2,
    tension: 0.1,
  }, {
    label: "gleitender Schnitt (50)",
    data: r.history.map((h) => ({ x: h.t * 1000, y: h.ma })),
    borderColor: "#39c98a",
    pointRadius: 0,
    borderWidth: 2,
    tension: 0.2,
  }];
  if (cmpChart) cmpChart.destroy();
  cmpChart = new Chart($("#cmp-chart"), {
    type: "line",
    data: { datasets },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      interaction: { mode: "nearest", intersect: false },
      scales: {
        x: {
          type: "linear",
          ticks: { color: "#8b93a1", callback: (v) => new Date(v).toLocaleDateString("de-DE", { month: "short", year: "2-digit" }) },
          grid: { color: "rgba(255,255,255,.05)" },
        },
        y: { ticks: { color: "#8b93a1" }, grid: { color: "rgba(255,255,255,.05)" } },
      },
      plugins: { legend: { labels: { color: "#e6e8ec" } } },
    },
  });

  const sp = r.split;
  const grp = (label, s) => label + ": <b>" +
    (s.games ? de(s.score_pct) + " %" : "–") + "</b> (" + s.games +
    (s.games ? ", erwartet " + de(s.expected_pct) + " %" : "") + ")";
  $("#cmp-note").innerHTML =
    "Zeitfenster " + winLabel + " · " + r.window.n + " Partien · Ø Gegner " +
    de(f.avg_opp) + " · Ø eigen " + de(f.avg_own) + ".<br>" +
    grp("Gegen Stärkere (>50)", sp.stronger) + " · " +
    grp("gleich stark (±50)", sp.even) + " · " +
    grp("gegen Schwächere (>50)", sp.weaker) +
    (r.dropped
      ? '<br><span class="muted">' + r.dropped + " Partien ohne rekonstruierbare " +
        "Vorwertung (erste Partie bzw. Lücke in der Serie) sind ausgelassen.</span>"
      : "") +
    (r.near_pct >= 90
      ? '<br><span class="muted">Hinweis: ' + de(r.near_pct) +
        ' % der Gegner liegen höchstens 50 Punkte entfernt – die Aufteilung ist dadurch wenig aussagekräftig.</span>'
      : "");

  $("#cmp-table tbody").innerHTML = r.buckets.map((b) => {
    const d = b.delta_pct;
    const cls = d == null ? "" : d >= 0 ? "pos" : "neg";
    return "<tr" + (b.games ? "" : ' class="empty-row"') + "><td>" + esc(b.label) + "</td>" +
      '<td class="num">' + b.games + "</td>" +
      '<td class="num">' + b.wins + " / " + b.draws + " / " + b.losses + "</td>" +
      '<td class="num">' + (b.score_pct == null ? "–" : de(b.score_pct) + " %") + "</td>" +
      '<td class="num">' + (b.expected_pct == null ? "–" : de(b.expected_pct) + " %") + "</td>" +
      '<td class="num ' + cls + '">' + (d == null ? "–" : (d > 0 ? "+" : "") + de(d)) + "</td></tr>";
  }).join("");
}


export { loadElo, loadVergleich };
