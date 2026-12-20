/**
 * CVs to give out: to a recruiter, a job board, or someone who offers to pass
 * one on. Each is for a kind of work (one of their searches, another kind in
 * their words, or all-round), not for one job: a job they apply to gets its
 * own CV with the application.
 *
 * Written, checked and rendered like an application's CV, and kept in
 * `data/<person>/cvs/<name>/` with its versions. A CV outlives the profile it
 * was written from, so a line whose profile lines have since changed or gone
 * no longer passes, and lines added since are pointed out. Nothing is ever
 * rewritten by itself.
 */
import { mkdir, readdir, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import type { ApplicationSetup } from "./applying.ts";
import { type Entry, type EvidencePack, evidencePack, type PackAim } from "./apply/entries.ts";
import { latest, readChoices, type Version } from "./apply/store.ts";
import { writeAtomic } from "./files.ts";
import { SourceError } from "./jobs/source.ts";
import { personDir, profileDir, searchesDir, searchIds } from "./paths.ts";
import { loadProfile } from "./profile/load.ts";
import { loadSearch } from "./search.ts";

type Env = Record<string, string | undefined>;

export const CVS_DIR = "cvs";
const ABOUT_FILE = "about.json";

/** What a CV is for. */
export const CvAim = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("search"), search: z.string().min(1) }),
  z.object({ kind: z.literal("work"), work: z.string().min(1) }),
  z.object({ kind: z.literal("all") }),
]);
export type CvAim = z.infer<typeof CvAim>;

const About = z.object({
  aim: CvAim,
  title: z.string(),
  made: z.string(),
  /** The profile entries there were when the AI last wrote it, or when they said to leave it as it is. */
  seen: z.array(z.string()).default([]),
});

export interface KeptCv extends z.infer<typeof About> {
  /** Its folder's name. */
  id: string;
  dir: string;
}

const same = (a: CvAim, b: CvAim) => (a.kind === "work" && b.kind === "work" ? a.work.toLowerCase() === b.work.toLowerCase() : a.kind === "search" && b.kind === "search" ? a.search === b.search : a.kind === b.kind);

/** The CV they already have for this kind of work. */
export const cvFor = (cvs: readonly KeptCv[], aim: CvAim): KeptCv | undefined => cvs.find((c) => same(c.aim, aim));

/** Every CV kept for a person, newest first. */
export async function listCvs(env: Env, person: string): Promise<KeptCv[]> {
  const root = join(personDir(env, person), CVS_DIR);
  let names: string[];
  try {
    names = (await readdir(root, { withFileTypes: true })).filter((d) => d.isDirectory()).map((d) => d.name);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw e;
  }
  const all = await Promise.all(
    names.map(async (id) => {
      const dir = join(root, id);
      const text = await readFile(join(dir, ABOUT_FILE), "utf8").catch((e: NodeJS.ErrnoException) => {
        if (e.code === "ENOENT") return undefined;
        throw e;
      });
      return text === undefined ? [] : [{ id, dir, ...About.parse(JSON.parse(text)) }];
    }),
  );
  return all.flat().sort((a, b) => b.made.localeCompare(a.made));
}

/** What the aim means now: its name, and what the writer is told. Undefined when its search has gone. */
export async function readAim(env: Env, person: string, aim: CvAim): Promise<{ title: string; aim: PackAim } | undefined> {
  if (aim.kind === "all") return { title: "All-round", aim: {} };
  if (aim.kind === "work") return { title: aim.work, aim: { work: aim.work } };
  if (!searchIds(env, person).includes(aim.search)) return undefined;
  const s = await loadSearch(join(searchesDir(env, person), aim.search));
  return { title: s.name, aim: { work: s.targetRoles.join(", ") || s.name, ...(s.angle.leadWith.length ? { leadWith: s.angle.leadWith } : {}) } };
}

const slug = (s: string) =>
  s
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .slice(0, 40)
    .replace(/^-+|-+$/g, "") || "cv";

const saveAbout = ({ dir, aim, title, made, seen }: KeptCv) => writeAtomic(join(dir, ABOUT_FILE), `${JSON.stringify({ aim, title, made, seen }, null, 2)}\n`);

/** A folder for a new CV, named after what it's for; never one that's there. */
export async function newCv(env: Env, person: string, aim: CvAim, title: string, seen: string[] = []): Promise<KeptCv> {
  const root = join(personDir(env, person), CVS_DIR);
  await mkdir(root, { recursive: true });
  for (let n = 1; ; n++) {
    const id = `${slug(title)}${n > 1 ? `-${n}` : ""}`;
    try {
      await mkdir(join(root, id));
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "EEXIST") continue;
      throw e;
    }
    const cv: KeptCv = { id, dir: join(root, id), aim, title, made: new Date().toISOString(), seen };
    await saveAbout(cv);
    return cv;
  }
}

/** Notes that the CV was written, or left as it is, with these entries in the profile. */
export const markCvSeen = (cv: KeptCv, pack: Pick<EvidencePack, "entries">): Promise<void> => saveAbout({ ...cv, seen: pack.entries.map((e) => e.id) });

/** Removes a CV, every version and file of it, for good. */
export const removeCv = (cv: KeptCv): Promise<void> => rm(cv.dir, { recursive: true, force: true });

/** What a CV is written from: an application's setup, without a job. */
export type CvSetup = Pick<ApplicationSetup, "person" | "dir" | "role" | "pack" | "adText">;

/** Everything a CV draws on now. Under the name goes their own headline or nothing: never a job they're only aiming for. */
export async function cvSetup(env: Env, person: string, aim: PackAim, dir = ""): Promise<CvSetup> {
  const profile = await loadProfile(profileDir(env, person));
  if (!profile.roles.length && !profile.pastLives.length) throw new SourceError("There's no experience in the profile yet, and a CV is written from it (step 1).");
  const role = { roleId: 0, title: "", company: "" };
  const saved = dir ? await readChoices(dir) : {};
  const pack = evidencePack(profile, role, { aim, choices: { ...saved, headline: saved.headline === "off" ? "off" : "profile" } });
  return { person, dir, role, pack, adText: "" };
}

/** A version held to the profile as it is now: a line citing an entry that has changed or gone doesn't pass. */
export function holdToProfile(v: Version, pack: Pick<EvidencePack, "entries">): Version {
  const ids = new Set(pack.entries.map((e) => e.id));
  const known = new Set(v.findings.filter((f) => f.check === "cites" && f.level === "block").map((f) => f.line));
  const gone = v.draft.lines.flatMap((l, line) => (l.own || known.has(line) ? [] : l.from.filter((id) => !ids.has(id)).slice(0, 1).map((id) => ({ line, check: "cites" as const, level: "block" as const, message: `"${id}" isn't an entry in the pack` }))));
  // A finding from when it was saved, about an entry that has since come back (an undo), no longer holds.
  const back = (line: number | undefined) => line !== undefined && v.draft.lines[line]!.from.length > 0 && v.draft.lines[line]!.from.every((id) => ids.has(id));
  return { ...v, findings: [...v.findings.filter((f) => !(f.check === "cites" && f.level === "block" && back(f.line))), ...gone] };
}

/** The latest version, held to the profile as it is now. */
export async function latestCv(dir: string, pack: Pick<EvidencePack, "entries">): Promise<Version | undefined> {
  const v = await latest(dir, "cv");
  return v && holdToProfile(v, pack);
}

/** Profile entries that are new, or worded differently, since the CV was written. */
export function newSince(cv: Pick<KeptCv, "seen">, pack: Pick<EvidencePack, "entries">): Entry[] {
  const seen = new Set(cv.seen);
  return pack.entries.filter((e) => !seen.has(e.id));
}
