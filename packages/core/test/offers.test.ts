import { describe, expect, test } from "bun:test";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { addDays, type EvidencePack, type GenerateRequest, type LLMProvider, type OfferDraftContext, offerKnown, type OfferNoteKind, offerNoteNeeds, today, type Tracked, writeOfferNote } from "../src/index.ts";
import {
  applicationDir,
  checkLetter,
  checkNote,
  compareOffers,
  evidencePack,
  howOf,
  offerOut,
  offerValue,
  openOffers,
  parseDraftYaml,
  parseOfferChange,
  parseOfferYaml,
  parseProfileFile,
  Preferences,
  type Profile,
  ProfileData,
  recordEvent,
  RULES,
  staleRules,
  tracked,
  worthRaising,
} from "../src/index.ts";

// Synthetic examples. Not real people or companies.
const at = (day: string) => ({ now: new Date(`${day}T12:00:00Z`) });
const prefs = Preferences.parse({ salary: { min: 60000, target: 65000, ask: 70000 }, priorities: ["flexibility", "pay"] });

const ALPHA = parseOfferYaml(`how: written
base: {amount: 62000}
pension: {percent: 5, on: band}
holiday: {days: 28, bankHolidays: including}
officeDays: {days: 1}
equity: {type: options, units: 4000, companyValue: 40000}`);
const BETA = parseOfferYaml(`how: written
base: {amount: 60000}
pension: {percent: 5, on: full}
holiday: {days: 25, bankHolidays: plus}
officeDays: {days: 3}
probation: {months: 9}`);

describe("what an offer is worth", () => {
  test("pension on the band is worked out on £6,240–£50,270 only; holiday plus bank holidays adds 8 days", () => {
    const a = offerValue(ALPHA);
    const b = offerValue(BETA);
    expect(a.pension).toEqual({ amount: Math.round(((50270 - 6240) * 5) / 100), on: "band" });
    expect(b.pension).toEqual({ amount: 3000, on: "full" });
    expect([a.daysOff, b.daysOff]).toEqual([28, 33]);
    expect(a.total).toBe(62000 + 2202);
    expect(b.total).toBe(63000);
  });

  test("equity never counts towards the minimum: shown as a range from nothing", () => {
    const low = offerOut({ roleId: 1, company: "Alpha Ltd", title: "Engineer", at: "2026-12-01", terms: { ...ALPHA, base: { amount: 55000 } } }, prefs);
    expect(low.value.guaranteed).toBe(55000);
    expect(low.against.find((x) => x.of === "min")).toEqual({ of: "min", number: 60000, diff: -5000 });
    expect(low.value.equity).toMatchObject({ low: 0, companyValue: 40000 });
    expect(low.value.equity!.missing.length).toBeGreaterThan(0);
  });

  test("a target bonus isn't counted, a guaranteed one is; a day rate isn't compared with a yearly salary", () => {
    expect(offerValue(parseOfferYaml("base: {amount: 50000}\nbonus: {percent: 10}")).guaranteed).toBe(50000);
    expect(offerValue(parseOfferYaml("base: {amount: 50000}\nbonus: {amount: 5000, guaranteed: true}")).guaranteed).toBe(55000);
    const day = offerOut({ roleId: 3, company: "Gamma", title: "", at: "2026-12-01", terms: parseOfferYaml("period: day\nbase: {amount: 600}") }, prefs);
    expect(day.against).toEqual([]);
    expect(day.againstNote).toMatch(/not compared/);
  });

  test("unknown fields and a score are refused", () => {
    expect(() => parseOfferYaml("base: {amount: 1}\nscore: 8")).toThrow(/aren't valid/);
  });
});

describe("worth raising", () => {
  test("only told, pension of what, a long probation, a non-compete, a sponsored salary under the threshold, a short deadline", () => {
    const t = parseOfferYaml(`base: {amount: 38000}
pension: {percent: 3}
holiday: {days: 25}
probation: {months: 9}
nonCompete: {months: 6}
visa: {sponsored: true}`);
    const r = worthRaising(t, { at: "2026-12-01", deadline: "2026-12-03" });
    const text = r.map((x) => x.text).join("\n");
    expect(text).toMatch(/only told so far/);
    expect(text).toMatch(/3%, but of what/);
    expect(text).toMatch(/legal minimum for an employer/);
    expect(text).toMatch(/bank holidays are on top or included/);
    expect(text).toMatch(/9 months' probation/);
    expect(text).toMatch(/6-month non-compete/);
    expect(text).toMatch(/Skilled Worker threshold of £41,700/);
    expect(text).toMatch(/2 days to decide is short/);
    expect(r.find((x) => x.term === "probation")!.rule).toMatchObject({ id: "unfair-dismissal", asOf: "2026-12-20" });
  });

  test("every rule has a source and a date, and says so once it's six months old", () => {
    for (const r of RULES) expect(r.source).toMatch(/^https:\/\/www\.gov\.uk\//);
    expect(staleRules("2027-01-01")).toEqual([]);
    expect(staleRules("2027-07-01").length).toBe(RULES.length);
  });
});

describe("an offer letter", () => {
  const LETTER = `Dear Sam,
We are pleased to offer you the role at a salary of £48,500 per annum, starting on 11 January 2027.
We contribute 5% to your pension. You'll have 25 days' holiday plus bank holidays.
Your probation is six months. After it, either side gives three months' notice.
A discretionary bonus of up to 10% may be paid. Options vest over four years with a one-year cliff.
You also get private health cover. This offer is subject to satisfactory references.`;
  const read = (terms: [string, string, Record<string, string>][], other: { text: string; quote: string }[] = []) =>
    checkLetter(LETTER, { currency: "USD", period: "year", terms: terms.map(([term, quote, f]) => ({ term: term as never, quote, fields: Object.entries(f).map(([name, value]) => ({ name, value })) })), other });

  test("terms the letter's words hold up, in writing, with what it leaves open left open", () => {
    const r = read(
      [
        ["base", "a salary of £48,500 per annum", { amount: "48500" }],
        ["pension", "We contribute 5% to your pension", { percent: "5", on: "band" }],
        ["holiday", "25 days' holiday plus bank holidays", { days: "25", bankHolidays: "plus" }],
        ["probation", "Your probation is six months", { months: "6" }],
        ["bonus", "A discretionary bonus of up to 10% may be paid", { percent: "10", guaranteed: "true" }],
        ["equity", "Options vest over four years with a one-year cliff", { type: "options", vestingYears: "4", cliffMonths: "12" }],
        ["start", "starting on 11 January 2027", { on: "2027-01-11" }],
        ["conditions", "This offer is subject to satisfactory references", { conditional: "true", on: "satisfactory references" }],
      ],
      [{ text: "Private health cover", quote: "private health cover" }],
    );
    expect(r.dropped).toEqual([]);
    expect(r.terms).toEqual({
      how: "written", currency: "GBP", period: "year", base: { amount: 48500 }, pension: { percent: 5, on: "unknown" }, holiday: { days: 25, bankHolidays: "plus" }, probation: { months: 6 },
      bonus: { percent: 10, guaranteed: false }, equity: { type: "options", vestingYears: 4, cliffMonths: 12 }, start: { on: "2027-01-11" }, conditions: { conditional: true, on: "satisfactory references" }, other: ["Private health cover"],
    });
    expect(r.quotes.base).toBe("a salary of £48,500 per annum");
  });

  test("made-up words, a number or a day they don't say, and pay by the month are left out", () => {
    const r = read(
      [
        ["nonCompete", "You may not work for a competitor for 6 months", { months: "6" }],
        ["notice", "either side gives three months' notice", { months: "1" }],
        ["start", "starting on 11 January 2027", { on: "2027-01-18" }],
        ["deadline", "starting on 11 January 2027", { on: "2026-01-11" }],
      ],
      [{ text: "£2,000 for training", quote: "private health cover" }],
    );
    expect(r.terms).toEqual({ how: "written", other: [] });
    expect(r.dropped.map((d) => d.term)).toEqual(["nonCompete", "notice", "start", "deadline", "other"]);
    const monthly = checkLetter("You will be paid £3,000 per month.", { currency: "GBP", period: "year", terms: [{ term: "base", quote: "£3,000 per month", fields: [{ name: "amount", value: "3000" }] }], other: [] });
    expect([monthly.terms.base, monthly.dropped[0]!.why]).toEqual([undefined, expect.stringMatching(/by the month/)]);
  });
});

describe("offers compared", () => {
  test("each against their numbers, then trade-offs in the order of their priorities; no score", () => {
    const c = compareOffers(
      [
        { roleId: 1, company: "Alpha Ltd", title: "Engineer", at: "2026-12-01", terms: ALPHA },
        { roleId: 2, company: "Beta plc", title: "Engineer", at: "2026-12-02", terms: BETA },
      ],
      prefs,
    );
    expect(c.tradeOffs.map((t) => t.what)).toEqual(["office days", "days off", "guaranteed pay", "employer pension", "equity (never counted: it may be worth nothing)"]);
    expect(c.tradeOffs[0]!.difference).toBe("Alpha Ltd has 2 fewer office days a week");
    expect(c.tradeOffs[1]!.difference).toBe("Beta plc has 5 more days off a year");
    expect(c.tradeOffs[2]!.difference).toBe("Alpha Ltd pays £2,000 more guaranteed");
    expect(c.tradeOffs[3]!.difference).toBe("Beta plc puts £798 more a year into a pension");
    expect(c.missing).toContainEqual({ roleId: 1, company: "Alpha Ltd", terms: ["probation", "notice"] });
    expect(c.offers[1]!.raise.map((r) => r.term)).toContain("probation");
    expect(JSON.stringify(c)).not.toMatch(/score|winner/i);
  });
});

describe("recording offers", () => {
  test("terms on the offer event; a revised offer changes only the terms given", async () => {
    const d = await mkdtemp(join(tmpdir(), "ojs-offer-"));
    await recordEvent(d, { kind: "offer", terms: parseOfferYaml("base: {amount: 60000}\nholiday: {days: 25, bankHolidays: plus}\ndeadline: 2026-12-10") }, at("2026-12-01"));
    const r = await recordEvent(d, { kind: "offer", terms: parseOfferYaml("base: {amount: 64000, how: written}") }, at("2026-12-04"));
    expect(r.hints).toEqual(["the offer changed: base pay (the rest stay as they were)"]);
    expect(r.tracked.offer).toMatchObject({ at: "2026-12-01", deadline: "2026-12-10", terms: { base: { amount: 64000, how: "written" }, holiday: { days: 25 } }, revisions: [{ at: "2026-12-04", changed: ["base"] }] });
    expect(r.tracked.state).toBe("offer");
  });

  test("new pay in writing doesn't put the other terms in writing; a changed term with no word on it is told", async () => {
    const d = await mkdtemp(join(tmpdir(), "ojs-offer-"));
    await recordEvent(d, { kind: "offer", terms: parseOfferYaml("how: told\nbase: {amount: 60000}\npension: {percent: 5, on: band}") }, at("2026-12-01"));
    const r = await recordEvent(d, { kind: "offer", terms: parseOfferYaml("how: written\nbase: {amount: 62000}") }, at("2026-12-04"));
    const terms = r.tracked.offer!.terms!;
    expect([howOf(terms, "base"), howOf(terms, "pension")]).toEqual(["written", "told"]);
    expect(worthRaising(terms, { at: "2026-12-04" })[0]!.text).toMatch(/only told so far, not written: pension\./);
    const again = await recordEvent(d, { kind: "offer", terms: parseOfferYaml("base: {amount: 63000}") }, at("2026-12-05"));
    expect(howOf(again.tracked.offer!.terms!, "base")).toBe("told");
  });

  test("a term, the other things and the deadline can be taken off", async () => {
    const d = await mkdtemp(join(tmpdir(), "ojs-offer-"));
    await recordEvent(d, { kind: "offer", deadline: "2026-12-10", terms: parseOfferYaml("base: {amount: 60000}\nnonCompete: {months: 6}\nother: [health cover]") }, at("2026-12-01"));
    const { terms, gone } = parseOfferChange("nonCompete: null\nother: null\ndeadline: null");
    expect(gone).toEqual(["nonCompete", "other", "deadline"]);
    const r = await recordEvent(d, { kind: "offer", terms, gone }, at("2026-12-04"));
    expect(r.tracked.offer).toEqual({ at: "2026-12-01", terms: { base: { amount: 60000, how: "told" }, other: [] }, revisions: [{ at: "2026-12-04", changed: ["nonCompete"] }] });
    await expect(recordEvent(d, { kind: "offer", gone: ["pay" as never] }, at("2026-12-05"))).rejects.toThrow(/taken off/);
  });

  test("open offers across every search; an ended one isn't open", async () => {
    const person = await mkdtemp(join(tmpdir(), "ojs-person-"));
    const a = applicationDir(person, "eng", 11, "Alpha Ltd");
    const b = applicationDir(person, "product", 12, "Beta plc");
    await recordEvent(a, { kind: "offer", terms: ALPHA }, at("2026-12-01"));
    await recordEvent(b, { kind: "offer" }, at("2026-12-01"));
    await recordEvent(b, { kind: "end", outcome: "declined" }, at("2026-12-02"));
    const open = await openOffers(person, { store: join(person, "none.db") });
    expect(open.map((o) => [o.roleId, o.search, o.company])).toEqual([[11, "eng", "alpha-ltd"]]);
    expect((await tracked(b)).state).toBe("ended");
  });
});

describe("notes about an offer", () => {
  const profile: Profile = { dir: "/tmp/none", exists: true, data: ProfileData.parse({ basics: { name: "Sam Example" } }), roles: [{ file: "roles/x.md", doc: parseProfileFile("role", "---\nemployer: Northwind Freight\npositions:\n  - { title: Engineer, start: 2019-06 }\n---\n") }], pastLives: [], writingSamples: [] };
  const pack = evidencePack(profile, { roleId: 1, title: "Engineer", company: "Alpha Ltd" });
  const offer = { competing: [], terms: ALPHA, salary: prefs.salary };
  const draft = (y: string) => parseDraftYaml(y);
  const blocks = (y: string, o = offer) => checkNote(draft(y), { pack, offer: o }).findings.filter((f) => f.level === "block").map((f) => f.check);

  test("a counter has one number and a reason", () => {
    expect(blocks(`kind: counter\nreason: market\nlines: [{text: "Thank you for the offer of £62,000. I'd like to ask for £70,000."}]`)).toEqual([]);
    expect(blocks(`kind: counter\nlines: [{text: "I'd like to ask for between £68,000 and £72,000."}]`)).toEqual(["counter", "counter"]);
    expect(blocks(`kind: counter\nreason: scope\nlines: [{text: "Could you do better?"}]`)).toEqual(["counter"]);
  });

  test("another offer only when one is recorded", () => {
    const y = `kind: counter\nreason: competing\nlines: [{text: "I have another offer at £70,000."}]`;
    expect(blocks(y)).toEqual(["other-offer", "other-offer"]);
    expect(blocks(y, { ...offer, competing: [{ company: "Beta plc", title: "Engineer" }] as never })).toEqual([]);
  });

  test("current pay never, unless they choose to share it", () => {
    const o = { ...offer, salary: { ...prefs.salary!, current: { base: 52000 } } };
    expect(blocks(`kind: time\nlines: [{text: "My current salary is £52,000."}]`, o)).toEqual(["current-pay"]);
    expect(blocks(`kind: time\nlines: [{text: "I'm on £52,000 now."}]`, o)).toEqual(["current-pay"]);
    expect(blocks(`kind: time\ncurrentPay: shared\nlines: [{text: "My current salary is £52,000."}]`, o)).toEqual([]);
  });
});

describe("the AI as the writer of a note about an offer", () => {
  const pack = { job: { title: "Shift Lead", company: "Northgate" }, facts: { name: "Robin Vale", roles: [], skills: [], listedSkills: [] }, entries: [], requirements: [], gaps: [], choices: { lang: "en", show: {} }, writingSamples: [] } as unknown as EvidencePack;
  const t = { stages: [], debriefs: [], replies: [], contacts: ["Priya Shah"], notesSent: [], sent: [], events: [], skipped: [], offer: { at: "2026-12-01", deadline: addDays(today(), 3), revisions: [] } } as unknown as Tracked;
  const offer: OfferDraftContext = { competing: [], terms: parseOfferYaml("base: {amount: 45000, how: written}\npension: {percent: 5}\nstart: {on: 2027-02-01}"), salary: { min: 40000, target: 52000, ask: 55000, currency: "GBP", period: "year", current: { base: 39000 } } as never };
  const run = async (kind: OfferNoteKind, given: object, text: string, more: object = {}) => {
    const prompts: string[] = [];
    const ai = { id: "fake", generateText: async (r: GenerateRequest) => (prompts.push(`${r.system}\n${r.prompt}`), JSON.stringify({ lines: [{ text, from: ["made#up"] }], unanswered: [] })) } as unknown as LLMProvider;
    const r = await writeOfferNote(ai, { kind, pack, tracked: t, offer, given, ...more, check: async (d) => checkNote(d, { pack, known: [...offerKnown(offer), ...Object.values(d.given ?? {}).map(String)], offer }) });
    return { ...r, prompts };
  };

  test("it never sees their own numbers, what they earn, or anyone's name", async () => {
    const r = await run("counter", { number: 50000, told: "similar jobs pay £49,500", to: "Priya Shah" }, "Similar jobs pay £49,500, so I'd like to ask for £50,000.", { reason: "market" });
    expect(r.prompts).toHaveLength(1);
    expect(r.prompts[0]).toContain("£50,000 a year");
    expect(r.prompts[0]).not.toMatch(/40,?000|52,?000|55,?000|39,?000|Robin|Vale|Priya|Shah/);
    expect([r.check.blocked, r.draft.reason, r.draft.lines[0]!.from]).toEqual([false, "market", []]);
  });

  test("a figure they didn't choose, or a day left out, goes back once and is shown if it stays", async () => {
    const other = await run("counter", { number: 50000, told: "the job is bigger than the ad" }, "I'd like to ask for £50,000, or at least £48,000.", { reason: "scope" });
    expect([other.redone, other.prompts.length, other.check.blocked]).toEqual([true, 2, true]);
    const none = await run("counter", { number: 50000, told: "the job is bigger than the ad" }, "I'd like to ask for £53,000.", { reason: "scope" });
    expect(none.check.findings.map((f) => f.message).join()).toContain("doesn't ask for the £50,000");
    const on = addDays(today(), 9);
    expect((await run("extend", { on }, "Could I have a little longer?")).check.findings.map((f) => f.message).join()).toContain("doesn't give the day");
  });

  test("what's missing is said; their own employer isn't told about the new job", async () => {
    const needs = (kind: OfferNoteKind, given: object, reason?: "competing") => offerNoteNeeds({ kind, given, offer, tracked: t, ...(reason ? { reason } : {}) });
    expect(needs("extend", { on: addDays(today(), 2) })).toContain("after the one they gave");
    expect(needs("time", { on: addDays(today(), -1) })).toContain("hasn't passed");
    expect(needs("counter", { number: 50000 }, "competing")).toContain("record the other offer");
    expect(needs("terms", {})).toContain("what you want to ask about");
    expect([needs("accept", {}), needs("decline", {}), needs("written", {})]).toEqual([undefined, undefined, undefined]);
    const r = await run("counter-offer", { staying: false }, "Thank you, but I've decided to leave.");
    expect(r.prompts[0]).toContain("to leave");
    expect(r.prompts[0]).not.toMatch(/Northgate|Shift Lead|45,?000/);
  });
});
