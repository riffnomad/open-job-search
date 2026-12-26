/**
 * Step 6: a way in to each job worth applying to, and the people they've
 * chosen to keep. The app can't see anyone's connections: it only knows who
 * they tell it about. It builds LinkedIn search links for them to open
 * themselves and never opens one. No AI here, and a way in never changes a
 * job's band.
 */
import {
  addContacts,
  CLOSENESS_IDS,
  companyNameKey,
  type Contact,
  type ContactInput,
  FREE_NOTES_A_MONTH,
  forgetContacts,
  type JobWayIn,
  loadContacts,
  MESSAGE_LIMITS,
  settleNames,
  SourceError,
  textHash,
  type WayIn,
  waysIn,
  waysInCompanies,
} from "@ojs/core";
import { HttpError, jsonBody, who, whoFromQuery, type Routes, type Who } from "../context.ts";

export function words(raw: unknown, what: string, max: number): string | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== "string") throw new HttpError(400, `${what} should be text.`);
  if (raw.length > max) throw new HttpError(400, `${what}: keep it under ${max} characters.`);
  return raw.replace(/\s+/g, " ").trim() || undefined;
}

/** A link that's safe to put on the page: a web address, or nothing. */
export function webLink(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  try {
    const u = new URL(/^[a-z][a-z0-9+.-]*:/i.test(raw) ? raw : `https://${raw}`);
    return (u.protocol === "https:" || u.protocol === "http:") && u.hostname.includes(".") ? u.href : undefined;
  } catch {
    return undefined;
  }
}

const onLinkedIn = (url: string) => /(^|\.)linkedin\.com$/.test(new URL(url).hostname);

/** What an edit was made on top of, so a change the agent made meanwhile isn't lost. */
const baseOf = (c: Contact) => textHash(JSON.stringify(c));

function contactView(c: Contact) {
  const url = webLink(c.url);
  return { id: c.id, name: c.name, company: c.company ?? "", position: c.position ?? "", ...(url ? { url } : {}), closeness: c.closeness, how: c.how ?? "", base: baseOf(c) };
}

/** Company names that may be the same, each pair once, with who or what it's about. */
function toSettle(w: WayIn) {
  const pairs = new Map<string, { a: string; b: string; people: string[]; workedThere: boolean }>();
  const pair = (a: string, b: string) => {
    const key = `${a}\n${b}`;
    if (!pairs.has(key)) pairs.set(key, { a, b, people: [], workedThere: false });
    return pairs.get(key)!;
  };
  for (const p of w.people) if (p.match === "ask") pair(p.company, p.matches).people.push(p.name);
  for (const b of w.boomerang) if (b.match === "ask") pair(b.employer, b.matches).workedThere = true;
  return [...pairs.values()];
}

const sure = (w: WayIn) => ({ people: w.people.filter((p) => p.match === "same"), worked: w.boomerang.filter((b) => b.match === "same") });

function jobLine(w: JobWayIn) {
  const { people, worked } = sure(w);
  return { roleId: w.roleId, title: w.title, company: w.company, ...(w.band ? { band: w.band } : {}), saved: w.saved, people: people.map((p) => p.name), worked: worked.length > 0, toSettle: toSettle(w).length };
}

const jobView = (w: JobWayIn, contacts: Contact[]) => ({ roleId: w.roleId, title: w.title, company: w.company, ...(w.band ? { band: w.band } : {}), saved: w.saved, ...(w.agency ? { agency: w.agency } : {}), ...wayView(w, contacts) });

function wayView(w: WayIn, contacts: Contact[]) {
  const byId = new Map(contacts.map((c) => [c.id, c]));
  const { people, worked } = sure(w);
  return {
    people: people.map((p) => ({ ...contactView(byId.get(p.id)!), approach: p.approach })),
    worked: worked.map((b) => ({ employer: b.employer, years: b.years, titles: b.titles })),
    toSettle: toSettle(w),
    links: w.links.map((l) => ({ kind: l.kind, url: l.url })),
    limits: { note: MESSAGE_LIMITS.connectionNote.chars, freeNotesAMonth: FREE_NOTES_A_MONTH },
  };
}

function searchWho(w: Who) {
  if (!w.search) throw new HttpError(400, "Say which search (search).");
  return { env: w.env, person: w.person, search: w.search };
}

/** A new contact, or changes to one: an emptied field is cleared. */
function inputFrom(b: Record<string, unknown>): ContactInput {
  const name = words(b.name, "Their name", 120);
  if (!name) throw new HttpError(400, "Write their name.");
  if (!(CLOSENESS_IDS as readonly unknown[]).includes(b.closeness)) throw new HttpError(400, "Say how well you know them.");
  const typed = words(b.url, "The link", 500);
  const url = webLink(typed);
  if (typed && !url) throw new HttpError(400, "That link isn't a web address. Copy it from their profile page, or leave it out.");
  return {
    name,
    company: words(b.company, "Where they work", 200) ?? null,
    position: words(b.position, "What they do there", 200) ?? null,
    url: url ?? null,
    how: words(b.how, "How you know them", 500) ?? null,
    closeness: b.closeness as Contact["closeness"],
    from: url && onLinkedIn(url) ? "linkedin" : "person",
  };
}

export const wayInRoutes: Routes = async (req, url, { env, store }) => {
  const path = url.pathname;

  if (path === "/api/ways-in" && req.method === "GET") {
    const w = searchWho(whoFromQuery(env, url));
    const r = await waysIn(store, w);
    // Kept companies with a job in the list are there already.
    const listed = new Set(r.ways.flatMap((x) => [x.company, ...x.names]).map(companyNameKey));
    const companies = (await waysInCompanies(store, w)).ways.filter((c) => !c.names.some((n) => listed.has(companyNameKey(n))));
    return Response.json({
      jobs: r.ways.map(jobLine),
      companies: companies.map((c) => ({ id: c.entry.id, company: c.entry.name, people: sure(c).people.map((p) => p.name), worked: sure(c).worked.length > 0, toSettle: toSettle(c).length })),
      contacts: r.contacts.length,
    });
  }

  const company = path.match(/^\/api\/ways-in\/company\/(\d+)$/);
  if (company && req.method === "GET") {
    const r = await waysInCompanies(store, searchWho(whoFromQuery(env, url)));
    const c = r.ways.find((x) => x.entry.id === Number(company[1]));
    if (!c) throw new HttpError(404, "That isn't one of the companies you've kept in this search.");
    return Response.json({ id: c.entry.id, company: c.entry.name, ...wayView(c, r.contacts) });
  }

  const one = path.match(/^\/api\/ways-in\/(\d+)$/);
  if (one && req.method === "GET") {
    const r = await waysIn(store, searchWho(whoFromQuery(env, url)), { roleIds: [Number(one[1])] });
    if (!r.ways[0]) throw new HttpError(404, "This search hasn't found that job.");
    return Response.json(jobView(r.ways[0], r.contacts));
  }

  if (path === "/api/contacts" && req.method === "GET") {
    const w = whoFromQuery(env, url);
    // Which jobs each could help with, in the search the page is on; someone with no search yet still has contacts.
    const r = w.search ? await waysIn(store, searchWho(w)) : { ways: [], contacts: await loadContacts(w.personDir) };
    return Response.json({
      contacts: r.contacts
        .map((c) => ({ ...contactView(c), jobs: r.ways.filter((x) => sure(x).people.some((p) => p.id === c.id)).map((x) => ({ roleId: x.roleId, title: x.title, company: x.company })) }))
        .sort((a, b) => a.name.localeCompare(b.name)),
    });
  }

  if (path === "/api/contacts/save" && req.method === "POST") {
    const b = await jsonBody(req);
    const w = who(env, b.person);
    const input = inputFrom(b);
    const saved = await loadContacts(w.personDir);
    if (b.id !== undefined) {
      const was = saved.find((c) => c.id === b.id);
      if (!was) throw new HttpError(404, "They aren't in your contacts any more. Reload to see who is.");
      if (baseOf(was) !== b.base) throw new HttpError(409, "Their details have changed since you opened this. Reload to see them, then make your change.", { stale: true });
      const { changed } = await addContacts(w.personDir, [{ ...input, id: was.id }]);
      return Response.json({ id: changed[0]!.id, name: changed[0]!.name });
    }
    // Saying someone again changes them in core; here they'd lose what was saved without seeing it.
    const { added } = await addContacts(w.personDir, [input], { onlyNew: true });
    return Response.json({ id: added[0]!.id, name: added[0]!.name }, { status: 201 });
  }

  if (path === "/api/contacts/forget" && req.method === "POST") {
    const b = await jsonBody(req);
    const w = who(env, b.person);
    if (typeof b.id !== "string" || !b.id) throw new HttpError(400, "Say who to forget.");
    const { forgotten } = await forgetContacts(w.personDir, [b.id]);
    if (!forgotten.length) throw new HttpError(404, "They aren't in your contacts any more.");
    return Response.json({ forgotten: forgotten[0]!.name });
  }

  if (path === "/api/contacts/company" && req.method === "POST") {
    const b = await jsonBody(req);
    who(env, b.person);
    const [a, c] = [words(b.a, "The company's name", 200), words(b.b, "The company's name", 200)];
    if (!a || !c) throw new HttpError(400, "Say which two company names.");
    if (b.verdict !== "same" && b.verdict !== "different") throw new HttpError(400, "Say whether they're the same company or different ones.");
    try {
      settleNames(store, a, c, b.verdict);
    } catch (e) {
      throw new SourceError((e as Error).message);
    }
    return Response.json({ a, b: c, verdict: b.verdict });
  }
};
