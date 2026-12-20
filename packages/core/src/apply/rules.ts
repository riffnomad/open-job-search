/** How an application is written, and what to tell the person first: the same words for an agent and the web app. */
import { CV_SECTIONS } from "./draft.ts";

/** How the writer writes: the rules the checks hold them to. */
export const WRITING_RULES = `How to write it:
- Every line comes from entries in the pack, and cites their IDs in from. Nothing else may be claimed.
- Never write employers, job titles, dates, contact details or education: code fills them in from the profile.
- Choose the entries that matter for this job, order them, shorten and reword them. Use the ad's words only where an entry backs them.
- Keep every number exactly as the entry has it. Keep the verb no stronger than the entry's (assisted < helped < built < led < founded). What "we" or "the team" did stays the team's.
- Never claim anything on the gaps list, or anything like it.
- CV sections: ${CV_SECTIONS.join(", ")}. Experience lines name their role (role: the name in the pack); 2 to 5 for recent roles, fewer for older ones. Earlier experience for past lives when they help this job. Skills only as listed and shown in entries. A summary is optional: one or two lines.
- Letter (Opening, Body, Closing): first ask the person, one question at a time, why this company and what they'd bring that the CV doesn't show. Put their words in as their own line (own: true, no from). If they'd rather not, go ahead and set ownSentence: declined. 250 to 350 words, two or three specifics with sources, facts about the company only from the ad or what they told you.
- Form answers (kind: answers): one line per question, section: the question, limit: its character limit. Facts (right to work, notice, salary, equal-opportunity questions) are never drafted: see apply answers.
- Notes after applying (kind: checkin, thanks, reply, withdraw): a few short lines, written to someone by name when there is one (ojs track <id> shows who). A line about the process (the stage, the date, who they met, what was discussed) needs no from, but every name and date in it must be one ojs has recorded, or one the person gives you. A line about their experience cites its entries as usual. A check-in gives a reason to write: the date they were promised, something new since, a question. Never "just checking in". A thank-you names one thing from the conversation, which you ask them for. A withdrawal is short and kind, and gives no reason unless they want to.
- Plain words. No stock phrases ("passionate about", "proven track record").`;

/** Sentences in the ad that may set rules on AI in applications. */
export function aiPolicy(text: string): string[] {
  return text
    .split(/(?<=[.!?])\s+|\n+/)
    .filter((s) => /\b(AI|A\.I\.|artificial intelligence|ChatGPT|generative|LLMs?|large language model)\b/.test(s) && /\b(appl(y|ication|icant)s?|CV|résumé|resume|cover letter|candidates?)\b/i.test(s))
    .map((s) => s.trim())
    .slice(0, 3);
}

export const LETTER_FORMAT_QUESTION =
  "How will they send the letter? If the form has an upload for a cover letter, a PDF or Word file (whichever the form accepts; PDF when either will do). If it only has a box to type in, text to paste. If they're emailing it, a PDF attached, or the text in the email itself.";
