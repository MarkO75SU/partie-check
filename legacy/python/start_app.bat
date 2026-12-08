@echo off
setlocal EnableExtensions
title FIDE-Rechner
cd /d "%~dp0"

echo ==============================================
echo   FIDE-Rechner  -  lokaler Start
echo ==============================================
echo.

rem --- Python finden ------------------------------------------------------
set "PY=python"
python -V >nul 2>nul
if errorlevel 1 (
    py -3 -V >nul 2>nul
    if errorlevel 1 (
        echo [FEHLER] Python 3 wurde nicht gefunden.
        echo          Download: https://www.python.org/downloads/
        echo          Beim Setup "Add python.exe to PATH" aktivieren.
        echo.
        pause
        exit /b 1
    )
    set "PY=py -3"
)

rem --- Abhaengigkeiten pruefen (einmalige Installation) -------------------
%PY% -c "import fastapi, uvicorn, httpx, chess" >nul 2>nul
if errorlevel 1 (
    echo [Setup] Installiere benoetigte Pakete ...
    %PY% -m pip install --quiet -r "%~dp0requirements.txt"
    if errorlevel 1 (
        echo [FEHLER] Installation fehlgeschlagen.
        pause
        exit /b 1
    )
)

rem --- 1/3 Alte Instanzen beenden (nur Prozesse dieser App) ---------------
echo [1/3] Beende alte Instanzen der App ...
powershell -NoProfile -ExecutionPolicy Bypass -Command "$proj='%~dp0'; Get-CimInstance Win32_Process | Where-Object { $_.Name -eq 'python.exe' -and $_.CommandLine -and $_.CommandLine.IndexOf($proj,[StringComparison]::OrdinalIgnoreCase) -ge 0 } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }; Get-Process -Name stockfish* -ErrorAction SilentlyContinue | Where-Object { $_.Path -and $_.Path.IndexOf($proj,[StringComparison]::OrdinalIgnoreCase) -ge 0 } | Stop-Process -Force -ErrorAction SilentlyContinue; Start-Sleep -Milliseconds 500" >nul 2>nul

rem --- 2/3 Freien Port suchen (8000-8020, sonst vom System) ---------------
echo [2/3] Suche freien Port ...
set "PORT="
for /f "usebackq delims=" %%P in (`powershell -NoProfile -ExecutionPolicy Bypass -Command "$p=0; foreach($t in 8000..8020){ try { $l=[System.Net.Sockets.TcpListener]::new([System.Net.IPAddress]::Loopback,$t); $l.Start(); $l.Stop(); $p=$t; break } catch {} }; if($p -eq 0){ try { $l=[System.Net.Sockets.TcpListener]::new([System.Net.IPAddress]::Loopback,0); $l.Start(); $p=$l.LocalEndpoint.Port; $l.Stop() } catch {} }; $p"`) do set "PORT=%%P"

if not defined PORT set "PORT=0"
if "%PORT%"=="0" (
    echo       Port-Ermittlung fehlgeschlagen - run.py waehlt selbst.
    set "PORTARG="
) else (
    echo       Freier Port: %PORT%
    set "PORTARG=--port %PORT%"
)

rem --- 3/3 Server starten (oeffnet den Browser, sobald er laeuft) ---------
echo [3/3] Starte Server ...
echo.
%PY% -u "%~dp0run.py" %PORTARG% %*
set "EXITCODE=%ERRORLEVEL%"

echo.
if "%EXITCODE%"=="-1" (
    echo Diese Instanz wurde von einer neueren beendet.
    exit /b 0
)
if not "%EXITCODE%"=="0" (
    echo [FEHLER] Server wurde mit Code %EXITCODE% beendet.
    echo         Details stehen oben in der Ausgabe.
    pause
    exit /b %EXITCODE%
)

echo Server beendet. Fenster kann geschlossen werden.
ping -n 3 127.0.0.1 >nul
exit /b 0
