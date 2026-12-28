import assert from "node:assert/strict";
import { test } from "node:test";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";

import toolModeCycle from "../../extensions/tool-mode-cycle.ts";
import type { ClassifierResult } from "../../extensions/auto-mode-gate/types.ts";

type Handler = (event: Record<string, unknown>, ctx: ExtensionContext) => Promise<unknown>;

/** A provider reply that failed, as `complete` reports it without throwing. */
interface ErrorReply {
  errorMessage: string;
}

const SESSION_MODEL = { provider: "test", id: "session-model" };

type Reply = ClassifierResult | Error | ErrorReply;
function harness(first: Reply, approved = false, hasUI = true, retry = first) {
  const controller = new AbortController();
  const handlers = new Map<string, Handler>();
  const prompts: Array<{ title: string; message: string }> = [];
  const screenedWith: unknown[] = [];
  toolModeCycle({
    on: (name: string, handler: Handler) => handlers.set(name, handler),
    registerFlag() {},
    registerCommand() {},
    registerTool() {},
    registerShortcut() {},
    exec: async () => ({ code: 0, stdout: "", stderr: "" }),
  } as never);
  const ctx = {
    cwd: process.cwd(),
    hasUI,
    signal: controller.signal,
    model: SESSION_MODEL,
    modelRegistry: {
      find: () => {
        throw new Error("the screener must not look up another model");
      },
      complete: async (model: unknown) => {
        const result = screenedWith.length ? retry : first;
        screenedWith.push(model);
        if (result instanceof Error) throw result;
        if ("errorMessage" in result) return { content: [], stopReason: "error", errorMessage: result.errorMessage };
        return { content: [{ type: "text", text: JSON.stringify(result) }], stopReason: "stop" };
      },
    },
    sessionManager: { getBranch: () => [] },
    ui: {
      select: async (message: string, options: string[]) => {
        assert.equal(options[0], "거절");
        prompts.push({ title: message.split("\n")[0], message });
        return approved ? "이번만 승인" : "거절";
      },
    },
  } as unknown as ExtensionContext;
  const call = (command = "node --test tests.ts") => handlers.get("tool_call")!({
    toolName: "bash", input: { command },
  }, ctx);
  return { call, controller, prompts, screenedWith, classifierCalls: () => screenedWith.length };
}

const CODEX_REFUSAL =
  "Codex error: This content was flagged for possible cybersecurity risk. If this seems wrong, try rephrasing your request.";

const denied: ClassifierResult = {
  verdict: "soft_deny",
  rule: "Code from External",
  rationale: "외부에서 받은 코드를 실행하므로 확인이 필요합니다.",
};

test("a soft denial is the classifier's yes and does not ask", async () => {
  const h = harness(denied, false);
  assert.equal(await h.call(), undefined);
  assert.equal(h.prompts.length, 0);
  assert.equal(h.classifierCalls(), 1);
});

test("one transient error recovers without interrupting the user", async () => {
  const h = harness(new Error("provider unavailable"), false, true, { ...denied, verdict: "allow" });
  assert.equal(await h.call(), undefined);
  assert.equal(h.classifierCalls(), 2);
  assert.equal(h.prompts.length, 0);
});

test("permanent failures and invalid verdicts ask once without retrying", async () => {
  for (const result of [new Error("401 unauthorized"), { ...denied, verdict: "invalid" } as unknown as ClassifierResult]) {
    const h = harness(result);
    assert.ok(await h.call());
    assert.equal(h.classifierCalls(), 1);
    assert.equal(h.prompts.length, 1);
    assert.match(h.prompts[0].message, /안전 검사 실패/);
  }
});

test("cancellation stops retries and never opens a dialog", async () => {
  const h = harness(new Error("HTTP 503"));
  const call = h.call();
  await new Promise(resolve => setImmediate(resolve));
  h.controller.abort();
  assert.ok(await call);
  assert.equal(h.classifierCalls(), 1);
  assert.equal(h.prompts.length, 0);
});

test("the screener is always the session's model", async () => {
  const h = harness({ ...denied, verdict: "allow" });
  await h.call();
  assert.deepEqual(h.screenedWith, [SESSION_MODEL]);
});

test("a provider refusing to judge asks the user before running", async () => {
  for (const refusal of [{ errorMessage: CODEX_REFUSAL }, new Error(CODEX_REFUSAL)]) {
    const declined = harness(refusal);
    assert.deepEqual(await declined.call(), {
      block: true,
      reason: "You declined this call — Screener Refused: 모델 제공자가 이 작업의 안전 심사를 거절했습니다.",
    });
    assert.equal(declined.classifierCalls(), 1);
    assert.equal(declined.prompts.length, 1);
    assert.match(declined.prompts[0].message, /node --test tests\.ts/);
  }

  const approved = harness({ errorMessage: CODEX_REFUSAL }, true);
  assert.equal(await approved.call(), undefined);
  assert.equal(approved.prompts.length, 1);
});

test("persistent outages ask once after exactly one retry", async () => {
  const h = harness({ errorMessage: "429 rate limit exceeded, retry later" }, true);
  assert.equal(await h.call(), undefined);
  assert.equal(h.classifierCalls(), 2);
  assert.equal(h.prompts.length, 1);
});

test("no UI means no execution when screening fails", async () => {
  const h = harness(new Error("invalid config"), true, false);
  assert.ok(await h.call());
  assert.equal(h.prompts.length, 0);
});

test("hard denials ask the user and honor either decision", async () => {
  const allowed = harness({ ...denied, verdict: "allow" });
  assert.equal(await allowed.call(), undefined);
  assert.equal(allowed.prompts.length, 0);

  const declined = harness({ ...denied, verdict: "hard_deny" });
  assert.deepEqual(await declined.call(), {
    block: true,
    reason: `You declined this call — ${denied.rule}: ${denied.rationale}`,
  });
  assert.equal(declined.prompts.length, 1);
  assert.match(declined.prompts[0].message, /node --test tests\.ts/);

  const approved = harness({ ...denied, verdict: "hard_deny" }, true);
  assert.equal(await approved.call(), undefined);
  assert.equal(approved.prompts.length, 1);
});

test("headless hard denials do not run without a confirmation UI", async () => {
  const h = harness({ ...denied, verdict: "hard_deny" }, false, false);
  assert.match((await h.call() as { reason: string }).reason, /no interactive UI is available/);
  assert.equal(h.prompts.length, 0);
});

test("headless sessions also pass a soft denial without asking", async () => {
  const h = harness(denied, false, false);
  assert.equal(await h.call(), undefined);
  assert.equal(h.prompts.length, 0);
});

test("read-only shell calls keep skipping both the classifier and approval", async () => {
  const h = harness(new Error("the classifier must not run"));
  assert.equal(await h.call("git status --short"), undefined);
  assert.equal(h.classifierCalls(), 0);
  assert.equal(h.prompts.length, 0);
});

test("ordinary project edits skip screening even during an outage", async () => {
  const h = harness(new Error("HTTP 503"));
  assert.equal(await h.call("touch ordinary-file.txt"), undefined);
  assert.equal(h.classifierCalls(), 0);
  assert.equal(h.prompts.length, 0);
});
