/**
 * Running the plans of a whole workspace: what `ojs jobs plan run` and the
 * background worker do. Every person, every search, from the files and the
 * store; no AI. See jobs/plan.ts.
 */
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { applications } from "./apply/store.ts";
import { loadConfig } from "./config.ts";
import { adDetailsFor, BOARD_SOURCES, companySighting, isSwitchedOn, SEARCH_SOURCES } from "./jobs/index.ts";
import { watchedRoles } from "./jobs/check.ts";
import { allPlans, type Plan, planFor, type PlanRun, pruneClosed, type PruneResult, runPlans } from "./jobs/plan.ts";
import { openStore, storePath } from "./jobs/store.ts";
import { configPath, dataRoot, personDir, personIds, searchesDir, searchIds } from "./paths.ts";
import { loadSearch } from "./search.ts";
import { refreshSponsorLists } from "./sponsors.ts";
import { titleQueries } from "./titles.ts";

type Env = Record<string, string | undefined>;

export interface WorkspaceRun {
  runs: PlanRun[];
  /** Plans not due yet (with --all), with when they are. */
  notDue: Plan[];
  /** Lists of visa sponsors that couldn't be brought up to date; the ones we have still work. */
  sponsorsFailed?: string[];
}

/**
 * Runs plans. With `only`, that search's plan, due or not (the person asked
 * for it now); otherwise every plan in the workspace that's due.
 */
export async function runWorkspacePlans(o: { env?: Env; now?: Date; only?: { person: string; search: string } } = {}): Promise<WorkspaceRun> {
  const env = o.env ?? process.env;
  const now = o.now ?? new Date();
  const path = storePath(env);
  if (!existsSync(path)) return { runs: [], notDue: [] };
  const on = (await loadConfig(configPath(env))).jobBoardsOn;
  const store = openStore(path);
  try {
    const plans = o.only ? [planFor(store, o.only, now)].filter((p): p is Plan => !!p && p.items.length > 0) : allPlans(store, now);
    const due = o.only ? plans : plans.filter((p) => p.due);
    const runs = await runPlans(store, due, {
      boardFor: (s) => BOARD_SOURCES[s],
      searchFor: (s) => SEARCH_SOURCES[s],
      blocked: (s) => (isSwitchedOn(s, on) ? undefined : `${s.name} is switched off (ojs jobs on ${s.id})`),
      titleQueries: async (person, search) => titleQueries((await loadSearch(join(searchesDir(env, person), search))).titles),
      toCheck: async (person, search) => {
        const apps = await applications(personDir(env, person), search);
        return [...new Set([...watchedRoles(store, person, search), ...apps.map((a) => a.roleId)])];
      },
      check: { boardFor: (s) => BOARD_SOURCES[s], detailsFor: (s) => adDetailsFor(s, on) },
      sighting: companySighting,
      env,
      now,
    });
    // Only lists someone has asked for, once a week, and only when jobs were looked for anyway.
    const sponsorsFailed = runs.length ? await refreshSponsorLists(store, { now }) : [];
    return { runs, notDue: o.only ? [] : plans.filter((p) => !p.due), ...(sponsorsFailed.length ? { sponsorsFailed } : {}) };
  } finally {
    store.close();
  }
}

/** Every job with an application folder, in anyone's search: never pruned. */
async function jobsWithApplications(env: Env): Promise<Set<number>> {
  const keep = new Set<number>();
  for (const person of personIds(env))
    for (const search of searchIds(env, person)) for (const a of await applications(personDir(env, person), search)) keep.add(a.roleId);
  return keep;
}

/** Deletes closed jobs nobody kept (jobs/plan.ts `pruneClosed`), keeping every job with an application. */
export async function pruneWorkspace(o: { env?: Env; now?: Date; days?: number; dryRun?: boolean } = {}): Promise<PruneResult | undefined> {
  const env = o.env ?? process.env;
  const path = storePath(env);
  if (!existsSync(path)) return undefined;
  const keep = await jobsWithApplications(env);
  const store = openStore(path);
  try {
    return pruneClosed(store, { keep, ...(o.now ? { now: o.now } : {}), ...(o.days ? { days: o.days } : {}), ...(o.dryRun ? { dryRun: true } : {}) });
  } finally {
    store.close();
  }
}

/** What the worker did last, written after each run so `jobs plan` can say whether anything runs the plans. */
export interface WorkerRun {
  at: string;
  plans: number;
  newJobs: number;
  failed: number;
  pruned: number;
}

export const WORKER_FILE = "worker.json";

export async function recordWorkerRun(run: WorkerRun, env: Env = process.env): Promise<void> {
  await mkdir(dataRoot(env), { recursive: true });
  await writeFile(join(dataRoot(env), WORKER_FILE), `${JSON.stringify(run, null, 2)}\n`);
}

export async function lastWorkerRun(env: Env = process.env): Promise<WorkerRun | undefined> {
  try {
    return JSON.parse(await readFile(join(dataRoot(env), WORKER_FILE), "utf8")) as WorkerRun;
  } catch {
    return undefined;
  }
}

/**
 * One run of the background worker: every due plan, then pruning. Returns
 * a line for its log. Never asks the AI anything.
 */
export async function workerTick(o: { env?: Env; now?: Date } = {}): Promise<{ run: WorkerRun; lines: string[] }> {
  const env = o.env ?? process.env;
  const now = o.now ?? new Date();
  const { runs, sponsorsFailed = [] } = await runWorkspacePlans({ env, now });
  const pruned = await pruneWorkspace({ env, now });
  const failed = runs.reduce((n, r) => n + r.items.filter((i) => !i.ok).length + (r.checkError ? 1 : 0), 0);
  const run: WorkerRun = { at: now.toISOString(), plans: runs.length, newJobs: runs.reduce((n, r) => n + r.newToSearch, 0), failed, pruned: pruned?.roles ?? 0 };
  await recordWorkerRun(run, env);
  const lines = [
    `[${run.at}] ${run.plans} plan${run.plans === 1 ? "" : "s"} run, ${run.newJobs} new job${run.newJobs === 1 ? "" : "s"}, ${run.failed} failed, ${run.pruned} closed job${run.pruned === 1 ? "" : "s"} pruned`,
    ...runs.flatMap((r) => r.items.filter((i) => !i.ok).map((i) => `  ${r.person}/${r.search}: ${i.label}: ${i.error}`)),
    ...sponsorsFailed.map((f) => `  ${f}`),
  ];
  return { run, lines };
}
