/**
 * Themes: how the page looks, kept apart from how it works. A theme is one
 * CSS file in packages/web/themes/ that sets the tokens below (colours,
 * fonts, corners, depth); the page's own styles use nothing else. Add a file
 * and it's offered in the page's Appearance settings. See themes/README.md.
 */
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";

export const THEMES_DIR = join(import.meta.dir, "..", "themes");
export const DEFAULT_THEME = "warm";

/**
 * Every token a theme sets. Colours use light-dark(light, dark), so one
 * theme covers both modes and the person's choice (or their system's)
 * picks between them. A test checks every theme sets all of these and the
 * page's styles use only these.
 */
export const THEME_TOKENS = [
  // Surfaces
  "--bg", // the page
  "--surface", // cards, inputs
  "--sunken", // the sidebar, quiet panels
  "--border", // dividers; decoration only
  "--border-strong", // control borders: at least 3:1 against --surface
  // Text
  "--fg", // body text: at least 4.5:1 on --bg, --surface and --sunken
  "--muted", // secondary text: at least 4.5:1 on the same
  // The one accent: links, the main button, where you are
  "--accent",
  "--accent-fg", // text on --accent
  "--accent-soft", // a tint behind the current item; --accent text on it at least 4.5:1
  "--focus", // the focus ring: at least 3:1 against --surface and --bg
  // The sidebar, which can be dark in both modes
  "--side",
  "--side-2", // the current item and the who card on it
  "--side-fg", // at least 4.5:1 on --side and --side-2
  "--side-muted", // at least 4.5:1 on the same
  "--side-accent", // where you are, links: at least 4.5:1 on the same
  "--side-focus", // the focus ring on the sidebar: at least 3:1 on --side
  // The next-step banner: a gradient from --hero-a to --hero-b
  "--hero-a",
  "--hero-b",
  "--hero-fg", // text on both ends: at least 4.5:1
  // Labels, each a background and its text (at least 4.5:1)
  "--neutral-bg",
  "--neutral-fg",
  "--info-bg",
  "--info-fg",
  "--good-bg",
  "--good-fg",
  "--caution-bg",
  "--caution-fg",
  // Notices
  "--warn-bg",
  "--warn-border",
  "--error", // error text and borders: at least 4.5:1 on --surface
  "--danger", // a button that undoes or goes back
  "--danger-fg",
  // Diffs
  "--add",
  "--del",
  // Type
  "--font-body",
  "--font-display", // page titles
  "--font-mono",
  // Shape
  "--radius-sm", // buttons, inputs
  "--radius", // cards
  "--radius-lg", // large panels
  "--shadow", // raised things (the current step, dialogs); "none" is fine
] as const;

export interface ThemeInfo {
  id: string;
  name: string;
  about: string;
}

const ID = /^[a-z0-9][a-z0-9-]*$/;

/** A theme's name and line about it, from the `name:` and `about:` lines in its first comment. */
export function themeInfo(id: string, css: string): ThemeInfo {
  const head = /\/\*([\s\S]*?)\*\//.exec(css)?.[1] ?? "";
  const field = (key: string) => new RegExp(`^\\s*\\*?\\s*${key}:\\s*(.+)$`, "m").exec(head)?.[1]?.trim();
  return { id, name: field("name") ?? id, about: field("about") ?? "" };
}

/** The themes there are, the default first. */
export async function listThemes(dir = THEMES_DIR): Promise<ThemeInfo[]> {
  const files = (await readdir(dir).catch(() => [] as string[])).filter((f) => f.endsWith(".css") && ID.test(f.slice(0, -4)));
  const themes = await Promise.all(files.map(async (f) => themeInfo(f.slice(0, -4), await readFile(join(dir, f), "utf8"))));
  return themes.sort((a, b) => (a.id === DEFAULT_THEME ? -1 : b.id === DEFAULT_THEME ? 1 : a.name.localeCompare(b.name)));
}

/** A theme's CSS, only for a name that's a file in the themes folder. */
export async function themeCss(id: string, dir = THEMES_DIR): Promise<string | undefined> {
  if (!ID.test(id)) return undefined;
  return readFile(join(dir, `${id}.css`), "utf8").catch(() => undefined);
}
