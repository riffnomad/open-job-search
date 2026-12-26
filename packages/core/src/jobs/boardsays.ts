/**
 * What the job board says about a job beside the ad's text: where it is and
 * what it pays. Ads often leave both out of their words because the board
 * shows them in its own fields, so a job judged from its text alone looks
 * like it has no place and no pay. Code only, no AI.
 */
import type { RoleAd } from "./adtext.ts";
import type { AdPay, RoleFacts } from "./facts.ts";
import { type Pay, splitLocations } from "./job.ts";

export interface BoardSays {
  /** Every place its open ads give, as the boards write them. */
  places: string[];
  remote?: true;
  /** The pay its open ads give, as one spread. Without a period when no board says it. */
  pay?: Pay;
  /** What the employer told the person since (told.ts), with the pay when it has a figure and its period. */
  told?: { says: { about: string; said: string }[]; pay?: { value: Pay; said: string } };
}

/** "3 Locations" says how many places, not where. */
const onlyCounts = (l: string) => /^\d+\s+\p{L}+$/u.test(l.trim());

/** A job's place and pay from the boards it's on: its open ads, or all of them once every one has closed. */
export function boardSays(ads: Pick<RoleAd, "job" | "closedAt">[]): BoardSays {
  const open = ads.filter((a) => !a.closedAt);
  const jobs = (open.length ? open : ads).map((a) => a.job);
  const places = splitLocations(...jobs.flatMap((j) => j.locations)).filter((l) => !onlyCounts(l));
  const all = jobs.flatMap((j) => j.pay).filter((p) => p.min !== undefined || p.max !== undefined);
  // Pay with its period first: without one, the same numbers can't be compared.
  const first = all.find((p) => p.period) ?? all[0];
  let pay: Pay | undefined;
  if (first) {
    const like = all.filter((p) => p.currency === first.currency && p.period === first.period);
    const nums = like.flatMap((p) => [p.min, p.max]).filter((n): n is number => n !== undefined);
    const [low, high] = [Math.min(...nums), Math.max(...nums)];
    pay = {
      ...(like.every((p) => p.min !== undefined) ? { min: low } : {}),
      ...(like.every((p) => p.max !== undefined) ? { max: high } : {}),
      currency: first.currency,
      ...(first.period ? { period: first.period } : {}),
    };
    if (pay.min === undefined && pay.max === undefined) pay = { ...first };
  }
  return { places, ...(jobs.some((j) => j.remote) ? { remote: true as const } : {}), ...(pay ? { pay } : {}) };
}

/** "GBP 52,000 to 58,000 a year". */
export function sayBoardPay(p: Pay): string {
  const n = (x: number) => x.toLocaleString("en-GB", { maximumFractionDigits: 2 });
  const range = p.min !== undefined && p.max !== undefined ? (p.min === p.max ? n(p.min) : `${n(p.min)} to ${n(p.max)}`) : p.min !== undefined ? `from ${n(p.min)}` : `up to ${n(p.max!)}`;
  return `${p.currency.toUpperCase()} ${range}${p.period ? ` ${p.period === "hour" ? "an" : "a"} ${p.period}` : ""}`;
}

/**
 * The ad's facts with the board's pay filled in when the ad's words give
 * none. Only pay with its period: "35,000 to 40,000" with nothing else can't
 * be compared without guessing. The ad's own words win over the board's; what
 * the employer told them since wins over both.
 */
export function withBoardPay(facts: RoleFacts, board: BoardSays | undefined): RoleFacts {
  const told = board?.told?.pay;
  const p = told?.value ?? board?.pay;
  if ((facts.pay && !told) || !p?.period) return facts;
  const value: AdPay = { ...(p.min ? { min: p.min } : {}), ...(p.max ? { max: p.max } : {}), currency: p.currency.toUpperCase(), period: p.period };
  if (!value.min && !value.max) return facts;
  return { ...facts, pay: told ? { value, quote: told.said, from: "told" } : { value, quote: sayBoardPay(p), from: "board" } };
}

/** The board's place and pay as the AI reads them, one a line. Quotes from these lines count, as the ad's words do. */
export function boardLines(board: BoardSays | undefined): string[] {
  if (!board) return [];
  const where = [...board.places, ...(board.remote && !board.places.some((l) => /\bremote\b/i.test(l)) ? ["Remote"] : [])];
  return [...(where.length ? [`Place: ${where.slice(0, 12).join("; ")}`] : []), ...(board.pay ? [`Pay: ${sayBoardPay(board.pay)}`] : []), ...(board.told?.says ?? []).map((t) => `The employer told them, about ${t.about}: ${t.said}`)];
}
