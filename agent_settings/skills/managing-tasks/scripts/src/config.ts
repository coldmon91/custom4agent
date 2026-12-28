import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import { TaskError } from "./errors.ts";

/** Day thresholds of `sync-status`: last activity within `activeDays` → in_progress, within `holdingDays` → holding, older → pending. */
export interface StatusRules {
  activeDays: number;
  holdingDays: number;
}

/** Google Calendar target for single-day schedules; absent until the user sets it. */
export interface CalendarSettings {
  calendarId: string;
  tag: string;
  /** Reminder before a timed event. */
  reminderMinutes: number;
  /** Reminder before an all-day event, counted from its midnight start (900 = 09:00 the day before). */
  allDayReminderMinutes: number;
}

export interface Settings extends StatusRules {
  vault: string;
  tasks: string;
  templates: string;
  calendar?: CalendarSettings;
}

export interface Config extends Settings {
  settingsPath: string;
  tasksDir: string;
  templatesDir: string;
}

export const DEFAULT_TASKS = "Tasks";
export const DEFAULT_TEMPLATES = "Templates";
export const DEFAULT_STATUS_RULES: StatusRules = { activeDays: 14, holdingDays: 28 };

/** `MANAGING_TASKS_SETTINGS` overrides the location (used by tests). */
export function settingsPath(): string {
  return process.env.MANAGING_TASKS_SETTINGS ?? join(homedir(), ".config", "managing-tasks", "setting.json");
}

export function isObsidianVault(vault: string): boolean {
  return existsSync(join(vault, ".obsidian"));
}

export function readSettings(path = settingsPath()): Settings | undefined {
  if (!existsSync(path)) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    throw new TaskError("config_invalid", `cannot parse ${path}: ${(error as Error).message}`, { path });
  }
  const value = parsed as Partial<Record<keyof Settings, unknown>>;
  if (typeof value.vault !== "string" || !isAbsolute(value.vault)) {
    throw new TaskError("config_invalid", "`vault` must be an absolute path", { path });
  }
  return {
    vault: value.vault,
    tasks: typeof value.tasks === "string" ? value.tasks : DEFAULT_TASKS,
    templates: typeof value.templates === "string" ? value.templates : DEFAULT_TEMPLATES,
    ...parseStatusRules(value, path),
    ...(value.calendar === undefined ? {} : { calendar: parseCalendar(value.calendar, path) }),
  };
}

function parseCalendar(value: unknown, path: string): CalendarSettings {
  const calendar = (value ?? {}) as Partial<Record<keyof CalendarSettings, unknown>>;
  const invalid = (message: string) => new TaskError("config_invalid", `calendar: ${message}`, { path, calendar: value });
  if (typeof calendar.calendarId !== "string" || calendar.calendarId.trim() === "") throw invalid("`calendarId` must be a non-empty string");
  if (typeof calendar.tag !== "string") throw invalid("`tag` must be a string");
  const minutes = (key: "reminderMinutes" | "allDayReminderMinutes"): number => {
    const value = calendar[key];
    if (typeof value !== "number" || !Number.isInteger(value) || value < 0) throw invalid(`\`${key}\` must be a non-negative integer`);
    return value;
  };
  return {
    calendarId: calendar.calendarId, tag: calendar.tag,
    reminderMinutes: minutes("reminderMinutes"), allDayReminderMinutes: minutes("allDayReminderMinutes"),
  };
}

function dayCount(value: unknown, key: keyof StatusRules, path: string): number {
  if (value === undefined) return DEFAULT_STATUS_RULES[key];
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1) {
    throw new TaskError("config_invalid", `\`${key}\` must be a positive integer (days)`, { path, [key]: value });
  }
  return value;
}

/** Missing keys fall back to the defaults so settings written before these keys keep working. */
function parseStatusRules(value: Partial<Record<keyof Settings, unknown>>, path: string): StatusRules {
  const activeDays = dayCount(value.activeDays, "activeDays", path);
  const holdingDays = dayCount(value.holdingDays, "holdingDays", path);
  if (holdingDays <= activeDays) {
    throw new TaskError("config_invalid", "`holdingDays` must be greater than `activeDays`", { path, activeDays, holdingDays });
  }
  return { activeDays, holdingDays };
}

export function resolveConfig(settings: Settings, path = settingsPath()): Config {
  return {
    ...settings,
    settingsPath: path,
    tasksDir: join(settings.vault, settings.tasks),
    templatesDir: join(settings.vault, settings.templates),
  };
}

/** Loads settings and checks the vault layout; every command except `init` starts here. */
export function loadConfig(): Config {
  const path = settingsPath();
  const settings = readSettings(path);
  if (!settings) throw new TaskError("config_missing", `${path} not found; run onboarding (init)`, { path });
  const config = resolveConfig(settings, path);
  if (!existsSync(config.vault)) throw new TaskError("vault_missing", `vault not found: ${config.vault}`, { vault: config.vault });
  if (!existsSync(config.tasksDir)) {
    throw new TaskError("tasks_dir_missing", `tasks folder not found: ${config.tasksDir}; run onboarding (init)`, { tasksDir: config.tasksDir });
  }
  return config;
}
