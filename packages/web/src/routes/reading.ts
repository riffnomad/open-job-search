/**
 * Two small helps with what a company tells them. A message they paste is
 * read by the AI into what it would mean for one application, every part held
 * to the message's own words; it only fills in the usual forms, and the
 * message itself isn't kept. A booked stage or an offer's deadline comes as a
 * calendar file, made by code. Nothing here reads a mailbox or a calendar.
 */
import { calendarFile, hideNames, MESSAGE_MAX, peopleOn, readMessage, roleWithAds, today, tracked } from "@ojs/core";
import { HttpError, jsonBody, type Routes, who, whoFromQuery } from "../context.ts";
import { aiFor, costEach, searchWho, taskFor, usageOnly, words } from "./applications.ts";
import { appDir, dayOf } from "./tracking.ts";

export const readingRoutes: Routes = async (req, url, { env, store }) => {
  const m = url.pathname.match(/^\/api\/applications\/(\d+)\/(message|calendar)$/);
  if (!m) return undefined;
  /** The application, for a job this search has found. It needs no profile: one added by hand works too. */
  const open = async (w: ReturnType<typeof who>) => {
    const a = await appDir(store, w, Number(m[1]));
    const role = roleWithAds(store, a.roleId)!;
    return { w: searchWho(w), job: { title: role.title, company: role.company }, roleId: a.roleId, t: await tracked(a.dir) };
  };

  if (m[2] === "calendar") {
    if (req.method !== "GET") return undefined;
    const { w, t, ...a } = await open(whoFromQuery(env, url));
    const ref = url.searchParams.get("what") ?? "";
    const job = `${a.job.title} at ${a.job.company}`;
    const stage = t.stages.find((x) => x.id === ref);
    const entry =
      ref === "offer" && t.offer?.deadline
        ? { title: `Answer the offer: ${job}`, on: t.offer.deadline, free: true }
        : stage?.status === "booked" && stage.on
          ? { title: `${stage.name}: ${job}`, on: stage.on, details: [stage.format, stage.with && `With ${stage.with}`].filter(Boolean).join("\n") }
          : undefined;
    if (!entry || t.ended) throw new HttpError(404, "There's no day to add for that any more. Reload to see where it stands.");
    return new Response(calendarFile({ ...entry, key: [w.person, w.search, a.roleId, ref].join("|"), revision: t.events.length }), {
      headers: { "content-type": "text/calendar; charset=utf-8", "content-disposition": `attachment; filename="${ref === "offer" ? "offer" : "interview"}.ics"` },
    });
  }

  if (req.method === "GET") {
    const w = searchWho(whoFromQuery(env, url));
    const cost = costEach(store, w.person, "read-message", () => 1);
    return Response.json({ max: MESSAGE_MAX, ...(cost !== undefined ? { cost } : {}) });
  }
  if (req.method !== "POST") return undefined;
  const body = await jsonBody(req);
  const message = words(body.text, MESSAGE_MAX);
  if (!message) throw new HttpError(400, "Paste the message first.");
  const got = dayOf(body.got, "The day you got it", { past: true }) ?? today();
  const { w, t, job } = await open(who(env, body.person, body.search));
  if (t.state === "drafting") throw new HttpError(422, "Note that you've sent it first.");
  if (t.ended) throw new HttpError(422, "This application has ended. If it's started again, reopen it first.");
  const ai = await aiFor(w);
  return taskFor(store, w)("read-message", `Reading a message from ${job.company}`, async (x) => {
    x.step("Reading the message");
    return readMessage(ai, { message, got, job, tracked: t, names: hideNames(peopleOn(t), [job.company, job.title, ...t.stages.map((s) => s.name)]), call: { signal: x.signal, onEvent: usageOnly(x) } });
  });
};
