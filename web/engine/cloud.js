/* Profile sync, this device's half: works out what changed here since the last sync, and folds in what changed on
   other devices. The page (static/profile.js) carries the changes to and from the sync server.
   quizki/cloud.py is the same thing for the desktop app. Keep the two in step: they share the records below.

   Every record is [key, value, time changed (ms)]; the newest change to a key wins. Key parts are joined by \x1f:
     L deck guid ord   Learn level of a card (null: reset)
     O deck            Learn options and rounds of a deck
     C guid ord        spaced review schedule [type, queue, due, ivl, factor, reps, lapses, left] (null: new again)
     V device n        reviews done [[id, guid, ord, ease, ivl, lastIvl, factor, time, type], ...]
     X id              a review that was undone
     A day device      cards studied that day on that device; devices add up
     R id              a landscape reward
     Y item            where a landscape item was moved (null: put back)
   Decks go by name and cards by note guid + card number, because ids differ between devices. */
"use strict";

const Cloud = (() => {
  const SEP = "\x1f", BUNDLE = 100, PUSH_COUNT = 400, PUSH_BYTES = 400000, DAY = 86400000;
  const col = Store.col;
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const kindOf = k => k[0];
  const get = () => col.meta.cloud || null;
  const save = st => Store.putMeta("cloud", st);

  /* st: { code, name, dev, cursor, fresh, last,
           known: {key: [value, time]}   what the profile has, as far as this device knows
           dirty: {key: 1}               known values the server hasn't got yet
           out:   {key: [value, time]}   V and X records to send (not worth remembering afterwards)
           wait:  {key: [value, time]}   progress for decks or cards that aren't on this device (yet)
           revs: [id], waitRevs: [row]   reviews already shared / for cards that aren't here
           replace: true                 drop this device's own progress once the profile has answered } */
  function link(code, name, replace = false) {
    const dev = Array.from(crypto.getRandomValues(new Uint8Array(8)), b => b.toString(16).padStart(2, "0")).join("");
    save({ code, name, dev, cursor: 0, fresh: true, replace, last: 0, known: {}, dirty: {}, out: {}, wait: {}, revs: [], waitRevs: [] });
    return status();
  }
  function unlink() { save(null); return { linked: false }; }
  function status() {
    const st = get();
    return st ? { linked: true, code: st.code, name: st.name, last: st.last } : { linked: false };
  }

  /* ---------------------------------------------------------------- reading the collection */
  function finder() {
    const nids = new Map([...col.notes.values()].map(n => [n.guid, n.id]));
    const cards = new Map([...col.cards.values()].map(c => [`${c.nid}:${c.ord}`, c]));
    const decks = new Map([...col.decks.values()].map(d => [d.name, d.id]));
    const card = (guid, ord) => cards.get(`${nids.get(guid)}:${ord}`) || null;
    /** what a key is about here: {did, card}, or null if this device doesn't have it */
    const target = k => {
      const p = k.split(SEP);
      if (p[0] === "L") { const did = decks.get(p[1]), c = card(p[2], p[3]); return did != null && c ? { did, card: c } : null; }
      if (p[0] === "O") return decks.has(p[1]) ? { did: decks.get(p[1]) } : null;
      if (p[0] === "C") { const c = card(p[1], p[2]); return c ? { card: c } : null; }
      return {};
    };
    return { card, target };
  }

  // due days count from the collection's own first day; between devices they count from 1970
  const base = () => Date.parse(Sched.dayKey((col.meta.crt + 43200) * 1000) + "T00:00:00Z") / DAY;
  const isSecs = due => due > 1e9;
  function encode(c, b) {
    let q = c.queue;
    if (q < -1) q = c.type === 2 ? 2 : isSecs(c.due) ? 1 : 3; // unbury
    return [c.type, q, isSecs(c.due) ? c.due : c.due + b, c.ivl || 0, c.factor || 0, c.reps || 0, c.lapses || 0, (c.left || 0) % 1000];
  }
  function writeCard(c, v, b) {
    if (v) {
      const [type, queue, due, ivl, factor, reps, lapses, left] = v;
      Object.assign(c, { type, queue, due: isSecs(due) ? due : due - b, ivl, factor, reps, lapses, left });
    } else {
      const pos = col.meta.nextPos || 1;
      Store.putMeta("nextPos", pos + 1);
      Object.assign(c, { type: 0, queue: 0, due: pos, ivl: 0, factor: 0, reps: 0, lapses: 0, left: 0 });
    }
    c.mod = Date.now();
    Store.touch("cards", c);
  }

  /** {day: cards studied on the profile's other devices} */
  function elsewhere(st) {
    const out = {};
    for (const [k, [v]] of Object.entries(st.known)) {
      if (kindOf(k) !== "A") continue;
      const [, day, dev] = k.split(SEP);
      if (dev !== st.dev) out[day] = (out[day] || 0) + (+v || 0);
    }
    return out;
  }

  /** Everything here that syncs, except reviews: Map key -> value */
  function snapshot(st) {
    const cur = new Map(), b = base();
    const guid = c => col.notes.get(c.nid)?.guid;
    for (const [did, s] of Object.entries(col.meta.learn || {})) {
      const d = col.decks.get(+did);
      if (!d || !s) continue;
      for (const [cid, lv] of Object.entries(s.levels || {})) {
        const c = col.cards.get(+cid), g = c && guid(c);
        if (g) cur.set(["L", d.name, g, c.ord].join(SEP), lv);
      }
      if (Object.keys(s.opts || {}).length || s.rounds) cur.set(["O", d.name].join(SEP), { opts: s.opts || {}, rounds: s.rounds || 0 });
    }
    for (const c of col.cards.values()) { const g = c.type !== 0 && guid(c); if (g) cur.set(["C", g, c.ord].join(SEP), encode(c, b)); }
    const away = elsewhere(st);
    for (const [day, n] of Object.entries(col.meta.activity || {})) { const mine = n - (away[day] || 0); if (mine > 0) cur.set(["A", day, st.dev].join(SEP), mine); }
    for (const r of col.meta.rewards || []) cur.set(["R", r.id].join(SEP), { kind: r.kind, type: r.type, streak: r.streak || 0, date: r.date || "" });
    for (const [item, pos] of Object.entries(col.meta.layout || {})) cur.set(["Y", item].join(SEP), pos);
    return cur;
  }

  function lastReviews() {
    const out = new Map();
    for (const r of col.revlog) out.set(r.cid, r.id); // sorted by id, so the last one stays
    return out;
  }

  /* ---------------------------------------------------------------- folding in other devices' changes */
  /** Returns how many records changed something here. */
  function merge(st, records) {
    if (!records.length) return 0;
    const now = Date.now(), b = base(), find = finder(), cur = snapshot(st), away = elsewhere(st);
    const learn = { ...(col.meta.learn || {}) }, layout = { ...(col.meta.layout || {}) }, rewards = (col.meta.rewards || []).slice();
    const haveReward = new Set(rewards.map(r => r.id)), copied = new Set();
    const revs = new Set(st.revs), local = new Set(col.revlog.map(r => r.id));
    let waitRevs = st.waitRevs, reviewed = null, cardsMoved = false, daysMoved = false, changed = 0;
    const written = [];
    const learnOf = did => {
      if (!copied.has(did)) { const s = learn[did] || {}; learn[did] = { ...s, levels: { ...(s.levels || {}) } }; copied.add(did); }
      return learn[did];
    };

    for (const [k, v, t] of records) {
      const kind = kindOf(k), p = k.split(SEP), known = st.known[k];
      if (kind === "V") {
        const later = [];
        for (const row of Array.isArray(v) ? v : []) {
          const id = row[0];
          if (revs.has(id)) continue;
          if (local.has(id)) { revs.add(id); continue; }
          const c = find.card(row[1], row[2]);
          if (!c) { later.push(row); continue; }
          Store.put("revlog", { id, cid: c.id, ease: row[3], ivl: row[4], lastIvl: row[5], factor: row[6], time: row[7], type: row[8] });
          revs.add(id); local.add(id); changed++;
        }
        if (later.length) { const have = new Set(waitRevs.map(r => r[0])); waitRevs = waitRevs.concat(later.filter(r => !have.has(r[0]))); }
      } else if (kind === "X") {
        const id = +p[1];
        if (local.has(id)) { Store.del("revlog", id); local.delete(id); changed++; }
        revs.delete(id);
        waitRevs = waitRevs.filter(r => r[0] !== id);
      } else if (kind === "A") {
        if (p[2] === st.dev || (known && t <= known[1])) continue;
        st.known[k] = [v, t]; daysMoved = true; changed++;
      } else if (kind === "R") {
        if (!known) st.known[k] = [v, t];
        if (known || haveReward.has(p[1]) || !v) continue;
        haveReward.add(p[1]); rewards.push({ ...v, id: p[1] }); changed++;
      } else if ("LOCY".includes(kind)) {
        const at = find.target(k);
        if (!at) { if (!(st.wait[k] && st.wait[k][1] >= t)) st.wait[k] = [v, t]; continue; }
        if (known) { if (t <= known[1]) continue; }
        else if (cur.has(k)) {
          // both had something before they ever met: keep whichever is further along
          const mine = cur.get(k);
          let keep = false;
          if (kind === "L") keep = v === null || mine > v;
          if (kind === "C") { reviewed ||= lastReviews(); keep = v === null || (reviewed.get(at.card.id) || 0) > t; }
          if (keep) { st.known[k] = [mine, Math.max(now, t + 1)]; st.dirty[k] = 1; delete st.wait[k]; continue; }
        }
        if (kind === "L") { const s = learnOf(at.did); if (v === null) delete s.levels[at.card.id]; else s.levels[at.card.id] = v; }
        if (kind === "O") Object.assign(learnOf(at.did), v);
        if (kind === "C") { writeCard(at.card, v, b); cardsMoved = true; }
        if (kind === "Y") { if (v === null) delete layout[p[1]]; else layout[p[1]] = v; }
        if (!same(cur.get(k) ?? null, v)) changed++;
        st.known[k] = [v, t]; delete st.dirty[k]; delete st.wait[k];
        written.push(k);
      }
    }

    if (copied.size) Store.putMeta("learn", learn);
    if (written.some(k => kindOf(k) === "Y")) Store.putMeta("layout", Engine.cleanLayout(layout));
    if (rewards.length > (col.meta.rewards || []).length) {
      rewards.sort((x, y) => (x.date < y.date ? -1 : x.date > y.date ? 1 : 0));
      Store.putMeta("rewards", Engine.trimRewards(rewards));
    }
    if (daysMoved) {
      const act = { ...(col.meta.activity || {}) }, after = elsewhere(st);
      for (const day of Object.keys(after)) {
        // first sync: days may already have been copied over by a transfer, so don't count them twice
        act[day] = st.fresh ? Math.max(act[day] || 0, after[day]) : Math.max(0, (act[day] || 0) - (away[day] || 0)) + after[day];
      }
      Store.putMeta("activity", act);
    }
    if (cardsMoved) Engine.clearUndo();
    // remember values the way this device reads them back, so they don't look like new changes
    if (written.length) { const now2 = snapshot(st); for (const k of written) st.known[k][0] = now2.get(k) ?? null; }
    st.revs = [...revs]; st.waitRevs = waitRevs;
    return changed;
  }

  /** Progress that was waiting for a deck or card: apply it once that's here. */
  function mergeWaiting(st) {
    const find = finder();
    const due = Object.entries(st.wait).filter(([k]) => find.target(k)).map(([k, [v, t]]) => [k, v, t]);
    const rows = st.waitRevs.filter(r => find.card(r[1], r[2]));
    if (rows.length) { st.waitRevs = st.waitRevs.filter(r => !rows.includes(r)); due.push(["V", rows, 0]); }
    return merge(st, due);
  }

  /* ---------------------------------------------------------------- finding what changed here */
  function capture(st) {
    const now = Date.now(), cur = snapshot(st), find = finder();
    let reviewed = null;
    for (const [k, v] of cur) {
      if (st.wait[k]) continue; // settled by mergeWaiting first
      const known = st.known[k];
      if (!known) {
        let t = now;
        if (kindOf(k) === "C") { reviewed ||= lastReviews(); t = Math.min(now, reviewed.get(find.target(k).card.id) || now); }
        st.known[k] = [v, t]; st.dirty[k] = 1;
      } else if (kindOf(k) !== "R" && !same(known[0], v)) { st.known[k] = [v, Math.max(now, known[1] + 1)]; st.dirty[k] = 1; }
    }
    for (const [k, known] of Object.entries(st.known)) {
      if (!"LOCY".includes(kindOf(k)) || cur.has(k)) continue;
      // deck or card deleted here: that isn't a reset. Keep its progress in case it's added again
      if (!find.target(k)) { st.wait[k] = known; delete st.known[k]; }
      else if (known[0] !== null && kindOf(k) !== "O") { st.known[k] = [null, Math.max(now, known[1] + 1)]; st.dirty[k] = 1; }
    }

    const revs = new Set(st.revs), local = new Set(col.revlog.map(r => r.id));
    const gone = st.revs.filter(id => !local.has(id));
    if (gone.length) {
      // a few recent ones were undone; anything else means the collection was swapped, which isn't an undo
      if (gone.length <= 50) for (const id of gone) if (id > now - DAY) st.out[["X", id].join(SEP)] = [1, now];
      gone.forEach(id => revs.delete(id));
    }
    const waiting = new Set(st.waitRevs.map(r => r[0])), rows = [];
    for (const r of col.revlog) {
      if (revs.has(r.id) || waiting.has(r.id)) continue;
      const c = col.cards.get(r.cid), n = c && col.notes.get(c.nid);
      if (!n) continue;
      rows.push([r.id, n.guid, c.ord, r.ease, r.ivl, r.lastIvl, r.factor, r.time, r.type]);
      revs.add(r.id);
    }
    for (let i = 0; i < rows.length; i += BUNDLE) st.out[["V", st.dev, `${now}-${i}`].join(SEP)] = [rows.slice(i, i + BUNDLE), now];
    st.revs = [...revs];
  }

  /** Forget all progress here (never decks or cards), to take on the profile's instead. */
  function wipe() {
    const b = base();
    for (const c of col.cards.values()) if (c.type !== 0) writeCard(c, null, b);
    for (const id of col.revlog.map(r => r.id)) Store.del("revlog", id);
    for (const [k, empty] of [["learn", {}], ["activity", {}], ["rewards", []], ["layout", {}]]) Store.putMeta(k, empty);
    Engine.clearUndo();
  }

  /** What to send. `pull` is false while someone is studying: then nothing here may change. */
  function collect(pull) {
    const st = get();
    if (!st) return { linked: false };
    const out = { linked: true, code: st.code, dev: st.dev, cursor: st.cursor, fresh: st.fresh, changes: [], more: false, changed: 0 };
    if (st.fresh) return out; // take in the profile before adding to it
    if (pull) out.changed = mergeWaiting(st);
    capture(st);
    save(st);
    let size = 0;
    const entries = [...Object.keys(st.dirty).map(k => [k, st.known[k] || st.wait[k]]), ...Object.entries(st.out)];
    for (const [k, rec] of entries) {
      if (!rec) { delete st.dirty[k]; continue; }
      if (out.changes.length >= PUSH_COUNT || size > PUSH_BYTES) { out.more = true; break; }
      out.changes.push([k, rec[0], rec[1]]);
      size += k.length + JSON.stringify(rec[0]).length;
    }
    return out;
  }

  /** After talking to the server: `sent` [[key, time]] arrived, and `records` came back (cursor null: not pulled). */
  function apply(b) {
    const st = get();
    if (!st || st.dev !== b.dev) return { changed: 0 }; // unlinked meanwhile
    for (const [k, t] of b.sent || []) {
      if (st.out[k] && st.out[k][1] === t) delete st.out[k];
      const rec = st.known[k] || st.wait[k];
      if (rec && rec[1] === t) delete st.dirty[k];
    }
    let changed = 0;
    if (b.cursor != null) {
      // only now, with the profile's answer in hand; saved together with it
      if (st.replace) { wipe(); st.replace = false; changed++; }
      changed += merge(st, b.records || []);
      st.cursor = b.cursor;
      if (b.done) st.fresh = false;
    }
    if (b.name) st.name = b.name;
    st.last = Date.now();
    save(st);
    return { changed };
  }

  return { link, unlink, status, collect, apply };
})();

if (typeof module !== "undefined") module.exports = Cloud;
