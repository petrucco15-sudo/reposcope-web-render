// A deliberately small Markdown subset. Model output never becomes HTML, URLs or attributes.
export function renderMarkdown(root, source) {
  root.replaceChildren();
  const add = (parent, tag, value) => {
    const node = document.createElement(tag);
    if (value !== undefined) node.textContent = value;
    parent.append(node);
    return node;
  };
  function inline(parent, text) {
    let offset = 0;
    for (const match of text.matchAll(/\x60([^\x60\n]+)\x60|\*\*([^*\n]+)\*\*|\*(?!\s)([^*\n]+?)(?<!\s)\*/g)) {
      if (match.index > offset) parent.append(text.slice(offset,match.index));
      add(parent,match[1] ? "code" : match[2] ? "strong" : "em",match[1] ?? match[2] ?? match[3]);
      offset = match.index + match[0].length;
    }
    if (offset < text.length) parent.append(text.slice(offset));
  }
  const lines = String(source ?? "").split(/\r?\n/);
  const cells = line => line.trim().replace(/^\||\|$/g,"").split(/(?<!\\)\|/).map(s=>s.replace(/\\\|/g,"|").trim());
  let list, kind;
  for (let i=0; i<lines.length; i++) {
    const line=lines[i].trim();
    const item=/^([-*+]|\d+[.)])\s+(.+)/.exec(line);
    if (item) {
      const type=/^\d/.test(item[1]) ? "ol" : "ul";
      if (!list || kind!==type) { list=add(root,type); kind=type; }
      inline(add(list,"li"),item[2]);
      continue;
    }
    list=null;
    if (!line) continue;
    const fence = /^(\x60{3,}|~{3,})\s*([A-Za-z0-9_.+-]{1,24})?/.exec(line);
    if (fence) {
      const ch = fence[1][0];
      const len = fence[1].length;
      const closeRe = new RegExp("^\\s*" + (ch === "~" ? "~" : "\\x60") + "{" + len + ",}\\s*$");
      const block=[];
      while (++i<lines.length && !closeRe.test(lines[i])) block.push(lines[i]);
      const pre = add(root,"pre");
      if (fence[2] && pre.setAttribute) pre.setAttribute("data-lang", fence[2]);
      add(pre,"code",block.join("\n"));
      continue;
    }
    const sep = lines[i+1]?.includes("|") ? cells(lines[i+1]) : null;
    if (line.includes("|") && sep && sep.length > 0 && sep.every(s=>/^:?-{1,}:?$/.test(s))) {
      const table=add(add(root,"div"),"table");
      const headers=cells(line);
      const row=(parent,tag,raw)=>{
        const tr=add(parent,"tr");
        cells(raw).forEach((cell,k)=>{
          const node=add(tr,tag);
          // Column labels let narrow layouts show each row as a card.
          if (tag==="td" && headers[k] && node.setAttribute) node.setAttribute("data-label",headers[k].replace(/\*\*/g,""));
          inline(node,cell);
        });
      };
      row(add(table,"thead"),"th",line);
      const body=add(table,"tbody");
      i++;
      while(lines[i+1]?.trim() && lines[i+1].includes("|")) row(body,"td",lines[++i]);
      continue;
    }
    const heading=/^(#{1,6})\s+(.+)/.exec(line);
    if (heading) inline(add(root,heading[1].length<=2?"h3":"h4"),heading[2]);
    else if (/^[-*_]{3,}$/.test(line)) add(root,"hr");
    else if (/^>\s?(.*)$/.test(line)) inline(add(root,"blockquote"),line.replace(/^>\s?/,""));
    else inline(add(root,"p"),line);
  }
}

function mdSafeUrl(raw, meta = {}) {
  const value = String(raw ?? "").trim();
  if (!value || value.startsWith("#")) return null;
  if (/^(?:javascript|data|vbscript|file):/i.test(value)) return null;
  if (/^https?:\/\//i.test(value)) {
    try {
      const url = new URL(value);
      return url.protocol === "https:" || url.protocol === "http:" ? url.href : null;
    } catch { return null; }
  }
  if (meta?.fullName && /^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/.test(meta.fullName) && !value.includes(":")) {
    const clean = value.replace(/^\.?\//, "");
    const branch = encodeURIComponent(meta.branch || "HEAD");
    return `https://github.com/${meta.fullName}/blob/${branch}/${clean.split("/").map(encodeURIComponent).join("/")}`;
  }
  return null;
}

function mdCleanReadmeLine(line) {
  return line
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/?(?:div|p|center|picture|source|details|summary|span|a|img|h[1-6]|hr|table|thead|tbody|tr|th|td|align)\b[^>]*>/gi, "");
}

// Richer GitHub-Flavored Markdown renderer for repository READMEs.
// Strictly CSP-safe: zero innerHTML, zero external <img> tags, only https:/http: links.
export function renderReadmeMarkdown(root, source, meta = {}) {
  root.replaceChildren();
  const add = (parent, tag, value) => {
    const node = document.createElement(tag);
    if (value !== undefined) node.textContent = value;
    parent.append(node);
    return node;
  };
  const makeLink = (parent, label, rawUrl, cls = "") => {
    const href = mdSafeUrl(rawUrl, meta);
    if (!href) {
      if (cls) {
        const span = add(parent, "span", label);
        span.className = cls;
        return span;
      }
      parent.append(label);
      return null;
    }
    const a = add(parent, "a", label);
    a.href = href;
    if (cls) a.className = cls;
    a.setAttribute?.("target", "_blank");
    a.setAttribute?.("rel", "noopener noreferrer");
    return a;
  };
  const tokenRe = /\[\!\[([^\]]*)\]\(([^)\s]+)\)\]\(([^)\s]+)\)|\!\[([^\]]*)\]\(([^)\s]+)\)|\[([^\]]+)\]\(([^)\s]+)\)|`([^`\n]+)`|\*\*([^*\n]+)\*\*|~~([^~\n]+)~~|\*(?!\s)([^*\n]+?)(?<!\s)\*|(https?:\/\/[^\s<>)\]]+)/g;
  function inline(parent, text) {
    let offset = 0;
    for (const m of text.matchAll(tokenRe)) {
      if (m.index > offset) parent.append(text.slice(offset, m.index));
      if (m[3] !== undefined) {
        makeLink(parent, (m[1] || "Бейдж").trim(), m[3], "readme-badge");
      } else if (m[5] !== undefined) {
        makeLink(parent, (m[4] || "Изображение").trim(), m[5], "readme-badge");
      } else if (m[7] !== undefined) {
        makeLink(parent, m[6], m[7]);
      } else if (m[8] !== undefined) {
        add(parent, "code", m[8]);
      } else if (m[9] !== undefined) {
        inline(add(parent, "strong"), m[9]);
      } else if (m[10] !== undefined) {
        inline(add(parent, "del"), m[10]);
      } else if (m[11] !== undefined) {
        inline(add(parent, "em"), m[11]);
      } else if (m[12] !== undefined) {
        makeLink(parent, m[12], m[12]);
      }
      offset = m.index + m[0].length;
    }
    if (offset < text.length) parent.append(text.slice(offset));
  }
  const rawLines = String(source ?? "").split(/\r?\n/);
  const cells = line => line.trim().replace(/^\||\|$/g, "").split(/(?<!\\)\|/).map(s => s.replace(/\\\|/g, "|").trim());
  let list, kind;
  for (let i = 0; i < rawLines.length; i++) {
    const raw = rawLines[i];
    const trimmed = raw.trim();
    const fence = /^(`{3,}|~{3,})\s*([A-Za-z0-9_.+-]{1,24})?/.exec(trimmed);
    if (fence) {
      list = null;
      const ch = fence[1][0];
      const len = fence[1].length;
      const closeRe = new RegExp("^\\s*" + (ch === "~" ? "~" : "`") + "{" + len + ",}\\s*$");
      const block = [];
      while (++i < rawLines.length && !closeRe.test(rawLines[i])) block.push(rawLines[i]);
      const pre = add(root, "pre");
      if (fence[2] && pre.setAttribute) pre.setAttribute("data-lang", fence[2]);
      add(pre, "code", block.join("\n"));
      continue;
    }
    const cleaned = mdCleanReadmeLine(raw);
    const subLines = cleaned.split("\n");
    for (let s = 0; s < subLines.length; s++) {
      const line = subLines[s].trim();
      if (!line) { list = null; continue; }
      const task = /^[-*+]\s+\[([ xX])\]\s+(.+)/.exec(line);
      if (task) {
        if (!list || kind !== "ul") { list = add(root, "ul"); kind = "ul"; }
        const li = add(list, "li");
        li.className = "task-item";
        const checked = task[1].toLowerCase() === "x";
        li.setAttribute?.("data-checked", String(checked));
        const mark = add(li, "span", checked ? "✓" : "○");
        mark.className = "task-check";
        mark.setAttribute?.("aria-hidden", "true");
        inline(li, task[2]);
        continue;
      }
      const item = /^([-*+]|\d+[.)])\s+(.+)/.exec(line);
      if (item) {
        const type = /^\d/.test(item[1]) ? "ol" : "ul";
        if (!list || kind !== type) { list = add(root, type); kind = type; }
        inline(add(list, "li"), item[2]);
        continue;
      }
      list = null;
      const nextRaw = s === subLines.length - 1 ? rawLines[i + 1] : undefined;
      const sep = nextRaw?.includes("|") ? cells(nextRaw) : null;
      if (line.includes("|") && sep && sep.length > 0 && sep.every(c => /^:?-{1,}:?$/.test(c))) {
        const wrap = add(root, "div");
        wrap.className = "readme-table-wrap";
        const table = add(wrap, "table");
        const row = (parent, tag, r) => {
          const tr = add(parent, "tr");
          for (const cell of cells(r)) inline(add(tr, tag), cell);
        };
        row(add(table, "thead"), "th", line);
        const body = add(table, "tbody");
        i++;
        while (rawLines[i + 1]?.trim() && rawLines[i + 1].includes("|")) row(body, "td", rawLines[++i]);
        continue;
      }
      const heading = /^(#{1,6})\s+(.+)/.exec(line);
      if (heading) inline(add(root, heading[1].length === 1 ? "h2" : heading[1].length === 2 ? "h3" : "h4"), heading[2]);
      else if (/^[-*_]{3,}$/.test(line)) add(root, "hr");
      else if (/^>\s?(.*)$/.test(line)) inline(add(root, "blockquote"), line.replace(/^>\s?/, ""));
      else inline(add(root, "p"), line);
    }
  }
}
