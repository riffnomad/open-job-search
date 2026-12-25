/**
 * Finding companies to look at, in any country, before they've advertised:
 *
 * 1. Suggest: an AI (the agent in conversation, or the configured one's light
 *    model) names employers for the search's titles and places. It's told
 *    the titles, places and kinds of company they want, and nothing about
 *    who they are. Code checks each website; whether the company really has
 *    a site in that place can't be checked by code, so they're always shown
 *    as suggestions.
 * 2. The person keeps or drops each one. Only on their word.
 * 3. Reach: for one they keep, find a way to its jobs. Its own board at a
 *    hiring system, else a job board searched for its name, else a link to
 *    its website. Both ways go in the search's plan, so they run with the rest.
 */
import { join } from "node:path";
import { parse as parseYaml } from "yaml";
import { z } from "zod";
import { companyNameKey, getCompany } from "./jobs/companies.ts";
import { publicWebsite, readCompanySite } from "./jobs/companysite.ts";
import { BOARD_SOURCES, isSwitchedOn, SEARCH_SOURCES } from "./jobs/index.ts";
import { addPlanItem, type PlanItem, planFor } from "./jobs/plan.ts";
import { addCompanyKey, addSearchCompany, keepSearchCompany, knownBoards, type MaybeBoard, type SearchCompany, searchCompanies, setReached, sourcesNaming, updateSearchCompany } from "./jobs/searchcompanies.ts";
import { type BoardSource, SourceError, type SearchSource } from "./jobs/source.ts";
import type { Store } from "./jobs/store.ts";
import type { SearchWho } from "./judging.ts";
import { generateObject, type LLMProvider } from "./llm/index.ts";
import type { GenerateRequest } from "./llm/types.ts";
import { personDir, searchesDir } from "./paths.ts";
import { preferencesFor } from "./people.ts";
import { loadSearch } from "./search.ts";

/** The most companies suggested at once: more than this is a list nobody reads. */
export const MAX_SUGGESTIONS = 20;
/** The most companies one search looks for by name on job boards: each is a call to each board, every run. */
export const MAX_COMPANY_SEARCHES = 20;

export interface CompanySuggestContext {
  titles: string[];
  locations: string[];
  workMode: string[];
  companies: { prefer: string[]; avoid: string[] };
  industries: { prefer: string[]; avoid: string[] };
  /** Names already on the list, whatever was decided: not to be suggested again. */
  already: string[];
}

const placesOf = async (w: SearchWho) => (await preferencesFor(personDir(w.env, w.person), join(searchesDir(w.env, w.person), w.search))).preferences;

/** What suggestions are made from. Nothing that says who the person is: no name, CV, employers or pay. */
export async function suggestContext(store: Store, w: SearchWho): Promise<CompanySuggestContext> {
  const titles = (await loadSearch(join(searchesDir(w.env, w.person), w.search))).titles;
  if (!titles?.core.length) throw new SourceError("which jobs? Add core titles to the search first (`ojs search titles`)");
  const p = await placesOf(w);
  return {
    titles: [...titles.core, ...titles.related.map((t) => t.title)].slice(0, 10),
    locations: p.locations,
    workMode: p.workMode,
    companies: { prefer: p.companies.prefer, avoid: p.companies.avoid },
    industries: { prefer: p.industries.prefer, avoid: p.industries.avoid },
    already: searchCompanies(store, w).map((c) => c.name),
  };
}

export const SUGGEST_RULES = `You help someone looking for work find employers worth knowing about.
Name only organisations you are confident exist and still operate, under the name they use now. Fewer good ones beat a full list.
Each must have a real presence where they want to work (an office, site, shop or depot, not only customers), or hire remotely there when they want remote work.
Mix large and smaller employers. Employers themselves, not recruitment agencies or job boards, unless agencies are asked for.
Give a website only when you are sure of it, otherwise null. Never guess one.
"why" is one short, plain sentence on what they do there and why they'd hire for these jobs. No claims about current vacancies.`;

export const SUGGEST_YAML_EXAMPLE = `- name: Acme Logistics
  website: https://www.acme.example   # only when sure of it; leave out otherwise
  why: Runs a parcel depot in the city, with planners and shift leads on site.`;

export function suggestPrompt(c: CompanySuggestContext, count = MAX_SUGGESTIONS): string {
  const line = (label: string, xs: string[]) => (xs.length ? `${label}: ${xs.join("; ")}` : "");
  return [
    `List up to ${count} employers.`,
    line("Jobs", c.titles),
    line("Places", c.locations) || "Places: not said",
    line("How they'd work", c.workMode),
    line("Kinds of company they'd like", c.companies.prefer),
    line("Kinds of company to leave out", c.companies.avoid),
    line("Industries they'd like", c.industries.prefer),
    line("Industries to leave out", c.industries.avoid),
    line("Already on their list, don't repeat", c.already),
  ]
    .filter(Boolean)
    .join("\n");
}

const Suggested = z.object({ name: z.string(), website: z.string().nullable(), why: z.string().nullable() });
const SuggestionsAnswer = z.object({ companies: z.array(Suggested) });
export type SuggestedCompany = { name: string; website?: string | null; why?: string | null };

/** Suggestions from the configured AI (its light model does well: tried on Claude in December 2026). */
export async function askForCompanies(ai: LLMProvider, c: CompanySuggestContext, count = MAX_SUGGESTIONS, call: Pick<GenerateRequest, "signal" | "onEvent"> = {}): Promise<SuggestedCompany[]> {
  const r = await generateObject(ai, { schema: SuggestionsAnswer, name: "employers", system: SUGGEST_RULES, prompt: suggestPrompt(c, count), ...call });
  return r.companies;
}

/** Suggestions the agent wrote as YAML or JSON. */
export function parseSuggestions(text: string): SuggestedCompany[] {
  let raw: unknown;
  try {
    raw = parseYaml(text);
  } catch (e) {
    throw new SourceError(`that isn't valid YAML: ${(e as Error).message.split("\n")[0]}`);
  }
  const r = z.array(z.object({ name: z.string(), website: z.string().nullish(), why: z.string().nullish() })).safeParse(raw);
  if (!r.success) throw new SourceError(`expected a list of {name, website, why}:\n${z.prettifyError(r.error)}`);
  return r.data;
}

/** The note when a kept company's website doesn't name it. */
export const SITE_MISMATCH = "Its website doesn't seem to name it: check the address.";

const oneLine = (s: string, max: number) => s.replace(/[\p{Cc}\p{Cf}\s]+/gu, " ").trim().slice(0, max);

export interface CompanyFetch {
  /** Off: nothing is opened, and websites stay unchecked. */
  read?: boolean;
  fetch?: typeof fetch;
  timeoutMs?: number;
}

/** Saves suggestions that aren't on the list yet, each with its website checked. */
export async function saveSuggestions(store: Store, w: SearchWho, list: SuggestedCompany[], o: CompanyFetch = {}): Promise<{ added: SearchCompany[]; already: string[] }> {
  const have = new Set(searchCompanies(store, w).map((c) => companyNameKey(c.name)));
  const already: string[] = [];
  const fresh: { name: string; why?: string; website?: string }[] = [];
  for (const s of list) {
    // "Acme (Leeds depot)": the note isn't part of the name.
    const name = oneLine(s.name, 200).replace(/\s*\([^()]*\)\s*$/, "").slice(0, 120);
    const key = companyNameKey(name);
    if (!key) continue;
    if (have.has(key)) {
      already.push(name);
      continue;
    }
    if (fresh.length >= MAX_SUGGESTIONS) break;
    have.add(key);
    const why = s.why ? oneLine(s.why, 300) : "";
    const website = publicWebsite(s.website);
    fresh.push({ name, ...(why ? { why } : {}), ...(website ? { website } : {}) });
  }
  // Different sites, one or two pages each: a few at a time is gentle on all of them.
  const added: SearchCompany[] = [];
  const checks = new Map<string, SearchCompany["site"]>();
  const queue = [...fresh];
  await Promise.all(
    Array.from({ length: 5 }, async () => {
      for (let c = queue.shift(); c; c = queue.shift()) checks.set(c.name, o.read === false ? "unchecked" : (await readCompanySite(c.name, c.website, [], o)).site);
    }),
  );
  store.tx(() => {
    for (const c of fresh) added.push(addSearchCompany(store, w, { ...c, origin: "suggested", site: checks.get(c.name)! }).entry);
  });
  return { added, already };
}

/** Known only from ads of a job board whose terms say not to go to its advertisers for their listings. */
export function onlyFromOffLimits(store: Store, c: SearchCompany, searches: Record<string, SearchSource> = SEARCH_SOURCES): boolean {
  if (c.origin !== "ads") return false;
  const from = sourcesNaming(store, c.name);
  return from.length > 0 && from.every((s) => searches[s]?.advertisersOffLimits);
}

export interface ReachOptions extends CompanyFetch {
  where?: string;
  country?: string;
  /** Job boards switched on in config. */
  on?: readonly string[];
  boards?: Record<string, BoardSource>;
  searches?: Record<string, SearchSource>;
  now?: Date;
}

export interface Reached {
  company: SearchCompany;
  /** board: its own board; search: job boards searched for its name; none: only its website, if known. */
  how: "board" | "search" | "none";
  /** What's in the plan for it now. */
  items: PlanItem[];
  /** Boards that go by its name but that nothing links to it: ask the person before adding one. */
  maybeBoards: MaybeBoard[];
  careersPage?: string;
  /** What to say, or what's missing, in plain words. */
  notes: string[];
  /** Set when job boards could be searched once we know the country. */
  needs?: "country";
}

/** Hiring systems that say which company a board belongs to, so a board can be tried by name and checked. */
const NAMED_BOARDS = ["greenhouse", "workable", "smartrecruiters", "recruitee", "teamtailor"];

async function boardsByName(name: string, boards: Record<string, BoardSource>, o: CompanyFetch): Promise<Reached["maybeBoards"]> {
  const key = companyNameKey(name);
  const guess = key.replace(/ /g, "");
  if (guess.length < 3 || !/^[a-z0-9]+$/.test(guess)) return [];
  const tries = NAMED_BOARDS.flatMap((id) => {
    const s = boards[id];
    const board = s?.parseBoard(guess, { named: true });
    return s && board ? [{ s, board }] : [];
  });
  const found = await Promise.all(
    tries.map(async ({ s, board }) => {
      try {
        const r = await s.fetchBoard(board, { ...(o.fetch ? { fetch: o.fetch } : {}), timeoutMs: o.timeoutMs ?? 15_000 });
        // A system that doesn't know the name gives the board's own name back, which proves nothing.
        if (!r.jobs.length || r.company === board || companyNameKey(r.company).replace(/ /g, "") !== guess) return undefined;
        return { source: s.id, board, company: r.company, jobs: r.jobs.length };
      } catch {
        return undefined; // No such board, or it didn't answer: nothing to offer either way.
      }
    }),
  );
  return found.filter((b) => !!b);
}

const one = (xs: (string | undefined)[]): string | undefined => {
  const set = [...new Set(xs.filter((x): x is string => !!x))];
  return set.length === 1 ? set[0] : undefined;
};

/** Keeps a company, finds a way to its jobs, and remembers what was found. Safe to run again: the plan never gets the same thing twice. */
export async function reachCompany(store: Store, w: SearchWho, entry: SearchCompany, o: ReachOptions = {}): Promise<Reached> {
  const r = await findWay(store, w, entry, o);
  // Read again: an answer may have come in while its site was being read.
  const notBoards = searchCompanies(store, w).find((c) => c.id === entry.id)?.reached?.notBoards ?? [];
  const maybeBoards = r.maybeBoards.filter((b) => !notBoards.includes(boardId(b)));
  const reached = { how: r.how, maybeBoards, notBoards, ...(r.careersPage ? { careersPage: r.careersPage } : {}), notes: r.notes, ...(r.needs ? { needs: r.needs } : {}) };
  setReached(store, entry.id, reached);
  return { ...r, maybeBoards, company: { ...r.company, reached } };
}

/** Stops searching job boards for a company's name. */
const stopSearching = (store: Store, w: SearchWho, companyId: number) => store.db.prepare("DELETE FROM plan_items WHERE person = ? AND search = ? AND company_id = ? AND kind = 'search'").run(w.person, w.search, companyId);

const boardId = (b: { source: string; board: string }) => `${b.source}:${b.board.toLowerCase()}`;

/**
 * The person's answer to "is this its job board?", for one that only shares
 * its name. Yes: it's read from now on, in place of searching job boards for
 * the name. No: never asked again.
 */
export async function settleBoard(store: Store, w: SearchWho, entry: SearchCompany, board: { source: string; board: string }, theirs: boolean, now = new Date()): Promise<SearchCompany> {
  const reached = entry.reached;
  const found = reached?.maybeBoards.find((b) => boardId(b) === boardId(board));
  if (entry.status !== "kept" || entry.companyId === undefined || !reached || !found) throw new SourceError(`that isn't a board to ask about for ${entry.name}`);
  const companyId = entry.companyId;
  const where = plainPlaces((await placesOf(w)).locations).join("; ");
  store.tx(() => {
    if (theirs) {
      addCompanyKey(store, companyId, { kind: found.source, value: found.board });
      stopSearching(store, w, companyId);
    }
    const maybeBoards = reached.maybeBoards.filter((b) => b !== found);
    const { needs, ...rest } = reached;
    setReached(store, entry.id, theirs ? { ...rest, how: "board", maybeBoards, notes: [] } : { ...reached, maybeBoards, notBoards: [...reached.notBoards, boardId(found)] });
  });
  if (theirs && !planFor(store, w, now)?.items.some((i) => i.kind === "board" && boardId({ source: i.source, board: i.board! }) === boardId(found))) addPlanItem(store, w, { kind: "board", source: found.source, board: found.board, ...(where ? { where } : {}), companyId }, now);
  return searchCompanies(store, w).find((c) => c.id === entry.id)!;
}

/** Places a job can be in, not "remote". */
const plainPlaces = (locations: readonly string[]) => locations.filter((l) => !/remote|anywhere|worldwide/i.test(l));

async function findWay(store: Store, w: SearchWho, entry: SearchCompany, o: ReachOptions = {}): Promise<Reached> {
  const boards = o.boards ?? BOARD_SOURCES;
  const searches = o.searches ?? SEARCH_SOURCES;
  const now = o.now ?? new Date();
  const offLimits = onlyFromOffLimits(store, entry, searches);
  let company = keepSearchCompany(store, entry.id, now);
  const companyId = company.companyId!;
  const notes: string[] = [];
  const planItems = () => planFor(store, w, now)?.items ?? [];
  const result = (how: Reached["how"], more: Partial<Reached> = {}): Reached => ({ company, how, items: planItems().filter((i) => i.companyId === companyId), maybeBoards: [], notes, ...more });
  const places = plainPlaces((await placesOf(w)).locations);
  const addBoards = (list: { source: string; board: string }[]) => {
    // Its own board has all its jobs: job boards needn't be searched for its name as well.
    stopSearching(store, w, companyId);
    // An item they'd added themselves before stays theirs: dropping the company won't remove it.
    return list.map((b) => {
      addCompanyKey(store, companyId, { kind: b.source, value: b.board });
      const have = planItems().find((i) => i.kind === "board" && i.source === b.source && i.board === b.board);
      const where = o.where?.trim() || places.join("; ");
      return have ?? addPlanItem(store, w, { kind: "board", source: b.source, board: b.board, ...(where ? { where } : {}), companyId }, now).item;
    });
  };

  // 1. Its own board: one we know, or one its website links to.
  const known = knownBoards(store, companyId, (s) => !!boards[s]);
  if (known.length) {
    return result("board", { items: addBoards(known) });
  }
  let maybeBoards: Reached["maybeBoards"] = [];
  let careersPage: string | undefined;
  if (offLimits) notes.push("It's only known from a job board whose terms say not to go to its advertisers for their listings, so its own site wasn't looked at.");
  else if (o.read !== false) {
    const site = await readCompanySite(company.name, company.website, Object.values(boards), { ...o, careers: true });
    if (company.website) {
      updateSearchCompany(store, company.id, { site: site.site });
      company = { ...company, site: site.site };
    }
    careersPage = site.careersPage;
    if (site.boards.length) {
      return result("board", { items: addBoards(site.boards), ...(careersPage ? { careersPage } : {}) });
    }
    if (site.site === "mismatch") notes.push(SITE_MISMATCH);
    maybeBoards = await boardsByName(company.name, boards, o);
  }

  // 2. Job boards that can be searched for its name.
  const more = { maybeBoards, ...(careersPage ? { careersPage } : {}) };
  const all = planItems();
  const country = (o.country ?? one(all.map((i) => i.country)))?.trim().toLowerCase();
  const usable = Object.values(searches).filter((s) => s.byCompany && isSwitchedOn(s, o.on ?? []) && (s.keys?.env ?? []).every((k) => w.env[k]?.trim()));
  if (!usable.length) {
    notes.push("No job board that can be searched by company has its key set (Adzuna, or Reed in the UK).");
    return result("none", more);
  }
  if (!country) {
    notes.push("Job boards can be searched for its name once you say which country.");
    return result("none", { ...more, needs: "country" });
  }
  const covering = usable.filter((s) => !s.countries || s.countries.includes(country));
  if (!covering.length) {
    notes.push(`No job board that can be searched by company, with its key set, covers "${country}".`);
    return result("none", more);
  }
  const searched = new Set(all.filter((i) => i.kind === "search" && i.companyId !== undefined).map((i) => i.companyId));
  if (!searched.has(companyId) && searched.size >= MAX_COMPANY_SEARCHES) {
    notes.push(`This search already looks for ${MAX_COMPANY_SEARCHES} companies by name, the most it does: drop one to make room.`);
    return result("none", more);
  }
  const ordinary = all.filter((i) => i.companyId === undefined);
  const where = o.where?.trim() || one(ordinary.map((i) => i.where)) || places[0];
  // Once a place or country is given again, the old searches make way for the new ones.
  if (o.where || o.country) stopSearching(store, w, companyId);
  if (!result("search").items.some((i) => i.kind === "search")) {
    const name = getCompany(store, companyId)?.name ?? company.name;
    for (const s of covering) addPlanItem(store, w, { kind: "search", source: s.id, words: name, ...(where && s.places ? { where } : {}), ...(s.countries ? { country } : {}), companyId }, now);
  }
  return result("search", more);
}
