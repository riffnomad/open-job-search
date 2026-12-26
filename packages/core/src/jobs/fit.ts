/**
 * What a role means for one search: does it break a hard rule, can they
 * apply at all, which of their priorities it meets, how their experience
 * covers its requirements, and its level against theirs. The AI judges it
 * from the role's facts (facts.ts), the ad, and a brief of their profile
 * without name, photo, age, graduation years or pronouns, so it judges
 * experience, not the person.
 *
 * Every claim carries a quote, checked by code: from the ad for what the job
 * offers, from the brief for what they've done. A claim whose quote isn't
 * there counts as unknown. Code, not the AI, decides the pay minimum when the
 * ad states pay in the same currency and period.
 *
 * Code only, no AI: this checks what the AI hands in (`jobs fit --yaml`);
 * combine.ts turns it into bands.
 */
import { z } from "zod";
import { exactPriorityWeights, type HardRule, hardRules, type Preferences, priorityKey } from "../preferences.ts";
import { type BoardSays, boardLines } from "./boardsays.ts";
import type { AdPay, RoleFacts } from "./facts.ts";
import { findQuote } from "./quotes.ts";

/** Bump when the question asked of the AI changes what it decides, so old fits are judged again. How it words its reasons doesn't count. */
export const FIT_VERSION = 4;

/** doubt: the ad's own words suggest it may break the rule, without settling it. unknown: the ad is silent. */
export const RULE_VERDICTS = ["breaks", "doubt", "ok", "unknown"] as const;
/** Preferences that aren't rules but still count: a job clearly against one is a band lower on Want. */
export const WANTS = ["jobTypes", "companies", "industries"] as const;
export type WantName = (typeof WANTS)[number];
export const WANT_VERDICTS = ["suits", "against", "unknown"] as const;
export const GATE_VERDICTS = ["met", "unmet", "unknown"] as const;
export const PRIORITY_VERDICTS = ["meets", "partly", "no", "unknown"] as const;
export const SKILL_VERDICTS = ["strong", "partial", "missing"] as const;
export const LEVEL_VERDICTS = ["same", "below", "above", "unclear"] as const;
export const REACH_VERDICTS = ["yes", "no", "unclear"] as const;
export type ReachVerdict = (typeof REACH_VERDICTS)[number];
export type RuleVerdict = (typeof RULE_VERDICTS)[number];
export type GateVerdict = (typeof GATE_VERDICTS)[number];
export type PriorityVerdict = (typeof PRIORITY_VERDICTS)[number];
/**
 * "unknown" when code couldn't check the profile line behind it; "unsure"
 * when repeated runs judged it differently. Both count like partial.
 */
export type SkillVerdict = (typeof SKILL_VERDICTS)[number] | "unknown" | "unsure";
export type LevelVerdict = (typeof LEVEL_VERDICTS)[number];

const text = z.string().min(1);

/** What the AI hands in. */
export const RoleFitInput = z.object({
  /** Each deal-breaker, by its words. The pay minimum is code's to decide when the ad states pay. */
  hardRules: z.array(z.object({ rule: text, verdict: z.enum(RULE_VERDICTS), quote: text.optional(), why: text.optional() })).default([]),
  /**
   * Each `gate` requirement, by id. met needs the profile line that shows it;
   * unmet needs that line, or a why when a profile would list it and the
   * brief doesn't (a registration, licence or clearance).
   */
  gates: z.array(z.object({ id: text, verdict: z.enum(GATE_VERDICTS), profile: text.optional(), why: text.optional() })).default([]),
  /** Each priority: the ad's quote first, then the verdict, then why. */
  priorities: z.array(z.object({ quote: text.optional(), priority: text, verdict: z.enum(PRIORITY_VERDICTS), why: text.optional() })).default([]),
  /**
   * Each `skill` requirement, by id, with the profile line behind it. Strong
   * needs a why saying how that line shows it. Earlier careers, past lives and
   * fewer years than asked count as partial, never missing.
   */
  requirements: z.array(z.object({ id: text, verdict: z.enum(SKILL_VERDICTS), profile: text.optional(), why: text.optional() })).default([]),
  /** The kinds of contract, company and industry they prefer or avoid, when the search has them. against needs the ad's words, its title or the company's name. */
  wants: z.array(z.object({ quote: text.optional(), want: z.enum(WANTS), verdict: z.enum(WANT_VERDICTS), why: text.optional() })).default([]),
  level: z.object({ verdict: z.enum(LEVEL_VERDICTS), why: text.optional() }).default({ verdict: "unclear" }),
  /** Whether they can get to it from where they'd work. no only when it's clearly out of reach, with a why. */
  reach: z.object({ verdict: z.enum(REACH_VERDICTS), why: text.optional() }).optional(),
  /** Why it fits: 1 to 3 lines, plain words, with the quotes. */
  fits: z.array(text).max(3).default([]),
  /** What's missing: up to 3 lines. */
  missing: z.array(text).max(3).default([]),
});
export type RoleFitInput = z.infer<typeof RoleFitInput>;

export interface RuleCheck {
  rule: string;
  verdict: RuleVerdict;
  quote?: string;
  why?: string;
  /** code: decided from the numbers (the pay minimum). ai: the AI's call, quote checked. */
  by: "code" | "ai";
}

export interface SearchFit {
  hardRules: RuleCheck[];
  gates: { id: string; text: string; verdict: GateVerdict; quote?: string; profile?: string; why?: string }[];
  priorities: { priority: string; verdict: PriorityVerdict; quote?: string; why?: string }[];
  requirements: { id: string; text: string; importance: "must" | "should" | "nice"; verdict: SkillVerdict; profile?: string; why?: string }[];
  /** Missing when the search has none of these preferences. */
  wants?: { want: WantName; verdict: (typeof WANT_VERDICTS)[number]; quote?: string; why?: string }[];
  level: { verdict: LevelVerdict; why?: string };
  /** Whether it's within reach, and the board's places it was judged on. Missing when nothing was asked or there was nothing to go on. */
  reach?: { verdict: ReachVerdict; why?: string; places: string[] };
  fits: string[];
  missing: string[];
}

export interface RoleFitCheck {
  fit: SearchFit;
  /** Claims turned to unknown because their quote isn't where it says. */
  dropped: { what: string; quote: string; why: string }[];
  /** Strong verdicts lowered to partial because they didn't say how the profile shows it. */
  lowered: { id: string; text: string; why: string }[];
  /** Names the AI used that aren't this search's (a priority or rule it doesn't have, a requirement id the facts don't). */
  unmatched: string[];
  quotes: { checked: number; failed: number };
}

/** The preferences of this kind the search has. */
export const wantsOf = (p: Preferences): WantName[] => WANTS.filter((w) => (w === "jobTypes" ? p.jobTypes.length > 0 : p[w].prefer.length + p[w].avoid.length > 0));

const ruleKey = (s: string) => priorityKey(s).replace(/[.!]+$/, "");

/** The pay minimum from preferences, as hardRules words it. */
function isPayRule(r: HardRule, p: Preferences): boolean {
  return !!p.salary?.min && r.rule === hardRules({ ...p, dealBreakers: [] })[0]?.rule;
}

/**
 * Whether stated pay breaks the minimum: only when its top is below the
 * minimum in the same currency and period. Anything else isn't known.
 */
export function payBreaksMinimum(pay: AdPay | undefined, salary: Preferences["salary"]): RuleVerdict {
  if (!pay || !salary?.min) return "unknown";
  if (pay.currency !== salary.currency.toUpperCase() || pay.period !== salary.period) return "unknown";
  const top = pay.max ?? pay.min!;
  return top < salary.min ? "breaks" : "ok";
}

/**
 * Checks what the AI judged against the ad, the brief and the search: every
 * quote, every name. What the search has but the AI left out is unknown.
 */
export function checkFit(input: RoleFitInput, ctx: { facts: RoleFacts; adText: string; brief: string; preferences: Preferences; board?: BoardSays; title?: string; company?: string }): RoleFitCheck {
  const dropped: RoleFitCheck["dropped"] = [];
  const unmatched: string[] = [];
  const lowered: RoleFitCheck["lowered"] = [];
  const quotes = { checked: 0, failed: 0 };
  const found = (what: string, where: string, quote: string | undefined): boolean => {
    if (!quote) return false;
    quotes.checked++;
    const m = findQuote(where, quote);
    if (!m.ok) {
      quotes.failed++;
      dropped.push({ what, quote, why: m.why ?? "not in the text" });
    }
    return m.ok;
  };
  const p = ctx.preferences;
  // What the job offers: the ad's words, and the place and pay its board gives beside them.
  const offer = [ctx.adText, ...boardLines(ctx.board)].join("\n");

  // Hard rules: every one the search has, in its order.
  const rulesIn = new Map(input.hardRules.map((r) => [ruleKey(r.rule), r]));
  const rules: RuleCheck[] = hardRules(p).map((rule) => {
    if (isPayRule(rule, p)) {
      rulesIn.delete(ruleKey(rule.rule));
      const verdict = payBreaksMinimum(ctx.facts.pay?.value, p.salary);
      return { rule: rule.rule, verdict, ...(ctx.facts.pay && verdict !== "unknown" ? { quote: ctx.facts.pay.quote } : {}), by: "code" as const };
    }
    const r = rulesIn.get(ruleKey(rule.rule));
    rulesIn.delete(ruleKey(rule.rule));
    if (!r) return { rule: rule.rule, verdict: "unknown" as const, by: "ai" as const };
    // Breaking a rule, or a doubt about it, needs the ad's words for it; "ok" can rest on what the job plainly is.
    const quoteOk = r.quote ? found(`hard rule "${rule.rule}"`, offer, r.quote) : false;
    const verdict: RuleVerdict = (r.verdict === "breaks" || r.verdict === "doubt") && !quoteOk ? "unknown" : r.verdict;
    return { rule: rule.rule, verdict, ...(quoteOk ? { quote: r.quote } : {}), ...(r.why ? { why: r.why } : {}), by: "ai" as const };
  });
  unmatched.push(...[...rulesIn.values()].map((r) => `hard rule "${r.rule}"`));

  // Gates and skills, by the facts' requirement ids.
  const gatesIn = new Map(input.gates.map((g) => [g.id.trim().toLowerCase(), g]));
  const skillsIn = new Map(input.requirements.map((r) => [r.id.trim().toLowerCase(), r]));
  const gates: SearchFit["gates"] = [];
  const requirements: SearchFit["requirements"] = [];
  for (const req of ctx.facts.requirements) {
    if (req.kind === "gate") {
      const g = gatesIn.get(req.id);
      gatesIn.delete(req.id);
      // Met needs the profile line that shows it. Unmet needs that line, or a
      // why: a brief can't quote what someone doesn't hold, but a profile
      // lists the registrations, licences and clearances they do.
      const absent = g?.verdict === "unmet" && !g.profile && !!g.why?.trim();
      const shown = g && g.verdict !== "unknown" && !absent ? found(`gate ${req.id} (${req.text})`, ctx.brief, g.profile) : false;
      const ok = shown || absent;
      gates.push({ id: req.id, text: req.text, verdict: ok ? g!.verdict : "unknown", ...(req.quote ? { quote: req.quote } : {}), ...(shown ? { profile: g!.profile } : {}), ...(g?.why ? { why: g.why } : {}) });
    } else {
      const r = skillsIn.get(req.id);
      skillsIn.delete(req.id);
      let verdict: SkillVerdict = r?.verdict ?? "unknown";
      let profile: string | undefined;
      // Strong or partial needs the profile line behind it; missing needs none.
      if (r && r.verdict !== "missing") {
        if (found(`requirement ${req.id} (${req.text})`, ctx.brief, r.profile)) profile = r.profile;
        else verdict = "unknown";
      }
      // AI judges are generous: strong has to say how the line shows it, or it's partial.
      if (verdict === "strong" && !r?.why?.trim()) {
        verdict = "partial";
        lowered.push({ id: req.id, text: req.text, why: "strong needs a why saying how the profile line shows it" });
      }
      requirements.push({ id: req.id, text: req.text, importance: req.importance, verdict, ...(profile ? { profile } : {}), ...(r?.why ? { why: r.why } : {}) });
    }
  }
  unmatched.push(...[...gatesIn.keys()].map((id) => `gate ${id}`), ...[...skillsIn.keys()].map((id) => `requirement ${id}`));

  // Priorities: each the search has. Meets, partly and no need the ad's words.
  const priIn = new Map(input.priorities.map((x) => [priorityKey(x.priority), x]));
  const priorities: SearchFit["priorities"] = [...exactPriorityWeights(p.priorities).keys()].map((name) => {
    const x = priIn.get(name);
    priIn.delete(name);
    if (!x) return { priority: name, verdict: "unknown" as const };
    const ok = x.verdict !== "unknown" && found(`priority "${name}"`, offer, x.quote);
    return { priority: name, verdict: ok ? x.verdict : ("unknown" as const), ...(ok ? { quote: x.quote } : {}), ...(x.why ? { why: x.why } : {}) };
  });
  unmatched.push(...[...priIn.values()].map((x) => `priority "${x.priority}"`));

  // Contract, company and industry: against needs the ad's words, its title or the company's name.
  const names = [ctx.title, ctx.company, offer].filter(Boolean).join("\n");
  const wantsIn = new Map(input.wants.map((x) => [x.want, x]));
  const wants: NonNullable<SearchFit["wants"]> = wantsOf(p).map((want) => {
    const x = wantsIn.get(want);
    if (!x) return { want, verdict: "unknown" as const };
    const quoteOk = x.quote ? found(`preference "${want}"`, names, x.quote) : false;
    return { want, verdict: x.verdict === "against" && !quoteOk ? ("unknown" as const) : x.verdict, ...(quoteOk ? { quote: x.quote } : {}), ...(x.why ? { why: x.why } : {}) };
  });

  // Too far needs a place, somewhere to measure from, and a reason to show: anything less isn't clear.
  let reach: SearchFit["reach"];
  if (input.reach) {
    const places = ctx.board?.places ?? [];
    const known = (places.length > 0 || !!ctx.facts.places || !!ctx.board?.told) && (p.locations.length > 0 || !!p.commute);
    const verdict: ReachVerdict = input.reach.verdict === "no" && (!known || !input.reach.why?.trim()) ? "unclear" : input.reach.verdict;
    reach = { verdict, ...(input.reach.why ? { why: input.reach.why } : {}), places };
  }

  return { fit: { hardRules: rules, gates, priorities, requirements, ...(wants.length ? { wants } : {}), level: input.level, ...(reach ? { reach } : {}), fits: input.fits, missing: input.missing }, dropped, lowered, unmatched, quotes };
}
