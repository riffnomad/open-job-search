/**
 * What every route needs: who the request is about, named outright (never
 * the terminal's choice in active.json), and plain errors the page can show.
 */
import { join } from "node:path";
import { documentsDir, envFor, personDir, profileDir, searchesDir, storePath, type Store } from "@ojs/core";

export type Env = Record<string, string | undefined>;

/** An error with the status to answer it with; its message is shown to the person. */
export class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly extra: Record<string, unknown> = {},
  ) {
    super(message);
  }
}

export interface Who {
  person: string;
  search?: string;
  env: Env;
  personDir: string;
  profileDir: string;
  documentsDir: string;
  /** The search's folder, or null when none was named. */
  searchDir: string | null;
  store: string;
}

/** The person (and search) a request names. Throws PersonError (404) when they aren't there. */
export function who(env: Env, person: unknown, search?: unknown): Who {
  if (typeof person !== "string" || !person) throw new HttpError(400, "Say whose search this is (person).");
  const s = typeof search === "string" && search ? search : undefined;
  const e = envFor(env, person, s);
  return {
    person,
    ...(s ? { search: s } : {}),
    env: e,
    personDir: personDir(e, person),
    profileDir: profileDir(e, person),
    documentsDir: documentsDir(e, person),
    searchDir: s ? join(searchesDir(e, person), s) : null,
    store: storePath(e),
  };
}

export function whoFromQuery(env: Env, url: URL): Who {
  return who(env, url.searchParams.get("person"), url.searchParams.get("search"));
}

/**
 * A JSON body. Asking for application/json also means another site's plain
 * form can't send it (that would need a CORS preflight, which is never allowed).
 */
export async function jsonBody(req: Request): Promise<Record<string, unknown>> {
  if (!(req.headers.get("content-type") ?? "").startsWith("application/json")) throw new HttpError(415, "Send JSON.");
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    throw new HttpError(400, "That wasn't valid JSON.");
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) throw new HttpError(400, "Send a JSON object.");
  return body as Record<string, unknown>;
}

export interface RouteContext {
  env: Env;
  store: Store;
}

/** A route module: answers the requests it knows, else undefined. */
export type Routes = (req: Request, url: URL, ctx: RouteContext) => Promise<Response | undefined>;
