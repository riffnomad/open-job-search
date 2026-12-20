/**
 * Getting ready for an interview, and looking back on it: the story bank, a
 * brief for each stage, and what the person remembers afterwards. The AI
 * proposes stories and writes briefs; the rules and checks are core's, the
 * same as `ojs interview`. A story is saved only when they press Save, and
 * interviewers' names are never shown to the AI. Nothing here is for use
 * during an interview.
 */
import {
  addBullets,
  addDays,
  aiPolicy,
  type Application,
  type ApplicationSetup,
  type BriefGiven,
  type Covered,
  type Debrief,
  loadProfile,
  needsDebrief,
  type Profile,
  readBrief,
  readLive,
  readSessions,
  readStories,
  readTrack,
  recentTasks,
  recordDebrief,
  recordEvent,
  removeStory,
  saveBrief,
  saveStories,
  type Stage,
  Story,
  type Store,
  type StoryCheck,
  checkStory,
  storyCoverage,
  storyId,
  storyPack,
  textHash,
  today,
  TOLD_OFTEN,
  type Tracked,
  tracked,
  writeBrief,
  writeStories,
} from "@ojs/core";
import { HttpError, jsonBody, who, whoFromQuery, type Routes, type Who } from "../context.ts";
import { aiFor, costEach, searchWho, setupFor, taskFor, usageOnly, words } from "./applications.ts";
import { dayOf, plainly, searchApps } from "./tracking.ts";

const MAX_LINES = 20;
/** A debrief is asked for this many days after a stage: later, memory has faded. */
const FRESH_DAYS = 14;

const stamp = (stories: Story[]) => textHash(JSON.stringify(stories));
const sameBank = (stories: Story[], seen: unknown) => {
  if (stamp(stories) !== seen) throw new HttpError(409, "Your stories have changed since this page loaded. Reload to see them.", { stale: true });
};

/** A check's finding, said to the person rather than their agent. */
function says(f: StoryCheck["findings"][number]): string {
  if (f.check === "length") return "it's over about two minutes when you say it: keep the situation short";
  if (f.check === "solo") return f.level === "warn" ? "it says what “we” did: say what you did yourself" : "your profile says the team did this, and here it's only you";
  if (f.check === "cites") return "the profile lines it came from have changed or gone";
  if (f.check === "numbers" || f.check === "names") return `${f.message.replace(/ isn't in .*$/, " isn't in the profile lines behind it").replace("its entries or the profile", "your profile")}. If it's true, add it to your profile first`;
  return f.message.replace(/\bits entries\b/g, "the profile lines behind it");
}
const checkView = (c: StoryCheck) => ({
  problems: c.findings.filter((f) => f.level === "block").map((f) => ({ part: f.part, says: says(f) })),
  notes: c.findings.filter((f) => f.level === "warn").map((f) => ({ part: f.part, says: says(f) })),
});

function storyView(s: Story, check: StoryCheck, byId: Map<string, { text: string; where: string }>) {
  return { ...s, told: s.told.length, often: s.told.length >= TOLD_OFTEN, sources: s.from.map((id) => ({ id, text: byId.get(id)?.text ?? null, ...(byId.get(id) ? { where: byId.get(id)!.where } : {}) })), ...checkView(check) };
}

/** What the AI proposed last, for a day: leaving the page or reloading doesn't lose it. The page remembers which were settled. */
function lastProposed(store: Store, person: string) {
  const t = recentTasks(store, person, 100).find((x) => x.kind === "interview-stories" && x.status === "done");
  return t?.endedAt && Date.now() - Date.parse(t.endedAt) < 86_400_000 ? { proposed: { task: t.id, ...(t.result as object) } } : {};
}

async function bank(w: Who): Promise<{ profile: Profile; stories: Story[] }> {
  const profile = await loadProfile(w.profileDir);
  return { profile, stories: await readStories(profile.dir) };
}

/** A story as the page sends it: only what they can change, and the entries it was made from. */
function storyFrom(raw: unknown, stories: Story[]): Story {
  const b = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const was = b.id === undefined ? undefined : stories.find((s) => s.id === b.id);
  if (b.id !== undefined && !was) throw new HttpError(404, "That story isn't there any more. Reload to see what is.");
  const part = (key: string, what: string, max: number) => {
    const v = words(b[key], max)?.replace(/\s+/g, " ");
    if (!v) throw new HttpError(400, `${what} is empty.`);
    return v;
  };
  const title = part("title", "The title", 120);
  const r = Story.safeParse({
    id: was?.id ?? storyId(title, stories.map((s) => s.id)),
    title,
    from: was?.from ?? b.from,
    situation: part("situation", "What was going on", 1500),
    action: part("action", "What you did", 3000),
    result: part("result", "What changed", 1500),
    shows: (Array.isArray(b.shows) ? b.shows : []).slice(0, 6).map((x) => words(x, 80)).filter(Boolean),
    probes: was ? was.probes : (Array.isArray(b.probes) ? b.probes : []).slice(0, 3),
  });
  if (!r.success) throw new HttpError(400, "That story isn't in the right shape.");
  return r.data;
}

const LISTS = { asked: "What they asked", claims: "What you said about yourself", promised: "What you promised", cared: "What they cared about" } as const;

function debriefFrom(raw: unknown): Debrief {
  const b = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const out: Debrief = {};
  for (const [key, what] of Object.entries(LISTS) as [keyof typeof LISTS, string][]) {
    const lines = (words(b[key]) ?? "").split("\n").map((x) => x.trim()).filter(Boolean);
    if (lines.length > MAX_LINES) throw new HttpError(400, `${what}: keep it to ${MAX_LINES} lines.`);
    if (lines.length) out[key] = lines;
  }
  const told = Array.isArray(b.told) ? b.told.filter((x): x is string => typeof x === "string") : [];
  if (told.length) out.told = told;
  const [withWhom, went] = [words(b.with, 300), words(b.went, 2000)];
  if (withWhom) out.with = withWhom;
  if (went) out.went = went;
  if (!Object.keys(out).some((k) => k !== "with")) throw new HttpError(400, "Write down at least one thing you remember.");
  return out;
}

const over = (s: Stage, now: string) => !!s.doneAt || (s.status === "booked" && !!s.on && s.on.slice(0, 10) <= now);

async function stageView(a: Application, s: Stage) {
  return { roleId: a.roleId, company: a.company, title: a.title, stage: { id: s.id, name: s.name, status: s.status, ...(s.type ? { type: s.type } : {}), ...(s.on ? { on: s.on } : {}), ...(s.doneAt ? { doneAt: s.doneAt } : {}), ...(s.format ? { format: s.format } : {}) }, brief: !!(await readBrief(a.dir, s.id)), noted: a.tracked.debriefs.some((d) => d.stage === s.id) };
}

/** Every stage to get ready for, then those to look back on, then the rest that have happened. */
async function listView(w: Who) {
  const now = today();
  const apps = (await searchApps(w)).filter((a) => a.tracked.state !== "drafting");
  const open = apps.filter((a) => a.tracked.state !== "ended");
  const ready = open.flatMap((a) => a.tracked.stages.filter((s) => (s.status === "booked" && (!s.on || s.on.slice(0, 10) >= now)) || s.id === (a.tracked.next?.status === "planned" ? a.tracked.next.id : "")).map((s) => [a, s] as const));
  const back = apps.flatMap((a) => {
    const waiting = new Set(needsDebrief(a.tracked).filter((s) => s.doneAt! >= addDays(now, -FRESH_DAYS)).map((s) => s.id));
    return a.tracked.stages.filter((s) => waiting.has(s.id) || (a.tracked.state !== "ended" && s.status === "booked" && !!s.on && s.on.slice(0, 10) < now)).map((s) => [a, s] as const);
  });
  const isBack = new Set(back.map(([, s]) => s));
  const past = apps.flatMap((a) => a.tracked.stages.filter((s) => s.doneAt && !isBack.has(s)).map((s) => [a, s] as const));
  const views = (xs: (readonly [Application, Stage])[]) => Promise.all(xs.map(([a, s]) => stageView(a, s)));
  return {
    ready: (await views(ready)).sort((x, y) => (x.stage.on ?? "9999").localeCompare(y.stage.on ?? "9999")),
    back: (await views(back)).sort((x, y) => (y.stage.doneAt ?? y.stage.on ?? "").localeCompare(x.stage.doneAt ?? x.stage.on ?? "")),
    past: (await views(past)).sort((x, y) => (y.stage.doneAt ?? "").localeCompare(x.stage.doneAt ?? "")),
    open: open.length,
    stories: (await readStories(w.profileDir)).length,
  };
}

const coverageView = (c: Covered) => ({ id: c.requirement.id, text: c.requirement.text, importance: c.requirement.importance, level: c.level, stories: c.stories, hasLines: c.requirement.entries.length > 0 });

async function interviewView(store: Store, s: ApplicationSetup, t: Tracked, stage: Stage) {
  const stories = await readStories(s.profile.dir);
  const brief = await readBrief(s.dir, stage.id);
  const { history: _, ...rest } = stage;
  return {
    role: s.role,
    stage: rest,
    over: over(stage, today()),
    ended: t.state === "ended",
    name: s.pack.facts.name ?? null,
    factsRead: s.factsRead,
    fitJudged: s.fitJudged,
    hasAd: !!s.adText,
    aiPolicy: aiPolicy(s.adText),
    coverage: storyCoverage(stories, s.pack).map(coverageView),
    stories: stories.map((x) => ({ id: x.id, title: x.title, situation: x.situation, action: x.action, result: x.result, told: x.told.length })),
    brief: brief ? { saved: brief.saved, ...brief.brief } : null,
    debriefs: t.debriefs.filter((d) => d.stage === stage.id),
    earlier: t.debriefs.filter((d) => d.stage !== stage.id).length,
    seen: t.events.length,
    practice: { live: !!(await readLive(s.dir, stage.id)), sessions: (await readSessions(s.dir)).filter((x) => x.stage === stage.id).length },
    cost: costEach(store, s.person, "interview-brief", () => 1),
  };
}

export const interviewRoutes: Routes = async (req, url, { env, store }) => {
  const path = url.pathname;

  if (path === "/api/interviews" && req.method === "GET") {
    const w = whoFromQuery(env, url);
    searchWho(w);
    return Response.json(await listView(w));
  }

  // ---- The story bank: theirs, shared by every search ----

  if (path === "/api/stories" && req.method === "GET") {
    const w = whoFromQuery(env, url);
    const { profile, stories } = await bank(w);
    const pack = storyPack(profile);
    const byId = new Map(pack.entries.map((e) => [e.id, e]));
    return Response.json({
      stories: stories.map((s) => storyView(s, checkStory(s, pack), byId)),
      seen: stamp(stories),
      lines: pack.entries.length,
      roles: pack.facts.roles.map((r) => ({ id: r.role, name: r.where })),
      cost: costEach(store, w.person, "interview-stories", () => 1),
      ...lastProposed(store, w.person),
    });
  }

  const st = path.match(/^\/api\/stories\/(write|save|remove|fact)$/);
  if (st && req.method === "POST") {
    const body = await jsonBody(req);
    const w = who(env, body.person, body.search);
    const { profile, stories } = await bank(w);
    const pack = storyPack(profile);
    switch (st[1]) {
      case "write": {
        const told = words(body.told, 6000);
        const sw = searchWho(w);
        if (!pack.entries.length) throw new HttpError(422, "There's nothing in your profile to make a story from yet. Add to it first.");
        let requirement: { text: string; entries: string[] } | undefined;
        if (body.role !== undefined) {
          const s = await setupFor(store, sw, Number(body.role));
          const r = [...s.pack.requirements, ...s.pack.gaps].find((x) => x.id === body.requirement);
          if (!r) throw new HttpError(404, "That isn't one of the things the job asks for any more. Reload to see them.");
          requirement = { text: r.text, entries: r.entries };
        }
        const ai = await aiFor(sw);
        return taskFor(store, sw)("interview-stories", told ? "Shaping a story" : "Looking for stories in your profile", async (t) => {
          t.step(`${ai.id} is reading ${pack.entries.length} lines in your profile`);
          const r = await writeStories(ai, { pack, stories, ...(told ? { told } : {}), ...(requirement ? { requirement } : {}), call: { signal: t.signal, onEvent: usageOnly(t) }, onStep: (x) => t.step(x) });
          const byId = new Map(pack.entries.map((e) => [e.id, e]));
          return { ...r, ...(told ? { told } : {}), stories: r.stories.map(({ story, check, doubts }) => ({ ...storyView(story, check, byId), doubts })) };
        });
      }
      case "save": {
        sameBank(stories, body.seen);
        const story = storyFrom(body.story, stories);
        const r = await saveStories(profile, [story]);
        if (r.refused.length) {
          const { problems } = checkView(r.refused[0]!);
          throw new HttpError(422, `It can't be saved yet: ${problems.map((p) => p.says).join("; ")}.`, { problems });
        }
        return Response.json({ id: story.id });
      }
      case "remove": {
        sameBank(stories, body.seen);
        if (typeof body.id !== "string" || !stories.some((s) => s.id === body.id)) throw new HttpError(404, "That story isn't there any more. Reload to see what is.");
        await removeStory(profile.dir, body.id);
        return Response.json({ removed: body.id });
      }
      default: {
        const text = words(body.text, 1000);
        if (!text) throw new HttpError(400, "Write the line first.");
        const role = pack.facts.roles.find((r) => r.role === body.role);
        if (!role) throw new HttpError(400, "Say which job it belongs to.");
        const entry = [...profile.roles, ...profile.pastLives].find((r) => r.file.endsWith(`/${role.role}.md`));
        if (!entry) throw new HttpError(404, "That job isn't in your profile any more.");
        const r = await addBullets(entry.file, { section: "Stories", texts: [text], source: { kind: "you" } }, profile.dir);
        return Response.json({ file: r.file });
      }
    }
  }

  // ---- One stage of one application ----

  const m = path.match(/^\/api\/interviews\/(\d+)\/([a-z0-9-]+)(?:\/(brief|debrief))?$/);
  if (!m) return undefined;
  const body = req.method === "POST" ? await jsonBody(req) : undefined;
  const w = body ? who(env, body.person, body.search) : whoFromQuery(env, url);
  const sw = searchWho(w);
  const s = await setupFor(store, sw, Number(m[1]));
  const t = await tracked(s.dir);
  const stage = t.stages.find((x) => x.id === m[2]);
  if (!stage) throw new HttpError(404, "That stage isn't there any more.");
  if (!body) return m[3] ? undefined : Response.json(await interviewView(store, s, t, stage));

  if (m[3] === "brief") {
    const was = async () => (await readBrief(s.dir, stage.id))?.saved ?? null;
    const same = async () => {
      if ((await was()) !== (body.base ?? null)) throw new HttpError(409, "There's a newer brief than the one on this page. Reload to see it.", { stale: true });
    };
    await same();
    const given: BriefGiven = {};
    for (const [key, max] of [["why", 600], ["know", 2000], ["adjustments", 600]] as const) {
      const v = words(body[key], max);
      if (v) given[key] = v;
    }
    const ai = await aiFor(sw);
    return taskFor(store, sw)("interview-brief", `Preparing for ${stage.name} at ${s.role.company}`, async (run) => {
      run.step(`${ai.id} is reading the ad and your stories`);
      const stories = await readStories(s.profile.dir);
      const brief = await writeBrief(ai, { pack: s.pack, ad: s.adText, stage, tracked: t, stories, policy: aiPolicy(s.adText), given, call: { signal: run.signal, onEvent: usageOnly(run) } });
      await same();
      await saveBrief(s.dir, stage, brief, { company: s.role.company, title: s.role.title, stories });
      return { stage: stage.id };
    });
  }

  if (m[3] === "debrief") {
    // The terminal agent records things too: nothing goes on top of what this page hasn't shown.
    if ((await readTrack(s.dir)).length !== body.seen) throw new HttpError(409, "Something else has been recorded since this page loaded. Reload to see it.", { stale: true });
    const debrief = debriefFrom(body.debrief);
    const bankNow = await readStories(s.profile.dir);
    if (debrief.told?.some((id) => !bankNow.some((x) => x.id === id))) throw new HttpError(409, "One of those stories isn't there any more. Reload to see what is.", { stale: true });
    // Looking back on it says it happened: noted too, when it wasn't.
    if (!stage.doneAt) {
      if (t.state === "ended") throw new HttpError(422, "This application has ended, and this stage wasn't marked as done.");
      const on = dayOf(body.on, "The day it was", { past: true });
      if (!on) throw new HttpError(400, "Say which day it was.");
      const heardBy = dayOf(body.heardBy, "The day they'd answer by");
      await recordEvent(s.dir, { kind: "stage", id: stage.id, status: "done", at: on, ...(heardBy ? { heardBy } : {}) }).catch(plainly);
    }
    await recordDebrief(s.dir, s.profile.dir, { roleId: s.role.roleId, stage: stage.id, debrief }).catch(plainly);
    return Response.json({ stage: stage.id });
  }
  return undefined;
};
