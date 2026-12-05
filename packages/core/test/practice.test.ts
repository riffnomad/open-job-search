import { describe, expect, test } from "bun:test";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  askedBefore,
  checkSession,
  entryId,
  evidencePack,
  forgetSession,
  parseProfileFile,
  parseSessionYaml,
  parseStoriesYaml,
  type Profile,
  ProfileData,
  readSessions,
  recordEvent,
  saveSession,
  sessionText,
  tracked,
  workOn,
  type RoleFacts,
} from "../src/index.ts";

// Synthetic examples. Not real people or companies.
const NORTHWIND = `---
employer: Northwind Freight
positions:
  - { title: Senior Software Engineer, start: 2019-06 }
skills: [TypeScript]
---

## Projects
- Rebuilt route planning in TypeScript; planning time fell from 40 minutes to 3 minutes per depot. [dig 2026-11-21]
`;
const ROUTE = entryId("roles/northwind-2019.md", "Rebuilt route planning in TypeScript; planning time fell from 40 minutes to 3 minutes per depot.");
const profile: Profile = {
  dir: "/tmp/none",
  exists: true,
  data: ProfileData.parse({}),
  roles: [{ file: "roles/northwind-2019.md", doc: parseProfileFile("role", NORTHWIND) }],
  pastLives: [],
  writingSamples: [],
};
const facts: RoleFacts = { requirements: [{ id: "r1", text: "route planning", kind: "skill", importance: "must", quote: "route planning" }], notes: [] };
const pack = evidencePack(profile, { roleId: 7, title: "Engineer", company: "Example Co" }, { facts });
const stories = parseStoriesYaml(`[{id: route-planner, title: Rebuilt route planning, from: ["${ROUTE}"], situation: "Planning was slow.", action: "I rebuilt route planning in TypeScript.", result: "Planning fell from 40 minutes to 3 minutes per depot."}]`);

const MARKS = `answered: {level: present, quote: "I rewrote it in TypeScript"}
      structure: {level: partial, quote: "We had a planner that took forever"}
      specifics: {level: partial, quote: "From 40 minutes to 3 per depot"}
      ownership: {level: present, quote: "I rewrote it"}
      result: {level: partial, quote: "it got much faster"}
      relevance: {level: present, quote: "rewrote it in TypeScript"}
      length: {level: present}`;

const session = (extra = "", marks = MARKS) =>
  parseSessionYaml(`questions:
  - q: "Tell me about a system you rebuilt."
    requirement: r1
    story: route-planner
    answer: "We had a planner that took forever, so I rewrote it in TypeScript and it got much faster."
    probes: [{q: "How much faster?", answer: "From 40 minutes to 3 per depot."}]
    marks:
      ${marks}
    fixes: [{text: "Lead with the number", quote: "it got much faster"}]
    keep: {text: "Saying what you did yourself", quote: "I rewrote it"}
    outline: {text: "Planning took 40 minutes per depot; I rebuilt it in TypeScript; it fell to 3 minutes.", story: route-planner}
${extra}`);

describe("a practice session", () => {
  test("passes when every credited mark quotes their words, fixes are few, and the outline comes from their story", () => {
    expect(checkSession(session(), { stories, pack })).toEqual({ findings: [], blocked: false });
  });

  test("no scores; the fixed marks; quotes must be theirs; at most two fixes; an outline can't add facts", () => {
    expect(() => parseSessionYaml(`score: 7\nquestions: [{q: "a", answer: "b", marks: {}}]`)).toThrow(/no scores/);
    const wrong = checkSession(session("", MARKS.replace('result: {level: partial, quote: "it got much faster"}', 'result: {level: present, quote: "costs fell by half"}').replace("length: {level: present}", "polish: {level: present}")), { stories, pack });
    expect(wrong.findings.map((f) => f.where)).toEqual(expect.arrayContaining(["question 1", "question 1, result"]));
    expect(wrong.findings.find((f) => f.where === "question 1")!.message).toMatch(/missing length; not on the list: polish/);

    const s = session();
    s.questions[0]!.fixes.push({ text: "b", quote: "I rewrote it" }, { text: "c", quote: "I rewrote it" });
    s.questions[0]!.outline = { text: "Planning fell from 40 minutes to 1 minute.", from: [ROUTE] };
    const f = checkSession(s, { stories, pack });
    expect(f.findings.map((x) => x.message)).toEqual(expect.arrayContaining([expect.stringMatching(/3 fixes: at most 2/), expect.stringMatching(/"1" isn't in/)]));
  });

  test("a redo is marked the same way; repeated questions and fixes about the person are flagged", () => {
    const s = session(`redo:
  of: 2
  answer: "x"
  marks: {}`);
    expect(checkSession(s, { stories, pack }).findings).toContainEqual(expect.objectContaining({ where: "redo", message: "there's no question 2" }));
    const again = session();
    again.questions[0]!.fixes[0]!.text = "You are too vague";
    const f = checkSession(again, { stories, pack, asked: ["Tell me about a system you rebuilt"] });
    expect(f.blocked).toBe(false);
    expect(f.findings.map((x) => x.message)).toEqual([expect.stringMatching(/about the person/), expect.stringMatching(/earlier session/)]);
  });

  test("technical answers use their own marks", () => {
    const s = parseSessionYaml(`questions:
  - q: "Design a rate limiter"
    kind: technical
    answer: "First I'd ask how many requests per second, then use a token bucket because it allows bursts."
    marks:
      clarified: {level: present, quote: "how many requests per second"}
      approach: {level: present, quote: "use a token bucket"}
      tradeoffs: {level: partial, quote: "because it allows bursts"}
      correctness: {level: present, quote: "token bucket"}
      communication: {level: present, quote: "First I'd ask"}`);
    expect(checkSession(s, { stories, pack }).blocked).toBe(false);
  });
});

describe("keeping sessions", () => {
  test("numbered per stage; earlier questions and what to work on feed the next; forgotten on their word", async () => {
    const d = await mkdtemp(join(tmpdir(), "ojs-practice-"));
    await recordEvent(d, { kind: "stage-add", id: "", name: "Panel" }, { now: new Date("2026-11-02T12:00:00Z") });
    await recordEvent(d, { kind: "stage", id: "panel", status: "done", at: "2026-11-03" }, { now: new Date("2026-11-03T12:00:00Z") });
    await recordEvent(d, { kind: "debrief", stage: "panel", asked: ["Why us?"] }, { now: new Date("2026-11-03T12:00:00Z") });
    const one = await saveSession(d, { ...session(), next: ["Lead with the result"] }, { stage: "s1", now: new Date("2026-11-01T10:00:00Z") });
    const two = await saveSession(d, session(), { stage: "s1", now: new Date("2026-11-02T10:00:00Z") });
    expect([one.id, two.id]).toEqual(["s1-1", "s1-2"]);
    const all = await readSessions(d);
    expect(askedBefore(all, await tracked(d))).toEqual({ practice: ["Tell me about a system you rebuilt.", "Tell me about a system you rebuilt."], real: ["Why us?"] });
    expect(workOn(all)).toEqual({ next: ["Lead with the result"], weakest: [{ mark: "structure", missing: 2 }, { mark: "specifics", missing: 2 }, { mark: "result", missing: 2 }] });
    expect(sessionText(all[0]!).join("\n")).toContain('Change: Lead with the number ("it got much faster")');
    await forgetSession(d, "s1-1");
    expect((await readSessions(d)).map((s) => s.id)).toEqual(["s1-2"]);
    await expect(forgetSession(d, "s1-1")).rejects.toThrow(/no practice session/);
  });
});
