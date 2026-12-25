import { readFile } from "node:fs/promises";
import {
  activePerson,
  activeSearch,
  addSearchCompany,
  allCompanies,
  askForCompanies,
  BOARD_SOURCES,
  companiesMet,
  type Company,
  companyHiring,
  companyJobs,
  companyNameKey,
  dropSearchCompany,
  findCompanies,
  itemLabel,
  loadConfig,
  maybeSameCompany,
  openStore,
  parseSuggestions,
  type PlanItem,
  planFor,
  publicWebsite,
  reachCompany,
  type Reached,
  resolveProvider,
  saveSuggestions,
  type SearchCompany,
  searchCompanies,
  searchCompany,
  settleBoard,
  SEARCH_SOURCES,
  type SearchWho,
  SourceError,
  sourcesNaming,
  type Store,
  storePath,
  suggestContext,
  suggestPrompt,
  SUGGEST_RULES,
  SUGGEST_YAML_EXAMPLE,
  updateSearchCompany,
  type SponsorChecker,
  sponsorsFor,
} from "@ojs/core";
import { sponsorLines, sponsorView } from "./sponsors.ts";

type Out = (human: string, data: unknown) => void;

export const COMPANIES_HELP = `Companies (a profile for every company the job sources mention):
  companies                       Every company met so far, most open jobs first: where its jobs are listed,
                                  and its boards at hiring systems. --limit <n> caps the list
  company <name>                  One company: the names it goes by, its boards and pages, when it was first
                                  and last seen, and its jobs (--closed adds the ones that have closed).
                                  Its own board can then be read directly with jobs fetch
  companies suggest               Companies worth looking at for this search, whether or not they've advertised:
                                  the question for your agent. --yaml '<list>' or --file <path> saves its answer;
                                  --judge has the configured AI answer (its light model)
  companies list                  This search's companies: suggested, kept and dropped, and how each one's jobs are reached
  companies keep <name>           Keep one (on the list or not): looks for its own job board, else searches job boards
                                  for its name, and puts that in the plan. [--link <website>] [--why "…"]
                                  [--where <place>] [--country <code>]
                                  --board or --not-board <source>:<board> answers "is this its board?"
  companies drop <name>           Not for them: stops looking for its jobs, and it's never suggested again
                                  (--no-fetch with suggest or keep opens no websites)
`;

interface Flags {
  limit?: string;
  closed?: boolean;
  yaml?: string;
  file?: string;
  judge?: boolean;
  provider?: string;
  link?: string;
  why?: string[];
  where?: string;
  country?: string;
  board?: string;
  "not-board"?: string;
  "no-fetch"?: boolean;
}

/** The pages a company's keys stand for, and how to read its boards. */
function where(c: Company): { boards: { source: string; board: string; fetch: string }[]; pages: { source: string; url: string }[] } {
  const boards = c.keys.filter((k) => BOARD_SOURCES[k.kind]).map((k) => ({ source: k.kind, board: k.value, fetch: `ojs jobs fetch ${k.kind} ${k.value}` }));
  const pages = c.keys.filter((k) => k.kind === "linkedin").map((k) => ({ source: k.kind, url: `https://www.linkedin.com/company/${k.value}` }));
  return { boards, pages };
}

const day = (iso: string) => iso.slice(0, 10);

async function companiesList(f: Flags, out: Out): Promise<void> {
  const limit = f.limit ? Number.parseInt(f.limit, 10) : undefined;
  if (limit !== undefined && !(limit > 0)) throw new SourceError("--limit takes a number above 0");
  const store = openStore(storePath());
  try {
    const hiring = companyHiring(store);
    const list = allCompanies(store)
      .map((c) => ({ c, h: hiring.get(c.id) ?? { companyId: c.id, openJobs: 0, closedJobs: 0, sources: [] } }))
      .sort((a, b) => b.h.openJobs - a.h.openJobs || a.c.name.localeCompare(b.c.name));
    const shown = limit ? list.slice(0, limit) : list;
    const rows = shown.map(({ c, h }) => ({ slug: c.slug, name: c.name, ...(c.names.length > 1 ? { alsoCalled: c.names.filter((n) => n !== c.name) } : {}), openJobs: h.openJobs, closedJobs: h.closedJobs, listedOn: h.sources, boards: where(c).boards.map((b) => `${b.source}:${b.board}`), firstSeen: c.firstSeen, lastSeen: c.lastSeen }));
    const human = list.length
      ? [
          `${list.length} compan${list.length === 1 ? "y" : "ies"} met so far${shown.length < list.length ? ` (the first ${shown.length})` : ""}:`,
          "",
          ...rows.map((r) => `  ${r.name.padEnd(28)} ${String(r.openJobs).padStart(4)} open  ${r.listedOn.join(", ") || "none open"}${r.boards.length ? `  (board: ${r.boards.join(", ")})` : ""}`),
          "",
          "One company: ojs company <name>",
        ]
      : ["No companies yet: jobs fetch, jobs search and jobs from create one for each company they meet."];
    out(human.join("\n"), { total: list.length, shown: rows.length, companies: rows });
  } finally {
    store.close();
  }
}

async function companyShow(name: string | undefined, f: Flags, out: Out): Promise<void> {
  if (!name?.trim()) throw new SourceError("usage: ojs company <name>. ojs companies lists them");
  const store = openStore(storePath());
  try {
    const found = findCompanies(store, name);
    if (!found.length) throw new SourceError(`no company called "${name}" yet. ojs companies lists the ones met so far`);
    // One name for several companies (two "Atlas" with different boards): say which is which.
    const exact = found.filter((c) => c.slug === name.trim().toLowerCase());
    const picked = exact.length === 1 ? exact : found;
    if (picked.length > 1) {
      const options = picked.map((c) => ({ slug: c.slug, name: c.name, boards: where(c).boards.map((b) => `${b.source}:${b.board}`) }));
      return out(
        [`${picked.length} companies go by "${name}". Pick one by its short name:`, ...options.map((o) => `  ojs company ${o.slug}${o.boards.length ? `  (board: ${o.boards.join(", ")})` : ""}`)].join("\n"),
        { ambiguous: true, companies: options },
      );
    }
    const c = picked[0]!;
    // Picked by short name while others share its name: say so, so the other isn't missed.
    const others = found.filter((o) => o.id !== c.id).map((o) => o.slug);
    const h = companyHiring(store, [c.id]).get(c.id) ?? { companyId: c.id, openJobs: 0, closedJobs: 0, sources: [] };
    const jobs = companyJobs(store, c.id, { closed: !!f.closed });
    const { boards, pages } = where(c);
    const human = [
      c.name,
      ...(c.names.length > 1 ? [`  Also seen as: ${c.names.filter((n) => n !== c.name).join(", ")}`] : []),
      `  First seen ${day(c.firstSeen)}, last seen ${day(c.lastSeen)}`,
      `  ${h.openJobs} open job${h.openJobs === 1 ? "" : "s"}${h.sources.length ? ` (listed on ${h.sources.join(", ")})` : ""}${h.closedJobs ? `, ${h.closedJobs} closed` : ""}`,
      ...boards.map((b) => `  Its board on ${b.source}: ${b.fetch}`),
      ...pages.map((p) => `  ${p.source}: ${p.url}`),
      ...(boards.length ? [] : ["  Its own board isn't known yet: jobs come from job boards only."]),
      ...(others.length ? [`  Another company goes by this name too: ${others.map((o) => `ojs company ${o}`).join(", ")}`] : []),
      "",
      ...jobs.flatMap((j) => [
        `  ${j.title}${j.closedAt ? `  (closed ${day(j.closedAt)})` : ""}`,
        `      ${[...new Set(j.ads.flatMap((a) => a.locations))].slice(0, 3).join("; ") || "no location given"} · ${[...new Set(j.ads.map((a) => a.source))].join(", ")} · found ${day(j.firstSeen)}`,
        `      ${j.ads[0]!.url}`,
      ]),
    ];
    out(human.join("\n").trimEnd(), {
      slug: c.slug,
      name: c.name,
      names: c.names,
      ...(c.logo ? { logo: c.logo } : {}),
      firstSeen: c.firstSeen,
      lastSeen: c.lastSeen,
      boards,
      pages,
      openJobs: h.openJobs,
      closedJobs: h.closedJobs,
      listedOn: h.sources,
      ...(others.length ? { sameNameAs: others } : {}),
      jobs,
    });
  } finally {
    store.close();
  }
}

export async function companiesCommand(cmd: "companies" | "company", rest: string[], f: Flags, out: Out): Promise<void> {
  if (cmd === "company") return companyShow(rest.join(" "), f, out);
  const [sub, ...args] = rest;
  switch (sub) {
    case undefined:
      return companiesList(f, out);
    case "suggest":
      return suggest(f, out);
    case "list":
      return forSearch(f, out);
    case "keep":
      return keep(args.join(" "), f, out);
    case "drop":
      return drop(args.join(" "), out);
    default:
      throw new SourceError(`unknown subcommand "companies ${sub}". One company: ojs company ${rest.join(" ")}. Run \`ojs help\`.`);
  }
}

function who(): SearchWho {
  let person: string;
  try {
    person = activePerson();
  } catch {
    throw new SourceError("no one is set up in this workspace yet: `ojs person add <name>`");
  }
  const search = activeSearch(undefined, person);
  if (!search) throw new SourceError("which search? Companies are listed per search: `ojs search use <name>`, or --search");
  return { env: process.env, person, search };
}

const SITE = { found: "website found", unchecked: "website not checked", mismatch: "its website doesn't name it" } as const;

const sourceName = (i: PlanItem) => (i.kind === "board" ? BOARD_SOURCES[i.source]?.name : SEARCH_SOURCES[i.source]?.name) ?? i.source;

function companyView(store: Store, c: SearchCompany, items: PlanItem[], sponsors?: SponsorChecker) {
  const mine = items.filter((i) => c.companyId !== undefined && i.companyId === c.companyId);
  const maybe = maybeSameCompany(store, c, mine);
  const kept = c.status === "kept" ? c.reached : undefined;
  const sponsor = c.status === "kept" ? (sponsors?.forCompany([c.name]) ?? []) : [];
  return {
    name: c.name,
    status: c.status,
    from: c.origin,
    ...(c.why ? { why: c.why } : {}),
    ...(c.website ? { website: c.website } : {}),
    ...(c.site ? { site: c.site } : {}),
    ...(c.status === "kept" ? { looksOn: mine.map((i) => ({ item: i.id, label: itemLabel(i, sourceName(i)), ...(i.lastRun ? { lastRun: i.lastRun } : {}), ...(i.lastNew !== undefined ? { lastNew: i.lastNew } : {}), ...(i.lastCounts ? { lastCounts: i.lastCounts } : {}), ...(i.lastError ? { lastError: i.lastError } : {}) })) } : {}),
    ...(kept?.maybeBoards.length ? { maybeBoards: kept.maybeBoards.map((b) => ({ ...b, addWith: boardAnswer(c.name, b, true), notWith: boardAnswer(c.name, b, false) })) } : {}),
    ...(kept?.careersPage ? { careersPage: kept.careersPage } : {}),
    ...(kept?.needs ? { needs: kept.needs } : {}),
    ...(maybe.length ? { maybeSame: maybe.map((n) => ({ name: n, same: `ojs contacts same "${c.name}" "${n}"`, different: `ojs contacts different "${c.name}" "${n}"` })) } : {}),
    ...(sponsor.length ? { sponsor: sponsor.map((a) => sponsorView(c.name, a)) } : {}),
  };
}

const suggestedLines = (cs: SearchCompany[]) => cs.flatMap((c) => [`  ${c.name}  (${SITE[c.site ?? "unchecked"]})${c.website ? `  ${c.website}` : ""}`, ...(c.why ? [`      ${c.why}`] : [])]);

async function suggest(f: Flags, out: Out): Promise<void> {
  const w = who();
  const store = openStore(storePath());
  try {
    const c = await suggestContext(store, w);
    const answer = f.yaml ?? (f.file ? await readFile(f.file, "utf8").catch(() => { throw new SourceError(`couldn't read ${f.file}`); }) : undefined);
    const met = companiesMet(store, w);
    if (answer === undefined && !f.judge) {
      const prompt = suggestPrompt(c);
      return out(
        ["For your agent to answer (or --judge has the configured AI do it):", "", SUGGEST_RULES, "", prompt, "", "Save the answer: ojs companies suggest --yaml '<list>'", SUGGEST_YAML_EXAMPLE].join("\n"),
        { question: SUGGEST_RULES, prompt, yamlExample: SUGGEST_YAML_EXAMPLE, saveWith: "ojs companies suggest --file <path>", met },
      );
    }
    let by = "agent";
    let list;
    if (answer !== undefined) list = parseSuggestions(answer);
    else {
      const ai = resolveProvider(await loadConfig(), f.provider, process.env, { light: true });
      by = ai.id;
      process.stderr.write(`Asking ${ai.id} for companies…\n`);
      list = await askForCompanies(ai, c);
    }
    const r = await saveSuggestions(store, w, list, { read: !f["no-fetch"] });
    out(
      [
        r.added.length ? `${r.added.length} suggested. These are ideas, not checked facts: whether each one is really there and hiring is still to find out.` : "Nothing new to suggest.",
        "",
        ...suggestedLines(r.added),
        ...(r.already.length ? ["", `On the list already: ${r.already.join(", ")}`] : []),
        ...(r.added.length ? ["", "Keep or drop each one: ojs companies keep <name>, ojs companies drop <name>"] : []),
      ].join("\n").trimEnd(),
      { by, checked: false, added: r.added.map((x) => companyView(store, x, [])), already: r.already, met },
    );
  } finally {
    store.close();
  }
}

async function forSearch(_f: Flags, out: Out): Promise<void> {
  const w = who();
  const store = openStore(storePath());
  try {
    const items = planFor(store, w)?.items ?? [];
    const all = searchCompanies(store, w);
    const sponsors = await sponsorsFor(store, w);
    const of = (s: SearchCompany["status"]) => all.filter((c) => c.status === s);
    const views = Object.fromEntries((["kept", "suggested", "dropped"] as const).map((s) => [s, of(s).map((c) => companyView(store, c, items, sponsors))])) as Record<SearchCompany["status"], ReturnType<typeof companyView>[]>;
    const met = companiesMet(store, w);
    const human = all.length
      ? [
          `${w.person}'s "${w.search}" companies`,
          ...(views.kept.length ? ["", "Kept:"] : []),
          ...views.kept.flatMap((c) => [
            `  ${c.name}`,
            ...(c.looksOn!.length ? c.looksOn!.map((l) => `      ${l.label}${l.lastError ? `  (failed: ${l.lastError})` : l.lastRun ? `  (${l.lastNew ?? 0} new)` : "  (not looked yet)"}`) : [`      No way to its jobs yet${c.website ? `: look at ${c.website}` : ""}`]),
            ...(c.maybeBoards ?? []).map((b) => `      Is this its board? ${b.company} on ${b.source}, ${b.jobs} job${b.jobs === 1 ? "" : "s"}. ${b.addWith}, or ${b.notWith}`),
            ...(c.maybeSame ?? []).map((m) => `      Is "${m.name}" the same company? ${m.same}, or ${m.different}`),
            ...(c.sponsor ?? []).flatMap((a) => sponsorLines(c.name, a)).map((l) => `      ${l}`),
          ]),
          ...(views.suggested.length ? ["", "Suggested, not checked:"] : []),
          ...suggestedLines(of("suggested")),
          ...(views.dropped.length ? ["", `Dropped: ${views.dropped.map((c) => c.name).join(", ")}`] : []),
        ]
      : ["No companies for this search yet: ojs companies suggest, or ojs companies keep <name>."];
    if (met.length) human.push("", `Met in job ads, not on the list: ${met.map((m) => `${m.name} (${m.jobs})`).join(", ")}`);
    out(human.join("\n"), { ...views, met });
  } finally {
    store.close();
  }
}

const boardAnswer = (name: string, b: { source: string; board: string }, theirs: boolean) => `ojs companies keep "${name}" ${theirs ? "--board" : "--not-board"} ${b.source}:${b.board}`;

function reachedLines(r: Reached): string[] {
  const c = r.company;
  return [
    r.how === "none" ? `Kept ${c.name}. There's no way to look for its jobs by itself yet${r.careersPage || c.website ? `: ${r.careersPage ?? c.website}` : "."}` : `Kept ${c.name}. The plan now looks for its jobs:`,
    ...(r.how === "none" ? [] : r.items.map((i) => `  ${itemLabel(i, sourceName(i))}`)),
    ...r.maybeBoards.map((b) => `  Is this its board? ${b.company} on ${b.source}, ${b.jobs} job${b.jobs === 1 ? "" : "s"}. If so: ${boardAnswer(c.name, b, true)}. If not: ${boardAnswer(c.name, b, false)}`),
    ...r.notes.map((n) => `  ${n}`),
    ...(r.needs ? [`  Say which with: ojs companies keep "${c.name}" --country <code, like gb>`] : []),
  ];
}

async function keep(name: string, f: Flags, out: Out): Promise<void> {
  if (!companyNameKey(name)) throw new SourceError('usage: ojs companies keep <name> [--link <website>] [--why "…"] [--where <place>] [--country <code>]');
  const w = who();
  const website = f.link ? publicWebsite(f.link) : undefined;
  if (f.link && !website) throw new SourceError(`"${f.link}" isn't a public web address`);
  const country = f.country?.trim().toLowerCase();
  if (country && !/^[a-z]{2}$/.test(country)) throw new SourceError("--country takes a two-letter code, like gb");
  const why = f.why?.join(" ").trim();
  const store = openStore(storePath());
  try {
    const on = (await loadConfig()).jobBoardsOn;
    const more = { ...(website ? { website } : {}), ...(why ? { why } : {}) };
    let entry = searchCompany(store, w, name);
    const answer = f.board ?? f["not-board"];
    if (answer !== undefined) {
      const at = answer.indexOf(":");
      if (at < 1) throw new SourceError("--board and --not-board take <source>:<board>, like greenhouse:acme");
      if (!entry) throw new SourceError(`"${name}" isn't on this search's list: ojs companies list`);
      const c = await settleBoard(store, w, entry, { source: answer.slice(0, at), board: answer.slice(at + 1) }, f.board !== undefined);
      return out(f.board !== undefined ? `Noted. The plan now reads that board for ${c.name}'s jobs.` : `Noted: that isn't ${c.name}'s board. It won't be asked about again.`, { company: companyView(store, c, planFor(store, w)?.items ?? []) });
    }
    if (entry) {
      // Their own address for it: they know it from somewhere other than an ad.
      updateSearchCompany(store, entry.id, { ...more, ...(website ? { origin: "person" } : {}) });
      entry = searchCompany(store, w, name)!;
    } else entry = addSearchCompany(store, w, { name, origin: !website && sourcesNaming(store, name).length ? "ads" : "person", ...more }).entry;
    const r = await reachCompany(store, w, entry, { on, read: !f["no-fetch"], ...(f.where ? { where: f.where } : {}), ...(country ? { country } : {}) });
    const items = planFor(store, w)?.items ?? [];
    out(reachedLines(r).join("\n"), {
      company: companyView(store, r.company, items),
      how: r.how,
      looksOn: r.items.map((i) => ({ item: i.id, label: itemLabel(i, sourceName(i)) })),
      maybeBoards: r.maybeBoards.map((b) => ({ ...b, addWith: boardAnswer(r.company.name, b, true), notWith: boardAnswer(r.company.name, b, false) })),
      ...(r.careersPage ? { careersPage: r.careersPage } : {}),
      ...(r.needs ? { needs: r.needs } : {}),
      notes: r.notes,
    });
  } finally {
    store.close();
  }
}

function drop(name: string, out: Out): void {
  const w = who();
  const store = openStore(storePath());
  try {
    const entry = name.trim() ? searchCompany(store, w, name) : undefined;
    if (!entry) throw new SourceError(name.trim() ? `"${name}" isn't on this search's list: ojs companies list` : "usage: ojs companies drop <name>");
    const r = dropSearchCompany(store, w, entry.id);
    out(`Dropped ${entry.name}. It won't be suggested again${r.planItemsRemoved ? ", and the plan no longer looks for its jobs" : ""}. Jobs already found stay. To bring it back: ojs companies keep ${entry.name}`, { dropped: entry.name, planItemsRemoved: r.planItemsRemoved });
  } finally {
    store.close();
  }
}
