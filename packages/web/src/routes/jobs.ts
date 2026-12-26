/**
 * Screens 7 and 8: a search's jobs by band, one job with its quoted facts and
 * reasons, the person's calls (save, not for me, restore), judging as a task
 * with the cost shown first, and where to look (the search's plan) with
 * "Look now". Every request names the person and search.
 */
import {
  adDetailsFor,
  AGENCY_MEANS,
  addPastedAd,
  addPlanItem,
  answerNudge,
  type BatchItem,
  canGiveText,
  capPerCompany,
  checkNewTitles,
  companyNames,
  compareEvaluations,
  configPath,
  DISMISS_REASON_IDS,
  DISMISS_REASONS,
  dismissNudges,
  type DismissReason,
  fullestAd,
  getCompany,
  giveAdText,
  hasFullText,
  isOwnBoard,
  isPayPriority,
  isSwitchedOn,
  jobInCountry,
  judgeBatch,
  judgeRole,
  judgingContext,
  judgingTodo,
  lastWorkerRun,
  leftOutByTitle,
  LIST_LIMIT,
  loadConfig,
  loadSearch,
  markSeen,
  newSinceLooked,
  newTitles,
  PLAN_EVERY_HOURS,
  PASTED_MAX,
  pastedText,
  planFor,
  ProviderAbortError,
  readPastedAd,
  recentTasks,
  removePlanItem,
  resolveProvider,
  roleWithAds,
  type RoleView,
  runWorkspacePlans,
  savedFacts,
  saveTold,
  sayFitCounts,
  SEARCH_SOURCES,
  searchViews,
  setPlanEvery,
  setRoleState,
  SourceError,
  sponsorsFor,
  startTask,
  type Store,
  sayAskAbout,
  sayEvery,
  todoFor,
  type TitleTag,
  titleQueries,
  titleTags,
  withBoardPay,
} from "@ojs/core";
import { HttpError, jsonBody, who, whoFromQuery, type Routes, type Who } from "../context.ts";
import { words } from "./waysin.ts";

/** The most jobs one judging task takes on. */
const MAX_BATCH = 25;
/** The most waiting jobs the page is given to choose from. */
const MAX_CHOICES = 200;
const JUDGE = "judge";
const TITLES = "titles";
/** "HG50RP" as people write it, "HG5 0RP": Reed gives UK postcodes with no space. */
const sayPlace = (l: string) => l.replace(/^([A-Z]{1,2}\d[A-Z\d]?)(\d[A-Z]{2})$/, "$1 $2");
const EVERY_CHOICES = [24, 48, 168];

/** A reason as the page says it, to the person: "not your kind of work", not "their". */
const youSay = (r: DismissReason): string => DISMISS_REASONS[r].says.replace(/\btheir\b/g, "your").replace(/\bthey\b/g, "you");
const reasonList = () => DISMISS_REASON_IDS.map((id) => ({ id, says: youSay(id) }));
const nudgesFor = (store: Store, w: SearchWho) => dismissNudges(store, w.person, w.search).map((n) => ({ ...n, says: youSay(n.reason) }));

const pasted = (raw: unknown): string => {
  if (typeof raw !== "string" || !raw.trim()) throw new HttpError(400, "Paste the words of the ad.");
  // Room for the space around it; the ad itself is measured once tidied.
  if (raw.length > PASTED_MAX * 2) throw new HttpError(400, "That's too long for one ad: keep to the ad itself.");
  return raw;
};

type SearchWho = { env: Who["env"]; person: string; search: string };

function searchWho(w: Who): SearchWho {
  if (!w.search) throw new HttpError(400, "Say which search (search).");
  return { env: w.env, person: w.person, search: w.search };
}

/** A job as the list shows it: plain fields, nothing to put into the page as HTML. */
function listItem(v: RoleView, tag: TitleTag) {
  const e = v.current?.evaluation;
  const todo = todoFor(v);
  const pay = v.pay ?? v.board.pay;
  const notes: string[] = [];
  if (v.saysClosed) notes.push(`The ad says it has closed: “${v.saysClosed}”`);
  else if (!v.open) notes.push(`The ad closed${v.closedAt ? ` on ${v.closedAt.slice(0, 10)}` : ""}.`);
  else if (v.closesAt) notes.push(v.closesAt < new Date().toISOString().slice(0, 10) ? `The closing date (${v.closesAt}) has passed.` : `Closes ${v.closesAt}.`);
  else if (v.age.stale) notes.push(`May be filled: first seen ${v.age.days} days ago.`);
  return {
    roleId: v.roleId,
    title: v.title,
    company: v.company,
    firstSeen: v.firstSeen,
    state: v.state.state,
    ...(v.state.reason ? { reason: youSay(v.state.reason) } : {}),
    ...(v.state.why ? { why: v.state.why } : {}),
    open: v.open,
    tag,
    ...(v.agency ? { agency: { sure: v.agency.sure, says: `${v.agency.why} ${AGENCY_MEANS}` } } : {}),
    ...(leftOutByTitle(v, tag) ? { leftOut: true } : {}),
    places: v.board.places.map(sayPlace),
    ...(v.board.remote ? { remote: true } : {}),
    ...(pay ? { pay } : {}),
    ...(e
      ? {
          band: e.band,
          status: e.status,
          confidence: e.confidence.level,
          ...(e.fit ? { fitSays: sayFitCounts(e.fit, v.current!.fit) } : {}),
          ...(e.ruledOutBy[0] ? { blocker: `Ruled out: ${e.ruledOutBy[0].rule}` } : e.cantApplyBy[0] ? { blocker: `Can't apply: ${e.cantApplyBy[0].text}` } : e.checkFirst[0] ? { blocker: `Check first: ${e.checkFirst[0].text}` } : e.doubts[0] ? { blocker: `Ask first, it may break your rule: ${e.doubts[0].rule}` } : e.noRequirements ? { blocker: e.noRequirements.partAd ? "Read the whole ad first: the part we could read lists no requirements" : "Read the ad first: it lists no requirements" } : {}),
          ...(e.tooFar ? { tooFar: e.tooFar.why } : {}),
          ...(e.ask ? { ask: `Could be ${e.ask.couldBe}: ask about ${sayAskAbout(e.ask.about)}.` } : {}),
        }
      : {}),
    ...(todo ? { todo: todo.why } : {}),
    ...(v.oldBand ? { oldBand: v.oldBand } : {}),
    notes,
  };
}

/** What's worth asking the employer, besides pay: what the ad leaves out about their priorities, and rules it's silent on or puts in doubt. */
function toAsk(v: RoleView): string[] {
  const e = v.current?.evaluation;
  if (!e) return [];
  // The pay minimum is code's to check, from the pay itself.
  const byCode = new Set(v.current!.fit.hardRules.filter((r) => r.by === "code").map((r) => r.rule));
  return [...new Set([...(e.want?.unknown ?? []).filter((x) => !isPayPriority(x)), ...e.doubts.map((d) => d.rule), ...e.silentOn])].filter((x) => !byCode.has(x));
}

type Item = ReturnType<typeof listItem>;

/** A group's order: best first, at most a few per company before the rest. */
function ordered(items: { item: Item; v: RoleView }[]): Item[] {
  const sorted = [...items].sort((a, b) =>
    a.v.current && b.v.current ? compareEvaluations({ evaluation: a.v.current.evaluation, firstSeen: a.v.firstSeen }, { evaluation: b.v.current.evaluation, firstSeen: b.v.firstSeen }) : b.v.firstSeen.localeCompare(a.v.firstSeen),
  );
  const { kept } = capPerCompany(sorted.map((x) => ({ ...x.item })));
  const keptIds = new Set(kept.map((k) => k.roleId));
  return [...kept, ...sorted.map((x) => x.item).filter((i) => !keptIds.has(i.roleId))];
}

/** What judging has cost lately, per job, from finished judging tasks that say. */
function costPerJob(store: Store, person: string): number | undefined {
  let cost = 0;
  let jobs = 0;
  for (const t of recentTasks(store, person, 50)) {
    if (t.kind !== JUDGE || t.costUsd === undefined || t.status !== "done") continue;
    const n = Array.isArray(t.result) ? (t.result as { error?: string }[]).filter((r) => !r.error).length : 0;
    if (!n) continue;
    cost += t.costUsd;
    jobs += n;
  }
  return jobs ? cost / jobs : undefined;
}

/** This search's task of that kind, when one's running. */
const runningTask = (store: Store, w: SearchWho, kind: string) => recentTasks(store, w.person, 50).find((t) => t.kind === kind && t.search === w.search && t.status === "running");

function idsFrom(raw: unknown): number[] {
  if (!Array.isArray(raw) || !raw.length || raw.length > 200 || raw.some((n) => !Number.isInteger(n) || (n as number) <= 0)) throw new HttpError(400, "Say which jobs (roleIds).");
  return raw as number[];
}

async function sourcesView(env: Who["env"]) {
  const on = (await loadConfig(configPath(env))).jobBoardsOn;
  return Object.values(SEARCH_SOURCES).map((s) => {
    const missing = s.keys?.env.filter((k) => !env[k]?.trim()) ?? [];
    return {
      id: s.id,
      name: s.name,
      covers: s.covers,
      places: s.places,
      ...(s.countries ? { countries: s.countries } : {}),
      ...(missing.length ? { needsKeys: { env: missing, signup: s.keys!.signup, ...(s.keys!.cost ? { cost: s.keys!.cost } : {}) } } : {}),
      ...(isSwitchedOn(s, on) ? {} : { off: s.optIn ?? "It's switched off." }),
    };
  });
}

async function planView(store: Store, w: SearchWho) {
  const plan = planFor(store, w);
  const worker = await lastWorkerRun(w.env);
  const sources = Object.fromEntries(Object.values(SEARCH_SOURCES).map((s) => [s.id, s.name]));
  return {
    everyHours: plan?.everyHours ?? PLAN_EVERY_HOURS,
    every: `every ${sayEvery(plan?.everyHours ?? PLAN_EVERY_HOURS)}`,
    ...(plan?.lastRun ? { lastRun: plan.lastRun } : {}),
    ...(plan && plan.items.length ? { nextAt: plan.nextAt, due: plan.due } : {}),
    items: (plan?.items ?? []).map((i) => ({
      id: i.id,
      kind: i.kind,
      source: i.source,
      name: i.kind === "board" ? `${i.board} on ${i.source}` : (sources[i.source] ?? i.source),
      // A job board searched for one company's ads: `words` is the company, and the board itself isn't "added".
      ...(i.kind === "search" && i.companyId !== undefined ? { oneCompany: true } : {}),
      ...(i.companyId !== undefined ? { company: getCompany(store, i.companyId)?.name ?? i.words ?? i.board } : {}),
      ...(i.words ? { words: i.words } : {}),
      ...(i.where ? { where: i.where } : {}),
      ...(i.country ? { country: i.country } : {}),
      ...(i.lastRun ? { lastRun: i.lastRun } : {}),
      ...(i.lastNew !== undefined ? { lastNew: i.lastNew } : {}),
      ...(i.lastError ? { lastError: i.lastError } : {}),
    })),
    ...(worker ? { worker: { at: worker.at } } : {}),
  };
}

export const jobRoutes: Routes = async (req, url, { env, store }) => {
  const path = url.pathname;
  if (!path.startsWith("/api/jobs")) return undefined;

  if (path === "/api/jobs" && req.method === "GET") {
    const w = searchWho(whoFromQuery(env, url));
    const views = await searchViews(store, w);
    const tagOf = await titleTags(w, [...views.values()].map((v) => v.title));
    const groups: Record<"saved" | "strong" | "good" | "notJudged" | "maybe" | "weak" | "ruledOut" | "different" | "dismissed", { item: Item; v: RoleView }[]> = {
      saved: [],
      strong: [],
      good: [],
      notJudged: [],
      maybe: [],
      weak: [],
      ruledOut: [],
      different: [],
      dismissed: [],
    };
    let closed = 0;
    for (const v of views.values()) {
      const tag = tagOf(v.title);
      const x = { item: listItem(v, tag), v };
      const e = v.current?.evaluation;
      if (v.state.state === "dismissed") groups.dismissed.push(x);
      else if (v.state.state === "saved" || v.state.state === "applied") groups.saved.push(x);
      else if (!v.open) closed++;
      else if (e && e.status !== "listed") groups.ruledOut.push(x);
      else if (e) groups[e.band].push(x);
      else if (leftOutByTitle(v, tag)) groups.different.push(x);
      else groups.notJudged.push(x);
    }
    const todo = await judgingTodo(store, w, views);
    // Not judged yet: in the order they'd be judged in (jobs like theirs by title first).
    const order = new Map(todo.map((t, i) => [t.roleId, i]));
    groups.notJudged.sort((a, b) => (order.get(a.v.roleId) ?? 1e9) - (order.get(b.v.roleId) ?? 1e9));
    const c = await judgingContext(w);
    const search = await loadSearch(who(env, w.person, w.search).searchDir!);
    const judging = runningTask(store, w, JUDGE);
    return Response.json({
      newSince: newSinceLooked([...views.values()].filter((v) => !leftOutByTitle(v, tagOf(v.title)))),
      groups: {
        saved: ordered(groups.saved),
        strong: ordered(groups.strong),
        good: ordered(groups.good),
        notJudged: groups.notJudged.map((x) => x.item),
        maybe: ordered(groups.maybe),
        weak: ordered(groups.weak),
        ruledOut: ordered(groups.ruledOut),
        different: groups.different.map((x) => x.item).sort((a, b) => b.firstSeen.localeCompare(a.firstSeen)),
        dismissed: ordered(groups.dismissed),
      },
      counts: { closed, total: views.size },
      todo: todo.length,
      ...(judging ? { judging: { task: judging.id, startedAt: judging.startedAt } } : {}),
      pageSize: LIST_LIMIT,
      nudges: nudgesFor(store, w),
      reasons: reasonList(),
      plan: await planView(store, w),
      hasProfile: c.hasProfile,
      hasTitles: (search.titles?.core.length ?? 0) > 0,
    });
  }

  const one = path.match(/^\/api\/jobs\/(\d+)$/);
  if (one && req.method === "GET") {
    const w = searchWho(whoFromQuery(env, url));
    const id = Number(one[1]);
    const views = await searchViews(store, w, [id]);
    const v = views.get(id);
    const role = roleWithAds(store, id);
    if (!v || !role) throw new HttpError(404, "This search hasn't found that job.");
    const ad = fullestAd(role.ads, isOwnBoard);
    const facts = savedFacts(store, role.roleId);
    // Asked for only when judging can't fetch it by itself, or has tried and got none.
    const on = (await loadConfig(configPath(env))).jobBoardsOn;
    const canPaste = canGiveText(role.ads) && (!!ad?.job.textFrom || !role.ads.some((a) => !a.closedAt && !a.job.textReadAt && adDetailsFor(a.job.source, on)));
    const tag = (await titleTags(w, [v.title]))(v.title);
    const sponsors = await sponsorsFor(store, w);
    const sponsor = sponsors?.forJob(companyNames(store, role), role.ads.map((a) => a.job)) ?? [];
    // Offered unless the job is known to be in another country.
    const registers = sponsors?.registers.filter((r) => r.list || jobInCountry(store, r.country, role.ads.map((a) => a.job)) !== "no") ?? [];
    return Response.json({
      ...listItem(v, tag),
      ads: role.ads.map((a) => ({ source: a.job.source, url: a.job.url, locations: a.job.locations, ...(a.job.remote ? { remote: true } : {}), firstSeen: a.firstSeen, ...(a.closedAt ? { closedAt: a.closedAt } : {}) })),
      ...(ad?.job.description ? { adText: ad.job.description, fullText: hasFullText(ad.job) } : {}),
      factsState: v.facts,
      ...(facts && v.facts === "current" ? { facts: withBoardPay(facts.facts, v.board) } : {}),
      fitState: v.fit,
      ...(v.fitWhy.length ? { fitWhy: v.fitWhy } : {}),
      ...(v.current ? { evaluation: v.current.evaluation, fit: v.current.fit } : {}),
      handAdded: v.handAdded,
      told: v.told.map(({ about, said }) => ({ about, said })),
      toAsk: toAsk(v),
      ...(canPaste ? { canPaste: true } : {}),
      ...(ad?.job.textFrom ? { pasted: true } : {}),
      ...(sponsors ? { sponsor, registers } : {}),
      reasons: reasonList(),
      costPerJob: costPerJob(store, w.person) ?? null,
      ...(runningTask(store, w, JUDGE) ? { judging: true } : {}),
    });
  }

  // An ad they pasted: its title, company, place and pay found by the AI, to check before it's saved.
  if (path === "/api/jobs/paste/read" && req.method === "POST") {
    const body = await jsonBody(req);
    const w = searchWho(who(env, body.person, body.search));
    const text = pastedText(pasted(body.text));
    const light = resolveProvider(await loadConfig(configPath(env)), undefined, w.env, { light: true });
    const { id } = startTask(store, { person: w.person, search: w.search, kind: "paste", title: "Reading the ad you pasted" }, (t) => readPastedAd(light, text, { signal: t.signal, onEvent: (e) => e.type === "usage" && t.onEvent(e) }));
    return Response.json({ task: id }, { status: 202 });
  }

  if (path === "/api/jobs/paste" && req.method === "POST") {
    const body = await jsonBody(req);
    const w = searchWho(who(env, body.person, body.search));
    const field = (k: string, what: string, max = 200) => words(body[k], what, max) ?? "";
    const r = addPastedAd(store, w, { text: pasted(body.text), title: field("title", "The job title"), company: field("company", "The company"), place: field("place", "The place"), pay: field("pay", "The pay"), link: field("link", "The link", 2000) });
    return Response.json(r);
  }

  const told = path.match(/^\/api\/jobs\/(\d+)\/told$/);
  if (told && req.method === "POST") {
    const body = await jsonBody(req);
    const w = searchWho(who(env, body.person, body.search));
    const given = body.told;
    if (!given || typeof given !== "object" || Array.isArray(given) || Object.values(given).some((x) => x !== null && typeof x !== "string")) throw new HttpError(400, "Say what they told you (told).");
    saveTold(store, w, Number(told[1]), given as Record<string, string | null>);
    return Response.json({ ok: true });
  }

  const whole = path.match(/^\/api\/jobs\/(\d+)\/text$/);
  if (whole && req.method === "POST") {
    const body = await jsonBody(req);
    const w = searchWho(who(env, body.person, body.search));
    const id = Number(whole[1]);
    if (!(await searchViews(store, w, [id])).has(id)) throw new HttpError(404, "This search hasn't found that job.");
    giveAdText(store, id, pasted(body.text), isOwnBoard);
    return Response.json({ ok: true });
  }

  if (path === "/api/jobs/state" && req.method === "POST") {
    const body = await jsonBody(req);
    const w = searchWho(who(env, body.person, body.search));
    const state = body.state;
    if (state !== "saved" && state !== "dismissed" && state !== "seen") throw new HttpError(400, "Say saved, dismissed or seen.");
    const reason = typeof body.reason === "string" && body.reason ? body.reason : undefined;
    if (reason && (state !== "dismissed" || !(DISMISS_REASON_IDS as string[]).includes(reason))) throw new HttpError(400, "That isn't one of the reasons.");
    const why = typeof body.why === "string" ? body.why.slice(0, 500) : undefined;
    const id = idsFrom([body.roleId])[0]!;
    const band = (await searchViews(store, w, [id])).get(id)?.current?.evaluation.band;
    try {
      const s = setRoleState(store, { person: w.person, search: w.search, roleId: id, state, by: "person", ...(reason ? { reason: reason as DismissReason } : {}), ...(why ? { why } : {}), ...(band ? { band } : {}) });
      return Response.json({ state: s, nudges: state === "dismissed" ? nudgesFor(store, w) : [] });
    } catch (e) {
      if (e instanceof SourceError) throw new HttpError(404, e.message);
      throw e;
    }
  }

  if (path === "/api/jobs/nudge" && req.method === "POST") {
    const body = await jsonBody(req);
    const w = searchWho(who(env, body.person, body.search));
    if (typeof body.reason !== "string" || !(DISMISS_REASON_IDS as string[]).includes(body.reason)) throw new HttpError(400, "That isn't one of the reasons.");
    if (body.answer !== "changed" && body.answer !== "kept") throw new HttpError(400, "Say changed or kept.");
    answerNudge(store, { person: w.person, search: w.search, reason: body.reason as DismissReason, answer: body.answer });
    return Response.json({ ok: true });
  }

  if (path === "/api/jobs/seen" && req.method === "POST") {
    const body = await jsonBody(req);
    const w = searchWho(who(env, body.person, body.search));
    markSeen(store, w.person, w.search, idsFrom(body.roleIds));
    return Response.json({ ok: true });
  }

  if (path === "/api/jobs/estimate" && req.method === "GET") {
    const w = searchWho(whoFromQuery(env, url));
    const views = await searchViews(store, w);
    const todo = await judgingTodo(store, w, views);
    const per = costPerJob(store, w.person);
    return Response.json({
      todo: todo.length,
      max: MAX_BATCH,
      // Worth checking before choosing, cheaply: some may turn out to be different kinds of job, and are then left out.
      newTitles: (await newTitles(store, w)).length,
      // Each job: reading the ad (once), then judging the fit (three runs when it's borderline).
      jobs: todo.slice(0, MAX_CHOICES).map((t) => ({ ...listItem(views.get(t.roleId)!, t.tag), calls: t.need === "facts" ? { least: 2, most: 4 } : { least: 1, most: 3 } })),
      ...(per !== undefined ? { costPerJob: per } : {}),
    });
  }

  if (path === "/api/jobs/titles" && req.method === "POST") {
    const body = await jsonBody(req);
    const w = searchWho(who(env, body.person, body.search));
    const light = resolveProvider(await loadConfig(configPath(env)), undefined, w.env, { light: true });
    const running = runningTask(store, w, TITLES);
    if (running) return Response.json({ task: running.id }, { status: 202 });
    const { id } = startTask(store, { person: w.person, search: w.search, kind: TITLES, title: "Checking new job titles" }, (t) =>
      checkNewTitles(store, w, () => light, { call: { signal: t.signal, onEvent: (e) => e.type === "usage" && t.onEvent(e) }, onStep: t.step }),
    );
    return Response.json({ task: id }, { status: 202 });
  }

  if (path === "/api/jobs/judge" && req.method === "POST") {
    const body = await jsonBody(req);
    const w = searchWho(who(env, body.person, body.search));
    const config = await loadConfig(configPath(env));
    const models = () => ({ light: resolveProvider(config, undefined, w.env, { light: true }), strong: resolveProvider(config, undefined, w.env) });
    // Fail now, on the page, when no AI is set up.
    models();
    const again = body.again === true;
    const ids = [...new Set(idsFrom(body.roleIds))];
    if (ids.length > MAX_BATCH) throw new HttpError(400, `At most ${MAX_BATCH} at a time.`);
    if (again && ids.length !== 1) throw new HttpError(400, "Judge again one job at a time.");
    const views = await searchViews(store, w, ids);
    const items = ids.map((id) => {
      const v = views.get(id);
      if (!v) throw new HttpError(404, `This search hasn't found job ${id}.`);
      return { roleId: id, title: v.title, company: v.company };
    });
    const title = items.length === 1 ? `Judging ${items[0]!.title} at ${items[0]!.company}` : `Judging ${items.length} jobs`;
    // Checked last, with nothing awaited before it starts: two pages can't both start one and pay twice.
    if (runningTask(store, w, JUDGE)) throw new HttpError(409, "Jobs for this search are being judged already. Wait for that to finish, or stop it from the Jobs page.");
    const { id } = startTask(store, { person: w.person, search: w.search, kind: JUDGE, title }, async (t) => {
      // Only usage goes into the log: the model's raw answer is YAML-shaped noise on the page.
      const onEvent: typeof t.onEvent = (e) => {
        if (e.type === "usage") t.onEvent(e);
      };
      const opts = {
        models,
        detailsFor: (s: string) => adDetailsFor(s, config.jobBoardsOn),
        call: { signal: t.signal, onEvent },
        isStop: (e: unknown) => e instanceof ProviderAbortError,
      };
      t.item({ total: items.length });
      if (again) {
        const job = items[0]!;
        t.item({ ...job, state: "judging" });
        const r = await judgeRole(store, w, job.roleId, { ...opts, onStep: t.step, again: true });
        const done: BatchItem = { ...job, band: r.band, status: r.status };
        t.item({ ...done, state: "done" });
        return [done];
      }
      return judgeBatch(store, w, items, {
        ...opts,
        // One job says what it's doing; with several going at once those lines would only mix.
        ...(items.length === 1 ? { onStep: t.step } : {}),
        onStart: (x) => t.item({ ...x, state: "judging" }),
        onRetry: (x) => t.item({ ...x, state: "waiting" }),
        onDone: (x) => t.item({ ...x, state: "done" }),
        onSlow: () => t.step("Your AI didn't manage several at once, so the rest go one at a time."),
      });
    });
    return Response.json({ task: id }, { status: 202 });
  }

  if (path === "/api/jobs/where" && req.method === "GET") {
    const w = searchWho(whoFromQuery(env, url));
    const search = await loadSearch(who(env, w.person, w.search).searchDir!);
    return Response.json({ sources: await sourcesView(w.env), plan: await planView(store, w), looksFor: titleQueries(search.titles), everyChoices: EVERY_CHOICES.map((h) => ({ hours: h, says: `every ${sayEvery(h)}` })) });
  }

  if (path === "/api/jobs/plan/add" && req.method === "POST") {
    const body = await jsonBody(req);
    const w = searchWho(who(env, body.person, body.search));
    const source = (await sourcesView(w.env)).find((s) => s.id === body.source);
    if (!source) throw new HttpError(400, "That isn't one of the job boards.");
    if (source.off) throw new HttpError(422, `${source.name} is switched off. ${source.off} To switch it on, run this in a terminal: ojs jobs on ${source.id} --yes`);
    if (source.needsKeys) throw new HttpError(422, `${source.name} needs a key (${source.needsKeys.env.join(", ")}). Get one at ${source.needsKeys.signup}, then set it up in a terminal (ojs init).`);
    const where = typeof body.where === "string" && source.places ? body.where.trim().slice(0, 100) : "";
    const country = typeof body.country === "string" && body.country ? body.country.toLowerCase() : "";
    if (country && !source.countries?.includes(country)) throw new HttpError(400, `${source.name} doesn't cover "${country}".`);
    const r = addPlanItem(store, w, { kind: "search", source: source.id, ...(where ? { where } : {}), ...(country ? { country } : {}) });
    return Response.json({ added: r.added, plan: await planView(store, w) });
  }

  if (path === "/api/jobs/plan/remove" && req.method === "POST") {
    const body = await jsonBody(req);
    const w = searchWho(who(env, body.person, body.search));
    if (!Number.isInteger(body.id)) throw new HttpError(400, "Say which (id).");
    if (!removePlanItem(store, w, body.id as number)) throw new HttpError(404, "That isn't in this search's plan.");
    return Response.json({ plan: await planView(store, w) });
  }

  if (path === "/api/jobs/plan/every" && req.method === "POST") {
    const body = await jsonBody(req);
    const w = searchWho(who(env, body.person, body.search));
    if (!EVERY_CHOICES.includes(body.hours as number)) throw new HttpError(400, "Choose how often from the list.");
    setPlanEvery(store, w, body.hours as number);
    return Response.json({ plan: await planView(store, w) });
  }

  if (path === "/api/jobs/look" && req.method === "POST") {
    const body = await jsonBody(req);
    const w = searchWho(who(env, body.person, body.search));
    const plan = planFor(store, w);
    if (!plan?.items.length) throw new HttpError(422, "There's nowhere to look yet: add a job board first.");
    const { id } = startTask(store, { person: w.person, search: w.search, kind: "look", title: "Looking for new jobs" }, async (t) => {
      t.step(`Looking on ${plan.items.length === 1 ? "1 job board" : `${plan.items.length} job boards`}`);
      const { runs } = await runWorkspacePlans({ env: w.env, only: { person: w.person, search: w.search } });
      const run = runs[0];
      // The one part that uses their AI, and only its light model. The jobs are saved already, so without it they just wait unchecked.
      let titles: Record<string, unknown> = {};
      try {
        const config = await loadConfig(configPath(w.env));
        const onEvent: typeof t.onEvent = (e) => {
          if (e.type === "usage") t.onEvent(e);
        };
        const checked = await checkNewTitles(store, w, () => resolveProvider(config, undefined, w.env, { light: true }), { call: { signal: t.signal, onEvent }, onStep: t.step });
        if (checked.checked) titles = { titles: checked };
      } catch (e) {
        if (t.signal.aborted || e instanceof ProviderAbortError) throw e;
        titles = { titlesError: (e as Error).message };
      }
      return {
        ...titles,
        newJobs: run?.newToSearch ?? 0,
        items: (run?.items ?? []).map((i) => ({ label: i.label, ok: i.ok, ads: i.ads, newToSearch: i.newToSearch, ...(i.error ? { error: i.error } : {}) })),
      };
    });
    return Response.json({ task: id }, { status: 202 });
  }

  return undefined;
};
