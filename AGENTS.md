# AGENTS.md — Arbeitsregeln für dieses Projekt

## Gesamtdokumentation ist Pflicht

**Jede Änderung an der App wird im selben Arbeitsgang in `docs/GESAMTDOKU.md` nachgezogen –
immer, ohne Ausnahme.** Betroffen sind je nach Änderung:

- neue/entfernte/umbenannte Dateien → §4 „Jede Datei"
- Schema, Einstellungsschlüssel, Migrationen → §5 „Datenmodell"
- Formeln, Schwellen, Parameter → §6 „Berechnungen"
- neue/geänderte Abläufe und API-Routen → §7 „Abläufe"
- Skripte, Ports, Deployment, Tests → §8 „Betrieb"
- neue Fachbegriffe → §9 „Glossar"
- Struktur, Schichten, Abhängigkeiten → §3 „Architektur"

Zusätzlich muss die Seite „Methodik" in `app.html` (`#methodik`) stimmen, weil sie die
öffentliche Kurzfassung ist. Ein Commit ohne Doku-Nachzug gilt als unfertig.

## Chess.com-Partien üben → PGN exportieren → in Lichess einfügen

**Auslöser:** Sobald ich (der Agent) vorschlage oder die App vorschlägt, Chess.com-Partien
zu üben (z. B. Detektoren in `src/detectors.js` bzw. der Referenz
`oracle/detectors.py`, Training-Tab, „verspielte
Gewinnstellungen“, „verpasste Matts“ aus Chess.com), gilt zusätzlich immer:

> Die betroffenen Chess.com-Partien als **PGN exportieren** und **in Lichess einfügen**,
> damit dort analysiert/geübt werden kann.

### Vorgehen

1. **Partien bestimmen**
   - Aus der lokalen DB (`data/fide.db`, Tabelle `games`, Spalte `source = 'chesscom'`)
     die konkreten Partien auswählen, die zum Trainingsbefund gehören
     (z. B. per `id` — bei Chess.com die `uuid` —, `played_at`, Gegner, `opening`).
   - Bei unklarer Auswahl **nachfragen**, welche Partien/Zeitraum gemeint sind —
     keinen kompletten Account-Verlauf exportieren.

2. **PGN erzeugen**
   - Bevorzugt die bereits gespeicherte Spalte `pgn` lesen
     (`SELECT pgn FROM games WHERE source='chesscom' AND ...`).
   - Fehlt die Partie lokal: über die offizielle Chess.com-API nachladen
     (`https://api.chess.com/pub/player/<user>/games/YYYY/MM`, Feld `games[].pgn`).
     Username aus den Settings (`username`, Standard leer – kein fest eingetragener
     Name im Code), nur `time_class: rapid`.
   - Mehrere Partien als **ein PGN-Text** aneinanderhängen (jede Partie mit eigenem
     `[Event ...]`-Header, Leerzeile dazwischen), damit Lichess sie als Sammlung erkennt.

3. **In Lichess einfügen**
   - **Komfortabel:** Training-Tab → „Auffällige Partien → Lichess-Studien“ (Modul
     `src/export.js`, Referenz `oracle/lichess_export.py`). Ohne Token
     entstehen PGN-Batches zum Download, mit Token (`study:write`) legt die App die Studien
     direkt an.
   - **Einzelpartie:** `https://lichess.org/import` öffnen, PGN in das Textfeld einfügen,
     „Import game“ ausführen (anonym möglich).
   - **Mehrere Partien von Hand:** neues Lichess-Study anlegen (`https://lichess.org/study`)
     → „Import PGN“ → PGN-Text einfügen → Study speichern.
     Alternativ per API `POST https://lichess.org/api/import` mit Formfeld `pgn`
     (nur für eine Partie; Studien-Import braucht `study:write`).
   - Danach **verifizieren** (frische Seite/URL prüfen) und den Link zurückgeben.

4. **Rückmeldung**
   - Kurz berichten: Anzahl Partien, Zeitraum/Gegner, Lichess-Link(s), ggf. übersprungene
     Partien mit Grund (kein PGN, abgebrochen, Variante).

### Grenzen

- Keine Chess.com-Zugangsdaten verwenden oder abfragen; nur die öffentliche API bzw.
  die lokale DB.
- Export nur für den konkreten Trainingsanlass, nicht „alles auf Vorrat“.
- Nichts in Lichess überschreiben/löschen; nur neu importieren.
