import { afterAll, beforeAll, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { addDays, today } from "@ojs/core";
import { createApp } from "../src/app.ts";
import { cookieName } from "../src/guard.ts";

// Made-up people and companies only. A stand-in AI that reads an interview, and makes one thing up.
const PORT = 4792;
const TOKEN = "f".repeat(48);
const HOST = `127.0.0.1:${PORT}`;
const day = addDays(today(), 10);
const FAKE = `
const p = await Bun.stdin.text();
await Bun.write(import.meta.dir + "/prompt.txt", p);
const blank = { stage: "", name: "", type: "", day: "", time: "", format: "", with: "" };
console.log(JSON.stringify({ about: "news", items: [
  { ...blank, what: "invited", quote: "an interview on ${day} at 10:00", name: "Interview", type: "interview", day: "${day}", time: "10:00" },
  { ...blank, what: "rejected", quote: "we won't be taking you further" },
] }));
`;
const who = { person: "sam", search: "ops" };
const q = "person=sam&search=ops";
let root: string;
let app: ReturnType<typeof createApp>;
let id: number;

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), "ojs-reading-"));
  const search = join(root, "data", "sam", "searches", "ops");
  mkdirSync(search, { recursive: true });
  writeFileSync(join(root, "data", "sam", "person.json"), JSON.stringify({ name: "Sam" }));
  writeFileSync(join(search, "search.yaml"), "name: ops\ntargetRoles: [Shift lead]\n");
  writeFileSync(join(root, "fake-ai.ts"), FAKE);
  writeFileSync(join(root, "data", "config.json"), JSON.stringify({ version: 1, defaultProvider: "fake", providers: { fake: { type: "agent-cli", preset: "custom", command: process.execPath, args: [join(root, "fake-ai.ts")] } } }));
  app = createApp({ env: { OJS_ROOT: root, PATH: process.env.PATH }, port: PORT, token: TOKEN, pollMs: 10 });
  id = (await json(call("/api/applications/add", { ...who, company: "Northgate", title: "Shift Supervisor", sent: addDays(today(), -3) }))).roleId;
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
const view = () => json(call(`/api/applications/${id}/track?${q}`));
const save = async (event: Record<string, unknown>) => json(call(`/api/applications/${id}/track`, { ...who, seen: (await view()).seen, event }));
const calendar = (what: string) => call(`/api/applications/${id}/calendar?${q}&what=${what}`);

test("a pasted message is read, recorded nowhere and not kept, with known names hidden", async () => {
  await save({ kind: "reply", from: "Ilsabet Crane" });
  const before = await view();
  expect((await call(`/api/applications/${id}/message`, { ...who, text: " " })).status).toBe(400);
  expect((await call(`/api/applications/${id}/message`, { ...who, text: "x".repeat(20_001) })).status).toBe(400);
  expect((await call(`/api/applications/${id}/message`, { ...who, text: "Hello", got: addDays(today(), 1) })).status).toBe(400);
  expect((await call("/api/applications/999/message", { ...who, text: "Hello" })).status).toBe(404);
  const { task } = await json(call(`/api/applications/${id}/message`, { ...who, text: `Hi Sam, we'd like you to come to an interview on ${day} at 10:00. Ilsabet Crane, kept-phrase`, got: today() }));
  let t: Record<string, any> = { status: "running" };
  for (let i = 0; i < 500 && t.status === "running"; i++) {
    await Bun.sleep(10);
    t = (await json(call(`/api/tasks/${task}`))).task;
  }
  expect([t.status, t.error]).toEqual(["done", undefined]);
  expect(t.result).toEqual({ about: "news", items: [{ what: "invited", quote: `an interview on ${day} at 10:00`, name: "Interview", type: "interview", day, time: "10:00", left: [] }] });
  const prompt = readFileSync(join(root, "prompt.txt"), "utf8");
  expect(prompt).toContain("{{name_1}}");
  expect(prompt).not.toMatch(/Ilsabet|Crane/);
  expect(await view()).toEqual(before);
  for (const f of ["jobs.db", "jobs.db-wal"]) if (existsSync(join(root, "data", f))) expect(readFileSync(join(root, "data", f), "latin1")).not.toContain("kept-phrase");
});

test("a booked stage and an offer's deadline come as calendar files, and nothing else does", async () => {
  const v = await save({ kind: "stage-add", name: "Panel", on: `${day}T10:00`, with: "Tom", format: "video" });
  const s = v.stages[0].id as string;
  const r = await calendar(s);
  expect([r.status, r.headers.get("content-type"), r.headers.get("content-disposition")]).toEqual([200, "text/calendar; charset=utf-8", 'attachment; filename="interview.ics"']);
  const text = await r.text();
  expect(text).toContain(`DTSTART:${day.replace(/-/g, "")}T100000\r\n`);
  expect(text).not.toContain("TRANSP");
  expect(text).toContain("SUMMARY:Panel: Shift Supervisor at Northgate\r\n");
  expect(text).toContain("DESCRIPTION:video\\nWith Tom\r\n");
  expect([(await calendar("offer")).status, (await calendar("s9")).status]).toEqual([404, 404]);
  await save({ kind: "offer", deadline: day });
  const offer = await (await calendar("offer")).text();
  expect(offer).toContain(`DTSTART;VALUE=DATE:${day.replace(/-/g, "")}\r\n`);
  expect(offer).toContain("TRANSP:TRANSPARENT\r\n");
  await save({ kind: "end", outcome: "declined" });
  expect((await calendar("offer")).status).toBe(404);
  expect((await call(`/api/applications/${id}/message`, { ...who, text: "Hello" })).status).toBe(422);
});
