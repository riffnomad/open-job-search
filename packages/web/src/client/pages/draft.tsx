/**
 * Anything the AI has written, shown the same way: each line beside the
 * profile lines it comes from, to edit, drop or have rewritten, then checked,
 * then downloaded or copied once every line passes.
 */
import { useState, type ReactNode } from "react";
import { post, query, type Task } from "../api.ts";
import type { Who } from "../main.tsx";
import { Confirm, ErrorBox, Notice, plural, Tag, TaskView, useAction, usageLine } from "../ui.tsx";
import type { TrackView } from "./tracking.tsx";

export type Kind = "cv" | "letter" | "answers";
export type NoteKind = "checkin" | "thanks" | "reply" | "withdraw";
/** Notes about an offer (offernotes.tsx). */
export type OfferNoteKind = "time" | "written" | "counter" | "terms" | "accept" | "decline" | "extend" | "counter-offer";
export type AnyKind = Kind | NoteKind | OfferNoteKind | "message";

export const NAME: Record<Kind, string> = { cv: "CV", letter: "Cover letter", answers: "Form answers" };
export const THE: Record<AnyKind, string> = { cv: "the CV", letter: "the letter", answers: "the answers", checkin: "the check-in", thanks: "the thank-you", reply: "the answer", withdraw: "the note to withdraw", message: "the message", time: "the note asking for time", written: "the note asking for it in writing", counter: "the note asking for more", terms: "the note about the terms", accept: "the note to accept", decline: "the note to decline", extend: "the note asking for more time", "counter-offer": "the answer to your employer" };
const ABOUT_OFFER: AnyKind[] = ["time", "written", "counter", "terms", "accept", "decline", "extend", "counter-offer"];
const isNote = (k: AnyKind) => k !== "cv" && k !== "letter" && k !== "answers";

export interface LineView {
  section: string;
  under?: string;
  text: string;
  limit?: number;
  own?: true;
  /** What they told the AI, when this is their reason tidied up. */
  said?: string;
  sources: { id: string; text: string | null; where?: string }[];
  problems: { what: string; says: string }[];
  notes: string[];
  /** process: a note's or message's line that claims nothing about their experience. */
  state: "own" | "problem" | "unchecked" | "checked" | "process";
}

export interface DraftView {
  version: number;
  ready: boolean;
  status: string;
  lines: LineView[];
  problems: string[];
  notes: string[];
  check: { lines: number; calls: number; canRun: boolean; cost?: number };
}

/** A note drafted and not sent yet, with what they gave for it. */
export interface NoteView extends DraftView {
  kind: NoteKind;
  stage?: string;
  to?: string;
  told?: string;
  message?: string;
}

export interface FormItem {
  question: { id: string; label: string; type: string; required?: boolean; options?: string[]; limit?: number; help?: string };
  group: "ready" | "you" | "write";
  draft?: Kind;
  answer?: string;
  note?: string;
  answered?: boolean;
}

export interface Choices {
  lang: string;
  paper: "a4" | "letter";
  pages: 1 | 2;
  font: "sans" | "serif";
  accent: "navy" | "black";
  headline: "job" | "profile" | "off";
  show: Record<string, boolean | undefined>;
}

export interface AppView {
  role: { roleId: number; title: string; company: string };
  closed: boolean;
  adUrl: string | null;
  aiPolicy: string[];
  factsRead: boolean;
  gaps: string[];
  choices: Choices;
  form: { from: string; whole: boolean; url?: string; letter: "required" | "optional" | "none"; items: FormItem[] } | null;
  /** How the last look for the form went, when it didn't give all of it. */
  looked: { at: string; why: string[]; gone: boolean } | null;
  formAsks: { step: string; ask: string }[];
  pay: { posted?: { min?: number; max?: number; currency: string; period: string }; search?: { min?: number; target?: number; ask?: number; currency?: string; period?: string } };
  drafts: Partial<Record<Kind, DraftView>>;
  writeCost: Partial<Record<Kind, number>>;
  /** Why they want this kind of work, as they said it for the search. */
  reasons: string[];
  state: TrackView["state"];
  notes: NoteView[];
  noteCost?: number;
  sent: { at: string; how: string; ai: string; versions: Partial<Record<Kind, number>> }[];
}

export const day = (iso: string) => new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" });
export const cost = (usd: number) => (usd < 0.01 ? "under 1¢" : usd < 1 ? `about ${Math.round(usd * 100)}¢` : `about $${usd.toFixed(2)}`);
export const costLine = (c: number | undefined) => (c === undefined ? "There's nothing yet to estimate the cost from." : `From what it has cost you lately, ${cost(c)}.`);

// ---- Shared bits ----

/** Copies text, and says so to screen readers too. */
export function Copy({ text, what }: { text: string | (() => Promise<string>); what: string }) {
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
export function useTask(onDone: (t: Task) => void, hint = "You can leave this page: it carries on."): { error: unknown; busy: boolean; start: (f: () => Promise<{ task: string }>) => void; view: ReactNode } {
  const [task, setTask] = useState<string>();
  const [ended, setEnded] = useState<Task>();
  const a = useAction();
  const view =
    task && !ended ? (
      <TaskView
        id={task}
        hint={hint}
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

/** Where a draft is kept, for changing it. */
export interface DraftCtx {
  who: Who;
  /** The address its changes go to. */
  at: string;
  /** Pages the CV should stay within. */
  pages?: number;
  reload: () => void;
}

export interface Ctx extends DraftCtx {
  app: AppView;
}

export const send = <T,>(c: DraftCtx, action: string, body: Record<string, unknown> = {}) => post<T>(`${c.at}/${action}`, { person: c.who.person, search: c.who.search, ...body });

// ---- A draft, line by line ----

export const STATE: Record<LineView["state"], { say: string; kind: "good" | "caution" | "info" | "neutral" }> = {
  checked: { say: "Checked", kind: "good" },
  unchecked: { say: "Not checked yet", kind: "info" },
  problem: { say: "Needs fixing", kind: "caution" },
  own: { say: "Your own words", kind: "neutral" },
  process: { say: "About the application", kind: "neutral" },
};

export function LineRow({ c, kind, draft, line, n, busy, rewrite }: { c: DraftCtx; kind: AnyKind; draft: DraftView; line: LineView; n: number; busy: boolean; rewrite: (line: number, ask: string) => void }) {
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
        {line.problems.length > 0 && !line.own && line.sources.some((s) => s.text === null) ? (
          <p className="small">Have it rewritten from what your profile says now, or drop it.</p>
        ) : line.problems.length > 0 && !line.own && (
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
            <Tag kind={STATE[line.state].kind}>{line.said ? "Your reason: check it" : line.state !== "process" ? STATE[line.state].say : kind === "message" ? "Not about your experience" : ABOUT_OFFER.includes(kind) ? "Nothing from your profile" : STATE.process.say}</Tag>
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
      {line.state !== "process" && (
        <div className="draft-sources">
          {line.said ? (
            <p className="small">
              <b>Your reason, tidied up.</b> You wrote: “{line.said}” If it isn't how you'd put it, edit it.
            </p>
          ) : line.own ? (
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
      )}
    </li>
  );
}

/** Downloads a file, or shows why it can't be made. */
export function useDownload(c: DraftCtx, kind: AnyKind, version: number) {
  const a = useAction();
  const fetchFile = async (format: string) => {
    const res = await fetch(`${c.at}/file?${query({ person: c.who.person, search: c.who.search, kind, version: String(version), format })}`);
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

export function Finish({ c, kind, draft, more }: { c: DraftCtx; kind: AnyKind; draft: DraftView; more?: ReactNode }) {
  const d = useDownload(c, kind, draft.version);
  const max = kind === "cv" ? (c.pages ?? 1) : 1;
  return (
    <div className="card">
      <p>
        <b>{isNote(kind) ? "It's ready." : "Every line passes."}</b> Read it through once more: it's yours, and it should sound like you.{isNote(kind) ? " Copy it, send it yourself, then say so here." : ""}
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
        {(kind === "cv" || kind === "letter") && (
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
        {more}
      </div>
      {kind === "letter" && <p className="small">An upload on the form wants a file (PDF when either will do). A box to type in wants the text.</p>}
    </div>
  );
}

/** The part of the draft a line goes under: only a CV and a letter have any. */
const partOf = (kind: AnyKind, l: LineView) => (kind === "cv" && l.under ? `${l.section}: ${l.under}` : kind === "cv" || kind === "letter" ? l.section : "");

export function DraftLines({ c, kind, draft, finish }: { c: DraftCtx; kind: AnyKind; draft: DraftView; /** Another thing to do once every line passes. */ finish?: ReactNode }) {
  const t = useTask(() => c.reload());
  const problems = draft.lines.filter((l) => l.state === "problem").length;
  const groups: { title: string; lines: { line: LineView; n: number }[] }[] = [];
  draft.lines.forEach((line, n) => {
    const title = partOf(kind, line);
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
      {draft.ready && <Finish key={draft.version} c={c} kind={kind} draft={draft} more={finish} />}
    </>
  );
}

// ---- A CV's look, and starting again ----

const SHOWN: [string, string][] = [
  ["nationality", "Nationality"],
  ["dateOfBirth", "Date of birth"],
  ["maritalStatus", "Marital status"],
  ["fullAddress", "Full address"],
  ["graduationYears", "Years you graduated"],
];

/** How long a CV is, its language and how it looks. */
export function Look({ c, choices, headlines }: { c: DraftCtx; choices: Choices; /** What can go under their name. */ headlines: [Choices["headline"], string][] }) {
  const [x, setX] = useState(choices);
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
          {select("headline", "Line under your name", headlines)}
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
export function WriteAgain({ what, onYes, disabled }: { what: string; onYes: () => void; disabled: boolean }) {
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
        <p>The AI starts from nothing, so changes you've made here won't be in the new one, and every line is checked again. This version is kept on this computer.</p>
      </Confirm>
    </>
  );
}
