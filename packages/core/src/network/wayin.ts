/**
 * A way in to one job, through people: who the person knows there (the
 * contacts they chose to save), whether they've worked there before, and
 * search links: LinkedIn's own "people you're connected to" search is the
 * starting point for finding who they know. Code only, no
 * AI, nothing fetched. A way in never changes the job's band: referrals
 * favour people who already have networks, so it's help to apply, not a
 * reason to rank.
 */
import { inOrder } from "../profile/role-file.ts";
import type { CompanyMatch, CompanyMatcher } from "./companymatch.ts";
import type { Closeness, Contact } from "./contacts.ts";
import { peopleLinks, type PeopleLink } from "./links.ts";

/** How to approach someone they know: by how well they know them. */
export type Approach = "ask" | "reconnect" | "ask-first";

export const APPROACHES: Record<Approach, string> = {
  ask: "ask for a referral directly: the job link, one line on why it fits, an easy yes or no",
  reconnect: "reconnect first and ask for a short chat about the team; a referral only if it goes well",
  "ask-first": "ask the person how well they know them before drafting anything",
};

export function approachFor(closeness: Closeness): Approach {
  return closeness === "close" || closeness === "know" ? "ask" : closeness === "met" ? "reconnect" : "ask-first";
}

export interface KnownPerson {
  name: string;
  /** Their company as written in the contact. */
  company: string;
  /** The job's company name it matched. */
  matches: string;
  /** `same`: the same company. `ask`: maybe; ask the person, then settle it (contacts same|different). */
  match: CompanyMatch["outcome"];
  /** 0 to 1, from how rare the shared words are; 1 for the same name or a settled pair. */
  score: number;
  why: CompanyMatch["why"];
  position?: string;
  url?: string;
  id: string;
  closeness: Closeness;
  how?: string;
  connectedOn?: string;
  approach: Approach;
}

export interface Boomerang {
  employer: string;
  /** The job's company name it matched. */
  matches: string;
  match: CompanyMatch["outcome"];
  /** "2016–2019", or "2021–now". */
  years: string;
  titles: string[];
}

export interface WayIn {
  people: KnownPerson[];
  boomerang: Boomerang[];
  links: PeopleLink[];
}

/** What a way in is found from. */
export interface WayInSources {
  contacts: readonly Contact[];
  roles: readonly ProfileRoleLike[];
  matcher: CompanyMatcher;
}

export interface ProfileRoleLike {
  employer: string;
  positions: { title: string; start: string; end?: string }[];
}

const fromMatch = (m: CompanyMatch) => ({ matches: m.as, match: m.outcome, score: m.score, why: m.why });

/** The saved contacts at a company: sure matches before ones to ask about. */
export function knownAt(names: readonly string[], contacts: readonly Contact[], matcher: CompanyMatcher): KnownPerson[] {
  const out: KnownPerson[] = [];
  for (const c of contacts) {
    if (!c.company) continue;
    const m = matcher.best(c.company, names);
    if (!m) continue;
    out.push({
      name: c.name,
      company: c.company,
      ...fromMatch(m),
      ...(c.position ? { position: c.position } : {}),
      ...(c.url ? { url: c.url } : {}),
      id: c.id,
      closeness: c.closeness,
      ...(c.how ? { how: c.how } : {}),
      ...(c.connectedOn ? { connectedOn: c.connectedOn } : {}),
      approach: approachFor(c.closeness),
    });
  }
  return out.sort((a, b) => Number(a.match === "ask") - Number(b.match === "ask") || b.score - a.score || a.name.localeCompare(b.name));
}

const year = (ym: string) => ym.slice(0, 4);

/** Their own roles at the company: a boomerang (`ask` when the names only may be the same company). */
export function boomerangAt(names: readonly string[], roles: readonly ProfileRoleLike[], matcher: CompanyMatcher): Boomerang[] {
  const out: Boomerang[] = [];
  for (const r of roles) {
    const m = matcher.best(r.employer, names);
    if (!m || !r.positions.length) continue;
    const starts = r.positions.map((p) => p.start).sort();
    const ongoing = r.positions.some((p) => !p.end);
    const end = ongoing ? "now" : year(r.positions.map((p) => p.end!).sort().at(-1)!);
    const start = year(starts[0]!);
    out.push({ employer: r.employer, matches: m.as, match: m.outcome, years: start === end ? start : `${start}–${end}`, titles: inOrder(r.positions).map((p) => p.title) });
  }
  return out;
}

/** Everything for one job. */
export function wayIn(
  job: { company: string; names: readonly string[]; title: string; linkedinPage?: string },
  from: WayInSources,
): WayIn {
  const names = job.names.length ? job.names : [job.company];
  return {
    people: knownAt(names, from.contacts, from.matcher),
    boomerang: boomerangAt(names, from.roles, from.matcher),
    links: peopleLinks(job),
  };
}

