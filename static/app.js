/* Quizki - core helpers, router, home / deck / create / settings views. */
const App = (() => {
  const view = document.getElementById("view");
  const routes = [];
  let cleanup = null;
  let keyHandler = null;
  let stats = null;

  /* ------------------------------------------------ helpers */
  async function api(method, url, body) {
    const opts = { method, headers: {} };
    if (body instanceof FormData) opts.body = body;
    else if (body !== undefined) { opts.body = JSON.stringify(body); opts.headers["Content-Type"] = "application/json"; }
    const r = await fetch(url, opts);
    const data = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(data.error || `Request failed (${r.status})`);
    if (method !== "GET" && !url.startsWith("api/profile")) dispatchEvent(new CustomEvent("quizki:changed", { detail: { method } })); // profile.js syncs it
    return data;
  }

  const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const h = (html) => { const t = document.createElement("template"); t.innerHTML = html.trim(); return t.content.firstElementChild; };
  const shuffle = a => { a = a.slice(); for (let i = a.length - 1; i > 0; i--) { const j = (Math.random() * (i + 1)) | 0; [a[i], a[j]] = [a[j], a[i]]; } return a; };
  const plural = (n, w) => `${n} ${w}${n === 1 ? "" : "s"}`;
  const pref = (k, d) => { try { const v = localStorage.getItem(k); return v === null ? d : v; } catch (e) { return d; } };
  const setPref = (k, v) => { try { localStorage.setItem(k, v); } catch (e) {} };

  /* ---- starred cards ("study starred only"). A star is Anki's "marked" tag on the note. */
  const isStarredTags = tags => (Array.isArray(tags) ? tags : String(tags || "").split(/\s+/)).some(t => t.toLowerCase() === "marked");
  const starHtml = on => `<button type="button" class="star-btn ${on ? "on" : ""}" aria-pressed="${on}" title="${on ? "Starred: tap to unstar" : "Star this card to study it later"}">${on ? "★" : "☆"}</button>`;
  function paintStar(btn, on) {
    btn.classList.toggle("on", on); btn.setAttribute("aria-pressed", on); btn.textContent = on ? "★" : "☆";
    btn.title = on ? "Starred: tap to unstar" : "Star this card to study it later";
  }
  /** Save a star; resolves true if it stuck. */
  async function setStar(nid, on) {
    try { await api("PUT", `api/notes/${nid}/star`, { starred: on }); return true; } catch (e) { fail(e); return false; }
  }
  const starredOnly = did => pref(`al-starred-${did}`, "0") === "1";
  const setStarredOnly = (did, on) => setPref(`al-starred-${did}`, on ? "1" : "0");

  function toast(msg, err = false) {
    const el = h(`<div class="toast ${err ? "err" : ""}">${esc(msg)}</div>`);
    document.getElementById("toasts").appendChild(el);
    setTimeout(() => el.remove(), err ? 5000 : 3000);
  }

  function fail(e) { console.error(e); toast(e.message || String(e), true); }

  /** Show a modal; resolves with the value passed to close(). */
  function modal(inner, setup) {
    const wrap = document.getElementById("modal");
    wrap.innerHTML = "";
    const box = h(`<div class="modal" role="dialog" aria-modal="true">${inner}</div>`);
    wrap.appendChild(box);
    wrap.hidden = false;
    return new Promise(resolve => {
      const close = v => { wrap.hidden = true; wrap.innerHTML = ""; document.removeEventListener("keydown", onKey, true); resolve(v); };
      const onKey = e => { if (e.key === "Escape") { e.stopPropagation(); close(null); } };
      document.addEventListener("keydown", onKey, true);
      wrap.onclick = e => { if (e.target === wrap) close(null); };
      box.querySelectorAll("[data-close]").forEach(b => (b.onclick = () => close(b.dataset.close || null)));
      setup && setup(box, close);
      const f = box.querySelector("[autofocus]") || box.querySelector("input, textarea, .btn-primary");
      f && f.focus();
    });
  }

  function confirmBox(title, text, okLabel = "Delete", danger = true) {
    return modal(`<h2>${esc(title)}</h2><p class="muted">${esc(text)}</p>
      <div class="actions"><button class="btn" data-close>Cancel</button>
      <button class="btn ${danger ? "btn-primary" : "btn-primary"}" data-close="ok" style="${danger ? "background:var(--bad);border-color:var(--bad)" : ""}">${esc(okLabel)}</button></div>`)
      .then(v => v === "ok");
  }

  /* field HTML <-> display HTML (Anki stores bare media filenames) */
  // media URLs are relative ("media/x.png") so the app also works from a sub-folder on the web
  /** Card HTML from imported decks can be broken (a stray </div>, an unclosed <table>). Pasted into one of our
   *  templates as-is, it would close our own elements early. Let the browser parse it on its own and
   *  re-serialize it: stray closing tags are dropped and open ones are closed. */
  const tidy = s => { const t = document.createElement("template"); t.innerHTML = String(s ?? ""); return t.innerHTML; };
  const toDisplay = s => tidy(s).replace(/(<img[^>]*\ssrc=)(["'])(?![a-z][a-z0-9+.-]*:|\/|media\/)([^"']+)\2/gi, (m, a, q, f) => `${a}${q}media/${f}${q}`);
  const unurl = f => { try { return decodeURIComponent(f); } catch (e) { return f; } };
  const toStore = s => String(s || "").replace(/(<img[^>]*\ssrc=)(["'])\/?media\/([^"']+)\2/gi, (m, a, q, f) => `${a}${q}${unurl(f)}${q}`)
    .replace(/<br>$/, "").replace(/^(<br\s*\/?>|\s|&nbsp;)+$/i, "");

  /** Classes that apply a note type's own (scoped) Anki CSS to card content. */
  function isDark() {
    const t = document.documentElement.dataset.theme;
    return t ? t === "dark" : matchMedia("(prefers-color-scheme: dark)").matches;
  }
  const nt = mid => (mid ? `nt-${mid}` : "") + (isDark() ? " nightMode night_mode" : "");
  function reloadNotetypeCss() {
    const link = document.getElementById("ntcss");
    if (link) link.href = "api/notetype.css?t=" + Date.now();
  }

  /** Make a contenteditable field: plain-text paste, image paste/drop uploads into Anki's media folder. */
  function editable(el) {
    el.contentEditable = "true";
    el.classList.add("edit");
    const insertImages = async files => {
      for (const f of files) {
        if (!f.type.startsWith("image/")) continue;
        const fd = new FormData();
        fd.append("file", f, f.name && f.name !== "image.png" ? f.name : `pasted-${Date.now()}.png`);
        try {
          const r = await api("POST", "api/media", fd);
          el.focus();
          document.execCommand("insertHTML", false, `<img src="${esc(r.url)}">`);
        } catch (e) { fail(e); }
      }
    };
    el.addEventListener("paste", e => {
      const files = [...(e.clipboardData?.files || [])];
      e.preventDefault();
      if (files.length) return insertImages(files);
      const text = e.clipboardData.getData("text/plain");
      document.execCommand("insertText", false, text);
    });
    el.addEventListener("drop", e => {
      const files = [...(e.dataTransfer?.files || [])];
      if (files.length) { e.preventDefault(); insertImages(files); }
    });
    return el;
  }

  /* ------------------------------------------------ stats / streak */
  async function refreshStats() {
    try { stats = await api("GET", "api/stats"); paintStreak(); } catch (e) {}
    return stats;
  }

  function paintStreak() {
    if (!stats) return;
    const pill = document.getElementById("dayStreak");
    pill.querySelector("b").textContent = stats.streak;
    pill.classList.toggle("lit", stats.today > 0);
    pill.title = stats.today > 0 ? `${stats.streak}-day streak - you studied today!` : `Study today to keep your ${stats.streak}-day streak`;
  }

  /** Count study activity locally so goal / streak celebrations are instant. */
  function bumpToday(n = 1) {
    if (!stats) return;
    const before = stats.today;
    const wasBurning = before === 0 && Forest.isBurning(stats);
    const B = Forest.BIOMES[Forest.biomeNow(stats)] || Forest.BIOMES.forest;
    stats.today += n;
    if (stats.todayDate) stats.days = { ...stats.days, [stats.todayDate]: (stats.days?.[stats.todayDate] || 0) + n };
    if (before === 0) {
      stats.streak += 1;
      const grown = `${B.space ? "a new star is lit ⭐" : `a new ${B.one} is planted 🌱`}`;
      setTimeout(() => wasBurning
        ? (B.space ? FX.banner("✨ Stardust!", "Your stars stopped burning out - check your galaxy on Home")
          : FX.banner("🌧️ Rain!", "You put out the fire - check your landscape on Home"))
        : FX.banner(`🔥 Day ${stats.streak}!`, `${stats.streak === 1 ? "Streak started" : "Streak extended"} - ${grown}`), 400);
    }
    if (before < stats.dailyGoal && stats.today >= stats.dailyGoal) {
      setTimeout(() => FX.celebrate("Daily goal! 🎯", `${stats.dailyGoal} cards studied today`), 900);
    }
    paintStreak();
  }

  /* ------------------------------------------------ router */
  function route(pattern, fn) { routes.push([new RegExp("^" + pattern.replace(/:(\w+)/g, "(?<$1>[^/]+)") + "$"), fn]); }

  function onKey(fn) { keyHandler = fn; }
  document.addEventListener("keydown", e => {
    if (!keyHandler || !document.getElementById("modal").hidden) return;
    const tag = (e.target.tagName || "").toLowerCase();
    if ((tag === "input" || tag === "textarea" || e.target.isContentEditable) && e.key !== "Enter" && e.key !== "Escape") return;
    keyHandler(e);
  });

  // remember where you were, so Settings can send you back there
  let curPath = null, prevPath = null;
  const BACK_LABELS = [
    [/^\/deck\/\d+\/learn$/, "Learn"], [/^\/deck\/\d+\/flashcards$/, "Flashcards"], [/^\/deck\/\d+\/match$/, "Match"],
    [/^\/deck\/\d+\/review$/, "Spaced review"], [/^\/deck\/\d+\/add$/, "Add cards"], [/^\/deck\/\d+/, "your deck"],
    [/^\/create$/, "Create"], [/^\/$/, "Home"],
  ];
  function backLink() {
    const p = prevPath && prevPath !== "/settings" ? prevPath : "/";
    const label = (BACK_LABELS.find(([re]) => re.test(p)) || [0, "where you were"])[1];
    return `<a href="#${esc(p)}" class="muted back-link">← Back to ${label}</a>`;
  }

  async function render() {
    const path = location.hash.replace(/^#/, "") || "/";
    if (path !== curPath) { if (curPath && curPath !== "/settings") prevPath = curPath; curPath = path; }
    if (cleanup) { try { cleanup(); } catch (e) {} cleanup = null; }
    keyHandler = null;
    FX.reset();
    document.querySelectorAll("[data-nav]").forEach(a => a.classList.toggle("active",
      (a.dataset.nav === "home" && path === "/") || (a.dataset.nav === "create" && path === "/create")));
    for (const [re, fn] of routes) {
      const m = path.match(re);
      if (m) {
        view.innerHTML = "";
        window.scrollTo(0, 0);
        try { cleanup = (await fn(m.groups || {})) || null; } catch (e) { fail(e); view.innerHTML = `<div class="empty"><div class="emoji">😵</div><h2>Something went wrong</h2><p class="muted">${esc(e.message)}</p><a class="btn" href="#/">Go home</a></div>`; }
        return;
      }
    }
    location.hash = "#/";
  }
  addEventListener("hashchange", render);

  const go = path => { if (location.hash === "#" + path) render(); else location.hash = "#" + path; };

  /* ------------------------------------------------ home */
  function heatmapHtml(days) {
    const today = new Date();
    const cells = [];
    const start = new Date(today);
    start.setDate(start.getDate() - 20 * 7 + 1);
    start.setDate(start.getDate() - start.getDay()); // start on a Sunday so rows line up by weekday
    for (let d = new Date(start); d <= today; d.setDate(d.getDate() + 1)) {
      const local = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
      const n = days[local] || 0;
      const l = n === 0 ? 0 : n < 10 ? 1 : n < 30 ? 2 : n < 80 ? 3 : 4;
      cells.push(`<i data-l="${l}" title="${local}: ${plural(n, "card")}"></i>`);
    }
    return `<div class="heatmap">${cells.join("")}</div>`;
  }

  function ring(value, goal) {
    const r = 38, c = 2 * Math.PI * r, pct = Math.min(1, value / goal);
    return `<svg class="ring" viewBox="0 0 92 92"><circle class="track" cx="46" cy="46" r="${r}"/>
      <circle class="bar" cx="46" cy="46" r="${r}" stroke-dasharray="${c}" stroke-dashoffset="${c * (1 - pct)}"/>
      <text x="46" y="53" text-anchor="middle">${pct >= 1 ? "✓" : Math.round(pct * 100) + "%"}</text></svg>`;
  }

  function greeting() {
    const hr = new Date().getHours();
    return hr < 12 ? "Good morning" : hr < 18 ? "Good afternoon" : "Good evening";
  }

  route("/", async () => {
    const { decks, stats: s } = await api("GET", "api/decks");
    stats = s; paintStreak();
    const due = decks.filter(d => d.depth === 0).reduce((a, d) => a + d.new + d.learn + d.review, 0);
    const lit = s.today > 0;
    view.appendChild(h(`<div>
      <h1>${greeting()}! 👋</h1>
      <p class="muted" style="margin-top:-4px">${due ? `You have <b>${plural(due, "card")}</b> ready for spaced review today.` : "You're all caught up on spaced review. Try Learn mode to master something new!"}</p>
      ${s.backupDue ? `<div class="panel row" style="margin-top:14px;padding:12px 16px;gap:12px"><span>💾 Your decks are saved only in this browser. ${s.lastBackup ? "It's been a while since your last backup." : "Download a backup so you never lose them."}</span>
        <span class="spacer"></span><a class="btn btn-sm btn-primary" href="api/export" id="homeBackup">Download backup</a></div>` : ""}
      <div class="hero section" style="margin-top:20px">
        <div class="panel">
          <div class="streak-card">
            <div class="big-flame ${lit ? "lit" : ""}">🔥</div>
            <div>
              <div class="streak-num">${plural(s.streak, "day")}</div>
              <div class="muted">${lit ? "Streak safe for today. Nice work!" : s.streak ? "Study today to keep your streak alive!" : "Study today to start a streak!"}</div>
              <div class="muted" style="font-size:.85rem">Best: ${plural(s.bestStreak, "day")}</div>
            </div>
          </div>
          ${heatmapHtml(s.days)}
        </div>
        <div class="panel goal">
          ${ring(s.today, s.dailyGoal)}
          <div>
            <h2 style="margin-bottom:4px">Daily goal</h2>
            <div><b>${s.today}</b> / ${s.dailyGoal} cards today</div>
            <div class="muted" style="font-size:.85rem">${s.totalCards.toLocaleString()} cards in your collection</div>
            <a href="#/settings" style="font-size:.85rem">Change goal</a>
          </div>
        </div>
      </div>
      <div class="panel section" style="margin-top:20px">
        <h2 style="margin-bottom:12px">🌳 Your streak forest</h2>
        <div id="forest"></div>
      </div>
      <div id="classDecks"></div>
      <div class="section">
        <div class="row" style="margin-bottom:14px">
          <h2 style="margin:0">Your decks</h2><span class="spacer"></span>
          <button class="btn btn-sm" id="importBtn">⬆ Import from Anki</button>
          <button class="btn btn-sm" id="quizletBtn">⬆ Import from Quizlet</button>
          <a class="btn btn-sm btn-primary" href="#/create">+ New deck</a>
        </div>
        <div class="decks" id="decks"></div>
      </div>
    </div>`));
    Forest.render(view.querySelector("#forest"), s);
    const grid = view.querySelector("#decks");
    if (!decks.length) {
      grid.replaceWith(h(`<div class="panel empty"><div class="emoji">📚</div><h2>No decks yet</h2>
        <p class="muted">Create your first deck, or import one you made in Anki.</p>
        <a class="btn btn-primary" href="#/create">Create a deck</a></div>`));
    }
    renderDeckTiles(grid, deckTree(decks));
    classDecksPanel(view.querySelector("#classDecks"), decks);
    const hb = view.querySelector("#homeBackup");
    if (hb) hb.addEventListener("click", () => { toast("Preparing your backup... check your downloads"); setTimeout(() => hb.closest(".panel").remove(), 400); });
    view.querySelector("#importBtn").onclick = importDialog;
    view.querySelector("#quizletBtn").onclick = () => { openQuizletOnCreate = true; go("/create"); };
  });

  /* ------------------------------------------------ class decks
   * .apkg files in the Quizki repo's shared/ folder, published with the website. Anyone can add one with a tap;
   * added decks update themselves when the file changes (new and edited cards come in, progress is kept). */
  const CLASS_KEY = "quizki.classDecks";
  const CLASS_REMOTE = "https://trslade.github.io/Quizki/shared/"; // used when this copy has no shared/ folder of its own (desktop app)
  const classSubs = () => { try { return JSON.parse(localStorage.getItem(CLASS_KEY)) || {}; } catch { return {}; } };
  const saveClassSubs = v => { try { localStorage.setItem(CLASS_KEY, JSON.stringify(v)); } catch {} };
  function forgetClassDeck(topName) {
    const s = classSubs();
    for (const k of Object.keys(s)) if ((s[k].decks || []).includes(topName)) delete s[k];
    saveClassSubs(s);
  }
  async function classIndex() {
    for (const base of ["shared/", CLASS_REMOTE]) {
      try {
        const r = await fetch(base + "index.json", { cache: "no-store" });
        if (!r.ok) continue;
        const j = await r.json();
        if (Array.isArray(j.decks) && j.decks.length) return { base, list: j.decks };
      } catch (e) { /* offline, or no shared folder here */ }
    }
    return { base: "", list: [] };
  }
  async function addClassDeck(base, d) {
    const r = await fetch(base + encodeURIComponent(d.file), { cache: "no-store" });
    if (!r.ok) throw new Error(`Couldn't download "${d.title}" (${r.status})`);
    const fd = new FormData();
    fd.append("file", new File([await r.blob()], d.file));
    fd.append("shared", "1"); // cards only: nobody gets the exporter's scheduling or history
    const res = await api("POST", "api/import", fd);
    const s = classSubs();
    s[d.file] = { version: d.version, title: d.title, decks: [...new Set((res.decks || []).map(n => n.split("::")[0]))] };
    saveClassSubs(s);
    return res;
  }
  const mb = n => `${(n / 1048576).toFixed(n >= 10485760 ? 0 : 1)} MB`;
  let classUpdating = false;

  async function classDecksPanel(el, decks) {
    const { base, list } = await classIndex();
    if (!list.length || !el.isConnected) return;
    // a class deck whose decks were all deleted (e.g. in Anki) stops updating
    const have = new Set(decks.map(d => d.name)), s = classSubs();
    for (const [k, v] of Object.entries(s)) if (v.decks && v.decks.length && !v.decks.some(n => have.has(n))) delete s[k];
    saveClassSubs(s);

    const paint = () => {
      const subs = classSubs();
      el.innerHTML = `<div class="section">
        <div class="row" style="margin-bottom:14px;gap:12px"><h2 style="margin:0">🎓 Class decks</h2>
          <span class="muted" style="font-size:.9rem">Shared with the whole class. Add one and it keeps itself up to date.</span></div>
        <div class="class-decks">${list.map((d, i) => {
          const on = subs[d.file];
          return `<div class="class-deck panel">
            <div class="cd-main"><b>${esc(d.title)}</b>${d.description ? `<div class="muted">${esc(d.description)}</div>` : ""}<small class="muted">${mb(d.size)}</small></div>
            ${on ? `<div class="cd-on"><span class="badge ok">✓ Added · auto-updates</span><button class="btn btn-ghost btn-sm" data-stop="${i}" title="Keep the cards, but stop pulling in changes">Stop updates</button></div>`
              : `<button class="btn btn-sm btn-primary" data-add="${i}">+ Add</button>`}</div>`;
        }).join("")}</div></div>`;
      el.querySelectorAll("[data-add]").forEach(b => (b.onclick = async () => {
        const d = list[+b.dataset.add];
        b.disabled = true; b.textContent = "Adding…";
        try {
          await addClassDeck(base, d);
          toast(`Added "${d.title}"`);
          FX.burst(innerWidth / 2, innerHeight / 3, 60);
          reloadNotetypeCss(); render();
        } catch (e) { b.disabled = false; b.textContent = "+ Add"; fail(e); }
      }));
      el.querySelectorAll("[data-stop]").forEach(b => (b.onclick = () => {
        const subs = classSubs(); delete subs[list[+b.dataset.stop].file]; saveClassSubs(subs);
        toast("Updates stopped. Your cards stay."); paint();
      }));
    };
    paint();

    // you changed a class deck: bring the new version into everyone's collection (once at a time)
    const stale = list.filter(d => s[d.file] && s[d.file].version !== d.version);
    if (!stale.length || classUpdating) return;
    classUpdating = true;
    let changed = 0;
    try {
      for (const d of stale) {
        try {
          const r = await addClassDeck(base, d);
          changed++;
          toast(`📚 "${d.title}" was updated${r.new ? ` · ${plural(r.new, "new card")}` : ""}${r.updated ? ` · ${r.updated} edited` : ""}`);
        } catch (e) { console.warn("class deck update failed", e); }
      }
    } finally { classUpdating = false; }
    if (changed && location.hash.replace(/^#/, "") in { "": 1, "/": 1 }) { reloadNotetypeCss(); render(); }
  }

  /* ------------------------------------------------ deck tiles (folders for subdecks) */
  // Anki subdecks ("Parent::Child") become folder tiles: tap to drop down the categories inside.
  function deckTree(decks) {
    const byName = new Map(), roots = [];
    for (const d of decks) {
      const node = { ...d, children: [] };
      byName.set(d.name, node);
      const parts = d.name.split("::");
      let parent = null;
      for (let i = parts.length - 1; i > 0 && !parent; i--) parent = byName.get(parts.slice(0, i).join("::"));
      if (parent) { node.crumb = ""; parent.children.push(node); }
      else { node.crumb = parts.length > 1 ? parts.slice(0, -1).join(" › ") : ""; roots.push(node); }
    }
    return roots;
  }

  const OPEN_KEY = "quizki.openFolders";
  const openFolders = new Set((() => { try { return JSON.parse(localStorage.getItem(OPEN_KEY)) || []; } catch { return []; } })());
  const saveOpen = () => { try { localStorage.setItem(OPEN_KEY, JSON.stringify([...openFolders])); } catch {} };
  const countLeaves = n => n.children.reduce((a, c) => a + 1 + countLeaves(c), 0);

  function renderDeckTiles(grid, nodes) {
    for (const d of nodes) {
      const dueN = d.new + d.learn + d.review;
      const mpct = d.total ? Math.round(100 * d.mastered / d.total) : 0;
      const kids = d.children.length;
      const trash = `<button type="button" class="deck-trash" data-trash title="Delete ${esc(d.short)}" aria-label="Delete ${esc(d.short)}">🗑️</button>`;
      const body = `${trash}
        ${d.crumb ? `<div class="parent">${esc(d.crumb)}</div>` : ""}
        <h3>${kids ? "📁 " : ""}${esc(d.short)}</h3>
        <div class="badges">
          <span class="badge">${plural(d.total, "card")}</span>
          ${kids ? `<span class="badge">${countLeaves(d)} ${countLeaves(d) === 1 ? "category" : "categories"}</span>` : ""}
          ${dueN ? `<span class="badge due">${dueN} due</span>` : d.total ? `<span class="badge ok">✓ caught up</span>` : ""}
        </div>
        <span class="spacer"></span>
        <div><div class="progress-label"><span>Learn mastery</span><span>${mpct}%</span></div>
        <div class="meter"><span class="m-good" style="width:${mpct}%"></span></div></div>`;
      const hookTrash = tile => tile.querySelector("[data-trash]").addEventListener("click", async e => {
        e.preventDefault(); e.stopPropagation();
        const total = d.total;
        const what = kids ? `This deletes the deck, its ${countLeaves(d)} ${countLeaves(d) === 1 ? "category" : "categories"} and all ${plural(total, "card")} in them.` : `This deletes the deck and all ${plural(total, "card")} in it.`;
        if (!(await confirmBox(`Delete "${d.short}"?`, `${what} This can't be undone.`))) return;
        try {
          await api("DELETE", `api/decks/${d.id}`);
          if (!d.name.includes("::")) forgetClassDeck(d.name); // a deleted class deck stops updating (add it again any time)
          toast("Deck deleted"); render();
        } catch (err) { fail(err); }
      });
      if (!kids) { const tile = h(`<a class="deck-card" href="#/deck/${d.id}">${body}</a>`); hookTrash(tile); grid.appendChild(tile); continue; }

      const key = String(d.id);
      const tile = h(`<div class="deck-card folder" role="button" tabindex="0" aria-expanded="false">${body}
        <div class="folder-foot"><span class="folder-toggle">Show categories <span class="chev">▾</span></span>
          <a class="btn btn-sm btn-primary" href="#/deck/${d.id}" title="Study every card in ${esc(d.short)}">Study all</a></div></div>`);
      const drawer = h(`<div class="subdecks"><div class="decks"></div></div>`);
      hookTrash(tile);
      renderDeckTiles(drawer.firstElementChild, d.children);
      const set = open => {
        tile.classList.toggle("open", open); drawer.classList.toggle("open", open);
        tile.setAttribute("aria-expanded", open);
        tile.querySelector(".folder-toggle").firstChild.textContent = open ? "Hide categories " : "Show categories ";
        open ? openFolders.add(key) : openFolders.delete(key); saveOpen();
      };
      const toggle = e => { if (e.target.closest("a,[data-trash]")) return; set(!tile.classList.contains("open")); };
      tile.addEventListener("click", toggle);
      tile.addEventListener("keydown", e => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); toggle(e); } });
      grid.append(tile, drawer);
      set(openFolders.has(key));
    }
  }

  /* ------------------------------------------------ import .apkg */
  function importDialog() {
    return modal(`<h2>Import from Anki</h2>
      <p class="muted">Choose an <b>.apkg</b> file. In Anki desktop: click the gear next to a deck → <i>Export</i> → "Anki Deck Package (.apkg)".
      Shared decks from <a href="https://ankiweb.net/shared/decks" target="_blank" rel="noopener">AnkiWeb</a> work too. Your review history comes along.</p>
      <input type="file" class="input" accept=".apkg" id="apkg">
      <p class="muted" id="impStatus"></p>
      <div class="actions"><button class="btn" data-close>Cancel</button><button class="btn btn-primary" id="go">Import</button></div>`,
      (box, close) => {
        box.querySelector("#go").onclick = async () => {
          const f = box.querySelector("#apkg").files[0];
          if (!f) return toast("Pick a file first", true);
          const st = box.querySelector("#impStatus");
          st.textContent = "Importing... big decks can take a minute.";
          box.querySelector("#go").disabled = true;
          try {
            const fd = new FormData(); fd.append("file", f);
            const r = await api("POST", "api/import", fd);
            close();
            toast(`Imported ${plural(r.new, "new note")}${r.updated ? `, updated ${r.updated}` : ""}${r.duplicate ? `, skipped ${r.duplicate} duplicates` : ""}`);
            FX.burst(innerWidth / 2, innerHeight / 3, 60);
            reloadNotetypeCss();
            go("/");
          } catch (e) { st.textContent = ""; box.querySelector("#go").disabled = false; fail(e); }
        };
      });
  }

  /* ------------------------------------------------ deck page */
  async function deckInfo(id) {
    const { decks } = await api("GET", "api/decks");
    const d = decks.find(x => String(x.id) === String(id));
    if (!d) throw new Error("That deck doesn't exist anymore.");
    return d;
  }

  route("/deck/:id", async ({ id }) => {
    const [d, { notes }] = await Promise.all([deckInfo(id), api("GET", `api/decks/${id}/notes`)]);
    const dueN = d.new + d.learn + d.review;
    view.appendChild(h(`<div>
      <a href="#/" class="muted">← All decks</a>
      <div class="deck-head" style="margin-top:8px">
        <div style="flex:1;min-width:240px"><h1 style="margin-bottom:4px">${esc(d.short)}</h1>
          <div class="muted">${plural(d.total, "card")} · ${d.mastered} mastered in Learn</div></div>
        <div class="row">
          <a class="btn btn-sm" href="#/deck/${id}/add">+ Add cards</a>
          <button class="btn btn-sm" id="more">⋯ More</button>
        </div>
      </div>
      <label class="check star-only" id="soWrap" title="Learn, Flashcards and Match use only the cards you starred"><input type="checkbox" id="so" ${starredOnly(id) ? "checked" : ""}>
        <span>⭐ Study only my starred cards (<span class="sc"></span>)</span></label>
      <div class="modes">
        <a class="mode feature" href="#/deck/${id}/learn"><span class="ico">🎯</span><b>Learn</b><small>Multiple choice → typing, until you master it</small></a>
        <a class="mode" href="#/deck/${id}/flashcards"><span class="ico">🃏</span><b>Flashcards</b><small>Flip through and sort what you know</small></a>
        <a class="mode" href="#/deck/${id}/review"><span class="ico">🧠</span><b>Spaced review</b><small>${dueN ? `${dueN} due · smart scheduling` : "All caught up!"}</small></a>
        <a class="mode" href="#/deck/${id}/match"><span class="ico">⚡</span><b>Match</b><small>Race the clock pairing cards</small></a>
      </div>
      <div class="row" style="margin-bottom:12px"><h2 style="margin:0">Cards in this deck (${notes.length})</h2>
        <div class="seg" id="starFilter"><button data-v="all" class="on">All</button><button data-v="star">⭐ Starred (<span class="sc"></span>)</button></div>
        <span class="spacer"></span>
        <input class="input" id="filter" placeholder="🔍 Search cards" style="max-width:260px;padding:8px 12px"></div>
      <div class="term-list" id="terms"></div>
    </div>`));

    const list = view.querySelector("#terms");
    if (!notes.length) list.appendChild(h(`<div class="panel empty"><div class="emoji">✏️</div><h2>This deck is empty</h2><a class="btn btn-primary" href="#/deck/${id}/add">Add cards</a></div>`));
    const rows = notes.map(n => {
      const basic = n.fields.length === 2 && !n.cloze;
      const el = basic
        ? h(`<div class="term"><div class="f card-content ${nt(n.mid)}">${toDisplay(n.fields[0])}</div><div class="b card-content ${nt(n.mid)}">${toDisplay(n.fields[1])}</div>
            <div class="term-actions">${starHtml(isStarredTags(n.tags))}<button class="btn btn-ghost btn-sm" data-a="edit" title="Edit">✏️</button><button class="btn btn-ghost btn-sm" data-a="del" title="Delete">🗑️</button></div></div>`)
        : h(`<div class="term generic"><div class="card-content ${nt(n.mid)}">${n.fields.map((f, i) => f ? `<div class="tlabel">${esc(n.fieldNames[i])}</div><div>${toDisplay(f)}</div>` : "").join("")}
            <div class="tlabel" style="margin-top:6px">${esc(n.type)}</div></div>
            <div class="term-actions">${starHtml(isStarredTags(n.tags))}<button class="btn btn-ghost btn-sm" data-a="edit" title="Edit">✏️</button><button class="btn btn-ghost btn-sm" data-a="del" title="Delete">🗑️</button></div></div>`);
      el._star = isStarredTags(n.tags);
      const star = el.querySelector(".star-btn");
      star.onclick = async () => {
        const on = !el._star;
        el._star = on; paintStar(star, on); paintStars(); // show it right away; undo if saving fails
        if (!(await setStar(n.id, on))) { el._star = !on; paintStar(star, !on); paintStars(); }
        else n.tags = (on ? n.tags + " marked" : n.tags.split(/\s+/).filter(t => t.toLowerCase() !== "marked").join(" ")).trim();
      };
      el.querySelector('[data-a="del"]').onclick = async () => {
        if (!(await confirmBox("Delete this card?", "This removes the note and its review history. You can't undo this here."))) return;
        try { await api("DELETE", `api/notes/${n.id}`); el.remove(); toast("Card deleted"); } catch (e) { fail(e); }
      };
      el.querySelector('[data-a="edit"]').onclick = () => editNote(n, el);
      el._text = (n.fields.join(" ") + " " + n.tags).replace(/<[^>]+>/g, " ").toLowerCase();
      list.appendChild(el);
      return el;
    });
    let starView = false;
    const applyFilter = () => {
      const q = view.querySelector("#filter").value.toLowerCase().trim();
      rows.forEach(r => (r.style.display = (!q || r._text.includes(q)) && (!starView || r._star) ? "" : "none"));
    };
    function paintStars() {
      const n = rows.filter(r => r._star).length;
      view.querySelectorAll(".sc").forEach(s => (s.textContent = n));
      view.querySelector("#soWrap").hidden = !n;
      applyFilter();
    }
    view.querySelector("#filter").oninput = applyFilter;
    view.querySelector("#starFilter").onclick = e => {
      const b = e.target.closest("button"); if (!b) return;
      starView = b.dataset.v === "star";
      view.querySelectorAll("#starFilter button").forEach(x => x.classList.toggle("on", x === b));
      applyFilter();
    };
    view.querySelector("#so").onchange = e => setStarredOnly(id, e.target.checked);
    paintStars();
    view.querySelector("#more").onclick = () => deckMenu(d);
  });

  function editNote(n, rowEl) {
    const card = h(`<div class="edit-card"><div class="ec-head">${esc(n.type)}<span class="spacer"></span>
      <button class="btn btn-sm btn-ghost" data-a="cancel">Cancel</button><button class="btn btn-sm btn-primary" data-a="save">Save</button></div>
      <div class="ec-body card-content ${nt(n.mid)} ${n.fields.length > 2 ? "many" : ""}"></div>
      <div style="padding:0 18px 14px"><div class="field-label">Tags</div><input class="input" data-a="tags" value="${esc(n.tags)}" placeholder="space separated" style="padding:6px 10px"></div></div>`);
    const body = card.querySelector(".ec-body");
    const eds = n.fields.map((f, i) => {
      const wrap = h(`<div><div class="edit-host"></div><div class="field-label">${esc(n.fieldNames[i])}</div></div>`);
      const ed = editable(wrap.querySelector(".edit-host"));
      ed.innerHTML = toDisplay(f);
      body.appendChild(wrap);
      return ed;
    });
    rowEl.replaceWith(card);
    eds[0].focus();
    card.querySelector('[data-a="cancel"]').onclick = () => render();
    card.querySelector('[data-a="save"]').onclick = async () => {
      try {
        await api("PUT", `api/notes/${n.id}`, { fields: eds.map(e => toStore(e.innerHTML)), tags: card.querySelector('[data-a="tags"]').value });
        toast("Saved ✓");
        render();
      } catch (e) { fail(e); }
    };
  }

  function deckMenu(d) {
    modal(`<h2>${esc(d.short)}</h2>
      <div class="opt-group">
        <button class="btn" data-a="rename">✏️ Rename deck</button>
        <a class="btn" href="api/decks/${d.id}/export">⬇ Export as Anki deck (.apkg)</a>
        <a class="btn" href="api/decks/${d.id}/export?scheduling=0">⬇ Export for sharing (no progress)</a>
        <button class="btn" data-a="quizlet">📋 Export to Quizlet</button>
        <button class="btn" data-a="reset">↺ Reset Learn progress</button>
        <button class="btn btn-danger" data-a="delete">🗑️ Delete deck</button>
      </div>
      <div class="actions"><button class="btn" data-close>Close</button></div>`, (box, close) => {
      box.querySelectorAll("a.btn").forEach(a => a.addEventListener("click", () => setTimeout(() => { close(); toast("Exporting... check your downloads"); }, 50)));
      box.querySelector('[data-a="rename"]').onclick = async () => {
        close();
        const name = await modal(`<h2>Rename deck</h2><input class="input" id="nm" value="${esc(d.name)}">
          <p class="muted" style="font-size:.85rem">Tip: use <b>::</b> to nest decks, like <i>Biology::Cells</i>.</p>
          <div class="actions"><button class="btn" data-close>Cancel</button><button class="btn btn-primary" id="ok">Save</button></div>`,
          (b, c) => { const i = b.querySelector("#nm"); b.querySelector("#ok").onclick = () => c(i.value); i.onkeydown = e => { if (e.key === "Enter") c(i.value); }; });
        if (name && name.trim()) { try { await api("PATCH", `api/decks/${d.id}`, { name: name.trim() }); render(); } catch (e) { fail(e); } }
      };
      box.querySelector('[data-a="quizlet"]').onclick = () => { close(); quizletExport(d).catch(fail); };
      box.querySelector('[data-a="reset"]').onclick = async () => {
        close();
        if (await confirmBox("Reset Learn progress?", "Your Learn mode mastery for this deck goes back to zero. Spaced-review scheduling is not affected.", "Reset")) {
          await api("PUT", `api/decks/${d.id}/learn`, { state: {} }); render(); toast("Learn progress reset");
        }
      };
      box.querySelector('[data-a="delete"]').onclick = async () => {
        close();
        if (await confirmBox(`Delete "${d.short}"?`, `This deletes the deck and all ${d.total} cards in it, including subdecks.`)) {
          try { await api("DELETE", `api/decks/${d.id}`); toast("Deck deleted"); go("/"); } catch (e) { fail(e); }
        }
      };
    });
  }

  /* ------------------------------------------------ create / add cards */
  function cardEditor(container, n) {
    const rows = [];
    const add = (front = "", back = "", focus = false) => {
      const el = h(`<div class="edit-card"><div class="ec-head"><span class="num"></span><span class="spacer"></span>
        <button class="btn btn-ghost btn-sm" title="Delete" tabindex="-1">🗑️</button></div>
        <div class="ec-body"><div><div class="fh"></div><div class="field-label">Term / front</div></div>
        <div><div class="bh"></div><div class="field-label">Definition / back</div></div></div></div>`);
      const f = editable(el.querySelector(".fh")); f.dataset.placeholder = "Enter term"; f.innerHTML = front;
      const b = editable(el.querySelector(".bh")); b.dataset.placeholder = "Enter definition  (paste or drop an image)"; b.innerHTML = back;
      const row = { el, f, b };
      el.querySelector("button").onclick = () => { rows.splice(rows.indexOf(row), 1); el.remove(); renum(); };
      // Tab out of the last definition creates a new card, like Quizlet.
      b.addEventListener("keydown", e => { if (e.key === "Tab" && !e.shiftKey && rows[rows.length - 1] === row) { e.preventDefault(); add("", "", true); } });
      container.appendChild(el);
      rows.push(row);
      renum();
      if (focus) f.focus();
      return row;
    };
    const renum = () => rows.forEach((r, i) => (r.el.querySelector(".num").textContent = i + 1));
    for (let i = 0; i < n; i++) add();
    return {
      add,
      rows,
      values: () => rows.map(r => ({ front: toStore(r.f.innerHTML), back: toStore(r.b.innerHTML) })).filter(c => c.front.trim() || c.back.trim()),
      fill(cards) {
        // replace trailing empty rows first
        for (const r of rows.filter(r => !r.f.textContent.trim() && !r.b.textContent.trim() && !r.f.querySelector("img") && !r.b.querySelector("img"))) { r.el.remove(); rows.splice(rows.indexOf(r), 1); }
        cards.forEach(c => add(esc(c.front).replace(/\n/g, "<br>"), esc(c.back).replace(/\n/g, "<br>")));
        renum();
      },
    };
  }

  const QUIZLET_STEPS = `<ol class="muted" style="margin:0 0 12px;padding-left:20px;font-size:.92rem">
      <li>Open the set on <b>quizlet.com</b> (in a browser, not the phone app).</li>
      <li><b>Your own set:</b> click <b>⋯</b> (more) → <b>Export</b>, leave <b>Tab</b> and <b>New line</b> selected, click <b>Copy text</b>, and paste it below.</li>
      <li><b>Someone else's set</b> (no Export option): scroll down to <b>Terms in this set</b>, select everything from the first term to the last definition, copy it, and paste it below. Quizki reads the term from the first line of each card and the definition from the lines under it.</li>
    </ol><p class="muted" style="font-size:.85rem;margin-top:-4px">Only text comes across from Quizlet. Images and audio don't.</p>`;

  /** Bulk import from pasted text or a .txt/.csv/.tsv file (Quizlet export, Word, Excel, Sheets...). */
  function pasteImport(onDone, { quizlet = false } = {}) {
    modal(`<h2>${quizlet ? "Import from Quizlet" : "Import your data"}</h2>
      ${quizlet ? QUIZLET_STEPS : `<p class="muted">Paste from Word, Excel, Google Sheets, a Quizlet export, etc. One card per line.</p>`}
      <textarea class="input" id="raw" rows="8" placeholder="Word 1&#9;Definition 1&#10;Word 2&#9;Definition 2"></textarea>
      <div class="row" style="margin-top:8px"><label class="btn btn-sm" style="cursor:pointer">📄 Or choose a file (.txt, .csv, .tsv)
        <input type="file" id="file" accept=".txt,.csv,.tsv,text/plain,text/csv" hidden></label></div>
      <div class="row" style="margin-top:14px;align-items:flex-start;gap:30px">
        <div><b>Between term and definition</b><div class="seg" id="sep1" style="margin-top:6px">
          <button data-v="auto" class="on">Auto</button><button data-v="tab">Tab</button><button data-v=",">Comma</button><button data-v=" - ">Dash</button><button data-v="nl">New line</button><button data-v="custom">Custom</button></div>
          <input class="input" id="c1" placeholder="Custom separator" style="margin-top:6px;padding:6px 10px;max-width:200px" hidden></div>
        <div><b>Between cards</b><div class="seg" id="sep2" style="margin-top:6px">
          <button data-v="nl" class="on">New line</button><button data-v="blank">Blank line</button><button data-v=";">Semicolon</button><button data-v="custom">Custom</button></div>
          <input class="input" id="c2" placeholder="Custom separator" style="margin-top:6px;padding:6px 10px;max-width:200px" hidden></div>
      </div>
      <p class="muted" id="prev" style="margin-top:12px"></p>
      <div class="actions"><button class="btn" data-close>Cancel</button><button class="btn btn-primary" id="ok">Import</button></div>`,
      (box, close) => {
        const raw = box.querySelector("#raw");
        let m1 = "auto", m2 = "nl";
        const unquote = v => v.trim().replace(/^"((?:[^"]|"")*)"$/, (x, y) => y.replace(/""/g, '"'));
        const csvSplit = line => {
          // minimal CSV: the first comma outside quotes splits term / definition
          const m = line.match(/^\s*"((?:[^"]|"")*)"\s*,(.*)$/);
          if (m) return [m[1].replace(/""/g, '"'), unquote(m[2])];
          const i = line.indexOf(",");
          return i < 0 ? [line, ""] : [line.slice(0, i), unquote(line.slice(i + 1))];
        };
        // Copying a set's page (not its Export) gives the term on one line, the definition on the
        // line(s) under it, and a blank line between cards. Also handles plain alternating lines.
        const BLANK = /\n[ \t]*\n/;
        const blocksOf = text => text.split(BLANK).map(b => b.trim()).filter(Boolean);
        const isLineMode = text => {
          if (m1 === "nl") return true;
          if (m1 !== "auto" || text.includes("\t")) return false;
          const blocks = blocksOf(text);
          return blocks.length > 1 && blocks.filter(b => b.includes("\n")).length >= blocks.length * 0.8;
        };
        const parseLines = text => {
          const toCard = block => {
            const lines = block.split("\n").map(l => l.trim()).filter(Boolean);
            return { front: lines[0] || "", back: lines.slice(1).join("\n") };
          };
          if (m2 !== "nl") {
            const rowSep = m2 === "blank" ? BLANK : m2 === "custom" ? box.querySelector("#c2").value || BLANK : m2;
            return text.split(rowSep).map(toCard);
          }
          const blocks = blocksOf(text);
          if (blocks.length > 1 && blocks.some(b => b.includes("\n"))) return blocks.map(toCard);
          // no blank lines between cards, or one line per block: pair lines up (term, definition, term...)
          const lines = blocks.flatMap(b => b.split("\n")).map(l => l.trim()).filter(Boolean);
          const out = [];
          for (let i = 0; i < lines.length; i += 2) out.push({ front: lines[i], back: lines[i + 1] || "" });
          return out;
        };
        // Quizlet's set page groups terms under progress headings ("Mastered (2)", "Select these 2"...);
        // a copied page carries them along, so drop those lines.
        const QUIZLET_UI = /^[ \t]*(?:Terms in this set|Mastered|Still learning|Not studied|Learning|Familiar|Unfamiliar)[ \t]*\(\d+\)[ \t]*$|^[ \t]*Select these \d+[ \t]*$|^[ \t]*You(?:'|\u2019|\s)[^\n]{0,40}\bthese terms\b[^\n]*$/gim;
        // Copied Quizlet set page: 2 or more empty lines in a row start a new card. The first line after
        // the gap is the term; every line up to the next gap is the answer, single empty lines included.
        const QUIZLET_GAP = /\n(?:[ \t]*\n){2,}/;
        const parse = () => {
          const text = raw.value.replace(/\r\n?/g, "\n").replace(/\u00a0/g, " ").replace(QUIZLET_UI, "");
          if ((m1 === "auto" || m1 === "nl") && m2 === "nl" && !text.includes("\t") && QUIZLET_GAP.test(text.trim())) {
            return text.split(QUIZLET_GAP).map(b => b.trim()).filter(Boolean).map(block => {
              const [front, ...rest] = block.split("\n").map(l => l.trim());
              return { front, back: rest.join("\n").replace(/\n{2,}/g, "\n\n").trim() };
            });
          }
          if (isLineMode(text)) return parseLines(text).map(c => ({ front: c.front.trim(), back: c.back.trim() })).filter(c => c.front || c.back);
          const rowSep = m2 === "nl" ? "\n" : m2 === "blank" ? BLANK : m2 === "custom" ? box.querySelector("#c2").value || "\n" : m2;
          const rows = text.split(rowSep).filter(r => r.trim());
          let sep = m1 === "tab" ? "\t" : m1 === "custom" ? box.querySelector("#c1").value : m1;
          if (m1 === "auto") sep = rows.some(r => r.includes("\t")) ? "\t" : rows.every(r => r.includes(" - ")) ? " - " : rows.every(r => r.includes(",")) ? "," : "\t";
          return rows.map(r => {
            let f = r, b = "";
            if (sep === ",") [f, b] = csvSplit(r);
            else if (sep && r.includes(sep)) { const i = r.indexOf(sep); f = r.slice(0, i); b = r.slice(i + sep.length); }
            return { front: f.trim(), back: b.trim() };
          }).filter(c => c.front || c.back);
        };
        const upd = () => {
          const c = parse();
          const missing = c.filter(x => !x.back).length;
          box.querySelector("#prev").innerHTML = c.length ? `Found <b>${plural(c.length, "card")}</b>. First: <i>${esc(c[0].front)}</i> → <i>${esc(c[0].back)}</i>`
            + (missing ? `<br><span style="color:var(--hard)">${plural(missing, "card")} ${missing === 1 ? "has" : "have"} no definition. Try a different separator above.</span>` : "") : "";
        };
        for (const [id, inp, set] of [["#sep1", "#c1", v => (m1 = v)], ["#sep2", "#c2", v => (m2 = v)]]) {
          box.querySelectorAll(id + " button").forEach(b => (b.onclick = () => {
            box.querySelectorAll(id + " button").forEach(x => x.classList.remove("on"));
            b.classList.add("on"); set(b.dataset.v);
            box.querySelector(inp).hidden = b.dataset.v !== "custom";
            upd();
          }));
          box.querySelector(inp).oninput = upd;
        }
        box.querySelector("#file").onchange = async e => {
          const f = e.target.files[0]; if (!f) return;
          raw.value = await f.text();
          upd();
        };
        raw.oninput = upd;
        raw.addEventListener("keydown", e => {
          if (e.key === "Tab") { e.preventDefault(); document.execCommand("insertText", false, "\t"); }
        });
        box.querySelector("#ok").onclick = () => { const c = parse(); if (!c.length) return toast("Nothing to import yet", true); close(); onDone(c); };
      });
  }

  /** Export a deck as text Quizlet's Import box understands (Tab between term/definition, new line between cards). */
  async function quizletExport(d) {
    const { items } = await api("GET", `api/decks/${d.id}/items`);
    const clean = s => String(s || "").replace(/[\t\r\n]+/g, " ").trim();
    const seen = new Set();
    const lines = [];
    let withImages = 0;
    for (const it of items) {
      const f = clean(it.frontText), b = clean(it.backText);
      if (!f && !b) continue;
      // reversed cards would repeat a pair the other way round
      if (seen.has(f + "\t" + b) || seen.has(b + "\t" + f)) continue;
      seen.add(f + "\t" + b);
      if (/<img/i.test(it.front + it.back)) withImages++;
      lines.push(`${f}\t${b}`);
    }
    const text = lines.join("\n");
    modal(`<h2>Export to Quizlet</h2>
      <ol class="muted" style="margin:0 0 12px;padding-left:20px;font-size:.92rem">
        <li>Click <b>Copy</b> below.</li>
        <li>On <b>quizlet.com</b>: <b>Create</b> → <b>Flashcard set</b> → <b>+ Import</b>.</li>
        <li>Paste it in, keep <b>Tab</b> and <b>New line</b> selected, and click <b>Import</b>.</li>
      </ol>
      ${withImages ? `<p style="font-size:.88rem;color:var(--hard)">${plural(withImages, "card")} in this deck ${withImages === 1 ? "has" : "have"} images. Quizlet's import is text only, so only the text will come across.</p>` : ""}
      <textarea class="input" id="out" rows="10" readonly></textarea>
      <p class="muted" style="font-size:.85rem">${plural(lines.length, "card")}</p>
      <div class="actions"><button class="btn" id="dl">⬇ Download .txt</button><span class="spacer"></span>
        <button class="btn" data-close>Close</button><button class="btn btn-primary" id="copy">📋 Copy</button></div>`,
      box => {
        const out = box.querySelector("#out");
        out.value = text;
        box.querySelector("#copy").onclick = async () => {
          try { await navigator.clipboard.writeText(text); } catch (e) { out.select(); document.execCommand("copy"); }
          toast("Copied! Now paste it into Quizlet's Import box");
        };
        box.querySelector("#dl").onclick = () => {
          const a = document.createElement("a");
          a.href = URL.createObjectURL(new Blob([text], { type: "text/plain" }));
          a.download = `${d.short.replace(/[^\w -]+/g, "").trim() || "deck"} (Quizlet).txt`;
          a.click();
          setTimeout(() => URL.revokeObjectURL(a.href), 1000);
        };
      });
  }

  let openQuizletOnCreate = false;

  async function createView(deckId) {
    const adding = !!deckId;
    const d = adding ? await deckInfo(deckId) : null;
    view.appendChild(h(`<div>
      ${adding ? `<a href="#/deck/${deckId}" class="muted">← Back to ${esc(d.short)}</a>` : ""}
      <div class="row" style="margin:8px 0 18px"><h1 style="margin:0">${adding ? "Add cards" : "Create a new deck"}</h1><span class="spacer"></span>
        <button class="btn btn-primary" id="save">${adding ? "Save cards" : "Create"}</button></div>
      ${adding ? "" : `<div class="panel" style="margin-bottom:18px"><input class="input title-input" id="title" placeholder='Enter a title, like "Biology - Chapter 22"' autofocus></div>`}
      <div class="row" style="margin-bottom:16px">
        <button class="btn btn-sm" id="quizlet">⬆ Import from Quizlet</button>
        <button class="btn btn-sm" id="paste">+ Paste from Word, Excel, Sheets...</button>
        <span class="spacer"></span>
        <label class="check"><input type="checkbox" id="rev"> Also make reversed cards (definition → term)</label>
      </div>
      <div id="rows"></div>
      <div class="add-row" id="addRow"><span>+ ADD CARD</span></div>
      <div class="row" style="margin-top:20px;justify-content:flex-end"><button class="btn btn-primary btn-lg" id="save2">${adding ? "Save cards" : "Create"}</button></div>
    </div>`));
    const ed = cardEditor(view.querySelector("#rows"), adding ? 3 : 5);
    view.querySelector("#addRow").onclick = () => ed.add("", "", true);
    const fillFrom = cards => { ed.fill(cards); toast(`Added ${plural(cards.length, "card")} - check them, then click ${adding ? "Save" : "Create"}`); };
    view.querySelector("#paste").onclick = () => pasteImport(fillFrom);
    view.querySelector("#quizlet").onclick = () => pasteImport(fillFrom, { quizlet: true });
    if (openQuizletOnCreate) { openQuizletOnCreate = false; pasteImport(fillFrom, { quizlet: true }); }
    if (adding) ed.rows[0].f.focus();
    const save = async () => {
      const cards = ed.values();
      const reversed = view.querySelector("#rev").checked;
      if (!adding) {
        const name = view.querySelector("#title").value.trim();
        if (!name) { toast("Give your deck a title first", true); view.querySelector("#title").focus(); return; }
        if (!cards.length) { toast("Add at least one card", true); return; }
        try {
          const r = await api("POST", "api/decks", { name, cards, reversed });
          FX.burst(innerWidth / 2, innerHeight / 3, 80);
          toast(`Created "${name}" with ${plural(cards.length, "card")} 🎉`);
          go(`/deck/${r.id}`);
        } catch (e) { fail(e); }
      } else {
        if (!cards.length) { toast("Nothing to save yet", true); return; }
        try {
          await api("POST", `api/decks/${deckId}/notes`, { cards, reversed });
          toast(`Added ${plural(cards.length, "card")} ✓`);
          go(`/deck/${deckId}`);
        } catch (e) { fail(e); }
      }
    };
    view.querySelector("#save").onclick = save;
    view.querySelector("#save2").onclick = save;
    onKey(e => { if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); save(); } });
  }

  route("/create", () => createView(null));
  route("/deck/:id/add", ({ id }) => createView(id));

  /* ------------------------------------------------ settings */
  route("/settings", async () => {
    const s = await api("GET", "api/settings");
    const theme = pref("al-theme", "system");
    view.appendChild(h(`<div>
      ${backLink()}
      <h1 style="margin-top:8px">Settings</h1>
      <div class="settings-grid">
        <div class="panel"><h2>Look & feel</h2>
          <div class="opt-group">
            <div class="row"><b style="min-width:140px">Theme</b><div class="seg" id="theme">
              <button data-v="system">System</button><button data-v="light">Light</button><button data-v="dark">Dark</button></div></div>
            <label class="check"><input type="checkbox" id="snd" ${pref("al-sound", "1") === "1" ? "checked" : ""}> Sound effects</label>
            <label class="check"><input type="checkbox" id="anim" ${pref("al-anim", "1") === "1" ? "checked" : ""}> Celebration animations (confetti, streak banners)</label>
            <div class="row"><b style="min-width:140px">Daily goal</b><input type="number" min="1" class="input" id="goal" value="${s.dailyGoal}" style="max-width:110px"> cards per day</div>
          </div>
        </div>
        ${s.web ? `<div class="panel"><h2>💾 Your data</h2>
          <p class="muted">Your decks and progress are saved in this browser on this device${s.usage ? ` (${(s.usage / 1048576).toFixed(1)} MB)` : ""}.
          Clearing this site's data in your browser settings deletes them, so keep a backup or move them to another device below.</p>
          <div class="opt-group">
            <div class="row"><a class="btn btn-primary" id="backup" href="api/export">⬇ Download a backup (.apkg)</a></div>
            <p class="muted" style="font-size:.9rem;margin:0">A backup holds all your decks, images and progress. To restore it, use <b>Import</b> there.
            The desktop Quizki app and Anki open it too.</p>
            <div class="row"><button class="btn" id="imp">⬆ Import an Anki deck or backup (.apkg)</button></div>
            ${/iPhone|iPad|iPod/.test(navigator.userAgent) ? `<p class="muted" style="font-size:.9rem;margin:0"><b>On iPhone or iPad:</b> tap Share → <b>Add to Home Screen</b> and open Quizki from there. Safari may delete data from websites you haven't opened in a week; the home screen app keeps it.</p>` : ""}
          </div>
        </div>` : `<div class="panel"><h2>☁️ AnkiWeb sync</h2>
          <p class="muted">Sync with the same free account the Anki apps use (AnkiWeb, AnkiDroid, AnkiMobile).</p>
          <div id="syncBox"></div>
        </div>`}
        <div class="panel" id="profileBox" hidden></div>
        <div class="panel"><h2>📲 Move to another device</h2>
          <p class="muted">Copy all your decks, images and progress (Learn, your streak, your landscapes) straight to another phone or computer. Open Quizki on both, then:</p>
          <div class="opt-group">
            <div class="row"><button class="btn btn-primary" id="xSend">Send to another device</button><button class="btn" id="xRecv">Receive from another device</button></div>
            <p class="muted" style="font-size:.9rem;margin:0">The sender shows a QR code to scan. Your progress goes across first, in a second; then you can choose to copy your decks too. Receiving adds to what's already there; nothing gets deleted.</p>
          </div>
        </div>
        ${s.web ? "" : `<div class="panel"><h2>Import & files</h2>
          <div class="opt-group">
            <div class="row"><button class="btn" id="imp">⬆ Import an Anki deck (.apkg)</button></div>
            <div><b>Collection file</b>
              <p class="muted" style="margin:4px 0 8px;font-size:.9rem">Where your decks are stored. To use the collection from Anki desktop directly, point this at
              <code>%APPDATA%\\Anki2\\User 1\\collection.anki2</code> <b>and close Anki first</b> - both apps can't have it open at once. Syncing through AnkiWeb is the safer option.</p>
              <div class="row"><input class="input" id="colPath" value="${esc(s.collection)}" style="flex:1"><button class="btn" id="colSave">Open</button></div>
            </div>
          </div>
        </div>`}
        <div class="panel"><h2>⌨️ Keyboard shortcuts</h2>
          <div class="muted" style="display:grid;grid-template-columns:auto 1fr;gap:6px 16px">
            <span class="kbd">Space</span><span>Flip card / show answer</span>
            <span class="kbd">1 2 3 4</span><span>Pick an answer (Learn) · Forgot / Hard / Got it / Easy (Spaced review)</span>
            <span class="kbd">← →</span><span>Previous / next flashcard</span>
            <span class="kbd">Enter</span><span>Submit typed answer / continue</span>
            <span class="kbd">Ctrl+Z</span><span>Undo last spaced-review answer</span>
            <span class="kbd">Ctrl+Enter</span><span>Save when adding cards</span>
          </div>
        </div>
      </div>
    </div>`));
    const seg = view.querySelector("#theme");
    const paintSeg = v => seg.querySelectorAll("button").forEach(b => b.classList.toggle("on", b.dataset.v === v));
    paintSeg(theme);
    seg.onclick = e => {
      const v = e.target.dataset.v; if (!v) return;
      setPref("al-theme", v === "system" ? "" : v);
      if (v === "system") { try { localStorage.removeItem("al-theme"); } catch (er) {} delete document.documentElement.dataset.theme; }
      else document.documentElement.dataset.theme = v;
      paintSeg(v);
    };
    view.querySelector("#snd").onchange = e => { setPref("al-sound", e.target.checked ? "1" : "0"); if (e.target.checked) FX.tone([660, 880], .08); };
    view.querySelector("#anim").onchange = e => { setPref("al-anim", e.target.checked ? "1" : "0"); if (e.target.checked) FX.burst(innerWidth / 2, innerHeight / 2, 40); };
    view.querySelector("#goal").onchange = async e => { await api("PUT", "api/settings", { dailyGoal: +e.target.value || 30 }); toast("Daily goal saved"); refreshStats(); };
    view.querySelector("#imp").onclick = importDialog;
    Profile.panel(view.querySelector("#profileBox"));
    view.querySelector("#xSend").onclick = () => Transfer.send();
    view.querySelector("#xRecv").onclick = () => Transfer.receive();
    if (s.web) {
      view.querySelector("#backup").addEventListener("click", () => toast("Preparing your backup... check your downloads"));
      return;
    }
    view.querySelector("#colSave").onclick = async () => {
      try { await api("PUT", "api/settings", { collection: view.querySelector("#colPath").value }); toast("Collection opened"); refreshStats(); reloadNotetypeCss(); }
      catch (e) { fail(e); }
    };
    paintSync(view.querySelector("#syncBox"), s.syncUser);
  });

  function paintSync(box, user) {
    box.innerHTML = user
      ? `<div class="row"><span>Logged in as <b>${esc(user)}</b></span><span class="spacer"></span>
          <button class="btn btn-primary" id="syncNow">🔄 Sync now</button><button class="btn" id="logout">Log out</button></div>`
      : `<div class="opt-group" style="max-width:420px">
          <input class="input" id="su" placeholder="AnkiWeb email" autocomplete="username">
          <input class="input" id="sp" type="password" placeholder="Password" autocomplete="current-password">
          <div class="row"><button class="btn btn-primary" id="login">Log in & sync</button>
          <a href="https://ankiweb.net/account/signup" target="_blank" rel="noopener">Create a free account</a></div></div>`;
    if (user) {
      box.querySelector("#syncNow").onclick = () => sync();
      box.querySelector("#logout").onclick = async () => { await api("POST", "api/sync/logout"); syncButton(false); paintSync(box, null); };
    } else {
      const doLogin = async () => {
        const u = box.querySelector("#su").value.trim(), p = box.querySelector("#sp").value;
        if (!u || !p) return toast("Enter your AnkiWeb email and password", true);
        if (await sync({ username: u, password: p })) paintSync(box, u);
      };
      box.querySelector("#login").onclick = doLogin;
      box.querySelector("#sp").onkeydown = e => { if (e.key === "Enter") doLogin(); };
    }
  }

  /* ------------------------------------------------ sync */
  let syncing = false;
  async function sync(body = {}, quiet = false) {
    if (syncing) return false;
    syncing = true;
    const btn = document.getElementById("syncBtn");
    btn && btn.classList.add("spin");
    if (!quiet) toast("Syncing with AnkiWeb...");
    try {
      let r = await api("POST", "api/sync", body);
      if (r.status === "full_sync_choice") {
        const choice = await modal(`<h2>Choose which copy to keep</h2>
          <p class="muted">${esc(r.message || "")} The decks on this computer and on AnkiWeb can't be merged automatically (this happens the first time you sync, or after big changes like deleting a note type).</p>
          <div class="opt-group">
            <button class="btn" data-close="download">☁️ Use AnkiWeb's copy <span class="muted">(replaces decks here)</span></button>
            <button class="btn" data-close="upload">💻 Use this computer's copy <span class="muted">(replaces AnkiWeb)</span></button>
          </div><div class="actions"><button class="btn" data-close>Cancel</button></div>`);
        if (!choice) return false;
        toast(choice === "download" ? "Downloading from AnkiWeb..." : "Uploading to AnkiWeb...");
        r = await api("POST", "api/sync", { mode: choice });
      }
      if (r.status === "ok") {
        if (!quiet) toast(r.message || "Synced ✓");
        syncButton(true);
        refreshStats();
        reloadNotetypeCss();
        if (!quiet || location.hash === "" || location.hash === "#/") render();
        return true;
      }
      if (r.status === "login_required") { if (!quiet) go("/settings"); return false; }
      if (!quiet) toast(r.message || "Sync failed", true);
      return false;
    } catch (e) { if (!quiet) fail(e); return false; }
    finally { syncing = false; btn && btn.classList.remove("spin"); }
  }

  function syncButton(show) {
    let b = document.getElementById("syncBtn");
    if (show && !b) {
      b = h(`<button class="icon-btn btn-ghost" id="syncBtn" title="Sync with AnkiWeb" style="border:none;cursor:pointer">🔄</button>`);
      b.onclick = () => sync();
      document.querySelector(".topbar-right").prepend(b);
    } else if (!show && b) b.remove();
  }

  /* ------------------------------------------------ boot */
  async function boot() {
    if (window.quizkiReady) {
      // web version: wait for the in-browser storage worker, then load the card styles through it
      try { await window.quizkiReady; } catch (e) { return; }
      reloadNotetypeCss();
    }
    render();
    refreshStats();
    try {
      const s = await api("GET", "api/settings");
      if (s.syncUser) { syncButton(true); sync({}, true); }
    } catch (e) {}
  }

  return {
    api, esc, h, shuffle, plural, toast, fail, modal, confirmBox, route, onKey, go, render, boot, deckInfo,
    bumpToday, refreshStats, pref, setPref, toDisplay, tidy, nt, starHtml, paintStar, setStar, starredOnly, setStarredOnly, reloadNotetypeCss,
    get stats() { return stats; },
  };
})();
