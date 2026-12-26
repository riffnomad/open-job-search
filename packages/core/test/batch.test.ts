import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type BatchItem, type BatchOptions, companySighting, createEntry, type Job, judgeBatch, type LLMProvider, openStore, ProviderAbortError, ProviderError, saveJobs, searchViews, type Store } from "../src/index.ts";

// Made-up ads and a stand-in AI that says when it's called.
const FACTS = { requirements: [{ text: "Led a team", kind: "skill", importance: "must", quote: "Led a team of 10" }], notes: [] };
const FIT = { hardRules: [], wants: [], gates: [], priorities: [], requirements: [{ id: "r1", verdict: "strong", profile: "Shift Supervisor", why: "led one" }], level: { verdict: "same" }, reach: { verdict: "yes" }, fits: [], missing: [] };

let root: string;
let store: Store;
let items: { roleId: number; title: string; company: string }[];
const w = () => ({ env: { OJS_ROOT: root }, person: "sam", search: "ops" });

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), "ojs-batch-"));
  const dir = join(root, "data", "sam", "searches", "ops");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "search.yaml"), "name: ops\ntitles:\n  core: [Shift Manager]\n  related: []\n  open: []\n  exclude: []\n");
  await createEntry("role", { employer: "Acme", positions: [{ title: "Shift Supervisor", start: "2021-03" }] }, join(root, "data", "sam", "profile"));
});
afterAll(() => rmSync(root, { recursive: true, force: true }));
beforeEach(() => {
  store = openStore(":memory:");
  const at = "2026-12-01T09:00:00.000Z";
  items = Array.from({ length: 7 }, (_, i) => {
    const company = `Company ${"ABCDEFG"[i]}`;
    const job: Job = { id: `greenhouse:c${i}:1`, source: "greenhouse", board: `c${i}`, company, title: "Shift Manager", locations: ["Leeds"], url: `https://example.com/${i}`, pay: [], description: `${company} needs a Shift Manager.\nRequirements:\n- Led a team of 10` };
    const saved = saveJobs(store, [job], { seenAt: at, sighting: (x) => companySighting(x, at), search: { person: "sam", search: "ops" } });
    return { roleId: saved.byJob.get(job.id)!.roleId, title: job.title, company };
  });
});

/** An AI whose calls go through `before` (the company, and how many calls are going on). */
function ai(before: (company: string, going: number) => unknown = () => undefined) {
  const seen = { most: 0, calls: 0 };
  let going = 0;
  const provider: LLMProvider = {
    id: "fake",
    kind: "api",
    async generateText(req) {
      seen.calls++;
      seen.most = Math.max(seen.most, ++going);
      try {
        const company = /Company ([A-G])/.exec(req.prompt)?.[1] ?? "?";
        await Bun.sleep(5);
        await before(company, going);
        return JSON.stringify(`${req.system}${req.prompt}`.includes("You judge how one job fits") ? FIT : FACTS);
      } finally {
        going--;
      }
    },
  };
  return { seen, models: () => ({ light: provider, strong: provider }) };
}

async function run(a: ReturnType<typeof ai>, o: Partial<BatchOptions> = {}) {
  const said: BatchItem[] = [];
  let slow = 0;
  const result = await judgeBatch(store, w(), items, { models: a.models, onDone: (d) => said.push(d), onSlow: () => slow++, ...o });
  return { result, said, slow };
}

describe("judging a batch", () => {
  test("three at once, each said as it's done and saved by then, results in the order given", async () => {
    // The first job is slow, so others finish before it.
    const a = ai((c) => (c === "A" ? Bun.sleep(60) : undefined));
    const saved: (string | undefined)[] = [];
    const said: BatchItem[] = [];
    const checks: Promise<unknown>[] = [];
    const result = await judgeBatch(store, w(), items, {
      models: a.models,
      onDone: (d) => {
        said.push(d);
        checks.push(searchViews(store, w(), [d.roleId]).then((v) => saved.push(v.get(d.roleId)?.current?.evaluation.band)));
      },
    });
    await Promise.all(checks);
    expect(a.seen.most).toBe(3);
    expect(result.map((r) => r.roleId)).toEqual(items.map((i) => i.roleId));
    expect(result.every((r) => r.band && !r.error)).toBe(true);
    expect(said[0]!.company).not.toBe("Company A");
    expect(saved).toHaveLength(7);
    expect(saved.every(Boolean)).toBe(true);
  });

  test("one bad answer is tried once more, still three at once", async () => {
    let failed = false;
    const a = ai((c) => {
      if (c === "B" && !failed) {
        failed = true;
        throw new ProviderError("fake", "no answer");
      }
    });
    const r = await run(a);
    expect(r.slow).toBe(0);
    expect(r.result.filter((x) => x.error)).toEqual([]);
    expect(r.said).toHaveLength(7);
  });

  test("an AI that can't do several at once drops to one at a time, and every job is still judged", async () => {
    const a = ai((_, going) => {
      if (going > 1) throw new ProviderError("fake", "rate limited");
    });
    const r = await run(a);
    expect(r.slow).toBe(1);
    expect(r.result).toHaveLength(7);
    expect(r.result.filter((x) => x.error)).toEqual([]);
  });

  test("an AI that never works stops early, and says so for each job it tried", async () => {
    const a = ai(() => {
      throw new ProviderError("fake", "not signed in");
    });
    const r = await run(a);
    expect(a.seen.calls).toBeLessThan(items.length);
    expect(r.result.length).toBeGreaterThan(1);
    expect(r.result.every((x) => x.error?.includes("[fake] not signed in"))).toBe(true);
    expect(r.said).toHaveLength(r.result.length);
  });

  test("a job that keeps failing doesn't stop the others", async () => {
    const a = ai((c) => {
      if (c === "C") throw new ProviderError("fake", "refused");
    });
    const r = await run(a);
    expect(r.result.filter((x) => x.error).map((x) => x.company)).toEqual(["Company C"]);
    expect(r.result).toHaveLength(7);
  });

  test("a stop ends it, starts no more, and keeps what was judged", async () => {
    const stop = new AbortController();
    const a = ai(() => {
      if (stop.signal.aborted) throw new ProviderAbortError("fake");
    });
    const said: BatchItem[] = [];
    await expect(judgeBatch(store, w(), items, { models: a.models, call: { signal: stop.signal }, onDone: (d) => { said.push(d); stop.abort(); } })).rejects.toThrow("stopped");
    expect(said.length).toBeLessThan(4);
    const views = await searchViews(store, w());
    expect([...views.values()].filter((v) => v.current).length).toBeGreaterThanOrEqual(said.length);
    expect(a.seen.calls).toBeLessThan(items.length * 2);
  });
});
