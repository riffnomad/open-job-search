import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { addDays, applicationDir, companySighting, createEntry, type Job, markSent, openStore, readStories, recordEvent, saveJobs, type Task, today } from "@ojs/core";
import { createApp } from "../src/app.ts";
import { cookieName } from "../src/guard.ts";

const PORT = 4796;
const TOKEN = "d".repeat(48);
const HOST = `127.0.0.1:${PORT}`;
let root: string;
let person: string;
let appDir: string;
let app: ReturnType<typeof createApp>;
let id: number;

// Made-up people and companies only. A stand-in AI, which keeps what it was shown.
const FAKE = `
const p = await Bun.stdin.text();
await Bun.write(import.meta.dir + "/seen.txt", p);
const shift = p.match(/([a-z0-9-]+#[a-z0-9]+)[^\\n]*night shift of 12/)?.[1];
let out;
if (p.includes("You check the lines")) out = { claims: [...p.matchAll(/<line number="(\\d+)">\\n(.*)/g)].map((m) => ({ line: Number(m[1]), claim: m[2], verdict: "supported", quote: "Supervised a night shift of 12 people", why: null })) };
else if (p.includes("one-page brief")) out = { why: [], questions: [{ q: "How do you run a night shift?", from: "ad", quote: "run the night shift", story: p.includes("- night-shift:") ? "night-shift" : null }], ask: ["How big is the team?"], extras: [], calm: "Take your time." };
else out = { stories: [{ title: "Night shift", from: [shift], situation: "Nights were short of cover.", action: "I supervised a night shift of 12 people.", result: "The shift was covered.", shows: ["leadership"], probes: [] }], missing: p.includes("rota app") ? [{ role: shift.split("#")[0], text: "I wrote the rota app" }] : [], questions: [] };
console.log(JSON.stringify(out));
`;

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), "ojs-web-interviews-"));
  person = join(root, "data", "sam");
  mkdirSync(join(person, "searches", "ops"), { recursive: true });
  writeFileSync(join(person, "person.json"), JSON.stringify({ name: "Sam" }));
  writeFileSync(join(person, "searches", "ops", "search.yaml"), "name: ops\ntargetRoles: [Shift lead]\n");
  writeFileSync(join(root, "fake-ai.ts"), FAKE);
  writeFileSync(join(root, "data", "config.json"), JSON.stringify({ version: 1, defaultProvider: "fake", providers: { fake: { type: "agent-cli", preset: "custom", command: process.execPath, args: [join(root, "fake-ai.ts")] } } }));
  app = createApp({ env: { OJS_ROOT: root, PATH: process.env.PATH }, port: PORT, token: TOKEN, pollMs: 10 });
  await createEntry("role", { employer: "Acme Logistics", positions: [{ title: "Shift Supervisor", start: "2021-03" }] }, join(person, "profile"));
  const roles = join(person, "profile", "roles");
  const file = join(roles, readdirSync(roles)[0]!);
  writeFileSync(file, `${readFileSync(file, "utf8").split("\n---\n")[0]}\n---\n\n## Achievements\n- Supervised a night shift of 12 people. [you]\n`);
  const at = new Date().toISOString();
  const job: Job = { id: "lever:northgate:1", source: "lever", board: "northgate", company: "Northgate", title: "Shift Supervisor", locations: ["Leeds"], url: "https://example.com/jobs/1", pay: [], description: "Northgate is hiring. You will run the night shift." };
  const store = openStore(join(root, "data", "jobs.db"));
  id = saveJobs(store, [job], { seenAt: at, sighting: (j) => companySighting(j, at), search: { person: "sam", search: "ops" } }).byJob.get(job.id)!.roleId;
  store.close();
  appDir = applicationDir(person, "ops", id, "Northgate");
  await markSent(appDir, { how: "their site", versions: {}, at: addDays(today(), -10) });
  await recordEvent(appDir, { kind: "plan", at: addDays(today(), -5), source: "told", stages: [{ id: "", name: "Panel" }, { id: "", name: "Final" }] });
  await recordEvent(appDir, { kind: "stage", at: addDays(today(), -5), id: "s1", status: "booked", on: today(), with: "Dana Oyelaran" });
});
afterAll(() => {
  app.close();
  rmSync(root, { recursive: true, force: true });
});

function call(path: string, body?: unknown): Promise<Response> {
  const headers: Record<string, string> = { host: HOST, cookie: `${cookieName(PORT)}=${TOKEN}`, "sec-fetch-site": "same-origin", ...(body !== undefined ? { "content-type": "application/json" } : {}) };
  return app.fetch(new Request(`http://${HOST}${path}`, { method: body !== undefined ? "POST" : "GET", headers, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) }));
}
const json = async (res: Response | Promise<Response>) => (await (await res).json()) as Record<string, any>;
const q = "person=sam&search=ops";
const act = (path: string, body: Record<string, unknown> = {}) => call(`/api/${path}`, { person: "sam", search: "ops", ...body });
const stories = () => json(call(`/api/stories?${q}`));
const list = () => json(call(`/api/interviews?${q}`));
const one = () => json(call(`/api/interviews/${id}/s1?${q}`));
async function done(res: Promise<Response>): Promise<Task> {
  const r = await res;
  const body = await json(r);
  expect([r.status, body.error]).toEqual([202, undefined]);
  for (let i = 0; i < 400; i++) {
    const { task } = (await json(call(`/api/tasks/${body.task}`))) as { task: Task };
    if (task.status !== "running") {
      expect([task.status, task.error]).toEqual(["done", undefined]);
      return task;
    }
    await Bun.sleep(10);
  }
  throw new Error("the task never ended");
}

describe("the story bank in the web app", () => {
  test("proposed, kept for the page to show again, and saved only on their word", async () => {
    await done(act("stories/write"));
    let v = await stories();
    expect([v.stories, v.proposed.stories.length, v.proposed.stories[0].sources[0].text]).toEqual([[], 1, "Supervised a night shift of 12 people."]);
    expect(await readStories(join(person, "profile"))).toEqual([]);
    const { title, from, situation, action, result, shows, probes } = v.proposed.stories[0];
    const story = { title, from, situation, action, result, shows, probes };
    const refused = await act("stories/save", { seen: v.seen, story: { ...story, result: "It saved £40,000." } });
    expect([refused.status, (await json(refused)).error]).toEqual([422, expect.stringContaining("add it to your profile first")]);
    expect((await act("stories/save", { seen: "old", story })).status).toBe(409);
    expect((await act("stories/save", { seen: v.seen, story: { ...story, from: ["made-up#1"] } })).status).toBe(422);
    expect(await json(act("stories/save", { seen: v.seen, story }))).toEqual({ id: "night-shift" });
    v = await stories();
    expect((await act("stories/save", { seen: v.seen, story: { ...story, id: "night-shift", title: "Covering nights", from: ["made-up#1"] } })).status).toBe(200);
    // What it came from stays what it was, whatever the page sends.
    expect((await stories()).stories).toMatchObject([{ id: "night-shift", title: "Covering nights", from, problems: [] }]);
  });

  test("a new fact goes into the profile first, where it can be undone", async () => {
    await done(act("stories/write", { told: "I wrote the rota app" }));
    const { proposed, roles } = await stories();
    expect([proposed.told, proposed.missing]).toEqual(["I wrote the rota app", [{ role: roles[0].id, text: "I wrote the rota app" }]]);
    expect((await act("stories/fact", { role: "../../person", text: "x" })).status).toBe(400);
    const { file } = await json(act("stories/fact", proposed.missing[0]));
    expect(readFileSync(join(person, "profile", file), "utf8")).toMatch(/## Stories\n+- I wrote the rota app \[you/);
    expect((await json(call(`/api/profile/history?person=sam`))).entries[0].file).toBe(file);
  });
});

describe("a stage, before and after", () => {
  test("a brief from the ad and their stories, without the interviewer's name going to the AI", async () => {
    expect(await list()).toMatchObject({ ready: [{ stage: { id: "s1" }, brief: false }], back: [], stories: 1 });
    expect((await one()).brief).toBeNull();
    await done(act(`interviews/${id}/s1/brief`, { base: null, why: "Closer to home", adjustments: "a break" }));
    expect(readFileSync(join(root, "seen.txt"), "utf8")).not.toMatch(/Dana|Oyelaran|Closer to home|a break/);
    const v = await one();
    expect(v.brief).toMatchObject({ why: [{ text: "Closer to home", own: true }], adjustments: "a break", questions: [{ from: "ad", story: "night-shift" }] });
    expect((await act(`interviews/${id}/s1/brief`, { base: null })).status).toBe(409);
    expect((await call(`/api/interviews/${id}/s9?${q}`)).status).toBe(404);
  });

  test("what they remember marks the stage as done, counts the story as told, and asks for nothing more", async () => {
    const { seen } = await one();
    const path = `interviews/${id}/s1/debrief`;
    const debrief = { asked: "How do you cover nights?\n\nWhy us?", told: ["night-shift"], went: "Well" };
    for (const [body, status] of [[{ seen, debrief: {}, on: today() }, 400], [{ seen, debrief: { with: "Dana" }, on: today() }, 400], [{ seen, debrief }, 400], [{ seen, debrief, on: addDays(today(), 1) }, 400], [{ seen: 0, debrief, on: today() }, 409], [{ seen, debrief: { ...debrief, told: ["gone"] }, on: today() }, 409]] as const) expect((await act(path, body)).status).toBe(status);
    expect((await one()).seen).toBe(seen);
    expect((await act(path, { seen, debrief, on: today(), heardBy: addDays(today(), 7) })).status).toBe(200);
    expect(await one()).toMatchObject({ over: true, stage: { status: "done", doneAt: today(), heardBy: addDays(today(), 7) }, debriefs: [{ asked: ["How do you cover nights?", "Why us?"], told: ["night-shift"], went: "Well" }], stories: [{ told: 1 }] });
    expect(await list()).toMatchObject({ ready: [{ stage: { id: "s2", status: "planned" } }], back: [], past: [{ stage: { id: "s1" }, noted: true }] });
  });

  test("a story is deleted only while the page is up to date", async () => {
    const { seen } = await stories();
    expect((await act("stories/remove", { seen: "old", id: "night-shift" })).status).toBe(409);
    expect((await act("stories/remove", { seen, id: "night-shift" })).status).toBe(200);
    expect((await stories()).stories).toEqual([]);
  });
});
