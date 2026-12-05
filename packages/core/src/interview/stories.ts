/**
 * The story bank: the person's experience shaped for speaking, one story per
 * thing they did, kept in `stories.yaml` beside their profile.
 *
 * Interviewers score answers that are relevant, specific and true, and probe
 * the ones that aren't. So a story is never written from nothing: it cites
 * the profile entries it comes from (as a CV line does), and code checks it
 * against them with the same checks as an application: every number in
 * them, names known, the verb no stronger, the team's work kept the team's.
 * A fact the profile doesn't have goes into the role file first, on the
 * person's word, and then a story can cite it.
 *
 * Code only, no AI.
 */
import { readFile, rename, writeFile, mkdir } from "node:fs/promises";
import { join } from "node:path";
import { parse as parseYaml, stringify } from "yaml";
import { z } from "zod";
import { SourceError } from "../jobs/source.ts";
import type { Profile } from "../profile/load.ts";
import { checkDraft, type Finding } from "../apply/checks.ts";
import type { Draft } from "../apply/draft.ts";
import { contentWords, evidencePack, MATCH_AT, type EvidencePack, type MatchedRequirement } from "../apply/entries.ts";

export const STORIES_FILE = "stories.yaml";

/** About two minutes spoken: a story told whole should fit. */
export const STORY_WORDS = 350;
/** Told this often across applications: worth varying. */
export const TOLD_OFTEN = 3;

/** Competencies most interviews ask about: the UK Civil Service behaviours, as a starting list. Their own tags are fine too. */
export const COMMON_COMPETENCIES = [
  "seeing the big picture",
  "changing and improving",
  "making effective decisions",
  "leadership",
  "communicating and influencing",
  "working together",
  "developing self and others",
  "managing a quality service",
  "delivering at pace",
] as const;

const slug = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export const Story = z.object({
  /** A short slug: how prep briefs and debriefs name it. */
  id: z.string().regex(slug, "a story's id is a short slug: lower case, digits and hyphens"),
  title: z.string().min(1),
  /** The profile entries it comes from. */
  from: z.array(z.string().min(1)).min(1, "a story cites the profile entries it comes from"),
  situation: z.string().min(1),
  /** What they did themselves. */
  action: z.string().min(1),
  result: z.string().min(1),
  /** What it shows: competencies, in the ad's words or the common list. */
  shows: z.array(z.string().min(1)).default([]),
  /** A follow-up an interviewer might ask, and the honest answer from the same entries. */
  probes: z.array(z.object({ q: z.string().min(1), a: z.string().min(1) })).default([]),
  /** Where it's been told: filled in from debriefs. */
  told: z.array(z.object({ app: z.number().int().positive(), stage: z.string().optional(), on: z.string() })).default([]),
});
export type Story = z.infer<typeof Story>;

const problems = (e: z.ZodError) => e.issues.map((i) => `${i.path.join(".") || "story"}: ${i.message}`).join("; ");

export const STORY_YAML_EXAMPLE = `- id: route-planner
  title: Rebuilt route planning
  from: ["northwind-2019#1a2b"]
  situation: "Depots spent 40 minutes planning routes every morning."
  action: "I rebuilt the route planner in TypeScript."
  result: "Planning fell from 40 minutes to 3 minutes per depot."
  shows: [delivering at pace, changing and improving]
  probes:
    - {q: "Why rebuild it rather than tune it?", a: "…from the same entries…"}`;

/** Stories written as YAML by the agent: one, or a list. Throws in plain words when they aren't valid. */
export function parseStoriesYaml(text: string): Story[] {
  let raw: unknown;
  try {
    raw = parseYaml(text);
  } catch (e) {
    throw new SourceError(`that isn't valid YAML: ${(e as Error).message.split("\n")[0]}`);
  }
  const list = Array.isArray(raw) ? raw : [raw];
  return list.map((x, i) => {
    const r = Story.safeParse(x ?? {});
    if (!r.success) throw new SourceError(`story ${i + 1} isn't valid: ${problems(r.error)}. Like this:\n${STORY_YAML_EXAMPLE}`);
    return r.data;
  });
}

/** The person's stories, from their profile folder. */
export async function readStories(profileDir: string): Promise<Story[]> {
  let text: string;
  try {
    text = await readFile(join(profileDir, STORIES_FILE), "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw e;
  }
  const raw = parseYaml(text) ?? [];
  if (!Array.isArray(raw)) throw new SourceError(`${STORIES_FILE} should be a list of stories`);
  return raw.map((x, i) => {
    const r = Story.safeParse(x);
    if (!r.success) throw new SourceError(`${STORIES_FILE}, story ${i + 1}: ${problems(r.error)}`);
    return r.data;
  });
}

async function writeStories(profileDir: string, stories: Story[]): Promise<void> {
  await mkdir(profileDir, { recursive: true });
  const path = join(profileDir, STORIES_FILE);
  await writeFile(`${path}.tmp`, stringify(stories, { lineWidth: 0 }));
  await rename(`${path}.tmp`, path);
}

/** The pack a story is checked against: every entry in the profile, no job. */
export function storyPack(p: Profile): EvidencePack {
  return evidencePack(p, { roleId: 0, title: "", company: "" });
}

const said = (s: Story) => [s.situation, s.action, s.result, ...s.probes.map((p) => p.a)];
const words = (t: string) => t.split(/\s+/).filter(Boolean).length;

export interface StoryCheck {
  id: string;
  /** Where in the story: situation, action, result, or probe 1, 2, … */
  findings: (Finding & { part: string })[];
  blocked: boolean;
}

/**
 * A story against the entries it cites: each part is checked as an
 * application line would be (numbers, names, verb, the team's work), plus
 * what makes it work spoken: "I" in the action, and a length that fits.
 */
export function checkStory(s: Story, pack: EvidencePack): StoryCheck {
  const parts = [["situation", s.situation], ["action", s.action], ["result", s.result], ...s.probes.map((p, i) => [`probe ${i + 1}`, p.a] as const)] as const;
  const draft: Draft = { kind: "answers", lines: parts.map(([part, text]) => ({ section: part, text, from: s.from })) };
  const findings: StoryCheck["findings"] = checkDraft(draft, { pack }).findings.map((f) => ({ ...f, part: f.line === undefined ? "story" : parts[f.line]![0] }));
  const at = (part: string, level: Finding["level"], message: string) => findings.push({ part, check: "solo", level, message });
  if (/\b(we|our|the team)\b/i.test(s.action) && !/\b(I|my|me)\b/.test(s.action)) at("action", "warn", 'says what "we" did: say what they did themselves ("I …"), keeping the team\'s part the team\'s');
  const n = words([s.situation, s.action, s.result].join(" "));
  if (n > STORY_WORDS) findings.push({ part: "story", check: "length", level: "warn", message: `${n} words: over about two minutes spoken (${STORY_WORDS}); keep the situation short and the action and result full` });
  return { id: s.id, findings, blocked: findings.some((f) => f.level === "block") };
}

/**
 * Adds stories, or replaces ones with the same id, after checking each.
 * A story with a block isn't saved; `told` is kept from the story it replaces.
 */
export async function saveStories(p: Profile, incoming: Story[]): Promise<{ saved: Story[]; refused: StoryCheck[]; checks: StoryCheck[]; stories: Story[] }> {
  const pack = storyPack(p);
  const stories = await readStories(p.dir);
  const saved: Story[] = [];
  const refused: StoryCheck[] = [];
  const checks: StoryCheck[] = [];
  const seen = new Set<string>();
  for (const s of incoming) {
    if (seen.has(s.id)) throw new SourceError(`two stories with the id "${s.id}": give each its own`);
    seen.add(s.id);
    const c = checkStory(s, pack);
    checks.push(c);
    if (c.blocked) {
      refused.push(c);
      continue;
    }
    const i = stories.findIndex((x) => x.id === s.id);
    const kept = { ...s, told: i >= 0 && !s.told.length ? stories[i]!.told : s.told };
    if (i >= 0) stories[i] = kept;
    else stories.push(kept);
    saved.push(kept);
  }
  if (saved.length) await writeStories(p.dir, stories);
  return { saved, refused, checks, stories };
}

/** Takes a story out of the bank, on their word. */
export async function removeStory(profileDir: string, id: string): Promise<Story> {
  const stories = await readStories(profileDir);
  const s = stories.find((x) => x.id === id);
  if (!s) throw new SourceError(`no story "${id}": ojs interview stories lists them`);
  await writeStories(profileDir, stories.filter((x) => x !== s));
  return s;
}

/** Notes where stories were told (from a debrief). Unknown ids are an error naming the stories. */
export async function markTold(profileDir: string, ids: string[], told: Story["told"][number]): Promise<void> {
  if (!ids.length) return;
  const stories = await readStories(profileDir);
  const missing = ids.filter((id) => !stories.some((s) => s.id === id));
  if (missing.length) throw new SourceError(`no story ${missing.map((m) => `"${m}"`).join(", ")} in the bank (${stories.map((s) => s.id).join(", ") || "none yet"})`);
  for (const s of stories) {
    if (!ids.includes(s.id)) continue;
    if (!s.told.some((t) => t.app === told.app && t.stage === told.stage)) s.told.push(told);
  }
  await writeStories(profileDir, stories);
}

/** Story ids that aren't in the bank. */
export function unknownStories(stories: Story[], ids: string[]): string[] {
  return ids.filter((id) => !stories.some((s) => s.id === id));
}

// ---------------------------------------------------------------------------
// Coverage: the job's requirements against the stories

export interface Covered {
  requirement: Pick<MatchedRequirement, "id" | "text" | "importance" | "entries">;
  /** strong: a story cites an entry behind it; partial: a story speaks to it in words; none: no story yet. */
  level: "strong" | "partial" | "none";
  stories: string[];
  /** For none: what to do. Entries behind it make a story; a gap is for dig, never an invented story. */
  next?: string;
}

/** Each requirement of a job, with the stories that answer it. */
export function storyCoverage(stories: Story[], pack: EvidencePack): Covered[] {
  const all = [...pack.requirements, ...pack.gaps];
  return all.map((r) => {
    const req = { id: r.id, text: r.text, importance: r.importance, entries: r.entries };
    const strong = stories.filter((s) => s.from.some((e) => r.entries.includes(e)));
    if (strong.length) return { requirement: req, level: "strong", stories: strong.map((s) => s.id) };
    const want = contentWords(r.text);
    const partial = stories.filter((s) => {
      if (!want.size) return false;
      const have = contentWords([s.title, ...s.shows, ...said(s)].join(" "));
      let n = 0;
      for (const w of want) if (have.has(w)) n++;
      return n / want.size >= MATCH_AT;
    });
    if (partial.length) return { requirement: req, level: "partial", stories: partial.map((s) => s.id) };
    const next = r.entries.length ? `make a story from ${r.entries.join(", ")}` : "nothing in the profile shows it: dig the role it might be in, or a past life (never an invented story)";
    return { requirement: req, level: "none", stories: [], next };
  });
}

/** How often each story has been told, most first: to see which are getting worn. */
export function toldCounts(stories: Story[]): { id: string; told: number; often: boolean }[] {
  return stories.map((s) => ({ id: s.id, told: s.told.length, often: s.told.length >= TOLD_OFTEN })).sort((a, b) => b.told - a.told);
}

/** How the agent writes stories: the rules the checks hold them to. */
export const STORY_RULES = `How to write a story:
- Build it only from entries in the pack, and cite them in from. Ask the person to tell it first, in their words; shape what they say.
- situation: one or two short sentences. action: what they did themselves ("I …"); what the team did stays the team's. result: what changed, with the entries' numbers exactly.
- A number, name or fact the entries don't have: ask them ("roughly how many?"), never estimate. Once they've said it, add it to the role file first (ojs profile add-bullets <role> --section Stories --source you), then cite it.
- shows: what it demonstrates, in the ad's words or these: ${COMMON_COMPETENCIES.join(", ")}.
- probes: the follow-up an interviewer would ask ("what did you do?", "why that way?", "what would you change?"), and the honest answer from the same entries.
- Keep the whole story under about ${STORY_WORDS} words (two minutes spoken). Notes to speak from, not a script to learn.`;
