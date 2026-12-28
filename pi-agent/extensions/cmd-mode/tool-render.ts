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
    running: theme.fg("warning", "● 작업 중"),
    completed: theme.fg("success", "✓ 작업 완료"),
    failed: theme.fg("error", "✗ 작업 미완료"),
  }[status];
  const facts = [
    report.model,
    `응답 ${report.turns}회`,
    `도구 ${report.activity.length}회`,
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
  if (lines.length > shown.length) shown.push(theme.fg("dim", `… ${lines.length - shown.length}줄 더 있음`));
  return shown.join("\n");
}

function renderOrderCall(title: string) {
  return (args: unknown, theme: Theme) =>
    new Text(`${theme.fg("toolTitle", theme.bold(title))}\n${renderWorkOrder((args ?? {}) as Partial<WorkOrder>)}`, 0, 0);
}

export const COMMANDER_TOOL_RENDERERS: Readonly<Record<string, ToolRenderers>> = {
  [PLAN_TOOL]: {
    renderCall: renderOrderCall("계획"),
    renderResult(result, _options, theme) {
      const details = result.details as { kind?: string; feedback?: string } | undefined;
      switch (details?.kind) {
        case "approved":
          return new Text(theme.fg("success", "✓ 승인됨"), 0, 0);
        case "revise":
          return new Text(`${theme.fg("warning", "↻ 수정 요청")} ${details.feedback ?? ""}`, 0, 0);
        case "cancelled":
          return new Text(theme.fg("warning", "취소됨"), 0, 0);
        default:
          return new Text(firstText(result), 0, 0);
      }
    },
  },
  [DISPATCH_TOOL]: {
    renderCall: renderOrderCall("작업 지시"),
    renderResult(result, { expanded }, theme) {
      const details = result.details as DispatchDetails | undefined;
      if (!details?.report) return new Text(firstText(result), 0, 0);
      const body = dispatchBody(result, details, expanded, theme);
      return new Text([summaryLine(details, theme), body].filter(Boolean).join("\n"), 0, 0);
    },
  },
};
