import * as db from "../db.js";
import { invalidateAll } from "../api.js";
import { $, api, de, esc, fmtBytes } from "./base.js";
import { loadDashboard } from "./dashboard.js";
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
  const classes = (() => {
    try { return JSON.parse(s.time_classes || "[]"); } catch (_) { return []; }
  })();
  const picked = classes.length ? classes : ["rapid"];
  for (const name of ["bullet", "blitz", "rapid", "classical", "daily"]) {
    const box = $("#set-tc-" + name);
    if (box) box.checked = picked.includes(name);
  }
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
    time_classes: JSON.stringify(
      ["bullet", "blitz", "rapid", "classical", "daily"]
        .filter((name) => $("#set-tc-" + name)?.checked)
    ) || '["rapid"]',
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

$("#btn-pgn-import").addEventListener("click", () => $("#pgn-file").click());
$("#pgn-file").addEventListener("change", async (event) => {
  const files = [...(event.target.files || [])];
  if (!files.length) return;
  const st = $("#local-status");
  st.textContent = "Lese PGN …";
  try {
    let text = "";
    for (const file of files) text += "\n" + (await file.text());
    const r = await api("/api/local/import-pgn", { method: "POST", body: { text } });
    st.textContent = r.ok
      ? "PGN importiert: " + r.stored + " von " + r.total + " Partien gespeichert" +
        (r.skipped ? " (" + r.skipped + " ohne eigenen Namen übersprungen)" : "") + "."
      : "Fehler: " + r.error;
    await loadLocalInfo();
    loadDashboard();
  } catch (err) {
    st.textContent = "Fehler: " + err;
  } finally {
    event.target.value = "";
  }
});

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


export { loadSettings, loadLocalInfo };
