/**
 * The job store: one SQLite file, `data/jobs.db`, shared by everyone in the
 * workspace. It holds public facts (companies, and later their jobs) and,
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
