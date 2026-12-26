import { describe, expect, test } from "bun:test";
import {
  checkClaimAnswers,
  checkDraft,
  claimFindings,
  claimCalls,
  claimTasks,
  type Draft,
  entryId,
  evidencePack,
  type LLMProvider,
  matchRequirements,
  numbersIn,
  packText,
  parseDraftYaml,
  parseProfileFile,
  type Profile,
  ProfileData,
  profileEntries,
  type RoleFacts,
  type SearchFit,
  settleClaim,
  verbRank,
  verifyClaims,
} from "../src/index.ts";

// Synthetic examples. Not real people or companies.
const NORTHWIND = `---
employer: Northwind Freight
positions:
  - { title: Software Engineer, start: 2019-06, end: 2021-02 }
  - { title: Senior Software Engineer, start: 2021-03 }
location: Leeds
skills: [TypeScript, PostgreSQL, Kafka]
---

## Context
- Northwind runs freight for 300 shops across the UK. [cv]

## Projects
### Route planner
- Rebuilt route planning in TypeScript; planning time fell from 40 minutes to 3 minutes per depot. [dig 2026-11-21]
- Helped the data team move reporting to PostgreSQL. [cv]

## Achievements
- We cut cloud costs by 30% by moving batch jobs to spot instances. [dig 2026-11-21]
- Mentored 2 junior engineers through their first year. [you]

## To confirm
- Probably led the on-call rota. [inferred from cv]

## Still to ask
- What happened after the outage?
`;

const BRIGHT = `---
employer: Brightside Retail
positions:
  - { title: Junior Developer, start: 2017-01, end: 2019-05 }
skills: [JavaScript]
---

## What I owned
- Kept the stock feed running for 40 stores. [cv]
`;

const HOSPITALITY = `---
field: Hospitality
roles:
  - { title: Bar supervisor, employer: The Crown }
---

## What I did
- Ran Friday and Saturday shifts for a bar of 12 staff. [you]
`;

function profile(over: Partial<{ data: unknown }> = {}): Profile {
  return {
    dir: "/tmp/none",
    exists: true,
    data: ProfileData.parse(over.data ?? { basics: { name: "Sam Example", email: "sam@example.org", location: "Leeds, UK" } }),
    roles: [
      { file: "roles/northwind-2019.md", doc: parseProfileFile("role", NORTHWIND) },
      { file: "roles/brightside-2017.md", doc: parseProfileFile("role", BRIGHT) },
    ],
    pastLives: [{ file: "past-lives/hospitality.md", doc: parseProfileFile("past-life", HOSPITALITY) }],
    writingSamples: [],
  };
}

const FACTS: RoleFacts = {
  requirements: [
    { id: "r1", text: "TypeScript", kind: "skill", importance: "must", quote: "TypeScript" },
    { id: "r2", text: "Kubernetes in production", kind: "skill", importance: "should", quote: "Kubernetes in production" },
    { id: "r3", text: "UK right to work", kind: "gate", importance: "must", quote: "right to work in the UK" },
    { id: "r4", text: "route planning", kind: "skill", importance: "nice", quote: "route planning" },
  ],
  notes: [],
};

const JOB = { roleId: 7, title: "Backend Engineer", company: "Example Co" };
const NOW = new Date("2026-11-30T00:00:00Z");
const pack = (o: Parameters<typeof evidencePack>[2] = {}) => evidencePack(profile(), JOB, { facts: FACTS, now: NOW, ...o });
const id = (text: string, file = "roles/northwind-2019.md") => entryId(file, text);

const REBUILT = id("Rebuilt route planning in TypeScript; planning time fell from 40 minutes to 3 minutes per depot.");
const HELPED = id("Helped the data team move reporting to PostgreSQL.");
const CLOUD = id("We cut cloud costs by 30% by moving batch jobs to spot instances.");
const MENTOR = id("Mentored 2 junior engineers through their first year.");
const BAR = entryId("past-lives/hospitality.md", "Ran Friday and Saturday shifts for a bar of 12 staff.");
const STOCK = entryId("roles/brightside-2017.md", "Kept the stock feed running for 40 stores.");

const cv = (lines: Draft["lines"]): Draft => ({ kind: "cv", lines: [{ section: "Experience", role: "northwind-2019", text: "Mentored 2 junior engineers through their first year.", from: [MENTOR] }, ...lines] });
const blocks = (d: Draft, p = pack()) => checkDraft(d, { pack: p }).findings.filter((f) => f.level === "block");
const lineBlocks = (line: Draft["lines"][number], p = pack()) => blocks(cv([line]), p).filter((f) => f.line === 1);

describe("entries", () => {
  test("an ID is the file and a hash of the text: stable, ignoring case and spacing, new when the text changes", () => {
    expect(entryId("roles/acme-2019.md", "Built the  dashboard")).toBe(entryId("roles/acme-2019.md", "built the dashboard"));
    expect(entryId("roles/acme-2019.md", "Built the dashboard")).toMatch(/^acme-2019#[0-9a-f]{4}$/);
    expect(entryId("roles/acme-2019.md", "Built the dashboards")).not.toBe(entryId("roles/acme-2019.md", "Built the dashboard"));
  });

  test("only experience: not To confirm, Still to ask, or inferred bullets", () => {
    const es = profileEntries(profile());
    expect(es.map((e) => e.text)).not.toContain("Probably led the on-call rota.");
    expect(es.some((e) => e.section === "Still to ask")).toBe(false);
    expect(es.find((e) => e.id === BAR)).toMatchObject({ kind: "past-life", where: "Hospitality", role: "hospitality" });
    expect(es.find((e) => e.id === REBUILT)).toMatchObject({ subheading: "Route planner", where: "Northwind Freight" });
    expect(new Set(es.map((e) => e.id)).size).toBe(es.length);
  });

  test("requirements get the entries behind them; one with none is a gap; gates are facts", () => {
    const { matched, gaps } = matchRequirements(profileEntries(profile()), FACTS);
    expect(matched.find((r) => r.id === "r1")?.entries).toContain(REBUILT);
    // The project heading counts: both route-planner entries speak to it, the one that says it first.
    expect(matched.find((r) => r.id === "r4")?.entries).toEqual([REBUILT, HELPED]);
    expect(gaps.map((r) => r.id)).toEqual(["r2"]);
    expect([...matched, ...gaps].some((r) => r.id === "r3")).toBe(false);
  });

  test("the profile line the fit quoted comes first; a requirement the fit judged missing is a gap", () => {
    const fit = {
      requirements: [
        { id: "r1", text: "TypeScript", importance: "must", verdict: "strong", profile: "planning time fell from 40 minutes to 3 minutes" },
        { id: "r4", text: "route planning", importance: "nice", verdict: "missing" },
      ],
      gates: [{ id: "r3", text: "UK right to work", verdict: "met" }],
    } as unknown as SearchFit;
    const p = pack({ fit });
    expect(p.requirements.find((r) => r.id === "r1")).toMatchObject({ entries: [REBUILT], by: ["fit", "words"] });
    expect(p.gaps.map((r) => r.id).sort()).toEqual(["r2", "r4"]);
    expect(p.gates).toEqual([{ id: "r3", text: "UK right to work", quote: "right to work in the UK", verdict: "met" }]);
  });

  test("the pack has the fixed facts and the person's choices; identity details are off", () => {
    const p = pack();
    expect(p.facts.name).toBe("Sam Example");
    expect(p.facts.roles.find((r) => r.role === "northwind-2019")?.positions[0]).toEqual({ title: "Senior Software Engineer", start: "2021-03" });
    expect(p.choices).toEqual({ lang: "en-GB", paper: "a4", pages: 2, show: { graduationYears: false }, font: "sans", accent: "navy", headline: "job" });
    const text = packText(p);
    expect(text).toContain(`${REBUILT} [Projects / Route planner]`);
    expect(text).toContain("Gaps: never claim these");
    expect(text).toContain("r2 (should) Kubernetes in production");
    expect(text).not.toContain("Sam Example");
  });

  test("Letter paper in North America; one page early in a career", () => {
    const p = profile({ data: { basics: { location: "Austin, TX, USA" } } });
    p.roles = [{ file: "roles/a.md", doc: parseProfileFile("role", "---\nemployer: A\npositions:\n  - { title: Dev, start: 2025-06 }\n---\n") }];
    expect(evidencePack(p, JOB, { now: NOW }).choices).toMatchObject({ paper: "letter", lang: "en-US", pages: 1 });
  });
});

describe("numbers", () => {
  test("30% and 30 per cent are one; 1.2M is 1,200,000; three is 3; currency kept", () => {
    expect(numbersIn("30% and 30 per cent").map((n) => [n.value, n.percent])).toEqual([[30, true], [30, true]]);
    expect(numbersIn("£1.2M")[0]).toMatchObject({ value: 1_200_000, currency: "GBP" });
    expect(numbersIn("1,200,000 users")[0]!.value).toBe(1_200_000);
    expect(numbersIn("$40k")[0]).toMatchObject({ value: 40_000, currency: "USD" });
    expect(numbersIn("three engineers, one of them")[0]).toMatchObject({ value: 3 });
    expect(numbersIn("one of them")).toEqual([]);
  });
});

describe("verbs", () => {
  test("assisted < helped < built < led < founded", () => {
    expect(verbRank("Assisted with releases")).toBe(1);
    expect(verbRank("Helped the team")).toBe(2);
    expect(verbRank("Built the first dashboard")).toBe(3);
    expect(verbRank("Led the migration")).toBe(4);
    expect(verbRank("Founded a studio")).toBe(5);
    expect(verbRank("Cut costs")).toBe(0);
    // Support as a team or a thing isn't something they did.
    expect(verbRank("Added a replay tool the support team can use")).toBe(0);
    expect(verbRank("Worked with the customer support team every day")).toBe(0);
    expect(verbRank("Built a tool for customer support")).toBe(3);
    expect(verbRank("Supported the team")).toBe(1);
    expect(verbRank("I support the finance team")).toBe(1);
    // Helping with it is helping, whatever it was.
    expect(verbRank("Assisted in migrating the team to separate pipelines")).toBe(1);
    expect(verbRank("Helped the data team design and build the planner")).toBe(2);
    expect(verbRank("Helped the team, and led the migration")).toBe(4);
    expect(verbRank("Helped cut errors by building a checker")).toBe(3);
  });
});

describe("code checks", () => {
  test("faithful lines pass: rewording, shortening, digits for words, per cent for %", () => {
    const d = cv([
      { section: "Summary", text: "Backend engineer who cut route planning from 40 minutes to three for a freight network.", from: [REBUILT] },
      { section: "Experience", role: "northwind-2019", text: "Rebuilt route planning in TypeScript, cutting planning time from 40 to 3 minutes per depot.", from: [REBUILT] },
      { section: "Experience", role: "northwind-2019", text: "Helped move reporting to PostgreSQL with the data team.", from: [HELPED] },
      { section: "Experience", role: "northwind-2019", text: "Cut cloud costs by 30 per cent by moving batch jobs to spot instances.", from: [CLOUD] },
      { section: "Experience", role: "brightside-2017", text: "Kept the stock feed running for 40 stores.", from: [STOCK] },
      { section: "Earlier experience", role: "hospitality", text: "Ran Friday and Saturday shifts for a bar of twelve staff.", from: [BAR] },
      { section: "Skills", text: "TypeScript, PostgreSQL", from: [REBUILT, HELPED] },
    ]);
    const r = checkDraft(d, { pack: pack() });
    expect(r.findings.filter((f) => f.level === "block")).toEqual([]);
    expect(r.blocked).toBe(false);
  });

  test("an invented number is blocked", () => {
    expect(lineBlocks({ section: "Experience", role: "northwind-2019", text: "Rebuilt route planning, cutting planning time from 40 to 2 minutes.", from: [REBUILT] }).map((f) => f.check)).toEqual(["numbers"]);
    expect(lineBlocks({ section: "Experience", role: "northwind-2019", text: "Cut cloud costs by 45%.", from: [CLOUD] })[0]?.message).toContain('"45%"');
    // A percentage isn't the same number as a count.
    expect(lineBlocks({ section: "Experience", role: "northwind-2019", text: "Cut cloud costs for 30 teams.", from: [CLOUD] }).map((f) => f.check)).toEqual(["numbers"]);
  });

  test("\"twice\" is a fair way to put something double, and nothing else", () => {
    const twice = (entry: string) => {
      const p = pack();
      p.entries = p.entries.map((e) => (e.id === CLOUD ? { ...e, text: entry } : e));
      return checkDraft(cv([{ section: "Experience", role: "northwind-2019", text: "Fixed the fault that paid people twice.", from: [CLOUD] }]), { pack: p }).findings.filter((f) => f.check === "numbers").length;
    };
    expect([twice("Fixed the double-payment fault."), twice("Fixed the payment fault.")]).toEqual([0, 1]);
  });

  test("a year inside the role's dates is fine; one outside isn't", () => {
    expect(lineBlocks({ section: "Experience", role: "northwind-2019", text: "Rebuilt route planning in 2022.", from: [REBUILT] })).toEqual([]);
    expect(lineBlocks({ section: "Experience", role: "northwind-2019", text: "Rebuilt route planning in 2015.", from: [REBUILT] }).map((f) => f.check)).toEqual(["numbers"]);
  });

  test("an invented name (employer, technology) is blocked; the role's own facts and profile skills aren't", () => {
    expect(lineBlocks({ section: "Experience", role: "northwind-2019", text: "Rebuilt route planning in TypeScript and Go for Google.", from: [REBUILT] })[0]?.message).toContain('"Go", "Google"');
    expect(lineBlocks({ section: "Experience", role: "northwind-2019", text: "Rebuilt route planning at Northwind Freight in TypeScript.", from: [REBUILT] })).toEqual([]);
    expect(lineBlocks({ section: "Experience", role: "northwind-2019", text: "Helped move reporting to PostgreSQL and Kafka.", from: [HELPED] })).toEqual([]);
  });

  test("a stronger verb than the entries' is blocked", () => {
    expect(lineBlocks({ section: "Experience", role: "northwind-2019", text: "Led the move of reporting to PostgreSQL.", from: [HELPED] }).map((f) => f.check)).toEqual(["verb"]);
    expect(lineBlocks({ section: "Experience", role: "northwind-2019", text: "Built reporting on PostgreSQL.", from: [HELPED] }).map((f) => f.check)).toEqual(["verb"]);
    // Entries with no ladder verb allow up to "built".
    expect(lineBlocks({ section: "Experience", role: "brightside-2017", text: "Ran the stock feed for 40 stores.", from: [STOCK] })).toEqual([]);
    expect(lineBlocks({ section: "Experience", role: "brightside-2017", text: "Owned the stock feed for 40 stores.", from: [STOCK] }).map((f) => f.check)).toEqual(["verb"]);
  });

  test("the team's work can't become theirs alone", () => {
    expect(lineBlocks({ section: "Experience", role: "northwind-2019", text: "Single-handedly cut cloud costs by 30%.", from: [CLOUD] }).map((f) => f.check)).toEqual(["solo"]);
    const letter = (text: string) => checkDraft({ kind: "letter", ownSentence: "declined", lines: [{ section: "Body", text, from: [CLOUD, REBUILT] }] }, { pack: pack() }).findings.filter((f) => f.check === "solo").length;
    expect(letter("I cut cloud costs by 30%.")).toBe(1);
    // "I" beside the team's part is only about the rest.
    expect(letter("I rebuilt route planning in TypeScript, and we cut cloud costs by 30%.")).toBe(0);
  });

  test("a gap is never claimed", () => {
    const r = lineBlocks({ section: "Experience", role: "northwind-2019", text: "Rebuilt route planning on kubernetes in production.", from: [REBUILT] });
    expect(r.map((f) => f.check)).toEqual(["gaps"]);
  });

  test("every line cites entries that exist, from its own role", () => {
    expect(lineBlocks({ section: "Experience", role: "northwind-2019", text: "Kept things running.", from: [] })[0]?.check).toBe("cites");
    expect(lineBlocks({ section: "Experience", role: "northwind-2019", text: "Kept things running.", from: ["northwind-2019#ffff"] })[0]?.check).toBe("cites");
    expect(lineBlocks({ section: "Experience", role: "northwind-2019", text: "Kept the stock feed running for 40 stores.", from: [STOCK] }).map((f) => f.check)).toEqual(["role"]);
    expect(lineBlocks({ section: "Experience", text: "Kept the stock feed running for 40 stores.", from: [STOCK] }).map((f) => f.check)).toEqual(["role"]);
    expect(lineBlocks({ section: "Experience", role: "nowhere", text: "Kept the stock feed running for 40 stores.", from: [STOCK] }).map((f) => f.check)).toContain("role");
  });

  test("sections: standard ones only; contact and education are filled in by code", () => {
    expect(lineBlocks({ section: "Education", text: "BSc Computing", from: [REBUILT] })[0]?.message).toContain("filled in from the profile");
    expect(lineBlocks({ section: "Hobbies", text: "Running", from: [REBUILT] })[0]?.check).toBe("section");
    expect(blocks({ kind: "cv", lines: [{ section: "Summary", text: "Backend engineer.", from: [REBUILT] }] }).map((f) => f.check)).toEqual(["section"]);
  });

  test("placeholders and identity details are blocked unless chosen", () => {
    expect(lineBlocks({ section: "Summary", text: "Backend engineer keen to join [Company].", from: [REBUILT] }).map((f) => f.check)).toContain("placeholders");
    const line = { section: "Summary", text: "Married backend engineer.", from: [REBUILT] };
    expect(lineBlocks(line).map((f) => f.check)).toEqual(["identity"]);
    expect(lineBlocks(line, pack({ choices: { show: { maritalStatus: true } } }))).toEqual([]);
  });

  test("a skills line lists only skills the profile or the entries show", () => {
    expect(lineBlocks({ section: "Skills", text: "TypeScript, Kubernetes", from: [REBUILT] })[0]?.message).toContain('"Kubernetes"');
    const r = checkDraft(cv([{ section: "Skills", text: "TypeScript, Kafka", from: [REBUILT] }]), { pack: pack() });
    expect(r.blocked).toBe(false);
    expect(r.findings.find((f) => f.check === "skills")?.message).toContain('"Kafka": listed in the profile but no cited entry');
  });

  test("the ad's words without an entry behind them are flagged", () => {
    const r = checkDraft(cv([{ section: "Experience", role: "northwind-2019", text: "Mentored 2 junior engineers on kubernetes.", from: [MENTOR] }]), { pack: pack() });
    expect(r.findings.find((f) => f.check === "words")?.message).toContain('"kubernetes"');
  });

  test("what a letter says of the job needs no entry; what it says of them does", () => {
    const words = (text: string, kind: "letter" | "cv" = "letter") => checkDraft({ kind, ...(kind === "letter" ? { ownSentence: "declined" as const } : {}), lines: [{ section: kind === "cv" ? "Summary" : "Body", text, from: [REBUILT] }] }, { pack: pack() }).findings.find((f) => f.check === "words")?.message;
    expect(words("You need someone who knows Kubernetes. I rebuilt route planning.")).toBeUndefined();
    expect(words("I know kubernetes, and rebuilt route planning.")).toContain('"kubernetes"');
    expect(words("Talked through route planning.") ?? "").not.toContain("through");
  });

  test("a letter may say of the job what the ad says; what it says of them still needs an entry", () => {
    const ad = "You'll join a team of six, working with our Team Managers on Kubernetes.";
    const check = (text: string, kind: "letter" | "cv" = "letter") => checkDraft({ kind, ...(kind === "letter" ? { ownSentence: "declined" as const } : {}), lines: [{ section: kind === "cv" ? "Summary" : "Body", text, from: [REBUILT] }] }, { pack: pack(), ad }).findings.filter((f) => f.level === "block").map((f) => f.check);
    expect(check("I rebuilt route planning, and would do the same in your team of six.")).toEqual([]);
    expect(check("I rebuilt route planning, which could help your Team Managers with their own people.")).toEqual([]);
    expect(check("Rebuilding route planning meant nobody was sent twice.")).toEqual([]);
    expect(check("I rebuilt Northwind's route planning.")).toEqual([]);
    expect(check("I rebuilt Octopus's route planning.")).toEqual(["names"]);
    // Not in the ad.
    expect(check("I rebuilt route planning, and would do the same in your team of nine.")).toEqual(["numbers"]);
    expect(check("I rebuilt route planning, which could help your Berlin office.")).toEqual(["names"]);
    // In the ad, but said of them.
    expect(check("I rebuilt route planning with a team of six.")).toEqual(["numbers"]);
    expect(check("I rebuilt route planning on Kubernetes.")).toEqual(["names"]);
    expect(check("I rebuilt route planning twice.")).toEqual(["numbers"]);
    // A CV says nothing of the job.
    expect(check("Rebuilt route planning for your team of six.", "cv")).toContain("numbers");
  });

  test("their reason, tidied up, is held to what they said", () => {
    const said = "honestly my own energy bill was wrong for four months last year and nobody could tell me why. id like to fix that";
    const check = (text: string) => checkDraft({ kind: "letter", lines: [{ section: "Body", text, from: [], own: true, said }] }, { pack: pack() }).findings.filter((f) => f.check === "said" || f.check === "own");
    expect(check("My own energy bill was wrong for four months last year, and nobody could tell me why. I would like to fix that.")).toEqual([]);
    const [f] = check("My own energy bill was wrong for 6 months last year, and I have always admired Octopus.");
    expect(f).toMatchObject({ check: "said", level: "warn", line: 0 });
    for (const w of ["6", "admired", "octopus"]) expect(f!.message).toContain(`"${w}"`);
  });

  test("a letter needs a sentence of their own, unless they chose not to add one", () => {
    const body = { section: "Body", text: "At Northwind I rebuilt route planning, cutting it from 40 minutes to 3 per depot.", from: [REBUILT] };
    expect(blocks({ kind: "letter", lines: [body] }).map((f) => f.check)).toEqual(["own"]);
    const declined = checkDraft({ kind: "letter", lines: [body], ownSentence: "declined" }, { pack: pack() });
    expect(declined.blocked).toBe(false);
    expect(declined.findings.find((f) => f.check === "own")?.level).toBe("warn");
    const own = { section: "Opening", text: "I grew up above a corner shop, so a freight company for small shops is close to home.", own: true, from: [] };
    expect(blocks({ kind: "letter", lines: [own, body] })).toEqual([]);
  });

  test("stock phrases warn; a form limit blocks", () => {
    const r = checkDraft({ kind: "answers", lines: [{ section: "Why us?", text: "I am passionate about freight, as shown by rebuilding route planning.", from: [REBUILT], limit: 40 }] }, { pack: pack() });
    expect(r.findings.find((f) => f.check === "stock")).toMatchObject({ level: "warn" });
    expect(r.findings.find((f) => f.check === "limit")).toMatchObject({ level: "block" });
  });

  test("a draft is read from YAML", () => {
    const d = parseDraftYaml(`kind: cv\nlines:\n  - {section: Experience, role: northwind-2019, text: "Rebuilt route planning.", from: ["${REBUILT}"]}`);
    expect(d.lines[0]).toMatchObject({ role: "northwind-2019", from: [REBUILT] });
    expect(() => parseDraftYaml("kind: poem\nlines: []")).toThrow("isn't valid");
  });
});

describe("claim checks", () => {
  const draft = cv([
    { section: "Experience", role: "northwind-2019", text: "Led the move of reporting to PostgreSQL.", from: [HELPED] },
    { section: "Summary", text: "Someone who cares.", own: true, from: [] },
  ]);

  test("tasks carry each line with only its cited entries and those jobs' plain facts; the person's own words aren't checked", () => {
    const tasks = claimTasks(draft, pack());
    expect(tasks.map((t) => t.line)).toEqual([0, 1]);
    expect(tasks[1]!.sources).toEqual([{ id: HELPED, text: "Route planner: Helped the data team move reporting to PostgreSQL." }, { id: "northwind-2019", text: "Their job: Northwind Freight; Senior Software Engineer (2021-03 to now); Software Engineer (2019-06 to 2021-02)" }]);
  });

  test("a verdict's quote must be in the entries", () => {
    const sources = [{ id: "a#1", text: "Helped the data team move reporting." }];
    expect(settleClaim({ line: 0, claim: "x", verdict: "supported", quote: "helped the data team" }, sources).verdict).toBe("supported");
    expect(settleClaim({ line: 0, claim: "x", verdict: "supported", quote: "led the data team" }, sources)).toMatchObject({ verdict: "unsupported", quoteFailed: true });
    expect(settleClaim({ line: 0, claim: "x", verdict: "overstated" }, sources)).toMatchObject({ verdict: "unsupported" });
  });

  test("the agent's verdicts are checked, and a line with none blocks", () => {
    const tasks = claimTasks(draft, pack());
    const results = checkClaimAnswers(`- {line: 2, claim: "Led the move of reporting to PostgreSQL", verdict: overstated, quote: "Helped the data team", why: "helped, not led"}`, tasks);
    expect(results).toEqual([{ line: 1, claim: "Led the move of reporting to PostgreSQL", verdict: "overstated", quote: "Helped the data team", why: "helped, not led" }]);
    const f = claimFindings(results, tasks);
    expect(f.map((x) => [x.line, x.check, x.level])).toEqual([[1, "claims", "block"], [0, "claims", "block"]]);
    expect(f[1]!.message).toContain("not checked yet");
    expect(() => checkClaimAnswers(`- {line: 3, claim: "x", verdict: supported, quote: "y"}`, tasks)).toThrow("no entries");
  });

  const checker = (answers: { line: number; claim: string; verdict: string; quote: string | null; why: string | null }[][], asked: string[] = []): LLMProvider => ({
    id: "fake",
    kind: "api",
    async generateText() {
      throw new Error("unused");
    },
    async generateObjectNative<T>(req: { prompt: string }): Promise<T> {
      asked.push(req.prompt);
      return { claims: answers.shift() ?? [] } as T;
    },
  });
  const ok = { line: 1, claim: "Mentored 2 junior engineers", verdict: "supported", quote: "Mentored 2 junior engineers", why: null };
  const led = { line: 2, claim: "Led the move of reporting", verdict: "overstated", quote: "Helped the data team", why: "helped" };

  test("the configured AI checks the lines together, each with its own entries under it, and its quotes are checked", async () => {
    const asked: string[] = [];
    const tasks = claimTasks(draft, pack());
    const results = await verifyClaims(checker([[led, { ...led, claim: "Moved to PostgreSQL", verdict: "supported", quote: "moved everything" }, ok, { ...ok, line: 9 }]], asked), tasks);
    expect(results.map((r) => [r.line, r.verdict, r.quoteFailed ?? false])).toEqual([[0, "supported", false], [1, "overstated", false], [1, "unsupported", true]]);
    expect(asked).toHaveLength(1);
    const second = asked[0]!.split('<line number="2">')[1]!;
    expect(second).toContain(HELPED);
    expect(second).not.toContain("Mentored");
    expect(claimFindings(results, tasks).map((f) => f.line)).toEqual([1, 1]);
  });

  test("a line the answer skips is asked about once more, and never passes unchecked", async () => {
    const asked: string[] = [];
    const tasks = claimTasks(draft, pack());
    expect((await verifyClaims(checker([[ok], [led]], asked), tasks)).map((r) => [r.line, r.verdict])).toEqual([[0, "supported"], [1, "overstated"]]);
    expect(asked[1]).not.toContain("Mentored");
    expect((await verifyClaims(checker([[ok], []]), tasks)).map((r) => [r.line, r.verdict])).toEqual([[0, "supported"], [1, "unsupported"]]);
  });

  test("a long document takes a few calls of at most ten lines, every line in one of them", async () => {
    const asked: string[] = [];
    const t = claimTasks(draft, pack())[0]!;
    const many = Array.from({ length: 23 }, (_, line) => ({ ...t, line }));
    const seen: number[] = [];
    const provider = checker([], asked);
    provider.generateObjectNative = async <T>(req: { prompt: string }) => {
      const lines = [...req.prompt.matchAll(/<line number="(\d+)">/g)].map((m) => Number(m[1]));
      asked.push(req.prompt);
      expect(lines.length).toBeLessThanOrEqual(10);
      return { claims: lines.map((line) => ({ ...ok, line })) } as T;
    };
    const r = await verifyClaims(provider, many, { onLine: (_, x) => seen.push(x.line) });
    expect([asked.length, claimCalls(23), claimCalls(0)]).toEqual([3, 3, 0]);
    expect(r.map((x) => x.line)).toEqual(many.map((x) => x.line));
    expect(seen.sort((a, b) => a - b)).toEqual(many.map((x) => x.line));
  });
});

describe("what isn't tied to a job", () => {
  const data = ProfileData.parse({ skills: ["TypeScript", "Kubernetes", "AWS (ECS, RDS)"], outsideWork: [{ kind: "project", text: "tidepool: an open-source CLI for replaying Kafka topics, 1,200 GitHub stars" }] });
  const p: Profile = { dir: "/p", exists: true, data, roles: [{ file: "roles/2019-06-northwind-freight.md", doc: parseProfileFile("role", NORTHWIND) }], pastLives: [], writingSamples: [] };
  const facts = { requirements: [{ id: "r1", text: "Kubernetes in production", kind: "skill", importance: "must" }, { id: "r2", text: "Kafka topics", kind: "skill", importance: "should" }] } as RoleFacts;
  const pack = evidencePack(p, { roleId: 1, title: "Engineer", company: "Acme" }, { facts });
  const own = pack.entries.find((e) => e.kind === "outside")!;
  const job = pack.entries.find((e) => e.text.startsWith("Rebuilt"))!;
  const check = (line: Partial<Draft["lines"][number]> & { text: string; section: string }) =>
    checkDraft({ kind: "cv", lines: [{ section: "Experience", role: job.role, text: job.text, from: [job.id] }, { from: [], ...line }] }, { pack }).findings.filter((f) => f.line === 1);

  test("a project outside work is an entry with no role, and answers what a job asks for", () => {
    expect(own).toMatchObject({ role: "outside-work", section: "Projects" });
    expect(own.id).toMatch(/^outside-work#[0-9a-f]{4}$/);
    expect(pack.requirements.find((r) => r.id === "r2")!.entries).toContain(own.id);
    expect(packText(pack)).toContain(`### Outside work (no role)\n- ${own.id} [Projects] tidepool`);
    expect(check({ section: "Projects", text: "Wrote tidepool, an open-source CLI for replaying Kafka topics (1,200 GitHub stars)", from: [own.id] }).filter((f) => f.level === "block")).toEqual([]);
  });

  test("a skill listed on its own may go in the list of skills, never in a line about work", () => {
    expect(pack.facts.listedSkills).toEqual(["Kubernetes", "AWS (ECS, RDS)"]);
    expect(packText(pack)).toContain("Kubernetes in production (they list Kubernetes: it may go in a CV's Skills line, and nowhere else)");
    expect(check({ section: "Skills", text: "TypeScript, Kubernetes, AWS (ECS, RDS)", from: [job.id] }).filter((f) => f.level === "block")).toEqual([]);
    expect(check({ section: "Skills", text: "Terraform", from: [job.id] })).toMatchObject([{ check: "skills", level: "block" }]);
    expect(check({ section: "Experience", role: job.role, text: "Rebuilt route planning on Kubernetes", from: [job.id] })).toContainEqual(expect.objectContaining({ check: "names", level: "block" }));
  });
});
