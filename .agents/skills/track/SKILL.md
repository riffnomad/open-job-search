---
name: track
description: Step 8 of the flow, done for each search. Where each application stands once it's sent, what's due (a check-in, a thank-you, a stage tomorrow, an offer's deadline), and the notes to send, drafted for the person to send themselves. Also whenever they say "they replied", "I've got an interview", "I didn't get it", "I got an offer", "what's due?", "should I follow up?", or `ojs flow` shows something due.
---

# Keeping track

Applications are out. Now keep track of each one from what the person tells you, and say when something is due. **Code keeps the record and works out what's due; you ask, record and draft; the person sends every note themselves.**

Ask **one question per message**, in plain words. This is step 8 of the [flow](../flow/SKILL.md). The commands are in [AGENTS.md](../../../AGENTS.md); their `--json` output says what to do next, so follow it rather than these notes when they differ.

## Starting a session

`bun run ojs flow --json` has `due`: what's due today on this search. Say it first, in a line ("Your panel at Northwind is tomorrow, and a thank-you to Globex is due"). Then ask what's happened since last time. `bun run ojs track --json` lists every application; `track due --json` only what's due.

## Recording what happened

Record exactly what they say, nothing more, each with the day it happened (`--on`). When they're vague ("last week"), ask which day: code refuses to guess.
- **A reply**: `track <id> reply [--from "…"] [--note "…"]`. Whoever wrote is someone to write to later. Others go in with `track <id> contact "<who>"`, in their words.
- **The interview plan**: each company has its own stages. When they know the plan, record it all at once, in their words: `track <id> stages --yaml '[…]'`. When they don't, record each stage as it comes: `track <id> stage add "…"`. Both work, mixed, and the plan can change later: a round added, one skipped, renamed or moved.
- **A stage**: `booked --on <date[Thh:mm]>`, then `done [--heard-by <date>]` when it's happened (ask whether they were told when they'd hear), then `passed` or `not-passed` when they know.
- **An offer**: `track <id> offer [--deadline <date>]`. Celebrate it. Step 9 (offers) will help weigh it; until then, compare it with what they wanted (`prefs`) when they ask.
- **The end**: `track <id> end <outcome>`, only when they say it's over. Silence is never a rejection, a closed ad isn't a no, and a stage not passed doesn't end it unless they say so. Ask before `no-reply`, never assume it.
- **A mistake**: `track undo <id>` shows the last thing recorded; `--yes` once they agree.

## What's due, and the notes

Code works out what's due in working days, from what's recorded. The defaults come from hiring surveys and career advice: a check-in 7 working days after sending and one more 7 later, then stop; asking at 6 weeks whether to stop waiting; a thank-you after each stage; a check-in 2 working days after the day they were promised an answer, or 7 after a stage with no date; a reminder the day before a stage and 2 days before an offer's deadline. Each is theirs to change: `prefs set --usual --yaml "reminders: {checkin: 10}"` (0 or false turns one off).

- **Offer, never push.** "A thank-you to the panel is worth sending today: shall I draft one?" If they'd rather not, leave it.
- **A check-in needs someone to write to.** When there's nobody, say so. Someone they know at the company may help (`jobs paths <id>`), or a name they have (`track <id> contact`). Don't suggest writing to a general inbox as if it were a person.
- **Drafting**: `apply draft <id> --kind checkin|thanks|reply|withdraw --file <path>`, then `apply render <id> --kind <note>` for plain text to paste. Short, to someone by name when there is one. A line about the process needs no source, but every name and date in it must be recorded, or given by them. A line about their experience cites its entries, as in a letter. A check-in gives a reason to write (the date they were promised, something new since, a question): never "just checking in". For a thank-you, ask them for one thing from the conversation to mention. A withdrawal is short and kind.
- **Once they've sent it**: `track <id> sent-note --note <kind> [--to "…"]`. That stops the reminder; after a first check-in, a second comes later, then nothing.

## After a no

Be kind and brief. Ask if they'd like to note why, in their words or the company's quoted (`--reason`); it never changes a fit by itself. Asking for feedback is their call. Don't draw lessons from one rejection; patterns come later, from counts across many.

## Finishing

The step stays open while any application is open. When they stop for now, say what's coming next (the next stage, the next reminder) so the next session picks it up.
