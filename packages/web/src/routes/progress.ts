/**
 * Step 8: how a search's applications went, counted by core the same way as
 * `ojs track stats`, with the applications behind every count. No AI. At most
 * one question, the clearest, and answering it only records the answer:
 * nothing about the search changes by itself.
 */
import { answerOutcomeNudge, BOARD_SOURCES, BY_HAND, groupsOf, HANDED_SOURCES, outcomeOf, outcomeStats, outcomeSuggestions, pendingSuggestions, SEARCH_SOURCES, type Store, today } from "@ojs/core";
import { HttpError, jsonBody, who, whoFromQuery, type Routes, type Who } from "../context.ts";
import { searchApps } from "./tracking.ts";

const NAMES = new Map([...Object.values(BOARD_SOURCES), ...Object.values(SEARCH_SOURCES), ...Object.values(HANDED_SOURCES)].map((s) => [s.id, s.name]));

async function progressView(store: Store, w: Who) {
  if (!w.search) throw new HttpError(400, "Say which search (search).");
  const apps = await searchApps(w);
  const now = new Date();
  const stats = outcomeStats(apps, now);
  const ask = pendingSuggestions(store, w.person, w.search, outcomeSuggestions(stats))[0];
  const applications = apps.flatMap((a) => {
    const o = outcomeOf(a.tracked, today(now));
    if (!o) return [];
    return [{ roleId: a.roleId, title: a.title, company: a.company, sentOn: o.sentOn, counted: o.counted, heard: !!o.heardOn, stage: o.stage, offer: o.offer, ...(o.outcome ? { outcome: o.outcome } : {}), groups: groupsOf(a) }];
  });
  // Where a job was found, by name; undefined for one they added themselves.
  const places = Object.fromEntries(Object.keys(stats.by.source).filter((s) => s !== BY_HAND).map((s) => [s, NAMES.get(s) ?? s]));
  return { stats, applications: applications.sort((a, b) => b.sentOn.localeCompare(a.sentOn)), places, ...(ask ? { ask: { id: ask.id, based: ask.based } } : {}) };
}

export const progressRoutes: Routes = async (req, url, { env, store }) => {
  if (url.pathname === "/api/progress" && req.method === "GET") return Response.json(await progressView(store, whoFromQuery(env, url)));
  if (url.pathname === "/api/progress/answer" && req.method === "POST") {
    const body = await jsonBody(req);
    const w = who(env, body.person, body.search);
    if (body.answer !== "changed" && body.answer !== "kept") throw new HttpError(400, "Choose one of the answers.");
    const { ask } = await progressView(store, w);
    // The answer belongs to the question they saw, from the counts they saw.
    if (!ask || ask.id !== body.id || ask.based !== body.based) throw new HttpError(409, "The counts have changed since this page loaded. Reload to see them.", { stale: true });
    answerOutcomeNudge(store, { person: w.person, search: w.search!, id: ask.id, answer: body.answer, based: ask.based });
    return Response.json({ ok: true });
  }
  return undefined;
};
