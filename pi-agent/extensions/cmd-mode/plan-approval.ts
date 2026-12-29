import type { ExtensionUIContext } from "@earendil-works/pi-coding-agent";

export type PlanDecision =
  | { kind: "approved" }
  | { kind: "revise"; feedback: string }
  | { kind: "cancelled" };

const APPROVE = "Approve plan";
const REVISE = "Request changes";
const CANCEL = "Cancel";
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
  const title = `cmd mode · Plan approval\nGoal: ${brief(goal)}\n\nHand this plan to the worker?`;
  while (!signal?.aborted) {
    const choice = await ui.select(title, [APPROVE, REVISE, CANCEL], { signal, blockedKind: "permission" });
    if (signal?.aborted) break;
    if (choice === APPROVE) return { kind: "approved" };
    if (choice !== REVISE) break;

    const feedback = (await ui.editor("What should change in the plan?", ""))?.trim();
    if (feedback) return { kind: "revise", feedback };
  }
  return { kind: "cancelled" };
}
