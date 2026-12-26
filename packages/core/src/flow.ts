/**
 * The path through open-job-search, one step at a time. Each step must be
 * marked done before the next one starts; the person decides when a step is
 * done (the tool only refuses when there's nothing there at all).
 *
 * Progress is kept per person (data/<person>/flow.json), so a new session,
 * or a different agent, carries on where the last one stopped. Steps about
 * a search (scope "search") are kept in that search's own flow.json: a
 * second search starts those steps afresh, and never repeats discovery.
 *
 * Steps 1 and 2 are discovery: learn as much as possible about the person
 * before looking at any job. Step 3 turns that into searches, each with the titles it looks for; steps 4 to 6
 * are done for each search: what they want, finding and scoring jobs, then a way in to the best ones.
 */
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { isOwnBoard } from "./jobs/index.ts";
import { openStore, storePath } from "./jobs/store.ts";
import { planFor, sayEvery } from "./jobs/plan.ts";
import { askedIn, leftOutByTitle, titleTagsIn } from "./judging.ts";
import { dismissNudges, newSinceLooked, roleViews, todoFor } from "./jobs/triage.ts";
import { profileBrief } from "./profile/brief.ts";
import { documentsDir, personDir } from "./paths.ts";
import { findGaps } from "./profile/gaps.ts";
import { listDocuments } from "./profile/import.ts";
import { loadProfile } from "./profile/load.ts";
import { sectionBullets } from "./profile/role-file.ts";
import { preferencesFor, searchSummaries } from "./people.ts";
import { sayPriorities } from "./preferences.ts";
import { checkTitles, titlesEmpty } from "./titles.ts";
import { loadContacts } from "./network/contacts.ts";
import { wayInForJob, wayInJobs, workspaceMatcher } from "./network/jobs.ts";
import { applications } from "./apply/store.ts";
import { addDays, addWorkingDays, dueNow, searchApplications, type Due } from "./apply/due.ts";
import { today } from "./apply/track.ts";

/** A debrief is suggested for this many days after a stage: later, memory has faded. */
const DEBRIEF_FRESH_DAYS = 14;
import { outcomeStats, outcomeSuggestions, pendingSuggestions } from "./apply/stats.ts";
import { needsDebrief, readBrief } from "./interview/prep.ts";
import { readSessions } from "./interview/practice.ts";
import { writeAtomic } from "./files.ts";

export const FLOW_FILE = "flow.json";

export interface FlowStepInfo {
  id: string;
  n: number;
  title: string;
  /** One line on what the step is for, for the person. */
  about: string;
  /** The skills an agent follows for this step, in .agents/skills/. */
  skills: string[];
  /** "person": done once per person. "search": done for each of their searches. */
  scope: "person" | "search";
}

export const FLOW_STEPS: readonly FlowStepInfo[] = [
  {
    id: "experience",
    n: 1,
    title: "Your experience",
    about: "Your CV, then everything it left out: role by role, projects, results, hard moments, stories.",
    skills: ["import-cv", "dig"],
    scope: "person",
  },
  {
    id: "past-lives",
    n: 2,
    title: "Past lives",
    about: "Other jobs you've had, before or alongside your career, and the skills and stories they gave you.",
    skills: ["past-lives", "dig"],
    scope: "person",
  },
  {
    id: "targets",
    n: 3,
    title: "Roles to aim for",
    about: "What you want to look for and why, how well your profile backs it, how many searches that makes, and the job titles each one looks for.",
    skills: ["targets"],
    scope: "person",
  },
  {
    id: "preferences",
    n: 4,
    title: "What you want from the job",
    about: "Where and how you want to work, pay, the kind of company, what rules a job out, and what matters most. With the reason for each.",
    skills: ["preferences"],
    scope: "search",
  },
  {
    id: "jobs",
    n: 5,
    title: "Finding and scoring jobs",
    about: "Search the job boards that fit, read each promising ad, see how it fits you and why, keep the ones worth applying to, and plan how often to look again.",
    skills: ["evaluate"],
    scope: "search",
  },
  {
    id: "warm-paths",
    n: 6,
    title: "A way in",
    about: "For the jobs worth applying to: who you know there, whether you've worked there before, people to approach when you know no one, and a short note to each for you to send.",
    skills: ["warm-paths"],
    scope: "search",
  },
  {
    id: "applications",
    n: 7,
    title: "Applications",
    about: "For each job you'll apply to: a CV fitted to it and a cover letter when one helps, every line checked against your profile, and the facts a form asks for. You review everything and send it yourself.",
    skills: ["apply"],
    scope: "search",
  },
  {
    id: "tracking",
    n: 8,
    title: "Keeping track",
    about: "Where each application stands once it's sent: replies, each interview stage as it comes, offers and how it ended, with a nudge when a check-in or a thank-you is due. Offers are weighed term by term against your own numbers. Notes are drafted for you to send.",
    skills: ["track", "interview", "offers"],
    scope: "search",
  },
] as const;

export class FlowError extends Error {
  override name = "FlowError";
}

interface FlowState {
  version: 1;
  done: Record<string, string>;
}

export interface FlowStepStatus extends FlowStepInfo {
  state: "done" | "current" | "locked";
  doneAt?: string;
  /** What's there so far, in plain words. */
  progress: string[];
  /** What could still be added. Not required: the person decides when a step is done. */
  suggestions: string[];
  /** Why the step can't be marked done yet, if anything. */
  blockers: string[];
}

export interface FlowStatus {
  current?: string;
  steps: FlowStepStatus[];
  /** True when every step so far is done. More steps are coming. */
  complete: boolean;
  /** What's due today on this search's applications, soonest first: say it at the start of a session. */
  due?: (Due & { roleId: number; company: string; title: string })[];
}

function flowPath(dir: string): string {
  return join(dir, FLOW_FILE);
}

async function readState(dir: string): Promise<FlowState> {
  try {
    const raw = JSON.parse(await readFile(flowPath(dir), "utf8")) as Partial<FlowState>;
    return { version: 1, done: raw.done && typeof raw.done === "object" ? raw.done : {} };
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return { version: 1, done: {} };
    throw new FlowError(`${flowPath(dir)} is not valid JSON: ${(err as Error).message}`);
  }
}

async function writeState(dir: string, state: FlowState): Promise<void> {
  const path = flowPath(dir);
  await writeAtomic(path, `${JSON.stringify(state, null, 2)}\n`);
}

const plural = (n: number, word: string, many = `${word}s`) => `${n} ${n === 1 ? word : many}`;

export interface FlowOptions {
  /** The person's folder, data/<person>/. Defaults to the active person. */
  person?: string;
  /** Defaults to <person>/profile. */
  profile?: string;
  /** Defaults to the active person's documents/<person>/. */
  documents?: string;
  /** The active search's folder, or null when they have none yet. Only read by search steps. */
  search?: string | null;
  /** The job store. Defaults to data/jobs.db. */
  store?: string;
  now?: Date;
}

/** Where the person is, and what each step has so far. */
export async function flowStatus(opts: FlowOptions = {}): Promise<FlowStatus> {
  const person = opts.person ?? personDir();
  const profDir = opts.profile ?? join(person, "profile");
  const docsDir = opts.documents ?? documentsDir();
  const states = {
    person: await readState(person),
    search: opts.search ? await readState(opts.search) : ({ version: 1, done: {} } as FlowState),
  };
  const profile = await loadProfile(profDir);
  const docs = await listDocuments(docsDir, profDir);

  const searches = await searchSummaries(person);
  const reports = {
    roles: profile.roles.map((r) => ({ r, g: findGaps(r.doc) })),
    lives: profile.pastLives.map((p) => ({ p, g: findGaps(p.doc) })),
  };
  const dug = (doc: { sections: { raw: string; heading: string; headingLine: string }[] }) =>
    doc.sections.some((s) => sectionBullets(s).some((b) => b.source.kind === "dig"));

  const steps: FlowStepStatus[] = [];
  let current: string | undefined;
  let due: FlowStatus["due"];
  for (const info of FLOW_STEPS) {
    const progress: string[] = [];
    const suggestions: string[] = [];
    const blockers: string[] = [];

    if (info.id === "experience") {
      const pending = docs.filter((d) => d.status !== "imported");
      const dugRoles = reports.roles.filter(({ r }) => dug(r.doc));
      const toConfirm = reports.roles.reduce((n, { g }) => n + g.depth.toConfirm, 0);
      const stillToAsk = reports.roles.reduce((n, { g }) => n + g.depth.stillToAsk, 0);
      const lines = reports.roles.reduce((n, { g }) => n + g.depth.bullets, 0);
      progress.push(`${plural(profile.roles.length, "role")}, ${plural(lines, "line")} of experience`, `${dugRoles.length} of ${profile.roles.length} roles dug into`);
      if (pending.length) suggestions.push(`Import ${pending.map((d) => d.file).join(", ")} (new or changed in documents/)`);
      for (const { r } of reports.roles) if (!dug(r.doc)) suggestions.push(`Dig into ${r.doc.frontMatter.employer} (${r.file})`);
      if (toConfirm) suggestions.push(`Confirm or reject ${plural(toConfirm, "guess")} under "To confirm"`);
      if (stillToAsk) suggestions.push(`${plural(stillToAsk, "question")} saved under "Still to ask"`);
      if (!profile.roles.length) blockers.push("No roles yet: import a CV or add a role first.");
    } else if (info.id === "past-lives") {
      const dugLives = reports.lives.filter(({ p }) => dug(p.doc));
      progress.push(profile.pastLives.length ? `${plural(profile.pastLives.length, "past life", "past lives")}, ${dugLives.length} dug into` : "No past lives yet (that's fine if there aren't any)");
      for (const { p } of reports.lives) if (!dug(p.doc)) suggestions.push(`Dig into ${p.doc.frontMatter.field} (${p.file})`);
      const stillToAsk = reports.lives.reduce((n, { g }) => n + g.depth.stillToAsk, 0);
      if (stillToAsk) suggestions.push(`${plural(stillToAsk, "question")} saved under "Still to ask"`);
    } else if (info.id === "targets") {
      progress.push(searches.length ? `${plural(searches.length, "search", "searches")}: ${searches.map((x) => x.name).join(", ")}` : "No searches yet");
      for (const x of searches) {
        if (!x.targetRoles.length) suggestions.push(`Add target roles to "${x.name}"`);
        if (!x.why.length) suggestions.push(`Ask why they want "${x.name}"`);
        if (titlesEmpty(x.titles)) suggestions.push(`Build the titles to search for "${x.name}": exact ones, similar ones the profile backs, flat titles worth a look, words that rule a title out`);
        else {
          if (!x.titles!.open.length) suggestions.push(`"${x.name}": ask about titles that don't show seniority (Member of Technical Staff at a flat company), and when they'd be worth a look`);
          for (const w of checkTitles(x.titles!)) suggestions.push(`"${x.name}": ${w}`);
        }
        if (!x.fit) suggestions.push(`Assess how well the profile backs "${x.name}"`);
        else if (x.needsAssessing) suggestions.push(`"${x.name}": the profile has ${plural(x.changesSince, "change")} since its fit was assessed; check it again`);
      }
      if (!searches.length) blockers.push("No searches yet: decide what to look for first.");
    } else if (info.id === "preferences" && opts.search) {
      const v = await preferencesFor(person, opts.search);
      const p = v.preferences;
      const set = Object.keys(v.from);
      const usual = set.filter((k) => v.from[k as keyof typeof v.from] === "usual").length;
      progress.push(set.length ? `${plural(set.length, "preference")} set${usual ? ` (${usual} from their usual ones)` : ""}` : "Nothing set yet");
      if (p.priorities.length) progress.push(`Priorities: ${sayPriorities(p.priorities)}`);
      if (v.hardRules.length) progress.push(`${plural(v.hardRules.length, "hard rule")}: ${v.hardRules.map((r) => r.rule).join("; ")}`);
      const here = searches.find((x) => join(person, "searches", x.id) === opts.search);
      if (here && titlesEmpty(here.titles)) suggestions.push("This search has no titles to search for yet (step 3's list): build them with `ojs search titles` (see the targets skill)");
      if (!p.workMode.length && !p.locations.length) suggestions.push("Where and how they want to work (remote, hybrid, office; places)");
      if (!p.salary) suggestions.push("Talk about pay: their current package, then a minimum, a target and an opening ask");
      else if (!p.salary.min) suggestions.push("Agree a salary minimum: the walk-away number");
      if (!p.priorities.length) suggestions.push("Put what matters most in order (pay, flexibility, growth, …)");
      if (!p.dealBreakers.length) suggestions.push("Ask if anything would rule a job out");
      if (v.unexplained.length) suggestions.push(`Ask why: ${v.unexplained.join(", ")}`);
      for (const w of v.warnings) suggestions.push(`Check: ${w}`);
      if (v.empty) blockers.push("Nothing saved for this search yet: `ojs prefs set`.");
    } else if (info.id === "jobs" && opts.search) {
      const j = await jobsProgress(person, opts.search, profile, opts);
      progress.push(...j.progress);
      suggestions.push(...j.suggestions);
      if (!j.found) blockers.push("No jobs found for this search yet: search a job board first (`ojs jobs sources`, then `ojs jobs search`).");
    } else if (info.id === "warm-paths" && opts.search) {
      const w = await warmProgress(person, opts.search, profile, opts);
      progress.push(...w.progress);
      suggestions.push(...w.suggestions);
    } else if (info.id === "applications" && opts.search) {
      const a = await applyProgress(person, opts.search, profile, opts);
      progress.push(...a.progress);
      suggestions.push(...a.suggestions);
    } else if (info.id === "tracking" && opts.search) {
      const { applications: apps } = await searchApplications(person, opts.search, opts.store ? { store: opts.store } : {});
      const sent = apps.filter((a) => a.tracked.state !== "drafting");
      const open = sent.filter((a) => a.tracked.state !== "ended");
      due = dueNow(apps, opts.now);
      const by = (st: string) => sent.filter((a) => a.tracked.state === st).length;
      progress.push(sent.length ? `${plural(sent.length, "application")} sent: ${[["in-process", "in process"], ["offer", "with an offer"], ["sent", "waiting to hear"], ["ended", "ended"]].filter(([k]) => by(k!)).map(([k, w]) => `${by(k!)} ${w}`).join(", ")}` : "Nothing sent yet");
      if (due.length) progress.push(`${plural(due.length, "thing")} due: \`ojs track due\``);
      for (const d of due.slice(0, 5)) suggestions.push(`${d.company}: ${d.what}`);
      // Interviews: a brief once a stage is booked, a debrief once it's happened.
      for (const a of open) {
        const t = a.tracked;
        // An offer: its terms first, then weigh it (the offers skill).
        if (t.state === "offer") suggestions.push(t.offer?.terms?.base ? `${a.company}: an offer: what it's worth and what to raise (\`ojs offer ${a.roleId}\`, \`ojs offer compare\`, the offers skill)` : `${a.company}: an offer: record every term they were given (\`ojs offer ${a.roleId} --yaml\`, the offers skill)`);
        const booked = t.stages.find((s) => s.status === "booked");
        if (booked && !(await readBrief(a.dir, booked.id))) suggestions.push(`${a.company}: ${booked.name} is booked: prepare a brief for it (\`ojs interview prep ${a.roleId} ${booked.id}\`, the interview skill)`);
        else if (booked && !(await readSessions(a.dir)).some((x) => x.stage === booked.id)) suggestions.push(`${a.company}: offer a practice interview for ${booked.name} (\`ojs interview practice ${a.roleId} ${booked.id}\`)`);
        const fresh = needsDebrief(t)[0];
        if (fresh && fresh.doneAt! < addDays(today(opts.now), -DEBRIEF_FRESH_DAYS)) continue;
        if (fresh) suggestions.push(`${a.company}: ${fresh.name} has happened: a debrief while it's fresh (\`ojs interview debrief ${a.roleId} ${fresh.id}\`)`);
      }
      const path = opts.store ?? storePath();
      if (sent.length && existsSync(path)) {
        const store = openStore(path);
        try {
          const asks = pendingSuggestions(store, basename(person), basename(opts.search), outcomeSuggestions(outcomeStats(apps, opts.now)));
          for (const a of asks) suggestions.push(`From how the applications went: ${a.says}. ${a.question} (\`ojs track stats\`; nothing changes unless they say so)`);
        } finally {
          store.close();
        }
      }
      if (sent.length) suggestions.push("Ask what's happened since last time: a reply, an interview booked, how one went. Record exactly what they say (`ojs track <id> …`), and ask for the day when it's vague");
      if (!sent.length) blockers.push("Nothing sent yet: this step starts once an application has gone (`ojs apply sent`, or `ojs track add` for one made elsewhere).");
      else if (open.length) blockers.push(`${plural(open.length, "application")} still open: this step is done when each has ended, on their word.`);
    }

    if (info.scope === "search") {
      if (!opts.search) blockers.push(searches.length ? "Choose which search to work on: `ojs search use <name>`." : "Needs a search first: `ojs search add <name>`.");
      // Search steps are done per search: name the other searches still waiting on this one.
      const waiting: string[] = [];
      for (const x of searches) {
        const dir = join(person, "searches", x.id);
        if (dir !== opts.search && !(await readState(dir)).done[info.id]) waiting.push(x.name);
      }
      if (waiting.length) progress.push(`Other searches still to do: ${waiting.join(", ")}`);
    }
    const doneAt = states[info.scope].done[info.id];
    let stepState: FlowStepStatus["state"];
    if (doneAt) stepState = "done";
    else if (!current) {
      stepState = "current";
      current = info.id;
    } else stepState = "locked";
    if (stepState === "locked") blockers.push(`Step ${FLOW_STEPS.find((s) => s.id === current)!.n} comes first.`);
    steps.push({ ...info, state: stepState, ...(doneAt ? { doneAt } : {}), progress, suggestions, blockers });
  }
  return { ...(current ? { current } : {}), steps, complete: !current, ...(due?.length ? { due } : {}) };
}

/** What step 5 has so far, from the job store, without fetching or asking any AI. */
async function jobsProgress(
  person: string,
  search: string,
  profile: Awaited<ReturnType<typeof loadProfile>>,
  opts: FlowOptions,
): Promise<{ found: number; progress: string[]; suggestions: string[] }> {
  const path = opts.store ?? storePath();
  const none = { found: 0, progress: ["No jobs found yet"], suggestions: ["Pick the job boards that fit where and how they want to work (`ojs jobs sources`), and search them with this search's titles (`ojs jobs search <board>`)"] };
  if (!existsSync(path)) return none;
  const who = { person: basename(person), search: basename(search) };
  const { preferences } = await preferencesFor(person, search);
  const store = openStore(path);
  try {
    const views = [...roleViews(store, { ...who, brief: profile.roles.length ? profileBrief(profile, opts.now) : "", preferences, isOwnBoard, asked: await askedIn(search), ...(opts.now ? { now: opts.now } : {}) }).values()];
    if (!views.length) return none;
    const live = views.filter((v) => v.state.state !== "dismissed" && (v.open || v.state.state === "saved"));
    const count = (pred: (v: (typeof views)[number]) => boolean) => live.filter(pred).length;
    const bands = { strong: 0, good: 0, maybe: 0, weak: 0 } as Record<string, number>;
    let ruledOut = 0;
    for (const v of live) {
      const e = v.current?.evaluation;
      if (!e) continue;
      if (e.status !== "listed") ruledOut++;
      else bands[e.band] = (bands[e.band] ?? 0) + 1;
    }
    const judged = live.filter((v) => v.current).length;
    const saved = count((v) => v.state.state === "saved");
    const dismissed = views.filter((v) => v.state.state === "dismissed").length;
    // Different kinds of job, by their titles, aren't waiting for anyone.
    const tagOf = await titleTagsIn(search, live.map((v) => v.title));
    const theirs = live.filter((v) => !leftOutByTitle(v, tagOf(v.title)));
    const fresh = newSinceLooked(theirs);
    const plan = planFor(store, who, opts.now);
    const progress = [
      `${plural(live.length, "job")} found${fresh.count ? `, ${fresh.say} since they last looked` : ""}`,
      judged ? `${judged} judged: ${Object.entries(bands).filter(([, n]) => n).map(([b, n]) => `${n} ${b}`).join(", ") || "none in a band"}${ruledOut ? `, ${ruledOut} ruled out` : ""}` : "None judged yet",
      `${saved} saved, ${dismissed} dismissed`,
      plan?.items.length ? `Plan: ${plural(plan.items.length, "board")} to look at every ${sayEvery(plan.everyHours)}${plan.lastRun ? `, last run ${plan.lastRun.slice(0, 10)}` : ", not run yet"}` : "No plan yet for looking again",
    ];
    const suggestions: string[] = [];
    if (theirs.some((v) => todoFor(v))) suggestions.push("Some jobs still need reading or judging: `ojs jobs todo` lists the ones like theirs first");
    if (bands.strong! + bands.good! > 0 && fresh.count) suggestions.push("Go through the strong and good jobs with them, with the reasons: `ojs jobs list`");
    if (judged && !saved) suggestions.push("Save the ones they'd apply to (`ojs jobs save`), and ask why when they dismiss one");
    for (const n of dismissNudges(store, who.person, who.search)) suggestions.push(`They've dismissed ${n.count} jobs as "${n.says}": ask whether ${n.prefs.join(" or ") || "a preference"} should change, then \`ojs jobs nudge ${n.reason}\``);
    if (!plan?.items.length) suggestions.push("Before finishing, make a plan with them: which job boards and company boards to look at again (`ojs jobs plan add`), how often (`ojs jobs plan every 2d`), and whether to have it run by itself (`ojs worker setup`)");
    else if (plan.due) suggestions.push("The plan is due: `ojs jobs plan run` looks again now (or set up the worker to do it by itself: `ojs worker setup`)");
    return { found: views.length, progress, suggestions };
  } finally {
    store.close();
  }
}

/** What step 6 has so far: saved contacts, and the jobs with a way in. Nothing fetched. */
async function warmProgress(
  person: string,
  search: string,
  profile: Awaited<ReturnType<typeof loadProfile>>,
  opts: FlowOptions,
): Promise<{ progress: string[]; suggestions: string[] }> {
  const progress: string[] = [];
  const suggestions: string[] = [];
  const contacts = await loadContacts(person);
  progress.push(contacts.length ? `${plural(contacts.length, "contact")} saved` : "No contacts saved yet");
  if (!contacts.length) suggestions.push("Contacts are saved one at a time, only the people they choose: for each job, `ojs jobs paths <id>` links to the people they're connected to there on LinkedIn. They open it, say who they know and how well, and you save those (`ojs contacts add`). Nothing to download or upload");
  const path = opts.store ?? storePath();
  if (!existsSync(path)) return { progress, suggestions };
  const who = { person: basename(person), search: basename(search) };
  const { preferences } = await preferencesFor(person, search);
  const store = openStore(path);
  try {
    const views = roleViews(store, { ...who, brief: profile.roles.length ? profileBrief(profile, opts.now) : "", preferences, isOwnBoard, asked: await askedIn(search), ...(opts.now ? { now: opts.now } : {}) });
    const jobs = wayInJobs(views.values());
    const roles = profile.roles.map((r) => r.doc.frontMatter);
    const matcher = workspaceMatcher(store, { contacts, roles });
    const ways = jobs.map((v) => wayInForJob(store, v, { contacts, roles, matcher }));
    const known = ways.filter((w) => w.people.length).length;
    const back = ways.filter((w) => w.boomerang.length).length;
    progress.push(jobs.length ? `${plural(jobs.length, "job")} worth a way in (saved, strong or good): ${known} where they know someone${back ? `, ${back} where they've worked before` : ""}` : "No saved, strong or good jobs yet");
    if (jobs.length) suggestions.push("Go through the jobs with them, saved first: `ojs jobs paths` lists them, `ojs jobs paths <id>` gives the people, links and an approach for one. For each job, start with the link to the people they're connected to there: they open it, say who they know and how well, and you save the ones they choose (`ojs contacts add`)");
    const toSettle = new Set(ways.flatMap((w) => w.people.filter((p) => p.match === "ask").map((p) => `${p.company} / ${p.matches}`)));
    if (toSettle.size) suggestions.push(`Ask whether ${plural(toSettle.size, "pair")} of company names are the same company (${[...toSettle].slice(0, 3).join("; ")}${toSettle.size > 3 ? "; …" : ""}), then \`ojs contacts same|different\``);
    const unsure = ways.flatMap((w) => w.people).filter((p) => p.closeness === "unsure").length;
    if (unsure) suggestions.push(`Ask how well they know ${plural(unsure, "saved contact")} at those companies still marked unsure, then update each (\`ojs contacts add\` with their id)`);
  } finally {
    store.close();
  }
  return { progress, suggestions };
}

/** A saved job closing within this many working days is worth starting first. */
export const CLOSING_SOON_DAYS = 3;
/** A saved job not seen open for longer than this is worth checking before work starts on it. */
export const CHECK_SAVED_DAYS = 7;

/** What step 7 has so far: saved jobs, applications drafted, ready and sent. */
async function applyProgress(
  person: string,
  search: string,
  profile: Awaited<ReturnType<typeof loadProfile>>,
  opts: FlowOptions,
): Promise<{ progress: string[]; suggestions: string[] }> {
  const progress: string[] = [];
  const suggestions: string[] = [];
  const apps = await applications(person, basename(search));
  const byRole = new Map(apps.map((a) => [a.roleId, a]));
  const path = opts.store ?? storePath();
  let saved: { roleId: number; title: string; company: string; open: boolean; closesAt?: string; lastSeen: string }[] = [];
  if (existsSync(path)) {
    const { preferences } = await preferencesFor(person, search);
    const store = openStore(path);
    try {
      const views = roleViews(store, { person: basename(person), search: basename(search), brief: profile.roles.length ? profileBrief(profile, opts.now) : "", preferences, isOwnBoard, asked: await askedIn(search), ...(opts.now ? { now: opts.now } : {}) });
      saved = [...views.values()].filter((v) => v.state.state === "saved").map((v) => ({ roleId: v.roleId, title: v.title, company: v.company, open: v.open, lastSeen: v.lastSeen, ...(v.closesAt ? { closesAt: v.closesAt } : {}) }));
    } finally {
      store.close();
    }
  }
  const sent = apps.filter((a) => a.sent.length).length;
  const ready = apps.filter((a) => !a.sent.length && a.versions.some((v) => v.kind === "cv" && v.ready)).length;
  progress.push(saved.length ? `${plural(saved.length, "saved job")}: ${apps.length} started, ${ready} ready to send, ${sent} sent` : "No saved jobs yet: save the ones they'd apply to in step 5");
  const now = opts.now ?? new Date();
  const todayIs = now.toISOString().slice(0, 10);
  const notSent = saved.filter((j) => !byRole.get(j.roleId)?.sent.length);
  const closed = notSent.filter((j) => !j.open);
  if (closed.length) suggestions.push(`${closed.length === 1 ? `${closed[0]!.title} at ${closed[0]!.company} has` : `${plural(closed.length, "saved job")} have`} closed before they applied: ask whether to keep ${closed.length === 1 ? "it" : "them"} saved or dismiss ${closed.length === 1 ? "it" : "them"}`);
  const soon = notSent.filter((j) => j.open && j.closesAt && j.closesAt >= todayIs && j.closesAt <= addWorkingDays(todayIs, CLOSING_SOON_DAYS));
  for (const j of soon.slice(0, 3)) suggestions.push(`${j.title} at ${j.company} closes on ${j.closesAt}: start it first if they still want it`);
  const unchecked = notSent.filter((j) => j.open && now.getTime() - new Date(j.lastSeen).getTime() > CHECK_SAVED_DAYS * 86_400_000);
  if (unchecked.length) suggestions.push(`${plural(unchecked.length, "saved job")} not seen open for over ${CHECK_SAVED_DAYS} days: check they're still open (\`ojs jobs check\`) before starting`);
  const next = notSent.find((j) => j.open && !byRole.has(j.roleId));
  if (next) suggestions.push(`Start the next saved job, ${next.title} at ${next.company}: \`ojs apply pack ${next.roleId}\`, then draft the CV from it`);
  for (const a of apps.filter((x) => !x.sent.length && x.versions.some((v) => v.kind === "cv" && v.ready)).slice(0, 3)) suggestions.push(`${a.folder} is ready: go through it with them, render it (\`ojs apply render ${a.roleId}\`), and once they've sent it, \`ojs apply sent ${a.roleId}\``);
  return { progress, suggestions };
}

function findStep(id: string): FlowStepInfo {
  const want = id.trim().toLowerCase();
  const step = FLOW_STEPS.find((s) => s.id === want || String(s.n) === want);
  if (!step) throw new FlowError(`no step "${id}". Steps: ${FLOW_STEPS.map((s) => `${s.n} ${s.id}`).join(", ")}`);
  return step;
}

/** Mark the current step done, when the person says so. Steps go in order. */
export async function markStepDone(id: string, opts: FlowOptions & { now?: Date } = {}): Promise<FlowStatus> {
  const person = opts.person ?? personDir();
  const step = findStep(id);
  const status = await flowStatus({ ...opts, person });
  const s = status.steps.find((x) => x.id === step.id)!;
  if (s.state === "done") throw new FlowError(`step ${s.n} (${s.title}) is already done.`);
  if (s.state === "locked") throw new FlowError(s.blockers.join(" "));
  if (s.blockers.length) throw new FlowError(`step ${s.n} (${s.title}) can't be marked done yet: ${s.blockers.join(" ")}`);
  const dir = step.scope === "search" ? opts.search! : person;
  const state = await readState(dir);
  state.done[step.id] = (opts.now ?? new Date()).toISOString();
  await writeState(dir, state);
  return flowStatus({ ...opts, person });
}

/** Go back to a step: it and every step after it become not done. */
export async function reopenStep(id: string, opts: { person?: string; search?: string | null } = {}): Promise<string[]> {
  const step = findStep(id);
  const reopened: string[] = [];
  for (const [scope, dir] of [["person", opts.person ?? personDir()], ["search", opts.search]] as const) {
    if (!dir) continue;
    const state = await readState(dir);
    const ids = FLOW_STEPS.filter((s) => s.scope === scope && s.n >= step.n && state.done[s.id]).map((s) => s.id);
    if (!ids.length) continue;
    for (const r of ids) delete state.done[r];
    await writeState(dir, state);
    reopened.push(...ids);
  }
  return reopened;
}
