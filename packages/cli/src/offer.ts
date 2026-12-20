import { readFile } from "node:fs/promises";
import {
  againstText,
  compareOffers,
  dueFor,
  equityText,
  isOfferNoteKind,
  money,
  NOTE_KINDS,
  OFFER_DRAFT_RULES,
  OFFER_DRAFT_YAML_EXAMPLE,
  OFFER_NOTE_KINDS,
  OFFER_YAML_EXAMPLE,
  offerDraftContext,
  offerOut,
  type OfferOut,
  openOffers,
  parseOfferChange,
  personDir,
  preferencesFor,
  type Raise,
  recordEvent,
  RULES,
  searchDir,
  SourceError,
  staleRules,
  termsText,
  today,
  tracked,
  trackText,
  type Tracked,
} from "@ojs/core";
import { applyCommand } from "./apply.ts";
import { appFor, type App, who } from "./track.ts";

type Out = (human: string, data: unknown) => void;

interface Flags {
  yaml?: string;
  file?: string;
  kind?: string;
  deadline?: string;
  note?: string;
  on?: string;
  json?: boolean;
  [k: string]: unknown;
}

export const OFFER_HELP = `Offers (the person decides; nothing is sent by ojs):
  offer                           Their open offers, across every search
  offer <id>                      One offer: its terms, guaranteed pay against their own numbers, and what's worth
                                  raising (pension on a band, holiday with bank holidays, probation, a non-compete…)
  offer <id> --yaml|--file [--deadline <date>] [--note …] [--on <date>]   Record the offer's terms (or a revised
                                  offer: terms given replace those, null takes one off, the rest stay), each told or written
  offer compare                   Open offers side by side: each against their numbers, then the trade-offs in the
                                  order of their priorities. No score, no winner; equity never counts
  offer <id> draft --kind ${OFFER_NOTE_KINDS.join("|")}
                                  What a note about the offer draws on, and how to write it; with --file, the draft
                                  is checked (another offer only when one is recorded, current pay only when they
                                  choose, a counter with one number and a reason) and kept like any note
  offer rules                     The rules offers are checked against, with their sources and when each was checked
`;

const idOf = (s: string | undefined, usage: string) => {
  const id = Number.parseInt(s ?? "", 10);
  if (!(id > 0) || String(id) !== s) throw new SourceError(`usage: ojs offer ${usage} (the job's roleId: ojs track lists them)`);
  return id;
};

async function input(f: Flags): Promise<string | undefined> {
  if (f.yaml) return f.yaml;
  if (f.file) return readFile(f.file, "utf8").catch(() => { throw new SourceError(`couldn't read ${f.file}`); });
  return undefined;
}

async function prefs() {
  const w = who();
  let folder: string | null = null;
  try {
    folder = searchDir(undefined, w.person);
  } catch {
    // no search: their usual preferences
  }
  return (await preferencesFor(personDir(undefined, w.person), folder)).preferences;
}

function staleText(): string[] {
  const stale = staleRules(today());
  return stale.length ? ["", `Rules last checked over six months ago (check the source before relying on them): ${stale.map((r) => `${r.id} (${r.asOf}, ${r.source})`).join("; ")}`] : [];
}

const raiseLines = (r: Raise[]) => r.map((x) => `  ${x.level === "raise" ? "raise" : "know "} ${x.text}${x.rule ? ` [${x.rule.source}, as of ${x.rule.asOf}]` : ""}`);

function valueLines(o: OfferOut): string[] {
  const v = o.value;
  const c = v.currency;
  const lines: string[] = [];
  if (v.guaranteed !== undefined) {
    lines.push(`Guaranteed pay: ${money(v.guaranteed, c)} a ${v.period}${v.bonusGuaranteed ? ` (base ${money(v.base!, c)} plus a guaranteed bonus of ${money(v.bonusGuaranteed, c)})` : ""}`);
    if (o.against.length) lines.push(`  ${againstText(o.against, c)}`);
    if (o.againstNote) lines.push(`  ${o.againstNote}`);
  }
  if (v.pension) lines.push(`Employer pension: ${"amount" in v.pension ? `${money(v.pension.amount, c)} a year (on ${v.pension.on === "band" ? "the auto-enrolment band" : "the whole salary"})` : `${money(v.pension.band, c)} a year if on the band, ${money(v.pension.full, c)} if on the whole salary`}`);
  if (v.total !== undefined && v.pension) lines.push(`Guaranteed pay and pension: ${money(v.total, c)} a year`);
  if (v.bonusTarget !== undefined) lines.push(`Target bonus: up to ${money(v.bonusTarget, c)}, not guaranteed, not counted`);
  if (v.daysOff !== undefined) lines.push(`Days off: ${v.daysOff} a year with bank holidays`);
  if (v.equity) lines.push(`Equity, never counted: ${equityText(v)}`);
  return lines;
}

export async function offerCommand(args: string[], f: Flags, out: Out): Promise<void> {
  const [first, ...rest] = args;
  if (first === undefined || first === "list") return listCommand(out);
  if (first === "compare") return compareCommand(out);
  if (first === "rules") return rulesCommand(out);
  const id = idOf(first, "<id> [draft --kind …]");
  const app = appFor(id, who());
  if (rest[0] === "draft") return draftCommand(app, f, out);
  if (rest.length) throw new SourceError(`unknown "offer <id> ${rest[0]}". It takes draft, or --yaml to record the terms`);
  const text = await input(f);
  if (text !== undefined || f.deadline !== undefined) return recordCommand(app, text, f, out);
  return showCommand(app, out);
}

async function listCommand(out: Out): Promise<void> {
  const offers = await openOffers(personDir(undefined, who().person));
  const human = offers.length
    ? [`${offers.length} open offer${offers.length === 1 ? "" : "s"}:`, ...offers.map((o) => `  ${o.roleId}  ${o.company}${o.title ? `, ${o.title}` : ""} (${o.search}) since ${o.at}${o.deadline ? `, answer by ${o.deadline}` : ""}${o.terms?.base ? "" : "; terms not recorded yet"}`)]
    : ["No open offers. When one comes: ojs offer <id> --yaml '…' with every term they were given."];
  out(human.join("\n"), { offers, staleRules: staleRules(today()) });
}

function offerOf(app: App, t: Tracked) {
  return { roleId: app.roleId, company: app.company, title: app.title, at: t.offer!.at, ...(t.offer!.deadline ? { deadline: t.offer!.deadline } : {}), ...(t.offer!.terms ? { terms: t.offer!.terms } : {}) };
}

async function showCommand(app: App, out: Out): Promise<void> {
  const t = await tracked(app.dir);
  if (!t.offer || t.state !== "offer") {
    const why = t.state === "ended" ? `this application ended (${t.ended!.outcome})` : "no offer is recorded";
    return out(`${app.company}, ${app.title}: ${why}. When one comes: ojs offer ${app.roleId} --yaml '…'\n\n${OFFER_YAML_EXAMPLE}`, { roleId: app.roleId, offer: null, state: t.state, yamlExample: OFFER_YAML_EXAMPLE });
  }
  const o = offerOut(offerOf(app, t), await prefs());
  const human = [`${app.company}, ${app.title}: an offer since ${t.offer.at}${t.offer.deadline ? `, answer by ${t.offer.deadline}` : ""}.`];
  if (!t.offer.terms) human.push("", "No terms recorded yet: ask for every term they were given (pay, bonus, pension and on what, holiday and bank holidays, office days, probation, notice, start, equity, any non-compete), then:", `ojs offer ${app.roleId} --yaml '…'`, "", OFFER_YAML_EXAMPLE);
  else {
    human.push("", ...termsText(t.offer.terms), "", ...valueLines(o));
    if (t.offer.revisions.length) human.push("", ...t.offer.revisions.map((r) => `Changed ${r.at}: ${r.changed.join(", ")}`));
    if (o.raise.length) human.push("", "Worth raising or knowing:", ...raiseLines(o.raise));
  }
  human.push(...staleText());
  out(human.join("\n"), { roleId: app.roleId, company: app.company, title: app.title, offer: t.offer, value: o.value, against: o.against, ...(o.againstNote ? { againstNote: o.againstNote } : {}), raise: o.raise, staleRules: staleRules(today()), yamlExample: OFFER_YAML_EXAMPLE });
}

async function recordCommand(app: App, text: string | undefined, f: Flags, out: Out): Promise<void> {
  const { terms, gone } = text !== undefined ? parseOfferChange(text) : { terms: undefined, gone: [] };
  const r = await recordEvent(app.dir, { kind: "offer", ...(f.on ? { at: f.on } : {}), ...(f.deadline ? { deadline: f.deadline } : {}), ...(f.note ? { note: f.note } : {}), ...(terms ? { terms } : {}), ...(gone.length ? { gone } : {}) });
  const o = offerOut(offerOf(app, r.tracked), await prefs());
  const coming = dueFor(r.tracked).filter((d) => d.kind === "offer-deadline");
  const human = [
    `${app.company}, ${app.title}: offer recorded (${r.event.at}).`,
    ...r.hints.map((h) => `Note: ${h}`),
    "",
    ...trackText(r.tracked),
    ...(r.tracked.offer?.terms ? ["", ...termsText(r.tracked.offer.terms), "", ...valueLines(o)] : []),
    ...(o.raise.length ? ["", "Worth raising or knowing:", ...raiseLines(o.raise)] : []),
    ...staleText(),
  ];
  out(human.join("\n"), { roleId: app.roleId, recorded: r.event, hints: r.hints, offer: r.tracked.offer, value: o.value, against: o.against, raise: o.raise, coming });
}

async function compareCommand(out: Out): Promise<void> {
  const offers = await openOffers(personDir(undefined, who().person));
  const p = await prefs();
  if (!offers.length) return out("No open offers to compare.", { offers: [], tradeOffs: [] });
  const c = compareOffers(offers, p);
  const human: string[] = [];
  for (const o of c.offers) human.push(`${o.company}${o.title ? `, ${o.title}` : ""} (${o.roleId}):`, ...valueLines(o).map((l) => `  ${l}`), ...(o.raise.length ? ["  Worth raising:", ...raiseLines(o.raise.filter((x) => x.level === "raise")).map((l) => `  ${l}`)] : []), "");
  if (offers.length > 1) {
    human.push(p.priorities.length ? "How they differ, in the order of their priorities:" : "How they differ (no priorities set: ask what matters most):");
    for (const t of c.tradeOffs) human.push(`  ${t.what}${t.priority ? ` [${t.priority}]` : ""}: ${t.difference ?? t.values.map((v) => `${v.company} ${v.text}`).join("; ")}`);
    if (!c.tradeOffs.length) human.push("  Nothing to compare yet: record more of each offer's terms.");
  } else human.push("Only one open offer: nothing to compare it with. Weigh it against their own numbers above.");
  if (c.missing.length) human.push("", ...c.missing.map((m) => `Not recorded for ${m.company}: ${m.terms.join(", ")}`));
  human.push("", "No score and no winner: what matters is theirs to weigh.", ...staleText());
  out(human.join("\n"), { ...c, priorities: p.priorities, staleRules: staleRules(today()) });
}

function rulesCommand(out: Out): void {
  const stale = new Set(staleRules(today()).map((r) => r.id));
  const human = ["Rules offers are checked against (UK, offers in GBP):", ...RULES.map((r) => `  ${r.id}: ${r.what}. ${r.why}.${r.from ? ` From ${r.from}.` : ""}\n     ${r.source} (checked ${r.asOf}${stale.has(r.id) ? ", over six months ago: check it" : ""})`)];
  out(human.join("\n"), { rules: RULES, stale: [...stale] });
}

async function draftCommand(app: App, f: Flags, out: Out): Promise<void> {
  const kind = f.kind;
  if (kind === "adjustments") throw new SourceError(`a request for adjustments is about the interview: ojs interview adjustments ${app.roleId}`);
  if (!kind || !isOfferNoteKind(kind)) throw new SourceError(`which note? --kind ${OFFER_NOTE_KINDS.join("|")}`);
  if (f.file || f.yaml) return applyCommand(["draft", String(app.roleId)], f as never, out);
  const w = who();
  const t = await tracked(app.dir);
  const ctx = await offerDraftContext(personDir(undefined, w.person), searchDir(undefined, w.person), app.roleId, t);
  const rules = OFFER_DRAFT_RULES[kind];
  const o = t.offer && t.state === "offer" ? offerOut(offerOf(app, t), await prefs()) : undefined;
  if (kind !== "counter-offer" && !o) throw new SourceError(`no offer is recorded for ${app.company}: record it first (ojs offer ${app.roleId} --yaml '…')`);
  const s = ctx.salary;
  const numbers = [s?.ask ? `ask ${money(s.ask, s.currency)}` : "", s?.target ? `target ${money(s.target, s.currency)}` : "", s?.min ? `minimum ${money(s.min, s.currency)} (theirs: never in a note)` : ""].filter(Boolean);
  const human = [
    `${app.company}, ${app.title}: a note (${kind}).`,
    "",
    rules,
    ...(o?.value.guaranteed !== undefined ? ["", ...valueLines(o)] : []),
    ...(numbers.length ? ["", `Their numbers: ${numbers.join(", ")}`] : []),
    "",
    ctx.competing.length ? `Other offers recorded (only these may be mentioned, and only if they want to): ${ctx.competing.map((c) => c.company).join(", ")}` : "No other offer is recorded: the note can't mention one.",
    "Their current pay is never mentioned unless they choose to (currentPay: shared).",
    ...(kind === "counter" ? ["", "Market pay: ojs pay <role> --where <place> (levels.fyi, US dollars, from pay people added), or the ad's range from ojs jobs facts. Negotiating is normal: hiring managers withdrew about 6% of offers after a candidate negotiated. Suggest it; never push."] : []),
    "",
    "Hand it back as YAML, like this:",
    OFFER_DRAFT_YAML_EXAMPLE.replace("kind: counter", `kind: ${kind}`),
    "",
    `Check and keep it with: ojs offer ${app.roleId} draft --kind ${kind} --file <path>. Once sent, by them: ojs track ${app.roleId} sent-note --note ${kind}`,
  ];
  out(human.join("\n"), { roleId: app.roleId, kind, rules, offer: t.offer ?? null, value: o?.value, against: o?.against, competing: ctx.competing, salary: s ? { ask: s.ask, target: s.target, min: s.min, currency: s.currency, period: s.period } : null, noteKinds: NOTE_KINDS, yamlExample: OFFER_DRAFT_YAML_EXAMPLE.replace("kind: counter", `kind: ${kind}`) });
}
