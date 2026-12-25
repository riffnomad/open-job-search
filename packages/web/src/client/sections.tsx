/**
 * Every section of the app, in the sidebar's groups: what's yours across
 * every search, and what belongs to the search you're in (headed by the
 * switcher). A section whose step isn't built in the web app yet still
 * shows, muted, so the whole journey is in sight; its page says what it will
 * hold and how to do it with the agent for now.
 */
import type { ReactNode } from "react";
import { Title } from "./ui.tsx";

export interface Section {
  route: string;
  label: string;
  icon: IconName;
  /** Pages under another address that belong to it (digging into a role is part of Profile). */
  also?: string[];
  /** False while it's done with the agent only. */
  built: boolean;
  /** The step it belongs to, in words ("step 5", "steps 3 and 4"). */
  step?: string;
  /** What it will hold, for a section not built yet. */
  about?: string;
  /** What to say to the agent meanwhile. */
  ask?: string;
}

export interface SectionGroup {
  label?: string;
  /** The group that follows the chosen search, headed by the switcher. */
  perSearch?: boolean;
  sections: Section[];
}

export const GROUPS: SectionGroup[] = [
  { sections: [{ route: "/", label: "Home", icon: "home", built: true }] },
  {
    label: "You",
    sections: [
      { route: "/profile", label: "Profile", icon: "profile", built: true, also: ["/dig"] },
      { route: "/cv", label: "Your CV", icon: "cv", built: true, step: "step 7", about: "A CV to give to a recruiter, a job board, or someone who offers to pass it on, made from your profile. A job you apply to gets its own CV in Applications.", ask: "make my CV" },
      { route: "/import", label: "Documents", icon: "docs", built: true },
      { route: "/contacts", label: "Contacts", icon: "people", built: true, step: "step 6", about: "The people you've chosen to keep, and how you know them. They're yours across every search.", ask: "show my contacts" },
      { route: "/wants", label: "What you want", icon: "target", built: true, step: "step 4", about: "What you usually want from a job, whatever the search: where and how you work, pay, the kind of company, and what rules a job out. A search can change any of it for itself.", ask: "let's talk about what I want from a job" },
    ],
  },
  {
    label: "This search",
    perSearch: true,
    sections: [
      { route: "/search", label: "About this search", icon: "compass", built: true, step: "step 3", about: "The role this search is for and why, how well your profile backs it, the job titles it looks for, anything it wants differently from your usual, which job boards it uses, and how often it looks again.", ask: "show my searches" },
      { route: "/jobs", label: "Jobs", icon: "jobs", built: true, step: "step 5", about: "Jobs found on the job boards for this search, each read and judged against what you want: strong, good, maybe or weak, with the reasons. Save the ones worth applying to.", ask: "what's new?" },
      { route: "/companies", label: "Companies", icon: "building", built: true, step: "step 5", about: "Employers worth looking at for this search, whether or not they've advertised: suggested, met in job ads, or added by you. Keep the ones you'd work for, and their jobs are looked for too.", ask: "suggest some companies" },
      { route: "/ways-in", label: "A way in", icon: "door", built: true, step: "step 6", about: "For each job worth applying to: who you know there, whether you've worked there before, and searches that help you find people to approach.", ask: "do I know anyone at these jobs?" },
      { route: "/applications", label: "Applications", icon: "send", built: true, step: "step 7", about: "One for each job you apply to: a CV fitted to it, a cover letter when one helps, and answers for the form, every line checked against your profile. You send it yourself.", ask: "help me apply to this job" },
      { route: "/follow-ups", label: "Follow-ups", icon: "bell", built: true, step: "step 8", about: "What's due after you apply: a check-in, a thank-you after an interview, an offer's deadline. You send each one yourself.", ask: "what's due?" },
      { route: "/interviews", label: "Interviews", icon: "chat", built: true, step: "step 8", about: "Your stories, ready to tell; a brief before each stage; practice interviews; and what you remember after.", ask: "help me prepare for my interview" },
      { route: "/offers", label: "Offers", icon: "offer", built: true, step: "step 8", about: "Every term of an offer, what it's worth against your own numbers, and offers side by side.", ask: "I got an offer" },
      { route: "/progress", label: "How it's going", icon: "chart", built: true, step: "step 8", about: "How this search's applications went: answers, interviews and offers, side by side.", ask: "how are my applications going?" },
    ],
  },
];

export const FOOT: Section[] = [
  { route: "/history", label: "Changes and undo", icon: "changes", built: true },
  { route: "/settings", label: "Settings", icon: "settings", built: true },
];

/** Pages that aren't in the sidebar but open from it. */
export const NEW_SEARCH: Section = {
  route: "/searches/new",
  label: "Start another search",
  icon: "compass",
  built: true,
  step: "step 3",
  about: "Another kind of role to look for, alongside the searches you have. Your profile, documents and contacts carry over; the new search gets its own job titles, jobs and applications, and can want different things.",
  ask: "I want to start another search",
};

export const ALL_SECTIONS = [...GROUPS.flatMap((g) => g.sections), ...FOOT, NEW_SEARCH];

/** The section a page belongs to (a role's page is in Profile, an import in Documents). */
export function sectionOf(route: string): Section | undefined {
  const under = (r: string) => route === r || route.startsWith(`${r}/`);
  return ALL_SECTIONS.find((s) => (s.route === "/" ? route === "/" : under(s.route) || (s.also ?? []).some(under)));
}

/** A section not built yet: what it will hold, and how to do it with the agent meanwhile. */
export function Soon({ section }: { section: Section }) {
  return (
    <div className="narrow">
      <Title>{section.label}</Title>
      <p className="lead">{section.about}</p>
      <div className="card soon-card">
        <p>
          This opens here with {section.step}. For now, open your agent in this folder and say “{section.ask}”. Everything it does shows up here as each part arrives.
        </p>
        <p>
          <a href="#/">Back home</a>
        </p>
      </div>
    </div>
  );
}

export type IconName = keyof typeof ICONS;

const ICONS = {
  home: <path d="M3 11l9-7 9 7M5 10v10h5v-6h4v6h5V10" />,
  profile: (
    <>
      <circle cx="12" cy="8" r="4" />
      <path d="M4 21c0-4 4-6 8-6s8 2 8 6" />
    </>
  ),
  cv: (
    <>
      <rect x="5" y="3" width="14" height="18" rx="2" />
      <path d="M9 8h6M9 12h6M9 16h4" />
    </>
  ),
  docs: (
    <>
      <path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z" />
      <path d="M14 3v6h6" />
    </>
  ),
  target: (
    <>
      <circle cx="12" cy="12" r="9" />
      <circle cx="12" cy="12" r="5" />
      <circle cx="12" cy="12" r="1" />
    </>
  ),
  jobs: (
    <>
      <rect x="3" y="7" width="18" height="13" rx="2" />
      <path d="M8 7V5a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2M3 13h18" />
    </>
  ),
  building: <path d="M4 21V4a1 1 0 0 1 1-1h9a1 1 0 0 1 1 1v17M15 9h4a1 1 0 0 1 1 1v11M2 21h20M8 7h3M8 11h3M8 15h3" />,
  compass: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M15.5 8.5l-2 5-5 2 2-5z" />
    </>
  ),
  door: <path d="M14 3H6v18h8M14 3l5 2v14l-5 2zM11 12h.01" />,
  people: (
    <>
      <circle cx="9" cy="8" r="3.5" />
      <path d="M2.5 20c0-3.5 3-5.5 6.5-5.5s6.5 2 6.5 5.5M16 4.5a3.5 3.5 0 0 1 0 7M18 14.8c2 .7 3.5 2.4 3.5 5.2" />
    </>
  ),
  send: <path d="M22 2L11 13M22 2l-7 20-4-9-9-4z" />,
  bell: <path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9M10 21a2 2 0 0 0 4 0" />,
  chat: <path d="M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.4A8 8 0 1 1 21 12z" />,
  offer: <path d="M20 12v9H4v-9M2 7h20v5H2zM12 21V7M12 7H8a2.5 2.5 0 1 1 0-5c3 0 4 5 4 5zM12 7h4a2.5 2.5 0 1 0 0-5c-3 0-4 5-4 5z" />,
  chart: <path d="M4 20V10M10 20V4M16 20v-7M22 20H2" />,
  changes: (
    <>
      <path d="M3 12a9 9 0 1 0 3-6.7L3 8" />
      <path d="M3 3v5h5M12 7v5l3 3" />
    </>
  ),
  settings: (
    <>
      <circle cx="12" cy="12" r="3" />
      <path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3h0a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8v0a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z" />
    </>
  ),
} satisfies Record<string, ReactNode>;

export function Icon({ name }: { name: IconName }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {ICONS[name]}
    </svg>
  );
}
