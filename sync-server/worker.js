/* Quizki sync server: a Cloudflare Worker + D1 database.
   A profile is a name and a pile of small records (key -> value, time changed). Devices push the records they
   changed and pull the ones they haven't seen; for each key the newest change wins. What the keys mean is up to
   the app (web/engine/cloud.js and quizki/cloud.py). No card text, passwords or email addresses are stored.
   The sync code is the login. Only its SHA-256 is kept, which is enough because the code is 100 random bits. */

const CODE = /^[0-9A-HJKMNP-TV-Z]{20}$/;
const MAX_BODY = 1024 * 1024, MAX_CHANGES = 500, PAGE = 400;
const MAX_KEY = 600, MAX_VALUE = 20000;
const MAX_PROFILE_BYTES = 10 * 1024 * 1024;
const MAX_NEW_PER_DAY = 300;

const CORS = { // "*" is fine: there are no cookies, and a request is worth nothing without the code
  "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
  "Access-Control-Allow-Headers": "Authorization, Content-Type", "Access-Control-Max-Age": "86400",
};
const raw = (text, status = 200) => new Response(text, { status, headers: { ...CORS, "Content-Type": "application/json", "Cache-Control": "no-store" } });
const json = (data, status) => raw(JSON.stringify(data), status);
class Refuse extends Error { constructor(status, message) { super(message); this.status = status; } }

let schema = null;
const ready = db => schema ||= db.batch([
  db.prepare(`CREATE TABLE IF NOT EXISTS profiles (id INTEGER PRIMARY KEY, hash TEXT NOT NULL UNIQUE, name TEXT NOT NULL,
    created INTEGER NOT NULL, seen INTEGER NOT NULL, seq INTEGER NOT NULL DEFAULT 0, bytes INTEGER NOT NULL DEFAULT 0)`),
  db.prepare(`CREATE TABLE IF NOT EXISTS records (pid INTEGER NOT NULL, k TEXT NOT NULL, v TEXT NOT NULL, t INTEGER NOT NULL,
    seq INTEGER NOT NULL, dev TEXT NOT NULL, PRIMARY KEY (pid, k)) WITHOUT ROWID`),
  db.prepare("CREATE INDEX IF NOT EXISTS records_seq ON records (pid, seq)"),
]).catch(e => { schema = null; throw e; });

async function hashOf(req) {
  const code = (req.headers.get("Authorization") || "").replace(/^Bearer /, "");
  if (!CODE.test(code)) throw new Refuse(401, "That sync code isn't valid.");
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(code));
  return [...new Uint8Array(d)].map(b => b.toString(16).padStart(2, "0")).join("");
}

async function readBody(req) {
  if (+(req.headers.get("Content-Length") || 0) > MAX_BODY) throw new Refuse(413, "That's too much at once.");
  const text = await req.text();
  if (text.length > MAX_BODY) throw new Refuse(413, "That's too much at once.");
  try { const b = JSON.parse(text); if (b && typeof b === "object") return b; } catch (e) {}
  throw new Refuse(400, "That request isn't valid.");
}

async function create(req, db) {
  const hash = await hashOf(req), now = Date.now();
  const name = String((await readBody(req)).name || "").trim().slice(0, 40);
  if (!name) throw new Refuse(400, "Pick a name first.");
  const n = await db.prepare("SELECT count(*) AS n FROM profiles WHERE created > ?").bind(now - 86400000).first("n");
  if (n >= MAX_NEW_PER_DAY) throw new Refuse(429, "Too many new profiles today. Try again tomorrow.");
  const r = await db.prepare("INSERT INTO profiles (hash, name, created, seen) VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING").bind(hash, name, now, now).run();
  if (!r.meta.changes) throw new Refuse(409, "That code is taken. Try again.");
  return json({ name });
}

function cleanChanges(list) {
  if (!Array.isArray(list) || list.length > MAX_CHANGES) throw new Refuse(400, "That request isn't valid.");
  const latest = Date.now() + 5 * 60000; // a device whose clock runs ahead can't win forever
  const out = new Map(); // one row per key
  for (const c of list) {
    if (!Array.isArray(c) || typeof c[0] !== "string" || !c[0] || c[0].length > MAX_KEY || !Number.isFinite(c[2])) throw new Refuse(400, "That request isn't valid.");
    const v = JSON.stringify(c[1] ?? null);
    if (v.length > MAX_VALUE) throw new Refuse(400, "One of the changes is too big.");
    out.set(c[0], [c[0], v, Math.max(0, Math.min(latest, Math.floor(c[2])))]);
  }
  return [...out.values()];
}

async function sync(req, db) {
  const hash = await hashOf(req), b = await readBody(req);
  const dev = String(b.dev || ""), cursor = Math.max(0, Math.floor(+b.cursor || 0)), pull = b.pull !== false;
  if (!/^[a-z0-9]{8,32}$/.test(dev)) throw new Refuse(400, "That request isn't valid.");
  const changes = cleanChanges(b.changes || []);
  const p = await db.prepare("SELECT id, name, bytes FROM profiles WHERE hash = ?").bind(hash).first();
  if (!p) throw new Refuse(404, "That profile doesn't exist.");

  const steps = [];
  if (changes.length) {
    const size = changes.reduce((n, c) => n + c[0].length + c[1].length, 0);
    let total = p.bytes + size; // counts overwritten values twice, so measure properly before refusing
    if (total > MAX_PROFILE_BYTES) {
      total = size + ((await db.prepare("SELECT sum(length(k) + length(v)) AS n FROM records WHERE pid = ?").bind(p.id).first("n")) || 0);
      if (total > MAX_PROFILE_BYTES) throw new Refuse(413, "This profile is full.");
    }
    steps.push(
      db.prepare("UPDATE profiles SET seq = seq + ?, bytes = ?, seen = ? WHERE id = ?").bind(changes.length, total, Date.now(), p.id),
      // one statement however many changes there are; every row gets its own seq so paging can stop anywhere
      db.prepare(`INSERT INTO records (pid, k, v, t, seq, dev)
        SELECT ?1, json_extract(value, '$[0]'), json_extract(value, '$[1]'), json_extract(value, '$[2]'),
          (SELECT seq FROM profiles WHERE id = ?1) - ?2 + key + 1, ?3 FROM json_each(?4) WHERE true
        ON CONFLICT (pid, k) DO UPDATE SET v = excluded.v, t = excluded.t, seq = excluded.seq, dev = excluded.dev WHERE excluded.t > records.t`)
        .bind(p.id, changes.length, dev, JSON.stringify(changes)));
  }
  if (pull) steps.push(
    db.prepare("SELECT k, v, t, seq FROM records WHERE pid = ? AND seq > ? AND dev <> ? ORDER BY seq LIMIT ?").bind(p.id, cursor, dev, PAGE + 1),
    db.prepare("SELECT seq FROM profiles WHERE id = ?").bind(p.id));
  const res = steps.length ? await db.batch(steps) : []; // a batch is one transaction
  if (!pull) return json({ name: p.name });
  const rows = res[res.length - 2].results, more = rows.length > PAGE;
  if (more) rows.length = PAGE;
  const next = more ? rows[PAGE - 1].seq : res[res.length - 1].results[0].seq;
  // values are JSON already, so paste them in as they are
  return raw(`{"name":${JSON.stringify(p.name)},"cursor":${next},"more":${more},"records":[${rows.map(r => `[${JSON.stringify(r.k)},${r.v},${r.t}]`).join(",")}]}`);
}

async function remove(req, db) {
  const id = await db.prepare("SELECT id FROM profiles WHERE hash = ?").bind(await hashOf(req)).first("id");
  if (id == null) throw new Refuse(404, "That profile doesn't exist.");
  await db.batch([db.prepare("DELETE FROM records WHERE pid = ?").bind(id), db.prepare("DELETE FROM profiles WHERE id = ?").bind(id)]);
  return json({ ok: true });
}

async function lookup(req, db) {
  const name = await db.prepare("SELECT name FROM profiles WHERE hash = ?").bind(await hashOf(req)).first("name");
  if (name == null) throw new Refuse(404, "No profile has that code. Check it and try again.");
  return json({ name });
}

export default {
  async fetch(req, env) {
    if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
    try {
      const what = `${req.method} ${new URL(req.url).pathname}`;
      const handler = { "POST /v1/profile": create, "GET /v1/profile": lookup, "DELETE /v1/profile": remove, "POST /v1/sync": sync }[what];
      if (!handler) throw new Refuse(404, "Not found");
      if (env.LIMIT) {
        const ip = req.headers.get("CF-Connecting-IP") || "?";
        if (!(await env.LIMIT.limit({ key: ip })).success) throw new Refuse(429, "Too many requests. Wait a minute and try again.");
      }
      await ready(env.DB);
      return await handler(req, env.DB);
    } catch (e) {
      if (e instanceof Refuse) return json({ error: e.message }, e.status);
      console.error(e);
      return json({ error: "The sync server had a problem. Try again later." }, 500);
    }
  },
};
