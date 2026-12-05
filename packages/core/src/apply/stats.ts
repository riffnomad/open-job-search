/**
 * How a search's applications went: how many got a reply, reached a stage or
 * got an offer, split by the band they had, where the job was found, whether
 * there was a way in and whether a letter went. Code only, from the events.
 *
 * The numbers are small, so they're said as counts ("3 of 7 got a reply"),
 * with a percentage only from 20 up, and never as one thing causing another.
 * Silence is unknown, not a no: an application sent in the last two weeks or
 * so with no answer yet isn't counted at all.
 *
 * Suggestions are questions for the person, asked like the dismissal nudges:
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
/** Applications needed before an answered suggestion is asked again. */
export const ASK_AGAIN_AFTER = 3;

export interface Tally {
  sent: number;
  /** Any answer from the company: a reply, a stage, an offer, a no. */
  heard: number;
  /** Reached a stage: one booked or done. */
  stage: number;
  offer: number;
}

const tally = (): Tally => ({ sent: 0, heard: 0, stage: 0, offer: 0 });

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

const NOT_JUDGED = "not judged";
const BY_HAND = "by hand";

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
    const groups = [
      counted,
      (by.band[a.band ?? NOT_JUDGED] ??= tally()),
      (by.source[a.source === "self" || !a.source ? BY_HAND : a.source] ??= tally()),
      by.way[a.warm ? "warm" : "cold"],
      by.letter[a.tracked.sent.some((s) => s.versions.letter) ? "letter" : "no letter"],
    ];
    for (const g of groups) {
      g.sent++;
      if (o.heardOn) g.heard++;
      if (o.stage) g.stage++;
      if (o.offer) g.offer++;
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

const sum = (...ts: (Tally | undefined)[]): Tally => ts.reduce<Tally>((a, t) => (t ? { sent: a.sent + t.sent, heard: a.heard + t.heard, stage: a.stage + t.stage, offer: a.offer + t.offer } : a), tally());

/**
 * Questions worth asking from the counts: a group of at least five that heard
 * nothing, while others did. Never a verdict: small numbers may be chance.
 */
export function outcomeSuggestions(s: OutcomeStats): OutcomeSuggestion[] {
  const out: OutcomeSuggestion[] = [];
  const total = s.counted;
  if (total.sent >= 2 * SUGGEST_MIN && total.heard === 0) {
    out.push({
      id: "no-replies",
      says: `none of ${total.sent} applications got a reply yet`,
      question: "Silence is common, and it may be chance or a slow market. Would it help to look again together at the CV and the jobs they're choosing?",
      change: "look at one recent application's CV against the ad (apply check), and at the search's fit and preferences",
      based: total.sent,
    });
    return out;
  }
  const better = sum(s.by.band.strong, s.by.band.good);
  for (const b of ["maybe", "weak"]) {
    const g = s.by.band[b];
    if (g && g.sent >= SUGGEST_MIN && g.heard === 0 && better.heard > 0)
      out.push({
        id: `band-${b}`,
        says: `none of ${g.sent} ${b} jobs got a reply, and ${share(better.heard, better.sent)} strong or good ones did`,
        question: `Keep applying to ${b} jobs, or mostly to strong and good ones?`,
        change: "apply to strong and good jobs first (jobs list --band strong); nothing in their preferences changes",
        based: g.sent + better.sent,
      });
  }
  const { letter, "no letter": none } = s.by.letter;
  if (none.sent >= SUGGEST_MIN && none.heard === 0 && letter.heard > 0)
    out.push({
      id: "letter",
      says: `none of ${none.sent} sent without a letter got a reply, and ${share(letter.heard, letter.sent)} with one did`,
      question: "Write a letter for more of them, even when it's optional?",
      change: "offer a letter with each application (apply draft --kind letter)",
      based: none.sent + letter.sent,
    });
  const { warm, cold } = s.by.way;
  if (cold.sent >= SUGGEST_MIN && cold.heard === 0 && warm.heard > 0)
    out.push({
      id: "way-in",
      says: `none of ${cold.sent} cold applications got a reply, and ${share(warm.heard, warm.sent)} with a contact at the company did`,
      question: "Look for a way in (step 6) before applying cold?",
      change: "check jobs paths <id> before each application",
      based: cold.sent + warm.sent,
    });
  for (const [src, g] of Object.entries(s.by.source)) {
    const rest = total.heard - g.heard;
    if (g.sent >= SUGGEST_MIN && g.heard === 0 && rest > 0)
      out.push({
        id: `source-${src.replace(/\s+/g, "-")}`,
        says: `none of ${g.sent} jobs found ${src === BY_HAND ? "outside ojs" : `on ${src}`} got a reply, and ${share(rest, total.sent - g.sent)} found elsewhere did`,
        question: src === BY_HAND ? "Spend more of their time on jobs ojs finds?" : `Keep looking on ${src}, or spend that time on the places that got replies?`,
        change: "look there less often in the plan for the next look (step 5)",
        based: total.sent,
      });
  }
  return out;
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

const BAND_ORDER = ["strong", "good", "maybe", "weak", NOT_JUDGED];
const STAGE_ORDER: StageType[] = ["screen", "assessment", "interview", "presentation", "final", "references", "other"];

/** The counts in plain words. */
export function statsText(s: OutcomeStats): string[] {
  if (!s.sent) return ["Nothing sent yet: the counts start once applications go out."];
  const c = s.counted;
  const lines: string[] = [];
  if (!c.sent) return [`${s.sent} sent, all in the last two weeks or so: too soon to tell. Silence this early means nothing.`];
  lines.push(`Of ${c.sent} sent at least two weeks ago (or answered): ${share(c.heard, c.sent)} got a reply, ${share(c.stage, c.sent)} reached a stage, ${share(c.offer, c.sent)} got an offer.`);
  if (s.tooNew) lines.push(`${s.tooNew} more ${s.tooNew === 1 ? "is" : "are"} too new to tell, and left out.`);
  if (s.waiting) lines.push(`${s.waiting} ${s.waiting === 1 ? "is" : "are"} still waiting with no answer: unknown, not a no.`);
  if (s.medianDaysToReply !== undefined) lines.push(c.heard === 1 ? `The one answer came after ${s.medianDaysToReply} days.` : `A first answer took ${s.medianDaysToReply} days, the middle of ${c.heard}.`);
  const types = STAGE_ORDER.filter((t) => s.stageTypes[t]);
  if (types.length) lines.push(`Stages reached: ${types.map((t) => `${t} ${s.stageTypes[t]}`).join(", ")}.`);
  const ends = Object.entries(s.ended);
  if (ends.length) lines.push(`Ended: ${ends.map(([o, n]) => `${o} ${n}`).join(", ")}.`);
  const row = (name: string, t: Tally) => `  ${name}: ${share(t.heard, t.sent)} got a reply${t.stage ? `, ${t.stage} reached a stage` : ""}${t.offer ? `, ${t.offer} an offer` : ""}`;
  const bands = Object.keys(s.by.band).sort((a, b) => BAND_ORDER.indexOf(a) - BAND_ORDER.indexOf(b));
  if (bands.length > 1) lines.push("By band:", ...bands.map((b) => row(b, s.by.band[b]!)));
  const sources = Object.keys(s.by.source);
  if (sources.length > 1) lines.push("By where the job was found:", ...sources.map((x) => row(x, s.by.source[x]!)));
  if (s.by.way.warm.sent && s.by.way.cold.sent) lines.push("By way in:", row("a contact there", s.by.way.warm), row("cold", s.by.way.cold));
  if (s.by.letter.letter.sent && s.by.letter["no letter"].sent) lines.push("By letter:", row("with a letter", s.by.letter.letter), row("without", s.by.letter["no letter"]));
  if (!s.percentages) lines.push("Small numbers: these are counts, and they can't show that one thing caused another.");
  return lines;
}
