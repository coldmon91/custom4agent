/** Accumulates what the worker did during one order. */

import type { AssistantMessage, Usage } from "@earendil-works/pi-ai";
import type { RpcRecord } from "./worker-process.ts";

export interface WorkerReport {
  /** Set when the worker's last response failed or was cut off. */
  error?: string;
  text: string;
  activity: string[];
  turns: number;
  model?: string;
  usage: Usage;
}

const ACTIVITY_LIMIT = 200;
const ACTIVITY_TEXT_CHARS = 120;

function emptyUsage(): Usage {
  return {
    input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
  };
}

function addUsage(total: Usage, usage: Usage): void {
  total.input += usage.input;
  total.output += usage.output;
  total.cacheRead += usage.cacheRead;
  total.cacheWrite += usage.cacheWrite;
  total.totalTokens += usage.totalTokens;
  total.cost.input += usage.cost.input;
  total.cost.output += usage.cost.output;
  total.cost.cacheRead += usage.cost.cacheRead;
  total.cost.cacheWrite += usage.cost.cacheWrite;
  total.cost.total += usage.cost.total;
}

/** One printable line: tool arguments can carry newlines and terminal escapes. */
function describeToolCall(record: RpcRecord): string {
  const args = (record.args ?? {}) as Record<string, unknown>;
  const target = args.command ?? args.path ?? args.pattern ?? "";
  const text = String(target).replace(/[\u0000-\u001f\u007f-\u009f]+/g, " ").trim();
  const characters = Array.from(text);
  const shown = characters.length > ACTIVITY_TEXT_CHARS
    ? `${characters.slice(0, ACTIVITY_TEXT_CHARS - 1).join("")}…`
    : text;
  return `${String(record.toolName)} ${shown}`.trimEnd();
}

export class WorkerReportBuilder {
  readonly #report: WorkerReport = { text: "", activity: [], turns: 0, usage: emptyUsage() };

  /** Returns whether the record changed what the report shows. */
  observe(record: RpcRecord): boolean {
    if (record.type === "tool_execution_start") {
      this.#report.activity.push(describeToolCall(record));
      if (this.#report.activity.length > ACTIVITY_LIMIT) this.#report.activity.shift();
      return true;
    }
    if (record.type !== "message_end") return false;

    const message = record.message as AssistantMessage | undefined;
    if (message?.role !== "assistant") return false;
    this.#report.turns++;
    this.#report.model = `${message.provider}/${message.model}`;
    addUsage(this.#report.usage, message.usage);
    this.#report.text = message.content
      .flatMap((part) => (part.type === "text" ? [part.text] : []))
      .join("\n")
      .trim();
    // Overwritten by every response, so a retried failure does not stick.
    this.#report.error = responseError(message);
    return true;
  }

  snapshot(): WorkerReport {
    return structuredClone(this.#report);
  }
}

function responseError(message: AssistantMessage): string | undefined {
  switch (message.stopReason) {
    case "error":
    case "aborted":
      return message.errorMessage ?? `The worker's response ended with "${message.stopReason}".`;
    case "length":
      return "The worker's response was cut off at the output limit.";
    default:
      return undefined;
  }
}
