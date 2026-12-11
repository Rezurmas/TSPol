#!/usr/bin/env python
"""TSPol - okno aplikacji. Lokalny serwer (127.0.0.1) + interfejs w ui/index.html.

Uruchomienie:  pythonw gui.py   (albo TSPol.bat)
Opcje:         --no-window  tylko serwer (do testow w przegladarce),  --browser  otworz w zwyklej przegladarce
"""
from __future__ import annotations

import argparse
import json
import os
import re
import secrets
import shutil
import socket
import subprocess
import sys
import tempfile
import threading
import time
import uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlparse

import transkrypt as T

HERE = Path(__file__).resolve().parent
UI_DIR = HERE / "ui"
UI_FILE = UI_DIR / "index.html"
# pliki interfejsu podawane pod /ui/...: tylko te rozszerzenia i tylko proste nazwy (bez ../ i ukrytych plikow)
STATIC_TYPES = {".css": "text/css; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".woff2": "font/woff2"}
STATIC_NAME = re.compile(r"^(?:fonts/)?[A-Za-z0-9][A-Za-z0-9_-]*\.(?:css|js|woff2)$")
UPLOADS = Path(tempfile.gettempdir()) / "transkrypt_uploads"
SETTINGS = Path.home() / ".tspol" / "settings.json"        # zapamietane ustawienia okna (motyw, ruch, opcje); port jest losowy, wiec localStorage by przepadl
RESULTS = Path.home() / "Documents" / "transkrypt-wyniki"      # gdzie trafiaja wyniki plikow bez znanej sciezki (upload z przegladarki)
TOKEN = secrets.token_urlsafe(24)
NOWIN = 0x08000000 if os.name == "nt" else 0

LOCK = threading.RLock()
JOBS: list["Job"] = []
WAKE = threading.Event()
UI_OPTS: dict = {"accuracy": "best", "speakers": -1, "srt": True, "json": False, "fps": 0}   # ostatnie ustawienia z UI
OPT_KEYS = frozenset({"accuracy", "speakers", "srt", "json", "fps", "theme", "motion"})    # tylko te zapisuje /api/opts
BODY_MAX = 1 << 20                 # zapytania JSON (upload plikow ma osobna sciezke): 1 MB to duzy zapas


class Job:
    def __init__(self, path: str, opts: dict):
        self.id = uuid.uuid4().hex[:10]
        self.path = path
        self.name = Path(path).name
        self.ui = dict(opts)
        self.status = "queued"         # queued | running | done | error
        self.stage = "audio"
        self.progress = 0.0
        self.message = "W kolejce"
        self.started = 0.0
        self.res: T.Result | None = None
        self.names: dict[int, str] = {}
        self.cancel = False
        self.duration = 0.0
        self.out = self._pick_out()

    def is_upload(self) -> bool:
        """Tylko plik dokladnie w UPLOADS/<folder>/ (po rozwiazaniu sciezki: '..' ani dowiazania nie wyprowadza poza UPLOADS)."""
        try:
            return Path(self.path).resolve().parent.parent == UPLOADS.resolve()
        except OSError:
            return False

    def _pick_out(self) -> str | None:
        """Wyniki plikow z przegladarki ida do RESULTS; przy tej samej nazwie - do podfolderu, zeby nie nadpisac poprzednich."""
        if not self.is_upload():
            return None
        stem = Path(self.path).stem
        if any((RESULTS / f"{stem}{ext}").exists() for ext in (".txt", ".srt", ".json")):
            return str(RESULTS / Path(self.path).parent.name)
        return str(RESULTS)

    def drop_upload(self) -> None:
        """Kopia wgrana z przegladarki jest juz niepotrzebna po zakonczeniu (wyniki leza w RESULTS)."""
        if self.is_upload():
            shutil.rmtree(Path(self.path).parent, ignore_errors=True)

    def options(self) -> T.Options:
        u = self.ui
        return T.Options(
            asr_mode="fast" if u.get("accuracy") == "fast" else "exact",
            speakers=int(u.get("speakers", -1)),
            srt=bool(u.get("srt", True)), json=bool(u.get("json", False)),
            fps=float(u["fps"]) if u.get("fps") else None,
            device="cuda" if GPU_CACHE()["name"] else "cpu",
            out=self.out)

    def to_dict(self) -> dict:
        d = {"id": self.id, "name": self.name, "path": self.path, "status": self.status, "stage": self.stage,
             "progress": round(self.progress, 3), "message": self.message, "duration": self.duration,
             "elapsed": 0.0, "fps": self.ui.get("fps") or 0}
        if self.status == "running":
            d["elapsed"] = time.time() - self.started
        r = self.res
        if self.status == "done" and r:
            d["elapsed"] = r.elapsed
            secs: dict[int, float] = {}
            for w in r.words:
                secs[w.speaker] = secs.get(w.speaker, 0.0) + (w.end - w.start)
            d["speakers"] = [{"id": k, "name": T.speaker_name(k, self.names).replace("Mowca", "Mówca"), "seconds": round(v, 1)}
                             for k, v in sorted(secs.items())]
            d["lines"] = [{"start": l.start, "end": l.end, "speaker": l.speaker, "text": l.text} for l in r.lines]
            d["segments"] = [{"start": l.start, "end": l.end, "speaker": l.speaker} for l in r.lines]
            d["outputs"] = r.outputs
            d["stats"] = r.stats
        return d


def worker() -> None:
    T._register_cuda_dlls()
    while True:
        WAKE.wait()
        with LOCK:
            job = next((j for j in JOBS if j.status == "queued"), None)
            if job is None:
                WAKE.clear()
                continue
            job.status, job.started = "running", time.time()
        try:
            o = job.options()

            def prog(stage, frac, msg, j=job):
                j.stage, j.progress, j.message = stage, frac, msg

            job.res = T.run_job(Path(job.path), o, prog, cancelled=lambda: job.cancel)
            job.duration = job.res.duration
            job.status, job.progress, job.message = "done", 1.0, "Gotowe"
        except InterruptedError:
            job.status, job.message = "error", "Przerwano"
        except Exception as e:          # noqa: BLE001 - pokazujemy uzytkownikowi czytelny komunikat
            job.status, job.message = "error", str(e) or e.__class__.__name__
        finally:
            job.drop_upload()


def add_jobs(paths: list[str], opts: dict) -> list[str]:
    ids = []
    with LOCK:
        for p in paths:
            pp = Path(p).resolve()
            if not pp.is_file():
                continue
            j = Job(str(pp), opts)
            j.duration = T.probe_duration(pp)
            JOBS.append(j)
            ids.append(j.id)
    if ids:
        WAKE.set()
    return ids


def pick_files() -> list[str]:
    import tkinter as tk
    from tkinter import filedialog
    root = tk.Tk()
    root.withdraw()
    root.attributes("-topmost", True)
    exts = " ".join("*" + e for e in sorted(T.VIDEO_EXT))
    paths = filedialog.askopenfilenames(title="Wybierz nagrania", filetypes=[("Wideo i audio", exts), ("Wszystkie pliki", "*.*")])
    root.destroy()
    return list(paths)


def find(jid: str) -> Job | None:
    return next((j for j in JOBS if j.id == jid), None)


class Handler(BaseHTTPRequestHandler):
    server_version = "TSPol"

    def log_message(self, *a):  # cisza
        pass

    # --- pomocnicze
    def _ok_host(self) -> bool:
        return self.headers.get("Host", "").split(":")[0] in ("127.0.0.1", "localhost")

    def _json(self, obj, code=200):
        b = json.dumps(obj, ensure_ascii=False).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(b)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(b)

    def _auth(self) -> bool:
        # porownanie w stalym czasie, na bajtach (compare_digest odrzuca napisy spoza ASCII wyjatkiem)
        if not self._ok_host() or not secrets.compare_digest((self.headers.get("X-Token") or "").encode(), TOKEN.encode()):
            self._json({"error": "forbidden"}, 403)
            return False
        return True

    def _body(self) -> dict | None:
        """Obiekt JSON z ciala zapytania; None przy zlej dlugosci albo tresci (odpowiedz 400).
        Ujemna dlugosc blokowalaby watek obslugi do zamkniecia polaczenia (read(-1) czyta do konca)."""
        try:
            n = int(self.headers.get("Content-Length") or 0)
        except ValueError:
            return None
        if n < 0 or n > BODY_MAX:
            return None
        if not n:
            return {}
        try:
            d = json.loads(self.rfile.read(n))
        except ValueError:
            return None
        return d if isinstance(d, dict) else None

    def _static(self, rel: str):
        f = (UI_DIR / rel).resolve() if STATIC_NAME.match(rel) else None
        if f is None or UI_DIR not in f.parents or not f.is_file():
            return self._json({"error": "not found"}, 404)
        b = f.read_bytes()
        self.send_response(200)
        self.send_header("Content-Type", STATIC_TYPES[f.suffix])
        self.send_header("Content-Length", str(len(b)))
        # czcionki sie nie zmieniaja; style i skrypty zawsze swieze (po aktualizacji okno ma od razu nowa wersje)
        self.send_header("Cache-Control", "max-age=31536000, immutable" if f.suffix == ".woff2" else "no-store")
        self.end_headers()
        self.wfile.write(b)

    # --- GET
    def do_GET(self):
        u = urlparse(self.path)
        if not self._ok_host():
            return self._json({"error": "forbidden"}, 403)
        if u.path == "/favicon.ico":                      # brak ikony: 204 zamiast bledu w konsoli
            self.send_response(204)
            self.end_headers()
            return
        if u.path in ("/", "/index.html"):
            # kazde "<" jako < (wazne w JSON i JS): zapisana wartosc nie zamknie <script> ani nie otworzy <!--
            saved = json.dumps({"theme": UI_OPTS.get("theme"), "motion": UI_OPTS.get("motion")}).replace("<", "\\u003c")
            html = UI_FILE.read_text(encoding="utf-8").replace("__TOKEN__", TOKEN).replace("__SAVED__", saved).encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.send_header("Content-Length", str(len(html)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(html)
            return
        if u.path.startswith("/ui/"):                      # style, skrypty i czcionki interfejsu (nic tajnego, ale tylko z folderu ui)
            return self._static(u.path[4:])
        if not self._auth():
            return
        if u.path == "/api/state":
            with LOCK:
                return self._json({"gpu": GPU_CACHE(), "opts": UI_OPTS, "jobs": [j.to_dict() for j in JOBS]})
        if u.path.startswith("/api/txt/"):
            j = find(u.path.rsplit("/", 1)[1])
            if j and j.res:
                try:
                    return self._json({"text": Path(j.res.outputs[0]).read_text(encoding="utf-8")})
                except (OSError, IndexError) as e:
                    return self._json({"error": str(e)}, 500)
        self._json({"error": "not found"}, 404)

    # --- POST
    def do_POST(self):
        if not self._auth():
            return
        u = urlparse(self.path)
        try:
            if u.path == "/api/upload":                       # zrzut pliku z przegladarki (gdy brak sciezki)
                name = Path(parse_qs(u.query).get("name", ["plik"])[0]).name
                folder = UPLOADS / uuid.uuid4().hex[:8]          # osobny folder, zeby nazwa pliku zostala czysta
                folder.mkdir(parents=True, exist_ok=True)
                dst = folder / name
                left = int(self.headers.get("Content-Length") or 0)
                with open(dst, "wb") as f:
                    while left > 0:
                        chunk = self.rfile.read(min(1 << 20, left))
                        if not chunk:
                            break
                        f.write(chunk)
                        left -= len(chunk)
                return self._json({"path": str(dst)})
            body = self._body()
            if body is None:
                return self._json({"error": "bad request"}, 400)
            if u.path == "/api/pick":
                try:
                    return self._json({"paths": pick_files()})
                except Exception:
                    return self._json({"paths": [], "unavailable": True})
            if u.path == "/api/opts":
                with LOCK:                 # /api/state serializuje UI_OPTS pod tym samym zamkiem
                    UI_OPTS.update({k: v for k, v in body.items() if k in OPT_KEYS})
                    save_settings()
                return self._json({"ok": True})
            if u.path == "/api/jobs":
                ids = add_jobs(body.get("paths", []), body.get("options", UI_OPTS))
                return self._json({"ids": ids})
            j = find(body.get("id", ""))
            if u.path == "/api/remove" and j:
                j.cancel = True
                with LOCK:
                    if j.status != "running":
                        JOBS.remove(j)
                        j.drop_upload()
                return self._json({"ok": True})
            if u.path == "/api/reveal" and j and j.res:
                subprocess.Popen(["explorer", "/select,", str(Path(j.res.outputs[0]))])
                return self._json({"ok": True})
            if u.path == "/api/rename" and j and j.res:
                j.names = {int(k): str(v).strip() for k, v in body.get("names", {}).items() if str(v).strip()}
                j.res.outputs = T.write_outputs(j.res, j.options(), j.names)
                return self._json({"ok": True})
        except Exception as e:          # noqa: BLE001
            return self._json({"error": str(e)}, 500)
        self._json({"error": "not found"}, 404)


_gpu = {"t": 0.0, "v": {"name": "", "free_mb": 0}}


def GPU_CACHE() -> dict:
    if time.time() - _gpu["t"] > 5:
        _gpu["t"], _gpu["v"] = time.time(), T.gpu_info()
    return _gpu["v"]


def free_port() -> int:
    s = socket.socket()
    s.bind(("127.0.0.1", 0))
    p = s.getsockname()[1]
    s.close()
    return p


def handle_drop_event(e: dict) -> list[str]:
    """Upuszczenie plikow w oknie natywnym (pywebview): pelne sciezki -> od razu do kolejki."""
    files = (e.get("dataTransfer") or {}).get("files") or []
    paths = [f["pywebviewFullPath"] for f in files if f.get("pywebviewFullPath")]
    return add_jobs(paths, UI_OPTS) if paths else []


def open_window(url: str, stop: threading.Event) -> None:
    """Okno aplikacji: pywebview jesli jest, inaczej Edge/Chrome w trybie --app (osobny profil)."""
    try:
        import webview            # type: ignore
    except ImportError:
        webview = None
    if webview is not None:
        w = webview.create_window("TSPol", url, width=1120, height=900, min_size=(880, 640), background_color="#1b1c21")

        bound = [False]

        def bind():                                    # po zaladowaniu strony, tylko raz
            if bound[0]:
                return
            bound[0] = True
            from webview.dom import DOMEventHandler
            w.dom.document.events.drop += DOMEventHandler(handle_drop_event, True, True)

        w.events.loaded += bind
        webview.start()
        stop.set()
        return
    for exe in (r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
                r"C:\Program Files\Microsoft\Edge\Application\msedge.exe",
                r"C:\Program Files\Google\Chrome\Application\chrome.exe"):
        if Path(exe).exists():
            prof = Path(tempfile.gettempdir()) / "transkrypt_profile"
            p = subprocess.Popen([exe, f"--app={url}", "--window-size=1120,900", f"--user-data-dir={prof}",
                                  "--no-first-run", "--no-default-browser-check", "--disable-features=Translate"])
            p.wait()
            stop.set()
            return
    import webbrowser
    webbrowser.open(url)
    stop.wait()


def load_settings() -> dict:
    try:
        d = json.loads(SETTINGS.read_text(encoding="utf-8"))
        return d if isinstance(d, dict) else {}
    except (OSError, ValueError):
        return {}


def save_settings() -> None:
    try:
        SETTINGS.parent.mkdir(parents=True, exist_ok=True)
        SETTINGS.write_text(json.dumps(UI_OPTS, ensure_ascii=False), encoding="utf-8")
    except OSError:
        pass                       # brak zapisu nie moze psuc pracy okna


def purge_old_uploads(max_age_s: float = 24 * 3600) -> None:
    """Sprzata kopie wgrane z przegladarki, ktore zostaly po zamknietej lub zawieszonej sesji (starsze niz doba)."""
    if not UPLOADS.is_dir():
        return
    now = time.time()
    for d in UPLOADS.iterdir():
        try:
            if d.is_dir() and now - d.stat().st_mtime > max_age_s:
                shutil.rmtree(d, ignore_errors=True)
        except OSError:
            pass


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--port", type=int, default=0)
    ap.add_argument("--no-window", action="store_true")
    ap.add_argument("--browser", action="store_true")
    a = ap.parse_args()
    purge_old_uploads()
    UI_OPTS.update({k: v for k, v in load_settings().items() if k in OPT_KEYS})
    port = a.port or free_port()
    srv = ThreadingHTTPServer(("127.0.0.1", port), Handler)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    threading.Thread(target=worker, daemon=True).start()
    url = f"http://127.0.0.1:{port}/"
    stop = threading.Event()
    if a.no_window:
        print(url, flush=True)
        stop.wait()
    elif a.browser:
        import webbrowser
        webbrowser.open(url)
        stop.wait()
    else:
        open_window(url, stop)
    srv.shutdown()


if __name__ == "__main__":
    main()
