// Renders a made-up CV and cover letter to PDFs, for checking them against PDF/UA-1 with veraPDF (CI).
// Synthetic example. Not a real person.
//   bun scripts/sample-cv.ts <out dir>   (writes cv.pdf, cv-serif.pdf and letter.pdf)
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { assembleCv, assembleLetter, chooseTypst, type Draft, entryId, evidencePack, parseProfileFile, ProfileData, renderLetterPdf, renderPdf } from "../packages/core/src/index.ts";

const ROLE = `---
employer: Northwind Freight
positions:
  - { title: Software Engineer, start: 2019-06, end: 2021-02 }
  - { title: Senior Software Engineer, start: 2021-03 }
location: Leeds
skills: [TypeScript, PostgreSQL]
---

## Projects
- Rebuilt route planning in TypeScript; planning fell from 40 minutes to 3 minutes per depot. [dig 2026-11-21]
- Helped the data team move reporting to PostgreSQL. [cv]
`;
const BAR = `---
field: Hospitality
roles:
  - { title: Bar supervisor, employer: The Crown }
---

## What I did
- Ran Friday shifts for a bar of 12 staff, café-style naïve résumé text. [you]
`;

const out = process.argv[2];
if (!out) throw new Error("usage: bun scripts/sample-cv.ts <out dir>");
const profile = {
  dir: "",
  exists: true,
  data: ProfileData.parse({
    basics: { name: "Sam Example", email: "sam@example.org", location: "Leeds, UK", links: [{ label: "Site", url: "https://example.org/sam" }] },
    education: [{ institution: "Example College", qualification: "BTEC", field: "Engineering" }],
    languages: [{ language: "English", level: "native" }],
    eligibility: { workAuthorization: [{ country: "UK", status: "settled" }] },
  }),
  roles: [{ file: "roles/northwind.md", doc: parseProfileFile("role", ROLE) }],
  pastLives: [{ file: "past-lives/hospitality.md", doc: parseProfileFile("past-life", BAR) }],
  writingSamples: [],
};
const r = entryId("roles/northwind.md", "Rebuilt route planning in TypeScript; planning fell from 40 minutes to 3 minutes per depot.");
const h = entryId("roles/northwind.md", "Helped the data team move reporting to PostgreSQL.");
const b = entryId("past-lives/hospitality.md", "Ran Friday shifts for a bar of 12 staff, café-style naïve résumé text.");
const draft: Draft = {
  kind: "cv",
  lines: [
    { section: "Summary", text: "Backend engineer who cut route planning from 40 minutes to 3. Markup stays text: @ # * _ $", from: [r] },
    { section: "Experience", role: "northwind", text: "Rebuilt route planning in TypeScript, from 40 to 3 minutes per depot.", from: [r] },
    { section: "Experience", role: "northwind", text: "Helped the data team move reporting to PostgreSQL.", from: [h] },
    { section: "Earlier experience", role: "hospitality", text: "Ran Friday shifts for a bar of 12 staff, café-style naïve résumé text.", from: [b] },
    { section: "Skills", text: "TypeScript, PostgreSQL", from: [r, h] },
  ],
};
const pack = evidencePack(profile, { roleId: 1, title: "Backend Engineer", company: "Example Co" });
const { engine, found } = await chooseTypst();
if (!engine) throw new Error(`no Typst 0.14 or newer: ${JSON.stringify(found)}`);
const letter: Draft = {
  kind: "letter",
  lines: [
    { section: "Opening", text: "Small shops matter to me: I grew up helping in one. Markup stays text: @ # * _ $", own: true, from: [] },
    { section: "Body", text: "I rebuilt route planning in TypeScript, from 40 minutes to 3 minutes per depot.", from: [r] },
    { section: "Closing", text: "I'd welcome the chance to talk.", from: [r] },
  ],
};
await mkdir(out, { recursive: true });
await writeFile(join(out, "cv.pdf"), await renderPdf(assembleCv(draft, pack), engine));
await writeFile(join(out, "cv-serif.pdf"), await renderPdf(assembleCv(draft, { ...pack, choices: { ...pack.choices, font: "serif", accent: "black", headline: "off" } }), engine));
await writeFile(join(out, "letter.pdf"), await renderLetterPdf(assembleLetter(letter, pack), engine));
console.log(`${out}: cv.pdf, cv-serif.pdf and letter.pdf, made with the ${engine.kind} Typst ${engine.version}`);
