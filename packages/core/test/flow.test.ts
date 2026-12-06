import { afterEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FlowError, flowStatus, markStepDone, reopenStep } from "../src/flow.ts";
import { applicationDir, companySighting, markSent, openStore, parseBriefYaml, parseOfferYaml, recordEvent, saveBrief, saveJobs, setRoleState, tracked } from "../src/index.ts";
import { addBullets, createEntry } from "../src/profile/store.ts";

const roots: string[] = [];
async function workspace() {
  const root = await mkdtemp(join(tmpdir(), "ojs-flow-"));
  roots.push(root);
  await mkdir(join(root, "documents", "sam"), { recursive: true });
  return { person: join(root, "data", "sam"), profile: join(root, "data", "sam", "profile"), documents: join(root, "documents", "sam"), store: join(root, "data", "jobs.db") };
}
afterEach(async () => {
  await Promise.all(roots.splice(0).map((r) => rm(r, { recursive: true, force: true })));
});

describe("flow", () => {
  test("starts at step 1, which needs at least one role", async () => {
    const ws = await workspace();
    const s = await flowStatus(ws);
    expect(s.current).toBe("experience");
    expect(s.steps.map((x) => [x.id, x.state])).toEqual([["experience", "current"], ["past-lives", "locked"], ["targets", "locked"], ["preferences", "locked"], ["jobs", "locked"], ["warm-paths", "locked"], ["applications", "locked"], ["tracking", "locked"]]);
    expect(s.steps[0]!.blockers).toEqual(["No roles yet: import a CV or add a role first."]);
    await expect(markStepDone("experience", ws)).rejects.toThrow(/No roles yet/);
    await expect(markStepDone("past-lives", ws)).rejects.toThrow(/Step 1 comes first/);
  });

  test("suggests, never requires: undug roles, documents to import, open questions", async () => {
    const ws = await workspace();
    await createEntry("role", { employer: "Acme", positions: [{ title: "Engineer", start: "2020" }] }, ws.profile);
    await createEntry("role", { employer: "Globex", positions: [{ title: "Intern", start: "2018" }] }, ws.profile);
    await addBullets("acme", { section: "Stories", texts: ["A story."], source: { kind: "dig", date: "2026-11-21" } }, ws.profile);
    await addBullets("globex", { section: "Still to ask", texts: ["What did you build?"], source: { kind: "dig", date: "2026-11-21" } }, ws.profile);
    await writeFile(join(ws.documents, "old-cv.txt"), "An old CV");
    const step = (await flowStatus(ws)).steps[0]!;
    expect(step.progress).toEqual(["2 roles, 1 line of experience", "2 of 2 roles dug into"]);
    expect(step.suggestions).toEqual(["Import old-cv.txt (new or changed in documents/)", '1 question saved under "Still to ask"']);
    expect(step.blockers).toEqual([]);
  });

  test("steps go in order, are remembered, and can be reopened", async () => {
    const ws = await workspace();
    await createEntry("role", { employer: "Acme", positions: [{ title: "Engineer", start: "2020" }] }, ws.profile);
    const after1 = await markStepDone("1", { ...ws, now: new Date("2026-11-21T10:00:00Z") });
    expect(after1.current).toBe("past-lives");
    expect(after1.steps[0]).toMatchObject({ state: "done", doneAt: "2026-11-21T10:00:00.000Z" });
    expect(JSON.parse(await readFile(join(ws.person, "flow.json"), "utf8"))).toEqual({ version: 1, done: { experience: "2026-11-21T10:00:00.000Z" } });
    expect((await stat(join(ws.person, "flow.json"))).mode & 0o777).toBe(0o600);
    await expect(markStepDone("experience", ws)).rejects.toThrow(/already done/);

    // No past lives is fine: the person decides.
    const after2 = await markStepDone("past-lives", ws);
    expect(after2.current).toBe("targets");

    // Step 3 needs a search; fit is suggested, and flagged again once the profile moves on.
    const targets = after2.steps[2]!;
    expect(targets.progress).toEqual(["No searches yet"]);
    expect(targets.blockers).toEqual(["No searches yet: decide what to look for first."]);
    await mkdir(join(ws.person, "searches", "eng"), { recursive: true });
    await writeFile(join(ws.person, "searches", "eng", "search.yaml"), "name: Engineering\ntargetRoles: [Engineer]\nwhy: [Loves it]\ntitles: { core: [Engineer], open: [{ title: Member of Technical Staff, if: pay at or above target }] }\nfit: { level: good, assessedAt: 2026-11-21, profileChange: 1 }\n");
    await mkdir(join(ws.person, "searches", "mgmt"), { recursive: true });
    await writeFile(join(ws.person, "searches", "mgmt", "search.yaml"), "name: Management\n");
    const s3 = (await flowStatus(ws)).steps[2]!;
    expect(s3.progress).toEqual(["2 searches: Engineering, Management"]);
    expect(s3.suggestions).toEqual(['Add target roles to "Management"', 'Ask why they want "Management"', 'Build the titles to search for "Management": exact ones, similar ones the profile backs, flat titles worth a look, words that rule a title out', 'Assess how well the profile backs "Management"']);
    await addBullets("acme", { section: "Stories", texts: ["Another story."], source: { kind: "dig", date: "2026-11-21" } }, ws.profile);
    expect((await flowStatus(ws)).steps[2]!.suggestions).toEqual([
      '"Engineering": the profile has 1 change since its fit was assessed; check it again',
      'Add target roles to "Management"',
      'Ask why they want "Management"',
      'Build the titles to search for "Management": exact ones, similar ones the profile backs, flat titles worth a look, words that rule a title out',
      'Assess how well the profile backs "Management"',
    ]);
    const after3 = await markStepDone("targets", ws);
    expect(after3.current).toBe("preferences");

    // Step 4 is per search: it needs one chosen, and remembers which searches are done.
    expect(after3.steps[3]!.blockers).toEqual(["Choose which search to work on: `ojs search use <name>`."]);
    const eng = { ...ws, search: join(ws.person, "searches", "eng") };
    const s4 = (await flowStatus(eng)).steps[3]!;
    expect(s4.progress).toEqual(["Nothing set yet", "Other searches still to do: Management"]);
    expect(s4.blockers).toEqual(["Nothing saved for this search yet: `ojs prefs set`."]);
    await writeFile(join(ws.person, "preferences.yaml"), "version: 1\nlocations: [London]\nworkMode: [hybrid]\nreasons: { workMode: Likes the team days }\n");
    await writeFile(
      join(eng.search, "search.yaml"),
      "name: Engineering\ntargetRoles: [Engineer]\nsalary: { min: 90000, target: 80000 }\npriorities: [pay, growth]\n",
    );
    const s4b = (await flowStatus(eng)).steps[3]!;
    expect(s4b.progress).toEqual(["4 preferences set (2 from their usual ones)", "Priorities: pay, growth", "1 hard rule: Pay at least 90,000 GBP a year", "Other searches still to do: Management"]);
    expect(s4b.suggestions).toEqual([
      "This search has no titles to search for yet (step 3's list): build them with `ojs search titles` (see the targets skill)",
      "Ask if anything would rule a job out",
      "Ask why: locations, salary, priorities",
      "Check: The salary minimum (90,000 GBP a year) is above the target (80,000 GBP a year).",
    ]);
    const after4 = await markStepDone("preferences", eng);
    expect(after4.current).toBe("jobs");
    expect(JSON.parse(await readFile(join(eng.search, "flow.json"), "utf8")).done.preferences).toBeString();

    // Step 5 needs at least one job found; its progress comes from the job store.
    expect(after4.steps[4]).toMatchObject({ progress: ["No jobs found yet", "Other searches still to do: Management"], blockers: [expect.stringMatching(/No jobs found/)] });
    const store = openStore(ws.store);
    const seenAt = "2026-11-20T10:00:00.000Z";
    const jobs = [1, 2, 3].map((n) => ({ id: `greenhouse:acme:${n}`, source: "greenhouse", board: "acme", company: "Acme", title: `Engineer ${n}`, locations: ["London"], url: `https://example.com/${n}`, pay: [] }));
    const saved = saveJobs(store, jobs, { seenAt, sighting: (j) => companySighting(j, seenAt), search: { person: "sam", search: "eng" } });
    setRoleState(store, { person: "sam", search: "eng", roleId: saved.byJob.get(jobs[0]!.id)!.roleId, state: "dismissed", reason: "place", by: "person" });
    store.close();
    const s5 = (await flowStatus(eng)).steps[4]!;
    expect(s5.progress).toEqual(["2 jobs found, 2 new since they last looked", "None judged yet", "0 saved, 1 dismissed", "No plan yet for looking again", "Other searches still to do: Management"]);
    expect(s5.suggestions[0]).toMatch(/ojs jobs todo/);
    expect(s5.suggestions.at(-1)).toMatch(/make a plan/);
    expect(s5.blockers).toEqual([]);
    const after5 = await markStepDone("jobs", eng);
    expect(after5.current).toBe("warm-paths");
    // Step 6 never blocks: someone with no network still gets search links.
    expect(after5.steps[5]).toMatchObject({
      progress: ["No contacts saved yet", "No saved, strong or good jobs yet", "Other searches still to do: Management"],
      blockers: [],
    });
    expect(after5.steps[5]!.suggestions[0]).toMatch(/connected to there/);
    const after6 = await markStepDone("warm-paths", eng);
    expect(after6.current).toBe("applications");
    // Step 7 doesn't block either: it says what's started, ready and sent.
    expect(after6.steps[6]).toMatchObject({ progress: ["No saved jobs yet: save the ones they'd apply to in step 5", "Other searches still to do: Management"], blockers: [] });
    // Saved jobs: one closing soon goes first; one closed before they applied is asked about; old sightings want a check.
    const st7 = openStore(ws.store);
    const closing = { ...jobs[2]!, closesAt: "2026-12-03" };
    const four = { ...jobs[2]!, id: "greenhouse:acme:4", title: "Engineer 4", url: "https://example.com/4" };
    const s7saved = saveJobs(st7, [closing, four], { seenAt, sighting: (j) => companySighting(j, seenAt), search: { person: "sam", search: "eng" } });
    for (const j of [closing, four]) setRoleState(st7, { person: "sam", search: "eng", roleId: s7saved.byJob.get(j.id)!.roleId, state: "saved", by: "person" });
    st7.db.prepare("UPDATE ads SET closed_at = ? WHERE id = ?").run("2026-11-25T10:00:00.000Z", four.id);
    st7.close();
    const s7 = (await flowStatus({ ...eng, now: new Date("2026-12-01T12:00:00Z") })).steps[6]!;
    expect(s7.suggestions).toEqual([
      "Engineer 4 at Acme has closed before they applied: ask whether to keep it saved or dismiss it",
      "Engineer 3 at Acme closes on 2026-12-03: start it first if they still want it",
      "1 saved job not seen open for over 7 days: check they're still open (`ojs jobs check`) before starting",
      `Start the next saved job, Engineer 3 at Acme: \`ojs apply pack ${s7saved.byJob.get(closing.id)!.roleId}\`, then draft the CV from it`,
    ]);
    const after7 = await markStepDone("applications", eng);
    expect(after7.current).toBe("tracking");
    // Step 8 starts once something is sent, and stays open while an application is.
    await expect(markStepDone("tracking", eng)).rejects.toThrow(/Nothing sent yet/);
    // Interviews: a brief once a stage is booked, a debrief once one has happened.
    const app = applicationDir(ws.person, "eng", saved.byJob.get(jobs[1]!.id)!.roleId, "Acme");
    const on = { now: new Date("2026-11-24T12:00:00Z") };
    await markSent(app, { how: "the company's site", versions: {}, at: "2026-11-20" });
    await recordEvent(app, { kind: "stage-add", id: "", name: "Phone screen" }, on);
    await recordEvent(app, { kind: "stage", id: "phone", status: "done", at: "2026-11-24" }, on);
    await recordEvent(app, { kind: "stage-add", id: "", name: "Panel" }, on);
    await recordEvent(app, { kind: "stage", id: "panel", status: "booked", on: "2026-12-10" }, on);
    const s8 = (await flowStatus({ ...eng, now: new Date("2026-11-26T12:00:00Z") })).steps[7]!;
    expect(s8.suggestions).toEqual(expect.arrayContaining([expect.stringMatching(/Acme: Panel is booked: prepare a brief .*interview prep/), expect.stringMatching(/Acme: Phone screen has happened: a debrief .*interview debrief/)]));
    // With a brief saved, a practice interview is offered instead.
    await saveBrief(app, (await tracked(app)).stages[1]!, parseBriefYaml(`questions: [{q: "Why us?", from: inferred}]`), { company: "Acme", title: "Engineer 2", stories: [] });
    const withBrief = (await flowStatus({ ...eng, now: new Date("2026-11-26T12:00:00Z") })).steps[7]!;
    expect(withBrief.suggestions).toContainEqual(expect.stringMatching(/Acme: offer a practice interview for Panel .*interview practice/));
    const later = (await flowStatus({ ...eng, now: new Date("2026-12-20T12:00:00Z") })).steps[7]!;
    expect(later.suggestions.some((x) => /debrief/.test(x))).toBe(false);
    // An offer: record its terms first, then weigh it.
    await recordEvent(app, { kind: "offer" }, { now: new Date("2026-12-20T12:00:00Z") });
    const offered = (await flowStatus({ ...eng, now: new Date("2026-12-20T12:00:00Z") })).steps[7]!;
    expect(offered.suggestions).toContainEqual(expect.stringMatching(/Acme: an offer: record every term .*ojs offer \d+ --yaml/));
    await recordEvent(app, { kind: "offer", terms: parseOfferYaml("base: {amount: 60000}") }, { now: new Date("2026-12-20T12:00:00Z") });
    const terms = (await flowStatus({ ...eng, now: new Date("2026-12-20T12:00:00Z") })).steps[7]!;
    expect(terms.suggestions).toContainEqual(expect.stringMatching(/Acme: an offer: what it's worth .*offer compare/));
    // Another search starts step 4 afresh, without repeating steps 1 to 3.
    const mgmt = await flowStatus({ ...ws, search: join(ws.person, "searches", "mgmt") });
    expect(mgmt.current).toBe("preferences");
    expect(mgmt.steps[3]!.progress).toContain("2 preferences set (2 from their usual ones)");

    expect(await reopenStep("experience", eng)).toEqual(["experience", "past-lives", "targets", "preferences", "jobs", "warm-paths", "applications"]);
    expect((await flowStatus(ws)).current).toBe("experience");
    await expect(markStepDone("nope", ws)).rejects.toThrow(FlowError);
  });
});
