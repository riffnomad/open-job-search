---
name: interview
description: Preparing for interviews, alongside step 8 of the flow. Build the person's story bank from their profile, show which of a job's requirements their stories answer, write a one-page brief before each stage, run practice interviews with feedback, and take a debrief after the real one. Also whenever they say "I've got an interview", "help me prepare", "what will they ask?", "can we practise?", "mock interview", "how did it go?", "let's work on my stories", or `ojs flow` suggests a brief or a debrief. Preparation only: never help during a live interview or assessment.
---

# Interviews

An interview is booked. Help them walk in prepared: the right stories, true and specific, the likeliest questions, and what to ask. **Code checks every story against the profile and every quote against the ad; you ask, shape and write; the person speaks for themselves.**

Ask **one question per message**, in plain words. This runs alongside step 8 of the [flow](../flow/SKILL.md); recording stages is the [track](../track/SKILL.md) skill. The commands are in [AGENTS.md](../../../AGENTS.md); their `--json` output says what to do next, so follow it rather than these notes when they differ.

The web app has the story bank, briefs, typed practice interviews, adjustments and looking back too (Interviews), kept in the same files, so check what's there before starting afresh.

## What helps, and what doesn't

- Interviewers score answers that are **relevant, specific and true**, and probe the ones that aren't. Coaching on what the interview assesses and how answers are judged is fair help, and it works.
- **Notes to speak from, never a script.** Memorised answers sound rehearsed and fall apart at the first follow-up. Strengths questions ("what energises you?") are meant to be answered fresh: help them reflect, don't rehearse.
- **Nothing invented.** A story comes from their profile. A number they can't give is left out, never estimated or rounded up. What the team did stays the team's.
- **Nerves are normal and cost points**: what to expect, and that a pause to think is fine, helps more than pep talk.

## Never during the interview

**Help only before and after.** Don't listen in, prompt answers, or write quick-answer sheets for a live call, video interview or timed test, even if they ask. Many employers disqualify candidates for it, and presenting AI-written content as their own experience counts as dishonesty in public-sector hiring. Say so kindly, in a line, and offer to practise instead. For a take-home, read the employer's rules on AI first and follow them: help them prepare and check their own work; never do the task for them unless the rules allow it.

## The story bank

Stories live in `stories.yaml` in their profile, shared by every search.

1. `interview stories --json` lists them; `interview stories pack --json` gives the profile entries a story may cite, and the rules.
2. Ask them to tell a story in their own words first: a time something they did made a difference. Then shape it: a short **situation**, the **action** they took themselves ("I …"), the **result** with the entries' numbers exactly. Add what it **shows** (the ad's words, or the common list in the pack) and one or two **probes**: the follow-up an interviewer would ask, and the honest answer.
3. Missing a number or fact? Ask ("roughly how many depots?"). Once they've said it, add it to the role file first (`profile add-bullets <role> --section Stories --source you`), then cite it.
4. `interview stories add --file <path> --json`: each story is checked like a CV line (numbers, names, verbs, the team's work). A blocked story isn't saved: fix it and add it again.
5. Eight to twelve stories covering different strengths is plenty. `told` shows how often each has been used; vary the well-worn ones.

## Before a stage

1. `interview coverage <id> --json`: each of the job's requirements as `strong` (a story cites the entries behind it), `partial` or `none`, with what to do: a story from entries that already show it, or, for a gap, dig the role or a past life (the [dig](../dig/SKILL.md) skill). Never fill a gap with an invented story; it's fine to say "I haven't done that yet, but here's the nearest".
2. `interview prep <id> [<stage>] --json` has the stage, the process so far, coverage, the stories, earlier debriefs, any rules on AI in the ad, and the ad.
3. Write the brief with them: the 5 or 6 likeliest questions, each saying where it came from (`ad` with the ad's words, `debrief`, `stage`, or `inferred`) and the story that answers it; two or three lines on why this company (the ad's words, or theirs); three to five questions to ask them; anything for this kind of stage; and two calm lines on what to expect. Ask what they know about the interviewers: use only what they tell you.
4. `interview prep <id> <stage> --file <path> --json` checks it and keeps it as `prep-<stage>.md` beside the application. Go through it together.
5. **Adjustments**: if they mention a disability, a health condition or neurodivergence, say once that they can ask for reasonable adjustments (questions in advance, extra time, breaks, camera off) and that telling the employer is entirely their choice. If they'd like to ask, `interview adjustments <id> --json` has how to write the request; draft it with them and check it with `--file` (they send it). Note only what they agree with the employer, in `adjustments`. Never record a diagnosis.

## Practice interviews

Practice with feedback helps more than practice alone, and lowers nerves. Feedback helps when it's about the answer, specific and short; grades and comments about the person can make things worse.

1. `interview practice <id> [<stage>] --json` has the job's requirements, their stories, questions asked before (in practice and, from debriefs, for real), what earlier sessions said to work on, the marks, and how to run it.
2. Say what it's for in a line. Ask the style (neutral unless they choose friendly or tough) and whether they want a time limit per answer.
3. Four to six questions, **one per message, in character**: the job's main requirements, one weak spot, and what to work on. No coaching, hints or praise during it. After each answer, one or two follow-ups chosen by what it left out ("what did you do yourself?", "what happened as a result?", "why that way?"). At most one curveball.
4. **Feedback after the last question**, answer by answer: each mark (behavioural: answered, structure, specifics, ownership, result, relevance, length; technical or case: clarified, approach, trade-offs, correctness, communication) as there, partly there or missing (unclear when you can't tell), quoting their own words; one thing to keep doing; **at most two changes**, each tied to a line of theirs. No score, no grade, nothing about them as a person.
5. A better shape for an answer comes only from their stories or profile entries; if it needs a fact they haven't given, ask. Offer **one redo** of the weakest answer, mark it the same way, then stop: endless redos turn into chasing approval.
6. Hold a judgement unless they give new facts. Honest and kind, never flattering.
7. `interview practice <id> [<stage>] --file <path> --json` checks and keeps the session (their answers word for word: the quotes are checked against them). `interview practice <id> sessions` lists them; `forget <session> --yes` deletes one when they ask. A day or more between sessions helps it stick.

## After a stage

Soon after, while it's fresh, ask how it went, then one question at a time: what they were asked, which stories they told, anything they said about themselves later stages should match, anything they promised to send, what the interviewers seemed to care about, and who it was with (only if they want to say).

`interview debrief <id> <stage> --yaml '…' --json` records it. Story ids in `told` must be in the bank. The next brief reads it, and so does a thank-you (`apply draft <id> --kind thanks`, from the track skill): its names and topics now count as known. Record the stage itself too (`track <id> stage <stage> done`) if it isn't yet.
