/**
 * The plan: what each search looks at again, and how often. Made with the
 * person at the end of step 5 ("Reed for data analyst near Leeds, and
 * Acme's own board, every two days"), kept in the store, and run by
 * `ojs jobs plan run` or the background worker.
 *
 * A run fetches and saves only: no AI, so it costs nothing and needs no key
 * beyond a board's own. New jobs wait as `new` for the next session, where
 * the agent judges them (`jobs todo`) and the person sees them first. After
 * the fetches, the search's saved jobs and applications are checked (check.ts).
 *
 * Pruning keeps the store from growing forever: a job whose ads all closed
 * long ago, that no search saved, applied to or dismissed, is deleted.
 */
import { checkRoles, type CheckOptions, type RoleCheck } from "./check.ts";
import { type CompanySighting, getCompany } from "./companies.ts";
import type { BoardResult, Job } from "./job.ts";
import { adsBy } from "./searchcompanies.ts";
import { saveJobs } from "./saved.ts";
import type { BoardSource, SearchQuery, SearchResult, SearchSource } from "./source.ts";
import type { Store } from "./store.ts";

/** How often a new plan looks again: every two days. New ads get most of their applicants in the first few days. */
export const PLAN_EVERY_HOURS = 48;
/** Never more often than this: boards are read gently. */
export const PLAN_MIN_HOURS = 6;
/** A plan run this close to its time counts as due, so an hourly scheduler doesn't push it back an hour each time. */
const DUE_SLACK_HOURS = 1;
/** Most titles one search item looks for when it has no words of its own (the search's core titles). */
export const MAX_TITLE_QUERIES = 5;
/** A kept company's board with more jobs than this is often worldwide: only the search's places are kept from it. */
export const BIG_BOARD = 200;
/** Closed jobs nobody kept are deleted this long after their last ad closed. */
export const PRUNE_AFTER_DAYS = 90;

export interface PlanItem {
  id: number;
  /** search: a job board searched by words; board: one company's board at a hiring system. */
  kind: "search" | "board";
  source: string;
  /** The company's board (kind board). */
  board?: string;
  /** What to search for; none means the search's core titles at run time. */
  words?: string;
  where?: string;
  country?: string;
  /** The one company it's for: a search keeps only this company's ads. */
  companyId?: number;
  /** Names that advertised at the last run and may or may not be that company: the person says (settleNames). */
  maybe?: string[];
  addedAt: string;
  lastRun?: string;
  /** Jobs new to the search at the last run. */
  lastNew?: number;
  /** What the last run that worked read, and left out. */
  lastCounts?: ItemCounts;
  lastError?: string;
}

export interface ItemCounts {
  /** Ads kept. */
  ads: number;
  /** As in ItemRun. */
  elsewhere?: number;
  noPlace?: number;
  boardHas?: number;
}

export interface Plan {
  person: string;
  search: string;
  everyHours: number;
  lastRun?: string;
  /** When it's next due: now when it has never run. */
  nextAt: string;
  due: boolean;
  items: PlanItem[];
}

type ItemRow = { id: number; kind: "search" | "board"; source: string; board: string; words: string; place: string; country: string; added_at: string; last_run: string | null; last_new: number | null; last_error: string | null; company_id: number | null; maybe: string | null; last_counts: string | null };

const itemOf = (r: ItemRow): PlanItem => ({
  id: r.id,
  kind: r.kind,
  source: r.source,
  ...(r.board ? { board: r.board } : {}),
  ...(r.words ? { words: r.words } : {}),
  ...(r.place ? { where: r.place } : {}),
  ...(r.country ? { country: r.country } : {}),
  ...(r.company_id != null ? { companyId: r.company_id } : {}),
  ...(r.maybe ? { maybe: JSON.parse(r.maybe) as string[] } : {}),
  addedAt: r.added_at,
  ...(r.last_run ? { lastRun: r.last_run } : {}),
  ...(r.last_new != null ? { lastNew: r.last_new } : {}),
  ...(r.last_counts ? { lastCounts: JSON.parse(r.last_counts) as ItemCounts } : {}),
  ...(r.last_error ? { lastError: r.last_error } : {}),
});

/** "2d", "12h", "1w": hours. At least PLAN_MIN_HOURS. */
export function parseEvery(s: string): number {
  const m = /^(\d+)\s*([hdw])$/i.exec(s.trim());
  if (!m) throw new Error(`how often? Say 12h, 2d or 1w, not "${s}"`);
  const hours = Number(m[1]) * ({ h: 1, d: 24, w: 168 } as Record<string, number>)[m[2]!.toLowerCase()]!;
  if (hours < PLAN_MIN_HOURS) throw new Error(`no more often than every ${PLAN_MIN_HOURS} hours: job boards are read gently`);
  return hours;
}

/** 48 → "2 days", 12 → "12 hours", 168 → "week". */
export function sayEvery(hours: number): string {
  if (hours % 168 === 0) return hours === 168 ? "week" : `${hours / 168} weeks`;
  if (hours % 24 === 0) return hours === 24 ? "day" : `${hours / 24} days`;
  return `${hours} hours`;
}

function ensurePlan(store: Store, person: string, search: string): void {
  store.db.prepare("INSERT INTO plans (person, search, every_hours) VALUES (?, ?, ?) ON CONFLICT DO NOTHING").run(person, search, PLAN_EVERY_HOURS);
}

export interface NewPlanItem {
  kind: "search" | "board";
  source: string;
  board?: string;
  words?: string;
  where?: string;
  country?: string;
  companyId?: number;
}

/** Adds one thing to look at again. The same thing twice is kept once. */
export function addPlanItem(store: Store, who: { person: string; search: string }, item: NewPlanItem, now = new Date()): { item: PlanItem; added: boolean } {
  return store.tx(() => {
    ensurePlan(store, who.person, who.search);
    const vals = [who.person, who.search, item.kind, item.source, item.board ?? "", item.words?.trim() ?? "", item.where?.trim() ?? "", item.country ?? ""];
    const r = store.db.prepare("INSERT INTO plan_items (person, search, kind, source, board, words, place, country, added_at, company_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING").run(...vals, now.toISOString(), item.companyId ?? null);
    const row = store.db.prepare("SELECT * FROM plan_items WHERE person = ? AND search = ? AND kind = ? AND source = ? AND board = ? AND words = ? AND place = ? AND country = ?").get(...vals) as ItemRow;
    return { item: itemOf(row), added: Number(r.changes) > 0 };
  });
}

/** Takes one thing out of the plan. False when the search's plan has no such item. */
export function removePlanItem(store: Store, who: { person: string; search: string }, id: number): boolean {
  return Number(store.db.prepare("DELETE FROM plan_items WHERE person = ? AND search = ? AND id = ?").run(who.person, who.search, id).changes) > 0;
}

/** How often the search's plan looks again. */
export function setPlanEvery(store: Store, who: { person: string; search: string }, hours: number): void {
  store.tx(() => {
    ensurePlan(store, who.person, who.search);
    store.db.prepare("UPDATE plans SET every_hours = ? WHERE person = ? AND search = ?").run(hours, who.person, who.search);
  });
}

function planOf(store: Store, row: { person: string; search: string; every_hours: number; last_run: string | null }, now: Date): Plan {
  const items = (store.db.prepare("SELECT * FROM plan_items WHERE person = ? AND search = ? ORDER BY id").all(row.person, row.search) as ItemRow[]).map(itemOf);
  const next = row.last_run ? new Date(new Date(row.last_run).getTime() + row.every_hours * 3_600_000) : now;
  return {
    person: row.person,
    search: row.search,
    everyHours: row.every_hours,
    ...(row.last_run ? { lastRun: row.last_run } : {}),
    nextAt: next.toISOString(),
    due: items.length > 0 && next.getTime() - DUE_SLACK_HOURS * 3_600_000 <= now.getTime(),
    items,
  };
}

/** One search's plan, or undefined when it has none. */
export function planFor(store: Store, who: { person: string; search: string }, now = new Date()): Plan | undefined {
  const row = store.db.prepare("SELECT * FROM plans WHERE person = ? AND search = ?").get(who.person, who.search) as Parameters<typeof planOf>[1] | undefined;
  return row ? planOf(store, row, now) : undefined;
}

/** Every plan in the workspace, with at least one item. */
export function allPlans(store: Store, now = new Date()): Plan[] {
  const rows = store.db.prepare("SELECT * FROM plans ORDER BY person, search").all() as Parameters<typeof planOf>[1][];
  return rows.map((r) => planOf(store, r, now)).filter((p) => p.items.length);
}

export interface ItemRun {
  id: number;
  kind: PlanItem["kind"];
  source: string;
  /** "Acme on Greenhouse", "Reed: \"data analyst\" near Leeds". */
  label: string;
  ok: boolean;
  ads: number;
  /** Jobs this search hadn't seen before. */
  newToSearch: number;
  /** Ads gone from a board read to the end. */
  closed: number;
  /** For a kept company's big board: jobs left out because they're somewhere else. */
  elsewhere?: number;
  /** The same, for jobs whose list doesn't say where they are: they could be anywhere the company is. */
  noPlace?: number;
  /** Set when the board has more jobs than one read brings back: how many it says it has. */
  boardHas?: number;
  /** For one company's search: names that may or may not be it, left out until the person says. */
  maybe?: string[];
  error?: string;
}

export interface PlanRun {
  person: string;
  search: string;
  items: ItemRun[];
  newToSearch: number;
  /** The search's saved jobs and applications, checked after the fetches. */
  checked: RoleCheck[];
  checkError?: string;
}

export interface RunOptions {
  boardFor: (source: string) => BoardSource | undefined;
  searchFor: (source: string) => SearchSource | undefined;
  /** Why a job board may not be used now (switched off, say), or undefined when it may. */
  blocked?: (source: SearchSource) => string | undefined;
  /** The search's core titles, for search items with no words. */
  coreTitles: (person: string, search: string) => Promise<string[]>;
  /** The roles to check after fetching: saved, and those with applications. */
  toCheck: (person: string, search: string) => Promise<number[]>;
  /** Passed to the check (boardFor, detailsFor…). */
  check: Omit<CheckOptions, "sighting" | "now" | "env">;
  sighting: (job: Job, seenAt: string) => CompanySighting;
  env?: Record<string, string | undefined>;
  now?: Date;
  /** How long to wait between searches for one company each. Tests set 0. */
  companyPauseMs?: number;
}

/** Job boards refuse quick bursts (Adzuna did at a few a second), and one plan can search for many companies in a row. */
const COMPANY_PAUSE_MS = 2500;

export function itemLabel(i: Pick<PlanItem, "kind" | "source" | "board" | "words" | "where" | "country" | "companyId">, name = i.source): string {
  if (i.kind === "board") return `${i.board} on ${name}${i.where ? ` near ${i.where}` : ""}`;
  if (i.companyId !== undefined) return `${name}${i.country ? ` (${i.country})` : ""}: ads by ${i.words}${i.where ? ` near ${i.where}` : ""}`;
  return `${name}${i.country ? ` (${i.country})` : ""}: ${i.words ? `"${i.words}"` : "the search's core titles"}${i.where ? ` near ${i.where}` : ""}`;
}

const plain = (s: string) => ` ${s.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim()} `;

const countryNames = (() => {
  let names: Set<string> | undefined;
  return () => {
    if (names) return names;
    names = new Set(["uk", "usa", "us", "eu", "europe", "england", "scotland", "wales"].map(plain));
    const say = new Intl.DisplayNames(["en"], { type: "region", fallback: "none" });
    for (let a = 65; a <= 90; a++)
      for (let b = 65; b <= 90; b++) {
        const n = say.of(String.fromCharCode(a, b));
        if (n) names.add(plain(n));
      }
    return names;
  };
})();

/**
 * The jobs of a big board that are in one of these places ("Leeds; York") or
 * remote. Matched on the words of the ad's own locations, so a job in the
 * next town over is left out, and so is one that doesn't say where ("3
 * Locations"): the run says how many of each. A whole country can't be matched
 * that way (ads name towns), so then every job is kept.
 */
export function jobsNear(places: string, jobs: readonly Job[]): Job[] {
  const wanted = places.split(";").map((p) => plain(p.split(",")[0]!)).filter((p) => p.trim());
  if (!wanted.length || wanted.some((p) => countryNames().has(p))) return [...jobs];
  return jobs.filter((j) => j.remote || j.locations.some((l) => wanted.some((p) => plain(l).includes(p))));
}

/** The ad says where the job is, not only in how many places. */
const saysWhere = (j: Job) => j.locations.some((l) => l.trim() && !/^\d+\s+\p{L}+$/u.test(l.trim()));

/**
 * Runs plans: each item fetched and saved for its search, then the search's
 * saved jobs and applications checked. A board or query shared by two
 * searches is read once. One item failing never stops the others.
 */
export async function runPlans(store: Store, plans: Plan[], o: RunOptions): Promise<PlanRun[]> {
  const now = o.now ?? new Date();
  const opts = { ...(o.env ? { env: o.env } : {}) };
  const boardReads = new Map<string, Promise<BoardResult>>();
  const searchReads = new Map<string, Promise<SearchResult>>();
  const readBoard = (s: BoardSource, board: string) => {
    const k = `${s.id}:${board}`;
    if (!boardReads.has(k)) boardReads.set(k, s.fetchBoard(board));
    return boardReads.get(k)!;
  };
  const readSearch = (s: SearchSource, q: SearchQuery) => {
    const k = JSON.stringify([s.id, q.what.toLowerCase(), q.where?.toLowerCase() ?? "", q.country ?? "", !!q.phrase]);
    if (!searchReads.has(k)) searchReads.set(k, s.search(q, opts));
    return searchReads.get(k)!;
  };
  const lastCompanySearch = new Map<string, number>();
  const pace = async (source: string) => {
    const last = lastCompanySearch.get(source);
    const wait = last === undefined ? 0 : last + (o.companyPauseMs ?? COMPANY_PAUSE_MS) - Date.now();
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    lastCompanySearch.set(source, Date.now());
  };

  const out: PlanRun[] = [];
  for (const plan of plans) {
    const who = { person: plan.person, search: plan.search };
    const items: ItemRun[] = [];
    for (const item of plan.items) {
      const run: ItemRun = { id: item.id, kind: item.kind, source: item.source, label: itemLabel(item), ok: false, ads: 0, newToSearch: 0, closed: 0 };
      try {
        if (item.kind === "board") {
          const s = o.boardFor(item.source);
          if (!s) throw new Error(`no hiring system called "${item.source}" any more`);
          run.label = itemLabel(item, s.name);
          const r = await readBoard(s, item.board!);
          const near = item.companyId !== undefined && item.where && r.jobs.length > BIG_BOARD ? jobsNear(item.where, r.jobs) : r.jobs;
          if (near.length < r.jobs.length) {
            const kept = new Set(near);
            const out = r.jobs.filter((j) => !kept.has(j));
            const noPlace = out.filter((j) => !saysWhere(j)).length;
            if (noPlace) run.noPlace = noPlace;
            if (out.length > noPlace) run.elsewhere = out.length - noPlace;
          }
          if (r.totalAds) run.boardHas = r.totalAds;
          // Only a list read to the end, with nothing left out, can say an ad has closed.
          const whole = !r.totalAds && near.length === r.jobs.length;
          const saved = saveJobs(store, near, { seenAt: r.fetchedAt, sighting: (j) => o.sighting(j, r.fetchedAt), search: who, ...(whole ? { wholeBoard: { source: r.source, board: r.board } } : {}) });
          Object.assign(run, { ads: near.length, newToSearch: saved.counts.newToSearch, closed: saved.counts.closed });
        } else {
          const s = o.searchFor(item.source);
          if (!s) throw new Error(`no job board called "${item.source}" any more`);
          run.label = itemLabel(item, s.name);
          const why = o.blocked?.(s);
          if (why) throw new Error(why);
          const company = item.companyId === undefined ? undefined : getCompany(store, item.companyId);
          if (company) await pace(s.id);
          const queries = item.words ? [item.words] : (await o.coreTitles(plan.person, plan.search)).slice(0, MAX_TITLE_QUERIES);
          if (!queries.length) throw new Error("no words, and the search has no core titles to look for");
          const jobs = new Map<string, Job>();
          let fetchedAt = now.toISOString();
          for (const what of queries) {
            const r = await readSearch(s, { what, ...(company ? { phrase: true } : {}), ...(item.where ? { where: item.where } : {}), ...(item.country ? { country: item.country } : {}) });
            fetchedAt = r.fetchedAt;
            for (const j of r.jobs) if (!jobs.has(j.id)) jobs.set(j.id, j);
          }
          if (company) {
            const by = adsBy(store, company.names, [...jobs.values()]);
            jobs.clear();
            for (const j of by.theirs) jobs.set(j.id, j);
            if (by.maybe.length) run.maybe = by.maybe;
          }
          const saved = saveJobs(store, [...jobs.values()], { seenAt: fetchedAt, sighting: (j) => o.sighting(j, fetchedAt), search: who });
          Object.assign(run, { ads: jobs.size, newToSearch: saved.counts.newToSearch });
        }
        run.ok = true;
      } catch (e) {
        run.error = (e as Error).message;
      }
      const counts: ItemCounts = { ads: run.ads, ...(run.elsewhere ? { elsewhere: run.elsewhere } : {}), ...(run.noPlace ? { noPlace: run.noPlace } : {}), ...(run.boardHas ? { boardHas: run.boardHas } : {}) };
      store.db
        .prepare("UPDATE plan_items SET last_run = ?, last_new = ?, last_error = ?, maybe = ?, last_counts = ? WHERE id = ?")
        .run(now.toISOString(), run.ok ? run.newToSearch : null, run.error ?? null, run.maybe ? JSON.stringify(run.maybe) : null, run.ok ? JSON.stringify(counts) : null, item.id);
      items.push(run);
    }
    store.db.prepare("UPDATE plans SET last_run = ? WHERE person = ? AND search = ?").run(now.toISOString(), plan.person, plan.search);

    let checked: RoleCheck[] = [];
    let checkError: string | undefined;
    try {
      const ids = await o.toCheck(plan.person, plan.search);
      if (ids.length) checked = await checkRoles(store, ids, { ...o.check, sighting: o.sighting, now, ...opts });
    } catch (e) {
      checkError = (e as Error).message;
    }
    out.push({ ...who, items, newToSearch: items.reduce((n, i) => n + i.newToSearch, 0), checked, ...(checkError ? { checkError } : {}) });
  }
  return out;
}

export interface PruneResult {
  /** Jobs (roles) deleted, with every ad they had. */
  roles: number;
  ads: number;
  /** The cutoff: jobs whose last ad closed before it. */
  before: string;
}

/**
 * Deletes jobs whose ads all closed more than `days` ago, that no search
 * saved, applied to or dismissed (a dismissal's reason feeds the nudges), and
 * that aren't in `keep` (jobs with an application folder). Companies stay.
 * Jobs still open, or never closed (added by hand), are never touched.
 */
export function pruneClosed(store: Store, o: { days?: number; now?: Date; keep?: Iterable<number>; dryRun?: boolean } = {}): PruneResult {
  const before = new Date((o.now ?? new Date()).getTime() - (o.days ?? PRUNE_AFTER_DAYS) * 86_400_000).toISOString();
  const keep = new Set(o.keep ?? []);
  const rows = store.db
    .prepare(
      `SELECT r.id, count(a.id) AS ads FROM roles r JOIN ads a ON a.role_id = r.id
        WHERE r.merged_into IS NULL
          AND NOT EXISTS (SELECT 1 FROM search_roles s WHERE s.role_id = r.id AND s.state IN ('saved', 'applied', 'dismissed'))
        GROUP BY r.id
        HAVING sum(a.closed_at IS NULL) = 0 AND max(a.closed_at) < ?`,
    )
    .all(before) as { id: number; ads: number }[];
  const gone = rows.filter((r) => !keep.has(r.id));
  if (!o.dryRun && gone.length)
    store.tx(() => {
      for (const r of gone) {
        // Roles merged into it hold no ads of their own any more; they go with it.
        store.db.prepare("DELETE FROM roles WHERE merged_into = ?").run(r.id);
        store.db.prepare("DELETE FROM roles WHERE id = ?").run(r.id);
      }
    });
  return { roles: gone.length, ads: gone.reduce((n, r) => n + r.ads, 0), before };
}
