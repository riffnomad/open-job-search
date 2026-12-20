import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { addContacts, companySighting, createEntry, type Job, openStore, saveJobs, setRoleState } from "@ojs/core";
import { createApp } from "../src/app.ts";
import { cookieName } from "../src/guard.ts";

const PORT = 4796;
const TOKEN = "e".repeat(48);
const HOST = `127.0.0.1:${PORT}`;
let root: string;
let app: ReturnType<typeof createApp>;
let northgate: number;
let eastbay: number;
let passed: number;

// Made-up people and companies only.
beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), "ojs-waysin-"));
  for (const person of ["sam", "alex"]) {
    const search = join(root, "data", person, "searches", "ops");
    mkdirSync(search, { recursive: true });
    writeFileSync(join(root, "data", person, "person.json"), JSON.stringify({ name: person }));
    writeFileSync(join(search, "search.yaml"), "name: ops\ntargetRoles: [Shift lead]\n");
  }
  app = createApp({ env: { OJS_ROOT: root, PATH: process.env.PATH }, port: PORT, token: TOKEN, pollMs: 10 });
  await createEntry("role", { employer: "Eastbay Ltd", positions: [{ title: "Picker", start: "2016-03", end: "2018-01" }] }, join(root, "data", "sam", "profile"));
  const at = new Date().toISOString();
  const job = (n: number, company: string): Job => ({ id: `lever:b${n}:${n}`, source: "lever", board: `b${n}`, company, title: "Shift Supervisor", locations: ["Leeds"], url: `https://example.com/jobs/${n}`, pay: [] });
  const store = openStore(join(root, "data", "jobs.db"));
  const jobs = [job(1, "Northgate Foods"), job(2, "Eastbay"), job(3, "Southfield")];
  const saved = saveJobs(store, jobs, { seenAt: at, sighting: (j) => companySighting(j, at), search: { person: "sam", search: "ops" } });
  [northgate, eastbay, passed] = jobs.map((j) => saved.byJob.get(j.id)!.roleId) as [number, number, number];
  for (const roleId of [northgate, eastbay]) setRoleState(store, { person: "sam", search: "ops", roleId, state: "saved", by: "person" });
  setRoleState(store, { person: "sam", search: "ops", roleId: passed, state: "dismissed", reason: "place", by: "person" });
  store.close();
});
afterAll(() => {
  app.close();
  rmSync(root, { recursive: true, force: true });
});

function call(path: string, body?: unknown): Promise<Response> {
  const headers: Record<string, string> = { host: HOST, cookie: `${cookieName(PORT)}=${TOKEN}`, "sec-fetch-site": "same-origin" };
  if (body !== undefined) headers["content-type"] = "application/json";
  return app.fetch(new Request(`http://${HOST}${path}`, { method: body !== undefined ? "POST" : "GET", headers, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) }));
}
const json = async (res: Response | Promise<Response>) => (await (await res).json()) as Record<string, any>;
const q = "person=sam&search=ops";
const save = (body: Record<string, unknown>) => call("/api/contacts/save", { person: "sam", closeness: "know", ...body });
const contacts = async () => (await json(call(`/api/contacts?${q}`))).contacts as Record<string, any>[];
const way = (id: number) => json(call(`/api/ways-in/${id}?${q}`));

describe("a way in", () => {
  test("saved jobs are listed, passed ones aren't; each starts with links, built and never opened", async () => {
    const l = await json(call(`/api/ways-in?${q}`));
    expect(l.jobs.map((j: { roleId: number }) => j.roleId).sort()).toEqual([northgate, eastbay].sort());
    expect(l.jobs.find((j: { roleId: number }) => j.roleId === eastbay)).toMatchObject({ people: [], worked: true, toSettle: 0 });
    const w = await way(northgate);
    expect(w.people).toEqual([]);
    expect(w.links.map((x: { kind: string }) => x.kind)).toEqual(expect.arrayContaining(["known", "recruiters"]));
    expect(w.limits).toEqual({ note: 200, freeNotesAMonth: 3 });
    expect((await way(eastbay)).worked).toEqual([{ employer: "Eastbay Ltd", years: "2016–2018", titles: ["Picker"] }]);
    expect((await call(`/api/ways-in/99999?${q}`)).status).toBe(404);
    expect((await call("/api/ways-in?person=sam")).status).toBe(400);
  });

  test("someone added shows under their company's job, with how to approach them, and stays this person's", async () => {
    expect((await save({ name: "Jo Marsh", company: "Northgate Foods", url: "linkedin.com/in/jo-example", how: "worked together" })).status).toBe(201);
    expect((await way(northgate)).people).toMatchObject([{ name: "Jo Marsh", closeness: "know", approach: "ask", url: "https://linkedin.com/in/jo-example" }]);
    expect(await contacts()).toMatchObject([{ name: "Jo Marsh", jobs: [{ roleId: northgate }] }]);
    expect(readFileSync(join(root, "data", "sam", "contacts.yaml"), "utf8")).toContain("from: linkedin");
    expect((await json(call("/api/contacts?person=alex&search=ops"))).contacts).toEqual([]);
    expect((await json(call("/api/contacts?person=sam"))).contacts).toHaveLength(1);
  });

  test("adding someone again never replaces what was saved", async () => {
    const r = await save({ name: "jo marsh", company: "Northgate Foods", closeness: "met" });
    expect(r.status).toBe(422);
    expect((await json(r)).error).toContain("already in your contacts");
    expect((await contacts())[0]).toMatchObject({ closeness: "know", how: "worked together" });
  });

  test("what's typed is checked, and only web links are kept or shown", async () => {
    for (const bad of [{ name: " " }, { name: "Ana", closeness: "best" }, { name: "Ana", url: "javascript:alert(1)" }, { name: "Ana", url: "not a link" }, { name: "x".repeat(121) }]) expect((await save(bad)).status).toBe(400);
    await addContacts(join(root, "data", "alex"), [{ name: "Lee Park", url: "javascript:alert(1)" }]);
    const [lee] = (await json(call("/api/contacts?person=alex&search=ops"))).contacts;
    expect(lee.name).toBe("Lee Park");
    expect(lee.url).toBeUndefined();
  });

  test("an edit clears what's emptied, and is refused on top of a change they haven't seen", async () => {
    const [jo] = await contacts();
    const edit = { id: jo!.id, base: jo!.base, name: "Jo Marsh", company: "Northgate Foods", closeness: "close", how: "" };
    expect((await save(edit)).status).toBe(200);
    expect((await contacts())[0]).toMatchObject({ closeness: "close", how: "" });
    const again = await save(edit);
    expect(again.status).toBe(409);
    expect((await json(again)).stale).toBe(true);
    expect((await save({ ...edit, id: "ghost" })).status).toBe(404);
  });

  test("a company name that may be the same is asked about once, and the answer can be turned round", async () => {
    await save({ name: "Ana Silva", company: "Northgate Bakery" });
    await save({ name: "Bo Reed", company: "Northgate Bakery" });
    expect((await way(northgate)).toSettle).toEqual([{ a: "Northgate Bakery", b: "Northgate Foods", people: ["Ana Silva", "Bo Reed"], workedThere: false }]);
    const answer = (verdict: string) => call("/api/contacts/company", { person: "sam", a: "Northgate Bakery", b: "Northgate Foods", verdict });
    expect((await answer("maybe")).status).toBe(400);
    expect((await answer("different")).status).toBe(200);
    expect(await way(northgate)).toMatchObject({ toSettle: [], people: [{ name: "Jo Marsh" }] });
    await answer("same");
    expect((await way(northgate)).people.map((p: { name: string }) => p.name).sort()).toEqual(["Ana Silva", "Bo Reed", "Jo Marsh"]);
  });

  test("forgetting someone removes them for good", async () => {
    const jo = (await contacts()).find((c) => c.name === "Jo Marsh")!;
    expect(await json(call("/api/contacts/forget", { person: "sam", id: jo.id }))).toEqual({ forgotten: "Jo Marsh" });
    expect(readFileSync(join(root, "data", "sam", "contacts.yaml"), "utf8")).not.toContain("Jo Marsh");
    expect((await call("/api/contacts/forget", { person: "sam", id: jo.id })).status).toBe(404);
  });
});
