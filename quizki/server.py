"""HTTP API + static frontend for Quizki."""

from __future__ import annotations

import os
import sys
import tempfile
import traceback
from pathlib import Path

from flask import Flask, abort, jsonify, request, send_file, send_from_directory

from .cloud import Cloud
from .core import Engine, load_settings, save_settings
from .shared import SHARED, build_index

# In a packaged app (PyInstaller) bundled files live under sys._MEIPASS.
STATIC = Path(getattr(sys, "_MEIPASS", Path(__file__).resolve().parent.parent)) / "static"

app = Flask(__name__, static_folder=None)
app.config["MAX_CONTENT_LENGTH"] = 1024 * 1024 * 1024  # 1 GB uploads (big .apkg decks)
engine = Engine()
cloud = Cloud(engine)


def body() -> dict:
    return request.get_json(silent=True) or {}


@app.errorhandler(Exception)
def on_error(e):
    if hasattr(e, "code") and isinstance(getattr(e, "code"), int):
        return jsonify(error=str(e)), e.code
    traceback.print_exc()
    return jsonify(error=str(e) or e.__class__.__name__), 500


# ---------------------------------------------------------------- frontend

@app.get("/")
def index():
    return send_from_directory(STATIC, "index.html")


@app.get("/shared/index.json")
def shared_index():
    # class decks from this checkout's shared/ folder (the app falls back to the website's when there are none)
    resp = jsonify(build_index())
    resp.headers["Cache-Control"] = "no-store"
    return resp


@app.get("/shared/<path:name>")
def shared_file(name):
    return send_from_directory(SHARED, name)


@app.get("/static/<path:name>")
def static_files(name):
    return send_from_directory(STATIC, name)


@app.get("/media/<path:name>")
def media(name):
    folder = engine.col.media.dir()
    if not (Path(folder) / name).is_file():
        abort(404)
    return send_from_directory(folder, name)


# ---------------------------------------------------------------- decks

@app.get("/api/decks")
def decks():
    return jsonify(decks=engine.deck_list(), stats=engine.stats())


@app.post("/api/decks")
def create_deck():
    b = body()
    did = engine.create_deck(b.get("name", ""))
    for card in b.get("cards", []):
        front, back = card.get("front", "").strip(), card.get("back", "").strip()
        if front or back:
            engine.add_note(did, front, back, bool(b.get("reversed")))
    return jsonify(id=did)


@app.patch("/api/decks/<int:did>")
def rename_deck(did):
    engine.rename_deck(did, body()["name"])
    return jsonify(ok=True)


@app.delete("/api/decks/<int:did>")
def delete_deck(did):
    engine.delete_deck(did)
    return jsonify(ok=True)


@app.get("/api/decks/<int:did>/notes")
def deck_notes(did):
    return jsonify(notes=engine.deck_notes(did, request.args.get("q", "")))


@app.post("/api/decks/<int:did>/notes")
def add_notes(did):
    b = body()
    ids = [
        engine.add_note(did, c.get("front", ""), c.get("back", ""), bool(b.get("reversed")))
        for c in b.get("cards", [])
        if c.get("front", "").strip() or c.get("back", "").strip()
    ]
    return jsonify(ids=ids)


@app.put("/api/notes/<int:nid>")
def update_note(nid):
    b = body()
    engine.update_note(nid, b["fields"], b.get("tags"))
    return jsonify(ok=True)


@app.put("/api/notes/<int:nid>/star")
def star_note(nid):
    engine.set_star(nid, bool(body().get("starred")))
    return jsonify(ok=True)


@app.delete("/api/notes/<int:nid>")
def delete_note(nid):
    engine.delete_notes([nid])
    return jsonify(ok=True)


@app.get("/api/decks/<int:did>/items")
def study_items(did):
    return jsonify(items=engine.study_items(did), learn=engine.learn_state(did))


@app.get("/api/notetype.css")
def notetype_css():
    return app.response_class(engine.notetype_css(), mimetype="text/css", headers={"Cache-Control": "no-store"})


# ---------------------------------------------------------------- learn mode

@app.put("/api/decks/<int:did>/learn")
def save_learn(did):
    b = body()
    engine.save_learn_state(did, b.get("state", {}), int(b.get("answered", 0)))
    return jsonify(ok=True)


@app.post("/api/activity")
def activity():
    with engine.lock:
        engine.log_activity(int(body().get("count", 1)))
    return jsonify(ok=True)


@app.post("/api/rewards")
def add_reward():
    b = body()
    try:
        n = engine.add_reward(str(b.get("kind", "")), str(b.get("type", "")), int(b.get("streak", 0)))
    except ValueError:
        return jsonify(error="That reward isn't valid."), 400
    return jsonify(ok=True, count=n)


@app.put("/api/layout")
def save_layout():
    try:
        n = engine.save_layout(body().get("layout", {}))
    except ValueError:
        return jsonify(error="That layout isn't valid."), 400
    return jsonify(ok=True, count=n)


# ---------------------------------------------------------------- spaced review

@app.get("/api/decks/<int:did>/review")
def next_review(did):
    return jsonify(engine.next_review(did))


@app.post("/api/review/answer")
def answer_review():
    b = body()
    engine.answer_review(int(b["id"]), int(b["rating"]))
    return jsonify(ok=True)


@app.post("/api/undo")
def undo():
    engine.undo()
    return jsonify(ok=True)


# ---------------------------------------------------------------- stats / settings

@app.get("/api/stats")
def stats():
    return jsonify(engine.stats())


@app.get("/api/settings")
def get_settings():
    s = load_settings()
    return jsonify(
        collection=engine.path,
        dailyGoal=s.get("daily_goal", 30),
        syncUser=(s.get("sync") or {}).get("user"),
    )


@app.put("/api/settings")
def put_settings():
    b = body()
    s = load_settings()
    if "dailyGoal" in b:
        s["daily_goal"] = max(1, int(b["dailyGoal"]))
    if b.get("collection"):
        path = os.path.expandvars(os.path.expanduser(b["collection"].strip().strip('"')))
        engine.open(path)
        s["collection_path"] = path
    save_settings(s)
    return jsonify(ok=True)


# ---------------------------------------------------------------- import / export / media

@app.post("/api/import")
def import_apkg():
    f = request.files["file"]
    suffix = Path(f.filename or "deck.apkg").suffix.lower()
    if suffix not in (".apkg", ".colpkg"):
        abort(400, "Please choose an .apkg file exported from Anki.")
    if suffix == ".colpkg":
        abort(400, "Whole-collection backups (.colpkg) can't be merged. In Anki, export decks as .apkg instead.")
    tmp = Path(tempfile.mkdtemp()) / ("import" + suffix)
    f.save(tmp)
    try:
        # a class deck brings only the cards, never the scheduling / history of whoever exported it
        return jsonify(engine.import_apkg(str(tmp), shared=request.form.get("shared") == "1"))
    finally:
        tmp.unlink(missing_ok=True)


@app.get("/api/export")
def export_backup():
    from datetime import date
    tmp = Path(tempfile.mkdtemp()) / f"Quizki backup {date.today().isoformat()}.apkg"
    engine.export_backup(str(tmp))
    return send_file(tmp, as_attachment=True, download_name=tmp.name)


@app.get("/api/progress")
def get_progress():
    return jsonify(engine.progress())


@app.post("/api/progress")
def post_progress():
    try:
        return jsonify(ok=True, learned=engine.merge_progress(request.get_json(silent=True)))
    except ValueError as e:
        abort(400, str(e))


@app.get("/api/decks/<int:did>/export")
def export_apkg(did):
    name = engine.col.decks.name(did).replace("::", " - ")
    safe = "".join(c for c in name if c.isalnum() or c in " -_").strip() or "deck"
    tmp = Path(tempfile.mkdtemp()) / f"{safe}.apkg"
    engine.export_apkg(did, str(tmp), request.args.get("scheduling", "1") == "1")
    return send_file(tmp, as_attachment=True, download_name=tmp.name)


@app.post("/api/media")
def upload_media():
    f = request.files["file"]
    name = engine.save_media(f.filename or "image.png", f.read())
    return jsonify(name=name, url=f"/media/{name}")


# ---------------------------------------------------------------- profile sync (the page talks to the sync server)

@app.get("/api/profile")
def get_profile():
    return jsonify(cloud.status())


@app.post("/api/profile/link")
def link_profile():
    b = body()
    return jsonify(cloud.link(str(b.get("code", "")), str(b.get("name", "")), b.get("replace") is True))


@app.post("/api/profile/unlink")
def unlink_profile():
    return jsonify(cloud.unlink())


@app.post("/api/profile/collect")
def collect_profile():
    return jsonify(cloud.collect(bool(body().get("pull"))))


@app.post("/api/profile/apply")
def apply_profile():
    return jsonify(cloud.apply(body()))


# ---------------------------------------------------------------- AnkiWeb sync

@app.post("/api/sync")
def sync():
    b = body()
    try:
        return jsonify(engine.sync(b.get("username"), b.get("password"), b.get("mode")))
    except Exception as e:
        msg = str(e)
        if "auth" in msg.lower() or "password" in msg.lower() or "403" in msg:
            return jsonify(status="error", message="AnkiWeb didn't accept that login. Check your email and password."), 200
        return jsonify(status="error", message=msg), 200


@app.post("/api/sync/logout")
def sync_logout():
    engine.sync_logout()
    return jsonify(ok=True)
