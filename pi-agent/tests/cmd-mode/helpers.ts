import { fileURLToPath } from "node:url";
import type { WorkOrder } from "../../extensions/cmd-mode/work-order.ts";

export const FAKE_WORKER = fileURLToPath(new URL("./fixtures/fake-worker.mjs", import.meta.url));

export const ORDER: WorkOrder = {
  goal: "The worker raises the retry count to reduce login failures.",
  method: ["The worker changes the retry constant in src/login.ts to 5."],
  constraints: ["The worker does not change the signatures of public functions."],
  scope: ["The worker edits only src/login.ts and its tests."],
  doneCriteria: ["The full login test suite verifies the new retry count."],
};
