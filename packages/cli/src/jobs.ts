import { readFile } from "node:fs/promises";
import { pathsCommand } from "./contacts.ts";
import { PLAN_HELP, planCommand, pruneCommand } from "./plan.ts";
import {
  activePerson,
  activeSearch,
  fitSetup as coreFitSetup,
  type FitSetup,
  type BatchItem,
  judgeBatch,
  judgingTodo,
  searchViews as coreSearchViews,
  BOARD_SOURCES,
  boardSource,
  type BoardResult,
  groupJobs,
  handedSource,
  addPastedAd,
  giveAdText,
  parsePastedFields,
  parseTold,
  saveTold,
  toldFor,
  HANDED_SOURCES,
  parseHandedJobs,
  type Job,
  judgeTitles,
  titleQueries,
  type JobGroup,
  knownCalls,
  isSwitchedOn,
  loadConfig,
  saveConfig,
  type Pay,
  resolveProvider,
  parseSavedCalls,
  saveCalls,
  searchDir,
  SEARCH_SOURCES,
  searchSource,
  type SearchQuery,
  type SearchResult,
  SourceError,
  sourceForLink,
  type Level,
  LEVELS,
  type TitleCall,
  searchIds,
  titlesEmpty,
  titlesFor,
  type Titles,
  companySighting,
  openStore,
  saveJobs,
  type SaveResult,
  searchRoles,
  storePath,
  alsoOnFor,
  type AlsoOn,
  maybeSameFor,
  type MaybeSame,
  settlePair,
  type Store,
  adAge,
  adDetailsFor,
  adTextHash,
  briefHash,
  hasFullText,
  AGENCY_MEANS,
  isOwnBoard,
  postedByAgency,
  saysClosed,
  loadProfile,
  profileBrief,
  readFullAd,
  checkFacts,
  factsAreCurrent,
  FACTS_QUESTION,
  FACTS_YAML_EXAMPLE,
  factsPrompt,
  parseFactsYaml,
  readFacts,
  type RoleFacts,
  saveFacts,
  savedFacts,
  type FactsCheck,
  combine,
  type Evaluation,
  checkFit,
  factsHash,
  FIT_QUESTION,
  FIT_YAML_EXAMPLE,
  fitNow,
  fitPrompt,
  fitState,
  type FitContext,
  type FitHashes,
  mergePriorities,
  onlyPriorities,
  parseFitYaml,
  personDir,
  preferencesFor,
  prefsHash,
  readFit,
  type SearchFit,
  saveFit,
  savedFit,
  sayAskAbout,
  sayFitCounts,
  type SavedFacts,
  answerNudge,
  BANDS,
  capPerCompany,
  compareEvaluations,
  dismissNudges,
  DISMISS_REASONS,
  DISMISS_REASON_IDS,
  type DismissReason,
  fitCounts,
  LIST_LIMIT,
  markSeen,
  newSinceLooked,
  NUDGE_AFTER,
  type Nudge,
  type Preferences,
  roleViews,
  type RoleView,
  setRoleState,
  todoFor,
  type TodoItem,
  applications,
  checkRoles,
  type RoleCheck,
  watchedRoles,
  companyNames,
  type RoleWithAds,
  type SponsorAnswer,
  sponsorsFor,
} from "@ojs/core";
import { sponsorLines, sponsorView } from "./sponsors.ts";

type Out = (human: string, data: unknown) => void;

export const JOBS_HELP = `Jobs (fetching job ads from the sources):
  jobs sources                    The hiring systems we can read and the job boards we can search
  jobs fetch <source> <board>     Every job on one company's board, e.g. \`jobs fetch greenhouse acme\`
  jobs fetch <link>               The same, from a link to the board (job-boards.greenhouse.io/acme)
                                  The same job posted for several places is shown once. When the search
                                  has titles, each job title is judged against them: the same kind of job
                                  as a core, related or open title, or a different job, with the level the
                                  title shows as a hint (it never hides a job). Verdicts are remembered;
                                  --judge has your AI judge titles not seen before.
                                  --all also shows different and ruled-out jobs, --limit <n> caps the list,
                                  --full adds the ad text. Without titles: the newest 20.
  jobs search <job board> [words] Search a job board across many companies, e.g. \`jobs search adzuna "data engineer"\`
                                  Without words, searches for the search's titles (up to 6).
                                  --where <place> near a place, --country <code> for boards split by
                                  country (gb, us…). Jobs are judged and shown as with fetch.
  jobs from <source> --yaml "<list>" | --file <path>
                                  Jobs your AI found itself, from a source ojs can't reach (indeed: through
                                  Indeed's connector in Claude), judged and shown like any other.
                                  A YAML or JSON list of {title, company, url, location, pay, postedAt}
  jobs add --file <path> --yaml "{title, company, place, pay, link}"
                                  A job they found themselves: the file holds the ad's whole text, as they
                                  pasted it. Only title and company are needed. It's kept with their saved jobs
  jobs text <id> --file <path>    The whole ad for a job that only has its start, as they pasted it
  jobs told <id> [--yaml '{pay: "£60,000 a year", growth: "…"}']
                                  What the employer told them that the ad doesn't say, by what it's about, in
                                  their words; null takes one away. It counts when the job is judged
  jobs list                       The jobs this search has found, by band: saved ones, then up to 10 strong and
                                  good (newest first, at most 2 per company), then jobs not judged yet; the rest
                                  counted. --band <strong|good|maybe|weak>, --ruled-out, --dismissed, --all.
                                  An ad first seen over 30 days ago says it may be filled. Jobs shown stop being new.
                                  --since <date|7d|24h> only those first found since, --source <id> from one
                                  source, --closed also jobs whose ads have all closed
                                  fetch, search and from save what they find (data/jobs.db) and mark jobs the
                                  search hasn't seen before as new; --no-save just looks
  jobs todo                       Open jobs still to read (facts) or judge (fit), or whose fit is out of date:
                                  jobs like theirs by title first, newest first, 10 at a time (--limit <n>).
                                  --judge has your AI do them one at a time
  jobs check [<id>…]              Whether saved jobs and applications are still open, each through its own
                                  source: the company's own board read again, or the source's call for one ad
                                  (Reed, Workday, Dice; LinkedIn when switched on). Others can't be checked:
                                  open the link. A closed ad never ends an application. Ads seen open in the
                                  last day aren't asked about again; --again checks them too
${PLAN_HELP}  jobs save <id> [<id>…]          Keep a job: listed first, even after its ad closes. --why "…"
  jobs dismiss <id> [<id>…] --reason <reason> [--why "…"]
                                  Hide a job. Reasons: place, work-mode, pay, too-junior, too-senior, company,
                                  contract, skills, judgment (the band was wrong, not what they want), other.
                                  The same reason three times: jobs list asks whether a preference should change
  jobs restore <id> [<id>…]       Undo a save or a dismissal
  jobs nudge <reason> --changed | --kept
                                  The person's answer to that question; asked again only after three more
  jobs same <id> <id>             Two jobs (roleId) are one, seen at different sources: merged, every ad kept
  jobs different <id> <id>        They're different jobs: never asked about again. Both take --why "…",
                                  and --by person for the person's own call. Jobs that may be the same come
                                  with maybeSame; ones listed elsewhere too with alsoOn
  jobs on <job board>             Switch on a job board that's off by default because using it goes against
                                  the site's terms (linkedin). Shows why first; --yes switches it on
  jobs off <job board>            Switch it off again
  jobs show <id>                  One job (roleId) in full: its ads, where it's listed, and the whole ad to judge
                                  it by. When no ad has the whole text, reads one in full from its source
                                  (Reed, Workday, LinkedIn when switched on); --no-fetch doesn't
  jobs brief                      Their profile as the AI judges jobs from it: experience only, without name,
                                  contact details, dates or career breaks
  jobs facts <id>                 What the ad says (work mode, pay, level, requirements…), each with its quote.
                                  Without --yaml: the question to answer and the ad to answer it from
  jobs facts <id> --yaml "<facts>" | --file <path>
                                  Save the facts read in conversation, after checking every quote against the ad
  jobs facts <id> --judge         Have your AI read them (its light model, then its stronger one when quotes
                                  fail); --again reads an ad whose facts are already saved
  jobs fit <id>                   How a job fits this search: deal-breakers, priorities, requirements against the
                                  profile brief, level; and the band that makes. Without --yaml: the question
  jobs fit <id> --yaml "<fit>" | --file <path>
                                  Save the fit judged in conversation, after checking every quote
  jobs fit <id> --judge           Have your AI judge it (reads the facts first if needed; a borderline band is
                                  judged twice more); --again judges a fit that's still current
  jobs judge --yaml "<list>"      Save verdicts: [{title: "<ad title>", verdict: core|related|open|different,
                                  level: same|below|above|unclear, of: "<their title>", why: "…"}]
                                  --by person for corrections the person made (kept when titles change)
`;

interface Flags {
  text?: string[];
  why?: string[];
  all?: boolean;
  where?: string;
  country?: string;
  full?: boolean;
  limit?: string;
  judge?: boolean;
  json?: boolean;
  provider?: string;
  yaml?: string;
  by?: string;
  yes?: boolean;
  file?: string;
  "no-save"?: boolean;
  "no-fetch"?: boolean;
  since?: string;
  closed?: boolean;
  source?: string;
  again?: boolean;
  band?: string;
  "ruled-out"?: boolean;
  dismissed?: boolean;
  reason?: string;
  changed?: boolean;
  kept?: boolean;
  days?: string;
  os?: string;
}

type Tag = TitleCall["verdict"] | "unjudged";
const ORDER: Record<Tag, number> = { core: 0, related: 1, open: 2, unjudged: 3, different: 4, excluded: 5 };
/** Shown without --all. */
const SHOWN = new Set<Tag>(["core", "related", "open", "unjudged"]);
const LABEL: Record<Tag, string> = { core: "core", related: "related", open: "open", unjudged: "not judged", different: "different", excluded: "ruled out" };
const LEVEL_ORDER: Record<Level, number> = { same: 0, unclear: 1, above: 2, below: 3 };
const LEVEL_TEXT: Record<Level, string> = { same: "same level", unclear: "level not in the title", above: "title says a level above", below: "title says a level below" };
/** Jobs listed when there are no titles to narrow them and no --limit. */
const DEFAULT_LIMIT = 20;

function payText(p: Pay): string {
  const n = (x: number) => x.toLocaleString("en-GB", { maximumFractionDigits: 0 });
  const range = p.min != null && p.max != null && p.min !== p.max ? `${n(p.min)}–${n(p.max)}` : n((p.min ?? p.max)!);
  return `${p.currency} ${range}${p.period ? ` ${p.period === "hour" ? "an" : "a"} ${p.period}` : ""}`;
}

/**
 * Every pay range of a job as one line: ranges in the same currency and
 * period are merged into their overall spread (a job posted for 300 shops
 * pays 13–22 an hour, not "16 and 32 more").
 */
function payLine(pay: Pay[]): string {
  const groups = new Map<string, Pay[]>();
  for (const p of pay) {
    const k = `${p.currency}|${p.period ?? ""}`;
    groups.set(k, [...(groups.get(k) ?? []), p]);
  }
  return [...groups.values()]
    .map((ps) => {
      const nums = ps.flatMap((p) => [p.min, p.max]).filter((x): x is number => x != null);
      const text = payText({ currency: ps[0]!.currency, period: ps[0]!.period, min: Math.min(...nums), max: Math.max(...nums) });
      return ps.length > 1 ? `${text} (${ps.length} ranges)` : text;
    })
    .join("; ");
}

type SearchTitles = { person: string; search: string; titles: Titles } | { why: string };

/** The active search's titles, or why there are none to use. */
async function searchTitles(): Promise<SearchTitles> {
  let person: string;
  try {
    person = activePerson();
  } catch {
    return { why: "no one is set up in this workspace" };
  }
  let search: string | undefined;
  try {
    search = activeSearch(undefined, person);
  } catch {
    search = undefined;
  }
  if (!search) {
    const n = searchIds(undefined, person).length;
    return { why: n ? `${person} has ${n} searches and none is chosen (\`ojs search use <name>\`, or --search)` : `${person} has no search yet` };
  }
  const v = await titlesFor();
  if (titlesEmpty(v.titles)) return { why: `${person}'s "${search}" search has no titles yet (step 3: \`ojs search titles\`)` };
  return { person, search, titles: v.titles };
}

/** The person and search we're working on, whether or not it has titles yet. */
function activeWho(): { person: string; search: string } | undefined {
  try {
    const person = activePerson();
    const search = activeSearch(undefined, person);
    return search ? { person, search } : undefined;
  } catch {
    return undefined;
  }
}

type Shown = JobGroup & {
  tag?: Tag;
  match?: TitleCall;
  new?: boolean;
  firstSeen?: string;
  roleId?: number;
  alsoOn?: AlsoOn[];
  maybeSame?: MaybeSame[];
  /** Shown in place of the title verdict (jobs list: the band). */
  label?: string;
  /** Lines under the title (jobs list: how it fits, its age). */
  lines?: string[];
};

function groupLines(g: Shown, full = false, company = false, label = ""): string[] {
  const m = g.match;
  const tag = g.label ?? (g.tag ? LABEL[g.tag] : "");
  const notes = [m?.level && m.level !== "same" ? LEVEL_TEXT[m.level] : "", m?.verdict === "open" ? `if ${m.if ?? "its condition holds"}` : "", m?.verdict === "excluded" ? `"${m.word}"` : ""].filter(Boolean);
  const extra = notes.length ? `  (${notes.join("; ")})` : "";
  const why = m?.why && m.by !== "rule" && g.tag !== "different" ? m.why : "";
  const places = g.locations.length > 3 ? `${g.locations.slice(0, 3).join("; ")} and ${g.locations.length - 3} more` : g.locations.join("; ");
  const pay = payLine(g.pay);
  const facts = [g.new ? "new" : "", company ? g.company : "", places || "no location given", pay, g.postedAt ? `posted ${g.postedAt.slice(0, 10)}` : "", g.firstSeen ? `found ${g.firstSeen.slice(0, 10)}` : "", ...(g.jobs[0]!.signals ?? []), label ? `via ${label}` : ""].filter(Boolean);
  const ads = g.jobs.length > 1 ? `  (and ${g.jobs.length - 1} more ad${g.jobs.length > 2 ? "s" : ""} for other places)` : "";
  const pad = "".padEnd(12);
  const text = full ? (g.jobs[0]!.description ?? "(the ad has no text in this source)").split("\n").map((l) => (l ? `${pad}  ${l}` : "")) : [];
  const sourcesHere = new Set(g.jobs.map((j) => j.source));
  const also = [...new Set((g.alsoOn ?? []).map((a) => a.source).filter((x) => !sourcesHere.has(x)))];
  const maybe = (g.maybeSame ?? []).map((x) => `${pad}May be the same job as "${x.title}" (${x.sources.join(", ") || "closed"}): ojs jobs same ${g.roleId} ${x.roleId}, or ojs jobs different ${g.roleId} ${x.roleId}`);
  return [
    `${tag.padEnd(12)}${g.title}${extra}`,
    ...(why ? [`${pad}${why}${m?.by === "person" ? " (you said)" : ""}`] : []),
    ...(g.lines ?? []).map((l) => `${pad}${l}`),
    `${pad}${facts.join(" · ")}`,
    `${pad}${g.jobs[0]!.url}${ads}`,
    ...(also.length ? [`${pad}Also on ${also.join(", ")}`] : []),
    ...maybe,
    ...(text.length ? ["", ...text] : []),
  ];
}

async function fetchCommand(args: string[], f: Flags, out: Out): Promise<void> {
  const [first, second] = args;
  if (!first) throw new SourceError(`usage: ojs jobs fetch <source> <board>, or ojs jobs fetch <link>. Sources: ${Object.keys(BOARD_SOURCES).join(", ")}`);
  let source;
  let board: string | undefined;
  if (BOARD_SOURCES[first.toLowerCase()]) {
    source = boardSource(first);
    if (!second) throw new SourceError(`which board? Give ${source.boardHint}.`);
    board = source.parseBoard(second, { named: true });
    if (!board) throw new SourceError(`"${second}" isn't a ${source.name} board. Give ${source.boardHint}.`);
  } else {
    const hit = sourceForLink(first);
    if (!hit) throw new SourceError(`"${first}" isn't a source or a link we can read. Sources: ${Object.keys(BOARD_SOURCES).join(", ")}`);
    ({ source, board } = hit);
  }
  const limit = parseLimit(f);
  const started = performance.now();
  const result: BoardResult = await source.fetchBoard(board);
  const ms = Math.round(performance.now() - started);
  const ads = result.jobs.length;
  return showJobs(
    {
      heading: `${result.company} on ${source.name}`,
      jobs: result.jobs,
      ms,
      fetchedAt: result.fetchedAt,
      notes: result.totalAds ? [`Only the newest ${ads.toLocaleString("en-GB")} of ${result.totalAds.toLocaleString("en-GB")} ads were read: ${source.name} lists too many to read them all.`] : [],
      empty: "No jobs like theirs on this board.",
      data: { source: result.source, board: result.board, company: result.company, ...(result.totalAds ? { totalAds: result.totalAds } : {}) },
      // Read to the end, it's the whole board: ads missing from it have closed.
      save: result.totalAds ? {} : { wholeBoard: { source: result.source, board: result.board } },
    },
    limit,
    f,
    out,
  );
}

function parseLimit(f: Flags): number | undefined {
  const limit = f.limit ? Number.parseInt(f.limit, 10) : undefined;
  if (limit !== undefined && !(limit > 0)) throw new SourceError("--limit takes a number above 0");
  return limit;
}

/** What a fetch or a search read, ready to judge and show. */
interface Read {
  /** "Acme on Greenhouse", or "Adzuna (gb): \"data engineer\" near Leeds". */
  heading: string;
  jobs: Job[];
  ms: number;
  fetchedAt: string;
  /** Lines under the heading: what wasn't read, what a board couldn't do. */
  notes: string[];
  /** Said when titles hide every job. */
  empty: string;
  /** The credit the source's terms ask for, shown with its jobs. */
  credit?: string;
  /** Shown on every job, for sources whose terms want each ad labelled. */
  creditEach?: string;
  /** Jobs from many companies (a job board), so each job names its company. */
  manyCompanies?: boolean;
  /** Fields that lead the JSON output. */
  data: Record<string, unknown>;
  /** Save these jobs (unless --no-save). Left out for jobs read back from the store. */
  save?: { wholeBoard?: { source: string; board: string } };
  /** When the search first saw each job, by job id (jobs read back from the store). */
  firstSeen?: Map<string, string>;
  /** Each job's role, by job id (jobs read back from the store): ads of one role are shown as one job. */
  roleOf?: Map<string, number>;
  /** jobs list: shown by band, with the search's own calls on each job. */
  triage?: Triage;
}

interface Triage {
  who: { person: string; search: string };
  views: Map<number, RoleView>;
  nudges: Nudge[];
}

/** Ads on the company's own board give a job its link before job boards' copies. */
const ownBoardFirst = (j: Job) => (BOARD_SOURCES[j.source] ? 0 : 1);

/** Groups, judges and shows jobs, the same for a company's board and a job board's search. */
async function showJobs(r: Read, limit: number | undefined, f: Flags, out: Out): Promise<void> {
  const st = await searchTitles();
  const has = "titles" in st;
  const who = activeWho();
  let saved: SaveResult | undefined;
  const saving = !!r.save && !f["no-save"];
  let store: Store | undefined;
  let grouped: Shown[];
  try {
    if (saving || r.roleOf) store = openStore(storePath());
    if (saving)
      saved = saveJobs(store!, r.jobs, {
        seenAt: r.fetchedAt,
        sighting: (j) => companySighting(j, r.fetchedAt),
        ...(r.save!.wholeBoard ? { wholeBoard: r.save!.wholeBoard } : {}),
        ...(who ? { search: who } : {}),
      });
    const roleOf = r.roleOf ?? new Map([...(saved?.byJob ?? new Map())].map(([id, s]) => [id, s.roleId] as const));
    const base = r.roleOf ? groupJobs(r.jobs, { key: (j) => String(r.roleOf!.get(j.id)), rank: ownBoardFirst }) : groupJobs(r.jobs);
    const roleIds = base.map((g) => roleOf.get(g.jobs[0]!.id)).filter((x): x is number => x !== undefined);
    const here = new Set(r.jobs.map((j) => j.id));
    const also = store ? alsoOnFor(store, roleIds, here) : new Map<number, AlsoOn[]>();
    const maybe = store ? maybeSameFor(store, roleIds) : new Map<number, MaybeSame[]>();
    grouped = base.map((g): Shown => {
      const extra: Partial<Shown> = {};
      const roleId = roleOf.get(g.jobs[0]!.id);
      if (roleId !== undefined) {
        extra.roleId = roleId;
        if (also.get(roleId)) extra.alsoOn = also.get(roleId)!;
        if (maybe.get(roleId)) extra.maybeSame = maybe.get(roleId)!;
      }
      if (saved && who) { const s = saved; extra.new = g.jobs.some((j) => s.byJob.get(j.id)?.newToSearch); }
      const first = r.firstSeen && g.jobs.map((j) => r.firstSeen!.get(j.id)).filter((x): x is string => !!x).sort()[0];
      if (first) extra.firstSeen = first;
      return { ...g, ...extra };
    });
  } finally {
    store?.close();
  }
  let judging: { stored: number; rule: number; judged: number; unjudged: string[]; by?: string } | undefined;
  let calls = new Map<string, TitleCall>();
  if (has) {
    const titles = grouped.map((g) => g.title);
    const dir = searchDir();
    let j = await knownCalls(titles, st.titles, dir);
    if (f.judge && j.unjudged.length) {
      const provider = resolveProvider(await loadConfig(), f.provider, process.env, { light: true });
      if (!f.json) process.stderr.write(`Judging ${j.unjudged.length} new title${j.unjudged.length === 1 ? "" : "s"} with ${provider.id}…\n`);
      j = await judgeTitles(titles, st.titles, dir, provider, { onProgress: f.json ? undefined : (d, t) => process.stderr.write(`  ${d}/${t}\n`) });
      judging = { ...j.counts, unjudged: j.unjudged, by: provider.id };
    } else judging = { ...j.counts, unjudged: j.unjudged };
    calls = j.calls;
  }
  const groups: Shown[] = grouped.map((g): Shown => {
    if (!has) return g;
    const m = calls.get(g.title);
    return { ...g, tag: m ? m.verdict : "unjudged", ...(m ? { match: m } : {}) };
  });
  const lvl = (g: Shown) => (g.match?.level ? LEVEL_ORDER[g.match.level] : 9);
  groups.sort((a, b) => (has ? ORDER[a.tag!] - ORDER[b.tag!] || lvl(a) - lvl(b) : 0) || (b.postedAt ?? "").localeCompare(a.postedAt ?? ""));

  if (r.triage) return showTriage(r, r.triage, groups, has ? st : undefined, limit, f, out);

  const counts = has ? Object.fromEntries((Object.keys(ORDER) as Tag[]).map((k) => [k, groups.filter((g) => g.tag === k).length])) as Record<Tag, number> : undefined;
  const levels = has ? Object.fromEntries(LEVELS.map((l) => [l, groups.filter((g) => SHOWN.has(g.tag!) && g.match?.level === l).length])) as Record<Level, number> : undefined;
  const chosen = has && !f.all ? groups.filter((g) => SHOWN.has(g.tag!)) : groups;
  const cap = limit ?? (has || f.all ? undefined : DEFAULT_LIMIT);
  const shown = cap ? chosen.slice(0, cap) : chosen;

  const ads = r.jobs.length;
  const human: string[] = [
    `${r.heading}: ${groups.length} job${groups.length === 1 ? "" : "s"}${ads !== groups.length ? ` (${ads} ads: some jobs are posted once per place)` : ""}, ${(r.ms / 1000).toFixed(1)}s`,
    ...r.notes,
  ];
  if (has && counts) {
    human.push(`Against ${st.person}'s "${st.search}" titles: ${(Object.keys(ORDER) as Tag[]).filter((k) => counts[k]).map((k) => `${counts[k]} ${LABEL[k]}`).join(" · ")}`);
    if (levels && LEVELS.some((l) => levels[l])) human.push(`Level by title alone (a hint; the ad decides): ${LEVELS.filter((l) => levels[l]).map((l) => `${levels[l]} ${l === "same" ? "same" : l === "unclear" ? "not shown" : l}`).join(" · ")}`);
    if (judging) {
      const parts = [judging.stored && `${judging.stored} remembered`, judging.rule && `${judging.rule} certain from the lists`, judging.judged && `${judging.judged} just judged by ${judging.by}`].filter(Boolean);
      if (parts.length) human.push(`Titles: ${parts.join(", ")}.`);
      if (judging.unjudged.length) human.push(`${judging.unjudged.length} title${judging.unjudged.length === 1 ? "" : "s"} not judged yet: add --judge to have your AI judge them (it's remembered after).`);
    }
  } else human.push(`Not matched against any titles: ${(st as { why: string }).why}.`);
  if (shown.length) human.push("", ...shown.flatMap((g) => [...groupLines(g, f.full, r.manyCompanies, r.creditEach), ""]));
  else if (has) human.push("", r.empty);
  const hidden = groups.length - shown.length;
  if (hidden > 0) human.push(has && !f.all ? `${hidden} more that are different jobs or ruled out: --all shows them.` : `${hidden} more: --all shows every job, or --limit <n>.`);
  const unsettled = shown.filter((g) => g.maybeSame?.length).length;
  if (unsettled) human.push(`${unsettled} job${unsettled === 1 ? "" : "s"} may be the same as one seen at another source: look at both and settle each with ojs jobs same|different <id> <id> (asked once).`);
  if (r.credit) human.push(r.credit);
  if (saved) {
    const c = saved.counts;
    const newJobs = groups.filter((g) => g.new).length;
    const parts = [`${c.newAds} new ad${c.newAds === 1 ? "" : "s"}`, `${c.ads - c.newAds} seen before`, c.reopened && `${c.reopened} back after closing`, c.closed && `${c.closed} closed (no longer on the board)`, c.newCompanies && `${c.newCompanies} compan${c.newCompanies === 1 ? "y" : "ies"} met for the first time`].filter(Boolean);
    human.push(`\nFetched ${r.fetchedAt}. Saved: ${parts.join(", ")}.${who ? ` ${newJobs} job${newJobs === 1 ? "" : "s"} new to ${who.person}'s "${who.search}" search.` : ""}`);
  } else if (r.save) human.push(`\nFetched ${r.fetchedAt}. Not saved (--no-save).`);
  else human.push(`\nRead from the store, ${r.fetchedAt}.`);

  out(human.join("\n").trimEnd(), {
    ...r.data,
    fetchedAt: r.fetchedAt,
    total: groups.length,
    ads,
    ...(r.credit ? { credit: r.credit } : {}),
    titlesFrom: has ? { person: st.person, search: st.search } : null,
    ...(has ? {} : { notMatchedBecause: (st as { why: string }).why }),
    ...(counts ? { counts, levels } : {}),
    ...(judging ? { titles: { remembered: judging.stored, certain: judging.rule, judgedNow: judging.judged, unjudged: judging.unjudged } } : {}),
    ...(r.save ? { saved: saved ? { newAds: saved.counts.newAds, seenBefore: saved.counts.ads - saved.counts.newAds, reopened: saved.counts.reopened, closed: saved.counts.closed, newCompanies: saved.counts.newCompanies, ...(who ? { newToSearch: groups.filter((g) => g.new).length, search: who } : {}) } : false } : {}),
    ...(unsettled ? { maybeSame: unsettled } : {}),
    shown: shown.length,
    jobs: shown.map((g) => (f.full ? g : { ...g, jobs: g.jobs.map(({ description, ...rest }) => rest) })),
  });
}


/** Most queries one search runs when it searches for each core title, so a long list doesn't use up a board's daily allowance. */

async function searchCommand(args: string[], f: Flags, out: Out): Promise<void> {
  const [id, ...words] = args;
  const boards = Object.keys(SEARCH_SOURCES).join(", ") || "none yet";
  if (!id) throw new SourceError(`usage: ojs jobs search <job board> [words] [--where <place>] [--country <code>]. Job boards: ${boards}`);
  const source = searchSource(id);
  if (!isSwitchedOn(source, (await loadConfig()).jobBoardsOn))
    throw new SourceError(`${source.name} is off until you switch it on. ${source.optIn} To switch it on: ojs jobs on ${source.id} --yes`);
  const limit = parseLimit(f);

  // Each board explains its own missing keys (USAJOBS also wants the email the key was asked for with).

  const country = f.country?.trim().toLowerCase();
  if (country && source.countries && !source.countries.includes(country)) throw new SourceError(`${source.name} doesn't cover "${country}". Countries: ${source.countries.join(", ")}`);

  const notes: string[] = [];
  if (country && !source.countries) notes.push(`${source.name} isn't split by country, so --country was left out.`);
  const where = f.where?.trim() || undefined;
  if (where && !source.places) notes.push(`${source.name} can't search by place, so --where was left out: check each job's location.`);

  const what = words.join(" ").trim();
  let queries: string[];
  if (what) queries = [what];
  else {
    const st = await searchTitles();
    if (!("titles" in st) || !st.titles.core.length)
      throw new SourceError(`what should we look for? Give words (ojs jobs search ${source.id} "data engineer"), or add core titles to the search (${"titles" in st ? "step 3: `ojs search titles`" : st.why}).`);
    queries = titleQueries(st.titles);
    const all = titleQueries(st.titles, Infinity);
    if (all.length > queries.length) notes.push(`Searched for ${queries.length} of the search's ${all.length} titles; give words to search for another: ${all.filter((t) => !queries.includes(t)).join(", ")}.`);
  }

  // Boards split by country search the first one they list unless told otherwise.
  const inCountry = source.countries ? (country ?? source.countries[0]) : undefined;
  const base: Omit<SearchQuery, "what"> = { ...(where && source.places ? { where } : {}), ...(inCountry ? { country: inCountry } : {}) };
  const started = performance.now();
  const results: SearchResult[] = [];
  for (const q of queries) results.push(await source.search({ ...base, what: q }, { env: process.env }));
  const ms = Math.round(performance.now() - started);

  // The same ad can match several titles: keep it once.
  const jobs = new Map<string, Job>();
  for (const r of results) for (const j of r.jobs) if (!jobs.has(j.id)) jobs.set(j.id, j);
  const n = (x: number) => x.toLocaleString("en-GB");
  for (const r of results) {
    if (!r.totalAds) continue;
    // A board that searches finds every match; one we search ourselves only knows what we read of it.
    if (source.places) notes.push(`${source.name} has ${n(r.totalAds)} matches for "${r.query.what}"; only the first ${n(r.jobs.length)} were read. Narrower words or a place find the rest.`);
    else notes.push(`${n(r.totalAds)} of the ads we read from ${source.name} match "${r.query.what}"; only the first ${n(r.jobs.length)} were kept. Narrower words find fewer.`);
  }

  const looked = queries.map((q) => `"${q}"`).join(", ");
  return showJobs(
    {
      heading: `${source.name}${base.country ? ` (${base.country})` : ""}: ${looked}${base.where ? ` near ${base.where}` : ""}`,
      jobs: [...jobs.values()],
      ms,
      fetchedAt: results[results.length - 1]?.fetchedAt ?? new Date().toISOString(),
      notes,
      empty: "None of these are jobs like theirs.",
      manyCompanies: true,
      ...(source.credit ? { credit: source.credit } : {}),
      ...(source.creditEach ? { creditEach: source.creditEach } : {}),
      data: { source: source.id, queries: results.map((r) => ({ ...r.query, read: r.jobs.length, ...(r.totalAds ? { totalAds: r.totalAds } : {}) })) },
      save: {},
    },
    limit,
    f,
    out,
  );
}

async function fromCommand(args: string[], f: Flags, out: Out): Promise<void> {
  const [id] = args;
  const from = Object.keys(HANDED_SOURCES).join(", ");
  if (!id || (!f.yaml && !f.file)) throw new SourceError(`usage: ojs jobs from <source> --yaml "<list>" | --file <path>. From: ${from}`);
  const source = handedSource(id);
  const started = performance.now();
  const input = f.yaml ?? (await readFile(f.file!, "utf8").catch(() => { throw new SourceError(`couldn't read ${f.file}`); }));
  const { jobs, skipped } = parseHandedJobs(input, source.id);
  const notes = skipped.length ? [`Left out ${skipped.length} of the list: ${skipped.map((s) => `#${s.entry} (${s.why})`).join("; ")}`] : [];
  return showJobs(
    {
      heading: `${source.name}, handed over by your AI`,
      jobs,
      ms: Math.round(performance.now() - started),
      fetchedAt: new Date().toISOString(),
      notes,
      empty: "None of these are jobs like theirs.",
      manyCompanies: true,
      ...(source.credit ? { credit: source.credit } : {}),
      data: { source: source.id, handedOver: true, ...(skipped.length ? { skipped } : {}) },
      save: {},
    },
    parseLimit(f),
    f,
    out,
  );
}

/** What an employer told them about a job. */
async function toldCommand(args: string[], f: Flags, out: Out): Promise<void> {
  const who = activeWho();
  if (!who) throw new SourceError("which search? Answers belong to a search: `ojs search use <name>`, or --search");
  const roleId = Number(args[0]);
  if (!(roleId > 0)) throw new SourceError(`usage: ojs jobs told <id> [--yaml '{pay: "£60,000 a year", growth: "…"}']`);
  const store = openStore(storePath());
  try {
    const view = async () => (await searchViews(store, who, [roleId])).get(roleId);
    if (!(await view())) throw new SourceError(`job ${roleId} isn't one this search has found`);
    const told = f.yaml ? saveTold(store, who, roleId, parseTold(f.yaml)) : toldFor(store, who, roleId);
    const todo = todoFor((await view())!);
    const lines = told.length ? told.map((t) => `  ${t.about}: ${t.said}`) : ["  Nothing noted yet."];
    out([`What they were told about job ${roleId}:`, ...lines, ...(f.yaml && todo ? ["", `Next: ${todo.run} (${todo.why})`] : [])].join("\n"), { roleId, told, ...(todo ? { needs: { why: todo.why, run: todo.run } } : {}) });
  } finally {
    store.close();
  }
}

/** An ad they pasted, for a new job (add) or one already found (text). */
async function pastedCommand(sub: "add" | "text", args: string[], f: Flags, out: Out): Promise<void> {
  const who = activeWho();
  if (!who) throw new SourceError("which search? Jobs belong to a search: `ojs search use <name>`, or --search");
  const usage = sub === "add" ? 'usage: ojs jobs add --file <the ad\'s text> --yaml "{title: …, company: …, place: …, pay: …, link: …}"' : "usage: ojs jobs text <id> --file <the ad's text>";
  if (!f.file || (sub === "add" ? !f.yaml : !Number(args[0]))) throw new SourceError(usage);
  const text = await readFile(f.file, "utf8").catch(() => { throw new SourceError(`couldn't read ${f.file}`); });
  const store = openStore(storePath());
  try {
    if (sub === "text") {
      const roleId = Number(args[0]);
      if (!(await searchViews(store, who, [roleId])).has(roleId)) throw new SourceError(`job ${roleId} isn't one this search has found`);
      giveAdText(store, roleId, text, isOwnBoard);
      return out(`Kept the whole ad for job ${roleId}. Next: ojs jobs facts ${roleId}`, { roleId, saved: true });
    }
    const r = addPastedAd(store, who, { ...parsePastedFields(f.yaml!), text });
    out(`${r.already ? "This search had that job already: the ad you gave was added to it" : "Saved"} (job ${r.roleId}). Next: ojs jobs facts ${r.roleId}`, r);
  } finally {
    store.close();
  }
}

/** "7d", "24h", or a date: the moment it means, as ISO 8601. */
export function parseSince(s: string, now = new Date()): string {
  const m = /^(\d+)\s*([dhw])$/i.exec(s.trim());
  if (m) {
    const hours = Number(m[1]) * ({ h: 1, d: 24, w: 168 } as Record<string, number>)[m[2]!.toLowerCase()]!;
    return new Date(now.getTime() - hours * 3600_000).toISOString();
  }
  const t = Date.parse(s.trim());
  if (Number.isNaN(t)) throw new SourceError(`--since takes a date (2026-11-20) or a span back from now (7d, 24h, 2w), not "${s}"`);
  return new Date(t).toISOString();
}

/** How every role in the search stands now, from what's saved. */
async function searchViews(store: Store, who: { person: string; search: string }, roleIds?: number[]): Promise<Map<number, RoleView>> {
  return coreSearchViews(store, { env: process.env, ...who }, roleIds);
}

async function listCommand(f: Flags, out: Out): Promise<void> {
  const who = activeWho();
  if (!who) throw new SourceError("which search? Saved jobs belong to a search: `ojs search use <name>`, or --search");
  if (f.band && !(BANDS as readonly string[]).includes(f.band)) throw new SourceError(`--band takes ${[...BANDS].reverse().join(", ")}`);
  const since = f.since ? parseSince(f.since) : undefined;
  const store = openStore(storePath());
  let roles;
  let views: Map<number, RoleView>;
  let nudges: Nudge[];
  try {
    // Closed ones too: a saved job whose ad has closed is still shown, saying so.
    roles = searchRoles(store, who.person, who.search, { ...(since ? { since } : {}), ...(f.source ? { source: f.source.toLowerCase() } : {}), closed: true });
    views = await searchViews(store, who, roles.map((r) => r.roleId));
    nudges = dismissNudges(store, who.person, who.search);
  } finally {
    store.close();
  }
  roles = roles.filter((r) => { const v = views.get(r.roleId); return !v || v.open || f.closed || v.state.state === "saved" || (f.dismissed && v.state.state === "dismissed"); });
  const firstSeen = new Map<string, string>();
  const roleOf = new Map<string, number>();
  for (const r of roles)
    for (const j of r.jobs) {
      firstSeen.set(j.id, r.firstSeen);
      roleOf.set(j.id, r.roleId);
    }
  return showJobs(
    {
      heading: `${who.person}'s "${who.search}" search${since ? `, jobs first found since ${since.slice(0, 16).replace("T", " ")}` : ""}${f.source ? ` from ${f.source}` : ""}`,
      jobs: roles.flatMap((r) => r.jobs),
      ms: 0,
      fetchedAt: new Date().toISOString(),
      notes: roles.length ? [] : ["Nothing saved for this search yet: jobs fetch, jobs search and jobs from save what they find."],
      empty: "None of the saved jobs are like theirs.",
      manyCompanies: true,
      firstSeen,
      roleOf,
      triage: { who, views, nudges },
      data: { list: true, search: who, ...(since ? { since } : {}), ...(f.source ? { source: f.source } : {}), ...(f.closed ? { closed: true } : {}) },
    },
    parseLimit(f),
    f,
    out,
  );
}

const BAND_LABEL: Record<Evaluation["band"], string> = { strong: "strong", good: "good", maybe: "maybe", weak: "weak" };

type Item = Shown & { view: RoleView };

/** The lines under a job in the list: how it fits and anything worth knowing before opening it. */
function itemLines(v: RoleView): string[] {
  const e = v.current?.evaluation;
  const first = [`job ${v.roleId}`];
  if (e) {
    if (e.fit) first.push(sayFitCounts(e.fit, v.current!.fit));
    first.push(`confidence ${e.confidence.level}`);
    if (e.ruledOutBy[0]) first.push(`ruled out: ${e.ruledOutBy[0].rule}`);
    if (e.cantApplyBy[0]) first.push(`can't apply: ${e.cantApplyBy[0].text}`);
    if (e.status === "listed" && e.doubts[0]) first.push(`may break a rule: ${e.doubts[0].rule}`);
    if (e.status === "listed" && e.noRequirements) first.push("no requirements to compare: read the whole ad");
    if (e.ask) first.push(`could be ${e.ask.couldBe}: ask about ${sayAskAbout(e.ask.about)}`);
  } else {
    const todo = todoFor(v);
    if (v.oldBand && todo) first.push(`was ${v.oldBand}; ${todo.why}`);
    else if (todo) first.push(`next: ${todo.why} (${todo.run})`);
  }
  const notes: string[] = [];
  if (v.state.state === "saved") notes.push(`saved ${v.state.at?.slice(0, 10) ?? ""}`.trim());
  if (v.state.state === "dismissed") notes.push(`dismissed${v.state.reason ? `: ${DISMISS_REASONS[v.state.reason].says}` : ""}${v.state.why ? ` (${v.state.why})` : ""}`);
  if (v.agency) notes.push(v.agency.sure ? "agency's ad" : "likely an agency's ad");
  if (v.saysClosed) notes.push(`the ad says it has closed: "${v.saysClosed}"`);
  else if (!v.open) notes.push(`the ad closed ${v.closedAt?.slice(0, 10) ?? ""}`.trim());
  else if (v.closesAt) notes.push(v.closesAt < new Date().toISOString().slice(0, 10) ? `closing date ${v.closesAt} has passed` : `closes ${v.closesAt}`);
  else if (v.age.stale) notes.push(`may be filled: first seen ${v.age.days} days ago`);
  return [first.join(" · "), ...(notes.length ? [notes.join(" · ")] : [])];
}

/** jobs list: saved jobs, then the strong and good ones, then those not judged yet; the rest counted. */
function showTriage(r: Read, t: Triage, groups: Shown[], st: { person: string; search: string; titles: Titles } | undefined, limit: number | undefined, f: Flags, out: Out): void {
  const items: Item[] = groups.flatMap((g) => {
    const view = g.roleId !== undefined ? t.views.get(g.roleId) : undefined;
    if (!view) return [];
    const e = view.current?.evaluation;
    const label = e ? (e.status === "ruled-out" ? "ruled out" : e.status === "cant-apply" ? "can't apply" : BAND_LABEL[e.band]) : view.handAdded ? "by hand" : g.tag ? LABEL[g.tag] : "to judge";
    return [{ ...g, view, new: view.state.state === "new", label, lines: itemLines(view) }];
  });
  const byEval = (a: Item, b: Item) => compareEvaluations({ evaluation: a.view.current!.evaluation, firstSeen: a.view.firstSeen }, { evaluation: b.view.current!.evaluation, firstSeen: b.view.firstSeen });
  const dismissed = items.filter((x) => x.view.state.state === "dismissed");
  const active = items.filter((x) => x.view.state.state !== "dismissed");
  const saved = active.filter((x) => x.view.state.state === "saved");
  const rest = active.filter((x) => x.view.state.state !== "saved" && (x.view.open || f.closed));
  const scored = rest.filter((x) => x.view.current).sort(byEval);
  const listed = scored.filter((x) => x.view.current!.evaluation.status === "listed");
  const ruledOut = scored.filter((x) => x.view.current!.evaluation.status !== "listed");
  const notJudged = rest.filter((x) => !x.view.current);
  const inBand = (b: string) => listed.filter((x) => x.view.current!.evaluation.band === b);
  const bands = Object.fromEntries([...BANDS].reverse().map((b) => [b, inBand(b).length])) as Record<string, number>;
  const looksLike = (x: Item) => !st || SHOWN.has(x.tag!);
  const cap = limit ?? LIST_LIMIT;

  const sections: { title: string; items: Item[] }[] = [];
  const more = new Map<string, number>();
  const capped = (xs: Item[]) => {
    if (f.all) return xs;
    const c = capPerCompany(xs);
    for (const [k, n] of c.more) more.set(k, (more.get(k) ?? 0) + n);
    return c.kept.slice(0, cap);
  };
  if (f.dismissed) sections.push({ title: "Dismissed (jobs restore <id> brings one back)", items: dismissed });
  else if (f["ruled-out"]) sections.push({ title: "Ruled out or can't apply", items: ruledOut });
  else if (f.band) sections.push({ title: `${BAND_WORD[f.band as Evaluation["band"]]}`, items: capped(inBand(f.band)) });
  else {
    if (saved.length) sections.push({ title: "Saved", items: saved });
    const top = capped([...inBand("strong"), ...inBand("good")]);
    if (f.all) for (const b of ["maybe", "weak"]) if (inBand(b).length) sections.push({ title: BAND_WORD[b as Evaluation["band"]], items: inBand(b) });
    sections.splice(saved.length ? 1 : 0, 0, { title: "Strong and good", items: top });
    if (f.all && ruledOut.length) sections.push({ title: "Ruled out or can't apply", items: ruledOut });
    const waiting = f.all ? notJudged : notJudged.filter(looksLike).slice(0, cap);
    if (waiting.length) sections.push({ title: "Not judged yet", items: waiting });
  }
  const shown = sections.flatMap((s) => s.items);

  const summary = [
    ...[...BANDS].reverse().filter((b) => bands[b]).map((b) => `${bands[b]} ${b}`),
    ruledOut.length && `${ruledOut.length} ruled out`,
    notJudged.length && `${notJudged.length} not judged yet`,
    saved.length && `${saved.length} saved`,
    dismissed.length && `${dismissed.length} dismissed`,
  ].filter(Boolean);
  const fresh = newSinceLooked(t.views.values());
  const human: string[] = [`${r.heading}: ${active.length} job${active.length === 1 ? "" : "s"}${summary.length ? ` · ${summary.join(" · ")}` : ""}`, ...(fresh.count ? [`${fresh.say} since you last looked.`] : []), ...r.notes];
  for (const s of sections) {
    if (!s.items.length && s.title !== "Strong and good") continue;
    while (human.at(-1) === "") human.pop();
    human.push("", `${s.title}${s.items.length ? "" : ": none yet"}`);
    if (s.items.length) human.push("", ...s.items.flatMap((g) => [...groupLines(g, f.full, r.manyCompanies), ""]));
  }
  const hints: string[] = [];
  for (const [company, n] of more) hints.push(`+${n} more at ${company} (a few per company keeps the list varied): --all shows them`);
  if (!f.band && !f.all && !f.dismissed && !f["ruled-out"]) {
    const lower = ["maybe", "weak"].filter((b) => bands[b]);
    if (lower.length) hints.push(`${lower.map((b) => `${bands[b]} ${b}`).join(", ")}: --band ${lower.join("|")}`);
    const hiddenTop = inBand("strong").length + inBand("good").length - (sections.find((s) => s.title === "Strong and good")?.items.length ?? 0) - [...more.values()].reduce((a, b) => a + b, 0);
    if (hiddenTop > 0) hints.push(`${hiddenTop} more strong or good: --limit <n> or --all`);
    if (ruledOut.length) hints.push(`${ruledOut.length} ruled out: --ruled-out`);
    if (dismissed.length) hints.push(`${dismissed.length} dismissed: --dismissed`);
    const notShown = notJudged.length - (sections.find((s) => s.title === "Not judged yet")?.items.length ?? 0);
    if (notShown > 0) hints.push(`${notShown} more not judged yet${st ? " (some are different jobs by title)" : ""}: --all shows them`);
  }
  const todo = notJudged.filter((x) => todoFor(x.view)).length;
  if (todo) hints.push(`${todo} job${todo === 1 ? "" : "s"} to read or judge: ojs jobs todo`);
  if (hints.length) human.push(...hints);
  for (const n of t.nudges) {
    human.push(
      "",
      `You've dismissed ${n.count} jobs as "${n.says}" (${n.roles.slice(0, 3).map((x) => `${x.title} at ${x.company}`).join("; ")}${n.count > 3 ? "…" : ""}).`,
      `  Worth a look at ${n.prefs.join(", ")} in this search's preferences? Change them only if they agree (ojs prefs set), then ojs jobs nudge ${n.reason} --changed; or ojs jobs nudge ${n.reason} --kept to leave them.`,
    );
  }
  human.push(`\nRead from the store, ${r.fetchedAt}.`);

  // Shown to the person: no longer new.
  if (!f.dismissed) {
    const store = openStore(storePath());
    try {
      markSeen(store, t.who.person, t.who.search, shown.map((x) => x.view.roleId));
    } finally {
      store.close();
    }
  }

  out(human.join("\n").trimEnd(), {
    ...r.data,
    fetchedAt: r.fetchedAt,
    total: active.length,
    titlesFrom: st ? { person: st.person, search: st.search } : null,
    bands: { ...bands, ruledOut: ruledOut.length, notJudged: notJudged.length, saved: saved.length, dismissed: dismissed.length },
    todo,
    newSinceLooked: { count: fresh.count, strong: fresh.strong, good: fresh.good },
    ...(more.size ? { moreAt: Object.fromEntries(more) } : {}),
    ...(t.nudges.length ? { nudges: t.nudges } : {}),
    shown: shown.length,
    jobs: shown.map(({ view, lines: _l, label: _b, ...g }) => {
      const e = view.current?.evaluation;
      return {
        ...(f.full ? g : { ...g, jobs: g.jobs.map(({ description, ...x }) => x) }),
        state: view.state.state,
        ...(view.state.reason ? { reason: view.state.reason } : {}),
        ...(view.state.why ? { stateWhy: view.state.why } : {}),
        age: view.age,
        open: view.open,
        ...(view.agency ? { agency: view.agency } : {}),
        ...(view.saysClosed ? { saysClosed: view.saysClosed } : {}),
        ...(e
          ? { band: e.band, status: e.status, confidence: e.confidence.level, ...(e.fit ? { fit: fitCounts(view.current!.fit) } : {}) }
          : { needs: todoFor(view) ?? null, ...(view.oldBand ? { oldBand: view.oldBand } : {}) }),
      };
    }),
  });
}

/** jobs todo: what's still to read or judge, jobs like theirs by title first; --judge has the AI do them. */
async function todoCommand(f: Flags, out: Out): Promise<void> {
  const who = activeWho();
  if (!who) throw new SourceError("which search? Jobs are read and judged for a search: `ojs search use <name>`, or --search");
  const limit = parseLimit(f) ?? LIST_LIMIT;
  const w = { env: process.env, ...who };
  const store = openStore(storePath());
  try {
    const all = await judgingTodo(store, w);
    const items = all.slice(0, limit);
    const head = `${who.person}'s "${who.search}" search: ${all.length} job${all.length === 1 ? "" : "s"} to read or judge${all.length > items.length ? ` (the first ${items.length}: jobs like theirs by title, newest first)` : ""}`;

    if (!f.judge) {
      const lines = items.map((x) => `  job ${String(x.roleId).padEnd(5)} ${x.title} at ${x.company}: ${x.why}  (${x.run})`);
      return out(
        [head, ...(items.length ? ["", ...lines, "", "Each command shows the question and the ad; --judge has your AI do them, three at a time."] : ["", "Nothing to do: every open job has a band that holds."])].join("\n"),
        { search: who, total: all.length, todo: items },
      );
    }

    // The provider path: each job's facts (if needed) and fit, a few at a time, as `jobs fit <id> --judge` does.
    const config = await loadConfig();
    const models = () => ({ light: resolveProvider(config, f.provider, process.env, { light: true }), strong: resolveProvider(config, f.provider, process.env) });
    const said = (d: BatchItem) => (d.error ? `not judged: ${d.error}` : d.status === "ruled-out" ? "ruled out" : d.status === "cant-apply" ? "can't apply" : d.band);
    const say = (line: string) => {
      if (!f.json) process.stderr.write(`  ${line}\n`);
    };
    let n = 0;
    if (items.length) say(`Judging ${items.length === 1 ? "1 job" : `${items.length} jobs, a few at a time`}…`);
    const done = await judgeBatch(store, w, items, {
      models,
      detailsFor: f["no-fetch"] ? () => undefined : (s) => adDetailsFor(s, config.jobBoardsOn),
      onDone: (d) => say(`${++n}/${items.length} ${d.title} at ${d.company}: ${said(d)}`),
      onSlow: () => say("Your AI didn't manage several at once, so the rest go one at a time."),
    });
    const lines = done.map((d) => `  job ${String(d.roleId).padEnd(5)} ${d.title} at ${d.company}: ${said(d)}`);
    const left = all.length - done.filter((d) => !d.error).length;
    out([head, "", ...lines, ...(left ? ["", `${left} still to do: run it again, or --limit <n>.`] : []), "", "ojs jobs list shows them by band."].join("\n"), { search: who, total: all.length, judged: done, left });
  } finally {
    store.close();
  }
}

async function stateCommand(state: "saved" | "dismissed" | "seen", args: string[], f: Flags, out: Out): Promise<void> {
  const verb = { saved: "save", dismissed: "dismiss", seen: "restore" }[state];
  const ids = args.map((a) => Number.parseInt(a, 10));
  if (!ids.length || ids.some((n) => !(n > 0)))
    throw new SourceError(`usage: ojs jobs ${verb} <id> [<id>…]${state === "dismissed" ? ` --reason <${DISMISS_REASON_IDS.join("|")}> [--why "…"]` : state === "saved" ? ' [--why "…"]' : ""} (the roleId from jobs list)`);
  const reason = f.reason?.trim().toLowerCase();
  if (reason && state !== "dismissed") throw new SourceError("--reason is for jobs dismiss");
  if (reason && !(DISMISS_REASON_IDS as string[]).includes(reason)) throw new SourceError(`"${f.reason}" isn't a reason. Reasons: ${DISMISS_REASON_IDS.map((r) => `${r} (${DISMISS_REASONS[r as DismissReason].says})`).join(", ")}`);
  const by = f.by ?? "person";
  if (by !== "person" && by !== "agent") throw new SourceError("--by takes person or agent");
  const who = activeWho();
  if (!who) throw new SourceError("which search? A job is saved or dismissed for a search: `ojs search use <name>`, or --search");
  const why = f.why?.join("; ");
  const store = openStore(storePath());
  try {
    const views = await searchViews(store, who, ids);
    const done = store.tx(() =>
      ids.map((id) => {
        const v = views.get(id);
        const band = v?.current?.evaluation.band;
        const s = setRoleState(store, { ...who, roleId: id, state, by, ...(reason ? { reason: reason as DismissReason } : {}), ...(why ? { why } : {}), ...(band ? { band } : {}) });
        return { roleId: id, title: v?.title ?? "", company: v?.company ?? "", ...s };
      }),
    );
    const nudges = state === "dismissed" ? dismissNudges(store, who.person, who.search) : [];
    const said = { saved: "Saved", dismissed: "Dismissed", seen: "Restored" }[state];
    const lines = done.map((d) => `${said} job ${d.roleId}${d.title ? `: ${d.title} at ${d.company}` : ""}${d.reason ? ` (${DISMISS_REASONS[d.reason].says})` : ""}.`);
    if (state === "dismissed" && !reason) lines.push(`No reason given. A reason (--reason ${DISMISS_REASON_IDS.join("|")}) helps: when one keeps coming up, the list asks whether a preference should change.`);
    if (state === "dismissed") lines.push(`Hidden from jobs list; jobs restore ${ids.join(" ")} brings ${ids.length === 1 ? "it" : "them"} back.`);
    if (reason === "judgment") lines.push("Kept as a disagreement with the judgment: it doesn't change any preference.");
    for (const n of nudges) lines.push(`That's ${n.count} dismissed as "${n.says}": worth a look at ${n.prefs.join(", ")}? Only if they agree (ojs prefs set), then ojs jobs nudge ${n.reason} --changed; or --kept.`);
    out(lines.join("\n"), { search: who, state, jobs: done, ...(nudges.length ? { nudges } : {}) });
  } finally {
    store.close();
  }
}

const CHECK_SAYS: Record<RoleCheck["outcome"], string> = {
  open: "Still open",
  closed: "Closed",
  "closing-date-passed": "Closing date passed",
  "cant-check": "Can't check",
  failed: "Couldn't check",
};
const HOW_SAYS: Record<RoleCheck["ads"][number]["how"], string> = { board: "on its own board", details: "at its source", recent: "seen open in the last day", none: "" };

/** jobs check: whether saved and applied-to jobs are still open, each through its own source. */
async function checkCommand(args: string[], f: Flags, out: Out): Promise<void> {
  const ids = args.map((a) => Number.parseInt(a, 10));
  if (ids.some((n) => !(n > 0))) throw new SourceError("usage: ojs jobs check [<id>…] [--again] (the roleId from jobs list; without ids, every saved job and every application in this search)");
  const who = activeWho();
  if (!ids.length && !who) throw new SourceError("which search? Without ids, jobs check looks at a search's saved jobs and applications: `ojs search use <name>`, or give ids");
  const on = (await loadConfig()).jobBoardsOn;
  const apps = who ? await applications(personDir(undefined, who.person), who.search) : [];
  const sent = new Set(apps.filter((a) => a.sent.length).map((a) => a.roleId));
  const store = openStore(storePath());
  try {
    const roleIds = ids.length ? ids : [...new Set([...watchedRoles(store, who!.person, who!.search), ...apps.map((a) => a.roleId)])];
    if (!roleIds.length) return out("No saved jobs or applications in this search to check. Save the ones they'd apply to first (ojs jobs save <id>).", { search: who, checked: [] });
    const checked = await checkRoles(store, roleIds, {
      boardFor: (s) => BOARD_SOURCES[s],
      detailsFor: (s) => adDetailsFor(s, on),
      sighting: companySighting,
      env: process.env,
      ...(f.again ? { againAfterHours: 0 } : {}),
    });
    const today = new Date().toISOString().slice(0, 10);
    const jobs = checked.map((c) => {
      const applied = sent.has(c.roleId);
      let next: string | undefined;
      if (c.outcome === "closed") next = applied ? "The ad has closed. That isn't an answer: the application carries on, and nothing changes in the tracker." : "It closed before they applied. Ask whether to keep it saved or dismiss it (ojs jobs dismiss <id> --reason other --why \"ad closed\").";
      else if (c.outcome === "closing-date-passed") next = "Its closing date has passed, but the source can't say whether it's closed. Open the link to see.";
      else if (c.outcome === "cant-check") next = c.ads.every((a) => a.source === "self") ? "Added by hand, so there's no ad to check." : "This source has no way to check one ad: open the link to see.";
      else if (c.outcome === "failed") next = `The source didn't answer (${c.ads.find((a) => a.why)?.why ?? "no reason given"}). Try again later.`;
      else if (c.closesAt && !applied) next = c.closesAt < today ? undefined : `Applications close on ${c.closesAt}.`;
      return { ...c, applied, ...(next ? { next } : {}) };
    });
    const lines = jobs.map((j) => {
      const how = j.ads.find((a) => a.result === (j.outcome === "open" ? "open" : "closed"))?.how;
      const head = `${CHECK_SAYS[j.outcome]}: ${j.title} at ${j.company} (job ${j.roleId})${how && HOW_SAYS[how] ? `, ${HOW_SAYS[how]}` : ""}`;
      return [head, ...(j.next ? [`  ${j.next}`] : []), ...(j.outcome !== "open" && j.outcome !== "closed" && j.url ? [`  ${j.url}`] : [])].join("\n");
    });
    const counts = Object.fromEntries((Object.keys(CHECK_SAYS) as RoleCheck["outcome"][]).map((k) => [k, jobs.filter((j) => j.outcome === k).length]));
    out(lines.join("\n"), { ...(who ? { search: who } : {}), counts, checked: jobs });
  } finally {
    store.close();
  }
}

async function nudgeCommand(args: string[], f: Flags, out: Out): Promise<void> {
  const reason = args[0]?.trim().toLowerCase();
  if (!reason || f.changed === f.kept) throw new SourceError(`usage: ojs jobs nudge <reason> --changed | --kept. Reasons: ${DISMISS_REASON_IDS.join(", ")}`);
  if (!(DISMISS_REASON_IDS as string[]).includes(reason)) throw new SourceError(`"${reason}" isn't a reason. Reasons: ${DISMISS_REASON_IDS.join(", ")}`);
  const who = activeWho();
  if (!who) throw new SourceError("which search? `ojs search use <name>`, or --search");
  const answer = f.changed ? "changed" : "kept";
  const store = openStore(storePath());
  try {
    answerNudge(store, { ...who, reason: reason as DismissReason, answer });
  } finally {
    store.close();
  }
  out(`Noted: preferences ${answer === "changed" ? "changed" : "kept as they are"}. Asked again only after another ${NUDGE_AFTER} jobs dismissed for that reason.`, { search: who, reason, answer });
}

async function settleCommand(verdict: "same" | "different", args: string[], f: Flags, out: Out): Promise<void> {
  const ids = args.map((a) => Number.parseInt(a, 10));
  if (ids.length !== 2 || ids.some((n) => !(n > 0))) throw new SourceError(`usage: ojs jobs ${verdict} <id> <id> [--why "…"] [--by person]: the two jobs' roleId, from maybeSame`);
  const by = f.by ?? "ai";
  if (by !== "ai" && by !== "person") throw new SourceError("--by takes ai or person");
  const store = openStore(storePath());
  try {
    const r = (() => {
      try {
        return settlePair(store, ids[0]!, ids[1]!, verdict, by, f.why?.join(" ").trim() || undefined, new Date().toISOString());
      } catch (e) {
        throw new SourceError((e as Error).message);
      }
    })();
    out(
      verdict === "same" ? `Saved: ${ids[0]} and ${ids[1]} are one job (now ${r.merged}), with every ad kept.` : `Saved: ${ids[0]} and ${ids[1]} are different jobs. They won't be asked about again.`,
      { roles: ids, verdict, by, ...(r.merged ? { merged: r.merged } : {}) },
    );
  } finally {
    store.close();
  }
}

async function showCommand(args: string[], f: Flags, out: Out): Promise<void> {
  const id = Number.parseInt(args[0] ?? "", 10);
  if (!(id > 0)) throw new SourceError("usage: ojs jobs show <id> (the roleId from jobs list --json)");
  const on = (await loadConfig()).jobBoardsOn;
  const store = openStore(storePath());
  try {
    const r = await readFullAd(store, id, { detailsFor: f["no-fetch"] ? () => undefined : (s) => adDetailsFor(s, on), isOwnBoard, env: process.env });
    if (!r) throw new SourceError(`no job ${id} in the store. jobs list --json gives each job's roleId`);
    const { role, ad, full, read } = r;
    const age = adAge(role.firstSeen);
    const closesAt = role.ads.map((a) => a.job.closesAt).filter(Boolean).sort()[0];
    const facts = savedFacts(store, role.roleId);
    const text = ad?.job.description?.trim() ?? "";
    const sponsors = await jobSponsors(store, role);
    // Looked at closely: no longer new to the search.
    const who = activeWho();
    if (who) markSeen(store, who.person, who.search, [id, role.roleId]);
    const ads = role.ads.map((a) => ({
      id: a.job.id,
      source: a.job.source,
      url: a.job.url,
      locations: a.job.locations,
      pay: a.job.pay,
      firstSeen: a.firstSeen,
      lastSeen: a.lastSeen,
      ...(a.closedAt ? { closedAt: a.closedAt } : {}),
      fullText: hasFullText(a.job),
    }));
    const places = [...new Set(role.ads.flatMap((a) => a.job.locations))];
    const pay = payLine(role.ads.flatMap((a) => a.job.pay));
    const readLine = !read
      ? ""
      : read.result === "read"
        ? `Read the whole ad from ${read.adId.split(":")[0]} just now.`
        : read.result === "gone"
          ? `${read.adId.split(":")[0]} says that ad is gone: marked closed.`
          : read.result === "no text"
            ? `Asked ${read.adId.split(":")[0]} for the whole ad: it had no text.`
            : `Couldn't read the whole ad from ${read.adId.split(":")[0]}: ${read.why}`;
    const agency = postedByAgency(role.company, role.ads, isOwnBoard);
    const closedSays = ad && !ad.closedAt ? saysClosed(text) : undefined;
    const textNote = !ad ? "No ads saved for this job." : full ? "" : text ? "Only the start of the ad: judge it with low confidence, or open the link." : "No ad text from these sources: open the link to read it.";
    const human = [
      `${role.title} at ${role.company}  (job ${role.roleId})`,
      `  ${[places.slice(0, 3).join("; ") || "no location given", pay, `first seen ${role.firstSeen.slice(0, 10)} (${age.days} day${age.days === 1 ? "" : "s"} ago${age.stale ? ", likely stale" : ""})`, closesAt ? `closes ${closesAt}` : ""].filter(Boolean).join(" · ")}`,
      ...(agency ? [`  ${agency.why} ${AGENCY_MEANS}`] : []),
      ...(closedSays ? [`  The ad says it has closed: "${closedSays}"`] : []),
      "  Ads:",
      ...ads.map((a) => `    ${a.source.padEnd(16)}${a.closedAt ? `closed ${a.closedAt.slice(0, 10)}` : "open".padEnd(17)}  ${a.url}`),
      ...(readLine ? ["", `  ${readLine}`] : []),
      ...(textNote ? ["", `  ${textNote}`] : []),
      ...(facts ? ["", `  Facts read ${facts.at.slice(0, 10)}${factsAreCurrent(facts, text) ? "" : " (the ad has changed since: read again)"}:`, ...sayFacts(facts.facts).map((l) => `    ${l}`)] : []),
      ...(sponsors.length ? ["", ...sponsors.flatMap((a) => sponsorLines(role.company, a)).map((l) => `  ${l}`)] : []),
      ...(text ? ["", ...text.split("\n").map((l) => (l ? `  ${l}` : ""))] : []),
    ];
    out(human.join("\n").trimEnd(), {
      roleId: role.roleId,
      company: role.company,
      title: role.title,
      firstSeen: role.firstSeen,
      lastSeen: role.lastSeen,
      age,
      ...(closesAt ? { closesAt } : {}),
      ...(agency ? { agency } : {}),
      ...(closedSays ? { saysClosed: closedSays } : {}),
      ads,
      text: ad ? { adId: ad.job.id, source: ad.job.source, full, hash: adTextHash(text), text } : null,
      ...(read ? { read } : {}),
      ...(facts ? { facts: { adId: facts.adId, current: factsAreCurrent(facts, text), by: facts.by, ...(facts.model ? { model: facts.model } : {}), at: facts.at, facts: facts.facts } } : {}),
      ...(sponsors.length ? { sponsor: sponsors.map((a) => sponsorView(role.company, a)) } : {}),
    });
  } finally {
    store.close();
  }
}

/** What the lists of visa sponsors say about a job's company, for someone whose profile makes that matter. */
async function jobSponsors(store: Store, role: RoleWithAds): Promise<SponsorAnswer[]> {
  let person: string;
  try {
    person = activePerson();
  } catch {
    return [];
  }
  const checker = await sponsorsFor(store, { env: process.env, person });
  return checker?.forJob(companyNames(store, role), role.ads.map((a) => a.job)) ?? [];
}

async function briefCommand(out: Out): Promise<void> {
  let person: string;
  try {
    person = activePerson();
  } catch {
    throw new SourceError("no one is set up in this workspace yet: start with the flow skill");
  }
  const profile = await loadProfile();
  if (!profile.exists && !profile.roles.length) throw new SourceError(`${person} has no profile yet (step 1: import a CV)`);
  const brief = profileBrief(profile);
  out(brief, { brief, hash: briefHash(brief), roles: profile.roles.length, pastLives: profile.pastLives.length });
}

/** Facts as short lines: what the ad says, then its requirements. */
function sayFacts(f: RoleFacts): string[] {
  const pay = f.pay?.value;
  const money = (n?: number) => (n === undefined ? "" : n.toLocaleString("en-GB"));
  const lines = [
    [f.workMode && `${f.workMode.value}${f.officeDays ? `, ${f.officeDays.value} office day${f.officeDays.value === 1 ? "" : "s"} a week` : ""}`, f.places && f.places.value.join("; "), f.contract?.value, f.hours?.value, f.start && `starts ${f.start.value}`]
      .filter(Boolean)
      .join(" · "),
    pay ? `Pay: ${pay.currency} ${[money(pay.min), money(pay.max)].filter(Boolean).join("–")} a ${pay.period}${pay.covers ? ` (${pay.covers})` : ""}` : "Pay: not stated",
    f.level && [f.level.years && `${f.level.years.value}+ years`, f.level.leads && `leads ${f.level.leads.value}`, f.level.scope && `scope: ${f.level.scope.value}`, f.level.reportsTo && `reports to ${f.level.reportsTo.value}`, f.level.mixed && `mixed level: ${f.level.mixed.value}`].filter(Boolean).join(" · "),
    f.visa && `Visa sponsorship: ${f.visa.value}`,
    f.languages && `Languages: ${f.languages.value.join(", ")}`,
    ...f.requirements.map((r) => `${r.id} ${r.importance.padEnd(6)} ${r.kind === "gate" ? "[gate] " : ""}${r.text}${r.inferred ? " (guessed, not in the ad)" : ""}`),
    ...f.notes.map((n) => `Note: ${n}`),
  ];
  return lines.filter((l): l is string => !!l);
}

/** What checking the facts changed: quotes not found, importance lowered. */
function sayCheck(c: FactsCheck): string[] {
  return [
    ...c.dropped.map((d) => `Dropped ${d.fact}: "${d.quote}" ${d.why}.`),
    ...c.lowered.map((l) => `${l.id} ${l.text}: ${l.from} lowered to ${l.to}, ${l.why}.`),
  ];
}

async function factsCommand(args: string[], f: Flags, out: Out): Promise<void> {
  const id = Number.parseInt(args[0] ?? "", 10);
  if (!(id > 0)) throw new SourceError('usage: ojs jobs facts <id> [--yaml "<facts>" | --file <path> | --judge] (the roleId from jobs list --json)');
  const answer = f.yaml ?? (f.file ? await readFile(f.file, "utf8") : undefined);
  const by = f.by ?? "agent";
  if (answer && by !== "agent" && by !== "person") throw new SourceError("--by takes agent or person");
  const config = await loadConfig();
  const store = openStore(storePath());
  try {
    // The answer is checked against the ad as it is now, so no fetch then: it was read before (jobs facts or show).
    const fetch = !answer && !f["no-fetch"];
    const r = await readFullAd(store, id, { detailsFor: fetch ? (s) => adDetailsFor(s, config.jobBoardsOn) : () => undefined, isOwnBoard, env: process.env });
    if (!r) throw new SourceError(`no job ${id} in the store. jobs list --json gives each job's roleId`);
    const { role, ad, full } = r;
    const text = ad?.job.description?.trim() ?? "";
    if (!ad || !text) throw new SourceError(`job ${role.roleId} has no ad text to read facts from: open its link (jobs show ${role.roleId}) and read it there.`);
    const adInfo = { title: role.title, company: role.company, text };
    const before = savedFacts(store, role.roleId);
    const lowConfidence = full ? "" : "Only the start of the ad was there: these facts are partial.";

    const saved = (check: FactsCheck, savedBy: "agent" | "ai" | "person", model?: string, tried?: unknown) => {
      const s = saveFacts(store, { roleId: role.roleId, adId: ad.job.id, text, check, by: savedBy, ...(model ? { model } : {}) });
      const human = [
        `Saved the facts for ${role.title} at ${role.company} (job ${role.roleId})${model ? `, read by ${model}` : ""}: ${check.quotes.checked - check.quotes.failed} of ${check.quotes.checked} quotes found in the ad.`,
        ...sayFacts(s.facts).map((l) => `  ${l}`),
        ...sayCheck(check).map((l) => `  ${l}`),
        ...(lowConfidence ? ["", `  ${lowConfidence}`] : []),
      ];
      out(human.join("\n"), { roleId: role.roleId, saved: true, by: savedBy, ...(model ? { model } : {}), adId: ad.job.id, full, facts: s.facts, dropped: check.dropped, lowered: check.lowered, quotes: check.quotes, ...(tried ? { tried } : {}) });
    };

    if (answer) return saved(checkFacts(parseFactsYaml(answer), adInfo), by as "agent" | "person");

    if (f.judge) {
      if (factsAreCurrent(before, text) && !f.again) {
        return out(`The facts for job ${role.roleId} were read from this ad already (${before!.at.slice(0, 10)}): --again reads it again.\n${sayFacts(before!.facts).map((l) => `  ${l}`).join("\n")}`, {
          roleId: role.roleId,
          saved: false,
          current: true,
          facts: before!.facts,
        });
      }
      const light = resolveProvider(config, f.provider, process.env, { light: true });
      const strong = resolveProvider(config, f.provider, process.env);
      if (!f.json) process.stderr.write(`Reading the ad with ${light.id}…\n`);
      const read = await readFacts({ light, strong }, adInfo);
      return saved(read.check, "ai", read.model, read.tried);
    }

    // No answer yet: the question, for the agent to answer in conversation.
    const saveWith = `ojs jobs facts ${role.roleId} --file <path>`;
    out(
      [
        `${role.title} at ${role.company} (job ${role.roleId})`,
        before ? `Facts saved ${before.at.slice(0, 10)}${factsAreCurrent(before, text) ? "" : " (the ad has changed since: read again)"}.` : "No facts saved yet.",
        ...(lowConfidence ? [lowConfidence] : []),
        "",
        FACTS_QUESTION,
        "",
        "Hand the facts back as YAML, like this:",
        FACTS_YAML_EXAMPLE,
        "",
        `Save with: ${saveWith} (or --yaml '…')`,
        "",
        factsPrompt(adInfo),
      ].join("\n"),
      {
        roleId: role.roleId,
        company: role.company,
        title: role.title,
        full,
        current: factsAreCurrent(before, text),
        ...(before ? { facts: before.facts } : {}),
        question: FACTS_QUESTION,
        yamlExample: FACTS_YAML_EXAMPLE,
        ad: factsPrompt(adInfo),
        saveWith,
      },
    );
  } finally {
    store.close();
  }
}

const BAND_WORD: Record<Evaluation["band"], string> = { strong: "Strong", good: "Good", maybe: "Maybe", weak: "Weak" };

/** An evaluation as short lines: the band and what it rests on. */
function sayEvaluation(e: Evaluation, fit: SearchFit): string[] {
  const status = e.status === "ruled-out" ? " (ruled out)" : e.status === "cant-apply" ? " (can't apply)" : "";
  const lines = [`${BAND_WORD[e.band]}${status} · confidence ${e.confidence.level}${e.confidence.why.length ? `: ${e.confidence.why.join("; ")}` : ""}`];
  for (const r of e.ruledOutBy) lines.push(`Ruled out: ${r.rule}${r.quote ? `: "${r.quote}"` : ""}${r.why ? ` (${r.why})` : ""}`);
  for (const g of e.cantApplyBy) lines.push(`Can't apply: ${g.text}${g.quote ? `: "${g.quote}"` : ""}${g.profile ? `; you: "${g.profile}"` : "; your profile doesn't show it"}`);
  for (const g of e.checkFirst) lines.push(`Check first: ${g.text}${g.quote ? `: "${g.quote}"` : ""}; your profile doesn't say, so this is held at maybe`);
  for (const r of e.doubts) lines.push(`May break a rule: ${r.rule}${r.quote ? `: "${r.quote}"` : ""}${r.why ? ` (${r.why})` : ""}; held at maybe until you ask`);
  if (e.noRequirements) lines.push(`${e.noRequirements.partAd ? "Only part of the ad was read, and it" : "The ad"} lists no requirements, so it's no higher than maybe: read the whole ad`);
  for (const x of e.against) lines.push(`Against a preference (${{ jobTypes: "kind of contract", companies: "kind of company", industries: "industry" }[x.want]})${x.quote ? `: "${x.quote}"` : ""}${x.why ? ` (${x.why})` : ""}; a band lower on Want`);
  if (e.status === "listed" && e.silentOn.length) lines.push(`Ask before applying: the ad says nothing about ${e.silentOn.join("; ")}`);
  if (e.tooFar) lines.push(`Too far: ${e.tooFar.why.replace(/\.$/, "")}; held at maybe`);
  if (e.ask) lines.push(`Could be ${e.ask.couldBe}: ask them about ${sayAskAbout(e.ask.about)}, which the ad doesn't say enough about`);
  if (e.want) {
    const parts = e.want.parts.map((p) => `${p.priority} ${p.from === "pay" ? `${Math.round(p.value! * 100) / 100} on your pay scale` : p.verdict}`);
    lines.push(`Want: ${e.want.band}${e.want.cappedAt ? ` (held at ${e.want.cappedAt}: the ad says little about what matters to you)` : ""} · ${parts.join(", ")}`);
  }
  if (e.pay.flags.length) lines.push(`Pay: ${e.pay.flags.join("; ")}`);
  if (e.fit) lines.push(`Fit: ${e.fit.band}${e.fit.above ? " (a band lower: above your level)" : ""} · ${sayFitCounts(e.fit, fit)}`);
  const level = { same: "about your level", below: "below your level: may be read as overqualified, so say why you want it", above: e.fit?.stepUp ? "above your level: the step up this search asks for" : "above your level: a stretch", unclear: "level unclear" }[e.level.verdict];
  lines.push(`Level: ${level}${e.level.why ? ` (${e.level.why})` : ""}`);
  for (const x of fit.fits) lines.push(`+ ${x}`);
  for (const x of fit.missing) lines.push(`- ${x}`);
  return lines;
}

/** Everything a fit is judged from, for the active search; reads the facts first when asked to. */
async function fitSetup(store: Store, id: number, f: Flags, readFactsIfNeeded: boolean): Promise<FitSetup> {
  const who = activeWho();
  if (!who) throw new SourceError("no search chosen: a fit is judged for one search (`ojs search use <name>`, or --search)");
  const config = await loadConfig();
  const models = () => ({ light: resolveProvider(config, f.provider, process.env, { light: true }), strong: resolveProvider(config, f.provider, process.env) });
  return coreFitSetup(store, { env: process.env, ...who }, id, {
    ...(readFactsIfNeeded ? { readFacts: { models } } : {}),
    ...(readFactsIfNeeded && !f["no-fetch"] ? { detailsFor: (s: string) => adDetailsFor(s, config.jobBoardsOn) } : {}),
    onStep: (text) => {
      if (!f.json) process.stderr.write(`${text}…\n`);
    },
  });
}

async function fitCommand(args: string[], f: Flags, out: Out): Promise<void> {
  const id = Number.parseInt(args[0] ?? "", 10);
  if (!(id > 0)) throw new SourceError('usage: ojs jobs fit <id> [--yaml "<fit>" | --file <path> | --judge] (the roleId from jobs list --json)');
  const answer = f.yaml ?? (f.file ? await readFile(f.file, "utf8") : undefined);
  const by = f.by ?? "agent";
  if (answer && by !== "agent" && by !== "person") throw new SourceError("--by takes agent or person");
  const store = openStore(storePath());
  try {
    const s = await fitSetup(store, id, f, !!f.judge);
    const { role, ctx } = s;
    const before = savedFit(store, s.person, s.search, role.roleId);
    const state = fitState(before, s.hashes, ctx.preferences);
    const evaluate = (fit: SearchFit) => combine({ facts: ctx.facts, fit, preferences: ctx.preferences, fullText: s.full, asked: s.asked });
    const head = `${role.title} at ${role.company} (job ${role.roleId}), for ${s.person}'s "${s.search}" search`;

    const saved = (fit: SearchFit, check: { dropped: unknown[]; lowered: unknown[]; unmatched: string[]; quotes: { checked: number; failed: number } }, savedBy: "agent" | "ai" | "person", extra: Record<string, unknown> = {}) => {
      const evaluation = evaluate(fit);
      saveFit(store, { person: s.person, search: s.search, roleId: role.roleId, hashes: s.hashes, fit, evaluation, by: savedBy, ...(extra.model ? { model: extra.model as string } : {}), quotes: check.quotes });
      const notes = [
        ...(check.dropped as { what: string; quote: string; why: string }[]).map((d) => `Not counted, ${d.what}: "${d.quote}" ${d.why}.`),
        ...(check.lowered as { id: string; text: string; why: string }[]).map((l) => `${l.id} ${l.text}: strong lowered to partial, ${l.why}.`),
        ...check.unmatched.map((u) => `Not this search's: ${u}.`),
      ];
      const human = [`Saved: ${head}${extra.model ? `, judged by ${extra.model}${extra.runs && (extra.runs as number) > 1 ? ` (${extra.runs} runs)` : ""}` : ""}.`, ...sayEvaluation(evaluation, fit).map((l) => `  ${l}`), ...notes.map((l) => `  ${l}`)];
      out(human.join("\n"), { roleId: role.roleId, person: s.person, search: s.search, saved: true, by: savedBy, ...extra, band: evaluation.band, status: evaluation.status, evaluation, fit, dropped: check.dropped, lowered: check.lowered, unmatched: check.unmatched, quotes: check.quotes });
    };

    if (answer) {
      const input = parseFitYaml(answer);
      const check = checkFit(input, ctx);
      // Only priorities, onto a fit that's otherwise current: merged, the rest kept.
      if (onlyPriorities(input) && before && (state.state === "current" || state.state === "partial")) {
        const names = input.priorities.map((x) => x.priority);
        return saved(fitNow(mergePriorities(before.fit, check.fit, names), ctx.facts, ctx.preferences), check, by as "agent" | "person", { merged: names });
      }
      return saved(check.fit, check, by as "agent" | "person");
    }

    if (f.judge) {
      if (state.state === "current" && !f.again) {
        const fit = fitNow(before!.fit, ctx.facts, ctx.preferences);
        const evaluation = evaluate(fit);
        return out([`${head}: judged already (${before!.at.slice(0, 10)}), still current. --again judges it again.`, ...sayEvaluation(evaluation, fit).map((l) => `  ${l}`)].join("\n"), {
          roleId: role.roleId,
          person: s.person,
          search: s.search,
          saved: false,
          state: state.state,
          band: evaluation.band,
          status: evaluation.status,
          evaluation,
          fit,
        });
      }
      const provider = resolveProvider(await loadConfig(), f.provider, process.env);
      const only = state.state === "partial" && !f.again ? state.newPriorities : undefined;
      if (!f.json) process.stderr.write(`Judging ${only ? `${only.join(", ")} ` : "the fit "}with ${provider.id}…\n`);
      const read = await readFit(provider, ctx, { fullText: s.full, ...(only ? { only } : {}) });
      const check = { ...read.check, quotes: read.quotes };
      if (only) return saved(fitNow(mergePriorities(before!.fit, read.fit, only), ctx.facts, ctx.preferences), check, "ai", { model: read.model, merged: only });
      return saved(read.fit, check, "ai", { model: read.model, runs: read.runs });
    }

    // No answer: the question, or the saved fit when it's current.
    const only = state.state === "partial" ? state.newPriorities : undefined;
    const current = before && state.state !== "stale" ? fitNow(before.fit, ctx.facts, ctx.preferences) : undefined;
    const evaluation = current ? evaluate(current) : undefined;
    const saveWith = `ojs jobs fit ${role.roleId} --file <path>`;
    const stateLine =
      state.state === "none" ? "Not judged for this search yet." : state.state === "current" ? `Judged ${before!.at.slice(0, 10)}, still current.` : `Judged ${before!.at.slice(0, 10)}; ${state.why.join("; ")}: judge it again.`;
    const asking = state.state !== "current";
    out(
      [
        head,
        stateLine,
        ...(evaluation ? sayEvaluation(evaluation, current!).map((l) => `  ${l}`) : []),
        ...(asking
          ? ["", FIT_QUESTION, "", ...(only ? [`Judge only these priorities: ${only.join(", ")}; they're merged into the saved fit.`, ""] : []), "Hand the fit back as YAML, like this:", FIT_YAML_EXAMPLE, "", `Save with: ${saveWith} (or --yaml '…')`, "", fitPrompt(ctx, only)]
          : []),
      ].join("\n"),
      {
        roleId: role.roleId,
        person: s.person,
        search: s.search,
        title: role.title,
        company: role.company,
        full: s.full,
        state: state.state,
        ...(state.why.length ? { why: state.why } : {}),
        ...(only ? { only } : {}),
        ...(evaluation ? { band: evaluation.band, status: evaluation.status, evaluation, fit: current } : {}),
        ...(asking ? { question: FIT_QUESTION, yamlExample: FIT_YAML_EXAMPLE, prompt: fitPrompt(ctx, only), saveWith } : {}),
      },
    );
  } finally {
    store.close();
  }
}

async function judgeCommand(f: Flags, out: Out): Promise<void> {
  if (!f.yaml) throw new SourceError('usage: ojs jobs judge --yaml "[{title: …, verdict: …, of: …, why: …}]" [--by person]');
  const by = f.by ?? "ai";
  if (by !== "ai" && by !== "person") throw new SourceError("--by takes ai or person");
  const st = await searchTitles();
  if (!("titles" in st)) throw new SourceError(`nothing to judge against: ${st.why}`);
  const n = await saveCalls(parseSavedCalls(f.yaml), st.titles, searchDir(), by);
  out(`Saved ${n} verdict${n === 1 ? "" : "s"} for ${st.person}'s "${st.search}" search${by === "person" ? " (yours: kept even when the titles change)" : ""}.`, { saved: n, by, search: st.search });
}

async function switchCommand(on: boolean, args: string[], f: Flags, out: Out): Promise<void> {
  const [id] = args;
  const optional = Object.values(SEARCH_SOURCES).filter((s) => s.optIn).map((s) => s.id);
  if (!id) throw new SourceError(`usage: ojs jobs ${on ? "on" : "off"} <job board>. Job boards that are off by default: ${optional.join(", ") || "none"}`);
  const source = searchSource(id);
  if (!source.optIn) throw new SourceError(`${source.name} is always on: nothing to switch.`);
  const config = await loadConfig();
  const was = config.jobBoardsOn.includes(source.id);
  if (on && !was && !f.yes) {
    return out(`${source.name} is off. Before you switch it on:\n\n${source.optIn}\n\nTo switch it on: ojs jobs on ${source.id} --yes`, { board: source.id, on: false, why: source.optIn, confirmWith: `ojs jobs on ${source.id} --yes` });
  }
  if (on !== was) {
    config.jobBoardsOn = on ? [...config.jobBoardsOn, source.id] : config.jobBoardsOn.filter((b) => b !== source.id);
    await saveConfig(config);
  }
  out(`${source.name} is ${on ? "on" : "off"}${on === was ? " already" : ""}.`, { board: source.id, on });
}

export async function jobsCommand(rest: string[], f: Flags, out: Out): Promise<void> {
  const [sub, ...args] = rest;
  switch (sub) {
    case "fetch":
      return fetchCommand(args, f, out);
    case "search":
      return searchCommand(args, f, out);
    case "judge":
      return judgeCommand(f, out);
    case "show":
      return showCommand(args, f, out);
    case "check":
      return checkCommand(args, f, out);
    case "plan":
      return planCommand(args, f, out);
    case "prune":
      return pruneCommand(f, out);
    case "brief":
      return briefCommand(out);
    case "facts":
      return factsCommand(args, f, out);
    case "fit":
      return fitCommand(args, f, out);
    case "list":
      return listCommand(f, out);
    case "todo":
      return todoCommand(f, out);
    case "save":
      return stateCommand("saved", args, f, out);
    case "dismiss":
      return stateCommand("dismissed", args, f, out);
    case "restore":
      return stateCommand("seen", args, f, out);
    case "nudge":
      return nudgeCommand(args, f, out);
    case "paths":
      return pathsCommand(args, f, out);
    case "same":
    case "different":
      return settleCommand(sub, args, f, out);
    case "from":
      return fromCommand(args, f, out);
    case "told":
      return toldCommand(args, f, out);
    case "add":
    case "text":
      return pastedCommand(sub, args, f, out);
    case "on":
    case "off":
      return switchCommand(sub === "on", args, f, out);
    case "sources":
    case undefined: {
      const list = Object.values(BOARD_SOURCES).map((s) => ({ id: s.id, name: s.name, board: s.boardHint }));
      const on = (await loadConfig()).jobBoardsOn;
      const boards = Object.values(SEARCH_SOURCES).map((s) => ({
        id: s.id,
        name: s.name,
        covers: s.covers,
        places: s.places,
        ...(s.countries ? { countries: s.countries } : {}),
        ...(s.optIn ? { optIn: true, on: isSwitchedOn(s, on) } : {}),
        ...(s.keys ? { keys: s.keys.env, keysReady: s.keys.env.every((n) => process.env[n]), signup: s.keys.signup, ...(s.keys.cost ? { keyCost: s.keys.cost } : {}) } : {}),
      }));
      const width = Math.max(...[...list, ...boards].map((s) => s.id.length)) + 2;
      const lines = ["Hiring systems we can read, one company at a time:", ...list.map((s) => `  ${s.id.padEnd(width)}${s.board}`), "", "Fetch one: ojs jobs fetch <source> <board>"];
      if (boards.length) {
        const key = (b: (typeof boards)[number]) => (b.keys ? (b.keysReady ? " (key set)" : ` (needs a ${b.keyCost ? `key, ${b.keyCost}` : "free key"}: ${b.keys.join(", ")})`) : "");
        const sw = (b: (typeof boards)[number]) => (b.optIn ? (b.on ? " (switched on)" : ` (off: ojs jobs on ${b.id} says why)`) : "");
        lines.push("", "Job boards we can search, across many companies:", ...boards.map((b) => `  ${b.id.padEnd(width)}${b.covers}${key(b)}${sw(b)}`), "", 'Search one: ojs jobs search <job board> "<words>" [--where <place>]');
      }
      const handed = Object.values(HANDED_SOURCES).map((h) => ({ id: h.id, name: h.name, via: h.via }));
      if (handed.length) lines.push("", "Through your AI's own connectors (it searches, then hands the jobs over):", ...handed.map((h) => `  ${h.id.padEnd(width)}${h.via}`), "", 'Hand them over: ojs jobs from <source> --file jobs.yaml');
      return out(lines.join("\n"), { sources: list, jobBoards: boards, handedOver: handed });
    }
    default:
      throw new SourceError(`unknown subcommand "jobs ${sub}". Run \`ojs help\`.`);
  }
}
