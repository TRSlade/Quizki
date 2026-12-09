/* Streak Forest: a tree is planted for every study day. Miss a day and lightning sets it on fire
   (spreading each extra day away); study again and rain puts it out, leaving stumps that regrow first.
   Everything is replayed from the study-day history, so it's always consistent with the real streak. */
const Forest = (() => {
  const DAY = 86400000;
  const toIdx = s => Math.round(Date.UTC(+s.slice(0, 4), +s.slice(5, 7) - 1, +s.slice(8, 10)) / DAY);
  const MAX_SHOWN = 80;

  // small deterministic PRNG so each tree keeps its spot and look
  function rng(seed) {
    let s = (seed * 2654435761) >>> 0 || 1;
    return () => ((s = (s ^ (s << 13)) >>> 0, s = (s ^ (s >>> 17)) >>> 0, s = (s ^ (s << 5)) >>> 0) % 100000) / 100000;
  }

  /** Replay the study history. Returns trees + current fire state + the most recent event. */
  function compute(days, todayKey) {
    const studied = Object.keys(days).filter(k => days[k] > 0).sort();
    const today = toIdx(todayKey);
    const trees = [];
    let fire = false, lastEvent = null, nextId = 0;
    if (!studied.length) return { trees, fire, lastEvent, today, empty: true };
    const studiedSet = new Set(studied.map(toIdx));
    for (let d = toIdx(studied[0]); d <= today; d++) {
      if (studiedSet.has(d)) {
        if (fire) {
          fire = false;
          for (const t of trees) if (t.state === "burning") { t.state = "stump"; t.outDay = d; }
          lastEvent = { type: "rain", day: d };
        }
        const stump = trees.find(t => t.state === "stump");
        if (stump) { stump.state = "alive"; stump.planted = d; stump.regrown = true; }
        else trees.push({ id: nextId++, planted: d, state: "alive" });
        if (!lastEvent || lastEvent.day !== d) lastEvent = { type: "plant", day: d };
      } else if (d < today) {
        // a fully missed day (today isn't over yet, so it never counts as missed)
        const alive = trees.filter(t => t.state === "alive");
        if (!alive.length) continue;
        if (!fire) { fire = true; lastEvent = { type: "lightning", day: d }; }
        // fire spreads from a random origin to the nearest half of the remaining trees
        const r = rng(d);
        const origin = alive[Math.floor(r() * alive.length)];
        const ox = pos(origin).x;
        alive.sort((a, b) => Math.abs(pos(a).x - ox) - Math.abs(pos(b).x - ox));
        for (const t of alive.slice(0, Math.ceil(alive.length / 2))) { t.state = "burning"; t.burnDay = d; }
      }
    }
    return { trees, fire, lastEvent, today, empty: false };
  }

  function pos(t) {
    const r = rng(t.id + 7);
    const y = 150 + r() * 95; // depth: further back = higher up = smaller
    return { x: 30 + r() * 740, y, kind: r() < 0.5 ? "pine" : r() < 0.8 ? "round" : "birch", hue: Math.floor(r() * 30) };
  }

  function stageOf(t, today) {
    const age = today - t.planted;
    return age <= 1 ? 0 : age <= 4 ? 1 : age <= 9 ? 2 : 3;
  }

  function treeSvg(t, today, cls = "") {
    const p = pos(t);
    const depth = 0.55 + ((p.y - 150) / 95) * 0.45;
    const s = [0.45, 0.65, 0.85, 1][stageOf(t, today)] * depth * 1.15;
    const trunk = t.state === "alive" ? "#7a4a25" : "#2b2320";
    let body = "";
    if (t.state === "stump") {
      body = `<rect x="-5" y="-9" width="10" height="9" rx="2" fill="#6b4a2e"/><ellipse cx="0" cy="-9" rx="5" ry="2" fill="#a07850"/>`;
      return `<g class="tree stump ${cls}" data-id="${t.id}" transform="translate(${p.x.toFixed(1)} ${p.y.toFixed(1)})">${body}</g>`;
    }
    const leaf = t.state === "alive" ? `hsl(${120 + p.hue - 15}, 45%, ${30 + (p.hue % 10)}%)` : "#3a3330";
    const leaf2 = t.state === "alive" ? `hsl(${120 + p.hue - 10}, 50%, ${38 + (p.hue % 10)}%)` : "#4a4240";
    if (p.kind === "pine") {
      body = `<rect x="-3" y="-14" width="6" height="14" fill="${trunk}"/>
        <path d="M0 -70 L-20 -30 L20 -30 Z" fill="${leaf2}"/><path d="M0 -55 L-25 -14 L25 -14 Z" fill="${leaf}"/>`;
    } else if (p.kind === "round") {
      body = `<rect x="-3.5" y="-26" width="7" height="26" fill="${trunk}"/>
        <circle cx="0" cy="-42" r="22" fill="${leaf}"/><circle cx="-10" cy="-50" r="13" fill="${leaf2}"/>`;
    } else {
      body = `<rect x="-2.5" y="-34" width="5" height="34" fill="${t.state === "alive" ? "#e8e2d6" : "#2b2320"}"/>
        <ellipse cx="0" cy="-48" rx="15" ry="22" fill="${leaf2}"/>`;
    }
    // every 7th tree of a streak blossoms
    if (t.state === "alive" && t.id % 7 === 6) body += `<circle cx="-8" cy="-44" r="3" fill="#ff9ec7"/><circle cx="7" cy="-38" r="3" fill="#ffc2dd"/><circle cx="2" cy="-55" r="3" fill="#ff9ec7"/>`;
    if (t.state === "burning") body += flames();
    return `<g class="tree ${t.state} ${cls}" data-id="${t.id}" transform="translate(${p.x.toFixed(1)} ${p.y.toFixed(1)}) scale(${s.toFixed(3)})">${body}</g>`;
  }

  const flames = () => `<g class="flames">
      <path d="M-14 -20 Q-18 -45 -6 -60 Q-8 -42 0 -38 Q2 -58 10 -70 Q20 -45 14 -20 Z" fill="#ff7a1a"/>
      <path d="M-8 -22 Q-10 -38 -2 -48 Q0 -36 4 -34 Q6 -46 10 -52 Q14 -36 8 -22 Z" fill="#ffd23f"/></g>`;

  function scene(state, opts = {}) {
    const { trees, today } = state;
    const shown = trees.slice(-MAX_SHOWN).sort((a, b) => pos(a).y - pos(b).y);
    const alive = trees.filter(t => t.state === "alive").length;
    const sky = state.fire ? ["#4a3a4a", "#b0603a"] : ["#8fd3ff", "#d9f1ff"];
    // wildlife moves in as the forest grows (and flees from fire)
    const bird = (x, y, s) => `<path d="M${x - 8 * s} ${y} Q${x - 4 * s} ${y - 5 * s} ${x} ${y} Q${x + 4 * s} ${y - 5 * s} ${x + 8 * s} ${y}" stroke="#34404f" stroke-width="2" fill="none" stroke-linecap="round"/>`;
    const birds = alive >= 5 && !state.fire ? `<g class="birds">${bird(0, 40, 1.2)}${bird(34, 56, 0.9)}${alive >= 20 ? bird(-30, 62, 0.8) : ""}</g>` : "";
    let animals = "";
    if (alive >= 14 && !state.fire) animals += `<text x="640" y="238" font-size="30">🦌</text>`;
    if (alive >= 30 && !state.fire) animals += `<text x="120" y="244" font-size="22">🐇</text>`;
    return `<svg class="forest-svg ${state.fire ? "on-fire" : ""}" viewBox="0 0 800 260" preserveAspectRatio="xMidYMax slice" role="img" aria-label="Streak forest">
      <defs><linearGradient id="fsky" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${sky[0]}"/><stop offset="1" stop-color="${sky[1]}"/></linearGradient></defs>
      <rect width="800" height="260" fill="url(#fsky)"/>
      ${state.fire ? `<g class="smoke"><circle cx="300" cy="60" r="40"/><circle cx="360" cy="40" r="50"/><circle cx="520" cy="55" r="45"/></g>`
        : `<circle cx="700" cy="50" r="26" fill="#ffd84d" class="sun"/>`}
      ${birds}
      <path d="M0 150 Q 150 110 300 140 T 600 130 T 800 140 V260 H0 Z" fill="${state.fire ? "#5d6b3a" : "#86c06c"}"/>
      <path d="M0 175 Q 200 150 420 170 T 800 165 V260 H0 Z" fill="${state.fire ? "#4e5a30" : "#6aab52"}"/>
      <g class="trees">${shown.map(t => treeSvg(t, today, opts.newId === t.id ? "sprout" : "")).join("")}</g>
      ${animals}
      <g class="fx-layer"></g>
    </svg>`;
  }

  function caption(state, s) {
    const alive = state.trees.filter(t => t.state === "alive").length;
    const burning = state.trees.filter(t => t.state === "burning").length;
    const stumps = state.trees.filter(t => t.state === "stump").length;
    const studiedToday = s.today > 0;
    let msg;
    if (state.empty) msg = "Study today to plant your first tree 🌱";
    else if (state.fire) msg = `<b style="color:var(--bad)">🔥 Lightning hit your forest!</b> Study now to bring the rain before it spreads.`;
    else if (studiedToday) msg = state.lastEvent?.type === "rain" && state.lastEvent.day === state.today
      ? "🌧️ The rain put the fire out! Your stumps will regrow as you keep studying."
      : "🌱 You planted today's tree. Come back tomorrow to grow your forest!";
    else msg = "Study today to plant a new tree. Miss a day and lightning may strike! ⚡";
    const bits = [`🌲 ${alive} tree${alive === 1 ? "" : "s"}`];
    if (burning) bits.push(`🔥 ${burning} burning`);
    if (stumps) bits.push(`🪵 ${stumps} stump${stumps === 1 ? "" : "s"}`);
    return `<div class="forest-cap"><span>${msg}</span><span class="muted">${bits.join(" · ")}</span></div>`;
  }

  /* ---- one-time animations */
  const seenKey = "al-forest-seen";
  const getSeen = () => { try { return JSON.parse(localStorage.getItem(seenKey)) || {}; } catch (e) { return {}; } };
  const setSeen = v => { try { localStorage.setItem(seenKey, JSON.stringify(v)); } catch (e) {} };

  function lightning(svg, state) {
    const layer = svg.querySelector(".fx-layer");
    const target = state.trees.find(t => t.state === "burning");
    const tx = target ? pos(target).x : 400, ty = target ? pos(target).y - 40 : 180;
    svg.querySelectorAll(".tree.burning .flames").forEach(f => f.classList.add("hold"));
    const bolt = `M${tx + 30} 0 L${tx - 10} ${ty * 0.45} L${tx + 15} ${ty * 0.5} L${tx - 5} ${ty}`;
    layer.innerHTML = `<rect class="flash" width="800" height="260" fill="#fff"/><path class="bolt" d="${bolt}" stroke="#fff6a8" stroke-width="5" fill="none" stroke-linejoin="round"/>`;
    FX.tone([110, 82, 65], 0.25, "sawtooth", 0.08);
    setTimeout(() => svg.querySelectorAll(".flames.hold").forEach(f => f.classList.remove("hold")), 700);
    setTimeout(() => (layer.innerHTML = ""), 1400);
  }

  function rain(svg, state, done) {
    const layer = svg.querySelector(".fx-layer");
    const r = rng(42);
    let drops = "";
    for (let i = 0; i < 90; i++) {
      const x = r() * 820 - 10, delay = (r() * 0.8).toFixed(2), dur = (0.5 + r() * 0.3).toFixed(2);
      drops += `<line x1="${x}" y1="-20" x2="${x - 6}" y2="0" style="animation-delay:${delay}s;animation-duration:${dur}s"/>`;
    }
    // show the flames that the rain is putting out
    const out = state.trees.filter(t => t.outDay === state.lastEvent.day);
    const ghosts = out.map(t => { const p = pos(t); return `<g class="ghost-fire" transform="translate(${p.x} ${p.y}) scale(0.6)">${flames()}</g>`; }).join("");
    layer.innerHTML = `<rect class="storm" width="800" height="260" fill="#2a3550"/>${ghosts}<g class="rain">${drops}</g>`;
    FX.tone([392, 330, 262], 0.2, "sine", 0.05);
    setTimeout(() => { layer.innerHTML = ""; done && done(); }, 3200);
  }

  /** Draw the forest into `el` from home-page stats, playing any new event once. */
  function render(el, s) {
    const state = compute(s.days || {}, s.todayDate);
    const seen = getSeen();
    const ev = state.lastEvent;
    const isNew = ev && (seen.day !== ev.day || seen.type !== ev.type);
    const planted = ev && ev.day === state.today && (ev.type === "plant" || ev.type === "rain");
    const newest = planted ? state.trees.filter(t => t.state === "alive").sort((a, b) => b.planted - a.planted)[0] : null;
    el.innerHTML = `<div class="forest">${scene(state, { newId: isNew && newest ? newest.id : null })}</div>${caption(state, s)}`;
    const svg = el.querySelector("svg");
    if (isNew) {
      setSeen({ day: ev.day, type: ev.type });
      if (ev.type === "lightning") setTimeout(() => lightning(svg, state), 400);
      if (ev.type === "rain") setTimeout(() => rain(svg, state), 400);
    }
  }

  /** True while the forest is burning (used to celebrate the rain when studying resumes). */
  const isBurning = s => s && s.todayDate ? compute(s.days || {}, s.todayDate).fire : false;

  return { compute, render, isBurning };
})();
