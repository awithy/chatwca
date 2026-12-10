import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { MarkdownContent } from "../../src/web/src/components/MarkdownContent.js";

function render(text: string): string {
  return renderToStaticMarkup(createElement(MarkdownContent, { text }));
}

describe("MarkdownContent", () => {
  it("renders Markdown and GitHub-flavored tables, tasks, and strikethrough", () => {
    const html = render([
      "## Result",
      "",
      "| Name | State |",
      "| --- | --- |",
      "| build | **ready** |",
      "",
      "- [x] tested",
      "- ~~obsolete~~",
    ].join("\n"));

    expect(html).toContain("<h2>Result</h2>");
    expect(html).toContain("<table>");
    expect(html).toContain("<strong>ready</strong>");
    expect(html).toContain('type="checkbox"');
    expect(html).toContain("<del>obsolete</del>");
  });

  it("renders inline and display LaTeX with accessible MathML", () => {
    const inline = render(String.raw`For $x^2 + y^2$, apply the formula.`);
    expect(inline).toContain('<p>For <span class="katex">');
    expect(inline).toContain("<math");
    expect(inline).toContain('<annotation encoding="application/x-tex">x^2 + y^2</annotation>');
    expect(inline).not.toContain("katex-display");

    const display = render(["$$", String.raw`\frac{1}{2} + \sqrt{x}`, "$$"].join("\n"));
    expect(display).toContain('class="katex-display"');
    expect(display).toContain("<mfrac>");
    expect(display).toContain("<msqrt>");
    expect(display).not.toContain("Copy code");
  });

  it("renders math fences but leaves other code and escaped currency literal", () => {
    const html = render([
      "It costs \\$5 or \\$10. Use `$x^2$` in Markdown.",
      "",
      "```sh",
      "echo $x$",
      "```",
      "",
      "```math",
      "x^2",
      "```",
    ].join("\n"));

    expect(html).toContain("It costs $5 or $10. Use <code>$x^2$</code>");
    expect(html).toContain('<code class="language-sh">echo $x$');
    expect(html.match(/aria-label="Copy code"/g)).toHaveLength(1);
    expect(html.match(/class="katex-display"/g)).toHaveLength(1);
  });

  it("keeps partially streamed inline math readable and tolerates invalid TeX", () => {
    expect(render(String.raw`A partial $\frac{1}{`)).toContain(String.raw`<p>A partial $\frac{1}{</p>`);
    const invalid = render(String.raw`Invalid $\frac{1}{$ followed by prose.`);
    expect(invalid).toContain('class="katex-error"');
    expect(invalid).toContain(String.raw`>\frac{1}{</span> followed by prose.</p>`);
  });

  it("does not allow equations to add links or remote images", () => {
    const html = render(String.raw`$\href{https://example.test/link}{x}$ $\includegraphics{https://example.test/image.png}$`);

    expect(html).not.toContain("href=");
    expect(html).not.toContain("<img");
  });

  it("does not interpret raw HTML or unsafe link protocols", () => {
    const html = render([
      '<script data-secret="yes">alert(1)</script>',
      '<img src=x onerror="alert(2)">',
      "[unsafe](javascript:alert(3))",
    ].join("\n\n"));

    expect(html).not.toContain("<script");
    expect(html).not.toContain("<img");
    expect(html).not.toContain("javascript:");
    expect(html).not.toContain("onerror");
  });

  it("adds copy controls to fenced and indented blocks, but not inline code", () => {
    const html = render("Inline `code`.\n\n```ts\nconst x = 1;\n```\n\n    indented\n");

    expect(html.match(/aria-label="Copy code"/g)).toHaveLength(2);
    expect(html).toContain('<pre><code class="language-ts">const x = 1;\n</code></pre>');
    expect(html).toContain("<pre><code>indented\n</code></pre>");
    expect(render("Inline `code`.")).not.toContain("Copy code");
  });

  it("adds a copy control to an unfinished streaming code fence", () => {
    const html = render("```js\nconst partial =");
    expect(html).toContain('aria-label="Copy code"');
    expect(html).toContain("const partial =");
  });

  it("renders incomplete streamed Markdown as safe text", () => {
    const html = render("A partial **strong marker and `code");

    expect(html).toContain("A partial **strong marker and `code");
    expect(html).not.toContain("<strong>");
    expect(html).not.toContain("<code>");
  });
});
