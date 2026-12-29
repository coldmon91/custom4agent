import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { test } from "node:test";
import { chooseRoleModels } from "../../extensions/cmd-mode/choose-models.ts";
import { createCmdMode } from "../../extensions/cmd-mode/cmd-mode.ts";
import type { CmdModeConfig, Role, RoleModel } from "../../extensions/cmd-mode/config.ts";

const model = (id: string, thinking: RoleModel["thinking"] = "low"): RoleModel => ({ provider: "test", id, thinking });

function memoryStore() {
  let config: CmdModeConfig = { commander: model("big", "high"), worker: model("small"), workerIdleTimeoutMs: 1000 };
  return {
    load: () => config,
    saveRole: (role: Role, next: RoleModel) => { config = { ...config, [role]: next }; },
  };
}

test("each choice is applied to its role and shown when the list returns", async () => {
  const store = memoryStore();
  const lists: string[][] = [];
  const picks: Array<[string, RoleModel]> = [];
  const rows = [1, 0, 0, undefined];
  const models = [model("fast", "max"), undefined, model("plan")];
  const ui = {
    select: async (_title: string, options: string[]) => {
      lists.push(options);
      const row = rows.shift();
      return row === undefined ? undefined : options[row];
    },
  };

  await chooseRoleModels({ ui } as never, {
    load: store.load,
    pick: async (_ctx, title, current) => {
      picks.push([title, current]);
      return models.shift();
    },
    apply: async (role, next) => store.saveRole(role, next),
  });

  assert.deepEqual(picks, [
    ["cmd mode · Worker model", model("small")],
    ["cmd mode · Planning model", model("big", "high")],
    ["cmd mode · Planning model", model("big", "high")],
  ]);
  assert.deepEqual(lists.at(-1), ["Planning model   test/plan · low", "Worker model   test/fast · max"]);
});

function cmdMode(unavailable: string[] = []) {
  const store = memoryStore();
  const ctx = {
    hasUI: true,
    model: { provider: "test", id: "start" },
    modelRegistry: {
      find: (provider: string, id: string) => ({ provider, id }),
      hasConfiguredAuth: (candidate: { id: string }) => !unavailable.includes(candidate.id),
    },
  };
  let thinking = "minimal";
  const mode = createCmdMode({
    events: new EventEmitter(),
    registerTool() {},
    setModel: async (next: typeof ctx.model) => { ctx.model = next; return true; },
    getThinkingLevel: () => thinking,
    setThinkingLevel: (level: string) => { thinking = level; },
  } as never, store);
  return { mode, store, ctx: ctx as never, selection: () => `${ctx.model.id}:${thinking}` };
}

test("inside cmd mode a new planning model takes over at once, and leaving still goes back", async () => {
  const { mode, ctx, selection } = cmdMode();
  await mode.enter(ctx);
  await mode.setRoleModel("worker", model("fast"), ctx);
  assert.equal(selection(), "big:high");
  assert.equal(mode.workerModel()?.id, "fast");

  await mode.setRoleModel("commander", model("plan", "max"), ctx);
  assert.equal(selection(), "plan:max");
  await mode.leave(ctx);
  assert.equal(selection(), "start:minimal");
});

test("outside cmd mode a choice is only saved", async () => {
  const { mode, store, ctx, selection } = cmdMode();
  await mode.setRoleModel("commander", model("plan"), ctx);
  assert.equal(selection(), "start:minimal");
  assert.equal(store.load().commander.id, "plan");
});

test("a model without credentials is refused before it is saved", async () => {
  const { mode, store, ctx } = cmdMode(["locked"]);
  await assert.rejects(mode.setRoleModel("worker", model("locked"), ctx), /no credentials/);
  assert.equal(store.load().worker.id, "small");
});
