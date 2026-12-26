# data/

What open-job-search builds. Everything in this folder except this README is ignored by git.

- `config.json`: your AI providers, shared by everyone here (no API keys; those stay in environment variables)
- `active.json`: who, and which search, you're working on (`ojs person use`, `ojs search use`)
- `jobs.db`: every job ad found and every company met, shared by everyone here (public facts), and which jobs each search has seen. If someone asked for it, also the UK government's register of visa sponsors. A SQLite database: `ojs jobs list` reads it. Deleting it forgets what's been found, nothing else
- `<person>/`: one folder per person
  - `person.json`: their name
  - `profile/`: who they are, the same whatever they apply for
    - `profile.yaml`: details, skills, languages, education, projects outside work, eligibility
    - `roles/`: one Markdown file per job, growing as you add experience
    - `past-lives/`: earlier careers and jobs outside their current field
    - `history.md`: every change to the profile, as a readable log. `ojs profile undo` reverses the latest one
    - `imports.json`: which files in `documents/<person>/` have been imported
  - `preferences.yaml`: their usual preferences, true for all their searches (`ojs prefs --usual`), with `history.md` beside it
  - `flow.json`: which steps are done
  - `contacts.yaml`: the people they chose to keep for a way in to jobs, with how well they know each (`ojs contacts`; `ojs contacts forget` removes someone). Only people they picked, never a whole list of connections, and no email addresses
  - `cvs/<name>/`: CVs made in the web app to give out (recruiters, job boards), one for each kind of work, with every version. Deleting one there removes its folder
  - `messages/<search>/<job>/<n>/`: messages drafted in the web app to people who could help with a job, with every version, when it was sent and what came of it. Deleting one there removes its folder
  - `searches/<search>/`: one folder per job search ("software engineering", "product management")
    - `search.yaml`: what this search is looking for: roles and why, the job titles to search for, how well the profile backs them, preferences that differ from the usual ones (pay, priorities, deal-breakers…), and the angle to lead with
    - `flow.json`: which of the per-search steps are done
    - `history.md`: every change to it
    - later: applications made for it (the jobs it found are in `jobs.db`)
  - `cache/`: saved AI results, safe to delete

The files are yours to read. Every change the tool makes is logged in a `history.md` first, so nothing is lost.

Back this folder up if you care about it: it isn't in git.
