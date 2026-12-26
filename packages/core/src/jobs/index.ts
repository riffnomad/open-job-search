import { sightingOf, type CompanySighting } from "./companies.ts";
import type { Job } from "./job.ts";
import type { AdDetails, BoardSource, SearchSource } from "./source.ts";
import { SourceError } from "./source.ts";
import { adzuna } from "./sources/adzuna.ts";
import { arbeitnow } from "./sources/arbeitnow.ts";
import { ashby } from "./sources/ashby.ts";
import { dice } from "./sources/dice.ts";
import { greenhouse } from "./sources/greenhouse.ts";
import { hackernews } from "./sources/hackernews.ts";
import { lever } from "./sources/lever.ts";
import { levelsfyi } from "./sources/levelsfyi.ts";
import { linkedin } from "./sources/linkedin.ts";
import { personio } from "./sources/personio.ts";
import { recruitee } from "./sources/recruitee.ts";
import { reed } from "./sources/reed.ts";
import { remoteok } from "./sources/remoteok.ts";
import { remotive } from "./sources/remotive.ts";
import { smartrecruiters } from "./sources/smartrecruiters.ts";
import { teamtailor } from "./sources/teamtailor.ts";
import { usajobs } from "./sources/usajobs.ts";
import { workable } from "./sources/workable.ts";
import { workday } from "./sources/workday.ts";

export * from "./job.ts";
export * from "./html.ts";
export * from "./source.ts";
export * from "./judge.ts";
export * from "./xml.ts";
export * from "./mcp.ts";
export * from "./handed.ts";
export * from "./pasted.ts";
export * from "./told.ts";
export * from "./store.ts";
export * from "./companies.ts";
export * from "./saved.ts";
export * from "./same.ts";
export * from "./adtext.ts";
export * from "./quotes.ts";
export * from "./facts.ts";
export * from "./agency.ts";
export * from "./boardsays.ts";
export * from "./fit.ts";
export * from "./combine.ts";
export * from "./rolefacts.ts";
export * from "./searchfit.ts";
export * from "./triage.ts";
export * from "./check.ts";
export * from "./plan.ts";
export * from "./searchcompanies.ts";
export * from "./companysite.ts";
export { LEVELSFYI_CREDIT, lookUpPay, splitLevel, type CompanyPay, type LevelPay, type PayAnswer, type PayQuestion } from "./sources/levelsfyi.ts";
export { adzuna, arbeitnow, ashby, dice, greenhouse, hackernews, lever, levelsfyi, linkedin, personio, recruitee, reed, remoteok, remotive, smartrecruiters, teamtailor, usajobs, workable, workday };

/** Every hiring system we can read, by id. */
export const BOARD_SOURCES: Record<string, BoardSource> = { greenhouse, ashby, lever, smartrecruiters, workable, personio, recruitee, teamtailor, workday };

/**
 * Every job board we can search, by id. Searched by words and place across
 * many companies, unlike hiring systems, which are read one company at a time.
 */
export const SEARCH_SOURCES: Record<string, SearchSource> = { adzuna, remotive, remoteok, arbeitnow, reed, usajobs, dice, levelsfyi, hackernews, linkedin };

/** What a job says about its company, knowing which sources are hiring systems (whose board names the company). */
export function companySighting(job: Job, seenAt: string): CompanySighting {
  return sightingOf(job, new Set(Object.keys(BOARD_SOURCES)), seenAt);
}

export function searchSource(id: string): SearchSource {
  const s = SEARCH_SOURCES[id.toLowerCase()];
  if (!s) throw new SourceError(`no job board called "${id}". Job boards: ${Object.keys(SEARCH_SOURCES).join(", ") || "none yet"}`);
  return s;
}

/**
 * Whether a job board can be searched: a board with `optIn` only once the
 * person has switched it on (`jobBoardsOn` in config).
 */
export function isSwitchedOn(source: SearchSource, on: readonly string[]): boolean {
  return !source.optIn || on.includes(source.id);
}

/** True for a hiring system: a company's own board, whose ads are the fullest. */
export const isOwnBoard = (source: string): boolean => !!BOARD_SOURCES[source];

/**
 * The details call for a source's ads, when it has one and may be used: a
 * source that's off until switched on (LinkedIn) only once it is.
 */
export function adDetailsFor(source: string, on: readonly string[]): AdDetails | undefined {
  const s = BOARD_SOURCES[source] ?? SEARCH_SOURCES[source];
  if (!s?.details) return undefined;
  if ("optIn" in s && !isSwitchedOn(s as SearchSource, on)) return undefined;
  return s.details;
}

export function boardSource(id: string): BoardSource {
  const s = BOARD_SOURCES[id.toLowerCase()];
  if (!s) throw new SourceError(`no source called "${id}". Sources: ${Object.keys(BOARD_SOURCES).join(", ")}`);
  return s;
}

/** Which source a link belongs to, and the board in it. */
export function sourceForLink(input: string): { source: BoardSource; board: string } | undefined {
  if (!/[./]/.test(input)) return undefined;
  for (const source of Object.values(BOARD_SOURCES)) {
    const board = source.parseBoard(input);
    if (board) return { source, board };
  }
  return undefined;
}
