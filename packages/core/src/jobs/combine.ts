/**
 * Turning a role's facts and a search's fit into a band: strong, good, maybe
 * or weak. No AI: the AI judges each part with quotes (facts.ts, fit.ts),
 * code adds them up, so the same parts always give the same band.
 *
 * Two questions, kept apart because they predict different things:
 * - **Want**: is it the job they want? Their priorities, weighted by their
 *   order. What a job offers against what someone wants predicts how happy
 *   they'll be and whether they stay better than anything else
 *   (Kristof-Brown et al. 2005: .61 against .41).
 * - **Fit**: could they get it? How their experience covers its
 *   requirements. Counted, not a percentage, and it never hides a job:
 *   people who apply with 60% of the list get hired, and the ones who screen
 *   themselves out are disproportionately women.
 *
 * The band is Want's, lowered only when Fit is more than one band below it.
 * People see bands and the parts behind them, never a percentage: a number
 * like 73% promises a precision nobody has.
 *
 * The starting numbers (band edges, coverage caps, the pay curve, the step
 * sizes) are marked; a made-up test set tunes them later.
 */
import { exactPriorityWeights, priorityKey, type Preferences } from "../preferences.ts";
import type { AdPay, Importance, RoleFacts } from "./facts.ts";
import type { PriorityVerdict, SearchFit, SkillVerdict } from "./fit.ts";

export const BANDS = ["weak", "maybe", "good", "strong"] as const;
export type Band = (typeof BANDS)[number];
const bandIndex = (b: Band) => BANDS.indexOf(b);

/** Starting number: where each band starts, for a value from 0 to 1. */
const BAND_FROM: Record<Band, number> = { strong: 0.75, good: 0.5, maybe: 0.25, weak: 0 };
export function bandOf(value: number): Band {
  return value >= BAND_FROM.strong ? "strong" : value >= BAND_FROM.good ? "good" : value >= BAND_FROM.maybe ? "maybe" : "weak";
}

/** Starting numbers: with less than this share of the weight known, Want is at most this band. */
const COVERAGE_CAPS: { below: number; atMost: Band }[] = [
  { below: 0.3, atMost: "maybe" },
  { below: 0.6, atMost: "good" },
];

const VERDICT_VALUE: Record<Exclude<PriorityVerdict, "unknown">, number> = { meets: 1, partly: 0.5, no: 0 };

/** Priorities that mean pay, valued from the ad's numbers when it states them. */
const PAY_NAMES = new Set(["pay", "salary", "money", "compensation", "income"]);
export const isPayPriority = (name: string) => PAY_NAMES.has(priorityKey(name));

/** Starting numbers for the pay curve. */
const PAY = {
  /** What the target is worth on the person's scale: the minimum is 0, the target this. */
  atTarget: 0.8,
  /** Above the target, value rises with the log of pay and reaches 1 at this many times the target. */
  fullAt: 1.5,
  /** With only a target, the minimum is taken as this share of it; with only a minimum, the target this many times it. */
  minShare: 0.75,
  /** A range whose top is more than this many times its bottom is flagged: it says little. */
  wide: 1.5,
};

export interface PayValue {
  /** On the person's own scale: 0 at their minimum, 0.8 at their target. Undefined when it can't be compared. */
  value?: number;
  /** The pay compared: the middle of the stated range. */
  middle?: number;
  flags: string[];
}

/**
 * Stated pay on the person's own scale, from the middle of the range: their
 * minimum is 0, their target 0.8, and above it value rises ever more slowly,
 * because each extra pound matters less than the last. Only in the same
 * currency and period: converting would guess.
 */
export function payValue(pay: AdPay | undefined, salary: Preferences["salary"]): PayValue {
  if (!pay) return { flags: [] };
  const flags: string[] = [];
  if (pay.min && pay.max && pay.max > pay.min * PAY.wide) flags.push("a very wide pay range");
  const middle = pay.min && pay.max ? (pay.min + pay.max) / 2 : (pay.max ?? pay.min)!;
  if (!salary || (!salary.min && !salary.target)) return { middle, flags };
  if (pay.currency !== salary.currency.toUpperCase() || pay.period !== salary.period) {
    flags.push(`pay is in ${pay.currency} a ${pay.period}, theirs in ${salary.currency.toUpperCase()} a ${salary.period}`);
    return { middle, flags };
  }
  const target = salary.target ?? salary.min! / PAY.minShare;
  const min = Math.min(salary.min ?? target * PAY.minShare, target);
  let value: number;
  if (middle <= min) value = 0;
  else if (middle <= target) value = target === min ? PAY.atTarget : (PAY.atTarget * (middle - min)) / (target - min);
  else value = Math.min(1, PAY.atTarget + (1 - PAY.atTarget) * (Math.log(middle / target) / Math.log(PAY.fullAt)));
  return { value, middle, flags };
}

/** Starting numbers: how far a requirement lowers Fit, in bands. */
const STEP: Record<Importance, Record<"missing" | "partial", number>> = {
  must: { missing: 1, partial: 0.5 },
  should: { missing: 0.5, partial: 0.25 },
  nice: { missing: 0.1, partial: 0.05 },
};

export interface WantPart {
  priority: string;
  weight: number;
  /** 0 to 1; undefined when unknown. */
  value?: number;
  /** pay: from the ad's numbers. verdict: the AI's checked call. */
  from: "pay" | "verdict" | "unknown";
  verdict: PriorityVerdict;
}

export interface Evaluation {
  /** ruled-out: breaks a hard rule. cant-apply: an unmet gate. Both shown apart, never deleted. */
  status: "listed" | "ruled-out" | "cant-apply";
  band: Band;
  want?: {
    band: Band;
    /** The range the unknowns leave: counted as 0, and as 1. */
    low: number;
    high: number;
    /** The share of the weight that's known. */
    coverage: number;
    /** Set when coverage held the band down. */
    cappedAt?: Band;
    /** The priorities the ad doesn't say enough about. */
    unknown: string[];
    parts: WantPart[];
  };
  fit?: {
    band: Band;
    /** How many bands the requirements took off. */
    steps: number;
    missing: { id: string; text: string; importance: Importance }[];
    partial: { id: string; text: string; importance: Importance }[];
    /** Counts, as people read them: meets 4 of 6, 1 partly, 1 missing. */
    counts: FitCounts;
  };
  pay: PayValue;
  level: SearchFit["level"];
  ruledOutBy: { rule: string; quote?: string; why?: string }[];
  cantApplyBy: { id: string; text: string; quote?: string; profile?: string; why?: string }[];
  confidence: { level: "low" | "medium" | "high"; why: string[] };
}

export interface FitCounts {
  of: number;
  meets: number;
  partly: number;
  missing: number;
  /** Not settled: no checkable profile line, or runs that disagreed. */
  unsettled: number;
}

/** How many of a fit's requirements are met, partly met, missing, and not settled. */
export function fitCounts(fit: Pick<SearchFit, "requirements">): FitCounts {
  const c: FitCounts = { of: fit.requirements.length, meets: 0, partly: 0, missing: 0, unsettled: 0 };
  for (const r of fit.requirements) {
    if (r.verdict === "strong") c.meets++;
    else if (r.verdict === "partial") c.partly++;
    else if (r.verdict === "missing") c.missing++;
    else c.unsettled++;
  }
  return c;
}

/** "Meets 4 of 6 requirements, 1 partly, 1 missing (Kubernetes, nice to have)". */
export function sayFitCounts(e: NonNullable<Evaluation["fit"]>, fit: Pick<SearchFit, "requirements">): string {
  const c = e.counts;
  const missing = fit.requirements.filter((r) => r.verdict === "missing").map((r) => `${r.text}, ${r.importance === "nice" ? "nice to have" : r.importance}`);
  return [
    `Meets ${c.meets} of ${c.of} requirement${c.of === 1 ? "" : "s"}`,
    c.partly && `${c.partly} partly`,
    c.missing && `${c.missing} missing${missing.length ? ` (${missing.join("; ")})` : ""}`,
    c.unsettled && `${c.unsettled} not settled`,
  ]
    .filter(Boolean)
    .join(", ");
}

export interface CombineInput {
  facts: RoleFacts;
  fit: SearchFit;
  preferences: Preferences;
  /** Whether the AI read the whole ad, not a snippet or only the title. */
  fullText: boolean;
}

/** Adds up a role's facts and a search's fit into a band. */
export function combine({ facts, fit, preferences, fullText }: CombineInput): Evaluation {
  const pay = payValue(facts.pay?.value, preferences.salary);

  // Want: their priorities, weighted by order, unknowns as a range.
  const weights = exactPriorityWeights(preferences.priorities);
  const verdicts = new Map(fit.priorities.map((p) => [priorityKey(p.priority), p.verdict]));
  const parts: WantPart[] = [...weights].map(([priority, weight]) => {
    const verdict = verdicts.get(priority) ?? "unknown";
    if (isPayPriority(priority) && pay.value !== undefined) return { priority, weight, value: pay.value, from: "pay", verdict };
    if (verdict !== "unknown") return { priority, weight, value: VERDICT_VALUE[verdict], from: "verdict", verdict };
    return { priority, weight, from: "unknown", verdict };
  });
  let want: Evaluation["want"];
  if (parts.length) {
    const known = parts.filter((p) => p.value !== undefined);
    // Rounded so that adding the weights back up gives 1, not 0.9999999.
    const round = (x: number) => Math.round(x * 1e6) / 1e6;
    const low = round(known.reduce((s, p) => s + p.weight * p.value!, 0));
    const coverage = round(known.reduce((s, p) => s + p.weight, 0));
    const high = round(low + (1 - coverage));
    let band = bandOf((low + high) / 2);
    let cappedAt: Band | undefined;
    for (const cap of COVERAGE_CAPS) {
      if (coverage < cap.below - 1e-9 && bandIndex(band) > bandIndex(cap.atMost)) {
        band = cap.atMost;
        cappedAt = cap.atMost;
        break;
      }
    }
    want = { band, low, high, coverage, ...(cappedAt ? { cappedAt } : {}), unknown: parts.filter((p) => p.value === undefined).map((p) => p.priority), parts };
  }

  // Fit: counted steps down from the top, by how much each requirement matters.
  let fitOut: Evaluation["fit"];
  if (fit.requirements.length) {
    const missing: NonNullable<Evaluation["fit"]>["missing"] = [];
    const partial: NonNullable<Evaluation["fit"]>["partial"] = [];
    let steps = 0;
    const counted = (v: SkillVerdict) => (v === "missing" ? "missing" : v === "partial" || v === "unknown" || v === "unsure" ? "partial" : undefined);
    for (const r of fit.requirements) {
      const c = counted(r.verdict);
      if (!c) continue;
      steps += STEP[r.importance][c];
      (c === "missing" ? missing : partial).push({ id: r.id, text: r.text, importance: r.importance });
    }
    const band = BANDS[Math.max(0, bandIndex("strong") - Math.floor(steps + 1e-9))]!;
    fitOut = { band, steps, missing, partial, counts: fitCounts(fit) };
  }

  // The band: Want leads; Fit lowers it only when more than one band below.
  let band: Band;
  if (want && fitOut) band = BANDS[Math.min(bandIndex(want.band), bandIndex(fitOut.band) + 1)]!;
  else band = want?.band ?? fitOut?.band ?? "maybe";

  const ruledOutBy = fit.hardRules.filter((r) => r.verdict === "breaks").map((r) => ({ rule: r.rule, ...(r.quote ? { quote: r.quote } : {}), ...(r.why ? { why: r.why } : {}) }));
  const cantApplyBy = fit.gates
    .filter((g) => g.verdict === "unmet")
    .map((g) => ({ id: g.id, text: g.text, ...(g.quote ? { quote: g.quote } : {}), ...(g.profile ? { profile: g.profile } : {}), ...(g.why ? { why: g.why } : {}) }));
  const status: Evaluation["status"] = ruledOutBy.length ? "ruled-out" : cantApplyBy.length ? "cant-apply" : "listed";

  // How sure: what the band rests on.
  const why: string[] = [];
  let level: Evaluation["confidence"]["level"] = "high";
  if (!fullText) why.push("only part of the ad was read");
  if (want && want.coverage < 0.3 - 1e-9) why.push("the ad says little about what matters to them");
  if (!parts.length) why.push("no priorities set for this search");
  if (why.length) level = "low";
  const unknownMust = fit.requirements.filter((r) => r.importance === "must" && r.verdict === "unknown").length + fit.gates.filter((g) => g.verdict === "unknown").length;
  const unknownRules = fit.hardRules.filter((r) => r.verdict === "unknown").length;
  if (unknownMust) why.push(`${unknownMust} must-have${unknownMust === 1 ? "" : "s"} not settled`);
  if (unknownRules) why.push(`${unknownRules} hard rule${unknownRules === 1 ? "" : "s"} not settled`);
  const unsure = fit.requirements.filter((r) => r.verdict === "unsure").length;
  if (unsure) why.push(`${unsure} requirement${unsure === 1 ? "" : "s"} judged differently on repeated runs`);
  if (level === "high" && (unknownMust || unknownRules || unsure)) level = "medium";

  return { status, band, ...(want ? { want } : {}), ...(fitOut ? { fit: fitOut } : {}), pay, level: fit.level, ruledOutBy, cantApplyBy, confidence: { level, why } };
}

/** Starting number: an ad first seen longer ago than this is likely filled or stale. */
export const STALE_DAYS = 30;

/** How long ago a role was first seen: shown, never scored. */
export function adAge(firstSeen: string, now: Date = new Date()): { days: number; stale: boolean } {
  const days = Math.max(0, Math.floor((now.getTime() - new Date(firstSeen).getTime()) / 86_400_000));
  return { days, stale: days > STALE_DAYS };
}

/**
 * For sorting: listed before ruled out, then band, then the freshest (by the
 * day first seen: about half of applications go to ads under two days old),
 * then Want.
 */
export function compareEvaluations(a: { evaluation: Evaluation; firstSeen: string }, b: { evaluation: Evaluation; firstSeen: string }): number {
  const status = (e: Evaluation) => (e.status === "listed" ? 0 : 1);
  const mid = (e: Evaluation) => (e.want ? (e.want.low + e.want.high) / 2 : 0);
  return (
    status(a.evaluation) - status(b.evaluation) ||
    bandIndex(b.evaluation.band) - bandIndex(a.evaluation.band) ||
    b.firstSeen.slice(0, 10).localeCompare(a.firstSeen.slice(0, 10)) ||
    mid(b.evaluation) - mid(a.evaluation)
  );
}
