/**
 * What's due on an application: a check-in, a thank-you, a reminder before a
 * stage or an offer's deadline. Worked out from the events and today's date,
 * in working days (Monday to Friday; public holidays aren't known). Code
 * only; nothing is sent, and silence never ends an application by itself.
 *
 * The defaults come from hiring surveys and career advice: a check-in about
 * a week and a half after sending and at most two, a thank-you after each
 * stage, a check-in a couple of days after a promised answer date or about a
 * week after a stage with none. Each can be changed per person
 * (`reminders` in their usual preferences), and any one of them can be left
 * out ("not this time"): a check-in left out counts as one of the two, and
 * "stop waiting?" is asked again only after as long again.
 */
import { existsSync } from "node:fs";
import { basename } from "node:path";
import type { NoteKind } from "./draft.ts";
import { termNumbers, termsText } from "../offers/terms.ts";
import { roleWithAds } from "../jobs/adtext.ts";
import type { Band } from "../jobs/combine.ts";
import { savedFit } from "../jobs/searchfit.ts";
import { openStore, storePath } from "../jobs/store.ts";
import { loadContacts } from "../network/contacts.ts";
import { workspaceMatcher } from "../network/jobs.ts";
import { knownAt } from "../network/wayin.ts";
import { REMINDER_DEFAULTS, type Reminders } from "../preferences.ts";
import { loadUsualPreferences } from "../search.ts";
import { applications } from "./store.ts";
import { showDay, type Skippable, today, tracked, type Stage, type Tracked } from "./track.ts";

export type DueKind = "checkin" | "thanks" | "prepare" | "how-did-it-go" | "offer-deadline" | "ask-no-reply" | "apply-by";

export interface Due {
  kind: DueKind;
  /** The day it's due. */
  on: string;
  /** After this day it isn't worth doing any more (a thank-you, a reminder before a stage). */
  until?: string;
  stage?: { id: string; name: string };
  /** In plain words, for the person. */
  what: string;
  /** The note to draft for it, if any: ojs apply draft <id> --kind <note>. */
  note?: NoteKind;
  /** Who they could write to, as recorded. */
  to: string[];
  /** A check-in with nobody to write to: a contact at the company could help. */
  nobody?: boolean;
}

const date = (s: string) => new Date(`${s.slice(0, 10)}T00:00:00Z`);
const day = (d: Date) => d.toISOString().slice(0, 10);

/** A day plus n calendar days (n may be negative). */
export function addDays(from: string, n: number): string {
  const d = date(from);
  d.setUTCDate(d.getUTCDate() + n);
  return day(d);
}

/** A day plus n working days, Monday to Friday (n may be negative). */
export function addWorkingDays(from: string, n: number): string {
  const d = date(from);
  const step = n < 0 ? -1 : 1;
  for (let left = Math.abs(n); left > 0; ) {
    d.setUTCDate(d.getUTCDate() + step);
    const w = d.getUTCDay();
    if (w !== 0 && w !== 6) left--;
  }
  return day(d);
}

/** Their reminder settings, with the defaults for anything they haven't set. */
export function reminderSettings(r?: Partial<Reminders>): Reminders {
  return { ...REMINDER_DEFAULTS, ...(r ?? {}) };
}

const uniq = (xs: (string | undefined)[]) => {
  const out: string[] = [];
  for (const x of xs) if (x?.trim() && !out.some((y) => y.toLowerCase() === x.trim().toLowerCase())) out.push(x.trim());
  return out;
};

/** Who they could write to: people they've added, whoever replied, and contacts they know at the company. */
export function writeTo(t: Tracked, known: string[] = []): string[] {
  return uniq([...t.contacts, ...t.replies.map((r) => r.from), ...known]);
}

/**
 * Everything still to come on one application, due or not yet: callers
 * filter with `isDue`. Nothing for an ended application or one not sent.
 */
export function dueFor(t: Tracked, o: { reminders?: Partial<Reminders>; known?: string[]; closesAt?: string } = {}): Due[] {
  // Not sent yet: only the ad's closing date, a few working days ahead.
  if (t.state === "drafting")
    return o.closesAt ? [{ kind: "apply-by", on: addWorkingDays(o.closesAt, -APPLY_BY_DAYS), until: o.closesAt, what: `applications close on ${o.closesAt}: finish and send it before then, if they still want it`, to: [] }] : [];
  if (t.state === "ended") return [];
  const R = reminderSettings(o.reminders);
  const to = writeTo(t, o.known);
  const out: Due[] = [];
  const of = (s: Stage) => ({ id: s.id, name: s.name });
  const checkin = (on: string, what: string, s?: Stage) => out.push({ kind: "checkin", on, what, note: "checkin", to, ...(s ? { stage: of(s) } : {}), ...(to.length ? {} : { nobody: true }) });
  // Check-ins sent, or left out on their word.
  const checkins = (from: string, stage?: string) =>
    [...t.notesSent.filter((n) => n.note === "checkin").map((n) => ({ ...n, sent: true })), ...t.skipped.filter((x) => x.due === "checkin").map((x) => ({ ...x, sent: false }))]
      .filter((n) => n.at.slice(0, 10) >= from && (stage ? n.stage === stage : !n.stage))
      .sort((a, b) => a.at.localeCompare(b.at));
  const left = (due: Skippable, stage?: string) => t.skipped.filter((x) => x.due === due && x.stage === stage).map((x) => x.at.slice(0, 10)).sort().at(-1);

  const sentDay = t.sent[0]?.at.slice(0, 10);
  if (t.state === "sent" && sentDay) {
    const done = checkins(sentDay);
    if (R.checkin && !done.length) checkin(addWorkingDays(sentDay, R.checkin), `no reply ${R.checkin} working days after sending: a short check-in`);
    else if (R.checkin && R.secondCheckin && done.length === 1) checkin(addWorkingDays(done[0]!.at, R.secondCheckin), done[0]!.sent ? "still no reply after one check-in: one more, then stop" : "still no reply: a short check-in, then stop");
    if (R.askNoReply) {
      const weeks = R.askNoReply % 7 ? `${R.askNoReply} days` : `${R.askNoReply / 7} weeks`;
      const waiting = left("ask-no-reply");
      out.push({ kind: "ask-no-reply", on: addDays(waiting ?? sentDay, R.askNoReply), what: `${weeks} ${waiting ? "more " : ""}with no reply: ask whether they'd like to stop waiting (only on their word: end no-reply)`, to: [] });
    }
  }

  for (const s of t.stages) {
    if (s.status === "booked" && s.on) {
      const d = s.on.slice(0, 10);
      // Booked again for a later day, it's worth saying again.
      if (R.dayBefore && (left("prepare", s.id) ?? "") < addDays(d, -1)) out.push({ kind: "prepare", on: addDays(d, -1), until: d, stage: of(s), what: `${s.name} is on ${showDay(s.on)}: time to prepare, and to check the time and how to join`, to: [] });
      out.push({ kind: "how-did-it-go", on: addDays(d, 1), stage: of(s), what: `${s.name} was booked for ${showDay(s.on)}: ask how it went, then record it`, to: [] });
    }
    if (s.doneAt && (s.status === "done" || s.status === "passed") && R.thanks && !t.notesSent.some((n) => n.note === "thanks" && n.stage === s.id) && !left("thanks", s.id))
      out.push({ kind: "thanks", on: s.doneAt, until: addWorkingDays(s.doneAt, 2), stage: of(s), note: "thanks", what: `a thank-you after ${s.name}${s.with ? ` (with ${s.with})` : ""}, if they'd like to send one`, to });
    if (s.status === "done" && s.doneAt) {
      const heard = t.replies.some((r) => r.at.slice(0, 10) > s.doneAt!);
      if (!heard && !checkins(s.doneAt, s.id).length) {
        if (s.heardBy && R.afterHeardBy) checkin(addWorkingDays(s.heardBy, R.afterHeardBy), `they said they'd answer about ${s.name} by ${s.heardBy}: a check-in`, s);
        else if (!s.heardBy && R.afterStage) checkin(addWorkingDays(s.doneAt, R.afterStage), `no word since ${s.name} on ${s.doneAt}: a check-in`, s);
      }
    }
  }

  if (t.state === "offer" && t.offer?.deadline && R.offerDeadline)
    out.push({ kind: "offer-deadline", on: addDays(t.offer.deadline, -R.offerDeadline), until: t.offer.deadline, what: `the offer needs an answer by ${t.offer.deadline}`, to: [] });

  return out.sort((a, b) => a.on.localeCompare(b.on));
}

/** Working days before an ad's closing date to say an unsent application is due. */
export const APPLY_BY_DAYS = 3;

/** Due today or overdue, and still worth doing. */
export const isDue = (d: Due, today: string): boolean => d.on <= today && (!d.until || d.until >= today);

const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

/**
 * What code knows about an application, for checking a note: stage names and
 * dates, the people they've dealt with, and the day and month names a date is
 * written with. Lines about the process cite no profile entry; their names
 * and numbers must be among these, or the person checks them.
 */
export function noteKnown(t: Tracked): string[] {
  const days = uniq([...t.sent.map((s) => s.at), ...t.events.map((e) => e.at), ...t.stages.flatMap((s) => [s.on, s.heardBy, s.doneAt]), t.offer?.deadline, t.offer?.terms?.start?.on.match(/^\d{4}-\d{2}-\d{2}$/)?.[0]].map((d) => d?.slice(0, 10)));
  const spoken = days.map((d) => {
    const x = date(d);
    return `${d} ${x.getUTCDate()} ${MONTHS[x.getUTCMonth()]} ${x.getUTCFullYear()}`;
  });
  const times = t.stages.map((s) => (s.on?.includes("T") ? s.on.slice(11) : undefined));
  // What they told us after a stage: who it was with, what was asked and discussed, so a thank-you can name it.
  const debriefs = t.debriefs.flatMap((d) => [d.with, ...(d.asked ?? []), ...(d.cared ?? []), ...(d.promised ?? []), d.note]);
  // The offer's terms, so a note about it can say them back.
  const offer = t.offer?.terms ? [...termNumbers(t.offer.terms).map((n) => n.toLocaleString("en-GB")), ...termsText(t.offer.terms)] : [];
  return uniq([...t.stages.flatMap((s) => [s.name, s.with, s.format]), ...debriefs, ...offer, ...t.contacts, ...t.replies.map((r) => r.from), ...t.sent.map((s) => s.how), ...spoken, ...times, ...WEEKDAYS, ...MONTHS]);
}

export interface Application {
  roleId: number;
  company: string;
  title: string;
  dir: string;
  tracked: Tracked;
  /** Every ad for it has closed (not a no: they may still be choosing). */
  adClosed: boolean;
  /** Everything still to come; `isDue` picks what's due today. */
  due: Due[];
  /** The band its saved fit gave, when it was judged: what they saw when they chose to apply. */
  band?: Band;
  /** Where the job was first found: a source id, or "self" for one added by hand. */
  source?: string;
  /** Who they could write to there. */
  people: string[];
  /** They had a saved contact at the company: a way in. */
  warm: boolean;
}

/**
 * Every application in one search, where it stands and what's coming, with
 * their reminder settings and the contacts they know at each company.
 */
export async function searchApplications(person: string, search: string, o: { store?: string } = {}): Promise<{ reminders: Reminders; applications: Application[] }> {
  const apps = await applications(person, basename(search));
  const reminders = reminderSettings((await loadUsualPreferences(person))?.reminders);
  if (!apps.length) return { reminders, applications: [] };
  const contacts = await loadContacts(person);
  const path = o.store ?? storePath();
  const store = existsSync(path) ? openStore(path) : undefined;
  try {
    const matcher = store && contacts.length ? workspaceMatcher(store, { contacts, roles: [] }) : undefined;
    const out: Application[] = [];
    for (const a of apps) {
      const t = await tracked(a.dir);
      const r = store ? roleWithAds(store, a.roleId) : undefined;
      const company = r?.company ?? a.folder;
      const known = matcher ? knownAt([company], contacts, matcher).filter((k) => k.match === "same").map((k) => `${k.name} (a contact${k.position ? `, ${k.position}` : ""})`) : [];
      const band = store ? savedFit(store, basename(person), basename(search), r?.roleId ?? a.roleId)?.band : undefined;
      const closesAt = r?.ads.filter((x) => !x.closedAt).map((x) => x.job.closesAt).filter((d): d is string => !!d).sort()[0];
      const source = r?.ads.length ? [...r.ads].sort((x, y) => x.firstSeen.localeCompare(y.firstSeen))[0]!.job.source : undefined;
      out.push({
        roleId: a.roleId,
        company,
        title: r?.title ?? "",
        dir: a.dir,
        tracked: t,
        adClosed: !!r && r.ads.length > 0 && r.ads.every((x) => x.closedAt),
        due: dueFor(t, { reminders, known, ...(closesAt ? { closesAt } : {}) }),
        ...(band ? { band } : {}),
        ...(source ? { source } : {}),
        people: writeTo(t, known),
        warm: known.length > 0,
      });
    }
    return { reminders, applications: out };
  } finally {
    store?.close();
  }
}

/** What's due today across a search's applications, soonest first. */
export function dueNow(apps: Application[], now: Date = new Date()): (Due & { roleId: number; company: string; title: string })[] {
  const d = today(now);
  return apps
    .flatMap((a) => a.due.filter((x) => isDue(x, d)).map((x) => ({ ...x, roleId: a.roleId, company: a.company, title: a.title })))
    .sort((a, b) => a.on.localeCompare(b.on));
}
