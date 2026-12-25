// The companies a search is interested in: the --json output is a contract. No network: --no-fetch throughout.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { companySighting, openStore, saveJobs } from "@ojs/core";

const root = await mkdtemp(join(tmpdir(), "ojs-findco-cli-"));
afterAll(() => rm(root, { recursive: true, force: true }));
const entry = join(import.meta.dir, "../src/index.ts");
const env = { ...process.env, OJS_ROOT: root, REED_API_KEY: "test", ADZUNA_APP_ID: "", ADZUNA_APP_KEY: "" };
const run = (...args: string[]) => {
  const p = Bun.spawnSync(["bun", entry, ...args, "--json"], { env });
  const out = p.stdout.toString().trim();
  return { code: p.exitCode, json: out ? JSON.parse(out) : undefined };
};

describe("ojs companies suggest / list / keep / drop", () => {
  test("from the question to a plan item, and dropped for good", () => {
    expect(run("companies", "list").json.error).toMatch(/no one is set up/);
    run("person", "add", "Sam");
    run("search", "add", "Operations");
    expect(run("companies", "suggest").json.error).toMatch(/core titles/);
    run("search", "titles", "--yaml", "{core: [Warehouse Manager]}");

    const q = run("companies", "suggest").json;
    expect(q).toMatchObject({ prompt: expect.stringContaining("Warehouse Manager"), question: expect.stringContaining("confident"), yamlExample: expect.any(String), met: [] });

    const saved = run("companies", "suggest", "--no-fetch", "--yaml", "[{name: Acme, website: acme.example, why: Runs a depot}, {name: Globex}]").json;
    expect(saved).toMatchObject({ by: "agent", checked: false, already: [] });
    expect(saved.added).toEqual([
      { name: "Acme", status: "suggested", from: "suggested", why: "Runs a depot", website: "https://acme.example/", site: "unchecked" },
      { name: "Globex", status: "suggested", from: "suggested", site: "unchecked" },
    ]);

    expect(run("companies", "keep", "acme", "--no-fetch").json).toMatchObject({ how: "none", needs: "country" });
    const kept = run("companies", "keep", "acme", "--no-fetch", "--country", "gb", "--where", "Leeds").json;
    expect(kept).toMatchObject({ how: "search", looksOn: [{ label: "Reed (gb): ads by Acme near Leeds" }] });
    expect(run("jobs", "plan").json.plan.items).toHaveLength(1);

    // One nobody suggested, in more than one word.
    expect(run("companies", "keep", "Initech", "Labs", "--no-fetch").json).toMatchObject({ company: { name: "Initech Labs", from: "person" }, how: "search" });

    expect(run("companies", "drop", "Acme").json).toEqual(expect.objectContaining({ dropped: "Acme", planItemsRemoved: 1 }));
    expect(run("companies", "suggest", "--no-fetch", "--yaml", "[{name: ACME Ltd}]").json).toMatchObject({ added: [], already: ["ACME Ltd"] });
    const list = run("companies", "list").json;
    expect([list.kept, list.suggested, list.dropped].map((l: { name: string }[]) => l.map((c) => c.name))).toEqual([["Initech Labs"], ["Globex"], ["Acme"]]);
  }, 30_000); // Many commands, each its own process: slow on a busy computer.

  test("a name that may be the same company comes with how to settle it, until it's settled", () => {
    const at = "2026-12-01T10:00:00.000Z";
    const store = openStore(join(root, "data", "jobs.db"));
    saveJobs(store, [{ id: "reed:gb:1", source: "reed", board: "gb", company: "Umbrella", title: "Planner", locations: [], url: "https://example.com/1", pay: [] }], { seenAt: at, sighting: (j) => companySighting(j, at), search: { person: "sam", search: "operations" } });
    store.db.prepare("UPDATE plan_items SET maybe = ?").run('["Initech Stores"]');
    const boards = ["initech", "initechlabs"].map((board) => ({ source: "greenhouse", board, company: "Initech Labs", jobs: 3 }));
    store.db.prepare("UPDATE search_companies SET reached = ? WHERE name = 'Initech Labs'").run(JSON.stringify({ how: "search", maybeBoards: boards, notBoards: [], notes: [] }));
    store.close();
    const list = run("companies", "list").json;
    expect(list.met).toEqual([{ name: "Umbrella", jobs: 1 }]);
    expect(list.kept[0].maybeSame).toEqual([{ name: "Initech Stores", same: 'ojs contacts same "Initech Labs" "Initech Stores"', different: 'ojs contacts different "Initech Labs" "Initech Stores"' }]);
    expect(list.kept[0].maybeBoards[0]).toEqual({ source: "greenhouse", board: "initech", company: "Initech Labs", jobs: 3, addWith: 'ojs companies keep "Initech Labs" --board greenhouse:initech', notWith: 'ojs companies keep "Initech Labs" --not-board greenhouse:initech' });
    expect(run("companies", "keep", "Initech Labs", "--not-board", "greenhouse:initech").json.company.maybeBoards).toHaveLength(1);
    const yes = run("companies", "keep", "Initech Labs", "--board", "greenhouse:initechlabs").json.company;
    expect(yes.maybeBoards).toBeUndefined();
    expect(yes.looksOn.map((l: { label: string }) => l.label)).toEqual([expect.stringMatching(/^initechlabs on Greenhouse/)]);
    run("contacts", "different", "Initech Labs", "Initech Stores");
    expect(run("companies", "list").json.kept[0].maybeSame).toBeUndefined();
    // Met in an ad: kept as that.
    expect(run("companies", "keep", "Umbrella", "--no-fetch").json.company.from).toBe("ads");
  }, 30_000);

  test("bad input says what's wrong", () => {
    expect(run("companies", "keep").json.error).toMatch(/usage/);
    expect(run("companies", "keep", "Acme", "--link", "http://localhost").json.error).toMatch(/public web address/);
    expect(run("companies", "keep", "Acme", "--board", "acme").json.error).toMatch(/<source>:<board>/);
    expect(run("companies", "keep", "Acme", "--country", "England").json.error).toMatch(/two-letter/);
    expect(run("companies", "drop", "Nobody").json.error).toMatch(/isn't on this search's list/);
    expect(run("companies", "acme").json.error).toMatch(/ojs company acme/);
  }, 30_000);
});

describe("ojs sponsors", () => {
  test("is offered to someone who needs it, and says what the list says about a company and a job", () => {
    const own = join(root, "sponsors");
    const cli = (...args: string[]) => {
      const p = Bun.spawnSync(["bun", entry, ...args, "--json"], { env: { ...env, OJS_ROOT: own } });
      const out = p.stdout.toString().trim();
      return out ? JSON.parse(out) : undefined;
    };
    cli("person", "add", "Kim");
    cli("search", "add", "Operations");
    expect(cli("sponsors").registers).toMatchObject([{ country: "gb", useful: false }]);
    mkdirSync(join(own, "data", "kim", "profile"), { recursive: true });
    writeFileSync(join(own, "data", "kim", "profile", "profile.yaml"), "eligibility: {workAuthorization: [{country: UK, status: needs-sponsorship}]}\n");
    expect(cli("sponsors").registers[0]).toMatchObject({ useful: true, megabytes: 11 });
    expect(cli("sponsors", "check", "Acme").error).toMatch(/isn't here yet: ojs sponsors get/);

    const at = "2026-12-01T10:00:00.000Z";
    const store = openStore(join(own, "data", "jobs.db"));
    const ids = saveJobs(store, [{ id: "reed:gb:9", source: "reed", board: "gb", company: "Acme", title: "Planner", locations: ["Leeds"], url: "https://example.com/9", pay: [] }], { seenAt: at, sighting: (j) => companySighting(j, at), search: { person: "kim", search: "operations" } });
    store.db.prepare("INSERT INTO sponsor_lists VALUES ('gb', ?, 1, ?)").run(at, at);
    store.db.prepare("INSERT INTO sponsor_names VALUES ('gb', 'acme uk', 'acme', 0, 'Acme UK Ltd', 'Leeds', 'yes')").run();
    store.close();
    const show = () => cli("jobs", "show", String(ids.byJob.get("reed:gb:9")!.roleId), "--no-fetch").sponsor;
    expect(show()).toMatchObject([{ state: "ask", employers: [{ name: "Acme UK Ltd", same: 'ojs sponsors same "Acme" --company "Acme UK Ltd"' }] }]);
    expect(cli("sponsors", "same", "Acme", "--company", "Acme UK Ltd").sponsor).toMatchObject({ state: "on", employers: [{ settled: true, can: "yes" }] });
    expect(show()).toMatchObject([{ state: "on" }]);
    cli("companies", "keep", "Acme", "--no-fetch");
    expect(cli("companies", "list").kept[0].sponsor).toMatchObject([{ state: "on" }]);
  }, 30_000);
});
