/**
 * Step 8: what's happened to one application since it was sent, and what's
 * due across the search. They record what happened, with the day; every entry
 * can be taken back, and nothing is ever sent or ended for them.
 */
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Dialog, Heading, Modal, ModalOverlay } from "react-aria-components";
import { get, post, type DueItem } from "../api.ts";
import type { Who } from "../main.tsx";
import type { NoteKind } from "./draft.tsx";
import { ErrorBox, isStale, Loading, Notice, plural, Tag, type TagKind, Title, useAction, useLoad } from "../ui.tsx";
import { day, dueSays, eventSays, OUTCOME, STATUS, type Outcome, type StageStatus, type TrackEvent } from "../words.ts";
import { MessagesDue } from "./messages.tsx";

export type Due = DueItem & { now: boolean; at?: string };

interface Stage {
  id: string;
  name: string;
  type?: string;
  status: StageStatus;
  on?: string;
  heardBy?: string;
  doneAt?: string;
  with?: string;
  format?: string;
  note?: string;
  addedLater: boolean;
}

export interface TrackView {
  state: "drafting" | "sent" | "in-process" | "offer" | "ended";
  sent: { at: string; how: string }[];
  stages: Stage[];
  planGiven: boolean;
  offer?: { at: string; deadline?: string; note?: string };
  ended?: { at: string; outcome: Outcome; reason?: string };
  contacts: string[];
  /** Everyone they could write to there: contacts, whoever replied, people they know. */
  people: string[];
  adClosed: boolean;
  due: Due[];
  events: TrackEvent[];
  seen: number;
}

const TYPES: [string, string][] = [
  ["screen", "A first call"],
  ["assessment", "A task or test"],
  ["interview", "An interview"],
  ["presentation", "A presentation"],
  ["final", "The final round"],
  ["references", "References"],
  ["other", "Something else"],
];

const p2 = (n: number) => String(n).padStart(2, "0");
const todayIs = () => {
  const d = new Date();
  return `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`;
};
/** Core notes "on their own" when they didn't say how. */
const howSent = (how: string) => (how === "on their own" ? "on your own" : how);
export const upper = (s: string) => `${s[0]!.toUpperCase()}${s.slice(1)}`;

/** A note they've asked to write. */
export interface NoteWanted {
  kind: NoteKind;
  stage?: string;
}

export type Save = (event: Record<string, unknown>) => Promise<boolean>;

// ---- Fields ----

/** The day something happened: today unless they change it, never one still to come. */
export function When({ id, label, value, set, hint }: { id: string; label: string; value: string; set: (s: string) => void; hint?: string }) {
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <input type="date" id={id} value={value} max={todayIs()} required aria-describedby={hint ? `${id}-hint` : undefined} onChange={(e) => set(e.target.value)} />
      {hint && (
        <span className="hint" id={`${id}-hint`}>
          {hint}
        </span>
      )}
    </div>
  );
}

export function Day({ id, label, value, set }: { id: string; label: string; value: string; set: (s: string) => void }) {
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <input type="date" id={id} value={value} onChange={(e) => set(e.target.value)} />
    </div>
  );
}

function Time({ id, value, set }: { id: string; value: string; set: (s: string) => void }) {
  return (
    <div className="field">
      <label htmlFor={id}>Time (optional)</label>
      <input type="time" id={id} value={value} onChange={(e) => set(e.target.value)} />
    </div>
  );
}

function Words({ id, label, value, set, max = 300, required }: { id: string; label: string; value: string; set: (s: string) => void; max?: number; required?: boolean }) {
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <input type="text" id={id} value={value} maxLength={max} required={required} onChange={(e) => set(e.target.value)} />
    </div>
  );
}

function Form({ title, busy, error, save, submit = "Save", cancel, children }: { title: string; busy: boolean; error: unknown; save: () => void; submit?: string; cancel: () => void; children: ReactNode }) {
  return (
    <form
      className="card"
      onSubmit={(e) => {
        e.preventDefault();
        save();
      }}
    >
      <h3>{title}</h3>
      {children}
      <ErrorBox error={error} />
      <div className="actions">
        <button type="submit" disabled={busy}>
          {submit}
        </button>
        <button type="button" className="secondary" onClick={cancel}>
          Cancel
        </button>
      </div>
    </form>
  );
}

// ---- What's due ----

/** What they can do about something due, in one press each. Nothing here sends anything. */
function DueActions({ d, job, save, busy, href, write }: { d: Due; job: number; save: Save; busy: boolean; href?: string; write?: (w: NoteWanted) => void }) {
  const stage = d.stage ? { stage: d.stage.id } : {};
  const button = (label: string, event: Record<string, unknown>, quiet = false) => (
    <button type="button" className={quiet ? "quiet" : "secondary"} disabled={busy} onClick={() => void save(event)}>
      {label}
    </button>
  );
  const open = href && (
    <a className="btn secondary" href={href}>
      {d.kind === "how-did-it-go" ? "Say how it went" : d.nobody ? "Add someone" : "Open it"}
    </a>
  );
  switch (d.kind) {
    case "checkin":
    case "thanks":
      return (
        <>
          {!d.nobody &&
            (write ? (
              <button type="button" onClick={() => write({ kind: d.kind as NoteKind, ...stage })}>
                Draft it
              </button>
            ) : (
              href && (
                <a className="btn" href={`${href}/note/${d.kind}${d.stage ? `/${d.stage.id}` : ""}`}>
                  Draft it
                </a>
              )
            ))}
          {d.kind === "checkin" && d.nobody ? open : button("I've sent one", { kind: "note-sent", note: d.kind, ...stage })}
          {button("Not this time", { kind: "skip", due: d.kind, ...stage }, true)}
        </>
      );
    case "prepare":
      return (
        <>
          <a className="btn" href={`#/interviews/${job}/${d.stage!.id}`}>
            Get ready
          </a>
          {button("I know, thanks", { kind: "skip", due: "prepare", ...stage })}
        </>
      );
    case "ask-no-reply":
      return (
        <>
          {button("Keep waiting", { kind: "skip", due: "ask-no-reply" })}
          {button("Stop waiting", { kind: "end", outcome: "no-reply" }, true)}
        </>
      );
    case "offer-deadline":
      return (
        <a className="btn" href={`#/offers/${job}`}>
          Go through the offer
        </a>
      );
    default:
      return open ? <>{open}</> : null;
  }
}

function DueNote({ d }: { d: Due }) {
  return d.to.length > 0 && (d.kind === "checkin" || d.kind === "thanks") ? <p className="small">You could write to {d.to.join(", or ")}. You send it yourself.</p> : null;
}

// ---- Recording ----

type Adding = "reply" | "stage" | "stages" | "offer" | "end" | "contact" | "note";

const ADD: [Adding, string][] = [
  ["reply", "They replied"],
  ["stage", "An interview or other stage"],
  ["stages", "All the stages at once"],
  ["offer", "An offer"],
  ["end", "It's ended"],
  ["contact", "Someone to write to"],
  ["note", "A note"],
];

function Record({ what, save, busy, error, close, offer }: { what: Adding; save: Save; busy: boolean; error: unknown; close: () => void; offer: boolean }) {
  const [at, setAt] = useState(todayIs());
  const [a, setA] = useState("");
  const [note, setNote] = useState("");
  const [type, setType] = useState("");
  const [on, setOn] = useState("");
  const [time, setTime] = useState("");
  const [format, setFormat] = useState("");
  const form = (title: string, event: () => Record<string, unknown>, children: ReactNode) => (
    <Form title={title} busy={busy} error={error} cancel={close} save={() => void save({ at, ...event() }).then((ok) => ok && close())}>
      {children}
    </Form>
  );
  const noteField = <Words id="rec-note" label="Anything to remember? (optional)" value={note} set={setNote} max={1000} />;
  switch (what) {
    case "reply":
      return form(
        "They replied",
        () => ({ kind: "reply", from: a, note }),
        <div className="fields">
          <When id="rec-at" label="Which day?" value={at} set={setAt} />
          <Words id="rec-from" label="Who from? (optional)" value={a} set={setA} />
          {noteField}
        </div>,
      );
    case "stage":
      return form(
        "An interview or other stage",
        () => ({ kind: "stage-add", name: a, ...(type ? { type } : {}), ...(on ? { on: time ? `${on}T${time}` : on } : {}), format, note }),
        <>
          <div className="fields">
            <Words id="rec-name" label="What do they call it?" value={a} set={setA} max={120} required />
            <div className="field">
              <label htmlFor="rec-type">What kind is it? (optional)</label>
              <select id="rec-type" value={type} onChange={(e) => setType(e.target.value)}>
                <option value="">Not sure</option>
                {TYPES.map(([v, say]) => (
                  <option key={v} value={v}>
                    {say}
                  </option>
                ))}
              </select>
            </div>
            <Day id="rec-on" label="When is it? (if it's booked)" value={on} set={setOn} />
            <Time id="rec-time" value={time} set={setTime} />
            <Words id="rec-format" label="Phone, video, on site? (optional)" value={format} set={setFormat} max={100} />
            {noteField}
          </div>
          <When id="rec-at" label="Which day did you hear about it?" value={at} set={setAt} />
        </>,
      );
    case "stages":
      return form(
        "All the stages at once",
        () => ({ kind: "plan", stages: a.split("\n").map((x) => x.trim()).filter(Boolean) }),
        <>
          <label htmlFor="rec-stages">The stages they told you about, in order, one to a line</label>
          <textarea id="rec-stages" rows={5} value={a} maxLength={2400} required placeholder={"Call with the recruiter\nInterview with the team\nFinal interview"} onChange={(e) => setA(e.target.value)} />
          <When id="rec-at" label="Which day did they tell you?" value={at} set={setAt} />
        </>,
      );
    case "offer":
      return form(
        offer ? "The offer changed" : "You have an offer",
        () => ({ kind: "offer", ...(on ? { deadline: on } : {}), note }),
        <>
          <p className="small">Take your time: nothing here is an answer to them. Once it's saved, you can go through the pay and terms.</p>
          <div className="fields">
            <When id="rec-at" label="Which day?" value={at} set={setAt} />
            <Day id="rec-deadline" label="When do they need an answer by? (if they said)" value={on} set={setOn} />
            {noteField}
          </div>
        </>,
      );
    case "end":
      return form(
        "It's ended",
        () => ({ kind: "end", outcome: type, reason: note }),
        <div className="fields">
          <div className="field">
            <label htmlFor="rec-outcome">How did it end?</label>
            <select id="rec-outcome" value={type} required onChange={(e) => setType(e.target.value)}>
              <option value="">Choose one</option>
              {(Object.keys(OUTCOME) as Outcome[]).map((o) => (
                <option key={o} value={o}>
                  {OUTCOME[o]}
                </option>
              ))}
            </select>
          </div>
          <When id="rec-at" label="Which day?" value={at} set={setAt} />
          <Words id="rec-reason" label="Why, if you know? (optional)" value={note} set={setNote} max={1000} />
        </div>,
      );
    case "contact":
      return form("Someone to write to", () => ({ kind: "contact", who: a }), <Words id="rec-who" label="Their name, and how to reach them" value={a} set={setA} required />);
    case "note":
      return form(
        "A note",
        () => ({ kind: "note", text: a }),
        <>
          <label htmlFor="rec-text">What would you like to remember?</label>
          <textarea id="rec-text" rows={3} value={a} maxLength={1000} required onChange={(e) => setA(e.target.value)} />
        </>,
      );
  }
}

/** What can be recorded without opening the application; the rest needs its stages in view. */
const QUICK: Adding[] = ["reply", "stage", "offer", "end"];

/**
 * "What happened?" on a card in the list or the board: the same forms as the
 * application's own page. Where the card sits follows from what's recorded.
 */
export function Happened({ who, app, onDone, onStale }: { who: Who; app: { roleId: number; title: string; company: string; seen: number; offer: boolean }; onDone: (said: string) => void; onStale: () => void }) {
  const [open, setOpen] = useState(false);
  const [what, setWhat] = useState<Adding>();
  const form = useRef<HTMLDivElement>(null);
  const a = useAction();
  useEffect(() => {
    if (what) form.current?.querySelector<HTMLElement>("input, select, textarea")?.focus();
  }, [what]);
  const close = () => {
    setOpen(false);
    setWhat(undefined);
    a.clear();
  };
  const save: Save = async (event) => {
    const r = await a.run(() => post<TrackView>(`/api/applications/${app.roleId}/track`, { person: who.person, search: who.search, seen: app.seen, event }));
    if (r) onDone(`Saved. ${app.company}: ${eventSays(r.events.at(-1)!, r.stages)}.`);
    return !!r;
  };
  return (
    <>
      <button type="button" className="secondary" aria-label={`What happened? ${app.title} at ${app.company}`} onClick={() => setOpen(true)}>
        What happened?
      </button>
      {/* A press outside doesn't close it: they may have typed something. Escape and Cancel do. */}
      <ModalOverlay className="overlay" isOpen={open} onOpenChange={(o) => !o && close()}>
        <Modal>
          <Dialog className="dialog tall">
            <Heading slot="title">What happened?</Heading>
            <p className="small">
              {app.title}, {app.company}
            </p>
            {what ? (
              <div ref={form}>
                <Record key={what} what={what} save={save} busy={a.busy} error={a.error} close={close} offer={app.offer} />
                {isStale(a.error) && (
                  <div className="actions">
                    <button
                      type="button"
                      className="secondary"
                      onClick={() => {
                        close();
                        onStale();
                      }}
                    >
                      Reload
                    </button>
                  </div>
                )}
              </div>
            ) : (
              <>
                <div className="choices">
                  {ADD.filter(([k]) => QUICK.includes(k)).map(([k, say]) => (
                    <button type="button" className="secondary" key={k} onClick={() => setWhat(k)}>
                      {k === "offer" && app.offer ? "The offer changed" : say}
                    </button>
                  ))}
                </div>
                <p className="small">
                  For how a stage went, a note, or to take something back, <a href={`#/applications/${app.roleId}`}>open the application</a>.
                </p>
                <div className="actions">
                  <button type="button" className="secondary" onClick={close}>
                    Cancel
                  </button>
                </div>
              </>
            )}
          </Dialog>
        </Modal>
      </ModalOverlay>
    </>
  );
}

// ---- Stages ----

const KIND: Record<StageStatus, TagKind> = { planned: "neutral", booked: "info", done: "info", passed: "good", "not-passed": "caution", skipped: "neutral", cancelled: "neutral" };

/** What changed about a stage: booked, done, how it went, or its name. */
function ChangeStage({ s, save, busy, error, close }: { s: Stage; save: Save; busy: boolean; error: unknown; close: () => void }) {
  const asked = s.status === "booked" && s.on !== undefined && s.on.slice(0, 10) <= todayIs();
  const [what, setWhat] = useState<StageStatus | "details">(asked ? "done" : s.status === "planned" ? "booked" : s.status === "done" ? "passed" : "booked");
  const [at, setAt] = useState(asked ? s.on!.slice(0, 10) : todayIs());
  const [on, setOn] = useState(s.on?.slice(0, 10) ?? "");
  const [time, setTime] = useState(s.on?.slice(11) ?? "");
  const [heardBy, setHeardBy] = useState("");
  const [name, setName] = useState(s.name);
  const [type, setType] = useState(s.type ?? "");
  const [who, setWho] = useState(s.with ?? "");
  const [format, setFormat] = useState(s.format ?? "");
  const [note, setNote] = useState(s.note ?? "");
  const details = { ...(who.trim() !== (s.with ?? "") ? { with: who } : {}), ...(format.trim() !== (s.format ?? "") ? { format } : {}), ...(note.trim() !== (s.note ?? "") ? { note } : {}) };
  const event = (): Record<string, unknown> =>
    what === "details"
      ? { kind: "stage-edit", id: s.id, name, ...(type ? { type } : {}), ...details }
      : what === "booked"
        ? { kind: "stage", id: s.id, status: what, on: time ? `${on}T${time}` : on, ...details }
        : { kind: "stage", id: s.id, status: what, at, ...(what === "done" && heardBy ? { heardBy } : {}) };
  return (
    <Form title={s.name} busy={busy} error={error} cancel={close} save={() => void save(event()).then((ok) => ok && close())}>
      <div className="field">
        <label htmlFor={`st-${s.id}`}>What's changed?</label>
        <select id={`st-${s.id}`} value={what} onChange={(e) => setWhat(e.target.value as StageStatus | "details")}>
          <option value="booked">{s.on ? "It's on a new day" : "It's booked"}</option>
          <option value="done">It's happened, and I'm waiting to hear</option>
          <option value="passed">I'm through to the next stage</option>
          <option value="not-passed">They're not taking me further</option>
          <option value="skipped">It's being skipped</option>
          <option value="cancelled">It's cancelled</option>
          <option value="details">Its name or details</option>
        </select>
      </div>
      <div className="fields">
        {what === "booked" && (
          <>
            <div className="field">
              <label htmlFor={`st-on-${s.id}`}>Which day is it?</label>
              <input type="date" id={`st-on-${s.id}`} value={on} required onChange={(e) => setOn(e.target.value)} />
            </div>
            <Time id={`st-time-${s.id}`} value={time} set={setTime} />
          </>
        )}
        {what === "details" && (
          <>
            <Words id={`st-name-${s.id}`} label="Its name" value={name} set={setName} max={120} required />
            <div className="field">
              <label htmlFor={`st-type-${s.id}`}>What kind is it?</label>
              <select id={`st-type-${s.id}`} value={type} onChange={(e) => setType(e.target.value)}>
                {!s.type && <option value="">Not sure</option>}
                {TYPES.map(([v, say]) => (
                  <option key={v} value={v}>
                    {say}
                  </option>
                ))}
              </select>
            </div>
          </>
        )}
        {(what === "booked" || what === "details") && (
          <>
            <Words id={`st-with-${s.id}`} label="Who's it with? (optional)" value={who} set={setWho} />
            <Words id={`st-format-${s.id}`} label="Phone, video, on site? (optional)" value={format} set={setFormat} max={100} />
            <Words id={`st-note-${s.id}`} label="Anything to remember? (optional)" value={note} set={setNote} max={1000} />
          </>
        )}
        {what !== "booked" && what !== "details" && <When id={`st-at-${s.id}`} label={what === "done" ? "Which day was it?" : "Which day?"} value={at} set={setAt} />}
        {what === "done" && <Day id={`st-heard-${s.id}`} label="When did they say you'd hear? (if they did)" value={heardBy} set={setHeardBy} />}
      </div>
      {what === "not-passed" && <p className="small">If that's the end of it, record “It's ended” as well.</p>}
    </Form>
  );
}

function Stages({ t, job, save, busy, error, clear }: { t: TrackView; job: number; save: Save; busy: boolean; error: unknown; clear: () => void }) {
  const [changing, setChanging] = useState<string>();
  const ended = t.state === "ended";
  return (
    <div className="card">
      <h3>Stages</h3>
      <ol className="stages">
        {t.stages.map((s, i) => (
          <li key={s.id}>
            <div className="stage">
              <div>
                <p>
                  <b>{s.name}</b> <Tag kind={KIND[s.status]}>{STATUS[s.status]}</Tag>
                </p>
                {(s.status === "booked" && s.on) || s.with || s.format ? <p className="small">{[s.status === "booked" && s.on ? day(s.on) : "", s.format, s.with && `with ${s.with}`].filter(Boolean).join(" · ")}</p> : null}
                {s.status === "done" && <p className="small">{[s.doneAt && `It was on ${day(s.doneAt)}.`, s.heardBy && `They said you'd hear by ${day(s.heardBy)}.`].filter(Boolean).join(" ")}</p>}
                {s.note && <p className="small">{s.note}</p>}
                {(s.doneAt || (!ended && (s.status === "booked" || s.status === "planned"))) && (
                  <p className="small">
                    <a href={`#/interviews/${job}/${s.id}`}>
                      {s.doneAt ? "What you remember of it" : "Get ready for it"}
                      <span className="visually-hidden">: {s.name}</span>
                    </a>
                  </p>
                )}
              </div>
              {!ended && changing !== s.id && (
                <div className="buttons">
                  {i > 0 && (
                    <button type="button" className="quiet" disabled={busy} aria-label={`Move ${s.name} earlier`} onClick={() => void save({ kind: "stage-move", id: s.id, after: t.stages[i - 2]?.id ?? null })}>
                      Earlier
                    </button>
                  )}
                  <button
                    type="button"
                    className="secondary"
                    aria-label={`Update ${s.name}`}
                    onClick={() => {
                      clear();
                      setChanging(s.id);
                    }}
                  >
                    Update
                  </button>
                </div>
              )}
            </div>
            {changing === s.id && <ChangeStage key={`${s.id}-${t.seen}`} s={s} save={save} busy={busy} error={error} close={() => setChanging(undefined)} />}
          </li>
        ))}
      </ol>
    </div>
  );
}

function where(t: TrackView): string {
  const sent = t.sent.at(-1);
  if (t.ended) return `${OUTCOME[t.ended.outcome]}, ${day(t.ended.at)}.`;
  if (t.offer) return `You have an offer${t.offer.deadline ? `. They need an answer by ${day(t.offer.deadline)}` : ""}.`;
  if (t.state === "in-process") return "They're talking to you.";
  return sent ? `Sent ${day(sent.at)} (${howSent(sent.how)}). No reply yet.` : "Not sent yet.";
}

/** One application since it was sent: where it stands, what's due, its stages, and everything recorded. */
export function Track({ who, id, write, onChange, notes }: { who: Who; id: number; write?: NoteWanted; onChange: () => void; notes: (n: { t: TrackView; save: Save; busy: boolean; want?: NoteWanted; setWant: (w?: NoteWanted) => void }) => ReactNode }) {
  const { data, error, reload } = useLoad(() => get<TrackView>(`/api/applications/${id}/track`, { person: who.person, search: who.search }), [who.person, who.search, id]);
  const [fresh, setFresh] = useState<TrackView>();
  const [adding, setAdding] = useState<Adding>();
  const [said, setSaid] = useState("");
  const [want, setWant] = useState(write);
  const a = useAction();
  const t = fresh ?? data;
  if (!t) return error ? <ErrorBox error={error} /> : <Loading />;
  const call = async (path: string, body: Record<string, unknown>, done: (n: TrackView) => string) => {
    setSaid("");
    const r = await a.run(() => post<TrackView>(`/api/applications/${id}/${path}`, { person: who.person, search: who.search, seen: t.seen, ...body }));
    if (!r) return false;
    setFresh(r);
    setSaid(done(r));
    onChange();
    return true;
  };
  const save: Save = (event) => call("track", { event }, (n) => (n.events.length ? `Saved. ${eventSays(n.events.at(-1)!, n.stages)}.` : "Saved."));
  const stale = (a.error as { status?: number } | undefined)?.status === 409;
  const due = t.due.filter((d) => d.now);
  const ended = t.state === "ended";
  return (
    <section className="section">
      <h2>What's happened</h2>
      <p>
        <b>{where(t)}</b>
      </p>
      {t.offer && !ended && !due.some((d) => d.kind === "offer-deadline") && (
        <div className="actions">
          <a className="btn" href={`#/offers/${id}`}>
            Go through the offer
          </a>
        </div>
      )}
      {t.ended?.reason && <p className="small">{t.ended.reason}</p>}
      {t.adClosed && !ended && <p className="small">The ad has closed since. That isn't a no: they may still be choosing.</p>}
      <p className="small" role="status">
        {said}
      </p>
      {stale && (
        <button
          type="button"
          className="secondary"
          onClick={() => {
            a.clear();
            setFresh(undefined);
            reload();
          }}
        >
          Reload
        </button>
      )}
      {due.map((d) => (
        <div className="notice info" key={`${d.kind}-${d.stage?.id ?? ""}`}>
          <p>{upper(dueSays(d))}</p>
          <DueNote d={d} />
          {d.kind === "how-did-it-go" && <p className="small">Choose Update beside it, below.</p>}
          {d.kind !== "how-did-it-go" && (
            <div className="actions">
              <DueActions d={d} job={id} save={save} busy={a.busy} write={setWant} />
              {d.nobody && (
                <button type="button" className="secondary" onClick={() => setAdding("contact")}>
                  Add someone
                </button>
              )}
            </div>
          )}
        </div>
      ))}
      {!adding && <ErrorBox error={a.error} />}
      {notes({ t, save, busy: a.busy, want, setWant })}
      {t.stages.length > 0 && <Stages t={t} job={id} save={save} busy={a.busy} error={undefined} clear={a.clear} />}
      {adding ? (
        <Record
          key={adding}
          what={adding}
          save={save}
          busy={a.busy}
          error={a.error}
          offer={!!t.offer}
          close={() => {
            a.clear();
            setAdding(undefined);
          }}
        />
      ) : ended ? (
        <div className="actions">
          <button type="button" className="secondary" disabled={a.busy} onClick={() => void save({ kind: "reopen" })}>
            It's started again
          </button>
        </div>
      ) : (
        <fieldset className="record">
          <legend>What's new?</legend>
          <div className="buttons">
            {ADD.map(([k, say]) => (
              <button
                type="button"
                className="secondary"
                key={k}
                onClick={() => {
                  a.clear();
                  setAdding(k);
                }}
              >
                {k === "offer" && t.offer ? "The offer changed" : say}
              </button>
            ))}
          </div>
        </fieldset>
      )}
      {t.contacts.length > 0 && <p className="small">People to write to: {t.contacts.join("; ")}.</p>}
      <details>
        <summary>Everything so far ({t.events.length + t.sent.length})</summary>
        <ul className="lines">
          {[...t.events].reverse().map((e, i) => (
            <li key={t.events.length - i}>
              <p>
                {eventSays(e, t.stages)} <span className="small">{day(e.at)}</span>
              </p>
              {i === 0 && (
                <button type="button" className="quiet" disabled={a.busy} onClick={() => void call("track/undo", {}, () => "Taken back.")}>
                  Take this back
                </button>
              )}
            </li>
          ))}
          {[...t.sent].reverse().map((s) => (
            <li key={s.at}>
              <p>
                You sent it ({howSent(s.how)}) <span className="small">{day(s.at)}</span>
              </p>
            </li>
          ))}
        </ul>
      </details>
    </section>
  );
}

// ---- Follow-ups ----

type Item = Due & { roleId: number; company: string; title: string; seen: number };

function DueCard({ item, who, onDone }: { item: Item; who: Who; onDone: (said: string) => void }) {
  const a = useAction();
  const save: Save = async (event) => {
    const r = await a.run(() => post<TrackView>(`/api/applications/${item.roleId}/track`, { person: who.person, search: who.search, seen: item.seen, event }));
    if (r) onDone(`${item.company}: ${eventSays(r.events.at(-1)!, r.stages)}.`);
    return !!r;
  };
  return (
    <li className="card">
      <h3>
        <a href={`#/applications/${item.roleId}`}>{item.title}</a>
      </h3>
      <p className="small">{item.company}</p>
      <p>{upper(dueSays(item))}</p>
      <DueNote d={item} />
      <ErrorBox error={a.error} />
      <div className="actions">
        <DueActions d={item} job={item.roleId} save={save} busy={a.busy} href={`#/applications/${item.roleId}`} />
      </div>
    </li>
  );
}

const SOON: Partial<Record<Due["kind"], string>> = { checkin: "a check-in, if you've heard nothing", "offer-deadline": "time to settle on the offer", "apply-by": "time to finish and send it" };

export function FollowUps({ who }: { who: Who }) {
  const { data, error, reload } = useLoad(() => (who.search ? get<{ items: Item[]; open: number }>("/api/follow-ups", { person: who.person, search: who.search }) : Promise.resolve(undefined)), [who.person, who.search]);
  const [said, setSaid] = useState("");
  if (!who.search)
    return (
      <>
        <Title>Follow-ups</Title>
        <p>
          Follow-ups belong to a search. <a href="#/searches/new">Start a search</a> first.
        </p>
      </>
    );
  if (error) return <ErrorBox error={error} />;
  if (!data) return <Loading />;
  const now = data.items.filter((d) => d.now);
  // "How did it go?" follows from the stage itself, and nobody needs weeks of notice to stop waiting.
  const soon = data.items.filter((d) => !d.now && (d.kind === "prepare" || (d.kind in SOON && !d.nobody)));
  return (
    <>
      <Title>Follow-ups</Title>
      <p className="lead">What's worth doing now, and what's coming. Many applications never get an answer, so quiet isn't a verdict on you.</p>
      <MessagesDue who={who} />
      <p role="status" className="small">
        {said}
      </p>
      <section className="section">
        <h2>Now</h2>
        {now.length ? (
          <ul className="cards wide">
            {now.map((d) => (
              <DueCard
                key={`${d.roleId}-${d.kind}-${d.stage?.id ?? ""}-${d.seen}`}
                item={d}
                who={who}
                onDone={(s) => {
                  setSaid(s);
                  reload();
                }}
              />
            ))}
          </ul>
        ) : (
          <p>
            {data.open ? `Nothing to do today. You have ${plural(data.open, "application")} out there.` : "Nothing to follow up yet. It starts once you've sent an application."} <a href="#/applications">See your applications</a>
          </p>
        )}
      </section>
      {soon.length > 0 && (
        <section className="section">
          <h2>Coming up</h2>
          <div className="card">
            <ul className="lines">
              {soon.map((d) => (
                <li key={`${d.roleId}-${d.kind}-${d.stage?.id ?? ""}`}>
                  <p>
                    <b>{upper(day(d.kind === "prepare" ? (d.at ?? d.until ?? d.on) : d.on))}</b>: {d.kind === "prepare" ? `“${d.stage?.name}”` : SOON[d.kind]}, <a href={`#/applications/${d.roleId}`}>{`${d.title} at ${d.company}`}</a>
                  </p>
                </li>
              ))}
            </ul>
          </div>
        </section>
      )}
      {data.open > 0 && (
        <Notice>
          <p>Heard something? Open the application and record it, so what's due stays right.</p>
        </Notice>
      )}
    </>
  );
}

/** An application sent somewhere else, to keep track of with the rest. */
export function AddSent({ who }: { who: Who }) {
  const [company, setCompany] = useState("");
  const [title, setTitle] = useState("");
  const [link, setLink] = useState("");
  const [how, setHow] = useState("");
  const [sent, setSent] = useState(todayIs());
  const a = useAction();
  return (
    <details>
      <summary>Add one you sent somewhere else</summary>
      <form
        className="card"
        onSubmit={(e) => {
          e.preventDefault();
          void a.run(() => post<{ roleId: number }>("/api/applications/add", { person: who.person, search: who.search, company, title, link, how, sent })).then((r) => {
            if (r) location.hash = `#/applications/${r.roleId}`;
          });
        }}
      >
        <div className="fields">
          <Words id="add-title" label="The job title" value={title} set={setTitle} max={200} required />
          <Words id="add-company" label="The company" value={company} set={setCompany} max={200} required />
          <When id="add-sent" label="Which day did you send it?" value={sent} set={setSent} hint="Reminders are counted from this day, and it can't be changed here afterwards." />
          <Words id="add-how" label="How did you send it? (optional)" value={how} set={setHow} />
          <div className="field wide">
            <label htmlFor="add-link">A link to the ad (optional)</label>
            <input type="url" id="add-link" value={link} maxLength={2000} onChange={(e) => setLink(e.target.value)} />
          </div>
        </div>
        <ErrorBox error={a.error} />
        <div className="actions">
          <button type="submit" disabled={a.busy}>
            Add it
          </button>
        </div>
      </form>
    </details>
  );
}
