/**
 * Guesses to confirm: lines the CV implied but didn't say, from every role
 * and past life in one list. Each is confirmed (in the person's own words,
 * under the heading they pick) or rejected, one at a time, and either can be
 * undone from history.
 */
import { useState } from "react";
import { post, type Guess } from "../api.ts";
import type { Who } from "../main.tsx";
import { ErrorBox, Notice, Tag, useAction } from "../ui.tsx";

/** A guess reads "Probably trained new starters, …": as a fact it starts at the verb. */
function asFact(text: string): string {
  const t = text.replace(/^(probably|likely|possibly|perhaps|maybe)[,:]?\s+/i, "");
  return t.charAt(0).toUpperCase() + t.slice(1);
}

function GuessItem({ who, g, onDone }: { who: Who; g: Guess; onDone: (message: string) => void }) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState(() => asFact(g.text));
  const [section, setSection] = useState(g.headings.includes(g.home) ? g.home : (g.headings[0] ?? ""));
  const act = useAction();
  const base = { ...who, file: g.file, expectHash: g.hash, id: g.id };
  const key = `${g.file}-${g.id}`.replace(/[^\w-]/g, "-");

  const confirm = () =>
    act.run(async () => {
      await post("/api/profile/guess", { ...base, confirm: true, text, section });
      onDone(`Confirmed, and added under “${section}” in ${g.name}.`);
    });
  const reject = () =>
    act.run(async () => {
      await post("/api/profile/guess", { ...base, confirm: false });
      onDone(`Removed from ${g.name}. You can undo it from “Every change”.`);
    });

  return (
    <li className="guess">
      <p className="guess-text">
        <Tag kind="caution">{g.name}</Tag> {g.text}
      </p>
      {open ? (
        <div className="guess-edit">
          <div className="field wide">
            <label htmlFor={`gt-${key}`}>How it should read</label>
            <textarea id={`gt-${key}`} rows={2} value={text} onChange={(e) => setText(e.target.value)} />
            <span className="hint">Say it as a fact, and fix anything that isn't quite right.</span>
          </div>
          <div className="field">
            <label htmlFor={`gs-${key}`}>Put it under</label>
            <select id={`gs-${key}`} value={section} onChange={(e) => setSection(e.target.value)}>
              {g.headings.map((h) => (
                <option key={h}>{h}</option>
              ))}
            </select>
          </div>
          <div className="buttons">
            <button type="button" disabled={act.busy || !text.trim()} onClick={confirm}>
              Save it
            </button>
            <button type="button" className="quiet" disabled={act.busy} onClick={() => setOpen(false)}>
              Cancel
            </button>
          </div>
        </div>
      ) : (
        <div className="buttons">
          <button type="button" disabled={act.busy} onClick={() => setOpen(true)}>
            That's right…
          </button>
          <button type="button" className="secondary" disabled={act.busy} onClick={reject}>
            Not right, remove it
          </button>
        </div>
      )}
      <ErrorBox error={act.error} />
    </li>
  );
}

export function Guesses({ who, guesses, onChange }: { who: Who; guesses: Guess[]; onChange: () => void }) {
  const [message, setMessage] = useState<string>();
  if (!guesses.length && !message) return null;
  return (
    <section className="card guesses" aria-labelledby="guesses-h">
      <h2 id="guesses-h">{guesses.length ? `Guesses to confirm (${guesses.length})` : "Guesses to confirm"}</h2>
      {message && <Notice kind="success">{message}</Notice>}
      {guesses.length ? (
        <>
          <p className="small">Things your CV suggests but doesn't say. They aren't used anywhere until you confirm them.</p>
          <ul className="guess-list">
            {guesses.map((g) => (
              <GuessItem
                key={`${g.file}:${g.id}:${g.hash}`}
                who={who}
                g={g}
                onDone={(m) => {
                  setMessage(m);
                  onChange();
                }}
              />
            ))}
          </ul>
        </>
      ) : (
        <p>All done: nothing left to confirm.</p>
      )}
    </section>
  );
}
