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
import type { CompanySighting } from "./companies.ts";
import type { BoardResult, Job } from "./job.ts";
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
  addedAt: string;
  lastRun?: string;
  /** Jobs new to the search at the last run. */
  lastNew?: number;
  lastError?: string;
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

type ItemRow = { id: number; kind: "search" | "board"; source: string; board: string; words: string; place: string; country: string; added_at: string; last_run: string | null; last_new: number | null; last_error: string | null };

const itemOf = (r: ItemRow): PlanItem => ({
  id: r.id,
  kind: r.kind,
  source: r.source,
  ...(r.board ? { board: r.board } : {}),
  ...(r.words ? { words: r.words } : {}),
  ...(r.place ? { where: r.place } : {}),
  ...(r.country ? { country: r.country } : {}),
  addedAt: r.added_at,
  ...(r.last_run ? { lastRun: r.last_run } : {}),
  ...(r.last_new != null ? { lastNew: r.last_new } : {}),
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
}

/** Adds one thing to look at again. The same thing twice is kept once. */
export function addPlanItem(store: Store, who: { person: string; search: string }, item: NewPlanItem, now = new Date()): { item: PlanItem; added: boolean } {
  return store.tx(() => {
    ensurePlan(store, who.person, who.search);
    const vals = [who.person, who.search, item.kind, item.source, item.board ?? "", item.words?.trim() ?? "", item.where?.trim() ?? "", item.country ?? ""];
    const r = store.db.prepare("INSERT INTO plan_items (person, search, kind, source, board, words, place, country, added_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING").run(...vals, now.toISOString());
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
}

export function itemLabel(i: Pick<PlanItem, "kind" | "source" | "board" | "words" | "where" | "country">, name = i.source): string {
  if (i.kind === "board") return `${i.board} on ${name}`;
  return `${name}${i.country ? ` (${i.country})` : ""}: ${i.words ? `"${i.words}"` : "the search's core titles"}${i.where ? ` near ${i.where}` : ""}`;
}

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
    const k = JSON.stringify([s.id, q.what.toLowerCase(), q.where?.toLowerCase() ?? "", q.country ?? ""]);
    if (!searchReads.has(k)) searchReads.set(k, s.search(q, opts));
    return searchReads.get(k)!;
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
          const whole = !r.totalAds;
          const saved = saveJobs(store, r.jobs, { seenAt: r.fetchedAt, sighting: (j) => o.sighting(j, r.fetchedAt), search: who, ...(whole ? { wholeBoard: { source: r.source, board: r.board } } : {}) });
          Object.assign(run, { ads: r.jobs.length, newToSearch: saved.counts.newToSearch, closed: saved.counts.closed });
        } else {
          const s = o.searchFor(item.source);
          if (!s) throw new Error(`no job board called "${item.source}" any more`);
          run.label = itemLabel(item, s.name);
          const why = o.blocked?.(s);
          if (why) throw new Error(why);
          const queries = item.words ? [item.words] : (await o.coreTitles(plan.person, plan.search)).slice(0, MAX_TITLE_QUERIES);
          if (!queries.length) throw new Error("no words, and the search has no core titles to look for");
          const jobs = new Map<string, Job>();
          let fetchedAt = now.toISOString();
          for (const what of queries) {
            const r = await readSearch(s, { what, ...(item.where ? { where: item.where } : {}), ...(item.country ? { country: item.country } : {}) });
            fetchedAt = r.fetchedAt;
            for (const j of r.jobs) if (!jobs.has(j.id)) jobs.set(j.id, j);
          }
          const saved = saveJobs(store, [...jobs.values()], { seenAt: fetchedAt, sighting: (j) => o.sighting(j, fetchedAt), search: who });
          Object.assign(run, { ads: jobs.size, newToSearch: saved.counts.newToSearch });
        }
        run.ok = true;
      } catch (e) {
        run.error = (e as Error).message;
      }
      store.db.prepare("UPDATE plan_items SET last_run = ?, last_new = ?, last_error = ? WHERE id = ?").run(now.toISOString(), run.ok ? run.newToSearch : null, run.error ?? null, item.id);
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
