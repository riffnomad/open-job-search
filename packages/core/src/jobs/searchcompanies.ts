/**
 * The companies one search is interested in: suggested (by the AI or the
 * agent), kept or dropped by the person. A company here may have no job ad
 * yet. The shared company profile (companies.ts) holds public facts only;
 * whether someone wants to work there stays in their search.
 *
 * Also whose ad is it: a job board searched for one company's name sends
 * other firms' ads too (a customer, an agency, a namesake), so each ad's
 * company is checked and the rest left out.
 */
import { type CompanyKey, companyNameKey, findCompanies, getCompany, recordCompany } from "./companies.ts";
import { companyMatcher, namePairKey, nameStats, nameVerdicts } from "../network/companymatch.ts";
import type { Job } from "./job.ts";
import type { Store } from "./store.ts";

export const COMPANY_STATUSES = ["suggested", "kept", "dropped"] as const;
export type CompanyStatus = (typeof COMPANY_STATUSES)[number];
/** suggested: by an AI; person: they named it; ads: met in job ads. */
export type CompanyOrigin = "suggested" | "person" | "ads";
/** found: its website answers and names it; mismatch: answers, but doesn't name it; unchecked: no website given, or it wouldn't answer. */
export type SiteCheck = "found" | "unchecked" | "mismatch";

/** What was found when a kept company's jobs were last looked for. */
export interface ReachedBefore {
  how: "board" | "search" | "none";
  /** Boards that go by its name but that nothing links to it: ask the person. */
  maybeBoards: MaybeBoard[];
  /** Boards the person said aren't its ("greenhouse:acme"): never asked about again. */
  notBoards: string[];
  careersPage?: string;
  notes: string[];
  /** Job boards could be searched for its name once we know the country. */
  needs?: "country";
}

export interface MaybeBoard {
  source: string;
  board: string;
  company: string;
  jobs: number;
}

export interface SearchCompany {
  id: number;
  name: string;
  status: CompanyStatus;
  origin: CompanyOrigin;
  why?: string;
  website?: string;
  site?: SiteCheck;
  /** Its shared profile, once it's kept. */
  companyId?: number;
  /** Set once a way to its jobs has been looked for. */
  reached?: ReachedBefore;
  addedAt: string;
}

type SearchKey = { person: string; search: string };
type Row = { id: number; name: string; status: CompanyStatus; origin: CompanyOrigin; why: string | null; website: string | null; site: SiteCheck | null; company_id: number | null; reached: string | null; added_at: string };

const entryOf = (r: Row): SearchCompany => ({
  id: r.id,
  name: r.name,
  status: r.status,
  origin: r.origin,
  ...(r.why ? { why: r.why } : {}),
  ...(r.website ? { website: r.website } : {}),
  ...(r.site ? { site: r.site } : {}),
  ...(r.company_id != null ? { companyId: r.company_id } : {}),
  ...(r.reached ? { reached: JSON.parse(r.reached) as ReachedBefore } : {}),
  addedAt: r.added_at,
});

/** The search's companies, in the order they were added. */
export function searchCompanies(store: Store, w: SearchKey, status?: CompanyStatus): SearchCompany[] {
  const rows = store.db.prepare("SELECT * FROM search_companies WHERE person = ? AND search = ? ORDER BY id").all(w.person, w.search) as Row[];
  return rows.map(entryOf).filter((c) => !status || c.status === status);
}

/** One of the search's companies, by name (tidied: "Acme Ltd" finds "Acme"). */
export function searchCompany(store: Store, w: SearchKey, name: string): SearchCompany | undefined {
  const row = store.db.prepare("SELECT * FROM search_companies WHERE person = ? AND search = ? AND name_key = ?").get(w.person, w.search, companyNameKey(name)) as Row | undefined;
  return row ? entryOf(row) : undefined;
}

export interface NewSearchCompany {
  name: string;
  origin: CompanyOrigin;
  why?: string;
  website?: string;
  site?: SiteCheck;
}

/** Adds a company as suggested. One already on the list, dropped ones included, stays as it is. */
export function addSearchCompany(store: Store, w: SearchKey, c: NewSearchCompany, now = new Date()): { entry: SearchCompany; added: boolean } {
  const key = companyNameKey(c.name);
  if (!key) throw new Error("a company's name needs some letters or numbers");
  const r = store.db
    .prepare("INSERT INTO search_companies (person, search, name, name_key, status, origin, why, website, site, added_at) VALUES (?, ?, ?, ?, 'suggested', ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING")
    .run(w.person, w.search, c.name.trim(), key, c.origin, c.why ?? null, c.website ?? null, c.site ?? null, now.toISOString());
  return { entry: searchCompany(store, w, c.name)!, added: Number(r.changes) > 0 };
}

/** Changes what's known of an entry: only what's given. */
export function updateSearchCompany(store: Store, id: number, c: { why?: string; website?: string; site?: SiteCheck; origin?: CompanyOrigin }): void {
  store.db
    .prepare("UPDATE search_companies SET why = coalesce(?, why), website = coalesce(?, website), site = coalesce(?, site), origin = coalesce(?, origin) WHERE id = ?")
    .run(c.why ?? null, c.website ?? null, c.site ?? null, c.origin ?? null, id);
}

/** Remembers what was found when its jobs were looked for. */
export function setReached(store: Store, id: number, r: ReachedBefore): void {
  store.db.prepare("UPDATE search_companies SET reached = ? WHERE id = ?").run(JSON.stringify(r), id);
}

/** Marks a company kept, giving it a shared profile (the one it has already, when a source has mentioned it). */
export function keepSearchCompany(store: Store, id: number, now = new Date()): SearchCompany {
  return store.tx(() => {
    const row = store.db.prepare("SELECT * FROM search_companies WHERE id = ?").get(id) as Row;
    const companyId = row.company_id ?? recordCompany(store, { name: row.name, keys: [], seenAt: now.toISOString() }).company.id;
    store.db.prepare("UPDATE search_companies SET status = 'kept', company_id = ? WHERE id = ?").run(companyId, id);
    return entryOf({ ...row, status: "kept", company_id: companyId });
  });
}

/** Marks a company dropped: never suggested again, and the search stops looking for its jobs. Jobs already found stay. */
export function dropSearchCompany(store: Store, w: SearchKey, id: number): { planItemsRemoved: number } {
  return store.tx(() => {
    const row = store.db.prepare("SELECT company_id FROM search_companies WHERE id = ?").get(id) as { company_id: number | null };
    store.db.prepare("UPDATE search_companies SET status = 'dropped' WHERE id = ?").run(id);
    if (row.company_id == null) return { planItemsRemoved: 0 };
    return { planItemsRemoved: Number(store.db.prepare("DELETE FROM plan_items WHERE person = ? AND search = ? AND company_id = ?").run(w.person, w.search, row.company_id).changes) };
  });
}

/** Companies whose jobs this search has found and that aren't on its list, most jobs first. */
export function companiesMet(store: Store, w: SearchKey, limit = 10): { name: string; jobs: number }[] {
  const rows = store.db
    .prepare(
      `SELECT c.name, count(DISTINCT r.id) AS jobs FROM search_roles s JOIN roles r ON r.id = s.role_id JOIN companies c ON c.id = r.company_id
        WHERE s.person = ? AND s.search = ? AND s.state != 'dismissed' AND r.merged_into IS NULL
        GROUP BY c.id ORDER BY jobs DESC, c.name`,
    )
    .all(w.person, w.search) as { name: string; jobs: number }[];
  const listed = new Set(searchCompanies(store, w).map((c) => companyNameKey(c.name)));
  // Two profiles can share a name (its ads came from two boards): one line for both, as keeping goes by name.
  const byName = new Map<string, { name: string; jobs: number }>();
  for (const r of rows) {
    const key = companyNameKey(r.name);
    if (listed.has(key)) continue;
    const same = byName.get(key);
    if (same) same.jobs += r.jobs;
    else byName.set(key, { name: r.name, jobs: r.jobs });
  }
  return [...byName.values()].sort((a, b) => b.jobs - a.jobs).slice(0, limit);
}

/** Names seen at the last look that may be this company, less the ones the person has settled since. */
export function maybeSameCompany(store: Store, c: Pick<SearchCompany, "name">, items: readonly { maybe?: string[] }[]): string[] {
  const settled = nameVerdicts(store);
  return [...new Set(items.flatMap((i) => i.maybe ?? []))].filter((n) => !settled.has(namePairKey(c.name, n).join("\u0000")));
}

/** The sources whose ads name this company (by any company profile with that name). */
export function sourcesNaming(store: Store, name: string): string[] {
  const ids = findCompanies(store, name).map((c) => c.id);
  const of = store.db.prepare("SELECT DISTINCT a.source FROM ads a JOIN roles r ON r.id = a.role_id WHERE r.company_id = ?");
  return [...new Set(ids.flatMap((id) => (of.all(id) as { source: string }[]).map((r) => r.source)))];
}

/** A company's boards at hiring systems: as its ads name them, or from its keys. */
export function knownBoards(store: Store, companyId: number, isBoardSource: (source: string) => boolean): { source: string; board: string }[] {
  const ads = store.db.prepare("SELECT DISTINCT a.source, a.board FROM ads a JOIN roles r ON r.id = a.role_id WHERE r.company_id = ?").all(companyId) as { source: string; board: string }[];
  const out = new Map<string, { source: string; board: string }>();
  // Ads first: keys are lower case, and Workday's site names aren't.
  for (const b of [...ads, ...(getCompany(store, companyId)?.keys ?? []).map((k) => ({ source: k.kind, board: k.value }))]) {
    const k = `${b.source}:${b.board.toLowerCase()}`;
    if (isBoardSource(b.source) && !out.has(k)) out.set(k, { source: b.source, board: b.board });
  }
  return [...out.values()];
}

/** Remembers a board as this company's, unless another company has it. */
export function addCompanyKey(store: Store, companyId: number, key: CompanyKey): void {
  store.db.prepare("INSERT OR IGNORE INTO company_keys (kind, value, company_id) VALUES (?, ?, ?)").run(key.kind, key.value.toLowerCase(), companyId);
}

export interface AdsBy {
  theirs: Job[];
  /** Names that start the same ("Acme Stores" for "Acme") and may be the same company: the person says. */
  maybe: string[];
}

/** Which of these jobs are the company's own ads, by the name on each. */
export function adsBy(store: Store, names: readonly string[], jobs: readonly Job[]): AdsBy {
  const seen = (store.db.prepare("SELECT name FROM company_names").all() as { name: string }[]).map((r) => r.name);
  const verdicts = nameVerdicts(store);
  const matcher = companyMatcher(nameStats([...seen, ...jobs.map((j) => j.company)]), verdicts);
  const startsSame = (a: string, b: string) => {
    const [x, y] = [companyNameKey(a), companyNameKey(b)];
    return !!x && !!y && (x.startsWith(`${y} `) || y.startsWith(`${x} `));
  };
  const call = new Map<string, "theirs" | "maybe" | "no">();
  for (const j of jobs) {
    if (call.has(j.company)) continue;
    const settledDifferent = names.some((n) => verdicts.get(namePairKey(j.company, n).join("\u0000")) === "different");
    if (matcher.best(j.company, names)?.outcome === "same") call.set(j.company, "theirs");
    else call.set(j.company, !settledDifferent && names.some((n) => startsSame(j.company, n)) ? "maybe" : "no");
  }
  return { theirs: jobs.filter((j) => call.get(j.company) === "theirs"), maybe: [...call].filter(([, c]) => c === "maybe").map(([n]) => n) };
}
