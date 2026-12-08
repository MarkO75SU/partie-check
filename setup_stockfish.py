"""Beschafft Stockfish automatisch (offizielle GitHub-Releases) und traegt den Pfad ein."""
import io
import os
import shutil
import sys
import zipfile

import httpx

from services import paths, storage

BASE = os.path.dirname(os.path.abspath(__file__))
EDIR = os.path.join(paths.DATA_DIR, "engine")
UA = {"User-Agent": "fide-rechner/0.1 (personal local tool)"}


def find_existing():
    # PATH
    p = shutil.which("stockfish") or shutil.which("stockfish.exe")
    if p:
        return p
    # data/engine
    if os.path.isdir(EDIR):
        for fn in sorted(os.listdir(EDIR)):
            if fn.lower().endswith(".exe") and "stockfish" in fn.lower():
                return os.path.join(EDIR, fn)
    return None


def pick_asset(assets):
    """Bevorzugt avx2, dann bmi2, dann sse41, dann base (x86-64, Windows)."""
    names = [a["name"] for a in assets if "windows" in a["name"].lower()]
    zips = [n for n in names if n.lower().endswith(".zip")]
    priority = ["avx2", "bmi2", "sse41-popcnt", "modern", "x86-64"]
    for p in priority:
        for n in zips:
            if p in n.lower():
                return n
    # Fallback: erstes x86-64 zip
    for n in zips:
        if "x86-64" in n.lower():
            return n
    return zips[0] if zips else None


def main():
    # Dieses Werkzeug richtet die Engine fuer das Betreiberkonto ein.
    storage.set_db(paths.OWNER_DB)
    existing = find_existing()
    if existing:
        print("Stockfish gefunden:", existing)
        storage.set_setting("engine_path", existing)
        return

    print("Lade Release-Infos von GitHub ...")
    rel = httpx.get("https://api.github.com/repos/official-stockfish/Stockfish/releases/latest",
                    headers=UA, timeout=60).json()
    tag = rel.get("tag_name", "latest")
    asset_name = pick_asset(rel.get("assets", []))
    if not asset_name:
        print("Kein passendes Windows-Asset gefunden.")
        sys.exit(1)
    asset = next(a for a in rel["assets"] if a["name"] == asset_name)
    url = asset["browser_download_url"]
    size_mb = asset.get("size", 0) / 1e6
    print("Download %s (%.1f MB) ..." % (asset_name, size_mb))
    os.makedirs(EDIR, exist_ok=True)
    r = httpx.get(url, headers=UA, timeout=600, follow_redirects=True)
    r.raise_for_status()
    zpath = os.path.join(EDIR, asset_name)
    with open(zpath, "wb") as f:
        f.write(r.content)
    print("Entpacke ...")
    with zipfile.ZipFile(zpath) as z:
        for name in z.namelist():
            base = os.path.basename(name)
            if base.lower().endswith(".exe") and "stockfish" in base.lower():
                dest = os.path.join(EDIR, base)
                with z.open(name) as src, open(dest, "wb") as out:
                    shutil.copyfileobj(src, out)
                print("Extrahiert:", dest)
                storage.set_setting("engine_path", dest)
                os.remove(zpath)
                print("Fertig. Engine-Pfad gespeichert.")
                return
    print("Keine .exe im Archiv gefunden:", asset_name)


if __name__ == "__main__":
    main()
