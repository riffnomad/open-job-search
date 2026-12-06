import { describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  endInterruptedTasks,
  envFor,
  getTask,
  openStore,
  ProviderAbortError,
  type ProviderEvent,
  recentTasks,
  StaleEditError,
  startTask,
  stopTask,
  taskEvents,
  textHash,
  writeAtomic,
} from "../src/index.ts";
import { AgentCliProvider, parseClaudeStreamLine } from "../src/llm/providers/agent-cli.ts";
import { writeProfileText } from "../src/profile/store.ts";

const tmp = () => mkdtempSync(join(tmpdir(), "ojs-ground-"));

describe("safe writes", () => {
  test("atomic writes leave no temporary files, and many at once all land", async () => {
    const dir = tmp();
    try {
      const path = join(dir, "a", "track.json");
      await Promise.all(Array.from({ length: 20 }, (_, i) => writeAtomic(path, `v${i}\n`)));
      expect(readFileSync(path, "utf8")).toMatch(/^v\d+\n$/);
      expect(readdirSync(join(dir, "a"))).toEqual(["track.json"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("an edit made from an old copy is refused and the newer text handed back", async () => {
    const dir = tmp();
    try {
      await writeProfileText(dir, "profile.yaml", "name: Sam\n", "create");
      const opened = textHash("name: Sam\n");
      await writeProfileText(dir, "profile.yaml", "name: Sam Lee\n", "edit"); // made in the terminal meanwhile
      const err = await writeProfileText(dir, "profile.yaml", "name: Samuel\n", "edit", { expectHash: opened }).catch((e) => e);
      expect(err).toBeInstanceOf(StaleEditError);
      expect((err as StaleEditError).current).toBe("name: Sam Lee\n");
      expect(readFileSync(join(dir, "profile.yaml"), "utf8")).toBe("name: Sam Lee\n");
      await writeProfileText(dir, "profile.yaml", "name: Samuel\n", "edit", { expectHash: textHash("name: Sam Lee\n") });
      expect(readFileSync(join(dir, "profile.yaml"), "utf8")).toBe("name: Samuel\n");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("who the web app works on", () => {
  test("named outright, checked, and never read from active.json", () => {
    const root = tmp();
    try {
      for (const p of ["sam", "kim"]) {
        mkdirSync(join(root, "data", p, "searches", "ops"), { recursive: true });
        writeFileSync(join(root, "data", p, "person.json"), "{}");
        writeFileSync(join(root, "data", p, "searches", "ops", "search.yaml"), "name: ops\n");
      }
      writeFileSync(join(root, "data", "active.json"), JSON.stringify({ version: 1, person: "sam", search: {} }));
      const env = { OJS_ROOT: root, OJS_SEARCH: "old" };
      expect(envFor(env, "kim", "ops")).toEqual({ OJS_ROOT: root, OJS_PERSON: "kim", OJS_SEARCH: "ops" });
      expect(envFor(env, "kim")).toEqual({ OJS_ROOT: root, OJS_PERSON: "kim" });
      expect(() => envFor(env, "alex")).toThrow('no one called "alex"');
      expect(() => envFor(env, "kim", "data")).toThrow('no search called "data"');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("tasks", () => {
  test("a task's steps, streamed text (in batches) and usage are kept in order, with the totals and the result", async () => {
    const store = openStore(":memory:");
    const { id, done } = startTask(store, { person: "sam", search: "ops", kind: "judge", title: "Judging 2 jobs" }, async (ctx) => {
      ctx.step("Reading the first ad");
      ctx.onEvent({ type: "text", text: "Str" });
      ctx.onEvent({ type: "text", text: "ong" });
      ctx.onEvent({ type: "usage", inputTokens: 100, outputTokens: 20, costUsd: 0.01 });
      ctx.onEvent({ type: "usage", inputTokens: 50, outputTokens: 5 });
      return { band: "strong" };
    });
    expect(getTask(store, id)!.status).toBe("running");
    const task = await done;
    expect(task).toMatchObject({ status: "done", result: { band: "strong" }, inputTokens: 150, outputTokens: 25, costUsd: 0.01, search: "ops" });
    const events = taskEvents(store, id);
    expect(events.map((e) => [e.seq, e.type, e.data])).toEqual([
      [1, "step", "Reading the first ad"],
      [2, "text", "Strong"],
      [3, "usage", { inputTokens: 100, outputTokens: 20, costUsd: 0.01 }],
      [4, "usage", { inputTokens: 50, outputTokens: 5 }],
      [5, "end", { status: "done" }],
    ]);
    // A page that reloads after event 3 gets only what it missed.
    expect(taskEvents(store, id, 3).map((e) => e.seq)).toEqual([4, 5]);
    expect(recentTasks(store, "sam").map((t) => t.id)).toEqual([id]);
  });

  test("a failing task keeps its error; a stopped one ends as stopped; tasks cut off by a restart are marked failed", async () => {
    const store = openStore(":memory:");
    const failed = await startTask(store, { person: "sam", kind: "x", title: "x" }, async () => {
      throw new Error("the provider isn't set up");
    }).done;
    expect([failed.status, failed.error]).toEqual(["failed", "the provider isn't set up"]);

    const slow = startTask(store, { person: "sam", kind: "x", title: "x" }, (ctx) => new Promise((_, reject) => ctx.signal.addEventListener("abort", () => reject(new ProviderAbortError("p")))));
    expect(stopTask(slow.id)).toBe(true);
    expect((await slow.done).status).toBe("stopped");
    expect(stopTask(slow.id)).toBe(false);

    store.db.prepare("INSERT INTO tasks (id, person, kind, title, status, started_at) VALUES ('old', 'sam', 'x', 'x', 'running', '2026-12-01T00:00:00Z')").run();
    expect(endInterruptedTasks(store)).toBe(1);
    expect(getTask(store, "old")).toMatchObject({ status: "failed", error: expect.stringContaining("closed") });
  });
});

describe("agent CLI streaming and stopping", () => {
  const RESULT = JSON.stringify({ type: "result", subtype: "success", is_error: false, result: "ok then", total_cost_usd: 0.0042, usage: { input_tokens: 2, cache_read_input_tokens: 98, output_tokens: 4 } });
  const DELTA = (t: string) => JSON.stringify({ type: "stream_event", event: { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: t } } });

  test("Claude Code's stream-json lines: text deltas, then usage with the estimated cost, then the answer; unknown lines skipped", () => {
    expect(parseClaudeStreamLine(DELTA("ok"))).toEqual([{ type: "text", text: "ok" }]);
    expect(parseClaudeStreamLine(RESULT)).toEqual([
      { type: "usage", inputTokens: 100, outputTokens: 4, costUsd: 0.0042 },
      { type: "final", text: "ok then" },
    ]);
    expect(parseClaudeStreamLine(JSON.stringify({ type: "rate_limit_event" }))).toEqual([]);
    expect(parseClaudeStreamLine("not json")).toEqual([]);
  });

  function fakeCli(dir: string, body: string): string {
    const path = join(dir, "fake-claude");
    writeFileSync(path, `#!/bin/sh\ncat > /dev/null\n${body}\n`);
    chmodSync(path, 0o755);
    return path;
  }

  test("a caller that wants progress gets it as the CLI prints it", async () => {
    const dir = tmp();
    try {
      const command = fakeCli(dir, `echo '${DELTA("ok ")}'\necho '${DELTA("then")}'\necho '${RESULT}'`);
      const p = new AgentCliProvider({ id: "claude", preset: "claude", command, timeoutMs: 10_000 });
      const events: ProviderEvent[] = [];
      expect(await p.generateText({ prompt: "hi", onEvent: (e) => events.push(e) })).toBe("ok then");
      expect(events).toEqual([
        { type: "text", text: "ok " },
        { type: "text", text: "then" },
        { type: "usage", inputTokens: 100, outputTokens: 4, costUsd: 0.0042 },
      ]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("stopping kills the CLI and says it was stopped", async () => {
    const dir = tmp();
    try {
      const command = fakeCli(dir, "sleep 30");
      const p = new AgentCliProvider({ id: "claude", preset: "claude", command, timeoutMs: 60_000 });
      const ac = new AbortController();
      const started = Date.now();
      const call = p.generateText({ prompt: "hi", signal: ac.signal });
      setTimeout(() => ac.abort(), 100);
      expect(await call.catch((e) => e)).toBeInstanceOf(ProviderAbortError);
      expect(Date.now() - started).toBeLessThan(5000);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
