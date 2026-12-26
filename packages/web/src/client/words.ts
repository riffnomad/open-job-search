/** What happened and what's due, said to the person. Core's own wording is for their agent. */
import type { DueItem, Task } from "./api.ts";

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

/** A step's words with its terminal commands left out, said to the person: core writes them for their agent. */
export function toYou(s: string): string {
  return s
    .replace(/\s*\([^()]*`ojs[^()]*\)/g, "")
    .replace(/:? `ojs [^`]*`/g, "")
    .replace(/\bon their word\b/g, "when you say so")
    .replace(/\bthey(?='(?:ve|re|d|ll)\b)|\bthey\b/g, "you")
    .replace(/\btheir\b/g, "your");
}

/** What core suggests to the agent, as something the person can do. The first that matches; "" leaves it out. */
const SUGGESTED: [RegExp, string][] = [
  [/^Import (.+) \(new or changed in documents\/\)$/, "Read $1, which is new or has changed"],
  [/^Ask why they want (".+")$/, "Say why you want $1"],
  [/^Build the titles to search for (".+"): .*$/, "Choose the job titles to look for in $1"],
  [/^".+": ask about titles .*$/, ""],
  [/^Assess how well the profile backs (".+")$/, "See how well your profile backs $1"],
  [/^(".+"): the profile has .+ since its fit was assessed.*$/, "Your profile has changed: see again how well it backs $1"],
  [/^This search has no titles .*$/, "Choose the job titles this search looks for"],
  [/^Where and how they want to work (.*)$/, "Say where and how you want to work $1"],
  [/^Talk about pay: .*$/, "Say what pay you're after"],
  [/^Agree a salary minimum: .*$/, "Set the least pay you'd accept"],
  [/^Ask if anything would rule a job out$/, "Say if anything would rule a job out"],
  [/^Ask why: (.+)$/, "Say why these matter to you: $1"],
  [/^Pick the job boards .*$/, "Choose your job boards and look for jobs"],
  [/^Some jobs still need reading or judging: .*$/, "Some jobs haven't been judged yet"],
  [/^Go through the strong and good jobs .*$/, "Look through the strong and good jobs"],
  [/^Save the ones they'd apply to .*$/, "Save the ones you'd apply to"],
  [/^They've dismissed (\d+ jobs) as .*$/, ""],
  [/^Before finishing, make a plan .*$/, "Make a plan for looking again"],
  [/^The plan is due: .*$/, "It's time to look for new jobs again"],
  [/^(.+ closed before) they applied: .*$/, "$1 you applied"],
  [/^(.+ closes on \S+): start it first.*$/, "$1: start it first if you still want it"],
  [/^(.+ not seen open for over \d+ days): .*$/, "$1: check they're still open"],
  [/^Start the next saved job, (.+): `ojs .*$/, "Start the next saved job, $1"],
  [/^(.+) is ready: go through it with them.*$/, ""],
];

/** A suggestion for the person, or undefined when it only means something to the agent. */
export function suggestionSays(s: string): string | undefined {
  for (const [re, say] of SUGGESTED) if (re.test(s)) return s.replace(re, say) || undefined;
  return /`ojs |^Ask |\bthem\b|\bskill\)/.test(s) ? undefined : toYou(s);
}

export interface TaskGroup {
  title: string;
  /** The one to show: running if any is, else the latest. */
  task: Task;
  times: number;
}

/** AI work under the same name, together, newest first: every turn of a conversation is a task of its own. */
export function groupTasks(tasks: Task[]): TaskGroup[] {
  const groups = new Map<string, TaskGroup>();
  for (const t of tasks) {
    const title = t.kind.startsWith("talk-") ? `Talking about ${t.title.replace(/^Role: /, "").replace(/^(What|Roles) /, (w) => w.toLowerCase())}` : t.title;
    const g = groups.get(`${t.kind} ${title}`);
    if (!g) groups.set(`${t.kind} ${title}`, { title, task: t, times: 1 });
    else {
      g.times++;
      if (t.status === "running" && g.task.status !== "running") g.task = t;
    }
  }
  return [...groups.values()];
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
