/** Einstellungen: gleiche Schluessel und Vorgaben wie legacy/python/services/storage.py. */

export const BOOL_KEYS = ["lichess_enabled", "chesscom_enabled", "combine_sources", "youth"];

export const DEFAULTS = {
  // Kein Standard-Nutzername: ohne Eingabe wird nichts geladen.
  username: "",
  // Optional getrennte Namen, falls sie auf den Plattformen abweichen.
  // Leer = es gilt `username`.
  username_lichess: "",
  username_chesscom: "",
  lichess_enabled: "true",
  chesscom_enabled: "true",
  combine_sources: "false",
  lichess_offset: "-120",
  chesscom_offset: "-150",
  offset_slope: "40",
  lichess_uncertainty: "150",
  chesscom_uncertainty: "200",
  start_rating: "",
  k40_games: "30",
  youth: "false",
  lichess_tc: "600+0",
  // Ausgewaehlte Zeitklassen; leer = alte Regel ueber lichess_tc.
  time_classes: '["rapid"]',
  engine_path: "",
  engine_threads: "4",
  engine_hash: "256",
  engine_depth: "12",
  engine_seconds: "0.25",
  // "builtin" = mitgelieferte Stockfish-WASM, "custom" = vom Nutzer geladene Datei
  engine_source: "builtin",
  engine_custom_name: "",
  engine_custom_kind: "pair",
  current_lichess_rapid: "",
  current_chesscom_rapid: "",
  t_fide_est: "800",
  anchor_lichess: "",
  anchor_chesscom: "",
  lichess_token: "",
  study_visibility: "unlisted",
  lichess_studies: "[]",
  // Zeitpunkt des letzten Backups (ms seit 1970), fuer die Erinnerung.
  last_backup_at: "",
};

/** Booleans einheitlich als "true"/"false" speichern. */
export function normalizeSetting(key, value) {
  if (typeof value === "boolean") return value ? "true" : "false";
  if (BOOL_KEYS.includes(key)) {
    const s = String(value).trim().toLowerCase();
    if (["true", "1", "yes", "on"].includes(s)) return "true";
    if (["false", "0", "no", "off", ""].includes(s)) return "false";
  }
  return typeof value === "string" ? value : String(value);
}
