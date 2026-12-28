import assert from "node:assert/strict";
import { test } from "node:test";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { Api, Model } from "@earendil-works/pi-ai/compat";
import { filterCredentialScopedModels, parseModelListIds } from "../src/provider-model-filter.ts";

function fakeContext(baseUrl: string, apiKey = "test-key"): ExtensionContext {
  return {
    modelRegistry: {
      getProvider: () => ({ baseUrl }),
      getProviderAuth: async () => ({ auth: { apiKey } }),
    },
  } as unknown as ExtensionContext;
}

function fakeModel(provider: string, id: string): Model<Api> {
  return { provider, id } as Model<Api>;
}

function stubFetch(payload: unknown): { restore: () => void; urls: string[]; headers: Array<Record<string, string>> } {
  const original = globalThis.fetch;
  const urls: string[] = [];
  const headers: Array<Record<string, string>> = [];
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    urls.push(String(input));
    headers.push((init?.headers ?? {}) as Record<string, string>);
    if (payload instanceof Error) throw payload;
    return new Response(JSON.stringify(payload), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }) as typeof fetch;
  return { restore: () => { globalThis.fetch = original; }, urls, headers };
}

test("parseModelListIds returns ids and rejects unexpected payloads", () => {
  assert.deepEqual(parseModelListIds({ data: [{ id: "a" }, { id: "b" }, { id: 3 }] }), ["a", "b"]);
  assert.equal(parseModelListIds({ models: [] }), undefined);
  assert.equal(parseModelListIds(null), undefined);
});

test("filters vercel models to the key-scoped gateway list and keeps other providers", async (t) => {
  const fetchStub = stubFetch({ data: [{ id: "deepseek/deepseek-v4.1-flash" }] });
  t.after(fetchStub.restore);

  const models = [
    fakeModel("vercel-ai-gateway", "deepseek/deepseek-v4.1-flash"),
    fakeModel("vercel-ai-gateway", "alibaba/qwen-3-14b"),
    fakeModel("openai", "gpt-6"),
  ];
  const result = await filterCredentialScopedModels(fakeContext("https://gateway.test/one"), models);

  assert.deepEqual(result.map((model) => `${model.provider}/${model.id}`), [
    "vercel-ai-gateway/deepseek/deepseek-v4.1-flash",
    "openai/gpt-6",
  ]);
  assert.deepEqual(fetchStub.urls, ["https://gateway.test/one/v1/models"]);
  assert.equal(fetchStub.headers[0].Authorization, "Bearer test-key");
});

test("keeps the full catalog when the gateway request fails", async (t) => {
  const fetchStub = stubFetch(new Error("offline"));
  t.after(fetchStub.restore);
  const originalConsoleError = console.error;
  console.error = () => {};
  t.after(() => { console.error = originalConsoleError; });

  const models = [
    fakeModel("vercel-ai-gateway", "deepseek/deepseek-v4.1-flash"),
    fakeModel("vercel-ai-gateway", "alibaba/qwen-3-14b"),
  ];
  const result = await filterCredentialScopedModels(fakeContext("https://gateway.test/two"), models);

  assert.equal(result.length, 2);
});
