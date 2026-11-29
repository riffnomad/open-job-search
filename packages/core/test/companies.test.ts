import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { allCompanies, companyNameKey, companySighting, findCompanies, type Job, openStore, pageKey, recordCompany, slugOf, STORE_VERSION, storePath } from "../src/index.ts";

const T1 = "2026-11-01T10:00:00.000Z";
const T2 = "2026-11-20T10:00:00.000Z";
const job = (over: Partial<Job>): Job => ({ id: "x", source: "reed", board: "gb", company: "Acme", title: "Engineer", locations: [], url: "https://example.com/1", pay: [], ...over });

describe("company names", () => {
  test("case, accents, &, punctuation, 'The' and legal endings don't count", () => {
    expect(companyNameKey("Acme")).toBe("acme");
    expect(companyNameKey("ACME Ltd.")).toBe("acme");
    expect(companyNameKey("The Acme Company, Limited")).toBe("acme");
    expect(companyNameKey("Acme Holdings plc")).toBe("acme holdings");
    expect(companyNameKey("Globex Inc")).toBe(companyNameKey("Globex, Inc."));
    expect(companyNameKey("Initech S.A.")).toBe("initech");
    expect(companyNameKey("Initech S.A.S.")).toBe("initech");
    expect(companyNameKey("Zürich Labs GmbH")).toBe("zurich labs");
    expect(companyNameKey("Smith & Jones")).toBe(companyNameKey("Smith and Jones"));
  });

  test("a name that's only an ending, or only 'The', is kept", () => {
    expect(companyNameKey("Company")).toBe("company");
    expect(companyNameKey("The")).toBe("the");
    expect(companyNameKey("  ")).toBe("");
  });

  test("slugs are short and plain", () => {
    expect(slugOf("The Acme Labs Ltd")).toBe("acme-labs");
    expect(slugOf("!!!")).toBe("company");
  });

  test("LinkedIn company pages give a key, whatever the subdomain; other links don't", () => {
    expect(pageKey("https://uk.linkedin.com/company/acme-labs?trk=x")).toEqual({ kind: "linkedin", value: "acme-labs" });
    expect(pageKey("https://www.linkedin.com/company/Acme/")).toEqual({ kind: "linkedin", value: "acme" });
    expect(pageKey("https://www.linkedin.com/in/someone")).toBeUndefined();
    expect(pageKey("https://acme.example/company/acme")).toBeUndefined();
    expect(pageKey("not a link")).toBeUndefined();
  });

  test("a job on a hiring system names its company by board; on a job board it doesn't", () => {
    expect(companySighting(job({ source: "greenhouse", board: "AcmeLabs" }), T1).keys).toEqual([{ kind: "greenhouse", value: "acmelabs" }]);
    expect(companySighting(job({ source: "reed", board: "gb" }), T1).keys).toEqual([]);
    const li = companySighting(job({ source: "linkedin", board: "gb", companyPage: "https://www.linkedin.com/company/acme", companyLogo: "https://img.example/a.png" }), T1);
    expect(li.keys).toEqual([{ kind: "linkedin", value: "acme" }]);
    expect(li.logo).toBe("https://img.example/a.png");
  });
});

describe("company profiles", () => {
  test("the first time a company is seen it gets a profile; after that it's found by name", () => {
    const store = openStore(":memory:");
    const a = recordCompany(store, { name: "Acme Ltd", keys: [], seenAt: T1 });
    expect(a.created).toBe(true);
    expect(a.company).toMatchObject({ slug: "acme", name: "Acme Ltd", names: ["Acme Ltd"], keys: [], firstSeen: T1, lastSeen: T1 });
    const b = recordCompany(store, { name: "ACME", keys: [], logo: "https://img.example/a.png", seenAt: T2 });
    expect(b.created).toBe(false);
    expect(b.company).toMatchObject({ id: a.company.id, names: ["Acme Ltd", "ACME"], logo: "https://img.example/a.png", firstSeen: T1, lastSeen: T2 });
    // An older sighting moves first seen back, never last seen.
    const c = recordCompany(store, { name: "Acme", keys: [], seenAt: "2026-10-01T00:00:00.000Z" });
    expect(c.company).toMatchObject({ firstSeen: "2026-10-01T00:00:00.000Z", lastSeen: T2 });
  });

  test("a key finds the company even under another name, and keys from each source add up", () => {
    const store = openStore(":memory:");
    const gh = recordCompany(store, { name: "Acme", keys: [{ kind: "greenhouse", value: "acme" }], seenAt: T1 });
    const li = recordCompany(store, { name: "Acme Robotics", keys: [{ kind: "greenhouse", value: "acme" }, { kind: "linkedin", value: "acme-robotics" }], seenAt: T1 });
    expect(li.company.id).toBe(gh.company.id);
    // Now the LinkedIn page alone finds it.
    const again = recordCompany(store, { name: "Something Else", keys: [{ kind: "linkedin", value: "acme-robotics" }], seenAt: T2 });
    expect(again.company.id).toBe(gh.company.id);
    expect(again.company.keys).toEqual([{ kind: "greenhouse", value: "acme" }, { kind: "linkedin", value: "acme-robotics" }]);
    expect(again.company.names).toEqual(["Acme", "Acme Robotics", "Something Else"]);
  });

  test("same name but a different board at the same hiring system: two companies", () => {
    const store = openStore(":memory:");
    const one = recordCompany(store, { name: "Atlas", keys: [{ kind: "greenhouse", value: "atlas" }], seenAt: T1 });
    const two = recordCompany(store, { name: "Atlas", keys: [{ kind: "greenhouse", value: "atlashq" }], seenAt: T1 });
    expect(two.created).toBe(true);
    expect(two.company.id).not.toBe(one.company.id);
    expect(two.company.slug).toBe("atlas-2");
    // A board at another system doesn't clash: matched by name, its key added.
    const lever = recordCompany(store, { name: "Atlas", keys: [{ kind: "lever", value: "atlas" }], seenAt: T1 });
    expect(lever.company.id).toBe(one.company.id);
    // By name alone, the first is found; findCompanies shows both.
    expect(recordCompany(store, { name: "Atlas Ltd", keys: [], seenAt: T1 }).company.id).toBe(one.company.id);
    expect(findCompanies(store, "atlas").map((c) => c.slug)).toEqual(["atlas", "atlas-2"]);
    expect(findCompanies(store, "atlas-2").map((c) => c.slug)).toEqual(["atlas-2"]);
  });

  test("a key already owned by another company stays with it", () => {
    const store = openStore(":memory:");
    const a = recordCompany(store, { name: "Acme", keys: [{ kind: "linkedin", value: "acme" }], seenAt: T1 });
    const b = recordCompany(store, { name: "Globex", keys: [{ kind: "greenhouse", value: "globex" }], seenAt: T1 });
    // A sighting carrying both keys joins the first that's known, and doesn't steal the other.
    const c = recordCompany(store, { name: "Globex", keys: [{ kind: "greenhouse", value: "globex" }, { kind: "linkedin", value: "acme" }], seenAt: T1 });
    expect(c.company.id).toBe(b.company.id);
    expect(c.company.keys).toEqual([{ kind: "greenhouse", value: "globex" }]);
    expect(allCompanies(store).find((x) => x.id === a.company.id)!.keys).toEqual([{ kind: "linkedin", value: "acme" }]);
  });

  test("a failed transaction saves nothing", () => {
    const store = openStore(":memory:");
    expect(() =>
      store.tx(() => {
        recordCompany(store, { name: "Acme", keys: [], seenAt: T1 });
        throw new Error("stop");
      }),
    ).toThrow("stop");
    expect(allCompanies(store)).toEqual([]);
  });
});

describe("the store file", () => {
  test("lives at data/jobs.db, is created with its folder, and reopens at the same version", () => {
    const root = mkdtempSync(join(tmpdir(), "ojs-store-"));
    try {
      const path = storePath({ OJS_ROOT: root });
      expect(path).toBe(join(root, "data", "jobs.db"));
      const s1 = openStore(path);
      recordCompany(s1, { name: "Acme", keys: [], seenAt: T1 });
      s1.close();
      const s2 = openStore(path);
      expect((s2.db.prepare("PRAGMA user_version").get() as { user_version: number }).user_version).toBe(STORE_VERSION);
      expect(allCompanies(s2).map((c) => c.name)).toEqual(["Acme"]);
      // A store from a newer version is refused, not damaged.
      s2.db.exec(`PRAGMA user_version = ${STORE_VERSION + 1}`);
      s2.close();
      expect(() => openStore(path)).toThrow(/newer open-job-search/);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
