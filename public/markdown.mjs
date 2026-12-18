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
      const row=(parent,tag,raw)=>{
        const tr=add(parent,"tr");
        for (const cell of cells(raw)) inline(add(tr,tag),cell);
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
