/**
 * A company's own website, read lightly: does it answer, does it name the
 * company, and does it link to a job board ojs can read? At most two pages:
 * the front page, and the careers page it links to. Code only, no AI.
 *
 * The address often comes from an AI, so it's treated as untrusted: only
 * ordinary public web addresses are opened, every redirect is checked the
 * same way, and what's read is only searched, never followed as instructions.
 * A site that turns us away is left alone: "couldn't check" never means the
 * company isn't real.
 */
import { companyNameKey } from "./companies.ts";
import type { SiteCheck } from "./searchcompanies.ts";
import type { BoardSource, FetchOptions } from "./source.ts";
import { USER_AGENT } from "./source.ts";

const TIMEOUT_MS = 10_000;
const MAX_CHARS = 1_000_000;
const MAX_REDIRECTS = 5;
/** Sites whose terms or sign-ins rule out reading them, wherever a careers link points. */
const NEVER = /(^|\.)(linkedin|indeed|glassdoor|facebook|instagram|x|twitter)\.[a-z.]+$/;

/** A public web address, tidied, or undefined: no IP addresses, local names, ports or sign-in details. */
export function publicWebsite(raw: string | null | undefined): string | undefined {
  const s = raw?.trim();
  if (!s || s.length > 500) return undefined;
  let u: URL;
  try {
    u = new URL(/^[a-z][a-z0-9+.-]*:/i.test(s) ? s : `https://${s}`);
  } catch {
    return undefined;
  }
  const host = u.hostname.toLowerCase();
  if (u.protocol !== "https:" && u.protocol !== "http:") return undefined;
  if (u.username || u.password || u.port) return undefined;
  // A name ending in letters: rules out IPv4 and [IPv6], and names with no dot ("localhost").
  if (!/^([a-z0-9-]+\.)+([a-z]{2,}|xn--[a-z0-9-]+)$/.test(host)) return undefined;
  if (/\.(local|localhost|internal|intranet|lan|home|corp|test|invalid|arpa)$/.test(host)) return undefined;
  return u.href;
}

interface Page {
  url: string;
  html: string;
}

/** One page, or undefined when it can't be read (blocked, gone, not a page, somewhere we don't go). */
async function readPage(start: string, opts: FetchOptions): Promise<Page | undefined> {
  const f = opts.fetch ?? fetch;
  const signal = AbortSignal.timeout(opts.timeoutMs ?? TIMEOUT_MS);
  let url = start;
  try {
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      const res = await f(url, { redirect: "manual", signal, headers: { accept: "text/html,*/*;q=0.5", "user-agent": USER_AGENT } });
      if (res.status >= 300 && res.status < 400) {
        await res.body?.cancel();
        const to = res.headers.get("location");
        const next = to ? publicWebsite(new URL(to, url).href) : undefined;
        if (!next || NEVER.test(new URL(next).hostname)) return undefined;
        url = next;
        continue;
      }
      if (!res.ok || !/html|^$/i.test(res.headers.get("content-type") ?? "")) {
        await res.body?.cancel();
        return undefined;
      }
      return { url, html: await textUpTo(res, MAX_CHARS) };
    }
  } catch {
    // Didn't answer, or answered with something that isn't a page.
  }
  return undefined;
}

async function textUpTo(res: Response, max: number): Promise<string> {
  const reader = res.body?.getReader();
  if (!reader) return "";
  const dec = new TextDecoder();
  let out = "";
  while (out.length < max) {
    const { done, value } = await reader.read();
    if (done) return out + dec.decode();
    out += dec.decode(value, { stream: true });
  }
  await reader.cancel();
  return out.slice(0, max);
}

const unescape = (s: string) => s.replace(/&amp;/gi, "&").trim();

/** Every address the page links to or loads (an embedded job board is a script), made whole. */
function linksOf(p: Page): string[] {
  const out = new Set<string>();
  for (const m of p.html.matchAll(/\b(?:href|src)\s*=\s*(?:"([^"]*)"|'([^']*)')/gi)) {
    try {
      const u = new URL(unescape(m[1] ?? m[2] ?? ""), p.url);
      if (u.protocol === "https:" || u.protocol === "http:") out.add(u.href);
    } catch {
      // Not an address.
    }
  }
  return [...out];
}

const CAREERS = /career|vacanc|\bjobs?\b|join-?(us|our)|work-?(with|for|at)-?|recruit|emploi|recrutement|carri[eè]re|karriere|stellen|werken-?bij|vacature|empleo|trabaj/i;

/** The page's link to the company's jobs, if it has one we'd open. */
function careersLink(links: string[]): string | undefined {
  return links.find((l) => {
    const u = new URL(l);
    if (/\.(css|js|png|jpe?g|svg|gif|webp|ico|pdf|woff2?|xml|json)$/i.test(u.pathname)) return false;
    return CAREERS.test(`${u.hostname.split(".")[0]} ${plainPath(u)}`) && !NEVER.test(u.hostname) && !!publicWebsite(l);
  });
}

/** The path as people read it; an address with broken escapes is left as it is. */
function plainPath(u: URL): string {
  try {
    return decodeURIComponent(u.pathname);
  } catch {
    return u.pathname;
  }
}

const squash = (s: string) => s.replace(/ /g, "");

/** Whether the page is the company's: its name in the words, or its name (or the longest word of it) in the address. */
function names(p: Page, name: string): boolean {
  const key = companyNameKey(name);
  if (!key) return false;
  const text = p.html.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi, " ").replace(/<title[^>]*>|<[^>]+>/g, " ").replace(/&amp;/gi, "&");
  if (` ${companyNameKey(text)} `.includes(` ${key} `)) return true;
  const host = new URL(p.url).hostname.replace(/[^a-z0-9]/g, "");
  const longest = key.split(" ").reduce((a, b) => (b.length > a.length ? b : a));
  return (key.length >= 4 && host.includes(squash(key))) || (longest.length >= 5 && host.includes(longest));
}

export interface SiteRead {
  site: SiteCheck;
  /** Boards at hiring systems that its pages link to. Only from a site that names the company. */
  boards: { source: string; board: string }[];
  careersPage?: string;
}

/**
 * Reads a company's website: whether it's theirs, and with `careers`, the
 * boards it and its careers page link to.
 */
export async function readCompanySite(name: string, website: string | undefined, sources: readonly BoardSource[], opts: FetchOptions & { careers?: boolean } = {}): Promise<SiteRead> {
  const start = publicWebsite(website);
  if (!start || NEVER.test(new URL(start).hostname)) return { site: "unchecked", boards: [] };
  const front = await readPage(start, opts);
  if (!front) return { site: "unchecked", boards: [] };
  if (!names(front, name)) return { site: "mismatch", boards: [] };
  if (!opts.careers) return { site: "found", boards: [] };

  const boards = new Map<string, { source: string; board: string }>();
  const collect = (links: string[]) => {
    for (const l of links)
      for (const s of sources) {
        const board = s.parseBoard(l);
        if (board) boards.set(`${s.id}:${board.toLowerCase()}`, { source: s.id, board });
      }
  };
  const links = linksOf(front);
  collect(links);
  const careers = careersLink(links);
  if (careers && !boards.size) {
    const page = await readPage(careers, opts);
    if (page) collect([page.url, ...linksOf(page)]);
  }
  return { site: "found", boards: [...boards.values()].slice(0, 3), ...(careers ? { careersPage: careers } : {}) };
}
