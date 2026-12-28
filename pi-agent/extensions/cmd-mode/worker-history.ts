/**
 * Keeps worker conversations on disk, so a later request can reopen one with
 * its context and, while the provider still has it, its prompt cache.
 *
 * Each commander session has its own directory. A fork of that session
 * therefore finds no worker to continue, and two workers never share a file.
 */

import { randomUUID } from "node:crypto";
import { readdirSync, rmdirSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { agentDirectory } from "../auto-mode-gate/agent-directory.ts";
import type { RoleModel } from "./config.ts";

export interface WorkerConversation {
  directory: string;
  sessionId: string;
}

interface WorkerEntry {
  sessionId: string;
  provider: string;
  modelId: string;
}

const ENTRY_TYPE = "cmd-worker";
const DIRECTORY = "cmd-workers";
const SESSION_FILE_SUFFIX = ".jsonl";
const RETENTION_MS = 14 * 24 * 60 * 60 * 1000;
const START_NEW = 'Dispatch with worker set to "new" and repeat what it needs to know.';

function directoryFor(ctx: ExtensionContext): string {
  return join(agentDirectory(), DIRECTORY, ctx.sessionManager.getSessionId());
}

function listDirectory(directory: string): string[] {
  try {
    return readdirSync(directory);
  } catch {
    return [];
  }
}

function latestEntry(ctx: ExtensionContext): WorkerEntry | undefined {
  const entry = ctx.sessionManager.getBranch().findLast((item) => item.type === "custom" && item.customType === ENTRY_TYPE);
  return entry?.type === "custom" ? (entry.data as WorkerEntry) : undefined;
}

/** Best effort: a file that cannot be removed is tried again when the next worker starts. */
function removeExpired(): void {
  const root = join(agentDirectory(), DIRECTORY);
  const cutoff = Date.now() - RETENTION_MS;
  for (const session of listDirectory(root)) {
    const directory = join(root, session);
    for (const name of listDirectory(directory)) {
      if (!name.endsWith(SESSION_FILE_SUFFIX)) continue;
      const file = join(directory, name);
      try {
        if (statSync(file).mtimeMs < cutoff) rmSync(file);
      } catch {}
    }
    try {
      // Refuses a directory that still holds a file.
      rmdirSync(directory);
    } catch {}
  }
}

export function startConversation(pi: ExtensionAPI, ctx: ExtensionContext, model: RoleModel): WorkerConversation {
  removeExpired();
  const sessionId = randomUUID();
  pi.appendEntry<WorkerEntry>(ENTRY_TYPE, { sessionId, provider: model.provider, modelId: model.id });
  return { directory: directoryFor(ctx), sessionId };
}

/** Finds the conversation of the last worker on this branch. Throws when it cannot be continued. */
export function lastConversation(ctx: ExtensionContext, model: RoleModel): WorkerConversation {
  const entry = latestEntry(ctx);
  const directory = directoryFor(ctx);
  // Checked here because pi would silently start an empty session for an unknown ID.
  const saved = entry && listDirectory(directory).some((name) => name.endsWith(`_${entry.sessionId}${SESSION_FILE_SUFFIX}`));
  if (!saved) throw new Error(`There is no worker to continue. ${START_NEW}`);
  // Another model cannot use the cache, so continuing would only resend the whole conversation.
  if (entry.provider !== model.provider || entry.modelId !== model.id) {
    throw new Error(`The worker model has changed to ${model.provider}/${model.id}. ${START_NEW}`);
  }
  return { directory, sessionId: entry.sessionId };
}
