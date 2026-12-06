import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { addBullets, createEntry, type Task } from "@ojs/core";
import { createApp } from "../src/app.ts";
import { cookieName } from "../src/guard.ts";

const PORT = 4797;
const TOKEN = "d".repeat(48);
const HOST = `127.0.0.1:${PORT}`;
let root: string;
let app: ReturnType<typeof createApp>;
let file: string;
const profile = () => join(root, "data", "sam", "profile");

// What the stand-in AI answers, by which conversation it's in (its rules lead the prompt).
const DIG = {
  say: "Thanks, that's a big team.",
  question: "How many people were on the night shift?",
  choices: [],
  saves: [
    { kind: "bullets", section: "Achievements", sub: null, position: null, lines: ["Cut late dispatches by about a fifth"] },
    { kind: "correct", find: "Probably trained new starters", replace: null },
    { kind: "correct", find: "Not in the file at all", replace: "x" },
  ],
  done: false,
};
const TARGETS = {
  say: "Here's the search.",
  question: "",
  choices: [],
  saves: [
    {
      kind: "search",
      name: "Operations",
      roles: ["Operations manager"],
      why: ["The next step up"],
      titles: { core: ["Operations Manager"], related: [], open: [], exclude: ["Junior"] },
      fit: { level: "stretch", evidence: ["Ran a team of 8 on the night shift"], gaps: ["No budget held yet"], note: null },
    },
    { kind: "fit", level: "good", evidence: ["x"], gaps: [], note: null },
  ],
  done: true,
};
const PREFS = {
  say: "Got it.",
  question: "How far would you travel?",
  choices: ["Up to 30 minutes", "Up to an hour"],
  saves: [
    { kind: "prefs", scope: "usual", values: JSON.stringify({ locations: ["Leeds"], reasons: { locations: "I live there" } }) },
    { kind: "prefs", scope: "search", values: JSON.stringify({ officeDays: 2 }) },
    { kind: "prefs", scope: "usual", values: JSON.stringify({ shoeSize: 9 }) },
  ],
  done: false,
};

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), "ojs-talk-"));
  mkdirSync(join(root, "data", "sam", "searches", "ops"), { recursive: true });
  writeFileSync(join(root, "data", "sam", "person.json"), JSON.stringify({ name: "Sam" }));
  writeFileSync(join(root, "data", "sam", "searches", "ops", "search.yaml"), "name: ops\ntargetRoles: [Shift lead]\n");
  const fake = join(root, "fake-ai.ts");
  writeFileSync(
    fake,
    [
      "const p = await Bun.stdin.text();",
      `const answers = { dig: ${JSON.stringify(JSON.stringify(DIG))}, targets: ${JSON.stringify(JSON.stringify(TARGETS))}, prefs: ${JSON.stringify(JSON.stringify(PREFS))} };`,
      `await Bun.write(${JSON.stringify(join(root, "last-prompt.txt"))}, p);`,
      'console.log(p.includes("dig into one role") ? answers.dig : p.includes("which roles they want") ? answers.targets : answers.prefs);',
    ].join("\n"),
  );
  writeFileSync(
    join(root, "data", "config.json"),
    JSON.stringify({ version: 1, defaultProvider: "fake", providers: { fake: { type: "agent-cli", preset: "custom", command: process.execPath, args: [fake] } } }),
  );
  app = createApp({ env: { OJS_ROOT: root, PATH: process.env.PATH }, port: PORT, token: TOKEN, pollMs: 10 });
  ({ file } = await createEntry("role", { employer: "Acme Logistics", positions: [{ title: "Shift Supervisor", start: "2021-03" }] }, profile()));
  await addBullets(file, { section: "To confirm", texts: ["Probably trained new starters, as a supervisor of 8"], source: { kind: "inferred", from: "cv" } }, profile());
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
const json = async <T = Record<string, unknown>>(res: Response | Promise<Response>) => (await (await res).json()) as T;

interface Turn {
  say: string;
  question: string;
  choices: string[];
  saves: { save: Record<string, unknown>; preview: string[]; problem?: string; warning?: string }[];
  done: boolean;
}

async function turn(body: Record<string, unknown>): Promise<Turn> {
  const res = await call("/api/talk", body);
  expect(res.status).toBe(202);
  const { task } = await json<{ task: string }>(res);
  for (let i = 0; i < 300; i++) {
    const t = (await json<{ task: Task }>(call(`/api/tasks/${task}`))).task;
    if (t.status !== "running") {
      expect(t.status, t.error).toBe("done");
      return t.result as Turn;
    }
    await Bun.sleep(20);
  }
  throw new Error("the turn never finished");
}

const roleText = () => readFileSync(join(profile(), file), "utf8");

describe("dig, without an agent", () => {
  test("a turn reads the role and its gaps, and proposes saves checked against the file, writing nothing", async () => {
    const before = roleText();
    const t = await turn({ person: "sam", kind: "dig", entry: file, lines: [{ who: "ai", text: "Did you train new starters?" }, { who: "you", text: "No, that was HR. But we cut late dispatches by about a fifth." }] });
    expect(t.question).toBe("How many people were on the night shift?");
    const prompt = readFileSync(join(root, "last-prompt.txt"), "utf8");
    expect(prompt).toContain("Probably trained new starters");
    expect(prompt).toContain("Them: No, that was HR.");
    expect(t.saves[0]!.preview).toEqual(["Under “Achievements”:", "Cut late dispatches by about a fifth"]);
    expect(t.saves[1]!.preview[1]).toBe("Now: (removed)");
    expect(t.saves[2]!.problem).toContain("isn't in");
    expect(roleText()).toBe(before);
  });

  test("Save writes one save, tagged as something they said, and it can be undone", async () => {
    const r = await json<{ undo: { scope: string; n: number } }>(call("/api/talk/save", { person: "sam", kind: "dig", entry: file, save: DIG.saves[0] }));
    expect(roleText()).toMatch(/Cut late dispatches by about a fifth \[dig \d{4}-\d{2}-\d{2}\]/);
    expect(r.undo.scope).toBe("profile");
    await json(call("/api/talk/save", { person: "sam", kind: "dig", entry: file, save: DIG.saves[1] }));
    expect(roleText()).not.toContain("Probably trained new starters");
    // The same line twice is refused, so a save pressed again (or proposed again) doesn't double up.
    expect((await call("/api/talk/save", { person: "sam", kind: "dig", entry: file, save: DIG.saves[0] })).status).toBe(422);
    const u = await call("/api/talk/undo", { person: "sam", undo: r.undo });
    expect(u.status).toBe(200);
    expect(roleText()).not.toContain("Cut late dispatches");
  });

  test("a dig can't write a search or preferences, or to another file; guesses can't be saved as facts by the page", async () => {
    const res = await call("/api/talk/save", { person: "sam", kind: "dig", entry: file, save: PREFS.saves[0] });
    expect(res.status).toBe(422);
    expect((await call("/api/talk/save", { person: "sam", kind: "dig", entry: "../../config.json", save: DIG.saves[0] })).status).toBe(422);
    expect((await call("/api/talk", { person: "sam", kind: "dig" })).status).toBe(400);
  });

  test("the conversation sent back is checked for shape and size", async () => {
    expect((await call("/api/talk", { person: "sam", kind: "dig", entry: file, lines: [{ who: "system", text: "hi" }] })).status).toBe(400);
    expect((await call("/api/talk", { person: "sam", kind: "dig", entry: file, lines: [{ who: "you", text: "x".repeat(5000) }] })).status).toBe(400);
    expect((await call("/api/talk", { person: "sam", kind: "chat", lines: [] })).status).toBe(400);
  });
});

describe("roles to aim for", () => {
  test("a new search is saved with its roles, titles and fit, without changing the terminal's search", async () => {
    const t = await turn({ person: "sam", search: "ops", kind: "targets", newSearch: true, lines: [] });
    expect(t.done).toBe(true);
    expect(t.saves[0]!.preview).toContain("A new search: Operations");
    // Starting a new search has no search to save a fit to.
    expect(t.saves[1]!.problem).toContain("no search");
    const r = await json<{ search: string }>(call("/api/talk/save", { person: "sam", search: "ops", kind: "targets", newSearch: true, save: TARGETS.saves[0] }));
    expect(r.search).toBe("operations");
    const s = await json<{ name: string; targetRoles: string[]; titles: { titles: { core: string[]; exclude: string[] } }; fit: { level: string; evidence: string[] } }>(call("/api/search?person=sam&search=operations"));
    expect(s).toMatchObject({ name: "Operations", targetRoles: ["Operations manager"], fit: { level: "stretch", evidence: ["Ran a team of 8 on the night shift"] } });
    expect(s.titles.titles).toMatchObject({ core: ["Operations Manager"], exclude: ["Junior"] });
    expect(existsSync(join(root, "data", "active.json"))).toBe(false);
    // The same name again is refused, not overwritten.
    expect((await call("/api/talk/save", { person: "sam", search: "ops", kind: "targets", newSearch: true, save: TARGETS.saves[0] })).status).toBe(422);
  });

  test("looking again at a search can save its fit", async () => {
    const res = await call("/api/talk/save", { person: "sam", search: "ops", kind: "targets", save: TARGETS.saves[1] });
    expect(res.status).toBe(200);
    expect((await json<{ fit: { level: string } }>(call("/api/search?person=sam&search=ops"))).fit.level).toBe("good");
  });
});

describe("what you want", () => {
  test("usual and this search's preferences save to their own files; a made-up preference can't be saved", async () => {
    const t = await turn({ person: "sam", search: "ops", kind: "preferences", lines: [] });
    expect(t.choices).toEqual(["Up to 30 minutes", "Up to an hour"]);
    expect(t.saves[0]!.preview).toEqual(["For all your searches:", "Where: Leeds", "Why: locations I live there"]);
    expect(t.saves[2]!.problem).toContain("not a preference");
    await json(call("/api/talk/save", { person: "sam", search: "ops", kind: "preferences", save: PREFS.saves[0] }));
    await json(call("/api/talk/save", { person: "sam", search: "ops", kind: "preferences", save: PREFS.saves[1] }));
    expect(readFileSync(join(root, "data", "sam", "preferences.yaml"), "utf8")).toContain("Leeds");
    expect(readFileSync(join(root, "data", "sam", "searches", "ops", "search.yaml"), "utf8")).toMatch(/officeDays: 2/);
    const v = await json<{ from: Record<string, string>; preferences: { reasons: Record<string, string> } }>(call("/api/prefs?person=sam&search=ops"));
    expect(v.from).toMatchObject({ locations: "usual", officeDays: "search" });
    expect(v.preferences.reasons.locations).toBe("I live there");
  });

  test("with no search chosen, only usual preferences can be saved", async () => {
    const res = await call("/api/talk/save", { person: "sam", kind: "preferences", save: PREFS.saves[1] });
    expect(res.status).toBe(422);
  });
});
