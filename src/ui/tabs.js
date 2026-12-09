/* Tab-Wechsel. Module registrieren ihre Lader, statt sich gegenseitig zu importieren. */

const HASH_ALIASES = {
  impressum: "legal",
  datenschutz: "legal",
  credits: "legal",
};

const loaders = new Map();

/** Lader fuer einen Tab registrieren. */
export function onTab(name, fn) {
  loaders.set(name, fn);
}

/** Hash in Tab-Namen und optionalen Unterabschnitt uebersetzen. */
export function resolveHash(raw = location.hash.replace("#", "")) {
  if (!raw) return null;
  if (HASH_ALIASES[raw]) return { name: HASH_ALIASES[raw], scrollTo: raw };
  if (document.getElementById("tab-" + raw)) return { name: raw, scrollTo: null };
  return null;
}

export function activateTab(name, scrollTo = null) {
  const $ = (sel) => document.querySelector(sel);
  const buttons = document.querySelectorAll(".tab");
  buttons.forEach((x) => {
    x.classList.toggle("active", x.dataset.tab === name);
  });
  document.querySelectorAll(".panel").forEach((x) => x.classList.remove("active"));
  const panel = $("#tab-" + name);
  if (panel) panel.classList.add("active");

  // Auf schmalen Bildschirmen ist die Leiste wischbar: den aktiven Tab einblenden.
  const active = [...buttons].find((x) => x.dataset.tab === name);
  if (active) {
    active.scrollIntoView({ inline: "center", block: "nearest", behavior: "smooth" });
  }

  const hash = "#" + (scrollTo || name);
  if (location.hash !== hash) {
    history.replaceState(null, "", hash);
  }
  if (scrollTo) {
    const target = document.getElementById(scrollTo);
    if (target) {
      setTimeout(() => target.scrollIntoView({ behavior: "smooth", block: "start" }), 80);
    }
  } else {
    window.scrollTo({ top: 0 });
  }

  const loader = loaders.get(name);
  if (loader) loader();
}

/** Wechselt den Tab und springt zu einem Abschnitt (z. B. Token-Anleitung). */
export function goTo(name, hash) {
  activateTab(name, hash ? hash.replace("#", "") : null);
}
