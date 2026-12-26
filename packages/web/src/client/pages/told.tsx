/** What an employer told the person about a job: kept in their words, and read beside the ad when it's judged. */
import { useState } from "react";
import { post } from "../api.ts";
import type { Who } from "../main.tsx";
import { ErrorBox, useAction } from "../ui.tsx";

export interface Told {
  about: string;
  said: string;
}

const ELSE = "anything else";
const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
const cap = (s: string) => s[0]!.toUpperCase() + s.slice(1);

export function TheyTold({ who, id, told, toAsk, onDone }: { who: Who; id: number; told: Told[]; toAsk: string[]; onDone: () => void }) {
  const [said, setSaid] = useState<Record<string, string>>();
  const a = useAction();
  // Pay always has a box, what's worth asking comes next, then what they've noted already.
  const about = ["pay", ...toAsk, ...told.map((t) => t.about), ELSE].filter((x, i, all) => all.findIndex((y) => same(x, y)) === i);
  const open = () => setSaid(Object.fromEntries(about.map((x) => [x, told.find((t) => same(t.about, x))?.said ?? ""])));
  if (!said)
    return (
      <section className="section">
        <h2>What they told you</h2>
        {told.length ? (
          <dl className="prefs">
            {told.map((t) => (
              <div key={t.about}>
                <dt>{cap(t.about)}</dt>
                <dd>{t.said}</dd>
              </div>
            ))}
          </dl>
        ) : (
          <p className="small">Asked them something the ad doesn't say, such as the pay or the hours? Note the answer here, and it counts when this job is judged.</p>
        )}
        <div className="actions">
          <button type="button" className="secondary" onClick={open}>
            {told.length ? "Change it" : "Add what they said"}
          </button>
        </div>
      </section>
    );
  return (
    <section className="section">
      <h2>What they told you</h2>
      <form
        className="card"
        onSubmit={(e) => {
          e.preventDefault();
          void a.run(() => post(`/api/jobs/${id}/told`, { person: who.person, search: who.search, told: said })).then((r) => {
            if (!r) return;
            setSaid(undefined);
            onDone();
          });
        }}
      >
        <p>Fill in only what they've answered. Your AI reads this when it judges the job, so leave out people's names.</p>
        {about.map((x, i) => (
          <div className="field" key={x}>
            <label htmlFor={`told-${i}`}>{cap(x)}</label>
            <input type="text" id={`told-${i}`} value={said[x] ?? ""} maxLength={1000} aria-describedby={x === "pay" ? "told-pay-hint" : undefined} onChange={(e) => setSaid({ ...said, [x]: e.target.value })} />
            {x === "pay" && (
              <span className="hint small" id="told-pay-hint">
                Like £60,000 a year, or £55,000 - £65,000 a year, so it can be compared with what you want.
              </span>
            )}
          </div>
        ))}
        <ErrorBox error={a.error} />
        <div className="actions">
          <button type="submit" disabled={a.busy}>
            Save
          </button>
          <button type="button" className="secondary" onClick={() => setSaid(undefined)}>
            Cancel
          </button>
        </div>
      </form>
    </section>
  );
}
