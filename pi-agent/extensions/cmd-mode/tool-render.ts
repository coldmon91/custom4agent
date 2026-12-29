/** Transcript rendering for the commander's tools. */

import type { Theme, ToolRenderers } from "@earendil-works/pi-coding-agent";
import { Text } from "@earendil-works/pi-tui";
import { DISPATCH_TOOL, PLAN_TOOL } from "./tool-names.ts";
import type { DispatchDetails } from "./tools.ts";
import { renderWorkOrder, type WorkOrder } from "./work-order.ts";

const RUNNING_ACTIVITY_LINES = 3;
const COLLAPSED_REPORT_LINES = 8;

interface ToolResultLike {
  content: Array<{ type: string; text?: string }>;
  details?: unknown;
}

function firstText(result: ToolResultLike): string {
  return result.content.find((part) => part.type === "text")?.text ?? "";
}

function summaryLine({ status, report }: DispatchDetails, theme: Theme): string {
  const label = {
    running: theme.fg("warning", "● Working"),
    completed: theme.fg("success", "✓ Completed"),
    failed: theme.fg("error", "✗ Not completed"),
  }[status];
  const facts = [
    report.model,
    `turns: ${report.turns}`,
    `tool calls: ${report.activity.length}`,
    `$${report.usage.cost.total.toFixed(3)}`,
  ].filter(Boolean);
  return `${label} ${theme.fg("dim", facts.join(" · "))}`;
}

function dispatchBody(result: ToolResultLike, details: DispatchDetails, expanded: boolean, theme: Theme): string {
  const { status, report } = details;
  if (status === "running") {
    return report.activity.slice(-RUNNING_ACTIVITY_LINES).map((line) => theme.fg("muted", line)).join("\n");
  }
  if (expanded) {
    const activity = report.activity.map((line) => theme.fg("muted", line));
    return [...activity, "", firstText(result)].join("\n");
  }
  const lines = (status === "failed" ? firstText(result) : report.text).split("\n");
  const shown = lines.slice(0, COLLAPSED_REPORT_LINES);
  if (lines.length > shown.length) shown.push(theme.fg("dim", `… more lines: ${lines.length - shown.length}`));
  return shown.join("\n");
}

function renderOrderCall(title: string) {
  return (args: unknown, theme: Theme) =>
    new Text(`${theme.fg("toolTitle", theme.bold(title))}\n${renderWorkOrder((args ?? {}) as Partial<WorkOrder>)}`, 0, 0);
}

export const COMMANDER_TOOL_RENDERERS: Readonly<Record<string, ToolRenderers>> = {
  [PLAN_TOOL]: {
    renderCall: renderOrderCall("Plan"),
    renderResult(result, _options, theme) {
      const details = result.details as { kind?: string; feedback?: string } | undefined;
      switch (details?.kind) {
        case "approved":
          return new Text(theme.fg("success", "✓ Approved"), 0, 0);
        case "revise":
          return new Text(`${theme.fg("warning", "↻ Changes requested")} ${details.feedback ?? ""}`, 0, 0);
        case "cancelled":
          return new Text(theme.fg("warning", "Cancelled"), 0, 0);
        default:
          return new Text(firstText(result), 0, 0);
      }
    },
  },
  [DISPATCH_TOOL]: {
    renderCall: renderOrderCall("Work order"),
    renderResult(result, { expanded }, theme) {
      const details = result.details as DispatchDetails | undefined;
      if (!details?.report) return new Text(firstText(result), 0, 0);
      const body = dispatchBody(result, details, expanded, theme);
      return new Text([summaryLine(details, theme), body].filter(Boolean).join("\n"), 0, 0);
    },
  },
};
