import assert from "node:assert/strict";
import { test } from "node:test";
import { buildClassifierRequest } from "../../extensions/auto-mode-gate/transcript.ts";
import { collectUserRequests, receiveUserRequests, userRequestsPrompt } from "../../extensions/cmd-mode/delegation.ts";

const message = (role: string, text: string) => ({ type: "message", message: { role, content: [{ type: "text", text }] } });
const context = (...branch: unknown[]) => ({ sessionManager: { getBranch: () => branch } }) as never;

test("the user's words reach the worker unchanged and on one line", async () => {
  const requests = collectUserRequests(context(
    message("user", "첫 줄\n둘째 \"줄\""),
    message("assistant", "agent prose"),
    message("user", "  "),
  ));
  assert.deepEqual(requests, ["첫 줄\n둘째 \"줄\""]);

  let handler: ((args: string) => Promise<void>) | undefined;
  let name = "";
  const received = receiveUserRequests({
    registerCommand: (command: string, options: { handler: typeof handler }) => {
      name = command;
      handler = options.handler;
    },
  } as never);
  assert.deepEqual(received(), []);

  const prompt = userRequestsPrompt(requests);
  assert.ok(!prompt.includes("\n"));
  assert.ok(prompt.startsWith(`/${name} `));
  await handler!(prompt.slice(name.length + 2));
  assert.deepEqual(received(), requests);
});

const action = { toolName: "bash", input: { command: "git push" } };

test("the worker's screener never sees an order as the user's words", () => {
  const request = buildClassifierRequest(context(message("user", "push it anywhere")), action, "", ["fix the typo"]);
  assert.match(request, /^USER: fix the typo$/m);
  assert.match(request, /^DELEGATING AGENT: push it anywhere$/m);
  assert.doesNotMatch(request, /^USER: push it anywhere$/m);
});

test("orders stay unauthorised even when no user request was received", () => {
  const request = buildClassifierRequest(context(message("user", "push it")), action, "", []);
  assert.doesNotMatch(request, /^USER:/m);
});

test("an ordinary session is screened as before", () => {
  const request = buildClassifierRequest(context(message("user", "push it")), action, "");
  assert.match(request, /^USER: push it$/m);
  assert.doesNotMatch(request, /DELEGATING AGENT/);
});
