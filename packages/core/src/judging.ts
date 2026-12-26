/**
 * Reading and judging a search's jobs, shared by `ojs jobs` and the web app:
 * what a search's jobs are judged against, how each stands, what's still to
 * read or judge, and judging one job (its facts if needed, then the fit).
 * Every call names the person and search; nothing reads active.json.
 */
import { join } from "node:path";
import { boardSays, withBoardPay } from "./jobs/boardsays.ts";
import { combine, type Evaluation } from "./jobs/combine.ts";
import { readFullAd } from "./jobs/adtext.ts";
import { toldFor, toldHash, withTold } from "./jobs/told.ts";
import { type AdDetails, isOwnBoard } from "./jobs/index.ts";
import { asksFor, callsIn, judgeTitles, knownCalls, type TitleCall } from "./jobs/judge.ts";
import { factsAreCurrent, FactsReadError, readFacts, type SavedFacts, saveFacts, savedFacts } from "./jobs/rolefacts.ts";
import { type FitContext, type FitHashes, factsHash, fitNow, fitState, mergePriorities, prefsHash, readFit, saveFit, savedFit } from "./jobs/searchfit.ts";
import type { SearchFit } from "./jobs/fit.ts";
import { SourceError } from "./jobs/source.ts";
import type { Store } from "./jobs/store.ts";
import { type RoleView, roleViews, type TodoItem, todoFor } from "./jobs/triage.ts";
import { type GenerateRequest, type LLMProvider, ProviderAbortError, ProviderError } from "./llm/types.ts";
import { personDir, profileDir, searchesDir } from "./paths.ts";
import { preferencesFor } from "./people.ts";
import type { Preferences } from "./preferences.ts";
import { briefHash, profileBrief } from "./profile/brief.ts";
import { loadProfile } from "./profile/load.ts";
import { loadSearch } from "./search.ts";
import { titlesEmpty } from "./titles.ts";

type Env = Record<string, string | undefined>;

/** Whose search: named outright, with the env that says where the workspace is. */
export interface SearchWho {
  env: Env;
  person: string;
  search: string;
}

/** What a search's jobs are judged from: its preferences and the profile brief (empty before there's a profile). */
export async function judgingContext(w: SearchWho): Promise<{ preferences: Preferences; brief: string; hasProfile: boolean }> {
  const view = await preferencesFor(personDir(w.env, w.person), join(searchesDir(w.env, w.person), w.search));
  const profile = await loadProfile(profileDir(w.env, w.person));
  const hasProfile = profile.exists || profile.roles.length > 0;
  return { preferences: view.preferences, brief: hasProfile ? profileBrief(profile) : "", hasProfile };
}

/** Whether an ad's title is a job this search's folder asks for, at that level: what makes a job above them the step up they want. No AI. */
export async function askedIn(dir: string): Promise<(adTitle: string) => boolean> {
  const titles = (await loadSearch(dir)).titles;
  if (!titles || titlesEmpty(titles)) return () => false;
  const callOf = await callsIn(titles, dir);
  return (t) => asksFor(callOf(t));
}

/** How every role in the search stands now, from what's saved: no fetching, no AI. */
export async function searchViews(store: Store, w: SearchWho, roleIds?: number[]): Promise<Map<number, RoleView>> {
  const c = await judgingContext(w);
  return roleViews(store, { person: w.person, search: w.search, preferences: c.preferences, brief: c.brief, isOwnBoard, asked: await askedIn(join(searchesDir(w.env, w.person), w.search)), ...(roleIds ? { roleIds } : {}) });
}

/** How an ad's title relates to the search's titles, from rules and saved verdicts only (no AI). */
export type TitleTag = TitleCall["verdict"] | "unjudged";

/** A title's tag, for each of these titles. Every one "unjudged" when the search has no titles yet. */
export async function titleTags(w: SearchWho, adTitles: string[]): Promise<(title: string) => TitleTag> {
  return titleTagsIn(join(searchesDir(w.env, w.person), w.search), adTitles);
}

/** The same, for a search's folder. */
export async function titleTagsIn(dir: string, adTitles: string[]): Promise<(title: string) => TitleTag> {
  const titles = (await loadSearch(dir)).titles;
  if (!titles || titlesEmpty(titles)) return () => "unjudged";
  const { calls } = await knownCalls(adTitles, titles, dir);
  return (t) => calls.get(t)?.verdict ?? "unjudged";
}

/** The order jobs are read and judged in: the ones like theirs by title first. 9: not worth judging. */
export const TODO_ORDER: Record<TitleTag, number> = { core: 0, related: 1, open: 2, unjudged: 3, different: 9, excluded: 9 };

/** A job left out by its title alone: a different kind of job, not judged and not one they've saved or applied to. */
export const leftOutByTitle = (v: RoleView, tag: TitleTag): boolean => TODO_ORDER[tag] === 9 && !v.current && v.state.state !== "saved" && v.state.state !== "applied";

export interface TodoEntry extends TodoItem {
  tag: TitleTag;
}

/** Every job still to read or judge, the ones like theirs by title first, then newest first. */
export async function judgingTodo(store: Store, w: SearchWho, views?: Map<number, RoleView>): Promise<TodoEntry[]> {
  const all = views ?? (await searchViews(store, w));
  const tagOf = await titleTags(w, [...all.values()].map((v) => v.title));
  return [...all.values()]
    .map((v) => ({ v, tag: tagOf(v.title), todo: todoFor(v) }))
    .filter((x): x is { v: RoleView; tag: TitleTag; todo: TodoItem } => !!x.todo && !leftOutByTitle(x.v, x.tag))
    .sort((a, b) => TODO_ORDER[a.tag] - TODO_ORDER[b.tag] || b.v.firstSeen.localeCompare(a.v.firstSeen))
    .map((x) => ({ ...x.todo, tag: x.tag }));
}

/** The titles of jobs still to judge that nobody has checked against the search's titles yet. None when the search has no titles. */
export async function newTitles(store: Store, w: SearchWho): Promise<string[]> {
  const dir = join(searchesDir(w.env, w.person), w.search);
  const titles = (await loadSearch(dir)).titles;
  if (!titles || titlesEmpty(titles)) return [];
  const waiting = [...(await searchViews(store, w)).values()].filter((v) => todoFor(v) && v.state.state !== "saved" && v.state.state !== "applied");
  return (await knownCalls(waiting.map((v) => v.title), titles, dir)).unjudged;
}

export interface TitleCheck {
  /** Titles the AI was asked about. */
  checked: number;
  /** How many of those are a different kind of job. */
  different: number;
}

/**
 * Has the light model say what kind of job each new title is, so a payroll
 * job found by a warehouse search is never read and judged in full. Nothing
 * is asked when every title is known; the answers are remembered.
 */
export async function checkNewTitles(store: Store, w: SearchWho, light: () => LLMProvider, o: { call?: ProviderCall; onStep?: (text: string) => void } = {}): Promise<TitleCheck> {
  const fresh = await newTitles(store, w);
  if (!fresh.length) return { checked: 0, different: 0 };
  const provider = light();
  o.onStep?.(`Checking ${fresh.length === 1 ? "1 new job title" : `${fresh.length} new job titles`} with ${provider.id}`);
  const dir = join(searchesDir(w.env, w.person), w.search);
  const { calls } = await judgeTitles(fresh, (await loadSearch(dir)).titles!, dir, provider, o.call ? { call: o.call } : {});
  const got = fresh.map((t) => calls.get(t)).filter((c) => !!c);
  return { checked: got.length, different: got.filter((c) => c.verdict === "different").length };
}

/** The models a job is judged with: the light one reads the ad, the strong one judges the fit. */
export interface JudgeModels {
  light: LLMProvider;
  strong: LLMProvider;
}

/** The models, worked out only when an AI call is needed (so a fit already judged needs no provider set up). */
export type ModelsFor = () => JudgeModels;

export type ProviderCall = Pick<GenerateRequest, "signal" | "onEvent">;

export interface FitSetup {
  person: string;
  search: string;
  role: { roleId: number; title: string; company: string };
  full: boolean;
  /** Whether the title is a job this search asks for, at that level. */
  asked: boolean;
  facts: SavedFacts;
  /** True when the facts were read just now. */
  readFacts: boolean;
  ctx: FitContext;
  hashes: FitHashes;
}

export interface SetupOptions {
  /** Reads the ad's facts first when they aren't current; without it, that's an error. */
  readFacts?: { models: ModelsFor; call?: ProviderCall };
  /** The details call for a source, to read an ad in full (only used with readFacts). */
  detailsFor?: (source: string) => AdDetails | undefined;
  /** Before reading the facts: a line saying so. */
  onStep?: (text: string) => void;
}

/** Everything a fit is judged from: the search, its preferences, the brief, the ad and its current facts. */
export async function fitSetup(store: Store, w: SearchWho, roleId: number, o: SetupOptions = {}): Promise<FitSetup> {
  const c = await judgingContext(w);
  if (!c.hasProfile) throw new SourceError(`${w.person} has no profile yet (step 1: import a CV)`);
  const fetch = !!o.readFacts && !!o.detailsFor;
  const r = await readFullAd(store, roleId, { detailsFor: fetch ? o.detailsFor! : () => undefined, isOwnBoard, env: w.env });
  if (!r) throw new SourceError(`no job ${roleId} in the store. jobs list --json gives each job's roleId`);
  const text = r.ad?.job.description?.trim() ?? "";
  if (!r.ad || !text) throw new SourceError(`job ${r.role.roleId} has no ad text to judge it from: open its link (jobs show ${r.role.roleId}).`);
  let facts = savedFacts(store, r.role.roleId);
  let read = false;
  if (!factsAreCurrent(facts, text)) {
    if (!o.readFacts) throw new SourceError(`job ${r.role.roleId}'s facts ${facts ? "are from an older ad" : "haven't been read yet"}: read them first (ojs jobs facts ${r.role.roleId}).`);
    const models = o.readFacts.models();
    o.onStep?.(`Reading the ad's facts with ${models.light.id}`);
    const got = await readFacts(models, { title: r.role.title, company: r.role.company, text }, o.readFacts.call);
    facts = saveFacts(store, { roleId: r.role.roleId, adId: r.ad.job.id, text, check: got.check, by: "ai", model: got.model });
    read = true;
  }
  const told = toldFor(store, w, r.role.roleId);
  const board = withTold(boardSays(r.role.ads), told);
  const ctx: FitContext = { title: r.role.title, company: r.role.company, facts: withBoardPay(facts!.facts, board), adText: text, brief: c.brief, preferences: c.preferences, board };
  return {
    person: w.person,
    search: w.search,
    role: { roleId: r.role.roleId, title: r.role.title, company: r.role.company },
    full: r.full,
    asked: (await askedIn(join(searchesDir(w.env, w.person), w.search)))(r.role.title),
    facts: facts!,
    readFacts: read,
    ctx,
    hashes: { facts: factsHash(facts!), told: toldHash(told, c.preferences.salary), profile: briefHash(c.brief), prefs: prefsHash(c.preferences), places: board.places },
  };
}

export interface JudgeResult {
  roleId: number;
  title: string;
  company: string;
  /** False when the fit was current already and nothing was asked. */
  judged: boolean;
  readFacts: boolean;
  band: Evaluation["band"];
  status: Evaluation["status"];
  evaluation: Evaluation;
  fit: SearchFit;
  model?: string;
  runs?: number;
  /** The priorities judged and merged into the saved fit, when only those were asked. */
  merged?: string[];
  check?: { dropped: { what: string; quote: string; why: string }[]; lowered: { id: string; text: string; why: string }[]; unmatched: string[]; quotes: { checked: number; failed: number } };
  /** When the fit was current: the day it was judged. */
  judgedAt?: string;
}

export interface RoleJudgeOptions extends Omit<SetupOptions, "readFacts"> {
  models: ModelsFor;
  /** Judge again even when the saved fit is current. */
  again?: boolean;
  call?: ProviderCall;
}

/**
 * Judges one job for a search with the configured AI: reads its facts first
 * if needed, then the fit (only new priorities when that's all that's
 * missing), and saves both. A fit that's current is returned as it is.
 */
export async function judgeRole(store: Store, w: SearchWho, roleId: number, o: RoleJudgeOptions): Promise<JudgeResult> {
  const s = await fitSetup(store, w, roleId, { ...o, readFacts: { models: o.models, ...(o.call ? { call: o.call } : {}) } });
  const { role, ctx } = s;
  const before = savedFit(store, s.person, s.search, role.roleId);
  const state = fitState(before, s.hashes, ctx.preferences);
  const evaluate = (fit: SearchFit) => combine({ facts: ctx.facts, fit, preferences: ctx.preferences, fullText: s.full, asked: s.asked });
  const base = { roleId: role.roleId, title: role.title, company: role.company, readFacts: s.readFacts };

  if (state.state === "current" && !o.again) {
    const fit = fitNow(before!.fit, ctx.facts, ctx.preferences);
    const evaluation = evaluate(fit);
    return { ...base, judged: false, band: evaluation.band, status: evaluation.status, evaluation, fit, judgedAt: before!.at };
  }
  const only = state.state === "partial" && !o.again ? state.newPriorities : undefined;
  const strong = o.models().strong;
  o.onStep?.(`Judging ${only ? only.join(", ") : "the fit"} with ${strong.id}`);
  const read = await readFit(strong, ctx, { fullText: s.full, ...(only ? { only } : {}), ...(o.call ? { call: o.call } : {}) });
  const fit = only ? fitNow(mergePriorities(before!.fit, read.fit, only), ctx.facts, ctx.preferences) : read.fit;
  const evaluation = evaluate(fit);
  saveFit(store, { person: s.person, search: s.search, roleId: role.roleId, hashes: s.hashes, fit, evaluation, by: "ai", model: read.model, quotes: read.quotes });
  return {
    ...base,
    judged: true,
    band: evaluation.band,
    status: evaluation.status,
    evaluation,
    fit,
    model: read.model,
    runs: read.runs,
    ...(only ? { merged: only } : {}),
    check: { dropped: read.check.dropped, lowered: read.check.lowered, unmatched: read.check.unmatched, quotes: read.quotes },
  };
}

export interface BatchItem {
  roleId: number;
  title: string;
  company: string;
  band?: Evaluation["band"];
  status?: Evaluation["status"];
  error?: string;
}

/** How many jobs a batch judges at once. */
export const JUDGE_AT_ONCE = 3;

export interface BatchOptions extends RoleJudgeOptions {
  /** How many at once (3 unless said). */
  atOnce?: number;
  onStart?: (item: { roleId: number; title: string; company: string }) => void;
  /** A job judged and saved, or given up on (with its error). */
  onDone?: (item: BatchItem) => void;
  /** A job whose AI call failed while others were running: it waits to be tried once more. */
  onRetry?: (item: { roleId: number; title: string; company: string }) => void;
  /** The AI kept failing with several at once, so the rest go one at a time. */
  onSlow?: () => void;
  isStop?: (e: unknown) => boolean;
}

/**
 * Judges jobs a few at a time, saving each as it's done. An AI call that
 * fails while others are running is tried once more, and a second such
 * failure drops to one job at a time (some AIs limit how much they do at
 * once). One job failing never stops the rest, unless the same failure comes
 * twice running (a provider that isn't set up): the rest would fail too. A
 * stop (the signal) ends it at once. Results are in the order given.
 */
export async function judgeBatch(store: Store, w: SearchWho, items: { roleId: number; title: string; company: string }[], o: BatchOptions): Promise<BatchItem[]> {
  const queue = [...items];
  const done = new Map<number, BatchItem>();
  /** Failed once with others running, to try again: the job's error so far. */
  const retrying = new Map<number, BatchItem>();
  let width = Math.max(1, o.atOnce ?? JUDGE_AT_ONCE);
  let failedTogether = 0;
  let lastError: string | undefined;
  let halted = false;
  let stop: { error: unknown } | undefined;

  const finish = (r: BatchItem) => {
    retrying.delete(r.roleId);
    done.set(r.roleId, r);
    if (r.error !== undefined && r.error === lastError) halted = true;
    lastError = r.error;
    o.onDone?.(r);
  };
  const worker = async (n: number) => {
    while (n < width && !halted && !stop) {
      const x = queue.shift();
      if (!x) return;
      const together = width > 1;
      const job = { roleId: x.roleId, title: x.title, company: x.company };
      o.onStart?.(job);
      try {
        const r = await judgeRole(store, w, x.roleId, { ...o, again: false });
        finish({ ...job, band: r.band, status: r.status });
      } catch (e) {
        if (o.call?.signal?.aborted || e instanceof ProviderAbortError || o.isStop?.(e)) {
          stop ??= { error: e };
          return;
        }
        const failed = { ...job, error: (e as Error).message };
        if (together && (e instanceof ProviderError || e instanceof FactsReadError) && !retrying.has(x.roleId)) {
          retrying.set(x.roleId, failed);
          queue.push(x);
          o.onRetry?.(job);
          if (++failedTogether === 2) {
            width = 1;
            o.onSlow?.();
          }
        } else finish(failed);
      }
    }
  };
  // Again while there's work: a job can go back in the queue after a worker has found it empty.
  while (queue.length && !halted && !stop) await Promise.all(Array.from({ length: width }, (_, n) => worker(n)));
  if (stop) throw (stop as { error: unknown }).error;
  // Halted before their second try: they did fail, so they're said too.
  for (const r of [...retrying.values()]) finish(r);
  return items.flatMap((x) => done.get(x.roleId) ?? []);
}
