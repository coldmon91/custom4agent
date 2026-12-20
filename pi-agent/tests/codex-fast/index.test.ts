import assert from "node:assert/strict";
import { test } from "node:test";
import type { ExtensionAPI, ExtensionCommandContext, ExtensionContext } from "@earendil-works/pi-coding-agent";
import codexFast from "../../extensions/codex-fast/index.ts";

const codex = { id: "gpt-codex", provider: "openai-codex", api: "openai-codex-responses" };
const other = { ...codex, provider: "openai", api: "openai-responses" };

type Command = Parameters<ExtensionAPI["registerCommand"]>[1];
type Handler = (event: Record<string, unknown>, ctx: ExtensionContext) => unknown;

function harness() {
  const commands = new Map<string, Command>();
  const handlers = new Map<string, Handler>();
  const notices: Array<{ text: string; level?: string }> = [];
  const statuses = new Map<string, string | undefined>();
  const context = {
    model: codex,
    ui: {
      notify: (text: string, level?: string) => notices.push({ text, level }),
      setStatus: (key: string, status?: string) => statuses.set(key, status),
    },
  };
  codexFast({
    registerCommand: (name: string, command: Command) => commands.set(name, command),
    on: (name: string, handler: Handler) => handlers.set(name, handler),
  } as unknown as ExtensionAPI);
  const ctx = context as unknown as ExtensionCommandContext;
  const emit = (type: string, data: Record<string, unknown>) => handlers.get(type)?.({ type, ...data }, ctx);
  const command = commands.get("fast")!;
  return {
    command: (args: string) => command.handler(args, ctx),
    request: (payload: unknown) => emit("before_provider_request", { payload }),
    selectModel(model: typeof codex) {
      context.model = model;
      emit("model_select", { model });
    },
    setRequestModel(model: typeof codex) { context.model = model; },
    lastNotice: () => notices.at(-1),
    status: () => statuses.get("codex-fast"),
  };
}

test("Fast is off by default and changes only the outgoing service tier when enabled", async () => {
  const h = harness();
  const payload = Object.freeze({ model: codex.id, input: [], service_tier: "default" });
  await h.command("");
  assert.match(h.lastNotice()!.text, /Fast: off/);
  assert.equal(h.request(payload), undefined);

  await h.command("on");
  assert.equal(h.status(), "Fast: on");
  assert.deepEqual(h.request(payload), { ...payload, service_tier: "priority" });
  assert.equal(payload.service_tier, "default");
  await h.command("");
  assert.match(h.lastNotice()!.text, /priority requested/);

  await h.command("off");
  assert.equal(h.status(), undefined);
  assert.equal(h.request(payload), undefined);
});

test("invalid commands and unsupported providers do not enable Fast", async () => {
  const h = harness();
  await h.command("on now");
  assert.deepEqual(h.lastNotice(), { text: "Usage: /fast [on|off]", level: "warning" });
  assert.equal(h.request({ model: codex.id }), undefined);

  h.selectModel(other);
  await h.command("on");
  assert.equal(h.lastNotice()!.level, "warning");
  assert.equal(h.status(), undefined);
  h.selectModel(codex);
  assert.equal(h.request({ model: codex.id }), undefined);
});

test("the request hook skips mismatched models, providers, and non-request payloads", async () => {
  const h = harness();
  await h.command("on");
  for (const payload of [null, "unsupported", [], {}, { model: "another-model" }]) {
    assert.equal(h.request(payload), undefined);
  }
  h.setRequestModel(other);
  assert.equal(h.request({ model: other.id }), undefined);
});

test("switching away clears Fast, and separate runtimes start off", async () => {
  const h = harness();
  await h.command("on");
  assert.equal(harness().request({ model: codex.id }), undefined);
  const anotherCodex = { ...codex, id: "another-codex-model" };
  h.selectModel(anotherCodex);
  assert.deepEqual(h.request({ model: anotherCodex.id }), { model: anotherCodex.id, service_tier: "priority" });

  h.selectModel(other);
  assert.equal(h.status(), undefined);
  h.selectModel(codex);
  assert.equal(h.request({ model: codex.id }), undefined);
});
