import type { ExtensionContext, ModelRoute, ModelRouteRequest } from "@earendil-works/pi-coding-agent";
import { classifyTier } from "./jev-classifier.ts";
import type { ModelRef, TierConfig } from "./tier-config.ts";

const DIRECT_MODEL: ModelRef = { provider: "openai-codex", id: "gpt-6.2-sol" };
const VIRTUAL_MODEL_API = "pi-virtual";

type Registry = Pick<ExtensionContext["modelRegistry"], "find" | "hasConfiguredAuth" | "findOfType" | "classify">;

function availableModel(registry: Registry, ref: ModelRef) {
  const model = registry.find(ref.provider, ref.id);
  return model && model.api !== VIRTUAL_MODEL_API && registry.hasConfiguredAuth(model) ? model : undefined;
}

function requireModel(registry: Registry, ref: ModelRef) {
  const model = availableModel(registry, ref);
  if (!model) throw new Error(`Auto: ${ref.provider}/${ref.id} is not an available physical chat model.`);
  return model;
}

export function createAutoRouter(config: TierConfig) {
  return async (request: ModelRouteRequest, registry: Registry): Promise<ModelRoute> => {
    const { reason, thinkingLevel, signal } = request;
    signal?.throwIfAborted();
    if (reason === "direct") return { model: requireModel(registry, DIRECT_MODEL), thinkingLevel };

    const defaultModel = config.tiers[config.defaultTier];
    if (reason !== "user") {
      const sticky = (reason === "retry" ? request.failed : undefined) ?? request.previous;
      if (sticky) return { model: sticky.model, thinkingLevel: sticky.thinkingLevel ?? thinkingLevel };
      return { model: requireModel(registry, defaultModel), thinkingLevel };
    }

    const tier = await classifyTier(registry, request.messages, signal);
    signal?.throwIfAborted();
    const selected = tier && tier !== config.defaultTier ? availableModel(registry, config.tiers[tier]) : undefined;
    return { model: selected ?? requireModel(registry, defaultModel), thinkingLevel };
  };
}
