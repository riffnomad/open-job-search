import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { addDays, applicationDir, companySighting, createEntry, type Job, markSent, openStore, recordEvent, saveJobs, type Task, today, tracked } from "@ojs/core";
import { createApp } from "../src/app.ts";
import { cookieName } from "../src/guard.ts";

const PORT = 4798;
const TOKEN = "e".repeat(48);
const HOST = `127.0.0.1:${PORT}`;
let root: string;
let appDir: string;
let app: ReturnType<typeof createApp>;
let id: number;

// Made-up people and companies only. A stand-in AI that reads the letter's pay, and makes one term up.
const FAKE = `
const p = await Bun.stdin.text();
await Bun.write(import.meta.dir + "/prompt.txt", p);
const f = (o) => Object.entries(o).map(([name, value]) => ({ name, value }));
console.log(JSON.stringify({ currency: "GBP", period: "year", terms: [
  { term: "base", quote: "a salary of £41,000 a year", fields: f({ amount: "41000" }) },
  { term: "nonCompete", quote: "no competitor for 12 months", fields: f({ months: "12" }) },
], other: [] }));
`;

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), "ojs-web-offers-"));
  const person = join(root, "data", "sam");
  mkdirSync(join(person, "searches", "ops"), { recursive: true });
  writeFileSync(join(person, "person.json"), JSON.stringify({ name: "Sam" }));
  writeFileSync(join(person, "searches", "ops", "search.yaml"), "name: ops\ntargetRoles: [Shift lead]\nsalary: { min: 40000, target: 45000, currency: GBP, period: year }\npriorities: [flexibility, pay]\n");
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
  await recordEvent(appDir, { kind: "plan", at: addDays(today(), -5), source: "told", stages: [{ id: "", name: "Call" }, { id: "", name: "Panel" }] });
  await recordEvent(appDir, { kind: "stage", at: addDays(today(), -2), id: "s1", status: "done" });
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
const view = () => json(call(`/api/offers/${id}?person=sam&search=ops`));
const list = () => json(call("/api/offers?person=sam&search=ops"));
const save = async (terms: object, more: object = {}) => call(`/api/offers/${id}/save`, { person: "sam", search: "ops", seen: (await view()).seen, terms: { currency: "GBP", period: "year", ...terms }, ...more });
const track = async () => (await tracked(appDir)).offer;
async function done(res: Promise<Response>): Promise<any> {
  const { task: t, error } = await json(res);
  expect(error).toBeUndefined();
  for (let i = 0; i < 400; i++) {
    const { task } = (await json(call(`/api/tasks/${t}`))) as { task: Task };
    if (task.status !== "running") {
      expect([task.status, task.error]).toEqual(["done", undefined]);
      return task.result;
    }
    await Bun.sleep(10);
  }
  throw new Error("the task never ended");
}
const PAY = { base: { amount: 42000, how: "told" }, pension: { percent: 5, on: "band", how: "told" } };

describe("offers in the web app", () => {
  test("a letter only fills in the form: names hidden, made-up terms left out, nothing recorded, the letter not kept", async () => {
    await recordEvent(appDir, { kind: "reply", from: "Ilsabet Crane", at: addDays(today(), -1) });
    const before = (await view()).seen;
    const r = await done(call(`/api/offers/${id}/read`, { person: "sam", search: "ops", text: "Dear Sam, we offer a salary of £41,000 a year. Ilsabet Crane, kept-phrase" }));
    expect(r.terms).toMatchObject({ how: "written", currency: "GBP", base: { amount: 41000 } });
    expect(r.quotes).toEqual({ base: "a salary of £41,000 a year" });
    expect(r.dropped).toEqual([{ what: "non-compete", why: expect.stringMatching(/aren't in the letter/) }]);
    const prompt = readFileSync(join(root, "prompt.txt"), "utf8");
    expect(prompt).toContain("{{name_1}}");
    expect(prompt).not.toMatch(/Ilsabet|Crane/);
    expect((await view()).seen).toBe(before);
    expect(await track()).toBeUndefined();
    for (const f of ["jobs.db", "jobs.db-wal"]) if (existsSync(join(root, "data", f))) expect(readFileSync(join(root, "data", f), "latin1")).not.toContain("kept-phrase");
    const form = new FormData();
    form.set("file", new File(["hello"], "offer.pdf"));
    const up = await app.fetch(new Request(`http://${HOST}/api/offers/${id}/read/upload?person=sam&search=ops`, { method: "POST", body: form, headers: { host: HOST, cookie: `${cookieName(PORT)}=${TOKEN}`, "sec-fetch-site": "same-origin" } }));
    expect(up.status).toBe(422);
  });

  test("saved terms are weighed against their own numbers; empty, wrong and out-of-date ones are refused", async () => {
    expect((await save({})).status).toBe(400);
    expect((await save({ base: { amount: -1 } })).status).toBe(400);
    expect((await save({ ...PAY, start: { on: "2027-02-31" } })).status).toBe(400);
    expect((await list()).waiting).toHaveLength(1);
    const seen = (await view()).seen;
    const v = await json(save(PAY, { deadline: addDays(today(), 5) }));
    expect(v.error).toBeUndefined();
    expect((await save({ base: { amount: 1 } }, { seen })).status).toBe(409);
    expect(v.offer.against).toEqual([
      { yours: "minimum", number: "£40,000", says: "£2,000 above", under: false },
      { yours: "target", number: "£45,000", says: "£3,000 below", under: true },
    ]);
    expect(v.offer.raise.map((r: any) => r.says).join(" ")).toMatch(/Only told so far.*unconditional before handing in notice/s);
    expect(JSON.stringify(v)).not.toMatch(/their (own )?(minimum|target|numbers)|draft:|score|winner/);
  });

  test("only what changed is recorded, the rest keeps how they have it, and a term can be taken off", async () => {
    const same = await save(PAY, { deadline: addDays(today(), 5) });
    expect([same.status, (await json(same)).error]).toEqual([422, "Nothing has changed."]);
    await json(save({ ...PAY, base: { amount: 44000, how: "written" }, nonCompete: { months: 6, how: "told" }, other: ["health cover"] }, { deadline: addDays(today(), 5) }));
    expect(await track()).toMatchObject({ deadline: addDays(today(), 5), terms: { base: { amount: 44000, how: "written" }, pension: { how: "told" }, nonCompete: { months: 6 } }, revisions: [{ changed: ["base", "nonCompete"] }] });
    const v = await json(save({ base: { amount: 44000, how: "written" }, pension: PAY.pension }));
    expect(v.offer.lines).toEqual([
      { says: "Base: £44,000", written: true },
      { says: "Pension: employer 5% on the auto-enrolment band", written: false },
    ]);
    expect(await track()).toMatchObject({ terms: { other: [] } });
    expect((await track())!.deadline).toBeUndefined();
  });

  test("offers from every search side by side, in the order of their priorities; none once it's ended", async () => {
    const other = applicationDir(join(root, "data", "sam"), "other", 999, "Elsewhere Ltd");
    await recordEvent(other, { kind: "offer", terms: { base: { amount: 40000 }, officeDays: { days: 2 }, other: [] } });
    await json(save({ base: { amount: 44000, how: "written" }, officeDays: { days: 4, how: "told" } }));
    const l = await list();
    expect(l.offers.map((o: any) => o.otherSearch)).toEqual([undefined, "other"]);
    expect(l.differences.map((d: any) => [d.what, d.priority])).toEqual([["office days", "flexibility"], ["guaranteed pay", "pay"]]);
    expect(l.waiting).toEqual([]);
    await recordEvent(appDir, { kind: "end", outcome: "declined" });
    expect((await save(PAY)).status).toBe(422);
    expect((await view()).offer).toBeNull();
    expect((await list()).offers).toHaveLength(1);
  });
});
