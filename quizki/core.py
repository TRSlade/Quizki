"""Thin, thread-safe wrapper around Anki's own Collection engine.

Everything here delegates to the official `anki` package (the same Rust
backend the Anki desktop app uses), so scheduling, note types, media,
import/export and AnkiWeb sync behave exactly like Anki.
"""

from __future__ import annotations

import html
import json
import os
import re
import shutil
import sqlite3
import sys
import tempfile
import threading
import time
import zipfile
from datetime import date, datetime, timedelta
from pathlib import Path

from anki.collection import (
    Collection,
    DeckIdLimit,
    ExportAnkiPackageOptions,
    ImportAnkiPackageOptions,
    ImportAnkiPackageRequest,
)
from anki.scheduler.v3 import CardAnswer
from anki.sound import AVTag, SoundOrVideoTag

def _app_dir(name: str = "Quizki") -> Path:
    if sys.platform == "win32":
        return Path(os.environ.get("APPDATA", Path.home())) / name
    if sys.platform == "darwin":
        return Path.home() / "Library" / "Application Support" / name
    return Path(os.environ.get("XDG_DATA_HOME", Path.home() / ".local" / "share")) / name


def _migrate_old_name(new: Path, old: Path) -> None:
    """The app used to be called AnkiLearn: move that data folder over once."""
    if new.exists() or not old.is_dir():
        return
    try:
        old.rename(new)
    except OSError:
        shutil.copytree(old, new)
    settings = new / "settings.json"
    if settings.exists():  # a custom collection path that pointed inside the old folder
        try:
            data = json.loads(settings.read_text(encoding="utf-8"))
            path = data.get("collection_path") or ""
            if path.lower().startswith(str(old).lower()):
                data["collection_path"] = str(new) + path[len(str(old)):]
                settings.write_text(json.dumps(data, indent=2), encoding="utf-8")
        except (OSError, ValueError):
            pass


APP_DIR = _app_dir()
_migrate_old_name(APP_DIR, _app_dir("AnkiLearn"))
SETTINGS_FILE = APP_DIR / "settings.json"


def migrate_store_python_data() -> None:
    """The Microsoft Store build of Python silently redirects %APPDATA% writes into its
    own package folder. If the user ran Quizki from source that way, the packaged
    .exe (which sees the real %APPDATA%) would start empty - so copy that data over once."""
    if sys.platform != "win32" or (APP_DIR / "collection.anki2").exists():
        return
    local = Path(os.environ.get("LOCALAPPDATA", ""))
    olds = [o for n in ("Quizki", "AnkiLearn") for o in sorted(local.glob(f"Packages/PythonSoftwareFoundation.Python.*/LocalCache/Roaming/{n}"))]
    for old in olds:
        if (old / "collection.anki2").exists():
            shutil.copytree(old, APP_DIR, dirs_exist_ok=True)
            return
DEFAULT_COL = APP_DIR / "collection.anki2"

LEARN_KEY = "ankilearn_learn"  # stored inside the collection config, so it syncs (old name kept so existing progress carries over)
ACTIVITY_KEY = "ankilearn_activity"
REWARDS_KEY = "quizki_rewards"  # forest trees/animals earned with answer streaks
REWARD_KINDS = {"tree", "animal", "gust", "xp"}  # gust = 10 right in a row (blows a storm cloud away); xp type = amount
REWARDS_CAP = 5000
STAR_TAG = "marked"  # starred cards: Anki's own "Mark Note" tag
LAYOUT_KEY = "quizki_layout"  # where the user dragged landscape items: {"<landscape>:<item>": [x, y]}
LAYOUT_CAP = 6000
LAYOUT_ITEM = re.compile(r"\d{1,4}:[A-Za-z0-9_-]{1,48}")
# Quizki's own progress (Learn, study days, landscapes) rides along inside backups in this file, because an
# .apkg's collection config doesn't survive Anki's exporter. Older web backups kept it in collection.anki2's conf.
EXTRAS_FILE = "quizki.json"
DAY_KEY = re.compile(r"\d{4}-\d\d-\d\d")


def trim_rewards(items: list) -> list:
    """Keep the rewards log under REWARDS_CAP: forget the oldest gusts first, then fold old sunshine together."""
    while len(items) > REWARDS_CAP:
        i = next((k for k, r in enumerate(items) if r.get("kind") == "gust"), None)
        xs = [k for k, r in enumerate(items) if r.get("kind") == "xp"][:2]
        if i is None and len(xs) == 2:
            a, b = items[xs[0]], items.pop(xs[1])
            a["type"] = str(int(a.get("type") or 0) + int(b.get("type") or 0))
        else:
            items.pop(i or 0)
    return items


def read_extras(path: str) -> dict:
    """Quizki progress stored in a backup, or {} for a plain Anki deck."""
    try:
        with zipfile.ZipFile(path) as z:
            names = set(z.namelist())
            if EXTRAS_FILE in names:
                data = json.loads(z.read(EXTRAS_FILE).decode("utf-8"))
                return data if isinstance(data, dict) else {}
            if "collection.anki2" not in names:
                return {}
            tmp = Path(tempfile.mkdtemp()) / "c.anki2"
            tmp.write_bytes(z.read("collection.anki2"))
        try:
            db = sqlite3.connect(tmp)
            try:
                conf = json.loads(db.execute("select conf from col").fetchone()[0] or "{}")
            finally:
                db.close()
        finally:
            shutil.rmtree(tmp.parent, ignore_errors=True)
        return {"learn": conf.get(LEARN_KEY), "activity": conf.get(ACTIVITY_KEY), "rewards": conf.get(REWARDS_KEY),
                "layout": conf.get(LAYOUT_KEY)}
    except (zipfile.BadZipFile, sqlite3.Error, ValueError, TypeError, KeyError, OSError):
        return {}


def clean_layout(layout) -> dict:
    """Keep only well-formed entries, with positions clamped to the 800x260 landscape."""
    if not isinstance(layout, dict):
        raise ValueError("bad layout")
    out = {}
    for k, v in layout.items():
        if (isinstance(k, str) and LAYOUT_ITEM.fullmatch(k) and isinstance(v, (list, tuple)) and len(v) == 2
                and all(isinstance(n, (int, float)) and not isinstance(n, bool) for n in v)):
            out[k] = [round(min(800, max(0, float(v[0]))), 1), round(min(260, max(0, float(v[1]))), 1)]
    if len(out) > LAYOUT_CAP:
        raise ValueError("layout too big")
    return out

RATINGS = {
    1: CardAnswer.AGAIN,
    2: CardAnswer.HARD,
    3: CardAnswer.GOOD,
    4: CardAnswer.EASY,
}


def load_settings() -> dict:
    try:
        return json.loads(SETTINGS_FILE.read_text("utf-8"))
    except Exception:
        return {}


def save_settings(data: dict) -> None:
    APP_DIR.mkdir(parents=True, exist_ok=True)
    SETTINGS_FILE.write_text(json.dumps(data, indent=2), "utf-8")


# ---------------------------------------------------------------- rendering

_SRC_RE = re.compile(r'(src|href)=(["\'])(?!https?:|data:|/|#)([^"\']+)\2', re.I)
_PLAY_RE = re.compile(r"\[anki:play:([qa]):(\d+)\]")
_TAG_RE = re.compile(r"<[^>]+>")
_CLOZE_RE = re.compile(r'<span class="cloze"[^>]*>(.*?)</span>', re.I | re.S)
_ANSWER_EL_RE = re.compile(r'<(\w+)[^>]*\bid="?answer"?[^>]*>(.*?)</\1>', re.I | re.S)


def _media_url(name: str) -> str:
    from urllib.parse import quote

    return "/media/" + quote(name)


def _fix_html(text: str, tags: list[AVTag]) -> str:
    def play(m: re.Match) -> str:
        idx = int(m.group(2))
        if idx < len(tags) and isinstance(tags[idx], SoundOrVideoTag):
            return f'<audio controls preload="none" src="{_media_url(tags[idx].filename)}"></audio>'
        return ""

    text = _PLAY_RE.sub(play, text)
    text = _SRC_RE.sub(lambda m: f'{m.group(1)}="{_media_url(html.unescape(m.group(3)))}"', text)
    # Anki templates sometimes ship their own <style>; drop it so our theme wins.
    text = re.sub(r"<style.*?</style>", "", text, flags=re.S | re.I)
    return text.strip()


def plain(text: str) -> str:
    text = re.sub(r"<(br|div|p|li)[^>]*>", " ", text, flags=re.I)
    text = re.sub(r"<(audio|script).*?</\1>", "", text, flags=re.I | re.S)
    text = _TAG_RE.sub("", text)
    return re.sub(r"\s+", " ", html.unescape(text)).strip()


def render_card(card) -> dict:
    """Return question/answer HTML plus a 'back only' version for quiz modes."""
    q_raw = card.question()
    a_raw = card.answer()
    q = _fix_html(q_raw, card.question_av_tags())
    a = _fix_html(a_raw, card.answer_av_tags())

    back = a
    if '<hr id=answer>' in a or '<hr id="answer">' in a:
        back = re.split(r'<hr id="?answer"?>', a, maxsplit=1)[1].strip()
    else:
        clozes = _CLOZE_RE.findall(a_raw)
        marked = _ANSWER_EL_RE.search(a)
        if clozes and card.note_type()["type"] == 1:
            back = ", ".join(_fix_html(c, []) for c in clozes)
        elif marked and plain(marked.group(2)):
            # custom templates often wrap the actual answer in <div id="answer">
            back = marked.group(2).strip()
        elif a.startswith(q):
            back = a[len(q):].strip()
    return {"question": q, "answer": a, "back": back or a, "mid": int(card.note_type()["id"])}


# ---------------------------------------------------------------- note type CSS

_DROP_ON_CARD = re.compile(
    r"^\s*(background(-color|-image)?|color|font(-family|-size)?|line-height|margin|padding|min-height|height|width|max-width)\s*:",
    re.I,
)
_CSS_URL_RE = re.compile(r"""url\((["']?)(?!https?:|data:|/)([^"')]+)\)""")
_NIGHT = re.compile(r"\.(nightMode|night_mode)(?![\w-])")


def _scope_selector(sel: str, scope: str) -> tuple[str, bool]:
    """Scope one selector to `.nt-<id>`. Returns (selector, targets_wrapper_itself)."""
    sel = sel.strip()
    s = re.sub(r"^(html|body|:root)(?![\w-])", ".card", sel)
    if re.search(r"\.card(?![\w-])", s):
        s = re.sub(r"\.card(?![\w-])", scope, s)
    elif _NIGHT.match(s):
        # `.nightMode .x` - night mode classes live on the wrapper
        first, _, rest = s.partition(" ")
        s = f"{scope}{first} {rest}".strip()
    else:
        s = f"{scope} {s}"
    # night mode classes before the wrapper (e.g. `.nightMode .nt-1`) collapse onto it
    s = re.sub(r"((?:\.(?:nightMode|night_mode))+)\s+" + re.escape(scope), lambda m: scope + m.group(1), s)
    is_wrapper = bool(s) and not re.search(r"[\s>+~]", s) and re.search(re.escape(scope) + r"(?![\w-])", s) is not None
    return s, is_wrapper


def scope_css(css: str, scope: str) -> str:
    css = re.sub(r"/\*.*?\*/", "", css, flags=re.S)
    out, i, n = [], 0, len(css)
    while i < n:
        brace = css.find("{", i)
        if brace < 0:
            break
        prelude = css[i:brace].strip()
        # find the matching close brace
        depth, j = 1, brace + 1
        while j < n and depth:
            depth += {"{": 1, "}": -1}.get(css[j], 0)
            j += 1
        body = css[brace + 1 : j - 1]
        i = j
        if prelude.startswith("@"):
            if re.match(r"@(media|supports|container|layer)\b", prelude):
                out.append(f"{prelude}{{{scope_css(body, scope)}}}")
            elif not prelude.startswith("@import"):
                out.append(f"{prelude}{{{body}}}")  # @font-face, @keyframes...
            continue
        for sel in _split_top(prelude):
            scoped, is_wrapper = _scope_selector(sel, scope)
            decls = body
            if is_wrapper:
                # keep the app's theme on the card box itself; keep layout rules like text-align
                decls = ";".join(d for d in body.split(";") if d.strip() and not _DROP_ON_CARD.match(d))
            if decls.strip():
                out.append(f"{scoped}{{{decls}}}")
    return "\n".join(out)


def _split_top(prelude: str) -> list[str]:
    parts, depth, cur = [], 0, ""
    for ch in prelude:
        depth += {"(": 1, ")": -1}.get(ch, 0)
        if ch == "," and depth == 0:
            parts.append(cur)
            cur = ""
        else:
            cur += ch
    parts.append(cur)
    return [p for p in parts if p.strip()]


# ---------------------------------------------------------------- engine


class Engine:
    def __init__(self) -> None:
        self.lock = threading.RLock()
        self.col: Collection | None = None
        self.review_cache: dict[int, tuple] = {}  # card id -> (card, states)
        if getattr(sys, "frozen", False) and not os.environ.get("QUIZKI_COLLECTION"):
            try:
                migrate_store_python_data()
            except Exception:
                pass
        self.open(os.environ.get("QUIZKI_COLLECTION") or load_settings().get("collection_path") or str(DEFAULT_COL))

    # -- lifecycle
    def open(self, path: str) -> None:
        with self.lock:
            if self.col:
                self.col.close()
                self.col = None
            Path(path).parent.mkdir(parents=True, exist_ok=True)
            self.col = Collection(path)
            self.review_cache.clear()
            if not self.col.decks.all_names_and_ids(skip_empty_default=True) and self.col.card_count() == 0:
                self._seed_example()

    @property
    def path(self) -> str:
        return self.col.path

    def close(self) -> None:
        with self.lock:
            if self.col:
                self.col.close()
                self.col = None

    def _seed_example(self) -> None:
        did = self.create_deck("Welcome to Quizki")
        pairs = [
            ("Spaced repetition", "Reviewing material at growing intervals right before you'd forget it"),
            ("Active recall", "Pulling an answer from memory instead of re-reading it"),
            ("Learn mode", "Quizlet-style rounds: multiple choice first, then typing the answer"),
            ("Streak", "How many answers in a row you've gotten right"),
            ("AnkiWeb", "Anki's free sync service - log in under Settings to sync your decks"),
            ("Ease", "How quickly a card's review interval grows when you remember it"),
        ]
        for t, d in pairs:
            self.add_note(did, t, d)

    # -- helpers
    def basic_notetype(self, reversed_: bool = False):
        col = self.col
        names = ["Basic (and reversed card)"] if reversed_ else ["Basic"]
        for n in names:
            m = col.models.by_name(n)
            if m:
                return m
        # Fall back to any standard (non-cloze) note type with 2+ fields.
        for m in col.models.all():
            if m["type"] == 0 and len(m["flds"]) >= 2 and (len(m["tmpls"]) > 1) == reversed_:
                return m
        return col.models.current()

    def today(self) -> date:
        """Anki's notion of 'today' (respects the 4am rollover)."""
        return date.fromtimestamp(self.col.sched.day_cutoff - 86400)

    def log_activity(self, n: int = 1) -> None:
        act = self.col.get_config(ACTIVITY_KEY, {}) or {}
        key = self.today().isoformat()
        act[key] = act.get(key, 0) + n
        self.col.set_config(ACTIVITY_KEY, act)

    def add_reward(self, kind: str, typ: str, streak: int) -> int:
        """Remember a bonus tree / animal earned with an answer streak. Returns how many are owned."""
        if kind not in REWARD_KINDS or not typ or len(typ) > 16:
            raise ValueError("bad reward")
        with self.lock:
            items = list(self.col.get_config(REWARDS_KEY, []) or [])
            items.append({"kind": kind, "type": typ, "streak": max(0, int(streak)),
                          "date": self.today().isoformat(), "id": f"{int(time.time() * 1000)}-{len(items)}-{os.urandom(3).hex()}"})
            self.col.set_config(REWARDS_KEY, trim_rewards(items))
            return len(items)

    def save_layout(self, layout) -> int:
        """Replace the saved landscape layout (items the user moved). Returns how many are placed."""
        clean = clean_layout(layout)
        with self.lock:
            self.col.set_config(LAYOUT_KEY, clean)
        return len(clean)

    # -- decks
    def deck_list(self) -> list[dict]:
        with self.lock:
            col = self.col
            tree = col.sched.deck_due_tree()
            out = []

            def walk(node, depth):
                for child in node.children:
                    total = len(col.decks.cids(child.deck_id, children=True))
                    learn = (col.get_config(LEARN_KEY, {}) or {}).get(str(child.deck_id), {})
                    mastered = sum(1 for v in learn.get("levels", {}).values() if v >= 2)
                    out.append({
                        "id": child.deck_id,
                        "name": col.decks.name(child.deck_id),
                        "short": child.name,
                        "depth": depth,
                        "new": child.new_count,
                        "learn": child.learn_count,
                        "review": child.review_count,
                        "total": total,
                        "mastered": mastered,
                        "filtered": child.filtered,
                    })
                    walk(child, depth + 1)

            walk(tree, 0)
            # Hide an empty "Default" deck like Anki does.
            return [d for d in out if not (d["id"] == 1 and d["total"] == 0 and len(out) > 1)]

    def create_deck(self, name: str) -> int:
        with self.lock:
            return int(self.col.decks.id(name.strip() or "Untitled"))

    def rename_deck(self, did: int, name: str) -> None:
        with self.lock:
            self.col.decks.rename(did, name)

    def delete_deck(self, did: int) -> None:
        with self.lock:
            self.col.decks.remove([did])

    # -- notes / cards
    def add_note(self, did: int, front: str, back: str, reversed_: bool = False, tags: str = "") -> int:
        with self.lock:
            col = self.col
            m = self.basic_notetype(reversed_)
            note = col.new_note(m)
            note.fields[0] = front
            note.fields[1] = back
            if tags:
                note.tags = tags.split()
            col.add_note(note, did)
            return int(note.id)

    def deck_notes(self, did: int, search: str = "") -> list[dict]:
        with self.lock:
            col = self.col
            name = col.decks.name(did).replace('"', '\\"')
            q = f'"deck:{name}"'
            if search:
                q += " " + search
            nids = col.find_notes(q, order="n.id")
            out = []
            for nid in nids[:3000]:
                n = col.get_note(nid)
                m = n.note_type()
                out.append({
                    "id": int(nid),
                    "type": m["name"],
                    "fieldNames": [f["name"] for f in m["flds"]],
                    "fields": list(n.fields),
                    "tags": " ".join(n.tags),
                    "cloze": m["type"] == 1,
                    "mid": int(m["id"]),
                })
            return out

    def update_note(self, nid: int, fields: list[str], tags: str | None = None) -> None:
        with self.lock:
            n = self.col.get_note(nid)
            for i, v in enumerate(fields[: len(n.fields)]):
                n.fields[i] = v
            if tags is not None:
                n.tags = tags.split()
            self.col.update_note(n)

    def set_star(self, nid: int, starred: bool) -> None:
        """Star a note for "study starred only". Uses Anki's own "marked" tag, so it syncs and shows up in Anki."""
        with self.lock:
            n = self.col.get_note(nid)
            tags = [t for t in n.tags if t.lower() != STAR_TAG]
            n.tags = tags + [STAR_TAG] if starred else tags
            self.col.update_note(n)

    def delete_notes(self, nids: list[int]) -> None:
        with self.lock:
            self.col.remove_notes(nids)

    def study_items(self, did: int) -> list[dict]:
        """All cards of a deck rendered for Flashcards / Learn / Match."""
        with self.lock:
            col = self.col
            cids = col.decks.cids(did, children=True)
            items = []
            for cid in cids[:2500]:
                card = col.get_card(cid)
                note = card.note()
                r = render_card(card)
                items.append({
                    "id": int(cid),
                    "front": r["question"],
                    "back": r["back"],
                    "frontText": plain(r["question"]),
                    "backText": plain(r["back"]),
                    "mid": r["mid"],
                    # tags / subdeck: for "select all the ..." group questions in Learn
                    "tags": list(note.tags),
                    "deck": col.decks.name(card.did),
                    "nid": int(card.nid),
                    "starred": any(t.lower() == STAR_TAG for t in note.tags),
                })
            return items

    def notetype_css(self) -> str:
        """Every note type's CSS, scoped to `.nt-<id>` so it styles only its own cards."""
        with self.lock:
            out = []
            for m in self.col.models.all():
                css = _CSS_URL_RE.sub(lambda mm: f'url("{_media_url(mm.group(2))}")', m.get("css", ""))
                out.append(f"/* {m['name']} */\n" + scope_css(css, f".nt-{m['id']}"))
            return "\n".join(out)

    # -- Learn progress (saved in the collection config so it syncs)
    def learn_state(self, did: int) -> dict:
        with self.lock:
            return (self.col.get_config(LEARN_KEY, {}) or {}).get(str(did), {})

    def save_learn_state(self, did: int, state: dict, answered: int = 0) -> None:
        with self.lock:
            allst = self.col.get_config(LEARN_KEY, {}) or {}
            allst[str(did)] = state
            self.col.set_config(LEARN_KEY, allst)
            if answered:
                self.log_activity(answered)

    # -- Spaced repetition (Anki scheduler v3)
    def next_review(self, did: int) -> dict:
        with self.lock:
            col = self.col
            col.decks.select(did)
            queued = col.sched.get_queued_cards(fetch_limit=1)
            if not queued.cards:
                info = col.sched.congratulations_info()
                return {"done": True, "learnRemaining": info.learn_remaining,
                        "secsUntilNext": info.secs_until_next_learn}
            qc = queued.cards[0]
            card = col.get_card(qc.card.id)
            card.start_timer()
            self.review_cache = {card.id: (card, qc.states)}
            # strip the bidi isolation marks Anki wraps numbers in
            labels = [re.sub("[\u2068\u2069]", "", l) for l in col.sched.describe_next_states(qc.states)]
            r = render_card(card)
            undo = col.undo_status()
            return {
                "done": False,
                "id": int(card.id),
                "question": r["question"],
                "answer": r["answer"],
                "mid": r["mid"],
                "counts": {"new": queued.new_count, "learn": queued.learning_count, "review": queued.review_count},
                "queue": int(qc.queue),
                "labels": labels,
                "canUndo": bool(undo.undo),
            }

    def answer_review(self, cid: int, rating: int) -> None:
        with self.lock:
            card, states = self.review_cache.pop(cid)
            ans = self.col.sched.build_answer(card=card, states=states, rating=RATINGS[rating])
            self.col.sched.answer_card(ans)

    def undo(self) -> str:
        with self.lock:
            self.col.undo()
            self.review_cache.clear()
            return "ok"

    # -- stats
    def stats(self) -> dict:
        with self.lock:
            col = self.col
            cutoff = col.sched.day_cutoff
            today = self.today()
            rows = col.db.all(
                "select cast((? - id/1000) / 86400 as int), count() from revlog "
                "where id > ? group by 1",
                cutoff, (cutoff - 400 * 86400) * 1000,
            )
            days: dict[str, int] = {}
            for ago, cnt in rows:
                k = (today - timedelta(days=int(ago))).isoformat()
                days[k] = days.get(k, 0) + cnt
            for k, v in (col.get_config(ACTIVITY_KEY, {}) or {}).items():
                days[k] = days.get(k, 0) + v

            streak = 0
            d = today
            if not days.get(d.isoformat()):
                d -= timedelta(days=1)  # today's not over yet; don't break the streak
            while days.get(d.isoformat()):
                streak += 1
                d -= timedelta(days=1)

            best, run = 0, 0
            if days:
                start = min(date.fromisoformat(k) for k in days)
                cur = start
                while cur <= today:
                    run = run + 1 if days.get(cur.isoformat()) else 0
                    best = max(best, run)
                    cur += timedelta(days=1)

            return {
                "days": days,
                "streak": streak,
                "bestStreak": best,
                "today": days.get(today.isoformat(), 0),
                "todayDate": today.isoformat(),  # Anki's day (4am rollover), for the streak forest
                "dailyGoal": load_settings().get("daily_goal", 30),
                "totalCards": col.card_count(),
                "totalNotes": col.note_count(),
                "rewards": col.get_config(REWARDS_KEY, []) or [],
                "layout": col.get_config(LAYOUT_KEY, {}) or {},
            }

    # -- import / export
    def import_apkg(self, path: str, shared: bool = False) -> dict:
        """Merge an .apkg. `shared`: a class deck, so take the cards but none of the exporter's scheduling."""
        with self.lock:
            req = ImportAnkiPackageRequest(
                package_path=path,
                options=ImportAnkiPackageOptions(with_scheduling=not shared, with_deck_configs=not shared, merge_notetypes=True),
            )
            out = self.col.import_anki_package(req)
            if not shared:
                self.merge_extras(read_extras(path))
            log = out.log
            nids = [n.id.nid for n in list(log.new) + list(log.updated) + list(log.duplicate)]
            decks: set[str] = set()
            for i in range(0, len(nids), 500):
                chunk = nids[i:i + 500]
                for did in self.col.db.list(f"select distinct did from cards where nid in ({','.join('?' * len(chunk))})", *chunk):
                    decks.add(self.col.decks.name(did))
            return {"new": len(log.new), "updated": len(log.updated), "duplicate": len(log.duplicate), "decks": sorted(decks)}

    def merge_progress(self, ex: dict) -> int:
        """Progress sent on its own by another device (the quick first step of a transfer)."""
        if not isinstance(ex, dict):
            raise ValueError("That isn't Quizki progress.")
        with self.lock:
            return self.merge_extras(ex)

    def progress(self) -> dict:
        with self.lock:
            return self.extras()

    def merge_extras(self, ex: dict) -> int:
        """Fold Quizki progress from a backup into this collection; nothing here is ever lost.
        Returns how many decks' Learn progress it took; decks or cards not here yet are skipped."""
        col = self.col
        learned = 0
        act = ex.get("activity")
        if isinstance(act, dict):
            mine = col.get_config(ACTIVITY_KEY, {}) or {}
            for k, v in act.items():
                if isinstance(k, str) and DAY_KEY.fullmatch(k) and isinstance(v, (int, float)):
                    mine[k] = max(int(mine.get(k, 0) or 0), int(v))
            col.set_config(ACTIVITY_KEY, mine)
        rewards = ex.get("rewards")
        if isinstance(rewards, list) and rewards:
            items = list(col.get_config(REWARDS_KEY, []) or [])
            have = {r.get("id") for r in items}
            for r in rewards:
                if (isinstance(r, dict) and r.get("kind") in REWARD_KINDS and isinstance(r.get("type"), str)
                        and len(r["type"]) <= 16 and r.get("id") not in have):
                    have.add(r.get("id"))
                    items.append({"kind": r["kind"], "type": r["type"], "streak": int(r.get("streak") or 0),
                                  "date": str(r.get("date") or "")[:10], "id": str(r.get("id") or time.time())})
            items.sort(key=lambda r: r.get("date") or "")
            col.set_config(REWARDS_KEY, trim_rewards(items))
        layout = ex.get("layout")
        if isinstance(layout, dict) and layout:
            try:  # spots already set on this device win
                col.set_config(LAYOUT_KEY, clean_layout({**layout, **(col.get_config(LAYOUT_KEY, {}) or {})}))
            except ValueError:
                pass
        learn = ex.get("learn")
        if isinstance(learn, dict) and learn:
            names, keys = ex.get("deckNames") or {}, ex.get("cardKeys") or {}
            mine = col.get_config(LEARN_KEY, {}) or {}
            for k, st in learn.items():
                if not isinstance(st, dict):
                    continue
                # decks and cards may have new ids here: find them by deck name / note guid + card number
                did = col.decks.id_for_name(names[k]) if isinstance(names.get(k), str) else None
                if did is None and not isinstance(names.get(k), str) and str(k).isdigit() and col.decks.get(int(k), default=False):
                    did = int(k)
                if did is None:
                    continue
                levels = {}
                for cid, lv in (st.get("levels") or {}).items():
                    key = keys.get(cid)
                    local = (col.db.scalar("select c.id from cards c join notes n on n.id = c.nid where n.guid = ? and c.ord = ?", key[0], key[1])
                             if isinstance(key, list) and len(key) == 2 else
                             col.db.scalar("select id from cards where id = ?", int(cid)) if str(cid).isdigit() else None)
                    if local:
                        levels[str(local)] = lv
                if len(levels) > len((mine.get(str(did)) or {}).get("levels") or {}):
                    mine[str(did)] = {**st, "levels": levels}
                    learned += 1
            col.set_config(LEARN_KEY, mine)
        return learned

    def extras(self) -> dict:
        """Everything Quizki-specific, for a full backup (see EXTRAS_FILE)."""
        col = self.col
        learn = col.get_config(LEARN_KEY, {}) or {}
        names, keys = {}, {}
        for did, st in learn.items():
            d = col.decks.get(int(did), default=False) if str(did).isdigit() else None
            if d:
                names[did] = d["name"]
            cids = [int(c) for c in ((st or {}).get("levels") or {}) if str(c).isdigit()]
            for i in range(0, len(cids), 500):
                chunk = cids[i:i + 500]
                for cid, guid, ord_ in col.db.all(f"select c.id, n.guid, c.ord from cards c join notes n on n.id = c.nid where c.id in ({','.join('?' * len(chunk))})", *chunk):
                    keys[str(cid)] = [guid, ord_]
        return {"v": 1, "learn": learn, "deckNames": names, "cardKeys": keys,
                "activity": col.get_config(ACTIVITY_KEY, {}) or {}, "rewards": col.get_config(REWARDS_KEY, []) or [],
                "layout": col.get_config(LAYOUT_KEY, {}) or {}}

    def export_backup(self, path: str) -> None:
        """Every deck with its media and scheduling, plus Quizki's own progress: a full move to another device."""
        with self.lock:
            self.col.export_anki_package(
                out_path=path,
                options=ExportAnkiPackageOptions(with_scheduling=True, with_deck_configs=True, with_media=True),
                limit=None,
            )
            extras = self.extras()
        with zipfile.ZipFile(path, "a", zipfile.ZIP_DEFLATED) as z:
            z.writestr(EXTRAS_FILE, json.dumps(extras))

    def export_apkg(self, did: int, path: str, scheduling: bool = True) -> None:
        with self.lock:
            self.col.export_anki_package(
                out_path=path,
                options=ExportAnkiPackageOptions(with_scheduling=scheduling, with_deck_configs=scheduling, with_media=True),
                limit=DeckIdLimit(did),
            )

    def save_media(self, filename: str, data: bytes) -> str:
        with self.lock:
            return self.col.media.write_data(filename, data)

    # -- AnkiWeb sync
    def sync(self, username: str | None = None, password: str | None = None, mode: str | None = None) -> dict:
        from anki.sync import SyncAuth

        settings = load_settings()
        with self.lock:
            col = self.col
            if username and password:
                auth = col.sync_login(username, password, None)
                settings["sync"] = {"hkey": auth.hkey, "endpoint": auth.endpoint or "", "user": username}
                save_settings(settings)
            s = settings.get("sync")
            if not s:
                return {"status": "login_required"}
            auth = SyncAuth(hkey=s["hkey"], endpoint=s.get("endpoint") or None)

            if mode in ("upload", "download"):
                col.close_for_full_sync()
                try:
                    col.full_upload_or_download(auth=auth, server_usn=None, upload=mode == "upload")
                finally:
                    col.reopen(after_full_sync=True)
                self._media_sync(auth)
                return {"status": "ok", "message": "Full sync complete."}

            out = col.sync_collection(auth, sync_media=False)
            if out.new_endpoint:
                s["endpoint"] = out.new_endpoint
                save_settings(settings)
                auth = SyncAuth(hkey=s["hkey"], endpoint=out.new_endpoint)
            req = out.required
            R = type(out)
            if req in (R.NO_CHANGES, R.NORMAL_SYNC):
                self._media_sync(auth)
                return {"status": "ok", "message": out.server_message or "Synced with AnkiWeb."}
            if req == R.FULL_DOWNLOAD:
                return self.sync(mode="download")
            if req == R.FULL_UPLOAD:
                return self.sync(mode="upload")
            # FULL_SYNC: let the user choose. An empty local collection should just download.
            return {"status": "full_sync_choice", "message": out.server_message}

    def _media_sync(self, auth) -> None:
        try:
            self.col.sync_media(auth)  # runs in the background inside the backend
        except Exception:
            pass

    def sync_logout(self) -> None:
        s = load_settings()
        s.pop("sync", None)
        save_settings(s)
