/**
 * Step 6: a way in to each job worth applying to, through people. The app
 * can't see anyone's connections, so each job starts with two LinkedIn
 * searches to open: people they might know there, and its recruiters. Whoever
 * they find and want to keep, they add here. Contacts is the short list that
 * makes, to change or forget.
 */
import { useEffect, useId, useRef, useState } from "react";
import { get, post } from "../api.ts";
import type { Who } from "../main.tsx";
import { Confirm, ErrorBox, Loading, Notice, plural, Tag, Title, useAction, useLoad } from "../ui.tsx";
import { BAND } from "./jobs.tsx";
import { type MessageWanted, Messages, MessagesDue } from "./messages.tsx";

type Closeness = "close" | "know" | "met" | "unsure";
type Approach = "ask" | "reconnect" | "ask-first";

export interface ContactItem {
  id: string;
  name: string;
  company: string;
  position: string;
  url?: string;
  closeness: Closeness;
  how: string;
  base: string;
}

interface Pair {
  a: string;
  b: string;
  people: string[];
  workedThere: boolean;
}

interface CompanyLine {
  id: number;
  company: string;
  people: string[];
  worked: boolean;
  toSettle: number;
}

interface JobLine {
  roleId: number;
  title: string;
  company: string;
  band?: keyof typeof BAND;
  saved: boolean;
  people: string[];
  worked: boolean;
  toSettle: number;
}

type LinkKind = "known" | "recruiters" | "friends-of" | "peers" | "company-people";

/** What's shown for a job, and for a company with no job yet. */
interface Way {
  company: string;
  people: (ContactItem & { approach: Approach })[];
  worked: { employer: string; years: string; titles: string[] }[];
  toSettle: Pair[];
  links: { kind: LinkKind; url: string }[];
  limits: { note: number; freeNotesAMonth: number };
}

type JobWayIn = Omit<JobLine, "people" | "worked" | "toSettle"> & Way & { agency?: { why: string } };

const CLOSE: Record<Closeness, { say: string; pick: string; hint: string }> = {
  close: { say: "Would happily help", pick: "They'd happily help", hint: "A friend, or someone you've worked closely with" },
  know: { say: "You know them", pick: "I know them", hint: "You've worked together, or keep in touch" },
  met: { say: "Met, or lost touch", pick: "We've met, or lost touch", hint: "It's fine to write to them: people are often glad to hear from you" },
  unsure: { say: "Not sure yet", pick: "I'm not sure", hint: "You can change this later" },
};

const APPROACH: Record<Approach, string> = {
  ask: "You can ask them directly to refer you: give the job's link and one line on why it fits, and make it easy to say no.",
  reconnect: "Get back in touch first, and ask for a short chat about the team. Ask about a referral only if that goes well.",
  "ask-first": "Say how well you know them, and this will suggest how to write to them.",
};

/** The same, for a company with no job in view. */
const APPROACH_NO_JOB: Record<Approach, string> = {
  ask: "Ask what it's like to work there, and whether they'd tell you if something suitable comes up. Make it easy to say no.",
  reconnect: "Get back in touch first, and ask for a short chat about what it's like there.",
  "ask-first": "Say how well you know them, and this will suggest how to write to them.",
};

const names = (list: string[]) => new Intl.ListFormat("en-GB").format(list);

export function Out({ href, children, className }: { href: string; children: string; className?: string }) {
  return (
    <a className={className} href={href} target="_blank" rel="noopener noreferrer">
      {children}
      <span className="visually-hidden"> (opens in a new tab)</span>
    </a>
  );
}

// ---- Someone they know ----

/** Adds someone, or changes them. Only what's typed here is kept. */
function ContactForm({ who, was, start, company = "", onSaved, onCancel }: { who: Who; was?: ContactItem; /** Someone they've written to, to keep. */ start?: { name: string; position: string }; company?: string; onSaved: (name: string) => void; onCancel: () => void }) {
  const id = useId();
  const act = useAction();
  const first = useRef<HTMLInputElement>(null);
  const [v, setV] = useState({ name: was?.name ?? start?.name ?? "", company: was?.company ?? company, position: was?.position ?? start?.position ?? "", url: was?.url ?? "", how: was?.how ?? "" });
  const [closeness, setCloseness] = useState<Closeness | undefined>(was?.closeness);
  useEffect(() => first.current?.focus(), []);
  const text = (key: keyof typeof v, label: string, o: { hint?: string; max?: number; required?: boolean } = {}) => (
    <div className="field">
      <label htmlFor={`${id}-${key}`}>{label}</label>
      <input ref={key === "name" ? first : undefined} type="text" id={`${id}-${key}`} value={v[key]} maxLength={o.max ?? 200} required={o.required} autoComplete="off" aria-describedby={o.hint ? `${id}-${key}-hint` : undefined} onChange={(e) => setV({ ...v, [key]: e.target.value })} />
      {o.hint && (
        <p className="small" id={`${id}-${key}-hint`}>
          {o.hint}
        </p>
      )}
    </div>
  );
  return (
    <form
      className="card"
      onSubmit={async (e) => {
        e.preventDefault();
        const r = await act.run(() => post<{ name: string }>("/api/contacts/save", { person: who.person, ...(was ? { id: was.id, base: was.base } : {}), ...v, closeness }));
        if (r) onSaved(r.name);
      }}
    >
      <h3>{was ? `Change ${was.name}` : "Add someone"}</h3>
      <div className="fields">
        {text("name", "Their name", { max: 120, required: true })}
        {text("company", "Where they work now", { hint: "This is how they're matched to jobs." })}
        {text("position", "What they do there (optional)")}
        {text("url", "Their LinkedIn page (optional)", { max: 500, hint: "Kept as a link for you. It's never opened by this app." })}
      </div>
      <fieldset>
        <legend>How well do you know them?</legend>
        {(Object.keys(CLOSE) as Closeness[]).map((k) => (
          <div className="choice" key={k}>
            <input type="radio" id={`${id}-${k}`} name={`${id}-closeness`} value={k} required checked={closeness === k} onChange={() => setCloseness(k)} />
            <label htmlFor={`${id}-${k}`}>
              {CLOSE[k].pick}
              <span className="hint">{CLOSE[k].hint}</span>
            </label>
          </div>
        ))}
      </fieldset>
      {text("how", "How do you know them? (optional)", { max: 500, hint: "In your words, like “worked together at my last job”." })}
      <ErrorBox error={act.error} />
      <div className="actions">
        <button type="submit" disabled={act.busy}>
          {was ? "Save the changes" : "Save to your contacts"}
        </button>
        <button type="button" className="secondary" disabled={act.busy} onClick={onCancel}>
          Cancel
        </button>
      </div>
    </form>
  );
}

// ---- One job ----

/** Two names that may be one company: asked once, and the answer can be turned round straight away. */
export function SameCompany({ who, pairs, onDone }: { who: Who; pairs: Pair[]; onDone: () => void }) {
  const act = useAction();
  const [last, setLast] = useState<{ a: string; b: string; verdict: "same" | "different" }>();
  const answer = async (p: { a: string; b: string }, verdict: "same" | "different") => {
    const r = await act.run(() => post<{ a: string; b: string; verdict: "same" | "different" }>("/api/contacts/company", { person: who.person, a: p.a, b: p.b, verdict }));
    if (!r) return;
    setLast(r);
    onDone();
  };
  const other = last?.verdict === "same" ? "different" : "same";
  return (
    <>
      {last && (
        <Notice kind="success">
          <p>
            Noted: {last.a} and {last.b} are {last.verdict === "same" ? "the same company" : "different companies"}. You won't be asked again.{" "}
            <button type="button" className="link" disabled={act.busy} onClick={() => void answer(last, other)}>
              {other === "same" ? "No, they're the same company" : "No, they're different companies"}
            </button>
          </p>
        </Notice>
      )}
      {pairs.map((p) => (
        <Notice key={`${p.a}|${p.b}`}>
          <p>
            <b>
              Is {p.a} the same company as {p.b}?
            </b>{" "}
            {p.people.length > 0 && `${names(p.people)} ${p.people.length === 1 ? "is" : "are"} in your contacts at ${p.a}. `}
            {p.workedThere && `You've worked at ${p.a}.`}
          </p>
          <div className="actions">
            <button type="button" className="secondary" disabled={act.busy} onClick={() => void answer(p, "same")}>
              Yes, the same
            </button>
            <button type="button" className="secondary" disabled={act.busy} onClick={() => void answer(p, "different")}>
              No, different
            </button>
          </div>
          <p className="small">If you don't know, leave it.</p>
        </Notice>
      ))}
      <ErrorBox error={act.error} />
    </>
  );
}

export function WayIn({ who, id }: { who: Who; id: string }) {
  const { data: job, error, reload } = useLoad(() => get<JobWayIn>(`/api/ways-in/${encodeURIComponent(id)}`, { person: who.person, search: who.search }), [who.person, who.search, id]);
  if (error) return <ErrorBox error={error} />;
  if (!job) return <Loading />;
  return (
    <>
      <a className="crumb" href="#/ways-in">
        ← Back to all ways in
      </a>
      <Title>A way in to {job.company}</Title>
      <p className="lead">
        For <a href={`#/jobs/${job.roleId}`}>{job.title}</a>. Knowing someone there never changes how the job is judged.
      </p>
      {job.agency && (
        <Notice>
          <p>
            {job.agency.why} The people below would be at {job.company}, not at the employer. Ask its recruiter who the employer is, then look for someone you know there.
          </p>
        </Notice>
      )}
      <WayThere who={who} way={job} roleId={job.roleId} reload={reload} />
    </>
  );
}

/** A company they've kept, whether or not it has a job advertised. */
export function CompanyWayIn({ who, id }: { who: Who; id: string }) {
  const { data, error, reload } = useLoad(() => get<Way>(`/api/ways-in/company/${encodeURIComponent(id)}`, { person: who.person, search: who.search }), [who.person, who.search, id]);
  if (error) return <ErrorBox error={error} />;
  if (!data) return <Loading />;
  return (
    <>
      <a className="crumb" href="#/companies">
        ← Back to companies
      </a>
      <Title>A way in to {data.company}</Title>
      <p className="lead">You kept this company for this search. Getting to know someone there can help you hear about a job early.</p>
      <WayThere who={who} way={data} reload={reload} />
      <p className="small">Messages are drafted for a particular job, so for now you'd write these yourself. Once a job here is saved, it gets its own page with help writing.</p>
    </>
  );
}

/** Who they might know there, and who they do. With a job, messages can be drafted too. */
function WayThere({ who, way: job, roleId, reload }: { who: Who; way: Way; roleId?: number; reload: () => void }) {
  const [form, setForm] = useState<"add" | string>();
  const [saved, setSaved] = useState<string>();
  const [want, setWant] = useState<MessageWanted>();
  const [keeping, setKeeping] = useState<{ name: string; position: string }>();
  const link = (kind: LinkKind) => job.links.find((l) => l.kind === kind)?.url;
  const more: [LinkKind, string, string][] = [
    ["friends-of", "People your connections know there", "Ask the person you both know whether they'd be happy to introduce you."],
    ["peers", "People doing the same kind of job there", "Ask about the team or the work, not for a job."],
    ["company-people", `Everyone at ${job.company} on LinkedIn`, "Its own page on LinkedIn, to look through."],
  ];
  const done = (name: string) => {
    setSaved(name);
    setForm(undefined);
    reload();
  };
  const open = (f?: string, keep?: { name: string; position: string }) => {
    setSaved(undefined);
    setKeeping(keep);
    setForm(f);
  };
  return (
    <>
      <SameCompany who={who} pairs={job.toSettle} onDone={reload} />

      {job.worked.map((b) => (
        <Notice key={`${b.employer}${b.years}`}>
          <p>
            <b>You've worked there before:</b> {b.titles.join(", ")}, {b.years}. People you worked with are often the best ones to write to. Is there anyone you'd still message?
          </p>
        </Notice>
      ))}

      <section className="section">
        <h2>Find people on LinkedIn</h2>
        <p>These open in your browser, signed in as you. This app never sees what they show. They search for the company's name, so check that each person works there now.</p>
        <ul className="cards">
          <li className="card">
            <h3>People you might know</h3>
            <p>Your own connections at {job.company}. You can send them an ordinary message.</p>
            <div className="actions">
              <Out className="btn" href={link("known")!}>
                Search your connections
              </Out>
            </div>
          </li>
          <li className="card">
            <h3>Recruiters</h3>
            <p>{roleId !== undefined ? "Send a short note: the job, one line on why you fit, and whether they're the right person to ask." : "Send a short note: the kind of work you do, and whether they're the right person to ask about it."} Some may work for an agency instead.</p>
            <div className="actions">
              <Out className="btn secondary" href={link("recruiters")!}>
                Search for recruiters
              </Out>
              {roleId !== undefined && (
                <button type="button" className="secondary" onClick={() => setWant({ purpose: "recruiter" })}>
                  Write to one
                </button>
              )}
            </div>
          </li>
        </ul>
        <p className="small">
          To write to someone you're not connected to, you add a note to a connection request: up to {job.limits.note} characters. A free LinkedIn account can send {job.limits.freeNotesAMonth} of those a month, so keep them for the jobs you want most.
        </p>
        <details>
          <summary>More ways in</summary>
          <ul>
            {more
              .filter(([kind]) => link(kind))
              .map(([kind, label, about]) => (
                <li key={kind}>
                  <Out href={link(kind)!}>{label}</Out>. <span className="small">{about}</span>{" "}
                  {roleId !== undefined && (kind === "friends-of" || kind === "peers") && (
                    <button type="button" className="link" onClick={() => setWant({ purpose: kind === "peers" ? "chat" : "intro" })}>
                      {kind === "peers" ? "Write to one of them" : "Ask for an introduction"}
                    </button>
                  )}
                </li>
              ))}
          </ul>
        </details>
      </section>

      <section className="section">
        <h2>Who you know there</h2>
        {saved && (
          <Notice kind="success">
            <p>{saved} is in your contacts.</p>
          </Notice>
        )}
        {job.people.length === 0 && form !== "add" && <p>No one saved yet. This app can't see your connections, so when you spot someone above you'd like to ask, add them here.</p>}
        {job.people.length > 0 && (
          <ul className="cards">
            {job.people.map((p) => (
              <li className="card" key={p.id}>
                <ContactCard c={p} />
                <p>{(roleId !== undefined ? APPROACH : APPROACH_NO_JOB)[p.approach]}</p>
                <div className="actions">
                  {roleId !== undefined && p.approach !== "ask-first" && (
                    <button type="button" onClick={() => setWant({ purpose: p.approach === "ask" ? "ask" : "reconnect", contact: p })}>
                      Write to {p.name}
                    </button>
                  )}
                  <button type="button" className="secondary" onClick={() => open(p.id)}>
                    Change<span className="visually-hidden"> {p.name}</span>
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )}
        {form === undefined ? (
          <div className="actions">
            <button type="button" className="secondary" onClick={() => open("add")}>
              Add someone you know there
            </button>
          </div>
        ) : (
          <ContactForm key={form} who={who} was={job.people.find((p) => p.id === form)} {...(keeping ? { start: keeping } : {})} company={job.company} onSaved={done} onCancel={() => open()} />
        )}
      </section>

      {roleId !== undefined && <Messages who={who} roleId={roleId} known={job.people} want={want} setWant={setWant} keep={(p) => open("add", p)} />}
    </>
  );
}

function ContactCard({ c, where = false }: { c: ContactItem; where?: boolean }) {
  const does = [c.position, where ? c.company : ""].filter(Boolean).join(" at ");
  return (
    <>
      <h3>{c.name}</h3>
      {does && <p className="small">{does}</p>}
      <p>
        <Tag kind={c.closeness === "close" || c.closeness === "know" ? "good" : "neutral"}>{CLOSE[c.closeness].say}</Tag>
      </p>
      {c.how && <p className="small">{c.how}</p>}
      {c.url && (
        <p className="small">
          <Out href={c.url}>{`${c.name}'s page`}</Out>
        </p>
      )}
    </>
  );
}

/** On a job's own page: who they know there, and the way to the rest. */
export function WayInLine({ who, id }: { who: Who; id: number }) {
  const { data: job } = useLoad(() => get<JobWayIn>(`/api/ways-in/${id}`, { person: who.person, search: who.search }), [who.person, who.search, id]);
  if (!job) return null;
  return (
    <section className="section">
      <h2>A way in</h2>
      <p>
        {job.people.length > 0 ? `You know ${names(job.people.map((p) => p.name))} there. ` : ""}
        {job.worked.length > 0 ? "You've worked there before. " : ""}
        {job.toSettle.length > 0 ? "There may be someone you know there: one company name needs checking. " : ""}
        <a href={`#/ways-in/${id}`}>{job.people.length || job.worked.length || job.toSettle.length ? "See your way in" : "See who you might know there, and its recruiters"}</a>
      </p>
    </section>
  );
}

// ---- Every job worth one ----

export function WaysIn({ who }: { who: Who }) {
  const { data, error } = useLoad(() => (who.search ? get<{ jobs: JobLine[]; companies: CompanyLine[]; contacts: number }>("/api/ways-in", { person: who.person, search: who.search }) : Promise.resolve({ jobs: [], companies: [], contacts: 0 })), [who.person, who.search]);
  const saved = data?.jobs.filter((j) => j.saved) ?? [];
  const rest = data?.jobs.filter((j) => !j.saved) ?? [];
  const list = (jobs: JobLine[]) => (
    <ul className="cards">
      {jobs.map((j) => (
        <li className="card" key={j.roleId}>
          <h3>
            <a href={`#/ways-in/${j.roleId}`}>{j.company}</a>
          </h3>
          <p className="small">{j.title}</p>
          {j.band && (
            <p>
              <Tag kind={BAND[j.band].tag}>{BAND[j.band].say}</Tag>
            </p>
          )}
          <p>{j.people.length ? `You know ${names(j.people)}.` : "No one saved there yet."}</p>
          {j.worked && <p>You've worked there before.</p>}
          {j.toSettle > 0 && <p>{plural(j.toSettle, "company name")} to check.</p>}
        </li>
      ))}
    </ul>
  );
  return (
    <>
      <Title>A way in</Title>
      <p className="lead">Someone who knows you can often get your application a proper look. For each job, see who you might know there, or find a recruiter to write to.</p>
      <MessagesDue who={who} />
      <ErrorBox error={error} />
      {!data && !error && <Loading />}
      {data && !data.jobs.length && !data.companies.length && (
        <Notice>
          <p>
            No jobs here yet. Save the ones you'd apply to, and they'll be here. <a href="#/jobs">See your jobs</a>
          </p>
        </Notice>
      )}
      {saved.length > 0 && (
        <section className="section">
          <h2>Jobs you've saved</h2>
          {list(saved)}
        </section>
      )}
      {rest.length > 0 && (
        <section className="section">
          <h2>Other strong and good jobs</h2>
          {list(rest)}
        </section>
      )}
      {data && data.companies.length > 0 && (
        <section className="section">
          <h2>Companies you've kept</h2>
          <p>None of their jobs is saved, strong or good yet, but you can still see who you might know there.</p>
          <ul className="cards">
            {data.companies.map((c) => (
              <li className="card" key={c.id}>
                <h3>
                  <a href={`#/ways-in/company/${c.id}`}>{c.company}</a>
                </h3>
                <p>{c.people.length ? `You know ${names(c.people)}.` : "No one saved there yet."}</p>
                {c.worked && <p>You've worked there before.</p>}
                {c.toSettle > 0 && <p>{plural(c.toSettle, "company name")} to check.</p>}
              </li>
            ))}
          </ul>
        </section>
      )}
      {data && data.contacts > 0 && (
        <p>
          <a href="#/contacts">See your contacts</a> ({data.contacts})
        </p>
      )}
    </>
  );
}

// ---- Contacts ----

export function Contacts({ who }: { who: Who }) {
  const { data, error, reload } = useLoad(() => get<{ contacts: (ContactItem & { jobs: { roleId: number; title: string; company: string }[] })[] }>("/api/contacts", { person: who.person, search: who.search }), [who.person, who.search]);
  const [form, setForm] = useState<"add" | string>();
  const [said, setSaid] = useState<string>();
  const [forget, setForget] = useState<ContactItem>();
  const act = useAction();
  const open = (f?: string) => {
    setSaid(undefined);
    setForm(f);
  };
  return (
    <>
      <Title>Contacts</Title>
      <p className="lead">People you've chosen to keep, because they might help with a job. They're yours across every search, and stay on this computer.</p>
      <ErrorBox error={error} />
      {!data && !error && <Loading />}
      {said && (
        <Notice kind="success">
          <p>{said}</p>
        </Notice>
      )}
      {data && (
        <>
          {!data.contacts.length && form === undefined && (
            <p>
              No one yet. You don't need to fill this in: people are added as you <a href="#/ways-in">look for a way in</a> to each job.
            </p>
          )}
          {form !== undefined ? (
            <ContactForm
              key={form}
              who={who}
              was={data.contacts.find((c) => c.id === form)}
              onSaved={(name) => {
                setSaid(`${name} is saved.`);
                setForm(undefined);
                reload();
              }}
              onCancel={() => open()}
            />
          ) : (
            <div className="actions">
              <button type="button" onClick={() => open("add")}>
                Add someone
              </button>
            </div>
          )}
          <div className="spaced">
          <ul className="cards">
            {data.contacts.map((c) => (
              <li className="card" key={c.id}>
                <ContactCard c={c} where />
                {c.jobs.length > 0 && (
                  <p className="small">
                    Could help with:{" "}
                    {c.jobs.map((j, i) => (
                      <span key={j.roleId}>
                        {i > 0 && ", "}
                        <a href={`#/ways-in/${j.roleId}`}>{`${j.title} at ${j.company}`}</a>
                      </span>
                    ))}
                  </p>
                )}
                <div className="actions">
                  <button type="button" className="secondary" onClick={() => open(c.id)}>
                    Change<span className="visually-hidden"> {c.name}</span>
                  </button>
                  <button
                    type="button"
                    className="quiet"
                    onClick={() => {
                      act.clear();
                      setForget(c);
                    }}
                  >
                    Forget<span className="visually-hidden"> {c.name}</span>
                  </button>
                </div>
              </li>
            ))}
          </ul>
          </div>
        </>
      )}
      <Confirm
        open={forget !== undefined}
        title={`Forget ${forget?.name ?? ""}?`}
        confirm="Forget them"
        busy={act.busy}
        error={act.error}
        onCancel={() => setForget(undefined)}
        onConfirm={() =>
          void act.run(async () => {
            const r = await post<{ forgotten: string }>("/api/contacts/forget", { person: who.person, id: forget!.id });
            setForget(undefined);
            setForm(undefined);
            setSaid(`${r.forgotten} has been removed from your contacts.`);
            reload();
          })
        }
      >
        <p>They're removed from your contacts for good, and this can't be undone. Messages you've written to them, and anything about them in an application, stay there until you remove them.</p>
      </Confirm>
    </>
  );
}
