/**
 * Runs the pending action past the session's own model and parses its verdict.
 *
 * This runs on every non-read-only call, so its latency is felt on every turn.
 * The screener is always the model the session is using, so no second provider
 * sees the transcript and the screener follows the user's model switches.
 */

import type { UserMessage } from "@earendil-works/pi-ai";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { getClassifierConfig } from "./classifier-config.ts";
import type { ClassifierResult, ClassifierVerdict } from "./types.ts";

// The reasoning level and timeout live in classifier-config.json so they can be
// changed without touching code.

const VERDICTS: ReadonlySet<string> = new Set(["allow", "soft_deny", "hard_deny"]);

/** The screener could not answer: an outage, an abort, or a reply with no verdict. */
export class ClassifierUnavailableError extends Error {}

/**
 * The provider refused to judge the request on content grounds. That says
 * something about the action rather than the service, so it is not an outage.
 */
export class ClassifierRefusedError extends Error {}

// Provider wording for a content-policy refusal, e.g. Codex's "This content was
// flagged for possible cybersecurity risk."
const CONTENT_REFUSAL = /\bflagged\b|cybersecurity risk|content[ _]policy|usage polic(?:y|ies)/i;

export function isContentRefusal(errorMessage: string): boolean {
  return CONTENT_REFUSAL.test(errorMessage);
}

/** Sorts a failed screener call into a refusal or an outage. */
function screenerFailure(detail: string): Error {
  return isContentRefusal(detail) ? new ClassifierRefusedError(detail) : new ClassifierUnavailableError(detail);
}

function assistantText(content: unknown): string {
  if (!Array.isArray(content)) return "";

  return content
    .filter((part): part is { type: "text"; text: string } => {
      const candidate = part as { type?: string; text?: unknown };
      return candidate.type === "text" && typeof candidate.text === "string";
    })
    .map((part) => part.text)
    .join("\n");
}

/** Pulls the verdict object out of a reply that may carry a fence or prose. */
export function parseVerdict(reply: string): ClassifierResult {
  const start = reply.indexOf("{");
  const end = reply.lastIndexOf("}");
  if (start === -1 || end <= start) {
    throw new ClassifierUnavailableError(`classifier reply was not JSON: ${reply.slice(0, 200)}`);
  }

  const parsed = JSON.parse(reply.slice(start, end + 1)) as {
    verdict?: unknown;
    rule?: unknown;
    rationale?: unknown;
  };

  if (typeof parsed.verdict !== "string" || !VERDICTS.has(parsed.verdict)) {
    throw new ClassifierUnavailableError(`classifier returned no usable verdict: ${reply.slice(0, 200)}`);
  }

  return {
    verdict: parsed.verdict as ClassifierVerdict,
    rule: typeof parsed.rule === "string" && parsed.rule.length > 0 ? parsed.rule : "unnamed rule",
    rationale: typeof parsed.rationale === "string" ? parsed.rationale : "",
  };
}

export async function classify(
  ctx: ExtensionContext,
  systemPrompt: string,
  request: string,
): Promise<ClassifierResult> {
  const model = ctx.model;
  if (!model) throw new ClassifierUnavailableError("the session has no model to screen with");

  const message: UserMessage = {
    role: "user",
    content: [{ type: "text", text: request }],
    timestamp: Date.now(),
  };

  // No `temperature`: openai-codex rejects the parameter outright, and a
  // rejected call degrades the whole gate to its unavailable-fallback.
  const { reasoning, timeoutMs } = getClassifierConfig();
  let response;
  try {
    response = await ctx.modelRegistry.complete(
      model,
      { systemPrompt, messages: [message] },
      { signal: ctx.signal, timeoutMs, reasoning },
    );
  } catch (error) {
    throw screenerFailure(error instanceof Error ? error.message : String(error));
  }

  if (response.stopReason === "aborted") {
    throw new ClassifierUnavailableError("classifier call was aborted");
  }
  if (response.stopReason === "error") {
    throw screenerFailure(response.errorMessage ?? "classifier call failed");
  }

  return parseVerdict(assistantText(response.content));
}
