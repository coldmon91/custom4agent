import { existsSync } from "node:fs";
import { basename } from "node:path";
import type { RoleModel } from "./config.ts";
import { WORKER_ENV } from "./delegation.ts";
import { ASK_USER_TOOL, CMD_TOOLS } from "./tool-names.ts";
import type { WorkerConversation } from "./worker-history.ts";

export interface WorkerLaunch {
  command: string;
  args: string[];
  cwd: string;
  env: NodeJS.ProcessEnv;
}

/** Runs the same pi that is running now, whether it is a script, a compiled binary, or on PATH. */
function piInvocation(args: string[]): Pick<WorkerLaunch, "command" | "args"> {
  const script = process.argv[1];
  // A Bun-compiled binary reports a virtual entry path that only exists inside itself.
  const isVirtual = script !== undefined && /^(?:\/\$bunfs\/root\/|[A-Za-z]:[\\/]~BUN[\\/]root[\\/])/.test(script);
  if (script && !isVirtual && existsSync(script)) return { command: process.execPath, args: [script, ...args] };

  const isGenericRuntime = /^(?:node|bun)(?:\.exe)?$/i.test(basename(process.execPath));
  return { command: isGenericRuntime ? "pi" : process.execPath, args };
}

/** Opens the conversation if it exists, and starts it otherwise. */
export function workerLaunch(
  model: RoleModel,
  conversation: WorkerConversation,
  cwd: string,
  projectTrusted: boolean,
): WorkerLaunch {
  return {
    ...piInvocation([
      "--mode", "rpc",
      "--session-dir", conversation.directory,
      "--session-id", conversation.sessionId,
      "--model", `${model.provider}/${model.id}`,
      "--thinking", model.thinking,
      "--tool-mode", "auto",
      "--exclude-tools", [ASK_USER_TOOL, ...CMD_TOOLS].join(","),
      projectTrusted ? "--approve" : "--no-approve",
    ]),
    cwd,
    env: { ...process.env, [WORKER_ENV]: "1" },
  };
}
