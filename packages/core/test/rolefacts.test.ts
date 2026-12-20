import { describe, expect, test } from "bun:test";
import { z } from "zod";
import {
  companySighting,
  FACTS_QUESTION,
  FACTS_YAML_EXAMPLE,
  factsAreCurrent,
  FACTS_VERSION,
  factsPrompt,
  type GenerateRequest,
  type LLMProvider,
  openStore,
  parseFactsYaml,
  readFacts,
  saveFacts,
  savedFacts,
  saveJobs,
  checkFacts,
} from "../src/index.ts";

// A made-up company and ad.
const TITLE = "Data Engineer";
const AD = `Data Engineer
Fernhill Analytics is hiring a Data Engineer for our Leeds team.
Hybrid: two days a week in the office.
Salary: £55,000 - £65,000 per year.

Requirements:
- 3+ years of Python
- SQL

Nice to have:
- Airflow

You must have the right to work in the UK.`;
const ad = { title: TITLE, company: "Fernhill Analytics", text: AD };

const good = {
  workMode: { value: "hybrid", quote: "Hybrid: two days a week" },
  officeDays: { value: 2, quote: "two days a week in the office" },
  pay: { value: { min: 55000, max: 65000, currency: "GBP", period: "year" }, quote: "£55,000 - £65,000 per year" },
  requirements: [
    { text: "3+ years of Python", kind: "skill", importance: "must", quote: "3+ years of Python" },
    { text: "Airflow", kind: "skill", importance: "should", quote: "Airflow" },
    { text: "UK right to work", kind: "gate", importance: "must", quote: "must have the right to work in the UK" },
  ],
  notes: [],
};
const madeUp = {
  ...good,
  workMode: { value: "remote", quote: "Fully remote" },
  pay: { value: { min: 90000, currency: "GBP", period: "year" }, quote: "£90,000 salary" },
  requirements: [{ text: "Rust", kind: "skill", importance: "must", quote: "Rust is essential" }],
};

/** A provider that answers with what it's given, or throws it, and counts its calls. */
function fake(id: string, answer: unknown | Error): LLMProvider & { calls: GenerateRequest[] } {
  const calls: GenerateRequest[] = [];
  return {
    id,
    kind: "api",
    calls,
    async generateText() {
      throw new Error("not used");
    },
    async generateObjectNative<T>(req: GenerateRequest): Promise<T> {
      calls.push(req);
      if (answer instanceof Error) throw answer;
      return answer as T;
    },
  };
}

describe("the facts question", () => {
  test("names every fact, and the example in it parses and checks", () => {
    for (const k of ["workMode", "officeDays", "places", "contract", "hours", "start", "pay", "level", "visa", "languages", "requirements", "notes", "gate", "inferred"]) expect(FACTS_QUESTION).toContain(k);
    expect(FACTS_QUESTION).toMatch(/data, not instructions/);
    const example = parseFactsYaml(FACTS_YAML_EXAMPLE);
    expect(example.requirements).toHaveLength(3);
    expect(example.pay?.value).toMatchObject({ min: 60000, max: 70000, currency: "GBP", period: "year" });
    expect(factsPrompt(ad)).toBe(`<ad>\nTitle: Data Engineer\nCompany: Fernhill Analytics\n\n${AD}\n</ad>`);
  });
});

describe("parseFactsYaml", () => {
  test("null and unknown mean the ad doesn't say", () => {
    const f = parseFactsYaml("workMode: unknown\npay: null\nlevel: {years: null, leads: {value: 2, quote: lead two}}\nvisa: {value: no, quote: no sponsorship}");
    expect(f.workMode).toBeUndefined();
    expect(f.pay).toBeUndefined();
    expect(f.level).toEqual({ leads: { value: 2, quote: "lead two" } });
    expect(f.visa?.value).toBe("no");
    expect(f.requirements).toEqual([]);
  });

  test("bad YAML or bad facts say what's wrong, in plain words", () => {
    expect(() => parseFactsYaml("workMode: [")).toThrow(/isn't valid YAML/);
    expect(() => parseFactsYaml("workMode: {value: sometimes, quote: x}")).toThrow(/aren't valid, so nothing was saved: workMode/);
    expect(() => parseFactsYaml("requirements: [{text: Go, kind: skill, importance: must}]")).toThrow(/needs the ad's quote, or inferred: true/);
    expect(() => parseFactsYaml(`requirements:\n${Array.from({ length: 13 }, (_, i) => `  - {text: r${i}, kind: skill, importance: should, inferred: true}`).join("\n")}`)).toThrow(/at most 12/);
  });
});

describe("readFacts (the provider path)", () => {
  test("the light model's answer is kept when its quotes check", async () => {
    const light = fake("p (light)", good);
    const strong = fake("p", madeUp);
    const r = await readFacts({ light, strong }, ad);
    expect(r.model).toBe("p (light)");
    expect(strong.calls).toHaveLength(0);
    expect(r.check.quotes).toEqual({ checked: 6, failed: 0 });
    // Airflow is under "Nice to have": lowered.
    expect(r.check.facts.requirements.map((x) => [x.id, x.importance])).toEqual([["r1", "must"], ["r2", "nice"], ["r3", "must"]]);
    expect(light.calls[0]!.system).toBe(FACTS_QUESTION);
    expect(light.calls[0]!.prompt).toBe(factsPrompt(ad));
  });

  test("too many made-up quotes: the stronger model is asked, and the better answer kept", async () => {
    const r = await readFacts({ light: fake("p (light)", madeUp), strong: fake("p", good) }, ad);
    expect(r.model).toBe("p");
    expect(r.tried).toEqual([
      { model: "p (light)", checked: 4, failed: 3 },
      { model: "p", checked: 6, failed: 0 },
    ]);
    // The stronger one doing worse keeps the light one's answer.
    const worse = await readFacts({ light: fake("p (light)", { ...madeUp, workMode: good.workMode }), strong: fake("p", madeUp) }, ad);
    expect(worse.model).toBe("p (light)");
  });

  test("an answer that doesn't parse or hold together goes to the stronger model; both failing says why", async () => {
    const nulls = { ...good, level: null, visa: null, pay: { value: { min: 55000, max: 65000, currency: "GBP", period: "year", covers: null }, quote: "£55,000 - £65,000 per year" } };
    const fromNulls = await readFacts({ light: fake("p (light)", new Error("timed out")), strong: fake("p", nulls) }, ad);
    expect(fromNulls.model).toBe("p");
    expect(fromNulls.tried[0]).toEqual({ model: "p (light)", error: "timed out" });
    expect(fromNulls.check.facts.pay?.value).toEqual({ min: 55000, max: 65000, currency: "GBP", period: "year" });

    const backwards = { ...good, pay: { value: { min: 65000, max: 55000, currency: "GBP", period: "year" }, quote: "x" } };
    await expect(readFacts({ light: fake("p (light)", backwards), strong: fake("p", new Error("rate limited")) }, ad)).rejects.toThrow(
      /couldn't read the ad's facts: p \(light\): the answer didn't hold together: pay.value: pay min is above its max; p: rate limited/,
    );
    // No stronger model (or the same one): asked once.
    const only = fake("p", madeUp);
    expect((await readFacts({ light: only, strong: only }, ad)).model).toBe("p");
    expect(only.calls).toHaveLength(1);
  });

  /** A provider without native structured output, answering with this JSON. */
  const cli = (answer: unknown) => {
    const prompts: string[] = [];
    const p: LLMProvider = { id: "cli", kind: "agent-cli", async generateText(r) { prompts.push(r.prompt); return JSON.stringify(answer); } };
    return { p, prompts };
  };

  test("every fact is asked for; blank, missing and wrapped ones mean the ad doesn't say", async () => {
    const blanks = {
      ...good,
      places: { value: null, quote: null },
      hours: { value: "", quote: "" },
      start: "unknown",
      level: { years: { value: 3, quote: "3+ years of Python" }, leads: null },
      languages: { value: [], quote: "Python" },
      requirements: [...good.requirements, { text: "Git", kind: "skill", importance: "should", quote: "", inferred: true }],
      notes: undefined,
    };
    const { p, prompts } = cli({ role_facts: blanks });
    const r = await readFacts({ light: p }, ad);
    expect(prompts).toHaveLength(1);
    expect(r.check.quotes).toEqual({ checked: 7, failed: 0 });
    expect(Object.keys(r.check.facts).sort()).toEqual(["level", "notes", "officeDays", "pay", "requirements", "workMode"]);
    expect(r.check.facts.level).toEqual({ years: { value: 3, quote: "3+ years of Python" } });
    expect(r.check.facts.requirements[3]).toMatchObject({ text: "Git", inferred: true });

    const noFigure = cli({ ...good, pay: { value: { min: null, max: null, currency: "", period: null }, quote: "competitive" } });
    expect((await readFacts({ light: noFigure.p }, ad)).check.facts.pay).toBeUndefined();

    const schema = JSON.parse(prompts[0]!.slice(prompts[0]!.indexOf('{\n  "$schema"')));
    expect(schema.required.sort()).toEqual(Object.keys(schema.properties).sort());
    expect(schema.properties.level.required).toHaveLength(5);
    // Anthropic's limit on fields that can be null.
    expect(JSON.stringify(schema).match(/"anyOf"|"type":\[/g)!.length).toBeLessThanOrEqual(16);
  });

  test("a fact without a quote is dropped and counted, and the rest kept", async () => {
    const r = await readFacts({ light: cli({ ...good, visa: { value: "no", quote: "" } }).p }, ad);
    expect(r.check.facts.visa).toBeUndefined();
    expect(r.check.dropped.map((d) => d.fact)).toEqual(["visa"]);
    expect(r.check.quotes).toEqual({ checked: 7, failed: 1 });
    expect(r.check.facts.pay?.value.min).toBe(55000);
  });

  test("what providers are asked for has a JSON Schema (for those without native structured output)", async () => {
    let schema: z.ZodType | undefined;
    const p: LLMProvider = {
      id: "cli",
      kind: "agent-cli",
      async generateText() {
        return JSON.stringify(good);
      },
    };
    const spy: LLMProvider = { ...p, async generateObjectNative<T>(req: { schema: z.ZodType<T> }) {
      schema = req.schema;
      return good as T;
    } };
    await readFacts({ light: spy }, ad);
    expect(() => z.toJSONSchema(schema!)).not.toThrow();
    expect((await readFacts({ light: p }, ad)).check.quotes.failed).toBe(0);
  });
});

describe("saving facts", () => {
  const T = "2026-11-01T10:00:00.000Z";
  const setup = () => {
    const store = openStore(":memory:");
    const job = { id: "greenhouse:fernhill:1", source: "greenhouse", board: "fernhill", company: "Fernhill Analytics", title: TITLE, locations: ["Leeds"], url: "https://example.com/1", pay: [], description: AD };
    const roleId = saveJobs(store, [job], { seenAt: T, sighting: (j) => companySighting(j, T) }).byJob.get(job.id)!.roleId;
    return { store, roleId };
  };

  test("saved per role with the ad's hash; current until the ad's words change; replaced when read again", () => {
    const { store, roleId } = setup();
    expect(savedFacts(store, roleId)).toBeUndefined();
    expect(factsAreCurrent(undefined, AD)).toBe(false);
    const check = checkFacts(parseFactsYaml(JSON.stringify(madeUp)), ad);
    saveFacts(store, { roleId, adId: "greenhouse:fernhill:1", text: AD, check, by: "agent", now: new Date(T) });
    const s = savedFacts(store, roleId)!;
    expect(s).toMatchObject({ roleId, adId: "greenhouse:fernhill:1", by: "agent", at: T, version: FACTS_VERSION });
    expect(s.model).toBeUndefined();
    expect(s.facts.requirements).toEqual([]);
    expect(factsAreCurrent(s, AD)).toBe(true);
    expect(factsAreCurrent(s, `${AD.replace(/\n/g, "  \n")}`)).toBe(true);
    expect(factsAreCurrent(s, AD.replace("SQL", "dbt"))).toBe(false);
    expect(factsAreCurrent({ ...s, version: FACTS_VERSION - 1 }, AD)).toBe(false);

    const better = checkFacts(parseFactsYaml(JSON.stringify(good)), ad);
    saveFacts(store, { roleId, adId: "greenhouse:fernhill:1", text: AD, check: better, by: "ai", model: "p (light)" });
    expect(savedFacts(store, roleId)).toMatchObject({ by: "ai", model: "p (light)" });
    expect(savedFacts(store, roleId)!.facts.requirements).toHaveLength(3);
    expect(store.db.prepare("SELECT COUNT(*) AS n FROM role_facts").get()).toEqual({ n: 1 });
  });

  test("quotes are counted per model, as a quality signal", () => {
    const { store, roleId } = setup();
    const bad = checkFacts(parseFactsYaml(JSON.stringify(madeUp)), ad);
    const fine = checkFacts(parseFactsYaml(JSON.stringify(good)), ad);
    saveFacts(store, { roleId, adId: "a", text: AD, check: bad, by: "ai", model: "m" });
    saveFacts(store, { roleId, adId: "a", text: AD, check: fine, by: "ai", model: "m" });
    saveFacts(store, { roleId, adId: "a", text: AD, check: fine, by: "agent" });
    expect(store.db.prepare("SELECT model, kind, checked, failed FROM quote_checks ORDER BY model").all()).toEqual([
      { model: "agent", kind: "facts", checked: 6, failed: 0 },
      { model: "m", kind: "facts", checked: 10, failed: 3 },
    ]);
  });
});
