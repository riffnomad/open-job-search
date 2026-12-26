/**
 * The same job on several sources: one role, every ad kept.
 *
 * Code merges only what's clearly the same: one company (by identity, see
 * companies.ts) and one title once tidied (case, punctuation, "Sr." for
 * "Senior", "II" for "2", and a trailing place, way of working or gender
 * note like "- London", "(Remote)" or "(m/w/d)" dropped). Titles that are
 * close but not equal ("Senior Backend Engineer" and "Senior Software
 * Engineer, Backend") are never merged by code: they're kept as a pair for
 * the agent to settle once, and its answer is remembered. Merging two real
 * jobs into one would hide one of them, which is worse than showing a
 * duplicate.
 */
import type { Store } from "./store.ts";

/** Short forms in titles and what they stand for. */
const SHORT: Record<string, string> = { sr: "senior", snr: "senior", jr: "junior", jnr: "junior", mgr: "manager", eng: "engineer", engr: "engineer", ii: "2", iii: "3", iv: "4" };

/** Words a trailing part of a title can be made of and still say only where or how the job is, or who may apply. */
const WHERE_HOW = new Set(
  "remote hybrid onsite on site office in person flexible fully home based wfh first anywhere worldwide global uk gb us usa eu emea europe apac latam americas united kingdom states england scotland wales ireland north south east west and or m w d f x h all genders gender diverse".split(" "),
);

const STOP = new Set(["and", "of", "the", "for", "with", "in", "at", "to", "a", "an"]);

/** Words that say a level: two titles with different ones are different jobs. */
const LEVEL_WORDS = new Set(["intern", "graduate", "junior", "associate", "mid", "senior", "staff", "principal", "distinguished", "lead", "head", "director", "vp", "chief", "2", "3", "4", "5"]);

const words = (s: string): string[] =>
  s
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9+#]+/g, " ")
    .trim()
    .split(" ")
    .filter(Boolean);

/**
 * A title tidied for telling roles apart. `places` are the ad's locations:
 * a trailing part naming one of them ("- Leeds") is dropped too.
 */
export function roleTitleKey(title: string, places: string[] = []): string {
  const placeWords = new Set(places.flatMap(words));
  const onlyWhere = (part: string) => {
    const w = words(part);
    return w.length > 0 && w.every((x) => WHERE_HOW.has(x) || placeWords.has(x));
  };
  let t = title.trim();
  for (;;) {
    // "(Remote)", "[London]" at the end; or " - London", " – Remote, UK", " | Hybrid", ", London" after the last separator.
    const paren = /\s*[([]([^()[\]]*)[)\]]\s*$/.exec(t);
    if (paren && paren.index > 0 && onlyWhere(paren[1]!)) {
      t = t.slice(0, paren.index).trim();
      continue;
    }
    // Dashes and bars before commas: in "Payments - London" the part after the comma isn't only a place.
    const cut = [/\s+[-–—|]\s+([^-–—|]+)$/.exec(t), /,\s*([^,]+)$/.exec(t)].find((m) => m && m.index > 0 && onlyWhere(m[1]!));
    if (cut) {
      t = t.slice(0, cut.index).trim();
      continue;
    }
    break;
  }
  return words(t)
    .map((w) => SHORT[w] ?? w)
    .join(" ");
}

/**
 * Titles close enough that they might be one job, though not equal once
 * tidied: the same level words, and most other words shared (or one's words
 * all in the other's). Keys from roleTitleKey.
 */
export function closeTitles(a: string, b: string): boolean {
  if (a === b) return false;
  const wa = new Set(a.split(" ").filter((w) => w && !STOP.has(w)));
  const wb = new Set(b.split(" ").filter((w) => w && !STOP.has(w)));
  const la = [...wa].filter((w) => LEVEL_WORDS.has(w)).sort().join(" ");
  const lb = [...wb].filter((w) => LEVEL_WORDS.has(w)).sort().join(" ");
  if (la !== lb) return false;
  const shared = [...wa].filter((w) => wb.has(w)).length;
  if (shared === 0) return false;
  const union = new Set([...wa, ...wb]).size;
  const subset = shared === Math.min(wa.size, wb.size) && Math.abs(wa.size - wb.size) <= 2;
  return shared / union >= 0.6 || subset;
}

/** The role a role was merged into, following merges to the end. */
export function rootRole(store: Store, id: number): number {
  for (let at = id, i = 0; i < 50; i++) {
    const r = store.db.prepare("SELECT merged_into FROM roles WHERE id = ?").get(at) as { merged_into: number | null } | undefined;
    if (!r || r.merged_into == null) return at;
    at = r.merged_into;
  }
  return id;
}

/**
 * After a role is created: pair it with the company's other roles whose
 * titles are close and that have ads at another source or board (on one
 * board, two close titles are two real jobs: the company listed both).
 * Pairs already settled aren't asked again. Returns how many were added.
 */
export function findNearMisses(store: Store, roleId: number, companyId: number, titleKey: string, source: string, board: string, foundAt: string): number {
  const others = store.db
    .prepare(
      `SELECT r.id, r.title_key FROM roles r
        WHERE r.company_id = ? AND r.id <> ? AND r.merged_into IS NULL
          AND EXISTS (SELECT 1 FROM ads a WHERE a.role_id = r.id AND NOT (a.source = ? AND a.board = ?))`,
    )
    .all(companyId, roleId, source, board) as { id: number; title_key: string }[];
  let added = 0;
  for (const o of others) {
    if (!closeTitles(titleKey, o.title_key)) continue;
    const [a, b] = roleId < o.id ? [roleId, o.id] : [o.id, roleId];
    const r = store.db.prepare("INSERT OR IGNORE INTO role_pairs (a, b, found_at) VALUES (?, ?, ?)").run(a, b, foundAt);
    added += Number(r.changes);
  }
  return added;
}

/** Moves everything of `drop` into `keep`: its ads, the searches that saw it (keeping the earliest date), and future ads with its title. */
function mergeRoles(store: Store, keep: number, drop: number): void {
  const db = store.db;
  db.prepare("UPDATE ads SET role_id = ? WHERE role_id = ?").run(keep, drop);
  const seen = db.prepare("SELECT person, search, first_seen, told FROM search_roles WHERE role_id = ?").all(drop) as { person: string; search: string; first_seen: string; told: string | null }[];
  for (const s of seen) {
    db.prepare("INSERT INTO search_roles (person, search, role_id, first_seen) VALUES (?, ?, ?, ?) ON CONFLICT (person, search, role_id) DO UPDATE SET first_seen = min(first_seen, excluded.first_seen)").run(s.person, s.search, keep, s.first_seen);
    // What an employer told them goes along; where both have something, the kept job's stays and the rest is added.
    if (!s.told) continue;
    const kept = db.prepare("SELECT told FROM search_roles WHERE person = ? AND search = ? AND role_id = ?").get(s.person, s.search, keep) as { told: string | null };
    const both = [...(kept.told ? (JSON.parse(kept.told) as { about: string }[]) : [])];
    for (const t of JSON.parse(s.told) as { about: string }[]) if (!both.some((x) => x.about.toLowerCase() === t.about.toLowerCase())) both.push(t);
    db.prepare("UPDATE search_roles SET told = ? WHERE person = ? AND search = ? AND role_id = ?").run(JSON.stringify(both), s.person, s.search, keep);
  }
  db.prepare("DELETE FROM search_roles WHERE role_id = ?").run(drop);
  db.prepare("UPDATE roles SET merged_into = ? WHERE id = ? OR merged_into = ?").run(keep, drop, drop);
  db.prepare("UPDATE roles SET first_seen = min(first_seen, (SELECT first_seen FROM roles WHERE id = ?)), last_seen = max(last_seen, (SELECT last_seen FROM roles WHERE id = ?)) WHERE id = ?").run(drop, drop, keep);
  // Questions about the dropped role are now about the kept one, or moot.
  db.prepare("DELETE FROM role_pairs WHERE verdict IS NULL AND (a = ? OR b = ?)").run(drop, drop);
}

export type PairVerdict = "same" | "different";

export interface Settled {
  /** The role both now are (same), or undefined (different). */
  merged?: number;
  verdict: PairVerdict;
}

/**
 * Saves whether two roles are one job. "same" merges them into the older
 * one; "different" means they're never paired again. Both must be at one
 * company. `by` is who decided ("ai" or "person").
 */
export function settlePair(store: Store, x: number, y: number, verdict: PairVerdict, by: string, why: string | undefined, at: string): Settled {
  return store.tx(() => {
    const a0 = rootRole(store, x);
    const b0 = rootRole(store, y);
    const company = (id: number) => (store.db.prepare("SELECT company_id FROM roles WHERE id = ?").get(id) as { company_id: number } | undefined)?.company_id;
    const ca = company(a0);
    const cb = company(b0);
    if (ca === undefined || cb === undefined) throw new Error(`no job ${ca === undefined ? x : y} in the store`);
    if (a0 === b0) {
      if (verdict === "different") throw new Error(`${x} and ${y} are already one job`);
      return { merged: a0, verdict };
    }
    if (ca !== cb) throw new Error(`${x} and ${y} are at different companies, so they can't be one job`);
    const [a, b] = a0 < b0 ? [a0, b0] : [b0, a0];
    store.db
      .prepare("INSERT INTO role_pairs (a, b, found_at, verdict, by, why, decided_at) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT (a, b) DO UPDATE SET verdict = excluded.verdict, by = excluded.by, why = excluded.why, decided_at = excluded.decided_at")
      .run(a, b, at, verdict, by, why ?? null, at);
    if (verdict === "different") return { verdict };
    mergeRoles(store, a, b);
    return { merged: a, verdict };
  });
}

/** A role that may be the same job as another, for the agent to settle. */
export interface MaybeSame {
  roleId: number;
  title: string;
  company: string;
  /** Where its open ads are: "greenhouse", "reed"… */
  sources: string[];
  url?: string;
}

/** For each of these roles, the unsettled pairs it's in. */
export function maybeSameFor(store: Store, roleIds: number[]): Map<number, MaybeSame[]> {
  const out = new Map<number, MaybeSame[]>();
  const describe = (id: number): MaybeSame => {
    const r = store.db.prepare("SELECT r.title, c.name FROM roles r JOIN companies c ON c.id = r.company_id WHERE r.id = ?").get(id) as { title: string; name: string };
    const ads = store.db.prepare("SELECT source, url FROM ads WHERE role_id = ? AND closed_at IS NULL ORDER BY first_seen").all(id) as { source: string; url: string }[];
    return { roleId: id, title: r.title, company: r.name, sources: [...new Set(ads.map((a) => a.source))], ...(ads[0] ? { url: ads[0].url } : {}) };
  };
  for (const id of new Set(roleIds)) {
    const pairs = store.db.prepare("SELECT a, b FROM role_pairs WHERE verdict IS NULL AND (a = ? OR b = ?)").all(id, id) as { a: number; b: number }[];
    if (pairs.length) out.set(id, pairs.map((p) => describe(p.a === id ? p.b : p.a)));
  }
  return out;
}

/** Another source's open ad for a role. */
export interface AlsoOn {
  source: string;
  title: string;
  url: string;
}

/** For each role, its open ads other than these, as places it's also listed. */
export function alsoOnFor(store: Store, roleIds: number[], exceptAds: ReadonlySet<string>): Map<number, AlsoOn[]> {
  const out = new Map<number, AlsoOn[]>();
  for (const id of new Set(roleIds)) {
    const ads = store.db.prepare("SELECT id, source, url, data FROM ads WHERE role_id = ? AND closed_at IS NULL ORDER BY first_seen").all(id) as { id: string; source: string; url: string; data: string }[];
    const others = ads.filter((a) => !exceptAds.has(a.id)).map((a) => ({ source: a.source, title: (JSON.parse(a.data) as { title: string }).title, url: a.url }));
    if (others.length) out.set(id, others);
  }
  return out;
}
