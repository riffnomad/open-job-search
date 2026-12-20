/**
 * How a search's applications went: how many heard back, reached a stage or
 * got an offer, split by the band they had, where the job was found, whether
 * there was a way in and whether a letter went. Code only, from the events.
 *
 * The numbers are small, so they're said as counts ("3 of 7 heard back"),
 * with a percentage only from 20 up, and never as one thing causing another.
 * Silence is unknown, not a no: an application sent in the last two weeks or
 * so with no answer yet isn't counted at all.
 *
 * Hearing back includes a no, so groups are compared on moving forward: a
 * stage reached, or an offer.
 *
 * Suggestions are questions for the person, asked like the dismissal nudges,
 * and only when chance alone would rarely leave a gap that wide. That needs a
 * few dozen applications; before that the counts speak for themselves.
 *
 * nothing changes unless they say so, and an answered one is asked again only
 * once a few more applications are in.
 */
import type { Store } from "../jobs/store.ts";
import { SourceError } from "../jobs/source.ts";
import { addWorkingDays, type Application } from "./due.ts";
import { today as todayOf, type Outcome, type StageType, type Tracked } from "./track.ts";

/** Percentages only from this many up; counts below. */
export const PERCENT_FROM = 20;
/** Working days after sending before silence counts. */
export const SETTLE_DAYS = 10;
/** The fewest applications in a group before a suggestion is drawn from it. */
export const SUGGEST_MIN = 5;
/**
 * How rarely chance alone may leave a gap this wide for it to be asked about.
 * Strict, as several splits are looked at: at 0.05, simulated searches of 80
 * with no real difference raised a question 10 to 15% of the time; at 0.01, 2%
 * or less.
 */
export const CHANCE_MAX = 0.01;
/** Applications needed before an answered suggestion is asked again. */
export const ASK_AGAIN_AFTER = 3;

export interface Tally {
  sent: number;
  /** Any answer from the company: a reply, a stage, an offer, a no. */
  heard: number;
  /** Reached a stage: one booked or done. */
  stage: number;
  offer: number;
  /** Moved forward: reached a stage or got an offer. */
  forward: number;
}

const tally = (): Tally => ({ sent: 0, heard: 0, stage: 0, offer: 0, forward: 0 });

/** One application's outcome, as far as it's known. */
export interface AppOutcome {
  sentOn: string;
  /** The first day they heard anything back. */
  heardOn?: string;
  stage: boolean;
  stageTypes: StageType[];
  offer: boolean;
  outcome?: Outcome;
  /** Old enough, answered or ended: silence here means something. */
  counted: boolean;
}

export const NOT_JUDGED = "not judged";
export const BY_HAND = "by hand";

const ANSWERS: Outcome[] = ["rejected", "accepted", "declined"];

export function outcomeOf(t: Tracked, today: string): AppOutcome | undefined {
  const sentOn = t.sent[0]?.at.slice(0, 10);
  if (!sentOn) return undefined;
  const days: string[] = [];
  for (const e of t.events) {
    if (e.kind === "reply" || e.kind === "offer" || (e.kind === "plan" && e.source === "told") || (e.kind === "stage" && e.status !== "planned" && e.status !== "skipped" && e.status !== "cancelled") || (e.kind === "end" && ANSWERS.includes(e.outcome)))
      days.push(e.at.slice(0, 10));
  }
  const heardOn = days.sort()[0];
  const reached = t.stages.filter((s) => s.on || s.doneAt);
  const outcome = t.ended?.outcome;
  return {
    sentOn,
    ...(heardOn ? { heardOn } : {}),
    stage: reached.length > 0,
    stageTypes: [...new Set(reached.flatMap((s) => (s.type ? [s.type] : [])))],
    offer: !!t.offer || outcome === "accepted" || outcome === "declined",
    ...(outcome ? { outcome } : {}),
    counted: !!heardOn || !!outcome || addWorkingDays(sentOn, SETTLE_DAYS) <= today,
  };
}

/** The groups an application is counted in. */
export interface Groups {
  band: string;
  source: string;
  way: "warm" | "cold";
  letter: "letter" | "no letter";
}

export const groupsOf = (a: Application): Groups => ({
  band: a.band ?? NOT_JUDGED,
  source: a.source === "self" || !a.source ? BY_HAND : a.source,
  way: a.warm ? "warm" : "cold",
  letter: a.tracked.sent.some((s) => s.versions.letter) ? "letter" : "no letter",
});

export interface OutcomeStats {
  /** Every application sent. */
  sent: number;
  /** Sent too recently to tell, with no answer yet: left out of every count below. */
  tooNew: number;
  counted: Tally;
  /** Counted, still open, nothing heard: unknown, not a no. */
  waiting: number;
  stageTypes: Partial<Record<StageType, number>>;
  ended: Partial<Record<Outcome, number>>;
  /** Calendar days from sending to the first answer, the middle one. */
  medianDaysToReply?: number;
  /** The counts are big enough for percentages. */
  percentages: boolean;
  by: {
    band: Record<string, Tally>;
    source: Record<string, Tally>;
    way: Record<"warm" | "cold", Tally>;
    letter: Record<"letter" | "no letter", Tally>;
  };
}

const days = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);

export function outcomeStats(apps: Application[], now: Date = new Date()): OutcomeStats {
  const today = todayOf(now);
  const counted = tally();
  const by: OutcomeStats["by"] = { band: {}, source: {}, way: { warm: tally(), cold: tally() }, letter: { letter: tally(), "no letter": tally() } };
  const stageTypes: OutcomeStats["stageTypes"] = {};
  const ended: OutcomeStats["ended"] = {};
  const toReply: number[] = [];
  let sent = 0;
  let tooNew = 0;
  let waiting = 0;
  for (const a of apps) {
    const o = outcomeOf(a.tracked, today);
    if (!o) continue;
    sent++;
    if (!o.counted) {
      tooNew++;
      continue;
    }
    const of = groupsOf(a);
    const groups = [counted, (by.band[of.band] ??= tally()), (by.source[of.source] ??= tally()), by.way[of.way], by.letter[of.letter]];
    for (const g of groups) {
      g.sent++;
      if (o.heardOn) g.heard++;
      if (o.stage) g.stage++;
      if (o.offer) g.offer++;
      if (o.stage || o.offer) g.forward++;
    }
    for (const t of o.stageTypes) stageTypes[t] = (stageTypes[t] ?? 0) + 1;
    if (o.outcome) ended[o.outcome] = (ended[o.outcome] ?? 0) + 1;
    if (o.heardOn) toReply.push(Math.max(0, days(o.sentOn, o.heardOn)));
    else if (!o.outcome) waiting++;
  }
  toReply.sort((x, y) => x - y);
  const mid = toReply.length ? (toReply.length % 2 ? toReply[(toReply.length - 1) / 2]! : Math.round((toReply[toReply.length / 2 - 1]! + toReply[toReply.length / 2]!) / 2)) : undefined;
  return { sent, tooNew, counted, waiting, stageTypes, ended, ...(mid !== undefined ? { medianDaysToReply: mid } : {}), percentages: counted.sent >= PERCENT_FROM, by };
}

/** "3 of 7", or "3 of 25 (12%)" from 20 up. */
export const share = (n: number, of: number): string => `${n} of ${of}${of >= PERCENT_FROM ? ` (${Math.round((100 * n) / of)}%)` : ""}`;

export interface OutcomeSuggestion {
  id: string;
  /** What the counts show, in plain words. */
  says: string;
  /** The question to ask, once, in plain words. */
  question: string;
  /** What changing would mean, on their yes. */
  change: string;
  /** How many applications it's drawn from. */
  based: number;
}

/**
 * How often chance alone would leave `a` this far behind `b` or further, were
 * both moving forward at the same rate (Fisher's exact test, one-sided).
 */
export function chanceOfGap(a: Pick<Tally, "sent" | "forward">, b: Pick<Tally, "sent" | "forward">): number {
  const all = a.forward + b.forward;
  // In logs, so a search of any size can't overflow.
  const choose = (n: number, k: number) => {
    let c = 0;
    for (let i = 1; i <= k; i++) c += Math.log(n - k + i) - Math.log(i);
    return c;
  };
  let p = 0;
  for (let i = Math.max(0, all - b.sent); i <= a.forward; i++) p += Math.exp(choose(a.sent, i) + choose(b.sent, all - i) - choose(a.sent + b.sent, all));
  return Math.min(1, p);
}

const sum = (...ts: (Tally | undefined)[]): Tally =>
  ts.reduce<Tally>((a, t) => (t ? { sent: a.sent + t.sent, heard: a.heard + t.heard, stage: a.stage + t.stage, offer: a.offer + t.offer, forward: a.forward + t.forward } : a), tally());
const less = (a: Tally, b: Tally): Tally => ({ sent: a.sent - b.sent, heard: a.heard - b.heard, stage: a.stage - b.stage, offer: a.offer - b.offer, forward: a.forward - b.forward });

/**
 * Questions worth asking from the counts, the clearest gap first: a group of
 * at least five that moved forward less often than the rest, by more than
 * chance would easily explain. Never a verdict, and never a cause.
 */
export function outcomeSuggestions(s: OutcomeStats): OutcomeSuggestion[] {
  const total = s.counted;
  if (total.sent >= 2 * SUGGEST_MIN && total.heard === 0)
    return [
      {
        id: "no-replies",
        says: `none of ${total.sent} applications got a reply yet`,
        question: "Silence is common, and it may be chance or a slow market. Would it help to look again together at the CV and the jobs they're choosing?",
        change: "look at one recent application's CV against the ad (apply check), and at the search's fit and preferences",
        based: total.sent,
      },
    ];
  const out: (OutcomeSuggestion & { chance: number })[] = [];
  const compare = (group: Tally | undefined, rest: Tally, q: { id: string; group: string; rest: string; question: string; change: string }) => {
    if (!group || group.sent < SUGGEST_MIN || rest.sent < SUGGEST_MIN) return;
    const chance = chanceOfGap(group, rest);
    if (chance >= CHANCE_MAX) return;
    const { id, question, change } = q;
    out.push({ id, says: `${group.forward ? share(group.forward, group.sent) : `none of ${group.sent}`} ${q.group} moved forward, and ${share(rest.forward, rest.sent)} ${q.rest} did`, question, change, based: group.sent + rest.sent, chance });
  };
  const better = sum(s.by.band.strong, s.by.band.good);
  for (const b of ["maybe", "weak"])
    compare(s.by.band[b], better, {
      id: `band-${b}`,
      group: `${b} jobs`,
      rest: "strong or good ones",
      question: `Keep applying to ${b} jobs, or mostly to strong and good ones?`,
      change: "apply to strong and good jobs first (jobs list --band strong); nothing in their preferences changes",
    });
  compare(s.by.letter["no letter"], s.by.letter.letter, {
    id: "letter",
    group: "sent without a letter",
    rest: "with one",
    question: "Write a letter for more of them, even when it's optional?",
    change: "offer a letter with each application (apply draft --kind letter)",
  });
  compare(s.by.way.cold, s.by.way.warm, {
    id: "way-in",
    group: "cold applications",
    rest: "with a contact at the company",
    question: "Look for a way in before applying cold?",
    change: "check jobs paths <id> before each application (step 6)",
  });
  for (const [src, g] of Object.entries(s.by.source))
    compare(g, less(total, g), {
      id: `source-${src.replace(/\s+/g, "-")}`,
      group: src === BY_HAND ? "jobs found outside ojs" : `jobs found on ${src}`,
      rest: "found elsewhere",
      question: src === BY_HAND ? "Spend more of their time on jobs ojs finds?" : `Keep looking on ${src}, or spend that time on the places that worked better?`,
      change: "look there less often in the plan for the next look (step 5)",
    });
  return out.sort((a, b) => a.chance - b.chance).map(({ chance: _, ...x }) => x);
}

/** Suggestions they haven't answered, or answered before a few more applications came in. */
export function pendingSuggestions(store: Store, person: string, search: string, all: OutcomeSuggestion[]): OutcomeSuggestion[] {
  const rows = store.db.prepare("SELECT id, based FROM outcome_nudges WHERE person = ? AND search = ?").all(person, search) as { id: string; based: number }[];
  const answered = new Map(rows.map((r) => [r.id, r.based]));
  return all.filter((s) => !answered.has(s.id) || s.based >= answered.get(s.id)! + ASK_AGAIN_AFTER);
}

/** Their answer to a suggestion: they changed how they apply, or kept it. */
export function answerOutcomeNudge(store: Store, a: { person: string; search: string; id: string; answer: "changed" | "kept"; based: number; now?: Date }): void {
  if (!a.id.trim()) throw new SourceError("which suggestion? ojs track stats lists them");
  store.db
    .prepare("INSERT INTO outcome_nudges (person, search, id, answer, based, at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (person, search, id) DO UPDATE SET answer = excluded.answer, based = excluded.based, at = excluded.at")
    .run(a.person, a.search, a.id, a.answer, a.based, (a.now ?? new Date()).toISOString());
}

export const OUTCOME_BANDS = ["strong", "good", "maybe", "weak", NOT_JUDGED];
const STAGE_ORDER: StageType[] = ["screen", "assessment", "interview", "presentation", "final", "references", "other"];

/** The counts in plain words. */
export function statsText(s: OutcomeStats): string[] {
  if (!s.sent) return ["Nothing sent yet: the counts start once applications go out."];
  const c = s.counted;
  const lines: string[] = [];
  if (!c.sent) return [`${s.sent} sent, all in the last two weeks or so: too soon to tell. Silence this early means nothing.`];
  lines.push(`Of ${c.sent} sent at least two weeks ago (or answered): ${share(c.heard, c.sent)} heard back (a no counts), ${share(c.stage, c.sent)} reached a stage, ${share(c.offer, c.sent)} got an offer.`);
  if (s.tooNew) lines.push(`${s.tooNew} more ${s.tooNew === 1 ? "is" : "are"} too new to tell, and left out.`);
  if (s.waiting) lines.push(`${s.waiting} ${s.waiting === 1 ? "is" : "are"} still waiting with no answer: unknown, not a no.`);
  if (s.medianDaysToReply !== undefined) lines.push(c.heard === 1 ? `The one answer came after ${s.medianDaysToReply} days.` : `A first answer took ${s.medianDaysToReply} days, the middle of ${c.heard}.`);
  const types = STAGE_ORDER.filter((t) => s.stageTypes[t]);
  if (types.length) lines.push(`Stages reached: ${types.map((t) => `${t} ${s.stageTypes[t]}`).join(", ")}.`);
  const ends = Object.entries(s.ended);
  if (ends.length) lines.push(`Ended: ${ends.map(([o, n]) => `${o} ${n}`).join(", ")}.`);
  const row = (name: string, t: Tally) => `  ${name}: ${share(t.forward, t.sent)} moved forward${t.heard ? `, ${t.heard} heard back` : ""}${t.offer ? `, ${t.offer} got an offer` : ""}`;
  const before = lines.length;
  const bands = Object.keys(s.by.band).sort((a, b) => OUTCOME_BANDS.indexOf(a) - OUTCOME_BANDS.indexOf(b));
  if (bands.length > 1) lines.push("By band:", ...bands.map((b) => row(b, s.by.band[b]!)));
  const sources = Object.keys(s.by.source);
  if (sources.length > 1) lines.push("By where the job was found:", ...sources.map((x) => row(x, s.by.source[x]!)));
  if (s.by.way.warm.sent && s.by.way.cold.sent) lines.push("By way in:", row("a contact there", s.by.way.warm), row("cold", s.by.way.cold));
  if (s.by.letter.letter.sent && s.by.letter["no letter"].sent) lines.push("By letter:", row("with a letter", s.by.letter.letter), row("without", s.by.letter["no letter"]));
  if (lines.length > before) lines.push("Moved forward means a stage reached or an offer.");
  if (!s.percentages) lines.push("Small numbers: these are counts, and they can't show that one thing caused another.");
  return lines;
}
