/**
 * Step 8: what happened to an application after it was sent, recorded only
 * from what the person presses Save on, and what's due across a search. The
 * rules are core's, the same as `ojs track`; nothing here uses AI (notes are
 * written in applications.ts) or sends
 * anything, and silence never ends an application by itself.
 */
import {
  addApplication,
  applicationDir,
  type Application,
  type Due,
  isDue,
  type NewEvent,
  NOTE_KINDS,
  type NoteKind,
  OUTCOMES,
  personDir,
  readTrack,
  recordEvent,
  roleWithAds,
  searchApplications,
  searchViews,
  SKIPPABLE,
  SourceError,
  STAGE_STATUSES,
  STAGE_TYPES,
  type Store,
  storePath,
  today,
  type Tracked,
  tracked,
  undoTrack,
} from "@ojs/core";
import { HttpError, jsonBody, who, whoFromQuery, type Routes, type Who } from "../context.ts";

const MAX = 1000;
const MAX_STAGES = 20;

function words(raw: unknown, what: string, max = MAX): string | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== "string") throw new HttpError(400, `${what} should be text.`);
  if (raw.length > max) throw new HttpError(400, `${what}: keep it under ${max.toLocaleString("en-GB")} characters.`);
  return raw.trim() || undefined;
}

function need(raw: unknown, what: string, max = 300): string {
  const v = words(raw, what, max);
  if (!v) throw new HttpError(400, `${what} is missing.`);
  return v;
}

/** A day from a date field, or a day and time where a stage is booked. */
export function dayOf(raw: unknown, what: string, o: { time?: boolean; past?: boolean } = {}): string | undefined {
  const v = words(raw, what, 20);
  if (!v) return undefined;
  const d = new Date(`${v.slice(0, 10)}T00:00:00Z`);
  const shape = o.time ? /^\d{4}-\d{2}-\d{2}(T([01]\d|2[0-3]):[0-5]\d)?$/ : /^\d{4}-\d{2}-\d{2}$/;
  if (!shape.test(v) || Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== v.slice(0, 10)) throw new HttpError(400, `${what} isn't a real date.`);
  if (o.past && v.slice(0, 10) > today()) throw new HttpError(400, `${what} hasn't come yet.`);
  return v;
}

function oneOf<T extends string>(raw: unknown, all: readonly T[], what: string): T {
  if (!(all as readonly unknown[]).includes(raw)) throw new HttpError(400, `${what}: choose one of the options.`);
  return raw as T;
}

/** What they said happened, as one event: only the fields that kind has. */
function eventFrom(raw: unknown, t: Tracked): NewEvent {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new HttpError(400, "Say what happened.");
  const b = raw as Record<string, unknown>;
  const on = dayOf(b.at, "The day it happened", { past: true });
  const at = on ? { at: on } : {};
  const text = <K extends string>(key: K, what: string, max?: number) => {
    const v = words(b[key], what, max);
    return (v ? { [key]: v } : {}) as Partial<Record<K, string>>;
  };
  const type = b.type ? { type: oneOf(b.type, STAGE_TYPES, "The kind of stage") } : {};
  const details = () => ({ ...text("with", "Who it's with", 300), ...text("format", "How it's held", 100), ...text("note", "The note") });
  const stage = (v: unknown) => {
    if (!t.stages.some((s) => s.id === v)) throw new HttpError(400, "That stage isn't there any more. Reload to see where it stands.");
    return v as string;
  };
  switch (b.kind) {
    case "reply":
      return { kind: "reply", ...at, ...text("from", "Who replied", 300), ...text("note", "The note") };
    case "plan": {
      if (!Array.isArray(b.stages) || !b.stages.length || b.stages.length > MAX_STAGES) throw new HttpError(400, `Give the stages, one to a line, ${MAX_STAGES} at most.`);
      const names = b.stages.map((s) => need(s, "A stage's name", 120));
      if (new Set(names.map((n) => n.toLowerCase())).size !== names.length) throw new HttpError(400, "Two stages have the same name: make each one different.");
      return { kind: "plan", ...at, source: "told", stages: names.map((name) => ({ id: "", name })) };
    }
    case "stage-add":
      return { kind: "stage-add", ...at, id: "", name: need(b.name, "The stage's name", 120), ...type, ...details() };
    case "stage": {
      const status = oneOf(b.status, STAGE_STATUSES, "What happened to it");
      const id = stage(b.id);
      const booked = status === "booked" ? dayOf(b.on, "The day it's booked for", { time: true }) : undefined;
      if (status === "booked" && !booked) throw new HttpError(400, "Say which day it's booked for.");
      const heardBy = dayOf(b.heardBy, "The day they'd answer by");
      return { kind: "stage", ...at, id, status, ...(booked ? { on: booked } : {}), ...(heardBy ? { heardBy } : {}), ...details() };
    }
    case "stage-edit":
      return { kind: "stage-edit", ...at, id: stage(b.id), ...(b.name !== undefined ? { name: need(b.name, "The stage's name", 120) } : {}), ...type, ...details() };
    case "stage-move":
      return { kind: "stage-move", ...at, id: stage(b.id), after: b.after === null ? null : stage(b.after) };
    case "offer": {
      const deadline = dayOf(b.deadline, "The day they need an answer by");
      return { kind: "offer", ...at, ...(deadline ? { deadline } : {}), ...text("note", "The note") };
    }
    case "end":
      return { kind: "end", ...at, outcome: oneOf(b.outcome, OUTCOMES, "How it ended"), ...text("reason", "The reason") };
    case "reopen":
      return { kind: "reopen", ...at };
    case "note":
      return { kind: "note", ...at, text: need(b.text, "The note", MAX) };
    case "contact":
      return { kind: "contact", ...at, who: need(b.who, "Who it is") };
    case "note-sent":
      return { kind: "note-sent", ...at, note: oneOf<NoteKind>(b.note, NOTE_KINDS, "What you sent"), ...(b.stage ? { stage: stage(b.stage) } : {}), ...text("to", "Who you sent it to", 300), ...(Number.isInteger(b.version) ? { version: b.version as number } : {}) };
    case "skip":
      return { kind: "skip", due: oneOf(b.due, SKIPPABLE, "What to leave"), ...(b.stage ? { stage: stage(b.stage) } : {}) };
    default:
      throw new HttpError(400, "Say what happened.");
  }
}

/** Core's reasons are written for the terminal: the ones that name a command are said plainly instead. */
export function plainly(e: unknown): never {
  if (!(e instanceof SourceError)) throw e;
  if (/\bojs\b|--\w/.test(e.message)) throw new HttpError(422, "That doesn't fit with what's recorded so far. Check the days and the stages, then try again.");
  throw new HttpError(422, `${e.message[0]!.toUpperCase()}${e.message.slice(1)}.`);
}

type DueView = Due & { now: boolean; at?: string };

/** What's due or coming on one application, with a booked stage's day and time. */
export const dueView = (t: Tracked, due: Due[]): DueView[] => {
  const d = today();
  return due
    .filter((x) => !x.until || x.until >= d)
    .map((x) => {
      const booked = x.stage && t.stages.find((s) => s.id === x.stage!.id)?.on;
      return { ...x, now: isDue(x, d), ...(booked ? { at: booked } : {}) };
    });
};

const inSearch = (w: Who) => {
  if (!w.search) throw new HttpError(400, "Say which search (search).");
  return { env: w.env, person: w.person, search: w.search };
};

export const searchApps = async (w: Who): Promise<Application[]> => (await searchApplications(w.personDir, w.search!, { store: storePath(w.env) })).applications;

export async function appDir(store: Store, w: Who, id: number): Promise<{ roleId: number; dir: string }> {
  const s = inSearch(w);
  const role = roleWithAds(store, id);
  if (!role || !(await searchViews(store, s, [role.roleId])).has(role.roleId)) throw new HttpError(404, "This search hasn't found that job.");
  return { roleId: role.roleId, dir: applicationDir(personDir(w.env, w.person), s.search, role.roleId, role.company) };
}

async function trackView(w: Who, a: { roleId: number; dir: string }) {
  const app = (await searchApps(w)).find((x) => x.roleId === a.roleId);
  const t = app?.tracked ?? (await tracked(a.dir));
  return {
    state: t.state,
    sent: t.sent.map((s) => ({ at: s.at, how: s.how })),
    stages: t.stages.map(({ history: _, ...s }) => s),
    planGiven: t.planGiven,
    ...(t.offer ? { offer: { at: t.offer.at, deadline: t.offer.deadline, note: t.offer.note } } : {}),
    ...(t.ended ? { ended: t.ended } : {}),
    contacts: t.contacts,
    people: app?.people ?? [],
    adClosed: app?.adClosed ?? false,
    due: dueView(t, app?.due ?? []),
    events: t.events,
    seen: t.events.length,
  };
}

export const trackingRoutes: Routes = async (req, url, { env, store }) => {
  const path = url.pathname;

  if (path === "/api/follow-ups" && req.method === "GET") {
    const w = whoFromQuery(env, url);
    inSearch(w);
    const apps = await searchApps(w);
    return Response.json({
      items: apps.flatMap((a) => dueView(a.tracked, a.due).map((x) => ({ ...x, roleId: a.roleId, company: a.company, title: a.title, seen: a.tracked.events.length }))).sort((a, b) => a.on.localeCompare(b.on)),
      open: apps.filter((a) => a.tracked.state !== "drafting" && a.tracked.state !== "ended").length,
    });
  }

  if (path === "/api/applications/add" && req.method === "POST") {
    const body = await jsonBody(req);
    const w = who(env, body.person, body.search);
    const s = inSearch(w);
    const sent = dayOf(body.sent, "The day you sent it", { past: true });
    if (!sent) throw new HttpError(400, "Say which day you sent it.");
    const link = words(body.link, "The link", 2000);
    const how = words(body.how, "How you sent it", 300);
    const r = await addApplication(store, s, { company: need(body.company, "The company", 200), title: need(body.title, "The job title", 200), sent, ...(link ? { link } : {}), ...(how ? { how } : {}) }).catch(plainly);
    return Response.json({ roleId: r.roleId });
  }

  const m = path.match(/^\/api\/applications\/(\d+)\/track(\/undo)?$/);
  if (!m) return undefined;
  if (req.method === "GET" && !m[2]) {
    const w = whoFromQuery(env, url);
    return Response.json(await trackView(w, await appDir(store, w, Number(m[1]))));
  }
  if (req.method !== "POST") return undefined;
  const body = await jsonBody(req);
  const w = who(env, body.person, body.search);
  const a = await appDir(store, w, Number(m[1]));
  // The terminal agent records things too: nothing goes on top of what this page hasn't shown.
  if ((await readTrack(a.dir)).length !== body.seen) throw new HttpError(409, "Something else has been recorded since this page loaded. Reload to see it.", { stale: true });
  if (m[2]) {
    if (!(await undoTrack(a.dir, { yes: true })).done) throw new HttpError(422, "There's nothing to take back.");
    return Response.json(await trackView(w, a));
  }
  const t = await tracked(a.dir);
  if (t.state === "drafting") throw new HttpError(422, "Note that you've sent it first.");
  const event = eventFrom(body.event, t);
  if (t.ended && !["reopen", "note", "note-sent", "contact"].includes(event.kind)) throw new HttpError(422, "This application has ended. If it's started again, reopen it first.");
  // One added with its day already known is booked in the same go: both are checked before either is kept.
  const booked = event.kind === "stage-add" ? dayOf((body.event as Record<string, unknown>).on, "The day it's booked for", { time: true }) : undefined;
  const r = await recordEvent(a.dir, event).catch(plainly);
  if (booked && r.event.kind === "stage-add") await recordEvent(a.dir, { kind: "stage", id: r.event.id, status: "booked", on: booked }).catch(plainly);
  return Response.json(await trackView(w, a));
};
