import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { companySighting, createEntry, givenForm, type Job, openStore, saveForm, saveLooked, saveJobs, setRoleState, type Task } from "@ojs/core";
import { createApp } from "../src/app.ts";
import { cookieName } from "../src/guard.ts";

const PORT = 4797;
const TOKEN = "f".repeat(48);
const HOST = `127.0.0.1:${PORT}`;
let root: string;
let app: ReturnType<typeof createApp>;
let id: number;
let other: number;

// A stand-in AI: it writes from the entry ids it's shown, and checks claims against their own words.
const FAKE = `
const p = await Bun.stdin.text();
const ids = [...p.matchAll(/([a-z0-9-]+#[a-z0-9]+)/g)].map((m) => m[1]);
const line = (words) => p.split("\\n").find((l) => l.includes("#") && l.includes(words)) ?? "";
const idOf = (words) => (line(words).match(/([a-z0-9-]+#[a-z0-9]+)/) ?? [])[1];
const shift = idOf("night shift of 12"), errors = idOf("picking errors");
const role = shift?.split("#")[0];
let out;
if (p.includes("You check the lines")) out = { claims: [...p.matchAll(/<line number="(\\d+)">\\n(.*)/g)].map((m) => ({ line: Number(m[1]), claim: m[2], ...(m[2].includes("Ran everything") ? { verdict: "overstated", quote: "Supervised a night shift of 12 people", why: "supervised, not ran" } : { verdict: "supported", quote: m[2].includes("night shift of 12") ? "Supervised a night shift of 12 people" : "picking errors by 20%", why: null }) })) };
else if (p.includes("You write a CV")) out = { lines: [{ section: "Experience", role, text: "Supervised a night shift of 12 people.", from: [shift] }, { section: "Experience", role, text: "Helped cut picking errors by 20%.", from: [errors] }] };
else if (p.includes("You write a cover letter")) out = { lines: [{ section: "Opening", text: "I supervised a night shift of 12 people.", from: [shift] }, { section: "Closing", text: "I helped cut picking errors by 20%.", from: [errors] }, ...(p.includes("<why_this_company>") ? [{ section: "Body", text: "I live nearby and love lorries.", from: ["why_this_company"] }] : [])] };
else if (p.includes("You draft answers")) out = { answers: [{ question: "q2", text: "I supervised a night shift of 12 people.", from: [shift], needs: null }, { question: "q3", text: null, from: [], needs: "why you want this" }] };
else if (p.includes("You rewrite one line of a short note")) out = { text: "Could you tell me what happens next?", from: [] };
else if (p.includes("You write a short note")) out = { lines: [{ text: "Hi Priya,", from: [] }, { text: "Is there a date for the next step?", from: [] }, ...(p.includes("nights") ? [{ text: "I supervised a night shift of 12 people.", from: [shift] }] : []), { text: "Best wishes,\\nSam", from: [] }], unanswered: p.includes("Have you run nights") ? ["your notice period"] : [] };
else if (p.includes("You rewrite one line")) out = { text: "Helped cut errors by 20%.", from: [errors] };
else out = {};
console.log(JSON.stringify(out));
`;

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), "ojs-applications-"));
  const search = join(root, "data", "sam", "searches", "ops");
  mkdirSync(search, { recursive: true });
  writeFileSync(join(root, "data", "sam", "person.json"), JSON.stringify({ name: "Sam" }));
  writeFileSync(join(search, "search.yaml"), "name: ops\ntargetRoles: [Shift lead]\nwhy: [I like nights]\ntitles:\n  core: [Shift Supervisor]\n  related: []\n  open: []\n  exclude: []\n");
  writeFileSync(join(root, "fake-ai.ts"), FAKE);
  writeFileSync(join(root, "data", "config.json"), JSON.stringify({ version: 1, defaultProvider: "fake", providers: { fake: { type: "agent-cli", preset: "custom", command: process.execPath, args: [join(root, "fake-ai.ts")] } } }));
  app = createApp({ env: { OJS_ROOT: root, PATH: process.env.PATH }, port: PORT, token: TOKEN, pollMs: 10 });
  const profile = join(root, "data", "sam", "profile");
  await createEntry("role", { employer: "Acme Logistics", positions: [{ title: "Shift Supervisor", start: "2021-03" }] }, profile);
  const file = join(profile, "roles", readdirSync(join(profile, "roles"))[0]!);
  writeFileSync(file, `${readFileSync(file, "utf8").split("\n---\n")[0]}\n---\n\n## Achievements\n- Supervised a night shift of 12 people. [you]\n- Helped cut picking errors by 20%. [you]\n`);
  const at = new Date().toISOString();
  const job = (n: number, company: string): Job => ({ id: `lever:${company.toLowerCase()}:${n}`, source: "lever", board: company.toLowerCase(), company, title: "Shift Supervisor", locations: ["Leeds"], url: `https://example.com/jobs/${n}`, pay: [], description: "Northgate is hiring a Shift Supervisor.\nPlease don't use AI to write your application." });
  const store = openStore(join(root, "data", "jobs.db"));
  const saved = saveJobs(store, [job(1, "Northgate"), job(2, "Eastbay")], { seenAt: at, sighting: (j) => companySighting(j, at), search: { person: "sam", search: "ops" } });
  [id, other] = [...saved.byJob.values()].map((j) => j.roleId) as [number, number];
  setRoleState(store, { person: "sam", search: "ops", roleId: id, state: "saved", by: "person" });
  store.close();
});
afterAll(() => {
  app.close();
  rmSync(root, { recursive: true, force: true });
});

function call(path: string, body?: unknown): Promise<Response> {
  const headers: Record<string, string> = { host: HOST, cookie: `${cookieName(PORT)}=${TOKEN}`, "sec-fetch-site": "same-origin" };
  if (body !== undefined && !(body instanceof FormData)) headers["content-type"] = "application/json";
  return app.fetch(new Request(`http://${HOST}${path}`, { method: body !== undefined ? "POST" : "GET", headers, ...(body !== undefined ? { body: body instanceof FormData ? body : JSON.stringify(body) } : {}) }));
}
const json = async <T = Record<string, any>>(res: Response | Promise<Response>) => (await (await res).json()) as T;
const who = { person: "sam", search: "ops" };
const q = "person=sam&search=ops";
const view = () => json(call(`/api/applications/${id}?${q}`));
const act = (action: string, body: Record<string, unknown>) => call(`/api/applications/${id}/${action}`, { ...who, ...body });
async function done(res: Promise<Response>): Promise<Task> {
  const r = await res;
  const body = await json(r);
  expect(r.status, JSON.stringify(body)).toBe(202);
  for (let i = 0; i < 500; i++) {
    const t = (await json<{ task: Task }>(call(`/api/tasks/${body.task}`))).task;
    if (t.status !== "running") {
      expect(t.status, t.error).toBe("done");
      return t;
    }
    await Bun.sleep(20);
  }
  throw new Error("the task never finished");
}

describe("one application, from saved job to sent", () => {
  test("a saved job is there to start; opening it shows the ad's rule on AI and writes nothing", async () => {
    const l = await json(call(`/api/applications?${q}`));
    expect(l.applications).toEqual([]);
    expect(l.toStart.map((j: { roleId: number }) => j.roleId)).toEqual([id]);
    const v = await view();
    expect(v.aiPolicy).toEqual(["Please don't use AI to write your application."]);
    expect([v.form, v.drafts, v.sent]).toEqual([null, {}, []]);
    expect((await call(`/api/applications/99999?${q}`)).status).toBe(404);
    expect((await call("/api/applications?person=sam")).status).toBe(400);
  });

  test("the CV is written as a version, each line beside the profile lines behind it, and can't be downloaded yet", async () => {
    await done(act("write", { kind: "cv" }));
    const { cv } = (await view()).drafts;
    expect(cv).toMatchObject({ version: 1, ready: false, check: { lines: 2, calls: 1, canRun: true } });
    expect(cv.lines[0]).toMatchObject({ state: "unchecked", sources: [{ text: "Supervised a night shift of 12 people." }] });
    expect((await call(`/api/applications/${id}/file?${q}&kind=cv&version=1&format=txt`)).status).toBe(422);
  });

  test("an edit makes a new version; a line that says more than the profile is caught and can't be used", async () => {
    expect((await act("line", { kind: "cv", base: 9, line: 0, text: "x" })).status).toBe(409);
    const cv = await json(act("line", { kind: "cv", base: 1, line: 0, text: "Ran everything on a night shift of 12 people." }));
    expect(cv.version).toBe(2);
    if (cv.check.canRun) await done(act("check", { kind: "cv", base: 2 }));
    const v2 = (await view()).drafts.cv;
    expect([v2.ready, v2.lines[0].state]).toEqual([false, "problem"]);
    const back = await json(act("line", { kind: "cv", base: 2, line: 0, text: "Supervised a night shift of 12 people." }));
    expect(back.check.canRun).toBe(true);
    await done(act("check", { kind: "cv", base: 3 }));
    const v3 = (await view()).drafts.cv;
    expect([v3.ready, v3.check.lines]).toEqual([true, 0]);
    expect((await act("check", { kind: "cv", base: 3 })).status).toBe(422);
  });

  test("a rewritten line is checked on its own, then the CV downloads under a name to send", async () => {
    await done(act("rewrite", { kind: "cv", base: 3, line: 1, ask: "shorter" }));
    const v = (await view()).drafts.cv;
    expect([v.version, v.lines[1].text, v.check.lines]).toEqual([4, "Helped cut errors by 20%.", 1]);
    const t = await done(act("check", { kind: "cv", base: 4 }));
    expect(t.result).toEqual({ lines: 1, problems: 0 });
    const res = await call(`/api/applications/${id}/file?${q}&kind=cv&version=4&format=docx`);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-disposition")).toContain('CV-Northgate.docx"');
    expect(new TextDecoder().decode((await res.arrayBuffer()).slice(0, 2))).toBe("PK");
    const text = await (await call(`/api/applications/${id}/file?${q}&kind=cv&version=4&format=txt`)).text();
    expect(text).toContain("Helped cut errors by 20%.");
    expect((await call(`/api/applications/${id}/file?${q}&kind=cv&version=4&format=exe`)).status).toBe(400);
  });

  test("the form's questions: the AI answers what the profile can, and leaves the rest to them", async () => {
    const dir = join(root, "data", "sam", "applications", "ops");
    // A look that failed is still there on the next visit, until there's a form.
    await saveLooked(join(dir, readdirSync(dir)[0]!), [{ step: "page", found: false, why: "the ad still opens, but its Apply link didn't work" }]);
    expect((await view()).looked).toMatchObject({ gone: false, why: ["the ad still opens, but its Apply link didn't work"] });
    await saveForm(join(dir, readdirSync(dir)[0]!), givenForm([{ label: "Resume/CV", type: "file", required: true }, { label: "Tell us about a team you have led", type: "long", required: true, limit: 300 }, { label: "Why do you want to work here?", type: "long", required: true }], "pasted").form);
    expect((await view()).looked).toBeNull();
    const v = await view();
    expect(v.form.letter).toBe("none");
    expect(v.form.items.filter((i: { draft?: string }) => i.draft === "answers")).toHaveLength(2);
    const t = await done(act("write", { kind: "answers" }));
    expect(t.result).toMatchObject({ needs: [{ question: "Why do you want to work here?" }] });
    const own = await json(act("own", { kind: "answers", base: 1, question: "q3", text: "I grew up down the road." }));
    expect(own.lines.map((l: { state: string }) => l.state)).toEqual(["unchecked", "own"]);
    expect((await act("write", { kind: "answers", base: 2 })).status).toBe(422);
    expect((await act("own", { kind: "answers", base: 2, question: "q9", text: "x" })).status).toBe(400);
  });

  test("a letter keeps their own sentence word for word", async () => {
    await done(act("write", { kind: "letter", letter: { own: "My sister drives for you." } }));
    const l = (await view()).drafts.letter;
    expect(l.lines[1]).toMatchObject({ text: "My sister drives for you.", own: true, state: "own" });
    const dropped = await json(act("line", { kind: "letter", base: 1, line: 1, drop: true }));
    expect(dropped.problems).toEqual([]);
    const again = await json(act("own", { kind: "letter", base: 2, text: "I grew up nearby." }));
    expect(again.lines[1]).toMatchObject({ text: "I grew up nearby.", own: true });
  });

  test("their reason is shown beside what they said, and is simply theirs once they change it", async () => {
    expect((await view()).reasons).toEqual(["I like nights"]);
    const was = (await view()).drafts.letter.version;
    await done(act("write", { kind: "letter", base: was, letter: { why: "i live nearby" } }));
    const v = (await view()).drafts.letter;
    const i = v.lines.findIndex((l: { said?: string }) => l.said);
    expect(v.lines[i]).toMatchObject({ text: "I live nearby and love lorries.", said: "i live nearby", state: "own", notes: [`you didn't say "love", "lorries": check they're still what you mean`] });
    const edited = await json(act("line", { kind: "letter", base: v.version, line: i, text: "I live nearby." }));
    expect(edited.lines[i]).toMatchObject({ text: "I live nearby.", own: true, notes: [] });
    expect(edited.lines[i].said).toBeUndefined();
  });

  test("choices are held to what they can be, and only a PDF is read as a printout", async () => {
    expect((await act("choices", { pages: 7 })).status).toBe(400);
    expect((await json(act("choices", { pages: 1, show: ["nationality"] }))).choices).toMatchObject({ pages: 1, show: { nationality: true, dateOfBirth: false } });
    const f = new FormData();
    f.set("file", new File(["not a pdf"], "form.pdf"));
    expect((await call(`/api/applications/${id}/form/upload?${q}`, f)).status).toBe(422);
  });

  test("sent records only what was ready, and the job is then one they've applied to", async () => {
    expect((await act("sent", { how: " " })).status).toBe(400);
    const r = await json(act("sent", { how: "their site" }));
    expect(r.sent).toMatchObject({ how: "their site", versions: { cv: 4 } });
    const l = await json(call(`/api/applications?${q}`));
    expect(l.applications[0]).toMatchObject({ roleId: id, sent: { how: "their site" } });
    expect((await call(`/api/applications/${other}/sent`, { ...who, how: "x" })).status).toBe(422);
    // One sent with a CV of their own: the day they say, noted once.
    const own = (o: Record<string, unknown>) => call(`/api/applications/${other}/sent`, { ...who, how: "email", own: true, ...o });
    expect((await own({ on: "2999-01-01" })).status).toBe(400);
    expect((await json(own({ on: "2026-12-01" }))).sent).toMatchObject({ at: "2026-12-01", versions: {} });
    expect((await own({})).status).toBe(422);
    expect((await json(call(`/api/applications/${other}?${q}`))).state).toBe("sent");
  });
});

describe("notes after applying", () => {
  const track = (event: Record<string, unknown>, seen: number) => act("track", { seen, event });
  const seen = async () => (await json(call(`/api/applications/${id}/track?${q}`))).seen as number;
  const notes = async () => (await view()).notes;

  test("a check-in about the process is ready at once, copied as text, and gone once they've sent it", async () => {
    expect((await act("note", { kind: "cv" })).status).toBe(400);
    expect((await act("note", { kind: "checkin", stage: "s9" })).status).toBe(400);
    await done(act("note", { kind: "checkin", to: "Priya" }));
    const [n] = await notes();
    expect(n).toMatchObject({ kind: "checkin", to: "Priya", version: 1, ready: true, check: { canRun: false } });
    expect(n.lines.map((l: { state: string }) => l.state)).toEqual(["process", "process", "process"]);
    const file = (f: string) => call(`/api/applications/${id}/file?${q}&kind=checkin&version=1&format=${f}`);
    expect(await (await file("txt")).text()).toBe("Hi Priya,\n\nIs there a date for the next step?\n\nBest wishes,\nSam\n");
    expect((await file("pdf")).status).toBe(400);

    // A name of their own that isn't recorded is pointed out, not refused, and said without a command.
    const edited = await json(act("line", { kind: "checkin", base: 1, line: 1, text: "I hear from Marcus that you'd know the date of the next step." }));
    expect([edited.ready, edited.lines[1].notes]).toEqual([true, ['"Marcus": not recorded for this application, so make sure it\'s right']]);
    await done(act("rewrite", { kind: "checkin", base: 2, line: 1, ask: "a question" }));
    expect((await notes())[0]).toMatchObject({ version: 3, to: "Priya" });

    expect((await track({ kind: "note-sent", note: "checkin", to: "Priya", version: 3 }, await seen())).status).toBe(200);
    expect(await notes()).toEqual([]);
    await act("track/undo", { seen: await seen() });
    expect(await notes()).toHaveLength(1);
  });

  test("a line about their experience is checked against the profile before the note is ready", async () => {
    expect((await act("note", { kind: "reply", message: "Have you run nights?" })).status).toBe(400);
    expect((await done(act("note", { kind: "reply", message: "Have you run nights?", told: "yes, at Acme" }))).result).toEqual({ version: 1, unanswered: ["your notice period"] });
    const reply = async () => (await notes()).find((n: { kind: string }) => n.kind === "reply");
    expect(await reply()).toMatchObject({ ready: false, check: { lines: 1, canRun: true } });
    expect((await call(`/api/applications/${id}/file?${q}&kind=reply&version=1&format=txt`)).status).toBe(422);
    await done(act("check", { kind: "reply", base: 1 }));
    expect((await reply()).ready).toBe(true);
    const pay = await json(act("line", { kind: "reply", base: 1, line: 1, text: "My current salary is £30,000." }));
    expect([pay.ready, pay.lines[1].state, pay.lines[1].problems[0].says]).toEqual([false, "problem", expect.not.stringMatching(/ojs|currentPay/)]);
  });

  test("not before it's sent, nor a check-in once it's ended", async () => {
    await track({ kind: "end", outcome: "withdrew" }, await seen());
    expect((await act("note", { kind: "checkin" })).status).toBe(422);
    await done(act("note", { kind: "reply", told: "thanks for letting me know" }));
  });
});
