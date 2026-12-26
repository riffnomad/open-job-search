import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { carryClaims, type Draft, evidencePack, type EvidencePack, type GenerateRequest, isReady, judgeVersion, latest, type LLMProvider, loadProfile, rewriteLine, saveVersion, uncheckedLines, writeDraft } from "../src/index.ts";
import { createEntry } from "../src/profile/store.ts";
import { writeFileSync, readdirSync, readFileSync } from "node:fs";

// Synthetic examples. Not real people or companies.
let root: string;
let pack: EvidencePack;
let role: string;
const id = (words: string) => pack.entries.find((e) => e.text.includes(words))!.id;

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "ojs-write-"));
  const dir = join(root, "profile");
  await createEntry("role", { employer: "Acme Logistics", positions: [{ title: "Shift Supervisor", start: "2021-03" }] }, dir);
  const file = join(dir, "roles", readdirSync(join(dir, "roles"))[0]!);
  const fm = readFileSync(file, "utf8").split("\n---\n")[0]!;
  writeFileSync(file, `${fm}\n---\n\n## Achievements\n- Supervised a night shift of 12 people. [you]\n- Helped cut picking errors by 20%. [you]\n`);
  pack = evidencePack(await loadProfile(dir, join(root, "none")), { roleId: 1, title: "Shift Supervisor", company: "Northgate" });
  role = pack.entries[0]!.role!;
});
afterAll(() => rm(root, { recursive: true, force: true }));

/** A stand-in AI that gives these answers in turn. */
function fake(answers: unknown[], prompts: string[] = []): LLMProvider {
  const left = [...answers];
  return {
    id: "fake",
    async generateText(r: GenerateRequest) {
      prompts.push(`${r.system}\n${r.prompt}`);
      return JSON.stringify(left.shift());
    },
  } as unknown as LLMProvider;
}

describe("the AI as writer", () => {
  test("a draft that passes is kept as it is; one that's blocked goes back once with what was wrong", async () => {
    const good = { lines: [{ section: "Experience", role, text: "Supervised a night shift of 12 people.", from: [id("night shift")] }] };
    const bad = { lines: [{ section: "Experience", role, text: "Supervised a night shift of 40 people.", from: [id("night shift")] }] };
    const once = await writeDraft(fake([good]), { kind: "cv", pack, adText: "" });
    expect([once.redone, once.check?.blocked]).toEqual([false, false]);

    const prompts: string[] = [];
    const twice = await writeDraft(fake([bad, good], prompts), { kind: "cv", pack, adText: "" });
    expect([twice.redone, twice.check?.blocked, twice.draft?.lines[0]!.text]).toEqual([true, false, "Supervised a night shift of 12 people."]);
    expect(prompts).toHaveLength(2);
    expect(prompts[1]).toContain("40");
    // Never a third: what's still wrong is the person's to settle.
    const still = await writeDraft(fake([bad, bad]), { kind: "cv", pack, adText: "" });
    expect([still.redone, still.check?.blocked]).toEqual([true, true]);
  });

  test("a letter puts their sentence in word for word, or notes they'd rather not", async () => {
    const letter = { lines: [{ section: "Opening", text: "I supervised a night shift of 12 people.", from: [id("night shift")] }, { section: "Closing", text: "I helped cut picking errors by 20%.", from: [id("picking")] }] };
    const own = "My sister drives for you, and she loves it.";
    const mine = await writeDraft(fake([letter, letter]), { kind: "letter", pack, adText: "", letter: { own } });
    expect(mine.draft!.lines[1]).toEqual({ section: "Opening", text: own, from: [], own: true });
    const none = await writeDraft(fake([letter, letter]), { kind: "letter", pack, adText: "" });
    expect(none.draft!.ownSentence).toBe("declined");
    expect(none.check?.blocked).toBe(false);
  });

  test("their reason goes in tidied up, beside what they said; without one, none is let through", async () => {
    const reason = { section: "Body", text: "I live nearby, and nights suit me.", from: ["why_this_company"] };
    const shift = { section: "Opening", text: "I supervised a night shift of 12 people.", from: [id("night shift")] };
    const prompts: string[] = [];
    const said = "i live nearby and nights suit me";
    const r = await writeDraft(fake([{ lines: [shift, reason] }], prompts), { kind: "letter", pack, adText: "", letter: { why: said } });
    expect(r.draft!.lines[1]).toEqual({ section: "Body", text: reason.text, from: [], own: true, said });
    expect([r.draft!.ownSentence, r.check?.blocked]).toEqual([undefined, false]);
    expect(prompts[0]).toContain(`<why_this_company>\n${said}`);
    // Mixed with their experience, it's checked like any other line.
    const mixed = await writeDraft(fake([{ lines: [{ ...shift, from: ["why_this_company", id("night shift")] }] }]), { kind: "letter", pack, adText: "", letter: { why: said } });
    expect(mixed.draft!.lines[0]).toEqual(shift);
    // They gave none: a made-up one is blocked, and asked for again without it.
    const again: string[] = [];
    const none = await writeDraft(fake([{ lines: [shift, reason] }, { lines: [shift] }], again), { kind: "letter", pack, adText: "" });
    expect([none.redone, none.check?.blocked, none.draft!.lines.length]).toEqual([true, false, 1]);
    // A second try is shown their reason as it was.
    const wrong = { ...shift, text: "I supervised a night shift of 40 people." };
    const twice: string[] = [];
    await writeDraft(fake([{ lines: [wrong, reason] }, { lines: [shift, reason] }], twice), { kind: "letter", pack, adText: "", letter: { why: said } });
    expect(twice[1]).toContain('"from":["why_this_company"]');
  });

  test("a question the profile can't answer is left to them", async () => {
    const r = await writeDraft(fake([{ answers: [{ question: "q1", text: "I supervised a night shift of 12 people.", from: [id("night shift")], needs: null }, { question: "q2", text: null, from: [], needs: "why you want this" }] }]), {
      kind: "answers",
      pack,
      adText: "",
      questions: [{ id: "q1", label: "Tell us about a team you ran", limit: 300 }, { id: "q2", label: "Why us?" }],
    });
    expect(r.draft!.lines).toEqual([{ section: "Tell us about a team you ran", text: "I supervised a night shift of 12 people.", from: [id("night shift")], limit: 300 }]);
    expect(r.needs).toEqual([{ question: "Why us?", needs: "why you want this" }]);
  });

  test("a rewrite changes one line and keeps its place", async () => {
    const draft: Draft = { kind: "cv", lines: [{ section: "Experience", role, text: "A", from: [id("night shift")] }, { section: "Experience", role, text: "B", from: [id("picking")] }] };
    const d = await rewriteLine(fake([{ text: "Helped cut errors.", from: [id("picking")] }]), { draft, line: 1, ask: "shorter", pack, adText: "" });
    expect(d.lines[0]).toEqual(draft.lines[0]!);
    expect(d.lines[1]).toEqual({ section: "Experience", role, text: "Helped cut errors.", from: [id("picking")] });
  });
});

describe("checking a version's claims", () => {
  const draft = (): Draft => ({ kind: "cv", lines: [{ section: "Experience", role, text: "Supervised a night shift of 12 people.", from: [id("night shift")] }, { section: "Experience", role, text: "Helped cut picking errors by 20%.", from: [id("picking")] }] });
  const yes = (line: number, quote: string) => ({ line, claim: "c", verdict: "supported", quote, why: null });

  test("what's done is kept when it fails part way; the next check does only the rest; a changed line is checked again", async () => {
    const dir = join(root, "app");
    const v = await saveVersion(dir, { kind: "cv", roleId: 1, by: "fake", draft: draft(), findings: [] });
    // It answers for the first line only, then fails when asked about the other.
    const broken = { id: "fake", calls: 0, async generateText() { if (++this.calls > 1) throw new Error("out of credit"); return JSON.stringify({ claims: [yes(1, "night shift of 12 people")] }); } };
    await expect(judgeVersion(broken as unknown as LLMProvider, dir, v, pack)).rejects.toThrow();
    const part = (await latest(dir, "cv"))!;
    expect([isReady(part), uncheckedLines(part)]).toEqual([false, [1]]);

    const prompts: string[] = [];
    const done = await judgeVersion(fake([{ claims: [yes(2, "cut picking errors by 20%")] }], prompts), dir, part, pack);
    expect([isReady(done), prompts.length]).toEqual([true, 1]);
    expect(prompts[0]).not.toContain("night shift");

    const d = draft();
    const changed: Draft = { ...d, lines: [d.lines[1]!, { ...d.lines[0]!, text: "Ran a night shift of 12 people." }] };
    const claims = carryClaims(done, changed)!;
    expect(claims.map((c) => c.line)).toEqual([0]);
    expect(uncheckedLines({ draft: changed, claims })).toEqual([1]);
  });

  test("a line whose profile entries have gone isn't left waiting for ever", async () => {
    const dir = join(root, "gone");
    const d = draft();
    const v = await saveVersion(dir, { kind: "cv", roleId: 1, by: "fake", draft: { ...d, lines: [{ ...d.lines[0]!, from: ["gone#000000"] }] }, findings: [] });
    const r = await judgeVersion(fake([]), dir, v, pack);
    expect(r.claims?.[0]?.verdict).toBe("unsupported");
  });
});
