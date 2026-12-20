/**
 * Getting ready for an interview and looking back on it: the stages ahead,
 * the person's stories, a brief for each stage, asking for adjustments, and
 * what they remember afterwards. The AI proposes and they decide: a story is
 * kept only when they save it. Nothing here is for use during an interview.
 */
import { useState, type ReactNode } from "react";
import { get, post } from "../api.ts";
import type { Who } from "../main.tsx";
import { Confirm, ErrorBox, isStale, Loading, Notice, Tag, Title, useAction, useLoad } from "../ui.tsx";
import { day, STATUS, type StageStatus } from "../words.ts";
import { Copy, costLine, useTask } from "./draft.tsx";
import { Day, When } from "./tracking.tsx";

const todayIs = () => {
  const d = new Date();
  return new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 10);
};
const upper = (s: string) => `${s[0]!.toUpperCase()}${s.slice(1)}`;

function NoSearch({ title }: { title: string }) {
  return (
    <>
      <Title>{title}</Title>
      <p>
        Interviews belong to a search. <a href="#/searches/new">Start a search</a> first.
      </p>
    </>
  );
}

// ---- The list ----

interface Item {
  roleId: number;
  company: string;
  title: string;
  stage: { id: string; name: string; status: StageStatus; on?: string; doneAt?: string; format?: string };
  brief: boolean;
  noted: boolean;
}

function StageCards({ items, action }: { items: Item[]; action: (i: Item) => string }) {
  return (
    <ul className="cards">
      {items.map((i) => (
        <li className="card" key={`${i.roleId}-${i.stage.id}`}>
          <h3>{i.stage.name}</h3>
          <p className="small">
            {i.title} at {i.company}
          </p>
          <p>{i.stage.doneAt ? `It was on ${day(i.stage.doneAt)}.` : i.stage.on ? upper(day(i.stage.on)) : "No day yet"}</p>
          {i.brief && !i.stage.doneAt && <Tag kind="good">Brief ready</Tag>}
          {i.noted && <Tag kind="good">Noted</Tag>}
          <div className="actions">
            <a className="btn secondary" href={`#/interviews/${i.roleId}/${i.stage.id}`}>
              {action(i)}
              <span className="visually-hidden">
                : {i.stage.name} at {i.company}
              </span>
            </a>
          </div>
        </li>
      ))}
    </ul>
  );
}

export function Interviews({ who }: { who: Who }) {
  const { data, error } = useLoad(() => (who.search ? get<{ ready: Item[]; back: Item[]; past: Item[]; open: number; stories: number }>("/api/interviews", { person: who.person, search: who.search }) : Promise.resolve(undefined)), [who.person, who.search]);
  if (!who.search) return <NoSearch title="Interviews" />;
  if (error) return <ErrorBox error={error} />;
  if (!data) return <Loading />;
  return (
    <>
      <Title>Interviews</Title>
      <p className="lead">Get ready beforehand, and note what you remember after. It's for preparing: nothing here is for use during an interview.</p>
      {data.back.length > 0 && (
        <section className="section">
          <h2>How did it go?</h2>
          <StageCards items={data.back} action={() => "Note what you remember"} />
        </section>
      )}
      <section className="section">
        <h2>Coming up</h2>
        {data.ready.length ? (
          <StageCards items={data.ready} action={(i) => (i.brief ? "Open your brief" : "Get ready")} />
        ) : (
          <p>
            No interview to get ready for. {data.open ? "When you hear about one, open the application and record it." : "They show here once you've sent an application and recorded a stage."} <a href="#/applications">See your applications</a>
          </p>
        )}
      </section>
      <section className="section">
        <h2>Your stories</h2>
        <div className="card">
          <p>{data.stories ? `You have ${data.stories === 1 ? "1 story" : `${data.stories} stories`} ready to tell. Eight to twelve, each showing something different, covers most interviews.` : "Most interviews ask for examples: a time you did something, and what came of it. A few stories from your own experience, worked out beforehand, answer most of them."}</p>
          <div className="actions">
            <a className="btn secondary" href="#/interviews/stories">
              {data.stories ? "See your stories" : "Start your stories"}
            </a>
          </div>
        </div>
      </section>
      {data.past.length > 0 && (
        <section className="section">
          <details>
            <summary>Earlier ({data.past.length})</summary>
            <StageCards items={data.past} action={() => "Open it"} />
          </details>
        </section>
      )}
    </>
  );
}

// ---- Stories ----

interface Says {
  part: string;
  says: string;
}

interface StoryItem {
  id: string;
  title: string;
  from: string[];
  situation: string;
  action: string;
  result: string;
  shows: string[];
  probes: { q: string; a: string }[];
  told: number;
  often: boolean;
  sources: { id: string; text: string | null; where?: string }[];
  problems: Says[];
  notes: Says[];
}

interface Proposed {
  task: string;
  stories: (StoryItem & { doubts: { part: string; why: string }[] })[];
  missing: { role: string; text: string }[];
  questions: string[];
  told?: string;
}

interface StoriesView {
  stories: StoryItem[];
  seen: string;
  lines: number;
  roles: { id: string; name: string }[];
  cost?: number;
  proposed?: Proposed;
}

const PART: Record<string, string> = { situation: "What was going on", action: "What you did", result: "What changed", story: "The whole story" };
const partName = (p: string) => PART[p] ?? "A follow-up";

/** A story as it's told, beside the profile lines it comes from. */
function StoryText({ s, doubts = [] }: { s: StoryItem; doubts?: { part: string; why: string }[] }) {
  return (
    <div className="draft-line">
      <div className="draft-text">
        {(["situation", "action", "result"] as const).map((k) => (
          <div key={k}>
            <p className="sub">{PART[k]}</p>
            <p>{s[k]}</p>
          </div>
        ))}
        {s.probes.length > 0 && (
          <details>
            <summary>What they might ask next</summary>
            {s.probes.map((p) => (
              <div key={p.q}>
                <p className="sub">{p.q}</p>
                <p>{p.a}</p>
              </div>
            ))}
          </details>
        )}
        {s.shows.length > 0 && <p className="small">Shows: {s.shows.join(", ")}</p>}
        {s.problems.map((p) => (
          <p key={p.part + p.says} className="error-text">
            {partName(p.part)}: {p.says}.
          </p>
        ))}
        {doubts.map((d) => (
          <p key={d.part + d.why} className="small">
            <b>Check this is true.</b> {partName(d.part)}: your profile doesn't quite say it ({d.why.replace(/\.$/, "")}).
          </p>
        ))}
        {s.notes.map((p) => (
          <p key={p.part + p.says} className="small">
            Worth a look. {partName(p.part)}: {p.says}.
          </p>
        ))}
      </div>
      <div className="draft-sources">
        <p className="small">
          <b>From your profile</b>
        </p>
        <ul>
          {s.sources.map((x) => (
            <li key={x.id} className="small">
              {x.text === null ? "This line has changed or gone from your profile since." : x.text}
              {x.where ? <span className="muted"> ({x.where})</span> : null}
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

type Edited = Pick<StoryItem, "title" | "situation" | "action" | "result" | "shows">;

function StoryForm({ s, name, busy, save, cancel }: { s: StoryItem; name: string; busy: boolean; save: (e: Edited) => void; cancel: () => void }) {
  const [v, setV] = useState({ title: s.title, situation: s.situation, action: s.action, result: s.result, shows: s.shows.join(", ") });
  const area = (key: "situation" | "action" | "result", rows: number, hint: string) => (
    <>
      <label htmlFor={`${name}-${key}`}>{PART[key]}</label>
      <textarea id={`${name}-${key}`} rows={rows} value={v[key]} maxLength={key === "action" ? 3000 : 1500} required aria-describedby={`${name}-${key}-hint`} onChange={(e) => setV({ ...v, [key]: e.target.value })} />
      <p className="small" id={`${name}-${key}-hint`}>
        {hint}
      </p>
    </>
  );
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        save({ ...v, shows: v.shows.split(",").map((x) => x.trim()).filter(Boolean) });
      }}
    >
      <label htmlFor={`${name}-title`}>A name for it</label>
      <input type="text" id={`${name}-title`} value={v.title} maxLength={120} required onChange={(e) => setV({ ...v, title: e.target.value })} />
      {area("situation", 2, "A sentence or two is enough.")}
      {area("action", 4, "Your own part, as “I”. Say what the team did as the team's.")}
      {area("result", 2, "With a number when you have one.")}
      <label htmlFor={`${name}-shows`}>What it shows, with commas between</label>
      <input type="text" id={`${name}-shows`} value={v.shows} maxLength={300} onChange={(e) => setV({ ...v, shows: e.target.value })} />
      <div className="actions">
        <button type="submit" disabled={busy}>
          Save
        </button>
        <button type="button" className="secondary" onClick={cancel}>
          Cancel
        </button>
      </div>
    </form>
  );
}

/** One story: the person's own, or one proposed and not kept yet. */
function StoryCard({ s, who, seen, proposed, settle, remove }: { s: StoryItem; who: Who; seen: string; proposed?: { doubts: { part: string; why: string }[] }; settle: () => void; remove: () => void }) {
  const [editing, setEditing] = useState(false);
  const a = useAction();
  const name = `${proposed ? "new" : "story"}-${s.id}`;
  // Only what can be changed is sent: a proposed story has no id of its own until it's saved.
  const save = ({ title, situation, action, result, shows }: Edited) =>
    void a.run(() => post<object>("/api/stories/save", { person: who.person, search: who.search, seen, story: { title, situation, action, result, shows, ...(proposed ? { from: s.from, probes: s.probes } : { id: s.id }) } })).then((r) => r && settle());
  return (
    <section className="card" aria-labelledby={`${name}-h`}>
      <h3 id={`${name}-h`}>{s.title}</h3>
      {s.told > 0 && (
        <p className="small">
          Told {s.told === 1 ? "once" : `${s.told} times`}
          {s.often ? ". Worth trying another, so it stays fresh" : ""}.
        </p>
      )}
      {editing ? (
        <StoryForm
          s={s}
          name={name}
          busy={a.busy}
          save={save}
          cancel={() => {
            a.clear();
            setEditing(false);
          }}
        />
      ) : (
        <StoryText s={s} doubts={proposed?.doubts} />
      )}
      <ErrorBox error={a.error} />
      {!editing && (
        <div className="actions">
          {proposed && s.problems.length === 0 && (
            <button type="button" disabled={a.busy} onClick={() => save(s)}>
              Save it
            </button>
          )}
          <button type="button" className="secondary" onClick={() => setEditing(true)}>
            Change it<span className="visually-hidden">: {s.title}</span>
          </button>
          <button type="button" className="quiet" onClick={remove}>
            {proposed ? "Don't keep it" : "Delete"}
            <span className="visually-hidden">: {s.title}</span>
          </button>
        </div>
      )}
    </section>
  );
}

/** Something they said that isn't in their profile: added there first, in their words. */
function AddFact({ fact, roles, who, n, settle }: { fact: { role: string; text: string }; roles: StoriesView["roles"]; who: Who; n: number; settle: () => void }) {
  const [text, setText] = useState(fact.text);
  const [role, setRole] = useState(fact.role);
  const a = useAction();
  return (
    <form
      className="card"
      onSubmit={(e) => {
        e.preventDefault();
        void a.run(() => post<object>("/api/stories/fact", { person: who.person, search: who.search, text, role })).then((r) => r && settle());
      }}
    >
      <label htmlFor={`fact-${n}`}>New to your profile</label>
      <textarea id={`fact-${n}`} rows={2} value={text} maxLength={1000} required onChange={(e) => setText(e.target.value)} />
      <div className="field">
        <label htmlFor={`fact-role-${n}`}>Which job does it belong to?</label>
        <select id={`fact-role-${n}`} value={role} required onChange={(e) => setRole(e.target.value)}>
          <option value="">Choose one</option>
          {roles.map((r) => (
            <option key={r.id} value={r.id}>
              {r.name}
            </option>
          ))}
        </select>
      </div>
      <ErrorBox error={a.error} />
      <div className="actions">
        <button type="submit" disabled={a.busy}>
          Add it to my profile
        </button>
        <button type="button" className="quiet" onClick={settle}>
          Leave it out
        </button>
      </div>
    </form>
  );
}

const SETTLED = "ojs.stories.settled";
/** Which of the last proposals they've dealt with, kept in this browser. */
function useSettled(): [Set<string>, (k: string) => void] {
  const [done, setDone] = useState<Set<string>>(() => {
    try {
      return new Set(JSON.parse(localStorage.getItem(SETTLED) ?? "[]") as string[]);
    } catch {
      return new Set();
    }
  });
  return [
    done,
    (k) =>
      setDone((was) => {
        const next = new Set([...was, k]);
        localStorage.setItem(SETTLED, JSON.stringify([...next].slice(-60)));
        return next;
      }),
  ];
}

export function Stories({ who }: { who: Who }) {
  const { data, error, reload } = useLoad(() => (who.search ? get<StoriesView>("/api/stories", { person: who.person, search: who.search }) : Promise.resolve(undefined)), [who.person, who.search]);
  const [told, setTold] = useState("");
  const [settled, settle] = useSettled();
  const [removing, setRemoving] = useState<StoryItem>();
  const act = useAction();
  const t = useTask((x) => {
    if (x.status === "done") setTold("");
    reload();
  });
  if (!who.search) return <NoSearch title="Your stories" />;
  if (error) return <ErrorBox error={error} />;
  if (!data) return <Loading />;
  const write = (body: { told?: string } = {}) => t.start(() => post<{ task: string }>("/api/stories/write", { person: who.person, search: who.search, ...body }));
  const p = data.proposed;
  const open = (k: string) => !settled.has(`${p!.task}:${k}`);
  const done = (k: string) => settle(`${p!.task}:${k}`);
  const fresh = p && !t.busy ? p.stories.filter((s) => open(`story-${s.id}`)) : [];
  const facts = p && !t.busy ? p.missing.map((f, n) => ({ f, n })).filter(({ n }) => open(`fact-${n}`)) : [];
  const again = !!p?.told && p.missing.length > 0 && !facts.length && open("again") && !t.busy;
  const questions = p && !t.busy && p.questions.length > 0 && open("questions") ? p.questions : [];
  const hadNothing = p && !t.busy && !p.stories.length && !p.missing.length && open("none");
  return (
    <>
      <a className="crumb" href="#/interviews">
        ‹ Interviews
      </a>
      <Title>Your stories</Title>
      <p className="lead">Short accounts of things you've really done, ready to tell when an interview asks “tell me about a time…”. They're notes to speak from, not a script, and you can use them in every search.</p>

      {(fresh.length > 0 || facts.length > 0 || again || questions.length > 0 || hadNothing) && (
        <section className="section">
          <h2>New, to look through</h2>
          {fresh.length > 0 && <p>Read each one as if you were saying it. Keep only what's true and sounds like you.</p>}
          {hadNothing && (
            <Notice>
              <p>Your profile doesn't have enough for {p.told ? "that" : "a new"} story yet.{questions.length ? "" : " Add more about what you did and what came of it, or tell it below."}</p>
            </Notice>
          )}
          {facts.length > 0 && (
            <p>
              You mentioned {facts.length === 1 ? "something" : "things"} your profile doesn't have. Add {facts.length === 1 ? "it" : "them"} first, then the story can use {facts.length === 1 ? "it" : "them"}.
            </p>
          )}
          {facts.map(({ f, n }) => (
            <AddFact key={`${p!.task}-${n}`} fact={f} roles={data.roles} who={who} n={n} settle={() => done(`fact-${n}`)} />
          ))}
          {again && (
            <Notice>
              <p>That's settled. Shape the same story again, with what your profile has now? One go costs about the same as before.</p>
              <div className="actions">
                <button type="button" disabled={t.busy} onClick={() => write({ told: p!.told! })}>
                  Shape it again
                </button>
                <button type="button" className="quiet" onClick={() => done("again")}>
                  No, thanks
                </button>
              </div>
            </Notice>
          )}
          {questions.length > 0 && (
            <Notice>
              <p>
                <b>It would be stronger with:</b>
              </p>
              <ul>
                {questions.map((q) => (
                  <li key={q}>{q}</li>
                ))}
              </ul>
              <p className="small">If you know, tell the story again below with the answer in it. If you don't, leave it out: a guess falls apart at the first follow-up.</p>
              <div className="actions">
                {p!.told && (
                  <button type="button" className="secondary" onClick={() => setTold(p!.told!)}>
                    Put what I wrote back in the box
                  </button>
                )}
                <button type="button" className="quiet" onClick={() => done("questions")}>
                  Put this away
                </button>
              </div>
            </Notice>
          )}
          {fresh.map((s) => (
            <StoryCard
              key={`${p!.task}-${s.id}`}
              s={s}
              who={who}
              seen={data.seen}
              proposed={{ doubts: s.doubts }}
              settle={() => {
                done(`story-${s.id}`);
                reload();
              }}
              remove={() => done(`story-${s.id}`)}
            />
          ))}
        </section>
      )}

      {data.stories.length > 0 && (
        <section className="section">
          <h2>Ready to tell ({data.stories.length})</h2>
          {data.stories.map((s) => (
            <StoryCard key={`${s.id}-${data.seen}`} s={s} who={who} seen={data.seen} settle={reload} remove={() => setRemoving(s)} />
          ))}
        </section>
      )}

      <section className="section">
        <h2>{data.stories.length ? "Add another" : "Make your first"}</h2>
        {data.lines === 0 ? (
          <p>
            Stories come from your profile, and there's nothing in it yet. <a href="#/import">Add your CV</a> or <a href="#/dig">tell us about a job</a> first.
          </p>
        ) : (
          <div className="card">
            <form
              onSubmit={(e) => {
                e.preventDefault();
                write({ told });
              }}
            >
              <label htmlFor="told">Tell one in your own words</label>
              <textarea id="told" rows={5} value={told} maxLength={6000} aria-describedby="told-hint" onChange={(e) => setTold(e.target.value)} />
              <p className="small" id="told-hint">
                A time something you did made a difference: what was going on, what you did yourself, and what changed. Rough is fine.
              </p>
              <div className="actions">
                <button type="submit" disabled={t.busy || !told.trim()}>
                  Shape it
                </button>
                <button type="button" className="secondary" disabled={t.busy} onClick={() => write()}>
                  Look for some in my profile
                </button>
              </div>
            </form>
            <p className="small">Two to four AI calls, with your profile's experience and what you write here. {costLine(data.cost)} Nothing is kept until you save it.</p>
          </div>
        )}
        <ErrorBox error={t.error} />
        {t.view}
      </section>
      <Confirm
        open={removing !== undefined}
        title={`Delete “${removing?.title ?? ""}”?`}
        confirm="Delete it"
        busy={act.busy}
        error={act.error}
        onCancel={() => {
          act.clear();
          setRemoving(undefined);
        }}
        onConfirm={() =>
          void act.run(() => post<object>("/api/stories/remove", { person: who.person, search: who.search, seen: data.seen, id: removing!.id })).then((r) => {
            if (!r) return;
            setRemoving(undefined);
            reload();
          })
        }
      >
        <p>The story goes for good, and this can't be undone. The lines in your profile stay.</p>
      </Confirm>
    </>
  );
}

// ---- One stage ----

interface Covered {
  id: string;
  text: string;
  importance: "must" | "should" | "nice";
  level: "strong" | "partial" | "none";
  stories: string[];
  hasLines: boolean;
}

interface Brief {
  saved: string;
  why: { text: string; quote?: string; own?: boolean }[];
  questions: { q: string; from: "ad" | "debrief" | "stage" | "inferred"; quote?: string; story?: string }[];
  ask: string[];
  extras: string[];
  adjustments?: string;
  calm?: string;
}

interface Debrief {
  at: string;
  asked?: string[];
  told?: string[];
  claims?: string[];
  promised?: string[];
  cared?: string[];
  with?: string;
  went?: string;
  note?: string;
}

interface StageStory {
  id: string;
  title: string;
  situation: string;
  action: string;
  result: string;
  told: number;
}

interface InterviewView {
  role: { roleId: number; title: string; company: string };
  stage: { id: string; name: string; type?: string; status: StageStatus; on?: string; doneAt?: string; with?: string; format?: string; note?: string };
  over: boolean;
  ended: boolean;
  name: string | null;
  factsRead: boolean;
  fitJudged: boolean;
  hasAd: boolean;
  aiPolicy: string[];
  coverage: Covered[];
  stories: StageStory[];
  brief: Brief | null;
  debriefs: Debrief[];
  earlier: number;
  seen: number;
  practice: { live: boolean; sessions: number };
  cost?: number;
}

const FROM: Record<Brief["questions"][number]["from"], string> = { ad: "From the ad", debrief: "It came up before", stage: "Usual for this kind of stage", inferred: "A guess" };

function briefText(v: InterviewView, b: Brief): string {
  const part = (title: string, lines: string[]) => (lines.length ? [`${title}\n${lines.map((l) => `- ${l}`).join("\n")}`] : []);
  const story = (id?: string) => v.stories.find((s) => s.id === id)?.title;
  return [
    `${v.stage.name}: ${v.role.title} at ${v.role.company}`,
    [v.stage.on && day(v.stage.on), v.stage.format, v.stage.with && `with ${v.stage.with}`].filter(Boolean).join(", "),
    ...part("Why them", b.why.map((w) => w.text)),
    ...part("Likely questions", b.questions.map((q) => `${q.q}${story(q.story) ? ` (your story: ${story(q.story)})` : ""}`)),
    ...part("To ask them", b.ask),
    ...part("For this stage", b.extras),
    ...(b.adjustments ? [`Adjustments agreed\n${b.adjustments}`] : []),
    b.calm ?? "",
  ]
    .filter(Boolean)
    .join("\n\n");
}

function BriefCard({ v, b }: { v: InterviewView; b: Brief }) {
  return (
    <div className="card">
      <h3>Likely questions</h3>
      <ol className="stages">
        {b.questions.map((q) => {
          const s = v.stories.find((x) => x.id === q.story);
          return (
            <li key={q.q}>
              <p>
                <b>{q.q}</b>
              </p>
              <p className="small">
                {FROM[q.from]}
                {q.quote ? `: “${q.quote}”` : ""}
              </p>
              {s ? (
                <details>
                  <summary>Your story: {s.title}</summary>
                  <p>{s.situation}</p>
                  <p>{s.action}</p>
                  <p>{s.result}</p>
                </details>
              ) : (
                q.from !== "stage" && <p className="small">No story for this one. Think through what you'd say, in a few words.</p>
              )}
            </li>
          );
        })}
      </ol>
      {b.why.length > 0 && (
        <>
          <h3>Why them</h3>
          <ul>
            {b.why.map((w) => (
              <li key={w.text}>
                {w.text}
                {w.quote ? <span className="small"> The ad says: “{w.quote.replace(/[.\s]+$/, "")}”.</span> : null}
              </li>
            ))}
          </ul>
          {!b.why.some((w) => w.own) && <p className="small">These come from the ad. Your own reason matters more: think of one before you go.</p>}
        </>
      )}
      {b.ask.length > 0 && (
        <>
          <h3>To ask them</h3>
          <ul>
            {b.ask.map((x) => (
              <li key={x}>{x}</li>
            ))}
          </ul>
        </>
      )}
      {b.extras.length > 0 && (
        <>
          <h3>For this kind of stage</h3>
          <ul>
            {b.extras.map((x) => (
              <li key={x}>{x}</li>
            ))}
          </ul>
        </>
      )}
      {b.adjustments && (
        <>
          <h3>Adjustments agreed</h3>
          <p>{b.adjustments}</p>
        </>
      )}
      {b.calm && <p>{b.calm}</p>}
      <div className="actions">
        <Copy text={() => Promise.resolve(briefText(v, b))} what="the brief as text" />
      </div>
      <p className="small">The AI wrote this from the ad and what's recorded here, so check anything you'd repeat to them. It's for preparing, not for use during the interview.</p>
    </div>
  );
}

function BriefForm({ v, start, busy, close }: { v: InterviewView; start: (b: Record<string, string>) => void; busy: boolean; close?: () => void }) {
  const was = v.brief;
  const [f, setF] = useState({ why: was?.why.find((w) => w.own)?.text ?? "", know: "", adjustments: was?.adjustments ?? "" });
  const area = (key: keyof typeof f, label: string, hint: string, max: number) => (
    <>
      <label htmlFor={`brief-${key}`}>{label}</label>
      <textarea id={`brief-${key}`} rows={2} value={f[key]} maxLength={max} aria-describedby={`brief-${key}-hint`} onChange={(e) => setF({ ...f, [key]: e.target.value })} />
      <p className="small" id={`brief-${key}-hint`}>
        {hint}
      </p>
    </>
  );
  return (
    <form
      className="card"
      onSubmit={(e) => {
        e.preventDefault();
        start(f);
      }}
    >
      <p>One page: the likeliest questions and where each comes from, which of your stories fits, and what to ask them.</p>
      {area("why", "Why this company? (optional)", "In your words. It's kept as you write it.", 600)}
      {area("know", "Anything they've told you about it? (optional)", "The format, the topics, what the people you'll meet do.", 2000)}
      {area("adjustments", "Adjustments you've agreed with them? (optional)", "Like extra time. This stays on this computer, and the AI doesn't see it.", 600)}
      <p className="small">
        One AI call. {costLine(v.cost)} It goes to your AI with the ad, your stories and what you noted after earlier stages. Names recorded on this application, written with a capital letter, are swapped out first.
      </p>
      <div className="actions">
        <button type="submit" disabled={busy}>
          {was ? "Write a new brief" : "Write my brief"}
        </button>
        {close && (
          <button type="button" className="secondary" onClick={close}>
            Cancel
          </button>
        )}
      </div>
    </form>
  );
}

const LEVEL = { strong: { say: "You have a story", kind: "good" }, partial: { say: "Partly covered", kind: "info" }, none: { say: "No story yet", kind: "caution" } } as const;

/** What the job asks for, and whether a story answers it. */
function Coverage({ v, find, busy }: { v: InterviewView; find: (id: string) => void; busy: boolean }) {
  if (v.factsRead && !v.coverage.length) return null;
  if (!v.factsRead || !v.fitJudged)
    return (
      <section className="section">
        <h2>What the job asks for</h2>
        <p>
          {v.hasAd ? "Your AI hasn't compared this job with your profile yet, so your stories can't be matched to what it asks for." : "There's no ad saved for this job, so your stories can't be matched to it."} {v.hasAd && <a href={`#/jobs/${v.role.roleId}`}>Open the job</a>}
        </p>
      </section>
    );
  return (
    <section className="section">
      <h2>What the job asks for</h2>
      <div className="card">
        <ul className="lines">
          {v.coverage.map((c) => (
            <li key={c.id}>
              <div>
                <p>{c.text}</p>
                <p className="small">{c.stories.length ? `Your story: ${c.stories.map((id) => v.stories.find((s) => s.id === id)?.title ?? id).join(", ")}` : c.hasLines ? "Your profile has something to make a story from." : "Nothing in your profile shows it yet. It's fine to say you haven't done it, and what's nearest."}</p>
              </div>
              <div className="buttons">
                <Tag kind={LEVEL[c.level].kind}>{LEVEL[c.level].say}</Tag>
                {c.level === "none" && c.hasLines && (
                  <button type="button" className="link" disabled={busy} onClick={() => find(c.id)}>
                    Find a story<span className="visually-hidden"> for: {c.text}</span>
                  </button>
                )}
              </div>
            </li>
          ))}
        </ul>
        <p className="small">Matched by the words and profile lines they share, so it's a guide. Finding a story takes two to four AI calls.</p>
        <p>
          <a href="#/interviews/stories">See and add stories</a>
        </p>
      </div>
    </section>
  );
}

/** Asking for adjustments. Put together here, word for word from what they write: no AI, and it isn't kept. */
function Adjustments({ v, sent, busy, error }: { v: InterviewView; sent: () => Promise<boolean>; busy: boolean; error: unknown }) {
  const [what, setWhat] = useState("");
  const [to, setTo] = useState("");
  const [text, setText] = useState<string>();
  const [said, setSaid] = useState(false);
  const make = () => {
    const s = v.stage;
    const needs = what.split("\n").map((x) => x.trim().replace(/^[-•]\s*/, "")).filter(Boolean);
    return [`Hi${to.trim() ? ` ${to.trim()}` : ""},`, `Thank you for inviting me to the ${s.name.toLowerCase() === "interview" ? "interview" : `“${s.name}” stage`}${s.on ? ` on ${day(s.on)}` : ""}, for the ${v.role.title} role.`, needs.length > 1 ? `So I can do my best, would these be possible?\n${needs.map((n) => `- ${n}`).join("\n")}` : `So I can do my best, would this be possible: ${needs[0]}`, "If it's easier to talk it over, I'm happy to have a quick call.", `Thank you,${v.name ? `\n${v.name}` : ""}`].join("\n\n");
  };
  return (
    <section className="section">
      <details>
        <summary>Ask for adjustments</summary>
        <div className="card">
          <p>If something would help you do your best, you can ask for it: the questions in writing, extra time, a break, the camera off, step-free access. You don't have to give a reason or a diagnosis. Ask early.</p>
          {text === undefined ? (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                setText(make());
              }}
            >
              <label htmlFor="adj-what">What would help? One to a line</label>
              <textarea id="adj-what" rows={3} value={what} maxLength={1000} required onChange={(e) => setWhat(e.target.value)} />
              <label htmlFor="adj-to">Who are you writing to? (optional)</label>
              <input type="text" id="adj-to" value={to} maxLength={120} onChange={(e) => setTo(e.target.value)} />
              <div className="actions">
                <button type="submit" disabled={!what.trim()}>
                  Put it in a message
                </button>
              </div>
            </form>
          ) : (
            <>
              <label htmlFor="adj-text">Your message</label>
              <textarea id="adj-text" rows={14} value={text} maxLength={3000} onChange={(e) => setText(e.target.value)} />
              <div className="actions">
                <Copy text={text} what="your message" />
                <button type="button" className="secondary" disabled={busy || said} onClick={() => void sent().then((ok) => ok && setSaid(true))}>
                  I've sent it
                </button>
                <button type="button" className="quiet" onClick={() => setText(undefined)}>
                  Start again
                </button>
              </div>
              <p className="small" role="status">
                {said ? "Noted that you asked, without what you asked for." : ""}
              </p>
              <ErrorBox error={error} />
            </>
          )}
          <p className="small">No AI is used, and what you write here isn't saved: copy it before you leave the page.</p>
        </div>
      </details>
    </section>
  );
}

function DebriefForm({ v, who, saved }: { v: InterviewView; who: Who; saved: () => void }) {
  const [f, setF] = useState({ asked: "", claims: "", promised: "", cared: "", with: v.stage.with ?? "", went: "" });
  const [told, setTold] = useState<string[]>([]);
  const [on, setOn] = useState(v.stage.on && v.stage.on.slice(0, 10) <= todayIs() ? v.stage.on.slice(0, 10) : todayIs());
  const [heardBy, setHeardBy] = useState("");
  const a = useAction();
  const area = (key: "went" | "asked" | "claims" | "promised" | "cared", label: string, rows = 2, hint?: string): ReactNode => (
    <>
      <label htmlFor={`deb-${key}`}>{label}</label>
      <textarea id={`deb-${key}`} rows={rows} value={f[key]} maxLength={key === "went" ? 2000 : 4000} aria-describedby={hint ? `deb-${key}-hint` : undefined} onChange={(e) => setF({ ...f, [key]: e.target.value })} />
      {hint && (
        <p className="small" id={`deb-${key}-hint`}>
          {hint}
        </p>
      )}
    </>
  );
  return (
    <form
      className="card"
      onSubmit={(e) => {
        e.preventDefault();
        void a.run(() => post<object>(`/api/interviews/${v.role.roleId}/${v.stage.id}/debrief`, { person: who.person, search: who.search, seen: v.seen, debrief: { ...f, told }, ...(v.stage.doneAt ? {} : { on, ...(heardBy ? { heardBy } : {}) }) })).then((r) => r && saved());
      }}
    >
      <p>While it's fresh, note what you remember. Fill in what's useful and skip the rest. It shapes your next brief here and your thank-you.</p>
      {!v.stage.doneAt && (
        <div className="fields">
          <When id="deb-on" label="Which day was it?" value={on} set={setOn} />
          <Day id="deb-heard" label="When did they say you'd hear? (if they did)" value={heardBy} set={setHeardBy} />
        </div>
      )}
      {area("went", "How did it go?", 3)}
      {area("asked", "What did they ask?", 3, "One to a line, as you remember them.")}
      {v.stories.length > 0 && (
        <fieldset>
          <legend>Which of your stories did you tell?</legend>
          {v.stories.map((s) => (
            <div key={s.id}>
              <div className="inline-check">
              <input type="checkbox" id={`deb-told-${s.id}`} checked={told.includes(s.id)} onChange={(e) => setTold(e.target.checked ? [...told, s.id] : told.filter((x) => x !== s.id))} />
              <label htmlFor={`deb-told-${s.id}`}>{s.title}</label>
              </div>
            </div>
          ))}
        </fieldset>
      )}
      <details>
        <summary>More to remember</summary>
        {area("cared", "What did they seem to care about?", 2, "One to a line.")}
        {area("claims", "Did you say anything about yourself to stay consistent with?", 2, "One to a line, like “I can start in March”.")}
        {area("promised", "Did you promise to send or do anything?", 2, "One to a line.")}
        <label htmlFor="deb-with">Who was it with?</label>
        <input type="text" id="deb-with" value={f.with} maxLength={300} onChange={(e) => setF({ ...f, with: e.target.value })} />
      </details>
      <ErrorBox error={a.error} />
      <div className="actions">
        <button type="submit" disabled={a.busy}>
          Save what I remember
        </button>
      </div>
    </form>
  );
}

function DebriefCard({ d, v }: { d: Debrief; v: InterviewView }) {
  const list = (title: string, xs?: string[]) =>
    xs?.length ? (
      <>
        <h3>{title}</h3>
        <ul>
          {xs.map((x, i) => (
            <li key={i}>{x}</li>
          ))}
        </ul>
      </>
    ) : null;
  return (
    <div className="card">
      <p className="small">Noted {day(d.at)}</p>
      {(d.went || d.note) && <p className="as-written">{[d.went, d.note].filter(Boolean).join("\n")}</p>}
      {list("They asked", d.asked)}
      {list("You told", d.told?.map((id) => v.stories.find((s) => s.id === id)?.title ?? "A story you've since deleted"))}
      {list("They cared about", d.cared)}
      {list("You said", d.claims)}
      {list("You promised", d.promised)}
      {d.with && <p className="small">With {d.with}</p>}
    </div>
  );
}

/** One stage: getting ready for it, or looking back on it once it's been. */
export function Interview({ who, id, stage }: { who: Who; id: string; stage: string }) {
  const at = `/api/interviews/${id}/${stage}`;
  const { data: v, error, reload } = useLoad(() => (who.search ? get<InterviewView>(at, { person: who.person, search: who.search }) : Promise.resolve(undefined)), [who.person, who.search, at]);
  const [again, setAgain] = useState(false);
  const [more, setMore] = useState(false);
  const adjust = useAction();
  const t = useTask((x) => {
    if (x.status === "done") setAgain(false);
    reload();
  });
  const finding = useTask((x) => {
    if (x.status === "done") location.hash = "#/interviews/stories";
  });
  if (!who.search) return <NoSearch title="Interview" />;
  if (error) return <ErrorBox error={error} />;
  if (!v) return <Loading />;
  const s = v.stage;
  const writeBrief = (f: Record<string, string>) => t.start(() => post<{ task: string }>(`${at}/brief`, { person: who.person, search: who.search, base: v.brief?.saved ?? null, ...f }));
  const ready = !s.doneAt && !v.ended;
  const back = (
    <section className="section" key="back">
      <h2>What you remember</h2>
      {v.debriefs.map((d, i) => (
        <DebriefCard key={i} d={d} v={v} />
      ))}
      {v.debriefs.length === 0 || more ? (
        <DebriefForm
          key={v.seen}
          v={v}
          who={who}
          saved={() => {
            setMore(false);
            reload();
          }}
        />
      ) : (
        <div className="actions">
          {!v.ended && (
            <a className="btn" href={`#/applications/${v.role.roleId}/note/thanks/${s.id}`}>
              Draft a thank-you
            </a>
          )}
          <button type="button" className="secondary" onClick={() => setMore(true)}>
            Add something else
          </button>
        </div>
      )}
    </section>
  );
  return (
    <>
      <a className="crumb" href="#/interviews">
        ‹ Interviews
      </a>
      <Title>{s.name}</Title>
      <p className="lead">
        <a href={`#/applications/${v.role.roleId}`}>
          {v.role.title} at {v.role.company}
        </a>
      </p>
      <p>
        <Tag kind={s.doneAt ? "neutral" : "info"}>{STATUS[s.status]}</Tag> {[s.doneAt ? `It was on ${day(s.doneAt)}` : s.on ? day(s.on) : "", s.format, s.with && `with ${s.with}`].filter(Boolean).join(" · ")}
      </p>
      {s.note && <p className="small">{s.note}</p>}
      {v.over && (s.doneAt || !v.ended) && back}
      {(ready || v.brief) && (
        <section className="section">
          <h2>Your brief</h2>
          {v.aiPolicy.length > 0 && (
            <Notice kind="warning">
              <p>Their ad says something about using AI. Read it, and follow it:</p>
              <ul>
                {v.aiPolicy.map((p) => (
                  <li key={p}>“{p}”</li>
                ))}
              </ul>
            </Notice>
          )}
          {ready && s.type === "assessment" && (
            <Notice kind="warning">
              <p>For a task or test, check their rules on AI first. This can help you get ready, but the work has to be yours unless they say otherwise.</p>
            </Notice>
          )}
          {v.brief && <BriefCard v={v} b={v.brief} />}
          {ready && (!v.brief || again) && !t.busy && <BriefForm v={v} start={writeBrief} busy={t.busy} {...(v.brief ? { close: () => setAgain(false) } : {})} />}
          <ErrorBox error={t.error} />
          {isStale(t.error) && (
            <button type="button" className="secondary" onClick={reload}>
              Reload
            </button>
          )}
          {t.view}
          {ready && v.brief && !again && !t.busy && (
            <div className="actions">
              <button type="button" className="quiet" onClick={() => setAgain(true)}>
                Write it again…
              </button>
            </div>
          )}
        </section>
      )}
      {(ready || v.practice.sessions > 0) && (
        <section className="section">
          <h2>Practise</h2>
          <div className="card">
            <p>{v.practice.live ? "You have a practice interview under way. It's waiting where you left it." : ready ? "Four to six questions for this stage, one at a time, with feedback at the end." : "Your practice for this stage, with its feedback."}</p>
            <div className="actions">
              <a className="btn secondary" href={`#/interviews/${v.role.roleId}/${s.id}/practice`}>
                {v.practice.live ? "Carry on" : v.practice.sessions ? (ready ? "See your feedback, or practise again" : "See your feedback") : "Practise for it"}
              </a>
            </div>
          </div>
        </section>
      )}
      {ready && (
        <>
          <Coverage v={v} busy={finding.busy} find={(requirement) => finding.start(() => post<{ task: string }>("/api/stories/write", { person: who.person, search: who.search, role: v.role.roleId, requirement }))} />
          <ErrorBox error={finding.error} />
          {finding.view}
          <Adjustments
            v={v}
            busy={adjust.busy}
            error={adjust.error}
            sent={async () => {
              const r = await adjust.run(() => post<object>(`/api/applications/${v.role.roleId}/track`, { person: who.person, search: who.search, seen: v.seen, event: { kind: "note-sent", note: "adjustments", stage: s.id } }));
              if (r) reload();
              return !!r;
            }}
          />
          {!v.over && s.status === "booked" && s.on && (
            <p className="small">
              Has it been already, or has the day moved? <a href={`#/applications/${v.role.roleId}`}>Change its day</a> first, then note what you remember here.
            </p>
          )}
          {!v.over && !(s.status === "booked" && s.on) && (
            <section className="section">
              <details>
                <summary>It's happened already</summary>
                {back}
              </details>
            </section>
          )}
        </>
      )}
    </>
  );
}
