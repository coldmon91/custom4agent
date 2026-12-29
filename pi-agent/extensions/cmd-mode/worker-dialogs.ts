/** Shows a dialog the worker asked for in the commander's UI and builds the reply. */

import type { ExtensionUIContext } from "@earendil-works/pi-coding-agent";
import type { RpcRecord } from "./worker-process.ts";

export type DialogUI = Pick<ExtensionUIContext, "select" | "confirm" | "input" | "editor">;

const DIALOG_METHODS: ReadonlySet<unknown> = new Set(["select", "confirm", "input", "editor"]);
const TITLE_PREFIX = "[Worker] ";

/** Other UI requests, such as status text, expect no reply. */
export function isDialogRequest(record: RpcRecord): boolean {
  return record.type === "extension_ui_request" && DIALOG_METHODS.has(record.method);
}

export function cancelledReply(request: RpcRecord): RpcRecord {
  return { type: "extension_ui_response", id: request.id, cancelled: true };
}

export async function answerDialog(request: RpcRecord, ui: DialogUI, signal: AbortSignal): Promise<RpcRecord> {
  const title = `${TITLE_PREFIX}${String(request.title ?? "")}`;
  const timeout = typeof request.timeout === "number" ? request.timeout : undefined;
  const options = { signal, timeout };
  const reply = { type: "extension_ui_response", id: request.id };

  if (request.method === "confirm") {
    return { ...reply, confirmed: await ui.confirm(title, String(request.message ?? ""), options) };
  }

  let value: string | undefined;
  if (request.method === "select") {
    const choices = Array.isArray(request.options) ? request.options.map(String) : [];
    value = await ui.select(title, choices, { ...options, blockedKind: "permission" });
  } else if (request.method === "input") {
    value = await ui.input(title, typeof request.placeholder === "string" ? request.placeholder : undefined, options);
  } else {
    value = await ui.editor(title, typeof request.prefill === "string" ? request.prefill : undefined);
  }
  return value === undefined ? cancelledReply(request) : { ...reply, value };
}
