import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { addContacts, companySighting, createEntry, type Job, openStore, saveJobs, setReached, searchCompany, type Task } from "@ojs/core";
import { createApp } from "../src/app.ts";
import { cookieName } from "../src/guard.ts";

const PORT = 4795;
const TOKEN = "f".repeat(48);
const HOST = `127.0.0.1:${PORT}`;
const realFetch = globalThis.fetch;
const opened: string[] = [];
let root: string;
let app: ReturnType<typeof createApp>;

// Made-up companies and pages only: anything else "doesn't answer".
const PAGES: Record<string, string> = { "https://acme.example/": "<title>Acme</title>" };
const SUGGESTED = { companies: [{ name: "Acme", website: "https://acme.example", why: "Runs a depot" }, { name: "Globex", website: null, why: null }, { name: "Initech", website: null, why: null }] };

beforeAll(async () => {
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = input instanceof Request ? input.url : String(input);
    opened.push(url);
    if (PAGES[url]) return new Response(PAGES[url], { headers: { "content-type": "text/html" } });
    throw new Error("no such site");
  }) as typeof fetch;
  root = mkdtempSync(join(tmpdir(), "ojs-webco-"));
  for (const person of ["sam", "alex"]) {
    const search = join(root, "data", person, "searches", "ops");
    mkdirSync(search, { recursive: true });
    writeFileSync(join(root, "data", person, "person.json"), JSON.stringify({ name: person === "sam" ? "Sam Secretname" : "Alex" }));
    writeFileSync(join(search, "search.yaml"), `name: ops\ntargetRoles: [Shift lead]\n${person === "sam" ? "titles: {core: [Shift Supervisor]}\nlocations: [Leeds]\n" : ""}`);
  }
  const fake = join(root, "fake-ai.ts");
  writeFileSync(fake, `await Bun.write(${JSON.stringify(join(root, "last-prompt.txt"))}, process.argv.slice(2).join(" ") + await Bun.stdin.text());\nconsole.log(${JSON.stringify(JSON.stringify(SUGGESTED))});`);
  writeFileSync(join(root, "data", "config.json"), JSON.stringify({ version: 1, defaultProvider: "fake", providers: { fake: { type: "agent-cli", preset: "custom", command: process.execPath, args: [fake] } } }));
  app = createApp({ env: { OJS_ROOT: root, PATH: process.env.PATH, REED_API_KEY: "test" }, port: PORT, token: TOKEN, pollMs: 10 });
  await createEntry("role", { employer: "Globex", positions: [{ title: "Picker", start: "2016-03", end: "2018-01" }] }, join(root, "data", "sam", "profile"));
  const at = new Date().toISOString();
  const job: Job = { id: "lever:umbrella:1", source: "lever", board: "umbrella", company: "Umbrella", title: "Shift Supervisor", locations: ["Leeds"], url: "https://example.com/jobs/1", pay: [] };
  const store = openStore(join(root, "data", "jobs.db"));
  saveJobs(store, [job], { seenAt: at, sighting: (j) => companySighting(j, at), search: { person: "sam", search: "ops" } });
  store.close();
});
afterAll(() => {
  globalThis.fetch = realFetch;
  app.close();
  rmSync(root, { recursive: true, force: true });
});

function call(path: string, body?: unknown): Promise<Response> {
  const headers: Record<string, string> = { host: HOST, cookie: `${cookieName(PORT)}=${TOKEN}`, "sec-fetch-site": "same-origin" };
  if (body !== undefined) headers["content-type"] = "application/json";
  return app.fetch(new Request(`http://${HOST}${path}`, { method: body !== undefined ? "POST" : "GET", headers, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) }));
}
const json = async (res: Response | Promise<Response>) => (await (await res).json()) as Record<string, any>;
const who = { person: "sam", search: "ops" };
const q = "person=sam&search=ops";
const view = () => json(call(`/api/companies?${q}`));
const id = async (name: string) => {
  const v = await view();
  return [...v.kept, ...v.suggested, ...v.dropped].find((c: { name: string }) => c.name === name).id as number;
};

async function finished(task: string): Promise<Task> {
  for (let i = 0; i < 500; i++) {
    const t = (await json(call(`/api/tasks/${task}`))).task as Task;
    if (t.status !== "running") return t;
    await Bun.sleep(20);
  }
  throw new Error("the task never finished");
}

describe("the companies page", () => {
  test("starts with companies met in ads; the estimate says what's asked before anything runs", async () => {
    expect(await view()).toEqual({ kept: [], suggested: [], dropped: [], met: [{ name: "Umbrella", jobs: 1 }], countries: ["gb"] });
    const e = await json(call(`/api/companies/estimate?${q}`));
    expect(e).toEqual({ provider: "fake", most: 20, titles: ["Shift Supervisor"], locations: ["Leeds"] });
    const none = await call("/api/companies/estimate?person=alex&search=ops");
    expect(none.status).toBe(422);
    expect((await json(none)).error).toMatch(/titles/);
    expect((await call("/api/companies?person=sam")).status).toBe(400);
  });

  test("suggesting runs as a task, tells the AI nothing about the person, and checks websites", async () => {
    const res = await call("/api/companies/suggest", who);
    expect(res.status).toBe(202);
    const t = await finished((await json(res)).task);
    expect(t.error).toBeUndefined();
    expect(t.result).toEqual({ added: 3, already: 0 });
    const asked = readFileSync(join(root, "last-prompt.txt"), "utf8");
    expect(asked).toContain("Shift Supervisor");
    for (const secret of ["Secretname", "Globex", "Picker"]) expect(asked).not.toContain(secret);
    const v = await view();
    expect(v.suggested).toMatchObject([{ name: "Acme", why: "Runs a depot", website: "https://acme.example/", site: "found" }, { name: "Globex", site: "unchecked" }, { name: "Initech" }]);
    expect(opened).toEqual(["https://acme.example/"]);
    // Alex has a list of their own.
    expect((await json(call("/api/companies?person=alex&search=ops"))).suggested).toEqual([]);
  });

  test("keeping asks for the country, then searches for its name there", async () => {
    const acme = await id("Acme");
    const first = await json(call("/api/companies/keep", { ...who, id: acme }));
    expect(first).toMatchObject({ how: "none", company: { needs: "country", looksOn: [], notes: [] } });
    expect((await call("/api/companies/keep", { ...who, id: acme, country: "fr" })).status).toBe(400);
    const r = await json(call("/api/companies/keep", { ...who, id: acme, country: "gb" }));
    expect(r).toMatchObject({ how: "search", company: { looksOn: [{ kind: "search", name: "Reed", where: "Leeds" }] } });
    expect(r.company.needs).toBeUndefined();
    const plan = (await json(call(`/api/jobs/where?${q}`))).plan;
    expect(plan.items).toMatchObject([{ oneCompany: true, company: "Acme" }]);
  });

  test("what the last look found and left out is shown, and doubts are asked about and settled", async () => {
    const store = openStore(join(root, "data", "jobs.db"));
    store.db.prepare("UPDATE plan_items SET last_run = ?, last_new = 2, last_counts = ?, maybe = ?").run(new Date().toISOString(), JSON.stringify({ ads: 5, elsewhere: 300 }), '["Acme Stores"]');
    const entry = searchCompany(store, who, "Acme")!;
    setReached(store, entry.id, { ...entry.reached!, maybeBoards: [{ source: "greenhouse", board: "acme", company: "Acme", jobs: 4 }, { source: "workable", board: "acme", company: "Acme", jobs: 1 }] });
    store.close();
    const c = (await view()).kept[0];
    expect(c).toMatchObject({ looksOn: [{ lastNew: 2, counts: { ads: 5, elsewhere: 300 } }], maybeSame: ["Acme Stores"], maybeBoards: [{ name: "Greenhouse", jobs: 4 }, { name: "Workable" }] });
    expect((await call("/api/contacts/company", { person: "sam", a: "Acme Stores", b: "Acme", verdict: "different" })).status).toBe(200);
    expect((await view()).kept[0].maybeSame).toEqual([]);

    const answer = (source: string, theirs: boolean) => call("/api/companies/board", { ...who, id: c.id, source, board: "acme", theirs });
    expect((await json(answer("workable", false))).company.maybeBoards).toHaveLength(1);
    expect((await json(answer("greenhouse", true))).company).toMatchObject({ maybeBoards: [], looksOn: [{ kind: "board", name: "Greenhouse", where: "Leeds" }] });
    expect((await answer("lever", true)).status).toBe(422);
  });

  test("dropping stops the looking and can be turned round; one can be added by name", async () => {
    const acme = await id("Acme");
    expect(await json(call("/api/companies/drop", { ...who, id: acme }))).toEqual({ dropped: "Acme" });
    expect((await json(call(`/api/jobs/where?${q}`))).plan.items).toEqual([]);
    expect((await view()).dropped).toMatchObject([{ name: "Acme" }]);
    expect((await json(call("/api/companies/keep", { ...who, id: acme }))).how).toBe("board");

    expect((await json(call("/api/companies/keep", { ...who, name: "Hooli Labs", website: "http://127.0.0.1/" }))).error).toMatch(/public web address/);
    expect((await call("/api/companies/keep", { ...who, name: "  " })).status).toBe(400);
    expect((await call("/api/companies/keep", { ...who, id: 9999 })).status).toBe(404);
    expect((await call("/api/companies/keep", { person: "alex", search: "ops", id: acme })).status).toBe(404);
    expect((await json(call("/api/companies/keep", { ...who, name: "Umbrella" }))).company).toMatchObject({ name: "Umbrella", from: "ads" });
    expect((await view()).met).toEqual([]);
  });
});

describe("a way in to a kept company", () => {
  test("there before any job is worth one: who they know, whether they've worked there, and links never opened", async () => {
    const globex = await id("Globex");
    expect((await call(`/api/ways-in/company/${globex}?${q}`)).status).toBe(404);
    await call("/api/companies/keep", { ...who, id: globex });
    await addContacts(join(root, "data", "sam"), [{ name: "Jo Marsh", company: "Globex", closeness: "know" }]);
    const before = opened.length;
    const l = await json(call(`/api/ways-in?${q}`));
    expect(l.jobs).toEqual([]);
    expect(l.companies.find((c: { id: number }) => c.id === globex)).toEqual({ id: globex, company: "Globex", people: ["Jo Marsh"], worked: true, toSettle: 0 });
    const w = await json(call(`/api/ways-in/company/${globex}?${q}`));
    expect(w).toMatchObject({ company: "Globex", people: [{ name: "Jo Marsh", approach: "ask" }], worked: [{ employer: "Globex", titles: ["Picker"] }] });
    expect(w.links.find((x: { kind: string }) => x.kind === "peers").url).toContain("Shift");
    expect(opened.length).toBe(before);
  });

  test("once one of its jobs is saved, the job stands for it", async () => {
    const job = (await json(call(`/api/jobs?${q}`))).groups.notJudged[0];
    await call("/api/jobs/state", { ...who, roleId: job.roleId, state: "saved" });
    const l = await json(call(`/api/ways-in?${q}`));
    expect(l.jobs).toMatchObject([{ company: "Umbrella" }]);
    expect(l.companies.map((c: { company: string }) => c.company)).toEqual(["Acme", "Globex"]);
  });
});
