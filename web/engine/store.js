/* Storage for the browser version: everything lives in this browser's IndexedDB.
   The whole collection (minus media files) is held in memory and changes are written
   back at the end of each request. Media files are read from IndexedDB on demand. */
"use strict";

const Store = (() => {
  const DB_NAME = "quizki", DB_VERSION = 1;
  const STORES = ["meta", "notetypes", "decks", "notes", "cards", "revlog", "media"];
  let dbp = null;

  function openDb() {
    if (dbp) return dbp;
    dbp = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains("meta")) db.createObjectStore("meta");
        for (const s of ["notetypes", "decks", "notes", "cards", "revlog"])
          if (!db.objectStoreNames.contains(s)) db.createObjectStore(s, { keyPath: "id" });
        if (!db.objectStoreNames.contains("media")) db.createObjectStore("media", { keyPath: "name" });
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => { dbp = null; reject(req.error); };
      req.onblocked = () => reject(new Error("Close other Quizki tabs and reload."));
    });
    return dbp;
  }

  const done = tx => new Promise((res, rej) => { tx.oncomplete = res; tx.onerror = () => rej(tx.error); tx.onabort = () => rej(tx.error || new Error("Saving failed")); });
  const reqP = r => new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });

  async function getAll(store) {
    const db = await openDb();
    return reqP(db.transaction(store).objectStore(store).getAll());
  }

  /* ---------------------------------------------------------------- the in-memory collection */
  const col = {
    meta: {},
    notetypes: new Map(), decks: new Map(), notes: new Map(), cards: new Map(),
    revlog: [],            // sorted by id
    cardsOfNote: new Map(), // nid -> Set(cid)
  };
  let loaded = null;
  let pending = []; // [store, "put"|"del", value|key]

  function index(c) {
    if (!col.cardsOfNote.has(c.nid)) col.cardsOfNote.set(c.nid, new Set());
    col.cardsOfNote.get(c.nid).add(c.id);
  }

  async function load() {
    if (loaded) return loaded;
    loaded = (async () => {
      const db = await openDb();
      const tx = db.transaction(["meta", "notetypes", "decks", "notes", "cards", "revlog"]);
      const metaStore = tx.objectStore("meta");
      const [keys, vals] = await Promise.all([reqP(metaStore.getAllKeys()), reqP(metaStore.getAll())]);
      const [nts, decks, notes, cards, revlog] = await Promise.all(
        ["notetypes", "decks", "notes", "cards", "revlog"].map(s => reqP(tx.objectStore(s).getAll())));
      keys.forEach((k, i) => (col.meta[k] = vals[i]));
      nts.forEach(x => col.notetypes.set(x.id, x));
      decks.forEach(x => col.decks.set(x.id, x));
      notes.forEach(x => col.notes.set(x.id, x));
      cards.forEach(x => { col.cards.set(x.id, x); index(x); });
      col.revlog = revlog.sort((a, b) => a.id - b.id);
      return col;
    })().catch(e => { loaded = null; throw e; });
    return loaded;
  }

  /* ---------------------------------------------------------------- changes */
  function putMeta(key, value) { col.meta[key] = value; pending.push(["meta", "putk", key, value]); }
  function put(store, obj) {
    const map = col[store];
    if (store === "cards") { map.set(obj.id, obj); index(obj); }
    else if (store === "revlog") { col.revlog.push(obj); if (col.revlog.length > 1 && col.revlog[col.revlog.length - 2].id > obj.id) col.revlog.sort((a, b) => a.id - b.id); }
    else map.set(obj.id, obj);
    pending.push([store, "put", obj]);
  }
  /** mark an object already in memory as changed */
  function touch(store, obj) { pending.push([store, "put", obj]); }
  function del(store, id) {
    if (store === "cards") {
      const c = col.cards.get(id);
      if (c) { col.cards.delete(id); col.cardsOfNote.get(c.nid)?.delete(id); }
    } else if (store === "revlog") {
      const i = col.revlog.findIndex(r => r.id === id);
      if (i >= 0) col.revlog.splice(i, 1);
    } else if (store === "notes") { col.notes.delete(id); col.cardsOfNote.delete(id); }
    else col[store].delete(id);
    pending.push([store, "del", id]);
  }

  async function flush() {
    if (!pending.length) return;
    const ops = pending;
    pending = [];
    const db = await openDb();
    const tx = db.transaction(["meta", "notetypes", "decks", "notes", "cards", "revlog"], "readwrite");
    for (const [store, op, a, b] of ops) {
      const os = tx.objectStore(store);
      if (op === "putk") os.put(b, a);
      else if (op === "put") os.put(a);
      else os.delete(a);
    }
    try { await done(tx); }
    catch (e) { loaded = null; throw e; } // memory and disk may disagree now: reload next time
  }

  /** Throw away unsaved changes (after a failed request) by reloading from disk. */
  function discard() {
    if (!pending.length) return;
    pending = [];
    for (const k of Object.keys(col.meta)) delete col.meta[k];
    ["notetypes", "decks", "notes", "cards", "cardsOfNote"].forEach(k => col[k].clear());
    col.revlog = [];
    loaded = null;
  }

  /* ---------------------------------------------------------------- media */
  async function mediaGet(name) {
    const db = await openDb();
    return reqP(db.transaction("media").objectStore("media").get(name));
  }
  async function mediaPut(items) { // [{name, blob}]
    const db = await openDb();
    const tx = db.transaction("media", "readwrite");
    for (const it of items) tx.objectStore("media").put(it);
    return done(tx);
  }
  async function mediaNames() {
    const db = await openDb();
    return reqP(db.transaction("media").objectStore("media").getAllKeys());
  }

  /* ---------------------------------------------------------------- ids */
  function newId(taken) {
    let id = Math.max(Date.now(), (col.meta.lastId || 0) + 1);
    while (taken && taken.has(id)) id++;
    col.meta.lastId = id;
    pending.push(["meta", "putk", "lastId", id]);
    return id;
  }

  return { load, col, put, putMeta, touch, del, flush, discard, newId, mediaGet, mediaPut, mediaNames, getAll };
})();

if (typeof module !== "undefined") module.exports = Store;
