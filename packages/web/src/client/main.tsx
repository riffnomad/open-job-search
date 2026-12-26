/**
 * The web app's page. Pages are addressed by the part after # (so the server
 * serves one page), and whose search it is lives in this browser only, never
 * in the terminal agent's choice. How it looks (theme, light or dark) is
 * also kept in this browser.
 */
import { useEffect, useRef, useState, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { get, type Flow, type Person } from "./api.ts";
import { applyAppearance, savedAppearance, saveAppearance, type Appearance, type Mode } from "./appearance.ts";
import { FLOW_CHANGED, Home, Start } from "./pages/home.tsx";
import { ImportStart, ImportTask } from "./pages/import.tsx";
import { ApplicationPage, Applications } from "./pages/applications.tsx";
import { FollowUps } from "./pages/tracking.tsx";
import { Interview, Interviews, Stories } from "./pages/interviews.tsx";
import { Offer, Offers } from "./pages/offers.tsx";
import { Practice } from "./pages/practice.tsx";
import { Cv, Cvs } from "./pages/cv.tsx";
import { Companies } from "./pages/companies.tsx";
import { JobPage, Jobs, JobsWhere } from "./pages/jobs.tsx";
import { EarlierJob } from "./pages/earlier.tsx";
import { Entry, History, Profile } from "./pages/profile.tsx";
import { HowItsGoing } from "./pages/progress.tsx";
import { CompanyWayIn, Contacts, WayIn, WaysIn } from "./pages/waysin.tsx";
import { AboutSearch, Dig, DigPick, NewSearch, SearchTalk, Wants, WantsTalk } from "./pages/search.tsx";
import { FOOT, GROUPS, Icon, NEW_SEARCH, sectionOf, Soon, type Section } from "./sections.tsx";
import { ErrorBox, Loading, Title, useLoad } from "./ui.tsx";

export interface Who {
  person: string;
  search?: string;
}

interface ThemeInfo {
  id: string;
  name: string;
  about: string;
}

const KEY = "ojs.who";

function savedWho(): Who | undefined {
  try {
    const w = JSON.parse(localStorage.getItem(KEY) ?? "null") as Who | null;
    return w && typeof w.person === "string" ? w : undefined;
  } catch {
    return undefined;
  }
}

function useRoute(): string {
  const read = () => decodeURIComponent(location.hash.replace(/^#/, "")) || "/";
  const [route, setRoute] = useState(read);
  useEffect(() => {
    const on = () => {
      setRoute(read());
      window.scrollTo(0, 0);
    };
    addEventListener("hashchange", on);
    return () => removeEventListener("hashchange", on);
  }, []);
  return route;
}

/** The theme and light or dark, with the themes there are to choose from. */
function useAppearance() {
  const [appearance, setAppearance] = useState<Appearance>(savedAppearance);
  const [themes, setThemes] = useState<{ themes: ThemeInfo[]; default: string }>();
  useEffect(() => {
    get<{ themes: ThemeInfo[]; default: string }>("/api/themes").then((t) => {
      setThemes(t);
      // A theme that's gone (its file removed) falls back to the default.
      const a = savedAppearance();
      if (a.theme && !t.themes.some((x) => x.id === a.theme)) {
        const { theme: _, ...rest } = a;
        saveAppearance(rest);
        setAppearance(rest);
      } else applyAppearance(a, t.default);
    }, () => undefined);
  }, []);
  const change = (a: Appearance) => {
    saveAppearance(a);
    setAppearance(a);
  };
  return { appearance, themes, change };
}

type AppearanceState = ReturnType<typeof useAppearance>;

/** An application, with a note to start on: where a reminder leads. */
const NOTE_ROUTE = /^\/applications\/(\d+)\/note\/(checkin|thanks)(?:\/([a-z0-9-]+))?$/;
/** One stage of an application: getting ready for it, then looking back on it. */
const INTERVIEW_ROUTE = /^\/interviews\/(\d+)\/([a-z0-9-]+)(\/practice)?$/;

function App() {
  const route = useRoute();
  const look = useAppearance();
  const [people, setPeople] = useState<Person[]>();
  const [error, setError] = useState<unknown>();
  const [who, setWho] = useState<Who | undefined>(savedWho);

  const loadPeople = () => get<{ people: Person[] }>("/api/people").then((r) => setPeople(r.people), setError);
  useEffect(() => {
    loadPeople();
  }, []);

  /** Whose search, and which: Home after changing person, the same page after changing search. */
  const choose = (w: Who) => {
    localStorage.setItem(KEY, JSON.stringify(w));
    const samePerson = w.person === who?.person;
    setWho(w);
    if (!samePerson || route === "/start") location.hash = "#/";
  };

  if (error) return <Bare><ErrorBox error={error} /></Bare>;
  if (!people) return <Bare><Loading /></Bare>;

  const person = who && people.find((p) => p.id === who.person);
  // A search that's gone (renamed in the terminal, say) falls back to their first.
  const current = person && { person: person.id, ...(person.searches.some((s) => s.id === who?.search) ? { search: who!.search } : person.searches[0] ? { search: person.searches[0].id } : {}) };

  if (!person || !current || route === "/start") {
    return (
      <Bare>
        <Start people={people} who={current} choose={choose} reload={loadPeople} />
      </Bare>
    );
  }

  /** A search was just saved: show it in the switcher and open it. */
  const opened = (id: string) =>
    loadPeople().then(() => {
      choose({ person: person.id, search: id });
      location.hash = "#/search";
    });

  let page;
  if (route === "/") page = <Home who={current} person={person} choose={choose} />;
  else if (route === "/import") page = <ImportStart who={current} />;
  else if (route.startsWith("/import/")) page = <ImportTask who={current} id={route.slice("/import/".length)} />;
  else if (route === "/profile") page = <Profile who={current} />;
  else if (route === "/profile/new-earlier-job") page = <EarlierJob who={current} />;
  else if (route.startsWith("/profile/")) page = <Entry who={current} file={route.slice("/profile/".length)} />;
  else if (route === "/dig") page = <DigPick who={current} />;
  else if (route.startsWith("/dig/")) page = <Dig who={current} file={route.slice("/dig/".length)} />;
  else if (route === "/cv") page = <Cvs who={current} />;
  else if (/^\/cv\/[a-z0-9-]+$/.test(route)) page = <Cv who={current} id={route.slice("/cv/".length)} />;
  else if (route === "/search") page = <AboutSearch who={current} />;
  else if (route === "/search/talk") page = <SearchTalk who={current} onSearch={opened} />;
  else if (route === "/search/wants") page = <WantsTalk who={current} forSearch />;
  else if (route === NEW_SEARCH.route) page = <NewSearch who={current} onSearch={opened} first={person.searches.length === 0} />;
  else if (route === "/wants") page = <Wants who={current} />;
  else if (route === "/wants/talk") page = <WantsTalk who={current} forSearch={false} />;
  else if (route === "/jobs") page = <Jobs who={current} />;
  else if (route === "/jobs/where") page = <JobsWhere who={current} />;
  else if (/^\/jobs\/\d+$/.test(route)) page = <JobPage who={current} id={route.slice("/jobs/".length)} />;
  else if (route === "/companies") page = <Companies who={current} />;
  else if (route === "/ways-in") page = <WaysIn who={current} />;
  else if (/^\/ways-in\/\d+$/.test(route)) page = <WayIn who={current} id={route.slice("/ways-in/".length)} />;
  else if (/^\/ways-in\/company\/\d+$/.test(route)) page = <CompanyWayIn who={current} id={route.slice("/ways-in/company/".length)} />;
  else if (route === "/contacts") page = <Contacts who={current} />;
  else if (route === "/applications") page = <Applications who={current} />;
  else if (/^\/applications\/\d+$/.test(route)) page = <ApplicationPage who={current} id={route.slice("/applications/".length)} />;
  else if (NOTE_ROUTE.test(route)) {
    const [, id, kind, stage] = NOTE_ROUTE.exec(route)!;
    page = <ApplicationPage key={route} who={current} id={id!} write={{ kind: kind as "checkin" | "thanks", ...(stage ? { stage } : {}) }} />;
  }
  else if (route === "/follow-ups") page = <FollowUps who={current} />;
  else if (route === "/interviews") page = <Interviews who={current} />;
  else if (route === "/interviews/stories") page = <Stories who={current} />;
  else if (INTERVIEW_ROUTE.test(route)) {
    const [, id, stage, practice] = INTERVIEW_ROUTE.exec(route)!;
    page = practice ? <Practice key={route} who={current} id={id!} stage={stage!} /> : <Interview who={current} id={id!} stage={stage!} />;
  }
  else if (route === "/offers") page = <Offers who={current} />;
  else if (/^\/offers\/\d+$/.test(route)) page = <Offer key={route} who={current} id={route.slice("/offers/".length)} />;
  else if (route === "/progress") page = <HowItsGoing who={current} />;
  else if (route === "/history") page = <History who={current} />;
  else if (route === "/settings") page = <Settings look={look} />;
  else if (sectionOf(route) && !sectionOf(route)!.built) page = <Soon section={sectionOf(route)!} />;
  else
    page = (
      <p>
        There's no page here. <a href="#/">Back home</a>
      </p>
    );

  return (
    <Frame person={person} who={current} route={route} choose={choose} look={look}>
      {/* A new key per page and person, so each page starts fresh. */}
      <div key={`${route}|${current.person}|${current.search ?? ""}`}>{page}</div>
    </Frame>
  );
}

function Skip() {
  return (
    <a
      className="skip"
      href="#main"
      onClick={(e) => {
        e.preventDefault();
        document.getElementById("main")?.focus();
      }}
    >
      Skip to the page
    </a>
  );
}

function Brand() {
  return (
    <a className="brand" href="#/">
      <span className="mark" aria-hidden="true">
        oj
      </span>
      open-job-search
    </a>
  );
}

/** Before anyone's chosen: just the page. */
function Bare({ children }: { children: ReactNode }) {
  return (
    <div className="bare">
      <Skip />
      <main id="main" className="content" tabIndex={-1}>
        <Brand />
        {children}
      </main>
    </div>
  );
}

function Frame({ children, person, who, route, choose, look }: { children: ReactNode; person: Person; who: Who; route: string; choose: (w: Who) => void; look: AppearanceState }) {
  const here = sectionOf(route);
  // On a narrow screen the sidebar is one bar, and the rest opens from its button.
  const [open, setOpen] = useState(false);
  const side = useRef<HTMLElement>(null);
  useEffect(() => setOpen(false), [route, who.person, who.search]);
  useEffect(() => {
    if (!open) return;
    const esc = (e: KeyboardEvent) => {
      // Escape in the open list of searches closes that first.
      if (e.key !== "Escape" || side.current?.querySelector('.switcher-btn[aria-expanded="true"]')) return;
      setOpen(false);
      side.current?.querySelector<HTMLElement>(".menu-btn")?.focus();
    };
    addEventListener("keydown", esc);
    return () => removeEventListener("keydown", esc);
  }, [open]);
  return (
    <div className="app">
      <Skip />
      <aside className="side" aria-label="Who and where" ref={side}>
        <div className="side-bar">
          <Brand />
          <span className="side-now">
            <strong>{person.name}</strong>
            {who.search && <span>{person.searches.find((s) => s.id === who.search)?.name}</span>}
          </span>
          <button type="button" className="menu-btn" aria-expanded={open} aria-controls="side-menu" onClick={() => setOpen((o) => !o)}>
            {open ? "Close" : "Menu"}
          </button>
        </div>
        {/* A link to the page already open changes nothing else, so it closes the menu here. */}
        <div id="side-menu" className={open ? "side-menu open" : "side-menu"} onClick={(e) => (e.target as Element).closest("a") && setOpen(false)}>
          <div className="who">
            <span className="avatar" aria-hidden="true">
              {initials(person.name)}
            </span>
            <strong>
              <span className="visually-hidden">Working on </span>
              {person.name}
            </strong>
            <span className="who-line">
              <a href="#/start">Change</a>
            </span>
          </div>
          <nav aria-label="Main" className="mainnav">
            {GROUPS.map((g, i) => (
              <div className="navgroup" key={g.label ?? i}>
                {g.perSearch ? (
                  <>
                    <p className="group" id={`nav-${i}`}>
                      {g.label}
                    </p>
                    <Switcher person={person} who={who} route={route} choose={choose} />
                  </>
                ) : (
                  g.label && (
                    <p className="group" id={`nav-${i}`}>
                      {g.label}
                    </p>
                  )
                )}
                <ul className="nav" aria-labelledby={g.label ? `nav-${i}` : undefined}>
                  {g.sections.map((x) => (
                    <NavItem key={x.route} section={x} current={here === x} />
                  ))}
                </ul>
              </div>
            ))}
          </nav>
          <Progress who={who} />
          <div className="side-foot">
            <ul className="nav">
              {FOOT.map((x) => (
                <NavItem key={x.route} section={x} current={here === x} />
              ))}
            </ul>
            <p>Everything stays on this computer.</p>
          </div>
        </div>
      </aside>
      <main id="main" className="content" tabIndex={-1}>
        {children}
      </main>
    </div>
  );
}

/**
 * Which search the "This search" sections follow. With one search it's just
 * its name; with more, it opens a list of them, and "Start another search".
 */
function Switcher({ person, who, route, choose }: { person: Person; who: Who; route: string; choose: (w: Who) => void }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const current = person.searches.find((s) => s.id === who.search);
  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => {
      if (box.current && !box.current.contains(e.target as Node)) setOpen(false);
    };
    const esc = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setOpen(false);
        box.current?.querySelector("button")?.focus();
      }
    };
    addEventListener("mousedown", away);
    addEventListener("keydown", esc);
    return () => {
      removeEventListener("mousedown", away);
      removeEventListener("keydown", esc);
    };
  }, [open]);
  useEffect(() => setOpen(false), [route, who.search]);

  if (!current)
    return (
      <div className="switcher none">
        <span className="switcher-name">No search yet</span>
        <span className="switcher-sub">Your searches are set up in step 3. Until then, these wait.</span>
      </div>
    );

  const list = "search-list";
  return (
    <div className="switcher" ref={box}>
      <button type="button" className="switcher-btn" aria-expanded={open} aria-controls={list} onClick={() => setOpen((o) => !o)}>
        <span className="visually-hidden">Search: </span>
        <span className="switcher-name">{current.name}</span>
        <span className="switcher-count">{person.searches.length > 1 ? `${person.searches.indexOf(current) + 1} of ${person.searches.length}` : ""}</span>
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M6 9l6 6 6-6" />
        </svg>
      </button>
      <ul id={list} className="switcher-list" hidden={!open}>
        {person.searches.map((s) => (
          <li key={s.id}>
            <button type="button" aria-current={s.id === who.search ? "true" : undefined} onClick={() => choose({ person: person.id, search: s.id })}>
              <span>{s.name}</span>
              {s.targetRoles.length > 0 && <small>{s.targetRoles.join(", ")}</small>}
            </button>
          </li>
        ))}
        <li className="switcher-new">
          <a href={`#${NEW_SEARCH.route}`}>+ {NEW_SEARCH.label}</a>
        </li>
      </ul>
    </div>
  );
}

/** One section in the sidebar: muted, with the step it opens at, while it's done with the agent only. */
function NavItem({ section, current }: { section: Section; current: boolean }) {
  return (
    <li>
      <a href={`#${section.route}`} className={section.built ? undefined : "soon"} aria-current={current ? "page" : undefined}>
        <Icon name={section.icon} />
        <span className="nav-label">{section.label}</span>
        {!section.built && section.step && (
          <span className="nav-soon">
            <span className="visually-hidden">, opens with </span>
            {section.step.replace(/^s/, "S").replace(" and ", "–")}
          </span>
        )}
      </a>
    </li>
  );
}

const initials = (name: string) =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0]!.toUpperCase())
    .join("");

/** How far along, in a line: the steps themselves are on Home. */
function Progress({ who }: { who: Who }) {
  const [n, setN] = useState(0);
  useEffect(() => {
    const on = () => setN((x) => x + 1);
    addEventListener(FLOW_CHANGED, on);
    return () => removeEventListener(FLOW_CHANGED, on);
  }, []);
  const flow = useLoad(() => get<Flow>("/api/flow", { person: who.person, search: who.search }), [who.person, who.search, n]);
  const f = flow.data;
  if (!f) return null;
  const done = f.steps.filter((s) => s.state === "done").length;
  const current = f.steps.find((s) => s.state === "current");
  return (
    <a className="overall" href="#/">
      <span className="overall-row">
        <span>{current ? `Step ${current.n} of ${f.steps.length}: ${current.title}` : "Every step done"}</span>
      </span>
      <span className="track" aria-hidden="true">
        <span style={{ width: `${(done / f.steps.length) * 100}%` }} />
      </span>
      <span className="visually-hidden">{`, ${done} of ${f.steps.length} steps done`}</span>
    </a>
  );
}

/** Settings: how it looks, kept in this browser. */
function Settings({ look }: { look: AppearanceState }) {
  return (
    <div className="narrow">
      <Title>Settings</Title>
      <p className="lead">How the app looks. It's kept in this browser, so each computer can have its own.</p>
      <div className="card">
        <AppearancePicker look={look} />
      </div>
    </div>
  );
}

/** Light or dark, and the theme when there's more than one. */
function AppearancePicker({ look }: { look: AppearanceState }) {
  const { appearance, themes, change } = look;
  return (
    <div className="appearance">
      <div>
        <label htmlFor="mode-pick">Light or dark</label>
        <select id="mode-pick" value={appearance.mode} onChange={(e) => change({ ...appearance, mode: e.target.value as Mode })}>
          <option value="system">Same as this computer</option>
          <option value="light">Light</option>
          <option value="dark">Dark</option>
        </select>
      </div>
      {themes && themes.themes.length > 1 && (
        <div>
          <label htmlFor="theme-pick">Theme</label>
          <select id="theme-pick" value={appearance.theme ?? themes.default} onChange={(e) => change({ ...appearance, theme: e.target.value })}>
            {themes.themes.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
              </option>
            ))}
          </select>
        </div>
      )}
    </div>
  );
}

// Light or dark before the first paint, so the page doesn't flash.
applyAppearance(savedAppearance());
createRoot(document.getElementById("app")!).render(<App />);
