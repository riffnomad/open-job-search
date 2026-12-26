/**
 * One application, shared by `ojs apply` and the web app: what it's written
 * from, its form, checking a version's claims, making its files, and
 * recording that they sent it. Like judging.ts, every call names the person
 * and search; nothing reads active.json.
 */
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { browserRenderer } from "./apply/browser.ts";
import { type ClaimResult, claimTasks, verifyClaims, type VerifyOptions } from "./apply/claims.ts";
import type { CheckResult } from "./apply/checks.ts";
import { type Draft, type DraftKind, isShortKind, shortText } from "./apply/draft.ts";
import { type Choices, type EvidencePack, evidencePack, yearsWorked } from "./apply/entries.ts";
import { findForm, type FormLookup, saveForm, saveLooked, workAuthText } from "./apply/form.ts";
import { assembleCv, assembleLetter, checkPdfText, chooseTypst, cvText, INSTALL_TYPST, letterText, type ParseCheck, renderDocx, renderLetterDocx, renderLetterPdf, renderPdf } from "./apply/render.ts";
import { applicationDir, isReady, latest, markSent, readChoices, readSent, recordClaims, type Sent, uncheckedLines, type Version, versionFile } from "./apply/store.ts";
import { parseDay, today, tracked } from "./apply/track.ts";
import { noteKnown } from "./apply/due.ts";
import { spoken } from "./apply/note.ts";
import { postedByAgency } from "./jobs/agency.ts";
import { roleWithAds, type RoleAd } from "./jobs/adtext.ts";
import { isOwnBoard } from "./jobs/index.ts";
import { savedFacts } from "./jobs/rolefacts.ts";
import { savedFit } from "./jobs/searchfit.ts";
import { sightingOf } from "./jobs/companies.ts";
import type { Job } from "./jobs/job.ts";
import { ownJobId } from "./jobs/pasted.ts";
import { saveJobs } from "./jobs/saved.ts";
import { setRoleState } from "./jobs/triage.ts";
import { SourceError } from "./jobs/source.ts";
import { type Store, storePath } from "./jobs/store.ts";
import type { SearchWho } from "./judging.ts";
import type { LLMProvider } from "./llm/types.ts";
import { languageText } from "./profile/schema.ts";
import { checkNote, offerKnown } from "./offers/drafts.ts";
import { offerDraftContext } from "./offers/store.ts";
import { personDir, profileDir, searchesDir } from "./paths.ts";
import { preferencesFor } from "./people.ts";
import { loadProfile, type Profile } from "./profile/load.ts";

export interface ApplicationSetup {
  person: string;
  search: string;
  role: { roleId: number; title: string; company: string };
  dir: string;
  pack: EvidencePack;
  profile: Profile;
  ads: RoleAd[];
  adText: string;
  /** False when the ad's facts haven't been read, so no requirement is matched to the profile. */
  factsRead: boolean;
  /** False when the job hasn't been judged against the profile for this search, so no requirement has entries behind it. */
  fitJudged: boolean;
}

/** Everything an application is written from. `choices` stands in for the saved ones (a change being made). */
export async function applicationSetup(store: Store, w: SearchWho, roleId: number, o: { choices?: Partial<Choices> } = {}): Promise<ApplicationSetup> {
  const profile = await loadProfile(profileDir(w.env, w.person));
  if (!profile.roles.length && !profile.pastLives.length) throw new SourceError(`${w.person} has no profile yet: an application is written from it (step 1)`);
  const r = roleWithAds(store, roleId);
  if (!r) throw new SourceError(`no job ${roleId} in the store. jobs list --json gives each job's roleId`);
  const facts = savedFacts(store, r.roleId);
  const fit = savedFit(store, w.person, w.search, r.roleId);
  const dir = applicationDir(personDir(w.env, w.person), w.search, r.roleId, r.company);
  const role = { roleId: r.roleId, title: r.title, company: r.company };
  const agency = postedByAgency(r.company, r.ads, isOwnBoard);
  const pack = evidencePack(profile, { ...role, ...(agency ? { agency: agency.why } : {}) }, { ...(facts ? { facts: facts.facts } : {}), ...(fit ? { fit: fit.fit } : {}), choices: o.choices ?? (await readChoices(dir)) });
  return { person: w.person, search: w.search, role, dir, pack, profile, ads: r.ads, adText: r.ads[0]?.job.description ?? "", factsRead: !!facts, fitJudged: !!fit };
}

/** The job's form from its hiring system or its page (with this computer's browser when it needs one), kept when found. */
export async function lookForForm(s: Pick<ApplicationSetup, "ads" | "dir">, env: SearchWho["env"], find: typeof findForm = findForm): Promise<FormLookup> {
  const render = browserRenderer(env);
  const found = await find(s.ads, render ? { render } : {});
  if (found.form) await saveForm(s.dir, found.form);
  await saveLooked(s.dir, found.tried);
  return found;
}

/** The facts forms ask for, from the profile. Without an answer, it's the person's to give. */
export function formFacts(p: Profile): { question: string; answer?: string }[] {
  const d = p.data;
  const auth = d.eligibility.workAuthorization;
  const sponsored = auth.filter((w) => w.status === "needs-sponsorship").map((w) => w.country);
  const visas = auth.filter((w) => w.status === "visa").map((w) => w.country);
  // A visa can be tied to the employer that sponsored it, so it's never a "No".
  const needs = [...(sponsored.length ? [`In ${sponsored.join(", ")}`] : []), ...(visas.length ? [`${visas.join(", ")}: depends on the visa. Some only allow work for the employer that sponsored it, so check with them`] : [])];
  return [
    ...(auth.length ? auth.map((w) => ({ question: `Right to work in ${w.country}`, answer: workAuthText(w) })) : [{ question: "Right to work" }]),
    { question: "Needs visa sponsorship", ...(auth.length ? { answer: needs.join("; ") || "No" } : {}) },
    { question: "Notice period", ...(d.eligibility.noticePeriod ? { answer: d.eligibility.noticePeriod } : {}) },
    { question: "Where they're based", ...(d.basics.location ? { answer: d.basics.location } : {}) },
    ...d.eligibility.securityClearance.map((c) => ({ question: `Security clearance (${c.country})`, answer: `${c.level}${c.active ? "" : ", lapsed"}` })),
    ...d.eligibility.constraints.map((c) => ({ question: `Limit: ${c.kind}`, answer: c.note })),
    ...(d.languages.length ? [{ question: "Languages", answer: d.languages.map(languageText).join(", ") }] : []),
    { question: "Years of experience in paid roles", answer: `${Math.round(yearsWorked(p))} (for years in one skill, count the roles that show it, and ask them)` },
  ];
}

/** Pay to go by when a form asks: what the ad posts, and this search's own numbers. Never what they earn now. */
export async function formPay(store: Store, w: SearchWho, roleId: number) {
  const view = await preferencesFor(personDir(w.env, w.person), join(searchesDir(w.env, w.person), w.search));
  const sal = view.preferences.salary;
  const posted = savedFacts(store, roleId)?.facts.pay;
  return {
    posted: posted ? { ...posted.value, quote: posted.quote } : undefined,
    search: sal ? { min: sal.min, target: sal.target, ask: sal.ask, currency: sal.currency, period: sal.period } : undefined,
  };
}

/**
 * A note's checks: names and numbers it may use (the process, the offer's
 * terms, their ask and target, the ad's range, what they gave for this note),
 * and the offer checks: another offer only when one is recorded, current pay
 * only when they choose, a counter with one number and a reason.
 */
export async function checkNoteFor(store: Store, w: SearchWho, s: Pick<ApplicationSetup, "dir" | "pack" | "role">, draft: Draft): Promise<CheckResult> {
  const t = await tracked(s.dir);
  const offer = await offerDraftContext(personDir(w.env, w.person), join(searchesDir(w.env, w.person), w.search), s.role.roleId, t, { store: storePath(w.env) });
  const adPay = savedFacts(store, s.role.roleId)?.facts.pay?.value;
  const { to, told, message, number, on } = draft.given ?? {};
  return checkNote(draft, { pack: s.pack, known: [...noteKnown(t), ...offerKnown(offer, adPay), ...[to, told, message, number?.toLocaleString("en-GB"), on && `${on} ${spoken(on)}`].filter((x) => x !== undefined)], offer });
}

/**
 * A version's claims checked by the configured AI: the lines with no verdict
 * yet, or every line when all have one. What's done is saved even when a later
 * line fails or it's stopped, so the next check carries on from there.
 */
export async function judgeVersion(provider: LLMProvider, dir: string, v: Version, pack: EvidencePack, o: VerifyOptions = {}): Promise<Version> {
  const open = new Set(uncheckedLines(v));
  const all = claimTasks(v.draft, pack);
  const tasks = open.size ? all.filter((t) => open.has(t.line)) : all;
  const kept = open.size ? (v.claims ?? []) : [];
  // A line whose entries have all gone from the profile since has nothing left to back it.
  const got: ClaimResult[] = [...open].filter((i) => !tasks.some((t) => t.line === i)).map((line) => ({ line, claim: v.draft.lines[line]!.text, verdict: "unsupported" as const, why: "the profile lines it came from have changed or gone" }));
  const save = () => recordClaims(dir, v, [...kept, ...got].sort((a, b) => a.line - b.line), provider.id);
  try {
    await verifyClaims(provider, tasks, {
      ...o,
      onLine: (results, task) => {
        got.push(...results);
        o.onLine?.(results, task);
      },
    });
  } catch (e) {
    if (got.length) await save();
    throw e;
  }
  return save();
}

export type FileFormat = "pdf" | "docx" | "txt";

export interface Rendered {
  files: string[];
  notes: string[];
  engine?: { kind: string; version: string };
  parse?: ParseCheck;
}

/** Makes a version's files beside it, and reads the PDF back. Form answers and notes are always text, to paste. */
export async function renderVersion(dir: string, pack: EvidencePack, v: Version, formats: FileFormat[]): Promise<Rendered> {
  const out: Rendered = { files: [], notes: [] };
  const put = async (ext: FileFormat, data: string | Uint8Array) => {
    const path = join(dir, versionFile(v.kind, v.version, ext));
    await writeFile(path, data);
    out.files.push(path);
  };
  if (v.kind === "answers") {
    await put("txt", v.draft.lines.map((l) => `${l.section}\n${l.text}\n`).join("\n"));
    return out;
  }
  if (isShortKind(v.kind)) {
    // A note is pasted into an email or a message: plain text, one paragraph per line.
    await put("txt", `${shortText(v.draft)}\n`);
    return out;
  }
  const doc = v.kind === "cv" ? assembleCv(v.draft, pack) : assembleLetter(v.draft, pack);
  const pages = v.kind === "cv" ? pack.choices.pages : 1;
  if (formats.includes("pdf")) {
    const choice = await chooseTypst();
    if (choice.engine) {
      out.engine = { kind: choice.engine.kind, version: choice.engine.version };
      const pdf = "sections" in doc ? await renderPdf(doc, choice.engine) : await renderLetterPdf(doc, choice.engine);
      await put("pdf", pdf);
      out.parse = await checkPdfText(pdf, doc);
      if (out.parse.pages > pages) out.notes.push(`${out.parse.pages} pages, over ${pages}: draft a shorter version.`);
    } else out.notes.push(`No PDF: no Typst 0.14 or newer found (${choice.found.map((x) => `${x.kind}: ${x.version ?? "none"}`).join(", ")}). ${INSTALL_TYPST}${formats.includes("docx") ? "" : " A Word file works for most uploads meanwhile: --format docx."}`);
  }
  if (formats.includes("docx")) await put("docx", "sections" in doc ? await renderDocx(doc) : await renderLetterDocx(doc));
  if (formats.includes("txt")) await put("txt", "sections" in doc ? cvText(doc) : letterText(doc));
  return out;
}

/** What goes with an application: what its versions are for. */
export const SENT_KINDS = ["cv", "letter", "answers"] as const;

/** Records that they sent it: the versions named, else the latest of each kind when it's ready. */
export async function sendApplication(dir: string, how: string, named: Partial<Record<DraftKind, number>> = {}, on?: string): Promise<Sent> {
  const chosen: Partial<Record<DraftKind, number>> = {};
  for (const k of SENT_KINDS) {
    const n = named[k];
    if (n !== undefined) chosen[k] = n;
    else {
      const v = await latest(dir, k);
      if (v && isReady(v)) chosen[k] = v.version;
    }
  }
  if (!Object.keys(chosen).length) throw new SourceError("no version is ready to have been sent: name it with --cv N, --letter N or --answers N");
  return markSent(dir, { how, versions: chosen, ...(on ? { at: sentDay(on) } : {}) });
}

/** The day they say it went: a real one, and not one still to come. */
function sentDay(on: string): string {
  const day = parseDay(on, { what: "the day it was sent" });
  if (day > today()) throw new SourceError(`${day} hasn't happened yet`);
  return day;
}

/** They sent it without anything written here: their own CV, or an email. Noted once. */
export async function sentOnTheirOwn(dir: string, on: string, how?: string): Promise<Sent> {
  const at = sentDay(on);
  const before = (await readSent(dir))[0];
  if (before) throw new SourceError(`this application is already noted as sent on ${before.at.slice(0, 10)}`);
  return markSent(dir, { how: how?.trim() || "on their own", versions: {}, at });
}

/** An application made outside ojs: a job with a company and title, saved to this search, and sent when they say when. */
export async function addApplication(store: Store, w: SearchWho, a: { company: string; title: string; link?: string; sent?: string; how?: string }): Promise<{ roleId: number; company: string; dir: string; sent?: Sent }> {
  const company = a.company.trim();
  const title = a.title.trim();
  if (!company || !title) throw new SourceError("an application needs the company and the job title");
  if (a.link && !/^https?:\/\//i.test(a.link.trim())) throw new SourceError("the link should be the ad's web address (https://…)");
  // Checked before anything is saved.
  const on = a.sent ? sentDay(a.sent) : undefined;
  const id = ownJobId(company, title);
  // They may have pasted its ad before: keep what that gave.
  const before = store.db.prepare("SELECT data FROM ads WHERE id = ?").get(id) as { data: string } | undefined;
  const job: Job = { ...(before ? (JSON.parse(before.data) as Job) : { id, source: "self", board: "self", company, title, locations: [], url: "", pay: [] }), ...(a.link?.trim() ? { url: a.link.trim() } : {}) };
  const seenAt = new Date().toISOString();
  const who = { person: w.person, search: w.search };
  const saved = saveJobs(store, [job], { seenAt, sighting: (j) => sightingOf(j, new Set(), seenAt), search: who });
  const { roleId } = saved.byJob.get(job.id)!;
  // They applied: keep it in the list with the jobs they chose.
  setRoleState(store, { ...who, roleId, state: "saved", why: "applied outside ojs", by: "person" });
  const r = roleWithAds(store, roleId)!;
  const dir = applicationDir(personDir(w.env, w.person), w.search, roleId, r.company);
  return { roleId, company: r.company, dir, ...(on ? { sent: await sentOnTheirOwn(dir, on, a.how) } : {}) };
}
