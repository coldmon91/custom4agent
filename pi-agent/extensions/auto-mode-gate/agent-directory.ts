import { homedir } from "node:os";
import { join, resolve } from "node:path";

/** pi's config directory. Same lookup as pi's `getAgentDir`, which only resolves inside pi. */
export function agentDirectory(): string {
  const configured = process.env.PI_CODING_AGENT_DIR;
  if (!configured) return join(homedir(), ".pi", "agent");
  return configured.startsWith("~/") ? join(homedir(), configured.slice(2)) : resolve(configured);
}
