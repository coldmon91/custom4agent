import assert from "node:assert/strict";
import { test } from "node:test";
import { loadTierConfig, parseTierConfig } from "../../extensions/auto-model/tier-config.ts";

const tiers = { fast: "vendor/small", standard: "vendor/mid", deep: "openrouter/family/deep" };

test("loads the shipped tiers and preserves slashes inside configurable model IDs", () => {
  assert.deepEqual(loadTierConfig(), {
    tiers: {
      fast: { provider: "openai-codex", id: "gpt-6-luna" },
      standard: { provider: "openai-codex", id: "gpt-6.1-terra" },
      deep: { provider: "openai-codex", id: "gpt-6.2-sol" },
    },
    defaultTier: "deep",
  });
  assert.deepEqual(parseTierConfig(JSON.stringify({ tiers, defaultTier: "standard" })), {
    tiers: {
      fast: { provider: "vendor", id: "small" },
      standard: { provider: "vendor", id: "mid" },
      deep: { provider: "openrouter", id: "family/deep" },
    },
    defaultTier: "standard",
  });
});

test("rejects malformed settings and a route back to Auto", () => {
  assert.throws(() => parseTierConfig("{"), /not valid JSON/);
  assert.throws(() => parseTierConfig("null"), /must be an object/);
  assert.throws(() => parseTierConfig(JSON.stringify({ tiers, defaultTier: "other" })), /defaultTier/);
  for (const fast of [undefined, "small", "vendor//small", "vendor/space here", "openai-codex/auto"]) {
    assert.throws(() => parseTierConfig(JSON.stringify({ tiers: { ...tiers, fast }, defaultTier: "deep" })), /tiers.fast/);
  }
});
