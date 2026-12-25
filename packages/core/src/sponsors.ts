/**
 * Governments' lists of employers licensed to sponsor work visas: which
 * company on one is the company in a job ad. For people whose profile says
 * they need sponsorship, or hold a visa, in that country; nobody else is
 * shown it, and a list is downloaded only when someone asks.
 *
 * Code only, no AI. A name on the list means the company may sponsor, never
 * that it will for a given job, and a name that isn't found means nothing:
 * many companies are listed under another name. So nothing here changes a
 * job's band, hides a job or says "can't sponsor", and names that only look
 * alike are asked about.
 */
import { companyNameKey, getCompany } from "./jobs/companies.ts";
import { type FetchOptions, sendRequest, SourceError, getJson } from "./jobs/source.ts";
import type { Store } from "./jobs/store.ts";
import { nameVerdicts, settleNames, unsettleNames } from "./network/companymatch.ts";
import { profileDir } from "./paths.ts";
import { loadProfile } from "./profile/load.ts";
import type { ProfileData } from "./profile/schema.ts";

/** Whether an employer can sponsor someone new for skilled work: yes, not at the moment, or only for other kinds of visa. */
export type CanSponsor = "yes" | "not-now" | "other-visas";

export interface SponsorRow {
  name: string;
  town: string;
  county: string;
  can: CanSponsor;
}

export interface SponsorRegister {
  /** "gb" */
  country: string;
  /** "UK" */
  short: string;
  /** What a profile or an ad may call the country. */
  names: string[];
  /** Where a person can look for themselves. */
  page: string;
  /** The credit its licence asks for. */
  credit: string;
  /** Rough size of the download, said before it starts. */
  megabytes: number;
  /** An address that can only be in this country. */
  postcode: RegExp;
  /** The newest list: when it came out, and how to read it. */
  latest(opts: FetchOptions): Promise<{ published: string; read(): Promise<SponsorRow[]> }>;
}

const REFRESH_DAYS = 7;
/** More names than this starting the same way say the first word is common, not that one of them is the company. */
const MOST_TO_ASK = 6;
const MOST_SHOWN = 5;
/** This many employers trading under one name are a chain. */
const CHAIN = 3;
/** Seen this often in the list, a place is a real one rather than a slip in the form. */
const REAL_PLACE = 3;

/** Rows of a CSV file, with quoted fields. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  const end = () => {
    row.push(field);
    field = "";
  };
  for (let i = text.charCodeAt(0) === 0xfeff ? 1 : 0; i < text.length; i++) {
    const c = text[i]!;
    if (quoted) {
      if (c !== '"') field += c;
      else if (text[i + 1] === '"') {
        field += '"';
        i++;
      } else quoted = false;
    } else if (c === '"') quoted = true;
    else if (c === ",") end();
    else if (c === "\n") {
      end();
      rows.push(row);
      row = [];
    } else if (c !== "\r") field += c;
  }
  if (field || row.length) {
    end();
    rows.push(row);
  }
  return rows;
}

const UK_API = "https://www.gov.uk/api/content/government/publications/register-of-licensed-sponsors-workers";

/** The Home Office register. One row per employer and route, so an employer can have several. */
export function parseUkRegister(csv: string): SponsorRow[] {
  const [head, ...rows] = parseCsv(csv);
  const at = (name: string) => {
    const i = (head ?? []).findIndex((h) => h.trim().toLowerCase() === name);
    if (i < 0) throw new SourceError(`the UK register has changed shape: there's no "${name}" column. The list you have is kept.`);
    return i;
  };
  const [name, town, county, rating, route] = [at("organisation name"), at("town/city"), at("county"), at("type & rating"), at("route")];
  const tidy = (s: string | undefined) => (s ?? "").replace(/\s+/g, " ").trim();
  return rows.flatMap((r) => {
    const n = tidy(r[name]);
    if (!n) return [];
    // "Worker (A rating)", "Worker (A (Premium))". A B rating, or a provisional one, can't take on someone new.
    const skilled = tidy(r[route]).toLowerCase() === "skilled worker";
    const can: CanSponsor = !skilled ? "other-visas" : /^worker \(a\b/i.test(tidy(r[rating])) ? "yes" : "not-now";
    return [{ name: n, town: tidy(r[town]), county: tidy(r[county]), can }];
  });
}

const uk: SponsorRegister = {
  country: "gb",
  short: "UK",
  names: ["uk", "united kingdom", "gb", "gbr", "great britain", "britain", "england", "scotland", "wales", "northern ireland"],
  page: "https://www.gov.uk/government/publications/register-of-licensed-sponsors-workers",
  credit: "Home Office register of licensed sponsors. Contains public sector information licensed under the Open Government Licence v3.0.",
  megabytes: 11,
  postcode: /\b[a-z]{1,2}\d[a-z\d]? ?\d[a-z]{2}\b/i,
  async latest(opts) {
    const page = (await getJson(UK_API, "GOV.UK", opts)) as { public_updated_at?: unknown; details?: { attachments?: { content_type?: unknown; url?: unknown }[] } } | null;
    const url = page?.details?.attachments?.find((a) => a.content_type === "text/csv")?.url;
    if (typeof url !== "string" || !url.startsWith("https://assets.publishing.service.gov.uk/") || typeof page?.public_updated_at !== "string") throw new SourceError("couldn't find the register on GOV.UK: its page may have changed");
    return {
      published: page.public_updated_at,
      async read() {
        const res = await sendRequest(url, "GOV.UK", { timeoutMs: 120_000, ...opts }, { headers: { accept: "text/csv" } });
        if (!res) throw new SourceError("the register's file isn't where GOV.UK says it is. Try again later.");
        return parseUkRegister(await res.text());
      },
    };
  },
};

export const SPONSOR_REGISTERS: Record<string, SponsorRegister> = { gb: uk };

export function sponsorRegister(country: string): SponsorRegister {
  const c = country.trim().toLowerCase();
  const r = Object.values(SPONSOR_REGISTERS).find((x) => x.country === c || x.names.includes(c));
  if (!r) throw new SourceError(`there's no list of sponsors for "${country}" here yet. There is one for: ${Object.values(SPONSOR_REGISTERS).map((x) => x.short).join(", ")}`);
  return r;
}

/** The registers that matter to someone: countries where they need sponsorship or hold a visa, unless they're also settled there. */
export function registersFor(eligibility: ProfileData["eligibility"]): SponsorRegister[] {
  return Object.values(SPONSOR_REGISTERS).filter((r) => {
    const here = eligibility.workAuthorization.filter((w) => r.names.includes(w.country.trim().toLowerCase().replace(/^the /, "").replace(/\./g, "")));
    return here.some((w) => w.status === "needs-sponsorship" || w.status === "visa") && !here.some((w) => w.status === "citizen" || w.status === "settled");
  });
}

// ---- The saved list ----

export interface SponsorList {
  country: string;
  /** When the list came out. ISO 8601. */
  published: string;
  employers: number;
  /** When we last asked whether there's a newer one. */
  checkedAt: string;
}

export function sponsorList(store: Store, country: string): SponsorList | undefined {
  const r = store.db.prepare("SELECT country, published, employers, checked_at FROM sponsor_lists WHERE country = ?").get(country) as { country: string; published: string; employers: number; checked_at: string } | undefined;
  return r && { country: r.country, published: r.published, employers: r.employers, checkedAt: r.checked_at };
}

/** Words that say which part of a company it is, not which company: "Acme UK", "Acme Group". */
const PART_WORDS = new Set(["uk", "gb", "group", "holding", "holdings"]);
function looseKey(key: string): string {
  const words = key.split(" ");
  while (words.length > 1 && PART_WORDS.has(words.at(-1)!)) words.pop();
  return words.join(" ");
}

/** "Jo Bloggs Ltd t/a Acme" is known by the whole, by its own name, and by the name it trades under (`trading`). */
function keysOf(name: string): { key: string; trading: boolean }[] {
  const [own, ...trading] = name.split(/\s*\(?\b(?:t\/as?|trading as)\b[\s:.]*/i);
  const out = new Map<string, boolean>();
  for (const [n, t] of [[name, false], [own!, false], ...trading.map((x) => [x, true] as const)] as const) {
    const key = companyNameKey(n);
    if (key && !out.has(key)) out.set(key, t);
  }
  return [...out].map(([key, t]) => ({ key, trading: t }));
}

const placeKey = (s: string) => s.normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

function saveList(store: Store, country: string, published: string, rows: SponsorRow[], at: string): SponsorList {
  const RANK: Record<CanSponsor, number> = { yes: 0, "not-now": 1, "other-visas": 2 };
  const best = new Map<string, SponsorRow>();
  const places = new Map<string, number>();
  for (const r of rows) {
    const k = `${r.name}\u0000${r.town}`;
    const had = best.get(k);
    if (!had || RANK[r.can] < RANK[had.can]) best.set(k, r);
    for (const p of [placeKey(r.town), placeKey(r.county)]) if (p) places.set(p, (places.get(p) ?? 0) + 1);
  }
  const employers = new Set([...best.values()].map((r) => companyNameKey(r.name))).size;
  store.tx(() => {
    store.db.prepare("DELETE FROM sponsor_lists WHERE country = ?").run(country);
    store.db.prepare("INSERT INTO sponsor_lists (country, published, employers, checked_at) VALUES (?, ?, ?, ?)").run(country, published, employers, at);
    const add = store.db.prepare("INSERT INTO sponsor_names (country, key, loose, trading, name, town, can) VALUES (?, ?, ?, ?, ?, ?, ?)");
    for (const r of best.values()) for (const { key, trading } of keysOf(r.name)) add.run(country, key, looseKey(key), trading ? 1 : 0, r.name, r.town, r.can);
    const addPlace = store.db.prepare("INSERT INTO sponsor_places (country, place) VALUES (?, ?)");
    for (const [p, n] of places) if (n >= REAL_PLACE) addPlace.run(country, p);
  });
  return { country, published, employers, checkedAt: at };
}

/** Downloads a country's list, or checks for a newer one. A list that looks broken never replaces the one we have. */
export async function getSponsorList(store: Store, country: string, o: { now?: Date } & FetchOptions = {}): Promise<{ list: SponsorList; changed: boolean }> {
  const { now = new Date(), ...opts } = o;
  const register = sponsorRegister(country);
  const had = sponsorList(store, register.country);
  const at = now.toISOString();
  const latest = await register.latest(opts);
  if (had?.published === latest.published) {
    store.db.prepare("UPDATE sponsor_lists SET checked_at = ? WHERE country = ?").run(at, register.country);
    return { list: { ...had, checkedAt: at }, changed: false };
  }
  const rows = await latest.read();
  const names = new Set(rows.map((r) => companyNameKey(r.name))).size;
  if (!names || (had && names < had.employers / 2)) throw new SourceError(`the new ${register.short} register looks incomplete (${names} employers), so it wasn't used`);
  return { list: saveList(store, register.country, latest.published, rows, at), changed: true };
}

export function removeSponsorList(store: Store, country: string): boolean {
  return store.db.prepare("DELETE FROM sponsor_lists WHERE country = ?").run(sponsorRegister(country).country).changes > 0;
}

/** Brings lists someone has asked for up to date, once a week. Returns what went wrong, if anything; the old list stays. */
export async function refreshSponsorLists(store: Store, o: { now?: Date } & FetchOptions = {}): Promise<string[]> {
  const now = o.now ?? new Date();
  const failed: string[] = [];
  for (const { country, short } of Object.values(SPONSOR_REGISTERS)) {
    const list = sponsorList(store, country);
    if (!list || now.getTime() - Date.parse(list.checkedAt) < REFRESH_DAYS * 86_400_000) continue;
    try {
      await getSponsorList(store, country, o);
    } catch (e) {
      failed.push(`${short} sponsor register: ${(e as Error).message}`);
    }
  }
  return failed;
}

// ---- Looking a company up ----

export interface OnRegister {
  /** As registered: "ACME STORES LIMITED". */
  name: string;
  towns: string[];
  can: CanSponsor;
  /** The person said this is the company. */
  settled?: true;
}

export interface SponsorAnswer {
  country: string;
  /** `on`: listed under this name. `ask`: names that may be it. `not-found`: nothing learned. */
  state: "on" | "ask" | "not-found";
  /** The employers it matched, or may be. At most five for `on`; `total` has them all. */
  employers: OnRegister[];
  total: number;
  /** This many more names are similar: too many to ask about each. */
  alike?: number;
  /** Names the person has said aren't this company. */
  notThem?: string[];
  /** When the list came out. */
  published: string;
  /** The answer in words. */
  says: string;
}

type NameRow = { name: string; town: string; can: CanSponsor; trading: number };

/** A word without the "s" people add or drop: "Morrisons" and "Morrison", "Sainsbury's" and "Sainsbury". */
const plainWord = (w: string) => (w.length >= 5 && w.endsWith("s") && !w.endsWith("ss") ? w.slice(0, -1) : w);
/** A name's words, spelling aside. The lone "s" is what's left of "'s". */
const plainWords = (key: string) => key.split(" ").filter((w, i) => !(w === "s" && i > 0)).map(plainWord);

interface WordIndex {
  published: string;
  rows: (NameRow & { words: string[] })[];
  /** Which rows have each word. */
  at: Map<string, number[]>;
}
/** Built the first time a name isn't found as written, then kept while the list stays the same. */
const wordIndexes = new WeakMap<Store, Map<string, WordIndex>>();

function wordIndex(store: Store, list: SponsorList): WordIndex {
  const mine = wordIndexes.get(store) ?? new Map<string, WordIndex>();
  wordIndexes.set(store, mine);
  const had = mine.get(list.country);
  if (had?.published === list.published) return had;
  const found = store.db.prepare("SELECT key, name, town, can, trading FROM sponsor_names WHERE country = ?").all(list.country) as unknown as (NameRow & { key: string })[];
  const at = new Map<string, number[]>();
  const rows = found.map(({ key, ...r }, i) => {
    const words = plainWords(key);
    for (const w of new Set(words)) {
      const have = at.get(w);
      if (have) have.push(i);
      else at.set(w, [i]);
    }
    return { ...r, words };
  });
  const index = { published: list.published, rows, at };
  mine.set(list.country, index);
  return index;
}

/**
 * Names that are the same but for spelling, closest first: the same words ("J Sainsbury" for "Sainsbury's"),
 * names that begin with them ("WM Morrison Supermarkets" for "WM Morrisons"), then names with them anywhere
 * ("Ove Example" for "Example"). Initials in front don't count.
 */
function spelledAlike(index: WordIndex, key: string): NameRow[][] {
  const words = plainWords(looseKey(key));
  // Only initials ("B&Q") would match far too much.
  if (!words.some((w) => w.length >= 4)) return [];
  const lists = words.map((w) => index.at.get(w) ?? []);
  const fewest = lists.reduce((a, b) => (b.length < a.length ? b : a));
  const groups: NameRow[][] = [[], [], []];
  for (const i of fewest) {
    const row = index.rows[i]!;
    const start = row.words.findIndex((_, n) => words.every((w, m) => row.words[n + m] === w));
    if (start < 0) continue;
    const front = row.words.slice(0, start).every((w) => w.length <= 2);
    const after = looseKey(row.words.slice(start).join(" ")).split(" ").length - words.length;
    groups[!front ? 2 : after > 0 ? 1 : 0]!.push(row);
  }
  return groups;
}

function together(rows: NameRow[], settled: ReadonlySet<string>): OnRegister[] {
  const byName = new Map<string, OnRegister>();
  for (const r of rows) {
    const key = companyNameKey(r.name);
    const e = byName.get(key);
    if (!e) byName.set(key, { name: r.name, towns: r.town ? [r.town] : [], can: r.can, ...(settled.has(key) ? { settled: true as const } : {}) });
    else {
      if (r.town && !e.towns.some((t) => placeKey(t) === placeKey(r.town))) e.towns.push(r.town);
      if (r.can === "yes" || (r.can === "not-now" && e.can === "other-visas")) e.can = r.can;
    }
  }
  const rank = { yes: 0, "not-now": 1, "other-visas": 2 };
  return [...byName.values()].sort((a, b) => rank[a.can] - rank[b.can]);
}

const MEANS: Record<CanSponsor, string> = {
  yes: "It has a licence to sponsor Skilled Worker visas. That doesn't mean it will for a given job, so ask.",
  "not-now": "It has a licence, but its rating doesn't let it sponsor anyone new for now.",
  "other-visas": "That licence is only for other kinds of visa, not Skilled Worker. It may have another one under a different name, so ask.",
};

function say(r: SponsorRegister, a: Omit<SponsorAnswer, "says">): string {
  const where = `the ${r.short} sponsor register`;
  if (a.state === "on") {
    const [e] = a.employers;
    if (a.total === 1) return `On ${where} as ${e!.name}${e!.towns.length ? ` (${e!.towns.slice(0, 3).join(", ")})` : ""}. ${MEANS[e!.can]}`;
    return `${a.total} employers on ${where} go by this name, each with its own licence. Check which one is hiring, and ask whether it sponsors.`;
  }
  if (a.state === "ask") return `Not on ${where} under exactly this name. ${a.employers.length === 1 ? "One name there may be it." : "These names there may be it."}${a.alike ? ` ${a.alike} more are similar, too many to list, so if it isn't here, ask them.` : ""}`;
  return `Not found on ${where} under this name.${a.alike ? ` ${a.alike} names there are similar, too many to tell apart.` : ""} It may be listed under another name, so ask them.`;
}

/** Looks a company up, by any of the names it goes by. Undefined when the list isn't here. */
export function findSponsor(store: Store, country: string, names: readonly string[], verdicts = nameVerdicts(store)): SponsorAnswer | undefined {
  const register = sponsorRegister(country);
  const list = sponsorList(store, register.country);
  const mine = [...new Set(names.flatMap(keysOf).map((k) => k.key))];
  if (!list || !mine.length) return undefined;
  const c = register.country;
  const same = new Set<string>();
  const not = new Set<string>();
  for (const [pair, verdict] of verdicts) {
    const [a, b] = pair.split("\u0000") as [string, string];
    const other = mine.includes(a) ? b : mine.includes(b) ? a : undefined;
    if (other) (verdict === "same" ? same : not).add(other);
  }
  const rows = (where: string, ...values: string[]) => store.db.prepare(`SELECT name, town, can, trading FROM sponsor_names WHERE country = ? AND ${where} LIMIT 1000`).all(c, ...values) as unknown as NameRow[];
  const answer = (a: Omit<SponsorAnswer, "country" | "published" | "says">): SponsorAnswer => {
    const all = { country: c, ...a, published: list.published };
    return { ...all, says: say(register, all) };
  };
  const notSaidNo = (r: NameRow) => !not.has(companyNameKey(r.name));

  const exact = [...mine, ...same].flatMap((k) => rows("key = ?", k)).filter(notSaidNo);
  // Anyone can trade under a name: a café "t/a The Amazon" isn't Amazon. Only a chain's shops, many of them
  // licensed under one trading name, speak for it; one or two are asked about.
  const chain = together(exact.filter((r) => r.trading), same).length >= CHAIN;
  const on = together(exact.filter((r) => chain || !r.trading || same.has(companyNameKey(r.name))), same);
  if (on.length) return answer({ state: "on", employers: on.slice(0, MOST_SHOWN), total: on.length });

  // "Acme" and "Acme UK Ltd"; then names that begin with it ("Acme Stores"), or that it begins with ("Acme Stores Leeds").
  const near = [...exact, ...mine.flatMap((k) => rows("loose = ?", looseKey(k)))];
  const longer = mine.flatMap((k) => rows("key >= ? AND key < ?", `${looseKey(k)} `, `${looseKey(k)}!`));
  const shorter = mine.flatMap((k) => {
    const words = k.split(" ");
    // One shared word says too little: "Eden James Consulting" isn't "Eden".
    for (let n = words.length - 1; n >= 2; n--) {
      const found = rows("loose = ?", looseKey(words.slice(0, n).join(" ")));
      if (found.length) return found;
    }
    return [];
  });
  // Then the same name, spelled differently.
  const index = wordIndex(store, list);
  const alike = [0, 1, 2].map((n) => mine.flatMap((k) => spelledAlike(index, k)[n] ?? []));
  const groups = [near, [...longer, ...shorter], ...alike];
  const saidNo = together(groups.flat().filter((r) => !notSaidNo(r)), same).map((e) => e.name);
  const notThem = saidNo.length ? { notThem: saidNo } : {};
  // Names that differ only by "UK" or "Group" are worth asking about whatever else is similar.
  // The rest, closest first, only while there are few enough to tell apart.
  const maybe = together(near.filter(notSaidNo), same).slice(0, MOST_TO_ASK);
  let tooMany = 0;
  for (const g of groups.slice(1)) {
    const known = new Set(maybe.map((e) => companyNameKey(e.name)));
    const more = together(g.filter(notSaidNo), same).filter((e) => !known.has(companyNameKey(e.name)));
    if (maybe.length + more.length > MOST_TO_ASK) {
      tooMany = more.length;
      break;
    }
    maybe.push(...more);
  }
  const alikeToo = tooMany ? { alike: tooMany } : {};
  if (maybe.length) return answer({ state: "ask", employers: maybe, total: maybe.length, ...alikeToo, ...notThem });
  return answer({ state: "not-found", employers: [], total: 0, ...alikeToo, ...notThem });
}

/** The person's answer about names on a list: it's this one, it's none of these, or ask again. */
export function settleSponsor(store: Store, company: string, names: readonly string[], verdict: "same" | "different" | "ask", by: "person" | "agent" = "person"): void {
  store.tx(() => {
    for (const n of names) verdict === "ask" ? unsettleNames(store, company, n) : settleNames(store, company, n, verdict, by);
  });
}

// ---- For one person ----

/** Every name a job's company goes by. */
export const companyNames = (store: Store, role: { companyId: number; company: string }): string[] => [...new Set([role.company, ...(getCompany(store, role.companyId)?.names ?? [])])];

export interface AdPlace {
  board: string;
  locations: string[];
  remote?: boolean;
}

/** Words around a place that don't say where it is. */
const NOT_A_PLACE = /\b(remote|hybrid|on ?site|flexible|anywhere|work(ing)? from home|wfh|home ?based|office|area|greater|city of|region|based|multiple locations|various|nationwide|across|the|or|and|in)\b/g;

/** Whether a job is in a register's country: yes, no, or its ads don't say. */
export function jobInCountry(store: Store, country: string, ads: readonly AdPlace[]): "yes" | "no" | "unsaid" {
  const r = sponsorRegister(country);
  if (ads.some((a) => a.board === r.country)) return "yes";
  const known = store.db.prepare("SELECT 1 FROM sponsor_places WHERE country = ? AND place = ?");
  let said = false;
  for (const l of ads.flatMap((a) => a.locations)) {
    if (r.postcode.test(l)) return "yes";
    const parts = l.split(/[,;()/|·]|\s[-–]\s/).map((p) => ({ whole: placeKey(p), bare: placeKey(p).replace(NOT_A_PLACE, " ").replace(/\s+/g, " ").trim() })).filter((p) => p.bare);
    if (!parts.length) continue;
    said = true;
    if (parts.some((p) => r.names.includes(p.bare))) return "yes";
    // "Cambridge" is here; "Cambridge, MA" isn't.
    if (parts.every((p) => known.get(r.country, p.whole) || known.get(r.country, p.bare))) return "yes";
  }
  // The list is where town names come from: without it, "Leeds" could be anywhere.
  return said && sponsorList(store, r.country) ? "no" : "unsaid";
}

export interface RegisterStatus {
  country: string;
  short: string;
  page: string;
  credit: string;
  megabytes: number;
  /** The list we have, if it's been downloaded. */
  list?: SponsorList;
}

export interface SponsorChecker {
  registers: RegisterStatus[];
  forCompany(names: readonly string[]): SponsorAnswer[];
  /** For a job: nothing when it's in another country, and only a definite match when its ads don't say where it is. */
  forJob(names: readonly string[], ads: readonly AdPlace[]): SponsorAnswer[];
}

export function registerStatus(store: Store, r: SponsorRegister): RegisterStatus {
  const list = sponsorList(store, r.country);
  return { country: r.country, short: r.short, page: r.page, credit: r.credit, megabytes: r.megabytes, ...(list ? { list } : {}) };
}

/** What the lists say for one person. Undefined when their profile gives no reason to look. */
export async function sponsorsFor(store: Store, w: { env?: Record<string, string | undefined>; person: string }): Promise<SponsorChecker | undefined> {
  const needed = registersFor((await loadProfile(profileDir(w.env, w.person))).data.eligibility);
  if (!needed.length) return undefined;
  const verdicts = nameVerdicts(store);
  const find = (r: SponsorRegister, names: readonly string[]) => findSponsor(store, r.country, names, verdicts) ?? [];
  return {
    registers: needed.map((r) => registerStatus(store, r)),
    forCompany: (names) => needed.flatMap((r) => find(r, names)),
    forJob: (names, ads) =>
      needed.flatMap((r) => {
        const here = jobInCountry(store, r.country, ads);
        return here === "no" ? [] : [find(r, names)].flat().filter((a) => here === "yes" || a.state === "on");
      }),
  };
}
