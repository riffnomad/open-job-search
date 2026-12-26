/** Screen 1 (whose search this is) and screen 2 (the steps, each with its next action). */
import { useState } from "react";
import { get, post, type Flow, type FlowStep, type Person, type Task } from "../api.ts";
import type { Who } from "../main.tsx";
import { ago, dueSays, groupTasks, suggestionSays, toYou } from "../words.ts";
import { Confirm, ErrorBox, Loading, Notice, Tag, Title, useAction, useLoad } from "../ui.tsx";
import { MessagesDue } from "./messages.tsx";

export function Start({ people, who, choose, reload }: { people: Person[]; who?: Who; choose: (w: Who) => void; reload: () => Promise<void> }) {
  const [picked, setPicked] = useState(who?.person ?? "");
  const [name, setName] = useState("");
  const add = useAction();
  const pick = (id: string) => {
    const p = people.find((x) => x.id === id);
    if (p) choose({ person: p.id, ...(p.searches[0] ? { search: p.searches[0].id } : {}) });
  };

  return (
    <>
      <Title>Whose job search is this?</Title>
      <p className="lead">One workspace can hold several people's searches. Choosing here only changes this page: your agent in the terminal keeps working on whoever it was.</p>
      {people.length > 0 && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            pick(picked);
          }}
        >
          <fieldset>
            <legend>Choose someone</legend>
            {people.map((p) => (
              <div className="choice" key={p.id}>
                <input type="radio" id={`p-${p.id}`} name="person" value={p.id} checked={picked === p.id} onChange={() => setPicked(p.id)} />
                <label htmlFor={`p-${p.id}`}>
                  {p.name}
                  {p.searches.length > 0 && <span className="hint">Searches: {p.searches.map((s) => s.name).join(", ")}</span>}
                  {p.inTerminal && <span className="hint">Your agent is working on them now.</span>}
                </label>
              </div>
            ))}
          </fieldset>
          <button type="submit" disabled={!picked}>
            Continue
          </button>
        </form>
      )}
      <form
        className="card spaced"
        onSubmit={async (e) => {
          e.preventDefault();
          const r = await add.run(() => post<{ person: { id: string } }>("/api/people", { name }));
          if (r) {
            await reload();
            choose({ person: r.person.id });
          }
        }}
      >
        <h2>{people.length ? "Someone new" : "Let's start with you"}</h2>
        <ErrorBox error={add.error} />
        <label htmlFor="new-name">Their name, as they'd like it written</label>
        <input id="new-name" type="text" autoComplete="name" value={name} onChange={(e) => setName(e.target.value)} required maxLength={80} />
        <div className="actions">
          <button type="submit" disabled={add.busy || !name.trim()}>
            Add them
          </button>
        </div>
      </form>
    </>
  );
}

/** Where each step is done from: steps 1 to 4 on these pages; the rest are coming. */
function StepAction({ step, hasSearch }: { step: FlowStep; hasSearch: boolean }) {
  if (step.id === "experience")
    return (
      <>
        <a className="btn" href="#/profile">
          See and edit your profile
        </a>
        <a className="btn secondary" href="#/import">
          Add your CV
        </a>
        <a className="btn secondary" href="#/dig">
          Dig into a role
        </a>
      </>
    );
  if (step.id === "past-lives")
    return (
      <>
        <a className="btn" href="#/profile/new-earlier-job">
          Add an earlier job
        </a>
        <a className="btn secondary" href="#/dig">
          Dig into one
        </a>
      </>
    );
  if (step.id === "targets")
    return (
      <a className="btn" href={hasSearch ? "#/search" : "#/searches/new"}>
        {hasSearch ? "See your search" : "Choose roles to aim for"}
      </a>
    );
  if (step.id === "preferences")
    return (
      <>
        <a className="btn" href="#/search/wants">
          Talk about what you want
        </a>
        <a className="btn secondary" href="#/wants">
          What you usually want
        </a>
      </>
    );
  if (step.id === "jobs")
    return (
      <a className="btn" href="#/jobs">
        {hasSearch ? "See the jobs" : "Start a search first"}
      </a>
    );
  if (step.id === "warm-paths")
    return (
      <>
        <a className="btn" href="#/ways-in">
          Find a way in
        </a>
        <a className="btn secondary" href="#/contacts">
          See your contacts
        </a>
      </>
    );
  if (step.id === "applications")
    return (
      <a className="btn" href="#/applications">
        See your applications
      </a>
    );
  if (step.id === "tracking")
    return (
      <>
        <a className="btn" href="#/follow-ups">
          See your follow-ups
        </a>
        <a className="btn secondary" href="#/applications">
          Record what's happened
        </a>
      </>
    );
  return null;
}

/** Steps done on these pages; the rest still say to use the agent. */
const ON_THE_PAGE = new Set(["experience", "past-lives", "targets", "preferences", "jobs", "warm-paths", "applications", "tracking"]);

const STATE_TAG = {
  done: <Tag kind="good">Done</Tag>,
  current: <Tag kind="info">You are here</Tag>,
  locked: <Tag>Not yet</Tag>,
};

/** Tells the sidebar the steps changed, so its progress follows. */
export const FLOW_CHANGED = "ojs:flow-changed";

/** The banner: the step you're on, what's there, and what to do next. */
function NextStep({ step, total, who, onChange }: { step: FlowStep; total: number; who: Who; onChange: (f: Flow) => void }) {
  const act = useAction();
  // What's due has its own place above, and the ways in have their own page, each with what to do next.
  const suggestions = step.id === "tracking" || step.id === "warm-paths" ? [] : step.suggestions.flatMap((s) => suggestionSays(s) ?? []);
  return (
    <section className="hero" aria-labelledby="next-h">
      <span className="kicker">
        Next step · Step {step.n} of {total}
      </span>
      <h2 id="next-h">{step.title}</h2>
      <p>{step.about}</p>
      {(step.progress.length > 0 || suggestions.length > 0) && (
        <ul className="checks">
          {step.progress.map((p, i) => (
            <li key={i}>
              <span className="mark-ok" aria-hidden="true">
                ✓
              </span>
              {toYou(p)}
            </li>
          ))}
          {suggestions.map((s, i) => (
            <li key={`s${i}`}>
              <span className="mark-todo" aria-hidden="true">
                ○
              </span>
              <span>
                <span className="visually-hidden">You could still add: </span>
                {s.startsWith("Confirm or reject") ? <a href="#/profile">{s}</a> : s.startsWith("Dig into") ? <a href={`#/dig${s.match(/\(([^()]+\.md)\)$/)?.[1] ? `/${s.match(/\(([^()]+\.md)\)$/)![1]}` : ""}`}>{s.replace(/ \([^()]+\.md\)$/, "")}</a> : s}
              </span>
            </li>
          ))}
        </ul>
      )}
      {!ON_THE_PAGE.has(step.id) && <p className="step-note">For now, do this step with your agent: open it in this folder and say “let's carry on”. It's coming to this page.</p>}
      {step.blockers.length > 0 && <p className="step-note">Before this step is done: {toYou(step.blockers.join(" "))}</p>}
      <ErrorBox error={act.error} />
      <div className="actions">
        <StepAction step={step} hasSearch={Boolean(who.search)} />
        {!step.blockers.length && (
          <button type="button" className="quiet" disabled={act.busy} onClick={() => act.run(() => post<Flow>("/api/flow/done", { ...who, step: step.id }).then(onChange))}>
            I'm happy with this step
          </button>
        )}
      </div>
    </section>
  );
}

/** One step in the list: its number, title, a line about it, and where it stands. */
function StepRow({ step, who, onChange }: { step: FlowStep; who: Who; onChange: (f: Flow) => void }) {
  const act = useAction();
  const [confirmReopen, setConfirmReopen] = useState(false);
  const line = step.state === "done" && step.progress.length ? toYou(step.progress.join(" · ")) : step.about;
  return (
    <li className={step.state} aria-current={step.state === "current" ? "step" : undefined}>
      <span className="num" aria-hidden="true">
        {step.state === "done" ? "✓" : step.n}
      </span>
      <div>
        <h3>
          <span className="visually-hidden">Step {step.n}: </span>
          {step.title}
        </h3>
        <span className="d">{line}</span>
      </div>
      <div className="row-end">
        {step.state === "done" && (
          <button type="button" className="link" onClick={() => setConfirmReopen(true)}>
            Go back<span className="visually-hidden"> to step {step.n}</span>
          </button>
        )}
        {STATE_TAG[step.state]}
      </div>
      <Confirm
        open={confirmReopen}
        title={`Go back to step ${step.n}?`}
        confirm={`Go back to step ${step.n}`}
        busy={act.busy}
        error={act.error}
        onCancel={() => setConfirmReopen(false)}
        onConfirm={() =>
          act.run(() =>
            post<Flow>("/api/flow/reopen", { ...who, step: step.id }).then((f) => {
              setConfirmReopen(false);
              onChange(f);
            }),
          )
        }
      >
        <p>This marks step {step.n} and every step after it as not done. Nothing in your profile changes.</p>
      </Confirm>
    </li>
  );
}

const STATUS: Record<Task["status"], string> = { running: "Running", done: "Finished", failed: "Didn't work", stopped: "Stopped" };

type DueItem = NonNullable<Flow["due"]>[number];

/** What's due in every search, not just the one the sidebar is on: the current one's from its flow, the others' fetched here. */
function useDueEverywhere(who: Who, person: Person, mine: DueItem[] | undefined) {
  const others = person.searches.filter((s) => s.id !== who.search);
  const rest = useLoad(
    () => Promise.all(others.map((s) => get<Flow>("/api/flow", { person: who.person, search: s.id }).then((f) => ({ search: s, due: f.due ?? [] })))),
    [who.person, who.search, others.map((s) => s.id).join(",")],
  );
  const here = person.searches.find((s) => s.id === who.search);
  const all: { search?: { id: string; name: string }; item: DueItem }[] = [
    ...(mine ?? []).map((item) => ({ search: here, item })),
    ...(rest.data ?? []).flatMap((r) => r.due.map((item) => ({ search: r.search, item }))),
  ];
  return all;
}

export function Home({ who, person, choose }: { who: Who; person: Person; choose: (w: Who) => void }) {
  const flow = useLoad(() => get<Flow>("/api/flow", { person: who.person, search: who.search }), [who.person, who.search]);
  const tasks = useLoad(() => get<{ tasks: Task[] }>("/api/tasks", { person: who.person }), [who.person]);
  const [fresh, setFresh] = useState<Flow>();
  const f = fresh && fresh.steps ? fresh : flow.data;
  const done = f?.steps.filter((s) => s.state === "done").length ?? 0;
  const current = f?.steps.find((s) => s.state === "current");
  const due = useDueEverywhere(who, person, f?.due);
  const several = person.searches.length > 1;
  const here = person.searches.find((s) => s.id === who.search);
  const changed = (next: Flow) => {
    setFresh(next);
    dispatchEvent(new Event(FLOW_CHANGED));
  };

  return (
    <>
      <Title>What needs you now</Title>
      <p className="lead">{person.name}'s job search, one step at a time, each finished before the next. You decide when a step is done: the more you add, the better the roles we can find you.</p>
      <ErrorBox error={flow.error} />
      {!f && !flow.error && <Loading />}
      {f && (
        <div className="home">
          {due.length > 0 && (
            <Notice kind="warning">
              <h2>Due today</h2>
              <ul className="due">
                {due.map(({ search, item: d }, i) => (
                  <li key={i}>
                    {several && search && <Tag>{search.name}</Tag>} {search?.id === who.search ? <a href={`#/applications/${d.roleId}`}>{`${d.title} at ${d.company}`}</a> : `${d.title} at ${d.company}`}: {dueSays(d)}
                    {several && search && search.id !== who.search && (
                      <>
                        {" "}
                        <button type="button" className="link" onClick={() => choose({ person: who.person, search: search.id })}>
                          Open this search<span className="visually-hidden">: {search.name}</span>
                        </button>
                      </>
                    )}
                  </li>
                ))}
              </ul>
              {(f.due?.length ?? 0) > 0 && (
                <p>
                  <a href="#/follow-ups">See your follow-ups</a>
                </p>
              )}
            </Notice>
          )}
          {who.search && <MessagesDue who={who} />}
          {current && <NextStep step={current} total={f.steps.length} who={who} onChange={changed} />}
          {f.complete && <Notice kind="success">Every step so far is done.</Notice>}
          <div className="grid">
            <section className="card flush" aria-labelledby="steps-h">
              <div className="card-h">
                <h2 id="steps-h">All steps</h2>
                <span>
                  {done} of {f.steps.length} done
                </span>
              </div>
              <ol className="rows">
                {f.steps.map((s) => (
                  <StepRow key={s.id} step={s} who={who} onChange={changed} />
                ))}
              </ol>
              {!who.search && <p className="card-foot">Steps 4 to 8 are done for each search; searches are set up in step 3.</p>}
              {several && here && <p className="card-foot">Steps 4 to 8 here are for “{here.name}”. Switch search in the sidebar to see another's.</p>}
            </section>
            <aside className="card flush" aria-labelledby="ai-h">
              <div className="card-h">
                <h2 id="ai-h">Recent AI work</h2>
              </div>
              {tasks.data && tasks.data.tasks.length > 0 ? (
                <ul className="tasks">
                  {groupTasks(tasks.data.tasks).slice(0, 5).map(({ title, task: t, times }) => (
                    <li key={t.id}>
                      <span className={`dot ${t.status}`} aria-hidden="true" />
                      <div>
                        {t.kind === "import-cv" ? <a href={`#/import/${t.id}`}>{title}</a> : title}
                        <small>
                          {STATUS[t.status]}
                          {t.status !== "running" && ` ${ago(t.endedAt ?? t.startedAt)}`}
                          {times > 1 && ` · ${times} times lately`}
                        </small>
                      </div>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="card-b small">Nothing yet. When the AI reads a CV or digs into a role, it shows here.</p>
              )}
              <p className="card-foot">Prefer the terminal? Open your agent in this folder and say “let's carry on”. This page follows along.</p>
            </aside>
          </div>
        </div>
      )}
    </>
  );
}
