/* The browser version's "server": answers the same /api requests as quizki/server.py,
   using Store (IndexedDB), Render, Sched and Apkg instead of Anki's Python engine. */
"use strict";

const Engine = (() => {
  const col = Store.col;
  const NEW_GUID_CHARS = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789!#$%&()*+,-./:;<=>?@[]^_`{|}~";
  const guid = () => Array.from(crypto.getRandomValues(new Uint8Array(10)), b => NEW_GUID_CHARS[b % NEW_GUID_CHARS.length]).join("");

  let undoStack = [];
  const shownAt = new Map();

  /* ---------------------------------------------------------------- setup */
  const BASIC_CSS = ".card {\n    font-family: arial;\n    font-size: 20px;\n    line-height: 1.5;\n    text-align: center;\n    color: black;\n    background-color: white;\n}\n";
  const CLOZE_CSS = BASIC_CSS + "\n.cloze {\n    font-weight: bold;\n    color: blue;\n}\n.nightMode .cloze {\n    color: lightblue;\n}\n";

  function stockNotetypes() {
    const base = Store.newId(col.notetypes);
    const flds = names => names.map((name, ord) => ({ name, ord }));
    const ans = "{{FrontSide}}\n\n<hr id=answer>\n\n";
    return [
      { id: base, name: "Basic", type: 0, css: BASIC_CSS, sortf: 0, flds: flds(["Front", "Back"]),
        tmpls: [{ name: "Card 1", ord: 0, qfmt: "{{Front}}", afmt: ans + "{{Back}}" }] },
      { id: base + 1, name: "Basic (and reversed card)", type: 0, css: BASIC_CSS, sortf: 0, flds: flds(["Front", "Back"]),
        tmpls: [{ name: "Card 1", ord: 0, qfmt: "{{Front}}", afmt: ans + "{{Back}}" }, { name: "Card 2", ord: 1, qfmt: "{{Back}}", afmt: ans + "{{Front}}" }] },
      { id: base + 2, name: "Cloze", type: 1, css: CLOZE_CSS, sortf: 0, flds: flds(["Text", "Back Extra"]),
        tmpls: [{ name: "Cloze", ord: 0, qfmt: "{{cloze:Text}}", afmt: "{{cloze:Text}}<br>\n{{Back Extra}}" }] },
    ];
  }

  async function ready() {
    await Store.load();
    if (!col.meta.crt) {
      Store.putMeta("crt", Sched.rolloverBefore(new Date()));
      Store.putMeta("nextPos", 1);
      Store.putMeta("dailyGoal", 30);
      Store.put("decks", { id: 1, name: "Default" });
      for (const nt of stockNotetypes()) Store.put("notetypes", { ...nt, mod: Date.now() });
      const did = createDeck("Welcome to Quizki");
      [
        ["Spaced repetition", "Reviewing material at growing intervals right before you'd forget it"],
        ["Active recall", "Pulling an answer from memory instead of re-reading it"],
        ["Learn mode", "Quizlet-style rounds: multiple choice first, then typing the answer"],
        ["Streak", "How many answers in a row you've gotten right"],
        ["Backups", "Your decks live in this browser. Use Settings → Download a backup now and then"],
        ["Ease", "How quickly a card's review interval grows when you remember it"],
      ].forEach(([f, b], i) => addNote(did, f, b, false, `qz-welcome-${i}`)); // fixed ids: restoring a backup won't duplicate them
      await Store.flush();
    }
  }

  /* ---------------------------------------------------------------- decks */
  const deckByName = name => { const l = name.toLowerCase(); return [...col.decks.values()].find(d => d.name.toLowerCase() === l); };

  /** id of the deck with this name, creating it (and its parents) if needed. */
  function ensureDeck(name, preferId) {
    name = name.split("::").map(s => s.trim()).filter(Boolean).join("::") || "Default";
    const have = deckByName(name);
    if (have) return have.id;
    if (name.includes("::")) ensureDeck(name.slice(0, name.lastIndexOf("::")));
    const id = preferId && !col.decks.has(preferId) ? preferId : Store.newId(col.decks);
    Store.put("decks", { id, name });
    return id;
  }
  const createDeck = name => ensureDeck((name || "").trim() || "Untitled");

  function deckAndChildren(did) {
    const d = col.decks.get(+did);
    if (!d) throw httpError(404, "That deck doesn't exist anymore.");
    const pre = d.name.toLowerCase() + "::";
    return new Set([...col.decks.values()].filter(x => x.id === d.id || x.name.toLowerCase().startsWith(pre)).map(x => x.id));
  }

  function ancestors(did) { // the deck and every parent
    const d = col.decks.get(did);
    const out = [did];
    if (!d) return out;
    let name = d.name;
    while (name.includes("::")) { name = name.slice(0, name.lastIndexOf("::")); const p = deckByName(name); if (p) out.push(p.id); }
    return out;
  }

  function renameDeck(did, name) {
    const d = col.decks.get(+did);
    if (!d) throw httpError(404, "That deck doesn't exist anymore.");
    name = name.split("::").map(s => s.trim()).filter(Boolean).join("::");
    if (!name) throw httpError(400, "Give the deck a name.");
    const other = deckByName(name);
    if (other && other.id !== d.id) throw httpError(400, "A deck with that name already exists.");
    const old = d.name, pre = old.toLowerCase() + "::";
    for (const x of col.decks.values()) {
      if (x.id === d.id) x.name = name;
      else if (x.name.toLowerCase().startsWith(pre)) x.name = name + x.name.slice(old.length);
      else continue;
      Store.touch("decks", x);
    }
    if (name.includes("::")) ensureDeck(name.slice(0, name.lastIndexOf("::")));
  }

  function deleteDeck(did) {
    const ids = deckAndChildren(did);
    const touched = new Set();
    for (const c of [...col.cards.values()]) if (ids.has(c.did)) { touched.add(c.nid); Store.del("cards", c.id); }
    for (const nid of touched) if (!col.cardsOfNote.get(nid)?.size) Store.del("notes", nid);
    for (const id of ids) if (id !== 1) Store.del("decks", id);
    const learn = { ...(col.meta.learn || {}) };
    ids.forEach(id => delete learn[id]);
    Store.putMeta("learn", learn);
  }

  /* ---------------------------------------------------------------- daily limits */
  function daily() {
    const t = Sched.today(col.meta.crt);
    let d = col.meta.daily;
    if (!d || d.day !== t) { d = { day: t, newDone: {}, revDone: {} }; Store.putMeta("daily", d); }
    return d;
  }

  function counts(ids, did) {
    const t = Sched.today(col.meta.crt), now = Sched.nowSecs(), cutoff = Sched.dayCutoff(col.meta.crt);
    let n = 0, l = 0, r = 0;
    for (const c of col.cards.values()) {
      if (!ids.has(c.did)) continue;
      if (c.queue === 0) n++;
      else if (c.queue === 1 && c.due < cutoff) l++;
      else if (c.queue === 3 && c.due <= t) l++;
      else if (c.queue === 2 && c.due <= t) r++;
    }
    const d = daily();
    return {
      new: Math.min(n, Math.max(0, Sched.CONF.newPerDay - (d.newDone[did] || 0))),
      learn: l,
      review: Math.min(r, Math.max(0, Sched.CONF.revPerDay - (d.revDone[did] || 0))),
    };
  }

  function deckList() {
    const decks = [...col.decks.values()].sort((a, b) => {
      const pa = a.name.toLowerCase().split("::"), pb = b.name.toLowerCase().split("::");
      for (let i = 0; i < Math.min(pa.length, pb.length); i++) if (pa[i] !== pb[i]) return pa[i] < pb[i] ? -1 : 1;
      return pa.length - pb.length;
    });
    const totals = new Map();
    for (const c of col.cards.values()) totals.set(c.did, (totals.get(c.did) || 0) + 1);
    const learn = col.meta.learn || {};
    const out = decks.map(d => {
      const ids = deckAndChildren(d.id);
      let total = 0;
      ids.forEach(id => (total += totals.get(id) || 0));
      const lv = learn[d.id]?.levels || {};
      return {
        id: d.id, name: d.name, short: d.name.split("::").pop(), depth: d.name.split("::").length - 1,
        ...counts(ids, d.id), total, mastered: Object.values(lv).filter(v => v >= 2).length, filtered: false,
      };
    });
    return out.filter(d => !(d.id === 1 && d.total === 0 && out.length > 1));
  }

  /* ---------------------------------------------------------------- notes */
  function notetypeByName(name) { return [...col.notetypes.values()].find(m => m.name === name); }

  function basicNotetype(reversed) {
    const m = notetypeByName(reversed ? "Basic (and reversed card)" : "Basic");
    if (m) return m;
    const alt = [...col.notetypes.values()].find(x => x.type === 0 && x.flds.length >= 2 && (x.tmpls.length > 1) === !!reversed);
    if (alt) return alt;
    const nt = stockNotetypes()[reversed ? 1 : 0];
    Store.put("notetypes", { ...nt, mod: Date.now() });
    return nt;
  }

  function addCards(note, nt, did) {
    const have = new Set([...(col.cardsOfNote.get(note.id) || [])].map(id => col.cards.get(id)?.ord));
    const deck = did ?? col.cards.get([...(col.cardsOfNote.get(note.id) || [])][0])?.did ?? 1;
    for (const ord of Render.cardOrds(note, nt)) {
      if (have.has(ord)) continue;
      const pos = col.meta.nextPos || 1;
      Store.putMeta("nextPos", pos + 1);
      Store.put("cards", { id: Store.newId(col.cards), nid: note.id, did: deck, ord, type: 0, queue: 0, due: pos, ivl: 0, factor: 0, reps: 0, lapses: 0, left: 0, mod: Date.now() });
    }
  }

  function addNote(did, front, back, reversed = false, fixedGuid = null) {
    if (!col.decks.has(+did)) throw httpError(404, "That deck doesn't exist anymore.");
    const nt = basicNotetype(reversed);
    const flds = nt.flds.map((f, i) => (i === 0 ? front : i === 1 ? back : ""));
    const note = { id: Store.newId(col.notes), guid: fixedGuid || guid(), mid: nt.id, mod: Math.floor(Date.now() / 1000), tags: [], flds };
    Store.put("notes", note);
    addCards(note, nt, +did);
    return note.id;
  }

  function deckNotes(did, q) {
    const ids = deckAndChildren(did);
    const nids = new Set();
    for (const c of col.cards.values()) if (ids.has(c.did)) nids.add(c.nid);
    const words = (q || "").toLowerCase().split(/\s+/).filter(Boolean);
    const out = [];
    for (const nid of [...nids].sort((a, b) => a - b)) {
      const n = col.notes.get(nid), m = n && col.notetypes.get(n.mid);
      if (!m) continue;
      if (words.length) {
        const text = (Render.plain(n.flds.join(" ")) + " " + n.tags.join(" ")).toLowerCase();
        if (!words.every(w => text.includes(w))) continue;
      }
      out.push({ id: n.id, type: m.name, fieldNames: m.flds.map(f => f.name), fields: n.flds.slice(), tags: n.tags.join(" "), cloze: m.type === 1, mid: m.id });
      if (out.length >= 3000) break;
    }
    return out;
  }

  function updateNote(nid, fields, tags) {
    const n = col.notes.get(+nid);
    if (!n) throw httpError(404, "That card doesn't exist anymore.");
    fields.slice(0, n.flds.length).forEach((v, i) => (n.flds[i] = v));
    if (tags != null) n.tags = String(tags).split(/\s+/).filter(Boolean);
    n.mod = Math.floor(Date.now() / 1000);
    Store.touch("notes", n);
    addCards(n, col.notetypes.get(n.mid)); // e.g. a new cloze number
  }

  /** Star a note for "study starred only": Anki's own "marked" tag, so it travels with backups. */
  function setStar(nid, starred) {
    const n = col.notes.get(+nid);
    if (!n) throw httpError(404, "That card doesn't exist anymore.");
    const tags = n.tags.filter(t => t.toLowerCase() !== "marked");
    n.tags = starred ? [...tags, "marked"] : tags;
    n.mod = Math.floor(Date.now() / 1000);
    Store.touch("notes", n);
  }

  function deleteNote(nid) {
    for (const cid of [...(col.cardsOfNote.get(+nid) || [])]) Store.del("cards", cid);
    Store.del("notes", +nid);
  }

  /* ---------------------------------------------------------------- rendering */
  function rendered(c) {
    const n = col.notes.get(c.nid), m = n && col.notetypes.get(n.mid);
    if (!m) return { question: "", answer: "", back: "", mid: 0 };
    return Render.card(c, n, m, col.decks.get(c.did)?.name || "");
  }

  function studyItems(did) {
    const ids = deckAndChildren(did);
    const out = [];
    for (const c of col.cards.values()) {
      if (!ids.has(c.did)) continue;
      const r = rendered(c);
      const note = col.notes.get(c.nid), deck = col.decks.get(c.did);
      out.push({ id: c.id, front: r.question, back: r.back, frontText: Render.plain(r.question), backText: Render.plain(r.back), mid: r.mid,
        tags: note ? note.tags.slice() : [], deck: deck ? deck.name : "",
        nid: c.nid, starred: !!note && note.tags.some(t => t.toLowerCase() === "marked") }); // tags / subdeck: for "select all the ..." group questions
      if (out.length >= 2500) break;
    }
    return out;
  }

  /* ---------------------------------------------------------------- spaced review */
  function nextReview(did) {
    did = +did;
    const ids = deckAndChildren(did);
    const t = Sched.today(col.meta.crt), now = Sched.nowSecs();
    const lim = counts(ids, did);
    const learnNow = [], ahead = [], rev = [], fresh = [];
    let later = 0, nextDue = Infinity;
    for (const c of col.cards.values()) {
      if (!ids.has(c.did)) continue;
      if (c.queue === 1) {
        if (c.due <= now) learnNow.push(c);
        else if (c.due <= now + Sched.CONF.learnAhead) ahead.push(c);
        else if (c.due < Sched.dayCutoff(col.meta.crt)) { later++; nextDue = Math.min(nextDue, c.due); }
      } else if (c.queue === 3 && c.due <= t) learnNow.push(c);
      else if (c.queue === 2 && c.due <= t) rev.push(c);
      else if (c.queue === 0) fresh.push(c);
    }
    const byDue = (a, b) => a.due - b.due || a.id - b.id;
    learnNow.sort((a, b) => (a.queue === 1 ? a.due : 0) - (b.queue === 1 ? b.due : 0) || a.id - b.id);
    rev.sort(byDue); fresh.sort(byDue); ahead.sort(byDue);
    const revs = rev.slice(0, lim.review), news = fresh.slice(0, lim.new);
    // mix new cards in among the reviews, as Anki does by default
    let card = learnNow[0];
    if (!card && (revs.length || news.length)) {
      const every = news.length ? Math.max(1, Math.floor(revs.length / news.length)) : Infinity;
      const done = (daily().revDone[did] || 0) + (daily().newDone[did] || 0);
      card = (news.length && (!revs.length || done % (every + 1) === every)) ? news[0] : revs[0] || news[0];
    }
    if (!card) card = ahead[0];
    if (!card) return { done: true, learnRemaining: later, secsUntilNext: later ? nextDue - now : 0 };
    shownAt.set(card.id, Date.now());
    const r = rendered(card);
    return {
      done: false, id: card.id, question: r.question, answer: r.answer, mid: r.mid,
      counts: { new: lim.new, learn: learnNow.length + ahead.length, review: lim.review },
      queue: card.queue, labels: Sched.labels(card, col.meta.crt), canUndo: undoStack.length > 0,
    };
  }

  function answerReview(cid, rating) {
    const c = col.cards.get(+cid);
    if (!c) throw httpError(404, "That card doesn't exist anymore.");
    const before = { ...c };
    const dailyBefore = JSON.parse(JSON.stringify(daily()));
    const { card: n, revType } = Sched.next(c, rating, col.meta.crt);
    Object.assign(c, n, { mod: Date.now() });
    Store.touch("cards", c);
    const taken = Math.min(60000, Date.now() - (shownAt.get(c.id) || Date.now()));
    shownAt.delete(c.id);
    const rev = {
      id: Store.newId(new Set(col.revlog.map(r => r.id))), cid: c.id, ease: rating,
      ivl: c.queue === 2 ? c.ivl : -Math.max(1, (c.queue === 1 ? c.due - Sched.nowSecs() : 86400)),
      lastIvl: before.type === 2 ? before.ivl : -60, factor: c.factor, time: taken, type: revType,
    };
    Store.put("revlog", rev);
    const d = daily();
    const key = before.type === 0 ? "newDone" : before.type === 2 ? "revDone" : null;
    if (key) for (const id of ancestors(c.did)) d[key][id] = (d[key][id] || 0) + 1;
    Store.putMeta("daily", d);
    undoStack.push({ card: before, revId: rev.id, daily: dailyBefore });
    if (undoStack.length > 30) undoStack.shift();
  }

  function undo() {
    const u = undoStack.pop();
    if (!u) throw httpError(400, "Nothing to undo.");
    const c = col.cards.get(u.card.id);
    if (c) { Object.keys(c).forEach(k => delete c[k]); Object.assign(c, u.card); Store.touch("cards", c); }
    Store.del("revlog", u.revId);
    Store.putMeta("daily", u.daily);
  }

  /* ---------------------------------------------------------------- learn mode + activity */
  function logActivity(n) {
    const act = { ...(col.meta.activity || {}) };
    const k = Sched.dayKey(Date.now());
    act[k] = (act[k] || 0) + n;
    Store.putMeta("activity", act);
  }

  // forget the oldest streak log entries first, never trees / animals
  function trimRewards(items) {
    while (items.length > 5000) {
      // forget the oldest gusts first, then fold old sunshine together so none is lost
      const i = items.findIndex(r => r.kind === "gust");
      const xs = items.map((r, k) => r.kind === "xp" ? k : -1).filter(k => k >= 0);
      if (i < 0 && xs.length >= 2) { const [b] = items.splice(xs[1], 1); items[xs[0]] = { ...items[xs[0]], type: String((+items[xs[0]].type || 0) + (+b.type || 0)) }; }
      else items.splice(i < 0 ? 0 : i, 1);
    }
    return items;
  }

  function addReward(kind, type, streak) {
    if (!["tree", "animal", "gust", "xp"].includes(kind) || !type || String(type).length > 16) throw httpError(400, "That reward isn't valid.");
    const items = (col.meta.rewards || []).slice();
    items.push({ kind, type: String(type), streak: Math.max(0, +streak || 0), date: Sched.dayKey(Date.now()), id: `${Date.now()}-${items.length}-${Math.random().toString(36).slice(2, 7)}` });
    trimRewards(items);
    Store.putMeta("rewards", items);
    return items.length;
  }

  /** Where the user dragged landscape items: {"<landscape>:<item>": [x, y]}, clamped to the 800x260 scene. */
  function cleanLayout(layout) {
    if (!layout || typeof layout !== "object" || Array.isArray(layout)) throw httpError(400, "That layout isn't valid.");
    const out = {};
    for (const [k, v] of Object.entries(layout))
      if (/^\d{1,4}:[A-Za-z0-9_-]{1,48}$/.test(k) && Array.isArray(v) && v.length === 2 && v.every(n => typeof n === "number" && isFinite(n)))
        out[k] = [Math.round(Math.min(800, Math.max(0, v[0])) * 10) / 10, Math.round(Math.min(260, Math.max(0, v[1])) * 10) / 10];
    if (Object.keys(out).length > 6000) throw httpError(400, "That layout is too big.");
    return out;
  }
  function saveLayout(layout) {
    const clean = cleanLayout(layout);
    Store.putMeta("layout", clean);
    return Object.keys(clean).length;
  }

  function saveLearn(did, state, answered) {
    Store.putMeta("learn", { ...(col.meta.learn || {}), [did]: state || {} });
    if (answered) logActivity(answered);
  }

  /* ---------------------------------------------------------------- stats */
  function stats() {
    const days = {};
    const since = Date.now() - 400 * 86400 * 1000;
    for (let i = col.revlog.length - 1; i >= 0 && col.revlog[i].id > since; i--) {
      const k = Sched.dayKey(col.revlog[i].id);
      days[k] = (days[k] || 0) + 1;
    }
    for (const [k, v] of Object.entries(col.meta.activity || {})) days[k] = (days[k] || 0) + v;
    const todayKey = Sched.dayKey(Date.now());
    const shift = (key, n) => { const [y, m, d] = key.split("-").map(Number); const dt = new Date(y, m - 1, d + n, 12); return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, "0")}-${String(dt.getDate()).padStart(2, "0")}`; };
    let streak = 0, k = todayKey;
    if (!days[k]) k = shift(k, -1); // today isn't over yet; don't break the streak
    while (days[k]) { streak++; k = shift(k, -1); }
    let best = 0, run = 0;
    const keys = Object.keys(days).sort();
    if (keys.length) {
      for (let cur = keys[0], guard = 0; cur <= todayKey && guard < 5000; cur = shift(cur, 1), guard++) {
        run = days[cur] ? run + 1 : 0;
        best = Math.max(best, run);
      }
    }
    // nudge towards a backup: the decks only live in this browser
    const last = col.meta.lastBackup || 0;
    const backupDue = keys.length >= 3 && Date.now() - last > 14 * 86400 * 1000;
    return { days, streak, bestStreak: best, today: days[todayKey] || 0, todayDate: todayKey,
      dailyGoal: col.meta.dailyGoal || 30, totalCards: col.cards.size, totalNotes: col.notes.size, rewards: col.meta.rewards || [], layout: col.meta.layout || {}, backupDue, lastBackup: last || null };
  }

  /* ---------------------------------------------------------------- media */
  async function saveMedia(name, blob) {
    name = (name || "image.png").replace(/[\\/:*?"<>|]/g, "_");
    const existing = await Store.mediaGet(name);
    if (existing) {
      const dot = name.lastIndexOf(".");
      name = `${dot > 0 ? name.slice(0, dot) : name}-${Date.now().toString(36)}${dot > 0 ? name.slice(dot) : ""}`;
    }
    await Store.mediaPut([{ name, blob: new Blob([blob], { type: Apkg.mimeOf(name) }) }]);
    return name;
  }

  /* ---------------------------------------------------------------- errors */
  function httpError(status, message) { const e = new Error(message); e.status = status; return e; }

  return {
    ready, deckList, createDeck, renameDeck, deleteDeck, addNote, deckNotes, updateNote, deleteNote, studyItems,
    setStar, nextReview, answerReview, undo, clearUndo: () => { undoStack.length = 0; }, saveLearn, logActivity, addReward, trimRewards, saveLayout, cleanLayout, stats, saveMedia, ensureDeck, deckAndChildren, deckByName,
    httpError, notetypes: () => [...col.notetypes.values()],
    learnState: did => (col.meta.learn || {})[did] || {},
  };
})();

if (typeof module !== "undefined") module.exports = Engine;
