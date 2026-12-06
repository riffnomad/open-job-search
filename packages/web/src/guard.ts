/**
 * What keeps the local web app private. Binding to 127.0.0.1 keeps the
 * network out, but not other websites open in the same browser, which can
 * send requests to localhost or reach it through DNS rebinding. So every
 * request must:
 *
 * - name this computer in its Host header (127.0.0.1, localhost or [::1] on
 *   our port), which defeats DNS rebinding;
 * - not come from another site (Sec-Fetch-Site, else Origin against Host);
 * - carry the session cookie, which only someone holding this launch's link
 *   can get: `ojs web` opens `/?token=…`, the token is swapped for an
 *   HttpOnly, SameSite=Strict cookie, and the page reloads without it.
 *
 * No CORS headers are ever sent. Every response gets headers that stop it
 * being framed, sniffed, cached or leaking its address.
 */
import { timingSafeEqual } from "node:crypto";

export interface GuardOptions {
  port: number;
  /** This launch's secret, from the link `ojs web` opens. */
  token: string;
}

export const cookieName = (port: number) => `ojs_session_${port}`;

export function allowedHosts(port: number): Set<string> {
  return new Set([`127.0.0.1:${port}`, `localhost:${port}`, `[::1]:${port}`]);
}

const SAFE_METHODS = new Set(["GET", "HEAD"]);

const CSP = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self' data:",
  "font-src 'self'",
  "connect-src 'self'",
  "form-action 'self'",
  "base-uri 'none'",
  "frame-ancestors 'none'",
].join("; ");

/** Added to every response, refusals included. */
export function withSecurityHeaders(res: Response): Response {
  const h = res.headers;
  h.set("content-security-policy", CSP);
  h.set("x-content-type-options", "nosniff");
  h.set("referrer-policy", "no-referrer");
  h.set("cross-origin-opener-policy", "same-origin");
  h.set("cross-origin-resource-policy", "same-origin");
  h.set("x-frame-options", "DENY");
  if (!h.has("cache-control")) h.set("cache-control", "no-store");
  return res;
}

function sameSecret(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

function cookie(req: Request, name: string): string | undefined {
  for (const part of (req.headers.get("cookie") ?? "").split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k === name) return v.join("=");
  }
  return undefined;
}

const refuse = (status: number, message: string, api: boolean) =>
  api
    ? Response.json({ error: message }, { status })
    : new Response(`<!doctype html><meta charset="utf-8"><title>open-job-search</title><p>${message}</p>`, { status, headers: { "content-type": "text/html; charset=utf-8" } });

/**
 * Returns a response when the request must not go further (refused, or the
 * token swapped for the cookie), else undefined.
 */
export function guard(req: Request, o: GuardOptions): Response | undefined {
  const url = new URL(req.url);
  const api = url.pathname.startsWith("/api/");
  const host = req.headers.get("host") ?? "";
  if (!allowedHosts(o.port).has(host)) return refuse(403, "This address isn't allowed. Open the link that ojs web printed.", api);

  // Another site's page must never drive or read this app. Browsers send
  // Sec-Fetch-Site; older ones send Origin. Requests with neither aren't from
  // a browser page, and still need the cookie below.
  const site = req.headers.get("sec-fetch-site");
  const origin = req.headers.get("origin");
  const crossSite = site ? site !== "same-origin" && site !== "none" : origin !== null && origin !== `http://${host}`;
  if (crossSite && (api || !SAFE_METHODS.has(req.method))) return refuse(403, "Requests from other sites are refused.", api);

  const token = url.searchParams.get("token");
  if (token !== null && SAFE_METHODS.has(req.method) && !api) {
    if (!sameSecret(token, o.token)) return refuse(401, "That link is out of date. Open the link that ojs web printed this time.", false);
    url.searchParams.delete("token");
    return new Response(null, {
      status: 303,
      headers: {
        location: url.pathname + url.search,
        "set-cookie": `${cookieName(o.port)}=${o.token}; HttpOnly; SameSite=Strict; Path=/`,
      },
    });
  }

  const session = cookie(req, cookieName(o.port));
  if (!session || !sameSecret(session, o.token)) return refuse(401, "Open the link that ojs web printed (it holds this session's key).", api);
  return undefined;
}
