/* Konto-Seite: Einrichtung, Registrierung, Anmeldung */
const $ = (sel) => document.querySelector(sel);

const path = window.location.pathname;
let mode = path.indexOf("setup") >= 0 ? "setup"
  : path.indexOf("register") >= 0 ? "register" : "login";
let state = { setup_required: false, registration_allowed: true, users: 0 };

async function jsonApi(url, opts = {}) {
  const res = await fetch(url, {
    headers: { "Content-Type": "application/json" },
    ...opts,
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  let data = {};
  try { data = await res.json(); } catch (_) { data = {}; }
  return { status: res.status, data };
}

function showMessage(text, bad) {
  const el = $("#auth-msg");
  el.textContent = text || "";
  el.className = "auth-msg" + (bad ? " auth-error" : "");
}

function render() {
  const title = $("#auth-title");
  const sub = $("#auth-sub");
  const platformRow = $("#platform-row");
  const confirmRow = $("#confirm-row");
  const password = $("#auth-password");
  const confirm = $("#auth-confirm");
  const submit = $("#auth-submit");
  const switchEl = $("#auth-switch");

  platformRow.hidden = mode !== "register";
  confirmRow.hidden = mode === "login";
  confirm.required = mode !== "login";
  password.autocomplete = mode === "login" ? "current-password" : "new-password";

  if (mode === "setup") {
    title.textContent = "Erste Einrichtung";
    sub.textContent = "Lege das Betreiberkonto an. Es übernimmt die bereits vorhandenen Daten.";
    submit.textContent = "Konto anlegen";
    $("#auth-name").value = $("#auth-name").value || "motte75";
    switchEl.textContent = "";
  } else if (mode === "register") {
    title.textContent = "Konto erstellen";
    sub.textContent = "Danach trägst du deinen Lichess-/Chess.com-Namen ein und lädst deine Partien.";
    submit.textContent = "Registrieren";
    switchEl.innerHTML = 'Schon ein Konto? <a href="/login">Anmelden</a>';
  } else {
    title.textContent = "Anmelden";
    sub.textContent = "Melde dich an, um deine eigenen Partien zu sehen.";
    submit.textContent = "Anmelden";
    switchEl.innerHTML = state.registration_allowed
      ? 'Noch kein Konto? <a href="/register">Registrieren</a>'
      : "Die Registrierung ist auf diesem Server deaktiviert.";
  }
}

async function init() {
  const { data } = await jsonApi("/api/auth/state");
  state = Object.assign(state, data || {});

  if (state.setup_required && mode !== "setup") { window.location.href = "/setup"; return; }
  if (!state.setup_required && mode === "setup") { window.location.href = "/login"; return; }
  if (mode === "register" && !state.registration_allowed) { window.location.href = "/login"; return; }

  // Bereits angemeldet? Dann direkt in die App. (Bei der Ersteinrichtung
  // kann es noch keine Sitzung geben.)
  if (!state.setup_required) {
    const me = await jsonApi("/api/auth/me");
    if (me.status === 200) { window.location.href = "/"; return; }
  }

  render();
}

$("#auth-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const name = $("#auth-name").value.trim();
  const password = $("#auth-password").value;
  const confirm = $("#auth-confirm").value;
  const platform = $("#auth-platform").value.trim();

  if (!name || !password) { showMessage("Bitte Nutzername und Passwort eingeben.", true); return; }
  if (mode !== "login") {
    if (password.length < 8) { showMessage("Das Passwort braucht mindestens 8 Zeichen.", true); return; }
    if (password !== confirm) { showMessage("Die Passwörter stimmen nicht überein.", true); return; }
  }

  const submit = $("#auth-submit");
  submit.disabled = true;
  showMessage("Bitte warten …", false);
  const url = mode === "setup" ? "/api/auth/setup"
    : mode === "register" ? "/api/auth/register" : "/api/auth/login";
  const body = mode === "login"
    ? { name, password }
    : { name, password, platform: platform || null };

  try {
    const { data } = await jsonApi(url, { method: "POST", body });
    if (data && data.ok) { window.location.href = "/"; return; }
    showMessage((data && data.error) || "Das hat nicht funktioniert.", true);
  } catch (e) {
    showMessage("Server nicht erreichbar. Bitte erneut versuchen.", true);
  } finally {
    submit.disabled = false;
  }
});

init();
