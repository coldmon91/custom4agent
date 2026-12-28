import type { Config } from "../config.ts";
import { TaskError } from "../errors.ts";
import { setScalar } from "../frontmatter.ts";
import { formatMoment, laterSameDay, parseMoment, scheduleKind, type Moment } from "../schedule-value.ts";
import { describe, openTask, saveTask, type CommonOptions } from "../task-context.ts";

/** Length of a timed schedule given without an end. */
export const DEFAULT_EVENT_MINUTES = 60;

export interface ScheduleInput {
  query: string;
  start?: string;
  end?: string;
  clear?: boolean;
}

function checkMoment(value: string, option: string): Moment {
  const moment = parseMoment(value);
  if (!moment) throw new TaskError("invalid_value", `${option} must be YYYY-MM-DD or YYYY-MM-DD HH:MM: ${value}`);
  return moment;
}

/** Without `end`: a date-only start is a one-day schedule, a timed start lasts DEFAULT_EVENT_MINUTES. */
function resolveRange(startValue: string, endValue: string | undefined): { start: Moment; end: Moment; defaultedEnd: boolean } {
  const start = checkMoment(startValue, "--start");
  if (endValue !== undefined) {
    const end = checkMoment(endValue, "--end");
    if (scheduleKind(start, end) === "invalid") {
      throw new TaskError("invalid_value", "--start and --end must both have a time or both be dates, with --end after --start", { start: startValue, end: endValue });
    }
    return { start, end, defaultedEnd: false };
  }
  if (start.minutes === null) return { start, end: start, defaultedEnd: false };
  const end = laterSameDay(start, DEFAULT_EVENT_MINUTES);
  if (!end) throw new TaskError("invalid_value", "default end crosses midnight; give --end", { start: startValue });
  return { start, end, defaultedEnd: true };
}

/** Sets or clears the fixed dates (optionally times) of a task. */
export function setSchedule(config: Config, input: ScheduleInput, options: CommonOptions): Record<string, unknown> {
  if (input.clear && (input.start !== undefined || input.end !== undefined)) {
    throw new TaskError("usage", "--clear cannot be combined with --start/--end");
  }
  if (!input.clear && input.start === undefined) throw new TaskError("usage", "missing --start (or --clear)");
  const range = input.clear ? null : resolveRange(input.start!, input.end);
  const start = range ? formatMoment(range.start) : "";
  const end = range ? formatMoment(range.end) : "";

  const task = openTask(config, input.query, options);
  setScalar(task.doc.lines, "schedule-start", start);
  setScalar(task.doc.lines, "schedule-end", end);
  const session = saveTask(task, options);
  return {
    task: describe(task),
    schedule: range ? { start, end, kind: scheduleKind(range.start, range.end), defaultedEnd: range.defaultedEnd } : null,
    session,
    notices: task.notices,
  };
}
