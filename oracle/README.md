# Oracle: Rechenkerne als Prüfmaßstab

Dieses Paket enthält **nur** die Fachlogik der früheren Python-App: Elo-Simulation,
Plattform-Vergleich, Turnierleistung/DWZ, Trainingsbefunde und den Studien-Export.

Es wird **nicht** ausgeliefert und **nicht** deployt. Es hat seinen Zweck darin, die
Browser-Portierung unter `src/` unabhängig zu prüfen:

```powershell
python tests/make_fixtures.py   # schreibt tests/fixtures/*.json aus data/fide.db (nur lesend)
npm test                        # vergleicht 21.372 Werte der JS-Portierung damit
```

## Abhängigkeiten

```powershell
python -m pip install -r oracle/requirements.txt
```

## Pfade

`oracle/env.py` löst `.env` und `data/` eine Ebene höher auf – also im
Repository-Wurzelverzeichnis. `FIDA_DATA_DIR` lenkt das Datenverzeichnis um
(z. B. auf ein temporäres Verzeichnis in Tests).

## Die alte App

Die FastAPI-Version mit Oberfläche, Login und `/setup` ist nicht mehr enthalten.
Sie bleibt über den Git-Tag `python-app-v1` vollständig abrufbar:

```powershell
git show python-app-v1:app.py
```

## Regel bei Formeländerungen

Erst `src/` anpassen, dann `python tests/make_fixtures.py` und `npm test` erneut
ausführen. Der Paritätstest muss null Abweichungen melden, sonst beschreibt die
Seite „Methodik“ nicht mehr, was die App wirklich rechnet.
