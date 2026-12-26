/**
 * The evidence pack: everything an application may say, made by code from the
 * profile and the job, before any AI writes a word.
 *
 * - **Entries with IDs.** Every bullet in a role or past-life file gets an ID
 *   from its file and its text (`acme-2019#a3f2`): stable while the text is,
 *   new when they edit it. Only experience is used: not "To confirm" or
 *   "Still to ask", and not bullets tagged `[inferred]` until confirmed.
 *   What they've done outside work (projects, talks) has IDs too, and no role.
 * - **Requirements matched to entries**: the profile lines the fit judgment
 *   quoted first, then shared words. A requirement with nothing behind it
 *   goes on the gaps list, which the writer is told not to claim.
 * - **Facts the writer never writes**: name, contact details, employers,
 *   titles, dates, education. Code fills them in when it renders.
 *
 * Code only, no AI.
 */
import { createHash } from "node:crypto";
import type { RoleFacts } from "../jobs/facts.ts";
import type { SearchFit } from "../jobs/fit.ts";
import { normaliseForQuote } from "../jobs/quotes.ts";
import type { Profile } from "../profile/load.ts";
import { type Bullet, sectionBullets, type Source } from "../profile/role-file.ts";
import { looseSkills, type OutsideKind } from "../profile/schema.ts";

/** Sections that are notes for the interview, not experience. */
export const NOT_EVIDENCE = new Set(["to confirm", "still to ask"]);

export interface Entry {
  /** `<file name>#<hash>`: how a written line cites it. */
  id: string;
  /** The file it's in, under the profile: `roles/acme-2019.md`. */
  file: string;
  /** The file's name without `.md`: what a CV line's `role` names. OUTSIDE_WORK for what isn't under one. */
  role: string;
  kind: "role" | "past-life" | "outside";
  /** The employer (roles) or field (past lives), or "Outside work". */
  where: string;
  section: string;
  /** The `### ` heading above it, often a project name: part of what it says. */
  subheading?: string;
  /** The position it belongs to, when the role has several. */
  position?: string;
  text: string;
  source: Source["kind"];
}

/** A role or past life as code fills it in: never written by the AI. */
export interface HeldRole {
  role: string;
  kind: "role" | "past-life";
  /** Employer for a role; for a past life, the field ("Hospitality"). */
  where: string;
  positions: { title: string; start?: string; end?: string; employer?: string; period?: string }[];
  location?: string;
  skills: string[];
}

/** The fixed facts of a CV, from profile.yaml and the files' front matter. */
export interface FixedFacts {
  name?: string;
  headline?: string;
  location?: string;
  email?: string;
  phone?: string;
  links: { label: string; url: string }[];
  roles: HeldRole[];
  education: Profile["data"]["education"];
  certifications: Profile["data"]["certifications"];
  languages: Profile["data"]["languages"];
  workAuthorization: Profile["data"]["eligibility"]["workAuthorization"];
  /** Every skill a role or past life lists. */
  skills: string[];
  /** Skills listed on their own, that no role lists: only ever for a CV's list of skills. */
  listedSkills: string[];
}

const fileName = (file: string) => file.replace(/^.*\//, "").replace(/\.md$/i, "");
const tidy = (s: string) => normaliseForQuote(s);
const shortHash = (s: string, n: number) => createHash("sha1").update(tidy(s)).digest("hex").slice(0, n);

/** The ID for a bullet: its file's name and a hash of its text (case and spacing don't count). */
export function entryId(file: string, text: string, length = 4): string {
  return `${fileName(file)}#${shortHash(text, length)}`;
}

function entriesOf(file: string, kind: Entry["kind"], where: string, sections: { heading: string; bullets: Bullet[] }[]): Entry[] {
  const out: Entry[] = [];
  const byId = new Map<string, string>();
  for (const s of sections) {
    if (NOT_EVIDENCE.has(s.heading.trim().toLowerCase())) continue;
    for (const b of s.bullets) {
      if (b.source.kind === "inferred") continue;
      let id = entryId(file, b.text);
      const seen = byId.get(id);
      if (seen !== undefined) {
        if (seen === tidy(b.text)) continue; // the same bullet twice
        id = entryId(file, b.text, 8);
      }
      byId.set(id, tidy(b.text));
      out.push({
        id,
        file,
        role: fileName(file),
        kind,
        where,
        section: s.heading,
        ...(b.subheading ? { subheading: b.subheading } : {}),
        ...(b.position ? { position: b.position } : {}),
        text: b.text,
        source: b.source.kind,
      });
    }
  }
  return out;
}

/** What an outside-work entry has where the others have their file's name. */
export const OUTSIDE_WORK = "outside-work";
/** The CV section each kind goes under. */
const OUTSIDE_SECTION: Record<OutsideKind, string> = { project: "Projects", talk: "Talks", volunteering: "Volunteering", award: "Awards" };

/** Every entry in the profile that an application may draw on. */
export function profileEntries(p: Profile): Entry[] {
  const sectionsOf = (doc: Profile["roles"][number]["doc"] | Profile["pastLives"][number]["doc"]) => doc.sections.map((s) => ({ heading: s.heading, bullets: sectionBullets(s) }));
  return [
    ...p.roles.flatMap((r) => entriesOf(r.file, "role", r.doc.frontMatter.employer, sectionsOf(r.doc))),
    ...p.pastLives.flatMap((r) => entriesOf(r.file, "past-life", r.doc.frontMatter.field, sectionsOf(r.doc))),
    ...[...new Map(p.data.outsideWork.map((o) => [tidy(o.text), o])).values()].map((o): Entry => ({ id: entryId(OUTSIDE_WORK, o.text), file: "profile.yaml", role: OUTSIDE_WORK, kind: "outside", where: "Outside work", section: OUTSIDE_SECTION[o.kind], text: o.text, source: "cv" })),
  ];
}

/** The facts code fills in: the writer never writes them. */
export function fixedFacts(p: Profile): FixedFacts {
  const roles: HeldRole[] = [
    ...p.roles.map((r) => {
      const fm = r.doc.frontMatter;
      const positions = [...fm.positions].sort((a, b) => b.start.localeCompare(a.start)).map((x) => ({ title: x.title, start: x.start, ...(x.end ? { end: x.end } : {}) }));
      return { role: fileName(r.file), kind: "role" as const, where: fm.employer, positions, ...(fm.location ? { location: fm.location } : {}), skills: fm.skills };
    }),
    ...p.pastLives.map((r) => {
      const fm = r.doc.frontMatter;
      const positions = fm.roles.map((x) => ({ title: x.title, ...(x.employer ? { employer: x.employer } : {}), ...(x.period ? { period: x.period } : {}) }));
      return { role: fileName(r.file), kind: "past-life" as const, where: fm.field, positions, skills: fm.skills ?? [] };
    }),
  ];
  const b = p.data.basics;
  const skills = [...new Map(roles.flatMap((r) => r.skills).map((s) => [s.toLowerCase(), s])).values()];
  return {
    ...(b.name ? { name: b.name } : {}),
    ...(b.headline ? { headline: b.headline } : {}),
    ...(b.location ? { location: b.location } : {}),
    ...(b.email ? { email: b.email } : {}),
    ...(b.phone ? { phone: b.phone } : {}),
    links: b.links,
    roles,
    education: p.data.education,
    certifications: p.data.certifications,
    languages: p.data.languages,
    workAuthorization: p.data.eligibility.workAuthorization,
    skills,
    listedSkills: looseSkills(p.data.skills, skills),
  };
}

// ---------------------------------------------------------------------------
// Matching requirements to entries

/** Words that say nothing about what a requirement asks for. */
const FUNCTION_WORDS = new Set(
  "a an and are as at be by can do for from has have in into is it its of on or our the their to was we were will with you your years year experience experienced knowledge ability strong good excellent proven skills skill working work using use plus through while also this that these those who which what how when where within across between during more all any other each both not no so if then than but they them i me my he she would could should must may might am been being had did does just need want like".split(" "),
);

/** Lower case, letters and digits, a plain stem: "dashboards" and "dashboard" are one word. */
export function contentWords(s: string): Set<string> {
  return new Set(wordStems(s).keys());
}

/** Each content word's stem, with the word as written (the first time it appears). */
export function wordStems(s: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const raw of tidy(s).split(/[^\p{L}\p{N}+#.]+/u)) {
    const w = raw.replace(/^[.]+|[.]+$/g, "");
    if (w.length < 2 || FUNCTION_WORDS.has(w) || /^\d+$/.test(w)) continue;
    if (!out.has(stem(w))) out.set(stem(w), w);
  }
  return out;
}

function stem(w: string): string {
  if (w.length > 5 && w.endsWith("ing")) return w.slice(0, -3);
  if (w.length > 4 && w.endsWith("ed")) return w.slice(0, -2);
  if (w.length > 3 && w.endsWith("s") && !w.endsWith("ss")) return w.slice(0, -1);
  return w;
}

const entryWords = (e: Entry) => contentWords([e.subheading, e.text].filter(Boolean).join(" "));

/** Share of a requirement's words an entry has, 0 to 1. */
function overlap(req: Set<string>, entry: Set<string>): number {
  if (!req.size) return 0;
  let n = 0;
  for (const w of req) if (entry.has(w)) n++;
  return n / req.size;
}

/** At or above: the entry speaks to the requirement. */
export const MATCH_AT = 0.5;
/** The most entries kept per requirement. */
export const ENTRIES_PER_REQUIREMENT = 4;

export interface MatchedRequirement {
  id: string;
  text: string;
  importance: "must" | "should" | "nice";
  kind: "gate" | "skill";
  quote?: string;
  /** Entries that support it, best first. */
  entries: string[];
  /** How they were found: the profile line the fit judgment quoted, or shared words. */
  by: ("fit" | "words")[];
  /** The fit judgment's verdict, when there is one. */
  verdict?: string;
}

/** Entries whose text holds the quote, or that the quote holds. */
function entriesForQuote(entries: Entry[], quote: string): Entry[] {
  const q = tidy(quote).replace(/^- /, "");
  if (q.replace(/[^\p{L}\p{N}]/gu, "").length < 4) return [];
  return entries.filter((e) => {
    const t = tidy(e.text);
    return t.includes(q) || q.includes(t);
  });
}

/**
 * Each requirement with the entries behind it. Gates (right to work, a
 * licence) aren't matched to entries: they're facts, answered from the
 * profile. A requirement the fit judged missing, or with no entry at or
 * above MATCH_AT, is a gap.
 */
export function matchRequirements(entries: Entry[], facts: RoleFacts | undefined, fit?: SearchFit): { matched: MatchedRequirement[]; gaps: MatchedRequirement[] } {
  const matched: MatchedRequirement[] = [];
  const gaps: MatchedRequirement[] = [];
  const words = new Map(entries.map((e) => [e.id, entryWords(e)]));
  for (const r of facts?.requirements ?? []) {
    if (r.kind === "gate") continue;
    const judged = fit?.requirements.find((x) => x.id === r.id);
    const found = new Map<string, { score: number; by: Set<"fit" | "words"> }>();
    if (judged?.profile && judged.verdict !== "missing") {
      for (const e of entriesForQuote(entries, judged.profile)) found.set(e.id, { score: 2, by: new Set(["fit"]) });
    }
    const want = contentWords(r.text);
    for (const e of entries) {
      const s = overlap(want, words.get(e.id)!);
      if (s < MATCH_AT) continue;
      const had = found.get(e.id);
      if (had) {
        had.by.add("words");
        had.score += s;
      } else found.set(e.id, { score: s, by: new Set(["words"]) });
    }
    const ranked = [...found.entries()].sort((a, b) => b[1].score - a[1].score).slice(0, ENTRIES_PER_REQUIREMENT);
    const by = [...new Set(ranked.flatMap(([, v]) => [...v.by]))].sort() as MatchedRequirement["by"];
    const m: MatchedRequirement = {
      id: r.id,
      text: r.text,
      importance: r.importance,
      kind: r.kind,
      ...(r.quote ? { quote: r.quote } : {}),
      entries: ranked.map(([id]) => id),
      by,
      ...(judged ? { verdict: judged.verdict } : {}),
    };
    (ranked.length && judged?.verdict !== "missing" ? matched : gaps).push(m);
  }
  return { matched, gaps };
}

// ---------------------------------------------------------------------------
// The pack

/** What the person chooses about a CV. Identity details are off unless they turn them on. */
export interface Choices {
  /** The CV's language, as a BCP 47 tag: "en-GB", "de". */
  lang: string;
  paper: "a4" | "letter";
  /** Pages at most: 1 early in a career, 2 otherwise. */
  pages: 1 | 2;
  /** Identity details they've chosen to show (photo is never ours to add). */
  show: { dateOfBirth?: boolean; nationality?: boolean; maritalStatus?: boolean; fullAddress?: boolean; graduationYears?: boolean };
  /** The typeface: Source Sans 3 or Charis SIL, both shipped with ojs so the PDF is the same everywhere. */
  font: "sans" | "serif";
  /** One accent on the name, headings and rules; body text is always black. */
  accent: "navy" | "black";
  /** The line under the name: the job's title (the role they're applying for), the profile's own headline, or none. */
  headline: "job" | "profile" | "off";
}

/** Countries that print on Letter paper; everyone else A4. */
const LETTER = new Set(["us", "usa", "united states", "canada", "ca", "mexico", "mx", "philippines", "ph", "chile", "cl", "colombia", "co"]);

export function defaultChoices(p: Profile, now = new Date()): Choices {
  const loc = (p.data.basics.location ?? "").toLowerCase();
  const letter = [...LETTER].some((c) => new RegExp(`(^|[ ,])${c}$`).test(loc.trim()));
  return { lang: letter ? "en-US" : "en-GB", paper: letter ? "letter" : "a4", pages: yearsWorked(p, now) < 3 ? 1 : 2, show: { graduationYears: false }, font: "sans", accent: "navy", headline: "job" };
}

/** Years in paid roles, overlaps counted once. */
export function yearsWorked(p: Profile, now = new Date()): number {
  const months = new Set<number>();
  const at = (d: string) => {
    const [y, m] = d.split("-");
    return Number(y) * 12 + (m ? Number(m) - 1 : 0);
  };
  const today = now.getUTCFullYear() * 12 + now.getUTCMonth();
  for (const r of p.roles) for (const x of r.doc.frontMatter.positions) for (let m = at(x.start); m <= (x.end ? at(x.end) : today); m++) months.add(m);
  return months.size / 12;
}

/** What a CV that isn't for one job is for: a kind of work, or nothing in particular (all-round). */
export interface PackAim {
  /** The kind of work they want, in their words or their search's. */
  work?: string;
  /** What they'd like to lead with. */
  leadWith?: string[];
}

export interface EvidencePack {
  /** `agency`: a recruitment agency posted it, or likely did, and why we think so. */
  job: { roleId: number; title: string; company: string; agency?: string };
  /** Set when it's a CV to give out, not one for a job: `job` is then empty. */
  aim?: PackAim;
  facts: FixedFacts;
  entries: Entry[];
  requirements: MatchedRequirement[];
  /** Requirements with nothing behind them: never claimed. */
  gaps: MatchedRequirement[];
  /** Gate requirements (right to work, licences): answered from the profile's facts. */
  gates: { id: string; text: string; quote?: string; verdict?: string }[];
  choices: Choices;
  /** Writing samples, by file name: for the letter's voice, never its facts. */
  writingSamples: string[];
}

export function evidencePack(p: Profile, job: EvidencePack["job"], o: { facts?: RoleFacts; fit?: SearchFit; choices?: Partial<Choices>; aim?: PackAim; now?: Date } = {}): EvidencePack {
  const entries = profileEntries(p);
  const { matched, gaps } = matchRequirements(entries, o.facts, o.fit);
  const gates = (o.facts?.requirements ?? [])
    .filter((r) => r.kind === "gate")
    .map((r) => {
      const v = o.fit?.gates.find((g) => g.id === r.id)?.verdict;
      return { id: r.id, text: r.text, ...(r.quote ? { quote: r.quote } : {}), ...(v ? { verdict: v } : {}) };
    });
  const d = defaultChoices(p, o.now);
  const choices: Choices = { ...d, ...o.choices, show: { ...d.show, ...o.choices?.show } };
  return { job, ...(o.aim ? { aim: o.aim } : {}), facts: fixedFacts(p), entries, requirements: matched, gaps, gates, choices, writingSamples: p.writingSamples };
}

/** For any AI writing about a job an agency posted: the company given isn't who they'd work for. */
export const agencyLine = (job: EvidencePack["job"]): string =>
  job.agency ? `About ${job.company}: ${job.agency} Unless the ad itself names ${job.company} as the employer, ${job.company} is only advertising the job: write of "the role you're advertising", never of joining or working for ${job.company}, and never guess who the employer is.` : "";

/** The pack as the writer reads it: entries by role, requirements with their entries, gaps, and the rules. */
export function packText(pack: EvidencePack): string {
  const about = !pack.aim
    ? [`Job ${pack.job.roleId}: ${pack.job.title} at ${pack.job.company}`, ...(pack.job.agency ? [agencyLine(pack.job)] : [])]
    : [pack.aim.work ? `The kind of work they want next (not work they've necessarily done): ${pack.aim.work}` : "An all-round CV, for no kind of work in particular", ...(pack.aim.leadWith?.length ? [`What they'd like to lead with: ${pack.aim.leadWith.join("; ")}`] : [])];
  const lines: string[] = [...about, ""];
  lines.push("## Entries (cite these by id; nothing else may be claimed)");
  for (const r of pack.facts.roles) {
    const es = pack.entries.filter((e) => e.role === r.role);
    if (!es.length) continue;
    const titles = r.positions.map((x) => x.title).join(", ");
    lines.push("", `### ${r.kind === "role" ? r.where : `Earlier: ${r.where}`} (role: ${r.role}; ${titles})`);
    if (r.skills.length) lines.push(`Skills listed: ${r.skills.join(", ")}`);
    for (const e of es) lines.push(`- ${e.id} [${e.section}${e.subheading ? ` / ${e.subheading}` : ""}${e.position ? `, as ${e.position}` : ""}] ${e.text}`);
  }
  const outside = pack.entries.filter((e) => e.kind === "outside");
  if (outside.length) lines.push("", "### Outside work (no role)", ...outside.map((e) => `- ${e.id} [${e.section}] ${e.text}`));
  const listed = pack.facts.listedSkills;
  if (listed.length) lines.push("", "## Skills they list on their own", `Only for a CV's Skills line, never said to have been used anywhere: ${listed.join(", ")}`);
  if (pack.requirements.length) {
    lines.push("", "## What the job asks for, and the entries behind it");
    for (const r of pack.requirements) lines.push(`- ${r.id} (${r.importance}) ${r.text}: ${r.entries.join(", ")}`);
  }
  if (pack.gaps.length) {
    lines.push("", "## Gaps: never claim these, or anything like them");
    for (const r of pack.gaps) {
      const want = contentWords(r.text);
      const has = listed.filter((s) => {
        const words = [...contentWords(s)];
        return words.length > 0 && words.every((w) => want.has(w));
      });
      lines.push(`- ${r.id} (${r.importance}) ${r.text}${has.length ? ` (they list ${has.join(", ")}: it may go in a CV's Skills line, and nowhere else)` : ""}`);
    }
  }
  if (pack.gates.length) {
    lines.push("", "## Conditions (facts from the profile, never written in lines)");
    for (const g of pack.gates) lines.push(`- ${g.id} ${g.text}${g.verdict ? `: ${g.verdict}` : ""}`);
  }
  return lines.join("\n");
}
