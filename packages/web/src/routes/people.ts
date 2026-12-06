/** Screen 1 (whose search this is) and screen 2 (the steps). */
import { createPerson, flowStatus, listPeople, markStepDone, reopenStep, searchSummaries } from "@ojs/core";
import { HttpError, jsonBody, who, whoFromQuery, type Routes, type Who } from "../context.ts";

function flowOpts(w: Who) {
  return { person: w.personDir, profile: w.profileDir, documents: w.documentsDir, search: w.searchDir, store: w.store };
}

export const peopleRoutes: Routes = async (req, url, { env }) => {
  const path = url.pathname;

  if (path === "/api/people" && req.method === "GET") {
    const people = await listPeople(env);
    return Response.json({
      people: await Promise.all(
        people.map(async (p) => {
          const w = who(env, p.id);
          const searches = await searchSummaries(w.personDir);
          // `active` is who the terminal agent is on: shown as a hint, never changed from here.
          return { id: p.id, name: p.name, inTerminal: p.active, searches: searches.map((s) => ({ id: s.id, name: s.name, targetRoles: s.targetRoles })) };
        }),
      ),
    });
  }

  if (path === "/api/people" && req.method === "POST") {
    const { name } = await jsonBody(req);
    if (typeof name !== "string" || !name.trim()) throw new HttpError(400, "Give a name.");
    if (name.length > 80) throw new HttpError(400, "That name is too long.");
    const p = await createPerson(name, env);
    return Response.json({ person: { id: p.id, name: p.name, searches: [] } }, { status: 201 });
  }

  if (path === "/api/flow" && req.method === "GET") {
    const w = whoFromQuery(env, url);
    return Response.json({ person: w.person, search: w.search ?? null, ...(await flowStatus(flowOpts(w))) });
  }

  if ((path === "/api/flow/done" || path === "/api/flow/reopen") && req.method === "POST") {
    const body = await jsonBody(req);
    const w = who(env, body.person, body.search);
    if (typeof body.step !== "string") throw new HttpError(400, "Say which step.");
    if (path === "/api/flow/done") return Response.json(await markStepDone(body.step, flowOpts(w)));
    const reopened = await reopenStep(body.step, { person: w.personDir, search: w.searchDir });
    return Response.json({ reopened, ...(await flowStatus(flowOpts(w))) });
  }

  return undefined;
};
