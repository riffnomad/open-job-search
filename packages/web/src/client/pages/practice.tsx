/**
 * A practice interview: one question at a time, typed, with no hints while
 * it runs. Feedback comes at the end, answer by answer, each point beside
 * the person's own words, then one more go at the weakest answer. No scores.
 */
import { useEffect, useRef, useState } from "react";
import { get, post, type Task } from "../api.ts";
import type { Who } from "../main.tsx";
import { Confirm, ErrorBox, isStale, Loading, Notice, Tag, TaskView, Title, useAction, useLoad } from "../ui.tsx";
import { day, type StageStatus } from "../words.ts";
import { costLine } from "./draft.tsx";

type Level = "present" | "partial" | "missing" | "unclear";
interface Marked {
  answer: string;
  marks: { mark: string; level: Level; quote?: string }[];
  fixes: { text: string; quote: string }[];
  keep?: { text: string; quote: string };
  outline?: { text: string; story?: string };
}
interface SessionView {
  id: string;
  saved: string;
  questions: (Marked & { q: string; probes: { q: string; answer: string }[] })[];
  redo?: Marked & { of: number };
  weakest?: number;
  next: string[];
}
interface PracticeView {
  role: { roleId: number; title: string; company: string };
  stage: { id: string; name: string; status: StageStatus; type?: string };
  live: { rev: number; started: string; total: number; answered: number; next: "answer" | "follow-up" | "feedback" | "nothing"; question?: number; turns?: { q: string; answer?: string }[] } | null;
  working: string | null;
  sessions: SessionView[];
  stories: { id: string; title: string }[];
  factsRead: boolean;
  aiPolicy: string[];
  counts: { min: number; max: number; usual: number };
  cost?: number;
}

const LEVEL: Record<Level, { say: string; kind: "good" | "info" | "caution" | "neutral" }> = {
  present: { say: "There", kind: "good" },
  partial: { say: "Partly there", kind: "info" },
  missing: { say: "Missing", kind: "caution" },
  unclear: { say: "Couldn't tell", kind: "neutral" },
};
const upper = (s: string) => `${s[0]!.toUpperCase()}${s.slice(1)}`;

/** What they've typed and not sent, kept in this tab so a reload doesn't lose it. */
function useDraft(key: string): [string, (v: string) => void] {
  const [text, setText] = useState(() => sessionStorage.getItem(key) ?? "");
  return [
    text,
    (v) => {
      setText(v);
      if (v) sessionStorage.setItem(key, v);
      else sessionStorage.removeItem(key);
    },
  ];
}

function Feedback({ a, stories, name }: { a: Marked; stories: PracticeView["stories"]; name: string }) {
  return (
    <>
      {a.keep && (
        <>
          <p>
            <b>Keep doing</b>
          </p>
          <p>{a.keep.text}</p>
          <p className="small">You said: “{a.keep.quote}”</p>
        </>
      )}
      {a.fixes.length > 0 && (
        <>
          <p>
            <b>Change next time</b>
          </p>
          <ul>
            {a.fixes.map((f) => (
              <li key={f.text}>
                {f.text}
                <br />
                <span className="small">You said: “{f.quote}”</span>
              </li>
            ))}
          </ul>
        </>
      )}
      {a.outline && (
        <>
          <p>
            <b>A shape for it</b>
          </p>
          <p>{a.outline.text}</p>
          <p className="small">{a.outline.story ? `From your story “${stories.find((s) => s.id === a.outline!.story)?.title ?? a.outline.story}”.` : "From your profile."} Say it your own way.</p>
        </>
      )}
      <details>
        <summary>
          What was there, and what wasn't<span className="visually-hidden">: {name}</span>
        </summary>
        <ul className="lines">
          {a.marks.map((m) => (
            <li key={m.mark}>
              <div>
                <p>{upper(m.mark)}</p>
                {m.quote && <p className="small">“{m.quote}”</p>}
              </div>
              <Tag kind={LEVEL[m.level].kind}>{LEVEL[m.level].say}</Tag>
            </li>
          ))}
        </ul>
      </details>
    </>
  );
}

function Session({ s, v, busy, redo, forget }: { s: SessionView; v: PracticeView; busy: boolean; redo?: (text: string) => void; forget: () => void }) {
  const [text, setText] = useDraft(`ojs.practice.redo.${v.role.roleId}.${s.id}`);
  const again = s.weakest ? s.questions[s.weakest - 1] : undefined;
  return (
    <>
      {s.questions.map((q, i) => (
        <section className="card" key={i} aria-labelledby={`${s.id}-q${i}`}>
          <h3 id={`${s.id}-q${i}`}>
            {i + 1}. {q.q}
          </h3>
          <details>
            <summary>
              What you said<span className="visually-hidden">: question {i + 1}</span>
            </summary>
            <p className="as-written">{q.answer}</p>
            {q.probes.map((p) => (
              <div key={p.q}>
                <p>
            <b>{p.q}</b>
          </p>
                <p className="as-written">{p.answer}</p>
              </div>
            ))}
          </details>
          <Feedback a={q} stories={v.stories} name={`question ${i + 1}`} />
          {s.redo?.of === i + 1 && (
            <>
              <h4>Your second go</h4>
              <p className="as-written">{s.redo.answer}</p>
              <Feedback a={s.redo} stories={v.stories} name={`your second go at question ${i + 1}`} />
            </>
          )}
        </section>
      ))}
      {s.next.length > 0 && (
        <section className="card">
          <h3>For next time</h3>
          <ul>
            {s.next.map((n) => (
              <li key={n}>{n}</li>
            ))}
          </ul>
          <p className="small">Your next practice starts from these. A day or so between sessions helps it stick.</p>
        </section>
      )}
      {redo && again && (
        <form
          className="card"
          onSubmit={(e) => {
            e.preventDefault();
            redo(text);
          }}
        >
          <h3>One more go?</h3>
          <p>Question {s.weakest} has the most to gain. Try it once more with the feedback in mind.</p>
          <label htmlFor={`redo-${s.id}`}>{again.q}</label>
          <textarea id={`redo-${s.id}`} rows={7} value={text} maxLength={8000} onChange={(e) => setText(e.target.value)} />
          <div className="actions">
            <button type="submit" disabled={busy || !text.trim()}>
              Try it again
            </button>
          </div>
        </form>
      )}
      <div className="actions">
        <button type="button" className="quiet" disabled={busy} onClick={forget}>
          Delete this session<span className="visually-hidden"> from {day(s.saved)}</span>
        </button>
      </div>
      <p className="small">The AI can misjudge an answer. Where you disagree, trust what you know.</p>
    </>
  );
}

export function Practice({ who, id, stage }: { who: Who; id: string; stage: string }) {
  const at = `/api/interviews/${id}/${stage}/practice`;
  const { data: v, error, reload } = useLoad(() => (who.search ? get<PracticeView>(at, { person: who.person, search: who.search }) : Promise.resolve(undefined)), [who.person, who.search, at]);
  const [task, setTask] = useState<string>();
  const [ended, setEnded] = useState<string>();
  const [count, setCount] = useState(5);
  const [style, setStyle] = useState("neutral");
  const [text, setText] = useDraft(`ojs.practice.${who.person}.${who.search}.${id}.${stage}`);
  const [ask, setAsk] = useState<{ drop: true } | { forget: string }>();
  const a = useAction();
  const box = useRef<HTMLTextAreaElement>(null);
  const rev = v?.live?.next === "answer" ? v.live.rev : undefined;
  // A new question: straight to the answer box, unless it's the page opening.
  const first = useRef(true);
  useEffect(() => {
    if (rev === undefined) return;
    if (!first.current) box.current?.focus();
    first.current = false;
  }, [rev]);

  if (!who.search)
    return (
      <>
        <Title>Practise</Title>
        <p>
          Interviews belong to a search. <a href="#/searches/new">Start a search</a> first.
        </p>
      </>
    );
  if (error) return <ErrorBox error={error} />;
  if (!v) return <Loading />;

  const live = v.live;
  const running = task ?? v.working ?? undefined;
  const busy = a.busy || !!running;
  const send = (what: string, extra: object = {}, then?: () => void) => {
    setEnded(undefined);
    void a.run(() => post<{ task?: string }>(`${at}/${what}`, { person: who.person, search: who.search, ...(live ? { rev: live.rev } : {}), ...extra })).then((r) => {
      if (!r) return;
      then?.();
      if (r.task) setTask(r.task);
      reload();
    });
  };
  const onEnd = (t: Task) => {
    setTask(undefined);
    if (t.status !== "done") setEnded(t.status === "stopped" ? "Stopped. Your answers are kept." : `It didn't finish: ${t.error ?? "something went wrong"}. Your answers are kept.`);
    else if (t.kind === "practice-redo") sessionStorage.removeItem(`ojs.practice.redo.${id}.${(t.result as { session: string }).session}`);
    reload();
  };
  const canStart = v.stage.status === "planned" || v.stage.status === "booked";
  const [latest, ...older] = v.sessions;
  const session = (s: SessionView, redo: boolean) => <Session key={s.id} s={s} v={v} busy={busy} {...(redo ? { redo: (text: string) => send("redo", { session: s.id, text }) } : {})} forget={() => setAsk({ forget: s.id })} />;

  return (
    <>
      <a className="crumb" href={`#/interviews/${id}/${stage}`}>
        ‹ {v.stage.name}
      </a>
      <Title>Practise</Title>
      <p className="lead">
        {v.stage.name}: {v.role.title} at {v.role.company}
      </p>

      {live && (
        <section className="section talk" aria-label="Your practice interview">
          {live.question !== undefined && (
            <p className="small">
              Question {live.question} of {live.total}
            </p>
          )}
          {live.turns && (
            <ol className="chat" aria-label="This question so far">
              {live.turns.flatMap((t, i) => [
                <li key={`q${i}`} className="ai">
                  <span className="visually-hidden">The interviewer: </span>
                  <p>{t.q}</p>
                </li>,
                ...(t.answer
                  ? [
                      <li key={`a${i}`} className="you">
                        <span className="visually-hidden">You: </span>
                        <p className="as-written">{t.answer}</p>
                      </li>,
                    ]
                  : []),
              ])}
            </ol>
          )}
          {!running && live.next === "answer" && (
            <form
              className="answer"
              onSubmit={(e) => {
                e.preventDefault();
                send("answer", { text }, () => setText(""));
              }}
            >
              <label htmlFor="practice-answer">Your answer</label>
              <textarea id="practice-answer" ref={box} rows={8} value={text} maxLength={8000} aria-describedby="practice-hint" onChange={(e) => setText(e.target.value)} />
              <p className="small" id="practice-hint">
                Say it out loud first, then type it as you'd say it. Two minutes of talking is about 260 words. Spelling doesn't matter.
              </p>
              <div className="actions">
                <button type="submit" disabled={busy || !text.trim()}>
                  Answer
                </button>
                <button type="button" className="secondary" disabled={busy} onClick={() => send("skip", {}, () => setText(""))}>
                  {live.turns!.length > 1 ? "Move on" : "Skip this one"}
                </button>
              </div>
            </form>
          )}
          {!running && live.next === "follow-up" && (
            <div className="actions">
              <button type="button" disabled={busy} onClick={() => send("carry-on")}>
                Carry on
              </button>
              <button type="button" className="secondary" disabled={busy} onClick={() => send("skip")}>
                Next question
              </button>
            </div>
          )}
          {!running && live.next === "feedback" && (
            <div className="card">
              <p>That's the last question. Well done for getting through it.</p>
              <div className="actions">
                <button type="button" disabled={busy} onClick={() => send("finish")}>
                  See your feedback
                </button>
              </div>
            </div>
          )}
          {!running && live.next === "nothing" && <p>You skipped every question, so there's nothing to give feedback on.</p>}
        </section>
      )}

      {running && <TaskView key={running} id={running} onEnd={onEnd} hint="You can leave this page: it carries on." />}
      {ended && !running && (
        <Notice kind="warning">
          <p role="status">{ended}</p>
        </Notice>
      )}
      <ErrorBox error={a.error} />
      {isStale(a.error) && (
        <button
          type="button"
          className="secondary"
          onClick={() => {
            a.clear();
            reload();
          }}
        >
          Reload
        </button>
      )}

      {live && !running && (
        <div className="actions">
          {live.next !== "feedback" && live.answered > 0 && (
            <button type="button" className="quiet" disabled={busy} onClick={() => send("finish")}>
              Finish here and get feedback
            </button>
          )}
          <button type="button" className="quiet" disabled={busy} onClick={() => setAsk({ drop: true })}>
            Stop without feedback
          </button>
        </div>
      )}
      {live && <p className="small">Your answers are kept as you go, so you can leave and come back.</p>}

      {!live && latest && (
        <section className="section">
          <h2>Feedback, {day(latest.saved)}</h2>
          {session(latest, canStart)}
        </section>
      )}

      {!live && !running && canStart && (
        <section className="section">
          <h2>{latest ? "Practise again" : "Start"}</h2>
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
          <form
            className="card"
            onSubmit={(e) => {
              e.preventDefault();
              send("start", { count, style });
            }}
          >
            <p>The AI plays the interviewer: one question at a time, with a follow-up or two. There are no hints while it runs. Feedback comes at the end, on your answers and with no score.</p>
            {!v.factsRead && (
              <p className="small">
                Your AI hasn't read this job's ad closely yet, so the questions will be more general. <a href={`#/jobs/${v.role.roleId}`}>Open the job</a>
              </p>
            )}
            <div className="fields">
              <div className="field">
                <label htmlFor="practice-count">How many questions?</label>
                <select id="practice-count" value={count} onChange={(e) => setCount(Number(e.target.value))}>
                  {Array.from({ length: v.counts.max - v.counts.min + 1 }, (_, i) => v.counts.min + i).map((n) => (
                    <option key={n} value={n}>
                      {n}
                    </option>
                  ))}
                </select>
              </div>
              <div className="field">
                <label htmlFor="practice-style">What should the interviewer be like?</label>
                <select id="practice-style" value={style} onChange={(e) => setStyle(e.target.value)}>
                  <option value="neutral">Businesslike</option>
                  <option value="friendly">Friendly</option>
                  <option value="tough">Tough</option>
                </select>
              </div>
            </div>
            <p className="small">
              About ten short AI calls. {costLine(v.cost)} Your answers go to your AI, with the ad, your profile's experience and your stories. Names recorded on this application, written with a capital letter, are swapped out first. It's all kept on this computer, and you can delete it.
            </p>
            <div className="actions">
              <button type="submit" disabled={busy}>
                Start
              </button>
            </div>
          </form>
        </section>
      )}

      {!live && older.length > 0 && (
        <section className="section">
          <h2>Earlier practice</h2>
          {older.map((s) => (
            <details key={s.id}>
              <summary>{upper(day(s.saved))}</summary>
              {session(s, false)}
            </details>
          ))}
        </section>
      )}
      {!live && !latest && !canStart && <p>You didn't practise for this one.</p>}

      <Confirm
        open={ask !== undefined}
        title={ask && "forget" in ask ? "Delete this session?" : "Stop without feedback?"}
        confirm={ask && "forget" in ask ? "Delete it" : "Stop and delete"}
        busy={a.busy}
        error={a.error}
        onCancel={() => {
          a.clear();
          setAsk(undefined);
        }}
        onConfirm={() =>
          ask &&
          ("forget" in ask
            ? send("forget", { session: ask.forget }, () => setAsk(undefined))
            : send("drop", {}, () => {
                setText("");
                setAsk(undefined);
              }))
        }
      >
        <p>{ask && "forget" in ask ? "Your answers and the feedback go for good." : "Your answers in this practice go for good."} This can't be undone.</p>
      </Confirm>
    </>
  );
}
