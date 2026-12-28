/**
 * Opens the shared model selector for one cmd-mode role.
 *
 * Load this lazily: it needs pi's own packages, which only resolve inside pi.
 */

import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { loadConfig } from "../../packages/pi-model-thinking-selector/src/config";
import { getSelectableModelData } from "../../packages/pi-model-thinking-selector/src/model-list";
import { loadFavoriteModelStore } from "../../packages/pi-model-thinking-selector/src/model-stores";
import { getModelKey } from "../../packages/pi-model-thinking-selector/src/models";
import { showModelSelector } from "../../packages/pi-model-thinking-selector/src/selector-view";
import type { RoleModel } from "./config.ts";

export async function pickRoleModel(
  ctx: ExtensionContext,
  title: string,
  current: RoleModel,
): Promise<RoleModel | undefined> {
  const config = loadConfig();
  const [modelData, favoriteStore] = await Promise.all([
    getSelectableModelData(ctx, config.maxRecentModels),
    loadFavoriteModelStore(config.maxFavoriteModels),
  ]);
  const result = await showModelSelector({
    ctx,
    config,
    modelData,
    favoriteStore,
    title,
    currentModelKey: getModelKey(current.provider, current.id),
    currentThinking: current.thinking,
  });
  return result ? { provider: result.model.provider, id: result.model.modelId, thinking: result.thinking } : undefined;
}
