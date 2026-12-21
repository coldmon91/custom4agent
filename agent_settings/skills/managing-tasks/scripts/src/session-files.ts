// Where Claude Code, Codex and pi keep their session logs (JSONL, one file per session).
import { statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { walkFiles } from "./file-ops.ts";

export const LOG_AGENTS = ["claude", "codex", "pi"] as const;
export type LogAgent = (typeof LOG_AGENTS)[number];

export function sessionRoot(agent: LogAgent): string {
  switch (agent) {
    case "claude":
      return join(process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), ".claude"), "projects");
    case "codex":
      return join(process.env.CODEX_HOME ?? join(homedir(), ".codex"), "sessions");
    case "pi":
      return join(process.env.PI_CODING_AGENT_DIR ?? join(homedir(), ".pi", "agent"), "sessions");
  }
}

/** Session logs written at or after `since`: an older file holds no message newer than its mtime. */
export function recentSessionFiles(agent: LogAgent, since: Date): string[] {
  const files: string[] = [];
  for (const path of walkFiles(sessionRoot(agent), (name) => name.endsWith(".jsonl"))) {
    try {
      if (statSync(path).mtime >= since) files.push(path);
    } catch {
      // Deleted while walking: nothing to read.
    }
  }
  return files.sort();
}
