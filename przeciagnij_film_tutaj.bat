@echo off
rem Przeciagnij plik(i) wideo/audio albo folder na ten plik -> obok filmu powstanie .txt (i .srt)
chcp 65001 >nul
cd /d "%~dp0"
if "%~1"=="" (
  echo Przeciagnij plik wideo/audio na ten plik .bat
  pause
  exit /b 1
)
".venv\Scripts\python.exe" -u transkrypt.py %* --srt
echo.
echo Gotowe. Pliki .txt i .srt leza obok filmu.
pause
