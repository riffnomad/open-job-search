import { allCompanies, BOARD_SOURCES, type Company, companyHiring, companyJobs, findCompanies, openStore, SourceError, storePath } from "@ojs/core";

type Out = (human: string, data: unknown) => void;

export const COMPANIES_HELP = `Companies (a profile for every company the job sources mention):
  companies                       Every company met so far, most open jobs first: where its jobs are listed,
                                  and its boards at hiring systems. --limit <n> caps the list
  company <name>                  One company: the names it goes by, its boards and pages, when it was first
                                  and last seen, and its jobs (--closed adds the ones that have closed).
                                  Its own board can then be read directly with jobs fetch
`;

interface Flags {
  limit?: string;
  closed?: boolean;
}

/** The pages a company's keys stand for, and how to read its boards. */
function where(c: Company): { boards: { source: string; board: string; fetch: string }[]; pages: { source: string; url: string }[] } {
  const boards = c.keys.filter((k) => BOARD_SOURCES[k.kind]).map((k) => ({ source: k.kind, board: k.value, fetch: `ojs jobs fetch ${k.kind} ${k.value}` }));
  const pages = c.keys.filter((k) => k.kind === "linkedin").map((k) => ({ source: k.kind, url: `https://www.linkedin.com/company/${k.value}` }));
  return { boards, pages };
}

const day = (iso: string) => iso.slice(0, 10);

async function companiesList(f: Flags, out: Out): Promise<void> {
  const limit = f.limit ? Number.parseInt(f.limit, 10) : undefined;
  if (limit !== undefined && !(limit > 0)) throw new SourceError("--limit takes a number above 0");
  const store = openStore(storePath());
  try {
    const hiring = companyHiring(store);
    const list = allCompanies(store)
      .map((c) => ({ c, h: hiring.get(c.id) ?? { companyId: c.id, openJobs: 0, closedJobs: 0, sources: [] } }))
      .sort((a, b) => b.h.openJobs - a.h.openJobs || a.c.name.localeCompare(b.c.name));
    const shown = limit ? list.slice(0, limit) : list;
    const rows = shown.map(({ c, h }) => ({ slug: c.slug, name: c.name, ...(c.names.length > 1 ? { alsoCalled: c.names.filter((n) => n !== c.name) } : {}), openJobs: h.openJobs, closedJobs: h.closedJobs, listedOn: h.sources, boards: where(c).boards.map((b) => `${b.source}:${b.board}`), firstSeen: c.firstSeen, lastSeen: c.lastSeen }));
    const human = list.length
      ? [
          `${list.length} compan${list.length === 1 ? "y" : "ies"} met so far${shown.length < list.length ? ` (the first ${shown.length})` : ""}:`,
          "",
          ...rows.map((r) => `  ${r.name.padEnd(28)} ${String(r.openJobs).padStart(4)} open  ${r.listedOn.join(", ") || "none open"}${r.boards.length ? `  (board: ${r.boards.join(", ")})` : ""}`),
          "",
          "One company: ojs company <name>",
        ]
      : ["No companies yet: jobs fetch, jobs search and jobs from create one for each company they meet."];
    out(human.join("\n"), { total: list.length, shown: rows.length, companies: rows });
  } finally {
    store.close();
  }
}

async function companyShow(name: string | undefined, f: Flags, out: Out): Promise<void> {
  if (!name?.trim()) throw new SourceError("usage: ojs company <name>. ojs companies lists them");
  const store = openStore(storePath());
  try {
    const found = findCompanies(store, name);
    if (!found.length) throw new SourceError(`no company called "${name}" yet. ojs companies lists the ones met so far`);
    // One name for several companies (two "Atlas" with different boards): say which is which.
    const exact = found.filter((c) => c.slug === name.trim().toLowerCase());
    const picked = exact.length === 1 ? exact : found;
    if (picked.length > 1) {
      const options = picked.map((c) => ({ slug: c.slug, name: c.name, boards: where(c).boards.map((b) => `${b.source}:${b.board}`) }));
      return out(
        [`${picked.length} companies go by "${name}". Pick one by its short name:`, ...options.map((o) => `  ojs company ${o.slug}${o.boards.length ? `  (board: ${o.boards.join(", ")})` : ""}`)].join("\n"),
        { ambiguous: true, companies: options },
      );
    }
    const c = picked[0]!;
    // Picked by short name while others share its name: say so, so the other isn't missed.
    const others = found.filter((o) => o.id !== c.id).map((o) => o.slug);
    const h = companyHiring(store, [c.id]).get(c.id) ?? { companyId: c.id, openJobs: 0, closedJobs: 0, sources: [] };
    const jobs = companyJobs(store, c.id, { closed: !!f.closed });
    const { boards, pages } = where(c);
    const human = [
      c.name,
      ...(c.names.length > 1 ? [`  Also seen as: ${c.names.filter((n) => n !== c.name).join(", ")}`] : []),
      `  First seen ${day(c.firstSeen)}, last seen ${day(c.lastSeen)}`,
      `  ${h.openJobs} open job${h.openJobs === 1 ? "" : "s"}${h.sources.length ? ` (listed on ${h.sources.join(", ")})` : ""}${h.closedJobs ? `, ${h.closedJobs} closed` : ""}`,
      ...boards.map((b) => `  Its board on ${b.source}: ${b.fetch}`),
      ...pages.map((p) => `  ${p.source}: ${p.url}`),
      ...(boards.length ? [] : ["  Its own board isn't known yet: jobs come from job boards only."]),
      ...(others.length ? [`  Another company goes by this name too: ${others.map((o) => `ojs company ${o}`).join(", ")}`] : []),
      "",
      ...jobs.flatMap((j) => [
        `  ${j.title}${j.closedAt ? `  (closed ${day(j.closedAt)})` : ""}`,
        `      ${[...new Set(j.ads.flatMap((a) => a.locations))].slice(0, 3).join("; ") || "no location given"} · ${[...new Set(j.ads.map((a) => a.source))].join(", ")} · found ${day(j.firstSeen)}`,
        `      ${j.ads[0]!.url}`,
      ]),
    ];
    out(human.join("\n").trimEnd(), {
      slug: c.slug,
      name: c.name,
      names: c.names,
      ...(c.logo ? { logo: c.logo } : {}),
      firstSeen: c.firstSeen,
      lastSeen: c.lastSeen,
      boards,
      pages,
      openJobs: h.openJobs,
      closedJobs: h.closedJobs,
      listedOn: h.sources,
      ...(others.length ? { sameNameAs: others } : {}),
      jobs,
    });
  } finally {
    store.close();
  }
}

export async function companiesCommand(cmd: "companies" | "company", rest: string[], f: Flags, out: Out): Promise<void> {
  return cmd === "companies" ? companiesList(f, out) : companyShow(rest.join(" "), f, out);
}
