/**
 * Screen 3: add a CV, have the AI read it, check what it found, write what
 * the person keeps. Reading is a task (it can take a minute, and can be
 * stopped); the plan is worked out afresh against the profile as it is now,
 * and writing goes ahead only if what the person checked is still what would
 * be written.
 */
import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { extname, join, resolve, sep } from "node:path";
import {
  applyImport,
  configPath,
  ExtractedCv,
  extractCvCached,
  extractText,
  getTask,
  leftBehind,
  listDocuments,
  loadConfig,
  loadProfile,
  markImported,
  notOnCv,
  planImport,
  PROFILE_FILE,
  readTextOrNull,
  removeEntry,
  resolveProvider,
  sha256File,
  slugify,
  splitGuess,
  startTask,
  textHash,
  writingSamplesDir,
  type ImportPlan,
} from "@ojs/core";
import { HttpError, jsonBody, who, whoFromQuery, type Routes, type Who } from "../context.ts";

/** Bigger than any CV; stops someone filling the disk by accident. */
export const MAX_UPLOAD = 10 * 1024 * 1024;

/** What each kind of file must start with, so a renamed file of another kind is refused. */
const KINDS: Record<string, (b: Uint8Array) => boolean> = {
  ".pdf": (b) => new TextDecoder().decode(b.subarray(0, 5)) === "%PDF-",
  ".docx": (b) => b[0] === 0x50 && b[1] === 0x4b && b[2] === 0x03 && b[3] === 0x04,
  ".md": isText,
  ".txt": isText,
};

function isText(b: Uint8Array): boolean {
  if (b.includes(0)) return false;
  try {
    new TextDecoder("utf-8", { fatal: true }).decode(b);
    return true;
  } catch {
    return false;
  }
}

/** Saves an upload in the person's documents folder under a new name, never replacing a file. Returns its name there. */
async function saveUpload(w: Who, name: string, bytes: Uint8Array): Promise<{ file: string; existed: boolean }> {
  const ext = extname(name).toLowerCase();
  const check = KINDS[ext];
  if (!check) throw new HttpError(415, "Add a PDF, Word (.docx), Markdown or text file.");
  if (!check(bytes)) throw new HttpError(415, `That file doesn't look like a ${ext.slice(1).toUpperCase()} file inside. Save it again as ${ext} and add that.`);
  const sha = new Bun.CryptoHasher("sha256").update(bytes).digest("hex");
  const docs = await listDocuments(w.documentsDir, w.profileDir);
  const same = docs.find((d) => d.sha256 === sha);
  if (same) return { file: same.file, existed: true };

  const stem = slugify(name.slice(0, -ext.length)) || "cv";
  const root = resolve(w.documentsDir) + sep;
  for (let n = 1; n < 100; n++) {
    const file = `${stem}${n === 1 ? "" : `-${n}`}${ext}`;
    const path = resolve(w.documentsDir, file);
    if (!path.startsWith(root)) throw new HttpError(400, "That file name isn't allowed.");
    try {
      const fh = await open(path, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY, 0o600);
      try {
        await fh.writeFile(bytes);
      } finally {
        await fh.close();
      }
      return { file, existed: false };
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
    }
  }
  throw new HttpError(409, "There are too many files with that name already.");
}

/** A document the request names, only if it's in this person's documents folder. */
async function documentFor(w: Who, file: unknown) {
  const doc = (await listDocuments(w.documentsDir, w.profileDir)).find((d) => d.file === file);
  if (!doc) throw new HttpError(404, "That file isn't in your documents.");
  return doc;
}

interface ReadResult {
  file: string;
  sha256: string;
  provider: string;
  cached: boolean;
  extracted: unknown;
  /** What the CV has that the reading doesn't. */
  left?: string[];
}

const GUESS = "To confirm:";
const isGuess = (line: string) => line.startsWith(GUESS);

/** The finished reading task the request names, for this person. */
function readingFor(ctx: { store: Parameters<typeof getTask>[0] }, w: Who, id: unknown): ReadResult {
  const task = typeof id === "string" ? getTask(ctx.store, id) : undefined;
  if (!task || task.kind !== "import-cv" || task.person !== w.person) throw new HttpError(404, "That reading isn't there. Read the file again.");
  if (task.status !== "done") throw new HttpError(409, "That reading didn't finish. Read the file again.");
  return task.result as ReadResult;
}

async function planFor(w: Who, r: ReadResult): Promise<ImportPlan> {
  const profile = await loadProfile(w.profileDir, writingSamplesDir(w.env, w.person));
  const yaml = profile.exists ? ((await readTextOrNull(join(w.profileDir, PROFILE_FILE))) ?? undefined) : undefined;
  return planImport(profile, ExtractedCv.parse(r.extracted), { kind: "cv" }, yaml);
}

/** Jobs from an earlier CV that this one doesn't mention, each with its file's hash so only what was shown can be removed. */
async function goneFrom(w: Who, r: ReadResult) {
  const gone = notOnCv(await loadProfile(w.profileDir), ExtractedCv.parse(r.extracted));
  return Promise.all(gone.map(async (g) => ({ ...g, hash: textHash(await readTextOrNull(join(w.profileDir, g.file))) })));
}

export const importRoutes: Routes = async (req, url, ctx) => {
  const { env, store } = ctx;
  const path = url.pathname;

  if (path === "/api/documents" && req.method === "POST") {
    const w = whoFromQuery(env, url);
    if (Number(req.headers.get("content-length") ?? 0) > MAX_UPLOAD + 64 * 1024) throw new HttpError(413, "That file is too big (10 MB at most).");
    const form = await req.formData().catch(() => {
      throw new HttpError(400, "Send the file as a form upload.");
    });
    const file = form.get("file") as unknown;
    if (!(file instanceof File) || !file.name) throw new HttpError(400, "Choose a file to add.");
    if (file.size > MAX_UPLOAD) throw new HttpError(413, "That file is too big (10 MB at most).");
    const saved = await saveUpload(w, file.name, new Uint8Array(await file.arrayBuffer()));
    return Response.json(saved, { status: saved.existed ? 200 : 201 });
  }

  if (path === "/api/import" && req.method === "POST") {
    const body = await jsonBody(req);
    const w = who(env, body.person);
    const doc = await documentFor(w, body.file);
    const provider = resolveProvider(await loadConfig(configPath(env)), typeof body.provider === "string" ? body.provider : undefined, w.env);
    const docPath = join(w.documentsDir, doc.file);
    const { id } = startTask(store, { person: w.person, kind: "import-cv", title: `Reading ${doc.file}` }, async (t) => {
      t.step(`Reading ${doc.file}`);
      const text = await extractText(docPath);
      for (const warning of text.warnings) t.step(`Note: ${warning}`);
      const sha256 = await sha256File(docPath);
      t.step(`Sending ${text.text.length.toLocaleString("en-GB")} characters to ${provider.id} to pull out your roles. This can take a minute.`);
      const r = await extractCvCached(provider, text.text, w.env, { signal: t.signal, onEvent: t.onEvent });
      if (r.cached) t.step("Used the result from last time for this exact text, so this cost nothing.");
      return { file: doc.file, sha256, provider: provider.id, cached: r.cached, extracted: r.extracted, left: leftBehind(text.text, r.extracted) } satisfies ReadResult;
    });
    return Response.json({ task: id }, { status: 202 });
  }

  if (path === "/api/import/plan" && req.method === "GET") {
    const w = whoFromQuery(env, url);
    const r = readingFor(ctx, w, url.searchParams.get("task"));
    const plan = await planFor(w, r);
    const doc = await documentFor(w, r.file);
    return Response.json({
      document: r.file,
      documentChanged: doc.sha256 !== r.sha256,
      provider: r.provider,
      files: plan.files.map((f) => ({ file: f.file, name: f.name, titles: f.titles, action: f.action, added: f.added.filter((l) => !isGuess(l)), guesses: f.added.filter(isGuess).map((l) => splitGuess(l.slice(GUESS.length).trim())), frontMatterChanges: f.frontMatterChanges, hash: textHash(f.text) })),
      ...(plan.profileYaml ? { profileYaml: { filled: plan.profileYaml.filled, hash: textHash(plan.profileYaml.text) } } : {}),
      skipped: plan.skipped,
      notOnCv: await goneFrom(w, r),
      notPickedUp: r.left ?? [],
    });
  }

  if (path === "/api/import/apply" && req.method === "POST") {
    const body = await jsonBody(req);
    const w = who(env, body.person);
    const r = readingFor(ctx, w, body.task);
    const doc = await documentFor(w, r.file);
    if (doc.sha256 !== r.sha256) throw new HttpError(409, `${r.file} changed since it was read. Read it again.`);
    const plan = await planFor(w, r);
    const chosen = Array.isArray(body.files) ? (body.files as { file?: unknown; hash?: unknown }[]) : [];
    const stale = () => new HttpError(409, "Your profile changed since this was checked (perhaps in your agent). Nothing was written: look at it again.", { replan: true });
    const files = chosen.map((c) => {
      const f = plan.files.find((p) => p.file === c.file);
      if (!f || textHash(f.text) !== c.hash) throw stale();
      return f;
    });
    let profileYaml: ImportPlan["profileYaml"];
    if (typeof body.profileYaml === "string") {
      if (!plan.profileYaml || textHash(plan.profileYaml.text) !== body.profileYaml) throw stale();
      profileYaml = plan.profileYaml;
    }
    const asked = Array.isArray(body.remove) ? (body.remove as { file?: unknown; hash?: unknown }[]) : [];
    const gone = asked.length ? await goneFrom(w, r) : [];
    const remove = asked.map((c) => {
      const g = gone.find((x) => x.file === c.file);
      if (!g || g.hash !== c.hash) throw stale();
      return g;
    });
    await applyImport(w.profileDir, { files, ...(profileYaml ? { profileYaml } : {}), skipped: [] }, r.file);
    for (const g of remove) await removeEntry(g.file, w.profileDir, { expectHash: g.hash });
    // Looked at and decided on, even if nothing was kept: it won't be offered again until it changes.
    await markImported(w.profileDir, r.file, r.sha256);
    return Response.json({ written: files.map((f) => f.file).concat(profileYaml ? [PROFILE_FILE] : []), removed: remove.map((g) => g.employer) });
  }

  return undefined;
};
