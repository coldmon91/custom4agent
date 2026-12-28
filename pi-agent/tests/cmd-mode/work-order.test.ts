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
  assert.deepEqual(findFragments({ ...ORDER, goal: "로그인 수정", constraints: [], scope: ["  "] }), [
    "goal: 로그인 수정",
    "constraints: (empty)",
    "scope: (empty)",
  ]);
});

test("rendering keeps the section order and numbers the method", () => {
  const text = renderWorkOrder({ ...ORDER, context: ["src/login.ts"] });
  assert.deepEqual(text.match(/^## .+$/gm), ["## 목표", "## 방법", "## 제약", "## 범위", "## 완료 조건", "## 참고 정보"]);
  assert.match(text, /^1\. 작업자는/m);
});

test("rendering tolerates arguments that are still streaming in", () => {
  assert.equal(renderWorkOrder({}), "");
  assert.equal(renderWorkOrder({ goal: "작업자는" }), "## 목표\n- 작업자는");
});
