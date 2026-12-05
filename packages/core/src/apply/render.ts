/**
 * Turning checked lines into the files the person sends: a PDF (Typst,
 * accessible PDF/UA-1), a Word file, and plain text for pasting.
 *
 * Code fills in what the writer never writes: name, contact details,
 * employers, titles, dates, education. One column, real text, standard
 * headings, dates with a plain hyphen (some hiring systems drop en dashes),
 * no ligatures. Identity details stay off unless the person turned them on.
 *
 * The PDF engine is Typst, whichever is newer: the bundled one (an optional
 * dependency, so it works after `bun install`) or a `typst` installed on the
 * PATH. Either must be 0.14 or newer, when tagged PDF and PDF/UA-1 arrived.
 * The CV goes to the template as JSON data, never as markup built from
 * strings: an "@" or "#" in someone's text stays text.
 *
 * After rendering, the PDF's text is read back the way a hiring system reads
 * it (pdf.js) and checked: name, email, headings in order, every line, no
 * garbled characters.
 */
import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { normaliseForQuote } from "../jobs/quotes.ts";
import type { Draft } from "./draft.ts";
import type { EvidencePack, HeldRole } from "./entries.ts";

// ---------------------------------------------------------------------------
// The CV, assembled

export interface CvItem {
  /** "Senior Software Engineer, Northwind Freight", or the employer when there were several positions. */
  heading: string;
  /** Positions with dates, and where: "Senior Software Engineer | Mar 2021 - Present". */
  meta: string[];
  lines: string[];
}

export interface CvSection {
  heading: string;
  paras: string[];
  items: CvItem[];
  list: string[];
}

export interface CvDoc {
  title: string;
  lang: string;
  paper: "a4" | "us-letter";
  name: string;
  contact: string[];
  sections: CvSection[];
}

const HEADINGS: Record<string, Record<string, string>> = {
  en: { Summary: "Summary", Experience: "Experience", "Earlier experience": "Earlier experience", Projects: "Projects", Volunteering: "Volunteering", Skills: "Skills", Education: "Education", Certifications: "Certifications", Languages: "Languages", "Right to work": "Right to work", Present: "Present", CV: "CV", Letter: "Cover letter", Greeting: "Dear Hiring Manager,", SignOff: "Kind regards," },
  de: { Summary: "Profil", Experience: "Berufserfahrung", "Earlier experience": "Weitere Erfahrung", Projects: "Projekte", Volunteering: "Ehrenamt", Skills: "Kenntnisse", Education: "Ausbildung", Certifications: "Zertifikate", Languages: "Sprachen", "Right to work": "Arbeitserlaubnis", Present: "heute", CV: "Lebenslauf", Letter: "Anschreiben", Greeting: "Sehr geehrte Damen und Herren,", SignOff: "Mit freundlichen Grüßen" },
  fr: { Summary: "Profil", Experience: "Expérience professionnelle", "Earlier experience": "Autres expériences", Projects: "Projets", Volunteering: "Bénévolat", Skills: "Compétences", Education: "Formation", Certifications: "Certifications", Languages: "Langues", "Right to work": "Autorisation de travail", Present: "aujourd'hui", CV: "CV", Letter: "Lettre de motivation", Greeting: "Madame, Monsieur,", SignOff: "Cordialement," },
  es: { Summary: "Perfil", Experience: "Experiencia profesional", "Earlier experience": "Otra experiencia", Projects: "Proyectos", Volunteering: "Voluntariado", Skills: "Competencias", Education: "Formación", Certifications: "Certificaciones", Languages: "Idiomas", "Right to work": "Permiso de trabajo", Present: "actualidad", CV: "CV", Letter: "Carta de presentación", Greeting: "Estimados señores:", SignOff: "Atentamente," },
  nl: { Summary: "Profiel", Experience: "Werkervaring", "Earlier experience": "Overige ervaring", Projects: "Projecten", Volunteering: "Vrijwilligerswerk", Skills: "Vaardigheden", Education: "Opleiding", Certifications: "Certificaten", Languages: "Talen", "Right to work": "Werkvergunning", Present: "heden", CV: "Cv", Letter: "Motivatiebrief", Greeting: "Geachte heer/mevrouw,", SignOff: "Met vriendelijke groet," },
};

/** A heading in the CV's language (English when we don't have it). */
export function headingFor(name: string, lang: string): string {
  return (HEADINGS[lang.slice(0, 2).toLowerCase()] ?? HEADINGS.en!)[name] ?? name;
}

/** "2021-03" as "Mar 2021" in the CV's language; a year stays a year. */
function monthYear(d: string | undefined, lang: string): string {
  if (!d) return headingFor("Present", lang);
  const [y, m] = d.split("-");
  if (!m) return y!;
  const month = new Intl.DateTimeFormat(lang, { month: "short", timeZone: "UTC" }).format(new Date(Date.UTC(Number(y), Number(m) - 1, 1))).replace(/\.$/, "");
  return `${month} ${y}`;
}

/** A date range with a plain hyphen: some hiring systems drop en dashes. */
const range = (start: string | undefined, end: string | undefined, lang: string) => (start ? `${monthYear(start, lang)} - ${monthYear(end, lang)}` : "");

/** City only, unless they chose to show their full address. */
function cityOnly(location: string): string {
  return location.split(",")[0]!.trim();
}

function itemFor(r: HeldRole, lines: string[], lang: string): CvItem {
  const ps = r.positions;
  if (r.kind === "past-life") {
    const titles = ps.map((p) => [p.title, p.employer].filter(Boolean).join(", ") + (p.period ? ` | ${p.period}` : ""));
    return { heading: r.where, meta: titles, lines };
  }
  const where = r.location ? cityOnly(r.location) : "";
  if (ps.length === 1) {
    const p = ps[0]!;
    return { heading: `${p.title}, ${r.where}`, meta: [[where, range(p.start, p.end, lang)].filter(Boolean).join(" | ")].filter(Boolean), lines };
  }
  return { heading: [r.where, where].filter(Boolean).join(", "), meta: ps.map((p) => `${p.title} | ${range(p.start, p.end, lang)}`), lines };
}

/** The CV: fixed facts from the profile, the writer's lines, in standard order. */
export function assembleCv(draft: Draft, pack: EvidencePack): CvDoc {
  if (draft.kind !== "cv") throw new Error("only a CV draft is assembled as a CV");
  const { facts, choices } = pack;
  const lang = choices.lang;
  const h = (n: string) => headingFor(n, lang);
  const of = (section: string) => draft.lines.filter((l) => l.section === section);
  const sections: CvSection[] = [];
  const push = (s: Partial<CvSection> & { heading: string }) => {
    const full = { paras: [], items: [], list: [], ...s };
    if (full.paras.length || full.items.length || full.list.length) sections.push(full);
  };

  push({ heading: h("Summary"), paras: of("Summary").map((l) => l.text) });
  const rolesIn = (section: string, kind: HeldRole["kind"]) =>
    facts.roles.filter((r) => r.kind === kind).flatMap((r) => {
      const lines = of(section).filter((l) => l.role === r.role).map((l) => l.text);
      return lines.length ? [itemFor(r, lines, lang)] : [];
    });
  push({ heading: h("Experience"), items: [...rolesIn("Experience", "role"), ...rolesIn("Experience", "past-life")] });
  push({ heading: h("Earlier experience"), items: [...rolesIn("Earlier experience", "past-life"), ...rolesIn("Earlier experience", "role")] });
  push({ heading: h("Projects"), list: of("Projects").map((l) => l.text) });
  push({ heading: h("Volunteering"), list: of("Volunteering").map((l) => l.text) });
  push({ heading: h("Skills"), paras: of("Skills").map((l) => l.text) });
  push({
    heading: h("Education"),
    list: facts.education.map((e) => {
      const what = [e.qualification, e.field].filter(Boolean).join(", ");
      const years = choices.show.graduationYears && (e.start || e.end) ? ` | ${[e.start, e.end].filter(Boolean).join(" - ")}` : "";
      return `${what ? `${what}, ` : ""}${e.institution}${years}`;
    }),
  });
  push({ heading: h("Certifications"), list: facts.certifications.map((c) => `${c.name}${c.issuer ? `, ${c.issuer}` : ""}`) });
  push({ heading: h("Languages"), paras: facts.languages.length ? [facts.languages.map((l) => `${l.language} (${l.level})`).join(", ")] : [] });
  // Right to work, never nationality: "Eligible to work in Spain", not "Spanish citizen".
  const the = /^(uk|us|usa|uae|netherlands|united .+|philippines|czech republic)$/i;
  const rights = facts.workAuthorization.filter((w) => w.status !== "needs-sponsorship").map((w) => (lang.startsWith("en") && the.test(w.country) ? `the ${w.country}` : w.country));
  if (rights.length) push({ heading: h("Right to work"), paras: [`${lang.startsWith("en") ? "Eligible to work in " : ""}${rights.join(", ")}`] });

  const name = facts.name ?? "";
  const location = facts.location ? (choices.show.fullAddress ? facts.location : cityOnly(facts.location)) : undefined;
  const contact = [facts.email, facts.phone, location, ...facts.links.map((l) => l.url)].filter((x): x is string => !!x);
  return { title: [name, h("CV")].filter(Boolean).join(", "), lang, paper: choices.paper === "letter" ? "us-letter" : "a4", name, contact, sections };
}

/** The CV as plain text: for pasting into a form. */
export function cvText(doc: CvDoc): string {
  const out: string[] = [doc.name, doc.contact.join(" | ")];
  for (const s of doc.sections) {
    out.push("", s.heading.toUpperCase());
    for (const p of s.paras) out.push(p);
    for (const it of s.items) {
      out.push("", it.heading, ...it.meta);
      for (const l of it.lines) out.push(`- ${l}`);
    }
    for (const l of s.list) out.push(`- ${l}`);
  }
  return out.join("\n").trim() + "\n";
}

export interface LetterDoc {
  title: string;
  lang: string;
  paper: "a4" | "us-letter";
  name: string;
  contact: string[];
  date: string;
  /** Who it's to: the company, from the job. */
  to: string;
  greeting: string;
  paras: string[];
  signOff: string;
}

/** The letter: code's name, contact details, date, greeting and sign-off around the writer's paragraphs. */
export function assembleLetter(draft: Draft, pack: EvidencePack, o: { now?: Date; greeting?: string; signOff?: string } = {}): LetterDoc {
  if (draft.kind !== "letter") throw new Error("only a letter draft is assembled as a letter");
  const { facts, choices } = pack;
  const lang = choices.lang;
  const order = ["Opening", "Body", "Closing"];
  const paras = [...draft.lines].sort((a, b) => order.indexOf(a.section) - order.indexOf(b.section)).map((l) => l.text);
  const location = facts.location ? (choices.show.fullAddress ? facts.location : cityOnly(facts.location)) : undefined;
  const name = facts.name ?? "";
  return {
    title: [name, headingFor("Letter", lang), pack.job.company].filter(Boolean).join(", "),
    lang,
    paper: choices.paper === "letter" ? "us-letter" : "a4",
    name,
    contact: [facts.email, facts.phone, location].filter((x): x is string => !!x),
    date: new Intl.DateTimeFormat(lang, { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" }).format(o.now ?? new Date()),
    to: pack.job.company,
    greeting: o.greeting ?? headingFor("Greeting", lang),
    paras,
    signOff: o.signOff ?? headingFor("SignOff", lang),
  };
}

/** A letter as plain text, for pasting into a form's box: the paragraphs between greeting and sign-off. */
export function letterText(doc: LetterDoc): string {
  return [doc.greeting, ...doc.paras, doc.signOff, doc.name].filter(Boolean).join("\n\n").trim() + "\n";
}

// ---------------------------------------------------------------------------
// Typst

/** The template: reads the CV as JSON from `sys.inputs`, so nothing in it is ever read as markup. */
export const CV_TEMPLATE = `#let cv = json(bytes(sys.inputs.at("cv")))
#set document(title: cv.title, author: cv.name)
#let (lang, ..region) = cv.lang.split("-")
#set text(lang: lower(lang), region: if region.len() > 0 { upper(region.at(0)) } else { none }, size: 10.5pt, ligatures: false, hyphenate: false)
#set page(paper: cv.paper, margin: (x: 1.8cm, y: 1.6cm))
#set par(justify: false, leading: 0.6em)
#show heading.where(level: 1): set text(size: 18pt)
#show heading.where(level: 2): set text(size: 12.5pt)
#show heading.where(level: 3): set text(size: 10.5pt)
#show heading: set block(above: 1.1em, below: 0.6em)

= #cv.name
#cv.contact.join("  |  ")

#for s in cv.sections [
  == #s.heading
  #for p in s.paras [
    #p

  ]
  #for it in s.items [
    === #it.heading
    #for m in it.meta [
      #m \\
    ]
    #list(..it.lines)
  ]
  #if s.list.len() > 0 { list(..s.list) }
]
`;

/** The letter's template: like the CV's, it reads the letter as JSON data. */
export const LETTER_TEMPLATE = `#let l = json(bytes(sys.inputs.at("letter")))
#set document(title: l.title, author: l.name)
#let (lang, ..region) = l.lang.split("-")
#set text(lang: lower(lang), region: if region.len() > 0 { upper(region.at(0)) } else { none }, size: 11pt, ligatures: false, hyphenate: false)
#set page(paper: l.paper, margin: (x: 2.2cm, y: 2cm))
#set par(justify: false, leading: 0.65em, spacing: 1.2em)
#show heading.where(level: 1): set text(size: 16pt)

= #l.name
#l.contact.join("  |  ")

#l.date

#l.to

#l.greeting

#for p in l.paras [
  #p

]
#l.signOff \\
#l.name
`;

/** The oldest Typst that makes tagged, PDF/UA-1 files. */
export const MIN_TYPST = "0.14.0";

export interface TypstEngine {
  kind: "bundled" | "installed";
  version: string;
  /** Compiles the template with these inputs to PDF/UA-1. Throws with Typst's own message when it refuses. */
  pdf(source: string, inputs: Record<string, string>): Promise<Uint8Array>;
}

/** Compares "0.14.2" and "0.15.1": negative when a is older. */
export function compareVersions(a: string, b: string): number {
  const pa = a.split(/[.-]/).map((x) => Number.parseInt(x, 10) || 0);
  const pb = b.split(/[.-]/).map((x) => Number.parseInt(x, 10) || 0);
  for (let i = 0; i < 3; i++) if ((pa[i] ?? 0) !== (pb[i] ?? 0)) return (pa[i] ?? 0) - (pb[i] ?? 0);
  return 0;
}

type Diag = { message?: string; hints?: string[] };
function diagnostics(e: unknown): string {
  const any = e as { shortDiagnostics?: Diag[]; message?: string } | undefined;
  const list = (any as { shortDiagnostics?: Diag[] })?.shortDiagnostics;
  if (Array.isArray(list) && list.length) return list.map((d) => d.message).join("; ");
  if (Array.isArray(e)) return (e as Diag[]).map((d) => d.message ?? JSON.stringify(d)).join("; ");
  return any?.message ?? String(e);
}

/** The bundled Typst, if its package is installed for this platform. */
export async function bundledTypst(): Promise<TypstEngine | undefined> {
  let mod: { NodeCompiler: { create(): unknown } };
  try {
    mod = (await import("@myriaddreamin/typst-ts-node-compiler")) as never;
  } catch {
    return undefined;
  }
  type Compiled = { result?: unknown; takeDiagnostics(): unknown };
  type Compiler = {
    compile(a: { mainFileContent: string; inputs?: Record<string, string> }): Compiled;
    pdf(doc: unknown, o?: { pdfStandard?: string; creationTimestamp?: number }): Uint8Array;
    query(a: { mainFileContent: string }, q: { selector: string }): { value?: string }[];
  };
  const c = mod.NodeCompiler.create() as Compiler;
  let version: string | undefined;
  try {
    version = c.query({ mainFileContent: "#metadata(str(sys.version)) <v>" }, { selector: "<v>" })[0]?.value;
  } catch {
    return undefined;
  }
  if (!version) return undefined;
  return {
    kind: "bundled",
    version,
    async pdf(source, inputs) {
      const r = c.compile({ mainFileContent: source, inputs });
      if (!r.result) throw new Error(`Typst couldn't compile the CV: ${diagnostics(r.takeDiagnostics())}`);
      try {
        return new Uint8Array(c.pdf(r.result, { pdfStandard: "ua-1", creationTimestamp: 0 }));
      } catch (e) {
        throw new Error(`Typst refused the accessible PDF: ${diagnostics(e)}`);
      }
    },
  };
}

function run(cmd: string, args: string[], o: { cwd?: string } = {}): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    const p = spawn(cmd, args, { cwd: o.cwd, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    p.stdout.on("data", (d) => (stdout += d));
    p.stderr.on("data", (d) => (stderr += d));
    p.on("error", (e) => resolve({ code: -1, stdout, stderr: e.message }));
    p.on("close", (code) => resolve({ code: code ?? -1, stdout, stderr }));
  });
}

/** A `typst` on the PATH (or at `bin`), if there is one. */
export async function installedTypst(bin = "typst"): Promise<TypstEngine | undefined> {
  const v = await run(bin, ["--version"]);
  const version = v.code === 0 ? /typst (\d+\.\d+\.\d+)/.exec(v.stdout)?.[1] : undefined;
  if (!version) return undefined;
  return {
    kind: "installed",
    version,
    async pdf(source, inputs) {
      const dir = await mkdtemp(join(tmpdir(), "ojs-typst-"));
      try {
        await writeFile(join(dir, "cv.typ"), source);
        const args = ["compile", "cv.typ", "cv.pdf", "--pdf-standard", "ua-1", "--creation-timestamp", "0", ...Object.entries(inputs).flatMap(([k, val]) => ["--input", `${k}=${val}`])];
        const r = await run(bin, args, { cwd: dir });
        if (r.code !== 0) throw new Error(`Typst couldn't make the accessible PDF: ${r.stderr.trim().split("\n").slice(0, 6).join(" ")}`);
        return new Uint8Array(await readFile(join(dir, "cv.pdf")));
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    },
  };
}

export interface EngineChoice {
  engine?: TypstEngine;
  /** Each one looked for, and what was found. */
  found: { kind: TypstEngine["kind"]; version?: string; usable: boolean }[];
}

/** Both engines, and the newer usable one; on a tie, the bundled one (no process to start). */
export async function chooseTypst(o: { bundled?: () => Promise<TypstEngine | undefined>; installed?: () => Promise<TypstEngine | undefined> } = {}): Promise<EngineChoice> {
  const [b, i] = await Promise.all([(o.bundled ?? bundledTypst)(), (o.installed ?? (() => installedTypst()))()]);
  const usable = (e: TypstEngine | undefined) => !!e && compareVersions(e.version, MIN_TYPST) >= 0;
  const found: EngineChoice["found"] = [
    { kind: "bundled", ...(b ? { version: b.version } : {}), usable: usable(b) },
    { kind: "installed", ...(i ? { version: i.version } : {}), usable: usable(i) },
  ];
  const ok = [b, i].filter((e): e is TypstEngine => usable(e));
  const engine = ok.sort((x, y) => compareVersions(y.version, x.version) || (x.kind === "bundled" ? -1 : 1))[0];
  return { ...(engine ? { engine } : {}), found };
}

/** How to get Typst when neither is there. */
export const INSTALL_TYPST = "Install Typst 0.14 or newer for the PDF (https://typst.app/open-source/: `brew install typst`, `winget install --id Typst.Typst`, or `cargo install --locked typst-cli`), or reinstall with `bun install` to get the bundled one.";

export async function renderPdf(doc: CvDoc, engine: TypstEngine): Promise<Uint8Array> {
  return engine.pdf(CV_TEMPLATE, { cv: JSON.stringify(doc) });
}

export async function renderLetterPdf(doc: LetterDoc, engine: TypstEngine): Promise<Uint8Array> {
  return engine.pdf(LETTER_TEMPLATE, { letter: JSON.stringify(doc) });
}

// ---------------------------------------------------------------------------
// Word

export async function renderDocx(doc: CvDoc): Promise<Uint8Array> {
  const { Document, HeadingLevel, Packer, Paragraph, TextRun } = await import("docx");
  const children: InstanceType<typeof Paragraph>[] = [
    new Paragraph({ heading: HeadingLevel.TITLE, children: [new TextRun(doc.name)] }),
    new Paragraph({ children: [new TextRun(doc.contact.join("  |  "))] }),
  ];
  for (const s of doc.sections) {
    children.push(new Paragraph({ heading: HeadingLevel.HEADING_1, children: [new TextRun(s.heading)] }));
    for (const p of s.paras) children.push(new Paragraph({ children: [new TextRun(p)] }));
    for (const it of s.items) {
      children.push(new Paragraph({ heading: HeadingLevel.HEADING_2, children: [new TextRun(it.heading)] }));
      for (const m of it.meta) children.push(new Paragraph({ children: [new TextRun(m)] }));
      for (const l of it.lines) children.push(new Paragraph({ bullet: { level: 0 }, children: [new TextRun(l)] }));
    }
    for (const l of s.list) children.push(new Paragraph({ bullet: { level: 0 }, children: [new TextRun(l)] }));
  }
  const d = new Document({
    title: doc.title,
    creator: doc.name || "open-job-search",
    styles: { default: { document: { run: { language: { value: doc.lang } } } } },
    sections: [{ properties: { page: { size: doc.paper === "a4" ? { width: 11906, height: 16838 } : { width: 12240, height: 15840 } } }, children }],
  });
  return new Uint8Array(await Packer.toBuffer(d));
}

export async function renderLetterDocx(doc: LetterDoc): Promise<Uint8Array> {
  const { Document, HeadingLevel, Packer, Paragraph, TextRun } = await import("docx");
  const p = (t: string) => new Paragraph({ spacing: { after: 200 }, children: [new TextRun(t)] });
  const d = new Document({
    title: doc.title,
    creator: doc.name || "open-job-search",
    styles: { default: { document: { run: { language: { value: doc.lang } } } } },
    sections: [
      {
        properties: { page: { size: doc.paper === "a4" ? { width: 11906, height: 16838 } : { width: 12240, height: 15840 } } },
        children: [
          new Paragraph({ heading: HeadingLevel.TITLE, children: [new TextRun(doc.name)] }),
          p(doc.contact.join("  |  ")),
          p(doc.date),
          p(doc.to),
          p(doc.greeting),
          ...doc.paras.map(p),
          new Paragraph({ children: [new TextRun(doc.signOff)] }),
          p(doc.name),
        ],
      },
    ],
  });
  return new Uint8Array(await Packer.toBuffer(d));
}

// ---------------------------------------------------------------------------
// Reading it back

export interface ParseCheck {
  ok: boolean;
  problems: string[];
  pages: number;
  text: string;
}

/** Characters that mean a font or ligature didn't come through as text. */
const GARBLED = /[�-ﬀ-ﬆ]/;

/** Reads the PDF's text as a hiring system would, and checks everything came through, in order. */
export async function checkPdfText(pdf: Uint8Array, doc: CvDoc | LetterDoc): Promise<ParseCheck> {
  const { extractText, getDocumentProxy } = await import("unpdf");
  const proxy = await getDocumentProxy(new Uint8Array(pdf), { verbosity: 0 });
  const { totalPages, text } = await extractText(proxy, { mergePages: true });
  const flat = normaliseForQuote(text);
  const problems: string[] = [];
  if (GARBLED.test(text)) problems.push("some characters didn't come through as text");
  if (/[–—]/.test(text)) problems.push("an en or em dash, which some hiring systems drop");
  const want: [string, string][] = [["the name", doc.name], ...doc.contact.map((c) => ["a contact detail", c] as [string, string])];
  if ("sections" in doc) want.push(...doc.sections.flatMap((s) => [["a heading", s.heading] as [string, string], ...[...s.paras, ...s.items.flatMap((i) => [i.heading, ...i.meta, ...i.lines]), ...s.list].map((t) => ["a line", t] as [string, string])]));
  else want.push(["the date", doc.date], ["who it's to", doc.to], ["the greeting", doc.greeting], ...doc.paras.map((t) => ["a paragraph", t] as [string, string]), ["the sign-off", doc.signOff]);
  let from = 0;
  for (const [what, t] of want) {
    if (!t) continue;
    const at = flat.indexOf(normaliseForQuote(t), from);
    if (at < 0) {
      const anywhere = flat.includes(normaliseForQuote(t));
      problems.push(`${what} ${anywhere ? "came back out of order" : "didn't come back"}: "${t.slice(0, 60)}"`);
    } else from = at;
  }
  return { ok: !problems.length, problems, pages: totalPages, text };
}
