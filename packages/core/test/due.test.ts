import { describe, expect, test } from "bun:test";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { addWorkingDays, checkDraft, dueFor, isDue, markSent, noteKnown, parseDraftYaml, recordEvent, tracked, type EvidencePack } from "../src/index.ts";

// Synthetic examples. Not real people or companies.
const dir = () => mkdtemp(join(tmpdir(), "ojs-due-"));
const at = (day: string) => ({ now: new Date(`${day}T12:00:00Z`) });
const kinds = async (d: string, today: string, o: Parameters<typeof dueFor>[1] = {}) =>
  dueFor(await tracked(d), o)
    .filter((x) => isDue(x, today))
    .map((x) => x.kind);

describe("working days", () => {
  test("skip weekends", () => {
    expect(addWorkingDays("2026-11-20", 7)).toBe("2026-12-01"); // a Friday, plus 7
    expect(addWorkingDays("2026-12-05", 1)).toBe("2026-12-07"); // a Saturday, to Monday
  });
});

describe("what's due", () => {
  test("a check-in 7 working days after sending, only with someone to write to; a second, then stop", async () => {
    const d = await dir();
    await markSent(d, { how: "the company's site", versions: {}, at: "2026-11-20" });
    let due = dueFor(await tracked(d));
    expect(due.find((x) => x.kind === "checkin")).toMatchObject({ on: "2026-12-01", nobody: true });
    expect(await kinds(d, "2026-11-30")).toEqual([]);

    await recordEvent(d, { kind: "contact", who: "Sam, the recruiter" }, at("2026-11-21"));
    due = dueFor(await tracked(d));
    expect(due.find((x) => x.kind === "checkin")).toMatchObject({ on: "2026-12-01", to: ["Sam, the recruiter"] });
    expect(due.find((x) => x.kind === "checkin")!.nobody).toBeUndefined();

    await recordEvent(d, { kind: "note-sent", note: "checkin", at: "2026-12-02" }, at("2026-12-02"));
    expect(dueFor(await tracked(d)).find((x) => x.kind === "checkin")?.on).toBe("2026-12-11");
    await recordEvent(d, { kind: "note-sent", note: "checkin", at: "2026-12-11" }, at("2026-12-11"));
    expect(dueFor(await tracked(d)).some((x) => x.kind === "checkin")).toBe(false);
    // Six weeks on, ask: never marked by itself.
    expect(await kinds(d, "2027-01-01")).toEqual(["ask-no-reply"]);
    expect((await tracked(d)).state).toBe("sent");
  });

  test("a stage: a reminder the day before, then how did it go, a thank-you, and a check-in after the promised date", async () => {
    const d = await dir();
    await markSent(d, { how: "email to the recruiter", versions: {}, at: "2026-11-02" });
    await recordEvent(d, { kind: "reply", from: "Sam, the recruiter", at: "2026-11-05" }, at("2026-11-05"));
    await recordEvent(d, { kind: "stage-add", id: "", name: "Panel interview" }, at("2026-11-05"));
    await recordEvent(d, { kind: "stage", id: "panel", status: "booked", on: "2026-11-12T10:00" }, at("2026-11-05"));
    expect(await kinds(d, "2026-11-11")).toEqual(["prepare"]);
    expect(await kinds(d, "2026-11-13")).toEqual(["how-did-it-go"]);

    await recordEvent(d, { kind: "stage", id: "panel", status: "done", heardBy: "2026-11-18", at: "2026-11-12" }, at("2026-11-13"));
    expect(await kinds(d, "2026-11-13")).toEqual(["thanks"]);
    expect(await kinds(d, "2026-11-17")).toEqual([]); // the thank-you's moment has passed
    const checkin = dueFor(await tracked(d)).find((x) => x.kind === "checkin")!;
    expect(checkin).toMatchObject({ on: "2026-11-20", stage: { name: "Panel interview" }, to: ["Sam, the recruiter"] });

    // A check-in sent during the process is about the stage they're waiting on.
    const r = await recordEvent(d, { kind: "note-sent", note: "checkin", at: "2026-11-20" }, at("2026-11-20"));
    expect(r.event).toMatchObject({ stage: "s1" });
    expect(dueFor(r.tracked).some((x) => x.kind === "checkin")).toBe(false);
  });

  test("with no answer date, a week after the stage; a reply since stops it; settings change it", async () => {
    const d = await dir();
    await recordEvent(d, { kind: "stage-add", id: "", name: "Phone screen" }, at("2026-11-02"));
    await recordEvent(d, { kind: "stage", id: "phone", status: "done", at: "2026-11-02" }, at("2026-11-02"));
    expect(dueFor(await tracked(d)).find((x) => x.kind === "checkin")?.on).toBe("2026-11-11");
    expect(dueFor(await tracked(d), { reminders: { afterStage: 3, thanks: false } }).map((x) => [x.kind, x.on])).toEqual([["checkin", "2026-11-05"]]);
    await recordEvent(d, { kind: "reply", at: "2026-11-04" }, at("2026-11-04"));
    expect(dueFor(await tracked(d)).some((x) => x.kind === "checkin")).toBe(false);
  });

  test("an offer's deadline, two days before; nothing once it's ended", async () => {
    const d = await dir();
    await recordEvent(d, { kind: "offer", deadline: "2026-12-12", at: "2026-12-01" }, at("2026-12-01"));
    expect(await kinds(d, "2026-12-10")).toEqual(["offer-deadline"]);
    expect(await kinds(d, "2026-12-13")).toEqual([]);
    await recordEvent(d, { kind: "end", outcome: "accepted", at: "2026-12-05" }, at("2026-12-05"));
    expect(dueFor(await tracked(d))).toEqual([]);
  });

  test("not this time: a check-in left out counts as one of the two, and waiting longer is asked about again later", async () => {
    const d = await dir();
    await markSent(d, { how: "the company's site", versions: {}, at: "2026-11-20" });
    await recordEvent(d, { kind: "contact", who: "Sam" }, at("2026-11-20"));
    const r = await recordEvent(d, { kind: "skip", due: "checkin" }, at("2026-12-01"));
    const next = dueFor(r.tracked).find((x) => x.kind === "checkin")!;
    expect([next.on, next.what.includes("after one check-in")]).toEqual(["2026-12-10", false]);
    await recordEvent(d, { kind: "skip", due: "checkin" }, at("2026-12-10"));
    expect(dueFor(await tracked(d)).some((x) => x.kind === "checkin")).toBe(false);
    expect(await kinds(d, "2027-01-01")).toEqual(["ask-no-reply"]);
    const t = (await recordEvent(d, { kind: "skip", due: "ask-no-reply" }, at("2027-01-01"))).tracked;
    expect(dueFor(t).map((x) => [x.kind, x.on])).toEqual([["ask-no-reply", "2027-02-12"]]);
    // It isn't news: the application is still only sent, and its last activity is the contact they added.
    expect([t.state, t.lastActivity]).toEqual(["sent", "2026-11-20"]);
  });

  test("a stage's reminder and thank-you can be left out; booked again for later, the reminder comes back", async () => {
    const d = await dir();
    await recordEvent(d, { kind: "stage-add", id: "", name: "Panel" }, at("2026-11-02"));
    await recordEvent(d, { kind: "stage", id: "panel", status: "booked", on: "2026-11-12" }, at("2026-11-02"));
    await expect(recordEvent(d, { kind: "skip", due: "prepare" }, at("2026-11-11"))).rejects.toThrow(/which stage/);
    await recordEvent(d, { kind: "skip", due: "prepare", stage: "s1" }, at("2026-11-11"));
    expect(await kinds(d, "2026-11-11")).toEqual([]);
    await recordEvent(d, { kind: "stage", id: "panel", status: "booked", on: "2026-11-19" }, at("2026-11-11"));
    expect(await kinds(d, "2026-11-18")).toEqual(["prepare"]);
    await recordEvent(d, { kind: "stage", id: "panel", status: "done", at: "2026-11-19" }, at("2026-11-19"));
    await recordEvent(d, { kind: "skip", due: "thanks", stage: "s1" }, at("2026-11-19"));
    expect(await kinds(d, "2026-11-19")).toEqual([]);
    await expect(recordEvent(d, { kind: "skip", due: "offer-deadline" as never }, at("2026-11-19"))).rejects.toThrow(/left out/);
  });

  test("a thank-you sent is noted against the last stage", async () => {
    const d = await dir();
    await recordEvent(d, { kind: "plan", source: "told", stages: [{ id: "", name: "Screen" }, { id: "", name: "Panel" }] }, at("2026-11-02"));
    await recordEvent(d, { kind: "stage", id: "screen", status: "passed", at: "2026-11-03" }, at("2026-11-03"));
    const r = await recordEvent(d, { kind: "note-sent", note: "thanks" }, at("2026-11-03"));
    expect(r.event).toMatchObject({ stage: "s1" });
    expect(dueFor(r.tracked).some((x) => x.kind === "thanks")).toBe(false);
    await expect(recordEvent(d, { kind: "contact", who: "  " }, at("2026-11-03"))).rejects.toThrow(/say who/);
  });
});

describe("checking a note", () => {
  const pack = {
    job: { roleId: 1, title: "Backend Engineer", company: "Northwind Labs" },
    facts: { name: "Alex Doe", links: [], roles: [], education: [], certifications: [], languages: [], skills: [], listedSkills: [] },
    entries: [],
    requirements: [],
    gaps: [],
    gates: [],
    choices: { pages: 2, show: {} },
    writingSamples: [],
  } as unknown as EvidencePack;

  test("names and dates code knows pass; others and empty phrases are flagged; it's ready with no claims to check", async () => {
    const d = await dir();
    await recordEvent(d, { kind: "contact", who: "Sam" }, at("2026-11-02"));
    await recordEvent(d, { kind: "stage-add", id: "", name: "Panel interview" }, at("2026-11-02"));
    await recordEvent(d, { kind: "stage", id: "panel", status: "done", at: "2026-11-12" }, at("2026-11-13"));
    const known = noteKnown(await tracked(d));
    const ok = checkDraft(parseDraftYaml(`kind: thanks\nlines:\n  - {text: "Hi Sam, thank you for the panel interview on Thursday 12 November."}\n  - {text: "I enjoyed hearing how Northwind Labs plans its releases."}`), { pack, known });
    expect(ok.findings).toEqual([]);
    const bad = checkDraft(parseDraftYaml(`kind: checkin\nlines:\n  - {text: "Hi Priya, just checking in about the 3 interviews."}`), { pack, known });
    expect(bad.findings.map((f) => f.check).sort()).toEqual(["filler", "known", "known"]);
    expect(bad.blocked).toBe(false);
  });
});
