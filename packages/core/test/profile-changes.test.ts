import { beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, existsSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { addBullets, addEarlierJob, applyImport, applyUndo, createEntry, ExtractedCv, inOrder, loadProfile, moveToPastLife, notOnCv, planImport, planUndo, removeEntry } from "../src/index.ts";

const role = (employer: string, title: string, start: string, end: string, owned: string[] = [`Worked at ${employer}`]) => ({ employer, positions: [{ title, start, end }], context: [], owned, projects: [], achievements: [], skills: [], inferred: [] });
const cv = (...roles: ReturnType<typeof role>[]) => ExtractedCv.parse({ basics: {}, roles });
const acme = role("Acme Logistics", "Planner", "2018", "2020");
const crown = role("The Crown", "Bartender", "2012", "2014");

let dir: string;
const read = async (c: ExtractedCv) => applyImport(dir, planImport(await loadProfile(dir), c, { kind: "cv" }), "cv.txt");
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "ojs-profile-"));
});

describe("jobs an earlier CV had and this one doesn't", () => {
  test("are listed, with how much is in the person's own words, and never removed by reading", async () => {
    await read(cv(acme, crown));
    await addBullets("crown", { section: "What I owned", texts: ["Trained two new starters"], source: { kind: "dig", date: "2026-03-01" } }, dir);
    const next = cv(role("Acme Logistics Ltd", "Planner", "2018", "2020"));
    expect(notOnCv(await loadProfile(dir), next)).toEqual([{ file: "roles/2012-the-crown.md", employer: "The Crown", titles: ["Bartender"], lines: 2, yours: 1 }]);
    await read(next);
    expect((await loadProfile(dir)).roles).toHaveLength(2);
  });

  test("not a job added by hand, nor anything when no jobs were read, nor one whose dates can't be read", async () => {
    await read(cv(acme));
    await createEntry("role", { employer: "Own Shop", positions: [{ title: "Owner", start: "2015" }] }, dir);
    const p = await loadProfile(dir);
    expect(notOnCv(p, cv(crown)).map((g) => g.employer)).toEqual(["Acme Logistics"]);
    expect(notOnCv(p, cv())).toEqual([]);
    expect(notOnCv(p, cv(role("Acme Logistics", "Planner", "a while ago", "")))).toEqual([]);
  });

  test("removing one can be undone, whole, and a file changed meanwhile isn't removed", async () => {
    await read(cv(acme));
    const file = "roles/2018-acme-logistics.md";
    const before = readFileSync(join(dir, file), "utf8");
    expect(await removeEntry(file, dir, { dryRun: true })).toMatchObject({ lines: 1, written: false });
    await expect(removeEntry(file, dir, { expectHash: "nope" })).rejects.toThrow();
    await expect(removeEntry("../config.json", dir)).rejects.toThrow("isn't in this profile");
    expect(existsSync(join(dir, file))).toBe(true);
    const { history } = await removeEntry(file, dir);
    expect(existsSync(join(dir, file))).toBe(false);
    await applyUndo(await planUndo(dir, history!), dir);
    expect(readFileSync(join(dir, file), "utf8")).toBe(before);
  });
});

test("a job moved to past lives isn't made again as a role when the CV is read again; new lines are mentioned", async () => {
  await read(cv(acme, crown));
  await moveToPastLife("crown", { field: "Hospitality" }, dir);
  const p = await loadProfile(dir);
  expect(planImport(p, cv(acme, crown), { kind: "cv" })).toMatchObject({ files: [], skipped: [] });
  const more = planImport(p, cv(acme, role("The Crown", "Bartender", "2012", "2014", ["Worked at The Crown", "Ran quiz night"])), { kind: "cv" });
  expect(more.files).toEqual([]);
  expect(more.skipped[0]!.reason).toMatch(/under Hospitality.*Ran quiz night$/);
  // Another job at the same employer is still a role.
  expect(planImport(p, cv(role("The Crown", "Area Manager", "2021", "2023")), { kind: "cv" }).files).toHaveLength(1);
});

test("an earlier job starts a past life, and another of the same kind joins it", async () => {
  expect(await addEarlierJob({ field: "Hospitality", title: "Bartender", employer: "The Crown", period: "summers" }, dir)).toEqual({ file: "past-lives/hospitality.md", merged: false });
  expect(await addEarlierJob({ field: " hospitality ", title: "Waiter" }, dir)).toEqual({ file: "past-lives/hospitality.md", merged: true });
  await expect(addEarlierJob({ field: "Hospitality", title: "waiter" }, dir)).rejects.toThrow("already in your past lives");
  await expect(addEarlierJob({ field: "", title: "Waiter" }, dir)).rejects.toThrow("what kind of work");
  await expect(addEarlierJob({ field: "Retail", title: " " }, dir)).rejects.toThrow("what you did");
  expect((await loadProfile(dir)).pastLives[0]!.doc.frontMatter).toMatchObject({ field: "Hospitality", roles: [{ title: "Bartender", employer: "The Crown", period: "summers" }, { title: "Waiter" }] });
});

test("positions read in the order they were held, the current one last", () => {
  const p = [{ title: "Lead", start: "2021-03" }, { title: "Senior", start: "2019", end: "2021-03" }, { title: "Junior", start: "2017", end: "2019" }];
  expect(inOrder(p).map((x) => x.title)).toEqual(["Junior", "Senior", "Lead"]);
  expect(inOrder([{ title: "B", start: "2019" }, { title: "A", start: "2019", end: "2020" }]).map((x) => x.title)).toEqual(["A", "B"]);
});

test("a guess the profile already says isn't offered", async () => {
  await read(cv(role("Acme Logistics", "Planner", "2018", "2020", ["Trained new starters"])));
  const next = { ...role("Acme Logistics", "Planner", "2018", "2020", ["Cut fuel costs"]), inferred: [{ guess: "Trained new starters.", because: "led a team" }, { guess: "Set rotas", because: "led a team" }] };
  const { added } = planImport(await loadProfile(dir), ExtractedCv.parse({ basics: {}, roles: [next] }), { kind: "cv" }).files[0]!;
  expect(added.filter((l) => l.startsWith("To confirm"))).toEqual(["To confirm: Set rotas (because: led a team)"]);
});
