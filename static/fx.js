/* Streak + celebration effects: confetti, combo counter, banners, sounds. */
const FX = (() => {
  const canvas = document.getElementById("fx");
  const ctx = canvas.getContext("2d");
  const comboEl = document.getElementById("combo");
  const bannerEl = document.getElementById("banner");
  let parts = [];
  let running = false;
  // The answer streak survives switching decks, visiting Home / Settings and even closing the app:
  // only a wrong answer ends it. `best` is the best streak of the current study session.
  const COMBO_KEY = "quizki.combo";
  let combo = (() => { try { return Math.max(0, parseInt(localStorage.getItem(COMBO_KEY), 10) || 0); } catch (e) { return 0; } })();
  let best = 0;
  // the part of the streak the app checked itself (Learn / Match): only this earns forest rewards,
  // so tapping "Know it" in Flashcards can't farm trees
  const GRADED_KEY = "quizki.gradedCombo";
  let graded = (() => { try { return Math.max(0, parseInt(localStorage.getItem(GRADED_KEY), 10) || 0); } catch (e) { return 0; } })();
  const saveCombo = () => { try { localStorage.setItem(COMBO_KEY, String(combo)); localStorage.setItem(GRADED_KEY, String(graded)); } catch (e) {} };
  let audio = null;

  const pref = (k, d) => { try { const v = localStorage.getItem(k); return v === null ? d : v === "1"; } catch (e) { return d; } };
  const reduced = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const soundOn = () => pref("al-sound", true);
  const animOn = () => pref("al-anim", true) && !reduced();

  function resize() {
    canvas.width = innerWidth * devicePixelRatio;
    canvas.height = innerHeight * devicePixelRatio;
  }
  addEventListener("resize", resize);
  resize();

  const COLORS = ["#4255ff", "#18ae79", "#ffcd1f", "#ff725b", "#c026d3", "#06b6d4", "#ff9f1c"];

  function burst(x, y, n = 40, spread = 1) {
    if (!animOn()) return;
    const d = devicePixelRatio;
    for (let i = 0; i < n; i++) {
      const a = Math.random() * Math.PI * 2;
      const s = (3 + Math.random() * 7) * spread;
      parts.push({
        x: x * d, y: y * d, vx: Math.cos(a) * s * d, vy: (Math.sin(a) * s - 5) * d,
        r: (4 + Math.random() * 5) * d, c: COLORS[(Math.random() * COLORS.length) | 0],
        rot: Math.random() * 6, vr: (Math.random() - .5) * .4, life: 1, shape: Math.random() < .3 ? "c" : "r",
      });
    }
    if (!running) { running = true; requestAnimationFrame(tick); }
  }

  function rain(n = 160) {
    if (!animOn()) return;
    const d = devicePixelRatio;
    for (let i = 0; i < n; i++) {
      parts.push({
        x: Math.random() * canvas.width, y: -Math.random() * canvas.height * .5, vx: (Math.random() - .5) * 3 * d,
        vy: (2 + Math.random() * 4) * d, r: (4 + Math.random() * 6) * d, c: COLORS[(Math.random() * COLORS.length) | 0],
        rot: Math.random() * 6, vr: (Math.random() - .5) * .3, life: 1.6, shape: "r",
      });
    }
    if (!running) { running = true; requestAnimationFrame(tick); }
  }

  function tick() {
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    const g = .25 * devicePixelRatio;
    parts = parts.filter(p => p.life > 0 && p.y < canvas.height + 50);
    for (const p of parts) {
      p.vy += g; p.vx *= .985; p.x += p.vx; p.y += p.vy; p.rot += p.vr; p.life -= .009;
      ctx.save();
      ctx.globalAlpha = Math.max(0, Math.min(1, p.life));
      ctx.translate(p.x, p.y); ctx.rotate(p.rot); ctx.fillStyle = p.c;
      if (p.shape === "c") { ctx.beginPath(); ctx.arc(0, 0, p.r / 2, 0, 7); ctx.fill(); }
      else ctx.fillRect(-p.r / 2, -p.r / 4, p.r, p.r / 2);
      ctx.restore();
    }
    if (parts.length) requestAnimationFrame(tick);
    else { running = false; ctx.clearRect(0, 0, canvas.width, canvas.height); }
  }

  /* --- sound (synthesised, no files needed) */
  function tone(freqs, dur = .12, type = "sine", vol = .12) {
    if (!soundOn()) return;
    try {
      audio = audio || new (window.AudioContext || window.webkitAudioContext)();
      let t = audio.currentTime;
      for (const f of freqs) {
        const o = audio.createOscillator(), gn = audio.createGain();
        o.type = type; o.frequency.value = f;
        gn.gain.setValueAtTime(vol, t);
        gn.gain.exponentialRampToValueAtTime(.001, t + dur * 1.8);
        o.connect(gn).connect(audio.destination);
        o.start(t); o.stop(t + dur * 2);
        t += dur * .7;
      }
    } catch (e) {}
  }

  function floatText(text, x, y, color) {
    if (!animOn()) return;
    const el = document.createElement("div");
    el.className = "float-text";
    el.textContent = text;
    el.style.left = x + "px";
    el.style.top = y + "px";
    if (color) el.style.color = color;
    document.body.appendChild(el);
    setTimeout(() => el.remove(), 1000);
  }

  function banner(big, small = "") {
    // emoji keep their own colors (the gradient would turn them into blobs)
    const emo = t => t.replace(/(\p{Extended_Pictographic}(?:\uFE0F|\u200D\p{Extended_Pictographic})*)/gu, '<span class="emo">$1</span>');
    bannerEl.innerHTML = `<span class="b-big">${emo(big)}</span>${small ? `<small>${small}</small>` : ""}`;
    bannerEl.classList.remove("show");
    void bannerEl.offsetWidth;
    bannerEl.classList.add("show");
  }

  function flash() {
    if (!animOn()) return;
    document.body.classList.remove("flash");
    void document.body.offsetWidth;
    document.body.classList.add("flash");
    setTimeout(() => document.body.classList.remove("flash"), 700);
  }

  const PRAISE = ["Nice!", "Correct!", "Great!", "Yes!", "Nailed it!", "Awesome!", "Perfect!", "Brilliant!"];
  // you can be on fire... so your forest doesn't have to be
  const MILESTONES = {
    3: ["3 in a row!", "Sparks are flying ✨"],
    5: ["5 STREAK! 🔥", "You're on fire. Your forest isn't 🌲"],
    10: ["10 STREAK! 🔥🔥", "Hot streak, cool forest 🌲💨"],
    15: ["15 STREAK! 🔥🔥🔥", "Too hot for storm clouds ☀️"],
    20: ["20 STREAK! 🚀", "Lightning can't catch you ⚡"],
    30: ["30 STREAK! 👑", "Certified forest ranger 🌲👑"],
    50: ["50 STREAK! 💥", "The only wildfire here is your brain 🧠🔥"],
    75: ["75 STREAK! 🤯", "Mother Nature is taking notes 🌿"],
    100: ["100 STREAK! 💯", "Legend of the forest 🦄"],
  };
  const BIG = [["{n} STREAK! 🔥", "Still blazing. Forest still safe 🌲"], ["{n} STREAK! ⚡", "Storms are scared of you"], ["{n} STREAK! 🌳", "You're growing a rainforest"]];

  function centerOf(el) {
    if (!el) return { x: innerWidth / 2, y: innerHeight / 2 };
    const r = el.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  }

  function renderCombo(bump) {
    comboEl.className = "combo";
    if (combo < 2) return;
    const tier = combo >= 20 ? 4 : combo >= 10 ? 3 : combo >= 5 ? 2 : 1;
    comboEl.innerHTML = `${combo >= 20 ? "🔥🔥🔥" : combo >= 10 ? "🔥🔥" : "🔥"} ${combo} streak`;
    comboEl.classList.add("show", "t" + tier);
    if (bump) { void comboEl.offsetWidth; comboEl.classList.add("bump"); }
  }

  /** Call when the learner gets something right. `el` = element to burst from. `checked` = the app graded it
   *  and it may earn sunshine (see Forest.counts). Returns true when the sunshine streak went up. */
  function correct(el, checked = false) {
    combo++;
    if (checked) graded++;
    lostTo = null;
    saveCombo();
    best = Math.max(best, combo);
    const ret = !!checked;
    const { x, y } = centerOf(el);
    const step = Math.min(combo, 12);
    tone([523.25 * Math.pow(2, step / 12), 659.25 * Math.pow(2, step / 12), 783.99 * Math.pow(2, step / 12)], .08, "triangle", .1);
    burst(x, y, 18 + Math.min(combo, 20) * 3, 1 + Math.min(combo, 20) / 30);
    floatText(combo >= 3 ? `${PRAISE[(Math.random() * PRAISE.length) | 0]} ×${combo}` : PRAISE[(Math.random() * PRAISE.length) | 0], x, y - 20);
    renderCombo(true);
    const m = MILESTONES[combo] || (combo > 100 && combo % 25 === 0 ? BIG[(combo / 25) % BIG.length].map(x => x.replace("{n}", combo)) : null);
    if (m) {
      banner(m[0], m[1]);
      flash();
      if (combo >= 5) rain(combo >= 20 ? 260 : 140);
      setTimeout(() => tone([523.25, 659.25, 783.99, 1046.5], .1, "square", .06), 120);
    }
    return ret;
  }

  /** Set by the last miss, so "Override: I was right" can hand the streak back. */
  let lostTo = null;
  /** Undo the last miss: restore both streaks as they were (the overridden answer itself earns nothing). */
  function undoWrong() {
    if (!lostTo) return;
    combo = lostTo.combo; graded = lostTo.graded; lostTo = null;
    saveCombo();
    best = Math.max(best, combo);
    renderCombo(false);
  }

  /** Call when the learner misses. */
  function wrong(el) {
    const lost = combo;
    lostTo = { combo, graded };
    combo = 0;
    graded = 0;
    saveCombo();
    tone([220, 174.6], .14, "sine", .1);
    if (el && animOn()) { el.classList.remove("shake"); void el.offsetWidth; el.classList.add("shake"); }
    if (lost >= 2) {
      comboEl.innerHTML = `💔 ${lost} streak`;
      comboEl.classList.add("broken");
      if (lost >= 5) App.toast(`Your ${lost}-answer streak ended. You'll get it back! 💪`);
      setTimeout(() => (comboEl.className = "combo"), 800);
    } else comboEl.className = "combo";
  }

  function celebrate(big, small) {
    banner(big, small);
    flash();
    rain(240);
    tone([523.25, 659.25, 783.99, 1046.5, 1318.5], .11, "triangle", .1);
  }

  /** A "you earned something" card that pops up from the bottom. */
  let rewardEl = null, rewardTimer = 0;
  function reward(emoji, title, sub = "", tier = "") {
    if (!rewardEl) { rewardEl = document.createElement("div"); rewardEl.className = "reward-pop"; rewardEl.setAttribute("role", "status"); document.body.appendChild(rewardEl); }
    rewardEl.className = `reward-pop ${tier}`;
    rewardEl.innerHTML = `<span class="r-emoji">${emoji}</span><span><b>${title}</b><small>${sub}</small></span>`;
    void rewardEl.offsetWidth;
    rewardEl.classList.add("show");
    const r = rewardEl.getBoundingClientRect();
    if (tier !== "xp") burst(r.left + 40, r.top + r.height / 2, tier === "legendary" ? 120 : 50);
    tone(tier === "legendary" ? [523.25, 659.25, 783.99, 1046.5, 1318.5, 1568] : [659.25, 783.99, 1046.5], .09, "triangle", .08);
    clearTimeout(rewardTimer);
    rewardTimer = setTimeout(() => rewardEl.classList.remove("show"), tier === "legendary" ? 5000 : tier === "xp" ? 2200 : 3600);
  }

  /** New screen / study session: keep the streak (just redraw its pill), start a fresh session best. */
  function reset() { best = 0; renderCombo(false); }

  return {
    burst, rain, correct, wrong, undoWrong, celebrate, reset, banner, tone, centerOf, reward,
    get combo() { return combo; },
    get graded() { return graded; },
    get best() { return best; },
  };
})();
