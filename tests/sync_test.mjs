/* Tests profile sync end to end: the real sync server (wrangler dev, local database), the web version's engine and
   the desktop app's, as separate devices sharing profiles. Needs Node 22+, and Python with requirements.txt.

     node tests/sync_test.mjs            Everything lives in a temporary folder; your own decks aren't touched. */
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import net from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const TMP = mkdtempSync(join(tmpdir(), "quizki-sync-"));
const WIN = process.platform === "win32";
const venv = join(ROOT, ".venv", WIN ? "Scripts/python.exe" : "bin/python");
const PYTHON = process.env.PYTHON || (existsSync(venv) ? venv : "python3");
const sleep = ms => new Promise(r => setTimeout(r, ms));
const freePort = () => new Promise(res => { const s = net.createServer().listen(0, "127.0.0.1", () => { const { port } = s.address(); s.close(() => res(port)); }); });

/* ---------------------------------------------------------------- processes */
const children = [];
function start(cmd, args, opts) {
  const c = spawn(cmd, args, { ...opts, stdio: ["ignore", "pipe", "pipe"] });
  c.log = ""; c.stdout.on("data", d => (c.log += d)); c.stderr.on("data", d => (c.log += d));
  children.push(c);
  return c;
}
function stopAll() {
  for (const c of children) if (c.exitCode === null) WIN ? spawnSync("taskkill", ["/pid", c.pid, "/t", "/f"]) : c.kill();
}
async function waitFor(url, child) {
  for (let i = 0; i < 300; i++) {
    if (child.exitCode !== null) break;
    try { await fetch(url); return; } catch (e) { await sleep(200); }
  }
  throw new Error(`${url} didn't start:\n${child.log}`);
}

let SERVER;
async function startServer() {
  const port = await freePort(), inspector = await freePort();
  const c = start("npx", ["--yes", "wrangler@4", "dev", "--local", "--port", port, "--inspector-port", inspector, "--persist-to", `"${join(TMP, "d1")}"`],
    { cwd: join(ROOT, "sync-server"), shell: true, env: { ...process.env, CI: "1", WRANGLER_SEND_METRICS: "false" } });
  SERVER = `http://127.0.0.1:${port}`;
  await waitFor(SERVER, c);
}
async function server(method, path, code, body) {
  const r = await fetch(SERVER + path, { method, headers: { Authorization: `Bearer ${code}`, "Content-Type": "application/json" }, body: body && JSON.stringify(body) });
  return { status: r.status, data: await r.json() };
}
const A32 = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const newCode = () => Array.from(crypto.getRandomValues(new Uint8Array(20)), b => A32[b & 31]).join("");
async function newProfile() { const code = newCode(); assert.equal((await server("POST", "/v1/profile", code, { name: "Test" })).status, 200); return code; }

/* ---------------------------------------------------------------- devices */
const CARDS = 6;
/** The web version's engine, in memory. */
function web() {
  const ctx = vm.createContext({ console, crypto, TextEncoder, TextDecoder, Blob, setTimeout });
  const run = f => vm.runInContext(readFileSync(join(ROOT, "web/engine", f), "utf8"), ctx, { filename: f });
  run("store.js"); vm.runInContext("Store.load = async () => Store.col; Store.flush = async () => {};", ctx);
  ["render.js", "sched.js", "apkg.js", "engine.js", "cloud.js"].forEach(run);
  const { Engine, Store, Cloud } = vm.runInContext("({ Engine, Store, Cloud })", ctx);
  const plain = x => JSON.parse(JSON.stringify(x));
  const deckId = () => [...Store.col.decks.values()].find(d => d.name === "Bio")?.id;
  const d = {
    Engine, Store,
    ready: () => Engine.ready(),
    addDeck(n = CARDS) { const id = Engine.createDeck("Bio"); for (let i = 0; i < n; i++) Engine.addNote(id, `q${i}`, `a${i}`, false, `guid${i}`); },
    dropDeck: () => Engine.deleteDeck(deckId()),
    cid: i => { const n = [...Store.col.notes.values()].find(x => x.guid === `guid${i}`); return [...Store.col.cardsOfNote.get(n.id)][0]; },
    link: async (code, replace) => Cloud.link(code, "Test", replace),
    collect: async pull => plain(Cloud.collect(pull)), apply: async b => Cloud.apply(plain(b)),
    learn: async () => plain(Engine.learnState(deckId())),
    saveLearn: async (st, n = 0) => Engine.saveLearn(deckId(), st, n),
    stats: async () => plain(Engine.stats()),
    reward: async (k, t) => Engine.addReward(k, t, 1), layout: async l => Engine.saveLayout(l),
    review: async rating => { const r = Engine.nextReview(deckId()); Engine.answerReview(r.id, rating); return r; },
    undo: async () => Engine.undo(),
    cards: async () => Object.fromEntries([...Store.col.cards.values()].filter(c => c.did === deckId()).map(c =>
      [Store.col.notes.get(c.nid).guid, { type: c.type, queue: c.queue, due: c.due > 1e9 ? c.due : c.type ? c.due - d.today() : 0, ivl: c.ivl, reps: c.reps }])),
    today: () => vm.runInContext("Sched.today(Store.col.meta.crt)", ctx),
  };
  return d;
}

const PY = `
import sys
sys.path.insert(0, sys.argv[1])
from flask import jsonify
from quizki.server import app, engine
did = engine.create_deck("Bio")
for i in range(${CARDS}):
    n = engine.col.new_note(engine.basic_notetype()); n.fields = [f"q{i}", f"a{i}"]; n.guid = f"guid{i}"; engine.col.add_note(n, did)
@app.get("/test")
def test():
    t = engine.col.sched.today
    rows = engine.col.db.all("select n.guid, c.id, c.type, c.queue, c.due, c.ivl, c.reps from cards c join notes n on n.id = c.nid where c.did = ?", did)
    return jsonify(did=did, cids={r[0]: r[1] for r in rows}, cards={r[0]: dict(type=r[2], queue=r[3], due=r[4] if r[4] > 1e9 else r[4] - t if r[2] else 0, ivl=r[5], reps=r[6]) for r in rows})
app.run(port=int(sys.argv[2]), threaded=True)
`;
/** The desktop app, through its own HTTP API. */
async function desktop(name) {
  const port = await freePort(), dir = join(TMP, name);
  const c = start(PYTHON, ["-c", PY, ROOT, String(port)], { env: { ...process.env, APPDATA: dir, HOME: dir, XDG_DATA_HOME: dir, QUIZKI_COLLECTION: join(dir, "c", "collection.anki2") } });
  const base = `http://127.0.0.1:${port}/`;
  await waitFor(base + "test", c);
  const api = async (method, path, body) => {
    const r = await fetch(base + path, { method, headers: { "Content-Type": "application/json" }, body: body && JSON.stringify(body) });
    const data = await r.json();
    if (!r.ok) throw new Error(`${path}: ${data.error}\n${c.log.slice(-2500)}`);
    return data;
  };
  const { did, cids } = await api("GET", "test");
  return {
    cid: i => cids[`guid${i}`],
    link: (code, replace) => api("POST", "api/profile/link", { code, name: "Test", replace }),
    collect: pull => api("POST", "api/profile/collect", { pull }), apply: b => api("POST", "api/profile/apply", b),
    learn: async () => (await api("GET", `api/decks/${did}/items`)).learn,
    saveLearn: (state, answered = 0) => api("PUT", `api/decks/${did}/learn`, { state, answered }),
    stats: () => api("GET", "api/stats"),
    reward: (kind, type) => api("POST", "api/rewards", { kind, type, streak: 1 }), layout: layout => api("PUT", "api/layout", { layout }),
    review: async rating => { const r = await api("GET", `api/decks/${did}/review`); await api("POST", "api/review/answer", { id: r.id, rating }); return r; },
    undo: () => api("POST", "api/undo", {}),
    cards: async () => (await api("GET", "test")).cards,
  };
}

/** What static/profile.js does. Returns how many records went up and how many things changed here. */
async function sync(d, code, pull = true) {
  let sent = 0, changed = 0;
  for (let i = 0; i < 100; i++) {
    const c = await d.collect(pull);
    changed += c.changed;
    if (!pull && (c.fresh || !c.changes.length)) return { sent, changed };
    const { status, data: r } = await server("POST", "/v1/sync", code, { dev: c.dev, cursor: c.cursor, changes: c.changes, pull });
    assert.equal(status, 200, JSON.stringify(r));
    sent += c.changes.length;
    changed += (await d.apply({ dev: c.dev, sent: c.changes.map(x => [x[0], x[2]]), records: pull ? r.records : [], cursor: pull ? r.cursor : null, done: pull && !r.more })).changed;
    if (!c.more && !(pull && (r.more || c.fresh))) { await sleep(3); return { sent, changed }; }
  }
  throw new Error("Sync never finished");
}
const levels = async d => { const lv = (await d.learn()).levels || {}, out = {}; for (let i = 0; i < CARDS; i++) if (d.cid(i) in lv) out[i] = lv[d.cid(i)]; return out; };
const mk = (d, o) => Object.fromEntries(Object.entries(o).map(([i, v]) => [d.cid(+i), v]));

/* ---------------------------------------------------------------- scenarios */
/** Two devices, whichever kinds they are, taking turns. */
async function takingTurns(a, b) {
  const code = await newProfile();
  const settle = async () => { await sync(a, code); await sync(b, code); await sync(a, code); };
  const quiet = async () => { for (const d of [a, b]) assert.deepEqual(await sync(d, code), { sent: 0, changed: 0 }, "nothing left to sync"); };
  const today = (await a.stats()).today;
  await a.saveLearn({ levels: mk(a, { 0: 1, 1: 2 }), opts: { types: "mixed", dir: "front" }, rounds: 3 }, 20);
  await b.saveLearn({ levels: mk(b, { 0: 2, 2: 1 }) }, 0);
  await a.link(code); await b.link(code);
  await settle();
  assert.deepEqual(await levels(a), { 0: 2, 1: 2, 2: 1 }, "first sync keeps the higher level");
  assert.deepEqual(await levels(b), { 0: 2, 1: 2, 2: 1 });
  assert.equal((await b.learn()).rounds, 3);
  assert.equal((await b.stats()).today, today + 20);
  await quiet();

  // same cards, further along; and both studied today
  await b.saveLearn({ ...(await b.learn()), levels: mk(b, { 0: 2, 1: 2, 2: 2 }) }, 15);
  await a.saveLearn(await a.learn(), 5);
  await settle();
  assert.deepEqual(await levels(a), { 0: 2, 1: 2, 2: 2 });
  for (const d of [a, b]) assert.equal((await d.stats()).today, today + 40, "cards studied add up across devices");
  await quiet();

  // spaced review: schedule and history
  for (const r of [4, 3, 1]) await a.review(r);
  await settle();
  assert.deepEqual(await b.cards(), await a.cards(), "same schedule on both");
  assert.ok(Object.values(await b.cards()).some(c => c.type === 2 && c.ivl > 0 && c.due === c.ivl));
  assert.equal((await b.stats()).today, today + 43);
  await quiet();
  await b.review(4);
  await settle();
  assert.deepEqual(await a.cards(), await b.cards(), "and back again");
  assert.equal((await a.stats()).today, today + 44);
  await b.review(4); await sync(b, code, false); await b.undo(); // undone after it had been sent
  await settle();
  assert.deepEqual(await a.cards(), await b.cards());
  assert.equal((await a.stats()).today, today + 44, "an undone review is undone everywhere");
  await quiet();

  // landscape
  await a.reward("tree", "oak"); await b.reward("animal", "fox");
  await a.layout({ "1:t1": [10, 20], "1:t2": [30, 40.5] });
  await settle();
  await b.layout({ "1:t1": [11, 21] }); // t2 put back
  await settle();
  for (const d of [a, b]) {
    const s = await d.stats();
    assert.deepEqual(s.rewards.map(r => r.type).sort(), ["fox", "oak"]);
    assert.deepEqual(s.layout, { "1:t1": [11, 21] });
  }
  // reset
  await a.saveLearn({});
  await settle();
  assert.deepEqual(await levels(b), {}, "a reset reaches the other device");
  await quiet();
}

const tests = {
  "web and desktop": async () => { const a = web(); await a.ready(); a.addDeck(); await takingTurns(a, await desktop("d1")); },
  "desktop and web": async () => { const b = web(); await b.ready(); b.addDeck(); await takingTurns(await desktop("d2"), b); },
  "web and web": async () => { const [a, b] = [web(), web()]; for (const d of [a, b]) { await d.ready(); d.addDeck(); } await takingTurns(a, b); },

  "a new profile keeps the progress already on the device": async () => {
    const mine = async d => ({ learn: await d.learn(), cards: await d.cards(), stats: await d.stats() });
    const old = web(); await old.ready(); old.addDeck();
    await Promise.all([old, await desktop("d3")].map(async a => {
      await a.saveLearn({ levels: mk(a, { 0: 2, 1: 1, 2: 2 }), opts: { types: "mixed", dir: "front" }, rounds: 4 }, 12);
      for (const r of [4, 3, 1]) await a.review(r);
      await a.reward("tree", "oak"); await a.reward("xp", "30"); await a.layout({ "1:t1": [10, 20] });
      const before = await mine(a), code = await newProfile();
      await a.link(code); await sync(a, code);
      assert.deepEqual(await mine(a), before, "creating a profile changes nothing here");

      const b = web(); await b.ready(); b.addDeck(); // a new device gets all of it
      await b.link(code); await sync(b, code);
      assert.deepEqual([await levels(b), await b.cards()], [await levels(a), await a.cards()]);
      const [x, y] = [before.stats, await b.stats()];
      assert.deepEqual([y.today, y.streak, y.rewards.map(r => r.type), y.layout], [x.today, x.streak, x.rewards.map(r => r.type), x.layout]);

      const c = web(); await c.ready(); c.addDeck(); // one that has its own progress keeps that too
      await c.saveLearn({ levels: mk(c, { 1: 2, 4: 1 }) }); await c.reward("animal", "fox");
      await c.link(code); await sync(c, code); await sync(a, code);
      for (const d of [a, c]) {
        assert.deepEqual(await levels(d), { 0: 2, 1: 2, 2: 2, 4: 1 });
        assert.deepEqual((await d.stats()).rewards.map(r => r.type).sort(), ["30", "fox", "oak"]);
      }
    }));
  },

  "joining can replace the device's own progress": async () => {
    const other = web(); await other.ready(); other.addDeck();
    await Promise.all([other, await desktop("d4")].map(async b => {
      const a = web(), code = await newProfile(); await a.ready(); a.addDeck();
      await a.saveLearn({ levels: mk(a, { 0: 1, 1: 2 }) }, 7); await a.review(4); await a.reward("tree", "oak"); await a.layout({ "1:t1": [10, 20] });
      await a.link(code); await sync(a, code);
      const cards = await a.cards(), stats = await a.stats();
      // the other device is further along, and has things the profile doesn't
      await b.saveLearn({ levels: mk(b, { 0: 2, 3: 2 }), rounds: 9 }, 50); for (const r of [4, 4, 4]) await b.review(r);
      await b.reward("animal", "fox"); await b.layout({ "1:t9": [50, 60] });
      await b.link(code, true);
      const { cursor } = await b.collect(false); // studying, or offline: nothing is dropped yet
      assert.equal(cursor, 0); assert.deepEqual(await levels(b), { 0: 2, 3: 2 });
      await sync(b, code); await sync(a, code);
      for (const d of [a, b]) {
        assert.deepEqual(await levels(d), { 0: 1, 1: 2 });
        assert.deepEqual(await d.cards(), cards);
        const s = await d.stats();
        assert.deepEqual([s.today, s.streak, s.rewards.map(r => r.type), s.layout], [stats.today, stats.streak, ["oak"], stats.layout]);
        assert.deepEqual(await sync(d, code), { sent: 0, changed: 0 }, "nothing left to sync");
      }
      await b.saveLearn({ ...(await b.learn()), levels: mk(b, { 0: 1, 1: 2, 4: 1 }) }, 1); await sync(b, code); await sync(a, code);
      assert.deepEqual(await levels(a), { 0: 1, 1: 2, 4: 1 }, "and it syncs as usual afterwards");
    }));
  },

  "progress waits for its deck, and survives deleting it": async () => {
    const [a, b] = [web(), web()], code = await newProfile();
    await a.ready(); await b.ready(); a.addDeck();
    await a.saveLearn({ levels: mk(a, { 0: 2, 1: 1 }) }); await a.review(4);
    await a.link(code); await b.link(code);
    await sync(a, code); await sync(b, code);
    b.addDeck();
    await sync(b, code, false);
    assert.deepEqual(await levels(b), {}, "nothing changes while studying");
    await sync(b, code);
    assert.deepEqual(await levels(b), { 0: 2, 1: 1 });
    assert.deepEqual(await b.cards(), await a.cards());
    assert.equal((await b.stats()).today, (await a.stats()).today);
    b.dropDeck(); await sync(b, code, false); b.addDeck(); await sync(b, code); await sync(a, code);
    assert.deepEqual(await levels(a), { 0: 2, 1: 1 }, "deleting a deck isn't a reset");
    assert.deepEqual(await levels(b), { 0: 2, 1: 1 });
    assert.deepEqual(await b.cards(), await a.cards());
  },

  "newest change wins, even if it arrives first": async () => {
    const [a, b] = [web(), web()], code = await newProfile();
    for (const d of [a, b]) { await d.ready(); d.addDeck(); await d.link(code); await sync(d, code); }
    await a.saveLearn({ levels: mk(a, { 0: 2 }) }); await a.collect(false); // offline: noted but not sent
    await sleep(5);
    await b.saveLearn({ levels: mk(b, { 0: 1 }) }); await sync(b, code);
    await sync(a, code); await sync(b, code);
    assert.deepEqual([await levels(a), await levels(b)], [{ 0: 1 }, { 0: 1 }]);
  },

  "studying never pulls, but still sends": async () => {
    const [a, b] = [web(), web()], code = await newProfile();
    for (const d of [a, b]) { await d.ready(); d.addDeck(); await d.link(code); await sync(d, code); }
    await a.saveLearn({ levels: mk(a, { 0: 2 }) }); await sync(a, code);
    await b.saveLearn({ levels: mk(b, { 1: 2 }) });
    assert.ok((await sync(b, code, false)).sent > 0);
    assert.deepEqual(await levels(b), { 1: 2 });
    await sync(b, code); await sync(a, code);
    for (const d of [a, b]) assert.deepEqual(await levels(d), { 0: 2, 1: 2 });
  },

  "signing in again doesn't count anything twice": async () => {
    const a = web(), code = await newProfile();
    await a.ready(); a.addDeck(); await a.saveLearn({ levels: mk(a, { 0: 2 }) }, 12); await a.review(4);
    await a.link(code); await sync(a, code);
    const before = await a.stats(), cards = await a.cards();
    await a.link(code); await sync(a, code); await sync(a, code);
    assert.deepEqual(await a.stats(), before);
    assert.deepEqual(await a.cards(), cards);
  },

  "big decks go over in pages": async () => {
    const [a, b] = [web(), web()], code = await newProfile();
    for (const d of [a, b]) { await d.ready(); d.addDeck(1500); }
    const lv = {}; for (const c of a.Store.col.cards.keys()) lv[c] = 2;
    await a.saveLearn({ levels: lv });
    await a.link(code); await b.link(code);
    await sync(a, code); await sync(b, code);
    assert.equal(Object.keys((await b.learn()).levels).length, Object.keys(lv).length);
  },

  "server": async () => {
    const code = await newProfile(), dev = "aaaaaaaa", other = "bbbbbbbb";
    const push = (changes, d = dev, extra = {}) => server("POST", "/v1/sync", code, { dev: d, cursor: 0, changes, ...extra });
    assert.equal((await server("GET", "/v1/profile", code)).data.name, "Test");
    assert.equal((await server("GET", "/v1/profile", newCode())).status, 404);
    assert.equal((await server("GET", "/v1/profile", "nope")).status, 401);
    assert.equal((await server("POST", "/v1/sync", newCode(), { dev, changes: [] })).status, 404);
    assert.equal((await server("POST", "/v1/profile", code, { name: "Again" })).status, 409);
    assert.equal((await push("x")).status, 400);
    assert.equal((await push([["k", "x".repeat(30000), 1]])).status, 400);
    assert.equal((await push([], "DROP TABLE")).status, 400);
    const text = `it's "quoted" \u{1F332} \x1f null`;
    await push([["a", { text }, 100], ["b", null, 100]]);
    await push([["a", "older", 50], ["b", 7, 200]]);
    const got = (await push([], other)).data;
    assert.deepEqual(got.records, [["a", { text }, 100], ["b", 7, 200]]);
    assert.deepEqual((await push([], other, { cursor: got.cursor })).data.records, []);
    assert.deepEqual((await push([])).data.records, [], "a device doesn't get its own changes back");
    await push([["future", 1, Date.now() * 2]]);
    assert.ok((await push([], other, { cursor: got.cursor })).data.records[0][2] < Date.now() + 6 * 60000);
    const stranger = await newProfile();
    assert.deepEqual((await server("POST", "/v1/sync", stranger, { dev: other, cursor: 0, changes: [] })).data.records, [], "profiles are separate");
    const pre = await fetch(SERVER + "/v1/sync", { method: "OPTIONS" });
    assert.equal(pre.headers.get("Access-Control-Allow-Origin"), "*");
    assert.equal((await server("DELETE", "/v1/profile", code)).status, 200);
    assert.equal((await push([])).status, 404);
  },
};

let failed = 0;
try {
  await startServer();
  await Promise.all(Object.entries(tests).map(async ([name, fn]) => {
    try { await fn(); console.log("ok    " + name); }
    catch (e) { failed++; console.log(`FAIL  ${name}\n${e.stack}\n`); }
  }));
} catch (e) { failed++; console.error(e); }
finally {
  stopAll();
  await sleep(500);
  try { rmSync(TMP, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 }); } catch (e) { console.log("Couldn't remove " + TMP); }
}
process.exit(failed ? 1 : 0);
