import { describe, expect, test } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { listThemes, THEME_TOKENS, THEMES_DIR, themeCss, themeInfo } from "../src/themes.ts";

const STYLES = join(import.meta.dir, "..", "src", "styles");
const themeFiles = readdirSync(THEMES_DIR).filter((f) => f.endsWith(".css"));
const defined = (css: string) => new Set([...css.matchAll(/(--[a-z0-9-]+)\s*:/g)].map((m) => m[1]!));

describe("the theme contract", () => {
  test.each(themeFiles)("%s sets every token, with a name", (file) => {
    const css = readFileSync(join(THEMES_DIR, file), "utf8");
    const set = defined(css);
    expect(THEME_TOKENS.filter((t) => !set.has(t))).toEqual([]);
    expect(themeInfo(file.slice(0, -4), css).name).not.toBe(file.slice(0, -4));
  });

  test.each(themeFiles)("%s loads nothing from elsewhere", (file) => {
    const css = readFileSync(join(THEMES_DIR, file), "utf8");
    expect(css).not.toMatch(/@import|url\(/);
  });

  test("the page's own styles use only theme tokens, so any theme that sets them looks finished", () => {
    const tokens = new Set<string>(THEME_TOKENS);
    for (const file of readdirSync(STYLES)) {
      const css = readFileSync(join(STYLES, file), "utf8");
      const local = defined(css);
      const used = [...css.matchAll(/var\((--[a-z0-9-]+)/g)].map((m) => m[1]!);
      expect({ file, unknown: used.filter((u) => !tokens.has(u) && !local.has(u)) }).toEqual({ file, unknown: [] });
    }
  });

  test("the page's own styles set no colours of their own, apart from the dialog's backdrop", () => {
    for (const file of readdirSync(STYLES)) {
      const css = readFileSync(join(STYLES, file), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
      const colours = [...css.matchAll(/#[0-9a-fA-F]{3,8}\b|\b(?:rgb|hsl)a?\([^)]*\)/g)].map((m) => m[0]).filter((c) => c !== "rgb(0 0 0 / 0.45)");
      expect({ file, colours }).toEqual({ file, colours: [] });
    }
  });
});

describe("adding a theme", () => {
  test("a new file is listed by its name and served; a bad file name is ignored", async () => {
    const dir = mkdtempSync(join(tmpdir(), "ojs-themes-"));
    try {
      writeFileSync(join(dir, "warm.css"), "/*\n * name: Warm\n */\n:root{}");
      writeFileSync(join(dir, "harbour.css"), "/*\n * name: Harbour\n * about: Cool greys and a navy accent.\n */\n:root{}");
      writeFileSync(join(dir, "Bad Name.css"), ":root{}");
      expect(await listThemes(dir)).toEqual([
        { id: "warm", name: "Warm", about: "" },
        { id: "harbour", name: "Harbour", about: "Cool greys and a navy accent." },
      ]);
      expect(await themeCss("harbour", dir)).toContain("Harbour");
      expect(await themeCss("../warm", dir)).toBeUndefined();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
