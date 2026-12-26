/**
 * Screens 7 and 8: a search's jobs by band, one job with its quoted facts and
 * reasons, the person's calls (save, not for me, restore), judging as a task
 * with the cost shown first, and where to look (the search's plan) with
 * "Look now". Every request names the person and search.
 */
import {
  adDetailsFor,
  addPlanItem,
  answerNudge,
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
  hasFullText,
  isOwnBoard,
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
  planFor,
  ProviderAbortError,
  recentTasks,
  removePlanItem,
  resolveProvider,
  roleWithAds,
  type RoleView,
  runWorkspacePlans,
  savedFacts,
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

/** The most jobs one judging task takes on. */
const MAX_BATCH = 25;
/** "HG50RP" as people write it, "HG5 0RP": Reed gives UK postcodes with no space. */
const sayPlace = (l: string) => l.replace(/^([A-Z]{1,2}\d[A-Z\d]?)(\d[A-Z]{2})$/, "$1 $2");
const EVERY_CHOICES = [24, 48, 168];

/** A reason as the page says it, to the person: "not your kind of work", not "their". */
const youSay = (r: DismissReason): string => DISMISS_REASONS[r].says.replace(/\btheir\b/g, "your").replace(/\bthey\b/g, "you");
const reasonList = () => DISMISS_REASON_IDS.map((id) => ({ id, says: youSay(id) }));
const nudgesFor = (store: Store, w: SearchWho) => dismissNudges(store, w.person, w.search).map((n) => ({ ...n, says: youSay(n.reason) }));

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
  if (!v.open) notes.push(`The ad closed${v.closedAt ? ` on ${v.closedAt.slice(0, 10)}` : ""}.`);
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
    if (t.kind !== "judge" || t.costUsd === undefined || t.status !== "done") continue;
    const n = Array.isArray(t.result) ? (t.result as { error?: string }[]).filter((r) => !r.error).length : 0;
    if (!n) continue;
    cost += t.costUsd;
    jobs += n;
  }
  return jobs ? cost / jobs : undefined;
}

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
      ...(sponsors ? { sponsor, registers } : {}),
      reasons: reasonList(),
      costPerJob: costPerJob(store, w.person) ?? null,
    });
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
    const todo = await judgingTodo(store, w);
    const n = Math.min(todo.length, MAX_BATCH);
    const per = costPerJob(store, w.person);
    return Response.json({
      todo: todo.length,
      batch: n,
      max: MAX_BATCH,
      // Checked first, cheaply: some may turn out to be different kinds of job, and are then left out.
      newTitles: (await newTitles(store, w)).length,
      jobs: todo.slice(0, n).map((t) => ({ roleId: t.roleId, title: t.title, company: t.company, why: t.why })),
      // Each job: reading the ad (once), then judging the fit (three runs when it's borderline).
      calls: { least: todo.slice(0, n).reduce((k, t) => k + (t.need === "facts" ? 2 : 1), 0), most: n * 4 },
      ...(per !== undefined ? { costPerJob: per, cost: per * n } : {}),
    });
  }

  if (path === "/api/jobs/judge" && req.method === "POST") {
    const body = await jsonBody(req);
    const w = searchWho(who(env, body.person, body.search));
    const config = await loadConfig(configPath(env));
    const models = () => ({ light: resolveProvider(config, undefined, w.env, { light: true }), strong: resolveProvider(config, undefined, w.env) });
    // Fail now, on the page, when no AI is set up.
    models();
    let items: { roleId: number; title: string; company: string }[];
    const again = body.again === true;
    const batch = body.roleIds === undefined;
    if (body.roleIds !== undefined) {
      const ids = idsFrom(body.roleIds);
      if (ids.length > MAX_BATCH) throw new HttpError(400, `At most ${MAX_BATCH} at a time.`);
      if (again && ids.length !== 1) throw new HttpError(400, "Judge again one job at a time.");
      const views = await searchViews(store, w, ids);
      items = ids.map((id) => {
        const v = views.get(id);
        if (!v) throw new HttpError(404, `This search hasn't found job ${id}.`);
        return { roleId: id, title: v.title, company: v.company };
      });
    } else {
      const limit = Number.isInteger(body.limit) ? Math.min(Math.max(1, body.limit as number), MAX_BATCH) : 10;
      items = (await judgingTodo(store, w)).slice(0, limit);
    }
    if (!items.length) throw new HttpError(422, "Nothing to judge: every open job has a band that holds.");
    const title = items.length === 1 ? `Judging ${items[0]!.title} at ${items[0]!.company}` : `Judging ${items.length} jobs`;
    const { id } = startTask(store, { person: w.person, search: w.search, kind: "judge", title }, async (t) => {
      // Only usage goes into the log: the model's raw answer is YAML-shaped noise on the page.
      const onEvent: typeof t.onEvent = (e) => {
        if (e.type === "usage") t.onEvent(e);
      };
      const opts = {
        models,
        detailsFor: (s: string) => adDetailsFor(s, config.jobBoardsOn),
        call: { signal: t.signal, onEvent },
        onStep: (text: string) => t.step(text),
        isStop: (e: unknown) => e instanceof ProviderAbortError,
      };
      if (again) {
        t.step(`${items[0]!.title} at ${items[0]!.company}`);
        const r = await judgeRole(store, w, items[0]!.roleId, { ...opts, again: true });
        return [{ roleId: r.roleId, title: r.title, company: r.company, band: r.band, status: r.status }];
      }
      if (batch) {
        try {
          await checkNewTitles(store, w, () => models().light, { call: opts.call, onStep: opts.onStep });
        } catch (e) {
          // Judging goes on without: it only means some different kinds of job are judged too.
          if (t.signal.aborted || e instanceof ProviderAbortError) throw e;
          t.step(`The job titles couldn't be checked first: ${(e as Error).message}`);
        }
        items = (await judgingTodo(store, w)).slice(0, items.length);
      }
      return judgeBatch(store, w, items, { ...opts, onItem: (i, x) => t.step(`${i + 1} of ${items.length}: ${x.title} at ${x.company}`) });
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
