/**
 * Screen 5: the profile, one card per role or past life, each file editable.
 * An edit is checked and shown as a diff before it's saved; it's saved only
 * if the file hasn't changed since it was opened (the terminal agent may have
 * written meanwhile), and it's logged in history.md so it can be undone.
 */
import {
  addEarlierJob,
  applyUndo,
  checkProfileText,
  diffLines,
  entries,
  entryFromForm,
  FormError,
  guessHome,
  headingsFor,
  inOrder,
  settledHeadings,
  settleGuess,
  splitGuess,
  parseProfileYaml,
  profileYamlFromForm,
  findGaps,
  listDocuments,
  loadProfile,
  planUndo,
  ProfileError,
  PROFILE_FILE,
  readHistory,
  readTextOrNull,
  sectionBullets,
  StaleEditError,
  textHash,
  UndoError,
  writeProfileText,
  writingSamplesDir,
  type FormLine,
  type HistoryEntry,
  type ProfileEntry,
  type Source,
} from "@ojs/core";
import { join } from "node:path";
import { changeView, namesOf } from "./changes.ts";
import { HttpError, jsonBody, who, whoFromQuery, type Routes, type Who } from "../context.ts";

/** Where a line came from, in plain words. */
function sourceLabel(s: Source): string {
  switch (s.kind) {
    case "cv":
      return "From your CV";
    case "linkedin":
      return "From LinkedIn";
    case "you":
      return "You wrote it";
    case "dig":
      return `You told us (${s.date})`;
    case "inferred":
      return "A guess to confirm";
  }
}

/** profile.yaml's values for the form, or why the form can't open (the file is broken: fix it as text). */
function detailsOrProblem(text: string | null) {
  try {
    return { details: parseProfileYaml(text ?? "") };
  } catch (e) {
    return { problem: (e as Error).message };
  }
}

const loadFor = (w: Who) => loadProfile(w.profileDir, writingSamplesDir(w.env, w.person));

function card(e: ProfileEntry) {
  const { depth, gaps } = findGaps(e.doc);
  if (e.kind === "role") {
    const ps = e.doc.frontMatter.positions;
    const start = ps.map((p) => p.start).sort()[0] ?? "";
    const end = ps.some((p) => !p.end) ? "now" : (ps.map((p) => p.end!).sort().at(-1) ?? "");
    return { file: e.file, kind: e.kind, name: e.doc.frontMatter.employer, titles: inOrder(ps).map((p) => p.title), period: `${start} to ${end}`, depth, gapCount: gaps.length };
  }
  const roles = e.doc.frontMatter.roles;
  return { file: e.file, kind: e.kind, name: e.doc.frontMatter.field, titles: roles.map((r) => r.title), period: roles.map((r) => r.period).filter(Boolean).join(", "), depth, gapCount: gaps.length };
}

/** Every guess in the profile still to confirm, with where it could go once it's confirmed. */
async function guesses(w: Who, all: ProfileEntry[]) {
  const out = [];
  for (const e of all) {
    const text = await readTextOrNull(join(w.profileDir, e.file));
    const hash = textHash(text);
    const name = e.kind === "role" ? e.doc.frontMatter.employer : e.doc.frontMatter.field;
    for (const [si, s] of e.doc.sections.entries())
      for (const [bi, b] of sectionBullets(s).entries())
        if (b.source.kind === "inferred") out.push({ file: e.file, hash, name, id: `${si}:${bi}`, ...splitGuess(b.text), headings: settledHeadings(e.doc), home: guessHome(e.kind) });
  }
  return out;
}

/** What each file is called. A broken file can't stop its own undo: the history's names do then. */
const naming = async (w: Who, all: HistoryEntry[]) => namesOf(all, await loadFor(w).then(entries, () => []));

/** The file a request names, only if it's one of this person's profile files: never any other path. */
async function profileFile(w: Who, file: unknown): Promise<{ rel: string; entry?: ProfileEntry }> {
  if (file === PROFILE_FILE) return { rel: PROFILE_FILE };
  const entry = entries(await loadFor(w)).find((e) => e.file === file);
  if (!entry) throw new HttpError(404, "That isn't one of the files in this profile.");
  return { rel: entry.file, entry };
}

export const profileRoutes: Routes = async (req, url, { env }) => {
  const path = url.pathname;

  if (path === "/api/profile" && req.method === "GET") {
    const w = whoFromQuery(env, url);
    const p = await loadFor(w);
    const docs = await listDocuments(w.documentsDir, w.profileDir);
    return Response.json({
      exists: p.exists,
      basics: p.data.basics,
      noLevel: p.data.languages.filter((l) => !l.level).map((l) => l.language),
      roles: p.roles.map((r) => card({ kind: "role", ...r })),
      pastLives: p.pastLives.map((l) => card({ kind: "past-life", ...l })),
      guesses: await guesses(w, entries(p)),
      writingSamples: p.writingSamples.length,
      documents: docs.map(({ file, status }) => ({ file, status })),
    });
  }

  if (path === "/api/profile/earlier-job" && req.method === "POST") {
    const body = await jsonBody(req);
    const w = who(env, body.person);
    const said = (k: string) => (typeof body[k] === "string" ? (body[k] as string) : "");
    return Response.json(await addEarlierJob({ field: said("field"), title: said("title"), employer: said("employer"), period: said("period") }, w.profileDir), { status: 201 });
  }

  if (path === "/api/profile/file" && req.method === "GET") {
    const w = whoFromQuery(env, url);
    const { rel, entry } = await profileFile(w, url.searchParams.get("file"));
    const text = await readTextOrNull(join(w.profileDir, rel));
    return Response.json({
      file: rel,
      text: text ?? "",
      hash: textHash(text),
      ...(entry
        ? {
            card: card(entry),
            details: entry.doc.frontMatter,
            headings: headingsFor(entry.doc),
            sections: entry.doc.sections.map((s, si) => ({
              heading: s.heading,
              bullets: sectionBullets(s).map((b, bi) => ({
                id: `${si}:${bi}`,
                text: b.text,
                source: b.source.kind,
                sourceLabel: sourceLabel(b.source),
                ...(b.subheading ? { subheading: b.subheading } : {}),
                ...(b.position ? { position: b.position } : {}),
              })),
            })),
            gaps: findGaps(entry.doc).gaps.map((g) => g.message),
          }
        : detailsOrProblem(text)),
    });
  }

  if ((path === "/api/profile/form/check" || path === "/api/profile/form") && req.method === "POST") {
    const body = await jsonBody(req);
    const w = who(env, body.person);
    const { rel, entry } = await profileFile(w, body.file);
    if (typeof body.expectHash !== "string") throw new HttpError(400, "Send the hash of the file you started from.");
    if (body.lines !== undefined && !Array.isArray(body.lines)) throw new HttpError(400, "Send the lines as a list.");
    const current = await readTextOrNull(join(w.profileDir, rel));
    if (textHash(current) !== body.expectHash) throw new StaleEditError(join(w.profileDir, rel), current);
    let text: string;
    try {
      text = entry
        ? entryFromForm(entry.kind, current ?? "", { details: body.details, ...(body.lines ? { lines: body.lines as FormLine[] } : {}) }, rel)
        : profileYamlFromForm(current, body.details ?? {});
    } catch (e) {
      if (e instanceof FormError && path === "/api/profile/form/check") return Response.json({ file: rel, hunks: [], errors: e.errors });
      throw e;
    }
    if (path === "/api/profile/form/check") return Response.json({ file: rel, hunks: diffLines(current ?? "", text) });
    const n = await writeProfileText(w.profileDir, rel, text, "edit (web)", { expectHash: body.expectHash });
    return Response.json({ file: rel, saved: n !== undefined, ...(n !== undefined ? { history: n } : {}), hash: textHash(text) });
  }

  if (path === "/api/profile/guess" && req.method === "POST") {
    const body = await jsonBody(req);
    const w = who(env, body.person);
    const { rel, entry } = await profileFile(w, body.file);
    if (!entry) throw new HttpError(400, "Guesses are only in roles and past lives.");
    if (typeof body.expectHash !== "string" || typeof body.id !== "string") throw new HttpError(400, "Say which guess, and the hash of the file it's in.");
    const current = await readTextOrNull(join(w.profileDir, rel));
    if (textHash(current) !== body.expectHash) throw new StaleEditError(join(w.profileDir, rel), current);
    const answer = body.confirm === true ? { confirm: true as const, text: String(body.text ?? ""), section: String(body.section ?? "") } : { confirm: false as const };
    const text = settleGuess(entry.kind, current ?? "", body.id, answer, rel);
    const n = await writeProfileText(w.profileDir, rel, text, answer.confirm ? "confirm a guess (web)" : "reject a guess (web)", { expectHash: body.expectHash });
    return Response.json({ file: rel, saved: n !== undefined, ...(n !== undefined ? { history: n } : {}), hash: textHash(text) });
  }

  if ((path === "/api/profile/file/check" || path === "/api/profile/file") && req.method === "POST") {
    const body = await jsonBody(req);
    const w = who(env, body.person);
    const { rel } = await profileFile(w, body.file);
    if (typeof body.text !== "string") throw new HttpError(400, "Send the file's new text.");
    if (typeof body.expectHash !== "string") throw new HttpError(400, "Send the hash of the text you started from.");
    const text = body.text.replace(/\r\n/g, "\n");
    const current = await readTextOrNull(join(w.profileDir, rel));
    let problem: string | undefined;
    try {
      checkProfileText(rel, text);
    } catch (e) {
      problem = (e as Error).message;
    }
    if (path === "/api/profile/file/check") {
      if (textHash(current) !== body.expectHash) throw new StaleEditError(join(w.profileDir, rel), current);
      return Response.json({ file: rel, hunks: diffLines(current ?? "", text), ...(problem ? { problem } : {}) });
    }
    if (problem) throw new HttpError(422, `That would break ${rel}, so nothing was saved: ${problem}`);
    const n = await writeProfileText(w.profileDir, rel, text, "edit (web)", { expectHash: body.expectHash });
    return Response.json({ file: rel, saved: n !== undefined, ...(n !== undefined ? { history: n } : {}), hash: textHash(text) });
  }

  if (path === "/api/profile/history" && req.method === "GET") {
    const w = whoFromQuery(env, url);
    const all = await readHistory(w.profileDir);
    const limit = Math.min(100, Math.max(1, Number(url.searchParams.get("limit")) || 30));
    const nameOf = await naming(w, all);
    return Response.json({ entries: all.slice(-limit).reverse().map((e) => changeView(e, nameOf)), total: all.length });
  }

  if (path === "/api/profile/undo" && req.method === "POST") {
    const body = await jsonBody(req);
    const w = who(env, body.person);
    if (!Number.isInteger(body.n)) throw new HttpError(400, "Say which change to undo.");
    const all = await readHistory(w.profileDir);
    const nameOf = await naming(w, all);
    const plan = await planUndo(w.profileDir, body.n as number).catch((e) => {
      // Core names the file; the page calls it what they do.
      const file = all.find((x) => x.n === body.n)?.file;
      throw file && (e instanceof UndoError || e instanceof ProfileError) ? new HttpError(422, e.message.replaceAll(file, nameOf(file))) : e;
    });
    const entry = changeView(plan.entry, nameOf);
    if (body.apply !== true) return Response.json({ entry, removesFile: plan.text === null, written: false });
    const done = await applyUndo(plan, w.profileDir);
    return Response.json({ entry, removesFile: plan.text === null, written: true, ...(done !== undefined ? { history: done } : {}) });
  }

  return undefined;
};
