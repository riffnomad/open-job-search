/**
 * The web app's routes. A thin layer over @ojs/core, like the CLI: every
 * request names the person (and search) it's about, through `envFor`, and
 * never changes who the terminal agent is working on.
 */
import { join } from "node:path";
import {
  AGENT_CLI_PRESETS,
  configPath,
  endInterruptedTasks,
  getTask,
  loadConfig,
  openStore,
  PersonError,
  personIds,
  recentTasks,
  type Store,
  searchIds,
  stopTask,
  storePath,
  taskEvents,
  which,
} from "@ojs/core";
import { guard, withSecurityHeaders } from "./guard.ts";

type Env = Record<string, string | undefined>;

export interface AppOptions {
  env: Env;
  port: number;
  token: string;
  /** How often an event stream looks for new task events. */
  pollMs?: number;
}

const PUBLIC = join(import.meta.dir, "..", "public");
const STATIC: Record<string, { file: string; type: string }> = {
  "/": { file: "index.html", type: "text/html; charset=utf-8" },
  "/app.js": { file: "app.js", type: "text/javascript; charset=utf-8" },
  "/app.css": { file: "app.css", type: "text/css; charset=utf-8" },
};

const notFound = () => Response.json({ error: "Not found" }, { status: 404 });

/** One event in the text/event-stream format; `id` lets the browser resume after a reload. */
function sse(id: number | undefined, event: string, data: unknown): string {
  return `${id !== undefined ? `id: ${id}\n` : ""}event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
}

function taskStream(store: Store, id: string, after: number, signal: AbortSignal, pollMs: number): Response {
  const enc = new TextEncoder();
  let seq = after;
  let lastWrite = Date.now();
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      try {
        while (!signal.aborted) {
          const events = taskEvents(store, id, seq);
          for (const e of events) {
            controller.enqueue(enc.encode(sse(e.seq, e.type, e.data)));
            seq = e.seq;
            lastWrite = Date.now();
          }
          if (events.some((e) => e.type === "end")) break;
          // A comment now and then keeps the connection from being dropped as idle.
          if (Date.now() - lastWrite > 15_000) {
            controller.enqueue(enc.encode(": still here\n\n"));
            lastWrite = Date.now();
          }
          await Bun.sleep(pollMs);
        }
      } finally {
        controller.close();
      }
    },
  });
  return new Response(stream, { headers: { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-store" } });
}

export function createApp(o: AppOptions): { fetch: (req: Request) => Promise<Response>; store: Store; close: () => void } {
  const store = openStore(storePath(o.env));
  endInterruptedTasks(store);
  const pollMs = o.pollMs ?? 250;

  async function route(req: Request): Promise<Response> {
    const url = new URL(req.url);
    const path = url.pathname;
    const page = STATIC[path];
    if (page && req.method === "GET") return new Response(Bun.file(join(PUBLIC, page.file)), { headers: { "content-type": page.type } });
    if (!path.startsWith("/api/")) return new Response("Not found", { status: 404 });

    if (path === "/api/health" && req.method === "GET") return Response.json({ ok: true });

    if (path === "/api/providers" && req.method === "GET") {
      const config = await loadConfig(configPath(o.env));
      return Response.json({
        configured: Object.entries(config.providers).map(([id, c]) => ({ id, type: c.type, default: id === config.defaultProvider })),
        agentClis: Object.entries(AGENT_CLI_PRESETS).map(([preset, p]) => ({ preset, installed: Boolean(which(p.command, o.env)) })),
      });
    }

    if (path === "/api/people" && req.method === "GET") {
      return Response.json({ people: personIds(o.env).map((id) => ({ id, searches: searchIds(o.env, id) })) });
    }

    if (path === "/api/tasks" && req.method === "GET") {
      const person = url.searchParams.get("person") ?? "";
      if (!personIds(o.env).includes(person)) return Response.json({ error: `no one called "${person}" here.` }, { status: 404 });
      return Response.json({ tasks: recentTasks(store, person) });
    }

    const m = path.match(/^\/api\/tasks\/([0-9a-f-]{36})(\/events|\/stop)?$/);
    if (m) {
      const task = getTask(store, m[1]!);
      if (!task) return notFound();
      if (!m[2] && req.method === "GET") return Response.json({ task });
      if (m[2] === "/events" && req.method === "GET") {
        const after = Number(req.headers.get("last-event-id") ?? url.searchParams.get("after") ?? 0);
        return taskStream(store, task.id, Number.isInteger(after) && after > 0 ? after : 0, req.signal, pollMs);
      }
      if (m[2] === "/stop" && req.method === "POST") return Response.json({ stopped: stopTask(task.id) });
    }
    return notFound();
  }

  return {
    async fetch(req) {
      const refused = guard(req, { port: o.port, token: o.token });
      if (refused) return withSecurityHeaders(refused);
      try {
        return withSecurityHeaders(await route(req));
      } catch (e) {
        const status = e instanceof PersonError ? 404 : 500;
        return withSecurityHeaders(Response.json({ error: (e as Error).message }, { status }));
      }
    },
    store,
    close: () => store.close(),
  };
}
