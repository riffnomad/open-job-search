/**
 * Local web app. Binds to 127.0.0.1 only, with no option to change it: it
 * reads personal data and must never be reachable from the network. Each
 * launch has its own secret; the link that opens the browser carries it
 * (see guard.ts).
 *
 * Start it with `ojs web` (which opens the browser) or `bun run web`.
 */
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { createApp } from "./app.ts";

type Env = Record<string, string | undefined>;

export const DEFAULT_PORT = 4717;

export interface WebServer {
  url: string;
  port: number;
  stop: () => void;
}

/**
 * Starts the server on `port` (default OJS_PORT, else 4717; 0 for any free
 * one), falling back to a free port when that one is taken.
 */
export function startServer(o: { env?: Env; port?: number } = {}): WebServer {
  const env = o.env ?? process.env;
  const want = o.port ?? (env.OJS_PORT ? Number(env.OJS_PORT) : DEFAULT_PORT);
  const token = randomBytes(24).toString("hex");
  const listen = (port: number) => {
    // The port is known only once listening (when 0), and the guard checks it, so the app is made per port.
    let app: ReturnType<typeof createApp> | undefined;
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port,
      idleTimeout: 0, // event streams stay open while a task runs
      fetch: (req) => app!.fetch(req),
    });
    app = createApp({ env, port: server.port!, token });
    return { server, app };
  };
  let started: ReturnType<typeof listen>;
  try {
    started = listen(want);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "EADDRINUSE" || want === 0) throw e;
    started = listen(0);
  }
  const { server, app } = started;
  return {
    url: `http://127.0.0.1:${server.port}/?token=${token}`,
    port: server.port!,
    stop: () => {
      server.stop(true);
      app.close();
    },
  };
}

/** Opens the link in the default browser, without a shell. */
export function openBrowser(url: string): void {
  const [cmd, args] = process.platform === "darwin" ? ["open", [url]] : process.platform === "win32" ? ["explorer.exe", [url]] : ["xdg-open", [url]];
  try {
    spawn(cmd, args, { stdio: "ignore", detached: true }).on("error", () => {}).unref();
  } catch {
    // No browser to open: the link is printed anyway.
  }
}

if (import.meta.main) {
  const web = startServer();
  console.log(`open-job-search is running. Open this link (it holds this session's key, so keep it to yourself):\n\n  ${web.url}\n\nStop it with Ctrl+C.`);
}
