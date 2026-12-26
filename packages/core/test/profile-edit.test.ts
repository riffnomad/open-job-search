import { describe, expect, test } from "bun:test";
import {
  appendBullets,
  cleanForm,
  entryFromForm,
  FormError,
  newProfileFile,
  parseProfileFile,
  parseProfileYaml,
  PROFILE_YAML_TEMPLATE,
  profileYamlFromForm,
  renderProfileFile,
  sectionBullets,
  settledHeadings,
  settleGuess,
} from "../src/index.ts";

const formErrors = (f: () => unknown) => {
  try {
    f();
  } catch (e) {
    if (e instanceof FormError) return e.errors;
    throw e;
  }
  throw new Error("expected a FormError");
};

describe("cleanForm", () => {
  test("blank fields and blank rows mean not given", () => {
    expect(cleanForm({ a: " x ", b: "", rows: [{ c: "" }, { c: "y" }], s: [{ on: true, d: "" }] })).toEqual({ a: "x", rows: [{ c: "y" }], s: [] });
  });
});

describe("profile.yaml from a form", () => {
  test("fills in the template, keeping its comments and the note at the end", () => {
    const out = profileYamlFromForm(null, {
      basics: { name: "Sam Taylor", headline: "Ops lead", email: "", links: [{ label: "", url: "" }] },
      languages: [{ language: "English", level: "native" }],
      eligibility: { noticePeriod: "1 month" },
    });
    expect(out).toContain("headline: Ops lead # one line");
    expect(out).toContain('noticePeriod: 1 month # e.g. "1 month"');
    expect(out.trimEnd().endsWith("See `ojs search`.")).toBe(true);
    expect(out).toContain("email:\n");
    expect(out).toContain("certifications: []   # - { name");
    const data = parseProfileYaml(out);
    expect(data.basics.name).toBe("Sam Taylor");
    expect(data.languages).toEqual([{ language: "English", level: "native" }]);
  });

  test("an unchanged form changes nothing, and fields it doesn't know are kept", () => {
    const text = PROFILE_YAML_TEMPLATE.replace("version: 1\n", "version: 1\nmyNote: keep me # mine\n");
    const data = parseProfileYaml(text);
    expect(profileYamlFromForm(text, data)).toBe(text);
    const out = profileYamlFromForm(text, { ...data, basics: { ...data.basics, name: "Sam" } });
    // Only the one line changes.
    expect(out).toBe(text.replace("  name:\n", "  name: Sam\n"));
  });

  test("a cleared field stays as an empty field", () => {
    const filled = profileYamlFromForm(null, { basics: { name: "Sam", location: "Leeds" } });
    const cleared = profileYamlFromForm(filled, { basics: { name: "Sam", location: "" } });
    expect(cleared).toContain("  location:\n");
    expect(parseProfileYaml(cleared).basics.location).toBeUndefined();
  });

  test("each wrong field is named, in plain words", () => {
    const errors = formErrors(() => profileYamlFromForm(null, { basics: { email: "nope" }, education: [{ institution: "Leeds College", start: "spring" }], languages: [{ language: "French" }, { language: "Welsh", level: "so-so" }] }));
    expect(errors).toEqual([
      { path: "basics.email", message: "That doesn't look like an email address." },
      { path: "languages.1.level", message: "Pick one of the choices." },
      { path: "education.0.start", message: "Write the year, or year and month: 2021 or 2021-03." },
    ]);
  });
});

function sampleRole(): string {
  let doc = newProfileFile("role", { employer: "Brightside Cafe", positions: [{ title: "Barista", start: "2018-01" }], skills: [] });
  doc = appendBullets(doc, "Achievements", [
    { text: "Cut waste by 20%", source: { kind: "cv" } },
    { text: "Trained 4 staff", source: { kind: "cv" } },
  ]);
  doc = appendBullets(doc, "To confirm", [{ text: "Handled the cash", source: { kind: "inferred", from: "cv" } }]);
  return renderProfileFile(doc).replace("employer:", "# my note\nemployer:").replace("## Context\n", "## Context\n\nA busy cafe.\n");
}

describe("a role from a form", () => {
  const text = sampleRole();
  const doc = parseProfileFile("role", text);
  const at = (h: string) => doc.sections.findIndex((s) => s.heading === h);
  const all = () =>
    doc.sections.flatMap((s, si) => sectionBullets(s).map((b, bi) => ({ id: `${si}:${bi}`, section: s.heading, text: b.text })));

  test("sending everything back unchanged changes nothing", () => {
    expect(entryFromForm("role", text, { details: { ...doc.frontMatter }, lines: all() })).toBe(text);
  });

  test("details change in place, keeping comments and the body", () => {
    const out = entryFromForm("role", text, { details: { employer: "Brightside Café", positions: [{ title: "Barista", start: "2018-01", end: "2020-12" }], location: "Leeds", skills: ["coffee"] } });
    expect(out).toContain("# my note\nemployer: Brightside Café");
    expect(out).toContain("end: 2020-12");
    expect(out.slice(out.indexOf("\n---\n"))).toBe(text.slice(text.indexOf("\n---\n")));
    expect(parseProfileFile("role", out).frontMatter.location).toBe("Leeds");
  });

  test("a rewritten line becomes yours; a removed one goes; a confirmed guess moves and becomes yours; prose stays", () => {
    const lines = all()
      .filter((l) => l.text !== "Trained 4 staff")
      .map((l) => (l.text === "Cut waste by 20%" ? { ...l, text: "Cut waste by about 20%" } : l.text === "Handled the cash" ? { ...l, section: "Achievements", confirm: true } : l));
    const out = entryFromForm("role", text, { lines: [...lines, { section: "Context", text: "Open 7 days a week" }] });
    const got = parseProfileFile("role", out);
    const of = (h: string) => sectionBullets(got.sections[at(h)]!).map((b) => `${b.text} [${b.source.kind}]`);
    expect(of("Achievements")).toEqual(["Cut waste by about 20% [you]", "Handled the cash [you]"]);
    expect(of("To confirm")).toEqual([]);
    expect(of("Context")).toEqual(["Open 7 days a week [you]"]);
    expect(out).toContain("A busy cafe.");
  });

  test("a line only moved keeps its source", () => {
    const lines = all().map((l) => (l.text === "Trained 4 staff" ? { ...l, section: "People and leadership" } : l));
    const out = entryFromForm("role", text, { lines });
    expect(out).toContain("## People and leadership\n- Trained 4 staff [cv]");
  });

  test("wrong details and unknown headings are refused", () => {
    expect(formErrors(() => entryFromForm("role", text, { details: { employer: "", positions: [] } })).map((e) => e.path)).toEqual(["employer", "positions"]);
    expect(formErrors(() => entryFromForm("role", text, { lines: [{ section: "Nowhere", text: "x" }] }))[0]!.message).toContain("Nowhere");
  });

  test("a guess confirmed as it stands keeps the guess, never the reasoning behind it", () => {
    for (const line of ["Trained new starters (because: supervised a team of 8)", "Probably trained new starters, as a supervisor of 8"]) {
      const d = appendBullets(newProfileFile("role", { employer: "Brightside Cafe", positions: [{ title: "Barista", start: "2018-01" }], skills: [] }), "To confirm", [{ text: line, source: { kind: "inferred", from: "cv" } }]);
      const at = `${d.sections.findIndex((s) => s.heading === "To confirm")}:0`;
      expect(settleGuess("role", renderProfileFile(d), at, { confirm: true, text: line, section: "What I owned" })).toContain("- Trained new starters [you]\n");
    }
  });

  test("a guess confirmed can't stay under To confirm", () => {
    const lines = all().map((l) => (l.text === "Handled the cash" ? { ...l, confirm: true } : l));
    expect(formErrors(() => entryFromForm("role", text, { lines }))[0]!.message).toContain("choose where it goes");
  });
});

describe("settling one guess", () => {
  const text = sampleRole();
  const doc = parseProfileFile("role", text);
  const id = `${doc.sections.findIndex((s) => s.heading === "To confirm")}:0`;

  test("confirmed: in their words, under the heading they chose, theirs; nothing else changes", () => {
    const out = settleGuess("role", text, id, { confirm: true, text: "Handled the cash and the safe", section: "What I owned" });
    expect(out).toContain("## What I owned\n- Handled the cash and the safe [you]");
    expect(out).not.toContain("[inferred");
    expect(out).toContain("- Cut waste by 20% [cv]\n- Trained 4 staff [cv]");
    expect(out).toContain("# my note");
  });

  test("rejected: removed, and only it", () => {
    const out = settleGuess("role", text, id, { confirm: false });
    expect(out).not.toContain("Handled the cash");
    expect(out.replace(/\n+/g, "\n")).toBe(text.replace("- Handled the cash [inferred from cv]\n", "").replace(/\n+/g, "\n"));
  });

  test("refused: not a guess, gone, a holding heading, or empty", () => {
    expect(formErrors(() => settleGuess("role", text, `${doc.sections.findIndex((s) => s.heading === "Achievements")}:0`, { confirm: false }))[0]!.path).toBe("guess");
    expect(formErrors(() => settleGuess("role", text, "99:0", { confirm: false }))[0]!.path).toBe("guess");
    expect(formErrors(() => settleGuess("role", text, id, { confirm: true, text: "x", section: "Still to ask" }))[0]!.message).toContain("choose where it goes");
    expect(formErrors(() => settleGuess("role", text, id, { confirm: true, text: " ", section: "Stories" }))[0]!.path).toBe("text");
    expect(settledHeadings(doc)).not.toContain("To confirm");
  });
});
