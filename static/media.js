/* Card images: shrink them so a whole question fits in the window, and click-to-zoom with pan.
   Anki cards often draw "pins" (arrows) as absolutely positioned images over a picture, so the
   picture + its pins are always resized / zoomed together as one block to keep the arrows on target. */
const Media = (() => {
  const MIN_H = innerWidth < 760 ? 110 : 140; // never shrink an image below this
  const GAP = 16;      // breathing room under the card
  let active = null;   // { card, opts } currently being kept in fit
  let resizeTimer = null;

  const isAbs = el => getComputedStyle(el).position === "absolute";

  /** The resizable unit for each main image: its positioned wrapper if pins sit on it, else the image itself. */
  function blocks(scope) {
    const out = [];
    for (const img of scope.querySelectorAll("img")) {
      if (isAbs(img) || img.closest("details:not([open])") || img.closest(".choice")) continue;
      const parent = img.parentElement;
      const hasPins = parent && parent !== scope && [...parent.children].some(c => c !== img && c.tagName === "IMG" && isAbs(c));
      const block = hasPins ? parent : img;
      if (!out.some(b => b.block === block)) out.push({ block, img });
    }
    return out;
  }

  const loaded = img => (img.complete && img.naturalWidth ? Promise.resolve() : new Promise(r => { img.onload = img.onerror = r; }));

  function setHeight(b, h) {
    const ratio = b.img.naturalWidth / Math.max(1, b.img.naturalHeight) || 1.4;
    if (b.block === b.img) {
      b.img.style.maxHeight = h + "px";
      b.img.style.maxWidth = "100%";
      b.img.style.width = "auto";
      b.img.style.height = "auto";
    } else {
      // the wrapper's width drives the picture's height; pins are %-positioned so they follow
      b.block.style.maxWidth = Math.max(MIN_H * ratio, h * ratio) + "px";
      b.block.style.marginLeft = b.block.style.marginRight = "auto";
    }
  }

  function clear(b) {
    b.img.style.maxHeight = b.img.style.width = b.img.style.height = "";
    b.block.style.maxWidth = "";
  }

  /** Make `card` fit in the window. opts.split: allow image-left / answers-right layout on wide screens. */
  async function fit(card, opts = {}) {
    active = { card, opts };
    attachZoom(card);
    const scope = card.querySelector(".q-prompt") || card;
    const bs = blocks(scope);
    if (!bs.length) { card.classList.remove("split"); return; }
    await Promise.all(bs.map(b => loaded(b.img)));
    if (!card.isConnected) return;
    card.classList.toggle("split", !!opts.split && card.clientWidth >= 820 && innerWidth >= 900);
    bs.forEach(clear);
    // shrink step by step until the bottom of the card (or a given element) is on screen
    const bottomEl = opts.bottom ? card.parentElement.querySelector(opts.bottom) || card : card;
    for (let i = 0; i < 4; i++) {
      const over = bottomEl.getBoundingClientRect().bottom + scrollY - (innerHeight - GAP);
      if (over <= 1) break;
      const cur = Math.max(...bs.map(b => b.block.getBoundingClientRect().height));
      const next = Math.max(MIN_H, cur - over / bs.length - 2);
      bs.forEach(b => setHeight(b, next));
      if (next === MIN_H) break;
    }
  }

  /** Shrink images inside a fixed-height, scrollable box (flashcard sides) until nothing overflows. */
  async function fitBox(box) {
    attachZoom(box);
    const bs = blocks(box);
    if (!bs.length) return;
    await Promise.all(bs.map(b => loaded(b.img)));
    bs.forEach(clear);
    for (let i = 0; i < 4; i++) {
      const over = box.scrollHeight - box.clientHeight;
      if (over <= 1) break;
      const cur = Math.max(...bs.map(b => b.block.getBoundingClientRect().height));
      const next = Math.max(MIN_H * 0.7, cur - over / bs.length - 2);
      bs.forEach(b => setHeight(b, next));
    }
  }

  addEventListener("resize", () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => active && active.card.isConnected && fit(active.card, active.opts), 150);
  });

  /* ---------------------------------------------------------------- zoom viewer */
  function attachZoom(scope) {
    for (const b of blocks(scope)) {
      if (b.block.dataset.zoomable) continue;
      b.block.dataset.zoomable = "1";
      b.block.classList.add("zoomable");
      b.block.title = "Click to zoom";
      b.block.addEventListener("click", e => { e.stopPropagation(); open(b); });
    }
  }

  function open(b) {
    const ratio = b.img.naturalWidth / Math.max(1, b.img.naturalHeight) || 1.4;
    const wrap = document.createElement("div");
    wrap.className = "zoom-wrap";
    wrap.innerHTML = `<div class="zoom-stage"></div>
      <div class="zoom-bar"><button data-z="out" title="Zoom out (-)">−</button><button data-z="reset" title="Fit (0)">Fit</button>
      <button data-z="in" title="Zoom in (+)">+</button><button data-z="close" title="Close (Esc)">✕</button></div>
      <div class="zoom-hint">Scroll or pinch to zoom · drag to move · Esc to close</div>`;
    const stage = wrap.querySelector(".zoom-stage");
    const clone = b.block.cloneNode(true);
    clone.removeAttribute("title");
    clone.classList.remove("zoomable");
    clone.style.maxWidth = "none";
    clone.style.maxHeight = "none";
    const host = document.createElement("div");
    // keep the note type's styling (pins need it): copy the card-content classes onto the host
    const cc = b.block.closest(".card-content");
    host.className = "zoom-content " + (cc ? cc.className : "");
    host.appendChild(clone);
    stage.appendChild(host);
    document.body.appendChild(wrap);

    const W = Math.min(innerWidth * 0.94, (innerHeight * 0.86) * ratio);
    host.style.width = W + "px";
    if (clone.tagName === "IMG") { clone.style.width = "100%"; clone.style.height = "auto"; }
    else clone.style.width = "100%";

    let scale = 1, tx = 0, ty = 0;
    const apply = () => { host.style.transform = `translate(${tx}px, ${ty}px) scale(${scale})`; };
    const zoomAt = (factor, cx = innerWidth / 2, cy = innerHeight / 2) => {
      const ns = Math.min(8, Math.max(1, scale * factor));
      const r = stage.getBoundingClientRect();
      const ox = cx - (r.left + r.width / 2), oy = cy - (r.top + r.height / 2);
      tx = ox - (ox - tx) * (ns / scale);
      ty = oy - (oy - ty) * (ns / scale);
      scale = ns;
      if (scale === 1) tx = ty = 0;
      apply();
    };
    apply();

    stage.addEventListener("wheel", e => { e.preventDefault(); zoomAt(e.deltaY < 0 ? 1.2 : 1 / 1.2, e.clientX, e.clientY); }, { passive: false });
    // drag to pan, pinch to zoom
    const pts = new Map();
    let pinch = null;
    stage.addEventListener("pointerdown", e => { stage.setPointerCapture(e.pointerId); pts.set(e.pointerId, { x: e.clientX, y: e.clientY }); });
    stage.addEventListener("pointermove", e => {
      if (!pts.has(e.pointerId)) return;
      const prev = pts.get(e.pointerId);
      pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (pts.size === 2) {
        const [a, c] = [...pts.values()];
        const dist = Math.hypot(a.x - c.x, a.y - c.y);
        if (pinch) zoomAt(dist / pinch, (a.x + c.x) / 2, (a.y + c.y) / 2);
        pinch = dist;
      } else if (scale > 1) {
        tx += e.clientX - prev.x; ty += e.clientY - prev.y; apply();
      }
    });
    const up = e => { pts.delete(e.pointerId); if (pts.size < 2) pinch = null; };
    stage.addEventListener("pointerup", up);
    stage.addEventListener("pointercancel", up);
    stage.addEventListener("dblclick", e => (scale > 1 ? (scale = 1, tx = ty = 0, apply()) : zoomAt(2.5, e.clientX, e.clientY)));

    const close = () => { wrap.remove(); document.removeEventListener("keydown", onKey, true); };
    const onKey = e => {
      if (e.key === "Escape") close();
      else if (e.key === "+" || e.key === "=") zoomAt(1.25);
      else if (e.key === "-") zoomAt(1 / 1.25);
      else if (e.key === "0") { scale = 1; tx = ty = 0; apply(); }
      else { e.stopPropagation(); return; } // don't let study shortcuts (1-4, Space) fire behind the viewer
      e.preventDefault(); e.stopPropagation();
    };
    document.addEventListener("keydown", onKey, true);
    // a click (not a drag) on the dark background closes
    let downAt = null;
    stage.addEventListener("pointerdown", e => (downAt = { x: e.clientX, y: e.clientY }));
    stage.addEventListener("click", e => {
      const still = downAt && Math.hypot(e.clientX - downAt.x, e.clientY - downAt.y) < 5;
      if (still && !host.contains(e.target)) close();
    });
    wrap.querySelector(".zoom-bar").addEventListener("click", e => {
      const z = e.target.dataset.z;
      if (z === "in") zoomAt(1.4); else if (z === "out") zoomAt(1 / 1.4);
      else if (z === "reset") { scale = 1; tx = ty = 0; apply(); } else if (z === "close") close();
    });
  }

  return { fit, fitBox, attachZoom };
})();
