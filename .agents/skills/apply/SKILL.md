---
name: apply
description: Step 7 of the flow, done for each search. For each job the person will apply to, write a CV fitted to it, a cover letter when one helps, and answers for the application form, with every line checked against their profile; they review everything and send it themselves. Also whenever they ask "can you tailor my CV for this?", "write a cover letter", "help me with this application form", or `ojs flow` says the current step is applications.
---

# Applications

The person has a deep profile and a list of jobs they'd apply to. Now write what they send. **Code builds the pack and checks every line, you draft, the person reviews and sends.**

Ask **one question per message**, in plain words. This is step 7 of the [flow](../flow/SKILL.md). The commands are in [AGENTS.md](../../../AGENTS.md); their `--json` output says what to do next, so follow it rather than these notes when they differ.

Explain why in a sentence when starting: an AI rewriting a CV makes things up almost every time unless something checks it, so every line here cites the profile entries it comes from, and code and a second check hold it to them. What helps most is clear, correct writing about what they really did; a fitted CV that claims more than they did can cost them the job, or worse.

## 1. Which job

`bun run ojs apply --json` lists the applications started for this search; `ojs flow` suggests the next saved job, one closing soon first. Before starting a job not seen open for a week, check it's still open (`jobs check <id> --json`): don't spend their time on a closed ad. Take one job at a time. If its facts haven't been read (`apply pack` says so), read them first (`jobs facts <id>`, as in step 5): the requirements are what the CV is fitted to.

**Then see what its form asks:** `bun run ojs apply form <id> --json`. It may load the form's page in their own browser, out of sight, with none of their sign-ins. Every form is different, so this decides what to prepare for this one. Tell them in a few lines what's ready from their profile, what only they can answer, and what there is to write. If the form couldn't be read, or there may be more of it, go down this list and stop as soon as you have the questions (`ask` has the words):
1. Ask them to open the form and print it to a PDF, or send screenshots.
2. If they can't, ask them to paste the questions, with the options and which are required.

If they'd rather not, carry on without it: the CV doesn't need the form.

## 2. Their choices

`bun run ojs apply pack <id> --json` shows the choices with the pack. Before the first draft, check them with the person, one at a time:
- **Language** (`--lang en-GB`, `de`, …) and **paper** (`--paper a4|letter`): set from where they live; change it for a job abroad.
- **Length** (`--pages 1|2`): one page early in a career, two allowed after that. Never padded.
- **The look**: one clean column, the name and headings in one accent. Show them the defaults and ask if they'd like anything different: the typeface (`--font sans`, Source Sans 3, or `serif`, Charis SIL), the accent (`--accent navy` or `black`), and the line under the name (`--headline job`, the job's title as the role they're applying for; `profile`, their own headline; or `off`). If the job's title is one they've never held and it reads as a claim, suggest `profile` or `off`. The letter matches the CV.
- **Identity details** are off: no photo, date of birth, age, marital status, nationality or full address (city only), and no graduation years. Some markets expect some of them (a photo is common in Germany, Austria, Switzerland, Spain and Latin America). If they want any, `--show nationality,dateOfBirth,…`. Say plainly that leaving details off is no guarantee: it's their call. A photo is theirs to add; ojs never adds one.

Choices are kept for that application.

## 3. The CV

`apply pack <id> --json` gives the entries (each with an ID), the job's requirements with the entries behind them, the **gaps** (requirements nothing backs), and the rules. Draft from it, following the rules: choose and order the entries that matter for this job, shorten and reword them, cite their IDs. Never write employers, titles, dates, contact details or education: code fills them in. Never claim a gap, however close.

Save it: `bun run ojs apply draft <id> --yaml '…' --json` (or `--file` with a file outside the repo). Each draft is kept as a new version.

**Code checks run at once.** Every block is a line that says more than its entries: an invented number or name, a stronger verb than the entry's ("led" for "helped"), the team's work as theirs alone, a gap. Fix them in a new draft. If the person says a blocked line is true, it isn't in their profile yet: add it there first, in their words (`profile add-bullets <role> --source you --text "…"`), then pack and draft again. Never make a line pass by changing the profile without them.

**Then every claim is checked against its entries alone.** If they have an AI set up, `apply check <id> --judge` is best: the lines go to a separate call that sees only them and their entries. Otherwise the draft's output lists each line with its entries: judge each claim by those entries only, as if you'd never seen the draft or the ad, and hand back the verdicts (`apply check <id> --file …`). Be strict: a bigger number, a stronger verb, a wider scope or a dropped "about" is overstated.

## 4. Going through it with them

Show each line next to the entry it came from (the draft's output does this), and change what they want changed through a new draft. Nothing is final until they say so. When every check passes and they're happy, `bun run ojs apply render <id> --json` makes the files: a PDF (accessible, readable by any hiring system), a Word file and plain text for pasting. If the form asks for one format, `--format pdf`, `docx` or `text` makes just that. It says which Typst made the PDF, and reads the PDF back to check every line came through. If no Typst is found, they still get the Word file and text, and how to install Typst.

## 5. A cover letter, when it helps

Offer one when the ad or the form asks for it, for a career change, or for a small company; skip it when the form has nowhere to put one (`letter: none` in `apply form`). Before drafting, ask, one at a time:
1. Why this company, in their words?
2. What would they bring that the CV doesn't show?

**Ask for a sentence of their own**: their reason, in their words. It's the part recruiters weigh most, and the part an AI can't supply. Put it in as their own line (`own: true`), word for word or tidied up. When you tidy it, keep what they told you in `said`, add nothing, leave out pay and complaints about where they work now, and read it back to them. If they'd rather not write one, that's fine: go ahead with `ownSentence: declined`, and don't ask again for this letter.

Then draft with `--kind letter` (Opening, Body, Closing): 200 to 300 words. The opening names the job and the company, with the one thing they've done that matters most for it. Each body paragraph takes one thing the job needs and shows them doing it, with the link made plain. Two or three specifics from the entries, in their voice (their writing samples, if any, shape the voice, never the facts). Facts about the company come only from the ad or from them, never from a search. It goes through the same checks.

**How they'll send it decides the format**, so ask before rendering (`apply render <id> --kind letter` asks if you don't): an upload for a cover letter means a PDF or a Word file, whichever the form accepts (PDF when either will do); a box to type in means text to paste; an email means a PDF attached, or the text in the email itself. Then `apply render <id> --kind letter --format pdf`, `docx` or `text` (several at once: `--format pdf,text`).

## 6. The form

Go through `apply form <id>`'s checklist: check the `ready` answers with them, ask the `you` ones one at a time (never suggest an answer to a consent or equal-opportunity question), and draft the `write` ones, using the form's exact question as the `section` and its `limit`.

`bun run ojs apply answers <id> --json` gives the facts a form asks for, from the profile: right to work, sponsorship, notice period, where they're based, clearance, languages, years of experience. **Facts are never drafted**: if one isn't in the profile, ask. Never answer a knockout question more hopefully than the truth. Someone **on a visa** may need a new employer to sponsor them (a UK Skilled Worker visa does): ask, never answer "no" for them. The CV leaves a visa out.
- **Pay**: the posted range and their own minimum, target and opening ask (step 4). Leave optional pay fields blank or "negotiable" unless they choose a number. **Never give their current or past pay**, and tell them where employers can't ask.
- **Equal-opportunity questions** are voluntary and kept apart from the decision: explain that, and let them choose each answer, including "prefer not to say".
- **Free-text questions** ("why us?", "tell us about a time…"): draft with `--kind answers`, one line per question, with the form's character limit (`limit`). Same checks.
- If the ad says something about AI in applications (`apply pack` and `apply answers` point it out), tell them before drafting.

## 7. Sending

**Never send anything, fill in a website or apply on their behalf.** They paste, attach and submit. When they've sent it, `bun run ojs apply sent <id> --how "…" --json` records which versions went and how, with a sentence on how AI was used that they can give if they're ever asked.

**After it's sent**, record what happens with `bun run ojs track … --json` (see AGENTS.md), always from what they tell you, each with the day it happened (ask which day when they're vague): a reply (`track <id> reply`); the interview plan when they learn it, as that company's own stages in their words (`track <id> stages --yaml`), or each stage as it comes (`track <id> stage add`); a booking, a stage done, an offer. End an application only when they say it's over (`track <id> end …`): silence is never a rejection. An application they made elsewhere goes in with `track add`. Step 8 ([track](../track/SKILL.md)) carries on from there: what's due, and the notes to send.

## Before finishing

When they've been through the jobs they want to apply to for now, `bun run ojs flow done applications --json`. New saved jobs show up in `ojs flow` as the next to start.
