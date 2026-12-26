import { describe, expect, test } from "bun:test";
import { agencyLine, evidencePack, isOwnBoard, type Job, keepReadText, packText, postedByAgency, type Profile, saysClosed } from "../src/index.ts";

const ad = (o: Partial<Job> = {}, closedAt?: string) => ({ job: { id: "adzuna:gb:1", source: "adzuna", board: "gb", company: "Acme", title: "Chef", locations: [], url: "https://jobs.example/1", pay: [], ...o } as Job, ...(closedAt ? { closedAt } : {}) });
const says = (description: string, company = "Acme") => postedByAgency(company, [ad({ description })], isOwnBoard);

describe("who posted it", () => {
  test("the job board's word is certain; the ad's own words, or a name, only likely", () => {
    expect(postedByAgency("Hartwell", [ad({ source: "reed", agency: true })], isOwnBoard)).toEqual({ sure: true, why: "Posted by a recruitment agency, says Reed." });
    expect(says("A great role. Our client is looking for a chef to join their busy kitchen.")).toEqual({ sure: false, why: "Likely posted by a recruitment agency. The ad says: “A great role. Our client is looking for a chef to join their busy kitchen.”" });
    for (const t of ["My client, a law firm, needs a clerk", "We are recruiting on behalf of a hospital", "Hartwell is acting as an Employment Agency", "We're delighted to be partnering with a bakery", "Hartwell is partnering with a leading bakery"]) expect(says(t)).toMatchObject({ sure: false });
    expect(says("", "Hartwell Recruitment Ltd")).toEqual({ sure: false, why: "Likely posted by a recruitment agency, going by its name." });
  });

  test("firms that have clients aren't agencies, nor is an employer that talks about recruiting", () => {
    for (const t of ["We offer our clients the best advice", "You'll manage our client portfolio", "Join our client services team", "a client-facing role", "You'll present on our client's behalf", "We're excited to be recruiting for a Sales Manager", "Work with clients across the UK"]) expect(says(t)).toBeUndefined();
  });

  test("a company's own board settles it; closed ads only count when none is open", () => {
    expect(postedByAgency("Acme", [ad({ agency: true }), ad({ source: "greenhouse" })], isOwnBoard)).toBeUndefined();
    expect(postedByAgency("Acme", [ad({ agency: true }, "2026-12-01"), ad()], isOwnBoard)).toBeUndefined();
    expect(postedByAgency("Acme", [ad({ agency: true }, "2026-12-01")], isOwnBoard)).toMatchObject({ sure: true });
  });

  test("kept when a later search couldn't say", () => {
    expect(keepReadText(ad({ agency: true }).job, ad().job).agency).toBe(true);
    expect(keepReadText(undefined, ad().job).agency).toBeUndefined();
  });

  test("whoever writes about the job is told, and only then", () => {
    const profile = { data: { basics: {}, eligibility: { workAuthorization: [], securityClearance: [], constraints: [] }, languages: [], skills: [], outsideWork: [] }, roles: [], pastLives: [], writingSamples: [] } as unknown as Profile;
    const job = { roleId: 1, title: "Chef", company: "Hartwell" };
    expect(agencyLine(job)).toBe("");
    expect(packText(evidencePack(profile, job))).not.toContain("advertising");
    expect(packText(evidencePack(profile, { ...job, agency: "Posted by a recruitment agency, says Reed." }))).toContain("never of joining or working for Hartwell");
  });
});

describe("ads that say they've closed", () => {
  test("says so, in its own sentence", () => {
    for (const t of ["This job has expired", "Sorry, this position has been filled.", "The vacancy is now closed.", "We are no longer accepting applications for this role.", "Applications are now closed.", "The job you're looking for is no longer available", "This job posting is no longer active."]) expect(saysClosed(`Chef\n${t}\nLeeds`)).toBe(t);
  });
  test("what may happen later doesn't count", () => {
    for (const t of ["Once this vacancy is filled the ad will come down.", "We may close early if the role has been filled.", "Applications close on 5 January.", "Your session has expired.", "If this job is no longer available, see our other roles.", "The role is closed-loop control of motors"]) expect(saysClosed(t)).toBeUndefined();
  });
});
