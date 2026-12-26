/**
 * One change to the profile, said to the person: what it's about by name (not
 * its file), what happened in plain words, and the lines that came or went
 * without the file's own marks (tags, dashes, front matter).
 */
import { type HistoryEntry, PROFILE_FILE, type ProfileEntry, USUAL_PREFERENCES_FILE } from "@ojs/core";

export interface ChangeView {
  n: number;
  when: string;
  file: string;
  /** "Northgate Distribution", "Your details". */
  about: string;
  /** "From a conversation", "Read from cv.pdf". */
  did: string;
  created: boolean;
  deleted: boolean;
  /** The change this one undid. */
  undid?: number;
  lines: { op: "+" | "-"; text: string }[];
}

/** An entry's employer or field, as its own front matter gives it. */
const NAMED = /^(?:employer|field): *(.+)$/;
const unquote = (s: string) => s.trim().replace(/^(["'])(.*)\1$/, "$2");

/** What each file is called: from the profile now, else from the last change that shows its name (it's been removed since). */
export function namesOf(all: HistoryEntry[], entries: ProfileEntry[]): (file: string) => string {
  const names = new Map<string, string>([
    [PROFILE_FILE, "Your details"],
    [USUAL_PREFERENCES_FILE, "What you usually want"],
  ]);
  for (const e of all)
    if (/^(roles|past-lives)\//.test(e.file))
      for (const l of e.hunks.flatMap((h) => h.lines)) {
        const m = NAMED.exec(l.text);
        if (m) names.set(e.file, unquote(m[1]!));
      }
  for (const e of entries) names.set(e.file, e.kind === "role" ? e.doc.frontMatter.employer : e.doc.frontMatter.field);
  // Nothing says: its file's name, without the date and dashes.
  return (file) => names.get(file) ?? (file.replace(/^.*\//, "").replace(/\.\w+$/, "").replace(/^\d{4}(-\d{2})?-/, "").replace(/-/g, " ") || file);
}

const DID: Record<string, string> = {
  create: "Started",
  dig: "From a conversation",
  correct: "Corrected",
  edit: "Edited",
  remove: "Removed",
  "add an earlier job": "An earlier job added",
  "confirm a guess": "A guess confirmed",
  "reject a guess": "A guess turned down",
  "add (you)": "Added in your words",
  "add (cv)": "Added from your CV",
  "add (linkedin)": "Added from LinkedIn",
  "add (inferred)": "A guess added",
};

function didOf(action: string): string {
  const a = action.replace(/ \(web\)$/, "");
  const undo = /^undo #(\d+)$/.exec(a);
  if (undo) return `Undid change #${undo[1]}`;
  if (a.startsWith("import ")) return `Read from ${a.slice("import ".length)}`;
  if (a.startsWith("prefs: ")) return "What you want, changed";
  const move = /^move (?:from|to) (roles|past-lives)\//.exec(a);
  if (move) return a.startsWith("move to past-lives") || a.startsWith("move from roles") ? "Moved to your past lives" : "Moved to your jobs";
  return DID[a] ?? a.charAt(0).toUpperCase() + a.slice(1);
}

const TAG = /\s*\[(cv|linkedin|you|dig|inferred)\b[^\]]*\]\s*$/;

/** A line as it's read, or undefined when it's only the file's own structure. */
function plain(raw: string, yaml: boolean): string | undefined {
  const t = raw.trim();
  if (!t || t === "---" || t.startsWith("#")) return undefined;
  const tag = TAG.exec(t);
  if (tag) return `${tag[1] === "inferred" ? "A guess: " : ""}${t.slice(0, tag.index).replace(/^- /, "")}`;
  const item = yaml ? t.replace(/^- /, "").replace(/\s+#.*$/, "") : t.replace(/^- /, "");
  const field = /^([a-z][A-Za-z]*):(?: +(.*))?$/.exec(item);
  if (!field) return item === "-" ? undefined : unquote(item);
  const value = unquote(field[2] ?? "");
  if (!value || value === "[]" || value === "{}") return undefined;
  const key = field[1]!.replace(/([A-Z])/g, (c) => ` ${c.toLowerCase()}`);
  return `${key.charAt(0).toUpperCase()}${key.slice(1)}: ${value}`;
}

export function changeView(e: HistoryEntry, nameOf: (file: string) => string): ChangeView {
  const undo = /^undo #(\d+)$/.exec(e.action);
  const lines = e.hunks.flatMap((h) =>
    h.lines.flatMap((l) => {
      const text = l.op === " " ? undefined : plain(l.text, e.file.endsWith(".yaml"));
      return text === undefined ? [] : [{ op: l.op as "+" | "-", text }];
    }),
  );
  // The same words both ways: only where they came from changed, or where they are.
  const came = new Set(lines.filter((l) => l.op === "+").map((l) => l.text));
  return {
    n: e.n,
    when: e.when,
    file: e.file,
    about: nameOf(e.file),
    did: didOf(e.action),
    created: e.created,
    deleted: e.deleted,
    ...(undo ? { undid: Number(undo[1]) } : {}),
    lines: lines.filter((l) => l.op === "+" || !came.has(l.text)),
  };
}
