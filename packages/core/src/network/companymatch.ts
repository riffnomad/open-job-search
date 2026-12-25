/**
 * Is a contact's company the job's company? Names are written differently
 * in a contact, a job ad and a profile ("Northwind", "Northwind Labs
 * Ltd", "Northwind Technologies"), so there's no rule that settles every pair.
 *
 * How we decide, from record linkage (Fellegi & Sunter, with term-frequency
 * weights; Cohen, Ravikumar & Fienberg 2003 found rarity-weighted word
 * matching best for names):
 *
 * 1. **Words weigh what their rarity says.** How often each word appears
 *    is counted across the company names this workspace has seen (the job
 *    store, saved contacts, their own employers). A word many companies share ("Labs" in
 *    a tech search, "Care" in a nursing one) is weak evidence; a rare one
 *    ("Northwind") is strong. No hand-written list of filler words: the
 *    counts adapt to the field.
 * 2. **One score**: the weight of the words both names share, out of the
 *    weight of all their words. A rare word in only one name pulls it down,
 *    which keeps "Epic Games" and "Epic Systems" apart. Words a letter or two
 *    apart ("Organisation", "Organization") count as nearly shared.
 * 3. **Three outcomes**: `same` (the same name once tidied, a pair the
 *    person settled, or a high score where one name's words all sit inside
 *    the other's and the other's extra words are common here), `ask` (in between, or when each name has words of its
 *    own: the person decides), or no match (including when the names share
 *    only common words, not the rarest word of either).
 *    Below TRUST_COUNTS_FROM names seen, counts say too little: every pair
 *    sharing a word is asked about.
 * 4. **The person settles a pair once, and it's remembered** (`settleNames`):
 *    asked again never. A "different" pair never matches.
 *
 * Code only, no AI, nothing fetched.
 */
import { companyNameKey } from "../jobs/companies.ts";
import type { Store } from "../jobs/store.ts";

/** At or above, when one name's words are all in the other: the same company. Set from the labelled pairs in the tests. */
export const SAME_AT = 0.6;
/** Fewer company names than this, and word counts say too little: pairs that share a word are asked about, never decided by score. */
export const TRUST_COUNTS_FROM = 50;
/** A word is common here when at least this many company names use it (or 1% of them, if more). */
export const COMMON_IN = 4;
/** At or above (and below SAME_AT): worth asking the person. Below: no match. */
export const ASK_AT = 0.3;

export type MatchOutcome = "same" | "ask";

export interface CompanyMatch {
  outcome: MatchOutcome;
  /** 0 to 1: the share of the names' weight they have in common. 1 for a name or a verdict. */
  score: number;
  /** Why: the same name once tidied, a verdict the person gave, or the score. */
  why: "name" | "settled" | "score";
  /** The name it matched, as written. */
  as: string;
}

/** How many company names each word appears in, across the names this workspace has seen. */
export interface NameStats {
  names: number;
  counts: Map<string, number>;
}

const wordsOf = (name: string) => [...new Set(companyNameKey(name).split(" ").filter(Boolean))];

/** Word counts from company names: each distinct name counted once. */
export function nameStats(names: Iterable<string | undefined>): NameStats {
  const seen = new Set<string>();
  const counts = new Map<string, number>();
  for (const n of names) {
    const key = n ? companyNameKey(n) : "";
    if (!key || seen.has(key)) continue;
    seen.add(key);
    for (const w of wordsOf(n!)) counts.set(w, (counts.get(w) ?? 0) + 1);
  }
  return { names: seen.size, counts };
}

/** Many company names here use it: it says what kind of company, not which one. */
export function isCommonWord(stats: NameStats, word: string): boolean {
  return (stats.counts.get(word) ?? 0) >= Math.max(COMMON_IN, stats.names * 0.01);
}

/** A word's weight: rarer is heavier. Smoothed so a word seen nowhere still has a finite weight. */
export function wordWeight(stats: NameStats, word: string): number {
  return Math.log((stats.names + 1) / ((stats.counts.get(word) ?? 0) + 0.5));
}

/** Jaro-Winkler similarity, 0 to 1. */
export function jaroWinkler(a: string, b: string): number {
  if (a === b) return 1;
  if (!a.length || !b.length) return 0;
  const range = Math.max(0, Math.floor(Math.max(a.length, b.length) / 2) - 1);
  const am = new Array<boolean>(a.length).fill(false);
  const bm = new Array<boolean>(b.length).fill(false);
  let matches = 0;
  for (let i = 0; i < a.length; i++) {
    for (let j = Math.max(0, i - range); j < Math.min(b.length, i + range + 1); j++) {
      if (bm[j] || a[i] !== b[j]) continue;
      am[i] = bm[j] = true;
      matches++;
      break;
    }
  }
  if (!matches) return 0;
  let t = 0;
  for (let i = 0, j = 0; i < a.length; i++) {
    if (!am[i]) continue;
    while (!bm[j]) j++;
    if (a[i] !== b[j]) t++;
    j++;
  }
  const jaro = (matches / a.length + matches / b.length + (matches - t / 2) / matches) / 3;
  let prefix = 0;
  while (prefix < Math.min(4, a.length, b.length) && a[prefix] === b[prefix]) prefix++;
  return jaro + prefix * 0.1 * (1 - jaro);
}

/** Two words a letter or two apart count as nearly the same: only longer words, where a typo is likelier than a different name. */
const NEAR = 0.93;
function wordSimilarity(a: string, b: string): number {
  if (a === b) return 1;
  if (a.length < 5 || b.length < 5) return 0;
  const s = jaroWinkler(a, b);
  return s >= NEAR ? s : 0;
}

export interface NameComparison {
  /** 0 to 1: the weight of the words both names share, out of the weight of all their words. */
  score: number;
  /** Every word of one name is in the other, and the other's extra words are common here ("Calder" and "The Calder Group"). */
  contained: boolean;
  /** The rarest word of at least one name is shared. Without it, two names only share common words. */
  rarestShared: boolean;
}

/** How two names compare, weighted by how rare each word is. */
export function compareNames(stats: NameStats, a: string, b: string): NameComparison {
  const wa = wordsOf(a);
  const wb = wordsOf(b);
  if (!wa.length || !wb.length) return { score: 0, contained: false, rarestShared: false };
  const weight = (w: string) => wordWeight(stats, w);
  const total = [...wa, ...wb].reduce((s, w) => s + weight(w), 0);
  // Pair each word with its most similar word in the other name, best pairs first, each word used once.
  const pairs = wa.flatMap((x) => wb.map((y) => ({ x, y, sim: wordSimilarity(x, y) }))).filter((p) => p.sim > 0).sort((p, q) => q.sim - p.sim);
  const usedA = new Set<string>();
  const usedB = new Set<string>();
  let shared = 0;
  for (const p of pairs) {
    if (usedA.has(p.x) || usedB.has(p.y)) continue;
    usedA.add(p.x);
    usedB.add(p.y);
    shared += p.sim * (weight(p.x) + weight(p.y));
  }
  const rarest = (ws: string[]) => ws.reduce((r, w) => (weight(w) > weight(r) ? w : r));
  return {
    score: total > 0 ? shared / total : 0,
    contained: (usedA.size === wa.length && wb.every((w) => usedB.has(w) || isCommonWord(stats, w))) || (usedB.size === wb.length && wa.every((w) => usedA.has(w) || isCommonWord(stats, w))),
    rarestShared: usedA.has(rarest(wa)) || usedB.has(rarest(wb)),
  };
}

/** The score alone (see compareNames). */
export function nameScore(stats: NameStats, a: string, b: string): number {
  return compareNames(stats, a, b).score;
}

/** The key for a pair of names, in a fixed order. */
export function namePairKey(a: string, b: string): [string, string] {
  const [x, y] = [companyNameKey(a), companyNameKey(b)];
  return x < y ? [x, y] : [y, x];
}

export type NameVerdicts = ReadonlyMap<string, "same" | "different">;
const verdictKey = (a: string, b: string) => namePairKey(a, b).join("\u0000");

/** Every pair of company names the person has settled. */
export function nameVerdicts(store: Store): Map<string, "same" | "different"> {
  const rows = store.db.prepare("SELECT a, b, verdict FROM company_name_verdicts").all() as { a: string; b: string; verdict: "same" | "different" }[];
  return new Map(rows.map((r) => [`${r.a}\u0000${r.b}`, r.verdict]));
}

/** The person's answer: two company names are the same company, or different ones. Kept for everyone in the workspace. */
export function settleNames(store: Store, a: string, b: string, verdict: "same" | "different", by: "person" | "agent" = "person", now = new Date()): { a: string; b: string; verdict: "same" | "different" } {
  const [x, y] = namePairKey(a, b);
  if (!x || !y) throw new Error("both company names need some letters or numbers");
  if (x === y) throw new Error(`"${a}" and "${b}" are already the same name once tidied`);
  store.db
    .prepare("INSERT INTO company_name_verdicts (a, b, verdict, by, at) VALUES (?, ?, ?, ?, ?) ON CONFLICT (a, b) DO UPDATE SET verdict = excluded.verdict, by = excluded.by, at = excluded.at")
    .run(x, y, verdict, by, now.toISOString());
  return { a: x, b: y, verdict };
}

/** Takes back an answer about two company names, so it can be asked again. */
export function unsettleNames(store: Store, a: string, b: string): boolean {
  return store.db.prepare("DELETE FROM company_name_verdicts WHERE a = ? AND b = ?").run(...namePairKey(a, b)).changes > 0;
}

export interface CompanyMatcher {
  /** How one name matches another, or undefined for no match. */
  match(name: string, other: string): CompanyMatch | undefined;
  /** The best match between a name and any of a company's names. */
  best(name: string, names: readonly string[]): CompanyMatch | undefined;
}

const RANK = { name: 0, settled: 0, score: 1 } as const;

export function companyMatcher(stats: NameStats, verdicts: NameVerdicts = new Map()): CompanyMatcher {
  const match = (name: string, other: string): CompanyMatch | undefined => {
    const ka = companyNameKey(name);
    const kb = companyNameKey(other);
    if (!ka || !kb) return undefined;
    if (ka === kb || ka.replace(/ /g, "") === kb.replace(/ /g, "")) return { outcome: "same", score: 1, why: "name", as: other };
    const v = verdicts.get(verdictKey(name, other));
    if (v === "different") return undefined;
    if (v === "same") return { outcome: "same", score: 1, why: "settled", as: other };
    const c = compareNames(stats, name, other);
    const score = Math.round(c.score * 100) / 100;
    if (stats.names < TRUST_COUNTS_FROM) return score > 0 ? { outcome: "ask", score, why: "score", as: other } : undefined;
    if (!c.rarestShared) return undefined;
    if (score >= SAME_AT && c.contained) return { outcome: "same", score, why: "score", as: other };
    if (score >= ASK_AT) return { outcome: "ask", score, why: "score", as: other };
    return undefined;
  };
  return {
    match,
    best(name, names) {
      let best: CompanyMatch | undefined;
      for (const n of names) {
        const m = match(name, n);
        if (!m) continue;
        // A "different" verdict for any of the company's names rules the company out.
        if (!best || m.score > best.score || (m.score === best.score && RANK[m.why] < RANK[best.why])) best = m;
      }
      if (best && names.some((n) => verdicts.get(verdictKey(name, n)) === "different") && best.why !== "settled" && best.why !== "name") return undefined;
      return best;
    },
  };
}
