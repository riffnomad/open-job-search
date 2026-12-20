/**
 * Weighing an offer: its terms as the person was given them, what they're
 * worth against their own numbers, what's worth asking about, and open
 * offers side by side. The sums and rules are core's, the same as `ojs
 * offer`. The AI only reads a letter they give it, every term held to the
 * letter's words, and nothing is kept until they press Save: the letter
 * itself never is. No score, no winner.
 *
 * Notes about an offer are drafted from what they say and the figure and
 * reason they choose. They send them themselves.
 */
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  compareOffers,
  equityText,
  extractText,
  checkNoteFor,
  type Draft,
  hideFor,
  howOf,
  isOfferNoteKind,
  OFFER_NOTE_KINDS,
  offerNoteNeeds,
  UK_RULES,
  writeOfferNote,
  LETTER_MAX,
  letterTermName,
  money,
  type NewEvent,
  type OfferIn,
  offerOut,
  type OfferOut,
  OfferTerms,
  openOffers,
  personDir,
  preferencesFor,
  type Preferences,
  readOfferLetter,
  readTrack,
  recordEvent,
  searchesDir,
  type SearchWho,
  staleRules,
  type Store,
  storePath,
  TERM_KEYS,
  TERM_NAMES,
  termsText,
  today,
  type Tracked,
  tracked,
} from "@ojs/core";
import { HttpError, jsonBody, who, whoFromQuery, type Routes } from "../context.ts";
import { aiFor, costEach, keep, notesView, offerFor, samplesFor, searchWho, setupFor, taskFor, THE, usageOnly, words } from "./applications.ts";
import { dayOf, plainly, searchApps } from "./tracking.ts";

const MAX_PDF = 10 * 1024 * 1024;
const YOURS = { min: "minimum", target: "target", ask: "figure to ask for" } as const;

const prefsOf = async (w: SearchWho): Promise<Preferences> => (await preferencesFor(personDir(w.env, w.person), join(searchesDir(w.env, w.person), w.search))).preferences;

/** What an offer is worth, a line at a time: only what's known. */
function worth(o: OfferOut): { what: string; is: string; note?: string }[] {
  const v = o.value;
  const m = (n: number) => money(n, v.currency);
  const out: { what: string; is: string; note?: string }[] = [];
  if (v.guaranteed !== undefined) out.push({ what: "Guaranteed pay", is: `${m(v.guaranteed)} ${v.period === "year" ? "a year" : `a${v.period === "hour" ? "n" : ""} ${v.period}`}`, ...(v.bonusGuaranteed ? { note: `${m(v.base!)} plus a guaranteed bonus of ${m(v.bonusGuaranteed)}` } : {}) });
  if (v.pension) {
    const p = v.pension;
    if ("amount" in p) out.push({ what: "Employer's pension", is: `${m(p.amount)} a year`, note: p.on === "band" ? "Worked out on part of your pay (the auto-enrolment band)" : "Worked out on your whole salary" });
    else if (p.band === p.full) out.push({ what: "Employer's pension", is: `${m(p.full)} a year` });
    else out.push({ what: "Employer's pension", is: `${m(p.band)} or ${m(p.full)} a year`, note: "The lower if it's on part of your pay (the auto-enrolment band), the higher if it's on your whole salary" });
    if (v.total !== undefined) out.push({ what: "Pay and pension together", is: `${m(v.total)} a year`, ...("amount" in p || p.band === p.full ? {} : { note: "Using the lower pension figure" }) });
  }
  if (v.bonusTarget !== undefined) out.push({ what: "Bonus", is: `Up to ${m(v.bonusTarget)}`, note: "Not guaranteed, so not counted" });
  if (v.signOn !== undefined) out.push({ what: "Sign-on bonus", is: m(v.signOn), note: "Paid once, so not counted" });
  if (v.daysOff !== undefined) out.push({ what: "Days off", is: `${v.daysOff} a year`, note: "With bank holidays" });
  if (v.equity) out.push({ what: "Shares or options", is: equityText({ ...v, equity: { ...v.equity, missing: [] } }).replace(/^from/, "From"), note: "They may be worth nothing, so they're never counted" });
  return out;
}

/** Days as people say them: "18 January 2027". */
const inWords = (text: string) => text.replace(/\b\d{4}-\d{2}-\d{2}\b/g, (d) => new Date(`${d}T00:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" }));

/** A core line said on the page: no command names, days in words. */
const plain = (text: string) =>
  inWords(`${text[0]!.toUpperCase()}${text.slice(1)}`)
    .replace(/ \(draft: \w+\)$/, "")
    .replace(/^Equity\b/, "Shares or options")
    .replace(/[^.?]$/, "$&.");

function offerView(o: OfferOut, prefs: Preferences) {
  const s = prefs.salary;
  const stale = new Set(staleRules(today()).map((r) => r.id));
  return {
    worth: worth(o),
    against: o.against.map((a) => ({ yours: YOURS[a.of], number: money(a.number, o.value.currency), says: a.diff === 0 ? "exactly that" : `${money(Math.abs(a.diff), o.value.currency)} ${a.diff > 0 ? "above" : "below"}`, under: a.diff < 0 })),
    ...(o.againstNote && s ? { notCompared: `Your own numbers are in ${s.currency} a${s.period === "hour" ? "n" : ""} ${s.period}, and this offer is in ${o.value.currency} a${o.value.period === "hour" ? "n" : ""} ${o.value.period}, so they aren't compared.` } : {}),
    numbers: !!s && (s.min ?? s.target ?? s.ask) !== undefined,
    raise: o.raise.map((r) => ({ ask: r.level === "raise", says: plain(r.text), ...(r.rule ? { source: r.rule.source, asOf: r.rule.asOf, old: stale.has(r.rule.id) } : {}) })),
  };
}

const offerIn = (role: { roleId: number; company: string; title: string }, t: Tracked): OfferIn => ({ roleId: role.roleId, company: role.company, title: role.title, at: t.offer!.at, ...(t.offer!.deadline ? { deadline: t.offer!.deadline } : {}), ...(t.offer!.terms ? { terms: t.offer!.terms } : {}) });

/** The terms as the form holds them: each with how they have it. */
function termsFrom(raw: unknown): OfferTerms {
  const b = (raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {}) as Record<string, unknown>;
  for (const [k, v] of Object.entries(b)) {
    const texts = typeof v === "string" ? [v] : Array.isArray(v) ? v : v && typeof v === "object" ? Object.values(v) : [];
    if (texts.length > 30 || texts.some((x) => typeof x === "string" && x.length > 500)) throw new HttpError(400, `That's too long: ${k === "other" ? "keep the other things short" : (TERM_NAMES as Record<string, string>)[k] ?? "the terms"}.`);
  }
  const { deadline: _, how: __, ...rest } = b;
  const r = OfferTerms.safeParse(rest);
  if (r.success) {
    if (r.data.start) dayOf(r.data.start.on, "The start date");
    return r.data;
  }
  const at = String(r.error.issues[0]?.path[0] ?? "");
  throw new HttpError(400, `Check ${at in TERM_NAMES ? `the ${TERM_NAMES[at as keyof typeof TERM_NAMES]}` : "the terms"}: something there isn't right.`);
}

const said = (terms: OfferTerms) => TERM_KEYS.filter((k) => terms[k] !== undefined);
/** Compared whatever order the fields came in. */
const same = (a: object | undefined, b: object | undefined) => JSON.stringify(Object.entries(a ?? {}).sort()) === JSON.stringify(Object.entries(b ?? {}).sort());

/** What the page's whole set of terms changes: only that is recorded, so the history says what moved. */
function changeFrom(t: Tracked, terms: OfferTerms, deadline: string | undefined, at: string): NewEvent | undefined {
  const was = t.offer?.terms;
  const moved = said(terms).filter((k) => !same(terms[k], was?.[k] && { ...was[k], how: (was[k] as { how?: string }).how ?? was.how ?? "told" }));
  const others = !same(terms.other, was?.other ?? []);
  const gone = [...(was ? said(was).filter((k) => terms[k] === undefined) : []), ...(others && was?.other.length ? ["other" as const] : []), ...(t.offer?.deadline && !deadline ? ["deadline" as const] : [])];
  const money = { ...(terms.currency && terms.currency !== was?.currency ? { currency: terms.currency } : {}), ...(terms.period && terms.period !== was?.period ? { period: terms.period } : {}) };
  const newDay = deadline !== t.offer?.deadline && deadline;
  const changes = moved.length > 0 || others || gone.length > 0 || !!newDay || (!!terms.base && Object.keys(money).length > 0);
  if (!changes) return undefined;
  const now = { ...money, ...Object.fromEntries(moved.map((k) => [k, terms[k]])), other: others ? terms.other : [] } as OfferTerms;
  return { kind: "offer", at, terms: now, ...(gone.length ? { gone } : {}), ...(newDay ? { deadline: newDay } : {}) };
}

/** The terms in plain lines, each with whether it's in writing. */
const linesOf = (terms: OfferTerms | undefined) =>
  terms ? termsText(terms).map((l) => ({ says: inWords(l.replace(/ \((?:told|written)\)$/, "")), ...(l.startsWith("Also: ") ? {} : { written: l.endsWith("(written)") }) })) : [];

async function oneView(store: Store, w: SearchWho, id: number) {
  const s = await setupFor(store, w, id);
  const t = await tracked(s.dir);
  const prefs = await prefsOf(w);
  return {
    role: s.role,
    state: t.state,
    seen: t.events.length,
    currency: prefs.salary?.currency ?? "GBP",
    offer: t.state === "offer" && t.offer ? { at: t.offer.at, deadline: t.offer.deadline, note: t.offer.note, terms: t.offer.terms, lines: linesOf(t.offer.terms), changes: t.offer.revisions.map((r) => ({ at: r.at, changed: r.changed.map((k) => TERM_NAMES[k]) })), ...offerView(offerOut(offerIn(s.role, t), prefs), prefs) } : null,
    cost: costEach(store, w.person, "offer-letter", () => 1),
    letterMax: LETTER_MAX,
    ...(await notesOn(store, w, s, t, prefs)),
  };
}

/** Accepted, and gone from the list of offers: their own employer may still offer more to keep them. */
const tookIt = (t: Tracked) => t.ended?.outcome === "accepted";

/** What the notes about this offer need: drafts not sent yet, and what to say before each kind. */
async function notesOn(store: Store, w: SearchWho, s: Awaited<ReturnType<typeof setupFor>>, t: Tracked, prefs: Preferences) {
  const terms = t.offer?.terms;
  const changed = t.events.filter((e) => e.kind === "offer").at(-1)?.recorded ?? "";
  const since = t.events.slice(t.events.map((e) => e.kind).lastIndexOf("reopen") + 1);
  const ask = prefs.salary?.ask;
  const sameMoney = prefs.salary?.currency === (terms?.currency ?? "GBP") && prefs.salary?.period === (terms?.period ?? "year");
  return {
    notes: (await notesView(store, s, t, t.state === "offer" ? OFFER_NOTE_KINDS : tookIt(t) ? (["counter-offer"] as const) : [])).map((n) => ({ ...n, ...(n.kind !== "counter-offer" && n.at < changed ? { outOfDate: true } : {}) })),
    noteCost: costEach(store, w.person, "offer-note", () => 1),
    accepted: tookIt(t),
    people: (await searchApps({ ...w, personDir: personDir(w.env, w.person) } as Parameters<typeof searchApps>[0])).find((a) => a.roleId === s.role.roleId)?.people ?? [],
    sent: since.flatMap((e) => (e.kind === "note-sent" && isOfferNoteKind(e.note) ? [{ kind: e.note, at: e.at }] : [])),
    asking: {
      money: { currency: terms?.currency ?? prefs.salary?.currency ?? "GBP", period: terms?.period ?? "year" },
      ...(ask !== undefined && sameMoney ? { yours: money(ask, prefs.salary?.currency) } : {}),
      otherOffers: (await offerFor(store, w, s)).offer.competing.length,
    },
    accepting: {
      told: terms ? TERM_KEYS.filter((k) => terms[k] !== undefined && howOf(terms, k) === "told").map((k) => TERM_NAMES[k]) : [],
      ...(terms?.conditions ? { conditional: terms.conditions.conditional } : {}),
      rule: UK_RULES.conditionalOffer.source,
    },
  };
}

const REASONS = ["market", "scope", "competing", "relational"] as const;

/** What they gave for a note about an offer, each held to what it can be. */
function givenFrom(body: Record<string, unknown>): { given: NonNullable<Draft["given"]>; reason?: Draft["reason"] } {
  const [to, told] = [words(body.to, 300), words(body.told, 2000)];
  const on = dayOf(body.on, "The day you'll answer by");
  const number = body.number;
  if (number !== undefined && number !== null && (typeof number !== "number" || !(number > 0) || number > 1e9)) throw new HttpError(400, "The pay you'll ask for should be a number.");
  const reason = REASONS.find((r) => r === body.reason);
  return {
    given: { ...(to ? { to } : {}), ...(told ? { told } : {}), ...(on ? { on } : {}), ...(typeof number === "number" ? { number } : {}), ...(typeof body.staying === "boolean" ? { staying: body.staying } : {}) },
    ...(reason ? { reason } : {}),
  };
}

async function listView(w: SearchWho) {
  const prefs = await prefsOf(w);
  const open = await openOffers(personDir(w.env, w.person), { store: storePath(w.env) });
  const c = compareOffers(open, prefs);
  const apps = await searchApps({ ...w, personDir: personDir(w.env, w.person) } as Parameters<typeof searchApps>[0]);
  return {
    offers: c.offers.map((o) => ({ roleId: o.roleId, company: o.company, title: o.title, at: o.at, deadline: o.deadline, ...(o.search !== w.search ? { otherSearch: o.search } : {}), hasTerms: !!o.terms && said(o.terms).length > 0, ...offerView(o, prefs) })),
    differences: c.tradeOffs.map((d) => ({ ...d, what: d.what.replace(/^equity/, "shares or options") })),
    missing: c.missing,
    priorities: prefs.priorities.length > 0,
    waiting: apps.filter((a) => a.tracked.state === "sent" || a.tracked.state === "in-process").map((a) => ({ roleId: a.roleId, company: a.company, title: a.title })),
  };
}

const canHaveOffer = (t: Tracked) => {
  if (t.state === "drafting") throw new HttpError(422, "Note that you've sent this application first.");
  if (t.state === "ended") throw new HttpError(422, "This application has ended. If it's started again, reopen it first.");
};

export const offerRoutes: Routes = async (req, url, { env, store }) => {
  if (url.pathname === "/api/offers" && req.method === "GET") return Response.json(await listView(searchWho(whoFromQuery(env, url))));
  const m = url.pathname.match(/^\/api\/offers\/(\d+)(?:\/(save|read|read\/upload|note))?$/);
  if (!m) return undefined;
  const id = Number(m[1]);
  if (req.method === "GET") return m[2] ? undefined : Response.json(await oneView(store, searchWho(whoFromQuery(env, url)), id));
  if (req.method !== "POST" || !m[2]) return undefined;

  const read = async (w: SearchWho, text: string) => {
    const letter = text.trim();
    if (letter.length > LETTER_MAX) throw new HttpError(422, `That's too long to read in one go. Paste only the offer and its terms, under ${LETTER_MAX.toLocaleString("en-GB")} characters.`);
    const s = await setupFor(store, w, id);
    const t = await tracked(s.dir);
    canHaveOffer(t);
    const ai = await aiFor(w);
    return taskFor(store, w)("offer-letter", `Reading the offer from ${s.role.company}`, async (x) => {
      x.step("Reading the letter's terms");
      const r = await readOfferLetter(ai, { letter, names: hideFor(s.pack, t), call: { signal: x.signal, onEvent: usageOnly(x) } });
      return { ...r, dropped: r.dropped.map((d) => ({ what: letterTermName(d.term), why: d.why })) };
    });
  };

  if (m[2] === "read/upload") {
    const w = searchWho(whoFromQuery(env, url));
    if (Number(req.headers.get("content-length") ?? 0) > MAX_PDF + 64 * 1024) throw new HttpError(413, "That file is too big (10 MB at most).");
    const data = await req.formData().catch(() => {
      throw new HttpError(400, "Send the file as a form upload.");
    });
    const file = data.get("file") as unknown;
    if (!(file instanceof File)) throw new HttpError(400, "Choose the PDF.");
    if (file.size > MAX_PDF) throw new HttpError(413, "That file is too big (10 MB at most).");
    const bytes = new Uint8Array(await file.arrayBuffer());
    if (new TextDecoder("latin1").decode(bytes.slice(0, 5)) !== "%PDF-") throw new HttpError(422, "That isn't a PDF. Save the letter as a PDF, or paste its words instead.");
    const dir = await mkdtemp(join(tmpdir(), "ojs-offer-"));
    let text: string;
    try {
      await writeFile(join(dir, "offer.pdf"), bytes, { mode: 0o600 });
      text = (await extractText(join(dir, "offer.pdf"))).text;
    } catch {
      throw new HttpError(422, "There are no words to read in that PDF (it may be pictures). Paste the letter's words instead.");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
    return read(w, text);
  }

  const body = await jsonBody(req);
  const w = searchWho(who(env, body.person, body.search));
  if (m[2] === "read") {
    const text = words(body.text, LETTER_MAX);
    if (!text) throw new HttpError(400, "Paste the letter first.");
    return read(w, text);
  }

  const s = await setupFor(store, w, id);
  if (m[2] === "note") {
    const kind = body.kind;
    if (typeof kind !== "string" || !isOfferNoteKind(kind)) throw new HttpError(400, "Say which note.");
    const about = await offerFor(store, w, s);
    if (!(kind === "counter-offer" && tookIt(about.tracked))) {
      canHaveOffer(about.tracked);
      if (about.tracked.state !== "offer") throw new HttpError(422, "Put in the offer first.");
    }
    const g = givenFrom(body);
    const missing = offerNoteNeeds({ kind, ...g, ...about });
    if (missing) throw new HttpError(400, `First, ${missing}.`);
    const ai = await aiFor(w);
    const samples = await samplesFor(w, s);
    return taskFor(store, w)("offer-note", `Writing ${THE[kind]} for ${s.role.title} at ${s.role.company}`, async (run) => {
      run.step(`${ai.id} is writing from what you said`);
      const r = await writeOfferNote(ai, { kind, pack: s.pack, ...g, ...about, samples, check: (d) => checkNoteFor(store, w, s, d), call: { signal: run.signal, onEvent: usageOnly(run) }, onStep: (x) => run.step(x) });
      return { version: (await keep(store, w, s, r.draft, ai.id)).version };
    });
  }
  // The terminal agent records things too: nothing goes on top of what this page hasn't shown.
  if ((await readTrack(s.dir)).length !== body.seen) throw new HttpError(409, "Something else has been recorded since this page loaded. Reload to see it.", { stale: true });
  const t = await tracked(s.dir);
  canHaveOffer(t);
  const at = dayOf(body.at, "The day it happened", { past: true }) ?? today();
  const deadline = dayOf(body.deadline, "The day they need an answer by");
  const terms = termsFrom(body.terms);
  if (!t.offer && !said(terms).length && !terms.other.length) throw new HttpError(400, "Fill in at least one thing they've offered.");
  const event = changeFrom(t, terms, deadline, at);
  if (!event) throw new HttpError(422, "Nothing has changed.");
  await recordEvent(s.dir, event).catch(plainly);
  return Response.json(await oneView(store, w, id));
};
