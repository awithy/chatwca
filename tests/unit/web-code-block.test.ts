import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { codeLanguage } from "../../src/web/src/components/CodeBlock.js";
import { MarkdownContent } from "../../src/web/src/components/MarkdownContent.js";

const render = (text: string): string => renderToStaticMarkup(createElement(MarkdownContent, { text }));
const stripTags = (html: string): string => html.replace(/<[^>]+>/g, "");

describe("CodeBlock", () => {
  it("labels the block with the fence language, or nothing when unknown", () => {
    expect(render("```ts\nconst x = 1;\n```")).toContain('<span class="code-block-language">ts</span>');
    expect(render("    indented\n")).not.toContain("code-block-language");
    expect(codeLanguage("hljs language-python")).toBe("python");
    expect(codeLanguage("language-")).toBeUndefined();
    expect(codeLanguage(undefined)).toBeUndefined();
  });

  it("keeps an accessible copy button and an empty status region", () => {
    const html = render("```js\nx\n```");
    expect(html).toMatch(/<button type="button" class="[^"]*code-copy-button[^"]*" aria-label="Copy code">Copy<\/button>/);
    expect(html).toContain('<span class="code-copy-status" role="status"></span>');
  });

  it("splits diffs into classed lines without changing the text", () => {
    const diff = "--- a/x\n+++ b/x\n@@ -1,2 +1,2 @@\n keep\n-old & <gone>\n+new\n";
    const html = render(`\`\`\`diff\n${diff}\`\`\``);
    const pre = /<pre>([\s\S]*)<\/pre>/.exec(html)?.[1] ?? "";

    expect(pre.match(/class="diff-line diff-hunk"/g)).toHaveLength(3);
    expect(pre).toContain('<span class="diff-line diff-del">-old &amp; &lt;gone&gt;\n</span>');
    expect(pre).toContain('<span class="diff-line diff-add">+new\n</span>');
    expect(pre).toContain('<span class="diff-line"> keep\n</span>');
    expect(stripTags(pre).replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">")).toBe(diff);
  });

  it("leaves non-diff code untouched", () => {
    expect(render("```ts\n+a\n-b\n```")).toContain('<pre><code class="language-ts">+a\n-b\n</code></pre>');
  });
});
