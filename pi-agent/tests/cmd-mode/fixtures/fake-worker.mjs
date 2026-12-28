// Speaks just enough of pi's RPC protocol to stand in for a worker process.
// Words in the prompt select the behavior under test.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";

const send = (record) => process.stdout.write(`${JSON.stringify(record)}\n`);
const usage = {
  input: 10, output: 5, cacheRead: 0, cacheWrite: 0, totalTokens: 15,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0.5 },
};

/** Like pi, keeps the conversation in the session file, so a restarted worker carries on counting. */
const option = (name) => process.argv[process.argv.indexOf(name) + 1];
const sessionFile = process.argv.includes("--session-id")
  ? join(option("--session-dir"), `time_${option("--session-id")}.jsonl`)
  : undefined;
let orders = sessionFile && existsSync(sessionFile) ? Number(readFileSync(sessionFile, "utf8")) : 0;
let userRequests = "";

function finish(text, stopReason = "stop", errorMessage) {
  send({
    type: "message_end",
    message: {
      role: "assistant", provider: "test", model: "worker", usage, stopReason, errorMessage,
      content: [{ type: "text", text }],
    },
  });
  send({ type: "agent_settled" });
}

function onPrompt({ id, message }) {
  const command = "/cmd-worker-user-requests ";
  const isCommand = message.startsWith(command);
  const disposition = isCommand && !process.env.FAKE_WITHOUT_EXTENSION ? "handled" : "started";
  if (isCommand) userRequests = message.slice(command.length);
  send({ id, type: "response", command: "prompt", success: true, data: { disposition } });
  if (isCommand) return;

  orders++;
  if (sessionFile) {
    mkdirSync(option("--session-dir"), { recursive: true });
    writeFileSync(sessionFile, String(orders));
  }
  send({ type: "tool_execution_start", toolName: "bash", args: { command: "echo\n\u001b[31mhi" } });
  if (message.includes("CRASH")) {
    process.stderr.write("boom");
    process.exit(3);
  }
  if (message.includes("SILENT")) return;
  if (message.includes("STUBBORN")) {
    send({ type: "tool_execution_start", toolName: "pid", args: { command: String(process.pid) } });
    setInterval(() => {}, 1000);
    return;
  }
  if (message.includes("PROVIDER_ERROR")) return finish("", "error", "overloaded");
  if (message.includes("DIALOG")) {
    send({ type: "extension_ui_request", id: "dialog", method: "select", title: "승인 필요", options: ["거절", "승인"] });
    return;
  }
  finish(`order ${orders} for ${userRequests}`);
}

const input = createInterface({ input: process.stdin });
input.on("line", (line) => {
  const record = JSON.parse(line);
  if (record.type === "prompt") onPrompt(record);
  if (record.type === "extension_ui_response") finish(`dialog: ${record.cancelled ? "cancelled" : record.value}`);
});
