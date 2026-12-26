/**
 * What a search does with the jobs it has found: which still need reading or
 * judging (`jobs todo`), how each stands now (`jobs list`), and the person's
 * own calls on them (`jobs save`, `jobs dismiss`, `jobs restore`).
 *
 * A dismissal takes a reason from a short list, each tied to the preferences
 * it could mean. One dismissal only hides the job. When the same reason comes
 * up again and again, the list suggests looking at that preference, and the
 * person decides: nothing is learned quietly. "The judgment was wrong" is
 * kept apart: it says the band was wrong, not what they want.
 *
 * Code only: nothing here asks an AI.
 */
import { type AgencyAd, postedByAgency, saysClosed } from "./agency.ts";
import type { Preferences } from "../preferences.ts";
import { briefHash } from "../profile/brief.ts";
import { fullestAd, hasFullText, roleWithAds } from "./adtext.ts";
import { type BoardSays, boardSays, withBoardPay } from "./boardsays.ts";
import { adAge, combine, type Evaluation } from "./combine.ts";
import type { AdPay } from "./facts.ts";
import type { SearchFit } from "./fit.ts";
import { factsAreCurrent, savedFacts } from "./rolefacts.ts";
import { factsHash, fitNow, fitState, prefsHash, savedFit, type FitState } from "./searchfit.ts";
import { SourceError } from "./source.ts";
import { allTold, type Told, toldHash, withTold } from "./told.ts";
import type { Store } from "./store.ts";

export const ROLE_STATES = ["new", "seen", "saved", "dismissed", "applied"] as const;
export type RoleState = (typeof ROLE_STATES)[number];

/** Why a job was dismissed, and the preferences each reason could point at. */
export const DISMISS_REASONS = {
  place: { says: "the place is wrong", prefs: ["locations", "commute", "relocate"] },
  "work-mode": { says: "remote, hybrid or office days don't suit", prefs: ["workMode", "officeDays"] },
  pay: { says: "the pay is too low", prefs: ["salary"] },
  "too-junior": { says: "too junior", prefs: ["seniority"] },
  "too-senior": { says: "too senior", prefs: ["seniority"] },
  company: { says: "the company or industry", prefs: ["companies", "industries", "dealBreakers"] },
  contract: { says: "the contract or hours", prefs: ["jobTypes", "hours"] },
  skills: { says: "not their kind of work", prefs: ["titles"] },
  judgment: { says: "the judgment was wrong (the band, not what they want)", prefs: [] },
  other: { says: "something else", prefs: [] },
} as const satisfies Record<string, { says: string; prefs: string[] }>;
export type DismissReason = keyof typeof DISMISS_REASONS;
export const DISMISS_REASON_IDS = Object.keys(DISMISS_REASONS) as DismissReason[];

/** Starting number: dismissals for one reason before the list suggests looking at that preference. */
export const NUDGE_AFTER = 3;

export interface RoleStateRow {
  state: RoleState;
  reason?: DismissReason;
  why?: string;
  by?: string;
  at?: string;
  /** The band it had when the state was set. */
  band?: Evaluation["band"];
}

type StateDbRow = { role_id: number; state: RoleState; state_reason: string | null; state_why: string | null; state_by: string | null; state_at: string | null; state_band: string | null };
const fromRow = (r: StateDbRow): RoleStateRow => ({
  state: r.state,
  ...(r.state_reason ? { reason: r.state_reason as DismissReason } : {}),
  ...(r.state_why ? { why: r.state_why } : {}),
  ...(r.state_by ? { by: r.state_by } : {}),
  ...(r.state_at ? { at: r.state_at } : {}),
  ...(r.state_band ? { band: r.state_band as Evaluation["band"] } : {}),
});

/** Each role's state for a search. */
export function roleStates(store: Store, person: string, search: string): Map<number, RoleStateRow> {
  const rows = store.db.prepare("SELECT role_id, state, state_reason, state_why, state_by, state_at, state_band FROM search_roles WHERE person = ? AND search = ?").all(person, search) as StateDbRow[];
  return new Map(rows.map((r) => [r.role_id, fromRow(r)]));
}

/**
 * Sets the person's call on a role for one search. Restoring (state "seen")
 * clears the reason. Throws when the search hasn't seen the role.
 */
export function setRoleState(
  store: Store,
  s: { person: string; search: string; roleId: number; state: "saved" | "dismissed" | "seen" | "applied"; reason?: DismissReason; why?: string; by: "person" | "agent"; band?: Evaluation["band"]; now?: Date },
): RoleStateRow {
  if (s.state === "dismissed" && s.reason && !DISMISS_REASONS[s.reason]) throw new SourceError(`"${s.reason}" isn't a reason. Reasons: ${DISMISS_REASON_IDS.join(", ")}`);
  const at = (s.now ?? new Date()).toISOString();
  const restoring = s.state === "seen";
  const r = store.db
    .prepare("UPDATE search_roles SET state = ?, state_reason = ?, state_why = ?, state_by = ?, state_at = ?, state_band = ? WHERE person = ? AND search = ? AND role_id = ?")
    .run(s.state, restoring ? null : (s.reason ?? null), restoring ? null : (s.why?.trim() || null), s.by, at, restoring ? null : (s.band ?? null), s.person, s.search, s.roleId);
  if (!Number(r.changes)) throw new SourceError(`job ${s.roleId} isn't one this search has found (jobs list --json gives each job's roleId)`);
  return { state: s.state, ...(s.reason && !restoring ? { reason: s.reason } : {}), ...(s.why?.trim() && !restoring ? { why: s.why.trim() } : {}), by: s.by, at, ...(s.band && !restoring ? { band: s.band } : {}) };
}

/** Roles shown to the person stop being new. Only "new" changes: saved and dismissed stay. */
export function markSeen(store: Store, person: string, search: string, roleIds: number[], now: Date = new Date()): void {
  if (!roleIds.length) return;
  const stmt = store.db.prepare("UPDATE search_roles SET state = 'seen', state_at = ? WHERE person = ? AND search = ? AND role_id = ? AND state = 'new'");
  const at = now.toISOString();
  store.tx(() => {
    for (const id of roleIds) stmt.run(at, person, search, id);
  });
}

export interface Nudge {
  reason: DismissReason;
  says: string;
  /** Dismissals for this reason since it was last answered. */
  count: number;
  /** The preferences it could mean. */
  prefs: readonly string[];
  roles: { roleId: number; title: string; company: string; why?: string }[];
}

/**
 * Reasons given at least NUDGE_AFTER times since the person last answered a
 * suggestion for them: worth asking whether a preference should change.
 * Never for "judgment" or "other", which say nothing about a preference.
 */
export function dismissNudges(store: Store, person: string, search: string, min = NUDGE_AFTER): Nudge[] {
  const rows = store.db
    .prepare(
      `SELECT sr.role_id, sr.state_reason, sr.state_why, r.title, c.name AS company
         FROM search_roles sr
         JOIN roles r ON r.id = sr.role_id
         JOIN companies c ON c.id = r.company_id
         LEFT JOIN dismiss_nudges n ON n.person = sr.person AND n.search = sr.search AND n.reason = sr.state_reason
        WHERE sr.person = ? AND sr.search = ? AND sr.state = 'dismissed' AND sr.state_reason IS NOT NULL
          AND (n.at IS NULL OR sr.state_at > n.at)
        ORDER BY sr.state_at DESC`,
    )
    .all(person, search) as { role_id: number; state_reason: DismissReason; state_why: string | null; title: string; company: string }[];
  const by = new Map<DismissReason, Nudge>();
  for (const r of rows) {
    const reason = DISMISS_REASONS[r.state_reason];
    if (!reason || !reason.prefs.length) continue;
    const n = by.get(r.state_reason) ?? { reason: r.state_reason, says: reason.says, count: 0, prefs: reason.prefs, roles: [] };
    n.count++;
    n.roles.push({ roleId: r.role_id, title: r.title, company: r.company, ...(r.state_why ? { why: r.state_why } : {}) });
    by.set(r.state_reason, n);
  }
  return [...by.values()].filter((n) => n.count >= min).sort((a, b) => b.count - a.count);
}

/** The person's answer to a suggestion: they changed the preference, or kept it. Asked again only after NUDGE_AFTER more. */
export function answerNudge(store: Store, s: { person: string; search: string; reason: DismissReason; answer: "changed" | "kept"; now?: Date }): void {
  if (!DISMISS_REASONS[s.reason]) throw new SourceError(`"${s.reason}" isn't a reason. Reasons: ${DISMISS_REASON_IDS.join(", ")}`);
  store.db
    .prepare("INSERT INTO dismiss_nudges (person, search, reason, answer, at) VALUES (?, ?, ?, ?, ?) ON CONFLICT (person, search, reason) DO UPDATE SET answer = excluded.answer, at = excluded.at")
    .run(s.person, s.search, s.reason, s.answer, (s.now ?? new Date()).toISOString());
}

/** How one role stands for a search now: its state, whether it's been read and judged, and its band. */
export interface RoleView {
  roleId: number;
  title: string;
  company: string;
  companyId: number;
  /** When this search first saw it. */
  firstSeen: string;
  age: { days: number; stale: boolean };
  /** At least one ad still open. */
  open: boolean;
  /** When every ad has closed: the latest closing. */
  closedAt?: string;
  /** The earliest closing date an open ad gives (ISO date). */
  closesAt?: string;
  /** The last time a source showed one of its ads open. */
  lastSeen: string;
  state: RoleStateRow;
  /** Facts read from the ad as it is now (current), from an older ad (stale), or never. */
  facts: "none" | "stale" | "current";
  /** The fit's state; "none" too when the facts aren't current (it's judged from them). */
  fit: FitState["state"];
  fitWhy: string[];
  newPriorities: string[];
  /** The ad the role is read from has its whole text. */
  fullText: boolean;
  /** The place and pay its job boards give. */
  board: BoardSays;
  /** The pay the employer told them, or as read from the ad when its facts are current and it gives one; the board's is in `board`. */
  pay?: AdPay;
  /** Set when a recruitment agency posted it, or likely did. */
  agency?: AgencyAd;
  /** The open ad's own words saying it has closed. */
  saysClosed?: string;
  /** Added by hand for an application made outside ojs (`track add`), with no ad text to read. */
  handAdded: boolean;
  /** What the employer told them about it. */
  told: Told[];
  /** The saved fit as it stands today, and what it makes, when there's a fit that isn't stale. */
  current?: { fit: SearchFit; evaluation: Evaluation };
  /** The band saved with a fit that's now stale: shown as a hint, never sorted on. */
  oldBand?: Evaluation["band"];
}

/**
 * Jobs still new to the search (found since the person last looked: shown
 * jobs stop being new), open ones only, with how many are strong or good.
 * "6 new since you last looked (2 strong)".
 */
export function newSinceLooked(views: Iterable<RoleView>): { count: number; strong: number; good: number; say: string } {
  let count = 0;
  let strong = 0;
  let good = 0;
  for (const v of views) {
    if (v.state.state !== "new" || !v.open) continue;
    count++;
    const e = v.current?.evaluation;
    if (e?.status === "listed" && e.band === "strong") strong++;
    if (e?.status === "listed" && e.band === "good") good++;
  }
  const bands = [strong && `${strong} strong`, good && `${good} good`].filter(Boolean).join(", ");
  return { count, strong, good, say: `${count} new${bands ? ` (${bands})` : ""}` };
}

export interface ViewOptions {
  person: string;
  search: string;
  brief: string;
  preferences: Preferences;
  isOwnBoard: (source: string) => boolean;
  /** Whether a title is a job this search asks for, at that level (judging.ts, askedIn). */
  asked: (title: string) => boolean;
  /** Only these roles; otherwise every role the search has seen. */
  roleIds?: number[];
  now?: Date;
}

/**
 * How each of a search's roles stands, from what's saved: no fetching and no
 * AI. A fit is recombined with today's preferences (priority order, pay), as
 * `jobs fit` does.
 */
export function roleViews(store: Store, o: ViewOptions): Map<number, RoleView> {
  const states = roleStates(store, o.person, o.search);
  const firstSeen = new Map(
    (store.db.prepare("SELECT role_id, first_seen FROM search_roles WHERE person = ? AND search = ?").all(o.person, o.search) as { role_id: number; first_seen: string }[]).map((r) => [r.role_id, r.first_seen]),
  );
  const hashes = { profile: briefHash(o.brief), prefs: prefsHash(o.preferences) };
  const allSaid = allTold(store, o);
  const out = new Map<number, RoleView>();
  for (const id of o.roleIds ?? [...states.keys()]) {
    const state = states.get(id);
    const seen = firstSeen.get(id);
    if (!state || !seen) continue;
    const role = roleWithAds(store, id);
    if (!role || !role.ads.length) continue;
    const ad = fullestAd(role.ads, o.isOwnBoard);
    const text = ad?.job.description?.trim() ?? "";
    const open = role.ads.some((a) => !a.closedAt);
    const closesAt = role.ads.filter((a) => !a.closedAt).map((a) => a.job.closesAt).filter((d): d is string => !!d).sort()[0];
    const lastSeen = role.ads.map((a) => a.lastSeen).sort().at(-1)!;
    const facts = savedFacts(store, role.roleId);
    const told = allSaid.get(role.roleId) ?? [];
    const board = withTold(boardSays(role.ads), told);
    const factsState = !facts ? "none" : factsAreCurrent(facts, text) ? "current" : "stale";
    const saved = savedFit(store, o.person, o.search, id) ?? (role.roleId !== id ? savedFit(store, o.person, o.search, role.roleId) : undefined);
    let fit: FitState = { state: "none", why: [], newPriorities: [] };
    let current: RoleView["current"];
    if (factsState === "current" && facts) {
      fit = fitState(saved, { facts: factsHash(facts), told: toldHash(told, o.preferences.salary), ...hashes, places: board.places }, o.preferences);
      if (saved && fit.state !== "stale") {
        const all = withBoardPay(facts.facts, board);
        const f = fitNow(saved.fit, all, o.preferences);
        current = { fit: f, evaluation: combine({ facts: all, fit: f, preferences: o.preferences, fullText: !!ad && hasFullText(ad.job), asked: o.asked(role.title) }) };
      }
    } else if (saved) fit = { state: "stale", why: [factsState === "stale" ? "the job's facts have changed" : "the job's facts are missing"], newPriorities: [] };
    const pay = withBoardPay(factsState === "current" && facts ? facts.facts : { requirements: [], notes: [] }, { places: [], ...(board.told ? { told: board.told } : {}) }).pay?.value;
    const agency = postedByAgency(role.company, role.ads, o.isOwnBoard);
    const closed = open ? saysClosed(text) : undefined;
    out.set(id, {
      roleId: id,
      title: role.title,
      company: role.company,
      companyId: role.companyId,
      firstSeen: seen,
      age: adAge(seen, o.now),
      open,
      ...(open ? {} : { closedAt: role.ads.map((a) => a.closedAt!).sort().at(-1)! }),
      ...(closesAt ? { closesAt } : {}),
      lastSeen,
      state,
      facts: factsState,
      fit: fit.state,
      fitWhy: fit.why,
      newPriorities: fit.newPriorities,
      fullText: !!ad && hasFullText(ad.job),
      board,
      ...(agency ? { agency } : {}),
      ...(closed ? { saysClosed: closed } : {}),
      ...(pay ? { pay } : {}),
      told,
      handAdded: !text && role.ads.every((a) => a.job.source === "self"),
      ...(current ? { current } : {}),
      ...(saved && !current ? { oldBand: saved.band } : {}),
    });
  }
  return out;
}

/** What a role still needs before it has a band that holds. */
export interface TodoItem {
  roleId: number;
  title: string;
  company: string;
  firstSeen: string;
  need: "facts" | "fit";
  /** In plain words: "read the ad's facts", "judge it again: the profile has changed". */
  why: string;
  /** The command that does it in conversation. */
  run: string;
}

/** The next step for a role, or nothing when its band is current. Dismissed and closed roles need nothing. */
export function todoFor(v: RoleView): TodoItem | undefined {
  if (v.state.state === "dismissed" || !v.open || v.handAdded) return undefined;
  const base = { roleId: v.roleId, title: v.title, company: v.company, firstSeen: v.firstSeen };
  if (v.facts === "none") return { ...base, need: "facts", why: "read the ad's facts", run: `ojs jobs facts ${v.roleId}` };
  if (v.facts === "stale") return { ...base, need: "facts", why: "read the facts again: the ad has changed", run: `ojs jobs facts ${v.roleId}` };
  if (v.fit === "none") return { ...base, need: "fit", why: "judge how it fits", run: `ojs jobs fit ${v.roleId}` };
  if (v.fit === "stale") return { ...base, need: "fit", why: `judge it again: ${v.fitWhy.join("; ")}`, run: `ojs jobs fit ${v.roleId}` };
  if (v.fit === "partial") return { ...base, need: "fit", why: `judge ${v.newPriorities.join(", ")} (priorities added since)`, run: `ojs jobs fit ${v.roleId}` };
  return undefined;
}

/** Starting numbers for the list: how many strong and good jobs, and how many per company, before the rest are counted. */
export const LIST_LIMIT = 10;
export const PER_COMPANY = 2;

/**
 * At most `perCompany` from any one company, in order; the rest counted by
 * company. A short, varied list is as satisfying as a long one and easier
 * to choose from.
 */
export function capPerCompany<T extends { company: string }>(items: T[], perCompany = PER_COMPANY): { kept: T[]; more: Map<string, number> } {
  const seen = new Map<string, { n: number; name: string }>();
  const kept: T[] = [];
  const more = new Map<string, number>();
  for (const x of items) {
    const key = x.company.trim().toLowerCase();
    const c = seen.get(key) ?? { n: 0, name: x.company.trim() };
    if (c.n < perCompany) kept.push(x);
    else more.set(c.name, (more.get(c.name) ?? 0) + 1);
    seen.set(key, { ...c, n: c.n + 1 });
  }
  return { kept, more };
}
