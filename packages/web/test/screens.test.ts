import type { ChangeView } from "../src/routes/changes.ts";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { addBullets, createEntry, readHistory, textHash, type Task } from "@ojs/core";
import { createApp } from "../src/app.ts";
import { cookieName } from "../src/guard.ts";

const PORT = 4798;
const TOKEN = "c".repeat(48);
const HOST = `127.0.0.1:${PORT}`;
let root: string;
let app: ReturnType<typeof createApp>;

const EXTRACTED = {
  basics: { name: "Sam Taylor", email: "sam@example.com", links: [] },
  roles: [
    {
      employer: "Acme Logistics",
      positions: [{ title: "Shift Supervisor", start: "2021-03", end: "Present" }],
      owned: ["Ran a team of 8 on the night shift"],
      achievements: ["Cut late dispatches by 20%"],
      inferred: ["Probably trained new starters, as a supervisor of 8"],
      skills: [],
      context: [],
      projects: [],
    },
  ],
};

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), "ojs-screens-"));
  mkdirSync(join(root, "data"), { recursive: true });
  // A stand-in AI: an agent CLI that always answers with the same extraction.
  const fake = join(root, "fake-ai.ts");
  writeFileSync(fake, `await Bun.stdin.text();\nconsole.log(${JSON.stringify(JSON.stringify(EXTRACTED))});\n`);
  writeFileSync(
    join(root, "data", "config.json"),
    JSON.stringify({ version: 1, defaultProvider: "fake", providers: { fake: { type: "agent-cli", preset: "custom", command: process.execPath, args: [fake] } } }),
  );
  app = createApp({ env: { OJS_ROOT: root, PATH: process.env.PATH }, port: PORT, token: TOKEN, pollMs: 10 });
});
afterAll(() => {
  app.close();
  rmSync(root, { recursive: true, force: true });
});

function call(path: string, o: { method?: string; json?: unknown; body?: string | FormData; headers?: Record<string, string> } = {}): Promise<Response> {
  const headers: Record<string, string> = { host: HOST, cookie: `${cookieName(PORT)}=${TOKEN}`, "sec-fetch-site": "same-origin", ...o.headers };
  if (o.json !== undefined) headers["content-type"] = "application/json";
  return app.fetch(new Request(`http://${HOST}${path}`, { method: o.method ?? (o.json !== undefined || o.body ? "POST" : "GET"), headers, body: o.json !== undefined ? JSON.stringify(o.json) : o.body }));
}
const json = async <T = Record<string, unknown>>(res: Response | Promise<Response>) => (await (await res).json()) as T;

describe("the page", () => {
  test("its script is built from the React app and served under the CSP's script-src 'self'", async () => {
    const res = await call("/app.js");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("javascript");
    expect((await res.text()).length).toBeGreaterThan(1000);
    expect(res.headers.get("content-security-policy")).toContain("script-src 'self'");
  });

  test("its styles are bundled into one file, under the CSP's style-src 'self'", async () => {
    const res = await call("/app.css");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/css");
    const css = await res.text();
    expect(css).not.toContain("@import");
    expect(css).toContain(".step");
    expect(res.headers.get("content-security-policy")).toContain("style-src 'self'");
  });

  test("themes are listed, the default first, and served only by name", async () => {
    const t = await json<{ themes: { id: string; name: string; about: string }[]; default: string }>(call("/api/themes"));
    expect(t.default).toBe("warm");
    expect(t.themes[0]).toMatchObject({ id: "warm", name: "Warm" });
    const res = await call("/themes/warm.css");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/css");
    for (const bad of ["/themes/nope.css", "/themes/..%2Fsrc%2Fapp.css", "/themes/Warm.css"]) expect((await call(bad)).status).toBe(404);
  });
});

describe("screen 1: whose search this is", () => {
  test("adding someone creates their folders without switching the terminal agent to them", async () => {
    const res = await call("/api/people", { json: { name: "Sam Taylor" } });
    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({ person: { id: "sam-taylor", name: "Sam Taylor", searches: [] } });
    expect(existsSync(join(root, "data", "active.json"))).toBe(false);
    expect((await json<{ people: { id: string; name: string }[] }>(call("/api/people"))).people).toMatchObject([{ id: "sam-taylor", name: "Sam Taylor", inTerminal: true }]);
  });

  test("changes must be sent as JSON, so another site's plain form can't send one", async () => {
    const res = await call("/api/people", { body: "name=Mallory", headers: { "content-type": "application/x-www-form-urlencoded" } });
    expect(res.status).toBe(415);
  });

  test("someone who isn't there is a 404, never someone else's data", async () => {
    expect((await call("/api/flow?person=nobody")).status).toBe(404);
    expect((await call("/api/profile?person=..%2F..")).status).toBe(404);
  });
});

describe("screen 2: the steps", () => {
  test("the flow names the person and lists the eight steps, the first one current", async () => {
    const f = await json<{ person: string; steps: { id: string; state: string }[] }>(call("/api/flow?person=sam-taylor"));
    expect(f.person).toBe("sam-taylor");
    expect(f.steps).toHaveLength(8);
    expect(f.steps[0]).toMatchObject({ id: "experience", state: "current" });
  });
});

describe("screen 3: a CV, read and checked before anything is written", () => {
  test("an upload is checked by its extension and its first bytes, and never replaces a file", async () => {
    const send = (name: string, content: string | Uint8Array) => {
      const form = new FormData();
      form.set("file", new File([content], name));
      return call("/api/documents?person=sam-taylor", { body: form });
    };
    expect((await send("cv.pdf", "not really a pdf")).status).toBe(415);
    expect((await send("cv.exe", "MZ")).status).toBe(415);
    expect((await send("cv.txt", new Uint8Array([0x68, 0, 0x69]))).status).toBe(415);
    const first = await send("../../My CV.txt", "Sam Taylor\nShift Supervisor, Acme Logistics, 2021 to now\n");
    expect(first.status).toBe(201);
    expect(await first.json()).toEqual({ file: "my-cv.txt", existed: false });
    expect(existsSync(join(root, "documents", "sam-taylor", "my-cv.txt"))).toBe(true);
    // The same file again is recognised; a different one with the same name gets its own.
    expect(await json(send("my cv.txt", "Sam Taylor\nShift Supervisor, Acme Logistics, 2021 to now\n"))).toEqual({ file: "my-cv.txt", existed: true });
    expect(await json(send("my cv.txt", "Another version\n"))).toEqual({ file: "my-cv-2.txt", existed: false });
  });

  test("reading runs as a task; the plan is shown; only the ticked files are written, and only if nothing changed meanwhile", async () => {
    expect((await call("/api/import", { json: { person: "sam-taylor", file: "../../data/config.json" } })).status).toBe(404);
    const { task } = await json<{ task: string }>(call("/api/import", { json: { person: "sam-taylor", file: "my-cv.txt" } }));
    let t: Task;
    for (;;) {
      t = (await json<{ task: Task }>(call(`/api/tasks/${task}`))).task;
      if (t.status !== "running") break;
      await Bun.sleep(20);
    }
    expect(t.status).toBe("done");

    const plan = await json<{ files: { file: string; name: string; titles: string[]; action: string; added: string[]; guesses: { guess: string; because?: string }[]; hash: string }[]; profileYaml?: { filled: string[]; hash: string } }>(call(`/api/import/plan?person=sam-taylor&task=${task}`));
    expect(plan.files).toHaveLength(1);
    const role = plan.files[0]!;
    expect(role).toMatchObject({ action: "create", name: "Acme Logistics" });
    expect(role.titles.length).toBeGreaterThan(0);
    expect(role.added.some((l) => l.includes("Cut late dispatches by 20%"))).toBe(true);
    expect(role.guesses).toEqual([{ guess: "Trained new starters", because: "a supervisor of 8" }]);
    expect(plan.profileYaml?.filled).toContain("basics.name");

    // A hash that no longer matches what would be written (the profile changed) writes nothing.
    const stale = await call("/api/import/apply", { json: { person: "sam-taylor", task, files: [{ file: role.file, hash: "0000000000000000" }] } });
    expect(stale.status).toBe(409);
    expect(await stale.json()).toMatchObject({ replan: true });
    expect(existsSync(join(root, "data", "sam-taylor", "profile", role.file))).toBe(false);

    // Keep the role, leave the details out.
    expect(await json(call("/api/import/apply", { json: { person: "sam-taylor", task, files: [{ file: role.file, hash: role.hash }] } }))).toEqual({ written: [role.file], removed: [] });
    expect(readFileSync(join(root, "data", "sam-taylor", "profile", role.file), "utf8")).toContain("Cut late dispatches by 20%");
    const docs = (await json<{ documents: { file: string; status: string }[] }>(call("/api/profile?person=sam-taylor"))).documents;
    expect(docs.find((d) => d.file === "my-cv.txt")?.status).toBe("imported");
  });
});

describe("screen 5: the profile, edited safely", () => {
  let file: string;
  beforeAll(async () => {
    ({ file } = await createEntry("role", { employer: "Brightside Cafe", positions: [{ title: "Barista", start: "2018-01", end: "2020-12" }] }, join(root, "data", "sam-taylor", "profile")));
  });

  test("one card per role, and each file in full with where each line came from", async () => {
    const p = await json<{ roles: { file: string; name: string }[] }>(call("/api/profile?person=sam-taylor"));
    expect(p.roles.map((r) => r.name).sort()).toEqual(["Acme Logistics", "Brightside Cafe"]);
    const acme = p.roles.find((r) => r.name === "Acme Logistics")!;
    const v = await json<{ sections: { heading: string; bullets: { text: string; sourceLabel: string }[] }[] }>(call(`/api/profile/file?person=sam-taylor&file=${encodeURIComponent(acme.file)}`));
    const lines = v.sections.flatMap((s) => s.bullets);
    expect(lines.find((b) => b.text.includes("Cut late dispatches"))?.sourceLabel).toBe("From your CV");
  });

  test("a CV that leaves a job off lists it, and only the one ticked, as it was shown, is removed", async () => {
    const dir = join(root, "data", "sam-taylor", "profile");
    const { file: gone } = await createEntry("role", { employer: "Globex", positions: [{ title: "Clerk", start: "2014", end: "2015" }] }, dir);
    await addBullets("globex", { section: "What I owned", texts: ["Kept the stock list"], source: { kind: "cv" } }, dir);
    const { task } = await json<{ task: string }>(call("/api/import", { json: { person: "sam-taylor", file: "my-cv.txt" } }));
    while ((await json<{ task: Task }>(call(`/api/tasks/${task}`))).task.status === "running") await Bun.sleep(20);
    const { notOnCv } = await json<{ notOnCv: { file: string; employer: string; lines: number; hash: string }[] }>(call(`/api/import/plan?person=sam-taylor&task=${task}`));
    expect(notOnCv).toMatchObject([{ file: gone, employer: "Globex", lines: 1 }]);
    const apply = (remove: unknown) => call("/api/import/apply", { json: { person: "sam-taylor", task, files: [], remove } });
    expect((await apply([{ file: gone, hash: "0000000000000000" }])).status).toBe(409);
    expect((await apply([{ file, hash: notOnCv[0]!.hash }])).status).toBe(409); // never one that wasn't listed
    expect(await json(apply([{ file: gone, hash: notOnCv[0]!.hash }]))).toEqual({ written: [], removed: ["Globex"] });
    expect(existsSync(join(dir, gone))).toBe(false);
  });

  test("an earlier job is added from the short form, and says what's missing", async () => {
    expect((await call("/api/profile/earlier-job", { json: { person: "sam-taylor", field: "Caring" } })).status).toBe(422);
    expect(await json(call("/api/profile/earlier-job", { json: { person: "sam-taylor", field: "Caring", title: "Looked after my mum" } }))).toEqual({ file: "past-lives/caring.md", merged: false });
    const p = await json<{ pastLives: { name: string; titles: string[] }[] }>(call("/api/profile?person=sam-taylor"));
    expect(p.pastLives).toMatchObject([{ name: "Caring", titles: ["Looked after my mum"] }]);
  });

  test("only this person's profile files can be read or written", async () => {
    expect((await call("/api/profile/file?person=sam-taylor&file=..%2F..%2Fdata%2Fconfig.json")).status).toBe(404);
    expect((await call("/api/profile/file", { json: { person: "sam-taylor", file: "history.md", text: "x", expectHash: textHash("") } })).status).toBe(404);
  });

  test("a change is checked and shown first, saved with history, and can be undone", async () => {
    const v = await json<{ text: string; hash: string }>(call(`/api/profile/file?person=sam-taylor&file=${file}`));
    const text = v.text.replace("## Context\n", "## Context\n\n- Opened the shop at 6am [you]\n");
    expect(text).not.toBe(v.text);

    const check = await json<{ hunks: { lines: { op: string; text: string }[] }[]; problem?: string }>(call("/api/profile/file/check", { json: { person: "sam-taylor", file, text, expectHash: v.hash } }));
    expect(check.problem).toBeUndefined();
    expect(check.hunks.flatMap((h) => h.lines).some((l) => l.op === "+" && l.text.includes("Opened the shop"))).toBe(true);

    const broken = await json<{ problem?: string }>(call("/api/profile/file/check", { json: { person: "sam-taylor", file, text: "---\nemployer: [\n---\n", expectHash: v.hash } }));
    expect(broken.problem).toBeTruthy();
    expect((await call("/api/profile/file", { json: { person: "sam-taylor", file, text: "---\nemployer: [\n---\n", expectHash: v.hash } })).status).toBe(422);

    const saved = await json<{ saved: boolean; history: number }>(call("/api/profile/file", { json: { person: "sam-taylor", file, text, expectHash: v.hash } }));
    expect(saved.saved).toBe(true);
    const last = (await readHistory(join(root, "data", "sam-taylor", "profile"))).at(-1)!;
    expect(last).toMatchObject({ n: saved.history, action: "edit (web)", file });

    const preview = await json<{ written: boolean; removesFile: boolean }>(call("/api/profile/undo", { json: { person: "sam-taylor", n: saved.history } }));
    expect(preview).toMatchObject({ written: false, removesFile: false, entry: { n: saved.history, about: "Brightside Cafe" } });
    expect(readFileSync(join(root, "data", "sam-taylor", "profile", file), "utf8")).toContain("Opened the shop");
    expect(await json(call("/api/profile/undo", { json: { person: "sam-taylor", n: saved.history, apply: true } }))).toMatchObject({ written: true });
    expect(readFileSync(join(root, "data", "sam-taylor", "profile", file), "utf8")).not.toContain("Opened the shop");
    // Said by name and in plain words, without the file's own marks.
    const h = await json<{ entries: ChangeView[] }>(call("/api/profile/history?person=sam-taylor"));
    expect(h.entries[0]).toMatchObject({ about: "Brightside Cafe", did: `Undid change #${saved.history}`, undid: saved.history, lines: [{ op: "-", text: "Opened the shop at 6am" }] });
    expect(h.entries[1]).toMatchObject({ about: "Brightside Cafe", did: "Edited", lines: [{ op: "+", text: "Opened the shop at 6am" }] });
    expect(h.entries.find((e) => e.about === "Acme Logistics")).toMatchObject({ did: "Read from my-cv.txt", created: true });
    // Why it can't be undone names it the same way.
    const twice = await call("/api/profile/undo", { json: { person: "sam-taylor", n: h.entries.find((e) => e.about === "Brightside Cafe" && e.created)!.n } });
    expect(twice.status).toBe(200);
    const no = await call("/api/profile/undo", { json: { person: "sam-taylor", n: saved.history } });
    expect(no.status).toBe(422);
  });

  test("a file someone broke by hand can still be undone, and its change still has its name", async () => {
    const at = join(root, "data", "sam-taylor", "profile", file);
    const good = readFileSync(at, "utf8");
    writeFileSync(at, "---\nemployer: [\n---\n");
    try {
      const h = await json<{ entries: ChangeView[] }>(call("/api/profile/history?person=sam-taylor"));
      expect(h.entries[0]!.about).toBe("Brightside Cafe");
    } finally {
      writeFileSync(at, good);
    }
  });

  test("your details as a form: wrong fields named, a review first, then saved with history", async () => {
    const v = await json<{ hash: string; details: { basics: { name?: string } } }>(call("/api/profile/file?person=sam-taylor&file=profile.yaml"));
    const details = { ...v.details, basics: { ...v.details.basics, email: "not an email" } };
    const bad = await json<{ errors: { path: string; message: string }[] }>(call("/api/profile/form/check", { json: { person: "sam-taylor", file: "profile.yaml", expectHash: v.hash, details } }));
    expect(bad.errors).toEqual([{ path: "basics.email", message: "That doesn't look like an email address." }]);
    const refused = await call("/api/profile/form", { json: { person: "sam-taylor", file: "profile.yaml", expectHash: v.hash, details } });
    expect(refused.status).toBe(422);
    expect(((await refused.json()) as { errors: { path: string }[] }).errors[0]!.path).toBe("basics.email");

    const good = { ...v.details, eligibility: { noticePeriod: "1 month" } };
    const check = await json<{ hunks: { lines: { op: string; text: string }[] }[] }>(call("/api/profile/form/check", { json: { person: "sam-taylor", file: "profile.yaml", expectHash: v.hash, details: good } }));
    expect(check.hunks.flatMap((h) => h.lines).some((l) => l.op === "+" && l.text.trim().startsWith("noticePeriod: 1 month"))).toBe(true);
    const saved = await json<{ saved: boolean; history: number }>(call("/api/profile/form", { json: { person: "sam-taylor", file: "profile.yaml", expectHash: v.hash, details: good } }));
    expect(saved.saved).toBe(true);
    expect((await readHistory(join(root, "data", "sam-taylor", "profile"))).at(-1)).toMatchObject({ n: saved.history, action: "edit (web)", file: "profile.yaml" });
    expect(readFileSync(join(root, "data", "sam-taylor", "profile", "profile.yaml"), "utf8")).toContain("noticePeriod: 1 month");
  });

  test("a role as a form: details and lines, with the lines' sources kept by the app", async () => {
    const v = await json<{ hash: string; details: Record<string, unknown>; headings: string[]; sections: { heading: string; bullets: { id: string; text: string }[] }[] }>(
      call(`/api/profile/file?person=sam-taylor&file=${file}`),
    );
    expect(v.headings).toContain("Achievements");
    const lines = [{ section: "Achievements", text: "Served 300 customers a day" }];
    const r = await json<{ saved: boolean }>(call("/api/profile/form", { json: { person: "sam-taylor", file, expectHash: v.hash, details: { ...v.details, location: "Leeds" }, lines } }));
    expect(r.saved).toBe(true);
    const text = readFileSync(join(root, "data", "sam-taylor", "profile", file), "utf8");
    expect(text).toContain("location: Leeds");
    expect(text).toContain("- Served 300 customers a day [you]");
    // The old hash no longer matches: nothing is overwritten.
    expect((await call("/api/profile/form", { json: { person: "sam-taylor", file, expectHash: v.hash, lines: [] } })).status).toBe(409);
  });

  test("guesses from every role in one list; one confirmed in their words, one rejected, each in history", async () => {
    type G = { file: string; hash: string; name: string; id: string; guess: string; because?: string; headings: string[]; home: string };
    const list = async () => (await json<{ guesses: G[] }>(call("/api/profile?person=sam-taylor"))).guesses;
    const before = await list();
    expect(before.length).toBeGreaterThan(0);
    const g = before[0]!;
    expect(g.name).toBe("Acme Logistics");
    expect(g).toMatchObject({ guess: "Trained new starters", because: "a supervisor of 8" });
    expect(g.headings).not.toContain("To confirm");
    expect(g.headings).toContain(g.home);

    const r = await json<{ saved: boolean; history: number }>(call("/api/profile/guess", { json: { person: "sam-taylor", file: g.file, expectHash: g.hash, id: g.id, confirm: true, text: "Checked by me", section: g.home } }));
    expect(r.saved).toBe(true);
    expect((await readHistory(join(root, "data", "sam-taylor", "profile"))).at(-1)).toMatchObject({ n: r.history, action: "confirm a guess (web)", file: g.file });
    const text = readFileSync(join(root, "data", "sam-taylor", "profile", g.file), "utf8");
    expect(text).toContain(`## ${g.home}`);
    expect(text).toContain("- Checked by me [you]");
    expect(text).not.toContain(g.guess);
    // The old hash is out of date now: refused, nothing changed.
    expect((await call("/api/profile/guess", { json: { person: "sam-taylor", file: g.file, expectHash: g.hash, id: g.id, confirm: false } })).status).toBe(409);

    const after = await list();
    expect(after).toHaveLength(before.length - 1);
    if (after.length) {
      const next = after[0]!;
      expect((await json<{ saved: boolean }>(call("/api/profile/guess", { json: { person: "sam-taylor", file: next.file, expectHash: next.hash, id: next.id, confirm: false } }))).saved).toBe(true);
      expect(readFileSync(join(root, "data", "sam-taylor", "profile", next.file), "utf8")).not.toContain(next.guess);
    }
    expect((await call("/api/profile/guess", { json: { person: "sam-taylor", file: "profile.yaml", expectHash: "x", id: "0:0" } })).status).toBe(400);
  });

  test("an edit started before the agent changed the file is refused, and the newer text handed back", async () => {
    const v = await json<{ text: string; hash: string }>(call(`/api/profile/file?person=sam-taylor&file=${file}`));
    // Meanwhile, the terminal agent writes to the same file.
    const path = join(root, "data", "sam-taylor", "profile", file);
    const agents = v.text.replace("## Context\n", "## Context\n\n- Trained two new baristas [dig 2026-12-01]\n");
    writeFileSync(path, agents);
    const mine = v.text.replace("## Context\n", "## Context\n\n- Ran the till [you]\n");
    for (const route of ["/api/profile/file/check", "/api/profile/file"]) {
      const res = await call(route, { json: { person: "sam-taylor", file, text: mine, expectHash: v.hash } });
      expect(res.status).toBe(409);
      expect(await res.json()).toMatchObject({ stale: true, current: agents, hash: textHash(agents) });
    }
    expect(readFileSync(path, "utf8")).toBe(agents);
  });
});
