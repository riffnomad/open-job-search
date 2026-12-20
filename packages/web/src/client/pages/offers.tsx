/**
 * Weighing an offer: its terms, what they're worth against the person's own
 * numbers, what's worth asking about, and offers side by side. No score and
 * no winner. Reading a letter only fills in the form: nothing is kept until
 * they press Save.
 */
import { useRef, useState, type ReactNode } from "react";
import { get, post, upload } from "../api.ts";
import type { Who } from "../main.tsx";
import { ErrorBox, isStale, Loading, Notice, plural, Tag, Title, useAction, useLoad } from "../ui.tsx";
import { day } from "../words.ts";
import { costLine, useTask } from "./draft.tsx";
import { OfferNotes, type OfferNotesData } from "./offernotes.tsx";
import { Day, When } from "./tracking.tsx";

interface Weighed {
  worth: { what: string; is: string; note?: string }[];
  against: { yours: string; number: string; says: string; under: boolean }[];
  notCompared?: string;
  /** They've said what they want to be paid. */
  numbers: boolean;
  raise: { ask: boolean; says: string; source?: string; asOf?: string; old?: boolean }[];
}
type Terms = Record<string, unknown> & { currency?: string; period?: string; how?: string; other?: string[]; deadline?: string };
interface OfferPage extends OfferNotesData {
  state: string;
  currency: string;
  offer: (Weighed & { at: string; deadline?: string; note?: string; terms?: Terms; lines: { says: string; written?: boolean }[]; changes: { at: string; changed: string[] }[] }) | null;
  cost?: number;
  letterMax: number;
}
interface LetterRead {
  terms: Terms;
  quotes: Record<string, string>;
  dropped: { what: string; why: string }[];
}
interface ListPage {
  offers: (Weighed & { roleId: number; company: string; title: string; at: string; deadline?: string; otherSearch?: string; hasTerms: boolean })[];
  differences: { what: string; priority?: string; values: { roleId: number; company: string; text: string }[]; difference?: string }[];
  missing: { roleId: number; company: string; terms: string[] }[];
  priorities: boolean;
  waiting: { roleId: number; company: string; title: string }[];
}

const todayIs = () => {
  const d = new Date();
  return new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 10);
};
const upper = (s: string) => `${s[0]!.toUpperCase()}${s.slice(1)}`;

// ---- What it's worth ----

function Worth({ o }: { o: Weighed }) {
  return (
    <>
      <ul className="lines">
        {o.worth.map((w) => (
          <li key={w.what}>
            <div>
              <p>{w.what}</p>
              {w.note && <p className="small">{w.note}</p>}
            </div>
            <b>{w.is}</b>
          </li>
        ))}
      </ul>
      {o.against.length > 0 && (
        <p>
          Guaranteed pay against your own numbers:{" "}
          {o.against.map((a, i) => (
            <span key={a.yours}>
              {i > 0 && ", "}
              <b>{a.says}</b> your {a.yours} ({a.number})
            </span>
          ))}
          .
        </p>
      )}
      {o.notCompared && <p className="small">{o.notCompared}</p>}
      {!o.numbers && (
        <p className="small">
          You haven't said what you want to be paid, so there's nothing to compare the pay with. <a href="#/search">Say what this search wants</a>
        </p>
      )}
    </>
  );
}

function Raise({ items }: { items: Weighed["raise"] }) {
  const list = (xs: Weighed["raise"]) => (
    <ul>
      {xs.map((r) => (
        <li key={r.says}>
          {r.says}
          {r.source && (
            <>
              {" "}
              <span className="small">
                <a href={r.source} target="_blank" rel="noopener noreferrer">
                  The rule<span className="visually-hidden"> (opens in a new tab)</span>
                </a>
                , checked {day(r.asOf!)}
                {r.old ? ". That's a while ago, so check it's still right" : ""}.
              </span>
            </>
          )}
        </li>
      ))}
    </ul>
  );
  const [ask, know] = [items.filter((r) => r.ask), items.filter((r) => !r.ask)];
  return (
    <>
      {ask.length > 0 && (
        <section className="section">
          <h2>Worth asking about</h2>
          {list(ask)}
        </section>
      )}
      {know.length > 0 && (
        <section className="section">
          <h2>Worth knowing</h2>
          {list(know)}
        </section>
      )}
    </>
  );
}

// ---- The form ----

/** Every field as text, by "term.field"; "w.term" is "1" when they have it in writing. */
type Fields = Record<string, string>;

const TERMS = ["base", "bonus", "pension", "salarySacrifice", "holiday", "notice", "probation", "officeDays", "start", "signOn", "relocation", "equity", "nonCompete", "visa", "conditions"];
const BOOLEANS = new Set(["bonus.guaranteed", "salarySacrifice.offered", "visa.sponsored", "conditions.conditional", "equity.listed"]);
const TEXTS = new Set(["pension.on", "holiday.bankHolidays", "start.on", "relocation.note", "equity.type", "equity.onLeaving", "conditions.on"]);

function toFields(t: Terms | undefined, currency: string): Fields {
  const f: Fields = { currency: t?.currency ?? currency, period: t?.period ?? "year", other: (t?.other ?? []).join("\n") };
  for (const k of TERMS) {
    const v = t?.[k] as Record<string, unknown> | undefined;
    if (!v) continue;
    for (const [name, x] of Object.entries(v)) if (name !== "how" && x !== undefined) f[`${k}.${name}`] = typeof x === "boolean" ? (x ? "yes" : "no") : String(x);
    if (((v.how as string | undefined) ?? t!.how) === "written") f[`w.${k}`] = "1";
  }
  return f;
}

/** The field each term can't be without: empty, the term isn't there. */
const MAIN: Record<string, string[]> = { base: ["amount"], bonus: ["amount", "percent"], pension: ["percent"], salarySacrifice: ["offered"], holiday: ["days"], notice: ["weeks", "months"], probation: ["months"], officeDays: ["days"], start: ["on"], signOn: ["amount"], relocation: ["amount", "note"], equity: ["type"], nonCompete: ["months"], visa: ["sponsored"], conditions: ["conditional"] };

function fromFields(f: Fields): Terms {
  const out: Terms = { currency: f.currency!.trim().toUpperCase(), period: f.period!, other: (f.other ?? "").split("\n").map((x) => x.trim()).filter(Boolean) };
  for (const k of TERMS) {
    if (!MAIN[k]!.some((x) => f[`${k}.${x}`]?.trim())) continue;
    const v: Record<string, unknown> = { how: f[`w.${k}`] ? "written" : "told" };
    for (const [id, raw] of Object.entries(f)) {
      if (!id.startsWith(`${k}.`) || !raw.trim()) continue;
      v[id.slice(k.length + 1)] = BOOLEANS.has(id) ? raw === "yes" : TEXTS.has(id) ? raw.trim() : Number(raw);
    }
    out[k] = v;
  }
  return out;
}

interface FormCtx {
  f: Fields;
  set: (id: string, v: string) => void;
  quotes: Record<string, string>;
}

function Num({ c, id, label, step = "any", max }: { c: FormCtx; id: string; label: string; step?: string; max?: number }) {
  return (
    <div className="field">
      <label htmlFor={`of-${id}`}>{label}</label>
      <input type="number" id={`of-${id}`} min={0} max={max} step={step} inputMode="decimal" value={c.f[id] ?? ""} onChange={(e) => c.set(id, e.target.value)} />
    </div>
  );
}

function Pick({ c, id, label, options }: { c: FormCtx; id: string; label: string; options: [string, string][] }) {
  return (
    <div className="field">
      <label htmlFor={`of-${id}`}>{label}</label>
      <select id={`of-${id}`} value={c.f[id] ?? ""} onChange={(e) => c.set(id, e.target.value)}>
        {options.map(([v, say]) => (
          <option key={v} value={v}>
            {say}
          </option>
        ))}
      </select>
    </div>
  );
}

function Txt({ c, id, label }: { c: FormCtx; id: string; label: string }) {
  return (
    <div className="field">
      <label htmlFor={`of-${id}`}>{label}</label>
      <input type="text" id={`of-${id}`} maxLength={300} value={c.f[id] ?? ""} onChange={(e) => c.set(id, e.target.value)} />
    </div>
  );
}

const YES_NO: [string, string][] = [
  ["", "Not said"],
  ["yes", "Yes"],
  ["no", "No"],
];

function Term({ c, k, title, children }: { c: FormCtx; k: string; title: string; children: ReactNode }) {
  return (
    <fieldset className="offer-term">
      <legend>{title}</legend>
      <div className="fields">{children}</div>
      {c.quotes[k] && <p className="small">The letter says: “{c.quotes[k]}”</p>}
      <div className="inline-check">
        <input type="checkbox" id={`of-w-${k}`} checked={!!c.f[`w.${k}`]} onChange={(e) => c.set(`w.${k}`, e.target.checked ? "1" : "")} />
        <label htmlFor={`of-w-${k}`}>
          I have this in writing<span className="visually-hidden">: {title}</span>
        </label>
      </div>
    </fieldset>
  );
}

const MORE = ["signOn", "relocation", "equity", "salarySacrifice", "nonCompete", "visa"];

function TermFields({ c }: { c: FormCtx }) {
  const { f } = c;
  const [more] = useState(() => MORE.some((k) => MAIN[k]!.some((x) => f[`${k}.${x}`])));
  return (
    <>
      <Term c={c} k="base" title="Pay">
        <Num c={c} id="base.amount" label="Base pay, before tax" />
        <Pick
          c={c}
          id="period"
          label="For each"
          options={[
            ["year", "Year"],
            ["day", "Day"],
            ["hour", "Hour"],
          ]}
        />
        <div className="field">
          <label htmlFor="of-currency">Currency (three letters)</label>
          <input type="text" id="of-currency" maxLength={3} pattern="[A-Za-z]{3}" required value={f.currency ?? ""} onChange={(e) => c.set("currency", e.target.value)} />
        </div>
      </Term>
      <Term c={c} k="bonus" title="Bonus">
        <Num c={c} id="bonus.amount" label="An amount a year" />
        <Num c={c} id="bonus.percent" label="Or a percentage of pay" max={500} />
        <Pick
          c={c}
          id="bonus.guaranteed"
          label="Is it guaranteed?"
          options={[
            ["", "No, or not said"],
            ["yes", "Yes, guaranteed"],
            ["no", "No, it's a target"],
          ]}
        />
      </Term>
      <Term c={c} k="pension" title="Pension">
        <Num c={c} id="pension.percent" label="What they pay in (%)" max={100} />
        <Pick
          c={c}
          id="pension.on"
          label="A percentage of what?"
          options={[
            ["", "Not said"],
            ["full", "Your whole salary"],
            ["band", "Part of it (“qualifying earnings”)"],
            ["unknown", "I don't know"],
          ]}
        />
      </Term>
      <Term c={c} k="holiday" title="Holiday">
        <Num c={c} id="holiday.days" label="Days a year" max={100} />
        <Pick
          c={c}
          id="holiday.bankHolidays"
          label="Bank holidays"
          options={[
            ["", "Not said"],
            ["plus", "On top of those days"],
            ["including", "Included in them"],
            ["unknown", "I don't know"],
          ]}
        />
      </Term>
      <Term c={c} k="officeDays" title="Office days">
        <Num c={c} id="officeDays.days" label="Days a week on site" max={7} />
      </Term>
      <Term c={c} k="start" title="Start date">
        <Day id="of-start.on" label="First day" value={f["start.on"] ?? ""} set={(v) => c.set("start.on", v)} />
      </Term>
      <Term c={c} k="probation" title="Probation">
        <Num c={c} id="probation.months" label="Months" max={24} />
      </Term>
      <Term c={c} k="notice" title="Notice, once probation is over">
        <Num c={c} id="notice.months" label="Months" max={24} />
        <Num c={c} id="notice.weeks" label="Or weeks" max={104} />
      </Term>
      <Term c={c} k="conditions" title="Does it depend on anything?">
        <Pick
          c={c}
          id="conditions.conditional"
          label="Is the offer conditional?"
          options={[
            ["", "Not said"],
            ["yes", "Yes, on checks or references, say"],
            ["no", "No, it's unconditional"],
          ]}
        />
        <Txt c={c} id="conditions.on" label="On what? (optional)" />
      </Term>
      <details open={more}>
        <summary>Less common: sign-on bonus, relocation, shares, salary sacrifice, a non-compete, a visa</summary>
        <Term c={c} k="signOn" title="Sign-on bonus">
          <Num c={c} id="signOn.amount" label="Amount" />
          <Num c={c} id="signOn.clawbackMonths" label="Paid back if you leave within (months)" max={60} />
        </Term>
        <Term c={c} k="relocation" title="Help with moving">
          <Num c={c} id="relocation.amount" label="Amount" />
          <Txt c={c} id="relocation.note" label="What it covers" />
        </Term>
        <Term c={c} k="equity" title="Shares or options">
          <Pick
            c={c}
            id="equity.type"
            label="What kind?"
            options={[
              ["", "None"],
              ["options", "Options"],
              ["emi", "EMI options"],
              ["rsu", "Share units (RSUs)"],
              ["growth-shares", "Growth shares"],
              ["other", "Something else"],
            ]}
          />
          <Num c={c} id="equity.units" label="How many" />
          <Num c={c} id="equity.companyValue" label="What the company says they're worth" />
          <Num c={c} id="equity.cautiousValue" label="A cautious value, if you have one" />
          <Num c={c} id="equity.strike" label="Price to buy each one" />
          <Num c={c} id="equity.vestingYears" label="Yours bit by bit over (years)" max={10} />
          <Num c={c} id="equity.cliffMonths" label="Months before any are yours" max={60} />
          <Txt c={c} id="equity.onLeaving" label="What happens to them if you leave" />
          <Pick c={c} id="equity.listed" label="Is the company on a stock market?" options={YES_NO} />
        </Term>
        <Term c={c} k="salarySacrifice" title="Salary sacrifice">
          <Pick c={c} id="salarySacrifice.offered" label="Can you pay into the pension this way?" options={YES_NO} />
        </Term>
        <Term c={c} k="nonCompete" title="Not working for a competitor afterwards">
          <Num c={c} id="nonCompete.months" label="Months (0 for none)" max={60} />
        </Term>
        <Term c={c} k="visa" title="Visa">
          <Pick c={c} id="visa.sponsored" label="Will they sponsor one?" options={YES_NO} />
        </Term>
      </details>
      <label htmlFor="of-other">Anything else they offer, one to a line (optional)</label>
      <textarea id="of-other" rows={3} maxLength={4000} value={f.other ?? ""} onChange={(e) => c.set("other", e.target.value)} placeholder={"Private health cover\n£1,000 a year for training"} />
    </>
  );
}

function ReadLetter({ v, who, onRead }: { v: OfferPage; who: Who; onRead: (r: LetterRead) => void }) {
  const [text, setText] = useState("");
  const [picked, setPicked] = useState<File>();
  const file = useRef<HTMLInputElement>(null);
  const t = useTask((task) => {
    if (task.status === "done") onRead(task.result as LetterRead);
  });
  return (
    <details className="card">
      <summary>Have a letter or email? Fill the form in from it</summary>
      <p>
        Your AI reads it and fills in the form below, for you to check. The letter goes to your AI provider as it is, with your name and address if they're in it, so take out anything you'd rather not send. It isn't kept here. {costLine(v.cost)}
      </p>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (picked) t.start(() => upload<{ task: string }>(`/api/offers/${v.role.roleId}/read/upload`, { person: who.person, search: who.search! }, picked));
        }}
      >
        <label htmlFor="offer-pdf">The letter, as a PDF</label>
        <input ref={file} id="offer-pdf" type="file" accept="application/pdf,.pdf" onChange={(e) => setPicked(e.target.files?.[0])} />
        <div className="actions">
          <button type="submit" className="secondary" disabled={t.busy || !picked}>
            Read this PDF
          </button>
        </div>
      </form>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          t.start(() => post<{ task: string }>(`/api/offers/${v.role.roleId}/read`, { person: who.person, search: who.search, text }));
        }}
      >
        <label htmlFor="offer-text">Or paste its words</label>
        <textarea id="offer-text" rows={6} value={text} maxLength={v.letterMax} onChange={(e) => setText(e.target.value)} />
        <div className="actions">
          <button type="submit" className="secondary" disabled={t.busy || !text.trim()}>
            Read these words
          </button>
        </div>
      </form>
      <ErrorBox error={t.error} />
      {t.view}
    </details>
  );
}

function TermsForm({ v, who, onSaved, reload, cancel }: { v: OfferPage; who: Who; onSaved: (n: OfferPage) => void; reload: () => void; cancel?: () => void }) {
  // What they've typed, and what was read from a letter, is kept in this tab, so a reload doesn't lose it: only while nothing else was recorded.
  const key = `ojs.offer.${who.person}.${who.search}.${v.role.roleId}.${v.seen}`;
  const [s, setS] = useState<{ f: Fields; at: string; deadline: string; read?: LetterRead }>(() => {
    const kept = sessionStorage.getItem(key);
    return kept ? JSON.parse(kept) : { f: toFields(v.offer?.terms, v.currency), at: todayIs(), deadline: v.offer?.deadline ?? "" };
  });
  const read = s.read;
  const a = useAction();
  const change = (n: Partial<typeof s>) =>
    setS((was) => {
      const next = { ...was, ...n };
      sessionStorage.setItem(key, JSON.stringify(next));
      return next;
    });
  const set = (id: string, x: string) =>
    setS((was) => {
      const next = { ...was, f: { ...was.f, [id]: x } };
      sessionStorage.setItem(key, JSON.stringify(next));
      return next;
    });
  const found = read ? Object.keys(read.quotes).length + (read.terms.other?.length ?? 0) : 0;
  return (
    <>
      <ReadLetter
        v={v}
        who={who}
        onRead={(r) => {
          const from = toFields(r.terms, s.f.currency ?? v.currency);
          const others = [...new Set([...(s.f.other ?? "").split("\n"), ...(r.terms.other ?? [])].map((x) => x.trim()).filter(Boolean))].join("\n");
          // A term the letter gives replaces that whole term; the rest of the form stays.
          const kept = Object.fromEntries(Object.entries(s.f).filter(([id]) => !(id.split(".")[0]! in r.quotes) && !(id.startsWith("w.") && id.slice(2) in r.quotes)));
          const { currency, period, other: _, ...terms } = from;
          change({ f: { ...kept, ...terms, ...("base" in r.quotes ? { currency: currency!, period: period! } : {}), other: others }, ...(r.terms.deadline ? { deadline: r.terms.deadline } : {}), read: r });
        }}
      />
      {read && (
        <Notice kind={found ? "info" : "warning"}>
          <p role="status">{found ? `${plural(found, "thing")} filled in from the letter. Check each one against its words, then press Save: nothing is kept until you do.` : "The AI found no terms it could fill in from that. Put in what you know below."}</p>
          {read.dropped.length > 0 && (
            <>
              <p>Left out, so look for these yourself:</p>
              <ul>
                {read.dropped.map((d) => (
                  <li key={d.what + d.why}>
                    {upper(d.what)}: {d.why}.
                  </li>
                ))}
              </ul>
            </>
          )}
        </Notice>
      )}
      <form
        key={read ? "read" : "form"}
        className="card"
        onSubmit={(e) => {
          e.preventDefault();
          void a.run(() => post<OfferPage>(`/api/offers/${v.role.roleId}/save`, { person: who.person, search: who.search, seen: v.seen, at: s.at, deadline: s.deadline || null, terms: fromFields(s.f) })).then((r) => {
            if (!r) return;
            sessionStorage.removeItem(key);
            onSaved(r);
          });
        }}
      >
        <h2>What they've offered</h2>
        <p className="small">Fill in what you know and leave the rest: what's missing is worth asking them. Saving isn't an answer to them.</p>
        <TermFields c={{ f: s.f, set, quotes: read?.quotes ?? {} }} />
        <div className="fields">
          <When id="of-at" label={v.offer ? "Which day did you hear this?" : "Which day did the offer come?"} value={s.at} set={(at) => change({ at })} />
          <Day id="of-deadline" label="When do they need an answer by? (if they said)" value={s.deadline} set={(deadline) => change({ deadline })} />
        </div>
        {read?.quotes.deadline && <p className="small">The letter says: “{read.quotes.deadline}”</p>}
        <ErrorBox error={a.error} />
        <div className="actions">
          <button type="submit" disabled={a.busy}>
            Save
          </button>
          {isStale(a.error) && (
            <button type="button" className="secondary" onClick={reload}>
              Reload
            </button>
          )}
          {cancel && (
            <button
              type="button"
              className="secondary"
              onClick={() => {
                sessionStorage.removeItem(key);
                cancel();
              }}
            >
              Cancel
            </button>
          )}
        </div>
      </form>
    </>
  );
}

// ---- One offer ----

export function Offer({ who, id }: { who: Who; id: string }) {
  const { data, error, reload } = useLoad(() => get<OfferPage>(`/api/offers/${id}`, { person: who.person, search: who.search }), [who.person, who.search, id]);
  const [fresh, setFresh] = useState<OfferPage>();
  const [changing, setChanging] = useState(false);
  const [said, setSaid] = useState("");
  const v = fresh ?? data;
  if (!v) return error ? <ErrorBox error={error} /> : <Loading />;
  const o = v.offer;
  const again = () => {
    setFresh(undefined);
    reload();
  };
  const application = <a href={`#/applications/${id}`}>See the application</a>;
  if (v.state === "drafting" || v.state === "ended")
    return (
      <>
        <Title>Offer from {v.role.company}</Title>
        <p>
          {v.accepted ? "You've accepted this one. Congratulations!" : v.state === "ended" ? "This application has ended." : "You haven't noted that you sent this application yet."} {application}
        </p>
        {v.accepted && <OfferNotes v={v} who={who} reload={again} />}
      </>
    );
  const hasTerms = !!o?.lines.length;
  const form = changing || !hasTerms;
  return (
    <>
      <Title>Offer from {v.role.company}</Title>
      <p className="lead">{v.role.title}</p>
      <p>
        {o ? `It came ${day(o.at)}${o.deadline ? `. They need an answer by ${day(o.deadline)}` : ""}.` : "An offer is good news, whatever you decide. Put in what they've told you, and see what it's worth to you."} {application}
      </p>
      {o?.note && <p className="small">Your note: {o.note}</p>}
      <p className="small" role="status">
        {said}
      </p>
      {form ? (
        <TermsForm
          key={v.seen}
          v={v}
          who={who}
          reload={again}
          onSaved={(n) => {
            setFresh(n);
            setChanging(false);
            setSaid("Saved.");
            window.scrollTo(0, 0);
          }}
          {...(hasTerms ? { cancel: () => setChanging(false) } : {})}
        />
      ) : (
        <>
          {o!.worth.length > 0 && (
            <section className="section">
              <h2>What it's worth</h2>
              <div className="card">
                <Worth o={o!} />
              </div>
            </section>
          )}
          <Raise items={o!.raise} />
          <section className="section">
            <h2>The terms</h2>
            <div className="card">
              <ul className="lines">
                {o!.lines.map((l) => (
                  <li key={l.says}>
                    <p>{l.says}</p>
                    {l.written !== undefined && <Tag kind={l.written ? "good" : "neutral"}>{l.written ? "In writing" : "Told"}</Tag>}
                  </li>
                ))}
              </ul>
              {o!.changes.map((c, i) => (
                <p className="small" key={i}>
                  Changed {day(c.at)}: {c.changed.join(", ")}.
                </p>
              ))}
              <div className="actions">
                <button
                  type="button"
                  className="secondary"
                  onClick={() => {
                    setSaid("");
                    setChanging(true);
                  }}
                >
                  Change the terms
                </button>
              </div>
            </div>
          </section>
          <OfferNotes v={v} who={who} reload={again} />
          <p>
            <a href="#/offers">See all your offers</a>
          </p>
        </>
      )}
    </>
  );
}

// ---- All of them ----

export function Offers({ who }: { who: Who }) {
  const { data, error } = useLoad(() => (who.search ? get<ListPage>("/api/offers", { person: who.person, search: who.search }) : Promise.resolve(undefined)), [who.person, who.search]);
  if (!who.search)
    return (
      <>
        <Title>Offers</Title>
        <p>
          Offers belong to a search. <a href="#/searches/new">Start a search</a> first.
        </p>
      </>
    );
  if (error) return <ErrorBox error={error} />;
  if (!data) return <Loading />;
  const several = data.offers.length > 1;
  return (
    <>
      <Title>Offers</Title>
      <p className="lead">What each offer is worth against your own numbers, and how they differ. There's no score and no winner: what matters most is yours to weigh.</p>
      {data.offers.length > 0 && (
        <section className="section">
          <h2>Open offers</h2>
          <ul className="cards">
            {data.offers.map((o) => (
              <li className="card" key={`${o.otherSearch ?? ""}-${o.roleId}`}>
                <h3>{o.company}</h3>
                <p className="small">
                  {o.title}
                  {o.deadline ? `. Answer by ${day(o.deadline)}` : ""}
                </p>
                {o.hasTerms ? <Worth o={o} /> : <p>No terms put in yet.</p>}
                {o.otherSearch ? (
                  <p className="small">From your search “{o.otherSearch}”: switch to it to open this.</p>
                ) : (
                  <div className="actions">
                    <a className="btn secondary" href={`#/offers/${o.roleId}`}>
                      {o.hasTerms ? "Open it" : "Put in the terms"}
                      <span className="visually-hidden">: {o.company}</span>
                    </a>
                  </div>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}
      {several && (
        <section className="section">
          <h2>How they differ</h2>
          {data.differences.length ? (
            <>
              <p className="small">{data.priorities ? "In the order of what matters most to you in this search." : "You haven't said what matters most to you, so these are in no special order."}</p>
              <div className="card">
                <ul className="lines">
                  {data.differences.map((d) => (
                    <li key={d.what}>
                      <div>
                        <p>
                          <b>{d.difference ?? upper(d.what)}</b>
                        </p>
                        <p className="small">
                          {d.difference ? `${upper(d.what)}: ` : ""}
                          {d.values.map((x) => `${x.company} ${x.text}`).join("; ")}
                        </p>
                      </div>
                      {d.priority && <Tag kind="info">{upper(d.priority)}</Tag>}
                    </li>
                  ))}
                </ul>
              </div>
            </>
          ) : (
            <p>Nothing to compare yet. Put in more of each offer's terms.</p>
          )}
          {data.missing.map((m) => (
            <p className="small" key={m.roleId}>
              Not known for {m.company}: {m.terms.join(", ")}.
            </p>
          ))}
        </section>
      )}
      <section className="section">
        <h2>{data.offers.length ? "Another offer?" : "Got an offer?"}</h2>
        {data.waiting.length ? (
          <div className="card">
            <ul className="lines">
              {data.waiting.map((w) => (
                <li key={w.roleId}>
                  <p>
                    {w.title} at {w.company}
                  </p>
                  <a href={`#/offers/${w.roleId}`}>
                    They've made an offer<span className="visually-hidden">: {w.company}</span>
                  </a>
                </li>
              ))}
            </ul>
          </div>
        ) : (
          <p>
            Offers start from an application you've sent. <a href="#/applications">See your applications</a>
          </p>
        )}
      </section>
    </>
  );
}
