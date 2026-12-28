// Plans Google Calendar changes for one-day schedules (all-day or timed). The agent calls the calendar API
// and reports the event id back with `calendar record`; this module never talks to Google.
import { readFileSync } from "node:fs";
import { basename, relative } from "node:path";
import type { CalendarSettings, Config } from "../config.ts";
import { addDays } from "../dates.ts";
import { isoLocal, parseMoment, scheduleKind, type Moment, type ScheduleKind } from "../schedule-value.ts";
import { TaskError } from "../errors.ts";
import { getScalar, quoteYaml, setScalar } from "../frontmatter.ts";
import { describe, openTask, saveTask, type CommonOptions } from "../task-context.ts";
import { listTasks, STATUSES, type TaskRef } from "../task-store.ts";
import { parseText } from "../text-file.ts";

type Action = "create" | "update" | "delete";

interface Schedule {
  start: string;
  end: string;
  eventId: string;
  /** `start~end` the event was last written for. */
  synced: string;
}

function readSchedule(lines: string[]): Schedule {
  const field = (key: string) => getScalar(lines, key) ?? "";
  return {
    start: field("schedule-start"),
    end: field("schedule-end"),
    eventId: field("calendar-event"),
    synced: field("calendar-synced"),
  };
}

const syncKey = (schedule: Schedule) => `${schedule.start}~${schedule.end}`;

/** One-day schedule with its parsed bounds, or the reason it is not one. */
function oneDay(schedule: Schedule): { start: Moment; end: Moment; kind: ScheduleKind } | { reason: "multiDay" | "invalid" } {
  const start = parseMoment(schedule.start);
  const end = parseMoment(schedule.end);
  if (!start || !end) return { reason: "invalid" };
  const kind = scheduleKind(start, end);
  return kind === "allDay" || kind === "timed" ? { start, end, kind } : { reason: kind };
}

function requireCalendar(config: Config): CalendarSettings {
  if (!config.calendar) {
    throw new TaskError("config_invalid", "`calendar` is not set in settings", { path: config.settingsPath, missing: "calendar" });
  }
  return config.calendar;
}

function obsidianLink(config: Config, notePath: string): string {
  const file = relative(config.vault, notePath).replace(/\.md$/, "");
  return `obsidian://open?vault=${encodeURIComponent(basename(config.vault))}&file=${encodeURIComponent(file)}`;
}

/** Arguments for the calendar tool's create_event, ready to pass as-is. */
function eventFields(
  config: Config, calendar: CalendarSettings, ref: TaskRef, taskId: string,
  range: { start: Moment; end: Moment; kind: ScheduleKind },
): Record<string, unknown> {
  const description = [calendar.tag, `Task: ${ref.name}${taskId ? ` (${taskId})` : ""}`, obsidianLink(config, ref.notePath!)]
    .filter((line) => line !== "")
    .join("\n");
  const allDay = range.kind === "allDay";
  return {
    calendarId: calendar.calendarId,
    summary: ref.name,
    allDay,
    startTime: isoLocal(range.start),
    endTime: allDay ? `${addDays(range.start.date, 1)}T00:00:00` : isoLocal(range.end),
    description,
    overrideReminders: [{ method: "popup", minutes: allDay ? calendar.allDayReminderMinutes : calendar.reminderMinutes }],
  };
}

type Decision = { action?: Action; skip?: string; range?: { start: Moment; end: Moment; kind: ScheduleKind } };

function decideAction(ref: TaskRef, schedule: Schedule, date: string): Decision {
  if (ref.status === "archived") return schedule.eventId ? { action: "delete" } : {};
  const empty = schedule.start === "" && schedule.end === "";
  const range = empty ? { reason: "none" as const } : oneDay(schedule);
  if (schedule.eventId) {
    if ("reason" in range) return { action: "delete" };
    return schedule.synced === syncKey(schedule) ? {} : { action: "update", range };
  }
  if ("reason" in range) return range.reason === "none" ? {} : { skip: range.reason };
  if (range.start.date < date) return { skip: "past" };
  return { action: "create", range };
}

/** Read-only plan: which events to create, move, or delete so the calendar matches the notes. */
export function calendarPending(config: Config, options: CommonOptions): Record<string, unknown> {
  const calendar = requireCalendar(config);
  const items: Record<string, unknown>[] = [];
  const skipped: Record<string, unknown>[] = [];
  for (const ref of listTasks(config, STATUSES)) {
    if (ref.legacy || !ref.notePath) continue;
    const lines = parseText(readFileSync(ref.notePath, "utf8")).lines;
    const schedule = readSchedule(lines);
    const taskId = getScalar(lines, "task-id") ?? "";
    const { action, skip, range } = decideAction(ref, schedule, options.date);
    const base = { name: ref.name, status: ref.status, taskId: taskId || null, start: schedule.start || null, end: schedule.end || null };
    if (skip) skipped.push({ ...base, reason: skip });
    if (!action) continue;
    const item: Record<string, unknown> = { ...base, action };
    if (schedule.eventId) item.eventId = schedule.eventId;
    if (range) item.event = eventFields(config, calendar, ref, taskId, range);
    items.push(item);
  }
  return { calendarId: calendar.calendarId, items, skipped };
}

export interface CalendarRecordInput {
  query: string;
  eventId?: string;
  clear?: boolean;
}

/** Stores the event id with the schedule it was written for, or forgets a deleted event. */
export function recordCalendarEvent(config: Config, input: CalendarRecordInput, options: CommonOptions): Record<string, unknown> {
  if (Boolean(input.clear) === (input.eventId !== undefined)) throw new TaskError("usage", "give exactly one of --event-id or --clear");
  const task = openTask(config, input.query, options);
  const lines = task.doc.lines;
  const schedule = readSchedule(lines);
  if (!input.clear && "reason" in oneDay(schedule)) {
    throw new TaskError("invalid_value", "task has no one-day schedule to record an event for", { schedule: { start: schedule.start, end: schedule.end } });
  }
  setScalar(lines, "calendar-event", input.clear ? "" : quoteYaml(input.eventId!));
  setScalar(lines, "calendar-synced", input.clear ? "" : quoteYaml(syncKey(schedule)));
  const session = saveTask(task, options);
  return {
    task: describe(task),
    calendarEvent: input.clear ? null : { eventId: input.eventId, start: schedule.start, end: schedule.end },
    session,
    notices: task.notices,
  };
}
