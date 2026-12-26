/**
 * Forms for the profile, so no one has to edit YAML or Markdown: your
 * details, and a role's or past life's details and lines. The server works
 * out the file's new text; "Review changes" shows exactly what would change,
 * and only then can it be saved. Every save is kept in the history, so it
 * can be undone, and nothing is overwritten if the file changed meanwhile.
 */
import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { ApiError, post, type FieldError, type FileView, type Hunk } from "../api.ts";
import type { Who } from "../main.tsx";
import { Diff, ErrorBox, Notice, Tag, useAction, type TagKind } from "../ui.tsx";

type Draft = Record<string, unknown>;
type Path = (string | number)[];

const key = (path: Path) => path.join(".");
const fieldId = (path: Path) => `f-${path.join("-")}`;

function getIn(obj: unknown, path: Path): unknown {
  return path.reduce<unknown>((o, k) => (o && typeof o === "object" ? (o as Record<string, unknown>)[k as string] : undefined), obj);
}

function setIn<T>(obj: T, path: Path, value: unknown): T {
  if (!path.length) return value as T;
  const [head, ...rest] = path;
  const base = (Array.isArray(obj) ? [...(obj as unknown[])] : { ...((obj ?? {}) as object) }) as Record<string | number, unknown>;
  base[head as string] = setIn(base[head as string], rest, value);
  return base as T;
}

/** The draft, how to change it, and the server's complaints, for every field below. */
interface FormCtx {
  draft: Draft;
  set: (path: Path, value: unknown) => void;
  errors: Map<string, string>;
}
const Ctx = createContext<FormCtx>({ draft: {}, set: () => {}, errors: new Map() });

function useField(path: Path) {
  const { draft, set, errors } = useContext(Ctx);
  const error = errors.get(key(path));
  const id = fieldId(path);
  return { id, value: getIn(draft, path), set: (v: unknown) => set(path, v), error, describedBy: error ? `${id}-err` : undefined };
}

function FieldError({ id, error }: { id: string; error?: string }) {
  return error ? (
    <span className="field-error" id={`${id}-err`}>
      {error}
    </span>
  ) : null;
}

export function TextField({ path, label, hint, wide, type = "text" }: { path: Path; label: string; hint?: string; wide?: boolean; type?: "text" | "email" | "tel" | "url" }) {
  const f = useField(path);
  const hintId = hint ? `${f.id}-hint` : undefined;
  return (
    <div className={`field${wide ? " wide" : ""}`}>
      <label htmlFor={f.id}>{label}</label>
      <input
        id={f.id}
        type={type}
        value={typeof f.value === "string" || typeof f.value === "number" ? String(f.value) : ""}
        onChange={(e) => f.set(e.target.value)}
        aria-invalid={f.error ? true : undefined}
        aria-describedby={[hintId, f.describedBy].filter(Boolean).join(" ") || undefined}
      />
      {hint && (
        <span className="hint small" id={hintId}>
          {hint}
        </span>
      )}
      <FieldError id={f.id} error={f.error} />
    </div>
  );
}

export function ChoiceField({ path, label, choices, blank }: { path: Path; label: string; choices: [string, string][]; blank?: string }) {
  const f = useField(path);
  return (
    <div className="field">
      <label htmlFor={f.id}>{label}</label>
      <select id={f.id} value={typeof f.value === "string" ? f.value : ""} onChange={(e) => f.set(e.target.value)} aria-invalid={f.error ? true : undefined} aria-describedby={f.describedBy}>
        <option value="">{blank ?? "Choose…"}</option>
        {choices.map(([v, l]) => (
          <option key={v} value={v}>
            {l}
          </option>
        ))}
      </select>
      <FieldError id={f.id} error={f.error} />
    </div>
  );
}

function CheckField({ path, label }: { path: Path; label: string }) {
  const f = useField(path);
  return (
    <div className="field check">
      <input id={f.id} type="checkbox" checked={f.value !== false} onChange={(e) => f.set(e.target.checked)} />
      <label htmlFor={f.id}>{label}</label>
    </div>
  );
}

/** A list of rows, each a few fields, with Add and Remove. */
function Rows({ path, title, hint, thing, empty, render }: { path: Path; title: string; hint?: string; thing: string; empty: Draft; render: (row: Path, n: number) => ReactNode }) {
  const { draft, set, errors } = useContext(Ctx);
  const rows = (getIn(draft, path) as unknown[] | undefined) ?? [];
  const listError = errors.get(key(path));
  return (
    <fieldset className="rows-field">
      <legend>{title}</legend>
      {hint && <p className="small">{hint}</p>}
      {listError && <p className="field-error">{listError}</p>}
      {rows.length === 0 && <p className="muted small">None yet.</p>}
      {rows.map((_, i) => (
        <div className="row-fields" key={i} role="group" aria-label={`${thing} ${i + 1}`}>
          {render([...path, i], i)}
          <button type="button" className="quiet remove" onClick={() => set(path, rows.filter((__, j) => j !== i))}>
            Remove<span className="visually-hidden">
              {" "}
              {thing} {i + 1}
            </span>
          </button>
        </div>
      ))}
      <button type="button" className="secondary" onClick={() => set(path, [...rows, { ...empty }])}>
        Add {rows.length ? "another" : "a"} {thing}
      </button>
    </fieldset>
  );
}

function Group({ title, children, about }: { title: string; about?: string; children: ReactNode }) {
  return (
    <section className="card form-card" aria-label={title}>
      <h2>{title}</h2>
      {about && <p className="small">{about}</p>}
      {children}
    </section>
  );
}

/**
 * Review, then save: what would change, problems marked on the form, and
 * what to do if the file changed meanwhile. `changed` counts edits, so any
 * edit after a review asks for a new one.
 */
function ReviewSave({
  who,
  view,
  payload,
  changed,
  dirty,
  onErrors,
  onDone,
  onCancel,
}: {
  who: Who;
  view: FileView;
  payload: () => Record<string, unknown>;
  changed: number;
  dirty: boolean;
  onErrors: (errors: FieldError[]) => void;
  onDone: (message?: string) => void;
  onCancel?: () => void;
}) {
  const [check, setCheck] = useState<{ hunks: Hunk[]; errors?: FieldError[] }>();
  const [stale, setStale] = useState(false);
  const act = useAction();
  useEffect(() => setCheck(undefined), [changed]);

  const body = () => ({ person: who.person, file: view.file, expectHash: view.hash, ...payload() });
  const caught = (e: unknown) => {
    if (e instanceof ApiError && e.body.stale) setStale(true);
    if (e instanceof ApiError && Array.isArray(e.body.errors)) onErrors(e.body.errors as FieldError[]);
    throw e;
  };
  const review = () =>
    act.run(() =>
      post<{ hunks: Hunk[]; errors?: FieldError[] }>("/api/profile/form/check", body()).then((r) => {
        onErrors(r.errors ?? []);
        setCheck(r);
        // What would change (or what to fix) appears below the form: bring it into view.
        requestAnimationFrame(() => document.querySelector(".review")?.scrollIntoView({ block: "start", behavior: "smooth" }));
      }, caught),
    );
  const save = () =>
    act.run(() =>
      post<{ saved: boolean; history?: number }>("/api/profile/form", body()).then(
        (r) => onDone(r.saved ? `Saved. It's change #${r.history} in your history, where you can undo it.` : "Nothing had changed."),
        caught,
      ),
    );

  if (stale)
    return (
      <Notice kind="warning">
        <p>This changed since you opened it, perhaps in your agent. Nothing was saved.</p>
        <div className="actions">
          <button type="button" onClick={() => onDone("Loaded the newer version. Make your changes again.")}>
            Load the newer version
          </button>
        </div>
      </Notice>
    );

  return (
    <div className="review" aria-live="polite">
      {check?.errors && check.errors.length > 0 && (
        <Notice kind="warning">
          <h2>Check {check.errors.length === 1 ? "this" : `these ${check.errors.length} things`}</h2>
          <ul>
            {check.errors.map((e, i) => (
              <li key={i}>
                <a
                  href={`#${fieldId(e.path.split("."))}`}
                  onClick={(ev) => {
                    ev.preventDefault();
                    document.getElementById(fieldId(e.path.split(".")))?.focus();
                  }}
                >
                  {fieldName(e.path)}
                  {e.message}
                </a>
              </li>
            ))}
          </ul>
        </Notice>
      )}
      {check && !check.errors?.length && (
        <div className="check">
          <h2>What would change</h2>
          <p className="small">The lines in {view.file} that change. Green is added, crossed out is removed.</p>
          <Diff hunks={check.hunks} />
        </div>
      )}
      <ErrorBox error={act.error} />
      <div className="actions sticky-actions">
        {check && !check.errors?.length && check.hunks.length > 0 ? (
          <button type="button" disabled={act.busy} onClick={save}>
            Save these changes
          </button>
        ) : (
          <button type="button" disabled={act.busy || !dirty} onClick={review}>
            Review changes
          </button>
        )}
        {onCancel && (
          <button type="button" className="secondary" onClick={onCancel}>
            Cancel
          </button>
        )}
        {!dirty && <span className="small muted">Change something to review it.</span>}
      </div>
    </div>
  );
}

/** Which field a problem is in, as the page names it: "Language 1, How well: ". */
function fieldName(path: string): string {
  const el = document.getElementById(fieldId(path.split(".")));
  if (!el) return "";
  const label = document.querySelector(`label[for="${el.id}"]`)?.textContent ?? "";
  const row = el.closest("[role=group]")?.getAttribute("aria-label") ?? "";
  const name = [row && row[0]!.toUpperCase() + row.slice(1), label].filter(Boolean).join(", ");
  return name ? `${name}: ` : "";
}

function useDraft(initial: Draft) {
  const [draft, setDraft] = useState<Draft>(initial);
  const [changed, setChanged] = useState(0);
  const [errors, setErrors] = useState<Map<string, string>>(new Map());
  const set = (path: Path, value: unknown) => {
    setDraft((d) => setIn(d, path, value));
    setChanged((n) => n + 1);
  };
  const onErrors = (list: FieldError[]) => setErrors(new Map(list.map((e) => [e.path, e.message])));
  return { draft, set, changed, errors, onErrors };
}

const LEVELS: [string, string][] = [
  ["native", "Native"],
  ["fluent", "Fluent"],
  ["professional", "Good enough for work"],
  ["conversational", "Conversational"],
  ["basic", "Basic"],
];
const STATUSES: [string, string][] = [
  ["citizen", "Citizen"],
  ["settled", "Settled or permanent resident"],
  ["visa", "On a visa or permit"],
  ["needs-sponsorship", "Would need sponsoring"],
];
const LIMITS: [string, string][] = [
  ["hours", "Hours I can work"],
  ["start-date", "When I can start"],
  ["location", "Where I can work"],
  ["other", "Something else"],
];
const DATE_HINT = "For example 2021 or 2021-03";

/** "Go, AWS (ECS, RDS)" as a list: a comma inside brackets doesn't split. */
const skillList = (v: unknown): string[] =>
  String(v ?? "")
    .split(/,(?![^(]*\))/)
    .map((s) => s.trim())
    .filter(Boolean);

const OUTSIDE: [string, string][] = [
  ["project", "A project"],
  ["talk", "A talk or writing"],
  ["volunteering", "Volunteering"],
  ["award", "An award"],
];

/** Your details: everything in profile.yaml, as a form. */
export function DetailsForm({ who, view, onDone }: { who: Who; view: FileView; onDone: (message?: string) => void }) {
  const d = view.details ?? {};
  const f = useDraft({ ...d, skills: ((d.skills as string[] | undefined) ?? []).join(", ") });
  return (
    <Ctx.Provider value={f}>
      <form className="form" onSubmit={(e) => e.preventDefault()} noValidate>
        <Group title="About you">
          <div className="fields">
            <TextField path={["basics", "name"]} label="Name" />
            <TextField path={["basics", "headline"]} label="A line about you" hint='For example "Warehouse supervisor, ex-chef"' wide />
            <TextField path={["basics", "location"]} label="Where you live" hint="Town or city is enough" />
            <TextField path={["basics", "email"]} label="Email" type="email" />
            <TextField path={["basics", "phone"]} label="Phone" type="tel" />
          </div>
          <Rows
            path={["basics", "links"]}
            title="Links"
            hint="LinkedIn, a portfolio, a website."
            thing="link"
            empty={{ label: "", url: "" }}
            render={(row) => (
              <>
                <TextField path={[...row, "label"]} label="What it is" />
                <TextField path={[...row, "url"]} label="Address" type="url" wide />
              </>
            )}
          />
        </Group>

        <Group title="Skills" about="Skills you have that aren't tied to one job. They can go in a CV's list of skills. To say where you used one, add it to that job.">
          <div className="fields">
            <TextField path={["skills"]} label="Skills" hint="Separated by commas" wide />
          </div>
        </Group>

        <Group title="Outside work" about="Personal and open-source projects, talks, volunteering, awards. They count: they can go in your CVs and letters.">
          <Rows
            path={["outsideWork"]}
            title="What you've done"
            thing="thing"
            empty={{ kind: "project", text: "" }}
            render={(row) => (
              <>
                <ChoiceField path={[...row, "kind"]} label="Kind" choices={OUTSIDE} />
                <TextField path={[...row, "text"]} label="What it was" hint='For example "Code Club mentor at a primary school, 2019 to 2021"' wide />
              </>
            )}
          />
        </Group>

        <Group title="Languages">
          <Rows
            path={["languages"]}
            title="Languages you speak"
            thing="language"
            empty={{ language: "", level: "" }}
            render={(row) => (
              <>
                <TextField path={[...row, "language"]} label="Language" />
                <ChoiceField path={[...row, "level"]} label="How well" choices={LEVELS} blank="Not said" />
              </>
            )}
          />
        </Group>

        <Group title="Education and qualifications">
          <Rows
            path={["education"]}
            title="Education"
            hint="School, college, university, apprenticeships, courses."
            thing="place of study"
            empty={{ institution: "" }}
            render={(row) => (
              <>
                <TextField path={[...row, "institution"]} label="Where" />
                <TextField path={[...row, "qualification"]} label="Qualification" />
                <TextField path={[...row, "field"]} label="Subject" />
                <TextField path={[...row, "start"]} label="From" hint={DATE_HINT} />
                <TextField path={[...row, "end"]} label="To" hint={DATE_HINT} />
                <TextField path={[...row, "notes"]} label="Anything else" wide />
              </>
            )}
          />
          <Rows
            path={["certifications"]}
            title="Certificates and licences"
            thing="certificate"
            empty={{ name: "" }}
            render={(row) => (
              <>
                <TextField path={[...row, "name"]} label="Name" />
                <TextField path={[...row, "issuer"]} label="Who gave it" />
                <TextField path={[...row, "date"]} label="When" hint={DATE_HINT} />
                <TextField path={[...row, "expires"]} label="Runs out" hint={DATE_HINT} />
              </>
            )}
          />
        </Group>

        <Group title="Career breaks" about="Time away from work, for any reason. A few words is plenty; you never have to explain.">
          <Rows
            path={["gaps"]}
            title="Breaks"
            thing="break"
            empty={{ start: "" }}
            render={(row) => (
              <>
                <TextField path={[...row, "start"]} label="From" hint={DATE_HINT} />
                <TextField path={[...row, "end"]} label="To" hint={DATE_HINT} />
                <TextField path={[...row, "note"]} label="What it was" hint='For example "Caring for family"' wide />
              </>
            )}
          />
        </Group>

        <Group title="Right to work" about="Used to check what you can apply for. If you're a citizen or settled, your CV says you can work there, never which. A visa is never put on it.">
          <Rows
            path={["eligibility", "workAuthorization"]}
            title="Where you can work"
            thing="country"
            empty={{ country: "", status: "" }}
            render={(row) => (
              <>
                <TextField path={[...row, "country"]} label="Country" />
                <ChoiceField path={[...row, "status"]} label="On what basis" choices={STATUSES} />
                <TextField path={[...row, "visaType"]} label="Which visa or permit" hint="If you have one" />
                <TextField path={[...row, "expires"]} label="Runs out" hint={DATE_HINT} />
              </>
            )}
          />
          <Rows
            path={["eligibility", "constraints"]}
            title="Limits on work"
            hint="For example, a student visa that allows 20 hours a week in term time."
            thing="limit"
            empty={{ kind: "", note: "" }}
            render={(row) => (
              <>
                <ChoiceField path={[...row, "kind"]} label="About" choices={LIMITS} />
                <TextField path={[...row, "note"]} label="What it is" wide />
                <TextField path={[...row, "until"]} label="Until" hint={DATE_HINT} />
              </>
            )}
          />
          <Rows
            path={["eligibility", "securityClearance"]}
            title="Security clearance"
            thing="clearance"
            empty={{ country: "", level: "", active: true }}
            render={(row) => (
              <>
                <TextField path={[...row, "country"]} label="Country" />
                <TextField path={[...row, "level"]} label="Level" hint="For example BPSS, SC, DV" />
                <CheckField path={[...row, "active"]} label="Still active" />
              </>
            )}
          />
          <div className="fields">
            <TextField path={["eligibility", "noticePeriod"]} label="How soon you could start" hint='For example "1 month" or "straight away"' />
          </div>
        </Group>

        <ReviewSave who={who} view={view} payload={() => ({ details: { ...f.draft, skills: skillList(f.draft.skills) } })} changed={f.changed} dirty={f.changed > 0} onErrors={f.onErrors} onDone={onDone} />
      </form>
    </Ctx.Provider>
  );
}

const ROLE_TYPES: [string, string][] = [
  ["full-time", "Full-time"],
  ["part-time", "Part-time"],
  ["contract", "Contract"],
  ["freelance", "Freelance"],
  ["internship", "Internship"],
  ["apprenticeship", "Apprenticeship"],
  ["volunteer", "Volunteer"],
  ["project", "A project"],
  ["other", "Other"],
];
const SOURCE_TAG: Record<string, TagKind> = { cv: "neutral", linkedin: "neutral", you: "good", dig: "good", inferred: "caution" };
/** Headings a line waits under: a confirmed guess moves out of them. */
const HOLDING = ["to confirm", "still to ask"];

interface LineDraft {
  key: number;
  id?: string;
  section: string;
  text: string;
  source?: string;
  sourceLabel?: string;
  confirm?: boolean;
}

/** A role or past life: its details, and every line under its headings. */
export function EntryForm({ who, view, onDone }: { who: Who; view: FileView; onDone: (message?: string) => void }) {
  const role = view.file.startsWith("roles/");
  const d = view.details ?? {};
  const f = useDraft({ ...d, skills: ((d.skills as string[] | undefined) ?? []).join(", ") });
  const [lines, setLines] = useState<LineDraft[]>(
    (view.sections ?? []).flatMap((s, si) => s.bullets.map((b, bi) => ({ key: si * 1000 + bi, id: b.id, section: s.heading, text: b.text, source: b.source, sourceLabel: b.sourceLabel }))),
  );
  const [nextKey, setNextKey] = useState(1_000_000);
  const [linesChanged, setLinesChanged] = useState(0);
  const headings = view.headings ?? [];
  const changeLine = (k: number, patch: Partial<LineDraft>) => {
    setLines((ls) => ls.map((l) => (l.key === k ? { ...l, ...patch } : l)));
    setLinesChanged((n) => n + 1);
  };
  const removeLine = (k: number) => {
    setLines((ls) => ls.filter((l) => l.key !== k));
    setLinesChanged((n) => n + 1);
  };
  const addLine = (section: string) => {
    const k = nextKey;
    setNextKey(k + 1);
    setLines((ls) => [...ls, { key: k, section, text: "" }]);
    setLinesChanged((n) => n + 1);
    requestAnimationFrame(() => document.getElementById(`line-${k}`)?.focus());
  };
  const payload = () => {
    return {
      details: { ...f.draft, skills: skillList(f.draft.skills) },
      lines: lines.map((l) => ({ ...(l.id ? { id: l.id } : {}), section: l.section, text: l.text, ...(l.confirm ? { confirm: true } : {}) })),
    };
  };

  return (
    <Ctx.Provider value={f}>
      <form className="form" onSubmit={(e) => e.preventDefault()} noValidate>
        <Group title="The job">
          <div className="fields">
            {role ? (
              <>
                <TextField path={["employer"]} label="Employer" />
                <TextField path={["location"]} label="Where" />
                <ChoiceField path={["type"]} label="Kind of job" choices={ROLE_TYPES} blank="Not said" />
                <TextField path={["industry"]} label="Industry" />
              </>
            ) : (
              <TextField path={["field"]} label="What kind of work" hint='For example "Hospitality" or "Caring"' wide />
            )}
            <TextField path={["skills"]} label="Skills" hint="Separated by commas" wide />
          </div>
          {role ? (
            <Rows
              path={["positions"]}
              title="Job titles here"
              hint="One for each title you held, for example after a promotion. Leave “To” empty if you're still there."
              thing="job title"
              empty={{ title: "", start: "" }}
              render={(row) => (
                <>
                  <TextField path={[...row, "title"]} label="Title" />
                  <TextField path={[...row, "start"]} label="From" hint={DATE_HINT} />
                  <TextField path={[...row, "end"]} label="To" hint={DATE_HINT} />
                </>
              )}
            />
          ) : (
            <Rows
              path={["roles"]}
              title="Jobs in this line of work"
              thing="job"
              empty={{ title: "" }}
              render={(row) => (
                <>
                  <TextField path={[...row, "title"]} label="Title" />
                  <TextField path={[...row, "employer"]} label="Where" />
                  <TextField path={[...row, "period"]} label="When" hint='For example "2012 to 2015" or "summers"' />
                </>
              )}
            />
          )}
        </Group>

        <p className="small">
          A line you write or change is marked as yours. Lines you only move keep where they came from. A guess counts once you tick “This is right”: it then moves out of “To confirm”, and you can choose where it goes.
        </p>
        {headings.map((h) => {
          const mine = lines.filter((l) => l.section === h);
          return (
            <section className="card form-card" key={h} aria-label={h}>
              <h2>{h}</h2>
              {mine.length === 0 && <p className="muted small">Nothing here yet.</p>}
              <ol className="edit-lines">
                {mine.map((l, i) => (
                  <li key={l.key}>
                    <label className="visually-hidden" htmlFor={`line-${l.key}`}>
                      {`${h}, line ${i + 1}`}
                    </label>
                    <textarea id={`line-${l.key}`} rows={2} value={l.text} onChange={(e) => changeLine(l.key, { text: e.target.value })} />
                    <div className="line-tools">
                      {l.sourceLabel ? <Tag kind={SOURCE_TAG[l.source ?? ""] ?? "neutral"}>{l.sourceLabel}</Tag> : <Tag kind="good">New, yours</Tag>}
                      {l.source === "inferred" && (
                        <span className="inline-check">
                          <input id={`ok-${l.key}`} type="checkbox" checked={Boolean(l.confirm)} onChange={(e) => changeLine(l.key, { confirm: e.target.checked, ...(e.target.checked ? { text: l.text.replace(/\s*\(because: .+\)$/, "") } : {}), ...(e.target.checked && HOLDING.includes(l.section.toLowerCase()) ? { section: headings.find((x) => !HOLDING.includes(x.toLowerCase())) ?? l.section } : {}) })} />
                          <label htmlFor={`ok-${l.key}`}>This is right</label>
                        </span>
                      )}
                      <span className="inline-select">
                        <label htmlFor={`under-${l.key}`}>Under</label>
                        <select id={`under-${l.key}`} value={l.section} onChange={(e) => changeLine(l.key, { section: e.target.value })}>
                          {headings.map((x) => (
                            <option key={x}>{x}</option>
                          ))}
                        </select>
                      </span>
                      <button type="button" className="quiet" onClick={() => removeLine(l.key)}>
                        Remove<span className="visually-hidden">{` ${h}, line ${i + 1}`}</span>
                      </button>
                    </div>
                  </li>
                ))}
              </ol>
              <button type="button" className="secondary" onClick={() => addLine(h)}>
                Add a line<span className="visually-hidden"> under {h}</span>
              </button>
            </section>
          );
        })}

        <ReviewSave
          who={who}
          view={view}
          payload={payload}
          changed={f.changed + linesChanged}
          dirty={f.changed + linesChanged > 0}
          onErrors={f.onErrors}
          onDone={onDone}
          onCancel={() => onDone()}
        />
      </form>
    </Ctx.Provider>
  );
}
