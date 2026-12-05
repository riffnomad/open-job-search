/**
 * Offers side by side, in two layers and never as one score:
 *
 * 1. Each offer's guaranteed pay against the person's own numbers (minimum,
 *    target, ask). Equity never counts towards the minimum.
 * 2. The differences between offers, as plain trade-offs, in the order of
 *    the person's priorities: "Beta pays £6,000 more; Alpha has one fewer
 *    office day a week." No winner: the choice is theirs.
 *
 * Code only, no AI.
 */
import { type Preferences, priorityGroups } from "../preferences.ts";
import { type Against, againstNumbers, money, type OfferTerms, type OfferValue, offerValue, type Raise, worthRaising } from "./terms.ts";

export interface OfferIn {
  roleId: number;
  company: string;
  title: string;
  search?: string;
  /** The day the offer came. */
  at: string;
  deadline?: string;
  terms?: OfferTerms;
}

export interface OfferOut extends OfferIn {
  value: OfferValue;
  against: Against[];
  /** Why it isn't compared with their numbers, when it isn't. */
  againstNote?: string;
  raise: Raise[];
}

export interface OfferTradeOff {
  /** What differs: guaranteed pay, pension, office days, … */
  what: string;
  /** The priority it speaks to, when they have one: shown in that order. */
  priority?: string;
  /** Each offer's value, in words. */
  values: { roleId: number; company: string; text: string }[];
  /** With two offers: the difference in one line. */
  difference?: string;
}

/** Which priorities a difference speaks to: their words for it. */
const SPEAKS_TO: Record<string, string[]> = {
  pay: ["pay", "money", "salary", "compensation", "income"],
  flexibility: ["flexibility", "remote", "work-life balance", "balance", "hybrid", "location", "commute"],
  stability: ["stability", "security", "job security"],
};

interface Dimension {
  what: string;
  area?: keyof typeof SPEAKS_TO;
  /** A number to compare, more is better unless lower is. */
  of: (o: OfferOut) => number | undefined;
  lower?: boolean;
  show: (n: number, o: OfferOut) => string;
  /** The difference in words: "pays £6,000 more". */
  diff: (d: number, o: OfferOut) => string;
}

const m = (o: OfferOut) => (n: number) => money(n, o.value.currency);
const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;

const DIMENSIONS: Dimension[] = [
  { what: "guaranteed pay", area: "pay", of: (o) => o.value.guaranteed, show: (n, o) => `${m(o)(n)} a ${o.value.period}`, diff: (d, o) => `pays ${m(o)(d)} more guaranteed` },
  {
    what: "employer pension",
    area: "pay",
    of: (o) => (o.value.pension ? ("amount" in o.value.pension ? o.value.pension.amount : o.value.pension.band) : undefined),
    show: (n, o) => `${m(o)(n)} a year${o.value.pension?.on === "unknown" ? " (if on the band; ask)" : ""}`,
    diff: (d, o) => `puts ${m(o)(d)} more a year into a pension`,
  },
  { what: "target bonus (not counted)", area: "pay", of: (o) => o.value.bonusTarget, show: (n, o) => `up to ${m(o)(n)}`, diff: (d, o) => `has a target bonus up to ${m(o)(d)} higher` },
  { what: "sign-on bonus", area: "pay", of: (o) => o.value.signOn, show: (n, o) => m(o)(n), diff: (d, o) => `pays ${m(o)(d)} more on signing` },
  { what: "office days", area: "flexibility", lower: true, of: (o) => o.terms?.officeDays?.days, show: (n) => `${plural(n, "day")} a week`, diff: (d) => `has ${plural(d, "fewer office day")} a week` },
  { what: "days off", area: "flexibility", of: (o) => o.value.daysOff, show: (n) => `${n} a year with bank holidays`, diff: (d) => `has ${plural(d, "more day")} off a year` },
  { what: "probation", area: "stability", lower: true, of: (o) => o.terms?.probation?.months, show: (n) => plural(n, "month"), diff: (d) => `has a probation ${plural(d, "month")} shorter` },
  { what: "notice", lower: true, of: (o) => (o.terms?.notice ? (o.terms.notice.weeks ?? Math.round((o.terms.notice.months ?? 0) * 4.33)) : undefined), show: (n) => `about ${plural(n, "week")}`, diff: (d) => `has about ${plural(d, "week")} less notice` },
  { what: "non-compete after leaving", lower: true, of: (o) => o.terms?.nonCompete?.months, show: (n) => (n ? plural(n, "month") : "none"), diff: (d) => `has a non-compete ${plural(d, "month")} shorter` },
];

/** Each offer with its value, its pay against their numbers and what's worth raising. */
export function offerOut(o: OfferIn, prefs: Preferences): OfferOut {
  const terms = o.terms ?? { other: [] };
  const value = offerValue(terms, { ...(prefs.salary?.currency ? { currency: prefs.salary.currency } : {}) });
  const a = againstNumbers(value, prefs.salary);
  return { ...o, value, against: a.against, ...(a.note ? { againstNote: a.note } : {}), raise: worthRaising(terms, { at: o.at, ...(o.deadline ? { deadline: o.deadline } : {}), currency: value.currency }) };
}

/**
 * Offers compared: each against their numbers, then the trade-offs between
 * them in the order of their priorities (those that speak to none come
 * after). Only terms known for at least two offers are compared.
 */
export function compareOffers(offers: OfferIn[], prefs: Preferences): { offers: OfferOut[]; tradeOffs: OfferTradeOff[]; missing: { roleId: number; company: string; terms: string[] }[] } {
  const outs = offers.map((o) => offerOut(o, prefs));
  const groups = priorityGroups(prefs.priorities);
  const rankOf = (area?: string): { rank: number; priority?: string } => {
    if (!area) return { rank: Infinity };
    for (let i = 0; i < groups.length; i++) {
      const hit = groups[i]!.find((p) => SPEAKS_TO[area]!.includes(p));
      if (hit) return { rank: i, priority: hit };
    }
    return { rank: Infinity };
  };
  const tradeOffs: (OfferTradeOff & { rank: number; order: number })[] = [];
  const sameCurrency = new Set(outs.map((o) => `${o.value.currency}/${o.value.period}`)).size === 1;
  DIMENSIONS.forEach((d, order) => {
    if (d.area === "pay" && !sameCurrency) return;
    const have = outs.map((o) => ({ o, n: d.of(o) })).filter((x): x is { o: OfferOut; n: number } => x.n !== undefined);
    if (have.length < 2 || new Set(have.map((x) => x.n)).size === 1) return;
    const { rank, priority } = rankOf(d.area);
    const t: OfferTradeOff & { rank: number; order: number } = { what: d.what, ...(priority ? { priority } : {}), values: have.map((x) => ({ roleId: x.o.roleId, company: x.o.company, text: d.show(x.n, x.o) })), rank, order };
    if (have.length === 2) {
      const [a, b] = have as [{ o: OfferOut; n: number }, { o: OfferOut; n: number }];
      const better = d.lower ? (a.n < b.n ? a : b) : a.n > b.n ? a : b;
      t.difference = `${better.o.company} ${d.diff(Math.abs(a.n - b.n), better.o)}`;
    }
    tradeOffs.push(t);
  });
  tradeOffs.sort((a, b) => a.rank - b.rank || a.order - b.order);
  const equityNote = outs.filter((o) => o.value.equity);
  const result: OfferTradeOff[] = tradeOffs.map(({ rank: _r, order: _o, ...t }) => t);
  if (equityNote.length) result.push({ what: "equity (never counted: it may be worth nothing)", values: equityNote.map((o) => ({ roleId: o.roleId, company: o.company, text: equityText(o.value) })) });
  const missing = outs
    .map((o) => ({ roleId: o.roleId, company: o.company, terms: (["base", "pension", "holiday", "officeDays", "probation", "notice"] as const).filter((k) => !o.terms?.[k]).map((k) => KEY_TEXT[k]) }))
    .filter((x) => x.terms.length);
  return { offers: outs, tradeOffs: result, missing };
}

const KEY_TEXT = { base: "base pay", pension: "pension", holiday: "holiday", officeDays: "office days", probation: "probation", notice: "notice" } as const;

/** Equity as a range from nothing, with what's still to find out. */
export function equityText(v: OfferValue): string {
  const e = v.equity!;
  const top = [e.cautious !== undefined ? `a cautious ${money(e.cautious, v.currency)}` : "", e.companyValue !== undefined ? `the company's own figure of ${money(e.companyValue, v.currency)}` : ""].filter(Boolean);
  return `from ${money(0, v.currency)}${top.length ? ` to ${top.join(", or ")}` : ""}${e.missing.length ? `; not known yet: ${e.missing.length}` : ""}`;
}
