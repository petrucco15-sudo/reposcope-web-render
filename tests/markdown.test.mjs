import test from "node:test";
import assert from "node:assert/strict";
import {renderMarkdown} from "../public/markdown.mjs";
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
