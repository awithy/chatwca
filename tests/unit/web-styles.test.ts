import { existsSync, readFileSync, readdirSync } from "node:fs";

import { describe, expect, it } from "vitest";

const stylesDirectory = new URL("../../src/web/src/styles/", import.meta.url);
const read = (url: URL): string => readFileSync(url, "utf8");
const tokens = read(new URL("tokens.css", stylesDirectory));
const styleSheets = new Map<string, string>(
  readdirSync(stylesDirectory)
    .filter((name) => name.endsWith(".css"))
    .map((name): [string, string] => [`styles/${name}`, read(new URL(name, stylesDirectory))]),
);
const allCss = [...styleSheets.values()].join("\n");

/** Resolves a token to an opaque #rrggbb, following var() aliases. */
function paletteColor(name: string, seen = new Set<string>()): string {
  if (seen.has(name)) throw new Error(`Circular token --${name}`);
  seen.add(name);
  const match = new RegExp(`--${name}:\\s*([^;]+);`).exec(tokens);
  const value = match?.[1]?.trim();
  if (value === undefined) throw new Error(`Missing token --${name}`);
  const alias = /^var\(--([a-z0-9-]+)\)$/.exec(value);
  if (alias?.[1] !== undefined) return paletteColor(alias[1], seen);
  if (!/^#[0-9a-fA-F]{6}$/.test(value)) throw new Error(`Token --${name} is not an opaque colour: ${value}`);
  return value;
}

/** Composites a translucent #rrggbbaa token over an opaque one. */
function overlay(name: string, under: string): string {
  const value = new RegExp(`--${name}:\\s*(#[0-9a-fA-F]{8});`).exec(tokens)?.[1];
  if (value === undefined) throw new Error(`Token --${name} is not a translucent colour`);
  const alpha = Number.parseInt(value.slice(7, 9), 16) / 255;
  const base = paletteColor(under);
  const channel = (offset: number): string => {
    const top = Number.parseInt(value.slice(offset, offset + 2), 16);
    const bottom = Number.parseInt(base.slice(offset, offset + 2), 16);
    return Math.round((top * alpha) + (bottom * (1 - alpha))).toString(16).padStart(2, "0");
  };
  return `#${channel(1)}${channel(3)}${channel(5)}`;
}

function relativeLuminance(hex: string): number {
  const channels = hex.slice(1).match(/../g);
  if (channels === null) throw new Error(`Invalid color ${hex}`);
  const [red = 0, green = 0, blue = 0] = channels.map((channel) => {
    const value = Number.parseInt(channel, 16) / 255;
    return value <= 0.04045
      ? value / 12.92
      : ((value + 0.055) / 1.055) ** 2.4;
  });
  return (0.2126 * red) + (0.7152 * green) + (0.0722 * blue);
}

function contrast(foreground: string, background: string): number {
  const light = Math.max(relativeLuminance(foreground), relativeLuminance(background));
  const dark = Math.min(relativeLuminance(foreground), relativeLuminance(background));
  return (light + 0.05) / (dark + 0.05);
}

function expectContrast(
  foreground: string,
  background: string,
  minimum: number,
): void {
  expect(
    contrast(paletteColor(foreground), paletteColor(background)),
    `${foreground} on ${background}`,
  ).toBeGreaterThanOrEqual(minimum);
}

describe("dark-only web design system", () => {
  it("keeps primary text and interactive controls at WCAG AA contrast", () => {
    expectContrast("text", "background", 4.5);
    expectContrast("text", "surface-hover", 4.5);
    expectContrast("muted", "surface", 4.5);
    expectContrast("muted", "surface-raised", 4.5);
    expectContrast("faint", "surface-hover", 4.5);
    // Selected rows sit on translucent --accent-subtle; their metadata uses --muted.
    for (const surface of ["surface", "surface-raised"]) {
      expect(contrast(paletteColor("muted"), overlay("accent-subtle", surface)), `muted on accent-subtle over ${surface}`)
        .toBeGreaterThanOrEqual(4.5);
    }
    expectContrast("on-accent", "accent", 4.5);
    expectContrast("accent", "background", 4.5);
    for (const status of ["green", "amber", "red", "violet", "blue"]) {
      expectContrast(status, "surface", 4.5);
    }
    expectContrast("focus-outline", "background", 3);
  });

  it("provides readable code and diff colors", () => {
    for (const token of ["code-text", "code-muted", "code-keyword", "code-string", "code-number"]) {
      expectContrast(token, "code-bg", 4.5);
    }
    expectContrast("diff-add-text", "diff-add-bg", 4.5);
    expectContrast("diff-remove-text", "diff-remove-bg", 4.5);
    // Long code and tool output scroll inside a bounded box instead of stretching the timeline.
    expect(styleSheets.get("styles/markdown.css")).toMatch(/\bpre\s*\{[^}]*max-height:[^;}]+;[^}]*overflow: auto;/s);
    expect(styleSheets.get("styles/timeline.css")).toMatch(/\.tool-card-body pre\s*\{[^}]*max-height:[^;}]+;/s);
  });

  it("uses one palette, visible focus, and reduced motion without theme detection", () => {
    for (const [name, css] of styleSheets) {
      if (name === "styles/tokens.css") continue;
      expect(css, `${name} uses tokens, not colour literals`).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    }
    expect(tokens).toContain("color-scheme: dark;");
    expect(allCss).toContain(":focus-visible");
    expect(allCss).toContain("outline: 3px solid var(--focus-outline)");
    expect(allCss).toContain("@media (prefers-reduced-motion: reduce)");
    expect(allCss).not.toContain("prefers-color-scheme");
  });

  it("has no legacy stylesheet and resolves every custom property", () => {
    expect(existsSync(new URL("../../src/web/src/app.css", import.meta.url))).toBe(false);
    const defined = new Set([...allCss.matchAll(/(--[a-z0-9-]+)\s*:/g)].map((match) => match[1]));
    for (const [name, css] of styleSheets) {
      for (const [, property] of css.matchAll(/var\((--[a-z0-9-]+)/g)) {
        expect(defined.has(property), `${name} uses undefined ${property}`).toBe(true);
      }
    }
  });
});
