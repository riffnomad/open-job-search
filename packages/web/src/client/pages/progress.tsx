/**
 * Step 8: how this search's applications went. Counts, never a score, with
 * the applications behind each one a press away. Silence is unknown, not a
 * no; the numbers can't show what caused what, and the page says so.
 */
import { useState, type ReactNode } from "react";
import { get, post } from "../api.ts";
import type { Who } from "../main.tsx";
import { ErrorBox, isStale, Loading, Notice, plural, Title, useAction, useLoad } from "../ui.tsx";
import { day, OUTCOME, type Outcome } from "../words.ts";

interface Tally {
  sent: number;
  heard: number;
  stage: number;
  offer: number;
  forward: number;
}

type GroupKey = "band" | "source" | "way" | "letter";

interface App {
  roleId: number;
  title: string;
  company: string;
  sentOn: string;
  counted: boolean;
  heard: boolean;
  stage: boolean;
  offer: boolean;
  outcome?: Outcome;
  groups: Record<GroupKey, string>;
}

interface View {
  stats: {
    sent: number;
    tooNew: number;
    counted: Tally;
    waiting: number;
    ended: Partial<Record<Outcome, number>>;
    medianDaysToReply?: number;
    percentages: boolean;
    by: Record<GroupKey, Record<string, Tally>>;
  };
  applications: App[];
  places: Record<string, string>;
  ask?: { id: string; based: number };
}

/** Percentages only from this many, as in core. */
const PERCENT_FROM = 20;
const share = (n: number, of: number) => `${n} of ${of}${of >= PERCENT_FROM ? ` (${Math.round((100 * n) / of)}%)` : ""}`;
const days = (n: number) => (n === 0 ? "the same day" : plural(n, "day"));

const BANDS = ["strong", "good", "maybe", "weak", "not judged"];
const BAND: Record<string, string> = { strong: "Strong fit", good: "Good fit", maybe: "Maybe", weak: "Weak fit", "not judged": "Not judged" };
const WAY: Record<string, string> = { warm: "You have a contact there", cold: "No contact there" };
const LETTER: Record<string, string> = { letter: "With a letter", "no letter": "Without a letter" };

/** Where one application got to, in a few words. */
const standing = (a: App) => (a.outcome ? OUTCOME[a.outcome] : a.offer ? "An offer" : a.stage ? "Reached a stage" : a.heard ? "They've answered" : a.counted ? "No answer yet" : "Too new to tell");

/** A count that opens the applications behind it. */
function Count({ label, says, apps }: { label: string; says: string; apps: App[] }) {
  const words = (
    <>
      {label}: <span className="count">{says}</span>
    </>
  );
  if (!apps.length) return <p className="count-row">{words}</p>;
  return (
    <details className="count-row">
      <summary>{words}</summary>
      <ul>
        {apps.map((a) => (
          <li key={a.roleId}>
            <a href={`#/applications/${a.roleId}`}>{a.title || "An application"}</a>
            {a.company ? `, ${a.company}` : ""}
            <br />
            <span className="small">
              Sent {day(a.sentOn)}. {standing(a)}.
            </span>
          </li>
        ))}
      </ul>
    </details>
  );
}

function Split({ title, hint, rows }: { title: string; hint?: string; rows: { key: string; label: string; tally: Tally; apps: App[] }[] }) {
  // One group has nothing to be set beside.
  if (rows.length < 2) return null;
  return (
    <div className="card">
      <h3>{title}</h3>
      {hint && <p className="small">{hint}</p>}
      {rows.map((r) => (
        <Count key={r.key} label={r.label} says={`${share(r.tally.forward, r.tally.sent)} moved forward`} apps={r.apps} />
      ))}
    </div>
  );
}

interface Question {
  seen: string;
  ask: string;
  yes: string;
  /** Where to go, once they've said they'd like to change it. */
  next: ReactNode;
}

/** The question a gap raises, in the person's words. The counts behind it are core's. */
function question(v: View, id: string): Question | undefined {
  const by = v.stats.by;
  const of = (a: Tally | undefined, b: Tally, group: string, rest: string) => (a ? `${a.forward ? share(a.forward, a.sent) : `None of ${a.sent}`} ${group} moved forward. ${share(b.forward, b.sent)} ${rest} did.` : "");
  const add = (a?: Tally, b?: Tally): Tally => ({ sent: (a?.sent ?? 0) + (b?.sent ?? 0), heard: (a?.heard ?? 0) + (b?.heard ?? 0), stage: (a?.stage ?? 0) + (b?.stage ?? 0), offer: (a?.offer ?? 0) + (b?.offer ?? 0), forward: (a?.forward ?? 0) + (b?.forward ?? 0) });
  if (id === "no-replies")
    return {
      seen: `None of ${v.stats.counted.sent} applications has had an answer yet. Silence is common, and it may be chance or a slow market.`,
      ask: "Would it help to look again at what you send, and at the jobs you choose?",
      yes: "Yes, I'll look again",
      next: (
        <>
          Start with the CV in <a href="#/applications">one recent application</a>, or with <a href="#/search">what this search looks for</a>.
        </>
      ),
    };
  if (id === "band-maybe" || id === "band-weak") {
    const band = id.slice("band-".length);
    return {
      seen: of(by.band[band], add(by.band.strong, by.band.good), `“${band}” jobs`, "strong or good ones"),
      ask: `Keep applying to “${band}” jobs, or mostly to strong and good ones?`,
      yes: "Mostly strong and good ones",
      next: (
        <>
          <a href="#/jobs">Your jobs</a> are listed with the strongest first.
        </>
      ),
    };
  }
  if (id === "letter")
    return { seen: of(by.letter["no letter"], by.letter.letter!, "sent without a letter", "with one"), ask: "Write a letter for more of them, even when it's optional?", yes: "Yes, more letters", next: <>You can have one drafted in each of your <a href="#/applications">applications</a>.</> };
  if (id === "way-in")
    return { seen: of(by.way.cold, by.way.warm!, "where you have no contact", "where you have one"), ask: "Look for someone you know there before you apply?", yes: "Yes, I'll look first", next: <><a href="#/ways-in">A way in</a> shows who you might know at each company.</> };
  if (id.startsWith("source-")) {
    const key = Object.keys(by.source).find((s) => `source-${s.replace(/\s+/g, "-")}` === id);
    if (!key) return undefined;
    const g = by.source[key]!;
    const c = v.stats.counted;
    const rest = { ...c, sent: c.sent - g.sent, forward: c.forward - g.forward };
    const place = v.places[key];
    return {
      seen: of(g, rest, place ? `found on ${place}` : "you added yourself", "found elsewhere"),
      ask: place ? `Keep looking on ${place}, or spend that time on the places that worked better?` : "Spend more of your time on the jobs found for you here?",
      yes: place ? "Look elsewhere more" : "Yes, more of those",
      next: place ? <>You can change <a href="#/jobs/where">where this search looks</a>.</> : <>They're in <a href="#/jobs">your jobs</a>.</>,
    };
  }
  return undefined;
}

function Ask({ who, view, reload }: { who: Who; view: View; reload: () => void }) {
  const a = useAction();
  const [answered, setAnswered] = useState<"changed" | "kept">();
  const [q] = useState(() => view.ask && question(view, view.ask.id));
  if (!view.ask || !q) return null;
  const answer = (say: "changed" | "kept") => a.run(() => post("/api/progress/answer", { person: who.person, search: who.search, id: view.ask!.id, based: view.ask!.based, answer: say })).then((r) => r && setAnswered(say));
  if (answered)
    return (
      <Notice kind="success">
        <p role="status">{answered === "changed" ? <>Noted. Nothing has been changed for you. {q.next}</> : "Noted: you'll keep going as you are. It won't come up again until a few more applications are in."}</p>
      </Notice>
    );
  return (
    <section className="section">
      <h2>Worth a thought</h2>
      <div className="card">
        <p>{q.seen}</p>
        <p>
          <b>{q.ask}</b>
        </p>
        {view.ask.id !== "no-replies" && <p className="small">Chance alone would rarely leave a gap this wide, but the counts can't say why it's there.</p>}
        <ErrorBox error={a.error} />
        <div className="actions">
          {isStale(a.error) ? (
            <button type="button" onClick={reload}>
              Reload
            </button>
          ) : (
            <>
              <button type="button" className="secondary" disabled={a.busy} onClick={() => void answer("changed")}>
                {q.yes}
              </button>
              <button type="button" className="secondary" disabled={a.busy} onClick={() => void answer("kept")}>
                Keep going as I am
              </button>
            </>
          )}
        </div>
      </div>
    </section>
  );
}

export function HowItsGoing({ who }: { who: Who }) {
  const { data, error, reload } = useLoad(() => (who.search ? get<View>("/api/progress", { person: who.person, search: who.search }) : Promise.resolve(undefined)), [who.person, who.search]);
  const title = <Title>How it's going</Title>;
  if (!who.search)
    return (
      <>
        {title}
        <p>
          This belongs to a search. <a href="#/searches/new">Start a search</a> first.
        </p>
      </>
    );
  if (error) return <ErrorBox error={error} />;
  if (!data) return <Loading />;
  const { stats: s, applications: apps } = data;
  const c = s.counted;
  const counted = apps.filter((a) => a.counted);
  if (!s.sent)
    return (
      <>
        {title}
        <p className="lead">Once you've sent an application, this shows how they went.</p>
        <p>
          Nothing sent yet. <a href="#/applications">See your applications</a>
        </p>
      </>
    );
  const tooNew = <Count label="Too new to tell" says={String(s.tooNew)} apps={apps.filter((a) => !a.counted)} />;
  if (!c.sent)
    return (
      <>
        {title}
        <p className="lead">{s.sent === 1 ? "Your application went" : `Your ${s.sent} applications all went`} in the last two weeks or so. That's too soon to tell: silence this early means nothing.</p>
        <div className="card">{tooNew}</div>
      </>
    );
  const split = (key: GroupKey, label: (k: string) => string, order: (a: string, b: string) => number = () => 0) =>
    Object.keys(s.by[key])
      .filter((k) => s.by[key][k]!.sent)
      .sort(order)
      .map((k) => ({ key: k, label: label(k), tally: s.by[key][k]!, apps: counted.filter((a) => a.groups[key] === k) }));
  const ends = (Object.keys(OUTCOME) as Outcome[]).filter((o) => s.ended[o]);
  const splits = [
    <Split key="band" title="How well the job fitted" rows={split("band", (k) => BAND[k] ?? k, (a, b) => BANDS.indexOf(a) - BANDS.indexOf(b))} />,
    <Split key="source" title="Where it was found" rows={split("source", (k) => data.places[k] ?? "Added by you", (a, b) => s.by.source[b]!.sent - s.by.source[a]!.sent)} />,
    <Split key="way" title="Someone you know there" hint="From the contacts you have saved now." rows={split("way", (k) => WAY[k]!)} />,
    <Split key="letter" title="A cover letter" rows={split("letter", (k) => LETTER[k]!)} />,
  ];
  const anySplit = (["band", "source", "way", "letter"] as const).some((k) => Object.values(s.by[k]).filter((t) => t.sent).length > 1);
  return (
    <>
      {title}
      <p className="lead">What came of the applications in this search. Open a count to see the ones behind it.</p>
      <section className="section">
        <h2>So far</h2>
        <div className="card">
          <Count label="Sent" says={String(s.sent)} apps={apps} />
          {s.tooNew > 0 && tooNew}
          <p className="small">{s.tooNew > 0 ? `The rest of this page is about the other ${c.sent}: ` : `All ${c.sent} count here: `}sent two weeks ago or more, or already answered.</p>
          <Count label="Heard back, a no included" says={share(c.heard, c.sent)} apps={counted.filter((a) => a.heard)} />
          <Count label="Reached a call, test or interview" says={share(c.stage, c.sent)} apps={counted.filter((a) => a.stage)} />
          <Count label="Got an offer" says={share(c.offer, c.sent)} apps={counted.filter((a) => a.offer)} />
          {s.waiting > 0 && <Count label="No answer yet" says={String(s.waiting)} apps={counted.filter((a) => !a.heard && !a.outcome)} />}
          {s.waiting > 0 && <p className="small">No answer isn't a no. Many employers never reply.</p>}
          {s.medianDaysToReply !== undefined && <p>{c.heard === 1 ? `The one answer came after ${days(s.medianDaysToReply)}.` : `First answers typically took ${days(s.medianDaysToReply)} (the middle one of ${c.heard}).`}</p>}
        </div>
      </section>
      {/* New counts make it a new question: an old error or answer doesn't carry over. */}
      <Ask key={data.ask ? `${data.ask.id}|${data.ask.based}` : "none"} who={who} view={data} reload={reload} />
      {anySplit && (
        <section className="section">
          <h2>Side by side</h2>
          <p>
            Moved forward means a call, test, interview or offer. {s.percentages ? "These counts" : "These are small numbers. They"} can't show that one thing caused another.
          </p>
          {splits}
        </section>
      )}
      {ends.length > 0 && (
        <section className="section">
          <details>
            <summary>How they ended ({ends.reduce((n, o) => n + s.ended[o]!, 0)})</summary>
            <div className="card">
              {ends.map((o) => (
                <Count key={o} label={OUTCOME[o]} says={String(s.ended[o])} apps={counted.filter((a) => a.outcome === o)} />
              ))}
            </div>
          </details>
        </section>
      )}
    </>
  );
}
