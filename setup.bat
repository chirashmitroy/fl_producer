@echo off
REM ================= Csnister - one-time setup =================
cd /d "%~dp0"
echo.
echo  Setting up Csnister...
echo.

where python >nul 2>nul
if errorlevel 1 (
  echo  [X] Python not found. Install it from python.org first.
  pause & exit /b 1
)

if not exist ".venv" (
  echo  Creating virtual environment...
  python -m venv .venv
)

call .venv\Scripts\activate.bat

echo  Installing packages ^(this takes a few minutes^)...
python -m pip install --upgrade pip --quiet
python -m pip install -r requirements.txt

if not exist ".env" (
  copy .env.example .env >nul
  echo.
  echo  =====================================================
  echo   Created .env  --  OPEN IT AND PASTE YOUR GEMINI KEY
  echo   Get a free key at: https://aistudio.google.com
  echo  =====================================================
)

echo.
echo  Setup complete.
echo.
echo  Launch the app:      Csnister.vbs   (double-click)
echo  Desktop shortcut:    Make_Desktop_Shortcut.vbs
echo  Terminal version:    start.bat
echo  Check the setup:     python doctor.py
echo.
pause
