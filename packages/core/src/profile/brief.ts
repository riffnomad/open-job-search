/**
 * The profile as the AI sees it when judging a job: experience, not the
 * person. Left out: name, contact details and links, and anything that hints
 * at age, gender or background without saying what they can do: graduation
 * and certification years, career breaks, calendar dates. Time in each role
 * is kept as a length ("4 years"), and how long ago it ended, because how
 * much and how recent is what a job asks about.
 *
 * AI judges, like people, rate the same experience differently when names
 * and ages change. Taking them out before the AI reads the profile is the
 * cheapest guard, and the counterfactual tests check it: the same profile
 * with another name, a career break or older dates must give the same bands.
 *
 * Its hash changes when anything in it changes, so a fit judged from an older
 * brief is judged again.
 */
import { createHash } from "node:crypto";
import type { Profile } from "./load.ts";
import { sectionBullets } from "./role-file.ts";
import { languageText, looseSkills } from "./schema.ts";

/** Sections that are notes for the interview, not experience. */
const SKIP = new Set(["To confirm", "Still to ask"]);

const monthsOf = (d: string): number => {
  const [y, m] = d.split("-");
  return Number(y) * 12 + (m ? Number(m) - 1 : 0);
};

function length(months: number): string {
  if (months < 1) return "under a month";
  if (months < 12) return `${months} month${months === 1 ? "" : "s"}`;
  const years = Math.round(months / 12);
  return `${years === 0 ? 1 : years} year${years === 1 ? "" : "s"}`;
}

/** "4 years, current" or "2 years, ended 3 years ago": no calendar dates. */
function span(start: string, end: string | undefined, now: Date): string {
  const today = now.getUTCFullYear() * 12 + now.getUTCMonth();
  const to = end ? monthsOf(end) : today;
  const took = length(Math.max(0, to - monthsOf(start)));
  if (!end) return `${took}, current`;
  const ago = today - to;
  return `${took}, ended ${ago < 12 ? "within the last year" : `${length(ago)} ago`}`;
}

/** Their name taken out of free text, word by word. */
function scrubber(name: string | undefined): (s: string) => string {
  const parts = (name ?? "").split(/[^\p{L}'-]+/u).filter((w) => w.length >= 2);
  if (!parts.length) return (s) => s;
  const re = new RegExp(`(?<![\\p{L}])(${parts.map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})(?![\\p{L}])`, "giu");
  return (s) => s.replace(re, "[name]");
}

/** The brief, as plain text the AI reads and quotes from. */
export function profileBrief(p: Profile, now: Date = new Date()): string {
  const scrub = scrubber(p.data.basics.name);
  const lines: string[] = [];
  const d = p.data;
  if (d.basics.headline) lines.push(`Headline: ${scrub(d.basics.headline)}`);
  if (d.basics.location) lines.push(`Based in: ${d.basics.location}`);
  for (const w of d.eligibility.workAuthorization) lines.push(`Right to work: ${w.country}, ${w.status === "needs-sponsorship" ? "needs sponsorship" : w.status}${w.visaType ? ` (${w.visaType} visa)` : ""}${w.status === "visa" ? "; a new employer may have to sponsor it" : ""}`);
  for (const c of d.eligibility.securityClearance) lines.push(`Security clearance: ${c.level} (${c.country})${c.active ? "" : ", lapsed"}`);
  for (const c of d.eligibility.constraints) lines.push(`Limit: ${c.note}`);
  if (d.eligibility.noticePeriod) lines.push(`Notice period: ${d.eligibility.noticePeriod}`);
  if (d.languages.length) lines.push(`Languages: ${d.languages.map(languageText).join(", ")}`);
  for (const e of d.education) lines.push(`Education: ${[e.qualification, e.field].filter(Boolean).join(", ") || "studied"}${e.institution ? ` at ${e.institution}` : ""}`);
  for (const c of d.certifications) lines.push(`Certification: ${c.name}${c.issuer ? ` (${c.issuer})` : ""}`);

  const loose = looseSkills(d.skills, [...p.roles, ...p.pastLives].flatMap((r) => r.doc.frontMatter.skills ?? []));
  if (loose.length) lines.push(`Skills they list on their own, not tied to a job (only another line here can show one in use): ${loose.join(", ")}`);

  const latest = (r: Profile["roles"][number]) => Math.max(...r.doc.frontMatter.positions.map((x) => monthsOf(x.start)));
  for (const { doc } of [...p.roles].sort((a, b) => latest(b) - latest(a))) {
    const fm = doc.frontMatter;
    const positions = [...fm.positions].sort((a, b) => monthsOf(b.start) - monthsOf(a.start));
    lines.push("", `## ${positions[0]!.title} at ${fm.employer}`);
    for (const x of positions) lines.push(`- ${x.title}: ${span(x.start, x.end, now)}`);
    const about = [fm.type, fm.industry, fm.location].filter(Boolean).join(", ");
    if (about) lines.push(`- ${about}`);
    if (fm.skills.length) lines.push(`- Skills: ${fm.skills.join(", ")}`);
    for (const s of doc.sections) {
      if (SKIP.has(s.heading)) continue;
      const bullets = sectionBullets(s);
      if (!bullets.length) continue;
      lines.push(`### ${s.heading}`, ...bullets.map((b) => `- ${scrub(b.text)}`));
    }
  }
  for (const { doc } of p.pastLives) {
    const fm = doc.frontMatter;
    lines.push("", `## Earlier: ${fm.field}`);
    for (const r of fm.roles) lines.push(`- ${r.title}${r.employer ? ` at ${r.employer}` : ""}`);
    if (fm.skills?.length) lines.push(`- Skills: ${fm.skills.join(", ")}`);
    for (const s of doc.sections) {
      if (SKIP.has(s.heading)) continue;
      const bullets = sectionBullets(s);
      if (!bullets.length) continue;
      lines.push(`### ${s.heading}`, ...bullets.map((b) => `- ${scrub(b.text)}`));
    }
  }
  if (d.outsideWork.length) lines.push("", "## Outside work", ...d.outsideWork.map((o) => `- ${o.kind[0]!.toUpperCase()}${o.kind.slice(1)}: ${scrub(o.text)}`));
  return lines.join("\n").trim();
}

/** Changes when the brief changes. */
export const briefHash = (brief: string): string => createHash("sha256").update(brief).digest("hex").slice(0, 16);
