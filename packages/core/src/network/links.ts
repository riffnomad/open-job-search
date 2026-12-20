/**
 * LinkedIn people-search links for a job, built by code and never fetched:
 * the person opens them in their own browser, signed in as themselves.
 * Nothing here looks anyone up or names anyone.
 */

const PEOPLE_SEARCH = "https://www.linkedin.com/search/results/people/";

/** Words that say how senior a title is, not what the job is. */
const LEVEL_WORDS = new Set(
  "senior sr snr junior jr jnr lead principal staff head chief associate assistant graduate grad entry level mid intern trainee apprentice i ii iii iv v 1 2 3 4 5".split(" "),
);

/**
 * The words in a job title that say what the job is: "Senior Software
 * Engineer, Backend (Remote)" → "Software Engineer". Falls back to the title.
 */
export function roleWords(title: string): string {
  const main = title.split(/\s[-–—|/]\s|[,(\[:]/)[0]!.trim();
  const words = main.split(/\s+/).filter((w) => w && !LEVEL_WORDS.has(w.toLowerCase().replace(/[^a-z0-9]/g, "")));
  if (words[0]?.toLowerCase() === "of") words.shift();
  const kept = words.slice(0, 4).join(" ");
  return kept || title.trim();
}

export interface PeopleLink {
  /** recruiters, peers, known (first degree), friends-of (second degree), company-people. */
  kind: "recruiters" | "peers" | "known" | "friends-of" | "company-people";
  /** In plain words, for the person. */
  label: string;
  url: string;
  /** Who to approach this way, and how. */
  approach: "note" | "chat" | "ask" | "intro";
}

function search(keywords: string, network?: "F" | "S"): string {
  const q = new URLSearchParams({ keywords, origin: "GLOBAL_SEARCH_HEADER" });
  if (network) q.set("network", JSON.stringify([network]));
  return `${PEOPLE_SEARCH}?${q.toString()}`;
}

/** The search links for one job at one company. `linkedinPage` is the company's page slug, when known. */
export function peopleLinks(job: { company: string; title: string; linkedinPage?: string }): PeopleLink[] {
  const company = `"${job.company.replace(/"/g, "").trim()}"`;
  const role = roleWords(job.title);
  const links: PeopleLink[] = [
    { kind: "known", label: `People you're connected to at ${job.company}`, url: search(company, "F"), approach: "ask" },
    { kind: "friends-of", label: `People at ${job.company} your connections know (ask your connection for an introduction)`, url: search(company, "S"), approach: "intro" },
    { kind: "recruiters", label: `Recruiters at ${job.company}`, url: search(`${company} (recruiter OR "talent acquisition")`), approach: "note" },
    { kind: "peers", label: `People working as ${role} at ${job.company}`, url: search(`${company} ${role}`), approach: "chat" },
  ];
  if (job.linkedinPage) links.push({ kind: "company-people", label: `Everyone at ${job.company} on LinkedIn`, url: `https://www.linkedin.com/company/${encodeURIComponent(job.linkedinPage)}/people/`, approach: "chat" });
  return links;
}

/**
 * LinkedIn's limits for a first message, in characters. Its help page gives
 * one length for an invitation's note, whatever the account (checked 2026-12-20:
 * linkedin.com/help/linkedin/answer/a563153).
 */
export const MESSAGE_LIMITS = {
  connectionNote: { chars: 200, says: "a note with a connection request" },
  inmail: { chars: 1900, says: "an InMail" },
} as const;

/** Connection requests with a note a free account can send each month (same page, same day). Premium has no limit. People already connected get an ordinary message instead. */
export const FREE_NOTES_A_MONTH = 3;

/** How long a draft is, and which limits it fits. Counts characters as LinkedIn does, one per symbol. */
export function checkLength(text: string): { length: number; fits: Record<keyof typeof MESSAGE_LIMITS, boolean> } {
  const length = [...text.trim()].length;
  const fits = Object.fromEntries(Object.entries(MESSAGE_LIMITS).map(([k, v]) => [k, length <= v.chars])) as Record<keyof typeof MESSAGE_LIMITS, boolean>;
  return { length, fits };
}
