/**
 * A page as a browser shows it, for forms built with JavaScript: the Chrome,
 * Edge, Brave or Chromium already on this computer loads the page out of
 * sight, and hands back what it built. Nothing is downloaded or installed.
 *
 * It runs with a new, empty profile each time, deleted afterwards: none of the
 * person's sign-ins, cookies or history. It only looks: nothing is typed,
 * clicked or sent. It says it's an automated browser, as Chrome does by
 * itself, and it's never used on a site that turned ojs away.
 */
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { which } from "../detect.ts";

/** Loads a public page and gives back its HTML once its scripts have run. */
export type RenderPage = (url: string) => Promise<string>;

type Env = Record<string, string | undefined>;

const MAC = ["Google Chrome", "Microsoft Edge", "Brave Browser", "Chromium"];
const WINDOWS = ["Google\\Chrome\\Application\\chrome.exe", "Microsoft\\Edge\\Application\\msedge.exe", "BraveSoftware\\Brave-Browser\\Application\\brave.exe"];
const COMMANDS = ["google-chrome", "google-chrome-stable", "microsoft-edge", "brave-browser", "chromium", "chromium-browser"];

/** A Chrome-like browser on this computer, if there is one. */
export function findBrowser(env: Env, platform: string = process.platform, exists: (path: string) => boolean = existsSync): string | undefined {
  if (platform === "darwin") {
    const dirs = ["/Applications", ...(env.HOME ? [join(env.HOME, "Applications")] : [])];
    const app = MAC.flatMap((n) => dirs.map((d) => `${d}/${n}.app/Contents/MacOS/${n}`)).find(exists);
    if (app) return app;
  }
  if (platform === "win32") {
    const dirs = [env.PROGRAMFILES, env["PROGRAMFILES(X86)"], env.LOCALAPPDATA].filter((d) => d !== undefined);
    return WINDOWS.flatMap((n) => dirs.map((d) => `${d}\\${n}`)).find(exists);
  }
  return COMMANDS.map((c) => which(c, env)).find((x) => x !== undefined);
}

const TIMEOUT_MS = 40_000;
/** How long the page's own clock may run: enough for its scripts to ask for the form and draw it. */
const PAGE_MS = 15_000;

/** Loads pages with the browser on this computer, or undefined when there's none. */
export function browserRenderer(env: Env): RenderPage | undefined {
  const browser = findBrowser(env);
  if (!browser) return undefined;
  return async (url) => {
    const profile = await mkdtemp(join(tmpdir(), "ojs-browser-"));
    try {
      return await new Promise<string>((resolve, reject) => {
        const args = ["--headless", "--disable-gpu", "--no-first-run", "--no-default-browser-check", "--disable-extensions", "--disable-sync", "--mute-audio", `--user-data-dir=${profile}`, `--virtual-time-budget=${PAGE_MS}`, "--dump-dom", url];
        execFile(browser, args, { timeout: TIMEOUT_MS, killSignal: "SIGKILL", maxBuffer: 32 * 1024 * 1024, encoding: "utf8" }, (err, stdout) => {
          if (stdout.includes("</html>")) resolve(stdout);
          else reject(new Error(err?.killed ? "the page took too long to load in a browser" : "the browser couldn't load the page"));
        });
      });
    } finally {
      // The browser can hold its files for a moment after it ends.
      await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => {});
    }
  };
}
