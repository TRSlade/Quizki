#!/bin/bash
# Builds dist/Quizki-mac.zip (containing Quizki.app). Run on a Mac:  bash packaging/build_mac.sh
# The app matches the Mac it's built on: Apple Silicon (M1-M4) or Intel.
set -euo pipefail
cd "$(dirname "$0")/.."
python3 -m venv .venv-mac
.venv-mac/bin/pip install -q -r requirements.txt -r packaging/requirements-build.txt
.venv-mac/bin/python packaging/make_icon.py
.venv-mac/bin/python -m PyInstaller --noconfirm --clean --distpath dist --workpath build packaging/Quizki.spec
# ad-hoc sign so macOS treats the bundle as one app (still "unidentified developer" without a paid Apple ID)
codesign --force --deep --sign - dist/Quizki.app
(cd dist && ditto -c -k --keepParent Quizki.app "Quizki-mac-$(uname -m).zip")
echo "Done: dist/Quizki-mac-$(uname -m).zip"
