/**
 * Messages to people who could help with a job, drafted by the AI from what
 * they give for each, changed and checked line by line like any draft. They
 * send it themselves and say so; a week later it's brought up once. The AI
 * isn't shown the name of who it's to, and nobody is added to the contacts
 * by being written to.
 */
import {
  applicationTrack,
  checkMessageFor,
  endMessage,
  followUpOn,
  FREE_NOTES_A_MONTH,
  invitesThisMonth,
  isReady,
  type KeptMessage,
  listMessages,
  loadContacts,
  markMessageSent,
  MESSAGE_ENDS,
  type MessageEnd,
  type MessageGiven,
  MESSAGE_LIMITS,
  messageNeeds,
  MESSAGE_PURPOSES,
  newMessageDir,
  personDir,
  removeMessage,
  roleWithAds,
  searchViews,
  shortText,
  type Store,
  today,
  writeMessage,
} from "@ojs/core";
import { HttpError, jsonBody, who, whoFromQuery, type Routes } from "../context.ts";
import { aiFor, changeDraft, costEach, draftFile, keep, samplesFor, searchWho, type SearchWho, setupFor, taskFor, usageOnly, versionOn, versionView, words } from "./applications.ts";
import { webLink } from "./waysin.ts";

const oneLine = (raw: unknown, max: number) => words(raw, max)?.replace(/\s+/g, " ");

/** The search's messages about one job, whichever of its merged ads they were written under. */
async function messagesFor(store: Store, w: SearchWho, roleId: number): Promise<KeptMessage[]> {
  return (await listMessages(personDir(w.env, w.person), w.search)).filter((m) => (roleWithAds(store, m.roleId)?.roleId ?? m.roleId) === roleId);
}

async function givenFrom(w: SearchWho, body: Record<string, unknown>, link: string | undefined): Promise<MessageGiven> {
  if (!(MESSAGE_PURPOSES as readonly unknown[]).includes(body.purpose)) throw new HttpError(400, "Say what the message is for.");
  if (body.via !== "message" && body.via !== "invite") throw new HttpError(400, "Say how you'll send it.");
  const to = oneLine(body.to, 120);
  if (!to) throw new HttpError(400, "Write their name.");
  const contact = oneLine(body.contact, 200);
  if (contact && !(await loadContacts(personDir(w.env, w.person))).some((c) => c.id === contact)) throw new HttpError(404, "They aren't in your contacts any more. Reload to see who is.");
  const [position, how, person, told] = [oneLine(body.position, 200), oneLine(body.how, 500), oneLine(body.about, 120), words(body.told, 2000)];
  const purpose = body.purpose as MessageGiven["purpose"];
  const given: MessageGiven = {
    purpose,
    via: body.via,
    to,
    called: oneLine(body.called, 60) ?? to.split(" ")[0]!,
    ...(contact ? { contact } : {}),
    ...(position ? { position } : {}),
    ...(how ? { how } : {}),
    ...(purpose === "intro" && person ? { person } : {}),
    ...(told ? { told } : {}),
    ...(link ? { link } : {}),
  };
  const missing = messageNeeds(given);
  if (missing) throw new HttpError(400, `First, ${missing}.`);
  return given;
}

/** Sent a week ago or more, with nothing said since: once each, for jobs they haven't passed on. */
async function dueView(store: Store, w: SearchWho) {
  const now = today();
  const due = (await listMessages(personDir(w.env, w.person), w.search)).filter((m) => (followUpOn(m, now) ?? "9999") <= now);
  if (!due.length) return [];
  const views = await searchViews(store, w);
  return due.flatMap((m) => {
    const role = roleWithAds(store, m.roleId);
    const v = role && views.get(role.roleId);
    return v && v.state.state !== "dismissed" ? [{ id: m.id, roleId: v.roleId, title: v.title, company: v.company, to: m.given.to, sent: m.sent!.on }] : [];
  });
}

export const messageRoutes: Routes = async (req, url, { env, store }) => {
  const path = url.pathname;
  if (path === "/api/messages" && req.method === "GET") return Response.json({ due: await dueView(store, searchWho(whoFromQuery(env, url))) });

  const m = path.match(/^\/api\/messages\/(\d+)(?:\/(\d+))?(?:\/([a-z-]+))?$/);
  if (!m) return undefined;
  const id = Number(m[1]);
  const action = m[3];
  const body = req.method === "POST" ? await jsonBody(req) : undefined;
  const w = searchWho(body ? who(env, body.person, body.search) : whoFromQuery(env, url));
  const s = await setupFor(store, w, id);

  const find = async (n: unknown): Promise<KeptMessage> => {
    const got = (await messagesFor(store, w, s.role.roleId)).find((x) => x.id === n);
    if (!got) throw new HttpError(404, "That message isn't here any more. Reload to see what is.");
    return got;
  };

  if (!body) {
    if (m[2]) {
      if (action !== "file") return undefined;
      const one = await find(Number(m[2]));
      return draftFile({ ...s, dir: one.dir }, "message", Number(url.searchParams.get("version")), "txt");
    }
    if (action) return undefined;
    const list = await messagesFor(store, w, s.role.roleId);
    const now = today();
    return Response.json({
      messages: list.map((x) => ({
        id: x.id,
        ...x.given,
        length: [...shortText(x.version.draft)].length,
        ...(x.sent ? { sent: x.sent.on, text: shortText(x.version.draft) } : {}),
        ...(x.end ? { end: x.end.what } : {}),
        ...((followUpOn(x, now) ?? "9999") <= now ? { due: true } : {}),
        ...versionView(store, s, x.version),
      })),
      limits: { note: MESSAGE_LIMITS.connectionNote.chars, freeNotesAMonth: FREE_NOTES_A_MONTH },
      invites: invitesThisMonth(await listMessages(personDir(w.env, w.person))),
      cost: costEach(store, w.person, "write-message", () => 1),
    });
  }

  // Written for the first time, or again on top of a draft they've seen.
  if (!m[2] && action === "write") {
    const was = body.id === undefined ? undefined : await find(body.id);
    if (was?.sent) throw new HttpError(422, "You've sent that one. Start a new message instead.");
    if (was) await versionOn({ ...s, dir: was.dir }, "message", body.base);
    const ad = s.ads.find((a) => !a.closedAt) ?? s.ads[0];
    const given = await givenFrom(w, body, webLink(ad?.job.url));
    const ai = await aiFor(w);
    const samples = await samplesFor(w, s);
    const t = await applicationTrack(w, s);
    return taskFor(store, w)("write-message", `Writing a message about ${s.role.title} at ${s.role.company}`, async (run) => {
      run.step(`${ai.id} is writing from what you gave`);
      const r = await writeMessage(ai, { pack: s.pack, tracked: t, given, samples, check: (d) => checkMessageFor(store, w, s, d), call: { signal: run.signal, onEvent: usageOnly(run) }, onStep: (x) => run.step(x) });
      if (was) await versionOn({ ...s, dir: was.dir }, "message", body.base);
      const at = was ?? (await newMessageDir(personDir(w.env, w.person), w.search, s.role));
      return { id: at.id, version: (await keep(store, w, { ...s, dir: at.dir }, r.draft, ai.id)).version };
    });
  }

  if (!m[2]) return undefined;
  const one = await find(Number(m[2]));
  const here = { ...s, dir: one.dir };
  switch (action) {
    case "line":
    case "rewrite":
    case "check":
      if (one.sent) throw new HttpError(422, "You've sent this one, so it stays as it was.");
      return changeDraft({ store, w, s: here, kind: "message", action, body });
    case "sent":
      if (!isReady(await versionOn(here, "message", body.base))) throw new HttpError(422, "It isn't ready yet: every line has to pass its checks first.");
      await markMessageSent(one);
      return Response.json({ id: one.id });
    case "end":
      if (!(MESSAGE_ENDS as readonly unknown[]).includes(body.what)) throw new HttpError(400, "Say what came of it.");
      await endMessage(one, body.what as MessageEnd);
      return Response.json({ id: one.id });
    case "remove":
      await versionOn(here, "message", body.base);
      await removeMessage(one);
      return Response.json({ removed: one.id });
    default:
      return undefined;
  }
};
