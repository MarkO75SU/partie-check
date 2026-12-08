# Lizenz und Bestandteile von Drittanbietern

Partie-Check steht als Ganzes unter der **GNU General Public License, Version 3**
(`GPL-3.0-only`). Der vollständige Lizenztext liegt in [`LICENSE`](LICENSE).
Quellcode: <https://github.com/MarkO75SU/partie-check>

Wer die gebaute App weitergeben möchte, darf das – muss aber den Quellcode
mitliefern und die App ebenfalls unter GPL-3.0 stellen.

## Eigener Code

Copyright (C) 2026 Markus Otterbein

## Mitgelieferte Bibliotheken

| Bestandteil | Version | Lizenz | Copyright / Quelle |
|---|---|---|---|
| [chess.js](https://github.com/jhlywa/chess.js) | 1.4 | BSD-2-Clause | Copyright (c) 2023, Jeff Hlywa |
| [chessground](https://github.com/lichess-org/chessground) | 9.0.1 | **GPL-3.0** | Copyright (c) 2014–2023, lichess.org |
| [sql.js](https://github.com/sql-js/sql.js) | 1.13 | MIT | Copyright (c) 2017, Alon Zakai |
| [Chart.js](https://www.chartjs.org/) | 4.4.1 | MIT | Copyright (c) 2014–2024, Chart.js Contributors |
| [Stockfish](https://stockfishchess.org/) (WASM, Build `lite-single`) | 17.1 | **GPL-3.0** | Copyright (C) 2004–2025, T. Romstad, M. Costalba, J. Kiiski, G. Linscott et al. |

Die Lizenztexte der GPL-3.0-Bestandteile:

- Stockfish: `public/engine/Copying.txt` (wird beim Build aus
  `node_modules/stockfish/Copying.txt` kopiert)
- chessground: `src/vendor/chessground.esm.js` – die Datei stammt
  unverändert aus dem npm-Paket `chessground@9.0.1`

Die BSD-, MIT- und GPL-Lizenztexte bleiben von der GPL-3.0 der App unberührt;
sie gelten jeweils für den betreffenden Bestandteil weiter.

Wer über „Engine → Eigene Engine“ einen anderen Build lädt, verwendet diesen
unter dessen eigenen Lizenzbedingungen. Die App gibt die Datei nicht weiter.

## Nicht mitgeliefert

- Die Datenbank `data/fide.db` mit den Partien ist **nicht** Teil des
  Repositories. Jede Person, die die App nutzt, hält ihre eigenen Daten lokal
  im Browser.
- Die Test-Fixtures (`tests/fixtures/`) enthalten echte Partien und sind
  deshalb ebenfalls nicht im Repository. Sie lassen sich mit
  `python tests/make_fixtures.py` aus der eigenen Datenbank erzeugen.
