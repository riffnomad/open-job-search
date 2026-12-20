/**
 * Short notes after applying: a check-in, a thank-you, an answer to them, a
 * withdrawal. The AI drafts one from what's recorded and what they want in
 * it; they check it, copy it, send it themselves and say so here.
 */
import { useEffect, useRef, useState } from "react";
import { ErrorBox, Notice, useAction } from "../ui.tsx";
import { type Ctx, costLine, DraftLines, type NoteKind, type NoteView, send, THE, useTask } from "./draft.tsx";
import type { NoteWanted, Save, TrackView } from "./tracking.tsx";

const WRITE: [NoteKind, string][] = [
  ["checkin", "A check-in"],
  ["thanks", "A thank-you"],
  ["reply", "An answer to them"],
  ["withdraw", "A note to withdraw"],
];

const TOLD: Record<NoteKind, { ask: string; hint: string; needed?: boolean }> = {
  checkin: { ask: "Anything new to tell them, or a question to ask? (optional)", hint: "A reason to write gets more answers than “any news?”. Without one, it asks what happens next." },
  thanks: { ask: "One thing from the conversation you'd like to mention", hint: "Something they said, or you talked about. It's what makes a thank-you yours.", needed: true },
  reply: { ask: "What do you want to tell them?", hint: "In your own words, as roughly as you like. Nothing is agreed to unless you say it here.", needed: true },
  withdraw: { ask: "A reason, if you'd like to give one (optional)", hint: "You don't owe them one." },
};

function NoteForm({ c, t, want, was, start, busy, close }: { c: Ctx; t: TrackView; want: NoteWanted; was?: NoteView; start: (f: () => Promise<{ task: string }>) => void; busy: boolean; close: () => void }) {
  const { kind } = want;
  const held = t.stages.filter((s) => s.doneAt);
  const [stage, setStage] = useState(want.stage ?? was?.stage ?? (kind === "thanks" ? (held.at(-1)?.id ?? "") : ""));
  const [to, setTo] = useState(was?.to ?? t.people[0] ?? "");
  const [told, setTold] = useState(was?.told ?? "");
  const [message, setMessage] = useState(was?.message ?? "");
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => heading.current?.focus(), []);
  const say = TOLD[kind];
  return (
    <form
      className="card"
      onSubmit={(e) => {
        e.preventDefault();
        start(() => send<{ task: string }>(c, "note", { kind, stage, to, told, message }));
      }}
    >
      <h3 ref={heading} tabIndex={-1}>
        {WRITE.find(([k]) => k === kind)![1]}
      </h3>
      <div className="fields">
        {(kind === "checkin" || kind === "thanks") && held.length > 0 && (
          <div className="field">
            <label htmlFor="note-stage">What's it about?</label>
            <select id="note-stage" value={stage} onChange={(e) => setStage(e.target.value)}>
              {kind === "checkin" && <option value="">The application</option>}
              {held.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
          </div>
        )}
        <div className="field">
          <label htmlFor="note-to">Who's it to? (optional)</label>
          <input type="text" id="note-to" value={to} maxLength={300} list="note-people" onChange={(e) => setTo(e.target.value)} />
          <datalist id="note-people">
            {t.people.map((p) => (
              <option key={p} value={p} />
            ))}
          </datalist>
        </div>
      </div>
      {kind === "reply" && (
        <>
          <label htmlFor="note-message">Their message, pasted here (optional)</label>
          <textarea id="note-message" rows={5} value={message} maxLength={4000} onChange={(e) => setMessage(e.target.value)} />
        </>
      )}
      <label htmlFor="note-told">{say.ask}</label>
      <textarea id="note-told" rows={3} value={told} maxLength={2000} required={say.needed} aria-describedby="note-told-hint" onChange={(e) => setTold(e.target.value)} />
      <p className="small" id="note-told-hint">
        {say.hint}
      </p>
      <p className="small">One AI call, or two when the first try has something to fix. {costLine(c.app.noteCost)} It goes to your AI with what's recorded about this application{kind === "withdraw" ? "" : " and your profile's experience"}.</p>
      <div className="actions">
        <button type="submit" disabled={busy}>
          Write the draft
        </button>
        <button type="button" className="secondary" disabled={busy} onClick={close}>
          Cancel
        </button>
      </div>
    </form>
  );
}

/** Drafts waiting to be sent, and a place to start one. */
export function Notes({ c, t, save, busy, want, setWant }: { c: Ctx; t: TrackView; save: Save; busy: boolean; want?: NoteWanted; setWant: (w?: NoteWanted) => void }) {
  const [unanswered, setUnanswered] = useState<string[]>([]);
  const task = useTask((done) => {
    if (done.status === "done") {
      setWant(undefined);
      setUnanswered((done.result as { unanswered?: string[] } | undefined)?.unanswered ?? []);
    }
    c.reload();
  });
  const sending = useAction();
  const ended = t.state === "ended";
  const can = (k: NoteKind) => !ended || k === "thanks" || k === "reply";
  const drafts = c.app.notes.filter((n) => can(n.kind));
  const started = t.events.map((e) => e.kind).lastIndexOf("reopen");
  const withdrew = !ended && t.events.slice(started + 1).some((e) => e.kind === "note-sent" && e.note === "withdraw");
  return (
    <>
      {withdrew && (
        <Notice>
          <p>You've sent a note to withdraw. Is that the end of this one?</p>
          <div className="actions">
            <button type="button" className="secondary" disabled={busy} onClick={() => void save({ kind: "end", outcome: "withdrew" })}>
              Yes, I've withdrawn
            </button>
          </div>
        </Notice>
      )}
      {want && can(want.kind) ? (
        <NoteForm key={`${want.kind}-${want.stage ?? ""}`} c={c} t={t} want={want} was={drafts.find((n) => n.kind === want.kind && (!want.stage || n.stage === want.stage))} start={task.start} busy={task.busy} close={() => setWant(undefined)} />
      ) : (
        <fieldset className="record">
          <legend>Write to them</legend>
          <div className="buttons">
            {WRITE.filter(([k]) => can(k)).map(([k, say]) => (
              <button type="button" className="secondary" key={k} disabled={task.busy} onClick={() => setWant({ kind: k })}>
                {say}
              </button>
            ))}
          </div>
        </fieldset>
      )}
      <ErrorBox error={task.error} />
      {task.view}
      {drafts
        .filter((n) => n.kind !== want?.kind)
        .map((n) => {
          const about = t.stages.find((s) => s.id === n.stage)?.name;
          return (
            <section key={n.kind} aria-label={`Draft of ${THE[n.kind]}`}>
              <h3>
                {`Your draft of ${THE[n.kind]}`}
                {about ? ` after “${about}”` : ""}
              </h3>
              {n.kind === "reply" && unanswered.length > 0 && (
                <Notice kind="warning">
                  <p>They also asked about this, and you haven't said what to answer, so the draft leaves it out: {unanswered.join("; ")}.</p>
                </Notice>
              )}
              <DraftLines
                c={c}
                kind={n.kind}
                draft={n}
                finish={
                  <button type="button" disabled={busy || sending.busy} onClick={() => void sending.run(() => save({ kind: "note-sent", note: n.kind, version: n.version, ...(n.stage ? { stage: n.stage } : {}), ...(n.to ? { to: n.to } : {}) }))}>
                    I've sent it
                  </button>
                }
              />
              <div className="actions">
                <button type="button" className="quiet" disabled={task.busy} onClick={() => setWant({ kind: n.kind, ...(n.stage ? { stage: n.stage } : {}) })}>
                  Start it again…
                </button>
              </div>
            </section>
          );
        })}
    </>
  );
}
