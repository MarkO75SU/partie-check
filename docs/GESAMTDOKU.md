# Partie-Check – Gesamtdokumentation

Diese Datei erklärt die App vollständig: fachlich (Schach, Elo, DWZ) und technisch (Browser,
SQLite, Engine). Sie richtet sich an Mitentwickelnde, Prüfende und Betreibende. Wer die App
nur benutzen will, braucht sie nicht – dafür gibt es in der App die Seiten „FAQ" und
„Methodik".

**Pflege-Regel (verbindlich):** Jede Änderung an der App wird im selben Arbeitsgang hier
nachgezogen – Dateien (§4), Datenmodell (§5), Formeln (§6), Abläufe (§7), Betrieb (§8),
Begriffe (§9), Architektur (§3). Die App-Seite „Methodik" ist die Kurzfassung für Nutzende
und darf dieser Doku nicht widersprechen.

Stand: Commit `a86f25d`, Dezember 2026.

---

# 1. Was die App ist

Partie-Check ist eine statische Website. Sie

1. lädt Partien von **Lichess** und **Chess.com** über deren öffentliche APIs,
2. speichert sie als **SQLite-Datei im Browser** (IndexedDB),
3. spielt sie mit `chess.js` Zug für Zug **nach**,
4. wertet sie aus: Form, Gegnerstärke, Trainingsmuster,
5. bewertet ausgewählte Stellungen mit **Stockfish als WebAssembly**,
6. schätzt daraus **FIDE-Elo** und **DWZ**.

Es gibt keinen Server, keine Konten, keinen Upload. Alle Berechnungen laufen im Browser.
Vercel liefert nur Dateien aus.

**Wichtig zur Datenhaltung:** Vercel liefert ausschließlich die Dateien der App aus. Partien,
Einstellungen und Engine-Cache liegen in der IndexedDB des jeweiligen Browserprofils – auch
dann, wenn die App unter einer Vercel-Adresse geöffnet wird. „Auf Vercel liegen" heißt also
immer „im Browser unter dieser Adresse", nie „auf dem Server".

**Zwei Seiten, ein Build:**

| Datei | Rolle | JavaScript |
|---|---|---|
| `index.html` | Startseite (was die App macht, Einstieg) | nein |
| `app.html` | die App mit neun Tabs | ja |

**Für wen:** deutschsprachige Vereinsspieler, die ihre Online-Partien ernst nehmen, FIDE/DWZ
im Blick haben und ihre Daten nicht in eine Cloud geben wollen.

---

# 2. Schnellstart (für Leser, die es ausprobieren wollen)

```powershell
npm install
npm run dev        # http://localhost:5173
# oder
start_app.bat      # baut und startet auf http://localhost:4173/app.html
```

Voraussetzung: **Node.js 20 oder neuer**. Python braucht nur, wer den Paritätstest laufen
lässt (§7.3). Nutzende der veröffentlichten Seite brauchen nichts.

---

# 3. Architektur

## 3.1 Überblick

```
                    ┌─────────────────────────────────────────────┐
                    │                 Browser                     │
                    │                                             │
  index.html  ────► │  Startseite (nur CSS)                       │
                    │                                             │
                    │  app.html ──► src/main.js                   │
                    │                 │                           │
                    │                 ├─► src/ui/*      Oberfläche │
                    │                 ├─► src/api.js    Router     │
                    │                 ├─► src/db.js     SQLite     │
                    │                 ├─► src/elo.js    Rechnen    │
                    │                 ├─► src/analyse.js           │
                    │                 ├─► src/wertung.js           │
                    │                 ├─► src/detectors.js         │
                    │                 └─► src/engine.js  Stockfish │
                    │                                             │
                    │   IndexedDB: SQLite-Datei + Engine-Dateien   │
                    └───────────────┬─────────────────────────────┘
                                    │  fetch, nur auf Aktion
                                    ▼
                     lichess.org · api.chess.com
```

Die frühere FastAPI-App ist zerlegt in:

1. **Rechenmodule** (`src/elo.js`, `analyse.js`, `wertung.js`, `detectors.js`) – reine
   Funktionen, kein DOM, kein Netzwerk.
2. **Lokaler Router** (`src/api.js`) – beantwortet die früheren `/api/...`-Pfade im
   Arbeitsspeicher, gibt Objekte zurück.
3. **Persistenz** (`src/db.js`) – SQLite als WASM, Datei als Blob in IndexedDB.

## 3.2 Schichten

| Schicht | Dateien | Darf … |
|---|---|---|
| Darstellung | `src/ui/*`, `src/main.js` | DOM ändern, `api()` rufen |
| Vermittlung | `src/api.js` | Daten holen, Rechenkerne rufen, cachen |
| Rechnen | `elo.js`, `analyse.js`, `wertung.js`, `detectors.js`, `util.js` | nichts außer rechnen |
| Persistenz | `db.js` | IndexedDB/SQLite |
| Außenwelt | `fetcher.js`, `engine.js`, `export.js` | Netzwerk/Worker |

Die Oberfläche kennt nur `base.js` (Helfer) und `api()`. Dadurch lässt sich die UI austauschen,
ohne Rechenlogik anzufassen.

## 3.3 Datenfluss einer Auswertung

```
Klick "Dashboard"
  → ui/dashboard.js  loadDashboard()
  → api("/api/vergleich?days=90")
  → api.js handle() → cachedGames() → db.getGames()
  → analyse.js compare()        (rein, kein IO)
  → Objekt zurück → Karten füllen, Chart.js zeichnet
```

## 3.4 Caching

`cachedGames()` hält die Partien im Speicher. Signaturen entscheiden, was verworfen wird:

| Signatur | Inhalt | Wirkung bei Änderung |
|---|---|---|
| `dataState()` | Anzahl Partien + jüngste Partie | alles neu laden |
| `replaySignature()` | Nutzernamen + Zeitklassen | Nachspiel-Cache verwerfen |
| `settingsSignature()` | alle übrigen Einstellungen | nur abgeleitete Werte verwerfen |
| `gameSignature()` | `dataState` + `replaySignature` | abgeleitete Auswertung neu |
| `evalSignature()` | `gameSignature` + Anzahl Bewertungen | nur die Engine-Befunde neu |

Die letzten beiden trennen, was von der Engine abhängt, von dem, was nur von den Partien
abhängt. Ein Engine-Lauf macht deshalb nur die Bewertungsbefunde ungültig – das
Nachspielen bleibt gültig (siehe §3.5).

## 3.5 Nachspiel-Cache

`detectors.js` spielt jede Partie einmal mit `chess.js` nach und merkt sich Farbe, eigene Züge,
FENs, Materialverluste, Mattszenarien und Zeitnot. Das kostet ~10 ms je Partie (3.000 Partien
≈ 30 s). Deshalb:

- `warmReplay()` arbeitet in 20er-Blöcken und gibt zwischendurch an den Browser ab,
- `ensureReplay()` verhindert **parallele** Durchläufe (Promise-Guard),
- die Ergebnisse werden zusätzlich in IndexedDB gespeichert (`derived`): Befunde,
  Auffälligkeiten je Partie und ein **Digest je Partie** – eigene FENs, eigene Züge,
  Sieg-Flag. `digestFor()` ersetzt beim Auswerten `replayCached()`: Liegt ein Digest vor,
  brauchen die Engine-Befunde kein `chess.js` mehr,
- **zwei Signaturen** (§3.4): Passt `gameSignature`, startet die App mit Befunden und
  Digests. Passt `evalSignature` nicht mehr (neue Engine-Bewertungen), werden nur die
  verpassten Matts und verspielten Gewinnstellungen aus den Digests neu berechnet –
  Millisekunden statt 37 s Nachspielen,
- gemessen: erster Lauf 37,9 s, Neuladen 0,04 s, Neuladen nach einem Engine-Lauf < 0,1 s
  (vorher wieder 37 s). Befunde, Zahlen und Texte sind in allen drei Fällen identisch,
- Engine-Bewertungen liegen dauerhaft in der Tabelle `analysis`.

## 3.6 Engine

```
engine.js ── new Worker("/engine/stockfish.js")
          ── postMessage("position fen …"), ("go depth 12" | "go movetime 250")
          ── parst "info … score cp|mate …" und "bestmove …"
          ── db.setEval() → Tabelle analysis
```

Eigene Engine: aus Dateien wird ein Blob-Worker gebaut; im Skript wird der WASM-Dateiname
durch eine `data:`-URL ersetzt, weil ein Blob-Worker kein sinnvolles Basisverzeichnis hat.
Einzeldatei-Builds (WASM eingebettet) brauchen das nicht.

## 3.7 Warum zwei Implementierungen

Die Rechenkerne existieren zweimal: JavaScript (`src/`) und Python (`oracle/`). Python ist
das **Orakel**: Es erzeugt Sollwerte, gegen die der Paritätstest prüft (§7.3). Damit werden
stille Portierungsfehler sichtbar. Python wird **nicht** deployt.

## 3.8 Bekannte Grenzen der Architektur

- **Hauptthread:** Nachspielen läuft im Hauptthread; bei sehr großen Beständen wird die
  Oberfläche zäh (Fortschritt wird angezeigt).
- **Kein Sync:** Daten hängen am Ursprung (Schema + Host + Port) – anderer Port = andere DB.
- **Token im Browser:** Der Lichess-Token liegt lokal und damit im Backup. Bewusst, dokumentiert.
- **Parität ≠ Wahrheit:** Der Test zeigt Übereinstimmung, nicht fachliche Korrektheit.

---

# 4. Jede Datei

## 4.1 Wurzel

| Datei | Aufgabe |
|---|---|
| `index.html` | Startseite ohne JavaScript: Hero mit nachgebautem App-Fenster, sechs „Bremsen", Befundbeispiele, Skalenvergleich, Vertrauenszeile, CTA. Enthält Canonical, Open Graph, Twitter-Card, JSON-LD `WebApplication`. |
| `app.html` | Die App: Kopfleiste + neun Panels (Dashboard, Training, Vergleich, Partien, Elo, Engine, Einstellungen, Methodik, FAQ) + Rechtsabschnitt `#tab-legal`. Alle Panels im DOM, sichtbar ist `.panel.active`. Lädt `src/main.js`. |
| `src/style.css` | Designsystem der App: Farbvariablen, Kopfleiste, Tabs, Karten, Tabellen, Befundkarten, Formeln, FAQ, Footer. Kommentar: keine externen Schriften. |
| `src/landing.css` | Nur Startseite: Hero-Raster, App-Fenster, Bremsen-Raster, Befundliste, Skalenbalken. Erbt Farben aus `style.css`. |
| `vite.config.js` | Zwei Einstiegspunkte, `dist/`, `es2022`, kleines `assetsInlineLimit`, Ports 5173/4173. |
| `package.json` | Skripte `dev`, `build`, `preview`, `engine:copy`, `fixtures`, `test`, `test:ui`; Abhängigkeiten `chess.js`, `sql.js`, `stockfish`, dev `@playwright/test`; Lizenz GPL-3.0. |
| `vercel.json` | `framework: vite` + Cache-Header für `/assets/*` und `/engine/*`. Keine Functions. |
| `.vercelignore` | Hält `oracle/`, `data/`, `node_modules/`, `dist/`, `public/engine/`, `tests/fixtures/`, `.env` vom Upload fern. |
| `.gitignore` | Ignoriert `.env`, `data/`, `node_modules/`, `dist/`, `public/engine/`, `tests/fixtures/`, `__pycache__/`, Playwright-Berichte. |
| `start_app.bat` | Windows-Starter: Node-Prüfung, Installation, Build, Portprüfung, `vite preview`, Browser auf `/app.html`. Optionen `dev`, `--no-browser`, `help`. |
| `README.md` | Repo-Einstieg; verweist auf diese Doku. |
| `LICENSE` | GPL-3.0-Volltext. |
| `NOTICE.md` | Fremdbestandteile mit Lizenz und Copyright. |
| `AGENTS.md` | Arbeitsregeln für KI-Agenten (u. a. PGN nach Lichess, Doku-Pflicht). |
| `playwright.config.js` | Testordner, Basis-URL `127.0.0.1:4173`, startet Preview selbst, Trace bei Fehlschlag. |
| `.github/workflows/ci.yml` | Action: Node 20, `npm ci`, Build, Chromium, UI-Tests, Artefakt bei Fehlschlag. |

## 4.2 `src/` – Kerne und Infrastruktur

| Datei | Aufgabe |
|---|---|
| `util.js` | `pyRound` (Pythons `round`, ties-to-even), `pyFixed`, `isTrue`, `toInt`, `roundHalfUp`. |
| `settings.js` | `DEFAULTS` (alle Schlüssel, §5.4) und `normalizeSetting` (Booleans → `"true"`/`"false"`). Einzige Quelle der Schlüsselnamen. |
| `pgn.js` | PGN lesen: Kopfzeilen, SAN-Züge, Uhr-Kommentare. |
| `db.js` | SQLite/WASM + IndexedDB. Schema, Migrationen, Zugriff, Import/Export, Engine-Dateien, abgeleitete Auswertungen (`saveDerived`/`loadDerived`), Speicherstatus. |
| `elo.js` | FIDE-Simulation: Offset, `toFide`, Zeitklassen (`gameClass`, `selectedClasses`), `filterGames`, `expectedScore`, `kFactor`, `simulate`, `estimate`. |
| `analyse.js` | Plattform-Vergleich: `preRatings`, `userScore`, `form`, `buckets`, `compare`. |
| `wertung.js` | Turnierleistung, FIDE-Erstwertung, DWZ, Normalverteilung, persönlicher Zielwert. |
| `detectors.js` | Partie nachspielen (`replay`, `replayCached`, `warmReplay`), Befunde (`runPass1`), Engine-Funde (`engineHits`, `missedMates`, `runPass2`). |
| `engine.js` | Stockfish-Worker, UCI, Warteschlange, Cache-Anbindung, eigene Engine (`patchWasmPath`, `buildCustomWorkerUrl`). |
| `fetcher.js` | Lichess monatsweise, Chess.com archivweise; `gameFromHeaders`, `fetchAll`. |
| `api.js` | Lokaler Router: alle `/api/...`, Partien-Cache, Invalidation, Studien-Registry, PGN-Bau. |
| `export.js` | Studien bauen (63er-Blöcke, Fingerabdruck, Event-Namen), anlegen/überspringen, leere Kapitel, Token-Test. |
| `main.js` | Einstiegspunkt: Module importieren, Tabs registrieren, `init()`. |

## 4.3 `src/ui/` – Oberfläche

| Datei | Aufgabe |
|---|---|
| `base.js` | `$`, `esc`, `api()`, `de`, `fmtDur`, `fmtBytes`, Partie-Links (`partieLink`, `cardLinks`), Klick-Handler für Lichess-PGN. |
| `tabs.js` | Tab-Wechsel mit Lader-Registrierung (`onTab`), `activateTab` (blendet den aktiven Tab in der wischbaren Leiste ein), `resolveHash` (inkl. `#impressum`/`#datenschutz`/`#credits`), `goTo`. |
| `findings.js` | Befundkarten rendern, inkl. Mini-Brettern. Die Bretter stehen immer aus Sicht des Spielers (Orientierung aus der Partiefarbe, von `api.js` als `examples[].color` ergänzt). |
| `dashboard.js` | Karten, Plattform-Übersicht, FIDE-Schätzung, DWZ/Turnierleistung (`#dwz-detail`), Onboarding, Backup-Erinnerung. |
| `compare.js` | Elo-Verlauf und Plattform-Vergleich inkl. Chart.js. |
| `training.js` | Befunde mit Fortschritt, verpasste Matts (Karten mit Brett, Zugangaben und Links), Engine-Tab, Analyse-Steuerung. Bretter sind auf die eigene Farbe gedreht. |
| `games.js` | Partientabelle, Filter, Pagination, Eröffnung als Lichess-Link, PGN-Export. Jede Zelle hat eine Klasse (`c-date`, `c-opp`, …) und die Meta-Zeile eine Mobil-Fassung (`.m-only`), damit `style.css` auf dem Telefon eine Karte statt einer Tabelle zeichnen kann. |
| `settings.js` | Einstellungen, Zeitklassen, Token, Download, „Lokale Daten" (Backup/Import/Reset). |
| `export.js` | Studien-Vorschau, Import, Aufräumen, Ergebnisliste. |

## 4.4 `public/`

| Datei | Zweck |
|---|---|
| `favicon.svg`, `favicon-32.png`, `apple-touch-icon.png`, `icon-192.png`, `icon-512.png` | Springer-Icon |
| `manifest.webmanifest` | PWA, `start_url: /app.html` |
| `robots.txt`, `sitemap.xml` | Suchmaschinen |
| `og-image.png` | Vorschaubild 1200×630 |
| `google211d83e26b790307.html` | Search-Console-Bestätigung |
| `engine/*` | **beim Build erzeugt** (nicht im Repo) |

`src/vendor/`: `chessground.esm.js` + drei CSS (Brett), `chart.umd.min.js`. Bewusst lokal,
kein CDN.

## 4.5 Werkzeuge

| Datei | Aufgabe |
|---|---|
| `scripts/copy-engine.mjs` | Kopiert `lite-single` nach `public/engine/` samt `Copying.txt`. |
| `tests/make_fixtures.py` | Erzeugt Fixtures aus `data/fide.db` mit dem Python-Orakel (nur lesend) und anonymisiert sie dabei (Namen → `user`/`spielerN`, Termination-Text, Einstellungen entschärft). |
| `tests/parity.mjs` | Vergleicht JS gegen Fixtures (21.372 Werte). |
| `tests/unit/core.test.mjs` | 11 Unit-Tests ohne Fixtures: Rundung, Zeitklassen, K-Faktor, Offset, PGN, Fingerabdruck. |
| `tests/ui/smoke.spec.js` | 6 Playwright-Tests: Startseite, Tabs, FAQ, Anker, Einstellungen. |
| `tests/ui/seo.spec.js` | 4 Playwright-Tests: robots/sitemap, Bestätigungsdatei, Metadaten, Icons. |
| `tests/ui/mobile.spec.js` | 3 Playwright-Tests bei 390×844: Kopfbereich < 200 px, Tab-Leiste einzeilig und wischbar, Kennzahlen zweispaltig, Partien als Karten ohne Querscrollen. |

## 4.6 `oracle/` (nicht deployt)

`elo.py`, `analyse.py`, `wertung.py`, `detectors.py`, `lichess_export.py`, `fetcher.py`,
`storage.py`, `paths.py`, `env.py` – die Rechenkerne der früheren FastAPI-App. Liest
`data/fide.db` und `.env` im Wurzelverzeichnis. Die alte Oberfläche (Login, `/setup`) ist nur
noch in der Git-Historie (`698fb1a`).

---

# 5. Datenmodell

## 5.1 Wo die Daten liegen

| Speicher | Inhalt |
|---|---|
| IndexedDB-Datenbank `fide-rechner`, Store `sqlite`, Schlüssel `fide.db` | die komplette SQLite-Datei als Blob |
| Store `engine`, Schlüssel `engine.js`, `engine.wasm`, `engine.meta` | eigene Engine (nicht im Backup) |
| Store `derived`, Schlüssel `analysis` | Befunde, verpasste Matts, Auffälligkeiten je Partie, Digests je Partie, dazu `sigGame`/`sigEval` (Beschleunigung, nicht im Backup) |

Gespeichert wird gebündelt: 400 ms nach der letzten Änderung, zusätzlich beim Verlassen der
Seite. Die Datei ist damit ein normaler SQLite-Blob – `data/fide.db` lässt sich 1:1
importieren und umgekehrt exportieren.

## 5.2 Tabellen

```sql
CREATE TABLE games (
  id TEXT PRIMARY KEY,        -- "lichess:<id>" oder "chesscom:<uuid>"
  source TEXT NOT NULL,       -- 'lichess' | 'chesscom'
  played_at INTEGER,          -- Unix-Sekunden
  white TEXT, black TEXT,
  white_elo INTEGER, black_elo INTEGER,
  result TEXT,                -- '1-0' | '0-1' | '1/2-1/2'
  color TEXT,                 -- 'white' | 'black' (eigene Farbe)
  user_elo INTEGER, opp_elo INTEGER,
  time_control TEXT,          -- '600+0' (Lichess) | '600' (Chess.com, Sekunden)
  time_class TEXT,            -- 'bullet'|'blitz'|'rapid'|'classical'|'daily'
  termination TEXT,           -- 'Normal', 'Time forfeit', …
  eco TEXT, opening TEXT,     -- 'C50', 'Giuoco Piano Game'
  pgn TEXT
);

CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT);

CREATE TABLE analysis (       -- Engine-Cache
  fen TEXT PRIMARY KEY,       -- normalisierte FEN
  score_cp INTEGER, mate_ply INTEGER,
  best_uci TEXT, depth INTEGER
);
```

## 5.3 Migrationen

| Marker in `settings` | Wirkung |
|---|---|
| `migration_chesscom_offset_v2` | korrigiert altes Offset `+250` → `-150` |
| `migration_opening_v1` | füllt fehlende `opening` aus dem `ECOUrl`-Kopf des PGN |
| `PRAGMA table_info(games)` | ergänzt `time_class`, wenn die Spalte fehlt |

Migrationen laufen beim Öffnen der Datenbank (`ensureSchema`) und sind idempotent.

## 5.4 Einstellungen (`DEFAULTS`)

| Schlüssel | Vorgabe | Bedeutung |
|---|---|---|
| `username` | `""` | gemeinsamer Nutzername |
| `username_lichess`, `username_chesscom` | `""` | abweichende Namen (leer = gemeinsam) |
| `lichess_enabled`, `chesscom_enabled` | `"true"` | Quelle laden |
| `combine_sources` | `"false"` | Quellen für die Simulation zusammenführen |
| `lichess_offset`, `chesscom_offset` | `-120`, `-150` | Basis-Offset Online → FIDE |
| `offset_slope` | `"40"` | Offset-Punkte je 400 Rating-Abstand zu 1500 |
| `lichess_uncertainty`, `chesscom_uncertainty` | `150`, `200` | Bandbreite der Schätzung |
| `start_rating` | `""` | Startwert der Simulation (leer = aus erster Partie) |
| `k40_games` | `"30"` | Anzahl Partien mit K=40 |
| `youth` | `"false"` | Jugendregel (U18, K=40 unter 2300) |
| `lichess_tc` | `"600+0"` | alte Filterregel (Rückfall) |
| `time_classes` | `["rapid"]` | ausgewählte Zeitklassen (JSON) |
| `engine_path` | `""` | ungenutzt (Altlast) |
| `engine_threads`, `engine_hash` | `"4"`, `"256"` | UCI-Optionen |
| `engine_depth`, `engine_seconds` | `"12"`, `"0.25"` | Suche: Tiefe oder Zeit |
| `engine_source` | `"builtin"` | `builtin` \| `custom` |
| `engine_custom_name`, `engine_custom_kind` | `""`, `"pair"` | eigene Engine |
| `current_lichess_rapid`, `current_chesscom_rapid` | `""` | zuletzt gesehenes Online-Rating |
| `t_fide_est`, `anchor_lichess`, `anchor_chesscom` | `"800"`, `""`, `""` | persönlicher Zielwert |
| `lichess_token` | `""` | OAuth-Token (Scope `study:write`) |
| `study_visibility` | `"unlisted"` | Sichtbarkeit neuer Studien |
| `lichess_studies` | `"[]"` | Registry angelegter Studien (ID, Name, URL, Fingerabdruck) |
| `last_backup_at` | `""` | Zeitpunkt des letzten Backups (ms) |

Volatile Schlüssel (`lichess_token`, `lichess_studies`) fließen nicht in die Signatur ein.

---

# 6. Berechnungen

Alle Werte sind nachrechenbar; die App zeigt dieselben Formeln unter „Methodik".

## 6.1 FIDE-Elo-Simulation

```
D = R_Gegner − R_eigen, gekappt auf [−400, +400]
E = 1 / (1 + 10^(D/400))
R_neu = R + K · (S − E)          S ∈ {1, 0,5, 0}
```

K-Faktor in dieser Reihenfolge: 10 sobald 2400 erreicht (bleibt), 40 bei Jugend < 2300,
40 in den ersten `k40_games`, sonst 20.

Startwert: `start_rating` → sonst FIDE-Umrechnung des ersten Gegner-Ratings → sonst 1000.
Gerundet wird mit `pyRound` (ties-to-even), Anzeige mit einer Nachkommastelle.

## 6.2 Umrechnung Online → FIDE

```
Offset(R) = max(−250, min(0, Basis + 40 · (R − 1500) / 400))
FIDE      = R + Offset(R)
```

Basis: Lichess −120, Chess.com −150. `offset_slope = 0` ergibt ein konstantes Offset.

## 6.3 Plattform-Vergleich

```
σ = 200 · √2 ≈ 282,84
E = Φ((R_eigen − R_Gegner) / σ)
Quote = (Siege + 0,5·Remis) / Partien
Δ = Quote − E
Trend = Δ(zweite Hälfte) − Δ(erste Hälfte)
```

**Ratings vor der Partie:** Lichess liefert Vorwerte; Chess.com Nachwerte. Rekonstruktion:
`eigen_vor = eigen_nach der vorherigen Partie`, `gegner_vor = gegner_nach + (eigen_nach − eigen_vor)`.
Die erste Chess.com-Partie einer Serie und Sprünge über 20 Punkte werden verworfen.

**Buckets** nach `D = R_Gegner − R_eigen`:
`≥200`, `100–200`, `50–100`, `−50…50`, `−100…−50`, `−200…−100`, `≤−200`.
Ab 90 % Gegnern innerhalb ±50 blendet die App die Tabelle als wenig aussagekräftig aus.

**Gleitender Schnitt:** Fenster 50 Partien; am Anfang Mittel über die vorhandenen.

## 6.4 Turnierleistung, Erstwertung, DWZ

```
Turnierleistung: p = Punkte/Partien
                 dp = σ · Φ⁻¹(p), gekappt auf ±800
                 Leistung = Ø Gegner + dp

FIDE-Erstwertung: Ra = (Σ R_Gegner + 2·1800) / (n + 2)
                  p  = (P + 1) / (n + 2)
                  Ru = min(2200, round(Ra + σ·Φ⁻¹(p)))
                  mind. 5 Partien, mind. 0,5 Punkte, Ausgabe ab 1400

DWZ: Ri aus Σ E(Ri, Gegner) = Punkte (80 Halbierungsschritte)
     r1 = 1100 + 9·0,08·Ri/11   (Ri < 1100)
        = Ri + 0,08·(2000 − Ri) (1100 ≤ Ri < 2000)
        = Ri                    (Ri ≥ 2000)
     R_neu = max(1100, round(R + K·(W − We)))
```

Diese Werte stehen im Dashboard unter „DWZ und Turnierleistung“ (Erstwertung, DWZ-Leistung,
FIDE-Turnierleistung, FIDE-Erstwertung).

DWZ-K-Faktor: K0 sinkt mit der Zahl gewerteter Partien (60, 60, 48 … 32), dazu
`a = (2000−DWZ)/30` bzw. `4,0`, `b = (DWZ+800)/2400`, `K = min(80, round(K0·b + a, 1))`.

## 6.5 Trainingsbefunde

| Befund | Regel | Schwelle |
|---|---|---|
| Figurensicherheit | Materialverlust ≥ 2 Bauerneinheiten nach eigenem Zug und Gegnerantwort (Bauer 1, Springer/Läufer 3, Turm 5, Dame 9) | ab 3 Vorfällen |
| Mattsetzen K+X | eigene Figur allein gegen nackten König; Kombination Dame / Turm / zwei Läufer / Springer+Läufer; Partie nicht gewonnen | je Kombination ab 1 |
| Eröffnungsschwäche | Punktequote je Eröffnung | ≥ 5 Partien und < 40 % |
| Zeitmanagement | Niederlage mit `Time forfeit`/`timeout`/`forfeit` | ab 3 |
| Matt verpasst | Engine sieht erzwungenes Matt, du spielst nicht den Bestzug, setzt nicht matt, lässt kein Matt zu | ab 2 |
| Gewinn verspielt | Engine ≥ +3,00 für dich, Partie nicht gewonnen | ab 2 |

„Matt in N" zählt Züge aus Sicht des Spielers am Zug.

## 6.6 Engine

- Build: Stockfish 17.1 `lite-single` (ein Thread, kein SharedArrayBuffer).
- Suche: Tiefe 12 **oder** 0,25 s je Stellung (was zuerst greift).
- Auswahl: Schnell = jede 4. eigene Stellung aus auffälligen Partien, max. 400;
  Tief = jede 2. aus allen Partien, max. 1200.
- Cache: Tabelle `analysis`, Schlüssel ist die normalisierte FEN; nichts wird automatisch
  überschrieben.

## 6.7 Studien-Export

- 63 Partien je Studie (64 Kapitel inklusive leerem Startkapitel).
- 30 neue Studien je Tag und Konto (Lichess-Limit).
- Fingerabdruck einer Studie: sortierte Partie-IDs, gehasht (`studyFingerprint`). Damit
  werden bereits angelegte Sammlungen erkannt und übersprungen.

---

# 7. Abläufe

## 7.1 Download

**Lichess:** `/api/games/user/<name>` monatsweise (`since`/`until`), `rated=true`, alle
Zeitklassen, PGN-Stream wird mit `splitPgnStream` zerlegt. Farbe ergibt sich aus Weiß/Schwarz,
Zeitklasse aus dem `Event`-Tag (`Rated Blitz game`), Eröffnung aus `Opening`.

**Chess.com:** `/pub/player/<name>/games/archives`, dann je Archiv die Monatsdatei. Alle
`time_class`-Werte werden übernommen; Eröffnungsname aus `ECOUrl`, weil Chess.com keinen
`Opening`-Tag schreibt.

Beide Quellen: 600 ms Pause, Retry bei 429, Statusmeldungen im Panel, Fortschritt als
`(done/total)`, Speichern nach jedem Block.

## 7.2 Nachspielen und Befunde

```
/api/training
  → hydrateDerived()           gespeicherte Befunde + Digests, wenn sigGame passt
  → ensureReplay(games)        nur wenn keine gespeicherten Digests vorliegen
  → runPass1(games, name, settings, { extra: true })
  → falls Engine-Cache vorhanden: runPass2(...)
  → persistDerived(games)      Befunde, Auffälligkeiten, Digests, sigGame/sigEval
```

`/api/training/missed-mates` rechnet die Engine-Funde über `digestFor()` statt über
`replayCached()`: Liegt ein Digest (eigene FENs, Züge, Sieg-Flag) vor, entfällt das
`chess.js`-Nachspielen. Fehlt er, wird nachgespielt – das Ergebnis ist identisch, nur
langsamer.

`/api/training/status` liefert den Fortschritt (für die Anzeige „Partien werden
nachgespielt: 220 / 3151").


## 7.3 Paritätstest

```
python tests/make_fixtures.py     # Python rechnet, schreibt tests/fixtures/*.json
npm test                          # Node vergleicht 21.372 Werte
```

Die Fixtures sind **anonymisiert** (Namen ersetzt, Token/Studien/Pfade entfernt) und liegen
deshalb im Repository; der Test läuft in der CI. Er prüft Elo-Simulation, Vergleich, Befunde,
verpasste Matts, DWZ und Rundung. Aktuell: 13.340 Vergleiche aus 296 Partien.

Verglichen werden auch die **Befundtexte**. Wer sie ändert (Rechtschreibung, Umlaute), muss
`oracle/detectors.py` mitziehen und `python tests/make_fixtures.py` neu laufen lassen –
sonst schlägt der Test mit einer Textdifferenz fehl.

## 7.4 Engine-Analyse

```
/api/engine/analyze { mode }
  → filterGames + ensureReplay
  → collectFens(games, name, mode)
  → engine.analyze(fens, mode)
      → Worker: position/go je FEN
      → db.setEval(...)
  → /api/engine/status: state, done, total, eta_s, mode
```

Der Modus wird im Status geführt, damit die Oberfläche den richtigen Knopf markiert.

## 7.5 Lichess-Studien

```
/api/export/lichess        → Batches bauen (PGN-Blobs, Namen, Fingerabdrücke)
/api/export/lichess/import → Konto-ID + vorhandene Studien holen,
                             bekannte überspringen, Rest anlegen
/api/export/lichess/cleanup→ leere Kapitel löschen
```

Einzelne Partie: `POST /api/games/lichess` baut aus dem PGN eine
`https://lichess.org/analysis/pgn/…`-URL (Kopfzeilen mit Weiß/Schwarz/Ergebnis inklusive,
Uhr-Kommentare entfernt). Ist die URL zu lang, wird das PGN in die Zwischenablage gelegt und
`/import` geöffnet.

## 7.6 Backup und Wiederherstellung

- **Backup:** `db.export()` → Blob → Download `partie-check-YYYY-MM-DD.db`. Auf Wunsch ohne
  Lichess-Token (Kopie, Original unberührt). Setzt `last_backup_at`.
- **PGN-Import:** Datei(en) auswählen, `splitPgnStream` zerlegt den Text, `gameFromHeaders`
  baut je Partie einen Datensatz, die Farbe kommt aus dem eigenen Namen. Gespeichert wird per
  `upsertGames`; Partien ohne eigenen Namen werden übersprungen.
- **Import:** Datei lesen, `new SQL.Database(bytes)`, Tabellen prüfen (`games`, `settings`),
  alte Datenbank schließen, neue übernehmen, speichern.
- **Zurücksetzen:** neue leere Datenbank, Schema anlegen, speichern.

## 7.7 Eigene Engine

1. Dateien wählen (`.js`, optional `.wasm`, oder „WASM enthalten").
2. `saveCustomEngine` legt sie im IndexedDB-Store `engine` ab.
3. `buildCustomWorkerUrl` baut den Blob-Worker; `patchWasmPath` ersetzt den WASM-Namen durch
   eine `data:`-URL.
4. `engine.test()` schickt `uci` und wartet auf `uciok`.
5. Wechsel über `engine_source`; `engine.invalidate()` verwirft Worker und Blob-URLs.

## 7.8 API-Routen (vollständig)

| Route | Methode | Zweck |
|---|---|---|
| `/api/fetch` | POST | Download starten |
| `/api/fetch/status` | GET | Fortschritt |
| `/api/games` | GET | Partienliste (Filter, Pagination, `flagged`) |
| `/api/games/summary` | GET | Zähler je Quelle |
| `/api/games/pgn` | POST | PGN der Auswahl |
| `/api/games/lichess` | POST | Lichess-Analyse-URL einer Partie |
| `/api/stats` | GET | Sieg/Remis/Niederlage |
| `/api/elo` | GET | Simulation (je Quelle / kombiniert) |
| `/api/estimate` | GET | Online → FIDE mit Band |
| `/api/wertung` | GET | Turnierleistung, FIDE-Erstwertung, DWZ |
| `/api/vergleich` | GET | Plattform-Vergleich |
| `/api/training` | GET | Befunde (`deep`, `warm`) |
| `/api/training/status` | GET | Nachspiel-Fortschritt |
| `/api/training/missed-mates` | GET | verpasste Matts |
| `/api/export/lichess` | GET | Batches |
| `/api/export/lichess/import` | POST | Studien anlegen |
| `/api/export/lichess/cleanup` | POST | leere Kapitel entfernen |
| `/api/engine/analyze` | POST | Analyse einreihen |
| `/api/engine/stop` | POST | abbrechen |
| `/api/engine/status` | GET | Fortschritt, ETA, Modus |
| `/api/engine/test` | GET | `uci`-Test |
| `/api/engine/custom` | GET/POST/DELETE | eigene Engine |
| `/api/engine/source` | POST | umschalten |
| `/api/engine/detect` | GET | Platzhalter |
| `/api/settings` | GET/POST | Einstellungen (Token maskiert) |
| `/api/lichess/token/test` | POST | Token prüfen |
| `/api/local/import-pgn` | POST | PGN-Datei(en) übernehmen |
| `/api/local/info` | GET | Speicher, Zähler, Persistenz |
| `/api/local/reset` | POST | alles löschen |

---

### 7.9 Die lokale API im Detail

**Es ist keine HTTP-API.** Es gibt keinen Server, keine URLs im Netz, keine Statuscodes. Der
Router ist eine Funktion im Browser:

```js
// src/api.js
export async function handle(path, opts = {}) { … }
// Aufruf in src/ui/base.js
export async function api(path, opts = {}) {
  return localApi(path, opts);
}
```

#### Vertrag

| Teil | Regel |
|---|---|
| `path` | String mit optionaler Query: `"/api/vergleich?days=90"`. Wird mit `new URL(path, "http://local")` geparst – die Basis ist fiktiv. |
| `opts.method` | `"GET"` (Vorgabe), `"POST"`, `"DELETE"`. Groß-/Kleinschreibung egal. |
| `opts.body` | **JavaScript-Objekt**, kein JSON. Es können auch `Uint8Array` (Datei-Uploads) oder `null` übergeben werden. |
| Rückgabe | Immer ein Objekt (oder `null`), nie eine HTTP-Antwort. Fast alle Routen sind `async`. |
| Fehler | Der Router wirft `Error("Unbekannter Endpunkt: …")`. Fachliche Fehler stehen als `{ ok: false, error: "…" }` im Ergebnis. |

Warum Objekte statt JSON: Die Oberfläche und der Router leben im selben Tab. JSON-Serialisierung
wäre reiner Aufwand – und bei einer 7-MB-Engine-Datei oder 10 MB Backup kontraproduktiv.

#### Beispielaufrufe

```js
// Liste mit Filtern und Pagination
const page = await api("/api/games?offset=0&limit=100&source=chesscom&flagged=true");
// { total: 958, games_in_db: 1798, items: [ { id, date, opp, flags, link, … } ] }

// Einstellungen lesen – Token maskiert
const s = await api("/api/settings");
// { username: "…", lichess_token: "", lichess_token_set: "true", … }

// Einstellungen schreiben (beliebiger Ausschnitt aus DEFAULTS)
await api("/api/settings", { method: "POST", body: { settings: { time_classes: '["rapid","blitz"]' } } });

// Engine-Analyse starten
await api("/api/engine/analyze", { method: "POST", body: { mode: "quick" } });
// { ok: true, queued: 214, status: { state: "running", total: 214, mode: "quick", … } }

// Partie als Lichess-Analyse öffnen
const r = await api("/api/games/lichess", { method: "POST", body: { url: "https://www.chess.com/game/live/…" } });
// { ok: true, url: "https://lichess.org/analysis/pgn/…", url_ok: true, names: true }
```

#### Sicherheit und Datenschutz in der API

- **Token wird nie ausgeliefert:** `GET /api/settings` ersetzt `lichess_token` durch `""` und
  setzt `lichess_token_set` / `lichess_token_source`. Nur die Funktion `token()` (intern) liest
  den echten Wert.
- **Kein Netzwerk im Router:** Außer `fetcher.js`, `engine.js` und `export.js` spricht nichts
  nach außen. Diese drei werden nur über explizite Routen ausgelöst.
- **Dateien bleiben lokal:** `/api/games/pgn` liefert eine Blob-URL im Browser,
  `/api/local/reset` löscht nur die eigene Datenbank.

#### Caching und Invalidierung

| Situation | Wirkung |
|---|---|
| gleiche Daten, gleiche Einstellungen | `cachedGames()` liefert die Partien aus dem Speicher |
| Nutzername oder Zeitklassen geändert | Nachspiel-Cache wird verworfen (`clearReplayCache`) |
| andere Einstellung geändert | nur abgeleitete Werte (`pass1`, `missed`, `exportData`) verworfen |
| Import, Download, Reset | `invalidateAll()` – alles neu |

Die drei Signaturen stehen in §3.4.

#### Routenübersicht

Die vollständige Liste mit Methoden und Zweck steht in §7.8. Gruppiert:

- **Daten:** `/api/fetch`, `/api/fetch/status`, `/api/games*`, `/api/stats`
- **Rechnen:** `/api/elo`, `/api/estimate`, `/api/vergleich`
- **Training:** `/api/training`, `/api/training/status`, `/api/training/missed-mates`
- **Export:** `/api/export/lichess`, `/api/export/lichess/import`, `/api/export/lichess/cleanup`
- **Engine:** `/api/engine/analyze|stop|status|test|custom|source|detect`
- **Verwaltung:** `/api/settings`, `/api/lichess/token/test`, `/api/local/info`, `/api/local/reset`

#### Grenzen

- Kein Streaming: `/api/games/pgn` baut das PGN vollständig im Speicher.
- Keine Versionierung: UI und Router werden zusammen ausgeliefert; ein Aufruf mit falschem
  `body` führt zu einem stillen `undefined`, nicht zu einem Fehler.
- Keine Autorisierung: Wer die Seite im Browser hat, kann alle Routen aufrufen. Das ist
  beabsichtigt – die Daten gehören dem Nutzer.

### 7.10 Externe APIs: Lichess und Chess.com

Die App spricht mit genau zwei Fremd-APIs. Beide sind öffentlich, beide erlauben CORS
(`Access-Control-Allow-Origin: *`), beide werden direkt aus dem Browser gerufen.

| | Lichess | Chess.com |
|---|---|---|
| Basis | `https://lichess.org` | `https://api.chess.com/pub` |
| Schlüssel nötig? | nein für Partien, ja (Bearer) für Studien | nein |
| CORS | ja (`*`) | ja (`*`) |
| Antwortformat Partien | PGN-Text | JSON mit PGN-Feld |
| Drosselung | 429 + `Retry-After` | inoffiziell, wir warten 600 ms |
| Offizielle Doku | <https://lichess.org/api> | <https://www.chess.com/news/view/published-data-api> |

#### Lichess (`https://lichess.org`)

| Zweck | Aufruf | Auth |
|---|---|---|
| Profil / Rapid-Rating | `GET /api/user/{username}` | nein |
| Partien als PGN | `GET /api/games/user/{username}?rated=true&moves=true&clocks=true&opening=true&since=…&until=…` | optional |
| Konto-ID zum Token | `GET /api/account` | Bearer |
| Token prüfen | `POST /api/token/test` (Body: Token als Text) | Bearer |
| Studie anlegen | `POST /api/study` (Formular: `name`, `visibility`) | Bearer, `study:write` |
| PGN in Studie | `POST /api/study/{id}/import-pgn` (Formular: `pgn`) | Bearer, `study:write` |
| Studie lesen | `GET /api/study/{id}.pgn` | Bearer |
| Kapitel löschen | `DELETE /api/study/{id}/{chapterId}` | Bearer, `study:write` |
| Studien eines Kontos | `GET /api/study/by/{username}` (NDJSON) | Bearer |

**Parameter des Partien-Endpunkts** (wir setzen nur diese): `rated=true` (nur gewertete),
`moves=true` (Züge mitschicken), `clocks=true` (Uhrzeiten als Kommentar), `opening=true`
(Eröffnungsnamen), `since`/`until` als Unix-Sekunden für Monatsblöcke. Weitere mögliche
Parameter (nicht genutzt): `max`, `perfType`, `color`, `vs`, `analysed`, `evals`, `accuracy`,
`ongoing`, `split`.

**Antwortformat:** PGN-Text (mehrere Partien hintereinander). Deshalb zerlegt
`splitPgnStream` den Text an den `[Event …]`-Kopfzeilen. Alternativ liefert Lichess NDJSON –
wir nutzen PGN, weil wir es ohnehin speichern.

**Header, die wir auswerten:** `White`, `Black`, `WhiteElo`, `BlackElo`, `Result`,
`TimeControl`, `UTCDate`/`UTCTime`, `Termination`, `ECO`, `Opening`, `Event`
(„Rated Blitz game" → Zeitklasse).

**Autorisierung:** Ohne Token liest die App nur öffentliche Partien. Der Token ist nur für
Studien nötig (Scope `study:write`) und wird ausschließlich an `lichess.org` geschickt.

**Grenzen:** 429 mit `Retry-After`; Lichess bittet um zurückhaltende Nutzung. Unsere
`get()`-Funktion versucht es zweimal, wartet bei 429 die angegebene Zeit (max. 30 s) und bricht
eine Anfrage nach 90 s ab.

#### Chess.com (Published-Data API, `https://api.chess.com/pub`)

| Zweck | Aufruf |
|---|---|
| Profil | `GET /player/{username}` |
| Statistiken | `GET /player/{username}/stats` → `chess_rapid.last.rating` |
| Archivliste | `GET /player/{username}/games/archives` → `{ archives: [url, …] }` |
| Monatsdatei | `GET` auf eine der Archiv-URLs |

**Antwort der Monatsdatei:** `{ games: [ … ] }`, je Partie u. a.

```json
{
  "uuid": "7f0e9b30-…",
  "url": "https://www.chess.com/game/live/7f0e9b30-…",
  "pgn": "[Event \"Live Chess\"] …",
  "time_control": 600,
  "time_class": "rapid",
  "end_time": 1734280000,
  "rated": true,
  "white": { "username": "…", "rating": 572, "result": "win" },
  "black": { "username": "…", "rating": 597, "result": "resigned" }
}
```

**Header, die wir auswerten:** `White`, `Black`, `WhiteElo`, `BlackElo`, `Result`,
`ECO`, `ECOUrl` (daraus der Eröffnungsname, weil Chess.com keinen `Opening`-Tag schreibt),
`Termination`. Die Zeitklasse kommt aus dem JSON-Feld `time_class`, die Zeitkontrolle aus
`time_control` (Sekunden).

**Kein Schlüssel, keine Anmeldung.** Wir laden sequenziell mit 600 ms Pause zwischen den
Archiven, um nicht aufzufallen; es gibt kein dokumentiertes Kontingent, aber Drosselung ist
möglich.

#### Was die App daraus macht

| Plattform | Blöcke | Fortschritt | Besonderheit |
|---|---|---|---|
| Lichess | Monate ab der letzten gespeicherten Partie (höchstens 24 zurück) | „Block 3/12" | PGN-Stream, alle Zeitklassen |
| Chess.com | Archiv-URLs der Reihe nach | „Archiv 5/14" | JSON, alle `time_class`-Werte |

Beide speichern nach jedem Block (`db.flush()`), sodass ein Abbruch nichts verliert. Partien
ohne eigenes Vorkommen (Nutzername nicht in Weiß/Schwarz) werden verworfen.

#### Offizielle Dokumentation

- Lichess: <https://lichess.org/api> (Abschnitte „Games", „Studies", „OAuth")
- Chess.com: <https://www.chess.com/news/view/published-data-api>

Beide Anbieter können ihre APIs ändern. Ändert sich ein Format, schlägt es zuerst im
`fetcher.js` auf – dort stehen die Header- und Feldnamen an genau einer Stelle.

---

# 8. Betrieb

## 8.1 Voraussetzungen

- Node.js ≥ 20 (Build, Tests, lokaler Server)
- optional Python ≥ 3.10 + `oracle/requirements.txt` (nur Paritätstest)

## 8.2 Skripte

| Befehl | Wirkung |
|---|---|
| `npm run dev` | Vite-Dev-Server, Port 5173 |
| `npm run build` | Stockfish kopieren + Vite-Build nach `dist/` |
| `npm run preview` | gebaute App, Port 4173 |
| `npm run fixtures` | `python tests/make_fixtures.py` |
| `npm test` | Paritätstest |
| `npm run test:unit` | Unit-Tests der Rechenkerne (Node, ohne Fixtures) |
| `npm run test:ui` | Playwright (startet Preview selbst) |

## 8.3 Deployment

Vercel-Projekt mit Root `./`, Preset **Vite**, keine Umgebungsvariablen. Build erzeugt
`dist/` mit `index.html`, `app.html`, `assets/`, `engine/`, `robots.txt`, `sitemap.xml`,
`og-image.png`, `manifest.webmanifest` und der Google-Bestätigungsdatei.

Canonical, Sitemap und OG verweisen auf `https://partie-check.vercel.app`. Ändert sich die
Domain, müssen `public/sitemap.xml`, `public/robots.txt`, `index.html` und `app.html`
angepasst werden.

## 8.4 CI

`.github/workflows/ci.yml`: `npm ci` → `npm run build` → `npm run test:unit` → `npm test`
(Parität) → Chromium → `npm run test:ui` (13 Playwright-Tests, inklusive Mobil-Layout).
Alle Prüfungen laufen, weil die Fixtures anonymisiert im Repository liegen.

## 8.5 Fehlersuche

| Symptom | Ursache / Lösung |
|---|---|
| App „leer“ nach Browserstart | anderer Ursprung (Port/Host) – Daten liegen unter der alten Adresse |
| „Speicher: temporär“ | Browser gibt keine Zusage; Seite als App/Lesezeichen, nicht im Privatmodus |
| Engine meldet Fehler | `public/engine/` fehlt (Build ohne `npm install`), oder eigener Build ungeeignet |
| Port 4173 belegt | anderes Programm beenden; `start_app.bat` bricht bewusst ab |
| Token ungültig | Scope `study:write`, Token neu erzeugen |
| Studien doppelt | Fingerabdruck nur bei gleicher Partieauswahl – geänderte Auswahl gilt als neue Studie |

---

## 8.6 Mobil-Layout

Die App ist auf 390×844 (iPhone-Klasse) aufgeräumt:

| Bereich | Vorher | Nachher |
|---|---|---|
| Kopfbereich gesamt | 426 px (Topbar 151 + Hinweis 134 + Tabs 141) | 163 px (67 + 51 + 45) |
| Tabs | drei umbrechende Zeilen | **eine** Zeile, seitlich wischbar, bleibt oben kleben, rechter Rand läuft aus |
| Dashboard-Kennzahlen | vier Karten untereinander | zwei je Zeile |
| Partien-Tabelle | acht gequetschte Spalten | eine Karte je Partie (Gegner + Ergebnis, Meta-Zeile, Links, Auffälligkeiten, Eröffnung) |
| Formularfelder (Engine) | 280 px hohe Eingaben | normale Höhe |
| Footer | acht Zeilen à 44 px | zwei Spalten |

Regeln dazu stehen gesammelt im zweiten `@media (max-width: 640px)`-Block in `src/style.css`;
`.only-wide`/`.only-mobile` zeigen je Bildschirmbreite die passende Textfassung (Kopfzeile,
Lokal-Hinweis). `tabs.js` blendet den aktiven Tab ein (`scrollIntoView({inline:"center"})`).
Die drei Tests in `tests/ui/mobile.spec.js` halten die Werte fest.

# 9. Glossar

| Begriff | Bedeutung |
|---|---|
| **FIDE** | Weltverband; hier nur beschreibend für die Ratingregeln |
| **Elo** | Ratingzahl; Erwartungswert aus der Differenz zweier Ratings |
| **DWZ** | Deutsche Wertungszahl des DSB, eigene Formel und K-Faktoren |
| **K-Faktor** | Gewicht einer Partie für die Ratingänderung (40/20/10) |
| **400er-Kappung** | Ratingdifferenzen über 400 zählen für den Erwartungswert nur als 400 |
| **Erwartungswert E** | erwarteter Punkt (1, 0,5, 0) vor der Partie |
| **Vorwertung / Nachwertung** | Rating vor bzw. nach der Partie; Plattformen liefern unterschiedlich |
| **cp** | Centipawn: 100 = ein Bauer Vorteil |
| **mate_ply** | Mattdistanz in Halbzügen, positiv = Spieler am Zug setzt matt |
| **FEN** | Stellungsbeschreibung (Figuren, Zugrecht, Rochade, en passant, Zähler) |
| **SAN / UCI** | Zugschreibweisen: `Nf3` bzw. `g1f3` |
| **PGN** | Partiedatei mit Kopfzeilen und Zugliste |
| **Replay** | Nachspielen einer Partie zur Auswertung (nicht Anzeige) |
| **Bucket** | Klasse nach Gegnerstärke (§6.3) |
| **Study / Kapitel** | Lichess-Sammlung; 64 Kapitel je Studie, eines davon leer |
| **Fingerabdruck** | Hash der Partie-IDs einer Studie, verhindert Doppelungen |
| **WASM** | WebAssembly, hier SQLite und Stockfish |
| **IndexedDB** | Browser-Speicher für die SQLite-Datei und Engine-Dateien |
| **Ursprung (Origin)** | Schema + Host + Port; bestimmt, welche Daten der Browser sieht |
| **lite-single** | Stockfish-Build ohne Threads/SharedArrayBuffer |
| **Scope** | Berechtigung eines OAuth-Tokens, hier `study:write` |
| **Parität** | Übereinstimmung von JavaScript- und Python-Ergebnissen |

---

# 10. Rechtliches in Kürze

- Lizenz: **GPL-3.0-only** (`LICENSE`), Fremdbestandteile in `NOTICE.md`.
- Impressum und Datenschutz liegen in der App unter `#legal` (Verantwortlicher, Hosting bei
  Vercel, lokale Speicherung, Rechte).
- „FIDE", „Lichess", „Chess.com" sind Marken ihrer Inhaber; keine Verbindung, keine
  Anerkennung. Das FIDE-Elo ist eine Schätzung, keine offizielle Wertung.
