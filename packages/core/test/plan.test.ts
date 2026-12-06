import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  addPlanItem,
  allPlans,
  type BoardSource,
  companySighting,
  type Job,
  lastWorkerRun,
  newSinceLooked,
  openStore,
  parseEvery,
  planFor,
  pruneClosed,
  removePlanItem,
  type RunOptions,
  runPlans,
  saveJobs,
  sayEvery,
  type SearchQuery,
  type SearchSource,
  setPlanEvery,
  setRoleState,
  type Store,
  workerTick,
} from "../src/index.ts";

// Made-up companies and ads.
const T0 = new Date("2026-12-01T10:00:00.000Z");
const sam = { person: "sam", search: "ops" };
const kim = { person: "kim", search: "data" };
const ad = (source: string, board: string, n: number, title: string): Job => ({
  id: `${source}:${board}:${n}`,
  source,
  board,
  company: board === "gb" ? `Firm ${n}` : "Acme",
  title,
  locations: ["Leeds"],
  url: `https://example.com/${source}/${board}/${n}`,
  pay: [],
});

function fakeBoard(jobs: () => Job[]) {
  const reads: string[] = [];
  const source: BoardSource = {
    id: "greenhouse",
    name: "Greenhouse",
    boardHint: "a board",
    parseBoard: (s) => s,
    fetchBoard: async (board) => {
      reads.push(board);
      if (board === "broken") throw new Error("Greenhouse didn't answer");
      return { source: "greenhouse", board, company: "Acme", jobs: jobs(), fetchedAt: T0.toISOString() };
    },
  };
  return { source, reads };
}

function fakeSearch() {
  const queries: SearchQuery[] = [];
  const source: SearchSource = {
    id: "reed",
    name: "Reed",
    covers: "UK jobs",
    places: true,
    search: async (q) => {
      queries.push(q);
      const n = queries.length;
      return { source: "reed", query: q, jobs: [ad("reed", "gb", n, q.what)], fetchedAt: T0.toISOString() };
    },
  };
  return { source, queries };
}

const opts = (over: Partial<RunOptions>): RunOptions => ({
  boardFor: () => undefined,
  searchFor: () => undefined,
  coreTitles: async () => [],
  toCheck: async () => [],
  check: { boardFor: () => undefined, detailsFor: () => undefined },
  sighting: companySighting,
  now: T0,
  ...over,
});

describe("the plan", () => {
  test("how often: hours, days, weeks; never more often than every 6 hours", () => {
    expect([parseEvery("2d"), parseEvery("12h"), parseEvery("1w")]).toEqual([48, 12, 168]);
    expect(() => parseEvery("2h")).toThrow("6 hours");
    expect(() => parseEvery("often")).toThrow("12h, 2d or 1w");
    expect([sayEvery(48), sayEvery(24), sayEvery(168), sayEvery(12)]).toEqual(["2 days", "day", "week", "12 hours"]);
  });

  test("items are kept per search, once each; a new plan is every 2 days and due now", () => {
    const store = openStore(":memory:");
    const a = addPlanItem(store, sam, { kind: "search", source: "reed", words: "planner", where: "Leeds", country: "gb" }, T0);
    expect(addPlanItem(store, sam, { kind: "search", source: "reed", words: "planner", where: "Leeds", country: "gb" }, T0)).toMatchObject({ added: false, item: { id: a.item.id } });
    addPlanItem(store, sam, { kind: "board", source: "greenhouse", board: "acme" }, T0);
    addPlanItem(store, kim, { kind: "board", source: "greenhouse", board: "acme" }, T0);
    const plan = planFor(store, sam, T0)!;
    expect([plan.everyHours, plan.due, plan.items.length]).toEqual([48, true, 2]);
    expect(plan.items[0]).toMatchObject({ kind: "search", source: "reed", words: "planner", where: "Leeds", country: "gb" });
    setPlanEvery(store, sam, 168);
    expect(planFor(store, sam, T0)!.everyHours).toBe(168);
    expect(removePlanItem(store, kim, a.item.id)).toBe(false);
    expect(removePlanItem(store, sam, a.item.id)).toBe(true);
    expect(allPlans(store, T0).map((p) => [p.person, p.items.length])).toEqual([["kim", 1], ["sam", 1]]);
    expect(planFor(store, { person: "sam", search: "other" })).toBeUndefined();
  });

  test("a run fetches and saves for each search, reads a shared board once, and isn't due again until its time", async () => {
    const store = openStore(":memory:");
    const staff = ad("greenhouse", "acme", 1, "Staff Engineer");
    const board = fakeBoard(() => [staff]);
    addPlanItem(store, sam, { kind: "board", source: "greenhouse", board: "acme" }, T0);
    addPlanItem(store, kim, { kind: "board", source: "greenhouse", board: "acme" }, T0);
    const runs = await runPlans(store, allPlans(store, T0), opts({ boardFor: () => board.source }));
    expect(board.reads).toEqual(["acme"]);
    expect(runs.map((r) => [r.person, r.newToSearch, r.items[0]!.ok, r.items[0]!.label])).toEqual([
      ["kim", 1, true, "acme on Greenhouse"],
      ["sam", 1, true, "acme on Greenhouse"],
    ]);
    const later = (h: number) => new Date(T0.getTime() + h * 3_600_000);
    expect(planFor(store, sam, later(1))!.due).toBe(false);
    // An hourly scheduler: a plan an hour short of its time counts as due.
    expect(planFor(store, sam, later(47))!.due).toBe(true);
    expect(planFor(store, sam, later(47))!.items[0]).toMatchObject({ lastRun: T0.toISOString(), lastNew: 1 });
    // Seen before: nothing new the second time.
    const again = await runPlans(store, [planFor(store, sam, later(48))!], opts({ boardFor: () => board.source, now: later(48) }));
    expect(again[0]!.newToSearch).toBe(0);
  });

  test("a search item with no words looks for the core titles (up to 5); one failing item never stops the others", async () => {
    const store = openStore(":memory:");
    const search = fakeSearch();
    const board = fakeBoard(() => []);
    addPlanItem(store, sam, { kind: "board", source: "greenhouse", board: "broken" }, T0);
    addPlanItem(store, sam, { kind: "search", source: "reed", where: "Leeds", country: "gb" }, T0);
    addPlanItem(store, sam, { kind: "search", source: "linkedin", words: "planner" }, T0);
    const [run] = await runPlans(store, allPlans(store, T0), opts({
      boardFor: () => board.source,
      searchFor: (s) => (s === "reed" ? search.source : { ...search.source, id: "linkedin", name: "LinkedIn" }),
      blocked: (s) => (s.id === "linkedin" ? "LinkedIn is switched off" : undefined),
      coreTitles: async () => ["A", "B", "C", "D", "E", "F"],
    }));
    expect(search.queries.map((q) => [q.what, q.where, q.country])).toEqual(["A", "B", "C", "D", "E"].map((w) => [w, "Leeds", "gb"]));
    expect(run!.items.map((i) => [i.ok, i.error ?? i.newToSearch])).toEqual([
      [false, "Greenhouse didn't answer"],
      [true, 5],
      [false, "LinkedIn is switched off"],
    ]);
    expect(planFor(store, sam, T0)!.items[0]!.lastError).toBe("Greenhouse didn't answer");
  });

  test("after fetching, the search's saved jobs are checked: one missing from its board read to the end has closed", async () => {
    const store = openStore(":memory:");
    const staff = ad("greenhouse", "acme", 1, "Staff Engineer");
    const data = ad("greenhouse", "acme", 2, "Data Engineer");
    const saved = saveJobs(store, [staff, data], { seenAt: "2026-11-20T10:00:00.000Z", sighting: (j) => companySighting(j, "2026-11-20T10:00:00.000Z"), search: sam });
    setRoleState(store, { ...sam, roleId: saved.byJob.get(data.id)!.roleId, state: "saved", by: "person" });
    const board = fakeBoard(() => [staff]);
    addPlanItem(store, sam, { kind: "board", source: "greenhouse", board: "acme" }, T0);
    const [run] = await runPlans(store, allPlans(store, T0), opts({ boardFor: () => board.source, toCheck: async () => [saved.byJob.get(data.id)!.roleId], check: { boardFor: () => board.source, detailsFor: () => undefined } }));
    expect(run!.items[0]!.closed).toBe(1);
    expect(run!.checked.map((c) => [c.title, c.outcome])).toEqual([["Data Engineer", "closed"]]);
    // Closed by the plan's own read: the check doesn't read the board again.
    expect(board.reads).toEqual(["acme"]);
  });
});

describe("what's new since they last looked", () => {
  test("open jobs still new, with the strong and good ones counted", () => {
    const v = (state: string, open: boolean, band?: string) => ({ state: { state }, open, ...(band ? { current: { evaluation: { status: "listed", band } } } : {}) }) as never;
    expect(newSinceLooked([v("new", true, "strong"), v("new", true, "good"), v("new", true), v("new", false, "strong"), v("seen", true, "strong")])).toEqual({ count: 3, strong: 1, good: 1, say: "3 new (1 strong, 1 good)" });
    expect(newSinceLooked([]).say).toBe("0 new");
  });
});

describe("pruning closed jobs", () => {
  const DAY = 86_400_000;
  function closedJobs(): { store: Store; role: (n: number) => number } {
    const store = openStore(":memory:");
    const jobs = [1, 2, 3, 4, 5, 6].map((n) => ad("reed", "gb", n, `Job ${n}`));
    const s = saveJobs(store, jobs, { seenAt: "2026-06-01T10:00:00.000Z", sighting: (j) => companySighting(j, "2026-06-01T10:00:00.000Z"), search: sam });
    const role = (n: number) => s.byJob.get(jobs[n - 1]!.id)!.roleId;
    const closeAt = (n: number, iso: string) => store.db.prepare("UPDATE ads SET closed_at = ? WHERE id = ?").run(iso, jobs[n - 1]!.id);
    closeAt(1, "2026-07-01T00:00:00.000Z"); // long closed, nobody kept it: goes
    closeAt(2, "2026-07-01T00:00:00.000Z"); // saved: stays
    closeAt(3, "2026-07-01T00:00:00.000Z"); // dismissed (its reason feeds the nudges): stays
    closeAt(4, "2026-07-01T00:00:00.000Z"); // has an application: stays
    closeAt(5, new Date(T0.getTime() - 10 * DAY).toISOString()); // closed recently: stays
    // 6 is still open: stays
    setRoleState(store, { ...sam, roleId: role(2), state: "saved", by: "person" });
    setRoleState(store, { ...sam, roleId: role(3), state: "dismissed", reason: "place", by: "person" });
    return { store, role };
  }

  test("only jobs whose ads all closed over 90 days ago and that nobody kept; a dry run deletes nothing", () => {
    const { store, role } = closedJobs();
    const left = () => (store.db.prepare("SELECT id FROM roles ORDER BY id").all() as { id: number }[]).map((r) => r.id);
    const all = left();
    expect(pruneClosed(store, { now: T0, keep: [role(4)], dryRun: true })).toMatchObject({ roles: 1, ads: 1 });
    expect(left()).toEqual(all);
    expect(pruneClosed(store, { now: T0, keep: [role(4)] }).roles).toBe(1);
    expect(left()).toEqual(all.filter((id) => id !== role(1)));
    expect(store.db.prepare("SELECT count(*) AS n FROM search_roles WHERE role_id = ?").get(role(1))).toEqual({ n: 0 });
    expect(store.db.prepare("SELECT count(*) AS n FROM companies").get()).toEqual({ n: 6 });
  });
});

describe("the worker", () => {
  test("a tick in an empty workspace runs nothing and says when it ran", async () => {
    const root = mkdtempSync(join(tmpdir(), "ojs-worker-"));
    try {
      const env = { OJS_ROOT: root };
      const { run, lines } = await workerTick({ env, now: T0 });
      expect(run).toEqual({ at: T0.toISOString(), plans: 0, newJobs: 0, failed: 0, pruned: 0 });
      expect(lines[0]).toContain("0 plans run");
      expect(await lastWorkerRun(env)).toEqual(run);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
