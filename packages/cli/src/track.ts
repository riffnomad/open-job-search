import {
  AD_PLAN_YAML_EXAMPLE,
  answerOutcomeNudge,
  checkAdPlan,
  outcomeStats,
  outcomeSuggestions,
  pendingSuggestions,
  statsText,
  activePerson,
  activeSearch,
  applicationDir,
  describeEvent,
  type Due,
  dueFor,
  dueNow,
  isDue,
  isReady,
  latest,
  loadUsualPreferences,
  NOTE_KINDS,
  type NoteKind,
  reminderSettings,
  searchApplications,
  searchDir,
  type Job,
  markSent,
  type NewEvent,
  openStore,
  OUTCOME_TEXT,
  OUTCOMES,
  type Outcome,
  parseDay,
  parsePlan,
  personDir,
  PLAN_YAML_EXAMPLE,
  recordEvent,
  roleWithAds,
  saveJobs,
  setRoleState,
  showDay,
  sightingOf,
  SourceError,
  STAGE_STATUSES,
  STAGE_TYPES,
  type StageStatus,
  type StageType,
  storePath,
  ASK_AGAIN_AFTER,
  fullestAd,
  hasFullText,
  isOwnBoard,
  today,
  tracked,
  type Tracked,
  trackText,
  undoTrack,
} from "@ojs/core";

type Out = (human: string, data: unknown) => void;

interface Flags {
  on?: string;
  from?: string;
  note?: string;
  yaml?: string;
  type?: string;
  after?: string;
  first?: boolean;
  with?: string;
  format?: string;
  "heard-by"?: string;
  deadline?: string;
  reason?: string;
  company?: string[];
  title?: string;
  link?: string;
  sent?: string;
  how?: string;
  yes?: boolean;
  json?: boolean;
  to?: string;
  stage?: string;
  source?: string;
  changed?: boolean;
  kept?: boolean;
}

export const TRACK_HELP = `Tracking (where each application stands after it's sent; recorded only from what the person says):
  track                           Every application in this search: where it stands, the next stage, what's due
  track due                       Only what's due today: check-ins, thank-yous, a stage tomorrow, an offer's deadline
  track <id>                      One application: sent, replies, its interview stages, offer, how it ended, what's coming
  track <id> reply [--from …] [--note …]                  The company replied
  track <id> stages --yaml '[…]'  The whole interview plan, when they know it: stage names in order, in their
                                  words, each with an optional type (${STAGE_TYPES.join(", ")})
  track <id> stages --source ad [--yaml '[…]']   The plan as the job ad describes it: without --yaml, shows the
                                  ad and what to give; each stage needs the ad's words (quote), checked by code
  track <id> stage add "<name>" [--type …] [--after <stage> | --first]   One stage, as it comes
  track <id> stage <stage> booked --on <YYYY-MM-DD[THH:MM]> [--with …] [--format …]
  track <id> stage <stage> done|passed|not-passed|skipped|cancelled [--heard-by <date>] [--note …]
  track <id> stage <stage> rename "<name>" | move (--after <stage> | --first) | edit [--type …] [--with …] [--format …] [--note …]
                                  <stage> is its id (s2), its place (2) or its name or part of it ("technical")
  track <id> offer [--deadline <date>] [--note …]
  track <id> end ${OUTCOMES.join("|")} [--reason "…"]   Only when they say so
  track <id> reopen               It started again after it ended
  track <id> note "<text>"        Anything else worth keeping
  track <id> contact "<who>"      Someone there they can write to (a recruiter, the hiring manager), as they give it
  track <id> sent-note --note ${NOTE_KINDS.join("|")} [--stage <stage>] [--to …]
                                  They sent a note themselves (drafted with apply draft <id> --kind <note>; the
                                  latest ready version of it is noted)
  track add --company … --title … [--link …] [--sent <date> --how "…"]   An application made outside ojs
  track undo <id> [--yes]         Take back the last thing recorded (shows it first)
  track stats                     How this search's applications went: replies, stages, offers, by band, where the
                                  job was found, way in and letter. Counts below 20, and questions worth asking
  track nudge <suggestion> --changed | --kept   Their answer to one of those questions (asked again after 3 more)
  Every record takes --on <date> for the day it happened (default today). A vague day ("last week"): ask which.
  Reminders are counted in working days; change them with prefs set --usual --yaml "reminders: {checkin: 10}"
  (checkin, secondCheckin, askNoReply in days, afterHeardBy, afterStage, thanks, dayBefore, offerDeadline; 0 or false: off).
`;

export function who(): { person: string; search: string } {
  const person = activePerson();
  const search = activeSearch(undefined, person);
  if (!search) throw new SourceError("which search? An application is for one search's job: `ojs search use <name>`, or --search");
  return { person, search };
}

export interface App {
  roleId: number;
  title: string;
  company: string;
  dir: string;
  /** Every ad for it has closed. */
  adClosed: boolean;
}

export function appFor(id: number, w: { person: string; search: string }): App {
  const store = openStore(storePath());
  try {
    const r = roleWithAds(store, id);
    if (!r) throw new SourceError(`no job ${id} in the store. ojs track lists this search's applications; jobs list --json gives each job's roleId`);
    return { roleId: r.roleId, title: r.title, company: r.company, dir: applicationDir(personDir(undefined, w.person), w.search, r.roleId, r.company), adClosed: r.ads.length > 0 && r.ads.every((a) => a.closedAt) };
  } finally {
    store.close();
  }
}

const idOf = (s: string | undefined, usage: string) => {
  const id = Number.parseInt(s ?? "", 10);
  if (!(id > 0) || String(id) !== s) throw new SourceError(`usage: ojs track ${usage} (the job's roleId: ojs track lists them)`);
  return id;
};

const pick = <T extends string>(v: string | undefined, all: readonly T[], what: string): T | undefined => {
  if (v === undefined) return undefined;
  if (!(all as readonly string[]).includes(v)) throw new SourceError(`${what} takes ${all.join(", ")}`);
  return v as T;
};

export async function trackCommand(args: string[], f: Flags, out: Out): Promise<void> {
  const [first, ...rest] = args;
  if (first === undefined) return listCommand(out, false);
  if (first === "due") return listCommand(out, true);
  if (first === "add") return addCommand(f, out);
  if (first === "undo") return undoCommand(rest, f, out);
  if (first === "stats") return statsCommand(out);
  if (first === "nudge") return nudgeCommand(rest, f, out);
  const id = idOf(first, "<id> [reply|stages|stage|offer|end|reopen|note]");
  const w = who();
  const app = appFor(id, w);
  const [sub, ...more] = rest;
  if (sub === undefined) return showCommand(app, out);
  if (sub === "stages" && f.source !== undefined && f.source !== "told") {
    if (f.source !== "ad") throw new SourceError("--source takes told (the default) or ad");
    return adPlanCommand(app, f, out);
  }
  const event = eventFor(sub, more, f);
  if (event.kind === "note-sent") {
    const v = await latest(app.dir, event.note);
    if (v && isReady(v)) event.version = v.version;
  }
  const r = await recordEvent(app.dir, event);
  const coming = dueFor(r.tracked, { reminders: await reminders(w.person) });
  const human = [`${app.company}, ${app.title}: ${describeEvent(r.event, r.tracked)} (${r.event.at}).`, ...r.hints.map((h) => `Note: ${h}`), "", ...trackText(r.tracked), ...comingText(coming, id)];
  out(human.join("\n"), { roleId: id, company: app.company, title: app.title, recorded: r.event, hints: r.hints, ...view(r.tracked), coming });
}

/** What was said, as one event. */
function eventFor(sub: string, more: string[], f: Flags): NewEvent {
  const at = f.on !== undefined && !(sub === "stage" && more[1] === "booked") ? { at: f.on } : {};
  const details = { ...(f.with !== undefined ? { with: f.with } : {}), ...(f.format !== undefined ? { format: f.format } : {}), ...(f.note !== undefined ? { note: f.note } : {}) };
  const after = () => (f.first ? null : f.after);
  switch (sub) {
    case "reply":
      return { kind: "reply", ...at, ...(f.from ? { from: f.from } : {}), ...(f.note ? { note: f.note } : {}) };
    case "stages": {
      if (!f.yaml) throw new SourceError(`give the plan with --yaml, stage names in order: ${PLAN_YAML_EXAMPLE}`);
      return { kind: "plan", ...at, source: "told", stages: parsePlan(f.yaml).map((s) => ({ id: "", ...s })) };
    }
    case "stage":
      return stageEvent(more, f, at, details, after);
    case "offer":
      return { kind: "offer", ...at, ...(f.deadline ? { deadline: f.deadline } : {}), ...(f.note ? { note: f.note } : {}) };
    case "end": {
      const outcome = pick<Outcome>(more[0], OUTCOMES, "end");
      if (!outcome) throw new SourceError(`say how it ended: ojs track <id> end ${OUTCOMES.join("|")} [--reason "…"]. Only when they say so`);
      return { kind: "end", ...at, outcome, ...(f.reason ? { reason: f.reason } : {}) };
    }
    case "reopen":
      return { kind: "reopen", ...at, ...(f.note ? { note: f.note } : {}) };
    case "note": {
      const text = more.join(" ").trim() || f.note?.trim();
      if (!text) throw new SourceError('usage: ojs track <id> note "<text>"');
      return { kind: "note", ...at, text };
    }
    case "contact": {
      const whom = more.join(" ").trim();
      if (!whom) throw new SourceError('usage: ojs track <id> contact "<who>" (a name and how to reach them, as they give it)');
      return { kind: "contact", ...at, who: whom };
    }
    case "sent-note": {
      const note = pick<NoteKind>(f.note, NOTE_KINDS, "--note");
      if (!note) throw new SourceError(`which note did they send? --note ${NOTE_KINDS.join("|")}`);
      return { kind: "note-sent", ...at, note, ...(f.stage ? { stage: f.stage } : {}), ...(f.to ? { to: f.to } : {}) };
    }
    default:
      throw new SourceError(`unknown "track <id> ${sub}". It takes reply, stages, stage, offer, end, reopen, note, contact or sent-note`);
  }
}

function stageEvent(more: string[], f: Flags, at: { at?: string }, details: { with?: string; format?: string; note?: string }, after: () => string | null | undefined): NewEvent {
  const [ref, action, ...words] = more;
  const type = pick<StageType>(f.type, STAGE_TYPES, "--type");
  if (ref === "add") {
    const name = [action, ...words].filter(Boolean).join(" ").trim();
    if (!name) throw new SourceError('usage: ojs track <id> stage add "<name>" [--type …] [--after <stage> | --first]');
    const a = after();
    return { kind: "stage-add", ...at, id: "", name, ...(type ? { type } : {}), ...(a !== undefined ? { after: a } : {}), ...details };
  }
  if (!ref || !action) throw new SourceError(`usage: ojs track <id> stage <stage> ${STAGE_STATUSES.filter((s) => s !== "planned").join("|")}|rename|move|edit`);
  if (action === "rename") {
    const name = words.join(" ").trim();
    if (!name) throw new SourceError('usage: ojs track <id> stage <stage> rename "<new name>"');
    return { kind: "stage-edit", ...at, id: ref, name };
  }
  if (action === "move") {
    const a = after();
    if (a === undefined) throw new SourceError("say where it goes: --after <stage>, or --first");
    return { kind: "stage-move", ...at, id: ref, after: a };
  }
  if (action === "edit") {
    if (!type && !Object.keys(details).length) throw new SourceError("edit takes --type, --with, --format or --note");
    return { kind: "stage-edit", ...at, id: ref, ...(type ? { type } : {}), ...details };
  }
  const status = pick<StageStatus>(action, STAGE_STATUSES, `track <id> stage ${ref}`);
  if (status === "booked") {
    if (!f.on) throw new SourceError("when is it? --on YYYY-MM-DD or YYYY-MM-DDTHH:MM");
    return { kind: "stage", id: ref, status, on: f.on, ...details };
  }
  return { kind: "stage", ...at, id: ref, status: status!, ...(f["heard-by"] ? { heardBy: f["heard-by"] } : {}), ...details };
}

/** What the JSON shows of one application. */
function view(t: Tracked) {
  const { events, ...rest } = t;
  return { ...rest, events: events.length };
}

const reminders = async (person: string) => reminderSettings((await loadUsualPreferences(personDir(undefined, person)))?.reminders);

/** One due item in plain words, with what to run. */
function dueLine(d: Due, roleId: number): string {
  const how =
    d.nobody ? `nobody to write to yet: a contact there could help (ojs jobs paths ${roleId}), or ojs track ${roleId} contact "<who>" if they have one`
    : d.note ? `draft it with ojs apply draft ${roleId} --kind ${d.note}${d.to.length ? `; to ${d.to.join(" or ")}` : ""}; once sent: ojs track ${roleId} sent-note --note ${d.note}${d.stage ? ` --stage ${d.stage.id}` : ""}`
    : d.kind === "how-did-it-go" ? `ojs track ${roleId} stage ${d.stage!.id} done (or passed, not-passed, or booked --on for a new date); then, while it's fresh, a debrief: ojs interview debrief ${roleId} ${d.stage!.id}`
    : d.kind === "prepare" ? `a brief for it: ojs interview prep ${roleId} ${d.stage!.id}; a practice run: ojs interview practice ${roleId} ${d.stage!.id}`
    : d.kind === "ask-no-reply" ? `only if they say so: ojs track ${roleId} end no-reply`
    : d.kind === "apply-by" ? `still open? ojs jobs check ${roleId}; once sent: ojs apply sent ${roleId}`
    : "";
  return `${d.what}${how ? `\n      ${how}` : ""}`;
}

/** What's coming on one application, due or not. */
function comingText(coming: Due[], roleId: number): string[] {
  if (!coming.length) return [];
  const d = today();
  return ["", "Coming up:", ...coming.filter((x) => !x.until || x.until >= d).map((x) => `  ${isDue(x, d) ? (x.on < d ? `due since ${x.on}` : "due today") : `from ${x.on}`}: ${dueLine(x, roleId)}`)];
}

async function showCommand(app: App, out: Out): Promise<void> {
  const t = await tracked(app.dir);
  const human = [`${app.company}, ${app.title} (${app.roleId})`, ...trackText(t)];
  if (app.adClosed && t.state !== "ended") human.push("Every ad for this job has closed since. That isn't a no: they may still be choosing.");
  if (!t.events.length && !t.sent.length) human.push(`Nothing recorded yet. When they've sent it: ojs apply sent ${app.roleId} --how "…"; when the company replies: ojs track ${app.roleId} reply.`);
  const w = who();
  const all = await searchApplications(personDir(undefined, w.person), searchDir(undefined, w.person));
  const coming = all.applications.find((a) => a.roleId === app.roleId)?.due ?? dueFor(t, { reminders: all.reminders });
  human.push(...comingText(coming, app.roleId));
  out(human.join("\n"), { roleId: app.roleId, company: app.company, title: app.title, adClosed: app.adClosed, ...view(t), coming, history: t.events.map((e) => ({ at: e.at, what: describeEvent(e, t) })) });
}

async function listCommand(out: Out, dueOnly: boolean): Promise<void> {
  const w = who();
  const { reminders: settings, applications: apps } = await searchApplications(personDir(undefined, w.person), searchDir(undefined, w.person));
  const due = dueNow(apps);
  const dueText = due.length ? ["", `Due now (${due.length}):`, ...due.map((d) => `  ${String(d.roleId).padStart(5)}  ${d.company}: ${dueLine(d, d.roleId)}`)] : ["", "Nothing due today."];
  if (dueOnly) return out([`${w.person}, ${w.search}: what's due`, ...dueText.slice(1)].join("\n"), { search: w, due, reminders: settings });
  const rows = apps.map((a) => {
    const t = a.tracked;
    return {
      roleId: a.roleId,
      company: a.company,
      title: a.title,
      state: t.state,
      ...(t.ended ? { outcome: t.ended.outcome } : {}),
      ...(t.next ? { next: { name: t.next.name, status: t.next.status, ...(t.next.on ? { on: t.next.on } : {}) } } : {}),
      ...(t.lastActivity ? { lastActivity: t.lastActivity } : {}),
      adClosed: a.adClosed,
      due: due.filter((d) => d.roleId === a.roleId).length,
    };
  });
  const order: Tracked["state"][] = ["offer", "in-process", "sent", "drafting", "ended"];
  rows.sort((a, b) => order.indexOf(a.state) - order.indexOf(b.state) || (b.lastActivity ?? "").localeCompare(a.lastActivity ?? ""));
  const counts = Object.fromEntries(order.map((s) => [s, rows.filter((r) => r.state === s).length]));
  const label: Record<Tracked["state"], string> = { offer: "offer", "in-process": "in process", sent: "sent, waiting", drafting: "not sent yet", ended: "ended" };
  const human = rows.length
    ? [
        `${w.person}, ${w.search}: ${order.filter((s) => counts[s]).map((s) => `${counts[s]} ${label[s]}`).join(", ")}`,
        ...rows.map((r) => {
          const bits = [r.state === "ended" ? `ended: ${OUTCOME_TEXT[r.outcome!]}` : label[r.state], r.next ? `next: ${r.next.name}${r.next.on ? ` ${showDay(r.next.on)}` : ""}` : "", r.lastActivity ? `last ${r.lastActivity}` : "", r.adClosed && r.state !== "ended" ? "ad closed" : "", r.due ? `${r.due} due` : ""].filter(Boolean);
          return `  ${String(r.roleId).padStart(5)}  ${r.company}, ${r.title}: ${bits.join("; ")}`;
        }),
        ...dueText,
      ]
    : ["No applications in this search yet. They start with ojs apply pack <id>, or ojs track add for one made elsewhere."];
  out(human.join("\n"), { search: w, counts, applications: rows, due, reminders: settings });
}

/** The ads' words for a job, from what's saved: nothing is fetched. */
export function adText(roleId: number): { text: string; full: boolean } {
  const store = openStore(storePath());
  try {
    const r = roleWithAds(store, roleId);
    const best = r ? fullestAd(r.ads, isOwnBoard) : undefined;
    const text = (r?.ads ?? []).map((a) => a.job.description?.trim() ?? "").filter(Boolean).join("\n\n");
    return { text, full: !!best && hasFullText(best.job) };
  } finally {
    store.close();
  }
}

/** The interview plan as the ad describes it: every stage quoted from the ad and checked. */
async function adPlanCommand(app: App, f: Flags, out: Out): Promise<void> {
  const ad = adText(app.roleId);
  if (!ad.text) throw new SourceError(`no ad text saved for this job: ojs jobs show ${app.roleId} reads it, or record the plan as they're told it (track ${app.roleId} stages --yaml …)`);
  if (!f.yaml) {
    const question = `Does this ad say what the interview process is? If it does, list its stages in order, each with the ad's exact words for it (quote), and record them with ojs track ${app.roleId} stages --source ad --yaml ${AD_PLAN_YAML_EXAMPLE}. If it doesn't, give nothing: never guess a process. Show the person the stages first.`;
    const human = [`${app.company}, ${app.title}: the plan from the ad.`, question, ad.full ? "" : `Only part of the ad is saved: ojs jobs show ${app.roleId} reads it in full.`, "", ad.text].filter((l, i) => l || i > 2);
    return out(human.join("\n"), { roleId: app.roleId, question, yamlExample: AD_PLAN_YAML_EXAMPLE, full: ad.full, ad: ad.text });
  }
  const { kept, dropped } = checkAdPlan(parsePlan(f.yaml), ad.text);
  if (!kept.length) throw new SourceError(`none of those stages had a quote found in the ad (${dropped.map((d) => `${d.name}: ${d.why}`).join("; ")}). Quote the ad's exact words, or record the plan as they're told it`);
  const r = await recordEvent(app.dir, { kind: "plan", ...(f.on ? { at: f.on } : {}), source: "ad", stages: kept.map((s) => ({ id: "", ...s })) });
  const w = who();
  const coming = dueFor(r.tracked, { reminders: await reminders(w.person) });
  const human = [
    `${app.company}, ${app.title}: ${describeEvent(r.event, r.tracked)}.`,
    ...dropped.map((d) => `Left out "${d.name}": ${d.why}.`),
    ...r.hints.map((h) => `Note: ${h}`),
    "",
    ...trackText(r.tracked),
    ...comingText(coming, app.roleId),
  ];
  out(human.join("\n"), { roleId: app.roleId, recorded: r.event, dropped, hints: r.hints, ...view(r.tracked), coming });
}

/** How this search's applications went, and the questions it raises. */
async function statsCommand(out: Out): Promise<void> {
  const w = who();
  const { applications: apps } = await searchApplications(personDir(undefined, w.person), searchDir(undefined, w.person));
  const stats = outcomeStats(apps);
  const suggestions = await withStore((store) => pendingSuggestions(store, w.person, w.search, outcomeSuggestions(stats)));
  const human = [`${w.person}, ${w.search}: how the applications went`, ...statsText(stats)];
  if (suggestions.length) {
    human.push("", "Worth asking (one at a time; nothing changes unless they say so):");
    for (const s of suggestions) human.push(`  ${s.says}. ${s.question}`, `    On a yes: ${s.change}. Then ojs track nudge ${s.id} --changed; or --kept to leave it.`);
  }
  out(human.join("\n"), { search: w, stats, suggestions });
}

/** Their answer to a question drawn from the counts. */
async function nudgeCommand(args: string[], f: Flags, out: Out): Promise<void> {
  const id = args[0];
  if (!id || f.changed === f.kept) throw new SourceError("usage: ojs track nudge <suggestion> --changed | --kept (ojs track stats lists them)");
  const w = who();
  const { applications: apps } = await searchApplications(personDir(undefined, w.person), searchDir(undefined, w.person));
  const s = outcomeSuggestions(outcomeStats(apps)).find((x) => x.id === id);
  if (!s) throw new SourceError(`"${id}" isn't a suggestion the counts make now: ojs track stats lists them`);
  const answer = f.changed ? "changed" : "kept";
  await withStore((store) => answerOutcomeNudge(store, { ...w, id, answer, based: s.based }));
  out(`Noted: ${answer === "changed" ? "they'll change how they apply" : "they'll keep going as they are"}. Asked again only after ${ASK_AGAIN_AFTER} more applications.`, { search: w, id, answer, based: s.based });
}

async function withStore<T>(fn: (store: ReturnType<typeof openStore>) => T): Promise<T> {
  const store = openStore(storePath());
  try {
    return fn(store);
  } finally {
    store.close();
  }
}

const slug = (s: string) =>
  s
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");

/** An application made outside ojs: a job with a company and title, saved to this search. */
async function addCommand(f: Flags, out: Out): Promise<void> {
  const w = who();
  const company = f.company?.[0]?.trim();
  const title = f.title?.trim();
  if (!company || !title) throw new SourceError('usage: ojs track add --company "…" --title "…" [--link …] [--sent <date> --how "…"]');
  if (f.link && !/^https?:\/\//i.test(f.link.trim())) throw new SourceError("--link takes the ad's web address (https://…)");
  const sentOn = f.sent ? parseDay(f.sent, { what: "--sent" }) : undefined;
  if (sentOn && sentOn > today()) throw new SourceError(`${sentOn} hasn't happened yet`);
  const job: Job = { id: `self:${slug(company)}:${slug(title)}`, source: "self", board: "self", company, title, locations: [], url: f.link?.trim() ?? "", pay: [] };
  const seenAt = new Date().toISOString();
  const store = openStore(storePath());
  let roleId: number;
  let dir: string;
  let known: string;
  try {
    const saved = saveJobs(store, [job], { seenAt, sighting: (j) => sightingOf(j, new Set(), seenAt), search: w });
    roleId = saved.byJob.get(job.id)!.roleId;
    // They applied: keep it in jobs list with the jobs they chose.
    setRoleState(store, { ...w, roleId, state: "saved", why: "applied outside ojs", by: "person" });
    const r = roleWithAds(store, roleId)!;
    known = r.company;
    dir = applicationDir(personDir(undefined, w.person), w.search, roleId, r.company);
  } finally {
    store.close();
  }
  const sent = sentOn ? await markSent(dir, { how: f.how?.trim() || "on their own", versions: {}, at: sentOn }) : undefined;
  const t = await tracked(dir);
  const human = [
    `Added: ${known}, ${title} (${roleId}).${sent ? ` Sent ${sentOn} (${sent.how}).` : ""}`,
    ...(sent ? [] : [`When they've sent it: ojs apply sent ${roleId} --how "…" (or drafts first: ojs apply pack ${roleId}).`]),
    `Record what happens next with ojs track ${roleId} reply / stages / stage …`,
  ];
  out(human.join("\n"), { roleId, company: known, title, ...(sent ? { sent } : {}), ...view(t) });
}

async function undoCommand(args: string[], f: Flags, out: Out): Promise<void> {
  const id = idOf(args[0], "undo <id> [--yes]");
  const w = who();
  const app = appFor(id, w);
  const r = await undoTrack(app.dir, { yes: f.yes });
  if (!r.event) return out(`Nothing recorded for ${app.company} to undo. (Sending is recorded by apply sent and isn't undone here.)`, { roleId: id, done: false });
  const what = `${describeEvent(r.event, r.tracked)} (${r.event.at})`;
  out(r.done ? [`Taken back: ${what}.`, "", ...trackText(r.tracked)].join("\n") : `This would take back: ${what}. Run again with --yes once they agree.`, { roleId: id, done: r.done, event: r.event, ...view(r.tracked) });
}
