/**
 * Companies worth looking at for this search, whether or not they've
 * advertised: suggested by the AI (always shown as unchecked ideas), met in
 * job ads, or named by the person. They keep or drop each one; for a kept
 * one, how its jobs are looked for and what they need to answer.
 */
import { useEffect, useId, useRef, useState } from "react";
import { get, post, type Task } from "../api.ts";
import type { Who } from "../main.tsx";
import { ErrorBox, Loading, Notice, plural, Tag, TaskView, Title, useAction, useLoad, usageLine } from "../ui.tsx";
import { ago } from "../words.ts";
import { costLine } from "./draft.tsx";
import { GetRegisters, type Register, RegisterCredit, type SponsorAnswer, Sponsors } from "./sponsors.tsx";
import { Out, SameCompany } from "./waysin.tsx";

interface Company {
  id: number;
  name: string;
  from: "suggested" | "person" | "ads";
  why?: string;
  website?: string;
  site: "found" | "unchecked" | "mismatch";
}

interface Look {
  id: number;
  kind: "board" | "search";
  name: string;
  where?: string;
  lastRun?: string;
  lastNew?: number;
  counts?: { ads: number; elsewhere?: number; noPlace?: number; boardHas?: number };
  lastError?: string;
}

interface Kept extends Company {
  looksOn: Look[];
  maybeBoards: { source: string; board: string; company: string; jobs: number; name: string }[];
  maybeSame: string[];
  careersPage?: string;
  needs?: "country";
  notes: string[];
  sponsor?: SponsorAnswer[];
}

interface View {
  kept: Kept[];
  suggested: Company[];
  dropped: Company[];
  met: { name: string; jobs: number }[];
  countries: string[];
  running?: string;
  registers?: Register[];
}

interface Estimate {
  provider: string;
  most: number;
  titles: string[];
  locations: string[];
  cost?: number;
}

const SITE: Record<Company["site"], string> = {
  found: "Its website answers and names it.",
  unchecked: "Its website couldn't be checked.",
  mismatch: "The website given doesn't seem to be its own.",
};

const list = (xs: string[]) => new Intl.ListFormat("en-GB").format(xs);
const country = (code: string) => new Intl.DisplayNames(["en-GB"], { type: "region" }).of(code.toUpperCase()) ?? code.toUpperCase();

/** Says what it'll do and cost, asks the AI, then follows it. */
function Suggest({ who, running, first, onDone }: { who: Who; running?: string; first: boolean; onDone: () => void }) {
  const [estimate, setEstimate] = useState<Estimate>();
  const [task, setTask] = useState(running);
  const [ended, setEnded] = useState<Task>();
  const a = useAction();
  const ask = () =>
    a.run(() => get<Estimate>("/api/companies/estimate", { person: who.person, search: who.search })).then((e) => {
      if (!e) return;
      setEnded(undefined);
      setEstimate(e);
    });
  const start = () =>
    a.run(() => post<{ task: string }>("/api/companies/suggest", { person: who.person, search: who.search })).then((r) => {
      if (!r) return;
      setEstimate(undefined);
      setTask(r.task);
    });
  if (task)
    return (
      <div className="card">
        <h2>Suggesting companies</h2>
        <TaskView
          id={task}
          onEnd={(t) => {
            setTask(undefined);
            setEnded(t);
            onDone();
          }}
          hint="Up to 20 websites are opened, a few at a time."
        />
      </div>
    );
  if (estimate)
    return (
      <div className="card">
        <h2>Suggest up to {estimate.most} companies?</h2>
        <p>
          That's one call to {estimate.provider}. {costLine(estimate.cost)}
        </p>
        <p>
          It's told the jobs you're looking for ({estimate.titles.slice(0, 3).join(", ")}
          {estimate.titles.length > 3 ? " and similar" : ""}), where ({estimate.locations.length ? list(estimate.locations) : "you haven't said where"}), the kinds of company you'd like or avoid, and which ones are on your list. Not your name, your CV or your pay.
        </p>
        <p className="small">Then this app opens each company's website, to see whether it answers and names the company.</p>
        <ErrorBox error={a.error} />
        <div className="actions">
          <button type="button" disabled={a.busy} onClick={start}>
            Start
          </button>
          <button type="button" className="secondary" onClick={() => setEstimate(undefined)}>
            Cancel
          </button>
        </div>
      </div>
    );
  const added = (ended?.result as { added?: number } | undefined)?.added ?? 0;
  return (
    <div className="card">
      {ended && (
        <Notice kind={ended.status === "done" ? "success" : "warning"}>
          <p>
            {ended.status === "stopped" ? "Stopped. Anything already suggested is below." : ended.status === "failed" ? `It didn't finish: ${ended.error ?? "something went wrong"}` : added ? `${added === 1 ? "1 company" : `${added} companies`} suggested, below.` : "Nothing new to suggest this time."}
          </p>
          {usageLine(ended) && <p className="small">{usageLine(ended)}</p>}
        </Notice>
      )}
      <p>{first ? "Your AI can suggest employers that hire for these jobs where you want to work, in any country." : "Want more ideas? Ones you've kept or dropped aren't suggested again."}</p>
      <ErrorBox error={a.error} />
      <div className="actions">
        <button type="button" className={first ? "" : "secondary"} disabled={a.busy} onClick={ask}>
          Suggest companies…
        </button>
      </div>
    </div>
  );
}

function About({ c }: { c: Company }) {
  return (
    <>
      {c.why && <p>{c.why}</p>}
      <p className="small">
        {c.website ? (
          <>
            <Out href={c.website}>{new URL(c.website).hostname.replace(/^www\./, "")}</Out>. {SITE[c.site]}
          </>
        ) : (
          "No website known."
        )}
      </p>
    </>
  );
}

type Say = (what: string) => void;

/** Keep, and Drop where it's on the list. Keeping reads its website for a job board, so it can take a few seconds. */
function KeepDrop({ who, c, keep = "Keep", drop = true, onDone }: { who: Who; c: { id?: number; name: string }; keep?: string; drop?: boolean; onDone: Say }) {
  const a = useAction();
  const [doing, setDoing] = useState<"keep" | "drop">();
  const send = (what: "keep" | "drop") => {
    setDoing(what);
    void a.run(() => post<{ how?: "board" | "search" | "none" }>(`/api/companies/${what}`, { person: who.person, search: who.search, ...(c.id !== undefined ? { id: c.id } : { name: c.name }) })).then((r) => {
      if (r) onDone(what === "drop" ? `Dropped ${c.name}. It won't be suggested again.` : keptSays(c.name, r.how));
    });
  };
  return (
    <>
      <ErrorBox error={a.error} />
      <div className="actions">
        <button type="button" disabled={a.busy} onClick={() => send("keep")}>
          {a.busy && doing === "keep" ? "Looking for its jobs…" : keep}
          <span className="visually-hidden"> {c.name}</span>
        </button>
        {drop && (
          <button type="button" className="secondary" disabled={a.busy} onClick={() => send("drop")}>
            Not for me<span className="visually-hidden">: {c.name}</span>
          </button>
        )}
      </div>
    </>
  );
}

const keptSays = (name: string, how?: "board" | "search" | "none") =>
  how === "board" ? `Kept ${name}. Its own job board is looked at from now on.` : how === "search" ? `Kept ${name}. Job boards are searched for its name from now on.` : `Kept ${name}. There's no way to look for its jobs by itself yet: see below.`;

function LookLine({ l }: { l: Look }) {
  const c = l.counts;
  const left = [c?.elsewhere ? `${plural(c.elsewhere, "job")} elsewhere` : "", c?.noPlace ? `${c.noPlace.toLocaleString("en-GB")} that ${c.noPlace === 1 ? "doesn't" : "don't"} say where` : ""].filter(Boolean);
  return (
    <li>
      {l.kind === "board" ? `Its own job board, on ${l.name}` : `Its ads on ${l.name}`}
      {l.where && ` (${l.where})`}.{" "}
      {l.lastError ? (
        <span className="error-text">The last look failed: {l.lastError}</span>
      ) : l.lastRun ? (
        <span className="small">
          Last looked {ago(l.lastRun)}: {c ? `${plural(c.ads, "job")}, ` : ""}
          {l.lastNew ?? 0} new.
          {left.length > 0 && ` Left out: ${left.join(", and ")}.`}
          {c?.boardHas ? ` The board has ${c.boardHas.toLocaleString("en-GB")}, more than one look reads.` : ""}
        </span>
      ) : (
        <span className="small">Not looked at yet.</span>
      )}
    </li>
  );
}

/** Which country to look in: asked, never assumed. */
function AskCountry({ who, c, countries, onDone }: { who: Who; c: Kept; countries: string[]; onDone: Say }) {
  const id = useId();
  const [code, setCode] = useState("");
  const a = useAction();
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        void a.run(() => post<{ how: "board" | "search" | "none" }>("/api/companies/keep", { person: who.person, search: who.search, id: c.id, country: code })).then((r) => r && onDone(keptSays(c.name, r.how)));
      }}
    >
      <div className="field">
        <label htmlFor={id}>Which country should job boards be searched in for {c.name}?</label>
        <select id={id} value={code} required onChange={(e) => setCode(e.target.value)}>
          <option value="">Choose one</option>
          {countries.map((x) => (
            <option key={x} value={x}>
              {country(x)}
            </option>
          ))}
        </select>
      </div>
      <ErrorBox error={a.error} />
      <div className="actions">
        <button type="submit" disabled={a.busy}>
          {a.busy ? "Looking…" : "Search there"}
        </button>
      </div>
    </form>
  );
}

/** Its right address, when none is known or the one given isn't its own. */
function SetWebsite({ who, c, onDone }: { who: Who; c: Kept; onDone: Say }) {
  const id = useId();
  const [website, setWebsite] = useState("");
  const a = useAction();
  return (
    <details>
      <summary>{c.website ? "Correct its website" : "Add its website"}</summary>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void a.run(() => post<{ how: "board" | "search" | "none" }>("/api/companies/keep", { person: who.person, search: who.search, id: c.id, website })).then((r) => {
            if (!r) return;
            setWebsite("");
            onDone(r.how === "board" ? keptSays(c.name, r.how) : `Saved ${c.name}'s website. No job board this app can read was found there.`);
          });
        }}
      >
        <div className="field">
          <label htmlFor={id}>{c.name}'s website</label>
          <input type="text" id={id} value={website} required maxLength={500} autoComplete="off" onChange={(e) => setWebsite(e.target.value)} />
        </div>
        <ErrorBox error={a.error} />
        <div className="actions">
          <button type="submit" className="secondary" disabled={a.busy}>
            {a.busy ? "Looking for its jobs…" : "Save and look there"}
          </button>
        </div>
      </form>
    </details>
  );
}

function KeptCard({ who, c, countries, onDone, reload }: { who: Who; c: Kept; countries: string[]; onDone: Say; reload: () => void }) {
  const a = useAction();
  const send = (path: string, body: object, say: string | ((r: { how?: "board" | "search" | "none" }) => string)) =>
    void a.run(() => post<{ how?: "board" | "search" | "none" }>(`/api/companies/${path}`, { person: who.person, search: who.search, id: c.id, ...body })).then((r) => r && onDone(typeof say === "string" ? say : say(r)));
  const page = c.careersPage ?? c.website;
  return (
    <li className="card">
      <h3 id={`company-${c.id}`} tabIndex={-1}>
        {c.name}
      </h3>
      <About c={c} />
      {c.looksOn.length > 0 ? (
        <ul>
          {c.looksOn.map((l) => (
            <LookLine key={l.id} l={l} />
          ))}
        </ul>
      ) : (
        <p>
          <b>No way to look for its jobs by itself yet.</b>{" "}
          {page && (
            <>
              You can look on <Out href={page}>{c.careersPage ? "its careers page" : "its website"}</Out>.
            </>
          )}
        </p>
      )}
      {c.notes.map((n) => (
        <p className="small" key={n}>
          {n}
        </p>
      ))}
      {c.needs === "country" && countries.length > 0 && <AskCountry who={who} c={c} countries={countries} onDone={onDone} />}
      {c.maybeBoards.map((b) => (
        <Notice key={`${b.source}:${b.board}`}>
          <p>
            <b>Is this its job board?</b> “{b.company}” on {b.name}, with {plural(b.jobs, "job")}. It goes by the same name, but nothing on its website links to it.
          </p>
          <div className="actions">
            <button type="button" className="secondary" disabled={a.busy} onClick={() => send("board", { source: b.source, board: b.board, theirs: true }, `Noted. ${c.name}'s own job board is looked at from now on.`)}>
              Yes, it's theirs
            </button>
            <button type="button" className="secondary" disabled={a.busy} onClick={() => send("board", { source: b.source, board: b.board, theirs: false }, `Noted. You won't be asked about that board again.`)}>
              No, it isn't
            </button>
          </div>
          <p className="small">If you don't know, leave it.</p>
        </Notice>
      ))}
      {(!c.website || c.site === "mismatch") && !c.looksOn.some((l) => l.kind === "board") && <SetWebsite who={who} c={c} onDone={onDone} />}
      <SameCompany who={who} pairs={c.maybeSame.map((n) => ({ a: n, b: c.name, people: [], workedThere: false }))} onDone={reload} />
      {c.sponsor && <Sponsors who={who} company={c.name} answers={c.sponsor} onDone={reload} />}
      <ErrorBox error={a.error} />
      <div className="actions">
        <a className="btn secondary" href={`#/ways-in/company/${c.id}`}>
          A way in<span className="visually-hidden"> to {c.name}</span>
        </a>
        {!c.looksOn.length && !c.needs && (
          <button type="button" className="secondary" disabled={a.busy} onClick={() => send("keep", {}, (r) => keptSays(c.name, r.how))}>
            {a.busy ? "Looking…" : "Try again"}
            <span className="visually-hidden"> to find {c.name}'s jobs</span>
          </button>
        )}
        <button type="button" className="quiet" disabled={a.busy} onClick={() => send("drop", {}, `Dropped ${c.name}. Its jobs aren't looked for any more; ones already found stay.`)}>
          Drop<span className="visually-hidden"> {c.name}</span>
        </button>
      </div>
    </li>
  );
}

function AddCompany({ who, onDone }: { who: Who; onDone: Say }) {
  const id = useId();
  const a = useAction();
  const [name, setName] = useState("");
  const [website, setWebsite] = useState("");
  return (
    <form
      className="card"
      onSubmit={(e) => {
        e.preventDefault();
        void a.run(() => post<{ how: "board" | "search" | "none"; company: Kept }>("/api/companies/keep", { person: who.person, search: who.search, name, website })).then((r) => {
          if (!r) return;
          setName("");
          setWebsite("");
          onDone(keptSays(r.company.name, r.how));
        });
      }}
    >
      <div className="fields">
        <div className="field">
          <label htmlFor={`${id}-name`}>Company</label>
          <input type="text" id={`${id}-name`} value={name} required maxLength={120} autoComplete="off" onChange={(e) => setName(e.target.value)} />
        </div>
        <div className="field">
          <label htmlFor={`${id}-site`}>Its website (optional)</label>
          <input type="text" id={`${id}-site`} value={website} maxLength={500} autoComplete="off" aria-describedby={`${id}-hint`} onChange={(e) => setWebsite(e.target.value)} />
          <p className="small" id={`${id}-hint`}>
            Helps find its own job board.
          </p>
        </div>
      </div>
      <ErrorBox error={a.error} />
      <div className="actions">
        <button type="submit" disabled={a.busy}>
          {a.busy ? "Looking for its jobs…" : "Keep it"}
        </button>
      </div>
    </form>
  );
}

export function Companies({ who }: { who: Who }) {
  const { data, error, reload } = useLoad(() => (who.search ? get<View>("/api/companies", { person: who.person, search: who.search }) : Promise.resolve(undefined)), [who.person, who.search]);
  const [said, setSaid] = useState("");
  // The card with the button just pressed goes; without this, a keyboard or screen reader would start again at the top.
  const next = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (!next.current || (document.activeElement && document.activeElement !== document.body)) return;
    document.getElementById(next.current)?.focus();
    next.current = undefined;
  }, [data]);

  if (!who.search)
    return (
      <>
        <Title>Companies</Title>
        <Notice>
          <p>Companies belong to a search. Start one first: it says which roles to look for.</p>
          <div className="actions">
            <a className="btn" href="#/searches/new">
              Start your first search
            </a>
          </div>
        </Notice>
      </>
    );
  const done = (at?: string) => (what: string) => {
    next.current = at;
    setSaid(what);
    reload();
  };
  const after = (id: number) => {
    const i = data!.suggested.findIndex((c) => c.id === id);
    const n = data!.suggested[i + 1] ?? data!.suggested[i - 1];
    return n ? `company-${n.id}` : "companies-kept";
  };
  return (
    <>
      <Title>Companies</Title>
      <p className="lead">Employers worth knowing about, even before they advertise. Keep the ones you'd work for, and this search looks for their jobs too.</p>
      <ErrorBox error={error} />
      {!data && !error && <Loading />}
      {data && (
        <>
          <Suggest key={`${who.person}/${who.search}`} who={who} running={data.running} first={!data.suggested.length && !data.kept.length} onDone={reload} />
          <div role="status" className="spaced">
            {said && (
              <div className="notice success">
                <p>{said}</p>
              </div>
            )}
          </div>

          {data.suggested.length > 0 && (
            <section className="section">
              <h2>Suggested, not checked</h2>
              <p>These are ideas from an AI. A company may have closed, moved, or not be hiring, so look before you count on one.</p>
              <ul className="cards">
                {data.suggested.map((c) => (
                  <li className="card" key={c.id}>
                    <h3 id={`company-${c.id}`} tabIndex={-1}>
                      {c.name}
                    </h3>
                    <About c={c} />
                    <KeepDrop who={who} c={c} onDone={done(after(c.id))} />
                  </li>
                ))}
              </ul>
            </section>
          )}

          <section className="section">
            <h2 id="companies-kept" tabIndex={-1}>
              Kept
            </h2>
            {data.kept.length === 0 ? (
              <p>None yet.</p>
            ) : (
              <>
                <p>
                  Their jobs are looked for along with the rest of this search. To look now, go to <a href="#/jobs">Jobs</a>.
                </p>
                {data.registers && <GetRegisters who={who} registers={data.registers} onDone={reload} />}
                <ul className="cards wide">
                  {data.kept.map((c) => (
                    <KeptCard key={c.id} who={who} c={c} countries={data.countries} onDone={done(`company-${c.id}`)} reload={reload} />
                  ))}
                </ul>
                {data.registers && <RegisterCredit registers={data.registers} />}
              </>
            )}
          </section>

          {data.met.length > 0 && (
            <section className="section">
              <h2>Met in job ads</h2>
              <p>Companies whose jobs this search has already found. Keep one to look for all its jobs.</p>
              <ul className="cards">
                {data.met.map((m) => (
                  <li className="card" key={m.name}>
                    <h3>{m.name}</h3>
                    <p>
                      <Tag>{plural(m.jobs, "job")} found</Tag>
                    </p>
                    <KeepDrop who={who} c={m} drop={false} onDone={done("companies-kept")} />
                  </li>
                ))}
              </ul>
            </section>
          )}

          <section className="section">
            <h2>Add one yourself</h2>
            <AddCompany who={who} onDone={done()} />
          </section>

          {data.dropped.length > 0 && (
            <section className="section">
              <details>
                <summary>Dropped ({data.dropped.length})</summary>
                <ul className="cards">
                  {data.dropped.map((c) => (
                    <li className="card" key={c.id}>
                      <h3>{c.name}</h3>
                      <KeepDrop who={who} c={c} keep="Keep after all" drop={false} onDone={done("companies-kept")} />
                    </li>
                  ))}
                </ul>
              </details>
            </section>
          )}
        </>
      )}
    </>
  );
}
