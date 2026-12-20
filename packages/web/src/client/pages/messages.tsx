/**
 * Writing to someone who could help with a job: someone they know, someone
 * who could introduce them, someone doing the work, or a recruiter. The AI
 * drafts it from what they say here; they check it, copy it and send it
 * themselves. A week after it's sent it's brought up once.
 */
import { useEffect, useId, useRef, useState } from "react";
import { get, post } from "../api.ts";
import type { Who } from "../main.tsx";
import { Confirm, ErrorBox, Notice, plural, useAction, useLoad } from "../ui.tsx";
import { costLine, day, type DraftCtx, DraftLines, type DraftView, useTask } from "./draft.tsx";
import type { ContactItem } from "./waysin.tsx";

export type Purpose = "ask" | "reconnect" | "intro" | "chat" | "recruiter";
type Via = "message" | "invite";

export interface MessageWanted {
  purpose: Purpose;
  contact?: ContactItem;
  /** A draft to start again. */
  again?: MessageView;
}

interface MessageView extends DraftView {
  id: number;
  purpose: Purpose;
  to: string;
  called: string;
  contact?: string;
  position?: string;
  how?: string;
  person?: string;
  told?: string;
  via: Via;
  /** Characters in the whole message. */
  length: number;
  sent?: string;
  text?: string;
  end?: "answered" | "followed-up" | "left";
  due?: true;
}

interface MessagesView {
  messages: MessageView[];
  limits: { note: number; freeNotesAMonth: number };
  /** Connection requests noted as sent this month. */
  invites: number;
  cost?: number;
}

const SAY: Record<Purpose, { title: string; about: string; to: string; how?: string; told: string; hint: string; toldNeeded?: boolean }> = {
  ask: { title: "Ask them to refer you", about: "It asks directly, says why the job fits, and makes it easy to say no.", to: "Who's it to?", how: "How do you know them?", told: "Anything else to say? (optional)", hint: "Something you'd want them to know, as roughly as you like." },
  reconnect: { title: "Get back in touch", about: "It asks for a short chat about the team, not for a referral. That can come later, if the chat goes well.", to: "Who's it to?", how: "How do you know them?", told: "Anything you'd like to ask or say? (optional)", hint: "A shared memory or a question makes it yours." },
  intro: { title: "Ask for an introduction", about: "It goes to the person you both know, and asks if they'd be happy to introduce you.", to: "Who do you both know?", how: "How do you know them? (optional)", told: "Anything else to say? (optional)", hint: "For example, why you'd like to talk to that person." },
  chat: { title: "Ask someone about their work", about: "It asks about the work or the team, never for a job.", to: "Who's it to?", told: "What would you like to ask them about?", hint: "One thing. If they wrote or said something that made you want to ask, say what.", toldNeeded: true },
  recruiter: { title: "Write to a recruiter", about: "It names the job, says in one line why you fit, and asks if they're the right person.", to: "Who's it to?", told: "Anything else to say? (optional)", hint: "For example, when you could start." },
};

function MessageForm({ who, roleId, data, want, start, busy, close }: { who: Who; roleId: number; data: MessagesView; want: MessageWanted; start: (f: () => Promise<{ task: string }>) => void; busy: boolean; close: () => void }) {
  const id = useId();
  const { purpose, contact, again: was } = want;
  const say = SAY[purpose];
  const stranger = purpose === "chat" || purpose === "recruiter";
  const [v, setV] = useState({ to: was?.to ?? contact?.name ?? "", called: was?.called ?? "", position: was?.position ?? contact?.position ?? "", how: was?.how ?? contact?.how ?? "", about: was?.person ?? "", told: was?.told ?? "" });
  const [via, setVia] = useState<Via>(was?.via ?? (stranger ? "invite" : "message"));
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => heading.current?.focus(), []);
  const text = (key: keyof typeof v, label: string, o: { max?: number; required?: boolean; hint?: string; placeholder?: string } = {}) => (
    <div className="field">
      <label htmlFor={`${id}-${key}`}>{label}</label>
      <input type="text" id={`${id}-${key}`} value={v[key]} maxLength={o.max ?? 120} required={o.required} placeholder={o.placeholder} autoComplete="off" aria-describedby={o.hint ? `${id}-${key}-hint` : undefined} onChange={(e) => setV({ ...v, [key]: e.target.value })} />
      {o.hint && (
        <p className="small" id={`${id}-${key}-hint`}>
          {o.hint}
        </p>
      )}
    </div>
  );
  const contactId = contact?.id ?? was?.contact;
  return (
    <form
      className="card"
      onSubmit={(e) => {
        e.preventDefault();
        start(() => post<{ task: string }>(`/api/messages/${roleId}/write`, { person: who.person, search: who.search, purpose, via, ...v, ...(contactId ? { contact: contactId } : {}), ...(was ? { id: was.id, base: was.version } : {}) }));
      }}
    >
      <h3 ref={heading} tabIndex={-1}>
        {say.title}
      </h3>
      <p>{say.about}</p>
      <div className="fields">
        {text("to", say.to, { required: true })}
        {text("called", "What do you call them? (optional)", { max: 60, placeholder: v.to.trim().split(/\s+/)[0] ?? "", hint: "For the greeting. Their first name, unless you say." })}
        {purpose === "intro" && text("about", "Who would you like to meet?", { required: true })}
        {stranger && text("position", "What do they do there? (optional)", { max: 200 })}
        {say.how && text("how", say.how, { max: 500, required: purpose !== "intro", hint: "In your words, like “worked together at my last job”." })}
      </div>
      <label htmlFor={`${id}-told`}>{say.told}</label>
      <textarea id={`${id}-told`} rows={3} value={v.told} maxLength={2000} required={say.toldNeeded} aria-describedby={`${id}-told-hint`} onChange={(e) => setV({ ...v, told: e.target.value })} />
      <p className="small" id={`${id}-told-hint`}>
        {say.hint}
      </p>
      <fieldset>
        <legend>How will you send it?</legend>
        <div className="choice">
          <input type="radio" id={`${id}-message`} name={`${id}-via`} checked={via === "message"} onChange={() => setVia("message")} />
          <label htmlFor={`${id}-message`}>
            An ordinary message or an email
            <span className="hint">For people you're already connected to on LinkedIn, or can reach another way</span>
          </label>
        </div>
        <div className="choice">
          <input type="radio" id={`${id}-invite`} name={`${id}-via`} checked={via === "invite"} onChange={() => setVia("invite")} />
          <label htmlFor={`${id}-invite`}>
            A note with a LinkedIn connection request
            <span className="hint">
              Up to {data.limits.note} characters. A free account can send {data.limits.freeNotesAMonth} a month{data.invites > 0 ? `; you've noted ${data.invites} here this month` : ""}
            </span>
          </label>
        </div>
      </fieldset>
      <p className="small">
        One AI call, or two when the first try has something to fix. {costLine(data.cost)} It goes to your AI with the job{purpose === "reconnect" || purpose === "chat" ? "" : " and your profile's experience"}. The names you give for them are swapped out first, and put back here.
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

const END: Record<NonNullable<MessageView["end"]>, string> = { answered: "They answered.", "followed-up": "You followed up once. That's enough: the rest is up to them.", left: "You've left it there." };

/** One that's been sent: what it said, and what came of it. */
function SentMessage({ m, act, end, remove, keep }: { m: MessageView; act: boolean; end: (what: NonNullable<MessageView["end"]>) => void; remove: () => void; keep?: () => void }) {
  return (
    <li className="card">
      <h3>{m.to}</h3>
      <p className="small">
        {SAY[m.purpose].title}, sent {day(m.sent!)}
      </p>
      {m.due && <p>It's been a week or more. If you've heard nothing, one friendly line is fine. After that, let it go: many messages go unanswered, and it says nothing about you.</p>}
      {m.end && <p>{END[m.end]}</p>}
      <details>
        <summary>What you sent</summary>
        {m.text!.split("\n\n").map((p, i) => (
          <p key={i} className="as-written">
            {p}
          </p>
        ))}
      </details>
      <div className="actions">
        {!m.end && (
          <button type="button" className="secondary" disabled={act} onClick={() => end("answered")}>
            They answered
          </button>
        )}
        {m.due && (
          <>
            <button type="button" className="secondary" disabled={act} onClick={() => end("followed-up")}>
              I've followed up
            </button>
            <button type="button" className="quiet" disabled={act} onClick={() => end("left")}>
              Leave it there
            </button>
          </>
        )}
        {keep && (
          <button type="button" className="quiet" onClick={keep}>
            Keep {m.to} in your contacts
          </button>
        )}
        <button type="button" className="quiet" disabled={act} onClick={remove}>
          Delete<span className="visually-hidden"> your message to {m.to}</span>
        </button>
      </div>
    </li>
  );
}

/** A job's messages: the one being started, drafts, and those sent. */
export function Messages({ who, roleId, known, want, setWant, keep }: { who: Who; roleId: number; known: ContactItem[]; want?: MessageWanted; setWant: (w?: MessageWanted) => void; keep: (p: { name: string; position: string }) => void }) {
  const { data, error, reload } = useLoad(() => get<MessagesView>(`/api/messages/${roleId}`, { person: who.person, search: who.search }), [who.person, who.search, roleId]);
  const act = useAction();
  const [removing, setRemoving] = useState<MessageView>();
  const task = useTask((t) => {
    if (t.status === "done") setWant(undefined);
    reload();
  });
  if (error) return <ErrorBox error={error} />;
  if (!data) return null;
  const to = (m: MessageView, action: string, body: Record<string, unknown> = {}) => act.run(() => post<object>(`/api/messages/${roleId}/${m.id}/${action}`, { person: who.person, search: who.search, base: m.version, ...body }));
  const drafts = data.messages.filter((m) => !m.sent);
  const sent = data.messages.filter((m) => m.sent);
  const isKnown = (m: MessageView) => !!m.contact || known.some((k) => k.name.toLowerCase() === m.to.toLowerCase());
  return (
    <section className="section" aria-labelledby="messages-h">
      <h2 id="messages-h">Your messages</h2>
      <p>{data.messages.length || want ? "You send each one yourself." : "When you've found someone, choose “Write to” above and your AI will help with the words. You send it yourself."}</p>
      {want && <MessageForm key={`${want.purpose}-${want.contact?.id ?? ""}-${want.again?.id ?? ""}`} who={who} roleId={roleId} data={data} want={want} start={task.start} busy={task.busy} close={() => setWant(undefined)} />}
      <ErrorBox error={task.error} />
      {task.view}
      {!removing && <ErrorBox error={act.error} />}
      {drafts
        .filter((m) => m.id !== want?.again?.id)
        .map((m) => {
          const c: DraftCtx = { who, reload, at: `/api/messages/${roleId}/${m.id}` };
          return (
            <section key={m.id} aria-label={`Draft to ${m.to}`}>
              <h3>Your draft to {m.to}</h3>
              <p className="small">
                {SAY[m.purpose].title}
                {m.via === "invite" ? `. ${m.length} of ${data.limits.note} characters, as a note with a connection request` : ""}
              </p>
              <DraftLines
                c={c}
                kind="message"
                draft={m}
                finish={
                  <button type="button" disabled={act.busy} onClick={() => void to(m, "sent").then((r) => r && reload())}>
                    I've sent it
                  </button>
                }
              />
              <div className="actions">
                <button type="button" className="quiet" disabled={task.busy} onClick={() => setWant({ purpose: m.purpose, again: m })}>
                  Start it again…
                </button>
                <button type="button" className="quiet" disabled={act.busy} onClick={() => setRemoving(m)}>
                  Delete<span className="visually-hidden"> your draft to {m.to}</span>
                </button>
              </div>
            </section>
          );
        })}
      {sent.length > 0 && (
        <>
          <h3>Sent</h3>
          <ul className="cards">
            {sent.map((m) => (
              <SentMessage key={m.id} m={m} act={act.busy} end={(what) => void to(m, "end", { what }).then((r) => r && reload())} remove={() => setRemoving(m)} {...(isKnown(m) ? {} : { keep: () => keep({ name: m.to, position: m.position ?? "" }) })} />
            ))}
          </ul>
        </>
      )}
      <Confirm
        open={removing !== undefined}
        title={`Delete your message to ${removing?.to ?? ""}?`}
        confirm="Delete it"
        busy={act.busy}
        error={act.error}
        onCancel={() => {
          act.clear();
          setRemoving(undefined);
        }}
        onConfirm={() =>
          void to(removing!, "remove").then((r) => {
            if (!r) return;
            setRemoving(undefined);
            reload();
          })
        }
      >
        <p>It's removed from this computer for good, and this can't be undone.{removing?.sent ? " What you've already sent isn't affected." : ""}</p>
      </Confirm>
    </section>
  );
}

/** Messages sent a week ago or more with nothing said since. Shows nothing when there are none. */
export function MessagesDue({ who }: { who: Who }) {
  const { data } = useLoad(() => (who.search ? get<{ due: { id: number; roleId: number; title: string; company: string; to: string; sent: string }[] }>("/api/messages", { person: who.person, search: who.search }) : Promise.resolve({ due: [] })), [who.person, who.search]);
  if (!data?.due.length) return null;
  return (
    <Notice>
      <p>
        <b>{data.due.length === 1 ? "A message you sent a while ago" : `${plural(data.due.length, "message")} you sent a while ago`}</b>: heard anything? If not, one friendly line is fine, then let it go.
      </p>
      <ul>
        {data.due.map((d) => (
          <li key={`${d.roleId}-${d.id}`}>
            <a href={`#/ways-in/${d.roleId}`}>{d.to}</a>, about {d.title} at {d.company}, sent {day(d.sent)}
          </li>
        ))}
      </ul>
    </Notice>
  );
}
