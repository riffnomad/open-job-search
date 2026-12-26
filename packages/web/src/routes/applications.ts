/**
 * Screens 9 and 10: the search's applications, and one application: what its
 * form asks, the CV, letter and answers written by the AI with every line
 * beside the entries behind it, the claim check with its size said first,
 * files to download, and "I've sent it". Every change makes a new version; a
 * line the profile doesn't back is edited or dropped, never waved through.
 * Nothing is ever filled in or sent.
 */
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  addToForm,
  aiPolicy,
  applications,
  type ApplicationForm,
  applicationSetup,
  type ApplicationSetup,
  carryClaims,
  claimCalls,
  CHECKS,
  applicationTrack,
  checkDraft,
  checkMessageFor,
  checkNoteFor,
  type Choices,
  configPath,
  type Draft,
  extractText,
  type Finding,
  type FileFormat,
  FORM_ASKS,
  formChecklist,
  formPay,
  isNoteKind,
  isOfferNoteKind,
  isShortKind,
  isReady,
  judgeVersion,
  latest,
  type Line,
  loadConfig,
  loadSearch,
  lookForForm,
  readChoices,
  readForm,
  readFormText,
  readLooked,
  noteNeeds,
  offerDraftContext,
  OFFER_NOTE_KINDS,
  type OfferNoteKind,
  personDir,
  searchesDir,
  storePath,
  rewriteOfferNoteLine,
  readSent,
  recentTasks,
  recordClaims,
  renderVersion,
  resolveProvider,
  rewriteLine,
  rewriteMessageLine,
  rewriteNoteLine,
  roleWithAds,
  saveChoices,
  saveForm,
  saveVersion,
  searchViews,
  SENT_KINDS,
  sendApplication,
  SourceError,
  sentOnTheirOwn,
  startTask,
  type Store,
  type TaskContext,
  today,
  type Tracked,
  tracked,
  uncheckedLines,
  type Version,
  versionFile,
  versions,
  versionStatus,
  writeDraft,
  writeNote,
  type WrittenNote,
  WRITTEN_NOTES,
  writingSamplesDir,
} from "@ojs/core";
import { HttpError, jsonBody, who, whoFromQuery, type Env, type Routes, type Who } from "../context.ts";
import { dueView, searchApps } from "./tracking.ts";

export type SearchWho = { env: Env; person: string; search: string };
type Kind = (typeof SENT_KINDS)[number];
/** Everything the AI drafts line by line: what goes with an application, the notes after it and about an offer, and messages to people who could help. */
type AnyKind = Kind | WrittenNote | OfferNoteKind | "message";

const MAX_PDF = 10 * 1024 * 1024;
const MAX_FORM_TEXT = 60_000;
const MAX_TEXT = 4000;
const FORMATS: Record<string, string> = {
  pdf: "application/pdf",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  txt: "text/plain; charset=utf-8",
};
const TASKS = { cv: "apply-write-cv", letter: "apply-write-letter", answers: "apply-write-answers" } as const;

/** Whose draft it is. A CV to give out belongs to no search. */
export type DraftWho = Omit<SearchWho, "search"> & { search?: string };
/** What a draft is written from, checked against and kept with: an application, or a CV to give out (which says what it's called). */
export type DraftSetup = Pick<ApplicationSetup, "person" | "dir" | "role" | "pack" | "adText"> & { about?: string };
const nameOf = (s: DraftSetup) => s.about ?? `${s.role.title} at ${s.role.company}`;

export function searchWho(w: Who | DraftWho): SearchWho {
  if (!w.search) throw new HttpError(400, "Say which search (search).");
  return { env: w.env, person: w.person, search: w.search };
}

const kindOf = (raw: unknown): Kind => {
  if (!(SENT_KINDS as readonly unknown[]).includes(raw)) throw new HttpError(400, "Say cv, letter or answers.");
  return raw as Kind;
};
const noteOf = (raw: unknown): WrittenNote => {
  if (!(WRITTEN_NOTES as readonly unknown[]).includes(raw)) throw new HttpError(400, "Say which note: checkin, thanks, reply or withdraw.");
  return raw as WrittenNote;
};
const anyKindOf = (raw: unknown): AnyKind => (([...WRITTEN_NOTES, ...OFFER_NOTE_KINDS] as readonly unknown[]).includes(raw) ? (raw as WrittenNote | OfferNoteKind) : kindOf(raw));
export const THE: Record<AnyKind, string> = { cv: "the CV", letter: "the letter", answers: "the answers", checkin: "the check-in", thanks: "the thank-you", reply: "the answer", withdraw: "the note to withdraw", message: "the message", time: "the note asking for time", written: "the note asking for it in writing", counter: "the note asking for more", terms: "the note about the terms", accept: "the note to accept", decline: "the note to decline", extend: "the note asking for more time", "counter-offer": "the answer to your employer" };

/** Words from the page: trimmed, undefined when empty, refused when too long. */
export function words(raw: unknown, max = MAX_TEXT): string | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== "string") throw new HttpError(400, "That should be text.");
  if (raw.length > max) throw new HttpError(400, `Keep it under ${max.toLocaleString("en-GB")} characters.`);
  return raw.trim() || undefined;
}

/** The application, for a job this search has found. */
export async function setupFor(store: Store, w: SearchWho, roleId: number): Promise<ApplicationSetup> {
  const role = roleWithAds(store, roleId);
  if (!role || !(await searchViews(store, w, [role.roleId])).has(role.roleId)) throw new HttpError(404, "This search hasn't found that job.");
  return applicationSetup(store, w, role.roleId);
}

/** The latest version, which must be the one the page was looking at: nothing is changed on top of words they haven't seen. */
export async function versionOn(s: Pick<DraftSetup, "dir">, kind: AnyKind, base: unknown): Promise<Version> {
  const v = await latest(s.dir, kind);
  if (!v) throw new HttpError(422, "There's nothing written yet.");
  if (v.version !== base) throw new HttpError(409, "There's a newer version than the one on this page. Reload to see it.", { stale: true });
  return v;
}

/** What a note about an offer draws on: where the application stands, and the offers recorded. */
export async function offerFor(store: Store, w: SearchWho, s: Pick<DraftSetup, "dir" | "role">) {
  const t = await tracked(s.dir);
  return { tracked: t, offer: await offerDraftContext(personDir(w.env, w.person), join(searchesDir(w.env, w.person), w.search), s.role.roleId, t, { store: storePath(w.env) }) };
}

/** A changed draft as a new version: checked by code, with the verdicts that still hold. */
export async function keep(store: Store, w: DraftWho, s: DraftSetup, draft: Draft, by: string, from?: Version): Promise<Version> {
  const claims = from && carryClaims(from, draft);
  const { findings } = draft.kind === "message" ? await checkMessageFor(store, searchWho(w), s, draft) : isNoteKind(draft.kind) ? await checkNoteFor(store, searchWho(w), s, draft) : checkDraft(draft, { pack: s.pack, ad: s.adText });
  const v = await saveVersion(s.dir, { kind: draft.kind, roleId: s.role.roleId, by, draft, findings, ...(claims?.length ? { claims, claimsBy: from!.claimsBy ?? "" } : {}) });
  // Only their own words in it: there's nothing for the claim check to do.
  return v.claims === undefined && !uncheckedLines(v).length ? recordClaims(s.dir, v, [], "code") : v;
}

/** What tasks of one kind have cost lately for each thing they did (a draft, a line checked), from those that say. */
export function costEach(store: Store, person: string, kind: string, count: (result: unknown) => number): number | undefined {
  let cost = 0;
  let n = 0;
  for (const t of recentTasks(store, person, 100)) {
    const k = t.kind === kind && t.status === "done" && t.costUsd !== undefined ? count(t.result) : 0;
    if (!k) continue;
    cost += t.costUsd!;
    n += k;
  }
  return n ? cost / n : undefined;
}

export const usageOnly = (t: TaskContext): TaskContext["onEvent"] => (e) => {
  if (e.type === "usage") t.onEvent(e);
};

/** It cites an entry the profile doesn't have, or not any more. */
const sourceGone = (f: Finding) => f.check === "cites" && f.level === "block" && f.message.endsWith("isn't an entry in the pack");

/** A finding in words for the person: a note's checks are worded for their agent. */
function says(f: Finding, kind: string): string {
  if (f.check === "said") {
    const [words, one] = [f.message.split(/ (?:wasn't|weren't) in /)[0]!, f.message.includes("wasn't in")];
    return `you didn't say ${words}: check ${one ? "it's" : "they're"} still what you mean`;
  }
  if (f.check === "own" && f.level === "warn") return "it doesn't say why you want this job. That's the part recruiters weigh most: write it again with your reason, if you'd like to give one";
  if (!isShortKind(kind)) return f.message;
  // About the whole note, not a name or number in a line.
  if (f.check === "known" && f.line === undefined) return f.message.replace("they'll", "you'll");
  switch (f.check) {
    case "known":
      return `${f.message.split(": not a ")[0]}: ${kind === "message" ? "not something you gave for it" : "not recorded for this application"}, so make sure it's right`;
    case "cites":
      return f.level === "warn" ? "it says what you've done, with no line of your profile behind it, so make sure it's true as written" : f.message;
    case "filler":
      return `${f.message.split(": give a reason")[0]} says little: give a reason to write instead`;
    case "counter":
      return f.message
        .replace(/ they chose$/, " you chose. To ask for a different figure, start it again")
        .replace("the number they're asking for", "the figure you're asking for")
        .replace("what they'd be offered", "what you'd be offered")
        .replace("their own minimum", "your own minimum")
        .replace(/: check with them$/, "")
        .replace(/ \(draft: \w+\)$/, "");
    case "other-offer":
      return "it mentions another offer, and none is recorded here. Only mention one you really have";
    case "current-pay":
      return "it mentions what you earn now, which can hold your next pay down";
    default:
      return f.message;
  }
}

/** A version as the page shows it: each line beside its entries, with what's wrong with it. */
export function versionView(store: Store, s: Pick<DraftSetup, "person" | "pack">, v: Version) {
  const byId = new Map(s.pack.entries.map((e) => [e.id, e]));
  const roles = new Map(s.pack.facts.roles.map((r) => [r.role, r.where]));
  const open = new Set(uncheckedLines(v));
  const blocked = v.findings.some((f) => f.level === "block");
  const each = costEach(store, s.person, "apply-check", (r) => (r as { lines?: number } | undefined)?.lines ?? 0);
  return {
    version: v.version,
    at: v.at,
    by: v.by,
    ready: isReady(v),
    status: versionStatus(v),
    lines: v.draft.lines.map((l, i) => {
      const problems = [
        ...v.findings.filter((f) => f.line === i && f.level === "block").map((f) => (sourceGone(f) ? { what: "out of date", says: "a line of your profile behind it has changed or gone" } : { what: CHECKS[f.check], says: says(f, v.kind) })),
        ...(v.claims ?? []).filter((c) => c.line === i && c.verdict !== "supported").map((c) => ({ what: c.verdict === "overstated" ? "says more than your profile does" : "not found in your profile", says: `${c.claim}${c.why ? ` (${c.why})` : ""}` })),
      ];
      return {
        section: l.section,
        ...(l.role ? { under: roles.get(l.role) ?? l.role } : {}),
        text: l.text,
        ...(l.limit ? { limit: l.limit } : {}),
        ...(l.own ? { own: true } : {}),
        ...(l.said ? { said: l.said } : {}),
        sources: l.from.map((id) => ({ id, text: byId.get(id)?.text ?? null, ...(byId.get(id) ? { where: byId.get(id)!.where } : {}) })),
        problems,
        notes: v.findings.filter((f) => f.line === i && f.level === "warn").map((f) => says(f, v.kind)),
        state: l.own ? "own" : problems.length ? "problem" : isShortKind(v.kind) && !l.from.length ? "process" : open.has(i) ? "unchecked" : "checked",
      };
    }),
    problems: v.findings.filter((f) => f.line === undefined && f.level === "block").map((f) => says(f, v.kind)),
    // Choosing not to add a sentence of their own was said where they chose it: no need to bring it up again.
    notes: v.findings.filter((f) => f.line === undefined && f.level === "warn" && f.check !== "own").map((f) => says(f, v.kind)),
    check: { lines: open.size, calls: claimCalls(open.size), canRun: !blocked && open.size > 0, ...(each !== undefined ? { cost: each * open.size } : {}) },
  };
}

/** Notes drafted and not sent yet: the latest of each kind, until they say they've sent it. */
export async function notesView<K extends WrittenNote | OfferNoteKind>(store: Store, s: ApplicationSetup, t: Tracked, kinds: readonly K[]) {
  const out = [];
  for (const kind of kinds) {
    const v = await latest(s.dir, kind);
    const given = v?.draft.given ?? {};
    if (!v || t.events.some((e) => e.kind === "note-sent" && e.note === kind && e.stage === given.stage && e.recorded >= v.at)) continue;
    out.push({ kind, ...given, ...(v.draft.reason ? { reason: v.draft.reason } : {}), ...versionView(store, s, v) });
  }
  return out;
}

async function applicationView(store: Store, w: SearchWho, s: ApplicationSetup) {
  const form = await readForm(s.dir);
  const list = form && formChecklist(form, s.profile);
  const drafts: Partial<Record<Kind, ReturnType<typeof versionView>>> = {};
  for (const k of SENT_KINDS) {
    const v = await latest(s.dir, k);
    if (v) drafts[k] = versionView(store, s, v);
  }
  const answered = new Set((await latest(s.dir, "answers"))?.draft.lines.map((l) => l.section) ?? []);
  const writeCost = Object.fromEntries(SENT_KINDS.map((k) => [k, costEach(store, s.person, TASKS[k], () => 1)]).filter(([, c]) => c !== undefined));
  const open = s.ads.filter((a) => !a.closedAt);
  const t = await tracked(s.dir);
  const reasons = (await loadSearch(join(searchesDir(w.env, w.person), w.search))).why;
  return {
    role: s.role,
    reasons,
    closed: s.ads.length > 0 && !open.length,
    adUrl: (open[0] ?? s.ads[0])?.job.url || null,
    aiPolicy: aiPolicy(s.adText),
    factsRead: s.factsRead,
    gaps: s.pack.gaps.map((g) => g.text),
    choices: s.pack.choices,
    form: form && list ? { from: form.from, whole: form.whole, at: form.at, ...(form.url ? { url: form.url } : {}), letter: list.letter, items: list.items.map((i) => ({ ...i, ...(i.draft === "answers" ? { answered: answered.has(i.question.label) } : {}) })) } : null,
    looked: (await readLooked(s.dir)) ?? null,
    formAsks: FORM_ASKS,
    pay: await formPay(store, w, s.role.roleId),
    drafts,
    writeCost,
    sent: await readSent(s.dir),
    state: t.state,
    notes: await notesView(store, s, t, WRITTEN_NOTES),
    noteCost: costEach(store, s.person, "apply-write-note", () => 1),
  };
}

const SHOW = ["dateOfBirth", "nationality", "maritalStatus", "fullAddress", "graduationYears"] as const;

/** Their choices, each held to what it can be. */
export function choicesFrom(raw: Record<string, unknown>, was: Partial<Choices>): Partial<Choices> {
  const next: Partial<Choices> = { ...was };
  const pick = <T,>(key: string, allowed: readonly T[]): T | undefined => {
    if (raw[key] === undefined) return undefined;
    if (!allowed.includes(raw[key] as T)) throw new HttpError(400, `That isn't one of the choices for ${key}.`);
    return raw[key] as T;
  };
  if (raw.lang !== undefined) {
    if (typeof raw.lang !== "string" || !/^[a-z]{2,3}(-[A-Za-z0-9]{2,8})?$/.test(raw.lang)) throw new HttpError(400, "Give the language as a short code: en-GB, de, fr.");
    next.lang = raw.lang;
  }
  next.paper = pick("paper", ["a4", "letter"] as const) ?? next.paper;
  next.pages = pick("pages", [1, 2] as const) ?? next.pages;
  next.font = pick("font", ["sans", "serif"] as const) ?? next.font;
  next.accent = pick("accent", ["navy", "black"] as const) ?? next.accent;
  next.headline = pick("headline", ["job", "profile", "off"] as const) ?? next.headline;
  if (raw.show !== undefined) {
    const on = raw.show;
    if (!Array.isArray(on) || on.some((k) => !(SHOW as readonly unknown[]).includes(k))) throw new HttpError(400, "That isn't one of the details to show.");
    next.show = Object.fromEntries(SHOW.map((k) => [k, on.includes(k)]));
  }
  return Object.fromEntries(Object.entries(next).filter(([, v]) => v !== undefined)) as Partial<Choices>;
}

/** Up to two writing samples, for the voice. One that can't be read is left out. */
export async function samplesFor(w: SearchWho, s: ApplicationSetup): Promise<string[]> {
  const dir = writingSamplesDir(w.env, w.person);
  const read = await Promise.all(s.pack.writingSamples.slice(0, 2).map((f) => extractText(join(dir, f)).then((r) => r.text.slice(0, 3000), () => "")));
  return read.filter(Boolean);
}

const fileName = (s: string) => s.normalize("NFKD").replace(/[^A-Za-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60);
const FILE_WORD: Record<AnyKind, string> = { cv: "CV", letter: "Cover-letter", answers: "Form-answers", checkin: "Check-in", thanks: "Thank-you", reply: "Answer", withdraw: "Withdrawal", message: "Message", time: "Time-to-decide", written: "Offer-in-writing", counter: "Asking-for-more", terms: "Offer-terms", accept: "Acceptance", decline: "Declining", extend: "More-time", "counter-offer": "Answer-to-employer" };

/** Starts a piece of AI work for this person's search, to follow from the page. */
export const taskFor = (store: Store, w: DraftWho) => (kind: string, title: string, run: (t: TaskContext) => Promise<unknown>) => Response.json({ task: startTask(store, { person: w.person, ...(w.search ? { search: w.search } : {}), kind, title }, run).id }, { status: 202 });
export const aiFor = async (w: DraftWho) => resolveProvider(await loadConfig(configPath(w.env)), undefined, w.env);

/** One version's file, made when it's ready. */
export async function draftFile(s: DraftSetup, kind: AnyKind, n: number, ext: FileFormat, /** Holds it to anything more before it's used. */ hold = (v: Version) => v): Promise<Response> {
  const kept = (await versions(s.dir)).find((x) => x.kind === kind && x.version === n);
  const v = kept && hold(kept);
  if (!v) throw new HttpError(404, "There's no such version.");
  if (!isReady(v)) throw new HttpError(422, "It isn't ready yet: every line has to pass its checks first.");
  const made = await renderVersion(s.dir, s.pack, v, [ext]);
  if (!made.files.length) throw new HttpError(422, made.notes.join(" ") || "The file couldn't be made.");
  if (made.parse && !made.parse.ok) throw new HttpError(422, `The PDF didn't read back as it should, so it isn't safe to send: ${made.parse.problems.join("; ")}. Use the Word file.`);
  const name = [fileName(s.pack.facts.name ?? ""), FILE_WORD[kind], fileName(s.role.company)].filter(Boolean).join("-");
  return new Response(new Uint8Array(await readFile(join(s.dir, versionFile(kind, v.version, ext)))), {
    headers: { "content-type": FORMATS[ext]!, "content-disposition": `attachment; filename="${name}.${ext}"`, ...(made.parse ? { "x-pages": String(made.parse.pages) } : {}) },
  });
}

/** A draft changed a line at a time, by the person or the AI, or held to the profile by the AI. */
export async function changeDraft({ store, w, s, kind, action, body }: { store: Store; w: DraftWho; s: DraftSetup; kind: AnyKind; action: "line" | "rewrite" | "check"; body: Record<string, unknown> }): Promise<Response> {
  const at = nameOf(s);
  const task = taskFor(store, w);
  const provider = () => aiFor(w);

  if (action === "line") {
    const v = await versionOn(s, kind, body.base);
    const i = body.line as number;
    const line = Number.isInteger(i) ? v.draft.lines[i] : undefined;
    if (!line) throw new HttpError(400, "Say which line.");
    let lines: Line[];
    if (body.drop === true) lines = v.draft.lines.filter((_, k) => k !== i);
    else {
      const text = words(body.text);
      if (!text) throw new HttpError(400, "Write the line, or drop it.");
      lines = v.draft.lines.map((l, k) => {
        if (k !== i) return l;
        // Changed by them, a tidied reason is simply theirs.
        const { said: _, ...rest } = l;
        return { ...rest, text };
      });
    }
    if (!lines.length) throw new HttpError(422, "That's the last line. Write it again instead.");
    const droppedOwn = body.drop === true && line.own && kind === "letter" && !lines.some((l) => l.own);
    return Response.json(versionView(store, s, await keep(store, w, s, { ...v.draft, lines, ...(droppedOwn ? { ownSentence: "declined" as const } : {}) }, "person", v)));
  }

  if (action === "rewrite") {
    const v = await versionOn(s, kind, body.base);
    const ask = words(body.ask, 500);
    if (!ask) throw new HttpError(400, "Say how you'd like it changed.");
    if (!Number.isInteger(body.line) || !v.draft.lines[body.line as number] || v.draft.lines[body.line as number]!.own) throw new HttpError(400, "Say which line.");
    const ai = await provider();
    return task("apply-rewrite", `Rewriting a line for ${at}`, async (t) => {
      t.step(`${ai.id} is rewriting it`);
      const o = { draft: v.draft, line: body.line as number, ask, pack: s.pack, call: { signal: t.signal, onEvent: usageOnly(t) } };
      const draft = kind === "message" ? await rewriteMessageLine(ai, { ...o, tracked: await applicationTrack(searchWho(w), s) }) : isOfferNoteKind(kind) ? await rewriteOfferNoteLine(ai, { ...o, ...(await offerFor(store, searchWho(w), s)) }) : isNoteKind(kind) ? await rewriteNoteLine(ai, { ...o, tracked: await tracked(s.dir) }) : await rewriteLine(ai, { ...o, adText: s.adText });
      return { version: (await keep(store, w, s, draft, ai.id, await versionOn(s, kind, v.version))).version };
    });
  }

  const v = await versionOn(s, kind, body.base);
  if (v.findings.some((f) => f.level === "block")) throw new HttpError(422, "Fix or drop the lines with problems first.");
  const n = uncheckedLines(v).length;
  if (!n) throw new HttpError(422, "Every line has been checked already.");
  const ai = await provider();
  return task("apply-check", `Checking ${THE[kind]} for ${at}`, async (t) => {
    let done = 0;
    t.step(`Checking ${n} ${n === 1 ? "line" : "lines"} against your profile`);
    const r = await judgeVersion(ai, s.dir, v, s.pack, { call: { signal: t.signal, onEvent: usageOnly(t) }, onLine: () => t.step(`${++done} of ${n} checked`) });
    return { lines: n, problems: (r.claims ?? []).filter((c) => c.verdict !== "supported").length };
  });
}

export const applicationRoutes: Routes = async (req, url, { env, store }) => {
  const path = url.pathname;
  if (path !== "/api/applications" && !path.startsWith("/api/applications/")) return undefined;

  if (path === "/api/applications" && req.method === "GET") {
    const full = whoFromQuery(env, url);
    const w = searchWho(full);
    const standing = new Map((await searchApps(full)).map((a) => [a.roleId, a] as const));
    // One the terminal agent added in between waits for the next load.
    const apps = (await applications(full.personDir, w.search)).filter((a) => standing.has(a.roleId));
    const views = await searchViews(store, w);
    const started = new Set(apps.map((a) => a.roleId));
    return Response.json({
      applications: apps.map((a) => {
        const role = roleWithAds(store, a.roleId);
        const parts = SENT_KINDS.flatMap((k) => {
          const v = a.versions.filter((x) => x.kind === k).at(-1);
          return v ? [{ kind: k, ready: v.ready }] : [];
        });
        const sent = a.sent.at(-1);
        const { tracked: t, due } = standing.get(a.roleId)!;
        const now = dueView(t, due).filter((d) => d.now).sort((x, y) => x.on.localeCompare(y.on))[0];
        return { roleId: a.roleId, title: role?.title ?? a.folder, company: role?.company ?? "", closed: !!role?.ads.length && role.ads.every((x) => x.closedAt), parts, state: t.state, ...(t.next && t.state !== "offer" ? { next: { name: t.next.name, ...(t.next.on ? { on: t.next.on } : {}) } } : {}), ...(t.offer?.deadline && t.state === "offer" ? { deadline: t.offer.deadline } : {}), ...(now ? { due: now } : {}), ...(t.ended ? { outcome: t.ended.outcome } : {}), seen: t.events.length, ...(sent ? { sent: { at: sent.at, how: sent.how } } : {}) };
      }),
      toStart: [...views.values()].filter((v) => v.state.state === "saved" && v.open && !started.has(v.roleId)).map((v) => ({ roleId: v.roleId, title: v.title, company: v.company, ...(v.closesAt ? { closesAt: v.closesAt } : {}) })),
    });
  }

  const m = path.match(/^\/api\/applications\/(\d+)(?:\/([a-z/]+))?$/);
  if (!m) return undefined;
  const id = Number(m[1]);
  const action = m[2];

  if (req.method === "GET") {
    const w = searchWho(whoFromQuery(env, url));
    const s = await setupFor(store, w, id);
    if (!action) return Response.json(await applicationView(store, w, s));
    if (action === "file") {
      const kind = anyKindOf(url.searchParams.get("kind"));
      const ext = url.searchParams.get("format") ?? "";
      if (!(ext in FORMATS) || (kind !== "cv" && kind !== "letter" && ext !== "txt")) throw new HttpError(400, "That isn't a format it comes in.");
      const n = Number(url.searchParams.get("version"));
      return draftFile(s, kind, n, ext as FileFormat);
    }
    return undefined;
  }
  if (req.method !== "POST") return undefined;

  // A printout of the form: the only request here that isn't JSON.
  if (action === "form/upload") {
    const w = searchWho(whoFromQuery(env, url));
    const s = await setupFor(store, w, id);
    if (Number(req.headers.get("content-length") ?? 0) > MAX_PDF + 64 * 1024) throw new HttpError(413, "That file is too big (10 MB at most).");
    const data = await req.formData().catch(() => {
      throw new HttpError(400, "Send the file as a form upload.");
    });
    const file = data.get("file") as unknown;
    if (!(file instanceof File)) throw new HttpError(400, "Choose the PDF.");
    if (file.size > MAX_PDF) throw new HttpError(413, "That file is too big (10 MB at most).");
    const bytes = new Uint8Array(await file.arrayBuffer());
    if (new TextDecoder("latin1").decode(bytes.slice(0, 5)) !== "%PDF-") throw new HttpError(422, "That isn't a PDF. Print the form and choose Save as PDF, or paste its questions instead.");
    const dir = await mkdtemp(join(tmpdir(), "ojs-form-"));
    let text: string;
    try {
      await writeFile(join(dir, "form.pdf"), bytes);
      text = (await extractText(join(dir, "form.pdf"))).text;
    } catch {
      throw new HttpError(422, "There are no words to read in that PDF (it may be pictures). Paste the form's questions instead.");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
    return readText(store, w, s, text, "print");
  }

  const body = await jsonBody(req);
  const w = searchWho(who(env, body.person, body.search));
  const s = await setupFor(store, w, id);
  const at = `${s.role.title} at ${s.role.company}`;
  const task = taskFor(store, w);
  const provider = () => aiFor(w);

  if (action === "form/find")
    return task("apply-form", `Looking at the form for ${at}`, async (t) => {
      t.step("Looking for the application form");
      const r = await lookForForm(s, w.env);
      return { found: !!r.form, whole: r.form?.whole ?? false };
    });

  if (action === "form/paste") {
    const text = words(body.text, MAX_FORM_TEXT);
    if (!text) throw new HttpError(400, "Paste the form's questions first.");
    return readText(store, w, s, text, "pasted");
  }

  if (action === "choices") {
    await saveChoices(s.dir, choicesFrom(body, await readChoices(s.dir)));
    return Response.json(await applicationView(store, w, await setupFor(store, w, id)));
  }

  if (action === "write") {
    const kind = kindOf(body.kind);
    const was = await latest(s.dir, kind);
    if (was) await versionOn(s, kind, body.base);
    const raw = (body.letter ?? {}) as Record<string, unknown>;
    const [why, bring, own] = [words(raw.why), words(raw.bring), words(raw.own, 1000)];
    const letter = { ...(why ? { why } : {}), ...(bring ? { bring } : {}), ...(own ? { own } : {}) };
    const form = kind === "answers" ? await readForm(s.dir) : undefined;
    const notes = (body.notes ?? {}) as Record<string, unknown>;
    // Only questions with no answer yet: one they've written or been through isn't written over.
    const have = new Set(kind === "answers" ? was?.draft.lines.map((l) => l.section) : []);
    const questions = form
      ? formChecklist(form, s.profile)
          .items.filter((i) => i.draft === "answers" && !have.has(i.question.label))
          .map(({ question: q }) => {
            const said = words(notes[q.id]);
            return { id: q.id, label: q.label, ...(q.limit ? { limit: q.limit } : {}), ...(q.help ? { help: q.help } : {}), ...(said ? { notes: said } : {}) };
          })
      : [];
    if (kind === "answers" && !questions.length) throw new HttpError(422, "There's no question waiting for an answer.");
    const ai = await provider();
    const samples = kind === "cv" ? [] : await samplesFor(w, s);
    return task(TASKS[kind], `Writing the ${kind === "cv" ? "CV" : kind === "letter" ? "cover letter" : "form answers"} for ${at}`, async (t) => {
      t.step(`${ai.id} is writing from ${s.pack.entries.length} lines in your profile`);
      const r = await writeDraft(ai, { kind, pack: s.pack, adText: s.adText, samples, letter, questions, call: { signal: t.signal, onEvent: usageOnly(t) }, onStep: (x) => t.step(x) });
      if (!r.draft) return { needs: r.needs };
      const draft: Draft = kind === "answers" && was ? { ...was.draft, lines: [...was.draft.lines, ...r.draft.lines] } : r.draft;
      const v = await keep(store, w, s, draft, ai.id, kind === "answers" ? was : undefined);
      return { version: v.version, needs: r.needs };
    });
  }

  // A short note after applying, drafted from what's recorded and what they want in it.
  if (action === "note") {
    const kind = noteOf(body.kind);
    const t = await tracked(s.dir);
    if (t.state === "drafting") throw new HttpError(422, "Note that you've sent the application first.");
    if (t.ended && (kind === "checkin" || kind === "withdraw")) throw new HttpError(422, "This application has ended.");
    const stage = words(body.stage, 40);
    if (stage && !t.stages.some((x) => x.id === stage)) throw new HttpError(400, "That stage isn't there any more. Reload to see where it stands.");
    const [to, told, message] = [words(body.to, 300), words(body.told, 2000), words(body.message)];
    const given = { ...(stage ? { stage } : {}), ...(to ? { to } : {}), ...(told ? { told } : {}), ...(message ? { message } : {}) };
    const missing = noteNeeds({ kind, given, tracked: t });
    if (missing) throw new HttpError(400, `First, ${missing}.`);
    const ai = await provider();
    const samples = await samplesFor(w, s);
    return task("apply-write-note", `Writing ${THE[kind]} for ${at}`, async (run) => {
      run.step(`${ai.id} is writing from what's recorded here`);
      const r = await writeNote(ai, { kind, pack: s.pack, tracked: t, given, samples, check: (d) => checkNoteFor(store, w, s, d), call: { signal: run.signal, onEvent: usageOnly(run) }, onStep: (x) => run.step(x) });
      return { version: (await keep(store, w, s, r.draft, ai.id)).version, unanswered: r.unanswered };
    });
  }

  if (action === "line" || action === "rewrite" || action === "check") return changeDraft({ store, w, s, kind: anyKindOf(body.kind), action, body });

  // An answer only they can give, or the sentence of their own a letter is waiting for: kept as they wrote it.
  if (action === "own") {
    const kind = kindOf(body.kind);
    const text = words(body.text);
    if (!text) throw new HttpError(400, "Write it first.");
    const was = await latest(s.dir, kind);
    if (was) await versionOn(s, kind, body.base);
    if (kind === "letter" && was) {
      const rest = was.draft.lines.filter((l) => !l.own || l.said);
      const after = rest.map((l) => l.section).lastIndexOf("Opening") + 1;
      const { ownSentence: _, ...d } = was.draft;
      return Response.json(versionView(store, s, await keep(store, w, s, { ...d, lines: [...rest.slice(0, after), { section: "Opening", text, from: [], own: true }, ...rest.slice(after)] }, "person", was)));
    }
    if (kind !== "answers") throw new HttpError(422, "That's for letters and form answers.");
    const q = (await readForm(s.dir))?.questions.find((x) => x.id === body.question);
    if (!q) throw new HttpError(400, "Say which question.");
    const line: Line = { section: q.label, text, from: [], own: true, ...(q.limit ? { limit: q.limit } : {}) };
    const lines = [...(was?.draft.lines ?? []).filter((l) => l.section !== q.label), line];
    return Response.json(versionView(store, s, await keep(store, w, s, { kind, lines }, "person", was)));
  }

  if (action === "sent") {
    const how = words(body.how, 300);
    if (!how) throw new HttpError(400, "Say how you sent it.");
    const on = words(body.on, 20);
    if (on && (!/^\d{4}-\d{2}-\d{2}$/.test(on) || Number.isNaN(Date.parse(on)))) throw new HttpError(400, "The day you sent it isn't a real date.");
    if (on && on > today()) throw new HttpError(400, "The day you sent it hasn't come yet.");
    // With a CV of their own, nothing written here went with it.
    const sent = await (body.own === true ? sentOnTheirOwn(s.dir, on ?? today(), how) : sendApplication(s.dir, how, {}, on === today() ? undefined : on)).catch((e) => {
      throw e instanceof SourceError ? new HttpError(422, body.own === true ? `${e.message[0]!.toUpperCase()}${e.message.slice(1)}.` : "Nothing here is ready to have been sent yet.") : e;
    });
    return Response.json({ sent });
  }

  return undefined;

  /** Reads a form's questions from its words, as a task, and adds them to those kept. */
  async function readText(st: Store, sw: SearchWho, app: ApplicationSetup, text: string, from: "print" | "pasted"): Promise<Response> {
    if (text.length > MAX_FORM_TEXT) throw new HttpError(422, "That's too long to be one form. Send only the form's own pages.");
    const ai = resolveProvider(await loadConfig(configPath(env)), undefined, sw.env);
    const { id: taskId } = startTask(st, { person: sw.person, search: sw.search, kind: "apply-form", title: `Reading the form for ${app.role.title} at ${app.role.company}` }, async (t) => {
      t.step(`${ai.id} is listing the form's questions`);
      const given = await readFormText(ai, text, from, { call: { signal: t.signal, onEvent: usageOnly(t) } });
      const was: ApplicationForm | undefined = await readForm(app.dir);
      await saveForm(app.dir, was ? addToForm(was, given.form) : given.form);
      return { found: true, whole: true, why: [], dropped: given.dropped };
    });
    return Response.json({ task: taskId }, { status: 202 });
  }
};
