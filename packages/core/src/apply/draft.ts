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
/** What an application folder keeps. A message to someone who could help is kept apart (messages.ts). */
export const APPLICATION_KINDS = ["cv", "letter", "answers", ...NOTE_KINDS] as const;
export const DRAFT_KINDS = [...APPLICATION_KINDS, "message"] as const;
export const isNoteKind = (k: string): k is NoteKind => (NOTE_KINDS as readonly string[]).includes(k);
/** Short plain text to paste and send: a note, or a message to someone who could help. */
export const isShortKind = (k: string): k is NoteKind | "message" => isNoteKind(k) || k === "message";
export type DraftKind = (typeof DRAFT_KINDS)[number];

/** CV sections the writer may write. Contact details, education, certifications and languages come from the profile. */
export const CV_SECTIONS = ["Summary", "Experience", "Earlier experience", "Skills", "Projects", "Talks", "Volunteering", "Awards"] as const;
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
  /** With own: what they told you, when the line is their reason tidied up rather than word for word. Code compares the two. */
  said: z.string().min(1).optional(),
  /** A form's character limit for this answer. */
  limit: z.number().int().positive().optional(),
});
export type Line = z.infer<typeof Line>;

/** Why they're writing to someone who could help with a job. */
export const MESSAGE_PURPOSES = ["ask", "reconnect", "intro", "chat", "recruiter"] as const;
export type MessagePurpose = (typeof MESSAGE_PURPOSES)[number];

/** A message to someone who could help: what it's for, who it's to, and what the person gave for it. */
export const MessageGiven = z.object({
  purpose: z.enum(MESSAGE_PURPOSES),
  /** Their name, and what the greeting calls them. */
  to: z.string().min(1),
  called: z.string().min(1),
  /** Their saved contact, when they're one. */
  contact: z.string().optional(),
  position: z.string().optional(),
  how: z.string().optional(),
  /** An introduction: who they'd like to be introduced to. */
  person: z.string().optional(),
  told: z.string().optional(),
  /** An ordinary message, or the note with a LinkedIn connection request (which has a short limit). */
  via: z.enum(["message", "invite"]),
  /** The job ad's link. */
  link: z.string().optional(),
});
export type MessageGiven = z.infer<typeof MessageGiven>;

export const Draft = z.object({
  kind: z.enum(DRAFT_KINDS),
  lines: z.array(Line).min(1, "a draft needs at least one line"),
  /** Letter only: the person chose not to add a sentence of their own. */
  ownSentence: z.literal("declined").optional(),
  /** A counter: what the number rests on (market pay, the role's scope, an offer recorded elsewhere), or a relational reason. */
  reason: z.enum(["market", "scope", "competing", "relational"]).optional(),
  /**
   * A note: what the person gave for it. The stage it's about, who it's to,
   * what they want in it, and the message it answers. About an offer: the
   * one figure they're asking for, the day they'll answer by, and whether
   * they're staying where they are. Their names and numbers count as known
   * when it's checked.
   */
  given: z
    .object({
      stage: z.string().optional(),
      to: z.string().optional(),
      told: z.string().optional(),
      message: z.string().optional(),
      number: z.number().positive().optional(),
      on: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
      staying: z.boolean().optional(),
    })
    .optional(),
  message: MessageGiven.optional(),
  /** They chose to mention their current pay: never otherwise. */
  currentPay: z.literal("shared").optional(),
});
export type Draft = z.infer<typeof Draft>;

/** A note or message as it's sent: a paragraph to a line, or all on one line for a connection request. */
export const shortText = (d: Draft): string => (d.message?.via === "invite" ? d.lines.map((l) => l.text.replace(/\s+/g, " ").trim()).join(" ") : d.lines.map((l) => l.text).join("\n\n"));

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
