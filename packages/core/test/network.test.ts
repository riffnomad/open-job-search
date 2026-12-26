import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  addContacts,
  approachFor,
  boomerangAt,
  checkLength,
  companySighting,
  forgetContacts,
  knownAt,
  loadContacts,
  companyMatcher,
  compareNames,
  isCommonWord,
  jaroWinkler,
  nameStats,
  nameVerdicts,
  settleNames,
  workspaceMatcher,
  openStore,
  parseContactInputs,
  peopleLinks,
  Preferences,
  roleViews,
  roleWords,
  saveJobs,
  setRoleState,
  wayIn,
  wayInForJob,
  wayInJobs,
  isOwnBoard,
} from "../src/index.ts";
import { DIFFERENT, SAME, UNCLEAR, workspaceNames } from "./fixtures/company-names.ts";

// Made-up people and companies only: contacts as the person saved them.
const CONTACTS = [
  { id: "jo-marsh", name: "Jo Marsh", company: "Northwind Labs Ltd", position: "Engineering Manager", url: "https://www.linkedin.com/in/jo-marsh-example", closeness: "know" as const, from: "linkedin" as const, addedAt: "x" },
  { id: "ana-silva", name: "Ana Silva", company: "Northwind Technologies, Inc.", position: "Recruiter", closeness: "met" as const, from: "linkedin" as const, addedAt: "x" },
  { id: "lee-park", name: "Lee Park", company: "Northwind Health", closeness: "unsure" as const, from: "person" as const, addedAt: "x" },
  { id: "max-doe", name: "Max Doe", company: "Metadata Co", closeness: "close" as const, from: "person" as const, addedAt: "x" },
];

const roots: string[] = [];
async function tmp() {
  const root = await mkdtemp(join(tmpdir(), "ojs-network-"));
  roots.push(root);
  return root;
}
afterEach(async () => {
  await Promise.all(roots.splice(0).map((r) => rm(r, { recursive: true, force: true })));
});

describe("company matching", () => {
  // As in a real workspace, the names being matched are among the names counted.
  const stats = nameStats([...workspaceNames(), ...[...SAME, ...DIFFERENT, ...UNCLEAR].flat()]);
  const m = companyMatcher(stats);

  test("rarer words weigh more, counted from the names this workspace has seen", () => {
    expect(stats.names).toBeGreaterThan(100);
    expect(isCommonWord(stats, "labs")).toBe(true);
    expect(isCommonWord(stats, "games")).toBe(false);
    const c = compareNames(stats, "Brightwater Health", "Brightwater Health Group");
    expect(c).toMatchObject({ contained: true, rarestShared: true });
    expect(compareNames(stats, "Brightwater Health", "Clearwater Health").rarestShared).toBe(false);
  });

  test("the labelled pairs: same companies match, different ones never do, unclear ones are asked", () => {
    for (const [a, b] of SAME) expect([a, b, m.match(a, b)?.outcome]).toEqual([a, b, "same"]);
    for (const [a, b] of DIFFERENT) expect([a, b, m.match(a, b)?.outcome]).not.toEqual([a, b, "same"]);
    for (const [a, b] of UNCLEAR) expect([a, b, m.match(a, b)?.outcome]).toEqual([a, b, "ask"]);
    // Order doesn't matter.
    for (const [a, b] of [...SAME, ...DIFFERENT, ...UNCLEAR]) expect(m.match(b, a)?.outcome).toBe(m.match(a, b)?.outcome);
  });

  test("the same name once tidied, spaces, typos; never a substring", () => {
    expect(m.match("The Northwind Labs Ltd.", "northwind labs")).toMatchObject({ outcome: "same", why: "name", score: 1 });
    expect(m.match("North Wind", "Northwind")?.why).toBe("name");
    expect(jaroWinkler("organisation", "organization")).toBeGreaterThan(0.93);
    expect(m.match("Meta", "Metadata Co")).toBeUndefined();
    expect(m.match("", "Acme")).toBeUndefined();
  });

  test("a new workspace that has seen few names asks rather than decides", () => {
    const tiny = companyMatcher(nameStats(["Northwind Labs", "Northwind Health"]));
    expect(tiny.match("Northwind", "Northwind Labs")?.outcome).toBe("ask");
    expect(tiny.match("Northwind Health", "Northwind Labs")?.outcome).toBe("ask");
    expect(tiny.match("Kestrel", "Northwind Labs")).toBeUndefined();
    expect(tiny.match("Northwind Labs Ltd", "Northwind Labs")?.outcome).toBe("same");
  });

  test("the person settles a pair once; it's remembered, and a different pair never matches", () => {
    const store = openStore(":memory:");
    expect(settleNames(store, "Northwind Labs Ltd", "Northwind Technologies", "same")).toEqual({ a: "northwind labs", b: "northwind technologies", verdict: "same" });
    settleNames(store, "Epicore", "Epicore Games", "different");
    const settled = companyMatcher(stats, nameVerdicts(store));
    expect(settled.match("Northwind Technologies", "Northwind Labs")).toMatchObject({ outcome: "same", why: "settled" });
    expect(settled.match("Epicore Games", "Epicore")).toBeUndefined();
    // A different verdict for any of a company's names rules the company out.
    expect(settled.best("Epicore Games", ["Epicore", "Epicore Ltd"])).toBeUndefined();
    // Changing one's mind replaces the verdict.
    settleNames(store, "Epicore", "Epicore Games", "same");
    expect(companyMatcher(stats, nameVerdicts(store)).match("Epicore", "Epicore Games")?.outcome).toBe("same");
    expect(() => settleNames(store, "Acme Ltd", "acme", "same")).toThrow(/already the same name/);
    store.close();
  });
});

describe("contacts", () => {
  test("saves only who's added, updates by name and company, forgets for good", async () => {
    const dir = await tmp();
    expect(await loadContacts(dir)).toEqual([]);
    const now = new Date("2026-11-30T10:00:00.000Z");
    const first = await addContacts(dir, parseContactInputs("[{name: Jo Marsh, company: Northwind Labs, closeness: know, how: worked together at Old Co, from: linkedin}]"), { now });
    expect(first.added[0]).toMatchObject({ id: "jo-marsh", closeness: "know", from: "linkedin", addedAt: now.toISOString() });
    const again = await addContacts(dir, [{ name: "jo marsh", company: "Northwind Labs Ltd", closeness: "close", how: null }]);
    expect(again.changed).toHaveLength(1);
    const [jo] = await loadContacts(dir);
    expect(jo).toMatchObject({ id: "jo-marsh", closeness: "close" });
    expect(jo!.how).toBeUndefined();
    // Same name, another company: another person.
    expect((await addContacts(dir, [{ name: "Jo Marsh", company: "Globex" }])).added[0]!.id).toBe("jo-marsh-2");
    expect(await readFile(join(dir, "contacts.yaml"), "utf8")).toStartWith("# People chosen");
    expect(await forgetContacts(dir, ["jo-marsh", "nobody"])).toMatchObject({ forgotten: [{ id: "jo-marsh" }], unknown: ["nobody"] });
    expect((await loadContacts(dir)).map((c) => c.id)).toEqual(["jo-marsh-2"]);
    expect(() => parseContactInputs("[{name: A, closeness: bestie}]")).toThrow(/contact 1/);
    await expect(addContacts(dir, [{ name: "Jo Marsh", company: "Globex", closeness: "met" }], { onlyNew: true })).rejects.toThrow(/already in your contacts/);
    await expect(addContacts(dir, [{ id: "ghost", closeness: "met" }])).rejects.toThrow(/no contact "ghost"/);
  });
});

describe("a way in", () => {
  const names = ["Northwind Labs"];
  const matcher = companyMatcher(nameStats([...workspaceNames(), ...CONTACTS.map((c) => c.company)]));

  test("saved contacts there: sure matches before ones to ask about, approached by closeness", () => {
    const known = knownAt(names, CONTACTS, matcher);
    // "Northwind Technologies" and "Northwind Health" may or may not be Northwind Labs: asked, never decided.
    expect(known.map((p) => [p.name, p.match, p.approach])).toEqual([
      ["Jo Marsh", "same", "ask"],
      ["Ana Silva", "ask", "reconnect"],
      ["Lee Park", "ask", "ask-first"],
    ]);
    expect(known.map((p) => p.name)).not.toContain("Max Doe");
    expect(approachFor("close")).toBe("ask");
    expect(approachFor("know")).toBe("ask");
    expect(approachFor("unsure")).toBe("ask-first");
  });

  test("a boomerang from their own roles", () => {
    const roles = [
      { employer: "Northwind Labs Ltd", positions: [{ title: "Analyst", start: "2016-03", end: "2018-01" }, { title: "Senior Analyst", start: "2018-01", end: "2019-06" }] },
      { employer: "Northwind Health", positions: [{ title: "Nurse", start: "2012" }] },
    ];
    expect(boomerangAt(names, roles, matcher)).toEqual([
      { employer: "Northwind Labs Ltd", matches: "Northwind Labs", match: "same", years: "2016–2019", titles: ["Analyst", "Senior Analyst"] },
      { employer: "Northwind Health", matches: "Northwind Labs", match: "ask", years: "2012–now", titles: ["Nurse"] },
    ]);
    expect(boomerangAt(["Northwind Health"], roles, matcher).find((b) => b.match === "same")).toMatchObject({ employer: "Northwind Health", years: "2012–now" });
  });

  test("search links, built and never fetched", () => {
    expect(roleWords("Senior Software Engineer, Backend (Remote)")).toBe("Software Engineer");
    expect(roleWords("Head of Product - EMEA")).toBe("Product");
    expect(roleWords("Staff Nurse II")).toBe("Nurse");
    expect(roleWords("Senior")).toBe("Senior");
    const links = peopleLinks({ company: "Northwind Labs", title: "Senior Data Analyst", linkedinPage: "northwind-labs" });
    expect(links.map((l) => l.kind)).toEqual(["known", "friends-of", "recruiters", "peers", "company-people"]);
    const u = new URL(links[1]!.url);
    expect(u.origin + u.pathname).toBe("https://www.linkedin.com/search/results/people/");
    expect(u.searchParams.get("keywords")).toBe('"Northwind Labs"');
    expect(u.searchParams.get("network")).toBe('["S"]');
    expect(new URL(links[3]!.url).searchParams.get("keywords")).toBe('"Northwind Labs" Data Analyst');
    expect(links[4]!.url).toBe("https://www.linkedin.com/company/northwind-labs/people/");
    expect(peopleLinks({ company: "Acme", title: "Chef" }).map((l) => l.kind)).not.toContain("company-people");
  });

  test("everything for one job", () => {
    const w = wayIn({ company: "Northwind Labs", names, title: "Data Analyst" }, { contacts: CONTACTS, roles: [], matcher });
    expect(w.people.map((p) => [p.name, p.match])).toEqual([["Jo Marsh", "same"], ["Ana Silva", "ask"], ["Lee Park", "ask"]]);
    expect(w.boomerang).toEqual([]);
    expect(w.links).toHaveLength(4);
  });

  test("draft length against LinkedIn's limits", () => {
    expect(checkLength("Hi Jo")).toEqual({ length: 5, fits: { connectionNote: true, inmail: true } });
    expect(checkLength("é".repeat(250)).fits).toEqual({ connectionNote: false, inmail: true });
  });
});

describe("jobs worth a way in", () => {
  test("saved and strong or good, never dismissed; the band is untouched", async () => {
    const root = await tmp();
    const store = openStore(join(root, "jobs.db"));
    const seenAt = "2026-11-20T10:00:00.000Z";
    const who = { person: "sam", search: "data" };
    const jobs = [1, 2].map((n) => ({ id: `greenhouse:northwind:${n}`, source: "greenhouse", board: "northwind", company: "Northwind Labs", title: `Data Analyst ${n}`, locations: ["Leeds"], url: `https://example.com/${n}`, pay: [] }));
    const saved = saveJobs(store, jobs, { seenAt, sighting: (j) => companySighting(j, seenAt), search: who });
    const [a, b] = jobs.map((j) => saved.byJob.get(j.id)!.roleId);
    setRoleState(store, { ...who, roleId: a!, state: "saved", by: "person" });
    setRoleState(store, { ...who, roleId: b!, state: "dismissed", reason: "place", by: "person" });
    const views = roleViews(store, { ...who, brief: "", preferences: Preferences.parse({}), isOwnBoard, asked: () => false });
    const picked = wayInJobs(views.values());
    expect(picked.map((v) => v.roleId)).toEqual([a!]);
    const w = wayInForJob(store, picked[0]!, { contacts: CONTACTS, roles: [], matcher: workspaceMatcher(store, { contacts: CONTACTS, roles: [] }) });
    expect(w).toMatchObject({ roleId: a, company: "Northwind Labs", saved: true, names: ["Northwind Labs"] });
    // Word rarity comes from the store's names and the contacts': Jo's "Northwind Labs Ltd" is the same name.
    // A store this small says too little about which words are common: the others are asked about.
    expect(w.people.map((p) => [p.name, p.match])).toEqual([["Jo Marsh", "same"], ["Ana Silva", "ask"], ["Lee Park", "ask"]]);
    store.close();
  });
});
