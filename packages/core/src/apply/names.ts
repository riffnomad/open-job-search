/**
 * Other people's names kept from the AI: the interviewers, recruiters and
 * contacts recorded on an application, swapped for stand-ins before anything
 * is sent and put back in what comes out. What they do there ("the hiring
 * manager") stays, since it helps. Only names written with a capital letter
 * can be told apart from ordinary words.
 *
 * Code only, no AI.
 */
import type { EvidencePack } from "./entries.ts";
import type { Tracked } from "./track.ts";

/** Words that start a description or name a job, not a person. */
const NOT_NAMES = new Set(
  "the a an my our their two three four five someone and or of with from at by in on for to mr mrs ms mx dr prof sir hr ceo cto cfo coo cpo vp svp evp it ux ui qa pm ai i we they he she who panel team hiring talent people human resources recruiter recruitment recruiting manager management head director lead leader senior junior principal staff chief officer engineer engineering developer development product design designer data operations ops sales marketing finance legal support customer service supervisor coordinator assistant associate partner founder co-founder president vice agency department interview interviewer interviewers call video phone zoom teams google meet".split(" "),
);

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const WORD = /[\p{L}\p{M}][\p{L}\p{M}'’-]*/gu;

export interface Hidden {
  hide: (text: string) => string;
  fill: (text: string) => string;
}

/** Swaps the names in `who` (as they were recorded) wherever they appear. Words in `keep` (the company, the job, the person's own name) are never taken for one. */
export function hideNames(who: (string | undefined)[], keep: (string | undefined)[] = []): Hidden {
  const kept = new Set(keep.flatMap((k) => k?.match(WORD) ?? []).map((w) => w.toLowerCase()));
  const found: string[] = [];
  const add = (s: string) => {
    if (!found.includes(s)) found.push(s);
  };
  for (const w of who) {
    if (!w) continue;
    for (const e of w.match(/[^\s(<]+@[^\s)>,;]+/g) ?? []) add(e);
    for (const x of w.replace(/[^\s(<]+@[^\s)>,;]+/g, " ").match(WORD) ?? []) if (/^\p{Lu}/u.test(x) && [...x].length > 1 && !NOT_NAMES.has(x.toLowerCase()) && !kept.has(x.toLowerCase())) add(x.replace(/['’]s$/, ""));
  }
  if (!found.length) return { hide: (t) => t, fill: (t) => t };
  const token = new Map(found.map((f, i) => [f, `{{name_${i + 1}}}`]));
  const back = new Map([...token].map(([real, t]) => [t, real]));
  const any = new RegExp(`(?<![\\p{L}\\p{N}])(?:${[...found].sort((a, b) => b.length - a.length).map(escape).join("|")})(?![\\p{L}\\p{N}])`, "gu");
  return { hide: (t) => t.replace(any, (m) => token.get(m) ?? m), fill: (t) => t.replace(/\{\{\s*(name_\d+)\s*\}\}/g, (m, k: string) => back.get(`{{${k}}}`) ?? m) };
}

/** Said to the AI whenever names are hidden. */
export const STAND_INS = "People's names are replaced by stand-ins in double curly brackets, like {{name_1}}: write one exactly as it's given, and never guess the name behind it.";

/** Everyone recorded on an application. */
export const peopleOn = (t: Tracked): (string | undefined)[] => [...t.stages.map((s) => s.with), ...t.debriefs.map((d) => d.with), ...t.replies.map((r) => r.from), ...t.contacts, ...t.notesSent.map((n) => n.to)];

/** Hides everyone recorded on an application, but not the company, the job or the person themselves. */
export const hideFor = (pack: EvidencePack, t: Tracked, more: (string | undefined)[] = []): Hidden => hideNames([...peopleOn(t), ...more], [pack.job.company, pack.job.title, pack.facts.name, ...t.stages.map((s) => s.name)]);
