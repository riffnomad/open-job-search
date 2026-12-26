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

describe("ojs companies / company", async () => {
  const root = await mkdtemp(join(tmpdir(), "ojs-companies-cli-"));
  afterAll(() => rm(root, { recursive: true, force: true }));
  const run = (...args: string[]) => {
    const p = Bun.spawnSync(["bun", entry, ...args, "--json"], { env: { ...process.env, OJS_ROOT: root } });
    const stdout = p.stdout.toString().trim();
    return { code: p.exitCode, json: stdout ? JSON.parse(stdout) : undefined };
  };

  test("none yet, then every company met, one in full, and a name two companies share", () => {
    expect(run("companies").json).toEqual({ total: 0, shown: 0, companies: [] });
    const store = openStore(join(root, "data", "jobs.db"));
    const at = "2026-11-01T10:00:00.000Z";
    const job = (id: string, company: string, title: string) => {
      const [source, board] = id.split(":") as [string, string];
      return { id, source, board, company, title, locations: ["London"], url: `https://jobs.example/${id}`, pay: [] };
    };
    saveJobs(store, [job("greenhouse:atlas:1", "Atlas", "Engineer"), job("greenhouse:atlas:2", "Atlas", "Designer"), job("greenhouse:atlashq:3", "Atlas", "Analyst"), job("reed:gb:4", "Globex Ltd", "SRE"), job("reed:gb:5", "Globex", "Data Engineer")], { seenAt: at, sighting: (j) => companySighting(j, at) });
    store.close();

    const list = run("companies").json;
    expect(list.total).toBe(3);
    expect(list.companies.map((c: { slug: string; openJobs: number }) => [c.slug, c.openJobs])).toEqual([["atlas", 2], ["globex", 2], ["atlas-2", 1]]);
    expect(list.companies[1]).toMatchObject({ name: "Globex Ltd", alsoCalled: ["Globex"], listedOn: ["reed"], boards: [] });
    expect(run("companies", "--limit", "1").json).toMatchObject({ total: 3, shown: 1 });

    const one = run("company", "globex");
    expect(one.json).toMatchObject({ slug: "globex", names: ["Globex Ltd", "Globex"], openJobs: 2, boards: [], listedOn: ["reed"] });
    expect(one.json.jobs.map((j: { title: string }) => j.title).sort()).toEqual(["Data Engineer", "SRE"]);

    // Two companies called Atlas (different boards). "Atlas Ltd" names neither's short name: asked which.
    expect(run("company", "Atlas Ltd").json).toMatchObject({ ambiguous: true, companies: [{ slug: "atlas", boards: ["greenhouse:atlas"] }, { slug: "atlas-2", boards: ["greenhouse:atlashq"] }] });
    // "atlas" is the first one's short name: shown, with the other pointed out.
    expect(run("company", "Atlas").json).toMatchObject({ slug: "atlas", sameNameAs: ["atlas-2"] });
    expect(run("company", "atlas-2").json).toMatchObject({ slug: "atlas-2", boards: [{ source: "greenhouse", board: "atlashq", fetch: "ojs jobs fetch greenhouse atlashq" }] });

    expect(run("company", "Umbrella").json.error).toMatch(/no company called "Umbrella"/);
    expect(run("company").json.error).toMatch(/usage: ojs company/);
  });
});

describe("ojs jobs show / brief", async () => {
  const root = await mkdtemp(join(tmpdir(), "ojs-show-cli-"));
  afterAll(() => rm(root, { recursive: true, force: true }));
  const run = (...args: string[]) => {
    const p = Bun.spawnSync(["bun", entry, ...args, "--json"], { env: { ...process.env, OJS_ROOT: root, REED_API_KEY: "" } });
    const stdout = p.stdout.toString().trim();
    return { code: p.exitCode, json: stdout ? JSON.parse(stdout) : undefined };
  };

  let shownRole = 0;
  test("show: a job's ads and the fullest ad's text; a snippet is said to be one", () => {
    expect(run("person", "add", "sam").code).toBe(0);
    const store = openStore(join(root, "data", "jobs.db"));
    const at = "2026-11-01T10:00:00.000Z";
    const ad = (id: string, source: string, description: string, partial = false) => ({ id, source, board: "x", company: "Acme", title: "Data Engineer", locations: ["Leeds"], url: `https://example.com/${id}`, pay: [], description, ...(partial ? { partialText: true as const } : {}) });
    const saved = saveJobs(store, [ad("reed:gb:1", "reed", "We need a…", true), ad("hackernews:x:2", "hackernews", "We need a data engineer. Python required.")], { seenAt: at, sighting: (j) => companySighting(j, at) });
    store.close();
    const roleId = saved.byJob.get("reed:gb:1")!.roleId;
    shownRole = roleId;

    const r = run("jobs", "show", String(roleId), "--no-fetch");
    expect(r.code).toBe(0);
    expect(r.json).toMatchObject({ roleId, company: "Acme", title: "Data Engineer", text: { adId: "hackernews:x:2", full: true, text: "We need a data engineer. Python required." } });
    expect(r.json.ads.map((a: { source: string; fullText: boolean }) => [a.source, a.fullText])).toEqual(expect.arrayContaining([["reed", false], ["hackernews", true]]));
    expect(r.json.read).toBeUndefined();
    expect(run("jobs", "show", "999").json.error).toMatch(/no job 999/);
    expect(run("jobs", "show").json.error).toMatch(/usage: ojs jobs show/);
  });

  test("facts: the question and the ad; an answer saved after its quotes are checked; show includes them", () => {
    const roleId = shownRole;
    const asked = run("jobs", "facts", String(roleId), "--no-fetch");
    expect(asked.code).toBe(0);
    expect(asked.json).toMatchObject({ roleId, title: "Data Engineer", full: true, current: false, saveWith: `ojs jobs facts ${roleId} --file <path>` });
    expect(asked.json.question).toMatch(/Every fact needs a quote/);
    expect(asked.json.ad).toContain("Python required.");

    const yaml = '{workMode: {value: remote, quote: "Fully remote"}, requirements: [{text: Python, kind: skill, importance: must, quote: "Python required"}, {text: Go, kind: skill, importance: must, inferred: true}]}';
    const r = run("jobs", "facts", String(roleId), "--yaml", yaml);
    expect(r.code).toBe(0);
    expect(r.json).toMatchObject({ roleId, saved: true, by: "agent", adId: "hackernews:x:2", quotes: { checked: 2, failed: 1 } });
    expect(r.json.facts.workMode).toBeUndefined();
    expect(r.json.dropped).toEqual([{ fact: "workMode", quote: "Fully remote", why: expect.any(String) }]);
    expect(r.json.facts.requirements).toEqual([
      { id: "r1", text: "Python", kind: "skill", importance: "must", quote: "Python required" },
      { id: "r2", text: "Go", kind: "skill", importance: "should", inferred: true },
    ]);
    expect(r.json.lowered).toEqual([expect.objectContaining({ id: "r2", from: "must", to: "should" })]);

    const shown = run("jobs", "show", String(roleId), "--no-fetch").json;
    expect(shown.facts).toMatchObject({ adId: "hackernews:x:2", current: true, by: "agent" });
    expect(run("jobs", "facts", String(roleId), "--no-fetch").json.current).toBe(true);

    expect(run("jobs", "facts", String(roleId), "--yaml", "workMode: {value: sometimes}").json.error).toMatch(/aren't valid, so nothing was saved/);
    expect(run("jobs", "facts", String(roleId), "--yaml", "{}", "--by", "robot").json.error).toMatch(/--by takes agent or person/);
    expect(run("jobs", "facts").json.error).toMatch(/usage: ojs jobs facts/);
    expect(run("jobs", "facts", "999", "--no-fetch").json.error).toMatch(/no job 999/);
  });

  test("brief: their experience without name or contact details", async () => {
    expect(run("jobs", "brief").json.error).toMatch(/no profile yet/);
    const dir = join(root, "data", "sam", "profile");
    await writeFile(join(dir, "profile.yaml"), "version: 1\nbasics: { name: Sam Example, email: sam@example.com, headline: Data engineer }\n").catch(async () => {
      const { mkdir } = await import("node:fs/promises");
      await mkdir(dir, { recursive: true });
      await writeFile(join(dir, "profile.yaml"), "version: 1\nbasics: { name: Sam Example, email: sam@example.com, headline: Data engineer }\n");
    });
    const r = run("jobs", "brief");
    expect(r.code).toBe(0);
    expect(r.json.brief).toBe("Headline: Data engineer");
    expect(r.json.hash).toMatch(/^[0-9a-f]{16}$/);
  });
});

describe("ojs jobs fit", async () => {
  const root = await mkdtemp(join(tmpdir(), "ojs-fit-cli-"));
  afterAll(() => rm(root, { recursive: true, force: true }));
  const run = (...args: string[]) => {
    const p = Bun.spawnSync(["bun", entry, ...args, "--json"], { env: { ...process.env, OJS_ROOT: root, REED_API_KEY: "" } });
    const stdout = p.stdout.toString().trim();
    return { code: p.exitCode, json: stdout ? JSON.parse(stdout) : undefined };
  };
  // A made-up company and ad.
  const AD = "Northwind Labs: Backend Engineer.\nFully remote.\nSalary: £70,000 - £80,000 per year.\n\nRequirements:\n- Go experience is essential\n- PostgreSQL\n\nYou must have the right to work in the UK.";

  test("facts first; then the question; a fit saved with its band; new priorities merged; reordering needs no AI; a profile change makes it stale", async () => {
    expect(run("person", "add", "sam").code).toBe(0);
    expect(run("search", "add", "backend").code).toBe(0);
    expect(run("prefs", "set", "--yaml", '{priorities: [pay, flexibility], salary: {min: 60000, currency: GBP, period: year}, dealBreakers: ["No defence work"]}').code).toBe(0);
    const { mkdir } = await import("node:fs/promises");
    const profileDir = join(root, "data", "sam", "profile");
    await mkdir(profileDir, { recursive: true });
    await writeFile(join(profileDir, "profile.yaml"), "version: 1\nbasics: { name: Sam Example, headline: Backend engineer writing Go and PostgreSQL }\n");

    const store = openStore(join(root, "data", "jobs.db"));
    const at = "2026-11-01T10:00:00.000Z";
    const job = { id: "greenhouse:northwind:1", source: "greenhouse", board: "northwind", company: "Northwind Labs", title: "Backend Engineer", locations: ["Remote"], url: "https://example.com/1", pay: [], description: AD };
    const roleId = saveJobs(store, [job], { seenAt: at, sighting: (j) => companySighting(j, at) }).byJob.get(job.id)!.roleId;
    store.close();
    const id = String(roleId);

    expect(run("jobs", "fit", id).json.error).toMatch(/facts haven't been read yet: read them first \(ojs jobs facts/);
    const facts = '{workMode: {value: remote, quote: "Fully remote"}, pay: {value: {min: 70000, max: 80000, currency: GBP, period: year}, quote: "£70,000 - £80,000 per year"}, requirements: [{text: Go, kind: skill, importance: must, quote: "Go experience is essential"}, {text: PostgreSQL, kind: skill, importance: should, quote: PostgreSQL}, {text: UK right to work, kind: gate, importance: must, quote: "right to work in the UK"}]}';
    expect(run("jobs", "facts", id, "--yaml", facts).code).toBe(0);

    const asked = run("jobs", "fit", id);
    expect(asked.code).toBe(0);
    expect(asked.json).toMatchObject({ roleId, person: "sam", search: "backend", state: "none", saveWith: `ojs jobs fit ${roleId} --file <path>` });
    expect(asked.json.prompt).toContain("r1 [skill, must] Go");
    expect(asked.json.prompt).toContain("Headline: Backend engineer writing Go and PostgreSQL");
    expect(asked.json.prompt).not.toContain("Sam");
    expect(asked.json.question).toMatch(/judge what they've done/);

    const fit =
      '{hardRules: [{rule: "No defence work", verdict: ok}], gates: [{id: r3, verdict: unknown}], priorities: [{quote: "Fully remote", priority: flexibility, verdict: meets, why: remote}], requirements: [{id: r1, verdict: strong, profile: "writing Go", why: "writes Go now"}, {id: r2, verdict: strong, profile: "PostgreSQL"}], level: {verdict: same}, fits: ["Go, as now"]}';
    const r = run("jobs", "fit", id, "--yaml", fit);
    expect(r.code).toBe(0);
    expect(r.json).toMatchObject({ saved: true, by: "agent", status: "listed", evaluation: { fit: { counts: { of: 2, meets: 1, partly: 1, missing: 0, unsettled: 0 } } } });
    expect(r.json.lowered).toEqual([expect.objectContaining({ id: "r2" })]);
    expect(r.json.evaluation.ruledOutBy).toEqual([]);
    expect(r.json.fit.hardRules.find((x: { by: string }) => x.by === "code")).toMatchObject({ verdict: "ok" });
    const band = r.json.band;

    expect(run("jobs", "fit", id).json).toMatchObject({ state: "current", band });

    // A new priority: only it is asked, and merged into the saved fit.
    expect(run("prefs", "set", "--yaml", "{priorities: [pay, flexibility, mission]}").code).toBe(0);
    const partial = run("jobs", "fit", id).json;
    expect(partial).toMatchObject({ state: "partial", only: ["mission"] });
    expect(partial.prompt).toContain("Judge only these priorities: mission");
    const merged = run("jobs", "fit", id, "--yaml", '{priorities: [{priority: mission, verdict: unknown}]}').json;
    expect(merged).toMatchObject({ saved: true, merged: ["mission"] });
    expect(merged.fit.requirements.map((x: { verdict: string }) => x.verdict)).toEqual(["strong", "partial"]);
    expect(run("jobs", "fit", id).json.state).toBe("current");

    // Reordered, and a higher minimum: still current, recombined by code.
    expect(run("prefs", "set", "--yaml", "{priorities: [mission, flexibility, pay], salary: {min: 90000, currency: GBP, period: year}}").code).toBe(0);
    const now = run("jobs", "fit", id).json;
    expect(now).toMatchObject({ state: "current", status: "ruled-out" });
    expect(now.evaluation.ruledOutBy[0]).toMatchObject({ rule: expect.stringMatching(/Pay at least/), quote: "£70,000 - £80,000 per year" });

    // The profile changes: stale, asked again in full.
    await writeFile(join(profileDir, "profile.yaml"), "version: 1\nbasics: { name: Sam Example, headline: Backend engineer writing Go, PostgreSQL and Rust }\n");
    expect(run("jobs", "fit", id).json).toMatchObject({ state: "stale", why: ["the profile has changed"] });

    expect(run("jobs", "fit").json.error).toMatch(/usage: ojs jobs fit/);
    expect(run("jobs", "fit", id, "--yaml", "{requirements: [{id: r1, verdict: great}]}").json.error).toMatch(/that fit isn't valid/);
  }, 30_000); // Many commands, each its own process: slow on a busy computer.
});

describe("ojs jobs todo / list / save / dismiss", async () => {
  const root = await mkdtemp(join(tmpdir(), "ojs-triage-cli-"));
  afterAll(() => rm(root, { recursive: true, force: true }));
  const run = (...args: string[]) => {
    const p = Bun.spawnSync(["bun", entry, ...args, "--json"], { env: { ...process.env, OJS_ROOT: root, REED_API_KEY: "" } });
    const stdout = p.stdout.toString().trim();
    return { code: p.exitCode, json: stdout ? JSON.parse(stdout) : undefined };
  };
  // Made-up companies and ads.
  const AD = "Backend Engineer.\nFully remote.\nSalary: £70,000 - £80,000 per year.\n\nRequirements:\n- Go experience is essential\n- PostgreSQL";
  const facts = '{workMode: {value: remote, quote: "Fully remote"}, pay: {value: {min: 70000, max: 80000, currency: GBP, period: year}, quote: "£70,000 - £80,000 per year"}, requirements: [{text: Go, kind: skill, importance: must, quote: "Go experience is essential"}, {text: PostgreSQL, kind: skill, importance: should, quote: PostgreSQL}]}';
  const fit = '{priorities: [{quote: "Fully remote", priority: flexibility, verdict: meets, why: remote}], requirements: [{id: r1, verdict: strong, profile: "writing Go", why: "writes Go now"}, {id: r2, verdict: strong, profile: "PostgreSQL", why: "uses it daily"}], level: {verdict: same}}';

  test("todo says what to read or judge; list leads with strong and good, a few per company; dismiss hides with a reason; repeats suggest a preference; save and restore", async () => {
    expect(run("person", "add", "sam").code).toBe(0);
    expect(run("search", "add", "backend").code).toBe(0);
    expect(run("prefs", "set", "--yaml", "{priorities: [pay, flexibility], salary: {min: 60000, target: 75000, currency: GBP, period: year}}").code).toBe(0);
    const { mkdir } = await import("node:fs/promises");
    await mkdir(join(root, "data", "sam", "profile"), { recursive: true });
    await writeFile(join(root, "data", "sam", "profile", "profile.yaml"), "version: 1\nbasics: { name: Sam Example, headline: Backend engineer writing Go and PostgreSQL }\n");

    const store = openStore(join(root, "data", "jobs.db"));
    const at = "2026-11-01T10:00:00.000Z";
    const job = (n: number, company: string, board: string) => ({ id: `greenhouse:${board}:${n}`, source: "greenhouse", board, company, title: `Backend Engineer ${n}`, locations: ["Remote"], url: `https://example.com/${n}`, pay: [], description: AD.replace("Backend Engineer.", `Backend Engineer ${n}.`) });
    const jobs = [job(1, "Northwind Labs", "northwind"), job(2, "Northwind Labs", "northwind"), job(3, "Northwind Labs", "northwind"), job(4, "Fernhill Analytics", "fernhill")];
    const saved = saveJobs(store, jobs, { seenAt: at, sighting: (j) => companySighting(j, at), search: { person: "sam", search: "backend" } });
    store.close();
    const [a, b, c, d] = jobs.map((j) => String(saved.byJob.get(j.id)!.roleId));

    const todo = run("jobs", "todo").json;
    expect(todo.total).toBe(4);
    expect(todo.todo[0]).toMatchObject({ need: "facts", run: expect.stringMatching(/^ojs jobs facts \d+$/) });
    // No provider set up: it stops, says why for each job it tried, and nothing is lost.
    const judged = run("jobs", "todo", "--judge").json;
    expect(judged.judged).toHaveLength(4);
    expect(judged.judged.every((x: { error?: string }) => x.error === judged.judged[0].error)).toBe(true);
    expect(judged.left).toBe(4);

    for (const id of [a, b, c]) {
      expect(run("jobs", "facts", id!, "--yaml", facts).code).toBe(0);
      expect(run("jobs", "fit", id!, "--yaml", fit).code).toBe(0);
    }
    expect(run("jobs", "todo").json.todo.map((x: { roleId: number }) => String(x.roleId))).toEqual([d]);

    const list = run("jobs", "list").json;
    expect(list).toMatchObject({ list: true, total: 4, todo: 1, moreAt: { "Northwind Labs": 1 } });
    expect(list.bands.notJudged).toBe(1);
    const shown = list.jobs.map((j: { roleId: number }) => String(j.roleId));
    expect(shown).toHaveLength(3);
    expect(shown.at(-1)).toBe(d);
    expect(list.jobs[0]).toMatchObject({ state: "new", status: "listed", fit: { of: 2, meets: 2 } });
    expect(["strong", "good"]).toContain(list.jobs[0].band);
    expect(list.jobs.at(-1)).toMatchObject({ needs: { need: "facts" } });
    // Shown once: no longer new.
    expect(run("jobs", "list").json.jobs[0].state).toBe("seen");

    // Dismissed with a reason: hidden, and shown with --dismissed.
    const dis = run("jobs", "dismiss", a!, b!, "--reason", "too-junior", "--why", "mid-level");
    expect(dis.json.jobs).toEqual([expect.objectContaining({ state: "dismissed", reason: "too-junior", why: "mid-level" }), expect.objectContaining({ state: "dismissed" })]);
    expect(dis.json.nudges).toBeUndefined();
    expect(run("jobs", "dismiss", d!, "--reason", "boring").json.error).toMatch(/isn't a reason/);
    const third = run("jobs", "dismiss", d!, "--reason", "too-junior").json;
    expect(third.nudges[0]).toMatchObject({ reason: "too-junior", count: 3, prefs: ["seniority"] });
    const after = run("jobs", "list").json;
    expect(after.total).toBe(1);
    expect(after.bands.dismissed).toBe(3);
    expect(after.nudges[0].reason).toBe("too-junior");
    expect(run("jobs", "list", "--dismissed").json.jobs.map((j: { reason: string }) => j.reason)).toEqual(["too-junior", "too-junior", "too-junior"]);
    expect(run("jobs", "nudge", "too-junior", "--kept").json).toMatchObject({ reason: "too-junior", answer: "kept" });
    expect(run("jobs", "list").json.nudges).toBeUndefined();
    expect(run("jobs", "nudge", "too-junior").json.error).toMatch(/--changed \| --kept/);

    // Saved: its own section, kept when the ad closes. Restored: back in the list.
    expect(run("jobs", "save", c!).json.jobs[0]).toMatchObject({ state: "saved" });
    const s2 = openStore(join(root, "data", "jobs.db"));
    s2.db.prepare("UPDATE ads SET closed_at = ? WHERE id = ?").run("2026-11-20T00:00:00.000Z", jobs[2]!.id);
    s2.close();
    const withSaved = run("jobs", "list").json;
    expect(withSaved.jobs[0]).toMatchObject({ state: "saved", open: false });
    expect(run("jobs", "restore", a!).json.jobs[0]).toMatchObject({ state: "seen" });
    expect(run("jobs", "list").json.bands.dismissed).toBe(2);
    expect(run("jobs", "todo").json.total).toBe(0);
    expect(run("jobs", "list", "--band", "great").json.error).toMatch(/--band takes strong, good, maybe, weak/);
  }, 30_000);
});
