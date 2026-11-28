// Switching on a job board that's off by default: the --json output is a contract.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { companySighting, openStore, saveJobs } from "@ojs/core";

const home = await mkdtemp(join(tmpdir(), "ojs-jobs-cli-"));
afterAll(() => rm(home, { recursive: true, force: true }));
const entry = join(import.meta.dir, "../src/index.ts");

function ojs(...args: string[]): { code: number; json: any } {
  const p = Bun.spawnSync(["bun", entry, ...args, "--json"], { env: { ...process.env, OJS_ROOT: home } });
  const stdout = p.stdout.toString().trim();
  const { workingOn: _, ...json } = stdout ? JSON.parse(stdout) : {};
  return { code: p.exitCode, json: stdout ? json : undefined };
}

describe("ojs jobs on / off", () => {
  test("LinkedIn starts off, and searching it says how to switch it on, without a request", () => {
    const board = ojs("jobs", "sources").json.jobBoards.find((b: { id: string }) => b.id === "linkedin");
    expect(board).toMatchObject({ optIn: true, on: false });
    const r = ojs("jobs", "search", "linkedin", "engineer");
    expect(r.code).toBe(1);
    expect(r.json.error).toMatch(/off until you switch it on.*terms.*ojs jobs on linkedin --yes/s);
  });

  test("on without --yes explains and changes nothing; with --yes it's saved; off undoes it", async () => {
    const asked = ojs("jobs", "on", "linkedin").json;
    expect(asked).toMatchObject({ board: "linkedin", on: false, confirmWith: "ojs jobs on linkedin --yes" });
    expect(asked.why).toMatch(/terms/);
    expect(ojs("jobs", "sources").json.jobBoards.find((b: { id: string }) => b.id === "linkedin").on).toBe(false);

    expect(ojs("jobs", "on", "linkedin", "--yes").json).toEqual({ board: "linkedin", on: true });
    expect(JSON.parse(await readFile(join(home, "data", "config.json"), "utf8")).jobBoardsOn).toEqual(["linkedin"]);
    expect(ojs("jobs", "sources").json.jobBoards.find((b: { id: string }) => b.id === "linkedin").on).toBe(true);
    expect(ojs("jobs", "on", "linkedin", "--yes").json).toEqual({ board: "linkedin", on: true });
    expect(JSON.parse(await readFile(join(home, "data", "config.json"), "utf8")).jobBoardsOn).toEqual(["linkedin"]);

    expect(ojs("jobs", "off", "linkedin").json).toEqual({ board: "linkedin", on: false });
    expect(ojs("jobs", "sources").json.jobBoards.find((b: { id: string }) => b.id === "linkedin").on).toBe(false);
  });

  test("boards that are always on have nothing to switch", () => {
    const r = ojs("jobs", "on", "reed", "--yes");
    expect(r.code).toBe(1);
    expect(r.json.error).toMatch(/always on/);
    expect(ojs("jobs", "sources").json.jobBoards.find((b: { id: string }) => b.id === "reed").optIn).toBeUndefined();
  });
});

describe("ojs jobs from", () => {
  test("jobs the agent hands over, from a file or --yaml, shown with the source's credit; bad entries listed", async () => {
    const file = join(home, "handed.yaml");
    await writeFile(file, '- {title: Data Engineer, company: Acme, url: "https://uk.indeed.com/viewjob?jk=1", location: Leeds}\n- {title: No link, company: Globex}\n');
    const r = ojs("jobs", "from", "indeed", "--file", file);
    expect(r.code).toBe(0);
    expect(r.json).toMatchObject({ source: "indeed", handedOver: true, total: 1, skipped: [{ entry: 2 }] });
    expect(r.json.credit).toMatch(/Indeed/);
    expect(r.json.jobs[0].title).toBe("Data Engineer");
    expect(ojs("jobs", "from", "indeed", "--yaml", '[{title: A, company: B, url: "https://x.example/a"}]').json.total).toBe(1);
    expect(ojs("jobs", "sources").json.handedOver).toEqual([expect.objectContaining({ id: "indeed" })]);
  });

  test("an unknown source or nothing to read says how to use it", () => {
    expect(ojs("jobs", "from", "monster", "--yaml", "[]").json.error).toMatch(/can't be handed over from "monster"/);
    expect(ojs("jobs", "from", "indeed").json.error).toMatch(/usage: ojs jobs from/);
  });
});


describe("saving jobs, and jobs list", async () => {
  const root = await mkdtemp(join(tmpdir(), "ojs-saved-cli-"));
  afterAll(() => rm(root, { recursive: true, force: true }));
  const run = (...args: string[]) => {
    const p = Bun.spawnSync(["bun", entry, ...args, "--json"], { env: { ...process.env, OJS_ROOT: root } });
    const stdout = p.stdout.toString().trim();
    return { code: p.exitCode, json: stdout ? JSON.parse(stdout) : undefined };
  };
  const two = '[{title: Data Engineer, company: Acme, url: "https://uk.indeed.com/viewjob?jk=1", location: Leeds}, {title: Platform Engineer, company: Globex Ltd, url: "https://uk.indeed.com/viewjob?jk=2", location: London}]';

  test("without a search, jobs are saved but nothing is new to anyone", () => {
    const r = run("jobs", "from", "indeed", "--yaml", two);
    expect(r.code).toBe(0);
    expect(r.json.saved).toEqual({ newAds: 2, seenBefore: 0, reopened: 0, closed: 0, newCompanies: 2 });
    expect(r.json.jobs[0].new).toBeUndefined();
  });

  test("with a search: new the first time, not after; --no-save only looks; jobs list shows what was found", () => {
    expect(run("person", "add", "sam").code).toBe(0);
    expect(run("search", "add", "engineering").code).toBe(0);
    const first = run("jobs", "from", "indeed", "--yaml", two);
    // Saved before (no search then), but new to this search.
    expect(first.json.saved).toMatchObject({ newAds: 0, seenBefore: 2, newCompanies: 0, newToSearch: 2, search: { person: "sam", search: "engineering" } });
    expect(first.json.jobs.map((j: { new: boolean }) => j.new)).toEqual([true, true]);

    const again = run("jobs", "from", "indeed", "--yaml", '[{title: Data Engineer, company: ACME, url: "https://uk.indeed.com/viewjob?jk=1", location: Leeds}, {title: SRE, company: Initech, url: "https://uk.indeed.com/viewjob?jk=3"}]');
    expect(again.json.saved).toMatchObject({ newAds: 1, seenBefore: 1, newCompanies: 1, newToSearch: 1 });
    expect(Object.fromEntries(again.json.jobs.map((j: { title: string; new: boolean }) => [j.title, j.new]))).toEqual({ "Data Engineer": false, SRE: true });

    const look = run("jobs", "from", "indeed", "--no-save", "--yaml", '[{title: Designer, company: Umbrella, url: "https://uk.indeed.com/viewjob?jk=4"}]');
    expect(look.json.saved).toBe(false);

    const list = run("jobs", "list");
    expect(list.code).toBe(0);
    expect(list.json).toMatchObject({ list: true, search: { person: "sam", search: "engineering" }, total: 3 });
    expect(list.json.saved).toBeUndefined();
    expect(list.json.jobs.map((j: { title: string }) => j.title).sort()).toEqual(["Data Engineer", "Platform Engineer", "SRE"]);
    expect(list.json.jobs.every((j: { firstSeen?: string }) => typeof j.firstSeen === "string")).toBe(true);
    expect(run("jobs", "list", "--since", "2099-01-01").json.total).toBe(0);
    expect(run("jobs", "list", "--source", "reed").json.total).toBe(0);
    expect(run("jobs", "list", "--since", "soon").json.error).toMatch(/--since takes a date/);
  });
});

describe("the same job on several sources", async () => {
  const root = await mkdtemp(join(tmpdir(), "ojs-same-cli-"));
  afterAll(() => rm(root, { recursive: true, force: true }));
  const run = (...args: string[]) => {
    const p = Bun.spawnSync(["bun", entry, ...args, "--json"], { env: { ...process.env, OJS_ROOT: root } });
    const stdout = p.stdout.toString().trim();
    return { code: p.exitCode, json: stdout ? JSON.parse(stdout) : undefined };
  };

  test("a copy elsewhere shows alsoOn; a close title asks maybeSame; jobs same merges; list shows one job, own board first", () => {
    expect(run("person", "add", "sam").code).toBe(0);
    expect(run("search", "add", "engineering").code).toBe(0);
    // Acme's own board, as jobs fetch would save it.
    const store = openStore(join(root, "data", "jobs.db"));
    const at = "2026-11-01T10:00:00.000Z";
    saveJobs(store, [{ id: "greenhouse:acme:1", source: "greenhouse", board: "acme", company: "Acme", title: "Senior Backend Engineer", locations: ["London"], url: "https://job-boards.greenhouse.io/acme/jobs/1", pay: [] }], { seenAt: at, sighting: (j) => companySighting(j, at), search: { person: "sam", search: "engineering" } });
    store.close();

    const copy = run("jobs", "from", "indeed", "--yaml", '[{title: "Senior Backend Engineer - London", company: Acme Ltd, url: "https://uk.indeed.com/viewjob?jk=1", location: London}]');
    expect(copy.json.jobs[0]).toMatchObject({ new: false, alsoOn: [{ source: "greenhouse", url: "https://job-boards.greenhouse.io/acme/jobs/1" }] });
    expect(copy.json.maybeSame).toBeUndefined();

    const close = run("jobs", "from", "indeed", "--yaml", '[{title: "Senior Software Engineer, Backend", company: ACME, url: "https://uk.indeed.com/viewjob?jk=2", location: London}]');
    const job = close.json.jobs[0];
    expect(close.json.maybeSame).toBe(1);
    expect(job.maybeSame).toEqual([expect.objectContaining({ title: "Senior Backend Engineer", company: "Acme", sources: ["greenhouse", "indeed"] })]);

    const same = run("jobs", "same", String(job.roleId), String(job.maybeSame[0].roleId), "--why", "same team");
    expect(same.json).toMatchObject({ verdict: "same", by: "ai", merged: job.maybeSame[0].roleId });

    const list = run("jobs", "list");
    expect(list.json.total).toBe(1);
    expect(list.json.jobs[0].jobs.map((j: { source: string }) => j.source)).toEqual(["greenhouse", "indeed", "indeed"]);
    expect(list.json.jobs[0].maybeSame).toBeUndefined();

    expect(run("jobs", "different", "1").json.error).toMatch(/usage: ojs jobs different/);
    expect(run("jobs", "same", "1", "999").json.error).toMatch(/no job 999/);
  });
});
