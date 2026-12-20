import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { addDays, applicationDir, companySighting, createEntry, type Job, markSent, openStore, recordEvent, saveJobs, type Task, today } from "@ojs/core";
import { createApp } from "../src/app.ts";
import { cookieName } from "../src/guard.ts";

const PORT = 4797;
const TOKEN = "e".repeat(48);
const HOST = `127.0.0.1:${PORT}`;
let root: string;
let appDir: string;
let app: ReturnType<typeof createApp>;
let id: number;

// Made-up people and companies only. A stand-in AI: follows up once on "short", fails on "break".
const FAKE = `
const p = await Bun.stdin.text();
const MARKS = ["answered", "structure", "specifics", "ownership", "result", "relevance"];
let out;
if (p.includes("You plan a practice")) out = { questions: ["First?", "Second?", "Third?", "Fourth?", "Fifth?"].map((q) => ({ q, kind: "behavioural", requirement: null })) };
else if (p.includes("You are the interviewer")) { if (p.includes("break it") && !(await Bun.file(import.meta.dir + "/mended").exists())) process.exit(1); out = { followUp: p.includes("short") && !p.includes("What happened") ? "What happened?" : null }; }
else out = { answers: [...p.matchAll(/Question (\\d+) \\(/g)].map((m) => ({ question: Number(m[1]), marks: MARKS.map((mark) => ({ mark, level: mark === "result" ? "missing" : "present", quote: mark === "result" ? null : "I ran the night shift" })), keep: null, fixes: [], outline: null })), next: ["Say what changed"] };
console.log(JSON.stringify(out));
`;

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), "ojs-web-practice-"));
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
const act = (what: string, body: object = {}, stage = "s2") => call(`/api/interviews/${id}/${stage}/practice/${what}`, { person: "sam", search: "ops", ...body });
const view = () => json(call(`/api/interviews/${id}/s2/practice?person=sam&search=ops`));
async function ended(res: Promise<Response>): Promise<Task> {
  const { task: t, error } = await json(res);
  expect(error).toBeUndefined();
  for (let i = 0; i < 400; i++) {
    const { task } = (await json(call(`/api/tasks/${t}`))) as { task: Task };
    if (task.status !== "running") return task;
    await Bun.sleep(10);
  }
  throw new Error("the task never ended");
}
const done = async (res: Promise<Response>) => {
  const t = await ended(res);
  expect([t.status, t.error]).toEqual(["done", undefined]);
  return t;
};
const ANSWER = "I ran the night shift, in short";

describe("a practice interview in the web app", () => {
  test("starts only for a stage still to come, one at a time, and never shows the questions ahead", async () => {
    expect((await act("start", {}, "s1")).status).toBe(422);
    expect((await act("start", { count: 9 })).status).toBe(400);
    const start = act("start", { count: 4 });
    await start;
    expect((await act("start")).status).toBe(409);
    await done(start);
    expect((await act("start")).status).toBe(409);
    const text = await (await call(`/api/interviews/${id}/s2/practice?person=sam&search=ops`)).text();
    expect(text).toContain("First?");
    expect(text).not.toMatch(/Second\?|Third\?|Fourth\?/);
    expect(JSON.parse(text).live).toMatchObject({ next: "answer", question: 1, total: 4, answered: 0 });
  });

  test("an answer gets its follow-up, an old page is refused, and a failure keeps the answer", async () => {
    let { live } = await view();
    expect((await act("answer", { rev: live.rev, text: " " })).status).toBe(400);
    expect((await act("finish", { rev: live.rev })).status).toBe(422);
    const old = live.rev;
    await done(act("answer", { rev: live.rev, text: ANSWER }));
    expect((await act("answer", { rev: old, text: ANSWER })).status).toBe(409);
    ({ live } = await view());
    expect(live.turns).toEqual([{ q: "First?", answer: ANSWER }, { q: "What happened?" }]);
    expect((await ended(act("answer", { rev: live.rev, text: "break it" }))).status).toBe("failed");
    ({ live } = await view());
    expect([live.next, live.turns.at(-1)]).toEqual(["follow-up", { q: "What happened?", answer: "break it" }]);
    writeFileSync(join(root, "mended"), "");
    await done(act("carry-on", { rev: live.rev }));
    ({ live } = await view());
    expect([live.question, live.next]).toEqual([2, "answer"]);
    expect((await act("skip", { rev: live.rev })).status).toBe(200);
  });

  test("finishing early gives feedback on what was answered, then one more go, and deleting is for good", async () => {
    const { live } = await view();
    await done(act("finish", { rev: live.rev }));
    let v = await view();
    expect([v.live, v.sessions.length, v.sessions[0].questions.length, v.sessions[0].weakest, v.sessions[0].next]).toEqual([null, 1, 1, 1, ["Say what changed"]]);
    expect(v.sessions[0].questions[0].marks).toContainEqual({ mark: "what they did themselves (I, not only we)", level: "present", quote: "I ran the night shift" });
    expect(existsSync(join(appDir, "practice-live-s2.json"))).toBe(false);
    const session = v.sessions[0].id;
    await done(act("redo", { session, text: "I ran the night shift again" }));
    v = await view();
    expect([v.sessions[0].redo.of, v.sessions[0].weakest]).toEqual([1, undefined]);
    expect((await act("redo", { session, text: "more" })).status).toBe(422);
    expect((await act("forget", { session: "../../track" })).status).toBe(404);
    expect((await act("forget", { session })).status).toBe(200);
    expect((await view()).sessions).toEqual([]);
  });

  test("stopping deletes the answers and keeps no session", async () => {
    await done(act("start"));
    const { live } = await view();
    expect((await act("drop", { rev: live.rev })).status).toBe(200);
    const v = await view();
    expect([v.live, v.sessions]).toEqual([null, []]);
  });
});
