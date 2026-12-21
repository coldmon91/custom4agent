// Finds which tasks the user or an agent talked about in recent session logs, and when.
import { realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, delimiter } from "node:path";
import { today } from "./dates.ts";
import { readLines } from "./line-reader.ts";
import { nfc } from "./names.ts";
import { LOG_AGENTS, recentSessionFiles, type LogAgent } from "./session-files.ts";
import { parseSessionLine, type MessagePart, type ParseState } from "./session-messages.ts";
import { splitCommands } from "./shell-commands.ts";

/** What identifies a task in free text. */
export interface TaskKeys {
  id: string;
  name: string;
  taskId: string | null;
  issues: number[];
  /** Mentions on or before this local date are ignored (the conversation that created a todo task). */
  ignoreUntil: string | null;
}

export interface Mention {
  date: string;
  agent: LogAgent;
  session: string;
}

export interface TaskMentions {
  mentions: Mention[];
  /** Working directories of the sessions that mentioned the task: where its repositories are. */
  cwds: Set<string>;
}

export interface ScanResult {
  byTask: Map<string, TaskMentions>;
  /** Working directories of every message that named a task, listings included. */
  allCwds: Set<string>;
  /** Working directory of every scanned session: where to look for a task's repository by name. */
  sessionCwds: Set<string>;
  stats: Record<LogAgent, { files: number; messages: number; listingSkipped: number; error: string | null }>;
}

/** A message naming this many tasks is a listing or report, not work on any one of them. */
export const LISTING_MIN_TASKS = 3;

// Automated runs (tests, experiments) work in temporary folders, never on real tasks.
const TEMP_ROOTS = ["/tmp/", "/private/tmp/", "/var/folders/", "/private/var/folders/"];
// Claude Code repeats the working directory on most lines; the first one names the session's.
const CWD_FIELD = /"cwd":"((?:[^"\\]|\\.)*)"/;

function claudeCwd(line: string): string | null {
  const raw = CWD_FIELD.exec(line)?.[1];
  if (raw === undefined) return null;
  try {
    return JSON.parse(`"${raw}"`) as string;
  } catch {
    return null;
  }
}

// Script commands that write work into a Task note; the rest (list, find, move, sync-status,
// redmine list, ...) only look Tasks up or file them.
const WORK_COMMANDS = new Set(["log", "progress", "session", "subtask", "commit add"]);
const SCRIPT_CALL = /^(?:\S*\/)?node\s+["']?\S*tasks\.mjs["']?\s+([a-z-]+)(?:\s+([a-z-]+))?/;
const GIT_COMMIT = /^git\s+(?:-C\s+\S+\s+)?commit\b/;

function isWorkCommand(segment: string): boolean {
  if (GIT_COMMIT.test(segment)) return true;
  const call = SCRIPT_CALL.exec(segment);
  return call !== null && (WORK_COMMANDS.has(call[1]) || (call[2] !== undefined && WORK_COMMANDS.has(`${call[1]} ${call[2]}`)));
}

/** Commands of a tool call that leave work behind: a note-writing `tasks.mjs` command or a `git commit`. */
export function workCommands(input: string): string[] {
  return splitCommands(input).filter(isWorkCommand);
}

export function isWorkCall(input: string): boolean {
  return workCommands(input).length > 0;
}

/**
 * What counts as work on a task: the user's own words and work-leaving tool calls. Agent prose and
 * other tool calls (searches, reads) also name tasks when reporting on them or discussing the tooling.
 */
export function evidenceText(parts: MessagePart[]): string {
  return parts.flatMap((part) => (part.source === "user" ? [part.text] : part.source === "tool" ? workCommands(part.text) : [])).join("\n");
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function keyPatterns(keys: TaskKeys): string[] {
  const patterns = [escapeRegExp(nfc(keys.name))];
  if (keys.taskId) patterns.push(escapeRegExp(keys.taskId));
  if (keys.issues.length > 0) {
    const numbers = keys.issues.join("|");
    patterns.push(`#(?:${numbers})(?!\\d)`, `issues/(?:${numbers})(?!\\d)`);
  }
  return patterns;
}

function isTemporary(cwd: string | null, tempRoots: string[]): boolean {
  return cwd !== null && tempRoots.some((root) => `${cwd}/`.startsWith(root));
}

/** `MANAGING_TASKS_TEMP_ROOTS` (path-delimited) replaces the list; tests keep their sandbox out of it. */
function temporaryRoots(): string[] {
  const override = process.env.MANAGING_TASKS_TEMP_ROOTS;
  if (override !== undefined) return override.split(delimiter).filter(Boolean).map((root) => (root.endsWith("/") ? root : `${root}/`));
  const roots = [...TEMP_ROOTS];
  try {
    roots.push(`${realpathSync(tmpdir())}/`);
  } catch {
    // tmpdir missing: the fixed list still applies.
  }
  return roots;
}

/** Session id from the file name: Claude `<id>.jsonl`, Codex `rollout-<time>-<id>.jsonl`, pi `<time>_<id>.jsonl`. */
function sessionId(path: string): string {
  const name = basename(path, ".jsonl");
  return /([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i.exec(name)?.[1] ?? name;
}

export function scanTaskMentions(tasks: TaskKeys[], since: Date): ScanResult {
  const matchers = tasks.map((keys) => ({ keys, pattern: new RegExp(keyPatterns(keys).join("|"), "i") }));
  const anyKey = new RegExp(tasks.flatMap(keyPatterns).join("|"), "i");
  const tempRoots = temporaryRoots();
  const byTask = new Map<string, TaskMentions>();
  const allCwds = new Set<string>();
  const sessionCwds = new Set<string>();
  const stats = {} as ScanResult["stats"];

  for (const agent of LOG_AGENTS) {
    const stat = { files: 0, messages: 0, listingSkipped: 0, error: null as string | null };
    stats[agent] = stat;
    if (tasks.length === 0) continue;
    try {
      for (const file of recentSessionFiles(agent, since)) {
        stat.files++;
        const state: ParseState = { cwd: null };
        const session = sessionId(file);
        let fileCwd: string | null = null;
        for (const line of readLines(file)) {
          if (agent === "claude" && fileCwd === null) fileCwd = claudeCwd(line);
          // Codex and pi set the working directory on lines that never name a task.
          const carriesCwd = agent !== "claude" && line.includes('"cwd"');
          if (!carriesCwd && !anyKey.test(line)) continue;
          const message = parseSessionLine(agent, line, state);
          if (!message || isTemporary(message.cwd, tempRoots)) continue;
          const time = new Date(message.time);
          if (Number.isNaN(time.getTime()) || time < since) continue;
          if (message.cwd) allCwds.add(message.cwd);

          const text = nfc(evidenceText(message.parts));
          const date = today(time);
          const hits = matchers.filter(({ keys, pattern }) => pattern.test(text) && !(keys.ignoreUntil && date <= keys.ignoreUntil));
          if (hits.length === 0) continue;
          stat.messages++;
          if (hits.length >= LISTING_MIN_TASKS) {
            stat.listingSkipped++;
            continue;
          }
          for (const { keys } of hits) {
            const entry = byTask.get(keys.id) ?? { mentions: [], cwds: new Set<string>() };
            entry.mentions.push({ date, agent, session });
            if (message.cwd) entry.cwds.add(message.cwd);
            byTask.set(keys.id, entry);
          }
        }
        const cwd = fileCwd ?? state.cwd;
        if (cwd && !isTemporary(cwd, tempRoots)) sessionCwds.add(cwd);
      }
    } catch (error) {
      stat.error = (error as Error).message;
    }
  }
  return { byTask, allCwds, sessionCwds, stats };
}
