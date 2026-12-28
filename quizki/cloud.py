"""Profile sync, this device's half: works out what changed here since the last sync, and folds in what changed
on other devices. The page (static/profile.js) carries the changes to and from the sync server.

web/engine/cloud.js is the same thing for the web version, and describes the records. Keep the two in step.
"""

from __future__ import annotations

import json
import os
import secrets
import time
from datetime import date
from pathlib import Path

from . import core

SEP = "\x1f"
BUNDLE, PUSH_COUNT, PUSH_BYTES = 100, 400, 400_000
DAY_MS = 86_400_000
EPOCH = date(1970, 1, 1)


def _secs(due: int) -> bool:
    return due > 1_000_000_000


class Cloud:
    def __init__(self, engine: "core.Engine") -> None:
        self.engine = engine
        self._st: dict | None = None
        self._path: Path | None = None

    # -- state. Kept beside the collection it describes, never inside it: AnkiWeb would copy it to other devices
    def _get(self) -> dict | None:
        path = Path(self.engine.col.path).with_suffix(".profile.json")
        if path != self._path:
            try:
                self._st = json.loads(path.read_text(encoding="utf-8"))
            except (OSError, ValueError):
                self._st = None
            self._path = path
        return self._st

    def _save(self, st: dict | None) -> None:
        self._get()
        self._st = st
        if st is None:
            self._path.unlink(missing_ok=True)
            return
        tmp = self._path.with_suffix(".tmp")
        tmp.write_text(json.dumps(st, separators=(",", ":")), encoding="utf-8")
        os.replace(tmp, self._path)

    def _forget_unsaved(self) -> None:
        self._path = self._st = None  # read it from disk again next time

    def link(self, code: str, name: str, replace: bool = False) -> dict:
        with self.engine.lock:
            self._save({"code": code, "name": name, "dev": secrets.token_hex(8), "cursor": 0, "fresh": True, "replace": replace, "last": 0,
                        "known": {}, "dirty": {}, "out": {}, "wait": {}, "revs": [], "waitRevs": []})
            return self.status()

    def unlink(self) -> dict:
        with self.engine.lock:
            self._save(None)
            return {"linked": False}

    def status(self) -> dict:
        with self.engine.lock:
            st = self._get()
            return {"linked": True, "code": st["code"], "name": st["name"], "last": st["last"]} if st else {"linked": False}

    # -- reading the collection
    def _conf(self, key: str, default):
        return self.engine.col.get_config(key, default) or default

    def _finder(self):
        col = self.engine.col
        cards = {(g, o): (cid, odid) for cid, g, o, odid in
                 col.db.all("select c.id, n.guid, c.ord, c.odid from cards c join notes n on n.id = c.nid")}
        decks = {d.name: d.id for d in col.decks.all_names_and_ids()}

        def card(guid, ord_):
            hit = cards.get((guid, int(ord_)))
            return hit[0] if hit else None

        def target(k: str):
            """What a key is about here: (deck id, card id), or None if this device doesn't have it."""
            p = k.split(SEP)
            if p[0] == "L":
                did, cid = decks.get(p[1]), card(p[2], p[3])
                return (did, cid) if did and cid else None
            if p[0] == "O":
                return (decks[p[1]], None) if p[1] in decks else None
            if p[0] == "C":
                hit = cards.get((p[1], int(p[2])))
                return (None, hit[0]) if hit and not hit[1] else None  # leave cards in filtered decks alone
            return (None, None)

        return card, target

    def _base(self) -> int:
        """Due days count from the collection's own first day; between devices they count from 1970."""
        return (self.engine.today() - EPOCH).days - self.engine.col.sched.today

    def _elsewhere(self, st: dict) -> dict:
        out: dict[str, int] = {}
        for k, (v, _) in st["known"].items():
            if k[0] == "A":
                _, day, dev = k.split(SEP)
                if dev != st["dev"]:
                    out[day] = out.get(day, 0) + int(v or 0)
        return out

    def _snapshot(self, st: dict) -> dict:
        """Everything here that syncs, except reviews: {key: value}"""
        col, cur, base = self.engine.col, {}, self._base()
        learn = self._conf(core.LEARN_KEY, {})
        names = {str(d.id): d.name for d in col.decks.all_names_and_ids()}
        keys = {str(cid): (g, o) for cid, g, o in col.db.all("select c.id, n.guid, c.ord from cards c join notes n on n.id = c.nid")} if learn else {}
        for did, s in learn.items():
            name = names.get(did)
            if not name or not s:
                continue
            for cid, lv in (s.get("levels") or {}).items():
                if cid in keys:
                    cur[SEP.join(("L", name, keys[cid][0], str(keys[cid][1])))] = lv
            if s.get("opts") or s.get("rounds"):
                cur[SEP.join(("O", name))] = {"opts": s.get("opts") or {}, "rounds": s.get("rounds") or 0}
        for guid, ord_, typ, queue, due, ivl, factor, reps, lapses, left in col.db.all(
                "select n.guid, c.ord, c.type, c.queue, c.due, c.ivl, c.factor, c.reps, c.lapses, c.left "
                "from cards c join notes n on n.id = c.nid where c.type != 0 and c.odid = 0"):
            if queue < -1:  # unbury
                queue = 2 if typ == 2 else 1 if _secs(due) else 3
            cur[SEP.join(("C", guid, str(ord_)))] = [typ, queue, due if _secs(due) else due + base, ivl, factor, reps, lapses, left % 1000]
        away = self._elsewhere(st)
        for day, n in self._conf(core.ACTIVITY_KEY, {}).items():
            mine = int(n) - away.get(day, 0)
            if mine > 0:
                cur[SEP.join(("A", day, st["dev"]))] = mine
        for r in self._conf(core.REWARDS_KEY, []):
            cur[SEP.join(("R", str(r.get("id"))))] = {"kind": r.get("kind"), "type": r.get("type"), "streak": r.get("streak") or 0, "date": r.get("date") or ""}
        for item, pos in self._conf(core.LAYOUT_KEY, {}).items():
            cur[SEP.join(("Y", item))] = pos
        return cur

    def _last_reviews(self) -> dict:
        return dict(self.engine.col.db.all("select cid, max(id) from revlog group by cid"))

    # -- folding in other devices' changes
    def _merge(self, st: dict, records: list) -> int:
        """Returns how many records changed something here."""
        if not records:
            return 0
        col, now, base = self.engine.col, int(time.time() * 1000), self._base()
        card, target = self._finder()
        cur, away = self._snapshot(st), self._elsewhere(st)
        known, wait, dirty = st["known"], st["wait"], st["dirty"]
        learn, layout = self._conf(core.LEARN_KEY, {}), self._conf(core.LAYOUT_KEY, {})  # fresh copies
        rewards = list(self._conf(core.REWARDS_KEY, []))
        have_reward, new_rewards = {str(r.get("id")) for r in rewards}, 0
        revs, local = set(st["revs"]), set(col.db.list("select id from revlog"))
        wait_revs = {r[0]: r for r in st["waitRevs"]}
        reviewed = None
        learn_moved = days_moved = False
        changed, written = 0, []
        add_revs, del_revs, cards = [], [], {}

        for k, v, t in records:
            kind, p, mine = k[0], k.split(SEP), known.get(k)
            if kind == "V":
                for row in v if isinstance(v, list) else []:
                    rid = row[0]
                    if rid in revs:
                        continue
                    if rid not in local:
                        cid = card(row[1], row[2])
                        if not cid:
                            wait_revs.setdefault(rid, row)
                            continue
                        add_revs.append([rid, cid, -1, *[int(x or 0) for x in row[3:9]]])
                        local.add(rid)
                        changed += 1
                    revs.add(rid)
            elif kind == "X":
                rid = int(p[1])
                if rid in local:
                    del_revs.append(rid)
                    local.discard(rid)
                    changed += 1
                revs.discard(rid)
                wait_revs.pop(rid, None)
            elif kind == "A":
                if p[2] == st["dev"] or (mine and t <= mine[1]):
                    continue
                known[k] = [v, t]
                days_moved = True
                changed += 1
            elif kind == "R":
                if not mine:
                    known[k] = [v, t]
                if mine or p[1] in have_reward or not v:
                    continue
                have_reward.add(p[1])
                rewards.append({**v, "id": p[1]})
                new_rewards += 1
                changed += 1
            elif kind in "LOCY":
                at = target(k)
                if not at:
                    if not (k in wait and wait[k][1] >= t):
                        wait[k] = [v, t]
                    continue
                did, cid = at
                if mine:
                    if t <= mine[1]:
                        continue
                elif k in cur:
                    # both had something before they ever met: keep whichever is further along
                    keep = False
                    if kind == "L":
                        keep = v is None or cur[k] > v
                    elif kind == "C":
                        reviewed = self._last_reviews() if reviewed is None else reviewed
                        keep = v is None or reviewed.get(cid, 0) > t
                    if keep:
                        known[k] = [cur[k], max(now, t + 1)]
                        dirty[k] = 1
                        wait.pop(k, None)
                        continue
                if kind in "LO":
                    s = learn.setdefault(str(did), {})
                    s["levels"] = s.get("levels") or {}
                    learn_moved = True
                    if kind == "O":
                        s.update(v)
                    elif v is None:
                        s["levels"].pop(str(cid), None)
                    else:
                        s["levels"][str(cid)] = v
                elif kind == "C":
                    cards[cid] = v
                elif v is None:
                    layout.pop(p[1], None)
                else:
                    layout[p[1]] = v
                if cur.get(k) != v:
                    changed += 1
                known[k] = [v, t]
                dirty.pop(k, None)
                wait.pop(k, None)
                written.append(k)

        if learn_moved:
            col.set_config(core.LEARN_KEY, learn)
        if any(k[0] == "Y" for k in written):
            col.set_config(core.LAYOUT_KEY, core.clean_layout(layout))
        if new_rewards:
            rewards.sort(key=lambda r: r.get("date") or "")
            col.set_config(core.REWARDS_KEY, core.trim_rewards(rewards))
        if days_moved:
            act = dict(self._conf(core.ACTIVITY_KEY, {}))
            for day, n in self._elsewhere(st).items():
                have = int(act.get(day, 0) or 0)
                # first sync: days may already have been copied over by a transfer, so don't count them twice
                act[day] = max(have, n) if st["fresh"] else max(0, have - away.get(day, 0)) + n
            col.set_config(core.ACTIVITY_KEY, act)
        if cards:
            self._write_cards(cards, base)
        if add_revs:
            col.db.executemany("insert or ignore into revlog (id, cid, usn, ease, ivl, lastIvl, factor, time, type) values (?,?,?,?,?,?,?,?,?)", add_revs)
        if del_revs:
            col.db.executemany("delete from revlog where id = ?", [[r] for r in del_revs])
        # remember values the way this device reads them back, so they don't look like new changes
        if written:
            after = self._snapshot(st)
            for k in written:
                known[k][0] = after.get(k)
        st["revs"], st["waitRevs"] = sorted(revs), list(wait_revs.values())
        return changed

    def _write_cards(self, values: dict, base: int) -> None:
        col, out = self.engine.col, []
        pos = int(col.get_config("nextPos", 1) or 1)
        for cid, v in values.items():
            c = col.get_card(cid)
            if v:
                c.type, c.queue, due, c.ivl, c.factor, c.reps, c.lapses, c.left = (int(x) for x in v)
                c.due = due if _secs(due) else due - base
            else:
                c.type = c.queue = c.ivl = c.factor = c.reps = c.lapses = c.left = 0
                c.due, pos = pos, pos + 1
            c.memory_state = c.last_review_time = None  # FSRS works them out again from the schedule
            out.append(c)
        col.update_cards(out, skip_undo_entry=True)
        col.set_config("nextPos", pos)
        self.engine.review_cache.clear()

    def _merge_waiting(self, st: dict) -> int:
        """Progress that was waiting for a deck or card: apply it once that's here."""
        if not st["wait"] and not st["waitRevs"]:
            return 0
        card, target = self._finder()
        due = [[k, v, t] for k, (v, t) in st["wait"].items() if target(k)]
        rows = [r for r in st["waitRevs"] if card(r[1], r[2])]
        if rows:
            ids = {r[0] for r in rows}
            st["waitRevs"] = [r for r in st["waitRevs"] if r[0] not in ids]
            due.append(["V", rows, 0])
        return self._merge(st, due)

    # -- finding what changed here
    def _capture(self, st: dict) -> None:
        col, now = self.engine.col, int(time.time() * 1000)
        cur, (_, target) = self._snapshot(st), self._finder()
        known, wait, dirty = st["known"], st["wait"], st["dirty"]
        reviewed = None
        for k, v in cur.items():
            if k in wait:
                continue  # settled by _merge_waiting first
            mine = known.get(k)
            if not mine:
                t = now
                if k[0] == "C":
                    reviewed = self._last_reviews() if reviewed is None else reviewed
                    t = min(now, reviewed.get(target(k)[1], now))
                known[k] = [v, t]
                dirty[k] = 1
            elif k[0] != "R" and mine[0] != v:
                known[k] = [v, max(now, mine[1] + 1)]
                dirty[k] = 1
        for k in [k for k in known if k[0] in "LOCY" and k not in cur]:
            if not target(k):  # deck or card deleted here: that isn't a reset. Keep its progress in case it's added again
                wait[k] = known.pop(k)
            elif known[k][0] is not None and k[0] != "O":
                known[k] = [None, max(now, known[k][1] + 1)]
                dirty[k] = 1

        revs, local = set(st["revs"]), set(col.db.list("select id from revlog"))
        gone = revs - local
        if gone:
            # a few recent ones were undone; anything else means the collection was swapped, which isn't an undo
            if len(gone) <= 50:
                for rid in gone:
                    if rid > now - DAY_MS:
                        st["out"][SEP.join(("X", str(rid)))] = [1, now]
            revs -= gone
        skip = revs | {r[0] for r in st["waitRevs"]}
        rows = [list(r) for r in col.db.all(
            "select r.id, n.guid, c.ord, r.ease, r.ivl, r.lastIvl, r.factor, r.time, r.type from revlog r "
            "join cards c on c.id = r.cid join notes n on n.id = c.nid order by r.id") if r[0] not in skip]
        for i in range(0, len(rows), BUNDLE):
            st["out"][SEP.join(("V", st["dev"], f"{now}-{i}"))] = [rows[i:i + BUNDLE], now]
        st["revs"] = sorted(revs | {r[0] for r in rows})

    def _wipe(self) -> None:
        """Forget all progress here (never decks or cards), to take on the profile's instead. Backs up first."""
        col = self.engine.col
        folder = Path(col.path).parent / "backups"
        folder.mkdir(exist_ok=True)
        col.create_backup(backup_folder=str(folder), force=True, wait_for_completion=True)
        self._write_cards({cid: None for cid in col.db.list("select id from cards where type != 0 and odid = 0")}, self._base())
        col.db.execute("delete from revlog")
        for key, empty in ((core.LEARN_KEY, {}), (core.ACTIVITY_KEY, {}), (core.REWARDS_KEY, []), (core.LAYOUT_KEY, {})):
            col.set_config(key, empty)

    def collect(self, pull: bool) -> dict:
        """What to send. `pull` is False while someone is studying: then nothing here may change."""
        with self.engine.lock:
            st = self._get()
            if not st:
                return {"linked": False}
            out = {"linked": True, "code": st["code"], "dev": st["dev"], "cursor": st["cursor"], "fresh": st["fresh"],
                   "changes": [], "more": False, "changed": 0}
            if st["fresh"]:
                return out  # take in the profile before adding to it
            try:
                if pull:
                    out["changed"] = self._merge_waiting(st)
                self._capture(st)
                entries = [(k, st["known"].get(k) or st["wait"].get(k)) for k in st["dirty"]] + list(st["out"].items())
                size = 0
                for k, rec in entries:
                    if not rec:
                        st["dirty"].pop(k, None)
                        continue
                    if len(out["changes"]) >= PUSH_COUNT or size > PUSH_BYTES:
                        out["more"] = True
                        break
                    out["changes"].append([k, rec[0], rec[1]])
                    size += len(k) + len(json.dumps(rec[0]))
                if out["changes"] or out["changed"]:
                    self._save(st)
            except Exception:
                self._forget_unsaved()
                raise
            return out

    def apply(self, b: dict) -> dict:
        """After talking to the server: `sent` [[key, time]] arrived, and `records` came back (cursor None: not pulled)."""
        with self.engine.lock:
            st = self._get()
            if not st or st["dev"] != b.get("dev"):
                return {"changed": 0}  # unlinked meanwhile
            changed = 0
            try:
                for k, t in b.get("sent") or []:
                    if k in st["out"] and st["out"][k][1] == t:
                        del st["out"][k]
                    rec = st["known"].get(k) or st["wait"].get(k)
                    if rec and rec[1] == t:
                        st["dirty"].pop(k, None)
                if b.get("cursor") is not None:
                    if st.get("replace"):  # only now, with the profile's answer in hand
                        self._wipe()
                        st["replace"] = False
                        changed += 1
                    changed += self._merge(st, b.get("records") or [])
                    st["cursor"] = b["cursor"]
                    if b.get("done"):
                        st["fresh"] = False
                if b.get("name"):
                    st["name"] = b["name"]
                st["last"] = int(time.time() * 1000)
                self._save(st)
            except Exception:
                self._forget_unsaved()
                raise
            return {"changed": changed}
