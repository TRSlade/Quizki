/* Move to another device: copies a full backup (decks, media, scheduling and Quizki progress) straight from one
   device to another. The sender shows a QR code + short code; the receiver scans it (it opens the web version at
   #/receive/CODE) or types the code. The two find each other through PeerJS's free public broker, then the backup
   goes device to device over WebRTC (encrypted; if a network blocks direct links, through PeerJS's relay).
   Nothing is stored online, so both devices must be open at the same time.
   It goes in two steps, because a phone that locks its screen drops the connection for good:
     1. progress (Learn, study days, landscapes) as a few KB of JSON: done in a second, before anything sleeps;
     2. only if the receiver asks, the full backup (decks, images, scheduling), which can take a while.
   Both screens are kept awake (Wake Lock) while the window is open, where the browser allows it. */
const Transfer = (() => {
  const { api, esc, modal, route, go } = App;
  const WEB_HOME = "https://trslade.github.io/Quizki/"; // where a scanned code opens when sent from the desktop app
  const isLocal = location.protocol === "file:" || /^(localhost|127(\.\d+){3}|\[::1\])$/.test(location.hostname);
  const HOME = isLocal ? WEB_HOME : location.origin + location.pathname;
  const WORDS = ["TREE", "STAR", "MOON", "LEAF", "FERN", "PINE", "COMET", "ORBIT", "CLOUD", "RIVER", "OCEAN", "CORAL",
    "MAPLE", "CEDAR", "BIRCH", "TULIP", "LOTUS", "ROCKET", "NOVA", "PEARL", "CACTUS", "PALM", "DUNE", "WAVE"];
  const CHUNK = 64 * 1024;
  const NET_HINT = "Some networks (like school or work Wi-Fi) block device-to-device connections. Try a phone hotspot or home Wi-Fi, or move your progress with a backup file instead.";
  const peerId = code => `quizki-xfer-${code.toLowerCase()}`;
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  /** "tree4821", "Tree 4821", "TREE-4821" → "TREE-4821" (null if it isn't a code) */
  const normalize = raw => { const m = /^([A-Za-z]{3,8})[\s-]*(\d{4})$/.exec(String(raw || "").trim()); return m ? `${m[1].toUpperCase()}-${m[2]}` : null; };

  // the libraries load only when someone actually moves their progress
  const loading = {};
  function load(src) {
    if (!loading[src]) loading[src] = new Promise((ok, no) => {
      const s = document.createElement("script");
      s.src = src; s.onload = ok;
      s.onerror = () => { delete loading[src]; s.remove(); no(new Error("Couldn't load the transfer tools. Check your internet connection.")); };
      document.head.appendChild(s);
    });
    return loading[src];
  }

  function peerMessage(e) {
    switch (e && e.type) {
      case "peer-unavailable": return "No device is sending with that code. Check the code, and that the other device is still showing it.";
      case "network": case "server-error": case "socket-error": case "socket-closed": return "Couldn't reach the connection service. Check your internet connection.";
      case "browser-incompatible": return "This browser can't make direct connections. Try Chrome, Edge, Safari or Firefox.";
      default: return (e && e.message) || "The connection failed.";
    }
  }

  const progressHtml = label => `<p><b>${label}</b> <span class="xfer-pct">0%</span></p><div class="xfer-bar"><span style="width:0%"></span></div>`;
  function setProgress(box, frac) {
    const pct = `${Math.floor(Math.min(1, frac) * 100)}%`;
    const bar = box.querySelector(".xfer-bar span"), t = box.querySelector(".xfer-pct");
    if (bar) bar.style.width = pct;
    if (t) t.textContent = pct;
  }
  const mb = n => `${(n / 1048576).toFixed(n < 10485760 ? 1 : 0)} MB`;

  /** Keep the screen on while a transfer window is open (a locked screen kills the connection). Returns a release(). */
  function stayAwake() {
    let lock = null, done = false;
    const grab = async () => {
      if (done || document.hidden || !("wakeLock" in navigator)) return;
      try { lock = await navigator.wakeLock.request("screen"); } catch (e) { lock = null; }
    };
    const onVis = () => { if (!document.hidden) grab(); }; // the browser drops the lock when the page is hidden
    document.addEventListener("visibilitychange", onVis);
    grab();
    return () => { done = true; document.removeEventListener("visibilitychange", onVis); try { lock && lock.release(); } catch (e) {} };
  }

  /* ---------------------------------------------------------------- sending */
  function send() {
    let peer = null, conn = null, closed = false, finished = false, progressSent = false, code = "", backup = null;
    const release = stayAwake();
    return modal(`<h2>📲 Send to another device</h2><div class="xfer" id="xBody"><p class="muted">Getting ready…</p></div>
      <div class="actions"><button class="btn" data-close>Close</button></div>`, async box => {
      const body = box.querySelector("#xBody");
      const show = html => { if (!closed) body.innerHTML = html; };
      const failWith = msg => {
        if (finished) return;
        show(`${progressSent ? `<p class="xfer-ok">✅ Your progress made it to the other device.</p>` : ""}
          <p class="xfer-err"><b>${esc(msg)}</b></p><p class="muted">${esc(NET_HINT)}</p>
          <p><a class="btn btn-sm" href="api/export">⬇ Download a backup instead</a></p>`);
      };
      try { await Promise.all([load("static/vendor/peerjs.min.js"), load("static/vendor/qrcode.js")]); }
      catch (e) { return failWith(e.message); }
      if (closed) return;
      // build the backup while the other device connects
      backup = fetch("api/export").then(r => { if (!r.ok) throw new Error("Couldn't prepare your backup."); return r.arrayBuffer(); });
      backup.catch(() => {});

      const showCode = () => {
        const qr = qrcode(0, "M");
        qr.addData(`${HOME}#/receive/${code}`);
        qr.make();
        show(`<div class="xfer-qr">${qr.createSvgTag({ cellSize: 4, margin: 2, scalable: true })}</div>
          <div class="xfer-code">${code}</div>
          <p class="muted">On the other device, <b>scan this with the camera</b>, or open Quizki → ⚙️ Settings →
          <b>Receive from another device</b> and type the code. Keep both screens on until it's done.</p>`);
      };
      const ask = c => {
        show(`<p><b>A device is ready to receive.</b> Send it your progress (Learn, your streak and your landscapes)?
          It can ask for your decks next.</p>
          <div class="row"><button class="btn btn-primary" id="xGo">Send it</button><button class="btn" id="xNo">That's not mine</button></div>`);
        body.querySelector("#xGo").onclick = () => sendProgress(c);
        body.querySelector("#xNo").onclick = () => { try { c.send({ t: "declined" }); } catch (e) {} setTimeout(() => c.close(), 300); conn = null; showCode(); };
      };
      // step 1: just the progress, a few KB, so it lands before either screen can lock
      const sendProgress = async c => {
        show(`<p class="muted">Sending your progress…</p>`);
        let data;
        try { data = await api("GET", "api/progress"); }
        catch (e) { try { c.send({ t: "fail", msg: e.message }); } catch (er) {} return failWith(e.message); }
        if (closed || !c.open) return;
        c.send({ t: "progress", data });
        backup.then(b => { try { c.open && c.send({ t: "size", size: b.byteLength }); } catch (e) {} }, () => {});
      };
      // step 2, only when the other device asks: the whole backup
      let transmitting = false;
      const transmit = async c => {
        if (transmitting) return; // either device can start it
        transmitting = true;
        show(progressHtml("Sending…"));
        let buf;
        try { buf = await backup; } catch (e) { try { c.send({ t: "fail", msg: e.message }); } catch (er) {} return failWith(e.message); }
        const total = buf.byteLength;
        c.send({ t: "meta", size: total });
        for (let off = 0; off < total; off += CHUNK) {
          if (closed || !c.open) return;
          // don't queue the whole backup in memory at once: wait for the channel to drain
          while (c.dataChannel && c.dataChannel.bufferedAmount > 2 * 1048576) { await sleep(40); if (closed || !c.open) return; }
          c.send({ t: "chunk", data: buf.slice(off, off + CHUNK) });
          setProgress(body, (off + CHUNK) / total);
        }
        c.send({ t: "end" });
        show(`<p><b>Sent ${mb(total)}.</b> Waiting for the other device to finish adding it…</p>`);
      };

      const open = (tries = 0) => {
        code = `${WORDS[Math.floor(Math.random() * WORDS.length)]}-${String(Math.floor(Math.random() * 10000)).padStart(4, "0")}`;
        peer = new Peer(peerId(code));
        peer.on("open", () => { if (!closed) showCode(); });
        peer.on("error", e => {
          if (e.type === "unavailable-id" && tries < 4) { peer.destroy(); return open(tries + 1); } // code taken: pick another
          if (!conn) failWith(peerMessage(e));
        });
        peer.on("connection", c => {
          if (conn) { c.on("open", () => { c.send({ t: "busy" }); setTimeout(() => c.close(), 300); }); return; }
          conn = c;
          c.on("open", () => ask(c));
          c.on("data", m => {
            if (m && m.t === "progress-ok") {
              progressSent = true;
              show(`<p class="xfer-ok">✅ <b>Progress sent!</b> Your streak, landscapes and Learn progress are on the other device.</p>
                <div class="row"><button class="btn btn-primary" id="xDecks">Send decks too<span id="xSize"></span></button></div>`);
              body.querySelector("#xDecks").onclick = () => transmit(c);
              backup.then(b => { const t = body.querySelector("#xSize"); if (t) t.textContent = ` (${mb(b.byteLength)})`; }, () => {});
            }
            if (m && m.t === "want-decks") transmit(c);
            if (m && m.t === "no-decks") { finished = true; show(`<p class="xfer-ok">✅ <b>Done!</b> Your progress is on the other device now.</p>`); }
            if (m && m.t === "ok") { finished = true; show(`<p class="xfer-ok">✅ <b>Done!</b> Your decks and progress are on the other device now.</p>`); }
            if (m && m.t === "fail") failWith(`The other device couldn't add it: ${m.msg || "unknown error"}`);
          });
          c.on("close", () => { if (conn === c && !finished) failWith("The other device disconnected."); });
        });
      };
      open();
    }).then(() => { closed = true; release(); try { peer && peer.destroy(); } catch (e) {} });
  }

  /* ---------------------------------------------------------------- receiving */
  function receive(prefill) {
    let peer = null, closed = false, finished = false, progressDone = false;
    const release = stayAwake();
    return modal(`<h2>📲 Receive from another device</h2><div class="xfer" id="xBody"></div>
      <div class="actions"><button class="btn" data-close>Close</button></div>`, box => {
      const body = box.querySelector("#xBody");
      const show = html => { if (!closed) body.innerHTML = html; };
      const failWith = (msg, hint = true) => {
        if (finished) return;
        show(`${progressDone ? `<p class="xfer-ok">✅ Your progress is saved on this device. To copy your decks, start again with a new code.</p>` : ""}
          <p class="xfer-err"><b>${esc(msg)}</b></p>${hint ? `<p class="muted">${esc(NET_HINT)}</p>` : ""}
          <div class="row"><button class="btn btn-sm" id="xAgain">Try another code</button></div>`);
        body.querySelector("#xAgain").onclick = () => { try { peer && peer.destroy(); } catch (e) {} peer = null; askCode(); };
      };

      const askCode = (bad = "") => {
        const ios = /iPhone|iPad|iPod/.test(navigator.userAgent);
        show(`<p class="muted">On the device that has your progress, open ⚙️ Settings → <b>Send to another device</b>.
          Scan its QR code with this device's camera, or type the code it shows:</p>
          <div class="row"><input class="input xfer-input" id="xCode" placeholder="TREE-4821" autocomplete="off" autocapitalize="characters" spellcheck="false">
          <button class="btn btn-primary" id="xJoin">Connect</button></div>
          ${bad ? `<p class="xfer-err">That doesn't look like a code. It's a word and 4 numbers, like TREE-4821.</p>` : ""}
          ${ios ? `<p class="muted" style="font-size:.9rem">If you use Quizki from your home screen, open it there and type the code: the camera opens Safari, which keeps its own separate copy.</p>` : ""}`);
        const input = body.querySelector("#xCode");
        const join = () => { const c = normalize(input.value); c ? connect(c) : askCode(input.value || " "); };
        body.querySelector("#xJoin").onclick = join;
        input.onkeydown = e => { if (e.key === "Enter") join(); };
        input.focus();
      };

      const connect = async code => {
        show(`<p class="muted">Connecting to <b>${code}</b>…</p>`);
        try { await load("static/vendor/peerjs.min.js"); } catch (e) { return failWith(e.message, false); }
        if (closed) return;
        let opened = false, size = 0, got = 0, parts = [], backupSize = 0;
        peer = new Peer();
        const timer = setTimeout(() => { if (!opened) failWith("Couldn't connect to the other device."); }, 25000);
        peer.on("error", e => { clearTimeout(timer); failWith(peerMessage(e), e.type !== "peer-unavailable"); });
        peer.on("open", () => {
          const c = peer.connect(peerId(code), { reliable: true });
          c.on("open", () => { opened = true; clearTimeout(timer); show(`<p>📶 Connected to <b>${code}</b>. Now tap <b>Send it</b> on the other device.</p>`); });
          c.on("close", () => { if (!finished && opened) failWith("The other device disconnected."); });
          c.on("data", async m => {
            if (!m || closed) return;
            if (m.t === "busy") return failWith("That device is already sending to someone else.", false);
            if (m.t === "declined") return failWith("The other device said no. Check that you typed the right code.", false);
            if (m.t === "fail") return failWith(`The other device couldn't send it: ${m.msg || "unknown error"}`, false);
            if (m.t === "size") { backupSize = m.size || 0; const s = body.querySelector("#xSize"); if (s) s.textContent = ` (${mb(backupSize)})`; return; }
            if (m.t === "progress") {
              show(`<p class="muted">Adding your progress…</p>`);
              let res;
              try { res = await api("POST", "api/progress", m.data); }
              catch (e) { try { c.send({ t: "fail", msg: e.message }); } catch (er) {} return failWith(`Couldn't add it here: ${e.message}`, false); }
              progressDone = true;
              try { c.send({ t: "progress-ok" }); } catch (e) {}
              App.refreshStats();
              show(`<p class="xfer-ok">✅ <b>Progress synced!</b> Your streak, landscapes and Learn progress are on this device.</p>
                <p>Copy your decks and images too?${res && res.learned === 0 && Object.keys((m.data && m.data.learn) || {}).length ? " Learn progress for decks this device doesn't have yet comes along with them." : ""}</p>
                <div class="row"><button class="btn btn-primary" id="xDecks">Copy my decks<span id="xSize">${backupSize ? ` (${mb(backupSize)})` : ""}</span></button>
                <button class="btn" id="xSkip">No thanks</button></div>
                <p class="muted" style="font-size:.9rem">Nothing here gets deleted: decks are added to what's already on this device.</p>`);
              body.querySelector("#xDecks").onclick = () => { if (size) return; try { c.send({ t: "want-decks" }); } catch (e) { return failWith("The other device disconnected."); } show(`<p class="muted">Asking for your decks…</p>`); };
              body.querySelector("#xSkip").onclick = () => {
                finished = true;
                try { c.send({ t: "no-decks" }); } catch (e) {}
                show(`<p class="xfer-ok">✅ <b>All done!</b> Your progress is on this device now.</p>`);
              };
              return;
            }
            if (m.t === "meta") { size = m.size || 0; got = 0; parts = []; show(progressHtml(`Receiving ${mb(size)}…`)); return; }
            if (m.t === "chunk") { parts.push(m.data); got += m.data.byteLength || 0; setProgress(body, size ? got / size : 0); return; }
            if (m.t === "end") {
              show(`<p><b>Adding everything to this device…</b> This can take a minute for big decks.</p>`);
              try {
                const fd = new FormData();
                fd.append("file", new File(parts, "Quizki transfer.apkg"));
                const res = await api("POST", "api/import", fd);
                parts = [];
                finished = true;
                try { c.send({ t: "ok" }); } catch (e) {}
                const decks = (res.decks || []).filter(d => d !== "Default");
                show(`<p class="xfer-ok">✅ <b>All done!</b> Your progress is on this device now.</p>
                  <p class="muted">${res.new || 0} new card${res.new === 1 ? "" : "s"}, ${res.updated || 0} updated${decks.length ? ` · ${decks.map(esc).join(", ")}` : ""}</p>`);
              } catch (e) {
                try { c.send({ t: "fail", msg: e.message }); } catch (er) {}
                failWith(`Couldn't add it here: ${e.message}`, false);
              }
            }
          });
        });
      };

      const code = normalize(prefill);
      code ? connect(code) : askCode();
    }).then(() => {
      closed = true;
      release();
      try { peer && peer.destroy(); } catch (e) {}
      if (finished || progressDone) { App.refreshStats(); location.hash === "#/" ? App.render() : go("/"); }
      else if (location.hash.startsWith("#/receive")) go("/");
    });
  }

  // a scanned QR code opens #/receive/CODE
  route("/receive/:code", async ({ code }) => {
    document.getElementById("view").insertAdjacentHTML("beforeend",
      `<div class="panel empty"><div class="emoji">📲</div><h2>Receiving from another device</h2><a class="btn" href="#/">Go home</a></div>`);
    receive(decodeURIComponent(code));
  });

  return { send, receive, normalize, load, HOME };
})();
