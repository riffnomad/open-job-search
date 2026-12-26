/** An ad the person pastes: a job ojs didn't find, or the whole text of one it only has the start of. Nothing is saved until they've checked it. */
import { useEffect, useRef, useState } from "react";
import { post, type Task } from "../api.ts";
import type { Who } from "../main.tsx";
import { ErrorBox, Notice, useAction } from "../ui.tsx";
import { useTask } from "./draft.tsx";

const MAX = 40_000;

function AdText({ id, value, set, hint }: { id: string; value: string; set: (s: string) => void; hint: string }) {
  return (
    <>
      <label htmlFor={id}>The ad</label>
      <textarea id={id} rows={10} value={value} maxLength={MAX * 2} required aria-describedby={`${id}-hint`} onChange={(e) => set(e.target.value)} />
      <p className="small" id={`${id}-hint`}>
        {hint}
      </p>
    </>
  );
}

type Fields = { title: string; company: string; place: string; pay: string };
const BLANK: Fields = { title: "", company: "", place: "", pay: "" };
const LABELS: [keyof Fields, string, boolean][] = [
  ["title", "The job title", true],
  ["company", "The company", true],
  ["place", "Where it is (optional)", false],
  ["pay", "Pay, like £50,000 - £60,000 a year (optional)", false],
];

/** "Add a job yourself" on the Jobs page. */
export function PasteAd({ who }: { who: Who }) {
  const [text, setText] = useState("");
  const [link, setLink] = useState("");
  /** What to check: filled in by the AI, or empty to do by hand. */
  const [fields, setFields] = useState<Fields>();
  const [read, setRead] = useState(false);
  const check = useRef<HTMLDivElement>(null);
  const a = useAction();
  const at = { person: who.person, search: who.search };
  const t = useTask((task: Task) => {
    if (task.status !== "done") return;
    setFields({ ...BLANK, ...(task.result as Partial<Fields>) });
    setRead(true);
  }, "This usually takes a few seconds.");
  useEffect(() => {
    if (fields) check.current?.focus();
  }, [!!fields]);

  const save = () =>
    void a.run(() => post<{ roleId: number }>("/api/jobs/paste", { ...at, ...fields, text, link })).then((r) => {
      if (r) location.hash = `#/jobs/${r.roleId}`;
    });
  const blank = fields && read ? LABELS.filter(([k]) => !fields[k]).length : 0;

  return (
    <details>
      <summary>Add a job yourself</summary>
      {!fields ? (
        <form
          className="card"
          onSubmit={(e) => {
            e.preventDefault();
            t.start(() => post<{ task: string }>("/api/jobs/paste/read", { ...at, text }));
          }}
        >
          <p>Found a job somewhere else, such as LinkedIn? Paste its ad here to judge it and apply like any other.</p>
          <AdText id="paste-text" value={text} set={setText} hint="Copy all of the ad, but not the other jobs listed beside it." />
          <label htmlFor="paste-link">A link to the ad (optional)</label>
          <input type="url" id="paste-link" value={link} maxLength={2000} onChange={(e) => setLink(e.target.value)} />
          <ErrorBox error={t.error} />
          {t.view}
          {!t.busy && (
            <>
              <p className="small">Your AI makes one small call to find the title, company, place and pay, and you check them before the job is saved.</p>
              <div className="actions">
                <button type="submit">Read the ad</button>
                <button type="button" className="secondary" disabled={!text.trim()} onClick={() => setFields(BLANK)}>
                  Fill it in myself
                </button>
              </div>
            </>
          )}
        </form>
      ) : (
        <form
          className="card"
          onSubmit={(e) => {
            e.preventDefault();
            save();
          }}
        >
          <div ref={check} tabIndex={-1}>
            <p>
              <b>{read ? "Check this, then save it." : "What's the job?"}</b>
              {blank ? " Anything blank wasn't clear in the ad." : ""}
            </p>
          </div>
          <div className="fields">
            {LABELS.map(([k, label, required]) => (
              <div className="field" key={k}>
                <label htmlFor={`paste-${k}`}>{label}</label>
                <input type="text" id={`paste-${k}`} value={fields[k]} maxLength={200} required={required} onChange={(e) => setFields({ ...fields, [k]: e.target.value })} />
              </div>
            ))}
          </div>
          <ErrorBox error={a.error} />
          <div className="actions">
            <button type="submit" disabled={a.busy}>
              Save this job
            </button>
            <button type="button" className="secondary" onClick={() => setFields(undefined)}>
              Back to the ad
            </button>
          </div>
        </form>
      )}
    </details>
  );
}

/** The whole ad, for a job that only has its start, or none of it. */
export function GiveText({ who, id, again, onDone }: { who: Who; id: number; again: boolean; onDone: () => void }) {
  const [text, setText] = useState("");
  const [open, setOpen] = useState(false);
  const a = useAction();
  const form = open && (
    <form
      className="card"
      onSubmit={(e) => {
        e.preventDefault();
        void a.run(() => post(`/api/jobs/${id}/text`, { person: who.person, search: who.search, text })).then((r) => {
          if (!r) return;
          setOpen(false);
          setText("");
          onDone();
        });
      }}
    >
      <AdText id="give-text" value={text} set={setText} hint={`Copy all of the ad, but not the other jobs listed beside it.${again ? " It replaces what you pasted before." : ""}`} />
      <ErrorBox error={a.error} />
      <div className="actions">
        <button type="submit" disabled={a.busy}>
          Save the ad
        </button>
        <button type="button" className="secondary" onClick={() => setOpen(false)}>
          Cancel
        </button>
      </div>
    </form>
  );
  const button = (
    <button type="button" className={again ? "link" : "secondary"} onClick={() => setOpen(true)}>
      {again ? "Paste it again" : "Paste the whole ad"}
    </button>
  );
  if (again) return form || <p className="small">You pasted this ad. {button}</p>;
  return (
    <Notice>
      <p>ojs doesn't have this job's whole ad. Open it, copy the text and paste it here, and it can be judged on all of it.</p>
      {form || <div className="actions">{button}</div>}
    </Notice>
  );
}
