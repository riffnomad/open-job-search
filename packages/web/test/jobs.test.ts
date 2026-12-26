import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { companySighting, createEntry, type Job, openStore, saveJobs, type Task, taskEvents } from "@ojs/core";
import { createApp } from "../src/app.ts";
import { cookieName } from "../src/guard.ts";

const PORT = 4798;
const TOKEN = "e".repeat(48);
const HOST = `127.0.0.1:${PORT}`;
let root: string;
let app: ReturnType<typeof createApp>;
const ids: number[] = [];

// A made-up ad, and what the stand-in AI reads from it and judges.
const AD = `Shift Supervisor
Northgate Freight is hiring a Shift Supervisor for our Leeds depot.
Hybrid: two days a week on site.
You will lead a team of 10 on the night shift.
Requirements:
- 2+ years supervising a team`;
const FACTS = {
  workMode: { value: "hybrid", quote: "Hybrid: two days a week on site" },
  requirements: [{ text: "2+ years supervising a team", kind: "skill", importance: "must", quote: "2+ years supervising a team" }],
  notes: [],
};
const FIT = {
  hardRules: [],
  wants: [],
  gates: [],
  priorities: [],
  requirements: [{ id: "r1", verdict: "strong", profile: "Shift Supervisor", why: "they supervised a shift" }],
  level: { verdict: "same" },
  reach: { verdict: "yes" },
  fits: ["Supervised a shift before"],
  missing: [],
};

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), "ojs-jobs-"));
  const search = join(root, "data", "sam", "searches", "ops");
  mkdirSync(search, { recursive: true });
  writeFileSync(join(root, "data", "sam", "person.json"), JSON.stringify({ name: "Sam" }));
  writeFileSync(join(search, "search.yaml"), "name: ops\ntargetRoles: [Shift lead]\ntitles:\n  core: [Shift Supervisor]\n  related: []\n  open: []\n  exclude: []\n");
  const fake = join(root, "fake-ai.ts");
  writeFileSync(
    fake,
    [
      "const p = await Bun.stdin.text();",
      // Waits while a test holds it, so what's shown during a run can be checked.
      `while (await Bun.file(${JSON.stringify(join(root, "hold"))}).exists()) await Bun.sleep(5);`,
      `await Bun.write(${JSON.stringify(join(root, "last-prompt.txt"))}, p);`,
      `const titles = [...p.matchAll(/^(\\d+)\\. "(.+)"$/gm)];`,
      `if (p.includes("You compare job ad titles")) console.log(JSON.stringify({ results: titles.map((m) => ({ n: Number(m[1]), verdict: m[2].includes("Payroll") ? "different" : "related", why: "by its title" })) }));`,
      `else console.log(p.includes("You judge how one job fits") ? ${JSON.stringify(JSON.stringify(FIT))} : ${JSON.stringify(JSON.stringify(FACTS))});`,
    ].join("\n"),
  );
  writeFileSync(
    join(root, "data", "config.json"),
    JSON.stringify({ version: 1, defaultProvider: "fake", providers: { fake: { type: "agent-cli", preset: "custom", command: process.execPath, args: [fake] } } }),
  );
  app = createApp({ env: { OJS_ROOT: root, PATH: process.env.PATH }, port: PORT, token: TOKEN, pollMs: 10 });
  await createEntry("role", { employer: "Acme Logistics", positions: [{ title: "Shift Supervisor", start: "2021-03" }] }, join(root, "data", "sam", "profile"));
  const at = new Date().toISOString();
  const job = (n: number, company: string): Job => ({ id: `greenhouse:${company.toLowerCase()}:${n}`, source: "greenhouse", board: company.toLowerCase(), company, title: "Shift Supervisor", locations: ["Leeds"], url: `https://example.com/jobs/${n}`, pay: [], description: AD });
  const store = openStore(join(root, "data", "jobs.db"));
  const saved = saveJobs(store, [job(1, "Northgate"), job(2, "Eastbay"), job(3, "Westfield")], { seenAt: at, sighting: (j) => companySighting(j, at), search: { person: "sam", search: "ops" } });
  for (const j of saved.byJob.values()) ids.push(j.roleId);
  store.close();
});
afterAll(() => {
  app.close();
  rmSync(root, { recursive: true, force: true });
});

function call(path: string, json?: unknown): Promise<Response> {
  const headers: Record<string, string> = { host: HOST, cookie: `${cookieName(PORT)}=${TOKEN}`, "sec-fetch-site": "same-origin" };
  if (json !== undefined) headers["content-type"] = "application/json";
  return app.fetch(new Request(`http://${HOST}${path}`, { method: json !== undefined ? "POST" : "GET", headers, body: json !== undefined ? JSON.stringify(json) : undefined }));
}
const json = async <T = Record<string, any>>(res: Response | Promise<Response>) => (await (await res).json()) as T;
const who = { person: "sam", search: "ops" };
const q = "person=sam&search=ops";

async function finished(task: string): Promise<Task> {
  for (let i = 0; i < 500; i++) {
    const t = (await json<{ task: Task }>(call(`/api/tasks/${task}`))).task;
    if (t.status !== "running") return t;
    await Bun.sleep(20);
  }
  throw new Error("the task never finished");
}

describe("the jobs list and judging", () => {
  test("lists what's found, not judged yet, in the order it would be judged", async () => {
    const r = await json(call(`/api/jobs?${q}`));
    expect(r.groups.notJudged).toHaveLength(3);
    expect(r.groups.notJudged[0]).toMatchObject({ title: "Shift Supervisor", tag: "core", todo: "read the ad's facts", state: "new" });
    expect(r.todo).toBe(3);
    expect(r.newSince.count).toBe(3);
    expect(r.hasProfile).toBe(true);
    expect(r.hasTitles).toBe(true);
    expect(r.plan.items).toEqual([]);
  });

  test("a search must be named, and a job must be the search's", async () => {
    expect((await call("/api/jobs?person=sam")).status).toBe(400);
    expect((await call(`/api/jobs/999999?${q}`)).status).toBe(404);
  });

  test("the estimate counts the AI calls first; there's no cost to go on yet", async () => {
    const e = await json(call(`/api/jobs/estimate?${q}`));
    expect(e).toMatchObject({ todo: 3, max: 25, newTitles: 0 });
    expect(e.jobs).toHaveLength(3);
    expect(e.jobs[0]).toMatchObject({ title: "Shift Supervisor", company: expect.any(String), places: ["Leeds"], calls: { least: 2, most: 4 } });
    expect(e.costPerJob).toBeUndefined();
  });

  test("judging the jobs they chose runs as a task: facts read from the ad, then the fit, each saved and said as it's done", async () => {
    expect((await call("/api/jobs/judge", who)).status).toBe(400);
    writeFileSync(join(root, "hold"), "");
    // The same job twice is judged once.
    const res = await call("/api/jobs/judge", { ...who, roleIds: [ids[0], ids[1], ids[0]] });
    expect(res.status).toBe(202);
    const { task } = await json(res);
    // While it runs: the page is told, so it can pick it up again, and a second run is refused.
    expect((await json(call(`/api/jobs?${q}`))).judging).toMatchObject({ task });
    expect((await json(call(`/api/jobs/${ids[2]}?${q}`))).judging).toBe(true);
    const second = await call("/api/jobs/judge", { ...who, roleIds: [ids[2]] });
    rmSync(join(root, "hold"));
    expect(second.status).toBe(409);
    const t = await finished(task);
    const items = taskEvents(app.store, task).filter((e) => e.type === "item").map((e) => e.data as Record<string, unknown>);
    expect(items[0]).toEqual({ total: 2 });
    expect(items.filter((i) => i.state === "judging")).toHaveLength(2);
    expect(items.filter((i) => i.state === "done" && i.band).map((i) => i.roleId).sort()).toEqual([ids[0], ids[1]].sort());
    expect(t.status, t.error).toBe("done");
    expect(t.result as unknown[]).toHaveLength(2);
    expect((t.result as { band?: string; error?: string }[]).every((x) => x.band && !x.error)).toBe(true);
    expect(readFileSync(join(root, "last-prompt.txt"), "utf8")).toContain("Northgate Freight is hiring");
    const r = await json(call(`/api/jobs?${q}`));
    const judged = [...r.groups.strong, ...r.groups.good, ...r.groups.maybe, ...r.groups.weak];
    expect(judged).toHaveLength(2);
    expect(judged[0].fitSays).toContain("Meets 1 of 1 requirement");
    expect(r.groups.notJudged).toHaveLength(1);
    expect(r.todo).toBe(1);
    expect(r.judging).toBeUndefined();
  });

  test("one job shows its facts with the ad's words, the band and its reasons", async () => {
    const r = await json(call(`/api/jobs?${q}`));
    const id = [...r.groups.strong, ...r.groups.good, ...r.groups.maybe, ...r.groups.weak][0].roleId;
    const j = await json(call(`/api/jobs/${id}?${q}`));
    expect(j.facts.workMode).toEqual({ value: "hybrid", quote: "Hybrid: two days a week on site" });
    expect(j.evaluation.band).toBeDefined();
    expect(j.fit.fits).toEqual(["Supervised a shift before"]);
    expect(j.adText).toContain("night shift");
    expect(j.ads[0].url).toMatch(/^https:\/\/example\.com\/jobs\/\d$/);
  });

  test("judging one again, by id, and a batch that's too big is refused", async () => {
    const t = await finished((await json(call("/api/jobs/judge", { ...who, roleIds: [ids[0]], again: true }))).task);
    expect(t.status, t.error).toBe("done");
    expect((await call("/api/jobs/judge", { ...who, roleIds: [ids[0], ids[1]], again: true })).status).toBe(400);
    expect((await call("/api/jobs/judge", { ...who, roleIds: Array.from({ length: 26 }, (_, i) => i + 1) })).status).toBe(400);
  });

  test("the cost of judging so far is shown before the next batch", async () => {
    // The stand-in AI reports no cost, so there's still none to go on.
    const e = await json(call(`/api/jobs/estimate?${q}`));
    expect(e.costPerJob).toBeUndefined();
  });

  test("new titles are checked on their own, before choosing", async () => {
    const t = await finished((await json(call("/api/jobs/titles", who))).task);
    expect(t.status, t.error).toBe("done");
    expect(t.result).toEqual({ checked: 0, different: 0 });
  });
});

describe("their calls", () => {
  test("not for me hides a job with a reason; three for the same reason ask about a preference", async () => {
    expect((await call("/api/jobs/state", { ...who, roleId: ids[0], state: "dismissed", reason: "shoe-size" })).status).toBe(400);
    let last: Record<string, any> = {};
    for (const id of ids) last = await json(call("/api/jobs/state", { ...who, roleId: id, state: "dismissed", reason: "pay", why: "too low" }));
    expect(last.nudges).toHaveLength(1);
    expect(last.nudges[0]).toMatchObject({ reason: "pay", count: 3 });
    const r = await json(call(`/api/jobs?${q}`));
    expect(r.groups.dismissed).toHaveLength(3);
    expect(r.groups.dismissed[0]).toMatchObject({ reason: "the pay is too low", why: "too low" });
    expect(r.nudges).toHaveLength(1);
    await json(call("/api/jobs/nudge", { ...who, reason: "pay", answer: "kept" }));
    expect((await json(call(`/api/jobs?${q}`))).nudges).toEqual([]);
  });

  test("restore brings one back, and save keeps it at the top", async () => {
    await json(call("/api/jobs/state", { ...who, roleId: ids[0], state: "seen" }));
    await json(call("/api/jobs/state", { ...who, roleId: ids[1], state: "saved", why: "near home" }));
    const r = await json(call(`/api/jobs?${q}`));
    expect(r.groups.saved.map((x: { roleId: number }) => x.roleId)).toEqual([ids[1]]);
    expect(r.groups.dismissed).toHaveLength(1);
    expect((await call("/api/jobs/state", { ...who, roleId: 999999, state: "saved" })).status).toBe(404);
  });

  test("shown jobs stop being new", async () => {
    await json(call("/api/jobs/seen", { ...who, roleIds: ids }));
    expect((await json(call(`/api/jobs?${q}`))).newSince.count).toBe(0);
  });
});

describe("where to look", () => {
  test("lists the job boards, saying which need a key or are switched off", async () => {
    const r = await json(call(`/api/jobs/where?${q}`));
    const adzuna = r.sources.find((s: { id: string }) => s.id === "adzuna");
    expect(adzuna.needsKeys.env.length).toBeGreaterThan(0);
    expect(r.sources.find((s: { id: string }) => s.id === "linkedin").off).toBeTruthy();
    expect(r.looksFor).toEqual(["Shift Supervisor"]);
  });

  test("boards that need a key or are off are refused with what to do; others are added to the plan", async () => {
    expect((await json(call("/api/jobs/plan/add", { ...who, source: "adzuna" }))).error).toMatch(/needs a key/);
    expect((await json(call("/api/jobs/plan/add", { ...who, source: "linkedin" }))).error).toMatch(/ojs jobs on linkedin --yes/);
    const r = await json(call("/api/jobs/plan/add", { ...who, source: "remotive" }));
    expect(r.added).toBe(true);
    expect(r.plan.items).toHaveLength(1);
    expect(r.plan.items[0]).toMatchObject({ kind: "search", source: "remotive" });
    const again = await json(call("/api/jobs/plan/add", { ...who, source: "remotive" }));
    expect(again.added).toBe(false);
  });

  test("how often, and taking one out; nowhere to look can't be looked at", async () => {
    expect((await call("/api/jobs/plan/every", { ...who, hours: 5 })).status).toBe(400);
    const r = await json(call("/api/jobs/plan/every", { ...who, hours: 24 }));
    expect(r.plan.everyHours).toBe(24);
    const removed = await json(call("/api/jobs/plan/remove", { ...who, id: r.plan.items[0].id }));
    expect(removed.plan.items).toEqual([]);
    expect((await call("/api/jobs/look", who)).status).toBe(422);
  });

  test("Look now has the AI check new titles: a different kind of job is left out, and still there to open", async () => {
    await json(call("/api/jobs/plan/add", { ...who, source: "remotive" }));
    const ad = (n: number, title: string) => ({ id: n, url: `https://remotive.com/remote-jobs/x/${n}`, title, company_name: `Firm ${n}`, candidate_required_location: "UK", salary: "£40,000 - £45,000 per year", description: "<p>Shift Supervisor work.</p>" });
    const real = globalThis.fetch;
    globalThis.fetch = (async () => Response.json({ jobs: [ad(1, "Payroll Shift Supervisor Manager"), ad(2, "Night Shift Supervisor Lead")] })) as unknown as typeof fetch;
    try {
      const t = await finished((await json(call("/api/jobs/look", who))).task);
      expect(t.status, t.error).toBe("done");
      expect(t.result).toMatchObject({ newJobs: 2, titles: { checked: 2, different: 1 } });
    } finally {
      globalThis.fetch = real;
    }
    const r = await json(call(`/api/jobs?${q}`));
    expect(r.groups.different).toHaveLength(1);
    expect(r.groups.different[0]).toMatchObject({ title: "Payroll Shift Supervisor Manager", leftOut: true });
    expect(r.groups.notJudged[0]).toMatchObject({ title: "Night Shift Supervisor Lead", places: ["UK"], remote: true, pay: { min: 40000, max: 45000, period: "year" } });
    expect(r.newSince.count).toBe(1);
    expect((await call(`/api/jobs/${r.groups.different[0].roleId}?${q}`)).status).toBe(200);
    expect((await json(call(`/api/jobs/estimate?${q}`))).newTitles).toBe(0);
  });
});

describe("what the employer told them", () => {
  test("is kept for the job, read when it's judged again, and offered for what the ad left out", async () => {
    const id = ids[2]!;
    const at = `/api/jobs/${id}?${q}`;
    // Hidden by an earlier test: a hidden job never asks to be judged.
    expect((await call("/api/jobs/state", { ...who, roleId: id, state: "seen" })).status).toBe(200);
    await finished((await json<{ task: string }>(call("/api/jobs/judge", { ...who, roleIds: [id], again: true }))).task);
    expect(await json(call(at))).toMatchObject({ told: [], toAsk: [] });
    expect((await call(`/api/jobs/${id}/told`, { ...who, told: { hours: 9 } })).status).toBe(400);
    expect((await call("/api/jobs/999999/told", { ...who, told: { hours: "days" } })).status).toBe(422);
    expect((await call(`/api/jobs/${id}/told`, { ...who, told: { hours: "days only", pay: "£40,000 a year" } })).status).toBe(200);
    const v = await json(call(at));
    expect(v.told).toEqual([{ about: "hours", said: "days only" }, { about: "pay", said: "£40,000 a year" }]);
    expect(v.todo).toContain("the employer's answers have changed");
    await finished((await json<{ task: string }>(call("/api/jobs/judge", { ...who, roleIds: [id] }))).task);
    expect(readFileSync(join(root, "last-prompt.txt"), "utf8")).toContain("The employer told them, about hours: days only");
    expect((await json(call(at))).facts.pay).toMatchObject({ from: "told", quote: "£40,000 a year" });
  });
});

describe("an ad they paste", () => {
  const POSTED = AD.replaceAll("Northgate Freight", "Harbour Foods").replace("Leeds depot", "Hull depot, which runs day and night all year round");
  const add = (o: object) => call("/api/jobs/paste", { ...who, text: POSTED, title: "Night Shift Lead", company: "Harbour Foods", place: "Hull", ...o });

  test("is saved, shown with no link, and judged like any other", async () => {
    expect((await call("/api/jobs/paste/read", { ...who, text: "https://example.com/1" })).status).toBe(422);
    expect((await add({ company: "" })).status).toBe(422);
    const { roleId, already } = await json(add({}));
    expect(already).toBe(false);
    const v = await json(call(`/api/jobs/${roleId}?${q}`));
    expect(v).toMatchObject({ state: "saved", handAdded: false, fullText: true, pasted: true, canPaste: true, places: ["Hull"], todo: "read the ad's facts", ads: [{ source: "self", url: "" }] });
    expect((await json(call(`/api/applications/${roleId}?${q}`))).adUrl).toBeNull();
    const { task } = await json<{ task: string }>(call("/api/jobs/judge", { ...who, roleIds: [roleId] }));
    expect((await finished(task)).status).toBe("done");
    expect((await json(call(`/api/jobs/${roleId}?${q}`))).evaluation).toBeDefined();
  });

  test("is asked for only when ojs can't get the whole ad itself", async () => {
    const at = new Date().toISOString();
    const part = (source: string): Job => ({ id: `${source}:gb:7`, source, board: "gb", company: `${source} Test Co`, title: "Shift Lead", locations: ["Leeds"], url: `https://example.com/${source}`, pay: [], description: "Lead a shift", partialText: true });
    const store = openStore(join(root, "data", "jobs.db"));
    const saved = saveJobs(store, [part("reed"), part("adzuna")], { seenAt: at, sighting: (j) => companySighting(j, at), search: who });
    store.close();
    const view = (s: string) => json(call(`/api/jobs/${saved.byJob.get(`${s}:gb:7`)!.roleId}?${q}`));
    expect((await view("reed")).canPaste).toBeUndefined();
    expect((await view("adzuna")).canPaste).toBe(true);
  });

  test("can't replace the whole ad a company's own board gave, or reach another search's job", async () => {
    expect((await json(call(`/api/jobs/${ids[1]}?${q}`))).canPaste).toBeUndefined();
    expect((await call(`/api/jobs/${ids[1]}/text`, { ...who, text: POSTED })).status).toBe(422);
    expect((await call("/api/jobs/999999/text", { ...who, text: POSTED })).status).toBe(404);
  });
});

test("an agency's ad and one that says it has closed are labelled, in the list, on the job and for a way in", async () => {
  const at = new Date().toISOString();
  const ad = (n: number, o: Partial<Job>): Job => ({ id: `reed:gb:9${n}`, source: "reed", board: "gb", company: `Hartwell ${n}`, title: "Shift Supervisor", locations: ["Leeds"], url: `https://example.com/r/${n}`, pay: [], description: "Lead a shift", ...o });
  const store = openStore(join(root, "data", "jobs.db"));
  const saved = saveJobs(store, [ad(1, { agency: true }), ad(2, { description: "Our client is hiring a supervisor.", closesAt: "2099-01-01" }), ad(3, { closesAt: "2099-01-01", description: "Lead a shift.\nWe are no longer accepting applications." })], { seenAt: at, sighting: (j) => companySighting(j, at), search: { person: "sam", search: "ops" } });
  store.close();
  const [sure, likely, closed] = [...saved.byJob.values()].map((j) => j.roleId);
  const q = "person=sam&search=ops";
  const list = Object.values((await json(call(`/api/jobs?${q}`))).groups as Record<string, any[]>).flat();
  const of = (id?: number) => list.find((j) => j.roleId === id);
  expect(of(sure).agency).toMatchObject({ sure: true, says: expect.stringContaining("says Reed. The employer may be someone else.") });
  expect(of(likely).agency).toMatchObject({ sure: false, says: expect.stringContaining("“Our client is hiring a supervisor.”") });
  expect(of(closed).agency).toBeUndefined();
  // Not "Closes 1 January" beside it.
  expect(of(closed).notes).toEqual(["The ad says it has closed: “We are no longer accepting applications.”"]);
  expect((await json(call(`/api/jobs/${sure}?${q}`))).agency.sure).toBe(true);
  expect((await json(call(`/api/ways-in/${sure}?${q}`))).agency.sure).toBe(true);
});
