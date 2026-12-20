/**
 * A practice interview, run in the chat: the agent asks as the interviewer,
 * one question at a time, probes what an answer left out, and gives
 * feedback only after the session. The session is kept beside the
 * application, so the next one starts from what to work on and asks
 * different questions.
 *
 * Feedback works when it's about the answer, specific and short, and can
 * backfire when it's about the person or a grade. So there's no score: each
 * answer is marked on a fixed list (present, partial or missing), every mark
 * that credits something quotes the person's own words, and there are at
 * most two fixes per answer. A suggested outline is built from their stories
 * or profile entries, checked like a story, never invented. One redo of the
 * weakest answer, then stop.
 *
 * Code only, no AI.
 */
import { mkdir, readdir, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { parse as parseYaml } from "yaml";
import { z } from "zod";
import { checkDraft } from "../apply/checks.ts";
import type { EvidencePack } from "../apply/entries.ts";
import type { Tracked } from "../apply/track.ts";
import { findQuote, normaliseForQuote } from "../jobs/quotes.ts";
import { SourceError } from "../jobs/source.ts";
import type { Story } from "./stories.ts";
import { writeAtomic } from "../files.ts";

/** What a behavioural answer is marked on. */
export const BEHAVIOURAL_MARKS = {
  answered: "answered the question asked",
  structure: "a clear situation, action and result",
  specifics: "specific detail, not generalities",
  ownership: "what they did themselves (I, not only we)",
  result: "what changed, and how they know",
  relevance: "relevant to what the job asks for",
  length: "a length that fits (about two minutes)",
} as const;
/** What a technical or case answer is marked on. */
export const TECHNICAL_MARKS = {
  clarified: "clarified the problem before solving it",
  approach: "a structured approach, said out loud",
  tradeoffs: "weighed the trade-offs",
  correctness: "a sound answer",
  communication: "clear to follow",
} as const;
/** unclear: it can't be told from what they said. Neither credit nor something to fix. */
export const MARK_LEVELS = ["present", "partial", "missing", "unclear"] as const;
export const STYLES = ["neutral", "friendly", "tough"] as const;
export const READINESS = ["low", "medium", "high"] as const;
/** The most fixes per answer: more discourages and gets lost. */
export const FIXES_MAX = 2;

const Mark = z.strictObject({
  level: z.enum(MARK_LEVELS),
  /** Their own words that show it: needed for present and partial. */
  quote: z.string().optional(),
});

const Fix = z.strictObject({
  /** What to change, about the answer, not the person. */
  text: z.string().min(1),
  /** The line of theirs it's about. */
  quote: z.string().min(1, "a fix quotes the line of theirs it's about"),
});

/** A better shape for the answer, from their own stories or entries: never new facts. */
const Outline = z.strictObject({
  text: z.string().min(1),
  story: z.string().optional(),
  from: z.array(z.string().min(1)).default([]),
});

const Answered = z.strictObject({
  answer: z.string().min(1, "their answer, in their words"),
  marks: z.record(z.string(), Mark),
  fixes: z.array(Fix).default([]),
  /** One thing to keep doing, with their words. */
  keep: z.strictObject({ text: z.string().min(1), quote: z.string().min(1) }).optional(),
  outline: Outline.optional(),
});

const Question = Answered.extend({
  q: z.string().min(1),
  kind: z.enum(["behavioural", "technical"]).default("behavioural"),
  /** The job requirement it tests, by id, when it tests one. */
  requirement: z.string().optional(),
  /** A story id they told. */
  story: z.string().optional(),
  /** Follow-ups asked, and what they said. */
  probes: z.array(z.strictObject({ q: z.string().min(1), answer: z.string().min(1) })).default([]),
});

export const Session = z.strictObject({
  style: z.enum(STYLES).default("neutral"),
  /** A time limit per answer, in minutes, if they chose one. */
  minutes: z.number().positive().optional(),
  questions: z.array(Question).min(1, "a session needs the questions asked"),
  /** One redo of the weakest answer: which question (from 1), and the new answer, marked the same way. */
  redo: Answered.extend({ of: z.number().int().positive() }).optional(),
  /** At most a word per competency, always with the reason. */
  readiness: z.array(z.strictObject({ for: z.string().min(1), level: z.enum(READINESS), why: z.string().min(1) })).default([]),
  /** What to work on next time. */
  next: z.array(z.string().min(1)).default([]),
});
export type Session = z.infer<typeof Session>;
type AnsweredT = z.infer<typeof Answered>;

export const SESSION_YAML_EXAMPLE = `style: neutral
questions:
  - q: "Tell me about a system you rebuilt."
    requirement: r1
    story: route-planner
    answer: "We had a planner that took forever, so I rewrote it in TypeScript and it got much faster."
    probes:
      - {q: "How much faster?", answer: "From 40 minutes to 3 per depot."}
    marks:
      answered: {level: present, quote: "I rewrote it in TypeScript"}
      structure: {level: partial, quote: "We had a planner that took forever"}
      specifics: {level: partial, quote: "From 40 minutes to 3 per depot"}
      ownership: {level: present, quote: "I rewrote it"}
      result: {level: partial, quote: "it got much faster"}
      relevance: {level: present, quote: "rewrote it in TypeScript"}
      length: {level: present}
    fixes:
      - {text: "Lead with the number: say 40 minutes to 3 in the first answer, not only when asked", quote: "it got much faster"}
    keep: {text: "Saying what you did yourself", quote: "I rewrote it"}
    outline: {text: "Planning took 40 minutes per depot; I rebuilt the planner; it fell to 3 minutes.", story: route-planner}
redo:
  of: 1
  answer: "Depots spent 40 minutes planning each morning. I rebuilt the planner in TypeScript, and it fell to 3 minutes per depot."
  marks: {answered: {level: present, quote: "I rebuilt the planner"}, structure: {level: present, quote: "Depots spent 40 minutes"}, specifics: {level: present, quote: "3 minutes per depot"}, ownership: {level: present, quote: "I rebuilt"}, result: {level: present, quote: "fell to 3 minutes"}, relevance: {level: present, quote: "rebuilt the planner"}, length: {level: present}}
readiness:
  - {for: "delivering at pace", level: medium, why: "the story is strong once the number comes first"}
next: ["Lead with the result", "A story about mentoring: none yet"]`;

const problems = (e: z.ZodError) => e.issues.map((i) => `${i.path.join(".") || "session"}: ${i.message}`).join("; ");

/** A session written as YAML by the agent. No scores: an unknown field (score, rating) is refused. */
export function parseSessionYaml(text: string): Session {
  let raw: unknown;
  try {
    raw = parseYaml(text);
  } catch (e) {
    throw new SourceError(`that isn't valid YAML: ${(e as Error).message.split("\n")[0]}`);
  }
  const r = Session.safeParse(raw ?? {});
  if (!r.success) throw new SourceError(`that session isn't valid: ${problems(r.error)}. There are no scores: marks, quotes and fixes only. Like this:\n${SESSION_YAML_EXAMPLE}`);
  return r.data;
}

export interface SessionFinding {
  where: string;
  level: "block" | "warn";
  message: string;
}

const same = (a: string, b: string) => normaliseForQuote(a).replace(/[^\p{L}\p{N} ]/gu, "") === normaliseForQuote(b).replace(/[^\p{L}\p{N} ]/gu, "");

/**
 * Checks a session: the fixed marks for its kind, every quote in the
 * person's own words, at most two fixes, outlines from their stories or
 * entries, story and requirement ids known, and questions not repeated from
 * an earlier session.
 */
export function checkSession(s: Session, ctx: { stories: Story[]; pack: EvidencePack; asked?: string[] }): { findings: SessionFinding[]; blocked: boolean } {
  const findings: SessionFinding[] = [];
  const add = (where: string, level: SessionFinding["level"], message: string) => findings.push({ where, level, message });
  const storyIds = new Set(ctx.stories.map((x) => x.id));
  const requirements = new Set([...ctx.pack.requirements, ...ctx.pack.gaps].map((r) => r.id));

  const checkAnswered = (where: string, a: AnsweredT, kind: "behavioural" | "technical", heard: string) => {
    const want = Object.keys(kind === "technical" ? TECHNICAL_MARKS : BEHAVIOURAL_MARKS);
    const have = Object.keys(a.marks);
    const missing = want.filter((k) => !have.includes(k));
    const extra = have.filter((k) => !want.includes(k));
    if (missing.length || extra.length) add(where, "block", `a ${kind} answer is marked on ${want.join(", ")}${missing.length ? `; missing ${missing.join(", ")}` : ""}${extra.length ? `; not on the list: ${extra.join(", ")}` : ""}`);
    const inHeard = (q: string) => findQuote(heard, q);
    for (const [k, m] of Object.entries(a.marks)) {
      if (m.level === "missing" || m.level === "unclear" || k === "length") continue;
      if (!m.quote) add(`${where}, ${k}`, "block", `marked ${m.level}: quote their words that show it`);
      else {
        const f = inHeard(m.quote);
        if (!f.ok) add(`${where}, ${k}`, "block", `the quote is ${f.why} of what they said`);
      }
    }
    if (a.fixes.length > FIXES_MAX) add(where, "block", `${a.fixes.length} fixes: at most ${FIXES_MAX}, the ones that matter most`);
    a.fixes.forEach((x, i) => {
      const f = inHeard(x.quote);
      if (!f.ok) add(`${where}, fix ${i + 1}`, "block", `the quote is ${f.why} of what they said`);
      if (/\byou(?:'re| are)\b/i.test(x.text)) add(`${where}, fix ${i + 1}`, "warn", "about the person: say what to change in the answer instead");
    });
    if (a.keep) {
      const f = inHeard(a.keep.quote);
      if (!f.ok) add(`${where}, keep`, "block", `the quote is ${f.why} of what they said`);
    }
    if (a.outline) {
      const o = a.outline;
      if (o.story && !storyIds.has(o.story)) add(`${where}, outline`, "block", `no story "${o.story}" in the bank`);
      const from = [...o.from, ...(o.story ? (ctx.stories.find((x) => x.id === o.story)?.from ?? []) : [])];
      if (!from.length) add(`${where}, outline`, "block", "an outline is built from their stories or profile entries: give story or from");
      else {
        const r = checkDraft({ kind: "answers", lines: [{ section: "outline", text: o.text, from }] }, { pack: ctx.pack });
        for (const f of r.findings) add(`${where}, outline`, f.level, f.message);
      }
    }
  };

  s.questions.forEach((q, i) => {
    const where = `question ${i + 1}`;
    const heard = [q.answer, ...q.probes.map((p) => p.answer)].join("\n");
    checkAnswered(where, q, q.kind, heard);
    if (q.story && !storyIds.has(q.story)) add(where, "block", `no story "${q.story}" in the bank`);
    if (q.requirement && !requirements.has(q.requirement)) add(where, "warn", `"${q.requirement}" isn't one of the job's requirements`);
    if ((ctx.asked ?? []).some((a) => same(a, q.q))) add(where, "warn", "asked in an earlier session: vary the questions");
    if (q.probes.length > 2) add(where, "warn", `${q.probes.length} follow-ups: one or two, chosen by what the answer left out`);
  });

  if (s.redo) {
    const q = s.questions[s.redo.of - 1];
    if (!q) add("redo", "block", `there's no question ${s.redo.of}`);
    else checkAnswered("redo", s.redo, q.kind, s.redo.answer);
  }
  if (s.questions.length > 8) add("questions", "warn", `${s.questions.length} questions: four to six makes a session they can take in`);
  return { findings, blocked: findings.some((f) => f.level === "block") };
}

// ---------------------------------------------------------------------------
// Keeping sessions

export const PRACTICE_DIR = "practice";

export interface SavedSession {
  /** `<stage>-<n>`, or `general-<n>` when not for a stage. */
  id: string;
  stage?: string;
  saved: string;
  session: Session;
}

async function sessionFiles(appDir: string): Promise<string[]> {
  try {
    return (await readdir(join(appDir, PRACTICE_DIR))).filter((f) => f.endsWith(".json")).sort();
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw e;
  }
}

/** Every practice session for an application, oldest first. */
export async function readSessions(appDir: string): Promise<SavedSession[]> {
  const out: SavedSession[] = [];
  for (const f of await sessionFiles(appDir)) out.push(JSON.parse(await readFile(join(appDir, PRACTICE_DIR, f), "utf8")) as SavedSession);
  return out.sort((a, b) => a.saved.localeCompare(b.saved));
}

/** Keeps a session (their answers too: the quote checks need them; it's under data/, never committed). */
export async function saveSession(appDir: string, session: Session, o: { stage?: string; now?: Date } = {}): Promise<SavedSession & { file: string }> {
  const dir = join(appDir, PRACTICE_DIR);
  await mkdir(dir, { recursive: true });
  const prefix = o.stage ?? "general";
  // One past the highest, not a count: after one is deleted, a count would name one that's still there.
  const n = Math.max(0, ...(await sessionFiles(appDir)).map((f) => (f.startsWith(`${prefix}-`) ? Number(/^(\d+)\.json$/.exec(f.slice(prefix.length + 1))?.[1] ?? 0) : 0))) + 1;
  const saved: SavedSession = { id: `${prefix}-${n}`, ...(o.stage ? { stage: o.stage } : {}), saved: (o.now ?? new Date()).toISOString(), session };
  const file = join(dir, `${saved.id}.json`);
  await writeAtomic(file, JSON.stringify(saved, null, 2) + "\n");
  return { ...saved, file };
}

/** Deletes a session, on their word. */
export async function forgetSession(appDir: string, id: string): Promise<void> {
  const file = join(appDir, PRACTICE_DIR, `${id}.json`);
  try {
    await rm(file);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") throw new SourceError(`no practice session "${id}"`);
    throw e;
  }
}

/** Questions already asked for this application: in practice and, from debriefs, for real. */
export function askedBefore(sessions: SavedSession[], t: Tracked): { practice: string[]; real: string[] } {
  return { practice: sessions.flatMap((s) => s.session.questions.map((q) => q.q)), real: t.debriefs.flatMap((d) => d.asked ?? []) };
}

/** What earlier sessions said to work on, newest first, and the marks still missing most often. */
export function workOn(sessions: SavedSession[]): { next: string[]; weakest: { mark: string; missing: number }[] } {
  const next = [...sessions].reverse().flatMap((s) => s.session.next);
  const count = new Map<string, number>();
  for (const s of sessions) for (const q of s.session.questions) for (const [k, m] of Object.entries(q.marks)) if (m.level === "partial" || m.level === "missing") count.set(k, (count.get(k) ?? 0) + 1);
  const weakest = [...count.entries()].map(([mark, missing]) => ({ mark, missing })).sort((a, b) => b.missing - a.missing).slice(0, 3);
  return { next: [...new Set(next)], weakest };
}

/** A session in plain words: per question, the marks, fixes and what to keep. */
export function sessionText(s: SavedSession): string[] {
  const lines = [`Practice ${s.id} (${s.saved.slice(0, 10)}, ${s.session.style})`];
  s.session.questions.forEach((q, i) => {
    const marks = Object.entries(q.marks).map(([k, m]) => `${k} ${m.level === "present" ? "✓" : m.level === "partial" ? "~" : m.level === "unclear" ? "?" : "✗"}`).join(", ");
    lines.push(`${i + 1}. ${q.q}`, `   ${marks}`);
    if (q.keep) lines.push(`   Keep: ${q.keep.text} ("${q.keep.quote}")`);
    for (const f of q.fixes) lines.push(`   Change: ${f.text} ("${f.quote}")`);
    if (q.outline) lines.push(`   A shape for it: ${q.outline.text}`);
  });
  if (s.session.redo) lines.push(`Redo of ${s.session.redo.of}: ${Object.values(s.session.redo.marks).filter((m) => m.level === "present").length} of ${Object.keys(s.session.redo.marks).length} marks there`);
  for (const r of s.session.readiness) lines.push(`${r.for}: ${r.level} (${r.why})`);
  if (s.session.next.length) lines.push(`Next time: ${s.session.next.join("; ")}`);
  return lines;
}

/** How the agent runs a practice interview. */
export const PRACTICE_RULES = `How to run it:
- Say what it's for in a line, then ask: the style (neutral unless they choose friendly or tough) and whether they want a time limit per answer.
- Four to six questions from the pack: the job's main requirements, one weak spot, and what earlier sessions said to work on. Don't repeat questions asked before.
- One question per message, in character. No coaching, hints or praise during the interview.
- After each answer, one or two follow-ups chosen by what it left out: "what did you do yourself?", "what happened as a result?", "why that way?", "what would you do differently?". At most one curveball in a session.
- After the last question, the feedback, answer by answer: each mark on the fixed list as present, partial or missing (unclear when you can't tell), quoting their words; one thing to keep doing; at most two changes, each about a line of theirs. No overall score, no grades, nothing about them as a person.
- A better shape for an answer only from their stories or profile entries. If it needs a fact they haven't given, ask; never invent one.
- Offer one redo of the weakest answer, mark it the same way, then stop.
- A judgment stands unless they give new facts. Be honest and kind, not flattering.
- Save their answers as they said them, word for word.`;
