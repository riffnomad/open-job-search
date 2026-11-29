import { describe, expect, test } from "bun:test";
import { copyFile, mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  adDetailsFor,
  briefHash,
  companySighting,
  fullestAd,
  hasFullText,
  isOwnBoard,
  type Job,
  keepReadText,
  linkedin,
  loadProfile,
  openStore,
  profileBrief,
  readFullAd,
  reed,
  type RoleAd,
  saveJobs,
  workday,
} from "../src/index.ts";
import { parseJobPage } from "../src/jobs/sources/linkedin.ts";

// Made-up companies, ads and person.

/** Answers each URL from a table, and counts what was asked. */
function fakeFetch(answers: Record<string, { status: number; body?: unknown; text?: string }>) {
  const calls: string[] = [];
  const f = (async (input: string | URL | Request) => {
    const url = String(input);
    calls.push(url);
    const a = answers[url] ?? { status: 404 };
    return new Response(a.text ?? (a.body === undefined ? "" : JSON.stringify(a.body)), { status: a.status });
  }) as typeof fetch;
  return { f, calls };
}

const job = (over: Partial<Job>): Job => ({ id: "x:y:1", source: "x", board: "y", company: "Acme", title: "Staff Engineer", locations: [], url: "https://example.com/1", pay: [], ...over });

describe("reading one ad in full", () => {
  test("Reed: the whole ad, the pay period and the closing date; jobId 0 means gone", async () => {
    const ad = job({ id: "reed:gb:57000001", source: "reed", board: "gb", description: "We are hiring a…", partialText: true, pay: [{ min: 50000, max: 60000, currency: "GBP" }] });
    const body = {
      jobId: 57000001,
      jobTitle: "Staff Engineer",
      minimumSalary: 50000,
      maximumSalary: 60000,
      currency: "GBP",
      salaryType: "per annum",
      expirationDate: "01/12/2026",
      contractType: "Permanent",
      fullTime: true,
      partTime: false,
      jobDescription: "<p>We are hiring a <strong>Staff Engineer</strong>.</p><ul><li>Go required</li></ul>",
    };
    const { f, calls } = fakeFetch({ "https://www.reed.co.uk/api/1.0/jobs/57000001": { status: 200, body } });
    const got = await reed.details!(ad, { fetch: f, env: { REED_API_KEY: "k" } });
    expect(calls).toEqual(["https://www.reed.co.uk/api/1.0/jobs/57000001"]);
    expect(got).toMatchObject({ pay: [{ min: 50000, max: 60000, currency: "GBP", period: "year" }], closesAt: "2026-12-01" });
    expect(got!.partialText).toBeUndefined();
    expect(got!.description).toContain("Go required");
    expect(got!.description).toEndWith("Contract type: Permanent\nHours: full time");
    const gone = fakeFetch({ "https://www.reed.co.uk/api/1.0/jobs/57000001": { status: 200, body: { ...body, jobId: 0, jobTitle: null } } });
    expect(await reed.details!(ad, { fetch: gone.f, env: { REED_API_KEY: "k" } })).toBeNull();
    await expect(reed.details!(ad, { fetch: f, env: {} })).rejects.toThrow("Reed needs a free key");
  });

  test("Workday: the ad's own JSON at its path, with every place it's for", async () => {
    const ad = job({ id: "workday:acme/wd5/Careers:Staff-Engineer_R1", source: "workday", board: "acme/wd5/Careers", url: "https://acme.wd5.myworkdayjobs.com/Careers/job/London/Staff-Engineer_R1" });
    const body = { jobPostingInfo: { title: "Staff Engineer", jobDescription: "<p>Build the platform.</p>", location: "London", additionalLocations: ["Leeds"], timeType: "Full time" } };
    const { f, calls } = fakeFetch({ "https://acme.wd5.myworkdayjobs.com/wday/cxs/acme/Careers/job/London/Staff-Engineer_R1": { status: 200, body } });
    const got = await workday.details!(ad, { fetch: f });
    expect(calls).toHaveLength(1);
    expect(got).toMatchObject({ locations: ["London", "Leeds"], description: "Build the platform.\n\nHours: Full time" });
    expect(await workday.details!(ad, { fetch: fakeFetch({}).f })).toBeNull();
  });

  test("LinkedIn: the ad from the job's page, nested markup and all, with its criteria", () => {
    const html = `<section class="show-more-less-html" data-max-lines="5">
      <div class="show-more-less-html__markup show-more-less-html__markup--clamp-after-5
          relative overflow-hidden">
        We build <strong>maps</strong>.<br><br><div>Requirements:</div><ul><li>5+ years of Go</li></ul>
      </div>
      <button>Show more</button></section>
      <ul class="description__job-criteria-list">
        <li class="description__job-criteria-item">
          <h3 class="description__job-criteria-subheader">
            Seniority level
          </h3>
          <span class="description__job-criteria-text description__job-criteria-text--criteria">
            Mid-Senior level
          </span>
        </li></ul>`;
    const page = parseJobPage(html);
    expect(page.closed).toBe(false);
    expect(page.text).toContain("We build maps.");
    expect(page.text).toContain("5+ years of Go");
    expect(page.text).not.toContain("Show more");
    expect(page.text).toEndWith("Seniority level: Mid-Senior level");
    expect(parseJobPage('<figure class="closed-job">No longer accepting applications</figure>')).toEqual({ text: "", closed: true });
  });

  test("LinkedIn's page is read only once it's switched on", () => {
    expect(adDetailsFor("linkedin", [])).toBeUndefined();
    expect(adDetailsFor("linkedin", ["linkedin"])).toBe(linkedin.details!);
    expect(adDetailsFor("reed", [])).toBe(reed.details!);
    expect(adDetailsFor("greenhouse", [])).toBeUndefined();
  });
});

describe("a role's fullest ad", () => {
  const ad = (j: Partial<Job>, closedAt?: string): RoleAd => ({ job: job(j), firstSeen: "2026-11-01", lastSeen: "2026-11-02", ...(closedAt ? { closedAt } : {}) });

  test("whole text first, then the company's own board, then the longest; open ones only", () => {
    const snippet = ad({ id: "reed:gb:1", source: "reed", description: "A long snippet of the ad, longer than the others…", partialText: true });
    const board = ad({ id: "greenhouse:acme:1", source: "greenhouse", description: "Whole ad." });
    const other = ad({ id: "hackernews:x:1", source: "hackernews", description: "Whole ad, longer." });
    expect(fullestAd([snippet, other, board], isOwnBoard)!.job.id).toBe("greenhouse:acme:1");
    expect(fullestAd([snippet, other], isOwnBoard)!.job.id).toBe("hackernews:x:1");
    expect(fullestAd([snippet, ad({ id: "greenhouse:acme:2", source: "greenhouse", description: "Whole." }, "2026-11-03")], isOwnBoard)!.job.id).toBe("reed:gb:1");
    expect(hasFullText(snippet.job)).toBe(false);
  });

  const T1 = "2026-11-01T10:00:00.000Z";
  const reedAd = (over: Partial<Job> = {}) =>
    job({ id: "reed:gb:9", source: "reed", board: "gb", company: "Northwind", title: "Data Engineer", url: "https://www.reed.co.uk/jobs/data-engineer/9", description: "We need a data…", partialText: true, ...over });
  const setUp = (jobs: Job[]) => {
    const store = openStore(":memory:");
    const saved = saveJobs(store, jobs, { seenAt: T1, sighting: (j) => companySighting(j, T1) });
    return { store, roleId: saved.byJob.get(jobs[0]!.id)!.roleId };
  };

  test("reads one ad in full when none has the whole text, saves it, and keeps it when a search sends the snippet again", async () => {
    const { store, roleId } = setUp([reedAd()]);
    let asked = 0;
    const detailsFor = (s: string) => (s === "reed" ? async (j: Job) => (asked++, { ...j, description: "We need a data engineer. Python required.", partialText: undefined }) : undefined);
    const now = new Date("2026-11-02T10:00:00Z");
    const r = await readFullAd(store, roleId, { detailsFor, isOwnBoard, now });
    expect(r).toMatchObject({ full: true, read: { adId: "reed:gb:9", result: "read" } });
    expect(r!.ad!.job.textReadAt).toBe(now.toISOString());
    // Read again: the saved text is used, no second call.
    expect(await readFullAd(store, roleId, { detailsFor, isOwnBoard, now })).toMatchObject({ full: true });
    expect(asked).toBe(1);
    // A later search sends the snippet again: the whole text stays.
    saveJobs(store, [reedAd()], { seenAt: "2026-11-03T10:00:00.000Z", sighting: (j) => companySighting(j, T1) });
    const data = JSON.parse((store.db.prepare("SELECT data FROM ads WHERE id = 'reed:gb:9'").get() as { data: string }).data) as Job;
    expect(data.description).toBe("We need a data engineer. Python required.");
    expect(data.partialText).toBeUndefined();
  });

  test("an ad that's gone is marked closed; a failure isn't asked again for a week", async () => {
    const { store, roleId } = setUp([reedAd()]);
    const gone = await readFullAd(store, roleId, { detailsFor: () => async () => null, isOwnBoard });
    expect(gone).toMatchObject({ full: false, read: { result: "gone" } });
    expect((store.db.prepare("SELECT closed_at FROM ads WHERE id = 'reed:gb:9'").get() as { closed_at: string | null }).closed_at).not.toBeNull();

    const two = setUp([reedAd()]);
    let asked = 0;
    const failing = () => async () => {
      asked++;
      throw new Error("Reed is down");
    };
    const now = new Date("2026-11-02T10:00:00Z");
    expect(await readFullAd(two.store, two.roleId, { detailsFor: failing, isOwnBoard, now })).toMatchObject({ full: false, read: { result: "failed", why: "Reed is down" } });
    expect((await readFullAd(two.store, two.roleId, { detailsFor: failing, isOwnBoard, now }))!.read).toBeUndefined();
    expect(asked).toBe(1);
    const later = new Date("2026-11-10T10:00:00Z");
    await readFullAd(two.store, two.roleId, { detailsFor: failing, isOwnBoard, now: later });
    expect(asked).toBe(2);
  });

  test("keeping read text: only when the fresh copy has less", () => {
    const read = job({ description: "Whole ad.", textReadAt: T1, closesAt: "2026-12-01", pay: [{ min: 1, currency: "GBP", period: "year" }] });
    expect(keepReadText(read, job({ description: "Whole…", partialText: true, pay: [{ min: 1, currency: "GBP" }] }))).toMatchObject({ description: "Whole ad.", closesAt: "2026-12-01", pay: [{ period: "year" }] });
    expect(keepReadText(read, job({ description: "A new whole ad." })).description).toBe("A new whole ad.");
    expect(keepReadText(undefined, job({ description: "x", partialText: true })).partialText).toBe(true);
  });
});

describe("the profile brief", () => {
  const fixtures = join(import.meta.dir, "fixtures");
  async function profileWith(edit: (yaml: string) => string = (y) => y) {
    const dir = await mkdtemp(join(tmpdir(), "ojs-brief-"));
    await mkdir(join(dir, "roles"));
    await writeFile(join(dir, "profile.yaml"), edit(await readFile(join(fixtures, "profile.yaml"), "utf8")));
    await copyFile(join(fixtures, "role-acme.md"), join(dir, "roles", "acme.md"));
    return loadProfile(dir, join(dir, "samples"));
  }
  const NOW = new Date("2026-11-29T12:00:00Z");

  test("experience without name, contact details, dates or career breaks", async () => {
    const brief = profileBrief(await profileWith(), NOW);
    for (const absent of ["Sam", "sam@example.com", "github", "2006", "2008", "Travelling", "2019", "2021", "Probably mentored", "2022 outage"]) expect(brief).not.toContain(absent);
    expect(brief).toContain("Right to work: UK, settled");
    expect(brief).toContain("Education: BTEC, Engineering at Example College");
    expect(brief).toContain("## Senior Software Engineer at Acme Logistics");
    expect(brief).toContain("- Senior Software Engineer: 2 years, ended 3 years ago");
    expect(brief).toContain("- Software Engineer: 2 years, ended 6 years ago");
    expect(brief).toContain("- Problem: planning took 40 minutes per depot every morning.");
  });

  test("another name, a career break or other study years give the same brief", async () => {
    const base = briefHash(profileBrief(await profileWith(), NOW));
    const changes = [
      (y: string) => y.replace("Sam Example", "Aisha Okafor"),
      (y: string) => y.replace("{ start: 2018-01, end: 2018-09, note: Travelling }", "{ start: 2015-01, end: 2017-09, note: Caring for a parent }"),
      (y: string) => y.replace('start: "2006", end: "2008"', 'start: "1986", end: "1988"'),
    ];
    for (const change of changes) expect(briefHash(profileBrief(await profileWith(change), NOW))).toBe(base);
  });
});
