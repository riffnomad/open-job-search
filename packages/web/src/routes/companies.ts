/**
 * Finding companies: ones the AI suggests for this search, ones met in job
 * ads and ones the person names, each kept or dropped on their word. For a
 * kept one, how its jobs are looked for, and what only they can answer: the
 * country, whether a board is its board, whether two names are one company.
 */
import {
  addSearchCompany,
  askForCompanies,
  BOARD_SOURCES,
  companiesMet,
  companyNameKey,
  configPath,
  dropSearchCompany,
  isSwitchedOn,
  loadConfig,
  MAX_SUGGESTIONS,
  maybeSameCompany,
  type PlanItem,
  planFor,
  publicWebsite,
  reachCompany,
  recentTasks,
  resolveProvider,
  saveSuggestions,
  SEARCH_SOURCES,
  type SearchCompany,
  searchCompanies,
  searchCompany,
  type SearchWho,
  settleBoard,
  SITE_MISMATCH,
  sourcesNaming,
  type SponsorChecker,
  sponsorsFor,
  startTask,
  type Store,
  suggestContext,
  updateSearchCompany,
} from "@ojs/core";
import { HttpError, jsonBody, who, whoFromQuery, type Routes, type Who } from "../context.ts";

const SUGGEST = "suggest-companies";

function searchWho(w: Who): SearchWho {
  if (!w.search) throw new HttpError(400, "Say which search (search).");
  return { env: w.env, person: w.person, search: w.search };
}

const sourceName = (i: { kind: PlanItem["kind"]; source: string }) => (i.kind === "board" ? BOARD_SOURCES[i.source] : SEARCH_SOURCES[i.source])?.name ?? i.source;

function companyView(store: Store, c: SearchCompany, plan: PlanItem[], sponsors: SponsorChecker | undefined) {
  const base = { id: c.id, name: c.name, from: c.origin, ...(c.why ? { why: c.why } : {}), ...(c.website ? { website: c.website } : {}), site: c.site ?? "unchecked" };
  if (c.status !== "kept") return base;
  const items = plan.filter((i) => c.companyId !== undefined && i.companyId === c.companyId);
  const r = c.reached;
  return {
    ...base,
    looksOn: items.map((i) => ({
      id: i.id,
      kind: i.kind,
      name: sourceName(i),
      ...(i.where ? { where: i.where } : {}),
      ...(i.lastRun ? { lastRun: i.lastRun } : {}),
      ...(i.lastNew !== undefined ? { lastNew: i.lastNew } : {}),
      ...(i.lastCounts ? { counts: i.lastCounts } : {}),
      ...(i.lastError ? { lastError: i.lastError } : {}),
    })),
    maybeBoards: (r?.maybeBoards ?? []).map((b) => ({ ...b, name: sourceName({ kind: "board", source: b.source }) })),
    maybeSame: maybeSameCompany(store, c, items),
    ...(r?.careersPage ? { careersPage: r.careersPage } : {}),
    // Asked as a question instead of said as a note; settled once something looks for its jobs.
    ...(r?.needs && !items.length ? { needs: r.needs } : {}),
    // The page says a mismatch beside the address already.
    ...(sponsors ? { sponsor: sponsors.forCompany([c.name]) } : {}),
    notes: r && !r.needs ? r.notes.filter((n) => n !== SITE_MISMATCH) : [],
  };
}

/** The countries where a job board could be searched for a company's name, with the keys and switches there are now. */
async function searchable(env: Who["env"]): Promise<string[]> {
  const on = (await loadConfig(configPath(env))).jobBoardsOn;
  const usable = Object.values(SEARCH_SOURCES).filter((s) => s.byCompany && isSwitchedOn(s, on) && (s.keys?.env ?? []).every((k) => env[k]?.trim()));
  return [...new Set(usable.flatMap((s) => s.countries ?? []))].sort();
}

function text(raw: unknown, what: string, max: number): string | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== "string") throw new HttpError(400, `${what} should be text.`);
  if (raw.length > max) throw new HttpError(400, `${what}: keep it under ${max} characters.`);
  return raw.replace(/\s+/g, " ").trim() || undefined;
}

function entryFor(store: Store, w: SearchWho, id: unknown): SearchCompany {
  const c = searchCompanies(store, w).find((x) => x.id === id);
  if (!c) throw new HttpError(404, "That company isn't on this search's list any more.");
  return c;
}

const suggesting = (store: Store, w: SearchWho) => recentTasks(store, w.person, 50).find((t) => t.kind === SUGGEST && t.search === w.search && t.status === "running");

export const companyRoutes: Routes = async (req, url, { env, store }) => {
  const path = url.pathname;
  if (!path.startsWith("/api/companies")) return undefined;

  if (path === "/api/companies" && req.method === "GET") {
    const w = searchWho(whoFromQuery(env, url));
    const plan = planFor(store, w)?.items ?? [];
    const all = searchCompanies(store, w);
    const sponsors = await sponsorsFor(store, w);
    const of = (s: SearchCompany["status"]) => all.filter((c) => c.status === s).map((c) => companyView(store, c, plan, sponsors));
    const running = suggesting(store, w);
    return Response.json({ ...(sponsors ? { registers: sponsors.registers } : {}), kept: of("kept"), suggested: of("suggested"), dropped: of("dropped"), met: companiesMet(store, w), countries: await searchable(w.env), ...(running ? { running: running.id } : {}) });
  }

  if (path === "/api/companies/estimate" && req.method === "GET") {
    const w = searchWho(whoFromQuery(env, url));
    // Says what's missing (no titles, no AI) before anything starts.
    const c = await suggestContext(store, w);
    const ai = resolveProvider(await loadConfig(configPath(w.env)), undefined, w.env, { light: true });
    const costs = recentTasks(store, w.person, 50).flatMap((t) => (t.kind === SUGGEST && t.status === "done" && t.costUsd !== undefined ? [t.costUsd] : []));
    return Response.json({ provider: ai.id, most: MAX_SUGGESTIONS, titles: c.titles, locations: c.locations, ...(costs.length ? { cost: costs.reduce((a, b) => a + b, 0) / costs.length } : {}) });
  }

  if (path === "/api/companies/suggest" && req.method === "POST") {
    const b = await jsonBody(req);
    const w = searchWho(who(env, b.person, b.search));
    const running = suggesting(store, w);
    if (running) return Response.json({ task: running.id }, { status: 202 });
    const c = await suggestContext(store, w);
    const ai = resolveProvider(await loadConfig(configPath(w.env)), undefined, w.env, { light: true });
    const { id } = startTask(store, { person: w.person, search: w.search, kind: SUGGEST, title: "Suggesting companies" }, async (t) => {
      t.step(`${ai.id} is thinking of companies`);
      // Only usage goes into the log: the model's raw answer means nothing on the page.
      const list = await askForCompanies(ai, c, MAX_SUGGESTIONS, { signal: t.signal, onEvent: (e) => e.type === "usage" && t.onEvent(e) });
      t.step("Checking each one's website");
      // Stop cuts the website checks short; the suggestions, already paid for, are kept.
      const stoppable = ((i: Parameters<typeof fetch>[0], o?: RequestInit) => fetch(i, { ...o, signal: o?.signal ? AbortSignal.any([o.signal, t.signal]) : t.signal })) as typeof fetch;
      const r = await saveSuggestions(store, w, list, { fetch: stoppable });
      return { added: r.added.length, already: r.already.length };
    });
    return Response.json({ task: id }, { status: 202 });
  }

  if (path === "/api/companies/keep" && req.method === "POST") {
    const b = await jsonBody(req);
    const w = searchWho(who(env, b.person, b.search));
    const typed = text(b.website, "The website", 500);
    const website = publicWebsite(typed);
    if (typed && !website) throw new HttpError(400, "That isn't a public web address. Copy it from the company's site, or leave it out.");
    const country = text(b.country, "The country", 2)?.toLowerCase();
    if (country && !(await searchable(w.env)).includes(country)) throw new HttpError(400, "None of your job boards can be searched by company in that country.");
    let entry: SearchCompany;
    if (b.id !== undefined) entry = entryFor(store, w, b.id);
    else {
      const name = text(b.name, "The company's name", 120);
      if (!name || !companyNameKey(name)) throw new HttpError(400, "Write the company's name.");
      entry = searchCompany(store, w, name) ?? addSearchCompany(store, w, { name, origin: !website && sourcesNaming(store, name).length ? "ads" : "person", ...(website ? { website } : {}) }).entry;
    }
    if (website && website !== entry.website) {
      // Their own address for it: they know it from somewhere other than an ad.
      updateSearchCompany(store, entry.id, { website, origin: "person" });
      entry = entryFor(store, w, entry.id);
    }
    const r = await reachCompany(store, w, entry, { on: (await loadConfig(configPath(w.env))).jobBoardsOn, ...(country ? { country } : {}) });
    return Response.json({ how: r.how, company: companyView(store, r.company, planFor(store, w)?.items ?? [], await sponsorsFor(store, w)) });
  }

  if (path === "/api/companies/drop" && req.method === "POST") {
    const b = await jsonBody(req);
    const w = searchWho(who(env, b.person, b.search));
    const entry = entryFor(store, w, b.id);
    dropSearchCompany(store, w, entry.id);
    return Response.json({ dropped: entry.name });
  }

  if (path === "/api/companies/board" && req.method === "POST") {
    const b = await jsonBody(req);
    const w = searchWho(who(env, b.person, b.search));
    if (typeof b.source !== "string" || typeof b.board !== "string" || typeof b.theirs !== "boolean") throw new HttpError(400, "Say which board, and whether it's theirs.");
    const c = await settleBoard(store, w, entryFor(store, w, b.id), { source: b.source, board: b.board }, b.theirs);
    return Response.json({ company: companyView(store, c, planFor(store, w)?.items ?? [], await sponsorsFor(store, w)) });
  }

  return undefined;
};
