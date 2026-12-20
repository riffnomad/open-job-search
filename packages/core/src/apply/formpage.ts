/**
 * An application form read from its page's HTML, by code, with no AI: each
 * control with the question it answers, whether it's required and the answers
 * it offers. Written for forms in general, not for one site.
 *
 * Many sites build their form with JavaScript, so the page as sent has none to
 * read: that comes back as undefined, and form.ts has a browser on this
 * computer load the page (browser.ts) and reads what it built.
 */
import { decodeEntities } from "../jobs/html.ts";
import type { FormQuestion, QuestionType } from "./form.ts";

interface Node {
  tag: string;
  attrs: Record<string, string>;
  children: (Node | string)[];
  parent?: Node;
}

const VOID = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track", "wbr"]);
/** Tags whose content isn't the page's words. */
const RAW = /<(script|style|svg|noscript)\b[\s\S]*?<\/\1\s*>|<!--[\s\S]*?-->/gi;

function parse(html: string): Node {
  const root: Node = { tag: "#root", attrs: {}, children: [] };
  let at = root;
  const src = html.replace(RAW, " ");
  const tagRe = /<(\/?)([a-z][a-z0-9-]*)((?:[^>"']|"[^"]*"|'[^']*')*)>/gi;
  let last = 0;
  const text = (s: string) => {
    if (s.trim()) at.children.push(decodeEntities(s));
  };
  for (let m = tagRe.exec(src); m; m = tagRe.exec(src)) {
    text(src.slice(last, m.index));
    last = tagRe.lastIndex;
    const tag = m[2]!.toLowerCase();
    if (m[1]) {
      // Close the nearest one that's open; a stray closing tag changes nothing.
      let n: Node | undefined = at;
      while (n && n.tag !== tag) n = n.parent;
      if (n?.parent) at = n.parent;
      continue;
    }
    // An option or list item left open ends where the next begins.
    if (tag === "option" && at.tag === "option") at = at.parent!;
    const attrs: Record<string, string> = {};
    for (const a of m[3]!.matchAll(/([^\s=/"'>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g)) attrs[a[1]!.toLowerCase()] = decodeEntities(a[2] ?? a[3] ?? a[4] ?? "");
    const node: Node = { tag, attrs, children: [], parent: at };
    at.children.push(node);
    if (!VOID.has(tag)) at = node;
  }
  text(src.slice(last));
  return root;
}

const CONTROLS = new Set(["input", "textarea", "select"]);

function* walk(n: Node): Generator<Node> {
  for (const c of n.children) {
    if (typeof c === "string") continue;
    yield c;
    yield* walk(c);
  }
}

/** A node's own words, without what's inside controls, buttons, alerts and pop-ups. */
function words(n: Node | string, skip?: (n: Node) => boolean): string {
  if (typeof n === "string") return n;
  if (CONTROLS.has(n.tag) || n.tag === "button" || n.tag === "dialog" || n.attrs.role === "alert" || "hidden" in n.attrs || skip?.(n)) return "";
  return n.children.map((c) => words(c, skip)).join(" ");
}

const STAR = /[*✱＊]/;
/** "Email ✱" or "Email * Required" as a label, and whether it says it's required. */
function tidyLabel(s: string): { label: string; required: boolean } {
  const one = s.replace(/\s+/g, " ").trim();
  const required = STAR.test(one) || /\(required\)\s*$|^required\.\s/i.test(one);
  const label = one
    .replace(/\s*[*✱＊]+\s*(required)?/gi, " ")
    .replace(/\s*\((required|optional)\)\s*$/i, "")
    .replace(/^\s*required\.\s+/i, "")
    .replace(/(?<=\S)\s+choose (a )?files?$/i, "")
    .replace(/\s+/g, " ")
    .trim();
  return { label, required };
}

const ancestors = (n: Node): Node[] => {
  const out: Node[] = [];
  for (let p = n.parent; p; p = p.parent) out.push(p);
  return out;
};

const isChoice = (n: Node) => n.tag === "input" && (n.attrs.type === "radio" || n.attrs.type === "checkbox");

const isControl = (n: Node) => CONTROLS.has(n.tag) && n.attrs.type !== "hidden";
/** A star drawn by the page's styles isn't in a label's words: its class says it. */
const marked = (label: Node | undefined) => /(^|[\s_-])required([\s_-]|$)/i.test(label?.attrs.class ?? "");

/**
 * The words just before a control (or group of them) in the closest ancestor
 * that has any, looking no further out than the first that holds another
 * question: words beyond it are the page's, not this question's.
 */
function wordsBefore(members: Node[], stop: Node): { text: string; required: boolean } {
  const inside = new Set(members);
  const holds = (n: Node): boolean => inside.has(n) || n.children.some((c) => typeof c !== "string" && holds(c));
  for (const a of ancestors(members[0]!)) {
    if (members.every((m) => ancestors(m).includes(a))) {
      const legend = a.tag === "fieldset" ? a.children.find((c): c is Node => typeof c !== "string" && c.tag === "legend") : undefined;
      if (legend) return { text: words(legend), required: marked(legend) };
      const before: string[] = [];
      let label: Node | undefined;
      for (const c of a.children) {
        if (typeof c !== "string" && holds(c)) break;
        // Another question's controls in between: words before them are that question's.
        if (typeof c !== "string" && [...walk(c), c].some(isControl)) {
          before.length = 0;
          label = undefined;
        } else {
          before.push(words(c));
          // A label and then a hint: the label is the question.
          if (typeof c !== "string" && c.tag === "label") label = c;
        }
      }
      const t = (label && words(label).trim()) || before.join(" ").trim();
      if (t) return { text: t, required: marked(label) };
      if ([...walk(a)].some((x) => isControl(x) && !inside.has(x))) break;
    }
    if (a === stop) break;
  }
  return { text: "", required: false };
}

const MAX_LABEL = 600;

function readControls(form: Node, root: Node): FormQuestion[] {
  const labelsFor = new Map<string, Node>();
  const byId = new Map<string, Node>();
  for (const n of walk(root)) {
    if (n.attrs.id) byId.set(n.attrs.id, n);
    if (n.tag === "label" && n.attrs.for && !labelsFor.has(n.attrs.for)) labelsFor.set(n.attrs.for, n);
  }
  // By id, or by name: some forms' labels point at the field's name.
  const labelFor = (n: Node) => labelsFor.get(n.attrs.id ?? "") ?? labelsFor.get(n.attrs.name ?? "");
  const labelled = (n: Node): string => {
    const own = labelFor(n);
    if (own && words(own).trim()) return words(own);
    const wrap = ancestors(n).find((a) => a.tag === "label");
    if (wrap) {
      // "Attach CV" and upload messages sit in the same label: the first block of words is the question.
      const first = wrap.children.map((c) => words(c, (x) => x.tag === "a").trim()).find(Boolean);
      if (first) return first;
    }
    const by = n.attrs["aria-labelledby"]?.split(/\s+/).map((id) => byId.get(id)).filter((x) => x !== undefined).map((x) => words(x)).join(" ");
    return by?.trim() || n.attrs["aria-label"] || "";
  };

  const controls = [...walk(form)].filter((n) => CONTROLS.has(n.tag) && !["hidden", "submit", "button", "image", "reset", "search"].includes(n.attrs.type ?? "") && !/captcha/i.test(`${n.attrs.name ?? ""} ${n.attrs.id ?? ""}`));
  // Which boxes belong to one question: those with the same name...
  const named = new Map<string, Node[]>();
  for (const n of controls) if (isChoice(n) && n.attrs.name) named.set(n.attrs.name, [...(named.get(n.attrs.name) ?? []), n]);
  const groupOf = new Map<Node, Node[]>();
  for (const g of named.values()) for (const n of g) groupOf.set(n, g);
  // ...or, for "tick all that apply" where every box has its own name, those a fieldset holds under one question.
  for (const f of [...walk(form)].filter((n) => n.tag === "fieldset")) {
    const boxes = [...walk(f)].filter(isControl);
    const own = new Set(boxes.map((n) => n.attrs.name));
    if (boxes.length > 1 && own.size === boxes.length && boxes.every((n) => n.attrs.type === "checkbox" && n.attrs.name) && wordsBefore(boxes, f).text.trim()) for (const n of boxes) groupOf.set(n, boxes);
  }

  const out: FormQuestion[] = [];
  const seen = new Set<string>();
  const add = (raw: string, q: Omit<FormQuestion, "label" | "id">, required: boolean) => {
    const t = tidyLabel(raw);
    // "Autofill from resume" is a shortcut, not a question.
    if (!t.label || t.label.length > MAX_LABEL || /^autofill\b/i.test(t.label)) return;
    const key = t.label.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    out.push({ id: `q${out.length + 1}`, label: t.label, ...q, ...(required || t.required ? { required: true } : {}) });
  };
  const done = new Set<Node>();

  for (const n of controls) {
    const name = n.attrs.name ?? "";
    const must = "required" in n.attrs || n.attrs["aria-required"] === "true" || marked(labelFor(n));
    if (isChoice(n)) {
      const members = groupOf.get(n);
      if (!members || done.has(n)) continue;
      for (const m of members) done.add(m);
      const options = members.map((m) => tidyLabel(labelled(m) || m.attrs.value || "").label).filter(Boolean);
      const required = members.some((m) => "required" in m.attrs || m.attrs["aria-required"] === "true");
      const buttons = members.length === 1 && n.parent ? n.parent.children.filter((c): c is Node => typeof c !== "string" && c.tag === "button" && "aria-pressed" in c.attrs) : [];
      if (buttons.length > 1) {
        // Yes and No as buttons, with a hidden box behind them.
        add(labelled(n), { type: "choice", options: buttons.map((b) => b.children.map((c) => words(c)).join(" ").trim()).filter(Boolean) }, must);
      } else if (members.length === 1 && n.attrs.type === "checkbox") {
        // One box to tick: its own label is the question ("I agree to…").
        add(labelled(n), { type: "tick" }, required);
      } else {
        const q = wordsBefore(members, form);
        add(q.text, { type: n.attrs.type === "radio" ? "choice" : "choices", options }, required || q.required);
      }
      continue;
    }
    // "Other, please say" boxes share their group's name.
    if (named.has(name)) continue;
    const own = labelled(n);
    const before = own ? { text: "", required: false } : wordsBefore([n], form);
    const label = own || before.text || n.attrs.placeholder || "";
    if (n.tag === "select") {
      const options = [...walk(n)].filter((o) => o.tag === "option" && o.attrs.value !== "").map((o) => words(o).replace(/\s+/g, " ").trim()).filter(Boolean);
      add(label, { type: "multiple" in n.attrs ? "choices" : "choice", options }, must || before.required);
      continue;
    }
    const upload = n.attrs.type === "file" || /(resume|cv|file|letter)\w*(_remote_url|_url\])/i.test(name);
    const type: QuestionType = upload ? "file" : n.tag === "textarea" ? "long" : "text";
    const limit = Number.parseInt(n.attrs.maxlength ?? "", 10);
    add(label, { type, ...(type === "long" && limit > 0 ? { limit } : {}) }, must || before.required);
  }
  return out;
}

export interface PageForm {
  questions: FormQuestion[];
  /** False when the page says there are more steps after this one. */
  whole: boolean;
}

/** True for a form that asks who's applying: an email with a name, or a file to attach. */
const isApplication = (form: Node, qs: FormQuestion[]): boolean => {
  const controls = [...walk(form)].filter((n) => n.tag === "input");
  if (controls.some((n) => n.attrs.type === "password")) return false;
  const email = controls.some((n) => n.attrs.type === "email") || qs.some((q) => /e-?mail/i.test(q.label));
  return qs.length >= 3 && (qs.some((q) => q.type === "file") || (email && qs.some((q) => /\bname\b/i.test(q.label))));
};

/** The application form on a page, or undefined when the page's HTML has none. */
export function formFromHtml(html: string): PageForm | undefined {
  const root = parse(html);
  const forms = [...walk(root)].filter((n) => n.tag === "form");
  const read = forms.map((f) => ({ form: f, questions: readControls(f, root) })).filter((x) => isApplication(x.form, x.questions));
  let best = read.sort((a, b) => b.questions.length - a.questions.length)[0];
  if (!best) {
    // Forms built by JavaScript often have no <form> around them: the whole page, held to the same test.
    const questions = readControls(root, root);
    if (!isApplication(root, questions)) return undefined;
    best = { form: root, questions };
  }
  const text = words(best.form);
  const step = /\b(?:step|page)\s+(\d+)\s+(?:of|\/)\s+(\d+)\b/i.exec(text);
  const next = [...walk(best.form)].some((n) => n.tag === "button" && /^\s*(next|continue|save and continue)\b/i.test(n.children.map((c) => words(c)).join(" ")));
  return { questions: best.questions, whole: !(step && Number(step[1]) < Number(step[2])) && !next };
}

/** A page's link to its own application form, on the same site ("Apply for this job"). */
export function applyLink(html: string, pageUrl: string): string | undefined {
  const here = new URL(pageUrl);
  for (const n of walk(parse(html))) {
    if (n.tag !== "a" || !n.attrs.href) continue;
    let url: URL;
    try {
      url = new URL(n.attrs.href, here);
    } catch {
      continue;
    }
    if (url.host !== here.host || url.protocol !== here.protocol) continue;
    if (url.href.split("#")[0] === here.href.split("#")[0]) continue;
    // The link's whole text: some put a button inside it.
    const t = n.children.map((c) => (typeof c === "string" ? c : c.children.map((x) => words(x)).join(" "))).join(" ").replace(/\s+/g, " ").trim();
    if (/^(apply|apply now|apply here|apply online|start application)\b/i.test(t) && t.length < 60) return url.href;
  }
  return undefined;
}
