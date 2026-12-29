import { test } from "bun:test";
import assert from "node:assert/strict";
import {
  decodeEntities,
  htmlToMarkdown,
  resolveResourceUrl,
} from "../lib/markdown.mjs";
import { renderInlineMarkdown, renderMarkdown } from "../web/markdown.js";

test("htmlToMarkdown converts PTA rich text, images, placeholders and code", () => {
  const html =
    '<p>第一段 &amp; 说明</p><p>答案：~@[](1)，再看图</p><img src="~/diagram.png" alt="示意图"><pre><code class="language-cpp">if (a &lt; b) {\n    return a;\n}</code></pre>';
  const md = htmlToMarkdown(html, { setId: "42", problemId: "p1" });
  assert.match(md, /第一段 & 说明/);
  assert.match(md, /答案：______/);
  assert.match(
    md,
    /!\[示意图\]\(https:\/\/pintia\.cn\/problem-sets\/42\/problems\/p1\/files\/diagram\.png\)/,
  );
  assert.match(md, /```cpp\nif \(a < b\) \{\n    return a;\n\}\n```/);
  assert.doesNotMatch(md, /<p>|<img|<pre/);
});

test("htmlToMarkdown handles tables, lists, inline code and emphasis", () => {
  const html =
    "<h2>示例</h2><ul><li>第一项</li><li>第二项 <code>a &lt; b</code></li></ul><table><tr><th>名字</th><th>分数</th></tr><tr><td>甲</td><td>10</td></tr></table><p><strong>粗体</strong>和<em>斜体</em></p>";
  const md = htmlToMarkdown(html);
  assert.match(md, /### 示例/);
  assert.match(md, /- 第一项/);
  assert.match(md, /`a < b`/);
  assert.match(md, /\| 名字 \| 分数 \|/);
  assert.match(md, /\| 甲 \| 10 \|/);
  assert.match(md, /\*\*粗体\*\*/);
  assert.match(md, /\*斜体\*/);
});

test("entities and resource URLs are resolved without touching ordinary URLs", () => {
  assert.equal(decodeEntities("a &lt; b &amp;&amp; c &gt; d &#33;"), "a < b && c > d !");
  assert.equal(
    resolveResourceUrl("~/x.png", { setId: "9", problemId: "7" }),
    "https://pintia.cn/problem-sets/9/problems/7/files/x.png",
  );
  assert.equal(resolveResourceUrl("https://example.com/a.png"), "https://example.com/a.png");
  assert.equal(resolveResourceUrl("//cdn.example.com/x.png"), "https://cdn.example.com/x.png");
});

test("htmlToMarkdown does not leave executable HTML in Markdown", () => {
  const md = htmlToMarkdown(
    '<script>alert(1)</script><p onclick="evil()">正文</p><img src="javascript:alert(1)" alt="坏图">',
  );
  assert.match(md, /正文/);
  assert.doesNotMatch(md, /<script|<p|onclick|javascript:/i);
});

test("browser Markdown renderer escapes raw HTML and rejects javascript links", () => {
  const html = renderMarkdown(
    "# 标题\n\n<img src=x onerror=alert(1)>\n\n[x](javascript:alert(1)) [ok](https://example.com/a)\n\n**粗体** 和 `a < b`",
  );
  assert.match(html, /<h1>标题<\/h1>/);
  assert.match(html, /&lt;img src=x onerror=alert\(1\)&gt;/);
  assert.match(html, /<a href="https:\/\/example\.com\/a"[^>]*>ok<\/a>/);
  assert.doesNotMatch(html, /href="javascript:/i);
  assert.match(html, /<strong>粗体<\/strong>/);
  assert.match(html, /<code>a &lt; b<\/code>/);
});

test("browser Markdown renderer handles fenced code, lists, tables and blockquotes", () => {
  const md = [
    "```cpp",
    "int main() { return 0; }",
    "```",
    "",
    "- one",
    "- two",
    "",
    "> 引用",
    "",
    "| A | B |",
    "| --- | --- |",
    "| 1 | 2 |",
  ].join("\n");
  const html = renderMarkdown(md);
  assert.match(html, /<pre><code>int main\(\) \{ return 0; \}<\/code><\/pre>/);
  assert.match(html, /<ul><li>one<\/li><li>two<\/li><\/ul>/);
  assert.match(html, /<blockquote><p>引用<\/p><\/blockquote>/);
  assert.match(html, /<table><thead><tr><th>A<\/th><th>B<\/th><\/tr><\/thead><tbody><tr><td>1<\/td><td>2<\/td><\/tr><\/tbody><\/table>/);
  assert.match(renderInlineMarkdown("hello **world**"), /hello <strong>world<\/strong>/);
});
