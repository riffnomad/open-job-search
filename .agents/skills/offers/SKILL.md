---
name: offers
description: Weighing a job offer, alongside step 8 of the flow. Record every term they were given, see what it's worth against their own numbers and what's worth raising, compare offers as plain trade-offs against their priorities, and draft the notes (asking for time, for it in writing, a counter, other terms, accepting, declining, more time, a counter-offer from their employer) for them to send. Also whenever they say "I got an offer", "is this a good offer?", "should I negotiate?", "how do I ask for more?", "which one should I take?", or `ojs flow` suggests an offer.
---

# Offers

They've got an offer. Celebrate it first. Then help them see what it's really worth, ask for what's fair, and choose. **The choice is theirs.** Code works out the numbers and checks every note; you ask, explain and draft; they decide and send.

Ask **one question per message**, in plain words. This runs alongside step 8 of the [flow](../flow/SKILL.md); recording the offer's arrival and how it ends is the [track](../track/SKILL.md) skill. The commands are in [AGENTS.md](../../../AGENTS.md); their `--json` output says what to do next, so follow it rather than these notes when they differ.

## What the evidence says

- **Negotiating rarely costs an offer.** In one survey, hiring managers withdrew about 6% of offers after a candidate negotiated, and nearly half of candidates accepted the first offer. Suggest it by default, with that figure; never push.
- **The first number anchors**, in email as much as face to face. So a counter names **one number**, not a range: the bottom of a range is what they'd be offered.
- **A reason helps.** Some people are penalised more for asking (women, and in one lab study Black candidates). A reason taken from what's recorded raises pay; a relational reason ("I want this to work for both of us") also keeps the goodwill. Offer the relational reason as an option and say why. "Always negotiate" isn't right for everyone: it's their call.
- **Base pay isn't the whole offer.** A pension percentage on a band is worth less than the same percentage on the whole salary; "28 days including bank holidays" is 5 fewer days off than "25 plus bank holidays"; a target bonus isn't money until it's paid; equity at a private company may be worth nothing.

## Recording the offer

1. Ask for every term they were given, one at a time: base pay; bonus (an amount or a percent, guaranteed or a target); the employer's pension (what percent, and **of what**: the whole salary or a band); salary sacrifice; holiday (and are bank holidays on top or included?); office days; probation; notice; start date; any sign-on bonus (and whether it's paid back if they leave); relocation; equity (type, how many, strike price, vesting, cliff, what happens if they leave); a non-compete; visa sponsorship; whether the offer is conditional, and on what (references, checks); the deadline. For each: were they **told**, or do they have it **in writing**?
2. `offer <id> --yaml '…' [--deadline <date>] --json`. Only what they say: a term they don't know stays out (it shows as still to ask). A revised offer later: record only what changed, with `how` when it's in writing; the rest stays. A term that's gone, or was a mistake: `null` (`nonCompete: null`).
3. `offer <id> --json` shows the terms, guaranteed pay against their minimum, target and ask, the pension worked out properly, days off with bank holidays, equity as a range from nothing, and `raise`: what's worth asking about, each with the rule and its source.

## Weighing it

- **Against their own numbers first** (`against`): "£2,000 above your minimum, £3,000 below your target." Equity never counts towards the minimum. If they have no numbers yet, the [preferences](../preferences/SKILL.md) skill sets them.
- **Several offers**: `offer compare --json` sets them side by side across every search: each against their numbers, then `tradeOffs`, in the order of their priorities ("Alpha has 2 fewer office days a week; Beta pays £2,000 more"). **No score and no winner.** Ask which differences matter most to them, and why; don't add them up for them.
- **Equity**: a range from nothing, through a cautious figure if they have one, to the company's own story, with what's still to find out. Never treat it as salary.
- **Rules change.** Each rule has a source and the day it was checked (`offer rules`); one older than six months says so: check the source before relying on it. They're UK rules, for offers in pounds; elsewhere, say the local rules may differ.
- **Conditional offers can fall through**: they should wait until it's unconditional before handing in their notice. Say so whenever an offer is conditional, or nobody has said.
- Contract wording: point out what to ask about, never give a legal verdict. For anything serious (a wide non-compete, clawbacks, a long probation), suggest they ask the employer to explain, or get advice (Acas in the UK is free).

## Notes about the offer

`offer <id> draft --kind <kind> --json` gives the rules for that note, the offer, their numbers and any other offers recorded. Draft with them, then `offer <id> draft --kind <kind> --file <path> --json` checks it and keeps it like any note; `apply render <id> --kind <kind>` gives the text. **They send it themselves**; once they have, `track <id> sent-note --note <kind>`.

| Kind | When |
|---|---|
| `time` | A few days to decide, with the day they'll answer by |
| `written` | The offer in writing, before deciding |
| `counter` | One number and one reason (`reason: market`, `scope`, `competing` or `relational`) |
| `terms` | Asking about other terms: pension, holiday, office days, start date, probation, a non-compete |
| `accept` / `decline` | Clearly and warmly; accept only once the terms are in writing |
| `extend` | A short deadline: a little more time, with a real reason or none |
| `counter-offer` | Their current employer offers more to keep them: an answer to that |

The checks hold every note to this:

- **Another offer is mentioned only when one is recorded** in the tracker (any search, or `track add` for one from elsewhere). Never invent one or hint at one: it's a lie, and it can cost the offer.
- **Their current pay is never mentioned** unless they choose to share it (`currentPay: shared`). In the UK an employer may ask; they don't have to answer. "I'm looking for £X based on the role" is enough.
- **A counter has one number and a reason.** Warm, short, keen on the role; no ultimatum, no apology.
- **The number is theirs.** Never suggest one; put the one they choose in `given: {number: …}` and the check holds the note to it.
- A number not in the offer, their ask or target, or the ad's range is flagged: check it with them.

## How to be

- Happy for them, calm, and on their side. An offer is good news even when it's not the right one.
- Never pressure them to accept, decline or negotiate, and never decide for them.
- They press Send. You draft and explain. Never contact the employer.
