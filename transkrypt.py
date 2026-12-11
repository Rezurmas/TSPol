#!/usr/bin/env python
"""transkrypt - wideo/audio -> polska transkrypcja TXT z czasami i rozpoznaniem mowcow.

Pipeline (wszystko lokalnie, bez chmury i bez tokena):
  ffmpeg (audio 16 kHz mono)
    -> [GPU] faster-whisper large-v3 (tryb exact; hybrid/fast to opcje)
    -> [CPU, rownolegle, osobny proces] sherpa-onnx: diarization (kto mowi)
  -> laczenie slow z mowcami -> TXT / SRT / JSON
"""
from __future__ import annotations

import argparse
import dataclasses
import re
import json
import os
import subprocess
import sys
import tempfile
import time
from dataclasses import dataclass, field
from pathlib import Path
from typing import Callable

HERE = Path(__file__).resolve().parent
MODELS = HERE / "models"
SR = 16000
SENT_END = (".", "?", "!", "…")
VIDEO_EXT = {".mp4", ".mov", ".mkv", ".avi", ".webm", ".m4v", ".mts", ".mxf", ".wav", ".mp3", ".m4a", ".flac", ".aac", ".ogg"}

Progress = Callable[[str, float, str], None]   # (etap, ulamek 0..1 calosci, komunikat)
NOWIN = 0x08000000 if os.name == "nt" else 0    # CREATE_NO_WINDOW: bez migajacych konsol przy pythonw


# --------------------------------------------------------------------------- srodowisko
def _register_cuda_dlls() -> None:
    """faster-whisper (CTranslate2) na Windows potrzebuje cublas/cudnn z pakietow pip."""
    if os.name != "nt":
        return
    import site
    for root in (Path(p) for p in site.getsitepackages()):
        for sub in ("nvidia/cublas/bin", "nvidia/cudnn/bin", "nvidia/cuda_nvrtc/bin"):
            d = root / sub
            if d.is_dir():
                os.add_dll_directory(str(d))
                os.environ["PATH"] = str(d) + os.pathsep + os.environ["PATH"]


def _raise_priority() -> None:
    """Wyzszy priorytet procesu: gdy obok dziala Resolve/przegladarka, praca nie jest glodzona."""
    if os.name == "nt":
        import ctypes
        ctypes.windll.kernel32.SetPriorityClass(ctypes.windll.kernel32.GetCurrentProcess(), 0x8000)  # ABOVE_NORMAL


def gpu_info() -> dict:
    try:
        o = subprocess.run(["nvidia-smi", "--query-gpu=name,memory.total,memory.used", "--format=csv,noheader,nounits"],
                           capture_output=True, text=True, timeout=5, creationflags=NOWIN).stdout.strip().splitlines()[0]
        name, total, used = [x.strip() for x in o.split(",")]
        return {"name": name, "total_mb": int(total), "free_mb": int(total) - int(used)}
    except Exception:
        return {"name": "", "total_mb": 0, "free_mb": 0}


# --------------------------------------------------------------------------- dane
@dataclass
class Word:
    start: float
    end: float
    text: str
    speaker: int = -1


@dataclass
class Line:
    start: float
    end: float
    speaker: int
    text: str


@dataclass
class Options:
    model: str = "large-v3"
    device: str = "cuda"
    compute: str | None = None
    language: str = "pl"
    beam: int = 5
    prompt: str | None = "Dzień dobry. To jest rozmowa po polsku, z poprawną interpunkcją."
    asr_mode: str = "exact"           # exact (domyslny, jakosc referencyjna) | hybrid (eksperymentalny) | fast (turbo, robocze)
    batch: int = 8
    repair_logprob: float = -0.20     # segmenty z nizsza pewnoscia sa dokodowywane dokladnie
    speakers: int = -1
    threshold: float = 0.8
    min_speaker_sec: float = 4.0
    embedding: str = "wespeaker_vox.onnx"
    no_diarize: bool = False
    no_snap: bool = False
    threads: int = 4
    names: dict = field(default_factory=dict)
    fps: float | None = None
    srt: bool = False
    srt_plain: bool = False
    json: bool = False
    max_gap: float = 1.2
    max_len: float = 12.0
    max_chars: int = 220
    srt_len: float = 6.0
    srt_chars: int = 84
    out: str | None = None

    def resolved_compute(self) -> str:
        # int8_float16: ~5x szybsze niz float16 na karcie 8 GB (float16 zapycha VRAM), jakosc praktycznie ta sama
        return self.compute or ("int8_float16" if self.device == "cuda" else "int8")


@dataclass
class Result:
    src: Path
    duration: float
    words: list
    lines: list
    nspk: int
    outputs: list
    elapsed: float
    base: Path
    header: str
    stats: dict = field(default_factory=dict)


# --------------------------------------------------------------------------- audio
def extract_audio(src: Path, dst: Path) -> None:
    cmd = ["ffmpeg", "-y", "-v", "error", "-i", str(src), "-vn", "-ac", "1", "-ar", str(SR), "-c:a", "pcm_s16le", str(dst)]
    r = subprocess.run(cmd, capture_output=True, text=True, creationflags=NOWIN)
    if r.returncode != 0:
        raise RuntimeError("Nie udało się odczytać dźwięku z pliku (uszkodzony albo bez ścieżki audio?). ffmpeg: "
                           + (r.stderr.strip().splitlines() or ["brak szczegółów"])[-1])


def probe_duration(src: Path) -> float:
    """Czas trwania nagrania w sekundach (0 gdy nie da sie odczytac) - do pokazania w interfejsie przed startem."""
    try:
        o = subprocess.run(["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", str(src)],
                           capture_output=True, text=True, timeout=10, creationflags=NOWIN).stdout.strip()
        return float(o)
    except Exception:
        return 0.0


def load_samples(wav: Path):
    import numpy as np
    import soundfile as sf
    data, sr = sf.read(str(wav), dtype="float32")
    assert sr == SR
    return np.ascontiguousarray(data)


# --------------------------------------------------------------------------- ASR
def _mid(w: Word) -> float:
    return (w.start + w.end) / 2


def _seq_decode(model, audio, o: Options):
    """Dokladny dekoder sekwencyjny (bazowy tryb jakosci)."""
    segs, _ = model.transcribe(
        audio, language=o.language, beam_size=o.beam, word_timestamps=True,
        vad_filter=True, vad_parameters=dict(min_silence_duration_ms=400),
        condition_on_previous_text=False,   # mniej petli/halucynacji
        initial_prompt=o.prompt)
    return segs


def _suspect_spans(segs, samples, words: list[Word], o: Options) -> list[tuple[float, float]]:
    """Fragmenty do dokladnego dokodowania: niska pewnosc modelu albo mowa wykryta przez VAD bez zadnych slow."""
    spans = [(s.start, s.end) for s in segs if s.avg_logprob < o.repair_logprob]
    from faster_whisper.vad import VadOptions, get_speech_timestamps
    for d in get_speech_timestamps(samples, VadOptions(min_silence_duration_ms=500)):
        a, b = d["start"] / SR, d["end"] / SR
        n = sum(1 for w in words if w.end > a and w.start < b)
        # mowa wykryta przez VAD, a slow brak lub podejrzanie malo (typowo 2-3 slowa/s) => model cos zgubil
        if (b - a >= 1.0 and n == 0) or (b - a >= 3.0 and n / (b - a) < 1.0):
            spans.append((a, b))
    spans.sort()
    merged: list[list[float]] = []
    for a, b in spans:
        if merged and a <= merged[-1][1] + 0.5:
            merged[-1][1] = max(merged[-1][1], b)
        else:
            merged.append([a, b])
    return [(a, b) for a, b in merged]


def load_model(name: str, device: str, compute: str):
    """Model z dysku, bez pytania sieci o aktualizacje (offline i bez opoznien przy slabym internecie).
    Dopiero gdy go nie ma w pamieci podrecznej (pierwsze uruchomienie), pobiera go."""
    from faster_whisper import WhisperModel
    try:
        return WhisperModel(name, device=device, compute_type=compute, local_files_only=True)
    except Exception:
        return WhisperModel(name, device=device, compute_type=compute)


_CUDA_ERR = re.compile(r"cuda|cublas|cudnn|cudart|nvrtc|out of memory", re.I)


def transcribe(samples, o: Options, progress: Progress | None = None, stats: dict | None = None,
               cancelled: Callable[[], bool] | None = None) -> list[Word]:
    """ASR. Gdy GPU jest, ale CUDA/cuDNN nie dziala (brak DLL, brak pamieci), jeden raz powtarza na CPU zamiast
    konczyc surowym bledem."""
    try:
        return _transcribe(samples, o, progress, stats, cancelled)
    except InterruptedError:
        raise
    except Exception as e:          # noqa: BLE001
        if o.device != "cuda" or not _CUDA_ERR.search(str(e)):
            raise
        if stats is not None:
            stats["cpu_fallback"] = str(e)[:120]
        if progress:
            progress("asr", 0.01, "GPU niedostępne - liczę na CPU (wolniej)")
        return _transcribe(samples, dataclasses.replace(o, device="cpu", compute=None), progress, stats, cancelled)


def _transcribe(samples, o: Options, progress, stats, cancelled) -> list[Word]:
    from faster_whisper import BatchedInferencePipeline
    stop = cancelled or (lambda: False)
    prog = progress or (lambda *_: None)
    total = len(samples) / SR
    t0 = time.time()
    model_name = "large-v3-turbo" if o.asr_mode == "fast" and o.model == "large-v3" else o.model
    model = load_model(model_name, o.device, o.resolved_compute())
    if stats is not None:
        stats["model_load_s"] = round(time.time() - t0, 1)
    prog("asr", 0.01, "Rozpoznawanie mowy")

    words: list[Word] = []
    use_batch = o.asr_mode in ("hybrid", "fast") and o.device == "cuda"
    if use_batch:
        pipe = BatchedInferencePipeline(model)
        it, _ = pipe.transcribe(
            samples, language=o.language, beam_size=o.beam, word_timestamps=True, batch_size=o.batch,
            vad_filter=True, vad_parameters=dict(min_silence_duration_ms=2000), initial_prompt=None)
        segs = []
        for s in it:
            if stop():
                raise InterruptedError
            segs.append(s)
            words += [Word(w.start, w.end, w.word.strip()) for w in (s.words or [])]
            prog("asr", min(s.end / total, 1.0) * (0.75 if o.asr_mode == "hybrid" else 1.0), "Rozpoznawanie mowy")
        words = [w for w in words if w.text]
        if o.asr_mode == "hybrid":
            spans = _suspect_spans(segs, samples, words, o)
            pad = 0.5
            repaired = 0.0
            for i, (a, b) in enumerate(spans):
                lo, hi = max(0.0, a - pad), min(total, b + pad)
                new = [Word(w.start + lo, w.end + lo, w.word.strip())
                       for s in _seq_decode(model, samples[int(lo * SR):int(hi * SR)], o) for w in (s.words or [])]
                new = [w for w in new if w.text and a <= _mid(w) < b]
                words = [w for w in words if not (a <= _mid(w) < b)] + new
                repaired += b - a
                prog("asr", 0.75 + 0.25 * (i + 1) / len(spans), "Dokładne sprawdzanie trudnych fragmentów")
            words.sort(key=lambda w: w.start)
            if stats is not None:
                stats["repaired_s"] = round(repaired, 1)
                stats["repaired_spans"] = len(spans)
    else:
        last = 0.0
        for s in _seq_decode(model, samples, o):
            if stop():
                raise InterruptedError
            words += [Word(w.start, w.end, w.word.strip()) for w in (s.words or [])]
            if s.end - last > 5:
                last = s.end
                prog("asr", min(s.end / total, 1.0), "Rozpoznawanie mowy")
        words = [w for w in words if w.text]
    del model
    if stats is not None:
        stats["asr_s"] = round(time.time() - t0, 1)
    return words


# --------------------------------------------------------------------------- diarization (osobny proces)
def _diar_worker(wav: str, out_json: str, embedding: str, num_speakers: int, threshold: float, threads: int) -> None:
    """Uruchamiane w osobnym procesie: sherpa-onnx na CPU. Postep na stdout jako 'P 0.42'."""
    import sherpa_onnx
    samples = load_samples(Path(wav))
    cfg = sherpa_onnx.OfflineSpeakerDiarizationConfig(
        segmentation=sherpa_onnx.OfflineSpeakerSegmentationModelConfig(
            pyannote=sherpa_onnx.OfflineSpeakerSegmentationPyannoteModelConfig(
                model=str(MODELS / "sherpa-onnx-pyannote-segmentation-3-0" / "model.onnx")),
            num_threads=threads),
        embedding=sherpa_onnx.SpeakerEmbeddingExtractorConfig(model=str(MODELS / embedding), num_threads=threads),
        clustering=sherpa_onnx.FastClusteringConfig(num_clusters=num_speakers, threshold=threshold),
        min_duration_on=0.3, min_duration_off=0.5)
    if not cfg.validate():
        print("ERR zla konfiguracja diarization (sprawdz pliki w models/)", flush=True)
        sys.exit(2)
    sd = sherpa_onnx.OfflineSpeakerDiarization(cfg)

    def cb(done, total, _arg=None):
        print(f"P {done / max(total, 1):.3f}", flush=True)
        return 0

    res = sd.process(samples, callback=cb).sort_by_start_time()
    Path(out_json).write_text(json.dumps([(r.start, r.end, r.speaker) for r in res]), encoding="utf-8")
    print("DONE", flush=True)


class DiarJob:
    """Diarization uruchomiona w tle, w osobnym procesie (rownolegle z ASR na GPU)."""

    def __init__(self, wav: Path, o: Options, workdir: Path):
        self.out = workdir / "diar.json"
        self.frac = 0.0
        self.err = ""
        cmd = [sys.executable, str(HERE / "transkrypt.py"), "--_diar", str(wav), str(self.out), o.embedding,
               str(o.speakers), str(o.threshold), str(o.threads)]
        self.p = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, creationflags=NOWIN)
        import threading
        self.t = threading.Thread(target=self._read, daemon=True)
        self.t.start()

    def _read(self) -> None:
        for line in self.p.stdout:
            line = line.strip()
            if line.startswith("P "):
                self.frac = float(line[2:])
            elif line and line != "DONE":
                self.err += line + "\n"

    def wait(self):
        self.p.wait()
        self.t.join(timeout=2)
        if self.p.returncode != 0 or not self.out.exists():
            raise RuntimeError("Diarization nie powiodla sie: " + self.err.strip()[-300:])
        self.frac = 1.0
        return [tuple(x) for x in json.loads(self.out.read_text(encoding="utf-8"))]

    def kill(self) -> None:
        if self.p.poll() is None:
            self.p.kill()
        try:
            self.p.wait(timeout=5)          # inaczej Windows trzyma jeszcze a.wav i sprzatanie katalogu tymczasowego sie wywala
        except Exception:               # noqa: BLE001
            pass


def assign_speakers(words: list[Word], segs) -> None:
    """Kazde slowo dostaje mowce z segmentu, w ktorym lezy jego srodek (lub najblizszego)."""
    if not segs:
        for w in words:
            w.speaker = 0
        return
    for w in words:
        mid = _mid(w)
        best, best_d = segs[0][2], 1e9
        for s, e, spk in segs:
            if s <= mid <= e:
                best, best_d = spk, 0
                break
            d = min(abs(mid - s), abs(mid - e))
            if d < best_d:
                best, best_d = spk, d
        w.speaker = best


def smooth(words: list[Word], max_blip: int = 2) -> None:
    """Usun pojedyncze 'migniecia' mowcy: A A A B A A A -> wszystko A."""
    i, n = 0, len(words)
    while i < n:
        j = i
        while j < n and words[j].speaker == words[i].speaker:
            j += 1
        if 0 < i and j < n and (j - i) <= max_blip and words[i - 1].speaker == words[j].speaker \
                and words[j - 1].end - words[i].start < 1.0:
            for k in range(i, j):
                words[k].speaker = words[i - 1].speaker
        i = j


def merge_minor(words: list[Word], min_sec: float) -> int:
    """Mowcy z lacznym czasem < min_sec to zwykle blad klasteryzacji - doklej do sasiedniej wypowiedzi."""
    if min_sec <= 0 or not words:
        return 0
    total: dict[int, float] = {}
    for w in words:
        total[w.speaker] = total.get(w.speaker, 0.0) + (w.end - w.start)
    minor = {s for s, t in total.items() if t < min_sec}
    if not minor or len(minor) == len(total):
        return 0
    n = len(words)
    for i, w in enumerate(words):
        if w.speaker in minor:
            lo = i - 1
            while lo >= 0 and words[lo].speaker in minor:
                lo -= 1
            hi = i + 1
            while hi < n and words[hi].speaker in minor:
                hi += 1
            cand = []
            if lo >= 0:
                cand.append((w.start - words[lo].end, words[lo].speaker))
            if hi < n:
                cand.append((words[hi].start - w.end, words[hi].speaker))
            w.speaker = min(cand)[1]
    return len(minor)


def snap_sentences(words: list[Word], pause: float = 0.5) -> int:
    """Granica mowcow wypada czesto kilka slow od wlasciwego miejsca (diarization dziala na ramkach).
    Jesli zmiana mowcy jest w srodku zdania i nie ma tam realnej pauzy (< pause s),
    caly fragment zdania dostaje mowce z wiekszoscia czasu. Zwraca liczbe poprawionych slow."""
    changed, i, n = 0, 0, len(words)
    while i < n:
        j = i
        while j < n - 1 and not words[j].text.endswith(SENT_END):
            j += 1
        sent = words[i:j + 1]
        if len({w.speaker for w in sent}) > 1:
            start = 0
            for k in range(1, len(sent) + 1):
                if k == len(sent) or sent[k].start - sent[k - 1].end >= pause:
                    chunk = sent[start:k]
                    votes: dict[int, float] = {}
                    for w in chunk:
                        votes[w.speaker] = votes.get(w.speaker, 0.0) + (w.end - w.start)
                    win = max(votes, key=votes.get)
                    for w in chunk:
                        if w.speaker != win:
                            w.speaker = win
                            changed += 1
                    start = k
        i = j + 1
    return changed


def renumber(words: list[Word]) -> dict[int, int]:
    """Mowcy numerowani w kolejnosci pierwszego odezwania: 1, 2, 3..."""
    order: dict[int, int] = {}
    for w in words:
        if w.speaker not in order:
            order[w.speaker] = len(order) + 1
    for w in words:
        w.speaker = order[w.speaker]
    return order


# --------------------------------------------------------------------------- linie
def build_lines(words: list[Word], max_gap: float, max_len: float, max_chars: int) -> list[Line]:
    lines: list[Line] = []
    cur: list[Word] = []

    def flush():
        if cur:
            lines.append(Line(cur[0].start, cur[-1].end, cur[0].speaker, " ".join(w.text for w in cur)))
            cur.clear()

    for w in words:
        if cur:
            gap = w.start - cur[-1].end
            dur = w.end - cur[0].start
            chars = sum(len(x.text) + 1 for x in cur)
            sentence_end = cur[-1].text.endswith(SENT_END)
            soft = sentence_end and (dur > max_len * 0.5 or chars > max_chars * 0.5)
            hard = dur > max_len or chars > max_chars
            if (w.speaker != cur[0].speaker or gap > max_gap or soft or (hard and gap > 0.15)
                    or dur > max_len * 1.5 or chars > max_chars * 1.5):
                flush()
        cur.append(w)
    flush()
    return lines


# --------------------------------------------------------------------------- format
def ts(sec: float, fmt: str = "txt", fps: float | None = None) -> str:
    sec = max(sec, 0.0)
    h, m, s = int(sec // 3600), int(sec % 3600 // 60), sec % 60
    if fmt == "srt":
        ms = int(round((s - int(s)) * 1000))
        if ms == 1000:
            ms = 999
        return f"{h:02d}:{m:02d}:{int(s):02d},{ms:03d}"
    if fmt == "tc" and fps:
        f = int(round((s - int(s)) * fps))
        return f"{h:02d}:{m:02d}:{int(s):02d}:{min(f, int(fps) - 1):02d}"
    return f"{h:02d}:{m:02d}:{s:06.3f}"


def speaker_name(n: int, names: dict[int, str]) -> str:
    return names.get(n) or f"Mówca {n}"


def write_txt(path: Path, lines: list[Line], names, fps, header: str) -> None:
    out = [header, ""]
    for l in lines:
        a = ts(l.start, "tc" if fps else "txt", fps)
        b = ts(l.end, "tc" if fps else "txt", fps)
        out.append(f"[{a} - {b}] {speaker_name(l.speaker, names)}: {l.text}")
    path.write_text("\n".join(out) + "\n", encoding="utf-8")


def write_srt(path: Path, lines: list[Line], names, with_names: bool) -> None:
    out, prev = [], None
    for i, l in enumerate(lines, 1):
        txt = f"{speaker_name(l.speaker, names)}: {l.text}" if with_names and l.speaker != prev else l.text
        prev = l.speaker
        out.append(f"{i}\n{ts(l.start, 'srt')} --> {ts(l.end, 'srt')}\n{txt}\n")
    path.write_text("\n".join(out), encoding="utf-8")


def write_json(path: Path, lines: list[Line], words: list[Word], names) -> None:
    data = {"lines": [dict(start=l.start, end=l.end, speaker=speaker_name(l.speaker, names), text=l.text) for l in lines],
            "words": [dict(start=w.start, end=w.end, speaker=speaker_name(w.speaker, names), text=w.text) for w in words]}
    path.write_text(json.dumps(data, ensure_ascii=False, indent=1), encoding="utf-8")


def write_outputs(res: Result, o: Options, names: dict[int, str]) -> list[str]:
    """Zapis (lub ponowny zapis, np. po zmianie nazw mowcow) wszystkich plikow wynikowych."""
    outs = []
    write_txt(res.base.with_suffix(".txt"), res.lines, names, o.fps, res.header)
    outs.append(str(res.base.with_suffix(".txt")))
    if o.srt:
        srt_lines = build_lines(res.words, o.max_gap, o.srt_len, o.srt_chars)
        write_srt(res.base.with_suffix(".srt"), srt_lines, names, with_names=not o.srt_plain)
        outs.append(str(res.base.with_suffix(".srt")))
    if o.json:
        write_json(res.base.with_suffix(".json"), res.lines, res.words, names)
        outs.append(str(res.base.with_suffix(".json")))
    return outs


# --------------------------------------------------------------------------- calosc
def run_job(src: Path, o: Options, progress: Progress | None = None,
            cancelled: Callable[[], bool] | None = None) -> Result:
    prog = progress or (lambda *_: None)
    stop = cancelled or (lambda: False)
    _raise_priority()
    out_dir = Path(o.out) if o.out else src.parent
    out_dir.mkdir(parents=True, exist_ok=True)
    t0 = time.time()
    stats: dict = {}
    diar: DiarJob | None = None
    with tempfile.TemporaryDirectory() as td:
        try:
            prog("audio", 0.01, "Wyciągam dźwięk z nagrania")
            wav = Path(td) / "a.wav"
            extract_audio(src, wav)
            samples = load_samples(wav)
            dur = len(samples) / SR
            stats["audio_s"] = round(time.time() - t0, 1)
            if dur < 0.5:
                raise RuntimeError("Nagranie nie zawiera dźwięku")
            if stop():
                raise InterruptedError
            if not o.no_diarize:
                diar = DiarJob(wav, o, Path(td))              # rusza od razu, rownolegle z ASR

            # Jeden wspolny pasek postepu: ASR (GPU) i diarization (CPU, osobny proces) pracuja rownolegle,
            # wiec watek-zegar co chwile skleja oba ulamki, nawet gdy ASR akurat nic nie raportuje (np. ladowanie modelu).
            state = {"asr": 0.0, "stage": "asr", "msg": "Ładuję model rozpoznawania mowy", "stop": False}

            def asr_prog(stage, frac, msg):
                state["asr"], state["msg"] = frac, msg

            def ticker():
                while not state["stop"]:
                    d = diar.frac if diar else 1.0
                    prog(state["stage"], 0.04 + 0.90 * (0.65 * state["asr"] + 0.35 * d), state["msg"])
                    time.sleep(0.35)

            import threading
            tk = threading.Thread(target=ticker, daemon=True)
            tk.start()
            try:
                words = transcribe(samples, o, asr_prog, stats, stop)
                state["asr"] = 1.0
                if stop():
                    raise InterruptedError

                nspk = 1
                if diar is not None:
                    state["stage"], state["msg"] = "diar", "Rozpoznaję, kto mówi"
                    while diar.p.poll() is None:                # ASR skonczyl sie pierwszy - czekamy na diarization
                        if stop():
                            raise InterruptedError
                        time.sleep(0.2)
            finally:
                state["stop"] = True
                tk.join(timeout=2)
            if diar is not None:
                segs = diar.wait()
                assign_speakers(words, segs)
                stats["minor_merged"] = merge_minor(words, o.min_speaker_sec)
                if not o.no_snap:
                    stats["snapped_words"] = snap_sentences(words)
                smooth(words)
                nspk = len(renumber(words))
            else:
                for w in words:
                    w.speaker = 1
            stats["total_before_save_s"] = round(time.time() - t0, 1)
        except BaseException:
            if diar:
                diar.kill()
            raise

    prog("save", 0.96, "Zapisuję pliki")
    lines = build_lines(words, o.max_gap, o.max_len, o.max_chars)
    header = f"# {src.name} | {dur / 60:.1f} min | mowcow: {nspk} | jezyk: {o.language} | model: {o.model}"
    res = Result(src, dur, words, lines, nspk, [], 0.0, out_dir / src.stem, header, stats)
    res.outputs = write_outputs(res, o, o.names)
    res.elapsed = time.time() - t0
    prog("save", 1.0, "Gotowe")
    return res


# --------------------------------------------------------------------------- CLI
def parse_names(s: str | None) -> dict[int, str]:
    out: dict[int, str] = {}
    for part in (s or "").split(","):
        if "=" in part:
            k, v = part.split("=", 1)
            out[int(k)] = v.strip()
    return out


def main() -> None:
    if len(sys.argv) > 1 and sys.argv[1] == "--_diar":          # tryb wewnetrzny: proces diarization
        _raise_priority()
        wav, out, emb, ns, thr, th = sys.argv[2:8]
        _diar_worker(wav, out, emb, int(ns), float(thr), int(th))
        return

    p = argparse.ArgumentParser(description="Wideo/audio -> polski TXT z czasami i mowcami")
    p.add_argument("input", nargs="+", help="plik(i) lub folder z wideo/audio")
    p.add_argument("-o", "--out", help="folder wyjsciowy (domyslnie obok pliku)")
    p.add_argument("-m", "--model", default="large-v3", help="large-v3 | large-v3-turbo | medium | small ...")
    p.add_argument("-l", "--language", default="pl")
    p.add_argument("--device", default="cuda", choices=["cuda", "cpu"])
    p.add_argument("--compute", default=None, help="int8_float16 (GPU, domyslnie) | float16 (max jakosc, duzo VRAM) | int8 (CPU)")
    p.add_argument("--asr-mode", default="exact", choices=["exact", "hybrid", "fast"],
                   help="exact: pelny tryb sekwencyjny, jakosc referencyjna (domyslnie) | hybrid: wsadowo + dokodowanie trudnych fragmentow (EKSPERYMENTALNY, 0.86-0.90 zgodnosci z exact) | fast: turbo wsadowo (robocze)")
    p.add_argument("--batch", type=int, default=8, help="rozmiar partii w trybie wsadowym (mniej = mniej VRAM)")
    p.add_argument("--repair-logprob", type=float, default=-0.20, help="prog pewnosci, ponizej ktorego fragment jest dokodowywany dokladnie")
    p.add_argument("--beam", type=int, default=5)
    p.add_argument("--prompt", default=Options.prompt, help="initial prompt (podpowiedz stylu/slownictwa)")
    p.add_argument("-s", "--speakers", type=int, default=-1, help="liczba mowcow, jesli znana (-1 = auto)")
    p.add_argument("--threshold", type=float, default=0.8, help="prog klasteryzacji przy auto (mniejszy = wiecej mowcow)")
    p.add_argument("--min-speaker-sec", type=float, default=4.0, help="mowcy z mniejsza lacznie iloscia mowy sa scalani (0 = wylacz)")
    p.add_argument("--embedding", default="wespeaker_vox.onnx", help="model osadzen mowcow z folderu models/")
    p.add_argument("--no-diarize", action="store_true", help="bez rozrozniania mowcow")
    p.add_argument("--no-snap", action="store_true", help="nie dociagaj granic mowcow do granic zdan")
    p.add_argument("--names", help='nazwy mowcow, np. "1=Ala,2=Jan"')
    p.add_argument("--fps", type=float, help="timecode w klatkach HH:MM:SS:FF zamiast milisekund (np. 25)")
    p.add_argument("--srt", action="store_true", help="zapisz tez .srt (z nazwami mowcow)")
    p.add_argument("--srt-plain", action="store_true", help="w .srt sam tekst, bez nazw mowcow")
    p.add_argument("--json", action="store_true", help="zapisz tez .json ze slowami")
    p.add_argument("--max-gap", type=float, default=1.2, help="przerwa (s) dzielaca linie")
    p.add_argument("--max-len", type=float, default=12.0, help="max dlugosc linii TXT (s); zdania dziela sie od polowy")
    p.add_argument("--max-chars", type=int, default=220)
    p.add_argument("--srt-len", type=float, default=6.0, help="max dlugosc napisu w SRT (s)")
    p.add_argument("--srt-chars", type=int, default=84, help="max znakow napisu w SRT (84 = 2 wiersze po 42)")
    p.add_argument("--threads", type=int, default=4, help="watki diarization")
    p.add_argument("--stats", action="store_true", help="wypisz statystyki czasow")
    a = p.parse_args()
    stats_flag = a.stats
    kw = {k: v for k, v in vars(a).items() if k not in ("input", "stats", "names")}
    o = Options(**kw, names=parse_names(a.names))
    if o.device == "cuda":
        _register_cuda_dlls()

    files: list[Path] = []
    for item in a.input:
        pth = Path(item)
        if pth.is_dir():
            files += sorted(x for x in pth.iterdir() if x.suffix.lower() in VIDEO_EXT)
        elif pth.exists():
            files.append(pth)
        else:
            print(f"Brak pliku: {pth}", file=sys.stderr)
    if not files:
        raise SystemExit("Nic do przetworzenia")
    last_stage = [""]

    def pr(stage, frac, msg):
        if stage != last_stage[0]:
            last_stage[0] = stage
            print(f"  [{frac * 100:3.0f}%] {msg}", file=sys.stderr)

    for f in files:
        print(f"\n== {f.name}", file=sys.stderr)
        last_stage[0] = ""
        r = run_job(f, o, pr)
        print(f"  audio {r.duration / 60:.1f} min, mowcow: {r.nspk}, slow: {len(r.words)}, "
              f"czas: {r.elapsed:.0f}s ({r.duration / r.elapsed:.1f}x)", file=sys.stderr)
        if stats_flag:
            print(f"  {r.stats}", file=sys.stderr)
        print(f"  -> {r.outputs[0]}", file=sys.stderr)


if __name__ == "__main__":
    main()
