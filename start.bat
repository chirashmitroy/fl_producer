@echo off
cd /d "%~dp0"
call .venv\Scripts\activate.bat
python run.py %1
pause
