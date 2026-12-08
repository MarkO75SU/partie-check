/* FIDE-Rechner Frontend */
import { Chessground } from "./vendor/chessground.esm.js";

const $ = (sel) => document.querySelector(sel);

async function api(path, opts = {}) {
  const res = await fetch(path, {
    headers: { "Content-Type": "application/json" },
    ...opts,
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  if (res.status === 401) {
    window.location.href = "/login";
    throw new Error("Nicht angemeldet");
  }
  return res.json();
}

/* ---------- Tabs ---------- */
document.querySelectorAll(".tab").forEach((b) => {
  b.addEventListener("click", () => {
    document.querySelectorAll(".tab").forEach((x) => x.classList.remove("active"));
    document.querySelectorAll(".panel").forEach((x) => x.classList.remove("active"));
    b.classList.add("active");
    $("#tab-" + b.dataset.tab).classList.add("active");
    if (b.dataset.tab === "elo") loadElo();
    if (b.dataset.tab === "vergleich") loadVergleich();
    if (b.dataset.tab === "training") { loadTraining(false); loadMissedMates(); pollEngineStatus(); }
    if (b.dataset.tab === "settings") loadSettings();
    if (b.dataset.tab === "engine") loadEngine();
  });
});

/* ---------- Dashboard ---------- */
async function loadDashboard() {
  try {
    const [est, summary, stats, elo] = await Promise.all([
      api("/api/estimate"),
      api("/api/games/summary"),
      api("/api/stats"),
      api("/api/elo"),
    ]);
    const l = est.lichess;
    const simFinal = elo && elo.per_source.lichess ? Math.round(elo.per_source.lichess.final) : null;
    if (l) {
      $("#card-fide").textContent = simFinal != null ? simFinal + "" : "–";
      $("#card-est").textContent = l.fide + " ±" + (l.fide - l.low);
      $("#card-est-note").textContent = "Band " + l.low + "–" + l.high;
      $("#estimate-badge").innerHTML = '<span class="big">~' + (simFinal != null ? simFinal : l.fide) + '</span><span class="lbl">simuliertes FIDE-Elo (Lichess)</span>';
    } else {
      $("#card-fide").textContent = "–";
      $("#estimate-badge").innerHTML = '<span class="lbl">noch keine Daten</span>';
    }
    $("#card-games").textContent = summary.lichess + " / " + summary.chesscom;
    $("#card-games-note").textContent = stats.win + " S · " + stats.loss + " N · " + stats.draw + " R";
    $("#card-evals").textContent = "…";

    // Detail
    let html = "";
    for (const [src, info] of Object.entries(est)) {
      if (!info) continue;
      html += '<div class="est-box"><h3>' + (src === "lichess" ? "Lichess Rapid" : "Chess.com Rapid") +
        ' (' + info.online + ')</h3><div class="val">' + info.fide + '</div>' +
        '<div class="method">' + info.method + '</div>' +
        (info.personal ? '<div class="method">Persönliche Schätzung: <b>' + info.personal.estimate +
          '</b> (' + info.personal.low + '…' + info.personal.high + ') · Ziel ' +
          info.personal.target + ' bei Anker ' + info.personal.anchor + '</div>' : '') +
        '<div class="warn">⚠ ' + info.warning + '</div></div>';
    }
    $("#estimate-detail").innerHTML = html || '<p class="muted">Keine Daten.</p>';

    // Training asynchron laden (einmalige Berechnung, blockiert nicht)
    if (summary.total === 0) {
      $("#card-evals").textContent = "0";
      $("#dash-training").innerHTML = '<p class="muted">Noch keine Partien geladen. Trage unter ' +
        '„Einstellungen“ deinen Lichess-/Chess.com-Namen ein und starte den Download.</p>';
      return;
    }
    api("/api/training").then((t) => {
      $("#card-evals").textContent = t.eval_count;
      if (t.needs_username) {
        $("#dash-training").innerHTML = '<p class="muted">Trage unter „Einstellungen“ deinen ' +
          'Lichess-/Chess.com-Namen ein und lade danach deine Partien herunter.</p>';
        return;
      }
      renderFindings($("#dash-training"), t.findings, true);
    }).catch(console.error);
  } catch (e) {
    console.error(e);
  }
}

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
  const pts = result.points.map((p) => ({ x: p.t * 1000, y: p.rating }));
  const datasets = [{
    label: "Simuliertes FIDE-Elo",
    data: pts,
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
  $("#elo-note").textContent = "Start: " + result.start + " · Aktuell: " + result.final +
    " · " + result.games + " Partien. Die Kurve ist eine FIDE-K-Formel-Simulation (K=40 für die ersten " +
    (await api("/api/settings")).k40_games + " Partien, danach K=20).";
}

/* ---------- Plattform-Vergleich ---------- */
let cmpChart = null;
const de = (v) => (v == null ? "–" : String(v).replace(".", ","));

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
    return;
  }
  // Paart die Plattform fast nur im ±50-Band, ist das Feinraster wertlos.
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
    return "<tr" + (b.games ? "" : ' class="empty-row"') + "><td>" + b.label + "</td>" +
      '<td class="num">' + b.games + "</td>" +
      '<td class="num">' + b.wins + " / " + b.draws + " / " + b.losses + "</td>" +
      '<td class="num">' + (b.score_pct == null ? "–" : de(b.score_pct) + " %") + "</td>" +
      '<td class="num">' + (b.expected_pct == null ? "–" : de(b.expected_pct) + " %") + "</td>" +
      '<td class="num ' + cls + '">' + (d == null ? "–" : (d > 0 ? "+" : "") + de(d)) + "</td></tr>";
  }).join("");
}

/* ---------- Training ---------- */
async function loadTraining(deep) {
  const list = $("#training-list");
  list.innerHTML = '<p class="muted">Lade Befunde …</p>';
  let data;
  try {
    data = await api("/api/training?deep=" + deep);
  } catch (e) {
    console.error(e);
    list.innerHTML = '<p class="muted">Befunde konnten nicht geladen werden. Bitte Tab neu öffnen oder Seite neu laden.</p>';
    return;
  }
  renderFindings(list, data.findings, false);
  $("#engine-status").textContent = "Engine-Cache: " + data.eval_count + " Stellungen";
  if (data.needs_username) {
    list.innerHTML = '<p class="muted">Noch kein Nutzername hinterlegt. Trage ihn unter ' +
      '„Einstellungen“ ein und lade deine Partien herunter.</p>';
    return;
  }
  if (data.findings.length === 0) {
    list.innerHTML = '<p class="muted">Noch keine Partien geladen. Lade sie unter „Einstellungen“ herunter.</p>';
  }
}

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
      ex = '<div class="examples">' + f.examples.slice(0, 3).map((e, i) =>
        '<div class="ex-board"><div class="board-' + container.id + "-" + f.kind + "-" + i + '"></div>' +
        '<div class="cap">' + (e.detail || "") + ' · <a href="' + e.link + '" target="_blank">Partie</a></div></div>'
      ).join("") + '</div>';
    }
    el.innerHTML =
      '<h3>' + f.title + ' <span class="count">(' + f.count + ')</span></h3>' +
      '<p>' + f.text + '</p>' +
      '<div class="links">' + (f.links || []).map((l) => '<a href="' + l.url + '" target="_blank" rel="noopener">' + l.label + '</a>').join("") + '</div>' +
      ex;
    container.appendChild(el);
  });
  // Boards rendern
  if (!short) {
    list.forEach((f) => {
      (f.examples || []).slice(0, 3).forEach((e, i) => {
        const sel = ".board-" + container.id + "-" + f.kind + "-" + i;
        const el = document.querySelector(sel);
        if (el) {
          try { Chessground(el, { fen: e.fen, viewOnly: true, coordinates: false }); } catch (_) {}
        }
      });
    });
  }
}

/* ---------- Lichess-Export ---------- */
function exportError(data) {
  if (!data || typeof data !== "object") return "Unerwartete Antwort vom Server.";
  const d = data.detail || data.error;
  if (typeof d === "string" && d) return d;
  if (d) return JSON.stringify(d);
  if (!Array.isArray(data.categories)) {
    return "Der Server kennt den Lichess-Export noch nicht – bitte die App neu starten (start_app.bat).";
  }
  return null;
}

function renderExportPreview(data) {
  const box = $("#export-result");
  const err = exportError(data);
  if (err) {
    box.innerHTML = '<p class="x-red">✕ ' + err + '</p>';
    return false;
  }
  let html = '<p class="muted small">' + data.games + ' Partien mit Auffälligkeiten, verteilt auf ' +
    data.studies + ' Studien (höchstens ' + data.chapters_per_study + ' Partien je Studie).</p>';
  html += '<ul class="export-list">';
  data.categories.forEach((c) => {
    html += '<li><b>' + c.title + '</b> – ' + c.games + ' Partien<ul>';
    c.studies.forEach((s) => {
      html += data.token_set
        ? '<li>' + s.name + ' · ' + s.games + ' Kapitel</li>'
        : '<li><a href="' + s.download + '">' + s.name + '</a> · ' + s.games +
          ' Partien · ' + Math.max(1, Math.round(s.bytes / 1024)) + ' KB</li>';
    });
    html += '</ul></li>';
  });
  box.innerHTML = html + '</ul>';
  return true;
}

function renderImportResult(r) {
  const box = $("#export-result");
  if (!r || !r.ok) {
    const msg = (r && (r.error || (typeof r.detail === "string" ? r.detail : null))) ||
      "Unbekannter Fehler beim Lichess-Import.";
    box.innerHTML = '<p class="x-red">✕ ' + msg + '</p>';
    return;
  }
  let html = '<p>' + r.created + ' Studien angelegt' +
    (r.failed ? ', ' + r.failed + ' fehlgeschlagen' : '') + '.</p><ul class="export-list">';
  r.studies.forEach((s) => {
    html += '<li>' + (s.ok
      ? '<a href="' + s.url + '" target="_blank" rel="noopener">' + s.name + '</a> · ' + s.games + ' Partien'
      : s.name + ' – <span class="x-red">' + s.error + '</span>') + '</li>';
  });
  box.innerHTML = html + '</ul>';
}

$("#btn-export-preview").addEventListener("click", async () => {
  const st = $("#export-status");
  st.textContent = "Baue PGN-Batches … (beim ersten Mal einige Sekunden)";
  try {
    const data = await api("/api/export/lichess");
    if (exportError(data)) {
      st.textContent = "";
      renderExportPreview(data);
      return;
    }
    st.textContent = data.token_set
      ? "Token hinterlegt – „Auffällige Partien → Lichess-Studien“ legt die Studien direkt an."
      : "Kein Token hinterlegt – die Batches stehen unten als PGN zum Download bereit.";
    renderExportPreview(data);
  } catch (e) {
    st.textContent = "Fehler: " + e;
  }
});

$("#btn-export-lichess").addEventListener("click", async () => {
  const st = $("#export-status");
  const btn = $("#btn-export-lichess");
  btn.disabled = true;
  st.textContent = "Baue PGN-Batches … (beim ersten Mal einige Sekunden)";
  try {
    const data = await api("/api/export/lichess");
    if (exportError(data)) {
      st.textContent = "";
      renderExportPreview(data);
      return;
    }
    renderExportPreview(data);
    if (!data.token_set) {
      st.innerHTML = "Kein Lichess-Token hinterlegt. Die PGN-Batches stehen unten bereit – " +
        'oder Token unter „Einstellungen → Lichess-Import“ eintragen.';
      return;
    }
    if (!confirm(data.studies + " Studien mit " + data.games + " Chess.com-Partien auf Lichess anlegen?")) {
      st.textContent = "Abgebrochen.";
      return;
    }
    st.textContent = "Lege Studien auf Lichess an … das kann ein bis zwei Minuten dauern.";
    const r = await api("/api/export/lichess/import", { method: "POST", body: {} });
    st.textContent = "";
    renderImportResult(r);
  } catch (e) {
    st.textContent = "Fehler: " + e;
  } finally {
    btn.disabled = false;
  }
});

/* ---------- Verpasste Matts ---------- */
let mmItems = [];
let mmShown = 0;
const MM_PAGE = 24;

async function loadMissedMates() {
  const grid = $("#mm-grid");
  grid.innerHTML = '<p class="muted small">Lade Stellungen …</p>';
  try {
    const data = await api("/api/training/missed-mates?source=" + encodeURIComponent($("#mm-source").value));
    if (data.needs_username) {
      grid.innerHTML = '<p class="muted small">Noch kein Nutzername hinterlegt – trage ihn unter „Einstellungen“ ein.</p>';
      $("#mm-status").textContent = "–";
      $("#mm-more").hidden = true;
      return;
    }
    mmItems = data.items || [];
    const sel = $("#mm-in");
    const keep = sel.value;
    sel.innerHTML = '<option value="0">alle</option>';
    Object.keys(data.by_mate_in || {})
      .map(Number).sort((a, b) => a - b)
      .forEach((n) => {
        sel.insertAdjacentHTML("beforeend", '<option value="' + n + '">Matt in ' + n + " (" +
          data.by_mate_in[n] + ")</option>");
      });
    sel.value = Array.from(sel.options).some((o) => o.value === keep) ? keep : "0";
    mmShown = 0;
    renderMissedMates(true);
    $("#mm-status").textContent = data.total + " Stellungen" +
      (data.eval_count ? " · Engine-Cache: " + data.eval_count : "");
  } catch (e) {
    grid.innerHTML = '<p class="muted small">Stellungen konnten nicht geladen werden: ' + e + "</p>";
    $("#mm-status").textContent = "–";
  }
}

function renderMissedMates(reset) {
  const grid = $("#mm-grid");
  if (reset) {
    grid.innerHTML = "";
    mmShown = 0;
  }
  const wanted = parseInt($("#mm-in").value, 10) || 0;
  const list = wanted ? mmItems.filter((i) => i.mate_in === wanted) : mmItems;
  if (!list.length) {
    grid.innerHTML = '<p class="muted small">Keine Stellungen für diesen Filter.</p>';
    $("#mm-more").hidden = true;
    return;
  }
  const next = list.slice(mmShown, mmShown + MM_PAGE);
  next.forEach((it, k) => {
    const idx = mmShown + k;
    const el = document.createElement("div");
    el.className = "mm-item";
    const analysis = "https://lichess.org/analysis/standard/" + it.fen.replace(/ /g, "_");
    el.innerHTML =
      '<div class="mm-board" id="mm-board-' + idx + '"></div>' +
      '<div class="mm-cap"><b>Matt in ' + it.mate_in + "</b> · Zug " + it.move_no +
      (it.white_to_move ? "." : "…") + "<br>" +
      (it.san ? "Mattzug <code>" + it.san + "</code>" +
        (it.played_san ? " · gespielt <code>" + it.played_san + "</code>" : "") + "<br>" : "") +
      (it.color === "white" ? "weiß" : "schwarz") + " gegen " + (it.opp || "?") +
      " · " + (it.result || "?") + "</div>" +
      '<div class="mm-links"><a href="' + analysis + '" target="_blank" rel="noopener">Analysieren</a>' +
      '<a href="' + it.link + '" target="_blank" rel="noopener">Partie</a></div>';
    grid.appendChild(el);
  });
  next.forEach((it, k) => {
    const el = document.getElementById("mm-board-" + (mmShown + k));
    if (el) {
      try { Chessground(el, { fen: it.fen, viewOnly: true, coordinates: false }); } catch (_) {}
    }
  });
  mmShown += next.length;
  $("#mm-more").hidden = mmShown >= list.length;
  $("#mm-more").textContent = "Mehr anzeigen (" + mmShown + " / " + list.length + ")";
}

$("#mm-source").addEventListener("change", loadMissedMates);
$("#mm-in").addEventListener("change", () => { if (mmItems.length) renderMissedMates(true); });
$("#mm-more").addEventListener("click", () => renderMissedMates(false));

$("#btn-cleanup-lichess").addEventListener("click", async () => {
  const st = $("#export-status");
  if (!confirm("Leere Start-Kapitel in den bekannten Lichess-Studien entfernen?")) return;
  st.textContent = "Räume Studien auf …";
  const r = await api("/api/export/lichess/cleanup", { method: "POST", body: {} });
  if (!r || !r.ok) {
    st.innerHTML = '<span class="x-red">✕</span> ' + ((r && r.error) || "Unbekannter Fehler.");
    return;
  }
  st.textContent = "";
  $("#export-result").innerHTML = "<p>" + r.removed + " leere Kapitel entfernt.</p>" +
    '<ul class="export-list">' + r.studies.map((s) => "<li>" + (s.ok
      ? '<a href="' + s.url + '" target="_blank" rel="noopener">' + s.study_id + "</a> · " +
        s.removed + " Kapitel entfernt"
      : s.study_id + ' – <span class="x-red">' + s.error + "</span>") + "</li>").join("") + "</ul>";
});

/* ---------- Engine ---------- */
async function loadEngine() {
  const s = await api("/api/settings");
  $("#engine-path").value = s.engine_path || "";
  $("#engine-threads").value = s.engine_threads;
  $("#engine-hash").value = s.engine_hash;
  $("#engine-depth").value = s.engine_depth;
  $("#engine-seconds").value = s.engine_seconds;
  pollEngineStatus();
}

$("#btn-save-engine").addEventListener("click", async () => {
  await api("/api/settings", { method: "POST", body: { settings: {
    engine_path: $("#engine-path").value.trim(),
    engine_threads: $("#engine-threads").value,
    engine_hash: $("#engine-hash").value,
    engine_depth: $("#engine-depth").value,
    engine_seconds: $("#engine-seconds").value,
  }}});
  alert("Gespeichert.");
});

$("#btn-detect").addEventListener("click", async () => {
  const r = await api("/api/engine/detect");
  if (r.paths.length) {
    $("#engine-path").value = r.paths[0];
    $("#engine-test-result").textContent = "Gefunden: " + r.paths.join(", ");
  } else {
    $("#engine-test-result").textContent = "Keine lokale Stockfish-Installation gefunden.";
  }
});

$("#btn-test").addEventListener("click", async () => {
  const r = await api("/api/engine/test");
  $("#engine-test-result").textContent = r.ok ? "Engine erkannt: " + r.name : "Fehler: " + r.error;
});

$("#btn-quick").addEventListener("click", () => runAnalysis("quick"));
$("#btn-deep").addEventListener("click", () => runAnalysis("deep"));
$("#btn-stop-eng").addEventListener("click", async () => {
  stopEnginePoll();
  const r = await api("/api/engine/stop", { method: "POST" });
  $("#engine-progress").textContent = "Analyse abgebrochen (" + r.dropped + " Stellungen verworfen).";
});

function fmtDur(sec) {
  if (sec == null) return "";
  if (sec < 90) return "ca. " + Math.max(5, Math.round(sec / 5) * 5) + " s";
  const min = Math.round(sec / 60);
  if (min < 60) return "ca. " + min + " Min";
  return "ca. " + Math.floor(min / 60) + " h " + (min % 60) + " Min";
}

async function runAnalysis(mode) {
  $("#engine-progress").textContent = "Sammle Stellungen … (kann einige Sekunden dauern)";
  const r = await api("/api/engine/analyze", { method: "POST", body: { mode } });
  if (!r.ok) { $("#engine-progress").textContent = ""; alert(r.error); return; }
  if (!r.queued) {
    $("#engine-progress").textContent = "Alles bereits analysiert – keine neuen Stellungen.";
    loadTraining(false); loadDashboard();
    return;
  }
  $("#engine-progress").textContent = "Analysiere… " + r.queued + " Stellungen";
  pollEngineStatus();
}

let enginePoll = null;

function stopEnginePoll() {
  if (enginePoll) { clearInterval(enginePoll); enginePoll = null; }
}

/* Frage den Status ab; haengt sich an eine laufende Analyse an (auch nach Tabwechsel/Reload). */
async function pollEngineStatus() {
  stopEnginePoll();
  let active = true;
  const tick = async () => {
    if (!active) return;
    let s;
    try { s = await api("/api/engine/status"); } catch (e) { return; }
    if (s.state === "running") {
      $("#engine-progress").textContent = "Analysiere… " + s.done + " / " + s.total +
        (s.eta_s ? " (" + fmtDur(s.eta_s) + " übrig)" : "");
      return;
    }
    active = false;
    stopEnginePoll();
    if (s.state === "error") {
      $("#engine-progress").textContent = "Fehler: " + s.message;
    } else if (s.state === "done" && s.done > 0 && s.message !== "Analyse abgebrochen") {
      $("#engine-progress").textContent = "Fertig (" + s.done + " Stellungen). Training aktualisiert.";
      loadTraining(false);
      loadDashboard();
    }
  };
  await tick();
  if (active) enginePoll = setInterval(tick, 1500);
}

/* ---------- Settings & Fetch ---------- */
async function loadSettings() {
  const s = await api("/api/settings");
  $("#set-username").value = s.username;
  $("#set-lichess").checked = s.lichess_enabled === "true";
  $("#set-chesscom").checked = s.chesscom_enabled === "true";
  $("#set-combine").checked = s.combine_sources === "true";
  $("#set-youth").checked = s.youth === "true";
  $("#set-loffset").value = s.lichess_offset;
  $("#set-coffset").value = s.chesscom_offset;
  $("#set-start").value = s.start_rating || "";
  $("#set-slope").value = s.offset_slope;
  $("#set-lunc").value = s.lichess_uncertainty;
  $("#set-cunc").value = s.chesscom_uncertainty;
  $("#set-tfide").value = s.t_fide_est || "";
  $("#set-anchor-l").value = s.anchor_lichess || "";
  $("#set-anchor-c").value = s.anchor_chesscom || "";
  $("#set-lichess-token").value = "";
  $("#set-lichess-token").placeholder = s.lichess_token_source
    ? "gesetzt über " + s.lichess_token_source.replace("env:", ".env – ") + " (leer = unverändert)"
    : "lip_… (leer = unverändert)";
  $("#set-study-visibility").value = s.study_visibility || "unlisted";
  $("#lichess-token-state").textContent = s.lichess_token_set === "true"
    ? (s.lichess_token_source && s.lichess_token_source.indexOf("env:") === 0
      ? "Token kommt aus der .env (" + s.lichess_token_source.slice(4) + ") – wird nicht angezeigt."
      : "Token ist in den Einstellungen hinterlegt – wird nicht angezeigt.")
    : "Kein Token hinterlegt – Studien können nur als PGN exportiert werden.";
}

$("#btn-save-settings").addEventListener("click", async () => {
  await api("/api/settings", { method: "POST", body: { settings: {
    username: $("#set-username").value.trim() || "motte75",
    lichess_enabled: $("#set-lichess").checked,
    chesscom_enabled: $("#set-chesscom").checked,
    combine_sources: $("#set-combine").checked,
    youth: $("#set-youth").checked,
    lichess_offset: $("#set-loffset").value,
    chesscom_offset: $("#set-coffset").value,
    start_rating: $("#set-start").value,
    offset_slope: $("#set-slope").value,
    lichess_uncertainty: $("#set-lunc").value,
    chesscom_uncertainty: $("#set-cunc").value,
    t_fide_est: $("#set-tfide").value,
    anchor_lichess: $("#set-anchor-l").value,
    anchor_chesscom: $("#set-anchor-c").value,
  }}});
  alert("Gespeichert.");
  loadDashboard();
});

$("#btn-save-lichess").addEventListener("click", async () => {
  const settings = { study_visibility: $("#set-study-visibility").value };
  const token = $("#set-lichess-token").value.trim();
  if (token) settings.lichess_token = token;
  await api("/api/settings", { method: "POST", body: { settings } });
  $("#set-lichess-token").value = "";
  await loadSettings();
  alert("Gespeichert.");
});

$("#btn-clear-token").addEventListener("click", async () => {
  if (!confirm("Lichess-Token wirklich löschen?")) return;
  await api("/api/settings", { method: "POST", body: { settings: {}, clear_token: true } });
  await loadSettings();
});

$("#btn-fetch").addEventListener("click", async () => {  const btn = $("#btn-fetch");
  btn.disabled = true;
  await api("/api/fetch", { method: "POST" });
  let p = setInterval(async () => {
    const s = await api("/api/fetch/status");
    $("#fetch-status").innerHTML = "<b>" + s.message + "</b>" +
      (s.total ? ' <span class="muted">(' + s.done + "/" + s.total + ")</span>" : "");
    if (s.state === "done" || s.state === "error") {
      clearInterval(p);
      btn.disabled = false;
      loadDashboard();
    }
  }, 800);
});

/* ---------- Konto ---------- */
async function loadAccount() {
  let me;
  try {
    me = await api("/api/auth/me");
  } catch (e) {
    return;
  }
  $("#user-name").textContent = me.name + (me.is_owner ? " · Betreiber" : "");
  $("#user-chip").hidden = false;
  $("#account-name").value = me.name;
  $("#btn-delete-account").hidden = !!me.is_owner;
}

async function logout() {
  try {
    await api("/api/auth/logout", { method: "POST" });
  } catch (_) { /* egal */ }
  window.location.href = "/login";
}

$("#btn-logout-top").addEventListener("click", logout);
$("#btn-logout").addEventListener("click", logout);

$("#btn-change-password").addEventListener("click", async () => {
  const st = $("#account-status");
  st.textContent = "Speichere …";
  const r = await api("/api/account/password", {
    method: "POST",
    body: { old: $("#account-old").value, new: $("#account-new").value },
  });
  if (!r || !r.ok) {
    st.innerHTML = '<span class="x-red">✕</span> ' + ((r && r.error) || "Unbekannter Fehler.");
    return;
  }
  $("#account-old").value = "";
  $("#account-new").value = "";
  st.textContent = "Passwort geändert.";
});

$("#btn-delete-account").addEventListener("click", async () => {
  const st = $("#account-status");
  const pw = prompt("Zum Löschen dein Passwort eingeben:");
  if (!pw) return;
  if (!confirm("Konto und alle eigenen Daten endgültig löschen?")) return;
  const r = await api("/api/account/delete", { method: "POST", body: { old: pw } });
  if (!r || !r.ok) {
    st.innerHTML = '<span class="x-red">✕</span> ' + ((r && r.error) || "Unbekannter Fehler.");
    return;
  }
  window.location.href = "/login";
});

/* ---------- Init ---------- */
$("#elo-source").addEventListener("change", loadElo);
$("#elo-online").addEventListener("change", loadElo);
$("#cmp-source").addEventListener("change", loadVergleich);
$("#cmp-days").addEventListener("change", loadVergleich);
loadAccount();
loadDashboard();
