// Visa sponsors in the web app: a made-up register, no network.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { addSearchCompany, companySighting, type Job, keepSearchCompany, openStore, saveJobs } from "@ojs/core";
import { createApp } from "../src/app.ts";
import { cookieName } from "../src/guard.ts";

const PORT = 4797;
const TOKEN = "e".repeat(48);
const HOST = `127.0.0.1:${PORT}`;
const realFetch = globalThis.fetch;
const asked: string[] = [];
let root: string;
let app: ReturnType<typeof createApp>;
let jobs: Record<string, number>;

const CSV = `Organisation Name,Town/City,County,Type & Rating,Route
Acme UK Ltd,Leeds,,Worker (A rating),Skilled Worker
Globex Ltd,Leeds,,Worker (A rating),Skilled Worker
Initech Ltd,Leeds,,Worker (A rating),Skilled Worker
`;

beforeAll(() => {
  globalThis.fetch = (async (u: string) => {
    asked.push(String(u));
    if (String(u).startsWith("https://www.gov.uk/api/")) return Response.json({ public_updated_at: "2026-12-01T09:00:00Z", details: { attachments: [{ content_type: "text/csv", url: "https://assets.publishing.service.gov.uk/media/1/r.csv" }] } });
    return new Response(CSV);
  }) as unknown as typeof fetch;
  root = mkdtempSync(join(tmpdir(), "ojs-websp-"));
  for (const [person, status] of [["sam", "needs-sponsorship"], ["alex", "citizen"]] as const) {
    mkdirSync(join(root, "data", person, "searches", "ops"), { recursive: true });
    mkdirSync(join(root, "data", person, "profile"), { recursive: true });
    writeFileSync(join(root, "data", person, "person.json"), JSON.stringify({ name: person }));
    writeFileSync(join(root, "data", person, "searches", "ops", "search.yaml"), "name: ops\ntargetRoles: [Planner]\n");
    writeFileSync(join(root, "data", person, "profile", "profile.yaml"), `eligibility: {workAuthorization: [{country: UK, status: ${status}}]}\n`);
  }
  const at = new Date().toISOString();
  const store = openStore(join(root, "data", "jobs.db"));
  const job = (company: string, location: string): Job => ({ id: `lever:${company.toLowerCase()}:${company}`, source: "lever", board: company.toLowerCase(), company, title: "Planner", locations: [location], url: `https://example.com/${company}`, pay: [] });
  jobs = {};
  for (const person of ["sam", "alex"]) {
    const r = saveJobs(store, [job("Acme", "Leeds"), job("Globex", "Paris")], { seenAt: at, sighting: (j) => companySighting(j, at), search: { person, search: "ops" } });
    for (const [id, s] of r.byJob) jobs[id.split(":")[2]!] = s.roleId;
    keepSearchCompany(store, addSearchCompany(store, { person, search: "ops" }, { name: "Globex", origin: "person" }).entry.id);
  }
  store.close();
  app = createApp({ env: { OJS_ROOT: root, PATH: process.env.PATH }, port: PORT, token: TOKEN, pollMs: 10 });
});
afterAll(() => {
  globalThis.fetch = realFetch;
  app.close();
  rmSync(root, { recursive: true, force: true });
});

async function call(path: string, body?: unknown) {
  const headers: Record<string, string> = { host: HOST, cookie: `${cookieName(PORT)}=${TOKEN}`, "sec-fetch-site": "same-origin", ...(body ? { "content-type": "application/json" } : {}) };
  const res = await app.fetch(new Request(`http://${HOST}${path}`, { method: body ? "POST" : "GET", headers, ...(body ? { body: JSON.stringify(body) } : {}) }));
  return { status: res.status, json: (await res.json()) as Record<string, any> };
}
const job = async (person: string, company: string) => (await call(`/api/jobs/${jobs[company]}?person=${person}&search=ops`)).json;
const companies = async (person: string) => (await call(`/api/companies?person=${person}&search=ops`)).json;

test("offered only to someone who needs it, and nothing is downloaded by looking", async () => {
  expect(await job("alex", "Acme")).not.toHaveProperty("registers");
  expect(await companies("alex")).not.toHaveProperty("registers");
  expect(await job("sam", "Acme")).toMatchObject({ sponsor: [], registers: [{ country: "gb", megabytes: 11 }] });
  expect(asked).toEqual([]);
});

test("getting it, then the answers on a job and a kept company", async () => {
  expect((await call("/api/sponsors/get", { person: "sam", country: "gb" })).json).toMatchObject({ country: "gb", list: { employers: 3 } });
  expect(asked).toHaveLength(2);
  expect((await job("sam", "Acme")).sponsor).toMatchObject([{ state: "ask", employers: [{ name: "Acme UK Ltd" }] }]);
  // A job in Paris: the UK's list says nothing about it.
  expect((await job("sam", "Globex")).sponsor).toEqual([]);
  expect((await companies("sam")).kept[0].sponsor).toMatchObject([{ state: "on", employers: [{ name: "Globex Ltd" }] }]);
  expect((await companies("alex")).kept[0]).not.toHaveProperty("sponsor");
});

test("answers about a name are kept and can be taken back; bad ones are refused", async () => {
  const settle = (verdict: string, names: unknown = ["Acme UK Ltd"]) => call("/api/sponsors/settle", { person: "sam", company: "Acme", names, verdict });
  await settle("same");
  expect((await job("sam", "Acme")).sponsor).toMatchObject([{ state: "on", employers: [{ settled: true }] }]);
  await settle("different");
  expect((await job("sam", "Acme")).sponsor).toMatchObject([{ state: "not-found", notThem: ["Acme UK Ltd"] }]);
  await settle("ask");
  expect((await job("sam", "Acme")).sponsor).toMatchObject([{ state: "ask" }]);
  expect((await settle("maybe")).status).toBe(400);
  expect((await settle("same", [])).status).toBe(400);
  expect((await call("/api/sponsors/get", { person: "sam", country: "fr" })).status).toBeGreaterThanOrEqual(400);
  expect((await call("/api/sponsors/remove", { person: "sam", country: "gb" })).json).not.toHaveProperty("list");
});
