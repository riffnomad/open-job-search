/** Talking to the local server. Everything it sends back is shown as text, never as HTML. */

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly body: Record<string, unknown>,
  ) {
    super(message);
  }
}

async function handle<T>(res: Response): Promise<T> {
  let body: Record<string, unknown> = {};
  try {
    body = (await res.json()) as Record<string, unknown>;
  } catch {
    // not JSON: the status says enough
  }
  if (!res.ok) {
    const fallback = res.status === 401 ? "This page's key has expired. Open the link that ojs web printed." : `Something went wrong (${res.status}).`;
    throw new ApiError(res.status, typeof body.error === "string" ? body.error : fallback, body);
  }
  return body as T;
}

export function query(params: Record<string, string | undefined>): string {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined) q.set(k, v);
  return q.toString();
}

export const get = <T>(path: string, params: Record<string, string | undefined> = {}) => fetch(`${path}?${query(params)}`).then((r) => handle<T>(r));

export const post = <T>(path: string, body: unknown) =>
  fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }).then((r) => handle<T>(r));

export const upload = <T>(path: string, params: Record<string, string>, file: File) => {
  const form = new FormData();
  form.set("file", file);
  return fetch(`${path}?${query(params)}`, { method: "POST", body: form }).then((r) => handle<T>(r));
};

// ---- What the server sends ----

export interface Person {
  id: string;
  name: string;
  inTerminal: boolean;
  searches: { id: string; name: string; targetRoles: string[] }[];
}

export interface FlowStep {
  id: string;
  n: number;
  title: string;
  about: string;
  scope: "person" | "search";
  state: "done" | "current" | "locked";
  progress: string[];
  suggestions: string[];
  blockers: string[];
}

export interface Flow {
  person: string;
  search: string | null;
  current?: string;
  steps: FlowStep[];
  complete: boolean;
  due?: (DueItem & { roleId: number; company: string; title: string })[];
}

/** Something due, or coming, on an application. */
export interface DueItem {
  kind: "checkin" | "thanks" | "prepare" | "how-did-it-go" | "offer-deadline" | "ask-no-reply" | "apply-by";
  on: string;
  until?: string;
  stage?: { id: string; name: string };
  /** Who they could write to. */
  to: string[];
  nobody?: boolean;
}

export interface Depth {
  bullets: number;
  projects: number;
  toConfirm: number;
}

export interface Card {
  file: string;
  kind: "role" | "past-life";
  name: string;
  titles: string[];
  period: string;
  depth: Depth;
  gapCount: number;
}

export interface ProfileView {
  exists: boolean;
  basics: { name?: string; headline?: string; location?: string; email?: string };
  roles: Card[];
  pastLives: Card[];
  writingSamples: number;
  documents: { file: string; status: "new" | "changed" | "imported" }[];
  guesses: Guess[];
  /** Languages they haven't said how well they speak. */
  noLevel: string[];
}

/** A line the CV implied but didn't say, waiting for the person to confirm or reject it. */
export interface Guess {
  file: string;
  hash: string;
  /** The role's employer or the past life's field. */
  name: string;
  id: string;
  guess: string;
  /** Why it was made: shown, never saved with it. */
  because?: string;
  /** Where it can go once confirmed, and where it goes unless they choose. */
  headings: string[];
  home: string;
}

export interface Bullet {
  /** Which line it is ("section:index"), for sending changes back. */
  id: string;
  text: string;
  source: string;
  sourceLabel: string;
  subheading?: string;
  position?: string;
}

export interface FileView {
  file: string;
  text: string;
  hash: string;
  card?: Card;
  sections?: { heading: string; bullets: Bullet[] }[];
  gaps?: string[];
  /** The values a form shows: profile.yaml's, or a role's or past life's details. */
  details?: Record<string, unknown>;
  /** Headings a line can go under. */
  headings?: string[];
  /** Why the form can't open: the file doesn't read. */
  problem?: string;
}

export interface FieldError {
  path: string;
  message: string;
}

export interface Hunk {
  heading?: string;
  lines: { op: " " | "+" | "-"; text: string }[];
}

export interface HistoryEntry {
  n: number;
  when: string;
  about: string;
  did: string;
  created: boolean;
  deleted: boolean;
  undid?: number;
  lines: { op: "+" | "-"; text: string }[];
}

export interface Task {
  id: string;
  kind: string;
  title: string;
  status: "running" | "done" | "failed" | "stopped";
  error?: string;
  result?: unknown;
  inputTokens: number;
  outputTokens: number;
  costUsd?: number;
  startedAt: string;
  endedAt?: string;
}

export interface ImportPlanView {
  document: string;
  documentChanged: boolean;
  provider: string;
  files: { file: string; name: string; titles: string[]; action: "create" | "update"; added: string[]; guesses: { guess: string; because?: string }[]; frontMatterChanges: string[]; hash: string }[];
  profileYaml?: { filled: string[]; hash: string };
  skipped: { what: string; reason: string }[];
  /** Jobs from an earlier CV that this one leaves out. */
  notOnCv: { file: string; employer: string; titles: string[]; lines: number; yours: number; hash: string }[];
  notPickedUp: string[];
}
