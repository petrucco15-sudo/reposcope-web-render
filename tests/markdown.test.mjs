import test from "node:test";
import assert from "node:assert/strict";
import { renderMarkdown, renderReadmeMarkdown } from "../public/markdown.mjs";

test("render formatting as DOM nodes, keep model HTML and code inert",t=>{
  const tags=[];
  const make=tag=>{tags.push(tag);return {tag,children:[],append(child){this.children.push(child)},replaceChildren(){this.children=[]}}};
  globalThis.document={createElement:make};
  t.after(()=>delete globalThis.document);
  const root=make("article");
  renderMarkdown(root,"## Заголовок\n- **Проверка**\n- \x60file.js\x60\n\x60\x60\x60js\n  if (a < b) {}\n\x60\x60\x60\n<img src='x'>\n| A | B |\n| --- | --- |\n| 1 | 2 |");
  assert.deepEqual(tags.slice(0,9),["article","h3","ul","li","strong","li","code","pre","code"]);
  assert.equal(root.children[2].children[0].textContent,"  if (a < b) {}");
  assert.equal(root.children[3].children[0],"<img src='x'>");
  assert(!tags.includes("img"));
  assert(tags.includes("table"));
});

test("renderReadmeMarkdown supports GFM links, badges without img, task lists and strips HTML safely", t => {
  const tags = [];
  const make = tag => {
    tags.push(tag);
    return {
      tag,
      children: [],
      attrs: {},
      append(child) { this.children.push(child); },
      replaceChildren(...nodes) { this.children = nodes; },
      setAttribute(k, v) { this.attrs[k] = v; },
    };
  };
  globalThis.document = { createElement: make };
  t.after(() => delete globalThis.document);
  const root = make("article");
  const md = [
    "<!-- comment -->",
    "# My Project",
    "[![CI](https://img.shields.io/badge/ci-ok-green)](https://github.com/acme/demo/actions)",
    "~~old~~ and [Docs](docs/guide.md) and [Evil](javascript:alert(1))",
    "- [x] Done item",
    "- [ ] Open item",
    "```js",
    "console.log('hi');",
    "```",
  ].join("\n");
  renderReadmeMarkdown(root, md, { fullName: "acme/demo", branch: "main" });
  assert(!tags.includes("img"), "must never emit <img> tags");
  assert(tags.includes("h2"));
  assert(tags.includes("del"));
  assert(tags.includes("pre"));
  const anchors = [];
  const walk = n => {
    if (!n || typeof n === "string") return;
    if (n.tag === "a") anchors.push(n);
    for (const c of n.children || []) walk(c);
  };
  walk(root);
  assert(anchors.some(a => a.href === "https://github.com/acme/demo/actions" && a.className === "readme-badge"));
  assert(anchors.some(a => a.href === "https://github.com/acme/demo/blob/main/docs/guide.md"));
  assert(!anchors.some(a => String(a.href).startsWith("javascript:")));
});
