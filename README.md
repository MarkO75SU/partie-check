# Partie-Check

Lichess- und Chess.com-Partien gemeinsam auswerten: Form, Gegnerstärke, wiederkehrende
Fehler, verpasste Matts – und daraus eine **FIDE-Elo-Schätzung** ableiten. Läuft als
statische Web-App vollständig im Browser. Es gibt keinen Server, keine Konten und keinen
Upload deiner Partien.

**Live:** <https://partie-check.vercel.app> (bzw. die eigene Vercel-Domain)

## Dokumentation

Die vollständige Dokumentation steht in **[`docs/GESAMTDOKU.md`](docs/GESAMTDOKU.md)**: jede
Datei, die Architektur, das Datenmodell, alle Formeln, die Abläufe, Betrieb und Glossar –
so ausführlich, dass jemand ohne Vorkenntnis die App fachlich und technisch versteht.

**Pflege-Regel:** Jede Änderung an der App wird im selben Arbeitsgang in dieser Doku
nachgezogen. Das gilt für Dateien, Schema, Formeln, Abläufe, Skripte und Begriffe. Die Seite
„Methodik" in der App ist die Kurzfassung für Nutzende und muss dazu passen.

## Was die App macht

- **Plattform-Vergleich** Lichess vs. Chess.com: Rating-Verlauf, Punktequote gegen
  Erwartung, Trend, Trefferquote nach Gegnerstärke.
- **FIDE-Elo-Simulation** nach den FIDE-Ratingregeln (K = 40/20/10, 400-Punkte-Kappung),
  inklusive Umrechnung Online → FIDE.
- **Training**: Figurensicherheit, K+X-Mattsetzen, Eröffnungsschwächen, Zeitmanagement,
  verpasste Matts und verspielte Gewinnstellungen (Stockfish-WASM).
- **Partien-Browser** mit Filtern und PGN-Export der Auswahl.
- **Lichess-Studien**: auffällige Chess.com-Partien als PGN-Batches oder – mit Token –
  direkt als Studien anlegen, inklusive „leere Kapitel entfernen“. Bereits angelegte
  Studien werden erkannt und nicht doppelt erstellt.
- **Üben auf Lichess**: die auffälligen Stellungen werden als PGN-Batch oder – mit Token –
  direkt als Lichess-Studie angelegt. Gespielt und geübt wird auf Lichess, nicht in der App.
- **Eigene Engine**: statt der mitgelieferten Stockfish-Version lässt sich ein anderer
  WASM-Build laden (siehe unten).

## Daten bleiben lokal

Die Partien liegen als **SQLite-Datei in IndexedDB** im Browserprofil:

- kein Backend, keine Datenbank auf einem Server, kein Tracking;
- Netzwerkzugriffe nur zu `lichess.org` und `api.chess.com` (öffentliche APIs);
- Löschen der Websitedaten, ein anderer Browser oder der Privatmodus bedeuten:
  Daten weg. Deshalb gibt es **Backup herunterladen** und **Datenbank importieren**;
- der Lichess-Token (optional, Scope `study:write`) liegt in derselben lokalen
  Datenbank – und damit auch im Backup;
- eine selbst geladene Engine liegt in einem **separaten** IndexedDB-Speicher und ist
  **nicht** Teil des Backups.

Die App zeigt diese Hinweise beim ersten Start und unter „Einstellungen → Lokale Daten“.

### Was im Repository steht – und was nicht

Das Repository enthält ausschließlich Code. **Nicht** enthalten und **nie** committet:

- keine Partien, keine PGN-Dateien, keine `data/fide.db`
- keine Einstellungen, keine Lichess-Studien-IDs, kein Lichess-Token
- keine Test-Fixtures mit echten Partien (`tests/fixtures/` ist ignoriert)
- keine `.env`

Die Seite, die du aufrufst, liest nichts von deinem Rechner, was du nicht auswählst.
Jeder Browser hat seinen eigenen Speicher: Deine Partien sind nur in deinem Profil,
nicht auf dem Server und nicht bei anderen Besuchern. Beim Import einer `.db` oder beim
Hochladen einer Engine-Datei wird die Datei lokal gelesen – kein Upload.

Impressum, Datenschutzerklärung (inkl. Hosting bei Vercel) und die Credits der
verwendeten Komponenten stehen in der App unter „Rechtliches & Credits“ (`#legal`).
Bedienungsfragen – Backup, Engine-Wechsel, Studien, „warum ist die App leer“ – stehen
gebündelt unter „FAQ“ (`#faq`).

## Schnellstart

Unter Windows genügt ein Doppelklick auf **`start_app.bat`**: Es prüft Node.js, installiert
beim ersten Mal die Abhängigkeiten, baut die App, sucht einen freien Port ab 4173 und
öffnet den Browser. Beenden mit Strg+C oder durch Schließen des Fensters.

```powershell
start_app.bat                 # bauen und lokal starten (Port ab 4173)
start_app.bat dev             # Entwicklungsmodus mit Hot Reload (Port ab 5173)
start_app.bat --no-browser    # starten, ohne den Browser zu öffnen
start_app.bat help            # Hilfe
```

Von Hand:

```powershell
npm install
npm run dev          # http://localhost:5173
```

Produktionsbuild:

```powershell
npm run build        # kopiert Stockfish nach public/engine und baut dist/
npm run preview      # http://localhost:4173
```

Beim ersten Start: Nutzernamen eintragen, Partien herunterladen – oder eine bestehende
`fide.db` über „Einstellungen → Datenbank importieren“ einlesen.

Die Namen dürfen sich unterscheiden: „Nutzername“ gilt für beide Plattformen, daneben
gibt es optionale Felder für Lichess und Chess.com. Leer heißt: gemeinsamer Name.

## Deployment auf Vercel

Das Repository **ist** die App: Vite im Wurzelverzeichnis, statischer Build nach `dist/`.
Es entstehen zwei Seiten: die Startseite (`index.html`, ohne JavaScript) und die App
selbst (`app.html`). Einstieg ist die Startseite, von dort führt „App öffnen" zur App.

- Import in Vercel mit Root Directory `./` und Preset **Vite** – fertig.
- `vercel.json` setzt nur Cache-Header für `/assets/` und `/engine/`.
- Keine Serverless Functions, keine Umgebungsvariablen, keine Datenbank, keine Services.
- Die Stockfish-WASM-Datei wird beim Build aus `node_modules` kopiert.

## Lichess-Token (optional)

Für den direkten Studien-Import braucht die App einen Token mit dem Scope
**`study:write`**:

1. <https://lichess.org/account/oauth/token/create?scopes%5B%5D=study%3Awrite>
2. Beschreibung z. B. „Partie-Check“, nur `study:write` anhaken.
3. Token kopieren (`lip_…`), unter „Einstellungen → Lichess-Token“ einfügen und
   „Speichern & prüfen“ klicken.

Ohne Token funktioniert alles außer dem direkten Anlegen von Studien; die PGN-Batches
stehen dann zum Download bereit. Der Token wird nur an `lichess.org` geschickt.

## Eigene Engine laden

Unter **Engine → Eigene Engine verwenden**:

1. Engine-Skript (`.js`) und – falls getrennt – die `.wasm`-Datei auswählen.
2. „Hochladen & testen“: Die App speichert beide Dateien in IndexedDB und prüft, ob die
   Engine auf `uci` antwortet.
3. Die aktive Engine lässt sich jederzeit umschalten; „Eigene Engine entfernen“ löscht
   die Dateien wieder.

Bezugsquellen: npm-Paket `stockfish` (Ordner `src/`) oder die Release-Archive von
<https://github.com/official-stockfish/Stockfish/releases>. Es muss ein **WASM-Build für
den Browser** sein, keine Windows-/Linux-Binärdatei.

Technischer Hintergrund: Stockfish lädt seine WASM-Datei relativ zum eigenen Skriptpfad.
Eine aus Dateien geladene Engine läuft aber aus einem Blob-Worker, dessen Pfad ins Leere
zeigt. Die App ersetzt deshalb im Skript den WASM-Dateinamen durch eine `data:`-URL –
der Emscripten-Loader erkennt das und überspringt die Pfadbildung. Builds, die die
WASM-Datei bereits einbetten, funktionieren ohne Anpassung.

Bereits gecachte Stellungen werden nach einem Engine-Wechsel **nicht** neu bewertet:
Der Cache gehört zur Datenbank, nicht zur Engine. Wer neu bewerten will, leert den Cache
über die Einstellungen.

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
/                    Startseite (index.html) und App (app.html), vite.config.js, package.json
src/                 Browser-Code
  db.js              SQLite/WASM + IndexedDB-Persistenz, Import/Export, Engine-Dateien
  elo.js             FIDE-Simulation, Umrechnung Online → FIDE
  analyse.js         Plattform-Vergleich (Form, Trend, Buckets)
  wertung.js         Turnierleistung, FIDE-Erstwertung, DWZ
  detectors.js       Trainingsbefunde (PGN-Replay)
  engine.js          Stockfish-Worker, Engine-Auswahl, Eval-Cache
  api.js             lokaler Router für alle /api-Aufrufe
  main.js            Oberfläche
public/engine/       Stockfish-Build (beim Build erzeugt, nicht im Repo)
scripts/             copy-engine.mjs
tests/               Paritätstest + Fixture-Generator
oracle/              Python-Rechenkerne als Prüfmaßstab (nicht deployt)
data/                lokale Datenbanken – nicht im Repo
```

## Tests

```powershell
python -m pip install -r oracle/requirements.txt
python tests/make_fixtures.py     # erzeugt Fixtures aus data/fide.db (nur lesend)
npm test                          # Parität gegen die Python-Ergebnisse
```

`npm test` vergleicht 21.372 Werte der Browser-Portierung mit den Ergebnissen der
Python-Rechenkerne aus `oracle/`. Die Fixtures enthalten echte Partien und sind deshalb
**nicht** im Repository; `make_fixtures.py` liest ausschließlich die lokale
`data/fide.db`.

Die frühere FastAPI-App (Oberfläche, Login, `/setup`) ist nicht mehr enthalten und
steht ausschließlich in der Git-Historie (Commit `698fb1a`).

## Grenzen

- Das FIDE-Elo ist **simuliert**, keine offizielle Wertung: keine Ratingperioden,
  keine Turnierhomogenität, keine Inaktivitätsregeln.
- Offsets und Startwert sind Annahmen, keine Messung. Ein echtes OTB-Rating lässt sich
  als Anker hinterlegen.
- „Matt in N“ hängt von Suchtiefe, Zeit und **Engine-Build** ab; tiefere Analysen oder
  eine andere Engine können Grenzfälle verschieben. Der Cache wird dabei nicht
  automatisch überschrieben.
- „FIDE“ und das FIDE-Logo sind Marken der Fédération Internationale des Échecs. Diese
  App steht in keiner Verbindung zur FIDE und ist von ihr weder geprüft noch anerkannt.
  „Lichess“ und „Chess.com“ sind Marken ihrer jeweiligen Inhaber.

## Lizenz

Copyright (C) 2026 Markus Otterbein.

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
Wer eine eigene Engine lädt, nutzt dafür deren Lizenzbedingungen.
