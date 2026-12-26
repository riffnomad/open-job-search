/**
 * Tasks: long AI jobs started from the web app (reading a CV, judging forty
 * jobs, writing a CV). Each is a row in the job store with a numbered log of
 * what it said as it ran, so a page that reloads, or a second tab, picks up
 * where it was. A task can be stopped; what it used (tokens, and the cost
 * when the provider reports one) is kept with it.
 */
import { randomUUID } from "node:crypto";
import type { Store } from "./jobs/store.ts";
import type { ProviderEvent } from "./llm/types.ts";
import { ProviderAbortError } from "./llm/types.ts";

export type TaskStatus = "running" | "done" | "failed" | "stopped";

export interface Task {
  id: string;
  person: string;
  search?: string;
  kind: string;
  title: string;
  status: TaskStatus;
  result?: unknown;
  error?: string;
  inputTokens: number;
  outputTokens: number;
  costUsd?: number;
  startedAt: string;
  endedAt?: string;
}

export interface TaskEvent {
  seq: number;
  /** text: model output as it streams; usage: what a call used; step: a line saying what's happening; item: one piece of the work, started or done; end: the task finished. */
  type: "text" | "usage" | "step" | "item" | "end";
  data: unknown;
  at: string;
}

export interface TaskContext {
  id: string;
  signal: AbortSignal;
  /** A line for the page saying what's happening ("Reading the ad for Data Engineer at Acme"). */
  step(text: string): void;
  /** One piece of the work (a job judged), for a page that shows results as they come. */
  item(data: unknown): void;
  /** Hand to a provider call as `onEvent`: its text and usage go into the task's log. */
  onEvent(e: ProviderEvent): void;
}

const running = new Map<string, AbortController>();
/** Text deltas are saved in batches, not one row each. */
const FLUSH_MS = 150;

interface TaskRow {
  id: string;
  person: string;
  search: string;
  kind: string;
  title: string;
  status: TaskStatus;
  result: string | null;
  error: string | null;
  input_tokens: number;
  output_tokens: number;
  cost_usd: number | null;
  started_at: string;
  ended_at: string | null;
}

function toTask(r: TaskRow): Task {
  return {
    id: r.id,
    person: r.person,
    ...(r.search ? { search: r.search } : {}),
    kind: r.kind,
    title: r.title,
    status: r.status,
    ...(r.result !== null ? { result: JSON.parse(r.result) } : {}),
    ...(r.error !== null ? { error: r.error } : {}),
    inputTokens: r.input_tokens,
    outputTokens: r.output_tokens,
    ...(r.cost_usd !== null ? { costUsd: r.cost_usd } : {}),
    startedAt: r.started_at,
    ...(r.ended_at !== null ? { endedAt: r.ended_at } : {}),
  };
}

export function getTask(store: Store, id: string): Task | undefined {
  const row = store.db.prepare("SELECT * FROM tasks WHERE id = ?").get(id) as TaskRow | undefined;
  return row ? toTask(row) : undefined;
}

/** Events after `afterSeq` (0 for all): what a page that reloaded hasn't seen yet. */
export function taskEvents(store: Store, id: string, afterSeq = 0): TaskEvent[] {
  return (store.db.prepare("SELECT seq, type, data, at FROM task_events WHERE task_id = ? AND seq > ? ORDER BY seq").all(id, afterSeq) as { seq: number; type: TaskEvent["type"]; data: string; at: string }[]).map((r) => ({
    seq: r.seq,
    type: r.type,
    data: JSON.parse(r.data),
    at: r.at,
  }));
}

export function recentTasks(store: Store, person: string, limit = 20): Task[] {
  return (store.db.prepare("SELECT * FROM tasks WHERE person = ? ORDER BY started_at DESC, rowid DESC LIMIT ?").all(person, limit) as unknown as TaskRow[]).map(toTask);
}

/**
 * Tasks still marked running when the app starts were cut off when it last
 * closed: they're marked failed, saying so. Returns how many.
 */
export function endInterruptedTasks(store: Store, now = new Date()): number {
  const ids = (store.db.prepare("SELECT id FROM tasks WHERE status = 'running'").all() as { id: string }[]).map((r) => r.id).filter((id) => !running.has(id));
  for (const id of ids) finish(store, id, { status: "failed", error: "The app was closed while this was running. Start it again." }, now);
  return ids.length;
}

function addEvent(store: Store, id: string, type: TaskEvent["type"], data: unknown, now = new Date()): void {
  store.tx(() => {
    const { n } = store.db.prepare("SELECT coalesce(max(seq), 0) AS n FROM task_events WHERE task_id = ?").get(id) as { n: number };
    store.db.prepare("INSERT INTO task_events (task_id, seq, type, data, at) VALUES (?, ?, ?, ?, ?)").run(id, n + 1, type, JSON.stringify(data), now.toISOString());
  });
}

function finish(store: Store, id: string, end: { status: Exclude<TaskStatus, "running">; result?: unknown; error?: string }, now = new Date()): void {
  store.db
    .prepare("UPDATE tasks SET status = ?, result = ?, error = ?, ended_at = ? WHERE id = ? AND status = 'running'")
    .run(end.status, end.result === undefined ? null : JSON.stringify(end.result), end.error ?? null, now.toISOString(), id);
  addEvent(store, id, "end", { status: end.status, ...(end.error ? { error: end.error } : {}) }, now);
}

/**
 * Starts a task and returns its id at once; `done` settles when it ends. A
 * thrown error fails the task (its message is kept), and stopping it through
 * `stopTask` ends it as stopped.
 */
export function startTask(
  store: Store,
  meta: { person: string; search?: string; kind: string; title: string },
  run: (ctx: TaskContext) => Promise<unknown>,
): { id: string; done: Promise<Task> } {
  const id = randomUUID();
  const controller = new AbortController();
  running.set(id, controller);
  store.db
    .prepare("INSERT INTO tasks (id, person, search, kind, title, status, started_at) VALUES (?, ?, ?, ?, ?, 'running', ?)")
    .run(id, meta.person, meta.search ?? "", meta.kind, meta.title, new Date().toISOString());

  let text = "";
  let timer: ReturnType<typeof setTimeout> | undefined;
  const flush = () => {
    if (timer) clearTimeout(timer);
    timer = undefined;
    if (text) addEvent(store, id, "text", text);
    text = "";
  };
  const ctx: TaskContext = {
    id,
    signal: controller.signal,
    step: (line) => {
      flush();
      addEvent(store, id, "step", line);
    },
    item: (data) => {
      flush();
      addEvent(store, id, "item", data);
    },
    onEvent: (e) => {
      if (e.type === "text") {
        text += e.text;
        timer ??= setTimeout(flush, FLUSH_MS);
        return;
      }
      flush();
      const { type: _, ...usage } = e;
      store.db
        .prepare("UPDATE tasks SET input_tokens = input_tokens + ?, output_tokens = output_tokens + ?, cost_usd = CASE WHEN ? IS NULL THEN cost_usd ELSE coalesce(cost_usd, 0) + ? END WHERE id = ?")
        .run(usage.inputTokens ?? 0, usage.outputTokens ?? 0, usage.costUsd ?? null, usage.costUsd ?? null, id);
      addEvent(store, id, "usage", usage);
    },
  };

  const done = (async () => {
    try {
      const result = await run(ctx);
      flush();
      if (controller.signal.aborted) finish(store, id, { status: "stopped" });
      else finish(store, id, { status: "done", result: result ?? null });
    } catch (e) {
      flush();
      if (controller.signal.aborted || e instanceof ProviderAbortError) finish(store, id, { status: "stopped" });
      else finish(store, id, { status: "failed", error: (e as Error)?.message ?? String(e) });
    } finally {
      running.delete(id);
    }
    return getTask(store, id)!;
  })();
  return { id, done };
}

/** Stops a running task. False when it isn't running in this process. */
export function stopTask(id: string): boolean {
  const c = running.get(id);
  if (!c) return false;
  c.abort();
  return true;
}
