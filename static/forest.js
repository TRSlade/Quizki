/* Streak Forest.
   - A tree is planted for every study day.
   - Storm clouds: every fully missed day rolls in MISS_CLOUDS clouds. Every 10 right in a row in Learn
     blows one away. When STORM clouds have gathered, lightning strikes and the forest catches fire; the fire
     spreads every day you stay away. Study again and rain puts it out, leaving stumps that regrow first.
   - Hard-won rewards from answer streaks: fruit trees and animals that live in the forest for good.
   Everything is replayed from the study-day history + streak log, so it's always consistent. */
const Forest = (() => {
  const DAY = 86400000;
  const toIdx = s => Math.round(Date.UTC(+s.slice(0, 4), +s.slice(5, 7) - 1, +s.slice(8, 10)) / DAY);
  const MAX_SHOWN = 80;

  /* ---- weather rules */
  const STORM = 10;        // clouds that trigger a lightning strike
  const MISS_CLOUDS = 4;   // clouds added by each fully missed day
  const AFTER_STRIKE = 4;  // clouds left once the storm has spent itself
  const GUST_RUN = 10;     // every 10 right in a row blows one cloud away

  /* ---- reward rules:
   *   ☀️ sunshine (stored as "xp"): 3 in a row +10, 5 in a row +20, then every 10 in a row pays more and more
   *         (10 → 50, 20 → 75, 30 → 115 … growing ×1.5 each time, topping out at XP_MAX)
   *   🌳 fruit tree: every XP_PER_TREE sunshine (50 straight is always enough for one)
   *   🐿️ woodland animal: comes with every 3rd fruit tree
   *   🦊 rare animal: 100 in a row      🦄 legendary animal: 200 in a row */
  const XP_PER_TREE = 500, XP_MAX = 400, RARE_RUN = 100, LEGEND_RUN = 200;
  function xpFor(n) {
    if (n === 3) return 10;
    if (n === 5) return 20;
    if (n <= 0 || n % GUST_RUN) return 0;
    return Math.min(XP_MAX, Math.round(50 * Math.pow(1.5, n / GUST_RUN - 1) / 5) * 5);
  }

  const FRUIT = {
    apple: { name: "apple tree", emoji: "🍎", fruit: "#e8433a" }, orange: { name: "orange tree", emoji: "🍊", fruit: "#ff9a1f" },
    cherry: { name: "cherry blossom", emoji: "🌸", fruit: "#ff9ec7" }, lemon: { name: "lemon tree", emoji: "🍋", fruit: "#ffe14d" },
    plum: { name: "plum tree", emoji: "🫐", fruit: "#7b4bc4" }, peach: { name: "peach tree", emoji: "🍑", fruit: "#ffb27a" },
  };
  const ANIMALS = {
    common: { "🐿️": "squirrel", "🦔": "hedgehog", "🐇": "bunny", "🦆": "duck", "🐸": "frog", "🐢": "turtle", "🦋": "butterfly", "🐌": "snail", "🐞": "ladybug" },
    rare: { "🦊": "fox", "🦉": "owl", "🦌": "deer", "🦝": "raccoon", "🐻": "bear", "🦡": "badger", "🦫": "beaver" },
    legendary: { "🦄": "unicorn", "🐉": "dragon", "🦚": "peacock" },
  };
  const tierOf = type => Object.keys(ANIMALS).find(t => type in ANIMALS[t]) || "common";
  const nameOf = r => r.kind === "tree" ? (FRUIT[r.type] || FRUIT.apple).name : (ANIMALS[tierOf(r.type)][r.type] || "friend");
  const countOf = (list, kind) => list.filter(r => r.kind === kind).length;
  const xpOf = list => list.reduce((a, r) => a + (r.kind === "xp" ? +r.type || 0 : 0), 0);
  const xpProgress = list => xpOf(list) % XP_PER_TREE;

  // small deterministic PRNG so each tree / cloud keeps its spot and look
  function rng(seed) {
    let s = (seed * 2654435761) >>> 0 || 1;
    return () => ((s = (s ^ (s << 13)) >>> 0, s = (s ^ (s >>> 17)) >>> 0, s = (s ^ (s << 5)) >>> 0) % 100000) / 100000;
  }

  /** Replay the history. Returns trees, clouds, fire state and the most recent event. */
  function compute(days, todayKey, log = []) {
    const studied = Object.keys(days).filter(k => days[k] > 0).sort();
    const today = toIdx(todayKey);
    const gusts = new Map();
    for (const r of log) if (r.kind === "gust" && r.date) { const d = toIdx(r.date); gusts.set(d, (gusts.get(d) || 0) + 1); }
    const trees = [];
    let fire = false, lastEvent = null, nextId = 0, clouds = 0;
    if (!studied.length) return { trees, fire, lastEvent, today, clouds, empty: true };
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
        clouds = Math.min(STORM + MISS_CLOUDS, clouds + MISS_CLOUDS);
        const alive = trees.filter(t => t.state === "alive");
        if (alive.length && (fire || clouds >= STORM)) {
          if (!fire) { fire = true; lastEvent = { type: "lightning", day: d }; clouds = AFTER_STRIKE; }
          // fire spreads from a random origin to the nearest half of the remaining trees
          const r = rng(d);
          const origin = alive[Math.floor(r() * alive.length)];
          const ox = pos(origin).x;
          alive.sort((a, b) => Math.abs(pos(a).x - ox) - Math.abs(pos(b).x - ox));
          for (const t of alive.slice(0, Math.ceil(alive.length / 2))) { t.state = "burning"; t.burnDay = d; }
        }
      }
      clouds = Math.max(0, clouds - (gusts.get(d) || 0));
    }
    return { trees, fire, lastEvent, today, clouds, empty: false };
  }

  /* ---- earning rewards while studying */
  function pick(pool, kind, have) {
    const got = new Set(have.filter(r => r.kind === kind).map(r => r.type));
    const fresh = pool.filter(t => !got.has(t)); // collect new kinds before repeats
    const from = fresh.length ? fresh : pool;
    return from[Math.floor(Math.random() * from.length)];
  }

  /** Everything an answer streak of exactly `n` earns, given what's already owned. */
  function rewardsFor(n, have) {
    const xp = xpFor(n);
    if (!xp) return [];
    const out = [], all = have.slice();
    const add = r => { out.push(r); all.push({ ...r, streak: n }); };
    const tree = () => {
      add({ kind: "tree", type: pick(Object.keys(FRUIT), "tree", all), tier: "tree" });
      if (countOf(all, "tree") % 3 === 0) add({ kind: "animal", type: pick(Object.keys(ANIMALS.common), "animal", all), tier: "common" });
    };
    const before = Math.floor(xpOf(all) / XP_PER_TREE);
    add({ kind: "xp", type: String(xp), tier: "xp" });
    if (n % GUST_RUN === 0) add({ kind: "gust", type: String(GUST_RUN), tier: "gust" });
    for (let i = Math.floor(xpOf(all) / XP_PER_TREE) - before; i > 0; i--) tree();
    if (n === RARE_RUN) add({ kind: "animal", type: pick(Object.keys(ANIMALS.rare), "animal", all), tier: "rare" });
    if (n % LEGEND_RUN === 0) add({ kind: "animal", type: pick(Object.keys(ANIMALS.legendary), "animal", all), tier: "legendary" });
    return out;
  }

  let owned = null, weather = null; // rewards log + current cloud count, loaded from stats
  let queue = Promise.resolve();
  function useStats(s) {
    owned = (s.rewards || []).slice();
    weather = s.todayDate ? compute(s.days || {}, s.todayDate, owned) : null;
  }

  /** Call after a correct answer in a graded mode, with the current answer streak. */
  function earn(n) {
    if (!xpFor(n)) return;
    queue = queue.then(() => earnNow(n)).catch(() => {});
  }
  async function earnNow(n) {
    if (!owned) { try { useStats(await App.api("GET", "api/stats")); } catch (e) { owned = []; } }
    const got = rewardsFor(n, owned);
    for (const r of got) {
      try { await App.api("POST", "api/rewards", { kind: r.kind, type: r.type, streak: n }); owned.push({ ...r, streak: n }); }
      catch (e) { return; }
    }
    const xp = xpFor(n), xpLine = `${xpProgress(owned)} / ${XP_PER_TREE} ☀️ toward your next fruit tree`;
    const hadClouds = n % GUST_RUN === 0 && weather && weather.clouds > 0;
    if (hadClouds) weather.clouds--;
    const cloudNote = hadClouds ? (weather.clouds ? `💨 Blew away a storm cloud (${weather.clouds} left)` : "💨 Blew away the last storm cloud! ☀️") : "";
    const best = got.find(r => r.tier === "legendary") || got.find(r => r.tier === "rare") || got.find(r => r.kind === "tree") || got.find(r => r.kind === "animal");
    let emoji, title, sub, tier;
    if (best) {
      const label = nameOf(best);
      emoji = best.kind === "tree" ? "🌳" : best.type; tier = best.tier;
      title = best.kind === "tree" ? `You grew ${/^[aeiou]/.test(label) ? "an" : "a"} ${label}!`
        : best.tier === "legendary" ? `A legendary ${label} appeared!` : best.tier === "rare" ? `A rare ${label} joined your forest!` : `A ${label} moved into your forest!`;
      const pet = best.kind === "tree" && got.find(r => r.tier === "common");
      sub = pet ? `…and a ${nameOf(pet)} ${pet.type} moved in with it!` : `${n} in a row · +${xp} sunshine · see it on the home page`;
    } else {
      emoji = "☀️"; tier = n % GUST_RUN ? "xp" : "chip"; title = `+${xp} sunshine · ${n} in a row!`; sub = xpLine;
    }
    if (cloudNote) sub += ` · ${cloudNote}`;
    setTimeout(() => FX.reward(emoji, title, sub, tier), 900);
  }

  /* ---- drawing */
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

  function bonusPos(r, i) {
    const g = rng(9000 + i * 13 + (r.kind === "tree" ? 0 : 500));
    return r.kind === "tree" ? { x: 30 + g() * 740, y: 155 + g() * 90 } : { x: 25 + g() * 750, y: 205 + g() * 48, flip: g() < 0.5, bob: (g() * 2).toFixed(2) };
  }
  const earnedNote = r => `earned with a ${r.streak}-answer streak${r.date ? ` on ${r.date}` : ""}`;

  function fruitTreeSvg(r, i, fresh) {
    const p = bonusPos(r, i), f = FRUIT[r.type] || FRUIT.apple, g = rng(31 + i);
    const s = (0.55 + ((p.y - 155) / 90) * 0.45) * 1.15;
    let fruit = "";
    for (let k = 0; k < 7; k++) fruit += `<circle cx="${(g() * 34 - 17).toFixed(1)}" cy="${(-30 - g() * 30).toFixed(1)}" r="3.6" fill="${f.fruit}" stroke="#0002" stroke-width=".8"/>`;
    const crown = r.type === "cherry" ? ["#f7b6d2", "#fbd0e2"] : ["hsl(115,48%,34%)", "hsl(112,50%,42%)"];
    return `<g class="tree bonus ${fresh ? "sprout" : ""}" transform="translate(${p.x.toFixed(1)} ${p.y.toFixed(1)}) scale(${s.toFixed(3)})">
      <title>${f.name}: ${earnedNote(r)}</title>
      <rect x="-3.5" y="-24" width="7" height="24" fill="#7a4a25"/>
      <circle cx="0" cy="-42" r="22" fill="${crown[0]}"/><circle cx="-11" cy="-48" r="13" fill="${crown[1]}"/><circle cx="11" cy="-46" r="12" fill="${crown[1]}"/>${fruit}</g>`;
  }

  function critterSvg(r, i, fresh) {
    const p = bonusPos(r, i), tier = tierOf(r.type);
    const size = tier === "legendary" ? 30 : tier === "rare" ? 25 : r.type === "🐞" || r.type === "🐌" ? 15 : 20;
    const depth = 0.75 + ((p.y - 205) / 48) * 0.35;
    return `<g class="critter ${fresh ? "pop" : ""} ${tier}" transform="translate(${p.x.toFixed(1)} ${p.y.toFixed(1)})">
      <title>${nameOf(r)}: ${earnedNote(r)}</title>
      <text font-size="${(size * depth).toFixed(1)}" text-anchor="middle" style="animation-delay:-${p.bob}s" ${p.flip ? `transform="scale(-1 1)"` : ""}>${r.type}</text></g>`;
  }

  // storm clouds fill the sky from the edges in; darker as the storm builds
  function cloudSvg(i, n, cls = "") {
    const g = rng(700 + i * 31);
    const x = 40 + ((i * 0.618 + 0.13) % 1) * 720, y = 22 + g() * 55, s = 0.8 + g() * 0.6;
    const shade = Math.round(205 - Math.min(n, STORM) * 11 - g() * 12);
    const c = `rgb(${shade},${shade + 4},${shade + 14})`;
    return `<g class="cloud ${cls}" transform="translate(${x.toFixed(1)} ${y.toFixed(1)}) scale(${s.toFixed(2)})">
      <ellipse cx="0" cy="0" rx="38" ry="15" fill="${c}"/><circle cx="-14" cy="-8" r="15" fill="${c}"/><circle cx="10" cy="-12" r="19" fill="${c}"/></g>`;
  }

  function scene(state, opts = {}) {
    const { trees, today } = state;
    const rewards = opts.rewards || [], freshFrom = opts.freshFrom ?? rewards.length;
    const fruitTrees = rewards.map((r, i) => ({ r, i })).filter(x => x.r.kind === "tree").slice(-40);
    const critters = rewards.map((r, i) => ({ r, i })).filter(x => x.r.kind === "animal").slice(-40);
    const layered = trees.slice(-MAX_SHOWN).map(t => ({ y: pos(t).y, svg: () => treeSvg(t, today, opts.newId === t.id ? "sprout" : "") }))
      .concat(fruitTrees.map(({ r, i }) => ({ y: bonusPos(r, i).y, svg: () => fruitTreeSvg(r, i, i >= freshFrom) })))
      .sort((a, b) => a.y - b.y);
    // animals hide while the forest burns and come back after the rain
    const critterLayer = state.fire ? "" : critters.map(({ r, i }) => ({ y: bonusPos(r, i).y, svg: critterSvg(r, i, i >= freshFrom) }))
      .sort((a, b) => a.y - b.y).map(x => x.svg).join("");
    const alive = trees.filter(t => t.state === "alive").length;
    const n = state.clouds || 0, gloom = Math.min(n, STORM) / STORM;
    const mix = (a, b, t) => a.map((v, k) => Math.round(v + (b[k] - v) * t));
    const rgb = a => `rgb(${a.join(",")})`;
    const sky = state.fire ? ["#4a3a4a", "#b0603a"] : [rgb(mix([143, 211, 255], [74, 86, 110], gloom)), rgb(mix([217, 241, 255], [150, 160, 176], gloom))];
    // clouds that just blew away drift off; new ones roll in
    const before = opts.cloudsBefore ?? n;
    let cloudLayer = "";
    for (let i = 0; i < Math.max(n, before); i++) cloudLayer += cloudSvg(i, n, i >= n ? "blow-away" : i >= before ? "roll-in" : "");
    const bird = (x, y, s) => `<path d="M${x - 8 * s} ${y} Q${x - 4 * s} ${y - 5 * s} ${x} ${y} Q${x + 4 * s} ${y - 5 * s} ${x + 8 * s} ${y}" stroke="#34404f" stroke-width="2" fill="none" stroke-linecap="round"/>`;
    const birds = alive >= 5 && !state.fire && n < 6 ? `<g class="birds">${bird(0, 40, 1.2)}${bird(34, 56, 0.9)}${alive >= 20 ? bird(-30, 62, 0.8) : ""}</g>` : "";
    let animals = "";
    if (alive >= 14 && !state.fire) animals += `<text x="640" y="238" font-size="30">🦌</text>`;
    if (alive >= 30 && !state.fire) animals += `<text x="120" y="244" font-size="22">🐇</text>`;
    const ground = state.fire ? ["#5d6b3a", "#4e5a30"] : [rgb(mix([134, 192, 108], [96, 130, 84], gloom * 0.7)), rgb(mix([106, 171, 82], [78, 118, 66], gloom * 0.7))];
    return `<svg class="forest-svg ${state.fire ? "on-fire" : ""} ${n >= STORM - 2 && !state.fire ? "stormy" : ""}" viewBox="0 0 800 260" preserveAspectRatio="xMidYMax slice" role="img" aria-label="Streak forest">
      <defs><linearGradient id="fsky" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${sky[0]}"/><stop offset="1" stop-color="${sky[1]}"/></linearGradient></defs>
      <rect width="800" height="260" fill="url(#fsky)"/>
      ${state.fire ? `<g class="smoke"><circle cx="300" cy="60" r="40"/><circle cx="360" cy="40" r="50"/><circle cx="520" cy="55" r="45"/></g>`
        : n < 6 ? `<circle cx="700" cy="50" r="26" fill="#ffd84d" class="sun" opacity="${(1 - n / 7).toFixed(2)}"/>` : ""}
      ${birds}
      <path d="M0 150 Q 150 110 300 140 T 600 130 T 800 140 V260 H0 Z" fill="${ground[0]}"/>
      <path d="M0 175 Q 200 150 420 170 T 800 165 V260 H0 Z" fill="${ground[1]}"/>
      <g class="trees">${layered.map(x => x.svg()).join("")}</g>
      ${animals}
      <g class="critters">${critterLayer}</g>
      <g class="clouds">${state.fire ? "" : cloudLayer}</g>
      <g class="fx-layer"></g>
    </svg>`;
  }

  function cloudMeter(n) {
    let dots = "";
    for (let i = 0; i < STORM; i++) dots += `<span class="${i < n ? "on" : ""}"></span>`;
    return `<span class="cloud-meter" title="Storm clouds: each missed day adds ${MISS_CLOUDS}. Every ${GUST_RUN} right in a row in Learn blows one away. At ${STORM}, lightning strikes!">⛈️ <span class="dots">${dots}</span> ${n}/${STORM}</span>`;
  }

  function caption(state, s) {
    const alive = state.trees.filter(t => t.state === "alive").length;
    const burning = state.trees.filter(t => t.state === "burning").length;
    const stumps = state.trees.filter(t => t.state === "stump").length;
    const studiedToday = s.today > 0;
    const n = state.clouds || 0;
    let msg;
    if (state.empty) msg = "Study today to plant your first tree 🌱";
    else if (state.fire) msg = `<b style="color:var(--bad)">🔥 Lightning hit your forest!</b> Study now to bring the rain before it spreads.`;
    else if (studiedToday && state.lastEvent?.type === "rain" && state.lastEvent.day === state.today)
      msg = "🌧️ The rain put the fire out! Your stumps will regrow as you keep studying.";
    else if (n >= STORM - MISS_CLOUDS) msg = `<b style="color:var(--bad)">⛈️ A storm is brewing!</b> Missing another day will bring lightning. Get ${GUST_RUN} right in a row in Learn to blow clouds away.`;
    else if (studiedToday) msg = n ? `🌱 You planted today's tree. Keep getting ${GUST_RUN} in a row in Learn to clear the clouds.`
      : ["☀️ Clear skies! You're on fire, so your forest doesn't have to be.", "☀️ Not a cloud in sight. Hot streak, cool forest 🌲", "☀️ Clear skies. The only thing burning is your brain 🧠🔥"][state.today % 3];
    else msg = `Study today to plant a new tree. Each missed day rolls in ${MISS_CLOUDS} storm clouds, and at ${STORM} lightning strikes! ⚡`;
    const rw = s.rewards || [];
    const fruit = countOf(rw, "tree"), pets = countOf(rw, "animal");
    if (state.fire && pets) msg += ` Your ${pets === 1 ? "animal fled" : `${pets} animals fled`} the smoke, but they'll come back once it's out.`;
    const bits = [`🌲 ${alive} tree${alive === 1 ? "" : "s"}`];
    if (fruit) bits.push(`🍎 ${fruit} fruit tree${fruit === 1 ? "" : "s"}`);
    if (pets) bits.push(`🦊 ${pets} animal${pets === 1 ? "" : "s"}`);
    if (burning) bits.push(`🔥 ${burning} burning`);
    if (stumps) bits.push(`🪵 ${stumps} stump${stumps === 1 ? "" : "s"}`);
    const xpNow = xpProgress(rw);
    const goals = `<span class="xp-goal" title="Soak up sunshine with answer streaks in Learn and Match: 3 in a row +10, 5 in a row +20, 10 in a row +50, and every 10 after that pays more (20 → +75, 30 → +115, up to +${XP_MAX}). Every ${XP_PER_TREE} sunshine grows a fruit tree, and every 3rd fruit tree brings an animal. ${RARE_RUN} in a row: rare animal. ${LEGEND_RUN} in a row: legendary animal.">☀️ <span class="xp-bar"><span style="width:${(xpNow / XP_PER_TREE * 100).toFixed(1)}%"></span></span> ${xpNow}/${XP_PER_TREE} sunshine toward a fruit tree ⓘ</span>`;
    return `<div class="forest-cap"><span>${msg}</span><span class="muted">${bits.join(" · ")}</span></div>
      <div class="forest-cap forest-goals muted">${state.empty ? "" : cloudMeter(state.fire ? 0 : n)}${goals}</div>`;
  }

  /* ---- one-time animations */
  const seenKey = "al-forest-seen";
  const getSeen = () => { try { return JSON.parse(localStorage.getItem(seenKey)) || {}; } catch (e) { return {}; } };
  const setSeen = v => { try { localStorage.setItem(seenKey, JSON.stringify({ ...getSeen(), ...v })); } catch (e) {} };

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
    useStats(s);
    const state = weather || compute(s.days || {}, s.todayDate, owned);
    const seen = getSeen();
    const ev = state.lastEvent;
    const isNew = ev && (seen.day !== ev.day || seen.type !== ev.type);
    const planted = ev && ev.day === state.today && (ev.type === "plant" || ev.type === "rain");
    const newest = planted ? state.trees.filter(t => t.state === "alive").sort((a, b) => b.planted - a.planted)[0] : null;
    const rewards = owned.filter(r => r.kind === "tree" || r.kind === "animal");
    const seenN = Math.min(seen.rewards ?? rewards.length, rewards.length);
    const cloudsBefore = isNew && ev.type === "lightning" ? state.clouds : Math.min(seen.clouds ?? state.clouds, STORM + MISS_CLOUDS);
    setSeen({ rewards: rewards.length, clouds: state.clouds });
    el.innerHTML = `<div class="forest">${scene(state, { newId: isNew && newest ? newest.id : null, rewards, freshFrom: seenN, cloudsBefore })}</div>${caption(state, s)}`;
    const svg = el.querySelector("svg");
    if (isNew) {
      setSeen({ day: ev.day, type: ev.type });
      if (ev.type === "lightning") setTimeout(() => lightning(svg, state), 400);
      if (ev.type === "rain") setTimeout(() => rain(svg, state), 400);
    }
  }

  /** True while the forest is burning (used to celebrate the rain when studying resumes). */
  const isBurning = s => s && s.todayDate ? compute(s.days || {}, s.todayDate, s.rewards || []).fire : false;

  return { compute, render, isBurning, earn, rewardsFor, xpFor, RULES: { STORM, MISS_CLOUDS, GUST_RUN, XP_PER_TREE, XP_MAX, RARE_RUN, LEGEND_RUN } };
})();
