/* .apkg import and export for the browser version.
   Import reads both package formats: the current one (collection.anki21b, zstd-compressed,
   note types stored as protobuf) and the older one (collection.anki2 / .anki21, JSON).
   Export writes the older format, which every Anki version (and Quizki) can import.
   Needs JSZip, fzstd and sql.js (initSqlJs) loaded globally. */
"use strict";

const Apkg = (() => {
  let sqlP = null;
  const sql = base => (sqlP ||= initSqlJs({ locateFile: f => base + "vendor/" + f }));

  const ZSTD_MAGIC = [0x28, 0xb5, 0x2f, 0xfd];
  const isZstd = b => b.length > 4 && ZSTD_MAGIC.every((x, i) => b[i] === x);
  const unz = b => (isZstd(b) ? fzstd.decompress(b) : b);
  const utf8 = new TextDecoder();

  /* ---------------------------------------------------------------- tiny protobuf reader */
  function pb(buf) {
    const out = new Map();
    let i = 0;
    const varint = () => { let x = 0, s = 0, b; do { b = buf[i++]; x += (b & 0x7f) * 2 ** s; s += 7; } while (b & 0x80 && i < buf.length); return x; };
    while (i < buf.length) {
      const key = varint(), f = Math.floor(key / 8), wt = key & 7;
      let v;
      if (wt === 0) v = varint();
      else if (wt === 2) { const len = varint(); v = buf.subarray(i, i + len); i += len; }
      else if (wt === 1) { i += 8; continue; }
      else if (wt === 5) { i += 4; continue; }
      else break;
      if (!out.has(f)) out.set(f, []);
      out.get(f).push(v);
    }
    return out;
  }
  const pbStr = (m, f) => (m.has(f) ? utf8.decode(m.get(f)[0]) : "");
  const pbNum = (m, f) => (m.has(f) ? m.get(f)[0] : 0);

  function rows(db, q, params) {
    const st = db.prepare(q);
    if (params) st.bind(params);
    const out = [];
    while (st.step()) out.push(st.getAsObject());
    st.free();
    return out;
  }

  /* ---------------------------------------------------------------- reading a package */
  async function readPackage(data, base) {
    const zip = await JSZip.loadAsync(data);
    let bytes = null;
    for (const name of ["collection.anki21b", "collection.anki21", "collection.anki2"]) {
      const f = zip.file(name);
      if (f) { bytes = unz(await f.async("uint8array")); break; }
    }
    if (!bytes) {
      if (zip.file("collection.colpkg") || zip.file("meta")) throw new Error("That file doesn't look like an Anki deck. Export decks from Anki as .apkg.");
      throw new Error("That file doesn't look like an Anki deck package (.apkg).");
    }
    // Quizki's own progress (Learn, study days, landscapes) travels in quizki.json; older web backups kept it in conf
    let quizki = {};
    const qf = zip.file("quizki.json");
    if (qf) try { const x = JSON.parse(await qf.async("string")); for (const k of ["learn", "activity", "rewards", "layout"]) if (x && x[k]) quizki[k] = x[k]; } catch (e) {}
    const SQL = await sql(base);
    const db = new SQL.Database(bytes);
    try {
      const tables = new Set(rows(db, "select name from sqlite_master where type='table'").map(r => r.name));
      const crt = rows(db, "select crt from col")[0]?.crt || 0;
      let notetypes = [], decks = [], extra = {};
      if (tables.has("notetypes")) {
        const flds = rows(db, "select ntid, ord, name from fields order by ntid, ord");
        const tmpls = rows(db, "select ntid, ord, name, config from templates order by ntid, ord");
        for (const r of rows(db, "select id, name, config from notetypes")) {
          const cfg = pb(r.config || new Uint8Array());
          notetypes.push({
            id: r.id, name: r.name, type: pbNum(cfg, 1) === 1 ? 1 : 0, css: pbStr(cfg, 3), sortf: pbNum(cfg, 2),
            flds: flds.filter(f => f.ntid === r.id).map(f => ({ name: f.name, ord: f.ord })),
            tmpls: tmpls.filter(t => t.ntid === r.id).map(t => { const c = pb(t.config || new Uint8Array()); return { name: t.name, ord: t.ord, qfmt: pbStr(c, 1), afmt: pbStr(c, 2) }; }),
          });
        }
        decks = rows(db, "select id, name from decks").map(d => ({ id: d.id, name: d.name.split("\x1f").join("::") }));
      } else {
        const c = rows(db, "select models, decks, conf from col")[0];
        try { const conf = JSON.parse(c.conf || "{}"); extra = { learn: conf.ankilearn_learn, activity: conf.ankilearn_activity, rewards: conf.quizki_rewards, layout: conf.quizki_layout }; } catch (e) {}
        for (const m of Object.values(JSON.parse(c.models || "{}"))) {
          notetypes.push({
            id: +m.id, name: m.name, type: m.type === 1 ? 1 : 0, css: m.css || "", sortf: m.sortf || 0,
            flds: (m.flds || []).map((f, i) => ({ name: f.name, ord: f.ord ?? i })),
            tmpls: (m.tmpls || []).map((t, i) => ({ name: t.name, ord: t.ord ?? i, qfmt: t.qfmt || "", afmt: t.afmt || "" })),
          });
        }
        decks = Object.values(JSON.parse(c.decks || "{}")).map(d => ({ id: +d.id, name: d.name }));
      }
      const notes = rows(db, "select id, guid, mid, mod, tags, flds from notes");
      const cards = rows(db, "select id, nid, did, ord, type, queue, due, ivl, factor, reps, lapses, left, odue, odid from cards");
      const revlog = tables.has("revlog") ? rows(db, "select id, cid, ease, ivl, lastIvl, factor, time, type from revlog") : [];
      return { zip, crt, notetypes, decks, notes, cards, revlog, extra: { ...extra, ...quizki } };
    } finally { db.close(); }
  }

  async function readMediaMap(zip) {
    const f = zip.file("media");
    if (!f) return [];
    const raw = await f.async("uint8array");
    if (raw[0] === 0x7b /* { */) {
      return Object.entries(JSON.parse(utf8.decode(raw))).map(([zipName, name]) => ({ zipName, name }));
    }
    const entries = pb(unz(raw)).get(1) || [];
    return entries.map((e, i) => {
      const m = pb(e);
      return { zipName: String(m.has(255) ? m.get(255)[0] : i), name: pbStr(m, 1) };
    });
  }

  const MIME = { jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", gif: "image/gif", webp: "image/webp", svg: "image/svg+xml",
    bmp: "image/bmp", avif: "image/avif", mp3: "audio/mpeg", ogg: "audio/ogg", oga: "audio/ogg", wav: "audio/wav", m4a: "audio/mp4",
    aac: "audio/aac", flac: "audio/flac", opus: "audio/ogg", mp4: "video/mp4", webm: "video/webm", ogv: "video/ogg", mov: "video/quicktime",
    css: "text/css", ttf: "font/ttf", otf: "font/otf", woff: "font/woff", woff2: "font/woff2", js: "text/javascript" };
  const mimeOf = name => MIME[(name.split(".").pop() || "").toLowerCase()] || "application/octet-stream";

  /* ---------------------------------------------------------------- import */
  /** Merge a package into the collection. `E` is the engine (for helpers). */
  /** Merge an .apkg. opts.shared: a class deck, so take the cards but none of the exporter's scheduling / history. */
  async function importApkg(data, E, base, opts = {}) {
    const col = Store.col;
    const pkg = await readPackage(data, base);
    const sameShape = (a, b) => a.type === b.type && a.flds.length === b.flds.length && a.tmpls.length === b.tmpls.length &&
      a.flds.every((f, i) => f.name === b.flds[i].name);

    // note types
    const ntMap = new Map();
    for (const nt of pkg.notetypes) {
      let target = col.notetypes.get(nt.id);
      if (!(target && sameShape(target, nt))) target = [...col.notetypes.values()].find(x => x.name === nt.name && sameShape(x, nt));
      if (target) {
        // bring templates and styling up to date with the deck's version
        target.tmpls = nt.tmpls; target.css = nt.css; target.mod = Date.now();
        Store.touch("notetypes", target);
        ntMap.set(nt.id, target.id);
      } else {
        const id = col.notetypes.has(nt.id) ? Store.newId(col.notetypes) : nt.id;
        Store.put("notetypes", { ...nt, id, mod: Date.now() });
        ntMap.set(nt.id, id);
      }
    }

    // decks (matched by name)
    const deckMap = new Map();
    const usedDecks = new Set(pkg.cards.map(c => c.odid || c.did));
    for (const d of pkg.decks.sort((a, b) => a.name.length - b.name.length)) {
      if (d.id === 1 && !usedDecks.has(1)) continue;
      deckMap.set(d.id, E.ensureDeck(d.name, d.id));
    }

    // notes, matched by guid
    const byGuid = new Map([...col.notes.values()].map(n => [n.guid, n]));
    const noteMap = new Map(), noteIds = new Set();
    let added = 0, updated = 0, duplicate = 0;
    for (const n of pkg.notes) {
      const mid = ntMap.get(n.mid);
      if (mid == null) continue;
      const flds = String(n.flds).split("\x1f");
      const tags = String(n.tags || "").trim().split(/\s+/).filter(Boolean);
      const mine = byGuid.get(n.guid);
      if (mine) noteIds.add(mine.id);
      if (mine) {
        if (mine.mid === mid && n.mod > (mine.mod || 0)) { mine.flds = flds; mine.tags = tags; mine.mod = n.mod; Store.touch("notes", mine); updated++; }
        else duplicate++;
        continue;
      }
      const id = col.notes.has(n.id) ? Store.newId(col.notes) : n.id;
      Store.put("notes", { id, guid: n.guid, mid, mod: n.mod, tags, flds });
      noteMap.set(n.id, id); noteIds.add(id);
      added++;
    }

    // cards of the new notes, with their scheduling
    const dayShift = Math.round((pkg.crt - col.meta.crt) / 86400);
    const cardMap = new Map();
    const newOnes = [];
    for (const c of pkg.cards) {
      const nid = noteMap.get(c.nid);
      if (nid == null) continue;
      const id = col.cards.has(c.id) ? Store.newId(col.cards) : c.id;
      const home = c.odid || c.did;
      let due = c.odid ? c.odue : c.due;
      let { type, queue } = c;
      if (opts.shared) { type = 0; queue = 0; due = c.due; } // brand new for everyone
      if (queue === -2 || queue === -3) queue = type === 3 || type === 1 ? (due > 1e9 ? 1 : 3) : type; // unbury
      if (type === 2 || ((type === 1 || type === 3) && due < 1e9)) due += dayShift;
      const card = { id, nid, did: deckMap.get(home) ?? E.ensureDeck("Default", 1), ord: c.ord, type, queue, due,
        ivl: c.ivl, factor: c.factor, reps: c.reps, lapses: c.lapses, left: c.left, mod: Date.now() };
      if (opts.shared) Object.assign(card, { ivl: 0, factor: 0, reps: 0, lapses: 0, left: 0 });
      if (type === 0) newOnes.push([c.due, card]);
      Store.put("cards", card);
      cardMap.set(c.id, id);
    }
    newOnes.sort((a, b) => a[0] - b[0]);
    let pos = col.meta.nextPos || 1;
    for (const [, card] of newOnes) card.due = pos++;
    Store.putMeta("nextPos", pos);

    const haveRev = new Set(col.revlog.map(r => r.id));
    if (opts.shared) { pkg.revlog = []; pkg.extra = {}; } // no one else's reviews, Learn progress, study days or forest
    for (const r of pkg.revlog) {
      const cid = cardMap.get(r.cid);
      if (cid == null || haveRev.has(r.id)) continue;
      Store.put("revlog", { ...r, cid });
    }

    // Learn mastery and study days from a Quizki backup (kept where this browser has more)
    if (pkg.extra.activity && typeof pkg.extra.activity === "object") {
      const act = { ...(col.meta.activity || {}) };
      for (const [k, v] of Object.entries(pkg.extra.activity)) if (/^\d{4}-\d\d-\d\d$/.test(k)) act[k] = Math.max(act[k] || 0, +v || 0);
      Store.putMeta("activity", act);
    }
    // forest rewards: merge by id so restoring the same backup twice doesn't double them
    if (Array.isArray(pkg.extra.rewards) && pkg.extra.rewards.length) {
      const items = (col.meta.rewards || []).slice(), have = new Set(items.map(r => r.id));
      for (const r of pkg.extra.rewards)
        if (r && ["tree", "animal", "gust", "xp"].includes(r.kind) && typeof r.type === "string" && r.type.length <= 16 && !have.has(r.id)) {
          have.add(r.id); items.push({ kind: r.kind, type: r.type, streak: +r.streak || 0, date: String(r.date || "").slice(0, 10), id: String(r.id || Math.random()) });
        }
      items.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
      Store.putMeta("rewards", E.trimRewards(items));
    }
    // moved landscape items: what this browser already placed wins over the backup
    if (pkg.extra.layout && typeof pkg.extra.layout === "object") {
      try { Store.putMeta("layout", E.cleanLayout({ ...pkg.extra.layout, ...(col.meta.layout || {}) })); } catch (e) {}
    }
    if (pkg.extra.learn && typeof pkg.extra.learn === "object") {
      const learn = { ...(col.meta.learn || {}) };
      const size = s => Object.keys((s && s.levels) || {}).length;
      for (const [k, v] of Object.entries(pkg.extra.learn)) {
        const local = deckMap.get(+k);
        if (local == null || !v || typeof v !== "object") continue;
        // card ids may have changed on the way in
        const levels = {};
        for (const [cid, lv] of Object.entries(v.levels || {})) { const n = cardMap.get(+cid) ?? (col.cards.has(+cid) ? +cid : null); if (n != null) levels[n] = lv; }
        const st = { ...v, levels };
        if (size(st) > size(learn[local])) learn[local] = st;
      }
      Store.putMeta("learn", learn);
    }

    // media files
    const media = await readMediaMap(pkg.zip);
    let batch = [];
    for (const m of media) {
      const f = pkg.zip.file(m.zipName);
      if (!f || !m.name) continue;
      const bytes = unz(await f.async("uint8array"));
      batch.push({ name: m.name, blob: new Blob([bytes], { type: mimeOf(m.name) }) });
      if (batch.length >= 40) { await Store.mediaPut(batch); batch = []; }
    }
    if (batch.length) await Store.mediaPut(batch);

    // the decks this package's notes live in (for class decks: what to check before updating)
    const decks = new Set();
    for (const c of col.cards.values()) if (noteIds.has(c.nid)) { const d = col.decks.get(c.did); if (d) decks.add(d.name); }
    return { new: added, updated, duplicate, decks: [...decks].sort() };
  }

  /* ---------------------------------------------------------------- export */
  const SCHEMA = `
    create table col (id integer primary key, crt integer not null, mod integer not null, scm integer not null, ver integer not null, dty integer not null, usn integer not null, ls integer not null, conf text not null, models text not null, decks text not null, dconf text not null, tags text not null);
    create table notes (id integer primary key, guid text not null, mid integer not null, mod integer not null, usn integer not null, tags text not null, flds text not null, sfld integer not null, csum integer not null, flags integer not null, data text not null);
    create table cards (id integer primary key, nid integer not null, did integer not null, ord integer not null, mod integer not null, usn integer not null, type integer not null, queue integer not null, due integer not null, ivl integer not null, factor integer not null, reps integer not null, lapses integer not null, left integer not null, odue integer not null, odid integer not null, flags integer not null, data text not null);
    create table revlog (id integer primary key, cid integer not null, usn integer not null, ease integer not null, ivl integer not null, lastIvl integer not null, factor integer not null, time integer not null, type integer not null);
    create table graves (usn integer not null, oid integer not null, type integer not null);
    create index ix_notes_usn on notes (usn); create index ix_cards_usn on cards (usn); create index ix_revlog_usn on revlog (usn);
    create index ix_cards_nid on cards (nid); create index ix_cards_sched on cards (did, queue, due); create index ix_revlog_cid on revlog (cid); create index ix_notes_csum on notes (csum);`;

  const DCONF = { id: 1, mod: 0, name: "Default", usn: 0, maxTaken: 60, autoplay: true, timer: 0, replayq: true, dyn: false,
    new: { bury: false, delays: [1, 10], initialFactor: 2500, ints: [1, 4, 0], order: 1, perDay: 20 },
    lapse: { delays: [10], leechAction: 1, leechFails: 8, minInt: 1, mult: 0 },
    rev: { bury: false, ease4: 1.3, ivlFct: 1, maxIvl: 36500, perDay: 200, hardFactor: 1.2 } };

  async function sha1Int(text) {
    const d = new Uint8Array(await crypto.subtle.digest("SHA-1", new TextEncoder().encode(text)));
    return ((d[0] << 24) >>> 0) + (d[1] << 16) + (d[2] << 8) + d[3];
  }

  function mediaRefs(text, out) {
    for (const m of String(text).matchAll(/(?:src|href)=["']([^"']+)["']/gi)) if (!/^[a-z][a-z0-9+.-]*:|^\/|^#/i.test(m[1])) out.add(m[1]);
    for (const m of String(text).matchAll(/\[sound:([^\]]+)\]/g)) out.add(m[1]);
    for (const m of String(text).matchAll(/url\((["']?)(?!https?:|data:|\/)([^"')]+)\1\)/g)) out.add(m[2]);
  }

  /** Build an .apkg (Blob) for one deck and its subdecks, or everything when `did` is null. */
  async function exportApkg(did, withSched, E, base) {
    const col = Store.col;
    const deckIds = did == null ? new Set(col.decks.keys()) : E.deckAndChildren(did);
    const cards = [...col.cards.values()].filter(c => deckIds.has(c.did));
    const nids = new Set(cards.map(c => c.nid));
    const notes = [...nids].map(id => col.notes.get(id)).filter(Boolean);
    const mids = new Set(notes.map(n => n.mid));
    const nts = [...mids].map(id => col.notetypes.get(id)).filter(Boolean);
    const now = Date.now();

    const SQL = await sql(base);
    const db = new SQL.Database();
    db.exec(SCHEMA);
    const models = {}, decks = {};
    for (const m of nts) {
      models[m.id] = {
        id: m.id, name: m.name, type: m.type, mod: Math.floor((m.mod || now) / 1000), usn: -1, sortf: m.sortf || 0, did: null,
        tmpls: m.tmpls.map(t => ({ name: t.name, ord: t.ord, qfmt: t.qfmt, afmt: t.afmt, bqfmt: "", bafmt: "", did: null, bfont: "", bsize: 0 })),
        flds: m.flds.map(f => ({ name: f.name, ord: f.ord, sticky: false, rtl: false, font: "Arial", size: 20, media: [], description: "", plainText: false, collapsed: false, excludeFromSearch: false })),
        css: m.css || "", latexPre: "\\documentclass[12pt]{article}\n\\special{papersize=3in,5in}\n\\usepackage[utf8]{inputenc}\n\\usepackage{amssymb,amsmath}\n\\pagestyle{empty}\n\\setlength{\\parindent}{0in}\n\\begin{document}\n",
        latexPost: "\\end{document}", latexsvg: false, req: m.tmpls.map(t => [t.ord, "any", [0]]), tags: [], vers: [],
      };
    }
    const deckSet = new Set(deckIds);
    for (const id of deckIds) {
      // include parent decks so the hierarchy survives
      let name = col.decks.get(id)?.name;
      while (name && name.includes("::")) { name = name.slice(0, name.lastIndexOf("::")); const p = E.deckByName(name); if (p) deckSet.add(p.id); }
    }
    deckSet.add(1);
    for (const id of deckSet) {
      const d = col.decks.get(id) || { id: 1, name: "Default" };
      decks[id] = { id, name: d.name, mod: Math.floor(now / 1000), usn: -1, desc: "", dyn: 0, conf: 1, collapsed: false, browserCollapsed: false,
        newToday: [0, 0], revToday: [0, 0], lrnToday: [0, 0], timeToday: [0, 0], extendNew: 0, extendRev: 0 };
    }
    // Learn mastery and study days travel in the config, under the same keys the desktop app uses
    const learn = {};
    for (const [k, v] of Object.entries(col.meta.learn || {})) if (deckIds.has(+k)) learn[k] = v;
    db.run("insert into col values (1,?,?,?,11,0,0,0,?,?,?,?,?)", [col.meta.crt, now, now,
      JSON.stringify({ nextPos: col.meta.nextPos || 1, curDeck: 1, activeDecks: [1], sortType: "noteFld", sortBackwards: false, addToCur: true, estTimes: true, dueCounts: true, collapseTime: 1200, newSpread: 0, timeLim: 0,
        ankilearn_learn: learn, ankilearn_activity: did == null ? col.meta.activity || {} : {}, quizki_rewards: did == null ? col.meta.rewards || [] : [],
        quizki_layout: did == null ? col.meta.layout || {} : {} }),
      JSON.stringify(models), JSON.stringify(decks), JSON.stringify({ 1: DCONF }), "{}"]);

    const media = new Set();
    for (const m of nts) mediaRefs(m.css || "", media);
    const insN = db.prepare("insert into notes values (?,?,?,?,-1,?,?,?,?,0,'')");
    for (const n of notes) {
      const m = col.notetypes.get(n.mid);
      const sfld = Render.plain(n.flds[m?.sortf || 0] || "");
      insN.run([n.id, n.guid, n.mid, Math.floor((n.mod || now) / 1000), n.tags.length ? ` ${n.tags.join(" ")} ` : "", n.flds.join("\x1f"), sfld, await sha1Int(Render.plain(n.flds[0] || ""))]);
      n.flds.forEach(f => mediaRefs(f, media));
    }
    insN.free();
    const insC = db.prepare("insert into cards values (?,?,?,?,?,-1,?,?,?,?,?,?,?,?,0,0,0,'')");
    let pos = 1;
    for (const c of cards.sort((a, b) => (a.type === 0 && b.type === 0 ? a.due - b.due : 0))) {
      if (withSched) insC.run([c.id, c.nid, c.did, c.ord, Math.floor((c.mod || now) / 1000), c.type, c.queue, c.due, c.ivl || 0, c.factor || 0, c.reps || 0, c.lapses || 0, c.left || 0]);
      else insC.run([c.id, c.nid, c.did, c.ord, Math.floor(now / 1000), 0, c.queue === -1 ? -1 : 0, pos++, 0, 0, 0, 0, 0]);
    }
    insC.free();
    if (withSched) {
      const cids = new Set(cards.map(c => c.id));
      const insR = db.prepare("insert into revlog values (?,?,-1,?,?,?,?,?,?)");
      for (const r of col.revlog) if (cids.has(r.cid)) insR.run([r.id, r.cid, r.ease, r.ivl, r.lastIvl, r.factor, r.time, r.type]);
      insR.free();
    }
    const bytes = db.export();
    db.close();

    const zip = new JSZip();
    zip.file("collection.anki2", bytes);
    const map = {};
    let i = 0;
    for (const name of media) {
      let decoded = name;
      try { decoded = decodeURIComponent(name); } catch (e) {}
      const rec = (await Store.mediaGet(name)) || (await Store.mediaGet(decoded));
      if (!rec) continue;
      zip.file(String(i), rec.blob);
      map[i++] = rec.name;
    }
    zip.file("media", JSON.stringify(map));
    // a full backup also carries Quizki's progress, in a form the desktop app can match up by deck name / note guid
    if (did == null) zip.file("quizki.json", JSON.stringify(progress()));
    return zip.generateAsync({ type: "blob", compression: "DEFLATE", compressionOptions: { level: 6 } });
  }

  /** Quizki's own progress (Learn, study days, landscapes), with deck names and note guids so another device can
      match it up even where its ids differ. Small: it's what a device transfer sends first. */
  function progress() {
    const col = Store.col;
    const learn = col.meta.learn || {}, deckNames = {}, cardKeys = {};
    for (const [k, st] of Object.entries(learn)) {
      const d = col.decks.get(+k);
      if (d) deckNames[k] = d.name;
      for (const cid of Object.keys((st && st.levels) || {})) {
        const c = col.cards.get(+cid), n = c && col.notes.get(c.nid);
        if (n) cardKeys[cid] = [n.guid, c.ord];
      }
    }
    return { v: 1, learn, deckNames, cardKeys, activity: col.meta.activity || {}, rewards: col.meta.rewards || [], layout: col.meta.layout || {} };
  }

  /** Fold progress() from another device in; nothing here is lost. Learn levels for decks or cards this device
      doesn't have yet are skipped (they come along again with the decks). */
  function mergeProgress(x, E) {
    const col = Store.col;
    if (!x || typeof x !== "object") throw E.httpError(400, "That isn't Quizki progress.");
    if (x.activity && typeof x.activity === "object") {
      const act = { ...(col.meta.activity || {}) };
      for (const [k, v] of Object.entries(x.activity)) if (/^\d{4}-\d\d-\d\d$/.test(k)) act[k] = Math.max(act[k] || 0, +v || 0);
      Store.putMeta("activity", act);
    }
    if (Array.isArray(x.rewards) && x.rewards.length) {
      const items = (col.meta.rewards || []).slice(), have = new Set(items.map(r => r.id));
      for (const r of x.rewards)
        if (r && ["tree", "animal", "gust", "xp"].includes(r.kind) && typeof r.type === "string" && r.type.length <= 16 && !have.has(r.id)) {
          have.add(r.id); items.push({ kind: r.kind, type: r.type, streak: +r.streak || 0, date: String(r.date || "").slice(0, 10), id: String(r.id || Math.random()) });
        }
      items.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
      Store.putMeta("rewards", E.trimRewards(items));
    }
    if (x.layout && typeof x.layout === "object") {
      try { Store.putMeta("layout", E.cleanLayout({ ...x.layout, ...(col.meta.layout || {}) })); } catch (e) {}
    }
    let learned = 0;
    if (x.learn && typeof x.learn === "object") {
      const learn = { ...(col.meta.learn || {}) }, names = x.deckNames || {}, keys = x.cardKeys || {};
      const size = s => Object.keys((s && s.levels) || {}).length;
      const deckByName = new Map([...col.decks.values()].map(d => [d.name, d.id]));
      const nidByGuid = new Map([...col.notes.values()].map(n => [n.guid, n.id]));
      const cardByKey = new Map([...col.cards.values()].map(c => [`${c.nid}:${c.ord}`, c.id]));
      for (const [k, v] of Object.entries(x.learn)) {
        if (!v || typeof v !== "object") continue;
        const local = deckByName.get(names[k]) ?? (col.decks.has(+k) && !names[k] ? +k : null);
        if (local == null) continue;
        const levels = {};
        for (const [cid, lv] of Object.entries(v.levels || {})) {
          const key = keys[cid], nid = Array.isArray(key) ? nidByGuid.get(key[0]) : null;
          const n = nid != null ? cardByKey.get(`${nid}:${key[1]}`) : !key && col.cards.has(+cid) ? +cid : null;
          if (n != null) levels[n] = lv;
        }
        const st = { ...v, levels };
        if (size(st) > size(learn[local])) { learn[local] = st; learned++; }
      }
      Store.putMeta("learn", learn);
    }
    return { ok: true, learned };
  }

  return { importApkg, exportApkg, mimeOf, progress, mergeProgress };
})();

if (typeof module !== "undefined") module.exports = Apkg;
