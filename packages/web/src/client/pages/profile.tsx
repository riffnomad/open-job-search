/** Screen 5: the profile, one card per role or past life; editing a file with a check first; history and undo. */
import { useState } from "react";
import { ApiError, get, post, type Card, type FileView, type HistoryEntry, type Hunk, type ProfileView } from "../api.ts";
import type { Who } from "../main.tsx";
import { DetailsForm, EntryForm } from "./forms.tsx";
import { Guesses } from "./guesses.tsx";
import { day } from "../words.ts";
import { Confirm, Diff, ErrorBox, Loading, Notice, Tag, Title, useAction, useLoad, type TagKind } from "../ui.tsx";

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
/** Which label each source gets: the CV plain, what they told us green, guesses amber. */
const SOURCE_TAG: Record<string, TagKind> = { cv: "neutral", linkedin: "neutral", you: "good", dig: "good", inferred: "caution" };
const fileHref = (file: string) => `#/profile/${file}`;

/** A promotion reads as steps; past-life jobs are a list, in no order. */
export const titleLine = (c: Card) => c.titles.join(c.kind === "role" ? " → " : ", ");

function depthLine(c: Card): string {
  const parts = [plural(c.depth.bullets, "line")];
  if (c.kind === "role") parts.push(plural(c.depth.projects, "project"));
  if (c.depth.toConfirm) parts.push(`${c.depth.toConfirm} to confirm`);
  parts.push(c.gapCount ? `${plural(c.gapCount, "thing")} to dig into` : "nothing obvious missing");
  return parts.join(" · ");
}

function Cards({ cards }: { cards: Card[] }) {
  return (
    <ul className="cards">
      {cards.map((c) => (
        <li className="card" key={c.file}>
          <h3>
            <a href={fileHref(c.file)}>{c.name}</a>
          </h3>
          {c.titles.length > 0 && <p>{titleLine(c)}</p>}
          {c.period && <p className="small">{c.period}</p>}
          <p className="small">{depthLine(c)}</p>
          <div className="actions">
            <a className="btn" href={`#/dig/${c.file}`} aria-label={`Dig into ${c.name}`}>
              Dig into this
            </a>
          </div>
        </li>
      ))}
    </ul>
  );
}

export function Profile({ who }: { who: Who }) {
  const p = useLoad(() => get<ProfileView>("/api/profile", { person: who.person }), [who.person]);
  if (p.error) return <ErrorBox error={p.error} />;
  if (!p.data) return <Loading />;
  const d = p.data;
  const pending = d.documents.filter((x) => x.status !== "imported");
  const empty = !d.roles.length && !d.pastLives.length;
  return (
    <div>
      <Title>Your profile</Title>
      {(d.basics.name || d.basics.headline) && <p className="lead">{[d.basics.name, d.basics.headline, d.basics.location].filter(Boolean).join(" · ")}</p>}
      {pending.length > 0 && (
        <Notice kind="warning">
          <p>
            {plural(pending.length, "document")} not read yet: {pending.map((x) => x.file).join(", ")}. <a href="#/import">Read them</a>
          </p>
        </Notice>
      )}
      <Guesses who={who} guesses={d.guesses} onChange={p.reload} />
      {empty && (
        <p>
          Nothing here yet. <a href="#/import">Add your CV</a> to start.
        </p>
      )}
      <p>
        <a href={fileHref("profile.yaml")}>Your details</a>: name, contact, skills, languages, education, projects outside work, and right to work.
      </p>
      {d.noLevel.length > 0 && (
        <p className="small">
          Your CV doesn't say how well you speak {new Intl.ListFormat("en-GB").format(d.noLevel)}. <a href={fileHref("profile.yaml")}>Add it</a>, since some jobs ask.
        </p>
      )}
      <h2>Roles</h2>
      {d.roles.length ? <Cards cards={d.roles} /> : <p className="muted">None yet.</p>}
      <h2>Past lives</h2>
      <p className="small">Earlier careers and other jobs: bar work, retail, caring, the forces. They count.</p>
      {d.pastLives.length ? <Cards cards={d.pastLives} /> : <p className="muted">None yet.</p>}
      <p className="actions">
        <a className="btn secondary" href="#/profile/new-earlier-job">
          Add an earlier job
        </a>
      </p>
      <p className="actions">
        <a href="#/history">Every change, and undo</a>
      </p>
    </div>
  );
}

/** One file: its lines with where each came from, what's missing, and editing. */
export function Entry({ who, file }: { who: Who; file: string }) {
  const v = useLoad(() => get<FileView>("/api/profile/file", { person: who.person, file }), [who.person, file]);
  const [editing, setEditing] = useState<false | "form" | "text">(false);
  const [saved, setSaved] = useState<string>();
  if (v.error) return <ErrorBox error={v.error} />;
  if (!v.data) return <Loading />;
  const f = v.data;
  const title = f.card ? f.card.name : "Your details";

  const startEditing = (how: "form" | "text") => {
    setSaved(undefined);
    setEditing(how);
  };
  const done = (message?: string) => {
    setEditing(false);
    if (message) {
      setSaved(message);
      v.reload();
      // The message is at the top: show it, wherever the button was.
      window.scrollTo({ top: 0 });
    }
  };
  const details = !f.card;
  const lines = f.sections?.flatMap((s) => s.bullets) ?? [];
  const guesses = lines.filter((b) => b.source === "inferred").length;

  return (
    <>
      <a className="crumb" href="#/profile">
        ← Your profile
      </a>
      <div className="head">
        <div>
          <Title>{title}</Title>
          {f.card && (f.card.titles.length > 0 || f.card.period) && <p className="lead">{[titleLine(f.card), f.card.period].filter(Boolean).join(" · ")}</p>}
        </div>
        {editing !== "text" && !f.problem && (
          <div className="buttons">
            {!editing && !details && (
              <a className="btn" href={`#/dig/${f.file}`}>
                Dig into this
              </a>
            )}
            {!editing && !details && (
              <button type="button" className="secondary" onClick={() => startEditing("form")}>
                Edit
              </button>
            )}
            <button type="button" className="quiet" onClick={() => startEditing("text")}>
              Edit as text (advanced)
            </button>
          </div>
        )}
      </div>
      {saved && <Notice kind="success">{saved}</Notice>}
      {f.problem && editing !== "text" && (
        <Notice kind="warning">
          <p>This file has a mistake in it, so it can't be shown as a form: {f.problem}</p>
          <div className="actions">
            <button type="button" onClick={() => startEditing("text")}>
              Fix it as text
            </button>
            <a href="#/history">Or undo the change that broke it</a>
          </div>
        </Notice>
      )}
      {editing === "text" ? (
        <Editor who={who} view={f} onDone={done} />
      ) : details ? (
        !f.problem && (
          <>
            <p className="lead">Your name, how to reach you, skills, languages, education, what you've done outside work, and right to work. Everything is optional; fill in what you'd like.</p>
            <DetailsForm key={f.hash} who={who} view={f} onDone={done} />
          </>
        )
      ) : editing === "form" ? (
        <EntryForm key={f.hash} who={who} view={f} onDone={done} />
      ) : (
        <>
          {f.sections && (
            <p className="legend">
              <span>Where each line came from:</span>
              <Tag>From your CV</Tag>
              <Tag kind="good">You told us</Tag>
              <Tag kind="caution">A guess to confirm</Tag>
            </p>
          )}
          <div className={f.sections ? "grid" : ""}>
            <div>
              {f.sections
                ?.filter((s) => s.bullets.length > 0)
                .map((s) => (
                  <section className="card section" key={s.heading} aria-label={s.heading}>
                    <h2>{s.heading}</h2>
                    <ul className="lines">
                      {s.bullets.map((b, i) => (
                        <li key={i}>
                          <span>
                            {b.subheading && (i === 0 || s.bullets[i - 1]?.subheading !== b.subheading) && <strong className="sub">{b.subheading}: </strong>}
                            {b.text}
                          </span>{" "}
                          <Tag kind={SOURCE_TAG[b.source] ?? "neutral"}>{b.position ? `${b.sourceLabel}, as ${b.position}` : b.sourceLabel}</Tag>
                        </li>
                      ))}
                    </ul>
                  </section>
                ))}
              {f.sections && f.sections.some((s) => !s.bullets.length) && (
                <p className="small">
                  Nothing yet under:{" "}
                  {f.sections
                    .filter((s) => !s.bullets.length)
                    .map((s) => s.heading)
                    .join(", ")}
                  .
                </p>
              )}
              {!f.sections && <pre className="file">{f.text}</pre>}
            </div>
            {f.sections && (
              <div className="stack">
                {f.gaps && f.gaps.length > 0 && (
                  <div className="gaps" role="note" aria-labelledby="gaps-h">
                    <h2 id="gaps-h">Worth digging into</h2>
                    <ul>
                      {f.gaps.map((g, i) => (
                        <li key={i}>{g}</li>
                      ))}
                    </ul>
                    <p className="small">Your agent can ask you about these: say “dig into {title}”.</p>
                  </div>
                )}
                <div className="card">
                  <h3>So far</h3>
                  <div className="stat">
                    <span>Lines</span>
                    <b>{lines.length}</b>
                  </div>
                  {f.card?.kind === "role" && (
                    <div className="stat">
                      <span>Projects</span>
                      <b>{f.card.depth.projects}</b>
                    </div>
                  )}
                  <div className="stat">
                    <span>Guesses to confirm</span>
                    <b>{guesses}</b>
                  </div>
                </div>
              </div>
            )}
          </div>
        </>
      )}
    </>
  );
}

/**
 * Editing a file's text. "Check changes" shows exactly what would change and
 * whether the file still reads; only then can it be saved. If the file
 * changed meanwhile (say, in the agent), nothing is overwritten: the newer
 * text is shown beside yours.
 */
function Editor({ who, view, onDone }: { who: Who; view: FileView; onDone: (saved?: string) => void }) {
  const [text, setText] = useState(view.text);
  const [base, setBase] = useState({ text: view.text, hash: view.hash });
  const [check, setCheck] = useState<{ hunks: Hunk[]; problem?: string }>();
  const [newer, setNewer] = useState<string | null>();
  const act = useAction();

  const catchStale = (e: unknown) => {
    if (e instanceof ApiError && e.body.stale) setNewer((e.body.current as string | null) ?? "");
    throw e;
  };
  const body = () => ({ person: who.person, file: view.file, text, expectHash: base.hash });

  if (newer !== undefined)
    return (
      <section>
        <Notice kind="warning">
          <p>This file changed since you opened it (perhaps in your agent). Nothing was saved.</p>
        </Notice>
        <h2>The newer version</h2>
        <pre className="file">{newer}</pre>
        <label htmlFor="mine">Your version, to copy from</label>
        <textarea id="mine" readOnly rows={10} value={text} />
        <button
          type="button"
          onClick={() => {
            setNewer(undefined);
            setCheck(undefined);
            act.clear();
            get<FileView>("/api/profile/file", { person: who.person, file: view.file }).then((f) => {
              setBase({ text: f.text, hash: f.hash });
              setText(f.text);
            });
          }}
        >
          Start again from the newer version
        </button>
      </section>
    );

  return (
    <section>
      <h2>Edit {view.file}</h2>
      <p className="small">Lines end with where they came from, like [cv] or [dig 2026-03-01]. Keep those tags. Every change is kept in the history, so it can be undone.</p>
      <label htmlFor="file-text">The file's text</label>
      <textarea
        id="file-text"
        rows={24}
        spellCheck={true}
        value={text}
        onChange={(e) => {
          setText(e.target.value);
          setCheck(undefined);
        }}
      />
      <ErrorBox error={act.error} />
      {check && (
        <div className="check">
          <h3>What would change</h3>
          <Diff hunks={check.hunks} />
          {check.problem && (
            <Notice kind="warning">
              <p>This can't be saved yet: {check.problem}</p>
            </Notice>
          )}
        </div>
      )}
      <div className="buttons">
        {!check ? (
          <button type="button" disabled={act.busy || text === base.text} onClick={() => act.run(() => post<{ hunks: Hunk[]; problem?: string }>("/api/profile/file/check", body()).then(setCheck, catchStale))}>
            Check changes
          </button>
        ) : (
          <button
            type="button"
            disabled={act.busy || Boolean(check.problem) || !check.hunks.length}
            onClick={() =>
              act.run(() =>
                post<{ saved: boolean; history?: number }>("/api/profile/file", body()).then(
                  (r) => onDone(r.saved ? `Saved. It's change #${r.history} in your history, where you can undo it.` : "No changes."),
                  catchStale,
                ),
              )
            }
          >
            Save
          </button>
        )}
        <button type="button" className="secondary" onClick={() => onDone()}>
          Cancel
        </button>
      </div>
    </section>
  );
}

/** More lines than this are folded away. */
const SHOWN = 6;

/** The lines a change added or took out. A whole job that came or went is one sentence, with its lines a click away. */
function Changed({ e }: { e: HistoryEntry }) {
  const list = (lines: HistoryEntry["lines"]) => (
    <ul className="changed">
      {lines.map((l, i) => (
        <li key={i} className={l.op === "+" ? "add" : "del"}>
          <span className="visually-hidden">{l.op === "+" ? "Added: " : "Removed: "}</span>
          {l.text}
        </li>
      ))}
    </ul>
  );
  const more = (lines: HistoryEntry["lines"], label: string) =>
    lines.length > 0 && (
      <details>
        <summary>{label}</summary>
        {list(lines)}
      </details>
    );
  if (e.created || e.deleted)
    return (
      <>
        <p>{e.created ? "Added to your profile." : "Removed from your profile."}</p>
        {more(e.lines, `Show ${e.lines.length === 1 ? "its line" : `its ${e.lines.length} lines`}`)}
      </>
    );
  if (!e.lines.length) return <p>Only where a line came from, or the order of lines, changed.</p>;
  return (
    <>
      {list(e.lines.slice(0, SHOWN))}
      {more(e.lines.slice(SHOWN), `Show ${plural(e.lines.length - SHOWN, "more line")}`)}
    </>
  );
}

export function History({ who }: { who: Who }) {
  const h = useLoad(() => get<{ entries: HistoryEntry[]; total: number }>("/api/profile/history", { person: who.person }), [who.person]);
  const [asking, setAsking] = useState<{ entry: HistoryEntry; removesFile: boolean }>();
  const [done, setDone] = useState<string>();
  const act = useAction();
  // Changes already reversed: undoing them again isn't offered.
  const undone = new Set((h.data?.entries ?? []).map((e) => e.undid));

  const undo = (e: HistoryEntry) =>
    act.run(async () => {
      const r = await post<{ history?: number }>("/api/profile/undo", { person: who.person, n: e.n, apply: true });
      setAsking(undefined);
      setDone(`Undid change #${e.n}${r.history ? ` (kept as #${r.history})` : ""}.`);
      h.reload();
    });

  return (
    <div className="narrow">
      <Title>Changes to your profile</Title>
      <p className="lead">Every change, newest first, whether it was made here or by your agent. Undoing a change puts it back as it was, and is itself kept here.</p>
      {done && <Notice kind="success">{done}</Notice>}
      <ErrorBox error={h.error} />
      {!asking && <ErrorBox error={act.error} />}
      {!h.data && !h.error && <Loading />}
      {h.data && h.data.entries.length === 0 && <p className="muted">No changes yet.</p>}
      <ol className="history" reversed>
        {h.data?.entries.map((e) => (
          <li key={e.n} className="card">
            <div className="head">
              <h2>{e.about}</h2>
              <Tag kind={e.undid ? "caution" : "neutral"}>{e.did}</Tag>
            </div>
            <p className="small">
              Change #{e.n} · {day(e.when.replace(" ", "T").slice(0, 16))}
            </p>
            <Changed e={e} />
            {!e.undid && !undone.has(e.n) && (
              <button
                type="button"
                className="link"
                onClick={() => act.run(() => post<{ entry: HistoryEntry; removesFile: boolean }>("/api/profile/undo", { person: who.person, n: e.n }).then(setAsking))}
              >
                Undo this<span className="visually-hidden"> (change #{e.n})</span>
              </button>
            )}
          </li>
        ))}
      </ol>
      <Confirm
        open={Boolean(asking)}
        title={`Undo change #${asking?.entry.n ?? ""}?`}
        confirm={`Undo change #${asking?.entry.n ?? ""}`}
        busy={act.busy}
        error={act.error}
        onCancel={() => {
          setAsking(undefined);
          act.clear();
        }}
        onConfirm={() => asking && undo(asking.entry)}
      >
        <p>{asking && (asking.removesFile ? `This removes ${asking.entry.about} from your profile, as change #${asking.entry.n} added it.` : `This puts ${asking.entry.about} back as it was before change #${asking.entry.n}.`)}</p>
      </Confirm>
    </div>
  );
}
