/**
 * The ways in to a search's jobs, shared by `ojs jobs paths` and the web app:
 * the saved contacts at each company, whether they've worked there, and
 * people-search links. Code only: nothing is fetched and no AI is asked.
 * Every call names the person and search; nothing reads active.json.
 */
import { judgingContext, type SearchWho } from "./judging.ts";
import { isOwnBoard } from "./jobs/index.ts";
import type { Store } from "./jobs/store.ts";
import { roleViews } from "./jobs/triage.ts";
import { loadContacts, type Contact } from "./network/contacts.ts";
import { type JobWayIn, wayInForJob, wayInJobs, workspaceMatcher } from "./network/jobs.ts";
import { personDir, profileDir } from "./paths.ts";
import { loadProfile } from "./profile/load.ts";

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
  const views = roleViews(store, { person: w.person, search: w.search, preferences: c.preferences, brief: c.brief, isOwnBoard, ...(roleIds ? { roleIds } : {}) });
  const jobs = roleIds ? roleIds.map((id) => views.get(id)).filter((v) => v !== undefined) : wayInJobs(views.values(), { all: opts.all });
  const matcher = workspaceMatcher(store, { contacts, roles });
  return { ways: jobs.map((v) => wayInForJob(store, v, { contacts, roles, matcher })), contacts, missing: (roleIds ?? []).filter((id) => !views.has(id)) };
}
