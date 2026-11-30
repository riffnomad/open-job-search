import { readFile } from "node:fs/promises";
import {
  activePerson,
  activeSearch,
  addContacts,
  APPROACHES,
  checkLength,
  CLOSENESS,
  CLOSENESS_IDS,
  parseContactInputs,
  contactsPath,
  forgetContacts,
  isOwnBoard,
  type JobWayIn,
  loadContacts,
  loadProfile,
  MESSAGE_LIMITS,
  openStore,
  personDir,
  preferencesFor,
  profileBrief,
  roleViews,
  searchDir,
  SourceError,
  storePath,
  wayInForJob,
  wayInJobs,
  workspaceMatcher,
  settleNames,
} from "@ojs/core";

type Out = (human: string, data: unknown) => void;

interface Flags {
  yaml?: string;
  file?: string;
  text?: string[];
  all?: boolean;
  by?: string;
}

export const CONTACTS_HELP = `Contacts (a way in to jobs, through people):
  contacts                        The people they've chosen to keep, with how well they know each one
  contacts add --yaml "<list>"    Save the people they choose (found through the "people you're connected to"
                                  link in jobs paths <id>, or people they name): [{name, company, position, url, closeness, how}]
                                  closeness: ${CLOSENESS_IDS.join(", ")}. With id (or the same name and company)
                                  it changes someone already saved; null clears a field
  contacts forget <id> [<id>…]    Remove people for good
  contacts same "<name>" "<name>" Two company names are the same company (the person's answer to an ask);
  contacts different "<name>" "<name>"
                                  or different companies. Remembered: never asked again. --by agent
  contacts check --text "…"       How long a draft note is, against LinkedIn's limits
  jobs paths                      The saved, strong and good jobs, with who they know at each (--all adds maybe)
  jobs paths <id>                 A way in to one job: saved contacts there, a role they had there,
                                  people-search links (never fetched), and how to approach each.
                                  Company names are matched by how rare their shared words are in the
                                  names seen here: same, or ask when they may be the same company
`;

function who(): { person: string; search: string } {
  const person = activePerson();
  const search = activeSearch(undefined, person);
  if (!search) throw new SourceError("which search? A way in is found for a search's jobs: `ojs search use <name>`, or --search");
  return { person, search };
}

/** The way in for this search's jobs: all of them worth one, or the ones asked for. */
async function waysIn(w: { person: string; search: string }, opts: { roleIds?: number[]; all?: boolean }): Promise<{ ways: JobWayIn[]; contactsCount: number; missing: number[] }> {
  const pdir = personDir(undefined, w.person);
  const view = await preferencesFor(pdir, searchDir(undefined, w.person));
  const profile = await loadProfile();
  const contacts = await loadContacts(pdir);
  const roles = profile.roles.map((r) => r.doc.frontMatter);
  const store = openStore(storePath());
  try {
    const views = roleViews(store, { ...w, preferences: view.preferences, brief: profile.roles.length ? profileBrief(profile) : "", isOwnBoard, ...(opts.roleIds ? { roleIds: opts.roleIds } : {}) });
    const jobs = opts.roleIds ? opts.roleIds.map((id) => views.get(id)).filter((v) => v !== undefined) : wayInJobs(views.values(), { all: opts.all });
    const missing = (opts.roleIds ?? []).filter((id) => !views.has(id));
    const matcher = workspaceMatcher(store, { contacts, roles });
    const ways = jobs.map((v) => wayInForJob(store, v, { contacts, roles, matcher }));
    return { ways, contactsCount: contacts.length, missing };
  } finally {
    store.close();
  }
}

const personLine = (p: JobWayIn["people"][number]) =>
  `    ${p.name}${p.position ? `, ${p.position}` : ""} (${p.company}${p.match === "ask" ? `: maybe the same company as ${p.matches}? ask, then contacts same|different` : p.why === "score" ? `, matched to ${p.matches}` : ""})[${p.id}: ${p.closeness}${p.how ? `, ${p.how}` : ""}]`;

export async function pathsCommand(args: string[], f: Flags, out: Out): Promise<void> {
  const w = who();
  const ids = args.map((a) => Number.parseInt(a, 10));
  if (ids.some((n) => !(n > 0))) throw new SourceError("usage: ojs jobs paths [<id>…] [--all]: the job's roleId, from jobs list");
  const r = await waysIn(w, { ...(ids.length ? { roleIds: ids } : {}), all: f.all });
  if (r.missing.length) throw new SourceError(`job ${r.missing.join(", ")} isn't one this search has found (jobs list --json gives each job's roleId)`);
  const source = { contacts: r.contactsCount };
  const findThem = "For each job, start with the link to the people they're connected to there: they open it in their own browser and say who they know and how well; save only the ones they choose with contacts add (from: linkedin). Ask one job at a time.";
  const unsure = r.ways.flatMap((x) => x.people).filter((p) => p.closeness === "unsure").length;
  const asks = [...new Set(r.ways.flatMap((x) => x.people.filter((p) => p.match === "ask").map((p) => `"${p.company}" / "${p.matches}"`)))];
  const askNames = asks.length ? `First ask whether these are the same company, one pair at a time: ${asks.join("; ")}. Settle each with contacts same|different. ` : "";
  const question = askNames + (unsure ? `Ask how well they know each saved contact marked unsure (${CLOSENESS_IDS.filter((c) => c !== "unsure").map((c) => `${c}: ${CLOSENESS[c]}`).join("; ")}), one at a time, then update them with contacts add and their id.` : "") + findThem;

  if (!ids.length) {
    const jobs = r.ways.map((x) => ({ roleId: x.roleId, title: x.title, company: x.company, band: x.band ?? null, saved: x.saved, people: x.people.length, boomerang: x.boomerang.length > 0 }));
    const lines = r.ways.length
      ? [
          `${r.ways.length} job${r.ways.length === 1 ? "" : "s"} worth a way in (saved, strong or good):`,
          ...r.ways.map((x) => `  ${x.roleId}  ${x.title} at ${x.company}${x.saved ? " (saved)" : x.band ? ` (${x.band})` : ""}: ${x.people.length ? `knows ${x.people.length}` : "no one saved yet"}${x.boomerang.length ? ", worked there before" : ""}`),
          "",
          "Every job has people-search links, starting with the people they're connected to there: ojs jobs paths <id>.",
        ]
      : ["No saved, strong or good jobs yet. Save the ones they'd apply to first (jobs save)."];
    return out(lines.join("\n"), { search: w, ...source, jobs, question });
  }

  const lines: string[] = [];
  for (const x of r.ways) {
    lines.push(`${x.title} at ${x.company}${x.band ? ` (${x.band}${x.saved ? ", saved" : ""})` : x.saved ? " (saved)" : ""}. A way in doesn't change the band.`);
    if (x.boomerang.length) lines.push("  You've worked here before:", ...x.boomerang.map((b) => `    ${b.employer}, ${b.years}: ${b.titles.join(", ")}`));
    lines.push(x.people.length ? "  Saved contacts there:" : "  No saved contacts there yet: start with the first link to see who you're connected to.", ...x.people.map(personLine));
    lines.push("  Search links (open them yourself; nothing is fetched):", ...x.links.map((l) => `    ${l.label}: ${l.url}`), "");
  }
  out(lines.join("\n"), {
    search: w,
    ...source,
    jobs: r.ways,
    approaches: { ...APPROACHES, note: "a recruiter: a short note naming the job and one line of evidence", chat: "a peer: ask about the team or the work, not for a job", intro: "ask the connection you share for an introduction" },
    limits: MESSAGE_LIMITS,
    question,
  });
}

async function inputText(f: Flags): Promise<string> {
  const text = f.yaml ?? (f.file ? await readFile(f.file, "utf8").catch(() => { throw new SourceError(`couldn't read ${f.file}`); }) : undefined);
  if (!text) throw new SourceError('usage: ojs contacts add --yaml "[{name, company, position, url, closeness, how}]" | --file <path>');
  return text;
}

export async function contactsCommand(rest: string[], f: Flags, out: Out): Promise<void> {
  const [sub, ...args] = rest;
  const pdir = personDir();
  switch (sub) {
    case undefined:
    case "list": {
      const contacts = await loadContacts(pdir);
      const lines = contacts.length
        ? contacts.map((c) => `  ${c.id.padEnd(20)} ${c.name}${c.position ? `, ${c.position}` : ""}${c.company ? ` at ${c.company}` : ""} (${c.closeness}${c.how ? `: ${c.how}` : ""})`)
        : ["No contacts saved. They're saved one by one, only the people chosen: ojs jobs paths <id> links to the people they're connected to at a job."];
      return out(lines.join("\n"), { file: contactsPath(pdir), contacts, closeness: CLOSENESS });
    }
    case "add": {
      const inputs = parseContactInputs(await inputText(f));
      const r = await addContacts(pdir, inputs);
      const lines = [...r.added.map((c) => `Saved ${c.name} (${c.id}).`), ...r.changed.map((c) => `Changed ${c.name} (${c.id}).`)];
      return out(lines.join("\n"), { file: contactsPath(pdir), ...r });
    }
    case "forget": {
      if (!args.length) throw new SourceError("usage: ojs contacts forget <id> [<id>…]");
      const r = await forgetContacts(pdir, args);
      const lines = [...r.forgotten.map((c) => `Forgot ${c.name}.`), ...r.unknown.map((id) => `No contact "${id}".`)];
      return out(lines.join("\n"), r);
    }
    case "same":
    case "different": {
      if (args.length !== 2) throw new SourceError(`usage: ojs contacts ${sub} "<company name>" "<company name>" [--by agent]`);
      const by = f.by ?? "person";
      if (by !== "person" && by !== "agent") throw new SourceError("--by takes person or agent");
      const store = openStore(storePath());
      let r;
      try {
        r = settleNames(store, args[0]!, args[1]!, sub, by);
      } catch (e) {
        throw new SourceError((e as Error).message);
      } finally {
        store.close();
      }
      return out(`Noted: "${args[0]}" and "${args[1]}" are ${sub === "same" ? "the same company" : "different companies"}. Never asked again.`, r);
    }
    case "check": {
      const text = f.text?.join("\n") ?? args.join(" ");
      if (!text.trim()) throw new SourceError('usage: ojs contacts check --text "<draft>"');
      const r = checkLength(text);
      const lines = [`${r.length} characters.`, ...Object.entries(MESSAGE_LIMITS).map(([k, v]) => `  ${r.fits[k as keyof typeof MESSAGE_LIMITS] ? "fits" : "too long for"} ${v.says} (${v.chars})`)];
      return out(lines.join("\n"), { ...r, limits: MESSAGE_LIMITS });
    }
    default:
      throw new SourceError(`unknown subcommand "contacts ${sub}". Run \`ojs help\`.`);
  }
}
