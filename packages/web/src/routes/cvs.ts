/**
 * CVs to give out: one for each kind of work, written from the profile and
 * changed and checked line by line like an application's CV, with a picture of
 * the pages as they'll look. They belong to the person, not to a search.
 * Nothing here is sent or uploaded anywhere.
 */
import {
  assembleCv,
  chooseTypst,
  CvAim,
  cvFor,
  cvSetup,
  type FileFormat,
  holdToProfile,
  INSTALL_TYPST,
  isReady,
  type KeptCv,
  latestCv,
  listCvs,
  loadProfile,
  markCvSeen,
  newCv,
  newSince,
  previewCv,
  profileEntries,
  readAim,
  readChoices,
  removeCv,
  saveChoices,
  searchSummaries,
  type Store,
  writeDraft,
} from "@ojs/core";
import { HttpError, jsonBody, who, whoFromQuery, type Routes, type Who } from "../context.ts";
import { aiFor, changeDraft, choicesFrom, costEach, type DraftSetup, draftFile, keep, taskFor, usageOnly, versionOn, versionView, words } from "./applications.ts";

const TASK = "write-cv";
const FORMATS: readonly string[] = ["pdf", "docx", "txt"] satisfies FileFormat[];

/** What's known about the cost of writing one: from these, or else from CVs written for jobs. */
const writeCost = (store: Store, person: string) => costEach(store, person, TASK, () => 1) ?? costEach(store, person, "apply-write-cv", () => 1);

/** What it's for now: a search's name and roles as they are, or as they were if it has gone. */
async function aimOf(w: Who, cv: KeptCv) {
  const now = await readAim(w.env, w.person, cv.aim);
  return { title: now?.title ?? cv.title, aim: now?.aim ?? { work: cv.title }, gone: !now };
}

async function setupOf(w: Who, cv: KeptCv): Promise<DraftSetup & { title: string; searchGone: boolean }> {
  const { title, aim, gone } = await aimOf(w, cv);
  return { ...(await cvSetup(w.env, w.person, aim, cv.dir)), about: `your CV (${title})`, title, searchGone: gone };
}

async function listView(store: Store, w: Who) {
  const profile = await loadProfile(w.profileDir);
  const entries = profileEntries(profile);
  const cvs = await listCvs(w.env, w.person);
  const searches = await searchSummaries(w.personDir);
  return {
    cvs: await Promise.all(
      cvs.map(async (cv) => {
        const v = await latestCv(cv.dir, { entries });
        return { id: cv.id, title: (await aimOf(w, cv)).title, kind: cv.aim.kind, ...(v ? { at: v.at, ready: isReady(v) } : {}), fresh: newSince(cv, { entries }).length };
      }),
    ),
    searches: searches.map((s) => ({ id: s.id, name: s.name, roles: s.targetRoles, has: !!cvFor(cvs, { kind: "search", search: s.id }) })),
    allRound: !!cvFor(cvs, { kind: "all" }),
    entries: entries.length,
    cost: writeCost(store, w.person),
  };
}

async function cvView(store: Store, w: Who, cv: KeptCv) {
  const s = await setupOf(w, cv);
  const v = await latestCv(cv.dir, s.pack);
  const { facts } = s.pack;
  return {
    id: cv.id,
    title: s.title,
    kind: cv.aim.kind,
    searchGone: s.searchGone,
    choices: s.pack.choices,
    ...(facts.headline ? { headline: facts.headline } : {}),
    // Someone reading it has no form beside it to find these in.
    missing: [...(facts.name ? [] : ["your name"]), ...(facts.email || facts.phone ? [] : ["an email address or phone number"])],
    ...(v ? { draft: versionView(store, s, v) } : {}),
    fresh: newSince(cv, s.pack).map((e) => ({ id: e.id, text: e.text, where: e.where })),
    cost: writeCost(store, w.person),
  };
}

function aimFrom(raw: unknown): CvAim {
  const given = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const aim = CvAim.safeParse(given.kind === "work" ? { kind: "work", work: words(given.work, 120)?.replace(/\s+/g, " ") ?? "" } : given);
  if (!aim.success) throw new HttpError(400, given.kind === "work" ? "Say what kind of work it's for." : "Choose what the CV is for.");
  return aim.data;
}

export const cvRoutes: Routes = async (req, url, { env, store }) => {
  const path = url.pathname;
  const m = path.match(/^\/api\/cvs(?:\/([a-z0-9-]+)(?:\/([a-z]+))?)?$/);
  if (!m) return undefined;
  const [, id, action] = m;
  const body = req.method === "POST" ? await jsonBody(req) : undefined;
  if (!body && req.method !== "GET") return undefined;
  // The page may name the search it's in: a CV isn't part of it.
  const w = who(env, body ? body.person : whoFromQuery(env, url).person);

  /** Writes it, then keeps it: a CV that couldn't be written leaves nothing behind. */
  const write = async (s: DraftSetup, title: string, into: () => Promise<KeptCv>) => {
    const ai = await aiFor(w);
    return taskFor(store, w)(TASK, `Writing your CV (${title})`, async (t) => {
      t.step(`${ai.id} is writing from ${s.pack.entries.length} lines in your profile`);
      const r = await writeDraft(ai, { kind: "cv", pack: s.pack, adText: "", call: { signal: t.signal, onEvent: usageOnly(t) }, onStep: (x) => t.step(x) });
      const cv = await into();
      const v = await keep(store, w, { ...s, dir: cv.dir }, r.draft!, ai.id);
      await markCvSeen(cv, s.pack);
      return { id: cv.id, version: v.version };
    });
  };

  if (!id) {
    if (!body) return Response.json(await listView(store, w));
    const aim = aimFrom(body.aim);
    const about = await readAim(w.env, w.person, aim);
    if (!about) throw new HttpError(404, "That search isn't there any more. Reload to see the ones you have.");
    const had = cvFor(await listCvs(w.env, w.person), aim);
    if (had) throw new HttpError(409, "You already have a CV for that. Open it to change it or have it written again.", { id: had.id });
    return write(await cvSetup(w.env, w.person, about.aim), about.title, () => newCv(w.env, w.person, aim, about.title));
  }

  const cv = (await listCvs(w.env, w.person)).find((c) => c.id === id);
  if (!cv) throw new HttpError(404, "That CV isn't here any more.");
  if (action === "remove" && body) {
    await removeCv(cv);
    return Response.json({ removed: cv.id });
  }
  const s = await setupOf(w, cv);

  if (!body) {
    if (!action) return Response.json(await cvView(store, w, cv));
    if (action === "file") {
      const ext = url.searchParams.get("format") ?? "";
      if (!FORMATS.includes(ext)) throw new HttpError(400, "That isn't a format it comes in.");
      return draftFile(s, "cv", Number(url.searchParams.get("version")), ext as FileFormat, (v) => holdToProfile(v, s.pack));
    }
    if (action === "preview") {
      const v = await latestCv(cv.dir, s.pack);
      if (!v) throw new HttpError(422, "There's nothing written yet.");
      const { engine } = await chooseTypst();
      if (!engine) throw new HttpError(422, `There's no picture, because Typst isn't here to make it. ${INSTALL_TYPST}`);
      return Response.json({ version: v.version, pages: await previewCv(assembleCv(v.draft, s.pack), engine) });
    }
    return undefined;
  }

  switch (action) {
    case "write":
      await versionOn(s, "cv", body.base);
      return write(s, s.title, async () => {
        // Changed while the AI was writing: what they did meanwhile isn't buried under it.
        await versionOn(s, "cv", body.base);
        return cv;
      });
    case "choices": {
      const { headline } = body;
      if (headline !== undefined && headline !== "profile" && headline !== "off") throw new HttpError(400, "Under your name goes your own headline, or nothing.");
      await saveChoices(cv.dir, choicesFrom(body, await readChoices(cv.dir)));
      return Response.json(await cvView(store, w, cv));
    }
    case "seen":
      await markCvSeen(cv, s.pack);
      return Response.json({ id: cv.id });
    case "check":
      if (holdToProfile(await versionOn(s, "cv", body.base), s.pack).findings.some((f) => f.level === "block")) throw new HttpError(422, "Fix or drop the lines with problems first.");
      return changeDraft({ store, w, s, kind: "cv", action, body });
    case "line":
    case "rewrite":
      return changeDraft({ store, w, s, kind: "cv", action, body });
    default:
      return undefined;
  }
};
