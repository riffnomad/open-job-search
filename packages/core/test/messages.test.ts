import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkMessageFor, createEntry, type Draft, endMessage, evidencePack, type EvidencePack, followUpOn, type GenerateRequest, invitesThisMonth, listMessages, type LLMProvider, loadProfile, markMessageSent, type MessageGiven, newMessageDir, openStore, removeMessage, rewriteMessageLine, saveVersion, shortText, standIns, type Store, type Tracked, tracked, writeMessage } from "../src/index.ts";

// Synthetic examples. Not real people or companies.
let root: string;
let pack: EvidencePack;
let t: Tracked;
let store: Store;
const role = { roleId: 1, title: "Shift Supervisor", company: "Northgate" };
const w = () => ({ env: { OJS_ROOT: root }, person: "sam", search: "ops" });
const check = (d: Draft) => checkMessageFor(store, w(), { pack, role }, d);

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), "ojs-messages-"));
  const dir = join(root, "data", "sam", "profile");
  mkdirSync(join(root, "data", "sam", "searches", "ops"), { recursive: true });
  writeFileSync(join(root, "data", "sam", "searches", "ops", "search.yaml"), "name: ops\ntargetRoles: [Shift lead]\n");
  await createEntry("role", { employer: "Acme Logistics", positions: [{ title: "Shift Supervisor", start: "2021-03" }] }, dir);
  const file = join(dir, "roles", readdirSync(join(dir, "roles"))[0]!);
  writeFileSync(file, `${readFileSync(file, "utf8").split("\n---\n")[0]}\n---\n\n## Achievements\n- Supervised a night shift of 12 people. [you]\n`);
  pack = evidencePack(await loadProfile(dir, join(root, "none")), role);
  t = await tracked(join(root, "nowhere"));
  store = openStore(join(root, "data", "jobs.db"));
});
afterAll(() => {
  store.close();
  rmSync(root, { recursive: true, force: true });
});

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
const line = (text: string, from: string[] = []) => ({ text, from });
const ask: MessageGiven = { purpose: "ask", to: "Jo Marsh", called: "Jo", how: "Jo trained me at Acme", via: "message", link: "https://example.com/jobs/1" };

describe("a message to someone who could help", () => {
  test("their names never reach the AI, not even when it's asked again, and come back where they belong", async () => {
    const prompts: string[] = [];
    const intro: MessageGiven = { ...ask, purpose: "intro", person: "Ana Reyes", told: "Marsh said Ana runs the depot" };
    const first = { lines: [line("Hi {{name}},"), line("Would you introduce me to {{person}} and Marcus?"), line("The ad: {{link}}")] };
    const second = { lines: [line("Hi {{name}},"), line("Would you introduce me to {{person}}?"), line("The ad: {{link}}")] };
    const r = await writeMessage(fake([first, second], prompts), { pack, tracked: t, given: intro, check });
    expect(r.draft.lines.map((l) => l.text)).toEqual(["Hi Jo,", "Would you introduce me to Ana Reyes?", "The ad: https://example.com/jobs/1"]);
    expect([r.redone, r.check.findings, prompts.length]).toEqual([true, [], 2]);
    for (const p of prompts) expect(p).not.toMatch(/\bJo\b|Marsh|\bAna\b|Reyes|example\.com/);
    const again: string[] = [];
    const rewritten = await rewriteMessageLine(fake([line("Could you put me in touch with {{person}}?")], again), { draft: r.draft, line: 1, ask: "less formal, Jo is a friend", pack, tracked: t });
    expect(rewritten.lines[1]!.text).toBe("Could you put me in touch with Ana Reyes?");
    expect(again[0]).not.toMatch(/\bJo\b|Marsh|\bAna\b|Reyes/);
  });

  test("what's hidden comes back exactly, also when two people share a name", () => {
    const { hide, fill } = standIns({ ...ask, person: "Jo", to: "Jo Marsh" });
    const text = "Jo Marsh and Jo met Marsh, not Joanna. https://example.com/jobs/1";
    expect(hide(text)).not.toMatch(/\bJo\b|\bMarsh\b/);
    expect(hide(text)).toContain("Joanna");
    expect(fill(hide(text))).toBe(text);
    expect(fill("{{person}}")).toBe("Jo");
    expect(fill("{{stranger}}")).toBe("{{stranger}}");
  });

  test("a stand-in nobody gave is stopped, and what they've done needs an entry", async () => {
    const d: Draft = { kind: "message", message: ask, lines: [{ section: "Body", text: "Hi {{stranger}},", from: [] }, { section: "Body", text: "I supervised a night shift of 12 people.", from: [] }] };
    const r = await check(d);
    expect(r.blocked).toBe(true);
    expect(r.findings.map((f) => f.check)).toEqual(expect.arrayContaining(["placeholders", "cites"]));
  });

  test("a connection request holds 200 characters, all of it counted as it's sent", async () => {
    const d = (n: number): Draft => ({ kind: "message", message: { ...ask, via: "invite" }, lines: [{ section: "Body", text: "Hi Jo,", from: [] }, { section: "Body", text: "a".repeat(n), from: [] }] });
    expect([shortText(d(193)).length, (await check(d(193))).blocked]).toEqual([200, false]);
    expect((await check(d(194))).findings).toMatchObject([{ check: "limit", level: "block" }]);
    expect((await check({ ...d(194), message: ask })).blocked).toBe(false);
  });

  test("their experience is shown only when the message says why they fit, and what's missing is asked for", async () => {
    const prompts: string[] = [];
    const ok = { lines: [line("Hi {{name}},")] };
    await writeMessage(fake([ok], prompts), { pack, tracked: t, given: { ...ask, purpose: "reconnect" }, check });
    await writeMessage(fake([ok], prompts), { pack, tracked: t, given: ask, check });
    expect(prompts.map((p) => p.includes("night shift"))).toEqual([false, true]);
    expect(writeMessage(fake([]), { pack, tracked: t, given: { purpose: "ask", to: "Jo", called: "Jo", via: "message" }, check })).rejects.toThrow("how you know them");
    expect(writeMessage(fake([]), { pack, tracked: t, given: { purpose: "chat", to: "Jo", called: "Jo", via: "invite" }, check })).rejects.toThrow("what you'd like to ask");
  });

  test("kept apart from applications; brought up once, a week after it's sent, then let go", async () => {
    const person = join(root, "data", "sam");
    const { id, dir } = await newMessageDir(person, "ops", role);
    expect([id, await listMessages(person)]).toEqual([1, []]);
    await saveVersion(dir, { kind: "message", roleId: 1, by: "fake", draft: { kind: "message", message: { ...ask, via: "invite" }, lines: [{ section: "Body", text: "Hi Jo,", from: [] }] }, findings: [] });
    expect((await newMessageDir(person, "ops", role)).id).toBe(2);
    const one = async () => (await listMessages(person, "ops"))[0]!;
    expect(endMessage(await one(), "left")).rejects.toThrow("sent it first");
    await markMessageSent(await one(), "2026-12-01");
    expect(markMessageSent(await one())).rejects.toThrow("already");
    const sent = await one();
    expect([followUpOn(sent, "2026-12-05"), followUpOn(sent, "2026-12-22"), followUpOn(sent, "2026-12-23")]).toEqual(["2026-12-08", "2026-12-08", undefined]);
    expect([invitesThisMonth([sent], "2026-12-31"), invitesThisMonth([sent], "2027-01-01")]).toEqual([1, 0]);
    await endMessage(sent, "followed-up", "2026-12-09");
    expect(followUpOn(await one(), "2026-12-10")).toBeUndefined();
    expect(readdirSync(person)).not.toContain("applications");
    await removeMessage(await one());
    expect(await listMessages(person)).toEqual([]);
  });
});
