import { describe, expect, test } from "bun:test";
import { addWorkingDays, type BoardResult, type BoardSource, checkRoles, type CheckOptions, companySighting, dueFor, type Job, openStore, roleWithAds, saveJobs, setRoleState, type Tracked, watchedRoles } from "../src/index.ts";

// Made-up companies and ads.
const T0 = "2026-12-01T10:00:00.000Z";
const NOW = new Date("2026-12-05T10:00:00.000Z");
const ad = (source: string, board: string, n: number, title: string, over: Partial<Job> = {}): Job => ({
  id: `${source}:${board}:${n}`,
  source,
  board,
  company: board === "gb" ? "Northwind Freight" : "Acme",
  title,
  locations: ["Leeds"],
  url: `https://example.com/${source}/${n}`,
  pay: [],
  ...over,
});

/** A hiring system whose board answers with these jobs, counting reads. */
function fakeBoard(jobs: () => Job[], over: Partial<BoardResult> = {}) {
  const reads: string[] = [];
  const source: BoardSource = {
    id: "greenhouse",
    name: "Greenhouse",
    boardHint: "a board",
    parseBoard: (s) => s,
    fetchBoard: async (board) => {
      reads.push(board);
      return { source: "greenhouse", board, company: "Acme", jobs: jobs(), fetchedAt: NOW.toISOString(), ...over };
    },
  };
  return { source, reads };
}

function setup(jobs: Job[]) {
  const store = openStore(":memory:");
  const saved = saveJobs(store, jobs, { seenAt: T0, sighting: (j) => companySighting(j, T0) });
  const role = (id: string) => saved.byJob.get(id)!.roleId;
  return { store, role };
}

const base = (over: Partial<CheckOptions>): CheckOptions => ({ boardFor: () => undefined, detailsFor: () => undefined, sighting: companySighting, now: NOW, ...over });

describe("is it still open?", () => {
  test("a company's own board is read once for all its jobs: on it is open, missing from it is closed", async () => {
    const staff = ad("greenhouse", "acme", 1, "Staff Engineer");
    const data = ad("greenhouse", "acme", 2, "Data Engineer");
    const { store, role } = setup([staff, data]);
    const board = fakeBoard(() => [staff]);
    const got = await checkRoles(store, [role(staff.id), role(data.id)], base({ boardFor: (s) => (s === "greenhouse" ? board.source : undefined) }));
    expect(board.reads).toEqual(["acme"]);
    expect(got.map((c) => [c.title, c.outcome, c.ads[0]!.how])).toEqual([
      ["Staff Engineer", "open", "board"],
      ["Data Engineer", "closed", "board"],
    ]);
    expect(got[1]!.closedAt).toBe(NOW.toISOString());
    expect(roleWithAds(store, role(staff.id))!.ads[0]!.lastSeen).toBe(NOW.toISOString());
  });

  test("a board too big to read to the end says nothing about a missing ad: its details call decides", async () => {
    const staff = ad("greenhouse", "acme", 1, "Staff Engineer");
    const { store, role } = setup([staff]);
    const board = fakeBoard(() => [], { totalAds: 5000 });
    const got = await checkRoles(store, [role(staff.id)], base({ boardFor: () => board.source, detailsFor: () => async () => null }));
    expect(got[0]!.outcome).toBe("closed");
    expect(got[0]!.ads[0]!.how).toBe("details");
  });

  test("a details call: gone is closed, an answer is open (and seen now), an error is failed", async () => {
    const a = ad("reed", "gb", 1, "Analyst");
    const b = ad("reed", "gb", 2, "Planner");
    const c = ad("reed", "gb", 3, "Driver");
    const { store, role } = setup([a, b, c]);
    const details = async (j: Job) => {
      if (j.id === a.id) return null;
      if (j.id === b.id) return { ...j, description: "The whole ad." };
      throw new Error("Reed didn't answer");
    };
    const got = await checkRoles(store, [role(a.id), role(b.id), role(c.id)], base({ detailsFor: () => details }));
    expect(got.map((x) => x.outcome)).toEqual(["closed", "open", "failed"]);
    expect(got[2]!.ads[0]!.why).toBe("Reed didn't answer");
    const planner = roleWithAds(store, role(b.id))!.ads[0]!;
    expect([planner.lastSeen, planner.job.description, planner.job.textReadAt]).toEqual([NOW.toISOString(), "The whole ad.", NOW.toISOString()]);
  });

  test("seen open in the last day isn't asked about again, unless --again", async () => {
    const a = ad("reed", "gb", 1, "Analyst");
    const { store, role } = setup([a]);
    let calls = 0;
    const details = async (j: Job) => (calls++, j);
    const soon = new Date("2026-12-01T20:00:00.000Z");
    expect((await checkRoles(store, [role(a.id)], base({ now: soon, detailsFor: () => details })))[0]!.ads[0]!.how).toBe("recent");
    expect(calls).toBe(0);
    await checkRoles(store, [role(a.id)], base({ now: soon, againAfterHours: 0, detailsFor: () => details }));
    expect(calls).toBe(1);
  });

  test("no route means open the link; a passed closing date is said as that, never as closed", async () => {
    const a = ad("adzuna", "gb", 1, "Analyst");
    const b = ad("adzuna", "gb", 2, "Planner", { closesAt: "2026-12-02" });
    const { store, role } = setup([a, b]);
    const got = await checkRoles(store, [role(a.id), role(b.id)], base({}));
    expect(got.map((x) => [x.outcome, x.url])).toEqual([
      ["cant-check", a.url],
      ["closing-date-passed", b.url],
    ]);
    expect(roleWithAds(store, role(b.id))!.ads[0]!.closedAt).toBeUndefined();
    // A job added by hand was never seen at a source: never "seen open recently".
    const own = ad("self", "acme", 1, "Planner");
    const hand = setup([own]);
    expect((await checkRoles(hand.store, [hand.role(own.id)], base({ now: new Date(T0) })))[0]).toMatchObject({ outcome: "cant-check", ads: [{ how: "none", why: "added by hand" }] });
  });

  test("at most 3 details calls for one job, however many places it's posted in", async () => {
    const ads = [1, 2, 3, 4, 5].map((n) => ad("reed", "gb", n, "Analyst", { locations: [`Town ${n}`] }));
    const { store, role } = setup(ads);
    let calls = 0;
    const got = await checkRoles(store, [role(ads[0]!.id)], base({ detailsFor: () => async () => (calls++, null) }));
    expect(calls).toBe(3);
    expect(got[0]!.ads.map((x) => x.result)).toEqual(["closed", "closed", "closed", "unknown", "unknown"]);
    expect(got[0]!.outcome).toBe("cant-check");
  });

  test("the jobs a search keeps an eye on are the saved ones", () => {
    const a = ad("reed", "gb", 1, "Analyst");
    const b = ad("reed", "gb", 2, "Planner");
    const store = openStore(":memory:");
    const saved = saveJobs(store, [a, b], { seenAt: T0, sighting: (j) => companySighting(j, T0), search: { person: "sam", search: "ops" } });
    setRoleState(store, { person: "sam", search: "ops", roleId: saved.byJob.get(b.id)!.roleId, state: "saved", by: "person" });
    expect(watchedRoles(store, "sam", "ops")).toEqual([saved.byJob.get(b.id)!.roleId]);
  });
});

describe("closing dates and applications", () => {
  test("working days go backwards too", () => {
    expect(addWorkingDays("2026-12-07", -3)).toBe("2026-12-02");
  });

  test("an application not sent yet is due 3 working days before the ad closes; a sent one isn't", () => {
    const t = { state: "drafting", sent: [], stages: [], replies: [], contacts: [], notesSent: [] } as unknown as Tracked;
    expect(dueFor(t, { closesAt: "2026-12-11" })).toEqual([expect.objectContaining({ kind: "apply-by", on: "2026-12-08", until: "2026-12-11" })]);
    expect(dueFor(t)).toEqual([]);
    expect(dueFor({ ...t, state: "sent" } as Tracked, { closesAt: "2026-12-11", reminders: { checkin: 0, askNoReply: 0 } }).filter((d) => d.kind === "apply-by")).toEqual([]);
  });
});
