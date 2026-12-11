<div align="center">

<img src="docs/banner.svg" alt="TSPol: polskie napisy z podziałem na mówców" width="100%">

**Wideo lub audio → polski transkrypt z timecodami i mówcami. Pod napisy w DaVinci Resolve.**<br>
Wszystko liczy się na Twoim komputerze: bez chmury, bez kont, bez tokenów.

![Python](https://img.shields.io/badge/Python-3.12-3776AB?style=flat-square&logo=python&logoColor=white)
![Whisper](https://img.shields.io/badge/faster--whisper-large--v3-10a37f?style=flat-square)
![sherpa-onnx](https://img.shields.io/badge/mówcy-sherpa--onnx-7c5cff?style=flat-square)
![GPU](https://img.shields.io/badge/CUDA-RTX-76B900?style=flat-square&logo=nvidia&logoColor=white)
![Windows](https://img.shields.io/badge/Windows-11-0078D4?style=flat-square&logo=windows&logoColor=white)
![Testy](https://img.shields.io/badge/testy-39%20✓-2ea043?style=flat-square)

</div>

```text
[00:00:52.160 - 00:01:03.940] Mówca 2: Największą trudność? Wydaje mi się, że będzie to Mongolia.
```

## Co to robi

Wrzucasz nagranie (MP4, MOV, MKV, M4A, WAV…), a obok niego pojawiają się:

- **`.txt`**: każda wypowiedź z czasem początku i końca oraz mówcą,
- **`.srt`**: gotowe napisy do zaimportowania w Resolve (opcjonalnie),
- **`.json`**: pojedyncze słowa z czasami i mówcami, jeśli chcesz coś dalej z nimi robić.

Czasy mogą być w milisekundach albo w klatkach (`HH:MM:SS:FF` przy 24/25/30 kl./s), zgodnie z osią czasu w montażówce.

## Okno aplikacji

<p align="center">
  <img src="docs/start.webp" alt="Ekran startowy TSPol: oś czasu z falą reagującą na kursor" width="860">
</p>

Scena na górze to oś czasu z falą. Najedź kursorem, a zobaczysz znacznik z timecodem. Przeciągnij plik, a fala się zapali. W trakcie pracy znacznik pokazuje postęp. Wszystkie ustawienia leżą w kafelkach pod sceną i są zapamiętywane między uruchomieniami.

<p align="center">
  <img src="docs/mowcy.webp" alt="Gotowe zadanie: tory mówców jak ścieżki w montażówce i podgląd transkryptu" width="860">
</p>

Gotowy wynik dostaje **tory mówców** jak ścieżki w montażówce. Jazda kursorem po torze podświetla wiersz w transkrypcie, a kliknięcie do niego przewija. Nazwy mówców zmieniasz w miejscu („Mówca 1” → „Ala”), a pliki TXT i SRT przepisują się od razu, bez ponownego liczenia. Jest też wyszukiwarka w transkrypcie (ignoruje polskie znaki: „zrodlo” znajdzie „źródło”), kopiowanie wiersza kliknięciem oraz kolejka wielu plików z szacowanym czasem do końca.

<p align="center">
  <img src="docs/motywy.webp" alt="Zmiana motywu kolorystycznego: Szmaragd, Zachód, Lód" width="860">
</p>

Osiem motywów kolorystycznych w przestrzeni OKLCH oraz suwak własnego odcienia. Tło i scena są rysowane w WebGL2 (zorza, poświata słupków, iskry), a bez WebGL2 strona przechodzi na zwykły rysunek 2D. Ustawienie **Ruch → Oszczędny / Wyłączony** gasi efekty i oddaje kartę graficzną Whisperowi. Respektowane jest też systemowe „ogranicz animacje”.

<details>
<summary><b>Skróty klawiszowe</b></summary>

| Klawisz | Działanie |
|---|---|
| <kbd>O</kbd> | wybór plików |
| <kbd>T</kbd> | następny motyw |
| <kbd>/</kbd> | szukaj w transkrypcie |
| <kbd>F</kbd> | licznik klatek |
| <kbd>Enter</kbd> | zapisz nazwy mówców |

</details>

## Jak to działa

```mermaid
flowchart LR
    A[🎬 nagranie] -->|ffmpeg| B[audio 16 kHz]
    B --> C["🧠 Whisper large-v3<br/>GPU · int8_float16"]
    B --> D["👥 rozpoznawanie mówców<br/>sherpa-onnx · CPU"]
    C --> E[słowa z czasami]
    D --> F[kto mówi kiedy]
    E --> G[dopasowanie słów do mówców<br/>i granic do końca zdań]
    F --> G
    G --> H[📄 TXT · SRT · JSON]
```

Tekst (na karcie graficznej) i rozpoznawanie mówców (w osobnym procesie na procesorze) liczą się **równolegle**. Potem każde słowo dostaje mówcę, granice wypowiedzi są dociągane do końca zdań, a krótkie „fałszywe” głosy poniżej 4 s mowy są scalane z resztą. Gdy CUDA zawiedzie (brak pamięci, sterownik), zadanie samo powtarza się na procesorze.

## Szybkość

Zmierzone na laptopie z RTX 4060 (8 GB) i i7-13620H, nagranie 5:19, wiersz poleceń:

| | Czas |
|---|---|
| przed optymalizacją | 258 s |
| **teraz** (4 kolejne przebiegi) | **41–44 s** |

Tekst wychodzi identyczny z wersją bazową (718 słów, zgodność 100%). Uwagi z pomiarów:

- na planie zasilania „Zrównoważony” lub z innymi programami w tle ten sam plik trwa 160–250 s, więc przed dużą partią włącz „Wysoka wydajność”;
- praca przez okno z animowaną stroną jest wolniejsza, bo strona też używa GPU. Najszybciej idzie z wiersza poleceń, przez `przeciagnij_film_tutaj.bat` albo z ustawieniem **Ruch → Wyłączony**;
- pierwsze zadanie po starcie ładuje model (kilka do kilkunastu sekund).

Przy 2–3 osobach podaj liczbę mówców (`-s 2`). Tryb automatyczny potrafi rozbić jedną osobę na dwie etykiety.

## Instalacja

Wymagania: Windows, Python 3.12, [ffmpeg](https://ffmpeg.org/) w `PATH`, karta NVIDIA z CUDA (bez niej działa na procesorze, tylko dużo wolniej).

```powershell
git clone https://github.com/Rezurmas/TSPol.git
cd TSPol
uv venv --python 3.12 .venv            # albo: py -3.12 -m venv .venv
uv pip install --python .venv\Scripts\python.exe -r requirements.txt
.venv\Scripts\python.exe pobierz_modele.py
```

`pobierz_modele.py` ściąga do `models/` dwa modele rozpoznawania mówców z wydań [k2-fsa/sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx/releases) (~35 MB razem). Model Whisper large-v3 (~3 GB) pobierze się sam przy pierwszym uruchomieniu.

## Uruchamianie

| Sposób | Jak |
|---|---|
| **Okno aplikacji** | dwuklik `TSPol.bat`, potem przeciągnij nagrania do okna albo „Wybierz pliki” |
| Przeciągnij i puść | upuść plik na `przeciagnij_film_tutaj.bat`, a `.txt` i `.srt` pojawią się obok nagrania |
| Wiersz poleceń | `.venv\Scripts\python.exe transkrypt.py film.mp4 -s 2 --fps 25 --srt` |
| Przeglądarka | `.venv\Scripts\python.exe gui.py --no-window` (wypisze adres `http://127.0.0.1:…`) |

Wyniki trafiają obok nagrania. Plik wrzucony przez przeglądarkę (bez znanej ścieżki) trafia do `Dokumenty\transkrypt-wyniki`.

<details>
<summary><b>Opcje wiersza poleceń</b></summary>

| Opcja | Znaczenie |
|---|---|
| `-s N` | liczba mówców, jeśli znana (**zalecane** przy 2–3 osobach i krótkich klipach) |
| `--names "1=Ala,2=Jan"` | etykiety mówców (numery według kolejności pierwszego odezwania) |
| `--fps 25` | timecode klatkowy `HH:MM:SS:FF` zamiast milisekund |
| `--srt` / `--srt-plain` | SRT (nazwa mówcy tylko przy zmianie mówcy / sam tekst) |
| `--json` | słowa z czasami i mówcami |
| `--asr-mode exact` | **domyślny**: pełne dekodowanie, jakość referencyjna |
| `--asr-mode fast` | wsadowo, bardzo szybko, ale gubi fragmenty (tylko szkice) |
| `--asr-mode hybrid` | eksperymentalny: 0,86–0,90 zgodności z `exact`, nie do napisów |
| `--compute float16` | więcej VRAM, bez zysku jakości na karcie 8 GB |
| `--no-diarize` | bez rozpoznawania mówców |
| `--threshold 0.8` | próg grupowania głosów (mniejszy = więcej mówców) |
| `--stats` | czasy poszczególnych etapów |

</details>

## Prywatność i bezpieczeństwo

- Nic nie wychodzi z komputera. Sieć jest potrzebna tylko raz, do pobrania modeli.
- Serwer okna słucha wyłącznie na `127.0.0.1` pod losowym portem, sprawdza nagłówek `Host` i wymaga tokenu generowanego przy każdym starcie.
- Pliki wrzucone przez przeglądarkę lądują w folderze tymczasowym i są kasowane po zakończeniu zadania.
- Ustawienia (motyw, opcje) zapisują się w `~\.tspol\settings.json`.

## Testy

```powershell
$env:PYTHONUTF8=1; .venv\Scripts\python.exe -m pytest -q
```

39 testów: logika łączenia słów i mówców, formaty czasu, przejście CUDA→CPU, anulowanie oraz bezpieczeństwo serwera (token, `Host`, `Content-Length`, biała lista plików, ucieczka z `<script>`). Test integracyjny na prawdziwym nagraniu uruchamia się, gdy wskażesz klip i wzorzec przez `TSPOL_TEST_CLIP` i `TSPOL_TEST_GOLDEN`. W przeciwnym razie jest pomijany.

## Struktura

```text
transkrypt.py          pipeline: audio → tekst → mówcy → pliki
gui.py                 lokalny serwer + okno (pywebview albo Edge --app)
ui/                    interfejs: index.html, app.js, app.css, gl.js (WebGL2), theme.js (OKLCH)
pobierz_modele.py      pobieranie modeli mówców
tests/                 pytest
docs/                  baner i animacje do tego README
```

## Podziękowania

- [faster-whisper](https://github.com/SYSTRAN/faster-whisper) i [Whisper](https://github.com/openai/whisper): rozpoznawanie mowy
- [sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx), [pyannote segmentation 3.0](https://huggingface.co/pyannote/segmentation-3.0) i [WeSpeaker](https://github.com/wenet-e2e/wespeaker): rozpoznawanie mówców
- [pywebview](https://pywebview.flowrl.com/): natywne okno
- [Mona Sans](https://github.com/github/mona-sans): krój pisma interfejsu, licencja SIL OFL 1.1 (`ui/fonts/OFL.txt`)

Modele mają własne licencje, opisane u ich autorów.
