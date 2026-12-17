import { readFileSync } from 'node:fs';
import { isAbsolute } from 'node:path';

const names = ['UserPromptSubmit', 'PreToolUse', 'PostToolUse', 'SessionStart', 'SessionEnd'] as const;
export type HookName = typeof names[number];
export type Command = { command: string; args: string[]; async: boolean; timeout: number };
export type Hooks = Partial<Record<HookName, Command[]>>;

function parseCommand(value: unknown): Command {
  if (!value || typeof value !== 'object') throw new Error('Expected command object');
  const { type, command, args = [], async = true, timeout = 30 } = value as Record<string, unknown>;
  if (type !== 'command' || typeof command !== 'string' || !isAbsolute(command) || command.includes('\0') ||
      !Array.isArray(args) || !args.every(arg => typeof arg === 'string' && !arg.includes('\0')) ||
      typeof async !== 'boolean' || typeof timeout !== 'number' || !Number.isInteger(timeout) || timeout < 1 || timeout > 600 ||
      Object.keys(value).some(key => !['type', 'command', 'args', 'async', 'timeout'].includes(key))) {
    throw new Error('Expected absolute command, optional args, async and timeout (1-600 seconds)');
  }
  return { command, args, async, timeout };
}

export function loadHooks(path: string): Hooks {
  let raw: string;
  try {
    raw = readFileSync(path, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return {};
    throw error;
  }
  const hooks = JSON.parse(raw)?.hooks;
  if (!hooks || typeof hooks !== 'object' || Array.isArray(hooks)) throw new Error('Expected hooks object');
  const result: Hooks = {};
  for (const [name, entries] of Object.entries(hooks)) {
    if (!names.some(key => key === name) || !Array.isArray(entries)) throw new Error('Invalid hook name or list');
    result[name as HookName] = entries.map(parseCommand);
  }
  return result;
}
