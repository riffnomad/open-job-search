import { describe, expect, test } from "bun:test";
import {
  adAge,
  adTextHash,
  agreeFits,
  bandOf,
  checkFacts,
  checkFit,
  combine,
  compareEvaluations,
  type Evaluation,
  FactsInput,
  findQuote,
  fitShare,
  type Importance,
  openStore,
  payBreaksMinimum,
  payValue,
  Preferences,
  type RoleFacts,
  RoleFitInput,
  sayAskAbout,
  type SearchFit,
  STORE_VERSION,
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
- Experience with PostgreSQL

Nice to have:
- Kubernetes

Benefits:
- Generous pension

You must have the right to work in the UK. We don’t offer visa sponsorship.`;

const BRIEF = `Backend engineer, 6 years.
- Built payment services in Go and PostgreSQL at a fintech, 2019 to now.
- Earlier: 3 years running a bar, managing a team of 5.
Right to work: UK citizen.`;

const prefs = (over: Record<string, unknown> = {}) =>
  Preferences.parse({ salary: { min: 75000, target: 90000 }, priorities: ["pay", "flexibility", "growth"], dealBreakers: ["No defence work"], ...over });

const facts = (input: Record<string, unknown>) => checkFacts(FactsInput.parse(input), { text: AD, title: TITLE });

const goodFacts = () =>
  facts({
    workMode: { value: "hybrid", quote: "Hybrid: 2 days a week" },
    officeDays: { value: 2, quote: "2 days a week in our Leeds office" },
    places: { value: ["Leeds"], quote: "our Leeds office" },
    pay: { value: { min: 70000, max: 85000, currency: "gbp", period: "year" }, quote: "Salary: £70,000 – £85,000 per year" },
    visa: { value: "no", quote: "We don't offer visa sponsorship" },
    requirements: [
      { text: "5+ years of backend", kind: "skill", importance: "must", quote: "5+ years building backend services" },
      { text: "Go", kind: "skill", importance: "must", quote: "Strong Go experience" },
      { text: "PostgreSQL", kind: "skill", importance: "should", quote: "Experience with PostgreSQL" },
      { text: "UK right to work", kind: "gate", importance: "must", quote: "You must have the right to work in the UK" },
    ],
  }).facts;

describe("quotes", () => {
  test("case, spacing, line breaks, quote marks and dashes don't count; the words do", () => {
    expect(findQuote(AD, "salary: £70,000 - £85,000 PER YEAR").ok).toBe(true);
    expect(findQuote(AD, "We don't offer visa sponsorship").ok).toBe(true);
    expect(findQuote(AD, "Strong   Go\nexperience").ok).toBe(true);
    expect(findQuote(AD, "We offer visa sponsorship").ok).toBe(false);
    expect(findQuote(AD, "Strong Rust experience")).toEqual({ ok: false, why: "not in the text" });
  });

  test("an ellipsis skips text, but the pieces must come in order", () => {
    expect(findQuote(AD, "Requirements: … Strong Go experience").ok).toBe(true);
    expect(findQuote(AD, "Requirements... Kubernetes").ok).toBe(true);
    expect(findQuote(AD, "Strong Go experience … Requirements").ok).toBe(false);
  });

  test("a quote too short to mean anything fails", () => {
    expect(findQuote(AD, "a")).toEqual({ ok: false, why: "too short" });
    expect(findQuote(AD, " … ")).toEqual({ ok: false, why: "too short" });
    expect(findQuote(AD, "Go").ok).toBe(true);
  });
});

describe("what the ad says", () => {
  test("facts with real quotes are kept; a made-up quote makes the fact unknown", () => {
    const r = facts({
      workMode: { value: "remote", quote: "Fully remote, work from anywhere" },
      places: { value: ["Leeds"], quote: "our Leeds office" },
      visa: "unknown",
      start: null,
      level: { scope: { value: "the payments platform", quote: "own our payments platform" }, years: { value: 8, quote: "8+ years" } },
    });
    expect(r.facts.workMode).toBeUndefined();
    expect(r.facts.places).toEqual({ value: ["Leeds"], quote: "our Leeds office" });
    expect(r.facts.visa).toBeUndefined();
    expect(r.facts.level).toEqual({ scope: { value: "the payments platform", quote: "own our payments platform" } });
    expect(r.dropped.map((d) => d.fact)).toEqual(["workMode", "level.years"]);
    expect(r.quotes).toEqual({ checked: 4, failed: 2 });
  });

  test("must needs the ad's own words, a requirements heading or the title", () => {
    const r = facts({
      requirements: [
        { text: "Go", kind: "skill", importance: "must", quote: "Strong Go experience" }, // under "Requirements:"
        { text: "Go, from the title", kind: "skill", importance: "must", quote: "Backend Engineer (Go)" },
        { text: "Right to work", kind: "gate", importance: "must", quote: "You must have the right to work in the UK" },
        { text: "Payments", kind: "skill", importance: "must", quote: "own our payments platform" }, // no such words
        { text: "Kubernetes", kind: "skill", importance: "should", quote: "Kubernetes" }, // under "Nice to have:"
        { text: "Pension", kind: "skill", importance: "must", quote: "Generous pension" }, // under "Benefits:"
        { text: "Testing", kind: "skill", importance: "must", inferred: true },
        { text: "Made up", kind: "skill", importance: "must", quote: "10 years of Rust" },
      ],
    });
    expect(r.facts.requirements.map((q) => [q.id, q.text, q.importance])).toEqual([
      ["r1", "Go", "must"],
      ["r2", "Go, from the title", "must"],
      ["r3", "Right to work", "must"],
      ["r4", "Payments", "should"],
      ["r5", "Kubernetes", "nice"],
      ["r6", "Pension", "should"],
      ["r7", "Testing", "should"],
    ]);
    expect(r.facts.requirements[6]!.inferred).toBe(true);
    expect(r.lowered.map((l) => [l.id, l.from, l.to])).toEqual([
      ["r4", "must", "should"],
      ["r5", "should", "nice"],
      ["r6", "must", "should"],
      ["r7", "must", "should"],
    ]);
    expect(r.dropped.map((d) => d.quote)).toEqual(["10 years of Rust"]);
  });

  test("the schema refuses what can't be checked", () => {
    expect(FactsInput.safeParse({ requirements: [{ text: "Go", kind: "skill", importance: "must" }] }).success).toBe(false);
    const many = Array.from({ length: 13 }, (_, i) => ({ text: `R${i}`, kind: "skill", importance: "nice", inferred: true }));
    expect(FactsInput.safeParse({ requirements: many }).success).toBe(false);
    expect(FactsInput.safeParse({ pay: { value: { currency: "GBP", period: "year" }, quote: "x" } }).success).toBe(false);
    expect(FactsInput.safeParse({ pay: { value: { min: 90, max: 80, currency: "GBP", period: "year" }, quote: "x" } }).success).toBe(false);
  });

  test("the ad's hash ignores spacing, not words", () => {
    expect(adTextHash("Strong  Go\nexperience")).toBe(adTextHash("strong go experience"));
    expect(adTextHash("Strong Go experience")).not.toBe(adTextHash("Strong Rust experience"));
  });
});

describe("what it means for a search", () => {
  const fit = (input: Record<string, unknown>, over: { facts?: RoleFacts; preferences?: Preferences } = {}) =>
    checkFit(RoleFitInput.parse(input), { facts: over.facts ?? goodFacts(), adText: AD, brief: BRIEF, preferences: over.preferences ?? prefs() });

  test("code decides the pay minimum from the numbers, whatever the AI said", () => {
    const r = fit({ hardRules: [{ rule: "Pay at least 75,000 GBP a year", verdict: "breaks", quote: "£70,000" }] });
    expect(r.fit.hardRules.find((h) => h.by === "code")).toMatchObject({ verdict: "ok", quote: "Salary: £70,000 – £85,000 per year" });
    const pay = { min: 70000, max: 85000, currency: "GBP", period: "year" as const };
    expect(payBreaksMinimum(pay, prefs().salary)).toBe("ok");
    expect(payBreaksMinimum({ ...pay, max: 74000 }, prefs().salary)).toBe("breaks");
    expect(payBreaksMinimum({ ...pay, currency: "USD" }, prefs().salary)).toBe("unknown");
    expect(payBreaksMinimum({ ...pay, period: "day" }, prefs().salary)).toBe("unknown");
    expect(payBreaksMinimum(undefined, prefs().salary)).toBe("unknown");
  });

  test("breaking a rule needs the ad's words; left out is unknown", () => {
    const r = fit({ hardRules: [{ rule: "no defence work.", verdict: "breaks", quote: "We build missiles" }, { rule: "No crypto", verdict: "ok" }] });
    expect(r.fit.hardRules[0]).toEqual({ rule: "No defence work", verdict: "unknown", by: "ai" });
    expect(r.unmatched).toEqual(['hard rule "No crypto"']);
    expect(fit({}).fit.hardRules[0]).toEqual({ rule: "No defence work", verdict: "unknown", by: "ai" });
    expect(fit({ hardRules: [{ rule: "No defence work", verdict: "ok" }] }).fit.hardRules[0]!.verdict).toBe("ok");
  });

  test("gates and skills need the profile line behind them", () => {
    const r = fit({
      gates: [{ id: "r4", verdict: "unmet", profile: "Needs a visa", why: "made up" }],
      requirements: [
        { id: "r1", verdict: "strong", profile: "Backend engineer, 6 years.", why: "6 years of backend work" },
        { id: "r2", verdict: "strong", profile: "Ten years of Go at Google" },
        { id: "r3", verdict: "missing" },
        { id: "r9", verdict: "strong", profile: "x" },
      ],
    });
    expect(r.fit.gates).toEqual([{ id: "r4", text: "UK right to work", verdict: "unknown", quote: "You must have the right to work in the UK", why: "made up" }]);
    expect(r.fit.requirements.map((q) => [q.id, q.verdict])).toEqual([["r1", "strong"], ["r2", "unknown"], ["r3", "missing"]]);
    expect(r.unmatched).toEqual(["requirement r9"]);
    expect(r.quotes).toEqual({ checked: 3, failed: 2 });
    expect(r.lowered).toEqual([]);
    // Strong without saying how the line shows it: partial.
    const bare = fit({ requirements: [{ id: "r1", verdict: "strong", profile: "Backend engineer, 6 years." }] });
    expect(bare.fit.requirements[0]!.verdict).toBe("partial");
    expect(bare.lowered).toEqual([{ id: "r1", text: expect.any(String), why: expect.stringMatching(/strong needs a why/) }]);
    const met = fit({ gates: [{ id: "r4", verdict: "met", profile: "Right to work: UK citizen." }] });
    expect(met.fit.gates[0]!.verdict).toBe("met");
    // Unmet can rest on a why alone: a brief can't quote what someone doesn't hold. Met can't.
    const absent = fit({ gates: [{ id: "r4", verdict: "unmet", why: "the brief lists no right to work" }] });
    expect(absent.fit.gates[0]).toMatchObject({ verdict: "unmet", why: "the brief lists no right to work" });
    expect(absent.fit.gates[0]!.profile).toBeUndefined();
    expect(fit({ gates: [{ id: "r4", verdict: "unmet" }] }).fit.gates[0]!.verdict).toBe("unknown");
    expect(fit({ gates: [{ id: "r4", verdict: "met", why: "surely" }] }).fit.gates[0]!.verdict).toBe("unknown");
  });

  test("every priority is there, unknown unless the ad's words back it", () => {
    const r = fit({
      priorities: [
        { quote: "Hybrid: 2 days a week", priority: "Flexibility", verdict: "partly" },
        { quote: "Unlimited learning budget", priority: "growth", verdict: "meets" },
        { priority: "mission", verdict: "meets", quote: "payments platform" },
      ],
    });
    expect(r.fit.priorities.map((p) => [p.priority, p.verdict])).toEqual([["pay", "unknown"], ["flexibility", "partly"], ["growth", "unknown"]]);
    expect(r.unmatched).toEqual(['priority "mission"']);
  });
});

describe("pay on the person's own scale", () => {
  const salary = prefs().salary;
  const pay = (min: number, max = min) => ({ min, max, currency: "GBP", period: "year" as const });
  test("minimum 0, target 0.8, rising ever more slowly above, from the middle of the range", () => {
    expect(payValue(pay(75000), salary).value).toBe(0);
    expect(payValue(pay(60000), salary).value).toBe(0);
    expect(payValue(pay(90000), salary).value).toBeCloseTo(0.8);
    expect(payValue(pay(80000, 100000), salary).value).toBeCloseTo(0.8);
    expect(payValue(pay(82500), salary).value).toBeCloseTo(0.4);
    expect(payValue(pay(135000), salary).value).toBeCloseTo(1);
    expect(payValue(pay(500000), salary).value).toBe(1);
    const a = payValue(pay(100000), salary).value! - payValue(pay(90000), salary).value!;
    const b = payValue(pay(110000), salary).value! - payValue(pay(100000), salary).value!;
    expect(b).toBeLessThan(a);
  });

  test("not comparable across currencies or periods; wide ranges flagged", () => {
    expect(payValue({ ...pay(100000), currency: "USD" }, salary)).toEqual({ middle: 100000, flags: ["pay is in USD a year, theirs in GBP a year"] });
    expect(payValue(pay(50000, 120000), salary).flags).toEqual(["a very wide pay range"]);
    expect(payValue(undefined, salary)).toEqual({ flags: [] });
    expect(payValue(pay(90000), undefined).value).toBeUndefined();
  });

  test("with only a minimum or only a target, the other is assumed", () => {
    expect(payValue(pay(100000), { ...salary!, target: undefined }).value).toBeCloseTo(0.8);
    expect(payValue(pay(67500), { ...salary!, min: undefined }).value).toBe(0);
  });
});

describe("doubts and preferences need the ad's words", () => {
  const P2: Preferences = { ...prefs(), jobTypes: ["permanent"], companies: { prefer: ["NHS"], avoid: ["private hospital"] } };
  const facts: RoleFacts = { requirements: [], notes: [] };
  const check = (input: Record<string, unknown>) =>
    checkFit(RoleFitInput.parse(input), { facts, adText: "Varied shift pattern on our ward.", brief: "Nurse", preferences: P2, title: "Bank Nurse", company: "Spire Healthcare" }).fit;

  test("a doubt with no words behind it is unknown", () => {
    const rule = P2.dealBreakers[0]!.rule;
    expect(check({ hardRules: [{ rule, verdict: "doubt", quote: "Varied shift pattern" }] }).hardRules.find((r) => r.rule === rule)).toMatchObject({ verdict: "doubt", quote: "Varied shift pattern" });
    expect(check({ hardRules: [{ rule, verdict: "doubt", why: "often nights" }] }).hardRules.find((r) => r.rule === rule)!.verdict).toBe("unknown");
  });

  test("against can rest on the title or the company's name, not on nothing", () => {
    expect(check({ wants: [{ want: "jobTypes", verdict: "against", quote: "Bank" }, { want: "companies", verdict: "against", quote: "Spire Healthcare" }, { want: "industries", verdict: "against", quote: "ward" }] }).wants).toEqual([
      { want: "jobTypes", verdict: "against", quote: "Bank" },
      { want: "companies", verdict: "against", quote: "Spire Healthcare" },
    ]);
    expect(check({ wants: [{ want: "companies", verdict: "against", why: "sounds private" }] }).wants!.map((w) => w.verdict)).toEqual(["unknown", "unknown"]);
  });

  test("runs that found words against a rule, with none saying it's fine, leave a doubt", () => {
    const rule = P2.dealBreakers[0]!.rule;
    const run = (verdict: string) => check({ hardRules: [{ rule, verdict, ...(verdict === "doubt" ? { quote: "Varied shift pattern" } : {}) }] });
    const of = (...v: string[]) => agreeFits(v.map(run)).hardRules.find((r) => r.rule === rule)!.verdict;
    expect(of("unknown", "doubt", "unknown")).toBe("doubt");
    expect(of("doubt", "ok", "doubt")).toBe("unknown");
  });
});

describe("adding it up", () => {
  const P = prefs();
  const full = (over: Partial<SearchFit> = {}): SearchFit => ({
    hardRules: [{ rule: "No defence work", verdict: "ok", by: "ai" }],
    gates: [{ id: "r4", text: "UK right to work", verdict: "met" }],
    priorities: [
      { priority: "pay", verdict: "meets" },
      { priority: "flexibility", verdict: "meets", quote: "x" },
      { priority: "growth", verdict: "meets", quote: "x" },
    ],
    requirements: [
      { id: "r1", text: "Backend", importance: "must", verdict: "strong" },
      { id: "r2", text: "Go", importance: "must", verdict: "strong" },
      { id: "r3", text: "PostgreSQL", importance: "should", verdict: "strong" },
    ],
    level: { verdict: "same" },
    fits: [],
    missing: [],
    ...over,
  });
  const noPay: RoleFacts = { requirements: [{ id: "r4", text: "UK right to work", kind: "gate", importance: "must", quote: "x" }], notes: [] };
  const run = (fit: SearchFit, o: { facts?: RoleFacts; preferences?: Preferences; fullText?: boolean } = {}) =>
    combine({ facts: o.facts ?? noPay, fit, preferences: o.preferences ?? P, fullText: o.fullText ?? true });

  test("bands from values", () => {
    expect([0.9, 0.75, 0.6, 0.5, 0.3, 0.1].map(bandOf)).toEqual(["strong", "strong", "good", "good", "maybe", "weak"]);
  });

  test("meets everything and has every requirement: strong, sure", () => {
    const e = run(full());
    expect(e).toMatchObject({ status: "listed", band: "strong", want: { band: "strong", low: 1, high: 1, coverage: 1 }, fit: { band: "strong", share: 1 }, checkFirst: [], confidence: { level: "high", why: [] } });
  });

  test("the ad's pay replaces the AI's verdict on pay", () => {
    const facts: RoleFacts = { ...noPay, pay: { value: { min: 70000, max: 80000, currency: "GBP", period: "year" }, quote: "x" } };
    const e = run(full(), { facts });
    expect(e.want!.parts[0]).toMatchObject({ priority: "pay", from: "pay", value: 0 });
    expect(e.want!.low).toBeCloseTo(1 - e.want!.parts[0]!.weight);
  });

  test("unknowns give a range, and little known caps the band", () => {
    const unknown = full({ priorities: [] });
    const e = run(unknown);
    expect(e.want).toMatchObject({ low: 0, high: 1, coverage: 0, band: "maybe", cappedAt: "maybe", unknown: ["pay", "flexibility", "growth"] });
    expect(e.confidence.level).toBe("low");
    // Only pay known, and great: the middle says strong, but under 60% known caps it at good.
    const facts: RoleFacts = { ...noPay, pay: { value: { min: 140000, currency: "GBP", period: "year" }, quote: "x" } };
    const g = run(unknown, { facts });
    expect(g.want!.coverage).toBeCloseTo(0.52, 2);
    expect(g.want).toMatchObject({ band: "good", cappedAt: "good" });
  });

  test("fit is the share met, musts counting most; the band is the lower of want and fit", () => {
    const req = (verdicts: ("strong" | "partial" | "missing")[], importance: Importance = "must") =>
      verdicts.map((verdict, i) => ({ id: `r${i + 1}`, text: `R${i + 1}`, importance, verdict }));
    // About 60% of the list is still good.
    expect(run(full({ requirements: req(["missing", "strong", "strong"]) }))).toMatchObject({ band: "good", fit: { band: "good", share: 0.666667 } });
    expect(run(full({ requirements: req(["missing", "missing", "strong"]) }))).toMatchObject({ band: "maybe", fit: { band: "maybe" } });
    expect(run(full({ requirements: req(["missing", "missing", "missing"]) }))).toMatchObject({ band: "weak", fit: { band: "weak", share: 0 } });
    // Partly met counts half; a missing nice-to-have weighs a third of a must.
    expect(run(full({ requirements: req(["partial", "partial", "partial"]) })).fit).toMatchObject({ band: "good", share: 0.5 });
    expect(fitShare([...req(["strong", "strong"]), ...req(["missing"], "nice")])).toBeCloseTo(6 / 7);
    expect(fitShare([...req(["missing"]), ...req(["strong"], "nice")])).toBeCloseTo(1 / 4);
    // Not settled counts as partly met, never as missing.
    expect(fitShare([{ importance: "must", verdict: "unknown" }, { importance: "must", verdict: "unsure" }])).toBe(0.5);
    // Fit can't lift a job they don't want.
    const meh = full({ priorities: [{ priority: "pay", verdict: "no" }, { priority: "flexibility", verdict: "no", quote: "x" }, { priority: "growth", verdict: "meets", quote: "x" }] });
    expect(run(meh)).toMatchObject({ band: "weak", fit: { band: "strong" } });
  });

  test("a job above their level is a band lower on fit", () => {
    const e = run(full({ level: { verdict: "above", why: "leads a department" } }));
    expect(e).toMatchObject({ band: "good", fit: { band: "good", share: 1, above: true } });
    expect(run(full({ level: { verdict: "below" } })).fit).toMatchObject({ band: "strong" });
    expect(run(full({ level: { verdict: "below" } })).fit!.above).toBeUndefined();
  });

  test("unless it's the step up the search asks for", () => {
    const above = full({ level: { verdict: "above", why: "runs the whole shift" } });
    const e = combine({ facts: noPay, fit: above, preferences: P, fullText: true, asked: true });
    expect(e).toMatchObject({ band: "strong", fit: { band: "strong", share: 1, stepUp: true } });
    expect(e.fit!.above).toBeUndefined();
    // Requirements they don't meet still hold it down.
    const far = full({ level: { verdict: "above" }, requirements: [{ id: "r1", text: "Budgets", importance: "must", verdict: "missing" }] });
    expect(combine({ facts: noPay, fit: far, preferences: P, fullText: true, asked: true }).band).toBe("weak");
    // Asked for, but not above them: nothing to say.
    expect(combine({ facts: noPay, fit: full(), preferences: P, fullText: true, asked: true }).fit!.stepUp).toBeUndefined();
  });

  test("what to ask, only when good answers would make it good", () => {
    const silent = full({ priorities: [{ priority: "growth", verdict: "meets", quote: "x" }] });
    const e = run(silent);
    expect(e).toMatchObject({ band: "maybe", ask: { about: ["pay", "flexibility"], couldBe: "strong" } });
    expect(sayAskAbout(e.ask!.about)).toBe("pay and flexibility");
    // Not when something else holds it down, or it's good already.
    const missing = { requirements: [{ id: "r1", text: "Go", importance: "must" as const, verdict: "missing" as const }] };
    expect(run({ ...silent, ...missing }).ask).toBeUndefined();
    expect(run({ ...silent, gates: [{ id: "r4", text: "x", verdict: "unknown" }] }).ask).toBeUndefined();
    expect(run({ ...silent, reach: { verdict: "no", why: "far", places: ["Goole"] } }).ask).toBeUndefined();
    expect(run({ ...silent, hardRules: [{ rule: "No nights", verdict: "breaks", by: "ai" }] }).ask).toBeUndefined();
    expect(run(full()).ask).toBeUndefined();
  });

  test("a deal-breaker the ad puts in doubt holds it at maybe; one it's silent on doesn't", () => {
    const rule = (verdict: "doubt" | "unknown", quote?: string) => ({ hardRules: [{ rule: "No nights", verdict, by: "ai" as const, ...(quote ? { quote } : {}) }] });
    expect(run(full(rule("doubt", "varied shift pattern")))).toMatchObject({ status: "listed", band: "maybe", doubts: [{ rule: "No nights", quote: "varied shift pattern" }], silentOn: [], confidence: { level: "medium" } });
    expect(run(full(rule("unknown")))).toMatchObject({ band: "strong", doubts: [], silentOn: ["No nights"] });
    // A doubt is what to settle first, so there's no promise it could be good.
    expect(run(full({ ...rule("doubt", "x"), priorities: [] })).ask).toBeUndefined();
  });

  test("nothing to compare them with: never above maybe, and no promise", () => {
    const e = run(full({ requirements: [] }), { fullText: false });
    expect(e).toMatchObject({ band: "maybe", noRequirements: { partAd: true }, confidence: { level: "low" } });
    expect(e.fit).toBeUndefined();
    expect(run(full({ requirements: [] })).noRequirements).toEqual({ partAd: false });
    expect(run(full({ requirements: [], priorities: [] })).ask).toBeUndefined();
    expect(run(full()).noRequirements).toBeUndefined();
  });

  test("against a preference is one band lower on want, never ruled out", () => {
    const against = [{ want: "companies" as const, verdict: "against" as const, quote: "Spire", why: "a private hospital" }];
    expect(run(full({ wants: against }))).toMatchObject({ status: "listed", band: "good", want: { band: "good" }, fit: { band: "strong" }, against: [{ want: "companies", quote: "Spire" }] });
    expect(run(full({ wants: [...against, { want: "jobTypes", verdict: "against", quote: "Bank" }] })).band).toBe("good");
    expect(run(full({ wants: [{ want: "jobTypes", verdict: "unknown" }, { want: "companies", verdict: "suits" }] }))).toMatchObject({ band: "strong", against: [] });
    // Good answers wouldn't change what it is, so there's no promise.
    expect(run(full({ wants: against, priorities: [{ priority: "growth", verdict: "meets", quote: "x" }] })).ask).toBeUndefined();
    // No priorities set: it still counts.
    expect(run(full({ wants: against }), { preferences: { ...P, priorities: [] } })).toMatchObject({ band: "good" });
  });

  test("a gate the brief doesn't settle holds the band at maybe, to check first", () => {
    const e = run(full({ gates: [{ id: "r4", text: "NMC registration", verdict: "unknown", quote: "Current NMC registration" }] }));
    expect(e).toMatchObject({ status: "listed", band: "maybe", checkFirst: [{ id: "r4", text: "NMC registration", quote: "Current NMC registration" }] });
    // Only a must-have gate counts: "a DBS check would be a plus" neither holds it nor rules it out.
    const plus: RoleFacts = { requirements: [{ id: "r4", text: "DBS check", kind: "gate", importance: "nice", quote: "x" }], notes: [] };
    expect(run(full({ gates: [{ id: "r4", text: "DBS check", verdict: "unknown" }] }), { facts: plus })).toMatchObject({ band: "strong", checkFirst: [] });
    expect(run(full({ gates: [{ id: "r4", text: "DBS check", verdict: "unmet", why: "not listed" }] }), { facts: plus })).toMatchObject({ status: "listed", cantApplyBy: [] });
    // Never raised: a weak job stays weak.
    const weak = run(full({ gates: [{ id: "r4", text: "x", verdict: "unknown" }], requirements: [{ id: "r1", text: "Go", importance: "must", verdict: "missing" }] }));
    expect(weak.band).toBe("weak");
  });

  test("a broken rule or an unmet gate sets the job apart, with the band still worked out", () => {
    const out = run(full({ hardRules: [{ rule: "No defence work", verdict: "breaks", quote: "missiles", by: "ai" }] }));
    expect(out).toMatchObject({ status: "ruled-out", band: "strong", ruledOutBy: [{ rule: "No defence work", quote: "missiles" }] });
    const gate = run(full({ gates: [{ id: "r4", text: "UK right to work", verdict: "unmet", profile: "Based in Toronto" }] }));
    expect(gate).toMatchObject({ status: "cant-apply", cantApplyBy: [{ id: "r4", profile: "Based in Toronto" }] });
  });

  test("confidence: low on a snippet, medium with an unsettled must or rule", () => {
    expect(run(full(), { fullText: false }).confidence).toEqual({ level: "low", why: ["only part of the ad was read"] });
    const unsettled = run(full({ hardRules: [{ rule: "No defence work", verdict: "unknown", by: "ai" }], gates: [{ id: "r4", text: "UK right to work", verdict: "unknown" }] }));
    expect(unsettled.confidence).toEqual({ level: "medium", why: ["1 must-have not settled", "1 hard rule not settled"] });
  });

  test("no priorities: the band is fit's; no requirements: want's", () => {
    const none = run(full(), { preferences: prefs({ priorities: [] }) });
    expect(none).toMatchObject({ band: "strong", confidence: { level: "low", why: ["no priorities set for this search"] } });
    expect(none.want).toBeUndefined();
    expect(run(full({ requirements: [] })).fit).toBeUndefined();
  });

  test("sorted: listed first, then band, then the newest by day, then want", () => {
    const e = (band: Evaluation["band"], low: number, status: Evaluation["status"] = "listed") => ({ status, band, want: { low, high: low } }) as Evaluation;
    const list = [
      { name: "ruled out", evaluation: e("strong", 1, "ruled-out"), firstSeen: "2026-11-03" },
      { name: "good", evaluation: e("good", 0.6), firstSeen: "2026-11-03" },
      { name: "strong, older", evaluation: e("strong", 0.8), firstSeen: "2026-11-01" },
      { name: "strong, newer", evaluation: e("strong", 0.8), firstSeen: "2026-11-02" },
      { name: "strong, wanted more", evaluation: e("strong", 0.9), firstSeen: "2026-10-01" },
      { name: "strong, same day, wanted more", evaluation: e("strong", 0.9), firstSeen: "2026-11-02T08:00:00Z" },
    ];
    expect(list.sort(compareEvaluations).map((x) => x.name)).toEqual(["strong, same day, wanted more", "strong, newer", "strong, older", "strong, wanted more", "good", "ruled out"]);
  });

  test("an ad's age is shown, and stale after 30 days", () => {
    const now = new Date("2026-11-29T12:00:00Z");
    expect(adAge("2026-11-20T12:00:00Z", now)).toEqual({ days: 9, stale: false });
    expect(adAge("2026-10-20T12:00:00Z", now)).toEqual({ days: 40, stale: true });
  });
});

describe("the store", () => {
  test("version 6 holds facts, fits, each search's state for a role, dismiss nudges, and settled company names", () => {
    expect(STORE_VERSION).toBe(13);
    const store = openStore(":memory:");
    const tables = (store.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[]).map((t) => t.name);
    expect(tables).toEqual(expect.arrayContaining(["role_facts", "search_fits", "quote_checks", "dismiss_nudges", "company_name_verdicts"]));
    const cols = (store.db.prepare("PRAGMA table_info(search_roles)").all() as { name: string; dflt_value: string | null }[]).filter((c) => c.name.startsWith("state"));
    expect(cols.map((c) => [c.name, c.dflt_value])).toEqual([["state", "'new'"], ["state_why", null], ["state_by", null], ["state_at", null], ["state_reason", null], ["state_band", null]]);
  });
});
