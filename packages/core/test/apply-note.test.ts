import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkDraft, type Draft, evidencePack, type EvidencePack, type GenerateRequest, type LLMProvider, loadProfile, markSent, noteContext, noteKnown, recordEvent, rewriteNoteLine, type Tracked, tracked, writeNote } from "../src/index.ts";
import { createEntry } from "../src/profile/store.ts";

// Synthetic examples. Not real people or companies.
let root: string;
let pack: EvidencePack;
let t: Tracked;

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), "ojs-note-"));
  const dir = join(root, "profile");
  await createEntry("role", { employer: "Acme Logistics", positions: [{ title: "Shift Supervisor", start: "2021-03" }] }, dir);
  const file = join(dir, "roles", readdirSync(join(dir, "roles"))[0]!);
  writeFileSync(file, `${readFileSync(file, "utf8").split("\n---\n")[0]}\n---\n\n## Achievements\n- Supervised a night shift of 12 people. [you]\n`);
  pack = evidencePack(await loadProfile(dir, join(root, "none")), { roleId: 1, title: "Shift Supervisor", company: "Northgate" });
  const app = join(root, "app");
  await markSent(app, { how: "their site", versions: {}, at: "2026-11-02" });
  await recordEvent(app, { kind: "plan", at: "2026-11-05", source: "told", stages: [{ id: "", name: "Panel" }] });
  await recordEvent(app, { kind: "stage", at: "2026-11-12", id: "s1", status: "done", heardBy: "2026-11-19" });
  await recordEvent(app, { kind: "note", at: "2026-11-12", text: "the manager seemed tired" });
  t = await tracked(app);
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

function fake(answers: unknown[], prompts: string[] = []): LLMProvider {
  const left = [...answers];
  return {
    id: "fake",
    async generateText(r: GenerateRequest) {
      prompts.push(`${r.system}\n${r.prompt}`);
      return JSON.stringify({ unanswered: ["what you earn now"], ...(left.shift() as object) });
    },
  } as unknown as LLMProvider;
}
const check = async (d: Draft) => checkDraft(d, { pack, known: [...noteKnown(t), ...Object.values(d.given ?? {}).map(String)] });
const line = (text: string, from: string[] = []) => ({ text, from });

describe("the AI as the writer of a note", () => {
  test("it's shown what's recorded, days with their weekday, and never their private notes", () => {
    const c = noteContext({ kind: "checkin", pack, tracked: t, given: { stage: "s1", to: "Priya" } });
    expect(c).toContain("Applied: Monday 2 November 2026");
    expect(c).toContain("answer by Thursday 19 November 2026");
    expect(c).toContain("Writing to: Priya");
    expect(c).not.toContain("tired");
  });

  test("a name nobody gave goes back once; one they gave is known", async () => {
    const prompts: string[] = [];
    const bad = { lines: [line("Hi Priya,"), line("Thank you for the panel. I liked hearing from Marcus.")] };
    const good = { lines: [line("Hi Priya,"), line("Thank you for the panel. I liked hearing how you plan the Leeds depot.")] };
    const given = { stage: "s1", to: "Priya", told: "how they plan the Leeds depot" };
    const r = await writeNote(fake([bad, good], prompts), { kind: "thanks", pack, tracked: t, given, check });
    expect([r.redone, r.check.findings, r.draft.given]).toEqual([true, [], given]);
    expect(prompts).toHaveLength(2);
    expect(prompts[1]).toContain('"Marcus"');
    const once = await writeNote(fake([good]), { kind: "thanks", pack, tracked: t, given, check });
    expect(once.redone).toBe(false);
  });

  test("what they've done needs an entry behind it; a first try that's better is kept", async () => {
    const id = pack.entries[0]!.id;
    const bare = { lines: [line("I supervised a night shift of 12 people.")] };
    const cited = { lines: [line("I supervised a night shift of 12 people.", [id])] };
    const r = await writeNote(fake([bare, cited]), { kind: "reply", pack, tracked: t, given: { told: "my experience of nights" }, check });
    expect([r.redone, r.check.findings, r.draft.lines[0]!.from, r.unanswered]).toEqual([true, [], [id], []]);
    const asked = await writeNote(fake([cited]), { kind: "reply", pack, tracked: t, given: { told: "my experience of nights", message: "What are you on now?" }, check });
    expect(asked.unanswered).toEqual(["what you earn now"]);
    const worse = { lines: [line("I led Marcus and 40 people.", [id])] };
    const kept = await writeNote(fake([bare, worse]), { kind: "reply", pack, tracked: t, given: { told: "my experience of nights" }, check });
    expect([kept.draft.lines[0]!.text, kept.check.blocked]).toEqual([bare.lines[0]!.text, false]);
  });

  test("a thank-you or an answer isn't written without their words, and a withdrawal isn't shown their experience", async () => {
    const o = { pack, tracked: t, check };
    expect(writeNote(fake([]), { ...o, kind: "thanks", given: { stage: "s1" } })).rejects.toThrow("one thing from the conversation");
    expect(writeNote(fake([]), { ...o, kind: "reply", given: { message: "Can you do Thursday?" } })).rejects.toThrow("what you want to tell them");
    const prompts: string[] = [];
    await writeNote(fake([{ lines: [line("I'm withdrawing from the Shift Supervisor role.")] }], prompts), { ...o, kind: "withdraw", given: {} });
    expect(prompts[0]).not.toContain("night shift");
  });

  test("a note signed with a name nobody gave is questioned; their own name, or none, isn't", async () => {
    expect(noteContext({ kind: "checkin", pack, tracked: t, given: {} })).toContain("sign off without one");
    const signed = (name: string, p = pack) => checkDraft({ kind: "checkin", lines: [{ section: "Body", text: "Is there a date for the next step?", from: [] }, { section: "Body", text: `Best wishes,${name}`, from: [] }] }, { pack: p }).findings.map((f) => f.check);
    expect(signed("\nRobin")).toEqual(["known"]);
    expect(signed("")).toEqual([]);
    expect(signed("\nRobin Vale", { ...pack, facts: { ...pack.facts, name: "Robin Vale" } })).toEqual([]);
  });

  test("a line rewritten keeps the rest, and what they gave", async () => {
    const draft: Draft = { kind: "withdraw", given: { to: "Priya" }, lines: [{ section: "Body", text: "Hi Priya,", from: [] }, { section: "Body", text: "I am withdrawing.", from: [] }] };
    const r = await rewriteNoteLine(fake([line("I'd like to withdraw.")]), { draft, line: 1, ask: "softer", pack, tracked: t });
    expect([r.lines.map((l) => l.text), r.given]).toEqual([["Hi Priya,", "I'd like to withdraw."], { to: "Priya" }]);
  });
});
