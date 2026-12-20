import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  activePerson,
  activeSearch,
  addToForm,
  type ApplicationForm,
  applicationDir,
  applications,
  assembleCv,
  browserRenderer,
  checkClaimAnswers,
  checkNote,
  offerDraftContext,
  offerKnown,
  checkPdfText,
  type Choices,
  chooseTypst,
  CHECKS,
  claimFindings,
  claimTasks,
  claimTasksText,
  CLAIMS_YAML_EXAMPLE,
  CV_SECTIONS,
  cvText,
  DRAFT_KINDS,
  DRAFT_YAML_EXAMPLE,
  type Draft,
  type DraftKind,
  type EvidencePack,
  evidencePack,
  ExtractError,
  extractText,
  findForm,
  FORM_ASKS,
  FORM_QUESTION,
  FORM_YAML_EXAMPLE,
  formChecklist,
  type FormItem,
  type FormTry,
  GIVEN_SOURCES,
  givenForm,
  type RoleAd,
  parseFormYaml,
  readForm,
  readFormText,
  saveForm,
  type Finding,
  INSTALL_TYPST,
  isNoteKind,
  isReady,
  noteKnown,
  tracked,
  latest,
  letterText,
  assembleLetter,
  renderLetterDocx,
  renderLetterPdf,
  loadConfig,
  loadProfile,
  markSent,
  openStore,
  packText,
  parseDraftYaml,
  personDir,
  preferencesFor,
  type Profile,
  readChoices,
  readSent,
  saveChoices,
  recordClaims,
  renderDocx,
  renderPdf,
  resolveProvider,
  roleWithAds,
  savedFacts,
  savedFit,
  saveVersion,
  searchDir,
  SourceError,
  storePath,
  type Version,
  versionFile,
  verifyClaims,
  workAuthText,
  yearsWorked,
} from "@ojs/core";

type Out = (human: string, data: unknown) => void;

interface Flags {
  yaml?: string;
  file?: string;
  judge?: boolean;
  provider?: string;
  by?: string;
  kind?: string;
  lang?: string;
  paper?: string;
  pages?: string;
  show?: string;
  font?: string;
  accent?: string;
  headline?: string;
  how?: string;
  cv?: string;
  letter?: string;
  answers?: string;
  format?: string;
  from?: string;
  again?: boolean;
  json?: boolean;
}

export const APPLY_HELP = `Applications (a CV, cover letter and form answers for one job, with nothing invented):
  apply                           Applications started for this search: versions, ready or not, sent
  apply form <id>                 What the job's form asks, sorted: ready from the profile, theirs to answer, to write.
                                  Reads it from the hiring system or the form's page (--again reads it again). When that
                                  isn't enough: --from print|pasted <file>… (a PDF of the form, or a text file), or
                                  --from screenshots, with the questions as --file <path> or --yaml (--judge: your AI
                                  reads the print or pasted text)
  apply pack <id>                 What a draft may draw on: profile entries with IDs, the job's requirements
                                  with the entries behind them, the gaps (never claimed), and how to write.
                                  --lang en-GB|de|… --paper a4|letter --pages 1|2 --show nationality,dateOfBirth,
                                  maritalStatus,fullAddress,graduationYears (identity details are off unless shown)
                                  The look: --font sans|serif --accent navy|black --headline job|profile|off (the line
                                  under the name: the job's title, the profile's headline, or none)
  apply draft <id> --file <path>  Save a draft as a new version (--kind cv|letter|answers, or a note: checkin,
                                  thanks, reply, withdraw, adjustments, or an offer note from ojs offer <id> draft;
                                  YAML lines citing entries)
                                  and run the code checks; then shows each line's claims to check. --judge has
                                  your AI check every claim, one at a time, seeing only that line's entries
  apply check <id> --file <path>  The agent's claim verdicts for the latest version (--kind), checked against the entries
  apply render <id>               Files from the latest version that passed every check, read back to check the PDF parses.
                                  CV: PDF (Typst, PDF/UA-1), Word and text. --kind letter asks how they'll send it:
                                  --format pdf|docx|text (or several: pdf,text). Answers: text. --format limits a CV too
  apply answers <id>              The facts a form asks for, from the profile (never drafted), pay to state, and the rules
  apply sent <id> --how "…"       They sent it: which versions (latest ready, or --cv N --letter N --answers N), how,
                                  and a note of how AI was used. Nothing is ever sent by ojs
`;

function who(): { person: string; search: string } {
  const person = activePerson();
  const search = activeSearch(undefined, person);
  if (!search) throw new SourceError("which search? An application is for one search's job: `ojs search use <name>`, or --search");
  return { person, search };
}

const KIND = (f: Flags): DraftKind => {
  const k = (f.kind ?? "cv") as DraftKind;
  if (!DRAFT_KINDS.includes(k)) throw new SourceError(`--kind takes ${DRAFT_KINDS.join(", ")}`);
  return k;
};

const roleIdOf = (args: string[], usage: string) => {
  const id = Number.parseInt(args[0] ?? "", 10);
  if (!(id > 0)) throw new SourceError(`usage: ojs apply ${usage} (the roleId from jobs list --json)`);
  return id;
};

const SHOW_KEYS = ["dateOfBirth", "nationality", "maritalStatus", "fullAddress", "graduationYears"] as const;

/** The person's choices for this application, kept beside it; flags change them. */
async function choicesFor(dir: string, f: Flags): Promise<{ choices: Partial<Choices>; changed: boolean }> {
  const saved = await readChoices(dir);
  const next: Partial<Choices> = { ...saved, show: { ...saved.show } };
  if (f.lang) next.lang = f.lang;
  if (f.paper) {
    if (f.paper !== "a4" && f.paper !== "letter") throw new SourceError("--paper takes a4 or letter");
    next.paper = f.paper;
  }
  if (f.pages) {
    if (f.pages !== "1" && f.pages !== "2") throw new SourceError("--pages takes 1 or 2");
    next.pages = Number(f.pages) as 1 | 2;
  }
  if (f.show !== undefined) {
    const keys = f.show.split(",").map((s) => s.trim()).filter(Boolean);
    const bad = keys.filter((k) => !(SHOW_KEYS as readonly string[]).includes(k));
    if (bad.length) throw new SourceError(`--show takes ${SHOW_KEYS.join(", ")} (none: --show "")`);
    next.show = Object.fromEntries(SHOW_KEYS.map((k) => [k, keys.includes(k)]));
  }
  const pick = <T extends string>(flag: string, v: string | undefined, allowed: readonly T[]): T | undefined => {
    if (v === undefined) return undefined;
    if (!allowed.includes(v as T)) throw new SourceError(`--${flag} takes ${allowed.join(" or ")}`);
    return v as T;
  };
  const font = pick("font", f.font, ["sans", "serif"] as const);
  const accent = pick("accent", f.accent, ["navy", "black"] as const);
  const headline = pick("headline", f.headline, ["job", "profile", "off"] as const);
  if (font) next.font = font;
  if (accent) next.accent = accent;
  if (headline) next.headline = headline;
  const changed = !!(f.lang || f.paper || f.pages || f.show !== undefined || font || accent || headline);
  if (changed) await saveChoices(dir, next);
  return { choices: next, changed };
}

interface Setup {
  person: string;
  search: string;
  role: { roleId: number; title: string; company: string };
  dir: string;
  pack: EvidencePack;
  profile: Profile;
  ads: RoleAd[];
  adText: string;
}

async function setup(id: number, f: Flags): Promise<Setup> {
  const w = who();
  const profile = await loadProfile();
  if (!profile.roles.length && !profile.pastLives.length) throw new SourceError(`${w.person} has no profile yet: an application is written from it (step 1)`);
  const store = openStore(storePath());
  try {
    const r = roleWithAds(store, id);
    if (!r) throw new SourceError(`no job ${id} in the store. jobs list --json gives each job's roleId`);
    const facts = savedFacts(store, r.roleId);
    const fit = savedFit(store, w.person, w.search, r.roleId);
    const dir = applicationDir(personDir(undefined, w.person), w.search, r.roleId, r.company);
    const { choices } = await choicesFor(dir, f);
    const role = { roleId: r.roleId, title: r.title, company: r.company };
    const pack = evidencePack(profile, role, { ...(facts ? { facts: facts.facts } : {}), ...(fit ? { fit: fit.fit } : {}), choices });
    return { ...w, role, dir, pack, profile, ads: r.ads, adText: r.ads[0]?.job.description ?? "" };
  } finally {
    store.close();
  }
}

/** How the writer writes: the rules the checks hold them to. */
export const WRITING_RULES = `How to write it:
- Every line comes from entries in the pack, and cites their IDs in from. Nothing else may be claimed.
- Never write employers, job titles, dates, contact details or education: code fills them in from the profile.
- Choose the entries that matter for this job, order them, shorten and reword them. Use the ad's words only where an entry backs them.
- Keep every number exactly as the entry has it. Keep the verb no stronger than the entry's (assisted < helped < built < led < founded). What "we" or "the team" did stays the team's.
- Never claim anything on the gaps list, or anything like it.
- CV sections: ${CV_SECTIONS.join(", ")}. Experience lines name their role (role: the name in the pack); 2 to 5 for recent roles, fewer for older ones. Earlier experience for past lives when they help this job. Skills only as listed and shown in entries. A summary is optional: one or two lines.
- Letter (Opening, Body, Closing): first ask the person, one question at a time, why this company and what they'd bring that the CV doesn't show. Put their words in as their own line (own: true, no from). If they'd rather not, go ahead and set ownSentence: declined. 250 to 350 words, two or three specifics with sources, facts about the company only from the ad or what they told you.
- Form answers (kind: answers): one line per question, section: the question, limit: its character limit. Facts (right to work, notice, salary, equal-opportunity questions) are never drafted: see apply answers.
- Notes after applying (kind: checkin, thanks, reply, withdraw): a few short lines, written to someone by name when there is one (ojs track <id> shows who). A line about the process (the stage, the date, who they met, what was discussed) needs no from, but every name and date in it must be one ojs has recorded, or one the person gives you. A line about their experience cites its entries as usual. A check-in gives a reason to write: the date they were promised, something new since, a question. Never "just checking in". A thank-you names one thing from the conversation, which you ask them for. A withdrawal is short and kind, and gives no reason unless they want to.
- Plain words. No stock phrases ("passionate about", "proven track record").`;

const sayFinding = (f: Finding) => `${f.level === "block" ? "BLOCK" : "warn "} ${CHECKS[f.check]}: ${f.message}`;

/** Each line next to its sources, with what the checks found. */
function sayVersion(v: Version, pack: EvidencePack): string[] {
  const byId = new Map(pack.entries.map((e) => [e.id, e]));
  const out: string[] = [];
  v.draft.lines.forEach((l, i) => {
    out.push(`${i + 1}. [${l.section}${l.role ? ` / ${l.role}` : ""}] ${l.text}${l.own ? "  (their own words)" : ""}`);
    for (const id of l.from) out.push(`     <- ${id}: ${byId.get(id)?.text ?? "(not in the profile)"}`);
    for (const f of v.findings.filter((x) => x.line === i)) out.push(`     ${sayFinding(f)}`);
    for (const c of (v.claims ?? []).filter((x) => x.line === i && x.verdict !== "supported")) out.push(`     BLOCK ${CHECKS.claims}: "${c.claim}": ${c.verdict}${c.why ? ` (${c.why})` : ""}`);
  });
  for (const f of v.findings.filter((x) => x.line === undefined)) out.push(sayFinding(f));
  return out;
}

const status = (v: Version) => {
  const blocks = v.findings.filter((f) => f.level === "block").length + (v.claims ?? []).filter((c) => c.verdict !== "supported").length;
  if (blocks) return `${blocks} to fix`;
  if (!v.claims) return "code checks pass; claims not checked yet";
  return "ready";
};

export async function applyCommand(rest: string[], f: Flags, out: Out): Promise<void> {
  const [sub, ...args] = rest;
  switch (sub) {
    case undefined:
    case "list":
      return listCommand(out);
    case "form":
      return formCommand(args, f, out);
    case "pack":
      return packCommand(args, f, out);
    case "draft":
      return draftCommand(args, f, out);
    case "check":
      return checkCommand(args, f, out);
    case "render":
      return renderCommand(args, f, out);
    case "answers":
      return answersCommand(args, f, out);
    case "sent":
      return sentCommand(args, f, out);
    default:
      throw new SourceError(`unknown subcommand "apply ${sub}". Run \`ojs help\`.`);
  }
}

async function listCommand(out: Out): Promise<void> {
  const w = who();
  const apps = await applications(personDir(undefined, w.person), w.search);
  const lines = apps.length
    ? apps.map((a) => {
        const vs = DRAFT_KINDS.map((k) => {
          const last = a.versions.filter((v) => v.kind === k).at(-1);
          return last ? `${k} v${last.version}${last.ready ? " ready" : ""}` : "";
        }).filter(Boolean);
        return `  ${a.folder}: ${vs.join(", ") || "nothing drafted"}${a.sent.length ? `; sent ${a.sent.at(-1)!.at.slice(0, 10)} (${a.sent.at(-1)!.how})` : ""}`;
      })
    : ["No applications started. Start with a saved job: ojs apply pack <id>."];
  out(lines.join("\n"), { search: w, applications: apps });
}

const sayItem = (i: FormItem) => {
  const q = i.question;
  const details = [q.options?.length ? `options: ${q.options.slice(0, 8).join(" / ")}${q.options.length > 8 ? ` (and ${q.options.length - 8} more)` : ""}` : "", q.limit ? `at most ${q.limit} characters` : ""].filter(Boolean);
  return [`  - ${q.label}${q.required ? " (required)" : ""}${i.answer ? `: ${i.answer}` : ""}${i.draft ? `: ${i.draft === "answers" ? "draft an answer" : i.draft === "cv" ? "the CV" : "a cover letter"}` : ""}${i.note ? ` [${i.note}]` : ""}`, ...details.map((d) => `      ${d}`)].join("\n");
};

/** What the form asks: from the hiring system, its page, then whatever the person can give, stopping at the first that has it all. */
async function formCommand(args: string[], f: Flags, out: Out): Promise<void> {
  const id = roleIdOf(args, "form <id> [--again] | <id> --from print|pasted <file>… | <id> --from screenshots --file <path>");
  const s = await setup(id, f);
  const saved = await readForm(s.dir);
  let form: ApplicationForm | undefined = saved;
  let tried: FormTry[] = [];
  let dropped: string[] = [];

  if (f.from) {
    const from = f.from as (typeof GIVEN_SOURCES)[number];
    if (!GIVEN_SOURCES.includes(from)) throw new SourceError(`--from takes ${GIVEN_SOURCES.join(", ")}`);
    const files = args.slice(1);
    if (from === "screenshots" && files.length) throw new SourceError("ojs can't read pictures. Look at the screenshots yourself and hand over the questions: --from screenshots --file <path to the YAML>");
    let text: string | undefined;
    if (files.length) {
      try {
        text = (await Promise.all(files.map(async (x) => (await extractText(x)).text))).join("\n\n");
      } catch (e) {
        if (!(e instanceof ExtractError)) throw e;
        // Its advice is about CVs. For a form, the next thing to try is pictures.
        throw new SourceError(`couldn't read the words in ${files.length === 1 ? files[0] : "one of those files"}. Ask them for screenshots of the form instead, or to paste its questions.`);
      }
    }
    const yaml = f.yaml ?? f.file;
    let given: ReturnType<typeof givenForm>;
    if (yaml) given = givenForm(parseFormYaml(await input(f, "")), from, text === undefined ? {} : { text });
    else if (text !== undefined && f.judge) given = await readFormText(resolveProvider(await loadConfig(), f.provider, process.env), text, from as "print" | "pasted");
    else if (text !== undefined) {
      return out([FORM_QUESTION, "", `<form>\n${text}\n</form>`, "", "Hand the questions back as YAML, like this:", FORM_YAML_EXAMPLE, "", `Save with: ojs apply form ${id} --from ${from} ${files.join(" ")} --file <path> (or --judge to have your AI read it)`].join("\n"), {
        roleId: id, saved: false, question: FORM_QUESTION, text, yamlExample: FORM_YAML_EXAMPLE, next: `ojs apply form ${id} --from ${from} <the same files> --file <path> --json`,
      });
    } else throw new SourceError(`hand over the questions with --file <path> or --yaml, like this:\n${FORM_YAML_EXAMPLE}`);
    dropped = given.dropped;
    form = saved && !f.again ? addToForm(saved, given.form) : given.form;
    await saveForm(s.dir, form);
  } else if (!saved || f.again) {
    const render = browserRenderer(process.env);
    const found = await findForm(s.ads, { ...(render ? { render } : {}) });
    tried = found.tried;
    // A form they gave us isn't replaced by one that couldn't be read.
    if (found.form) await saveForm(s.dir, (form = found.form));
  }

  const asks = form?.whole ? [] : FORM_ASKS;
  const list = form ? formChecklist(form, s.profile) : undefined;
  const group = (title: string, g: FormItem["group"]) => {
    const items = list?.items.filter((i) => i.group === g) ?? [];
    return items.length ? ["", title, ...items.map(sayItem)] : [];
  };
  const where = { api: "the hiring system's own list", page: "the form's page", print: "their printout", screenshots: "their screenshots", pasted: "what they pasted" };
  const human = [
    `${s.role.title} at ${s.role.company}: ${form ? `${form.questions.length} questions on the form, from ${where[form.from]}` : "the form couldn't be read"}`,
    ...tried.filter((t) => t.why).map((t) => `  ${t.step === "api" ? "Hiring system" : "Form's page"}: ${t.why}`),
    ...(dropped.length ? [`Left out, because the form's text doesn't have them: ${dropped.map((d) => `"${d}"`).join(", ")}`] : []),
    ...group("Ready, from the profile:", "ready"),
    ...group("Theirs to answer:", "you"),
    ...group("To write:", "write"),
    ...(list ? ["", `Cover letter: ${list.letter === "none" ? "nowhere on this form for one" : list.letter}.`] : []),
    ...(asks.length ? ["", form ? "There may be more questions. Ask them, the first way that works:" : "Ask them, the first way that works:", ...asks.map((a, i) => `  ${i + 1}. ${a.ask}`)] : []),
  ];
  out(human.join("\n"), {
    roleId: id, found: !!form, ...(form ? { form: { from: form.from, ...(form.url ? { url: form.url } : {}), at: form.at, whole: form.whole } } : {}),
    ...(list ? { checklist: list } : {}), tried, ...(dropped.length ? { dropped } : {}),
    ...(asks.length ? { ask: asks, question: FORM_QUESTION, yamlExample: FORM_YAML_EXAMPLE, formLink: s.ads.find((a) => !a.closedAt)?.job.url } : {}),
  });
}

async function packCommand(args: string[], f: Flags, out: Out): Promise<void> {
  const id = roleIdOf(args, "pack <id>");
  const s = await setup(id, f);
  const notes: string[] = [];
  if (!s.pack.requirements.length && !s.pack.gaps.length) notes.push(`The job's facts haven't been read, so requirements aren't matched yet: ojs jobs facts ${id} first gives a better pack.`);
  const policy = aiPolicy(s.adText);
  if (policy.length) notes.push(`The ad may say something about AI in applications. Tell them before drafting: ${policy.map((p) => `"${p}"`).join(" ")}`);
  const human = [
    packText(s.pack),
    "",
    `Choices: ${s.pack.choices.lang}, ${s.pack.choices.paper}, ${s.pack.choices.pages} page${s.pack.choices.pages === 1 ? "" : "s"} at most; shown: ${Object.entries(s.pack.choices.show).filter(([, v]) => v).map(([k]) => k).join(", ") || "no identity details"}; ${s.pack.choices.font === "serif" ? "serif" : "sans"} type, ${s.pack.choices.accent} accent, ${s.pack.choices.headline === "job" ? `"${s.pack.job.title}" under the name` : s.pack.choices.headline === "profile" ? "their own headline under the name" : "nothing under the name"}.`,
    ...notes,
    "",
    WRITING_RULES,
    "",
    "Hand the draft back as YAML, like this:",
    DRAFT_YAML_EXAMPLE,
    "",
    `Save with: ojs apply draft ${id} --file <path> [--kind cv|letter|answers|checkin|thanks|reply|withdraw|adjustments|an offer note]`,
  ];
  out(human.join("\n"), { roleId: id, person: s.person, search: s.search, dir: s.dir, pack: s.pack, notes, rules: WRITING_RULES, yamlExample: DRAFT_YAML_EXAMPLE });
}

/** Sentences in the ad that may set rules on AI in applications. */
export function aiPolicy(text: string): string[] {
  return text
    .split(/(?<=[.!?])\s+|\n+/)
    .filter((s) => /\b(AI|A\.I\.|artificial intelligence|ChatGPT|generative|LLMs?|large language model)\b/.test(s) && /\b(appl(y|ication|icant)s?|CV|résumé|resume|cover letter|candidates?)\b/i.test(s))
    .map((s) => s.trim())
    .slice(0, 3);
}

async function input(f: Flags, what: string): Promise<string> {
  const text = f.yaml ?? (f.file ? await readFile(f.file, "utf8").catch(() => { throw new SourceError(`couldn't read ${f.file}`); }) : undefined);
  if (!text) throw new SourceError(`usage: ${what}`);
  return text;
}

async function judgeClaims(s: Setup, v: Version, f: Flags): Promise<Version> {
  const tasks = claimTasks(v.draft, s.pack);
  const provider = resolveProvider(await loadConfig(), f.provider, process.env);
  if (!f.json) process.stderr.write(`Checking ${tasks.length} line${tasks.length === 1 ? "" : "s"} claim by claim with ${provider.id}…\n`);
  const results = await verifyClaims(provider, tasks);
  return recordClaims(s.dir, v, results, provider.id);
}

async function draftCommand(args: string[], f: Flags, out: Out): Promise<void> {
  const id = roleIdOf(args, "draft <id> --file <path> [--kind cv|letter|answers|checkin|thanks|reply|withdraw|adjustments|an offer note] [--judge]");
  const draft = parseDraftYaml(await input(f, `ojs apply draft ${id} --file <path>`));
  if (f.kind && draft.kind !== KIND(f)) throw new SourceError(`the draft says kind: ${draft.kind}, but --kind says ${f.kind}`);
  const s = await setup(id, f);
  const note = isNoteKind(draft.kind);
  const checked = note ? await checkNoteFor(s, draft) : checkNote(draft, { pack: s.pack });
  let v = await saveVersion(s.dir, { kind: draft.kind, roleId: id, by: f.by ?? "agent", draft, findings: checked.findings });
  // A note whose lines cite no entry has no claims to check: the code checks are all there is.
  if (note && !checked.blocked && !claimTasks(draft, s.pack).length) v = await recordClaims(s.dir, v, [], "code");
  else if (f.judge && !checked.blocked) v = await judgeClaims(s, v, f);
  return sayChecked(s, v, out, checked.blocked ? "The code checks found problems: fix them in a new draft before the claims are checked." : undefined);
}

/**
 * A note's checks: names and numbers it may use (the process, the offer's
 * terms, their ask and target, the ad's range), and the offer checks: another
 * offer only when one is recorded, current pay only when they choose, a
 * counter with one number and a reason.
 */
async function checkNoteFor(s: Setup, draft: Draft) {
  const t = await tracked(s.dir);
  const offer = await offerDraftContext(personDir(undefined, s.person), searchDir(undefined, s.person), s.role.roleId, t);
  const store = openStore(storePath());
  let adPay: { min?: number; max?: number } | undefined;
  try {
    adPay = savedFacts(store, s.role.roleId)?.facts.pay?.value;
  } finally {
    store.close();
  }
  return checkNote(draft, { pack: s.pack, known: [...noteKnown(t), ...offerKnown(offer, adPay)], offer });
}

function sayChecked(s: Setup, v: Version, out: Out, note?: string): void {
  const tasks = claimTasks(v.draft, s.pack);
  const claimsDone = v.claims !== undefined;
  const blocked = v.findings.some((x) => x.level === "block");
  const human = [
    `${s.role.title} at ${s.role.company}: ${v.kind} v${v.version}, ${status(v)}.`,
    `Kept as ${join(s.dir, versionFile(v.kind, v.version))}`,
    "",
    ...sayVersion(v, s.pack),
    ...(note ? ["", note] : []),
  ];
  if (!blocked && !claimsDone && tasks.length) {
    human.push(
      "",
      "Now check each line's claims against its entries alone. For each line, split it into claims and judge each: supported, overstated (a bigger number, stronger verb, the team's work as theirs, a dropped qualifier) or unsupported. Quote the entry words it rests on.",
      "",
      claimTasksText(tasks),
      "",
      "Hand the verdicts back as YAML, like this:",
      CLAIMS_YAML_EXAMPLE,
      "",
      `Save with: ojs apply check ${s.role.roleId} --kind ${v.kind} --file <path> (or --judge to have your AI do it)`,
    );
  }
  if (isReady(v)) human.push("", `Every check passes. Go through it with them line by line; when they're happy: ojs apply render ${s.role.roleId}${v.kind === "cv" ? "" : ` --kind ${v.kind}`}`);
  out(human.join("\n"), { roleId: s.role.roleId, dir: s.dir, version: v, ready: isReady(v), status: status(v), ...(blocked || claimsDone ? {} : { claimTasks: tasks, claimsExample: CLAIMS_YAML_EXAMPLE }) });
}

async function checkCommand(args: string[], f: Flags, out: Out): Promise<void> {
  const id = roleIdOf(args, "check <id> --file <path> [--kind cv|letter|answers|checkin|thanks|reply|withdraw|adjustments|an offer note] | --judge");
  const kind = KIND(f);
  const s = await setup(id, f);
  const v = await latest(s.dir, kind);
  if (!v) throw new SourceError(`no ${kind} drafted for job ${id} yet: ojs apply draft ${id} --file <path>`);
  if (v.findings.some((x) => x.level === "block")) throw new SourceError(`${kind} v${v.version} has code checks to fix first: draft a new version`);
  if (f.judge) return sayChecked(s, await judgeClaims(s, v, f), out);
  const tasks = claimTasks(v.draft, s.pack);
  const results = checkClaimAnswers(await input(f, `ojs apply check ${id} --file <path>`), tasks);
  const missing = claimFindings(results, tasks).filter((x) => x.message.startsWith("not checked"));
  if (missing.length) throw new SourceError(`every line needs verdicts; missing line${missing.length === 1 ? "" : "s"} ${missing.map((m) => m.line! + 1).join(", ")}. Nothing was saved.`);
  return sayChecked(s, await recordClaims(s.dir, v, results, f.by ?? "agent"), out);
}

const FORMATS = { pdf: "pdf", docx: "docx", word: "docx", text: "txt", txt: "txt" } as const;
type Format = "pdf" | "docx" | "txt";

/** The formats asked for: --format pdf,docx,text (word and txt work too). */
function formatsOf(f: Flags): Format[] | undefined {
  if (!f.format) return undefined;
  const asked = f.format.split(",").map((x) => x.trim().toLowerCase()).filter(Boolean);
  const bad = asked.filter((x) => !(x in FORMATS));
  if (bad.length || !asked.length) throw new SourceError("--format takes pdf, docx (or word) and text, alone or together: --format pdf,text");
  return [...new Set(asked.map((x) => FORMATS[x as keyof typeof FORMATS]))];
}

export const LETTER_FORMAT_QUESTION =
  "How will they send the letter? If the form has an upload for a cover letter, a PDF or Word file (whichever the form accepts; PDF when either will do). If it only has a box to type in, text to paste. If they're emailing it, a PDF attached, or the text in the email itself.";

async function renderCommand(args: string[], f: Flags, out: Out): Promise<void> {
  const id = roleIdOf(args, "render <id> [--kind cv|letter|answers|checkin|thanks|reply|withdraw|adjustments|an offer note] [--format pdf,docx,text]");
  const kind = KIND(f);
  const asked = formatsOf(f);
  const s = await setup(id, f);
  const v = await latest(s.dir, kind);
  if (!v) throw new SourceError(`no ${kind} drafted for job ${id} yet`);
  if (!isReady(v)) throw new SourceError(`${kind} v${v.version} isn't ready (${status(v)}): ojs apply check ${id}${kind === "cv" ? "" : ` --kind ${kind}`}`);
  if (kind === "letter" && !asked) {
    return out(`${LETTER_FORMAT_QUESTION}\nAsk them, then: ojs apply render ${id} --kind letter --format pdf|docx|text (or several: --format pdf,text)`, {
      roleId: id,
      kind,
      version: v.version,
      rendered: false,
      question: LETTER_FORMAT_QUESTION,
      formats: ["pdf", "docx", "text"],
    });
  }
  // A CV is made in every format unless they ask for fewer; answers are always text, for pasting.
  const formats: Format[] = kind === "answers" || isNoteKind(kind) ? ["txt"] : (asked ?? ["pdf", "docx", "txt"]);
  const base = (ext: string) => join(s.dir, versionFile(kind, v.version, ext));
  const files: string[] = [];
  const notes: string[] = [];
  let engine: { kind: string; version: string } | undefined;
  let parse: Awaited<ReturnType<typeof checkPdfText>> | undefined;

  if (kind === "answers") {
    await writeFile(base("txt"), v.draft.lines.map((l) => `${l.section}\n${l.text}\n`).join("\n"));
    files.push(base("txt"));
  } else if (isNoteKind(kind)) {
    // A note is pasted into an email or a message: plain text, one paragraph per line.
    await writeFile(base("txt"), `${v.draft.lines.map((l) => l.text).join("\n\n")}\n`);
    files.push(base("txt"));
  } else {
    const doc = kind === "cv" ? assembleCv(v.draft, s.pack) : assembleLetter(v.draft, s.pack);
    const pages = kind === "cv" ? s.pack.choices.pages : 1;
    if (formats.includes("pdf")) {
      const choice = await chooseTypst();
      if (choice.engine) {
        engine = { kind: choice.engine.kind, version: choice.engine.version };
        const pdf = "sections" in doc ? await renderPdf(doc, choice.engine) : await renderLetterPdf(doc, choice.engine);
        await writeFile(base("pdf"), pdf);
        files.push(base("pdf"));
        parse = await checkPdfText(pdf, doc);
        if (parse.pages > pages) notes.push(`${parse.pages} pages, over ${pages}: draft a shorter version.`);
      } else notes.push(`No PDF: no Typst 0.14 or newer found (${choice.found.map((x) => `${x.kind}: ${x.version ?? "none"}`).join(", ")}). ${INSTALL_TYPST}${formats.includes("docx") ? "" : " A Word file works for most uploads meanwhile: --format docx."}`);
    }
    if (formats.includes("docx")) {
      await writeFile(base("docx"), "sections" in doc ? await renderDocx(doc) : await renderLetterDocx(doc));
      files.push(base("docx"));
    }
    if (formats.includes("txt")) {
      await writeFile(base("txt"), "sections" in doc ? cvText(doc) : letterText(doc));
      files.push(base("txt"));
    }
  }
  const human = [
    `${s.role.title} at ${s.role.company}: ${kind} v${v.version}`,
    ...files.map((x) => `  ${x}`),
    ...(engine ? [`PDF made with the ${engine.kind} Typst ${engine.version} (PDF/UA-1, tagged, accessible).`] : []),
    ...(parse ? [parse.ok ? `Read back as a hiring system would: everything came through, in order (${parse.pages} page${parse.pages === 1 ? "" : "s"}).` : `Read back with problems: ${parse.problems.join("; ")}`] : []),
    ...notes,
    "",
    isNoteKind(kind) ? `They send it themselves, from their own email or messages. When they have: ojs track ${id} sent-note --note ${kind}` : "They review the files and send them themselves. When they have: ojs apply sent " + id + ' --how "…"',
  ];
  out(human.join("\n"), { roleId: id, kind, version: v.version, rendered: true, formats, files, ...(engine ? { engine } : {}), ...(parse ? { parse: { ok: parse.ok, problems: parse.problems, pages: parse.pages } } : {}), notes });
}

async function answersCommand(args: string[], f: Flags, out: Out): Promise<void> {
  const id = roleIdOf(args, "answers <id>");
  const s = await setup(id, f);
  const d = s.profile.data;
  const facts: { question: string; answer?: string }[] = [];
  for (const w of d.eligibility.workAuthorization) facts.push({ question: `Right to work in ${w.country}`, answer: workAuthText(w) });
  if (!d.eligibility.workAuthorization.length) facts.push({ question: "Right to work" });
  facts.push({ question: "Needs visa sponsorship", ...(d.eligibility.workAuthorization.length ? { answer: d.eligibility.workAuthorization.some((w) => w.status === "needs-sponsorship") ? `In ${d.eligibility.workAuthorization.filter((w) => w.status === "needs-sponsorship").map((w) => w.country).join(", ")}` : "No" } : {}) });
  facts.push({ question: "Notice period", ...(d.eligibility.noticePeriod ? { answer: d.eligibility.noticePeriod } : {}) });
  facts.push({ question: "Where they're based", ...(d.basics.location ? { answer: d.basics.location } : {}) });
  for (const c of d.eligibility.securityClearance) facts.push({ question: `Security clearance (${c.country})`, answer: `${c.level}${c.active ? "" : ", lapsed"}` });
  for (const c of d.eligibility.constraints) facts.push({ question: `Limit: ${c.kind}`, answer: c.note });
  if (d.languages.length) facts.push({ question: "Languages", answer: d.languages.map((l) => `${l.language} (${l.level})`).join(", ") });
  facts.push({ question: "Years of experience in paid roles", answer: `${Math.round(yearsWorked(s.profile))} (for years in one skill, count the roles that show it, and ask them)` });

  const view = await preferencesFor(personDir(undefined, s.person), searchDir(undefined, s.person));
  const sal = view.preferences.salary;
  const store = openStore(storePath());
  const posted = (() => {
    try {
      return savedFacts(store, id)?.facts.pay;
    } finally {
      store.close();
    }
  })();
  const pay = {
    posted: posted ? { ...posted.value, quote: posted.quote } : undefined,
    search: sal ? { min: sal.min, target: sal.target, ask: sal.ask, currency: sal.currency, period: sal.period } : undefined,
  };
  const rules = [
    "Facts are never drafted. Missing ones are asked, one at a time; a knockout question is never answered optimistically.",
    "Pay: leave optional fields blank or 'negotiable' unless they choose a number (their opening ask, if they have one). Never give their current or past pay: in many places employers can't ask (many US states; the EU Pay Transparency Directive as countries adopt it).",
    "Equal-opportunity questions are voluntary and kept apart from the decision. Explain that, and let them pick each answer; never fill one in for them.",
    "Free-text questions ('why us?', 'a time when…') are drafted like a letter: ojs apply draft <id> --kind answers, each with its character limit.",
    "Nothing is filled in on a website or sent: they paste and submit.",
  ];
  const policy = aiPolicy(s.adText);
  const human = [
    `${s.role.title} at ${s.role.company}: the facts a form asks for`,
    ...facts.map((x) => `  ${x.question}: ${x.answer ?? "not in the profile: ask them"}`),
    "",
    `Pay: posted ${pay.posted ? `${pay.posted.min ?? ""}${pay.posted.max ? `-${pay.posted.max}` : ""} ${pay.posted.currency} a ${pay.posted.period} ("${pay.posted.quote}")` : "not stated"}; this search: ${pay.search ? `minimum ${pay.search.min ?? "not set"}, target ${pay.search.target ?? "not set"}, opening ask ${pay.search.ask ?? "not set"} ${pay.search.currency ?? ""}` : "nothing set (step 4)"}.`,
    ...(policy.length ? ["", `The ad may set rules on AI in applications: ${policy.map((p) => `"${p}"`).join(" ")}`] : []),
    "",
    ...rules.map((r) => `- ${r}`),
  ];
  out(human.join("\n"), { roleId: id, facts, pay, aiPolicy: policy, rules });
}

async function sentCommand(args: string[], f: Flags, out: Out): Promise<void> {
  const id = roleIdOf(args, 'sent <id> --how "…" [--cv N] [--letter N] [--answers N]');
  if (!f.how?.trim()) throw new SourceError('say how they sent it: --how "the company\'s site" (their words)');
  const s = await setup(id, f);
  const chosen: Partial<Record<DraftKind, number>> = {};
  for (const k of ["cv", "letter", "answers"] as const) {
    const flag = f[k];
    if (flag) {
      const n = Number.parseInt(flag, 10);
      if (!(n > 0)) throw new SourceError(`--${k} takes a version number`);
      chosen[k] = n;
    } else {
      const v = await latest(s.dir, k);
      if (v && isReady(v)) chosen[k] = v.version;
    }
  }
  if (!Object.keys(chosen).length) throw new SourceError("no version is ready to have been sent: name it with --cv N, --letter N or --answers N");
  const entry = await markSent(s.dir, { how: f.how.trim(), versions: chosen });
  const all = await readSent(s.dir);
  out(
    [`Noted: ${Object.entries(chosen).map(([k, n]) => `${k} v${n}`).join(", ")} sent to ${s.role.company} (${entry.how}).`, `How AI was used, if they're ever asked: ${entry.ai}`, `When they hear back: ojs track ${id} reply (and ojs track ${id} stages when they learn the interview plan).`].join("\n"),
    { roleId: id, sent: entry, all },
  );
}
