// Turns one JSONL line of a session log into the text the user and the agent wrote, tagged by source.
// Tool results, system prompts and injected context are left out: they echo other content
// (a task list, a skill body) and would make every task look worked on.
import type { LogAgent } from "./session-files.ts";

export type PartSource = "user" | "agent" | "tool";

export interface MessagePart {
  source: PartSource;
  /** Typed text, or the serialized input of a tool call. */
  text: string;
}

export interface SessionMessage {
  /** ISO timestamp of the message. */
  time: string;
  cwd: string | null;
  parts: MessagePart[];
}

/** Per-file state: Codex and pi state the working directory once, not on every line. */
export interface ParseState {
  cwd: string | null;
}

type Json = Record<string, unknown>;

const SYSTEM_REMINDER = /<system-reminder>[\s\S]*?<\/system-reminder>/g;
// Context Codex injects as user messages (same list as the daily-summary skill).
const CODEX_INJECTED = ["# AGENTS", "<environment", "<stdin>", "<user_instructions", "<permissions"];
const PI_INJECTED = ["<skill "];

function asObject(value: unknown): Json | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Json) : undefined;
}

function asString(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function serialized(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  return typeof value === "string" ? value : JSON.stringify(value);
}

/** Shell tools (Claude Bash, pi bash) take `{ command }`: keep the command line itself, unescaped. */
function toolInput(value: unknown): string {
  const command = asObject(value)?.command;
  return typeof command === "string" ? command : serialized(value) ?? "";
}

function message(time: string | undefined, cwd: string | null, parts: MessagePart[]): SessionMessage | null {
  const kept = parts.filter((part) => part.text.trim() !== "");
  return time && kept.length > 0 ? { time, cwd, parts: kept } : null;
}

function claudeParts(entry: Json): MessagePart[] {
  if (entry.isMeta === true || entry.isCompactSummary === true) return [];
  const content = asObject(entry.message)?.content;
  const writer: PartSource = entry.type === "user" ? "user" : "agent";
  if (typeof content === "string") return [{ source: writer, text: content }];
  if (!Array.isArray(content)) return [];
  const parts: MessagePart[] = [];
  for (const block of content.map(asObject)) {
    if (block?.type === "text") parts.push({ source: writer, text: asString(block.text) ?? "" });
    else if (block?.type === "tool_use") parts.push({ source: "tool", text: toolInput(block.input) });
  }
  return parts;
}

function parseClaude(entry: Json): SessionMessage | null {
  if (entry.type !== "user" && entry.type !== "assistant") return null;
  const parts = claudeParts(entry).map((part) => ({ ...part, text: part.text.replace(SYSTEM_REMINDER, "") }));
  return message(asString(entry.timestamp), asString(entry.cwd) ?? null, parts);
}

function parseCodex(entry: Json, state: ParseState): SessionMessage | null {
  const payload = asObject(entry.payload);
  if (!payload) return null;
  if (entry.type === "session_meta" || entry.type === "turn_context") {
    state.cwd = asString(payload.cwd) ?? state.cwd;
    return null;
  }
  if (entry.type !== "response_item") return null;
  const parts: MessagePart[] = [];
  if (payload.type === "message" && (payload.role === "user" || payload.role === "assistant")) {
    const source: PartSource = payload.role === "user" ? "user" : "agent";
    for (const item of Array.isArray(payload.content) ? payload.content.map(asObject) : []) {
      const text = asString(item?.text);
      if (text && !(source === "user" && CODEX_INJECTED.some((prefix) => text.startsWith(prefix)))) parts.push({ source, text });
    }
  } else if (payload.type === "function_call" || payload.type === "custom_tool_call" || payload.type === "local_shell_call") {
    parts.push({ source: "tool", text: toolInput(payload.arguments ?? payload.input ?? payload.action) });
  }
  return message(asString(entry.timestamp), state.cwd, parts);
}

function parsePi(entry: Json, state: ParseState): SessionMessage | null {
  if (entry.type === "session") {
    state.cwd = asString(entry.cwd) ?? state.cwd;
    return null;
  }
  const body = asObject(entry.message);
  if (entry.type !== "message" || !body || (body.role !== "user" && body.role !== "assistant")) return null;
  const blocks = typeof body.content === "string" ? [{ type: "text", text: body.content }] : body.content;
  const source: PartSource = body.role === "user" ? "user" : "agent";
  const parts: MessagePart[] = [];
  for (const block of Array.isArray(blocks) ? blocks.map(asObject) : []) {
    const text = asString(block?.text);
    if (block?.type === "text" && text && !PI_INJECTED.some((prefix) => text.startsWith(prefix))) parts.push({ source, text });
    else if (block?.type === "toolCall") parts.push({ source: "tool", text: toolInput(block.arguments) });
  }
  return message(asString(entry.timestamp), state.cwd, parts);
}

/** null for lines that carry no user or agent text, or are not valid JSON. */
export function parseSessionLine(agent: LogAgent, line: string, state: ParseState): SessionMessage | null {
  let entry: Json | undefined;
  try {
    entry = asObject(JSON.parse(line));
  } catch {
    return null;
  }
  if (!entry) return null;
  switch (agent) {
    case "claude":
      return parseClaude(entry);
    case "codex":
      return parseCodex(entry, state);
    case "pi":
      return parsePi(entry, state);
  }
}
