import { $, api, esc } from "./base.js";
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


export {};
