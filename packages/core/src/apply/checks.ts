/**
 * Code checks on a draft, before anyone reads it: every line against the
 * entries it cites, and nothing else.
 *
 * AI rewriting a CV makes things up in almost every run unless something
 * checks it, and "don't invent" in the prompt only halves it. Numbers and
 * names are the usual errors, and the ones code can check best, so code
 * checks them first, every time, in milliseconds:
 *
 * - every line cites entries that exist (and, under a role, that role's);
 * - every number, percentage, amount and year is in its cited entries;
 * - every name (employer, product, technology) is in its cited entries, the
 *   role's own facts, or the profile's skills; a skill listed is backed;
 * - the verb can't rank above its sources' (assisted < helped < built <
 *   led < founded), and "we" or "the team" can't become "I";
 * - no requirement from the gaps list is claimed;
 * - no placeholders, no identity details they haven't turned on, standard
 *   sections, and a sensible length.
 *
 * Blocks stop the draft; warnings are shown next to the line.
 * Code only, no AI.
 */
import { normaliseForQuote } from "../jobs/quotes.ts";
import { contentWords, type Entry, type EvidencePack, wordStems } from "./entries.ts";
import { CV_SECTIONS, type Draft, FILLED_SECTIONS, isShortKind, LETTER_SECTIONS, type Line } from "./draft.ts";

export const CHECKS = {
  cites: "cites entries that exist",
  role: "stays within its role",
  section: "a standard section",
  numbers: "numbers come from its entries",
  names: "names come from its entries",
  skills: "skills listed are backed",
  verb: "claims no more than its entries",
  solo: "keeps the team's work the team's",
  gaps: "claims nothing from the gaps",
  words: "uses the ad's words only where entries back them",
  placeholders: "no placeholders",
  identity: "no identity details unless chosen",
  length: "a sensible length",
  stock: "no stock phrases",
  own: "has a sentence of their own",
  said: "adds nothing to what they told you",
  limit: "fits the form's limit",
  claims: "each claim holds against its entries alone",
  filler: "says something: no empty follow-up phrases",
  known: "names and numbers in a note are ones code knows",
  "other-offer": "mentions another offer only when one is recorded",
  "current-pay": "mentions current pay only when they choose to",
  counter: "a counter names one number and a reason",
} as const;
export type CheckId = keyof typeof CHECKS;

export interface Finding {
  /** The line's index in the draft, from 0; undefined for the draft as a whole. */
  line?: number;
  check: CheckId;
  level: "block" | "warn";
  message: string;
}

export interface CheckResult {
  findings: Finding[];
  /** True when any finding blocks. */
  blocked: boolean;
}

const tidy = (s: string) => normaliseForQuote(s);
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// ---------------------------------------------------------------------------
// Numbers

const NUMBER_WORDS: Record<string, number> = {
  two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15,
  sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19, twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90,
  hundred: 100, dozen: 12, twice: 2, doubled: 2, tripled: 3,
};
const SCALE: Record<string, number> = { k: 1e3, thousand: 1e3, m: 1e6, mm: 1e6, million: 1e6, bn: 1e9, b: 1e9, billion: 1e9 };
const CURRENCY: Record<string, string> = { "£": "GBP", $: "USD", "€": "EUR", gbp: "GBP", usd: "USD", eur: "EUR", chf: "CHF", "¥": "JPY" };

export interface NumberToken {
  value: number;
  percent: boolean;
  currency?: string;
  raw: string;
}

const NUM = /([£$€¥]|\b(?:gbp|usd|eur|chf)\s?)?(\d+(?:[.,]\d+)*)\s?(%|per ?cent\b|percent\b|k\b|mm\b|m\b|bn\b|b\b|thousand\b|million\b|billion\b)?/giu;

/** The numbers in a text: "30%" and "30 per cent" are one; "1.2M" is 1,200,000; "three" is 3 ("one" isn't counted: it's usually not a number). */
export function numbersIn(text: string, opts: { words?: boolean } = {}): NumberToken[] {
  const out: NumberToken[] = [];
  const t = text.normalize("NFKC");
  for (const m of t.matchAll(NUM)) {
    const digits = m[2]!;
    // "1,200" is 1200; "1.5" is 1.5; "1.200.000" (European) is 1200000.
    let n: number;
    if (/^\d{1,3}(,\d{3})+(\.\d+)?$/.test(digits)) n = Number(digits.replace(/,/g, ""));
    else if (/^\d{1,3}(\.\d{3}){2,}$/.test(digits)) n = Number(digits.replace(/\./g, ""));
    else n = Number(digits.replace(",", "."));
    if (!Number.isFinite(n)) continue;
    const suffix = (m[3] ?? "").toLowerCase().replace(/\s/g, "");
    const percent = suffix === "%" || suffix.startsWith("per");
    if (!percent && SCALE[suffix]) n *= SCALE[suffix]!;
    const cur = m[1]?.trim().toLowerCase();
    out.push({ value: Math.round(n * 1000) / 1000, percent, ...(cur ? { currency: CURRENCY[cur] } : {}), raw: m[0].trim() });
  }
  if (opts.words !== false) {
    for (const m of t.toLowerCase().matchAll(/\b([a-z]+)\b/g)) {
      const v = NUMBER_WORDS[m[1]!];
      if (v !== undefined) out.push({ value: v, percent: false, raw: m[1]! });
    }
  }
  return out;
}

/** A number the line states that none of its sources do. */
function numberIsBacked(n: NumberToken, sources: NumberToken[], years: Set<number>): boolean {
  if (!n.percent && Number.isInteger(n.value) && years.has(n.value)) return true;
  return sources.some((s) => s.value === n.value && s.percent === n.percent && (!n.currency || !s.currency || n.currency === s.currency));
}

// ---------------------------------------------------------------------------
// Verbs

/** How much a verb claims: assisted < helped < built < led < founded. */
const LADDER: [number, RegExp][] = [
  [1, /\b(assist(?:ed|ing|s)?|support(?:ed|ing|s)?|contribut(?:ed|ing|es|e)|participat(?:ed|ing|es|e)|shadow(?:ed|ing|s)?|took part)\b/],
  [2, /\b(help(?:ed|ing|s)?|collaborat(?:ed|ing|es|e)|worked on|work on|co-?wrote)\b/],
  [3, /\b(buil[td]s?|building|develop(?:ed|ing|s)?|design(?:ed|ing|s)?|implement(?:ed|ing|s)?|creat(?:ed|ing|es|e)|wr[io]te|written|deliver(?:ed|ing|s)?|ship(?:ped|ping|s)?|rebuil[td]|launch(?:ed|ing|es)?|ran|run(?:s|ning)?|automat(?:ed|ing|es|e)|introduc(?:ed|ing|es|e)|migrat(?:ed|ing|es|e))\b/],
  [4, /\b(led|lead(?:s|ing)?|head(?:ed|ing|s)?|direct(?:ed|ing|s)?|manag(?:ed|ing|es|e)|(?<!\b(?:my|your|our|their|his|her|its) )own(?:ed|ing|s)?|dr[io]ve|driven|driving|spearhead(?:ed|ing|s)?|oversaw|oversee(?:s|ing)?|championed|co-?founded)\b/],
  [5, /\b(found(?:ed|ing)|establish(?:ed|ing|es)?|started the company|set up the company)\b/],
];
const LADDER_WORDS = ["", "assisted", "helped", "built", "led", "founded"];

/**
 * "Assisted in migrating", "helped the team design and build": helping is what
 * they did, so the verbs it helped with don't count ("helped the team, and led
 * the rest" still does).
 */
const DOING =
  "(?:build|develop|design|implement|create|write|deliver|ship|rebuild|launch|run|automate|introduce|migrate|lead|head|direct|manage|own|drive|oversee|found|establish|building|developing|designing|implementing|creating|writing|delivering|shipping|rebuilding|launching|running|automating|introducing|migrating|leading|heading|directing|managing|owning|driving|overseeing|founding|establishing)";
const HELPED_WITH = new RegExp(
  `\\b((?:(?:assist|support|help)(?:ed|ing|s)?|(?:contribut|participat|collaborat)(?:ed|ing|es|e)|took part)(?: (?!(?:and|then|while|by|after|before)\\b)[\\p{L}\\p{N}'’-]+){0,4}?) ${DOING}(?:(?:,| and|, and) ${DOING})*(?![\\p{L}\\p{N}])`,
  "gu",
);

/** Support as a thing or a team ("the support team", "customer support"), not something they did. */
const SUPPORT_NOUN = /\bsupport (?=(?:team|desk|staff|engineer|agent|analyst|ticket|centre|center|queue|call|worker|group|department|function|tool|portal)s?\b)|\b(?:customer|client|user|technical|tech|it|product|line|application|production|the|our|their|a|of|for|from) support\b(?! (?:the|a|an|our|their|\d))/g;

export function verbRank(text: string): number {
  const t = tidy(text).replace(SUPPORT_NOUN, " ").replace(HELPED_WITH, "$1");
  let rank = 0;
  for (const [r, re] of LADDER) if (re.test(t)) rank = Math.max(rank, r);
  return rank;
}

/** When the sources have no ladder verb, a line may claim up to this ("built"), no more. */
const UNSTATED_RANK = 3;

/** The team did it: not a team that's only mentioned ("the guide the team still uses", "led a team of 4"). */
const TEAM_DID = /\b(we|our|us|my team|with the team|together)\b|(^|[.;:,]\s)the team\b/;
/** A note's line that says what they've done: that's their experience, so it needs an entry. */
const HAVE_DONE =
  /\b(?:i|we|i've|we've|i have|we have) (?:\w+ly )?(?:assisted|supported|contributed|helped|built|developed|designed|implemented|created|delivered|launched|automated|introduced|migrated|led|managed|supervised|founded|ran|cut|reduced|increased|improved|grew|saved|trained)\b/;
/** A line that gives the team its part, so "I" beside it is only about the rest. */
const TEAM = /\b(we|our|us|the team|my team|with the team|together)\b/;
const ALONE = /\b(my own|single-?handedly|solely|alone|personally|sole)\b/;
const SOLO = /\b(i|me)\b/;

// ---------------------------------------------------------------------------
// Names

/**
 * Tokens that name something: capitalised mid-sentence, acronyms, and
 * technical spellings (Node.js, C++, K8s). German capitalises every noun, so
 * there a capital says nothing, and a made-up name is the claim check's to find.
 */
export function namesIn(text: string, lang = "en"): string[] {
  const out: string[] = [];
  const capitalsName = !/^de\b/i.test(lang);
  const sentences = text.normalize("NFKC").split(/(?<=[.!?:;])\s+|\s+[–—-]\s+|\n/);
  for (const s of sentences) {
    const words = s.split(/\s+/).filter(Boolean);
    words.forEach((raw, i) => {
      // "Acme's" names Acme.
      const w = raw.replace(/^[("'“‘[]+|[)"'”’\],.!?:;]+$/g, "").replace(/['’]s$/, "");
      if (!w || /^I(['’](m|d|ve|ll))?$/.test(w)) return;
      const technical = /[A-Za-z]/.test(w) && (/\d/.test(w) || /[+#]|\.[a-z]/i.test(w) || /[a-z][A-Z]/.test(w));
      const acronym = /^[A-Z]{2,}s?$/.test(w);
      const capital = capitalsName && i > 0 && /^\p{Lu}/u.test(w);
      if (technical || acronym || capital) out.push(w);
    });
  }
  return out;
}

/** The name a note is signed with, on its own line at the end: "Thanks,\nSam". Its first word starts a line, so namesIn passes over it. */
function signedAs(text: string): string[] {
  const parts = text.trim().split("\n");
  const last = parts.length > 1 ? parts.at(-1)!.trim().replace(/[.!]$/, "").split(/\s+/) : [];
  return last.length <= 4 && last.every((w) => /^\p{Lu}/u.test(w)) ? last : [];
}

const containsWord = (hay: string, word: string) => new RegExp(`(^|[^\\p{L}\\p{N}])${escape(tidy(word))}($|[^\\p{L}\\p{N}])`, "u").test(hay);

// ---------------------------------------------------------------------------
// Placeholders, identity, stock phrases

const PLACEHOLDER = /\[[^\]]*\]|\{[^}]*\}|<[^>]+>|\b(TODO|TBD|TBC|XXX*|N\/A)\b|lorem ipsum|\?\?\?|\bcompany name\b|\byour company\b/i;

const IDENTITY: { key: keyof EvidencePack["choices"]["show"] | "always"; re: RegExp; what: string }[] = [
  { key: "dateOfBirth", re: /\b(date of birth|d\.?o\.?b\.?|born (in|on)|aged? \d{2}|\d{2} years old)\b/i, what: "date of birth or age" },
  { key: "nationality", re: /\b(nationality|national of|citizen of|citizenship)\b/i, what: "nationality" },
  { key: "maritalStatus", re: /\b(married|divorced|widowed|marital status|civil partnership)\b/i, what: "marital status" },
  { key: "always", re: /\b(religion|religious|pregnan\w*|my (wife|husband|partner|children|kids)|ethnicity|disabilit(y|ies)|gender|sexual orientation)\b/i, what: "a personal detail an employer shouldn't weigh (their choice to share, never ours to add)" },
];

/** Phrases readers take as boilerplate or as written by AI. Warnings only. */
export const STOCK_PHRASES = [
  "i am writing to express",
  "i am excited to apply",
  "i am thrilled",
  "passionate about",
  "team player",
  "hit the ground running",
  "think outside the box",
  "fast-paced environment",
  "go-getter",
  "synergy",
  "results-driven",
  "detail-oriented",
  "proven track record",
  "i believe i would be a great fit",
  "perfect fit",
  "dynamic",
  "leverage",
  "delve",
  "tapestry",
  "testament to",
  "esteemed",
  "spearheaded",
  "in today's",
  "ever-evolving",
  "seamlessly",
  "cutting-edge",
] as const;

// ---------------------------------------------------------------------------

export interface CheckContext {
  pack: EvidencePack;
  /** The ad: what a letter or an answer may say of the job ("your team of six") without an entry. */
  ad?: string;
  /**
   * For a note: what code knows about this application, so a line that cites
   * no entry can still use them: the company, the job, stage names and dates,
   * the people they've dealt with, the person's own name.
   */
  known?: string[];
}

/** Follow-up phrases that say nothing: a check-in should give a reason to write. */
export const FILLER_PHRASES = ["just checking in", "just following up", "just wanted to follow up", "touching base", "circling back", "bumping this", "any update", "any updates"] as const;

/** Words a line needs a source for when it uses them: every requirement's words. */
function requirementWords(pack: EvidencePack): Set<string> {
  return new Set([...pack.requirements, ...pack.gaps].flatMap((r) => [...contentWords(r.text)]));
}

/** What the letter says of the job, not of them: "You need someone who…". It claims nothing. */
const aboutTheJob = (sentence: string) => /\b(you|your|the job|the role|this job|this role)\b/i.test(sentence) && !/\b(i|i'm|i've|i'd|i'll|me|my|we|our|us)\b/i.test(tidy(sentence));

/** "Your team of six": up to a few words about them, stopping where the person comes back in. */
const YOURS = /\byour(?: (?!(?:i|i'm|i've|i'd|i'll|my|me|we|our|and|where|because|as|so|while|which|that)\b)[^\s.,;:!?]+){1,6}/gi;

/** The line without what it says of the job, where the ad says it too. What the ad doesn't say stays in, to be checked. */
function withoutTheirs(text: string, ad: string, lang: string): string {
  const said = tidy(ad);
  const numbers = numbersIn(said);
  const inAd = (s: string) => numbersIn(s).every((n) => numberIsBacked(n, numbers, new Set())) && namesIn(`- ${s}`, lang).every((w) => containsWord(said, w));
  return text
    .split(/(?<=[.!?])\s+/)
    .map((s) => (aboutTheJob(s) && inAd(s) ? "" : s.replace(YOURS, (p) => (inAd(p) ? "your side" : p))))
    .filter(Boolean)
    .join(" ");
}

/** "So nobody is billed twice" counts nothing. */
const NOT_TWICE = /\b(?:no|nobody|no-one|not|never|nothing|without|cannot|[a-z]+n't)\b[^.;:]{0,40}\btwice\b/;

/** Their reason, tidied by the AI, held to what they told it: names, numbers and words that weren't theirs. */
function saidCheck(line: Line, pack: EvidencePack, at: (c: CheckId, l: Finding["level"], m: string) => void): void {
  const said = tidy([line.said!, pack.job.title, pack.job.company, "job role company"].join(" \n "));
  const numbers = numbersIn(line.text).filter((n) => !numberIsBacked(n, numbersIn(said), new Set())).map((n) => n.raw);
  const names = namesIn(line.text, pack.choices.lang).filter((w) => !containsWord(said, w));
  const theirs = contentWords(said);
  const words = [...wordStems(line.text)].filter(([stem]) => !theirs.has(stem)).map(([, w]) => w);
  const added = [...new Set([...numbers, ...names, ...words].map((w) => w.toLowerCase()))];
  if (added.length) at("said", "warn", `${added.map((w) => `"${w}"`).join(", ")} ${added.length === 1 ? "wasn't" : "weren't"} in what they told you: check it's still what they mean`);
}

/** Runs every code check on a draft. */
export function checkDraft(draft: Draft, ctx: CheckContext): CheckResult {
  const { pack } = ctx;
  const findings: Finding[] = [];
  const byId = new Map(pack.entries.map((e) => [e.id, e]));
  const roles = new Map(pack.facts.roles.map((r) => [r.role, r]));
  const profileSkills = pack.facts.skills.map((s) => tidy(s));
  // Listed on their own: fine in a list of skills, but no line may say they used one.
  const listedSkills = [...profileSkills, ...pack.facts.listedSkills.map((s) => tidy(s))];
  const reqWords = requirementWords(pack);
  const add = (f: Finding) => findings.push(f);

  draft.lines.forEach((line, i) => {
    const at = (check: CheckId, level: Finding["level"], message: string) => add({ line: i, check, level, message });
    sectionCheck(draft, line, at, roles.has.bind(roles));
    placeholdersAndIdentity(line, pack, at);
    stockPhrases(line, at);
    if (line.limit && line.text.length > line.limit) at("limit", "block", `${line.text.length} characters, over the form's ${line.limit}`);
    if (line.own) {
      // The person's own words: they confirm them. Tidied up, they're held to what was said.
      if (line.said) saidCheck(line, pack, at);
      return;
    }

    // A note's lines about the process itself (the stage, the date, who they met) cite no entry:
    // their names and numbers must be ones code knows, or the person confirms them.
    if (isShortKind(draft.kind) && !line.from.length) {
      const known = tidy([pack.job.company, pack.job.title, pack.facts.name ?? "", ...(ctx.known ?? [])].join(" \n "));
      const signed = i === draft.lines.length - 1 ? signedAs(line.text) : [];
      const names = [...new Set([...namesIn(line.text, pack.choices.lang), ...signed])].filter((w) => !containsWord(known, w));
      if (names.length) at("known", "warn", `${names.map((w) => `"${w}"`).join(", ")}: not a name ojs knows for this application; check it with them`);
      const knownNumbers = numbersIn(known);
      const nums = numbersIn(line.text).filter((n) => !numberIsBacked(n, knownNumbers, new Set()));
      if (nums.length) at("known", "warn", `${nums.map((n) => `"${n.raw}"`).join(", ")}: not a number or date ojs knows for this application; check it with them`);
      if (HAVE_DONE.test(tidy(line.text))) at("cites", "warn", "says what they've done and cites no entry: cite the entries behind it, or check it with them");
      return;
    }

    // Cites
    const cited: Entry[] = [];
    if (!line.from.length) return at("cites", "block", "cites no entries: every line needs the entries it comes from (or own: true for the person's own words)");
    for (const id of line.from) {
      const e = byId.get(id);
      if (!e) at("cites", "block", `"${id}" isn't an entry in the pack`);
      else cited.push(e);
    }
    if (!cited.length) return;
    if (line.role) {
      const other = cited.filter((e) => e.role !== line.role);
      if (other.length) at("role", "block", `under ${line.role} but cites ${other.map((e) => e.id).join(", ")} from another role`);
    }

    const role = line.role ? roles.get(line.role) : undefined;
    const citedRoles = [...new Set(cited.map((e) => e.role))].map((r) => roles.get(r)).filter((r) => r !== undefined);
    const sourceText = tidy(cited.map((e) => [e.subheading, e.text].filter(Boolean).join(" ")).join(" \n "));
    const roleText = tidy(citedRoles.flatMap((r) => [r.where, ...r.positions.flatMap((p) => [p.title, p.employer ?? ""]), ...r.skills, r.location ?? ""]).join(" \n "));
    const years = new Set<number>();
    for (const r of citedRoles) {
      for (const p of r.positions) {
        const ys = [p.start, p.end, p.period].flatMap((d) => (d ?? "").match(/\b(?:19|20)\d{2}\b/g) ?? []).map(Number);
        if (p.start && !p.end && !p.period) ys.push(new Date().getUTCFullYear());
        if (ys.length) for (let y = Math.min(...ys); y <= Math.max(...ys); y++) years.add(y);
      }
    }
    // A letter or an answer may name the job and company it's for; a CV has no reason to.
    const jobText = draft.kind === "cv" ? "" : tidy(`${pack.job.company} \n ${pack.job.title}`);
    const sourceNumbers = cited.flatMap((e) => numbersIn([e.subheading, e.text].filter(Boolean).join(" ")));

    const ofThem = draft.kind !== "cv" && ctx.ad ? withoutTheirs(line.text, ctx.ad, pack.choices.lang) : line.text;

    // Numbers
    for (const n of numbersIn(ofThem)) {
      if (n.raw === "twice" && NOT_TWICE.test(tidy(ofThem))) continue;
      // "Paid twice" is a fair way to put "a double payment".
      if (n.raw === "twice" && /\b(double|doubled|duplicated?)\b/.test(sourceText)) continue;
      if (!numberIsBacked(n, sourceNumbers, years)) at("numbers", "block", `"${n.raw}" isn't in ${cited.map((e) => e.id).join(", ")}`);
    }

    // Names
    const isSkills = line.section.toLowerCase() === "skills";
    if (!isSkills) {
      const missing = [...new Set(namesIn(ofThem, pack.choices.lang))].filter((w) => !containsWord(sourceText, w) && !containsWord(roleText, w) && !containsWord(jobText, w) && !profileSkills.some((s) => containsWord(s, w)));
      if (missing.length) at("names", "block", `${missing.map((w) => `"${w}"`).join(", ")} ${missing.length === 1 ? "isn't" : "aren't"} in its entries or the profile`);
    } else {
      // "AWS (ECS, RDS)" is one skill.
      const listed = line.text.split(/[,;·•|\n](?![^()]*\))|\band\b/).map((s) => s.trim().replace(/\.$/, "")).filter(Boolean);
      const unbacked = listed.filter((s) => !containsWord(sourceText, s) && !listedSkills.includes(tidy(s)) && !containsWord(roleText, s));
      if (unbacked.length) at("skills", "block", `${unbacked.map((s) => `"${s}"`).join(", ")}: not a skill the profile lists, nor in the cited entries`);
      const listedOnly = listed.filter((s) => !containsWord(sourceText, s) && listedSkills.includes(tidy(s)));
      if (listedOnly.length) at("skills", "warn", `${listedOnly.map((s) => `"${s}"`).join(", ")}: listed in the profile but no cited entry shows it in use`);
    }

    // Verb ladder
    const lineRank = verbRank(line.text);
    if (lineRank) {
      const srcRank = verbRank(sourceText) || UNSTATED_RANK;
      const titled = LADDER.find(([r]) => r === lineRank)![1].test(roleText);
      if (lineRank > srcRank && !titled) at("verb", "block", `says "${LADDER_WORDS[lineRank]}"-level work; its entries say "${LADDER_WORDS[srcRank]}"-level at most`);
    }

    // The team's work, not theirs alone
    const line_ = tidy(line.text);
    const solo = ALONE.test(line_) || (SOLO.test(line_) && !TEAM.test(line_));
    if (solo && cited.map((e) => tidy(e.text)).some((s) => TEAM_DID.test(s) && !SOLO.test(s) && !ALONE.test(s))) at("solo", "block", "its entries say the team did it; the line says they did it alone");

    // Gaps, and the ad's words
    if (!isSkills) {
      const stems = wordStems(line.text);
      const words = new Set(stems.keys());
      const sourceWords = contentWords(sourceText + " " + roleText);
      for (const g of pack.gaps) {
        const want = [...contentWords(g.text)];
        if (want.length && want.every((w) => words.has(w) && !sourceWords.has(w))) at("gaps", "block", `claims "${g.text}", which is on the gaps list`);
      }
      // A letter or an answer may say what the job needs, and name it: only what it says of them needs an entry.
      const claimed = draft.kind === "cv" ? words : new Set(line.text.split(/(?<=[.!?])\s+/).filter((s) => !aboutTheJob(s)).flatMap((s) => [...wordStems(s).keys()]));
      const jobWords = contentWords(jobText);
      const unbacked = [...claimed].filter((w) => reqWords.has(w) && !sourceWords.has(w) && !jobWords.has(w));
      if (unbacked.length) at("words", "warn", `the ad's words ${unbacked.map((w) => `"${stems.get(w) ?? w}"`).join(", ")} aren't in its entries: check they're fair`);
    }

    // Length of one line
    const n = line.text.split(/\s+/).length;
    if (draft.kind === "cv" && n > 40) at("length", "warn", `${n} words: a CV line reads best under about 30`);
  });

  // The draft as a whole
  const words = draft.lines.reduce((s, l) => s + l.text.split(/\s+/).length, 0);
  if (draft.kind === "cv") {
    const max = pack.choices.pages === 1 ? 500 : 950;
    if (words > max) add({ check: "length", level: "warn", message: `${words} words: likely over ${pack.choices.pages} page${pack.choices.pages === 1 ? "" : "s"} once rendered` });
    if (!draft.lines.some((l) => l.section === "Experience" || l.section === "Earlier experience")) add({ check: "section", level: "block", message: "a CV needs at least one Experience line" });
  }
  if (isShortKind(draft.kind)) {
    const max = draft.kind === "message" ? 150 : draft.kind === "reply" || draft.kind === "adjustments" || draft.kind === "counter" || draft.kind === "terms" ? 200 : 120;
    if (words > max) add({ check: "length", level: "warn", message: `${words} words: a ${draft.kind === "checkin" ? "check-in" : draft.kind === "thanks" ? "thank-you" : draft.kind === "message" ? "message" : "note"} reads best under ${max}` });
    const t = tidy(draft.lines.map((l) => l.text).join(" "));
    const hits = FILLER_PHRASES.filter((p) => new RegExp(`(^|[^\\p{L}])${escape(p)}($|[^\\p{L}])`, "u").test(t));
    if (hits.length) add({ check: "filler", level: "warn", message: `${hits.map((h) => `"${h}"`).join(", ")}: give a reason to write instead (a date they gave, something new since, a question)` });
  }
  if (draft.kind === "letter") {
    if (words > 400) add({ check: "length", level: "warn", message: `${words} words: a letter reads best at 200 to 300` });
    if (words < 150) add({ check: "length", level: "warn", message: `${words} words: short for a letter; 200 to 300 reads best` });
    const own = draft.lines.some((l) => l.own);
    if (!own && draft.ownSentence !== "declined") add({ check: "own", level: "block", message: "no sentence of their own yet: ask why this company and what they'd bring, or record that they'd rather not (ownSentence: declined)" });
    if (!own && draft.ownSentence === "declined") add({ check: "own", level: "warn", message: "they chose not to add a sentence of their own: what they'd say in their own words is the part recruiters weigh most" });
  }
  return { findings, blocked: findings.some((f) => f.level === "block") };
}

function sectionCheck(draft: Draft, line: Line, at: (c: CheckId, l: Finding["level"], m: string) => void, isRole: (r: string) => boolean): void {
  const s = line.section.trim();
  if (draft.kind === "cv") {
    if ((FILLED_SECTIONS as readonly string[]).some((f) => f.toLowerCase() === s.toLowerCase())) return at("section", "block", `${s} is filled in from the profile, never written`);
    if (!(CV_SECTIONS as readonly string[]).includes(s)) return at("section", "block", `"${s}" isn't a standard section (${CV_SECTIONS.join(", ")})`);
    if ((s === "Experience" || s === "Earlier experience") && !line.role) return at("role", "block", `an ${s} line needs the role it's under`);
  }
  if (draft.kind === "letter" && !(LETTER_SECTIONS as readonly string[]).includes(s)) at("section", "block", `"${s}" isn't a letter part (${LETTER_SECTIONS.join(", ")})`);
  if (line.role && !isRole(line.role)) at("role", "block", `"${line.role}" isn't a role or past life in the profile`);
}

function placeholdersAndIdentity(line: Line, pack: EvidencePack, at: (c: CheckId, l: Finding["level"], m: string) => void): void {
  const m = PLACEHOLDER.exec(line.text);
  if (m) at("placeholders", "block", `"${m[0]}" looks like a placeholder`);
  for (const id of IDENTITY) {
    if (id.key !== "always" && pack.choices.show[id.key]) continue;
    const hit = id.re.exec(line.text);
    if (hit) at("identity", id.key === "always" ? "warn" : "block", `"${hit[0]}": ${id.what}${id.key === "always" ? "" : ", which they haven't chosen to show"}`);
  }
}

function stockPhrases(line: Line, at: (c: CheckId, l: Finding["level"], m: string) => void): void {
  const t = tidy(line.text);
  const hits = STOCK_PHRASES.filter((p) => new RegExp(`(^|[^\\p{L}])${escape(p)}($|[^\\p{L}])`, "u").test(t));
  if (hits.length) at("stock", "warn", `stock phrase${hits.length === 1 ? "" : "s"}: ${hits.map((h) => `"${h}"`).join(", ")}`);
}
