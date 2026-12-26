/** Screen 3: add a CV, have it read, check what was found, write what you keep. */
import { useState } from "react";
import { Button, DropZone, FileTrigger, Text } from "react-aria-components";
import { ApiError, get, post, upload, type ImportPlanView, type ProfileView, type Task } from "../api.ts";
import type { Who } from "../main.tsx";
import { ErrorBox, Loading, Notice, plural, Tag, TaskView, Title, useAction, useLoad, usageLine } from "../ui.tsx";

interface Providers {
  configured: { id: string; type: string; default: boolean }[];
}

const ACCEPT = [".pdf", ".docx", ".md", ".txt"];
const STATUS = { new: <Tag kind="info">New</Tag>, changed: <Tag kind="caution">Changed since it was added</Tag>, imported: <Tag kind="good">In your profile</Tag> };

export function ImportStart({ who }: { who: Who }) {
  const profile = useLoad(() => get<ProfileView>("/api/profile", { person: who.person }), [who.person]);
  const providers = useLoad(() => get<Providers>("/api/providers"), []);
  const [added, setAdded] = useState<string>();
  const up = useAction();
  const read = useAction();
  const provider = providers.data?.configured.find((p) => p.default);

  const add = async (file: File | undefined) => {
    if (!file) return;
    setAdded(undefined);
    const r = await up.run(() => upload<{ file: string; existed: boolean }>("/api/documents", { person: who.person }, file));
    if (r) {
      setAdded(r.existed ? `You've added this file before, as ${r.file}.` : `Added ${r.file}.`);
      profile.reload();
    }
  };

  const start = async (doc: string) => {
    const r = await read.run(() => post<{ task: string }>("/api/import", { person: who.person, file: doc }));
    if (r) location.hash = `#/import/${r.task}`;
  };

  return (
    <div className="narrow">
      <Title>Your documents</Title>
      <p className="lead">Your CV is the starting point. The AI reads it and pulls out each job, with your own wording. You check everything before anything goes into your profile.</p>

      <DropZone
        className="drop"
        aria-label="Add a CV: drop a file here"
        onDrop={async (e) => {
          const item = e.items.find((i) => i.kind === "file");
          if (item && item.kind === "file") await add(await item.getFile());
        }}
      >
        <Text slot="label">
          <strong>Drop your CV here</strong>
        </Text>
        <p className="small" id="cv-hint">
          PDF, Word (.docx), Markdown or text, up to 10 MB. It's kept in your documents folder on this computer.
        </p>
        <FileTrigger acceptedFileTypes={ACCEPT} onSelect={(files) => add(files?.[0])}>
          <Button className="btn secondary" isDisabled={up.busy} aria-describedby="cv-hint">
            {up.busy ? "Adding…" : "Choose a file"}
          </Button>
        </FileTrigger>
      </DropZone>
      <ErrorBox error={up.error} />
      {added && <Notice kind="success">{added}</Notice>}

      <h2>Added so far</h2>
      <ErrorBox error={profile.error} />
      {!profile.data && !profile.error && <Loading />}
      {profile.data && profile.data.documents.length === 0 && <p className="muted">No documents yet.</p>}
      {profile.data && profile.data.documents.length > 0 && (
        <>
          {providers.data && !provider && (
            <Notice kind="warning">
              <p>
                No AI is set up to read it yet. In a terminal in this folder, run <code>bun run ojs init</code>, then come back.
              </p>
            </Notice>
          )}
          {provider && <p className="small">Reading a CV sends its text to your AI ({provider.id}). Nothing is written until you've checked it.</p>}
          <ErrorBox error={read.error} />
          <div className="card">
            <ul className="docs">
              {profile.data.documents.map((d) => (
                <li key={d.file}>
                  <span className="doc-name">{d.file}</span> {STATUS[d.status]}
                  <button type="button" className={d.status === "imported" ? "secondary" : ""} disabled={!provider || read.busy} onClick={() => start(d.file)}>
                    {d.status === "imported" ? "Read it again" : "Read this CV"}
                    <span className="visually-hidden"> ({d.file})</span>
                  </button>
                </li>
              ))}
            </ul>
          </div>
        </>
      )}
    </div>
  );
}

/** Follows a reading, then shows what it found to check. */
export function ImportTask({ who, id }: { who: Who; id: string }) {
  const task = useLoad(() => get<{ task: Task }>(`/api/tasks/${id}`).then((r) => r.task), [id]);
  const [ended, setEnded] = useState<Task>();
  const t = ended ?? task.data;

  return (
    <div className="narrow">
      <a className="crumb" href="#/import">
        ← Your documents
      </a>
      <Title>{t?.status === "running" || !t ? (t?.title ?? "Reading your CV") : t.title.replace(/^Reading /, "Your CV: ")}</Title>
      <ErrorBox error={task.error} />
      {!t && !task.error && <Loading />}
      {t?.status === "running" && <TaskView id={id} onEnd={setEnded} />}
      {t && t.status !== "running" && usageLine(t) && <p className="small">{usageLine(t)}</p>}
      {t?.status === "failed" && (
        <Notice kind="warning">
          <p>That didn't work: {t.error}</p>
          <p>
            <a href="#/import">Back to your documents</a> to try again.
          </p>
        </Notice>
      )}
      {t?.status === "stopped" && (
        <Notice>
          <p>Stopped. Nothing was written.</p>
          <p>
            <a href="#/import">Back to your documents</a>
          </p>
        </Notice>
      )}
      {t?.status === "done" && <CheckAnswers who={who} task={id} />}
    </div>
  );
}

const DETAILS: Record<string, string> = { basics: "About you", education: "Education", certifications: "Certificates and licences", languages: "Languages", skills: "Skills", outsideWork: "Outside work" };

/** "skills: Go" and "basics.name" as one line for each kind of detail. */
function detailLines(filled: string[]): [string, string[]][] {
  const by = new Map<string, string[]>();
  for (const f of filled) {
    const [, group = "", rest = ""] = /^(\w+)(?:\.\w+:\s*|[.:]\s*)(.*)$/.exec(f) ?? [];
    by.set(group, [...(by.get(group) ?? []), rest]);
  }
  return [...by].map(([g, items]) => [DETAILS[g] ?? g, items]);
}

function CheckAnswers({ who, task }: { who: Who; task: string }) {
  const plan = useLoad(() => get<ImportPlanView>("/api/import/plan", { person: who.person, task }), [task]);
  const [skip, setSkip] = useState<Set<string>>(new Set());
  const [drop, setDrop] = useState<Set<string>>(new Set());
  const [written, setWritten] = useState<string[]>();
  const [removed, setRemoved] = useState<string[]>([]);
  const [replanned, setReplanned] = useState(false);
  const act = useAction();
  const p = plan.data;

  if (plan.error) return <ErrorBox error={plan.error} />;
  if (!p) return <Loading />;
  if (written)
    return (
      <Notice kind="success">
        <h2>{written.length ? "Added to your profile" : "Done"}</h2>
        {removed.length > 0 && <p>Removed from your profile: {removed.join(", ")}. You can undo this.</p>}
        {written.length > 0 ? (
          <ul>
            {written.map((f) => (
              <li key={f}>{f}</li>
            ))}
          </ul>
        ) : removed.length > 0 ? null : (
          <p>Nothing was added. This CV won't be offered again unless it changes.</p>
        )}
        <div className="actions">
          <a className="btn" href="#/profile">
            See your profile
          </a>
          <a href="#/history">Undo a change</a>
          <a href="#/">Back home</a>
        </div>
      </Notice>
    );

  const flip = (set: Set<string>, key: string) => {
    const next = new Set(set);
    if (!next.delete(key)) next.add(key);
    return next;
  };
  const toggle = (key: string) => setSkip(flip(skip, key));
  const nothing = !p.files.length && !p.profileYaml;
  const write = async () => {
    const r = await act.run(async () => {
      try {
        return await post<{ written: string[]; removed: string[] }>("/api/import/apply", {
          person: who.person,
          task,
          files: p.files.filter((f) => !skip.has(f.file)).map((f) => ({ file: f.file, hash: f.hash })),
          ...(p.profileYaml && !skip.has("profile.yaml") ? { profileYaml: p.profileYaml.hash } : {}),
          remove: p.notOnCv.filter((g) => drop.has(g.file)).map((g) => ({ file: g.file, hash: g.hash })),
        });
      } catch (e) {
        if (e instanceof ApiError && e.body.replan) {
          setReplanned(true);
          setDrop(new Set());
          plan.reload();
        }
        throw e;
      }
    });
    if (r) {
      setRemoved(r.removed);
      setWritten(r.written);
    }
  };

  return (
    <section className="found">
      <h2>Check what was found</h2>
      {p.documentChanged && <Notice kind="warning">{p.document} has changed since it was read. Read it again to pick up the changes.</Notice>}
      {replanned && <Notice kind="warning">Your profile changed meanwhile, so this has been worked out again. Check it once more.</Notice>}
      {nothing ? (
        <p>Nothing new: everything in this CV is already in your profile.</p>
      ) : (
        <p>Untick anything you don't want added. Lines marked “A guess” are kept apart and never used until you say they're right.</p>
      )}
      {p.files.map((f) => (
        <div className="card" key={f.file}>
          <h3>{f.action === "create" ? `New: ${f.name}` : `Adding to ${f.name}`}</h3>
          {f.titles.length > 0 && <p className="small">{f.titles.join(" → ")}</p>}
          {f.frontMatterChanges.length > 0 && <p className="small">Also: {f.frontMatterChanges.map((c) => c.replace(/^position: /, "the job title ").replace(/^skill: /, "the skill ")).join(", ")}</p>}
          <ul className="lines">
            {f.added.map((line, i) => (
              <li key={i}>
                <span>{line}</span>
              </li>
            ))}
            {f.guesses.map((g, i) => (
              <li key={`g${i}`}>
                <span>
                  <Tag kind="caution">A guess</Tag> {g.guess}
                  {g.because && <span className="small guess-why">Why we think so: {g.because}</span>}
                </span>
              </li>
            ))}
          </ul>
          <div className="choice">
            <input type="checkbox" id={`keep-${f.file}`} checked={!skip.has(f.file)} onChange={() => toggle(f.file)} />
            <label htmlFor={`keep-${f.file}`}>
              Add this to my profile<span className="visually-hidden"> ({f.name})</span>
            </label>
          </div>
        </div>
      ))}
      {p.profileYaml && (
        <div className="card">
          <h3>Your details</h3>
          <dl className="found-details">
            {detailLines(p.profileYaml.filled).map(([group, items]) => (
              <div key={group}>
                <dt>{group}</dt>
                <dd>
                  {group === DETAILS.outsideWork ? (
                    <ul>
                      {items.map((x) => (
                        <li key={x}>{x}</li>
                      ))}
                    </ul>
                  ) : (
                    items.join(", ")
                  )}
                </dd>
              </div>
            ))}
          </dl>
          <div className="choice">
            <input type="checkbox" id="keep-profile-yaml" checked={!skip.has("profile.yaml")} onChange={() => toggle("profile.yaml")} />
            <label htmlFor="keep-profile-yaml">Add these to my details</label>
          </div>
        </div>
      )}
      {p.notOnCv.length > 0 && (
        <div className="card">
          <h3>Not on this CV</h3>
          <p>These are in your profile, but this CV doesn't mention them. If you left them off on purpose, keep them: they can still help with some jobs.</p>
          {p.notOnCv.map((g) => (
            <div className="choice" key={g.file}>
              <input type="checkbox" id={`drop-${g.file}`} checked={drop.has(g.file)} onChange={() => setDrop(flip(drop, g.file))} aria-describedby={`about-${g.file}`} />
              <label htmlFor={`drop-${g.file}`}>Remove {g.employer} from my profile</label>
              <span className="small" id={`about-${g.file}`}>
                {g.titles.join(" → ")} · {plural(g.lines, "line")}
                {g.yours > 0 && `, ${g.yours} of them in your own words`}
              </span>
            </div>
          ))}
        </div>
      )}
      {p.skipped.length > 0 && (
        <>
          <h3>Not added</h3>
          <ul>
            {p.skipped.map((s, i) => (
              <li key={i}>
                {s.what}: {s.reason}
              </li>
            ))}
          </ul>
        </>
      )}
      {p.notPickedUp.length > 0 && (
        <Notice kind="warning">
          <h3>Not picked up</h3>
          <p>These are on your CV, but not in what the AI read. If any of them matter, add them yourself afterwards, in the job they belong to or in your details.</p>
          <ul>
            {p.notPickedUp.map((s) => (
              <li key={s}>{s}</li>
            ))}
          </ul>
        </Notice>
      )}
      <ErrorBox error={act.error} />
      <div className="actions">
        <button type="button" onClick={write} disabled={act.busy || p.documentChanged}>
          {drop.size > 0 ? (nothing ? "Remove the ticked ones" : "Make these changes to my profile") : nothing ? "OK, mark it as read" : "Add the ticked ones to my profile"}
        </button>
      </div>
    </section>
  );
}
