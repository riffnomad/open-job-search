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
 * - **Fit**: could they get it? The share of its requirements their
 *   experience covers, musts counting most, partly met as half. It never
 *   hides a job, and 60% of the list is still good: people who apply with
 *   60% get hired, and the ones who screen themselves out are
 *   disproportionately women. A job above their level is one band lower,
 *   unless it's the step up the search asks for: the requirements already
 *   say how far off it is, and it's the job they came for.
 *
 * The band is the lower of the two: a job is worth an evening only if they
 * want it and could get it. A gate the brief doesn't settle (a registration,
 * a clearance) holds it at maybe until they check, and so does a job clearly
 * too far away: shown with the reason, never hidden, since only they know
 * how far is too far for the right job.
 * So does a deal-breaker the ad's own words put in doubt ("varied shifts" for
 * no nights), and an ad with no requirements to compare: nothing shows they
 * could get it. A deal-breaker the ad is silent on doesn't, since most ads are;
 * it's listed to ask about. A job against the kind of contract, company or
 * industry they prefer is a band lower on Want.
 * People see bands and the parts behind them, never a percentage: a number
 * like 73% promises a precision nobody has.
 *
 * The starting numbers (band edges, coverage caps, the pay curve, the
 * requirement weights) are marked; a made-up test set tunes them.
 */
import { exactPriorityWeights, priorityKey, type Preferences } from "../preferences.ts";
import type { AdPay, Importance, RoleFacts } from "./facts.ts";
import type { PriorityVerdict, SearchFit, SkillVerdict, WantName } from "./fit.ts";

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

/** Starting numbers: how much each requirement counts towards Fit. */
const WEIGHT: Record<Importance, number> = { must: 3, should: 2, nice: 1 };
/** What each verdict is worth: not settled counts as partly met, never as missing. */
const MET: Record<SkillVerdict, number> = { strong: 1, partial: 0.5, unknown: 0.5, unsure: 0.5, missing: 0 };

/** Fit's share of the requirements met, from 0 to 1: musts weigh 3, shoulds 2, nice-to-haves 1. */
export function fitShare(requirements: Pick<SearchFit["requirements"][number], "importance" | "verdict">[]): number {
  const total = requirements.reduce((s, r) => s + WEIGHT[r.importance], 0);
  return total ? Math.round((requirements.reduce((s, r) => s + WEIGHT[r.importance] * MET[r.verdict], 0) / total) * 1e6) / 1e6 : 1;
}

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
  /** Preferences the job is against (kind of contract, company, industry), which took Want down a band. */
  against: { want: WantName; quote?: string; why?: string }[];
  fit?: {
    band: Band;
    /** The share of the requirements met, musts counting most, partly met as half. */
    share: number;
    /** Set when the job is above their level, which took Fit down a band. */
    above?: true;
    /** Set when it's above their level but the step up this search asks for, so the band wasn't lowered. */
    stepUp?: true;
    missing: { id: string; text: string; importance: Importance }[];
    partial: { id: string; text: string; importance: Importance }[];
    /** Counts, as people read them: meets 4 of 6, 1 partly, 1 missing. */
    counts: FitCounts;
  };
  pay: PayValue;
  level: SearchFit["level"];
  ruledOutBy: { rule: string; quote?: string; why?: string }[];
  cantApplyBy: { id: string; text: string; quote?: string; profile?: string; why?: string }[];
  /** Gates the brief doesn't settle: the band is held at maybe until they check. */
  checkFirst: { id: string; text: string; quote?: string }[];
  /** Deal-breakers the ad's own words put in doubt: the band is held at maybe until they ask. */
  doubts: { rule: string; quote?: string; why?: string }[];
  /** Deal-breakers the ad says nothing about: to ask before applying. They don't change the band. */
  silentOn: string[];
  /** Set when what was read of the ad lists nothing to compare their experience with, which holds the band at maybe. */
  noRequirements?: { partAd: boolean };
  /** Set when it's clearly out of reach from where they'd work, which holds the band at maybe. */
  tooFar?: { why: string; places: string[] };
  /**
   * Set when what the ad leaves out is what keeps a listed job below good:
   * the priorities to ask the employer about, and the band it would be if
   * every answer suited them.
   */
  ask?: { about: string[]; couldBe: Band };
  confidence: { level: "low" | "medium" | "high"; why: string[] };
}

/** "pay, hours fitting round school and growth". */
export const sayAskAbout = (about: string[]): string => (about.length > 1 ? `${about.slice(0, -1).join(", ")} and ${about.at(-1)}` : (about[0] ?? ""));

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
  /** Whether the title is a job this search asks for, at the level it asks for (judge.ts, asksFor). */
  asked?: boolean;
}

/** Adds up a role's facts and a search's fit into a band. */
export function combine({ facts, fit, preferences, fullText, asked }: CombineInput): Evaluation {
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

  // A preference it's against counts, but never rules it out: one band lower, however many there are.
  const against = (fit.wants ?? []).filter((x) => x.verdict === "against").map((x) => ({ want: x.want, ...(x.quote ? { quote: x.quote } : {}), ...(x.why ? { why: x.why } : {}) }));
  const lower = (b: Band): Band => (against.length ? BANDS[Math.max(0, bandIndex(b) - 1)]! : b);
  if (want) want.band = lower(want.band);

  // Fit: the share of the requirements met, by how much each matters; a band lower above their level, unless they asked for that step.
  let fitOut: Evaluation["fit"];
  if (fit.requirements.length) {
    const missing: NonNullable<Evaluation["fit"]>["missing"] = [];
    const partial: NonNullable<Evaluation["fit"]>["partial"] = [];
    for (const r of fit.requirements) {
      if (r.verdict === "strong") continue;
      (r.verdict === "missing" ? missing : partial).push({ id: r.id, text: r.text, importance: r.importance });
    }
    const share = fitShare(fit.requirements);
    const stepUp = fit.level.verdict === "above" && !!asked;
    const above = fit.level.verdict === "above" && !asked;
    const band = BANDS[Math.max(0, bandIndex(bandOf(share)) - (above ? 1 : 0))]!;
    fitOut = { band, share, ...(above ? { above: true as const } : {}), ...(stepUp ? { stepUp: true as const } : {}), missing, partial, counts: fitCounts(fit) };
  }

  // The band: the lower of Want and Fit; an unsettled gate holds it at maybe.
  let band: Band = want && fitOut ? BANDS[Math.min(bandIndex(want.band), bandIndex(fitOut.band))]! : (want?.band ?? lower(fitOut?.band ?? "maybe"));
  // Only a must-have gate decides whether they can apply: "a DBS check would be a plus" doesn't.
  const mustGate = new Set(facts.requirements.filter((r) => r.kind === "gate" && r.importance === "must").map((r) => r.id));
  const gates = fit.gates.filter((g) => mustGate.has(g.id));
  const checkFirst = gates.filter((g) => g.verdict === "unknown").map((g) => ({ id: g.id, text: g.text, ...(g.quote ? { quote: g.quote } : {}) }));
  const tooFar = fit.reach?.verdict === "no" ? { why: fit.reach.why ?? "", places: fit.reach.places } : undefined;
  const doubts = fit.hardRules.filter((r) => r.verdict === "doubt").map((r) => ({ rule: r.rule, ...(r.quote ? { quote: r.quote } : {}), ...(r.why ? { why: r.why } : {}) }));
  const silentOn = fit.hardRules.filter((r) => r.by === "ai" && r.verdict === "unknown").map((r) => r.rule);
  const noRequirements = fitOut ? undefined : { partAd: !fullText };
  if ((checkFirst.length || doubts.length || tooFar || noRequirements) && bandIndex(band) > bandIndex("maybe")) band = "maybe";

  const ruledOutBy = fit.hardRules.filter((r) => r.verdict === "breaks").map((r) => ({ rule: r.rule, ...(r.quote ? { quote: r.quote } : {}), ...(r.why ? { why: r.why } : {}) }));
  const cantApplyBy = gates
    .filter((g) => g.verdict === "unmet")
    .map((g) => ({ id: g.id, text: g.text, ...(g.quote ? { quote: g.quote } : {}), ...(g.profile ? { profile: g.profile } : {}), ...(g.why ? { why: g.why } : {}) }));
  const status: Evaluation["status"] = ruledOutBy.length ? "ruled-out" : cantApplyBy.length ? "cant-apply" : "listed";

  // Worth asking: only when good answers would lift it to good or better. Not
  // when something else holds it down: the requirements, a gate, a rule in doubt, a preference, the distance.
  let ask: Evaluation["ask"];
  if (want?.unknown.length && status === "listed" && !checkFirst.length && !doubts.length && !against.length && !tooFar && fitOut && bandIndex(band) < bandIndex("good")) {
    const couldBe = BANDS[Math.min(bandIndex(bandOf(want.high)), bandIndex(fitOut.band))]!;
    if (bandIndex(couldBe) >= bandIndex("good")) ask = { about: want.unknown, couldBe };
  }

  // How sure: what the band rests on.
  const why: string[] = [];
  let level: Evaluation["confidence"]["level"] = "high";
  if (!fullText) why.push("only part of the ad was read");
  if (want && want.coverage < 0.3 - 1e-9) why.push("the ad says little about what matters to them");
  if (!parts.length) why.push("no priorities set for this search");
  if (noRequirements) why.push(noRequirements.partAd ? "the part of the ad that was read lists no requirements" : "the ad lists no requirements to compare");
  if (why.length) level = "low";
  const unknownMust = fit.requirements.filter((r) => r.importance === "must" && r.verdict === "unknown").length + gates.filter((g) => g.verdict === "unknown").length;
  const unknownRules = fit.hardRules.filter((r) => r.verdict === "unknown" || r.verdict === "doubt").length;
  if (unknownMust) why.push(`${unknownMust} must-have${unknownMust === 1 ? "" : "s"} not settled`);
  if (unknownRules) why.push(`${unknownRules} hard rule${unknownRules === 1 ? "" : "s"} not settled`);
  const unsure = fit.requirements.filter((r) => r.verdict === "unsure").length;
  if (unsure) why.push(`${unsure} requirement${unsure === 1 ? "" : "s"} judged differently on repeated runs`);
  if (level === "high" && (unknownMust || unknownRules || unsure)) level = "medium";

  return { status, band, ...(want ? { want } : {}), ...(fitOut ? { fit: fitOut } : {}), pay, level: fit.level, ruledOutBy, cantApplyBy, against, checkFirst, doubts, silentOn, ...(noRequirements ? { noRequirements } : {}), ...(tooFar ? { tooFar } : {}), ...(ask ? { ask } : {}), confidence: { level, why } };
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
