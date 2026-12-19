/* Study modes: Learn (Quizlet-style), Flashcards, Spaced review (Anki scheduler), Match. */
(() => {
  const { api, esc, h, shuffle, plural, toast, fail, modal, route, onKey, go, deckInfo, nt, tidy } = App;
  // repair broken card HTML from imported decks before it goes into our templates (see App.tidy)
  const tidyItems = data => { for (const it of data.items || []) { it.front = tidy(it.front); it.back = tidy(it.back); } return data; };
  const view = document.getElementById("view");

  /** The deck's starred cards when "Study only my starred cards" is on for it (and there are at least `min`), else null. */
  const starredPick = (did, items, min = 1) => {
    if (!App.starredOnly(did)) return null;
    const s = items.filter(it => it.starred);
    return s.length >= min ? s : null;
  };
  /** A ☆ / ★ button for a study card. Stars the whole note, so every card made from it follows. */
  function starButton(it, all) {
    const btn = h(App.starHtml(!!it.starred));
    btn.addEventListener("click", async e => {
      e.stopPropagation(); // don't flip the flashcard
      const on = !it.starred, same = all.filter(o => o.nid === it.nid);
      const set = v => { same.forEach(o => (o.starred = v)); App.paintStar(btn, v); };
      set(on);
      if (on) FX.tone([880, 1175], 0.06, "sine", 0.04);
      if (!(await App.setStar(it.nid, on))) set(!on);
    });
    return btn;
  }

  const studyTop = (d, title, right = "") => h(`<div class="study-top">
    <a class="btn btn-ghost btn-sm" href="#/deck/${d.id}" title="Exit">✕</a>
    <div><h2>${esc(title)}${d.starOnly ? ` <span class="star-chip" title="Change this on the deck page">⭐ Starred only</span>` : ""}</h2><div class="muted" style="font-size:.85rem">${esc(d.short)}</div></div>
    <span class="spacer"></span>${right}</div>`);

  const notEnough = (d, need, what) => view.appendChild(h(`<div class="panel empty"><div class="emoji">🃏</div>
    <h2>Add a few more cards</h2><p class="muted">${what} needs at least ${need} cards in this deck.</p>
    <a class="btn btn-primary" href="#/deck/${d.id}/add">Add cards</a></div>`));

  /* activity is batched so we don't hit the server on every answer */
  let pendingActivity = 0, activityTimer = null;
  function logActivity(n = 1) {
    App.bumpToday(n);
    pendingActivity += n;
    clearTimeout(activityTimer);
    activityTimer = setTimeout(flushActivity, 1500);
  }
  function flushActivity() {
    if (!pendingActivity) return;
    const n = pendingActivity; pendingActivity = 0;
    api("POST", "api/activity", { count: n }).catch(() => {});
  }
  addEventListener("beforeunload", flushActivity);

  /* ================================================================ LEARN */
  const DEFAULT_OPTS = { types: "mixed", dir: "front", roundSize: 7, choices: "smart", grading: "relaxed", multi: "on" };

  function normalize(s) {
    return s.toLowerCase().replace(/[‘’`´]/g, "'").replace(/[“”]/g, '"')
      .replace(/[.,!?;:"()[\]{}]/g, " ").replace(/\s+/g, " ").trim();
  }
  const stripAccents = s => s.normalize("NFD").replace(/[̀-ͯ]/g, "");
  function lev(a, b) {
    const m = a.length, n = b.length;
    if (!m) return n; if (!n) return m;
    let prev = Array.from({ length: n + 1 }, (_, i) => i);
    for (let i = 1; i <= m; i++) {
      const cur = [i];
      for (let j = 1; j <= n; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = cur;
    }
    return prev[n];
  }
  /** Small slips only, judged word by word: "Ilioinguinal nerv" passes, but "Superior" for "Inferior" (a different
   *  word that happens to be 3 letters off) doesn't. Short words must match exactly. */
  function typoClose(g, e) {
    if (e.length < 4) return false;
    const gw = g.split(" "), ew = e.split(" ");
    if (gw.length !== ew.length) return lev(g.replace(/ /g, ""), e.replace(/ /g, "")) === 0; // only spacing differs
    let edits = 0;
    for (let i = 0; i < ew.length; i++) {
      if (gw[i] === ew[i]) continue;
      const d = lev(gw[i], ew[i]);
      if (ew[i].length < 4 || d > Math.max(1, Math.floor(ew[i].length / 5))) return false;
      edits += d;
    }
    return edits <= Math.max(1, Math.floor(e.length * 0.15));
  }

  /** Strict: at most 2 wrong letters in the whole answer (1 for very short answers), accents count,
   *  words in the same order. Short words (under 4 letters) must be exact. */
  function strictClose(g, e) {
    const gw = g.split(" "), ew = e.split(" ");
    if (gw.length !== ew.length) return g.replace(/ /g, "") === e.replace(/ /g, ""); // only spacing differs
    const allowed = e.replace(/ /g, "").length < 5 ? 1 : 2;
    let edits = 0;
    for (let i = 0; i < ew.length; i++) {
      if (gw[i] === ew[i]) continue;
      if (ew[i].length < 4) return false;
      edits += lev(gw[i], ew[i]);
      if (edits > allowed) return false;
    }
    return true;
  }

  /* ---- word-level helpers (relaxed grading + "same answer" detection) */
  const FILLER = new Set(["the", "a", "an", "of", "and", "shown", "seen", "visible", "marked", "pictured", "labeled"]);
  const SIDES = new Set(["left", "right", "bilateral"]);
  const stem = w => (w.length > 4 && w.endsWith("ies") ? w.slice(0, -3) + "y"
    : w.length > 4 && /(s|x|z|ch|sh)es$/.test(w) ? w.slice(0, -2)
    : w.length > 3 && w.endsWith("s") && !w.endsWith("ss") && !w.endsWith("us") && !w.endsWith("is") ? w.slice(0, -1) : w);
  const contentWords = s => normalize(stripAccents(s)).split(" ").filter(w => w && !FILLER.has(w)).map(stem);
  const wordSet = s => new Set(contentWords(s));

  /** Every way an answer is written: as a whole, without its "(...)", each "(...)" alias, and "/" ";" "or" alternatives. */
  function variantTexts(text, splitCommas = false) {
    const out = new Set([text, text.replace(/\([^)]*\)/g, " ")]);
    for (const m of text.matchAll(/\(([^)]*)\)/g)) out.add(m[1]);
    for (const part of text.split(splitCommas ? /\s*[\/;,]\s*|\s+or\s+/ : /\s*[\/;]\s*|\s+or\s+/)) out.add(part);
    return [...out].filter(v => normalize(v));
  }
  const answerVariants = text => variantTexts(text).map(wordSet).filter(s => s.size);

  /** Relaxed: same content words in any order, ignoring filler / plurals / accents, each word allowed a small typo.
   *  Every word must be accounted for both ways, so "Superior" can't stand in for "Inferior" or "Left" for "Right". */
  function rewordMatch(given, expected) {
    const g = contentWords(given), e = contentWords(expected);
    if (!e.length || g.length !== e.length) return false;
    const used = new Array(g.length).fill(false);
    return e.every(w => {
      const i = g.findIndex((x, k) => !used[k] && (x === w || (w.length >= 4 && lev(x, w) <= Math.max(1, Math.floor(w.length / 5)))));
      if (i < 0) return false;
      used[i] = true;
      return true;
    });
  }

  /** Typed-answer grading. mode "strict" | "relaxed". Returns "exact" | "close" (spelling) | "reworded" | "wrong". */
  function grade(given, expected, mode = "relaxed") {
    const g = normalize(given);
    if (!g) return "wrong";
    const variants = variantTexts(expected, true);
    let best = "wrong";
    for (const v of variants) {
      const e = normalize(v);
      if (g === e) return "exact";
      if (mode === "strict") {
        const noArticles = s => s.replace(/\b(the|a|an)\b/g, " ").replace(/\s+/g, " ").trim();
        if (noArticles(g) === noArticles(e)) return "exact";
        if (strictClose(noArticles(g), noArticles(e))) best = "close";
        continue;
      }
      if (stripAccents(g) === stripAccents(e) || typoClose(g, e)) best = "close";
      else if (best === "wrong" && rewordMatch(given, v)) best = "reworded";
    }
    return best;
  }

  /* ---- "is this really the same answer, just worded differently?" (used to keep it out of the wrong choices) */

  function sameWords(a, b) {
    if (a.size === b.size && [...a].every(w => b.has(w))) return true;
    // "Kidney" vs "Left kidney": only a side word differs
    const [small, big] = a.size < b.size ? [a, b] : [b, a];
    if (![...small].every(w => big.has(w))) return false;
    return [...big].filter(w => !small.has(w)).every(w => SIDES.has(w));
  }

  /** True when two answers name the same thing (reworded, aliased, plural, typo...). */
  function sameAnswer(x, y) {
    if (!x || !y) return false;
    if (grade(x, y) !== "wrong" || grade(y, x) !== "wrong") return true;
    const vx = answerVariants(x), vy = answerVariants(y);
    return vx.some(a => vy.some(b => sameWords(a, b)));
  }

  /* ---- "select all that apply": split an answer that is really a list into its parts */
  const partsCache = new Map();
  const cap = s => s.charAt(0).toUpperCase() + s.slice(1); // same casing for every choice, so none stands out
  const BULLET = /^\s*(?:[-–—•*·▪◦●○]|\d{1,2}[.)]|[a-z][.)])\s+/i;
  function okParts(parts) {
    parts = parts.map(p => p.replace(BULLET, "").replace(/\s+/g, " ").replace(/[.;,]+$/, "").trim()).filter(Boolean).map(cap);
    if (parts.length >= 2 && /:$/.test(parts[0])) parts = parts.slice(1); // "Branches:" heading line
    if (parts.length < 2 || parts.length > 6) return null;
    // every part must be a short name, not a sentence or a "(C5-T1)" style note on the line above
    if (parts.some(p => p.length > 60 || p.split(" ").length > 8 || /^\(.*\)$/.test(p) || /:$/.test(p))) return null;
    if (new Set(parts.map(normalize)).size !== parts.length) return null;
    return parts;
  }
  /** The separate answers in a card's answer (2-6 of them), or null if it's one answer. */
  function answerParts(html) {
    if (!html || /<(img|table)/i.test(html)) return null;
    if (partsCache.has(html)) return partsCache.get(html);
    let out = null;
    try {
      const root = new DOMParser().parseFromString(`<div>${html}</div>`, "text/html").body.firstChild;
      const lis = root.querySelectorAll("li");
      if (lis.length >= 2) out = okParts([...lis].map(li => li.textContent));
      else {
        root.querySelectorAll("br").forEach(b => b.replaceWith("\n"));
        root.querySelectorAll("div,p").forEach(b => b.append("\n"));
        const lines = root.textContent.split(/\n+/).map(s => s.trim()).filter(Boolean);
        if (lines.length >= 2) out = okParts(lines);
        else if (lines.length === 1) {
          const t = lines[0];
          const semi = t.split(/\s*;\s*/);
          if (semi.length >= 2) out = okParts(semi);
          else {
            // "Radius, ulna, and humerus": needs 3+ items so "Femur, head" isn't split
            const commas = t.split(/\s*,\s*(?:(?:and|or|&)\s+)?/);
            if (commas.length >= 3 && commas.every(p => p.split(" ").length <= 4)) out = okParts(commas);
          }
        }
      }
    } catch (e) { out = null; }
    partsCache.set(html, out);
    return out;
  }

  route("/deck/:id/learn", async ({ id }) => {
    const d = await deckInfo(id);
    const { items, learn } = tidyItems(await api("GET", `api/decks/${id}/items`));
    if (items.length < 2) return notEnough(d, 2, "Learn mode");
    // "starred only": ask just the starred cards; wrong answers and group questions still use the whole deck
    const starred = starredPick(id, items);
    const focus = starred || items;
    d.starOnly = !!starred;
    const deckWord = starred ? "your starred cards" : "the deck";

    const st = { levels: { ...(learn.levels || {}) }, opts: { ...DEFAULT_OPTS, ...(learn.opts || {}) }, rounds: learn.rounds || 0 };
    const order = shuffle(focus);
    const byId = Object.fromEntries(items.map(i => [i.id, i]));
    let unsaved = 0, saveTimer = null;
    let round = null;
    let sessionCorrect = 0, sessionTotal = 0;

    const lvl = it => st.levels[it.id] || 0;
    // Mixed mode has two steps (multiple choice -> typed). Single-type modes master a card in one correct answer.
    const nextLevel = it => (st.opts.types === "mixed" ? Math.min(2, lvl(it) + 1) : 2);
    const promptOf = it => (st.opts.dir === "front" ? it.front : it.back);
    const answerOf = it => (st.opts.dir === "front" ? it.back : it.front);
    const answerText = it => (st.opts.dir === "front" ? it.backText : it.frontText);
    const canWrite = it => { const t = answerText(it); return t.length > 0 && t.length <= 80 && !/<img/i.test(answerOf(it)); };

    function save() {
      clearTimeout(saveTimer);
      saveTimer = setTimeout(() => {
        unsaved = 0;
        api("PUT", `api/decks/${id}/learn`, { state: st }).catch(fail);
      }, 600);
    }

    function counts() {
      let m = 0, f = 0;
      for (const it of focus) { const l = lvl(it); if (l >= 2) m++; else if (l === 1) f++; }
      return { mastered: m, familiar: f, fresh: focus.length - m - f };
    }

    const top = studyTop(d, "Learn", `<button class="btn btn-sm" id="opts">⚙ Options</button>`);
    const bar = h(`<div style="margin-bottom:20px"><div class="learn-bar"><span id="bm" style="background:var(--good)"></span><span id="bf" style="background:var(--warn)"></span></div>
      <div class="legend"><span><i style="background:var(--good)"></i><b id="lm"></b> mastered</span><span><i style="background:var(--warn)"></i><b id="lf"></b> familiar</span>
      <span><i style="background:var(--surface-2)"></i><b id="ln"></b> not studied</span><span class="spacer"></span><span id="lr"></span></div></div>`);
    const stage = h(`<div></div>`);
    view.append(top, bar, stage);

    function paintBar() {
      const c = counts(), n = focus.length;
      bar.querySelector("#bm").style.width = (100 * c.mastered / n) + "%";
      bar.querySelector("#bf").style.width = (100 * c.familiar / n) + "%";
      bar.querySelector("#lm").textContent = c.mastered;
      bar.querySelector("#lf").textContent = c.familiar;
      bar.querySelector("#ln").textContent = c.fresh;
      bar.querySelector("#lr").textContent = round ? `Round ${st.rounds}` : "";
    }

    function startRound() {
      const pool = order.filter(it => lvl(it) < 2);
      if (!pool.length) return complete();
      pool.sort((a, b) => lvl(b) - lvl(a)); // finish in-progress terms first (stable sort keeps the shuffle)
      const picked = pool.slice(0, st.opts.roundSize);
      st.rounds += 1;
      round = { items: picked, queue: picked.slice(), first: {}, asked: {} };
      paintBar();
      ask();
    }

    function questionType(it) {
      if (st.opts.types === "mc") return "mc";
      if (st.opts.types === "written") return canWrite(it) ? "written" : "mc";
      return lvl(it) >= 1 && canWrite(it) ? "written" : "mc";
    }

    /* ---- smart answer choices: wrong options that look like the right one */
    const STOP = new Set(["the", "a", "an", "of", "and", "to", "in", "on", "at", "for", "with", "by", "is", "are", "or", "el", "la", "los", "las", "le", "les", "de"]);
    const promptText = it => (st.opts.dir === "front" ? it.frontText : it.backText);
    const words = s => new Set(normalize(s).split(" ").filter(w => w.length > 1 && !STOP.has(w)));
    const trigrams = s => { const t = ` ${normalize(s)} `, g = new Set(); for (let i = 0; i < t.length - 2; i++) g.add(t.slice(i, i + 3)); return g; };
    const jaccard = (a, b) => { if (!a.size || !b.size) return 0; let n = 0; for (const x of a) if (b.has(x)) n++; return n / (a.size + b.size - n); };
    const featCache = new Map();
    function feat(it) {
      const key = it.id + st.opts.dir;
      if (!featCache.has(key)) {
        const ans = answerText(it), w = words(ans);
        featCache.set(key, { norm: normalize(ans), len: ans.length, words: w, tri: trigrams(ans), last: [...w].pop() || "", prompt: words(promptText(it)) });
      }
      return featCache.get(key);
    }
    function similarity(a, b) {
      const lenRatio = Math.min(a.len, b.len) / Math.max(a.len, b.len, 1);
      return 0.35 * jaccard(a.tri, b.tri)            // similar spelling ("Ilioinguinal" ~ "Iliohypogastric")
        + 0.2 * jaccard(a.words, b.words)            // shared words ("ulnar nerve" ~ "median nerve")
        + 0.15 * (a.last.length > 2 && a.last === b.last ? 1 : 0) // same kind of thing: nerve / artery / joint...
        + 0.25 * jaccard(a.prompt, b.prompt)         // asked the same way, same region ("Identify the nerve...")
        + 0.05 * lenRatio;
    }

    function distractors(it, n) {
      const me = feat(it);
      const seen = new Set([me.norm]);
      const cands = [];
      for (const o of items) {
        if (o.id === it.id) continue;
        const f = feat(o);
        if (seen.has(f.norm) || (!f.norm && !/<img/i.test(answerOf(o)))) continue;
        // never offer the right answer in disguise (reworded, alias in parentheses, plural, typo...)
        if (f.norm && me.norm && sameAnswer(answerText(o), answerText(it))) continue;
        seen.add(f.norm);
        cands.push(o);
      }
      // ...and don't show two wrong options that are the same thing as each other
      const clashes = (o, out) => out.some(p => sameAnswer(answerText(o), answerText(p)));
      const out = [];
      if (st.opts.choices === "random") {
        for (const o of shuffle(cands)) { if (out.length >= n) break; if (!clashes(o, out)) out.push(o); }
        return out;
      }
      // Take the closest look-alikes, then pick among them weighted by similarity so options vary between rounds.
      const pool = cands.map(o => ({ o, s: similarity(me, feat(o)) })).sort((a, b) => b.s - a.s).slice(0, Math.max(n * 4, 12));
      while (out.length < n && pool.length) {
        const total = pool.reduce((t, p) => t + p.s ** 3 + 0.001, 0);
        let r = Math.random() * total, i = 0;
        while (i < pool.length - 1 && (r -= pool[i].s ** 3 + 0.001) > 0) i++;
        const { o } = pool.splice(i, 1)[0];
        if (!clashes(o, out)) out.push(o);
      }
      return out;
    }

    function ask() {
      if (!round.queue.length) return roundSummary();
      const it = round.queue.shift();
      round.asked[it.id] = (round.asked[it.id] || 0) + 1;
      const type = questionType(it);
      const missedBefore = round.first[it.id] === false;
      // now and then, a multiple-choice turn becomes "select all the <topic>", built from the cards' tags / subdecks
      const group = type === "mc" && st.opts.multi !== "off" && Math.random() < GROUP_CHANCE ? groupQuestion(it) : null;
      stage.innerHTML = "";
      const card = h(`<div class="q-card">
        <div class="q-left">
          <div class="q-label"><span>${group ? "Group question" : st.opts.dir === "front" ? "Term" : "Definition"}</span>
            ${missedBefore ? `<span style="color:var(--hard)">Let's try that again</span>` : lvl(it) === 1 ? `<span style="color:var(--warn)">● Familiar</span>` : ""}
            <span class="q-star"></span></div>
          ${group ? `<div class="q-prompt group-q"><div class="muted">Select all the…</div><div class="group-topic">${esc(group.topic)}</div>
            ${group.context ? `<div class="group-ctx">📍 ${esc(group.context)}</div>` : ""}</div>`
            : `<div class="q-prompt card-content ${nt(it.mid)}">${promptOf(it)}</div>`}
        </div>
        <div class="q-right">
          <div class="q-body"></div>
          <div class="feedback"></div>
        </div></div>`);
      stage.appendChild(card);
      if (!group) card.querySelector(".q-star").replaceWith(starButton(it, items));
      const multi = !group && type === "mc" && st.opts.multi !== "off" && multiQuestion(it);
      if (group) askMulti(it, card, group.opts, true);
      else if (multi) askMulti(it, card, multi);
      else (type === "mc" ? askMC : askWritten)(it, card);
      // choices stay below the image; image shrinks so nothing needs scrolling; click to zoom
      Media.fit(card, { bottom: ".feedback" });
    }

    function result(it, ok, card, el) {
      sessionTotal++;
      unsaved++;
      logActivity(1);
      if (!(it.id in round.first)) round.first[it.id] = ok;
      if (ok) {
        sessionCorrect++;
        st.levels[it.id] = nextLevel(it);
        if (FX.correct(el || card, Forest.counts("learn", it.id))) Forest.earn(FX.graded);
      } else {
        FX.wrong(card);
        // bring it back later this round (max 3 tries, then it waits for the next round)
        if (round.asked[it.id] < 3) round.queue.splice(Math.min(round.queue.length, 2), 0, it);
      }
      paintBar();
      save();
    }

    function override(it, card) {
      // learner says they were right: undo the miss
      const i = round.queue.lastIndexOf(it);
      if (i >= 0) round.queue.splice(i, 1);
      round.first[it.id] = true;
      sessionCorrect++;
      st.levels[it.id] = nextLevel(it);
      // the miss is undone, so the streak comes back, but an overridden answer adds no sunshine
      FX.undoWrong();
      FX.correct(card);
      paintBar(); save();
      setTimeout(ask, 700);
    }

    function continueBtn(fb, extra = "") {
      fb.insertAdjacentHTML("beforeend", `<span class="spacer"></span>${extra}<button class="btn btn-primary" data-next>Continue <span class="kbd" style="color:#fff;border-color:#fff8">Enter</span></button>`);
      fb.querySelector("[data-next]").onclick = ask;
      fb.querySelector("[data-next]").focus();
    }

    function askMC(it, card) {
      const opts = shuffle([it, ...distractors(it, 3)]);
      const body = card.querySelector(".q-body");
      body.innerHTML = `<div class="q-label">Choose the matching ${st.opts.dir === "front" ? "definition" : "term"}</div><div class="choices"></div>
        <div style="margin-top:12px;text-align:right"><button class="btn btn-ghost btn-sm" data-dk>Don't know?</button></div>`;
      const grid = body.querySelector(".choices");
      const btns = opts.map((o, i) => {
        const b = h(`<button class="choice"><span class="num">${i + 1}</span><span class="card-content ${nt(o.mid)}">${answerOf(o)}</span></button>`);
        b.onclick = () => pick(o, b);
        grid.appendChild(b);
        return b;
      });
      let done = false;
      const fb = card.querySelector(".feedback");
      function pick(o, b) {
        if (done) return; done = true;
        btns.forEach(x => (x.disabled = true));
        const right = btns[opts.indexOf(it)];
        if (o === it) {
          b.classList.add("correct");
          btns.forEach(x => x !== b && x.classList.add("dim"));
          fb.className = "feedback good"; fb.textContent = "✓ " + ["Nice work!", "You got it!", "Correct!", "Great job!"][(Math.random() * 4) | 0];
          result(it, true, card, b);
          setTimeout(ask, 950);
        } else {
          if (b) b.classList.add("wrong");
          right.classList.add("correct");
          btns.forEach(x => x !== b && x !== right && x.classList.add("dim"));
          fb.className = "feedback bad"; fb.textContent = b ? "✗ Not quite - study the correct answer" : "No worries - here's the answer. It'll come back.";
          result(it, false, card);
          continueBtn(fb);
        }
      }
      body.querySelector("[data-dk]").onclick = () => pick(null, null);
      onKey(e => {
        if (done) { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); const n = fb.querySelector("[data-next]"); n && n.click(); } return; }
        const n = parseInt(e.key, 10);
        if (n >= 1 && n <= btns.length) { e.preventDefault(); btns[n - 1].click(); }
      });
    }

    /* ---- select all that apply: the card's own parts plus look-alike parts from other cards */
    function multiQuestion(it) {
      const right = answerParts(answerOf(it));
      if (!right) return null;
      const wantWrong = Math.max(2, Math.min(3, 8 - right.length));
      const me = feat(it), seen = new Set(right.map(normalize)), cands = [];
      for (const o of items) {
        if (o.id === it.id) continue;
        const html = answerOf(o);
        if (/<img/i.test(html)) continue;
        const theirs = answerParts(html) || (answerText(o).length <= 60 ? [answerText(o)] : []);
        const promptSim = jaccard(me.prompt, feat(o).prompt);
        for (const p of theirs) {
          const n = normalize(p);
          if (!n || seen.has(n)) continue;
          // never offer one of the right answers in disguise
          if (right.some(r => sameAnswer(p, r))) continue;
          seen.add(n);
          const tri = trigrams(p), w = words(p);
          const look = Math.max(...right.map(r => 0.6 * jaccard(tri, trigrams(r)) + 0.4 * jaccard(w, words(r))));
          cands.push({ text: cap(p.trim()), s: 0.6 * look + 0.4 * promptSim });
        }
      }
      const clashes = (c, out) => out.some(x => sameAnswer(c.text, x.text));
      const wrong = [];
      if (st.opts.choices === "random") {
        for (const c of shuffle(cands)) { if (wrong.length >= wantWrong) break; if (!clashes(c, wrong)) wrong.push(c); }
      } else {
        const pool = cands.sort((a, b) => b.s - a.s).slice(0, Math.max(wantWrong * 4, 12));
        while (wrong.length < wantWrong && pool.length) {
          const total = pool.reduce((t, p) => t + p.s ** 3 + 0.001, 0);
          let r = Math.random() * total, i = 0;
          while (i < pool.length - 1 && (r -= pool[i].s ** 3 + 0.001) > 0) i++;
          const c = pool.splice(i, 1)[0];
          if (!clashes(c, wrong)) wrong.push(c);
        }
      }
      if (wrong.length < 2) return null; // not enough other answers to make it a real question
      return shuffle([...right.map(text => ({ text, ok: true })), ...wrong.map(c => ({ text: c.text, ok: false }))]);
    }

    /* ---- group questions: "Select all the muscles · Thorax". Cards that share a tag (or subdeck) form a topic;
     * the right options are some of its cards' answers, the wrong ones come from the same region / subdeck but
     * another topic. Labels that are also subdeck names (Thorax, Practical...) only ever narrow the pool, so the
     * topic is the thing that's not just "where it is". Only the card being asked moves up or down in Learn. */
    const GROUP_CHANCE = 0.3;
    const pretty = s => cap(String(s).replace(/_/g, " ").replace(/\s+/g, " ").trim().toLowerCase());
    const groupInfo = (() => {
      const deckSegs = new Set();
      for (const it of items) for (const seg of String(it.deck || "").split("::")) if (seg) deckSegs.add(normalize(seg));
      const labels = new Map(), byKey = new Map();
      const add = (it, raw) => {
        const label = pretty(raw), key = normalize(label);
        if (!key) return;
        let g = byKey.get(key);
        if (!g) byKey.set(key, (g = { key, label, structural: deckSegs.has(key), ids: new Set() }));
        g.ids.add(it.id); labels.get(it.id).add(g);
      };
      for (const it of items) {
        labels.set(it.id, new Set());
        // "LabTopic::Muscles" -> Muscles; "Anatomy::Bones::Forearm" -> Bones, Forearm (the first part is just a namespace)
        for (const t of it.tags || []) { if (/^(marked|leech)$/i.test(t)) continue; const segs = t.split("::"); for (const seg of segs.length > 1 ? segs.slice(1) : segs) add(it, seg); }
        for (const seg of String(it.deck || "").split("::")) if (seg) add(it, seg);
      }
      return { labels };
    })();
    const shortName = o => { const t = answerText(o).trim(); return t && t.length <= 60 && !/<img/i.test(answerOf(o)) ? t : null; };

    function groupQuestion(it) {
      const anchor = shortName(it);
      if (!anchor) return null;
      const mine = [...groupInfo.labels.get(it.id)].filter(g => g.ids.size < items.length && g.ids.size >= 2);
      for (const T of shuffle(mine.filter(g => !g.structural))) {
        // every way this topic's answers are named anywhere, so none of them is offered as a wrong option
        const topicNames = items.filter(o => T.ids.has(o.id)).map(shortName).filter(Boolean);
        const topicNorm = new Set(topicNames.map(normalize));
        // tags aren't perfect: a "pulmonary vein" tagged as viscera is still a vein. So when most of the topic's
        // answers end in the same word (vein, artery, nerve, muscle...), nothing ending in that word is offered as wrong.
        const kindOf = n => normalize(n.replace(/\([^)]*\)/g, " ")).split(" ").filter(Boolean).pop() || "";
        const kinds = new Map();
        for (const n of topicNames) { const k = kindOf(n); if (k.length > 2) kinds.set(k, (kinds.get(k) || 0) + 1); }
        const topicKind = k => (kinds.get(k) || 0) >= Math.max(2, topicNames.length * 0.2);
        // narrowest region / subdeck first (Thorax before Practical), then the whole deck
        const contexts = mine.filter(g => g !== T).sort((a, b) => a.ids.size - b.ids.size);
        for (const C of [...contexts, null]) {
          const pool = C ? items.filter(o => C.ids.has(o.id)) : items;
          const seen = new Set([normalize(anchor)]), right = [], wrong = [];
          for (const o of shuffle(pool)) {
            const n = shortName(o);
            if (!n || seen.has(normalize(n))) continue;
            seen.add(normalize(n));
            if (T.ids.has(o.id)) { if (!sameAnswer(n, anchor)) right.push(n); }
            else if (!topicNorm.has(normalize(n)) && !topicKind(kindOf(n)) && !topicNames.some(tn => sameAnswer(n, tn))) wrong.push({ o, n });
          }
          if (wrong.length < 2) continue;
          // 1-4 right answers (usually 2-3), the rest wrong: 5-6 options in all
          const maxRight = Math.min(4, 1 + right.length);
          const k = Math.max(Math.min(2, maxRight), 1 + Math.floor(Math.random() * maxRight));
          const picksRight = [anchor, ...right.slice(0, k - 1)];
          let cands = wrong;
          if (st.opts.choices !== "random") {
            const me = feat(it);
            cands = wrong.map(w => ({ ...w, s: similarity(me, feat(w.o)) })).sort((a, b) => b.s - a.s).slice(0, 12);
            cands = shuffle(cands);
          }
          const picksWrong = [];
          for (const w of cands) {
            if (picksWrong.length >= Math.max(2, 6 - k)) break;
            if (![...picksRight, ...picksWrong].some(x => sameAnswer(x, w.n))) picksWrong.push(w.n);
          }
          if (picksWrong.length < 2) continue;
          return {
            topic: T.label, context: C ? C.label : "",
            opts: shuffle([...picksRight.map(t => ({ text: cap(t), ok: true })), ...picksWrong.map(t => ({ text: cap(t), ok: false }))]),
          };
        }
      }
      return null;
    }

    function askMulti(it, card, opts, isGroup = false) {
      const body = card.querySelector(".q-body");
      body.innerHTML = `<div class="q-label">Select all that apply${isGroup ? " (it can be just one)" : ""}</div><div class="choices"></div>
        <div class="row" style="margin-top:12px;justify-content:flex-end;gap:8px"><button class="btn btn-ghost btn-sm" data-dk>Don't know?</button>
        <button class="btn btn-primary" data-check disabled>Check <span class="kbd" style="color:#fff;border-color:#fff8">Enter</span></button></div>`;
      const grid = body.querySelector(".choices");
      const checkBtn = body.querySelector("[data-check]");
      const picked = new Set();
      const btns = opts.map((o, i) => {
        const b = h(`<button class="choice multi" role="checkbox" aria-checked="false"><span class="num">${i + 1}</span><span class="box"></span><span>${esc(o.text)}</span></button>`);
        b.onclick = () => {
          if (done) return;
          picked.has(i) ? picked.delete(i) : picked.add(i);
          b.classList.toggle("picked", picked.has(i));
          b.setAttribute("aria-checked", picked.has(i));
          checkBtn.disabled = !picked.size;
        };
        grid.appendChild(b);
        return b;
      });
      let done = false;
      const fb = card.querySelector(".feedback");
      function check(giveUp = false) {
        if (done || (!giveUp && !picked.size)) return;
        done = true;
        btns.forEach(x => (x.disabled = true));
        body.querySelectorAll("[data-dk],[data-check]").forEach(x => x.remove());
        const total = opts.filter(o => o.ok).length;
        let hits = 0, extra = 0;
        opts.forEach((o, i) => {
          const b = btns[i], on = picked.has(i);
          if (o.ok && on) { hits++; b.classList.add("correct"); }
          else if (o.ok) b.classList.add("missed");
          else if (on) { extra++; b.classList.add("wrong"); }
          else b.classList.add("dim");
        });
        const ok = !giveUp && hits === total && !extra;
        if (ok) {
          fb.className = "feedback good"; fb.textContent = `✓ All ${total} - ${["nice work!", "you got them all!", "perfect!", "great job!"][(Math.random() * 4) | 0]}`;
          result(it, true, card, card);
          setTimeout(ask, 1100);
        } else {
          fb.className = "feedback bad";
          fb.textContent = giveUp ? `No worries - the ${total} green ones are the answer. It'll come back.`
            : `✗ ${hits} of ${total} right${extra ? `, plus ${extra} that ${extra === 1 ? "doesn't" : "don't"} belong` : ""}. The green ones are the full answer.`;
          result(it, false, card);
          continueBtn(fb);
        }
      }
      checkBtn.onclick = () => check();
      body.querySelector("[data-dk]").onclick = () => check(true);
      onKey(e => {
        if (done) { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); const n = fb.querySelector("[data-next]"); n && n.click(); } return; }
        if (e.key === "Enter") { e.preventDefault(); check(); return; }
        const n = parseInt(e.key, 10);
        if (n >= 1 && n <= btns.length) { e.preventDefault(); btns[n - 1].click(); }
      });
    }

    function askWritten(it, card) {
      const body = card.querySelector(".q-body");
      body.innerHTML = `<div class="q-label">Type the ${st.opts.dir === "front" ? "definition" : "term"}</div>
        <div class="written-row"><input class="input" placeholder="Type the answer" autocomplete="off" spellcheck="false">
        <button class="btn btn-primary">Answer</button></div>
        <div style="margin-top:12px;text-align:right"><button class="btn btn-ghost btn-sm" data-dk>Don't know?</button></div>`;
      const input = body.querySelector("input");
      const fb = card.querySelector(".feedback");
      let done = false;
      setTimeout(() => input.focus(), 30);
      const submit = (giveUp = false) => {
        if (done) return;
        if (!giveUp && !input.value.trim()) return input.focus();
        done = true;
        input.disabled = true;
        body.querySelectorAll("button").forEach(b => (b.disabled = true));
        const g = giveUp ? "wrong" : grade(input.value, answerText(it), st.opts.grading);
        if (g !== "wrong") {
          input.style.borderColor = "var(--good)";
          input.style.background = "var(--good-soft)";
          fb.className = "feedback good";
          const exactly = `<span class="card-content ${nt(it.mid)}">${answerOf(it)}</span>`;
          fb.innerHTML = g === "exact" ? "✓ Perfect!"
            : g === "close" ? `✓ Close enough! Watch the spelling: ${exactly}`
            : `✓ Accepted! The card words it as: ${exactly}`;
          result(it, true, card, input);
          setTimeout(ask, g === "exact" ? 1000 : 2200);
        } else {
          fb.className = "feedback bad";
          fb.textContent = giveUp ? "Here's the answer - you'll see it again soon." : "✗ Not quite. Study this one!";
          const cmp = h(`<div class="answer-compare">
            ${giveUp ? "" : `<div class="yours"><small>You said</small>${esc(input.value)}</div>`}
            <div class="right"><small>Correct answer</small><span class="card-content ${nt(it.mid)}">${answerOf(it)}</span></div></div>`);
          body.appendChild(cmp);
          input.parentElement.remove();
          body.querySelector("[data-dk]").parentElement.remove();
          result(it, false, card);
          continueBtn(fb, giveUp ? "" : `<button class="btn btn-ghost" data-ov>Override: I was right</button>`);
          const ov = fb.querySelector("[data-ov]");
          if (ov) ov.onclick = () => { fb.innerHTML = ""; override(it, card); };
        }
      };
      body.querySelector(".btn-primary").onclick = () => submit();
      body.querySelector("[data-dk]").onclick = () => submit(true);
      onKey(e => {
        if (e.key !== "Enter") return;
        e.preventDefault();
        if (!done) submit();
        else { const n = fb.querySelector("[data-next]"); n && n.click(); }
      });
    }

    function roundSummary() {
      const c = counts();
      const pct = Math.round(100 * c.mastered / focus.length);
      if (c.mastered === focus.length) return complete();
      stage.innerHTML = "";
      const right = round.items.filter(it => round.first[it.id]).length;
      const el = h(`<div class="q-card">
        <div class="row"><div><h2 style="margin:0">${right === round.items.length ? "Flawless round! ✨" : "Round complete! 🎉"}</h2>
        <div class="muted">${right} of ${round.items.length} right on the first try · ${pct}% of ${deckWord} mastered</div></div>
        <span class="spacer"></span><button class="btn btn-primary btn-lg" id="cont">Continue <span class="kbd" style="color:#fff;border-color:#fff8">Enter</span></button></div>
        <div class="summary-list">${round.items.map(it => `<div class="summary-item"><span>${round.first[it.id] ? "✅" : "🔁"}</span>
          <div class="card-content ${nt(it.mid)}">${promptOf(it)}</div><div class="card-content muted ${nt(it.mid)}">${answerOf(it)}</div></div>`).join("")}</div></div>`);
      stage.appendChild(el);
      if (right === round.items.length) FX.burst(innerWidth / 2, innerHeight / 3, 90, 1.4);
      el.querySelector("#cont").onclick = startRound;
      el.querySelector("#cont").focus();
      onKey(e => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); startRound(); } });
      round = null;
      paintBar();
    }

    function complete() {
      stage.innerHTML = "";
      const acc = sessionTotal ? Math.round(100 * sessionCorrect / sessionTotal) : 100;
      stage.appendChild(h(`<div class="panel done-screen"><div class="emoji">🏆</div>
        <h1>You've mastered all ${focus.length} ${starred ? "starred " : ""}cards!</h1>
        <p class="muted">${sessionTotal ? `This session: ${plural(sessionTotal, "answer")}, ${acc}% correct, best streak ${FX.best} 🔥` : "Every card in this deck is mastered."}</p>
        <p class="muted">To keep them in memory for the long run, use <b>Spaced review</b> - Quizki will bring each card back right before you'd forget it.</p>
        <div class="row" style="justify-content:center;margin-top:20px">
          <a class="btn btn-primary btn-lg" href="#/deck/${id}/review">🧠 Spaced review</a>
          <button class="btn btn-lg" id="again">↺ Learn again</button>
          <a class="btn btn-lg" href="#/deck/${id}">Back to deck</a></div></div>`));
      if (sessionTotal) FX.celebrate(starred ? "Starred cards mastered! ⭐" : "Deck mastered! 🏆", `${focus.length} cards`);
      // learning just the starred cards again leaves the rest of the deck's progress alone
      stage.querySelector("#again").onclick = () => { if (starred) focus.forEach(it => delete st.levels[it.id]); else st.levels = {}; st.rounds = 0; save(); startRound(); };
      onKey(null);
    }

    let starChanged = false;
    top.querySelector("#opts").onclick = () => { const nStar = items.filter(it => it.starred).length; return modal(`<h2>Learn options</h2>
      <div class="opt-group"><b>Cards to study</b><div class="seg" data-k="starred">
        <button data-v="all">All cards (${items.length})</button><button data-v="star" ${nStar ? "" : "disabled"}>⭐ Starred only (${nStar})</button></div>
        <small class="muted">${nStar ? "Starred only asks just the cards you starred; wrong answer choices still come from the whole deck. This is the same switch as on the deck page."
          : "Star cards with ☆ on a question or on the deck page, then come back here to study just those."}</small></div>
      <div class="opt-group"><b>Question types</b><div class="seg" data-k="types">
        <button data-v="mixed">Multiple choice → Written</button><button data-v="mc">Multiple choice only</button><button data-v="written">Written only</button></div></div>
      <div class="opt-group"><b>Answer with</b><div class="seg" data-k="dir">
        <button data-v="front">Definition (see term)</button><button data-v="back">Term (see definition)</button></div></div>
      <div class="opt-group"><b>Typed answer grading</b><div class="seg" data-k="grading">
        <button data-v="strict">Strict (1–2 letters off)</button><button data-v="relaxed">Relaxed (typos &amp; rewording)</button></div>
        <small class="muted">Strict: spelling and word order must be right, with at most 2 wrong letters. Relaxed: small typos in each word,
        any word order, and plurals / "the" / "of" don't matter, but it still has to name the same structure (left ≠ right, superior ≠ inferior).</small></div>
      <div class="opt-group"><b>Wrong answer choices</b><div class="seg" data-k="choices">
        <button data-v="smart">Look-alikes (harder)</button><button data-v="random">Random (easier)</button></div></div>
      <div class="opt-group"><b>"Select all that apply" questions</b><div class="seg" data-k="multi">
        <button data-v="on">On</button><button data-v="off">Off</button></div>
        <small class="muted">Cards whose answer has several parts (bullets, one per line, or "a; b" / "a, b, and c") become check-all-that-apply questions.
        Decks with tags or subdecks also get group questions now and then, like "Select all the muscles · Thorax".</small></div>
      <div class="opt-group"><b>Cards per round</b><div class="seg" data-k="roundSize">
        <button data-v="5">5</button><button data-v="7">7</button><button data-v="10">10</button><button data-v="15">15</button><button data-v="20">20</button></div></div>
      <div class="actions"><button class="btn btn-danger" id="reset">Reset progress</button><span class="spacer"></span><button class="btn btn-primary" data-close="ok">Done</button></div>`,
      (box, close) => {
        box.querySelectorAll(".seg").forEach(seg => {
          const k = seg.dataset.k;
          if (k === "starred") { // a per-deck setting shared with the deck page, not one of Learn's own options
            const paintStar = () => seg.querySelectorAll("button").forEach(b => b.classList.toggle("on", (b.dataset.v === "star") === (!!starred)));
            const was = !!starred;
            paintStar();
            seg.onclick = e => {
              const b = e.target.closest("button"); if (!b || b.disabled) return;
              const on = b.dataset.v === "star";
              App.setStarredOnly(id, on);
              starChanged = on !== was;
              seg.querySelectorAll("button").forEach(x => x.classList.toggle("on", x === b));
            };
            return;
          }
          const paint = () => seg.querySelectorAll("button").forEach(b => b.classList.toggle("on", String(st.opts[k]) === b.dataset.v));
          paint();
          seg.onclick = e => { const v = e.target.closest("button")?.dataset.v; if (!v) return; st.opts[k] = k === "roundSize" ? +v : v; paint(); save(); };
        });
        box.querySelector("#reset").onclick = () => { st.levels = {}; st.rounds = 0; save(); close("reset"); };
      }).then(() => {
        // switching between all / starred cards starts Learn over with the new set (progress is kept)
        if (starChanged) { starChanged = false; return App.render(); } // re-runs Learn; its cleanup saves progress first
        round = null; startRound();
      }); };

    startRound();
    return () => { onKey(null); if (unsaved) { clearTimeout(saveTimer); api("PUT", `api/decks/${id}/learn`, { state: st }).catch(() => {}); } flushActivity(); };
  });

  /* ================================================================ FLASHCARDS */
  route("/deck/:id/flashcards", async ({ id }) => {
    const d = await deckInfo(id);
    const { items: deckItems } = tidyItems(await api("GET", `api/decks/${id}/items`));
    if (!deckItems.length) return notEnough(d, 1, "Flashcards");
    const starred = starredPick(id, deckItems);
    const items = starred || deckItems;
    d.starOnly = !!starred;

    let shuffled = App.pref("al-fc-shuffle", "0") === "1";
    const ordered = list => shuffled ? shuffle(list) : list.slice();
    let base = items.slice(), deck = ordered(base), idx = 0, flipped = false;
    let track = App.pref("al-fc-track", "1") === "1";
    let backFirst = false;
    let know = [], learning = [];
    // pick up where you left off (kept for this browser session, e.g. after a trip to Settings)
    const PLACE_KEY = `quizki.fc.${id}${starred ? ".star" : ""}`;
    try {
      const saved = JSON.parse(sessionStorage.getItem(PLACE_KEY) || "null");
      const byId = new Map(items.map(it => [String(it.id), it]));
      const map = ids => (ids || []).map(i => byId.get(String(i))).filter(Boolean);
      if (saved && saved.track === track && saved.deck && saved.idx < saved.deck.length) {
        const d2 = map(saved.deck);
        if (d2.length === saved.deck.length) {
          base = map(saved.base).length ? map(saved.base) : base; deck = d2; idx = saved.idx;
          know = map(saved.know); learning = map(saved.learning); backFirst = !!saved.backFirst;
        }
      }
    } catch (e) {}
    const savePlace = () => {
      try {
        const ids = list => list.map(it => it.id);
        if (idx >= deck.length) sessionStorage.removeItem(PLACE_KEY);
        else sessionStorage.setItem(PLACE_KEY, JSON.stringify({ deck: ids(deck), base: ids(base), idx, know: ids(know), learning: ids(learning), track, backFirst }));
      } catch (e) {}
    };

    const top = studyTop(d, "Flashcards", `<button class="btn btn-sm" id="shuf" title="Show the cards in random order"></button>
      <button class="btn btn-sm" id="side" title="Show definition first">⇅ Flip sides</button>
      <label class="check btn btn-sm" title="Sort cards into Know / Still learning"><input type="checkbox" id="trk" ${track ? "checked" : ""}> Track progress</label>`);
    const prog = h(`<div style="margin-bottom:16px"><div class="progress-label"><span id="pl"></span><span id="pk"></span></div>
      <div class="meter"><span class="m-good" id="pb"></span></div></div>`);
    const stage = h(`<div></div>`);
    view.append(top, prog, stage);

    function paint(dir) {
      stage.innerHTML = "";
      if (idx >= deck.length) return finish();
      const it = deck[idx];
      flipped = false;
      const a = backFirst ? it.back : it.front, b = backFirst ? it.front : it.back;
      const fc = h(`<div class="flip-wrap"><div class="flip ${dir ? (dir > 0 ? "slide-l" : "slide-r") : ""}">
        <div class="side front"><span class="hint">${backFirst ? "Definition" : "Term"} · click or Space to flip</span><div class="card-content ${nt(it.mid)}">${a}</div></div>
        <div class="side back"><span class="hint">${backFirst ? "Term" : "Definition"}</span><div class="card-content ${nt(it.mid)}">${b}</div></div></div></div>`);
      const ctr = h(track
        ? `<div class="fc-controls"><button class="btn sort-btn learning" id="no">✗ Still learning <span class="kbd">1</span></button>
            <span class="muted">${idx + 1} / ${deck.length}</span>
            <button class="btn sort-btn know" id="yes">✓ Know it <span class="kbd">2</span></button></div>`
        : `<div class="fc-controls"><button class="btn round-btn" id="prev" ${idx ? "" : "disabled"}>←</button>
            <span class="muted">${idx + 1} / ${deck.length}</span><button class="btn round-btn" id="next">→</button></div>`);
      stage.append(fc, ctr);
      // the star sits on both faces, so it's there whichever side is showing
      const stars = [...fc.querySelectorAll(".side")].map(side => side.appendChild(starButton(it, items)));
      stars.forEach(b => b.addEventListener("click", () => stars.forEach(o => o !== b && App.paintStar(o, !!it.starred))));
      fc.querySelectorAll(".side").forEach(side => Media.fitBox(side));
      const flip = fc.querySelector(".flip");
      flip.onclick = () => { flipped = !flipped; flip.classList.toggle("flipped", flipped); flip.classList.remove("slide-l", "slide-r"); };
      if (track) {
        ctr.querySelector("#yes").onclick = () => mark(true);
        ctr.querySelector("#no").onclick = () => mark(false);
      } else {
        ctr.querySelector("#next").onclick = () => { idx++; paint(1); };
        ctr.querySelector("#prev").onclick = () => { if (idx) { idx--; paint(-1); } };
      }
      const done = track ? know.length + learning.length : idx;
      prog.querySelector("#pl").textContent = `${done} / ${deck.length}`;
      prog.querySelector("#pk").innerHTML = track ? `<span style="color:var(--good)">${know.length} know</span> · <span style="color:var(--hard)">${learning.length} still learning</span>` : "";
      prog.querySelector("#pb").style.width = (100 * done / deck.length) + "%";
    }

    function mark(ok) {
      const it = deck[idx];
      (ok ? know : learning).push(it);
      if (ok) FX.correct(stage.querySelector("#yes"));
      else FX.wrong(null);
      logActivity(1);
      idx++;
      paint(1);
    }

    function finish() {
      if (!track) {
        stage.appendChild(h(`<div class="panel done-screen"><div class="emoji">👏</div><h2>You went through all ${deck.length} cards!</h2>
          <div class="row" style="justify-content:center"><button class="btn btn-primary" id="restart">Start over</button>
          <a class="btn" href="#/deck/${id}/learn">Try Learn mode</a></div></div>`));
        stage.querySelector("#restart").onclick = () => { deck = ordered(base); idx = 0; paint(); };
        return;
      }
      const pct = Math.round(100 * know.length / deck.length);
      stage.appendChild(h(`<div class="panel done-screen"><div class="emoji">${pct === 100 ? "🌟" : "💪"}</div>
        <h2>${pct === 100 ? "You know them all!" : "Way to go! Keep focusing on the tough ones."}</h2>
        <p><b style="color:var(--good)">${know.length} know</b> · <b style="color:var(--hard)">${learning.length} still learning</b></p>
        <div class="row" style="justify-content:center">
          ${learning.length ? `<button class="btn btn-primary" id="tough">Keep reviewing ${plural(learning.length, "tough card")}</button>` : ""}
          <button class="btn" id="restart">Restart all cards</button><a class="btn" href="#/deck/${id}/learn">Learn mode</a></div></div>`));
      if (pct === 100) FX.celebrate("All known! 🌟");
      const t = stage.querySelector("#tough");
      if (t) t.onclick = () => { base = learning; deck = ordered(base); know = []; learning = []; idx = 0; paint(); };
      stage.querySelector("#restart").onclick = () => { base = items.slice(); deck = ordered(base); know = []; learning = []; idx = 0; paint(); };
    }

    // Shuffle is an on/off setting (remembered). Toggling reorders only the cards after the current one,
    // so your place and Know / Still learning progress are kept.
    const shufBtn = top.querySelector("#shuf");
    const paintShuf = () => {
      shufBtn.innerHTML = `🔀 Shuffle: <b>${shuffled ? "On" : "Off"}</b>`;
      shufBtn.classList.toggle("on", shuffled); shufBtn.setAttribute("aria-pressed", shuffled);
    };
    shufBtn.onclick = () => {
      shuffled = !shuffled; App.setPref("al-fc-shuffle", shuffled ? "1" : "0"); paintShuf();
      if (idx < deck.length) {
        const keep = deck.slice(0, idx + 1), seen = new Set(keep);
        deck = keep.concat(shuffled ? shuffle(deck.slice(idx + 1)) : base.filter(it => !seen.has(it)));
      }
      toast(shuffled ? "Shuffle on 🔀 cards will come in random order" : "Shuffle off: back to deck order");
    };
    paintShuf();
    top.querySelector("#side").onclick = () => { backFirst = !backFirst; paint(); };
    top.querySelector("#trk").onchange = e => { track = e.target.checked; App.setPref("al-fc-track", track ? "1" : "0"); know = []; learning = []; idx = 0; paint(); };

    onKey(e => {
      if (idx >= deck.length) return;
      if (e.key === " " || e.key === "ArrowUp" || e.key === "ArrowDown") { e.preventDefault(); stage.querySelector(".flip").click(); }
      else if (track && (e.key === "1" || e.key === "ArrowLeft")) mark(false);
      else if (track && (e.key === "2" || e.key === "ArrowRight")) mark(true);
      else if (!track && e.key === "ArrowRight") { idx++; paint(1); }
      else if (!track && e.key === "ArrowLeft" && idx) { idx--; paint(-1); }
    });
    paint();
    return () => { savePlace(); flushActivity(); };
  });

  /* ================================================================ SPACED REVIEW (Anki) */
  route("/deck/:id/review", async ({ id }) => {
    const d = await deckInfo(id);
    const top = studyTop(d, "Spaced review", `<div class="counts" id="counts"></div>
      <button class="btn btn-sm" id="undo" title="Undo last answer (Ctrl+Z)" disabled>↶ Undo</button>`);
    const stage = h(`<div></div>`);
    view.append(top, stage);
    let cur = null, revealed = false, reviewed = 0, right = 0, answeredAny = false, busy = false;
    let refreshTimer = null;

    const RATE = [
      [1, "again", "Forgot"], [2, "hard", "Hard"], [3, "good", "Got it"], [4, "easy", "Easy"],
    ];

    async function load() {
      clearTimeout(refreshTimer);
      cur = await api("GET", `api/decks/${id}/review`);
      if (cur.question != null) cur.question = tidy(cur.question);
      if (cur.answer != null) cur.answer = tidy(cur.answer);
      revealed = false;
      stage.innerHTML = "";
      top.querySelector("#undo").disabled = !answeredAny;
      if (cur.done) return done();
      const c = cur.counts;
      const q = cur.queue; // 0 new, 1/3 learning, 2 review
      top.querySelector("#counts").innerHTML = `<span class="c-new ${q === 0 ? "active" : ""}" title="New">${c.new} new</span>
        <span class="c-learn ${q === 1 || q === 3 ? "active" : ""}" title="Learning">${c.learn} learning</span>
        <span class="c-review ${q === 2 ? "active" : ""}" title="Review">${c.review} to review</span>`;
      const card = h(`<div class="q-card review-card"><div class="card-content ${nt(cur.mid)}">${cur.question}</div></div>`);
      const ctr = h(`<div class="reveal-row" style="margin-top:22px;text-align:center"><button class="btn btn-primary btn-lg" style="min-width:260px">Show answer <span class="kbd" style="color:#fff;border-color:#fff8">Space</span></button></div>`);
      stage.append(card, ctr);
      Media.fit(card, { bottom: ".reveal-row" });
      ctr.querySelector("button").onclick = reveal;
      ctr.querySelector("button").focus();
      card.querySelectorAll("audio").forEach((a, i) => i === 0 && a.play().catch(() => {}));
    }

    function reveal() {
      if (revealed || !cur || cur.done) return;
      revealed = true;
      stage.innerHTML = "";
      const card = h(`<div class="q-card review-card"><div class="card-content ${nt(cur.mid)}">${cur.answer}</div></div>`);
      const rate = h(`<div><p class="muted" style="text-align:center;margin:18px 0 0">How well did you remember it?</p><div class="rate">${RATE.map(([n, cls, label], i) =>
        `<button class="btn ${cls}" data-r="${n}">${label}<small>${esc(cur.labels[i] || "")}</small><span class="kbd" style="margin-top:4px">${n}</span></button>`).join("")}</div></div>`);
      stage.append(card, rate);
      Media.fit(card, { bottom: ".rate" });
      rate.querySelectorAll("[data-r]").forEach(b => (b.onclick = () => answer(+b.dataset.r, b)));
      rate.querySelector('[data-r="3"]').focus();
      const auds = card.querySelectorAll("audio");
      auds.length && auds[auds.length - 1].play().catch(() => {});
    }

    async function answer(r, btn) {
      if (busy || !revealed) return;
      busy = true;
      try {
        await api("POST", "api/review/answer", { id: cur.id, rating: r });
        reviewed++; answeredAny = true;
        if (r > 1) { right++; FX.correct(btn); } else FX.wrong(stage.querySelector(".q-card"));
        App.bumpToday(1);
        await new Promise(res => setTimeout(res, r > 1 ? 350 : 450));
        await load();
      } catch (e) { fail(e); } finally { busy = false; }
    }

    async function undo() {
      if (!answeredAny || busy) return;
      busy = true;
      try {
        await api("POST", "api/undo");
        reviewed = Math.max(0, reviewed - 1);
        if (App.stats) App.stats.today = Math.max(0, App.stats.today - 1);
        toast("Undid last answer");
        await load();
      } catch (e) { fail(e); } finally { busy = false; }
    }

    function done() {
      top.querySelector("#counts").innerHTML = "";
      const mins = cur.secsUntilNext > 0 ? Math.ceil(cur.secsUntilNext / 60) : 0;
      const acc = reviewed ? Math.round(100 * right / reviewed) : 0;
      stage.appendChild(h(`<div class="panel done-screen"><div class="emoji">🎉</div>
        <h1>${reviewed ? "Session complete!" : "All caught up!"}</h1>
        ${reviewed ? `<p>You reviewed <b>${plural(reviewed, "card")}</b> · ${acc}% remembered · best streak <b>${FX.best} 🔥</b></p>` : ""}
        <p class="muted">${cur.learnRemaining ? `${plural(cur.learnRemaining, "card")} you're still learning will come back ${mins ? `in about ${plural(mins, "minute")}` : "soon"}. Stay on this page and they'll show up.` :
          "Quizki will bring cards back when it's the best time to review them. Come back tomorrow to keep your streak!"}</p>
        <div class="row" style="justify-content:center;margin-top:18px">
          <a class="btn btn-primary" href="#/deck/${id}/learn">🎯 Learn mode</a><a class="btn" href="#/deck/${id}/match">⚡ Match</a><a class="btn" href="#/">Home</a></div></div>`));
      if (reviewed) FX.celebrate("Done for today! 🎉", `${plural(reviewed, "card")} reviewed`);
      if (cur.learnRemaining && cur.secsUntilNext > 0 && cur.secsUntilNext < 3600) refreshTimer = setTimeout(load, (cur.secsUntilNext + 1) * 1000);
    }

    top.querySelector("#undo").onclick = undo;
    onKey(e => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") { e.preventDefault(); return undo(); }
      if (!cur || cur.done) return;
      if (!revealed && (e.key === " " || e.key === "Enter")) { e.preventDefault(); reveal(); }
      else if (revealed && (e.key === " " || e.key === "Enter")) { e.preventDefault(); answer(3, stage.querySelector('[data-r="3"]')); }
      else if (revealed && ["1", "2", "3", "4"].includes(e.key)) { e.preventDefault(); answer(+e.key, stage.querySelector(`[data-r="${e.key}"]`)); }
    });
    await load();
    return () => clearTimeout(refreshTimer);
  });

  /* ================================================================ MATCH */
  route("/deck/:id/match", async ({ id }) => {
    const d = await deckInfo(id);
    const { items: deckItems } = tidyItems(await api("GET", `api/decks/${id}/items`));
    const starred = starredPick(id, deckItems, 2);
    const items = starred || deckItems;
    d.starOnly = !!starred;
    const usable = [];
    const seen = new Set();
    for (const it of shuffle(items)) {
      const k = it.frontText + "\u0000" + it.backText;
      if (seen.has(it.frontText) || seen.has(it.backText) || seen.has(k)) continue;
      seen.add(it.frontText); seen.add(it.backText);
      usable.push(it);
    }
    if (usable.length < 2) return notEnough(d, 2, "Match");
    const bestKey = `al-match-best-${id}`;

    const top = studyTop(d, "Match", `<div class="timer" id="timer">0.0</div>`);
    const stage = h(`<div></div>`);
    view.append(top, stage);
    let raf = null;

    function intro() {
      const best = parseFloat(App.pref(bestKey, "0"));
      stage.innerHTML = "";
      stage.appendChild(h(`<div class="panel done-screen"><div class="emoji">⚡</div><h1>Ready to play?</h1>
        <p class="muted">Match all the terms with their definitions as fast as you can.<br>Wrong matches add 1 second.</p>
        ${best ? `<p>Your best: <b>${best.toFixed(1)}s</b></p>` : ""}
        <button class="btn btn-primary btn-lg" id="go">Start game</button></div>`));
      stage.querySelector("#go").onclick = play;
      stage.querySelector("#go").focus();
    }

    function play() {
      FX.reset();
      const pairs = shuffle(usable).slice(0, 6);
      const tiles = shuffle(pairs.flatMap(p => [{ id: p.id, mid: p.mid, html: p.front }, { id: p.id, mid: p.mid, html: p.back }]));
      stage.innerHTML = "";
      const grid = h(`<div class="match-grid"></div>`);
      stage.appendChild(grid);
      let sel = null, left = pairs.length, penalty = 0;
      const t0 = performance.now();
      const timer = top.querySelector("#timer");
      const tick = () => { timer.textContent = ((performance.now() - t0) / 1000 + penalty).toFixed(1); raf = requestAnimationFrame(tick); };
      tick();
      tiles.forEach(t => {
        const el = h(`<div class="tile card-content ${nt(t.mid)}">${t.html}</div>`);
        el.querySelectorAll("audio").forEach(a => a.remove());
        el.onclick = () => {
          if (el.classList.contains("gone")) return;
          if (!sel) { sel = { t, el }; el.classList.add("sel"); return; }
          if (sel.el === el) { el.classList.remove("sel"); sel = null; return; }
          const a = sel; sel = null;
          if (a.t.id === t.id) {
            a.el.classList.remove("sel");
            a.el.classList.add("hit"); el.classList.add("hit");
            if (FX.correct(el, Forest.counts("match", t.id))) Forest.earn(FX.graded);
            setTimeout(() => { a.el.classList.add("gone"); el.classList.add("gone"); }, 250);
            if (--left === 0) finish((performance.now() - t0) / 1000 + penalty);
          } else {
            penalty += 1;
            FX.wrong(null);
            [a.el, el].forEach(x => { x.classList.remove("sel"); x.classList.add("bad"); setTimeout(() => x.classList.remove("bad"), 400); });
          }
        };
        grid.appendChild(el);
      });
    }

    function finish(secs) {
      cancelAnimationFrame(raf);
      top.querySelector("#timer").textContent = secs.toFixed(1);
      logActivity(6);
      const best = parseFloat(App.pref(bestKey, "0"));
      const record = !best || secs < best;
      if (record) App.setPref(bestKey, String(secs));
      setTimeout(() => {
        stage.innerHTML = "";
        stage.appendChild(h(`<div class="panel done-screen"><div class="emoji">${record ? "🏅" : "⏱️"}</div>
          <h1>${secs.toFixed(1)} seconds</h1>
          <p class="muted">${record ? (best ? `New personal record! Previous best ${best.toFixed(1)}s` : "Your first record - now beat it!") : `Your best is ${best.toFixed(1)}s. So close!`}</p>
          <div class="row" style="justify-content:center"><button class="btn btn-primary btn-lg" id="again">Play again</button><a class="btn btn-lg" href="#/deck/${id}">Back to deck</a></div></div>`));
        if (record) FX.celebrate("New record! 🏅", `${secs.toFixed(1)} seconds`);
        stage.querySelector("#again").onclick = play;
        stage.querySelector("#again").focus();
      }, 400);
    }

    intro();
    return () => { cancelAnimationFrame(raf); flushActivity(); };
  });

  App.boot();
})();
