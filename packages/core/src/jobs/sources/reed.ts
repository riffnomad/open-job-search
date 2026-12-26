/**
 * Reed: a large UK job board, with ads from employers and many recruitment
 * agencies. Official Jobseeker API, documented at
 * https://www.reed.co.uk/developers/jobseeker:
 *
 *   GET https://www.reed.co.uk/api/1.0/search
 *       ?keywords=…&locationName=…&resultsToTake=…&resultsToSkip=…
 *
 * It needs a key, read from REED_API_KEY. Reed hands Jobseeker keys out free
 * from that page, as of November 2026. The key goes as the user name of HTTP
 * basic auth with an empty password, in a header, so it never appears in a URL.
 * Reed publishes no API terms we could find and names no rate limit; its site
 * terms allow copying "for your own private or domestic purposes", which a
 * person's own job search is. We read few pages and pause between them.
 *
 * The search sends only the start of each ad. Reed's details call,
 *
 *   GET https://www.reed.co.uk/api/1.0/jobs/{id}
 *
 * has the whole ad, the pay period (per hour, day, week, month or annum), the
 * contract type and the closing date. It's one call per job, so it's made only
 * for a job being looked at closely (`details`), never for a whole search.
 * For a job that's gone it answers 200 with every field empty (jobId 0).
 *
 * No reply says who posted an ad, but the search can be asked for agencies'
 * ads only (postedByRecruitmentAgency). So each search is asked a second time
 * that way, and the ads in both are marked. Checked December 2026: every ad
 * was either an agency's or an employer's, never both, though a few agencies
 * list themselves as employers.
 */
import { z } from "zod";
import { decodeEntities, htmlToText } from "../html.ts";
import { type Job, type Pay, saysRemote } from "../job.ts";
import { type AdDetails, getJson, type SearchOptions, type SearchQuery, type SearchResult, type SearchSource, SourceError } from "../source.ts";

const API = "https://www.reed.co.uk/api/1.0/search";
const DETAILS = "https://www.reed.co.uk/api/1.0/jobs";
const SIGNUP = "https://www.reed.co.uk/developers/jobseeker";
const KEY_ENV = "REED_API_KEY";
const COUNTRIES = ["gb"];

/** The most Reed sends in one page (resultsToTake: "default and limit: 100"). */
const PAGE = 100;
const DEFAULT_LIMIT = 100;
/** Three pages at most per search. */
const MAX_LIMIT = 300;
const PAUSE_MS = 300;

const ReedJob = z.object({
  jobId: z.union([z.number().int().positive(), z.string().regex(/^\d+$/)]),
  employerName: z.string().nullish(),
  jobTitle: z.string(),
  locationName: z.string().nullish(),
  minimumSalary: z.number().nullish(),
  maximumSalary: z.number().nullish(),
  currency: z.string().nullish(),
  /** "dd/mm/yyyy" */
  date: z.string().nullish(),
  jobDescription: z.string().nullish(),
  jobUrl: z.string().url(),
});

// Results are checked one by one, so one odd ad doesn't lose the rest.
const ReedPage = z.object({ results: z.array(z.unknown()), totalResults: z.number().nullish() });

const clean = (s: string) => decodeEntities(s).replace(/\s+/g, " ").trim();

/** Reed's "dd/mm/yyyy" as ISO 8601 ("yyyy-mm-dd"), or undefined when it isn't a real date. */
function isoDate(s: string | null | undefined): string | undefined {
  const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec((s ?? "").trim());
  if (!m) return undefined;
  const iso = `${m[3]}-${m[2]}-${m[1]}`;
  const d = new Date(`${iso}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().startsWith(iso) ? iso : undefined;
}

/**
 * The ad's own pay, when Reed gives it (it sends none when the ad hides it).
 * The search reply doesn't say the period: an hourly job's numbers come as
 * they are, next to yearly ones, so `period` is left out. The currency is the
 * ad's own; without one, the pay is left out rather than assumed to be pounds.
 */
function payOf(r: { currency?: string | null; minimumSalary?: number | null; maximumSalary?: number | null }): Pay[] {
  const currency = r.currency?.trim().toUpperCase();
  if (!currency || !/^[A-Z]{3}$/.test(currency)) return [];
  const min = r.minimumSalary ?? undefined;
  const max = r.maximumSalary ?? undefined;
  if (!(min && min > 0) && !(max && max > 0)) return [];
  return [{ ...(min && min > 0 ? { min } : {}), ...(max && max > 0 ? { max } : {}), currency }];
}

function toJob(r: z.infer<typeof ReedJob>): Job | undefined {
  // Often a recruitment agency rather than the hiring company: Reed's search says which name posted the ad, not who's hiring.
  const company = clean(r.employerName ?? "");
  if (!company) return undefined;
  const title = clean(r.jobTitle);
  if (!title) return undefined;
  const place = clean(r.locationName ?? "");
  const locations = place ? [place] : [];
  // The search sends only the start of the ad; the full text is at `url` (or the details call).
  const description = r.jobDescription ? htmlToText(r.jobDescription) : "";
  const postedAt = isoDate(r.date);
  return {
    id: `reed:gb:${r.jobId}`,
    source: "reed",
    board: "gb",
    company,
    title,
    locations,
    ...(saysRemote(locations) ? { remote: true as const } : {}),
    url: r.jobUrl,
    ...(postedAt ? { postedAt } : {}),
    pay: payOf(r),
    ...(description ? { description, partialText: true as const } : {}),
  };
}

const ReedDetails = z.object({
  jobId: z.number().int(),
  jobTitle: z.string().nullish(),
  minimumSalary: z.number().nullish(),
  maximumSalary: z.number().nullish(),
  currency: z.string().nullish(),
  salaryType: z.string().nullish(),
  /** "dd/mm/yyyy" */
  expirationDate: z.string().nullish(),
  contractType: z.string().nullish(),
  partTime: z.boolean().nullish(),
  fullTime: z.boolean().nullish(),
  jobDescription: z.string().nullish(),
});

const PERIODS: Record<string, Pay["period"]> = { "per annum": "year", "per month": "month", "per day": "day", "per hour": "hour" };

/** The whole ad from Reed's details call, with the pay period and closing date the search leaves out. */
const details: AdDetails = async (job, opts = {}) => {
  const key = opts.env?.[KEY_ENV]?.trim();
  if (!key) throw new SourceError(`Reed needs a free key. Get one at ${SIGNUP}, then set ${KEY_ENV} in your environment.`);
  const id = job.id.split(":").pop() ?? "";
  if (!/^\d+$/.test(id)) throw new SourceError(`"${job.id}" isn't a Reed job`);
  const auth = `Basic ${btoa(`${key}:`)}`;
  let raw: unknown;
  try {
    raw = await getJson(`${DETAILS}/${id}`, "Reed", opts, { authorization: auth });
  } catch (e) {
    if (e instanceof SourceError) throw new SourceError(redact(e.message, [key, auth]));
    throw new SourceError("couldn't reach Reed");
  }
  if (raw === null) return null;
  const d = ReedDetails.safeParse(raw);
  if (!d.success) throw new SourceError("Reed sent a job in a shape we don't recognise");
  if (d.data.jobId === 0 || !d.data.jobTitle) return null;
  const text = d.data.jobDescription ? htmlToText(d.data.jobDescription) : "";
  // Contract and hours aren't always in the ad's own words: added at the end, labelled.
  const hours = d.data.fullTime ? "full time" : d.data.partTime ? "part time" : "";
  const extra = [d.data.contractType ? `Contract type: ${d.data.contractType}` : "", hours ? `Hours: ${hours}` : ""].filter(Boolean).join("\n");
  const period = PERIODS[(d.data.salaryType ?? "").trim().toLowerCase()];
  const pay = payOf(d.data).map((p) => ({ ...p, ...(period ? { period } : {}) }));
  const closesAt = isoDate(d.data.expirationDate);
  const { partialText: _, ...rest } = job;
  return {
    ...rest,
    ...(text ? { description: extra ? `${text}\n\n${extra}` : text } : {}),
    ...(pay.length ? { pay } : {}),
    ...(closesAt ? { closesAt } : {}),
  };
};

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** The message with the key taken out, in case anything below us ever repeats it. */
function redact(message: string, secrets: string[]): string {
  let m = message;
  for (const s of secrets) if (s) m = m.split(s).join("[hidden]");
  return m;
}

async function search(query: SearchQuery, opts: SearchOptions = {}): Promise<SearchResult> {
  const key = opts.env?.[KEY_ENV]?.trim();
  if (!key) throw new SourceError(`Reed needs a free key. Get one at ${SIGNUP}, then set ${KEY_ENV} in your environment.`);
  const country = (query.country ?? COUNTRIES[0]!).trim().toLowerCase();
  if (!COUNTRIES.includes(country)) throw new SourceError(`Reed doesn't cover "${country}". Countries: ${COUNTRIES.join(", ")}`);
  const limit = Math.min(Math.max(1, Math.floor(query.limit ?? DEFAULT_LIMIT)), MAX_LIMIT);
  const perPage = Math.min(PAGE, limit);
  const pause = opts.pauseMs ?? PAUSE_MS;
  const what = "Reed";
  const auth = `Basic ${btoa(`${key}:`)}`;

  const getPage = async (skip: number, agenciesOnly = false) => {
    const params = new URLSearchParams();
    if (query.what.trim()) params.set("keywords", query.what.trim());
    // Reed searches 10 miles round the place unless told otherwise; we keep its default.
    if (query.where?.trim()) params.set("locationName", query.where.trim());
    params.set("resultsToTake", String(perPage));
    params.set("resultsToSkip", String(skip));
    if (agenciesOnly) params.set("postedByRecruitmentAgency", "true");
    let raw: unknown;
    try {
      raw = await getJson(`${API}?${params}`, what, opts, { authorization: auth });
    } catch (e) {
      if (e instanceof SourceError) throw new SourceError(redact(e.message, [key, auth]));
      throw new SourceError(`couldn't reach ${what}`);
    }
    if (raw === null) throw new SourceError(`${what} has no such search (404)`);
    const parsed = ReedPage.safeParse(raw);
    if (!parsed.success) throw new SourceError(`${what} sent jobs in a shape we don't recognise`);
    return parsed.data;
  };

  const jobs: Job[] = [];
  let total = 0;
  /** Entries read, ads or not: what tells us whether we stopped before the end. */
  let seen = 0;
  for (let page = 0; seen < limit; page++) {
    if (page > 0 && pause > 0) await sleep(pause);
    const got = await getPage(seen);
    if (page === 0) total = got.totalResults ?? 0;
    const list = got.results.slice(0, limit - seen);
    seen += list.length;
    for (const item of list) {
      const r = ReedJob.safeParse(item);
      const job = r.success ? toJob(r.data) : undefined;
      if (job) jobs.push(job);
    }
    if (got.results.length < perPage || seen >= total) break;
  }
  // The same search, agencies' ads only, in the same order: no more pages than were read above.
  const byId = new Map(jobs.map((j) => [j.id, j]));
  try {
    for (let skip = 0; jobs.length && skip < seen; skip += perPage) {
      if (pause > 0) await sleep(pause);
      const { results } = await getPage(skip, true);
      for (const item of results) {
        const job = byId.get(`reed:gb:${(item as { jobId?: unknown } | null)?.jobId}`);
        if (job) job.agency = true;
      }
      if (results.length < perPage) break;
    }
  } catch {
    // Who posted them is an extra: the jobs are still good without it.
  }
  return {
    source: "reed",
    query: { ...query, country },
    jobs,
    ...(total > seen ? { totalAds: total } : {}),
    fetchedAt: new Date().toISOString(),
  };
}

export const reed: SearchSource = {
  id: "reed",
  name: "Reed",
  covers: "UK jobs from employers and recruitment agencies",
  places: true,
  countries: COUNTRIES,
  keys: { env: [KEY_ENV], signup: SIGNUP },
  // Reed asks for no credit that we could find; we name it anyway, and each job links to its Reed page.
  credit: "Jobs by reed.co.uk (https://www.reed.co.uk)",
  // Reed filters by employer id, not name, so a name goes in as keywords.
  byCompany: true,
  search,
  details,
};
