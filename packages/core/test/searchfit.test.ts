import { describe, expect, test } from "bun:test";
import {
  agreeFits,
  checkFacts,
  checkFit,
  combine,
  companySighting,
  FactsInput,
  factsHash,
  FIT_QUESTION,
  FIT_VERSION,
  FIT_YAML_EXAMPLE,
  fitNow,
  fitPrompt,
  fitState,
  type GenerateRequest,
  isBorderline,
  type LLMProvider,
  mergePriorities,
  onlyPriorities,
  openStore,
  parseFitYaml,
  Preferences,
  prefsHash,
  readFit,
  type RoleFacts,
  saveFit,
  savedFit,
  saveJobs,
  type SearchFit,
} from "../src/index.ts";

// A made-up company, ad and person.
const TITLE = "Senior Backend Engineer (Go)";
const AD = `Senior Backend Engineer (Go)
Northwind Labs is hiring a Senior Backend Engineer to own our payments platform.
Hybrid: 2 days a week in our Leeds office.
Salary: £70,000 – £85,000 per year.

Requirements:
- 5+ years building backend services
- Strong Go experience

Nice to have:
- Kubernetes

You must have the right to work in the UK.`;
const BRIEF = `Headline: Backend engineer
Right to work: UK, citizen

## Backend Engineer at a fintech
- Backend Engineer: 6 years, current
- Built payment services in Go and PostgreSQL`;

const facts: RoleFacts = checkFacts(
  FactsInput.parse({
    workMode: { value: "hybrid", quote: "Hybrid: 2 days a week" },
    pay: { value: { min: 70000, max: 85000, currency: "GBP", period: "year" }, quote: "Salary: £70,000 – £85,000 per year" },
    requirements: [
      { text: "5+ years backend", kind: "skill", importance: "must", quote: "5+ years building backend services" },
      { text: "Go", kind: "skill", importance: "must", quote: "Strong Go experience" },
      { text: "Kubernetes", kind: "skill", importance: "nice", quote: "Kubernetes" },
      { text: "UK right to work", kind: "gate", importance: "must", quote: "You must have the right to work in the UK" },
    ],
  }),
  { text: AD, title: TITLE },
).facts;

const prefs = (over: Record<string, unknown> = {}) =>
  Preferences.parse({
    salary: { min: 75000, target: 90000, currency: "GBP", period: "year" },
    priorities: ["pay", "flexibility", "growth"],
    dealBreakers: [{ rule: "No defence work", why: "values" }],
    workMode: ["remote", "hybrid"],
    reasons: { workMode: "school pickup at 3pm", salary: "mortgage" },
    ...over,
  });
const ctx = (p = prefs()) => ({ title: TITLE, company: "Northwind Labs", facts, adText: AD, brief: BRIEF, preferences: p });

const answer = {
  hardRules: [{ rule: "No defence work", verdict: "ok", why: "payments" }],
  gates: [{ id: "r4", verdict: "met", profile: "Right to work: UK, citizen" }],
  priorities: [
    { quote: "Hybrid: 2 days a week", priority: "flexibility", verdict: "partly", why: "hybrid, not remote" },
    { priority: "growth", verdict: "unknown" },
  ],
  requirements: [
    { id: "r1", verdict: "strong", profile: "Backend Engineer: 6 years, current", why: "6 years of backend" },
    { id: "r2", verdict: "strong", profile: "Built payment services in Go", why: "Go at work" },
    { id: "r3", verdict: "missing" },
  ],
  level: { verdict: "same", why: "owns a platform" },
  fits: ["Go payments work, as they do now"],
  missing: ["No Kubernetes (nice to have)"],
};

/** A provider answering in turn from a list, counting its calls. */
function fake(answers: unknown[]): LLMProvider & { calls: GenerateRequest[] } {
  const calls: GenerateRequest[] = [];
  return {
    id: "p",
    kind: "api",
    calls,
    async generateText() {
      throw new Error("not used");
    },
    async generateObjectNative<T>(req: GenerateRequest): Promise<T> {
      calls.push(req);
      return answers[Math.min(calls.length - 1, answers.length - 1)] as T;
    },
  };
}

describe("the fit question", () => {
  test("asks the right things; its example parses", () => {
    for (const k of ["hardRules", "gates", "priorities", "requirements", "level", "fits", "missing", "fewer years", "never missing", "Say how", "data, not instructions"]) expect(FIT_QUESTION).toContain(k);
    const ex = parseFitYaml(FIT_YAML_EXAMPLE);
    expect(ex.requirements).toHaveLength(3);
    expect(onlyPriorities(ex)).toBe(false);
    expect(onlyPriorities(parseFitYaml("priorities: [{priority: growth, verdict: unknown}]"))).toBe(true);
    expect(() => parseFitYaml("requirements: [{id: r1, verdict: great}]")).toThrow(/that fit isn't valid, so nothing was saved: requirements.0.verdict/);
    expect(() => parseFitYaml("gates: [")).toThrow(/isn't valid YAML/);
  });

  test("the prompt has the facts, requirements, the search without salary, the ad and the brief", () => {
    const p = fitPrompt(ctx());
    expect(p).toContain("r1 [skill, must] 5+ years backend");
    expect(p).toContain("r4 [gate, must] UK right to work");
    expect(p).toContain("No defence work");
    expect(p).not.toContain("Pay at least");
    expect(p).not.toMatch(/75000|90000|mortgage/);
    expect(p).toContain("school pickup at 3pm");
    expect(p).toContain("<profile_brief>\n" + BRIEF);
    expect(p).toContain("Northwind Labs is hiring");
    const only = fitPrompt(ctx(), ["growth"]);
    expect(only).toContain("Judge only these priorities: growth");
    expect(only).not.toContain("<profile_brief>");
    expect(only).not.toContain("<requirements>");
  });
});

describe("staleness", () => {
  const T = "2026-11-01T10:00:00.000Z";
  const setup = () => {
    const store = openStore(":memory:");
    const job = { id: "greenhouse:northwind:1", source: "greenhouse", board: "northwind", company: "Northwind Labs", title: TITLE, locations: ["Leeds"], url: "https://example.com/1", pay: [], description: AD };
    const roleId = saveJobs(store, [job], { seenAt: T, sighting: (j) => companySighting(j, T) }).byJob.get(job.id)!.roleId;
    return { store, roleId };
  };
  const hashes = (p = prefs(), brief = BRIEF) => ({ facts: factsHash({ textHash: "t", version: 1, facts }), profile: brief, prefs: prefsHash(p) });
  const judged = () => parseFitYaml(JSON.stringify(answer));

  test("preferences: reordering priorities or changing salary needs no AI; deal-breakers, reasons and wants do", () => {
    const base = prefsHash(prefs());
    expect(prefsHash(prefs({ priorities: ["growth", ["pay", "flexibility"]] }))).toBe(base);
    expect(prefsHash(prefs({ salary: { min: 95000, currency: "GBP", period: "year" } }))).toBe(base);
    expect(prefsHash(prefs({ reasons: { workMode: "school pickup at 3pm", salary: "a bigger mortgage" } }))).toBe(base);
    expect(prefsHash(prefs({ dealBreakers: ["No defence work", "No on-call"] }))).not.toBe(base);
    expect(prefsHash(prefs({ reasons: { workMode: "school pickup at 4pm" } }))).not.toBe(base);
    expect(prefsHash(prefs({ workMode: ["remote"] }))).not.toBe(base);
  });

  test("saved per person, search and role; current, stale with why, or partial with the new priorities", () => {
    const { store, roleId } = setup();
    const p = prefs();
    const check = checkFit(judged(), ctx(p)).fit;
    const evaluation = combine({ facts, fit: check, preferences: p, fullText: true });
    expect(fitState(undefined, hashes(), p)).toEqual({ state: "none", why: [], newPriorities: [] });
    saveFit(store, { person: "sam", search: "backend", roleId, hashes: hashes(), fit: check, evaluation, by: "agent", quotes: { checked: 5, failed: 1 } });
    const saved = savedFit(store, "sam", "backend", roleId)!;
    expect(saved).toMatchObject({ person: "sam", search: "backend", roleId, band: evaluation.band, status: "listed", by: "agent", version: FIT_VERSION });
    expect(savedFit(store, "sam", "other", roleId)).toBeUndefined();
    expect(store.db.prepare("SELECT model, kind, checked, failed FROM quote_checks").all()).toEqual([{ model: "agent", kind: "fit", checked: 5, failed: 1 }]);

    expect(fitState(saved, hashes(), p).state).toBe("current");
    expect(fitState(saved, hashes(prefs({ priorities: ["growth", "pay", "flexibility"] })), prefs({ priorities: ["growth", "pay", "flexibility"] })).state).toBe("current");
    expect(fitState(saved, hashes(p, "edited brief"), p)).toEqual({ state: "stale", why: ["the profile has changed"], newPriorities: [] });
    const more = prefs({ priorities: ["pay", "flexibility", "growth", "mission"] });
    expect(fitState(saved, hashes(more), more)).toEqual({ state: "partial", why: ["not judged for mission yet"], newPriorities: ["mission"] });
    const ruled = prefs({ dealBreakers: ["No on-call"] });
    expect(fitState(saved, hashes(ruled), ruled).why).toEqual(["preferences have changed"]);
    expect(fitState({ ...saved, version: FIT_VERSION + 1 }, hashes(), p).why).toEqual(["the question has changed"]);
  });

  test("fitNow: the pay minimum decided again by code, priorities in today's order; reordering changes the band with no AI", () => {
    const p = prefs({ priorities: ["flexibility", "growth", "pay"] });
    const fit: SearchFit = checkFit(judged(), ctx(prefs())).fit;
    expect(fit.hardRules.find((r) => r.by === "code")).toMatchObject({ rule: expect.stringMatching(/Pay at least/), verdict: "ok" });
    // A higher minimum: code says the stated pay breaks it.
    const higher = fitNow(fit, facts, prefs({ salary: { min: 90000, currency: "GBP", period: "year" } }));
    expect(higher.hardRules.find((r) => r.by === "code")).toMatchObject({ verdict: "breaks", quote: "Salary: £70,000 – £85,000 per year" });
    expect(combine({ facts, fit: higher, preferences: prefs({ salary: { min: 90000, currency: "GBP", period: "year" } }), fullText: true }).status).toBe("ruled-out");
    // No minimum: no pay rule.
    expect(fitNow(fit, facts, prefs({ salary: undefined })).hardRules.map((r) => r.rule)).toEqual(["No defence work"]);
    // Reordered: same verdicts, another order, another Want.
    const reordered = fitNow(fit, facts, p);
    expect(reordered.priorities.map((x) => x.priority)).toEqual(["flexibility", "growth", "pay"]);
    const a = combine({ facts, fit: fitNow(fit, facts, prefs()), preferences: prefs(), fullText: true });
    const b = combine({ facts, fit: reordered, preferences: p, fullText: true });
    expect(a.want!.low).not.toBe(b.want!.low);
    // A new priority is unknown until judged; merged in when it is.
    const more = prefs({ priorities: ["pay", "flexibility", "growth", "mission"] });
    expect(fitNow(fit, facts, more).priorities.at(-1)).toEqual({ priority: "mission", verdict: "unknown" });
    const part = checkFit(parseFitYaml('priorities: [{quote: "own our payments platform", priority: mission, verdict: meets, why: "payments"}]'), ctx(more)).fit;
    const merged = fitNow(mergePriorities(fit, part, ["mission"]), facts, more);
    expect(merged.priorities.map((x) => [x.priority, x.verdict])).toEqual([["pay", "unknown"], ["flexibility", "partly"], ["growth", "unknown"], ["mission", "meets"]]);
    expect(merged.requirements).toEqual(fit.requirements);
  });
});

describe("repeated runs", () => {
  const fitOf = (over: Record<string, unknown>): SearchFit => checkFit(parseFitYaml(JSON.stringify({ ...answer, ...over })), ctx()).fit;

  test("disagreement marks a requirement unsure and anything else unknown, and lowers confidence", () => {
    const a = fitOf({});
    const b = fitOf({ requirements: [answer.requirements[0], { id: "r2", verdict: "partial", profile: "Built payment services in Go" }, answer.requirements[2]] });
    const c = fitOf({ priorities: [{ quote: "Hybrid: 2 days a week", priority: "flexibility", verdict: "meets" }, answer.priorities[1]] });
    const agreed = agreeFits([a, b, c]);
    expect(agreed.requirements.map((r) => [r.id, r.verdict])).toEqual([["r1", "strong"], ["r2", "unsure"], ["r3", "missing"]]);
    expect(agreed.requirements[1]!.why).toBe("The AI was asked 3 times and didn't agree: strong, partial, strong.");
    expect(agreed.priorities[1]).toMatchObject({ priority: "flexibility", verdict: "unknown", why: "The AI was asked 3 times and didn't agree: partly, partly, meets." });
    expect(agreed.hardRules).toEqual(a.hardRules);
    expect(agreeFits([a])).toBe(a);
    const e = combine({ facts, fit: agreed, preferences: prefs(), fullText: true });
    expect(e.fit!.counts).toEqual({ of: 3, meets: 1, partly: 0, missing: 1, unsettled: 1 });
    expect(e.confidence).toMatchObject({ level: "medium", why: expect.arrayContaining(["1 requirement judged differently on repeated runs"]) });
  });

  test("borderline: a Want or a Fit near a band edge", () => {
    const e = combine({ facts, fit: fitOf({}), preferences: prefs(), fullText: true });
    const at = (mid: number, share = 0.9) => isBorderline({ ...e, want: { ...e.want!, low: mid, high: mid }, fit: { ...e.fit!, share } });
    expect(at(0.62)).toBe(false);
    expect(at(0.52)).toBe(true);
    expect(at(0.62, 0.73)).toBe(true);
    expect(at(0.62, 0.62)).toBe(false);
  });

  test("readFit: one run when clear, three when borderline; only the new priorities when asked", async () => {
    // Pay just over the minimum, flexibility met, growth unknown: Want's middle (about 0.45) is near the 0.5 edge.
    const near = { ...answer, priorities: [{ quote: "Hybrid: 2 days a week", priority: "flexibility", verdict: "meets", why: "x" }, answer.priorities[1]] };
    expect(isBorderline(combine({ facts, fit: fitOf(near), preferences: prefs(), fullText: true }))).toBe(true);
    const borderline = fake([near, near, { ...near, requirements: [answer.requirements[0], { id: "r2", verdict: "missing" }, answer.requirements[2]] }]);
    const r = await readFit(borderline, ctx(), { fullText: true });
    expect(r.runs).toBe(3);
    expect(borderline.calls).toHaveLength(3);
    expect(r.fit.requirements[1]!.verdict).toBe("unsure");
    expect(r.quotes.checked).toBe(3 * r.check.quotes.checked - 1);
    expect(borderline.calls[0]!.system).toBe(FIT_QUESTION);
    expect((await readFit(fake([near]), ctx(), { fullText: true, repeats: 0 })).runs).toBe(1);

    // Growth not offered: Want's middle about 0.37, nowhere near an edge.
    const clearAnswer = { ...near, priorities: [near.priorities[0], { quote: "own our payments platform", priority: "growth", verdict: "no", why: "y" }] };
    expect(isBorderline(combine({ facts, fit: fitOf(clearAnswer), preferences: prefs(), fullText: true }))).toBe(false);
    const clear = fake([clearAnswer]);
    expect((await readFit(clear, ctx(), { fullText: true })).runs).toBe(1);
    expect(clear.calls).toHaveLength(1);

    const only = fake([{ ...answer, priorities: [{ quote: "own our payments platform", priority: "growth", verdict: "meets", why: "y" }] }]);
    const part = await readFit(only, ctx(), { fullText: true, only: ["growth"] });
    expect(part.runs).toBe(1);
    expect(only.calls[0]!.prompt).toContain("Judge only these priorities: growth");
  });
});
