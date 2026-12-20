/**
 * A practice interview for one stage: the AI asks, one question at a time,
 * and gives feedback only at the end. Every answer is kept before anything
 * is sent to it, so a reload, a failure or a day's break loses nothing. The
 * questions still to come are never sent to the page. Typed only, and only
 * for practising beforehand.
 */
import {
  aiPolicy,
  type ApplicationSetup,
  BEHAVIOURAL_MARKS,
  dropLive,
  followUp,
  forgetSession,
  getTask,
  heardIn,
  keepRedo,
  type Live,
  moveLive,
  nextIn,
  planPractice,
  practiceFeedback,
  practiceRedo,
  QUESTIONS,
  readLive,
  readSessions,
  readStories,
  type SavedSession,
  saveSession,
  type Stage,
  startLive,
  type Store,
  STYLES,
  TECHNICAL_MARKS,
  type TaskContext,
  tracked,
  type Tracked,
  weakestOf,
} from "@ojs/core";
import { HttpError, jsonBody, who, whoFromQuery, type Routes } from "../context.ts";
import { aiFor, costEach, searchWho, setupFor, taskFor, usageOnly, words } from "./applications.ts";

const ANSWER_MAX = 8000;
/** The task working on a stage's practice, so a page that reloads picks it up and nothing runs twice. */
const working = new Map<string, string>();

function sessionView(s: SavedSession) {
  const weakest = weakestOf(s.session);
  return {
    id: s.id,
    saved: s.saved,
    questions: s.session.questions.map((q) => ({ ...q, marks: marksView(q.kind, q.marks) })),
    ...(s.session.redo ? { redo: { ...s.session.redo, marks: marksView(s.session.questions[s.session.redo.of - 1]?.kind ?? "behavioural", s.session.redo.marks) } } : weakest ? { weakest } : {}),
    next: s.session.next,
  };
}
const marksView = (kind: "behavioural" | "technical", marks: SavedSession["session"]["questions"][number]["marks"]) => {
  const says: Record<string, string> = kind === "technical" ? TECHNICAL_MARKS : BEHAVIOURAL_MARKS;
  return Object.entries(marks).map(([k, m]) => ({ mark: says[k] ?? k, ...m }));
};

function liveView(live: Live) {
  const next = nextIn(live);
  const at = "question" in next ? live.questions[next.question]! : undefined;
  return {
    rev: live.rev,
    started: live.started,
    total: live.questions.length,
    answered: heardIn(live).length,
    next: next.do,
    ...(at && "question" in next ? { question: next.question + 1, turns: at.turns } : {}),
  };
}

async function practiceView(store: Store, s: ApplicationSetup, stage: Stage, key: string) {
  const live = await readLive(s.dir, stage.id);
  const task = working.get(key);
  const cost = (kind: string) => costEach(store, s.person, kind, () => 1);
  const [plan, turn, feedback] = [cost("practice-plan"), cost("practice-turn"), cost("practice-feedback")];
  const stories = await readStories(s.profile.dir);
  return {
    role: s.role,
    stage: { id: stage.id, name: stage.name, status: stage.status, ...(stage.type ? { type: stage.type } : {}) },
    live: live ? liveView(live) : null,
    working: task && getTask(store, task)?.status === "running" ? task : null,
    sessions: (await readSessions(s.dir)).filter((x) => x.stage === stage.id).reverse().map(sessionView),
    stories: stories.map((x) => ({ id: x.id, title: x.title })),
    factsRead: s.factsRead,
    aiPolicy: aiPolicy(s.adText),
    counts: QUESTIONS,
    // One plan, about eight follow-ups for five questions, and the feedback.
    ...(plan !== undefined && turn !== undefined && feedback !== undefined ? { cost: plan + 8 * turn + feedback } : {}),
  };
}

const canPractise = (t: Tracked, stage: Stage) => {
  if (t.state === "ended") throw new HttpError(422, "This application has ended.");
  if (stage.doneAt || !["planned", "booked"].includes(stage.status)) throw new HttpError(422, "This stage has been already.");
};

export const practiceRoutes: Routes = async (req, url, { env, store }) => {
  const m = url.pathname.match(/^\/api\/interviews\/(\d+)\/([a-z0-9-]+)\/practice(?:\/(start|answer|carry-on|skip|finish|drop|redo|forget))?$/);
  if (!m) return undefined;
  const body = req.method === "POST" ? await jsonBody(req) : undefined;
  const w = searchWho(body ? who(env, body.person, body.search) : whoFromQuery(env, url));
  const s = await setupFor(store, w, Number(m[1]));
  const t = await tracked(s.dir);
  const stage = t.stages.find((x) => x.id === m[2]);
  if (!stage) throw new HttpError(404, "That stage isn't there any more.");
  const key = `${s.dir}|${stage.id}`;
  if (!body) return m[3] ? undefined : Response.json(await practiceView(store, s, stage, key));
  if (!m[3]) return undefined;

  const busy = () => {
    const id = working.get(key);
    if (id && getTask(store, id)?.status === "running") throw new HttpError(409, "The AI is still working on this. Reload to see it.", { stale: true });
  };
  busy();
  /** Starts the AI's part, remembered so the page can find it again. */
  const run = async (kind: string, title: string, f: (t: TaskContext) => Promise<unknown>) => {
    const res = taskFor(store, w)(kind, title, f);
    working.set(key, ((await res.clone().json()) as { task: string }).task);
    return res;
  };
  const at = `${stage.name} at ${s.role.company}`;
  const call = (x: TaskContext) => ({ signal: x.signal, onEvent: usageOnly(x) });

  if (m[3] === "forget") {
    const id = words(body.session, 80);
    if (!id || !(await readSessions(s.dir)).some((x) => x.id === id && x.stage === stage.id)) throw new HttpError(404, "That session isn't there any more.");
    await forgetSession(s.dir, id);
    return Response.json({ forgot: id });
  }

  if (m[3] === "start") {
    canPractise(t, stage);
    const count = body.count === undefined ? QUESTIONS.usual : body.count;
    if (!Number.isInteger(count) || (count as number) < QUESTIONS.min || (count as number) > QUESTIONS.max) throw new HttpError(400, `Choose ${QUESTIONS.min} to ${QUESTIONS.max} questions.`);
    const style = STYLES.find((x) => x === (body.style ?? "neutral"));
    if (!style) throw new HttpError(400, "Choose how the interviewer should be.");
    const none = async () => {
      if (await readLive(s.dir, stage.id)) throw new HttpError(409, "There's a practice interview under way for this stage. Reload to carry on with it.", { stale: true });
    };
    await none();
    const ai = await aiFor(w);
    busy();
    return run("practice-plan", `Getting a practice interview ready: ${at}`, async (x) => {
      x.step("Thinking of questions for this stage");
      const questions = await planPractice(ai, { pack: s.pack, ad: s.adText, stage, tracked: t, stories: await readStories(s.profile.dir), sessions: await readSessions(s.dir), style, count: count as number, call: call(x) });
      await none();
      await startLive(s.dir, stage.id, style, questions);
      return { questions: questions.length };
    });
  }

  if (m[3] === "redo") {
    const saved = (await readSessions(s.dir)).find((x) => x.id === body.session && x.stage === stage.id);
    if (!saved) throw new HttpError(404, "That session isn't there any more.");
    const of = saved.session.redo ? undefined : weakestOf(saved.session);
    if (!of) throw new HttpError(422, "You've already had another go in this session.");
    const text = words(body.text, ANSWER_MAX);
    if (!text) throw new HttpError(400, "Write your answer first.");
    const ai = await aiFor(w);
    busy();
    return run("practice-redo", `Reading your second go: ${at}`, async (x) => {
      x.step("Reading your new answer");
      const redo = await practiceRedo(ai, saved.session, of, text, { pack: s.pack, tracked: t, stories: await readStories(s.profile.dir), call: call(x), onStep: (y) => x.step(y) });
      // Deleted meanwhile: it stays deleted.
      if (!(await readSessions(s.dir)).some((y) => y.id === saved.id && !y.session.redo)) throw new Error("that session has changed since");
      await keepRedo(s.dir, saved, redo);
      return { session: saved.id };
    });
  }

  // ---- The session under way ----

  const live = await readLive(s.dir, stage.id);
  if (!live || live.rev !== body.rev) throw new HttpError(409, "This practice interview has moved on since the page loaded. Reload to carry on.", { stale: true });
  const same = async () => {
    if ((await readLive(s.dir, stage.id))?.rev !== live.rev) throw new HttpError(409, "This practice interview has moved on since.", { stale: true });
  };

  /** The AI's follow-up to the answer just kept, or on to the next question. */
  const follow = async (from: Live) => {
    const ai = await aiFor(w);
    return run("practice-turn", `Practice interview: ${at}`, async (x) => {
      x.step("The interviewer is thinking");
      const q = await followUp(ai, from, { pack: s.pack, tracked: t, call: call(x) });
      if ((await readLive(s.dir, stage.id))?.rev !== from.rev) throw new Error("this practice interview has moved on since");
      await moveLive(s.dir, from, { followUp: q });
      return {};
    });
  };

  switch (m[3]) {
    case "drop":
      await dropLive(s.dir, stage.id);
      return Response.json({ dropped: true });
    case "skip":
      if (!("question" in nextIn(live))) throw new HttpError(422, "There's no question to skip.");
      await moveLive(s.dir, live, "skip");
      return Response.json({});
    case "answer": {
      const text = words(body.text, ANSWER_MAX);
      if (!text) throw new HttpError(400, "Write your answer first, or skip the question.");
      if (nextIn(live).do !== "answer") throw new HttpError(422, "There's no question waiting for an answer.");
      await same();
      const next = await moveLive(s.dir, live, { answer: text });
      return nextIn(next).do === "follow-up" ? follow(next) : Response.json({});
    }
    case "carry-on":
      if (nextIn(live).do !== "follow-up") throw new HttpError(422, "There's nothing to carry on with.");
      return follow(live);
    case "finish": {
      if (!heardIn(live).length) throw new HttpError(422, "Answer at least one question first, or stop without feedback.");
      const ai = await aiFor(w);
      const done = nextIn(live).do === "feedback" ? live : await moveLive(s.dir, live, "finish");
      return run("practice-feedback", `Feedback on your practice: ${at}`, async (x) => {
        x.step("Reading your answers");
        const session = await practiceFeedback(ai, done, { pack: s.pack, tracked: t, stories: await readStories(s.profile.dir), call: call(x), onStep: (y) => x.step(y) });
        if ((await readLive(s.dir, stage.id))?.rev !== done.rev) throw new Error("this practice interview has moved on since");
        const saved = await saveSession(s.dir, session, { stage: stage.id });
        await dropLive(s.dir, stage.id);
        return { session: saved.id };
      });
    }
    default:
      return undefined;
  }
};
