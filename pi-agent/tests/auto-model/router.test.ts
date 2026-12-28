import assert from "node:assert/strict";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import type { Message } from "@earendil-works/pi-ai";
import type { ExtensionAPI, ExtensionVirtualModel, ModelRouteRequest } from "@earendil-works/pi-coding-agent";
import autoModel from "../../extensions/auto-model/index.ts";
import { createAutoRouter } from "../../extensions/auto-model/router.ts";
import { parseTierConfig } from "../../extensions/auto-model/tier-config.ts";

const fast = { provider: "test", id: "quick", api: "openai-responses" };
const standard = { ...fast, id: "normal" };
const deep = { ...fast, id: "strong" };
const direct = { ...fast, provider: "openai-codex", id: "gpt-6.2-sol" };
const auto = { ...direct, id: "auto", api: "pi-virtual" };
const jev = { provider: "typesafe", id: "jev-latest", api: "typesafe-system-one" } as const;
const config = parseTierConfig(JSON.stringify({
  tiers: { fast: "test/quick", standard: "test/normal", deep: "test/strong" },
  defaultTier: "deep",
}));

type Registry = Parameters<ReturnType<typeof createAutoRouter>>[1];
type Classification = Awaited<ReturnType<Registry["classify"]>>;

function choice(tier: string, probability = 0.9): Classification {
  return {
    api: jev.api,
    provider: jev.provider,
    model: jev.id,
    timestamp: 0,
    stopReason: "stop",
    answers: { tier: { type: "choice", choice: tier, probabilities: { [tier]: probability }, confidence: 0.9 } },
  };
}

function failed(stopReason: "error" | "aborted" = "error"): Classification {
  return { api: jev.api, provider: jev.provider, model: jev.id, timestamp: 0, stopReason, answers: {} };
}

function user(text: string): Message {
  return { role: "user", content: text, timestamp: 0 };
}

function harness(...results: Classification[]) {
  const models = [fast, standard, deep, direct];
  const unavailable = new Set<string>();
  const calls: Parameters<Registry["classify"]>[] = [];
  const registry = {
    find: (provider: string, id: string) => models.find((model) => model.provider === provider && model.id === id),
    hasConfiguredAuth: (model: typeof fast) => !unavailable.has(model.id),
    findOfType: (type: string, provider: string, id: string) =>
      type === "classifier" && provider === jev.provider && id === jev.id ? jev : undefined,
    classify: async (...args: Parameters<Registry["classify"]>) => {
      calls.push(args);
      return results.shift() ?? failed();
    },
  } as unknown as Registry;
  const route = createAutoRouter(config);
  const request = (changes: Partial<ModelRouteRequest> = {}) => route({
    model: auto as ModelRouteRequest["model"], reason: "user", thinkingLevel: "medium", messages: [user("A request")], ...changes,
  }, registry);
  return { calls, models, registry, request, unavailable };
}

test("registers Auto without changing the selected model or calling Jev", () => {
  const registrations: ExtensionVirtualModel[] = [];
  autoModel({ registerVirtualModel: (definition: ExtensionVirtualModel) => registrations.push(definition) } as unknown as ExtensionAPI);
  assert.equal(registrations.length, 1);
  assert.equal(registrations[0].provider, "openai-codex");
  assert.equal(registrations[0].id, "auto");
});

test("uses configured models and reclassifies each new user message", async () => {
  const h = harness(choice("fast"), choice("standard"), choice("deep"));
  assert.equal((await h.request()).model, fast);
  assert.equal((await h.request({ messages: [user("Another request")] })).model, standard);
  assert.equal((await h.request({ messages: [user("A difficult request")] })).model, deep);
  assert.equal(h.calls.length, 3);
});

test("sends only text from the latest user message", async () => {
  const h = harness(choice("fast"));
  const image = { type: "image", data: "not-sent", mimeType: "image/png" } as const;
  await h.request({ messages: [user("Older text"), {
    role: "user", timestamp: 1, content: [{ type: "text", text: "Latest text" }, image, { type: "text", text: "More" }],
  }] });
  assert.deepEqual(h.calls[0][1].state, { request: "Latest text\nMore" });
  assert.equal(h.calls[0][1].images, undefined);
  assert.equal((await h.request({ messages: [user("Do not reuse"), { role: "user", timestamp: 2, content: [image] }] })).model, deep);
  assert.equal(h.calls.length, 1);
});

test("keeps the physical model for continuations and retries, and uses Sol for direct calls", async () => {
  const h = harness();
  const previous = { model: fast as ModelRouteRequest["model"], thinkingLevel: "low" } as const;
  assert.deepEqual(await h.request({ reason: "continuation", previous }), previous);
  const retry = await h.request({ reason: "retry", previous, failed: { model: standard, thinkingLevel: "high" } as ModelRouteRequest["failed"] });
  assert.deepEqual(retry, { model: standard, thinkingLevel: "high" });
  assert.equal((await h.request({ reason: "direct", previous })).model, direct);
  assert.equal(h.calls.length, 0);
});

test("falls back on provider errors, missing answers, unknown tiers, and low confidence", async () => {
  const h = harness(failed(), { ...choice("fast"), answers: {} }, choice("unknown"), choice("fast", 0.59));
  for (let i = 0; i < 4; i++) assert.equal((await h.request()).model, deep);
  h.registry.findOfType = () => undefined;
  assert.equal((await h.request()).model, deep);
  assert.equal(h.calls.length, 4);
});

test("falls back when a tier is unauthenticated or virtual and fails if the default is unavailable", async () => {
  const h = harness(choice("fast"), choice("standard"), failed());
  h.unavailable.add(fast.id);
  assert.equal((await h.request()).model, deep);
  h.models.splice(h.models.indexOf(standard), 1, { ...standard, api: "pi-virtual" });
  assert.equal((await h.request()).model, deep);
  h.unavailable.add(deep.id);
  await assert.rejects(h.request(), /test\/strong is not an available physical chat model/);
});

test("uses a configurable default tier", async () => {
  const h = harness(failed());
  const route = createAutoRouter({ ...config, defaultTier: "standard" });
  const result = await route({ model: auto as ModelRouteRequest["model"], reason: "user", thinkingLevel: "off", messages: [user("A request")] }, h.registry);
  assert.equal(result.model, standard);
});

test("times out Jev after three seconds and uses the default tier", { timeout: 5_000 }, async () => {
  const h = harness();
  h.registry.classify = async (_model, _context, options) => {
    assert.equal(options?.timeoutMs, 3_000);
    try {
      await delay(4_000, undefined, { signal: options?.signal });
      assert.fail("Classifier deadline did not abort the request");
    } catch (error) {
      assert.equal((error as Error).name, "AbortError");
      assert.equal((options?.signal?.reason as Error).name, "TimeoutError");
      return failed("aborted");
    }
  };
  assert.equal((await h.request()).model, deep);
});

test("propagates user cancellation instead of selecting another model", async () => {
  const h = harness();
  const controller = new AbortController();
  h.registry.classify = async (_model, _context, options) => {
    controller.abort();
    assert.equal(options?.signal?.aborted, true);
    return failed("aborted");
  };
  await assert.rejects(h.request({ signal: controller.signal }), { name: "AbortError" });
});
