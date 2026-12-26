/**
 * What an employer told the person about a job: the pay the ad left out, whether
 * there are nights. Kept for one search, in the person's words, and read beside
 * the ad when the job is judged, never as the ad's own words. Pay that can be
 * read for sure is compared by code, so it counts at once, with no AI.
 */
import { createHash } from "node:crypto";
import { parse as parseYaml } from "yaml";
import type { Preferences } from "../preferences.ts";
import type { BoardSays } from "./boardsays.ts";
import { isPayPriority, payValue } from "./combine.ts";
import type { Pay } from "./job.ts";
import { rootRole } from "./same.ts";
import { SourceError } from "./source.ts";
import { readPay } from "./sources/remotive.ts";
import type { Store } from "./store.ts";

export interface Told {
  /** What it's about: a priority ("growth"), a rule ("No nights"), or anything else. */
  about: string;
  /** What they were told, in their words. */
  said: string;
  at: string;
}

export const TOLD_MAX = 20;
const ABOUT_MAX = 200;
const SAID_MAX = 1000;

const line = (s: string) => s.replace(/\s+/g, " ").trim();
const parse = (raw: string | null | undefined): Told[] => (raw ? (JSON.parse(raw) as Told[]) : []);

type Who = { person: string; search: string };

/** What this search was told about each of its jobs, by role. */
export function allTold(store: Store, w: Who): Map<number, Told[]> {
  const rows = store.db.prepare("SELECT role_id, told FROM search_roles WHERE person = ? AND search = ? AND told IS NOT NULL").all(w.person, w.search) as { role_id: number; told: string }[];
  return new Map(rows.map((r) => [r.role_id, parse(r.told)]));
}

export const toldFor = (store: Store, w: Who, roleId: number): Told[] => allTold(store, w).get(rootRole(store, roleId)) ?? [];

/** Adds what they were told, by what it's about; the same thing again replaces it, and null or nothing takes it away. */
export function saveTold(store: Store, w: Who, roleId: number, given: Record<string, string | null>, now: Date = new Date()): Told[] {
  const id = rootRole(store, roleId);
  if (!store.db.prepare("SELECT 1 FROM search_roles WHERE person = ? AND search = ? AND role_id = ?").get(w.person, w.search, id)) throw new SourceError(`job ${roleId} isn't one this search has found`);
  const key = (s: string) => line(s).toLowerCase();
  const kept = new Map(toldFor(store, w, id).map((t) => [key(t.about), t]));
  for (const [rawAbout, rawSaid] of Object.entries(given)) {
    const [about, said] = [line(rawAbout), line(rawSaid ?? "")];
    if (!about) throw new SourceError("say what it's about: pay, hours, a rule");
    if (about.length > ABOUT_MAX) throw new SourceError(`keep what it's about under ${ABOUT_MAX} characters`);
    if (said.length > SAID_MAX) throw new SourceError(`keep what they said about ${about} under ${SAID_MAX.toLocaleString("en-GB")} characters`);
    if (!said) kept.delete(key(about));
    else if (kept.get(key(about))?.said !== said) kept.set(key(about), { about, said, at: now.toISOString() });
  }
  if (kept.size > TOLD_MAX) throw new SourceError(`at most ${TOLD_MAX} things about one job`);
  const told = [...kept.values()];
  store.db.prepare("UPDATE search_roles SET told = ? WHERE person = ? AND search = ? AND role_id = ?").run(told.length ? JSON.stringify(told) : null, w.person, w.search, id);
  return told;
}

/** What the agent hands over: `{pay: "£60,000 a year", growth: "…"}`. */
export function parseTold(input: string): Record<string, string | null> {
  let raw: unknown;
  try {
    raw = parseYaml(input);
  } catch (e) {
    throw new SourceError(`that isn't valid YAML or JSON: ${(e as Error).message}`);
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw) || Object.values(raw).some((v) => v !== null && typeof v === "object")) throw new SourceError('give what they said by what it\'s about: {pay: "£60,000 a year", growth: "…"}');
  return Object.fromEntries(Object.entries(raw).map(([k, v]) => [k, v === null ? null : String(v)]));
}

const payItem = (told: Told[]) => told.find((t) => isPayPriority(t.about));
/** The pay they were told, when it has a figure and its period. */
export function toldPay(told: Told[]): Pay | undefined {
  const p = readPay(payItem(told)?.said ?? "");
  return p?.period ? p : undefined;
}

/** What's known beside the ad's text, with what they were told added. */
export function withTold(board: BoardSays, told: Told[]): BoardSays {
  if (!told.length) return board;
  const pay = toldPay(told);
  return { ...board, told: { says: told.map(({ about, said }) => ({ about, said })), ...(pay ? { pay: { value: pay, said: payItem(told)!.said } } : {}) } };
}

/** Changes when something the AI has to read changes: not pay that code can compare with theirs. "" when there's nothing. */
export function toldHash(told: Told[], salary: Preferences["salary"]): string {
  const p = toldPay(told);
  const byCode = p && payValue({ ...p, period: p.period! }, salary).value !== undefined;
  const read = told.filter((t) => !(byCode && isPayPriority(t.about))).map((t) => [t.about, t.said]).sort();
  return read.length ? createHash("sha256").update(JSON.stringify(read)).digest("hex").slice(0, 12) : "";
}
