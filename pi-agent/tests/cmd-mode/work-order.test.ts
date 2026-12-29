import assert from "node:assert/strict";
import { test } from "node:test";
import { findFragments, renderWorkOrder, WORK_ORDER_REQUIRED } from "../../extensions/cmd-mode/work-order.ts";
import { ORDER } from "./helpers.ts";

test("purpose, method, limits, and done criteria are all required", () => {
  assert.deepEqual(WORK_ORDER_REQUIRED, ["goal", "method", "constraints", "scope", "doneCriteria"]);
});

test("full sentences pass, and context may be a bare path", () => {
  assert.deepEqual(findFragments({ ...ORDER, context: ["src/login.ts"] }), []);
});

test("fragments and empty sections are reported with their field", () => {
  assert.deepEqual(findFragments({ ...ORDER, goal: "Fix login", constraints: [], scope: ["  "] }), [
    "goal: Fix login",
    "constraints: (empty)",
    "scope: (empty)",
  ]);
});

test("rendering keeps the section order and numbers the method", () => {
  const text = renderWorkOrder({ ...ORDER, context: ["src/login.ts"] });
  assert.deepEqual(text.match(/^## .+$/gm), ["## Goal", "## Method", "## Constraints", "## Scope", "## Done criteria", "## Context"]);
  assert.match(text, /^1\. The worker/m);
});

test("rendering tolerates arguments that are still streaming in", () => {
  assert.equal(renderWorkOrder({}), "");
  assert.equal(renderWorkOrder({ goal: "The worker" }), "## Goal\n- The worker");
});
