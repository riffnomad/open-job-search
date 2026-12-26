/** Shared pieces: messages, labels, a running task, a diff, a dialog to confirm. */
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Dialog, Heading, Modal, ModalOverlay } from "react-aria-components";
import { ApiError, get, post, type Hunk, type Task } from "./api.ts";

/** The page's heading; it takes focus when the page changes, so screen readers hear where they are. */
export function Title({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    ref.current?.focus();
  }, []);
  return (
    <h1 ref={ref} tabIndex={-1}>
      {children}
    </h1>
  );
}

export function ErrorBox({ error }: { error: unknown }) {
  if (!error) return null;
  const message = error instanceof Error ? error.message : String(error);
  return (
    <div className="notice error" role="alert">
      <p>{message}</p>
    </div>
  );
}

export function Notice({ children, kind = "info" }: { children: ReactNode; kind?: "info" | "success" | "warning" }) {
  return (
    <div className={`notice ${kind}`} role={kind === "success" ? "status" : undefined}>
      {children}
    </div>
  );
}

export function Loading() {
  return <p className="muted">Loading…</p>;
}

/** Loads something, with its error, and a way to load it again. */
export function useLoad<T>(load: () => Promise<T>, deps: unknown[]): { data?: T; error?: unknown; reload: () => void } {
  const [state, setState] = useState<{ data?: T; error?: unknown }>({});
  const [n, setN] = useState(0);
  useEffect(() => {
    let live = true;
    load().then(
      (data) => live && setState({ data }),
      (error) => live && setState({ error }),
    );
    return () => {
      live = false;
    };
  }, [...deps, n]);
  return { ...state, reload: () => setN((x) => x + 1) };
}

/** A label. Each kind is a pair of theme tokens; the dot and the words carry the meaning, not the colour. */
export type TagKind = "neutral" | "info" | "good" | "caution";
export function Tag({ children, kind = "neutral" }: { children: ReactNode; kind?: TagKind }) {
  return <strong className={`tag ${kind}`}>{children}</strong>;
}

export const plural = (n: number, word: string) => `${n.toLocaleString("en-GB")} ${word}${n === 1 ? "" : "s"}`;

export function usageLine(t: Pick<Task, "inputTokens" | "outputTokens" | "costUsd">): string | undefined {
  const tokens = t.inputTokens + t.outputTokens;
  if (!tokens && t.costUsd === undefined) return undefined;
  const cost = t.costUsd !== undefined ? `, about $${t.costUsd.toFixed(2)} (an estimate from your AI provider)` : "";
  return `Used ${plural(tokens, "token")}${cost}.`;
}

/**
 * Follows a task as it runs: what it's doing, how much the AI has written,
 * and Stop. A reload picks up where it was (the stream replays). Progress is
 * announced without moving focus, and there's no time limit.
 */
export function TaskView({
  id,
  onEnd,
  hint,
  since,
  now,
  onItem,
  children,
}: {
  id: string;
  onEnd: (task: Task) => void;
  /** Shown once it's been a while, so a long wait doesn't look stuck. */
  hint?: string;
  /** When it started, for one picked up part way through. */
  since?: string;
  /** Where it's got to, instead of its last step. */
  now?: string;
  /** Each piece of the work as it starts or is done. */
  onItem?: (item: unknown) => void;
  /** What's done so far. */
  children?: ReactNode;
}) {
  const [steps, setSteps] = useState<string[]>([]);
  const [started] = useState(() => (since ? Date.parse(since) : Date.now()));
  const [seconds, setSeconds] = useState(0);
  const [chars, setChars] = useState(0);
  const [stopping, setStopping] = useState(false);
  const [error, setError] = useState<unknown>();
  const ended = useRef(false);

  useEffect(() => {
    const es = new EventSource(`/api/tasks/${id}/events`);
    es.addEventListener("step", (e) => setSteps((s) => [...s, JSON.parse((e as MessageEvent).data) as string]));
    es.addEventListener("text", (e) => setChars((c) => c + (JSON.parse((e as MessageEvent).data) as string).length));
    es.addEventListener("item", (e) => onItem?.(JSON.parse((e as MessageEvent).data)));
    es.addEventListener("end", () => {
      es.close();
      if (ended.current) return;
      ended.current = true;
      get<{ task: Task }>(`/api/tasks/${id}`).then((r) => onEnd(r.task), setError);
    });
    const tick = setInterval(() => setSeconds(Math.max(0, Math.round((Date.now() - started) / 1000))), 1000);
    return () => {
      es.close();
      clearInterval(tick);
    };
  }, [id]);

  const stop = () => {
    setStopping(true);
    post(`/api/tasks/${id}/stop`, {}).catch(setError);
  };

  return (
    <section className="task" aria-busy="true">
      <ul className="steps">
        {(now ? steps : steps.slice(0, -1)).map((s, i) => (
          <li key={i}>{s}</li>
        ))}
      </ul>
      <p aria-live="polite">
        <span className="pulse" aria-hidden="true" />
        {now ?? steps.at(-1) ?? "Starting…"}
      </p>
      {seconds >= 3 && (
        <p className="small">
          {seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${seconds % 60}s`} so far.{seconds >= 8 && hint ? ` ${hint}` : ""}
        </p>
      )}
      {chars > 0 && <p className="small">The AI has written {plural(chars, "character")} so far.</p>}
      {children}
      <ErrorBox error={error} />
      <div className="actions">
        <button type="button" className="secondary" onClick={stop} disabled={stopping}>
          {stopping ? "Stopping…" : "Stop"}
        </button>
      </div>
    </section>
  );
}

/** Lines added and removed, as text. */
export function Diff({ hunks }: { hunks: Hunk[] }) {
  if (!hunks.length) return <p>No changes.</p>;
  return (
    <div className="diff">
      {hunks.map((h, i) => (
        <div key={i} className="hunk">
          {/^#{2,3} /.test(h.heading ?? "") && <p className="small">Under “{h.heading!.replace(/^#+ /, "")}”</p>}
          <pre>
            {h.lines.map((l, j) => (
              <span key={j} className={l.op === "+" ? "add" : l.op === "-" ? "del" : "ctx"}>
                <span className="visually-hidden">{l.op === "+" ? "Added: " : l.op === "-" ? "Removed: " : ""}</span>
                {`${l.op} ${l.text}\n`}
              </span>
            ))}
          </pre>
        </div>
      ))}
    </div>
  );
}

/**
 * Asks before something that goes back or undoes. Focus moves into it and
 * returns when it closes; Escape or Cancel closes it without doing anything.
 */
export function Confirm({
  open,
  title,
  children,
  confirm,
  busy,
  error,
  onConfirm,
  onCancel,
}: {
  open: boolean;
  title: string;
  children: ReactNode;
  confirm: string;
  busy?: boolean;
  error?: unknown;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  return (
    <ModalOverlay className="overlay" isOpen={open} isDismissable onOpenChange={(o) => !o && onCancel()}>
      <Modal>
        <Dialog className="dialog" role="alertdialog">
          <Heading slot="title">{title}</Heading>
          {children}
          <ErrorBox error={error} />
          <div className="actions">
            <button type="button" className="danger" disabled={busy} onClick={onConfirm}>
              {confirm}
            </button>
            <button type="button" className="secondary" onClick={onCancel} autoFocus>
              Cancel
            </button>
          </div>
        </Dialog>
      </Modal>
    </ModalOverlay>
  );
}

/** Runs an action, keeping its error and whether it's busy. */
export function useAction(): { busy: boolean; error: unknown; run: <T>(f: () => Promise<T>) => Promise<T | undefined>; clear: () => void } {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>();
  return {
    busy,
    error,
    clear: () => setError(undefined),
    run: async (f) => {
      setBusy(true);
      setError(undefined);
      try {
        return await f();
      } catch (e) {
        setError(e);
        return undefined;
      } finally {
        setBusy(false);
      }
    },
  };
}

export const isStale = (e: unknown) => e instanceof ApiError && e.status === 409;
