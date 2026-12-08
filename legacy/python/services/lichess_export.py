"""Chess.com-Partien mit Auffaelligkeiten als Lichess-Studien exportieren.

Die Partien werden nach Trainingsbefund gruppiert (Mattsetzen, verpasste Matts,
verspielte Gewinnstellungen, Zeitverluste, Eroeffnungsschwaechen) und als
PGN-Batches geschrieben. Mit Lichess-Token werden daraus per API direkt
Studien angelegt und die Partien als Kapitel importiert.

Lichess-Limits (API):
  * Eine Studie fasst hoechstens 64 Kapitel.
  * ``POST /api/study/{id}/import-pgn`` legt pro Partie ein Kapitel an.
  * Eine neue Studie enthaelt schon ein leeres Startkapitel -> 63 Partien/Studie.
  * Maximal 30 neue Studien pro Tag und Account.
"""
import json
import io
import os
import re
import time
import urllib.error
import urllib.parse
import urllib.request

import chess.pgn

from . import detectors, paths, storage

EXPORT_ROOT = os.path.join(paths.EXPORT_DIR, "lichess")

API = "https://lichess.org"
STUDY_MAX_CHAPTERS = 64
CHAPTERS_PER_STUDY = STUDY_MAX_CHAPTERS - 1
HTTP_TIMEOUT = 90

NAME_PREFIX = "Chess.com-Training – "

CATEGORIES = (
    ("mate", "Mattsetzen"),
    ("missed", "Matt verpasst"),
    ("squandered", "Gewinnstellung verspielt"),
    ("time", "Zeitverlust"),
    ("opening", "Eröffnungsschwäche"),
)

_SLUG_RE = re.compile(r"^[a-z0-9][a-z0-9-]*$")
_USER_RE = re.compile(r"^[A-Za-z0-9_-]{1,64}$")


def export_dir(user_key):
    """Exportordner je Nutzer (getrennt, damit keine PGNs geteilt werden)."""
    if not user_key or not _USER_RE.match(str(user_key)):
        raise ValueError("Ungueltiger Nutzer fuer den Export.")
    path = os.path.join(EXPORT_ROOT, str(user_key))
    os.makedirs(path, exist_ok=True)
    return path


def collect(games, username):
    """Partien mit Auffaelligkeiten sammeln: Liste von {game, tags}.

    Reine Chess.com-Partien; die Lichess-Partien liegen dort bereits als
    analysierbare Partien vor und werden nicht dupliziert.
    """
    evals = storage.load_all_evals()
    weak = {w["name"] for w in detectors.weak_openings(games)}
    out = []

    for g in games:
        if g.get("source") != "chesscom":
            continue
        ev = detectors._replay_cached(g, username)
        if not ev:
            continue

        tags = {}

        failed = [sc["combo"] for sc in ev["mate_scenarios"].values()
                  if sc["status"] != "umgewandelt"]
        if failed:
            tags["mate"] = "Mattsetzen " + "/".join(sorted(set(failed)))

        missed = squandered = 0
        for fen in ev.get("user_fens", []):
            e = evals.get(fen)
            if not e:
                continue
            if e["mate_ply"] and e["mate_ply"] > 0:
                missed += 1
            elif e["score_cp"] and e["score_cp"] >= 300 and not ev["user_win"]:
                squandered += 1
        if missed:
            tags["missed"] = "Matt verpasst (%d)" % missed
        if squandered:
            tags["squandered"] = "Gewinnstellung verspielt (%d)" % squandered

        if ev["lost_on_time"]:
            tags["time"] = ("Zeitverlust trotz Materialvorteil"
                            if ev["lost_on_time_ahead"] else "Zeitverlust")

        opening = g.get("opening") or g.get("eco")
        if opening in weak:
            tags["opening"] = "Eroeffnung: %s" % opening

        if tags:
            out.append({"game": g, "tags": tags})
    return out


def _study_name(title, index, total):
    name = NAME_PREFIX + title
    if total > 1:
        name += " (%d/%d)" % (index + 1, total)
    return name[:100]


def build(games, username, user_key):
    """PGN-Batches je Befund schreiben und Metadaten zurueckgeben."""
    entries = collect(games, username)
    out_dir = export_dir(user_key)
    for fn in os.listdir(out_dir):
        if fn.endswith(".pgn"):
            try:
                os.remove(os.path.join(out_dir, fn))
            except OSError:
                pass

    categories = []
    unique_games = {e["game"]["id"] for e in entries}

    for key, title in CATEGORIES:
        items = [e for e in entries if key in e["tags"]]
        if not items:
            continue
        items.sort(key=lambda e: e["game"].get("played_at") or 0)
        chunks = [items[i:i + CHAPTERS_PER_STUDY]
                  for i in range(0, len(items), CHAPTERS_PER_STUDY)]
        studies = []
        for idx, chunk in enumerate(chunks):
            slug = key if len(chunks) == 1 else "%s-%d" % (key, idx + 1)
            pgn = "\n\n".join(e["game"]["pgn"].strip() for e in chunk) + "\n"
            path = os.path.join(out_dir, slug + ".pgn")
            with open(path, "w", encoding="utf-8", newline="\n") as fh:
                fh.write(pgn)
            studies.append({
                "slug": slug,
                "name": _study_name(title, idx, len(chunks)),
                "games": len(chunk),
                "bytes": len(pgn.encode("utf-8")),
                "download": "/api/export/lichess/pgn/" + slug,
            })
        categories.append({
            "key": key,
            "title": title,
            "games": len(items),
            "studies": studies,
        })

    return {
        "games": len(unique_games),
        "categories": categories,
        "studies": sum(len(c["studies"]) for c in categories),
        "chapters_per_study": CHAPTERS_PER_STUDY,
    }


def file_path(slug, user_key):
    if not _SLUG_RE.match(slug or ""):
        return None
    path = os.path.join(export_dir(user_key), slug + ".pgn")
    return path if os.path.isfile(path) else None


def _api_post(path, fields, token):
    data = urllib.parse.urlencode(fields).encode("utf-8")
    req = urllib.request.Request(
        API + path,
        data=data,
        method="POST",
        headers={
            "Authorization": "Bearer " + token,
            "Content-Type": "application/x-www-form-urlencoded",
            "Accept": "application/json",
        },
    )
    with urllib.request.urlopen(req, timeout=HTTP_TIMEOUT) as resp:
        body = resp.read().decode("utf-8", "replace")
    return json.loads(body) if body.strip() else {}


def create_study(token, name, visibility="unlisted"):
    """Neue Lichess-Studie anlegen (OAuth-Scope ``study:write``)."""
    return _api_post("/api/study", {
        "name": name[:100],
        "visibility": visibility,
        "computer": "everyone",
        "explorer": "everyone",
        "cloneable": "everyone",
        "shareable": "everyone",
        "chat": "everyone",
    }, token)["id"]


def import_pgn(token, study_id, pgn):
    """PGN in eine bestehende Studie importieren (Kapitel pro Partie)."""
    _api_post("/api/study/%s/import-pgn" % study_id, {"pgn": pgn}, token)


def _study_chapters(token, study_id):
    """Kapitel einer Studie als [{"id", "name", "empty"}].

    Die Kapitel-IDs stehen im PGN-Export in ``[ChapterURL]`` (…/study/<id>/<chapterId>).
    Ein Kapitel ohne Zug gilt als leer.
    """
    req = urllib.request.Request(
        API + "/api/study/%s.pgn" % study_id,
        headers={"Authorization": "Bearer " + token, "Accept": "application/x-chess-pgn"},
    )
    with urllib.request.urlopen(req, timeout=HTTP_TIMEOUT) as resp:
        text = resp.read().decode("utf-8", "replace")

    out = []
    fh = io.StringIO(text)
    while True:
        game = chess.pgn.read_game(fh)
        if game is None:
            break
        url = game.headers.get("ChapterURL", "")
        chapter_id = url.rstrip("/").rsplit("/", 1)[-1] if url else ""
        out.append({
            "id": chapter_id,
            "name": game.headers.get("ChapterName", ""),
            "empty": game.next() is None,
        })
    return out


def delete_chapter(token, study_id, chapter_id):
    req = urllib.request.Request(
        API + "/api/study/%s/%s" % (study_id, chapter_id),
        method="DELETE",
        headers={"Authorization": "Bearer " + token},
    )
    with urllib.request.urlopen(req, timeout=HTTP_TIMEOUT) as resp:
        return resp.status


def prune_empty_chapters(token, study_id):
    """Leere Kapitel einer Studie loeschen (das leere Startkapitel).

    Lichess legt bei jeder neuen Studie ein leeres Kapitel an und verlangt, dass
    mindestens eines bleibt - bei nur einem Kapitel wird deshalb nichts geloescht.
    Liefert die Anzahl geloeschter Kapitel.
    """
    chapters = _study_chapters(token, study_id)
    if len(chapters) <= 1:
        return 0
    removed = 0
    for ch in chapters:
        if ch["empty"] and ch["id"]:
            try:
                delete_chapter(token, study_id, ch["id"])
                removed += 1
            except urllib.error.HTTPError:
                pass
            time.sleep(0.3)
    return removed


def import_all(data, token, visibility, user_key, progress_cb=None):
    """Alle gebauten Batches als Studien anlegen. Liefert Ergebnisliste."""
    results = []
    for cat in data["categories"]:
        for st in cat["studies"]:
            path = file_path(st["slug"], user_key)
            if not path:
                results.append({"name": st["name"], "ok": False,
                                "error": "PGN-Datei fehlt - bitte neu erzeugen."})
                continue
            entry = {"name": st["name"], "games": st["games"], "ok": False}
            try:
                study_id = create_study(token, st["name"], visibility)
                entry["study_id"] = study_id
                entry["url"] = "%s/study/%s" % (API, study_id)
                with open(path, encoding="utf-8") as fh:
                    import_pgn(token, study_id, fh.read())
                entry["removed_empty"] = prune_empty_chapters(token, study_id)
                entry["ok"] = True
            except urllib.error.HTTPError as e:
                detail = e.read().decode("utf-8", "replace")[:300]
                entry["error"] = "HTTP %d: %s" % (e.code, detail or e.reason)
            except Exception as e:  # Netz, JSON, Zeitlimit
                entry["error"] = str(e)
            results.append(entry)
            if progress_cb:
                progress_cb(entry)
            time.sleep(0.4)
    return results
