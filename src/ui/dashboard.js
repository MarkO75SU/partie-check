import { $, api, de, esc } from "./base.js";
import { renderFindings } from "./findings.js";
import { goTo } from "./tabs.js";
async function loadDashboard() {
  try {
    const [est, summary, elo, cmp, settings, wertung] = await Promise.all([
      api("/api/estimate"),
      api("/api/games/summary"),
      api("/api/elo"),
      api("/api/vergleich?days=90"),
      api("/api/settings"),
      api("/api/wertung"),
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
    renderDwz(wertung);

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

function renderDwz(w) {
  const box = $("#dwz-detail");
  if (!box) return;
  if (!w || !w.games) {
    box.innerHTML = '<p class="muted small">Noch keine Partien mit Gegner-Rating.</p>';
    return;
  }
  const row = (label, value, hint) =>
    '<div class="est-box"><h3>' + label + '</h3><div class="val">' + value + '</div>' +
    '<div class="method">' + hint + '</div></div>';

  const num = (v) => (v === null || v === undefined ? "–" : de(Math.round(v)));
  let html = "";

  const dwz = w.dwz_first;
  html += row("DWZ (Erstwertung)",
    dwz && dwz.status === "ok" ? de(dwz.erst_dwz) : "–",
    dwz && dwz.status === "ok"
      ? "Leistung " + de(dwz.leistung) + " · Untergrenze 1100"
      : (dwz && (dwz.grund || dwz.status)) || "noch nicht berechenbar");

  html += row("DWZ-Leistung", num(w.dwz_performance),
    "Turnierleistung nach DSB-Formel aus " + w.games + " Partien");

  html += row("FIDE-Turnierleistung", num(w.fide_performance),
    "Gegnerschnitt plus dp");

  const fide = w.fide_initial;
  html += row("FIDE-Erstwertung",
    fide && fide.initial !== undefined ? de(fide.initial) : "–",
    fide && fide.initial !== undefined
      ? (fide.published ? "veröffentlichungsfähig" : fide.status)
      : (fide && (fide.status + (fide.need ? " (" + fide.need + " fehlen)" : ""))) || "noch nicht berechenbar");

  box.innerHTML = html;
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

export { loadDashboard, renderOnboarding };
