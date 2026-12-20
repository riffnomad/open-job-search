import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { assembleCv, bundledTypst, checkDraft, createEntry, cvFor, cvSetup, type Draft, type GenerateRequest, holdToProfile, installedTypst, isReady, listCvs, type LLMProvider, markCvSeen, newCv, newSince, packText, previewCv, profileDir, readAim, removeCv, saveChoices, saveVersion, writeDraft } from "../src/index.ts";

// Synthetic examples. Not real people or companies.
let root: string;
let env: Record<string, string>;
let file: string;

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), "ojs-cvs-"));
  env = { OJS_ROOT: root };
  const search = join(root, "data", "sam", "searches", "ops");
  mkdirSync(search, { recursive: true });
  writeFileSync(join(root, "data", "sam", "person.json"), JSON.stringify({ name: "Sam" }));
  writeFileSync(join(search, "search.yaml"), "name: Operations\ntargetRoles: [Operations manager]\nangle:\n  leadWith: [the night shift]\n");
  const dir = profileDir(env, "sam");
  await createEntry("role", { employer: "Acme Logistics", positions: [{ title: "Shift Supervisor", start: "2021-03" }] }, dir);
  file = join(dir, "roles", readdirSync(join(dir, "roles"))[0]!);
  bullets("Supervised a night shift of 12 people.", "Helped cut picking errors by 20%.");
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

const bullets = (...texts: string[]) => writeFileSync(file, `${readFileSync(file, "utf8").split("\n---\n")[0]}\n---\n\n## Achievements\n${texts.map((t) => `- ${t} [you]\n`).join("")}`);

describe("a CV to give out", () => {
  test("the writer is told the kind of work they want, as a wish, and never a job or an ad", async () => {
    const about = (await readAim(env, "sam", { kind: "search", search: "ops" }))!;
    expect(about).toEqual({ title: "Operations", aim: { work: "Operations manager", leadWith: ["the night shift"] } });
    const { pack } = await cvSetup(env, "sam", about.aim);
    expect(packText(pack)).toStartWith("The kind of work they want next (not work they've necessarily done): Operations manager\nWhat they'd like to lead with: the night shift");
    expect(packText(pack)).not.toContain("Job 0");
    expect(packText((await cvSetup(env, "sam", {})).pack)).toStartWith("An all-round CV");

    let asked: GenerateRequest | undefined;
    const e = pack.entries[0]!;
    const ai = { id: "fake", generateText: async (r: GenerateRequest) => ((asked = r), JSON.stringify({ lines: [{ section: "Experience", role: e.role, text: e.text, from: [e.id] }] })) } as unknown as LLMProvider;
    await writeDraft(ai, { kind: "cv", pack, adText: "" });
    expect(asked!.system).toContain("It isn't for one job");
    expect(await readAim(env, "sam", { kind: "search", search: "gone" })).toBeUndefined();
  });

  test("a job they're aiming for is never put under their name", async () => {
    const cv = await newCv(env, "sam", { kind: "work", work: "Training manager" }, "Training manager");
    await saveChoices(cv.dir, { headline: "job", font: "serif" });
    const { pack } = await cvSetup(env, "sam", { work: "Training manager" }, cv.dir);
    expect(pack.choices).toMatchObject({ headline: "profile", font: "serif" });
    const e = pack.entries[0]!;
    const draft: Draft = { kind: "cv", lines: [{ section: "Experience", role: e.role, text: e.text, from: [e.id] }] };
    expect(assembleCv(draft, pack).headline).toBeUndefined();
    expect(assembleCv(draft, { ...pack, facts: { ...pack.facts, headline: "Warehouse supervisor" } }).headline).toBe("Warehouse supervisor");
    await removeCv(cv);
  });

  test("each is kept in its own folder, one for each kind of work, and removed whole", async () => {
    const a = await newCv(env, "sam", { kind: "work", work: "Über nights / days" }, "Über nights / days");
    const b = await newCv(env, "sam", { kind: "work", work: "uber nights days" }, "uber nights days");
    expect([a.id, b.id]).toEqual(["uber-nights-days", "uber-nights-days-2"]);
    const all = await listCvs(env, "sam");
    expect(cvFor(all, { kind: "work", work: "ÜBER NIGHTS / DAYS" })?.id).toBe(a.id);
    expect(cvFor(all, { kind: "all" })).toBeUndefined();
    await removeCv(a);
    await removeCv(b);
    expect([existsSync(a.dir), (await listCvs(env, "sam")).length]).toEqual([false, 0]);
  });

  test("a line whose profile line has changed stops passing, and passes again if that's undone; new lines are pointed out", async () => {
    const cv = await newCv(env, "sam", { kind: "all" }, "All-round");
    const { pack } = await cvSetup(env, "sam", {}, cv.dir);
    await markCvSeen(cv, pack);
    const [shift, errors] = pack.entries;
    const draft: Draft = { kind: "cv", lines: [shift!, errors!].map((e) => ({ section: "Experience", role: e.role, text: e.text, from: [e.id] })) };
    const v = await saveVersion(cv.dir, { kind: "cv", roleId: 0, by: "fake", draft, findings: checkDraft(draft, { pack }).findings, claims: [0, 1].map((line) => ({ line, claim: "c", verdict: "supported" as const })) });
    const kept = (await listCvs(env, "sam"))[0]!;
    expect([isReady(holdToProfile(v, pack)), newSince(kept, pack).length]).toEqual([true, 0]);

    bullets("Supervised a night shift of 14 people.", "Helped cut picking errors by 20%.");
    const now = (await cvSetup(env, "sam", {}, cv.dir)).pack;
    const held = holdToProfile(v, now);
    expect(isReady(held)).toBe(false);
    expect(held.findings.filter((f) => f.level === "block").map((f) => [f.line, f.check])).toEqual([[0, "cites"]]);
    expect(newSince(kept, now).map((e) => e.text)).toEqual(["Supervised a night shift of 14 people."]);

    // A version saved while the line was gone passes again once it's back.
    bullets("Supervised a night shift of 12 people.", "Helped cut picking errors by 20%.");
    expect(isReady(holdToProfile(held, (await cvSetup(env, "sam", {}, cv.dir)).pack))).toBe(true);
    await removeCv(cv);
  });
});

describe("a CV in German", () => {
  test("its nouns aren't taken for made-up names; numbers are still held to the profile", async () => {
    const { pack } = await cvSetup(env, "sam", {});
    const e = pack.entries.find((x) => x.text.includes("night shift"))!;
    const check = (text: string, lang: string) => checkDraft({ kind: "cv", lines: [{ section: "Experience", role: e.role, text, from: [e.id] }] }, { pack: { ...pack, choices: { ...pack.choices, lang } } }).findings.filter((f) => f.level === "block").map((f) => f.check);
    expect(check("Nachtschicht mit 12 Beschäftigten geleitet.", "de")).not.toContain("names");
    expect(check("Nachtschicht mit 40 Beschäftigten betreut.", "de-AT")).toContain("numbers");
    expect(check("Nachtschicht mit SAP betreut.", "de")).toContain("names");
    expect(check("Supervised a night shift for Northgate.", "en-GB")).toContain("names");
  });
});

describe("the pages as pictures", () => {
  const doc = async (lines: number, paper: "a4" | "letter") => {
    const { pack } = await cvSetup(env, "sam", {});
    const e = pack.entries[0]!;
    const draft: Draft = { kind: "cv", lines: Array.from({ length: lines }, () => ({ section: "Experience", role: e.role, text: "Ran <one> & all of the night shift's checks.", from: [e.id] })) };
    return assembleCv(draft, { ...pack, facts: { ...pack.facts, name: "Sam Example" }, choices: { ...pack.choices, paper } });
  };

  test("one picture a page, each a window on its own page, with no script in it", async () => {
    const engine = await bundledTypst();
    if (!engine) return;
    for (const [paper, height] of [["a4", 841.89], ["letter", 792]] as const) {
      const one = await previewCv(await doc(3, paper), engine);
      expect(one).toHaveLength(1);
      const two = await previewCv(await doc(70, paper), engine);
      expect(two).toHaveLength(2);
      expect(two[0]).toContain(` viewBox="0 0.00 `);
      expect(two[1]).toContain(` viewBox="0 ${height.toFixed(2)} `);
      // One white background each, behind its own page: Typst draws every page's over the first.
      for (const [i, svg] of two.entries()) expect([...svg.matchAll(/<[^>]*fill="#ffffff"[^>]*>/g)].map((m) => m[0])).toEqual([`<rect y="${(i * height).toFixed(2)}" width="100%" height="100%" fill="#ffffff"/>`]);
      for (const svg of two) expect(svg).not.toMatch(/<script|<foreignObject|\son\w+=/i);
    }
  });

  test("an installed Typst gives a picture a page, in page order", async () => {
    if (process.platform === "win32") return;
    const bin = join(root, "typst");
    writeFileSync(bin, `#!/bin/sh\nif [ "$1" = "--version" ]; then echo "typst 0.15.1"; exit 0; fi\nfor n in 1 2 10; do echo "<svg>$n</svg>" > cv-$n.svg; done\n`);
    chmodSync(bin, 0o755);
    expect((await (await installedTypst(bin))!.svg("", {})).map((s) => s.trim())).toEqual(["<svg>1</svg>", "<svg>2</svg>", "<svg>10</svg>"]);
  });
});
