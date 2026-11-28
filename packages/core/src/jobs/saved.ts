/**
 * Saving jobs to the store, so what's new can be told from what was seen
 * before, and nothing found is lost between runs.
 *
 * - An **ad** is one job ad at one source (its `Job.id`), kept with when it
 *   was first and last seen, and when it closed.
 * - A **role** is a company's job with one title, holding every ad for it:
 *   one per place and one per source (same.ts says when titles are one).
 * - Each search remembers which roles it has seen and since when, so "new"
 *   means new to that search, even if someone else's search met it first.
 *
 * Code only; the AI never decides what's stored.
 */
import type { Job } from "./job.ts";
import { type CompanySighting, recordCompany } from "./companies.ts";
import { findNearMisses, roleTitleKey, rootRole } from "./same.ts";
import type { Store } from "./store.ts";

/**
 * Only what telling jobs apart and "seen before" need: for sources whose
 * terms don't allow keeping ads (Arbeitnow: "transitory viewing"; levels.fyi:
 * no compiling). No ad text, pay or notes; the link leads back to the ad.
 */
export function minimalJob(j: Job): Job {
  return {
    id: j.id,
    source: j.source,
    board: j.board,
    company: j.company,
    title: j.title,
    locations: j.locations,
    ...(j.remote ? { remote: true as const } : {}),
    url: j.url,
    ...(j.postedAt ? { postedAt: j.postedAt } : {}),
    ...(j.updatedAt ? { updatedAt: j.updatedAt } : {}),
    pay: [],
  };
}

export interface SaveOptions {
  /** ISO 8601, the same for every job in one run. */
  seenAt: string;
  /** What each job says about its company (`companySighting`). */
  sighting: (job: Job) => CompanySighting;
  /** Keep only what dedup needs for this job (`minimalJob`). */
  minimal?: (job: Job) => boolean;
  /**
   * Set when these jobs are a company's whole board, read to the end: its
   * ads not among them have closed. Never for a search, which shows a slice.
   */
  wholeBoard?: { source: string; board: string };
  /** The search this run is for, whose "new" it updates. */
  search?: { person: string; search: string };
}

export interface SavedJob {
  roleId: number;
  companyId: number;
  /** The ad wasn't in the store before. */
  newAd: boolean;
  /** The search hadn't seen this role before (only with a search). */
  newToSearch: boolean;
}

export interface SaveResult {
  byJob: Map<string, SavedJob>;
  counts: {
    ads: number;
    newAds: number;
    /** Seen closed before, listed again now. */
    reopened: number;
    /** Ads on a whole board read now that weren't on it any more. */
    closed: number;
    newCompanies: number;
    newRoles: number;
    /** Roles this search hadn't seen (only with a search). */
    newToSearch: number;
    /** New pairs of roles that may be one job, for the agent to settle. */
    maybeSame: number;
  };
}

export function saveJobs(store: Store, jobs: Job[], o: SaveOptions): SaveResult {
  const db = store.db;
  const counts: SaveResult["counts"] = { ads: 0, newAds: 0, reopened: 0, closed: 0, newCompanies: 0, newRoles: 0, newToSearch: 0, maybeSame: 0 };
  const byJob = new Map<string, SavedJob>();
  return store.tx(() => {
    for (const job of jobs) {
      if (byJob.has(job.id)) continue;
      const kept = o.minimal?.(job) ? minimalJob(job) : job;
      const { company, created } = recordCompany(store, o.sighting(job));
      if (created) counts.newCompanies++;

      const key = roleTitleKey(job.title, job.locations) || job.title.trim().toLowerCase();
      const found = db.prepare("SELECT id FROM roles WHERE company_id = ? AND title_key = ?").get(company.id, key) as { id: number } | undefined;
      let role: { id: number };
      let createdRole = false;
      if (!found) {
        role = db.prepare("INSERT INTO roles (company_id, title, title_key, first_seen, last_seen) VALUES (?, ?, ?, ?, ?) RETURNING id").get(company.id, job.title.trim(), key, o.seenAt, o.seenAt) as { id: number };
        counts.newRoles++;
        createdRole = true;
      } else {
        // A title merged into another role (the agent said they're one job) lands there.
        role = { id: rootRole(store, found.id) };
        db.prepare("UPDATE roles SET last_seen = max(last_seen, ?), first_seen = min(first_seen, ?) WHERE id = ?").run(o.seenAt, o.seenAt, role.id);
      }

      const before = db.prepare("SELECT closed_at FROM ads WHERE id = ?").get(job.id) as { closed_at: string | null } | undefined;
      const data = JSON.stringify(kept);
      if (!before) {
        db.prepare("INSERT INTO ads (id, role_id, source, board, url, data, first_seen, last_seen) VALUES (?, ?, ?, ?, ?, ?, ?, ?)").run(job.id, role.id, job.source, job.board, job.url, data, o.seenAt, o.seenAt);
        counts.newAds++;
      } else {
        if (before.closed_at) counts.reopened++;
        db.prepare("UPDATE ads SET role_id = ?, url = ?, data = ?, last_seen = max(last_seen, ?), closed_at = NULL WHERE id = ?").run(role.id, job.url, data, o.seenAt, job.id);
      }
      counts.ads++;
      if (createdRole) counts.maybeSame += findNearMisses(store, role.id, company.id, key, job.source, job.board, o.seenAt);

      let newToSearch = false;
      if (o.search) {
        const r = db.prepare("INSERT OR IGNORE INTO search_roles (person, search, role_id, first_seen) VALUES (?, ?, ?, ?)").run(o.search.person, o.search.search, role.id, o.seenAt);
        newToSearch = Number(r.changes) > 0;
        if (newToSearch) counts.newToSearch++;
      }
      byJob.set(job.id, { roleId: role.id, companyId: company.id, newAd: !before, newToSearch });
    }
    if (o.wholeBoard) {
      const r = db
        .prepare("UPDATE ads SET closed_at = ? WHERE source = ? AND board = ? AND closed_at IS NULL AND last_seen < ?")
        .run(o.seenAt, o.wholeBoard.source, o.wholeBoard.board, o.seenAt);
      counts.closed = Number(r.changes);
    }
    return { byJob, counts };
  });
}

/** One role a search has seen, with its ads. */
export interface SearchRole {
  roleId: number;
  companyId: number;
  /** When this search first saw it. */
  firstSeen: string;
  /** The ads as saved, still open unless asked for closed ones too. */
  jobs: Job[];
}

export interface ListOptions {
  /** ISO 8601: only roles the search first saw at or after this. */
  since?: string;
  source?: string;
  /** Also roles whose ads have all closed. */
  closed?: boolean;
}

/** The roles a search has seen, newest to it first. */
export function searchRoles(store: Store, person: string, search: string, o: ListOptions = {}): SearchRole[] {
  const rows = store.db
    .prepare(
      `SELECT sr.role_id, sr.first_seen, r.company_id, a.data, a.closed_at
         FROM search_roles sr
         JOIN roles r ON r.id = sr.role_id
         JOIN ads a ON a.role_id = sr.role_id
        WHERE sr.person = ? AND sr.search = ? AND sr.first_seen >= ?
          AND (? IS NULL OR a.source = ?)
          AND (? OR a.closed_at IS NULL)
        ORDER BY sr.first_seen DESC, sr.role_id, a.first_seen DESC`,
    )
    .all(person, search, o.since ?? "", o.source ?? null, o.source ?? null, o.closed ? 1 : 0) as { role_id: number; first_seen: string; company_id: number; data: string; closed_at: string | null }[];
  const out = new Map<number, SearchRole>();
  for (const r of rows) {
    const role = out.get(r.role_id) ?? { roleId: r.role_id, companyId: r.company_id, firstSeen: r.first_seen, jobs: [] };
    role.jobs.push(JSON.parse(r.data) as Job);
    out.set(r.role_id, role);
  }
  return [...out.values()];
}

/** How much a company is hiring, from what's been saved. */
export interface CompanyHiring {
  companyId: number;
  /** Jobs (roles) with at least one open ad. */
  openJobs: number;
  /** Jobs whose ads have all closed. */
  closedJobs: number;
  /** Where its open ads are: "greenhouse", "reed"… */
  sources: string[];
}

/** For every company with saved jobs (or the ones asked for), how many are open and where. */
export function companyHiring(store: Store, companyIds?: number[]): Map<number, CompanyHiring> {
  const rows = store.db
    .prepare(
      `SELECT r.company_id, r.id AS role_id, a.source, a.closed_at
         FROM roles r JOIN ads a ON a.role_id = r.id
        WHERE r.merged_into IS NULL`,
    )
    .all() as { company_id: number; role_id: number; source: string; closed_at: string | null }[];
  const want = companyIds ? new Set(companyIds) : undefined;
  const byCompany = new Map<number, { open: Set<number>; all: Set<number>; sources: Set<string> }>();
  for (const r of rows) {
    if (want && !want.has(r.company_id)) continue;
    const c = byCompany.get(r.company_id) ?? { open: new Set<number>(), all: new Set<number>(), sources: new Set<string>() };
    c.all.add(r.role_id);
    if (!r.closed_at) {
      c.open.add(r.role_id);
      c.sources.add(r.source);
    }
    byCompany.set(r.company_id, c);
  }
  const out = new Map<number, CompanyHiring>();
  for (const [id, c] of byCompany) out.set(id, { companyId: id, openJobs: c.open.size, closedJobs: c.all.size - c.open.size, sources: [...c.sources].sort() });
  return out;
}

/** One of a company's jobs, as saved. */
export interface CompanyJob {
  roleId: number;
  title: string;
  firstSeen: string;
  lastSeen: string;
  /** Set when every ad has closed: the latest closing date. */
  closedAt?: string;
  ads: { source: string; url: string; locations: string[]; closedAt?: string }[];
}

/** A company's saved jobs, open first, newest first. */
export function companyJobs(store: Store, companyId: number, o: { closed?: boolean } = {}): CompanyJob[] {
  const rows = store.db
    .prepare(
      `SELECT r.id, r.title, r.first_seen, r.last_seen, a.source, a.url, a.data, a.closed_at
         FROM roles r JOIN ads a ON a.role_id = r.id
        WHERE r.company_id = ? AND r.merged_into IS NULL
        ORDER BY r.first_seen DESC, r.id, a.first_seen`,
    )
    .all(companyId) as { id: number; title: string; first_seen: string; last_seen: string; source: string; url: string; data: string; closed_at: string | null }[];
  const jobs = new Map<number, CompanyJob>();
  for (const r of rows) {
    const j = jobs.get(r.id) ?? { roleId: r.id, title: r.title, firstSeen: r.first_seen, lastSeen: r.last_seen, ads: [] };
    j.ads.push({ source: r.source, url: r.url, locations: (JSON.parse(r.data) as Job).locations, ...(r.closed_at ? { closedAt: r.closed_at } : {}) });
    jobs.set(r.id, j);
  }
  const list = [...jobs.values()].map((j) => {
    const closed = j.ads.every((a) => a.closedAt);
    return closed ? { ...j, closedAt: j.ads.map((a) => a.closedAt!).sort().at(-1)! } : j;
  });
  return list.filter((j) => o.closed || !j.closedAt).sort((a, b) => Number(!!a.closedAt) - Number(!!b.closedAt));
}
