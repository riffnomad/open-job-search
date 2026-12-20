/**
 * Step 7: applying to a job. The list, and one application, which starts from
 * what its form asks: what's ready, what only the person can answer, and what
 * there is to write. Each line the AI writes sits beside the profile lines it
 * comes from, and nothing can be downloaded until every line passes. They
 * copy, download and send it themselves.
 */
import { useRef, useState, type ReactNode } from "react";
import { get, post, query, upload, type Task } from "../api.ts";
import type { Who } from "../main.tsx";
import { Confirm, ErrorBox, Loading, Notice, plural, Tag, TaskView, Title, useAction, useLoad, usageLine } from "../ui.tsx";
import { day as onDay, OUTCOME, type Outcome } from "../words.ts";
import { AddSent, Track, type TrackView, When } from "./tracking.tsx";

type Kind = "cv" | "letter" | "answers";

const NAME: Record<Kind, string> = { cv: "CV", letter: "Cover letter", answers: "Form answers" };
const THE: Record<Kind, string> = { cv: "the CV", letter: "the letter", answers: "the answers" };

interface ListView {
  applications: { roleId: number; title: string; company: string; closed: boolean; parts: { kind: Kind; ready: boolean }[]; state: TrackView["state"]; next?: { name: string; on?: string }; outcome?: Outcome; sent?: { at: string; how: string } }[];
  toStart: { roleId: number; title: string; company: string; closesAt?: string }[];
}

interface LineView {
  section: string;
  under?: string;
  text: string;
  limit?: number;
  own?: true;
  sources: { id: string; text: string | null; where?: string }[];
  problems: { what: string; says: string }[];
  notes: string[];
  state: "own" | "problem" | "unchecked" | "checked";
}

interface DraftView {
  version: number;
  ready: boolean;
  status: string;
  lines: LineView[];
  problems: string[];
  notes: string[];
  check: { lines: number; calls: number; canRun: boolean; cost?: number };
}

interface FormItem {
  question: { id: string; label: string; type: string; required?: boolean; options?: string[]; limit?: number; help?: string };
  group: "ready" | "you" | "write";
  draft?: Kind;
  answer?: string;
  note?: string;
  answered?: boolean;
}

interface Choices {
  lang: string;
  paper: "a4" | "letter";
  pages: 1 | 2;
  font: "sans" | "serif";
  accent: "navy" | "black";
  headline: "job" | "profile" | "off";
  show: Record<string, boolean | undefined>;
}

interface AppView {
  role: { roleId: number; title: string; company: string };
  closed: boolean;
  adUrl: string | null;
  aiPolicy: string[];
  factsRead: boolean;
  gaps: string[];
  choices: Choices;
  form: { from: string; whole: boolean; url?: string; letter: "required" | "optional" | "none"; items: FormItem[] } | null;
  formAsks: { step: string; ask: string }[];
  pay: { posted?: { min?: number; max?: number; currency: string; period: string }; search?: { min?: number; target?: number; ask?: number; currency?: string; period?: string } };
  drafts: Partial<Record<Kind, DraftView>>;
  writeCost: Partial<Record<Kind, number>>;
  state: TrackView["state"];
  sent: { at: string; how: string; ai: string; versions: Partial<Record<Kind, number>> }[];
}

const day = (iso: string) => new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" });
const cost = (usd: number) => (usd < 0.01 ? "under 1¢" : usd < 1 ? `about ${Math.round(usd * 100)}¢` : `about $${usd.toFixed(2)}`);
const costLine = (c: number | undefined) => (c === undefined ? "There's nothing yet to estimate the cost from." : `From what it has cost you lately, ${cost(c)}.`);

// ---- The list ----

export function Applications({ who }: { who: Who }) {
  const { data, error } = useLoad(() => (who.search ? get<ListView>("/api/applications", { person: who.person, search: who.search }) : Promise.resolve(undefined)), [who.person, who.search]);
  if (!who.search)
    return (
      <>
        <Title>Applications</Title>
        <p>
          Applications belong to a search. <a href="#/searches/new">Start a search</a> first.
        </p>
      </>
    );
  if (error) return <ErrorBox error={error} />;
  if (!data) return <Loading />;
  type App = ListView["applications"][number];
  const cards = (apps: App[]) => (
    <ul className="cards">
      {apps.map((a) => (
        <li className="card" key={a.roleId}>
          <h3>
            <a href={`#/applications/${a.roleId}`}>{a.title}</a>
          </h3>
          <p className="small">{a.company}</p>
          {a.next && (
            <p className="small">
              Next: {a.next.name}
              {a.next.on ? `, ${onDay(a.next.on)}` : ""}
            </p>
          )}
          <p className="buttons">
            {a.state === "ended" ? <Tag>{a.outcome ? OUTCOME[a.outcome] : "Ended"}</Tag> : a.state === "offer" ? <Tag kind="good">An offer</Tag> : a.state === "in-process" ? <Tag kind="info">Talking to you</Tag> : a.sent ? <Tag kind="good">Sent {day(a.sent.at)}</Tag> : a.closed ? <Tag kind="caution">The ad has closed</Tag> : null}
            {a.state === "drafting" && a.parts.map((p) => <Tag key={p.kind} kind={p.ready ? "good" : "info"}>{`${NAME[p.kind]}: ${p.ready ? "ready" : "in progress"}`}</Tag>)}
            {a.state === "drafting" && !a.parts.length && <Tag>Nothing written yet</Tag>}
          </p>
        </li>
      ))}
    </ul>
  );
  const list = (title: string, which: (a: App) => boolean) => {
    const apps = data.applications.filter(which);
    return apps.length ? (
      <section className="section">
        <h2>{title}</h2>
        {cards(apps)}
      </section>
    ) : null;
  };
  const over = data.applications.filter((a) => a.state === "ended");
  return (
    <>
      <Title>Applications</Title>
      <p className="lead">One for each job you apply to. It starts from what that job's form asks, and every line written for you is checked against your profile. You send it yourself.</p>
      {list("Sent", (a) => a.state !== "drafting" && a.state !== "ended")}
      {list("Started", (a) => a.state === "drafting")}
      <section className="section">
        <h2>Saved jobs to apply to</h2>
        {data.toStart.length ? (
          <ul className="cards">
            {data.toStart.map((j) => (
              <li className="card" key={j.roleId}>
                <h3>{j.title}</h3>
                <p className="small">
                  {j.company}
                  {j.closesAt ? ` · closes ${day(j.closesAt)}` : ""}
                </p>
                <div className="actions">
                  <a className="btn" href={`#/applications/${j.roleId}`} aria-label={`Start applying for ${j.title} at ${j.company}`}>
                    Start
                  </a>
                </div>
              </li>
            ))}
          </ul>
        ) : (
          <p>
            {data.applications.length ? "No other saved jobs." : "No saved jobs yet."} <a href="#/jobs">Look through your jobs</a> and save the ones you'd apply to.
          </p>
        )}
      </section>
      <section className="section">
        <AddSent who={who} />
        {over.length > 0 && (
          <details>
            <summary>Ended ({over.length})</summary>
            {cards(over)}
          </details>
        )}
      </section>
    </>
  );
}

// ---- Shared bits ----

/** Copies text, and says so to screen readers too. */
function Copy({ text, what }: { text: string | (() => Promise<string>); what: string }) {
  const [said, setSaid] = useState("");
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(typeof text === "string" ? text : await text());
      setSaid("Copied");
    } catch (e) {
      setSaid(e instanceof Error && typeof text !== "string" ? e.message : "Couldn't copy it: select the text instead");
    }
  };
  return (
    <>
      <button type="button" className="quiet" onClick={copy} aria-label={`Copy ${what}`}>
        Copy
      </button>
      <span className="small" aria-live="polite">
        {said}
      </span>
    </>
  );
}

/** Starts a task and follows it here, then says how it ended. */
function useTask(onDone: (t: Task) => void): { error: unknown; busy: boolean; start: (f: () => Promise<{ task: string }>) => void; view: ReactNode } {
  const [task, setTask] = useState<string>();
  const [ended, setEnded] = useState<Task>();
  const a = useAction();
  const view =
    task && !ended ? (
      <TaskView
        id={task}
        hint="You can leave this page: it carries on."
        onEnd={(t) => {
          setEnded(t);
          setTask(undefined);
          onDone(t);
        }}
      />
    ) : ended ? (
      ended.status === "done" ? (
        usageLine(ended) ? (
          <p className="small" role="status">
            {usageLine(ended)}
          </p>
        ) : null
      ) : (
        <Notice kind="warning">
          <p role="status">{ended.status === "stopped" ? "Stopped. Anything finished before that is kept." : `It didn't finish: ${ended.error ?? "something went wrong"}`}</p>
          {usageLine(ended) && <p className="small">{usageLine(ended)}</p>}
        </Notice>
      )
    ) : null;
  return {
    error: a.error,
    busy: a.busy || !!task,
    start: (f) =>
      void a.run(f).then((r) => {
        if (!r) return;
        setEnded(undefined);
        setTask(r.task);
      }),
    view,
  };
}

interface Ctx {
  who: Who;
  app: AppView;
  reload: () => void;
}

const send = <T,>(c: Ctx, action: string, body: Record<string, unknown> = {}) => post<T>(`/api/applications/${c.app.role.roleId}/${action}`, { person: c.who.person, search: c.who.search, ...body });

// ---- What the form asks ----

function FormRow({ c, item }: { c: Ctx; item: FormItem }) {
  const q = item.question;
  const pay = c.app.pay;
  const aboutPay = item.group === "you" && /negotiable|about pay/.test(item.note ?? "");
  return (
    <li>
      <div>
        <p>
          <b>{q.label}</b> {q.required && <span className="small">(required)</span>}
        </p>
        {item.answer && <p>{item.group === "ready" ? item.answer : `Your profile says: ${item.answer}`}</p>}
        {item.draft && <p className="small">{item.draft === "cv" ? "Your CV, below" : item.draft === "letter" ? "A cover letter, below" : item.answered ? "Answered below" : "To write, below"}</p>}
        {item.note && <p className="small">{item.note[0]!.toUpperCase() + item.note.slice(1)}.</p>}
        {aboutPay && pay.search && (
          <p className="small">
            Your own numbers for this search: {[pay.search.min && `at least ${pay.search.min.toLocaleString("en-GB")}`, pay.search.target && `aiming for ${pay.search.target.toLocaleString("en-GB")}`, pay.search.ask && `opening ask ${pay.search.ask.toLocaleString("en-GB")}`].filter(Boolean).join(", ") || "none set"} {pay.search.currency ?? ""}.
          </p>
        )}
        {q.options && q.options.length > 0 && <p className="small">Choices: {q.options.slice(0, 12).join(" / ")}{q.options.length > 12 ? ` and ${q.options.length - 12} more` : ""}</p>}
      </div>
      {item.group === "ready" && item.answer && (
        <div className="buttons">
          <Copy text={item.answer} what={`your answer to ${q.label}`} />
        </div>
      )}
    </li>
  );
}

function GiveForm({ c, start, busy }: { c: Ctx; start: (f: () => Promise<{ task: string }>) => void; busy: boolean }) {
  const [text, setText] = useState("");
  const file = useRef<HTMLInputElement>(null);
  const [picked, setPicked] = useState<File>();
  return (
    <div className="card">
      <p>
        Open the form{c.app.adUrl ? " from " : ""}
        {c.app.adUrl && (
          <a href={c.app.adUrl} target="_blank" rel="noopener noreferrer">
            the ad<span className="visually-hidden"> (opens in a new tab)</span>
          </a>
        )}
        , then use the first of these that works for you. Your AI makes one call to list the questions.
      </p>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (picked) start(() => upload<{ task: string }>(`/api/applications/${c.app.role.roleId}/form/upload`, { person: c.who.person, search: c.who.search! }, picked));
        }}
      >
        <h3>1. Print it to a PDF</h3>
        <p className="small">Choose Print, then Save as PDF, before you type anything in. If it has several pages, add each one in turn.</p>
        <label htmlFor="form-pdf">The PDF</label>
        <input ref={file} id="form-pdf" type="file" accept="application/pdf,.pdf" onChange={(e) => setPicked(e.target.files?.[0])} />
        <div className="actions">
          <button type="submit" disabled={busy || !picked}>
            Read this PDF
          </button>
        </div>
        <p className="small">Only have screenshots? Show them to your agent instead: it can read pictures and add the questions here.</p>
      </form>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          start(() => send<{ task: string }>(c, "form/paste", { text }));
        }}
      >
        <h3>2. Or paste the questions</h3>
        <label htmlFor="form-text">The questions, with the options where there's a choice, and which are required</label>
        <textarea id="form-text" rows={6} value={text} maxLength={60000} onChange={(e) => setText(e.target.value)} />
        <div className="actions">
          <button type="submit" className="secondary" disabled={busy || !text.trim()}>
            Read these questions
          </button>
        </div>
      </form>
    </div>
  );
}

function FormSection({ c }: { c: Ctx }) {
  const [why, setWhy] = useState<string[]>([]);
  const [dropped, setDropped] = useState<string[]>([]);
  const [looked, setLooked] = useState(false);
  const [adding, setAdding] = useState(false);
  const t = useTask((task) => {
    const r = task.result as { found?: boolean; why?: string[]; dropped?: string[] } | undefined;
    setWhy(r?.why ?? []);
    setDropped(r?.dropped ?? []);
    setLooked(true);
    setAdding(false);
    if (task.status === "done") c.reload();
  });
  const form = c.app.form;
  const group = (g: FormItem["group"], title: string, hint: string) => {
    const items = form?.items.filter((i) => i.group === g) ?? [];
    return items.length ? (
      <div className="card">
        <h3>
          {title} ({items.length})
        </h3>
        <p className="small">{hint}</p>
        <ul className="lines">
          {items.map((i) => (
            <FormRow key={i.question.id} c={c} item={i} />
          ))}
        </ul>
      </div>
    ) : null;
  };
  return (
    <section className="section">
      <h2>What the form asks</h2>
      {!form && !looked && <p>Every form is different, so start by finding out what this one wants. No AI is used for this.</p>}
      {why.map((w) => (
        <Notice key={w}>
          <p>{w[0]!.toUpperCase() + w.slice(1)}.</p>
        </Notice>
      ))}
      {dropped.length > 0 && (
        <Notice kind="warning">
          <p>Left out, because those words aren't in what you gave: {dropped.map((d) => `“${d}”`).join(", ")}.</p>
        </Notice>
      )}
      {form && (
        <>
          {group("ready", "Ready to copy", "From your profile. Check each one fits the question.")}
          {group("you", "Yours to answer", "Only you can answer these, so nothing is filled in for you.")}
          {group("write", "To write", "Your AI drafts these from your profile, below.")}
        </>
      )}
      <ErrorBox error={t.error} />
      {t.view}
      {!t.busy && (
        <div className="actions">
          <button type="button" className={form || looked ? "secondary" : ""} onClick={() => t.start(() => send<{ task: string }>(c, "form/find"))}>
            {form || looked ? "Look at the form again" : "See what it asks"}
          </button>
          {form?.whole && !adding && (
            <button type="button" className="quiet" onClick={() => setAdding(true)}>
              Something missing?
            </button>
          )}
        </div>
      )}
      {((form && !form.whole) || (!form && looked) || adding) && (
        <>
          {form && !form.whole && <p>This may only be the first part of the form. If there's more, add it here.</p>}
          <GiveForm c={c} start={t.start} busy={t.busy} />
        </>
      )}
    </section>
  );
}

// ---- A draft, line by line ----

const STATE: Record<LineView["state"], { say: string; kind: "good" | "caution" | "info" | "neutral" }> = {
  checked: { say: "Checked", kind: "good" },
  unchecked: { say: "Not checked yet", kind: "info" },
  problem: { say: "Needs fixing", kind: "caution" },
  own: { say: "Your own words", kind: "neutral" },
};

function LineRow({ c, kind, draft, line, n, busy, rewrite }: { c: Ctx; kind: Kind; draft: DraftView; line: LineView; n: number; busy: boolean; rewrite: (line: number, ask: string) => void }) {
  const [mode, setMode] = useState<"" | "edit" | "ask">("");
  const [text, setText] = useState(line.text);
  const [ask, setAsk] = useState("");
  const a = useAction();
  const change = (body: Record<string, unknown>) =>
    a.run(() => send(c, "line", { kind, base: draft.version, line: n, ...body })).then((r) => {
      if (!r) return;
      setMode("");
      c.reload();
    });
  const id = `${kind}-${n}`;
  const name = `line ${n + 1} of ${THE[kind]}`;
  const over = line.limit !== undefined && text.length > line.limit;
  return (
    <li className="draft-line">
      <div className="draft-text">
        {kind === "answers" && <p className="sub">{line.section}</p>}
        {mode === "edit" ? (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              change({ text });
            }}
          >
            <label htmlFor={`edit-${id}`}>Change {name}</label>
            <textarea id={`edit-${id}`} rows={kind === "cv" ? 3 : 6} value={text} maxLength={4000} onChange={(e) => setText(e.target.value)} />
            {line.limit && (
              <p className={over ? "error-text" : "small"}>
                {text.length} of {line.limit} characters
              </p>
            )}
            <div className="actions">
              <button type="submit" disabled={a.busy || !text.trim() || text === line.text}>
                Save
              </button>
              <button
                type="button"
                className="secondary"
                onClick={() => {
                  setText(line.text);
                  setMode("");
                }}
              >
                Cancel
              </button>
            </div>
          </form>
        ) : (
          <p>{line.text}</p>
        )}
        {mode === "ask" && (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              rewrite(n, ask);
              setMode("");
            }}
          >
            <label htmlFor={`ask-${id}`}>How should {name} change?</label>
            <input type="text" id={`ask-${id}`} value={ask} maxLength={500} onChange={(e) => setAsk(e.target.value)} />
            <p className="small">For example: shorter, plainer, or start with the result. One AI call.</p>
            <div className="actions">
              <button type="submit" disabled={busy || !ask.trim()}>
                Rewrite it
              </button>
              <button type="button" className="secondary" onClick={() => setMode("")}>
                Cancel
              </button>
            </div>
          </form>
        )}
        {line.problems.map((p, i) => (
          <p key={i} className="error-text">
            {p.what[0]!.toUpperCase() + p.what.slice(1)}: {p.says}
          </p>
        ))}
        {line.problems.length > 0 && !line.own && (
          <p className="small">
            Edit it or drop it. If it's true, <a href="#/profile">add it to your profile</a> in your own words first, then have this line rewritten.
          </p>
        )}
        {line.notes.map((x) => (
          <p key={x} className="small">
            Worth a look: {x}
          </p>
        ))}
        <ErrorBox error={a.error} />
        {!mode && (
          <div className="line-tools">
            <Tag kind={STATE[line.state].kind}>{STATE[line.state].say}</Tag>
            <button type="button" className="link" disabled={busy} onClick={() => setMode("edit")} aria-label={`Edit ${name}`}>
              Edit
            </button>
            {!line.own && (
              <button type="button" className="link" disabled={busy} onClick={() => setMode("ask")} aria-label={`Ask for ${name} to be rewritten`}>
                Rewrite…
              </button>
            )}
            <button type="button" className="link" disabled={busy || a.busy || draft.lines.length < 2} onClick={() => change({ drop: true })} aria-label={`Drop ${name}`}>
              Drop
            </button>
            {kind === "answers" && draft.ready && <Copy text={line.text} what={`your answer to ${line.section}`} />}
          </div>
        )}
      </div>
      <div className="draft-sources">
        {line.own ? (
          <p className="small">Kept as you wrote it.</p>
        ) : (
          <>
            <p className="small">
              <b>From your profile</b>
            </p>
            <ul>
              {line.sources.map((s) => (
                <li key={s.id} className="small">
                  {s.text === null ? "This line has changed or gone from your profile since." : s.text}
                  {s.where ? <span className="muted"> ({s.where})</span> : null}
                </li>
              ))}
            </ul>
          </>
        )}
      </div>
    </li>
  );
}

/** Downloads a file, or shows why it can't be made. */
function useDownload(c: Ctx, kind: Kind, version: number) {
  const a = useAction();
  const fetchFile = async (format: string) => {
    const res = await fetch(`/api/applications/${c.app.role.roleId}/file?${query({ person: c.who.person, search: c.who.search, kind, version: String(version), format })}`);
    if (!res.ok) throw new Error(((await res.json().catch(() => ({}))) as { error?: string }).error ?? "The file couldn't be made.");
    return res;
  };
  const [pages, setPages] = useState<number>();
  return {
    ...a,
    pages,
    text: () => fetchFile("txt").then((r) => r.text()),
    save: (format: string) =>
      a.run(async () => {
        const res = await fetchFile(format);
        const url = URL.createObjectURL(await res.blob());
        const link = document.createElement("a");
        link.href = url;
        link.download = /filename="([^"]+)"/.exec(res.headers.get("content-disposition") ?? "")?.[1] ?? `${kind}.${format}`;
        link.click();
        setTimeout(() => URL.revokeObjectURL(url), 10_000);
        if (res.headers.get("x-pages")) setPages(Number(res.headers.get("x-pages")));
      }),
  };
}

function Finish({ c, kind, draft }: { c: Ctx; kind: Kind; draft: DraftView }) {
  const d = useDownload(c, kind, draft.version);
  const max = kind === "cv" ? c.app.choices.pages : 1;
  return (
    <div className="card">
      <p>
        <b>Every line passes.</b> Read it through once more: it's yours, and it should sound like you.
      </p>
      <ErrorBox error={d.error} />
      {d.pages !== undefined && d.pages > max && (
        <Notice kind="warning">
          <p>
            It came to {plural(d.pages, "page")}, over the {max} you chose. Drop a few lines and download it again.
          </p>
        </Notice>
      )}
      <div className="actions">
        {kind !== "answers" && (
          <>
            <button type="button" disabled={d.busy} onClick={() => d.save("pdf")}>
              Download PDF
            </button>
            <button type="button" className="secondary" disabled={d.busy} onClick={() => d.save("docx")}>
              Download Word
            </button>
          </>
        )}
        <Copy text={d.text} what={`${THE[kind]} as text`} />
      </div>
      {kind === "letter" && <p className="small">An upload on the form wants a file (PDF when either will do). A box to type in wants the text.</p>}
    </div>
  );
}

const PARTS: Record<Kind, (l: LineView) => string> = {
  cv: (l) => (l.under ? `${l.section}: ${l.under}` : l.section),
  letter: (l) => l.section,
  answers: () => "",
};

function DraftLines({ c, kind, draft }: { c: Ctx; kind: Kind; draft: DraftView }) {
  const t = useTask(() => c.reload());
  const part = PARTS[kind];
  const problems = draft.lines.filter((l) => l.state === "problem").length;
  const groups: { title: string; lines: { line: LineView; n: number }[] }[] = [];
  draft.lines.forEach((line, n) => {
    const title = part(line);
    const g = groups.find((x) => x.title === title);
    if (g) g.lines.push({ line, n });
    else groups.push({ title, lines: [{ line, n }] });
  });
  return (
    <>
      {draft.problems.map((p) => (
        <Notice kind="warning" key={p}>
          <p>{p[0]!.toUpperCase() + p.slice(1)}.</p>
        </Notice>
      ))}
      {problems > 0 && (
        <Notice kind="warning">
          <p>{plural(problems, "line")} to fix or drop before this can be used.</p>
        </Notice>
      )}
      {groups.map((g) => (
        <div className="card" key={g.title}>
          {g.title && <h3>{g.title}</h3>}
          <ul className="draft">
            {g.lines.map(({ line, n }) => (
              <LineRow key={`${draft.version}-${n}`} c={c} kind={kind} draft={draft} line={line} n={n} busy={t.busy} rewrite={(i, ask) => t.start(() => send<{ task: string }>(c, "rewrite", { kind, base: draft.version, line: i, ask }))} />
            ))}
          </ul>
        </div>
      ))}
      {draft.notes.map((x) => (
        <p key={x} className="small">
          Worth a look: {x}.
        </p>
      ))}
      <ErrorBox error={t.error} />
      {t.view}
      {!t.busy && draft.check.canRun && (
        <div className="card">
          <p>
            <b>Next, check {THE[kind]} against your profile.</b> Your AI holds each line to the profile lines behind it and nothing else, which catches small exaggerations that are easy to miss.
          </p>
          <p className="small">
            {plural(draft.check.lines, "line")} to check, in {draft.check.calls === 1 ? "one AI call" : `${draft.check.calls} AI calls`}. {costLine(draft.check.cost)} You can stop it at any point.
          </p>
          <div className="actions">
            <button type="button" onClick={() => t.start(() => send<{ task: string }>(c, "check", { kind, base: draft.version }))}>
              Check {draft.check.lines === 1 ? "this line" : draft.check.lines === draft.lines.filter((l) => !l.own).length ? "every line" : `the ${plural(draft.check.lines, "line")} left`}
            </button>
          </div>
        </div>
      )}
      {draft.ready && <Finish key={draft.version} c={c} kind={kind} draft={draft} />}
    </>
  );
}

// ---- CV ----

const SHOWN: [string, string][] = [
  ["nationality", "Nationality"],
  ["dateOfBirth", "Date of birth"],
  ["maritalStatus", "Marital status"],
  ["fullAddress", "Full address"],
  ["graduationYears", "Years you graduated"],
];

function Look({ c }: { c: Ctx }) {
  const was = c.app.choices;
  const [x, setX] = useState(was);
  const [saved, setSaved] = useState(false);
  const a = useAction();
  const select = (key: "paper" | "font" | "accent" | "headline", label: string, options: [string, string][]) => (
    <div className="field">
      <label htmlFor={`look-${key}`}>{label}</label>
      <select id={`look-${key}`} value={x[key]} onChange={(e) => setX({ ...x, [key]: e.target.value } as Choices)}>
        {options.map(([v, say]) => (
          <option key={v} value={v}>
            {say}
          </option>
        ))}
      </select>
    </div>
  );
  return (
    <details>
      <summary>Length, language and look</summary>
      <form
        className="card"
        onSubmit={(e) => {
          e.preventDefault();
          a.run(() => send(c, "choices", { lang: x.lang.trim(), paper: x.paper, pages: x.pages, font: x.font, accent: x.accent, headline: x.headline, show: SHOWN.map(([k]) => k).filter((k) => x.show[k]) })).then((r) => {
            if (!r) return;
            setSaved(true);
            c.reload();
          });
        }}
      >
        <div className="fields">
          <div className="field">
            <label htmlFor="look-pages">Pages at most</label>
            <select id="look-pages" value={x.pages} onChange={(e) => setX({ ...x, pages: Number(e.target.value) as 1 | 2 })}>
              <option value={1}>1</option>
              <option value={2}>2</option>
            </select>
          </div>
          <div className="field">
            <label htmlFor="look-lang">Language</label>
            <input type="text" id="look-lang" value={x.lang} maxLength={12} aria-describedby="look-lang-hint" onChange={(e) => setX({ ...x, lang: e.target.value })} />
            <span className="hint" id="look-lang-hint">
              A short code: en-GB, en-US, de, fr.
            </span>
          </div>
          {select("paper", "Paper", [["a4", "A4"], ["letter", "US Letter"]])}
          {select("font", "Typeface", [["sans", "Without serifs"], ["serif", "With serifs"]])}
          {select("accent", "Colour of your name and headings", [["navy", "Navy"], ["black", "Black"]])}
          {select("headline", "Line under your name", [["job", "This job's title"], ["profile", "Your own headline"], ["off", "Nothing"]])}
        </div>
        <fieldset className="rows-field">
          <legend>Personal details to show</legend>
          <p className="small">All off to start with. Some countries expect some of them, but none say how well you'd do the job.</p>
          {SHOWN.map(([k, say]) => (
            <div className="field check" key={k}>
              <input type="checkbox" id={`show-${k}`} checked={!!x.show[k]} onChange={(e) => setX({ ...x, show: { ...x.show, [k]: e.target.checked } })} />
              <label htmlFor={`show-${k}`}>{say}</label>
            </div>
          ))}
        </fieldset>
        <ErrorBox error={a.error} />
        <div className="actions">
          <button type="submit" className="secondary" disabled={a.busy}>
            Save these
          </button>
          <span className="small" aria-live="polite">
            {saved ? "Saved. A new language or length needs the CV written again; the rest shows in the next file you download." : ""}
          </span>
        </div>
      </form>
    </details>
  );
}

/** Starts again from nothing, once they've said yes: the version they have is kept. */
function WriteAgain({ what, onYes, disabled }: { what: string; onYes: () => void; disabled: boolean }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" className="quiet" disabled={disabled} onClick={() => setOpen(true)}>
        Write it again…
      </button>
      <Confirm
        open={open}
        title={`Write ${what} again?`}
        confirm="Write it again"
        onCancel={() => setOpen(false)}
        onConfirm={() => {
          setOpen(false);
          onYes();
        }}
      >
        <p>The AI starts from nothing, so changes you've made here won't be in the new one, and every line is checked again. This version is kept in your applications folder.</p>
      </Confirm>
    </>
  );
}

function CvSection({ c }: { c: Ctx }) {
  const draft = c.app.drafts.cv;
  const t = useTask(() => c.reload());
  const write = () => t.start(() => send<{ task: string }>(c, "write", { kind: "cv", ...(draft ? { base: draft.version } : {}) }));
  return (
    <section className="section">
      <h2>Your CV</h2>
      <Look c={c} />
      {c.app.gaps.length > 0 && (
        <details>
          <summary>What the job asks for that your profile doesn't show ({c.app.gaps.length})</summary>
          <p className="small">
            None of these will be claimed. If you do have one, <a href="#/dig">tell us about it</a> first.
          </p>
          <ul>
            {c.app.gaps.map((g) => (
              <li key={g}>{g}</li>
            ))}
          </ul>
        </details>
      )}
      {draft && !t.busy && <DraftLines key={draft.version} c={c} kind="cv" draft={draft} />}
      <ErrorBox error={t.error} />
      {t.view}
      {!t.busy &&
        (draft ? (
          <div className="actions">
            <WriteAgain what="the CV" disabled={t.busy} onYes={write} />
          </div>
        ) : (
          <div className="card">
            <p>Your AI picks the parts of your profile that matter for this job and words them for it. Your employers, dates, education and contact details are filled in from your profile, not by the AI.</p>
            <p className="small">One AI call, or two if the first try needs fixing. {costLine(c.app.writeCost.cv)}</p>
            <div className="actions">
              <button type="button" onClick={write}>
                Write my CV
              </button>
            </div>
          </div>
        ))}
    </section>
  );
}

// ---- Letter ----

function LetterSection({ c }: { c: Ctx }) {
  const draft = c.app.drafts.letter;
  const place = c.app.form?.letter;
  const [open, setOpen] = useState(place === "required" || place === "optional" || !!draft);
  const [why, setWhy] = useState("");
  const [bring, setBring] = useState("");
  const [own, setOwn] = useState("");
  const [again, setAgain] = useState(false);
  const t = useTask((task) => {
    if (task.status === "done") setAgain(false);
    c.reload();
  });
  const box = (id: string, label: string, hint: string, value: string, set: (s: string) => void, max: number) => (
    <div>
      <label htmlFor={id}>{label}</label>
      <textarea id={id} rows={3} value={value} maxLength={max} aria-describedby={`${id}-hint`} onChange={(e) => set(e.target.value)} />
      <span className="hint small" id={`${id}-hint`}>
        {hint}
      </span>
    </div>
  );
  return (
    <section className="section">
      <h2>Cover letter</h2>
      {place === "none" && !draft && <p>This form has nowhere for a cover letter, so you can skip it.</p>}
      {place === "required" && !draft && <p>This form needs one.</p>}
      {place === "optional" && !draft && <p>This form takes one, but doesn't ask for it. It helps most for a change of career or a small company.</p>}
      {!open && (
        <div className="actions">
          <button type="button" className="secondary" onClick={() => setOpen(true)}>
            Write one anyway
          </button>
        </div>
      )}
      {draft && !t.busy && <DraftLines key={draft.version} c={c} kind="letter" draft={draft} />}
      <ErrorBox error={t.error} />
      {t.view}
      {open && !t.busy && draft && !again && (
        <div className="actions">
          <button type="button" className="quiet" onClick={() => setAgain(true)}>
            Write it again…
          </button>
        </div>
      )}
      {open && !t.busy && (!draft || again) && (
        <form
          className="card"
          onSubmit={(e) => {
            e.preventDefault();
            t.start(() => send<{ task: string }>(c, "write", { kind: "letter", letter: { why, bring, own }, ...(draft ? { base: draft.version } : {}) }));
          }}
        >
          {again && <p>The AI starts from nothing, so changes you've made above won't be in the new one. This version is kept in your applications folder.</p>}
          {box("l-why", `Why ${c.app.role.company}? (optional)`, "Helps your AI choose what to write about. It isn't quoted.", why, setWhy, 4000)}
          {box("l-bring", "What would you bring that your CV doesn't show? (optional)", "Helps your AI choose too. Anything new has to be in your profile before it can be said.", bring, setBring, 4000)}
          {box("l-own", "A sentence of your own (optional)", "Goes in word for word. It's the part recruiters weigh most, and the part an AI can't write for you. Leave it empty if you'd rather not.", own, setOwn, 1000)}
          <p className="small">One AI call, or two if the first try needs fixing. {costLine(c.app.writeCost.letter)}</p>
          <div className="actions">
            <button type="submit">Write the letter</button>
            {again && (
              <button type="button" className="secondary" onClick={() => setAgain(false)}>
                Cancel
              </button>
            )}
          </div>
        </form>
      )}
    </section>
  );
}

// ---- Answers ----

function OwnAnswer({ c, item, needs }: { c: Ctx; item: FormItem; needs?: string }) {
  const q = item.question;
  const [text, setText] = useState("");
  const a = useAction();
  const over = q.limit !== undefined && text.length > q.limit;
  return (
    <form
      className="card"
      onSubmit={(e) => {
        e.preventDefault();
        a.run(() => send(c, "own", { kind: "answers", question: q.id, text, ...(c.app.drafts.answers ? { base: c.app.drafts.answers.version } : {}) })).then((r) => r && c.reload());
      }}
    >
      <label htmlFor={`own-${q.id}`}>{q.label}</label>
      {needs && <p className="small">Your AI left this one to you: {needs}</p>}
      <textarea id={`own-${q.id}`} rows={4} value={text} maxLength={4000} onChange={(e) => setText(e.target.value)} />
      {q.limit && (
        <p className={over ? "error-text" : "small"}>
          {text.length} of {q.limit} characters
        </p>
      )}
      <ErrorBox error={a.error} />
      <div className="actions">
        <button type="submit" className="secondary" disabled={a.busy || !text.trim() || over}>
          Use my own words
        </button>
      </div>
    </form>
  );
}

function AnswersSection({ c }: { c: Ctx }) {
  const draft = c.app.drafts.answers;
  const open = c.app.form?.items.filter((i) => i.draft === "answers" && !i.answered) ?? [];
  const [needs, setNeeds] = useState<Record<string, string>>({});
  const t = useTask((task) => {
    const r = task.result as { needs?: { question: string; needs: string }[] } | undefined;
    if (r?.needs) setNeeds(Object.fromEntries(r.needs.map((n) => [n.question, n.needs])));
    c.reload();
  });
  if (!draft && !open.length) return null;
  const untried = open.filter((i) => !needs[i.question.label]);
  return (
    <section className="section">
      <h2>Form answers</h2>
      {draft && !t.busy && <DraftLines key={draft.version} c={c} kind="answers" draft={draft} />}
      <ErrorBox error={t.error} />
      {t.view}
      {!t.busy && open.length > 0 && (
        <>
          <h3>Still to answer ({open.length})</h3>
          {open.map((i) => (
            <OwnAnswer key={i.question.id} c={c} item={i} needs={needs[i.question.label]} />
          ))}
          {untried.length > 0 && (
            <div className="card">
              <p>Or your AI can draft {open.length === 1 ? "it" : "them"} from your profile. It leaves a question to you when your profile can't answer it.</p>
              <p className="small">One AI call for all of them, or two if the first try needs fixing. {costLine(c.app.writeCost.answers)}</p>
              <div className="actions">
                <button type="button" onClick={() => t.start(() => send<{ task: string }>(c, "write", { kind: "answers", ...(draft ? { base: draft.version } : {}) }))}>
                  Draft {open.length === 1 ? "this answer" : `these ${open.length} answers`}
                </button>
              </div>
            </div>
          )}
        </>
      )}
    </section>
  );
}

// ---- Sent ----

const isoToday = () => new Date().toLocaleDateString("sv-SE");

function SentSection({ c }: { c: Ctx }) {
  const [how, setHow] = useState("");
  const [on, setOn] = useState(isoToday());
  const [own, setOwn] = useState(false);
  const a = useAction();
  const ready = (Object.keys(c.app.drafts) as Kind[]).filter((k) => c.app.drafts[k]!.ready);
  const unready = (Object.keys(c.app.drafts) as Kind[]).filter((k) => !c.app.drafts[k]!.ready);
  return (
    <section className="section">
      <h2>Sending it</h2>
      {c.app.sent.map((s) => (
        <Notice kind="success" key={s.at}>
          <p>
            <b>Sent {day(s.at)}</b>: {s.how === "on their own" ? "on your own" : s.how}. {Object.keys(s.versions).length > 0 && `(${Object.keys(s.versions).map((k) => NAME[k as Kind] ?? k).join(", ")})`}
          </p>
          {Object.keys(s.versions).length > 0 && <p className="small">If you're ever asked how you used AI: “{s.ai}”</p>}
        </Notice>
      ))}
      {ready.length === 0 && !c.app.sent.length && !own && (
        <>
          <p>When something here is ready, download or copy it, fill in the form and send it yourself. Nothing is sent for you.</p>
          <div className="actions">
            <button type="button" className="quiet" onClick={() => setOwn(true)}>
              I've already sent it, with a CV of my own
            </button>
          </div>
        </>
      )}
      {(ready.length > 0 || own) && (
        <form
          className="card"
          onSubmit={(e) => {
            e.preventDefault();
            a.run(() => send(c, "sent", { how, on, ...(own ? { own } : {}) })).then((r) => {
              if (!r) return;
              setHow("");
              c.reload();
            });
          }}
        >
          {!own && <p>
            {c.app.adUrl && (
              <>
                <a href={c.app.adUrl} target="_blank" rel="noopener noreferrer">
                  Open the ad<span className="visually-hidden"> (opens in a new tab)</span>
                </a>
                , fill in the form and send it yourself.{" "}
              </>
            )}
            Then note it here, so you know what you sent: {ready.map((k) => NAME[k]).join(", ")}.
          </p>}
          {!own && unready.length > 0 && <p className="small">Not ready, so it won't be noted as sent: {unready.map((k) => NAME[k]).join(", ")}.</p>}
          <label htmlFor="sent-how">How did you send it?</label>
          <input type="text" id="sent-how" value={how} maxLength={300} placeholder="On the company's site" onChange={(e) => setHow(e.target.value)} />
          <When id="sent-on" label="Which day?" value={on} set={setOn} hint="Reminders are counted from this day, and it can't be changed here afterwards." />
          <ErrorBox error={a.error} />
          <div className="actions">
            <button type="submit" disabled={a.busy || !how.trim()}>
              I've sent it
            </button>
          </div>
        </form>
      )}
    </section>
  );
}

export function ApplicationPage({ who, id }: { who: Who; id: string }) {
  const { data, error, reload } = useLoad(() => get<AppView>(`/api/applications/${encodeURIComponent(id)}`, { person: who.person, search: who.search }), [who.person, who.search, id]);
  if (!data) return error ? <ErrorBox error={error} /> : <Loading />;
  const c: Ctx = { who, app: data, reload };
  // Once it's out, what happens next comes first.
  const out = data.state !== "drafting";
  const writing = (
    <>
      {data.closed && !out && (
        <Notice kind="warning">
          <p>The ad has closed, so check it's still taking applications before you spend time on this.</p>
        </Notice>
      )}
      {data.aiPolicy.length > 0 && (
        <Notice kind="warning">
          <h2>This ad mentions AI</h2>
          <p>Read what it says before you have anything written. If it asks you not to use AI, write those parts yourself.</p>
          <ul>
            {data.aiPolicy.map((p) => (
              <li key={p}>“{p}”</li>
            ))}
          </ul>
        </Notice>
      )}
      {!data.factsRead && !out && (
        <Notice>
          <p>
            This ad hasn't been read yet, so the CV can't be matched to what it asks for. <a href={`#/jobs/${data.role.roleId}`}>Judge the job</a> first for a better one.
          </p>
        </Notice>
      )}
      <FormSection c={c} />
      <CvSection c={c} />
      <LetterSection key={data.form?.letter ?? "none-yet"} c={c} />
      <AnswersSection c={c} />
      <SentSection c={c} />
    </>
  );
  return (
    <>
      <a className="crumb" href="#/applications">
        ← Back to applications
      </a>
      <Title>{data.role.title}</Title>
      <p className="lead">
        {data.role.company} · <a href={`#/jobs/${data.role.roleId}`}>about this job</a>
      </p>
      <ErrorBox error={error} />
      {out && <Track key={data.sent.length} who={who} id={data.role.roleId} />}
      {out ? (
        <details>
          <summary>The form, the CV, the letter and the answers</summary>
          {writing}
        </details>
      ) : (
        writing
      )}
    </>
  );
}
