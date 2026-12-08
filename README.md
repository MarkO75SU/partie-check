# Partie-Check

Lichess- und Chess.com-Partien gemeinsam auswerten: Form, Gegnerstärke, wiederkehrende
Fehler, verpasste Matts – und daraus eine **FIDE-Elo-Schätzung** ableiten. Läuft als
statische Web-App vollständig im Browser. Es gibt keinen Server, keine Konten und keinen
Upload deiner Partien.

**Live:** nach dem Deployment auf Vercel (siehe unten) – die App ist eine reine
`dist/`-Auslieferung, alle Berechnungen laufen lokal.

## Was die App macht

- **Plattform-Vergleich** Lichess vs. Chess.com: Rating-Verlauf, Punktequote gegen
  Erwartung, Trend, Trefferquote nach Gegnerstärke.
- **FIDE-Elo-Simulation** nach den FIDE-Ratingregeln (K = 40/20/10, 400-Punkte-Kappung),
  inklusive Umrechnung Online → FIDE.
- **Training**: Figurensicherheit, K+X-Mattsetzen, Eröffnungsschwächen, Zeitmanagement,
  verpasste Matts und verspielte Gewinnstellungen (Stockfish-WASM).
- **Partien-Browser** mit Filtern und PGN-Export der Auswahl.
- **Lichess-Studien**: auffällige Chess.com-Partien als PGN-Batches oder – mit Token –
  direkt als Studien anlegen, inklusive „leere Kapitel entfernen“.

## Daten bleiben lokal

Die Partien liegen als **SQLite-Datei in IndexedDB** im Browserprofil:

- kein Backend, keine Datenbank auf einem Server, kein Tracking;
- Netzwerkzugriffe nur zu `lichess.org` und `api.chess.com` (öffentliche APIs) sowie
  zum Laden der lokalen Stockfish-WASM-Datei;
- Löschen der Websitedaten, ein anderer Browser oder der Privatmodus bedeuten:
  Daten weg. Deshalb gibt es **Backup herunterladen** und **Datenbank importieren**;
- der Lichess-Token (optional, Scope `study:write`) liegt in derselben lokalen
  Datenbank – und damit auch im Backup.

Die App zeigt diese Hinweise beim ersten Start und unter „Einstellungen → Lokale Daten“.

## Schnellstart

```powershell
cd web
npm install
npm run dev          # http://localhost:5173
```

Produktionsbuild:

```powershell
cd web
npm run build        # kopiert Stockfish nach public/engine und baut dist/
npm run preview      # http://localhost:4173
```

Beim ersten Start: Nutzernamen eintragen, Partien herunterladen – oder eine bestehende
`fide.db` über „Einstellungen → Datenbank importieren“ einlesen.

## Deployment auf Vercel

Das Repository enthält **eine** Anwendung: die statische Browser-App unter `web/`.
Die Python-Fassung unter `legacy/python/` wird nicht deployt und ist über
`.vercelignore` vom Upload ausgeschlossen.

`vercel.json` beschreibt genau einen Service:

- Service `web`, Wurzel `web`, Framework `vite`
- öffentlich auf `/` (einzige Rewrite-Regel)
- keine internen Services, deshalb **keine Bindings**
- keine Serverless Functions, keine Umgebungsvariablen, keine Datenbank

Beim Import in Vercel das Repository auswählen und die erkannte Konfiguration
übernehmen – Root Directory `./`, da `vercel.json` den Service bereits festlegt.
Die Stockfish-WASM-Datei wird beim Build aus `node_modules` nach `public/engine/`
kopiert.

Alternative ohne Services: im Import-Dialog **Root Directory** auf `web` setzen und
das Preset **Vite** wählen; dann wird `vercel.json` nicht gebraucht.

## Lichess-Token (optional)

Für den direkten Studien-Import braucht die App einen Token mit dem Scope
**`study:write`**:

1. <https://lichess.org/account/oauth/token/create?scopes%5B%5D=study%3Awrite>
2. Beschreibung z. B. „Partie-Check“, nur `study:write` anhaken.
3. Token kopieren (`lip_…`), unter „Einstellungen → Lichess-Token“ einfügen und
   „Speichern & prüfen“ klicken.

Ohne Token funktioniert alles außer dem direkten Anlegen von Studien; die PGN-Batches
stehen dann zum Download bereit. Der Token wird nur an `lichess.org` geschickt.

## Wie die Zahlen entstehen

Alle Formeln und Schwellen stehen öffentlich in der App unter **Methodik** (auch direkt
verlinkbar über `#methodik`). Kurz:

- **FIDE-Simulation**: `E = 1 / (1 + 10^((R_Gegner − R_eigen)/400))`, `R_neu = R + K·(S−E)`,
  K = 40/20/10, Startwert aus dem ersten Gegner-Rating.
- **Plattform-Vergleich**: Erwartung `E = Φ((R_eigen − R_Gegner)/σ)` mit `σ = 200·√2`;
  Trend = Δ der zweiten minus Δ der ersten Hälfte.
- **Trainingsbefunde**: feste Regeln über den nachgespielten Partieverlauf; „verpasste
  Matts“ und „Gewinn verspielt“ zusätzlich über den Engine-Cache.
- **Engine**: Stockfish 17.1 lite-single als Web-Worker, Tiefe 12 oder 0,25 s pro
  Stellung, Ergebnisse inkrementell im lokalen Cache.

## Projektstruktur

```
web/                 Browser-App (Vite, ES-Module) – das ausgelieferte Produkt
  src/db.js          SQLite/WASM + IndexedDB-Persistenz, Import/Export
  src/elo.js         FIDE-Simulation, Umrechnung Online → FIDE
  src/analyse.js     Plattform-Vergleich (Form, Trend, Buckets)
  src/wertung.js     Turnierleistung, FIDE-Erstwertung, DWZ
  src/detectors.js   Trainingsbefunde (PGN-Replay)
  src/engine.js      Stockfish-Worker + Eval-Cache
  src/api.js         lokaler Router für alle /api-Aufrufe
  src/main.js        Oberfläche
  tests/             Paritätstests gegen die Python-Referenz
legacy/python/       Python-Referenz (FastAPI-Version, Orakel für Parität)
data/                lokale Datenbanken – nicht im Repo
```

Die Python-Version unter `legacy/python/` ist die Referenzimplementierung und wird
**nicht** mehr ausgeliefert. Sie dient als unabhängiges Orakel: `web/tests/parity.mjs`
vergleicht Elo, Vergleich, Training, verpasste Matts und DWZ mit Erwartungswerten, die
aus der Python-Implementierung stammen. Sie liest weiterhin `data/fide.db` und `.env`
im Repository-Wurzelverzeichnis.

Vor dem Umbau war sie die laufende App (`python run.py`, Port 8000). Starten lässt sie
sich weiterhin direkt aus ihrem Ordner:

```powershell
cd legacy/python
python -m pip install -r requirements.txt
python run.py
```

### Tests

```powershell
cd web
python tests/make_fixtures.py     # erzeugt Fixtures aus data/fide.db (nur lesend)
npm run test                      # Parität gegen die Python-Ergebnisse
```

Die Fixtures enthalten echte Partien und sind deshalb **nicht** im Repository.
`make_fixtures.py` liest ausschließlich die lokale `data/fide.db` und importiert die
Rechenkerne aus `legacy/python/services/`.

## Grenzen

- Das FIDE-Elo ist **simuliert**, keine offizielle Wertung: keine Ratingperioden,
  keine Turnierhomogenität, keine Inaktivitätsregeln.
- Offsets und Startwert sind Annahmen, keine Messung. Ein echtes OTB-Rating lässt sich
  als Anker hinterlegen.
- „Matt in N“ hängt von Suchtiefe und Zeit ab; tiefere Analysen können Grenzfälle
  verschieben. Der Cache wird dabei nicht automatisch überschrieben.
- „FIDE“ und das FIDE-Logo sind Marken der Fédération Internationale des Échecs. Diese
  App steht in keiner Verbindung zur FIDE und ist von ihr weder geprüft noch anerkannt.
  „Lichess“ und „Chess.com“ sind Marken ihrer jeweiligen Inhaber.

## Lizenz

Copyright (C) 2026 Markus Otte.

Partie-Check ist freie Software unter der **GNU General Public License, Version 3**
(`GPL-3.0-only`). Der vollständige Lizenztext liegt in [`LICENSE`](LICENSE);
die Bestandteile von Drittanbietern mit ihren Copyright-Hinweisen in
[`NOTICE.md`](NOTICE.md).

Kurz gesagt: Du darfst die App nutzen, verändern und weitergeben – auch
kommerziell. Wenn du sie weitergibst, muss der Quellcode mitgeliefert werden und
die Weitergabe muss ebenfalls unter GPL-3.0 stehen. Es gibt keine Gewährleistung.

Die ausgelieferte App enthält zwei GPL-3.0-Bestandteile, die diese Lizenzwahl
erzwingen: **chessground** (Brett-Anzeige im Training) und **Stockfish**
(WASM-Engine). chess.js steht unter BSD-2-Clause, sql.js und Chart.js unter MIT.
