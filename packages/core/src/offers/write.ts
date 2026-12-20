/**
 * The configured AI as the writer of a note about an offer, for the web app:
 * asking for time, for it in writing, for more, about the terms, accepting,
 * declining, and answering an employer who offers more to keep them.
 *
 * The person picks the number and the reason. The AI is never shown their
 * minimum, target or current pay, is told to name no figure they didn't
 * give, and the checks hold a counter to the one they chose. Their own name
 * and everyone else's are hidden from it.
 */
import { SourceError } from "../jobs/source.ts";
import { generateObject } from "../llm/structured.ts";
import type { GenerateRequest, LLMProvider } from "../llm/types.ts";
import type { CheckResult } from "../apply/checks.ts";
import type { Draft, Line, OfferNoteKind } from "../apply/draft.ts";
import { type EvidencePack, packText } from "../apply/entries.ts";
import { hideNames, peopleOn } from "../apply/names.ts";
import { draftTwice, LineAnswer, NOTE_RULES, NoteAnswer, spoken } from "../apply/note.ts";
import { today, type Tracked } from "../apply/track.ts";
import type { OfferDraftContext } from "./drafts.ts";
import { money, termsText } from "./terms.ts";

export interface OfferNoteInput {
  kind: OfferNoteKind;
  pack: EvidencePack;
  tracked: Tracked;
  given: NonNullable<Draft["given"]>;
  reason?: Draft["reason"];
  offer: OfferDraftContext;
  samples?: string[];
  check: (d: Draft) => Promise<CheckResult>;
  call?: Pick<GenerateRequest, "signal" | "onEvent">;
  onStep?: (text: string) => void;
}

const ABOUT: Record<OfferNoteKind, string> = {
  time: "Asking for time to decide. Thank them for the offer, and say they'd like to take until the day given to decide, and will answer by then. Under 80 words.",
  written: "Asking for the offer in writing. Thank them, and ask for the full terms in writing before deciding: pay, pension, holiday, notice, probation and start date, and anything the person adds. Under 90 words.",
  counter: "Asking for more base pay. Thank them, say the person is keen on the role only if they say so, ask for the one figure given, and give their reason, every part of it, in their terms. A part about their experience is a line of its own, citing the entries behind it; with no entry behind it, say it in their words and cite nothing. Name no other amount, unless it's in their own reason. No range, no ultimatum, no apology, and no promise to accept unless they make one. Under 130 words.",
  terms: "Asking about terms other than pay. Thank them, then ask for what the person wants, each with its reason when they give one. Say what the offer has now only when it's in the terms given. Under 130 words.",
  accept: "Accepting the offer. Thank them and accept clearly. Say back the base pay and start date when they're among the terms in writing, and ask what comes next. Where one of those is only told, ask them to confirm it in writing rather than state it as settled. Under 100 words.",
  decline: "Declining the offer. Thank them for the offer and their time, decline clearly and kindly, and leave the door open. Give a reason only if the person gives one, in as few words. Under 80 words.",
  extend: "Asking to move the deadline. Thank them, say what the deadline is now, and ask if they could have until the day given. Give a reason only if the person gives one: never hint at one. Under 80 words.",
  "counter-offer": "An answer to their current employer, who has offered more to keep them. Thank them, say clearly what the person has decided (staying or leaving), and keep it warm. Never name the new company, the new job or its terms, and give no reason, last day or notice unless the person does. Under 90 words.",
};

const OWN = `- The person chose the figure, the day and the reason. Never suggest, round or add a figure, a day, a term or a reason of your own, and never say how they compare with what they want.
- Never mention another offer, or hint at one, unless the person does. Then say only what they say about it.`;

const WHY: Record<NonNullable<Draft["reason"]>, string> = {
  market: "what similar jobs pay",
  scope: "how much the job covers",
  competing: "another offer they have. Say that they have one, without naming the company or its terms unless they do",
  relational: "why this job matters to them, and that they want it to work for both sides",
};

const block = (tag: string, text: string) => `<${tag}>\n${text}\n</${tag}>`;
const tidy = (text: string) => text.replace(/[^\S\n]+/g, " ").trim();
const DAY = /\b\d{4}-\d{2}-\d{2}\b/g;

/** What's recorded, for the writer. Never their own numbers or what they earn now. */
export function offerNoteContext(i: Pick<OfferNoteInput, "kind" | "pack" | "tracked" | "given" | "reason" | "offer">): string {
  const { kind, pack, given } = i;
  const o = i.tracked.offer;
  const terms = i.offer.terms;
  const own = kind === "counter-offer";
  const facts = [
    `Today: ${spoken(today())}`,
    own ? "" : `The job: ${pack.job.title} at ${pack.job.company}`,
    pack.facts.name ? `Their name: ${pack.facts.name}` : "Their name: not given, so sign off without one",
    given.to ? `Writing to: ${given.to}` : "Writing to: no name given",
    !own && o ? `The offer came: ${spoken(o.at)}` : "",
    !own && o?.deadline ? `The company asked for an answer by: ${spoken(o.deadline)}` : "",
    given.on ? `The day the person will answer by: ${spoken(given.on)}` : "",
    kind === "counter" && given.number !== undefined ? `The base pay they're asking for: ${money(given.number, terms?.currency ?? i.offer.salary?.currency)} a ${terms?.period ?? "year"}` : "",
    kind === "counter" && i.reason ? `Their reason is ${WHY[i.reason]}` : "",
    own ? `What they've decided: ${given.staying ? "to stay" : "to leave"}` : "",
  ];
  const shown = terms && ["written", "counter", "terms", "accept"].includes(kind) ? termsText(terms).map((l) => l.replace(DAY, (d) => spoken(d))) : [];
  return [
    block(own ? "situation" : "application", facts.filter(Boolean).join("\n")),
    shown.length ? block("the_offer", `Each term is what they were told, or have in writing.\n${shown.join("\n")}`) : "",
    given.told ? block("what_they_want_to_say", given.told) : "",
  ]
    .filter(Boolean)
    .join("\n\n");
}

/** Only asking for more can rest on their experience: no other note is shown any. */
const entries = (i: Pick<OfferNoteInput, "kind" | "pack">) => (i.kind === "counter" && i.pack.entries.length ? packText(i.pack) : "");

/** Everyone's names, their own too: how a note about pay is worded shouldn't turn on who a name suggests they are. */
const hidden = (i: Pick<OfferNoteInput, "pack" | "tracked" | "given">) => hideNames([...peopleOn(i.tracked), i.given.to, i.pack.facts.name], [i.pack.job.company, i.pack.job.title, ...i.tracked.stages.map((s) => s.name)]);

/** Why this note can't be written yet, or nothing. */
export function offerNoteNeeds(i: Pick<OfferNoteInput, "kind" | "given" | "reason" | "offer" | "tracked">): string | undefined {
  const { kind, given } = i;
  if (kind === "time" || kind === "extend") {
    if (!given.on) return "say which day you'll answer by";
    if (given.on < today()) return "choose a day that hasn't passed";
    const deadline = i.tracked.offer?.deadline;
    if (kind === "extend" && deadline && given.on <= deadline) return "choose a day after the one they gave you";
  }
  if (kind === "counter") {
    const base = i.offer.terms?.base?.amount;
    if (!given.number) return "say what pay you'll ask for";
    if (base !== undefined && given.number <= base) return "choose a figure above the base pay they've offered";
    if (!i.reason) return "choose your reason";
    if (i.reason === "competing" && !i.offer.competing.length) return "record the other offer here, since a note can only mention one you have";
    if (i.reason !== "competing" && !given.told) return "say a little about your reason";
  }
  if (kind === "terms" && !given.told) return "say what you want to ask about";
  if (kind === "counter-offer" && given.staying === undefined) return "say whether you're staying or leaving";
  return undefined;
}

const reader = (kind: OfferNoteKind) => (kind === "counter-offer" ? "their current employer" : "a company that has offered them a job");

/** Drafts the note, checks it, and has what the checks question tried once more. */
export async function writeOfferNote(provider: LLMProvider, i: OfferNoteInput): Promise<{ draft: Draft; check: CheckResult; redone: boolean }> {
  const missing = offerNoteNeeds(i);
  if (missing) throw new SourceError(missing);
  const { hide, fill } = hidden(i);
  const pack = entries(i);
  const prompt = [hide(offerNoteContext(i)), ...(pack ? [block("pack", hide(pack))] : []), ...(i.samples?.length ? [block("how_they_write", hide(i.samples.join("\n\n---\n\n")))] : []), `Write in this language: ${i.pack.choices.lang}. Leave unanswered empty.`].join("\n\n");
  const ask = async (again = ""): Promise<{ draft: Draft }> => {
    const a = await generateObject(provider, { ...i.call, system: `You write a short note for a person to send themselves to ${reader(i.kind)}.\n\n${ABOUT[i.kind]}\n\n${NOTE_RULES}\n${OWN}`, prompt: `${prompt}${again}`, schema: NoteAnswer, name: "note", maxTokens: 2000 });
    const lines = a.lines.filter((l) => l.text.trim()).map((l): Line => ({ section: "Body", text: tidy(fill(l.text)), from: pack ? l.from : [] }));
    if (!lines.length) throw new SourceError("the AI wrote nothing: try again");
    return { draft: { kind: i.kind, lines, given: i.given, ...(i.kind === "counter" && i.reason ? { reason: i.reason } : {}) } };
  };
  return draftTwice(ask, { what: "note", check: i.check, hide, ...(i.onStep ? { onStep: i.onStep } : {}) });
}

/** One line of a note about an offer written again the way they ask. Not checked yet. */
export async function rewriteOfferNoteLine(provider: LLMProvider, o: Pick<OfferNoteInput, "pack" | "tracked" | "offer" | "call"> & { draft: Draft; line: number; ask: string }): Promise<Draft> {
  const line = o.draft.lines[o.line];
  if (!line || line.own) throw new SourceError("that line isn't one the AI can rewrite");
  const i = { kind: o.draft.kind as OfferNoteKind, pack: o.pack, tracked: o.tracked, offer: o.offer, given: o.draft.given ?? {}, ...(o.draft.reason ? { reason: o.draft.reason } : {}) };
  const { hide, fill } = hidden(i);
  const pack = entries(i);
  const prompt = [
    hide(offerNoteContext(i)),
    ...(pack ? [block("pack", hide(pack))] : []),
    block("the_note", hide(o.draft.lines.map((l) => l.text).join("\n\n"))),
    block("line", `${hide(line.text)}${line.from.length ? `\n(cites ${line.from.join(", ")})` : ""}`),
    block("what_they_ask", hide(o.ask)),
    `Write in this language: ${o.pack.choices.lang}.`,
  ].join("\n\n");
  const a = await generateObject(provider, { ...o.call, system: `You rewrite one line of a short note a person will send to ${reader(i.kind)}, the way they ask. Give back only that line, and the entries it cites: none when it isn't about their experience.\n\n${NOTE_RULES}\n${OWN}`, prompt, schema: LineAnswer, name: "line", maxTokens: 1000 });
  if (!a.text.trim()) throw new SourceError("the AI wrote nothing: try again");
  return { ...o.draft, lines: o.draft.lines.map((l, k) => (k === o.line ? { ...l, text: tidy(fill(a.text)), from: pack ? a.from : [] } : l)) };
}
