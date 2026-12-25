import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  agreeFits,
  boardLines,
  boardSays,
  checkFacts,
  checkFit,
  checkNewTitles,
  combine,
  companySighting,
  FactsInput,
  fitPrompt,
  fitState,
  FIT_VERSION,
  type Job,
  judgingTodo,
  type LLMProvider,
  newTitles,
  openStore,
  parseFitYaml,
  Preferences,
  saveJobs,
  type SavedFit,
  setRoleState,
  withBoardPay,
} from "../src/index.ts";

// A made-up company, ad and person.
const AD = "Operations Manager\nBrightwell Foods needs someone to run a chilled site.\nRequirements:\n- Led a team of 10";
const BRIEF = "Shift supervisor, leads a team of 18.";
const facts = checkFacts(FactsInput.parse({ requirements: [{ text: "Led a team", kind: "skill", importance: "must", quote: "Led a team of 10" }] }), { text: AD, title: "Operations Manager" }).facts;
const prefs = (over: Record<string, unknown> = {}) =>
  Preferences.parse({ locations: ["Leeds"], commute: "half an hour", priorities: ["pay", "location"], salary: { min: 38000, target: 42000, currency: "GBP", period: "year" }, ...over });
const job = (over: Partial<Job> = {}): Job => ({ id: "reed:gb:1", source: "reed", board: "gb", company: "Brightwell", title: "Operations Manager", locations: ["Goole"], url: "https://example.com/1", pay: [{ min: 52000, max: 58000, currency: "GBP", period: "year" }], description: AD, ...over });
const board = boardSays([{ job: job() }]);
const answer = (reach?: Record<string, unknown>) => parseFitYaml(JSON.stringify({ requirements: [{ id: "r1", verdict: "strong", profile: "leads a team of 18", why: "leads one now" }], priorities: [{ priority: "location", verdict: "no", quote: "Goole" }], ...(reach ? { reach } : {}) }));
const FAR = { verdict: "no", why: "Goole is about 45 minutes from Leeds" };

describe("the job board's place and pay", () => {
  test("come from the open ads; counts of places aren't places; pay with its period wins", () => {
    const b = boardSays([
      { job: job({ locations: ["Leeds", "3 Locations"], pay: [{ min: 30000, currency: "GBP" }] }) },
      { job: job({ locations: ["leeds; Wakefield"], remote: true, pay: [{ min: 31000, max: 33000, currency: "GBP", period: "year" }] }) },
      { job: job({ locations: ["Hull"] }), closedAt: "2026-12-01" },
    ]);
    expect(b).toEqual({ places: ["Leeds", "Wakefield"], remote: true, pay: { min: 31000, max: 33000, currency: "GBP", period: "year" } });
    expect(boardLines(b)).toEqual(["Place: Leeds; Wakefield; Remote", "Pay: GBP 31,000 to 33,000 a year"]);
    expect(boardSays([{ job: job({ locations: ["Hull"], pay: [] }), closedAt: "2026-12-01" }])).toEqual({ places: ["Hull"] });
  });

  test("the board's pay counts when the ad gives none, never over the ad's own, and never without a period", () => {
    expect(withBoardPay(facts, board).pay).toEqual({ value: { min: 52000, max: 58000, currency: "GBP", period: "year" }, quote: "GBP 52,000 to 58,000 a year", from: "board" });
    const own = { ...facts, pay: { value: { min: 40000, currency: "GBP", period: "year" as const }, quote: "from £40,000" } };
    expect(withBoardPay(own, board)).toBe(own);
    expect(withBoardPay(facts, boardSays([{ job: job({ pay: [{ min: 13.74, currency: "GBP" }] }) }])).pay).toBeUndefined();
    const fit = checkFit(answer(), { facts, adText: AD, brief: BRIEF, preferences: prefs(), board }).fit;
    expect(combine({ facts: withBoardPay(facts, board), fit, preferences: prefs(), fullText: true }).pay.middle).toBe(55000);
  });

  test("the AI is told them, and words quoted from them count", () => {
    const ctx = { title: "Operations Manager", company: "Brightwell", facts, adText: AD, brief: BRIEF, preferences: prefs(), board };
    expect(fitPrompt(ctx)).toContain("Company: Brightwell\nPlace: Goole\nPay: GBP 52,000 to 58,000 a year\n</job>");
    const c = checkFit(answer(), ctx);
    expect(c.fit.priorities.find((p) => p.priority === "location")).toMatchObject({ verdict: "no", quote: "Goole" });
    expect(checkFit(answer(), { ...ctx, board: undefined }).fit.priorities.find((p) => p.priority === "location")!.verdict).toBe("unknown");
  });
});

describe("within reach", () => {
  const p = prefs({ priorities: ["pay"] });
  const check = (reach: Record<string, unknown> | undefined, over: Record<string, unknown> = {}) => checkFit(answer(reach), { facts, adText: AD, brief: BRIEF, preferences: p, board, ...over }).fit;
  const evaluate = (fit: ReturnType<typeof check>) => combine({ facts: withBoardPay(facts, board), fit, preferences: p, fullText: true });

  test("clearly too far holds it at maybe with the reason, and never hides it", () => {
    expect(evaluate(check({ verdict: "yes" })).band).toBe("strong");
    const e = evaluate(check(FAR));
    expect(e).toMatchObject({ band: "maybe", status: "listed", tooFar: { why: FAR.why, places: ["Goole"] } });
    expect(evaluate(check({ verdict: "unclear" })).band).toBe("strong");
    expect(evaluate(check(undefined)).tooFar).toBeUndefined();
  });

  test("a no needs a reason, a place and somewhere to measure from", () => {
    expect(check({ verdict: "no" }).reach!.verdict).toBe("unclear");
    expect(check(FAR, { board: boardSays([{ job: job({ locations: [] }) }]) }).reach!.verdict).toBe("unclear");
    expect(check(FAR, { preferences: prefs({ locations: [], commute: undefined }) }).reach!.verdict).toBe("unclear");
  });

  test("runs that disagree aren't a no", () => {
    expect(agreeFits([check(FAR), check(FAR), check({ verdict: "unclear" })]).reach!.verdict).toBe("unclear");
    expect(agreeFits([check(FAR), check(FAR)]).reach!.verdict).toBe("no");
  });

  test("judged too far, then advertised somewhere new: judged again; one in reach isn't", () => {
    const hashes = { facts: "f", profile: "p", prefs: "w" };
    const saved = (reach: Record<string, unknown>) => ({ hashes, fit: check(reach), version: FIT_VERSION }) as unknown as SavedFit;
    expect(fitState(saved(FAR), { ...hashes, places: ["GOOLE"] }, p).state).toBe("current");
    expect(fitState(saved(FAR), { ...hashes, places: ["Goole", "Leeds"] }, p)).toMatchObject({ state: "stale", why: ["it's now advertised in another place"] });
    expect(fitState(saved({ verdict: "yes" }), { ...hashes, places: ["Goole", "Leeds"] }, p).state).toBe("current");
  });
});

describe("checking new titles before judging", () => {
  let root: string;
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  test("asks once about titles nobody knows; different ones aren't judged, unless they saved one", async () => {
    root = mkdtempSync(join(tmpdir(), "ojs-ranking-"));
    const dir = join(root, "data", "sam", "searches", "ops");
    mkdirSync(dir, { recursive: true });
    const search = (core: string) => writeFileSync(join(dir, "search.yaml"), `name: ops\ntitles:\n  core: [${core}]\n  related: []\n  open: []\n  exclude: []\n`);
    search("Shift Manager");
    const store = openStore(":memory:");
    const w = { env: { OJS_ROOT: root }, person: "sam", search: "ops" };
    const at = "2026-12-01T09:00:00.000Z";
    const jobs = ["Shift Manager", "Payroll Manager", "Office Manager", "Team Manager"].map((title, i) => job({ id: `reed:gb:${i}`, title, company: `Co ${i}` }));
    const ids = jobs.map((j) => saveJobs(store, [j], { seenAt: at, sighting: (x) => companySighting(x, at), search: w }).byJob.get(j.id)!.roleId);
    setRoleState(store, { person: "sam", search: "ops", roleId: ids[2]!, state: "saved", by: "person" });

    let asked = 0;
    const provider: LLMProvider = {
      id: "light",
      kind: "api",
      generateText: async () => { throw new Error("not used"); },
      async generateObjectNative<T>(req: { prompt: string }): Promise<T> {
        asked++;
        const titles = [...req.prompt.matchAll(/^(\d+)\. "(.+)"$/gm)];
        return { results: titles.map((m) => ({ n: Number(m[1]), verdict: m[2] === "Team Manager" ? "related" : "different", why: "x" })) } as T;
      },
    };
    expect((await newTitles(store, w)).sort()).toEqual(["Payroll Manager", "Team Manager"]);
    expect(await checkNewTitles(store, w, () => provider)).toEqual({ checked: 2, different: 1 });
    // The saved one is still judged: their call beats the title's.
    expect((await judgingTodo(store, w)).map((t) => t.title).sort()).toEqual(["Office Manager", "Shift Manager", "Team Manager"]);
    expect(await checkNewTitles(store, w, () => { throw new Error("no AI needed"); })).toEqual({ checked: 0, different: 0 });
    expect(asked).toBe(1);
    store.close();
  });
});
