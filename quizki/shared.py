"""Class decks: .apkg files in the repo's shared/ folder that every Quizki user can add with one tap.

shared/index.json (written by web/build_site.py for the website, served live by the desktop app)
lists them. Each deck's "version" is a hash of the file, so the app knows when you've updated it.
Optional shared/decks.json gives nicer titles / descriptions: {"Final.apkg": {"title": "...", "description": "..."}}
Standard library only: web/build_site.py uses it too.
"""

from __future__ import annotations

import hashlib
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SHARED = ROOT / "shared"


def _title(stem: str) -> str:
    return " ".join(stem.replace("_", " ").split()) or "Deck"


def build_index(folder: Path = SHARED) -> dict:
    meta = {}
    try:
        meta = json.loads((folder / "decks.json").read_text("utf-8"))
    except (OSError, ValueError):
        pass
    decks = []
    for p in sorted(folder.glob("*.apkg"), key=lambda p: p.name.lower()) if folder.is_dir() else []:
        data = p.read_bytes()
        m = meta.get(p.name) if isinstance(meta.get(p.name), dict) else {}
        decks.append({
            "file": p.name,
            "title": str(m.get("title") or _title(p.stem)),
            "description": str(m.get("description") or ""),
            "size": len(data),
            "version": hashlib.sha256(data).hexdigest()[:12],
        })
    return {"decks": decks}
