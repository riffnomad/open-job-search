import { describe, expect, test } from "bun:test";
import {
  answerNudge,
  briefHash,
  capPerCompany,
  checkFacts,
  checkFit,
  combine,
  companySighting,
  dismissNudges,
  FactsInput,
  factsHash,
  isOwnBoard,
  type Job,
  markSeen,
  NUDGE_AFTER,
  openStore,
  parseFitYaml,
  Preferences,
  prefsHash,
  roleStates,
  roleViews,
  saveFacts,
  saveFit,
  savedFacts,
  saveJobs,
  saveTold,
  settlePair,
  setRoleState,
  todoFor,
  toldFor,
  boardLines,
  boardSays,
  withTold,
  parseTold,
} from "../src/index.ts";

// A made-up search, company and ads.
const who = { person: "sam", search: "backend" };
const T = "2026-11-01T10:00:00.000Z";
const NOW = new Date("2026-11-10T10:00:00.000Z");
const AD = `Backend Engineer (Go)
Northwind Labs is hiring a Backend Engineer.
Hybrid: 2 days a week in our Leeds office.
Salary: £70,000 – £85,000 per year.
Requirements:
- 5+ years building backend services
- Strong Go experience`;
const BRIEF = `Headline: Backend engineer
## Backend Engineer at a fintech
- Backend Engineer: 6 years, current
- Built payment services in Go`;
const prefs = (over: Record<string, unknown> = {}) => Preferences.parse({ salary: { min: 60000, target: 90000, currency: "GBP", period: "year" }, priorities: ["pay", "flexibility"], workMode: ["hybrid"], ...over });

const job = (n: number, over: Partial<Job> = {}): Job => ({
  id: `greenhouse:northwind:${n}`,
  source: "greenhouse",
  board: "northwind",
  company: "Northwind Labs",
  title: `Backend Engineer ${n}`,
  locations: ["Leeds"],
  url: `https://example.com/${n}`,
  pay: [],
  description: AD.replace("Backend Engineer (Go)", `Backend Engineer ${n}`),
  ...over,
});

function setup(n = 3, seenAt = T) {
  const store = openStore(":memory:");
  const jobs = Array.from({ length: n }, (_, i) => job(i + 1));
  const saved = saveJobs(store, jobs, { seenAt, sighting: (j) => companySighting(j, seenAt), search: who });
  const ids = jobs.map((j) => saved.byJob.get(j.id)!.roleId);
  return { store, ids, jobs };
}

/** Facts and a fit saved for a role, as jobs facts and jobs fit would. */
function judge(store: ReturnType<typeof setup>["store"], roleId: number, j: Job, p = prefs()) {
  const ad = { title: j.title, company: j.company, text: j.description! };
  const check = checkFacts(
    FactsInput.parse({
      workMode: { value: "hybrid", quote: "Hybrid: 2 days a week" },
      pay: { value: { min: 70000, max: 85000, currency: "GBP", period: "year" }, quote: "Salary: £70,000 – £85,000 per year" },
      requirements: [
        { text: "5+ years backend", kind: "skill", importance: "must", quote: "5+ years building backend services" },
        { text: "Go", kind: "skill", importance: "must", quote: "Strong Go experience" },
      ],
    }),
    ad,
  );
  saveFacts(store, { roleId, adId: j.id, text: j.description!, check, by: "agent" });
  const facts = savedFacts(store, roleId)!;
  const input = parseFitYaml(
    JSON.stringify({
      priorities: [{ priority: "flexibility", verdict: "meets", quote: "Hybrid: 2 days a week", why: "hybrid, as they want" }],
      requirements: [
        { id: "r1", verdict: "strong", profile: "Backend Engineer: 6 years, current", why: "6 years" },
        { id: "r2", verdict: "strong", profile: "Built payment services in Go", why: "Go at work" },
      ],
      level: { verdict: "same" },
    }),
  );
  const fit = checkFit(input, { facts: facts.facts, adText: j.description!, brief: BRIEF, preferences: p }).fit;
  const evaluation = combine({ facts: facts.facts, fit, preferences: p, fullText: true });
  saveFit(store, { ...who, roleId, hashes: { facts: factsHash(facts), profile: briefHash(BRIEF), prefs: prefsHash(p) }, fit, evaluation, by: "agent" });
  return evaluation;
}

const views = (store: ReturnType<typeof setup>["store"], p = prefs(), brief = BRIEF) => roleViews(store, { ...who, brief, preferences: p, isOwnBoard, asked: () => false, now: NOW });

describe("the person's calls on a job", () => {
  test("new until shown; saved, dismissed with a reason, restored; only roles the search has found", () => {
    const { store, ids } = setup();
    expect([...roleStates(store, who.person, who.search).values()].map((s) => s.state)).toEqual(["new", "new", "new"]);
    markSeen(store, who.person, who.search, [ids[0]!], NOW);
    expect(roleStates(store, who.person, who.search).get(ids[0]!)).toMatchObject({ state: "seen", at: NOW.toISOString() });

    setRoleState(store, { ...who, roleId: ids[1]!, state: "saved", by: "person", why: "great team", now: NOW });
    setRoleState(store, { ...who, roleId: ids[2]!, state: "dismissed", reason: "too-junior", why: "mid-level", band: "good", by: "person", now: NOW });
    // Showing them again doesn't undo the person's calls.
    markSeen(store, who.person, who.search, ids, NOW);
    const s = roleStates(store, who.person, who.search);
    expect(s.get(ids[1]!)).toMatchObject({ state: "saved", why: "great team", by: "person" });
    expect(s.get(ids[2]!)).toEqual({ state: "dismissed", reason: "too-junior", why: "mid-level", by: "person", at: NOW.toISOString(), band: "good" });

    expect(setRoleState(store, { ...who, roleId: ids[2]!, state: "seen", by: "person" })).toMatchObject({ state: "seen" });
    expect(roleStates(store, who.person, who.search).get(ids[2]!)!.reason).toBeUndefined();
    expect(() => setRoleState(store, { ...who, search: "other", roleId: ids[0]!, state: "saved", by: "person" })).toThrow(/isn't one this search has found/);
    expect(() => setRoleState(store, { ...who, roleId: ids[0]!, state: "dismissed", reason: "boring" as never, by: "person" })).toThrow(/isn't a reason/);
  });

  test(`the same reason ${NUDGE_AFTER} times suggests looking at a preference; never for "judgment" or "other"; asked again only after more`, () => {
    const { store, ids } = setup(8);
    const dismiss = (id: number, reason: string, at: string) => setRoleState(store, { ...who, roleId: id, state: "dismissed", reason: reason as never, by: "person", now: new Date(at) });
    dismiss(ids[0]!, "too-junior", "2026-11-02T00:00:00Z");
    dismiss(ids[1]!, "too-junior", "2026-11-03T00:00:00Z");
    dismiss(ids[2]!, "judgment", "2026-11-03T00:00:00Z");
    dismiss(ids[3]!, "judgment", "2026-11-03T00:00:00Z");
    dismiss(ids[4]!, "judgment", "2026-11-03T00:00:00Z");
    expect(dismissNudges(store, who.person, who.search)).toEqual([]);
    dismiss(ids[5]!, "too-junior", "2026-11-04T00:00:00Z");
    const [n] = dismissNudges(store, who.person, who.search);
    expect(n).toMatchObject({ reason: "too-junior", count: 3, prefs: ["seniority"] });
    expect(n!.roles.map((r) => r.roleId)).toEqual([ids[5]!, ids[1]!, ids[0]!]);

    answerNudge(store, { ...who, reason: "too-junior", answer: "kept", now: new Date("2026-11-05T00:00:00Z") });
    expect(dismissNudges(store, who.person, who.search)).toEqual([]);
    dismiss(ids[6]!, "too-junior", "2026-11-06T00:00:00Z");
    dismiss(ids[7]!, "too-junior", "2026-11-07T00:00:00Z");
    expect(dismissNudges(store, who.person, who.search)).toEqual([]);
    expect(dismissNudges(store, who.person, who.search, 2)[0]).toMatchObject({ count: 2 });
    // Restoring one takes it out of the count.
    setRoleState(store, { ...who, roleId: ids[0]!, state: "seen", by: "person" });
    expect(() => answerNudge(store, { ...who, reason: "nope" as never, answer: "kept" })).toThrow(/isn't a reason/);
  });
});

describe("how each job stands, and what's left to do", () => {
  test("facts, then fit, then a band that holds; stale when the ad, profile or preferences change", () => {
    const { store, ids, jobs } = setup(2);
    let v = views(store).get(ids[0]!)!;
    expect(v).toMatchObject({ facts: "none", fit: "none", open: true, age: { days: 9, stale: false }, state: { state: "new" } });
    expect(todoFor(v)).toMatchObject({ need: "facts", run: `ojs jobs facts ${ids[0]}` });

    const e = judge(store, ids[0]!, jobs[0]!);
    v = views(store).get(ids[0]!)!;
    expect(v.current?.evaluation.band).toBe(e.band);
    expect(todoFor(v)).toBeUndefined();

    // Reordering priorities or raising the minimum: recombined, no AI, still current.
    const higher = prefs({ salary: { min: 90000, currency: "GBP", period: "year" } });
    expect(views(store, higher).get(ids[0]!)!.current?.evaluation.status).toBe("ruled-out");
    // A new priority: partial, asked on its own.
    expect(todoFor(views(store, prefs({ priorities: ["pay", "flexibility", "growth"] })).get(ids[0]!)!)).toMatchObject({ need: "fit", why: "judge growth (priorities added since)" });
    // The profile changed: stale, with the old band as a hint.
    const stale = views(store, prefs(), `${BRIEF}\n- Led a team of 3`).get(ids[0]!)!;
    expect(stale).toMatchObject({ fit: "stale", oldBand: e.band });
    expect(stale.current).toBeUndefined();
    expect(todoFor(stale)!.why).toBe("judge it again: the profile has changed");

    // The ad's words changed: read the facts again first.
    store.db.prepare("UPDATE ads SET data = ? WHERE id = ?").run(JSON.stringify({ ...jobs[0]!, description: `${jobs[0]!.description}\n- Kafka` }), jobs[0]!.id);
    const changed = views(store).get(ids[0]!)!;
    expect(changed).toMatchObject({ facts: "stale", fit: "stale" });
    expect(todoFor(changed)).toMatchObject({ need: "facts", why: "read the facts again: the ad has changed" });
  });

  test("dismissed and closed jobs need nothing; an old ad may be filled", () => {
    const { store, ids, jobs } = setup(3, "2026-09-01T10:00:00.000Z");
    setRoleState(store, { ...who, roleId: ids[0]!, state: "dismissed", reason: "place", by: "person" });
    store.db.prepare("UPDATE ads SET closed_at = ? WHERE id = ?").run("2026-11-05T00:00:00.000Z", jobs[1]!.id);
    const v = views(store);
    expect(todoFor(v.get(ids[0]!)!)).toBeUndefined();
    expect(v.get(ids[1]!)).toMatchObject({ open: false, closedAt: "2026-11-05T00:00:00.000Z" });
    expect(todoFor(v.get(ids[1]!)!)).toBeUndefined();
    expect(v.get(ids[2]!)!.age).toEqual({ days: 70, stale: true });
    expect(todoFor(v.get(ids[2]!)!)?.need).toBe("facts");
  });

  test("a job added by hand for an application made elsewhere has no ad to read", () => {
    const { store } = setup(1);
    const own: Job = { id: "self:globex:platform-engineer", source: "self", board: "self", company: "Globex", title: "Platform Engineer", locations: [], url: "", pay: [] };
    const roleId = saveJobs(store, [own], { seenAt: T, sighting: (j) => companySighting(j, T), search: who }).byJob.get(own.id)!.roleId;
    const v = views(store).get(roleId)!;
    expect(v.handAdded).toBe(true);
    expect(todoFor(v)).toBeUndefined();
  });

  test("a few per company keeps the list varied; the rest are counted", () => {
    const xs = ["Acme", "acme ", "Globex", "ACME", "Initech", "Acme"].map((company, i) => ({ company, i }));
    const { kept, more } = capPerCompany(xs);
    expect(kept.map((x) => x.i)).toEqual([0, 1, 2, 4]);
    expect([...more]).toEqual([["Acme", 2]]);
  });
});

describe("what the employer told them", () => {
  test("pay code can compare counts at once, over the ad's; anything else asks for the job to be judged again", () => {
    const { store, ids, jobs } = setup(1);
    const id = ids[0]!;
    judge(store, id, jobs[0]!);
    expect(todoFor(views(store).get(id)!)).toBeUndefined();

    saveTold(store, who, id, { Pay: "£50K/yr - £55K/yr" }, NOW);
    let v = views(store).get(id)!;
    expect(todoFor(v)).toBeUndefined();
    expect(v.pay).toMatchObject({ min: 50000, max: 55000 });
    expect(v.current!.evaluation.status).toBe("ruled-out");
    expect(v.current!.evaluation.ruledOutBy[0]!.quote).toBe("£50K/yr - £55K/yr");

    // A day rate can't be compared with a yearly one, so the AI has to read it.
    saveTold(store, who, id, { pay: "£400 a day" }, NOW);
    expect(todoFor(views(store).get(id)!)?.why).toContain("the employer's answers have changed");

    saveTold(store, who, id, { pay: null, "No on-call": "one week in six" }, NOW);
    v = views(store).get(id)!;
    expect(v.told).toEqual([{ about: "No on-call", said: "one week in six", at: NOW.toISOString() }]);
    expect(todoFor(v)).toMatchObject({ need: "fit" });
    // Taken back: what was judged before still holds.
    saveTold(store, who, id, { "no on-call": "" }, NOW);
    expect(todoFor(views(store).get(id)!)).toBeUndefined();
    expect(() => saveTold(store, { ...who, search: "other" }, id, { pay: "x" })).toThrow("isn't one this search has found");
    expect(() => parseTold("[pay]")).toThrow("by what it's about");
  });

  test("the AI may quote it, and it goes along when two jobs turn out to be one", () => {
    const { store, ids, jobs } = setup(2);
    const [a, b] = ids as [number, number];
    saveTold(store, who, a, { growth: "a lead role opens in spring" }, NOW);
    saveTold(store, who, b, { growth: "none", hours: "nine to five" }, NOW);
    const board = withTold(boardSays([{ job: jobs[0]! }]), toldFor(store, who, a));
    expect(boardLines(board)).toContain("The employer told them, about growth: a lead role opens in spring");
    const facts = { requirements: [], notes: [] };
    const answer = parseFitYaml(JSON.stringify({ priorities: [{ priority: "growth", verdict: "meets", quote: "a lead role opens in spring" }] }));
    const p = prefs({ priorities: ["growth"] });
    const verdict = (o: object) => checkFit(answer, { facts, adText: AD, brief: BRIEF, preferences: p, ...o }).fit.priorities[0]!.verdict;
    expect([verdict({ board }), verdict({})]).toEqual(["meets", "unknown"]);

    settlePair(store, a, b, "same", "person", undefined, T);
    expect(toldFor(store, who, a).map((t) => t.about).sort()).toEqual(["growth", "hours"]);
  });
});
