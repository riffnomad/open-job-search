import { workerTick } from "@ojs/core";

/**
 * Background worker: runs every search's plan when it's due (fetching and
 * saving new jobs, then checking saved jobs and applications are still
 * open), and prunes closed jobs nobody kept. No AI: new jobs wait for the
 * next session to be judged.
 *
 * `--once` runs a single tick and exits: that's how the scheduler file from
 * `ojs worker setup` (launchd, a systemd timer, Task Scheduler) calls it.
 * Without it, it keeps running and ticks every OJS_WORKER_INTERVAL_MS
 * (default an hour); plans decide for themselves whether they're due.
 */
const once = process.argv.includes("--once");
const intervalMs = Number(process.env.OJS_WORKER_INTERVAL_MS ?? 60 * 60_000);

async function tick(): Promise<void> {
  const { lines } = await workerTick();
  console.log(lines.join("\n"));
}

try {
  await tick();
} catch (e) {
  console.error(`[${new Date().toISOString()}] worker: ${(e as Error).stack ?? e}`);
  if (once) process.exitCode = 1;
}
if (!once) setInterval(() => void tick().catch((e) => console.error(e)), intervalMs);
