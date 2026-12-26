/**
 * profile.yaml: the short, structured part of the profile. The deep
 * experience lives in roles/*.md and past-lives/*.md (see role-file.ts).
 *
 * Everything has a default so a new or half-filled profile still loads;
 * `reviewProfile` (later) tells the user what's missing.
 *
 * Only what's true of the person whatever they apply for. What they're
 * looking for (roles, locations, salary) belongs to a search: search.ts.
 */
import { z } from "zod";
import { PartialDate } from "./dates.ts";

const yearMonth = PartialDate;
const year = PartialDate;

export const LANGUAGE_LEVELS = ["native", "fluent", "professional", "conversational", "basic"] as const;

export const WORK_STATUSES = ["citizen", "settled", "visa", "needs-sponsorship"] as const;

/** What they've done outside a job that says what they can do. */
export const OUTSIDE_KINDS = ["project", "talk", "volunteering", "award"] as const;
export type OutsideKind = (typeof OUTSIDE_KINDS)[number];

export const Basics = z.object({
  name: z.string().optional(),
  headline: z.string().optional(),
  location: z.string().optional(),
  email: z.email().optional(),
  phone: z.string().optional(),
  links: z.array(z.object({ label: z.string(), url: z.url() })).default([]),
});

export const Eligibility = z.object({
  /** Where the user may work, and on what basis. */
  workAuthorization: z
    .array(
      z.object({
        country: z.string().min(1),
        status: z.enum(WORK_STATUSES),
        visaType: z.string().optional(), // e.g. "Skilled Worker", "Graduate", "Student"
        expires: yearMonth.optional(),
      }),
    )
    .default([]),
  /**
   * Limits that are separate from "am I allowed to hold this job at all":
   * a student visa capped at 20 hours a week in term time, a permit that
   * starts on a given date, a fixed notice period ending.
   */
  constraints: z
    .array(
      z.object({
        kind: z.enum(["hours", "start-date", "location", "other"]),
        note: z.string().min(1),
        until: yearMonth.optional(),
      }),
    )
    .default([]),
  securityClearance: z
    .array(
      z.object({
        country: z.string().min(1),
        level: z.string().min(1), // e.g. "BPSS", "SC", "DV"
        active: z.boolean().default(true),
      }),
    )
    .default([]),
  /** How long before they can start a new job, in their words: "1 month", "immediately". */
  noticePeriod: z.string().optional(),
});

export const ProfileData = z.object({
  version: z.literal(1).default(1),
  basics: Basics.default({ links: [] }),
  /** No level: they haven't said, and nobody guesses. */
  languages: z.array(z.object({ language: z.string().min(1), level: z.enum(LANGUAGE_LEVELS).optional() })).default([]),
  /** Skills they list on their own, not tied to a job. A job's own skills are in its file. */
  skills: z.array(z.string().min(1)).default([]),
  outsideWork: z.array(z.object({ kind: z.enum(OUTSIDE_KINDS), text: z.string().min(1) })).default([]),
  education: z
    .array(
      z
        .object({
          /** Left out when a CV doesn't name it: the qualification still counts. */
          institution: z.string().min(1).optional(),
          qualification: z.string().optional(),
          field: z.string().optional(),
          start: year.optional(),
          end: year.optional(),
          notes: z.string().optional(),
        })
        .refine((e) => e.institution || e.qualification || e.field, { path: ["institution"], message: "Say where, the qualification or the subject." }),
    )
    .default([]),
  certifications: z
    .array(z.object({ name: z.string().min(1), issuer: z.string().optional(), date: year.optional(), expires: year.optional() }))
    .default([]),
  gaps: z.array(z.object({ start: yearMonth, end: yearMonth.optional(), note: z.string().optional() })).default([]),
  eligibility: Eligibility.default({ workAuthorization: [], constraints: [], securityClearance: [] }),
});
export type ProfileData = z.infer<typeof ProfileData>;

/** "Welsh (fluent)", or "Welsh" when they haven't said how well. */
export const languageText = (l: ProfileData["languages"][number]): string => (l.level ? `${l.language} (${l.level})` : l.language);

/** The skills listed on their own that no role or past life lists. */
export function looseSkills(listed: string[], inRoles: string[]): string[] {
  const have = new Set(inRoles.map((s) => s.trim().toLowerCase()));
  return listed.filter((s) => !have.has(s.trim().toLowerCase()));
}
