"""Assemble the web version of Quizki into site/ (a static website, e.g. for GitHub Pages).

    python web/build_site.py

Uses only the Python standard library. The same static/ frontend as the desktop app is used;
web/sw.js (a service worker) replaces the Python server and keeps everything in the browser.
"""

from __future__ import annotations

import hashlib
import json
import shutil
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
WEB = ROOT / "web"
OUT = ROOT / "site"
sys.path.insert(0, str(ROOT))
from quizki.shared import SHARED, build_index  # noqa: E402  (standard library only)

HEAD_EXTRA = """  <meta name="description" content="Quizki: free flashcards with a Quizlet-style Learn mode, spaced review and streaks. Works with Anki decks.">
  <meta name="theme-color" content="#4255ff">
  <link rel="manifest" href="manifest.webmanifest">
  <link rel="apple-touch-icon" href="icons/apple-touch-icon.png">
  <meta name="apple-mobile-web-app-capable" content="yes">
  <meta name="mobile-web-app-capable" content="yes">
  <meta name="apple-mobile-web-app-title" content="Quizki">
"""

MANIFEST = {
    "name": "Quizki",
    "short_name": "Quizki",
    "description": "Flashcards with a Quizlet-style Learn mode, spaced review and streaks.",
    "start_url": "./",
    "scope": "./",
    "display": "standalone",
    "background_color": "#f6f7fb",
    "theme_color": "#4255ff",
    "icons": [
        {"src": "icons/icon-192.png", "sizes": "192x192", "type": "image/png", "purpose": "any maskable"},
        {"src": "icons/icon-512.png", "sizes": "512x512", "type": "image/png", "purpose": "any maskable"},
    ],
}


def main() -> None:
    if OUT.exists():
        shutil.rmtree(OUT)
    OUT.mkdir()

    shutil.copytree(ROOT / "static", OUT / "static", ignore=shutil.ignore_patterns("index.html"))
    for folder in ("engine", "vendor", "icons"):
        shutil.copytree(WEB / folder, OUT / folder)
    shutil.copy(WEB / "boot.js", OUT / "boot.js")
    (OUT / "manifest.webmanifest").write_text(json.dumps(MANIFEST, indent=2), "utf-8")
    (OUT / ".nojekyll").write_text("", "utf-8")  # serve files as-is on GitHub Pages

    html = (ROOT / "static" / "index.html").read_text("utf-8")
    html = html.replace("</title>\n", "</title>\n" + HEAD_EXTRA, 1)
    html = html.replace('<link rel="icon" href="data:image/svg+xml', '<link rel="icon" href="icons/favicon.png">\n  <link rel="alternate icon" href="data:image/svg+xml', 1)
    # the card-style sheet is served by the service worker, so boot.js loads it once that's running
    html = html.replace('<link rel="stylesheet" href="api/notetype.css" id="ntcss">', '<link rel="stylesheet" id="ntcss">', 1)
    html = html.replace('  <script src="static/fx.js"></script>', '  <script src="boot.js"></script>\n  <script src="static/fx.js"></script>', 1)
    assert "boot.js" in html and "manifest.webmanifest" in html, "index.html layout changed; update build_site.py"
    (OUT / "index.html").write_text(html, "utf-8")

    # every file the app needs offline; the version changes whenever any of them does
    files = sorted(p for p in OUT.rglob("*") if p.is_file() and p.name not in (".nojekyll",) and not p.name.startswith("LICENSE"))
    digest = hashlib.sha256()
    for p in files:
        digest.update(p.relative_to(OUT).as_posix().encode())
        digest.update(p.read_bytes())
    version = digest.hexdigest()[:12]
    shell = ["./"] + [p.relative_to(OUT).as_posix() for p in files if p.name != "index.html"]

    sw = (WEB / "sw.js").read_text("utf-8")
    sw = sw.replace('"__VERSION__"', json.dumps(version)).replace("__SHELL__", json.dumps(shell))
    (OUT / "sw.js").write_text(sw, "utf-8")

    # class decks: copied after the offline file list, so they're downloaded only by people who add them
    index = build_index(SHARED)
    (OUT / "shared").mkdir()
    for d in index["decks"]:
        shutil.copy(SHARED / d["file"], OUT / "shared" / d["file"])
    (OUT / "shared" / "index.json").write_text(json.dumps(index, indent=1), "utf-8")
    print(f"site/ built: {len(files)} files, version {version}, {len(index['decks'])} class deck(s)")


if __name__ == "__main__":
    main()
