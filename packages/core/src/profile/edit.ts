/**
 * Changing the profile from a form, so no one has to edit YAML or Markdown
 * by hand. A form sends the values it shows; these work out the new text of
 * the file, changing only what changed:
 * - YAML is edited in place, so comments, blank lines and fields the form
 *   doesn't know about are kept;
 * - a role's lines are changed one by one, so prose, `### ` headings and
 *   lines no one touched stay byte for byte. A line the person rewrote or
 *   added becomes theirs (`[you]`); one they only moved keeps its source.
 *
 * Nothing here writes: the caller shows the diff, then saves through
 * writeProfileText (history, undo, the stale check).
 */
import { isMap, isScalar, isSeq, parseDocument, visit, type Document } from "yaml";
import { z } from "zod";
import { parseProfileYaml } from "./load.ts";
import {
  appendBullets,
  bulletLine,
  bulletSpans,
  PAST_LIFE_SECTIONS,
  PastLifeFrontMatter,
  parseProfileFile,
  renderProfileFile,
  ROLE_SECTIONS,
  RoleFrontMatter,
  sectionBullets,
  splitGuess,
  type FileKind,
  type ProfileFile,
  type Source,
} from "./role-file.ts";
import { ProfileData } from "./schema.ts";
import { PROFILE_YAML_TEMPLATE } from "./store.ts";

/** A field the form got wrong, by its path ("basics.email", "positions.0.start"), in words the page can show beside it. */
export interface FieldError {
  path: string;
  message: string;
}

export class FormError extends Error {
  override name = "FormError";
  constructor(readonly errors: FieldError[]) {
    super(errors.length === 1 ? `Check this: ${errors[0]!.message}` : `Check these ${errors.length} things, marked on the form.`);
  }
}

/** Trimmed, with empty strings, empty rows and empty objects left out: a blank field means "not given". */
export function cleanForm(value: unknown): unknown {
  if (typeof value === "string") {
    const t = value.trim();
    return t === "" ? undefined : t;
  }
  if (Array.isArray(value)) return value.map(cleanForm).filter((v) => v !== undefined);
  if (value && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .map(([k, v]) => [k, cleanForm(v)] as const)
      .filter(([, v]) => v !== undefined);
    // A row of nothing but blanks (and switches) is no row.
    if (!entries.some(([, v]) => typeof v !== "boolean")) return undefined;
    return Object.fromEntries(entries);
  }
  return value;
}

function fieldErrors(error: z.ZodError): FieldError[] {
  return error.issues.map((i) => ({ path: i.path.join("."), message: friendly(i) }));
}

function friendly(i: z.core.$ZodIssue): string {
  const last = i.path.at(-1);
  if (i.code === "invalid_type" && i.input === undefined) return "This is needed.";
  if (i.code === "too_small" && i.origin === "string") return "This is needed.";
  if (i.code === "invalid_format" && i.format === "email") return "That doesn't look like an email address.";
  if (i.code === "invalid_format" && i.format === "url") return "Give the whole address, starting https://";
  if (i.code === "invalid_value") return "Pick one of the choices.";
  if (typeof last === "string" && /^(start|end|expires|until|date)$/.test(last)) return "Write the year, or year and month: 2021 or 2021-03.";
  return i.message;
}

const isObject = (v: unknown): v is Record<string, unknown> => Boolean(v) && typeof v === "object" && !Array.isArray(v);
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/**
 * Change a YAML document from `before` to `after`, touching only what
 * differs. `clear` says what a field that was emptied becomes: an empty
 * `field:` (kept, with its comment) or gone.
 */
export function editYaml(text: string, before: unknown, after: unknown, clear: "null" | "delete"): string {
  if (same(before, after)) return text;
  const doc = parseDocument(text);
  // A comment that runs on past an empty last field is the file's closing
  // note: keep it at the end of the file, where it was written.
  visit(doc, { Scalar: (_, node) => keepTrailingComment(doc, node, true) });
  apply(doc, [], before, after, clear);
  // An empty field is written as `field:`, as the template has it.
  return restoreSpacing(text, doc.toString({ nullStr: "" }));
}

/**
 * The YAML writer puts one space before a comment; people line comments up.
 * A line that differs from one in the old text only by that spacing is put
 * back as it was, so the diff shows only what really changed.
 */
function restoreSpacing(before: string, after: string): string {
  const squash = (l: string) => l.replace(/\s+#/, " #").trimEnd();
  const old = new Map<string, string[]>();
  for (const line of before.split("\n")) {
    const k = squash(line);
    if (k !== line) old.set(k, [...(old.get(k) ?? []), line]);
  }
  return after
    .split("\n")
    .map((line) => old.get(squash(line))?.shift() ?? line)
    .join("\n");
}

function apply(doc: Document, path: string[], before: unknown, after: unknown, clear: "null" | "delete"): void {
  if (same(before, after)) return;
  if (isObject(before) && isObject(after) && (path.length === 0 || isMap(doc.getIn(path, true)))) {
    for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) apply(doc, [...path, key], before[key], after[key], clear);
    return;
  }
  const node = doc.getIn(path, true);
  if (after === undefined) {
    if (node === undefined) return;
    if (clear === "delete") doc.deleteIn(path);
    else setScalar(doc, path, node, null);
    return;
  }
  if (!isObject(after) && !Array.isArray(after)) {
    setScalar(doc, path, node, after);
    return;
  }
  // A list or a group: written afresh. An example in a comment on the empty
  // placeholder (`links: []  # - { label: ... }`) has done its job.
  keepTrailingComment(doc, node);
  doc.setIn(path, doc.createNode(after));
}

function setScalar(doc: Document, path: string[], node: unknown, value: unknown): void {
  if (isScalar(node)) {
    // In place, so its comment stays beside it.
    keepTrailingComment(doc, node, true);
    node.value = value;
    return;
  }
  keepTrailingComment(doc, node);
  doc.setIn(path, value);
}

/**
 * The last field's comment also holds the comment at the end of the file
 * ("# What you're looking for ... lives in each search"). Keep that part
 * at the end of the file, and the first line beside the field if asked.
 */
function keepTrailingComment(doc: Document, node: unknown, keepFirst = false): void {
  if (!(isScalar(node) || isSeq(node) || isMap(node)) || !node.comment) return;
  const [first, ...rest] = node.comment.split("\n");
  const tail = rest.join("\n").replace(/^\n+/, "");
  node.comment = keepFirst ? first : null;
  if (!tail) return;
  const next = nextKey(doc, node);
  if (next) {
    next.commentBefore = [tail, next.commentBefore].filter(Boolean).join("\n");
    next.spaceBefore = true;
  } else doc.comment = [tail, doc.comment].filter(Boolean).join("\n");
}

type Ranged = { range?: [number, number, number] | null; commentBefore?: string | null; spaceBefore?: boolean };

/** The first field after this node, which a comment running on past it belongs above; none at the end of the file. */
function nextKey(doc: Document, node: Ranged): Ranged | undefined {
  const at = node.range?.[0];
  if (at === undefined) return undefined;
  let best: Ranged | undefined;
  visit(doc, {
    Pair: (_, pair) => {
      const k = pair.key as Ranged | null;
      if (k?.range && k.range[0] > at && (!best || k.range[0] < best.range![0])) best = k;
    },
  });
  return best;
}

/**
 * profile.yaml with the values a form sent (basics, languages, education,
 * certifications, gaps, eligibility). Throws FormError naming each field
 * that's wrong. A missing file starts from the template.
 */
export function profileYamlFromForm(text: string | null, input: unknown): string {
  const base = text ?? PROFILE_YAML_TEMPLATE;
  const before = parseProfileYaml(base);
  const cleaned = cleanForm(input);
  const result = ProfileData.safeParse({ ...(isObject(cleaned) ? cleaned : {}), version: before.version });
  if (!result.success) throw new FormError(fieldErrors(result.error));
  const out = editYaml(base, before, result.data, "null");
  parseProfileYaml(out);
  return out;
}

const ROLE_FIELDS = ["employer", "positions", "location", "type", "industry", "skills"] as const;
const PAST_LIFE_FIELDS = ["field", "roles", "skills"] as const;

/** One line of a role or past life as the form sends it back. `id` says which line it was ("section:index"); a new line has none. */
export interface FormLine {
  id?: string;
  section: string;
  text: string;
  /** A guess the person says is right: it becomes theirs. */
  confirm?: boolean;
}

/** The headings a file's lines can go under: the usual ones, then any the person added. */
export function headingsFor(doc: ProfileFile<unknown>): string[] {
  const usual: readonly string[] = doc.kind === "role" ? ROLE_SECTIONS : PAST_LIFE_SECTIONS;
  const extra = doc.sections.map((s) => s.heading).filter((h) => !usual.some((u) => u.toLowerCase() === h.trim().toLowerCase()));
  return [...usual, ...extra];
}

/**
 * A role or past-life file with a form's changes: its details (the front
 * matter) and, when sent, every line (the full list: a line left out is
 * removed). Throws FormError for details that are wrong.
 */
export function entryFromForm(kind: FileKind, text: string, input: { details?: unknown; lines?: FormLine[] }, file?: string): string {
  let doc = parseProfileFile(kind as "role", text, file) as ProfileFile<unknown>;

  if (input.details !== undefined) {
    const before = doc.frontMatter as Record<string, unknown>;
    const cleaned = cleanForm(input.details);
    const given = isObject(cleaned) ? cleaned : {};
    const fields: readonly string[] = kind === "role" ? ROLE_FIELDS : PAST_LIFE_FIELDS;
    const next: Record<string, unknown> = { ...before };
    for (const f of fields) {
      if (given[f] === undefined) delete next[f];
      else next[f] = given[f];
    }
    const schema = kind === "role" ? RoleFrontMatter : PastLifeFrontMatter;
    const result = schema.safeParse(next);
    if (!result.success) throw new FormError(fieldErrors(result.error));
    const raw = editYaml(doc.frontMatterRaw, schema.parse(before), result.data, "delete");
    doc = { ...doc, frontMatter: result.data, frontMatterRaw: raw.endsWith("\n") ? raw : `${raw}\n` };
  }

  if (input.lines) doc = withLines(doc, input.lines);

  const out = renderProfileFile(doc);
  parseProfileFile(kind as "role", out, file);
  return out;
}

const norm = (t: string) => t.replace(/\s+/g, " ").trim();

/** Headings that hold lines until they're settled: a confirmed guess has to leave them. */
const HOLDING = new Set(["to confirm", "still to ask"]);

/** Where a confirmed guess goes unless the person picks somewhere else. */
export function guessHome(kind: FileKind): string {
  return kind === "role" ? "What I owned" : "What I did";
}

/** The headings a confirmed guess can go under: every one but "To confirm" and "Still to ask". */
export function settledHeadings(doc: ProfileFile<unknown>): string[] {
  return headingsFor(doc).filter((h) => !HOLDING.has(h.trim().toLowerCase()));
}

/**
 * One guess settled: confirmed (in the person's words, under the heading they
 * pick, and theirs from then on) or rejected (removed). Every other line is
 * left exactly as it was.
 */
export function settleGuess(kind: FileKind, text: string, id: string, answer: { confirm: true; text: string; section: string } | { confirm: false }, file?: string): string {
  const doc = parseProfileFile(kind as "role", text, file) as ProfileFile<unknown>;
  const lines: FormLine[] = doc.sections.flatMap((s, si) => sectionBullets(s).map((b, bi) => ({ id: `${si}:${bi}`, section: s.heading, text: b.text, source: b.source.kind })));
  const at = lines.findIndex((l) => l.id === id);
  const found = at >= 0 && (lines[at] as FormLine & { source: string }).source === "inferred";
  if (!found) throw new FormError([{ path: "guess", message: "That guess isn't there any more. Reload the page and try again." }]);
  if (!answer.confirm) lines.splice(at, 1);
  else {
    if (!norm(answer.text)) throw new FormError([{ path: "text", message: "Write the line as it should read." }]);
    lines[at] = { id, section: answer.section, text: answer.text, confirm: true };
  }
  return entryFromForm(kind, text, { lines: lines.map(({ id, section, text, confirm }) => ({ id, section, text, ...(confirm ? { confirm } : {}) })) }, file);
}

function withLines(doc: ProfileFile<unknown>, lines: FormLine[]): ProfileFile<unknown> {
  const headings = headingsFor(doc);
  const byId = new Map<string, FormLine>();
  for (const l of lines) {
    if (typeof l.text !== "string" || typeof l.section !== "string") throw new FormError([{ path: "lines", message: "Each line needs its text and where it goes." }]);
    if (!headings.some((h) => h.toLowerCase() === l.section.trim().toLowerCase())) throw new FormError([{ path: "lines", message: `"${l.section}" isn't one of the headings here.` }]);
    if (l.id !== undefined) {
      if (byId.has(l.id)) throw new FormError([{ path: "lines", message: "The same line was sent twice." }]);
      byId.set(l.id, l);
    }
    if (l.confirm && HOLDING.has(l.section.trim().toLowerCase())) throw new FormError([{ path: "lines", message: `A line you've confirmed can't stay under "${l.section.trim()}": choose where it goes.` }]);
  }

  const appends: { heading: string; text: string; source: Source; position?: string }[] = [];
  const sections = doc.sections.map((section, si) => {
    const spans = bulletSpans(section);
    const out = section.raw.split("\n");
    // From the bottom up, so earlier line numbers still hold.
    for (const [bi, b] of [...spans.entries()].reverse()) {
      const sent = byId.get(`${si}:${bi}`);
      byId.delete(`${si}:${bi}`);
      // Confirmed as it stands: the guess becomes theirs, never the reasoning behind it.
      const asIs = sent?.confirm === true && b.source.kind === "inferred" && norm(sent.text) === norm(b.text);
      const text = sent ? norm(asIs ? splitGuess(b.text).guess : sent.text) : "";
      if (!sent || !text) {
        out.splice(b.start, b.end - b.start);
        continue;
      }
      const rewritten = text !== norm(b.text) || (sent.confirm === true && b.source.kind === "inferred");
      const source: Source = rewritten ? { kind: "you" } : b.source;
      const position = b.position;
      if (sent.section.trim().toLowerCase() !== section.heading.trim().toLowerCase()) {
        out.splice(b.start, b.end - b.start);
        appends.unshift({ heading: sent.section, text, source, ...(position ? { position } : {}) });
      } else if (rewritten) {
        out.splice(b.start, b.end - b.start, bulletLine({ text, source, ...(position ? { position } : {}) }));
      }
    }
    return { ...section, raw: out.join("\n") };
  });
  if (byId.size) throw new FormError([{ path: "lines", message: "Some lines aren't in this file any more. Reload the page and try again." }]);

  let next: ProfileFile<unknown> = { ...doc, sections };
  for (const l of lines.filter((x) => x.id === undefined && norm(x.text))) appends.push({ heading: l.section, text: norm(l.text), source: { kind: "you" } });
  for (const heading of new Set(appends.map((a) => a.heading))) {
    const canonical = headings.find((h) => h.toLowerCase() === heading.trim().toLowerCase())!;
    next = appendBullets(next, canonical, appends.filter((a) => a.heading === heading));
  }
  return next;
}
