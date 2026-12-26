/**
 * A role's whole ad, for judging it. Ads differ: a company's own board has
 * the whole text, Reed's and Adzuna's searches send only its start, and
 * LinkedIn's, Workday's and Indeed's lists send none. Facts are read once per
 * role, from its fullest ad (the company's own board first).
 *
 * When no ad has the whole text, one ad is read in full with its source's
 * details call (Reed, Workday, LinkedIn): one call, for a role someone is
 * looking at closely, never for a whole search. An ad the details call says
 * is gone is marked closed. What was read is kept with the ad, so a later
 * search, which sends only the start again, doesn't lose it.
 */
import type { Job } from "./job.ts";
import type { AdDetails, SearchOptions } from "./source.ts";
import { rootRole } from "./same.ts";
import type { Store } from "./store.ts";

/** True when the ad's whole text is there, not only its start. */
export const hasFullText = (j: Job): boolean => !!j.description?.trim() && !j.partialText;

/** Don't ask a source for an ad's text again sooner than this (it may have had none). */
const READ_AGAIN_DAYS = 7;

export interface RoleAd {
  job: Job;
  firstSeen: string;
  lastSeen: string;
  closedAt?: string;
}

export interface RoleWithAds {
  roleId: number;
  companyId: number;
  company: string;
  title: string;
  firstSeen: string;
  lastSeen: string;
  /** Open ads first, then newest first seen. */
  ads: RoleAd[];
}

/** A role (or the one it was merged into) with every ad saved for it. */
export function roleWithAds(store: Store, roleId: number): RoleWithAds | undefined {
  const id = rootRole(store, roleId);
  const r = store.db
    .prepare("SELECT r.id, r.company_id, r.title, r.first_seen, r.last_seen, c.name FROM roles r JOIN companies c ON c.id = r.company_id WHERE r.id = ?")
    .get(id) as { id: number; company_id: number; title: string; first_seen: string; last_seen: string; name: string } | undefined;
  if (!r) return undefined;
  const ads = (
    store.db.prepare("SELECT data, first_seen, last_seen, closed_at FROM ads WHERE role_id = ? ORDER BY closed_at IS NOT NULL, first_seen DESC").all(id) as {
      data: string;
      first_seen: string;
      last_seen: string;
      closed_at: string | null;
    }[]
  ).map((a) => ({ job: JSON.parse(a.data) as Job, firstSeen: a.first_seen, lastSeen: a.last_seen, ...(a.closed_at ? { closedAt: a.closed_at } : {}) }));
  return { roleId: r.id, companyId: r.company_id, company: r.name, title: r.title, firstSeen: r.first_seen, lastSeen: r.last_seen, ads };
}

/**
 * The ad to read a role from: whole text first, then the company's own board,
 * then the longest text. Open ads only, unless all have closed.
 */
export function fullestAd(ads: RoleAd[], isOwnBoard: (source: string) => boolean): RoleAd | undefined {
  const open = ads.filter((a) => !a.closedAt);
  const pool = open.length ? open : ads;
  const score = (a: RoleAd) => [hasFullText(a.job) ? 1 : 0, isOwnBoard(a.job.source) ? 1 : 0, a.job.description?.length ?? 0];
  return [...pool].sort((a, b) => {
    const [x, y] = [score(a), score(b)];
    return y[0]! - x[0]! || y[1]! - x[1]! || y[2]! - x[2]!;
  })[0];
}

export interface FullAdOptions extends SearchOptions {
  /** The details call for a source, when it has one and may be used (LinkedIn only when switched on). */
  detailsFor: (source: string) => AdDetails | undefined;
  isOwnBoard: (source: string) => boolean;
  now?: Date;
}

export interface FullAd {
  role: RoleWithAds;
  /** The ad to read, or undefined when the role has no ads. */
  ad?: RoleAd;
  /** Whether that ad's whole text is there. */
  full: boolean;
  /** Set when a details call was made: which ad, and what came of it. */
  read?: { adId: string; result: "read" | "no text" | "gone" | "failed"; why?: string };
}

/**
 * A role's fullest ad, read in full with one details call when no ad has the
 * whole text yet. Saves what was read with the ad.
 */
export async function readFullAd(store: Store, roleId: number, o: FullAdOptions): Promise<FullAd | undefined> {
  const role = roleWithAds(store, roleId);
  if (!role) return undefined;
  let ad = fullestAd(role.ads, o.isOwnBoard);
  if (!ad || hasFullText(ad.job)) return { role, ...(ad ? { ad } : {}), full: !!ad };

  const now = o.now ?? new Date();
  const recent = (j: Job) => !!j.textReadAt && now.getTime() - new Date(j.textReadAt).getTime() < READ_AGAIN_DAYS * 86_400_000;
  // The company's own board first, then the ad already chosen, then the rest.
  const candidates = role.ads
    .filter((a) => !a.closedAt && o.detailsFor(a.job.source) && !recent(a.job))
    .sort((a, b) => Number(o.isOwnBoard(b.job.source)) - Number(o.isOwnBoard(a.job.source)) || Number(b === ad) - Number(a === ad));
  const first = candidates[0];
  if (!first) return { role, ad, full: false };

  const at = now.toISOString();
  let read: NonNullable<FullAd["read"]>;
  try {
    const got = await o.detailsFor(first.job.source)!(first.job, o);
    if (got === null) {
      store.db.prepare("UPDATE ads SET closed_at = ? WHERE id = ? AND closed_at IS NULL").run(at, first.job.id);
      first.closedAt = at;
      read = { adId: first.job.id, result: "gone" };
    } else {
      const job: Job = { ...got, textReadAt: at };
      store.db.prepare("UPDATE ads SET data = ? WHERE id = ?").run(JSON.stringify(job), job.id);
      first.job = job;
      read = { adId: job.id, result: hasFullText(job) ? "read" : "no text" };
    }
  } catch (e) {
    // Remembered, so a source that's down or refusing isn't asked again at once.
    const job: Job = { ...first.job, textReadAt: at };
    store.db.prepare("UPDATE ads SET data = ? WHERE id = ?").run(JSON.stringify(job), job.id);
    read = { adId: first.job.id, result: "failed", why: (e as Error).message };
  }
  ad = fullestAd(role.ads, o.isOwnBoard);
  return { role, ...(ad ? { ad } : {}), full: !!ad && hasFullText(ad.job), read };
}

/**
 * The ad as saved again by a later fetch, keeping the whole text read before
 * when the fetch sends only its start (or none).
 */
export function keepReadText(saved: Job | undefined, found: Job): Job {
  // Who posted it is asked separately, and that can fail one time and not the next.
  const fresh: Job = saved?.agency && !found.agency ? { ...found, agency: true } : found;
  if (!saved?.textReadAt || hasFullText(fresh) || !hasFullText(saved)) return fresh;
  const { partialText: _, ...rest } = fresh;
  return {
    ...rest,
    description: saved.description!,
    textReadAt: saved.textReadAt,
    ...(saved.textFrom ? { textFrom: saved.textFrom } : {}),
    ...(saved.closesAt && !fresh.closesAt ? { closesAt: saved.closesAt } : {}),
    // The details call's pay has its period; a search's often doesn't.
    ...(saved.pay.length && saved.pay.every((p) => p.period) && !fresh.pay.every((p) => p.period) ? { pay: saved.pay } : {}),
  };
}
