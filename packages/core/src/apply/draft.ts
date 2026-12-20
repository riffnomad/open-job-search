/**
 * What the writer hands in: a CV, letter or form answers as lines, each
 * citing the entries it comes from. Employers, titles, dates, contact details
 * and education aren't lines: code fills them in from the profile.
 */
import { parse as parseYaml } from "yaml";
import { z } from "zod";
import { SourceError } from "../jobs/source.ts";

/**
 * Notes about an offer: asking for time, asking for it in writing, a counter,
 * asking about other terms, accepting, declining, asking for a deadline to be
 * extended, and answering a counter-offer from their current employer.
 */
export const OFFER_NOTE_KINDS = ["time", "written", "counter", "terms", "accept", "decline", "extend", "counter-offer"] as const;
export type OfferNoteKind = (typeof OFFER_NOTE_KINDS)[number];
export const isOfferNoteKind = (k: string): k is OfferNoteKind => (OFFER_NOTE_KINDS as readonly string[]).includes(k);
/** Short notes sent after applying: a check-in, a thank-you, an answer to them, a withdrawal, a request for adjustments, and the offer notes. */
export const NOTE_KINDS = ["checkin", "thanks", "reply", "withdraw", "adjustments", ...OFFER_NOTE_KINDS] as const;
export type NoteKind = (typeof NOTE_KINDS)[number];
export const DRAFT_KINDS = ["cv", "letter", "answers", ...NOTE_KINDS] as const;
export const isNoteKind = (k: string): k is NoteKind => (NOTE_KINDS as readonly string[]).includes(k);
export type DraftKind = (typeof DRAFT_KINDS)[number];

/** CV sections the writer may write. Contact details, education, certifications and languages come from the profile. */
export const CV_SECTIONS = ["Summary", "Experience", "Earlier experience", "Skills", "Projects", "Volunteering"] as const;
/** CV sections code fills in: a line written in one is refused. */
export const FILLED_SECTIONS = ["Contact", "Education", "Certifications", "Languages", "Personal details"] as const;
export const LETTER_SECTIONS = ["Opening", "Body", "Closing"] as const;

export const Line = z.object({
  /** CV: one of CV_SECTIONS. Letter: Opening, Body or Closing. Answers: the form's question. A note: any, or left out. */
  section: z.string().min(1).default("Body"),
  /** The role or past life it's under (the file's name, from the pack): needed in Experience and Earlier experience. */
  role: z.string().min(1).optional(),
  text: z.string().min(1),
  /** Entry IDs it comes from. */
  from: z.array(z.string().min(1)).default([]),
  /** The person's own words (a letter's "why this company"): not checked against entries, but they confirm it. */
  own: z.boolean().optional(),
  /** A form's character limit for this answer. */
  limit: z.number().int().positive().optional(),
});
export type Line = z.infer<typeof Line>;

export const Draft = z.object({
  kind: z.enum(DRAFT_KINDS),
  lines: z.array(Line).min(1, "a draft needs at least one line"),
  /** Letter only: the person chose not to add a sentence of their own. */
  ownSentence: z.literal("declined").optional(),
  /** A counter: what the number rests on (market pay, the role's scope, an offer recorded elsewhere), or a relational reason. */
  reason: z.enum(["market", "scope", "competing", "relational"]).optional(),
  /**
   * A note: what the person gave for it. The stage it's about, who it's to,
   * what they want in it, and the message it answers. Their names and numbers
   * count as known when it's checked.
   */
  given: z.object({ stage: z.string().optional(), to: z.string().optional(), told: z.string().optional(), message: z.string().optional() }).optional(),
  /** They chose to mention their current pay: never otherwise. */
  currentPay: z.literal("shared").optional(),
});
export type Draft = z.infer<typeof Draft>;

const problems = (e: z.ZodError) => e.issues.map((i) => `${i.path.join(".") || "draft"}: ${i.message}`).join("; ");

/** A draft written as YAML by the agent. Throws in plain words when it isn't valid. */
export function parseDraftYaml(text: string): Draft {
  let raw: unknown;
  try {
    raw = parseYaml(text);
  } catch (e) {
    throw new SourceError(`that isn't valid YAML: ${(e as Error).message}`);
  }
  const parsed = Draft.safeParse(raw ?? {});
  if (!parsed.success) throw new SourceError(`that draft isn't valid: ${problems(parsed.error)}`);
  return parsed.data;
}

/** How the agent hands a CV draft back. */
export const DRAFT_YAML_EXAMPLE = `kind: cv
lines:
  - {section: Summary, text: "Backend engineer who cut route planning from 40 minutes to 3 for a parcel network.", from: ["acme-logistics#1a2b", "acme-logistics#3c4d"]}
  - {section: Experience, role: acme-logistics, text: "Rebuilt route planning, cutting it from 40 minutes to 3 minutes per depot.", from: ["acme-logistics#1a2b", "acme-logistics#3c4d"]}
  - {section: Skills, text: "TypeScript, PostgreSQL", from: ["acme-logistics#5e6f"]}`;
