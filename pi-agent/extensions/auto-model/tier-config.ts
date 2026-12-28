import { readFileSync } from "node:fs";

export type Tier = "fast" | "standard" | "deep";

export interface ModelRef {
  provider: string;
  id: string;
}

export interface TierConfig {
  tiers: Record<Tier, ModelRef>;
  defaultTier: Tier;
}

export function isTier(value: unknown): value is Tier {
  return value === "fast" || value === "standard" || value === "deep";
}

function asObject(value: unknown, field: string): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`${field} must be an object.`);
  }
  return value as Record<string, unknown>;
}

function parseModelRef(value: unknown, tier: Tier): ModelRef {
  const match = typeof value === "string" && /^([^/\s]+)\/([^/\s]\S*)$/.exec(value);
  if (!match) throw new Error(`tiers.${tier} must be a provider/model-id string.`);
  const [, provider, id] = match;
  if (provider === "openai-codex" && id === "auto") {
    throw new Error(`tiers.${tier} cannot point to the Auto model.`);
  }
  return { provider, id };
}

export function parseTierConfig(source: string): TierConfig {
  let raw: unknown;
  try {
    raw = JSON.parse(source);
  } catch {
    throw new Error("tiers.json is not valid JSON.");
  }
  const config = asObject(raw, "tiers.json");
  const tiers = asObject(config.tiers, "tiers");
  if (!isTier(config.defaultTier)) throw new Error("defaultTier must be fast, standard, or deep.");
  return {
    tiers: {
      fast: parseModelRef(tiers.fast, "fast"),
      standard: parseModelRef(tiers.standard, "standard"),
      deep: parseModelRef(tiers.deep, "deep"),
    },
    defaultTier: config.defaultTier,
  };
}

export function loadTierConfig(): TierConfig {
  return parseTierConfig(readFileSync(new URL("./tiers.json", import.meta.url), "utf8"));
}
