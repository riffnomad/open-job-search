import { describe, expect, test } from "bun:test";
import { alsoOnFor, closeTitles, companySighting, type Job, maybeSameFor, openStore, roleTitleKey, saveJobs, type SaveOptions, searchRoles, settlePair } from "../src/index.ts";

// Made-up companies and ads.
const T1 = "2026-11-01T10:00:00.000Z";
const T2 = "2026-11-02T10:00:00.000Z";
const ad = (id: string, title: string, over: Partial<Job> = {}): Job => {
  const [source, board] = id.split(":") as [string, string];
  return { id, source, board, company: "Acme", title, locations: ["London"], url: `https://jobs.example/${id}`, pay: [], ...over };
};
const opts = (seenAt: string, over: Partial<SaveOptions> = {}): SaveOptions => ({ seenAt, sighting: (j) => companySighting(j, seenAt), ...over });
const ME = { person: "sam", search: "engineering" };

describe("tidying titles", () => {
  test("a trailing place, way of working or gender note is dropped", () => {
    expect(roleTitleKey("Software Engineer (Product Backend) - London", ["London"])).toBe("software engineer product backend");
    expect(roleTitleKey("Backend Engineer (Remote)")).toBe("backend engineer");
    expect(roleTitleKey("Backend Engineer – Remote, UK")).toBe("backend engineer");
    expect(roleTitleKey("Backend Engineer | Hybrid")).toBe("backend engineer");
    expect(roleTitleKey("Backend Engineer, Leeds", ["Leeds, West Yorkshire"])).toBe("backend engineer");
    expect(roleTitleKey("Backend Entwickler (m/w/d)")).toBe("backend entwickler");
    expect(roleTitleKey("Backend Engineer (all genders) - Remote")).toBe("backend engineer");
    expect(roleTitleKey("Senior Engineer – Payments, London", ["London"])).toBe("senior engineer payments");
    expect(roleTitleKey("Senior Engineer, Payments - London", ["London"])).toBe("senior engineer payments");
  });

  test("what says which job is kept: a team, a stack, a place the ad isn't in", () => {
    expect(roleTitleKey("Staff Software Engineer - Warehouse Automation")).toBe("staff software engineer warehouse automation");
    expect(roleTitleKey("Software Engineer, Backend")).toBe("software engineer backend");
    expect(roleTitleKey("Senior Backend Engineer (.NET)")).toBe("senior backend engineer net");
    expect(roleTitleKey("Engineer - Berlin", ["London"])).toBe("engineer berlin");
    expect(roleTitleKey("Remote")).toBe("remote");
  });

  test("short forms and numbers read the same", () => {
    expect(roleTitleKey("Sr. Software Eng.")).toBe("senior software engineer");
    expect(roleTitleKey("Snr Backend Engineer")).toBe(roleTitleKey("Senior Backend Engineer"));
    expect(roleTitleKey("Software Engineer II")).toBe(roleTitleKey("Software Engineer 2"));
  });
});

describe("close titles", () => {
  test("most words shared, or one's words all in the other's, at the same level", () => {
    expect(closeTitles("senior backend engineer", "senior software engineer backend")).toBe(true);
    expect(closeTitles("backend engineer", "backend engineer payments")).toBe(true);
    // The same words in another order: likely one job, but code doesn't guess.
    expect(closeTitles("staff engineer platform", "staff platform engineer")).toBe(true);
  });

  test("a different level, or little in common, isn't close", () => {
    expect(closeTitles("staff engineer", "principal engineer")).toBe(false);
    expect(closeTitles("senior backend engineer", "backend engineer")).toBe(false);
    expect(closeTitles("software engineer 2", "software engineer 3")).toBe(false);
    expect(closeTitles("data engineer", "data scientist")).toBe(false);
    expect(closeTitles("engineer", "engineer")).toBe(false);
    expect(closeTitles("software engineer", "software engineer business technology team lead")).toBe(false);
  });
});

describe("the same job on several sources", () => {
  test("one company and one tidied title: one role, wherever it's listed", () => {
    const store = openStore(":memory:");
    const r = saveJobs(
      store,
      [
        ad("greenhouse:acme:1", "Senior Backend Engineer"),
        ad("indeed:jobs:x", "Senior Backend Engineer - London", { company: "Acme Ltd" }),
        ad("linkedin:gb:7", "Sr. Backend Engineer (Hybrid)", { company: "ACME", companyPage: "https://www.linkedin.com/company/acme" }),
      ],
      opts(T1, { search: ME }),
    );
    const roles = new Set([...r.byJob.values()].map((s) => s.roleId));
    expect(roles.size).toBe(1);
    expect(r.counts).toMatchObject({ newRoles: 1, newCompanies: 1, newToSearch: 1, maybeSame: 0 });
    const [id] = [...roles];
    expect(alsoOnFor(store, [id!], new Set(["greenhouse:acme:1"])).get(id!)!.map((a) => a.source)).toEqual(["indeed", "linkedin"]);
    expect(searchRoles(store, ME.person, ME.search)[0]!.jobs).toHaveLength(3);
  });

  test("close titles on different sources become a pair for the agent; on one board they're two real jobs", () => {
    const store = openStore(":memory:");
    saveJobs(store, [ad("greenhouse:acme:1", "Senior Backend Engineer"), ad("greenhouse:acme:2", "Senior Backend Engineer, Payments")], opts(T1));
    // Both on Acme's own board: Acme lists two jobs, nothing to ask.
    expect(store.db.prepare("SELECT count(*) n FROM role_pairs").get()).toEqual({ n: 0 });
    const r = saveJobs(store, [ad("reed:gb:5", "Senior Software Engineer, Backend")], opts(T2));
    expect(r.counts.maybeSame).toBe(2);
    const reedRole = r.byJob.get("reed:gb:5")!.roleId;
    const pairs = maybeSameFor(store, [reedRole]).get(reedRole)!;
    expect(pairs.map((p) => [p.title, p.sources])).toEqual([["Senior Backend Engineer", ["greenhouse"]], ["Senior Backend Engineer, Payments", ["greenhouse"]]]);
    // Seeing it again doesn't ask again; a title that tidies to an existing one just joins it.
    expect(saveJobs(store, [ad("reed:gb:5", "Senior Software Engineer, Backend")], opts(T2)).counts.maybeSame).toBe(0);
    const joined = saveJobs(store, [ad("reed:gb:6", "Senior Backend Engineer, Payments - London")], opts(T2));
    expect(joined.counts).toMatchObject({ newRoles: 0, maybeSame: 0 });
  });

  test("settled as the same: merged into the older role, with its searches and future ads", () => {
    const store = openStore(":memory:");
    const a = saveJobs(store, [ad("greenhouse:acme:1", "Senior Backend Engineer")], opts(T1, { search: ME })).byJob.get("greenhouse:acme:1")!.roleId;
    const b = saveJobs(store, [ad("reed:gb:5", "Senior Software Engineer, Backend")], opts(T2, { search: ME })).byJob.get("reed:gb:5")!.roleId;
    expect(maybeSameFor(store, [a]).get(a)).toHaveLength(1);
    expect(settlePair(store, b, a, "same", "ai", "same team and stack", T2)).toEqual({ merged: a, verdict: "same" });
    expect(maybeSameFor(store, [a, b]).size).toBe(0);
    const roles = searchRoles(store, ME.person, ME.search);
    expect(roles.map((r) => [r.roleId, r.firstSeen, r.jobs.length])).toEqual([[a, T1, 2]]);
    // The Reed title seen again lands in the merged role, and isn't new.
    const again = saveJobs(store, [ad("reed:gb:6", "Senior Software Engineer, Backend")], opts(T2, { search: ME }));
    expect(again.byJob.get("reed:gb:6")).toMatchObject({ roleId: a, newToSearch: false });
    // Settling again, by either id, is fine.
    expect(settlePair(store, a, b, "same", "ai", undefined, T2).merged).toBe(a);
    expect(() => settlePair(store, a, b, "different", "ai", undefined, T2)).toThrow(/already one job/);
  });

  test("settled as different: never paired again; other companies and unknown ids are refused", () => {
    const store = openStore(":memory:");
    const a = saveJobs(store, [ad("greenhouse:acme:1", "Backend Engineer")], opts(T1)).byJob.get("greenhouse:acme:1")!.roleId;
    const b = saveJobs(store, [ad("reed:gb:5", "Backend Engineer Payments")], opts(T1)).byJob.get("reed:gb:5")!.roleId;
    expect(settlePair(store, a, b, "different", "person", "payments is another team", T1)).toEqual({ verdict: "different" });
    expect(maybeSameFor(store, [a, b]).size).toBe(0);
    expect(store.db.prepare("SELECT verdict, by, why FROM role_pairs").get()).toEqual({ verdict: "different", by: "person", why: "payments is another team" });
    const g = saveJobs(store, [ad("reed:gb:9", "Backend Engineer", { company: "Globex" })], opts(T1)).byJob.get("reed:gb:9")!.roleId;
    expect(() => settlePair(store, a, g, "same", "ai", undefined, T1)).toThrow(/different companies/);
    expect(() => settlePair(store, a, 999, "same", "ai", undefined, T1)).toThrow(/no job 999/);
  });
});
