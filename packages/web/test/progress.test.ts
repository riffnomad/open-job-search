import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { addApplication, addDays, applicationDir, companySighting, type Job, markSent, openStore, recordEvent, saveJobs, today } from "@ojs/core";
import { createApp } from "../src/app.ts";
import { cookieName } from "../src/guard.ts";

// Made-up people and companies only.
const PORT = 4799;
const TOKEN = "f".repeat(48);
const HOST = `127.0.0.1:${PORT}`;
let root: string;
let app: ReturnType<typeof createApp>;

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), "ojs-web-progress-"));
  const person = join(root, "data", "sam");
  for (const s of ["ops", "new", "empty"]) {
    mkdirSync(join(person, "searches", s), { recursive: true });
    writeFileSync(join(person, "searches", s, "search.yaml"), `name: ${s}\ntargetRoles: [Shift lead]\n`);
  }
  writeFileSync(join(person, "person.json"), JSON.stringify({ name: "Sam" }));
  const env = { OJS_ROOT: root, PATH: process.env.PATH };
  const store = openStore(join(root, "data", "jobs.db"));
  const at = new Date().toISOString();
  // Twelve found on a board and sent without a letter: one no, the rest silent. Twelve added by hand, half with an offer.
  for (let i = 0; i < 12; i++) {
    const job: Job = { id: `greenhouse:co${i}:1`, source: "greenhouse", board: `co${i}`, company: `Northgate ${i}`, title: "Shift Lead", locations: ["Leeds"], url: `https://example.com/${i}`, pay: [], description: "Run the shift." };
    const id = saveJobs(store, [job], { seenAt: at, sighting: (j) => companySighting(j, at), search: { person: "sam", search: "ops" } }).byJob.get(job.id)!.roleId;
    const dir = applicationDir(person, "ops", id, job.company);
    await markSent(dir, { how: "their site", versions: {}, at: addDays(today(), -40) });
    if (i === 0) await recordEvent(dir, { kind: "end", outcome: "rejected", at: addDays(today(), -30) });
  }
  for (let i = 0; i < 12; i++) {
    const r = await addApplication(store, { env, person: "sam", search: "ops" }, { company: `Quillmere ${i}`, title: "Site Lead", sent: addDays(today(), -40), how: "email" });
    if (i < 6) await recordEvent(applicationDir(person, "ops", r.roleId, `Quillmere ${i}`), { kind: "offer", at: addDays(today(), -20) });
  }
  await addApplication(store, { env, person: "sam", search: "ops" }, { company: "Fennick", title: "Night Lead", sent: today(), how: "email" });
  await addApplication(store, { env, person: "sam", search: "new" }, { company: "Fennick", title: "Night Lead", sent: today(), how: "email" });
  store.close();
  app = createApp({ env, port: PORT, token: TOKEN, pollMs: 10 });
});
afterAll(() => {
  app.close();
  rmSync(root, { recursive: true, force: true });
});

function call(path: string, body?: unknown): Promise<Response> {
  const headers: Record<string, string> = { host: HOST, cookie: `${cookieName(PORT)}=${TOKEN}`, "sec-fetch-site": "same-origin", ...(body !== undefined ? { "content-type": "application/json" } : {}) };
  return app.fetch(new Request(`http://${HOST}${path}`, { method: body !== undefined ? "POST" : "GET", headers, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) }));
}
const view = async (search = "ops") => (await (await call(`/api/progress?person=sam&search=${search}`)).json()) as Record<string, any>;
const answer = (more: object) => call("/api/progress/answer", { person: "sam", search: "ops", ...more });

describe("how it's going", () => {
  test("every count matches the applications listed behind it", async () => {
    const v = await view();
    expect(v.stats).toMatchObject({ sent: 25, tooNew: 1, waiting: 17, counted: { sent: 24, heard: 7, offer: 6, forward: 6 }, ended: { rejected: 1 } });
    const counted = v.applications.filter((a: any) => a.counted);
    expect(v.applications).toHaveLength(25);
    expect(counted).toHaveLength(24);
    expect(counted.filter((a: any) => a.heard)).toHaveLength(7);
    expect(counted.filter((a: any) => !a.heard && !a.outcome)).toHaveLength(17);
    for (const key of ["band", "source", "way", "letter"])
      for (const [k, t] of Object.entries<any>(v.stats.by[key])) {
        const behind = counted.filter((a: any) => a.groups[key] === k);
        expect([key, k, behind.length, behind.filter((a: any) => a.stage || a.offer).length]).toEqual([key, k, t.sent, t.forward]);
      }
    expect(v.places).toEqual({ greenhouse: "Greenhouse" });
  });

  test("nothing sent, and all too new: no counts to read into, and no question", async () => {
    expect(await view("empty")).toMatchObject({ stats: { sent: 0 }, applications: [] });
    const v = await view("new");
    expect(v.stats).toMatchObject({ sent: 1, tooNew: 1, counted: { sent: 0 } });
    expect(v.ask).toBeUndefined();
  });

  test("one question; an answer to counts they didn't see is refused; once answered it's gone", async () => {
    const { ask } = await view();
    expect(ask).toEqual({ id: "source-greenhouse", based: 24 });
    expect((await answer({ ...ask, answer: "maybe" })).status).toBe(400);
    const stale = await answer({ ...ask, based: 20, answer: "kept" });
    expect([stale.status, ((await stale.json()) as any).stale]).toEqual([409, true]);
    expect((await view()).ask).toEqual(ask);
    expect((await answer({ ...ask, answer: "kept" })).status).toBe(200);
    expect((await view()).ask).toBeUndefined();
    expect((await answer({ ...ask, answer: "kept" })).status).toBe(409);
  });

  test("it needs a search", async () => {
    expect((await call("/api/progress?person=sam")).status).toBe(400);
  });
});
