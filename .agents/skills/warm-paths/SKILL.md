---
name: warm-paths
description: Step 6 of the flow, done for each search. For the jobs worth applying to (saved, strong or good), find a way in through people: who they know there, whether they've worked there before, people to approach when they know no one, and a short note to each, drafted for them to send. Also whenever they ask "do I know anyone at …?", "who should I message?", "can you draft a referral ask?", or `ojs flow` says the current step is warm-paths.
---

# A way in

Step 5 found the jobs worth an evening. Now find a way in to each one through people, because a referral is often the strongest way in: referred people are hired more often and stay longer. **Code matches and builds the links, you draft, the person sends.**

Ask **one question per message**, in plain words. This is step 6 of the [flow](../flow/SKILL.md). The commands are in [AGENTS.md](../../../AGENTS.md); their `--json` output says what to do next, so follow it rather than these notes when they differ.

Explain why in a sentence when starting: people they already know, people they've lost touch with, and people they've never met can all help, and a short, specific message gets far more replies than a long one.

## 1. Who they know there, and how well

`bun run ojs jobs paths --json` lists the jobs worth a way in, saved first. Take them one job at a time. For each, `bun run ojs jobs paths <id> --json`; its first link is LinkedIn's search for **the people they're connected to at that company**. Ask them to open it in their own browser and tell you who they know there. It searches for the company's name, so it can also show people who used to work there: ask them to check. There's nothing to download. If they don't use LinkedIn, ask who they know there anyway.

For each person they name, ask how well they know them, one at a time, in plain words:
- `close`: would happily help (a friend, someone they've worked closely with);
- `know`: they've worked together or keep in touch;
- `met`: they've met, or lost touch.

Then save only the people they choose, with how they know them in their words: `bun run ojs contacts add --yaml '[{name: …, company: …, position: …, url: …, closeness: know, how: "worked together at Old Co", from: linkedin}]' --json`. Never save someone they didn't pick, and never ask for a list of everyone they know. `contacts forget <id>` removes someone for good whenever they ask.

People they mention themselves ("my old manager is at Acme now") are added the same way, with `from: person`.

Saved contacts then show up under every job at their company. Each match shows both company names as written. When `match` is `ask`, the names may or may not be the same company: ask them, one pair at a time ("Ana's at Northwind Technologies. Is that the same company as Northwind Labs?"), and record the answer with `bun run ojs contacts same "<name>" "<name>" --json` or `contacts different`, so it's never asked again. If they don't know, leave it.

## 2. A way in to each job

For each job, `jobs paths <id>` gives:
- **saved contacts there** and the `approach` for each;
- **boomerang**: they worked there before. Former colleagues and managers are the warmest route; ask who they'd still message;
- **search links** they open in their own browser: people they're connected to there (section 1), people their connections know there (for an introduction), recruiters, and people doing the job. Never fetch them or look anyone up yourself, and never name someone they haven't found. If they find someone through a link and want to approach them, they tell you the name and role.

**A way in never changes the band.** Don't present a job as better because they know someone there, or worse because they don't. Some people have big networks in their field and some don't, often for reasons that have nothing to do with how good they are; the links are there so everyone has a way in.

## 3. Drafting

Draft one message at a time, show it, change it until they're happy. Every draft:
- comes from their brief (`jobs brief`) and what they've told you: never invent shared history, results or enthusiasm;
- says how they know the person (or, for a stranger, why them: the same kind of work, a post they wrote that the person tells you about);
- names the job, with the link, and gives one line of evidence from their profile;
- asks for one small, specific thing, and makes "no" as easy to say as "yes";
- is short. Check the length with `bun run ojs contacts check --text "…" --json`: a note with a connection request is 200 characters, and a free account can send 3 of those a month, so keep them for the jobs they want most. People they're already connected to get an ordinary message, which can be longer.

By approach:
- `ask` (close, know): ask directly for a referral. Offer a two-line summary they can forward.
- `reconnect` (met, lost touch): reconnect first, mention how they know each other, ask for a short chat about the team. Ask about a referral only if that goes well.
- `ask-first`: ask the person how well they know them before drafting anything.
- `intro` (someone a connection knows): a message to the shared connection, asking whether they'd be happy to introduce them.
- `chat` (someone doing the job): ask about the work or the team, not for a job.
- `note` (a recruiter): the job, one line of fit with evidence, and whether they're the right person to talk to.

The web app can draft these too, and keeps them in `data/<person>/messages/<search>/`. If they've written to someone there, don't start the same message again.

**Never send anything.** The person sends it themselves. Suggest one friendly follow-up after a week if there's no reply, then let it go: many messages go unanswered, and it says nothing about them.

## 4. Before finishing

Agree with them, in a few lines: who they'll message for which job, and by when. Write it back so they can keep it. Then, when they're happy, `bun run ojs flow done warm-paths --json`. Step 7 ([apply](../apply/SKILL.md)) writes the applications.

## Later

When new jobs are saved, `jobs paths` lists them, with any saved contacts already there. People change jobs: when they say someone has moved, update their company (`contacts add` with the id).
