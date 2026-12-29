/** The two tools the commander acts through: submit a plan, dispatch an order. */

import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { requestPlanApproval } from "./plan-approval.ts";
import { DISPATCH_TOOL, PLAN_TOOL } from "./tool-names.ts";
import {
  findFragments,
  renderWorkOrder,
  WORK_ORDER_PROPERTIES,
  WORK_ORDER_REQUIRED,
  type WorkOrder,
} from "./work-order.ts";
import type { WorkerReport } from "./worker-report.ts";
import { type RunOptions, WorkerRunError } from "./worker-session.ts";

export type WorkerChoice = "new" | "continue";

/** What the tools need from the mode; the mode owns approval and the worker. */
export interface CommanderState {
  assertActive(): void;
  isPlanApproved(): boolean;
  setPlanApproved(approved: boolean): void;
  runOrder(prompt: string, worker: WorkerChoice, ctx: ExtensionContext, options: RunOptions): Promise<WorkerReport>;
}

export interface DispatchDetails {
  status: "running" | "completed" | "failed";
  report: WorkerReport;
}

const REPORT_CHAR_LIMIT = 20_000;
const REVIEW_REMINDER = "Review the actual change before relying on this report.";
const FILES_REMINDER = "Files may already have changed; inspect the working tree before deciding what to do next.";

function shorten(text: string): string {
  if (text.length <= REPORT_CHAR_LIMIT) return text;
  const half = REPORT_CHAR_LIMIT / 2;
  return `${text.slice(0, half)}\n… [truncated] …\n${text.slice(-half)}`;
}

function dispatchResult(report: WorkerReport, failure: string | undefined) {
  const text = [
    failure ? `The order did not complete: ${failure}` : "The worker finished the order.",
    `Worker report (${report.turns} turns, ${report.activity.length} tool calls):\n${shorten(report.text) || "(none)"}`,
    failure ? FILES_REMINDER : REVIEW_REMINDER,
  ].join("\n\n");
  const details: DispatchDetails = { status: failure ? "failed" : "completed", report };
  return { content: [{ type: "text" as const, text }], details, usage: report.usage, isError: failure !== undefined };
}

export function registerCommanderTools(pi: ExtensionAPI, state: CommanderState): void {
  pi.registerTool({
    name: PLAN_TOOL,
    label: "Plan",
    description:
      "Submit the plan for the user's request and wait for the user to approve it, ask for changes, or cancel. " +
      "Required before the first cmd_dispatch of a request.",
    parameters: {
      type: "object",
      properties: WORK_ORDER_PROPERTIES,
      required: WORK_ORDER_REQUIRED,
    } as const,
    defaultActive: false,
    executionMode: "sequential",

    async execute(_toolCallId, params, signal, _onUpdate, ctx) {
      state.assertActive();
      state.setPlanApproved(false);
      const decision = await requestPlanApproval(ctx.ui, (params as WorkOrder).goal, signal);
      // The mode may have been left while the dialog was open.
      state.assertActive();

      switch (decision.kind) {
        case "approved":
          state.setPlanApproved(true);
          return {
            content: [{ type: "text", text: "The user approved the plan. Dispatch the work with cmd_dispatch." }],
            details: decision,
          };
        case "revise":
          return {
            content: [{
              type: "text",
              text: `The user wants the plan changed. Submit a revised plan with cmd_plan.\n\nUser feedback:\n${decision.feedback}`,
            }],
            details: decision,
          };
        case "cancelled":
          return {
            content: [{ type: "text", text: "The user cancelled the plan. Do not dispatch anything; wait for the user." }],
            details: decision,
            terminate: true,
          };
      }
    },
  });

  pi.registerTool({
    name: DISPATCH_TOOL,
    label: "Dispatch",
    description:
      "Send one order to the worker, which makes the change in the current directory, and wait for its report. " +
      "The worker sees only this order, not the conversation or the plan. " +
      "Write every entry in English, whatever language the conversation uses; quote exact text unchanged.",
    parameters: {
      type: "object",
      properties: {
        ...WORK_ORDER_PROPERTIES,
        worker: {
          type: "string",
          enum: ["new", "continue"],
          description:
            'Use "continue" to correct or extend what the last worker did, in this request or an earlier one; it remembers that work. ' +
            'Use "new" (default) for unrelated work.',
        },
      },
      required: WORK_ORDER_REQUIRED,
    } as const,
    defaultActive: false,
    executionMode: "sequential",

    async execute(_toolCallId, params, signal, onUpdate, ctx) {
      state.assertActive();
      if (!state.isPlanApproved()) {
        throw new Error("The user has not approved a plan for this request. Submit one with cmd_plan first.");
      }
      const { worker = "new", ...order } = params as WorkOrder & { worker?: WorkerChoice };
      const fragments = findFragments(order);
      if (fragments.length > 0) {
        throw new Error(
          "The order was not sent. Rewrite these entries as full sentences with a subject, an object, and a verb:\n" +
            fragments.map((fragment) => `- ${fragment}`).join("\n"),
        );
      }

      try {
        const report = await state.runOrder(`# Work order\n\n${renderWorkOrder(order)}`, worker, ctx, {
          ui: ctx.ui,
          signal,
          onProgress: (progress) => {
            const details: DispatchDetails = { status: "running", report: progress };
            onUpdate?.({ content: [{ type: "text", text: progress.activity.at(-1) ?? "Working" }], details });
          },
        });
        return dispatchResult(report, report.error);
      } catch (error) {
        if (!(error instanceof WorkerRunError)) throw error;
        return dispatchResult(error.report, error.message);
      }
    },
  });
}
