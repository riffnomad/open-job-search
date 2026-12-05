import { describe, expect, test } from "bun:test";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  checkBrief,
  checkStory,
  entryId,
  evidencePack,
  markTold,
  needsDebrief,
  noteKnown,
  parseBriefYaml,
  parseProfileFile,
  parseStoriesYaml,
  type Profile,
  ProfileData,
  readBrief,
  readStories,
  recordEvent,
  removeStory,
  saveBrief,
  saveStories,
  storyCoverage,
  storyPack,
  toldCounts,
  tracked,
  trackText,
  type RoleFacts,
} from "../src/index.ts";

// Synthetic examples. Not real people or companies.
const NORTHWIND = `---
employer: Northwind Freight
positions:
  - { title: Senior Software Engineer, start: 2019-06 }
skills: [TypeScript, PostgreSQL]
---

## Projects
### Route planner
- Rebuilt route planning in TypeScript; planning time fell from 40 minutes to 3 minutes per depot. [dig 2026-11-21]

## Achievements
- We cut cloud costs by 30% by moving batch jobs to spot instances. [dig 2026-11-21]
- Mentored 2 junior engineers through their first year. [you]
`;

const dir = () => mkdtemp(join(tmpdir(), "ojs-interview-"));
const at = (day: string) => ({ now: new Date(`${day}T12:00:00Z`) });

async function profile(): Promise<Profile> {
  return {
    dir: await dir(),
    exists: true,
    data: ProfileData.parse({ basics: { name: "Sam Example" } }),
    roles: [{ file: "roles/northwind-2019.md", doc: parseProfileFile("role", NORTHWIND) }],
    pastLives: [],
    writingSamples: [],
  };
}

const ROUTE = entryId("roles/northwind-2019.md", "Rebuilt route planning in TypeScript; planning time fell from 40 minutes to 3 minutes per depot.");
const COSTS = entryId("roles/northwind-2019.md", "We cut cloud costs by 30% by moving batch jobs to spot instances.");
const MENTOR = entryId("roles/northwind-2019.md", "Mentored 2 junior engineers through their first year.");

const story = (over: string) =>
  parseStoriesYaml(`id: route-planner
title: Rebuilt route planning
from: ["${ROUTE}"]
situation: "Depots spent a long time planning routes every morning."
action: "I rebuilt route planning in TypeScript."
result: "Planning fell from 40 minutes to 3 minutes per depot."
shows: [delivering at pace]
${over}`)[0]!;

describe("the story bank", () => {
  test("a story is checked against its entries: a number not in them is refused, the team's work stays the team's", async () => {
    const p = await profile();
    const pack = storyPack(p);
    expect(checkStory(story(""), pack).blocked).toBe(false);

    const inflated = { ...story(""), result: "Planning fell from 40 minutes to 2 minutes per depot." };
    expect(checkStory(inflated, pack).findings).toContainEqual(expect.objectContaining({ part: "result", check: "numbers", level: "block" }));

    const solo = parseStoriesYaml(`id: cloud-costs
title: Cut cloud costs
from: ["${COSTS}"]
situation: "Batch jobs ran on expensive machines."
action: "I alone moved the batch jobs to spot instances."
result: "Cloud costs fell by 30%."`)[0]!;
    expect(checkStory(solo, pack).findings.some((f) => f.check === "solo" && f.level === "block")).toBe(true);

    const we = { ...solo, action: "We moved the batch jobs to spot instances." };
    expect(checkStory(we, pack).findings).toContainEqual(expect.objectContaining({ part: "action", level: "warn" }));
    expect(checkStory({ ...story(""), from: ["northwind-2019#zzzz"] }, pack).blocked).toBe(true);
  });

  test("saved when it passes, refused when it doesn't; replacing keeps where it was told; removed on their word", async () => {
    const p = await profile();
    const r = await saveStories(p, [story(""), { ...story(""), id: "bad", result: "Planning fell by 90%." }]);
    expect(r.saved.map((s) => s.id)).toEqual(["route-planner"]);
    expect(r.refused.map((s) => s.id)).toEqual(["bad"]);
    await markTold(p.dir, ["route-planner"], { app: 7, stage: "s1", on: "2026-11-12" });
    await expect(markTold(p.dir, ["nope"], { app: 7, on: "2026-11-12" })).rejects.toThrow(/no story "nope"/);
    await saveStories(p, [{ ...story(""), title: "Route planning, rebuilt" }]);
    const [s] = await readStories(p.dir);
    expect(s).toMatchObject({ title: "Route planning, rebuilt", told: [{ app: 7, stage: "s1" }] });
    expect(toldCounts(await readStories(p.dir))).toEqual([{ id: "route-planner", told: 1, often: false }]);
    await removeStory(p.dir, "route-planner");
    expect(await readStories(p.dir)).toEqual([]);
  });

  test("coverage: strong when a story cites the entries behind a requirement, partial in words, none points to the profile or to dig", async () => {
    const p = await profile();
    const facts: RoleFacts = {
      requirements: [
        { id: "r1", text: "route planning", kind: "skill", importance: "must", quote: "route planning" },
        { id: "r2", text: "mentoring junior engineers", kind: "skill", importance: "should", quote: "mentor junior engineers" },
        { id: "r3", text: "Kubernetes in production", kind: "skill", importance: "nice", quote: "Kubernetes" },
        { id: "r4", text: "delivering at pace", kind: "skill", importance: "nice", quote: "pace" },
      ],
      notes: [],
    };
    const pack = evidencePack(p, { roleId: 7, title: "Backend Engineer", company: "Example Co" }, { facts });
    const cov = storyCoverage([story("")], pack);
    const by = Object.fromEntries(cov.map((c) => [c.requirement.id, c]));
    expect(by.r1).toMatchObject({ level: "strong", stories: ["route-planner"] });
    expect(by.r4).toMatchObject({ level: "partial" });
    expect(by.r2!.level).toBe("none");
    expect(by.r2!.next).toContain(MENTOR);
    expect(by.r3).toMatchObject({ level: "none" });
    expect(by.r3!.next).toMatch(/dig/);
  });
});

describe("debriefs", () => {
  test("recorded after a stage; feeds the thank-you's known facts; one per stage noted", async () => {
    const d = await dir();
    await recordEvent(d, { kind: "stage-add", id: "", name: "Panel interview" }, at("2026-11-02"));
    await recordEvent(d, { kind: "stage", id: "panel", status: "booked", on: "2026-11-12T10:00" }, at("2026-11-02"));
    await expect(recordEvent(d, { kind: "debrief", stage: "panel", asked: ["Why us?"] }, at("2026-11-10"))).rejects.toThrow(/comes after it/);
    await expect(recordEvent(d, { kind: "debrief", stage: "panel", asked: [" "] }, at("2026-11-12"))).rejects.toThrow(/needs something/);
    expect(needsDebrief(await tracked(d))).toEqual([]);
    await recordEvent(d, { kind: "stage", id: "panel", status: "done", at: "2026-11-12" }, at("2026-11-12"));
    expect(needsDebrief(await tracked(d)).map((s) => s.name)).toEqual(["Panel interview"]);

    const r = await recordEvent(d, { kind: "debrief", stage: "panel", asked: ["How do you test a planner?"], told: ["route-planner"], with: "Priya Shah", cared: ["Testing"], went: " good " }, at("2026-11-12"));
    expect(r.tracked.debriefs).toEqual([{ at: "2026-11-12", stage: "s1", asked: ["How do you test a planner?"], told: ["route-planner"], with: "Priya Shah", cared: ["Testing"], went: "good" }]);
    expect(needsDebrief(r.tracked)).toEqual([]);
    expect(noteKnown(r.tracked)).toEqual(expect.arrayContaining(["Priya Shah", "Testing"]));
    expect(trackText(r.tracked).join("\n")).toContain("Debrief 2026-11-12 after Panel interview: 1 question, told route-planner. good");
  });
});

describe("the prep brief", () => {
  const ad = "We want to replace our spreadsheet-based planning. You'll have experience modernising legacy systems.";

  test("ad quotes are checked, sources hold, story ids are in the bank", async () => {
    const d = await dir();
    const t = await tracked(d);
    const stories = [story("")];
    const good = parseBriefYaml(`why:
  - {text: "They're moving off spreadsheets", quote: "replace our spreadsheet-based planning"}
  - {text: "I want to own a service", own: true}
questions:
  - {q: "Tell me about a rebuild", from: ad, quote: "experience modernising legacy systems", story: route-planner}
  - {q: "Your first 90 days?", from: stage}
ask: ["What does success look like?", "How is on-call shared?", "What's the team's biggest problem?"]`);
    expect(checkBrief(good, { ad, stories, tracked: t })).toEqual({ findings: [], blocked: false });

    const bad = parseBriefYaml(`why:
  - {text: "Great culture"}
questions:
  - {q: "Kubernetes?", from: ad, quote: "deep Kubernetes experience"}
  - {q: "As before?", from: debrief}
  - {q: "A rebuild?", from: inferred, story: nope}
ask: ["One?"]`);
    const f = checkBrief(bad, { ad, stories, tracked: t });
    expect(f.blocked).toBe(true);
    expect(f.findings.map((x) => `${x.where}:${x.level}`)).toEqual(["why 1:block", "question 1:block", "question 2:block", "question 3:block", "questions:warn", "ask:warn"]);
  });

  test("kept beside the application with a page to read", async () => {
    const d = await dir();
    await recordEvent(d, { kind: "stage-add", id: "", name: "Call with the hiring manager" }, at("2026-11-02"));
    const t = await tracked(d);
    const b = parseBriefYaml(`questions: [{q: "Tell me about a rebuild", from: inferred, story: route-planner}]\ncalm: "Pausing is fine."`);
    const files = await saveBrief(d, t.stages[0]!, b, { company: "Example Co", title: "Engineer", stories: [story("")], now: new Date("2026-11-03T09:00:00Z") });
    expect((await readBrief(d, "s1"))?.brief.questions[0]?.story).toBe("route-planner");
    const page = await Bun.file(files.textFile).text();
    expect(page).toContain("# Call with the hiring manager: Example Co, Engineer");
    expect(page).toContain("Story: Rebuilt route planning. Planning fell from 40 minutes to 3 minutes per depot.");
    expect(page).toContain("Not for use during the interview.");
  });
});
