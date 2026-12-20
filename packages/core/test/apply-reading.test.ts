import { describe, expect, test } from "bun:test";
import { calendarFile, checkMessage, type MessageAnswer, timesIn, type Tracked } from "../src/index.ts";

// Made-up messages. A Friday.
const got = "2027-01-08";
const stage = (id: string, status: string) => ({ id, name: `Stage ${id}`, status, planned: true, addedLater: false, history: [] });
const tracked = { stages: [stage("s1", "passed"), stage("s2", "booked")] } as unknown as Tracked;
type Item = MessageAnswer["items"][number];
const read = (message: string, ...items: Partial<Item>[]) => checkMessage(message, { about: "news", items: items.map((x) => ({ what: "invited", quote: message, stage: "", name: "Interview", type: "interview", day: "", time: "", format: "", with: "", ...x })) }, { tracked, got });
const when = (message: string, day: string, time = "", what: Item["what"] = "invited") => {
  const i = read(message, { day, time, what, stage: "s2" }).items[0]!;
  return [i.day, i.time, i.left.length];
};

describe("a message held to its own words", () => {
  test("a day is kept only when the words clearly give it", () => {
    expect(when("Interview on Thursday 14 January at 10:00", "2027-01-14", "10:00")).toEqual(["2027-01-14", "10:00", 0]);
    expect(when("Interview this Thursday at 2pm", "2027-01-14", "14:00")).toEqual(["2027-01-14", "14:00", 0]);
    expect(when("Can you do tomorrow?", "2027-01-09")).toEqual(["2027-01-09", undefined, 0]);
    expect(when("am Donnerstag, den 14. Januar um 14 Uhr", "2027-01-14", "14:00")).toEqual(["2027-01-14", "14:00", 0]);
    expect(when("le jeudi 14 janvier à 14h30", "2027-01-14", "14:30")).toEqual(["2027-01-14", "14:30", 0]);
    expect(when("on 14/01/2027", "2027-01-14")).toEqual(["2027-01-14", undefined, 0]);
    for (const [m, d] of [
      ["Interview next Thursday", "2027-01-14"],
      ["Interview on Tuesday 14 January", "2027-01-14"],
      ["Interview on 14 February", "2027-01-14"],
      ["Interview on 14 January 2028", "2027-01-14"],
      ["Interview on Thursday", "2027-01-21"],
      ["Tuesday or Thursday would work", "2027-01-14"],
      ["Interview on 03/02", "2027-02-03"],
      ["Interview on 5 January", "2027-01-05"],
      ["We'd like to meet you soon", "2027-01-14"],
      ["Interview at 14:00", "2027-01-14"],
    ] as const) expect([m, ...when(m, d)]).toEqual([m, undefined, undefined, 1]);
    // Moving a stage names the old day too.
    expect(when("from Wednesday to Thursday 14 January", "2027-01-14", "", "booked")).toEqual(["2027-01-14", undefined, 0]);
  });

  test("a time needs a day, its own words, one choice and no other time zone", () => {
    expect(timesIn("10-11am, 2.30 pm, 15:45, 2:00, noon, on the 14.01.").map((t) => t.at)).toEqual(expect.arrayContaining(["10:00", "11:00", "14:30", "15:45", "02:00", "12:00"]));
    expect(when("Thursday 14 January at 2:00", "2027-01-14", "14:00")).toEqual(["2027-01-14", "14:00", 0]);
    for (const m of ["Thursday 14 January at 10am EST", "Thursday 14 January at 10:00 or 14:00", "Thursday 14 January at 9:00", "Thursday 14 January"]) expect([m, ...when(m, "2027-01-14", "10:00")]).toEqual([m, "2027-01-14", undefined, 1]);
    // The zone just past where the quote stopped still counts.
    const m = "Thursday 14 January at 10:00 CET with the team";
    expect(read(m, { quote: "Thursday 14 January at 10:00", day: "2027-01-14", time: "10:00" }).items[0]!.left[0]).toContain("CET");
    expect(when("at 10:00", "", "10:00")).toEqual([undefined, undefined, 1]);
  });

  test("made-up words, stages that aren't there and unread answers say nothing happened", () => {
    expect(read("We're still reviewing", { what: "rejected", quote: "you were not successful" })).toEqual({ about: "unclear", items: [] });
    expect(checkMessage("Thanks, we have it", { about: "receipt", items: [] }, { tracked, got }).about).toBe("receipt");
    expect(read("You're through", { what: "through", stage: "s1" }, { what: "through", stage: "s9" }).items.map((i) => i.what)).toEqual(["reply"]);
    const i = read("A video call with Tom", { name: "video call", format: "video call", with: "Tina" }).items[0]!;
    expect([i.name, i.format, i.with]).toEqual(["Video call", "video call", undefined]);
  });
});

test("a calendar file: local times, whole days, long lines and odd characters", () => {
  const now = new Date("2027-01-08T09:00:00Z");
  const a = calendarFile({ key: "k", title: "Call; one, two", on: "2027-01-14T23:30", details: "Phone\nWith Zoë\r\nEND:VEVENT", revision: 3 }, now);
  expect(a).toContain("DTSTART:20270114T233000\r\nDTEND:20270115T003000\r\n");
  expect(a).toContain("SUMMARY:Call\\; one\\, two\r\n");
  expect(a).toContain("DESCRIPTION:Phone\\nWith Zoë\\nEND:VEVENT\r\n");
  expect(a).toContain("DTSTAMP:20270108T090000Z\r\nSEQUENCE:3\r\n");
  const b = calendarFile({ key: "k", title: "é".repeat(90), on: "2027-01-31" }, now);
  expect(b).toContain("DTSTART;VALUE=DATE:20270131\r\nDTEND;VALUE=DATE:20270201\r\n");
  expect(b.split("\r\n").every((l) => Buffer.byteLength(l) <= 75)).toBe(true);
  expect(b.replace(/\r\n /g, "")).toContain(`SUMMARY:${"é".repeat(90)}`);
  const uid = (s: string) => /UID:(.*)/.exec(s)![1];
  expect(uid(a)).toBe(uid(b));
});
