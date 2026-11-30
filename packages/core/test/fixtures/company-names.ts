/**
 * Made-up company names, for testing how company names are matched: a
 * workspace's worth of names, with the generic words real names share
 * ("Labs", "Health", "Group"…) about as often as a job search meets them.
 * And pairs labelled by hand: the same company, different companies, or
 * honestly unclear from the names alone.
 */
const DISTINCT = "northwind brightwater kestrel quillon halcyon marlowe tamsin orrery calder vantor ellery fenwick ashgrove pellucid corvane briar lumen sorrel tidewell oakhurst ravelin stannard wexley yarrow zephyra albion bramley cinder drover emberly".split(" ");
const GENERIC = ["labs", "technologies", "health", "group", "solutions", "systems", "care", "digital", "consulting", "services", "partners", "software", "bank", "trust", "studio", "energy", "games", "analytics", "logistics", "media"];
// How many names each generic word appears in, roughly as often as job searches meet them.
const SPREAD: Record<string, number> = { labs: 9, technologies: 10, health: 9, group: 12, solutions: 10, systems: 9, care: 7, digital: 8, consulting: 6, services: 8, partners: 5, software: 6, bank: 3, trust: 4, studio: 3, energy: 3, games: 2, analytics: 4, logistics: 3, media: 4 };

/** About 150 names: every distinctive word alone, then with generic words spread among them. */
export function workspaceNames(): string[] {
  const names = [...DISTINCT.map((d) => d[0]!.toUpperCase() + d.slice(1))];
  let i = 0;
  for (const g of GENERIC) {
    for (let n = 0; n < SPREAD[g]!; n++) {
      const d = DISTINCT[(i++ * 7) % DISTINCT.length]!;
      names.push(`${d} ${g}`);
    }
  }
  return names;
}

export const SAME: [string, string][] = [
  ["Northwind", "Northwind Labs"],
  ["Kestrel Analytics", "Kestrel Analytics Ltd"],
  ["North Wind Labs", "Northwind Labs"],
  ["Marlowe & Finch", "Marlowe and Finch"],
  ["Halcyon Organisation", "Halcyon Organization"],
  ["Quillon", "Quillon Software"],
  ["Brightwater Health", "Brightwater Health Group"],
  ["The Calder Group", "Calder"],
  ["Vantor Technologies", "Vantor"],
  ["Sorrel Health", "Sorrel Digital Health"],
];

export const DIFFERENT: [string, string][] = [
  ["Brightwater Health", "Clearwater Health"],
  ["Meta", "Metadata Co"],
  ["Red Cell Partners", "Red Rock Cell"],
  ["Ashgrove Care", "Oakhurst Care"],
  ["Epicore Games", "Epicore Systems"],
  ["Fenwick Bank", "Fenwick Energy"],
  ["Lumen Studio", "Lumen Logistics"],
];

/** Can't be told apart from the names alone: must be asked about, never decided. */
export const UNCLEAR: [string, string][] = [
  ["Northwind Technologies", "Northwind Labs"],
  ["Epicore", "Epicore Games"],
  ["Global Solutions", "Global Services"],
];
