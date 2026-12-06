/**
 * Screens 4 and 6: the conversations (dig, targets, preferences) and the
 * pages that show what they saved. A turn is a task, so it can be stopped
 * and survives a reload; a save is written only when the person presses
 * Save, checked again here, and logged so it can be undone.
 */
import {
  applySave,
  applyUndo,
  configPath,
  fitStatus,
  latestProfileChange,
  loadConfig,
  loadSearch,
  nextTurn,
  PersonError,
  planUndo,
  preferencesFor,
  resolveProvider,
  startTask,
  TALK_KINDS,
  talkTitle,
  titlesView,
  undoDir,
  type TalkKind,
  type TalkLine,
  type TalkPlace,
} from "@ojs/core";
import { HttpError, jsonBody, who, whoFromQuery, type Routes, type Who } from "../context.ts";

const MAX_LINES = 200;
const MAX_TEXT = 4000;

function placeFor(w: Who, kind: unknown, entry: unknown, newSearch: unknown): TalkPlace {
  if (typeof kind !== "string" || !(TALK_KINDS as readonly string[]).includes(kind)) throw new HttpError(400, "Say which conversation.");
  if (kind === "dig" && (typeof entry !== "string" || !entry)) throw new HttpError(400, "Say which role or past life.");
  const env = newSearch === true ? withoutSearch(w.env) : w.env;
  return { kind: kind as TalkKind, env, ...(kind === "dig" ? { entry: entry as string } : {}), ...(newSearch === true ? { newSearch: true } : {}) };
}

function withoutSearch(env: Who["env"]): Who["env"] {
  const { OJS_SEARCH: _, ...rest } = env;
  return rest;
}

function linesFrom(raw: unknown): TalkLine[] {
  if (raw === undefined) return [];
  if (!Array.isArray(raw) || raw.length > MAX_LINES) throw new HttpError(400, "The conversation is too long. Start it again: everything you saved is kept.");
  return raw.map((l) => {
    const line = l as { who?: unknown; text?: unknown };
    if ((line.who !== "ai" && line.who !== "you") || typeof line.text !== "string") throw new HttpError(400, "The conversation isn't in the right shape.");
    if (line.text.length > MAX_TEXT) throw new HttpError(400, `Keep each answer under ${MAX_TEXT.toLocaleString("en-GB")} characters.`);
    return { who: line.who, text: line.text };
  });
}

export const talkRoutes: Routes = async (req, url, { env, store }) => {
  const path = url.pathname;

  if (path === "/api/talk" && req.method === "GET") {
    const w = whoFromQuery(env, url);
    const place = placeFor(w, url.searchParams.get("kind"), url.searchParams.get("entry"), url.searchParams.get("new") === "1");
    return Response.json({ title: await talkTitle(place) });
  }

  if (path === "/api/talk" && req.method === "POST") {
    const body = await jsonBody(req);
    const w = who(env, body.person, body.search);
    const place = placeFor(w, body.kind, body.entry, body.newSearch);
    const lines = linesFrom(body.lines);
    const title = await talkTitle(place);
    const provider = resolveProvider(await loadConfig(configPath(env)), undefined, w.env);
    const { id } = startTask(store, { person: w.person, ...(w.search ? { search: w.search } : {}), kind: `talk-${place.kind}`, title }, async (t) => {
      t.step(lines.length ? `${provider.id} is reading your answer` : `${provider.id} is getting ready`);
      return nextTurn(provider, place, lines, { signal: t.signal, onEvent: t.onEvent, finishing: body.finishing === true });
    });
    return Response.json({ task: id }, { status: 202 });
  }

  if (path === "/api/talk/save" && req.method === "POST") {
    const body = await jsonBody(req);
    const w = who(env, body.person, body.search);
    const place = placeFor(w, body.kind, body.entry, body.newSearch);
    try {
      return Response.json(await applySave(place, body.save));
    } catch (e) {
      // "Already a search called that" and the like: something to fix, not something missing.
      if (e instanceof PersonError) throw new HttpError(422, e.message);
      throw e;
    }
  }

  if (path === "/api/talk/undo" && req.method === "POST") {
    const body = await jsonBody(req);
    const w = who(env, body.person);
    const u = body.undo as { scope?: unknown; search?: unknown; n?: unknown } | undefined;
    if (!u || (u.scope !== "profile" && u.scope !== "usual" && u.scope !== "search") || !Number.isInteger(u.n)) throw new HttpError(400, "Say which change to undo.");
    const search = typeof u.search === "string" ? u.search : undefined;
    // The search is checked to be one of theirs before its folder is used.
    const scoped = search ? who(env, w.person, search) : w;
    const dir = undoDir(scoped.env, u.scope, search);
    const plan = await planUndo(dir, u.n as number);
    await applyUndo(plan, dir);
    return Response.json({ undone: plan.entry.n });
  }

  if (path === "/api/search" && req.method === "GET") {
    const w = whoFromQuery(env, url);
    if (!w.searchDir) throw new HttpError(404, "There's no search yet.");
    const data = await loadSearch(w.searchDir);
    const view = await preferencesFor(w.personDir, w.searchDir);
    return Response.json({
      id: w.search,
      name: data.name,
      targetRoles: data.targetRoles,
      why: data.why,
      titles: titlesView(w.search!, data),
      ...(data.fit ? { fit: data.fit } : {}),
      fitStatus: fitStatus(data, await latestProfileChange(w.env, w.person)),
      preferences: view,
    });
  }

  if (path === "/api/prefs" && req.method === "GET") {
    const w = whoFromQuery(env, url);
    return Response.json(await preferencesFor(w.personDir, w.searchDir));
  }

  return undefined;
};

