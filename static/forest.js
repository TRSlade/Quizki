/* Streak landscapes (it starts as the Streak Forest).
   - A tree (or cactus, or palm) is planted for every study day.
   - Every landscape holds FILL plants: one per study day, plus every fruit tree earned there with answer
     streaks, so studying daily and studying hard both get you there. Once it's full and nothing in it is
     burnt, it's completed: it stays
     forever with everything that lives there (look back at it with the tabs), and the streak moves on to a
     new landscape picked at random: savannah, desert, beach, galaxy... (then any of them again, in a new order).
   - The galaxy is the odd one out: its "plants" are stars lit in the sky, storm clouds are space dust,
     lightning is a supernova, the fire is a burnout (stars glow red, then go dark), and the rain is stardust.
   - Storm clouds: every fully missed day rolls in MISS_CLOUDS clouds. Every 10 right in a row in Learn
     blows one away. When STORM clouds have gathered, lightning strikes and the landscape catches fire; the
     fire spreads every day you stay away. Study again and rain puts it out, leaving stumps that regrow first.
   - Hard-won rewards from answer streaks: fruit trees and animals that belong to the landscape they were
     earned in, so every biome gets its own.
   - Arrange mode: drag anything to a new spot. Moves are saved with the collection (stats.layout) as
     {"<landscape>:<item>": [x, y]}; anything never moved keeps its generated spot. Fire still spreads by the
     generated spots, so moving a tree later never rewrites which ones burnt in the past.
   Everything is replayed from the study-day history + streak log, so it's always consistent. */
const Forest = (() => {
  const DAY = 86400000;
  const toIdx = s => Math.round(Date.UTC(+s.slice(0, 4), +s.slice(5, 7) - 1, +s.slice(8, 10)) / DAY);
  const fmtDay = d => new Date(d * DAY).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
  const cap = s => s[0].toUpperCase() + s.slice(1);
  const FILL = 50;          // plants (study-day plants + fruit trees) that complete a landscape
  const BONUS_SHOWN = 60;   // most fruit trees / animals drawn per landscape

  /* ---- weather rules */
  const STORM = 10;        // clouds that trigger a lightning strike
  const MISS_CLOUDS = 4;   // clouds added by each fully missed day
  const AFTER_STRIKE = 4;  // clouds left once the storm has spent itself
  const GUST_RUN = 10;     // every 10 right in a row blows one cloud away

  /* ---- reward rules:
   *   ☀️ sunshine (stored as "xp"): 3 in a row +10, 5 in a row +20, then every 10 in a row pays more and more
   *         (10 → 50, 20 → 75, 30 → 115 … growing ×1.5 each time, topping out at XP_MAX)
   *   🌳 fruit tree: every XP_PER_TREE sunshine (50 straight is always enough for one)
   *   🐿️ common animal: comes with every 3rd fruit tree
   *   🦊 rare animal: 100 in a row      🦄 legendary animal: 200 in a row
   *   Fruit trees and animals come from the pools of the landscape you're growing right now. */
  const XP_PER_TREE = 500, XP_MAX = 400, RARE_RUN = 100, LEGEND_RUN = 200;
  function xpFor(n) {
    if (n === 3) return 10;
    if (n === 5) return 20;
    if (n <= 0 || n % GUST_RUN) return 0;
    return Math.min(XP_MAX, Math.round(50 * Math.pow(1.5, n / GUST_RUN - 1) / 5) * 5);
  }

  /* ---- the landscapes. Every fruit-tree key and animal emoji is unique across all of them, so a reward
     always knows which landscape it came from. */
  const BIOMES = {
    forest: {
      name: "forest", icon: "🌲", one: "tree", many: "trees", prize: ["fruit tree", "🍎", "fruit trees"], hue: 120, sat: 45,
      kinds: { pine: 5, round: 4, birch: 1 },
      sky: [[143, 211, 255], [217, 241, 255]], ground: [[134, 192, 108], [106, 171, 82]],
      ambient: [["🦌", 640, 238, 30, 14], ["🐇", 120, 244, 22, 30]],
      fruit: {
        apple: { name: "apple tree", emoji: "🍎", fruit: "#e8433a" }, orange: { name: "orange tree", emoji: "🍊", fruit: "#ff9a1f" },
        cherry: { name: "cherry blossom", emoji: "🌸", fruit: "#ff9ec7", crown: ["#f7b6d2", "#fbd0e2"] }, lemon: { name: "lemon tree", emoji: "🍋", fruit: "#ffe14d" },
        plum: { name: "plum tree", emoji: "🫐", fruit: "#7b4bc4" }, peach: { name: "peach tree", emoji: "🍑", fruit: "#ffb27a" },
      },
      animals: {
        common: { "🐿️": "squirrel", "🦔": "hedgehog", "🐇": "bunny", "🦆": "duck", "🐸": "frog", "🐢": "turtle", "🦋": "butterfly", "🐌": "snail", "🐞": "ladybug" },
        rare: { "🦊": "fox", "🦉": "owl", "🦌": "deer", "🦝": "raccoon", "🐻": "bear", "🦡": "badger", "🦫": "beaver" },
        legendary: { "🦄": "unicorn", "🐉": "dragon", "🦚": "peacock" },
      },
    },
    savannah: {
      name: "savannah", icon: "🌾", one: "tree", many: "trees", prize: ["fruit tree", "🥭", "fruit trees"], hue: 85, sat: 40,
      kinds: { acacia: 5, baobab: 2, bush: 3 },
      sky: [[120, 190, 240], [255, 226, 170]], ground: [[214, 184, 100], [196, 162, 78]],
      ambient: [["🦒", 650, 232, 34, 14], ["🦓", 130, 244, 24, 30]],
      fruit: {
        mango: { name: "mango tree", emoji: "🥭", fruit: "#ffb020" },
        marula: { name: "marula tree", emoji: "🍈", fruit: "#f2d64b", shape: "acacia" },
        jacaranda: { name: "jacaranda", emoji: "💜", fruit: "#d9b8ff", shape: "acacia", crown: ["#9b6fe0", "#b48cff"] },
        baobabfruit: { name: "fruiting baobab", emoji: "🥥", fruit: "#d8c8a8", shape: "baobab" },
      },
      animals: {
        common: { "🦓": "zebra", "🦒": "giraffe", "🐗": "warthog", "🦩": "flamingo", "🐃": "buffalo", "🦜": "parrot", "🐒": "monkey" },
        rare: { "🦁": "lion", "🐘": "elephant", "🦏": "rhino", "🦛": "hippo", "🐆": "leopard" },
        legendary: { "🦖": "T. rex", "🦕": "brontosaurus", "🦣": "mammoth" },
      },
    },
    desert: {
      name: "desert", icon: "🌵", one: "cactus", many: "cacti", prize: ["blooming cactus", "🌺", "blooming cacti"], hue: 105, sat: 32,
      kinds: { saguaro: 5, barrel: 2, pear: 2, joshua: 2 },
      sky: [[100, 170, 235], [255, 232, 190]], ground: [[238, 204, 140], [226, 186, 118]], sun: 32,
      ambient: [["🐫", 640, 238, 30, 14], ["🦎", 130, 248, 18, 30]],
      fruit: {
        datepalm: { name: "date palm", emoji: "🌴", fruit: "#8a4a1e", shape: "palm" },
        pricklypear: { name: "prickly pear", emoji: "🌵", fruit: "#d2336b", shape: "pear" },
        cactusflower: { name: "blooming saguaro", emoji: "🌺", fruit: "#ff6fa8", shape: "saguaro" },
      },
      animals: {
        common: { "🐫": "camel", "🦎": "lizard", "🦂": "scorpion", "🐍": "snake", "🪲": "beetle", "🐜": "ant" },
        rare: { "🦅": "eagle", "🐺": "coyote", "🦬": "bison", "🐏": "bighorn sheep" },
        legendary: { "🧞": "genie", "🐲": "sand dragon", "🐦‍🔥": "phoenix" },
      },
    },
    beach: {
      name: "beach", icon: "🏖️", one: "palm", many: "palms", prize: ["tropical tree", "🥥", "tropical trees"], hue: 125, sat: 48,
      kinds: { palm: 5, palmL: 4, grass: 2 },
      sky: [[110, 200, 255], [214, 244, 255]], ground: [[240, 220, 168], [232, 206, 148]],
      sea: [[54, 150, 205], [110, 200, 230]], water: [122, 142],
      ambient: [["🦀", 640, 246, 22, 14], ["🐚", 140, 250, 16, 30]],
      fruit: {
        coconut: { name: "coconut palm", emoji: "🥥", fruit: "#6b4a2e", shape: "palm" },
        banana: { name: "banana palm", emoji: "🍌", fruit: "#ffe14d", shape: "palm" },
        hibiscus: { name: "hibiscus", emoji: "🌺", fruit: "#ff3d6e" },
        frangipani: { name: "frangipani", emoji: "🌼", fruit: "#fff2b0" },
      },
      animals: {
        common: { "🦀": "crab", "🐚": "seashell", "🦭": "seal", "🐠": "fish", "🦞": "lobster", "🐡": "pufferfish", "🪼": "jellyfish", "🦐": "shrimp" },
        rare: { "🐬": "dolphin", "🐋": "whale", "🦈": "shark", "🐙": "octopus", "🦦": "otter", "🐧": "penguin" },
        legendary: { "🧜‍♀️": "mermaid", "🦑": "kraken", "🐳": "great white whale" },
      },
      swimmers: ["🐠", "🐡", "🪼", "🐬", "🐋", "🦈", "🐙", "🦑", "🐳", "🧜‍♀️"],
    },
    galaxy: {
      name: "galaxy", icon: "🌌", one: "star", many: "stars", prize: ["planet", "🪐", "planets"], plant: "light", planted: "lit", hue: 200, sat: 90,
      space: true, // stars float in the sky; weather becomes space dust / supernova / burnout / stardust
      kinds: { star: 6, giant: 2, twin: 2 },
      sky: [[8, 6, 34], [52, 26, 92]], ground: [[86, 70, 128], [64, 50, 102]],
      water: [26, 110], // open space, where ships and comets drift
      ambient: [["👽", 640, 244, 24, 14], ["🛰️", 140, 62, 18, 30]],
      fruit: {
        ringed: { name: "ringed planet", emoji: "🪐", fruit: "#fff1c4", shape: "planet", crown: ["#d99a4e", "#f6d08a"] },
        blueplanet: { name: "blue planet", emoji: "🌍", fruit: "#4cbf6a", shape: "moon", crown: ["#2f6fd0", "#5b9cf0"] },
        redplanet: { name: "red planet", emoji: "🔴", fruit: "#8a2c1c", shape: "moon", crown: ["#c4502e", "#e07a4e"] },
        moon: { name: "cratered moon", emoji: "🌙", fruit: "#8f8c9e", shape: "moon", crown: ["#cfcdd8", "#e9e8ef"] },
        goldsun: { name: "golden sun", emoji: "🌟", fruit: "#ff9a1f", shape: "giant", crown: ["#ffb020", "#ffe066"] },
      },
      animals: {
        common: { "👽": "alien", "🛸": "UFO", "🛰️": "satellite", "🚀": "rocket", "👾": "space critter", "🌑": "moon rock", "🌠": "shooting star" },
        rare: { "🧑‍🚀": "astronaut", "🤖": "robot", "☄️": "comet", "🌕": "full moon" },
        legendary: { "🌞": "living star", "🌌": "pocket galaxy", "🦸": "galactic hero" },
      },
      swimmers: ["🛸", "🛰️", "🚀", "🌠", "☄️", "🌕", "🌞", "🌌", "🦸"],
    },
  };
  const FIRST = "forest", OTHERS = ["savannah", "desert", "beach", "galaxy"];

  // lookups: which landscape / tier every reward type belongs to
  const FRUIT_INFO = {}, ANIMAL_INFO = {};
  for (const [b, B] of Object.entries(BIOMES)) {
    for (const [k, f] of Object.entries(B.fruit)) FRUIT_INFO[k] = { ...f, biome: b };
    for (const [tier, pool] of Object.entries(B.animals)) for (const [e, name] of Object.entries(pool)) ANIMAL_INFO[e] = { name, tier, biome: b };
  }
  const tierOf = type => ANIMAL_INFO[type]?.tier || "common";
  const nameOf = r => r.kind === "tree" ? (FRUIT_INFO[r.type] || FRUIT_INFO.apple).name : (ANIMAL_INFO[r.type]?.name || "friend");
  const biomeOfReward = r => (r.kind === "tree" ? FRUIT_INFO[r.type] : ANIMAL_INFO[r.type])?.biome;
  const countOf = (list, kind) => list.filter(r => r.kind === kind).length;
  const xpOf = list => list.reduce((a, r) => a + (r.kind === "xp" ? +r.type || 0 : 0), 0);
  const xpProgress = list => xpOf(list) % XP_PER_TREE;

  // small deterministic PRNG so each tree / cloud keeps its spot and look
  function rng(seed) {
    let s = (seed * 2654435761) >>> 0 || 1;
    return () => ((s = (s ^ (s << 13)) >>> 0, s = (s ^ (s >>> 17)) >>> 0, s = (s ^ (s << 5)) >>> 0) % 100000) / 100000;
  }
  function shuffle(list, r) {
    const a = list.slice();
    for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
    return a;
  }

  /** The biome of the k-th landscape: the forest first, then the new ones in a random order, then every
   *  landscape again in fresh random orders (never the same one twice in a row). Fixed per collection. */
  function biomeAt(k, seed) {
    if (k === 0) return FIRST;
    let prev = FIRST, i = k - 1;
    for (let b = 0; ; b++) {
      const bag = shuffle(b === 0 ? OTHERS : [FIRST, ...OTHERS], rng(seed * 7 + b * 101 + 3));
      if (bag[0] === prev) [bag[0], bag[1]] = [bag[1], bag[0]];
      if (i < bag.length) return bag[i];
      i -= bag.length; prev = bag[bag.length - 1];
    }
  }

  /** Replay the history. Returns every landscape (the last one is being grown), clouds, fire state and the
   *  most recent event. `trees` is the current landscape's trees. */
  function compute(days, todayKey, log = []) {
    const studied = Object.keys(days).filter(k => days[k] > 0).sort();
    const today = toIdx(todayKey);
    const gusts = new Map();
    // fruit trees earned each day (by biome) also fill the landscape they grow in
    const fruitOn = new Map();
    for (const r of log) {
      if (!r.date) continue;
      const d = toIdx(r.date);
      if (r.kind === "gust") gusts.set(d, (gusts.get(d) || 0) + 1);
      if (r.kind === "tree") { if (!fruitOn.has(d)) fruitOn.set(d, []); fruitOn.get(d).push(FRUIT_INFO[r.type]?.biome); }
    }
    // count day d's fruit trees that belong to `l` (same rule as landOf: a fruit tree lives in its own biome)
    const addFruit = (l, d) => { for (const b of fruitOn.get(d) || []) if (!b || b === l.biome) l.fruit++; };
    let fire = false, lastEvent = null, nextId = 0, clouds = 0;
    if (!studied.length) {
      const land = { k: 0, biome: FIRST, start: today, trees: [], fruit: 0 };
      return { trees: land.trees, lands: [land], land, biome: FIRST, fire, lastEvent, today, clouds, empty: true };
    }
    const seed = toIdx(studied[0]);
    const lands = [{ k: 0, biome: FIRST, start: seed, trees: [], fruit: 0 }];
    let land = lands[0];
    const studiedSet = new Set(studied.map(toIdx));
    for (let d = seed; d <= today; d++) {
      const trees = land.trees;
      addFruit(land, d);
      if (studiedSet.has(d)) {
        if (fire) {
          fire = false;
          for (const t of trees) if (t.state === "burning") { t.state = "stump"; t.outDay = d; }
          lastEvent = { type: "rain", day: d };
        }
        const stump = trees.find(t => t.state === "stump");
        if (stump) { stump.state = "alive"; stump.planted = d; stump.regrown = true; }
        else trees.push({ id: nextId++, n: trees.length, land: land.k, biome: land.biome, planted: d, state: "alive" });
        if (!lastEvent || lastEvent.day !== d) lastEvent = { type: "plant", day: d };
        // a full, healthy landscape is complete: the streak moves on to a new one
        if (trees.length + land.fruit >= FILL && trees.every(t => t.state === "alive")) {
          land.end = d; land.done = true;
          const from = land.biome;
          land = { k: lands.length, biome: biomeAt(lands.length, seed), start: d, trees: [], fruit: 0 };
          lands.push(land);
          addFruit(land, d); // fruit trees earned later that day already grew in the new landscape
          lastEvent = { type: "complete", day: d, from, to: land.biome };
        }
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
    return { trees: land.trees, lands, land, biome: land.biome, fire, lastEvent, today, clouds, empty: false };
  }

  /** Which landscape a fruit tree / animal lives in: the one being grown on the day it was earned. If its kind
   *  belongs to another biome (earned on the very day a landscape was completed), the latest one of its own. */
  function landOf(r, lands) {
    const d = r.date ? toIdx(r.date) : Infinity;
    let i = lands.length - 1;
    while (i > 0 && lands[i].start > d) i--;
    const b = biomeOfReward(r);
    if (b && lands[i].biome !== b) for (let j = i; j >= 0; j--) if (lands[j].biome === b) return j;
    return i;
  }

  /* ---- earning rewards while studying */
  function pick(pool, kind, have) {
    const got = new Set(have.filter(r => r.kind === kind).map(r => r.type));
    const fresh = pool.filter(t => !got.has(t)); // collect new kinds before repeats
    const from = fresh.length ? fresh : pool;
    return from[Math.floor(Math.random() * from.length)];
  }

  /** Everything an answer streak of exactly `n` earns in `biome`, given what's already owned. */
  function rewardsFor(n, have, biome = FIRST) {
    const xp = xpFor(n);
    if (!xp) return [];
    const B = BIOMES[biome] || BIOMES[FIRST];
    const out = [], all = have.slice();
    const add = r => { out.push(r); all.push({ ...r, streak: n }); };
    const tree = () => {
      add({ kind: "tree", type: pick(Object.keys(B.fruit), "tree", all), tier: "tree" });
      if (countOf(all, "tree") % 3 === 0) add({ kind: "animal", type: pick(Object.keys(B.animals.common), "animal", all), tier: "common" });
    };
    const before = Math.floor(xpOf(all) / XP_PER_TREE);
    add({ kind: "xp", type: String(xp), tier: "xp" });
    if (n % GUST_RUN === 0) add({ kind: "gust", type: String(GUST_RUN), tier: "gust" });
    for (let i = Math.floor(xpOf(all) / XP_PER_TREE) - before; i > 0; i--) tree();
    if (n === RARE_RUN) add({ kind: "animal", type: pick(Object.keys(B.animals.rare), "animal", all), tier: "rare" });
    if (n % LEGEND_RUN === 0) add({ kind: "animal", type: pick(Object.keys(B.animals.legendary), "animal", all), tier: "legendary" });
    return out;
  }

  let owned = null, weather = null, lastStats = null; // rewards log + current weather, loaded from stats
  let layout = {}; // items the user moved (see Arrange mode)
  let queue = Promise.resolve();
  function useStats(s) {
    lastStats = s;
    layout = s.layout = { ...(s.layout || {}) };
    owned = (s.rewards || []).slice();
    weather = s.todayDate ? compute(s.days || {}, s.todayDate, owned) : null;
  }
  /** The biome being grown right now. Earning means you studied today, which may have just completed one. */
  function currentBiome() {
    const s = lastStats;
    if (!s || !s.todayDate) return weather ? weather.biome : FIRST;
    const days = { ...(s.days || {}), [s.todayDate]: Math.max(1, s.days?.[s.todayDate] || 0) };
    return compute(days, s.todayDate, owned || []).biome;
  }

  /* ---- anti-farming: a card only adds to the sunshine streak the first time it's answered right in a mode
   *  within COOLDOWN_H hours. Repeats don't break the streak, they just don't add to it, so replaying a tiny
   *  deck in Learn or Match earns nothing extra while normal studying is unaffected. */
  const COOLDOWN_H = 12, COOLDOWN_KEY = "quizki.sunCooldown";
  function counts(mode, cardId) {
    const now = Date.now(), key = `${mode}:${cardId}`, ttl = COOLDOWN_H * 3600000;
    let seen = {};
    try { seen = JSON.parse(localStorage.getItem(COOLDOWN_KEY)) || {}; } catch (e) {}
    if (now - (seen[key] || 0) < ttl) return false;
    seen[key] = now;
    for (const k in seen) if (now - seen[k] >= ttl) delete seen[k];
    try { localStorage.setItem(COOLDOWN_KEY, JSON.stringify(seen)); } catch (e) {}
    return true;
  }

  /** Call after a correct answer in a graded mode, with the current answer streak. */
  function earn(n) {
    if (!xpFor(n)) return;
    queue = queue.then(() => earnNow(n)).catch(() => {});
  }
  async function earnNow(n) {
    if (!owned) { try { useStats(await App.api("GET", "api/stats")); } catch (e) { owned = []; } }
    const biome = currentBiome(), B = BIOMES[biome];
    const got = rewardsFor(n, owned, biome);
    for (const r of got) {
      try { await App.api("POST", "api/rewards", { kind: r.kind, type: r.type, streak: n }); owned.push({ ...r, streak: n }); }
      catch (e) { return; }
    }
    const xp = xpFor(n), xpLine = `${xpProgress(owned)} / ${XP_PER_TREE} ☀️ toward your next ${B.prize[0]}`;
    const hadClouds = n % GUST_RUN === 0 && weather && weather.clouds > 0;
    if (hadClouds) weather.clouds--;
    const cloud = B.space ? "dust cloud" : "storm cloud";
    const cloudNote = hadClouds ? (weather.clouds ? `💨 Blew away a ${cloud} (${weather.clouds} left)` : `💨 Blew away the last ${cloud}! ${B.space ? "✨" : "☀️"}`) : "";
    const best = got.find(r => r.tier === "legendary") || got.find(r => r.tier === "rare") || got.find(r => r.kind === "tree") || got.find(r => r.kind === "animal");
    let emoji, title, sub, tier;
    if (best) {
      const label = nameOf(best);
      emoji = best.kind === "tree" ? (FRUIT_INFO[best.type]?.emoji || "🌳") : best.type; tier = best.tier;
      title = best.kind === "tree" ? `You ${B.space ? "discovered" : "grew"} ${/^[aeiou]/.test(label) ? "an" : "a"} ${label}!`
        : best.tier === "legendary" ? `A legendary ${label} appeared!` : best.tier === "rare" ? `A rare ${label} joined your ${B.name}!` : `A ${label} moved into your ${B.name}!`;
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
    const B = BIOMES[t.biome] || BIOMES[FIRST];
    // golden-ratio spacing spreads each landscape's plants evenly across it, with a little jitter
    const x = 30 + (((t.n ?? t.id) * 0.618034 + 0.07 + (t.land || 0) * 0.29) % 1) * 740 + (r() - 0.5) * 12;
    const dy = r();
    // depth: further back = higher up = smaller. Stars float anywhere in the sky above the alien ground.
    const y = B.space ? 62 + dy * 140 : 150 + dy * 95;
    const depth = B.space ? 0.6 + ((dy * 977) % 1) * 0.4 : 0.55 + dy * 0.45;
    const weights = Object.entries(B.kinds), total = weights.reduce((a, [, w]) => a + w, 0);
    let roll = r() * total, kind = weights[0][0];
    for (const [k, w] of weights) { if ((roll -= w) < 0) { kind = k; break; } }
    return { x: Math.max(20, Math.min(780, x)), y, depth, kind, hue: Math.floor(r() * 30) };
  }

  function stageOf(t, today) {
    const age = today - t.planted;
    return age <= 1 ? 0 : age <= 4 ? 1 : age <= 9 ? 2 : 3;
  }

  const star = (x, y, r1, r2, n = 9) => {
    let p = "";
    for (let i = 0; i < n * 2; i++) { const a = (Math.PI * i) / n, r = i % 2 ? r2 : r1; p += `${(x + Math.cos(a) * r).toFixed(1)},${(y + Math.sin(a) * r).toFixed(1)} `; }
    return p;
  };
  function palm(c, dir) {
    const tx = 14 * dir, ty = -58;
    let fronds = "";
    [[-28, 8], [-20, -8], [0, -14], [20, -8], [28, 8], [-12, 14], [12, 14]].forEach(([dx, dy], i) => {
      fronds += `<path d="M${tx} ${ty} Q${tx + dx / 2} ${ty + dy / 2 - 9} ${tx + dx} ${ty + dy + 6}" stroke="${i % 2 ? c.leaf2 : c.leaf}" stroke-width="5" fill="none" stroke-linecap="round"/>`;
    });
    return `<path d="M0 0 Q${4 * dir} -30 ${tx} ${ty}" stroke="${c.alive ? "#8a6a48" : c.trunk}" stroke-width="5.5" fill="none" stroke-linecap="round"/>${fronds}`;
  }
  /** Every plant shape, drawn standing on (0, 0). `c`: trunk, leaf, leaf2, alive. */
  const KINDS = {
    pine: c => `<rect x="-3" y="-14" width="6" height="14" fill="${c.trunk}"/>
      <path d="M0 -46 L-26 -12 L26 -12 Z" fill="${c.leaf}"/><path d="M0 -60 L-21 -28 L21 -28 Z" fill="${c.leaf2}"/>
      <path d="M0 -73 L-15 -45 L15 -45 Z" fill="${c.leaf}"/>`,
    round: c => `<rect x="-3.5" y="-26" width="7" height="26" fill="${c.trunk}"/>
      <circle cx="0" cy="-42" r="22" fill="${c.leaf}"/><circle cx="-10" cy="-50" r="13" fill="${c.leaf2}"/>`,
    birch: c => `<rect x="-2.5" y="-34" width="5" height="34" fill="${c.alive ? "#e8e2d6" : c.trunk}"/>
      <ellipse cx="0" cy="-48" rx="15" ry="22" fill="${c.leaf2}"/>`,
    acacia: c => `<path d="M-2.5 0 L2.5 0 L3 -26 L13 -44 L10 -45 L1 -31 L-8 -46 L-11 -45 L-3 -26 Z" fill="${c.trunk}"/>
      <ellipse cx="0" cy="-49" rx="34" ry="8" fill="${c.leaf}"/><ellipse cx="-6" cy="-54" rx="22" ry="6" fill="${c.leaf2}"/>`,
    baobab: c => {
      const bark = c.alive ? "#9b7f63" : c.trunk;
      return `<path d="M-11 0 Q-9 -18 -6 -38 L6 -38 Q9 -18 11 0 Z" fill="${bark}"/>
      <path d="M-4 -36 L-14 -48 M0 -37 L0 -52 M4 -36 L14 -47" stroke="${bark}" stroke-width="3.5" stroke-linecap="round"/>
      <circle cx="-14" cy="-50" r="7" fill="${c.leaf}"/><circle cx="0" cy="-55" r="8" fill="${c.leaf2}"/><circle cx="14" cy="-49" r="7" fill="${c.leaf}"/>`;
    },
    bush: c => `<circle cx="-9" cy="-8" r="9" fill="${c.leaf}"/><circle cx="8" cy="-9" r="10" fill="${c.leaf2}"/><circle cx="0" cy="-15" r="10" fill="${c.leaf}"/>`,
    saguaro: c => `<path d="M-4 -26 H-12 Q-17 -26 -17 -31 V-46" stroke="${c.leaf}" stroke-width="8" fill="none" stroke-linecap="round"/>
      <path d="M4 -34 H11 Q16 -34 16 -39 V-52" stroke="${c.leaf2}" stroke-width="7" fill="none" stroke-linecap="round"/>
      <rect x="-5.5" y="-64" width="11" height="64" rx="5.5" fill="${c.leaf}"/><path d="M-2 -60 V-4 M2 -60 V-4" stroke="#0002" stroke-width="1"/>`,
    barrel: c => `<ellipse cx="0" cy="-12" rx="11" ry="13" fill="${c.leaf}"/>
      <path d="M-5 -24 Q-9 -12 -5 0 M0 -25 V0 M5 -24 Q9 -12 5 0" stroke="#0002" fill="none"/>${c.alive ? `<circle cx="0" cy="-25" r="3.5" fill="#ff6fa8"/>` : ""}`,
    pear: c => `<ellipse cx="0" cy="-11" rx="8" ry="11" fill="${c.leaf}"/>
      <ellipse cx="-9" cy="-26" rx="7" ry="9.5" fill="${c.leaf2}" transform="rotate(-20 -9 -26)"/><ellipse cx="8" cy="-28" rx="6.5" ry="9" fill="${c.leaf}" transform="rotate(18 8 -28)"/>`,
    joshua: c => `<path d="M-2 0 L2 0 L2 -28 L12 -40 L10 -42 L1 -32 L-1 -32 L-9 -46 L-11 -44 L-2 -28 Z" fill="${c.trunk}"/>
      <polygon points="${star(11, -42, 9, 4)}" fill="${c.leaf}"/><polygon points="${star(-10, -46, 9, 4)}" fill="${c.leaf2}"/>`,
    palm: c => palm(c, 1),
    palmL: c => palm(c, -1),
    grass: c => `<path d="M0 0 Q-6 -10 -12 -18 M0 0 Q-1 -12 -3 -23 M0 0 Q3 -12 6 -21 M0 0 Q7 -8 13 -14" stroke="${c.leaf}" stroke-width="2.5" fill="none" stroke-linecap="round"/>`,
    // galaxy: stars and planets hang in the sky above their (invisible) base point
    star: c => `<circle cy="-36" r="15" fill="${c.leaf}" opacity=".22"/><polygon points="${star(0, -36, 14, 4, 4)}" fill="${c.leaf}"/>
      <circle cy="-36" r="4" fill="${c.leaf2}"/>`,
    giant: c => `<circle cy="-40" r="27" fill="${c.leaf}" opacity=".16"/><circle cy="-40" r="18" fill="${c.leaf}" opacity=".32"/>
      <circle cy="-40" r="11" fill="${c.leaf2}"/>`,
    twin: c => `<circle cx="-9" cy="-34" r="12" fill="${c.leaf}" opacity=".22"/><circle cx="10" cy="-44" r="10" fill="${c.leaf2}" opacity=".22"/>
      <circle cx="-9" cy="-34" r="6" fill="${c.leaf}"/><circle cx="10" cy="-44" r="4.5" fill="${c.leaf2}"/>`,
    planet: c => `<g transform="rotate(-14 0 -36)"><path d="M-30 -36 A30 8 0 0 1 30 -36" stroke="${c.leaf2}" stroke-width="3.5" fill="none"/></g>
      <circle cy="-36" r="16" fill="${c.leaf}"/><path d="M-15 -41 Q0 -36 15 -41" stroke="${c.leaf2}" stroke-width="3" fill="none" opacity=".7"/>
      <g transform="rotate(-14 0 -36)"><path d="M-30 -36 A30 8 0 0 0 30 -36" stroke="${c.leaf2}" stroke-width="3.5" fill="none"/></g>`,
    moon: c => `<circle cy="-34" r="15" fill="${c.leaf}"/><circle cx="-4" cy="-38" r="10" fill="${c.leaf2}" opacity=".55"/>`,
  };
  const SPACE_STARS = [[48, 100, 70], [205, 95, 78], [28, 100, 66], [0, 0, 97], [280, 85, 80], [180, 80, 74]]; // h, s, l
  const CACTI = new Set(["saguaro", "barrel", "pear"]);
  // where the fruit / blossoms of each shape hang: [x0, x1, y0, y1]
  const CROWN = {
    pine: [-15, 15, -55, -20], round: [-17, 17, -60, -30], birch: [-12, 12, -62, -34], acacia: [-26, 26, -56, -46],
    baobab: [-16, 16, -58, -46], bush: [-14, 14, -20, -6], saguaro: [-6, 6, -66, -58], barrel: [-8, 8, -24, -6],
    pear: [-15, 15, -38, -32], joshua: [-14, 14, -50, -38], palm: [6, 22, -56, -50], palmL: [-22, -6, -56, -50], grass: [-8, 8, -18, -8],
    star: [-6, 6, -42, -30], giant: [-8, 8, -48, -32], twin: [-12, 12, -44, -30], planet: [-10, 10, -44, -28], moon: [-9, 9, -42, -26],
  };
  function dots(kind, color, n, seed, r = 3.6) {
    const [x0, x1, y0, y1] = CROWN[kind], g = rng(seed);
    let out = "";
    for (let k = 0; k < n; k++) out += `<circle cx="${(x0 + g() * (x1 - x0)).toFixed(1)}" cy="${(y0 + g() * (y1 - y0)).toFixed(1)}" r="${r}" fill="${color}" stroke="#0002" stroke-width=".8"/>`;
    return out;
  }

  /* ---- user-moved positions */
  const clamp01 = v => Math.max(0, Math.min(1, v));
  const treeKey = t => `${t.land || 0}:t${t.id}`;
  const rewardKey = (r, i, landK) => `${landK}:r${r.id ? String(r.id).replace(/[^A-Za-z0-9_-]/g, "").slice(0, 40) : `i${i}`}`;
  const movedTo = key => { const v = layout[key]; return Array.isArray(v) && v.length === 2 ? v : null; };
  /** How high / low each kind of thing may be dragged in a landscape. */
  function yRange(kind, B) {
    if (kind === "critter") return B.space ? [26, 255] : B.water ? [B.water[0] - 4, 255] : [150, 255];
    return B.space ? [40, 205] : [140, 250];
  }
  /** Where a study-day plant stands: its generated spot unless the user moved it (size follows depth). */
  function placeTree(t) {
    const p = pos(t), m = movedTo(treeKey(t));
    if (!m) return p;
    const B = BIOMES[t.biome] || BIOMES[FIRST];
    return { ...p, x: m[0], y: m[1], depth: B.space ? p.depth : 0.55 + clamp01((m[1] - 150) / 95) * 0.45 };
  }
  function placeBonus(r, i, j, landK) {
    const p = bonusPos(r, j, landK), m = movedTo(rewardKey(r, i, landK));
    if (!m) return p;
    const B = BIOMES[biomeOfReward(r)] || BIOMES[FIRST], y = m[1];
    if (r.kind === "tree") return { ...p, x: m[0], y, d: B.space ? p.d : clamp01((y - 155) / 90) };
    // a critter dragged up into the sea / open space swims or flies there
    return { ...p, x: m[0], y, swim: !!B.water && y < (B.space ? 200 : B.water[1] + 4) };
  }
  // what the Arrange-mode dragging needs to know about each movable thing
  const dragAttrs = (key, kind, biome) => `data-key="${key}" data-kind="${kind}" data-biome="${biome}"`;

  function treeSvg(t, today, cls = "") {
    const p = placeTree(t), B = BIOMES[t.biome] || BIOMES[FIRST], drag = dragAttrs(treeKey(t), "tree", t.biome);
    const s = [0.45, 0.65, 0.85, 1][stageOf(t, today)] * p.depth * 1.15;
    if (t.state === "stump") {
      // a burnt-out star: a dim, cold cinder waiting to be relit
      const body = B.space
        ? `<circle cy="-30" r="4.5" fill="#5d5a70"/><circle cy="-30" r="8" fill="none" stroke="#5d5a70" stroke-opacity=".45" stroke-width="1.5"/>`
        : CACTI.has(p.kind)
        ? `<rect x="-5" y="-6" width="10" height="6" rx="3" fill="#7d7a52"/>`
        : `<rect x="-5" y="-9" width="10" height="9" rx="2" fill="#6b4a2e"/><ellipse cx="0" cy="-9" rx="5" ry="2" fill="#a07850"/>`;
      return `<g ${drag} transform="translate(${p.x.toFixed(1)} ${p.y.toFixed(1)})"><g class="tree stump ${cls}" data-id="${t.id}">${body}</g></g>`;
    }
    const alive = t.state === "alive";
    let c;
    if (B.space) {
      // white, yellow, blue, orange... stars; burning out turns them a dying red
      const [h, sa, l] = SPACE_STARS[p.hue % SPACE_STARS.length];
      c = alive ? { alive, trunk: "", leaf: `hsl(${h}, ${sa}%, ${l}%)`, leaf2: `hsl(${h}, ${sa}%, ${Math.min(98, l + 16)}%)` }
        : { alive, trunk: "", leaf: "#a8362a", leaf2: "#ff7a3a" };
    } else c = {
      alive, trunk: alive ? "#7a4a25" : "#2b2320",
      leaf: alive ? `hsl(${B.hue + p.hue - 15}, ${B.sat}%, ${30 + (p.hue % 10)}%)` : "#3a3330",
      leaf2: alive ? `hsl(${B.hue + p.hue - 10}, ${B.sat + 5}%, ${38 + (p.hue % 10)}%)` : "#4a4240",
    };
    let body = KINDS[p.kind](c);
    // every 7th plant of a streak blossoms (every 7th star gets a little orbiting planet)
    if (alive && t.id % 7 === 6) body += B.space ? `<circle cx="13" cy="-46" r="3" fill="#9bd0ff"/>` : dots(p.kind, CACTI.has(p.kind) ? "#ff6fa8" : "#ffb3d4", 3, t.id, 3);
    if (t.state === "burning") body += flames(B.space);
    // position + size live on the outer group; CSS animations (sprout) only touch the inner one, so a tree
    // always stands on its own base point
    return `<g ${drag} transform="translate(${p.x.toFixed(1)} ${p.y.toFixed(1)}) scale(${s.toFixed(3)})"><g class="tree ${t.state} ${cls}" data-id="${t.id}">${body}</g></g>`;
  }

  // in space, "fire" is a star burning out: a swollen red glow that pulses as it dies
  const flames = space => space ? `<g class="flames burnout"><circle cy="-36" r="22" fill="#ff4a2a" opacity=".3"/>
      <circle cy="-36" r="13" fill="#ffae3a" opacity=".45"/></g>` : `<g class="flames">
      <path d="M-14 -20 Q-18 -45 -6 -60 Q-8 -42 0 -38 Q2 -58 10 -70 Q20 -45 14 -20 Z" fill="#ff7a1a"/>
      <path d="M-8 -22 Q-10 -38 -2 -48 Q0 -36 4 -34 Q6 -46 10 -52 Q14 -36 8 -22 Z" fill="#ffd23f"/></g>`;

  // `j` counts this landscape's rewards, so every landscape fills up from its own fresh layout
  function bonusPos(r, j, landK) {
    const g = rng(9000 + j * 13 + (r.kind === "tree" ? 0 : 500) + landK * 7919);
    const B = BIOMES[biomeOfReward(r)];
    if (r.kind === "tree") { const x = 30 + g() * 740, d = g(); return B?.space ? { x, y: 64 + d * 136, d } : { x, y: 155 + d * 90, d }; }
    const x = 25 + g() * 750, flip = g() < 0.5, bob = (g() * 2).toFixed(2);
    if (B?.water && B.swimmers.includes(r.type)) return { x, y: B.water[0] + g() * (B.water[1] - B.water[0]), flip, bob, swim: true };
    return { x, y: 205 + g() * 48, flip, bob };
  }
  const earnedNote = r => `earned with a ${r.streak}-answer streak${r.date ? ` on ${r.date}` : ""}`;

  function fruitTreeSvg(r, i, j, landK, fresh) {
    const p = placeBonus(r, i, j, landK), f = FRUIT_INFO[r.type] || FRUIT_INFO.apple, shape = f.shape || "round";
    const fb = BIOMES[f.biome];
    const s = (fb.space ? 0.75 + ((p.d * 977) % 1) * 0.35 : 0.55 + p.d * 0.45) * 1.15;
    const crown = f.crown || (CACTI.has(shape) ? [`hsl(${fb.hue}, 36%, 34%)`, `hsl(${fb.hue}, 40%, 42%)`] : ["hsl(115,48%,34%)", "hsl(112,50%,42%)"]);
    let body = KINDS[shape]({ alive: true, trunk: "#7a4a25", leaf: crown[0], leaf2: crown[1] });
    if (shape === "round") body += `<circle cx="11" cy="-46" r="12" fill="${crown[1]}"/>`;
    body += dots(shape, f.fruit, CROWN[shape][1] - CROWN[shape][0] < 20 ? 4 : 7, 31 + j + landK * 977);
    return `<g ${dragAttrs(rewardKey(r, i, landK), "fruit", f.biome)} transform="translate(${p.x.toFixed(1)} ${p.y.toFixed(1)}) scale(${s.toFixed(3)})"><g class="tree bonus ${fresh ? "sprout" : ""}">
      <title>${f.name}: ${earnedNote(r)}</title>${body}</g></g>`;
  }

  /* ---- roaming animals: each one wanders a little way, stops, turns and walks back. Grass-eaters and other
     foragers dip their heads to graze while they're stopped. Pure CSS (see .roam / .graze), so it's free. */
  const STILL = new Set(["🐚", "🌑"]); // shells and rocks stay put
  const GRAZERS = new Set(["🦌", "🐇", "🐿️", "🦔", "🦆", "🐢", "🦊", "🦝", "🐻", "🦡", "🦫", "🦄", "🦚", "🦓", "🦒", "🐗", "🦩",
    "🐃", "🐒", "🦁", "🐘", "🦏", "🦛", "🐆", "🦖", "🦕", "🦣", "🐫", "🐺", "🦬", "🐏", "🦭", "🦦", "🐧", "👽"]);
  /** An animal emoji standing on (0, 0), roaming around that spot. `swim`: it drifts through sea or space instead. */
  function walker(e, fontSize, seed, { x, swim = false, flip = false, bob = 0 }) {
    const font = `font-size="${fontSize.toFixed(1)}" text-anchor="middle" style="animation-delay:-${bob}s"`;
    if (STILL.has(e)) return `<text ${font} ${flip ? `transform="scale(-1 1)"` : ""}>${e}</text>`;
    const g = rng(seed);
    let dx = (e === "🐌" ? 8 : swim ? 60 + g() * 80 : 20 + g() * 45) * (g() < 0.5 ? -1 : 1);
    if (x + dx > 780 || x + dx < 20) dx = -dx; // turn back before the edge of the scene
    const t = (e === "🐌" ? 40 : swim ? 26 : 18) + g() * 16;
    // emoji animals face left: face right (-1) while walking right
    const vars = `--dx:${dx.toFixed(1)}px;--f:${dx > 0 ? -1 : 1};--t:${t.toFixed(1)}s`;
    return `<g class="roam" style="${vars}"><g class="${!swim && GRAZERS.has(e) ? "graze" : "amble"}"><text ${font}>${e}</text></g></g>`;
  }

  /* Only a couple of animals roam at once (a whole herd moving looks busy): every so often, if fewer than
     MAX_ROAMING are out walking, a random one that's standing still sets off on one walk (.go) and comes back. */
  const MAX_ROAMING = 2;
  setInterval(() => {
    if (document.hidden) return;
    const all = [...document.querySelectorAll(".forest-svg:not(.arranging) .roam")];
    const idle = all.filter(r => !r.classList.contains("go"));
    if (all.length - idle.length >= MAX_ROAMING || !idle.length || Math.random() < 0.4) return;
    idle[Math.floor(Math.random() * idle.length)].classList.add("go");
  }, 2500);
  document.addEventListener("animationend", e => {
    if (e.animationName === "roam") e.target.classList.remove("go");
  });

  function critterSvg(r, i, j, landK, fresh) {
    const p = placeBonus(r, i, j, landK), tier = tierOf(r.type);
    const size = tier === "legendary" ? 30 : tier === "rare" ? 25 : ["🐞", "🐌", "🐜", "🪲", "🦐", "🐚", "🌑"].includes(r.type) ? 15 : 20;
    const depth = p.swim ? 0.8 : Math.max(0.6, 0.75 + ((p.y - 205) / 48) * 0.35);
    return `<g class="critter ${fresh ? "pop" : ""} ${tier}" ${dragAttrs(rewardKey(r, i, landK), "critter", biomeOfReward(r) || FIRST)} transform="translate(${p.x.toFixed(1)} ${p.y.toFixed(1)})">
      <title>${nameOf(r)}: ${earnedNote(r)}</title>
      ${walker(r.type, size * depth, 4242 + j * 17 + landK * 7919, p)}</g>`;
  }

  // storm clouds fill the sky from the edges in; darker as the storm builds
  function cloudSvg(i, n, cls = "", space = false) {
    const g = rng(700 + i * 31);
    const x = 40 + ((i * 0.618 + 0.13) % 1) * 720, y = 22 + g() * 55, s = 0.8 + g() * 0.6;
    const shade = Math.round(205 - Math.min(n, STORM) * 11 - g() * 12);
    // in space they're murky purple dust clouds that blot out the stars
    const c = space ? `rgb(${Math.round(shade * 0.42)},${Math.round(shade * 0.34)},${Math.round(shade * 0.55)})` : `rgb(${shade},${shade + 4},${shade + 14})`;
    return `<g class="cloud ${cls}" ${space ? `opacity=".9"` : ""} transform="translate(${x.toFixed(1)} ${y.toFixed(1)}) scale(${s.toFixed(2)})">
      <ellipse cx="0" cy="0" rx="38" ry="15" fill="${c}"/><circle cx="-14" cy="-8" r="15" fill="${c}"/><circle cx="10" cy="-12" r="19" fill="${c}"/></g>`;
  }

  const mix = (a, b, t) => a.map((v, k) => Math.round(v + (b[k] - v) * t));
  const rgb = a => `rgb(${a.join(",")})`;

  /** Hills, dunes or the sea behind the plants. g: the two ground colours. */
  function landform(biome, g, gloom) {
    if (biome === "galaxy") {
      const r = rng(31337);
      let field = "";
      for (let i = 0; i < 80; i++) {
        const tw = i % 3 === 0;
        field += `<circle cx="${(r() * 800).toFixed(0)}" cy="${(r() * 200).toFixed(0)}" r="${(0.5 + r() * 1.1).toFixed(1)}" fill="#fff"${tw ? ` class="tw" style="animation-delay:-${(r() * 3).toFixed(1)}s"` : ""}/>`;
      }
      const ring = sweep => `<g transform="rotate(-18 690 56)"><path d="M650 56 A40 9 0 0 ${sweep} 730 56" stroke="#f6d8a8" stroke-width="3" fill="none" opacity=".85"/></g>`;
      return `<g class="starfield" opacity="${(1 - gloom * 0.75).toFixed(2)}">${field}</g>
      <ellipse cx="400" cy="80" rx="470" ry="36" fill="#b48cff" opacity=".13" transform="rotate(-8 400 80)"/>
      <ellipse cx="380" cy="82" rx="290" ry="14" fill="#ffd6f6" opacity=".1" transform="rotate(-8 400 80)"/>
      <g opacity="${(1 - gloom * 0.6).toFixed(2)}">${ring(1)}<circle cx="690" cy="56" r="22" fill="#c98af0"/>
        <path d="M670 50 Q690 56 710 50 M671 63 Q690 68 709 63" stroke="#e7b8ff" stroke-width="3" fill="none"/>${ring(0)}
        <circle cx="96" cy="38" r="9" fill="#c9c6d6"/><circle cx="93" cy="36" r="2.5" fill="#a9a6b8"/></g>
      <path d="M0 210 Q 200 194 420 204 T 800 200 V260 H0 Z" fill="${g[0]}"/>
      <g fill="#0002"><ellipse cx="120" cy="222" rx="18" ry="4"/><ellipse cx="470" cy="216" rx="12" ry="3"/><ellipse cx="700" cy="220" rx="22" ry="4.5"/></g>
      <path d="M0 236 Q 250 226 500 234 T 800 232 V260 H0 Z" fill="${g[1]}"/>`;
    }
    if (biome === "savannah") return `<path d="M520 150 L596 110 L612 104 L650 102 L700 114 L790 150 Z" fill="${rgb(mix([138, 150, 172], [90, 98, 116], gloom))}" opacity=".6"/>
      <path d="M0 150 Q 200 134 400 145 T 800 141 V260 H0 Z" fill="${g[0]}"/>
      <path d="M0 178 Q 250 164 500 175 T 800 171 V260 H0 Z" fill="${g[1]}"/>`;
    if (biome === "desert") return `<path d="M60 152 V124 L78 119 H150 L166 126 V152 Z M600 152 V129 L614 124 H684 V152 Z" fill="${rgb(mix([201, 128, 90], [130, 96, 84], gloom))}" opacity=".75"/>
      <path d="M0 155 Q 120 122 260 150 Q 400 126 560 152 Q 680 128 800 148 V260 H0 Z" fill="${g[0]}"/>
      <path d="M0 186 Q 180 160 380 180 Q 600 158 800 182 V260 H0 Z" fill="${g[1]}"/>`;
    if (biome === "beach") return `<rect y="108" width="800" height="70" fill="url(#fsea)"/>
      <g class="waves" stroke="#ffffff" stroke-opacity=".55" stroke-width="2" fill="none" stroke-linecap="round">
        <path d="M60 124 q10 -5 20 0 t20 0"/><path d="M330 118 q10 -5 20 0 t20 0"/><path d="M560 128 q10 -5 20 0 t20 0"/><path d="M200 136 q10 -5 20 0 t20 0"/></g>
      <path d="M0 158 Q 200 140 420 152 T 800 146 V260 H0 Z" fill="${g[0]}"/>
      <path d="M0 158 Q 200 140 420 152 T 800 146" stroke="#ffffff" stroke-opacity=".7" stroke-width="3" fill="none" class="foam"/>
      <path d="M0 186 Q 250 172 500 183 T 800 179 V260 H0 Z" fill="${g[1]}"/>`;
    return `<path d="M0 150 Q 150 110 300 140 T 600 130 T 800 140 V260 H0 Z" fill="${g[0]}"/>
      <path d="M0 175 Q 200 150 420 170 T 800 165 V260 H0 Z" fill="${g[1]}"/>`;
  }

  /** One landscape. `items`: its fruit trees / animals as { r, i (index in the whole log), j (index here) }. */
  function scene(state, land, items, opts = {}) {
    const B = BIOMES[land.biome], current = land === state.land;
    const today = current ? state.today : land.end + 30; // a completed landscape is fully grown
    const fire = current && state.fire;
    const freshFrom = opts.freshFrom ?? Infinity;
    const trees = land.trees;
    const fruitTrees = items.filter(x => x.r.kind === "tree").slice(-BONUS_SHOWN);
    const critters = items.filter(x => x.r.kind === "animal").slice(-BONUS_SHOWN);
    const layered = trees.map(t => ({ y: placeTree(t).y, svg: () => treeSvg(t, today, opts.newId === t.id ? "sprout" : "") }))
      .concat(fruitTrees.map(({ r, i, j }) => ({ y: placeBonus(r, i, j, land.k).y, svg: () => fruitTreeSvg(r, i, j, land.k, i >= freshFrom) })))
      .sort((a, b) => a.y - b.y);
    // animals hide while the landscape burns and come back after the rain
    const critterLayer = fire ? "" : critters.map(({ r, i, j }) => ({ y: placeBonus(r, i, j, land.k).y, svg: critterSvg(r, i, j, land.k, i >= freshFrom) }))
      .sort((a, b) => a.y - b.y).map(x => x.svg).join("");
    const alive = trees.filter(t => t.state === "alive").length;
    const n = current ? state.clouds || 0 : 0, gloom = Math.min(n, STORM) / STORM;
    const gloomSky = B.space ? [[14, 12, 20], [34, 28, 40]] : [[74, 86, 110], [150, 160, 176]];
    const sky = fire ? (B.space ? ["#1e0816", "#5a1626"] : ["#4a3a4a", "#b0603a"]) : [rgb(mix(B.sky[0], gloomSky[0], gloom)), rgb(mix(B.sky[1], gloomSky[1], gloom))];
    // clouds that just blew away drift off; new ones roll in
    const before = opts.cloudsBefore ?? n;
    let cloudLayer = "";
    for (let i = 0; i < Math.max(n, before); i++) cloudLayer += cloudSvg(i, n, i >= n ? "blow-away" : i >= before ? "roll-in" : "", B.space);
    const bird = (x, y, s) => `<path d="M${x - 8 * s} ${y} Q${x - 4 * s} ${y - 5 * s} ${x} ${y} Q${x + 4 * s} ${y - 5 * s} ${x + 8 * s} ${y}" stroke="#34404f" stroke-width="2" fill="none" stroke-linecap="round"/>`;
    // in space, shooting stars streak across instead of birds
    const meteor = (x, y, s) => `<path d="M${x} ${y} l${-40 * s} ${-12 * s}" stroke="#fff" stroke-opacity=".55" stroke-width="2" stroke-linecap="round"/><circle cx="${x}" cy="${y}" r="${2 * s}" fill="#fff"/>`;
    const fly = B.space ? meteor : bird;
    const birds = alive >= 5 && !fire && n < 6 ? `<g class="birds">${fly(0, 40, 1.2)}${fly(34, 56, 0.9)}${alive >= 20 ? fly(-30, 62, 0.8) : ""}</g>` : "";
    let animals = "";
    if (!fire) for (const [e, x, y, size, need] of B.ambient) if (alive >= need) animals += `<g transform="translate(${x} ${y})">${walker(e, size, x * 7 + y, { x })}</g>`;
    const groundBase = B.ground.map(g => mix(g, g.map(v => v * 0.72), gloom * 0.7));
    const ground = (fire ? groundBase.map(g => mix(g, [70, 60, 40], 0.45)) : groundBase).map(rgb);
    const sea = B.sea ? B.sea.map(c => rgb(mix(c, [60, 80, 100], fire ? 0.5 : gloom * 0.6))) : null;
    return `<svg class="forest-svg biome-${land.biome} ${fire ? "on-fire" : ""} ${n >= STORM - 2 && !fire ? "stormy" : ""}" viewBox="0 0 800 260" preserveAspectRatio="xMidYMax slice" role="img" aria-label="Streak ${B.name}">
      <defs><linearGradient id="fsky" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${sky[0]}"/><stop offset="1" stop-color="${sky[1]}"/></linearGradient>
        ${sea ? `<linearGradient id="fsea" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${sea[0]}"/><stop offset="1" stop-color="${sea[1]}"/></linearGradient>` : ""}</defs>
      <rect width="800" height="260" fill="url(#fsky)"/>
      ${fire ? `<g class="smoke"><circle cx="300" cy="60" r="40"/><circle cx="360" cy="40" r="50"/><circle cx="520" cy="55" r="45"/></g>`
        : n < 6 && !B.space ? `<circle cx="700" cy="50" r="${B.sun || 26}" fill="#ffd84d" class="sun" opacity="${(1 - n / 7).toFixed(2)}"/>` : ""}
      ${birds}
      ${landform(land.biome, ground, gloom)}
      <g class="trees">${layered.map(x => x.svg()).join("")}</g>
      ${animals}
      <g class="critters">${critterLayer}</g>
      <g class="clouds">${fire ? "" : cloudLayer}</g>
      <g class="fx-layer"></g>
    </svg>`;
  }

  function cloudMeter(n, space) {
    let dots = "";
    for (let i = 0; i < STORM; i++) dots += `<span class="${i < n ? "on" : ""}"></span>`;
    const tip = space ? `Space dust: each missed day adds ${MISS_CLOUDS}. Every ${GUST_RUN} right in a row in Learn sweeps one away. At ${STORM}, a supernova strikes and your stars start burning out!`
      : `Storm clouds: each missed day adds ${MISS_CLOUDS}. Every ${GUST_RUN} right in a row in Learn blows one away. At ${STORM}, lightning strikes!`;
    return `<span class="cloud-meter" title="${tip}">${space ? "🌫️" : "⛈️"} <span class="dots">${dots}</span> ${n}/${STORM}</span>`;
  }

  function tabs(state, sel) {
    if (state.lands.length < 2) return "";
    return `<div class="land-tabs" role="tablist">${state.lands.map((l, k) => {
      const B = BIOMES[l.biome];
      return `<button type="button" class="land-tab ${k === sel ? "on" : ""}" data-land="${k}" role="tab" aria-selected="${k === sel}"
        title="${l.done ? `Completed on ${fmtDay(l.end)}` : "Growing now"}">${B.icon} ${cap(B.name)} ${l.done ? "✓" : "· now"}</button>`;
    }).join("")}</div>`;
  }

  const prizeN = (B, n) => n === 1 ? B.prize[0] : B.prize[2];
  function bonusBits(items, B) {
    const icon = B.prize[1], space = B.space;
    const fruit = items.filter(x => x.r.kind === "tree").length, pets = items.filter(x => x.r.kind === "animal").length;
    const bits = [];
    if (fruit) bits.push(`${icon} ${fruit} ${prizeN(B, fruit)}`);
    if (pets) bits.push(space ? `👽 ${pets} space friend${pets === 1 ? "" : "s"}` : `🦊 ${pets} animal${pets === 1 ? "" : "s"}`);
    return { fruit, pets, bits };
  }

  function doneCaption(land, items) {
    const B = BIOMES[land.biome], { bits } = bonusBits(items, B);
    const extra = land.fruit ? ` and ${land.fruit} ${prizeN(B, land.fruit)} from answer streaks` : "";
    return `<div class="forest-cap"><span>✅ You completed this ${B.name} on ${fmtDay(land.end)}: ${land.trees.length} ${B.many} from study days${extra}.</span>
      <span class="muted">${[`${B.icon} ${land.trees.length} ${B.many}`, ...bits].join(" · ")}</span></div>`;
  }

  function caption(state, s, items) {
    const land = state.land, B = BIOMES[land.biome];
    const alive = state.trees.filter(t => t.state === "alive").length;
    const burning = state.trees.filter(t => t.state === "burning").length;
    const stumps = state.trees.filter(t => t.state === "stump").length;
    const studiedToday = s.today > 0;
    const n = state.clouds || 0;
    const prev = state.lands.length > 1 ? BIOMES[state.lands[state.lands.length - 2].biome] : null;
    const fresh = prev && !land.trees.length;
    const space = !!B.space, plant = B.plant || "plant", planted = B.planted || "planted";
    let msg;
    if (state.empty) msg = "Study today to plant your first tree 🌱";
    else if (state.fire) msg = space ? `<b style="color:var(--bad)">💥 A supernova hit your galaxy!</b> Your stars are burning out. Study now to bring the stardust back before it spreads.`
      : `<b style="color:var(--bad)">🔥 Lightning hit your ${B.name}!</b> Study now to bring the rain before it spreads.`;
    else if (studiedToday && state.lastEvent?.type === "rain" && state.lastEvent.day === state.today)
      msg = space ? "✨ Stardust saved your galaxy! Your burnt-out stars will shine again as you keep studying."
        : "🌧️ The rain put the fire out! Your stumps will regrow as you keep studying.";
    else if (fresh && studiedToday) msg = `🎉 Your ${prev.name} is complete! Welcome to the ${B.name} ${B.icon}. Study tomorrow to ${plant} your first ${B.one} here.`;
    else if (n >= STORM - MISS_CLOUDS) msg = space ? `<b style="color:var(--bad)">🌫️ Space dust is gathering!</b> Missing another day will set off a supernova. Get ${GUST_RUN} right in a row in Learn to sweep the dust away.`
      : `<b style="color:var(--bad)">⛈️ A storm is brewing!</b> Missing another day will bring lightning. Get ${GUST_RUN} right in a row in Learn to blow clouds away.`;
    else if (fresh) msg = `Welcome to the ${B.name} ${B.icon}! Study today to ${plant} your first ${B.one} here.`;
    else if (studiedToday) msg = n ? `${space ? "⭐" : "🌱"} You ${planted} today's ${B.one}. Keep getting ${GUST_RUN} in a row in Learn to clear the ${space ? "dust" : "clouds"}.`
      : space ? ["✨ Clear space! Your stars have never shone brighter.", "🌌 Not a speck of dust. Your brain is the brightest star out here 🧠✨", "🚀 All clear, full thrusters. Keep that streak in orbit!"][state.today % 3]
      : [`☀️ Clear skies! You're on fire, so your ${B.name} doesn't have to be.`, `☀️ Not a cloud in sight. Hot streak, cool ${B.name} ${B.icon}`, "☀️ Clear skies. The only thing burning is your brain 🧠🔥"][state.today % 3];
    else msg = space ? `Study today to light a new star. Each missed day drifts in ${MISS_CLOUDS} dust clouds, and at ${STORM} a supernova makes your stars burn out! 💥`
      : `Study today to plant a new ${B.one}. Each missed day rolls in ${MISS_CLOUDS} storm clouds, and at ${STORM} lightning strikes! ⚡`;
    const { pets, bits: bonus } = bonusBits(items, B);
    if (state.fire && pets) msg += space ? ` Your ${pets === 1 ? "friend fled" : `${pets} friends fled`} the blast, but they'll come back once your stars are relit.`
      : ` Your ${pets === 1 ? "animal fled" : `${pets} animals fled`} the smoke, but they'll come back once it's out.`;
    const filled = Math.min(FILL, alive + (land.fruit || 0));
    const tip = `Fill this ${B.name} with ${FILL} to complete it and discover a new landscape: every study day ${space ? "lights a star" : `plants ${/^[aeiou]/.test(B.one) ? "an" : "a"} ${B.one}`}, and every ${B.prize[0]} you earn with answer streaks counts too. Nothing can be burnt${space ? " out" : ""} when it fills up.`;
    const bits = [`<span title="${tip}"><b>${B.icon} ${filled}/${FILL} filled</b></span>`, `${alive} ${alive === 1 ? B.one : B.many}`, ...bonus];
    if (burning) bits.push(space ? `💫 ${burning} burning out` : `🔥 ${burning} burning`);
    if (stumps) bits.push(space ? `🌑 ${stumps} burnt-out star${stumps === 1 ? "" : "s"}` : `🪵 ${stumps} stump${stumps === 1 ? "" : "s"}`);
    const xpNow = xpProgress(s.rewards || []);
    const goals = `<span class="xp-goal" title="Soak up sunshine with answer streaks in Learn and Match: 3 in a row +10, 5 in a row +20, 10 in a row +50, and every 10 after that pays more (20 → +75, 30 → +115, up to +${XP_MAX}). Every ${XP_PER_TREE} sunshine ${space ? "forms" : "grows"} ${/^[aeiou]/.test(B.prize[0]) ? "an" : "a"} ${B.prize[0]}, and every 3rd one brings ${space ? "a space friend" : "an animal"}. ${RARE_RUN} in a row: rare animal. ${LEGEND_RUN} in a row: legendary animal. Each landscape has its own. A card adds to your sunshine streak once every ${COOLDOWN_H} hours per mode, so repeat answers keep the streak going but don't add to it.">☀️ <span class="xp-bar"><span style="width:${(xpNow / XP_PER_TREE * 100).toFixed(1)}%"></span></span> ${xpNow}/${XP_PER_TREE} sunshine toward ${/^[aeiou]/.test(B.prize[0]) ? "an" : "a"} ${B.prize[0]} ⓘ</span>`;
    return `<div class="forest-cap"><span>${msg}</span><span class="muted">${bits.join(" · ")}</span></div>
      <div class="forest-cap forest-goals muted">${state.empty ? "" : cloudMeter(state.fire ? 0 : n, space)}${goals}</div>`;
  }

  /* ---- one-time animations */
  const seenKey = "al-forest-seen";
  const getSeen = () => { try { return JSON.parse(localStorage.getItem(seenKey)) || {}; } catch (e) { return {}; } };
  const setSeen = v => { try { localStorage.setItem(seenKey, JSON.stringify({ ...getSeen(), ...v })); } catch (e) {} };

  function lightning(svg, state) {
    const layer = svg.querySelector(".fx-layer");
    const target = state.trees.find(t => t.state === "burning");
    const tx = target ? placeTree(target).x : 400, ty = target ? placeTree(target).y - 40 : 180;
    svg.querySelectorAll(".tree.burning .flames").forEach(f => f.classList.add("hold"));
    const bolt = `M${tx + 30} 0 L${tx - 10} ${ty * 0.45} L${tx + 15} ${ty * 0.5} L${tx - 5} ${ty}`;
    // in space it's a supernova: a blinding flash and a shockwave rippling out from the star
    layer.innerHTML = BIOMES[state.biome]?.space
      ? `<rect class="flash" width="800" height="260" fill="#ffe6f4"/><circle class="nova" cx="${tx}" cy="${ty}" r="10" fill="#fff3c4"/>
        <circle class="nova ring" cx="${tx}" cy="${ty}" r="12" fill="none" stroke="#ff8a5a" stroke-width="2"/>`
      : `<rect class="flash" width="800" height="260" fill="#fff"/><path class="bolt" d="${bolt}" stroke="#fff6a8" stroke-width="5" fill="none" stroke-linejoin="round"/>`;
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
    const ghosts = out.map(t => { const p = placeTree(t); return `<g class="ghost-fire" transform="translate(${p.x} ${p.y}) scale(0.6)">${flames(BIOMES[t.biome]?.space)}</g>`; }).join("");
    layer.innerHTML = `<rect class="storm" width="800" height="260" fill="#2a3550"/>${ghosts}<g class="rain">${drops}</g>`;
    FX.tone([392, 330, 262], 0.2, "sine", 0.05);
    setTimeout(() => { layer.innerHTML = ""; done && done(); }, 3200);
  }

  /** Draw the selected landscape with its tabs and caption. */
  let viewK = null; // landscape picked in the tabs (null = the one being grown)
  function paint(el, s, state, opts = {}) {
    const last = state.lands.length - 1;
    const sel = viewK != null && viewK < last ? viewK : last;
    const land = state.lands[sel], B = BIOMES[land.biome];
    const all = owned.filter(r => r.kind === "tree" || r.kind === "animal");
    const items = all.map((r, i) => ({ r, i, k: landOf(r, state.lands) })).filter(x => x.k === sel);
    items.forEach((x, j) => (x.j = j));
    const title = el.closest(".panel")?.querySelector("h2");
    if (title) title.textContent = `${B.icon} Your streak ${B.name}`;
    const here = sel === last;
    const tools = arranging
      ? `<span class="muted arrange-hint">Drag anything to move it</span>
         <button type="button" class="btn btn-sm btn-ghost" data-arr="reset" title="Put everything in this ${B.name} back where it grew">↺ Reset layout</button>
         <button type="button" class="btn btn-sm btn-primary" data-arr="done">✓ Done</button>`
      : `<button type="button" class="btn btn-sm btn-ghost" data-arr="on" title="Move your ${B.many}, ${B.prize[2]} and ${B.space ? "space friends" : "animals"} around">✋ Arrange</button>`;
    el.innerHTML = `<div class="land-tools">${tabs(state, sel)}<span class="spacer"></span>${tools}</div>
      <div class="forest biome-${land.biome}">${scene(state, land, items, here && !arranging ? opts : {})}</div>
      ${here ? caption(state, s, items) : doneCaption(land, items)}`;
    el.querySelectorAll(".land-tab").forEach(b => b.addEventListener("click", () => { viewK = +b.dataset.land; paint(el, s, state); }));
    const svg = el.querySelector("svg");
    el.querySelector('[data-arr="on"]')?.addEventListener("click", () => { arranging = true; paint(el, s, state); });
    el.querySelector('[data-arr="done"]')?.addEventListener("click", () => { arranging = false; paint(el, s, state); });
    el.querySelector('[data-arr="reset"]')?.addEventListener("click", () => {
      for (const k of Object.keys(layout)) if (k.startsWith(`${land.k}:`)) delete layout[k];
      saveLayout(); paint(el, s, state);
    });
    if (arranging) enableDrag(svg, () => paint(el, s, state));
    return svg;
  }

  /* ---- Arrange mode: drag trees, fruit trees and animals around */
  let arranging = false, layoutTimer = null;
  function saveLayout() {
    clearTimeout(layoutTimer);
    layoutTimer = setTimeout(() => {
      const snapshot = { ...layout };
      queue = queue.then(() => App.api("PUT", "api/layout", { layout: snapshot })).catch(e => App.fail(e));
    }, 300);
  }
  function enableDrag(svg, repaint) {
    svg.classList.add("arranging");
    const toSvg = e => { const p = svg.createSVGPoint(); p.x = e.clientX; p.y = e.clientY; return p.matrixTransform(svg.getScreenCTM().inverse()); };
    let drag = null;
    svg.addEventListener("pointerdown", e => {
      const g = e.target.closest("[data-key]");
      if (!g || !svg.contains(g) || e.button > 0) return;
      e.preventDefault();
      const m = /translate\(([-\d.]+)[ ,]+([-\d.]+)\)(.*)/.exec(g.getAttribute("transform") || "");
      if (!m) return;
      const at = toSvg(e), x = +m[1], y = +m[2];
      drag = { g, x, y, x0: x, y0: y, dx: at.x - x, dy: at.y - y, rest: m[3], range: yRange(g.dataset.kind, BIOMES[g.dataset.biome] || BIOMES[FIRST]) };
      g.parentNode.appendChild(g); // lift it above its neighbours while it moves
      g.classList.add("dragging");
      try { svg.setPointerCapture(e.pointerId); } catch (err) {} // keep getting moves even off the svg
    });
    svg.addEventListener("pointermove", e => {
      if (!drag) return;
      const at = toSvg(e);
      drag.x = Math.max(15, Math.min(785, at.x - drag.dx));
      drag.y = Math.max(drag.range[0], Math.min(drag.range[1], at.y - drag.dy));
      drag.g.setAttribute("transform", `translate(${drag.x.toFixed(1)} ${drag.y.toFixed(1)})${drag.rest}`);
    });
    const drop = () => {
      if (!drag) return;
      const d = drag; drag = null;
      d.g.classList.remove("dragging");
      if (Math.abs(d.x - d.x0) + Math.abs(d.y - d.y0) < 1) return;
      layout[d.g.dataset.key] = [Math.round(d.x * 10) / 10, Math.round(d.y * 10) / 10];
      saveLayout();
      repaint(); // re-sort what stands in front of what, and resize for the new depth
    };
    svg.addEventListener("pointerup", drop);
    svg.addEventListener("pointercancel", drop);
  }

  /** Draw the landscape into `el` from home-page stats, playing any new event once. */
  function render(el, s) {
    arranging = false; // coming back to the home page always starts locked
    useStats(s);
    const state = weather || compute(s.days || {}, s.todayDate, owned);
    const seen = getSeen();
    const ev = state.lastEvent;
    const isNew = ev && (seen.day !== ev.day || seen.type !== ev.type);
    if (isNew && ev.type === "complete") viewK = null;
    const planted = ev && ev.day === state.today && (ev.type === "plant" || ev.type === "rain");
    const newest = planted ? state.trees.filter(t => t.state === "alive").sort((a, b) => b.planted - a.planted)[0] : null;
    const rewards = owned.filter(r => r.kind === "tree" || r.kind === "animal");
    const seenN = Math.min(seen.rewards ?? rewards.length, rewards.length);
    const cloudsBefore = isNew && ev.type === "lightning" ? state.clouds : Math.min(seen.clouds ?? state.clouds, STORM + MISS_CLOUDS);
    setSeen({ rewards: rewards.length, clouds: state.clouds });
    const svg = paint(el, s, state, { newId: isNew && newest ? newest.id : null, freshFrom: seenN, cloudsBefore });
    if (isNew) {
      setSeen({ day: ev.day, type: ev.type });
      const viewingNow = viewK == null || viewK >= state.lands.length - 1;
      if (ev.type === "lightning" && viewingNow) setTimeout(() => lightning(svg, state), 400);
      if (ev.type === "rain" && viewingNow) setTimeout(() => rain(svg, state), 400);
      if (ev.type === "complete") {
        const from = BIOMES[ev.from], to = BIOMES[ev.to];
        setTimeout(() => FX.celebrate(`${from.icon} ${cap(from.name)} complete!`, `Studying every day and answer streaks filled it up. A new landscape appeared: the ${to.name} ${to.icon}`), 500);
      }
    }
  }

  /** True while the landscape is burning (used to celebrate the rain when studying resumes). */
  const isBurning = s => s && s.todayDate ? compute(s.days || {}, s.todayDate, s.rewards || []).fire : false;

  /** The landscape being grown right now, from home-page stats. */
  const biomeNow = s => s && s.todayDate ? compute(s.days || {}, s.todayDate, s.rewards || []).biome : FIRST;

  return { compute, render, isBurning, biomeNow, earn, counts, rewardsFor, xpFor, biomeAt, BIOMES, RULES: { FILL, STORM, MISS_CLOUDS, GUST_RUN, XP_PER_TREE, XP_MAX, RARE_RUN, LEGEND_RUN, COOLDOWN_H } };
})();
