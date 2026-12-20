/** What happened and what's due, said to the person. Core's own wording is for their agent. */
import type { DueItem } from "./api.ts";

export type Outcome = "accepted" | "declined" | "rejected" | "withdrew" | "no-reply" | "job-closed";
export type StageStatus = "planned" | "booked" | "done" | "passed" | "not-passed" | "skipped" | "cancelled";

export const OUTCOME: Record<Outcome, string> = {
  accepted: "You accepted an offer",
  declined: "You turned down an offer",
  rejected: "They said no",
  withdrew: "You withdrew",
  "no-reply": "No reply, and you've stopped waiting",
  "job-closed": "The job closed",
};

export const STATUS: Record<StageStatus, string> = {
  planned: "Still to come",
  booked: "Booked",
  done: "Done, waiting to hear",
  passed: "You're through",
  "not-passed": "Not taken further",
  skipped: "Skipped",
  cancelled: "Cancelled",
};

const NOTE: Record<string, string> = {
  checkin: "a check-in",
  thanks: "a thank-you",
  reply: "an answer",
  withdraw: "a note to withdraw",
  adjustments: "a request for adjustments",
  time: "a request for time to decide",
  written: "a request for the offer in writing",
  counter: "a counter-offer",
  terms: "a question about the terms",
  accept: "an acceptance",
  decline: "a note to decline",
  extend: "a request for more time",
  "counter-offer": "an answer to a counter-offer",
};

/** "Thursday 24 December, 10:00", with the year when it isn't this one. */
export function day(on: string, now: Date = new Date()): string {
  const local = on.length > 16 ? new Date(on) : new Date(`${on.slice(0, 10)}T00:00:00`);
  const date = local.toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long", ...(local.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }) });
  return on.length === 16 ? `${date}, ${on.slice(11)}` : date;
}

/** How long ago a day was: "today", "yesterday", "12 days ago". */
export function ago(at: string, now: Date = new Date()): string {
  const on = at.length > 10 ? new Date(at) : new Date(`${at}T00:00:00`);
  const n = Math.round((Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()) - Date.UTC(on.getFullYear(), on.getMonth(), on.getDate())) / 86_400_000);
  return n <= 0 ? "today" : n === 1 ? "yesterday" : `${n} days ago`;
}

/** What's due, in a sentence. */
export function dueSays(d: DueItem & { at?: string }): string {
  const stage = d.stage?.name;
  switch (d.kind) {
    case "checkin":
      return `${stage ? `no word since “${stage}”` : "no reply yet"}. ${d.nobody ? "A short check-in would help, if you can find someone to write to." : "It's a good time for a short check-in."}`;
    case "thanks":
      return `a thank-you after “${stage}”, if you'd like to send one.`;
    case "prepare":
      return `“${stage}” is on ${day(d.at ?? d.until ?? d.on)}. Time to prepare, and to check how you'll join.`;
    case "how-did-it-go":
      return `“${stage}”${d.at ? ` was booked for ${day(d.at)}` : ""}. How did it go?`;
    case "offer-deadline":
      return `they need an answer on the offer by ${day(d.until ?? d.on)}.`;
    case "ask-no-reply":
      return "it's been quiet for weeks. Keep waiting, or stop? Silence isn't a no, so it's up to you.";
    case "apply-by":
      return `applications close on ${day(d.until ?? d.on)}, and you haven't sent it yet.`;
  }
}

/** The same in a few words, for a card. */
export function dueShort(d: DueItem): string {
  const stage = d.stage?.name;
  switch (d.kind) {
    case "checkin":
      return d.nobody ? "a check-in, if you can find someone to write to" : "a short check-in";
    case "thanks":
      return `a thank-you after “${stage}”`;
    case "prepare":
      return `time to prepare for “${stage}”`;
    case "how-did-it-go":
      return `how did “${stage}” go?`;
    case "offer-deadline":
      return "your answer on the offer";
    case "ask-no-reply":
      return "quiet for weeks: keep waiting, or stop?";
    case "apply-by":
      return `applications close on ${day(d.until ?? d.on)}`;
  }
}

export interface TrackEvent {
  kind: string;
  at: string;
  id?: string;
  name?: string;
  status?: StageStatus;
  on?: string;
  heardBy?: string;
  from?: string;
  who?: string;
  note?: string;
  text?: string;
  stage?: string;
  stages?: { name: string }[];
  source?: "told" | "ad";
  after?: string | null;
  deadline?: string;
  terms?: object;
  gone?: string[];
  outcome?: Outcome;
  reason?: string;
  due?: string;
  to?: string;
}

/** One thing that happened, in a line. */
export function eventSays(e: TrackEvent, stages: { id: string; name: string }[]): string {
  const name = (id?: string | null) => `“${stages.find((s) => s.id === id)?.name ?? "a stage"}”`;
  const more = (s?: string) => (s ? `: ${s}` : "");
  switch (e.kind) {
    case "reply":
      return `They replied${e.from ? ` (${e.from})` : ""}${more(e.note)}`;
    case "plan":
      return `${e.source === "ad" ? "The stages, from the ad" : "The stages they told you"}: ${(e.stages ?? []).map((s) => s.name).join(", then ")}`;
    case "stage-add":
      return `A stage added: “${e.name}”`;
    case "stage":
      return `${name(e.id)}: ${(STATUS[e.status!] ?? "changed").toLowerCase()}${e.on ? ` for ${day(e.on)}` : ""}${e.heardBy ? `, answer by ${day(e.heardBy)}` : ""}${more(e.note)}`;
    case "stage-edit":
      return `${name(e.id)} changed`;
    case "stage-move":
      return `${name(e.id)} moved ${e.after === null ? "to the start" : `after ${name(e.after)}`}`;
    case "offer":
      return `${e.terms || e.gone ? "The offer's terms" : "An offer"}${e.deadline ? `, answer by ${day(e.deadline)}` : ""}${more(e.note)}`;
    case "end":
      return `${OUTCOME[e.outcome!] ?? "It ended"}${more(e.reason)}`;
    case "reopen":
      return "Started again";
    case "note":
      return `A note: ${e.text}`;
    case "note-sent":
      return `You sent ${NOTE[e.note ?? ""] ?? "a note"}${e.stage ? ` after ${name(e.stage)}` : ""}${e.to ? ` to ${e.to}` : ""}`;
    case "skip":
      return e.due === "ask-no-reply" ? "You chose to keep waiting" : e.due === "prepare" ? `Reminder for ${name(e.stage)} put away` : `You chose not to send ${NOTE[e.due ?? ""] ?? "a note"}${e.stage ? ` after ${name(e.stage)}` : " this time"}`;
    case "contact":
      return `Someone to write to: ${e.who}`;
    case "debrief":
      return `What you remember of ${name(e.stage)}, noted`;
    default:
      return "Something was recorded";
  }
}
