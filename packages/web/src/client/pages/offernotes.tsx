/**
 * Writing to them about an offer: for time, for it in writing, for more,
 * about the terms, to accept or to decline. The person picks the figure, the
 * day and the reason; the AI only puts them into words. They check it, copy
 * it, send it themselves and say so here.
 */
import { useEffect, useRef, useState } from "react";
import { post } from "../api.ts";
import type { Who } from "../main.tsx";
import { ErrorBox, isStale, Notice, useAction } from "../ui.tsx";
import { day } from "../words.ts";
import { costLine, type DraftCtx, DraftLines, type DraftView, type OfferNoteKind, THE, useTask } from "./draft.tsx";
import { Day } from "./tracking.tsx";

type Reason = "market" | "scope" | "relational" | "competing";

interface OfferNoteView extends DraftView {
  kind: OfferNoteKind;
  to?: string;
  told?: string;
  number?: number;
  on?: string;
  staying?: boolean;
  reason?: Reason;
  /** The offer has changed since this was written. */
  outOfDate?: true;
}

export interface OfferNotesData {
  role: { roleId: number; title: string; company: string };
  seen: number;
  offer: { deadline?: string } | null;
  notes: OfferNoteView[];
  noteCost?: number;
  /** They've accepted it: only their own employer is left to answer. */
  accepted: boolean;
  people: string[];
  sent: { kind: OfferNoteKind; at: string }[];
  asking: { money: { currency: string; period: string }; yours?: string; otherOffers: number };
  accepting: { told: string[]; conditional?: boolean; rule: string };
}

const SAY: Record<OfferNoteKind, { button: string; told: string; hint: string; needed?: boolean }> = {
  time: { button: "Ask for time to decide", told: "Anything else to say? (optional)", hint: "You don't owe them a reason for wanting time." },
  extend: { button: "Ask for more time", told: "A reason, if you'd like to give one (optional)", hint: "Only a real one. Without one, the note just asks." },
  written: { button: "Ask for it in writing", told: "Anything they said that you want to see written down? (optional)", hint: "For example, working from home two days a week." },
  counter: { button: "Ask for more pay", told: "Your reason, in your own words", hint: "As roughly as you like. The note says this and adds nothing to it. Leave out what you earn now: it can hold your next pay down.", needed: true },
  terms: { button: "Ask about the terms", told: "What do you want to ask for, and why?", hint: "One to three things reads best. For example: a three-month probation, because six is long for this kind of job.", needed: true },
  accept: { button: "Accept it", told: "Anything else to say? (optional)", hint: "For example, a question about your first day." },
  decline: { button: "Turn it down", told: "A reason, if you'd like to give one (optional)", hint: "You don't owe them one." },
  "counter-offer": { button: "Answer your employer's counter-offer", told: "Anything else to say? (optional)", hint: "The note never mentions the new company or the new job." },
};

const REASONS: [Reason, string][] = [
  ["market", "What similar jobs pay"],
  ["scope", "How much the job covers"],
  ["relational", "Why this job matters to you"],
  ["competing", "Another offer you have"],
];

function NoteForm({ v, who, kind, was, start, busy, close }: { v: OfferNotesData; who: Who; kind: OfferNoteKind; was?: OfferNoteView; start: (f: () => Promise<{ task: string }>) => void; busy: boolean; close: () => void }) {
  const [to, setTo] = useState(was?.to ?? (kind === "counter-offer" ? "" : (v.people[0] ?? "")));
  const [told, setTold] = useState(was?.told ?? "");
  const [on, setOn] = useState(was?.on ?? "");
  const [number, setNumber] = useState(was?.number ? String(was.number) : "");
  const [reason, setReason] = useState<Reason | "">(was?.reason ?? "");
  const [staying, setStaying] = useState(was?.staying);
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => heading.current?.focus(), []);
  const say = SAY[kind];
  const needed = say.needed && !(kind === "counter" && reason === "competing");
  const { money } = v.asking;
  return (
    <form
      className="card"
      onSubmit={(e) => {
        e.preventDefault();
        start(() =>
          post<{ task: string }>(`/api/offers/${v.role.roleId}/note`, {
            person: who.person,
            search: who.search,
            kind,
            to,
            told,
            ...(kind === "time" || kind === "extend" ? { on } : {}),
            ...(kind === "counter" ? { number: Number(number), reason } : {}),
            ...(kind === "counter-offer" ? { staying } : {}),
          }),
        );
      }}
    >
      <h3 ref={heading} tabIndex={-1}>
        {say.button}
      </h3>
      {kind === "accept" && (
        <Notice kind={v.accepting.told.length || v.accepting.conditional !== false ? "warning" : "info"}>
          {v.accepting.told.length > 0 && <p>You've only been told some of it: {v.accepting.told.join(", ")}. It's safer to have it all in writing first.</p>}
          <p>
            {v.accepting.conditional ? "This offer has conditions, so it can still fall through. Wait until they confirm they're met before you hand in your notice." : v.accepting.conditional === undefined ? "You haven't noted whether this offer has conditions, like references. If it does, wait until they're met before you hand in your notice." : "Accepting an offer with no conditions is binding, even said out loud."}{" "}
            <a href={v.accepting.rule} target="_blank" rel="noopener noreferrer">
              The UK rule<span className="visually-hidden"> (opens in a new tab)</span>
            </a>
          </p>
        </Notice>
      )}
      {kind === "counter-offer" && (
        <fieldset>
          <legend>What have you decided?</legend>
          {([true, false] as const).map((x) => (
            <div className="choice" key={String(x)}>
              <input type="radio" id={`on-staying-${x}`} name="on-staying" required checked={staying === x} onChange={() => setStaying(x)} />
              <label htmlFor={`on-staying-${x}`}>{x ? "I'm staying" : "I'm leaving"}</label>
            </div>
          ))}
        </fieldset>
      )}
      {kind === "counter" && (
        <>
          <div className="fields">
            <div className="field">
              <label htmlFor="on-number">
                What base pay will you ask for? ({money.currency} a{money.period === "hour" ? "n" : ""} {money.period})
              </label>
              <input type="number" id="on-number" min={1} step="any" inputMode="decimal" required value={number} aria-describedby="on-number-hint" onChange={(e) => setNumber(e.target.value)} />
            </div>
            <div className="field">
              <label htmlFor="on-reason">What's your reason?</label>
              <select id="on-reason" required value={reason} onChange={(e) => setReason(e.target.value as Reason)}>
                <option value="">Choose one</option>
                {REASONS.filter(([r]) => r !== "competing" || v.asking.otherOffers > 0).map(([r, label]) => (
                  <option key={r} value={r}>
                    {label}
                  </option>
                ))}
              </select>
            </div>
          </div>
          <p className="small" id="on-number-hint">
            One figure, not a range: the bottom of a range is what you'd be offered. It's yours to pick, and the AI never suggests one.{v.asking.yours ? ` In this search you said you'd ask for ${v.asking.yours}.` : ""}
          </p>
          {reason === "competing" && <p className="small">The note says you have another offer. It doesn't name the company unless you do below.</p>}
        </>
      )}
      <div className="fields">
        {(kind === "time" || kind === "extend") && <Day id="on-day" label="Which day will you answer by?" value={on} set={setOn} />}
        <div className="field">
          <label htmlFor="on-to">Who's it to? (optional)</label>
          <input type="text" id="on-to" value={to} maxLength={300} list={kind === "counter-offer" ? undefined : "on-people"} onChange={(e) => setTo(e.target.value)} />
          <datalist id="on-people">
            {v.people.map((p) => (
              <option key={p} value={p} />
            ))}
          </datalist>
        </div>
      </div>
      {kind === "extend" && v.offer?.deadline && <p className="small">They've asked for an answer by {day(v.offer.deadline)}.</p>}
      <label htmlFor="on-told">{kind === "counter" && !needed ? "Anything else to say? (optional)" : say.told}</label>
      <textarea id="on-told" rows={3} value={told} maxLength={2000} required={needed} aria-describedby="on-told-hint" onChange={(e) => setTold(e.target.value)} />
      <p className="small" id="on-told-hint">
        {say.hint}
      </p>
      <p className="small">
        One AI call, or two when the first try has something to fix. {costLine(v.noteCost)} What you say here goes to your AI{kind === "counter-offer" ? "" : kind === "counter" ? ", with the offer and your profile's experience" : ", with the offer"}. Your name and the names recorded on this application are hidden from it.
      </p>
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
export function OfferNotes({ v, who, reload }: { v: OfferNotesData; who: Who; reload: () => void }) {
  const [want, setWant] = useState<OfferNoteKind>();
  const [said, setSaid] = useState("");
  /** The note last asked for: what went wrong with it isn't about another one. */
  const [tried, setTried] = useState<OfferNoteKind>();
  const task = useTask((done) => {
    if (done.status === "done") setWant(undefined);
    reload();
  });
  const a = useAction();
  const c: DraftCtx = { who, at: `/api/applications/${v.role.roleId}`, reload };
  const record = (event: Record<string, unknown>, done: string) =>
    void a
      .run(() => post(`${c.at}/track`, { person: who.person, search: who.search, seen: v.seen, event }))
      .then((r) => {
        if (!r) return;
        setSaid(done);
        reload();
      });
  // With a deadline, asking for time is asking to move it.
  const kinds: OfferNoteKind[] = v.accepted ? ["counter-offer"] : [v.offer?.deadline ? "extend" : "time", "written", "counter", "terms", "accept", "decline", "counter-offer"];
  const answer = v.accepted ? undefined : v.sent.filter((s) => s.kind === "accept" || s.kind === "decline").at(-1);
  const start = (k: OfferNoteKind) => {
    setSaid("");
    setWant(k);
  };
  return (
    <section className="section">
      <h2>{v.accepted ? "If your employer asks you to stay" : "Write to them"}</h2>
      <p className="small">{v.accepted ? "If they offer you more to stay, you can write your answer here." : "Accept, ask for more or say no: it's up to you. Asking is normal. You send every note yourself."}</p>
      <p className="small" role="status">
        {said}
      </p>
      {answer && (
        <Notice>
          <p>{answer.kind === "accept" ? "You've sent a note to accept. Is this the job you're taking?" : "You've sent a note to decline. Is that the end of this one?"}</p>
          <div className="actions">
            <button type="button" className="secondary" disabled={a.busy} onClick={() => record({ kind: "end", outcome: answer.kind === "accept" ? "accepted" : "declined" }, "Saved.")}>
              {answer.kind === "accept" ? "Yes, I've accepted" : "Yes, I've declined"}
            </button>
          </div>
        </Notice>
      )}
      {want ? (
        <NoteForm key={want} v={v} who={who} kind={want} was={v.notes.find((n) => n.kind === want)} start={(f) => {
            setTried(want);
            task.start(f);
          }}
          busy={task.busy} close={() => setWant(undefined)} />
      ) : (
        <div className="buttons">
          {kinds.map((k) => (
            <button type="button" className="secondary" key={k} disabled={task.busy} onClick={() => start(k)}>
              {SAY[k].button}
            </button>
          ))}
        </div>
      )}
      <ErrorBox error={(want && want === tried ? task.error : undefined) ?? a.error} />
      {isStale(a.error) && (
        <button type="button" className="secondary" onClick={reload}>
          Reload
        </button>
      )}
      {task.view}
      {v.notes
        .filter((n) => n.kind !== want)
        .map((n) => (
          <section key={n.kind} aria-label={`Draft of ${THE[n.kind]}`}>
            <h3>Your draft of {THE[n.kind]}</h3>
            {n.outOfDate && (
              <Notice kind="warning">
                <p>The offer has changed since this was written. Start it again if it no longer fits.</p>
              </Notice>
            )}
            <DraftLines
              c={c}
              kind={n.kind}
              draft={n}
              finish={
                <button type="button" disabled={a.busy} onClick={() => record({ kind: "note-sent", note: n.kind, version: n.version, ...(n.to ? { to: n.to } : {}) }, "Saved: you've sent it.")}>
                  I've sent it
                </button>
              }
            />
            <div className="actions">
              <button type="button" className="quiet" disabled={task.busy} onClick={() => start(n.kind)}>
                Start it again…
              </button>
            </div>
          </section>
        ))}
    </section>
  );
}
