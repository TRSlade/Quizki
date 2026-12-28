/* Quizki for the web: this service worker stands in for the desktop app's Python server.
   It answers the page's api/ and media/ requests from the browser's own storage, and keeps
   a copy of the app's files so Quizki opens offline. */
"use strict";

const VERSION = "__VERSION__";           // replaced by web/build_site.py
const SHELL = __SHELL__;                 // app files, filled in by web/build_site.py
const CACHE = "quizki-shell-" + VERSION;

importScripts("vendor/sql-wasm.js", "vendor/jszip.min.js", "vendor/fzstd.js",
  "engine/store.js", "engine/render.js", "engine/sched.js", "engine/apkg.js", "engine/engine.js", "engine/cloud.js");

const BASE = self.registration.scope; // e.g. https://user.github.io/Quizki/

self.addEventListener("install", e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", e => {
  e.waitUntil((async () => {
    for (const k of await caches.keys()) if (k.startsWith("quizki-shell-") && k !== CACHE) await caches.delete(k);
    await self.clients.claim();
  })());
});

/* ---------------------------------------------------------------- request routing */
const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json" } });

let queue = Promise.resolve();
/** Run requests one at a time so changes never interleave. */
function serial(fn) {
  const run = queue.then(fn, fn);
  queue = run.catch(() => {});
  return run;
}

self.addEventListener("fetch", e => {
  const url = new URL(e.request.url);
  if (url.origin !== location.origin || !url.href.startsWith(BASE)) return;
  const path = url.href.slice(BASE.length).split(/[?#]/)[0];
  if (path.startsWith("api/")) e.respondWith(serial(() => api(e.request, path.slice(4), url)));
  else if (path.startsWith("media/")) e.respondWith(media(decodeURIComponent(path.slice(6))));
  else if (e.request.method === "GET") e.respondWith(shell(e.request, path));
});

async function shell(req, path) {
  const cache = await caches.open(CACHE);
  const hit = await cache.match(path === "" ? BASE : req, { ignoreSearch: true });
  if (hit) return hit;
  try { return await fetch(req); }
  catch (err) { return (await cache.match(BASE)) || Response.error(); }
}

async function media(name) {
  const rec = await Store.mediaGet(name);
  if (!rec) return new Response("Not found", { status: 404 });
  return new Response(rec.blob, { headers: { "Content-Type": rec.blob.type || Apkg.mimeOf(name), "Cache-Control": "no-cache" } });
}

/* ---------------------------------------------------------------- the API */
async function api(req, path, url) {
  try {
    await Engine.ready();
    const out = await route(req, path, url);
    await Store.flush();
    return out instanceof Response ? out : json(out);
  } catch (err) {
    Store.discard();
    console.error(err);
    return json({ error: err.message || String(err) }, err.status || 500);
  }
}

const body = async req => { try { return await req.json(); } catch (e) { return {}; } };

async function route(req, path, url) {
  const m = req.method;
  let p;
  const is = (method, re) => m === method && (p = path.match(re));

  if (is("GET", /^decks$/)) return { decks: Engine.deckList(), stats: Engine.stats() };
  if (is("POST", /^decks$/)) {
    const b = await body(req);
    const id = Engine.createDeck(b.name || "");
    for (const c of b.cards || []) {
      const f = (c.front || "").trim(), k = (c.back || "").trim();
      if (f || k) Engine.addNote(id, f, k, !!b.reversed);
    }
    return { id };
  }
  if (is("PATCH", /^decks\/(\d+)$/)) { Engine.renameDeck(+p[1], (await body(req)).name || ""); return { ok: true }; }
  if (is("DELETE", /^decks\/(\d+)$/)) { Engine.deleteDeck(+p[1]); return { ok: true }; }
  if (is("GET", /^decks\/(\d+)\/notes$/)) return { notes: Engine.deckNotes(+p[1], url.searchParams.get("q") || "") };
  if (is("POST", /^decks\/(\d+)\/notes$/)) {
    const b = await body(req);
    const ids = (b.cards || []).filter(c => (c.front || "").trim() || (c.back || "").trim())
      .map(c => Engine.addNote(+p[1], c.front || "", c.back || "", !!b.reversed));
    return { ids };
  }
  if (is("PUT", /^notes\/(\d+)$/)) { const b = await body(req); Engine.updateNote(+p[1], b.fields || [], b.tags); return { ok: true }; }
  if (is("PUT", /^notes\/(\d+)\/star$/)) { Engine.setStar(+p[1], !!(await body(req)).starred); return { ok: true }; }
  if (is("DELETE", /^notes\/(\d+)$/)) { Engine.deleteNote(+p[1]); return { ok: true }; }
  if (is("GET", /^decks\/(\d+)\/items$/)) return { items: Engine.studyItems(+p[1]), learn: Engine.learnState(+p[1]) };
  if (is("GET", /^notetype\.css$/))
    return new Response(Render.notetypeCss(Engine.notetypes(), BASE), { headers: { "Content-Type": "text/css", "Cache-Control": "no-store" } });
  if (is("PUT", /^decks\/(\d+)\/learn$/)) { const b = await body(req); Engine.saveLearn(+p[1], b.state || {}, +b.answered || 0); return { ok: true }; }
  if (is("PUT", /^layout$/)) return { ok: true, count: Engine.saveLayout((await body(req)).layout) };
  if (is("POST", /^rewards$/)) { const b = await body(req); return { ok: true, count: Engine.addReward(b.kind, b.type, b.streak) }; }
  if (is("POST", /^activity$/)) { Engine.logActivity(+(await body(req)).count || 1); return { ok: true }; }
  if (is("GET", /^decks\/(\d+)\/review$/)) return Engine.nextReview(+p[1]);
  if (is("POST", /^review\/answer$/)) { const b = await body(req); Engine.answerReview(+b.id, +b.rating); return { ok: true }; }
  if (is("POST", /^undo$/)) { Engine.undo(); return { ok: true }; }
  if (is("GET", /^stats$/)) return Engine.stats();
  if (is("GET", /^settings$/)) {
    let usage = null;
    try { const est = await navigator.storage.estimate(); usage = est.usage; } catch (e) {}
    return { web: true, dailyGoal: Store.col.meta.dailyGoal || 30, collection: "", syncUser: null, usage };
  }
  if (is("PUT", /^settings$/)) {
    const b = await body(req);
    if ("dailyGoal" in b) Store.putMeta("dailyGoal", Math.max(1, parseInt(b.dailyGoal, 10) || 30));
    return { ok: true };
  }
  if (is("GET", /^progress$/)) return Apkg.progress();
  if (is("POST", /^progress$/)) return Apkg.mergeProgress(await body(req), Engine);
  if (is("GET", /^profile$/)) return Cloud.status();
  if (is("POST", /^profile\/link$/)) { const b = await body(req); return Cloud.link(String(b.code || ""), String(b.name || ""), b.replace === true); }
  if (is("POST", /^profile\/unlink$/)) return Cloud.unlink();
  if (is("POST", /^profile\/collect$/)) return Cloud.collect(!!(await body(req)).pull);
  if (is("POST", /^profile\/apply$/)) return Cloud.apply(await body(req));
  if (is("POST", /^import$/)) {
    const fd = await req.formData(), f = fd.get("file");
    const name = (f && f.name || "").toLowerCase();
    if (!f) throw Engine.httpError(400, "Pick a file first.");
    if (name.endsWith(".colpkg")) throw Engine.httpError(400, "Whole-collection backups (.colpkg) can't be merged. In Anki, export decks as .apkg instead.");
    if (!name.endsWith(".apkg")) throw Engine.httpError(400, "Please choose an .apkg file exported from Anki.");
    return Apkg.importApkg(await f.arrayBuffer(), Engine, BASE, { shared: fd.get("shared") === "1" });
  }
  if (is("GET", /^decks\/(\d+)\/export$/) || is("GET", /^export$/)) {
    const did = p[1] ? +p[1] : null;
    const name = did ? Store.col.decks.get(did)?.name.replace(/::/g, " - ") : `Quizki backup ${Sched.dayKey(Date.now())}`;
    const safe = (name || "deck").replace(/[^\w \-]/g, "").trim() || "deck";
    const blob = await Apkg.exportApkg(did, url.searchParams.get("scheduling") !== "0", Engine, BASE);
    if (!did) Store.putMeta("lastBackup", Date.now());
    return new Response(blob, { headers: { "Content-Type": "application/octet-stream", "Content-Disposition": `attachment; filename="${safe}.apkg"` } });
  }
  if (is("POST", /^media$/)) {
    const f = (await req.formData()).get("file");
    const name = await Engine.saveMedia(f.name, f);
    return { name, url: "media/" + encodeURIComponent(name) };
  }
  if (m === "POST" && path.startsWith("sync")) return { status: "error", message: "AnkiWeb sync is only in the desktop app." };
  throw Engine.httpError(404, "Unknown request: " + path);
}
