/**
 * Ads that aren't quite what they look like: posted by a recruitment agency
 * for an employer that may not be named, or still online though they say
 * they've closed. Code only, no AI.
 *
 * Reed says which ads agencies posted. Everywhere else it's told from the
 * ad's own words or the poster's name, so it's "likely", never certain. An ad
 * with no label isn't promised to be the employer's own: many agencies' ads
 * don't show it, and some agencies list themselves as employers. Some post
 * under the employer's own name, so nothing here says who the employer isn't.
 */
import type { RoleAd } from "./adtext.ts";

export interface AgencyAd {
  /** True when the job board says so; false when it's told from the ad. */
  sure: boolean;
  /** "Posted by a recruitment agency, says Reed." */
  why: string;
}

const NAME = /\b(recruit(ment|ers?|ing)?|resourcing|staffing|headhunt(ers?|ing)|search (&|and) selection|employment (agency|solutions|services))\b/i;
/** "our client's" and "our client base" are said by firms that have clients, hiring for themselves. */
const NOT_THE_EMPLOYER =
  "base|relationships?|portfolio|services?|facing|list|sites?|teams?|groups?|accounts?|experience|care|needs|delivery|projects?|work|success|side|engagements?|communit\\w+|satisfaction|roster|network|companies|organi[sz]ations|environments?|offices?|onboarding|support|requirements|solutions|and|meetings?|data|systems?|management|partners?|advis\\w+";
const WORDS = [
  new RegExp(`\\b(our|my) client(?!['’]?s\\b|-)\\b(?! (${NOT_THE_EMPLOYER})\\b)`, "i"),
  /\b(hiring|recruiting|recruit|working|searching|advertising) on behalf of\b/i,
  /\b(hiring|recruiting)\b[^.!?]{0,60}\bfor (a|one of our|one of my) clients?\b/i,
  /\b(acting|acts|operating|operates) as an? employment (agency|business)\b/i,
  /\b(delighted|excited|proud|pleased) to be (partnering|partnered|working|recruiting) (exclusively |closely )?(with|on behalf of)\b/i,
  /\bis (partnering|partnered) (exclusively )?with (an?|one of) \w/i,
];

/** The words round a match, whole words only, short enough to show. */
function around(text: string, at: number, length: number): string {
  const from = Math.max(0, at - 40);
  const to = Math.min(text.length, at + length + 50);
  const cut = text.slice(from, to);
  return `${from > 0 ? "…" : ""}${cut.slice(from > 0 ? cut.indexOf(" ") + 1 : 0, to < text.length ? cut.lastIndexOf(" ") : undefined).trim()}${to < text.length ? "…" : ""}`;
}

/** Whether a recruitment agency posted a job, from its open ads (all of them once every one has closed). */
export function postedByAgency(company: string, ads: Pick<RoleAd, "job" | "closedAt">[], isOwnBoard: (source: string) => boolean): AgencyAd | undefined {
  const open = ads.filter((a) => !a.closedAt);
  const jobs = (open.length ? open : ads).map((a) => a.job);
  // On its own board too, so there's no one in between.
  if (jobs.some((j) => isOwnBoard(j.source))) return undefined;
  // Only Reed says today.
  if (jobs.some((j) => j.agency)) return { sure: true, why: "Posted by a recruitment agency, says Reed." };
  for (const j of jobs) {
    const text = (j.description ?? "").replace(/\s+/g, " ");
    for (const re of WORDS) {
      const m = re.exec(text);
      if (m) return { sure: false, why: `Likely posted by a recruitment agency. The ad says: “${around(text, m.index, m[0].length)}”` };
    }
  }
  return NAME.test(company) ? { sure: false, why: "Likely posted by a recruitment agency, going by its name." } : undefined;
}

/** What that means for the person, after `why`. */
export const AGENCY_MEANS = "The employer may be someone else. If the ad doesn't name them, ask who it is before applying.";

const THING = "(?:job|position|role|vacancy|opening|opportunity|posting|advert|ad|listing)";
const CLOSED = [
  new RegExp(`\\bth(?:is|e) (?:${THING} )?${THING}(?: you(?:'re| are) looking for)? (?:has|is) (?:now |already |since )?(?:been )?(?:expired|closed|filled|removed|no longer (?:available|open|active|live|advertised|accepting applications))\\b(?!-)`, "i"),
  /\b(?:we(?:'re| are) )?no longer (?:accepting|taking|receiving) (?:new |any )?applications\b/i,
  /\bapplications (?:for this \w+ )?(?:are|have) (?:now )?(?:been )?closed\b/i,
  /\bthe page you(?:'re| are) looking for (?:doesn't|does not|no longer) exists?\b/i,
];
/** "Once this vacancy is filled…" says what will happen, not what has. */
const NOT_YET = /\b(if|once|when|until|unless|after|before|may|might|could|should|will|in the event|where|as soon as)\b/i;

/** The sentence in which an ad, or its page, says it has closed. English only. */
export function saysClosed(text: string): string | undefined {
  for (const s of text.replace(/’/g, "'").split(/\n+|(?<=[.!?])\s+/)) {
    for (const re of CLOSED) {
      const m = re.exec(s);
      if (m && !NOT_YET.test(s.slice(0, m.index + m[0].length))) return s.trim().length <= 160 ? s.trim() : m[0];
    }
  }
  return undefined;
}
