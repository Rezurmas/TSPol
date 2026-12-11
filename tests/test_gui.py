"""Testy serwera GUI: zabezpieczenia, upload, upuszczanie plikow, zmiana nazw mowcow. Bez uruchamiania ASR."""
import http.client
import json
import socket
import struct
import sys
import threading
import wave
from http.server import ThreadingHTTPServer
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
import gui  # noqa: E402
import transkrypt as T  # noqa: E402


@pytest.fixture(autouse=True)
def isolated_settings(tmp_path, monkeypatch):
    """Testy nigdy nie dotykaja prawdziwego pliku ustawien uzytkownika."""
    monkeypatch.setattr(gui, "SETTINGS", tmp_path / "ustawienia" / "settings.json")


@pytest.fixture()
def server():
    gui.JOBS.clear()
    srv = ThreadingHTTPServer(("127.0.0.1", 0), gui.Handler)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    yield srv.server_address[1]
    srv.shutdown()
    gui.JOBS.clear()


def call(port, method, path, body=None, token=True, host=None, raw=None):
    c = http.client.HTTPConnection("127.0.0.1", port, timeout=10)
    h = {"Host": host or f"127.0.0.1:{port}"}
    if token:
        h["X-Token"] = gui.TOKEN
    data = raw
    if body is not None:
        data = json.dumps(body).encode()
        h["Content-Type"] = "application/json"
    c.request(method, path, body=data, headers=h)
    r = c.getresponse()
    payload = r.read()
    try:
        return r.status, json.loads(payload)
    except ValueError:
        return r.status, payload


@pytest.fixture()
def silent_wav(tmp_path):
    p = tmp_path / "cisza.wav"
    with wave.open(str(p), "wb") as w:
        w.setnchannels(1), w.setsampwidth(2), w.setframerate(16000)
        w.writeframes(struct.pack("<h", 0) * 16000)
    return p


def test_index_injects_token_and_state_requires_it(server):
    st, html = call(server, "GET", "/", token=False)
    assert st == 200 and gui.TOKEN.encode() in html and b"__TOKEN__" not in html
    assert call(server, "GET", "/api/state", token=False)[0] == 403          # bez tokena: odmowa
    assert call(server, "GET", "/api/state")[0] == 200


def test_foreign_host_header_is_rejected(server):
    # ochrona przed DNS-rebinding: obca strona nie moze rozmawiac z lokalnym serwerem
    assert call(server, "GET", "/", host="evil.example.com")[0] == 403
    assert call(server, "GET", "/api/state", host="evil.example.com")[0] == 403


def test_favicon_is_quiet(server):
    assert call(server, "GET", "/favicon.ico", token=False)[0] == 204


def test_ui_assets_served_only_from_ui_folder(server):
    # strona sklada sie z index.html + styli, skryptow i czcionek pod /ui/
    for rel in ("app.css", "app.js", "gl.js", "theme.js", "fonts/MonaSans.woff2"):
        st, body = call(server, "GET", "/ui/" + rel, token=False)
        assert st == 200 and len(body) > 100, rel
    # wszystko inne: odmowa (wyjscie z folderu, inne rozszerzenia, ukryte pliki, obcy host)
    for bad in ("../gui.py", "..%2Fgui.py", "fonts/../app.css", "index.html", "fonts/OFL.txt", ".app.js",
                "nie-ma.js", "C:/Windows/win.ini", "fonts/sub/x.woff2"):
        assert call(server, "GET", "/ui/" + bad, token=False)[0] == 404, bad
    assert call(server, "GET", "/ui/app.css", host="evil.example.com")[0] == 403


def test_index_has_each_placeholder_exactly_once():
    # gui.py podmienia wszystkie wystapienia, wiec kazdy znacznik ma byc w pliku dokladnie raz
    html = gui.UI_FILE.read_text(encoding="utf-8")
    assert html.count("__TOKEN__") == 1 and html.count("__SAVED__") == 1
    for f in ("app.js", "gl.js", "theme.js", "app.css"):
        txt = (gui.UI_DIR / f).read_text(encoding="utf-8")
        assert "__TOKEN__" not in txt and "__SAVED__" not in txt, f


def test_upload_keeps_clean_name_and_results_go_to_documents(server, silent_wav):
    st, r = call(server, "POST", "/api/upload?name=moj%20film.wav", raw=silent_wav.read_bytes())
    assert st == 200
    p = Path(r["path"])
    assert p.name == "moj film.wav" and p.is_file() and gui.UPLOADS in p.parents
    job = gui.Job(str(p), {"accuracy": "best", "speakers": -1, "srt": True, "json": False, "fps": 0})
    assert Path(job.options().out) == gui.RESULTS                           # wynik nie ginie w katalogu tymczasowym
    plain = gui.Job(str(silent_wav), {})
    assert plain.options().out is None                                      # zwykly plik: wynik obok nagrania


def test_jobs_skip_missing_files_and_report_duration(server, silent_wav):
    st, r = call(server, "POST", "/api/jobs", {"paths": [str(silent_wav), r"C:\nie\ma\takiego.mp4"]})
    assert st == 200 and len(r["ids"]) == 1
    gui.WAKE.clear()
    state = call(server, "GET", "/api/state")[1]
    assert [j["name"] for j in state["jobs"]] == ["cisza.wav"]
    assert abs(state["jobs"][0]["duration"] - 1.0) < 0.1                    # czas znany jeszcze przed startem


def test_options_roundtrip_survive_reload(server):
    call(server, "POST", "/api/opts", {"speakers": 3, "fps": 25})
    state = call(server, "GET", "/api/state")[1]
    assert state["opts"]["speakers"] == 3 and state["opts"]["fps"] == 25
    gui.UI_OPTS.update({"accuracy": "best", "speakers": -1, "srt": True, "json": False, "fps": 0})


def test_native_drop_event_queues_files_with_paths_only(silent_wav):
    gui.JOBS.clear()
    ev = {"dataTransfer": {"files": [{"name": "cisza.wav", "pywebviewFullPath": str(silent_wav)}, {"name": "bez_sciezki.mp4"}]}}
    assert len(gui.handle_drop_event(ev)) == 1
    assert gui.handle_drop_event({"dataTransfer": {"files": []}}) == []
    assert gui.handle_drop_event({}) == []
    gui.JOBS.clear()
    gui.WAKE.clear()


def test_rename_rewrites_all_outputs_without_recomputing(server, tmp_path):
    words = [T.Word(0, .5, "Cześć.", 1), T.Word(1, 1.5, "Hej.", 2)]
    lines = T.build_lines(words, 1.2, 12, 220)
    res = T.Result(Path("a.mp4"), 2.0, words, lines, 2, [], 1.0, tmp_path / "a", "# a.mp4", {})
    job = gui.Job(str(tmp_path / "a.mp4"), {"srt": True, "json": True, "fps": 25})
    job.res, job.status = res, "done"
    res.outputs = T.write_outputs(res, job.options(), {})
    gui.JOBS.append(job)
    st, r = call(server, "POST", "/api/rename", {"id": job.id, "names": {"1": "Ala", "2": "  "}})
    assert st == 200 and r["ok"]
    txt = Path(res.outputs[0]).read_text(encoding="utf-8")
    assert "Ala: Cześć." in txt and "Mówca 2: Hej." in txt                 # pusta nazwa = domyslna
    assert "Ala" in Path(res.outputs[1]).read_text(encoding="utf-8")
    d = call(server, "GET", "/api/state")[1]["jobs"][0]
    assert [s["name"] for s in d["speakers"]] == ["Ala", "Mówca 2"]
    assert call(server, "GET", f"/api/txt/{job.id}")[1]["text"] == txt
    assert call(server, "POST", "/api/rename", {"id": "nieistnieje", "names": {}})[0] == 404


def test_upload_copy_is_removed_and_results_do_not_collide(tmp_path, monkeypatch):
    monkeypatch.setattr(gui, "UPLOADS", tmp_path / "up")
    monkeypatch.setattr(gui, "RESULTS", tmp_path / "res")
    d = gui.UPLOADS / "abc12345"
    d.mkdir(parents=True)
    f = d / "film.mp4"
    f.write_bytes(b"x")
    j = gui.Job(str(f), {})
    assert j.out == str(gui.RESULTS)
    gui.RESULTS.mkdir()
    (gui.RESULTS / "film.txt").write_text("stary wynik", encoding="utf-8")
    assert gui.Job(str(f), {}).out == str(gui.RESULTS / "abc12345")      # ta sama nazwa -> podfolder, nic nie nadpisane
    j.drop_upload()
    assert not d.exists()
    (tmp_path / "plain.mp4").write_bytes(b"x")
    local = gui.Job(str(tmp_path / "plain.mp4"), {})
    local.drop_upload()
    assert (tmp_path / "plain.mp4").exists() and local.out is None       # pliki z dysku nigdy nie sa kasowane


def test_dotdot_path_through_uploads_is_not_treated_as_upload(tmp_path, monkeypatch):
    monkeypatch.setattr(gui, "UPLOADS", tmp_path / "up")
    monkeypatch.setattr(gui, "RESULTS", tmp_path / "res")
    (gui.UPLOADS / "abc12345").mkdir(parents=True)
    victim = tmp_path / "moje" / "wazne"
    victim.mkdir(parents=True)
    f = victim / "film.mp4"
    f.write_bytes(b"x")
    sneaky = gui.UPLOADS / "abc12345" / ".." / ".." / "moje" / "wazne" / "film.mp4"
    j = gui.Job(str(sneaky), {})
    assert not j.is_upload() and j.out is None
    j.drop_upload()
    assert f.exists()                                                     # folder poza UPLOADS zostaje nietkniety
    deep = gui.UPLOADS / "abc12345" / "pod" / "film.mp4"                  # tylko UPLOADS/<folder>/plik to upload
    deep.parent.mkdir()
    deep.write_bytes(b"x")
    assert not gui.Job(str(deep), {}).is_upload()


def test_purge_old_uploads(tmp_path, monkeypatch):
    import os
    import time
    monkeypatch.setattr(gui, "UPLOADS", tmp_path)
    old, new = tmp_path / "old", tmp_path / "new"
    old.mkdir(); new.mkdir()
    t = time.time() - 3 * 86400
    os.utime(old, (t, t))
    gui.purge_old_uploads()
    assert not old.exists() and new.exists()


def test_settings_roundtrip_and_injected_into_page(server, tmp_path, monkeypatch):
    monkeypatch.setattr(gui, "SETTINGS", tmp_path / "cfg" / "settings.json")
    monkeypatch.setitem(gui.UI_OPTS, "theme", None)
    monkeypatch.setitem(gui.UI_OPTS, "motion", None)
    st, _ = call(server, "POST", "/api/opts", {"accuracy": "best", "theme": {"id": "lod", "hue": 200}, "motion": "low"})
    assert st == 200
    saved = json.loads(gui.SETTINGS.read_text(encoding="utf-8"))
    assert saved["theme"]["id"] == "lod" and saved["motion"] == "low"
    gui.UI_OPTS.clear()
    gui.UI_OPTS.update(gui.load_settings())
    assert gui.UI_OPTS["motion"] == "low"
    st, html = call(server, "GET", "/", token=False)
    assert b"__SAVED__" not in html and b'"motion": "low"' in html


def test_settings_file_missing_or_corrupt(tmp_path, monkeypatch):
    monkeypatch.setattr(gui, "SETTINGS", tmp_path / "nope.json")
    assert gui.load_settings() == {}
    (tmp_path / "bad.json").write_text("{zle", encoding="utf-8")
    monkeypatch.setattr(gui, "SETTINGS", tmp_path / "bad.json")
    assert gui.load_settings() == {}


def _get_state_with_token(port, token):
    c = http.client.HTTPConnection("127.0.0.1", port, timeout=10)
    c.request("GET", "/api/state", headers={"Host": f"127.0.0.1:{port}", "X-Token": token})
    return c.getresponse().status


def test_wrong_or_non_ascii_token_is_rejected(server):
    assert _get_state_with_token(server, "zly" + gui.TOKEN) == 403
    assert _get_state_with_token(server, gui.TOKEN[:-1]) == 403
    assert _get_state_with_token(server, "ó" + gui.TOKEN) == 403      # znak spoza ASCII: odmowa, nie wyjatek


def test_opts_keeps_only_known_keys_and_rejects_bad_bodies(server, monkeypatch):
    monkeypatch.setattr(gui, "UI_OPTS", dict(gui.UI_OPTS))
    st, _ = call(server, "POST", "/api/opts", {"fps": 25, "obcy": "x" * 50, "__proto__": 1})
    assert st == 200 and gui.UI_OPTS["fps"] == 25 and "obcy" not in gui.UI_OPTS and "__proto__" not in gui.UI_OPTS
    saved = json.loads(gui.SETTINGS.read_text(encoding="utf-8"))
    assert set(saved) <= gui.OPT_KEYS
    assert call(server, "POST", "/api/opts", [1, 2])[0] == 400              # JSON, ale nie obiekt
    assert call(server, "POST", "/api/opts", raw=b"{zle")[0] == 400         # zepsuty JSON


@pytest.mark.parametrize("length", ["-1", str(gui.BODY_MAX + 1), "abc"])
def test_bad_content_length_answers_at_once(server, length):
    # ujemna dlugosc blokowala watek obslugi (read(-1) czeka na koniec polaczenia), za duza i niepoprawna: odmowa bez czytania
    s = socket.create_connection(("127.0.0.1", server), timeout=5)
    try:
        s.sendall(f"POST /api/opts HTTP/1.1\r\nHost: 127.0.0.1:{server}\r\nX-Token: {gui.TOKEN}\r\n"
                  f"Content-Length: {length}\r\n\r\n".encode())
        resp = b""
        while chunk := s.recv(4096):           # do konca odpowiedzi (serwer zamyka polaczenie), dopiero potem zamykamy swoja strone
            resp += chunk
        assert resp.startswith(b"HTTP/") and b" 400 " in resp.split(b"\r\n", 1)[0]
    finally:
        s.close()


def test_saved_settings_cannot_break_out_of_script(server, monkeypatch):
    evil = "</script><script>alert(1)</script><!--"
    monkeypatch.setitem(gui.UI_OPTS, "theme", {"id": evil, "hue": 1})
    st, html = call(server, "GET", "/", token=False)
    assert st == 200 and b"alert(1)" in html
    assert b"<script>alert" not in html and b"</script><script>" not in html
    assert html.count(b"<!--") == gui.UI_FILE.read_text(encoding="utf-8").count("<!--")   # tylko komentarze z pliku
