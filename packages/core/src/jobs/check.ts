/**
 * Is a job still open? Checked for the few jobs that matter (saved, or
 * applied to), each through its own source's route, never by fetching a page
 * no source module reads:
 *
 * - a company's own board (a hiring system): read again; read to the end,
 *   an ad missing from it has closed (and the whole board is saved, so every
 *   other job on it is up to date too);
 * - a source with a details call (Reed, Workday, Dice, LinkedIn when it's
 *   switched on): one call per ad; "gone" means closed;
 * - anything else can't be checked: the person opens the link.
 *
 * A closing date that has passed is said as that, not as closed: some ads
 * stay open past it, and some close early. An ad's `last_seen` is the last
 * time a source showed it open, so a recent one isn't asked about again.
 *
 * Code only; no AI. Closing never ends an application: that's the person's word.
 */
import type { CompanySighting } from "./companies.ts";
import type { BoardResult, Job } from "./job.ts";
import { keepReadText, roleWithAds, type RoleAd, type RoleWithAds } from "./adtext.ts";
import { saveJobs } from "./saved.ts";
import type { AdDetails, BoardSource, SearchOptions } from "./source.ts";
import type { Store } from "./store.ts";

/** An ad seen open more recently than this isn't checked again unless asked. */
export const CHECK_AGAIN_HOURS = 20;
/** At most this many details calls per job: one job can have an ad per place. */
export const DETAILS_PER_ROLE = 3;

export interface AdCheck {
  adId: string;
  source: string;
  url: string;
  /** open: a source showed it now (or recently); closed: gone; unknown: no way to tell; failed: the source didn't answer. */
  result: "open" | "closed" | "unknown" | "failed";
  how: "board" | "details" | "recent" | "none";
  why?: string;
}

export type CheckOutcome = "open" | "closed" | "closing-date-passed" | "cant-check" | "failed";

export interface RoleCheck {
  roleId: number;
  title: string;
  company: string;
  outcome: CheckOutcome;
  /** The earliest closing date an open ad gives. */
  closesAt?: string;
  /** When every ad has closed: the latest closing. */
  closedAt?: string;
  /** The link to open: an open ad's, or the first ad's. */
  url?: string;
  ads: AdCheck[];
}

export interface CheckOptions extends SearchOptions {
  /** The hiring system for a source id, when it is one. */
  boardFor: (source: string) => BoardSource | undefined;
  /** The details call for a source, when it has one and may be used. */
  detailsFor: (source: string) => AdDetails | undefined;
  sighting: (job: Job, seenAt: string) => CompanySighting;
  now?: Date;
  /** Hours: ads seen open more recently aren't checked. 0 checks everything. */
  againAfterHours?: number;
}

type BoardRead = { result: BoardResult; whole: boolean } | { error: string };

/** Checks each role's open ads. One read per company board, however many jobs are on it. */
export async function checkRoles(store: Store, roleIds: number[], o: CheckOptions): Promise<RoleCheck[]> {
  const now = o.now ?? new Date();
  const at = now.toISOString();
  const today = at.slice(0, 10);
  const recentMs = (o.againAfterHours ?? CHECK_AGAIN_HOURS) * 3_600_000;
  const boards = new Map<string, Promise<BoardRead>>();
  const readBoard = (source: BoardSource, board: string): Promise<BoardRead> => {
    const key = `${source.id}:${board}`;
    let p = boards.get(key);
    if (!p) {
      p = source.fetchBoard(board, o).then(
        (result): BoardRead => {
          const whole = !result.totalAds;
          saveJobs(store, result.jobs, { seenAt: result.fetchedAt, sighting: (j) => o.sighting(j, result.fetchedAt), ...(whole ? { wholeBoard: { source: result.source, board: result.board } } : {}) });
          return { result, whole };
        },
        (e: Error): BoardRead => ({ error: e.message }),
      );
      boards.set(key, p);
    }
    return p;
  };

  // Which ads were open before anything is read: one board read can close another job's ad.
  const roles = new Map<number, { role: RoleWithAds; open: RoleAd[] }>();
  for (const id of roleIds) {
    const role = roleWithAds(store, id);
    if (role && !roles.has(role.roleId)) roles.set(role.roleId, { role, open: role.ads.filter((a) => !a.closedAt) });
  }
  const out: RoleCheck[] = [];
  for (const { role, open: before } of roles.values()) {
    const checks: AdCheck[] = [];
    let details = 0;
    for (const ad of before) {
      checks.push(await checkAd(store, ad, { ...o, readBoard, recentMs, now, at, canDetail: () => details < DETAILS_PER_ROLE, usedDetail: () => details++ }));
    }
    const after = roleWithAds(store, role.roleId)!;
    const open = after.ads.filter((a) => !a.closedAt);
    const closesAt = open.map((a) => a.job.closesAt).filter((d): d is string => !!d).sort()[0];
    let outcome: CheckOutcome;
    if (!open.length) outcome = "closed";
    else if (checks.some((c) => c.result === "open")) outcome = "open";
    else if (closesAt && closesAt < today) outcome = "closing-date-passed";
    else if (checks.some((c) => c.result === "failed")) outcome = "failed";
    else outcome = "cant-check";
    const openAd = checks.find((c) => c.result === "open");
    const url = openAd?.url ?? open[0]?.job.url ?? after.ads[0]?.job.url;
    out.push({
      roleId: role.roleId,
      title: role.title,
      company: role.company,
      outcome,
      ...(closesAt ? { closesAt } : {}),
      ...(!open.length && after.ads.length ? { closedAt: after.ads.map((a) => a.closedAt!).sort().at(-1)! } : {}),
      ...(url ? { url } : {}),
      ads: checks,
    });
  }
  return out;
}

interface AdRun extends CheckOptions {
  readBoard: (source: BoardSource, board: string) => Promise<BoardRead>;
  recentMs: number;
  now: Date;
  at: string;
  canDetail: () => boolean;
  usedDetail: () => void;
}

async function checkAd(store: Store, ad: RoleAd, o: AdRun): Promise<AdCheck> {
  const j = ad.job;
  const base = { adId: j.id, source: j.source, url: j.url };
  // Added by hand (track add): no source showed it, so there's nothing to ask.
  if (j.source === "self") return { ...base, result: "unknown", how: "none", why: "added by hand" };
  if (o.recentMs > 0 && o.now.getTime() - new Date(ad.lastSeen).getTime() < o.recentMs) return { ...base, result: "open", how: "recent" };

  const board = o.boardFor(j.source);
  let why: string | undefined;
  if (board) {
    const read = await o.readBoard(board, j.board);
    if ("error" in read) why = read.error;
    else if (read.result.jobs.some((x) => x.id === j.id)) return { ...base, result: "open", how: "board" };
    else if (read.whole) return { ...base, result: "closed", how: "board" };
    // Too big to read to the end: not on the part read says nothing. Its details call can tell.
  }

  const details = o.detailsFor(j.source);
  if (details && o.canDetail()) {
    o.usedDetail();
    try {
      const got = await details(j, o);
      if (got === null) {
        store.db.prepare("UPDATE ads SET closed_at = ? WHERE id = ? AND closed_at IS NULL").run(o.at, j.id);
        return { ...base, result: "closed", how: "details" };
      }
      const job: Job = { ...keepReadText(j, got), ...(got.description && !got.partialText ? { textReadAt: o.at } : {}) };
      store.db.prepare("UPDATE ads SET data = ?, last_seen = max(last_seen, ?) WHERE id = ?").run(JSON.stringify(job), o.at, j.id);
      return { ...base, result: "open", how: "details" };
    } catch (e) {
      return { ...base, result: "failed", how: "details", why: (e as Error).message };
    }
  }
  if (why) return { ...base, result: "failed", how: "board", why };
  return { ...base, result: "unknown", how: "none" };
}

/** The roles a search wants kept an eye on: the ones saved or applied to. */
export function watchedRoles(store: Store, person: string, search: string): number[] {
  return (store.db.prepare("SELECT role_id FROM search_roles WHERE person = ? AND search = ? AND state IN ('saved', 'applied') ORDER BY role_id").all(person, search) as { role_id: number }[]).map((r) => r.role_id);
}
