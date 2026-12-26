/**
 * The job store: one SQLite file, `data/jobs.db`, shared by everyone in the
 * workspace. It holds public facts (companies and their jobs) and,
 * keyed by person and search, what each search made of them. Profiles,
 * preferences and search.yaml stay readable files; this is the part that
 * grows with every fetch and that a background worker and the web app will
 * write to at the same time, which SQLite handles and plain files don't.
 *
 * `node:sqlite` is built into Node (22.5 and later) and Bun, so core needs no
 * library for it. The schema is versioned with `user_version` and moved
 * forward step by step when the store is opened.
 */
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { dataRoot } from "../paths.ts";

type Env = Record<string, string | undefined>;

export const STORE_FILE = "jobs.db";

export function storePath(env?: Env): string {
  return join(dataRoot(env), STORE_FILE);
}

/** Each step moves the schema up one version. Never change a step once released: add one. */
const MIGRATIONS: string[] = [
  // 1: companies, the names they go by, and the keys that name them for sure.
  `CREATE TABLE companies (
     id INTEGER PRIMARY KEY,
     slug TEXT NOT NULL UNIQUE,
     name TEXT NOT NULL,
     logo TEXT,
     first_seen TEXT NOT NULL,
     last_seen TEXT NOT NULL
   );
   CREATE TABLE company_names (
     company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
     name_key TEXT NOT NULL,
     name TEXT NOT NULL,
     PRIMARY KEY (company_id, name)
   );
   CREATE INDEX company_names_key ON company_names(name_key);
   CREATE TABLE company_keys (
     kind TEXT NOT NULL,
     value TEXT NOT NULL,
     company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
     PRIMARY KEY (kind, value)
   );
   CREATE INDEX company_keys_company ON company_keys(company_id);`,
  // 2: roles (a company's job with one title), their ads at each source, and the roles each search has seen.
  `CREATE TABLE roles (
     id INTEGER PRIMARY KEY,
     company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
     title TEXT NOT NULL,
     title_key TEXT NOT NULL,
     first_seen TEXT NOT NULL,
     last_seen TEXT NOT NULL,
     UNIQUE (company_id, title_key)
   );
   CREATE TABLE ads (
     id TEXT PRIMARY KEY,
     role_id INTEGER NOT NULL REFERENCES roles(id) ON DELETE CASCADE,
     source TEXT NOT NULL,
     board TEXT NOT NULL,
     url TEXT NOT NULL,
     data TEXT NOT NULL,
     first_seen TEXT NOT NULL,
     last_seen TEXT NOT NULL,
     closed_at TEXT
   );
   CREATE INDEX ads_role ON ads(role_id);
   CREATE INDEX ads_board ON ads(source, board);
   CREATE TABLE search_roles (
     person TEXT NOT NULL,
     search TEXT NOT NULL,
     role_id INTEGER NOT NULL REFERENCES roles(id) ON DELETE CASCADE,
     first_seen TEXT NOT NULL,
     PRIMARY KEY (person, search, role_id)
   );
   CREATE INDEX search_roles_seen ON search_roles(person, search, first_seen);`,
  // 3: roles merged into another (the same job on several sources), and pairs of roles that may be one job.
  `ALTER TABLE roles ADD COLUMN merged_into INTEGER REFERENCES roles(id);
   CREATE TABLE role_pairs (
     a INTEGER NOT NULL REFERENCES roles(id) ON DELETE CASCADE,
     b INTEGER NOT NULL REFERENCES roles(id) ON DELETE CASCADE,
     found_at TEXT NOT NULL,
     verdict TEXT CHECK (verdict IN ('same', 'different')),
     by TEXT,
     why TEXT,
     decided_at TEXT,
     PRIMARY KEY (a, b),
     CHECK (a < b)
   );`,
  // 4: evaluation. What each role's ad says (shared), what each search makes of it, and each search's state for a role.
  `CREATE TABLE role_facts (
     role_id INTEGER PRIMARY KEY REFERENCES roles(id) ON DELETE CASCADE,
     ad_id TEXT NOT NULL,
     text_hash TEXT NOT NULL,
     facts TEXT NOT NULL,
     by TEXT NOT NULL CHECK (by IN ('agent', 'ai', 'person')),
     model TEXT,
     at TEXT NOT NULL,
     version INTEGER NOT NULL
   );
   CREATE TABLE search_fits (
     person TEXT NOT NULL,
     search TEXT NOT NULL,
     role_id INTEGER NOT NULL REFERENCES roles(id) ON DELETE CASCADE,
     facts_hash TEXT NOT NULL,
     profile_hash TEXT NOT NULL,
     prefs_hash TEXT NOT NULL,
     fit TEXT NOT NULL,
     band TEXT NOT NULL CHECK (band IN ('strong', 'good', 'maybe', 'weak')),
     status TEXT NOT NULL CHECK (status IN ('listed', 'ruled-out', 'cant-apply')),
     by TEXT NOT NULL CHECK (by IN ('agent', 'ai', 'person')),
     model TEXT,
     at TEXT NOT NULL,
     version INTEGER NOT NULL,
     PRIMARY KEY (person, search, role_id)
   );
   ALTER TABLE search_roles ADD COLUMN state TEXT NOT NULL DEFAULT 'new' CHECK (state IN ('new', 'seen', 'saved', 'dismissed', 'applied'));
   ALTER TABLE search_roles ADD COLUMN state_why TEXT;
   ALTER TABLE search_roles ADD COLUMN state_by TEXT;
   ALTER TABLE search_roles ADD COLUMN state_at TEXT;
   CREATE TABLE quote_checks (
     model TEXT NOT NULL,
     kind TEXT NOT NULL CHECK (kind IN ('facts', 'fit')),
     checked INTEGER NOT NULL DEFAULT 0,
     failed INTEGER NOT NULL DEFAULT 0,
     PRIMARY KEY (model, kind)
   );`,
  // 5: triage. Why a job was dismissed (a reason from a short list, mapped to preferences), the band it had then,
  // and the person's answer when repeated reasons suggested a preference change.
  `ALTER TABLE search_roles ADD COLUMN state_reason TEXT;
   ALTER TABLE search_roles ADD COLUMN state_band TEXT;
   CREATE TABLE dismiss_nudges (
     person TEXT NOT NULL,
     search TEXT NOT NULL,
     reason TEXT NOT NULL,
     answer TEXT NOT NULL CHECK (answer IN ('changed', 'kept')),
     at TEXT NOT NULL,
     PRIMARY KEY (person, search, reason)
   );`,
  // 6: warm paths. Pairs of company names (tidied) the person settled as the same company or different ones.
  `CREATE TABLE company_name_verdicts (
     a TEXT NOT NULL,
     b TEXT NOT NULL,
     verdict TEXT NOT NULL CHECK (verdict IN ('same', 'different')),
     by TEXT NOT NULL,
     at TEXT NOT NULL,
     PRIMARY KEY (a, b),
     CHECK (a < b)
   );`,
  // 7: outcomes. The person's answer to a suggestion drawn from how their applications went, and how many
  // applications it was based on then, so it's asked again only once there are more.
  `CREATE TABLE outcome_nudges (
     person TEXT NOT NULL,
     search TEXT NOT NULL,
     id TEXT NOT NULL,
     answer TEXT NOT NULL CHECK (answer IN ('changed', 'kept')),
     based INTEGER NOT NULL,
     at TEXT NOT NULL,
     PRIMARY KEY (person, search, id)
   );`,
  // 8: the plan. Each search's job boards and company boards to look at again, how often, and how each look went.
  // Empty strings, not NULL, for parts an item doesn't have, so the same item can't be added twice.
  `CREATE TABLE plans (
     person TEXT NOT NULL,
     search TEXT NOT NULL,
     every_hours INTEGER NOT NULL,
     last_run TEXT,
     PRIMARY KEY (person, search)
   );
   CREATE TABLE plan_items (
     id INTEGER PRIMARY KEY,
     person TEXT NOT NULL,
     search TEXT NOT NULL,
     kind TEXT NOT NULL CHECK (kind IN ('search', 'board')),
     source TEXT NOT NULL,
     board TEXT NOT NULL DEFAULT '',
     words TEXT NOT NULL DEFAULT '',
     place TEXT NOT NULL DEFAULT '',
     country TEXT NOT NULL DEFAULT '',
     added_at TEXT NOT NULL,
     last_run TEXT,
     last_new INTEGER,
     last_error TEXT,
     UNIQUE (person, search, kind, source, board, words, place, country),
     FOREIGN KEY (person, search) REFERENCES plans(person, search) ON DELETE CASCADE
   );`,
  // 9: tasks. Long AI jobs started from the web app, and what each said as it ran, so a page that reloads
  // picks up where it was. Events are numbered per task.
  `CREATE TABLE tasks (
     id TEXT PRIMARY KEY,
     person TEXT NOT NULL,
     search TEXT NOT NULL DEFAULT '',
     kind TEXT NOT NULL,
     title TEXT NOT NULL,
     status TEXT NOT NULL CHECK (status IN ('running', 'done', 'failed', 'stopped')),
     result TEXT,
     error TEXT,
     input_tokens INTEGER NOT NULL DEFAULT 0,
     output_tokens INTEGER NOT NULL DEFAULT 0,
     cost_usd REAL,
     started_at TEXT NOT NULL,
     ended_at TEXT
   );
   CREATE INDEX tasks_person ON tasks(person, started_at);
   CREATE TABLE task_events (
     task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
     seq INTEGER NOT NULL,
     type TEXT NOT NULL,
     data TEXT NOT NULL,
     at TEXT NOT NULL,
     PRIMARY KEY (task_id, seq)
   );`,
  // 10: the companies each search is interested in: suggested, kept or dropped. What a person thinks of a company
  // stays in their search; company_id is set once it's kept. A plan item for one company keeps only that company's
  // ads, and `maybe` holds names seen that may or may not be it.
  `CREATE TABLE search_companies (
     id INTEGER PRIMARY KEY,
     person TEXT NOT NULL,
     search TEXT NOT NULL,
     name TEXT NOT NULL,
     name_key TEXT NOT NULL,
     status TEXT NOT NULL CHECK (status IN ('suggested', 'kept', 'dropped')),
     origin TEXT NOT NULL CHECK (origin IN ('suggested', 'person', 'ads')),
     why TEXT,
     website TEXT,
     site TEXT CHECK (site IN ('found', 'unchecked', 'mismatch')),
     company_id INTEGER REFERENCES companies(id) ON DELETE SET NULL,
     added_at TEXT NOT NULL,
     UNIQUE (person, search, name_key)
   );
   ALTER TABLE plan_items ADD COLUMN company_id INTEGER REFERENCES companies(id) ON DELETE CASCADE;
   ALTER TABLE plan_items ADD COLUMN maybe TEXT;`,
  // 11: what the last look at a plan item read and left out, and what was found when a kept company's jobs were
  // looked for (boards that only share its name, its careers page), so a page or a later session can still ask.
  `ALTER TABLE plan_items ADD COLUMN last_counts TEXT;
   ALTER TABLE search_companies ADD COLUMN reached TEXT;`,
  // 12: governments' lists of employers licensed to sponsor visas, kept only where someone asked for one. Replaced
  // whole when a newer list comes out; what a person says about a name is in company_name_verdicts, so it stays.
  `CREATE TABLE sponsor_lists (
     country TEXT PRIMARY KEY,
     published TEXT NOT NULL,
     employers INTEGER NOT NULL,
     checked_at TEXT NOT NULL
   );
   CREATE TABLE sponsor_names (
     country TEXT NOT NULL REFERENCES sponsor_lists(country) ON DELETE CASCADE,
     key TEXT NOT NULL,
     loose TEXT NOT NULL,
     trading INTEGER NOT NULL,
     name TEXT NOT NULL,
     town TEXT NOT NULL,
     can TEXT NOT NULL CHECK (can IN ('yes', 'not-now', 'other-visas'))
   );
   CREATE INDEX sponsor_names_key ON sponsor_names(country, key);
   CREATE INDEX sponsor_names_loose ON sponsor_names(country, loose);
   CREATE TABLE sponsor_places (
     country TEXT NOT NULL REFERENCES sponsor_lists(country) ON DELETE CASCADE,
     place TEXT NOT NULL,
     PRIMARY KEY (country, place)
   );`,
  // 13: what an employer told the person about a job, for one search, in their words (told.ts).
  `ALTER TABLE search_roles ADD COLUMN told TEXT;`,
];

export const STORE_VERSION = MIGRATIONS.length;

export interface Store {
  db: DatabaseSync;
  close(): void;
  /** Runs fn in one transaction: all of it is saved, or none. */
  tx<T>(fn: () => T): T;
}

/** Opens the store (`:memory:` for tests), creating it and bringing its schema up to date. */
export function openStore(path: string): Store {
  if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec("PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;");
  if (path !== ":memory:") db.exec("PRAGMA journal_mode = WAL;");
  const tx = <T>(fn: () => T): T => {
    db.exec("BEGIN IMMEDIATE");
    try {
      const out = fn();
      db.exec("COMMIT");
      return out;
    } catch (e) {
      db.exec("ROLLBACK");
      throw e;
    }
  };
  const version = Number((db.prepare("PRAGMA user_version").get() as { user_version: number }).user_version);
  if (version > STORE_VERSION) {
    db.close();
    throw new Error(`${path} was written by a newer open-job-search (store version ${version}, this one knows up to ${STORE_VERSION}). Update the repo: git pull`);
  }
  for (let v = version; v < STORE_VERSION; v++) {
    tx(() => {
      db.exec(MIGRATIONS[v]!);
      db.exec(`PRAGMA user_version = ${v + 1}`);
    });
  }
  return { db, close: () => db.close(), tx };
}
