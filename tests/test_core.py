"""Testy rdzenia transkrypt: logika (szybkie) + test integracyjny na prawdziwym klipie (wolniejszy)."""
import difflib
import json
import os
import re
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
import transkrypt as T  # noqa: E402

GOLDEN_DIR = ROOT / "tests" / "golden"


def _clip_path():
    """Klip do testu integracyjnego: zmienna TSPOL_TEST_CLIP albo tests/golden/clip.txt (lokalny, poza repo)."""
    raw = os.environ.get("TSPOL_TEST_CLIP", "")
    cfg = GOLDEN_DIR / "clip.txt"
    if not raw and cfg.exists():
        raw = cfg.read_text(encoding="utf-8").strip()
    return Path(raw) if raw else None


CLIP = _clip_path()
GOLDEN = Path(os.environ.get("TSPOL_TEST_GOLDEN", GOLDEN_DIR / "zawodnik2_1.json"))


def W(text, start, end, spk=1):
    return T.Word(start, end, text, spk)


# ───────────── formaty czasu
def test_ts_ms_and_srt_and_frames():
    assert T.ts(3725.5) == "01:02:05.500"
    assert T.ts(3725.5, "srt") == "01:02:05,500"
    assert T.ts(1.9996, "srt") == "00:00:01,999"          # zaokraglenie nie moze dac ,1000
    assert T.ts(1.52, "tc", 25) == "00:00:01:13"
    assert T.ts(1.999, "tc", 25) == "00:00:01:24"         # klatka nigdy nie przekracza fps-1
    assert T.ts(-3) == "00:00:00.000"


def test_speaker_name_default_and_custom():
    assert T.speaker_name(2, {}) == "Mówca 2"
    assert T.speaker_name(2, {2: "Ala"}) == "Ala"
    assert T.speaker_name(1, {1: ""}) == "Mówca 1"       # pusta nazwa = domyslna


# ───────────── mowcy
def test_renumber_by_first_appearance():
    ws = [W("a", 0, 1, 7), W("b", 1, 2, 3), W("c", 2, 3, 7)]
    assert T.renumber(ws) == {7: 1, 3: 2}
    assert [w.speaker for w in ws] == [1, 2, 1]


def test_merge_minor_folds_tiny_speaker_into_neighbour():
    ws = [W("a", 0, 5, 1), W("x", 5, 6, 2), W("b", 6, 11, 1)]
    assert T.merge_minor(ws, 4.0) == 1
    assert {w.speaker for w in ws} == {1}


def test_merge_minor_never_removes_everyone():
    ws = [W("a", 0, 1, 1), W("b", 1, 2, 2)]
    assert T.merge_minor(ws, 4.0) == 0
    assert {w.speaker for w in ws} == {1, 2}


def test_smooth_removes_single_word_blip_only_when_short():
    ws = [W("a", 0, .3, 1), W("b", .3, .6, 1), W("x", .6, .8, 2), W("c", .8, 1.1, 1)]
    T.smooth(ws)
    assert [w.speaker for w in ws] == [1, 1, 1, 1]
    far = [W("a", 0, .3, 1), W("x", 3, 6, 2), W("c", 8, 9, 1)]      # dluga wypowiedz to nie "migniecie"
    T.smooth(far)
    assert [w.speaker for w in far] == [1, 2, 1]


def test_snap_sentences_moves_boundary_to_sentence_end():
    # "Jestes | wesoly, smutny?" - granica w srodku zdania bez pauzy
    ws = [W("Jesteś", 0, .4, 1), W("wesoły,", .45, 1.0, 2), W("smutny?", 1.05, 1.6, 2), W("Tak.", 3.0, 3.4, 2)]
    T.snap_sentences(ws)
    assert [w.speaker for w in ws] == [2, 2, 2, 2]


def test_snap_sentences_keeps_real_turn_taking():
    ws = [W("Co?", 0, .4, 1), W("Nic.", 1.2, 1.6, 2)]               # rozne zdania, rozni mowcy
    T.snap_sentences(ws)
    assert [w.speaker for w in ws] == [1, 2]


def test_assign_speakers_by_midpoint_and_nearest():
    ws = [W("a", 0.0, 1.0), W("b", 5.0, 6.0)]
    T.assign_speakers(ws, [(0.0, 2.0, 0), (3.0, 4.0, 1)])
    assert ws[0].speaker == 0 and ws[1].speaker == 1             # drugie slowo: najblizszy segment


# ───────────── linie
def test_build_lines_splits_on_speaker_and_gap_and_keeps_text():
    ws = [W("Cześć.", 0, .5, 1), W("Hej.", .6, 1.0, 2), W("Jak", 1.1, 1.3, 2), W("leci?", 1.35, 1.7, 2),
          W("Dobrze.", 5.0, 5.5, 2)]
    ls = T.build_lines(ws, max_gap=1.2, max_len=12, max_chars=220)
    assert [(l.speaker, l.text) for l in ls] == [(1, "Cześć."), (2, "Hej. Jak leci?"), (2, "Dobrze.")]


def test_build_lines_respects_srt_limits():
    ws = [W(f"słowo{i}.", i * .5, i * .5 + .4, 1) for i in range(40)]      # 20 s ciaglej mowy
    ls = T.build_lines(ws, 1.2, 6.0, 84)
    assert len(ls) > 3
    assert all(l.end - l.start <= 6.0 * 1.5 for l in ls)
    assert all(len(l.text) <= 84 * 1.5 for l in ls)
    assert " ".join(l.text for l in ls) == " ".join(w.text for w in ws)  # nic nie ginie


# ───────────── zapis i zmiana nazw
def make_result(tmp_path):
    words = [W("Cześć.", 0, .5, 1), W("Dzień", 1.0, 1.3, 2), W("dobry.", 1.35, 1.8, 2)]
    lines = T.build_lines(words, 1.2, 12, 220)
    return T.Result(Path("x.mp4"), 2.0, words, lines, 2, [], 0.0, tmp_path / "x", "# x.mp4", {})


def test_write_outputs_txt_srt_json_and_rename(tmp_path):
    res = make_result(tmp_path)
    o = T.Options(srt=True, json=True, fps=25)
    outs = T.write_outputs(res, o, {})
    assert [Path(p).suffix for p in outs] == [".txt", ".srt", ".json"]
    txt = Path(outs[0]).read_text(encoding="utf-8")
    assert "[00:00:00:00 - 00:00:00:12] Mówca 1: Cześć." in txt        # timecode klatkowy
    assert "Mówca 2: Dzień dobry." in txt
    # zmiana nazw bez ponownego liczenia
    T.write_outputs(res, o, {1: "Ala", 2: "Jan"})
    assert "Ala: Cześć." in Path(outs[0]).read_text(encoding="utf-8")
    srt = Path(outs[1]).read_text(encoding="utf-8")
    assert srt.startswith("1\n00:00:00,000 --> 00:00:00,500\nAla: Cześć.")
    data = json.loads(Path(outs[2]).read_text(encoding="utf-8"))
    assert data["lines"][1]["speaker"] == "Jan"


def test_srt_label_only_on_speaker_change(tmp_path):
    words = [W("Raz.", 0, .5, 1), W("Dwa.", .6, 1.0, 1), W("Trzy.", 1.1, 1.5, 2)]
    lines = [T.Line(w.start, w.end, w.speaker, w.text) for w in words]
    p = tmp_path / "a.srt"
    T.write_srt(p, lines, {}, with_names=True)
    body = p.read_text(encoding="utf-8")
    assert body.count("Mówca 1:") == 1 and "Mówca 2: Trzy." in body


# ───────────── blad czytelny dla uzytkownika
def test_extract_audio_reports_unreadable_file(tmp_path):
    bad = tmp_path / "nie_wideo.mp4"
    bad.write_bytes(b"to nie jest wideo")
    with pytest.raises(RuntimeError, match="Nie udało się odczytać"):
        T.extract_audio(bad, tmp_path / "a.wav")


# ───────────── integracja: prawdziwy klip (ASR + diarization w osobnym procesie)
@pytest.mark.skipif(not (CLIP and CLIP.exists() and GOLDEN.exists()), reason="brak klipu testowego lub wzorca")
def test_real_clip_matches_golden_transcript(tmp_path):
    T._register_cuda_dlls()
    golden = json.loads(GOLDEN.read_text(encoding="utf-8"))
    o = T.Options(speakers=golden["speakers_arg"], srt=True, json=True, out=str(tmp_path))
    stages, msgs = [], []
    res = T.run_job(CLIP, o, lambda s, f, m: (stages.append((s, f)), msgs.append(m)))
    nz = lambda t: re.sub(r"[^\w]", "", t.lower())
    got = [nz(w.text) for w in res.words if nz(w.text)]
    ratio = difflib.SequenceMatcher(None, golden["words"], got, autojunk=False).ratio()
    assert ratio >= 0.98, f"transkrypt odbiega od wzorca: {ratio:.3f}"
    assert res.nspk == 2
    assert all(Path(p).exists() for p in res.outputs)
    fr = [f for _, f in stages]
    assert fr == sorted(fr) and fr[-1] == 1.0                       # postep nigdy nie cofa sie i konczy na 100%
    assert {"audio", "asr", "save"} <= {s for s, _ in stages}
    # regresja: interfejs nie moze wisiec na "Audio" podczas ladowania modelu i pracy diarization
    assert "Ładuję model rozpoznawania mowy" in msgs
    assert len({round(f, 2) for _, f in stages}) >= 4, "postep powinien raportowac sie w trakcie pracy, nie tylko na koncu"


# ───────────── fallback CUDA -> CPU i anulowanie (bez prawdziwego ASR)
def test_cuda_failure_falls_back_to_cpu(monkeypatch):
    calls = []

    def fake(samples, o, progress, stats, cancelled):
        calls.append(o.device)
        if o.device == "cuda":
            raise RuntimeError("Library cublas64_12.dll is not found or cannot be loaded")
        return [W("ok", 0, 1)]

    monkeypatch.setattr(T, "_transcribe", fake)
    stats = {}
    out = T.transcribe([], T.Options(device="cuda"), None, stats)
    assert calls == ["cuda", "cpu"] and out[0].text == "ok" and "cpu_fallback" in stats


def test_unrelated_error_is_not_swallowed(monkeypatch):
    monkeypatch.setattr(T, "_transcribe", lambda *a: (_ for _ in ()).throw(ValueError("zly plik")))
    with pytest.raises(ValueError):
        T.transcribe([], T.Options(device="cuda"))


def test_cancel_is_not_retried_on_cpu(monkeypatch):
    calls = []

    def fake(samples, o, progress, stats, cancelled):
        calls.append(o.device)
        raise InterruptedError

    monkeypatch.setattr(T, "_transcribe", fake)
    with pytest.raises(InterruptedError):
        T.transcribe([], T.Options(device="cuda"))
    assert calls == ["cuda"]
