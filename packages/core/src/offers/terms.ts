/**
 * An offer's terms, as the person was told them or has them in writing,
 * and what they're worth worked out the same way every time: pension on a
 * band or on the whole salary, holiday with or without bank holidays, a
 * bonus that's guaranteed or only a target. Equity is never counted as
 * money: it's shown as a range that starts at nothing.
 *
 * Code only, no AI. Nothing here judges an offer good or bad.
 */
import { parse as parseYaml } from "yaml";
import { z } from "zod";
import { SourceError } from "../jobs/source.ts";
import type { Salary } from "../preferences.ts";
import { type Rule, UK_RULES } from "./rules.ts";

/** How they have it: told (on a call) or written (an email, a letter, a contract). */
export const HOW = ["told", "written"] as const;
export type How = (typeof HOW)[number];

const Money = z.number().nonnegative();
const term = <S extends z.ZodRawShape>(shape: S) => z.object({ ...shape, how: z.enum(HOW).optional() }).strict();

export const EQUITY_TYPES = ["options", "emi", "rsu", "growth-shares", "other"] as const;

export const OfferTerms = z
  .object({
    currency: z.string().length(3).optional(),
    period: z.enum(["year", "day", "hour"]).optional(),
    /** How they have every term unless a term says otherwise. */
    how: z.enum(HOW).optional(),
    base: term({ amount: Money }).optional(),
    bonus: term({ amount: Money.optional(), percent: z.number().min(0).max(500).optional(), guaranteed: z.boolean().default(false) }).refine((b) => b.amount !== undefined || b.percent !== undefined, "a bonus needs an amount or a percent").optional(),
    /** The employer's contribution, and what it's a percentage of: the auto-enrolment band, the whole salary, or not known yet. */
    pension: term({ percent: z.number().min(0).max(100), on: z.enum(["band", "full", "unknown"]).default("unknown") }).optional(),
    salarySacrifice: term({ offered: z.boolean() }).optional(),
    /** Days a year, and whether bank holidays come on top or are part of them. */
    holiday: term({ days: z.number().min(0).max(100), bankHolidays: z.enum(["plus", "including", "unknown"]).default("unknown") }).optional(),
    notice: term({ weeks: z.number().min(0).max(104).optional(), months: z.number().min(0).max(24).optional() }).refine((n) => n.weeks !== undefined || n.months !== undefined, "notice needs weeks or months").optional(),
    probation: term({ months: z.number().min(0).max(24) }).optional(),
    /** Days a week in the office. */
    officeDays: term({ days: z.number().min(0).max(7) }).optional(),
    start: term({ on: z.string().min(1) }).optional(),
    signOn: term({ amount: Money, clawbackMonths: z.number().min(0).max(60).optional() }).optional(),
    relocation: term({ amount: Money.optional(), note: z.string().optional() }).optional(),
    equity: term({
      type: z.enum(EQUITY_TYPES),
      /** How many options or shares. */
      units: z.number().nonnegative().optional(),
      /** What the company says it's worth: their story, never counted. */
      companyValue: Money.optional(),
      /** A cautious value, if the person has one (after preference shares, a lower valuation). */
      cautiousValue: Money.optional(),
      strike: Money.optional(),
      vestingYears: z.number().min(0).max(10).optional(),
      cliffMonths: z.number().min(0).max(60).optional(),
      /** What happens to it if they leave: "unvested lapses; 90 days to exercise". */
      onLeaving: z.string().optional(),
      /** Shares in a company listed on a stock market. */
      listed: z.boolean().optional(),
    }).optional(),
    /** Months after leaving they couldn't work for a competitor. */
    nonCompete: term({ months: z.number().min(0).max(60) }).optional(),
    visa: term({ sponsored: z.boolean() }).optional(),
    /** Whether the offer depends on something (references, checks), and on what. */
    conditions: term({ conditional: z.boolean(), on: z.string().optional() }).optional(),
    deadline: z.string().optional(),
    /** Anything else, in their words: "private health cover", "£1,000 learning budget". */
    other: z.array(z.string().min(1)).default([]),
  })
  .strict();
export type OfferTerms = z.infer<typeof OfferTerms>;

/** The terms that are a thing offered (not the currency, period or deadline). */
export const TERM_KEYS = ["base", "bonus", "pension", "salarySacrifice", "holiday", "notice", "probation", "officeDays", "start", "signOn", "relocation", "equity", "nonCompete", "visa", "conditions"] as const;
export type TermKey = (typeof TERM_KEYS)[number];

export const TERM_NAMES: Record<TermKey, string> = {
  base: "base pay",
  bonus: "bonus",
  pension: "pension",
  salarySacrifice: "salary sacrifice",
  holiday: "holiday",
  notice: "notice",
  probation: "probation",
  officeDays: "office days",
  start: "start date",
  signOn: "sign-on bonus",
  relocation: "relocation",
  equity: "equity",
  nonCompete: "non-compete",
  visa: "visa sponsorship",
  conditions: "conditions",
};

export const OFFER_YAML_EXAMPLE = `currency: GBP
how: told            # or written; a term can say its own how
base: {amount: 62000}
bonus: {percent: 10, guaranteed: false}
pension: {percent: 5, on: band}          # band, full or unknown
holiday: {days: 25, bankHolidays: plus}  # plus, including or unknown
officeDays: {days: 2}
probation: {months: 6}
notice: {months: 1}
nonCompete: {months: 6}
equity: {type: options, units: 4000, companyValue: 20000, vestingYears: 4, cliffMonths: 12}
conditions: {conditional: true, on: references}
other: ["private health cover"]`;

const problems = (e: z.ZodError) => e.issues.map((i) => `${i.path.join(".") || "offer"}: ${i.message}`).join("; ");

/** Terms written as YAML: throws in plain words when they aren't valid. */
export function parseOfferYaml(text: string): OfferTerms {
  let raw: unknown;
  try {
    raw = parseYaml(text);
  } catch (e) {
    throw new SourceError(`that isn't valid YAML: ${(e as Error).message.split("\n")[0]}`);
  }
  const r = OfferTerms.safeParse(raw ?? {});
  if (!r.success) throw new SourceError(`those terms aren't valid: ${problems(r.error)}. Like this:\n${OFFER_YAML_EXAMPLE}`);
  return r.data;
}

/** What can be taken off an offer: a term that was dropped or put in by mistake, the other things, the deadline. */
export const GONE_KEYS = [...TERM_KEYS, "other", "deadline"] as const;
export type GoneKey = (typeof GONE_KEYS)[number];

/** Terms as `parseOfferYaml` reads them, where `null` takes one off: "nonCompete: null". */
export function parseOfferChange(text: string): { terms: OfferTerms; gone: GoneKey[] } {
  let raw: unknown;
  try {
    raw = parseYaml(text);
  } catch {
    return { terms: parseOfferYaml(text), gone: [] };
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { terms: parseOfferYaml(text), gone: [] };
  const gone = GONE_KEYS.filter((k) => (raw as Record<string, unknown>)[k] === null);
  const rest = Object.fromEntries(Object.entries(raw).filter(([k]) => !(gone as string[]).includes(k)));
  return { terms: parseOfferYaml(JSON.stringify(rest)), gone };
}

/**
 * A revised offer changes some terms: the latest of each wins, the rest stay,
 * and those in `gone` are taken off. Each term keeps how they have it: new
 * pay in writing doesn't put the old pension in writing, and a changed term
 * counts as told unless it says otherwise.
 */
export function mergeTerms(before: OfferTerms | undefined, after: OfferTerms, gone: readonly GoneKey[] = []): { terms: OfferTerms; changed: TermKey[] } {
  if (!before) return { terms: after, changed: TERM_KEYS.filter((k) => after[k] !== undefined) };
  const { how: _, ...kept } = before;
  const terms: Record<string, unknown> = {
    ...kept,
    ...(after.currency ? { currency: after.currency } : {}),
    ...(after.period ? { period: after.period } : {}),
    ...(after.deadline ? { deadline: after.deadline } : {}),
    other: [...new Set([...(gone.includes("other") ? [] : before.other), ...after.other])],
  };
  if (gone.includes("deadline") && !after.deadline) delete terms.deadline;
  const value = (t: object | undefined) => JSON.stringify({ ...t, how: undefined });
  const changed: TermKey[] = [];
  for (const k of TERM_KEYS) {
    const [was, now] = [before[k], after[k]];
    if (now !== undefined) {
      const same = was !== undefined && value(was) === value(now);
      const how = now.how ?? after.how ?? (same ? howOf(before, k) : "told");
      terms[k] = { ...now, how };
      if (!same || how !== howOf(before, k)) changed.push(k);
    } else if (was !== undefined && gone.includes(k)) {
      delete terms[k];
      changed.push(k);
    } else if (was !== undefined) terms[k] = { ...was, how: howOf(before, k) };
  }
  return { terms: terms as OfferTerms, changed };
}

/** How they have a term: its own how, the offer's, or told. */
export const howOf = (t: OfferTerms, k: TermKey): How => (t[k] as { how?: How } | undefined)?.how ?? t.how ?? "told";

// ---------------------------------------------------------------------------
// What it's worth

export interface OfferValue {
  currency: string;
  period: "year" | "day" | "hour";
  base?: number;
  /** A bonus that's guaranteed: counted. */
  bonusGuaranteed: number;
  /** A target bonus: shown, never counted. */
  bonusTarget?: number;
  /** The employer's pension a year, worked out on the band or the whole salary. When it's not known which: both. */
  pension?: { amount: number; on: "band" | "full" } | { band: number; full: number; on: "unknown" };
  signOn?: number;
  /** Base plus a guaranteed bonus: what's compared with their numbers. */
  guaranteed?: number;
  /** Guaranteed pay plus the employer's pension (the lower figure when it's not known which). */
  total?: number;
  /** Days off a year including bank holidays, when that's known. */
  daysOff?: number;
  /** Equity as a range from nothing: never counted towards anything. */
  equity?: { low: 0; cautious?: number; companyValue?: number; missing: string[] };
}

const UK = (currency: string) => currency === "GBP";

/** Employer pension a year on a salary: on the auto-enrolment band, or on all of it. */
export function pensionOn(base: number, percent: number, on: "band" | "full"): number {
  const b = UK_RULES.pensionBand;
  const pay = on === "full" ? base : Math.max(0, Math.min(base, b.upper) - b.lower);
  return Math.round((pay * percent) / 100);
}

/** What an offer is worth, worked out the same way for every offer. */
export function offerValue(t: OfferTerms, o: { currency?: string } = {}): OfferValue {
  const currency = t.currency ?? o.currency ?? "GBP";
  const period = t.period ?? "year";
  const base = t.base?.amount;
  const bonus = t.bonus ? (t.bonus.amount ?? (base !== undefined && t.bonus.percent !== undefined ? Math.round((base * t.bonus.percent) / 100) : undefined)) : undefined;
  const v: OfferValue = { currency, period, bonusGuaranteed: t.bonus?.guaranteed && bonus ? bonus : 0 };
  if (base !== undefined) v.base = base;
  if (bonus !== undefined && !t.bonus?.guaranteed) v.bonusTarget = bonus;
  if (base !== undefined && t.pension && period === "year") {
    const full = pensionOn(base, t.pension.percent, "full");
    if (t.pension.on === "full" || !UK(currency)) v.pension = t.pension.on === "unknown" ? { band: full, full, on: "unknown" } : { amount: full, on: "full" };
    else if (t.pension.on === "band") v.pension = { amount: pensionOn(base, t.pension.percent, "band"), on: "band" };
    else v.pension = { band: pensionOn(base, t.pension.percent, "band"), full, on: "unknown" };
  }
  if (t.signOn) v.signOn = t.signOn.amount;
  if (base !== undefined) {
    v.guaranteed = base + v.bonusGuaranteed;
    const p = v.pension ? ("amount" in v.pension ? v.pension.amount : Math.min(v.pension.band, v.pension.full)) : 0;
    v.total = v.guaranteed + p;
  }
  if (t.holiday && t.holiday.bankHolidays !== "unknown") v.daysOff = t.holiday.days + (t.holiday.bankHolidays === "plus" ? UK_RULES.holiday.bankHolidays : 0);
  if (t.equity) {
    const e = t.equity;
    const missing = [
      e.units === undefined ? "how many options or shares" : "",
      !e.listed && e.type !== "rsu" && e.strike === undefined ? "the strike price (the price to buy each share)" : "",
      e.vestingYears === undefined ? "the vesting schedule" : "",
      e.cliffMonths === undefined ? "the cliff (time before any vests)" : "",
      !e.onLeaving ? "what happens to it on leaving" : "",
      !e.listed ? "the latest valuation, and whether investors' shares are paid out first" : "",
    ].filter(Boolean);
    v.equity = { low: 0, ...(e.cautiousValue !== undefined ? { cautious: e.cautiousValue } : {}), ...(e.companyValue !== undefined ? { companyValue: e.companyValue } : {}), missing };
  }
  return v;
}

export const money = (n: number, currency = "GBP") => {
  const sym: Record<string, string> = { GBP: "£", USD: "$", EUR: "€" };
  const s = Math.round(n).toLocaleString("en-GB");
  return sym[currency] ? `${sym[currency]}${s}` : `${s} ${currency}`;
};

export interface Against {
  /** Their number: min, target or ask. */
  of: "min" | "target" | "ask";
  number: number;
  /** Guaranteed pay minus their number. */
  diff: number;
}

/**
 * Guaranteed pay (base plus a guaranteed bonus) against their own numbers.
 * Nothing when the currency or period differ: never converted.
 */
export function againstNumbers(v: OfferValue, s: Salary | undefined): { against: Against[]; note?: string } {
  if (!s || v.guaranteed === undefined) return { against: [] };
  if (s.currency !== v.currency || s.period !== v.period) return { against: [], note: `their numbers are in ${s.currency} a ${s.period} and this offer is in ${v.currency} a ${v.period}: not compared` };
  const against: Against[] = [];
  for (const of of ["min", "target", "ask"] as const) {
    const n = s[of];
    if (n !== undefined) against.push({ of, number: n, diff: v.guaranteed - n });
  }
  return { against };
}

const OF_TEXT = { min: "minimum", target: "target", ask: "ask" } as const;

export function againstText(a: Against[], currency: string): string {
  return a.map((x) => (x.diff === 0 ? `the same as their ${OF_TEXT[x.of]}` : `${money(Math.abs(x.diff), currency)} ${x.diff > 0 ? "above" : "below"} their ${OF_TEXT[x.of]}`)).join(", ");
}

// ---------------------------------------------------------------------------
// Worth raising

export interface Raise {
  term: TermKey | "offer";
  /** raise: worth asking about; know: worth knowing. */
  level: "raise" | "know";
  text: string;
  /** The rule behind it, with its source and date. */
  rule?: Pick<Rule, "id" | "source" | "asOf">;
}

const ruleRef = (r: Rule): Raise["rule"] => ({ id: r.id, source: r.source, asOf: r.asOf });

/**
 * Terms worth asking about, from the rules: only told, not written; pension
 * at the legal minimum or on the band; holiday at the minimum; a long
 * probation; a non-compete; a sponsored salary under the visa threshold;
 * a short deadline; equity with facts missing. UK rules apply to offers in GBP.
 */
export function worthRaising(t: OfferTerms, o: { at: string; deadline?: string; currency?: string } = { at: "" }): Raise[] {
  const v = offerValue(t, o);
  const out: Raise[] = [];
  const R = UK_RULES;
  const uk = UK(v.currency);
  const told = TERM_KEYS.filter((k) => t[k] !== undefined && howOf(t, k) === "told");
  if (told.length) out.push({ term: "offer", level: "raise", text: `only told so far, not written: ${told.map((k) => TERM_NAMES[k]).join(", ")}. Ask for the offer in writing before accepting`, ...(uk ? { rule: ruleRef(R.writtenStatement) } : {}) });
  if (t.pension && uk) {
    if (t.pension.on === "unknown") out.push({ term: "pension", level: "raise", text: `${t.pension.percent}%, but of what? On the auto-enrolment band (£${R.pensionBand.lower.toLocaleString("en-GB")}–£${R.pensionBand.upper.toLocaleString("en-GB")}) it's ${v.pension && "band" in v.pension ? money(v.pension.band) : "less"} a year; on the whole salary ${v.pension && "full" in v.pension ? money(v.pension.full) : "more"}. Ask which`, rule: ruleRef(R.pensionBand) });
    if (t.pension.percent <= R.pensionMinimum.percent) out.push({ term: "pension", level: "raise", text: `${t.pension.percent}% is the legal minimum for an employer`, rule: ruleRef(R.pensionMinimum) });
  }
  if (t.holiday) {
    if (t.holiday.bankHolidays === "unknown") out.push({ term: "holiday", level: "raise", text: `${t.holiday.days} days: ask whether bank holidays are on top or included${uk ? ` (${R.holiday.bankHolidays} days' difference)` : ""}`, ...(uk ? { rule: ruleRef(R.holiday) } : {}) });
    else if (uk && v.daysOff !== undefined && v.daysOff <= R.holiday.days) out.push({ term: "holiday", level: "raise", text: v.daysOff < R.holiday.days ? `${v.daysOff} days off in all is under the legal ${R.holiday.days} for a 5-day week: check (part-time is less)` : `${v.daysOff} days off in all, bank holidays included: the legal minimum`, rule: ruleRef(R.holiday) });
  }
  if (t.probation && uk && t.probation.months > R.unfairDismissal.months) out.push({ term: "probation", level: "raise", text: `${t.probation.months} months' probation: longer than the ${R.unfairDismissal.months} months after which unfair-dismissal protection starts from ${R.unfairDismissal.from}`, rule: ruleRef(R.unfairDismissal) });
  if (t.nonCompete && t.nonCompete.months > 0) out.push({ term: "nonCompete", level: "raise", text: `a ${t.nonCompete.months}-month non-compete: ask to shorten or remove it, and what it covers`, ...(uk ? { rule: ruleRef(R.nonCompete) } : {}) });
  if (t.visa?.sponsored && uk && v.period === "year" && v.base !== undefined && v.base < R.skilledWorker.salary) out.push({ term: "visa", level: "raise", text: `sponsored at ${money(v.base)}: under the Skilled Worker threshold of ${money(R.skilledWorker.salary)} (some jobs can be paid less): check with them`, rule: ruleRef(R.skilledWorker) });
  if (t.salarySacrifice?.offered && uk) out.push({ term: "salarySacrifice", level: "know", text: `salary sacrifice saves National Insurance; from April 2029 the saving is capped at ${money(R.salarySacrifice.cap)} a year`, rule: ruleRef(R.salarySacrifice) });
  if (t.signOn?.clawbackMonths) out.push({ term: "signOn", level: "know", text: `the sign-on bonus is paid back on leaving within ${t.signOn.clawbackMonths} months` });
  if (uk && !t.conditions) out.push({ term: "conditions", level: "raise", text: "ask whether the offer is conditional (on references or checks, say), and wait for it to be unconditional before handing in notice", rule: ruleRef(R.conditionalOffer) });
  else if (t.conditions?.conditional) out.push({ term: "conditions", level: "know", text: `the offer is conditional${t.conditions.on ? ` (${t.conditions.on})` : ""}: it could still fall through, so wait for it to be unconditional before handing in notice`, ...(uk ? { rule: ruleRef(R.conditionalOffer) } : {}) });
  if (v.equity?.missing.length) out.push({ term: "equity", level: "raise", text: `equity: still to find out ${v.equity.missing.join("; ")}` });
  if (t.bonus && !t.bonus.guaranteed) out.push({ term: "bonus", level: "know", text: "the bonus is a target, not guaranteed: it isn't counted. Ask how much was paid out last year" });
  if (o.deadline && o.at && days(o.at.slice(0, 10), o.deadline) <= 3) out.push({ term: "offer", level: "raise", text: `${days(o.at.slice(0, 10), o.deadline)} days to decide is short: asking for a few more days is normal (draft: extend)` });
  return out;
}

const days = (from: string, to: string) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);

/** The terms in plain lines. */
export function termsText(t: OfferTerms): string[] {
  const c = t.currency ?? "GBP";
  const per = t.period && t.period !== "year" ? ` a ${t.period}` : "";
  const w = (k: TermKey) => (howOf(t, k) === "written" ? " (written)" : " (told)");
  const lines: string[] = [];
  if (t.base) lines.push(`Base: ${money(t.base.amount, c)}${per}${w("base")}`);
  if (t.bonus) lines.push(`Bonus: ${t.bonus.amount !== undefined ? money(t.bonus.amount, c) : `${t.bonus.percent}%`}, ${t.bonus.guaranteed ? "guaranteed" : "a target"}${w("bonus")}`);
  if (t.pension) lines.push(`Pension: employer ${t.pension.percent}% ${t.pension.on === "band" ? "on the auto-enrolment band" : t.pension.on === "full" ? "on the whole salary" : "(of what: not known yet)"}${w("pension")}`);
  if (t.salarySacrifice) lines.push(`Salary sacrifice: ${t.salarySacrifice.offered ? "offered" : "not offered"}${w("salarySacrifice")}`);
  if (t.holiday) lines.push(`Holiday: ${t.holiday.days} days${t.holiday.bankHolidays === "plus" ? " plus bank holidays" : t.holiday.bankHolidays === "including" ? " including bank holidays" : " (bank holidays: not known)"}${w("holiday")}`);
  if (t.officeDays) lines.push(`Office: ${t.officeDays.days} day${t.officeDays.days === 1 ? "" : "s"} a week${w("officeDays")}`);
  if (t.probation) lines.push(`Probation: ${t.probation.months} months${w("probation")}`);
  if (t.notice) lines.push(`Notice: ${t.notice.months !== undefined ? `${t.notice.months} month${t.notice.months === 1 ? "" : "s"}` : `${t.notice.weeks} weeks`}${w("notice")}`);
  if (t.start) lines.push(`Start: ${t.start.on}${w("start")}`);
  if (t.signOn) lines.push(`Sign-on: ${money(t.signOn.amount, c)}${t.signOn.clawbackMonths ? `, paid back on leaving within ${t.signOn.clawbackMonths} months` : ""}${w("signOn")}`);
  if (t.relocation) lines.push(`Relocation: ${t.relocation.amount !== undefined ? money(t.relocation.amount, c) : ""}${t.relocation.note ? ` ${t.relocation.note}` : ""}${w("relocation")}`.replace(": ", ": ").trim());
  if (t.equity) lines.push(`Equity: ${t.equity.units !== undefined ? `${t.equity.units.toLocaleString("en-GB")} ` : ""}${t.equity.type}${t.equity.vestingYears ? `, vesting over ${t.equity.vestingYears} years` : ""}${t.equity.cliffMonths ? `, ${t.equity.cliffMonths}-month cliff` : ""}${t.equity.companyValue !== undefined ? `; the company says ${money(t.equity.companyValue, c)}` : ""}${w("equity")}`);
  if (t.nonCompete) lines.push(`Non-compete: ${t.nonCompete.months} months${w("nonCompete")}`);
  if (t.visa) lines.push(`Visa: ${t.visa.sponsored ? "sponsored" : "not sponsored"}${w("visa")}`);
  if (t.conditions) lines.push(`Conditional: ${t.conditions.conditional ? `yes${t.conditions.on ? `, on ${t.conditions.on}` : ""}` : "no"}${w("conditions")}`);
  for (const o of t.other) lines.push(`Also: ${o}`);
  return lines;
}

/** Numbers in the terms, for checking a note's numbers against. */
export function termNumbers(t: OfferTerms): number[] {
  const out: number[] = [];
  const walk = (x: unknown) => {
    if (typeof x === "number") out.push(x);
    else if (x && typeof x === "object") for (const v of Object.values(x)) walk(v);
  };
  walk({ ...t, other: undefined });
  const v = offerValue(t);
  for (const n of [v.guaranteed, v.total, v.bonusTarget, v.daysOff]) if (n !== undefined) out.push(n);
  return [...new Set(out)];
}
