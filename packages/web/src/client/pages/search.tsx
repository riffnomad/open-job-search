/**
 * Steps 1 to 4 as conversations: dig into a role or past life, the roles to
 * aim for (a search), and what you want from a job. Each page shows what's
 * saved, and opens the conversation that fills it in.
 */
import { get, type ProfileView } from "../api.ts";
import type { Who } from "../main.tsx";
import { ErrorBox, Loading, Notice, plural, Tag, Title, useLoad } from "../ui.tsx";
import { titleLine } from "./profile.tsx";
import { Talk, useTalkTitle } from "./talk.tsx";

// ---- Dig ----

export function DigPick({ who }: { who: Who }) {
  const { data, error } = useLoad(() => get<ProfileView>("/api/profile", { person: who.person }), [who.person]);
  if (error) return <ErrorBox error={error} />;
  if (!data) return <Loading />;
  const all = [...data.roles, ...data.pastLives];
  return (
    <>
      <Title>Dig into your experience</Title>
      <p className="lead">A CV holds a fraction of what you did. Pick a role or an earlier job, and the AI will ask about it one question at a time: how big it was, what you did yourself, what changed. Every answer you keep goes into your profile in your words.</p>
      {all.length === 0 ? (
        <Notice>
          <p>
            There's nothing to dig into yet. <a href="#/import">Add your CV</a> first, or <a href="#/profile/new-earlier-job">add an earlier job</a>.
          </p>
        </Notice>
      ) : (
        <ul className="cards">
          {all.map((c) => (
            <li className="card" key={c.file}>
              <h3>
                <a href={`#/dig/${c.file}`}>{c.name}</a>
              </h3>
              <p className="small">{[titleLine(c), c.period].filter(Boolean).join(" · ")}</p>
              <p>
                {c.kind === "past-life" && <Tag>Earlier job</Tag>} {c.gapCount ? `${plural(c.gapCount, "thing")} to dig into` : "Nothing obvious missing"}
                {c.depth.toConfirm ? `, ${plural(c.depth.toConfirm, "guess")} to confirm` : ""}
              </p>
              <div className="actions">
                <a className="btn" href={`#/dig/${c.file}`} aria-label={`Dig into ${c.name}`}>
                  Dig into this
                </a>
              </div>
            </li>
          ))}
        </ul>
      )}
      {all.length > 0 && (
        <p>
          Did something else before, or alongside? <a href="#/profile/new-earlier-job">Add an earlier job</a>.
        </p>
      )}
    </>
  );
}

export function Dig({ who, file }: { who: Who; file: string }) {
  const title = useTalkTitle({ who, kind: "dig", entry: file });
  return (
    <>
      <a className="crumb" href={`#/profile/${file}`}>
        ← Back to this role
      </a>
      <Title>{title ? `Dig in · ${title.replace(/^(Role|Past life): /, "")}` : "Dig in"}</Title>
      <Talk
        who={who}
        kind="dig"
        entry={file}
        intro="The AI will ask about this one question at a time: guesses from your CV to confirm first, then how big it was, what you did yourself, how, and what changed. Rough answers are fine; it'll ask for an example when it needs one."
      />
    </>
  );
}

// ---- A search ----

interface Fit {
  level: "good" | "stretch" | "leap";
  evidence: string[];
  gaps: string[];
  note?: string;
  assessedAt: string;
}

interface Titles {
  core: string[];
  related: { title: string; why?: string }[];
  open: { title: string; if: string; why?: string }[];
  exclude: string[];
}

interface PrefsView {
  search: string | null;
  preferences: Record<string, unknown> & { reasons: Record<string, string> };
  from: Record<string, "search" | "usual">;
  hardRules: { rule: string; why?: string }[];
  warnings: string[];
  unexplained: string[];
  empty: boolean;
}

interface SearchView {
  id: string;
  name: string;
  targetRoles: string[];
  why: string[];
  titles: { titles: Titles; empty: boolean; warnings: string[] };
  fit?: Fit;
  fitStatus: { needsAssessing: boolean; changesSince: number };
  preferences: PrefsView;
}

const FIT_WORDS: Record<Fit["level"], { tag: "good" | "info" | "caution"; say: string }> = {
  good: { tag: "good", say: "Your profile clearly backs this" },
  stretch: { tag: "info", say: "A stretch: most of it is there, with a gap or two" },
  leap: { tag: "caution", say: "A leap: your profile doesn't show much of this yet" },
};

export function AboutSearch({ who }: { who: Who }) {
  const { data, error } = useLoad(() => (who.search ? get<SearchView>("/api/search", { person: who.person, search: who.search }) : Promise.resolve(undefined)), [who.person, who.search]);
  if (!who.search)
    return (
      <>
        <Title>About this search</Title>
        <Notice>
          <p>You haven't started a search yet. A search is one kind of role to look for, with its own job titles and what you want from it.</p>
          <div className="actions">
            <a className="btn" href="#/searches/new">
              Start your first search
            </a>
          </div>
        </Notice>
      </>
    );
  if (error) return <ErrorBox error={error} />;
  if (!data) return <Loading />;
  const t = data.titles.titles;
  return (
    <>
      <div className="head">
        <div>
          <Title>{data.name}</Title>
          <p className="lead">{data.targetRoles.join(", ") || "No roles named yet"}</p>
        </div>
        <div className="buttons">
          <a className="btn" href="#/search/talk">
            Talk it through again
          </a>
        </div>
      </div>
      {data.fitStatus.needsAssessing && data.fit && (
        <Notice kind="warning">
          <p>Your profile has changed {plural(data.fitStatus.changesSince, "time")} since this was checked. Talk it through again to bring it up to date.</p>
        </Notice>
      )}
      <div className="grid">
        <div>
          <section className="card section">
            <h2>Why this search</h2>
            {data.why.length ? (
              <ul className="lines">
                {data.why.map((w, i) => (
                  <li key={i}>{w}</li>
                ))}
              </ul>
            ) : (
              <p className="muted">No reasons saved yet.</p>
            )}
          </section>
          <section className="card section">
            <h2>How well your profile backs it</h2>
            {data.fit ? (
              <>
                <p>
                  <Tag kind={FIT_WORDS[data.fit.level].tag}>{data.fit.level}</Tag> {FIT_WORDS[data.fit.level].say}.
                </p>
                {data.fit.evidence.length > 0 && (
                  <>
                    <h3>What backs it</h3>
                    <ul className="lines">
                      {data.fit.evidence.map((e, i) => (
                        <li key={i}>{e}</li>
                      ))}
                    </ul>
                  </>
                )}
                {data.fit.gaps.length > 0 && (
                  <>
                    <h3>To work on</h3>
                    <ul className="lines">
                      {data.fit.gaps.map((g, i) => (
                        <li key={i}>{g}</li>
                      ))}
                    </ul>
                  </>
                )}
                {data.fit.note && <p className="small">{data.fit.note}</p>}
                <p className="small">Checked {data.fit.assessedAt}.</p>
              </>
            ) : (
              <p className="muted">Not checked yet.</p>
            )}
          </section>
          <section className="card section">
            <h2>Job titles it looks for</h2>
            {data.titles.empty ? (
              <p className="muted">None yet. Talk it through to choose them.</p>
            ) : (
              <ul className="lines">
                {t.core.length > 0 && <li>{t.core.join(", ")}</li>}
                {t.related.map((r) => (
                  <li key={r.title}>
                    {r.title}
                    {r.why ? <span className="muted"> · {r.why}</span> : null}
                  </li>
                ))}
                {t.open.map((o) => (
                  <li key={o.title}>
                    {o.title} <span className="muted">· if {o.if}</span>
                  </li>
                ))}
                {t.exclude.length > 0 && <li className="muted">Leaves out titles with: {t.exclude.join(", ")}</li>}
              </ul>
            )}
            {data.titles.warnings.map((w, i) => (
              <p key={i} className="small">
                Worth knowing: {w}
              </p>
            ))}
          </section>
        </div>
        <div>
          <section className="card section">
            <h2>What you want from it</h2>
            <PrefsList view={data.preferences} />
            <div className="actions">
              <a className="btn secondary" href="#/search/wants">
                {data.preferences.empty ? "Talk about what you want" : "Talk it through again"}
              </a>
            </div>
          </section>
        </div>
      </div>
    </>
  );
}

export function SearchTalk({ who, onSearch }: { who: Who; onSearch: (id: string) => void }) {
  const title = useTalkTitle({ who, kind: "targets" });
  return (
    <>
      <a className="crumb" href="#/search">
        ← About this search
      </a>
      <Title>{title ?? "Roles to aim for"}</Title>
      <Talk who={who} kind="targets" onSearch={onSearch} intro="The AI will go through the roles this search is for, check them again against your profile, and the job titles it looks for. Your choice always wins." />
    </>
  );
}

export function NewSearch({ who, onSearch, first }: { who: Who; onSearch: (id: string) => void; first: boolean }) {
  return (
    <>
      <Title>{first ? "Roles to aim for" : "Start another search"}</Title>
      <p className="lead">
        {first
          ? "What kind of role do you want to look for, and why? The AI will ask, check honestly but gently how well your profile backs it, and help you choose the job titles to search for."
          : "Another kind of role to look for, alongside the searches you have. Your profile, documents and contacts carry over; the new search gets its own job titles and can want different things."}
      </p>
      <Talk who={who} kind="targets" newSearch onSearch={onSearch} intro="It starts by asking what you'd like to look for, before suggesting anything. Your choice always wins: if a role looks hard to reach, it'll say so once, kindly, and go with what you decide." />
    </>
  );
}

// ---- What you want ----

const LABELS: Record<string, string> = {
  locations: "Where",
  workMode: "Remote, hybrid or office",
  officeDays: "Office days a week, at most",
  commute: "Commute",
  relocate: "Would move",
  jobTypes: "Kinds of job",
  hours: "Hours",
  startDate: "Could start",
  salary: "Pay",
  dealBreakers: "Rules a job out",
  industries: "Industries",
  companies: "Kinds of company",
  workStyle: "How you like to work",
  priorities: "What matters most, in order",
  tradeOffs: "Trade-offs",
  seniority: "Level",
};

function say(v: unknown): string {
  if (typeof v === "boolean") return v ? "Yes" : "No";
  if (typeof v === "string" || typeof v === "number") return String(v);
  if (Array.isArray(v))
    return v
      .map((x) => (Array.isArray(x) ? x.join(" = ") : x && typeof x === "object" ? Object.values(x as object).filter(Boolean).join(", if ") : String(x)))
      .join("; ");
  if (v && typeof v === "object")
    return Object.entries(v as Record<string, unknown>)
      .filter(([, x]) => x !== undefined && x !== "" && !(Array.isArray(x) && !x.length) && !(x && typeof x === "object" && !Array.isArray(x) && !Object.keys(x).length))
      .map(([k, x]) => `${k}: ${say(x)}`)
      .join(" · ");
  return "";
}

/** Each preference that's set, with its reason, and whether it's this search's own or the usual one. */
export function PrefsList({ view }: { view: PrefsView }) {
  const keys = Object.keys(LABELS).filter((k) => view.from[k]);
  if (!keys.length) return <p className="muted">Nothing yet.</p>;
  return (
    <>
      <dl className="prefs">
        {keys.map((k) => (
          <div key={k}>
            <dt>
              {LABELS[k]} {view.search && <Tag kind={view.from[k] === "search" ? "info" : "neutral"}>{view.from[k] === "search" ? "This search" : "Usual"}</Tag>}
            </dt>
            <dd>
              {say(view.preferences[k])}
              {view.preferences.reasons[k] && <span className="muted"> · {view.preferences.reasons[k]}</span>}
            </dd>
          </div>
        ))}
      </dl>
      {view.warnings.map((w, i) => (
        <p key={i} className="small">
          Worth a look: {w}
        </p>
      ))}
    </>
  );
}

export function Wants({ who }: { who: Who }) {
  const { data, error } = useLoad(() => get<PrefsView>("/api/prefs", { person: who.person }), [who.person]);
  return (
    <>
      <div className="head">
        <div>
          <Title>What you want</Title>
          <p className="lead">What you usually want from a job, whatever the search: where and how you work, the hours, what always rules a job out. Each search can change any of it for itself.</p>
        </div>
        <div className="buttons">
          <a className="btn" href="#/wants/talk">
            {data?.empty ? "Talk about it" : "Talk it through again"}
          </a>
        </div>
      </div>
      <ErrorBox error={error} />
      {!data && !error ? <Loading /> : data && <section className="card section">{<PrefsList view={data} />}</section>}
    </>
  );
}

export function WantsTalk({ who, forSearch }: { who: Who; forSearch: boolean }) {
  const scoped = forSearch ? who : { person: who.person };
  const title = useTalkTitle({ who: scoped, kind: "preferences" });
  return (
    <>
      <a className="crumb" href={forSearch ? "#/search" : "#/wants"}>
        ← {forSearch ? "About this search" : "What you want"}
      </a>
      <Title>{title ?? "What you want"}</Title>
      <Talk
        who={scoped}
        kind="preferences"
        intro={
          forSearch
            ? "The AI will ask what you want from a job in this search, one thing at a time, and why: where and how you'd work, pay, the kind of company, what rules a job out, and what matters most. You can skip anything."
            : "The AI will ask what you usually want from a job, whatever you look for: where you live and how far you'd travel, the hours you need, what always rules a job out. You can skip anything."
        }
      />
    </>
  );
}
