/**
 * A conversation with the AI, one question at a time: dig (a role or past
 * life), targets (roles to aim for) and preferences (what you want). Each
 * turn the AI may propose saves; they're shown exactly as they'd be written,
 * and nothing is written until you press Save. The conversation is kept in
 * this browser tab, so a reload carries on; what you saved is in your files.
 */
import { useEffect, useRef, useState } from "react";
import { get, post, type Task } from "../api.ts";
import type { Who } from "../main.tsx";
import { ErrorBox, Notice, TaskView, usageLine, useAction } from "../ui.tsx";

export type TalkKind = "dig" | "targets" | "preferences";

interface Line {
  who: "ai" | "you";
  text: string;
  /** A note about a save or skip, sent so the AI knows, shown small. */
  note?: boolean;
}

interface Undo {
  scope: "profile" | "usual" | "search";
  search?: string;
  n: number;
}

interface CheckedSave {
  save: Record<string, unknown> & { kind: string };
  preview: string[];
  problem?: string;
  warning?: string;
}

interface Turn {
  say: string;
  question: string;
  choices: string[];
  saves: CheckedSave[];
  done: boolean;
}

type SaveState = { state: "open" } | { state: "saved"; undo?: Undo; search?: string } | { state: "skipped" } | { state: "undone" };

interface Kept {
  lines: Line[];
  turn?: Turn;
  states: SaveState[];
  task?: string;
  /** Tokens and cost so far, as the provider reported them. */
  used?: string;
}

export interface TalkProps {
  who: Who;
  kind: TalkKind;
  entry?: string;
  newSearch?: boolean;
  /** What this conversation is for, shown before it starts. */
  intro: string;
  /** A new search was saved: open it. */
  onSearch?: (id: string) => void;
}

/** Where this tab keeps the conversation: a dig belongs to the person, the others to the search they're about. */
const keyFor = (p: TalkProps) => `ojs.talk|${p.who.person}|${p.kind === "dig" || p.newSearch ? "" : (p.who.search ?? "")}|${p.kind}|${p.entry ?? ""}|${p.newSearch ? "new" : ""}`;

function load(key: string): Kept {
  try {
    const k = JSON.parse(sessionStorage.getItem(key) ?? "null") as Kept | null;
    if (k && Array.isArray(k.lines)) return k;
  } catch {
    // start afresh
  }
  return { lines: [], states: [] };
}

/** What the AI said, as one message: its reply and its question. */
const aiText = (t: Turn) => [t.say, t.question].filter(Boolean).join("\n\n");

const SAVE_TITLE: Record<string, string> = {
  bullets: "Add to your profile",
  correct: "Change your profile",
  search: "Start this search",
  titles: "Job titles for this search",
  fit: "How well your profile backs this search",
  prefs: "What you want",
};

export function Talk(props: TalkProps) {
  const { who, kind } = props;
  const key = keyFor(props);
  const [kept, setKept] = useState<Kept>(() => load(key));
  const [answer, setAnswer] = useState("");
  const [error, setError] = useState<unknown>();
  const act = useAction();
  const box = useRef<HTMLTextAreaElement>(null);

  const keep = (next: Kept) => {
    setKept(next);
    sessionStorage.setItem(key, JSON.stringify(next));
  };

  const body = (extra: Record<string, unknown>) => ({
    person: who.person,
    ...(who.search && !props.newSearch && kind !== "dig" ? { search: who.search } : {}),
    kind,
    ...(props.entry ? { entry: props.entry } : {}),
    ...(props.newSearch ? { newSearch: true } : {}),
    ...extra,
  });

  /** Sends the conversation so far for the AI's next turn. */
  const ask = (lines: Line[], finishing = false) => {
    setError(undefined);
    post<{ task: string }>("/api/talk", body({ lines: lines.map(({ who, text }) => ({ who, text })), ...(finishing ? { finishing: true } : {}) })).then(
      (r) => keep({ ...kept, lines, task: r.task }),
      (e) => {
        setError(e);
        keep({ ...kept, lines });
      },
    );
  };

  const ended = (task: Task) => {
    if (task.status !== "done") {
      setError(new Error(task.status === "stopped" ? "Stopped. Send your answer again when you're ready." : (task.error ?? "The AI didn't answer.")));
      keep({ ...kept, task: undefined });
      return;
    }
    const turn = task.result as Turn;
    const used = usageLine(task);
    keep({ lines: [...kept.lines, { who: "ai", text: aiText(turn) }], turn, states: turn.saves.map(() => ({ state: "open" })), ...(used ? { used } : {}) });
    setTimeout(() => box.current?.focus(), 0);
  };

  /** Their answer, with a note of any saves they left open (so the AI doesn't think they were saved). */
  const send = (text: string) => {
    const t = text.trim();
    if (!t) return;
    const open = (kept.turn?.saves ?? []).filter((_, i) => kept.states[i]?.state === "open");
    const lines: Line[] = [...kept.lines, ...(open.length ? [{ who: "you" as const, text: `(Not saved yet: ${open.map((s) => SAVE_TITLE[s.save.kind]?.toLowerCase()).join(", ")})`, note: true }] : []), { who: "you", text: t }];
    setAnswer("");
    ask(lines);
  };

  const setState = (i: number, s: SaveState, note: string) => {
    const states = kept.states.slice();
    states[i] = s;
    keep({ ...kept, states, lines: [...kept.lines, { who: "you", text: note, note: true }] });
  };

  const save = (i: number) =>
    act.run(async () => {
      const c = kept.turn!.saves[i]!;
      const r = await post<{ undo?: Undo; search?: string }>("/api/talk/save", body({ save: c.save }));
      setState(i, { state: "saved", ...(r.undo ? { undo: r.undo } : {}), ...(r.search ? { search: r.search } : {}) }, `(Saved: ${c.preview.join(" ")})`);
    });

  const skip = (i: number) => {
    const c = kept.turn!.saves[i]!;
    setState(i, { state: "skipped" }, `(Didn't save: ${c.preview.join(" ")})`);
  };

  const undo = (i: number) =>
    act.run(async () => {
      const s = kept.states[i];
      if (s?.state !== "saved" || !s.undo) return;
      await post("/api/talk/undo", { person: who.person, undo: s.undo });
      setState(i, { state: "undone" }, "(Undid that save.)");
    });

  const restart = () => {
    sessionStorage.removeItem(key);
    setKept({ lines: [], states: [] });
    setError(undefined);
  };

  const running = Boolean(kept.task);
  const turn = kept.turn;
  const finished = turn?.done && !running;

  return (
    <div className="talk">
      {kept.lines.length === 0 && !running && (
        <section className="card">
          <p>{props.intro}</p>
          <p className="small">Each answer goes to your AI provider. Nothing is written to your profile until you press Save on it, and every save can be undone.</p>
          <div className="actions">
            <button type="button" onClick={() => ask([])}>
              Start
            </button>
          </div>
        </section>
      )}

      {kept.lines.length > 0 && (
        <ol className="chat" aria-label="The conversation">
          {kept.lines.map((l, i) =>
            l.note ? (
              <li key={i} className="note">
                {l.text.replace(/^\(|\)$/g, "")}
              </li>
            ) : (
              <li key={i} className={l.who}>
                <span className="visually-hidden">{l.who === "ai" ? "The AI: " : "You: "}</span>
                {l.text.split("\n\n").map((p, j) => (
                  <p key={j}>{p}</p>
                ))}
              </li>
            ),
          )}
        </ol>
      )}

      {running && <TaskView id={kept.task!} onEnd={ended} hint="The AI reads your profile before each answer, so it often takes 20 to 60 seconds." />}

      {!running && turn && turn.saves.length > 0 && (
        <section aria-label="To save">
          {turn.saves.map((c, i) => (
            <SaveCard key={`${kept.lines.length}-${i}`} c={c} state={kept.states[i] ?? { state: "open" }} busy={act.busy} onSave={() => save(i)} onSkip={() => skip(i)} onUndo={() => undo(i)} onSearch={props.onSearch} />
          ))}
        </section>
      )}

      <ErrorBox error={error ?? act.error} />

      {!running && kept.lines.length > 0 && !finished && (
        <form
          className="answer"
          onSubmit={(e) => {
            e.preventDefault();
            send(answer);
          }}
        >
          {turn && turn.choices.length > 0 && (
            <div className="choices">
              {turn.choices.map((c) => (
                <button key={c} type="button" className="secondary" onClick={() => send(c)}>
                  {c}
                </button>
              ))}
            </div>
          )}
          <label htmlFor="answer">Your answer</label>
          <textarea
            id="answer"
            ref={box}
            rows={4}
            value={answer}
            maxLength={4000}
            onChange={(e) => setAnswer(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
                e.preventDefault();
                send(answer);
              }
            }}
          />
          <p className="small">Say it however it comes; rough is fine. Press Ctrl+Enter (or ⌘+Enter) to send.</p>
          <div className="actions">
            <button type="submit" disabled={!answer.trim()}>
              Send
            </button>
            <button type="button" className="quiet" onClick={() => ask(kept.lines, true)}>
              Finish for now
            </button>
          </div>
        </form>
      )}

      {finished && (
        <Notice kind="success">
          <p>That's this conversation done. Anything you saved is in your files.</p>
          <div className="actions">
            <button type="button" className="secondary" onClick={restart}>
              Start a new conversation
            </button>
          </div>
        </Notice>
      )}

      {kept.lines.length > 0 && (
        <p className="small">
          {kept.used ? `${kept.used} ` : ""}
          {!finished && (
            <button type="button" className="link" onClick={restart}>
              Clear this conversation and start again
            </button>
          )}
        </p>
      )}
    </div>
  );
}

function SaveCard({
  c,
  state,
  busy,
  onSave,
  onSkip,
  onUndo,
  onSearch,
}: {
  c: CheckedSave;
  state: SaveState;
  busy: boolean;
  onSave: () => void;
  onSkip: () => void;
  onUndo: () => void;
  onSearch?: (id: string) => void;
}) {
  const [first, ...rest] = c.preview;
  return (
    <section className={`card proposal ${state.state}`} aria-label={SAVE_TITLE[c.save.kind]}>
      <h2>{SAVE_TITLE[c.save.kind] ?? "Save"}</h2>
      {c.preview.length > 0 && (
        <>
          {first && <p className="small">{first}</p>}
          {rest.length > 0 && (
            <ul className="lines">
              {rest.map((l, i) => (
                <li key={i}>{l}</li>
              ))}
            </ul>
          )}
        </>
      )}
      {c.problem && <p className="error-text">This can't be saved as it is: {c.problem} Say so in your answer, and the AI will try again.</p>}
      {c.warning && <p className="small">Worth knowing: {c.warning}</p>}
      {state.state === "open" && !c.problem && (
        <div className="actions">
          <button type="button" disabled={busy} onClick={onSave}>
            Save
          </button>
          <button type="button" className="secondary" disabled={busy} onClick={onSkip}>
            Don't save
          </button>
        </div>
      )}
      {state.state === "saved" && (
        <div className="actions">
          <span className="done-text">Saved</span>
          {state.undo && (
            <button type="button" className="quiet" disabled={busy} onClick={onUndo}>
              Undo
            </button>
          )}
          {state.search && onSearch && (
            <button type="button" onClick={() => onSearch(state.search!)}>
              Open this search
            </button>
          )}
        </div>
      )}
      {state.state === "skipped" && <p className="small">Not saved.</p>}
      {state.state === "undone" && <p className="small">Saved, then undone.</p>}
    </section>
  );
}

/** The conversation's heading, worked out by the server from what it's about. */
export function useTalkTitle(p: Pick<TalkProps, "who" | "kind" | "entry" | "newSearch">): string | undefined {
  const [title, setTitle] = useState<string>();
  useEffect(() => {
    get<{ title: string }>("/api/talk", {
      person: p.who.person,
      search: p.newSearch ? undefined : p.who.search,
      kind: p.kind,
      entry: p.entry,
      new: p.newSearch ? "1" : undefined,
    }).then((r) => setTitle(r.title), () => undefined);
  }, [p.who.person, p.who.search, p.kind, p.entry, p.newSearch]);
  return title;
}
