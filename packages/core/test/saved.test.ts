import { describe, expect, test } from "bun:test";
import { allCompanies, companyHiring, companyJobs, companySighting, type Job, minimalJob, openStore, roleTitleKey, saveJobs, searchRoles, type SaveOptions } from "../src/index.ts";

// Made-up companies and ads.
const T1 = "2026-11-01T10:00:00.000Z";
const T2 = "2026-11-02T10:00:00.000Z";
const T3 = "2026-11-03T10:00:00.000Z";
const gh = (n: number, title: string, over: Partial<Job> = {}): Job => ({
  id: `greenhouse:acme:${n}`,
  source: "greenhouse",
  board: "acme",
  company: "Acme",
  title,
  locations: ["London"],
  url: `https://job-boards.greenhouse.io/acme/jobs/${n}`,
  pay: [{ min: 90000, max: 110000, currency: "GBP", period: "year" }],
  description: "Build things.",
  ...over,
});
const opts = (seenAt: string, over: Partial<SaveOptions> = {}): SaveOptions => ({ seenAt, sighting: (j) => companySighting(j, seenAt), ...over });
const ME = { person: "sam", search: "engineering" };

describe("role titles", () => {
  test("case, accents, punctuation and spacing don't count; C++ and C# keep their marks", () => {
    expect(roleTitleKey("Senior Engineer – Payments")).toBe(roleTitleKey("senior engineer, payments"));
    expect(roleTitleKey("Développeur  Backend")).toBe("developpeur backend");
    expect(roleTitleKey("C++ Engineer")).toBe("c++ engineer");
    expect(roleTitleKey("C# Engineer")).not.toBe(roleTitleKey("C Engineer"));
    expect(roleTitleKey("R&D Lead")).toBe("r and d lead");
  });
});

describe("saving jobs", () => {
  test("ads are saved once; the same job in two places is one role; the company gets a profile", () => {
    const store = openStore(":memory:");
    const r = saveJobs(store, [gh(1, "Staff Engineer"), gh(2, "Staff Engineer", { locations: ["Berlin"] }), gh(3, "Data Engineer"), gh(1, "Staff Engineer")], opts(T1));
    expect(r.counts).toEqual({ ads: 3, newAds: 3, reopened: 0, closed: 0, newCompanies: 1, newRoles: 2, newToSearch: 0, maybeSame: 0 });
    expect(r.byJob.get("greenhouse:acme:1")!.roleId).toBe(r.byJob.get("greenhouse:acme:2")!.roleId);
    expect(allCompanies(store).map((c) => [c.name, c.keys])).toEqual([["Acme", [{ kind: "greenhouse", value: "acme" }]]]);

    const again = saveJobs(store, [gh(1, "Staff Engineer", { description: "Build more things." })], opts(T2));
    expect(again.counts).toMatchObject({ ads: 1, newAds: 0, newCompanies: 0, newRoles: 0 });
    expect(again.byJob.get("greenhouse:acme:1")!.newAd).toBe(false);
    const saved = JSON.parse((store.db.prepare("SELECT data, first_seen, last_seen FROM ads WHERE id = ?").get("greenhouse:acme:1") as { data: string }).data);
    expect(saved.description).toBe("Build more things.");
    expect(store.db.prepare("SELECT first_seen, last_seen FROM ads WHERE id = ?").get("greenhouse:acme:1")).toEqual({ first_seen: T1, last_seen: T2 });
  });

  test("a whole board read again closes the ads it no longer lists, and reopens ones that come back", () => {
    const store = openStore(":memory:");
    const whole = { source: "greenhouse", board: "acme" };
    saveJobs(store, [gh(1, "Staff Engineer"), gh(2, "Data Engineer")], opts(T1, { wholeBoard: whole }));
    // Another company's ads, and the same company's ads at another source, are never closed by this board.
    saveJobs(store, [gh(9, "Designer", { id: "greenhouse:globex:9", board: "globex", company: "Globex" }), gh(8, "Data Engineer", { id: "reed:gb:8", source: "reed", board: "gb" })], opts(T1));
    const second = saveJobs(store, [gh(1, "Staff Engineer")], opts(T2, { wholeBoard: whole }));
    expect(second.counts.closed).toBe(1);
    const closed = (id: string) => (store.db.prepare("SELECT closed_at FROM ads WHERE id = ?").get(id) as { closed_at: string | null }).closed_at;
    expect(closed("greenhouse:acme:2")).toBe(T2);
    expect(closed("greenhouse:globex:9")).toBeNull();
    expect(closed("reed:gb:8")).toBeNull();
    // A search (not a whole board) never closes anything.
    expect(saveJobs(store, [gh(1, "Staff Engineer")], opts(T3)).counts.closed).toBe(0);
    const back = saveJobs(store, [gh(1, "Staff Engineer"), gh(2, "Data Engineer")], opts(T3, { wholeBoard: whole }));
    expect(back.counts).toMatchObject({ reopened: 1, closed: 0 });
    expect(closed("greenhouse:acme:2")).toBeNull();
  });

  test("new means new to this search, even when someone else's search saw the role first", () => {
    const store = openStore(":memory:");
    const first = saveJobs(store, [gh(1, "Staff Engineer"), gh(2, "Staff Engineer", { locations: ["Berlin"] })], opts(T1, { search: ME }));
    expect(first.counts.newToSearch).toBe(1);
    expect([...first.byJob.values()].map((s) => s.newToSearch)).toEqual([true, false]);
    // Seen again: not new. A new title at the same company: new.
    const second = saveJobs(store, [gh(1, "Staff Engineer"), gh(3, "Principal Engineer")], opts(T2, { search: ME }));
    expect([...second.byJob.values()].map((s) => s.newToSearch)).toEqual([false, true]);
    // Another search meets the same role: new to it.
    const other = saveJobs(store, [gh(1, "Staff Engineer")], opts(T2, { search: { person: "alex", search: "engineering" } }));
    expect(other.counts.newToSearch).toBe(1);
  });

  test("sources whose terms don't allow keeping ads keep only what dedup needs", () => {
    const store = openStore(":memory:");
    const ad = gh(1, "Staff Engineer", { id: "arbeitnow:jobs:1", source: "arbeitnow", board: "jobs", signals: ["Visa sponsorship"], companyLogo: "https://img.example/a.png", remote: true, postedAt: "2026-10-30" });
    saveJobs(store, [ad], opts(T1, { minimal: (j) => j.source === "arbeitnow" }));
    const saved = JSON.parse((store.db.prepare("SELECT data FROM ads").get() as { data: string }).data);
    expect(saved).toEqual(minimalJob(ad));
    expect(saved).toEqual({ id: "arbeitnow:jobs:1", source: "arbeitnow", board: "jobs", company: "Acme", title: "Staff Engineer", locations: ["London"], remote: true, url: ad.url, postedAt: "2026-10-30", pay: [] });
  });
});

describe("a search's saved roles", () => {
  test("newest to the search first, open ads only unless asked, by date and source", () => {
    const store = openStore(":memory:");
    saveJobs(store, [gh(1, "Staff Engineer"), gh(2, "Staff Engineer", { locations: ["Berlin"] })], opts(T1, { search: ME, wholeBoard: { source: "greenhouse", board: "acme" } }));
    saveJobs(store, [gh(3, "Principal Engineer", { id: "reed:gb:3", source: "reed", board: "gb" })], opts(T2, { search: ME }));
    saveJobs(store, [gh(1, "Staff Engineer")], opts(T3, { search: ME, wholeBoard: { source: "greenhouse", board: "acme" } }));

    const all = searchRoles(store, ME.person, ME.search);
    expect(all.map((r) => [r.jobs[0]!.title, r.firstSeen, r.jobs.length])).toEqual([["Principal Engineer", T2, 1], ["Staff Engineer", T1, 1]]);
    expect(searchRoles(store, ME.person, ME.search, { closed: true }).find((r) => r.jobs[0]!.title === "Staff Engineer")!.jobs).toHaveLength(2);
    expect(searchRoles(store, ME.person, ME.search, { since: T2 }).map((r) => r.jobs[0]!.title)).toEqual(["Principal Engineer"]);
    expect(searchRoles(store, ME.person, ME.search, { source: "greenhouse" }).map((r) => r.jobs[0]!.title)).toEqual(["Staff Engineer"]);
    expect(searchRoles(store, "alex", ME.search)).toEqual([]);
  });
});

describe("what a company is hiring for", () => {
  test("open and closed jobs, where they're listed, open first", () => {
    const store = openStore(":memory:");
    const whole = { source: "greenhouse", board: "acme" };
    saveJobs(store, [gh(1, "Staff Engineer"), gh(2, "Staff Engineer", { locations: ["Berlin"] }), gh(3, "Data Engineer")], opts(T1, { wholeBoard: whole }));
    saveJobs(store, [gh(4, "Staff Engineer", { id: "reed:gb:4", source: "reed", board: "gb", company: "Acme Ltd" })], opts(T2));
    saveJobs(store, [gh(1, "Staff Engineer")], opts(T3, { wholeBoard: whole }));
    const acme = allCompanies(store)[0]!;
    expect(companyHiring(store).get(acme.id)).toEqual({ companyId: acme.id, openJobs: 1, closedJobs: 1, sources: ["greenhouse", "reed"] });
    const open = companyJobs(store, acme.id);
    expect(open.map((j) => [j.title, j.ads.map((a) => a.source)])).toEqual([["Staff Engineer", ["greenhouse", "greenhouse", "reed"]]]);
    const all = companyJobs(store, acme.id, { closed: true });
    expect(all.map((j) => [j.title, j.closedAt ?? null])).toEqual([["Staff Engineer", null], ["Data Engineer", T3]]);
    expect(companyHiring(store, [999]).size).toBe(0);
  });
});
