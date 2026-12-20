import { describe, expect, test } from "bun:test";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  answerOutcomeNudge,
  chanceOfGap,
  checkAdPlan,
  markSent,
  openStore,
  outcomeOf,
  outcomeStats,
  outcomeSuggestions,
  parsePlan,
  pendingSuggestions,
  recordEvent,
  share,
  statsText,
  tracked,
  trackText,
  type Application,
  type Band,
} from "../src/index.ts";

// Synthetic examples. Not real people or companies.
const dir = () => mkdtemp(join(tmpdir(), "ojs-stats-"));
const at = (day: string) => ({ now: new Date(`${day}T12:00:00Z`) });
const NOW = new Date("2026-12-04T12:00:00Z");

let next = 1;
async function app(o: { sent?: string; letter?: boolean; band?: Band; source?: string; warm?: boolean; then?: (d: string) => Promise<unknown> }): Promise<Application> {
  const d = await dir();
  if (o.sent) await markSent(d, { how: "the company's site", versions: { cv: 1, ...(o.letter ? { letter: 1 } : {}) }, at: o.sent });
  await o.then?.(d);
  return { roleId: next++, company: "Northwind Labs", title: "Engineer", dir: d, tracked: await tracked(d), adClosed: false, due: [], ...(o.band ? { band: o.band } : {}), ...(o.source ? { source: o.source } : {}), people: [], warm: !!o.warm };
}
const reply = (day: string) => (d: string) => recordEvent(d, { kind: "reply", at: day }, at(day));

describe("an application's outcome", () => {
  test("any answer counts as heard; silence is counted only once it's old enough", async () => {
    const a = await app({ sent: "2026-11-02", then: (d) => recordEvent(d, { kind: "end", outcome: "rejected", at: "2026-11-09" }, at("2026-11-09")) });
    expect(outcomeOf(a.tracked, "2026-12-04")).toMatchObject({ heardOn: "2026-11-09", counted: true, offer: false, outcome: "rejected" });
    const quiet = await app({ sent: "2026-11-27" });
    expect(outcomeOf(quiet.tracked, "2026-12-04")).toMatchObject({ counted: false });
    expect(outcomeOf(quiet.tracked, "2026-12-11")).toMatchObject({ counted: true });
    expect(outcomeOf((await app({})).tracked, "2026-12-04")).toBeUndefined();
  });

  test("a stage reached, with its type; a plan from the ad isn't an answer", async () => {
    const a = await app({
      sent: "2026-11-02",
      then: async (d) => {
        await recordEvent(d, { kind: "plan", source: "ad", stages: [{ id: "", name: "Screen", type: "screen", quote: "a call" }, { id: "", name: "Panel", type: "interview", quote: "a panel" }] }, at("2026-11-02"));
        expect(outcomeOf(await tracked(d), "2026-12-04")!.heardOn).toBeUndefined();
        await recordEvent(d, { kind: "stage", id: "screen", status: "booked", on: "2026-11-10" }, at("2026-11-06"));
      },
    });
    expect(outcomeOf(a.tracked, "2026-12-04")).toMatchObject({ heardOn: "2026-11-06", stage: true, stageTypes: ["screen"] });
  });
});

describe("the counts", () => {
  test("six applications: counts, not percentages; too new left out; silence is waiting, not a no", async () => {
    const apps = [
      await app({ sent: "2026-10-01", band: "strong", letter: true, then: reply("2026-10-06") }),
      await app({ sent: "2026-10-01", band: "strong", then: reply("2026-10-10") }),
      await app({ sent: "2026-10-01", band: "maybe" }),
      await app({ sent: "2026-10-01", band: "maybe", then: (d) => recordEvent(d, { kind: "offer", at: "2026-10-20" }, at("2026-10-20")) }),
      await app({ sent: "2026-10-01", source: "self" }),
      await app({ sent: "2026-12-01" }),
    ];
    const s = outcomeStats(apps, NOW);
    expect(s).toMatchObject({ sent: 6, tooNew: 1, counted: { sent: 5, heard: 3, offer: 1 }, waiting: 2, percentages: false, medianDaysToReply: 9 });
    expect(s.by.band).toMatchObject({ strong: { sent: 2, heard: 2 }, maybe: { sent: 2, heard: 1 }, "not judged": { sent: 1, heard: 0 } });
    expect(s.by.letter.letter.sent).toBe(1);
    const text = statsText(s).join("\n");
    expect(text).toContain("3 of 5 heard back (a no counts)");
    expect(text).not.toContain("%");
    expect(text).toContain("1 more is too new to tell");
    expect(text).toContain("unknown, not a no");
  });

  test("percentages from 20 up", () => {
    expect(share(3, 7)).toBe("3 of 7");
    expect(share(5, 20)).toBe("5 of 20 (25%)");
  });
});

describe("suggestions", () => {
  const many = async (n: number, o: Parameters<typeof app>[0]) => Promise.all(Array.from({ length: n }, () => app({ sent: "2026-10-01", ...o })));
  const no = (d: string) => recordEvent(d, { kind: "end", outcome: "rejected", at: "2026-10-08" }, at("2026-10-08"));
  const offer = (d: string) => recordEvent(d, { kind: "offer", at: "2026-10-20" }, at("2026-10-20"));

  test("a gap chance would rarely leave is asked about once, then again only after three more", async () => {
    const apps = [...(await many(12, { band: "maybe" })), ...(await many(6, { band: "strong", warm: true, letter: true, then: offer })), ...(await many(6, { band: "good", warm: true, letter: true }))];
    const all = outcomeSuggestions(outcomeStats(apps, NOW));
    const band = all.find((x) => x.id === "band-maybe")!;
    expect(band.says).toBe("none of 12 maybe jobs moved forward, and 6 of 12 strong or good ones did");
    expect(all.map((x) => x.id).sort()).toEqual(["band-maybe", "letter", "way-in"]);

    const store = openStore(join(await dir(), "jobs.db"));
    try {
      answerOutcomeNudge(store, { person: "alex", search: "eng", id: "band-maybe", answer: "kept", based: band.based });
      expect(pendingSuggestions(store, "alex", "eng", all).some((x) => x.id === "band-maybe")).toBe(false);
      expect(pendingSuggestions(store, "alex", "eng", [{ ...band, based: band.based + 3 }])).toHaveLength(1);
      expect(pendingSuggestions(store, "other", "eng", all)).toHaveLength(3);
    } finally {
      store.close();
    }
  });

  test("a gap chance could easily leave isn't asked about", async () => {
    const apps = [...(await many(5, { band: "maybe" })), ...(await many(3, { band: "strong", then: offer })), ...(await many(7, { band: "strong" }))];
    expect(outcomeSuggestions(outcomeStats(apps, NOW))).toEqual([]);
  });

  test("a no isn't moving forward: replies that were all rejections don't make a group look better", async () => {
    const s = outcomeStats([...(await many(12, { band: "maybe" })), ...(await many(12, { band: "strong", then: no }))], NOW);
    expect(s.by.band.strong).toMatchObject({ heard: 12, forward: 0 });
    expect(outcomeSuggestions(s)).toEqual([]);
    expect(statsText(s).join("\n")).toContain("strong: 0 of 12 moved forward, 12 heard back");
  });

  test("the chance of a gap, against worked values", () => {
    const gap = (a: number, x: number, b: number, y: number) => chanceOfGap({ sent: a, forward: x }, { sent: b, forward: y });
    expect(gap(5, 0, 5, 1)).toBeCloseTo(0.5, 6);
    expect(gap(5, 0, 5, 3)).toBeCloseTo(1 / 12, 6);
    expect(gap(10, 0, 10, 5)).toBeCloseTo(252 / 15504, 6);
    expect(gap(10, 5, 10, 0)).toBeCloseTo(1, 6);
    expect(gap(7, 0, 9, 0)).toBe(1);
    expect(gap(2000, 1000, 2000, 1000)).toBeGreaterThan(0.5);
    expect(gap(400, 2, 400, 40)).toBeLessThan(1e-6);
  });

  test("ten with no reply at all: one gentle question, nothing about groups", async () => {
    const apps: Application[] = [];
    for (let i = 0; i < 10; i++) apps.push(await app({ sent: "2026-10-01", band: i < 5 ? "maybe" : "strong" }));
    expect(outcomeSuggestions(outcomeStats(apps, NOW)).map((x) => x.id)).toEqual(["no-replies"]);
  });

  test("too few to say anything", async () => {
    const apps = [await app({ sent: "2026-10-01", band: "maybe" }), await app({ sent: "2026-10-01", band: "strong", then: reply("2026-10-03") })];
    expect(outcomeSuggestions(outcomeStats(apps, NOW))).toEqual([]);
  });
});

describe("the plan from the ad", () => {
  const ad = "About the process: a 30-minute call with our recruiter, then a short take-home exercise, and a final conversation with the founders.";

  test("every stage needs the ad's words; a quote that isn't there is dropped", async () => {
    const r = checkAdPlan(
      parsePlan(`[{name: "Recruiter call", type: screen, quote: "a 30-minute call with our recruiter"}, {name: "Take-home", type: assessment, quote: "a short take-home exercise"}, {name: "Panel", quote: "a panel with the team"}, {name: "Final"}]`),
      ad,
    );
    expect(r.kept.map((s) => s.name)).toEqual(["Recruiter call", "Take-home"]);
    expect(r.dropped).toEqual([
      { name: "Panel", why: "the quote is not in the text" },
      { name: "Final", why: "no quote from the ad" },
    ]);
  });

  test("recorded as from the ad, with its quotes; a stage added later shows as added", async () => {
    const d = await dir();
    await expect(recordEvent(d, { kind: "plan", source: "ad", stages: [{ id: "", name: "Call" }] }, at("2026-11-02"))).rejects.toThrow(/ad's words/);
    await markSent(d, { how: "the company's site", versions: {}, at: "2026-11-01" });
    const p = await recordEvent(d, { kind: "plan", source: "ad", stages: [{ id: "", name: "Recruiter call", type: "screen", quote: "a 30-minute call with our recruiter" }] }, at("2026-11-02"));
    expect(p.tracked.state).toBe("sent"); // the ad's plan isn't news from the company
    const r = await recordEvent(d, { kind: "stage-add", id: "", name: "Panel" }, at("2026-11-03"));
    expect(r.hints).toEqual(["added to the plan the ad gave"]);
    expect(r.tracked).toMatchObject({ planFrom: "ad", stages: [{ name: "Recruiter call", quote: "a 30-minute call with our recruiter" }, { name: "Panel", addedLater: true }] });
    expect(trackText(r.tracked).join("\n")).toContain("as the job ad describes them");
  });
});
