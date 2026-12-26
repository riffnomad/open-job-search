/**
 * Step 7: applying to a job. The list, and one application, which starts from
 * what its form asks: what's ready, what only the person can answer, and what
 * there is to write. Each line the AI writes sits beside the profile lines it
 * comes from, and nothing can be downloaded until every line passes. They
 * copy, download and send it themselves.
 */
import { type ReactNode, useEffect, useRef, useState } from "react";
import { get, upload } from "../api.ts";
import type { Who } from "../main.tsx";
import { Confirm, ErrorBox, Loading, Notice, Tag, Title, useAction, useLoad } from "../ui.tsx";
import { ago, day as onDay, dueShort, OUTCOME, type Outcome } from "../words.ts";
import { type Kind, type FormItem, type AppView, type Ctx, NAME, day, costLine, Copy, useTask, send, DraftLines, Look, WriteAgain } from "./draft.tsx";
import { Notes } from "./notes.tsx";
import { AddSent, type Due, Happened, type NoteWanted, Track, type TrackView, When } from "./tracking.tsx";

interface ListView {
  applications: {
    roleId: number;
    title: string;
    company: string;
    closed: boolean;
    parts: { kind: Kind; ready: boolean }[];
    state: TrackView["state"];
    next?: { name: string; on?: string };
    /** When they need an answer on the offer. */
    deadline?: string;
    /** The first thing due now. */
    due?: Due;
    outcome?: Outcome;
    sent?: { at: string; how: string };
    /** How much was recorded when this loaded, so nothing goes on top of what it hasn't shown. */
    seen: number;
  }[];
  toStart: { roleId: number; title: string; company: string; closesAt?: string }[];
}
type App = ListView["applications"][number];
type Saved = ListView["toStart"][number];

// ---- The list and the board ----

type Layout = "list" | "board";
const LAYOUT = "ojs.applications";
const savedLayout = (): Layout => {
  try {
    return localStorage.getItem(LAYOUT) === "board" ? "board" : "list";
  } catch {
    return "list";
  }
};

/** A column shows this many before "Show all". */
const FIRST = 10;

/** One application. On the board its column already says where it stands, so the card doesn't. */
function AppCard({ a, board, happened }: { a: App; board?: boolean; happened: ReactNode }) {
  const out = a.state !== "drafting" && a.state !== "ended";
  const tag = a.state === "ended" ? <Tag>{a.outcome ? OUTCOME[a.outcome] : "Ended"}</Tag> : board ? null : a.state === "offer" ? <Tag kind="good">An offer</Tag> : a.state === "in-process" ? <Tag kind="info">Talking to you</Tag> : a.sent ? <Tag kind="good">Sent {day(a.sent.at)}</Tag> : null;
  const closed = a.state === "drafting" && a.closed ? <Tag kind="caution">The ad has closed</Tag> : null;
  const parts = a.state !== "drafting" ? [] : a.parts.length ? a.parts.map((p) => <Tag key={p.kind} kind={p.ready ? "good" : "info"}>{`${NAME[p.kind]}: ${p.ready ? "ready" : "in progress"}`}</Tag>) : [<Tag key="none">Nothing written yet</Tag>];
  return (
    <li className="card">
      <h3>
        <a id={`app-${a.roleId}`} href={`#/applications/${a.roleId}`}>
          {a.title}
        </a>
      </h3>
      <p className="small">{a.company}</p>
      {a.next && a.due?.kind !== "how-did-it-go" && (
        <p className="small">
          Next: {a.next.name}
          {a.next.on ? `, ${onDay(a.next.on)}` : ""}
        </p>
      )}
      {a.deadline && <p className="small">They need an answer by {onDay(a.deadline)}</p>}
      {board && out && a.sent && <p className="small">Sent {ago(a.sent.at)}</p>}
      {(tag || closed || parts.length > 0) && (
        <p className="buttons">
          {tag}
          {closed}
          {parts}
        </p>
      )}
      {a.due && (
        <p className="small due">
          <b>Due now:</b> {dueShort(a.due)}
        </p>
      )}
      {out && <div className="actions">{happened}</div>}
    </li>
  );
}

function SavedCard({ j }: { j: Saved }) {
  return (
    <li className="card">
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
  );
}

function Column({ title, cards }: { title: string; cards: ReactNode[] }) {
  const [all, setAll] = useState(false);
  return (
    <section className="column">
      <h2>
        {title} ({cards.length})
      </h2>
      {cards.length ? <ul className="cards">{all ? cards : cards.slice(0, FIRST)}</ul> : <p className="small">None now</p>}
      {cards.length > FIRST && (
        <button type="button" className="quiet" aria-expanded={all} aria-label={`${all ? "Show fewer" : `Show all ${cards.length}`}: ${title}`} onClick={() => setAll(!all)}>
          {all ? "Show fewer" : `Show all ${cards.length}`}
        </button>
      )}
    </section>
  );
}

export function Applications({ who }: { who: Who }) {
  const { data, error, reload } = useLoad(() => (who.search ? get<ListView>("/api/applications", { person: who.person, search: who.search }) : Promise.resolve(undefined)), [who.person, who.search]);
  const [layout, setLayout] = useState(savedLayout);
  const [said, setSaid] = useState("");
  const status = useRef<HTMLParagraphElement>(null);
  const moved = useRef<number>(undefined);
  // A card that moved took the focus with it: put it back on the card, or on what was said when the card is folded away.
  useEffect(() => {
    if (moved.current === undefined) return;
    const link = document.getElementById(`app-${moved.current}`);
    moved.current = undefined;
    (link?.checkVisibility() ? link : status.current)?.focus();
  }, [data]);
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
  const show = (l: Layout) => {
    setLayout(l);
    try {
      localStorage.setItem(LAYOUT, l);
    } catch {
      // It just won't be remembered.
    }
  };
  const board = layout === "board";
  const card = (a: App) => (
    <AppCard
      key={a.roleId}
      a={a}
      board={board}
      happened={
        <Happened
          who={who}
          app={{ roleId: a.roleId, title: a.title, company: a.company, seen: a.seen, offer: a.state === "offer" }}
          onDone={(s) => {
            setSaid(s);
            moved.current = a.roleId;
            reload();
          }}
          onStale={() => {
            setSaid("Reloaded. Nothing you typed was saved.");
            moved.current = a.roleId;
            reload();
          }}
        />
      }
    />
  );
  const apps = (which: (a: App) => boolean) => data.applications.filter(which);
  /** On the board what's due comes first, so a long column never folds it away. */
  const column = (state: App["state"]) => apps((a) => a.state === state).sort((a, b) => Number(!!b.due) - Number(!!a.due)).map(card);
  const list = (title: string, some: App[]) =>
    some.length ? (
      <section className="section">
        <h2>{title}</h2>
        <ul className="cards">{some.map(card)}</ul>
      </section>
    ) : null;
  const over = apps((a) => a.state === "ended");
  const noneSaved = (
    <p>
      {data.applications.length ? "No other saved jobs." : "No saved jobs yet."} <a href="#/jobs">Look through your jobs</a> and save the ones you'd apply to.
    </p>
  );
  return (
    <>
      <Title>Applications</Title>
      <p className="lead">One for each job you apply to. It starts from what that job's form asks, and every line written for you is checked against your profile. You send it yourself.</p>
      <div className="buttons layout" role="group" aria-label="How to show them">
        {(["list", "board"] as const).map((l) => (
          <button type="button" key={l} className="secondary" aria-pressed={layout === l} onClick={() => show(l)}>
            {l === "list" ? "List" : "Board"}
          </button>
        ))}
      </div>
      <p className="small" role="status" ref={status} tabIndex={-1}>
        {said}
      </p>
      {board ? (
        <>
          <div className="board-wrap">
            <div className="board">
              <Column title="Saved" cards={[...data.toStart].sort((a, b) => (a.closesAt ?? "9").localeCompare(b.closesAt ?? "9")).map((j) => <SavedCard key={j.roleId} j={j} />)} />
              <Column title="Started" cards={column("drafting")} />
              <Column title="Sent" cards={column("sent")} />
              <Column title="Talking to you" cards={column("in-process")} />
              <Column title="Offer" cards={column("offer")} />
            </div>
          </div>
          {!data.toStart.length && noneSaved}
        </>
      ) : (
        <>
          {list("Sent", apps((a) => a.state !== "drafting" && a.state !== "ended"))}
          {list("Started", apps((a) => a.state === "drafting"))}
          <section className="section">
            <h2>Saved jobs to apply to</h2>
            {data.toStart.length ? (
              <ul className="cards">
                {data.toStart.map((j) => (
                  <SavedCard key={j.roleId} j={j} />
                ))}
              </ul>
            ) : (
              noneSaved
            )}
          </section>
        </>
      )}
      <section className="section">
        <AddSent who={who} />
        {over.length > 0 && (
          <details>
            <summary>Ended ({over.length})</summary>
            <ul className="cards">{over.map(card)}</ul>
          </details>
        )}
      </section>
    </>
  );
}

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
  const [dropped, setDropped] = useState<string[]>([]);
  const [adding, setAdding] = useState(false);
  const t = useTask((task) => {
    const r = task.result as { dropped?: string[] } | undefined;
    setDropped(r?.dropped ?? []);
    setAdding(false);
    if (task.status === "done") c.reload();
  });
  const form = c.app.form;
  const looked = c.app.looked;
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
      {looked && !t.busy && (
        <Notice {...(looked.gone ? { kind: "warning" as const } : {})}>
          {looked.why.map((w) => (
            <p key={w}>{w[0]!.toUpperCase() + w.slice(1)}.</p>
          ))}
          <p className="small">
            Looked on {day(looked.at)}.
            {c.app.adUrl && (
              <>
                {" "}
                <a href={c.app.adUrl} target="_blank" rel="noreferrer">
                  {looked.gone ? "Check the ad yourself" : "Open the ad"}
                </a>
              </>
            )}
          </p>
        </Notice>
      )}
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
          {!form && looked?.gone ? (
            <details>
              <summary>Still open after all? Add its questions yourself</summary>
              <GiveForm c={c} start={t.start} busy={t.busy} />
            </details>
          ) : (
            <GiveForm c={c} start={t.start} busy={t.busy} />
          )}
        </>
      )}
    </section>
  );
}

// ---- CV ----

function CvSection({ c }: { c: Ctx }) {
  const draft = c.app.drafts.cv;
  const t = useTask(() => c.reload());
  const write = () => t.start(() => send<{ task: string }>(c, "write", { kind: "cv", ...(draft ? { base: draft.version } : {}) }));
  return (
    <section className="section">
      <h2>Your CV</h2>
      <Look c={c} choices={c.app.choices} headlines={[["job", "This job's title"], ["profile", "Your own headline"], ["off", "Nothing"]]} />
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
          {box("l-why", `Why ${c.app.role.company}? (optional)`, "Your AI tidies this up and puts it in as your reason, adding nothing. Write it as you'd say it. Leave it empty and the letter won't give one.", why, setWhy, 4000)}
          {c.app.reasons.length > 0 && (
            <details>
              <summary>What you said when you set up this search</summary>
              <ul>
                {c.app.reasons.map((r) => (
                  <li key={r}>
                    {r}{" "}
                    <button type="button" className="link" disabled={why.includes(r)} onClick={() => setWhy(why.trim() ? `${why.trim()}\n${r}` : r)} aria-label={`Use “${r}” in your reason`}>
                      Use this
                    </button>
                  </li>
                ))}
              </ul>
            </details>
          )}
          {box("l-bring", "What would you bring that your CV doesn't show? (optional)", "Helps your AI choose too. Anything new has to be in your profile before it can be said.", bring, setBring, 4000)}
          {box("l-own", "A sentence of your own (optional)", "Goes in word for word, if there's something you'd like said exactly your way.", own, setOwn, 1000)}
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

export function ApplicationPage({ who, id, write }: { who: Who; id: string; /** A note to start on, from a reminder. */ write?: NoteWanted }) {
  const { data, error, reload } = useLoad(() => get<AppView>(`/api/applications/${encodeURIComponent(id)}`, { person: who.person, search: who.search }), [who.person, who.search, id]);
  if (!data) return error ? <ErrorBox error={error} /> : <Loading />;
  const c: Ctx = { who, app: data, reload, at: `/api/applications/${data.role.roleId}`, pages: data.choices.pages };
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
      {out && <Track key={data.sent.length} who={who} id={data.role.roleId} write={write} onChange={reload} notes={(n) => <Notes c={c} {...n} />} />}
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
