import { fileURLToPath } from "node:url";
import type { WorkOrder } from "../../extensions/cmd-mode/work-order.ts";

export const FAKE_WORKER = fileURLToPath(new URL("./fixtures/fake-worker.mjs", import.meta.url));

export const ORDER: WorkOrder = {
  goal: "작업자는 로그인 실패를 줄이기 위해 재시도 횟수를 늘린다.",
  method: ["작업자는 src/login.ts의 재시도 상수를 5로 변경한다."],
  constraints: ["작업자는 공개 함수의 시그니처를 변경하지 않는다."],
  scope: ["작업자는 src/login.ts와 그 테스트만 수정한다."],
  doneCriteria: ["전체 로그인 테스트가 새 재시도 횟수를 검증한다."],
};
