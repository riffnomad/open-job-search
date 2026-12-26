/**
 * Turning checked lines into the files the person sends: a PDF (Typst,
 * accessible PDF/UA-1), a Word file, and plain text for pasting.
 *
 * Code fills in what the writer never writes: name, contact details,
 * employers, titles, dates, education. One column, real text, standard
 * headings, dates with a plain hyphen (some hiring systems drop en dashes),
 * no ligatures, no letter-spacing. Identity details stay off unless the
 * person turned them on.
 *
 * The look follows what hiring-system parsers handle and recruiters scan
 * fastest: the name, then one contact line; capital headings over a thin
 * rule; each job's title on the left with its dates on the right, on the same
 * line (checked on read-back), and the employer and city below. One accent,
 * on the name, headings and rules only. The person chooses the typeface (Source
 * Sans 3 or Charis SIL, both shipped with ojs under the SIL Open Font License,
 * so every machine makes the same PDF), the accent (navy or black) and the
 * line under the name (the job's title, their own headline, or none).
 *
 * The PDF engine is Typst, whichever is newer: the bundled one (an optional
 * dependency, so it works after `bun install`) or a `typst` installed on the
 * PATH. Either must be 0.14 or newer, when tagged PDF and PDF/UA-1 arrived.
 * The CV goes to the template as JSON data, never as markup built from
 * strings: an "@" or "#" in someone's text stays text.
 *
 * After rendering, the PDF's text is read back the way a hiring system reads
 * it (pdf.js) and checked: name, email, headings in order, every line, each
 * title on one line with its dates, no garbled characters.
 */
import { spawn } from "node:child_process";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { normaliseForQuote } from "../jobs/quotes.ts";
import { languageText } from "../profile/schema.ts";
import type { Draft } from "./draft.ts";
import type { EvidencePack, HeldRole } from "./entries.ts";

// ---------------------------------------------------------------------------
// The CV, assembled

export interface CvPosition {
  title: string;
  /** "Mar 2021 - Present"; a past life's period as written; empty when unknown. */
  dates: string;
}

export interface CvItem {
  /** The employer; for a past life, the field ("Hospitality"). */
  org: string;
  /** The city, for a role; empty for a past life. */
  where: string;
  positions: CvPosition[];
  lines: string[];
}

export interface CvSection {
  heading: string;
  paras: string[];
  items: CvItem[];
  list: string[];
}

export type Font = "sans" | "serif";
export type Accent = "navy" | "black";

export interface CvDoc {
  title: string;
  lang: string;
  paper: "a4" | "us-letter";
  font: Font;
  accent: Accent;
  name: string;
  /** The line under the name, if they chose one. */
  headline?: string;
  contact: string[];
  sections: CvSection[];
}

const HEADINGS: Record<string, Record<string, string>> = {
  en: { Summary: "Summary", Experience: "Experience", "Earlier experience": "Earlier experience", Projects: "Projects", Talks: "Talks", Volunteering: "Volunteering", Awards: "Awards", Skills: "Skills", Education: "Education", Certifications: "Certifications", Languages: "Languages", "Right to work": "Right to work", Present: "Present", CV: "CV", Letter: "Cover letter", Greeting: "Dear Hiring Manager,", SignOff: "Kind regards," },
  de: { Summary: "Profil", Experience: "Berufserfahrung", "Earlier experience": "Weitere Erfahrung", Projects: "Projekte", Talks: "Vorträge", Volunteering: "Ehrenamt", Awards: "Auszeichnungen", Skills: "Kenntnisse", Education: "Ausbildung", Certifications: "Zertifikate", Languages: "Sprachen", "Right to work": "Arbeitserlaubnis", Present: "heute", CV: "Lebenslauf", Letter: "Anschreiben", Greeting: "Sehr geehrte Damen und Herren,", SignOff: "Mit freundlichen Grüßen" },
  fr: { Summary: "Profil", Experience: "Expérience professionnelle", "Earlier experience": "Autres expériences", Projects: "Projets", Talks: "Conférences", Volunteering: "Bénévolat", Awards: "Distinctions", Skills: "Compétences", Education: "Formation", Certifications: "Certifications", Languages: "Langues", "Right to work": "Autorisation de travail", Present: "aujourd'hui", CV: "CV", Letter: "Lettre de motivation", Greeting: "Madame, Monsieur,", SignOff: "Cordialement," },
  es: { Summary: "Perfil", Experience: "Experiencia profesional", "Earlier experience": "Otra experiencia", Projects: "Proyectos", Talks: "Ponencias", Volunteering: "Voluntariado", Awards: "Premios", Skills: "Competencias", Education: "Formación", Certifications: "Certificaciones", Languages: "Idiomas", "Right to work": "Permiso de trabajo", Present: "actualidad", CV: "CV", Letter: "Carta de presentación", Greeting: "Estimados señores:", SignOff: "Atentamente," },
  nl: { Summary: "Profiel", Experience: "Werkervaring", "Earlier experience": "Overige ervaring", Projects: "Projecten", Talks: "Presentaties", Volunteering: "Vrijwilligerswerk", Awards: "Prijzen", Skills: "Vaardigheden", Education: "Opleiding", Certifications: "Certificaten", Languages: "Talen", "Right to work": "Werkvergunning", Present: "heden", CV: "Cv", Letter: "Motivatiebrief", Greeting: "Geachte heer/mevrouw,", SignOff: "Met vriendelijke groet," },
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
  if (r.kind === "past-life") {
    const positions = r.positions.map((p) => ({ title: [p.title, p.employer].filter(Boolean).join(", "), dates: p.period ?? "" }));
    return { org: r.where, where: "", positions, lines };
  }
  const positions = r.positions.map((p) => ({ title: p.title, dates: range(p.start, p.end, lang) }));
  return { org: r.where, where: r.location ? cityOnly(r.location) : "", positions, lines };
}

/** A link as people write it: no "https://", no "www.", no trailing slash. */
export function plainUrl(url: string): string {
  return url.replace(/^https?:\/\//i, "").replace(/^www\./i, "").replace(/\/$/, "");
}

/** The line under the name, from their choice. */
function headlineFor(pack: EvidencePack): string | undefined {
  const c = pack.choices.headline;
  if (c === "job") return pack.job.title || undefined;
  if (c === "profile") return pack.facts.headline;
  return undefined;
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
  for (const s of ["Talks", "Volunteering", "Awards"]) push({ heading: h(s), list: of(s).map((l) => l.text) });
  push({ heading: h("Skills"), paras: of("Skills").map((l) => l.text) });
  push({
    heading: h("Education"),
    list: facts.education.map((e) => {
      const what = [e.qualification, e.field].filter(Boolean).join(", ");
      const years = choices.show.graduationYears && (e.start || e.end) ? ` | ${[e.start, e.end].filter(Boolean).join(" - ")}` : "";
      return `${[what, e.institution].filter(Boolean).join(", ")}${years}`;
    }),
  });
  push({ heading: h("Certifications"), list: facts.certifications.map((c) => `${c.name}${c.issuer ? `, ${c.issuer}` : ""}`) });
  push({ heading: h("Languages"), paras: facts.languages.length ? [facts.languages.map(languageText).join(", ")] : [] });
  // Right to work, never nationality: "Eligible to work in Spain", not "Spanish citizen".
  // Nothing about a visa: many are tied to one employer, so "eligible" could mislead, and it's theirs to bring up.
  const the = /^(uk|us|usa|uae|netherlands|united .+|philippines|czech republic)$/i;
  const rights = facts.workAuthorization.filter((w) => w.status === "citizen" || w.status === "settled").map((w) => (lang.startsWith("en") && the.test(w.country) ? `the ${w.country}` : w.country));
  if (rights.length) push({ heading: h("Right to work"), paras: [`${lang.startsWith("en") ? "Eligible to work in " : ""}${rights.join(", ")}`] });

  const name = facts.name ?? "";
  const location = facts.location ? (choices.show.fullAddress ? facts.location : cityOnly(facts.location)) : undefined;
  const contact = [facts.email, facts.phone, location, ...facts.links.map((l) => plainUrl(l.url))].filter((x): x is string => !!x);
  const headline = headlineFor(pack);
  return {
    title: [name, h("CV")].filter(Boolean).join(", "),
    lang,
    paper: choices.paper === "letter" ? "us-letter" : "a4",
    font: choices.font ?? "sans",
    accent: choices.accent ?? "navy",
    name,
    ...(headline ? { headline } : {}),
    contact,
    sections,
  };
}

/** An item's heading lines, in reading order: a single position leads with its title, several with the employer. */
export function itemLines(it: CvItem): string[] {
  const join = (...xs: string[]) => xs.filter(Boolean).join(" | ");
  if (it.positions.length === 1) {
    const p = it.positions[0]!;
    return [join(p.title, p.dates), join(it.org, it.where)];
  }
  return [join(it.org, it.where), ...it.positions.map((p) => join(p.title, p.dates))];
}

/** The CV as plain text: for pasting into a form. */
export function cvText(doc: CvDoc): string {
  const out: string[] = [doc.name, ...(doc.headline ? [doc.headline] : []), doc.contact.join(" | ")];
  for (const s of doc.sections) {
    out.push("", s.heading.toUpperCase());
    for (const p of s.paras) out.push(p);
    for (const it of s.items) {
      out.push("", ...itemLines(it));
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
  font: Font;
  accent: Accent;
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
    font: choices.font ?? "sans",
    accent: choices.accent ?? "navy",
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

/** The fonts shipped with ojs (SIL Open Font License), so the PDF looks the same on every machine. */
export const FONT_DIR = fileURLToPath(new URL("../../fonts", import.meta.url));

/** What both documents share: page, typeface, accent, the name at the top. Read from JSON, never markup. */
const STYLE = (v: string, size: { sans: string; serif: string }) => `#set document(title: ${v}.title, author: ${v}.name)
#let (lang, ..region) = ${v}.lang.split("-")
#let fonts = (sans: "Source Sans 3", serif: "Charis SIL")
#let accent = (navy: rgb("#1f3a5f"), black: black).at(${v}.accent)
// No ligatures (an "fi" must read back as two letters), no hyphenation, no letter-spacing anywhere:
// spaced-out letters read back as "S U M M A R Y".
#set text(font: fonts.at(${v}.font), size: if ${v}.font == "serif" { ${size.serif} } else { ${size.sans} }, lang: lower(lang), region: if region.len() > 0 { upper(region.at(0)) } else { none }, ligatures: false, hyphenate: false)
#set page(paper: ${v}.paper, margin: (x: 1.8cm, y: 1.6cm))
#show heading.where(level: 1): it => block(below: 0.5em, text(size: 22pt, weight: "bold", fill: accent, it.body))
`;

/** The CV: one column, the name in the accent, capital headings over a thin rule, titles left and dates right. */
export const CV_TEMPLATE = `#let cv = json(bytes(sys.inputs.at("cv")))
${STYLE("cv", { sans: "10.5pt", serif: "10pt" })}
#set par(justify: false, leading: 0.58em, spacing: 0.8em)
#set list(marker: [•], indent: 0.15em, body-indent: 0.55em, spacing: 0.5em)
#show heading.where(level: 2): it => block(above: 1.25em, below: 0.6em, sticky: true, stack(spacing: 0.3em,
  text(size: 1.08em, weight: "bold", fill: accent, upper(it.body)),
  line(length: 100%, stroke: 0.6pt + accent)))
#show heading.where(level: 3): it => block(above: 0.95em, below: 0.35em, sticky: true, text(weight: "regular", it.body))

= #cv.name
#if "headline" in cv [#text(size: 1.1em, cv.headline) #linebreak()]
#cv.contact.join("  |  ")

#for s in cv.sections [
  == #s.heading
  #for p in s.paras [
    #p

  ]
  #for it in s.items [
    #if it.positions.len() == 1 {
      let p = it.positions.at(0)
      [=== #strong(p.title) #h(1fr) #p.dates]
      [#it.org #h(1fr) #emph(it.where) #linebreak()]
    } else [
      === #strong(it.org) #h(1fr) #emph(it.where)
      #for p in it.positions [#p.title #h(1fr) #p.dates #linebreak()]
    ]
    #v(0.1em)
    #list(..it.lines)
  ]
  #if s.list.len() > 0 { list(..s.list) }
]
`;

/** The letter, matching the CV: same typeface, accent and name at the top. */
export const LETTER_TEMPLATE = `#let l = json(bytes(sys.inputs.at("letter")))
${STYLE("l", { sans: "11pt", serif: "10.5pt" })}
#set par(justify: false, leading: 0.65em, spacing: 1.2em)

= #l.name
#l.contact.join("  |  ")
#v(1.2em)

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
  /** The same pages as pictures, to look at: one SVG with every page down it, or one for each page. Letters are drawn as shapes, so no font is needed. */
  svg(source: string, inputs: Record<string, string>): Promise<string[]>;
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
  let mod: { NodeCompiler: { create(o?: { fontArgs?: { fontPaths: string[] }[] }): unknown } };
  try {
    mod = (await import("@myriaddreamin/typst-ts-node-compiler")) as never;
  } catch {
    return undefined;
  }
  type Compiled = { result?: unknown; takeDiagnostics(): unknown };
  type Compiler = {
    compile(a: { mainFileContent: string; inputs?: Record<string, string> }): Compiled;
    pdf(doc: unknown, o?: { pdfStandard?: string; creationTimestamp?: number }): Uint8Array;
    plainSvg(doc: unknown): string;
    query(a: { mainFileContent: string }, q: { selector: string }): { value?: string }[];
  };
  const c = mod.NodeCompiler.create({ fontArgs: [{ fontPaths: [FONT_DIR] }] }) as Compiler;
  let version: string | undefined;
  try {
    version = c.query({ mainFileContent: "#metadata(str(sys.version)) <v>" }, { selector: "<v>" })[0]?.value;
  } catch {
    return undefined;
  }
  if (!version) return undefined;
  const compiled = (source: string, inputs: Record<string, string>) => {
    const r = c.compile({ mainFileContent: source, inputs });
    if (!r.result) throw new Error(`Typst couldn't compile the CV: ${diagnostics(r.takeDiagnostics())}`);
    return r.result;
  };
  return {
    kind: "bundled",
    version,
    async svg(source, inputs) {
      return [c.plainSvg(compiled(source, inputs))];
    },
    async pdf(source, inputs) {
      const doc = compiled(source, inputs);
      try {
        return new Uint8Array(c.pdf(doc, { pdfStandard: "ua-1", creationTimestamp: 0 }));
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
  async function compile<T>(source: string, inputs: Record<string, string>, output: string[], what: string, read: (dir: string) => Promise<T>): Promise<T> {
    const dir = await mkdtemp(join(tmpdir(), "ojs-typst-"));
    try {
      await writeFile(join(dir, "cv.typ"), source);
      const args = ["compile", "cv.typ", ...output, "--creation-timestamp", "0", "--font-path", FONT_DIR, "--ignore-system-fonts", ...Object.entries(inputs).flatMap(([k, val]) => ["--input", `${k}=${val}`])];
      const r = await run(bin, args, { cwd: dir });
      if (r.code !== 0) throw new Error(`Typst couldn't ${what}: ${r.stderr.trim().split("\n").slice(0, 6).join(" ")}`);
      return await read(dir);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }
  return {
    kind: "installed",
    version,
    svg: (source, inputs) =>
      compile(source, inputs, ["cv-{p}.svg"], "draw the pages", async (dir) => {
        const page = (f: string) => Number(/^cv-(\d+)\.svg$/.exec(f)?.[1]);
        const files = (await readdir(dir)).filter((f) => page(f)).sort((a, b) => page(a) - page(b));
        return Promise.all(files.map((f) => readFile(join(dir, f), "utf8")));
      }),
    pdf: (source, inputs) => compile(source, inputs, ["cv.pdf", "--pdf-standard", "ua-1"], "make the accessible PDF", async (dir) => new Uint8Array(await readFile(join(dir, "cv.pdf")))),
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

/** A page's height in points. */
const PAGE_HEIGHT: Record<CvDoc["paper"], number> = { a4: 841.89, "us-letter": 792 };

/** A page's white background, as Typst draws it: the one white shape that starts at the corner. The CV has no other. */
const BACKGROUND = /<path class="typst-shape" fill="#ffffff"[^>]*? d="M 0 0v [^"]*"\/>/g;

/** The CV as it will look, a picture a page: the PDF's own layout, to look at before downloading it. */
export async function previewCv(doc: CvDoc, engine: TypstEngine): Promise<string[]> {
  const height = PAGE_HEIGHT[doc.paper];
  return (await engine.svg(CV_TEMPLATE, { cv: JSON.stringify(doc) })).flatMap((svg) => {
    // Every page down one picture: the same picture, with a window on each page in turn.
    const size = /^<svg[^>]*? viewBox="0 0 ([\d.]+) ([\d.]+)"/.exec(svg);
    const pages = size ? Math.max(1, Math.round(Number(size[2]) / height)) : 1;
    if (!size || pages === 1) return [svg];
    // Each page's white background is drawn at the top of the picture, so a later page's hides the first: one behind everything instead.
    const drawn = svg.replace(BACKGROUND, "");
    return Array.from({ length: pages }, (_, i) => {
      const y = (i * height).toFixed(2);
      return drawn.replace(/^<svg[^>]*>/, (tag) => `${tag.replace(/ viewBox="[^"]*"/, ` viewBox="0 ${y} ${size[1]} ${height}"`).replace(/ height="[^"]*"/, ` height="${height}pt"`)}<rect y="${y}" width="100%" height="100%" fill="#ffffff"/>`);
    });
  });
}

export async function renderLetterPdf(doc: LetterDoc, engine: TypstEngine): Promise<Uint8Array> {
  return engine.pdf(LETTER_TEMPLATE, { letter: JSON.stringify(doc) });
}

// ---------------------------------------------------------------------------
// Word

/** Word can't take our fonts along, so it uses the nearest ones every copy of Word has. */
const WORD_FONT: Record<Font, string> = { sans: "Calibri", serif: "Cambria" };
const WORD_ACCENT: Record<Accent, string> = { navy: "1F3A5F", black: "000000" };
/** Page and margins in twentieths of a point; margins as in the PDF (1.8cm by 1.6cm). */
const wordPage = (paper: CvDoc["paper"]) => {
  const size = paper === "a4" ? { width: 11906, height: 16838 } : { width: 12240, height: 15840 };
  const margin = { left: 1020, right: 1020, top: 907, bottom: 907 };
  return { size, margin, text: size.width - margin.left - margin.right };
};

export async function renderDocx(doc: CvDoc): Promise<Uint8Array> {
  const { BorderStyle, Document, HeadingLevel, Packer, Paragraph, TabStopType, TextRun } = await import("docx");
  const page = wordPage(doc.paper);
  const color = WORD_ACCENT[doc.accent];
  const tabs = [{ type: TabStopType.RIGHT, position: page.text }];
  // Left text, then the right-hand text at a right tab stop: one line, like the PDF.
  const row = (left: InstanceType<typeof TextRun>, right: string, o: { heading?: boolean; italicRight?: boolean } = {}) =>
    new Paragraph({
      ...(o.heading ? { heading: HeadingLevel.HEADING_2 } : {}),
      tabStops: tabs,
      spacing: { before: o.heading ? 160 : 0, after: 0 },
      children: [left, ...(right ? [new TextRun({ text: `\t${right}`, italics: !!o.italicRight })] : [])],
    });
  const children: InstanceType<typeof Paragraph>[] = [
    new Paragraph({ heading: HeadingLevel.TITLE, children: [new TextRun({ text: doc.name, bold: true, color, size: 44 })] }),
    ...(doc.headline ? [new Paragraph({ children: [new TextRun({ text: doc.headline, size: 24 })] })] : []),
    new Paragraph({ spacing: { after: 120 }, children: [new TextRun(doc.contact.join("  |  "))] }),
  ];
  for (const s of doc.sections) {
    children.push(
      new Paragraph({
        heading: HeadingLevel.HEADING_1,
        spacing: { before: 240, after: 100 },
        border: { bottom: { style: BorderStyle.SINGLE, size: 6, color, space: 2 } },
        children: [new TextRun({ text: s.heading.toUpperCase(), bold: true, color, size: 24 })],
      }),
    );
    for (const p of s.paras) children.push(new Paragraph({ spacing: { after: 80 }, children: [new TextRun(p)] }));
    for (const it of s.items) {
      if (it.positions.length === 1) {
        const p = it.positions[0]!;
        children.push(row(new TextRun({ text: p.title, bold: true }), p.dates, { heading: true }), row(new TextRun(it.org), it.where, { italicRight: true }));
      } else {
        children.push(row(new TextRun({ text: it.org, bold: true }), it.where, { heading: true, italicRight: true }));
        for (const p of it.positions) children.push(row(new TextRun(p.title), p.dates));
      }
      for (const l of it.lines) children.push(new Paragraph({ bullet: { level: 0 }, children: [new TextRun(l)] }));
    }
    for (const l of s.list) children.push(new Paragraph({ bullet: { level: 0 }, children: [new TextRun(l)] }));
  }
  const d = new Document({
    title: doc.title,
    creator: doc.name || "open-job-search",
    styles: {
      default: {
        document: { run: { font: WORD_FONT[doc.font], size: doc.font === "serif" ? 20 : 21, language: { value: doc.lang } } },
        heading1: { run: { font: WORD_FONT[doc.font], color } },
        heading2: { run: { font: WORD_FONT[doc.font], color: "000000", size: doc.font === "serif" ? 20 : 21 } },
        title: { run: { font: WORD_FONT[doc.font] } },
      },
    },
    sections: [{ properties: { page: { size: page.size, margin: page.margin } }, children }],
  });
  return new Uint8Array(await Packer.toBuffer(d));
}

export async function renderLetterDocx(doc: LetterDoc): Promise<Uint8Array> {
  const { Document, HeadingLevel, Packer, Paragraph, TextRun } = await import("docx");
  const page = wordPage(doc.paper);
  const p = (t: string) => new Paragraph({ spacing: { after: 200 }, children: [new TextRun(t)] });
  const d = new Document({
    title: doc.title,
    creator: doc.name || "open-job-search",
    styles: {
      default: {
        document: { run: { font: WORD_FONT[doc.font], size: doc.font === "serif" ? 21 : 22, language: { value: doc.lang } } },
        title: { run: { font: WORD_FONT[doc.font] } },
      },
    },
    sections: [
      {
        properties: { page: { size: page.size, margin: page.margin } },
        children: [
          new Paragraph({ heading: HeadingLevel.TITLE, children: [new TextRun({ text: doc.name, bold: true, color: WORD_ACCENT[doc.accent], size: 44 })] }),
          new Paragraph({ spacing: { after: 400 }, children: [new TextRun(doc.contact.join("  |  "))] }),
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
  const read = await extractText(proxy, { mergePages: true });
  const { totalPages } = read;
  // Our words are never split to fit a line, so a hyphen at a line's end is one the writer put there ("late-delivery").
  const text = read.text.replace(/(?<=\p{L})-\n(?=\p{L})/gu, "-");
  const flat = normaliseForQuote(text);
  const problems: string[] = [];
  if (GARBLED.test(text)) problems.push("some characters didn't come through as text");
  if (/[–—]/.test(text)) problems.push("an en or em dash, which some hiring systems drop");
  const headline: [string, string][] = "headline" in doc && doc.headline ? [["the line under the name", doc.headline]] : [];
  const want: [string, string][] = [["the name", doc.name], ...headline, ...doc.contact.map((c) => ["a contact detail", c] as [string, string])];
  if ("sections" in doc) {
    const parts = (it: CvItem) => (it.positions.length === 1 ? [it.positions[0]!.title, it.positions[0]!.dates, it.org, it.where] : [it.org, it.where, ...it.positions.flatMap((p) => [p.title, p.dates])]);
    want.push(...doc.sections.flatMap((s) => [["a heading", s.heading] as [string, string], ...[...s.paras, ...s.items.flatMap((i) => [...parts(i), ...i.lines]), ...s.list].map((t) => ["a line", t] as [string, string])]));
    // A title and its dates on one line, so a parser reading by gaps doesn't split them into columns.
    const lines = text.split("\n").map(normaliseForQuote);
    for (const p of doc.sections.flatMap((s) => s.items.flatMap((i) => i.positions)))
      if (p.dates && !lines.some((l) => l.includes(normaliseForQuote(p.title)) && l.includes(normaliseForQuote(p.dates)))) problems.push(`a title and its dates came back on separate lines: "${p.title}"`);
  }
  if (!("sections" in doc)) want.push(["the date", doc.date], ["who it's to", doc.to], ["the greeting", doc.greeting], ...doc.paras.map((t) => ["a paragraph", t] as [string, string]), ["the sign-off", doc.signOff]);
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
