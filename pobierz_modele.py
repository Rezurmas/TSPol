"""Pobiera modele rozpoznawania mowcow (sherpa-onnx) do folderu models/. Whisper large-v3 pobiera sie sam przy pierwszym uruchomieniu."""
import tarfile
import urllib.request
from pathlib import Path

MODELS = Path(__file__).resolve().parent / "models"
BASE = "https://github.com/k2-fsa/sherpa-onnx/releases/download/"
SEG = BASE + "speaker-segmentation-models/sherpa-onnx-pyannote-segmentation-3-0.tar.bz2"
EMB = BASE + "speaker-recongition-models/wespeaker_en_voxceleb_resnet34_LM.onnx"   # "recongition" - tak jest w nazwie wydania


def fetch(url: str, dst: Path) -> None:
    if dst.exists():
        print("jest:", dst.name)
        return
    print("pobieram:", url)
    tmp = dst.with_suffix(dst.suffix + ".part")
    urllib.request.urlretrieve(url, tmp)
    tmp.replace(dst)


def main() -> None:
    MODELS.mkdir(exist_ok=True)
    fetch(EMB, MODELS / "wespeaker_vox.onnx")
    seg_dir = MODELS / "sherpa-onnx-pyannote-segmentation-3-0"
    if not (seg_dir / "model.onnx").exists():
        arc = MODELS / "seg.tar.bz2"
        fetch(SEG, arc)
        with tarfile.open(arc) as t:
            t.extractall(MODELS, filter="data")
    print("gotowe:", MODELS)


if __name__ == "__main__":
    main()
