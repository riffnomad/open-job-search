import { describe, expect, test } from "bun:test";
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { findStage, markSent, parseDay, parsePlan, readTrack, recordEvent, tracked, trackState, trackText, undoTrack } from "../src/index.ts";

// Synthetic examples. Not real people or companies.
const NOW = new Date("2026-12-05T12:00:00Z");
const dir = () => mkdtemp(join(tmpdir(), "ojs-track-"));
const rec = (d: string, e: Parameters<typeof recordEvent>[1]) => recordEvent(d, e, { now: NOW });

describe("parseDay", () => {
  test("takes dates, a time for bookings, and today or yesterday", () => {
    expect(parseDay("2026-12-01", { what: "--on", now: NOW })).toBe("2026-12-01");
    expect(parseDay("2026-12-10T15:00", { what: "--on", time: true, now: NOW })).toBe("2026-12-10T15:00");
    expect(parseDay("yesterday", { what: "--on", now: NOW })).toBe("2026-12-04");
  });
  test("refuses vague and impossible dates, and a time where none is wanted", () => {
    expect(() => parseDay("last week", { what: "--on", now: NOW })).toThrow(/ask which day/);
    expect(() => parseDay("2026-02-30", { what: "--on", now: NOW })).toThrow(/isn't a real date/);
    expect(() => parseDay("2026-12-10T15:00", { what: "--on", now: NOW })).toThrow();
  });
});

describe("parsePlan", () => {
  test("names in order, with an optional type", () => {
    expect(parsePlan('["Call with the recruiter", {name: "Panel", type: interview}]')).toEqual([{ name: "Call with the recruiter" }, { name: "Panel", type: "interview" }]);
  });
  test("refuses a type that isn't on the list, and an empty plan", () => {
    expect(() => parsePlan("[{name: Panel, type: vibe}]")).toThrow(/type is one of/);
    expect(() => parsePlan("[]")).toThrow(/list of stages/);
  });
});

describe("tracking an application", () => {
  test("nothing yet is drafting; sent is sent", async () => {
    const d = await dir();
    expect((await tracked(d)).state).toBe("drafting");
    await markSent(d, { how: "the company's site", versions: {}, at: "2026-11-20" });
    const t = await tracked(d);
    expect(t.state).toBe("sent");
    expect(trackText(t)[0]).toBe("Sent 2026-11-20 (the company's site), no reply yet.");
  });

  test("the whole plan up front, a round added, one skipped, then an offer", async () => {
    const d = await dir();
    await markSent(d, { how: "email to the recruiter", versions: {}, at: "2026-11-20" });
    await rec(d, { kind: "reply", at: "2026-11-28", from: "the recruiter" });
    const plan = await rec(d, { kind: "plan", at: "2026-11-28", source: "told", stages: parsePlan('[{name: "Call with the recruiter", type: screen}, "Technical interview", {name: "Final with the CTO", type: final}]').map((s) => ({ id: "", ...s })) });
    expect(plan.tracked.stages.map((s) => [s.id, s.name, s.status, s.planned])).toEqual([
      ["s1", "Call with the recruiter", "planned", true],
      ["s2", "Technical interview", "planned", true],
      ["s3", "Final with the CTO", "planned", true],
    ]);
    expect(plan.tracked.next?.name).toBe("Call with the recruiter");

    await rec(d, { kind: "stage", id: "recruiter", status: "booked", on: "2026-12-02T15:00", format: "video" });
    await rec(d, { kind: "stage", at: "2026-12-02", id: "1", status: "done", heardBy: "2026-12-05" });
    const added = await rec(d, { kind: "stage-add", id: "", name: "Take-home task", type: "assessment", after: "s1" });
    expect(added.hints.join()).toMatch(/added a round/);
    expect(added.tracked.stages.map((s) => s.name)).toEqual(["Call with the recruiter", "Take-home task", "Technical interview", "Final with the CTO"]);
    expect(added.tracked.stages[1]).toMatchObject({ id: "s4", addedLater: true, planned: false });

    await rec(d, { kind: "stage", id: "take-home", status: "skipped", note: "they waived it" });
    await rec(d, { kind: "stage", at: "2026-12-04", id: "technical", status: "passed" });
    const offer = await rec(d, { kind: "offer", deadline: "2026-12-12" });
    expect(offer.tracked.state).toBe("offer");
    expect(offer.tracked.next?.name).toBe("Final with the CTO");
    expect(offer.tracked.stages[0]!.history.map((h) => h.change)).toEqual(["planned", "booked for 2026-12-02 15:00", "done"]);
  });

  test("one stage at a time, with no plan given", async () => {
    const d = await dir();
    const a = await rec(d, { kind: "stage-add", at: "2026-12-01", id: "", name: "Phone screen" });
    expect(a.hints).toEqual([]);
    expect(a.tracked.state).toBe("in-process");
    expect(a.tracked.planGiven).toBe(false);
    await rec(d, { kind: "stage", at: "2026-12-03", id: "phone", status: "passed" });
    const b = await rec(d, { kind: "stage-add", id: "", name: "Panel interview" });
    expect(b.tracked.stages.map((s) => [s.name, s.addedLater])).toEqual([["Phone screen", false], ["Panel interview", false]]);
  });

  test("a plan given after a stage keeps the stage and adds the rest", async () => {
    const d = await dir();
    await rec(d, { kind: "stage-add", id: "", name: "Phone screen" });
    const p = await rec(d, { kind: "plan", source: "told", stages: [{ id: "", name: "phone screen" }, { id: "", name: "Panel" }] });
    expect(p.tracked.stages.map((s) => [s.id, s.name])).toEqual([["s1", "Phone screen"], ["s2", "Panel"]]);
    expect(p.hints.join()).toMatch(/already there/);
  });

  test("rename and move keep the stage's history", async () => {
    const d = await dir();
    await rec(d, { kind: "plan", source: "told", stages: [{ id: "", name: "Screen" }, { id: "", name: "Panel" }] });
    await rec(d, { kind: "stage-edit", id: "panel", name: "Panel with the team" });
    const m = await rec(d, { kind: "stage-move", id: "s2", after: null });
    expect(m.tracked.stages.map((s) => s.name)).toEqual(["Panel with the team", "Screen"]);
    expect(m.tracked.stages[0]!.history.map((h) => h.change)).toEqual(["planned", 'renamed from "Panel"', "moved to the start"]);
  });

  test("a stage can't be done before its date, and a booking needs one", async () => {
    const d = await dir();
    await rec(d, { kind: "stage-add", id: "", name: "Panel" });
    await expect(rec(d, { kind: "stage", id: "panel", status: "booked" })).rejects.toThrow(/needs its date/);
    await rec(d, { kind: "stage", id: "panel", status: "booked", on: "2026-12-20" });
    await expect(rec(d, { kind: "stage", id: "panel", status: "done" })).rejects.toThrow(/can't be done yet/);
    await expect(rec(d, { kind: "reply", at: "2026-12-06" })).rejects.toThrow(/hasn't happened yet/);
  });

  test("stages are found by id, place or part of a name, and ambiguity is an error", async () => {
    const d = await dir();
    const { tracked: t } = await rec(d, { kind: "plan", source: "told", stages: [{ id: "", name: "Phone screen" }, { id: "", name: "Panel interview" }] });
    expect(findStage(t, "s2").name).toBe("Panel interview");
    expect(findStage(t, "1").name).toBe("Phone screen");
    expect(findStage(t, "PANEL").name).toBe("Panel interview");
    expect(() => findStage(t, "e")).toThrow(/say which/);
    expect(() => findStage(t, "final")).toThrow(/Stages: 1. Phone screen/);
  });

  test("only the person ends it; nothing more until it's reopened", async () => {
    const d = await dir();
    await markSent(d, { how: "the company's site", versions: {}, at: "2026-11-01" });
    const nr = await rec(d, { kind: "stage", id: "x", status: "done" }).catch((e: Error) => e.message);
    expect(nr).toMatch(/no stage "x"/);
    const n = await rec(d, { kind: "stage-add", id: "", name: "Screen" });
    await rec(d, { kind: "stage", id: "screen", status: "not-passed" }).then((r) => expect(r.hints.join()).toMatch(/only when they say so/));
    expect((await tracked(d)).state).toBe("in-process");
    expect(n.tracked.ended).toBeUndefined();
    const e = await rec(d, { kind: "end", outcome: "rejected", reason: "went with someone more senior" });
    expect(e.tracked.state).toBe("ended");
    expect(e.tracked.next).toBeUndefined();
    await expect(rec(d, { kind: "reply" })).rejects.toThrow(/reopen it first/);
    await rec(d, { kind: "note", text: "asked for feedback" });
    const r = await rec(d, { kind: "reopen" });
    expect(r.tracked.state).toBe("in-process");
  });

  test("accepting with no offer recorded says so", async () => {
    const d = await dir();
    const r = await rec(d, { kind: "end", outcome: "accepted" });
    expect(r.hints.join()).toMatch(/no offer recorded/);
  });

  test("undo previews, then takes back the last event only", async () => {
    const d = await dir();
    await markSent(d, { how: "the company's site", versions: {}, at: "2026-11-01" });
    await rec(d, { kind: "reply", at: "2026-11-10" });
    await rec(d, { kind: "end", outcome: "withdrew" });
    const preview = await undoTrack(d);
    expect(preview).toMatchObject({ done: false, event: { kind: "end" } });
    expect((await readTrack(d)).length).toBe(2);
    const done = await undoTrack(d, { yes: true });
    expect(done.tracked.state).toBe("in-process");
    expect((await readTrack(d)).map((e) => e.kind)).toEqual(["reply"]);
    expect(JSON.parse(await readFile(join(d, "sent.json"), "utf8")).length).toBe(1);
  });

  test("stage ids are never reused", () => {
    const t = trackState(
      [
        { kind: "stage-add", at: "2026-12-01", recorded: "", id: "s1", name: "A" },
        { kind: "stage", at: "2026-12-01", recorded: "", id: "s1", status: "cancelled" },
      ],
      [],
    );
    expect(t.stages[0]!.status).toBe("cancelled");
    expect(t.next).toBeUndefined();
  });
});
