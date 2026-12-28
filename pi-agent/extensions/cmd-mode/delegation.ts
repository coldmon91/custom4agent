/**
 * Tells a worker process that it is one, and what the user actually asked for.
 *
 * The worker's screener treats user messages as authorisation, but the worker's
 * "user" is the commander agent. The user's own words therefore travel on a
 * separate channel: an extension command, which model output cannot invoke.
 */

import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { userText } from "../auto-mode-gate/transcript.ts";

export const WORKER_ENV = "PI_CMD_WORKER";
const USER_REQUESTS_COMMAND = "cmd-worker-user-requests";

export function isWorkerProcess(): boolean {
  return process.env[WORKER_ENV] === "1";
}

export function collectUserRequests(ctx: ExtensionContext): string[] {
  return ctx.sessionManager.getBranch().flatMap((entry) => {
    if (entry.type !== "message" || entry.message.role !== "user") return [];
    const text = userText(entry.message.content)?.trim();
    return text ? [text] : [];
  });
}

export function userRequestsPrompt(requests: readonly string[]): string {
  return `/${USER_REQUESTS_COMMAND} ${JSON.stringify(requests)}`;
}

function parseRequests(args: string): string[] {
  const parsed: unknown = JSON.parse(args);
  if (!Array.isArray(parsed) || !parsed.every((entry) => typeof entry === "string")) {
    throw new Error(`/${USER_REQUESTS_COMMAND} expects a JSON array of strings.`);
  }
  return parsed;
}

/** Worker side. Returns the user's requests; empty until the commander has sent them. */
export function receiveUserRequests(pi: ExtensionAPI): () => readonly string[] {
  let requests: readonly string[] = [];
  pi.registerCommand(USER_REQUESTS_COMMAND, {
    description: "Internal: receives the user's requests from the cmd-mode commander",
    handler: async (args) => {
      requests = parseRequests(args ?? "");
    },
  });
  return () => requests;
}
