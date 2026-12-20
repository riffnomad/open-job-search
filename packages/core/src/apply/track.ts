/**
 * Where an application stands after it's sent, kept as `track.json` beside
 * it: an append-only list of what happened, each with the day it happened.
 * Everything else (the state, the interview stages, what's next) is worked
 * out from that list, so nothing is lost and the last entry can be undone.
 *
 * - Sending stays in `sent.json` (written by `apply sent`) and reads as the
 *   first events.
 * - An interview process belongs to the application: its stages are the
 *   ones the person names, in their words. They can give the whole plan when
 *   they know it ("a call, a take-home, a panel"), or one stage at a time as
 *   each comes, and change it later (add, rename, move, skip, cancel).
 * - Only the person ends an application. Silence is never a rejection, and
 *   code never marks one as rejected or unanswered by itself.
 *
 * Code only; no AI decides anything here.
 */
import { readFile, rename } from "node:fs/promises";
import { join } from "node:path";
import { parse as parseYaml } from "yaml";
import { findQuote } from "../jobs/quotes.ts";
import { SourceError } from "../jobs/source.ts";
import { GONE_KEYS, type GoneKey, mergeTerms, OfferTerms, TERM_NAMES, type TermKey } from "../offers/terms.ts";
import { NOTE_KINDS, type NoteKind } from "./draft.ts";
import { readSent, type Sent } from "./store.ts";
import { writeAtomic } from "../files.ts";

export const TRACK_FILE = "track.json";

/** Kinds of stage, so stages compare across companies. The name stays theirs. */
export const STAGE_TYPES = ["screen", "assessment", "interview", "presentation", "final", "references", "other"] as const;
export type StageType = (typeof STAGE_TYPES)[number];

export const STAGE_STATUSES = ["planned", "booked", "done", "passed", "not-passed", "skipped", "cancelled"] as const;
export type StageStatus = (typeof STAGE_STATUSES)[number];

/** How an application can end, only ever on the person's word. */
export const OUTCOMES = ["accepted", "declined", "rejected", "withdrew", "no-reply", "job-closed"] as const;
export type Outcome = (typeof OUTCOMES)[number];

export const OUTCOME_TEXT: Record<Outcome, string> = {
  accepted: "they accepted an offer",
  declined: "they declined an offer",
  rejected: "the company said no",
  withdrew: "they withdrew",
  "no-reply": "no reply, and they've stopped waiting",
  "job-closed": "the job closed",
};

/** What's due that they can leave out: a note they'd rather not send, a reminder they've seen, or stopping waiting. */
export const SKIPPABLE = ["checkin", "thanks", "prepare", "ask-no-reply"] as const;
export type Skippable = (typeof SKIPPABLE)[number];

const SKIP_TEXT: Record<Skippable, string> = { checkin: "no check-in this time", thanks: "no thank-you", prepare: "reminder seen", "ask-no-reply": "still waiting" };

/** Stage details that can be set or changed. */
export interface StageDetails {
  /** Who it's with, as the person says it: "the hiring manager", a name they give. */
  with?: string;
  /** "video", "phone", "on site", in their words. */
  format?: string;
  note?: string;
}

interface Base {
  /** The day (or day and time) it happened: YYYY-MM-DD or YYYY-MM-DDTHH:MM. */
  at: string;
  /** When it was recorded: ISO 8601, set by code. */
  recorded: string;
}

export type TrackEvent = Base &
  (
    | { kind: "reply"; from?: string; note?: string }
    /** The whole plan: told by the person (or the company), or read from the job ad, each stage with the ad's words, checked. */
    | { kind: "plan"; source: "told" | "ad"; stages: { id: string; name: string; type?: StageType; quote?: string }[] }
    | ({ kind: "stage-add"; id: string; name: string; type?: StageType; after?: string | null } & StageDetails)
    | ({ kind: "stage"; id: string; status: StageStatus; on?: string; heardBy?: string } & StageDetails)
    | ({ kind: "stage-edit"; id: string; name?: string; type?: StageType } & StageDetails)
    | { kind: "stage-move"; id: string; after: string | null }
    /** An offer, or a revised one: terms given replace those terms, those gone are taken off, the rest stay. */
    | { kind: "offer"; deadline?: string; note?: string; terms?: OfferTerms; gone?: GoneKey[] }
    | { kind: "end"; outcome: Outcome; reason?: string }
    | { kind: "reopen"; note?: string }
    | { kind: "note"; text: string }
    /** They sent a note themselves: a check-in, a thank-you, an answer, a withdrawal. */
    | { kind: "note-sent"; note: NoteKind; stage?: string; to?: string; version?: number }
    /** "Not this time": something due they chose to leave. It isn't news about the application, only about its reminders. */
    | { kind: "skip"; due: Skippable; stage?: string }
    /** Someone at the company they can write to, in their words: "Sam, the recruiter (sam@example.com)". */
    | { kind: "contact"; who: string }
    /** After a stage, in their words: what was asked, which stories they told, what they claimed and promised. */
    | ({ kind: "debrief"; stage: string } & Debrief)
  );

/** What they remember of a stage, soon after: read by the next stage's prep and the thank-you. */
export interface Debrief {
  /** The questions they were asked, as they remember them. */
  asked?: string[];
  /** Story ids from the bank that they told. */
  told?: string[];
  /** What they said about themselves that later stages should match: "said I'd led the migration". */
  claims?: string[];
  /** What they said they'd send or do: "send the slides by Friday". */
  promised?: string[];
  /** Who it was with, only when they offer it. */
  with?: string;
  /** What the interviewers seemed to care about. */
  cared?: string[];
  /** How it went, in their words. */
  went?: string;
  note?: string;
}

export const DEBRIEF_YAML_EXAMPLE = `asked: ["Tell me about a time you missed a deadline", "Why this team?"]
told: [route-planner]
claims: ["said I'd run the depot rollout on my own"]
promised: ["send the architecture diagram by Friday"]
cared: [on-call, mentoring]
went: "Good; the second interviewer pushed hard on testing"`;

export type NewEvent = TrackEvent extends infer E ? (E extends TrackEvent ? Omit<E, "recorded" | "at"> & { at?: string } : never) : never;

export interface Stage extends StageDetails {
  id: string;
  name: string;
  type?: StageType;
  status: StageStatus;
  /** When it's booked for. */
  on?: string;
  /** The day they said they'd answer by. */
  heardBy?: string;
  /** The day it happened (marked done, passed or not passed). */
  doneAt?: string;
  /** Part of a plan the person gave, rather than added as it came. */
  planned: boolean;
  /** From the job ad: the ad's words for it. */
  quote?: string;
  /** Added after a plan was given: "they added a round". */
  addedLater: boolean;
  /** Name, status and order changes, oldest first. */
  history: { at: string; change: string }[];
}

export const STATES = ["drafting", "sent", "in-process", "offer", "ended"] as const;
export type AppState = (typeof STATES)[number];

export interface Tracked {
  state: AppState;
  sent: Sent[];
  replies: { at: string; from?: string; note?: string }[];
  /** In order. */
  stages: Stage[];
  /** The person gave the whole plan at some point. */
  planGiven: boolean;
  /** Where the plan came from, when one was given: the ad, or someone told them (the latest wins). */
  planFrom?: "told" | "ad";
  offer?: {
    at: string;
    deadline?: string;
    note?: string;
    terms?: OfferTerms;
    /** Each time the offer changed after it came, and which terms. */
    revisions: { at: string; changed: TermKey[] }[];
  };
  ended?: { at: string; outcome: Outcome; reason?: string };
  notes: { at: string; text: string }[];
  /** Notes they've sent since applying. */
  notesSent: { at: string; note: NoteKind; stage?: string; to?: string; version?: number }[];
  /** Reminders they chose to leave out. */
  skipped: { at: string; due: Skippable; stage?: string }[];
  /** People at the company they can write to, as they gave them. */
  contacts: string[];
  /** Debriefs after stages, oldest first. */
  debriefs: ({ at: string; stage: string } & Debrief)[];
  /** The next stage still to happen: booked first, then planned. */
  next?: Stage;
  /** The latest day anything happened. */
  lastActivity?: string;
  events: TrackEvent[];
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const DAY_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/;

/** Today as YYYY-MM-DD, in local time. */
export function today(now: Date = new Date()): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())}`;
}

/**
 * A date as the person gave it, checked: YYYY-MM-DD, or with a time for a
 * booked stage. "today" and "yesterday" are understood; anything vague
 * ("last week") is for the agent to ask about, never to guess.
 */
export function parseDay(s: string, o: { time?: boolean; what: string; now?: Date }): string {
  const v = s.trim().toLowerCase();
  const now = o.now ?? new Date();
  if (v === "today") return today(now);
  if (v === "yesterday") return today(new Date(now.getTime() - 86_400_000));
  if (v === "tomorrow") return today(new Date(now.getTime() + 86_400_000));
  const ok = DAY.test(v) || (o.time && DAY_TIME.test(s.trim()));
  if (!ok) throw new SourceError(`${o.what} takes a date: YYYY-MM-DD${o.time ? " (or YYYY-MM-DDTHH:MM)" : ""}, today or yesterday. If they said something vague ("last week"), ask which day`);
  const d = new Date(`${s.trim().slice(0, 10)}T00:00:00Z`);
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== s.trim().slice(0, 10)) throw new SourceError(`${o.what}: ${s} isn't a real date`);
  return s.trim();
}

/**
 * A whole interview plan, as YAML or JSON: a list of names in order, or of
 * `{name, type}`. ["Call with the recruiter", {name: "Panel", type: interview}]
 */
export function parsePlan(input: string): { name: string; type?: StageType; quote?: string }[] {
  let raw: unknown;
  try {
    raw = parseYaml(input);
  } catch (e) {
    throw new SourceError(`the plan isn't valid YAML: ${(e as Error).message.split("\n")[0]}`);
  }
  if (!Array.isArray(raw) || !raw.length) throw new SourceError(`the plan is a list of stages, in order: ${PLAN_YAML_EXAMPLE}`);
  return raw.map((x, i) => {
    if (typeof x === "string" && x.trim()) return { name: x.trim() };
    if (x && typeof x === "object" && typeof (x as { name?: unknown }).name === "string" && (x as { name: string }).name.trim()) {
      const { name, type, quote } = x as { name: string; type?: string; quote?: unknown };
      return { name: name.trim(), ...(checkType(type ?? undefined) ? { type: type as StageType } : {}), ...(typeof quote === "string" && quote.trim() ? { quote: quote.trim() } : {}) };
    }
    throw new SourceError(`stage ${i + 1} of the plan needs a name: ${PLAN_YAML_EXAMPLE}`);
  });
}

/**
 * A plan read from the job ad: every stage needs the ad's own words, and code
 * checks each quote is there (as `jobs facts` does). A stage whose quote
 * isn't in the ad is dropped, never guessed.
 */
export function checkAdPlan(stages: { name: string; type?: StageType; quote?: string }[], adText: string): { kept: { name: string; type?: StageType; quote: string }[]; dropped: { name: string; why: string }[] } {
  const kept: { name: string; type?: StageType; quote: string }[] = [];
  const dropped: { name: string; why: string }[] = [];
  for (const s of stages) {
    if (!s.quote) {
      dropped.push({ name: s.name, why: "no quote from the ad" });
      continue;
    }
    const m = findQuote(adText, s.quote);
    if (m.ok) kept.push({ ...s, quote: s.quote });
    else dropped.push({ name: s.name, why: `the quote is ${m.why}` });
  }
  return { kept, dropped };
}

export const AD_PLAN_YAML_EXAMPLE = `'[{name: "Call with the recruiter", type: screen, quote: "a 30-minute call with our recruiter"}, {name: "Take-home task", type: assessment, quote: "a short take-home exercise"}]'`;

export const PLAN_YAML_EXAMPLE = `'[{name: "Call with the recruiter", type: screen}, {name: "Technical interview with the team", type: interview}, {name: "Final with the CTO", type: final}]'`;

/** Events already recorded for an application. */
export async function readTrack(dir: string): Promise<TrackEvent[]> {
  try {
    return JSON.parse(await readFile(join(dir, TRACK_FILE), "utf8")) as TrackEvent[];
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw e;
  }
}

async function writeTrack(dir: string, events: TrackEvent[]): Promise<void> {
  await writeAtomic(join(dir, TRACK_FILE), JSON.stringify(events, null, 2) + "\n");
}

const clean = (s: string | undefined) => (s?.trim() ? s.trim() : undefined);

function checkType(t: string | undefined): StageType | undefined {
  if (t === undefined) return undefined;
  if (!(STAGE_TYPES as readonly string[]).includes(t)) throw new SourceError(`a stage's type is one of ${STAGE_TYPES.join(", ")} (its name stays theirs)`);
  return t as StageType;
}

const sameName = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/**
 * Folds the events into where the application stands. Events apply in the
 * order they were recorded; `at` is when they happened.
 */
export function trackState(events: TrackEvent[], sent: Sent[]): Tracked {
  const stages: Stage[] = [];
  const replies: Tracked["replies"] = [];
  const notes: Tracked["notes"] = [];
  const notesSent: Tracked["notesSent"] = [];
  const skipped: Tracked["skipped"] = [];
  const contacts: string[] = [];
  const debriefs: Tracked["debriefs"] = [];
  let planGiven = false;
  let planFrom: Tracked["planFrom"];
  let offer: Tracked["offer"];
  let ended: Tracked["ended"];
  const find = (id: string) => stages.find((s) => s.id === id);
  const place = (s: Stage, after: string | null | undefined) => {
    const i = stages.indexOf(s);
    if (i >= 0) stages.splice(i, 1);
    if (after === undefined) return void stages.push(s);
    if (after === null) return void stages.unshift(s);
    const j = stages.findIndex((x) => x.id === after);
    stages.splice(j < 0 ? stages.length : j + 1, 0, s);
  };
  const details = (s: Stage, e: StageDetails) => {
    for (const k of ["with", "format", "note"] as const) if (e[k] !== undefined) s[k] = e[k];
  };

  for (const e of events) {
    switch (e.kind) {
      case "reply":
        replies.push({ at: e.at, ...(e.from ? { from: e.from } : {}), ...(e.note ? { note: e.note } : {}) });
        break;
      case "plan":
        planGiven = true;
        planFrom = e.source;
        for (const p of e.stages) {
          if (find(p.id)) continue;
          place({ id: p.id, name: p.name, ...(p.type ? { type: p.type } : {}), ...(p.quote ? { quote: p.quote } : {}), status: "planned", planned: true, addedLater: false, history: [{ at: e.at, change: e.source === "ad" ? "planned, from the ad" : "planned" }] }, undefined);
        }
        break;
      case "stage-add": {
        const s: Stage = { id: e.id, name: e.name, ...(e.type ? { type: e.type } : {}), status: "planned", planned: false, addedLater: planGiven, history: [{ at: e.at, change: planGiven ? "added to the plan" : "added" }] };
        details(s, e);
        place(s, e.after);
        break;
      }
      case "stage": {
        const s = find(e.id);
        if (!s) break;
        s.status = e.status;
        if (e.on !== undefined) s.on = e.on;
        if (e.heardBy !== undefined) s.heardBy = e.heardBy;
        if (e.status === "done" || e.status === "passed" || e.status === "not-passed") s.doneAt ??= e.at.slice(0, 10);
        details(s, e);
        s.history.push({ at: e.at, change: e.status + (e.on ? ` for ${showDay(e.on)}` : "") });
        break;
      }
      case "stage-edit": {
        const s = find(e.id);
        if (!s) break;
        if (e.name !== undefined && e.name !== s.name) {
          s.history.push({ at: e.at, change: `renamed from "${s.name}"` });
          s.name = e.name;
        }
        if (e.type !== undefined) s.type = e.type;
        details(s, e);
        break;
      }
      case "stage-move": {
        const s = find(e.id);
        if (!s) break;
        place(s, e.after);
        s.history.push({ at: e.at, change: e.after === null ? "moved to the start" : `moved after ${find(e.after)?.name ?? e.after}` });
        break;
      }
      case "offer": {
        // A later offer event revises the one there: the deadline and terms given win, the rest stay.
        const m = e.terms || e.gone?.length ? mergeTerms(offer?.terms, e.terms ?? { other: [] }, e.gone) : undefined;
        const revisions = offer ? [...offer.revisions, ...(m?.changed.length ? [{ at: e.at, changed: m.changed }] : [])] : [];
        const deadline = e.deadline ?? e.terms?.deadline ?? (e.gone?.includes("deadline") ? undefined : offer?.deadline);
        const note = e.note ?? offer?.note;
        const terms = m?.terms ?? offer?.terms;
        offer = { at: offer?.at ?? e.at, ...(deadline ? { deadline } : {}), ...(note ? { note } : {}), ...(terms ? { terms } : {}), revisions };
        break;
      }
      case "end":
        ended = { at: e.at, outcome: e.outcome, ...(e.reason ? { reason: e.reason } : {}) };
        break;
      case "reopen":
        ended = undefined;
        // An offer that was declined or accepted doesn't come back with a reopen: it's recorded again if it's still there.
        offer = undefined;
        break;
      case "note":
        notes.push({ at: e.at, text: e.text });
        break;
      case "note-sent":
        notesSent.push({ at: e.at, note: e.note, ...(e.stage ? { stage: e.stage } : {}), ...(e.to ? { to: e.to } : {}), ...(e.version ? { version: e.version } : {}) });
        break;
      case "skip":
        skipped.push({ at: e.at, due: e.due, ...(e.stage ? { stage: e.stage } : {}) });
        break;
      case "contact":
        if (!contacts.some((c) => sameName(c, e.who))) contacts.push(e.who);
        break;
      case "debrief": {
        const { kind: _k, recorded: _r, ...d } = e;
        debriefs.push(d);
        break;
      }
    }
  }

  // A plan or a reply means the company is talking to them, sent through ojs or not.
  // A plan read from the ad isn't news from the company: only stages they were told of, or that happened, are.
  const started = replies.length > 0 || stages.some((s) => !s.quote || s.on || s.doneAt || s.status !== "planned");
  const state: AppState = ended ? "ended" : offer ? "offer" : started ? "in-process" : sent.length ? "sent" : "drafting";
  const next = stages.find((s) => s.status === "booked") ?? stages.find((s) => s.status === "planned");
  const days = [...sent.map((s) => s.at.slice(0, 10)), ...events.filter((e) => e.kind !== "skip").map((e) => e.at.slice(0, 10))].sort();
  return {
    state,
    sent,
    replies,
    stages,
    planGiven,
    ...(planFrom ? { planFrom } : {}),
    ...(offer ? { offer } : {}),
    ...(ended ? { ended } : {}),
    notes,
    notesSent,
    skipped,
    contacts,
    debriefs,
    ...(next && !ended ? { next } : {}),
    ...(days.length ? { lastActivity: days.at(-1)! } : {}),
    events,
  };
}

/** Where one application stands, from its folder. */
export async function tracked(dir: string): Promise<Tracked> {
  return trackState(await readTrack(dir), await readSent(dir));
}

/** The next free stage id: s1, s2, … never reused, even after a stage is cancelled. */
function nextIds(events: TrackEvent[], n: number): string[] {
  let max = 0;
  for (const e of events) {
    const ids = e.kind === "plan" ? e.stages.map((s) => s.id) : e.kind === "stage-add" ? [e.id] : [];
    for (const id of ids) max = Math.max(max, Number(id.slice(1)) || 0);
  }
  return Array.from({ length: n }, (_, i) => `s${max + i + 1}`);
}

/**
 * Finds a stage by id ("s2"), position ("2"), or name or part of one
 * ("technical"). Ambiguous or missing names are an error naming the stages.
 */
export function findStage(t: Tracked, ref: string): Stage {
  const r = ref.trim();
  const list = () => t.stages.map((s, i) => `${i + 1}. ${s.name} (${s.id})`).join("; ") || "none yet";
  const byId = t.stages.find((s) => s.id === r.toLowerCase());
  if (byId) return byId;
  if (/^\d+$/.test(r)) {
    const s = t.stages[Number(r) - 1];
    if (s) return s;
  }
  const exact = t.stages.filter((s) => sameName(s.name, r));
  if (exact.length === 1) return exact[0]!;
  const part = t.stages.filter((s) => s.name.toLowerCase().includes(r.toLowerCase()));
  if (part.length === 1) return part[0]!;
  throw new SourceError(part.length > 1 ? `"${ref}" could be ${part.map((s) => `${s.name} (${s.id})`).join(" or ")}: say which` : `no stage "${ref}". Stages: ${list()}`);
}

export interface TrackRecorded {
  event: TrackEvent;
  tracked: Tracked;
  /** Things worth saying back: a stage added after a plan, a "not passed" that may end it. */
  hints: string[];
}

/** Appends one event, after checking it makes sense against what's there. */
export async function recordEvent(dir: string, e: NewEvent, o: { now?: Date } = {}): Promise<TrackRecorded> {
  const now = o.now ?? new Date();
  const events = await readTrack(dir);
  const sent = await readSent(dir);
  const before = trackState(events, sent);
  const at = e.at ? parseDay(e.at, { what: "--on", now }) : today(now);
  if (at.slice(0, 10) > today(now)) throw new SourceError(`${at} hasn't happened yet: record it on the day, or book a stage with --on`);
  const hints: string[] = [];
  const event = { ...e, at, recorded: now.toISOString() } as TrackEvent;

  if (before.ended && event.kind !== "reopen" && event.kind !== "note" && event.kind !== "note-sent" && event.kind !== "contact" && event.kind !== "debrief")
    throw new SourceError(`this application ended (${OUTCOME_TEXT[before.ended.outcome]}, ${before.ended.at}). If it's started again, reopen it first: ojs track <id> reopen`);

  switch (event.kind) {
    case "plan": {
      if (!event.stages.length) throw new SourceError("a plan needs at least one stage");
      const fresh = event.stages.filter((s) => !before.stages.some((x) => sameName(x.name, s.name)));
      const kept = event.stages.length - fresh.length;
      const ids = nextIds(events, fresh.length);
      if (event.source === "ad" && event.stages.some((s) => !s.quote?.trim())) throw new SourceError("a plan from the ad needs the ad's words for each stage (checkAdPlan)");
      event.stages = fresh.map((s, i) => ({ id: ids[i]!, name: s.name.trim(), ...(checkType(s.type) ? { type: s.type } : {}), ...(s.quote?.trim() ? { quote: s.quote.trim() } : {}) }));
      if (kept) hints.push(`${kept} of those stages ${kept === 1 ? "was" : "were"} already there and kept as they are`);
      if (!event.stages.length) throw new SourceError("every stage in that plan is already there: nothing to add");
      break;
    }
    case "stage-add": {
      if (!event.name?.trim()) throw new SourceError("a stage needs a name, in their words");
      if (before.stages.some((s) => sameName(s.name, event.name))) throw new SourceError(`there's already a stage called "${event.name}": rename one, or record this one under it`);
      event.name = event.name.trim();
      event.id = nextIds(events, 1)[0]!;
      checkType(event.type);
      if (event.after) event.after = findStage(before, event.after).id;
      if (before.planGiven) hints.push(before.planFrom === "ad" ? "added to the plan the ad gave" : "added to the plan they were given: the company added a round");
      break;
    }
    case "stage": {
      const s = findStage(before, event.id);
      event.id = s.id;
      if (event.status === "booked" && !event.on && !s.on) throw new SourceError("a booked stage needs its date: --on YYYY-MM-DD (or YYYY-MM-DDTHH:MM)");
      if (event.on) event.on = parseDay(event.on, { what: "--on", time: true, now });
      if (event.heardBy) event.heardBy = parseDay(event.heardBy, { what: "--heard-by", now });
      if ((event.status === "done" || event.status === "passed" || event.status === "not-passed") && (event.on ?? s.on ?? "").slice(0, 10) > today(now))
        throw new SourceError(`${s.name} is booked for ${event.on ?? s.on}: it can't be ${event.status} yet`);
      if (event.status === "not-passed") hints.push("if this ends the application, record it: ojs track <id> end rejected (only when they say so)");
      if (event.status === "booked") {
        const later = before.stages.slice(before.stages.indexOf(s) + 1).filter((x) => x.status === "done" || x.status === "passed");
        if (later.length) hints.push(`a later stage (${later[0]!.name}) is already done: move this one if the order changed`);
      }
      break;
    }
    case "stage-edit": {
      const s = findStage(before, event.id);
      event.id = s.id;
      checkType(event.type);
      if (event.name !== undefined) {
        event.name = event.name.trim();
        if (!event.name) throw new SourceError("a stage needs a name");
        if (before.stages.some((x) => x !== s && sameName(x.name, event.name!))) throw new SourceError(`there's already a stage called "${event.name}"`);
      }
      break;
    }
    case "stage-move": {
      const s = findStage(before, event.id);
      event.id = s.id;
      if (event.after !== null) {
        const a = findStage(before, event.after);
        if (a.id === s.id) throw new SourceError("a stage can't move after itself");
        event.after = a.id;
      }
      break;
    }
    case "offer": {
      if (event.terms) {
        const r = OfferTerms.safeParse(event.terms);
        if (!r.success) throw new SourceError(`those terms aren't valid: ${r.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}`);
        event.terms = r.data;
        if (r.data.deadline) {
          event.deadline ??= r.data.deadline;
          delete event.terms.deadline;
        }
      }
      if (event.gone) {
        const odd = event.gone.filter((k) => !(GONE_KEYS as readonly string[]).includes(k));
        if (odd.length) throw new SourceError(`these aren't terms that can be taken off: ${odd.join(", ")}`);
        if (!before.offer || !event.gone.length) delete event.gone;
      }
      if (event.deadline) event.deadline = parseDay(event.deadline, { what: "--deadline", now });
      if (before.offer) {
        const m = event.terms || event.gone ? mergeTerms(before.offer.terms, event.terms ?? { other: [] }, event.gone) : undefined;
        hints.push(m?.changed.length ? `the offer changed: ${m.changed.map((k) => TERM_NAMES[k]).join(", ")} (the rest stay as they were)` : "an offer was already recorded: this updates it");
      }
      if (event.deadline && event.deadline < event.at.slice(0, 10)) hints.push(`the deadline ${event.deadline} has passed: check it with them`);
      break;
    }
    case "end":
      if (!(OUTCOMES as readonly string[]).includes(event.outcome)) throw new SourceError(`an application ends one of these ways: ${OUTCOMES.join(", ")}`);
      if ((event.outcome === "accepted" || event.outcome === "declined") && !before.offer) hints.push("there was no offer recorded: add it first if there was one (ojs track <id> offer)");
      break;
    case "reopen":
      if (!before.ended) throw new SourceError("this application hasn't ended: nothing to reopen");
      break;
    case "note":
      if (!event.text?.trim()) throw new SourceError("a note needs some text");
      break;
    case "note-sent":
      if (!(NOTE_KINDS as readonly string[]).includes(event.note)) throw new SourceError(`a note sent is one of ${NOTE_KINDS.join(", ")}`);
      if (event.stage) event.stage = findStage(before, event.stage).id;
      // A check-in during the process is about the stage they're waiting on.
      if (event.note === "checkin" && !event.stage) {
        const waiting = [...before.stages].reverse().find((s) => s.status === "done");
        if (waiting) event.stage = waiting.id;
      }
      if (event.note === "thanks" && !event.stage) {
        const last = [...before.stages].reverse().find((s) => s.doneAt);
        if (last) event.stage = last.id;
      }
      if (event.note === "withdraw" && !before.ended) hints.push("if they've withdrawn, record it too: ojs track <id> end withdrew");
      break;
    case "skip":
      if (!(SKIPPABLE as readonly string[]).includes(event.due)) throw new SourceError(`what can be left out: ${SKIPPABLE.join(", ")}`);
      if (event.stage) event.stage = findStage(before, event.stage).id;
      if (!event.stage && (event.due === "thanks" || event.due === "prepare")) throw new SourceError(`say which stage the ${event.due === "thanks" ? "thank-you" : "reminder"} was for`);
      break;
    case "contact":
      if (!event.who?.trim()) throw new SourceError("say who: a name and how to reach them, as they give it");
      if (before.contacts.some((c) => sameName(c, event.who))) throw new SourceError(`${event.who.trim()} is already there`);
      break;
    case "debrief": {
      const s = findStage(before, event.stage);
      event.stage = s.id;
      if (s.on && s.on.slice(0, 10) > event.at.slice(0, 10)) throw new SourceError(`${s.name} is booked for ${showDay(s.on)}: a debrief comes after it`);
      const ev = event as unknown as Record<string, unknown>;
      for (const k of ["asked", "told", "claims", "promised", "cared"] as const) {
        const v = ev[k];
        if (v === undefined) continue;
        if (!Array.isArray(v) || v.some((x) => typeof x !== "string")) throw new SourceError(`${k} is a list of short lines`);
        const kept = (v as string[]).map((x) => x.trim()).filter(Boolean);
        if (kept.length) ev[k] = kept;
        else delete ev[k];
      }
      if (!["asked", "told", "claims", "promised", "cared", "went", "note"].some((k) => ev[k] !== undefined && String(ev[k]).trim())) throw new SourceError("a debrief needs something: what was asked, stories told, claims, promises, or how it went");
      if (before.debriefs.some((d) => d.stage === s.id)) hints.push(`there's already a debrief for ${s.name}: both are kept`);
      if (s.status === "booked" || s.status === "planned") hints.push(`${s.name} is still ${s.status}: record how it went too (ojs track <id> stage ${s.id} done)`);
      break;
    }
  }

  for (const k of ["note", "with", "format", "reason", "from", "to", "who", "text", "went"] as const) {
    const ev = event as unknown as Record<string, unknown>;
    if (typeof ev[k] === "string") {
      const v = clean(ev[k] as string);
      if (v === undefined) delete ev[k];
      else ev[k] = v;
    }
  }

  const all = [...events, event];
  await writeTrack(dir, all);
  return { event, tracked: trackState(all, sent), hints };
}

/** Takes back the last recorded event. Sending (sent.json) isn't undone here. */
export async function undoTrack(dir: string, o: { yes?: boolean } = {}): Promise<{ event?: TrackEvent; done: boolean; tracked: Tracked }> {
  const events = await readTrack(dir);
  const sent = await readSent(dir);
  const last = events.at(-1);
  if (!last || !o.yes) return { ...(last ? { event: last } : {}), done: false, tracked: trackState(events, sent) };
  const rest = events.slice(0, -1);
  await writeTrack(dir, rest);
  return { event: last, done: true, tracked: trackState(rest, sent) };
}

/** One event in plain words. */
export function describeEvent(e: TrackEvent, t?: Tracked): string {
  const name = (id: string) => t?.stages.find((s) => s.id === id)?.name ?? id;
  switch (e.kind) {
    case "reply":
      return `a reply${e.from ? ` from ${e.from}` : ""}${e.note ? `: ${e.note}` : ""}`;
    case "plan":
      return `the plan${e.source === "ad" ? " from the ad" : ""}: ${e.stages.map((s) => s.name).join(", then ")}`;
    case "stage-add":
      return `a stage added: ${e.name}`;
    case "stage":
      return `${name(e.id)}: ${e.status}${e.on ? ` for ${showDay(e.on)}` : ""}${e.heardBy ? `, answer by ${e.heardBy}` : ""}`;
    case "stage-edit":
      return `${name(e.id)} changed${e.name ? ` (now "${e.name}")` : ""}`;
    case "stage-move":
      return `${name(e.id)} moved ${e.after === null ? "to the start" : `after ${name(e.after)}`}`;
    case "offer":
      return `an offer${e.terms?.base ? ` (base ${e.terms.base.amount.toLocaleString("en-GB")}${e.terms.currency && e.terms.currency !== "GBP" ? ` ${e.terms.currency}` : ""})` : ""}${e.deadline ? `, answer by ${e.deadline}` : ""}`;
    case "end":
      return `ended: ${OUTCOME_TEXT[e.outcome]}${e.reason ? ` (${e.reason})` : ""}`;
    case "reopen":
      return "reopened";
    case "note":
      return `a note: ${e.text}`;
    case "note-sent":
      return `${NOTE_TEXT[e.note]} sent${e.stage ? ` after ${name(e.stage)}` : ""}${e.to ? ` to ${e.to}` : ""}`;
    case "skip":
      return `${SKIP_TEXT[e.due]}${e.stage ? ` (${name(e.stage)})` : ""}`;
    case "contact":
      return `someone to write to: ${e.who}`;
    case "debrief":
      return `a debrief after ${name(e.stage)}${debriefBits(e).length ? `: ${debriefBits(e).join(", ")}` : ""}`;
  }
}

export const NOTE_TEXT: Record<NoteKind, string> = {
  checkin: "a check-in",
  thanks: "a thank-you",
  reply: "an answer",
  withdraw: "a withdrawal",
  adjustments: "a request for adjustments",
  time: "a request for time to decide",
  written: "a request for the offer in writing",
  counter: "a counter",
  terms: "a question about other terms",
  accept: "an acceptance",
  decline: "a decline",
  extend: "a request for more time",
  "counter-offer": "an answer to a counter-offer",
};

const debriefBits = (d: Debrief) =>
  [
    d.asked?.length ? `${d.asked.length} question${d.asked.length === 1 ? "" : "s"}` : "",
    d.told?.length ? `told ${d.told.join(", ")}` : "",
    d.promised?.length ? `promised ${d.promised.join("; ")}` : "",
  ].filter(Boolean);

/** "2026-12-10T10:00" as "2026-12-10 10:00". */
export const showDay = (d: string) => d.replace("T", " ");

/** Where it stands, in a few lines. */
export function trackText(t: Tracked): string[] {
  const lines: string[] = [];
  const last = t.sent.at(-1);
  const head =
    t.state === "ended" ? `Ended ${t.ended!.at}: ${OUTCOME_TEXT[t.ended!.outcome]}${t.ended!.reason ? ` (${t.ended!.reason})` : ""}.`
    : t.state === "offer" ? `An offer, ${t.offer!.at}${t.offer!.deadline ? `; answer by ${t.offer!.deadline}` : ""}.`
    : t.state === "in-process" ? "In process."
    : t.state === "sent" ? `Sent ${last!.at.slice(0, 10)} (${last!.how}), no reply yet.`
    : "Not sent yet.";
  lines.push(head);
  if (t.offer?.terms && t.state === "offer") lines.push(`Offer terms recorded: ${t.offer.terms.base ? `base ${t.offer.terms.base.amount.toLocaleString("en-GB")}` : "no base pay recorded yet"}${t.offer.revisions.length ? `; changed ${t.offer.revisions.length}× since` : ""}.`);
  if (last && t.state !== "sent") lines.push(`Sent ${last.at.slice(0, 10)} (${last.how}).`);
  for (const r of t.replies) lines.push(`Reply ${r.at}${r.from ? ` from ${r.from}` : ""}${r.note ? `: ${r.note}` : ""}`);
  if (t.stages.length) {
    lines.push(t.planFrom === "ad" ? "Stages (as the job ad describes them, and any added since):" : t.planGiven ? "Stages (the plan they were given, and any added since):" : "Stages:");
    t.stages.forEach((s, i) => {
      const bits = [s.status + (s.on ? ` ${showDay(s.on)}` : ""), s.with ? `with ${s.with}` : "", s.format ?? "", s.heardBy ? `answer by ${s.heardBy}` : "", s.addedLater ? "added later" : ""].filter(Boolean);
      lines.push(`  ${i + 1}. ${s.name}${s.type ? ` [${s.type}]` : ""}: ${bits.join(", ")}${s.note ? `. ${s.note}` : ""}`);
    });
  }
  for (const n of t.notesSent) lines.push(`Sent ${n.at}: ${NOTE_TEXT[n.note]}${n.stage ? ` after ${t.stages.find((s) => s.id === n.stage)?.name ?? n.stage}` : ""}${n.to ? ` to ${n.to}` : ""}`);
  for (const d of t.debriefs) lines.push(`Debrief ${d.at} after ${t.stages.find((s) => s.id === d.stage)?.name ?? d.stage}${debriefBits(d).length ? `: ${debriefBits(d).join(", ")}` : ""}${d.went ? `. ${d.went}` : ""}`);
  if (t.contacts.length) lines.push(`To write to: ${t.contacts.join("; ")}`);
  for (const n of t.notes) lines.push(`Note ${n.at}: ${n.text}`);
  if (t.next && t.state !== "ended") lines.push(`Next: ${t.next.name}${t.next.on ? ` on ${showDay(t.next.on)}` : ""}.`);
  return lines;
}
