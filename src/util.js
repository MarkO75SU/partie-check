/** Kleine Helfer, die das Verhalten der Python-Version exakt nachbilden. */

const _view = new DataView(new ArrayBuffer(8));

/**
 * Zerlegt eine positive double-Zahl exakt in Mantisse * 2^Exponent.
 * Nur so laesst sich Pythons round() (Rundung des exakten Binaerwerts,
 * ties-to-even) nachbilden - (2.675).toFixed(2) waere "2.67", aber
 * 2.675 * 100 = 267.5 in Gleitkomma und wuerde faelschlich aufrunden.
 */
function decompose(value) {
  _view.setFloat64(0, value);
  const hi = _view.getUint32(0);
  const lo = _view.getUint32(4);
  const expField = (hi >>> 20) & 0x7ff;
  let mant = (BigInt(hi & 0xfffff) << 32n) | BigInt(lo);
  let exp;
  if (expField === 0) {
    exp = -1074;
  } else {
    mant |= 1n << 52n;
    exp = expField - 1075;
  }
  return { mant, exp };
}

/** Ganzzahlige Division mit Rundung zur geraden Zahl (ties-to-even). */
function divHalfEven(num, den) {
  let q = num / den;
  const rem = num % den;
  const twice = rem * 2n;
  if (twice > den || (twice === den && (q & 1n) === 1n)) q += 1n;
  return q;
}

/**
 * Python-`round(value, digits)`: kaufmaennisch? Nein - Python rundet den
 * exakten Binaerwert auf die naechste Dezimalstelle, bei Gleichstand zur
 * geraden Zahl (Banker's Rounding).
 */
export function pyRound(value, digits = 0) {
  const x = Number(value);
  if (!Number.isFinite(x) || x === 0) return x;
  const d = Math.trunc(digits);
  const { mant, exp } = decompose(Math.abs(x));

  let num = mant;
  let den = 1n;
  if (exp >= 0) num <<= BigInt(exp);
  else den <<= BigInt(-exp);
  if (d >= 0) num *= 10n ** BigInt(d);
  else den *= 10n ** BigInt(-d);

  const q = divHalfEven(num, den);
  let out;
  if (d < 0) out = Number(q) * 10 ** -d;
  else out = Number(q) / 10 ** d;
  return x < 0 ? -out : out;
}

/** Formatierung wie Pythons "%.Nf" (z. B. fuer Textbausteine). */
export function pyFixed(value, digits = 0) {
  const r = pyRound(value, digits);
  return Number(r).toFixed(digits);
}

/** Kaufmaennisch runden (0,5 vom Nullpunkt weg) - wie wertung._round_half_up. */
export function roundHalfUp(value, digits = 0) {
  const x = Number(value);
  if (!Number.isFinite(x)) return x;
  const f = 10 ** digits;
  return Math.sign(x) * (Math.floor(Math.abs(x) * f + 0.5) / f);
}

/**
 * Stabiler Fingerabdruck einer Studien-Sammlung (sortierte Partie-IDs).
 * Liegt hier, weil er ohne Datenbank testbar sein soll.
 */
export function studyFingerprint(ids) {
  const text = ids.slice().sort().join("|");
  let hash = 5381;
  for (let i = 0; i < text.length; i++) {
    hash = ((hash * 33) ^ text.charCodeAt(i)) >>> 0;
  }
  return hash.toString(36) + "-" + ids.length.toString(36);
}

export function isTrue(value) {
  return String(value).trim().toLowerCase() === "true";
}

export function toNumber(value, fallback = null) {
  if (value === null || value === undefined) return fallback;
  const s = String(value).trim();
  if (!s) return fallback;
  const n = Number(s);
  return Number.isFinite(n) ? n : fallback;
}

export function toInt(value, fallback = null) {
  const n = toNumber(value, null);
  return n === null ? fallback : Math.trunc(n);
}

/** Chronologisch sortieren wie `ORDER BY played_at, id`. */
export function sortGames(games) {
  return games.slice().sort((a, b) => {
    const ta = a.played_at || 0;
    const tb = b.played_at || 0;
    if (ta !== tb) return ta - tb;
    return String(a.id || "").localeCompare(String(b.id || ""));
  });
}

/** Ereignisschleife freigeben, damit die Oberflaeche waehrend langer Laeufe reagiert. */
export function yieldToUi() {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

export function formatBytes(n) {
  if (!n) return "0 B";
  if (n < 1024) return n + " B";
  if (n < 1024 * 1024) return (n / 1024).toFixed(1) + " KB";
  return (n / (1024 * 1024)).toFixed(1) + " MB";
}

/** Datum als ISO-Tag (YYYY-MM-DD) aus einem Unix-Zeitstempel in Sekunden. */
export function isoDay(ts) {
  if (!ts) return "";
  return new Date(ts * 1000).toISOString().slice(0, 10);
}
