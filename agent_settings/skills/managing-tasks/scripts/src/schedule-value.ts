// Values of `schedule-start`/`schedule-end`: a date (`2026-12-30`) or a date with a time
// (`2026-12-30T14:00`, the form Obsidian's datetime property writes).
import { isDate } from "./dates.ts";

const MOMENT = /^(\d{4}-\d{2}-\d{2})(?:[T ](\d{2}):(\d{2}))?$/;
const MINUTES_PER_HOUR = 60;
const HOURS_PER_DAY = 24;

export interface Moment {
  date: string;
  /** Minutes since midnight; null for a date-only value. */
  minutes: number | null;
}

export function parseMoment(value: string): Moment | null {
  const match = MOMENT.exec(value.trim());
  if (!match || !isDate(match[1])) return null;
  if (match[2] === undefined) return { date: match[1], minutes: null };
  const hours = Number(match[2]);
  const minutes = Number(match[3]);
  if (hours >= HOURS_PER_DAY || minutes >= MINUTES_PER_HOUR) return null;
  return { date: match[1], minutes: hours * MINUTES_PER_HOUR + minutes };
}

function clock(minutes: number): string {
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${pad(Math.floor(minutes / MINUTES_PER_HOUR))}:${pad(minutes % MINUTES_PER_HOUR)}`;
}

export function formatMoment(moment: Moment): string {
  return moment.minutes === null ? moment.date : `${moment.date}T${clock(moment.minutes)}`;
}

/** ISO local time for the calendar API, without offset (the calendar uses the user's time zone). */
export function isoLocal(moment: Moment): string {
  return `${moment.date}T${moment.minutes === null ? "00:00" : clock(moment.minutes)}:00`;
}

/** Same date `duration` minutes later, or null when that crosses midnight. */
export function laterSameDay(moment: Moment, duration: number): Moment | null {
  if (moment.minutes === null) return null;
  const minutes = moment.minutes + duration;
  return minutes < HOURS_PER_DAY * MINUTES_PER_HOUR ? { date: moment.date, minutes } : null;
}

export type ScheduleKind = "allDay" | "timed";

/** Kind of a one-day schedule, or why it is not one. */
export function scheduleKind(start: Moment, end: Moment): ScheduleKind | "multiDay" | "invalid" {
  if ((start.minutes === null) !== (end.minutes === null)) return "invalid";
  if (start.date !== end.date) return end.date < start.date ? "invalid" : "multiDay";
  if (start.minutes === null) return "allDay";
  return end.minutes! > start.minutes ? "timed" : "invalid";
}
