/* Profiles: the same progress on every device, without passwords or email. A profile is a name and a random sync
   code; whoever has the code is in. This file is the screens, and the courier between this device's storage
   (api/profile/...: web/engine/cloud.js or quizki/cloud.py) and the sync server (sync-server/worker.js).
   Changes go out a few seconds after studying. Other devices' changes only come in while nobody is studying here,
   because the study screens hold their progress in memory and would write the old values back. */
const Profile = (() => {
  const { api, esc, modal, confirmBox, toast, fail, route, go } = App;
  const SERVER = String(window.QUIZKI_SYNC_URL || "").replace(/\/+$/, "");
  const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ"; // no I, L, O or U: easy to misread
  const STUDY = /^#\/deck\/\d+\/(learn|flashcards|match|review)/;
  const LOCK = "quizki-study";
  const EVERY = 5 * 60000;

  const newCode = () => Array.from(crypto.getRandomValues(new Uint8Array(20)), b => ALPHABET[b & 31]).join("");
  const pretty = code => code.match(/.{1,4}/g).join("-");
  /** What someone typed → the code, or null if it can't be one */
  function normalize(raw) {
    const c = String(raw || "").toUpperCase().replace(/[^0-9A-Z]/g, "").replace(/O/g, "0").replace(/[IL]/g, "1");
    return c.length === 20 && [...c].every(ch => ALPHABET.includes(ch)) ? c : null;
  }

  async function server(method, path, code, body) {
    let r;
    try {
      r = await fetch(SERVER + path, { method, headers: { Authorization: `Bearer ${code}`, ...(body ? { "Content-Type": "application/json" } : {}) },
        body: body ? JSON.stringify(body) : undefined });
    } catch (e) { throw Object.assign(new Error("Couldn't reach the sync server. Check your internet connection."), { offline: true }); }
    const data = await r.json().catch(() => ({}));
    if (!r.ok) throw Object.assign(new Error(data.error || `The sync server had a problem (${r.status}).`), { status: r.status });
    return data;
  }

  /* ---------------------------------------------------------------- is someone studying? (in any tab) */
  let releaseStudy = null;
  function markStudying() {
    const on = STUDY.test(location.hash);
    if (on && !releaseStudy && navigator.locks) {
      const until = new Promise(res => { releaseStudy = res; });
      navigator.locks.request(LOCK, { mode: "shared" }, () => until).catch(() => {});
    } else if (!on && releaseStudy) { releaseStudy(); releaseStudy = null; }
  }
  async function studying() {
    if (STUDY.test(location.hash)) return true;
    try { return (await navigator.locks.query()).held.some(l => l.name === LOCK); } catch (e) { return false; }
  }

  /* ---------------------------------------------------------------- syncing */
  let linked = false, busy = null, again = false, timer = null, problem = "";

  /** Sync now; resolves true if it worked. Never throws: problems show in Settings. */
  function sync() {
    if (!SERVER || !linked) return Promise.resolve(false);
    if (busy) { again = true; return busy; }
    busy = run().then(() => { problem = ""; return true; }, e => { problem = e.message; if (!e.offline) console.error(e); return false; })
      .then(ok => { busy = null; if (again) { again = false; schedule(1000); } repaint(); return ok; });
    repaint();
    return busy;
  }

  async function run() {
    let changed = 0;
    try {
      for (let i = 0; i < 1000; i++) {
        const pull = !(await studying());
        const c = await api("POST", "api/profile/collect", { pull });
        if (!c.linked) { linked = false; return; }
        changed += c.changed;
        if (!pull && (c.fresh || !c.changes.length)) return;
        const r = await server("POST", "/v1/sync", c.code, { dev: c.dev, cursor: c.cursor, changes: c.changes, pull });
        const take = pull && !(await studying()); // they may have started while we waited
        const a = await api("POST", "api/profile/apply", { dev: c.dev, name: r.name, sent: c.changes.map(x => [x[0], x[2]]),
          records: take ? r.records : [], cursor: take ? r.cursor : null, done: take && !r.more });
        changed += a.changed;
        if (!c.more && !(take && (r.more || c.fresh))) return; // after the first pull, go round again to add what's here
      }
    } finally {
      if (changed) {
        App.refreshStats();
        if (/^(#\/?)?$/.test(location.hash) && document.getElementById("modal").hidden) App.render();
      }
    }
  }

  function schedule(ms) { clearTimeout(timer); if (linked) timer = setTimeout(sync, ms); }

  /* ---------------------------------------------------------------- Settings panel */
  let box = null;
  const repaint = () => { if (box && box.isConnected) paint(); };
  function panel(el) { if (!SERVER) return; box = el; el.hidden = false; paint(); }

  function ago(ms) {
    if (!ms) return "not yet";
    const m = Math.round((Date.now() - ms) / 60000);
    return m < 1 ? "just now" : m < 60 ? `${m} min ago` : new Date(ms).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
  }

  async function paint() {
    const el = box;
    let s;
    try { s = await api("GET", "api/profile"); } catch (e) { return fail(e); }
    linked = s.linked;
    if (!s.linked) {
      el.innerHTML = `<h2>👤 Profile</h2>
        <p class="muted">Keep the same progress on all your devices: Learn, spaced review, your streak and your landscapes. No email or password, just a code.</p>
        <div class="row"><button class="btn btn-primary" id="pNew">Create a profile</button><button class="btn" id="pJoin">I have a code</button></div>`;
      el.querySelector("#pNew").onclick = create;
      el.querySelector("#pJoin").onclick = () => join();
      return;
    }
    el.innerHTML = `<h2>👤 ${esc(s.name)}</h2>
      <p class="muted">Your progress syncs by itself. ${busy ? "Syncing…" : `Last synced: ${esc(ago(s.last))}.`} Decks don't sync yet: add the same decks on each device,
        and the progress for them shows up.</p>
      ${problem && !busy ? `<p class="xfer-err">${esc(problem)}</p>` : ""}
      <div class="row"><button class="btn btn-primary" id="pAdd">📱 Add a device</button><button class="btn" id="pNow" ${busy ? "disabled" : ""}>Sync now</button></div>
      <div class="row" style="margin-top:10px"><button class="btn btn-sm" id="pOut">Sign out on this device</button><button class="btn btn-sm" id="pDel">Delete profile</button></div>`;
    el.querySelector("#pAdd").onclick = () => showCode(s);
    el.querySelector("#pNow").onclick = async () => { if (await sync()) toast("Synced ✓"); };
    el.querySelector("#pOut").onclick = () => signOut(s);
    el.querySelector("#pDel").onclick = () => remove(s);
  }

  async function showCode(s, isNew = false) {
    try { await Transfer.load("static/vendor/qrcode.js"); } catch (e) { return fail(e); }
    const qr = qrcode(0, "M");
    qr.addData(`${Transfer.HOME}#/link/${s.code}`);
    qr.make();
    return modal(`<h2>${isNew ? `Welcome, ${esc(s.name)}!` : "📱 Add a device"}</h2>
      <div class="xfer-qr">${qr.createSvgTag({ cellSize: 4, margin: 2, scalable: true })}</div>
      <div class="xfer-code" style="font-size:1.15rem">${pretty(s.code)}</div>
      <p class="muted">On your other device, scan this, or open Quizki → ⚙️ Settings → <b>I have a code</b>.</p>
      <p class="muted"><b>Save this code somewhere, and don't share it.</b> Anyone who has it can use your profile, and it can't be
        recovered if you lose it and all your devices.</p>
      <div class="actions"><button class="btn" id="pCopy">Copy code</button><button class="btn btn-primary" data-close>Done</button></div>`, b => {
      b.querySelector("#pCopy").onclick = async () => { try { await navigator.clipboard.writeText(pretty(s.code)); toast("Code copied"); } catch (e) { toast("Couldn't copy it. Write it down instead.", true); } };
    });
  }

  async function connect(code, name, replace = false) {
    const s = await api("POST", "api/profile/link", { code, name, replace });
    linked = true; problem = "";
    repaint();
    const ok = await sync();
    return { s, ok };
  }

  async function create() {
    const name = await modal(`<h2>👤 Create a profile</h2><p class="muted">What should it be called?</p>
      <input class="input" id="pName" maxlength="40" placeholder="Your name or a nickname" autocomplete="off" autofocus>
      <div class="actions"><button class="btn" data-close>Cancel</button><button class="btn btn-primary" id="pOk">Create</button></div>`, (b, close) => {
      const input = b.querySelector("#pName"), ok = () => { const v = input.value.trim(); v ? close(v) : input.focus(); };
      b.querySelector("#pOk").onclick = ok;
      input.onkeydown = e => { if (e.key === "Enter") ok(); };
    });
    if (!name) return;
    try {
      const code = newCode();
      await server("POST", "/v1/profile", code, { name });
      const { s } = await connect(code, name);
      await showCode(s, true);
    } catch (e) { fail(e); }
  }

  async function join(raw) {
    let code = normalize(raw);
    if (!code) {
      code = await modal(`<h2>👤 Use your profile here</h2>
        <p class="muted">On a device that has your profile, open ⚙️ Settings → <b>Add a device</b>, then type its code:</p>
        <input class="input" id="pCode" placeholder="XXXX-XXXX-XXXX-XXXX-XXXX" autocomplete="off" autocapitalize="characters" spellcheck="false" autofocus>
        <p class="xfer-err" id="pBad" hidden>That doesn't look like a sync code. It has 20 letters and numbers.</p>
        <div class="actions"><button class="btn" data-close>Cancel</button><button class="btn btn-primary" id="pOk">Continue</button></div>`, (b, close) => {
        const input = b.querySelector("#pCode"), ok = () => { const c = normalize(input.value); c ? close(c) : (b.querySelector("#pBad").hidden = false); };
        b.querySelector("#pOk").onclick = ok;
        input.onkeydown = e => { if (e.key === "Enter") ok(); };
      });
      if (!code) return;
    }
    try {
      const now = await api("GET", "api/profile");
      if (now.linked && now.code === code) return toast(`This device already uses ${now.name}`);
      const { name } = await server("GET", "/v1/profile", code);
      const s = await api("GET", "api/stats");
      const own = Object.keys(s.days || {}).length || (s.rewards || []).length;
      const how = await askHow(name, own, now.linked ? now.name : "");
      if (!how) return;
      // its latest progress has to be safe in the old profile before it goes from here
      if (how === "replace" && now.linked && !(await sync())) throw new Error(`Couldn't save the latest progress to "${now.name}" first, so nothing was changed. ${problem}`);
      const { ok } = await connect(code, name, how === "replace");
      ok ? toast(`Synced with ${name} ✓`) : toast(problem || "Couldn't sync yet. It will try again.", true);
    } catch (e) { fail(e); }
  }

  /** → "replace", "combine" or null */
  function askHow(name, own, old) {
    const stop = old ? ` This device will stop syncing with "${old}".` : "";
    if (!own) return confirmBox(`Use the profile "${name}" here?`, `Your progress from it will show up on this device.${stop} Only continue if this profile is yours.`, "Use this profile", false).then(yes => yes && "combine");
    return modal(`<h2>Use the profile "${esc(name)}" here?</h2>
      <p class="muted">This device already has progress of its own.${esc(stop)} What should happen to it?</p>
      <p class="muted"><b>Replace it:</b> this device will match "${esc(name)}". ${old ? `The old progress stays in "${esc(old)}", if you have its code.` : "The progress that's only on this device is erased."} Your decks stay.</p>
      <p class="muted"><b>Combine:</b> this device's progress is added to "${esc(name)}", on all your devices. This can't be undone.</p>
      <div class="actions" style="flex-wrap:wrap"><button class="btn" data-close>Cancel</button><button class="btn" data-close="combine">Combine</button>
        <button class="btn btn-primary" data-close="replace">Replace it</button></div>`);
  }

  async function signOut(s) {
    if (!(await confirmBox("Sign out on this device?", "Your progress stays here but stops syncing. You need your code to sign in again, so make sure you've saved it.", "Sign out", false))) return;
    try { await sync(); await api("POST", "api/profile/unlink"); linked = false; problem = ""; repaint(); toast(`Signed out of ${s.name}`); } catch (e) { fail(e); }
  }

  async function remove(s) {
    if (!(await confirmBox(`Delete "${s.name}"?`, "This deletes the synced copy for good, and all your devices stop syncing. The progress already on each device stays there.", "Delete profile"))) return;
    try {
      await server("DELETE", "/v1/profile", s.code).catch(e => { if (e.status !== 404) throw e; }); // already gone is fine
      await api("POST", "api/profile/unlink"); linked = false; problem = ""; repaint(); toast("Profile deleted");
    } catch (e) { fail(e); }
  }

  // a scanned QR code opens #/link/CODE
  route("/link/:code", async ({ code }) => {
    history.replaceState(null, "", "#/settings"); // don't leave the code in the address bar
    await App.render();
    if (!SERVER) return toast("Profiles aren't set up on this site.", true);
    join(decodeURIComponent(code));
  });

  /* ---------------------------------------------------------------- when to sync */
  if (SERVER) {
    markStudying();
    addEventListener("hashchange", () => { markStudying(); schedule(1500); }); // after the study screen has saved
    // deleting is noted right away, so that adding the deck back straight after can't be mistaken for a reset
    addEventListener("quizki:changed", e => schedule(e.detail.method === "DELETE" ? 0 : 4000));
    addEventListener("online", () => schedule(1000));
    document.addEventListener("visibilitychange", () => schedule(document.hidden ? 0 : 500));
    setInterval(() => { if (!document.hidden) sync(); }, EVERY);
    (async () => {
      try { if (window.quizkiReady) await window.quizkiReady; linked = (await api("GET", "api/profile")).linked; } catch (e) { return; }
      sync();
    })();
  }

  return { panel, sync, normalize };
})();
