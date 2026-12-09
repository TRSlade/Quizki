@echo off
rem Builds dist\Quizki.exe - a single file you can share.
cd /d "%~dp0.."
if not exist ".venv\Scripts\python.exe" python -m venv .venv
".venv\Scripts\python.exe" -m pip install -q -r requirements.txt -r packaging\requirements-build.txt || exit /b 1
".venv\Scripts\python.exe" packaging\make_icon.py || exit /b 1
".venv\Scripts\python.exe" -m PyInstaller --noconfirm --clean --distpath dist --workpath build packaging\Quizki.spec || exit /b 1
echo.
echo Done: dist\Quizki.exe
