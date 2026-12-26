/**
 * Which of a search's jobs get a way in, and the way in for each, from the
 * job store. Code only, nothing fetched.
 */
import type { AgencyAd } from "../jobs/agency.ts";
import { getCompany } from "../jobs/companies.ts";
import type { Store } from "../jobs/store.ts";
import type { RoleView } from "../jobs/triage.ts";
import type { Contact } from "./contacts.ts";
import { companyMatcher, nameStats, nameVerdicts, type CompanyMatcher } from "./companymatch.ts";
import { wayIn, type ProfileRoleLike, type WayIn, type WayInSources } from "./wayin.ts";

/** The jobs worth finding a way in to: saved ones, and open strong or good ones, not dismissed. Saved first. */
export function wayInJobs(views: Iterable<RoleView>, opts: { all?: boolean } = {}): RoleView[] {
  const bands = opts.all ? ["strong", "good", "maybe"] : ["strong", "good"];
  const order = { strong: 0, good: 1, maybe: 2, weak: 3 } as Record<string, number>;
  return [...views]
    .filter((v) => {
      if (v.state.state === "dismissed") return false;
      if (v.state.state === "saved") return true;
      const e = v.current?.evaluation;
      return v.open && !!e && e.status === "listed" && bands.includes(e.band);
    })
    .sort((a, b) => Number(b.state.state === "saved") - Number(a.state.state === "saved") || (order[a.current?.evaluation.band ?? "weak"]! - order[b.current?.evaluation.band ?? "weak"]!) || b.firstSeen.localeCompare(a.firstSeen));
}

export interface JobWayIn extends WayIn {
  roleId: number;
  title: string;
  company: string;
  /** Every name the company goes by, matched against. */
  names: string[];
  band?: string;
  saved: boolean;
  agency?: AgencyAd;
}

export function wayInForJob(
  store: Store,
  v: RoleView,
  from: WayInSources,
): JobWayIn {
  const c = getCompany(store, v.companyId);
  const names = c?.names.length ? c.names : [v.company];
  const page = c?.keys.find((k) => k.kind === "linkedin")?.value;
  const w = wayIn({ company: v.company, names, title: v.title, ...(page ? { linkedinPage: page } : {}) }, from);
  const band = v.current?.evaluation.band;
  return { roleId: v.roleId, title: v.title, company: v.company, names, ...(band ? { band } : {}), saved: v.state.state === "saved", ...(v.agency ? { agency: v.agency } : {}), ...w };
}

/**
 * The matcher for this workspace: word rarity counted over every company
 * name it has seen (the job store, contacts, their own employers), and the pairs the person has settled.
 */
export function workspaceMatcher(store: Store, more: { contacts: readonly Contact[]; roles: readonly ProfileRoleLike[] }): CompanyMatcher {
  const stored = (store.db.prepare("SELECT name FROM company_names").all() as { name: string }[]).map((r) => r.name);
  const stats = nameStats([...stored, ...more.contacts.map((c) => c.company), ...more.roles.map((r) => r.employer)]);
  return companyMatcher(stats, nameVerdicts(store));
}
