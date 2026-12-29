import assert from "node:assert/strict";
import { test } from "node:test";
import { requestPlanApproval } from "../../extensions/cmd-mode/plan-approval.ts";

function ui(choices: Array<string | undefined>, feedback: string[] = []) {
  return {
    select: async () => choices.shift(),
    editor: async () => feedback.shift(),
  } as never;
}

test("the user can approve, cancel, or dismiss the plan", async () => {
  assert.deepEqual(await requestPlanApproval(ui(["Approve plan"]), "goal"), { kind: "approved" });
  assert.deepEqual(await requestPlanApproval(ui(["Cancel"]), "goal"), { kind: "cancelled" });
  assert.deepEqual(await requestPlanApproval(ui([undefined]), "goal"), { kind: "cancelled" });
});

test("an empty change request returns to the choice instead of approving", async () => {
  const decision = await requestPlanApproval(ui(["Request changes", "Request changes"], ["  ", "5회로 바꿔줘"]), "goal");
  assert.deepEqual(decision, { kind: "revise", feedback: "5회로 바꿔줘" });
});

test("an approval that arrives after an abort does not count", async () => {
  const controller = new AbortController();
  const lateApproval = {
    select: async () => {
      controller.abort();
      return "Approve plan";
    },
  } as never;
  assert.deepEqual(await requestPlanApproval(lateApproval, "goal", controller.signal), { kind: "cancelled" });
});
