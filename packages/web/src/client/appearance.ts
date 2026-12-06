/**
 * How the page looks, kept in this browser: a theme (a file in
 * packages/web/themes/) and light, dark, or whatever the system says.
 */
export type Mode = "system" | "light" | "dark";

export interface Appearance {
  theme?: string;
  mode: Mode;
}

const KEY = "ojs.appearance";

export function savedAppearance(): Appearance {
  try {
    const a = JSON.parse(localStorage.getItem(KEY) ?? "null") as Partial<Appearance> | null;
    const mode = a?.mode === "light" || a?.mode === "dark" ? a.mode : "system";
    return { mode, ...(typeof a?.theme === "string" && /^[a-z0-9][a-z0-9-]*$/.test(a.theme) ? { theme: a.theme } : {}) };
  } catch {
    return { mode: "system" };
  }
}

/** Puts an appearance on the page: the theme's stylesheet, and light or dark on <html>. */
export function applyAppearance(a: Appearance, defaultTheme = "warm"): void {
  const root = document.documentElement;
  if (a.mode === "system") delete root.dataset.mode;
  else root.dataset.mode = a.mode;
  const link = document.getElementById("theme") as HTMLLinkElement | null;
  const href = `/themes/${a.theme ?? defaultTheme}.css`;
  if (link && link.getAttribute("href") !== href) link.setAttribute("href", href);
}

export function saveAppearance(a: Appearance): void {
  localStorage.setItem(KEY, JSON.stringify(a));
  applyAppearance(a);
}
