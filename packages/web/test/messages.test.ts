import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { addContacts, addDays, companySighting, createEntry, type Job, openStore, saveJobs, setRoleState, type Task, today } from "@ojs/core";
import { createApp } from "../src/app.ts";
import { cookieName } from "../src/guard.ts";

const PORT = 4795;
const TOKEN = "c".repeat(48);
const HOST = `127.0.0.1:${PORT}`;
let root: string;
let app: ReturnType<typeof createApp>;
let id: number;

// Made-up people and companies only. A stand-in AI, which keeps what it was shown.
const FAKE = `
const p = await Bun.stdin.text();
await Bun.write(process.env.SEEN ?? import.meta.dir + "/seen.txt", p);
const shift = (p.split("\\n").find((l) => l.includes("#") && l.includes("night shift of 12"))?.match(/([a-z0-9-]+#[a-z0-9]+)/) ?? [])[1];
let out;
if (p.includes("You check the lines")) out = { claims: [...p.matchAll(/<line number="(\\d+)">\\n(.*)/g)].map((m) => ({ line: Number(m[1]), claim: m[2], verdict: "supported", quote: "Supervised a night shift of 12 people", why: null })) };
else if (p.includes("You rewrite one line")) out = { text: "Could {{name}} spare ten minutes?", from: [] };
else out = { lines: [{ text: "Hi {{name}},", from: [] }, ...(shift ? [{ text: "I supervised a night shift of 12 people.", from: [shift] }] : []), { text: "Would you be happy to talk?", from: [] }] };
console.log(JSON.stringify(out));
`;

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), "ojs-web-messages-"));
  const person = join(root, "data", "sam");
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
  await addContacts(person, [{ name: "Jo Marsh", company: "Northgate", closeness: "know" }]);
  const at = new Date().toISOString();
  const job: Job = { id: "lever:northgate:1", source: "lever", board: "northgate", company: "Northgate", title: "Shift Supervisor", locations: ["Leeds"], url: "https://example.com/jobs/1", pay: [], description: "Northgate is hiring a Shift Supervisor." };
  const store = openStore(join(root, "data", "jobs.db"));
  id = saveJobs(store, [job], { seenAt: at, sighting: (j) => companySighting(j, at), search: { person: "sam", search: "ops" } }).byJob.get(job.id)!.roleId;
  setRoleState(store, { person: "sam", search: "ops", roleId: id, state: "saved", by: "person" });
  store.close();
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
const act = (path: string, body: Record<string, unknown>) => call(`/api/messages/${id}/${path}`, { person: "sam", search: "ops", ...body });
const view = () => json(call(`/api/messages/${id}?${q}`));
const only = async () => (await view()).messages[0];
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
const ask = { purpose: "ask", via: "message", to: "Jo Marsh", how: "Jo trained me", contact: "jo-marsh" };

describe("messages to people who could help", () => {
  test("what's missing is asked for before any AI is called", async () => {
    for (const [body, status] of [[{ ...ask, how: "" }, 400], [{ ...ask, purpose: "job" }, 400], [{ ...ask, via: "post" }, 400], [{ ...ask, to: " " }, 400], [{ ...ask, purpose: "intro" }, 400], [{ ...ask, contact: "nobody" }, 404]] as const) expect((await act("write", body)).status).toBe(status);
    expect(existsSync(join(root, "seen.txt"))).toBe(false);
    expect((await call(`/api/messages/9999?${q}`)).status).toBe(404);
  });

  test("drafted without their name going to the AI, checked, copied, then noted as sent once", async () => {
    expect((await done(act("write", ask))).result).toEqual({ id: 1, version: 1 });
    expect(readFileSync(join(root, "seen.txt"), "utf8")).not.toMatch(/\bJo\b|Marsh/);
    let m = await only();
    expect(m).toMatchObject({ id: 1, to: "Jo Marsh", called: "Jo", contact: "jo-marsh", ready: false, check: { lines: 1, canRun: true } });
    expect(m.lines.map((l: { text: string; state: string }) => [l.text, l.state])).toEqual([["Hi Jo,", "process"], ["I supervised a night shift of 12 people.", "unchecked"], ["Would you be happy to talk?", "process"]]);
    expect((await act("1/sent", { base: 1 })).status).toBe(422);
    expect((await call(`/api/messages/${id}/1/file?${q}&version=1`)).status).toBe(422);
    await done(act("1/check", { base: 1 }));
    await done(act("1/rewrite", { base: 1, line: 2, ask: "shorter" }));
    m = await only();
    expect([m.version, m.ready, m.lines[2].text]).toEqual([2, true, "Could Jo spare ten minutes?"]);
    expect((await act("1/line", { base: 1, line: 2, text: "old page" })).status).toBe(409);
    expect((await json(act("1/line", { base: 2, line: 2, text: "Ask Marcus." }))).lines[2].notes).toEqual(['"Marcus": not something you gave for it, so make sure it\'s right']);
    expect((await act("1/line", { base: 3, line: 2, text: "Free for a chat?" })).status).toBe(200);
    expect(await (await call(`/api/messages/${id}/1/file?${q}&version=4`)).text()).toBe("Hi Jo,\n\nI supervised a night shift of 12 people.\n\nFree for a chat?\n");
    expect((await act("1/end", { what: "answered" })).status).toBe(422);
    expect((await act("1/sent", { base: 4 })).status).toBe(200);
    for (const [path, body] of [["1/sent", { base: 4 }], ["1/line", { base: 4, line: 0, text: "x" }], ["write", { ...ask, id: 1, base: 4 }]] as const) expect((await act(path, body)).status).toBe(422);
    expect(await only()).toMatchObject({ sent: today(), text: expect.stringContaining("Free for a chat?") });
    // Writing to someone doesn't start an application.
    expect((await json(call(`/api/applications?${q}`))).applications).toEqual([]);
  });

  test("brought up a week after it's sent, until they say what came of it", async () => {
    const due = async () => (await json(call(`/api/messages?${q}`))).due;
    expect(await due()).toEqual([]);
    const jobs = join(root, "data", "sam", "messages", "ops");
    const state = join(jobs, readdirSync(jobs)[0]!, "1", "state.json");
    writeFileSync(state, JSON.stringify({ sent: { on: addDays(today(), -8), version: 4 } }));
    expect(await due()).toMatchObject([{ id: 1, roleId: id, to: "Jo Marsh", company: "Northgate" }]);
    expect((await only()).due).toBe(true);
    expect((await act("1/end", { what: "ignored" })).status).toBe(400);
    expect((await act("1/end", { what: "followed-up" })).status).toBe(200);
    expect([await due(), (await only()).end]).toEqual([[], "followed-up"]);
  });

  test("a stranger isn't added to the contacts, and a connection request over the limit can't be used", async () => {
    await done(act("write", { purpose: "recruiter", via: "invite", to: "Kim Lowe", position: "Recruiter" }));
    const kim = async () => (await view()).messages.find((x: { to: string }) => x.to === "Kim Lowe");
    expect(await kim()).toMatchObject({ id: 2, via: "invite", length: 76 });
    const long = await json(act("2/line", { base: 1, line: 2, text: "a ".repeat(100) }));
    expect(long.problems).toEqual([expect.stringContaining("holds 200")]);
    expect((await act("2/check", { base: 2 })).status).toBe(422);
    expect((await json(call(`/api/contacts?${q}`))).contacts.map((c: { name: string }) => c.name)).toEqual(["Jo Marsh"]);
    expect((await act("2/remove", { base: 1 })).status).toBe(409);
    expect((await act("2/remove", { base: 2 })).status).toBe(200);
    expect(await kim()).toBeUndefined();
  });
});
