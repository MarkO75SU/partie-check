import { Chessground } from "../vendor/chessground.esm.js";
import { $, api, de, esc, fmtDur, cardLinks } from "./base.js";
import { renderFindings } from "./findings.js";
import { loadDashboard } from "./dashboard.js";

/* Zustand der Matthew-Liste (beim Aufteilen der Datei verloren gegangen). */
let mmItems = [];
let mmShown = 0;
const MM_PAGE = 24;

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
    el.innerHTML =
      '<div class="mm-board" id="mm-board-' + idx + '"></div>' +
      '<div class="mm-cap"><b>Matt in ' + it.mate_in + "</b> · Zug " + it.move_no +
      (it.white_to_move ? "." : "…") + "<br>" +
      (it.san ? "Mattzug <code>" + esc(it.san) + "</code>" +
        (it.played_san ? " · gespielt <code>" + esc(it.played_san) + "</code>" : "") + "<br>" : "") +
      (it.color === "white" ? "weiß" : "schwarz") + " gegen " + esc(it.opp || "?") +
      " · " + esc(it.result || "?") + "</div>" +
      '<div class="mm-links">' + cardLinks(it.link) + "</div>";
    grid.appendChild(el);
  });
  next.forEach((it, k) => {
    const el = document.getElementById("mm-board-" + (mmShown + k));
    if (el) {
      try {
        Chessground(el, {
          fen: it.fen,
          orientation: it.color === "black" ? "black" : "white",
          viewOnly: true,
          coordinates: false,
        });
      } catch (_) { /* egal */ }
    }
  });
  mmShown += next.length;
  $("#mm-more").hidden = mmShown >= list.length;
  $("#mm-more").textContent = "Mehr anzeigen (" + mmShown + " / " + list.length + ")";
}

$("#mm-source").addEventListener("change", loadMissedMates);
$("#mm-in").addEventListener("change", () => { if (mmItems.length) renderMissedMates(true); });
$("#mm-more").addEventListener("click", () => renderMissedMates(false));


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


export { loadTraining, loadMissedMates, loadEngine, pollEngineStatus };
