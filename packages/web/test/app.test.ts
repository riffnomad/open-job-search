import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startTask } from "@ojs/core";
import { createApp } from "../src/app.ts";
import { cookieName } from "../src/guard.ts";
import { startServer } from "../src/server.ts";

const PORT = 4799;
const TOKEN = "a".repeat(48);
const HOST = `127.0.0.1:${PORT}`;
let root: string;
let app: ReturnType<typeof createApp>;

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), "ojs-web-"));
  mkdirSync(join(root, "data", "sam", "searches", "ops"), { recursive: true });
  writeFileSync(join(root, "data", "sam", "person.json"), "{}");
  writeFileSync(join(root, "data", "sam", "searches", "ops", "search.yaml"), "name: ops\n");
  app = createApp({ env: { OJS_ROOT: root, PATH: "" }, port: PORT, token: TOKEN, pollMs: 10 });
});
afterAll(() => {
  app.close();
  rmSync(root, { recursive: true, force: true });
});

/** A request as a browser on this app's own page would send it, unless told otherwise. */
function req(path: string, o: { method?: string; host?: string; cookie?: string | null; site?: string | null; origin?: string; headers?: Record<string, string> } = {}): Request {
  const headers: Record<string, string> = { host: o.host ?? HOST, ...o.headers };
  if (o.cookie !== null) headers.cookie = o.cookie ?? `${cookieName(PORT)}=${TOKEN}`;
  if (o.site !== null) headers["sec-fetch-site"] = o.site ?? "same-origin";
  if (o.origin) headers.origin = o.origin;
  return new Request(`http://${o.host ?? HOST}${path}`, { method: o.method ?? "GET", headers });
}

describe("only this computer's own pages, with this launch's key", () => {
  test("a forged Host (DNS rebinding) is refused, even with the cookie", async () => {
    const res = await app.fetch(req("/api/people", { host: `evil.example:${PORT}` }));
    expect(res.status).toBe(403);
    expect((await app.fetch(req("/api/people", { host: "127.0.0.1:80" }))).status).toBe(403);
  });

  test("localhost and [::1] on our port are fine", async () => {
    expect((await app.fetch(req("/api/people", { host: `localhost:${PORT}` }))).status).toBe(200);
    expect((await app.fetch(req("/api/people", { host: `[::1]:${PORT}` }))).status).toBe(200);
  });

  test("requests from another site are refused: by Sec-Fetch-Site, else by Origin", async () => {
    expect((await app.fetch(req("/api/tasks/00000000-0000-0000-0000-000000000000/stop", { method: "POST", site: "cross-site" }))).status).toBe(403);
    expect((await app.fetch(req("/api/people", { site: "same-site" }))).status).toBe(403);
    expect((await app.fetch(req("/api/people", { site: null, origin: "https://evil.example" }))).status).toBe(403);
    expect((await app.fetch(req("/api/people", { site: null, origin: `http://${HOST}` }))).status).toBe(200);
  });

  test("no cookie, or a wrong one, is refused", async () => {
    expect((await app.fetch(req("/api/people", { cookie: null }))).status).toBe(401);
    expect((await app.fetch(req("/api/people", { cookie: `${cookieName(PORT)}=${"b".repeat(48)}` }))).status).toBe(401);
    expect((await app.fetch(req("/", { cookie: null }))).status).toBe(401);
  });

  test("the launch link swaps its token for an HttpOnly, SameSite=Strict cookie, and drops it from the address", async () => {
    const res = await app.fetch(req(`/?token=${TOKEN}`, { cookie: null, site: "none" }));
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe("/");
    expect(res.headers.get("set-cookie")).toBe(`${cookieName(PORT)}=${TOKEN}; HttpOnly; SameSite=Strict; Path=/`);
    expect((await app.fetch(req("/?token=wrong", { cookie: null, site: "none" }))).status).toBe(401);
  });

  test("every response, refusals too, can't be framed, sniffed, cached or leak its address; no CORS headers", async () => {
    for (const res of [await app.fetch(req("/api/people")), await app.fetch(req("/api/people", { host: "evil.example" }))]) {
      expect(res.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
      expect(res.headers.get("content-security-policy")).toContain("script-src 'self'");
      expect(res.headers.get("x-content-type-options")).toBe("nosniff");
      expect(res.headers.get("cache-control")).toBe("no-store");
      expect(res.headers.get("referrer-policy")).toBe("no-referrer");
      expect(res.headers.get("access-control-allow-origin")).toBeNull();
    }
  });

  test("the page and its script are served; the API lists people and their searches", async () => {
    const page = await app.fetch(req("/"));
    expect(page.status).toBe(200);
    expect(await page.text()).toContain('<script type="module" src="/app.js">');
    expect(await (await app.fetch(req("/api/people"))).json()).toMatchObject({ people: [{ id: "sam", searches: [{ id: "ops" }] }] });
    expect((await app.fetch(req("/api/tasks?person=alex"))).status).toBe(404);
  });
});

describe("tasks over an event stream", () => {
  async function read(res: Response): Promise<string> {
    return await res.text();
  }

  test("the stream sends each event with its number, ends with the task, and a reload gets only what it missed", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const { id, done } = startTask(app.store, { person: "sam", search: "ops", kind: "test", title: "A test task" }, async (ctx) => {
      ctx.step("Starting");
      await gate;
      ctx.step("Finishing");
      return { ok: true };
    });
    const stream = app.fetch(req(`/api/tasks/${id}/events`));
    setTimeout(release, 30);
    const res = await stream;
    expect(res.headers.get("content-type")).toContain("text/event-stream");
    const text = await read(res);
    expect(text).toContain('id: 1\nevent: step\ndata: "Starting"');
    expect(text).toContain('id: 3\nevent: end\ndata: {"status":"done"}');
    await done;
    const again = await read(await app.fetch(req(`/api/tasks/${id}/events`, { headers: { "last-event-id": "2" } })));
    expect(again).not.toContain("Starting");
    expect(again).toContain("id: 3\nevent: end");
    expect(await (await app.fetch(req(`/api/tasks/${id}`))).json()).toMatchObject({ task: { status: "done", result: { ok: true } } });
    expect(((await (await app.fetch(req("/api/tasks?person=sam"))).json()) as { tasks: unknown[] }).tasks).toHaveLength(1);
  });

  test("Stop stops a running task", async () => {
    const { id, done } = startTask(app.store, { person: "sam", kind: "test", title: "Slow" }, (ctx) => new Promise((_, reject) => ctx.signal.addEventListener("abort", () => reject(new Error("aborted")))));
    expect(await (await app.fetch(req(`/api/tasks/${id}/stop`, { method: "POST" }))).json()).toEqual({ stopped: true });
    expect((await done).status).toBe("stopped");
  });
});

describe("the server", () => {
  test("listens on 127.0.0.1, prints a link with the key, and moves to a free port when its own is taken", async () => {
    const env = { OJS_ROOT: root, PATH: "" };
    const a = startServer({ env, port: 0 });
    const b = startServer({ env, port: a.port });
    try {
      expect(a.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/\?token=[0-9a-f]{48}$/);
      expect(b.port).not.toBe(a.port);
      // Real requests: the link sets the cookie, and the page then loads with it.
      const first = await fetch(a.url, { redirect: "manual" });
      expect(first.status).toBe(303);
      const cookie = first.headers.get("set-cookie")!.split(";")[0]!;
      expect((await fetch(`http://127.0.0.1:${a.port}/api/health`, { headers: { cookie } })).status).toBe(200);
      expect((await fetch(`http://127.0.0.1:${a.port}/api/health`)).status).toBe(401);
    } finally {
      a.stop();
      b.stop();
    }
  });
});
