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
- **The plan from the ad**: when they don't know the plan yet, the ad may say it. `track <id> stages --source ad` shows the ad: if it describes the process, give each stage with the ad's exact words (`quote`); code checks every quote and leaves out a stage whose quote isn't there. If the ad says nothing about it, record nothing: never guess a process. Show them the stages before recording, and say it's what the ad says, which the company may change.
- **A stage**: `booked --on <date[Thh:mm]>`, then `done [--heard-by <date>]` when it's happened (ask whether they were told when they'd hear), then `passed` or `not-passed` when they know. Once a stage is booked, offer to prepare a brief for it; once it's happened, a debrief while it's fresh: both are the [interview](../interview/SKILL.md) skill.
- **An offer**: celebrate it. Record it with every term they were given (`offer <id> --yaml '…' [--deadline <date>]`; `track <id> offer [--deadline <date>]` when they have no terms yet). Weighing it, comparing offers and the notes to ask for more are the [offers](../offers/SKILL.md) skill.
- **The end**: `track <id> end <outcome>`, only when they say it's over. Silence is never a rejection, a closed ad isn't a no (`jobs check` may find one closed: the application carries on), and a stage not passed doesn't end it unless they say so. Ask before `no-reply`, never assume it.
- **A mistake**: `track undo <id>` shows the last thing recorded; `--yes` once they agree.

## What's due, and the notes

Code works out what's due in working days, from what's recorded. The defaults come from hiring surveys and career advice: a check-in 7 working days after sending and one more 7 later, then stop; asking at 6 weeks whether to stop waiting; a thank-you after each stage; a check-in 2 working days after the day they were promised an answer, or 7 after a stage with no date; a reminder the day before a stage and 2 days before an offer's deadline. Each is theirs to change: `prefs set --usual --yaml "reminders: {checkin: 10}"` (0 or false turns one off).

- **Offer, never push.** "A thank-you to the panel is worth sending today: shall I draft one?" If they'd rather not, leave it: `track <id> skip thanks --stage <stage>` (or `skip checkin`, `skip prepare --stage <stage>`; `skip ask-no-reply` when they'd like to keep waiting), so it isn't raised again.
- **A check-in needs someone to write to.** When there's nobody, say so. Someone they know at the company may help (`jobs paths <id>`), or a name they have (`track <id> contact`). Don't suggest writing to a general inbox as if it were a person.
- **Drafting**: `apply draft <id> --kind checkin|thanks|reply|withdraw --file <path>`, then `apply render <id> --kind <note>` for plain text to paste. Short, to someone by name when there is one. A line about the process needs no source, but every name and date in it must be recorded, or given by them. A line about their experience cites its entries, as in a letter. A check-in gives a reason to write (the date they were promised, something new since, a question): never "just checking in". For a thank-you, ask them for one thing from the conversation to mention (a debrief, if there is one, already has it). A withdrawal is short and kind. Keep what they gave you in the draft (`given: {stage, to, told, message}`), word for word, never your own additions: its names and numbers then count as known.
- **Once they've sent it**: `track <id> sent-note --note <kind> [--to "…"]`. That stops the reminder; after a first check-in, a second comes later, then nothing.

## How it's going

When they ask "how's my search going?", or after a run of answers, `track stats --json` counts how this search's applications went: answers, stages, offers, by band, where the job was found, whether they had a way in, and whether a letter went.
- **Say the counts as they are**: "3 of 7 heard back". Hearing back includes a no; `forward` is a stage or an offer, and is what groups are compared on. Below 20 there are no percentages, and never say one thing caused another. Applications sent in the last two weeks or so with no answer aren't counted; silence after that is unknown, not a no.
- **Suggestions are questions**: `suggestions` has any worth asking ("none of 12 maybe jobs moved forward, and 6 of 12 strong or good ones did: keep applying to maybe jobs?"). They come only when chance alone would rarely leave a gap that wide, so usually none before a few dozen applications: if they ask sooner, say it's too early to tell, and don't read a pattern into the counts yourself. Ask one at a time, gently. On their answer, `track nudge <id> --changed` or `--kept`; it's asked again only after 3 more applications. Nothing changes unless they say so, and a change to preferences still goes through `prefs set`.
- With no replies at all after ten or more, be kind: silence is common, and it may be chance. Offer to look at the CV and the jobs chosen together, never to blame them.

## After a no

Be kind and brief. Ask if they'd like to note why, in their words or the company's quoted (`--reason`); it never changes a fit by itself. Asking for feedback is their call. Don't draw lessons from one rejection; patterns come later, from counts across many (`track stats`).

## Finishing

The step stays open while any application is open. When they stop for now, say what's coming next (the next stage, the next reminder) so the next session picks it up.
