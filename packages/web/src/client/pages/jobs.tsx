/**
 * Step 5: the jobs found for a search, judged against what the person wants.
 * The list by band, one job with the ad's own words, their calls (save, not
 * for me), judging with the cost said first, and where to look. Ad text and
 * the AI's words are shown as text, never as HTML.
 */
import { useEffect, useRef, useState } from "react";
import { get, post, type Task } from "../api.ts";
import { GetRegisters, type Register, RegisterCredit, type SponsorAnswer, Sponsors } from "./sponsors.tsx";
import { WayInLine } from "./waysin.tsx";
import type { Who } from "../main.tsx";
import { ErrorBox, Loading, Notice, plural, Tag, TaskView, Title, useAction, useLoad, usageLine, type TagKind } from "../ui.tsx";

// ---- What the server sends ----

type Band = "strong" | "good" | "maybe" | "weak";

interface PayRange {
  min?: number;
  max?: number;
  currency: string;
  period?: string;
  covers?: string;
}

interface JobItem {
  roleId: number;
  title: string;
  company: string;
  firstSeen: string;
  state: "new" | "seen" | "saved" | "dismissed" | "applied";
  reason?: string;
  why?: string;
  open: boolean;
  tag: string;
  /** Not judged because its title is a different kind of job. */
  leftOut?: true;
  places: string[];
  remote?: true;
  pay?: PayRange;
  /** Why it's clearly out of reach, which holds it at maybe. */
  tooFar?: string;
  /** What to ask the employer, when that's what keeps it from being good. */
  ask?: string;
  band?: Band;
  status?: "listed" | "ruled-out" | "cant-apply";
  confidence?: "low" | "medium" | "high";
  fitSays?: string;
  blocker?: string;
  todo?: string;
  oldBand?: Band;
  notes: string[];
}

interface Nudge {
  reason: string;
  says: string;
  count: number;
  prefs: string[];
  roles: { roleId: number; title: string; company: string }[];
}

interface PlanItem {
  id: number;
  kind: "search" | "board";
  source: string;
  name: string;
  words?: string;
  /** A search for one company's ads: `words` is its name. */
  oneCompany?: boolean;
  /** The kept company it's for, by its own board or a search. */
  company?: string;
  where?: string;
  country?: string;
  lastRun?: string;
  lastNew?: number;
  lastError?: string;
}

interface PlanView {
  everyHours: number;
  every: string;
  lastRun?: string;
  nextAt?: string;
  due?: boolean;
  items: PlanItem[];
  worker?: { at: string };
}

/** "on Reed and Adzuna, and for 3 companies you kept". */
function looksOn(plan: PlanView): string {
  const names = [...new Set(plan.items.filter((i) => !i.company).map((i) => i.name))];
  const companies = new Set(plan.items.filter((i) => i.company).map((i) => i.company)).size;
  const kept = companies ? `for ${companies === 1 ? "1 company" : `${companies} companies`} you kept` : "";
  return [names.length ? `on ${names.join(", ")}` : "", kept].filter(Boolean).join(", and ");
}

type GroupId = "saved" | "strong" | "good" | "notJudged" | "maybe" | "weak" | "ruledOut" | "different" | "dismissed";

interface JobsView {
  newSince: { count: number; strong: number; good: number; say: string };
  groups: Record<GroupId, JobItem[]>;
  counts: { closed: number; total: number };
  todo: number;
  pageSize: number;
  nudges: Nudge[];
  reasons: Reason[];
  plan: PlanView;
  hasProfile: boolean;
  hasTitles: boolean;
}

interface Reason {
  id: string;
  says: string;
}

interface Estimate {
  todo: number;
  batch: number;
  max: number;
  jobs: { roleId: number; title: string; company: string; why: string }[];
  /** Titles checked first; different kinds of job are then left out. */
  newTitles: number;
  calls: { least: number; most: number };
  costPerJob?: number;
  cost?: number;
}

interface Quoted<T> {
  value: T;
  quote: string;
}

interface Facts {
  workMode?: Quoted<string>;
  officeDays?: Quoted<number>;
  places?: Quoted<string[]>;
  contract?: Quoted<string>;
  hours?: Quoted<string>;
  start?: Quoted<string>;
  pay?: Quoted<PayRange> & { from?: "board" };
  level?: { years?: Quoted<number>; scope?: Quoted<string>; leads?: Quoted<number>; reportsTo?: Quoted<string>; mixed?: Quoted<string> };
  visa?: Quoted<"yes" | "no">;
  languages?: Quoted<string[]>;
  requirements: { id: string; text: string; kind: "gate" | "skill"; importance: "must" | "should" | "nice"; quote?: string; inferred?: true }[];
  notes: string[];
}

interface Evaluation {
  status: "listed" | "ruled-out" | "cant-apply";
  band: Band;
  want?: { band: Band; cappedAt?: Band; unknown: string[]; parts: { priority: string; verdict?: string; from?: string }[] };
  fit?: { band: Band; above?: true; stepUp?: true; counts: { of: number; meets: number; partly: number; missing: number; unsettled: number } };
  pay: { flags: string[] };
  level: { verdict: "same" | "below" | "above" | "unclear"; why?: string };
  ruledOutBy: { rule: string; quote?: string; why?: string }[];
  cantApplyBy: { id: string; text: string; quote?: string; profile?: string; why?: string }[];
  checkFirst: { id: string; text: string; quote?: string }[];
  against: { want: "jobTypes" | "companies" | "industries"; quote?: string; why?: string }[];
  doubts: { rule: string; quote?: string; why?: string }[];
  silentOn: string[];
  noRequirements?: { partAd: boolean };
  tooFar?: { why: string; places: string[] };
  ask?: { about: string[]; couldBe: Band };
  confidence: { level: "low" | "medium" | "high"; why: string[] };
}

interface Fit {
  requirements: { id: string; text: string; importance: string; verdict: string; profile?: string; why?: string }[];
  priorities: { priority: string; verdict: string; quote?: string; why?: string }[];
  fits: string[];
  missing: string[];
}

interface JobView extends JobItem {
  ads: { source: string; url: string; locations: string[]; remote?: true; firstSeen: string; closedAt?: string }[];
  adText?: string;
  fullText?: boolean;
  factsState: "none" | "stale" | "current";
  facts?: Facts;
  fitState: string;
  fitWhy?: string[];
  evaluation?: Evaluation;
  fit?: Fit;
  handAdded: boolean;
  sponsor?: SponsorAnswer[];
  registers?: Register[];
  reasons: Reason[];
  costPerJob: number | null;
}

// ---- Words ----

export const BAND: Record<Band, { say: string; tag: TagKind }> = {
  strong: { say: "Strong", tag: "good" },
  good: { say: "Good", tag: "good" },
  maybe: { say: "Maybe", tag: "info" },
  weak: { say: "Weak", tag: "neutral" },
};
const CONFIDENCE = { low: "not very sure", medium: "fairly sure", high: "sure" };
const LEVEL = {
  same: "About your level.",
  below: "Below your level: they may think you're overqualified, so say why you want it.",
  above: "Above your level: a stretch, not a no.",
  unclear: "The level isn't clear from the ad.",
};
const IMPORTANCE = { must: "must have", should: "should have", nice: "nice to have" };
const VERDICT: Record<string, string> = {
  strong: "you have this",
  partial: "partly",
  missing: "missing",
  unknown: "not known",
  unsure: "not settled",
  meets: "yes",
  partly: "partly",
  no: "no",
};

function ago(iso: string): string {
  const mins = Math.round((Date.now() - Date.parse(iso)) / 60000);
  if (mins < 2) return "just now";
  if (mins < 60) return `${mins} minutes ago`;
  const hours = Math.round(mins / 60);
  if (hours < 36) return plural(hours, "hour") + " ago";
  return plural(Math.round(hours / 24), "day") + " ago";
}

function day(iso: string): string {
  return new Date(iso).toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long" });
}

const money = (n: number, currency: string) => {
  try {
    return n.toLocaleString("en-GB", { style: "currency", currency, ...(Number.isInteger(n) ? { maximumFractionDigits: 0 } : {}) });
  } catch {
    return `${n.toLocaleString("en-GB")} ${currency}`;
  }
};

function payText(p: PayRange): string {
  const range = p.min !== undefined && p.min === p.max ? money(p.min, p.currency) : p.min !== undefined && p.max !== undefined ? `${money(p.min, p.currency)} to ${money(p.max, p.currency)}` : p.min !== undefined ? `from ${money(p.min, p.currency)}` : p.max !== undefined ? `up to ${money(p.max, p.currency)}` : p.currency;
  return `${range}${p.period ? ` ${p.period === "hour" ? "an" : "a"} ${p.period}` : ""}${p.covers ? ` (${p.covers})` : ""}`;
}

/** "Leeds, Wakefield and 3 more · £35,000 to £40,000 a year": what's known of where it is and what it pays. */
function wherePay(j: JobItem): string {
  const places = j.remote && !j.places.some((l) => /remote/i.test(l)) ? ["Remote", ...j.places] : j.places;
  const where = places.length > 3 ? `${places.slice(0, 2).join(", ")} and ${places.length - 2} more` : places.join(", ");
  return [where, j.pay ? payText(j.pay) : ""].filter(Boolean).join(" · ");
}

const cost = (usd: number) => (usd < 0.01 ? "under 1¢" : usd < 1 ? `about ${Math.round(usd * 100)}¢` : `about $${usd.toFixed(2)}`);

// ---- Their calls ----

/** Save, Not for me (with a reason), or Restore, for one job. */
function Calls({ who, job, reasons, onDone }: { who: Who; job: JobItem; reasons: Reason[]; onDone: () => void }) {
  const [asking, setAsking] = useState(false);
  const [reason, setReason] = useState("");
  const [why, setWhy] = useState("");
  const a = useAction();
  const set = (state: "saved" | "dismissed" | "seen", extra: Record<string, unknown> = {}) =>
    a.run(() => post("/api/jobs/state", { person: who.person, search: who.search, roleId: job.roleId, state, ...extra })).then((r) => {
      if (!r) return;
      setAsking(false);
      setReason("");
      setWhy("");
      onDone();
    });
  const name = `${job.title} at ${job.company}`;

  if (asking)
    return (
      <form
        className="stack"
        onSubmit={(e) => {
          e.preventDefault();
          set("dismissed", { ...(reason ? { reason } : {}), ...(why.trim() ? { why: why.trim() } : {}) });
        }}
      >
        <fieldset>
          <legend>Why isn't {name} for you?</legend>
          <p className="hint">One reason helps: if the same one keeps coming up, we'll ask whether what you want should change.</p>
          {reasons.map((r) => (
            <div className="choice" key={r.id}>
              <input type="radio" id={`r-${job.roleId}-${r.id}`} name={`reason-${job.roleId}`} value={r.id} checked={reason === r.id} onChange={() => setReason(r.id)} />
              <label htmlFor={`r-${job.roleId}-${r.id}`}>{r.says[0]!.toUpperCase() + r.says.slice(1)}</label>
            </div>
          ))}
        </fieldset>
        <div className="field">
          <label htmlFor={`why-${job.roleId}`}>Anything to add? (optional)</label>
          <input type="text" id={`why-${job.roleId}`} value={why} maxLength={500} onInput={(e) => setWhy((e.target as HTMLInputElement).value)} />
        </div>
        <ErrorBox error={a.error} />
        <div className="actions">
          <button type="submit" disabled={a.busy}>
            Hide it
          </button>
          <button type="button" className="secondary" onClick={() => setAsking(false)}>
            Cancel
          </button>
        </div>
      </form>
    );

  return (
    <>
      <ErrorBox error={a.error} />
      <div className="actions">
        {job.state === "dismissed" ? (
          <button type="button" className="secondary" disabled={a.busy} onClick={() => set("seen")} aria-label={`Bring back ${name}`}>
            Bring it back
          </button>
        ) : job.state === "saved" || job.state === "applied" ? (
          job.state === "saved" && (
            <button type="button" className="secondary" disabled={a.busy} onClick={() => set("seen")} aria-label={`Unsave ${name}`}>
              Unsave
            </button>
          )
        ) : (
          <>
            <button type="button" disabled={a.busy} onClick={() => set("saved")} aria-label={`Save ${name}`}>
              Save
            </button>
            <button type="button" className="secondary" onClick={() => setAsking(true)} aria-label={`${name} is not for me`}>
              Not for me
            </button>
          </>
        )}
      </div>
    </>
  );
}

// ---- The list ----

function JobCard({ who, job, reasons, onDone }: { who: Who; job: JobItem; reasons: Reason[]; onDone: () => void }) {
  return (
    <li className="card">
      <h3>
        <a href={`#/jobs/${job.roleId}`}>{job.title}</a>
      </h3>
      <p className="small">{job.company}</p>
      {wherePay(job) && <p className="small">{wherePay(job)}</p>}
      <p>
        {job.band ? (
          <>
            <Tag kind={BAND[job.band].tag}>{BAND[job.band].say}</Tag> {job.confidence && <span className="small">({CONFIDENCE[job.confidence]})</span>}
          </>
        ) : job.todo ? (
          <Tag>Not judged yet</Tag>
        ) : null}{" "}
        {job.state === "saved" && <Tag kind="good">Saved</Tag>}
        {job.state === "applied" && <Tag kind="good">Applied</Tag>}
        {job.state === "new" && <Tag kind="info">New</Tag>}
      </p>
      {job.blocker && <p>{job.blocker}</p>}
      {job.tooFar && <p>Too far: {job.tooFar.replace(/\.$/, "")}.</p>}
      {job.ask && <p>{job.ask}</p>}
      {job.fitSays && <p className="small">{job.fitSays}</p>}
      {job.leftOut && <p className="small">{job.tag === "excluded" ? "Left out: its title has a word this search leaves out." : "Left out by its title: it looks like a different kind of job."} Open it to judge it anyway, or save it if we're wrong.</p>}
      {!job.band && job.todo && !job.leftOut && <p className="small">Next: {job.oldBand ? `it was ${BAND[job.oldBand].say.toLowerCase()}; ` : ""}{job.todo}.</p>}
      {job.state === "dismissed" && <p className="small">Hidden{job.reason ? `: ${job.reason}` : ""}{job.why ? ` (${job.why})` : ""}.</p>}
      {job.notes.map((n) => (
        <p className="small" key={n}>
          {n}
        </p>
      ))}
      <Calls who={who} job={job} reasons={reasons} onDone={onDone} />
    </li>
  );
}

function Group({ who, title, about, items, pageSize, reasons, onDone }: { who: Who; title: string; about?: string; items: JobItem[]; pageSize: number; reasons: Reason[]; onDone: () => void }) {
  const [shown, setShown] = useState(pageSize);
  if (!items.length) return null;
  return (
    <section className="section">
      <h2>
        {title} <span className="muted">({items.length})</span>
      </h2>
      {about && <p className="small">{about}</p>}
      <ul className="cards">
        {items.slice(0, shown).map((j) => (
          <JobCard key={j.roleId} who={who} job={j} reasons={reasons} onDone={onDone} />
        ))}
      </ul>
      {items.length > shown && (
        <div className="actions">
          <button type="button" className="secondary" onClick={() => setShown((n) => n + pageSize)}>
            Show {Math.min(pageSize, items.length - shown)} more
          </button>
        </div>
      )}
    </section>
  );
}

/** Asks before AI work: how many calls, and what it's likely to cost. Then follows the task. */
function JudgePanel({ who, todo, onDone }: { who: Who; todo: number; onDone: () => void }) {
  const [estimate, setEstimate] = useState<Estimate>();
  const [task, setTask] = useState<string>();
  const [ended, setEnded] = useState<Task>();
  const a = useAction();
  const ask = () => a.run(() => get<Estimate>("/api/jobs/estimate", { person: who.person, search: who.search })).then((e) => e && setEstimate(e));
  const start = () =>
    a.run(() => post<{ task: string }>("/api/jobs/judge", { person: who.person, search: who.search, limit: estimate!.batch })).then((r) => {
      if (r) setTask(r.task);
    });

  if (task && !ended)
    return (
      <div className="card">
        <h2>Reading and judging</h2>
        <TaskView id={task} onEnd={(t) => { setEnded(t); onDone(); }} hint="Each job takes the AI a few seconds to read and judge." />
      </div>
    );
  if (ended) {
    const done = Array.isArray(ended.result) ? (ended.result as { title: string; company: string; band?: Band; status?: string; error?: string }[]) : [];
    const failed = done.filter((d) => d.error);
    return (
      <Notice kind={ended.status === "done" && !failed.length ? "success" : "warning"}>
        <p>
          {ended.status === "stopped" ? "Stopped. What was judged before you stopped is kept." : ended.status === "failed" ? `It didn't finish: ${ended.error ?? "something went wrong"}.` : done.length ? `Judged ${plural(done.length - failed.length, "job")}.` : "Nothing was left to judge: the titles still waiting turned out to be different kinds of job."}
        </p>
        {failed.length > 0 && (
          <ul>
            {failed.map((f) => (
              <li key={f.title + f.company}>
                {f.title} at {f.company}: {f.error}
              </li>
            ))}
          </ul>
        )}
        {usageLine(ended) && <p className="small">{usageLine(ended)}</p>}
        <div className="actions">
          <button
            type="button"
            onClick={() => {
              setTask(undefined);
              setEnded(undefined);
              setEstimate(undefined);
            }}
          >
            OK
          </button>
        </div>
      </Notice>
    );
  }
  if (estimate)
    return (
      <div className="card">
        <h2>Read and judge {plural(estimate.batch, "job")}?</h2>
        <p>
          The AI reads each ad, then judges how it fits what you want and what you've done. That's {estimate.calls.least === estimate.calls.most ? estimate.calls.least : `${estimate.calls.least} to ${estimate.calls.most}`} AI calls: more when a job is borderline and
          gets judged three times.
        </p>
        <p>
          {estimate.cost !== undefined
            ? `From what judging has cost you lately, this will be ${cost(estimate.cost)} (${cost(estimate.costPerJob!)} a job). That's an estimate; a subscription plan may not charge per call at all.`
            : "There's nothing yet to estimate the cost from. This first batch will show what it cost when it's done, and later batches will say beforehand."}
        </p>
        {estimate.todo > estimate.batch && <p className="small">{plural(estimate.todo - estimate.batch, "more job")} after these. Jobs most like yours by title go first.</p>}
        {estimate.newTitles > 0 && <p>First it checks {plural(estimate.newTitles, "new job title")}, quickly and cheaply, and leaves out different kinds of job. So it may judge fewer than this, or others from further down the list.</p>}
        <ul className="small">
          {estimate.jobs.map((j) => (
            <li key={j.roleId}>
              {j.title} at {j.company}: {j.why}
            </li>
          ))}
        </ul>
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
  if (!todo) return null;
  return (
    <div className="card">
      <p>
        <b>{plural(todo, "job")}</b> still to read and judge. Until they are, there's no band to go on.
      </p>
      <ErrorBox error={a.error} />
      <div className="actions">
        <button type="button" disabled={a.busy} onClick={ask}>
          Read and judge…
        </button>
      </div>
    </div>
  );
}

/** Where the search looks, when it last did, and Look now. */
function LookPanel({ who, plan, onDone }: { who: Who; plan: PlanView; onDone: () => void }) {
  const [task, setTask] = useState<string>();
  const [ended, setEnded] = useState<Task>();
  const a = useAction();
  const look = () => a.run(() => post<{ task: string }>("/api/jobs/look", { person: who.person, search: who.search })).then((r) => r && setTask(r.task));

  if (!plan.items.length)
    return (
      <Notice>
        <p>This search isn't looking anywhere yet. Choose the job boards to search, and how often to look again.</p>
        <div className="actions">
          <a className="btn" href="#/jobs/where">
            Choose where to look
          </a>
        </div>
      </Notice>
    );
  if (task && !ended) return <div className="card"><TaskView id={task} onEnd={(t) => { setEnded(t); onDone(); }} hint="Some job boards take a while to answer." /></div>;
  const result = ended?.result as { newJobs: number; titles?: { checked: number; different: number }; titlesError?: string; items: { label: string; ok: boolean; newToSearch: number; error?: string }[] } | undefined;
  return (
    <div className="card">
      {ended && (
        <Notice kind={ended.status === "done" ? "success" : "warning"}>
          <p>{ended.status === "done" && result ? (result.newJobs ? `Found ${plural(result.newJobs, "new job")}.` : "Nothing new this time.") : `It didn't finish: ${ended.error ?? ended.status}.`}</p>
          {result?.titles && (
            <p>
              Checked {plural(result.titles.checked, "new job title")}: {result.titles.different ? `${result.titles.different} ${result.titles.different === 1 ? "is a different kind of job, so it's" : "are different kinds of job, so they're"} left out, at the bottom of the page.` : "all look like your kind of work."}
            </p>
          )}
          {result?.titlesError && <p className="small">The new job titles couldn't be checked: {result.titlesError}. They'll be checked before the next judging.</p>}
          {ended && usageLine(ended) && <p className="small">{usageLine(ended)}</p>}
          {result?.items.filter((i) => !i.ok).map((i) => (
            <p className="small" key={i.label}>
              {i.label}: {i.error}
            </p>
          ))}
        </Notice>
      )}
      <p>
        Looks {looksOn(plan)}, {plan.every}. {plan.lastRun ? `Last looked ${ago(plan.lastRun)}.` : "It hasn't looked yet."}{" "}
        {plan.nextAt && plan.lastRun && (plan.due ? "It's due to look again." : `Next due ${day(plan.nextAt)}.`)}
      </p>
      <p className="small">{plan.worker ? `The background worker last ran ${ago(plan.worker.at)}.` : "Nothing looks by itself yet: press Look now when you come back, or set up the background worker in a terminal (ojs worker setup)."} Look now also has your AI check any new job titles, so different kinds of job are left out. It's one small, cheap question for every 50 titles.</p>
      <ErrorBox error={a.error} />
      <div className="actions">
        <button
          type="button"
          disabled={a.busy}
          onClick={() => {
            setEnded(undefined);
            look().then(() => undefined);
          }}
        >
          Look now
        </button>
        <a className="btn secondary" href="#/jobs/where">
          Where to look
        </a>
      </div>
    </div>
  );
}

function NudgeBox({ who, n, onDone }: { who: Who; n: Nudge; onDone: () => void }) {
  const a = useAction();
  const answer = (answer: "changed" | "kept") => a.run(() => post("/api/jobs/nudge", { person: who.person, search: who.search, reason: n.reason, answer })).then((r) => r && onDone());
  return (
    <Notice kind="warning">
      <p>
        You've passed on {plural(n.count, "job")} as “{n.says}” ({n.roles.slice(0, 3).map((r) => `${r.title} at ${r.company}`).join("; ")}
        {n.count > 3 ? "…" : ""}). Should what you want from this search change?
      </p>
      <ErrorBox error={a.error} />
      <div className="actions">
        <a className="btn" href="#/search/wants" onClick={() => answer("changed")}>
          Change what I want
        </a>
        <button type="button" className="secondary" disabled={a.busy} onClick={() => answer("kept")}>
          Keep it as it is
        </button>
      </div>
    </Notice>
  );
}

export function Jobs({ who }: { who: Who }) {
  const { data, error, reload } = useLoad(() => (who.search ? get<JobsView>("/api/jobs", { person: who.person, search: who.search }) : Promise.resolve(undefined)), [who.person, who.search]);
  const seen = useRef(false);

  // Jobs on the screen stop being new (only the first page of each group).
  useEffect(() => {
    if (!data || seen.current || !who.search) return;
    seen.current = true;
    const ids = (["saved", "strong", "good", "notJudged", "maybe"] as GroupId[]).flatMap((g) => data.groups[g].slice(0, data.pageSize)).filter((j) => j.state === "new").map((j) => j.roleId);
    if (ids.length) post("/api/jobs/seen", { person: who.person, search: who.search, roleIds: ids }).catch(() => undefined);
  }, [data]);

  if (!who.search)
    return (
      <>
        <Title>Jobs</Title>
        <Notice>
          <p>Jobs belong to a search. Start one first: it says which roles to look for.</p>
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
  const g = data.groups;
  const shown = (["saved", "strong", "good", "notJudged", "maybe"] as GroupId[]).reduce((n, k) => n + g[k].length, 0);
  const group = (id: GroupId, title: string, about?: string) => <Group who={who} title={title} {...(about ? { about } : {})} items={g[id]} pageSize={data.pageSize} reasons={data.reasons} onDone={reload} />;

  return (
    <>
      <Title>Jobs</Title>
      <p className="lead">
        {data.counts.total === 0 ? "" : data.newSince.count ? `${data.newSince.say} since you last looked. ` : "Nothing new since you last looked. "}Each job is judged on two things: whether you'd want it, and whether you could get it. Its band is the lower of the two, so a maybe can be a job you'd love that's a stretch.
      </p>
      {!data.hasProfile && (
        <Notice kind="warning">
          <p>
            There's no profile to judge jobs against yet. <a href="#/import">Add your CV</a> first.
          </p>
        </Notice>
      )}
      {!data.hasTitles && (
        <Notice kind="warning">
          <p>
            This search has no job titles to look for yet. <a href="#/search/talk">Talk about the roles to aim for</a> first.
          </p>
        </Notice>
      )}
      {data.nudges.map((n) => (
        <NudgeBox key={n.reason} who={who} n={n} onDone={reload} />
      ))}
      <LookPanel who={who} plan={data.plan} onDone={reload} />
      {data.hasProfile && <JudgePanel who={who} todo={data.todo} onDone={reload} />}
      {group("saved", "Saved", "The ones you'd apply to.")}
      {group("strong", "Strong")}
      {group("good", "Good")}
      {group("notJudged", "Not judged yet", "Jobs most like yours by title first.")}
      {group("maybe", "Maybe", "Worth a look: often a missing must-have, or an ad that says too little. A missing must-have doesn't mean don't apply.")}
      {shown === 0 && data.counts.total === 0 && <p>No jobs found for this search yet.</p>}
      {(g.weak.length > 0 || g.different.length > 0 || g.ruledOut.length > 0 || g.dismissed.length > 0 || data.counts.closed > 0) && (
        <section className="section">
          <h2>Not shown above</h2>
          {data.counts.closed > 0 && <p className="small">{plural(data.counts.closed, "job")} whose ads have closed.</p>}
          {(
            [
              ["weak", "Weak"],
              ["ruledOut", "Ruled out by your own rules, or you can't apply"],
              ["different", "A different kind of job, by title"],
              ["dismissed", "Not for you"],
            ] as [GroupId, string][]
          ).map(
            ([id, title]) =>
              g[id].length > 0 && (
                <details key={id}>
                  <summary>
                    {title} ({g[id].length})
                  </summary>
                  <ul className="cards">
                    {g[id].map((j) => (
                      <JobCard key={j.roleId} who={who} job={j} reasons={data.reasons} onDone={reload} />
                    ))}
                  </ul>
                </details>
              ),
          )}
        </section>
      )}
    </>
  );
}

// ---- One job ----

function Quote({ q }: { q?: string }) {
  if (!q) return null;
  return <span className="small"> The ad says: “{q}”</span>;
}

function FactsList({ f }: { f: Facts }) {
  const rows: [string, string, string | undefined][] = [];
  if (f.workMode) rows.push(["How you'd work", f.workMode.value, f.workMode.quote]);
  if (f.officeDays) rows.push(["Days in the office", String(f.officeDays.value), f.officeDays.quote]);
  if (f.places) rows.push(["Where", f.places.value.join(", "), f.places.quote]);
  if (f.contract) rows.push(["Contract", f.contract.value, f.contract.quote]);
  if (f.hours) rows.push(["Hours", f.hours.value, f.hours.quote]);
  if (f.start) rows.push(["Start", f.start.value, f.start.quote]);
  if (f.pay) rows.push(["Pay", `${payText(f.pay.value)}${f.pay.from ? " (from the job board: the ad's text doesn't say)" : ""}`, f.pay.from ? undefined : f.pay.quote]);
  if (f.level?.years) rows.push(["Experience asked for", plural(f.level.years.value, "year"), f.level.years.quote]);
  if (f.level?.scope) rows.push(["Scope", f.level.scope.value, f.level.scope.quote]);
  if (f.level?.leads) rows.push(["Leads", plural(f.level.leads.value, "person").replace("persons", "people"), f.level.leads.quote]);
  if (f.level?.reportsTo) rows.push(["Reports to", f.level.reportsTo.value, f.level.reportsTo.quote]);
  if (f.visa) rows.push(["Visa sponsorship", f.visa.value === "yes" ? "Offered" : "Not offered", f.visa.quote]);
  if (f.languages) rows.push(["Languages", f.languages.value.join(", "), f.languages.quote]);
  return (
    <dl className="prefs">
      {rows.map(([k, v, q]) => (
        <div key={k}>
          <dt>{k}</dt>
          <dd>
            {v}
            <Quote q={q} />
          </dd>
        </div>
      ))}
      {!f.pay && (
        <div>
          <dt>Pay</dt>
          <dd>Not stated in the ad.</dd>
        </div>
      )}
    </dl>
  );
}

const AGAINST = { jobTypes: "kind of contract", companies: "kind of employer", industries: "industry" } as const;

function Verdict({ e, fit }: { e: Evaluation; fit: Fit }) {
  return (
    <div className="card">
      <h2>
        <Tag kind={BAND[e.band].tag}>{BAND[e.band].say}</Tag> {e.status === "ruled-out" ? "· ruled out" : e.status === "cant-apply" ? "· you can't apply" : ""}
      </h2>
      <p>
        We're {CONFIDENCE[e.confidence.level]}
        {e.confidence.why.length ? `: ${e.confidence.why.join("; ")}` : ""}.
      </p>
      {e.ruledOutBy.map((r) => (
        <p key={r.rule}>
          <b>Ruled out by your rule:</b> {r.rule}.{r.why ? ` ${r.why}` : ""}
          <Quote q={r.quote} />
        </p>
      ))}
      {e.cantApplyBy.map((g) => (
        <p key={g.id}>
          <b>You can't apply:</b> {g.text}. {g.profile ? `Your profile: “${g.profile}”.` : "Your profile doesn't show it. If you do have it, add it to your profile and judge this again."}
          <Quote q={g.quote} />
        </p>
      ))}
      {e.checkFirst.map((g) => (
        <p key={g.id}>
          <b>Check first:</b> it asks for {g.text}, which your profile doesn't mention. Do you have it? If so, add it to your profile and judge this again; until then it's held at maybe.
          <Quote q={g.quote} />
        </p>
      ))}
      {e.doubts.map((r) => (
        <p key={r.rule}>
          <b>Ask first:</b> it may break your rule “{r.rule}”.{r.why ? ` ${r.why}` : ""} It's held at maybe for that.
          <Quote q={r.quote} />
        </p>
      ))}
      {e.noRequirements && (
        <p>
          <b>Read the whole ad first:</b> {e.noRequirements.partAd ? "we could only read part of it, and that part lists no requirements" : "it lists no requirements"}, so we can't say whether you could get it. It's no higher than maybe for that.
        </p>
      )}
      {e.against.map((x) => (
        <p key={x.want}>
          <b>Not the {AGAINST[x.want]} you prefer:</b> {x.why ?? "the ad says so."} It's a band lower for that, not ruled out.
          <Quote q={x.quote} />
        </p>
      ))}
      {e.tooFar && (
        <p>
          <b>Too far:</b> {e.tooFar.why.replace(/\.$/, "")}. It's held at maybe for that. If you'd travel that far for the right job, change where you want to work and judge this again.
        </p>
      )}
      {e.ask && (
        <p>
          <b>Could be {e.ask.couldBe}. Ask them about:</b> {e.ask.about.join(", ")}. The ad doesn't say enough about {e.ask.about.length === 1 ? "it" : "these"}, and that's what holds it at {e.band}.
        </p>
      )}
      {e.status === "listed" && e.silentOn.length > 0 && (
        <p>
          <b>Ask before you apply:</b> the ad says nothing about your {e.silentOn.length === 1 ? "rule" : "rules"} {e.silentOn.map((r) => `“${r}”`).join(", ")}.
        </p>
      )}
      {fit.fits.length > 0 && (
        <>
          <h3>Why it fits</h3>
          <ul>
            {fit.fits.map((x) => (
              <li key={x}>{x}</li>
            ))}
          </ul>
        </>
      )}
      {(fit.missing.length > 0 || (!e.ask && (e.want?.unknown.length ?? 0) > 0) || e.pay.flags.length > 0) && (
        <>
          <h3>What's missing or not known</h3>
          <ul>
            {fit.missing.map((x) => (
              <li key={x}>{x}</li>
            ))}
            {!e.ask && e.want?.unknown.map((x) => (
              <li key={x}>The ad doesn't say enough about {x}.</li>
            ))}
            {e.pay.flags.map((x) => (
              <li key={x}>{x}</li>
            ))}
          </ul>
        </>
      )}
      {e.want && (
        <p>
          <b>Would you want it?</b> {BAND[e.want.band].say}
          {e.want.cappedAt ? ` (held at ${e.want.cappedAt}: the ad says little about what matters to you)` : ""}.
        </p>
      )}
      {e.fit && (
        <p>
          <b>Could you get it?</b> {BAND[e.fit.band].say}
          {e.fit.above ? ", a band lower because it's above your level" : ""}. Meets {e.fit.counts.meets} of {e.fit.counts.of} requirements
          {e.fit.counts.partly ? `, ${e.fit.counts.partly} partly` : ""}
          {e.fit.counts.missing ? `, ${e.fit.counts.missing} missing` : ""}.
        </p>
      )}
      <p>
        {e.fit?.stepUp ? "Above your level: the step up you're looking for." : LEVEL[e.level.verdict]}
        {e.level.why ? ` ${e.level.why}` : ""}
      </p>
      {e.fit && e.fit.counts.missing > 0 && e.status === "listed" && (e.band === "good" || e.band === "maybe") && (
        <p className="small">Ads list wishes as requirements, and hiring follows them loosely. If the rest is good, it's often worth applying anyway.</p>
      )}
    </div>
  );
}

function JudgeOne({ who, job, onDone }: { who: Who; job: JobView; onDone: () => void }) {
  const [asking, setAsking] = useState(false);
  const [task, setTask] = useState<string>();
  const [ended, setEnded] = useState<Task>();
  const a = useAction();
  const again = !job.todo;
  const start = () => a.run(() => post<{ task: string }>("/api/jobs/judge", { person: who.person, search: who.search, roleIds: [job.roleId], ...(again ? { again: true } : {}) })).then((r) => r && setTask(r.task));
  if (task && !ended) return <TaskView id={task} onEnd={setEnded} />;
  if (ended)
    return (
      <Notice kind={ended.status === "done" ? "success" : "warning"}>
        <p>{ended.status === "done" ? (Array.isArray(ended.result) && (ended.result as { error?: string }[])[0]?.error) || "Judged." : `It didn't finish: ${ended.error ?? ended.status}.`}</p>
        {usageLine(ended) && <p className="small">{usageLine(ended)}</p>}
        <div className="actions">
          <button type="button" onClick={onDone}>
            Show it
          </button>
        </div>
      </Notice>
    );
  if (asking)
    return (
      <div className="card">
        <p>
          {job.factsState === "current" ? "The AI judges how this fits what you want and what you've done: one call, or three when it's borderline." : "The AI reads the ad, then judges how it fits: two to four calls."}{" "}
          {job.costPerJob !== null ? `From what judging has cost you lately, ${cost(job.costPerJob)}.` : "There's nothing yet to estimate the cost from."}
        </p>
        <ErrorBox error={a.error} />
        <div className="actions">
          <button type="button" disabled={a.busy} onClick={start}>
            Start
          </button>
          <button type="button" className="secondary" onClick={() => setAsking(false)}>
            Cancel
          </button>
        </div>
      </div>
    );
  return (
    <div className="actions">
      <button type="button" className={again ? "secondary" : ""} onClick={() => setAsking(true)}>
        {again ? "Judge it again…" : "Judge this one…"}
      </button>
    </div>
  );
}

export function JobPage({ who, id }: { who: Who; id: string }) {
  const { data: job, error, reload } = useLoad(() => get<JobView>(`/api/jobs/${encodeURIComponent(id)}`, { person: who.person, search: who.search }), [who.person, who.search, id]);
  if (error) return <ErrorBox error={error} />;
  if (!job) return <Loading />;
  const facts = job.facts;
  const fitOf = new Map(job.fit?.requirements.map((r) => [r.id, r]) ?? []);
  return (
    <>
      <a className="crumb" href="#/jobs">
        ← Back to jobs
      </a>
      <Title>{job.title}</Title>
      <p className="lead">{job.company}</p>
      {wherePay(job) && <p>{wherePay(job)}</p>}
      {job.notes.map((n) => (
        <Notice kind="warning" key={n}>
          <p>{n}</p>
        </Notice>
      ))}
      <Calls who={who} job={job} reasons={job.reasons} onDone={reload} />
      {job.state === "saved" && <p className="small">Saved{job.why ? `: ${job.why}` : ""}.</p>}
      {(job.state === "saved" || job.state === "applied") && (
        <div className="actions">
          <a className="btn" href={`#/applications/${job.roleId}`}>
            Apply for this job
          </a>
        </div>
      )}
      {job.state === "dismissed" && <p className="small">Hidden{job.reason ? `: ${job.reason}` : ""}{job.why ? ` (${job.why})` : ""}.</p>}

      {job.evaluation && job.fit ? (
        <Verdict e={job.evaluation} fit={job.fit} />
      ) : (
        <Notice>
          <p>{job.leftOut ? `${job.tag === "excluded" ? "Left out: its title has a word this search leaves out" : "Left out by its title: it looks like a different kind of job"}. You can still judge it, or save it.` : job.todo ? `Not judged yet: ${job.todo}.` : job.handAdded ? "Added by hand, with no ad to read." : "Not judged."}</p>
        </Notice>
      )}
      {!job.handAdded && job.open && <JudgeOne who={who} job={job} onDone={reload} />}

      {job.state !== "dismissed" && who.search && <WayInLine who={who} id={job.roleId} />}

      {job.registers && (job.sponsor?.length || job.registers.some((r) => !r.list)) ? (
        <section className="section">
          <h2>Can they sponsor you?</h2>
          {facts?.visa && (
            <p>
              <b>{facts.visa.value === "yes" ? "The ad says they sponsor visas" : "The ad says they don't sponsor visas"}:</b> “{facts.visa.quote}”
            </p>
          )}
          <Sponsors who={who} company={job.company} answers={job.sponsor ?? []} onDone={reload} />
          {!!job.sponsor?.length && <p className="small">If a recruitment agency posted this, it's the employer's licence that counts, not the agency's.</p>}
          <GetRegisters who={who} registers={job.registers} onDone={reload} />
          {!!job.sponsor?.length && <RegisterCredit registers={job.registers} />}
        </section>
      ) : null}

      {facts && (
        <section className="section">
          <h2>What the ad says</h2>
          {!job.fullText && <p className="small">Only the start of the ad was there, so some of this may be missing.</p>}
          <FactsList f={facts} />
          {facts.requirements.length > 0 && (
            <>
              <h3>What it asks for</h3>
              <ul>
                {facts.requirements.map((r) => {
                  const v = fitOf.get(r.id);
                  return (
                    <li key={r.id}>
                      {r.text} <span className="small">({IMPORTANCE[r.importance]}{r.kind === "gate" ? ", a condition to apply" : ""})</span>
                      {v && (
                        <>
                          {" "}
                          <b>{VERDICT[v.verdict] ?? v.verdict}</b>
                          {v.profile ? <span className="small"> Your profile: “{v.profile}”</span> : null}
                          {v.why ? <span className="small"> {v.why}</span> : null}
                        </>
                      )}
                      {r.inferred ? <span className="small"> Not said outright: read between the lines.</span> : <Quote q={r.quote} />}
                    </li>
                  );
                })}
              </ul>
            </>
          )}
          {job.fit && job.fit.priorities.length > 0 && (
            <>
              <h3>What matters to you</h3>
              <ul>
                {job.fit.priorities.map((p) => (
                  <li key={p.priority}>
                    {p.priority}: <b>{VERDICT[p.verdict] ?? p.verdict}</b>
                    {p.why ? <span className="small"> {p.why}</span> : null}
                    <Quote q={p.quote} />
                  </li>
                ))}
              </ul>
            </>
          )}
          {facts.notes.length > 0 && (
            <ul className="small">
              {facts.notes.map((n) => (
                <li key={n}>{n}</li>
              ))}
            </ul>
          )}
        </section>
      )}

      <section className="section">
        <h2>Where it's advertised</h2>
        <ul>
          {job.ads.map((a) => (
            <li key={a.url}>
              <a href={a.url} target="_blank" rel="noopener noreferrer">
                {a.source}
                <span className="visually-hidden"> (opens in a new tab)</span>
              </a>{" "}
              <span className="small">
                {[a.locations.join(", "), a.remote ? "remote" : "", `first seen ${ago(a.firstSeen)}`, a.closedAt ? `closed ${ago(a.closedAt)}` : ""].filter(Boolean).join(" · ")}
              </span>
            </li>
          ))}
        </ul>
        {job.adText && (
          <details>
            <summary>The ad, as it was read</summary>
            <pre className="adtext">{job.adText}</pre>
          </details>
        )}
      </section>
    </>
  );
}

// ---- Where to look ----

interface Source {
  id: string;
  name: string;
  covers: string;
  places: boolean;
  countries?: string[];
  needsKeys?: { env: string[]; signup: string; cost?: string };
  off?: string;
}

interface WhereView {
  sources: Source[];
  plan: PlanView;
  /** The titles typed into each job board. */
  looksFor: string[];
  everyChoices: { hours: number; says: string }[];
}

function AddSource({ who, s, onPlan }: { who: Who; s: Source; onPlan: (p: PlanView) => void }) {
  const [where, setWhere] = useState("");
  const [country, setCountry] = useState(s.countries?.[0] ?? "");
  const a = useAction();
  if (s.off)
    return (
      <p className="small">
        Switched off. {s.off} To use it anyway, run <code>ojs jobs on {s.id} --yes</code> in a terminal.
      </p>
    );
  if (s.needsKeys)
    return (
      <p className="small">
        Needs a free key first{s.needsKeys.cost ? ` (${s.needsKeys.cost})` : ""}: get one at {s.needsKeys.signup}, then add it in a terminal with <code>ojs init</code>.
      </p>
    );
  return (
    <form
      className="stack"
      onSubmit={(e) => {
        e.preventDefault();
        a.run(() => post<{ plan: PlanView }>("/api/jobs/plan/add", { person: who.person, search: who.search, source: s.id, ...(where.trim() ? { where: where.trim() } : {}), ...(country ? { country } : {}) })).then((r) => {
          if (r) {
            onPlan(r.plan);
            setWhere("");
          }
        });
      }}
    >
      {s.places && (
        <div className="field">
          <label htmlFor={`where-${s.id}`}>Near (optional)</label>
          <input type="text" id={`where-${s.id}`} value={where} maxLength={100} onInput={(e) => setWhere((e.target as HTMLInputElement).value)} />
        </div>
      )}
      {s.countries && s.countries.length > 1 && (
        <div className="field">
          <label htmlFor={`country-${s.id}`}>Country</label>
          <select id={`country-${s.id}`} value={country} onChange={(e) => setCountry((e.target as HTMLSelectElement).value)}>
            {s.countries.map((c) => (
              <option key={c} value={c}>
                {c.toUpperCase()}
              </option>
            ))}
          </select>
        </div>
      )}
      <ErrorBox error={a.error} />
      <div className="actions">
        <button type="submit" className="secondary" disabled={a.busy} aria-label={`Add ${s.name}`}>
          Add
        </button>
      </div>
    </form>
  );
}

export function JobsWhere({ who }: { who: Who }) {
  const { data, error } = useLoad(() => (who.search ? get<WhereView>("/api/jobs/where", { person: who.person, search: who.search }) : Promise.resolve(undefined)), [who.person, who.search]);
  const [plan, setPlan] = useState<PlanView>();
  const a = useAction();
  if (!who.search) return <Jobs who={who} />;
  if (error) return <ErrorBox error={error} />;
  if (!data) return <Loading />;
  const p = plan ?? data.plan;
  const remove = (id: number) => a.run(() => post<{ plan: PlanView }>("/api/jobs/plan/remove", { person: who.person, search: who.search, id })).then((r) => r && setPlan(r.plan));
  const every = (hours: number) => a.run(() => post<{ plan: PlanView }>("/api/jobs/plan/every", { person: who.person, search: who.search, hours })).then((r) => r && setPlan(r.plan));
  const inPlan = new Set(p.items.filter((i) => !i.oneCompany).map((i) => i.source));

  return (
    <>
      <a className="crumb" href="#/jobs">
        ← Back to jobs
      </a>
      <Title>Where to look</Title>
      <p className="lead">
        Choose the job boards that fit where and how you want to work. Each one is searched for this search's job titles
        {data.looksFor.length ? `: ${data.looksFor.join(", ")}` : ""}.
      </p>
      {!data.looksFor.length && (
        <Notice kind="warning">
          <p>
            This search has no job titles yet, so there's nothing to search for. <a href="#/search/talk">Talk about the roles to aim for</a> first.
          </p>
        </Notice>
      )}
      <ErrorBox error={a.error} />

      <section className="section">
        <h2>Looking on</h2>
        {p.items.length === 0 ? (
          <p>Nowhere yet. Add a job board below.</p>
        ) : (
          <ul className="cards">
            {p.items.map((i) => (
              <li className="card" key={i.id}>
                <h3>{i.name}</h3>
                <p className="small">{[i.oneCompany ? `Ads by ${i.words}` : i.kind === "board" ? (i.company ? `${i.company}'s own board` : "A company's own board") : i.words ? `“${i.words}”` : "This search's titles", i.where ? `near ${i.where}` : "", i.country ? i.country.toUpperCase() : ""].filter(Boolean).join(" · ")}</p>
                {i.lastRun && <p className="small">Last looked {ago(i.lastRun)}{i.lastNew !== undefined ? `: ${plural(i.lastNew, "new job")}` : ""}.</p>}
                {i.lastError && <p className="error-text">Last time it failed: {i.lastError}</p>}
                <div className="actions">
                  <button type="button" className="secondary" disabled={a.busy} onClick={() => remove(i.id)} aria-label={`Stop looking on ${i.name}`}>
                    Remove
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="section">
        <fieldset>
          <legend>
            <h2>How often to look again</h2>
          </legend>
          <p className="hint">New ads get most of their applicants in the first few days: every day or two for a busy search, weekly for a narrow one.</p>
          {data.everyChoices.map((c) => (
            <div className="choice" key={c.hours}>
              <input type="radio" id={`every-${c.hours}`} name="every" checked={p.everyHours === c.hours} disabled={a.busy} onChange={() => every(c.hours)} />
              <label htmlFor={`every-${c.hours}`}>{c.says[0]!.toUpperCase() + c.says.slice(1)}</label>
            </div>
          ))}
        </fieldset>
        <p className="small">Nothing looks by itself unless you set up the background worker in a terminal (ojs worker setup). Otherwise, press Look now on the Jobs page when you come back.</p>
      </section>

      <section className="section">
        <h2>Job boards</h2>
        <p>
          To look for one employer's jobs, keep it in <a href="#/companies">Companies</a>.
        </p>
        <ul className="cards">
          {data.sources.map((s) => (
            <li className="card" key={s.id}>
              <h3>
                {s.name} {inPlan.has(s.id) && <Tag kind="good">Looking</Tag>}
              </h3>
              <p className="small">{s.covers}</p>
              <AddSource who={who} s={s} onPlan={setPlan} />
            </li>
          ))}
        </ul>
      </section>
      <div className="actions">
        <a className="btn" href="#/jobs">
          Done
        </a>
      </div>
    </>
  );
}
