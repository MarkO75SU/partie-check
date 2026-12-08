# Python-Referenz (nicht mehr ausgeliefert)

Diese Fassung war die ursprüngliche App: FastAPI, SQLite auf der Platte, Stockfish als
Unterprozess. Sie ist **nicht** das Produkt – ausgeliefert wird die statische Browser-App
unter [`web/`](../../web).

Sie bleibt im Repository, weil sie zwei Aufgaben erfüllt:

1. **Orakel für die Paritätsprüfung.** `web/tests/parity.mjs` vergleicht 21.372 Werte der
   JS-Portierung mit Erwartungswerten, die hier erzeugt wurden. Ohne diese Fassung gäbe es
   keine unabhängige Kontrolle der Formeln.
2. **Erzeuger der Test-Fixtures.** `web/tests/make_fixtures.py` importiert
   `services/` und schreibt `web/tests/fixtures/*.json`.

## Pfade

`.env` und `data/` liegen weiterhin im **Repository-Wurzelverzeichnis**, nicht hier.
`services/env.py` und `services/paths.py` lösen das über drei Ebenen nach oben auf.

| Variable | Wirkung |
|---|---|
| `FIDA_DATA_DIR` | lenkt das Datenverzeichnis um (z. B. temporär im Test) |
| `FIDA_HOST` | Bind-Adresse, Standard `127.0.0.1` |

Standard-Datenbank: `../../data/fide.db`.

## Starten

```powershell
cd legacy/python
python -m pip install -r requirements.txt
python run.py            # sucht einen freien Port ab 8000, öffnet den Browser
```

Es gibt weiterhin die alten Endpunkte inklusive `/setup` (Betreiberkonto anlegen). Das
gehört zum verworfenen Mehrbenutzer-Umbau; für die Browser-App ist es ohne Bedeutung.

## Was hier noch aktuell ist

Die Rechenkerne `elo.py`, `analyse.py`, `wertung.py`, `detectors.py` und
`lichess_export.py` sind die fachliche Referenz. Wird eine Formel geändert, muss sie in
`web/src/` nachgezogen und danach `make_fixtures.py` + `npm run test` erneut ausgeführt
werden – sonst weicht die Dokumentation unter „Methodik“ von der Wirklichkeit ab.
