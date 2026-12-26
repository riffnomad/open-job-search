import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { addPastedAd, companySighting, fullestAd, giveAdText, hasFullText, isOwnBoard, type Job, type LLMProvider, openStore, pastedText, readPastedAd, roleWithAds, saveJobs, setRoleState, type Store } from "../src/index.ts";

const AD = `Senior Platform Engineer
Globex Ltd
Leeds (hybrid)
£70,000 - £80,000 per year

You'll run the platform forty teams build on. You'll need years of Kubernetes, and to have led a migration before.
Apply by 12 January.`;
const who = { person: "sam", search: "ops" };
const at = "2026-12-20T09:00:00.000Z";
const reed = (o: Partial<Job> = {}): Job => ({ id: "reed:gb:1", source: "reed", board: "gb", company: "Globex", title: "Senior Platform Engineer", locations: ["Leeds"], url: "https://reed.example/1", pay: [], description: "You'll run the platform", partialText: true, ...o });

let store: Store;
beforeEach(() => void (store = openStore(":memory:")));
afterEach(() => store.close());
const found = (job: Job, seenAt = at) => saveJobs(store, [job], { seenAt, sighting: (j) => companySighting(j, seenAt), search: who }).byJob.get(job.id)!.roleId;
const stateOf = (roleId: number) => (store.db.prepare("SELECT state FROM search_roles WHERE role_id = ?").get(roleId) as { state: string }).state;
const best = (roleId: number) => fullestAd(roleWithAds(store, roleId)!.ads, isOwnBoard)!.job;
const says = (answer: object) => ({ id: "fake", generateText: async () => JSON.stringify(answer) }) as unknown as LLMProvider;

describe("an ad they paste", () => {
  test("a link, a title or a whole site isn't an ad", () => {
    expect(() => pastedText(" https://jobs.example/1 ")).toThrow("only a link");
    expect(() => pastedText("Senior Platform Engineer")).toThrow("too short");
    expect(() => pastedText("word ".repeat(10_000))).toThrow("too long");
    expect(pastedText(`\r\n${AD.replace("\n\n", "  \r\n\r\n\r\n\r\n")}\n`)).toBe(AD);
  });

  test("what the AI finds is kept only when it's in the ad's words, and pay only when it's clear", async () => {
    expect(await readPastedAd(says({ title: "Senior Platform Engineer", company: "Globex  Ltd", place: "Leeds (hybrid)", pay: "£70,000 - £80,000 per year" }), AD)).toEqual({ title: "Senior Platform Engineer", company: "Globex Ltd", place: "Leeds (hybrid)", pay: "£70,000 - £80,000 per year" });
    expect(await readPastedAd(says({ title: "Platform Lead", company: "Initech", place: "", pay: "forty teams" }), AD)).toEqual({ title: "", company: "", place: "", pay: "" });
    const linkedin = (pay: string) => readPastedAd(says({ title: "", company: "", place: "", pay }), `${AD}\n${pay}`).then((r) => r.pay);
    expect(await linkedin("£80K/yr - £95K/yr")).toBe("£80K - £95K a year");
    expect(await linkedin("$40/hr")).toBe("$40 an hour");
  });

  test("it's saved whole, with the jobs they chose", () => {
    const r = addPastedAd(store, who, { text: AD, title: "Senior Platform Engineer", company: "Globex Ltd", place: "Leeds", pay: "£70,000 - £80,000 per year" });
    expect(r.already).toBe(false);
    expect(stateOf(r.roleId)).toBe("saved");
    expect(best(r.roleId)).toMatchObject({ source: "self", url: "", locations: ["Leeds"], description: AD, pay: [{ min: 70000, max: 80000, currency: "GBP", period: "year" }] });
    expect(hasFullText(best(r.roleId))).toBe(true);
    // The same one again changes nothing; the same title elsewhere is another ad.
    expect(addPastedAd(store, who, { text: AD, title: "Senior Platform Engineer", company: "Globex Ltd", place: "Leeds" })).toEqual({ roleId: r.roleId, already: true });
    expect(() => addPastedAd(store, who, { text: AD, title: "", company: "Globex" })).toThrow("title and the company");
    expect(() => addPastedAd(store, who, { text: AD, title: "x", company: "y", link: "javascript:alert(1)" })).toThrow("web address");
    expect(() => addPastedAd(store, who, { text: AD, title: "x", company: "y", pay: "good money" })).toThrow("write the pay like");
  });

  test("a job the search had already gets the ad, and one they've applied to stays that", () => {
    const id = found(reed());
    setRoleState(store, { ...who, roleId: id, state: "applied", by: "person" });
    expect(addPastedAd(store, who, { text: AD, title: "Senior Platform Engineer", company: "Globex", place: "Leeds" })).toEqual({ roleId: id, already: true });
    expect(stateOf(id)).toBe("applied");
    expect(best(id).description).toBe(AD);
  });

  test("the whole ad for a job with only its start outlasts the next search", () => {
    const id = found(reed());
    giveAdText(store, id, AD, isOwnBoard);
    expect(best(id)).toMatchObject({ source: "reed", description: AD, textFrom: "person" });
    found(reed(), "2026-12-21T09:00:00.000Z");
    expect(best(id)).toMatchObject({ description: AD, textFrom: "person" });
    expect(hasFullText(best(id))).toBe(true);
    // Pasted the wrong thing: it can be put right. The source's own whole text can't be replaced.
    giveAdText(store, id, `${AD} Again.`, isOwnBoard);
    expect(best(id).description).toEndWith("Again.");
    const { partialText: _, ...whole } = reed({ id: "reed:gb:2", title: "Data Engineer" });
    expect(() => giveAdText(store, found(whole), AD, isOwnBoard)).toThrow("already here");
  });
});
