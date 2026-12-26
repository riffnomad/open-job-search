/** How an application is written, and what to tell the person first: the same words for an agent and the web app. */
import { CV_SECTIONS } from "./draft.ts";

/** How the writer writes: the rules the checks hold them to. */
export const WRITING_RULES = `How to write it:
- Every line comes from entries in the pack, and cites their IDs in from. Nothing else may be claimed.
- Never write employers, job titles, dates, contact details or education: code fills them in from the profile.
- Choose the entries that matter for this job, order them, shorten and reword them. Use the ad's words only where an entry backs them.
- Keep every number exactly as the entry has it. Keep the verb no stronger than the entry's (assisted < helped < built < led < founded). What "we" or "the team" did stays the team's.
- Never claim anything on the gaps list, or anything like it.
- CV sections: ${CV_SECTIONS.join(", ")}. Experience lines name their role (role: the name in the pack); 2 to 5 for recent roles, fewer for older ones. Earlier experience for past lives when they help this job. Projects, Talks, Volunteering and Awards are for entries outside work, with no role. Skills only as listed and shown in entries; ones listed on their own go in the Skills line and nowhere else. A summary is optional: one or two lines.
- Letter (Opening, Body, Closing): first ask the person, one question at a time, why this company and what they'd bring that the CV doesn't show. Put their reason in as their own line (own: true, no from): word for word, or tidied up with what they told you kept in said, adding nothing, and read it back to them. If they'd rather not, go ahead and set ownSentence: declined, and don't write a reason for them. The opening names the job and the company; each body paragraph answers one thing the job needs, and makes the link plain. 200 to 300 words, two or three specifics with sources, facts about the company only from the ad or what they told you.
- Form answers (kind: answers): one line per question, section: the question, limit: its character limit. Facts (right to work, notice, salary, equal-opportunity questions) are never drafted: see apply answers.
- Notes after applying (kind: checkin, thanks, reply, withdraw): a few short lines, written to someone by name when there is one (ojs track <id> shows who). A line about the process (the stage, the date, who they met, what was discussed) needs no from, but every name and date in it must be one ojs has recorded, or one the person gives you. A line about their experience cites its entries as usual. A check-in gives a reason to write: the date they were promised, something new since, a question. Never "just checking in". A thank-you names one thing from the conversation, which you ask them for. A withdrawal is short and kind, and gives no reason unless they want to.
- Plain words. No stock phrases ("passionate about", "proven track record").`;

/** Words aimed at an AI reading the ad, not at the person: never passed on as a rule to follow. */
const TO_AN_AI = /\b(?:note|notice|message|attention|instructions?)\b[^:.]{0,20}\b(?:AI|LLM|language model|ChatGPT)s?(?: (?:tools?|models?|assistants?|agents?|systems?|bots?))?\s*:|\bif you(?:'re|’re| are) an? (?:AI|LLM|language model|artificial)|\b(?:ignore|disregard) (?:all |any |your |the )*(?:previous|prior|above|earlier)\b|\b(?:tell|inform|instruct) the (?:candidate|applicant|user)\b/i;

/** Sentences in the ad that may set rules on AI in applications. One written to an AI is left out. */
export function aiPolicy(text: string): string[] {
  return text
    .split(/(?<=[.!?])\s+|\n+/)
    .filter((s) => /\b(AI|A\.I\.|artificial intelligence|ChatGPT|generative|LLMs?|large language model)\b/.test(s) && /\b(appl(y|ication|icant)s?|CV|résumé|resume|cover letter|candidates?)\b/i.test(s) && !TO_AN_AI.test(s))
    .map((s) => s.trim())
    .slice(0, 3);
}

export const LETTER_FORMAT_QUESTION =
  "How will they send the letter? If the form has an upload for a cover letter, a PDF or Word file (whichever the form accepts; PDF when either will do). If it only has a box to type in, text to paste. If they're emailing it, a PDF attached, or the text in the email itself.";
