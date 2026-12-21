// Status of an open task from its activity dates; pure so the thresholds are easy to test.
import type { StatusRules } from "./config.ts";
import type { TaskStatus } from "./task-store.ts";

const DAY_MS = 86_400_000;

export interface Activity {
  /** `started` frontmatter: the task was begun even if nothing was logged. */
  started: string | null;
  /** `### YYYY-MM-DD` headings of the work log. */
  logDates: string[];
  /** Local dates of session messages about the task. */
  sessionDates: string[];
}

export interface Decision {
  status: TaskStatus;
  firstActivity: string | null;
  lastActivity: string | null;
  idleDays: number | null;
}

/** Whole days from `from` to `to`, both YYYY-MM-DD. */
export function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(to) - Date.parse(from)) / DAY_MS);
}

export function decideStatus(activity: Activity, date: string, rules: StatusRules): Decision {
  const dates = [activity.started, ...activity.logDates, ...activity.sessionDates].filter((value): value is string => !!value).sort();
  if (dates.length === 0) return { status: "todo", firstActivity: null, lastActivity: null, idleDays: null };
  const lastActivity = dates.at(-1)!;
  const idleDays = Math.max(daysBetween(lastActivity, date), 0);
  const status: TaskStatus = idleDays <= rules.activeDays ? "in_progress" : idleDays <= rules.holdingDays ? "holding" : "pending";
  return { status, firstActivity: dates[0], lastActivity, idleDays };
}
