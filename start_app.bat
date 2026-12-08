@echo off
setlocal EnableDelayedExpansion
chcp 65001 >nul
title Partie-Check
cd /d "%~dp0"

rem ---------------------------------------------------------------------------
rem  Partie-Check lokal starten
rem
rem  Standard: baut die App und startet den lokalen Server (Port ab 4173),
rem  danach oeffnet sich der Browser.
rem
rem  Optionen:
rem    start_app.bat dev            Entwicklungsmodus (Port ab 5173, ohne Build)
rem    start_app.bat --no-browser   Server starten, Browser nicht oeffnen
rem    start_app.bat help           diese Hilfe anzeigen
rem ---------------------------------------------------------------------------

set "MODE=prod"
set "OPEN=1"
set "PORTBASE=4173"

:parse
if "%~1"=="" goto start
if /i "%~1"=="dev" set "MODE=dev"
if /i "%~1"=="--dev" set "MODE=dev"
if /i "%~1"=="--no-browser" set "OPEN=0"
if /i "%~1"=="-n" set "OPEN=0"
if /i "%~1"=="help" goto help
if /i "%~1"=="--help" goto help
if /i "%~1"=="/?" goto help
shift
goto parse

:start
echo ==============================================
echo   Partie-Check
echo   Lichess- und Chess.com-Partien lokal auswerten
echo ==============================================
echo.

rem --- Node.js pruefen -------------------------------------------------------
where node >nul 2>nul
if errorlevel 1 goto nonode
for /f "delims=" %%v in ('node -p "process.versions.node.split('.')[0]" 2^>nul') do set "NODE_MAJOR=%%v"
if not defined NODE_MAJOR goto nonode
if !NODE_MAJOR! LSS 20 goto oldnode
echo Node.js gefunden: Version !NODE_MAJOR!

rem --- Abhaengigkeiten -------------------------------------------------------
if not exist "node_modules\vite\package.json" (
  echo [1/3] Installiere Abhaengigkeiten ... das dauert beim ersten Mal kurz.
  call npm install --no-fund --no-audit
  if errorlevel 1 goto installfail
) else (
  echo [1/3] Abhaengigkeiten vorhanden.
)

rem --- Bauen ----------------------------------------------------------------
if /i "%MODE%"=="prod" (
  echo [2/3] Baue die App ...
  call npm run build
  if errorlevel 1 goto buildfail
) else (
  echo [2/3] Entwicklungsmodus - kein Build.
  set "PORTBASE=5173"
)

rem --- Adresse: bewusst immer dieselbe ------------------------------------------
rem Die lokalen Daten (IndexedDB) haengen am Ursprung "http://localhost:PORT".
rem Ein anderer Port oder 127.0.0.1 statt localhost waere ein anderer Speicher -
rem die App waere dann leer, obwohl die Daten noch da sind. Deshalb: fester
rem Port, und wenn er belegt ist, lieber nachfragen als still wechseln.
set "PORT=%PORTBASE%"
set "PORTRC=0"
powershell -NoProfile -Command "try { $r = Invoke-WebRequest -Uri 'http://localhost:%PORTBASE%/' -UseBasicParsing -TimeoutSec 2; if ($r.Content -match 'Partie-Check') { Start-Process 'http://localhost:%PORTBASE%/app.html'; exit 3 } else { exit 2 } } catch { exit 0 }"
if errorlevel 3 (
  echo [i] Partie-Check laeuft bereits auf Port %PORTBASE% - der Browser wird geoeffnet.
  echo     Deine Daten liegen unter http://localhost:%PORTBASE%/app.html
  ping -n 4 127.0.0.1 >nul 2>nul
  goto end
)
if errorlevel 2 (
  echo [FEHLER] Port %PORTBASE% ist von einem anderen Programm belegt.
  echo.
  echo   Bitte dieses Programm beenden und start_app.bat erneut ausfuehren.
  echo   Ein anderer Port wuerde deine lokalen Partien nicht finden.
  echo.
  pause
  exit /b 1
)

echo [3/3] Server startet unter http://localhost:%PORT%/app.html
echo.
echo   Beenden mit Strg+C oder durch Schliessen dieses Fensters.
echo.

rem --- Browser oeffnen, sobald der Server antwortet ----------------------------
if "%OPEN%"=="1" (
  start "" /b powershell -NoProfile -WindowStyle Hidden -Command "for ($i=0; $i -lt 60; $i++) { try { Invoke-WebRequest -Uri 'http://localhost:%PORT%/' -UseBasicParsing -TimeoutSec 2 | Out-Null; Start-Process 'http://localhost:%PORT%/app.html'; break } catch { Start-Sleep -Milliseconds 500 } }"
)

if /i "%MODE%"=="prod" (
  call "node_modules\.bin\vite.cmd" preview --port %PORT% --strictPort
) else (
  call "node_modules\.bin\vite.cmd" --port %PORT% --strictPort
)

echo.
echo Server beendet.
goto end

rem --- Fehlerfaelle ----------------------------------------------------------
:nonode
echo.
echo [FEHLER] Node.js wurde nicht gefunden.
echo.
echo   Partie-Check braucht Node.js 20 oder neuer.
echo   Download: https://nodejs.org/  (LTS-Version, "Add to PATH" anhaken)
echo.
pause
exit /b 1

:oldnode
echo.
echo [FEHLER] Node.js ist zu alt: gefunden Version !NODE_MAJOR!, benoetigt wird 20 oder neuer.
echo   Download: https://nodejs.org/
echo.
pause
exit /b 1

:installfail
echo.
echo [FEHLER] "npm install" ist fehlgeschlagen.
echo   Pruefe deine Internetverbindung und starte das Skript erneut.
echo.
pause
exit /b 1

:buildfail
echo.
echo [FEHLER] Der Build ist fehlgeschlagen.
echo   Die Meldung oben nennt die Ursache. Bei fehlenden Abhaengigkeiten hilft:
echo     rmdir /s /q node_modules
echo     npm install
echo.
pause
exit /b 1

:help
echo.
echo Partie-Check starten
echo.
echo   start_app.bat                 App bauen und lokal starten (Port ab 4173)
echo   start_app.bat dev             Entwicklungsmodus mit Hot Reload (Port ab 5173)
echo   start_app.bat --no-browser    starten, aber keinen Browser oeffnen
echo   start_app.bat help            diese Hilfe
echo.
echo Voraussetzung: Node.js 20 oder neuer (https://nodejs.org/).
echo.
pause
exit /b 0

:end
endlocal
