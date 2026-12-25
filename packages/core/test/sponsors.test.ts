// Lists of licensed visa sponsors: made-up employers only, and no network.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { addPlanItem, findSponsor, getSponsorList, jobInCountry, openStore, parseCsv, parseUkRegister, refreshSponsorLists, registersFor, removeSponsorList, runWorkspacePlans, settleSponsor, sponsorList, sponsorsFor, storePath, type Store } from "../src/index.ts";

const root = mkdtempSync(join(tmpdir(), "ojs-sponsors-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const HEAD = '"Organisation Name","Town/City","County","Type & Rating","Route"';
const A = "Worker (A rating)";
const line = (name: string, town = "Leeds", rating = A, route = "Skilled Worker", county = "West Yorkshire") => [name, town, county, rating, route].map((x) => `"${x.replace(/"/g, '""')}"`).join(",");
const ROWS = [
  line("Acme Ltd", "Leeds"),
  line("Acme Ltd", "Leeds", "Temporary Worker (A rating)", "Charity Worker"),
  line(" Globex  UK Limited ", "London", "Worker (A (Premium))"),
  line("Initech Stores Ltd"),
  line("Initech Care Ltd", "London", "Worker (B rating)"),
  line("Umbrella Ltd", "Hull", "Worker (B rating)"),
  line("Hooli Ltd", "Hull", "Worker (A rating)", "Religious Worker"),
  line("Corner Cafe Ltd t/a Vandelay", "Hull"),
  line("Vandelay Imports Ltd", "London"),
  ...["Leeds", "Hull", "London"].map((t) => line(`${t} Optics Ltd (T/A Stark's)`, t)),
  ...Array.from({ length: 8 }, (_, i) => line(`Cedar ${"abcdefgh"[i]}house Ltd`, "York")),
  line("Soylent, Greens & Co", "York"),
  line("WB Wernham Superstores Limited", "Bradford"),
  line("J Dunder Plc"),
  line("Ove Prestige & Partners Ltd", "London"),
  line("Oscorp Bank Ltd", "London"),
  ...Array.from({ length: 7 }, (_, i) => line(`${"abcdefg"[i]}ville Oscorps Ltd`, "York")),
];

/** GOV.UK, made up: the page that names the newest file, and the file. */
function gov(o: { published?: string; rows?: string[]; head?: string; url?: string; fail?: boolean } = {}) {
  const asked: string[] = [];
  const url = o.url ?? "https://assets.publishing.service.gov.uk/media/1/register.csv";
  const fetch = (async (u: string) => {
    asked.push(u);
    if (o.fail) return new Response("", { status: 503 });
    if (u.startsWith("https://www.gov.uk/api/content/")) return Response.json({ public_updated_at: o.published ?? "2026-12-01T09:00:00Z", details: { attachments: [{ content_type: "application/pdf", url: "https://x.example" }, { content_type: "text/csv", url }] } });
    return new Response(`\ufeff${o.head ?? HEAD}\r\n${(o.rows ?? ROWS).join("\r\n")}\r\n`);
  }) as unknown as typeof globalThis.fetch;
  return { fetch, asked };
}
async function withList(fn: (s: Store) => void | Promise<void>) {
  const store = openStore(":memory:");
  await getSponsorList(store, "gb", { fetch: gov().fetch });
  await fn(store);
  store.close();
}
const find = (s: Store, ...names: string[]) => findSponsor(s, "gb", names)!;

describe("reading the register", () => {
  test("CSV with quotes, commas and line breaks inside fields", () => {
    expect(parseCsv('a,"b, ""c""\nd"\r\n1,\n')).toEqual([["a", 'b, "c"\nd'], ["1", ""]]);
  });
  test("only an A-rated licence for skilled work counts as able to sponsor", () => {
    expect(parseUkRegister([HEAD, ...ROWS].join("\n")).slice(0, 7).map((r) => [r.name, r.can])).toEqual([["Acme Ltd", "yes"], ["Acme Ltd", "other-visas"], ["Globex UK Limited", "yes"], ["Initech Stores Ltd", "yes"], ["Initech Care Ltd", "not-now"], ["Umbrella Ltd", "not-now"], ["Hooli Ltd", "other-visas"]]);
    expect(parseUkRegister([HEAD, line("New Co", "Leeds", "Worker (UK Expansion Worker: Provisional )", "Global Business Mobility: UK Expansion Worker")].join("\n"))[0]!.can).toBe("other-visas");
    expect(() => parseUkRegister("Name,Town\nAcme,Leeds")).toThrow(/changed shape/);
  });
});

describe("getting the list", () => {
  test("downloads once, then only when there's a newer one", async () => {
    const store = openStore(":memory:");
    const one = gov();
    const r = await getSponsorList(store, "UK", { fetch: one.fetch, now: new Date("2026-12-02") });
    expect(r).toMatchObject({ changed: true, list: { country: "gb", published: "2026-12-01T09:00:00Z" } });
    const again = gov();
    expect((await getSponsorList(store, "gb", { fetch: again.fetch, now: new Date("2026-12-03") })).changed).toBe(false);
    expect(again.asked).toHaveLength(1);
    expect(sponsorList(store, "gb")!.checkedAt).toStartWith("2026-12-03");
    const newer = gov({ published: "2026-12-04T09:00:00Z", rows: ROWS.filter((x) => !x.includes("Acme")) });
    expect((await getSponsorList(store, "gb", { fetch: newer.fetch })).changed).toBe(true);
    expect(find(store, "Acme").state).toBe("not-found");
    expect(removeSponsorList(store, "gb")).toBe(true);
    expect(findSponsor(store, "gb", ["Globex"])).toBeUndefined();
    expect(store.db.prepare("SELECT count(*) n FROM sponsor_names").get()).toEqual({ n: 0 });
    store.close();
  });
  test("a broken, empty or half-missing list never replaces a good one, and only GOV.UK's file is fetched", async () => {
    await withList(async (s) => {
      const p = "2026-12-05T09:00:00Z";
      await expect(getSponsorList(s, "gb", { fetch: gov({ published: p, rows: ROWS.slice(0, 2) }).fetch })).rejects.toThrow(/incomplete/);
      await expect(getSponsorList(s, "gb", { fetch: gov({ published: p, head: "A,B" }).fetch })).rejects.toThrow(/changed shape/);
      const elsewhere = gov({ published: p, url: "https://evil.example/register.csv" });
      await expect(getSponsorList(s, "gb", { fetch: elsewhere.fetch })).rejects.toThrow(/GOV\.UK/);
      expect(elsewhere.asked).toHaveLength(1);
      expect(find(s, "Acme").state).toBe("on");
    });
    await expect(getSponsorList(openStore(":memory:"), "fr", {})).rejects.toThrow(/no list of sponsors/);
  });
  test("refreshes weekly, only lists someone asked for, and says when it couldn't", async () => {
    const store = openStore(":memory:");
    const none = gov();
    expect(await refreshSponsorLists(store, { fetch: none.fetch })).toEqual([]);
    expect(none.asked).toEqual([]);
    await getSponsorList(store, "gb", { fetch: gov().fetch, now: new Date("2026-12-02") });
    const soon = gov();
    await refreshSponsorLists(store, { fetch: soon.fetch, now: new Date("2026-12-06") });
    expect(soon.asked).toEqual([]);
    expect(await refreshSponsorLists(store, { fetch: gov({ fail: true }).fetch, now: new Date("2026-12-10") })).toEqual([expect.stringMatching(/^UK sponsor register: /)]);
    expect(find(store, "Acme").state).toBe("on");
    store.close();
  });
});

describe("looking a company up", () => {
  test("the same name once tidied is on it; what it can do is said, never promised", () =>
    withList((s) => {
      expect(find(s, "ACME Limited")).toMatchObject({ state: "on", total: 1, employers: [{ name: "Acme Ltd", towns: ["Leeds"], can: "yes" }] });
      expect(find(s, "Acme").says).toMatch(/doesn't mean it will/);
      expect(find(s, "Umbrella").says).toMatch(/doesn't let it sponsor anyone new/);
      expect(find(s, "Hooli").says).toMatch(/only for other kinds of visa/);
      expect(find(s, "Soylent, Greens and Co").state).toBe("on");
      // Any name it goes by will do.
      expect(find(s, "Something else", "Acme").state).toBe("on");
    }));
  test("names that only look alike are asked about; a common first word isn't", () =>
    withList((s) => {
      expect(find(s, "Globex Group")).toMatchObject({ state: "ask", employers: [{ name: "Globex UK Limited" }] });
      expect(find(s, "Initech")).toMatchObject({ state: "ask", total: 2 });
      expect(find(s, "Initech Stores Leeds")).toMatchObject({ state: "ask", employers: [{ name: "Initech Stores Ltd" }] });
      // One shared word isn't enough.
      expect(find(s, "Acme James Consulting").state).toBe("not-found");
      expect(find(s, "Cedar")).toMatchObject({ state: "not-found", alike: 8, employers: [] });
      expect(find(s, "Nobody").says).not.toMatch(/can't sponsor|doesn't sponsor/);
    }));
  test("everyday spellings find the registered name, and are asked about, never assumed", () =>
    withList((s) => {
      for (const n of ["WB Wernhams", "Wernham's", "Wernham Superstore"]) expect(find(s, n)).toMatchObject({ state: "ask", employers: [{ name: "WB Wernham Superstores Limited" }] });
      expect(find(s, "Dunder's")).toMatchObject({ state: "ask", employers: [{ name: "J Dunder Plc" }] });
      expect(find(s, "Prestige")).toMatchObject({ state: "ask", employers: [{ name: "Ove Prestige & Partners Ltd" }] });
      // Initials alone match too much.
      expect(find(s, "W&B").state).toBe("not-found");
      // Names as written come first. Too many others are counted, not listed, and never hide the close one.
      expect(find(s, "Oscorp")).toMatchObject({ state: "ask", alike: 7, employers: [{ name: "Oscorp Bank Ltd" }] });
      expect(find(s, "Oscorp").says).toMatch(/7 more are similar/);
      settleSponsor(s, "Dunder's", ["J Dunder Plc"], "different");
      expect(find(s, "Dunder's")).toMatchObject({ state: "not-found", notThem: ["J Dunder Plc"] });
    }));
  test("a trading name anyone could use is asked about; a chain's isn't", () =>
    withList((s) => {
      expect(find(s, "Vandelay")).toMatchObject({ state: "ask", total: 2 });
      expect(find(s, "Corner Cafe").state).toBe("on");
      expect(find(s, "Stark's")).toMatchObject({ state: "on", total: 3 });
      expect(find(s, "Stark's").says).toMatch(/3 employers .* each with its own licence/);
    }));
  test("the person's answer sticks, survives a new list, and can be taken back", () =>
    withList(async (s) => {
      settleSponsor(s, "Vandelay", ["Vandelay Imports Ltd"], "same");
      expect(find(s, "Vandelay")).toMatchObject({ state: "on", total: 1, employers: [{ name: "Vandelay Imports Ltd", settled: true }] });
      settleSponsor(s, "Initech", ["Initech Stores Ltd", "Initech Care Ltd"], "different");
      await getSponsorList(s, "gb", { fetch: gov({ published: "2026-12-09T09:00:00Z" }).fetch });
      expect(find(s, "Vandelay").state).toBe("on");
      expect(find(s, "Initech")).toMatchObject({ state: "not-found", notThem: ["Initech Stores Ltd", "Initech Care Ltd"] });
      settleSponsor(s, "Initech", find(s, "Initech").notThem!, "ask");
      expect(find(s, "Initech").state).toBe("ask");
      // A café's own name, settled as the company.
      settleSponsor(s, "Vandelay", ["Vandelay Imports Ltd"], "ask");
      settleSponsor(s, "Vandelay", ["Corner Cafe Ltd t/a Vandelay"], "same");
      expect(find(s, "Vandelay")).toMatchObject({ state: "on", total: 1, employers: [{ name: "Corner Cafe Ltd t/a Vandelay" }] });
    }));
});

describe("who sees it, and for which jobs", () => {
  const auth = (...workAuthorization: { country: string; status: "citizen" | "settled" | "visa" | "needs-sponsorship" }[]) => registersFor({ workAuthorization, constraints: [], securityClearance: [] }).map((r) => r.country);
  test("only someone who needs sponsorship, or holds a visa, in that country", () => {
    expect(auth({ country: "UK", status: "needs-sponsorship" })).toEqual(["gb"]);
    expect(auth({ country: "the United Kingdom", status: "visa" })).toEqual(["gb"]);
    expect(auth({ country: "U.K.", status: "visa" })).toEqual(["gb"]);
    expect(auth({ country: "UK", status: "settled" })).toEqual([]);
    expect(auth({ country: "UK", status: "visa" }, { country: "England", status: "citizen" })).toEqual([]);
    expect(auth({ country: "France", status: "needs-sponsorship" })).toEqual([]);
    expect(auth()).toEqual([]);
  });
  test("whether a job is in the country", () =>
    withList((s) => {
      const at = (...locations: string[]) => jobInCountry(s, "gb", [{ board: "acme", locations }]);
      for (const l of ["York", "Leeds, West Yorkshire", "Remote (UK)", "Hybrid - York", "Cardiff, Wales", "SE1 0AA", "York, England, United Kingdom"]) expect([l, at(l)]).toEqual([l, "yes"]);
      for (const l of ["York, PA", "Paris", "Remote - US", "New York, NY"]) expect([l, at(l)]).toEqual([l, "no"]);
      expect([at("Remote"), at(), at("Berlin", "York")]).toEqual(["unsaid", "unsaid", "yes"]);
      const none = openStore(":memory:");
      expect([["Leeds"], ["Leeds, UK"]].map((locations) => jobInCountry(none, "gb", [{ board: "x", locations }]))).toEqual(["unsaid", "yes"]);
      none.close();
      expect(jobInCountry(s, "gb", [{ board: "gb", locations: ["Nowhere Known"] }])).toBe("yes");
    }));
  test("one person's answers: nothing for others, nothing abroad, only a sure match when the ad says no place", async () => {
    const env = { OJS_ROOT: root };
    const profile = (person: string, status: string) => {
      const dir = join(root, "data", person, "profile");
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, "profile.yaml"), `eligibility: {workAuthorization: [{country: UK, status: ${status}}]}\n`);
    };
    profile("sam", "needs-sponsorship");
    profile("alex", "citizen");
    await withList(async (s) => {
      expect(await sponsorsFor(s, { env, person: "alex" })).toBeUndefined();
      const c = (await sponsorsFor(s, { env, person: "sam" }))!;
      expect(c.registers).toMatchObject([{ country: "gb", list: { published: "2026-12-01T09:00:00Z" } }]);
      const states = (name: string, ...locations: string[]) => c.forJob([name], [{ board: "x", locations }]).map((a) => a.state);
      expect([states("Acme", "York"), states("Acme", "Paris"), states("Acme", "Remote"), states("Initech", "Remote"), states("Initech", "York")]).toEqual([["on"], [], ["on"], [], ["ask"]]);
    });
  });
});

test("the plan brings an old list up to date, and a failure doesn't stop it", async () => {
  const env = { OJS_ROOT: root };
  mkdirSync(join(root, "data", "sam", "searches", "ops"), { recursive: true });
  writeFileSync(join(root, "data", "sam", "searches", "ops", "search.yaml"), "name: ops\ntargetRoles: [Planner]\ntitles: {core: [Planner]}\n");
  const store = openStore(storePath(env));
  await getSponsorList(store, "gb", { fetch: gov().fetch, now: new Date("2026-12-02") });
  addPlanItem(store, { person: "sam", search: "ops" }, { kind: "board", source: "greenhouse", board: "acme" });
  store.close();
  const real = globalThis.fetch;
  globalThis.fetch = gov({ fail: true }).fetch;
  try {
    const r = await runWorkspacePlans({ env, now: new Date("2026-12-20"), only: { person: "sam", search: "ops" } });
    expect(r.runs).toHaveLength(1);
    expect(r.sponsorsFailed).toHaveLength(1);
  } finally {
    globalThis.fetch = real;
  }
});
