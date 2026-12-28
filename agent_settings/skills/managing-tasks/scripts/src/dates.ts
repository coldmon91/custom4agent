import { TaskError } from "./errors.ts";

const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** Local calendar date as YYYY-MM-DD. */
export function today(now = new Date()): string {
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

export function parseDateOption(value: string | undefined): string {
  if (value === undefined) return today();
  if (!isDate(value)) {
    throw new TaskError("invalid_value", `date must be YYYY-MM-DD: ${value}`);
  }
  return value;
}

export function isDate(value: string): boolean {
  return DATE.test(value) && !Number.isNaN(Date.parse(value));
}

/** YYYY-MM-DD plus `days`, computed in UTC so DST never shifts the date. */
export function addDays(date: string, days: number): string {
  const value = new Date(`${date}T00:00:00Z`);
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
}
