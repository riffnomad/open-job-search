import { describe, expect, test } from "bun:test";
import { type HistoryEntry, parseHistory } from "@ojs/core";
import type { Task } from "../src/client/api.ts";
import { groupTasks, suggestionSays, toYou } from "../src/client/words.ts";
import { changeView, namesOf } from "../src/routes/changes.ts";

const entry = (head: string, lines: string[]): HistoryEntry => parseHistory(`## #${head}\n\n\`\`\`diff\n@@ -1,1 +1,1 @@\n${lines.join("\n")}\n\`\`\`\n`)[0]!;
const at = "2026-12-01 09:00:00";
const file = "roles/2018-06-northgate-distribution.md";

describe("a change to the profile, in plain words", () => {
  const made = entry(`1 · ${at} · import cv.pdf · ${file} (new file)`, ["+---", "+employer: Northgate & Sons", "+positions:", "+  - title: Team Leader", "+    start: 2018-06", "+skills: []", "+---", "+", "+## What I owned", "+- Trained new starters [cv, as Team Leader]", "+- Probably used SAP [inferred from cv]"]);
  const gone = entry(`2 · ${at} · remove · ${file} (deleted)`, ["-- Trained new starters [cv, as Team Leader]"]);

  test("a job that's been removed keeps its name; one never named gets its file's words", () => {
    const nameOf = namesOf([made, gone], []);
    expect(changeView(gone, nameOf)).toMatchObject({ about: "Northgate & Sons", did: "Removed", deleted: true, lines: [{ op: "-", text: "Trained new starters" }] });
    expect(nameOf("roles/2016-bramley-parcels.md")).toBe("bramley parcels");
    expect(nameOf("profile.yaml")).toBe("Your details");
  });

  test("lines lose the file's marks, and guesses say they are", () => {
    expect(changeView(made, String).lines.map((l) => l.text)).toEqual(["Employer: Northgate & Sons", "Title: Team Leader", "Start: 2018-06", "Trained new starters", "A guess: Probably used SAP"]);
    const details = entry(`3 · ${at} · edit (web) · profile.yaml`, [" basics:", "-  phone: 020 1", '+  phone: "020 2"   # yours', "+languages:"]);
    expect(changeView(details, String)).toMatchObject({ did: "Edited", lines: [{ op: "-", text: "Phone: 020 1" }, { op: "+", text: "Phone: 020 2" }] });
    // A # in someone's own words isn't a comment.
    expect(changeView(entry(`4 · ${at} · correct · ${file}`, ["+- Took on shift #3 and issue # 4 [you]"]), String).lines[0]!.text).toBe("Took on shift #3 and issue # 4");
  });

  test("only where a line came from changed: the words are shown once", () => {
    expect(changeView(entry(`5 · ${at} · confirm a guess (web) · ${file}`, ["-- Used SAP [cv]", "+- Used SAP [you]"]), String)).toMatchObject({ did: "A guess confirmed", lines: [{ op: "+", text: "Used SAP" }] });
  });
});

test("AI work of the same name is one entry: the latest, or the one still running", () => {
  const t = (id: string, kind: string, title: string, status: Task["status"] = "done") => ({ id, kind, title, status, inputTokens: 0, outputTokens: 0, startedAt: at }) as Task;
  const groups = groupTasks([t("a", "talk-dig", "Role: Acme"), t("b", "talk-dig", "Role: Acme", "running"), t("c", "judge", "Judging 6 jobs"), t("d", "talk-dig", "Role: Acme", "failed"), t("e", "talk-targets", "Roles to aim for")]);
  expect(groups.map((g) => [g.title, g.task.id, g.times])).toEqual([["Talking about Acme", "b", 3], ["Judging 6 jobs", "c", 1], ["Talking about roles to aim for", "e", 1]]);
});

test("a step's words, written for the agent, are said to the person", () => {
  expect(toYou("9 preferences set (7 from their usual ones)")).toBe("9 preferences set (7 from your usual ones)");
  expect(toYou("3 jobs worth a way in: 1 where they know someone, 1 where they've worked before")).toBe("3 jobs worth a way in: 1 where you know someone, 1 where you've worked before");
  expect(toYou("Nothing saved for this search yet: `ojs prefs set`.")).toBe("Nothing saved for this search yet.");
  expect(suggestionSays("Some jobs still need reading or judging: `ojs jobs todo` lists the ones like theirs first")).toBe("Some jobs haven't been judged yet");
  expect(suggestionSays("2 saved jobs not seen open for over 7 days: check they're still open (`ojs jobs check`) before starting")).toBe("2 saved jobs not seen open for over 7 days: check they're still open");
  expect(suggestionSays("Start the next saved job, Chef at Acme: `ojs apply pack 4`, then draft the CV from it")).toBe("Start the next saved job, Chef at Acme");
  expect(suggestionSays("Dig into Acme (roles/2019-06-acme.md)")).toBe("Dig into Acme (roles/2019-06-acme.md)");
  // Only the agent's to do.
  expect(suggestionSays(`They've dismissed 4 jobs as "pay": ask whether pay should change, then \`ojs jobs nudge pay\``)).toBeUndefined();
  expect(suggestionSays("Go through it with them (the offers skill)")).toBeUndefined();
});

test("every suggestion core makes has words for the person: none keeps a command or talks about them", async () => {
  const flow = await Bun.file(new URL("../../core/src/flow.ts", import.meta.url)).text();
  // Each plain string it suggests; the ones built from values are covered above.
  const said = [...flow.matchAll(/suggestions(?:\.push\(|: \[)"((?:[^"\\]|\\.)*)"/g)].map((m) => m[1]!);
  expect(said.length).toBeGreaterThan(8);
  for (const s of said) expect(suggestionSays(s) ?? "").not.toMatch(/`|\bojs\b|\b(?:they|their|them|theirs)\b/i);
});
