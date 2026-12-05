/**
 * A one-page brief for the next stage of an application: what it is, the
 * likeliest questions and the story that answers each, questions to ask
 * them, and what to expect. The agent writes it from the prep pack; code
 * checks it before it's kept beside the application.
 *
 * Every likely question says where it came from (the ad, an earlier stage's
 * debrief, the kind of stage, or a guess), and a quote from the ad must be
 * in the ad. Why this company comes from the ad's words or the person's own.
 * Nothing in it is for use during the interview itself: it's preparation.
 *
 * Code only, no AI.
 */
import { readFile, rename, writeFile, mkdir } from "node:fs/promises";
import { join } from "node:path";
import { parse as parseYaml } from "yaml";
import { z } from "zod";
import { findQuote } from "../jobs/quotes.ts";
import { SourceError } from "../jobs/source.ts";
import { DEBRIEF_YAML_EXAMPLE, type Debrief, recordEvent, showDay, type Stage, type Tracked, type TrackRecorded } from "../apply/track.ts";
import { markTold, readStories, type Story, unknownStories } from "./stories.ts";

export const QUESTION_FROM = ["ad", "debrief", "stage", "inferred"] as const;
export type QuestionFrom = (typeof QUESTION_FROM)[number];

export const Brief = z.object({
  /** Format and logistics: how to join, how long, who, what to bring. */
  logistics: z.string().optional(),
  /** Why this company: each line quotes the ad, or is the person's own words. */
  why: z.array(z.object({ text: z.string().min(1), quote: z.string().optional(), own: z.boolean().optional() })).default([]),
  /** The likeliest questions, each with where it came from and the story that answers it. */
  questions: z
    .array(
      z.object({
        q: z.string().min(1),
        from: z.enum(QUESTION_FROM),
        /** The ad's words, for a question from the ad. */
        quote: z.string().optional(),
        /** A story id from the bank, when one answers it. */
        story: z.string().optional(),
      }),
    )
    .min(1, "a brief needs the likeliest questions"),
  /** Questions to ask them: not ones the ad already answers. */
  ask: z.array(z.string().min(1)).default([]),
  /** Adjustments agreed with the employer, if they asked for any. */
  adjustments: z.string().optional(),
  /** For this kind of stage: a presentation's timing, a technical stage's topics, a take-home's rules on AI. */
  extras: z.array(z.string().min(1)).default([]),
  /** A short, calm note: what to expect, and that a pause to think is fine. */
  calm: z.string().optional(),
});
export type Brief = z.infer<typeof Brief>;

export const BRIEF_YAML_EXAMPLE = `logistics: "Video call, 45 minutes, with the hiring manager; link in the invite"
why:
  - {text: "They're moving planning off spreadsheets, which is what I did at Northwind", quote: "replace our spreadsheet-based planning"}
  - {text: "I want a smaller team where I can own a whole service", own: true}
questions:
  - {q: "Tell me about a system you rebuilt", from: ad, quote: "experience modernising legacy systems", story: route-planner}
  - {q: "What would you do in your first 90 days?", from: stage}
  - {q: "Why are you leaving?", from: inferred}
ask: ["What would success look like in the first six months?", "How is on-call shared?"]
extras: ["Have one question about their roadmap ready"]
calm: "It's a conversation about work you've done. Pausing to think before answering is fine."`;

const problems = (e: z.ZodError) => e.issues.map((i) => `${i.path.join(".") || "brief"}: ${i.message}`).join("; ");

export function parseBriefYaml(text: string): Brief {
  let raw: unknown;
  try {
    raw = parseYaml(text);
  } catch (e) {
    throw new SourceError(`that isn't valid YAML: ${(e as Error).message.split("\n")[0]}`);
  }
  const r = Brief.safeParse(raw ?? {});
  if (!r.success) throw new SourceError(`that brief isn't valid: ${problems(r.error)}. Like this:\n${BRIEF_YAML_EXAMPLE}`);
  return r.data;
}

export interface BriefFinding {
  where: string;
  level: "block" | "warn";
  message: string;
}

/** Questions to ask them: careers services advise three to five. */
export const ASK_MIN = 3;
export const ASK_MAX = 5;
/** The likeliest questions: enough to prepare, few enough to remember. */
export const QUESTIONS_MAX = 8;

/**
 * Checks a brief: quotes from the ad are in it, question sources hold,
 * story ids are in the bank, why-this-company lines are the ad's or theirs.
 */
export function checkBrief(b: Brief, ctx: { ad: string; stories: Story[]; tracked: Tracked }): { findings: BriefFinding[]; blocked: boolean } {
  const findings: BriefFinding[] = [];
  const add = (where: string, level: BriefFinding["level"], message: string) => findings.push({ where, level, message });
  const quoteOk = (q: string) => (ctx.ad ? findQuote(ctx.ad, q) : { ok: false as const, why: "not checkable: no ad text is saved" });

  b.why.forEach((w, i) => {
    const where = `why ${i + 1}`;
    if (w.own) return;
    if (!w.quote) return add(where, "block", "quote the ad's words it rests on, or mark it as their own words (own: true, once they've said it)");
    const m = quoteOk(w.quote);
    if (!m.ok) add(where, "block", `the quote is ${m.why}`);
  });

  b.questions.forEach((q, i) => {
    const where = `question ${i + 1}`;
    if (q.from === "ad") {
      if (!q.quote) add(where, "block", "a question from the ad needs the ad's words (quote)");
      else {
        const m = quoteOk(q.quote);
        if (!m.ok) add(where, "block", `the quote is ${m.why}`);
      }
    }
    if (q.from === "debrief" && !ctx.tracked.debriefs.length) add(where, "block", "no debrief is recorded for this application: say where it came from instead");
    if (q.story && !ctx.stories.some((s) => s.id === q.story)) add(where, "block", `no story "${q.story}" in the bank (${ctx.stories.map((s) => s.id).join(", ") || "none yet"})`);
  });
  if (b.questions.length > QUESTIONS_MAX) add("questions", "warn", `${b.questions.length} questions: the ${QUESTIONS_MAX} likeliest are easier to prepare`);
  const unanswered = b.questions.filter((q) => !q.story && q.from !== "stage").length;
  if (unanswered) add("questions", "warn", `${unanswered} question${unanswered === 1 ? " has" : "s have"} no story: find one in the bank, make one from the profile, or note how they'd answer`);

  if (b.ask.length < ASK_MIN || b.ask.length > ASK_MAX) add("ask", "warn", `${b.ask.length} questions to ask them: ${ASK_MIN} to ${ASK_MAX} works best (not ones the ad answers)`);
  return { findings, blocked: findings.some((f) => f.level === "block") };
}

/** The brief's file for a stage, in the application folder. */
export const briefFile = (stageId: string) => `prep-${stageId}.json`;
export const briefTextFile = (stageId: string) => `prep-${stageId}.md`;

export interface SavedBrief {
  stage: string;
  saved: string;
  brief: Brief;
}

/** Keeps the brief for a stage (replacing an earlier one), and a plain-text copy to read. */
export async function saveBrief(dir: string, stage: Stage, brief: Brief, o: { now?: Date; company: string; title: string; stories: Story[] }): Promise<{ file: string; textFile: string }> {
  await mkdir(dir, { recursive: true });
  const saved: SavedBrief = { stage: stage.id, saved: (o.now ?? new Date()).toISOString(), brief };
  const file = join(dir, briefFile(stage.id));
  await writeFile(`${file}.tmp`, JSON.stringify(saved, null, 2) + "\n");
  await rename(`${file}.tmp`, file);
  const textFile = join(dir, briefTextFile(stage.id));
  await writeFile(textFile, briefText(brief, stage, o).join("\n") + "\n");
  return { file, textFile };
}

export async function readBrief(dir: string, stageId: string): Promise<SavedBrief | undefined> {
  try {
    return JSON.parse(await readFile(join(dir, briefFile(stageId)), "utf8")) as SavedBrief;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw e;
  }
}

const FROM_TEXT: Record<QuestionFrom, string> = { ad: "from the ad", debrief: "asked before", stage: "usual for this stage", inferred: "a guess" };

/** The brief as a page to read. */
export function briefText(b: Brief, stage: Stage, o: { company: string; title: string; stories: Story[] }): string[] {
  const story = (id?: string) => (id ? o.stories.find((s) => s.id === id) : undefined);
  const lines = [`# ${stage.name}: ${o.company}, ${o.title}`, ""];
  const when = [stage.on ? showDay(stage.on) : "", stage.with ? `with ${stage.with}` : "", stage.format ?? ""].filter(Boolean).join(", ");
  if (when) lines.push(when, "");
  if (b.logistics) lines.push("## Logistics", b.logistics, "");
  if (b.adjustments) lines.push("## Adjustments agreed", b.adjustments, "");
  if (b.why.length) lines.push("## Why them", ...b.why.map((w) => `- ${w.text}${w.quote ? ` (the ad: "${w.quote}")` : ""}`), "");
  lines.push("## Likely questions");
  for (const q of b.questions) {
    const s = story(q.story);
    lines.push(`- ${q.q} _(${FROM_TEXT[q.from]})_${s ? `\n  Story: ${s.title}. ${s.result}` : ""}`);
  }
  lines.push("");
  if (b.ask.length) lines.push("## To ask them", ...b.ask.map((a) => `- ${a}`), "");
  if (b.extras.length) lines.push("## For this stage", ...b.extras.map((x) => `- ${x}`), "");
  if (b.calm) lines.push("## Before you start", b.calm, "");
  lines.push("Notes to prepare with, not a script. Not for use during the interview.");
  return lines;
}

/** Stages that have happened with no debrief yet, newest first. */
export function needsDebrief(t: Tracked): Stage[] {
  return t.stages.filter((s) => s.doneAt && !t.debriefs.some((d) => d.stage === s.id)).reverse();
}

/** How the agent writes a brief: the rules the checks hold them to. */
export const PREP_RULES = `How to write the brief:
- The likeliest 5 or 6 questions, each with from: ad (with the ad's exact words as quote), debrief (asked at an earlier stage), stage (usual for this kind of stage) or inferred (a guess; say so). Start from the requirements the ad stresses and anything an earlier debrief says they cared about.
- For each, the story from the bank that answers it (story: its id). Where none does, say so: a story can be made from the profile, or they note how they'd answer. Never invent experience.
- why: two or three lines on why this company, each quoting the ad, or their own words (own: true) once they've said it.
- ask: three to five questions for them that the ad doesn't answer.
- extras for the kind of stage: a presentation (timing, a run-through out loud), a technical or case stage (the format, topics to revise), a take-home (read their rules on AI first, and follow them).
- adjustments: only if they've agreed some with the employer.
- calm: two lines on what to expect. A pause to think is fine.
- It's preparation. Nothing here is for reading out, or for use during the interview.`;

// ---------------------------------------------------------------------------
// Debriefs

const DebriefInput = z.object({
  asked: z.array(z.string()).optional(),
  told: z.array(z.string()).optional(),
  claims: z.array(z.string()).optional(),
  promised: z.array(z.string()).optional(),
  with: z.string().optional(),
  cared: z.array(z.string()).optional(),
  went: z.string().optional(),
  note: z.string().optional(),
});

/** A debrief written as YAML by the agent, from what the person says. */
export function parseDebriefYaml(text: string): Debrief {
  let raw: unknown;
  try {
    raw = parseYaml(text);
  } catch (e) {
    throw new SourceError(`that isn't valid YAML: ${(e as Error).message.split("\n")[0]}`);
  }
  const r = DebriefInput.safeParse(raw ?? {});
  if (!r.success) throw new SourceError(`that debrief isn't valid: ${problems(r.error)}. Like this:\n${DEBRIEF_YAML_EXAMPLE}`);
  return r.data;
}

/**
 * Records a debrief after a stage, and notes in the story bank which stories
 * were told there. Story ids are checked before anything is written.
 */
export async function recordDebrief(appDir: string, profileDir: string, o: { roleId: number; stage: string; debrief: Debrief; at?: string; now?: Date }): Promise<TrackRecorded> {
  const stories = await readStories(profileDir);
  const missing = unknownStories(stories, o.debrief.told ?? []);
  if (missing.length) throw new SourceError(`no story ${missing.map((m) => `"${m}"`).join(", ")} in the bank (${stories.map((s) => s.id).join(", ") || "none yet"}): add it first, or leave it out of told`);
  const r = await recordEvent(appDir, { kind: "debrief", stage: o.stage, ...o.debrief, ...(o.at ? { at: o.at } : {}) }, o.now ? { now: o.now } : {});
  if (r.event.kind === "debrief" && r.event.told?.length) await markTold(profileDir, r.event.told, { app: o.roleId, stage: r.event.stage, on: r.event.at.slice(0, 10) });
  return r;
}
