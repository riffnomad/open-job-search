/**
 * Company profiles: every company discovery meets gets one, the first time,
 * and it fills in as more sources mention it. Shared by everyone in the
 * workspace (public facts only; what a person thinks of a company stays in
 * their search).
 *
 * Telling companies apart, strongest evidence first:
 * 1. Keys that name one company for sure: its board at a hiring system
 *    (`greenhouse:acme`) and its page at a source (`linkedin:acme`).
 * 2. Its name, tidied: case, accents, "&", punctuation, and legal endings
 *    (Ltd, plc, Inc, GmbH…) don't count.
 * A name match is refused when the two disagree on a key of the same kind
 * (two different Greenhouse boards are two companies, whatever their names).
 * Code only, no AI: a wrong merge hides a company's jobs behind another's.
 */
import type { Job } from "./job.ts";
import type { Store } from "./store.ts";

/** Endings that say what kind of company it is, not which. Dropped from the end of a name, repeatedly. */
const LEGAL_ENDINGS = new Set([
  "ltd", "limited", "plc", "llp", "llc", "lp", "inc", "incorporated", "corp", "corporation", "co", "company",
  "gmbh", "ag", "kg", "se", "sa", "sas", "sarl", "srl", "spa", "bv", "nv", "ab", "as", "asa", "oy", "aps", "pty", "pte", "kk",
]);

/** A company name tidied for matching: "The Acme Company, Ltd." and "acme" give the same key. Empty when nothing is left. */
export function companyNameKey(name: string): string {
  const words = name
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/\b([a-z])\.(?=[a-z]\.)/g, "$1") // "S.A." → "SA."
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .split(" ")
    .filter(Boolean);
  if (words[0] === "the" && words.length > 1) words.shift();
  while (words.length > 1 && LEGAL_ENDINGS.has(words[words.length - 1]!)) words.pop();
  return words.join(" ");
}

/** A short name for a company, for files and links: "acme-labs". */
export function slugOf(name: string): string {
  return companyNameKey(name).replace(/ /g, "-").slice(0, 60) || "company";
}

/** A key that names one company for sure. */
export interface CompanyKey {
  /** The source it's at: "greenhouse", "linkedin". */
  kind: string;
  value: string;
}

/** One time a source mentions a company. */
export interface CompanySighting {
  name: string;
  keys: CompanyKey[];
  logo?: string;
  /** ISO 8601. */
  seenAt: string;
}

/** The key in a company's page link, when it's a page we recognise. */
export function pageKey(url: string): CompanyKey | undefined {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return undefined;
  }
  const host = u.hostname.toLowerCase().replace(/^([a-z]{2,3}\.)?(www\.)?/, "");
  const m = /^\/company\/([^/?#]+)/i.exec(u.pathname);
  if (host === "linkedin.com" && m) return { kind: "linkedin", value: decodeURIComponent(m[1]!).toLowerCase() };
  return undefined;
}

/**
 * What a job says about its company. `boardSources` are the hiring systems,
 * where the board itself names the company ("greenhouse:acme"); on a job
 * board the board is only the part searched, so it says nothing.
 */
export function sightingOf(job: Job, boardSources: ReadonlySet<string>, seenAt: string): CompanySighting {
  const keys: CompanyKey[] = [];
  if (boardSources.has(job.source)) keys.push({ kind: job.source, value: job.board.toLowerCase() });
  const page = job.companyPage ? pageKey(job.companyPage) : undefined;
  if (page) keys.push(page);
  return { name: job.company, keys, ...(job.companyLogo ? { logo: job.companyLogo } : {}), seenAt };
}

export interface Company {
  id: number;
  slug: string;
  name: string;
  /** Every name it's been seen under, the first first. */
  names: string[];
  keys: CompanyKey[];
  logo?: string;
  firstSeen: string;
  lastSeen: string;
}

type Row = { id: number; slug: string; name: string; logo: string | null; first_seen: string; last_seen: string };

function load(store: Store, row: Row): Company {
  const names = (store.db.prepare("SELECT name FROM company_names WHERE company_id = ? ORDER BY rowid").all(row.id) as { name: string }[]).map((r) => r.name);
  const keys = (store.db.prepare("SELECT kind, value FROM company_keys WHERE company_id = ? ORDER BY kind, value").all(row.id) as unknown as CompanyKey[]).map((k) => ({ kind: k.kind, value: k.value }));
  return { id: row.id, slug: row.slug, name: row.name, names, keys, ...(row.logo ? { logo: row.logo } : {}), firstSeen: row.first_seen, lastSeen: row.last_seen };
}

export function getCompany(store: Store, id: number): Company | undefined {
  const row = store.db.prepare("SELECT * FROM companies WHERE id = ?").get(id) as Row | undefined;
  return row ? load(store, row) : undefined;
}

/** Companies whose name, a name they go by, or slug matches. */
export function findCompanies(store: Store, name: string): Company[] {
  const key = companyNameKey(name);
  const rows = store.db
    .prepare("SELECT DISTINCT c.* FROM companies c LEFT JOIN company_names n ON n.company_id = c.id WHERE n.name_key = ? OR c.slug = ? ORDER BY c.id")
    .all(key, name.trim().toLowerCase()) as Row[];
  return rows.map((r) => load(store, r));
}

export function allCompanies(store: Store): Company[] {
  return (store.db.prepare("SELECT * FROM companies ORDER BY name COLLATE NOCASE").all() as Row[]).map((r) => load(store, r));
}

function uniqueSlug(store: Store, name: string): string {
  const base = slugOf(name);
  const taken = (s: string) => store.db.prepare("SELECT 1 FROM companies WHERE slug = ?").get(s) !== undefined;
  if (!taken(base)) return base;
  for (let n = 2; ; n++) if (!taken(`${base}-${n}`)) return `${base}-${n}`;
}

export interface Recorded {
  company: Company;
  /** True when this sighting created the profile. */
  created: boolean;
}

/**
 * The company a source mentions: found by its keys, then its name, or
 * created. What the sighting adds (a name, a key, a logo, the date) is saved
 * to the profile. Call inside `store.tx` when recording many.
 */
export function recordCompany(store: Store, s: CompanySighting): Recorded {
  const db = store.db;
  const name = s.name.trim();
  const nameKey = companyNameKey(name);
  const keyOwner = (k: CompanyKey) => (db.prepare("SELECT company_id FROM company_keys WHERE kind = ? AND value = ?").get(k.kind, k.value) as { company_id: number } | undefined)?.company_id;

  // 1. A key that names a company for sure. The first one known wins; keys pointing elsewhere stay where they are.
  let id: number | undefined;
  for (const k of s.keys) if ((id = keyOwner(k)) !== undefined) break;

  // 2. The name, unless the company found has a different key of a kind we have.
  if (id === undefined && nameKey) {
    const candidates = db.prepare("SELECT DISTINCT company_id FROM company_names WHERE name_key = ? ORDER BY company_id").all(nameKey) as { company_id: number }[];
    for (const c of candidates) {
      const theirs = db.prepare("SELECT kind, value FROM company_keys WHERE company_id = ?").all(c.company_id) as unknown as CompanyKey[];
      const clash = s.keys.some((k) => theirs.some((t) => t.kind === k.kind && t.value !== k.value));
      if (!clash) {
        id = c.company_id;
        break;
      }
    }
  }

  let created = false;
  if (id === undefined) {
    const row = db
      .prepare("INSERT INTO companies (slug, name, logo, first_seen, last_seen) VALUES (?, ?, ?, ?, ?) RETURNING id")
      .get(uniqueSlug(store, name), name, s.logo ?? null, s.seenAt, s.seenAt) as { id: number };
    id = row.id;
    created = true;
  } else {
    db.prepare("UPDATE companies SET last_seen = max(last_seen, ?), first_seen = min(first_seen, ?), logo = coalesce(logo, ?) WHERE id = ?").run(s.seenAt, s.seenAt, s.logo ?? null, id);
  }
  db.prepare("INSERT OR IGNORE INTO company_names (company_id, name_key, name) VALUES (?, ?, ?)").run(id, nameKey, name);
  for (const k of s.keys) db.prepare("INSERT OR IGNORE INTO company_keys (kind, value, company_id) VALUES (?, ?, ?)").run(k.kind, k.value, id);
  return { company: getCompany(store, id)!, created };
}
