/**
 * Your CV: CVs to give out, one for each kind of work. The list and starting
 * one; then one CV, its lines beside the profile lines behind them and a
 * picture of the pages as they'll look. A CV for a job they apply to is in
 * Applications.
 */
import { useState } from "react";
import { get, post, type Task } from "../api.ts";
import type { Who } from "../main.tsx";
import { Confirm, ErrorBox, Loading, Notice, plural, Tag, Title, useAction, useLoad } from "../ui.tsx";
import { type Choices, costLine, day, type DraftCtx, DraftLines, type DraftView, Look, send, useTask, WriteAgain } from "./draft.tsx";

interface ListView {
  cvs: { id: string; title: string; kind: "search" | "work" | "all"; at?: string; ready?: boolean; fresh: number }[];
  searches: { id: string; name: string; roles: string[]; has: boolean }[];
  allRound: boolean;
  entries: number;
  cost?: number;
}

interface CvView {
  id: string;
  title: string;
  kind: "search" | "work" | "all";
  searchGone: boolean;
  choices: Choices;
  headline?: string;
  missing: string[];
  draft?: DraftView;
  fresh: { id: string; text: string; where: string }[];
  cost?: number;
}

const LEAD = "For a recruiter, a job board, or someone who offers to pass it on. A job you apply to gets its own CV, in Applications.";

// ---- The list, and starting one ----

function Start({ who, data }: { who: Who; data: ListView }) {
  const searches = data.searches.filter((s) => !s.has);
  const [aim, setAim] = useState(searches.some((s) => s.id === who.search) ? `search:${who.search}` : searches[0] ? `search:${searches[0].id}` : "work");
  const [work, setWork] = useState("");
  const t = useTask((done: Task) => {
    const id = done.status === "done" && (done.result as { id?: string } | undefined)?.id;
    if (id) location.hash = `#/cv/${id}`;
  });
  const option = (value: string, label: string, hint?: string) => (
    <div className="choice" key={value}>
      <input type="radio" name="aim" id={`aim-${value}`} checked={aim === value} onChange={() => setAim(value)} />
      <label htmlFor={`aim-${value}`}>
        {label}
        {hint && <span className="hint">{hint}</span>}
      </label>
    </div>
  );
  if (t.busy) return <div className="card">{t.view}</div>;
  return (
    <form
      className="card"
      onSubmit={(e) => {
        e.preventDefault();
        const what = aim === "work" ? { kind: "work", work } : aim === "all" ? { kind: "all" } : { kind: "search", search: aim.slice("search:".length) };
        t.start(() => post<{ task: string }>("/api/cvs", { person: who.person, aim: what }));
      }}
    >
      <fieldset>
        <legend>What kind of work is it for?</legend>
        <p className="small">A CV for one kind of work can lead with what matters there. You can have one for each.</p>
        {searches.map((s) => option(`search:${s.id}`, s.name, s.roles.length ? s.roles.join(", ") : undefined))}
        {option("work", data.searches.length ? "Another kind of work" : "A kind of work you'd like")}
        {aim === "work" && (
          <div className="field">
            <label htmlFor="aim-words">Which kind?</label>
            <input type="text" id="aim-words" value={work} maxLength={120} onChange={(e) => setWork(e.target.value)} aria-describedby="aim-words-hint" />
            <span className="hint" id="aim-words-hint">
              For example: training and development, or night work in hospitals.
            </span>
          </div>
        )}
        {!data.allRound && option("all", "All-round", "Your strongest work from everything you've done. Handy to have, though it says less about what you want.")}
      </fieldset>
      <p>Your AI picks the lines of your profile that matter and words them. Your employers, job titles, dates, education and contact details are filled in from your profile, not by the AI.</p>
      <p className="small">One AI call, or two if the first try needs fixing. {costLine(data.cost)}</p>
      <ErrorBox error={t.error} />
      {t.view}
      <div className="actions">
        <button type="submit" disabled={aim === "work" && !work.trim()}>
          Write my CV
        </button>
      </div>
    </form>
  );
}

export function Cvs({ who }: { who: Who }) {
  const { data, error } = useLoad(() => get<ListView>("/api/cvs", { person: who.person }), [who.person]);
  if (error) return <ErrorBox error={error} />;
  if (!data) return <Loading />;
  return (
    <>
      <Title>Your CV</Title>
      <p className="lead">{LEAD}</p>
      {data.cvs.length > 0 && (
        <section className="section">
          <h2>Your CVs</h2>
          <ul className="cards">
            {data.cvs.map((c) => (
              <li className="card" key={c.id}>
                <h3>
                  <a href={`#/cv/${c.id}`}>{c.title}</a>
                </h3>
                {c.at && <p className="small">Last changed {day(c.at)}</p>}
                <p className="buttons">
                  <Tag kind={c.ready ? "good" : "info"}>{c.ready ? "Ready" : "In progress"}</Tag>
                  {c.fresh > 0 && <Tag>{`${plural(c.fresh, "new line")} in your profile`}</Tag>}
                </p>
              </li>
            ))}
          </ul>
        </section>
      )}
      <section className="section narrow">
        <h2>{data.cvs.length ? "Make another" : "Make one"}</h2>
        {data.entries ? (
          <Start who={who} data={data} />
        ) : (
          <div className="card">
            <p>
              A CV is written from your profile, and there's no experience in it yet. <a href="#/profile">Start with your profile</a>.
            </p>
          </div>
        )}
      </section>
    </>
  );
}

// ---- One CV ----

/** The pages as they'll look. The words are in the lines beside it, so the picture only needs saying what it is. */
function Preview({ c, data, big, setBig }: { c: DraftCtx; data: CvView; big: boolean; setBig: (b: boolean) => void }) {
  const { data: p, error } = useLoad(() => get<{ pages: string[] }>(`${c.at}/preview`, { person: c.who.person }), [c.at, data.draft?.version, JSON.stringify(data.choices)]);
  const over = !!p && p.pages.length > data.choices.pages;
  return (
    <section className="section cv-preview" aria-labelledby="preview-h">
      <h2 id="preview-h">How it looks</h2>
      {error ? (
        <p className="small">{error instanceof Error ? error.message : String(error)}</p>
      ) : !p ? (
        <p className="muted">Drawing the pages…</p>
      ) : (
        <>
          {over && (
            <Notice kind="warning">
              <p>
                It comes to {plural(p.pages.length, "page")}, over the {data.choices.pages} you chose. Drop a few lines.
              </p>
            </Notice>
          )}
          {p.pages.map((svg, i) => (
            <img key={i} src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`} alt={`Page ${i + 1} of ${p.pages.length}, as it will look. Its words are in the lines on this page.`} />
          ))}
          <div className="actions">
            <button type="button" className="quiet cv-size" onClick={() => setBig(!big)}>
              {big ? "Smaller" : "Larger"}
            </button>
          </div>
        </>
      )}
    </section>
  );
}

export function Cv({ who, id }: { who: Who; id: string }) {
  const at = `/api/cvs/${encodeURIComponent(id)}`;
  const { data, error, reload } = useLoad(() => get<CvView>(at, { person: who.person }), [who.person, id]);
  const t = useTask(() => reload());
  const seen = useAction();
  const gone = useAction();
  const [asking, setAsking] = useState(false);
  const [big, setBig] = useState(false);
  if (!data) return error ? <ErrorBox error={error} /> : <Loading />;
  const c: DraftCtx = { who, at, pages: data.choices.pages, reload };
  const { draft } = data;
  return (
    <>
      <a className="crumb" href="#/cv">
        ← Back to your CVs
      </a>
      <Title>{data.title}</Title>
      <p className="lead">{LEAD}</p>
      <ErrorBox error={error} />
      {data.searchGone && (
        <Notice>
          <p>The search this was for isn't there any more. The CV still works, and can be written again for “{data.title}”.</p>
        </Notice>
      )}
      {data.missing.length > 0 && (
        <Notice kind="warning">
          <p>
            Your profile doesn't have {data.missing.join(" or ")}, so this CV doesn't either. <a href="#/profile">Add it to your profile</a> and it shows here.
          </p>
        </Notice>
      )}
      {data.fresh.length > 0 && !t.busy && (
        <Notice>
          <p>{data.fresh.length === 1 ? "One line in your profile is" : `${plural(data.fresh.length, "line")} in your profile are`} new or worded differently since this was written. To use {data.fresh.length === 1 ? "it" : "them"}, have the CV written again.</p>
          <details>
            <summary>Show {data.fresh.length === 1 ? "it" : "them"}</summary>
            <ul>
              {data.fresh.map((e) => (
                <li key={e.id} className="small">
                  {e.text} <span className="muted">({e.where})</span>
                </li>
              ))}
            </ul>
          </details>
          <ErrorBox error={seen.error} />
          <div className="actions">
            <button type="button" className="quiet" disabled={seen.busy} onClick={() => void seen.run(() => send(c, "seen")).then((r) => r && reload())}>
              Leave the CV as it is
            </button>
          </div>
        </Notice>
      )}
      <Look c={c} choices={data.choices} headlines={[["profile", data.headline ? `Your own headline: ${data.headline}` : "Your own headline (your profile has none yet)"], ["off", "Nothing"]]} />
      <ErrorBox error={t.error} />
      {t.view}
      {draft && !t.busy && (
        <div className={`cv-page${big ? " big" : ""}`}>
          <section className="section" aria-labelledby="lines-h">
            <h2 id="lines-h">Line by line</h2>
            <DraftLines key={draft.version} c={c} kind="cv" draft={draft} />
          </section>
          <Preview c={c} data={data} big={big} setBig={setBig} />
        </div>
      )}
      {!t.busy && (
        <div className="actions">
          {draft && <WriteAgain what="this CV" disabled={t.busy} onYes={() => t.start(() => send<{ task: string }>(c, "write", { base: draft.version }))} />}
          <button type="button" className="quiet" onClick={() => setAsking(true)}>
            Delete this CV…
          </button>
          <span className="small">Writing it again: {costLine(data.cost)}</span>
        </div>
      )}
      <Confirm
        open={asking}
        title="Delete this CV?"
        confirm="Delete it"
        busy={gone.busy}
        error={gone.error}
        onCancel={() => setAsking(false)}
        onConfirm={() => void gone.run(() => send(c, "remove")).then((r) => r && (location.hash = "#/cv"))}
      >
        <p>Every version of it goes, with the files made from them, and it can't be undone. Files you've downloaded stay where they are, and so does your profile.</p>
      </Confirm>
    </>
  );
}
