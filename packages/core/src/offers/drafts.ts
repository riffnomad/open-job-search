/**
 * Notes about an offer, checked before the person sends them. On top of a
 * note's usual checks:
 *
 * - Another offer is mentioned only when one is recorded in the tracker:
 *   inventing one is lying, and it can cost the offer.
 * - Current pay is never mentioned unless the person chooses to.
 * - A counter names one number (not a range: the bottom of a range is what
 *   they'd get) and rests on a reason taken from what's recorded.
 *
 * Code only, no AI.
 */
import { checkDraft, type CheckContext, type CheckResult, type Finding, numbersIn } from "../apply/checks.ts";
import { spoken } from "../apply/note.ts";
import { type Draft, isOfferNoteKind, type OfferNoteKind } from "../apply/draft.ts";
import type { Salary } from "../preferences.ts";
import { howOf, money, type OfferTerms, TERM_KEYS, termNumbers } from "./terms.ts";

export interface OfferDraftContext {
  /** Offers recorded at other companies, still open: the only ones a note may mention. */
  competing: { company: string; title: string }[];
  /** This offer's terms, when recorded. */
  terms?: OfferTerms;
  /** Their numbers and current package, from preferences. */
  salary?: Salary;
}

const OTHER_OFFER = /\b(another|other|competing|second|separate|alternative|different|rival)\s+(job\s+|role\s+)?offers?\b|\boffers?\s+(from|at|elsewhere)\b|\b(an?|one)\s+offer\s+(on the table|elsewhere)\b|\bother\s+(companies|opportunities|options)\b.*\boffer/i;
const CURRENT_PAY = /\b(current(ly)?|present|existing|my last)\s+(salary|pay|package|compensation|base|earnings)\b|\bI\s+(currently\s+)?(earn|make|am paid|get paid)\b|\bmy\s+(salary|pay)\s+(is|was)\b/i;
const ULTIMATUM = /\b(final offer|non-negotiable|take it or leave it|or I('ll| will) (walk|decline|go elsewhere)|I need you to|I must have|bottom line)\b/i;

/** Money amounts in a text: a currency sign, or 1,000 and over. Percentages aren't money. */
export function amountsIn(text: string): number[] {
  return numbersIn(text, { words: false })
    .filter((n) => !n.percent && (n.currency || n.value >= 1000) && !(n.value >= 1900 && n.value <= 2100 && !n.currency && !/[,k]/i.test(n.raw)))
    .map((n) => n.value);
}

/** The offer checks for one draft. Nothing for notes that aren't about an offer, except the current-pay check. */
export function offerFindings(draft: Draft, ctx: OfferDraftContext): Finding[] {
  const out: Finding[] = [];
  const at = (check: Finding["check"], level: Finding["level"], message: string, line?: number) => out.push({ ...(line !== undefined ? { line } : {}), check, level, message });
  const own = (i: number) => draft.lines[i]!.own;

  draft.lines.forEach((l, i) => {
    if (OTHER_OFFER.test(l.text) && !ctx.competing.length) at("other-offer", "block", "mentions another offer, and none is recorded. Only mention one they really have (record it in the tracker first: ojs track add, then track <id> offer)", i);
    if (draft.currentPay !== "shared") {
      if (CURRENT_PAY.test(l.text)) at("current-pay", "block", "mentions their current pay: leave it out unless they choose to share it (currentPay: shared)", i);
      const cur = ctx.salary?.current;
      const known = [cur?.base, cur?.total].filter((n): n is number => !!n);
      // The figure they chose to ask for says nothing about what they earn, even when it's the same.
      const hit = amountsIn(l.text).filter((n) => known.includes(n) && n !== draft.given?.number);
      if (hit.length && !CURRENT_PAY.test(l.text)) at("current-pay", "block", `${hit.map((n) => money(n, ctx.salary?.currency)).join(", ")} is their current pay: leave it out unless they choose to share it (currentPay: shared)`, i);
    }
    if (isOfferNoteKind(draft.kind) && ULTIMATUM.test(l.text) && !own(i)) at("counter", "warn", "reads as an ultimatum: a warm, plain ask keeps the offer safe", i);
  });

  if (draft.kind === "counter") {
    // Numbers already in the offer, and their current pay (blocked above), aren't what they're asking for.
    const cur = ctx.salary?.current;
    const offered = new Set([...(ctx.terms ? termNumbers(ctx.terms) : []), ...[cur?.base, cur?.total].filter((n): n is number => !!n)]);
    const chosen = draft.given?.number;
    const amounts = [...new Set(draft.lines.flatMap((l) => amountsIn(l.text)))];
    // With the figure they chose to hand, amounts in their own reason ("similar jobs pay £50,000") aren't a second ask.
    const theirs = chosen === undefined ? [] : amountsIn(draft.given?.told ?? "");
    const asked = chosen !== undefined && amounts.includes(chosen) ? [chosen, ...amounts.filter((n) => n !== chosen && !offered.has(n) && !theirs.includes(n))] : amounts.filter((n) => !offered.has(n));
    if (chosen !== undefined && !amounts.includes(chosen)) at("counter", "block", `it doesn't ask for the ${money(chosen, ctx.terms?.currency ?? ctx.salary?.currency)} they chose`);
    else if (!asked.length) at("counter", "block", "a counter names the number they're asking for: one number");
    else if (asked.length > 1) at("counter", "block", `${asked.map((n) => money(n, ctx.salary?.currency)).join(", ")}: one number, not a range or several (the bottom of a range is what they'd be offered)`);
    else {
      const s = ctx.salary;
      if (s?.min && asked[0]! < s.min) at("counter", "warn", `${money(asked[0]!, s.currency)} is below their own minimum (${money(s.min, s.currency)}): check with them`);
      if (ctx.terms?.base && asked[0]! <= ctx.terms.base.amount) at("counter", "warn", `${money(asked[0]!, s?.currency)} isn't above the base offered (${money(ctx.terms.base.amount, s?.currency)})`);
    }
    if (!draft.reason) at("counter", "block", "a counter rests on a reason: reason: market (pay data or the ad's range), scope (the role's size), competing (an offer recorded), or relational (why it matters to them and the team)");
    if (draft.reason === "competing" && !ctx.competing.length) at("other-offer", "block", "reason: competing, and no other offer is recorded");
  }
  const day = draft.given?.on;
  if ((draft.kind === "time" || draft.kind === "extend") && day && !draft.lines.some((l) => numbersIn(l.text).some((n) => n.value === Number(day.slice(8)))))
    at("known", "warn", `it doesn't give the day they'll answer by (${spoken(day)})`);
  const terms = ctx.terms;
  if (draft.kind === "accept" && terms && TERM_KEYS.some((k) => terms[k] !== undefined && howOf(terms, k) === "told"))
    at("counter", "warn", "some terms are only told so far: ask for the offer in writing before accepting (draft: written)");
  return out;
}

/** A note's code checks, with the offer checks when it's about an offer or could mention pay. */
export function checkNote(draft: Draft, ctx: CheckContext & { offer?: OfferDraftContext }): CheckResult {
  const base = checkDraft(draft, ctx);
  if (!ctx.offer) return base;
  const findings = [...base.findings, ...offerFindings(draft, ctx.offer)];
  return { findings, blocked: findings.some((f) => f.level === "block") };
}

/** Numbers an offer note may use without a warning: the terms, their ask and target, the ad's range. */
export function offerKnown(ctx: OfferDraftContext, adPay?: { min?: number; max?: number }): string[] {
  const s = ctx.salary;
  return [...(ctx.terms ? termNumbers(ctx.terms) : []), s?.ask, s?.target, adPay?.min, adPay?.max, ...ctx.competing.map((c) => c.company)].filter((x): x is number | string => x !== undefined).map(String);
}

/** How to write each offer note: the agent's rules, which the checks hold it to. */
export const OFFER_DRAFT_RULES: Record<OfferNoteKind, string> = {
  time: "Thank them warmly, say they're pleased, and ask for a set number of days to decide (a few days to a week is normal), giving a day they'll answer by.",
  written: "Thank them and ask for the offer in writing (the full terms: pay, pension, holiday, notice, probation, start date, anything said on the call) before they decide.",
  counter:
    "One number, not a range. One reason from what's recorded: market (their pay data or the ad's range), scope (what the role covers), competing (only an offer recorded in the tracker), or relational (why it matters, and that they want this to work for both sides). Warm, short, no ultimatum, no apology. Never their current pay unless they choose. Say they're keen on the role.",
  terms: "Ask about one to three terms other than pay (pension, holiday, office days, start date, probation, a non-compete, learning budget), each with a short reason. Keep it warm and short.",
  accept: "Thank them, accept clearly, confirm the terms they have in writing and the start date, and ask what comes next. Only once the terms are in writing.",
  decline: "Thank them for their time and the offer, decline clearly and kindly, give a short reason only if they want to, and leave the door open.",
  extend: "Thank them, say they're keen, and ask for a little more time with a day they'll answer by. A short reason if they have one (another process finishing, talking it over at home): never invented.",
  "counter-offer":
    "To their current employer, who has offered more to keep them. Thank them, say what they've decided (stay or go) and keep it warm. Many people who accept a counter-offer leave within a year: let them weigh why they started looking.",
};

/** How to ask for adjustments for an interview or assessment. */
export const ADJUSTMENTS_RULES = `A request for adjustments (UK employers must make reasonable adjustments for disabled candidates, and many help anyone who asks):
- Say what would help, plainly: extra time, questions in writing, a quiet room, breaks, a camera off, a different format, step-free access, a named contact.
- A diagnosis isn't needed and never has to be shared: say only what they choose.
- Ask early, and ask who to speak to if it's easier by phone.`;

export const OFFER_DRAFT_YAML_EXAMPLE = `kind: counter
reason: market
lines:
  - {text: "Thank you again for the offer: I'm excited about the role and the team."}
  - {text: "Based on what similar roles pay, I'd like to ask for a base of £68,000."}
  - {text: "If we can get there, I'm ready to accept."}`;
