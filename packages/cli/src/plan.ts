import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  activePerson,
  activeSearch,
  addPlanItem,
  BOARD_SOURCES,
  boardSource,
  dataRoot,
  isSwitchedOn,
  itemLabel,
  lastWorkerRun,
  loadConfig,
  type NewPlanItem,
  openStore,
  parseEvery,
  type Plan,
  planFor,
  type PlanRun,
  PLAN_EVERY_HOURS,
  PRUNE_AFTER_DAYS,
  pruneWorkspace,
  removePlanItem,
  runWorkspacePlans,
  sayEvery,
  SEARCH_SOURCES,
  searchSource,
  setPlanEvery,
  SourceError,
  sourceForLink,
  storePath,
  titlesFor,
} from "@ojs/core";

type Out = (human: string, data: unknown) => void;

interface Flags {
  where?: string;
  country?: string;
  all?: boolean;
  yes?: boolean;
  days?: string;
  os?: string;
}

export const PLAN_HELP = `  jobs plan                       This search's plan: the job boards and company boards to look at again, and
                                  how often (every ${sayEvery(PLAN_EVERY_HOURS)} unless changed), with how each look went
  jobs plan add search <job board> ["words"] [--where <place>] [--country <code>]
                                  Search a job board each time (without words: the search's core titles)
  jobs plan add board <source> <board> | <link>
                                  Read a company's own board each time
  jobs plan remove <n>            Take item n out of the plan
  jobs plan every <12h|2d|1w>     How often to look again
  jobs plan run [--all]           Run this search's plan now; --all runs every plan in the workspace that's due
                                  (what the worker does). Fetches and saves only, no AI: new jobs wait as new
                                  for jobs todo and jobs list. Then checks saved jobs and applications (jobs check)
  jobs prune [--days <n>] [--yes] Delete jobs whose ads all closed over ${PRUNE_AFTER_DAYS} days ago and that no search saved,
                                  applied to or dismissed. Shows how many first; --yes deletes. The worker does it too
`;

export const WORKER_HELP = `Worker (runs the plans by itself):
  worker setup [--os macos|linux|windows]
                                  The scheduler file for this computer that runs every due plan each hour, with
                                  how to install and remove it. ojs only prints it: you install it
`;

function who(): { person: string; search: string } {
  let person: string;
  try {
    person = activePerson();
  } catch {
    throw new SourceError("no one is set up in this workspace yet: `ojs person add <name>`");
  }
  const search = activeSearch(undefined, person);
  if (!search) throw new SourceError("which search? A plan belongs to a search: `ojs search use <name>`, or --search");
  return { person, search };
}

const when = (iso: string) => iso.slice(0, 16).replace("T", " ");

async function planLines(plan: Plan | undefined, w: { person: string; search: string }): Promise<string[]> {
  const head = `${w.person}'s "${w.search}" plan`;
  if (!plan?.items.length) return [`${head}: nothing yet.`, 'Add the job boards and company boards they chose: ojs jobs plan add search <job board> "<words>" --where <place>, or ojs jobs plan add board <source> <board>'];
  const lines = [`${head}: every ${sayEvery(plan.everyHours)}${plan.lastRun ? `, last run ${when(plan.lastRun)}, next ${plan.due ? "now" : when(plan.nextAt)}` : ", not run yet"}`];
  for (const i of plan.items) {
    const name = i.kind === "board" ? BOARD_SOURCES[i.source]?.name : SEARCH_SOURCES[i.source]?.name;
    const last = i.lastError ? `failed: ${i.lastError}` : i.lastRun ? `${i.lastNew ?? 0} new` : "";
    lines.push(`  ${String(i.id).padStart(3)}  ${itemLabel(i, name)}${last ? `  (${last})` : ""}`);
  }
  const worker = await lastWorkerRun();
  lines.push(worker ? `The worker last ran ${when(worker.at)}.` : "Nothing runs it by itself yet: ojs worker setup (or run it now: ojs jobs plan run).");
  return lines;
}

function runLines(r: PlanRun): string[] {
  const lines = [`${r.person}'s "${r.search}": ${r.newToSearch} new job${r.newToSearch === 1 ? "" : "s"}`];
  for (const i of r.items) lines.push(`  ${i.ok ? `${i.label}: ${i.ads} ads, ${i.newToSearch} new${i.closed ? `, ${i.closed} closed` : ""}${i.elsewhere ? `, ${i.elsewhere} elsewhere left out` : ""}${i.noPlace ? `, ${i.noPlace} that don't say where left out` : ""}${i.boardHas ? ` (the board has ${i.boardHas}, more than one look reads)` : ""}${i.noPlace || i.boardHas ? ": worth a look at its own careers page too" : ""}${i.maybe?.length ? ` (also seen, maybe the same company: ${i.maybe.join(", ")}: ojs companies list says how to settle it)` : ""}` : `${i.label}: failed (${i.error})`}`);
  if (r.checked.length) {
    const closed = r.checked.filter((c) => c.outcome === "closed");
    lines.push(`  Checked ${r.checked.length} saved job${r.checked.length === 1 ? "" : "s"} and applications: ${closed.length ? `${closed.length} closed (${closed.map((c) => `${c.title} at ${c.company}`).join("; ")}): ojs jobs check says what to do` : "none closed"}`);
  }
  if (r.checkError) lines.push(`  Couldn't check saved jobs: ${r.checkError}`);
  return lines;
}

async function addItem(args: string[], f: Flags): Promise<NewPlanItem & { notes: string[] }> {
  const [kind, id, ...rest] = args;
  if (kind === "search") {
    if (!id) throw new SourceError(`usage: ojs jobs plan add search <job board> ["words"] [--where <place>] [--country <code>]. Job boards: ${Object.keys(SEARCH_SOURCES).join(", ")}`);
    const s = searchSource(id);
    if (!isSwitchedOn(s, (await loadConfig()).jobBoardsOn)) throw new SourceError(`${s.name} is off until you switch it on. ${s.optIn} To switch it on: ojs jobs on ${s.id} --yes`);
    const notes: string[] = [];
    const country = f.country?.trim().toLowerCase();
    if (country && s.countries && !s.countries.includes(country)) throw new SourceError(`${s.name} doesn't cover "${country}". Countries: ${s.countries.join(", ")}`);
    const where = f.where?.trim();
    if (where && !s.places) notes.push(`${s.name} can't search by place, so --where was left out.`);
    const words = rest.join(" ").trim();
    if (!words) {
      const t = await titlesFor().catch(() => undefined);
      if (!t?.titles.core.length) throw new SourceError(`what should it look for? Give words, or add core titles to the search first (\`ojs search titles\`).`);
      notes.push(`Without words, each run looks for the search's core titles (up to 5): ${t.titles.core.slice(0, 5).join(", ")}.`);
    }
    return { kind: "search", source: s.id, ...(words ? { words } : {}), ...(where && s.places ? { where } : {}), ...(s.countries ? { country: country ?? s.countries[0]! } : {}), notes };
  }
  if (kind === "board") {
    if (!id) throw new SourceError(`usage: ojs jobs plan add board <source> <board>, or a link to the board. Sources: ${Object.keys(BOARD_SOURCES).join(", ")}`);
    if (BOARD_SOURCES[id.toLowerCase()]) {
      const s = boardSource(id);
      const board = rest[0] ? s.parseBoard(rest[0], { named: true }) : undefined;
      if (!board) throw new SourceError(`which board? Give ${s.boardHint}.`);
      return { kind: "board", source: s.id, board, notes: [] };
    }
    const hit = sourceForLink(id);
    if (!hit) throw new SourceError(`"${id}" isn't a source or a link we can read. Sources: ${Object.keys(BOARD_SOURCES).join(", ")}`);
    return { kind: "board", source: hit.source.id, board: hit.board, notes: [] };
  }
  throw new SourceError('add what? ojs jobs plan add search <job board> "<words>", or ojs jobs plan add board <source> <board>');
}

/** jobs plan: what this search looks at again, and how often. */
export async function planCommand(args: string[], f: Flags, out: Out): Promise<void> {
  const [sub, ...rest] = args;
  if (sub === "run") return runCommand(f, out);
  const w = who();
  const store = openStore(storePath());
  try {
    const notes: string[] = [];
    let changed: Record<string, unknown> = {};
    if (sub === "add") {
      const { notes: n, ...item } = await addItem(rest, f);
      const r = addPlanItem(store, w, item);
      const name = item.kind === "board" ? BOARD_SOURCES[item.source]?.name : SEARCH_SOURCES[item.source]?.name;
      notes.push(...n, r.added ? `Added: ${itemLabel(r.item, name)}.` : `Already in the plan (${r.item.id}).`);
      changed = { added: r.added, item: r.item };
    } else if (sub === "remove") {
      const id = Number.parseInt(rest[0] ?? "", 10);
      if (!(id > 0)) throw new SourceError("usage: ojs jobs plan remove <n> (the number from ojs jobs plan)");
      if (!removePlanItem(store, w, id)) throw new SourceError(`this search's plan has no item ${id}: ojs jobs plan lists them`);
      notes.push(`Removed ${id}.`);
      changed = { removed: id };
    } else if (sub === "every") {
      let hours: number;
      try {
        hours = parseEvery(rest[0] ?? "");
      } catch (e) {
        throw new SourceError((e as Error).message);
      }
      setPlanEvery(store, w, hours);
      notes.push(`Looks again every ${sayEvery(hours)}.`);
      changed = { everyHours: hours };
    } else if (sub !== undefined) throw new SourceError(`unknown subcommand "jobs plan ${sub}". Run \`ojs help\`.`);
    const plan = planFor(store, w);
    out([...notes, ...(notes.length ? [""] : []), ...(await planLines(plan, w))].join("\n"), { search: w, ...changed, plan: plan ?? null, worker: (await lastWorkerRun()) ?? null });
  } finally {
    store.close();
  }
}

async function runCommand(f: Flags, out: Out): Promise<void> {
  const only = f.all ? undefined : who();
  const r = await runWorkspacePlans(only ? { env: process.env, only } : { env: process.env });
  const lines: string[] = [];
  if (!r.runs.length) lines.push(only ? `${only.person}'s "${only.search}" search has no plan yet: ojs jobs plan add …` : "No plan is due.");
  for (const run of r.runs) lines.push(...runLines(run));
  if (r.notDue.length) lines.push(`Not due yet: ${r.notDue.map((p) => `${p.person}/${p.search} (${when(p.nextAt)})`).join(", ")}`);
  for (const s of r.sponsorsFailed ?? []) lines.push(`${s}. The list you have still works.`);
  if (r.runs.some((x) => x.newToSearch)) lines.push("New jobs aren't judged yet: ojs jobs todo, then ojs jobs list.");
  out(lines.join("\n"), { runs: r.runs, notDue: r.notDue.map((p) => ({ person: p.person, search: p.search, nextAt: p.nextAt })), ...(r.sponsorsFailed ? { sponsorsFailed: r.sponsorsFailed } : {}) });
}

/** jobs prune: closed jobs nobody kept. */
export async function pruneCommand(f: Flags, out: Out): Promise<void> {
  const days = f.days ? Number.parseInt(f.days, 10) : undefined;
  if (days !== undefined && !(days >= 7)) throw new SourceError("--days takes a number of days, at least 7");
  const r = await pruneWorkspace({ env: process.env, ...(days ? { days } : {}), dryRun: !f.yes });
  if (!r) return out("No job store yet: nothing to prune.", { pruned: null });
  const what = `${r.roles} job${r.roles === 1 ? "" : "s"} (${r.ads} ad${r.ads === 1 ? "" : "s"}) whose ads all closed before ${r.before.slice(0, 10)}, that no search saved, applied to or dismissed`;
  out(f.yes ? `Deleted ${what}.` : r.roles ? `Would delete ${what}. Companies stay. --yes deletes them.` : "Nothing to prune.", { ...r, deleted: !!f.yes });
}

type Os = "macos" | "linux" | "windows";
const LABEL = "io.github.open-job-search.worker";

/** The scheduler file for this computer, and how to install and remove it. Prints only. */
export async function workerCommand(args: string[], f: Flags, out: Out): Promise<void> {
  if (args[0] !== "setup") throw new SourceError("usage: ojs worker setup [--os macos|linux|windows]");
  const os: Os = (f.os?.toLowerCase() as Os | undefined) ?? (process.platform === "darwin" ? "macos" : process.platform === "win32" ? "windows" : "linux");
  if (!["macos", "linux", "windows"].includes(os)) throw new SourceError("--os takes macos, linux or windows");
  const code = fileURLToPath(new URL("../../../", import.meta.url)).replace(/[/\\]$/, "");
  const script = join(code, "packages", "worker", "src", "index.ts");
  const bun = process.execPath;
  const root = process.env.OJS_ROOT;
  const log = join(dataRoot(), "worker.log");
  const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  let file: { path: string; text: string } | undefined;
  let install: string[];
  let remove: string[];
  if (os === "macos") {
    const path = `~/Library/LaunchAgents/${LABEL}.plist`;
    const text = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>${LABEL}</string>
  <key>ProgramArguments</key>
  <array><string>${esc(bun)}</string><string>${esc(script)}</string><string>--once</string></array>
  <key>WorkingDirectory</key><string>${esc(code)}</string>${root ? `\n  <key>EnvironmentVariables</key><dict><key>OJS_ROOT</key><string>${esc(root)}</string></dict>` : ""}
  <key>StartInterval</key><integer>3600</integer>
  <key>RunAtLoad</key><true/>
  <key>StandardOutPath</key><string>${esc(log)}</string>
  <key>StandardErrorPath</key><string>${esc(log)}</string>
</dict>
</plist>
`;
    file = { path, text };
    install = [`Save it as ${path}`, `launchctl bootstrap gui/$(id -u) ${path}`];
    remove = [`launchctl bootout gui/$(id -u) ${path}`, `rm ${path}`];
  } else if (os === "linux") {
    const dir = "~/.config/systemd/user";
    const text = `# ${dir}/ojs-worker.service
[Unit]
Description=open-job-search: run due job search plans

[Service]
Type=oneshot
WorkingDirectory=${code}${root ? `\nEnvironment=OJS_ROOT=${root}` : ""}
ExecStart="${bun}" "${script}" --once
StandardOutput=append:${log}
StandardError=append:${log}

# ${dir}/ojs-worker.timer
[Unit]
Description=open-job-search: each hour

[Timer]
OnCalendar=hourly
Persistent=true

[Install]
WantedBy=timers.target
`;
    file = { path: `${dir}/ojs-worker.service and ojs-worker.timer`, text };
    install = [`Save the two parts as ${dir}/ojs-worker.service and ${dir}/ojs-worker.timer`, "systemctl --user daemon-reload", "systemctl --user enable --now ojs-worker.timer"];
    remove = ["systemctl --user disable --now ojs-worker.timer", `rm ${dir}/ojs-worker.service ${dir}/ojs-worker.timer`, "systemctl --user daemon-reload"];
  } else {
    const run = `cmd /c cd /d "${code}"${root ? ` && set OJS_ROOT=${root}` : ""} && "${bun}" "${script}" --once >> "${log}" 2>&1`;
    install = [`schtasks /Create /TN "open-job-search worker" /SC HOURLY /F /TR "${run.replace(/"/g, '\\"')}"`];
    remove = ['schtasks /Delete /TN "open-job-search worker" /F'];
  }
  const notes = [
    "It runs each hour; each search's plan decides whether it's due. No AI is used, so it costs nothing beyond any job board's own key.",
    "Keys in your shell profile aren't seen by the scheduler: put them in a .env file in the repo folder (it's ignored by git).",
    `What it did goes to ${log}; ojs jobs plan says when it last ran. Run it once by hand: ${bun} ${script} --once`,
  ];
  const human = [
    `For ${os}. ojs doesn't install anything: copy this yourself.`,
    "",
    ...(file ? [file.text.trimEnd(), ""] : []),
    "To install:",
    ...install.map((l) => `  ${l}`),
    "",
    "To remove:",
    ...remove.map((l) => `  ${l}`),
    "",
    ...notes,
  ];
  out(human.join("\n"), { os, ...(file ? { file } : {}), install, remove, notes, runs: { bun, script, workingDirectory: code, log, ...(root ? { OJS_ROOT: root } : {}) } });
}
