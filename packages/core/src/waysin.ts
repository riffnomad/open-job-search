/**
 * The ways in to a search's jobs, shared by `ojs jobs paths` and the web app:
 * the saved contacts at each company, whether they've worked there, and
 * people-search links. Code only: nothing is fetched and no AI is asked.
 * Every call names the person and search; nothing reads active.json.
 */
import { join } from "node:path";
import { getCompany } from "./jobs/companies.ts";
import { askedIn, judgingContext, type SearchWho } from "./judging.ts";
import { isOwnBoard } from "./jobs/index.ts";
import type { Store } from "./jobs/store.ts";
import { type SearchCompany, searchCompanies } from "./jobs/searchcompanies.ts";
import { roleViews } from "./jobs/triage.ts";
import { loadContacts, type Contact } from "./network/contacts.ts";
import { type JobWayIn, wayInForJob, wayInJobs, workspaceMatcher } from "./network/jobs.ts";
import { type WayIn, wayIn } from "./network/wayin.ts";
import { personDir, profileDir, searchesDir } from "./paths.ts";
import { loadProfile } from "./profile/load.ts";
import { loadSearch } from "./search.ts";

export interface WaysIn {
  ways: JobWayIn[];
  contacts: Contact[];
  /** Jobs asked for that this search hasn't found. */
  missing: number[];
}

/** The way in to each of a search's jobs worth one (saved, strong or good; `all` adds maybe), or to the ones asked for. */
export async function waysIn(store: Store, w: SearchWho, opts: { roleIds?: number[]; all?: boolean } = {}): Promise<WaysIn> {
  const { roleIds } = opts;
  const c = await judgingContext(w);
  const contacts = await loadContacts(personDir(w.env, w.person));
  const roles = (await loadProfile(profileDir(w.env, w.person))).roles.map((r) => r.doc.frontMatter);
  const views = roleViews(store, { person: w.person, search: w.search, preferences: c.preferences, brief: c.brief, isOwnBoard, asked: await askedIn(join(searchesDir(w.env, w.person), w.search)), ...(roleIds ? { roleIds } : {}) });
  const jobs = roleIds ? roleIds.map((id) => views.get(id)).filter((v) => v !== undefined) : wayInJobs(views.values(), { all: opts.all });
  const matcher = workspaceMatcher(store, { contacts, roles });
  return { ways: jobs.map((v) => wayInForJob(store, v, { contacts, roles, matcher })), contacts, missing: (roleIds ?? []).filter((id) => !views.has(id)) };
}

export interface CompanyWayIn extends WayIn {
  entry: SearchCompany;
  /** Every name the company goes by, matched against. */
  names: string[];
}

/**
 * The way in to each company this search keeps, whether or not it has a job
 * advertised. "People doing the job" are looked for by the search's first title.
 */
export async function waysInCompanies(store: Store, w: SearchWho): Promise<{ ways: CompanyWayIn[]; contacts: Contact[] }> {
  const contacts = await loadContacts(personDir(w.env, w.person));
  const kept = searchCompanies(store, w, "kept");
  if (!kept.length) return { ways: [], contacts };
  const roles = (await loadProfile(profileDir(w.env, w.person))).roles.map((r) => r.doc.frontMatter);
  const search = await loadSearch(join(searchesDir(w.env, w.person), w.search));
  const title = search.titles?.core[0] ?? search.targetRoles[0] ?? "";
  const matcher = workspaceMatcher(store, { contacts, roles });
  const ways = kept.map((entry) => {
    const c = entry.companyId === undefined ? undefined : getCompany(store, entry.companyId);
    const names = [...new Set([entry.name, ...(c?.names ?? [])])];
    const page = c?.keys.find((k) => k.kind === "linkedin")?.value;
    const found = wayIn({ company: entry.name, names, title, ...(page ? { linkedinPage: page } : {}) }, { contacts, roles, matcher });
    return { entry, names, ...found, links: title ? found.links : found.links.filter((l) => l.kind !== "peers") };
  });
  return { ways, contacts };
}
