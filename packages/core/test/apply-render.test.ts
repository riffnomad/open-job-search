import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  aiNote,
  applicationDir,
  applications,
  assembleCv,
  assembleLetter,
  bundledTypst,
  checkPdfText,
  chooseTypst,
  compareVersions,
  cvText,
  type Draft,
  entryId,
  evidencePack,
  isReady,
  latest,
  letterText,
  markSent,
  parseProfileFile,
  type Profile,
  ProfileData,
  readChoices,
  readSent,
  recordClaims,
  renderDocx,
  renderLetterDocx,
  renderLetterPdf,
  renderPdf,
  itemLines,
  plainUrl,
  saveChoices,
  saveVersion,
  type TypstEngine,
  uncheckedLines,
  versionStatus,
} from "../src/index.ts";

// Synthetic examples. Not real people or companies.
const ROLE = `---
employer: Northwind Freight
positions:
  - { title: Software Engineer, start: 2019-06, end: 2021-02 }
  - { title: Senior Software Engineer, start: 2021-03 }
location: Leeds, West Yorkshire
skills: [TypeScript]
---

## Projects
- Rebuilt route planning in TypeScript; planning fell from 40 minutes to 3 minutes. [dig 2026-11-21]
`;
const OLD = `---
employer: Brightside Retail
positions:
  - { title: Junior Developer, start: 2017-01, end: 2019-05 }
---

## What I owned
- Kept the stock feed running for 40 stores. [cv]
`;
const BAR = `---
field: Hospitality
roles:
  - { title: Bar supervisor, employer: The Crown }
---

## What I did
- Ran Friday shifts for a bar of 12 staff. [you]
`;

const profile = (): Profile => ({
  dir: "/tmp/none",
  exists: true,
  data: ProfileData.parse({
    basics: { name: "Sam Example", email: "sam@example.org", location: "Leeds, West Yorkshire, UK", links: [{ label: "Site", url: "https://example.org/sam" }] },
    education: [{ institution: "Example College", qualification: "BTEC", field: "Engineering", start: "2006", end: "2008" }],
    languages: [{ language: "English", level: "native" }],
    eligibility: { workAuthorization: [{ country: "UK", status: "settled" }, { country: "Spain", status: "citizen" }] },
  }),
  roles: [
    { file: "roles/northwind.md", doc: parseProfileFile("role", ROLE) },
    { file: "roles/brightside.md", doc: parseProfileFile("role", OLD) },
  ],
  pastLives: [{ file: "past-lives/hospitality.md", doc: parseProfileFile("past-life", BAR) }],
  writingSamples: [],
});

const NOW = new Date("2026-11-30T00:00:00Z");
const pack = (choices = {}) => evidencePack(profile(), { roleId: 3, title: "Backend Engineer", company: "Example & Co" }, { now: NOW, choices });
const R = entryId("roles/northwind.md", "Rebuilt route planning in TypeScript; planning fell from 40 minutes to 3 minutes.");
const S = entryId("roles/brightside.md", "Kept the stock feed running for 40 stores.");
const B = entryId("past-lives/hospitality.md", "Ran Friday shifts for a bar of 12 staff.");

const DRAFT: Draft = {
  kind: "cv",
  lines: [
    { section: "Summary", text: "Backend engineer: cut route planning from 40 minutes to 3. Reach me @ sam #1 *always*", from: [R] },
    { section: "Experience", role: "northwind", text: "Rebuilt route planning in TypeScript, from 40 minutes to 3.", from: [R] },
    { section: "Experience", role: "brightside", text: "Kept the stock feed running for 40 stores.", from: [S] },
    { section: "Earlier experience", role: "hospitality", text: "Ran Friday shifts for a bar of 12 staff.", from: [B] },
    { section: "Skills", text: "TypeScript", from: [R] },
  ],
};

const LETTER: Draft = { kind: "letter", lines: [{ section: "Closing", text: "Thanks.", from: [R] }, { section: "Opening", text: "Hello there.", own: true, from: [] }] };

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((r) => rm(r, { recursive: true, force: true })));
});
const temp = async () => {
  const d = await mkdtemp(join(tmpdir(), "ojs-apply-"));
  roots.push(d);
  return d;
};

describe("the CV, assembled", () => {
  test("code fills in name, contact, employers, titles and dates; city only; right to work, never nationality", () => {
    const doc = assembleCv(DRAFT, pack());
    expect(doc.title).toBe("Sam Example, CV");
    expect(doc.contact).toEqual(["sam@example.org", "Leeds", "example.org/sam"]);
    expect([doc.headline, doc.font, doc.accent]).toEqual(["Backend Engineer", "sans", "navy"]);
    expect(doc.sections.map((s) => s.heading)).toEqual(["Summary", "Experience", "Earlier experience", "Skills", "Education", "Languages", "Right to work"]);
    const exp = doc.sections[1]!.items;
    expect(exp[0]).toEqual({
      org: "Northwind Freight",
      where: "Leeds",
      positions: [
        { title: "Senior Software Engineer", dates: "Mar 2021 - Present" },
        { title: "Software Engineer", dates: "Jun 2019 - Feb 2021" },
      ],
      lines: ["Rebuilt route planning in TypeScript, from 40 minutes to 3."],
    });
    expect(exp[1]).toEqual({ org: "Brightside Retail", where: "", positions: [{ title: "Junior Developer", dates: "Jan 2017 - May 2019" }], lines: ["Kept the stock feed running for 40 stores."] });
    expect(doc.sections[2]!.items[0]).toEqual({ org: "Hospitality", where: "", positions: [{ title: "Bar supervisor, The Crown", dates: "" }], lines: ["Ran Friday shifts for a bar of 12 staff."] });
    expect(doc.sections[4]!.list).toEqual(["BTEC, Engineering, Example College"]);
    expect(doc.sections[6]!.paras).toEqual(["Eligible to work in the UK, Spain"]);
    expect(JSON.stringify(doc)).not.toMatch(/citizen|2006|2008|West Yorkshire/);
  });

  test("a visa isn't on the CV, and is never called being eligible", () => {
    const p = pack();
    p.facts.workAuthorization = [{ country: "UK", status: "visa", visaType: "Skilled Worker" }, { country: "France", status: "needs-sponsorship" }];
    expect(JSON.stringify(assembleCv(DRAFT, p))).not.toMatch(/Right to work|[Ee]ligible|Skilled Worker/);
    p.facts.workAuthorization.push({ country: "Spain", status: "settled" });
    expect(assembleCv(DRAFT, p).sections.at(-1)!.paras).toEqual(["Eligible to work in Spain"]);
  });

  test("identity details only when chosen; headings and months in the CV's language", () => {
    const doc = assembleCv(DRAFT, pack({ lang: "de", paper: "a4", show: { fullAddress: true, graduationYears: true } }));
    expect(doc.contact[1]).toBe("Leeds, West Yorkshire, UK");
    expect(doc.sections.map((s) => s.heading)).toContain("Berufserfahrung");
    expect(doc.sections.find((s) => s.heading === "Ausbildung")!.list[0]).toContain("2006 - 2008");
    expect(doc.sections[1]!.items[0]!.positions[0]!.dates).toMatch(/^Mär\S* 2021 - heute$/); // the month's short form varies with ICU data
  });

  test("the look is theirs to choose: typeface, accent, and the line under the name", () => {
    const doc = assembleCv(DRAFT, pack({ font: "serif", accent: "black", headline: "off" }));
    expect([doc.font, doc.accent, doc.headline]).toEqual(["serif", "black", undefined]);
    const withHeadline = (headline: string | undefined, choice: "job" | "profile" | "off") => {
      const p = pack({ headline: choice });
      return assembleCv(DRAFT, { ...p, facts: { ...p.facts, ...(headline ? { headline } : {}) } }).headline;
    };
    expect(withHeadline("Engineer, ex-chef", "profile")).toBe("Engineer, ex-chef");
    expect(withHeadline(undefined, "profile")).toBeUndefined();
    expect(withHeadline("Engineer, ex-chef", "job")).toBe("Backend Engineer");
    expect(assembleLetter(LETTER, pack({ font: "serif", accent: "black" }), { now: NOW })).toMatchObject({ font: "serif", accent: "black" });
  });

  test("links as people write them", () => {
    expect(["https://www.example.org/sam/", "http://example.org", "github.com/sam"].map(plainUrl)).toEqual(["example.org/sam", "example.org", "github.com/sam"]);
  });

  test("an item's heading lines: one position leads with the title, several with the employer", () => {
    const one = { org: "Brightside Retail", where: "", positions: [{ title: "Junior Developer", dates: "Jan 2017 - May 2019" }], lines: [] };
    expect(itemLines(one)).toEqual(["Junior Developer | Jan 2017 - May 2019", "Brightside Retail"]);
    expect(itemLines({ ...one, where: "Leeds", positions: [...one.positions, { title: "Intern", dates: "2016" }] })).toEqual(["Brightside Retail | Leeds", "Junior Developer | Jan 2017 - May 2019", "Intern | 2016"]);
  });

  test("plain text and a letter", () => {
    const text = cvText(assembleCv(DRAFT, pack()));
    expect(text.startsWith("Sam Example\nBackend Engineer\nsam@example.org | Leeds")).toBe(true);
    expect(text).toContain("EXPERIENCE\n\nNorthwind Freight | Leeds\nSenior Software Engineer | Mar 2021 - Present");
    expect(text).not.toMatch(/[–—]/);
    expect(letterText(assembleLetter(LETTER, pack(), { now: NOW }))).toBe("Dear Hiring Manager,\n\nHello there.\n\nThanks.\n\nKind regards,\n\nSam Example\n");
  });

  test("a letter: code's name, contact, date, company, greeting and sign-off, in the CV's language", () => {
    expect(assembleLetter(LETTER, pack(), { now: NOW })).toEqual({
      title: "Sam Example, Cover letter, Example & Co",
      lang: "en-GB",
      paper: "a4",
      font: "sans",
      accent: "navy",
      name: "Sam Example",
      contact: ["sam@example.org", "Leeds"],
      date: "30 November 2026",
      to: "Example & Co",
      greeting: "Dear Hiring Manager,",
      paras: ["Hello there.", "Thanks."],
      signOff: "Kind regards,",
    });
    const de = assembleLetter(LETTER, pack({ lang: "de" }), { now: NOW });
    expect([de.greeting, de.signOff, de.date]).toEqual(["Sehr geehrte Damen und Herren,", "Mit freundlichen Grüßen", "30. November 2026"]);
    expect(() => assembleLetter(DRAFT, pack())).toThrow("only a letter");
  });

  test("a letter as a Word file", async () => {
    const bytes = await renderLetterDocx(assembleLetter(LETTER, pack(), { now: NOW }));
    const { default: mammoth } = await import("mammoth");
    const { value } = await mammoth.extractRawText({ buffer: Buffer.from(bytes) });
    expect(value.replace(/\s+/g, " ")).toContain("30 November 2026 Example & Co Dear Hiring Manager, Hello there. Thanks. Kind regards, Sam Example");
  });

  test("a Word file", async () => {
    const bytes = await renderDocx(assembleCv(DRAFT, pack()));
    expect(bytes.slice(0, 2)).toEqual(new Uint8Array([0x50, 0x4b])); // a zip
    const { default: mammoth } = await import("mammoth");
    const { value } = await mammoth.extractRawText({ buffer: Buffer.from(bytes) });
    expect(value).toContain("Rebuilt route planning in TypeScript, from 40 minutes to 3.");
    expect(value).toContain("Northwind Freight");
    expect(value).toContain("Senior Software Engineer\tMar 2021 - Present"); // dates at a right tab stop, on the title's line
  });
});

describe("Typst", () => {
  const fake = (kind: TypstEngine["kind"], version: string): TypstEngine => ({ kind, version, pdf: async () => new Uint8Array(), svg: async () => [] });

  test("versions compare by number", () => {
    expect(compareVersions("0.14.2", "0.15.1")).toBeLessThan(0);
    expect(compareVersions("0.15.0", "0.9.9")).toBeGreaterThan(0);
    expect(compareVersions("0.14.0", "0.14")).toBe(0);
  });

  test("the newer of bundled and installed; a tie goes to the bundled one; older than 0.14 isn't used", async () => {
    expect((await chooseTypst({ bundled: async () => fake("bundled", "0.14.2"), installed: async () => fake("installed", "0.15.1") })).engine?.kind).toBe("installed");
    expect((await chooseTypst({ bundled: async () => fake("bundled", "0.14.2"), installed: async () => fake("installed", "0.14.2") })).engine?.kind).toBe("bundled");
    expect((await chooseTypst({ bundled: async () => undefined, installed: async () => fake("installed", "0.13.1") })).engine).toBeUndefined();
    const none = await chooseTypst({ bundled: async () => undefined, installed: async () => undefined });
    expect(none).toEqual({ found: [{ kind: "bundled", usable: false }, { kind: "installed", usable: false }] });
  });

  test("the bundled Typst makes an accessible PDF that reads back whole and in order", async () => {
    const engine = await bundledTypst();
    if (!engine) return; // optional dependency not installed on this platform
    expect(compareVersions(engine.version, "0.14.0")).toBeGreaterThanOrEqual(0);
    const doc = assembleCv(DRAFT, pack());
    const pdf = await renderPdf(doc, engine);
    expect(new TextDecoder().decode(pdf.slice(0, 5))).toBe("%PDF-");
    const check = await checkPdfText(pdf, doc);
    expect(check.problems).toEqual([]);
    expect(check.pages).toBe(1);
    // Markup characters in someone's text stay text.
    expect(check.text).toContain("Reach me @ sam #1 *always*");
    // Tagged, with the document's language.
    const raw = new TextDecoder("latin1").decode(pdf);
    expect(raw).toContain("/StructTreeRoot");
    expect(raw).toMatch(/\/Lang\s*\(en-GB\)/);
    // The font shipped with ojs, not whatever the machine has.
    expect(raw).toMatch(/\/BaseFont\s*\/[A-Z]{6}\+SourceSans3/);
  });

  test("a hyphenated word that falls at a line's end isn't taken for a lost line", async () => {
    const engine = await bundledTypst();
    if (!engine) return;
    const doc = assembleCv({ kind: "cv", lines: [...DRAFT.lines.slice(1), { section: "Summary", text: `${"late-delivery night-shift ".repeat(12)}work`, from: [R] }] }, pack());
    expect((await checkPdfText(await renderPdf(doc, engine), doc)).problems).toEqual([]);
  });

  test("the serif choice, in black, reads back as well", async () => {
    const engine = await bundledTypst();
    if (!engine) return;
    const doc = assembleCv(DRAFT, pack({ font: "serif", accent: "black" }));
    const pdf = await renderPdf(doc, engine);
    expect((await checkPdfText(pdf, doc)).problems).toEqual([]);
    expect(new TextDecoder("latin1").decode(pdf)).toMatch(/\/BaseFont\s*\/[A-Z]{6}\+CharisSIL/);
  });

  test("a letter as an accessible PDF that reads back whole and in order", async () => {
    const engine = await bundledTypst();
    if (!engine) return;
    const doc = assembleLetter({ kind: "letter", lines: [{ section: "Opening", text: "Write to me @ home #1, *really*.", own: true, from: [] }, ...LETTER.lines] }, pack(), { now: NOW });
    const pdf = await renderLetterPdf(doc, engine);
    const check = await checkPdfText(pdf, doc);
    expect(check.problems).toEqual([]);
    expect(check.pages).toBe(1);
    expect(check.text).toContain("Write to me @ home #1, *really*.");
    expect(new TextDecoder("latin1").decode(pdf)).toContain("/StructTreeRoot");
  });

  test("the parse check finds what didn't come back", async () => {
    const engine = await bundledTypst();
    if (!engine) return;
    const doc = assembleCv(DRAFT, pack());
    const pdf = await renderPdf(doc, engine);
    const other = { ...doc, sections: [...doc.sections, { heading: "Extra", paras: ["A line that was never rendered"], items: [], list: [] }] };
    const check = await checkPdfText(pdf, other);
    expect(check.ok).toBe(false);
    expect(check.problems).toEqual(['a heading didn\'t come back: "Extra"', 'a line didn\'t come back: "A line that was never rendered"']);
  });
});

describe("versions", () => {
  test("each draft is a new version, never overwritten; ready once every claim holds", async () => {
    const root = await temp();
    const dir = applicationDir(root, "eng", 3, "Example & Co");
    expect(dir).toBe(join(root, "applications", "eng", "3-example-co"));
    const v1 = await saveVersion(dir, { kind: "cv", roleId: 3, by: "agent", draft: DRAFT, findings: [] });
    const v2 = await saveVersion(dir, { kind: "cv", roleId: 3, by: "agent", draft: DRAFT, findings: [{ line: 0, check: "numbers", level: "block", message: "x" }] });
    const l1 = await saveVersion(dir, { kind: "letter", roleId: 3, by: "agent", draft: { kind: "letter", lines: DRAFT.lines.slice(0, 1) }, findings: [] });
    expect([v1.version, v2.version, l1.version]).toEqual([1, 2, 1]);
    expect((await readdir(dir)).sort()).toEqual(["cv.v1.yaml", "cv.v2.yaml", "letter.v1.yaml"]);
    expect(isReady(v1)).toBe(false); // claims not checked
    const ok = (line: number) => ({ line, claim: "c", verdict: "supported" as const, quote: "q" });
    // Part way through a check: the lines with no verdict still hold it back.
    const part = await recordClaims(dir, v1, [ok(0)], "agent");
    expect([isReady(part), uncheckedLines(part), versionStatus(part)]).toEqual([false, [1, 2, 3], "code checks pass; some claims not checked yet"]);
    const checked = await recordClaims(dir, v1, [0, 1, 2, 3].map(ok), "agent");
    expect(isReady(checked)).toBe(true);
    expect(isReady({ ...checked, claims: [{ line: 0, claim: "c", verdict: "overstated" }] })).toBe(false);
    expect((await latest(dir, "cv"))?.version).toBe(2);
  });

  test("sent records which versions went, how, and a note on how AI was used", async () => {
    const root = await temp();
    const dir = applicationDir(root, "eng", 3, "Example & Co");
    const v = await saveVersion(dir, { kind: "cv", roleId: 3, by: "agent", draft: DRAFT, findings: [] });
    const s = await markSent(dir, { how: "the company's site", versions: { cv: v.version } });
    expect(s.ai).toBe(aiNote([v]));
    expect(s.ai).toContain("AI drafted the CV from my own profile");
    await markSent(dir, { how: "a recruiter", versions: { cv: 1 } });
    expect((await readSent(dir)).map((x) => x.how)).toEqual(["the company's site", "a recruiter"]);
    const apps = await applications(root, "eng");
    expect(apps).toMatchObject([{ roleId: 3, folder: "3-example-co", versions: [{ kind: "cv", version: 1, ready: false }] }]);
    expect(JSON.parse(await readFile(join(dir, "sent.json"), "utf8"))).toHaveLength(2);
  });

  test("choices are kept beside the application", async () => {
    const dir = join(await temp(), "a");
    expect(await readChoices(dir)).toEqual({});
    await saveChoices(dir, { lang: "de", show: { nationality: true } });
    expect(await readChoices(dir)).toEqual({ lang: "de", show: { nationality: true } });
  });
});
