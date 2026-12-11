@echo off
rem Otwiera okno aplikacji TSPol (bez czarnej konsoli).
cd /d "%~dp0"
start "" ".venv\Scripts\pythonw.exe" gui.py
