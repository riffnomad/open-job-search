/**
 * What's kept for each application, in
 * `data/<person>/applications/<search>/<roleId>-<company>/`:
 *
 * - each version of each draft (`cv.v1.yaml`, `letter.v2.yaml`,
 *   `answers.v1.yaml`): the lines with their sources, what the checks found,
 *   the claim verdicts, and who wrote it. Versions are never overwritten.
 * - the files made from a version (`cv.v1.pdf`, `cv.v1.docx`, `cv.v1.txt`).
 * - `sent.json`, written when the person says they've sent it: which
 *   versions, when, how, and a short note of how AI was used, so they can
 *   answer honestly if asked.
 *
 * What happens after it's sent (replies, interview stages, how it ended) is
 * `track.json`, beside these (track.ts).
 */
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { parse as parseYaml, stringify as stringifyYaml } from "yaml";
import type { Finding } from "./checks.ts";
import { needsClaimCheck, type ClaimResult } from "./claims.ts";
import { DRAFT_KINDS, type Draft, type DraftKind } from "./draft.ts";
import type { Choices } from "./entries.ts";

export const APPLICATIONS_DIR = "applications";

const slug = (s: string) =>
  s
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40) || "company";

/** The folder for one job's application. */
export function applicationDir(personDir: string, search: string, roleId: number, company: string): string {
  return join(personDir, APPLICATIONS_DIR, search, `${roleId}-${slug(company)}`);
}

export interface Version {
  kind: DraftKind;
  version: number;
  roleId: number;
  at: string;
  /** Who wrote it: "agent" (in conversation), "person", or the configured AI's id. */
  by: string;
  draft: Draft;
  /** What the code checks found. */
  findings: Finding[];
  /** The claim verdicts, once checked. */
  claims?: ClaimResult[];
  /** Who checked the claims: "agent", or the configured AI's id. */
  claimsBy?: string;
}

/** Lines whose claims need checking and have no verdict yet (a line they changed, or a check that was stopped part way). */
export function uncheckedLines(v: Pick<Version, "draft" | "claims">): number[] {
  const done = new Set((v.claims ?? []).map((c) => c.line));
  return v.draft.lines.flatMap((l, i) => (needsClaimCheck(v.draft, l) && !done.has(i) ? [i] : []));
}

/** Nothing blocks: code checks pass and every claim was checked and holds. */
export function isReady(v: Version): boolean {
  return !v.findings.some((f) => f.level === "block") && v.claims !== undefined && v.claims.every((c) => c.verdict === "supported") && !uncheckedLines(v).length;
}

/** Where a version stands, in a few words. */
export function versionStatus(v: Version): string {
  const blocks = v.findings.filter((f) => f.level === "block").length + (v.claims ?? []).filter((c) => c.verdict !== "supported").length;
  if (blocks) return `${blocks} to fix`;
  if (isReady(v)) return "ready";
  return v.claims?.length ? "code checks pass; some claims not checked yet" : "code checks pass; claims not checked yet";
}

/** The verdicts that still hold in a changed draft: a line with the same words and the same entries keeps its own. */
export function carryClaims(from: Pick<Version, "draft" | "claims">, to: Draft): ClaimResult[] | undefined {
  if (!from.claims) return undefined;
  const key = (l: Draft["lines"][number]) => JSON.stringify([l.text, [...l.from].sort()]);
  const was = new Map(from.draft.lines.map((l, i) => [key(l), i]));
  return to.lines.flatMap((l, i) => {
    const before = l.own ? undefined : was.get(key(l));
    return before === undefined ? [] : from.claims!.filter((c) => c.line === before).map((c) => ({ ...c, line: i }));
  });
}

const VERSION_FILE = new RegExp(`^(${DRAFT_KINDS.join("|")})\\.v(\\d+)\\.yaml$`);

async function list(dir: string): Promise<string[]> {
  try {
    return await readdir(dir);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw e;
  }
}

/** Every version kept in a folder, oldest first. */
export async function versions(dir: string): Promise<Version[]> {
  const files = (await list(dir)).filter((f) => VERSION_FILE.test(f));
  const out = await Promise.all(files.map(async (f) => parseYaml(await readFile(join(dir, f), "utf8")) as Version));
  return out.sort((a, b) => a.kind.localeCompare(b.kind) || a.version - b.version);
}

export async function latest(dir: string, kind: DraftKind): Promise<Version | undefined> {
  return (await versions(dir)).filter((v) => v.kind === kind).at(-1);
}

export const versionFile = (kind: DraftKind, version: number, ext = "yaml") => `${kind}.v${version}.${ext}`;

/** Keeps a new version: the next number, never over an old one. */
export async function saveVersion(dir: string, v: Omit<Version, "version" | "at"> & { at?: string }): Promise<Version> {
  await mkdir(dir, { recursive: true });
  const n = Math.max(0, ...(await versions(dir)).filter((x) => x.kind === v.kind).map((x) => x.version)) + 1;
  const full: Version = { ...v, version: n, at: v.at ?? new Date().toISOString() };
  await writeFile(join(dir, versionFile(v.kind, n)), stringifyYaml(full), { flag: "wx" });
  return full;
}

/** Records the claim check on an existing version (the only change a version file ever gets). */
export async function recordClaims(dir: string, v: Version, claims: ClaimResult[], by: string): Promise<Version> {
  const next: Version = { ...v, claims, claimsBy: by };
  await writeFile(join(dir, versionFile(v.kind, v.version)), stringifyYaml(next));
  return next;
}

export interface Sent {
  at: string;
  /** How they sent it, in their words: "the company's site", "email to the recruiter". */
  how: string;
  versions: Partial<Record<DraftKind, number>>;
  /** How AI was used, in a sentence: theirs to use if asked. */
  ai: string;
}

export async function readSent(dir: string): Promise<Sent[]> {
  try {
    return JSON.parse(await readFile(join(dir, "sent.json"), "utf8")) as Sent[];
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw e;
  }
}

/** A sentence on how AI was used for these versions. */
export function aiNote(vs: Version[]): string {
  if (!vs.length) return "No AI drafts were used.";
  const kinds = vs.map((v) => (v.kind === "answers" ? "form answers" : v.kind === "cv" ? "CV" : "cover letter"));
  const own = vs.some((v) => v.draft.lines.some((l) => l.own));
  return `AI drafted the ${kinds.join(", ")} from my own profile; each line was checked against my profile, and I reviewed it before sending.${own ? " The parts about why I want this job are in my own words." : ""}`;
}

/** Records that they sent it. Kept as a list: they may send to more than one place. */
export async function markSent(dir: string, s: Omit<Sent, "at" | "ai"> & { at?: string }): Promise<Sent> {
  const all = await versions(dir);
  const used = all.filter((v) => s.versions[v.kind] === v.version);
  const entry: Sent = { at: s.at ?? new Date().toISOString(), how: s.how, versions: s.versions, ai: aiNote(used) };
  const before = await readSent(dir);
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, "sent.json"), JSON.stringify([...before, entry], null, 2) + "\n");
  return entry;
}

export interface ApplicationSummary {
  roleId: number;
  folder: string;
  dir: string;
  versions: { kind: DraftKind; version: number; ready: boolean }[];
  sent: Sent[];
}

/** Every application started for a search. */
export async function applications(personDir: string, search: string): Promise<ApplicationSummary[]> {
  const root = join(personDir, APPLICATIONS_DIR, search);
  const out: ApplicationSummary[] = [];
  for (const folder of (await list(root)).sort()) {
    const m = /^(\d+)-/.exec(folder);
    if (!m) continue;
    const dir = join(root, folder);
    const vs = await versions(dir);
    out.push({ roleId: Number(m[1]), folder, dir, versions: vs.map((v) => ({ kind: v.kind, version: v.version, ready: isReady(v) })), sent: await readSent(dir) });
  }
  return out;
}

/** The person's choices for one application (language, paper, pages, identity details shown), kept beside it. */
export async function readChoices(dir: string): Promise<Partial<Choices>> {
  try {
    return (parseYaml(await readFile(join(dir, "choices.yaml"), "utf8")) ?? {}) as Partial<Choices>;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return {};
    throw e;
  }
}

export async function saveChoices(dir: string, choices: Partial<Choices>): Promise<void> {
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, "choices.yaml"), stringifyYaml(choices));
}
