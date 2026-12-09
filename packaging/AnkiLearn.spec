# PyInstaller recipe for AnkiLearn.
#   Windows: a single AnkiLearn.exe          (packaging\build_windows.bat)
#   macOS:   AnkiLearn.app                     (packaging/build_mac.sh)
import sys
from pathlib import Path

from PyInstaller.utils.hooks import collect_all

ROOT = Path(SPECPATH).parent
datas, binaries, hiddenimports = [(str(ROOT / "static"), "static")], [], []
for pkg in ("anki", "webview"):
    d, b, h = collect_all(pkg)
    datas += d
    binaries += b
    hiddenimports += h

a = Analysis(
    [str(ROOT / "desktop.py")],
    pathex=[str(ROOT)],
    datas=datas,
    binaries=binaries,
    hiddenimports=hiddenimports,
    excludes=["tkinter", "matplotlib", "numpy", "PyQt5", "PyQt6", "PySide6", "aqt"],
)
pyz = PYZ(a.pure)

if sys.platform == "darwin":
    exe = EXE(pyz, a.scripts, [], exclude_binaries=True, name="AnkiLearn", console=False, icon=str(ROOT / "packaging" / "icon.png"))
    coll = COLLECT(exe, a.binaries, a.datas, name="AnkiLearn")
    app = BUNDLE(
        coll,
        name="AnkiLearn.app",
        icon=str(ROOT / "packaging" / "icon.png"),
        bundle_identifier="app.ankilearn.desktop",
        info_plist={"CFBundleShortVersionString": "1.0.0", "NSHighResolutionCapable": True},
    )
else:
    exe = EXE(
        pyz, a.scripts, a.binaries, a.datas, [],
        name="AnkiLearn",
        console=False,
        icon=str(ROOT / "packaging" / "icon.ico"),
        upx=False,
    )
