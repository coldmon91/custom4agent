import type { ExtensionUIContext } from "@earendil-works/pi-coding-agent";

export type PlanDecision =
  | { kind: "approved" }
  | { kind: "revise"; feedback: string }
  | { kind: "cancelled" };

const APPROVE = "계획 승인";
const REVISE = "수정 요청";
const CANCEL = "취소";
const GOAL_LIMIT = 200;

function brief(text: string): string {
  const characters = Array.from(text.replace(/\s+/g, " ").trim());
  return characters.length > GOAL_LIMIT ? `${characters.slice(0, GOAL_LIMIT - 1).join("")}…` : characters.join("");
}

/** The full plan is already on screen as the tool call, so the dialog repeats only its goal. */
export async function requestPlanApproval(
  ui: Pick<ExtensionUIContext, "select" | "editor">,
  goal: string,
  signal?: AbortSignal,
): Promise<PlanDecision> {
  const title = `cmd 모드 · 계획 승인\n목표: ${brief(goal)}\n\n이 계획대로 작업자에게 맡길까요?`;
  while (!signal?.aborted) {
    const choice = await ui.select(title, [APPROVE, REVISE, CANCEL], { signal, blockedKind: "permission" });
    if (signal?.aborted) break;
    if (choice === APPROVE) return { kind: "approved" };
    if (choice !== REVISE) break;

    const feedback = (await ui.editor("계획에서 바꿀 내용", ""))?.trim();
    if (feedback) return { kind: "revise", feedback };
  }
  return { kind: "cancelled" };
}
