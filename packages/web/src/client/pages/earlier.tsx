/** Adding an earlier job (a past life) with a short form; the questions about it come after. */
import { useState } from "react";
import { get, post, type ProfileView } from "../api.ts";
import type { Who } from "../main.tsx";
import { ErrorBox, Title, useAction, useLoad } from "../ui.tsx";

const FIELDS = [
  { key: "field", label: "What kind of work was it?", hint: "For example Hospitality, Retail, Driving or Caring. Jobs of the same kind are kept together.", max: 120, needed: true },
  { key: "title", label: "What did you do?", hint: "For example Bartender, or Raising my children.", max: 120, needed: true },
  { key: "employer", label: "Where? (optional)", hint: "", max: 120, needed: false },
  { key: "period", label: "Roughly when? (optional)", hint: "For example “summers” or “2012 to 2015”.", max: 120, needed: false },
] as const;

export function EarlierJob({ who }: { who: Who }) {
  const profile = useLoad(() => get<ProfileView>("/api/profile", { person: who.person }), [who.person]);
  const [said, setSaid] = useState<Record<string, string>>({});
  const a = useAction();
  const save = async () => {
    const r = await a.run(() => post<{ file: string }>("/api/profile/earlier-job", { person: who.person, ...said }));
    if (r) location.hash = `#/dig/${r.file}`;
  };
  return (
    <div className="narrow">
      <a className="crumb" href="#/profile">
        ← Your profile
      </a>
      <Title>Add an earlier job</Title>
      <p className="lead">Bar work, a shop, a trade, the forces, caring for someone, volunteering: it all counts. It often gives you skills and stories your main career doesn't.</p>
      <form
        className="form"
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        {FIELDS.map((f) => (
          <div className="field" key={f.key}>
            <label htmlFor={`earlier-${f.key}`}>{f.label}</label>
            <input
              type="text"
              id={`earlier-${f.key}`}
              value={said[f.key] ?? ""}
              maxLength={f.max}
              required={f.needed}
              {...(f.key === "field" ? { list: "earlier-fields" } : {})}
              aria-describedby={f.hint ? `earlier-${f.key}-hint` : undefined}
              onChange={(e) => setSaid({ ...said, [f.key]: e.target.value })}
            />
            {f.hint && (
              <span className="hint small" id={`earlier-${f.key}-hint`}>
                {f.hint}
              </span>
            )}
          </div>
        ))}
        <datalist id="earlier-fields">
          {profile.data?.pastLives.map((l) => (
            <option key={l.file} value={l.name} />
          ))}
        </datalist>
        <p className="small">Next, the AI can ask you about it, one question at a time. You can also leave that for later.</p>
        <ErrorBox error={a.error} />
        <div className="actions">
          <button type="submit" disabled={a.busy}>
            Add it
          </button>
          <a href="#/profile">Cancel</a>
        </div>
      </form>
    </div>
  );
}
