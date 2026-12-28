import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { withAutomaticSelection } from "../../packages/pi-model-thinking-selector/src/automatic-selection.ts";
import type { RoleModel } from "./config.ts";

export function currentSelection(pi: ExtensionAPI, ctx: ExtensionContext): RoleModel | undefined {
  const model = ctx.model;
  return model && { provider: model.provider, id: model.id, thinking: pi.getThinkingLevel() };
}

export function requireAvailable(ctx: ExtensionContext, role: RoleModel) {
  const model = ctx.modelRegistry.find(role.provider, role.id);
  if (!model) throw new Error(`${role.provider}/${role.id} is not in the model catalog.`);
  if (!ctx.modelRegistry.hasConfiguredAuth(model)) {
    throw new Error(`${role.provider}/${role.id} has no credentials; log in to ${role.provider} first.`);
  }
  return model;
}

/** Switches this session only; the models remembered for new sessions stay as the user set them. */
export async function selectModel(pi: ExtensionAPI, ctx: ExtensionContext, role: RoleModel): Promise<void> {
  const model = requireAvailable(ctx, role);
  await withAutomaticSelection(pi.events, async () => {
    if (!(await pi.setModel(model))) throw new Error(`${role.provider}/${role.id} could not be selected.`);
    pi.setThinkingLevel(role.thinking);
  });
}
