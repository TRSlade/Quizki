/* Card rendering for the browser version: Anki's template language, cloze deletions,
   media links and note-type CSS scoping. Mirrors quizki/core.py (render_card, scope_css). */
"use strict";

const Render = (() => {
  const unescapeHtml = s => String(s)
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&");

  const mediaUrl = name => "media/" + encodeURIComponent(name);

  // Anki treats a field holding only whitespace, <br> and <div> tags as empty
  const isEmpty = s => /^(?:\s|&nbsp;|<\/?(?:br|div)\s*\/?>)*$/i.test(s || "");

  function stripHtml(s) {
    return unescapeHtml(String(s || "").replace(/<(br|div|p|li)[^>]*>/gi, " ").replace(/<(audio|script|style)[\s\S]*?<\/\1>/gi, "").replace(/<[^>]+>/g, ""));
  }

  function plain(s) { return stripHtml(s).replace(/\s+/g, " ").trim(); }

  /* ---------------------------------------------------------------- template parsing */
  const cache = new Map();
  function parse(tpl) {
    if (cache.has(tpl)) return cache.get(tpl);
    const root = { children: [] }, stack = [root];
    const re = /\{\{([\s\S]*?)\}\}/g;
    let last = 0, m;
    while ((m = re.exec(tpl))) {
      const top = stack[stack.length - 1];
      if (m.index > last) top.children.push({ text: tpl.slice(last, m.index) });
      const tag = m[1].trim();
      if (tag[0] === "#" || tag[0] === "^") {
        const node = { sec: tag.slice(1).trim(), inv: tag[0] === "^", children: [] };
        top.children.push(node);
        stack.push(node);
      } else if (tag[0] === "/") {
        if (stack.length > 1) stack.pop();
      } else if (tag[0] !== "!") {
        top.children.push({ field: tag });
      }
      last = re.lastIndex;
    }
    if (last < tpl.length) stack[stack.length - 1].children.push({ text: tpl.slice(last) });
    cache.set(tpl, root.children);
    return root.children;
  }

  /* ---------------------------------------------------------------- cloze */
  const CLOZE_RE = /\{\{c(\d+)::([\s\S]*?)(?:::([\s\S]*?))?\}\}/g;

  function clozeNumbers(text) {
    const out = new Set();
    for (const m of String(text || "").matchAll(CLOZE_RE)) out.add(+m[1]);
    return out;
  }

  function cloze(text, n, side) {
    return String(text || "").replace(CLOZE_RE, (all, num, body, hint) => {
      num = +num;
      if (num !== n) return `<span class="cloze-inactive" data-ordinal="${num}">${body}</span>`;
      if (side === "q") return `<span class="cloze" data-ordinal="${num}">[${hint ? hint : "..."}]</span>`;
      return `<span class="cloze" data-ordinal="${num}">${body}</span>`;
    });
  }

  function clozeOnly(text, n) {
    const out = [];
    for (const m of String(text || "").matchAll(CLOZE_RE)) if (+m[1] === n) out.push(m[2]);
    return out.join(", ");
  }

  /* ---------------------------------------------------------------- filters */
  function furigana(s, mode) {
    return String(s).replace(/ ?([^ >]+?)\[(.+?)\]/g, (m, base, reading) =>
      mode === "kana" ? reading : mode === "kanji" ? base : `<ruby><rb>${base}</rb><rt>${reading}</rt></ruby>`);
  }

  function applyFilters(value, filters, ctx, fieldName) {
    // filters apply right to left: the one next to the field name runs first
    for (let i = filters.length - 1; i >= 0; i--) {
      const f = filters[i].trim();
      const name = f.split(" ")[0];
      if (name === "text") value = stripHtml(value);
      else if (name === "cloze") value = ctx.ord != null ? cloze(value, ctx.ord + 1, ctx.side) : value;
      else if (name === "cloze-only") value = clozeOnly(value, ctx.ord + 1);
      else if (name === "type") {
        if (ctx.side === "q") value = "";
        else if (filters.includes("cloze")) { value = clozeOnly(ctx.fields[fieldName], ctx.ord + 1); break; }
      } else if (name === "hint") {
        value = isEmpty(value) ? "" : `<details class="hint"><summary>Show ${fieldName}</summary>${value}</details>`;
      } else if (name === "furigana" || name === "kana" || name === "kanji") value = furigana(value, name);
      else if (name === "tts") value = stripHtml(value);
      // unknown filters (add-ons) leave the value alone
    }
    return value;
  }

  function fieldValue(name, ctx) {
    switch (name) {
      case "FrontSide": return ctx.side === "a" ? ctx.frontSide || "" : "";
      case "Tags": return ctx.tags || "";
      case "Type": return ctx.typeName || "";
      case "Deck": return ctx.deck || "";
      case "Subdeck": return (ctx.deck || "").split("::").pop();
      case "Card": return ctx.cardName || "";
      case "CardFlag": return "";
    }
    return Object.prototype.hasOwnProperty.call(ctx.fields, name) ? ctx.fields[name] : null;
  }

  function renderNodes(nodes, ctx) {
    let out = "";
    for (const n of nodes) {
      if (n.text != null) out += n.text;
      else if (n.sec != null) {
        let v = fieldValue(n.sec, ctx);
        const full = v != null && !isEmpty(v);
        if (full !== n.inv) out += renderNodes(n.children, ctx);
      } else {
        const parts = n.field.split(":");
        const name = parts.pop().trim();
        const v = fieldValue(name, ctx);
        if (v == null) continue; // unknown field
        out += parts.length ? applyFilters(v, parts, ctx, name) : v;
      }
    }
    return out;
  }

  function renderTemplate(tpl, ctx) { return renderNodes(parse(tpl), ctx); }

  /* ---------------------------------------------------------------- html clean-up */
  function fixHtml(html) {
    html = html.replace(/\[sound:([^\]]+)\]/g, (m, f) => `<audio controls preload="none" src="${mediaUrl(unescapeHtml(f))}"></audio>`);
    html = html.replace(/(src|href)=(["'])(?![a-z][a-z0-9+.-]*:|\/|#)([^"']+)\2/gi,
      (m, attr, q, f) => `${attr}="${mediaUrl(unescapeHtml(f))}"`);
    html = html.replace(/<style[\s\S]*?<\/style>/gi, "");
    return html.trim();
  }

  /* ---------------------------------------------------------------- whole card */
  const ANSWER_EL_RE = /<(\w+)[^>]*\bid="?answer"?[^>]*>([\s\S]*?)<\/\1>/i;
  const CLOZE_SPAN_RE = /<span class="cloze"[^>]*>([\s\S]*?)<\/span>/gi;

  /** {question, answer, back, mid} - `back` is the answer without the question, for quiz modes. */
  function card(c, note, nt, deckName) {
    const isCloze = nt.type === 1;
    const tmpl = isCloze ? nt.tmpls[0] : nt.tmpls.find(t => t.ord === c.ord) || nt.tmpls[0];
    const fields = {};
    nt.flds.forEach((f, i) => (fields[f.name] = note.flds[i] ?? ""));
    const ctx = { fields, ord: c.ord, tags: note.tags.join(" "), typeName: nt.name, deck: deckName, cardName: tmpl.name };
    const qRaw = renderTemplate(tmpl.qfmt, { ...ctx, side: "q" });
    const aRaw = renderTemplate(tmpl.afmt, { ...ctx, side: "a", frontSide: qRaw });
    const q = fixHtml(qRaw), a = fixHtml(aRaw);

    let back = a;
    const hr = a.match(/<hr id="?answer"?>/i);
    if (hr) back = a.slice(hr.index + hr[0].length).trim();
    else {
      const clozes = [...aRaw.matchAll(CLOZE_SPAN_RE)].map(m => fixHtml(m[1]));
      const marked = a.match(ANSWER_EL_RE);
      if (clozes.length && isCloze) back = clozes.join(", ");
      else if (marked && plain(marked[2])) back = marked[2].trim();
      else if (a.startsWith(q)) back = a.slice(q.length).trim();
    }
    return { question: q, answer: a, back: back || a, mid: nt.id };
  }

  /** Template ords that produce a card for this note (Anki: the question side isn't empty). */
  function cardOrds(note, nt) {
    if (nt.type === 1) {
      const nums = new Set();
      note.flds.forEach(f => clozeNumbers(f).forEach(n => nums.add(n)));
      return [...nums].sort((a, b) => a - b).map(n => n - 1);
    }
    const fields = {};
    nt.flds.forEach((f, i) => (fields[f.name] = note.flds[i] ?? ""));
    const out = [];
    for (const t of nt.tmpls) {
      // a template makes a card when one of the fields it shows on the front is filled in
      const used = [...t.qfmt.matchAll(/\{\{([^#^/!][\s\S]*?)\}\}/g)].map(m => m[1].split(":").pop().trim());
      if (used.some(n => fields[n] != null && !isEmpty(fields[n]))) out.push(t.ord);
    }
    return out.length ? out : [nt.tmpls[0].ord];
  }

  /* ---------------------------------------------------------------- note type CSS */
  const DROP_ON_CARD = /^\s*(background(-color|-image)?|color|font(-family|-size)?|line-height|margin|padding|min-height|height|width|max-width)\s*:/i;
  const NIGHT = /^\.(nightMode|night_mode)(?![\w-])/;

  function scopeSelector(sel, scope) {
    sel = sel.trim();
    let s = sel.replace(/^(html|body|:root)(?![\w-])/, ".card");
    if (/\.card(?![\w-])/.test(s)) s = s.replace(/\.card(?![\w-])/g, scope);
    else if (NIGHT.test(s)) {
      const i = s.indexOf(" ");
      s = i < 0 ? scope + s : (scope + s.slice(0, i) + " " + s.slice(i + 1)).trim();
    } else s = `${scope} ${s}`;
    const esc = scope.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    s = s.replace(new RegExp("((?:\\.(?:nightMode|night_mode))+)\\s+" + esc, "g"), (m, g) => scope + g);
    const isWrapper = !!s && !/[\s>+~]/.test(s) && new RegExp(esc + "(?![\\w-])").test(s);
    return [s, isWrapper];
  }

  function splitTop(prelude) {
    const parts = [];
    let depth = 0, cur = "";
    for (const ch of prelude) {
      if (ch === "(") depth++;
      else if (ch === ")") depth--;
      if (ch === "," && depth === 0) { parts.push(cur); cur = ""; } else cur += ch;
    }
    parts.push(cur);
    return parts.filter(p => p.trim());
  }

  function scopeCss(css, scope) {
    css = css.replace(/\/\*[\s\S]*?\*\//g, "");
    const out = [];
    let i = 0;
    const n = css.length;
    while (i < n) {
      const brace = css.indexOf("{", i);
      if (brace < 0) break;
      const prelude = css.slice(i, brace).trim();
      let depth = 1, j = brace + 1;
      while (j < n && depth) { if (css[j] === "{") depth++; else if (css[j] === "}") depth--; j++; }
      const body = css.slice(brace + 1, j - 1);
      i = j;
      if (prelude.startsWith("@")) {
        if (/^@(media|supports|container|layer)\b/.test(prelude)) out.push(`${prelude}{${scopeCss(body, scope)}}`);
        else if (!prelude.startsWith("@import")) out.push(`${prelude}{${body}}`);
        continue;
      }
      for (const sel of splitTop(prelude)) {
        const [scoped, isWrapper] = scopeSelector(sel, scope);
        let decls = body;
        if (isWrapper) decls = body.split(";").filter(d => d.trim() && !DROP_ON_CARD.test(d)).join(";");
        if (decls.trim()) out.push(`${scoped}{${decls}}`);
      }
    }
    return out.join("\n");
  }

  /** CSS of every note type, scoped; `base` is the absolute URL media paths resolve against. */
  function notetypeCss(notetypes, base) {
    const out = [];
    for (const m of notetypes) {
      const css = (m.css || "").replace(/url\((["']?)(?!https?:|data:|\/)([^"')]+)\1\)/g, (all, q, f) => `url("${base}${mediaUrl(f)}")`);
      out.push(`/* ${m.name.replace(/\*\//g, "")} */\n` + scopeCss(css, `.nt-${m.id}`));
    }
    return out.join("\n");
  }

  return { card, cardOrds, plain, stripHtml, isEmpty, clozeNumbers, notetypeCss, scopeCss, renderTemplate, fixHtml };
})();

if (typeof module !== "undefined") module.exports = Render;
