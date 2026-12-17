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
    for (const match of text.matchAll(/\x60([^\x60\n]+)\x60|\*\*([^*\n]+)\*\*|\*([^*\n]+)\*/g)) {
      if (match.index > offset) parent.append(text.slice(offset,match.index));
      add(parent,match[1] ? "code" : match[2] ? "strong" : "em",match[1] ?? match[2] ?? match[3]);
      offset = match.index + match[0].length;
    }
    if (offset < text.length) parent.append(text.slice(offset));
  }
  const lines = source.split(/\r?\n/);
  const cells = line => line.trim().replace(/^\||\|$/g,"").split("|").map(s=>s.trim());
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
    if (/^\x60{3}/.test(line)) {
      const block=[];
      while (++i<lines.length && !/^\s*\x60{3}\s*$/.test(lines[i])) block.push(lines[i]);
      add(add(root,"pre"),"code",block.join("\n"));
      continue;
    }
    if (line.includes("|") && lines[i+1]?.includes("|") && cells(lines[i+1]).every(s=>/^:?-{3,}:?$/.test(s))) {
      const table=add(add(root,"div"),"table");
      const row=(parent,tag,raw)=>{
        const tr=add(parent,"tr");
        for (const cell of cells(raw)) inline(add(tr,tag),cell);
      };
      row(add(table,"thead"),"th",line);
      const body=add(table,"tbody");
      i++;
      while(lines[i+1]?.includes("|")) row(body,"td",lines[++i]);
      continue;
    }
    const heading=/^(#{1,6})\s+(.+)/.exec(line);
    if (heading) inline(add(root,heading[1].length<=2?"h3":"h4"),heading[2]);
    else if (/^[-*_]{3,}$/.test(line)) add(root,"hr");
    else if (line.startsWith("> ")) inline(add(root,"blockquote"),line.slice(2));
    else inline(add(root,"p"),line);
  }
}
