/**
 * What an ad says, read once per role from its fullest ad and shared by
 * every search and person: work mode, places, pay, level, visa, and the
 * requirements with how much each matters. The AI reads it without anyone's
 * profile, so how much a requirement matters is settled before the person
 * is looked at.
 *
 * Every fact carries a quote from the ad, and code checks each one
 * (quotes.ts): a fact whose quote isn't in the ad is dropped, as unknown.
 * Code also checks how much each requirement is said to matter, because ads
 * overstate and AIs overstate them more: "must" needs the ad's own wording
 * ("required", "must", "essential", a "Requirements" heading) or the title,
 * and is lowered to "should" without it; one guessed from what such jobs
 * usually ask is "should" at most; one under a "Nice to have" heading is
 * "nice".
 *
 * Code only, no AI: this checks what the AI hands in (`jobs facts --yaml`).
 */
import { createHash } from "node:crypto";
import { z } from "zod";
import { findQuote, normaliseForQuote, normaliseLines } from "./quotes.ts";

/** Bump when the facts asked for change, so old ones are read again. */
export const FACTS_VERSION = 1;

export const IMPORTANCE = ["must", "should", "nice"] as const;
export type Importance = (typeof IMPORTANCE)[number];
/**
 * gate: a legal or licence condition (right to work, a registration, a named
 * clearance, a driving licence when the job is driving). skill: the rest.
 */
export const REQUIREMENT_KINDS = ["gate", "skill"] as const;
export type RequirementKind = (typeof REQUIREMENT_KINDS)[number];

/** The most requirements kept: the ones that matter, not every line of the ad. */
export const MAX_REQUIREMENTS = 12;

/** "unknown", null or left out all mean the ad doesn't say. */
const unknown = (v: unknown) => (v === null || (typeof v === "string" && v.trim().toLowerCase() === "unknown") ? undefined : v);
/** An empty quote is let in here: checkFacts drops that one fact and counts it, rather than losing the whole answer. */
const quoted = <T extends z.ZodType>(value: T) => z.preprocess(unknown, z.object({ value, quote: z.string() }).optional());

export const AdPay = z
  .object({
    min: z.number().positive().optional(),
    max: z.number().positive().optional(),
    currency: z.string().length(3).transform((c) => c.toUpperCase()),
    period: z.enum(["year", "month", "day", "hour"]),
    /** What it covers, as the ad says: "base", "OTE", "base plus bonus". */
    covers: z.string().optional(),
  })
  .refine((p) => p.min !== undefined || p.max !== undefined, "pay needs a min or a max")
  .refine((p) => p.min === undefined || p.max === undefined || p.min <= p.max, "pay min is above its max");
export type AdPay = z.infer<typeof AdPay>;

export const RequirementInput = z
  .object({
    /** The requirement in a few words: "5+ years of Go", "UK right to work". */
    text: z.string().min(1),
    kind: z.enum(REQUIREMENT_KINDS),
    importance: z.enum(IMPORTANCE),
    /** The ad's words for it. Left out only when inferred. */
    quote: z.string().min(1).optional(),
    /** Not in the ad: what such jobs usually ask. "should" at most. */
    inferred: z.boolean().optional(),
  })
  .refine((r) => r.quote || r.inferred, "a requirement needs the ad's quote, or inferred: true");

/** What the AI hands in. */
export const FactsInput = z.object({
  workMode: quoted(z.enum(["remote", "hybrid", "onsite"])),
  /** Office days a week asked for. */
  officeDays: quoted(z.number().min(0).max(7)),
  places: quoted(z.array(z.string().min(1)).min(1)),
  contract: quoted(z.enum(["permanent", "contract", "freelance", "temporary", "internship"])),
  /** "Full time", "4 days a week", "37.5 hours". */
  hours: quoted(z.string().min(1)),
  start: quoted(z.string().min(1)),
  pay: quoted(AdPay),
  level: z
    .preprocess(
      unknown,
      z
        .object({
          /** Years of experience asked for, the least. */
          years: quoted(z.number().min(0).max(40)),
          /** What they'd own: "the payments platform", "a team of 6". */
          scope: quoted(z.string().min(1)),
          /** How many people they'd lead. */
          leads: quoted(z.number().int().min(0)),
          reportsTo: quoted(z.string().min(1)),
          /** When the ad contradicts itself on level: a "graduate" title asking for staff-level work. */
          mixed: quoted(z.string().min(1)),
        })
        .optional(),
    )
    .optional(),
  /** Whether they sponsor visas. Silent is unknown. */
  visa: quoted(z.enum(["yes", "no"])),
  languages: quoted(z.array(z.string().min(1)).min(1)),
  requirements: z.array(RequirementInput).max(MAX_REQUIREMENTS, `at most ${MAX_REQUIREMENTS} requirements: the ones that matter`).default([]),
  /** Doubts about the ad itself: "only boilerplate, no team or scope". */
  notes: z.array(z.string().min(1)).max(3).default([]),
});
export type FactsInput = z.infer<typeof FactsInput>;

export interface Quoted<T> {
  value: T;
  quote: string;
}

export interface Requirement {
  /** "r1", "r2"…: how a fit refers to it. */
  id: string;
  text: string;
  kind: RequirementKind;
  importance: Importance;
  quote?: string;
  inferred?: true;
}

/** What an ad says, checked. A fact left out is unknown. */
export interface RoleFacts {
  workMode?: Quoted<"remote" | "hybrid" | "onsite">;
  officeDays?: Quoted<number>;
  places?: Quoted<string[]>;
  contract?: Quoted<"permanent" | "contract" | "freelance" | "temporary" | "internship">;
  hours?: Quoted<string>;
  start?: Quoted<string>;
  /** `from: "board"` when the ad's words give no pay and the job board does, "told" when the employer told them (boardsays.ts): never saved, filled in each time. */
  pay?: Quoted<AdPay> & { from?: "board" | "told" };
  level?: { years?: Quoted<number>; scope?: Quoted<string>; leads?: Quoted<number>; reportsTo?: Quoted<string>; mixed?: Quoted<string> };
  visa?: Quoted<"yes" | "no">;
  languages?: Quoted<string[]>;
  requirements: Requirement[];
  notes: string[];
}

export interface FactsCheck {
  facts: RoleFacts;
  /** Facts dropped because their quote isn't in the ad. */
  dropped: { fact: string; quote: string; why: string }[];
  /** Requirements whose importance code lowered, and why. */
  lowered: { id: string; text: string; from: Importance; to: Importance; why: string }[];
  /** How many quotes were checked, and how many failed: a quality signal per model. */
  quotes: { checked: number; failed: number };
}

/** The ad's own words for "this is required" (English, German, French, Spanish, Dutch). */
const MUST_WORDS =
  /\b(required|requirements?|must|essential|mandatory|minimum|need|needs|needed|necessary|erforderlich|zwingend|voraussetzung(en)?|obligatoire|requis|indispensable|imprescindible|obligatorio|necesario|vereist|verplicht)\b/;
/** Its words for "nice to have". */
const NICE_WORDS = /\b(nice[- ]to[- ]haves?|bonus|a plus|plus points?|preferred|desirable|ideally|advantageous|wünschenswert|von vorteil|un plus|atout|deseable|pluspunt)\b/;

/** Longest a heading line can be. */
const HEADING_MAX = 60;
/** How far above a quote to look for its heading. */
const HEADING_LINES = 40;

/**
 * The kind of section a place in the ad sits under: "must" under a
 * "Requirements" heading, "nice" under "Nice to have", or undefined when
 * there's no such heading close above it.
 */
function sectionAt(lines: string[], line: number): "must" | "nice" | undefined {
  for (let i = line - 1; i >= Math.max(0, line - HEADING_LINES); i--) {
    const l = lines[i]!.replace(/^[\s*•·\-–—#>]+/, "").trim();
    if (!l || l.length > HEADING_MAX) continue;
    const words = l.split(" ").length;
    const colon = l.endsWith(":");
    const nice = NICE_WORDS.test(l);
    const must = MUST_WORDS.test(l);
    if (colon || (words <= 5 && (nice || must))) {
      if (nice) return "nice";
      if (must) return "must";
      // Another heading ("Benefits:", "About you:"): the quote isn't under a requirements heading.
      if (colon) return undefined;
    }
  }
  return undefined;
}

const RANK: Record<Importance, number> = { must: 0, should: 1, nice: 2 };
const atMost = (i: Importance, cap: Importance): Importance => (RANK[i] < RANK[cap] ? cap : i);

/** Changes when the ad's words change, whatever its spacing. */
export function adTextHash(text: string): string {
  return createHash("sha256").update(normaliseForQuote(text)).digest("hex").slice(0, 16);
}

/**
 * Checks what the AI read from an ad against the ad: quotes, and how much
 * each requirement matters. `text` is the ad as the AI read it; `title` the
 * role's title (whose words can make a requirement a must).
 */
export function checkFacts(input: FactsInput, ad: { text: string; title: string }): FactsCheck {
  const dropped: FactsCheck["dropped"] = [];
  const lowered: FactsCheck["lowered"] = [];
  const quotes = { checked: 0, failed: 0 };
  const check = (fact: string, quote: string): ReturnType<typeof findQuote> => {
    quotes.checked++;
    const m = findQuote(ad.text, quote);
    if (!m.ok) {
      quotes.failed++;
      dropped.push({ fact, quote, why: m.why ?? "not in the ad" });
    }
    return m;
  };
  const keep = <T>(fact: string, q: Quoted<T> | undefined): Quoted<T> | undefined => (q && check(fact, q.quote).ok ? q : undefined);

  const facts: RoleFacts = { requirements: [], notes: input.notes };
  const simple = ["workMode", "officeDays", "places", "contract", "hours", "start", "pay", "visa", "languages"] as const;
  for (const k of simple) {
    const v = keep(k, input[k] as Quoted<unknown> | undefined);
    if (v) (facts as unknown as Record<string, unknown>)[k] = v;
  }
  if (input.level) {
    const level: NonNullable<RoleFacts["level"]> = {};
    for (const k of ["years", "scope", "leads", "reportsTo", "mixed"] as const) {
      const v = keep(`level.${k}`, input.level[k] as Quoted<never> | undefined);
      if (v) level[k] = v;
    }
    if (Object.keys(level).length) facts.level = level;
  }

  const flat = normaliseLines(ad.text);
  const lines = flat.split("\n");
  const lineOf = (at: number) => flat.slice(0, at).split("\n").length - 1;
  let n = 0;
  for (const r of input.requirements) {
    const id = `r${++n}`;
    let importance: Importance = r.importance;
    const lower = (to: Importance, why: string) => {
      if (RANK[to] <= RANK[importance]) return;
      lowered.push({ id, text: r.text, from: importance, to, why });
      importance = to;
    };
    if (r.quote) {
      const m = check(`requirement ${id} (${r.text})`, r.quote);
      if (!m.ok) {
        n--;
        continue;
      }
      const q = normaliseForQuote(r.quote);
      const section = sectionAt(lines, lineOf(m.start!));
      // The quote's own words beat the heading above it: "you must have…" after a "Nice to have" list is still a must.
      if (NICE_WORDS.test(q) || (section === "nice" && !MUST_WORDS.test(q))) lower("nice", "the ad lists it as nice to have");
      else if (importance === "must" && !MUST_WORDS.test(q) && section !== "must" && !findQuote(ad.title, r.quote).ok)
        lower("should", 'the ad doesn\'t say it\'s required ("required", "must", "essential" or a requirements heading)');
      facts.requirements.push({ id, text: r.text, kind: r.kind, importance, quote: r.quote });
    } else {
      lower("should", "guessed, not in the ad");
      facts.requirements.push({ id, text: r.text, kind: r.kind, importance, inferred: true });
    }
  }
  return { facts, dropped, lowered, quotes };
}
