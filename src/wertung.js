/**
 * Turnierleistung, FIDE-Erstwertung und DWZ - Portierung von legacy/python/services/wertung.py.
 *
 * DWZ: Wertungsordnung des DSB, gueltig ab 8. Juni 2026.
 * FIDE: Rating Regulations, gueltig ab 1. Maerz 2024 (Aenderung 1. Oktober 2025).
 */
import { pyRound, roundHalfUp } from "./util.js";

const SIGMA = 200 * Math.SQRT2; // Normalverteilungsmodell (~282,84)

/** Eine gewertete Partie: Gegnerwertung und eigener Punkt (1 / 0.5 / 0). */
export class Game {
  constructor(opp, score) {
    this.opp = opp;
    this.score = score;
  }
}

// --- Parameter ------------------------------------------------------------
export const FIDE_FLOOR = 1400;
export const FIDE_MAX_INITIAL = 2200;
export const FIDE_HYPO_OPP = 1800.0;
export const FIDE_MIN_GAMES = 5;
export const DWZ_FLOOR = 1100;
export const DWZ_MIN_GAMES = 5;
export const DWZ_MIN_POINTS = 0.5;
const K_MAX = 80.0;

/* ---------------------------------------------------- Normalverteilung */

/** Komplementaere Fehlerfunktion (Numerical Recipes, ~1e-7 relativ). */
function erfc(x) {
  const z = Math.abs(x);
  const t = 2 / (2 + z);
  const ty = 4 * t - 2;
  const cof = [
    -1.3026537197817094, 6.4196979235649026e-1, 1.9476473204185836e-2,
    -9.561514786808631e-3, -9.46595344482036e-4, 3.66839497852761e-4,
    4.2523324806907e-5, -2.0278578112534e-5, -1.624290004647e-6,
    1.30365583558e-6, 1.5626441722e-8, -8.5238095915e-8,
    6.529054439e-9, 5.059343495e-9, -9.91364156e-10,
    -2.27365122e-10, 9.6467911e-11, 2.394038e-12,
    -6.886027e-12, 8.94487e-13, 3.13092e-13,
    -1.12708e-13, 3.81e-16, 7.106e-15,
  ];
  let d = 0;
  let dd = 0;
  for (let j = cof.length - 1; j > 0; j--) {
    const tmp = d;
    d = ty * d - dd + cof[j];
    dd = tmp;
  }
  const res = t * Math.exp(-z * z + 0.5 * (cof[0] + ty * d) - dd);
  return x >= 0 ? res : 2 - res;
}

function normalCdf(z) {
  return 0.5 * erfc(-z / Math.SQRT2);
}

/** Inverse Normalverteilung (Acklam-Approximation, ~1e-9). */
function normalInv(p) {
  if (p <= 0) return -Infinity;
  if (p >= 1) return Infinity;
  const a = [-3.969683028665376e1, 2.209460984245205e2, -2.759285104469687e2,
    1.38357751867269e2, -3.066479806614716e1, 2.506628277459239];
  const b = [-5.447609879822406e1, 1.615858368580409e2, -1.556989798598866e2,
    6.680131188771972e1, -1.328068155288572e1];
  const c = [-7.784894002430293e-3, -3.223964580411365e-1, -2.400758277161838,
    -2.549732539343734, 4.374664141464968, 2.938163982698783];
  const d = [7.784695709041462e-3, 3.224671290700398e-1, 2.445134137142996,
    3.754408661907416];
  const plow = 0.02425;
  const phigh = 1 - plow;
  let q;
  let r;
  let x;
  if (p < plow) {
    q = Math.sqrt(-2 * Math.log(p));
    x = (((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) /
      ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1);
  } else if (p <= phigh) {
    q = p - 0.5;
    r = q * q;
    x = (((((a[0] * r + a[1]) * r + a[2]) * r + a[3]) * r + a[4]) * r + a[5]) * q /
      (((((b[0] * r + b[1]) * r + b[2]) * r + b[3]) * r + b[4]) * r + 1);
  } else {
    q = Math.sqrt(-2 * Math.log(1 - p));
    x = -(((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) /
      ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1);
  }
  return x;
}

/** Gewinnerwartung P(D), D = own - opp. */
export function expected(own, opp) {
  return normalCdf((own - opp) / SIGMA);
}

const points = (games) => games.reduce((s, g) => s + g.score, 0);
const avgOpp = (games) => games.reduce((s, g) => s + g.opp, 0) / games.length;

/* ---------------------------------------------------- Turnierleistung */

export function fidePerformance(games) {
  const p = points(games) / games.length;
  const dp = p >= 1 ? 800 : p <= 0 ? -800 : SIGMA * normalInv(p);
  return avgOpp(games) + Math.max(-800, Math.min(800, dp));
}

export function dwzPerformance(games) {
  let pts = points(games);
  if (pts <= 0) return null;
  const gs = games.slice();
  if (pts >= gs.length) {
    gs.push({ opp: avgOpp(games), score: 0.5 });
    pts += 0.5;
  }
  let lo = -2000;
  let hi = 6000;
  for (let i = 0; i < 80; i++) {
    const mid = (lo + hi) / 2;
    if (gs.reduce((s, g) => s + expected(mid, g.opp), 0) < pts) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}

/* ---------------------------------------------------- FIDE-Erstwertung */

export function fideInitial(games) {
  const n = games.length;
  const pts = points(games);
  if (n < FIDE_MIN_GAMES) {
    return { status: "zu wenige Partien", need: FIDE_MIN_GAMES - n, points: pts };
  }
  if (pts <= 0) return { status: "keine Punkte", points: pts };

  const ra = (games.reduce((s, g) => s + g.opp, 0) + 2 * FIDE_HYPO_OPP) / (n + 2);
  const p = (pts + 1.0) / (n + 2); // zwei fiktive Remis = ein Punkt
  const dp = Math.max(-800, Math.min(800, SIGMA * normalInv(p)));
  const ru = Math.trunc(Math.min(FIDE_MAX_INITIAL, roundHalfUp(ra + dp)));
  return {
    status: ru >= FIDE_FLOOR ? "veröffentlicht" : `unter Untergrenze ${FIDE_FLOOR}: wird nicht veröffentlicht`,
    published: ru >= FIDE_FLOOR,
    initial: ru,
    performance: Math.trunc(roundHalfUp(fidePerformance(games))),
    ra: pyRound(ra, 1),
    p: pyRound(p, 4),
    dp: Math.trunc(roundHalfUp(dp)),
    games: n,
    points: pts,
  };
}

/* --------------------------------------------------------------- DWZ */

export function dwzFirst(games) {
  const n = games.length;
  const pts = points(games);
  if (n < DWZ_MIN_GAMES || pts < DWZ_MIN_POINTS) {
    return {
      status: "keine Erst-DWZ",
      grund: `mind. ${DWZ_MIN_GAMES} Partien und ${DWZ_MIN_POINTS} Punkte nötig`,
    };
  }
  const ri = Math.max(0, dwzPerformance(games));
  let r1;
  if (ri < 1100) r1 = 1100 + (9 * 0.08 * ri) / 11;
  else if (ri < 2000) r1 = ri + 0.08 * (2000 - ri);
  else r1 = ri;
  return {
    status: "ok",
    leistung: Math.trunc(roundHalfUp(ri)),
    erst_dwz: Math.max(DWZ_FLOOR, Math.trunc(roundHalfUp(r1))),
  };
}

const K0 = {
  jung: [60, 60, 48, 46, 44, 42, 40, 38, 36, 34, 32],
  alt: [60, 60, 44, 42, 40, 38, 36, 34, 32, 30, 28],
  stark: [60, 60, 41, 39, 37, 35, 33, 31, 29, 27, 25],
};

export function dwzK(dwz, index, age, w, we) {
  let row;
  if (age <= 25) row = dwz >= 2200 ? K0.stark : K0.jung;
  else row = dwz >= 2000 ? K0.stark : K0.alt;
  const k0 = row[Math.min(Math.max(index, 1), 11) - 1];
  let a = 0;
  if (w >= we) {
    if (age <= 20 && dwz < 2000) a = (2000 - dwz) / 30;
    else if (age >= 21 && dwz < 1600) a = 4.0;
  }
  const b = w < we && dwz < 1600 ? (dwz + 800) / 2400 : 1.0;
  return Math.min(K_MAX, roundHalfUp(k0 * b + a, 1));
}

export function dwzUpdate(dwz, index, age, games) {
  const w = points(games);
  const we = games.reduce((s, g) => s + expected(dwz, g.opp), 0);
  const k = dwzK(dwz, index, age, w, we);
  const rn = Math.max(DWZ_FLOOR, Math.trunc(roundHalfUp(dwz + k * (w - we))));
  return {
    punkte: w,
    erwartung: pyRound(we, 3),
    K: k,
    neue_dwz: rn,
    index: index + 1,
  };
}

/* ------------------------------------- Persoenliche Plattform-Kalibrierung */

export const T_FIDE_EST = 800;
export const PLATFORM_ANCHOR = { lichess: 952, chesscom: 437 };
const BAND_BASE = 250;
const BAND_GROWTH = 0.1;

export function personalFide(rating, source, target = T_FIDE_EST, slope = 1.0, anchor = null) {
  const ref = anchor === null || anchor === undefined ? PLATFORM_ANCHOR[source] : Number(anchor);
  const est = target + slope * (rating - ref);
  const band = BAND_BASE + BAND_GROWTH * Math.abs(rating - ref);
  return {
    estimate: Math.trunc(roundHalfUp(est)),
    low: Math.trunc(roundHalfUp(est - band)),
    high: Math.trunc(roundHalfUp(est + band)),
    official: false,
    label: "interne Schätzung, nicht FIDE-fähig",
  };
}

export function personalFideSettings(rating, source, settings) {
  const num = (value, fallback) => {
    const n = Number(String(value ?? "").trim());
    return Number.isFinite(n) && String(value ?? "").trim() !== "" ? n : fallback;
  };
  const target = num(settings.t_fide_est, T_FIDE_EST);
  let anchor = num(settings["anchor_" + source], null);
  if (anchor === null) anchor = num(settings["current_" + source + "_rapid"], null);

  const out = personalFide(rating, source, target, 1.0, anchor);
  out.target = pyRound(target, 1);
  out.anchor = pyRound(anchor === null ? PLATFORM_ANCHOR[source] : anchor, 1);
  return out;
}
