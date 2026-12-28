import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { after, before, describe, test } from "node:test";
import { cli, createSandbox, read, type Sandbox } from "./helpers.ts";

const DATE = "2026-12-21";
const CALENDAR = { calendarId: "me@example.com", tag: "#Assistant", reminderMinutes: 1440, allDayReminderMinutes: 900 };

describe("schedule and calendar", () => {
  let sandbox: Sandbox;
  const run = (args: string[]) => cli(sandbox, [...args, "--date", DATE]).json;
  const pending = () => run(["calendar", "pending"]);
  const byName = (items: any[], name: string) => items.find((item) => item.name === name);

  before(() => {
    sandbox = createSandbox();
    assert.equal(run(["init", "--vault", sandbox.vault]).ok, true);
    for (const title of ["ops - 업데이트 배포", "ops - 정기 점검", "ops - 지난 행사", "dev - 기능 개발"]) {
      assert.equal(run(["create", "--title", title]).ok, true);
    }
  });
  after(() => sandbox.cleanup());

  test("calendar pending needs the calendar settings", () => {
    const result = pending();
    assert.equal(result.ok, false);
    assert.equal(result.error?.code, "config_invalid");
    const settings = JSON.parse(readFileSync(sandbox.settings, "utf8"));
    writeFileSync(sandbox.settings, JSON.stringify({ ...settings, calendar: CALENDAR }));
  });

  test("schedule validates dates and defaults end to start", () => {
    assert.equal(run(["schedule", "업데이트 배포", "--start", "2026-13-01"]).error?.code, "invalid_value");
    assert.equal(run(["schedule", "업데이트 배포", "--start", "2026-12-30", "--end", "2026-12-29"]).error?.code, "invalid_value");
    const result = run(["schedule", "업데이트 배포", "--start", "2026-12-30"]);
    assert.deepEqual(result.schedule, { start: "2026-12-30", end: "2026-12-30", kind: "allDay", defaultedEnd: false });
    assert.match(read(result.task.path), /schedule-start: 2026-12-30\nschedule-end: 2026-12-30/);
  });

  test("only future single-day schedules become events", () => {
    run(["schedule", "정기 점검", "--start", "2026-12-28", "--end", "2026-12-29"]);
    run(["schedule", "지난 행사", "--start", "2026-12-01"]);
    const result = pending();
    assert.equal(result.items.length, 1);
    const item = result.items[0];
    assert.equal(item.action, "create");
    assert.deepEqual(
      { ...item.event, description: undefined },
      {
        calendarId: "me@example.com", summary: "ops - 업데이트 배포", allDay: true,
        startTime: "2026-12-30T00:00:00", endTime: "2026-12-31T00:00:00", description: undefined,
        overrideReminders: [{ method: "popup", minutes: 900 }],
      },
    );
    assert.match(item.event.description, /^#Assistant\nTask: ops - 업데이트 배포 \(2026-\d{6}\)\nobsidian:\/\/open\?vault=vault&file=/);
    assert.equal(byName(result.skipped, "ops - 정기 점검").reason, "multiDay");
    assert.equal(byName(result.skipped, "ops - 지난 행사").reason, "past");
    assert.equal(byName(result.skipped, "dev - 기능 개발"), undefined, "no schedule, nothing to report");
  });

  test("timed schedules default to one hour and become timed events", () => {
    assert.equal(run(["schedule", "기능 개발", "--start", "2026-12-30 14:00", "--end", "2026-12-30"]).error?.code, "invalid_value", "mixed date and time");
    assert.equal(run(["schedule", "기능 개발", "--start", "2026-12-30 14:00", "--end", "2026-12-30 13:00"]).error?.code, "invalid_value");
    assert.equal(run(["schedule", "기능 개발", "--start", "2026-12-30 23:30"]).error?.code, "invalid_value", "default end crosses midnight");
    const result = run(["schedule", "기능 개발", "--start", "2026-12-30 14:00"]);
    assert.deepEqual(result.schedule, { start: "2026-12-30T14:00", end: "2026-12-30T15:00", kind: "timed", defaultedEnd: true });
    const event = byName(pending().items, "dev - 기능 개발").event;
    assert.deepEqual([event.allDay, event.startTime, event.endTime, event.overrideReminders[0].minutes], [false, "2026-12-30T14:00:00", "2026-12-30T15:00:00", 1440]);
    run(["schedule", "기능 개발", "--clear"]);
  });

  test("a recorded event is in sync until the date moves", () => {
    assert.equal(run(["calendar", "record", "정기 점검", "--event-id", "x"]).error?.code, "invalid_value", "multi-day has no event");
    assert.equal(run(["calendar", "record", "업데이트 배포", "--event-id", "evt1"]).ok, true);
    assert.equal(pending().items.length, 0);

    run(["schedule", "업데이트 배포", "--start", "2027-01-05"]);
    const moved = pending().items[0];
    assert.equal(moved.action, "update");
    assert.equal(moved.eventId, "evt1");
    assert.equal(moved.event.startTime, "2027-01-05T00:00:00");
    run(["calendar", "record", "업데이트 배포", "--event-id", "evt1"]);
    assert.equal(pending().items.length, 0);

    run(["schedule", "업데이트 배포", "--start", "2027-01-05T10:00", "--end", "2027-01-05T11:30"]);
    const timed = pending().items[0];
    assert.deepEqual([timed.action, timed.event.allDay, timed.event.endTime], ["update", false, "2027-01-05T11:30:00"]);
    run(["calendar", "record", "업데이트 배포", "--event-id", "evt1"]);
    assert.equal(pending().items.length, 0);
  });

  test("clearing the schedule or archiving the task asks for deletion", () => {
    run(["schedule", "업데이트 배포", "--clear"]);
    assert.deepEqual(pending().items.map((item: any) => [item.action, item.eventId]), [["delete", "evt1"]]);
    run(["schedule", "업데이트 배포", "--start", "2027-01-05"]);
    run(["move", "업데이트 배포", "archived"]);
    assert.deepEqual(pending().items.map((item: any) => item.action), ["delete"]);
    const cleared = run(["calendar", "record", "업데이트 배포", "--clear"]);
    assert.equal(cleared.calendarEvent, null);
    assert.equal(pending().items.length, 0);
  });
});
