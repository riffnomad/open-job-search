import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  adsBy,
  adzuna,
  askForCompanies,
  addPlanItem,
  addSearchCompany,
  type BoardSource,
  companiesMet,
  companySighting,
  dropSearchCompany,
  type GenerateRequest,
  greenhouse,
  BIG_BOARD,
  jobsNear,
  type Job,
  type LLMProvider,
  MAX_COMPANY_SEARCHES,
  openStore,
  parseSuggestions,
  planFor,
  publicWebsite,
  reachCompany,
  readCompanySite,
  runPlans,
  saveJobs,
  saveSuggestions,
  type SearchQuery,
  type SearchSource,
  searchCompanies,
  searchCompany,
  settleBoard,
  settleNames,
  type Store,
  SourceError,
  suggestContext,
  suggestPrompt,
  updateSearchCompany,
  workable,
  workday,
} from "../src/index.ts";

// Made-up companies and ads; no network.
const root = mkdtempSync(join(tmpdir(), "ojs-findco-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));
const dir = join(root, "data", "sam", "searches", "ops");
mkdirSync(dir, { recursive: true });
writeFileSync(join(root, "data", "sam", "person.yaml"), "name: Sam Secretname\n");
writeFileSync(
  join(dir, "search.yaml"),
  "name: Operations\ntitles: {core: [Warehouse Manager], related: [{title: Shift Lead}]}\nlocations: [Remote, Leeds]\nworkMode: [onsite]\nsalary: {min: 41234, currency: GBP, period: year}\ncompanies: {prefer: [large company], avoid: [agency]}\n",
);
const w = { env: { OJS_ROOT: root, FAKE_KEY: "k" } as Record<string, string | undefined>, person: "sam", search: "ops" };
const T = new Date("2026-12-22T10:00:00.000Z");
const at = T.toISOString();

const ad = (source: string, board: string, n: number | string, company: string, title = `Job ${n}`): Job => ({ id: `${source}:${board}:${n}`, source, board, company, title, locations: ["Leeds"], url: `https://example.com/${source}/${n}`, pay: [] });
const save = (store: Store, jobs: Job[]) => saveJobs(store, jobs, { seenAt: at, sighting: (j) => companySighting(j, at), search: { person: "sam", search: "ops" } });

/** A web of made-up pages: a string is a page, {to} a redirect, a number a status. */
function web(pages: Record<string, string | { to: string } | number>) {
  const calls: string[] = [];
  const f = (async (input: string | URL | Request) => {
    const url = String(input);
    calls.push(url);
    const p = pages[url];
    if (p === undefined) throw new Error("no such site");
    if (typeof p === "number") return new Response("", { status: p, headers: { "content-type": "text/html" } });
    if (typeof p === "object") return new Response(null, { status: 302, headers: { location: p.to } });
    return new Response(p, { headers: { "content-type": "text/html; charset=utf-8" } });
  }) as typeof fetch;
  return { f, calls };
}

function fakeSearch(over: Partial<SearchSource> = {}, answer: (q: SearchQuery) => Job[] = () => []) {
  const queries: SearchQuery[] = [];
  const source: SearchSource = {
    id: "reed", name: "Reed", covers: "", places: true, countries: ["gb"], byCompany: true, keys: { env: ["FAKE_KEY"], signup: "" },
    search: async (q) => (queries.push(q), { source: "reed", query: q, jobs: answer(q), fetchedAt: at }),
    ...over,
  };
  return { source, queries };
}

const kept = (store: Store, name: string, more: Partial<Parameters<typeof addSearchCompany>[2]> = {}) => addSearchCompany(store, w, { name, origin: "person", ...more }, T).entry;

describe("suggesting companies", () => {
  test("the AI is told the jobs, places and kinds of company, and nothing about the person", async () => {
    const store = openStore(":memory:");
    kept(store, "Globex");
    let asked: GenerateRequest | undefined;
    const ai = { id: "fake", generateText: async (r: GenerateRequest) => ((asked = r), JSON.stringify({ companies: [{ name: "Acme", website: null, why: null }] })) } as unknown as LLMProvider;
    const got = await askForCompanies(ai, await suggestContext(store, w));
    expect(got).toEqual([{ name: "Acme", website: null, why: null }]);
    const all = `${asked!.system}\n${asked!.prompt}`;
    for (const s of ["Warehouse Manager", "Shift Lead", "Leeds", "large company", "agency", "Globex"]) expect(all).toContain(s);
    for (const s of ["Secretname", "sam", "41234", "41,234", "GBP"]) expect(all).not.toContain(s);
  });

  test("a search with no titles is told to add some first", async () => {
    mkdirSync(join(root, "data", "sam", "searches", "bare"), { recursive: true });
    writeFileSync(join(root, "data", "sam", "searches", "bare", "search.yaml"), "name: Bare\n");
    expect(suggestContext(openStore(":memory:"), { ...w, search: "bare" })).rejects.toThrow(/titles/);
  });

  test("saved once each, tidied, with websites checked; a dropped one never comes back", async () => {
    const store = openStore(":memory:");
    const { f } = web({ "https://acme.example/": "<title>Acme</title>", "https://parked.example/": "<h1>Parked domain</h1>", "https://hooli.example/": 403 });
    const r = await saveSuggestions(
      store, w,
      parseSuggestions(`
- {name: "Acme Ltd (Leeds depot)", website: acme.example, why: "Runs a\\n  depot"}
- {name: ACME, website: acme.example}
- {name: Initech, website: "https://parked.example"}
- {name: Hooli, website: "https://hooli.example"}
- {name: Umbrella, website: "http://127.0.0.1/admin"}
- {name: "  "}`),
      { fetch: f },
    );
    expect(r.added.map((c) => [c.name, c.site, c.website])).toEqual([
      ["Acme Ltd", "found", "https://acme.example/"],
      ["Initech", "mismatch", "https://parked.example/"],
      ["Hooli", "unchecked", "https://hooli.example/"],
      ["Umbrella", "unchecked", undefined],
    ]);
    expect(r.added[0]!.why).toBe("Runs a depot");
    expect(r.already).toEqual(["ACME"]);

    dropSearchCompany(store, w, searchCompany(store, w, "acme")!.id);
    const again = await saveSuggestions(store, w, [{ name: "Acme" }], { read: false });
    expect(again).toEqual({ added: [], already: ["Acme"] });
    expect(searchCompany(store, w, "Acme")!.status).toBe("dropped");
    expect(suggestPrompt(await suggestContext(store, w))).toContain("Acme Ltd");
    // Another search has its own list.
    expect(searchCompanies(store, { person: "sam", search: "other" })).toEqual([]);
  });

  test("anything that isn't a list of companies is refused", () => {
    expect(() => parseSuggestions("name: Acme")).toThrow(SourceError);
    expect(() => parseSuggestions("- {website: x}")).toThrow(/name/);
  });
});

describe("reading a company's website", () => {
  const sources: BoardSource[] = [greenhouse, workable, workday];

  test("only ordinary public addresses are opened", () => {
    expect(publicWebsite("acme.example")).toBe("https://acme.example/");
    for (const bad of ["http://localhost:3000", "http://127.0.0.1", "http://2130706433", "http://[::1]/", "http://192.168.0.1", "http://intranet", "http://printer.local", "https://u:p@acme.example", "https://acme.example:8443", "file:///etc/passwd", "javascript:alert(1)", "", null]) expect(publicWebsite(bad)).toBeUndefined();
  });

  test("a redirect to a private address, or round in circles, isn't followed", async () => {
    const { f, calls } = web({ "https://acme.example/": { to: "http://169.254.169.254/latest" }, "https://loop.example/": { to: "https://loop.example/" } });
    expect((await readCompanySite("Acme", "acme.example", [], { fetch: f })).site).toBe("unchecked");
    expect(calls).toEqual(["https://acme.example/"]);
    expect((await readCompanySite("Loop", "loop.example", [], { fetch: f })).site).toBe("unchecked");
    expect(calls.length).toBeLessThan(10);
  });

  test("a board on the front page, or on the careers page it links to", async () => {
    const front = web({ "https://acme.example/": `<p>Acme</p><script src='https://boards.greenhouse.io/embed/job_board/js?a=1&amp;for=acmehq'></script>` });
    expect(await readCompanySite("Acme", "acme.example", sources, { fetch: front.f, careers: true })).toMatchObject({ site: "found", boards: [{ source: "greenhouse", board: "acmehq" }] });
    const careers = web({ "https://acme.example/": `<p>Acme</p><a href="/jobs.css">x</a><a href="/about%E0%A4%A">y</a><a href="/careers">Work here</a>`, "https://acme.example/careers": { to: "https://acme.wd3.myworkdayjobs.com/en-US/Careers" }, "https://acme.wd3.myworkdayjobs.com/en-US/Careers": "<html></html>" });
    expect(await readCompanySite("Acme", "acme.example", sources, { fetch: careers.f, careers: true })).toEqual({ site: "found", boards: [{ source: "workday", board: "acme/wd3/Careers" }], careersPage: "https://acme.example/careers" });
  });

  test("a site that names someone else gives no board, and LinkedIn is never opened", async () => {
    const { f, calls } = web({ "https://other.example/": `<p>Some other firm</p><a href="https://boards.greenhouse.io/other">jobs</a>`, "https://acme.example/": `<p>Acme</p><a href="https://www.linkedin.com/company/acme/jobs">jobs</a>` });
    expect(await readCompanySite("Acme", "other.example", sources, { fetch: f, careers: true })).toEqual({ site: "mismatch", boards: [] });
    expect(await readCompanySite("Acme", "acme.example", sources, { fetch: f, careers: true })).toEqual({ site: "found", boards: [] });
    expect((await readCompanySite("Acme", "https://www.linkedin.com/company/acme", sources, { fetch: f })).site).toBe("unchecked");
    expect(calls).toEqual(["https://other.example/", "https://acme.example/"]);
  });
});

describe("whose ad is it", () => {
  test("the company's own ads only; a name that starts the same is asked about, once", () => {
    const store = openStore(":memory:");
    const jobs = ["Acme Ltd", "Acme Stores", "Best Agency", "Acmeology", "The Acme Company"].map((c, i) => ad("reed", "gb", i, c));
    const first = adsBy(store, ["Acme"], jobs);
    expect(first.theirs.map((j) => j.company)).toEqual(["Acme Ltd", "The Acme Company"]);
    expect(first.maybe).toEqual(["Acme Stores"]);
    settleNames(store, "Acme", "Acme Stores", "same");
    expect(adsBy(store, ["Acme"], jobs)).toMatchObject({ theirs: [{ company: "Acme Ltd" }, { company: "Acme Stores" }, { company: "The Acme Company" }], maybe: [] });
    settleNames(store, "Acme", "Acme Stores", "different");
    expect(adsBy(store, ["Acme"], jobs)).toMatchObject({ theirs: [{ company: "Acme Ltd" }, { company: "The Acme Company" }], maybe: [] });
  });
});

describe("reaching a kept company's jobs", () => {
  test("its own board, from its website: in the plan, remembered as its, and no job board search", async () => {
    const store = openStore(":memory:");
    const { f } = web({ "https://acme.example/": `<p>Acme</p><a href="https://boards.greenhouse.io/acmehq">Jobs</a>` });
    const { source } = fakeSearch();
    const r = await reachCompany(store, w, kept(store, "Acme", { website: "https://acme.example/" }), { fetch: f, boards: { greenhouse }, searches: { reed: source }, country: "gb", now: T });
    expect(r).toMatchObject({ how: "board", company: { status: "kept", site: "found" }, items: [{ kind: "board", source: "greenhouse", board: "acmehq" }] });
    // Known now, so running it again reads nothing and adds nothing.
    const none = web({});
    const again = await reachCompany(store, w, r.company, { fetch: none.f, boards: { greenhouse }, searches: {}, now: T });
    expect(again.how).toBe("board");
    expect(none.calls).toEqual([]);
    expect(planFor(store, w)!.items).toHaveLength(1);
  });

  test("a board that only shares its name is offered, never added", async () => {
    const store = openStore(":memory:");
    const board = (id: string, company: string, n: number): BoardSource => ({ id, name: id, boardHint: "", parseBoard: (s) => s, fetchBoard: async (b) => ({ source: id, board: b, company: company || b, jobs: Array.from({ length: n }, (_, i) => ad(id, b, i, company)), fetchedAt: at }) });
    const boards = { greenhouse: board("greenhouse", "Acme Labs", 2), workable: board("workable", "", 3), smartrecruiters: board("smartrecruiters", "Someone Else", 1), recruitee: board("recruitee", "Acme Labs", 0) };
    const r = await reachCompany(store, w, kept(store, "Acme Labs"), { fetch: web({}).f, boards, searches: {}, now: T });
    expect(r.how).toBe("none");
    expect(r.maybeBoards).toEqual([{ source: "greenhouse", board: "acmelabs", company: "Acme Labs", jobs: 2 }]);
    expect(planFor(store, w)).toBeUndefined();
  });

  test("the offer is remembered: a no is never asked again, a yes takes the place of searching for its name", async () => {
    const store = openStore(":memory:");
    const board = (id: string): BoardSource => ({ id, name: id, boardHint: "", parseBoard: (s) => s, fetchBoard: async (b) => ({ source: id, board: b, company: "Acme Labs", jobs: [ad(id, b, 1, "Acme Labs")], fetchedAt: at }) });
    const o = { fetch: web({}).f, boards: { greenhouse: board("greenhouse"), workable: board("workable") }, searches: { reed: fakeSearch().source }, country: "gb", now: T };
    await reachCompany(store, w, kept(store, "Acme Labs"), o);
    const entry = () => searchCompany(store, w, "Acme Labs")!;
    expect(entry().reached!.maybeBoards.map((b) => b.source)).toEqual(["greenhouse", "workable"]);

    await settleBoard(store, w, entry(), { source: "greenhouse", board: "acmelabs" }, false, T);
    expect(planFor(store, w)!.items.map((i) => i.kind)).toEqual(["search"]);
    expect((await reachCompany(store, w, entry(), o)).maybeBoards.map((b) => b.source)).toEqual(["workable"]);
    expect(settleBoard(store, w, entry(), { source: "greenhouse", board: "acmelabs" }, true, T)).rejects.toThrow(/isn't a board to ask about/);

    const c = await settleBoard(store, w, entry(), { source: "workable", board: "acmelabs" }, true, T);
    expect(c.reached).toMatchObject({ how: "board", maybeBoards: [] });
    expect(planFor(store, w)!.items).toMatchObject([{ kind: "board", source: "workable", board: "acmelabs", where: "Leeds", companyId: c.companyId }]);
    // Known as its board now, for good.
    expect(await reachCompany(store, w, entry(), { ...o, fetch: web({}).f })).toMatchObject({ how: "board", items: [{ source: "workable" }] });
  });

  test("else a job board searched for its name, near the search's place; the country is asked, never assumed", async () => {
    const store = openStore(":memory:");
    const { source } = fakeSearch();
    const o = { read: false, boards: {}, searches: { reed: source }, now: T };
    const entry = kept(store, "Acme");
    expect(await reachCompany(store, w, entry, o)).toMatchObject({ how: "none", needs: "country", items: [] });
    expect(await reachCompany(store, w, entry, { ...o, country: "fr" })).toMatchObject({ how: "none" });
    expect(await reachCompany(store, w, entry, { ...o, country: "GB" })).toMatchObject({ how: "search", items: [{ kind: "search", source: "reed", words: "Acme", where: "Leeds", country: "gb" }] });
    // The country is known from the plan now, and a new place replaces the old one.
    expect((await reachCompany(store, w, entry, { ...o, where: "York" })).items.map((i) => i.where)).toEqual(["York"]);
    expect((await reachCompany(store, w, entry, o)).items).toHaveLength(1);
    // Its website turns up its own board later: that takes the searches' place.
    updateSearchCompany(store, entry.id, { website: "https://acme.example/" });
    const { f } = web({ "https://acme.example/": `<p>Acme</p><a href="https://boards.greenhouse.io/acmehq">Jobs</a>` });
    await reachCompany(store, w, searchCompany(store, w, "Acme")!, { ...o, read: true, fetch: f, boards: { greenhouse } });
    expect(planFor(store, w)!.items).toMatchObject([{ kind: "board", board: "acmehq" }]);
    // No key, no search.
    expect(await reachCompany(store, { ...w, env: { OJS_ROOT: root } }, kept(store, "Globex"), o)).toMatchObject({ how: "none", items: [] });
  });

  test("a company known only from Adzuna ads is never looked up elsewhere, only searched for by name", async () => {
    const store = openStore(":memory:");
    save(store, [ad("adzuna", "gb", 1, "Acme")]);
    const { f, calls } = web({ "https://acme.example/": "Acme" });
    const reads: string[] = [];
    const spy: BoardSource = { ...greenhouse, fetchBoard: async (b) => (reads.push(b), { source: "greenhouse", board: b, company: "Acme", jobs: [ad("greenhouse", b, 1, "Acme")], fetchedAt: at }) };
    const o = { fetch: f, boards: { greenhouse: spy }, searches: { adzuna: fakeSearch({ id: "adzuna", advertisersOffLimits: true }).source }, country: "gb", now: T };
    const r = await reachCompany(store, w, kept(store, "Acme", { origin: "ads", website: "https://acme.example/" }), o);
    expect([calls, reads, r.how, r.maybeBoards]).toEqual([[], [], "search", []]);
    expect(r.notes.join()).toMatch(/terms/);
    expect(adzuna.advertisersOffLimits).toBe(true);
    // Met on another source too: free to look.
    save(store, [ad("dice", "us", 2, "Acme")]);
    await reachCompany(store, w, searchCompany(store, w, "Acme")!, o);
    expect(calls).toEqual(["https://acme.example/"]);
  });

  test(`at most ${MAX_COMPANY_SEARCHES} searched by name; dropping one makes room and stops looking for it`, async () => {
    const store = openStore(":memory:");
    const o = { read: false, boards: {}, searches: { reed: fakeSearch().source }, country: "gb", now: T };
    addPlanItem(store, w, { kind: "search", source: "reed", words: "warehouse manager", where: "Leeds", country: "gb" }, T);
    for (let i = 0; i < MAX_COMPANY_SEARCHES; i++) expect((await reachCompany(store, w, kept(store, `Firm${i}`), o)).how).toBe("search");
    const last = kept(store, "Acme");
    expect(await reachCompany(store, w, last, o)).toMatchObject({ how: "none", notes: [expect.stringMatching(/drop one/)] });
    expect(dropSearchCompany(store, w, searchCompany(store, w, "Firm0")!.id)).toEqual({ planItemsRemoved: 1 });
    expect((await reachCompany(store, w, last, o)).how).toBe("search");
    expect(planFor(store, w)!.items.filter((i) => i.companyId === undefined)).toHaveLength(1);
  });
});

describe("running the plan for one company", () => {
  const run = (store: Store, source: SearchSource, over = {}) =>
    runPlans(store, [planFor(store, w, T)!], { boardFor: () => undefined, searchFor: () => source, titleQueries: async () => [], toCheck: async () => [], check: { boardFor: () => undefined, detailsFor: () => undefined }, sighting: companySighting, companyPauseMs: 0, now: T, ...over });

  test("its name is searched as a phrase; only its own ads are saved, and doubtful names wait for the person", async () => {
    const store = openStore(":memory:");
    const { source, queries } = fakeSearch({}, () => [ad("reed", "gb", 1, "Acme Ltd"), ad("reed", "gb", 2, "Best Agency"), ad("reed", "gb", 3, "Acme Stores")]);
    await reachCompany(store, w, kept(store, "Acme"), { read: false, boards: {}, searches: { reed: source }, country: "gb", now: T });
    const [r] = await run(store, source);
    expect(queries).toEqual([{ what: "Acme", phrase: true, where: "Leeds", country: "gb" }]);
    expect(r!.items[0]).toMatchObject({ ok: true, label: "Reed (gb): ads by Acme near Leeds", ads: 1, newToSearch: 1, maybe: ["Acme Stores"] });
    expect(planFor(store, w)!.items[0]!.maybe).toEqual(["Acme Stores"]);
    expect((store.db.prepare("SELECT id FROM ads").all() as { id: string }[]).map((a) => a.id)).toEqual(["reed:gb:1"]);
    expect(companiesMet(store, w)).toEqual([]);
    save(store, [ad("greenhouse", "g1", 1, "Globex", "Planner"), ad("lever", "g2", 2, "Globex", "Picker")]);
    expect(companiesMet(store, w)).toEqual([{ name: "Globex", jobs: 2 }]);
    settleNames(store, "Acme", "Acme Stores", "same");
    const [r2] = await run(store, source);
    expect(r2!.items[0]).toMatchObject({ ads: 2 });
    expect(planFor(store, w)!.items[0]!.maybe).toBeUndefined();
  });

  test("a kept company's big board gives only the search's places; nothing left out counts as closed", async () => {
    const store = openStore(":memory:");
    const at2 = (n: number, ...locations: string[]): Job => ({ ...ad("greenhouse", "acmehq", n, "Acme"), locations });
    let when = "2026-12-23T10:00:00.000Z";
    let jobs = [at2(1, "Leeds, England"), at2(2, "3 Locations"), { ...at2(3, "Pune"), remote: true as const }, at2(4), ...Array.from({ length: BIG_BOARD }, (_, i) => at2(10 + i, "Pune, India"))];
    const board: BoardSource = { ...greenhouse, fetchBoard: async () => ({ source: "greenhouse", board: "acmehq", company: "Acme", jobs, fetchedAt: when }) };
    const { f } = web({ "https://acme.example/": `<p>Acme</p><a href="https://boards.greenhouse.io/acmehq">Jobs</a>` });
    // Kim read the whole board before: her jobs elsewhere stay open.
    saveJobs(store, jobs, { seenAt: at, sighting: (j) => companySighting(j, at), search: { person: "kim", search: "all" } });
    const r = await reachCompany(store, w, kept(store, "Acme", { website: "https://acme.example/" }), { fetch: f, boards: { greenhouse }, searches: {}, now: T });
    expect(r.items).toMatchObject([{ board: "acmehq", where: "Leeds" }]);
    const over = { boardFor: () => board };
    expect((await run(store, fakeSearch().source, over))[0]!.items[0]).toMatchObject({ ads: 2, newToSearch: 2, elsewhere: BIG_BOARD, noPlace: 2, closed: 0 });
    expect(planFor(store, w)!.items[0]!.lastCounts).toEqual({ ads: 2, elsewhere: BIG_BOARD, noPlace: 2 });
    // A small board is kept whole, and says what closed.
    when = "2026-12-24T10:00:00.000Z";
    jobs = [at2(1, "Leeds, England"), at2(10, "Pune, India")];
    const small = (await run(store, fakeSearch().source, over))[0]!.items[0]!;
    expect(small).toMatchObject({ ads: 2, closed: BIG_BOARD + 2 });
    expect(small.elsewhere).toBeUndefined();
  });

  test("places are matched on whole words, without accents; a whole country isn't narrowed", () => {
    const js = ["Zürich, Switzerland", "Leedstown", "York", "New York, NY"].map((l, i) => ({ ...ad("x", "y", i, "Acme"), locations: [l] }));
    const at3 = (p: string) => jobsNear(p, js).map((j) => j.locations[0]);
    expect(at3("Zurich; Leeds, UK")).toEqual(["Zürich, Switzerland"]);
    expect(at3("York")).toEqual(["York", "New York, NY"]);
    expect(at3("United Kingdom")).toHaveLength(4);
    expect(at3("UK")).toHaveLength(4);
  });

  test("a refusal is reported as that, not as no jobs", async () => {
    const store = openStore(":memory:");
    const { source } = fakeSearch({ search: async () => { throw new SourceError("Reed says we're asking too often. Try again later."); } });
    await reachCompany(store, w, kept(store, "Acme"), { read: false, boards: {}, searches: { reed: source }, country: "gb", now: T });
    const [r] = await run(store, source);
    expect(r!.items[0]).toMatchObject({ ok: false, error: expect.stringMatching(/too often/) });
    expect(planFor(store, w)!.items[0]).toMatchObject({ lastError: expect.stringMatching(/too often/) });
  });

  test("searches for several companies are spaced out", async () => {
    const store = openStore(":memory:");
    const times: number[] = [];
    const { source } = fakeSearch({}, () => (times.push(performance.now()), []));
    for (const n of ["Acme", "Globex"]) await reachCompany(store, w, kept(store, n), { read: false, boards: {}, searches: { reed: source }, country: "gb", now: T });
    await run(store, source, { companyPauseMs: 60 });
    expect(times[1]! - times[0]!).toBeGreaterThanOrEqual(55);
  });

  test("Adzuna gets a company's name as a phrase, a job title as words", async () => {
    const urls: URL[] = [];
    const f = (async (u: string) => (urls.push(new URL(u)), Response.json({ count: 0, results: [] }))) as unknown as typeof fetch;
    const env = { ADZUNA_APP_ID: "a", ADZUNA_APP_KEY: "b" };
    await adzuna.search({ what: "Acme Stores", phrase: true, country: "nl" }, { env, fetch: f });
    await adzuna.search({ what: "planner", country: "nl" }, { env, fetch: f });
    expect(urls.map((u) => [u.searchParams.get("what_phrase"), u.searchParams.get("what")])).toEqual([["Acme Stores", null], [null, "planner"]]);
  });
});
