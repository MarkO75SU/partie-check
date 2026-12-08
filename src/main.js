/* Partie-Check – Oberflaeche (lokal-first) */
import { Chess } from "chess.js";
import { Chessground } from "./vendor/chessground.esm.js";
import * as db from "./db.js";
import { handle as localApi, invalidateAll } from "./api.js";

const $ = (sel) => document.querySelector(sel);
const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => (
  { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]
));

async function api(path, opts = {}) {
  return localApi(path, opts);
}

/* ---------- Tabs ---------- */
document.querySelectorAll(".tab").forEach((b) => {
  b.addEventListener("click", () => {
    activateTab(b.dataset.tab);
  });
});

function activateTab(name) {
  document.querySelectorAll(".tab").forEach((x) => {
    x.classList.toggle("active", x.dataset.tab === name);
  });
  document.querySelectorAll(".panel").forEach((x) => x.classList.remove("active"));
  const panel = $("#tab-" + name);
  if (panel) panel.classList.add("active");
  if (location.hash !== "#" + name) {
    history.replaceState(null, "", "#" + name);
  }
  if (name === "dashboard") loadDashboard();
  if (name === "elo") loadElo();
  if (name === "vergleich") loadVergleich();
  if (name === "partien") loadGames(true);
  if (name === "training") { loadTraining(false); loadMissedMates(); loadExercises(); pollEngineStatus(); }
  if (name === "settings") { loadSettings(); loadLocalInfo(); }
  if (name === "engine") loadEngine();
}

$("#banner-local").addEventListener("click", () => activateTab("settings"));

/* ---------- Dashboard ---------- */
async function loadDashboard() {
  try {
    const [est, summary, elo, cmp, settings] = await Promise.all([
      api("/api/estimate"),
      api("/api/games/summary"),
      api("/api/elo"),
      api("/api/vergleich?days=90"),
      api("/api/settings"),
    ]);

    renderOnboarding(summary, settings);
    renderBackupHint(summary, settings);

    $("#card-games").textContent = String(summary.total);
    $("#card-games-note").textContent = "Lichess " + summary.lichess +
      " · Chess.com " + summary.chesscom;

    const sources = [cmp.by_source.lichess, cmp.by_source.chesscom];
    const forms = sources.map((s) => s.form).filter(Boolean);
    let n = 0;
    let wins = 0;
    let draws = 0;
    let losses = 0;
    let oppSum = 0;
    for (const f of forms) {
      n += f.n;
      wins += f.wins;
      draws += f.draws;
      losses += f.losses;
      oppSum += f.avg_opp * f.n;
    }
    if (n) {
      const pct = (wins + draws * 0.5) / n * 100;
      $("#card-form").textContent = de(Math.round(pct * 10) / 10) + " %";
      $("#card-form-note").textContent = n + " Partien · " + wins + " S · " +
        draws + " R · " + losses + " N";
      $("#card-opp").textContent = de(Math.round(oppSum / n));
      $("#card-opp-note").textContent = "gewichtet über beide Plattformen";
    } else {
      $("#card-form").textContent = "–";
      $("#card-form-note").textContent = "keine Partien im Fenster";
      $("#card-opp").textContent = "–";
    }

    const sim = (elo.per_source.lichess && elo.per_source.lichess.games)
      ? elo.per_source.lichess
      : (elo.per_source.chesscom && elo.per_source.chesscom.games)
        ? elo.per_source.chesscom : null;
    if (sim) {
      $("#card-fide").textContent = String(Math.round(sim.final));
      $("#card-fide-note").textContent = "simuliert · Start " + Math.round(sim.start) +
        " · " + sim.games + " Partien";
      $("#estimate-badge").innerHTML = '<span class="big">~' + Math.round(sim.final) +
        '</span><span class="lbl">FIDE-Schätzung</span>';
    } else {
      $("#card-fide").textContent = "–";
      $("#card-fide-note").textContent = "noch keine Daten";
      $("#estimate-badge").innerHTML = '<span class="lbl">noch keine Daten</span>';
    }

    renderPlatformSummary(cmp);
    renderEstimateDetail(est);

    if (summary.total === 0) {
      $("#dash-training").innerHTML = '<p class="muted">Noch keine Partien gespeichert. Trage unter ' +
        '„Einstellungen“ deinen Lichess-/Chess.com-Namen ein und starte den Download – ' +
        'oder importiere deine bestehende <code>fide.db</code>.</p>';
      return;
    }
    api("/api/training?warm=false").then((t) => {
      if (t.needs_username) {
        $("#dash-training").innerHTML = '<p class="muted">Trage unter „Einstellungen“ deinen ' +
          'Lichess-/Chess.com-Namen ein.</p>';
        return;
      }
      if (t.pending) {
        $("#dash-training").innerHTML = '<p class="muted">Die Befunde werden im Training-Tab ' +
          "berechnet – einmalig, danach aus dem Cache.</p>" +
          '<button class="btn btn-secondary" id="dash-go-training">Befunde berechnen</button>';
        const btn = $("#dash-go-training");
        if (btn) btn.addEventListener("click", () => activateTab("training"));
        return;
      }
      renderFindings($("#dash-training"), t.findings, true);
    }).catch(console.error);
  } catch (e) {
    console.error(e);
  }
}

const de = (v) => (v === null || v === undefined ? "–" : String(v).replace(".", ","));

/* ---------- Erste Schritte ---------- */

function goTo(tab, hash) {
  activateTab(tab);
  if (hash) {
    const el = document.querySelector(hash);
    if (el) {
      setTimeout(() => el.scrollIntoView({ behavior: "smooth", block: "start" }), 80);
    }
  }
}

function stepHtml(done, title, text, actions) {
  const buttons = (actions || [])
    .map((a) => '<button class="btn btn-secondary" data-goto="' + esc(a.hash) + '">' + esc(a.label) + "</button>")
    .join(" ");
  return '<li class="' + (done ? "done" : "") + '"><div class="step-row">' +
    '<div class="step-text"><span class="step-label">' + esc(title) + "</span> " +
    '<span class="muted small">' + text + "</span></div>" + buttons + "</div></li>";
}

function renderOnboarding(summary, settings) {
  const box = $("#onboarding");
  const steps = $("#onboarding-steps");
  const hasName = Boolean(
    String(settings.username || "").trim() ||
    String(settings.username_lichess || "").trim() ||
    String(settings.username_chesscom || "").trim(),
  );
  const hasGames = summary.total > 0;
  const hasToken = settings.lichess_token_set === "true";

  // Sobald Name und Partien da sind, ist das Setup erledigt. Der optionale
  // Token bleibt in den Einstellungen - er soll nicht dauerhaft auf dem
  // Dashboard stehen.
  if (hasName && hasGames) {
    box.hidden = true;
    steps.innerHTML = "";
    return;
  }
  box.hidden = false;

  steps.innerHTML =
    stepHtml(
      hasName,
      "Nutzernamen eintragen",
      "Lichess- und/oder Chess.com-Name – die App erkennt daran, welche Seite du gespielt hast.",
      hasName ? [] : [{ label: "Name eintragen", hash: "#h-data" }],
    ) +
    stepHtml(
      hasGames,
      "Partien holen",
      "Direkt von Lichess/Chess.com herunterladen – oder deine bestehende <code>fide.db</code> importieren.",
      hasGames ? [] : [
        { label: "Herunterladen", hash: "#h-fetch" },
        { label: "Datei importieren", hash: "#h-local" },
      ],
    ) +
    stepHtml(
      hasToken,
      "Lichess-Token (optional)",
      "Nur nötig, damit die App Chess.com-Studien direkt auf Lichess anlegt. Anleitung steht dort.",
      hasToken ? [] : [{ label: "Token-Anleitung", hash: "#h-lichess" }],
    );
}


/**
 * Erinnerung an ein Backup. Sie erscheint nur, wenn der Browser keinen
 * dauerhaften Speicher zugesagt hat und das letzte Backup aelter als zwei
 * Wochen ist (oder noch keines existiert).
 */
async function renderBackupHint(summary, settings) {
  const box = $("#backup-hint");
  if (!box) return;
  if (!summary || !summary.total) {
    box.hidden = true;
    return;
  }
  let info = null;
  try {
    info = await api("/api/local/info");
  } catch (_) {
    /* ohne Info lieber nicht mahnen */
    return;
  }
  if (info && info.persisted) {
    box.hidden = true;
    return;
  }
  const last = Number(settings.last_backup_at || 0);
  const days = last ? Math.floor((Date.now() - last) / 86400000) : null;
  if (days !== null && days < 14) {
    box.hidden = true;
    return;
  }
  $("#backup-hint-text").textContent = days === null
    ? "Für diesen Browser ist noch kein Backup hinterlegt. Er hat den Speicher nicht als " +
      "dauerhaft zugesagt – die Partien können verloren gehen."
    : "Das letzte Backup ist " + days + " Tage alt. Der Browser hat den Speicher nicht als " +
      "dauerhaft zugesagt – die Partien können verloren gehen.";
  box.hidden = false;
}

function renderPlatformSummary(cmp) {
  const box = $("#cmp-summary");
  let html = "";
  for (const key of ["lichess", "chesscom"]) {
    const r = cmp.by_source[key];
    const name = key === "lichess" ? "Lichess" : "Chess.com";
    if (!r || !r.count) {
      html += '<div class="est-box"><h3>' + name + '</h3><div class="muted">Keine Partien.</div></div>';
      continue;
    }
    const f = r.form;
    html += '<div class="est-box"><h3>' + name + ' <span class="muted small">(' +
      r.count + ' Partien)</span></h3>' +
      '<div class="val small-value">' + (f ? de(f.score_pct) + " %" : "–") +
      ' <span class="muted small">Punkte im Fenster</span></div>' +
      '<div class="kv"><span>Rating</span><b>' + de(r.start_rating) + " → " + de(r.current_rating) + '</b></div>' +
      '<div class="kv"><span>Form (Δ Erwartung)</span><b>' +
      (f && f.delta_pct !== null ? (f.delta_pct > 0 ? "+" : "") + de(f.delta_pct) + " Pp" : "–") +
      '</b></div>' +
      '<div class="kv"><span>Ø Gegner</span><b>' + (f ? de(f.avg_opp) : "–") + '</b></div>' +
      '<div class="kv"><span>Trend</span><b>' +
      (f && f.trend !== null ? (f.trend > 0 ? "+" : "") + de(f.trend) + " Pp" : "–") +
      '</b></div></div>';
  }
  box.innerHTML = html;
}

function renderEstimateDetail(est) {
  let html = "";
  for (const [src, info] of Object.entries(est)) {
    if (!info) continue;
    const name = src === "lichess" ? "Lichess Rapid" : "Chess.com Rapid";
    html += '<div class="est-box"><h3>' + name + ' (' + info.online + ')</h3>' +
      '<div class="val">~' + info.fide + '</div>' +
      '<div class="method">' + esc(info.method) + '</div>' +
      (info.personal ? '<div class="method">Persönliche Schätzung: <b>' + info.personal.estimate +
        '</b> (' + info.personal.low + '…' + info.personal.high + ') · Ziel ' +
        info.personal.target + ' bei Anker ' + info.personal.anchor + '</div>' : '') +
      '<div class="warn">⚠ ' + esc(info.warning) + '</div></div>';
  }
  $("#estimate-detail").innerHTML = html || '<p class="muted">Keine Daten.</p>';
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

/* ---------- Training ---------- */
async function loadTraining(deep) {
  const list = $("#training-list");
  list.innerHTML = '<p class="muted">Lade Befunde … (Partien werden nachgespielt)</p>';
  let data;
  let timer = null;
  try {
    timer = setInterval(async () => {
      try {
        const s = await api("/api/training/status");
        if (s.state === "running" && s.total) {
          list.innerHTML = '<p class="muted">Partien werden nachgespielt: ' +
            s.done + " / " + s.total + " …</p>";
        }
      } catch (_) { /* Status ist optional */ }
    }, 350);
    data = await api("/api/training?deep=" + deep);
  } catch (e) {
    clearInterval(timer);
    console.error(e);
    list.innerHTML = '<p class="muted">Befunde konnten nicht geladen werden. Bitte Tab neu öffnen oder Seite neu laden.</p>';
    return;
  }
  clearInterval(timer);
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

// Lichess-Analyseboard fuer eine Chess.com-Partie: PGN wird aus der lokalen DB
// geholt und als /analysis/pgn/<zuege> geoeffnet. Dadurch bleibt die Partie
// lokal und ist trotzdem auf Lichess nachspielbar.
function partieLink(url, label = "Partie") {
  if (!url) return "";
  if (String(url).includes("chess.com/game/")) {
    return '<a href="#" class="lichess-open" data-url="' + esc(url) + '">' +
      label + " (Lichess)</a>";
  }
  return '<a href="' + esc(url) + '" target="_blank" rel="noopener">' + label + "</a>";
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
        '<div class="cap">' + esc(e.detail || "") + " · " + partieLink(e.link) + "</div></div>"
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

/* ---------- Lichess-Export ---------- */
function exportError(data) {
  if (!data || typeof data !== "object") return "Unerwartete Antwort.";
  const d = data.detail || data.error;
  if (typeof d === "string" && d) return d;
  if (d) return JSON.stringify(d);
  if (!Array.isArray(data.categories)) return "Der Export ist nicht verfügbar.";
  return null;
}

function renderExportPreview(data) {
  const box = $("#export-result");
  const err = exportError(data);
  if (err) {
    box.innerHTML = '<p class="x-red">✕ ' + esc(err) + '</p>';
    return false;
  }
  let html = '<p class="muted small">' + data.games + ' Partien mit Auffälligkeiten, verteilt auf ' +
    data.studies + ' Studien (höchstens ' + data.chapters_per_study + ' Partien je Studie).</p>';
  html += '<ul class="export-list">';
  data.categories.forEach((c) => {
    html += '<li><b>' + esc(c.title) + '</b> – ' + c.games + ' Partien<ul>';
    c.studies.forEach((s) => {
      html += data.token_set
        ? '<li>' + esc(s.name) + ' · ' + s.games + ' Kapitel</li>'
        : '<li><a href="' + s.download + '" download="' + esc(s.slug) + '.pgn">' + esc(s.name) + '</a> · ' + s.games +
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
    box.innerHTML = '<p class="x-red">✕ ' + esc(msg) + '</p>';
    return;
  }
  let html = '<p>' + r.created + ' Studien angelegt' +
    (r.skipped ? ', ' + r.skipped + ' übersprungen (bereits vorhanden)' : '') +
    (r.failed ? ', ' + r.failed + ' fehlgeschlagen' : '') + '.</p><ul class="export-list">';
  r.studies.forEach((s) => {
    if (s.ok && s.skipped) {
      html += '<li>' + esc(s.name) + ' · ' + s.games + ' Partien – <span class="muted">' +
        esc(s.reason || "bereits vorhanden") + (s.url
          ? ' (<a href="' + esc(s.url) + '" target="_blank" rel="noopener">öffnen</a>)'
          : '') + '</span></li>';
    } else {
      html += '<li>' + (s.ok
        ? '<a href="' + esc(s.url) + '" target="_blank" rel="noopener">' + esc(s.name) + '</a> · ' + s.games + ' Partien'
        : esc(s.name) + ' – <span class="x-red">' + esc(s.error) + '</span>') + '</li>';
    }
  });
  if (!r.remote_checked) {
    html += '</ul><p class="muted small">Hinweis: Die Studienliste des Kontos war nicht abrufbar; ' +
      'verglichen wurde nur mit den in diesem Browser bekannten Studien.</p>';
  } else {
    html += '</ul>';
  }
  box.innerHTML = html;
}

$("#btn-export-preview").addEventListener("click", async () => {
  const st = $("#export-status");
  st.textContent = "Bereite PGN-Batches vor … (erster Lauf spielt die Partien nach, das kann eine Minute dauern)";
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
  st.textContent = "Bereite PGN-Batches vor … (erster Lauf spielt die Partien nach, das kann eine Minute dauern)";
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
        '<button class="link-btn" id="export-go-token" type="button">Token-Anleitung in den Einstellungen</button>';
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
    grid.innerHTML = '<p class="muted small">Stellungen konnten nicht geladen werden: ' + esc(e) + "</p>";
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
      (it.san ? "Mattzug <code>" + esc(it.san) + "</code>" +
        (it.played_san ? " · gespielt <code>" + esc(it.played_san) + "</code>" : "") + "<br>" : "") +
      (it.color === "white" ? "weiß" : "schwarz") + " gegen " + esc(it.opp || "?") +
      " · " + esc(it.result || "?") + "</div>" +
      '<div class="mm-links"><a href="' + esc(analysis) + '" target="_blank" rel="noopener">Analysieren</a>' +
      partieLink(it.link) + "</div>";
    grid.appendChild(el);
  });
  next.forEach((it, k) => {
    const el = document.getElementById("mm-board-" + (mmShown + k));
    if (el) {
      try { Chessground(el, { fen: it.fen, viewOnly: true, coordinates: false }); } catch (_) { /* egal */ }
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
    st.innerHTML = '<span class="x-red">✕</span> ' + esc((r && r.error) || "Unbekannter Fehler.");
    return;
  }
  st.textContent = "";
  $("#export-result").innerHTML = "<p>" + r.removed + " leere Kapitel entfernt.</p>" +
    '<ul class="export-list">' + r.studies.map((s) => "<li>" + (s.ok
      ? '<a href="' + esc(s.url) + '" target="_blank" rel="noopener">' + esc(s.study_id) + "</a> · " +
        s.removed + " Kapitel entfernt"
      : esc(s.study_id) + ' – <span class="x-red">' + esc(s.error) + "</span>") + "</li>").join("") + "</ul>";
});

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
    const opening = [g.eco, g.opening].filter(Boolean).join(" · ") || "–";
    const color = g.color === "white" ? "weiß" : "schwarz";
    const elo = g.user_elo !== null && g.user_elo !== undefined ? g.user_elo : "–";
    const oppElo = g.opp_elo !== null && g.opp_elo !== undefined ? g.opp_elo : "–";
    return "<tr>" +
      "<td>" + date + "</td>" +
      "<td>" + source + "</td>" +
      '<td><span class="opp">' + esc(g.opp || "?") + '</span><div class="subline">' +
        oppElo + " gegen " + elo + " · " + esc(g.time_control || "?") + "</div></td>" +
      "<td>" + color + "</td>" +
      "<td>" + resultLabel(g) + "</td>" +
      '<td class="subline">' + esc(opening) + "</td>" +
      "<td>" + flagHtml(g.flags) + "</td>" +
      '<td>' + partieLink(g.link) + "</td>" +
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

/* ---------- Übungen aus eigenen Stellungen ---------- */
const ex = { items: [], idx: 0, solved: 0, tried: 0, done: false, cg: null, chess: null };

async function loadExercises() {
  const meta = $("#ex-meta");
  if (!meta) return;
  try {
    const r = await api("/api/training/exercises");
    if (r.needs_username) {
      meta.textContent = "Nutzernamen eintragen und Partien laden – dann entstehen hier Übungen.";
      return;
    }
    ex.items = r.items || [];
    ex.idx = 0;
    ex.solved = 0;
    ex.tried = 0;
    if (!ex.items.length) {
      meta.textContent = r.eval_count
        ? "Keine Übungen gefunden: In den bewerteten Stellungen steckt kein Matt und keine " +
          "klare Gewinnstellung."
        : "Noch keine Engine-Bewertungen. Starte oben eine Schnell-Analyse – danach gibt es " +
          "Übungen aus deinen eigenen Partien.";
      return;
    }
    showExercise();
  } catch (err) {
    console.error(err);
    meta.textContent = "Übungen konnten nicht geladen werden.";
  }
}

function exFeedback(text, cls) {
  const el = $("#ex-feedback");
  el.textContent = text;
  el.className = "trainer-feedback" + (cls ? " " + cls : "");
}

function exProgress() {
  $("#ex-progress").textContent = "Aufgabe " + (ex.idx + 1) + " von " + ex.items.length +
    " · " + ex.solved + " richtig" + (ex.tried > ex.solved ? " · " + (ex.tried - ex.solved) +
    " Fehlversuche" : "");
}

function showExercise() {
  const item = ex.items[ex.idx];
  if (!item) return;
  const board = $("#ex-board");
  if (ex.cg) {
    try { ex.cg.destroy(); } catch (_) { /* egal */ }
    ex.cg = null;
  }
  board.innerHTML = "";
  board.className = "trainer-board";
  ex.chess = new Chess(item.fen);
  ex.done = false;
  const turn = ex.chess.turn() === "w" ? "white" : "black";
  const dests = new Map();
  for (const m of ex.chess.moves({ verbose: true })) {
    if (!dests.has(m.from)) dests.set(m.from, []);
    dests.get(m.from).push(m.to);
  }
  ex.cg = Chessground(board, {
    fen: item.fen,
    orientation: turn,
    coordinates: true,
    viewOnly: false,
    movable: {
      free: false,
      color: turn,
      dests,
      showDests: true,
      events: { after: onExerciseMove },
    },
    draggable: { enabled: true, showGhost: true },
    selectable: { enabled: true },
  });
  const kind = item.kind === "mate" ? "Matt setzen" : "Vorteil halten";
  $("#ex-meta").innerHTML = "<b>" + esc(kind) + "</b> · " + esc(item.label) +
    " · " + (turn === "white" ? "Weiß" : "Schwarz") + " am Zug · " + partieLink(item.link, "Partie");
  exFeedback("", "");
  exProgress();
}

function onExerciseMove(orig, dest) {
  const item = ex.items[ex.idx];
  if (!item || ex.done) return;
  let move = null;
  for (const promo of [undefined, "q", "r", "b", "n"]) {
    try {
      move = ex.chess.move({ from: orig, to: dest, promotion: promo });
    } catch (_) {
      move = null;
    }
    if (move) break;
  }
  if (!move) {
    ex.cg.set({ fen: item.fen });
    return;
  }
  ex.tried += 1;
  const uci = orig + dest + (move.promotion || "");
  const best = String(item.uci || "");
  const sameSquare = best.slice(0, 4) === orig + dest;
  if (uci === best || (sameSquare && best.length === 4)) {
    ex.done = true;
    ex.solved += 1;
    exFeedback("Richtig – das ist der Engine-Zug (" + move.san + ").", "ok");
    ex.cg.set({ movable: { color: undefined, dests: new Map() } });
  } else {
    ex.chess.undo();
    exFeedback("Nicht der beste Zug. Noch einmal versuchen oder die Lösung zeigen.", "bad");
    setTimeout(() => {
      if (!ex.done) ex.cg.set({ fen: item.fen });
    }, 450);
  }
  exProgress();
}

function showExerciseSolution() {
  const item = ex.items[ex.idx];
  if (!item || ex.done) return;
  const best = String(item.uci || "");
  const from = best.slice(0, 2);
  const to = best.slice(2, 4);
  const promo = best[4] || "q";
  let san = best;
  try {
    const probe = new Chess(item.fen);
    const mv = probe.move({ from, to, promotion: promo });
    if (mv) san = mv.san;
  } catch (_) { /* egal */ }
  ex.done = true;
  exFeedback("Lösung: " + san + " – dieser Zug hält die Stellung.", "info");
  ex.cg.set({ movable: { color: undefined, dests: new Map() } });
  try { ex.cg.move(from, to); } catch (_) { /* egal */ }
  exProgress();
}

$("#btn-ex-show").addEventListener("click", showExerciseSolution);
$("#btn-ex-next").addEventListener("click", () => {
  if (!ex.items.length) return;
  ex.idx = (ex.idx + 1) % ex.items.length;
  showExercise();
});

/* ---------- Engine ---------- */
let engineMode = null;

/** Laufenden Modus an den beiden Analyse-Knöpfen sichtbar machen. */
function setEngineButtons(mode) {
  engineMode = mode;
  const quick = $("#btn-quick");
  const deep = $("#btn-deep");
  if (!quick || !deep) return;
  const running = Boolean(mode);
  quick.classList.toggle("is-running", mode === "quick");
  deep.classList.toggle("is-running", mode === "deep");
  quick.disabled = running;
  deep.disabled = running;
  quick.textContent = mode === "quick" ? "Schnell-Analyse läuft …" : "Schnell-Analyse";
  deep.textContent = mode === "deep" ? "Tiefe Analyse läuft …" : "Tiefe Analyse";
}

function renderCustomEngine(custom) {
  const el = $("#engine-custom-status");
  if (!el) return;
  if (custom && custom.meta) {
    const kind = custom.meta.kind === "single" ? "Einzeldatei" : "JS + WASM";
    el.textContent = "Gespeichert: " + custom.meta.name + " · " + kind + " · " +
      fmtBytes(custom.meta.js_size + custom.meta.wasm_size) +
      (custom.source === "custom" ? " · aktiv" : " · derzeit nicht aktiv");
  } else {
    el.textContent = "Noch keine eigene Engine gespeichert.";
  }
}

async function loadEngine() {
  const s = await api("/api/settings");
  $("#engine-depth").value = s.engine_depth;
  $("#engine-seconds").value = s.engine_seconds;
  $("#engine-hash").value = s.engine_hash;
  $("#engine-threads").value = s.engine_threads;
  try {
    const info = await api("/api/local/info");
    const el = $("#engine-cache-info");
    if (el) {
      el.textContent = info.evals
        ? "Engine-Cache: " + info.evals + " Stellungen sind bereits bewertet und gespeichert " +
          "(in der Datenbank, also inklusive Backup). Ein neuer Lauf prüft nur, was noch fehlt."
        : "Engine-Cache ist leer. Beim ersten Lauf werden nur neue Stellungen bewertet – danach " +
          "findet die App sie in der Datenbank wieder.";
    }
  } catch (e) {
    console.error(e);
  }
  try {
    const custom = await api("/api/engine/custom");
    $("#engine-source").value = custom.source === "custom" ? "custom" : "builtin";
    renderCustomEngine(custom);
  } catch (e) {
    console.error(e);
  }
  pollEngineStatus();
}

$("#btn-save-engine").addEventListener("click", async () => {
  await api("/api/settings", { method: "POST", body: { settings: {
    engine_threads: $("#engine-threads").value,
    engine_hash: $("#engine-hash").value,
    engine_depth: $("#engine-depth").value,
    engine_seconds: $("#engine-seconds").value,
  } } });
  alert("Gespeichert.");
});

$("#btn-test").addEventListener("click", async () => {
  $("#engine-test-result").textContent = "Teste Engine …";
  const r = await api("/api/engine/test");
  $("#engine-test-result").textContent = r.ok
    ? "Engine erkannt: " + r.name
    : "Fehler: " + r.error;
});

$("#engine-source").addEventListener("change", async () => {
  const source = $("#engine-source").value;
  const r = await api("/api/engine/source", { method: "POST", body: { source } });
  if (!r.ok) {
    $("#engine-custom-status").textContent = r.error || "Wechsel nicht möglich.";
    $("#engine-source").value = "builtin";
    return;
  }
  const custom = await api("/api/engine/custom");
  renderCustomEngine(custom);
  $("#engine-test-result").textContent = "Teste Engine …";
  const t = await api("/api/engine/test");
  $("#engine-test-result").textContent = t.ok
    ? "Aktive Engine: " + t.name
    : "Engine antwortet nicht: " + t.error;
});

$("#btn-engine-upload").addEventListener("click", async () => {
  const jsFile = $("#engine-js-file").files[0];
  const wasmFile = $("#engine-wasm-file").files[0];
  const single = $("#engine-single-file").checked;
  const st = $("#engine-custom-status");
  if (!jsFile) {
    st.textContent = "Bitte zuerst die Engine-JS-Datei auswählen.";
    return;
  }
  if (!single && !wasmFile) {
    st.textContent = "Bitte die WASM-Datei auswählen – oder „WASM ist in der .js enthalten“ anhaken.";
    return;
  }
  st.textContent = "Lese Dateien …";
  try {
    const js = await db.readFileBytes(jsFile);
    const wasm = single ? null : await db.readFileBytes(wasmFile);
    st.textContent = "Speichere " + fmtBytes(js.byteLength + (wasm ? wasm.byteLength : 0)) +
      " im Browser und teste die Engine …";
    const r = await api("/api/engine/custom", {
      method: "POST",
      body: { js, wasm, name: jsFile.name, kind: single ? "single" : "pair" },
    });
    if (!r.ok) {
      st.textContent = "Fehler: " + (r.error || "unbekannt");
      return;
    }
    $("#engine-source").value = "custom";
    const custom = await api("/api/engine/custom");
    renderCustomEngine(custom);
    st.textContent += r.test && r.test.ok
      ? "  ✔ Engine läuft: " + r.test.name
      : "  ✖ Engine antwortet nicht: " + ((r.test && r.test.error) || "unbekannt") +
        " – die Dateien bleiben gespeichert, du kannst es mit einem anderen Build erneut versuchen.";
  } catch (e) {
    console.error(e);
    st.textContent = "Fehler: " + e;
  }
});

$("#btn-engine-remove").addEventListener("click", async () => {
  const st = $("#engine-custom-status");
  if (!confirm("Eigene Engine-Dateien aus dem Browser löschen und wieder die mitgelieferte Engine nutzen?")) {
    return;
  }
  await api("/api/engine/custom", { method: "DELETE" });
  $("#engine-source").value = "builtin";
  $("#engine-js-file").value = "";
  $("#engine-wasm-file").value = "";
  $("#engine-single-file").checked = false;
  st.textContent = "Eigene Engine entfernt – es gilt wieder die mitgelieferte Engine.";
  $("#engine-test-result").textContent = "";
});

$("#btn-quick").addEventListener("click", () => runAnalysis("quick"));
$("#btn-deep").addEventListener("click", () => runAnalysis("deep"));
$("#btn-stop-eng").addEventListener("click", async () => {
  stopEnginePoll();
  const r = await api("/api/engine/stop", { method: "POST" });
  setEngineButtons(null);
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
  setEngineButtons(mode);
  const r = await api("/api/engine/analyze", { method: "POST", body: { mode } });
  if (!r.ok) {
    setEngineButtons(null);
    $("#engine-progress").textContent = "";
    alert(r.error);
    return;
  }
  if (!r.queued) {
    setEngineButtons(null);
    $("#engine-progress").textContent = "Alles bereits analysiert – keine neuen Stellungen.";
    loadTraining(false);
    loadDashboard();
    return;
  }
  $("#engine-progress").textContent = "Analysiere … " + r.queued + " Stellungen";
  pollEngineStatus();
}

let enginePoll = null;

function stopEnginePoll() {
  if (enginePoll) {
    clearInterval(enginePoll);
    enginePoll = null;
  }
}

/* Status abfragen; haengt sich an eine laufende Analyse an. */
async function pollEngineStatus() {
  stopEnginePoll();
  let active = true;
  const tick = async () => {
    if (!active) return;
    let s;
    try {
      s = await api("/api/engine/status");
    } catch (e) {
      return;
    }
    if (s.state === "running") {
      if (!engineMode && s.mode) setEngineButtons(s.mode);
      $("#engine-progress").textContent = "Analysiere… " + s.done + " / " + s.total +
        (s.eta_s ? " (" + fmtDur(s.eta_s) + " übrig)" : "");
      return;
    }
    active = false;
    stopEnginePoll();
    setEngineButtons(null);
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

/* ---------- Einstellungen & Fetch ---------- */
async function loadSettings() {
  const s = await api("/api/settings");
  $("#set-username").value = s.username || "";
  $("#set-username-lichess").value = s.username_lichess || "";
  $("#set-username-chesscom").value = s.username_chesscom || "";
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
  $("#set-lichess-token").placeholder = s.lichess_token_set === "true"
    ? "Token gesetzt (leer = unverändert)"
    : "lip_… (leer = unverändert)";
  $("#set-study-visibility").value = s.study_visibility || "unlisted";
  $("#lichess-token-state").textContent = s.lichess_token_set === "true"
    ? "Token ist in der lokalen Datenbank dieses Browsers hinterlegt und wird nicht angezeigt."
    : "Kein Token hinterlegt – Studien können nur als PGN exportiert werden.";
}

$("#btn-save-settings").addEventListener("click", async () => {
  await api("/api/settings", { method: "POST", body: { settings: {
    username: $("#set-username").value.trim(),
    username_lichess: $("#set-username-lichess").value.trim(),
    username_chesscom: $("#set-username-chesscom").value.trim(),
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
  } } });
  alert("Gespeichert.");
  loadDashboard();
});

function tokenStateHtml(r) {
  if (!r) return "";
  if (!r.ok) {
    return '<span class="token-state-bad">✕ ' + esc(r.error || "Token ungültig.") + "</span>";
  }
  const who = r.user_id ? " (" + esc(r.user_id) + ")" : "";
  if (!r.study_write) {
    return '<span class="token-state-warn">⚠ Token gültig' + who +
      ", aber der Scope <code>study:write</code> fehlt (vorhanden: " +
      esc((r.scopes || []).join(", ") || "keine") + "). Ohne ihn kann die App keine Studien anlegen.</span>";
  }
  return '<span class="token-state-ok">✓ Token gültig' + who +
    " · Scope <code>study:write</code> vorhanden · nur lokal gespeichert.</span>";
}

$("#btn-save-lichess").addEventListener("click", async () => {
  const state = $("#lichess-token-state");
  const settings = { study_visibility: $("#set-study-visibility").value };
  const tokenValue = $("#set-lichess-token").value.trim();
  if (tokenValue) settings.lichess_token = tokenValue;
  state.textContent = "Speichere …";
  try {
    const res = await api("/api/settings", { method: "POST", body: { settings } });
    $("#set-lichess-token").value = "";
    await loadSettings();
    if (!tokenValue) {
      state.innerHTML = '<span class="token-state-ok">✓ Sichtbarkeit gespeichert.</span>';
    } else if (res && res.token_check) {
      state.innerHTML = tokenStateHtml(res.token_check);
    } else {
      state.innerHTML = '<span class="token-state-ok">✓ Token lokal gespeichert.</span>';
    }
    loadDashboard();
  } catch (e) {
    state.innerHTML = '<span class="token-state-bad">✕ ' + esc(e.message || e) + "</span>";
  }
});

$("#btn-test-token").addEventListener("click", async () => {
  const state = $("#lichess-token-state");
  state.textContent = "Prüfe Token bei lichess.org …";
  try {
    const r = await api("/api/lichess/token/test", { method: "POST" });
    state.innerHTML = tokenStateHtml(r);
  } catch (e) {
    state.innerHTML = '<span class="token-state-bad">✕ ' + esc(e.message || e) + "</span>";
  }
});

$("#btn-clear-token").addEventListener("click", async () => {
  if (!confirm("Lichess-Token wirklich löschen?")) return;
  await api("/api/settings", { method: "POST", body: { settings: {}, clear_token: true } });
  await loadSettings();
  $("#lichess-token-state").innerHTML = '<span class="token-state-ok">✓ Token gelöscht.</span>';
  loadDashboard();
});

$("#btn-fetch").addEventListener("click", async () => {
  const btn = $("#btn-fetch");
  btn.disabled = true;
  await api("/api/fetch", { method: "POST" });
  const p = setInterval(async () => {
    const s = await api("/api/fetch/status");
    $("#fetch-status").innerHTML = "<b>" + esc(s.message) + "</b>" +
      (s.total ? ' <span class="muted">(' + s.done + "/" + s.total + ")</span>" : "");
    if (s.state === "done" || s.state === "error") {
      clearInterval(p);
      btn.disabled = false;
      invalidateAll();
      loadDashboard();
      loadLocalInfo();
    }
  }, 800);
});

/* ---------- Lokale Daten ---------- */
async function loadLocalInfo() {
  const info = await api("/api/local/info");
  $("#local-size").textContent = fmtBytes(info.bytes);
  const saved = info.saved_at
    ? "zuletzt gespeichert " + new Date(info.saved_at).toLocaleTimeString("de-DE")
    : "wird gespeichert …";
  $("#local-saved").textContent = saved;
  $("#local-counts").textContent = info.games + " / " + info.evals;
  $("#local-persist").textContent = info.persisted ? "dauerhaft" : "temporär";
  if (info.storage) {
    $("#local-quota").textContent = fmtBytes(info.storage.usage) + " von " +
      fmtBytes(info.storage.quota) + " belegt";
  } else {
    $("#local-quota").textContent = "Speicherquote unbekannt";
  }
}

function fmtBytes(n) {
  if (!n) return "0 B";
  if (n < 1024) return n + " B";
  if (n < 1024 * 1024) return (n / 1024).toFixed(1) + " KB";
  return (n / (1024 * 1024)).toFixed(1) + " MB";
}

$("#btn-db-export").addEventListener("click", () => downloadBackup($("#local-status")));

async function downloadBackup(statusEl) {
  const st = statusEl || $("#local-status");
  try {
    await db.flush();
    const box = $("#backup-include-token");
    const includeToken = box ? box.checked : true;
    const bytes = db.exportBytes({ includeToken });
    const blob = new Blob([bytes], { type: "application/vnd.sqlite3" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    const day = new Date().toISOString().slice(0, 10);
    a.href = url;
    a.download = "partie-check-" + day + ".db";
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
    db.setSetting("last_backup_at", String(Date.now()));
    if (st) {
      st.textContent = "Backup erstellt (" + fmtBytes(blob.size) + ")" +
        (includeToken ? ", inklusive Lichess-Token." : ", ohne Lichess-Token.");
    }
    const hint = $("#backup-hint");
    if (hint) hint.hidden = true;
  } catch (e) {
    if (st) st.innerHTML = '<span class="x-red">✕</span> ' + esc(e);
  }
}

$("#btn-backup-hint").addEventListener("click", () => downloadBackup($("#backup-hint-status")));

$("#btn-db-import").addEventListener("click", () => $("#db-file").click());
$("#db-file").addEventListener("change", async (event) => {
  const file = event.target.files && event.target.files[0];
  if (!file) return;
  const st = $("#local-status");
  if (!confirm("Die aktuelle Browser-Datenbank wird durch „" + file.name + "“ ersetzt. Fortfahren?")) {
    event.target.value = "";
    return;
  }
  st.textContent = "Importiere Datenbank …";
  try {
    const bytes = await db.readFileBytes(file);
    const info = await db.importBytes(bytes);
    invalidateAll();
    st.textContent = "Importiert: " + info.games + " Partien, " + info.evals +
      " Evals (" + fmtBytes(info.bytes) + ").";
    await loadLocalInfo();
    loadDashboard();
  } catch (e) {
    st.innerHTML = '<span class="x-red">✕</span> ' + esc(e.message || e);
  } finally {
    event.target.value = "";
  }
});

$("#btn-persist").addEventListener("click", async () => {
  const granted = await db.requestPersistence();
  if (granted) {
    $("#local-status").textContent = "Speicher ist jetzt als dauerhaft markiert.";
  } else {
    $("#local-status").textContent = "Der Browser hat keinen dauerhaften Speicher zugesagt. " +
      "Hilfe darunter aufklappen: dort steht je Browser, welche Einstellung das Löschen beim " +
      "Schließen verhindert. Ein Backup bleibt wichtig.";
    const help = $("#persist-help");
    if (help) {
      help.open = true;
      help.scrollIntoView({ block: "nearest" });
    }
  }
  await loadLocalInfo();
});

$("#btn-db-reset").addEventListener("click", async () => {
  if (!confirm("Wirklich ALLE Partien und Einstellungen in diesem Browser löschen?")) return;
  if (!confirm("Letzte Warnung: Ohne Backup sind die Daten endgültig weg. Fortfahren?")) return;
  await api("/api/local/reset", { method: "POST" });
  $("#local-status").textContent = "Datenbank geleert.";
  await loadLocalInfo();
  loadDashboard();
});

/* ---------- Init ---------- */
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

async function init() {
  await db.initDb();
  db.installAutoFlush();
  try {
    await db.requestPersistence();
  } catch (_) { /* optional */ }

  window.addEventListener("hashchange", () => {
    const name = location.hash.replace("#", "");
    if (name && document.getElementById("tab-" + name)) activateTab(name);
  });

  const start = location.hash.replace("#", "");
  if (start && document.getElementById("tab-" + start)) {
    activateTab(start);
  } else {
    loadDashboard();
  }
}

init().catch((err) => {
  console.error(err);
  document.body.insertAdjacentHTML("afterbegin",
    '<div class="notice"><span class="x-red">✕</span> Start fehlgeschlagen: ' + esc(err.message || err) + "</div>");
});
