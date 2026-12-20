import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createEntry, type Task } from "@ojs/core";
import { createApp } from "../src/app.ts";
import { cookieName } from "../src/guard.ts";

// Synthetic examples. Not real people or companies.
const PORT = 4791;
const TOKEN = "e".repeat(48);
const HOST = `127.0.0.1:${PORT}`;
let root: string;
let file: string;
let app: ReturnType<typeof createApp>;

const FAKE = `
const p = await Bun.stdin.text();
if (p.includes("Broken work")) { console.log("{}"); process.exit(0); }
const line = (words) => p.split("\\n").find((l) => l.includes("#") && l.includes(words)) ?? "";
const idOf = (words) => (line(words).match(/([a-z0-9-]+#[a-z0-9]+)/) ?? [])[1];
const shift = idOf("night shift of"), errors = idOf("picking errors");
const people = line("night shift of").match(/shift of (\\d+)/)?.[1];
const role = errors?.split("#")[0];
let out = {};
if (p.includes("You check the lines")) out = { claims: [...p.matchAll(/<line number="(\\d+)">\\n(.*)/g)].map((m) => ({ line: Number(m[1]), claim: m[2], verdict: "supported", quote: m[2].includes("night") ? "Supervised a night shift" : "picking errors by 20%", why: null })) };
else if (p.includes("You write a CV")) out = { lines: [{ section: "Experience", role, text: "Supervised a night shift of " + people + " people.", from: [shift] }, { section: "Experience", role, text: "Helped cut picking errors by 20%.", from: [errors] }] };
else if (p.includes("You rewrite one line")) out = { text: "Supervised " + people + " people at night.", from: [shift] };
console.log(JSON.stringify(out));
`;

const bullets = (...texts: string[]) => writeFileSync(file, `${readFileSync(file, "utf8").split("\n---\n")[0]}\n---\n\n## Achievements\n${texts.map((t) => `- ${t} [you]\n`).join("")}`);

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), "ojs-web-cvs-"));
  for (const [person, name] of [["sam", "Sam"], ["alex", "Alex"]] as const) {
    mkdirSync(join(root, "data", person), { recursive: true });
    writeFileSync(join(root, "data", person, "person.json"), JSON.stringify({ name }));
  }
  const search = join(root, "data", "sam", "searches", "ops");
  mkdirSync(search, { recursive: true });
  writeFileSync(join(search, "search.yaml"), "name: Operations\ntargetRoles: [Operations manager]\n");
  writeFileSync(join(root, "fake-ai.ts"), FAKE);
  writeFileSync(join(root, "data", "config.json"), JSON.stringify({ version: 1, defaultProvider: "fake", providers: { fake: { type: "agent-cli", preset: "custom", command: process.execPath, args: [join(root, "fake-ai.ts")] } } }));
  const profile = join(root, "data", "sam", "profile");
  await createEntry("role", { employer: "Acme Logistics", positions: [{ title: "Shift Supervisor", start: "2021-03" }] }, profile);
  file = join(profile, "roles", readdirSync(join(profile, "roles"))[0]!);
  bullets("Supervised a night shift of 12 people.", "Helped cut picking errors by 20%.");
  app = createApp({ env: { OJS_ROOT: root, PATH: process.env.PATH }, port: PORT, token: TOKEN, pollMs: 10 });
});
afterAll(() => {
  app.close();
  rmSync(root, { recursive: true, force: true });
});

function call(path: string, body?: unknown): Promise<Response> {
  const headers: Record<string, string> = { host: HOST, cookie: `${cookieName(PORT)}=${TOKEN}`, "sec-fetch-site": "same-origin", ...(body !== undefined ? { "content-type": "application/json" } : {}) };
  return app.fetch(new Request(`http://${HOST}${path}`, { method: body !== undefined ? "POST" : "GET", headers, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) }));
}
const json = async <T = Record<string, any>>(res: Response | Promise<Response>) => (await (await res).json()) as T;
const list = () => json(call("/api/cvs?person=sam"));
const view = (id = "operations") => json(call(`/api/cvs/${id}?person=sam`));
const act = (action: string, body: Record<string, unknown> = {}, id = "operations") => call(`/api/cvs/${id}/${action}`, { person: "sam", ...body });
const make = (aim: unknown) => call("/api/cvs", { person: "sam", aim });
const getFile = (version: number, format = "txt") => call(`/api/cvs/operations/file?person=sam&version=${version}&format=${format}`);
async function ended(res: Promise<Response>): Promise<Task> {
  const r = await res;
  const body = await json(r);
  expect(r.status, JSON.stringify(body)).toBe(202);
  for (let i = 0; i < 500; i++) {
    const t = (await json<{ task: Task }>(call(`/api/tasks/${body.task}`))).task;
    if (t.status !== "running") return t;
    await Bun.sleep(20);
  }
  throw new Error("the task never finished");
}
async function done(res: Promise<Response>): Promise<Task> {
  const t = await ended(res);
  expect(t.status, t.error).toBe("done");
  return t;
}

describe("your CV", () => {
  test("one is written for a search, once; nothing is kept when it can't be written", async () => {
    expect(await list()).toMatchObject({ cvs: [], searches: [{ id: "ops", roles: ["Operations manager"], has: false }], allRound: false, entries: 2 });
    expect((await make({ kind: "work", work: "  " })).status).toBe(400);
    expect((await make({ kind: "nope" })).status).toBe(400);
    expect((await make({ kind: "search", search: "../ops" })).status).toBe(404);
    expect((await ended(make({ kind: "work", work: "Broken work" }))).status).toBe("failed");
    expect((await list()).cvs).toEqual([]);

    const t = await done(make({ kind: "search", search: "ops" }));
    expect(t.result).toEqual({ id: "operations", version: 1 });
    expect((await list()).cvs).toMatchObject([{ id: "operations", title: "Operations", ready: false, fresh: 0 }]);
    const again = await make({ kind: "search", search: "ops" });
    expect([again.status, (await json(again)).id]).toEqual([409, "operations"]);
  });

  test("it can't be downloaded until every line is checked; then it can, with no job's name in it", async () => {
    const v = await view();
    expect(v).toMatchObject({ missing: ["your name", "an email address or phone number"], draft: { ready: false, check: { lines: 2, canRun: true } }, choices: { headline: "profile" } });
    expect((await getFile(1)).status).toBe(422);
    await done(act("check", { base: 1 }));
    const res = await getFile(1);
    expect([res.status, res.headers.get("content-disposition")]).toEqual([200, 'attachment; filename="CV.txt"']);
    const text = await res.text();
    expect(text).toContain("Supervised a night shift of 12 people.");
    expect(text).not.toContain("Operations");
    expect((await getFile(1, "exe")).status).toBe(400);
  });

  test("the page shows it as it'll look, as pictures the page's own rules let in", async () => {
    const res = await call("/api/cvs/operations/preview?person=sam");
    if (res.status === 422) return; // no Typst on this machine
    expect(res.headers.get("content-security-policy")).toContain("img-src 'self' data:");
    const { pages } = await json<{ pages: string[] }>(res);
    expect(pages).toHaveLength(1);
    expect(pages[0]).toStartWith("<svg");
  });

  test("under their name goes their headline or nothing, never the job they want", async () => {
    expect((await act("choices", { headline: "job" })).status).toBe(400);
    expect((await json(act("choices", { headline: "off", pages: 1 }))).choices).toMatchObject({ headline: "off", pages: 1 });
  });

  test("a profile line that changes stops the download until the line is written again", async () => {
    bullets("Supervised a night shift of 14 people.", "Helped cut picking errors by 20%.", "Trained 5 new starters.");
    const v = await view();
    expect(v.fresh.map((e: { text: string }) => e.text)).toEqual(["Supervised a night shift of 14 people.", "Trained 5 new starters."]);
    expect(v.draft.ready).toBe(false);
    expect(v.draft.lines[0]).toMatchObject({ state: "problem", sources: [{ text: null }] });
    expect(v.draft.lines[0].problems[0].says).toContain("changed or gone");
    expect((await getFile(1)).status).toBe(422);
    expect((await act("check", { base: 1 })).status).toBe(422);
    expect((await list()).cvs[0]).toMatchObject({ ready: false, fresh: 2 });

    await done(act("rewrite", { base: 1, line: 0, ask: "use what my profile says now" }));
    expect((await view()).draft).toMatchObject({ version: 2, check: { lines: 1, canRun: true } });
    await done(act("check", { base: 2 }));
    expect((await getFile(2)).status).toBe(200);
    await act("seen");
    expect((await view()).fresh).toEqual([]);
  });

  test("changes on top of a version they haven't seen are refused, and so is writing over one", async () => {
    expect((await act("line", { base: 1, line: 0, text: "x" })).status).toBe(409);
    expect((await act("write", { base: 1 })).status).toBe(409);
    await done(act("write", { base: 2 }));
    expect((await view()).draft.version).toBe(3);
  });

  test("it outlives its search, belongs to one person, and goes for good when they delete it", async () => {
    rmSync(join(root, "data", "sam", "searches", "ops"), { recursive: true });
    expect(await view()).toMatchObject({ title: "Operations", searchGone: true });
    expect((await call("/api/cvs/operations?person=alex")).status).toBe(404);
    expect((await call("/api/cvs", { person: "alex", aim: { kind: "all" } })).status).toBe(422);
    expect((await act("remove")).status).toBe(200);
    expect(existsSync(join(root, "data", "sam", "cvs", "operations"))).toBe(false);
    expect((await call("/api/cvs/operations?person=sam")).status).toBe(404);
  });
});
