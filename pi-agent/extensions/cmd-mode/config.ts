import type { ThinkingLevelName } from "../auto-mode-gate/types.ts";

export type Role = "commander" | "worker";

export interface RoleModel {
  provider: string;
  id: string;
  thinking: ThinkingLevelName;
}

export interface CmdModeConfig {
  /** Plans, delegates, and reviews in the main session. */
  commander: RoleModel;
  /** Makes the changes in a separate process. */
  worker: RoleModel;
  workerIdleTimeoutMs: number;
}

const MS_PER_MINUTE = 60_000;
const THINKING_LEVELS: readonly string[] = [
  "off", "minimal", "low", "medium", "high", "xhigh", "max",
] satisfies ThinkingLevelName[];

function asObject(value: unknown, field: string): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`${field} must be an object.`);
  }
  return value as Record<string, unknown>;
}

function parseRole(value: unknown, role: Role): RoleModel {
  const { model, thinking } = asObject(value, role);
  const match = typeof model === "string" && /^([^/\s]+)\/([^/\s]\S*)$/.exec(model);
  if (!match) throw new Error(`${role}.model must be a provider/model-id string.`);
  if (typeof thinking !== "string" || !THINKING_LEVELS.includes(thinking)) {
    throw new Error(`${role}.thinking must be one of ${THINKING_LEVELS.join(", ")}.`);
  }
  return { provider: match[1], id: match[2], thinking: thinking as ThinkingLevelName };
}

function parseObject(source: string, name: string): Record<string, unknown> {
  let raw: unknown;
  try {
    raw = JSON.parse(source);
  } catch {
    throw new Error(`The cmd-mode ${name} file is not valid JSON.`);
  }
  return asObject(raw, `The cmd-mode ${name} file`);
}

/** `overrides` has the same shape as `source`; each field it sets replaces the whole field. */
export function parseCmdModeConfig(source: string, overrides = "{}"): CmdModeConfig {
  const config = { ...parseObject(source, "config"), ...parseObject(overrides, "local config") };
  const minutes = config.workerIdleTimeoutMinutes;
  if (typeof minutes !== "number" || !Number.isFinite(minutes) || minutes <= 0) {
    throw new Error("workerIdleTimeoutMinutes must be a positive number.");
  }
  return {
    commander: parseRole(config.commander, "commander"),
    worker: parseRole(config.worker, "worker"),
    workerIdleTimeoutMs: minutes * MS_PER_MINUTE,
  };
}

/** Returns `overrides` with one role replaced and everything else in it kept. */
export function overrideRole(overrides = "{}", role: Role, { provider, id, thinking }: RoleModel): string {
  const next = { ...parseObject(overrides, "local config"), [role]: { model: `${provider}/${id}`, thinking } };
  return `${JSON.stringify(next, null, 2)}\n`;
}
