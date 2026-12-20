import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createEntry, dropLive, evidencePack, type EvidencePack, followUp, forgetSession, type GenerateRequest, keepRedo, lengthMark, type Live, type LLMProvider, loadProfile, markSent, moveLive, nextIn, planPractice, practiceFeedback, practiceRedo, readLive, readSessions, recordEvent, type SavedSession, saveSession, type Session, startLive, type Story, type Tracked, tracked, weakestOf, workOn } from "../src/index.ts";

// Synthetic examples. Not real people or companies.
let root: string;
let app: string;
let pack: EvidencePack;
let t: Tracked;
let shift: string;
let stories: Story[];

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), "ojs-rehearse-"));
  const dir = join(root, "profile");
  await createEntry("role", { employer: "Acme Logistics", positions: [{ title: "Shift Supervisor", start: "2021-03" }] }, dir);
  const file = join(dir, "roles", readdirSync(join(dir, "roles"))[0]!);
  writeFileSync(file, `${readFileSync(file, "utf8").split("\n---\n")[0]}\n---\n\n## Achievements\n- Supervised a night shift of 12 people; missed loads fell from 9 a week to 2. [you]\n`);
  pack = evidencePack(await loadProfile(dir, join(root, "none")), { roleId: 1, title: "Shift Supervisor", company: "Northgate" });
  shift = pack.entries[0]!.id;
  stories = [{ id: "loads", title: "Fewer missed loads", from: [shift], situation: "We missed loads.", action: "I supervised a night shift of 12 people.", result: "Missed loads fell from 9 a week to 2.", shows: [], probes: [], told: [] }];
  app = join(root, "app");
  await markSent(app, { how: "their site", versions: {}, at: "2026-11-02" });
  await recordEvent(app, { kind: "plan", at: "2026-11-05", source: "told", stages: [{ id: "", name: "Call" }, { id: "", name: "Panel" }] });
  await recordEvent(app, { kind: "stage", at: "2026-11-12", id: "s1", status: "done", with: "Priya Nair" });
  await recordEvent(app, { kind: "debrief", at: "2026-11-12", stage: "s1", asked: ["What did Priya miss?", "Why this job?"] });
  t = await tracked(app);
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

function fake(answers: unknown[], prompts: string[] = []): LLMProvider {
  const left = [...answers];
  return {
    id: "fake",
    async generateText(r: GenerateRequest) {
      prompts.push(`${r.system}\n${r.prompt}`);
      if (!left.length) throw new Error("asked once too often");
      return JSON.stringify(left.shift());
    },
  } as unknown as LLMProvider;
}
const q = (text: string) => ({ q: text, kind: "behavioural" as const });
const SAID = "When Priya was away I supervised the night shift and we stopped missing so many loads each week, which was a big help to everyone on the site and to the drivers as well.";
const MARKS = ["answered", "structure", "specifics", "ownership", "result", "relevance"];
const marks = (quote: string | null, level = "present") => MARKS.map((mark) => ({ mark, level, quote }));
const fb = (over: object = {}) => ({ question: 1, marks: marks("I supervised the night shift"), keep: null, fixes: [], outline: null, ...over });
const verdict = (v: string) => ({ claims: [{ line: 1, claim: "c", verdict: v, quote: v === "supported" ? "Supervised a night shift of 12 people" : null, why: null }] });
const liveWith = (answer: string): Live => ({ stage: "s2", started: "2026-11-13T10:00:00Z", style: "neutral", rev: 1, questions: [{ ...q("Tell me about a hard week."), turns: [{ q: "Tell me about a hard week.", answer }], closed: true }] });
const give = (answers: unknown[], prompts?: string[], said = SAID) => practiceFeedback(fake(answers, prompts), liveWith(said), { pack, tracked: t, stories });

describe("a session under way", () => {
  test("one question at a time, two follow-ups at most, kept at every move", async () => {
    let live = await startLive(app, "s2", "neutral", [q("One?"), q("Two?"), q("Three?")]);
    expect(nextIn(live)).toEqual({ do: "answer", question: 0, asked: "One?", followUp: false });
    for (const [answer, more] of [["a", "Why?"], ["b", "And then?"]] as const) {
      live = await moveLive(app, live, { answer });
      expect([nextIn(live).do, await readLive(app, "s2")]).toEqual(["follow-up", live]);
      live = await moveLive(app, live, { followUp: more });
    }
    live = await moveLive(app, live, { answer: "c" });
    expect(nextIn(live)).toMatchObject({ do: "answer", question: 1 });
    live = await moveLive(app, live, "skip");
    live = await moveLive(app, live, { answer: "d" });
    live = await moveLive(app, live, { followUp: null });
    expect([nextIn(live).do, live.rev]).toEqual(["feedback", 9]);
    expect(await readSessions(app)).toEqual([]);
    await dropLive(app, "s2");
    expect(await readLive(app, "s2")).toBeUndefined();
  });

  test("with everything skipped there's nothing to give feedback on", async () => {
    const live = await moveLive(app, await startLive(app, "s2", "neutral", [q("One?")]), "skip");
    expect(nextIn(live).do).toBe("nothing");
    await expect(practiceFeedback(fake([]), live, { pack, tracked: t, stories })).rejects.toThrow("nothing was answered");
    await dropLive(app, "s2");
  });
});

describe("the interviewer", () => {
  test("no interviewer's name goes to the AI, and a question asked before is left out", async () => {
    const prompts: string[] = [];
    const questions = ["Why this job?", "A?", "B?", "C?", "D?", "a?"].map((x) => ({ ...q(x), requirement: "r99" }));
    const got = await planPractice(fake([{ questions }], prompts), { pack, ad: "Run nights.", stage: t.stages[1]!, tracked: t, stories, sessions: [], style: "neutral", count: 5 });
    expect(got).toEqual(["A?", "B?", "C?", "D?"].map(q));
    expect(prompts[0]).not.toMatch(/Priya|Nair/);
    expect(prompts[0]).toContain("What did {{name_1}} miss?");
  });

  test("a follow-up sees only the exchange, and one that repeats is dropped", async () => {
    const live = { ...liveWith(SAID), questions: [{ ...liveWith(SAID).questions[0]!, closed: false }] };
    const prompts: string[] = [];
    expect(await followUp(fake([{ followUp: "What did {{name_1}} say?" }], prompts), live, { pack, tracked: t })).toBe("What did Priya say?");
    expect(prompts[0]).not.toMatch(/Priya|missed loads fell/i);
    expect(await followUp(fake([{ followUp: "Tell me about a hard week" }]), live, { pack, tracked: t })).toBeNull();
  });
});

describe("feedback", () => {
  test("their words come back with the names in, and what isn't their words is left out or called unclear", async () => {
    const prompts: string[] = [];
    const s = await give([fb({ marks: [...marks("When {{name_1}} was away I supervised").slice(0, 5), { mark: "relevance", level: "present", quote: "I doubled the profits" }], keep: { text: "Saying I", quote: "I led the whole company" }, fixes: [{ text: "Give the number", quote: "we stopped missing so many loads" }, { text: "Made up", quote: "nobody said this at all" }] })].map((a) => ({ answers: [a], next: ["Lead with the result"] })), prompts);
    expect(prompts).toHaveLength(1);
    expect(prompts[0]).not.toMatch(/Priya|Nair/);
    const [a] = s.questions;
    expect(a!.marks).toMatchObject({ ownership: { level: "present", quote: "When Priya was away I supervised" }, relevance: { level: "unclear" }, length: { level: "partial" } });
    expect([a!.keep, a!.fixes.map((f) => f.text), s.next]).toEqual([undefined, ["Give the number"], ["Lead with the result"]]);
  });

  test("invented praise is asked for again once, then refused rather than shown", async () => {
    const bad = { answers: [fb({ marks: marks("I was brilliant at everything") })], next: [] };
    const prompts: string[] = [];
    expect((await give([bad, { answers: [fb()], next: [] }], prompts)).questions[0]!.marks.result!.level).toBe("present");
    expect(prompts).toHaveLength(2);
    await expect(give([bad, bad])).rejects.toThrow("didn't hold up");
  });

  test("a shape for an answer says no more than the profile does", async () => {
    const shaped = (text: string, story: string | null = "loads") => ({ answers: [fb({ outline: { text, story, from: [] } })], next: [] });
    const good = "I supervised a night shift of 12 people. Missed loads fell from 9 a week to 2.";
    expect((await give([shaped(good), verdict("supported")])).questions[0]!.outline).toEqual({ text: good, story: "loads", from: [] });
    expect((await give([shaped(good), verdict("unsupported")])).questions[0]!.outline).toBeUndefined();
    expect((await give([shaped("I cut missed loads by 78%.")])).questions[0]!.outline).toBeUndefined();
    expect((await give([shaped(good, "nope")])).questions[0]!.outline).toBeUndefined();
  });

  test("length is counted: too short or far too long is said", () => {
    const of = (n: number, probe = 0) => lengthMark({ answer: "word ".repeat(n), probes: probe ? [{ q: "?", answer: "word ".repeat(probe) }] : [] }).level;
    expect([of(5), of(30), of(30, 40), of(200), of(400), of(500)]).toEqual(["missing", "partial", "present", "present", "partial", "missing"]);
  });

  test("one more go at the weakest, once, kept with the session", async () => {
    const s = await give([{ answers: [fb({ marks: marks(null, "missing") })], next: [] }]);
    expect(weakestOf(s)).toBe(1);
    const saved = await saveSession(app, s, { stage: "s2" });
    const redo = await practiceRedo(fake([{ answers: [fb()], next: [] }]), s, 1, SAID, { pack, tracked: t, stories });
    const { file: _, ...plain } = saved;
    await keepRedo(app, plain, redo);
    const [kept] = await readSessions(app);
    expect(kept!.session.redo).toMatchObject({ of: 1, answer: SAID, marks: { result: { level: "present" } } });
    await expect(practiceRedo(fake([]), kept!.session, 1, SAID, { pack, tracked: t, stories })).rejects.toThrow("already");
    await forgetSession(app, kept!.id);
  });
});

describe("keeping sessions", () => {
  const session = (level: "missing" | "unclear"): Session => ({ style: "neutral", questions: [{ ...q("Q?"), answer: "a", probes: [], fixes: [], marks: { result: { level } } }], readiness: [], next: [] });
  test("after one is deleted, a new one never takes the place of another", async () => {
    for (let i = 0; i < 2; i++) await saveSession(app, session("missing"), { stage: "s2" });
    await forgetSession(app, "s2-1");
    expect((await saveSession(app, session("missing"), { stage: "s2" })).id).toBe("s2-3");
    expect((await readSessions(app)).map((x) => x.id).sort()).toEqual(["s2-2", "s2-3"]);
  });
  test("what couldn't be told isn't something to work on", () => {
    const of = (level: "missing" | "unclear"): SavedSession => ({ id: "x", saved: "", session: session(level) });
    expect([workOn([of("unclear")]).weakest, workOn([of("missing")]).weakest]).toEqual([[], [{ mark: "result", missing: 1 }]]);
  });
});
