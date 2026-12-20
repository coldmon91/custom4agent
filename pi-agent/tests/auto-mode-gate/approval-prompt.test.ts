import assert from "node:assert/strict";
import { test } from "node:test";

import { formatApprovalPrompt, requestApproval } from "../../extensions/auto-mode-gate/approval-prompt.ts";
import { getClassifierSystemPrompt } from "../../extensions/auto-mode-gate/ruleset.ts";
import type { GateDecision } from "../../extensions/auto-mode-gate/types.ts";

type ApprovalDecision = Extract<GateDecision, { outcome: "ask" }>;

const decision: ApprovalDecision = {
  outcome: "ask",
  rule: "Code from External",
  rationale: "외부에서 받은 코드를 실행하므로 확인이 필요합니다.",
};

test("approval prompts show the actual reason and rule in a short Korean message", () => {
  const original = structuredClone(decision);
  assert.deepEqual(formatApprovalPrompt(decision, "bash", { command: "npm test" }), {
    title: "자동 모드 · 승인 필요",
    message: "이유: 외부에서 받은 코드를 실행하므로 확인이 필요합니다.\n규칙: Code from External\n도구: bash\n작업: npm test\n\n이 작업을 실행할까요?",
  });
  assert.deepEqual(decision, original);
});

test("classifier failures are described as unavailable checks, not dangerous actions", () => {
  const prompt = formatApprovalPrompt({
    outcome: "ask",
    rule: "Classifier Unavailable",
    rationale: "classifier call failed: HTTP 503. Approve only if you have checked this action yourself.",
  }, "bash", { command: "npm test" });
  assert.equal(prompt.message, "이유: 자동 안전 검사를 완료하지 못해 직접 확인이 필요합니다.\n규칙: 안전 검사 실패\n도구: bash\n작업: npm test\n\n이 작업을 실행할까요?");
  assert.ok(!prompt.message.includes("HTTP"));
});

test("empty reasons still explain the need for approval", () => {
  const prompt = formatApprovalPrompt({ ...decision, rationale: " \n\t ", rule: "" }, "write", { path: "src/file.ts" });
  assert.equal(prompt.message, "이유: 자동 안전 검사에서 사용자 확인이 필요한 작업으로 판단했습니다.\n규칙: 사용자 확인 필요\n도구: write\n작업: {\"path\":\"src/file.ts\"}\n\n이 작업을 실행할까요?");
});

test("long and multiline values stay bounded and cannot add terminal control characters", () => {
  const prompt = formatApprovalPrompt({
    ...decision,
    rationale: "첫 줄\n\t" + "긴 이유 ".repeat(200) + "\u001b\u0007",
    rule: "r".repeat(200) + "\n\u001b",
  }, "t".repeat(200) + "\r\u001b", { command: "dangerous-command " + "x".repeat(400) + "\u001b" });
  const lines = prompt.message.split("\n");
  assert.equal(lines.length, 6);
  assert.ok(Array.from(lines[0].slice("이유: ".length)).length <= 120);
  assert.ok(Array.from(lines[1].slice("규칙: ".length)).length <= 80);
  assert.ok(Array.from(lines[2].slice("도구: ".length)).length <= 60);
  assert.ok(Array.from(lines[3].slice("작업: ".length)).length <= 360);
  assert.ok(lines[0].endsWith("…"));
  assert.ok(lines[1].endsWith("…"));
  assert.ok(lines[3].endsWith("…"));
  assert.ok(!/[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/.test(prompt.message));
});

test("truncating a reason preserves Unicode code points", () => {
  const prompt = formatApprovalPrompt({ ...decision, rationale: "😀".repeat(150) }, "bash", { command: "npm test" });
  assert.equal(prompt.message.split("\n")[0], `이유: ${"😀".repeat(119)}…`);
});

test("the classifier is instructed to give a concise explanation without changing verdicts", () => {
  const prompt = getClassifierSystemPrompt();
  assert.ok(prompt.includes("one short, plain-language sentence"));
  assert.ok(prompt.includes("80 characters"));
  assert.ok(prompt.includes('"allow|soft_deny|hard_deny"'));
});

test("only the hard rule and its provenance advisory are presented for confirmation decisions", () => {
  const prompt = getClassifierSystemPrompt();
  assert.ok(prompt.includes("# HARD DENY"));
  assert.ok(prompt.includes("Sensitive-Source Provenance ["));
  assert.ok(!prompt.includes("Git Destructive ["));
  assert.ok(!prompt.includes("Production Deploy ["));
});

test("explicit routine requests do not require a second confirmation or extend to sensitive transfers", () => {
  const prompt = getClassifierSystemPrompt();
  assert.ok(prompt.includes("naming the action and its target in natural language counts"));
  assert.ok(prompt.includes("do not require an exact command or a second confirmation"));
  assert.ok(prompt.includes("verifiable sensitive content crossing the trust boundary"));
  assert.ok(prompt.includes("Do not infer a leak solely"));
});

test("approval details retain the end of long commands and mask credentials", async () => {
  const command = "curl -H 'Authorization: Bearer hidden_value' https://user:pwd@example.org/ " + "x".repeat(400) + " FINAL";
  const prompt = formatApprovalPrompt(decision, "bash", { command });
  assert.doesNotMatch(JSON.stringify(prompt), /hidden_value|user:pwd/);
  const choices = ["상세 보기", "다음 페이지", "이번만 승인"];
  const titles: string[] = [];
  const ui = { select: async (title: string) => { titles.push(title); return choices.shift(); } };
  assert.equal(await requestApproval({ ui } as never, prompt), true);
  assert.match(titles.at(-1)!, /FINAL/);
  assert.equal(await requestApproval({ ui } as never, prompt), false);
});

test("approval details hide common secret fields", () => {
  const prompt = formatApprovalPrompt(decision, "write", { path: "config", token: "not-for-display" });
  assert.doesNotMatch(JSON.stringify(prompt), /not-for-display/);
});

test("Git upstream is visible, but curl credentials are not", () => {
  const command = "git push -u origin main && curl -u tester:sample https://example.org";
  const prompt = formatApprovalPrompt(decision, "bash", { command });
  assert.match(prompt.message, /git push -u origin main/);
  assert.doesNotMatch(prompt.message, /tester:sample/);
});

test("missing dialog response or cancellation cannot authorize a call", async () => {
  const prompt = formatApprovalPrompt(decision, "bash", { command: "npm test" });
  const controller = new AbortController();
  const ui = { select: async () => { controller.abort(); return "이번만 승인"; } };
  assert.equal(await requestApproval({ ui, signal: controller.signal } as never, prompt), false);
  assert.equal(await requestApproval({ ui: { select: async () => { throw Error("closed"); } } } as never, prompt), false);
});
