import { describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { addToForm, applyLink, findBrowser, findForm, formChecklist, formFacts, formFromHtml, type FormQuestion, formUrl, givenForm, greenhouseJob, type Job, type LLMProvider, parseFormYaml, type Profile, ProfileData, readForm, readFormText, readLooked, saveForm, saveLooked } from "../src/index.ts";

// Synthetic examples. Not real people or companies.
const job = (o: Partial<Job>): { job: Job; closedAt?: string } => ({ job: { id: "lever:acme:1", source: "lever", board: "acme", company: "Acme", title: "Engineer", locations: [], url: "https://jobs.lever.co/acme/1", pay: [], ...o } });

/** Answers by address; anything else is a 404. Records what was asked for. */
function site(pages: Record<string, string | object | { status: number; to?: string }>) {
  const asked: string[] = [];
  const f = (async (u: string | URL | Request) => {
    const url = String(u);
    asked.push(url);
    const p = pages[url];
    if (p === undefined) return new Response("", { status: 404 });
    if (typeof p === "string") return new Response(p);
    if ("status" in p) return new Response(null, { status: p.status as number, headers: "to" in p ? { location: p.to as string } : {} });
    return Response.json(p);
  }) as typeof fetch;
  return { fetch: f, asked };
}

const FORM = `<html><body><form action="/search"><input name="q" aria-label="Search"></form>
<form id="application-form" method="POST"><ul>
<li><label><div>Resume/CV <span>✱</span></div><div><a href="#"><span>ATTACH RESUME/CV</span><input type="file" name="resume"></a></div></label></li>
<li><label><div>Full name<span>✱</span></div><input type="text" name="name" required></label></li>
<li><label for="em">Email<sup>*</sup><span>Required</span></label><input id="em" type="email" name="email"></li>
<li><div>Are you eligible to work in the UK?</div><ul><li><label><input type="radio" name="c[0]" value="Yes"><span>Yes</span></label></li><li><label><input type="radio" name="c[0]" value="No"><span>No</span></label></li></ul></li>
<li><fieldset><legend>Which have you used?</legend><input type="checkbox" id="a" name="t[]"><label for="a">Forklift</label><input type="checkbox" id="b" name="t[]"><label for="b">Scanner &amp; gun</label></fieldset></li>
<li><label for="s">How did you hear about us?</label><select id="s" name="s"><option value="">Choose…<option value="1">A friend<option value="2">An ad</select></li>
<li><label for="w">Why us?</label><textarea id="w" name="w" maxlength="900"></textarea></li>
<li><input type="checkbox" id="p" name="p" required><label for="p">I have read the privacy policy</label></li>
<input type="hidden" name="token" value="x"></ul><button type="submit">Submit</button></form></body></html>`;

describe("a form's page", () => {
  test("each control with its question, options, limit and whether it's required", () => {
    const f = formFromHtml(FORM)!;
    expect(f.whole).toBe(true);
    expect(f.questions).toEqual([
      { id: "q1", label: "Resume/CV", type: "file", required: true },
      { id: "q2", label: "Full name", type: "text", required: true },
      { id: "q3", label: "Email", type: "text", required: true },
      { id: "q4", label: "Are you eligible to work in the UK?", type: "choice", options: ["Yes", "No"] },
      { id: "q5", label: "Which have you used?", type: "choices", options: ["Forklift", "Scanner & gun"] },
      { id: "q6", label: "How did you hear about us?", type: "choice", options: ["A friend", "An ad"] },
      { id: "q7", label: "Why us?", type: "long", limit: 900 },
      { id: "q8", label: "I have read the privacy policy", type: "tick", required: true },
    ]);
  });

  test("a sign-in, a newsletter box and an empty shell aren't application forms", () => {
    expect(formFromHtml(`<form><label>Name<input name="n"></label><label>Email<input type="email" name="e"></label><label>Password<input type="password" name="p"></label></form>`)).toBeUndefined();
    expect(formFromHtml(`<form><label>Email<input type="email" name="e"></label></form>`)).toBeUndefined();
    expect(formFromHtml(`<div id="root"></div><script>var x = "<form>";</script>`)).toBeUndefined();
  });

  test("more steps after this one: not whole", () => {
    expect(formFromHtml(FORM.replace('<button type="submit">Submit</button>', "<button>Next</button>"))!.whole).toBe(false);
    expect(formFromHtml(FORM.replace("<ul>", "<p>Step 1 of 3</p><ul>"))!.whole).toBe(false);
  });

  test("a form built by JavaScript: no form tag, buttons for yes and no, required in a class", () => {
    const f = formFromHtml(`<div><h3>Autofill from resume</h3><input type="file"></div>
<div><label for="_n">Name</label><input id="_n" name="_n" type="text" required=""></div><div><label for="_e">Email</label><input id="_e" name="_e" type="email"></div>
<div><label class="_heading_1 _required_1" for="_l">Where will you work from?</label><div><p>City and country.</p></div><div><input role="combobox"></div></div>
<div><label class="_required_1" for="v1">Do you need a visa?</label><div><button aria-pressed="false">Yes</button><button aria-pressed="false">No</button><input type="checkbox" name="v1"></div></div>
<fieldset><label for="g1">Which do you identify with?</label><input type="checkbox" id="x1" name="One"><label for="x1">One</label><input type="checkbox" id="x2" name="Other"><label for="x2">Other</label></fieldset>
<fieldset><label for="g2">Which shifts suit you?</label><input type="checkbox" id="y1" name="Days"><label for="y1">Days</label><input type="checkbox" id="y2" name="Other"><label for="y2">Other</label></fieldset>
<button>Submit Application</button><textarea name="g-recaptcha-response"></textarea>`)!;
    expect(f.questions.map(({ id: _, ...q }) => q)).toEqual([
      { label: "Name", type: "text", required: true },
      { label: "Email", type: "text" },
      { label: "Where will you work from?", type: "text", required: true },
      { label: "Do you need a visa?", type: "choice", options: ["Yes", "No"], required: true },
      { label: "Which do you identify with?", type: "choices", options: ["One", "Other"] },
      { label: "Which shifts suit you?", type: "choices", options: ["Days", "Other"] },
    ]);
  });

  test("its Apply link, on the same site only", () => {
    expect(applyLink(`<a href="/about">About</a><a href="/jobs/1/apply">Apply now</a>`, "https://x.example/jobs/1")).toBe("https://x.example/jobs/1/apply");
    expect(applyLink(`<a href="/jobs/1/apply"><button>Apply for this job</button></a>`, "https://x.example/jobs/1")).toBe("https://x.example/jobs/1/apply");
    expect(applyLink(`<a href="https://other.example/a">Apply now</a>`, "https://x.example/jobs/1")).toBeUndefined();
  });
});

const GH = {
  absolute_url: "https://job-boards.greenhouse.io/acme/jobs/7",
  questions: [
    { label: "First Name", required: true, fields: [{ name: "first_name", type: "input_text", values: [] }] },
    { label: "Cover Letter", required: false, fields: [{ name: "cl", type: "input_file", values: [] }, { name: "cl_text", type: "textarea", values: [] }] },
    { label: "Do you need a visa?", required: true, description: "<p>For the UK</p>", fields: [{ name: "q", type: "multi_value_single_select", values: [{ label: "Yes", value: 1 }, { label: "No", value: 0 }] }] },
  ],
  location_questions: [{ label: "Latitude", required: true, fields: [{ name: "latitude", type: "input_hidden", values: [] }] }],
  demographic_questions: { questions: [{ label: "I identify as", required: true, type: "multi_value_single_select", answer_options: [{ label: "I don't wish to answer" }] }] },
};
const GH_URL = "https://boards-api.greenhouse.io/v1/boards/acme/jobs/7?questions=true";

describe("finding the form", () => {
  test("Greenhouse: from its API, nothing else asked", async () => {
    const s = site({ [GH_URL]: GH });
    const r = await findForm([job({}), job({ id: "greenhouse:acme:7", source: "greenhouse" })], s);
    expect(s.asked).toEqual([GH_URL]);
    expect(r.form).toMatchObject({ from: "api", whole: true });
    expect(r.form!.questions.map((q) => [q.label, q.type, q.voluntary ?? false])).toEqual([["First Name", "text", false], ["Cover Letter", "file", false], ["Do you need a visa?", "choice", false], ["I identify as", "choice", true]]);
    expect(r.form!.questions[2]).toMatchObject({ help: "For the UK", options: ["Yes", "No"], required: true });
  });

  test("a link to a Greenhouse job counts, wherever the ad came from", () => {
    expect(greenhouseJob({ id: "reed:gb:1", url: "https://job-boards.eu.greenhouse.io/Acme/jobs/7?x=1" })).toEqual({ board: "acme", job: "7" });
    expect(greenhouseJob({ id: "reed:gb:1", url: "https://greenhouse.io.example/acme/jobs/7" })).toBeUndefined();
  });

  test("the hiring system's own address for the form; an Apply link elsewhere", async () => {
    expect((await findForm([job({})], site({ "https://jobs.lever.co/acme/1/apply": FORM }))).form).toMatchObject({ from: "page", url: "https://jobs.lever.co/acme/1/apply" });
    const s = site({ "https://careers.example/1": `<a href="/1/form">Apply</a>`, "https://careers.example/1/form": FORM });
    expect((await findForm([job({ source: "adzuna", id: "adzuna:gb:1", url: "https://careers.example/1" })], s)).form!.url).toBe("https://careers.example/1/form");
  });

  test("nothing to read: says why, and asks once", async () => {
    const shell = site({ "https://jobs.lever.co/acme/1/apply": "<div id=root></div>" });
    expect((await findForm([job({})], shell)).tried).toMatchObject([{ step: "page", found: false, why: expect.stringContaining("needs a browser") }]);
    const refused = site({ "https://jobs.lever.co/acme/1/apply": { status: 403 } });
    const r = await findForm([job({})], refused);
    expect(r.form).toBeUndefined();
    expect(r.tried[0]!.why).toMatch(/turned us away/);
    expect(refused.asked).toHaveLength(1);
  });

  test("says what's gone: the ad, its Apply link, or only the form's usual address", async () => {
    const ad = "https://careers.example/1";
    const at = (url: string) => [job({ source: "adzuna", id: "adzuna:gb:1", url })];
    const render = async () => { throw new Error("not asked"); };
    const link = `<h1>Engineer</h1><a href="/1/form">Apply</a>`;

    expect((await findForm(at(ad), site({}))).tried).toMatchObject([{ gone: true, why: "the ad's page is gone, so the job may have closed" }]);
    const dead = (await findForm(at(ad), { ...site({ [ad]: link }), render })).tried[0]!;
    expect(dead).toMatchObject({ url: `${ad}/form`, why: "the ad still opens, but its Apply link didn't work" });
    expect(dead.gone).toBeUndefined();
    const refused = (await findForm(at(ad), { ...site({ [ad]: link, [`${ad}/form`]: { status: 403 } }), render })).tried[0]!;
    expect(refused.why).toMatch(/^the ad still opens, but its Apply link didn't work: .*turned us away/);

    // The hiring system's usual address fails: the ad decides, and may lead to the form another way.
    const lever = "https://jobs.lever.co/acme/1";
    const both = site({});
    expect((await findForm([job({})], both)).tried[0]).toMatchObject({ gone: true });
    expect(both.asked).toEqual([`${lever}/apply`, lever]);
    expect((await findForm([job({})], site({ [lever]: "<h1>Engineer</h1>" }))).tried[0]!.why).toBe("the ad still opens, but its form isn't where this hiring system usually keeps it");
    expect((await findForm([job({})], site({ [lever]: `<a href="/acme/1/start">Apply</a>`, [`${lever}/start`]: FORM }))).form!.url).toBe(`${lever}/start`);
  });

  test("a page that opens but says the job is over, or has left it for the company's list, counts as gone", async () => {
    const ad = "https://careers.example/jobs/123-chef";
    const at = (url: string, source = "adzuna") => [job({ source, id: `${source}:gb:1`, url })];
    const says = (html: string) => findForm(at(ad), site({ [ad]: html })).then((r) => r.tried[0]!);

    expect(await says("<h1>Chef</h1><p>Sorry, this job has expired.</p>")).toMatchObject({ gone: true, why: "the ad's page says it has closed: “Sorry, this job has expired.”" });
    expect((await says("<h1>Chef</h1><p>Once this job is filled, we'll take the ad down.</p>")).gone).toBeUndefined();
    // Words in a script are for when they're needed, not said to anyone.
    expect((await says(`<h1>Chef</h1><script>const t = "This job has expired"</script>`)).gone).toBeUndefined();
    // Drawn by JavaScript: read once a browser has loaded it.
    const render = async () => "<p>The page you are looking for doesn't exist.</p>";
    expect((await findForm(at(ad), { ...site({ [ad]: "<div id=root></div>" }), render })).tried).toMatchObject([{ gone: true }]);
    // A working form beats what the page says elsewhere.
    expect((await findForm(at(ad), site({ [ad]: `<p>This job has expired</p>${FORM}` }))).form).toBeDefined();
    // Reed's answer for an expired ad.
    expect((await findForm(at(ad), site({ [ad]: { status: 410 } }))).tried).toMatchObject([{ gone: true, why: "the ad's page is gone, so the job may have closed" }]);

    const moves = (from: string, to: string, page: string) => {
      const f = (async (u: string) => (u === from ? new Response(null, { status: 302, headers: { location: to } }) : new Response(page, { headers: { "content-type": "text/html" } }))) as unknown as typeof fetch;
      return findForm(at(from), { fetch: f });
    };
    expect((await moves("https://apply.workable.com/acme/j/0A1B2C/", "/acme/?not_found=true", "<h1>Jobs</h1>")).tried).toMatchObject([{ gone: true, why: expect.stringContaining("list of jobs") }]);
    // Only the title dropped from the address: still the ad.
    expect((await moves("https://careers.example/jobs/123/chef", "/jobs/123", FORM)).form).toBeDefined();

    // Greenhouse says it's gone: its page isn't asked.
    const gh = site({});
    expect((await findForm([job({ id: "greenhouse:acme:7", source: "greenhouse", url: "https://job-boards.greenhouse.io/acme/jobs/7" })], gh)).tried).toEqual([{ step: "api", found: false, gone: true, why: "Greenhouse no longer lists this job" }]);
    expect(gh.asked).toHaveLength(1);
  });

  test("what went wrong is kept until there's a form", async () => {
    const dir = await mkdtemp(join(tmpdir(), "ojs-form-"));
    expect(await readLooked(dir)).toBeUndefined();
    await saveLooked(dir, [{ step: "page", found: false, gone: true, why: "the ad's page is gone" }], new Date("2026-12-26T10:00:00Z"));
    expect(await readLooked(dir)).toEqual({ at: "2026-12-26T10:00:00.000Z", why: ["the ad's page is gone"], gone: true });
    await saveForm(dir, givenForm([{ label: "Email", type: "text" }], "pasted").form);
    expect(await readLooked(dir)).toBeUndefined();
    await rm(dir, { recursive: true });
  });

  test("a browser loads the page only when it answered without a form", async () => {
    const url = "https://jobs.lever.co/acme/1/apply";
    const loaded: string[] = [];
    const render = async (u: string) => (loaded.push(u), FORM);
    expect((await findForm([job({})], { ...site({ [url]: FORM }), render })).tried[0]!.browser).toBeUndefined();
    expect((await findForm([job({})], { ...site({ [url]: { status: 403 } }), render })).form).toBeUndefined();
    expect(loaded).toEqual([]);
    const r = await findForm([job({})], { ...site({ [url]: "<div id=root></div>" }), render });
    expect(loaded).toEqual([url]);
    expect(r).toMatchObject({ form: { from: "page", url }, tried: [{ found: true, browser: true }] });
    // A page that renders as the ad alone: its Apply link is followed, once.
    const ad = "https://careers.example/1";
    const pages: Record<string, string> = { [ad]: `<a href="/1/form"><button>Apply</button></a>`, [`${ad}/form`]: FORM };
    const hop = await findForm([job({ id: "adzuna:gb:1", source: "adzuna", url: ad })], { ...site({ [ad]: "<div id=root></div>" }), render: async (u) => pages[u]! });
    expect(hop.form!.url).toBe(`${ad}/form`);
    const broken = await findForm([job({})], { ...site({ [url]: "<div id=root></div>" }), render: async () => { throw new Error("the browser couldn't load the page"); } });
    expect(broken).toMatchObject({ tried: [{ found: false, why: "the browser couldn't load the page" }] });
  });

  test("finds the browser that's installed", () => {
    const edge = "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge";
    expect(findBrowser({}, "darwin", (p) => p === edge)).toBe(edge);
    expect(findBrowser({ PROGRAMFILES: "C:\\Program Files" }, "win32", (p) => p.endsWith("chrome.exe"))).toBe("C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe");
    expect(findBrowser({ PATH: "" }, "linux", () => false)).toBeUndefined();
  });

  test("LinkedIn, Indeed and addresses on this computer or network are never fetched, even through a redirect", async () => {
    for (const url of ["https://www.linkedin.com/jobs/view/1", "https://uk.indeed.com/viewjob?jk=1", "http://localhost:3000/x", "http://127.0.0.1/x", "http://2130706433/", "http://[::1]/x", "http://router.local/", "file:///etc/passwd"]) expect(formUrl({ source: "x", url })).toBeUndefined();
    const s = site({ "https://jobs.lever.co/acme/1/apply": { status: 302, to: "http://127.0.0.1:8080/admin" } });
    const r = await findForm([job({})], s);
    expect(s.asked).toEqual(["https://jobs.lever.co/acme/1/apply"]);
    expect(r.tried[0]).toMatchObject({ found: false, why: expect.stringContaining("doesn't read") });
  });
});

describe("a form the person gives", () => {
  const TEXT = "Full name *\nDo you drive?\nYes   No\nWhy us? (500 characters)";

  test("questions and options that aren't in its text are left out", () => {
    const g = givenForm(parseFormYaml('- {label: "Full name", type: text, required: true}\n- {label: "Do you drive?", type: choice, options: ["Yes", "Sometimes"]}\n- {label: "Expected salary", type: text}'), "print", { text: TEXT });
    expect(g.dropped).toEqual(["Expected salary"]);
    expect(g.form.questions).toEqual([{ id: "q1", label: "Full name", type: "text", required: true }, { id: "q2", label: "Do you drive?", type: "choice", options: ["Yes"] }]);
    expect(() => givenForm([{ label: "Made up", type: "text" }], "pasted", { text: TEXT })).toThrow(/nothing was saved/);
  });

  test("read by the configured AI, with the same check", async () => {
    const none = { required: null, options: null, limit: null, voluntary: null };
    const ai: LLMProvider = { id: "fake", kind: "api", generateText: async () => JSON.stringify({ questions: [{ ...none, label: "Why us?", type: "long", limit: 500 }, { ...none, label: "Notice period", type: "text" }] }) };
    const g = await readFormText(ai, TEXT, "pasted");
    expect(g.form.questions).toEqual([{ id: "q1", label: "Why us?", type: "long", limit: 500 }]);
    expect(g.dropped).toEqual(["Notice period"]);
  });

  test("added to the questions kept already, then kept beside the application", async () => {
    const first = { ...givenForm([{ label: "Email", type: "text" }], "pasted").form, from: "page" as const, whole: false };
    const both = addToForm(first, givenForm([{ label: "email", type: "text" }, { label: "Why us?", type: "long" }], "screenshots").form);
    expect(both.questions.map((q) => `${q.id} ${q.label}`)).toEqual(["q1 Email", "q2 Why us?"]);
    expect(both.whole).toBe(true);
    const dir = await mkdtemp(join(tmpdir(), "ojs-form-"));
    expect(await readForm(dir)).toBeUndefined();
    await saveForm(dir, both);
    expect(await readForm(dir)).toEqual(both);
    await rm(dir, { recursive: true });
  });
});

describe("the checklist", () => {
  const profile = (data: object): Profile => ({ data: ProfileData.parse(data), roles: [], pastLives: [] }) as unknown as Profile;
  const P = profile({
    basics: { name: "Ada Example", email: "ada@example.com", links: [{ label: "LinkedIn", url: "https://www.linkedin.com/in/ada-example" }] },
    eligibility: { workAuthorization: [{ country: "United Kingdom", status: "citizen" }], noticePeriod: "1 month" },
  });
  const sort = (label: string, type: FormQuestion["type"] = "text", more: Partial<FormQuestion> = {}, p = P) =>
    formChecklist({ from: "page", at: "", whole: true, questions: [{ id: "q1", label, type, ...more }] }, p).items[0]!;

  test("facts in the profile are ready; missing ones are asked", () => {
    expect(sort("First Name")).toMatchObject({ group: "ready", answer: "Ada" });
    expect(sort("Email")).toMatchObject({ group: "ready", answer: "ada@example.com" });
    expect(sort("LinkedIn Profile")).toMatchObject({ group: "ready", answer: "https://www.linkedin.com/in/ada-example" });
    expect(sort("What is your notice period?")).toMatchObject({ group: "ready", answer: "1 month" });
    expect(sort("Phone")).toMatchObject({ group: "you", note: "your phone number isn't in the profile" });
  });

  test("a name of three words isn't split for them", () => {
    expect(sort("Last name", "text", {}, profile({ basics: { name: "Ana Maria Example" } }))).toMatchObject({ group: "you", answer: "Ana Maria Example" });
  });

  test("right to work is ready only for a country the profile settles", () => {
    expect(sort("Do you need sponsorship to work in the UK?", "choice")).toMatchObject({ group: "ready", answer: "Right to work in United Kingdom: Yes" });
    expect(sort("Are you authorized to work in the United States?", "choice").group).toBe("you");
    expect(sort("Will you need sponsorship to work with us?", "choice").group).toBe("you");
  });

  test("on a visa, whether they need sponsoring is never answered for them", () => {
    const p = profile({ eligibility: { workAuthorization: [{ country: "UK", status: "visa", visaType: "Skilled Worker" }], constraints: [], securityClearance: [] } });
    for (const q of ["Do you need sponsorship to work in the UK?", "Do you have the right to work in the UK?"]) {
      const i = sort(q, "choice", {}, p);
      expect(i).toMatchObject({ group: "you", answer: "Right to work in UK: On a Skilled Worker visa" });
      expect(i.note).toMatch(/new one would have to sponsor you/);
    }
    expect(formFacts(p).find((f) => f.question === "Needs visa sponsorship")!.answer).toMatch(/^UK: depends on the visa/);
  });

  test("consent, equal-opportunity and pay questions are theirs, with no answer suggested", () => {
    for (const i of [sort("Gender", "choice"), sort("Disability status", "choice"), sort("I agree to the privacy policy", "tick"), sort("AI guidelines", "choices", { options: ["Acknowledge/Confirm"] }), sort("What is your current salary?"), sort("Salary expectations"), sort("I identify as", "choice", { voluntary: true })]) {
      expect(i.group).toBe("you");
      expect(i.answer).toBeUndefined();
      expect(i.note).toBeTruthy();
    }
  });

  test("a yes or no about the pay range isn't told to stay blank", () => {
    expect(sort("The salary range is £40,000 to £50,000. Are you comfortable with it?", "choice", { options: ["Yes", "No"], required: true }).note).toBe("about pay: your call");
    expect(sort("Expected salary", "text", { required: true }).note).not.toMatch(/blank/);
  });

  test("the CV, a letter and free-text answers are to write; anything unclear is theirs", () => {
    expect(sort("Resume/CV", "file")).toMatchObject({ group: "write", draft: "cv" });
    expect(sort("Why do you want to work here?", "long")).toMatchObject({ group: "write", draft: "answers" });
    expect(sort("How do you avoid race conditions?", "long")).toMatchObject({ group: "write" });
    expect(sort("If yes, please explain", "long").group).toBe("you");
    expect(sort("Are you happy to travel?", "choice").group).toBe("you");
    const letter = (required?: boolean) => formChecklist({ from: "page", at: "", whole: true, questions: [{ id: "q1", label: "Cover letter", type: "file", ...(required ? { required } : {}) }] }, P).letter;
    expect([letter(), letter(true)]).toEqual(["optional", "required"]);
  });
});
