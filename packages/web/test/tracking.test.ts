import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { addDays, applicationDir, personDir, recordEvent, today } from "@ojs/core";
import { createApp } from "../src/app.ts";
import { ago as agoSays, dueSays, eventSays, type TrackEvent } from "../src/client/words.ts";
import { cookieName } from "../src/guard.ts";

// Synthetic examples. Not real people or companies.
const PORT = 4319;
const TOKEN = "e".repeat(48);
const HOST = `127.0.0.1:${PORT}`;
const ago = (n: number) => addDays(today(), -n);
const who = { person: "sam", search: "ops" };
const q = "person=sam&search=ops";
let root: string;
let app: ReturnType<typeof createApp>;
let id: number;

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), "ojs-tracking-"));
  const search = join(root, "data", "sam", "searches", "ops");
  mkdirSync(search, { recursive: true });
  writeFileSync(join(root, "data", "sam", "person.json"), JSON.stringify({ name: "Sam" }));
  writeFileSync(join(search, "search.yaml"), "name: ops\ntargetRoles: [Shift lead]\n");
  app = createApp({ env: { OJS_ROOT: root, PATH: process.env.PATH }, port: PORT, token: TOKEN });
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
const followUps = () => json(call(`/api/follow-ups?${q}`));
/** Records one thing on top of what's there now. */
const say = async (event: Record<string, unknown>, path = "track") => call(`/api/applications/${id}/${path}`, { ...who, seen: (await view()).seen, event });
const ok = async (event: Record<string, unknown>) => {
  const r = await say(event);
  const body = await json(r);
  expect(r.status, JSON.stringify(body)).toBe(200);
  return body;
};
const nowKinds = (v: Record<string, any>) => v.due.filter((d: { now: boolean }) => d.now).map((d: { kind: string }) => d.kind);

describe("keeping track in the web app", () => {
  test("an application sent elsewhere is added with its day, once", async () => {
    const add = (o: Record<string, unknown>) => call("/api/applications/add", { ...who, company: "Northgate", title: "Shift Supervisor", sent: ago(20), ...o });
    expect((await add({ sent: addDays(today(), 1) })).status).toBe(400);
    expect((await add({ sent: "2026-02-30" })).status).toBe(400);
    expect((await add({ company: " " })).status).toBe(400);
    expect((await add({ link: "javascript:alert(1)" })).status).toBe(422);
    expect((await json(call(`/api/applications?${q}`))).applications).toEqual([]);
    id = (await json(add({}))).roleId;
    expect((await add({})).status).toBe(422);
    const l = (await json(call(`/api/applications?${q}`))).applications;
    expect(l).toHaveLength(1);
    expect(l[0]).toMatchObject({ roleId: id, company: "Northgate", state: "sent", sent: { at: ago(20) } });
    expect((await view()).state).toBe("sent");
  });

  test("a check-in is due; with someone to write to it can be left for this time, and taken back", async () => {
    expect((await followUps()).items[0]).toMatchObject({ roleId: id, kind: "checkin", now: true, nobody: true });
    await ok({ kind: "contact", who: "Alex, the recruiter" });
    expect((await followUps()).items[0]).toMatchObject({ kind: "checkin", to: ["Alex, the recruiter"], seen: 1 });
    expect(nowKinds(await ok({ kind: "skip", due: "checkin" }))).toEqual([]);
    const back = await json(say({}, "track/undo"));
    expect([back.seen, nowKinds(back)]).toEqual([1, ["checkin"]]);
  });

  test("the list says what's due now and how much is recorded, so a card can record on top of it", async () => {
    const card = async () => (await json(call(`/api/applications?${q}`))).applications[0];
    const before = await card();
    expect(before).toMatchObject({ state: "sent", seen: 1, due: { kind: "checkin", now: true } });
    const reply = await call(`/api/applications/${id}/track`, { ...who, seen: before.seen, event: { kind: "reply", at: today() } });
    expect(reply.status).toBe(200);
    const after = await card();
    expect([after.state, after.seen, after.due]).toEqual(["in-process", 2, undefined]);
    // What the old card knew is out of date now.
    expect((await call(`/api/applications/${id}/track`, { ...who, seen: before.seen, event: { kind: "reply" } })).status).toBe(409);
    const deadline = addDays(today(), 9);
    await ok({ kind: "offer", deadline });
    expect(await card()).toMatchObject({ state: "offer", deadline });
    for (let i = 0; i < 2; i++) expect((await say({}, "track/undo")).status).toBe(200);
    expect(await card()).toEqual(before);
  });

  test("the agent recording something meanwhile isn't written over", async () => {
    const { seen } = await view();
    const dir = applicationDir(personDir({ OJS_ROOT: root }, "sam"), "ops", id, "Northgate");
    await recordEvent(dir, { kind: "note", text: "from the terminal" });
    const r = await call(`/api/applications/${id}/track`, { ...who, seen, event: { kind: "reply" } });
    expect([r.status, (await json(r)).stale]).toEqual([409, true]);
    expect((await call(`/api/applications/${id}/track/undo`, { ...who, seen })).status).toBe(409);
  });

  test("stages: several at once, one booked as it's added, moved, done, then through", async () => {
    let v = await ok({ kind: "plan", stages: ["Call with the recruiter", "Final"], at: ago(10) });
    expect([v.state, v.stages.map((s: { name: string }) => s.name)]).toEqual(["in-process", ["Call with the recruiter", "Final"]]);
    v = await ok({ kind: "stage-add", name: "Team interview", type: "interview", on: `${addDays(today(), 1)}T10:00`, format: "video" });
    expect(v.stages[2]).toMatchObject({ name: "Team interview", status: "booked", format: "video", addedLater: true });
    expect(v.due.find((d: { kind: string }) => d.kind === "prepare")).toMatchObject({ now: true, at: `${addDays(today(), 1)}T10:00` });
    const team = v.stages[2].id as string;
    v = await ok({ kind: "stage-move", id: team, after: v.stages[0].id });
    expect(v.stages.map((s: { name: string }) => s.name)).toEqual(["Call with the recruiter", "Team interview", "Final"]);
    // Not before its day, and the reason is said without a command.
    const early = await say({ kind: "stage", id: team, status: "done" });
    expect([early.status, (await json(early)).error]).toEqual([422, expect.stringContaining("can't be done yet")]);
    const call1 = v.stages[0].id as string;
    v = await ok({ kind: "stage", id: call1, status: "done", at: today(), heardBy: addDays(today(), 3) });
    expect(nowKinds(v).sort()).toEqual(["prepare", "thanks"]);
    v = await ok({ kind: "skip", due: "thanks", stage: call1 });
    v = await ok({ kind: "note-sent", note: "checkin", stage: call1 });
    v = await ok({ kind: "stage", id: call1, status: "passed" });
    expect([v.stages[0].status, nowKinds(v)]).toEqual(["passed", ["prepare"]]);
  });

  test("what can't be right is refused, with nothing kept and no commands in the words", async () => {
    const before = (await view()).seen;
    const bad: Record<string, unknown>[] = [
      {},
      { kind: "plan", stages: [] },
      { kind: "plan", stages: ["Same", "same"] },
      { kind: "stage-add", name: "Later", on: "2026-13-01" },
      { kind: "stage-add", name: "Final" },
      { kind: "stage", id: "s99", status: "done" },
      { kind: "stage", id: "s1", status: "booked" },
      { kind: "reply", at: addDays(today(), 1) },
      { kind: "end", outcome: "ghosted" },
      { kind: "skip", due: "offer-deadline" },
      { kind: "debrief", stage: "s1" },
    ];
    for (const event of bad) {
      const r = await say(event);
      expect([400, 422], JSON.stringify(event)).toContain(r.status);
      expect((await json(r)).error).not.toMatch(/ojs|--/);
    }
    expect((await view()).seen).toBe(before);
    expect((await call(`/api/applications/99999/track?${q}`)).status).toBe(404);
  });

  test("an offer, then an end only on their word; nothing's due after, until it starts again", async () => {
    let v = await ok({ kind: "offer", deadline: addDays(today(), 1) });
    expect([v.state, nowKinds(v)]).toEqual(["offer", expect.arrayContaining(["offer-deadline"])]);
    v = await ok({ kind: "end", outcome: "declined", reason: "too far" });
    expect([v.state, v.due, v.ended.outcome]).toEqual(["ended", [], "declined"]);
    expect((await json(call(`/api/applications?${q}`))).applications[0]).toMatchObject({ state: "ended", outcome: "declined" });
    expect((await followUps()).open).toBe(0);
    expect((await say({ kind: "reply" })).status).toBe(422);
    expect((await ok({ kind: "reopen" })).state).toBe("in-process");
  });
});

describe("the words", () => {
  test("speak to the person, with days said in full", () => {
    expect(dueSays({ kind: "prepare", on: "2026-12-23", until: "2026-12-24", at: "2026-12-24T10:00", stage: { id: "s1", name: "Panel" }, to: [] })).toContain("24 December");
    expect(dueSays({ kind: "ask-no-reply", on: "2026-12-20", to: [] })).toContain("Silence isn't a no");
    const stages = [{ id: "s1", name: "Panel" }];
    const events: TrackEvent[] = [
      { kind: "reply", at: "2026-12-01", from: "Alex" },
      { kind: "stage", at: "2026-12-01", id: "s1", status: "booked", on: "2026-12-24T10:00" },
      { kind: "end", at: "2026-12-01", outcome: "rejected" },
      { kind: "skip", at: "2026-12-01", due: "checkin" },
    ];
    expect(events.map((e) => eventSays(e, stages))).toEqual(["They replied (Alex)", expect.stringMatching(/^“Panel”: booked for Thursday,? 24 December.*10:00$/), "They said no", "You chose not to send a check-in this time"]);
  });
});

test("how long ago a day was", () => {
  const now = new Date(2026, 9, 26, 9);
  expect(["2026-10-26", "2026-10-25", "2026-10-14", "2026-10-27"].map((d) => agoSays(d, now))).toEqual(["today", "yesterday", "12 days ago", "today"]);
  expect(agoSays(new Date(2026, 9, 25, 23, 30).toISOString(), now)).toBe("yesterday");
});
