# open-job-search

**Find roles early. Find your way in. Apply well.**

An open-source AI job search assistant for everyone, whatever your role or background. Clone the repo, open the AI agent you already use (Claude Code, Codex, Antigravity, opencode…) inside it, and talk to it. Or use the local web app, which runs in your browser on your own computer.

> **Status: early development.** Every step works inside your agent and in the local web app, from building your profile to interviews and offers. See the [roadmap](#roadmap).

## What makes it different

- **An experience bank, not just a CV.** A CV holds a fraction of what you did. Your profile keeps one file per job and grows as your agent interviews you about it, so every application can draw on far more than two pages.
- **Past lives count.** Bar work, retail, trades, the career before this one: kept with the skills and stories they gave you, and brought back when a role makes them relevant.
- **Network first.** Referrals beat cold applications. For every good match, it looks for the warmest way in.
- **Any agent.** Works in whichever agent CLI you use. No extra subscription.
- **Always on.** A background worker watches for roles and pings you, even when no agent session is open.
- **UK first, then everywhere.** Starting with London, the UK and remote roles: GBP salaries, UK CV conventions, and the Home Office register of visa sponsors.
- **You press Submit.** It drafts and recommends. It never applies or sends messages on your behalf.

## Quick start

Requires [Bun](https://bun.sh) 1.3+ and an agent CLI such as [Claude Code](https://claude.com/claude-code), [Codex](https://github.com/openai/codex), Antigravity or opencode.

```bash
git clone https://github.com/riffnomad/open-job-search.git
cd open-job-search
bun install
```

Open your agent in the repo and ask it to set you up. It asks your name, makes you a folder in [`documents/`](documents/README.md) for your CV (PDF, Word, Markdown or text), and takes it from there:

```bash
claude        # or codex, agy, hermes, opencode
> Set me up and import my CV
```

Prefer a browser? Set up the AI once, then open the web app:

```bash
bun run ojs init      # find the agent CLIs you have and pick one
bun run ojs web       # opens in your browser; only this computer can reach it
```

Both work on the same files, so you can switch between them whenever you like.

It works step by step, and you decide when each step is done:

1. **Your experience.** It reads your CV, asks about anything it isn't sure of before saving, then interviews you role by role to get down everything your CV left out.
2. **Past lives.** Other jobs you've had, before or alongside your career, and the skills and stories they gave you.
3. **Roles to aim for.** What you want to look for and why. It checks, gently, how well your profile backs each one (and always goes with your choice), then sets up one search or several, each with the job titles to look for. Titles are a clue to seniority, not the test, so a flat title like "Member of Technical Staff" can still count when the pay and the work fit.
4. **What you want from the job.** For each search: where and how you want to work, pay (it helps you work out a minimum, a target and what to ask for), the kind of company, what rules a job out, and what matters most to you, in order. It keeps the reason behind each, so it can spot a good exception instead of applying rules blindly.

5. **Finding and scoring jobs.** For each search: the job boards that fit, each promising ad read and judged against you (a band with the reasons, never a percentage), and the ones worth applying to saved.
6. **A way in.** For the jobs worth applying to: who you know there and how well, whether you've worked there before, links to find recruiters and people doing the job, and a short note to each, drafted for you to send yourself.
7. **Applications.** For each job you'll apply to: a CV fitted to it and a cover letter when one helps, every line checked against your profile. You review everything and send it yourself.
8. **Keeping track.** Where each application stands, with each company's own interview stages, and a nudge when a check-in or a thank-you is due, drafted for you to send. Over time, how your applications went, in plain counts, and questions worth asking about it. Alongside it, interviews: stories built from your profile and checked against it, which of a job's requirements they answer, a one-page brief before each stage, practice interviews with feedback on each answer (quoting your own words, no scores), and a debrief after. Preparation only, never help during the interview itself. And when an offer comes: every term recorded, what it's really worth against your own minimum, target and ask (pension on a band or the whole salary, holiday with or without bank holidays, equity never counted as money), what's worth raising, offers compared as plain trade-offs in the order of your priorities (no score, no winner), and notes for asking for time, a better number or other terms, drafted for you to send.

The more you tell it in the first steps, the better the roles it finds. `bun run ojs flow` shows where you are. The workflows are plain-text skills in [`.agents/skills/`](.agents/skills/).

## Your files

Two folders hold everything personal. Both are ignored by git, so nothing you add ever ends up in the public repo:

- [`documents/`](documents/README.md): what you put in. CVs, references, writing samples.
- [`data/`](data/README.md): what the tool builds. Your profile, your searches, settings, cache.

Your profile is plain Markdown and YAML. Read it, edit it, back it up.

**More than one person, more than one search.** Running the search for someone else as well? Add them (`ojs person add <name>`): each person has their own folders, and the agent always says whose profile it's working on. And one person can run several searches at once, say software engineering and product management (`ojs search add <name>`). Who you are is learnt once and shared; each search has its own target roles, locations, salary and angle.

## Commands

Your agent runs these for you, but you can too. Every command takes `--json`.

```bash
bun run ojs init                    # find your agent CLIs and set one as default
bun run ojs flow                    # where you are in the steps, and what's next
bun run ojs person add "Sam"        # set up someone else; `ojs person use <name>` to switch
bun run ojs search add "Product management"   # start another search; `ojs search use <name>` to switch
bun run ojs profile                 # overview of your profile
bun run ojs profile import          # import new files in your documents folder (shows changes, asks first)
bun run ojs profile gaps            # what's missing in each role
bun run ojs profile edit [role]     # open in your editor, checked when you save
bun run ojs web                     # the local web app, in your browser
bun run ojs help                    # everything else
```

### AI providers

Inside your agent, your agent does the thinking. When `ojs` needs AI on its own (importing a CV from the command line, the web app, the background worker), it calls your agent CLI headless, or an API if you prefer. `ojs init` sets this up.

| Agent CLI | Status |
|---|---|
| `claude` (Claude Code) | verified |
| `codex` (OpenAI Codex) | verified |
| `agy` (Antigravity) | verified; also covers Gemini (Google sends personal accounts here instead of the Gemini CLI), with its terminal, file, web and MCP tools switched off |
| `hermes` (Hermes Agent) | verified; uses the provider and model in its own config (DeepSeek, OpenRouter…), with its terminal, file and MCP tools switched off |
| `opencode` | not yet: you can work inside it, but `ojs` won't call it on its own until we've tested a way to switch its tools off |

APIs work too. Keys are never written to config; you name the environment variable that holds the key:

```bash
bun run ojs providers add deepseek --type openai-compatible \
  --base-url https://api.deepseek.com/v1 --model deepseek-chat --api-key-env DEEPSEEK_API_KEY
bun run ojs providers add local --type openai-compatible --base-url http://localhost:11434/v1 --model llama3.1
bun run ojs providers add anthropic --type anthropic --model claude-opus-5-5 --api-key-env ANTHROPIC_API_KEY
```

## Roadmap

1. **Foundation**: provider layer, config, tools, web and worker skeletons ✅
2. **Profile**: CV import ✅, then interviews that deepen each role, past lives, people and searches ✅
3. **Discovery**: company job boards (Greenhouse, Lever, Ashby, Workable, SmartRecruiters, Personio, Recruitee, Teamtailor, and Workday unofficially), employers suggested for your field and place in any country, for you to keep or drop, with their own job boards found or searched for by name (`ojs companies suggest`, or Companies in the web app), whether a company is on the UK government's register of visa sponsors, for people who need sponsorship there (`ojs sponsors`), job boards searched across many companies (Reed in the UK and USAJOBS for US federal jobs, with your own free key; Adzuna in 19 countries, with your own key: 25 free test calls, then a paid plan; Arbeitnow for Europe; Dice for US tech jobs, through its own MCP server; levels.fyi for tech jobs with their pay; Indeed through its connector in Claude, with your AI handing the jobs over; Remotive and Remote OK for remote jobs; Hacker News "Who is hiring?"; LinkedIn, unofficially and only once you switch it on, since its terms forbid automated access); dedup; whether saved jobs are still open, each checked through its own source (`ojs jobs check`); a plan per search that looks again by itself, through a scheduler file you install (`ojs jobs plan`, `ojs worker setup`) ✅
4. **Evaluation**: what a role pays by place, and by level at a company, from levels.fyi (`ojs pay`, built); each job's facts read from the ad, how it fits each search as a band with the reasons (never a percentage), ruled-out and can't-apply jobs shown apart, save and dismiss ✅
5. **Warm paths**: who you know at each job worth applying to (LinkedIn's own search of your connections there, opened by you; only the people you choose are kept), roles you've had at the company, people-search links for recruiters and people doing the job (never fetched), and short notes shaped by how well you know someone, for you to send ✅
6. **Applications**: a CV fitted to each job, a cover letter when one helps, and form answers, every line citing the profile entries it comes from, checked by code and then by AI against those entries, to catch anything invented or overstated; an accessible PDF (Typst, PDF/UA-1) that any hiring system can read, in a clean one-column design (sans or serif, navy or black), Word and plain text; identity details left off unless you choose them; you review and send ✅
7. **Tracking and follow-ups**: where each application stands, with each company's own interview stages, given all at once when you know them, one at a time, or read from the job ad with its words checked; what's due, in working days, and notes to send; how your applications went, in counts, and questions worth asking ✅
8. **Interviews and offers**: a story bank built from your profile and checked against it like a CV, which of a job's requirements your stories answer, a one-page brief before each stage (each likely question says where it came from) and a debrief after, practice interviews in the chat with feedback that quotes your own words and never scores you, and offers: every term weighed against your own numbers, UK rules kept as data with their sources and dates, offers compared as trade-offs, and notes for negotiating that never mention an offer you don't have ✅
9. **Local web app**: every step above in your browser, on the same files as your agent, plus your applications as a list or a board, a CV to hand out that isn't tied to one job, a company's message pasted in and read into the right form for you to check, and calendar files for interviews and deadlines. It never connects to your email or calendar ✅

## Contributing

Early days, so the shape is still moving. Issues and ideas are very welcome. See [CONTRIBUTING.md](CONTRIBUTING.md) for how the code is organised and the rules that keep it safe.

## License

[MIT](LICENSE)
