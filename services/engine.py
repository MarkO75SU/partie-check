"""Einstellbare UCI-Schach-Engine (Stockfish u. a.) mit Hintergrund-Analyse + Cache."""
import os
import queue
import threading
import time

import chess
import chess.engine

from . import storage

# Wie viele Stellungen je Modus analysiert werden (Rest kommt aus dem Cache).
QUICK_STEP, QUICK_CAP = 4, 400
DEEP_STEP, DEEP_CAP = 2, 1200
# Nach so vielen Sekunden Leerlauf wird die Engine beendet (RAM/CPU frei),
# der Worker-Thread bleibt fuer neue Auftraege bestehen.
IDLE_RELEASE_SECONDS = 120


def configured_engine_path():
    """Engine-Pfad: eigene Einstellung, sonst serverweite Umgebungsvariable.

    Auf einem Hosting-Server kann der Betreiber Stockfish einmal zentral
    bereitstellen (``FIDA_ENGINE_PATH``); Nutzer ohne eigenen Pfad verwenden ihn.
    """
    path = (storage.get_setting("engine_path", "") or "").strip()
    if path:
        return path
    for var in ("FIDA_ENGINE_PATH", "STOCKFISH_PATH"):
        value = (os.environ.get(var) or "").strip().strip('"')
        if value:
            return value
    return ""


class EngineService:
    """Ein dauerhaft laufender Worker-Thread arbeitet die Warteschlange ab.

    Der Thread bleibt am Leben, damit keine Wettlaeufe zwischen "Analyse fertig"
    und "neue Analyse gestartet" entstehen (frueher blieben Auftraege liegen).
    """

    def __init__(self, db_path=None, user=None):
        self._engine = None
        self._thread = None
        self._queue = queue.Queue()
        self._lock = threading.Lock()
        self._started_at = 0.0
        self.db_path = db_path
        self.user = user
        self.status = {"state": "idle", "done": 0, "total": 0, "message": ""}

    # ---------------------------------------------------------------- Setup
    def available(self):
        return bool(configured_engine_path())

    def _open_engine(self, path):
        eng = chess.engine.SimpleEngine.popen_uci(path)
        s = storage.get_all_settings()
        try:
            eng.configure({"Threads": int(s.get("engine_threads", 2)),
                           "Hash": int(s.get("engine_hash", 256))})
        except Exception:
            pass
        return eng

    def test(self):
        """Oeffnet die konfigurierte Engine und gibt deren Namen zurueck."""
        path = configured_engine_path()
        if not path:
            return {"ok": False, "error": "Kein Engine-Pfad konfiguriert."}
        try:
            eng = self._open_engine(path)
            name = eng.id.get("name", "unbekannt")
            eng.quit()
            return {"ok": True, "name": name}
        except Exception as e:
            return {"ok": False, "error": str(e)}

    def _limit(self):
        s = storage.get_all_settings()
        secs = float(s.get("engine_seconds", 0.3) or 0)
        if secs > 0:
            return chess.engine.Limit(time=secs)
        return chess.engine.Limit(depth=int(s.get("engine_depth", 12) or 12))

    # ---------------------------------------------------------------- Worker
    def _ensure_worker(self):
        with self._lock:
            if self._thread is not None and self._thread.is_alive():
                return
            self._thread = threading.Thread(target=self._worker, daemon=True,
                                            name="engine-worker")
            self._thread.start()

    def _analyse_one(self, engine, fen):
        if storage.has_eval(fen):
            return
        board = chess.Board(fen)
        info = engine.analyse(board, self._limit())
        score = info["score"].relative
        mate_ply = score.mate() if score.is_mate() else None
        cp = score.score() if not score.is_mate() else None
        pv = info.get("pv") or []
        storage.set_eval(fen, cp, mate_ply, pv[0].uci() if pv else None,
                         info.get("depth", 0))

    def _release_engine(self):
        engine, self._engine = self._engine, None
        if engine is not None:
            try:
                engine.quit()
            except Exception:
                pass

    def _drain_queue(self):
        while True:
            try:
                self._queue.get_nowait()
            except queue.Empty:
                return
            self._queue.task_done()

    def _worker(self):
        # Der eigene Thread bekommt denselben Nutzerkontext wie die Anfrage,
        # damit der Eval-Cache in der richtigen Datenbank landet.
        if self.db_path:
            storage.set_db(self.db_path, self.user)
        path = configured_engine_path()
        while True:
            try:
                fen = self._queue.get(timeout=IDLE_RELEASE_SECONDS)
            except queue.Empty:
                self._release_engine()  # Leerlauf: Engine freigeben, Thread beenden
                return
            try:
                if self._engine is None:
                    self._engine = self._open_engine(path)
                self._analyse_one(self._engine, fen)
            except Exception as e:
                if self._engine is None:
                    # Engine liess sich nicht starten: Auftrag verwerfen und melden.
                    self.status.update({"state": "error",
                                        "message": "Engine startet nicht: %s" % e})
                    self._queue.task_done()
                    self._drain_queue()
                    return
                # einzelne Stellung fehlgeschlagen -> ueberspringen
            self._queue.task_done()
            self.status["done"] += 1
            if self._queue.unfinished_tasks == 0 and self.status.get("state") == "running":
                self.status.update({"state": "done", "done": self.status["total"],
                                    "message": "Analyse abgeschlossen"})

    # ---------------------------------------------------------------- Steuerung
    def analyze(self, fens):
        """Stellt die noch nicht analysierten Stellungen in die Warteschlange."""
        uniq = list(dict.fromkeys(fens))
        pending = [f for f in uniq if not storage.has_eval(f)]
        if not pending:
            self.status.update({"state": "done", "done": 0, "total": 0,
                                "message": "Alle Stellungen bereits analysiert"})
            return 0
        if self.status.get("state") != "running":
            self.status.update({"state": "running", "done": 0, "total": 0})
            self._started_at = time.monotonic()
        for fen in pending:
            self._queue.put(fen)
        self.status["total"] = self._queue.unfinished_tasks
        self.status["message"] = "Analysiere..."
        self._ensure_worker()
        return len(pending)

    def stop(self):
        """Bricht die laufende Analyse ab (offene Stellungen verwerfen)."""
        dropped = 0
        while True:
            try:
                self._queue.get_nowait()
            except queue.Empty:
                break
            self._queue.task_done()
            dropped += 1
        self.status.update({"state": "done", "total": self.status["done"],
                            "message": "Analyse abgebrochen"})
        return dropped

    def shutdown(self):
        try:
            if self._engine is not None:
                self._engine.quit()
        except Exception:
            pass
        self._engine = None

    def eta_seconds(self):
        """Geschaetzte Restzeit auf Basis des bisherigen Tempos."""
        if self.status.get("state") != "running":
            return None
        done = self.status.get("done") or 0
        total = self.status.get("total") or 0
        if done <= 0 or total <= done:
            return None
        elapsed = time.monotonic() - self._started_at
        if elapsed <= 0:
            return None
        return int((total - done) * elapsed / done)


def collect_fens(games, username, mode="quick"):
    """Kritische Stellungen (User am Zug) fuer die Engine-Analyse sammeln."""
    from . import detectors as det
    quick = mode != "deep"
    step = QUICK_STEP if quick else DEEP_STEP
    cap = QUICK_CAP if quick else DEEP_CAP
    fens = []
    for g in games:
        ev = det._replay_cached(g, username)
        if ev is None:
            continue
        if quick and not (ev["blunders"] or ev["lost_on_time"]
                          or ev["mate_scenarios"] or not ev["user_win"]):
            continue
        for i, fen in enumerate(ev.get("user_fens", [])):
            if i % step == 0:
                fens.append(fen)
                if len(fens) >= cap:
                    return fens
    return fens
