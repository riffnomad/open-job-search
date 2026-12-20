/**
 * Rules that change what an offer is worth, kept as data: each with its
 * value, where it comes from and the day it was last checked. Rules change
 * (thresholds rise, laws start), so a rule checked more than six months ago
 * says so, and the agent checks the source before leaning on it.
 *
 * UK only for now: they apply to offers in GBP. Code only, no AI.
 */

export interface Rule {
  id: string;
  /** What it is, in plain words. */
  what: string;
  /** Why it matters for an offer. */
  why: string;
  /** The official page it comes from. */
  source: string;
  /** The day the value was checked against the source: YYYY-MM-DD. */
  asOf: string;
  /** From when it applies, when that's in the future or recent. */
  from?: string;
}

/** After this many days a rule says "check the current rules". */
export const RULE_STALE_DAYS = 183;

export const UK_RULES = {
  pensionBand: {
    id: "pension-band",
    what: "Auto-enrolment pensions are worked out on qualifying earnings: pay between £6,240 and £50,270 a year",
    why: "an employer paying a percentage on that band pays less than the same percentage on the whole salary",
    lower: 6240,
    upper: 50270,
    source: "https://www.gov.uk/workplace-pensions/what-you-your-employer-and-the-government-pay",
    asOf: "2026-12-05",
  },
  pensionMinimum: {
    id: "pension-minimum",
    what: "The employer's minimum auto-enrolment contribution is 3% (8% in all with the employee's 5%)",
    why: "an offer at 3% is the legal minimum, often worth asking about",
    percent: 3,
    source: "https://www.gov.uk/workplace-pensions/what-you-your-employer-and-the-government-pay",
    asOf: "2026-12-05",
  },
  holiday: {
    id: "holiday",
    what: "At least 28 days' paid holiday a year for a 5-day week (5.6 weeks), and an employer may count bank holidays in it",
    why: "\"25 days plus bank holidays\" is 33 days off; \"28 days including bank holidays\" is the legal minimum",
    days: 28,
    /** England and Wales; Scotland and Northern Ireland differ a little. */
    bankHolidays: 8,
    source: "https://www.gov.uk/holiday-entitlement-rights",
    asOf: "2026-12-05",
  },
  skilledWorker: {
    id: "skilled-worker",
    what: "A Skilled Worker visa needs a salary of at least £41,700 a year, or the going rate for the job if that's higher (lower in some cases)",
    why: "a sponsored offer below it may not get a visa: check with the employer",
    salary: 41700,
    source: "https://www.gov.uk/skilled-worker-visa/your-job",
    asOf: "2026-12-20",
  },
  unfairDismissal: {
    id: "unfair-dismissal",
    what: "Protection from unfair dismissal is due to start after 6 months' work from 1 January 2027 (2 years before)",
    why: "a probation longer than 6 months is worth asking about",
    months: 6,
    from: "2027-01-01",
    source: "https://www.gov.uk/government/publications/employment-rights-bill-factsheets/unfair-dismissal",
    asOf: "2026-12-20",
  },
  salarySacrifice: {
    id: "salary-sacrifice",
    what: "Pension contributions by salary sacrifice save National Insurance; from April 2029 the saving is capped at £2,000 a year",
    why: "worth having, and worth less on large contributions after April 2029",
    cap: 2000,
    from: "2029-04-06",
    source: "https://www.gov.uk/government/publications/changes-to-salary-sacrifice-for-pensions-from-april-2029",
    asOf: "2026-12-05",
  },
  nonCompete: {
    id: "non-compete",
    what: "There's no legal limit on how long a non-compete can last; the government asked for views on reform in a working paper (November 2025), and nothing has become law",
    why: "a non-compete can stop them taking a similar job for months after leaving: worth asking to shorten or remove",
    source: "https://www.gov.uk/government/publications/reform-of-non-compete-clauses-in-employment-contracts-working-paper",
    asOf: "2026-12-05",
  },
  conditionalOffer: {
    id: "conditional-offer",
    what: "A conditional offer can be withdrawn if its conditions aren't met; accepting an unconditional one, even out loud, makes a binding contract",
    why: "handing in notice on a conditional offer risks having neither job",
    source: "https://www.gov.uk/job-offers-your-rights/job-offers-and-withdrawals",
    asOf: "2026-12-20",
  },
  writtenStatement: {
    id: "written-statement",
    what: "The main written statement of terms is due on the first day of work, the rest within 2 months",
    why: "asking for the offer in writing before accepting is normal",
    source: "https://www.gov.uk/employment-contracts-and-conditions/written-statement-of-employment-particulars",
    asOf: "2026-12-05",
  },
} satisfies Record<string, Rule & Record<string, unknown>>;

export const RULES: Rule[] = Object.values(UK_RULES);

const days = (from: string, to: string) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);

/** Rules last checked more than six months ago: check the source before relying on them. */
export function staleRules(today: string, rules: Rule[] = RULES): Rule[] {
  return rules.filter((r) => days(r.asOf, today) > RULE_STALE_DAYS);
}
