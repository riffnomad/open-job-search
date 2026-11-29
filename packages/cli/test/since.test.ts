import { expect, test } from "bun:test";
import { parseSince } from "../src/jobs.ts";

test("--since takes a span back from now or a date", () => {
  const now = new Date("2026-11-28T12:00:00.000Z");
  expect(parseSince("7d", now)).toBe("2026-11-21T12:00:00.000Z");
  expect(parseSince("24h", now)).toBe("2026-11-27T12:00:00.000Z");
  expect(parseSince("2w", now)).toBe("2026-11-14T12:00:00.000Z");
  expect(parseSince("2026-11-20T00:00:00Z", now)).toBe("2026-11-20T00:00:00.000Z");
  expect(() => parseSince("soon", now)).toThrow(/--since takes a date/);
});
