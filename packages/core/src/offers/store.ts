/**
 * Every open offer a person has, across all their searches: an offer is
 * real wherever it came from, so a counter can mention one recorded in
 * another search, and `offer compare` sets them side by side.
 */
import { existsSync } from "node:fs";
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { APPLICATIONS_DIR, applications } from "../apply/store.ts";
import { type Tracked, tracked } from "../apply/track.ts";
import { roleWithAds } from "../jobs/adtext.ts";
import { openStore, storePath } from "../jobs/store.ts";
import { preferencesFor } from "../people.ts";
import type { OfferIn } from "./compare.ts";
import type { OfferDraftContext } from "./drafts.ts";

export interface OpenOffer extends OfferIn {
  search: string;
  dir: string;
}

/** Open offers (an offer recorded, the application not ended), across every search. */
export async function openOffers(personDir: string, o: { store?: string } = {}): Promise<OpenOffer[]> {
  const root = join(personDir, APPLICATIONS_DIR);
  let searches: string[] = [];
  try {
    searches = (await readdir(root, { withFileTypes: true })).filter((d) => d.isDirectory()).map((d) => d.name).sort();
  } catch {
    return [];
  }
  const path = o.store ?? storePath();
  const store = existsSync(path) ? openStore(path) : undefined;
  try {
    const out: OpenOffer[] = [];
    for (const search of searches) {
      for (const a of await applications(personDir, search)) {
        const t = await tracked(a.dir);
        if (t.state !== "offer" || !t.offer) continue;
        const r = store ? roleWithAds(store, a.roleId) : undefined;
        out.push({
          roleId: a.roleId,
          company: r?.company ?? a.folder.replace(/^\d+-/, ""),
          title: r?.title ?? "",
          search,
          dir: a.dir,
          at: t.offer.at,
          ...(t.offer.deadline ? { deadline: t.offer.deadline } : {}),
          ...(t.offer.terms ? { terms: t.offer.terms } : {}),
        });
      }
    }
    return out;
  } finally {
    store?.close();
  }
}

/**
 * What an offer note is checked against: offers recorded elsewhere (the only
 * ones it may mention), this offer's terms, and their numbers and current
 * pay from preferences.
 */
export async function offerDraftContext(personDir: string, searchFolder: string | null, roleId: number, t: Tracked, o: { store?: string } = {}): Promise<OfferDraftContext> {
  const competing = (await openOffers(personDir, o)).filter((x) => x.roleId !== roleId).map((x) => ({ company: x.company, title: x.title }));
  const { preferences } = await preferencesFor(personDir, searchFolder);
  return { competing, ...(t.offer?.terms ? { terms: t.offer.terms } : {}), ...(preferences.salary ? { salary: preferences.salary } : {}) };
}
