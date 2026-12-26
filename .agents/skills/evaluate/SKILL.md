---
name: evaluate
description: Step 5 of the flow, done for each search. Find jobs on the job boards that fit, read each promising ad, judge how it fits the person and why, go through the list with them, keep the ones worth applying to, and plan how often to look again. Also whenever they ask "what's new?", "anything good?", "is this job worth it?", paste a job link, or `ojs flow` says the current step is jobs.
---

# Finding and scoring jobs

Steps 1 to 4 built who the person is, what they're aiming for and what they want from a job. Now we find jobs and say, for each one, whether it's worth an evening: what rules it out, what it gives them, whether they can get it, and how sure that is. **Code does the sums, you read the ads, the person decides.**

Ask **one question per message**, in plain words. This is step 5 of the [flow](../flow/SKILL.md). The commands are in [AGENTS.md](../../../AGENTS.md); their `--json` output says what to do next (`question`, `run`, `why`), so follow it rather than these notes when they differ.

## 1. Find jobs

- `bun run ojs jobs sources --json` lists the job boards. Pick the ones that fit where and how they want to work (country, remote, the field) and say which and why in a sentence. A board that needs a key or is switched off: tell them what it would add and let them choose.
- `bun run ojs jobs search <board> --json` searches the search's own titles. A company they want to work for: `companies keep <name>` finds a way to its jobs and adds it to the plan (a link to its job board: `jobs fetch <link>`).
- Offer to look beyond the ads: "Shall I suggest some employers round there who hire for this, even if they aren't advertising?" On their yes, `companies suggest --json`, then go through them a few at a time: the name, why it might suit them, and that these are ideas you haven't confirmed (one may have closed or moved). `companies keep` or `drop` each on their word. For one with no way to its jobs, offer to read its careers page with them, or give them the link.
- `bun run ojs jobs list --json` shows what's been found, by band. It's also the answer to "what's new?" without searching again.

## 2. Read and judge

`bun run ojs jobs todo --json` lists the jobs still to read or judge, the ones like theirs first, 10 at a time, with the command to `run` for each.

- **Facts first** (`jobs facts <id>`): judge the ad alone, never the person. Quote the ad's exact words; leave out what it doesn't say.
- **Then fit** (`jobs fit <id>`): judge from the prompt it gives you, with the brief, never the full profile. The brief has no name, age or dates on purpose.
- Work through a few, then show them. Don't judge 40 jobs in silence.
- `--judge` hands one to the configured AI instead; `jobs todo --judge` does the list. Use it when they'd rather not wait, or for a long list.

## 3. Go through them with the person

For each strong or good job, in a few lines:
- the **band** and the **confidence**, never a percentage or a score out of 100;
- **why it fits**, in their terms (what they ranked first), with the ad's words;
- **what's missing or unknown** ("pay not stated", "asks for Kubernetes, which you haven't used");
- for an old ad (`age.stale`), that it **may be filled**: worth a quick check before writing anything;
- for a job held at maybe by `checkFirst`, the gate to check ("it asks for NMC registration, which your profile doesn't mention: do you hold it?"). If they do, add it to their profile and judge the fit again;
- for a job held at maybe by `tooFar`, the place and how far it is, and leave it to them: some would travel further for the right job. If so, change `locations` or `commute` on their yes;
- for a job held at maybe by `doubts`, the rule and the ad's words ("it says varied shifts, which may mean nights"): worth asking before writing anything. For `silentOn`, the rules the ad says nothing about, to ask before applying;
- for `noRequirements`, that nobody can say yet whether they'd get it: open the ad together and read the rest;
- for `against`, what it is (casual work, a private hospital) and that it's a band lower for it, not ruled out;
- for a job with `ask`, that it could be good and what to ask the employer first (pay, hours): only the ad's silence holds it down;
- for someone who needs a visa, **sponsorship**: what the ad says first, then `sponsor` in `jobs show` (UK jobs). On the register means they can sponsor, not that they will for this job; not found means nothing, so suggest asking. For `ask`, put the names to the person. If the register isn't here yet (`sponsors --json`: `useful` with no `list`), offer to get it;
- for a job above their level, that it's a stretch, not a no (`fit.above`), or the step up they're looking for (`fit.stepUp`).

Explanations help people decide, not sell the job. If it's a maybe, say so plainly.

**Don't let them talk themselves out of a good job.** People rule themselves out of jobs they'd get, and women more than men. A missing must-have lowers the band; it doesn't mean "don't apply". The band is the lower of whether they'd want it and whether they could get it, so a maybe can be a job they'd love that's a stretch. Ads list wishes as requirements, and hiring follows them loosely. If the rest is good, say: "It asks for X, which you don't have. You meet most of the rest; worth applying anyway?"

Jobs ruled out by their own rules (`--ruled-out`) are never shown unless they ask, with the rule and the ad's words. "Can't apply" means a legal or licence condition they don't meet: say which. When it rests on their profile not showing it rather than a line that does, ask: they may hold it and not have said.

Jobs from related titles (`related`, `open`) are worth a look: say why, in a line, without pushing.

## 4. Their calls

Only on their say-so, never your own judgment:
- **Save** the ones they'd apply to: `jobs save <id> --why "…"`.
- **Dismiss** one they don't want, and ask why, once: `jobs dismiss <id> --reason <reason> --why "…"`. If the band was wrong rather than the job ("it's not really a good fit, the role is sales"), the reason is `judgment`: it's kept as a disagreement and changes nothing about their preferences.
- `jobs restore <id>` brings one back.

When `nudges` appear (three dismissals for the same reason), ask whether the preference behind it should change: "You've passed on three jobs as too junior. Shall we raise the level you're looking for?" Change it only on their yes (`prefs set`, the way the [preferences](../preferences/SKILL.md) skill does), then record the answer: `jobs nudge <reason> --changed` or `--kept`. Never argue twice.

## 5. A plan before finishing

People who make a concrete plan send more applications and get more offers, without spending more time. Before finishing the step, agree with them, in a few lines:
- which job boards, and any companies to check directly;
- how often to look again (new ads get most of their applicants in the first few days, so every day or two for a busy search, weekly for a narrow one);
- what to do with saved jobs, and by when.

Save the boards in the plan so it can run again without you: `jobs plan add search <job board> "<words>" --where <place>` for each job board search, `jobs plan add board <source> <board>` for each company to check directly (companies they kept are in it already), and `jobs plan every 2d` (or `1d`, `1w`). `jobs plan --json` shows it. To have it run by itself, offer `ojs worker setup`: it prints a scheduler file for their computer, with how to install and remove it. They install it themselves, and ojs never changes their system. The worker only fetches and saves, so it costs nothing and never uses their AI. New jobs wait as `new` until the next session.

Write it back to them so they can keep it. Then, when they're happy, `bun run ojs flow done jobs --json`. Step 6 ([warm-paths](../warm-paths/SKILL.md)) finds a way in to the jobs they saved.

## Later

Whenever they come back: `jobs plan run` if the plan is due and no worker runs it (`flow` says so), then `jobs todo` to read and judge what's new, then `jobs list` (`newSinceLooked`: "6 new since you last looked (2 strong)"), then section 3. If their preferences or profile change, fits go out of date by themselves and `jobs todo` lists them again.
