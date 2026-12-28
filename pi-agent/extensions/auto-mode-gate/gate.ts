/**
 * The auto-mode permission gate.
 *
 * Reproduces Claude Code's auto-mode decision order for pi:
 *   1. read-only work and writes inside a trusted root are approved without a model call
 *   2. everything else is judged by the session's own model against the auto-mode ruleset
 *   3. `allow` and `soft_deny` run. Flagged or unscreened actions require confirmation.
 *
 * A soft denial is not a refusal: the model did not choose a hard denial.
 * The user makes the final decision on flagged actions in Auto mode.
 *
 * The gate owns no mode state. `tool-mode-cycle` decides when to consult it,
 * which keeps one `tool_call` handler authoritative and avoids the extension
 * load-order race that a `pi.events` handshake would introduce.
 */

import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { ClassifierRefusedError, classify } from "./classifier.ts";
import { getClassifierConfig, getClassifierConfigPath } from "./classifier-config.ts";
import { isAutoApproved, trustedRootsFor } from "./fast-path.ts";
import { getPermissionPolicy, getPermissionPolicyPath } from "./permission-policy.ts";
import { getClassifierSystemPrompt, renderTrustBoundary } from "./ruleset.ts";
import { isReadOnlyShellCommand } from "./shell/screen.ts";
import { getTrustedRoots, getTrustedRootsPath } from "./trusted-roots.ts";
import { buildClassifierRequest } from "./transcript.ts";
import { captureTrustBoundary } from "./trust-boundary.ts";
import type { GateDecision, PendingAction, TrustBoundary } from "./types.ts";

export type { GateDecision } from "./types.ts";

export interface AutoModeGate {
  /** Re-snapshots the trust boundary. Call on session start and session tree changes. */
  captureBoundary(ctx: ExtensionContext): Promise<void>;
  /** Judges one pending tool call. */
  evaluate(action: PendingAction, ctx: ExtensionContext): Promise<GateDecision>;
  /** Whether a shell command only reads, judged without a model call. Unclear commands count as writing. */
  isReadOnlyShell(command: string, ctx: ExtensionContext): Promise<boolean>;
  /** Name of the model the gate would use, for status and diagnostics. */
  describeClassifier(ctx: ExtensionContext): string;
  /** Config file location plus anything wrong with it, for `/automode`. */
  describeConfig(ctx: ExtensionContext): string;
}

/**
 * `delegatedRequests` is given only in a worker session, where it supplies the
 * user's own requests in place of the orders that arrive as user messages.
 */
export function createAutoModeGate(
  pi: ExtensionAPI,
  delegatedRequests?: () => readonly string[],
): AutoModeGate {
  let boundary: TrustBoundary | undefined;

  async function boundaryFor(ctx: ExtensionContext): Promise<TrustBoundary> {
    if (!boundary || boundary.cwd !== ctx.cwd) {
      boundary = await captureTrustBoundary(pi, ctx.cwd);
    }
    return boundary;
  }

  return {
    async captureBoundary(ctx) {
      boundary = await captureTrustBoundary(pi, ctx.cwd);
    },

    async isReadOnlyShell(command, ctx) {
      const activeBoundary = await boundaryFor(ctx);
      return isReadOnlyShellCommand(command, { cwd: activeBoundary.cwd, roots: trustedRootsFor(activeBoundary) });
    },

    describeClassifier(ctx) {
      const model = ctx.model;
      return model ? `${model.provider}/${model.id}` : "unavailable";
    },

    describeConfig(ctx) {
      const config = getClassifierConfig();
      const policy = getPermissionPolicy();
      const trusted = getTrustedRoots();
      const roots = [ctx.cwd, ...trusted.directories].join("\n           ");
      const lines = [
        `in use:    ${this.describeClassifier(ctx)} (always the session's model)`,
        `reasoning: ${config.reasoning}    timeout: ${config.timeoutMs}ms`,
        `config:    ${getClassifierConfigPath()}`,
        `policy:    ${getPermissionPolicyPath()}`,
        "",
        "Skipping the screener entirely: read-only tools, read-only shell commands,",
        "and writes landing in a trusted root.",
        `roots:     ${roots}`,
        `           (${getTrustedRootsPath()})`,
      ];

      if (config.problems.length > 0) {
        lines.push(...config.problems.map((problem) => `problem:   ${problem}`));
      }

      if (policy.problems.length > 0) {
        lines.push(...policy.problems.map((problem) => `problem:   ${problem}`));
      }

      if (trusted.problems.length > 0) {
        lines.push(...trusted.problems.map((problem) => `problem:   ${problem}`));
      }

      return lines.join("\n");
    },

    async evaluate(action, ctx) {
      const activeBoundary = await boundaryFor(ctx);
      const roots = trustedRootsFor(activeBoundary);

      const policy = getPermissionPolicy();
      if (isAutoApproved(action, activeBoundary, roots, policy)) {
        return { outcome: "allow", rule: "Read-Only / Trusted Root" };
      }

      let result;
      try {
        result = await classify(
          ctx,
          getClassifierSystemPrompt(),
          buildClassifierRequest(
            ctx,
            action,
            renderTrustBoundary(activeBoundary, roots),
            delegatedRequests?.(),
          ),
        );
      } catch (error) {
        if (error instanceof ClassifierRefusedError) {
          return { outcome: "ask", rule: "Screener Refused", rationale: "모델 제공자가 이 작업의 안전 심사를 거절했습니다." };
        }
        return { outcome: "ask", rule: "Classifier Unavailable", rationale: "자동 안전 검사를 완료하지 못했습니다." };
      }

      if (result.verdict === "hard_deny") {
        return { outcome: "ask", rule: result.rule, rationale: result.rationale };
      }

      return { outcome: "allow", rule: result.rule };
    },
  };
}
