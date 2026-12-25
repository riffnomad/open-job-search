/**
 * Government lists of employers licensed to sponsor visas (core's
 * sponsors.ts): getting one, which only happens when the person presses the
 * button, and their answers about names that may be the company.
 */
import { getSponsorList, registerStatus, removeSponsorList, settleSponsor, SourceError, sponsorRegister } from "@ojs/core";
import { HttpError, jsonBody, who, type Routes } from "../context.ts";

export const sponsorRoutes: Routes = async (req, url, { env, store }) => {
  const path = url.pathname;
  if (!path.startsWith("/api/sponsors/") || req.method !== "POST") return undefined;
  const b = await jsonBody(req);
  who(env, b.person);

  if (path === "/api/sponsors/get" || path === "/api/sponsors/remove") {
    if (typeof b.country !== "string") throw new HttpError(400, "Say which country's list.");
    const r = sponsorRegister(b.country);
    if (path.endsWith("/get")) await getSponsorList(store, r.country);
    else removeSponsorList(store, r.country);
    return Response.json(registerStatus(store, r));
  }

  if (path === "/api/sponsors/settle") {
    const name = (x: unknown): x is string => typeof x === "string" && !!x.trim() && x.length <= 300;
    if (!name(b.company) || !Array.isArray(b.names) || !b.names.length || b.names.length > 50 || !b.names.every(name)) throw new HttpError(400, "Say which company, and which names on the list.");
    if (b.verdict !== "same" && b.verdict !== "different" && b.verdict !== "ask") throw new HttpError(400, "Say whether they're the same company, different ones, or to ask again.");
    try {
      settleSponsor(store, b.company, b.names, b.verdict);
    } catch (e) {
      throw new SourceError((e as Error).message);
    }
    return Response.json({ ok: true });
  }
  return undefined;
};
