/**
 * A calendar file (.ics, RFC 5545) for one thing on an application, such as a
 * booked stage or the day an offer must be answered by, for the person to open in
 * their own calendar. Times are written without a zone, so 10:00 is 10:00
 * wherever the calendar is, which is how the person gave it. Code only.
 */
import { createHash } from "node:crypto";
import { addDays } from "./due.ts";

export interface CalendarEntry {
  /** What it's about, the same each time, so a calendar that can will update the entry instead of adding another. */
  key: string;
  title: string;
  /** YYYY-MM-DD for the whole day, or YYYY-MM-DDTHH:MM. */
  on: string;
  details?: string;
  /** It doesn't take up the day: a deadline. */
  free?: boolean;
  /** Goes up as the application changes. */
  revision?: number;
}

/** How long an entry lasts when nobody said: an hour. */
const MINUTES = 60;

const text = (s: string) => s.replace(/\r\n?/g, "\n").replace(/[\\;,]/g, (c) => `\\${c}`).replace(/\n/g, "\\n").replace(/[\u0000-\u001f\u007f]/g, "");

/** Lines are 75 bytes at most; a longer one carries on after a space, never inside a letter. */
function fold(line: string): string {
  const out: string[] = [];
  let part = "";
  let size = 0;
  for (const ch of line) {
    const n = Buffer.byteLength(ch);
    if (size + n > 75) {
      out.push(part);
      part = " ";
      size = 1;
    }
    part += ch;
    size += n;
  }
  return [...out, part].join("\r\n");
}

export function calendarFile(e: CalendarEntry, now: Date = new Date()): string {
  const stamp = (d: Date) => `${d.toISOString().replace(/[-:]/g, "").slice(0, 15)}`;
  const when = e.on.length > 10 ? [`DTSTART:${stamp(new Date(`${e.on}:00Z`))}`, `DTEND:${stamp(new Date(Date.parse(`${e.on}:00Z`) + MINUTES * 60_000))}`] : [`DTSTART;VALUE=DATE:${e.on.replace(/-/g, "")}`, `DTEND;VALUE=DATE:${addDays(e.on, 1).replace(/-/g, "")}`];
  return [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//open-job-search//ojs//EN",
    "BEGIN:VEVENT",
    `UID:${createHash("sha256").update(e.key).digest("hex").slice(0, 32)}@ojs`,
    `DTSTAMP:${stamp(now)}Z`,
    `SEQUENCE:${e.revision ?? 0}`,
    ...when,
    `SUMMARY:${text(e.title)}`,
    ...(e.details ? [`DESCRIPTION:${text(e.details)}`] : []),
    ...(e.free ? ["TRANSP:TRANSPARENT"] : []),
    "END:VEVENT",
    "END:VCALENDAR",
    "",
  ]
    .map(fold)
    .join("\r\n");
}
