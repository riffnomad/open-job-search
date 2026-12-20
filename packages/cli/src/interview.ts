import { readFile } from "node:fs/promises";
import { join } from "node:path";
import {
  ADJUSTMENTS_RULES,
  aiPolicy,
  askedBefore,
  BEHAVIOURAL_MARKS,
  checkSession,
  forgetSession,
  parseSessionYaml,
  PRACTICE_RULES,
  readSessions,
  saveSession,
  SESSION_YAML_EXAMPLE,
  sessionText,
  STYLES,
  TECHNICAL_MARKS,
  workOn,
  BRIEF_YAML_EXAMPLE,
  checkBrief,
  checkStory,
  COMMON_COMPETENCIES,
  DEBRIEF_YAML_EXAMPLE,
  describeEvent,
  evidencePack,
  findStage,
  loadProfile,
  needsDebrief,
  openStore,
  packText,
  parseBriefYaml,
  parseDebriefYaml,
  parseStoriesYaml,
  PREP_RULES,
  type Profile,
  readBrief,
  readStories,
  recordDebrief,
  removeStory,
  roleWithAds,
  saveBrief,
  savedFacts,
  savedFit,
  saveStories,
  showDay,
  SourceError,
  type Stage,
  type Story,
  type StoryCheck,
  STORY_RULES,
  STORY_YAML_EXAMPLE,
  storyCoverage,
  storyPack,
  storePath,
  toldCounts,
  type Tracked,
  tracked,
  TOLD_OFTEN,
  trackText,
} from "@ojs/core";
import { applyCommand } from "./apply.ts";
import { adText, appFor, type App, who } from "./track.ts";

type Out = (human: string, data: unknown) => void;

interface Flags {
  yaml?: string;
  file?: string;
  yes?: boolean;
  on?: string;
  json?: boolean;
}

export const INTERVIEW_HELP = `Interviews (preparation only: nothing here is for use during an interview):
  interview stories               Their story bank: each story, what it shows, and how often it's been told
  interview stories pack          What a story may draw on: profile entries with IDs, and how to write one
  interview stories add --yaml|--file   Add stories (or replace ones with the same id), each checked against
                                  the entries it cites; a story that fails a check isn't saved
  interview stories remove <id> --yes   Take a story out, on their word
  interview coverage <id>         The job's requirements against their stories: strong, partial or none,
                                  and what to do about each gap
  interview prep <id> [<stage>]   What a brief for the next stage (or the one named) draws on: the stage, the ad's
                                  requirements, coverage, earlier debriefs, and how to write it
  interview prep <id> [<stage>] --yaml|--file   Save the brief, after checking it: ad quotes, where each
                                  question came from, story ids. Kept as prep-<stage>.md beside the application
  interview practice <id> [<stage>]   A practice interview for the next stage (or the one named): what to ask,
                                  what was asked before, what to work on, and how to run it and give feedback
  interview practice <id> [<stage>] --yaml|--file   Save the session after checking it: the fixed marks, every
                                  quote in their own words, at most 2 fixes per answer, no scores
  interview practice <id> sessions | forget <session> --yes   Their sessions for this job; delete one
  interview adjustments <id> [--file <path>]   A request for adjustments (extra time, questions in writing, a
                                  break…): how to write it; with a file, checked and kept like any note, for them to send
  interview debrief <id> <stage> --yaml|--file   After a stage: what was asked, stories told, claims made,
                                  promises, what they cared about, how it went (--on <date>, default today)
`;

async function input(f: Flags, usage: string): Promise<string | undefined> {
  if (f.yaml) return f.yaml;
  if (f.file) return readFile(f.file, "utf8").catch(() => { throw new SourceError(`couldn't read ${f.file}`); });
  if (usage) throw new SourceError(`usage: ${usage}`);
  return undefined;
}

async function profileOrFail(): Promise<Profile> {
  const p = await loadProfile();
  if (!p.roles.length && !p.pastLives.length) throw new SourceError("there's no profile yet: stories are built from it (step 1)");
  return p;
}

const idOf = (s: string | undefined, usage: string) => {
  const id = Number.parseInt(s ?? "", 10);
  if (!(id > 0) || String(id) !== s) throw new SourceError(`usage: ojs interview ${usage} (the job's roleId: ojs track lists them)`);
  return id;
};

export async function interviewCommand(args: string[], f: Flags, out: Out): Promise<void> {
  const [sub, ...rest] = args;
  switch (sub) {
    case "stories":
    case "story":
      return storiesCommand(rest, f, out);
    case "coverage":
      return coverageCommand(rest, out);
    case "prep":
      return prepCommand(rest, f, out);
    case "debrief":
      return debriefCommand(rest, f, out);
    case "practice":
    case "practise":
      return practiceCommand(rest, f, out);
    case "adjustments":
      return adjustmentsCommand(rest, f, out);
    case undefined:
      return out(INTERVIEW_HELP, { help: INTERVIEW_HELP });
    default:
      throw new SourceError(`unknown "interview ${sub}". It takes stories, coverage, prep, practice, adjustments or debrief`);
  }
}

// ---------------------------------------------------------------------------
// Adjustments

const ADJUSTMENTS_YAML_EXAMPLE = `kind: adjustments
lines:
  - {text: "Thank you for inviting me to the panel interview on Tuesday."}
  - {text: "Could I have the questions in writing on the day, and a short break halfway through?"}
  - {text: "Happy to talk it over by phone if that's easier."}`;

async function adjustmentsCommand(args: string[], f: Flags, out: Out): Promise<void> {
  const id = idOf(args[0], "adjustments <id> [--file <path>]");
  if (f.file || f.yaml) return applyCommand(["draft", String(id)], { ...f, kind: "adjustments" } as never, out);
  const app = appFor(id, who());
  const human = [`${app.company}, ${app.title}: a request for adjustments.`, "", ADJUSTMENTS_RULES, "", "Hand it back as YAML, like this:", ADJUSTMENTS_YAML_EXAMPLE, "", `Check and keep it with: ojs interview adjustments ${id} --file <path>. Once they've sent it: ojs track ${id} sent-note --note adjustments`];
  out(human.join("\n"), { roleId: id, rules: ADJUSTMENTS_RULES, yamlExample: ADJUSTMENTS_YAML_EXAMPLE });
}

// ---------------------------------------------------------------------------
// Stories

const sayCheck = (c: StoryCheck) => c.findings.map((x) => `     ${x.level === "block" ? "BLOCK" : "warn "} ${x.part}: ${x.message}`);

function storyLines(s: Story, told?: number): string[] {
  return [`  ${s.id}: ${s.title}${s.shows.length ? ` (shows ${s.shows.join(", ")})` : ""}${told ? `; told ${told}×${told >= TOLD_OFTEN ? ", worth varying" : ""}` : ""}`, `     ${s.result}`];
}

async function storiesCommand(args: string[], f: Flags, out: Out): Promise<void> {
  const [what, ...rest] = args;
  const p = await profileOrFail();
  if (what === "pack") {
    const pack = storyPack(p);
    const stories = await readStories(p.dir);
    const human = [
      packText(pack).replace(/^Job 0: .*\n\n/, ""),
      "",
      stories.length ? `Already in the bank: ${stories.map((s) => s.id).join(", ")}` : "The bank is empty.",
      "",
      STORY_RULES,
      "",
      "Hand stories back as YAML, like this:",
      STORY_YAML_EXAMPLE,
      "",
      "Save with: ojs interview stories add --file <path>",
    ];
    return out(human.join("\n"), { entries: pack.entries, roles: pack.facts.roles, stories: stories.map((s) => s.id), rules: STORY_RULES, competencies: COMMON_COMPETENCIES, yamlExample: STORY_YAML_EXAMPLE });
  }
  if (what === "add") {
    const incoming = parseStoriesYaml((await input(f, "ojs interview stories add --yaml '…' | --file <path>"))!);
    const r = await saveStories(p, incoming);
    const human: string[] = [];
    for (const c of r.checks) {
      human.push(`${c.id}: ${c.blocked ? "not saved" : "saved"}${c.findings.length ? "" : ", every check passes"}`, ...sayCheck(c));
    }
    if (r.refused.length) human.push("", "Fix what's blocked and add it again. A fact the profile doesn't have: ask them, add it to the role file (ojs profile add-bullets), then cite it.");
    return out(human.join("\n"), { saved: r.saved.map((s) => s.id), refused: r.refused, checks: r.checks, stories: r.stories.length });
  }
  if (what === "remove") {
    const id = rest[0];
    if (!id) throw new SourceError("usage: ojs interview stories remove <id> --yes");
    const stories = await readStories(p.dir);
    const s = stories.find((x) => x.id === id);
    if (!s) throw new SourceError(`no story "${id}": ojs interview stories lists them`);
    if (!f.yes) return out(`This would take "${s.title}" out of the bank. Run again with --yes once they agree.`, { id, done: false });
    await removeStory(p.dir, id);
    return out(`Taken out: ${s.title}.`, { id, done: true });
  }
  if (what !== undefined && what !== "list") throw new SourceError(`unknown "interview stories ${what}". It takes pack, add or remove`);
  const stories = await readStories(p.dir);
  const pack = storyPack(p);
  const counts = new Map(toldCounts(stories).map((c) => [c.id, c.told]));
  const checks = stories.map((s) => checkStory(s, pack));
  const human = stories.length
    ? [`${stories.length} stor${stories.length === 1 ? "y" : "ies"}:`, ...stories.flatMap((s, i) => [...storyLines(s, counts.get(s.id)), ...sayCheck(checks[i]!)])]
    : ["No stories yet. They're built from the profile: ojs interview stories pack, then ojs interview stories add."];
  if (checks.some((c) => c.blocked)) human.push("", "A story above no longer matches its entries (the profile changed since): rewrite it from the entries as they are now.");
  out(human.join("\n"), { stories, told: Object.fromEntries(counts), checks });
}

// ---------------------------------------------------------------------------
// A job: coverage and prep

function jobPack(p: Profile, app: App) {
  const w = who();
  const store = openStore(storePath());
  try {
    const facts = savedFacts(store, app.roleId);
    const fit = savedFit(store, w.person, w.search, app.roleId);
    return { pack: evidencePack(p, { roleId: app.roleId, title: app.title, company: app.company }, { ...(facts ? { facts: facts.facts } : {}), ...(fit ? { fit: fit.fit } : {}) }), factsRead: !!facts };
  } finally {
    store.close();
  }
}

async function coverageCommand(args: string[], out: Out): Promise<void> {
  const id = idOf(args[0], "coverage <id>");
  const app = appFor(id, who());
  const p = await profileOrFail();
  const { pack, factsRead } = jobPack(p, app);
  const stories = await readStories(p.dir);
  const cov = storyCoverage(stories, pack);
  const human = [`${app.company}, ${app.title}: the job's requirements against the story bank`];
  if (!factsRead) human.push(`The job's facts haven't been read, so there are no requirements to match: ojs jobs facts ${id} first.`);
  for (const c of cov) human.push(`  ${c.level.padEnd(7)} ${c.requirement.text} (${c.requirement.importance})${c.stories.length ? `: ${c.stories.join(", ")}` : ""}${c.next ? `\n          ${c.next}` : ""}`);
  out(human.join("\n"), { roleId: id, factsRead, coverage: cov });
}

function stageLine(s: Stage): string {
  return [s.name, s.type ? `[${s.type}]` : "", s.on ? `on ${showDay(s.on)}` : s.status, s.with ? `with ${s.with}` : "", s.format ?? ""].filter(Boolean).join(" ");
}

function debriefLines(t: Tracked): string[] {
  return t.debriefs.flatMap((d) => {
    const name = t.stages.find((s) => s.id === d.stage)?.name ?? d.stage;
    return [
      `- After ${name} (${d.at})${d.with ? `, with ${d.with}` : ""}${d.went ? `: ${d.went}` : ""}`,
      ...(d.asked ?? []).map((q) => `    asked: ${q}`),
      ...(d.told ?? []).map((x) => `    told: ${x}`),
      ...(d.claims ?? []).map((x) => `    claimed (stay consistent): ${x}`),
      ...(d.promised ?? []).map((x) => `    promised: ${x}`),
      ...(d.cared ?? []).map((x) => `    they cared about: ${x}`),
    ];
  });
}

async function prepCommand(args: string[], f: Flags, out: Out): Promise<void> {
  const id = idOf(args[0], "prep <id> [<stage>] [--yaml|--file]");
  const app = appFor(id, who());
  const t = await tracked(app.dir);
  const ref = args.slice(1).join(" ").trim();
  const stage = ref ? findStage(t, ref) : t.next;
  if (!stage) throw new SourceError(`no stage to prepare for yet: record it first (ojs track ${id} stage add "<name>", or the whole plan with track ${id} stages)`);
  const p = await profileOrFail();
  const stories = await readStories(p.dir);
  const ad = adText(id);
  const text = await input(f, "");

  if (text !== undefined) {
    const brief = parseBriefYaml(text);
    const checked = checkBrief(brief, { ad: ad.text, stories, tracked: t });
    const human = [`${app.company}, ${app.title}: the brief for ${stage.name}, ${checked.blocked ? "not saved" : "saved"}.`];
    for (const x of checked.findings) human.push(`  ${x.level === "block" ? "BLOCK" : "warn "} ${x.where}: ${x.message}`);
    if (checked.blocked) return out([...human, "", "Fix what's blocked and save it again."].join("\n"), { roleId: id, stage: stage.id, saved: false, findings: checked.findings });
    const files = await saveBrief(app.dir, stage, brief, { company: app.company, title: app.title, stories });
    human.push(`Kept as ${files.textFile}. Go through it with them; it's for preparing, not for use during the interview.`);
    return out(human.join("\n"), { roleId: id, stage: stage.id, saved: true, findings: checked.findings, file: files.textFile });
  }

  const { pack, factsRead } = jobPack(p, app);
  const cov = storyCoverage(stories, pack);
  const earlier = await readBrief(app.dir, stage.id);
  const policy = aiPolicy(ad.text);
  const human = [
    `${app.company}, ${app.title}: preparing for ${stageLine(stage)}`,
    "",
    "## The process so far",
    ...trackText(t),
    "",
    "## What the job asks for, and the stories that answer it",
    ...(factsRead ? cov.map((c) => `- ${c.level}: ${c.requirement.text} (${c.requirement.importance})${c.stories.length ? `: ${c.stories.join(", ")}` : ""}${c.next ? `; ${c.next}` : ""}`) : [`The job's facts haven't been read: ojs jobs facts ${id} first gives the requirements.`]),
    "",
    "## The story bank",
    ...(stories.length ? stories.flatMap((s) => storyLines(s, s.told.length)) : ["Empty: build stories first (ojs interview stories pack), or prepare without them."]),
  ];
  if (t.debriefs.length) human.push("", "## Earlier stages (from their debriefs)", ...debriefLines(t));
  if (policy.length) human.push("", `The ad may set rules on AI: ${policy.map((x) => `"${x}"`).join(" ")} Tell them, and follow the rules.`);
  if (stage.type === "assessment") human.push("", "An assessment or take-home: read the employer's rules on AI before anything else, and follow them. Help them prepare; never do the task for them unless the rules allow it.");
  if (earlier) human.push("", `A brief for this stage was saved ${earlier.saved.slice(0, 10)}: saving again replaces it.`);
  human.push("", "## The ad", ad.text || "No ad text is saved: ask them what they know about the role.", "", PREP_RULES, "", "Hand the brief back as YAML, like this:", BRIEF_YAML_EXAMPLE, "", `Save with: ojs interview prep ${id} ${stage.id} --file <path>`);
  out(human.join("\n"), { roleId: id, stage, coverage: cov, factsRead, stories: stories.map((s) => ({ id: s.id, title: s.title, shows: s.shows, told: s.told.length })), debriefs: t.debriefs, aiPolicy: policy, ...(earlier ? { earlier } : {}), ad: ad.text, rules: PREP_RULES, yamlExample: BRIEF_YAML_EXAMPLE });
}

// ---------------------------------------------------------------------------
// Debrief

async function debriefCommand(args: string[], f: Flags, out: Out): Promise<void> {
  const id = idOf(args[0], "debrief <id> <stage> --yaml|--file");
  const app = appFor(id, who());
  const ref = args.slice(1).join(" ").trim();
  const t = await tracked(app.dir);
  if (!ref) {
    const waiting = needsDebrief(t);
    throw new SourceError(`which stage? ojs interview debrief ${id} <stage> --yaml '…'${waiting.length ? ` (not debriefed yet: ${waiting.map((s) => `${s.name} (${s.id})`).join(", ")})` : ""}. Like this:\n${DEBRIEF_YAML_EXAMPLE}`);
  }
  const debrief = parseDebriefYaml((await input(f, `ojs interview debrief ${id} <stage> --yaml '…'. Like this:\n${DEBRIEF_YAML_EXAMPLE}`))!);
  const p = await loadProfile();
  const r = await recordDebrief(app.dir, p.dir, { roleId: id, stage: ref, debrief, ...(f.on ? { at: f.on } : {}) });
  const human = [`${app.company}, ${app.title}: ${describeEvent(r.event, r.tracked)} (${r.event.at}).`, ...r.hints.map((h) => `Note: ${h}`)];
  const d = r.event.kind === "debrief" ? r.event : undefined;
  if (d?.promised?.length) human.push(`They promised: ${d.promised.join("; ")}. Worth a reminder to themselves.`);
  human.push(`The next stage's brief will use it (ojs interview prep ${id}), and so will a thank-you (ojs apply draft ${id} --kind thanks).`);
  out(human.join("\n"), { roleId: id, recorded: r.event, hints: r.hints, debriefs: r.tracked.debriefs, file: join(app.dir, "track.json") });
}

// ---------------------------------------------------------------------------
// Practice

async function practiceCommand(args: string[], f: Flags, out: Out): Promise<void> {
  const id = idOf(args[0], "practice <id> [<stage>] [--yaml|--file] | sessions | forget <session> --yes");
  const app = appFor(id, who());
  const sessions = await readSessions(app.dir);
  if (args[1] === "sessions") {
    const human = sessions.length ? sessions.flatMap((x) => [...sessionText(x), ""]) : [`No practice sessions for ${app.company} yet: ojs interview practice ${id}.`];
    return out(human.join("\n").trim(), { roleId: id, sessions });
  }
  if (args[1] === "forget") {
    const sid = args[2];
    if (!sid || !sessions.some((x) => x.id === sid)) throw new SourceError(`which session? ${sessions.map((x) => x.id).join(", ") || "there are none"}`);
    if (!f.yes) return out(`This would delete practice session ${sid}, with their answers. Run again with --yes once they agree.`, { roleId: id, session: sid, done: false });
    await forgetSession(app.dir, sid);
    return out(`Deleted practice session ${sid}.`, { roleId: id, session: sid, done: true });
  }
  const t = await tracked(app.dir);
  const ref = args.slice(1).join(" ").trim();
  const stage = ref ? findStage(t, ref) : t.next;
  const p = await profileOrFail();
  const stories = await readStories(p.dir);
  const { pack, factsRead } = jobPack(p, app);
  const asked = askedBefore(sessions, t);
  const text = await input(f, "");

  if (text !== undefined) {
    const session = parseSessionYaml(text);
    const checked = checkSession(session, { stories, pack, asked: asked.practice });
    const human = [`${app.company}, ${app.title}: practice${stage ? ` for ${stage.name}` : ""}, ${checked.blocked ? "not saved" : "saved"}.`];
    for (const x of checked.findings) human.push(`  ${x.level === "block" ? "BLOCK" : "warn "} ${x.where}: ${x.message}`);
    if (checked.blocked) return out([...human, "", "Fix what's blocked and save it again. Quotes are their words exactly as they said them."].join("\n"), { roleId: id, saved: false, findings: checked.findings });
    const saved = await saveSession(app.dir, session, stage ? { stage: stage.id } : {});
    human.push(`Kept as ${saved.file}.`, "", ...sessionText(saved));
    return out(human.join("\n"), { roleId: id, saved: true, session: saved.id, findings: checked.findings, file: saved.file });
  }

  const cov = storyCoverage(stories, pack);
  const weak = cov.filter((c) => c.level === "none");
  const work = workOn(sessions);
  const human = [
    `${app.company}, ${app.title}: a practice interview${stage ? ` for ${stage.name}${stage.type ? ` [${stage.type}]` : ""}${stage.with ? ` with ${stage.with}` : ""}` : ""}`,
    "",
    "## What the job asks for",
    ...(factsRead ? cov.map((c) => `- ${c.requirement.id} (${c.requirement.importance}) ${c.requirement.text}: ${c.level}${c.stories.length ? ` (${c.stories.join(", ")})` : ""}`) : [`The job's facts haven't been read: ojs jobs facts ${id} first gives the requirements.`]),
    ...(weak.length ? ["", `A weak spot to include: ${weak[0]!.requirement.text}`] : []),
    "",
    "## Their stories",
    ...(stories.length ? stories.flatMap((x) => storyLines(x, x.told.length)) : ["None yet: answers can still be practised; build stories after (ojs interview stories pack)."]),
  ];
  if (asked.practice.length || asked.real.length) human.push("", "## Asked before (vary from these)", ...asked.practice.map((q) => `- in practice: ${q}`), ...asked.real.map((q) => `- in the real interview: ${q}`));
  if (work.next.length || work.weakest.length) human.push("", "## To work on, from earlier sessions", ...work.next.map((x) => `- ${x}`), ...work.weakest.map((w) => `- ${w.mark}: not fully there in ${w.missing} answer${w.missing === 1 ? "" : "s"}`));
  human.push(
    "",
    `## Marks: behavioural (${Object.entries(BEHAVIOURAL_MARKS).map(([k, v]) => `${k}: ${v}`).join("; ")})`,
    `## Marks: technical or case (${Object.entries(TECHNICAL_MARKS).map(([k, v]) => `${k}: ${v}`).join("; ")})`,
    `Styles: ${STYLES.join(", ")} (neutral unless they choose).`,
    "",
    PRACTICE_RULES,
    "",
    "Save the session as YAML, like this:",
    SESSION_YAML_EXAMPLE,
    "",
    `Save with: ojs interview practice ${id}${stage ? ` ${stage.id}` : ""} --file <path>`,
  );
  out(human.join("\n"), { roleId: id, ...(stage ? { stage } : {}), coverage: cov, factsRead, stories: stories.map((x) => ({ id: x.id, title: x.title, shows: x.shows })), askedBefore: asked, workOn: work, marks: { behavioural: BEHAVIOURAL_MARKS, technical: TECHNICAL_MARKS }, styles: STYLES, rules: PRACTICE_RULES, yamlExample: SESSION_YAML_EXAMPLE, sessions: sessions.map((x) => x.id) });
}
